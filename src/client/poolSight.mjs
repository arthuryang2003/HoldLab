import * as T from './vendor/three.module.js';

// Screen-space capsule around the cue ball and its projected path. Compare
// reciprocal eye depth so only fragments *in front* of that path fade out.
// A stable screen-door mask works across overlapping opaque avatar parts
// without resorting the meshes or turning the whole character translucent.
const mask = `
  if (poolSightA.w > 0.0) {
    vec2 segment = poolSightB.xy - poolSightA.xy;
    float along = clamp(dot(gl_FragCoord.xy - poolSightA.xy, segment) / max(dot(segment, segment), 0.001), 0.0, 1.0);
    vec4 target = mix(poolSightA, poolSightB, along);
    if (gl_FragCoord.w > target.z) {
      float distancePx = length(gl_FragCoord.xy - target.xy);
      float fade = 1.0 - smoothstep(target.w * 0.42, target.w, distancePx);
      float grain = fract(52.982 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711, 0.005837))));
      if (grain < fade * 0.94) discard;
    }
  }
`;

export function createPoolSight(body) {
  const start = new T.Vector4(0,0,0,0), end = start.clone();
  const clip = new T.Vector4(), size = new T.Vector2();
  const originals = new Map(), copies = new Map();
  function copy(material) {
    if (copies.has(material)) return copies.get(material);
    const clone = material.clone();
    clone.customProgramCacheKey = () => `pool-sight:${material.customProgramCacheKey()}`;
    clone.onBeforeCompile = (shader, renderer) => {
      material.onBeforeCompile.call(clone, shader, renderer);
      shader.uniforms.poolSightA = { value: start };
      shader.uniforms.poolSightB = { value: end };
      shader.fragmentShader = 'uniform vec4 poolSightA, poolSightB;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', mask + '\n#include <opaque_fragment>');
    };
    copies.set(material, clone);
    return clone;
  }
  // Avatars of the same species share source materials. Only patch this walker.
  body.traverse(mesh => {
    if (!mesh.isMesh || !mesh.material) return;
    originals.set(mesh, mesh.material);
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(copy) : copy(mesh.material);
  });
  function project(point, result, camera) {
    clip.set(point.x,point.y,point.z,1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    if (!(clip.w > camera.near)) return false;
    const inv = 1 / clip.w;
    const radius = size.y * 0.5 * camera.projectionMatrix.elements[5] * inv * 0.24;
    result.set((clip.x*inv+1)*size.x/2, (clip.y*inv+1)*size.y/2, inv, T.MathUtils.clamp(radius,size.y*.038,size.y*.12));
    return true;
  }
  return {
    update(targets, camera, renderer) {
      start.w = 0;
      if (!targets?.length) return;
      renderer.getDrawingBufferSize(size);
      if (!project(targets[0],start,camera)) return;
      if (!targets[1] || !project(targets[1],end,camera)) end.copy(start);
    },
    get active() { return start.w > 0; },
    close() {
      for (const [mesh,material] of originals) mesh.material = material;
      for (const material of copies.values()) material.dispose();
      originals.clear(); copies.clear();
    }
  };
}
