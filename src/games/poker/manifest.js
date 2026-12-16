(function (root, value) {
  if (typeof module === 'object' && module.exports) module.exports = value;
  else (root.HoldLabGameManifests ??= []).push(value);
})(globalThis, Object.freeze({ id:'poker', label:'德州扑克', supports2D:true, capacity:6, layout:'oval' }));
