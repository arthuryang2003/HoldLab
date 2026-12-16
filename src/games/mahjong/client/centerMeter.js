import * as T from '../../../client/vendor/three.module.js';
import { winds } from './tileArt.js';
import { roundLabel } from './ceremony.js';

export const METER_PIXELS=768;
export const CENTER_SCORE_MIN_HEIGHT=10;
const pointFont=108, pointWidth=385;
const pointX=27, pointY=276;
const sample=new T.Vector3();
const projected=new T.Vector2();
const validWind=wind=>Number.isInteger(wind)&&wind>=0&&wind<4;
const validOrigin=origin=>validWind(origin)?origin:0;
const pointText=points=>Number.isSafeInteger(points)?String(points):'';

export function centerPointTextFits(points){
  const text=pointText(points);
  // Tabular numerals are roughly six tenths em. Allow a negative sign without shrinking a long score.
  return Boolean(text)&&(text.replace('-','').length*.62+(text.startsWith('-') ? .42 : 0))*pointFont<=pointWidth;
}

export function planCenterMeter(view,origin=0,scoresVisible=false){
  origin=validOrigin(origin);
  const riichi=view?.game!=='shanghai';
  const sides=Array.from({length:4},(_,rel)=>{
    const seat=(origin+rel)%4, member=view?.seats?.[seat];
    const wind=validWind(member?.wind)?member.wind:seat;
    return {seat,rel,wind,points:member?.points,active:!view?.paused&&seat===view?.turn};
  });
  const show=Boolean(riichi&&scoresVisible&&sides.every(side=>centerPointTextFits(side.points)));
  const heading=view?.paused?'已暂停':riichi?roundLabel(view?.handNumber??1):view?.config?.variant==='qing'?'清混碰':'敲麻';
  return {sides,heading,remaining:view?.phase==='waiting'?'—':view?.remaining??'—',
    centerScoresVisible:show,
    centerScores:show?sides.map(({seat,points,rel})=>({seat,points,rel})):[],
    centerWinds:sides.map(({seat,wind,rel,active})=>({seat,wind,rel,active})),
    centerHeading:heading,centerRemaining:view?.remaining??null,centerFacingSeat:origin,
    centerNote:!riichi&&view?.huang?`黄翻 ${view.huang}`:''};
}

const rotate=(x,y,rel)=>rel===1?[y,-x]:rel===2?[-x,-y]:rel===3?[-y,x]:[x,y];
export function centerGlyphHeight(camera,mesh,worldSize,width,height){
  if(!camera||!mesh||!(worldSize>0&&width>0&&height>0))return 0;
  camera.updateMatrixWorld();mesh.updateWorldMatrix(true,false);
  let min=Infinity;
  const scale=worldSize/METER_PIXELS;
  for(let rel=0;rel<4;rel++){
    function project(x,y,out){
      const [u,v]=rotate(x,y,rel);
      sample.set(u*scale,-v*scale,0).applyMatrix4(mesh.matrixWorld).project(camera);
      if(sample.z < -1||sample.z > 1||Math.abs(sample.x)>1||Math.abs(sample.y)>1)return false;
      out.set(sample.x*width/2,sample.y*height/2);
      return true;
    }
    // Measure the point text in its own rotation at all four positions, including the far edge.
    const half=pointFont*.48;
    if(!project(pointX,pointY-half,projected))return 0;
    const x=projected.x,y=projected.y;
    if(!project(pointX,pointY+half,projected))return 0;
    min=Math.min(min,Math.hypot(projected.x-x,projected.y-y));
  }
  return min;
}

export function makeCenterMeter(canvas,map){
  let state=planCenterMeter(),signature='';
  return {
    state(){const {sides,heading,remaining,...result}=state;return result;},
    update(view,origin,scoresVisible){
      const next=planCenterMeter(view,origin,scoresVisible);
      const key=JSON.stringify([next.sides.map(({seat,wind,points,active})=>[seat,wind,next.centerScoresVisible?points:null,active]),
        next.centerScoresVisible,next.heading,next.remaining,next.centerNote]);
      state=next;
      if(key===signature)return false;
      signature=key;
      const c=canvas.getContext('2d');
      c.clearRect(0,0,METER_PIXELS,METER_PIXELS);c.save();c.translate(384,384);
      c.textBaseline='middle';c.textAlign='center';
      const text=(s,x,y,size,color,maxWidth)=>{
        c.font=`bold ${size}px "Microsoft YaHei", "Segoe UI", sans-serif`;
        c.fillStyle=color;
        if(maxWidth)c.fillText(s,x,y,maxWidth);else c.fillText(s,x,y);
      };
      const panel=(x,y,w,h,r,color)=>{
        c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=color;c.fill();
      };
      panel(-379,-379,758,758,61,'#9e8053');
      panel(-369,-369,738,738,55,'#172335');
      panel(-204,-204,408,408,56,'#596679');
      panel(-197,-197,394,394,50,'#081727');
      text(next.heading,0,-93,87,'#eed494',365);
      text('余',-114,58,60,'#b2c7cf');
      text(next.remaining,44,58,147,'#9cf9ed',248);
      if(next.centerNote)text(next.centerNote,0,159,37,'#e1c391',300);
      for(const side of next.sides){
        const {wind,points,active}=side;
        panel(-213,217,432,111,23,active?'#594429':'#0b1928');
        panel(-144,337,288,23,10,active?'#ffcf66':'#465369');
        const windX=next.centerScoresVisible?-279:1;
        panel(windX-54,221,108,108,17,wind===0?'#ae3940':'#364660');
        text(winds[wind],windX,276,79,'#fff2db');
        if(next.centerScoresVisible)text(pointText(points),pointX,pointY,pointFont,active?'#ffdfa0':'#faf2dc',pointWidth);
        c.rotate(-Math.PI/2);
      }
      c.restore();map.needsUpdate=true;
      return true;
    }
  };
}
