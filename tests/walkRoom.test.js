'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { CLIENT_MSG, SERVER_MSG, ACTION_TYPES, ERROR_CODES, PHASES } = require('../src/shared/protocol');

async function openRoom(t, options = {}) {
  const room = new RoomServer({
    host: '127.0.0.1', port: 0, allowCoach: false, maxSeats: 3, startingStack: 200,
    bigBlind: 20, handOverCooldownMs: 0, turnTimeLimitMs: 0, ...options
  });
  const info = await room.start();
  t.after(() => room.stop());

  async function join(clientUid, identity = {}) {
    const ws = new WebSocket(info.localUrl);
    const queue = [];
    const receive = (data) => queue.push(JSON.parse(data.toString('utf8')));
    ws.on('message', receive);
    await once(ws, 'open');
    const send = (type, fields = {}) => ws.send(JSON.stringify({ type, ...fields }));
    const next = async (type, predicate = () => true) => {
      const timeout = AbortSignal.timeout(3000);
      for (;;) {
        const index = queue.findIndex((message) => message.type === type && predicate(message));
        if (index >= 0) return queue.splice(0, index + 1).at(-1);
        await once(ws, 'message', { signal: timeout });
      }
    };
    const state = (predicate = () => true) => next(SERVER_MSG.STATE, ({ view }) => predicate(view)).then(({ view }) => view);
    const sendSit = (seatIndex) => {
      const actor = [...room.walk.actors.values()].find((p) => p.clientUid === clientUid);
      assert.ok(actor);
      Object.assign(actor, room.walk.seats[seatIndex]);
      send(CLIENT_MSG.TAKE_SEAT, { seatIndex });
    };
    send(CLIENT_MSG.JOIN, { roomCode: info.roomCode, walk: true, clientUid, ...identity });
    const welcome = await next(SERVER_MSG.WELCOME);
    return { ws, send, sendSit, state, next, welcome };
  }
  return { room, info, join };
}

test('traditional room seats the host directly and the friend can choose a chair', async (t) => {
  const { room, info, join } = await openRoom(t, { walkEnabled: false });
  const host = await join('FLAT-HOST', { hostKey: info.hostKey });
  const guest = await join('FLAT-GUEST');
  assert.equal(host.welcome.seatIndex, 0);
  assert.equal(guest.welcome.seatIndex, null);
  assert.equal(host.welcome.walk, false);
  assert.equal(guest.welcome.walk, false);
  assert.equal(room.walk.actors.size, 0);
  guest.send(CLIENT_MSG.TAKE_SEAT, { seatIndex: 1 });
  const seat = await guest.next(SERVER_MSG.WELCOME);
  assert.equal(seat.seatIndex, 1);
  assert.equal(seat.walk, false);
  host.send(CLIENT_MSG.START_HAND);
  const first = await host.state((view) => view.phase === PHASES.PREFLOP);
  const second = await guest.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(first.seats[0].holeCards.length, 2);
  assert.equal(first.seats[1].holeCards, null);
  assert.equal(second.seats[0].holeCards, null);
  assert.equal(second.seats[1].holeCards.length, 2);
  const restored = await openRoom(t, { snapshot: room.exportSnapshot() });
  const rejoined = await restored.join('FLAT-GUEST', { playerToken: seat.playerToken });
  assert.equal(rejoined.welcome.seatIndex, 1);
  assert.equal(rejoined.welcome.walk, false);
});

