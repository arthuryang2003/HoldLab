(function (root, value) {
  if (typeof module === 'object' && module.exports) module.exports = value;
  else (root.HoldLabGameManifests ??= []).push(value);
})(globalThis, Object.freeze({ id:'pool', label:'3D 桌球', supports2D:false, capacity:2, layout:'pool' }));
