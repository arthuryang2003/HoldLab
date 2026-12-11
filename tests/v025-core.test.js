'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { stackedDeck } = require('../src/engine/deck');
const { CLIENT_MSG, SERVER_MSG, ACTION_TYPES, PHASES } = require('../src/shared/protocol');

async function startRoom(t, options = {}) {
  const room = new RoomServer({
    host: '127.0.0.1', port: 0, disableLanDiscovery: true, allowCoach: false,
    bigBlind: 20, startingStack: 200, aiDelayMs: 0, allInRunoutDelayMs: 0,
    deckFactory: () => stackedDeck(['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c']),
    ...options
  });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await room.stop();
  });
  const info = await room.start();

  async function connect(joinFields) {
    const ws = new WebSocket(info.localUrl);
    sockets.push(ws);
    const messages = [];
    let cursor = 0;
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    const closed = once(ws, 'close');
    await once(ws, 'open');

    async function receive(type, predicate = () => true) {
      const signal = AbortSignal.timeout(3000);
      for (;;) {
        while (cursor < messages.length) {
          const m = messages[cursor++];
          if (m.type === type && predicate(m)) return m;
          assert.notEqual(m.type, SERVER_MSG.ERROR, JSON.stringify(m));
        }
        assert.equal(ws.readyState, WebSocket.OPEN, `Socket closed waiting for ${type}`);
        await once(ws, 'message', { signal });
      }
    }

    const client = {
      ws, messages, closed, receive,
      send(type, fields = {}) { ws.send(JSON.stringify({ type, ...fields })); },
      async state(predicate = () => true) {
        return (await receive(SERVER_MSG.STATE, (m) => predicate(m.view))).view;
      }
    };
    client.send(CLIENT_MSG.JOIN, { roomCode: info.roomCode, ...joinFields });
    client.welcome = await receive(SERVER_MSG.WELCOME);
    client.initial = await client.state();
    return client;
  }

  return { room, info, connect };
}

function connectHost({ info, connect }) {
  return connect({ hostKey: info.hostKey, nickname: 'Host', clientUid: 'HL-HOST01' });
}

function connectFriend({ connect }, name, seatIndex) {
  return connect({ nickname: `Friend ${name}`, clientUid: `HL-FRIEND${name}`, seatIndex });
}

function sendAction(client, handId, actionId, actionType, targetStreetBet) {
  client.send(CLIENT_MSG.ACTION, { handId, actionId, actionType, targetStreetBet });
}

test('the previous host reclaims their seat and ledger by room code and UID after handoff', async (t) => {
  const old = await startRoom(t, {
    maxSeats: 3, startingStack: 100,
    deckFactory: () => stackedDeck(['Kc', 'Kd', 'As', 'Ad', '2h', '7c', '9s', 'Jd', '3c'])
  });
  const clientUid = 'HL-HOST-LEDGER';
  const host = await old.connect({ hostKey: old.info.hostKey, nickname: 'Host', avatar: 'bear', clientUid });
  const friend = await connectFriend(old, 'A', 1);
  host.send(CLIENT_MSG.START_HAND);
  const preflop = await host.state((view) => view.phase === PHASES.PREFLOP);
  sendAction(host, preflop.handId, 'all-in', ACTION_TYPES.RAISE, 100);
  await friend.state((view) => view.actingSeat === 1 && view.currentBet === 100);
  sendAction(friend, preflop.handId, 'call', ACTION_TYPES.CALL);
  const settled = await host.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(settled.seats[0].stack, 0);
  host.send(CLIENT_MSG.REBUY, { amount: 101 });
  const badRebuy = await host.receive(SERVER_MSG.ERROR);
  assert.equal(badRebuy.code, 'BAD_AMOUNT');
  assert.equal(badRebuy.message, '单次重新买入金额必须为 20 到 100 之间的整数');
  host.send(CLIENT_MSG.REBUY, { amount: 60 });
  const before = (await host.state((view) => view.seats[0].rebuyCount === 1)).seats[0];
  assert.deepEqual([before.avatar, before.stack, before.totalBuyIn, before.rebuyCount], ['bear', 60, 160, 1]);
  assert.equal(before.stats.handsPlayed, 1);

  host.send(CLIENT_MSG.LEAVE_ROOM);
  const { snapshot, newHostSeat } = await friend.receive(SERVER_MSG.HOST_HANDOFF);
  assert.equal(newHostSeat, friend.welcome.seatIndex);
  const restored = await startRoom(t, { snapshot });
  friend.send(CLIENT_MSG.HOST_HANDOFF_ACK, { lanUrl: restored.info.localUrl });
  await Promise.all([host.closed, friend.closed]);
  const newHost = await restored.connect({ clientUid: friend.welcome.clientUid });
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(newHost.initial.seats[newHostSeat].isHost, true);

  const returned = await restored.connect({ clientUid });
  assert.equal(returned.welcome.seatIndex, host.welcome.seatIndex);
  assert.equal(returned.welcome.isHost, false);
  assert.equal(returned.welcome.choosingSeat, false);
  const ledgerFields = ['avatar', 'stack', 'totalBuyIn', 'rebuyCount', 'stats', 'netProfit'];
  for (const field of ledgerFields) {
    assert.deepEqual(returned.initial.seats[host.welcome.seatIndex][field], before[field], field);
  }

  returned.send(CLIENT_MSG.LEAVE_ROOM);
  await returned.closed;
  const chooser = await restored.connect({ clientUid, chooseSeat: true });
  assert.equal(chooser.welcome.seatIndex, null);
  assert.equal(chooser.welcome.choosingSeat, true);
  chooser.send(CLIENT_MSG.TAKE_SEAT, { seatIndex: 2 });
  assert.equal((await chooser.receive(SERVER_MSG.WELCOME)).seatIndex, 2);
  const seated = await chooser.state((view) => view.viewerSeat === 2);
  for (const field of ledgerFields) {
    assert.deepEqual(seated.seats[2][field], before[field], field);
  }
});

