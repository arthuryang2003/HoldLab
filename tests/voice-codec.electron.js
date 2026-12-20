'use strict';
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { app, BrowserWindow } = require('electron');
const { validVoiceFrame } = require('../src/server/voicePacket');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, partition:'voice-codec-smoke' } });
  await win.loadFile(join(__dirname, 'voice-codec.html'));
  const result = await win.webContents.executeJavaScript(`(async () => {
    const cfg={codec:'opus',sampleRate:16000,numberOfChannels:1,bitrate:16000,opus:{frameDuration:20000,signal:'voice',application:'voip'}};
    const decCfg={codec:'opus',sampleRate:48000,numberOfChannels:1};
    const encSupport=await AudioEncoder.isConfigSupported(cfg);
    const decSupport=await AudioDecoder.isConfigSupported(decCfg);
    if(!encSupport.supported||!decSupport.supported)return {encSupport,decSupport};
    return new Promise((resolve,reject)=>{
      const summaries=[], rendered=[];
      const close=()=>{encoder.close();decoder.close();};
      const decoder=new AudioDecoder({output(data){
        const pcm=new Float32Array(data.numberOfFrames);
        data.copyTo(pcm,{planeIndex:0,format:'f32-planar'});
        rendered.push({frames:data.numberOfFrames,rate:data.sampleRate,peak:Math.max(...pcm.map(Math.abs))});data.close();
      },error:reject});
      decoder.configure(decCfg);
      const encoder=new AudioEncoder({output(chunk){
        const bytes=new Uint8Array(chunk.byteLength);chunk.copyTo(bytes);
        summaries.push({len:bytes.length,toc:bytes[0],duration:chunk.duration});
        decoder.decode(chunk);
      },error:reject});
      encoder.configure(encSupport.config);
      for(let i=0;i<50;i++){
        const data=Float32Array.from({length:320},(_,j)=>.25*Math.sin((i*320+j)*.09)*(1+Math.sin((i*320+j)*.004)));
        const audio=new AudioData({format:'f32',sampleRate:16000,numberOfFrames:320,numberOfChannels:1,timestamp:i*20000,data});
        encoder.encode(audio);audio.close();
      }
      encoder.flush().then(()=>decoder.flush()).then(async()=>{
        const count=rendered.length;
        decoder.decode(new EncodedAudioChunk({type:'key',timestamp:count*20000,duration:20000,data:Uint8Array.of(0xf8,0xff,0xfe)}));
        await decoder.flush();
        const knownGood=rendered.length===count+1&&rendered.at(-1).frames===960;
        close();resolve({summaries,rendered:rendered.slice(0,count),knownGood,encSupport,decSupport});
      }).catch(reject);
    });
  })()`);
  assert.equal(result.encSupport.supported,true);
  assert.equal(result.decSupport.supported,true);
  assert.equal(result.knownGood,true,'the decoder health-check packet decodes to a native 20 ms buffer');
  assert.ok(result.summaries.length>=50);
  assert.ok(result.rendered.some(f=>f.peak>.1));
  assert.ok(result.rendered.every(f=>f.frames===960&&f.rate===48000));
  assert.ok(result.summaries.every(f=>f.duration===20000&&f.len<=256));
  const sum=result.summaries.reduce((a,p)=>a+p.len,0);
  console.log('VOICE_OPUS_OK',JSON.stringify({electron:process.versions.electron,frames:result.rendered.length,bytes:sum,toc:[...new Set(result.summaries.map(p=>p.toc))]}));
  const integration=await win.webContents.executeJavaScript(`(async () => {
    const NativeContext=AudioContext, NativeEncoder=AudioEncoder, playback=[], frames=[], gates=[];
    let processor, uncongested=true, encodes=0, speakerContext, latestPlaybackEnd=0;
    window.AudioEncoder=class extends NativeEncoder {
      encode(data){encodes++;return super.encode(data);}
    };
    // Use a real media stream and Web Audio graph, with deterministic capture samples
    // instead of opening the machine's physical microphone or asking for permission.
    const micContext=new NativeContext({sampleRate:48000});
    const mic=micContext.createMediaStreamDestination();
    navigator.mediaDevices.getUserMedia=async()=>mic.stream;
    window.AudioContext=class extends NativeContext {
      constructor(options){super({...options,sampleRate:48000});}
      createScriptProcessor(...args){
        processor=super.createScriptProcessor(...args);
        Object.defineProperty(processor,'onaudioprocess',{writable:true,value:null});
        return processor;
      }
      createBufferSource(){
        const item=super.createBufferSource(), start=item.start.bind(item);
        item.start=(...args)=>{
          speakerContext=this;latestPlaybackEnd=args[0]+item.buffer.duration;
          playback.push({rate:item.buffer.sampleRate,peak:Math.max(...item.buffer.getChannelData(0).map(Math.abs))});return start(...args);
        };
        return item;
      }
    };
    const callback={spatial:()=>({gain:1,pan:0}),changeScope(){}};
    const rx=window.HoldLabVoice({...callback,transmit(){}});
    const tx=window.HoldLabVoice({...callback,canTransmit:()=>uncongested,onMicChange:v=>gates.push(v),
      transmit(audio,crossFloor,codec){frames.push({audio,crossFloor,codec});rx.receive({audio,codec,floor:1,speaker:'alice'});} });
    const local=document.createElement('div'),remote=document.createElement('div');document.body.append(local,remote);
    tx.attach(local,true);rx.attach(remote);tx.changeFloor(1);rx.changeFloor(1);
    const supported=await tx.supportsOpus();tx.setCodecAvailability(supported);
    await Promise.all([local.children[0].onclick(),remote.children[0].onclick()]);await local.children[1].onclick();
    if(!supported||!gates[0])throw Error('voice pipeline did not start: '+local.children[3].textContent);
    const feed=values=>processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>values}});
    const silence=new Float32Array(960), tone=Float32Array.from(silence,(_,j)=>.35*Math.sin(j*Math.PI/60));
    async function until(predicate,label) {
      const deadline=performance.now()+6000;
      while(!predicate()) {
        if(performance.now()>deadline)throw Error('voice pipeline timeout: '+label+'; encodes='+encodes+', packets='+frames.length);
        await new Promise(resolve=>setTimeout(resolve,5));
      }
    }
    for(let i=0;i<20;i++)feed(silence);
    const idle=encodes;
    uncongested=false;for(let i=0;i<20;i++)feed(tone);
    const congested=encodes;
    uncongested=true;
    // Wait for the native callback before adding the next frame. The codec's
    // bounded queue must not depend on timer precision or concurrent CPU load.
    for(let i=0;i<16;i++){
      feed(i<12?tone:silence);
      await until(()=>frames.length===i+1,'packet '+(i+1));
    }
    const tail=frames.length;
    for(let i=0;i<20;i++)feed(silence);
    const afterTail=encodes;
    await until(()=>playback.some(x=>x.rate===48000&&x.peak>.1),'native Opus playback');
    await until(()=>speakerContext?.currentTime>=latestPlaybackEnd,'Opus playout backlog drain');
    tx.setCodecAvailability(false);feed(tone);
    await until(()=>playback.some(x=>x.rate===16000&&x.peak>.1),'legacy PCM playback');
    const mode=local.querySelectorAll('select')[1];mode.value='ptt';mode.onchange();
    const beforePTT=frames.length;feed(tone);const keyUp=frames.length;
    tx.setTalkKey(true);feed(tone);const keyDown=frames.length;
    tx.setTalkKey(false);feed(tone);const released=frames.length;
    tx.changeFloor(2);feed(tone);const moved=frames.length;
    tx.changeFloor(0);rx.changeFloor(0);await micContext.close();
    return {supported,frames,playback,gates,idle,congested,tail,afterTail,beforePTT,keyUp,keyDown,released,moved};
  })()`,true);
  assert.equal(integration.supported,true);
  assert.deepEqual(integration.gates,[true,false]);
  assert.equal(integration.idle,0);assert.equal(integration.congested,0);
  assert.equal(integration.tail,16,'12 active frames plus four 20 ms tail frames');
  assert.ok(integration.frames.slice(0,integration.tail).every(p=>p.codec==='opus'));
  assert.equal(integration.afterTail,integration.tail);
  assert.ok(integration.playback.some(x=>x.rate===48000&&x.peak>.1),'decoded signal reached the receive audio graph');
  assert.ok(integration.playback.some(x=>x.rate===16000&&x.peak>.1),'PCM fallback reached the receive audio graph');
  assert.ok(integration.frames.every(x=>validVoiceFrame(x.audio,x.codec)));
  assert.equal(integration.keyUp,integration.beforePTT);
  assert.equal(integration.keyDown,integration.keyUp+1);
  assert.equal(integration.released,integration.keyDown);
  assert.equal(integration.moved,integration.released);
  console.log('VOICE_PIPELINE_OK',JSON.stringify({opusFrames:integration.tail,outputs:integration.playback.length,
    bytes:integration.frames.slice(0,integration.tail).reduce((a,p)=>a+p.audio.length,0)}));
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
