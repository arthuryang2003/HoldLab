'use strict';

const { once } = require('node:events');
const assert = require('node:assert/strict');
const test = require('node:test');
const { WebSocket, WebSocketServer } = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { stackedDeck } = require('../src/games/poker/engine/deck');

const deck = [...'23456789TJQKA'].flatMap((rank) => [...'shdc'].map((suit) => rank + suit));
function cards(handId) {
  const hands = handId % 2 === 1 ? ['As', 'Ad', 'Kc', 'Kd'] : ['Kc', 'Kd', 'As', 'Ad'];
  const top = [...hands, '2h', '7c', '9s', 'Jd', '3c'];
  return [...top, ...deck.filter((card) => !top.includes(card))];
}

async function openRoom(t, options = {}) {
  const room = new RoomServer({
    port: 0, host: '127.0.0.1', disableLanDiscovery: true,
    mode: 'sng', bigBlind: 100, sng: { entries: 2 },
    autoStart: true, startingStack: 1000, allowCoach: false, handOverCooldownMs: 0,
    allInRunoutDelayMs: 0, deckFactory: cards, ...options
  });
  if (!room.cloud) {
    const info = await room.start();
    t.after(() => room.stop());
    return { room, info };
  }
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  gateway.on('connection', ws => { if (!room.acceptSocket(ws)) ws.close(1008); });
  t.after(async () => {
    await room.stop();
    await new Promise(resolve => gateway.close(resolve));
  });
  await once(gateway, 'listening');
  const info = { ...await room.startEmbedded(), localUrl: `ws://127.0.0.1:${gateway.address().port}` };
  return { room, info };
}

async function client(info, join, expectError = false) {
  const socket = new WebSocket(info.localUrl);
  const inbox = [];
  let cursor = 0;
  socket.on('message', (message) => inbox.push(JSON.parse(message)));
  await once(socket, 'open');
  const send = (type, fields = {}) => socket.send(JSON.stringify({ type, ...fields }));
  const next = async (type, match = () => true) => {
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      const index = inbox.findIndex((message, i) => i >= cursor && message.type === type && match(message.view ?? message));
      if (index !== -1) {
        cursor = index + 1;
        return inbox[index].view ?? inbox[index];
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`Timed out waiting for ${type}; received ${inbox.slice(cursor).map((msg) => msg.code ?? msg.type)}`);
  };
  send('join', { roomCode: info.roomCode, ...join });
  const welcome = await next(expectError ? 'error' : 'welcome');
  return { socket, send, next, welcome };
}

function action(player, handId, actionType, targetStreetBet) {
  player.send('action', { handId, actionType, targetStreetBet, actionId: `${handId}-${player.welcome.seatIndex}-${actionType}` });
}

test('SNG admits a late player and a bot while paused and applies a blind increase to the next hand', async (t) => {
  const { room, info } = await openRoom(t, {
    maxSeats: 4,
    sng: { entries: 2, speed: 'custom', levels: [{ bb: 100, minutes: 1 }, { bb: 150, minutes: 1 }] }
  });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const friend = await client(info, { clientUid: 'friend' });
  const waiting = await host.next('state', (view) => view.sng.rows.length === 2);
  assert.equal(waiting.sng.phase, 'waiting');
  assert.equal(waiting.handId, 0);
  host.send('start_hand');
  const first = await host.next('state', (view) => view.phase === 'preflop');
  const friendFirst = await friend.next('state', (view) => view.phase === 'preflop');
  assert.deepEqual(first.seats[0].holeCards, ['As', 'Ad']);
  assert.equal(first.seats[1].holeCards, null);
  assert.equal(friendFirst.seats[0].holeCards, null);

  const late = await client(info, { clientUid: 'late', seatIndex: 2 });
  assert.equal(late.welcome.seatIndex, null);
  host.send('set_paused', { paused: true });
  await host.next('state', view => view.paused);
  assert.equal(first.config.sng.allowLateJoin, true);
  assert.equal(first.canAddAI, true);
  assert.equal(friendFirst.canAddAI, false);
  friend.send('add_ai', { seatIndex: 3 });
  assert.equal((await friend.next('error')).code, 'NOT_HOST');
  host.send('add_ai', { seatIndex: 3 });
  const withBot = await host.next('state', view => view.seats[3]?.waitingForNextHand);
  assert.equal(withBot.sng.rows.find(row => row.seatIndex === 3).entriesUsed, 1);
  assert.equal(withBot.seats[3].streetBet, 0);
  assert.equal(withBot.pot, first.pot);
  late.send('take_seat', { seatIndex: 2 });
  await late.next('welcome', msg => msg.seatIndex === 2);
  const joined = await late.next('state', view => view.viewerSeat === 2 && view.paused);
  assert.equal(joined.seats[2].holeCards, null);
  assert.equal(joined.seats[2].inHand, false);
  assert.equal(joined.seats[2].waitingForNextHand, true);
  assert.equal(joined.legalActions, null);
  assert.ok(joined.seats.every(seat => seat?.holeCards == null));
  const self = joined.sng.rows.find(row => row.isSelf);
  assert.equal(self.entriesUsed, 1);
  host.send('set_paused', { paused: false });
  await host.next('state', view => !view.paused);

  room.sng.state.elapsedMs = 60_000;
  room._broadcast();
  const advanced = await host.next('state', (view) => view.sng.level === 2);
  assert.equal(advanced.config.bigBlind, 100);
  assert.equal(advanced.seats[1].streetBet, 100);
  action(host, 1, 'fold');
  const second = await host.next('state', (view) => view.handId === 2);
  assert.equal(second.config.bigBlind, 150);
  const lateNext = await late.next('state', view => view.handId === 2);
  assert.equal(lateNext.seats[2].holeCards.length, 2);
  assert.equal(lateNext.seats[2].waitingForNextHand, false);
  assert.equal(lateNext.seats[3].inHand, true);
  assert.equal(lateNext.seats[3].waitingForNextHand, false);
});