test('the previous host can rejoin a migrated hand without undoing their departure fold', async (t) => {
  const old = await startRoom(t, { maxSeats: 3, hostRng: () => 0 });
  const host = await connectHost(old);
  const firstFriend = await connectFriend(old, 'A', 1);
  const secondFriend = await connectFriend(old, 'B', 2);
  host.send(CLIENT_MSG.START_HAND);
  const before = await host.state((view) => view.phase === PHASES.PREFLOP && view.actingSeat === 0);

  host.send(CLIENT_MSG.LEAVE_ROOM);
  const { snapshot } = await firstFriend.receive(SERVER_MSG.HOST_HANDOFF);
  const restored = await startRoom(t, { snapshot });
  firstFriend.send(CLIENT_MSG.HOST_HANDOFF_ACK, { lanUrl: restored.info.localUrl });
  await Promise.all([host.closed, firstFriend.closed, secondFriend.closed]);
  const newHost = await restored.connect({ clientUid: firstFriend.welcome.clientUid });
  const returned = await restored.connect({ clientUid: host.welcome.clientUid });
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(returned.welcome.seatIndex, 0);
  assert.equal(returned.initial.handId, before.handId);
  assert.equal(returned.initial.actingSeat, 1);
  assert.equal(returned.initial.seats[0].folded, true);
  assert.equal(returned.initial.seats[0].connected, true);
  assert.equal(returned.initial.legalActions, null);
  assert.equal(returned.initial.seats[0].stats.handsPlayed, 1);

  sendAction(newHost, before.handId, 'end-migrated-hand', ACTION_TYPES.FOLD);
  const ended = await returned.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(ended.seats[0].stack, before.seats[0].stack);
  assert.equal(ended.seats[0].connected, true);
});

