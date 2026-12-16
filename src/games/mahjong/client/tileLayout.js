// The 5.64-wide baize uses fixed-size tile lanes. Both views share the footprint,
// including the clearance around a side-facing tile and the centre meter.
export const TILE_WIDTH=.224, TILE_DEPTH=.300, DIRECT_TILE_SCALE=1, WALL_TILE_SCALE=.70;
export const DIRECT_SELF_EXPOSED_INSET=.28;
export const CENTER_METER_SIZE=1.62, RIICHI_STICK_LANE=.854;
const narrow=.236, long=.312;
export const immersiveRiverBounds = Object.freeze({halfWidth:.86,inner:.88,outer:1.92});
const footprint = side => side ? {width:long,depth:narrow} : {width:narrow,depth:long};

export const relativeSeat = (absolute, self) => (absolute - Math.max(0, self) + 4) % 4;
export const absoluteSeat = (relative, self) => (relative + Math.max(0, self)) % 4;
export const meldTiles = meld => Array.from(meld.slice(1).matchAll(/\d/g), digit => meld[0] + digit[0]);

export function riverLayout(slots, bounds = immersiveRiverBounds) {
  const {halfWidth, inner, outer} = bounds;
  const widthAt = code => footprint(code?.includes('*')).width;
  let widest = 6 * narrow;
  for (let i = 0; i < slots.length; i += 6) {
    const width = slots.slice(i, i + 6).reduce((sum, code) => sum + widthAt(code), 0);
    widest = Math.max(widest, width);
  }
  const rows = Math.max(1, Math.ceil(slots.length / 6));
  // Up to three ordinary six-tile rows fit at full tile size. Only an unusually
  // long river (or malformed multiple side tiles) needs normalization.
  const scale = Math.min(1, halfWidth * 2 / widest, (outer - inner) / (rows * long));
  let cursor;
  return slots.map((code, i) => {
    if (i % 6 === 0) cursor = -widest * scale / 2;
    const side = !!code?.includes('*'), {width,depth} = footprint(side);
    const x = cursor + width * scale / 2;
    cursor += width * scale;
    return {code:code?.slice(0,2) ?? null, side, scale, x, z:inner+(Math.floor(i/6)+.5)*long*scale, width:width*scale, depth:depth*scale};
  });
}

// Each lane's local +X is that seat's own right, not the viewer's right.
// Groups occupy whole rows, with room for all eight flowers and four kongs.
export function exposedLayout(flowers, melds) {
  const scale=1, gap=.032;
  // Reserve the near right corner for flowers: the wall's right end is at
  // x≈1.355, the adjoining wall's left edge at x≈2.121, and its river ends at x1.92.
  const lanes=[{right:2.79,left:1.36,z:2.345},{right:2.515,left:.91,z:1.96},
    {right:2.085,left:.91,z:1.646},{right:2.085,left:.91,z:1.332},{right:2.085,left:.91,z:1.018}];
  const groups=flowers.map(code=>[{code,side:false,flower:true}]);
  for(const meld of melds){
    const codes=meldTiles(meld), called=meld.search(/[+=-]/)-2;
    groups.push(codes.map((code,i)=>({code:called<0&&codes.length===4&&(i===0||i===3)?null:code,
      side:i===called,flower:false})));
  }
  const layout=[];
  let row=0, cursor=lanes[0].right, previous=null;
  for(const group of groups){
    const width=group.reduce((sum,p)=>sum+footprint(p.side).width,0);
    let between=previous&&(previous.length!==1||group.length!==1)?gap:0;
    while(cursor-between-width<lanes[row].left-1e-8){
      row++;
      if(row>=lanes.length)return layout; // Max legal hands fill no more than five lanes.
      cursor=lanes[row].right;between=0;
    }
    cursor-=between+width;
    let x0=cursor;
    for(const piece of group){
      const size=footprint(piece.side),tileWidth=size.width*scale;
      layout.push({...piece,row,scale,x:x0+tileWidth/2,z:lanes[row].z,
        width:tileWidth,depth:size.depth*scale});
      x0+=tileWidth;
    }
    previous=group;
  }
  return layout;
}

export function directExposedLayout(flowers,melds,self=false){
  const layout=exposedLayout(flowers,melds);
  return self?layout.map(p=>({...p,z:p.z-DIRECT_SELF_EXPOSED_INSET})):layout;
}

export function concealedLayout(count) {
  const n=Math.min(14,Math.max(0,count|0));
  return Array.from({length:n},(_,i)=>({x:(i-(n-1)/2)*narrow,z:2.66,scale:1}));
}

export function winningLayout(tiles){
  const scale=1,gap=.16,step=narrow;
  const total=tiles.length*step+(tiles.some(p=>p.winning)&&tiles.length>1?gap:0);
  let x=-total/2;
  return tiles.map((p,i)=>{
    if(i&&(p.winning||i===1&&tiles[0].winning))x+=gap;
    const result={...p,x:x+step/2,z:2.66,scale,index:i};x+=step;return result;
  });
}

// The order of tiles in the actual wall is private. These are fixed, anonymous
// slots: each pair is bottom then top, and consumption removes the last slot.
export function wallLayout(view){
  const shanghai=view.game==='shanghai', columns=shanghai?18:17, maximum=8*columns;
  const remaining=Math.max(0,Math.floor(view.remaining||0));
  if(view.phase==='waiting')return [];
  const deadStart=(2*columns+(columns-7))*2;
  const all=Array.from({length:maximum},(_,slot)=>slot);
  const slots=shanghai?all.slice(0,remaining):[
    ...all.filter(slot=>slot<deadStart||slot>=deadStart+14).slice(0,remaining),
    ...all.slice(deadStart,deadStart+14)
  ].sort((a,b)=>a-b);
  return slots.map(slot=>{
    const seat=Math.floor(slot/(columns*2)), column=Math.floor((slot%(columns*2))/2), layer=slot%2;
    const x=-.08+(column-(columns-1)/2)*.159,z=2.23,scale=WALL_TILE_SCALE;
    const code=!shanghai&&seat===2&&column>=columns-7&&layer===1?view.dora?.[column-(columns-7)]??null:null;
    return {slot,seat,column,layer,x,z,scale,code};
  });
}