test('closed SNG rejects new humans and AI, but preserves token reconnect and return to the original chair', async t => {
  const { room, info } = await openRoom(t, { maxSeats: 4, sng: { allowLateJoin: false } });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  let peer = await client(info, { clientUid: 'peer' });
  assert.equal((await host.next('state', v => v.sng.phase === 'waiting')).canAddAI, true);
  host.send('start_hand');
  const active = await host.next('state', v => v.sng.phase === 'running');
  assert.equal(active.config.sng.allowLateJoin, false);
  assert.equal(active.sng.allowLateJoin, false);
  assert.equal(active.canAddAI, false);
  const late = await client(info, { clientUid: 'late', seatIndex: 2 });
  assert.equal(late.welcome.seatIndex, null);
  const rail = await late.next('state', v => v.sng.phase === 'running');
  assert.deepEqual(rail.joinSeats, []);
  assert.equal(rail.sng.canSit, false);
  late.send('take_seat', { seatIndex: 2 });
  assert.equal((await late.next('error')).code, 'INVALID_SEAT');
  host.send('add_ai', { seatIndex: 3 });
  assert.equal((await host.next('error')).code, 'BAD_MESSAGE');
  host.send('configure_game', { config: { mode: 'sng', bigBlind: 100, startingStack: 1000, sng: { allowLateJoin: true } } });
  assert.equal((await host.next('error')).code, 'BAD_MESSAGE');
  assert.deepEqual(room.engine.seats.slice(2), [null, null]);

  peer.socket.terminate();
  await host.next('state', v => v.seats[1]?.connected === false);
  peer = await client(info, { clientUid: 'peer', playerToken: peer.welcome.playerToken });
  assert.equal(peer.welcome.seatIndex, 1);
  assert.equal(peer.welcome.reconnected, true);
  assert.equal((await peer.next('state')).seats[1].holeCards.length, 2);
  peer.send('stand_up');
  await peer.next('welcome', m => m.seatIndex === null);
  const stood = await peer.next('state', v => v.sng.returnSeat === 1);
  assert.equal(stood.sng.canSit, true);
  peer.send('take_seat', { seatIndex: 1 });
  await peer.next('welcome', m => m.seatIndex === 1);
  const back = await peer.next('state', v => v.viewerSeat === 1);
  assert.equal(back.sng.rows.length, 2);
  assert.equal(back.sng.rows.find(row => row.isSelf).entriesUsed, 1);
});

