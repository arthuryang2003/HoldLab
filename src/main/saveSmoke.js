'use strict';
const { createHash } = require('node:crypto');
const { createSaveStore } = require('./saveStore');
const { CLIENT_MSG: C, CLUB_LAYOUT: L } = require('../shared/protocol');

const SLOT=2;
const roomSave='#room-saves [data-save-slot="2"]';
const lobbyLoad='[data-load-slot="2"]';
const seal=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function assertThat(ok,label){if(!ok)throw new Error(label);}
const stripTile=tile=>typeof tile==='string'?tile.replace(/_$/,''):tile;

function archiveCore(checkpoint){
  const model=checkpoint?.game?.model;
  const wall=model?.shan?.tiles,hands=model?.shoupai,points=model?.defen;
  assertThat(Array.isArray(wall)&&wall.length>0&&Array.isArray(hands)&&hands.length===4&&Array.isArray(points)&&points.length===4,
    'riichi checkpoint does not contain four hands, points and actual tile wall');
  return { wall,hands,points,players:model.playerId,river:model.he,
    roundId:checkpoint.roundId,handNumber:checkpoint.handNumber };
}
function viewCore(desk,uid){
  const view=desk.view(uid);
  return {seat:view.selfSeat,roundId:view.roundId,handNumber:view.handNumber,turn:view.turn,remaining:view.remaining,
    hand:view.hand,players:view.seats.map(s=>[s.uid,s.points,s.riverSlots]),honba:view.honba,sticks:view.riichiSticks};
}