test('walk room starts from the seats, preserves the ledger, and separates departed players from new observers', async (t) => {
  const { room, info, join } = await openRoom(t, { walkEnabled: true, handOverCooldownMs: 500 });
  const host = await join('WALK-HOST', { hostKey: info.hostKey, walk: false });
  assert.equal(host.welcome.walk, true);
  assert.equal(host.welcome.seatIndex, null);
  assert.equal(host.welcome.isHost, true);
  await host.next(SERVER_MSG.WALK_STATE);
  host.send(CLIENT_MSG.TAKE_SEAT, { seatIndex: 0 });
  await host.next(SERVER_MSG.ERROR, (message) => message.code === ERROR_CODES.INVALID_SEAT);
  host.sendSit(0);
  assert.equal((await host.next(SERVER_MSG.WELCOME)).seatIndex, 0);

  const guest = await join('WALK-GUEST', { walk: false });
  await guest.next(SERVER_MSG.WALK_STATE);
  guest.sendSit(1);
  const seatedGuest = await guest.next(SERVER_MSG.WELCOME);
  assert.equal(seatedGuest.seatIndex, 1);
  const bothSeated = await host.state((view) => Boolean(view.seats[1]));
  assert.equal(bothSeated.handId, 0);
  assert.equal(bothSeated.phase, PHASES.WAITING);
  host.send(CLIENT_MSG.START_HAND);
  const playingHost = await host.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(playingHost.actingSeat, 0);
  assert.equal(playingHost.seats[0].holeCards.length, 2);
  assert.equal(playingHost.seats[1].holeCards, null);
  host.send(CLIENT_MSG.ACTION, {
    handId: playingHost.handId, actionType: ACTION_TYPES.RAISE, targetStreetBet: 100
  });
  await host.state((view) => view.actingSeat === 1 && view.seats[0].totalCommitted === 100);

  const late = await join('WALK-LATE');
  const observer = await late.state();
  assert.ok(observer.seats.every((seat) => !seat || seat.holeCards === null));
  await late.next(SERVER_MSG.WALK_STATE);
  late.sendSit(2);
  assert.equal((await late.next(SERVER_MSG.WELCOME)).seatIndex, 2);
  const queued = await late.state();
  assert.equal(queued.phase, PHASES.PREFLOP);
  assert.equal(queued.seats[2].inHand, false);
  assert.equal(queued.actingSeat, 1);
  const fullTableObserver = await join('WALK-FULL');
  assert.equal(fullTableObserver.welcome.seatIndex, null);
  const fullTableView = await fullTableObserver.state();
  assert.equal(fullTableView.seats.filter(Boolean).length, 3);
  assert.ok(fullTableView.seats.every((seat) => seat.holeCards === null));

  guest.send(CLIENT_MSG.ACTION, { handId: playingHost.handId, actionType: ACTION_TYPES.CALL });
  const flop = await host.state((view) => view.board.length === 3);
  assert.equal(flop.seats[0].totalCommitted, 100);
  host.send(CLIENT_MSG.STAND_UP);
  const standing = await host.next(SERVER_MSG.WELCOME);
  assert.equal(standing.playerToken, host.welcome.playerToken);
  assert.equal(standing.seatIndex, null);
  assert.equal(standing.isHost, true);
  const finished = await host.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(finished.viewerSeat, null);
  assert.equal(finished.isHost, true);
  assert.equal(finished.legalActions, null);
  assert.deepEqual(finished.board, flop.board);
  assert.deepEqual(finished.settlement.payouts, { 1: 200 });
  assert.equal(finished.seats[0], null);
  assert.equal(Object.hasOwn(finished, 'spectatorHoleCards'), false);
  const guestFinished = await guest.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(guestFinished.seats[1].stack, 300);
  assert.equal(guestFinished.seats[1].holeCards.length, 2);
  assert.equal(finished.seats[1].holeCards, null);
  const observerFinished = await fullTableObserver.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(observerFinished.seats[1].holeCards, null);

  host.send(CLIENT_MSG.SET_PAUSED, { paused: true });
  assert.equal((await host.state((view) => view.paused)).isHost, true);
  host.send(CLIENT_MSG.SET_PAUSED, { paused: false });
  await host.state((view) => !view.paused);
  await host.next(SERVER_MSG.WALK_STATE);
  host.sendSit(0);
  assert.equal((await host.next(SERVER_MSG.WELCOME)).seatIndex, 0);
  const reseated = await host.state();
  assert.equal(reseated.seats[0].stack, 100);
  assert.equal(reseated.seats[0].totalBuyIn, 200);
  assert.equal(room.hostSeatReserved, false);
  await host.state((view) => view.handId === 2 && view.seats[2].inHand);
  const reconnect = await join('WALK-GUEST', { playerToken: seatedGuest.playerToken, walk: false });
  assert.equal(reconnect.welcome.reconnected, true);
  assert.equal(reconnect.welcome.seatIndex, 1);
  assert.equal((await reconnect.state()).seats[1].holeCards.length, 2);
});

