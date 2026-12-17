import * as THREE from './vendor/three.module.js';
import { CUE_LENGTH } from '../games/pool/client/geometry.mjs';

const HALF_WIDTH = 13;
const HALF_DEPTH = 12;
const HEIGHT = 6.25;
const fallbackCueRack = { x: -9, z: 4, halfWidth: .625, halfDepth: .28, spacing: .26 };
const unitBox = new THREE.BoxGeometry(1, 1, 1);

export function liftFrameVisual(frame,fallbackNumber){
  const here=frame?.here!==false;
  const floor=frame?.carFloorNumber;
  return {
    here,
    open:here&&frame?.phase==='open',
    callable:frame?.phase==='idle'||frame?.phase==='away'||!frame?.phase,
    number:Number.isInteger(floor)&&floor>0?floor:here?fallbackNumber:null
  };
}

export function liftKeyLayout(floors, floor, number) {
  const keys = floors.slice(0,8).map(item => ({
    id: item.id, current: item.id===floor,
    text: `${item.number ?? item.id}F   ${item.label}${item.id===floor?' · 当前':''}`
  }));
  if(keys.length<8)keys.push({id:'add',current:false,text:'＋ 新建楼层'});
  return {keys,sign:String(number ?? floors.find(item=>item.id===floor)?.number ?? floor).padStart(2,'0')};
}

export function limitWalkCameraBoom(x, z, rearX, rearZ, distance) {
  // Leave room for the projecting wall fixtures and the camera's near plane.
  const inset = 0.88;
  if (Math.abs(rearX) > 1e-6) {
    distance = Math.min(distance, (Math.sign(rearX) * (HALF_WIDTH - inset) - x) / rearX);
  }
  if (Math.abs(rearZ) > 1e-6) {
    distance = Math.min(distance, (Math.sign(rearZ) * (HALF_DEPTH - inset) - z) / rearZ);
  }
  return Math.max(0, distance);
}

function texture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const result = new THREE.CanvasTexture(canvas);
  result.colorSpace = THREE.SRGBColorSpace;
  result.anisotropy = 4;
  return result;
}

function createWood() {
  return texture(512, 256, (ctx, width, height) => {
    ctx.fillStyle = '#593329';
    ctx.fillRect(0, 0, width, height);
    for (let y = 0; y < height; y += 2) {
      const n = Math.sin(y * 71.13);
      ctx.strokeStyle = n > 0 ? 'rgba(232,155,95,.14)' : 'rgba(20,8,5,.27)';
      ctx.lineWidth = n > 0 ? 1 : 2;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 8) {
        const lineY = y + 3 * Math.sin(x * 0.018 + y * 0.08) + 2 * Math.cos(x * 0.043 + y * 0.1);
        ctx.lineTo(x, lineY);
      }
      ctx.stroke();
    }
  });
}

function randomSequence(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function createStoneTexture() {
  return texture(1024, 1024, (ctx, w, h) => {
    const rng = randomSequence(27);
    ctx.fillStyle = '#211719';
    ctx.fillRect(0, 0, w, h);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const x = col * 256;
        const y = row * 256;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 1, y + 1, 254, 254);
        ctx.clip();
        const grad = ctx.createLinearGradient(x, y, x + 256, y + 256);
        grad.addColorStop(0, '#392827');
        grad.addColorStop(0.45 + rng() * 0.35, '#1c161a');
        grad.addColorStop(1, '#46302b');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, 256, 256);
        for (let j = 0; j < 21; j++) {
          const offset = rng() * 460 - 230;
          const phase = rng() * (Math.PI * 2);
          ctx.strokeStyle = j % 3 ? '#d0a48324' : '#d8b18b55';
          ctx.lineWidth = 0.35 + rng() * 1.65;
          ctx.beginPath();
          for (let u = 0; u <= 256; u += 4) {
            const v = offset + u * 0.86 + Math.sin(u * 0.027 + phase) * 21 + Math.sin(u * 0.113 + phase) * 4;
            if (u) ctx.lineTo(x + u, y + v);
            else ctx.moveTo(x, y + v);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  });
}

function createCarpetTexture() {
  return texture(1024, 768, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, w * 0.52);
    grad.addColorStop(0, '#2a1c24');
    grad.addColorStop(0.62, '#1d141c');
    grad.addColorStop(1, '#120d14');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Fine woven wool carpet grain
    for (let y = 0; y < h; y += 3) {
      ctx.fillStyle = y % 2 ? 'rgba(232, 198, 146, 0.035)' : 'rgba(6, 4, 8, 0.14)';
      ctx.fillRect(0, y, w, 1);
    }
    for (let x = 0; x < w; x += 4) {
      ctx.fillStyle = x % 2 ? 'rgba(255, 220, 175, 0.022)' : 'rgba(5, 3, 7, 0.10)';
      ctx.fillRect(x, 0, 1, h);
    }

    // Art-Deco champagne-gold inlaid rug borders
    for (const [rx, ry, color, lw] of [
      [cx * 0.94, cy * 0.92, 'rgba(218, 180, 118, 0.72)', 5],
      [cx * 0.89, cy * 0.87, 'rgba(218, 180, 118, 0.38)', 2],
      [cx * 0.78, cy * 0.75, 'rgba(196, 156, 98, 0.22)', 1.5]
    ]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, (Math.PI * 2));
      ctx.stroke();
    }
  });
}

