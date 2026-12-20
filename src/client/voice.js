(function () {
  'use strict';
  const RATE = 16000, N = 320, FRAME_US = 20000, OPUS_MAX = 256;
  const OPUS_ENCODE = { codec:'opus', sampleRate:RATE, numberOfChannels:1, bitrate:16000,
    opus:{frameDuration:FRAME_US, signal:'voice', application:'voip'} };
  // Raw Opus packets without an Ogg header use the native Opus clock.
  const OPUS_DECODE = { codec:'opus', sampleRate:48000, numberOfChannels:1 };
  const encode64 = bytes => btoa(String.fromCharCode(...bytes));
  function opusToc20Mono(toc) {
    const config=toc>>3;
    return (toc&7)===0&&(config<12?config%4===1:config<16?config%2===1:config%4===3);
  }

  window.HoldLabVoice = function ({ transmit, canTransmit = () => true, onCodecFailure, spatial, changeScope, identify, onTalkers, onMicChange }) {
    let ctx, mic, node, source, silent, activation = 0, listenActivation = 0;
    let enabled = false, recording = false, opening = false, floor = 0, notice = '';
    let encoder, opusSupport, opusAvailable = false, codecFailed = false, resetCapture;
    let decoderCheck, decoderCheckAt = -Infinity;
    async function supportsOpus() {
      if (codecFailed) return false;
      opusSupport ??= (async () => {
        if (typeof AudioData !== 'function' || typeof EncodedAudioChunk !== 'function') return false;
        try {
          const [enc, dec] = await Promise.all([AudioEncoder.isConfigSupported(OPUS_ENCODE), AudioDecoder.isConfigSupported(OPUS_DECODE)]);
          return enc.supported && dec.supported;
        } catch (_) { return false; }
      })();
      return await opusSupport && !codecFailed;
    }
    function closeCodec(codec) {
      try { if (codec && codec.state !== 'closed') codec.close(); } catch (_) {}
    }
    function stopEncoder() { const current=encoder; encoder=null; closeCodec(current); }
    function useOpus(next) {
      if (opusAvailable === next) return;
      opusAvailable=next;
      stopEncoder();
    }
    function fallback() {
      if (codecFailed) return;
      codecFailed=true;
      useOpus(false);
      onCodecFailure?.();
    }
    function sendFrame(packet, timestamp) {
      if (!canTransmit()) return;
      if (opusAvailable && !codecFailed) {
        let data;
        try {
          if (!encoder) {
            const current=new AudioEncoder({
              output(chunk) {
                if (encoder!==current || !recording || (mode==='ptt'&&!down) || !canTransmit()) return;
                if (chunk.byteLength<2 || chunk.byteLength>OPUS_MAX || chunk.duration!==FRAME_US) { fallback(); return; }
                const bytes=new Uint8Array(chunk.byteLength);chunk.copyTo(bytes);
                if(!opusToc20Mono(bytes[0])){fallback();return;}
                transmit(encode64(bytes),crossFloor,'opus');
              },
              error() { if(encoder===current)fallback(); }
            });
            encoder=current;
            current.configure(OPUS_ENCODE);
          }
          if (encoder.encodeQueueSize>=3) return;
          data=new AudioData({format:'f32',sampleRate:RATE,numberOfFrames:N,numberOfChannels:1,timestamp,data:packet});
          encoder.encode(data);
          return;
        } catch (_) { fallback(); }
        finally { data?.close(); }
      }
      const bytes=new Uint8Array(N*2), pcm=new DataView(bytes.buffer);
      for(let i=0;i<N;i++)pcm.setInt16(i*2,Math.round(packet[i]*32767),true);
      transmit(encode64(bytes),crossFloor);
    }
    let output=1, device='', mode='open', down=false, meter=0;
    try{const f=JSON.parse(localStorage.getItem('holdlab_voice_settings'));if(f){output=Math.max(0,Math.min(1,Number(f.output)||0));device=String(f.device||'');mode=f.mode==='ptt'?'ptt':'open';}}catch(_){};
    const muted=new Set();
    let roster=null, rosterKey='';
    function setMuted(uid,value){
      if(value){
        muted.add(uid);const peer=peers.get(uid);
        if(peer){clearPeer(peer);peers.delete(uid);}
        talkers.delete(uid);renderTalkers();
      }else muted.delete(uid);
    }
    function setMembers(members=[],self){
      if(!roster)return;
      const live=members.filter(m=>m.micOn);
      const key=JSON.stringify([self,live.map(({uid,nickname,floor})=>[uid,nickname,floor])]);
      if(key===rosterKey)return;
      rosterKey=key;
      const heading=document.createElement('strong');heading.textContent=`当前开麦 · ${live.length}`;
      roster.replaceChildren(heading);
      for(const {uid,nickname,floor} of live){
        const row=document.createElement('div'), name=document.createElement('span');
        name.textContent=`${nickname} · ${floor}F${uid===self?' · 我':''}`;row.append(name);
        if(uid!==self){
          const b=document.createElement('button');b.type='button';b.className='btn small ghost';
          const refresh=()=>{b.textContent=muted.has(uid)?'取消静音':'静音';b.setAttribute('aria-pressed',String(muted.has(uid)));};
          b.onclick=()=>{setMuted(uid,!muted.has(uid));refresh();};refresh();row.append(b);
        }
        roster.append(row);
      }
    }
    const talkers=new Map();let hud, expiryTimer;
    function save(){try{localStorage.setItem('holdlab_voice_settings',JSON.stringify({output,device,mode}));}catch(_){}}
    function renderTalkers(){
      if(hud){hud.textContent=[...talkers.values()].map(v=>v.name+' · '+v.floor+'F').join('   /   ');hud.hidden=!talkers.size;}
      onTalkers?.(new Set(talkers.keys()));
    }
    function clearTalkers(){clearTimeout(expiryTimer);expiryTimer=null;talkers.clear();renderTalkers();}
    function active(id,name,from){
      const changed=!talkers.has(id);talkers.set(id,{name,floor:from,until:Date.now()+390});if(changed)renderTalkers();
      if(!expiryTimer)expiryTimer=setTimeout(function tick(){
        let dirty=false;for(const [k,v]of talkers)if(v.until<=Date.now()){talkers.delete(k);dirty=true;}
        if(dirty)renderTalkers();expiryTimer=talkers.size?setTimeout(tick,130):null;
      },130);
    }
    let crossFloor = false, isHost = false;
    const peers = new Map(), controls = [];
    function getContext() {
      if (!ctx || ctx.state === 'closed') ctx = new AudioContext({ latencyHint: 'interactive' });
      return ctx;
    }
    function refresh() {
      for (const ui of controls) {
        ui.listen.textContent = enabled ? '关闭语音' : '开启语音';
        ui.listen.setAttribute('aria-pressed', String(enabled));
        ui.mic.textContent = recording ? '关闭麦克风' : '打开麦克风';
        ui.mic.setAttribute('aria-pressed', String(recording));
        ui.mic.disabled = !enabled;
        ui.scope.textContent = crossFloor ? '范围：全房' : '范围：仅本层';
        ui.scope.disabled = !isHost;
        ui.scope.title = isHost ? '切换房间的语音范围' : '仅房主可更改语音范围';
        ui.scope.setAttribute('aria-pressed', String(crossFloor));
        ui.status.textContent = notice || (floor ? (recording ? mode==='ptt'?'按住 V 讲话':'麦克风已开' : '麦克风已关闭') : '加入房间后可开启语音');
        ui.listen.disabled=!floor;
        if(ui.meter)ui.meter.value=meter;
      }
    }
    function clearPeer(peer) {
      const decoder=peer.decoder;peer.decoder=null;closeCodec(decoder);
      for (const item of peer.active) { item.onended=null; try{item.stop();}catch(_){} item.disconnect(); }
      peer.gain.disconnect(); peer.pan.disconnect(); peer.active.clear();
    }
    function clearAudio() {
      for (const peer of peers.values()) clearPeer(peer);
      peers.clear(); clearTalkers();
    }
    function stopMic() {
      ++activation;
      opening=false;stopEncoder();resetCapture=null;
      if (node) { node.onaudioprocess = null; node.disconnect(); }
      source?.disconnect(); silent?.disconnect();
      mic?.getTracks().forEach(track => track.stop());
      node = source = silent = mic = null;
      if(recording)onMicChange?.(false);
      recording = false;down=false;meter=0;if(talkers.delete('self'))renderTalkers();
    }
    async function setListen(on) {
      notice='';
      const ticket=++listenActivation;
      if (!on) { enabled=false; stopMic(); clearAudio(); refresh(); return; }
      if (!floor) return;
      try { const audio=getContext(); await audio.resume(); if(ticket===listenActivation)enabled=!!floor; }
      catch (_) { if(ticket===listenActivation){notice='无法启动语音播放';enabled=false;} }
      refresh();
    }
    async function toggleMic() {
      if (!enabled || !floor) return;
      notice='';
      if (recording || opening) { stopMic(); refresh(); return; }
      opening=true;
      const ticket=++activation;
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境无法访问麦克风');
        const media=await navigator.mediaDevices.getUserMedia({ audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true,...(device?{deviceId:{exact:device}}:{})} });
        if (ticket!==activation || !enabled || !floor) { media.getTracks().forEach(t=>t.stop()); return; }
        mic=media;
        const audio=getContext(); await audio.resume();
        if(ticket!==activation) return;
        source=audio.createMediaStreamSource(mic);
        // ScriptProcessor works in Electron's packaged file:// renderer; the
        // zero-gain sink keeps the callback alive without local sidetone.
        node=audio.createScriptProcessor(1024,1,1);
        silent=audio.createGain(); silent.gain.value=0;
        source.connect(node); node.connect(silent); silent.connect(audio.destination);
        const ratio=audio.sampleRate/RATE, packet=new Float32Array(N);
        let at=0, weighted=0, elapsed=0, energy=0, timestamp=0, tail=0;
        resetCapture=()=>{at=0;energy=0;weighted=0;elapsed=0;tail=0;meter=0;};
        node.onaudioprocess=e=>{
          if(!recording||!enabled||!floor||(mode==='ptt'&&!down))return;
          for(const sample of e.inputBuffer.getChannelData(0)) {
            let remaining=1;
            while (remaining>0.000001) {
              const duration=Math.min(remaining,ratio-elapsed);
              weighted+=sample*duration; elapsed+=duration;remaining-=duration;
              if(elapsed+0.000001<ratio)continue;
              const v=Math.max(-1,Math.min(1,weighted/ratio));
              elapsed=0;weighted=0;
              energy+=v*v; packet[at++]=v;
              if(at!==N)continue;
              const mean=energy/N;
              meter=Math.min(1,Math.sqrt(mean)*5);
              for(const ui of controls)if(ui.meter)ui.meter.value=meter;
              // An 80 ms tail preserves quiet consonants without holding the
              // gate open indefinitely on steady, low-level background noise.
              if(mean>0.000009) { tail=5;active('self','我',floor); }
              if(tail>0){sendFrame(packet,timestamp);tail--;}
              timestamp+=FRAME_US;
              at=0;energy=0;
            }
          }
        };
        opening=false;recording=true;onMicChange?.(true);
        mic.getAudioTracks()[0]?.addEventListener('ended',()=>{if(ticket===activation){ stopMic(); notice='麦克风已断开';refresh(); }});
      } catch (err) {
        if(ticket!==activation)return;
        stopMic(); notice=err?.name==='NotAllowedError'?'麦克风权限未授予':err?.name==='NotFoundError'?'未找到麦克风':'无法打开麦克风';
      }
      refresh();
    }
    function place(peer, id) {
      const { gain, pan }=peer.floor === floor ? spatial(id, floor) : { gain: 0.8, pan: 0 };
      peer.gain.gain.setTargetAtTime(gain*output,ctx.currentTime,.035);
      peer.pan.pan.setTargetAtTime(pan,ctx.currentTime,.035);
    }
    function play(peer, sid, audio) {
      const now=ctx.currentTime;
      if(peer.end-now>.17)return;
      place(peer,sid);
      const item=ctx.createBufferSource();item.buffer=audio;item.connect(peer.gain);
      const start=peer.end<=now?now+.034:peer.end;
      peer.end=start+FRAME_US/1e6;peer.active.add(item);
      item.onended=()=>{peer.active.delete(item);item.disconnect();};item.start(start);
      const position=spatial(sid,floor);
      if(peer.floor!==floor||position.gain>.06)active(sid,identify?.(sid)||position.name||'玩家',peer.floor);
    }
    async function checkDecoder() {
      let decoder, decoded=false;
      try {
        decoder=new AudioDecoder({output(data){
          decoded=data.sampleRate===OPUS_DECODE.sampleRate&&data.numberOfChannels===1&&data.numberOfFrames===960;
          data.close();
        },error(){}});
        decoder.configure(OPUS_DECODE);
        // Standard 20 ms Opus silence packet. Corrupt remote input must not
        // downgrade a decoder that still works with a known-good packet.
        decoder.decode(new EncodedAudioChunk({type:'key',timestamp:0,duration:FRAME_US,data:Uint8Array.of(0xf8,0xff,0xfe)}));
        await decoder.flush();
        return decoded;
      } catch (_) { return false; }
      finally { closeCodec(decoder); }
    }
    function decoderFailed(peer, decoder, error) {
      if (peer.decoder!==decoder) return;
      peer.decoder=null;closeCodec(decoder);
      if (error?.name==='NotSupportedError') { fallback();return; }
      if (++peer.decoderErrors<3 || decoderCheck || Date.now()-decoderCheckAt<10_000) return;
      decoderCheckAt=Date.now();
      decoderCheck=checkDecoder().then(ok=>{if(!ok)fallback();}).finally(()=>{decoderCheck=null;});
    }
    function decodeOpus(peer,sid,bytes) {
      if(peer.decoder?.decodeQueueSize>=3)return;
      try {
        if(!peer.decoder){
          const decoder=new AudioDecoder({
            output(data) {
              try {
                if(peer.decoder!==decoder || peers.get(sid)!==peer)return;
                if(data.numberOfChannels!==1||data.sampleRate!==OPUS_DECODE.sampleRate||data.numberOfFrames!==960){
                  decoderFailed(peer,decoder);return;
                }
                const audio=ctx.createBuffer(1,data.numberOfFrames,data.sampleRate);
                data.copyTo(audio.getChannelData(0),{planeIndex:0,format:'f32-planar'});
                peer.decoderErrors=0;
                play(peer,sid,audio);
              } catch (error) { decoderFailed(peer,decoder,error); }
              finally { data.close(); }
            },
            error(error) { decoderFailed(peer,decoder,error); }
          });
          peer.decoder=decoder;
          decoder.configure(OPUS_DECODE);
        }
        const timestamp=peer.nextTimestamp;
        peer.nextTimestamp+=FRAME_US;
        peer.decoder.decode(new EncodedAudioChunk({type:'key',timestamp,duration:FRAME_US,data:bytes}));
      } catch (error) { decoderFailed(peer,peer.decoder,error); }
    }
    return {
      setMembers,setMuted,supportsOpus,
      setCodecAvailability(value){useOpus(value===true);},
      bindHud(container) { hud=container;renderTalkers(); },
      setTalkKey(pressed) {
        if(mode==='ptt' && down && !pressed){stopEncoder();resetCapture?.();refresh();}
        down=pressed;
      },
      attach(container, settings = false) {
        const listen=document.createElement('button'), input=document.createElement('button'), scope=document.createElement('button'), status=document.createElement('small');
        listen.type=input.type=scope.type='button'; listen.className=input.className=scope.className='btn small ghost';
        listen.onclick=()=>setListen(!enabled); input.onclick=toggleMic;
        scope.onclick=()=>{ if(isHost)changeScope(!crossFloor); };
        status.setAttribute('aria-live','polite'); container.append(listen,input,scope,status);
        const ui={listen,mic:input,scope,status};controls.push(ui);
        if(settings){
          roster=document.createElement('section');roster.id='voice-roster';container.append(roster);setMembers();
          const opts=document.createElement('div');opts.className='voice-options';
          function field(label,el){const l=document.createElement('label');l.append(document.createTextNode(label),el);opts.append(l);}
          const range=document.createElement('input');range.type='range';range.min=0;range.max=100;range.value=Math.round(output*100);
          range.oninput=()=>{output=range.valueAsNumber/100;if(!output)clearAudio();else if(ctx)for(const [id,p] of peers)place(p,id);save();};field('语音音量',range);
          const micSelect=document.createElement('select');micSelect.add(new Option('系统默认',''));
          async function devices(){try{const all=await navigator.mediaDevices?.enumerateDevices();if(!all)return;micSelect.replaceChildren(new Option('系统默认',''));for(const x of all.filter(x=>x.kind==='audioinput'&&x.deviceId&&x.deviceId!=='default'))micSelect.add(new Option(x.label||`麦克风 ${micSelect.length}`,x.deviceId));micSelect.value=device;}catch(_){}}
          micSelect.onfocus=devices;micSelect.onchange=()=>{device=micSelect.value;stopMic();notice='已更换设备，请重新开麦';save();refresh();};field('输入设备',micSelect);
          const modeSelect=document.createElement('select');modeSelect.add(new Option('自由麦','open'));modeSelect.add(new Option('按住 V 讲话','ptt'));modeSelect.value=mode;
          modeSelect.onchange=()=>{mode=modeSelect.value;down=false;stopEncoder();resetCapture?.();save();refresh();};field('说话方式',modeSelect);
          const bar=document.createElement('meter');bar.min=0;bar.max=1;bar.value=0;ui.meter=bar;field('麦克风电平',bar);
          container.append(opts);
        }
        refresh();
      },
      setScope(next, host) {
        isHost=host;
        if(next!==crossFloor){
          crossFloor=next;stopEncoder();resetCapture?.();clearAudio();
          if(next){ stopMic(); if(enabled)notice='已切换全房语音，请确认后重新开麦'; }
          else notice='';
        }
        refresh();
      },
      changeFloor(next) {
        if(next===floor)return;
        ++listenActivation;useOpus(false);stopMic();clearAudio();notice='';floor=next;
        if(!next){muted.clear();setMembers();enabled=false;crossFloor=false;isHost=false;if(ctx?.state!=='closed')ctx?.close().catch(()=>{});ctx=null;}
        refresh();
      },
      update() { if(ctx)for(const [id,peer] of peers) place(peer,id); },
      retain(ids) { for(const [id,p] of peers)if(!ids.has(id)){clearPeer(p);peers.delete(id);talkers.delete(id);}renderTalkers(); },
      receive(frame) {
        if(!output||!enabled||!ctx||ctx.state!=='running'||!Number.isInteger(frame.floor)||frame.floor<1||
           (!crossFloor&&frame.floor!==floor)||typeof frame.speaker!=='string'||muted.has(frame.speaker)||typeof frame.audio!=='string') return;
        const opus=frame.codec==='opus';
        if(opus ? (codecFailed||typeof AudioDecoder!=='function'||typeof EncodedAudioChunk!=='function'||frame.audio.length<4||frame.audio.length>344)
          : (frame.codec!==undefined||frame.audio.length!==856)) return;
        let bytes;try{bytes=atob(frame.audio);}catch(_){return;}
        if(opus ? (bytes.length<2||bytes.length>OPUS_MAX||!opusToc20Mono(bytes.charCodeAt(0))) : bytes.length!==N*2)return;
        const sid=frame.speaker;
        let peer=peers.get(sid);
        if(peer && peer.floor!==frame.floor){clearPeer(peer);peer=null;}
        if(!peer){
          const gain=ctx.createGain(), pan=ctx.createStereoPanner(); gain.connect(pan);pan.connect(ctx.destination);
          peer={gain,pan,end:0,floor:frame.floor,active:new Set(),decoder:null,decoderErrors:0,nextTimestamp:0};peers.set(sid,peer);
        }
        if(peer.end-ctx.currentTime>.17)return;
        if(opus){decodeOpus(peer,sid,Uint8Array.from(bytes,v=>v.charCodeAt(0)));return;}
        if(peer.decoder){const decoder=peer.decoder;peer.decoder=null;closeCodec(decoder);}
        const audio=ctx.createBuffer(1,N,RATE), ch=audio.getChannelData(0);
        for(let i=0;i<N;i++)ch[i]=((bytes.charCodeAt(2*i)|(bytes.charCodeAt(2*i+1)<<8))<<16>>16)/32768;
        play(peer,sid,audio);
      }
    };
  };
})();