test('adding AI or reconnecting after seating waits for the host to start', async (t) => {
  const { info, join } = await openRoom(t, { walkEnabled: true, autoStart: false });
  const host = await join('WALK-HOST', { hostKey: info.hostKey, walk: false });
  await host.next(SERVER_MSG.WALK_STATE);
  host.sendSit(0);
  await host.next(SERVER_MSG.WELCOME);
  host.send(CLIENT_MSG.ADD_AI, { seatIndex: 1 });
  const ready = await host.state((view) => Boolean(view.seats[1]?.isAI));
  assert.equal(ready.handId, 0);
  assert.equal(ready.phase, PHASES.WAITING);
  assert.equal(ready.seats[0].holeCards, null);

  const rejoined = await join('WALK-HOST', { playerToken: host.welcome.playerToken });
  assert.equal(rejoined.welcome.reconnected, true);
  assert.equal(rejoined.welcome.seatIndex, 0);
  const waiting = await rejoined.state();
  assert.equal(waiting.handId, 0);
  assert.equal(waiting.phase, PHASES.WAITING);
  rejoined.send(CLIENT_MSG.START_HAND);
  const playing = await rejoined.state((view) => view.handId === 1 && view.phase === PHASES.PREFLOP);
  assert.equal(playing.seats[0].holeCards.length, 2);
  assert.equal(playing.seats[1].holeCards, null);
});

test('a standing host can manually deal once a human and an AI are seated', async (t) => {
  const { info, join } = await openRoom(t, { walkEnabled: true, autoStart: false });
  const host = await join('STANDING-HOST', { hostKey: info.hostKey });
  assert.equal(host.welcome.seatIndex, null);
  host.send(CLIENT_MSG.ADD_AI, { seatIndex: 1 });
  await host.state((view) => Boolean(view.seats[1]?.isAI));

  const friend = await join('SEATED-FRIEND');
  friend.sendSit(0);
  await friend.next(SERVER_MSG.WELCOME);
  const waiting = await host.state((view) => Boolean(view.seats[0]));
  assert.equal(waiting.handId, 0);
  assert.equal(waiting.viewerSeat, null);
  assert.equal(waiting.isHost, true);
  host.send(CLIENT_MSG.START_HAND);

  const playing = await friend.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(playing.handId, 1);
  assert.equal(playing.seats[0].holeCards.length, 2);
  assert.equal(playing.seats[1].holeCards, null);
  const spectatorView = await host.state((view) => view.phase === PHASES.PREFLOP);
  assert.ok(spectatorView.seats.every((seat) => !seat || seat.holeCards === null));
});

test('standing humans keep the room alive and receive host migration', async (t) => {
  const { room, info, join } = await openRoom(t);
  const host = await join('WALK-HOST', { hostKey: info.hostKey });
  const friend = await join('WALK-FRIEND');
  assert.equal(room.engine.handId, 0);
  assert.equal(room.hasOtherOnlineHumans(), true);
  host.send(CLIENT_MSG.LEAVE_ROOM);
  const offer = await friend.next(SERVER_MSG.HOST_HANDOFF);
  assert.equal(offer.newHostSeat, null);
  assert.equal(offer.snapshot.walkProfiles.find(({ clientUid }) => clientUid === 'WALK-FRIEND').isHost, true);
  assert.equal((await friend.state((view) => view.isHost)).onlineHumanCount, 1);
  assert.equal(room.roomClosing, false);

  const restored = await openRoom(t, { snapshot: offer.snapshot });
  const rejoined = await restored.join('WALK-FRIEND', { playerToken: friend.welcome.playerToken });
  assert.equal(rejoined.welcome.isHost, true);
  assert.equal(rejoined.welcome.seatIndex, null);
  assert.equal(rejoined.welcome.reconnected, true);
});