function standards(color, roughness = 0.68, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, ...options });
}

function batches(parent) {
  const groups = new Map();
  const point = new THREE.Vector3();
  const size = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  return {
    box(material, x, y, z, width, height, depth) {
      if (!groups.has(material)) groups.set(material, []);
      groups.get(material).push([x, y, z, width, height, depth]);
    },
    build() {
      for (const [material, boxes] of groups) {
        const mesh = new THREE.InstancedMesh(unitBox, material, boxes.length);
        boxes.forEach(([x, y, z, width, height, depth], index) => {
          matrix.compose(point.set(x, y, z), rotation, size.set(width, height, depth));
          mesh.setMatrixAt(index, matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        parent.add(mesh);
      }
    }
  };
}

function surface(parent, material, width, height, x, y, z) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

export function createBaseballBat() {
  const profile = [
    [0, 0], [0.071, 0], [0.077, 0.03], [0.047, 0.063],
    [0.047, 0.30], [0.050, 0.46], [0.067, 0.67], [0.10, 0.87],
    [0.111, 1.13], [0.099, 1.20], [0.072, 1.235], [0, 1.25]
  ];
  const bat = new THREE.Group();
  bat.add(new THREE.Mesh(
    new THREE.LatheGeometry(profile.map(([radius, y]) => new THREE.Vector2(radius, y)), 20),
    standards(0xd19250, 0.42)
  ));
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.051, 0.05, 0.25, 16), standards(0x352324, 0.58));
  grip.position.y = 0.20;
  bat.add(grip);
  return bat;
}

// A real cue has a slim maple shaft and darker butt; it is not the lounge's baseball bat.
export function createPoolCue() {
  const root = new THREE.Group();
  root.name = 'Billiard cue';
  const segments = [
    [.60, .031, .024, 0x4c2b20], [.27, .025, .024, 0x172627], [.027, .024, .023, 0xa78150],
    [1.31, .023, .010, 0xe2bb83], [.052, .010, .010, 0xf1e9cc], [.022, .010, .010, 0x407e83]
  ];
  let y = 0;
  for (const [length, bottom, top, color] of segments) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(top, bottom, length, 12), standards(color, .49));
    mesh.position.y = y + length / 2;
    root.add(mesh);
    y += length;
  }
  return root;
}

