(function (root, value) {
  if (typeof module === 'object' && module.exports) module.exports = value;
  else (root.HoldLabGameManifests ??= []).push(value);
})(globalThis, Object.freeze({ id:'shanghai', label:'上海麻将', supports2D:false, capacity:4, layout:'square' }));