test('a folded walker can return to the original chair during the same hand', async (t) => {
  const { info, join } = await openRoom(t, { walkEnabled: true });
  const host = await join('HOST', { hostKey: info.hostKey });
  const guest = await join('GUEST');
  const third = await join('THIRD');
  for (const [index, player] of [host, guest, third].entries()) {
    await player.next(SERVER_MSG.WALK_STATE);
    player.sendSit(index);
    await player.next(SERVER_MSG.WELCOME, message => message.seatIndex === index);
  }
  host.send(CLIENT_MSG.START_HAND);
  await host.state(view => view.actingSeat === 0);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionType: ACTION_TYPES.CALL });
  await host.state(view => view.actingSeat === 1 && view.seats[0].totalCommitted === 20);
  host.send(CLIENT_MSG.STAND_UP);
  await host.next(SERVER_MSG.WELCOME, message => message.seatIndex === null);
  await host.next(SERVER_MSG.WALK_STATE, message => message.nearSeat === 0);
  const visitor = await join('VISITOR');
  await visitor.next(SERVER_MSG.WALK_STATE);
  visitor.sendSit(0);
  await visitor.next(SERVER_MSG.ERROR, message => message.code === ERROR_CODES.SEAT_TAKEN);
  host.sendSit(0);
  await host.next(SERVER_MSG.WELCOME, message => message.seatIndex === 0 && message.isHost);
  const returned = await host.state(view => view.viewerSeat === 0);
  assert.equal(returned.handId, 1);
  assert.equal(returned.seats[0].leftTable, false);
  assert.equal(returned.seats[0].folded, true);
  assert.equal(returned.seats[0].totalCommitted, 20);
  assert.equal(returned.legalActions, null);
  assert.equal(returned.actingSeat, 1);
  guest.send(CLIENT_MSG.ACTION, { handId: 1, actionType: ACTION_TYPES.FOLD });
  const next = await host.state(view => view.handId === 2);
  assert.equal(next.seats[0].inHand, true);
  assert.equal(next.seats[0].folded, false);
  assert.equal(next.seats[0].holeCards.length, 2);
});

test('standing during an all-in runout does not forfeit a showdown payout', async (t) => {
  const { room, info, join } = await openRoom(t, {
    allInRunoutDelayMs: 150,
    deckFactory: () => stackedDeck(['2c', '3d', '4c', '5d', 'As', 'Ks', 'Qs', 'Js', 'Ts'])
  });
  const host = await join('WALK-HOST', { hostKey: info.hostKey });
  await host.next(SERVER_MSG.WALK_STATE);
  host.sendSit(0);
  await host.next(SERVER_MSG.WELCOME);
  const guest = await join('WALK-GUEST');
  await guest.next(SERVER_MSG.WALK_STATE);
  guest.sendSit(1);
  await guest.next(SERVER_MSG.WELCOME);
  host.send(CLIENT_MSG.START_HAND);
  const preflop = await host.state((view) => view.phase === PHASES.PREFLOP);
  host.send(CLIENT_MSG.ACTION, { handId: preflop.handId, actionType: ACTION_TYPES.RAISE, targetStreetBet: 200 });
  await guest.state((view) => view.actingSeat === 1 && view.currentBet === 200);
  guest.send(CLIENT_MSG.ACTION, { handId: preflop.handId, actionType: ACTION_TYPES.CALL });
  await host.state((view) => view.allInRunout);
  host.send(CLIENT_MSG.STAND_UP);
  assert.equal((await host.next(SERVER_MSG.WELCOME)).seatIndex, null);
  const runout = await host.state((view) => view.allInRunout);
  assert.equal(runout.seats[0].leftTable, true);
  assert.equal(runout.seats[0].folded, false);
  assert.equal(runout.viewerSeat, null);
  const result = await host.state((view) => view.phase === PHASES.HAND_OVER);
  assert.deepEqual(result.settlement.payouts, { 0: 200, 1: 200 });
  assert.equal(result.seats[1].stack, 200);
  assert.equal(room.departedPlayers.get('WALK-HOST').stack, 200);
});