export function createRoomArt(scene) {
  const room = new THREE.Group();
  const vertical = globalThis.HoldLabProtocol?.CLUB_LAYOUT;
  const devices = new THREE.Group(); room.add(devices);
  room.name = 'HoldLab club lounge';
  scene.add(room);

  const walnut = standards(0xffffff, 0.52, { map: createWood() });
  const dark = standards(0x32221f);
  const brass = standards(0xbd8b51, 0.39, { metalness: 0.59 });
  const leather = standards(0x3e2128);
  const plaster = standards(0x76574b);
  const panel = standards(0x62453c);
  const ceilingPaint = standards(0x624a41, 0.8);
  const light = new THREE.MeshBasicMaterial({ color: 0xffd6a0 });
  function fixture(parent, material, x,y,z,w,h,d) {
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);mesh.position.set(x,y,z);parent.add(mesh);return mesh;
  }
  const steel=standards(0x252c31,.39,{metalness:.59}), copper=standards(0x825342,.33,{metalness:.66}), lining=standards(0x302420,.68);
  const glow=new THREE.MeshBasicMaterial({color:0x9feadd});
  function deviceSign(parent,w,h,x,y,z,turned=false,display={}) {
    const m=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});const o=surface(parent,m,w,h,x,y,z);
    if(turned)o.rotation.y=Math.PI;
    let text, drawnHeight;
    const set=(value, worldHeight=h)=>{
      if(value===text&&worldHeight===drawnHeight)return;
      if(worldHeight!==drawnHeight){
        // CanvasTexture storage has fixed dimensions after its first upload.
        const canvas=document.createElement('canvas');
        canvas.height=256;canvas.width=Math.max(48,Math.round(canvas.height*w/worldHeight));
        m.map?.dispose();
        m.map=new THREE.CanvasTexture(canvas);m.map.colorSpace=THREE.SRGBColorSpace;m.map.anisotropy=4;
        m.needsUpdate=true;
      }
      text=value;drawnHeight=worldHeight;
      const canvas=m.map.image, c=canvas.getContext('2d'),{width,height}=canvas;
      const gradient=c.createLinearGradient(0,0,0,height);
      gradient.addColorStop(0,'#19334d');gradient.addColorStop(1,'#091727');
      c.fillStyle=gradient;c.fillRect(0,0,width,height);
      c.strokeStyle='#bfa16b';c.lineWidth=5;c.strokeRect(7,7,width-14,height-14);
      c.fillStyle='#efdaab';c.textAlign='center';c.textBaseline='middle';
      if(display.terminal){
        c.font='700 81px "Microsoft YaHei", "Segoe UI", sans-serif';
        c.fillText('牌桌设置',width*.5,height*.37,width-68);
        c.fillStyle='#dabd82';c.fillRect(width*.12,height*.61,width*.76,3);
        c.font='650 43px "Microsoft YaHei", "Segoe UI", sans-serif';
        c.fillText('E  ·  操作',width*.5,height*.80,width-68);
      }else if(display.elevator){
        const font=size=>`700 ${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;
        const size=display.font??88;
        c.font=font(size);
        const measured=c.measureText(value).width;
        if(measured>width-36)c.font=font(Math.floor(size*(width-36)/measured));
        c.fillText(value,width/2,height/2);
      }else{
        c.font=`700 ${display.font??88}px "Segoe UI", "Microsoft YaHei", sans-serif`;
        c.fillText(value,width/2,height/2,width-26);
      }
      m.map.needsUpdate=true;
    };set.mesh=o;return set;
  }
  const cabins=vertical?.lifts.map((x,i)=>{
    const g=new THREE.Group();g.name=`Elevator ${i}`;g.position.set(x,0,vertical.doorZ);devices.add(g);
    const half=vertical.cabinHalf, aperture=vertical.doorHalf, depth=vertical.cabinBack-vertical.doorZ;
    const h=vertical.cabinHeight, pocket=half-aperture;
    const stone=standards(0x655a52,.5), satin=standards(0x6a5851,.37,{metalness:.68});
    fixture(g,walnut,0,h/2,depth,half*2+.18,h,.16);
    fixture(g,brass,0,1.06,depth-.18,half*2-.40,.052,.092);
    fixture(g,lining,0,.61,depth-.11,half*2-.20,1.07,.065);
    fixture(g,stone,0,.012,depth/2,half*2,.024,depth);
    fixture(g,brass,0,.025,.09,aperture*2,.014,.24);
    for (const side of [-1,1]){
      fixture(g,walnut,side*half,h/2,depth/2,.17,h,depth);
      fixture(g,brass,side*(half-.16),1.06,depth/2,.066,.052,depth-.36);
      fixture(g,light,side*(half-.17),h-.31,depth/2,.042,.08,depth-.35);
      fixture(g,panel,side*(aperture+pocket/2),h/2,0,pocket,h,.27);
      fixture(g,brass,side*aperture,h/2,-.09,.11,h,.20);
    }
    fixture(g,lining,0,h+.01,depth/2,2*half+.18,.16,depth+.20);
    for (const z of [1.75,4.20,6.65])fixture(g,light,0,h-.09,z,half*1.67,.052,.12);
    const lamp=new THREE.PointLight(0xffdeb5,22,7,2);lamp.position.set(0,h-.48,depth*.57);g.add(lamp);
    fixture(g,walnut,0,h+.22,-.03,2*half+.13,.48,.32);
    const sign=deviceSign(g,1.22,.27,0,h+.22,-.205,true,{elevator:true});
    const door=[-1,1].flatMap(side=>[0,1].map(n=>{
      const item=new THREE.Group();item.name='Lift sliding door';g.add(item);
      const w=aperture*.5+.012;
      fixture(item,n?satin:copper,0,h/2,.20+n*.10,w,h-.055,.092);
      fixture(item,brass,-side*(w*.5-.06),h/2,.147+n*.10,.022,h-.12,.009);
      return {item,side,n,start:aperture*(.25+n*.5),end:aperture+w*.50+n*.025};
    }));
    const call=vertical.liftCalls[i]-x;
    fixture(g,steel,call,1.67,-.16,.60,.86,.10);
    const callCap=fixture(g,glow,call,1.60,-.236,.45,.48,.07);
    const carNumber=deviceSign(g,.48,.23,call,2.114,-.245,true,{elevator:true,font:130});
    carNumber.mesh.name=`Lift car number ${i}`;
    carNumber('—');
    const keypad=new THREE.Group();
    keypad.position.set(vertical.keypadOffset,2.42,vertical.keypadDepth);keypad.rotation.y=Math.PI;g.add(keypad);
    const backing=fixture(keypad,steel,0,0,0,3.12,1,.16);
    const keys=[{id:'call',cap:callCap}];
    // Physical caps are reusable rows. The bound floor IDs may exceed the eight-floor limit.
    for(let row=0;row<8;row++){
      const cap=fixture(keypad,lining,0,0,.131,2.82,1,.08);
      const frame=fixture(keypad,brass,0,0,.100,2.88,1,.035);
      const label=deviceSign(keypad,2.74,1,0,0,.176,false,{elevator:true,font:108});
      keys.push({row,id:null,cap,frame,label});
    }
    return {door,sign,carNumber,g,opening:0,keys,backing};
  }) ?? [];
  const terminal=new THREE.Group();devices.add(terminal);
  fixture(terminal,steel,0,.06,0,.64,.12,.58);fixture(terminal,copper,0,.68,0,.22,1.25,.24);
  const head=new THREE.Group();head.position.y=1.33;head.rotation.x=-.35;terminal.add(head);
  fixture(head,steel,0,0,0,.77,.45,.16);
  const terminalDisplay=deviceSign(head,.68,.33,0,0,.086,false,{terminal:true});
  terminalDisplay.mesh.name='Table settings display';
  terminalDisplay('table settings');
  function painting(file, width, height) {
    const map = new THREE.TextureLoader().load(new URL('./assets/' + file, import.meta.url).href);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    return { material: new THREE.MeshBasicMaterial({ map, toneMapped: false }), width, height };
  }
  const wash = texture(128, 128, (ctx, w, h) => {
    const gradient = ctx.createRadialGradient(w / 2, h * 0.44, 0, w / 2, h * 0.44, 56);
    gradient.addColorStop(0, 'rgba(255,204,137,.33)');
    gradient.addColorStop(1, 'rgba(255,204,137,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  });
  const washMat = new THREE.MeshBasicMaterial({ map: wash, transparent: true, depthWrite: false });

  function wall(x, z, yaw) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = yaw;
    room.add(group);
    return group;
  }

  function trimFrame(box, material, x, y, z, width, height, trim, depth) {
    for (const sign of [-1, 1]) {
      box(material, x, y + sign * (height - trim) * 0.5, z, width, trim, depth);
      box(material, x + sign * (width - trim) * 0.5, y, z, trim, height - 2 * trim, depth);
    }
  }

  function wallRails(box, width) {
    box(dark, 0, 0.12, 0.15, width, 0.24, 0.29);
    box(walnut, 0, 1.29, 0.15, width, 0.13, 0.28);
    box(brass, 0, 1.38, 0.20, width, 0.027, 0.06);
    box(walnut, 0, HEIGHT - 0.23, 0.16, width, 0.30, 0.32);
    box(light, 0, HEIGHT - 0.39, 0.22, width - 0.15, 0.026, 0.04);
  }

  function gallery(group, width, art) {
    const { box, build } = batches(group);
    box(plaster, 0, HEIGHT / 2, -0.11, width + 0.52, HEIGHT, 0.30);
    box(walnut, 0, 0.72, 0.08, width, 1.23, 0.11);
    wallRails(box, width);
    const panelWidth = width / 5;
    for (let section = -2; section <= 2; section++) {
      const x = section * panelWidth;
      trimFrame(box, brass, x, 0.75, 0.153, panelWidth - 0.32, 0.78, 0.025, 0.025);
      box(panel, x, 3.52, 0.075, panelWidth - 0.28, 3.86, 0.06);
      trimFrame(box, walnut, x, 3.52, 0.12, panelWidth - 0.28, 3.86, 0.065, 0.06);
      box(walnut, x + panelWidth * 0.5, 3.57, 0.16, 0.17, 4.42, 0.25);
      if (art && (section === 0 || group === south && Math.abs(section) === 1)) continue;
      if (section % 2 !== 0) {
        box(brass, x, 3.15, 0.17, 0.22, 0.78, 0.085);
        box(walnut, x, 3.57, 0.26, 0.40, 0.47, 0.22);
        box(light, x, 3.57, 0.385, 0.245, 0.31, 0.035);
        for (const y of [3.3, 3.84]) box(brass, x, y, 0.30, 0.43, 0.055, 0.30);
        surface(group, washMat, 2.8, 2.8, x, 3.57, 0.162);
      } else {
        box(leather, x, 3.42, 0.132, panelWidth - 1.04, 3.05, 0.07);
        trimFrame(box, brass, x, 3.42, 0.178, panelWidth - 1.04, 3.05, 0.028, 0.047);
        for (let flute = -4; flute <= 4; flute++) {
          box(walnut, x + flute * 0.33, 3.42, 0.182, 0.055, 2.76, 0.035);
        }
      }
    }
    if (art) {
      const pictureY = 3.38;
      const { material, width: w, height: h } = art;
      box(dark, 0, pictureY, 0.172, w + 0.30, h + 0.32, 0.14);
      trimFrame(box, walnut, 0, pictureY, 0.27, w + 0.34, h + 0.36, 0.16, 0.16);
      trimFrame(box, brass, 0, pictureY, 0.365, w + 0.19, h + 0.21, 0.057, 0.043);
      surface(group, material, w, h, 0, pictureY, 0.313);
      box(brass, 0, 5.02, 0.22, 0.20, 0.20, 0.22);
      box(brass, 0, 5.02, 0.38, 0.08, 0.06, 0.38);
      box(brass, 0, 5.02, 0.58, 1.40, 0.13, 0.24);
      box(light, 0, 4.95, 0.58, 1.29, 0.022, 0.15);
      surface(group, washMat, 4.20, 3.06, 0, 4.56, 0.331);
      box(brass, 0, 1.72, 0.16, 0.60, 0.13, 0.065);
    }
    build();
  }

  const south = wall(0, HALF_DEPTH, Math.PI);
  const west = wall(-HALF_WIDTH, 0, Math.PI / 2);
  const east = wall(HALF_WIDTH, 0, -Math.PI / 2);
  if(vertical){
    const center=vertical.lifts[1]-vertical.cabinHalf;
    gallery(south,2*center-.20,painting('supper.jpg',4.36,2.422));
    for(const x of vertical.lifts){
      const roofY=vertical.cabinHeight+.45;
      fixture(south,plaster,-x,(HEIGHT+roofY)/2,0,vertical.cabinHalf*2+.13,HEIGHT-roofY,.25);
      const edge=(Math.abs(x)+vertical.cabinHalf+HALF_WIDTH)/2;
      fixture(south,walnut,-Math.sign(x)*edge,HEIGHT/2,0,2*(HALF_WIDTH-edge)+.1,HEIGHT,.28);
    }
  }else gallery(south, HALF_WIDTH * 2, painting('supper.jpg', 4.36, 2.422));
  gallery(west, HALF_DEPTH * 2, painting('liberty.png', 3.32, 2.66));
  gallery(east, HALF_DEPTH * 2, painting('creation.jpg', 3.98, 1.776));

  const north = wall(0, -HALF_DEPTH, 0);
  const front = batches(north);
  const windowHalfWidth = 12.7;
  const sill = 0.39;
  const header = 5.88;
  front.box(walnut, 0, sill / 2, 0.04, HALF_WIDTH * 2, sill, 0.33);
  front.box(walnut, 0, (header + HEIGHT) / 2, 0.04, HALF_WIDTH * 2, HEIGHT - header, 0.33);
  front.box(brass, 0, sill, 0.22, windowHalfWidth * 2, 0.055, 0.14);
  front.box(light, 0, header + 0.03, 0.15, windowHalfWidth * 2, 0.027, 0.125);
  for (const x of [-windowHalfWidth, -8.48, -4.24, 0, 4.24, 8.48, windowHalfWidth]) {
    const atEdge = Math.abs(x) === windowHalfWidth;
    front.box(atEdge ? walnut : dark, x, (header + sill) / 2, 0.04, atEdge ? 0.64 : 0.105, header - sill, 0.29);
    front.box(brass, x, (header + sill) / 2, 0.198, 0.035, header - sill, 0.044);
  }
  front.build();

  const stone = createStoneTexture();
  stone.wrapS = stone.wrapT = THREE.RepeatWrapping;
  const floorMat = standards(0xdfd0c2, 0.34, { metalness: 0.16, map: stone });
  const floor = surface(room, floorMat, HALF_WIDTH * 2, HALF_DEPTH * 2, 0, -0.019, 0);
  floor.name = 'Marble floor';
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const uv = floor.geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (uv.getX(i) - 0.5) * HALF_WIDTH * 0.32, (uv.getY(i) - 0.5) * HALF_DEPTH * 0.32);
  }

  const metal = new THREE.MeshBasicMaterial({ color: 0x202e3b });
  const metalEdge = new THREE.MeshBasicMaterial({ color: 0x46596b });
  const nightGlass = [0x23394b, 0x2e485a, 0x395367, 0x344f63].map(color => new THREE.MeshBasicMaterial({ color }));
  const officeGlass = [0x786250, 0x987758].map(color => new THREE.MeshBasicMaterial({ color }));
  const officeLight = new THREE.MeshBasicMaterial({ color: 0xd3ad7c });
  // Viewed from the outside, narrow translucent seams retain the outline of the glazing
  // without placing an opaque mullion between the camera and the local player.
  const glazing = texture(2048, 384, (ctx, w, h) => {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, 'rgba(117,164,207,0.25)');
    sky.addColorStop(0.48, 'rgba(93,137,178,0.06)');
    sky.addColorStop(1, 'rgba(42,79,114,0.18)');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    for (let i = 1; i < 12; i++) {
      const x = Math.round(i * w / 12);
      ctx.fillStyle = 'rgba(13,30,47,0.45)';
      ctx.fillRect(x - 1, 0, 3, h);
      ctx.fillStyle = 'rgba(173,209,240,0.36)';
      ctx.fillRect(x + 2, 0, 1, h);
    }
  });
  const loungeGlass = new THREE.MeshBasicMaterial({ map: glazing, transparent: true, depthWrite: false });
  const facades = [];
  for (const [side, half, face] of [[north, HALF_WIDTH, 0], [west, HALF_DEPTH, 1], [south, HALF_WIDTH, 2], [east, HALF_DEPTH, 3]]) {
    const exterior = wall(side.position.x, side.position.z, side.rotation.y);
    exterior.name = 'Tower curtain wall';
    facades.push(exterior);
    const skin = batches(exterior);
    const storyHeight = 3.45;
    const bays = 6;
    const bayWidth = half * 2 / bays;
    const stories = [HEIGHT + storyHeight / 2];
    for (let level = 0; level < 8; level++) stories.push(-storyHeight * (level + 0.5));
    for (const [level, y] of stories.entries()) {
      skin.box(metal, 0, y, 0.09, half * 2, storyHeight, 0.20);
      skin.box(metalEdge, 0, y + storyHeight / 2 - 0.06, -0.025, half * 2, 0.12, 0.10);
      for (let bay = 0; bay < bays; bay++) {
        const left = -half + bay * bayWidth;
        const lit = (bay * 5 + level * 3 + face) % 7 === 2 || (bay + level * 5 + face) % 9 === 0;
        for (let pane = 0; pane < 3; pane++) {
          const width = bayWidth / 3;
          const x = left + width * (pane + 0.5);
          const glass = lit ? officeGlass[(bay + pane) % officeGlass.length] :
            nightGlass[(bay + pane + level * 3 + face) % nightGlass.length];
          skin.box(glass, x, y + 0.08, -0.025, width - 0.045, storyHeight - 0.57, 0.045);
          if (lit) skin.box(officeLight, x, y + 0.9, -0.053, width * 0.55, 0.028, 0.025);
        }
        skin.box(metal, left + 0.045, y, -0.066, 0.09, storyHeight, 0.14);
      }
    }
    for (const y of [-0.20, HEIGHT + 0.14]) {
      skin.box(metal, 0, y, 0.09, half * 2, 0.34, 0.28);
      skin.box(metalEdge, 0, y + 0.13, -0.058, half * 2, 0.055, 0.052);
    }
    skin.build();
    if (side === north) {
      // Glass also faces the outside of the tower.
      const pane = surface(exterior, loungeGlass, windowHalfWidth * 2, header - sill, 0, (header + sill) / 2, -0.025);
      pane.rotation.y = Math.PI;
    }
  }

  const carpetMat = standards(0xffffff, 0.88, { metalness: 0.04, map: createCarpetTexture() });
  const carpet = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.012, 72), carpetMat);
  carpet.name = 'Woven table rug';
  carpet.position.set(0, 0.006, 0.15);
  carpet.scale.set(7.65, 1, 6.05);
  carpet.receiveShadow = true;
  room.add(carpet);
  const groundTrim = batches(room);
  for (const sign of [-1, 1]) {
    groundTrim.box(brass, 0, -0.016, sign * 11.47, 24.91, 0.008, 0.024);
    groundTrim.box(brass, sign * 12.44, -0.016, 0, 0.024, 0.008, 22.95);
  }
  groundTrim.build();

  const roof = new THREE.Group();
  room.add(roof);
  const ceiling = batches(roof);
  ceiling.box(ceilingPaint, 0, HEIGHT + 0.11, 0, HALF_WIDTH * 2, 0.22, HALF_DEPTH * 2);
  for (const x of [-8.25, 0, 8.25]) {
    ceiling.box(walnut, x, HEIGHT - 0.1, 0, 0.18, 0.21, 24.0);
  }
  for (const z of [-9.2, -4.6, 0, 4.6, 9.2]) {
    ceiling.box(walnut, 0, HEIGHT - 0.11, z, 25.9, 0.22, 0.17);
    for (const x of [-10.25, -5.25, 5.25, 10.25]) {
      ceiling.box(brass, x, HEIGHT - 0.14, z, 0.23, 0.10, 0.23);
      ceiling.box(light, x, HEIGHT - 0.199, z, 0.15, 0.018, 0.15);
    }
  }
  ceiling.build();

  const rack = new THREE.Group();
  rack.name = 'Baseball bat stand';
  rack.position.set(-9, 0, 4);
  room.add(rack);
  const stand = batches(rack);
  stand.box(dark, 0, 0.10, 0, 1.25, 0.20, 0.56);
  stand.box(walnut, 0, 0.25, 0, 1.14, 0.10, 0.49);
  stand.box(walnut, 0, 0.75, -0.17, 1.02, 0.93, 0.12);
  stand.box(leather, 0, 0.74, -0.087, 0.77, 0.76, 0.06);
  stand.box(brass, 0, 0.96, 0.004, 0.57, 0.06, 0.18);
  stand.box(brass, 0, 0.36, 0.004, 0.57, 0.06, 0.18);
  trimFrame(stand.box, brass, 0, 0.74, -0.047, 0.87, 0.83, 0.03, 0.035);
  stand.build();
  const opposite = rack.clone();
  opposite.position.x = 9;
  room.add(opposite);
  const cueLayout = vertical?.poolCueRack ?? fallbackCueRack;
  const cueStand = new THREE.Group();
  cueStand.name = 'Billiard cue stand';
  cueStand.position.set(cueLayout.x,0,cueLayout.z);
  cueStand.visible = false;
  room.add(cueStand);
  fixture(cueStand, walnut, 0, .095, 0, cueLayout.halfWidth * 2, .19, cueLayout.halfDepth * 2);
  fixture(cueStand, brass, 0, .16, cueLayout.halfDepth, 1.02, .028, .017);
  fixture(cueStand, brass, 0, .16, -cueLayout.halfDepth, 1.02, .028, .017);
  fixture(cueStand, dark, 0, .64, -.12, .13, 1.08, .13);
  fixture(cueStand, walnut, 0, 1.1, 0, .92, .19, .33);
  const cueDisplays = [deviceSign(cueStand, .86, .20, 0, 1.23, .132),
    deviceSign(cueStand, .86, .20, 0, 1.23, -.132, true)];
  const cues = [0, 1].map(i => {
    const cue = createPoolCue();
    cue.scale.y=CUE_LENGTH/new THREE.Box3().setFromObject(cue).max.y;
    cue.position.set((i * 2 - 1) * cueLayout.spacing, .19, 0);
    cueStand.add(cue);
    return cue;
  });
  const props = new Map();
  const initial = [-9.25, -8.75, 8.75, 9.25].map((x, id) => ({ id, x, y: 0, z: 4, rack: true }));

  return {
    liftKeys(index){return cabins[index]?.keys??[];},
    update(camera, bats = initial, walking = false, floor = 1, liftFrames = [], inside = false, game = 'poker', panelState = {}, poolState = {}) {
      cueStand.visible = game === 'pool';
      rack.visible=opposite.visible=!cueStand.visible;
      if (cueStand.visible) {
        const { slots = [0, 1], near = false, returning = false } = poolState;
        cues.forEach((cue, index) => { cue.visible = slots.includes(index); });
        const text = returning ? 'F · 归还球杆' : near ? 'F · 取球杆' : slots.length ? '球杆架' : '暂无空闲球杆';
        for (const display of cueDisplays) display(text);
      }
      if(vertical){const q=['pool','riichi','shanghai'].includes(game)?vertical.terminalMahjong:vertical.terminalPoker;terminal.position.set(q.x,0,q.z);terminal.rotation.y=Math.PI;}
      const layout=liftKeyLayout(panelState.floors||[],floor,panelState.floorNumber);
      const {keys,sign}=layout, pitch=Math.min(.78,3.72/keys.length);
      cabins.forEach((c,i)=>{
        const frame=liftFrames[i]||{phase:'idle'};
        const car=liftFrameVisual(frame,Number(sign));
        c.opening = car.here ? c.opening+(Number(car.open)-c.opening)*.15 : 0;
        for(const {item,side,start,end} of c.door)item.position.x=side*THREE.MathUtils.lerp(start,end,c.opening);
        c.sign(sign);
        c.carNumber(car.number==null?'—':`${car.number}F`);
        c.backing.scale.y=keys.length*pitch+.17;
        for(const key of c.keys){
          const {row,cap,frame:rim,label}=key;
          if(key.id==='call'){
            cap.userData.active=panelState.lift===i&&panelState.atCall&&car.callable;
            cap.material=panelState.focus==='call'&&cap.userData.active?light:glow;
            continue;
          }
          const item=keys[row], id=key.id=item?.id??null;
          cap.visible=rim.visible=label.mesh.visible=Boolean(item);
          cap.userData.active=Boolean(item&&car.open&&!item.current&&!panelState.atCall&&panelState.lift===i);
          if(!item)continue;
          cap.position.y=rim.position.y=label.mesh.position.y=(row-(keys.length-1)/2)*pitch;
          cap.scale.y=pitch-.08;rim.scale.y=pitch-.04;label.mesh.scale.y=pitch-.12;
          rim.material=panelState.lift===i&&panelState.focus===id?glow:brass;
          label(item.text,label.mesh.scale.y);
        }
      });
      const { x, y, z } = camera.position;
      // Only the fixed table view uses cutaway walls to frame the table.
      south.visible = walking || z < HALF_DEPTH;
      north.visible = walking || z > -HALF_DEPTH;
      west.visible = walking || x > -HALF_WIDTH;
      east.visible = walking || x < HALF_WIDTH;
      for (const facade of facades) facade.visible = walking;
      roof.visible = walking || y < HEIGHT - 0.25;
      for (const prop of props.values()) prop.visible = false;
      for (const { id, x, y, z, rack: onRack } of cueStand.visible?[]:bats) {
        let prop = props.get(id);
        if(!prop){prop=createBaseballBat();room.add(prop);props.set(id,prop);}
        prop.visible = true;
        if (onRack) {
          prop.position.set(x, 0.32, z + 0.10);
          prop.rotation.set(0, 0, id % 2 ? -0.12 : 0.12);
        } else {
          const roll = Math.PI / 2 + y * 3;
          const yaw = id * 1.2 + 0.4;
          prop.rotation.set(0, yaw, roll, 'YXZ');
          prop.position.set(x, y + 0.115, z);
          prop.translateY(-0.625);
        }
      }
    }
  };
}
