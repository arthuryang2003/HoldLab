'use strict';

module.exports=async function clubSmoke({argv,js,until,verifyControls,shot,getRoom,wc}){
  const pool=argv.includes('--smoke-pool');
  const friends=pool&&(argv.includes('--friend-pool')||argv.includes('--duel'));
  const choice=pool?(argv.includes('--pool-ai')?'ai':argv.includes('--duel')||argv.includes('--local-duel')?'duel':'solo'):(argv.includes('--qing')?'qing':'qiao');
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const key=(type,code)=>js(`window.dispatchEvent(new KeyboardEvent('${type}',{code:'${code}',bubbles:true,cancelable:true}));true`);
  const mouse=(type,button,buttons)=>js(`document.querySelector('#scene3d-mount').dispatchEvent(new MouseEvent('${type}',{bubbles:true,clientX:innerWidth*.72,clientY:innerHeight*.48,button:${button},buttons:${buttons}}));true`);
  const interact=async()=>{await key('keydown','KeyE');await key('keyup','KeyE');};
  const press=letter=>{for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode:letter});};
  const desk=()=>getRoom()?.social?.floors.get(1)?.table;
  const clickText=text=>js(`[...document.querySelectorAll('#world-panel-body button')].find(b=>b.textContent===${JSON.stringify(text)}).click();true`);
  let walker,peer,openTerminal,launch,place,partner,peerPool;
  const locked=()=>js("document.pointerLockElement?.id==='scene3d-mount'");
  const move=async(code,done)=>{
    await key('keydown',code);
    try{await until(done,'held walk failed: '+code);}finally{await key('keyup',code);}
    await wait(140);
  };
  const sameRoom=async()=>{
    if(!await js(`(()=>{const now=HoldLab3D.getClubPresentation();
      return window.rackCanvas===document.querySelector('#scene3d-mount canvas')&&window.rackCanvas.checkVisibility()&&
        !document.querySelector('#pool-stage canvas')&&['sceneUuid','roomUuid','tableUuid','cameraUuid','selfActorUuid'].every(k=>now[k]&&now[k]===window.rackWorld[k]);})()`))throw Error('cue replaced walker, room, table or camera');
  };
  try {
    if(pool){
      const prefix=friends?'create':'ai';
      await js(`(()=>{
        const presentation=document.getElementById('${prefix}-presentation');
        presentation.value='walk';presentation.dispatchEvent(new Event('change'));
        document.getElementById('create-enable-p2p').checked=false;
        document.getElementById('${friends?'btn-create':'btn-ai-start'}').click();return true;
      })()`);
      await until(()=>getRoom()?.social?.world(1)?.actors.size,'no walker');
      const room=getRoom(),walk=room.social.world(1),floor=room.social.floors.get(1);
      walker=[...walk.actors.values()][0];
      await until(()=>js("!document.getElementById('walk-hud').hidden && !!document.querySelector('#scene3d-mount canvas')"),'missing walking view');
      const {terminalPoker,poolCueRack}=require('../shared/protocol').CLUB_LAYOUT;
      if(floor.game!=='empty')throw Error('3D room did not start empty');
      Object.assign(walker,{x:terminalPoker.x,z:terminalPoker.z-1,y:0,dx:0,dz:0,expires:0});walk.send();
      await until(()=>js("document.getElementById('walk-status').textContent.includes('指定游戏')"),'no game terminal prompt');
      await interact();
      await until(()=>js("document.getElementById('world-panel').open"),'no game terminal');
      await clickText(require('../shared/protocol').CLUB_GAMES.pool.label);
      await until(()=>floor.game==='pool','desktop did not install pool');
      if(walk.bats.length||walk.blocked({x:0,z:4.35},0)||walk.blocked({x:9,z:4},0))throw Error('old props or collisions on pool floor');
      place=async(x,z)=>{
        Object.assign(walker,{x,z,y:0,dx:0,dz:0,expires:0});walk.send();await wait(370);
      };
      openTerminal=async()=>{
        await place(terminalPoker.x,terminalPoker.z-1.1);
        await until(()=>js("document.getElementById('walk-status').textContent.includes('设置')"),'no terminal prompt');
        await interact();
        await until(()=>js("document.getElementById('world-panel').open&&!document.pointerLockElement"),'terminal did not open');
      };
      launch=async()=>{
        const round=desk().roundId;
        await until(()=>js("[...document.querySelectorAll('#world-panel-body button')].some(b=>b.textContent==='开始比赛'&&!b.disabled)"),'start unavailable at terminal');
        await clickText('开始比赛');
        await until(()=>desk().phase==='playing'&&desk().roundId>round,'terminal did not start');
        await until(locked,'terminal did not restore lock');
      };
      if(desk().config.mode!==choice){
        await openTerminal();
        await js(`const mode=document.querySelector('#world-panel-body select');mode.value='${choice}';mode.dispatchEvent(new Event('change'));true`);
        await clickText('保存设置');
        await until(()=>desk().config.mode===choice,'pool rules did not save');
        await until(()=>js("document.querySelector('#world-panel[open] [role=status]')?.textContent.includes('模式已保存')"),'saved mode closed terminal');
        await js("document.getElementById('world-panel-close').click();true");
      }
      if(!await js("document.getElementById('btn-pause-toggle').hidden"))throw Error('pause visible before taking a cue');
      Object.assign(walker,{x:poolCueRack.x-poolCueRack.spacing,z:poolCueRack.z+1,y:0,yaw:Math.PI,dx:0,dz:0,expires:0});walk.send();
      await until(()=>js("document.getElementById('walk-status').textContent.includes('球杆')&&!document.getElementById('btn-walk-sit').disabled"),'cue pickup prompt missing');
      await js("window.rackCanvas=document.querySelector('#scene3d-mount canvas');window.rackWorld=HoldLab3D.getClubPresentation();true");
      await shot('pool-cue-rack');
      require('electron').BrowserWindow.fromWebContents(wc).focus();wc.focus();
      await until(()=>js("document.hasFocus()&&!document.querySelector('dialog[open]')"),'rack focus or dialog');
      await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      await wc.executeJavaScript("document.querySelector('#scene3d-mount').click();true",true);
      await until(()=>js("document.pointerLockElement?.id==='scene3d-mount'"),'no rack pointer lock');
      if(!await js("document.querySelector('#btn-walk-sit kbd').textContent==='F'"))throw Error('incorrect rack key');
      press('E');await wait(120);
      if(desk().occupied)throw Error('E took a cue');
      press('F');
      if(choice==='duel'&&friends){
        const {once}=require('node:events');
        const WebSocket=require('ws');
        peer=new WebSocket(room.getInfo().localUrl);
        peer.on('message',bytes=>{const msg=JSON.parse(bytes);if(msg.type==='pool_state')peerPool=msg;});
        await once(peer,'open');
        peer.send(JSON.stringify({type:'join',roomCode:room.roomCode,clientUid:'pool-smoke-peer',nickname:'试打搭档',walk:true}));
        await until(()=>[...walk.actors.values()].some(a=>a.clientUid==='pool-smoke-peer'),'second cue player did not join');
        const other=partner=[...walk.actors.values()].find(a=>a.clientUid==='pool-smoke-peer');
        Object.assign(other,{x:poolCueRack.x+poolCueRack.spacing+.65,z:poolCueRack.z+1.12,y:0,dx:0,dz:0,expires:0});walk.send();
        peer.send(JSON.stringify({type:'world_interact',floorId:1,poolCue:true}));
      }
      await until(()=>desk().ready,'players did not collect their cues');
      if(desk().phase!=='waiting')throw Error('taking a cue started pool');
      await until(()=>js("document.querySelector('#pool-stage[data-renderer=club] .pool-play')?.checkVisibility() && !document.querySelector('.pool-center,.pool-start,#pool-end') && document.getElementById('pool-pause').hidden && document.getElementById('walk-interaction').textContent==='还杆'"),'cue-ready desk missing');
      await sameRoom();await verifyControls('#conn-bar');
      const before={x:walker.x,z:walker.z};
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
      // The other cue holder is to our right at this yaw. Move away from them.
      const away=choice==='duel'&&friends, direction=away?'KeyA':'KeyD';
      await key('keydown',direction);
      try{
        await until(()=>Math.hypot(walker.x-before.x,walker.z-before.z)>.25&&(!away||walker.x<before.x-.25),'held cue walker did not move');
      }catch(error){
        const actors=[...walk.actors.values()].map(({x,z,yaw})=>({x,z,yaw}));
        throw new Error(error.message+' '+JSON.stringify({direction,before,actors}));
      }finally{await key('keyup',direction);}
      const rackFits=await js(`(()=>{
        const rack=document.querySelector('.pool-rack'),r=rack.getBoundingClientRect();
        const hud=document.getElementById('walk-hud').getBoundingClientRect();
        const dots=[...rack.querySelectorAll('.pool-dot')];
        const balls=dots.map(dot=>dot.getBoundingClientRect());
        return (r.left>hud.right||r.bottom<hud.top)&&dots.map(d=>d.textContent).join(',')==='8,1,2,3,4,5,6,7,9,10,11,12,13,14,15'&&
          balls[0].right<balls[1].left&&balls[0].top>balls[1].top&&balls[0].bottom<balls[8].bottom&&
          balls.slice(1,8).every((b,i)=>b.top===balls[1].top&&b.bottom<balls[i+8].top&&b.left===balls[i+8].left)&&
          balls.every(b=>b.width>=22&&b.left>=Math.max(r.left,0)&&b.right<=Math.min(r.right,innerWidth)&&b.bottom<=Math.min(r.bottom,innerHeight));
      })()`);
      if(!rackFits)throw Error('pool rack clipped or incomplete');
      console.log('POOL_RACK_BOUNDS_OK');
      await shot('pool-walking');
      if(partner){
        await place(-5.8,6.6);
        Object.assign(partner,{x:walker.x,z:walker.z-1.5,y:0});walk.send();
        const prior=partner.hitId;
        await mouse('mousedown',0,1);await mouse('mouseup',0,0);
        await until(()=>partner.hitId>prior&&partner.airborne,'no cartoon interaction');
        if(desk().shots||!desk().ready)throw Error('interaction affected pool');
        console.log('POOL_GESTURE_OK');
      }
      await openTerminal();await verifyControls('#world-panel',true);await shot('pool-held-terminal');
      if(choice==='ai'){
        const difficulty=async level=>js(`(()=>{
          const [mode,skill]=document.querySelectorAll('#world-panel-body select');
          if(mode.value!=='ai'||!skill.checkVisibility()||skill.disabled||skill.options.length!==3)throw Error('AI difficulty unavailable');
          skill.value='${level}';skill.dispatchEvent(new Event('change'));return true;
        })()`);
        if(desk().config.difficulty!=='normal')throw Error('AI default not normal');
        await difficulty('easy');await clickText('保存设置');
        await until(()=>desk().config.difficulty==='easy'&&js(`document.querySelector('#world-panel [role=status]').textContent.includes('模式已保存')`),'difficulty not saved');
        await difficulty('hard');await clickText('保存并开始比赛');
        await until(()=>desk().config.difficulty==='hard'&&desk().canShoot(walker.clientUid)&&locked(),'AI did not start with human break');
        await place(-4.9,0);
        await until(()=>js(`document.querySelector('#pool-stage').dataset.canAim==='true'&&document.querySelector('.pool-mode').textContent.includes('困难')`),'missing AI HUD');
        await mouse('mousedown',0,1);await until(()=>js(`document.querySelector('#pool-stage').dataset.reach==='reachable'`),'break unreachable');
        await mouse('mousedown',2,3);await mouse('mouseup',2,1);await mouse('mouseup',0,0);
        await until(()=>desk().shots===1,'human break failed');
        await until(()=>js(`HoldLab3D.getClubPresentation().remotePool?.players.some(p=>p.uid==='@pool-ai'&&p.visible&&p.arms&&Math.abs(p.headRoll)>.12&&p.tableGap>=-.001)`),'AI not visible behind cue');
        const actorId=await js(`HoldLab3D.getClubPresentation().remotePool.ai.uuid`);
        await until(()=>desk().shots>=2&&desk().shot?.uid==='@pool-ai','AI did not take a shot');
        if(!actorId||actorId!==await js(`HoldLab3D.getClubPresentation().remotePool.ai.uuid`))throw Error('AI actor replaced during shot');
        await sameRoom();await openTerminal();await clickText('结束比赛');
        await js(`document.getElementById('mj-confirm-apply').click();true`);
        await until(()=>desk().phase==='waiting'&&!desk().moving,'AI match failed to stop');
        await openTerminal();
        await js(`(()=>{const m=document.querySelector('#world-panel-body select');m.value='solo';m.dispatchEvent(new Event('change'));return true;})()`);
        await clickText('保存设置');
        await until(()=>desk().config.mode==='solo'&&js(`!HoldLab3D.getClubPresentation().remotePool?.ai`),'AI stayed after leaving AI mode');
        process.stdout.write('POOL_AI_MATCH_OK\n');return;
      }
      if(!friends&&choice==='solo'){
        const change=async mode=>{
          await js(`(()=>{const el=document.querySelector('#world-panel-body select');if(el.disabled)throw Error('mode unavailable');el.value='${mode}';el.dispatchEvent(new Event('change'));return true;})()`);
          if(mode==='duel'){
            await clickText('保存设置');await until(()=>desk().config.mode===mode,'mode not applied');
            if(desk().phase!=='waiting'||!desk().seats.includes(walker.clientUid))throw Error('mode switch started match or lost cue');
            await until(()=>js("document.querySelector('#world-panel[open] [role=status]')?.textContent.includes('模式已保存')"),'save did not stay open');
          }else{
            const prior=desk().roundId;
            await clickText('保存并开始比赛');
            await until(()=>desk().phase==='playing'&&desk().config.mode===mode&&desk().roundId===prior+1,'combined start failed');
            await until(locked,'combined start did not restore lock');console.log('POOL_SAVE_START_OK');
          }
        };
        await change('duel');await change('solo');
      }else await launch();
      await sameRoom();
      if(!friends&&choice==='solo'){
        press('F');await wait(180);
        if(!desk().seats.includes(walker.clientUid)||!await locked())throw Error('remote F returned or unlocked cue');
        press('G');await until(()=>js("document.getElementById('game-settings-modal').open&&!document.pointerLockElement"),'G failed');
        press('Escape');
        try{
          await until(()=>js("!document.getElementById('game-settings-modal').open"),'Esc did not close settings');
          await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
          await until(()=>js("document.pointerLockElement?.id==='scene3d-mount'||document.querySelector('#walk-lock-hint')?.checkVisibility()"),'no lock or recovery hint');
          if(!await locked()){
            const point=await js(`(()=>{
              if(document.pointerLockElement||!document.querySelector('#walk-lock-hint').checkVisibility())return null;
              const canvas=document.querySelector('#scene3d-mount canvas'),r=canvas.getBoundingClientRect();
              const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
              return document.elementFromPoint(x,y)?.closest('#scene3d-mount')?{x,y}:null;
            })()`);
            if(point){
              try{
                wc.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
                wc.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
                await until(locked,'recovery click did not lock');
                if(desk().shots||await js("!!document.querySelector('.pool-play.is-aiming,.pool-play.is-charging')"))throw Error('recovery click began a shot');
              }catch(e){throw Error('recovery: '+e.message);}
              process.stdout.write('POOL_SETTINGS_CLICK_RECOVERY_OK\n');
            }
          }else process.stdout.write('POOL_SETTINGS_AUTO_RECOVERY_OK\n');
          if(!await locked()||desk().shots)throw Error('settings lost lock or fired');
        }catch(error){
          const diag=await js(`({focus:document.hasFocus(),active:document.activeElement?.id,dialog:document.querySelector('dialog[open]')?.id,lock:document.pointerLockElement?.tagName,hint:document.querySelector('#walk-lock-hint')?.checkVisibility()})`);
          throw Error(error.message+' '+JSON.stringify(diag));
        }
        process.stdout.write('HELD_TERMINAL_LOCK_OK\n');
      }
      await place(0,5.45);
      await move('KeyA',()=>walker.x < -1.85);
      await move('KeyW',()=>walker.z < 3.15);
      await mouse('mousedown',0,1);
      await until(()=>js("document.getElementById('pool-stage').dataset.reach==='reachable'"),'unreachable break');
      const origin={x:walker.x,z:walker.z};
      await js(`for(let i=0;i<3;i++) document.dispatchEvent(new MouseEvent('mousemove',{movementX:3,movementY:-6,bubbles:true}));true`);
      await move('KeyA',()=>Math.hypot(walker.x-origin.x,walker.z-origin.z)>.2);
      if(!await js("document.getElementById('pool-stage').dataset.aiming==='true'"))throw Error('aim lost on movement '+JSON.stringify(await js(`({flags:{...document.getElementById('pool-stage').dataset},focus:document.hasFocus(),lock:document.pointerLockElement?.id,errors:window.__holdlabErrors?.slice(-3)})`)));
      await sameRoom();await shot('pool-strafe');
      await mouse('mousedown',2,3);await wait(80);
      await mouse('mouseup',0,2);await mouse('mouseup',2,0);
      await wait(100);if(desk().shots!==0)throw Error('released left button should cancel');
      await mouse('mousedown',0,1);
      await until(()=>js("document.getElementById('pool-stage').dataset.reach==='reachable'"),'lost reach after strafe');
      await mouse('mousedown',2,3);
      await wait(740);await shot('pool-aim');
      await mouse('mouseup',2,1);await mouse('mouseup',0,0);
      await until(()=>desk().shots===1&&desk().moving,'right release did not shoot');
      await shot('pool-shot');
      await js("document.getElementById('pool-pause').click();true");
      await until(()=>desk().paused,'pool pause failed');
      const x=desk().balls[0].x;await wait(160);
      if(x!==desk().balls[0].x)throw Error('pool moved on pause');
      await js("document.getElementById('pool-pause').click();true");
      await until(()=>!desk().paused,'pool did not resume');
      // PoolTable allows up to 16 seconds of simulated motion. The generic
      // UI deadline is only 7.5 s, and rendering can slow the physics timer.
      const deadline=performance.now()+22000;
      while(desk().moving&&performance.now()<deadline)await wait(75);
      if(desk().paused||desk().moving)throw Error(`pool never stopped: paused=${desk().paused}, elapsed=${desk().stroke?.elapsed}`);
      if(partner&&argv.includes('--smoke-remote-cue')){
        // Set up an ordinary straight break for the second holder. All subsequent
        // input goes through their socket and the desktop observes its own scene.
        const d=desk(),id=partner.clientUid;
        d.balls=require('../games/pool/table').rack();d.turn=d.seats.indexOf(id);d.ballInHand=null;
        d.revision++;d.changed();
        Object.assign(partner,{x:-4.9,y:0,z:0,yaw:Math.PI/2,dx:0,dz:0,expires:0});
        await place(0,3.6);
        const action=(action,power)=>peer.send(JSON.stringify({type:'pool_action',action,floorId:1,
          roundId:d.roundId,revision:d.revision,dx:1,dz:0,power}));
        const read=()=>js('HoldLab3D.getClubPresentation().remotePool');
        const pose=async power=>{
          action('aim',power);
          let result;
          await until(async()=>{
            const info=await read();
            const actor=info?.players.find(p=>p.uid===id);
            if(!info?.aiming||!actor?.arms)return false;
            const expected=-.64*3.15-.09-.047-.32*power;
            if(Math.abs(actor.tip[0]-expected)>.015)return false;
            // The cue appears before the head has finished turning toward it.
            if(!actor.gazeTarget || !actor.eyes || !actor.gaze)return false;
            const delta=actor.gazeTarget.map((n,i)=>n-actor.eyes[i]);
            const alignment=delta.reduce((sum,n,i)=>sum+n*actor.gaze[i],0)/Math.hypot(...delta);
            if(!(actor.visible&&actor.tableGap>=-.001&&alignment>.999&&Math.abs(actor.headRoll)>.12))return false;
            result=actor;return true;
          },'missing remote cue or guide '+power+' '+JSON.stringify(await read()));
          return result;
        };
        const ready=await pose(0);await wait(110);const charged=await pose(.6);
        if(ready.tip[0]-charged.tip[0]<.15)throw Error('other cue did not draw back');
        await sameRoom();
        action('shoot',.6);
        let contacted=false,trail=false;
        await until(async()=>{
          const info=await read(),p=info?.players.find(p=>p.uid===id);
          if(!info||info.aiming)return false;
          if(p&&p.tip[0]>charged.tip[0]+.12)contacted=true;
          if(info.trail>0&&info.cueX>-.63)trail=true;
          return contacted&&trail;
        },'other cue did not strike or move the white ball with a trail');
        await until(()=>!d.moving,'remote break did not settle');
        await until(async()=>{const v=await read();return v&&!v.players.length&&!v.aiming&&!v.trail;},'remote pose did not clear');
        await sameRoom();console.log('POOL_REMOTE_CUE_AND_TRAIL_OK');
        // A weak stroke awards a middle-table white. Start away from the table
        // and drive actual Electron keyboard and pointer-lock input from here.
        d.balls=require('../games/pool/table').rack();d.balls[0].x=0;d.turn=d.seats.indexOf(id);d.ballInHand=null;
        d.revision++;d.changed();await place(0,5.45);
        action('shoot',.01);
        const flag=name=>js(`document.querySelector('#pool-stage').dataset[${JSON.stringify(name)}]`);
        await until(async()=>d.canPlaceCue(walker.clientUid)&&await flag('ballInHand')==='available','miss did not award ball in hand');
        await until(locked,'pointer lost before placing white');
        const view=await js(`(()=>{window.poolNativeMoves=[];document.addEventListener('mousemove',e=>{
          if(e.isTrusted){window.poolNativeMoves.push([e.movementX,e.movementY,e.screenX,e.screenY]);if(window.poolNativeMoves.length>8)window.poolNativeMoves.shift();}
        },{capture:true});return {x:Math.round(innerWidth/2),y:Math.round(innerHeight/2),screenX,screenY};})()`);
        let inputX=view.x,inputY=view.y;
        const rawMouse=(movementX,movementY)=>{
          inputX+=movementX;inputY+=movementY;
          wc.sendInputEvent({type:'mouseMove',x:inputX,y:inputY,globalX:view.screenX+inputX,globalY:view.screenY+inputY,movementX,movementY});
        };
        const stepKey=(type,keyCode)=>wc.sendInputEvent({type,keyCode});
        const nativeWalk=async(code,reached)=>{
          stepKey('keyDown',code);
          try{await until(reached,'native held walk failed: '+code);}finally{stepKey('keyUp',code);}
          await wait(160);
        };
        const face=async(yaw)=>{
          const delta=()=>Math.atan2(Math.sin(yaw-walker.yaw),Math.cos(yaw-walker.yaw));
          for(let i=0;i<32&&Math.abs(delta())>.045;i++){
            rawMouse(Math.round(Math.max(-180,Math.min(180,-delta()/.00175))),0);
            await wait(110);
          }
          if(Math.abs(delta())>.045)throw Error('native mouse did not turn walker: '+JSON.stringify({want:yaw,got:walker.yaw,moves:await js('window.poolNativeMoves')}));
        };
        const walkingPresentation=()=>js(`(()=>{const p=HoldLab3D.getClubPresentation();return p.selfVisible&&!p.remotePool.placementFirstPerson&&p.remotePool.cameraOffset>1&&Number(document.querySelector('#pool-stage').dataset.cameraFov)===60;})()`);
        const firstPerson=()=>js(`(()=>{const p=HoldLab3D.getClubPresentation(),r=p.remotePool;return r.placementFirstPerson&&!p.selfVisible&&!r.handBallVisible&&r.cameraOffset<.6;})()`);
        await face(Math.PI);
        press('E');await wait(240);
        if(d.ballInHand.holding||await flag('cuePickup')!=='far')throw Error('picked up white from a distance');
        await nativeWalk('W',()=>walker.z<3.07);
        await until(async()=>await flag('cuePickup')==='ready','walking up to the middle-table white did not enable pickup');
        await face(0);
        await until(async()=>await flag('cuePickup')==='turn','facing away should disable pickup');
        press('E');await wait(240);
        if(d.ballInHand.holding)throw Error('picked up white when looking away');
        await face(Math.PI);
        await until(async()=>await flag('cuePickup')==='ready'&&await walkingPresentation(),'not in the ordinary third-person walking view before pickup');
        press('E');
        await until(async()=>d.ballInHand?.holding&&peerPool?.ballInHand?.holding&&await flag('ballInHand')==='holding','E failed to pick up white and synchronize holding');
        await until(async()=>await firstPerson()&&(await read())?.heldBy===walker.clientUid,'pickup did not switch to the local eye-level camera');
        const valid=()=>js(`document.querySelector('#pool-stage').dataset.placement==='valid'`);
        for(let i=0;i<6&&!await valid();i++){rawMouse(0,8);await wait(110);}
        await until(()=>d.cuePreview?.valid===true&&peerPool?.cuePreview,'the other player did not receive the aimed placement point');
        const before={...d.cuePreview};
        const originalX=walker.x;await nativeWalk('A',()=>walker.x<originalX-.32);
        await until(()=>d.cuePreview?.valid===true&&d.cuePreview.x<before.x-.065,'walking did not move the placement point');
        const beforeMouse=d.cuePreview.z;
        rawMouse(0,18);
        await until(()=>d.cuePreview?.valid===true&&d.cuePreview.z>beforeMouse+.08,'mouse look did not move the placement point');
        await until(async()=>await firstPerson()&&await valid()&&peerPool?.cuePreview?.z>beforeMouse+.08,'first-person view or remote preview lost');
        press('E');
        await until(()=>d.canShoot(walker.clientUid)&&!d.ballInHand&&peerPool?.ballInHand===null,'E failed to place white or synchronize the placed ball');
        await until(async()=>await flag('ballInHand')==='none'&&await flag('canAim')==='true'&&await walkingPresentation(),'third-person camera or normal aiming did not restore after placement');
        process.stdout.write('POOL_PICKUP_FIRST_PERSON_OK\n');
        await mouse('mousedown',0,1);
        await until(async()=>await flag('aiming')==='true'&&!((await read())?.placementFirstPerson),'normal aiming did not restore after placement');
        await mouse('mouseup',0,0);
        // Switch placement to the network peer and observe its model and ghost
        // in the desktop renderer, not just the authoritative table snapshot.
        const localFoul={action:'shoot',roundId:d.roundId,revision:d.revision,dx:1,dz:0,power:.01};
        if(!d.act(walker.clientUid,localFoul))throw Error('could not set up mirrored placement');
        await until(()=>d.canPlaceCue(id)&&peerPool?.canPlaceCue,'network holder was not awarded white');
        Object.assign(partner,{x:d.balls[0].x*3.15,z:2.8,y:0,yaw:Math.PI,dx:0,dz:0,expires:0});
        getRoom().social.world(1).send();
        action('cue_pickup');
        await until(async()=>{
          const p=await read();return p?.heldBy===id&&p.cueVisible===false&&p.handBallVisible&&await walkingPresentation();
        },'the other holder did not show a hand-held white with the table ball hidden');
        const position={x:-.4,z:.25};
        const sendPeerPlace=kind=>peer.send(JSON.stringify({type:'pool_action',floorId:1,action:kind,roundId:d.roundId,revision:d.revision,...position}));
        sendPeerPlace('cue_preview');
        await until(async()=>await flag('cuePreview')==='visible'&&(await read())?.placementVisible,'the other holder did not draw the preview');
        sendPeerPlace('cue_place');
        await until(async()=>{
          const p=await read();return !d.ballInHand&&p?.heldBy==null&&p.cueVisible===true&&!p.placementVisible;
        },'the other holder did not show white back on the table after placement');
        process.stdout.write('POOL_BALL_IN_HAND_OK\n');
      }
      if(argv.includes('--edges')&&choice==='solo'){
        for(const [name,x,z,sx,sz] of [['rail',-1.235,0,-4.94,0],['reach',1.17,0,4.94,0],
          ...[-1,1].flatMap(i=>[-1,1].map(j=>['corner-'+i+'-'+j,i*1.202,j*.578,i*5.04,j*2.92]))]){
          const d=desk();d.balls=require('../games/pool/table').rack();Object.assign(d.balls[0],{x,z});
          d.revision++;d.changed();await place(sx,sz);
          const ready=()=>js(`(()=>{const f=document.querySelector('#pool-stage').dataset;return f.canAim==='true'&&Number(f.poolRevision)===${d.revision}&&document.pointerLockElement?.id==='scene3d-mount';})()`);
          try{await until(ready,'not ready '+name);}catch(error){
            const ui=await js(`({flags:{...document.querySelector('#pool-stage').dataset},lock:document.pointerLockElement?.id,help:document.querySelector('.pool-help')?.textContent})`);
            throw Error(error.message+' '+JSON.stringify({ui,sx,sz,x,z,revision:d.revision,shots:d.shots,phase:d.phase,moving:d.moving,canShoot:d.canShoot(walker.clientUid)}));
          }
          await mouse('mousedown',0,1);await until(()=>js("document.querySelector('#pool-stage').dataset.reach==='reachable'"),'unreachable '+name);
          await js("document.dispatchEvent(new MouseEvent('mousemove',{movementX:4,movementY:2,bubbles:true}));true");
          await wait(350);await shot('pool-'+name);
          const count=d.shots;
          await mouse('mousedown',2,3);await wait(60);await mouse('mouseup',2,1);await mouse('mouseup',0,0);
          await until(()=>d.shots===count+1,'did not shoot '+name);await until(()=>!d.moving,'motion timeout '+name);
        }
        console.log('POOL_CORNERS_OK');
      }
    }else{
      await js(`(()=>{
        const presentation=document.getElementById('ai-presentation');presentation.value='classic';presentation.dispatchEvent(new Event('change'));
        const picker=document.getElementById('ai-game');picker.value='shanghai';picker.dispatchEvent(new Event('change'));
        document.querySelector('#form-ai .lobby-more summary').click();
        const variant=document.getElementById('ai-variant');if(!variant.checkVisibility())throw Error('variant unavailable');
        variant.value='${choice}';return true;
      })()`);
      await verifyControls('#lobby',true);
      await js("document.getElementById('btn-ai-start').click();true");
      await until(()=>desk()?.config?.variant===choice,'incorrect practice game or rules');
      await until(()=>js("document.querySelector('.mj-actions button')?.checkVisibility()"),'start missing');
      await verifyControls('#mj-toolbar');
      if(!desk().view(desk().seats[0]).seats.every(s=>!s.bot&&s.count===0))throw Error('Shanghai populated AI or hands before start');
      await until(()=>js("document.getElementById('mj-pause').hidden&&document.querySelector('#mahjong-floor.direct-table:not([hidden])')&&document.querySelector('#mj-stage[data-renderer=direct] canvas')?.checkVisibility()&&document.getElementById('walk-hud').hidden"),'Shanghai waiting table is not seated WebGL or pause is visible');
      await shot('shanghai-waiting');
      await js("document.querySelector('.mj-actions button').click();true");
      await until(()=>desk().phase==='playing','Shanghai did not start');
      await until(()=>js("document.querySelectorAll('#mj-hand button').length===14"),'bad opening hand');
      await until(()=>js(`document.getElementById('mj-stage').dataset.wallCount==='0'`),'direct Shanghai still draws a wall');
      await shot('shanghai-'+choice);
      const d=desk(),v=d.view(d.seats[0]),i=v.choices.find(c=>c.action==='discard').index;
      await js(`document.querySelectorAll('#mj-hand button')[${i}].click();true`);
      if(d.revision!==v.revision)throw Error('first click discarded tile');
      await js(`document.querySelectorAll('#mj-hand button')[${i}].click();true`);
      await until(()=>d.view(d.seats[0]).seats[0].riverSlots.length>0,'no discard');
    }
    if(pool)await openTerminal();else await js("document.getElementById('mj-desk').click();true");
    await verifyControls('#world-panel',true);
    if(pool)await clickText('结束比赛');else await js("document.getElementById('world-panel').close();document.getElementById('mj-end').click();true");
    if(pool){
      // Use the desktop confirmation gesture: a synthetic DOM click cannot renew pointer lock.
      const point=await js(`(()=>{const r=document.getElementById('mj-confirm-apply').getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
      for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,button:'left',clickCount:1,...point});
    }else await js("document.getElementById('mj-confirm-apply').click();true");
    await until(()=>desk().phase==='waiting','end match failed');
    if(pool){
      if(!desk().seats.includes(walker.clientUid))throw Error('ending match dropped the cue');
      await until(locked,'ending match lost lock');
      await openTerminal();await launch();await sameRoom();
      process.stdout.write('POOL_RESTART_OK\n');
      const L=require('../shared/protocol').CLUB_LAYOUT,rack=L.poolCueRack;
      if(choice==='solo'){
        const room=getRoom(),social=room.social,uid=walker.clientUid;
        const entry=()=>[...social.members.values()].find(e=>e.player.clientUid===uid);
        const ride=async(key,dest)=>{
          await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',bubbles:true,cancelable:true}));true`);
          await until(()=>entry().floor===dest&&!entry().ride,'cue did not travel to '+dest);
          const car=social.floors.get(dest).lifts[0];
          if(!car.here||car.phase!=='open'||car.carFloor!==dest||car.carFloorNumber!==dest)throw Error('wrong shared lift arrival');
          if(!entry().poolCue||entry().poolCue.floor!==1||!desk().seats.includes(uid)||!desk().paused)throw Error('lost cue or match on ride');
          await until(()=>js(`HoldLab3D.getClubPresentation()?.floor===${dest}&&HoldLab3D.getClubPresentation()?.selfHasCue===true&&document.getElementById('pool-stage').hidden===${dest!==1}`),'wrong HUD after ride');
          await wait(450);
        };
        await place(L.liftCalls[0],L.doorZ-1.05);await interact();
        await until(()=>{const car=social.floors.get(1).lifts[0];return car.here&&car.phase==='open';},'cue lift call failed');
        await place(L.lifts[0],L.doorZ+L.keypadDepth-2.3);
        await ride('+',2);await shot('pool-cue-lift');await ride('1',1);
        walker=[...social.world(1).actors.values()].find(a=>a.clientUid===uid);
        await openTerminal();await clickText('继续比赛');await until(()=>!desk().paused,'pool not resumed after ride');
        await until(locked,'missing lock on return');console.log('POOL_LIFT_OK');
        await js('window.rackWorld=HoldLab3D.getClubPresentation();true');
        // Start from the last ball but let the real mouse action, authority and
        // physics settle the rack. Never inject a finished renderer snapshot.
        const finish=desk();
        for(const ball of finish.balls)if(ball.id&&ball.id!==8)ball.pocketed=true;
        Object.assign(finish.balls[0],{x:0,z:.20});Object.assign(finish.balls[8],{x:0,z:.53});
        finish.revision++;finish.changed();
        walker.yaw=0;await place(0,-2.85);
        await until(()=>js(`(()=>{const f=document.getElementById('pool-stage').dataset;return f.canAim==='true'&&Number(f.poolRevision)===${finish.revision}&&document.pointerLockElement?.id==='scene3d-mount';})()`),'no final black-eight aim');
        await mouse('mousedown',0,1);
        await until(()=>js("document.getElementById('pool-stage').dataset.target==='8'"),'final shot did not target the eight');
        await mouse('mousedown',2,3);
        await until(()=>js("document.getElementById('pool-stage').dataset.charging==='true'"),'final shot did not charge');
        await wait(570);await mouse('mouseup',2,1);await mouse('mouseup',0,0);
        await until(()=>finish.phase==='finished','final shot did not settle');
        if(finish.shots!==1||finish.foul||finish.seats[finish.winner]!==uid||!finish.potted.includes(8))throw Error('authoritative black-eight finish incorrect');
        await until(()=>js(`(()=>{const banner=document.querySelector('.pool-victory');return banner?.checkVisibility()&&banner.textContent.includes('成功清台')&&getComputedStyle(banner).pointerEvents==='none';})()`),'winner banner missing');
        await js(`Promise.all(document.querySelector('.pool-victory').getAnimations().map(a=>a.finished)).then(()=>true)`);
        await shot('pool-victory');await sameRoom();
        if(!await locked())throw Error('victory interrupted pointer lock');
        const priorX=walker.x;
        await move('KeyA',()=>Math.abs(walker.x-priorX)>.18);
        console.log('POOL_VICTORY_OK');
      }
      await place(rack.x-.8,rack.z+1.12);
      await until(()=>js("document.getElementById('walk-interaction').textContent==='还杆'"),'return prompt missing');
      press('F');
      await until(()=>js("document.getElementById('pool-stage').hidden&&!document.getElementById('walk-hud').hidden"),'dropping cue did not return to walking');
      await sameRoom();
      process.stdout.write('POOL_CONTINUITY_OK\n');
      await until(()=>js("document.pointerLockElement?.id==='scene3d-mount'"),'returning cue lost walk pointer lock');
      await shot('pool-return');
    }else{
      await js("document.getElementById('mj-leave').click();document.getElementById('btn-leave-confirm').click();true");
      await until(()=>js("document.getElementById('mahjong-floor').hidden&&!document.getElementById('lobby').classList.contains('hidden')"),'leave failed');
    }
  }finally{peer?.terminate();}
};