test('two standing clients see the same hit and a seat accepts only a nearby walker', async t => {
  const { room, info, join } = await openRoom(t);
  const host = await join('WALK-A', { hostKey: info.hostKey });
  const friend = await join('WALK-B');
  const both = m => m.players.length === 2;
  await host.next(SERVER_MSG.WALK_STATE, both);
  await friend.next(SERVER_MSG.WALK_STATE, both);
  host.send(CLIENT_MSG.WALK_INPUT, { dx: 0, dz: 0, attack: true });
  const hit = m => m.players.some(p => p.clientUid === 'WALK-B' && p.hit > 0);
  const a = await host.next(SERVER_MSG.WALK_STATE, hit);
  const b = await friend.next(SERVER_MSG.WALK_STATE, hit);
  assert.deepEqual(a.players, b.players);
  assert.deepEqual(a.swings, [{ clientUid: 'WALK-A', bat: false, hit: true }]);
  assert.deepEqual(b.swings, a.swings);
  const victim = a.players.find(player => player.clientUid === 'WALK-B');
  assert.equal(victim.hitId, 1);
  assert.equal(victim.hitDuration, 250);
  assert.ok(Math.abs(victim.hitYaw - Math.PI / 2) < 1e-6);
  assert.equal(a.players.find(p => p.clientUid === 'WALK-B').hp, 80);
  assert.equal(a.players.find(p => p.clientUid === 'WALK-B').airborne, true);
  assert.equal(a.players.find(p => p.clientUid === 'WALK-A').hand, 'left');
  host.send(CLIENT_MSG.WALK_INPUT, { dx: 0, dz: -1 });
  await host.next(SERVER_MSG.WALK_STATE, m => m.nearSeat === 0);
  host.send(CLIENT_MSG.TAKE_SEAT, { seatIndex: 0 });
  assert.equal((await host.next(SERVER_MSG.WELCOME)).seatIndex, 0);
  await friend.next(SERVER_MSG.WALK_STATE, m => m.players.length === 1);
  assert.equal(room.engine.seats[0].stack, 200);
});

test('two connections share finite rack stock, re-pickable drops, and returns on leaving', async t => {
  const { room, info, join } = await openRoom(t);
  const host = await join('WALK-A', { hostKey: info.hostKey });
  const friend = await join('WALK-B');
  const both = m => m.players.length === 2;
  const initial = await host.next(SERVER_MSG.WALK_STATE, both);
  assert.deepEqual(initial.bats.map(({ x, y, z, rack }) => [x, y, z, rack]), [
    [-9.25, 0, 4, true], [-8.75, 0, 4, true], [8.75, 0, 4, true], [9.25, 0, 4, true]
  ]);
  const pickUp = client => client.send(CLIENT_MSG.WALK_INPUT, { dx: 0, dz: 0, pickup: true });
  const actor = id => [...room.walk.actors.values()].find(p => p.clientUid === id);
  Object.assign(actor('WALK-A'), { x: -9, z: 5 });
  pickUp(host);
  const taken = m => m.bats.length === 3 && m.players.find(p => p.clientUid === 'WALK-A')?.bat;
  assert.deepEqual((await host.next(SERVER_MSG.WALK_STATE, taken)).bats, (await friend.next(SERVER_MSG.WALK_STATE, taken)).bats);
  pickUp(host);
  const dropped = m => m.bats.some(bat => bat.id === 0 && !bat.rack);
  const drop = await friend.next(SERVER_MSG.WALK_STATE, dropped);
  assert.deepEqual(drop.bats.find(bat => bat.id === 0), { id: 0, x: -9, y: 0, z: 5, rack: false });

  Object.assign(actor('WALK-B'), { x: -9, z: 5 });
  pickUp(friend);
  await host.next(SERVER_MSG.WALK_STATE, m => m.players.find(p => p.clientUid === 'WALK-B')?.bat && m.bats.length === 3);
  friend.send(CLIENT_MSG.LEAVE_ROOM);
  const returned = await host.next(SERVER_MSG.WALK_STATE, m => m.players.length === 1 && m.bats.length === 4);
  assert.deepEqual(returned.bats, initial.bats);
});

