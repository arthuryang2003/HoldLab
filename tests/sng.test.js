'use strict';

const { once } = require('node:events');
const assert = require('node:assert/strict');
const test = require('node:test');
const { WebSocket } = require('ws');
const { RoomServer } = require('../src/server/roomServer');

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
  const info = await room.start();
  t.after(() => room.stop());
  return { room, info };
}

async function client(info, join) {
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
  const welcome = await next('welcome');
  return { socket, send, next, welcome };
}

function action(player, handId, actionType, targetStreetBet) {
  player.send('action', { handId, actionType, targetStreetBet, actionId: `${handId}-${player.welcome.seatIndex}-${actionType}` });
}

test('SNG locks late seating, deals private cards, and applies a blind increase to the next hand', async (t) => {
  const { room, info } = await openRoom(t, {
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
  late.send('take_seat', { seatIndex: 2 });
  await late.next('error');

  room.sng.state.elapsedMs = 60_000;
  room._broadcast();
  const advanced = await host.next('state', (view) => view.sng.level === 2);
  assert.equal(advanced.config.bigBlind, 100);
  assert.equal(advanced.seats[1].streetBet, 100);
  action(host, 1, 'fold');
  await host.next('state', (view) => view.phase === 'hand_over');
  host.send('start_hand');
  const second = await host.next('state', (view) => view.handId === 2);
  assert.equal(second.config.bigBlind, 150);
  assert.equal(second.seats[0].streetBet, 150);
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
  const pending = await friend.next('state', (view) => view.sng.pendingMs !== null);
  assert.ok(pending.sng.pendingMs > 19_000 && pending.sng.pendingMs <= 20_000);
  host.send('set_paused', { paused: true });
  const paused = await friend.next('state', (view) => view.paused);
  friend.socket.close();
  await once(friend.socket, 'close');
  friend = await client(info, { playerToken: friend.welcome.playerToken });
  const restored = await friend.next('state', (view) => view.paused);
  assert.equal(restored.sng.pendingMs, paused.sng.pendingMs);
  host.send('set_paused', { paused: false });
  await friend.next('state', (view) => !view.paused);
  friend.send('rebuy', { amount: 999999 });
  const reentered = await friend.next('state', (view) => view.sng.rows[1].entriesUsed === 2);
  assert.equal(reentered.seats[1].stack, 1000);
  assert.equal(reentered.sng.pendingMs, null);
  host.send('start_hand');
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
  retiree.send('stand_up');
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

test('SNG handoff preserves a pending reentry and expiry moves its player to the gallery', async (t) => {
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
  const pending = await friend.next('state', (view) => view.sng.pendingMs !== null);
  host.send('leave_room');
  const handoff = await nextHost.next('host_handoff');
  const { room: migrated, info: migratedInfo } = await openRoom(t, { snapshot: handoff.snapshot });
  const newHost = await client(migratedInfo, { playerToken: nextHost.welcome.playerToken });
  const reconnected = await client(migratedInfo, { playerToken: friend.welcome.playerToken });
  const restored = await reconnected.next('state', (view) => view.sng.pendingMs !== null);
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(restored.sng.phase, 'running');
  assert.deepEqual(restored.sng.rows.map((row) => row.out), [true, false, false]);
  assert.ok(Math.abs(pending.sng.pendingMs - restored.sng.pendingMs) < 1000);
  migrated.sng.state.elapsedMs += 20_000;
  migrated._broadcast();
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

  host.send('start_hand');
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