test('an eliminated SNG guest cannot register again or forfeit an entrant reusing the chair', async t => {
  const { room, info } = await openRoom(t, { maxSeats: 4, handOverCooldownMs: 10, aiDelayMs: 60_000 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const peer = await client(info, { clientUid: 'peer' });
  const retired = await client(info, { clientUid: 'retired' });
  host.send('start_hand');
  await host.next('state', v => v.handId === 1 && v.actingSeat === 0);
  retired.send('sng_decline');
  await retired.next('welcome', m => m.seatIndex === null);
  action(host, 1, 'fold');
  const rail = await retired.next('state', v => v.handId === 2);
  assert.equal(rail.sng.rows.find(row => row.isSelf).out, true);
  assert.deepEqual(rail.joinSeats, []);
  assert.equal(rail.sng.returnSeat, null);
  for (const seatIndex of [2, 3]) {
    retired.send('take_seat', { seatIndex });
    assert.equal((await retired.next('error')).code, 'INVALID_SEAT');
  }
  host.send('add_ai', { seatIndex: 2 });
  await host.next('state', v => v.seats[2]?.waitingForNextHand);
  retired.send('leave_room');
  await once(retired.socket, 'close');
  assert.equal(room.sng.row(2).isAI, true);
  action(peer, 2, 'fold');
  const next = await host.next('state', v => v.handId === 3);
  assert.equal(next.seats[2].inHand, true);
  assert.deepEqual(next.sng.rows.filter(row => row.seatIndex === 2).map(row => row.out), [true, false]);
});

test('SNG keeps a newly added bot when an old eliminated bot used the same seat', async t => {
  const { room, info } = await openRoom(t, {
    maxSeats: 3, sng: { entries: 1 }, aiDelayMs: 0,
    deckFactory: () => {
      const top = ['Kc', 'Kd', 'Qc', 'Qd', 'As', 'Ad', '2h', '7c', '9s', 'Jh', '3c'];
      return [...top, ...deck.filter(card => !top.includes(card))];
    }
  });
  room.chooseAiAction = () => ({ actionType: 'call' });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const peer = await client(info, { clientUid: 'peer', seatIndex: 2 });
  host.send('add_ai', { seatIndex: 1, avatar: 'bear' });
  await host.next('state', v => v.seats[1]?.isAI);
  host.send('start_hand');
  await host.next('state', v => v.handId === 1 && v.actingSeat === 0);
  action(host, 1, 'raise', 1000);
  await peer.next('state', v => v.handId === 1 && v.actingSeat === 2);
  action(peer, 1, 'fold');
  await host.next('state', v => v.handId === 2 && v.seats[1] === null);
  host.send('add_ai', { seatIndex: 1, avatar: 'rabbit' });
  const replaced = await host.next('state', v => v.handId === 2 && v.seats[1]?.waitingForNextHand);
  const copies = replaced.sng.rows.filter(row => row.seatIndex === 1);
  assert.deepEqual(copies.map(row => row.out), [true, false]);
  action(peer, 2, 'fold');
  const next = await host.next('state', v => v.handId === 3 && v.seats[1]?.inHand);
  assert.equal(next.seats[1].avatar, 'rabbit');
  assert.equal(next.seats[1].holeCards, null);
  assert.equal(room.sng.row(1).entriesUsed, 1);
});

test('SNG per-hand blind test applies the new blinds on deal and keeps the capped level', async (t) => {
  const { info } = await openRoom(t, {
    maxSeats: 2,
    sng: { perHand: true, maxLevel: 2 }
  });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const friend = await client(info, { clientUid: 'friend' });
  host.send('start_hand');
  const first = await host.next('state', (view) => view.phase === 'preflop');
  assert.equal(first.sng.level, 1);
  assert.equal(first.sng.nextBB, 150);
  assert.equal(first.config.bigBlind, 100);
  action(host, 1, 'fold');
  const settlement = await host.next('state', (view) => view.phase === 'hand_over');
  assert.equal(settlement.sng.level, 1);
  assert.equal(settlement.config.bigBlind, 100);
  const second = await host.next('state', (view) => view.handId === 2);
  const friendSecond = await friend.next('state', (view) => view.handId === 2);
  assert.equal(second.sng.level, 2);
  assert.equal(second.sng.nextBB, null);
  assert.equal(second.config.bigBlind, 150);
  assert.equal(second.seats[0].streetBet, 150);
  assert.equal(second.seats[1].holeCards, null);
  assert.equal(friendSecond.seats[0].holeCards, null);
  action(friend, 2, 'fold');
  const third = await host.next('state', (view) => view.handId === 3);
  assert.equal(third.sng.level, 2);
  assert.equal(third.config.bigBlind, 150);
});

test('SNG reentry survives pause and reconnect, exhausts its cap, and reopens registration', async (t) => {
  const { info } = await openRoom(t);
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  let friend = await client(info, { clientUid: 'friend' });
  host.send('start_hand');
  await host.next('state', (view) => view.phase === 'preflop');
  action(host, 1, 'raise', 1000);
  await friend.next('state', (view) => view.actingSeat === 1);
  action(friend, 1, 'call');
  const pending = await friend.next('state', (view) => view.sng.canReenter);
  assert.equal(pending.sng.awaitingReentry, true);
  host.send('set_paused', { paused: true });
  const paused = await friend.next('state', (view) => view.paused);
  friend.socket.close();
  await once(friend.socket, 'close');
  friend = await client(info, { playerToken: friend.welcome.playerToken });
  const restored = await friend.next('state', (view) => view.paused);
  assert.equal(restored.sng.canReenter, paused.sng.canReenter);
  friend.send('rebuy', { amount: 999999 });
  const reentered = await friend.next('state', (view) => view.sng.rows[1].entriesUsed === 2);
  assert.equal(reentered.paused, true);
  host.send('set_paused', { paused: false });
  await friend.next('state', (view) => !view.paused);
  assert.equal(reentered.seats[1].stack, 1000);
  assert.equal(reentered.sng.canReenter, false);
  await friend.next('state', (view) => view.handId === 2 && view.actingSeat === 1);
  action(friend, 2, 'raise', 1000);
  await host.next('state', (view) => view.handId === 2 && view.actingSeat === 0);
  action(host, 2, 'call');
  await friend.next('welcome', (message) => message.seatIndex === null);
  const finished = await friend.next('state', (view) => view.sng.phase === 'finished');
  assert.deepEqual(finished.sng.rows.map((row) => [row.rank, row.out, row.entriesUsed, row.isSelf]),
    [[1, false, 1, false], [2, true, 2, true]]);

  host.send('sng_restart');
  const restarted = await friend.next('state', (view) => view.sng.phase === 'waiting');
  assert.equal(restarted.sng.canSit, true);
  assert.equal(restarted.config.bigBlind, 100);
  assert.equal(restarted.seats[0].stack, 1000);
  friend.send('take_seat', { seatIndex: 1 });
  await friend.next('welcome', (message) => message.seatIndex === 1);
});

test('A busted SNG walker can wait through the next deal and queue reentry from the rail', async (t) => {
  const { room, info } = await openRoom(t, { maxSeats: 3, walkEnabled: true, handOverCooldownMs: 300 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const second = await client(info, { clientUid: 'second' });
  let friend = await client(info, { clientUid: 'friend' });
  for (const [seatIndex, player] of [host, second, friend].entries()) {
    const frame = await player.next('walk_state', message => message.players.some(row => row.clientUid === player.welcome.clientUid));
    assert.ok(frame.players.length);
    const entry = [...room.walk.actors.values()].find(row => row.clientUid === player.welcome.clientUid);
    Object.assign(entry, room.walk.seats[seatIndex]);
    player.send('take_seat', { seatIndex });
    player.welcome = await player.next('welcome', message => message.seatIndex === seatIndex);
  }
  host.send('start_hand');
  await host.next('state', view => view.actingSeat === 0);
  action(host, 1, 'fold');
  await second.next('state', view => view.actingSeat === 1);
  action(second, 1, 'raise', 1000);
  await friend.next('state', view => view.actingSeat === 2);
  action(friend, 1, 'call');
  const eligible = await friend.next('state', view => view.sng.canReenter);
  assert.equal(eligible.sng.awaitingReentry, false);
  friend.send('stand_up');
  await friend.next('welcome', message => message.seatIndex === null);
  await friend.next('state', view => view.sng.canReenter && view.handId === 2);
  const actor = [...room.walk.actors.values()].find(row => row.clientUid === 'friend');
  Object.assign(actor, { airborne: true, y: 1.5, knockX: 0.2, knockZ: 0.6 });
  friend.send('rebuy');
  const queued = await friend.next('state', view => view.sng.reentryQueued);
  assert.equal(queued.seats[2].stack, 0);
  assert.equal(queued.seats[2].inHand, false);
  assert.equal(queued.seats[2].leftTable, true);
  assert.equal(room.sng.row(2).bustedHandId, 1);
  assert.equal(queued.actingSeat, 1);
  const { playerToken } = friend.welcome;
  friend.socket.close();
  await once(friend.socket, 'close');
  friend = await client(info, { playerToken });
  assert.equal(friend.welcome.seatIndex, null);
  assert.equal((await friend.next('state', view => view.handId === 2)).sng.reentryQueued, true);
  action(second, 2, 'fold');
  await friend.next('welcome', message => message.seatIndex === 2);
  const resumed = await friend.next('state', view => view.handId === 3 && view.viewerSeat === 2);
  assert.equal(resumed.seats[2].inHand, true);
  assert.equal(resumed.seats[2].holeCards.length, 2);
  assert.equal(resumed.sng.rows.find(row => row.isSelf).entriesUsed, 2);
});

test('A busted SNG walker can sit in another chair and buy in for the following hand', async (t) => {
  const { room, info } = await openRoom(t, { maxSeats: 4, walkEnabled: true, handOverCooldownMs: 300 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const second = await client(info, { clientUid: 'second' });
  let friend = await client(info, { clientUid: 'friend' });
  for (const [seatIndex, player] of [host, second, friend].entries()) {
    const frame = await player.next('walk_state', message => message.players.some(row => row.clientUid === player.welcome.clientUid));
    assert.ok(frame.players.length);
    const entry = [...room.walk.actors.values()].find(row => row.clientUid === player.welcome.clientUid);
    Object.assign(entry, room.walk.seats[seatIndex]);
    player.send('take_seat', { seatIndex });
    player.welcome = await player.next('welcome', message => message.seatIndex === seatIndex);
  }
  host.send('start_hand');
  await host.next('state', view => view.actingSeat === 0);
  action(host, 1, 'fold');
  await second.next('state', view => view.actingSeat === 1);
  action(second, 1, 'raise', 1000);
  await friend.next('state', view => view.actingSeat === 2);
  action(friend, 1, 'call');
  const eligible = await friend.next('state', view => view.sng.canReenter);
  assert.equal(eligible.sng.awaitingReentry, false);
  friend.send('stand_up');
  await friend.next('welcome', message => message.seatIndex === null);
  await friend.next('state', view => view.sng.canReenter && view.handId === 2);
  const actor = [...room.walk.actors.values()].find(row => row.clientUid === 'friend');
  Object.assign(actor, room.walk.seats[3]);
  assert.equal(room.walk.near(actor), 3);
  friend.send('take_seat', { seatIndex: 3 });
  await friend.next('welcome', msg => msg.seatIndex === 3);
  const seated = await friend.next('state', view => view.viewerSeat === 3);
  assert.equal(seated.sng.canReenter, true);
  assert.equal(seated.seats[3].holeCards, null);
  friend.send('rebuy');
  const queued = await friend.next('state', view => view.sng.reentryQueued);
  assert.equal(queued.seats[2].stack, 0);
  assert.equal(queued.seats[2].inHand, false);
  assert.equal(queued.seats[2].leftTable, true);
  assert.equal(room.sng.row(2).bustedHandId, 1);
  assert.equal(queued.actingSeat, 1);
  const { playerToken } = friend.welcome;
  friend.socket.close();
  await once(friend.socket, 'close');
  friend = await client(info, { playerToken });
  assert.equal(friend.welcome.seatIndex, 3);
  assert.equal((await friend.next('state', view => view.handId === 2)).sng.reentryQueued, true);
  action(second, 2, 'fold');
  const resumed = await friend.next('state', view => view.handId === 3 && view.viewerSeat === 3);
  assert.equal(resumed.seats[2], null);
  assert.equal(resumed.seats[3].inHand, true);
  assert.equal(resumed.seats[3].holeCards.length, 2);
  assert.equal(resumed.seats[3].stack + resumed.seats[3].totalCommitted, 1000);
  assert.equal(resumed.sng.rows.find(row => row.isSelf).entriesUsed, 2);
});

for (const walkEnabled of [false, true]) {
  test(`SNG ${walkEnabled ? '3D' : '2D'} stand-up reserves the original seat without taking blinds`, async (t) => {
    const { room, info } = await openRoom(t, { maxSeats: 3, walkEnabled });
    const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
    const second = await client(info, { clientUid: 'second' });
    let friend = await client(info, { clientUid: 'friend' });
    if (walkEnabled) {
      for (const [seatIndex, player] of [host, second, friend].entries()) {
        await player.next('walk_state');
        const actor = [...room.walk.actors.values()].find(row => row.clientUid === player.welcome.clientUid);
        Object.assign(actor, room.walk.seats[seatIndex]);
        player.send('take_seat', { seatIndex });
        player.welcome = await player.next('welcome', message => message.seatIndex === seatIndex);
      }
    } else {
      for (const [seatIndex, player] of [host, second, friend].entries()) {
        if (player.welcome.seatIndex === seatIndex) continue;
        player.send('take_seat', { seatIndex });
        player.welcome = await player.next('welcome', message => message.seatIndex === seatIndex);
      }
    }
    host.send('start_hand');
    await host.next('state', view => view.actingSeat === 0);
    action(host, 1, 'call');
    await friend.next('state', view => view.actingSeat === 1);
    friend.send('stand_up');
    const stood = await friend.next('welcome', message => message.seatIndex === null);
    assert.equal(stood.walk, walkEnabled);
    const reserved = await friend.next('state', view => view.sng.returnSeat === 2);
    assert.equal(reserved.seats[2].folded, true);
    assert.equal(Object.hasOwn(reserved, 'spectatorHoleCards'), false);
    assert.equal(reserved.seats[0].holeCards, null);
    assert.equal(reserved.seats[1].holeCards, null);
    assert.equal(reserved.seats[2].holeCards, null);
    assert.equal(reserved.seats[2].totalCommitted, 100);
    assert.equal(reserved.seats[2].leftTable, true);
    assert.equal(reserved.sng.rows.find(row => row.isSelf).out, false);
    assert.equal(reserved.sng.canWithdraw, true);
    const peekTarget = 1;
    const ownFirstHand = await second.next('state', view => view.handId === 1);
    const requestPeek = async (handId) => {
      friend.send('peek_cards', { seatIndex: peekTarget, handId });
      return friend.next('peek_cards');
    };
    const placeNearPeekTarget = () => {
      const actor = [...room.walk.actors.values()].find(row => row.clientUid === 'friend');
      const { x, z } = room.walk.seats[peekTarget];
      const scale = 1 + 1.67 / Math.hypot(x, z);
      Object.assign(actor, { x: x * scale, z: z * scale });
    };
    const leakedPeeks = [];
    if (walkEnabled) {
      for (const peer of [host, second]) {
        peer.socket.on('message', message => {
          const payload = JSON.parse(message);
          if (payload.type === 'peek_cards') leakedPeeks.push(payload);
        });
      }
      placeNearPeekTarget();
      assert.deepEqual((await requestPeek(1)).cards, ownFirstHand.seats[peekTarget].holeCards);
      assert.equal(room.exportSnapshot().walkProfiles.find(profile => profile.clientUid === 'friend').pokerSpectator, true);
    }

    const closed = once(friend.socket, 'close');
    friend.socket.close();
    await closed;
    friend = await client(info, { playerToken: stood.playerToken, clientUid: 'friend' });
    assert.equal(friend.welcome.seatIndex, null);
    await friend.next('state', view => view.sng.returnSeat === 2);
    if (walkEnabled) {
      placeNearPeekTarget();
      assert.deepEqual((await requestPeek(1)).cards, ownFirstHand.seats[peekTarget].holeCards);
    }
    action(second, 1, 'fold');
    const secondHand = await friend.next('state', view => view.handId === 2);
    assert.equal(secondHand.seats[2].streetBet, 0);
    assert.equal(secondHand.seats[2].stack, 900);
    assert.equal(secondHand.seats[2].inHand, false);
    assert.equal(secondHand.seats[2].holeCards, null);
    assert.equal(secondHand.actingSeat, 1);
    assert.ok(secondHand.seats.every(seat => seat.holeCards === null));

    if (walkEnabled) {
      await friend.next('walk_state', frame => frame.nearPeekSeat === peekTarget);
      const ownView = await second.next('state', view => view.handId === 2);
      assert.equal((await requestPeek(1)).cards, null);
      assert.deepEqual((await requestPeek(2)).cards, ownView.seats[peekTarget].holeCards);
      for (const peer of [host, second]) {
        peer.send('ping', { ts: 42 });
        await peer.next('pong', message => message.ts === 42);
      }
      assert.deepEqual(leakedPeeks, []);
      const actor = [...room.walk.actors.values()].find(row => row.clientUid === 'friend');
      Object.assign(actor, room.walk.seats[2]);
      room.walk.send();
      await friend.next('walk_state', frame => frame.nearSeat === 2);
    }
    friend.send('take_seat', { seatIndex: 2 });
    friend.welcome = await friend.next('welcome', message => message.seatIndex === 2);
    const returned = await friend.next('state', view => view.viewerSeat === 2);
    assert.equal(returned.handId, 2);
    assert.equal(returned.seats[2].inHand, false);
    assert.ok(returned.seats.every(seat => seat.holeCards === null));
    if (walkEnabled) assert.equal((await requestPeek(2)).cards, null);
    assert.equal(returned.legalActions, null);
    action(second, 2, 'fold');
    const next = await friend.next('state', view => view.handId === 3);
    assert.equal(next.seats[2].folded, false);
    assert.equal(next.seats[2].holeCards.length, 2);
    assert.equal(next.sng.rows.find(row => row.isSelf).entriesUsed, 1);
  });
}

test('standing after a fold does not expose the table or restore action after reseating', async t => {
  const { info } = await openRoom(t, { maxSeats: 3 });
  const a = await client(info, { hostKey: info.hostKey, clientUid: 'seatedA' });
  const b = await client(info, { clientUid: 'seatedB', seatIndex: 1 });
  const c = await client(info, { clientUid: 'seatedC', seatIndex: 2 });
  a.send('start_hand');
  await a.next('state', view => view.handId === 1 && view.actingSeat === 0);
  action(a, 1, 'fold');
  const foldedButSeated = await a.next('state', view => view.seats[0].folded);
  assert.equal(foldedButSeated.seats[2].holeCards, null);
  a.send('stand_up');
  await a.next('welcome', message => message.seatIndex === null);
  const standing = await a.next('state', view => view.viewerSeat === null);
  assert.ok(standing.seats.every(seat => seat.holeCards === null));
  a.send('take_seat', { seatIndex: 0 });
  await a.next('welcome', message => message.seatIndex === 0);
  const returned = await a.next('state', view => view.viewerSeat === 0);
  assert.equal(returned.seats[0].folded, true);
  assert.equal(returned.seats[1].holeCards, null);
  assert.equal(returned.seats[2].holeCards, null);
  action(b, 1, 'call');
  await c.next('state', view => view.actingSeat === 2);
  action(c, 1, 'check');
  const flop = await a.next('state', view => view.phase === 'flop');
  assert.equal(flop.actingSeat, 1);
  assert.equal(flop.legalActions, null);
  action(a, 1, 'call');
  assert.equal((await a.next('error')).code, 'NOT_YOUR_TURN');
});

test('Cloud SNG eliminated A can privately peek at nearby B, without seeing C or affecting B’s raise', async t => {
  const { room, info } = await openRoom(t, {
    cloud: true, walkEnabled: true, maxSeats: 3, bigBlind: 20, sng: { entries: 1 },
    handOverCooldownMs: 200,
    deckFactory: () => stackedDeck(['As', 'Ad', '8c', '8d', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c'])
  });
  const a = await client(info, { hostKey: info.hostKey, clientUid: 'realA' });
  const c = await client(info, { clientUid: 'realC' });
  const b = await client(info, { clientUid: 'realB' });
  const actor = uid => [...room.walk.actors.values()].find(player => player.clientUid === uid);
  const approach = (uid, seatIndex) => {
    const { x, z } = room.walk.seats[seatIndex];
    const scale = 1 + 1.67 / Math.hypot(x, z);
    Object.assign(actor(uid), { x: x * scale, z: z * scale, y: 0, dx: 0, dz: 0, expires: 0 });
    room.walk.send();
  };
  const peek = (player, handId, seatIndex) => {
    player.send('peek_cards', { seatIndex, handId });
    return player.next('peek_cards');
  };
  for (const [seatIndex, [player, uid]] of [[a, 'realA'], [c, 'realC'], [b, 'realB']].entries()) {
    Object.assign(actor(uid), room.walk.seats[seatIndex]);
    player.send('take_seat', { seatIndex });
    player.welcome = await player.next('welcome', m => m.seatIndex === seatIndex);
  }
  room.engine.seats[0].stack = 40;
  a.send('start_hand');
  await a.next('state', view => view.handId === 1 && view.actingSeat === 0);
  const stranger = await client(info, { clientUid: 'stranger', chooseSeat: true, pokerSpectator: true, lastSeatIndex: 0 });
  action(a, 1, 'raise', 40);
  await a.next('state', view => view.currentBet === 40 && view.seats[0].allIn);
  a.send('stand_up');
  const stood = await a.next('welcome', view => view.seatIndex === null);
  const allInRail = await a.next('state', view => view.currentBet === 40);
  assert.equal(allInRail.seats[0].folded, false);
  assert.ok(allInRail.seats.every(seat => seat.holeCards === null));
  assert.equal(allInRail.legalActions, null);
  approach('realA', 2);
  assert.equal(room.walk.nearPeekSeat(room.walkProfiles.get('realA').ws), null);
  assert.equal((await peek(a, 1, 2)).cards, null);
  action(c, 1, 'call');
  await b.next('state', view => view.actingSeat === 2);
  action(b, 1, 'fold');
  const settled = await a.next('state', view => view.phase === 'hand_over');
  const out = settled.sng.rows.find(row => row.isSelf);
  assert.equal(out.out, true);
  assert.equal(out.rank, 3);
  assert.equal(settled.seats[2].holeCards, null);
  const publicSettled = await stranger.next('state', view => view.phase === 'hand_over');
  assert.equal(publicSettled.seats[2].holeCards, null);

  const serverSocket = room.walkProfiles.get('realA').ws;
  const closed = once(serverSocket, 'close');
  a.socket.terminate();
  await closed;
  const rejected = await client(info, { clientUid: 'realA' }, true);
  assert.equal(rejected.welcome.code, 'PLAYER_ID_IN_USE');
  rejected.socket.terminate();
  const restored = await client(info, { clientUid: 'realA', playerToken: stood.playerToken });
  assert.equal(restored.welcome.reconnected, true);
  assert.equal(restored.welcome.seatIndex, null);
  const nextDeal = view => view.handId === 2 && view.actingSeat === 1;
  const [rail, cView, bView, publicView] = await Promise.all([restored, c, b, stranger].map(player => player.next('state', nextDeal)));
  assert.equal(rail.legalActions, null);
  assert.equal(rail.sng.rows.find(row => row.isSelf).rank, 3);
  assert.ok(rail.seats.every(seat => !seat || seat.holeCards === null));
  assert.equal(cView.seats[2].holeCards, null);
  assert.equal(bView.seats[1].holeCards, null);
  assert.ok(publicView.seats.every(seat => !seat || seat.holeCards === null));
  for (const view of [rail, cView, bView, publicView]) {
    assert.equal(Object.hasOwn(view, 'spectatorHoleCards'), false);
    assert.equal(Object.hasOwn(view, 'deck'), false);
    assert.equal(Object.hasOwn(view, 'deckPos'), false);
    assert.deepEqual(view.board, []);
  }
  const leaked = [];
  for (const player of [b, c]) player.socket.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.type === 'peek_cards') leaked.push(m);
  });
  Object.assign(actor('realA'), { x: 0, z: 8 });
  assert.equal((await peek(restored, 2, 2)).cards, null);
  approach('stranger', 2);
  assert.equal(room.walk.nearPeekSeat(room.walkProfiles.get('stranger').ws), null);
  assert.equal((await peek(stranger, 2, 2)).cards, null);
  approach('realA', 2);
  const nearB = await restored.next('walk_state', frame => frame.nearPeekSeat === 2);
  assert.ok(nearB.players.every(player => !('holeCards' in player) && !('cards' in player)));
  assert.equal((await peek(restored, 2, 1)).cards, null);
  assert.deepEqual((await peek(restored, 2, 2)).cards, bView.seats[2].holeCards);
  Object.assign(actor('realA'), { x: 0, z: 8 });
  room.walk.send();
  await restored.next('walk_state', frame => frame.nearPeekSeat === null);
  assert.equal((await peek(restored, 2, 2)).cards, null);
  action(c, 2, 'call');
  const before = await b.next('state', view => view.handId === 2 && view.actingSeat === 2);
  assert.equal(before.seats[2].streetBet, 20);
  action(b, 2, 'raise', 80);
  const raised = await restored.next('state', view => view.handId === 2 && view.currentBet === 80);
  assert.equal(raised.seats[2].stack, before.seats[2].stack - 60);
  assert.equal(raised.seats[2].streetBet, 80);
  assert.equal(raised.pot, 100);
  assert.ok(raised.seats.every(seat => !seat || seat.holeCards === null));
  for (const player of [b, c]) {
    player.send('ping', { ts: 42 });
    await player.next('pong', m => m.ts === 42);
  }
  assert.deepEqual(leaked, []);
  restored.send('action', { handId: 2, actionType: 'call', actionId: 'rail-cannot-act' });
  assert.equal((await restored.next('error')).code, 'NOT_JOINED');
});

test('Heads-up SNG freezes new hands and the blind clock until a player returns', async (t) => {
  const { room, info } = await openRoom(t, { maxSeats: 3, handOverCooldownMs: 30 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const friend = await client(info, { clientUid: 'friend' });
  host.send('start_hand');
  await friend.next('state', view => view.handId === 1 && view.actingSeat === 0);
  friend.send('stand_up');
  await friend.next('welcome', message => message.seatIndex === null);
  const waiting = await friend.next('state', view => view.sng.waitingForSeats);
  assert.equal(waiting.phase, 'hand_over');
  assert.equal(waiting.paused, false);
  assert.equal(waiting.seats[1].stack, 900);
  const elapsed = room.sng.elapsed(Date.now());
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(room.engine.handId, 1);
  assert.equal(room.sng.elapsed(Date.now()), elapsed);

  host.send('set_paused', { paused: true });
  await friend.next('state', view => view.paused);
  friend.send('take_seat', { seatIndex: 2 });
  await friend.next('welcome', message => message.seatIndex === 2);
  const seated = await friend.next('state', view => view.viewerSeat === 2 && view.paused);
  assert.equal(seated.seats[2].stack, 900);
  assert.equal(seated.seats[2].inHand, false);
  host.send('set_paused', { paused: false });
  const resumed = await friend.next('state', view => view.handId === 2 && view.viewerSeat === 2);
  assert.equal(resumed.sng.waitingForSeats, false);
  assert.equal(resumed.seats[2].holeCards.length, 2);
  assert.equal(resumed.seats[2].stack + resumed.seats[2].totalCommitted, 900);
});

for (const walkEnabled of [false, true]) {
  test(`SNG ${walkEnabled ? '3D' : '2D'} moves to a vacant seat and receives cards the next hand`, async (t) => {
    const { room, info } = await openRoom(t, { maxSeats: 4, walkEnabled, handOverCooldownMs: 80 });
    const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
    const second = await client(info, { clientUid: 'second' });
    let friend = await client(info, { clientUid: 'friend' });
    for (const [seatIndex, player] of [host, second, friend].entries()) {
      if (player.welcome.seatIndex === seatIndex) continue;
      if (walkEnabled) {
        await player.next('walk_state');
        const actor = [...room.walk.actors.values()].find(row => row.clientUid === player.welcome.clientUid);
        Object.assign(actor, room.walk.seats[seatIndex]);
      }
      player.send('take_seat', { seatIndex });
      player.welcome = await player.next('welcome', message => message.seatIndex === seatIndex);
    }
    host.send('start_hand');
    await host.next('state', view => view.actingSeat === 0);
    action(host, 1, 'call');
    await friend.next('state', view => view.actingSeat === 1);
    friend.send('stand_up');
    const stood = await friend.next('welcome', message => message.seatIndex === null);
    const reserved = await friend.next('state', view => view.sng.returnSeat === 2);
    assert.deepEqual(reserved.sng.moveSeats, [3]);
    if (walkEnabled) {
      const actor = [...room.walk.actors.values()].find(row => row.clientUid === 'friend');
      Object.assign(actor, room.walk.seats[3]);
      assert.equal(room.walk.near(actor), 3);
    }
    friend.send('take_seat', { seatIndex: 3 });
    await friend.next('welcome', message => message.seatIndex === 3);
    const seated = await friend.next('state', view => view.viewerSeat === 3);
    assert.equal(seated.seats[3].stack, 900);
    assert.equal(seated.seats[3].inHand, false);
    assert.equal(seated.seats[2].totalCommitted, 100);
    assert.equal(seated.seats[2].folded, true);
    assert.equal(seated.seats[2].holeCards, null);
    assert.equal(seated.seats[3].holeCards, null);
    assert.equal(seated.legalActions, null);

    const closed = once(friend.socket, 'close');
    friend.socket.close();
    await closed;
    const restored = await openRoom(t, { snapshot: room.exportSnapshot() });
    const hostAfter = await client(restored.info, { playerToken: host.welcome.playerToken });
    const secondAfter = await client(restored.info, { playerToken: second.welcome.playerToken });
    friend = await client(restored.info, { playerToken: stood.playerToken });
    assert.equal(friend.welcome.seatIndex, 3);
    assert.equal((await friend.next('state', view => view.viewerSeat === 3)).seats[3].holeCards, null);
    action(secondAfter, 1, 'fold');
    const moved = await friend.next('state', view => view.viewerSeat === 3 && view.handId === 2);
    assert.equal(moved.seats[2], null);
    assert.equal(moved.seats[3].folded, false);
    assert.equal(moved.seats[3].holeCards.length, 2);
    assert.equal(moved.seats[3].stack + moved.seats[3].totalCommitted, 900);
    assert.equal(moved.sng.moveSeat, null);
    const ownRow = moved.sng.rows.find(row => row.isSelf);
    assert.equal(ownRow.seatIndex, 3);
    assert.equal(ownRow.entriesUsed, 1);
    const otherView = await hostAfter.next('state', view => view.handId === 2);
    assert.equal(otherView.seats[3].holeCards, null);
  });
}

test('SNG settles simultaneous eliminations by starting stack and keeps a departed seat out', async (t) => {
  const { room, info } = await openRoom(t, {
    maxSeats: 4, sng: { entries: 1 },
    deckFactory: () => {
      const top = ['Kc', 'Kd', 'Qc', 'Qd', '4c', '5d', 'As', 'Ad', '2h', '7c', '9s', 'Jh', '3c'];
      return [...top, ...deck.filter((card) => !top.includes(card))];
    }
  });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const short = await client(info, { clientUid: 'short' });
  const middle = await client(info, { clientUid: 'middle' });
  const retiree = await client(info, { clientUid: 'retiree' });
  room.engine.seats[0].stack = 1200;
  room.engine.seats[1].stack = 700;
  room.engine.seats[2].stack = 900;
  room.engine.seats[3].stack = 600;
  host.send('start_hand');
  await retiree.next('state', (view) => view.actingSeat === 3);
  retiree.send('sng_decline');
  await retiree.next('welcome', (message) => message.seatIndex === null);
  retiree.send('take_seat', { seatIndex: 3 });
  await retiree.next('error');
  await host.next('state', (view) => view.actingSeat === 0);
  action(host, 1, 'raise', 1200);
  await short.next('state', (view) => view.actingSeat === 1);
  action(short, 1, 'call');
  await middle.next('state', (view) => view.actingSeat === 2);
  action(middle, 1, 'call');
  const result = await host.next('state', (view) => view.sng.phase === 'finished');
  assert.deepEqual(result.sng.rows.map((row) => row.rank), [1, 3, 2, 4]);
  assert.deepEqual(result.seats.map((seat) => seat?.stack ?? null), [2800, null, null, null]);
});

test('SNG handoff preserves a pending reentry without expiry until its player declines', async (t) => {
  const { room, info } = await openRoom(t, { maxSeats: 3, hostRng: () => 0 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const nextHost = await client(info, { clientUid: 'next-host' });
  const friend = await client(info, { clientUid: 'friend' });
  host.send('start_hand');
  await host.next('state', (view) => view.actingSeat === 0);
  action(host, 1, 'fold');
  await nextHost.next('state', (view) => view.actingSeat === 1);
  action(nextHost, 1, 'raise', 1000);
  await friend.next('state', (view) => view.actingSeat === 2);
  action(friend, 1, 'call');
  await friend.next('state', (view) => view.sng.canReenter);
  host.send('leave_room');
  const handoff = await nextHost.next('host_handoff');
  const { room: migrated, info: migratedInfo } = await openRoom(t, { snapshot: handoff.snapshot });
  const newHost = await client(migratedInfo, { playerToken: nextHost.welcome.playerToken });
  const reconnected = await client(migratedInfo, { playerToken: friend.welcome.playerToken });
  const restored = await reconnected.next('state', (view) => view.sng.canReenter);
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(restored.sng.phase, 'running');
  assert.deepEqual(restored.sng.rows.map((row) => row.out), [true, false, false]);
  migrated.sng.state.elapsedMs += 20_000;
  migrated._broadcast();
  assert.equal((await reconnected.next('state')).sng.canReenter, true);
  reconnected.send('sng_decline');
  await reconnected.next('welcome', (message) => message.seatIndex === null);
  const finished = await newHost.next('state', (view) => view.sng.phase === 'finished');
  assert.equal(finished.sng.rows[1].rank, 1);
  assert.equal(room.pendingHandoff.targetUid, 'next-host');
});

test('SNG AI automatically consumes the same entry cap and is restored on registration reset', async (t) => {
  const { room, info } = await openRoom(t, { aiCount: 1, aiDelayMs: 0 });
  room.chooseAiAction = (view) => view.handId === 1
    ? { actionType: 'call' } : { actionType: 'raise', targetStreetBet: 1000 };
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  host.send('start_hand');
  await host.next('state', (view) => view.phase === 'preflop');
  action(host, 1, 'raise', 1000);
  const first = await host.next('state', (view) => view.phase === 'hand_over');
  assert.equal(first.sng.rows[1].entriesUsed, 2);
  assert.equal(first.seats[1].stack, 1000);

  await host.next('state', (view) => view.handId === 2 && view.actingSeat === 0);
  action(host, 2, 'call');
  const champion = await host.next('state', (view) => view.sng.phase === 'finished');
  assert.equal(champion.sng.rows[1].rank, 2);
  assert.equal(champion.seats[1], null);
  host.send('sng_restart');
  const restarted = await host.next('state', (view) => view.sng.phase === 'waiting');
  assert.equal(restarted.sng.rows[1].entriesUsed, 1);
  assert.equal(restarted.seats[1].isAI, true);
});

test('Fast SNG posts the previewed blinds and stops at the chosen fast level', async t => {
  const { info } = await openRoom(t, {
    maxSeats: 2, bigBlind: 20, startingStack: 10000,
    sng: { speed: 'fast', perHand: true, maxLevel: 9 }
  });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const friend = await client(info, { clientUid: 'friend' });
  host.send('start_hand');
  const blinds = [20, 40, 60, 100, 200, 400, 600, 1000, 2000, 2000];
  for (const [i, bb] of blinds.entries()) {
    const view = await host.next('state', v => v.handId === i + 1 && v.phase === 'preflop');
    assert.equal(view.sng.level, Math.min(i + 1, 9));
    assert.equal(view.sng.nextBB, i < 8 ? blinds[i + 1] : null);
    assert.equal(view.seats[view.sbSeat].streetBet, bb / 2);
    assert.equal(view.seats[view.bbSeat].streetBet, bb);
    if (i + 1 < blinds.length) action(view.actingSeat === 0 ? host : friend, i + 1, 'fold');
  }
});

test('Room host switches games and ends paused games with seated AI without leaving the room', async t => {
  const { room, info } = await openRoom(t, { maxSeats: 3, aiCount: 1, aiDelayMs: 10000 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  await host.next('state', view => view.sng?.phase === 'waiting');
  host.send('configure_game', { start: true, config: { mode: 'cash', startingStack: 2000, bigBlind: 30 } });
  const cash = await host.next('state', view => view.handId === 1 && view.phase === 'preflop');
  assert.equal(cash.config.mode, 'cash');
  assert.equal(cash.config.bigBlind, 30);
  host.send('set_paused', { paused: true });
  await host.next('state', view => view.paused);
  host.send('end_game');
  const ended = await host.next('state', view => view.phase === 'waiting' && !view.paused);
  assert.equal(ended.handId, 1);
  assert.equal(ended.seats.filter(seat => seat?.isAI).length, 1);
  host.send('configure_game', { start: true, config: { mode: 'sng', startingStack: 1500, bigBlind: 40,
    sng: { entries: 2, minutes: 5 } } });
  const competition = await host.next('state', view => view.handId === 2 && view.sng?.phase === 'running');
  assert.equal(competition.config.bigBlind, 40);
  assert.equal(competition.config.sng.entries, 2);
  host.send('set_blind_minutes', { minutes: 9 });
  const updated = await host.next('state', view => view.sng?.minutes === 9);
  assert.equal(updated.config.bigBlind, 40);
  assert.ok(updated.sng.remainingMs > 8 * 60_000);
  assert.deepEqual(room.exportSnapshot().sng.minuteChanges, [{ level: 1, minutes: 9 }]);
  assert.equal(room.roomCode, info.roomCode);
  assert.equal(updated.viewerSeat, host.welcome.seatIndex);
});

test('SNG host on the rail can end a table with only AI seated', async t => {
  const { room, info } = await openRoom(t, { maxSeats: 3, aiCount: 2, aiDelayMs: 10000 });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  host.send('start_hand');
  await host.next('state', view => view.handId === 1);
  host.send('stand_up');
  await host.next('welcome', msg => msg.isHost && msg.seatIndex === null);
  host.send('end_game');
  const ended = await host.next('state', view => view.sng?.phase === 'waiting');
  assert.equal(ended.viewerSeat, null);
  assert.equal(ended.isHost, true);
  assert.equal(ended.seats.filter(Boolean).length, 2);
  assert.ok(ended.seats.filter(Boolean).every(seat => seat.isAI && seat.stack === 1000 && seat.totalCommitted === 0));
  assert.equal(ended.sng.rows.length, 2);
  assert.ok(ended.sng.rows.every(row => row.entriesUsed === 1 && row.rank === null));
  assert.equal(room.engine.handId, 1);
  host.send('take_seat', { seatIndex: 0 });
  await host.next('welcome', msg => msg.seatIndex === 0 && msg.isHost);
});

test('A paused cash runout keeps the original payout through repeated seat changes', async (t) => {
  const top = ['2c', '3d', '4c', '5d', 'As', 'Ks', 'Qs', 'Js', 'Ts'];
  const { room, info } = await openRoom(t, {
    mode: 'cash', maxSeats: 4, autoStart: false, walkEnabled: true,
    allInRunoutDelayMs: 200, handOverCooldownMs: 200,
    deckFactory: () => [...top, ...deck.filter(card => !top.includes(card))]
  });
  const host = await client(info, { hostKey: info.hostKey, clientUid: 'host' });
  const friend = await client(info, { clientUid: 'friend' });
  async function takeSeat(player, seatIndex) {
    await player.next('walk_state', msg => msg.players.some(actor => actor.clientUid === player.welcome.clientUid));
    const actor = [...room.walk.actors.values()].find(actor => actor.clientUid === player.welcome.clientUid);
    Object.assign(actor, room.walk.seats[seatIndex]);
    player.send('take_seat', { seatIndex });
    player.welcome = await player.next('welcome', msg => msg.seatIndex === seatIndex);
  }
  await takeSeat(host, 0);
  await takeSeat(friend, 1);
  host.send('start_hand');
  await host.next('state', view => view.actingSeat === 0);
  action(host, 1, 'raise', 1000);
  await friend.next('state', view => view.actingSeat === 1);
  action(friend, 1, 'call');
  await host.next('state', view => view.allInRunout);
  host.send('set_paused', { paused: true });
  await host.next('state', view => view.paused);
  for (const seatIndex of [2, 3]) {
    host.send('stand_up');
    await host.next('welcome', msg => msg.seatIndex === null);
    const available = await host.next('state', view => view.viewerSeat === null);
    assert.ok(available.joinSeats.includes(seatIndex));
    assert.equal(available.returnSeat, 0);
    await takeSeat(host, seatIndex);
    const seated = await host.next('state', view => view.paused && view.viewerSeat === seatIndex);
    assert.equal(seated.seats[seatIndex].inHand, false);
    assert.equal(seated.seats[seatIndex].holeCards, null);
    assert.equal(seated.seats[0].totalCommitted, 1000);
    assert.equal(seated.seats[0].folded, false);
  }
  assert.equal(room.engine.seats[2], null);
  host.send('set_paused', { paused: false });
  const settled = await host.next('state', view => view.phase === 'hand_over');
  assert.deepEqual(settled.settlement.payouts, { 0: 1000, 1: 1000 });
  assert.equal(settled.seats[3].stack, 1000);
  assert.equal(settled.seats[3].totalBuyIn, 1000);
  assert.equal(settled.seats[3].rebuyCount, 0);
  assert.equal(settled.seats[0], null);
  const next = await host.next('state', view => view.handId === 2);
  assert.equal(next.seats[3].stack + next.seats[3].totalCommitted, 1000);
  assert.equal(next.seats[3].holeCards.length, 2);
  assert.equal(next.seats[1].holeCards, null);
});