test('both connections see the same third-person turn, forward movement, and backpedal', async t => {
  const { info, join } = await openRoom(t);
  const host = await join('WALK-A', { hostKey: info.hostKey });
  const friend = await join('WALK-B');
  const actor = frame => frame.players.find(p => p.clientUid === 'WALK-A');
  const initial = actor(await host.next(SERVER_MSG.WALK_STATE, m => m.players.length === 2));
  assert.equal(initial.yaw, Math.PI);
  const yaw = 3 * Math.PI / 2;
  const input = (dx, dz) => host.send(CLIENT_MSG.WALK_INPUT, { dx, dz, yaw });
  const compare = async predicate => {
    const matches = frame => Boolean(actor(frame) && predicate(actor(frame)));
    const a = await host.next(SERVER_MSG.WALK_STATE, matches);
    const b = await friend.next(SERVER_MSG.WALK_STATE, matches);
    assert.deepEqual(a.players, b.players);
    assert.equal(actor(a).z, initial.z);
    assert.equal(actor(a).yaw, yaw);
    return actor(a);
  };
  input(0, 0);
  assert.equal((await compare(p => p.yaw === yaw)).x, initial.x);
  input(-1, 0);
  const forward = await compare(p => p.x < initial.x);
  input(1, 0);
  await compare(p => p.x > forward.x);
});
test('Only a nearby standing viewer receives explicitly requested cards for the current hand', async t => {
  const { room, info, join } = await openRoom(t, { walkEnabled: true, handOverCooldownMs: 450 });
  const host = await join('PEEK-HOST', { hostKey: info.hostKey });
  host.sendSit(0);
  await host.next(SERVER_MSG.WELCOME, ({ seatIndex }) => seatIndex === 0);
  const guest = await join('PEEK-GUEST');
  guest.sendSit(1);
  await guest.next(SERVER_MSG.WELCOME, ({ seatIndex }) => seatIndex === 1);
  const third = await join('PEEK-THIRD');
  third.sendSit(2);
  await third.next(SERVER_MSG.WELCOME, ({ seatIndex }) => seatIndex === 2);
  const viewer = await join('PEEK-VIEWER');
  const observer = await join('PEEK-OBSERVER');
  const leaked = [];
  for (const peer of [host, guest, third, observer]) {
    peer.ws.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === SERVER_MSG.PEEK_CARDS) leaked.push(msg);
    });
  }

  host.send(CLIENT_MSG.START_HAND);
  const myHand = await host.state(view => view.handId === 1 && view.phase === PHASES.PREFLOP);
  const standingView = await viewer.state(view => view.handId === 1 && view.phase === PHASES.PREFLOP);
  assert.equal(standingView.seats[0].holeCards, null);

  const request = async handId => {
    viewer.send(CLIENT_MSG.PEEK_CARDS, { handId, seatIndex: 0 });
    return viewer.next(SERVER_MSG.PEEK_CARDS);
  };
  const actor = [...room.walk.actors.values()].find(item => item.clientUid === 'PEEK-VIEWER');
  const chair = room.walk.seats[0];
  Object.assign(actor, { x: chair.x, z: chair.z + 3 });
  assert.deepEqual(await request(1), { type: SERVER_MSG.PEEK_CARDS, handId: 1, seatIndex: null, cards: null });
  Object.assign(actor, { x: chair.x, z: chair.z + 1.75 });
  room.walk.send();
  const frame = await viewer.next(SERVER_MSG.WALK_STATE, msg => msg.nearPeekSeat === 0);
  assert.equal(frame.players.every(player => !('holeCards' in player) && !('cards' in player)), true);
  const cards = await request(1);
  assert.deepEqual(cards, { type: SERVER_MSG.PEEK_CARDS, handId: 1, seatIndex: 0, cards: myHand.seats[0].holeCards });

  host.send(CLIENT_MSG.ACTION, { handId: 1, actionType: ACTION_TYPES.FOLD });
  const afterFold = await viewer.state(view => view.actingSeat === 1 && view.seats[0].folded);
  assert.equal(afterFold.seats[0].holeCards, null);
  assert.deepEqual(await request(1), cards);
  guest.send(CLIENT_MSG.ACTION, { handId: 1, actionType: ACTION_TYPES.FOLD });
  await viewer.state(view => view.phase === PHASES.HAND_OVER);
  assert.deepEqual(await request(1), cards);
  await viewer.state(view => view.handId === 2);
  assert.deepEqual(await request(1), { type: SERVER_MSG.PEEK_CARDS, handId: 2, seatIndex: null, cards: null });
  for (const peer of [host, guest, third, observer]) {
    peer.send(CLIENT_MSG.PING, { ts: 42 });
    await peer.next(SERVER_MSG.PONG, ({ ts }) => ts === 42);
  }
  assert.deepEqual(leaked, []);
});

