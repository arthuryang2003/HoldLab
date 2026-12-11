'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { stackedDeck } = require('../src/engine/deck');
const { CLIENT_MSG, SERVER_MSG, ACTION_TYPES, PHASES, ERROR_CODES } = require('../src/shared/protocol');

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

test('an abrupt disconnect auto-folds the acting player and preserves their ledger for rejoin', async (t) => {
  const server = await startRoom(t, { maxSeats: 2, offlineLeaveMs: 120 });
  const host = await connectHost(server);
  const clientUid = 'HL-OFFLINE';
  const friend = await server.connect({ clientUid, nickname: 'Friend', avatar: 'fox', seatIndex: 1 });
  host.send(CLIENT_MSG.START_HAND);
  const { handId } = await host.state((view) => view.phase === PHASES.PREFLOP);
  sendAction(host, handId, 'raise-before-disconnect', ACTION_TYPES.RAISE, 40);
  const before = await host.state((view) => view.actingSeat === 1);

  friend.ws.terminate();
  await host.state((view) => view.phase === PHASES.PREFLOP && view.seats[1]?.connected === false);
  const settled = await host.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(settled.settlement.reason, 'fold');
  assert.ok(settled.settlement.payouts[0] > 0);
  assert.equal(settled.seats[1], null);
  assert.equal(server.room.players.has(1), false);

  const saved = server.room.departedPlayers.get(clientUid);
  assert.equal(saved.nickname, 'Friend');
  assert.equal(saved.avatar, 'fox');
  assert.equal(saved.stack, before.seats[1].stack);
  assert.equal(saved.totalBuyIn, 200);
  assert.equal(saved.rebuyCount, 0);
  const returned = await server.connect({ clientUid });
  assert.equal(returned.welcome.seatIndex, 1);
  for (const field of ['avatar', 'stack', 'totalBuyIn', 'rebuyCount', 'stats', 'nickname']) {
    assert.deepEqual(returned.initial.seats[1][field], saved[field], field);
  }
});

test('reconnecting within the offline grace period cancels the departure and preserves the hand', async (t) => {
  const offlineLeaveMs = 300;
  const server = await startRoom(t, { maxSeats: 2, offlineLeaveMs });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 1);
  host.send(CLIENT_MSG.START_HAND);
  const { handId } = await host.state((view) => view.phase === PHASES.PREFLOP);
  sendAction(host, handId, 'raise-before-reconnect', ACTION_TYPES.RAISE, 40);
  const before = await friend.state((view) => view.actingSeat === 1);

  friend.ws.terminate();
  await host.state((view) => view.seats[1]?.connected === false);
  assert.equal(server.room.offlineTimers.has(1), true);
  const returned = await server.connect({ playerToken: friend.welcome.playerToken });
  assert.equal(returned.welcome.reconnected, true);
  assert.equal(server.room.offlineTimers.has(1), false);
  await delay(offlineLeaveMs + 30);

  assert.equal(server.room.departedPlayers.has(friend.welcome.clientUid), false);
  assert.equal(server.room.engine.actingSeat, 1);
  assert.equal(server.room.engine.seats[1].folded, false);
  assert.deepEqual(returned.initial.seats[1].holeCards, before.seats[1].holeCards);
  sendAction(returned, handId, 'fold-after-reconnect', ACTION_TYPES.FOLD);
  assert.equal((await host.state((view) => view.phase === PHASES.HAND_OVER)).handId, handId);
});

