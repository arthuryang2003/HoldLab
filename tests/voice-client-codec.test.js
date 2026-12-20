'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{join}=require('node:path');
const source=readFileSync(join(__dirname,'../src/client/voice.js'),'utf8');

async function listener(t) {
  const look=()=>({children:[],append(...nodes){this.children.push(...nodes);},setAttribute(){}});
  const node=()=>({gain:{setTargetAtTime(){}},pan:{setTargetAtTime(){}},connect(){},disconnect(){}});
  let mode='healthy', probes=0, failures=0, streams=0;
  const bad=Object.assign(new Error('bad data'),{name:'EncodingError'});
  class Decoder {
    static async isConfigSupported(){return {supported:true};}
    constructor(callbacks){this.callbacks=callbacks;this.state='unconfigured';}
    configure(){
      if(mode==='unsupported')throw Object.assign(new Error('codec stopped'),{name:'NotSupportedError'});
      this.state='configured';
    }
    decode({data}){
      const probe=data[0]===0xf8;
      probes+=Number(probe);streams+=Number(!probe);
      this.decoded=new Promise(resolve=>queueMicrotask(()=>{
        if(probe&&mode==='failed'){this.state='closed';this.callbacks.error(bad);resolve(false);}
        else if(probe){this.callbacks.output({sampleRate:48000,numberOfChannels:1,numberOfFrames:960,close(){}});resolve(true);}
        else {this.state='closed';this.callbacks.error(bad);resolve(false);}
      }));
    }
    async flush(){if(!await this.decoded)throw bad;}
    close(){this.state='closed';}
  }
  class Audio {
    currentTime=1;state='running';destination=node();sampleRate=48000;
    async resume(){} async close(){}
    createGain=node;createStereoPanner=node;
  }
  const window={};
  vm.runInNewContext(source,{window,AudioContext:Audio,AudioDecoder:Decoder,AudioData:class{},AudioEncoder:Decoder,
    EncodedAudioChunk:class{constructor(x){Object.assign(this,x);}},setTimeout,clearTimeout,atob,
    document:{createElement:look}});
  const voice=window.HoldLabVoice({transmit(){},spatial:()=>({gain:1,pan:0}),changeScope(){},onCodecFailure(){failures++;}});
  const ui=look();voice.attach(ui);voice.changeFloor(1);await ui.children[0].onclick();
  t.after(()=>voice.changeFloor(0));
  async function packet() {
    voice.receive({speaker:'remote',floor:1,codec:'opus',audio:Buffer.from([72,1]).toString('base64')});
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {voice, packet, selectMode:x=>{mode=x;}, counts:()=>({probes,failures,streams})};
}

test('corrupt Opus packets do not cause PCM downgrade when a known-good packet decodes',async t=>{
  const h=await listener(t);
  assert.equal(await h.voice.supportsOpus(),true);
  for(let i=0;i<2;i++)await h.packet();
  assert.deepEqual(h.counts(),{probes:0,failures:0,streams:2});
  for(let i=0;i<4;i++)await h.packet();
  assert.deepEqual(h.counts(),{probes:1,failures:0,streams:6});
  assert.equal(await h.voice.supportsOpus(),true);
});

test('three consecutive Opus errors plus a failed self-check notify one PCM downgrade',async t=>{
  const h=await listener(t);h.selectMode('failed');
  for(let i=0;i<4;i++)await h.packet();
  assert.deepEqual(h.counts(),{probes:1,failures:1,streams:3});
  assert.equal(await h.voice.supportsOpus(),false);
});

test('explicit WebCodecs decoder unsupported error requests immediate PCM downgrade',async t=>{
  const h=await listener(t);h.selectMode('unsupported');
  await h.packet();
  assert.deepEqual(h.counts(),{probes:0,failures:1,streams:0});
  assert.equal(await h.voice.supportsOpus(),false);
});