test('Only the 3D room host may change shared movement rules, saved across games and handoffs', async t => {
  const { room, info, join } = await openRoom(t, { walkEnabled: true });
  const host = await join('RULE-HOST', { hostKey: info.hostKey });
  const guest = await join('RULE-GUEST');
  const defaults = require('../src/shared/protocol').WALK_RULE_DEFAULTS;
  const rules = { punchCost: 12, batCost: 21, jumpCost: 5, pickupDelayMs: 2300, maxStamina:75, sprintCostPerSec:32 };
  assert.deepEqual((await guest.state()).walkRules, defaults);
  guest.send(CLIENT_MSG.SET_WALK_RULES, { rules });
  await guest.next(SERVER_MSG.ERROR, msg => msg.code === ERROR_CODES.NOT_HOST);
  for (const invalid of [{ punchCost: 101 }, { jumpCost: -1 }, { pickupDelayMs: 1501 }, { batCost: 0.5 }, { maxStamina: 49 }, { maxStamina: 301 }, { sprintCostPerSec: -1 }, { sprintCostPerSec: 61 }]) {
    host.send(CLIENT_MSG.SET_WALK_RULES, { rules: { ...rules, ...invalid } });
    await host.next(SERVER_MSG.ERROR, msg => msg.code === ERROR_CODES.BAD_MESSAGE);
  }
  host.send(CLIENT_MSG.SET_WALK_RULES, { rules });
  for (const peer of [host, guest]) {
    assert.deepEqual((await peer.state(view => view.walkRules?.punchCost === 12)).walkRules, rules);
  }
  const publicWalk = await guest.next(SERVER_MSG.WALK_STATE, m => m.maxStamina === 75);
  assert.equal(publicWalk.players.find(p=>p.clientUid==='RULE-GUEST').stamina,75);
  const {maxStamina,sprintCostPerSec,...oldClient} = rules;
  host.send(CLIENT_MSG.SET_WALK_RULES, { rules: {...oldClient,punchCost:13} });
  assert.deepEqual((await guest.state(view=>view.walkRules?.punchCost===13)).walkRules,{...rules,punchCost:13});
  host.send(CLIENT_MSG.SET_WALK_RULES, { rules });
  host.send(CLIENT_MSG.CONFIGURE_GAME, { config: { mode: 'sng', bigBlind: 20, startingStack: 200 } });
  assert.deepEqual((await guest.state(view => !!view.sng)).walkRules, rules);
  const restored = await openRoom(t, { snapshot: room.exportSnapshot() });
  assert.deepEqual(restored.room.walkRules, rules);
});
