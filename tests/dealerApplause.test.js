'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

// Test the shipped meshes, not a distance between two assumed wrist centres.
// Node has no DOM image decoder; the Electron smoke test covers the face maps.
for (const type of ['miku', 'sakura', 'yuki']) {
  test(`${type} gloves meet five times without crossing at 20/60 fps`, async () => {
    const { GLTFLoader } = await import('../src/client/vendor/GLTFLoader.js');
    const { Vector3 } = await import('../src/client/vendor/three.module.js');
    const { applausePose, applyApplause } = await import('../src/client/dealerApplause.mjs');
    const loader = new GLTFLoader();
    loader.register(parser => ({ name: 'GeometryOnly', beforeRoot() {
      for (const m of parser.json.materials) if (m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.baseColorTexture;
    } }));
    const bytes = await readFile(path.join(__dirname, `../src/client/assets/models/dealer-${type}.glb`));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    const get = name => scene.getObjectByName(name);
    const rig = { leftArm: get('leftArm'), rightArm: get('rightArm'), leftWrist: get('wrist_L'), rightWrist: get('wrist') };
    const v = new Vector3();
    function insideEdge(wrist, side) {
      let edge = Infinity, touch;
      wrist.traverse(node => {
        if (!node.isMesh) return;
        const vertices = node.geometry.attributes.position;
        for (let i = 0; i < vertices.count; i++) {
          v.fromBufferAttribute(vertices, i).applyMatrix4(node.matrixWorld);
          if (side * v.x < edge) {
            edge = side * v.x;
            touch = { point: v.clone(), material: node.material.name };
          }
        }
      });
      return touch;
    }
    for (const fps of [20, 60]) {
      let open = true, claps = 0;
      for (let frame = 0; frame < 3.4 * fps; frame++) {
        for (const joint of Object.values(rig)) joint.rotation.set(0, 0, 0);
        applyApplause(rig, applausePose(frame / fps));
        scene.updateMatrixWorld(true);
        const left = insideEdge(rig.leftWrist, -1), right = insideEdge(rig.rightWrist, 1);
        const gap = right.point.x - left.point.x;
        assert.ok(gap > -0.0001, `gloves crossed at frame ${frame}: ${gap}`);
        if (gap > 0.25) open = true;
        if (open && gap < 0.0001) {
          assert.equal(left.material, 'blouse');
          assert.equal(right.material, 'blouse');
          assert.ok(left.point.distanceTo(right.point) < 0.001, 'gloves missed vertically');
          assert.ok(right.point.y > 0.88 && right.point.z > 0.4, 'contact must be in front above the table');
          claps++;
          open = false;
        }
      }
      assert.equal(claps, 5);
      assert.ok(open, 'hands did not separate after the last clap');
    }
  });
}
