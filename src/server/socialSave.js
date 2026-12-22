'use strict';

const { CLUB_LAYOUT, MAX_SEATS, clubGame } = require('../shared/protocol');
const { validatePoker } = require('./roomSave');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const uid = value => typeof value === 'string' && value.length > 0 && value.length <= 20;
const instance = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const int = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const point = value => value === null || object(value) && [value.x,value.z,value.yaw].every(Number.isFinite) &&
  Math.abs(value.x) <= 13 && value.z >= -12 && value.z <= CLUB_LAYOUT.cabinBack;

function validateClubSave(club, service, profiles, floorLimit) {
  if (!object(club) || club.startGame !== service.startGame || club.practice !== service.practice ||
      club.clubPractice !== service.clubPractice || club.flatTable !== service.flatTable ||
      !Array.isArray(club.floors) || !int(club.floors.length, 1, floorLimit) ||
      !Array.isArray(club.members) || club.members.length > profiles.size ||
      !int(club.nextFloorId, 2, Number.MAX_SAFE_INTEGER - 1)) throw new Error('存档的会所配置不完整或不匹配。');
  const explicitCabins=Object.hasOwn(club,'cabins');
  const floors = new Map(), instances = new Set();
  for (const [i,f] of club.floors.entries()) {
    if (!object(f) || !int(f.id, 1, club.nextFloorId-1) || (i === 0 && f.id !== 1) || f.number !== i+1 ||
        (f.game !== 'empty' && !clubGame(f.game)) || !instance(f.instance) || (f.owner !== null && !uid(f.owner)) ||
        !int(f.capacity, 0, MAX_SEATS) || typeof f.practiceSeeded !== 'boolean' ||
        !Array.isArray(f.lifts) || f.lifts.length !== CLUB_LAYOUT.lifts.length ||
        !f.lifts.every(phase => phase === 'idle' || phase === 'open' || explicitCabins && phase === 'away') || floors.has(f.id) || instances.has(f.instance)) {
      throw new Error('存档包含无效或重复的楼层。');
    }
    const base = service.isBasePoker(f.id), empty = f.game === 'empty';
    if ((base && f.game !== 'poker') || (base || empty ? f.table !== null : !object(f.table)) ||
        (empty ? f.capacity !== 0 : f.capacity < 2)) throw new Error('存档的楼层与牌桌不匹配。');
    if (i === 0 && service.startGame !== 'empty' && f.game !== service.startGame) throw new Error('存档的入口牌桌不匹配。');
    if (f.game === 'poker' && !base) {
      const { engine, sng, pendingDeskSettings, settlementTimes } = f.table;
      validatePoker({ config: engine?.config, engine, sng, pendingDeskSettings, settlementTimes });
      if (service.room.cloud) {
        engine.config.allowCoach = false;
        if (pendingDeskSettings) pendingDeskSettings.allowCoach = false;
      }
    }
    if (service.room.cloud && f.table?.practice === true) throw new Error('云端不能恢复本机练习桌存档。');
    floors.set(f.id,f);instances.add(f.instance);
  }
  if(explicitCabins){
    const valid=Array.isArray(club.cabins)&&club.cabins.length===CLUB_LAYOUT.lifts.length&&
      club.cabins.every((c,i)=>object(c)&&floors.has(c.floor)&&['idle','open'].includes(c.phase)&&
        [...floors.values()].every(f=>f.lifts[i]===(f.id===c.floor?c.phase:'away')));
    if(!valid)throw new Error('存档电梯轿厢或停靠楼层无效。');
  }
  const roster=new Map(), seats=new Set();
  for (const m of club.members) {
    if (!object(m) || !uid(m.clientUid) || roster.has(m.clientUid) || !profiles.get(m.clientUid)?.playerToken ||
        typeof m.seated !== 'boolean' || typeof m.holdingCue !== 'boolean' || !point(m.walk)) {
      throw new Error('存档的玩家身份或位置无效。');
    }
    const f=floors.get(m.floor);
    if (!f || f.instance !== m.instance || (m.seat !== null && !int(m.seat,0,f.capacity-1)) ||
        (m.seated && m.seat === null) || (m.seated && f.game === 'pool' && !m.holdingCue)) {
      throw new Error('存档的玩家楼层或座位无效。');
    }
    // v0.53 did not have a separate cue floor: the held slot was the current seat.
    const cueFloor=m.holdingCue?(m.cueFloor??m.floor):null;
    const cueSlot=m.holdingCue?(m.cueSlot??m.seat):null;
    const cueInstance=m.holdingCue?(m.cueInstance??m.instance):null;
    if(m.holdingCue){
      const home=floors.get(cueFloor);
      if(home?.game!=='pool'||home.instance!==cueInstance||!int(cueSlot,0,home.capacity-1)||!m.walk||
        (m.floor===cueFloor?(!m.seated||m.seat!==cueSlot):(m.seated||m.seat!==null))) {
        throw new Error('存档的球杆归属或槽位无效。');
      }
    }
    if (m.holdingCue || m.seat !== null && !service.isBasePoker(m.floor)) {
      const key=m.holdingCue?`${cueFloor}:${cueSlot}`:`${m.floor}:${m.seat}`;
      if (seats.has(key)) throw new Error('存档的牌桌座位重复。');
      seats.add(key);
    }
    const {clientUid,floor,instance,seat,seated,holdingCue,walk}=m;
    roster.set(clientUid,{clientUid,floor,instance,seat,seated,holdingCue,cueFloor,cueSlot,cueInstance,
      walk:walk&&{x:walk.x,z:walk.z,yaw:walk.yaw}});
  }
  return roster;
}

module.exports={validateClubSave};