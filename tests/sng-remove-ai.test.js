'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { WebSocket } = require('ws');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { PokerFloorTable } = require('../src/games/poker/floorTable');
const { RoomServer } = require('../src/server/roomServer');

const local = { host: '127.0.0.1', port: 0, disableLanDiscovery: true };
const fixedDeck = () => stackedDeck(['As', 'Ad', 'Kd', 'Kc', 'Qs', 'Qc', '2h', '7c', '9s', 'Jd', '3c']);

async function start(t, options, restore) {
  const room = restore ? RoomServer.fromSave(restore, local) : new RoomServer({
    ...local, mode: 'sng', startingStack: 500, bigBlind: 20, maxSeats: 3, allowCoach: false,
    aiDelayMs: 60_000, handOverCooldownMs: 60_000, allInRunoutDelayMs: 0,
    deckFactory: fixedDeck, ...options
  });
  const info = await room.start();
  t.after(() => room.stop());
  return { room, info };
}

async function connect(t, info, clientUid, args = {}) {
  const ws = new WebSocket(info.localUrl);
  const inbox = [];
  let cursor = 0;
  ws.on('message', data => inbox.push(JSON.parse(data)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  function send(type, fields = {}) { ws.send(JSON.stringify({ type, ...fields })); }
  async function next(type, accepts = () => true) {
    const signal = AbortSignal.timeout(3000);
    for (;;) {
      const i = inbox.findIndex((msg, index) => index >= cursor && msg.type === type && accepts(msg.view ?? msg, msg));
      if (i >= 0) {
        cursor = i + 1;
        return inbox[i].view ?? inbox[i];
      }
      try { await once(ws, 'message', { signal }); } catch (error) {
        if (error.code !== 'ABORT_ERR') throw error;
        assert.fail(`${clientUid}: did not receive ${type}: ${inbox.slice(cursor).map(msg => msg.code ?? msg.type)}`);
      }
    }
  }
  send('join', { roomCode: info.roomCode, clientUid, nickname: clientUid, ...args });
  const welcome = await next('welcome');
  return { send, next, welcome };
}

function act(player, handId, actionType, fields = {}) {
  player.send('action', { handId, actionType, actionId: `${handId}-${player.welcome.seatIndex}-${actionType}`, ...fields });
}

test('closed SNG queues removal without changing the hand, then excludes the AI from the next deal', async t => {
  const { room, info } = await start(t, { sng: { allowLateJoin: false }, handOverCooldownMs: 150 });
  const host = await connect(t, info, 'host', { hostKey: info.hostKey });
  const peer = await connect(t, info, 'peer', { seatIndex: 1 });
  host.send('add_ai', { seatIndex: 2 });
  const ready = await host.next('state', v => v.seats[2]?.isAI);
  const { aiId, nickname } = ready.seats[2];
  assert.equal(typeof aiId, 'string');
  host.send('start_hand');
  const dealt = await host.next('state', v => v.handId === 1);
  assert.equal(dealt.canAddAI, false);
  assert.equal(dealt.canRemoveAI, true);
  assert.equal(dealt.seats[2].streetBet, 20);
  assert.equal((await peer.next('state', v => v.handId === 1)).canRemoveAI, false);
  act(host, 1, 'call');
  await peer.next('state', v => v.actingSeat === 1);
  act(peer, 1, 'call');
  await host.next('state', v => v.actingSeat === 2);
  room.chooseAiAction = () => ({ actionType: 'raise', targetStreetBet: 80 });
  room._runAiTurn(2, 1);
  const raised = await host.next('state', v => v.currentBet === 80);
  assert.equal(raised.seats[2].streetBet, 80);
  assert.equal(raised.seats[2].stack, dealt.seats[2].stack - 60);
  assert.equal(raised.pot, 120);
  const before = room.engine.exportSnapshot();

  peer.send('remove_ai', { seatIndex: 2, aiId });
  assert.equal((await peer.next('error')).code, 'NOT_HOST');
  host.send('remove_ai', { seatIndex: 1, aiId });
  assert.equal((await host.next('error')).code, 'INVALID_SEAT');
  host.send('remove_ai', { seatIndex: 2, aiId });
  host.send('remove_ai', { seatIndex: 2, aiId });
  const [queued, peerView] = await Promise.all([host, peer].map(client => client.next('state', v => v.seats[2]?.pendingRemoval)));
  assert.deepEqual(room.engine.exportSnapshot(), before);
  assert.equal(queued.pot, raised.pot);
  assert.deepEqual(queued.legalActions, raised.legalActions);
  assert.ok(queued.seats[0].holeCards && peerView.seats[1].holeCards);
  assert.equal(queued.seats[1].holeCards, null);
  assert.equal(peerView.seats[0].holeCards, null);
  assert.equal(queued.seats[2].holeCards, null);
  assert.equal(peerView.seats[2].holeCards, null);

  act(host, 1, 'fold');
  await peer.next('state', v => v.actingSeat === 1);
  act(peer, 1, 'fold');
  const result = await host.next('state', v => v.phase === 'hand_over');
  const formerSeat = Object.keys(result.settlement.seatNames).find(index => result.settlement.seatNames[index] === nickname);
  // Withdrawn unmatched chips are returned as usual; only 60 is contested.
  assert.equal(result.settlement.payouts[formerSeat], 60);
  assert.equal(result.settlement.netChange[formerSeat], 40);
  assert.equal(result.seats[2], null);
  assert.equal(result.sng.phase, 'running');
  assert.equal(result.sng.rows.find(row => row.nickname === nickname).rank, 3);
  const next = await host.next('state', v => v.handId === 2);
  assert.equal(next.seats[2], null);
  assert.equal(room.engine.handStartStacks[2], undefined);
});

test('hand-over removal frees the chair, guards against stale IDs, and crowns the last entrant', async t => {
  const { room, info } = await start(t, { aiCount: 2, sng: { allowLateJoin: true } });
  const host = await connect(t, info, 'host', { hostKey: info.hostKey });
  host.send('start_hand');
  const dealt = await host.next('state', v => v.handId === 1);
  const initialId = dealt.seats[1].aiId;
  act(host, 1, 'fold');
  await host.next('state', v => v.actingSeat === 1);
  room.chooseAiAction = () => ({ actionType: 'fold' });
  room._runAiTurn(1, 1);
  await host.next('state', v => v.phase === 'hand_over');

  host.send('remove_ai', { seatIndex: 1, aiId: initialId });
  const freed = await host.next('state', v => v.seats[1] === null);
  assert.equal(freed.sng.phase, 'running');
  const guest = await connect(t, info, 'late', { seatIndex: 1 });
  assert.deepEqual((await guest.next('state')).joinSeats, [1]);
  host.send('add_ai', { seatIndex: 1, avatar: 'fox' });
  const installed = await host.next('state', v => v.seats[1]?.isAI);
  assert.notEqual(installed.seats[1].aiId, initialId);
  assert.equal(installed.seats[1].pendingRemoval, false);
  host.send('remove_ai', { seatIndex: 1, aiId: initialId });
  assert.equal((await host.next('error')).code, 'INVALID_SEAT');
  host.send('remove_ai', { seatIndex: 2 }); // Existing clients can omit aiId.
  await host.next('state', v => v.seats[2] === null);
  host.send('remove_ai', { seatIndex: 1, aiId: installed.seats[1].aiId });
  const finished = await host.next('state', v => v.sng.phase === 'finished');
  assert.deepEqual(finished.sng.rows.map(row => row.rank), [1, 4, 3, 2]);
  assert.deepEqual(finished.seats.slice(1), [null, null]);
  host.send('sng_restart');
  const reopened = await host.next('state', v => v.sng.phase === 'waiting');
  assert.deepEqual(reopened.seats.slice(1), [null, null]);
});

test('3D floor uses the same removal permission, and a saved reservation still prevents AI re-entry', async t => {
  const { room, info } = await start(t, { startGame: 'empty', walkEnabled: true, allInRunoutDelayMs: 5 });
  const host = await connect(t, info, 'floor-host', { hostKey: info.hostKey, walk: true });
  const guest = await connect(t, info, 'floor-guest', { walk: true });
  await Promise.all([host, guest].map(client => client.next('walk_state')));
  host.send('floor_assign', { floorId: 1, game: 'poker' });
  await host.next('floor_state', msg => msg.game === 'poker' && !msg.basePoker);
  const floor = room.social.floors.get(1);
  const actor = [...floor.walk.actors.values()].find(entry => entry.clientUid === 'floor-host');
  const chair = floor.walk.seats[0];
  const scale = 1 + 1.72 / Math.hypot(chair.x, chair.z);
  assert.ok(actor);
  Object.assign(actor, { x: chair.x * scale, z: chair.z * scale, y: 0, dx: 0, dz: 0, expires: 0 });
  host.send('world_interact', { floorId: 1 });
  await host.next('state', v => v.viewerSeat === 0);
  host.send('configure_game', { floorId: 1, config: {
    mode: 'sng', startingStack: 80, bigBlind: 20, sng: { allowLateJoin: false, entries: 2 }
  } });
  await host.next('state', v => v.sng?.phase === 'waiting');
  host.send('add_ai', { floorId: 1, seatIndex: 1 });
  const waiting = await host.next('state', v => v.seats[1]?.isAI);
  floor.table.engine.deckFactory = fixedDeck;
  host.send('start_hand', { floorId: 1 });
  const dealt = await host.next('state', v => v.handId === 1 && v.viewerSeat === 0);
  assert.deepEqual([dealt.canAddAI, dealt.canRemoveAI], [false, true]);
  assert.equal((await guest.next('state', v => v.handId === 1)).canRemoveAI, false);
  const { aiId } = waiting.seats[1];
  guest.send('remove_ai', { floorId: 1, seatIndex: 1, aiId });
  await guest.next('floor_notice', m => m.message.includes('房主'));
  host.send('remove_ai', { floorId: 1, seatIndex: 1, aiId });
  await host.next('state', v => v.seats[1]?.pendingRemoval);
  const profiles = new Map(['floor-host', 'floor-guest'].map(uid => [uid, { clientUid: uid, nickname: uid }]));
  const save = JSON.parse(JSON.stringify(floor.table.exportSave()));
  const resumed = new PokerFloorTable(() => {}, { aiDelayMs: 60_000, allInRunoutDelayMs: 5, opts: { allowCoach: false } });
  t.after(() => resumed.reset());
  assert.ok(resumed.restoreSave(save, profiles));
  assert.ok(resumed.setConnected('floor-host', true));
  const restored = resumed.view('floor-host', true).view;
  assert.equal(restored.seats[1].aiId, aiId);
  assert.equal(restored.seats[1].pendingRemoval, true);
  assert.equal(restored.seats[1].holeCards, null);
  assert.equal(resumed.handle('floor-host', { type: 'set_paused', paused: false }, true), true);
  assert.equal(resumed.handle('floor-host', { type: 'action', handId: 1, actionType: 'raise', targetStreetBet: 80 }, true), true);
  resumed.d.chooseAiAction = () => ({ actionType: 'call' });
  resumed.d._runAiTurn(1, 1);
  assert.equal(resumed.view('floor-host', true).view.seats[1].pendingRemoval, true);
  while (resumed.engine.allInRunout) resumed.engine.advanceRunoutStep();
  resumed.publish();
  const final = resumed.view('floor-host', true).view;
  assert.equal(final.sng.phase, 'finished');
  assert.equal(final.seats[1], null);
  assert.deepEqual(final.sng.rows.map(({ rank, entriesUsed }) => [rank, entriesUsed]), [[1, 1], [2, 1]]);
});

test('legacy saves without an AI ID or a removal reservation restore normally', async t => {
  const { room, info } = await start(t, { aiCount: 1 });
  const host = await connect(t, info, 'old-host', { hostKey: info.hostKey });
  const ready = await host.next('state');
  const save = room.exportSave('old-host');
  delete save.snapshot.players.find(player => player.isAI).aiId;
  const restored = await start(t, {}, save);
  const owner = await connect(t, restored.info, 'old-host', { playerToken: host.welcome.playerToken });
  const view = await owner.next('state');
  assert.equal(view.canRemoveAI, true);
  assert.equal(typeof view.seats[1].aiId, 'string');
  assert.notEqual(view.seats[1].aiId, ready.seats[1].aiId);
  assert.equal(view.seats[1].pendingRemoval, false);
  owner.send('remove_ai', { seatIndex: 1, aiId: view.seats[1].aiId });
  await owner.next('state', v => v.seats[1] === null);
});


test('an AI that naturally wins the tournament still takes first place when its chair is cleared', async t => {
  const { room, info } = await start(t, {
    aiCount: 1, startingStack: 80, sng: { entries: 1, allowLateJoin: false },
    deckFactory: () => stackedDeck(['Kd', 'Kc', 'As', 'Ad', '2h', '7c', '9s', 'Jd', '3c'])
  });
  const host = await connect(t, info, 'host', { hostKey: info.hostKey });
  host.send('start_hand');
  const dealt = await host.next('state', v => v.handId === 1);
  host.send('remove_ai', { seatIndex: 1, aiId: dealt.seats[1].aiId });
  await host.next('state', v => v.seats[1]?.pendingRemoval);
  act(host, 1, 'raise', { targetStreetBet: 80 });
  await host.next('state', v => v.actingSeat === 1);
  room.chooseAiAction = () => ({ actionType: 'call' });
  room._runAiTurn(1, 1);
  const final = await host.next('state', v => v.sng.phase === 'finished');
  assert.equal(final.viewerSeat, null);
  assert.deepEqual(final.seats, [null, null, null]);
  assert.deepEqual(final.sng.rows.map(({ rank, out, stack }) => [rank, out, stack]), [[2, true, 0], [1, false, 160]]);
  host.send('sng_restart');
  const reopened = await host.next('state', v => v.sng.phase === 'waiting');
  assert.deepEqual(reopened.seats, [null, null, null]);
  assert.deepEqual(reopened.joinSeats, [0, 1, 2]);
});

test('when every remaining AI is queued, the last in removal order wins and no chair stays occupied', async t => {
  const { room, info } = await start(t, { aiCount: 2 });
  const host = await connect(t, info, 'rail-host', { hostKey: info.hostKey });
  host.send('stand_up');
  await host.next('welcome', m => m.seatIndex === null);
  host.send('start_hand');
  const dealt = await host.next('state', v => v.handId === 1 && v.viewerSeat === null);
  for (const seatIndex of [2, 1]) {
    host.send('remove_ai', { seatIndex, aiId: dealt.seats[seatIndex].aiId });
    await host.next('state', v => v.seats[seatIndex]?.pendingRemoval);
  }
  room.chooseAiAction = () => ({ actionType: 'fold' });
  room._runAiTurn(dealt.actingSeat, 1);
  const final = await host.next('state', v => v.sng.phase === 'finished');
  assert.deepEqual(final.sng.rows.map(({ seatIndex, rank, out }) => [seatIndex, rank, out]), [[1, 1, false], [2, 2, true]]);
  assert.deepEqual(final.seats, [null, null, null]);
  host.send('sng_restart');
  const reopened = await host.next('state', v => v.sng.phase === 'waiting');
  assert.deepEqual(reopened.seats, [null, null, null]);
  assert.deepEqual(reopened.joinSeats, [0, 1, 2]);
});