test('prepareHostQuit folds the local host and waits for migration to an online human', async (t) => {
  const old = await startRoom(t, { maxSeats: 3, hostRng: () => 0.99 });
  const host = await connectHost(old);
  const friend = await connectFriend(old, 'A', 1);
  const successor = await connectFriend(old, 'B', 2);
  host.send(CLIENT_MSG.START_HAND);
  const { handId } = await host.state((view) => view.actingSeat === 0);
  assert.equal(old.room.hasOtherOnlineHumans(), true);

  let finished = false;
  const quit = old.room.prepareHostQuit().then(() => { finished = true; });
  const { snapshot, newHostSeat } = await successor.receive(SERVER_MSG.HOST_HANDOFF);
  assert.equal(newHostSeat, 2);
  assert.equal(snapshot.engine.seats[0].folded, true);
  assert.equal(snapshot.engine.actingSeat, 1);
  assert.equal(finished, false);
  const restored = await startRoom(t, { snapshot });
  successor.send(CLIENT_MSG.HOST_HANDOFF_ACK, { lanUrl: restored.info.localUrl });
  const migrated = await friend.receive(SERVER_MSG.HOST_MIGRATED);
  assert.equal(migrated.newHostSeat, newHostSeat);
  assert.equal(migrated.lanUrl, restored.info.localUrl);
  await quit;
  assert.equal(old.room.httpServer, null);

  const newHost = await restored.connect({ playerToken: successor.welcome.playerToken });
  const rejoined = await restored.connect({ playerToken: friend.welcome.playerToken });
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(rejoined.initial.handId, handId);
  assert.equal(rejoined.initial.actingSeat, 1);
});

test('prepareHostQuit stops waiting when a successor does not acknowledge', { timeout: 3000 }, async (t) => {
  const server = await startRoom(t);
  await connectHost(server);
  assert.equal(server.room.hasOtherOnlineHumans(), false);
  const successor = await connectFriend(server, 'A', 1);

  const quit = server.room.prepareHostQuit(120);
  await successor.receive(SERVER_MSG.HOST_HANDOFF);
  await quit;
  assert.equal(server.room.pendingHandoff?.targetSeat, 1);
});

test('a folded player keeps seeing their hole cards while the hand continues', async (t) => {
  const server = await startRoom(t, { maxSeats: 3 });
  const host = await connectHost(server);
  const firstFriend = await connectFriend(server, 'A', 1);
  const secondFriend = await connectFriend(server, 'B', 2);
  const observer = await server.connect({ chooseSeat: true });
  host.send(CLIENT_MSG.START_HAND);
  const preflop = await host.state((view) => view.phase === PHASES.PREFLOP && view.actingSeat === 0);
  const hostCards = preflop.seats[0].holeCards;
  assert.equal(hostCards.length, 2);
  sendAction(host, preflop.handId, 'fold-three-handed', ACTION_TYPES.FOLD);

  for (const client of [host, firstFriend, secondFriend, observer]) {
    const view = await client.state((state) => state.seats[0]?.folded);
    assert.equal(view.phase, PHASES.PREFLOP);
    assert.deepEqual(view.seats[0].holeCards, client === host ? hostCards : null);
    assert.equal(view.seats[0].canShowCards, false);
    assert.equal(view.seats[0].shownCards, false);
  }

  host.send(CLIENT_MSG.SHOW_CARDS, { handId: preflop.handId });
  assert.equal((await host.receive(SERVER_MSG.ERROR)).code, ERROR_CODES.ILLEGAL_ACTION);
  sendAction(firstFriend, preflop.handId, 'end-three-handed', ACTION_TYPES.FOLD);
  const ended = await observer.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(ended.seats[0].holeCards, null);
  assert.equal(ended.seats[0].shownCards, false);
});

