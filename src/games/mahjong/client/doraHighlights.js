const cycles={m:'123456789',p:'123456789',s:'123456789',z:null};

function face(code){
  if(typeof code!=='string'||!/^(?:[mps][0-9]|z[1-7])$/.test(code))return null;
  return code[1]==='0'?code[0]+'5':code;
}

export function nextDora(indicator){
  const code=face(indicator);
  if(!code)return null;
  const [suit,rank]=code;
  const cycle=suit==='z'?(rank<='4'?'1234':'567'):cycles[suit];
  return suit+cycle[(cycle.indexOf(rank)+1)%cycle.length];
}

function addIndicators(targets,codes){
  if(!Array.isArray(codes))return;
  for(const code of codes.slice(0,5)){
    const target=nextDora(code);
    if(target)targets.add(target);
  }
}

export function publicDoraTargets(view){
  const targets=new Set();
  if(view&&view.game!=='shanghai')addIndicators(targets,view.dora);
  return targets;
}

// Ura may mark only this already revealed winner's tiles, never the active
// hand, someone else's river, or a different winner in a multi-ron result.
export function winnerDoraTargets(view,result){
  const targets=publicDoraTargets(view);
  const seat=result?.winner;
  if(view&&view.game!=='shanghai'&&(view.settling||view.phase==='finished')
    &&Number.isInteger(seat)&&view.seats?.[seat]?.riichi&&view.result?.includes(result))addIndicators(targets,result.ura);
  return targets;
}

export function isDoraTile(code,targets){
  const normalized=face(code);
  return normalized!==null&&targets?.has(normalized)===true;
}

export function markDoraElement(element,code,targets){
  if(isDoraTile(code,targets)){
    element.classList.add('mj-dora-tile');
    const label=element.getAttribute('aria-label');
    if(label)element.setAttribute('aria-label',`${label} · 宝牌`);
  }
  return element;
}

// The border stays gold in reduced-motion mode. The normal mode also sweeps a
// faint diagonal band across each face, without washing out the tile glyph.
export function makeDoraGlow(Three,preference=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')){
  const uniforms={phase:{value:-1},animated:{value:0}};
  const material=new Three.ShaderMaterial({uniforms,transparent:true,depthWrite:false,toneMapped:false,
    vertexShader:`
      varying vec2 faceUv;
      void main(){faceUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}
    `,
    fragmentShader:`
      varying vec2 faceUv;
      uniform float phase;
      uniform float animated;
      void main(){
        vec2 p=abs(faceUv-0.5)-vec2(0.41,0.43);
        float shape=length(max(p,0.0))+min(max(p.x,p.y),0.0)-0.062;
        float inside=1.0-smoothstep(-0.011,0.008,shape);
        float border=smoothstep(-0.064,-0.017,shape)*inside;
        float ray=(faceUv.x+faceUv.y*0.65-phase)/0.14;
        float band=exp(-ray*ray)*animated;
        float alpha=inside*(0.06+0.20*band)+border*(0.61+0.26*band);
        gl_FragColor=vec4(mix(vec3(0.95,0.50,0.08),vec3(1.0,0.95,0.57),band),min(alpha,0.91));
        #include <colorspace_fragment>
      }
    `
  });
  return {material,preference,
    update(now){
      const moving=preference?.matches!==true;
      uniforms.animated.value=moving?1:0;
      uniforms.phase.value=moving?(now%2500)/2500*2.45-.4:-1;
      return moving;
    }
  };
}