test('all-in runout broadcasts both hands and matching equities from preflop through the river', async (t) => {
  const server = await startRoom(t, {
    maxSeats: 2, startingStack: 100, allInRunoutDelayMs: 25, turnTimeLimitSec: 30,
    deckFactory: () => stackedDeck(['2c', '3d', '4c', '5d', 'As', 'Ks', 'Qs', 'Js', 'Ts'])
  });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  host.send(CLIENT_MSG.START_HAND);
  const preflop = await host.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(preflop.seats[1].holeCards, null);
  sendAction(host, preflop.handId, 'all-in', ACTION_TYPES.RAISE, 100);
  const calling = await friend.state((view) => view.actingSeat === 1 && view.currentBet === 100);
  assert.equal(calling.seats[0].holeCards, null);
  sendAction(friend, preflop.handId, 'call-all-in', ACTION_TYPES.CALL);

  for (const boardSize of [0, 3, 4, 5]) {
    const [left, right] = await Promise.all([host.state((view) => view.allInRunout), friend.state((view) => view.allInRunout)]);
    assert.equal(left.board.length, boardSize);
    assert.deepEqual(right.board, left.board);
    assert.deepEqual(right.allInEquities, left.allInEquities);
    for (const view of [left, right]) {
      assert.equal(view.actingSeat, null);
      assert.equal(view.legalActions, null);
      assert.equal(view.turnDeadlineMs, null);
      assert.deepEqual(view.seats.map((seat) => seat.holeCards), [['2c', '3d'], ['4c', '5d']]);
      for (const seat of [0, 1]) {
        const equity = view.allInEquities[seat];
        assert.ok(Number.isFinite(equity.equityPct) && equity.equityPct >= 0 && equity.equityPct <= 100);
        if (boardSize === 5) assert.deepEqual(equity, { winPct: 0, tiePct: 100, equityPct: 50 });
      }
    }
    if (boardSize === 0) {
      host.send(CLIENT_MSG.SET_PAUSED, { paused: true });
      const paused = await Promise.all([host.state((view) => view.paused), friend.state((view) => view.paused)]);
      assert.ok(paused.every((view) => view.allInRunout && view.board.length === 0));
      t.mock.timers.tick(100);
      host.send(CLIENT_MSG.SET_PAUSED, { paused: false });
      const resumed = await Promise.all([host.state(), friend.state()]);
      assert.ok(resumed.every((view) => !view.paused && view.allInRunout && view.board.length === 0));
    }
    t.mock.timers.tick(25);
  }
  const [left, right] = await Promise.all([host.state(), friend.state()]);
  assert.equal(left.phase, PHASES.HAND_OVER);
  assert.equal(right.phase, PHASES.HAND_OVER);
  assert.equal(left.settlement.reason, 'showdown');
  assert.deepEqual(right.settlement, left.settlement);
  assert.deepEqual(left.seats.map((seat) => seat.stack), [100, 100]);
});

test('only the host can pause, resume, and disable a running turn timer', async (t) => {
  const server = await startRoom(t, { maxSeats: 2, turnTimeLimitSec: 30, turnTimeLimitMs: 800 });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 1);
  host.send(CLIENT_MSG.START_HAND);
  const initial = await host.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(initial.actingSeat, 0);
  assert.ok(Number.isFinite(initial.turnDeadlineMs));
  friend.send(CLIENT_MSG.SET_PAUSED, { paused: true });
  assert.equal((await friend.receive(SERVER_MSG.ERROR)).code, 'NOT_HOST');
  friend.send(CLIENT_MSG.SET_TURN_TIME_LIMIT, { turnTimeLimitSec: 0 });
  assert.equal((await friend.receive(SERVER_MSG.ERROR)).code, 'NOT_HOST');

  host.send(CLIENT_MSG.SET_PAUSED, { paused: true });
  const [paused, otherPaused] = await Promise.all([host.state((view) => view.paused), friend.state((view) => view.paused)]);
  assert.equal(paused.turnDeadlineMs, null);
  assert.equal(otherPaused.turnDeadlineMs, null);
  assert.equal(paused.turnTimeLimitSec, 30);
  const snapshot = server.room.exportSnapshot();
  assert.equal(snapshot.paused, true);
  assert.ok(snapshot.pausedRemainingMs > 0);
  await delay(Math.max(0, initial.turnDeadlineMs - Date.now()) + 60);
  assert.equal(host.messages.some((msg) => msg.type === SERVER_MSG.STATE && msg.view.phase === PHASES.HAND_OVER), false);

  host.send(CLIENT_MSG.SET_PAUSED, { paused: false });
  const resumed = await host.state((view) => !view.paused && Number.isFinite(view.turnDeadlineMs));
  assert.equal(resumed.actingSeat, initial.actingSeat);
  assert.ok(resumed.turnDeadlineMs > initial.turnDeadlineMs);
  host.send(CLIENT_MSG.SET_TURN_TIME_LIMIT, { turnTimeLimitSec: 0 });
  const [disabled, otherDisabled] = await Promise.all([
    host.state((view) => view.turnTimeLimitSec === 0), friend.state((view) => view.turnTimeLimitSec === 0)
  ]);
  assert.equal(disabled.turnDeadlineMs, null);
  assert.equal(otherDisabled.turnDeadlineMs, null);
  await delay(Math.max(0, resumed.turnDeadlineMs - Date.now()) + 60);
  sendAction(host, initial.handId, 'call-after-disabling-clock', ACTION_TYPES.CALL);
  const next = await friend.state((view) => view.actingSeat === 1);
  assert.equal(next.turnDeadlineMs, null);
  assert.equal(next.phase, PHASES.PREFLOP);
});

