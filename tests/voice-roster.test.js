'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{join}=require('node:path');

test('authoritative mic roster supports local per-player mute, immediate interruption and unmute',async()=>{
  const make=()=>({children:[],append(...nodes){this.children.push(...nodes);},add(node){this.append(node);},replaceChildren(...nodes){this.children=nodes;},setAttribute(){}});
  const container=make(),local=[],played=[],stopped=[];
  const node=()=>({gain:{setTargetAtTime(){}},pan:{setTargetAtTime(){}},connect(){},disconnect(){}});
  class Audio {
    currentTime=1;state='running';destination=node();sampleRate=16000;
    async resume(){} async close(){}
    createGain=node;createStereoPanner=node;createMediaStreamSource=node;createScriptProcessor=node;
    createBuffer(){return {getChannelData:()=>new Float32Array(320)};}
    createBufferSource(){let id;return {...node(),start(){id=played.length;played.push(id);},stop(){stopped.push(id);}};}
  }
  const window={};
  vm.runInNewContext(readFileSync(join(__dirname,'../src/client/voice.js'),'utf8'),{window,Option:class {constructor(text,value){Object.assign(this,{text,value});}},AudioContext:Audio,setTimeout,clearTimeout,atob,document:{createElement:make,createTextNode:make},navigator:{mediaDevices:{async getUserMedia(){const track={stop(){},addEventListener(){}};return {getTracks:()=>[track],getAudioTracks:()=>[track]};}}}});
  const voice=window.HoldLabVoice({transmit(){},spatial:()=>({gain:1,pan:0}),changeScope(){},onMicChange:v=>local.push(v)});
  voice.attach(container,true);voice.changeFloor(1);
  try {
    await container.children[0].onclick();await container.children[1].onclick();
    assert.deepEqual(local,[true]);
    const roster=container.children.find(n=>n.id==='voice-roster');
    const members=[{uid:'a',floor:1,nickname:'A',micOn:true},{uid:'b',floor:1,nickname:'B',micOn:true},{uid:'c',floor:1,nickname:'C',micOn:false}];
    voice.setMembers(members,'self');assert.equal(roster.children.length,3);
    const mute=roster.children[1].children[1];
    voice.setMembers(members,'self');assert.equal(roster.children[1].children[1],mute);
    const audio=Buffer.alloc(640,1).toString('base64');
    const receive=speaker=>voice.receive({speaker,floor:1,audio});
    receive('a');receive('b');assert.deepEqual(played,[0,1]);
    mute.onclick();assert.deepEqual(stopped,[0]);
    receive('a');receive('b');assert.deepEqual(played,[0,1,2]);
    mute.onclick();receive('a');assert.deepEqual(played,[0,1,2,3]);
    voice.changeFloor(2);assert.deepEqual(local,[true,false]);
  }finally{voice.changeFloor(0);}
});