test('both players can independently reveal their hole cards after a fold win', async (t) => {
  const server = await startRoom(t, { maxSeats: 2 });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 1);
  const observer = await server.connect({ chooseSeat: true });
  const hostCards = ['As', 'Ad'];
  const friendCards = ['Kc', 'Kd'];
  const clients = [host, friend, observer];

  host.send(CLIENT_MSG.START_HAND);
  const { handId } = await host.state((view) => view.phase === PHASES.PREFLOP);
  sendAction(host, handId, 'fold-heads-up', ACTION_TYPES.FOLD);
  let settlementLog;
  for (const client of clients) {
    const view = await client.state((state) => state.phase === PHASES.HAND_OVER);
    if (client === host) settlementLog = view.actionLog;
    assert.equal(view.seats[0].folded, true);
    assert.deepEqual(view.seats.map((seat) => seat.holeCards), [
      client === host ? hostCards : null,
      client === friend ? friendCards : null
    ]);
    assert.deepEqual(view.seats.map((seat) => seat.canShowCards), [true, true]);
    assert.deepEqual(view.seats.map((seat) => seat.shownCards), [false, false]);
  }

  observer.send(CLIENT_MSG.SHOW_CARDS, { handId });
  assert.equal((await observer.receive(SERVER_MSG.ERROR)).code, ERROR_CODES.NOT_JOINED);
  host.send(CLIENT_MSG.SHOW_CARDS, { handId: handId + 1 });
  assert.equal((await host.receive(SERVER_MSG.ERROR)).code, ERROR_CODES.STALE_HAND);
  host.send(CLIENT_MSG.SHOW_CARDS, { handId });
  let revealLog;
  for (const client of clients) {
    const view = await client.state((state) => state.seats[0].shownCards);
    if (client === host) revealLog = view.actionLog;
    assert.deepEqual(view.seats[0].holeCards, hostCards);
    assert.deepEqual(view.seats[1].holeCards, client === friend ? friendCards : null);
    assert.deepEqual(view.seats.map((seat) => seat.shownCards), [true, false]);
    assert.deepEqual(view.seats.map((seat) => seat.canShowCards), [false, true]);
  }
  assert.equal(revealLog.length, settlementLog.length + 1);
  assert.equal(revealLog.at(-1).seatIndex, 0);

  host.send(CLIENT_MSG.SHOW_CARDS, { handId });
  const retried = await host.state();
  assert.deepEqual(retried.seats[0].holeCards, hostCards);
  assert.equal(retried.seats[0].shownCards, true);
  assert.deepEqual(retried.actionLog, revealLog);

  friend.send(CLIENT_MSG.SHOW_CARDS, { handId });
  for (const client of clients) {
    const view = await client.state((state) => state.seats[1].shownCards);
    assert.deepEqual(view.seats.map((seat) => seat.holeCards), [hostCards, friendCards]);
    assert.deepEqual(view.seats.map((seat) => seat.shownCards), [true, true]);
    assert.deepEqual(view.seats.map((seat) => seat.canShowCards), [false, false]);
  }

  const restored = await startRoom(t, { snapshot: server.room.exportSnapshot() });
  const restoredHost = await restored.connect({ clientUid: host.welcome.clientUid });
  await restored.connect({ clientUid: friend.welcome.clientUid });
  const restoredObserver = await restored.connect({ chooseSeat: true });
  assert.equal(restoredObserver.initial.handId, handId);
  assert.deepEqual(restoredObserver.initial.seats.map((seat) => seat.holeCards), [hostCards, friendCards]);
  assert.deepEqual(restoredObserver.initial.seats.map((seat) => seat.shownCards), [true, true]);
  restoredHost.send(CLIENT_MSG.START_HAND);
  const next = await restoredObserver.state((view) => view.phase === PHASES.PREFLOP);
  assert.notEqual(next.handId, handId);
  assert.deepEqual(next.seats.map((seat) => seat.holeCards), [null, null]);
  assert.deepEqual(next.seats.map((seat) => seat.shownCards), [false, false]);
});

test('the previous host reclaims their seat and ledger with a new avatar and nickname after handoff', async (t) => {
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

  const returned = await restored.connect({ clientUid, avatar: 'fox', nickname: '  Returning Host  ' });
  assert.equal(returned.welcome.seatIndex, host.welcome.seatIndex);
  assert.equal(returned.welcome.isHost, false);
  assert.equal(returned.welcome.choosingSeat, false);
  const returnedSeat = returned.initial.seats[host.welcome.seatIndex];
  assert.equal(returnedSeat.avatar, 'fox');
  assert.equal(returnedSeat.nickname, 'Returning Host');
  const ledgerFields = ['stack', 'totalBuyIn', 'rebuyCount', 'stats', 'netProfit'];
  for (const field of ledgerFields) {
    assert.deepEqual(returnedSeat[field], before[field], field);
  }

  returned.send(CLIENT_MSG.LEAVE_ROOM);
  await returned.closed;
  const chooser = await restored.connect({ clientUid, chooseSeat: true, nickname: ' \t ' });
  assert.equal(chooser.welcome.seatIndex, null);
  assert.equal(chooser.welcome.choosingSeat, true);
  chooser.send(CLIENT_MSG.TAKE_SEAT, { seatIndex: 2 });
  assert.equal((await chooser.receive(SERVER_MSG.WELCOME)).seatIndex, 2);
  const seated = await chooser.state((view) => view.viewerSeat === 2);
  assert.equal(seated.seats[2].avatar, 'fox');
  assert.equal(seated.seats[2].nickname, 'Returning Host');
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
  const returned = await restored.connect({ clientUid: host.welcome.clientUid, avatar: 'rabbit', nickname: ' \t ' });
  assert.equal(newHost.welcome.isHost, true);
  assert.equal(returned.welcome.seatIndex, 0);
  assert.equal(returned.initial.handId, before.handId);
  assert.equal(returned.initial.actingSeat, 1);
  assert.equal(returned.initial.seats[0].folded, true);
  assert.equal(returned.initial.seats[0].connected, true);
  assert.equal(returned.initial.legalActions, null);
  assert.equal(returned.initial.seats[0].avatar, 'rabbit');
  const savedSeat = snapshot.engine.seats[0];
  assert.equal(returned.initial.seats[0].nickname, savedSeat.nickname);
  for (const field of ['stack', 'totalBuyIn', 'rebuyCount', 'stats']) {
    assert.deepEqual(returned.initial.seats[0][field], savedSeat[field], field);
  }

  sendAction(newHost, before.handId, 'end-migrated-hand', ACTION_TYPES.FOLD);
  const ended = await returned.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(ended.seats[0].stack, before.seats[0].stack);
  assert.equal(ended.seats[0].connected, true);
});

