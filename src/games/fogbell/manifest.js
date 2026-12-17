(function (root, value) {
  if (typeof module === 'object' && module.exports) module.exports = value;
  else (root.HoldLabGameManifests ??= []).push(value);
})(globalThis, Object.freeze({ id:'fogbell', label:'血染钟楼', supports2D:false, capacity:9, layout:'oval' }));