module.exports=async function saveSmoke({argv,js,until,verifyControls,shot,getRoom}){
  const {app,safeStorage}=require('electron');
  const store=createSaveStore(app.getPath('userData'),safeStorage);
  const writeOnly=argv.includes('--save-write'),readOnly=argv.includes('--save-read');
  assertThat(!(writeOnly&&readOnly),'choose only one of --save-write and --save-read');
  const current=()=>getRoom()?.social?.floors.get(1)?.table;
  const visible=selector=>js(`!![...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.checkVisibility()&&!e.disabled)`);
  const click=selector=>js(`(()=>{const node=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.checkVisibility()&&!e.disabled);if(!node)throw Error('missing smoke control: '+${JSON.stringify(selector)});node.click();return true;})()`);
  const status=()=>js("document.getElementById('save-status')?.textContent||''");
  const confirmOpen=()=>visible('#save-confirm:not([hidden]) #save-confirm-apply');
  const deleteSlot=slot=>`#room-saves [data-delete-slot="${slot}"]`;
  async function confirmDelete(slot, apply) {
    await waitSave(()=>visible(deleteSlot(slot)),`missing delete control for slot ${slot}`);
    await click(deleteSlot(slot));
    await waitSave(confirmOpen,`deletion of slot ${slot} did not ask for confirmation`);
    assertThat(await js(`document.activeElement.id==='save-confirm-cancel'&&
      document.getElementById('save-question').textContent.includes('删除存档 ${slot}')`),
      `delete confirmation for slot ${slot} did not default to cancel`);
    await click(apply?'#save-confirm-apply':'#save-confirm-cancel');
    if(apply)await waitSave(async()=>String(await status()).includes(`已删除存档 ${slot}`),`delete of slot ${slot} did not succeed`);
    else await waitSave(async()=>!(await confirmOpen()),`deletion of slot ${slot} did not cancel`);
  }
  async function requireEmpty(slot, uid) {
    await waitSave(()=>js(`(()=>{
      const del=document.querySelector(${JSON.stringify(deleteSlot(slot))});
      const load=document.querySelector('#room-saves [data-load-slot="${slot}"]');
      return !!(del?.disabled&&load?.disabled&&del.parentElement.textContent.includes('空存档'));
    })()`),`slot ${slot} did not remain empty in the save dialog`);
    assertThat((await store.list(uid))[slot-1].empty,`slot ${slot} was not removed on disk`);
  }
  let before=null;
  async function waitSave(test,label){
    try{await until(test,label);}catch{throw new Error(`${label}; #save-status: ${await status()||'空'}`);}
  }
  async function discard(live,uid){
    await until(()=>!live.paused&&live.view(uid).choices.some(choice=>choice.action==='discard'),'human turn could not continue');
    const view=live.view(uid),index=view.choices.find(choice=>choice.action==='discard').index;
    const tile=stripTile(view.hand[index]);
    const wind=live.windFor(view.selfSeat),length=live.game.model.he[wind]._pai.length;
    // Use the real mounted hand controls and their two-click flow.
    const control=`document.querySelectorAll('#mj-hand button')[${index}]`;
    const pick=()=>js(`(()=>{const button=${control};if(!button||button.disabled||!button.checkVisibility())throw Error('saved hand card unavailable');button.click();return true;})()`);
    await until(()=>js(`(()=>{const button=${control};return !!button?.checkVisibility()&&!button.disabled;})()`),'restored discard control is unavailable');
    await pick();assertThat(live.game.model.he[wind]._pai.length===length,'first click discarded immediately');
    await pick();
    await until(()=>stripTile(live.game.model.he[wind]._pai[length])===tile,'active hand did not accept the chosen tile discard');
  }
  async function restoreVia(selector,label){
    const previous=getRoom()?.roomId;
    await waitSave(()=>visible(selector),`${label}: saved slot 2 cannot be selected`);
    await click(selector);
    await waitSave(confirmOpen,`${label}: loading was not protected by confirmation`);
    await click('#save-confirm-apply');
    function online(){
      const room=getRoom(),live=current();
      if(!room||room.roomId===previous||live?.phase!=='playing'||!live.paused)return null;
      const owner=room._currentHost?.(),member=owner?.ws&&room.social.members.get(owner.ws);
      return owner?.ws?.readyState===1&&member?.player===owner&&member.seated&&live.seats[0]===owner.clientUid?{room,live,owner}:null;
    }
    await waitSave(()=>!!online(),`${label}: original host did not JOIN the paused seat`);
    const {room,live,owner}=online(),uid=owner.clientUid,now=viewCore(live,uid);
    const disk=await store.read(SLOT,uid);
    const checkpoint=disk.club.floors.find(floor=>floor.id===1&&floor.game==='riichi')?.table;
    assertThat(room.roomCode===disk.snapshot.roomCode&&room.roomId!==disk.snapshot.roomId,
      `${label}: read room must retain the saved room code with a new runtime ID`);
    assertThat(owner.playerToken===disk.owner.playerToken,`${label}: the original room token was not preserved`);
    assertThat(seal(archiveCore(live.exportSave()))===seal(archiveCore(checkpoint)),`${label}: restored points, hands, rivers or tile order differ from disk`);
    if(before){
      assertThat(uid===before.uid&&room.roomCode===before.roomCode&&room.roomId!==before.roomId,
        `${label}: original UID/code was not preserved with a new runtime instance`);
      assertThat(seal(now)===before.view,`${label}: restored hand projection differs from before saving`);
    }
    assertThat(now.seat===0&&now.hand.length===14&&now.remaining>0,`${label}: original self seat or opening hand is unavailable`);
    await waitSave(async()=>await visible('#mj-pause')&&await js(`document.getElementById('mj-stage')?.dataset.renderer==='direct'&&document.querySelectorAll('#mj-hand button').length===14`),`${label}: restored direct table did not render original paused hand`);
    return { live,uid };
  }

  async function leaveVia(selector) {
    await click(selector);
    await until(()=>visible('#btn-leave-confirm'),'leave confirmation missing');
    await click('#btn-leave-confirm');
    await until(async()=>!getRoom()&&await js(`!document.getElementById('lobby').classList.contains('hidden')`),
      'room did not close and return to the lobby');
  }

  async function wholeRoom() {
    await leaveVia('#mj-leave');
    await until(()=>visible('#btn-create'),'no create-room card after the direct-table save test');
    await js(`(()=>{
      const mode=document.getElementById('create-presentation');
      mode.value='walk';mode.dispatchEvent(new Event('change',{bubbles:true}));
      document.getElementById('create-enable-p2p').checked=false;
      document.getElementById('btn-create').click();return true;
    })()`);
    function player(room) {
      const owner=room?._currentHost?.();
      return owner?.ws?.readyState===1&&room.social.members.has(owner.ws)?owner:null;
    }
    await until(()=>player(getRoom())&&getRoom()?.social.world(1)?.actors.size===1,'whole-room host did not enter the walking hall');
    const source=getRoom(),owner=player(source),uid=owner.clientUid;
    const {roomCode,roomId}=source;
    const entry=()=>source.social.members.get(owner.ws);
    const send=(type, fields)=>source._onMessage(owner.ws,JSON.stringify({type,...fields}));
    function stand(floorId,x,z,yaw) {
      const world=source.social.world(floorId),actor=world.actors.get(owner.ws);
      assertThat(actor,'whole-room fixture needs a live host actor');
      Object.assign(actor,{x,z,y:0,yaw,dx:0,dz:0,expires:0});
      world.send();
    }
    async function choose(game,label,floorId) {
      await until(()=>visible('#btn-table-options'),'floor terminal settings are unavailable');
      await click('#btn-table-options');
      const chooseButton=`[...document.querySelectorAll('#world-panel[open] #world-panel-body button')].find(b=>b.textContent===${JSON.stringify(label)})`;
      await until(()=>js(`!!(${chooseButton})`),`no terminal menu entry ${label}`);
      await js(`${chooseButton}.click();true`);
      await until(()=>source.social.floors.get(floorId)?.game===game,`terminal did not install ${label}`);
    }
    await choose('poker','德州扑克',1);
    const downstairs=source.social.floors.get(1);
    await until(()=>visible('#btn-table-options'),'first-floor poker settings unavailable');
    await click('#btn-table-options');
    await until(()=>js(`document.getElementById('table-options').open`),'first floor did not open the shared poker settings');
    await js(`(()=>{
      const row=[...document.querySelectorAll('#poker-terminal-seats > div')].find(e=>e.textContent.startsWith('2 号位'));
      const button=[...row?.querySelectorAll('button')||[]].find(b=>b.textContent==='添加 AI'&&!b.disabled);
      if(!button)throw Error('cannot open AI setup for seat 2');
      button.click();return true;
    })()`);
    await until(()=>visible('#add-ai-confirm'),'first-floor AI setup modal did not open');
    assertThat(!downstairs.table.engine.seats[1],'opening AI settings added a player before confirmation');
    await js(`(()=>{
      const level=document.getElementById('add-ai-difficulty');level.value='advanced';
      level.dispatchEvent(new Event('change',{bubbles:true}));return true;
    })()`);
    await click('#add-ai-confirm');
    await until(()=>downstairs.table.engine.seats[1]?.isAI&&downstairs.table.engine.seats[1]?.aiDifficulty==='advanced',
      'confirming first-floor AI setup did not create the selected difficulty');
    const lift=0;
    stand(1,L.liftCalls[lift],L.doorZ-1,0);
    send(C.WORLD_INTERACT,{floorId:1,liftCall:lift});
    await until(()=>downstairs.lifts[lift].here&&downstairs.lifts[lift].phase==='open','could not call the lift in saved hall');
    stand(1,L.lifts[lift]+L.keypadOffset-.35,L.doorZ+L.keypadDepth-1.6,0);
    send(C.LIFT_SELECT,{floorId:1,lift,create:true});
    await until(()=>entry()?.floor===2&&!entry().ride,'host did not ride to the second floor');
    await choose('shanghai','上海麻将',2);
    const upstairs=source.social.floors.get(2),{x,z}=upstairs.walk.seats[0];
    const distance=1+1.72/Math.hypot(x,z);
    stand(2,x*distance,z*distance,Math.PI);
    send(C.WORLD_INTERACT,{floorId:2});
    await until(()=>entry()?.seated&&upstairs.table.seats[0]===uid,'could not sit upstairs before saving');
    send(C.MAHJONG_ACTION,{floorId:2,action:'start',roundId:upstairs.table.roundId,revision:upstairs.table.revision});
    await until(()=>upstairs.table.phase==='playing'&&upstairs.table.view(uid).hand.length===14,'second floor did not open a Shanghai hand');
    send(C.MAHJONG_SEAT,{floorId:2,stand:true,pauseFirst:true});
    await until(()=>!entry()?.seated&&upstairs.table.paused&&upstairs.walk.actors.has(owner.ws),'could not pause and stand upstairs');
    const position={x:.82,z:7.14,yaw:-.64};
    stand(2,position.x,position.z,position.yaw);

    const slot=1,roomWrite='#room-saves [data-save-slot="1"]',wholeLoad='#room-saves [data-load-slot="1"]';
    await until(()=>visible('#table-screen [data-room-settings]'),'walking room settings unavailable');
    await click('#table-screen [data-room-settings]');
    await waitSave(()=>visible(roomWrite),'whole-room save slot 1 unavailable');
    const prior=(await store.list(uid))[slot-1];
    await click(roomWrite);
    if(!prior.empty){await waitSave(confirmOpen,'slot 1 overwrite was not confirmed');await click('#save-confirm-apply');}
    await waitSave(async()=>String(await status()).includes('已保存到存档 1'),'whole-room slot did not save');
    const disk=await store.read(slot,uid),games=disk.club.floors.map(floor=>floor.game).join(',');
    assertThat(disk.snapshot.roomCode===roomCode&&disk.summary.floorCount===2&&disk.summary.floorNumber===2&&
      disk.summary.playerCount===1&&games==='poker,shanghai','slot 1 did not save the two real tables');
    await js(`document.getElementById('room-settings').close();true`);
    await leaveVia('#btn-leave');
    await until(()=>visible('#form-create .lobby-more > summary'),'create card no longer displays its advanced options');
    if(!await js(`document.querySelector('#form-create .lobby-more').open`))await click('#form-create .lobby-more > summary');
    await until(()=>visible('#form-create [data-open-lobby-saves]'),'create card does not offer whole-room restore');
    await click('#form-create [data-open-lobby-saves]');
    const readSummary=()=>js(`document.querySelector(${JSON.stringify(wholeLoad)})?.parentElement?.textContent||''`);
    await waitSave(async()=>{
      const text=await readSummary();
      return text.includes('房间 '+roomCode)&&text.includes('共 2 层')&&text.includes('1 人')&&
        text.includes('1F 德州扑克')&&text.includes('2F 上海麻将');
    },'lobby whole-room summary did not show room code, player count and both games');
    await shot('whole-room-lobby-summary');
    await confirmDelete(slot,false);
    assertThat(seal(await store.read(slot,uid))===seal(disk),'canceling deletion in the lobby removed the saved room');
    await click(wholeLoad);
    await waitSave(confirmOpen,'resume entire room lacked confirmation');
    await click('#save-confirm-apply');
    await waitSave(()=>{
      const room=getRoom(),restoredOwner=player(room);
      return room?.roomId!==roomId&&restoredOwner&&room.social.members.get(restoredOwner.ws)?.floor===2&&
        room.social.world(2)?.actors.has(restoredOwner.ws);
    },'whole-room restore did not put the real host back on floor 2');
    const room=getRoom(),restored=player(room),actor=room.social.world(2).actors.get(restored.ws);
    const actual=[...room.social.floors.values()];
    assertThat(room.roomCode===roomCode&&restored.clientUid===uid&&restored.playerToken===disk.owner.playerToken&&
      actual.length===2&&actual[0].instance===disk.club.floors[0].instance&&actual[1].instance===disk.club.floors[1].instance,
    'whole-room restore replaced a saved identity, code or floor');
    assertThat(Object.keys(position).every(key=>Math.abs(actor[key]-position[key])<1e-7),
      'whole-room restore did not recover the original walker position and facing');
    const first=actual[0].table,last=actual[1].table,oldFirst=disk.club.floors[0].table,oldLast=disk.club.floors[1].table;
    assertThat(first.config.maxSeats===oldFirst.engine.config.maxSeats&&first.engine.seats[1]?.isAI&&
      first.engine.seats[1].aiDifficulty==='advanced'&&first.engine.seats[1].stack===oldFirst.engine.seats[1].stack&&first.phase==='waiting',
    'whole-room restore lost the first-floor poker setup');
    const resumedLast=last.exportSave();
    assertThat(last.phase==='playing'&&last.paused&&last.seats[0]===uid&&resumedLast.revision===oldLast.revision&&
      seal(resumedLast.game.wall)===seal(oldLast.game.wall),'whole-room restore lost the second-floor Shanghai round');
    await until(()=>js("HoldLab3D.getClubPresentation()?.floor===2&&HoldLab3D.getClubPresentation()?.game==='shanghai'"),
      'whole-room restore did not render the original second-floor scene');
    await shot('whole-room-restored-floor2');
    console.log('WHOLE_ROOM_OK');
    await leaveVia('#btn-leave');
    await click('#lobby-saves');
    await confirmDelete(slot,true);
    await requireEmpty(slot,uid);
    await click('#close-room');
    await click('#lobby-saves');
    await requireEmpty(slot,uid);
    await shot('save-lobby-deleted');
    console.log('SAVE_DELETE_OK');
  }

  if(!readOnly){
    await js(`(()=>{
      const choose=(id,value)=>{const node=document.getElementById(id);node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));};
      choose('ai-presentation','classic');choose('ai-game','riichi');
      document.querySelector('#ai-riichi-presentation button').click();
      const dialog=document.getElementById('ai-mj-rules');
      const clock=[...dialog.querySelectorAll('select')].find(select=>[...select.options].some(option=>option.value==='off'));
      if(!clock)throw Error('missing unlimited riichi clock');
      clock.value='off';clock.dispatchEvent(new Event('change',{bubbles:true}));
      dialog.querySelector('footer button:last-child').click();
      document.getElementById('btn-ai-start').click();return true;
    })()`);
    await until(()=>current()?.phase==='waiting'&&current()?.config.clock==='off','no waiting direct riichi practice with unlimited clock');
    await until(()=>visible('.mj-actions button'),'no riichi start button');
    await click('.mj-actions button');
    await until(()=>{
      const table=current(),uid=table?.seats[0];
      return table?.phase==='playing'&&!table.paused&&uid&&table.view(uid).choices.some(choice=>choice.action==='discard');
    },'practice did not open a live human riichi turn');
    const live=current(),uid=live.seats[0];
    const check=viewCore(live,uid);
    assertThat(check.hand.length===14&&check.remaining>0,'expected the actual 14-tile opening hand');
    before={ uid,roomCode:getRoom().roomCode,roomId:getRoom().roomId,view:seal(check),archive:seal(archiveCore(live.exportSave())) };
    await until(()=>visible('#mahjong-floor [data-room-settings]'),'no practice room settings control');
    await click('#mahjong-floor [data-room-settings]');
    await until(()=>visible(roomSave),'room settings did not display save slot 2');
    assertThat(await js(`document.querySelectorAll('#room-saves [data-save-slot]').length===3`),'room settings do not show exactly three save slots');
    if(verifyControls)await verifyControls('#room-saves',true);
    const prior=(await store.list(uid))[SLOT-1];
    await click(roomSave);
    if(!prior.empty){await until(confirmOpen,'existing slot did not require overwrite confirmation');await click('#save-confirm-apply');}
    else if(await confirmOpen())await click('#save-confirm-apply');
    await until(async()=>String(await status()).includes('已保存到存档 2'),'slot 2 save did not succeed');
    const disk=await store.read(SLOT,uid);
    const savedTable=disk.club.floors.find(floor=>floor.id===1&&floor.game==='riichi')?.table;
    assertThat(disk.summary.game==='riichi'&&disk.summary.phase==='playing'&&disk.owner.clientUid===uid&&
      seal(archiveCore(savedTable))===before.archive,'UI saved the wrong riichi table or a different tile order');
    assertThat(prior.empty||prior.savedAt==null||disk.savedAt>=prior.savedAt,'overwriting did not publish the newer slot');
    await shot('save-slot2');
    await click(roomSave);await until(confirmOpen,'existing slot not protected by confirmation');
    await click('#save-confirm-cancel');await until(async()=>!(await confirmOpen()),'overwrite confirmation did not cancel');
    assertThat(seal(await store.read(SLOT,uid))===seal(disk),'cancel changed the existing encrypted checkpoint');
    assertThat(seal(viewCore(live,uid))===before.view,'saving or canceling changed the live hand');
    await shot('save-overwrite-cancel');
    await js(`document.getElementById('room-settings').close();true`);
    if(!writeOnly){
      await discard(live,uid);
      assertThat(seal(viewCore(live,uid))!==before.view,'live discard did not diverge from the saved table');
      await click('#mahjong-floor [data-room-settings]');
      await restoreVia(`#room-saves ${lobbyLoad}`,'room settings');
      await shot('save-restored-in-room');
    }
    await leaveVia('#mj-leave');
  }

  if(!writeOnly){
    await until(()=>visible('#lobby-saves'),'no lobby save list button');
    await click('#lobby-saves');await waitSave(()=>visible(lobbyLoad),'saved slot 2 cannot be loaded from the lobby');
    await shot('save-lobby-load');
    const {live,uid}=await restoreVia(lobbyLoad,'lobby');
    await shot('save-restored-paused');
    await click('#mj-pause');await discard(live,uid);
    await shot('save-resumed-discard');
    if(!readOnly){
      await click('#mj-pause');
      await until(()=>live.paused,'could not freeze the live hand before deleting its disk checkpoint');
      const roomBefore=getRoom(),handBefore=seal(viewCore(live,uid));
      await click('#mahjong-floor [data-room-settings]');
      await confirmDelete(SLOT,true);
      await requireEmpty(SLOT,uid);
      assertThat(getRoom()===roomBefore&&seal(viewCore(live,uid))===handBefore,'deleting slot 2 changed the active room or hand');
      await shot('save-room-deleted');
      await click('#close-room');
    }
  }
  console.log(`SAVE_SLOTS_OK ${writeOnly?'write':readOnly?'read':'roundtrip'}`);
  if(!writeOnly&&!readOnly)await wholeRoom();
};
