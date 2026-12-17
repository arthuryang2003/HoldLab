(function (root) {
  const cjs=typeof module==='object'&&module.exports;
  const list=cjs?[require('./poker/manifest'),require('./mahjong/manifest'),require('./shanghai/manifest'),require('./pool/manifest'),require('./fogbell/manifest')]:root.HoldLabGameManifests;
  const games=Object.freeze(Object.fromEntries(list.map(game=>[game.id,game])));
  if(cjs)module.exports=games;
  else root.HoldLabGames=games;
})(globalThis);