test('a seated player can switch avatars between hands and mid-hand', async (t) => {
  const server = await startRoom(t, { maxSeats: 2 });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 1);
  const observer = await server.connect({ chooseSeat: true });

  observer.send(CLIENT_MSG.SET_AVATAR, { avatar: 'fox' });
  assert.equal((await observer.receive(SERVER_MSG.ERROR)).code, ERROR_CODES.NOT_JOINED);
  friend.send(CLIENT_MSG.SET_AVATAR, { avatar: 'unknown' });
  const invalid = await friend.receive(SERVER_MSG.ERROR);
  assert.equal(invalid.code, ERROR_CODES.BAD_MESSAGE);
  assert.equal(invalid.message, '无效的玩家形象');

  friend.send(CLIENT_MSG.SET_AVATAR, { avatar: 'fox' });
  for (const client of [host, friend, observer]) {
    const waiting = await client.state((view) => view.seats[1]?.avatar === 'fox');
    assert.equal(waiting.phase, PHASES.WAITING);
  }

  host.send(CLIENT_MSG.START_HAND);
  const preflop = await host.state((view) => view.phase === PHASES.PREFLOP);
  assert.equal(preflop.seats[1].avatar, 'fox');
  friend.send(CLIENT_MSG.SET_AVATAR, { avatar: 'rabbit' });
  for (const client of [host, friend, observer]) {
    const updated = await client.state((view) => view.seats[1]?.avatar === 'rabbit');
    assert.equal(updated.handId, preflop.handId);
    assert.equal(updated.actingSeat, preflop.actingSeat);
    assert.equal(updated.pot, preflop.pot);
    assert.equal(updated.seats[1].stack, preflop.seats[1].stack);
  }

  sendAction(host, preflop.handId, 'fold-after-avatar-change', ACTION_TYPES.FOLD);
  for (const client of [host, friend, observer]) {
    const settled = await client.state((view) => view.phase === PHASES.HAND_OVER);
    assert.equal(settled.seats[1].avatar, 'rabbit');
  }

  const { playerToken } = friend.welcome;
  const rejoined = await server.connect({ playerToken, avatar: 'unknown', nickname: ' \t ' });
  assert.equal(rejoined.initial.seats[1].avatar, 'rabbit');
  assert.equal(rejoined.initial.seats[1].nickname, 'Friend A');

  const renamed = await server.connect({ playerToken, avatar: 'shiba', nickname: '  New Nickname  ' });
  assert.equal(renamed.initial.seats[1].avatar, 'shiba');
  assert.equal(renamed.initial.seats[1].nickname, 'New Nickname');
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
  for (const view of [left, right]) {
    assert.deepEqual(view.seats.map((seat) => seat.holeCards), [['2c', '3d'], ['4c', '5d']]);
    assert.deepEqual(view.seats.map((seat) => seat.canShowCards), [false, false]);
    assert.deepEqual(view.seats.map((seat) => seat.shownCards), [false, false]);
  }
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

