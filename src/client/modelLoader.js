import { Color, TextureLoader } from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { clone as cloneSkeleton } from './vendor/SkeletonUtils.js';

const templates = new Map();
async function parseModel(fileName) {
  const bytes = await globalThis.window?.holdlab?.readModel?.(fileName);
  if (!bytes) return null;
  const buffer = ArrayBuffer.isView(bytes)
    ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
  const loader = new GLTFLoader();
  // Decode packed textures as images, not network fetches (connect-src is WebSocket only).
  loader.register(parser => {
    parser.textureLoader = new TextureLoader(loader.manager);
    return { name: 'HoldLabPackedImages' };
  });
  const gltf = await new Promise((resolve, reject) => loader.parse(buffer, '', resolve, reject));
  return gltf.scene;
}

async function instance(fileName, bind) {
  try {
    if (!templates.has(fileName)) templates.set(fileName, parseModel(fileName));
    const template = await templates.get(fileName);
    if (!template) return null;
    const root = cloneSkeleton(template);
    const materials = new Map();
    function copy(source) {
      if (!materials.has(source)) {
        const material = source.clone();
        if (material.isMeshStandardMaterial) material.envMapIntensity = 0.65;
        materials.set(source, material);
      }
      return materials.get(source);
    }
    root.name = fileName;
    root.traverse(node => {
      if (!node.isMesh) return;
      node.castShadow = node.receiveShadow = true;
      node.material = Array.isArray(node.material) ? node.material.map(copy) : copy(node.material);
    });
    const get = name => {
      const node = root.getObjectByName(name);
      if (!node) throw Error(`Missing ${name}`);
      return node;
    };
    return bind(root, get);
  } catch {
    return null;
  }
}

export function loadDealerModel(type) {
  return instance(`dealer-${type}.glb`, (root, get) => {
    const rightArm = get('rightArm');
    const rightWrist = rightArm.getObjectByName('wrist');
    const leftArm = get('leftArm');
    const leftWrist = leftArm.getObjectByName('wrist_L');
    if (!rightWrist || !leftWrist) return null;
    const swayParts = [];
    const headGroup = get('headGroup');
    for (const name of ['sway_L', 'sway_R', 'sway_back']) {
      const node = headGroup.getObjectByName(name);
      if (node) swayParts.push({ node, side: name === 'sway_L' ? -1 : 1 });
    }
    const blink = headGroup.getObjectByName('blinkFace');
    if (blink) blink.visible = false;
    const faceMaterial = headGroup.getObjectByName('face')?.material;
    if (faceMaterial?.isMeshStandardMaterial) {
      faceMaterial.roughness = 0.9;
      faceMaterial.metalness = 0;
      faceMaterial.envMapIntensity = 0.08;
      if (faceMaterial.map) {
        faceMaterial.emissive = new Color(0xffe8da);
        faceMaterial.emissiveMap = faceMaterial.map;
        faceMaterial.emissiveIntensity = 0.22;
      }
    }
    const faceTextures = blink?.material?.map && faceMaterial?.map
      ? [faceMaterial.map, blink.material.map] : null;
    return { isGlb: true, root, bodyGroup: get('bodyGroup'), headGroup, leftArm, rightArm,
      leftWrist, rightWrist, swayParts, faceMaterial, faceTextures };
  });
}

export function loadAvatarModel(type) {
  return instance(`avatar-${type}.glb`, (body, get) => {
    const pair = name => [get(`${name}_L`), get(`${name}_R`)];
    const eyes = ['eye_L', 'eye_R'].map(name => body.getObjectByName(name)).filter(Boolean);
    return { body, chest: get('chest'), head: get('head'), face: get('face'), eyes,
      ears: pair('ear'), arms: pair('arm'), legs: pair('leg'), tail: get('tail') };
  });
}

export function loadExteriorModel() {
  return instance('exterior-bund.glb', root => root);
}
