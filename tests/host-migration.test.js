'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { CLIENT_MSG, SERVER_MSG, ACTION_TYPES, PHASES, formatRoomShareCode } = require('../src/shared/protocol');

async function startRoom(t, options = {}) {
  const room = new RoomServer({
    host: '127.0.0.1', port: 0, disableLanDiscovery: true, allowCoach: false,
    bigBlind: 20, startingStack: 200, aiDelayMs: 0,
    deckFactory: () => stackedDeck(['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c']),
    ...options
  });
  room.chooseAiAction = ({ legalActions }) => ({
    actionType: legalActions.canCheck ? ACTION_TYPES.CHECK : ACTION_TYPES.CALL
  });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await room.stop();
  });
  const info = await room.start();

  async function connect({ expectError = false, ...joinFields }) {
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
    if (expectError) {
      client.error = await receive(SERVER_MSG.ERROR);
    } else {
      client.welcome = await receive(SERVER_MSG.WELCOME);
      client.initial = await client.state();
    }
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

async function playHand(host, clients, observer, handId) {
  if (handId === 1) host.send(CLIENT_MSG.START_HAND);
  let view = await observer.state((state) => state.handId === handId);
  while (view.phase !== PHASES.HAND_OVER) {
    const seat = view.actingSeat;
    const actor = clients.find((client) => client.welcome.seatIndex === seat);
    if (actor) {
      const action = view.seats[seat].streetBet < view.currentBet ? ACTION_TYPES.CALL : ACTION_TYPES.CHECK;
      sendAction(actor, handId, `${handId}-${view.handActions.length}`, action);
    } else {
      assert.equal(view.seats[seat].isAI, true);
    }
    const sequence = view.handActions.length;
    view = await observer.state((state) => state.handActions.length > sequence || state.phase === PHASES.HAND_OVER);
  }
  return view;
}

function reconnect({ connect }, { welcome: { clientUid, playerToken } }, byToken = true) {
  return connect({ clientUid, playerToken: byToken ? playerToken : undefined });
}

function afterConnectionReset(snapshot) {
  return {
    ...snapshot,
    seats: snapshot.seats.map((p) => p && { ...p, connected: !!p.isAI })
  };
}

test('moves room authority after hand 1, restores both friends and the AI, then plays hand 2', { timeout: 7000 }, async (t) => {
  let shutdownCount = 0;
  const shutdown = Promise.withResolvers();
  const old = await startRoom(t, {
    maxSeats: 4, aiCount: 1, hostRng: () => 0.99, turnTimeLimitSec: 45, handOverCooldownMs: 600,
    enableP2p: true, p2pPeers: 'tcp://example.test:11010',
    onRoomEmpty: () => { shutdownCount += 1; shutdown.resolve(); }
  });
  const host = await connectHost(old);
  const friendA = await connectFriend(old, 'A', 2);
  const friendB = await connectFriend(old, 'B', 3);
  const observer = await old.connect({ chooseSeat: true, nickname: 'Observer' });
  const first = await playHand(host, [host, friendA, friendB], observer, 1);
  assert.equal(first.settlement.reason, 'showdown');
  assert.equal(first.board.length, 5);
  const before = old.room.exportSnapshot();

  host.send(CLIENT_MSG.LEAVE_ROOM);
  const handoff = await friendB.receive(SERVER_MSG.HOST_HANDOFF);
  assert.equal(handoff.newHostSeat, 3);
  assert.equal(handoff.roomCode, old.info.roomCode);
  assert.equal(handoff.shareCode, formatRoomShareCode(old.info.roomCode, old.info.port));
  assert.equal(handoff.snapshot.engine.seats[0], null);
  assert.equal(handoff.snapshot.engine.seats[3].isHost, true);
  for (const index of [1, 2, 3]) {
    assert.deepEqual(handoff.snapshot.engine.seats[index], {
      ...before.engine.seats[index], isHost: index === 3
    });
  }
  assert.equal(handoff.snapshot.engine.deck.length, 52);
  assert.deepEqual(handoff.snapshot.engine.settlement, first.settlement);
  assert.deepEqual(handoff.snapshot.players, before.players.filter((p) => p.seatIndex !== 0)
    .map((p) => ({ ...p, isHost: p.seatIndex === 3 })));
  assert.ok(handoff.snapshot.players.every((p) => !Object.hasOwn(p, 'ws')));
  await friendA.state((view) => view.seats[3].isHost);

  const restored = await startRoom(t, { snapshot: handoff.snapshot, aiCount: 2 });
  assert.equal(restored.info.roomId, old.info.roomId);
  assert.equal(restored.info.roomCode, old.info.roomCode);
  assert.deepEqual(restored.room.exportSnapshot(), {
    ...handoff.snapshot, engine: afterConnectionReset(handoff.snapshot.engine)
  });

  // The other friend cannot acknowledge a handoff. A ping establishes message ordering.
  friendA.send(CLIENT_MSG.HOST_HANDOFF_ACK, { lanUrl: 'ws://wrong.test' });
  friendA.send(CLIENT_MSG.PING);
  await friendA.receive(SERVER_MSG.PONG);
  assert.equal(shutdownCount, 0);
  assert.equal(friendA.messages.some((m) => m.type === SERVER_MSG.HOST_MIGRATED), false);

  const notice = {
    type: SERVER_MSG.HOST_MIGRATED, roomCode: restored.info.roomCode,
    shareCode: formatRoomShareCode(restored.info.roomCode, restored.info.port),
    newHostSeat: 3, newHostName: 'Friend B', lanUrl: restored.info.localUrl
  };
  friendB.send(CLIENT_MSG.HOST_HANDOFF_ACK, { shareCode: notice.shareCode, lanUrl: notice.lanUrl });
  assert.deepEqual(await friendA.receive(SERVER_MSG.HOST_MIGRATED), notice);
  assert.deepEqual(await observer.receive(SERVER_MSG.HOST_MIGRATED), notice);
  await Promise.all([friendA.closed, friendB.closed, observer.closed, host.closed, shutdown.promise]);
  assert.equal(shutdownCount, 1);
  assert.equal(old.room.httpServer, null);
  for (const client of [host, friendA, observer]) {
    assert.equal(client.messages.some((m) => m.type === SERVER_MSG.HOST_HANDOFF), false);
  }
  assert.equal(friendB.messages.some((m) => m.type === SERVER_MSG.HOST_MIGRATED), false);

  const a = await reconnect(restored, friendA, false);
  const b = await reconnect(restored, friendB);
  for (const [client, previous] of [[a, friendA], [b, friendB]]) {
    const seat = client.welcome.seatIndex;
    assert.equal(client.welcome.reconnected, true);
    assert.equal(client.welcome.isHost, seat === 3);
    for (const field of ['seatIndex', 'playerToken', 'clientUid', 'playerId']) {
      assert.equal(client.welcome[field], previous.welcome[field]);
    }
    assert.equal(client.initial.handId, 1);
    for (const field of ['stack', 'totalBuyIn', 'rebuyCount', 'stats', 'netProfit']) {
      assert.deepEqual(client.initial.seats[seat][field], first.seats[seat][field]);
    }
  }
  const hostKeyClient = await restored.connect({ hostKey: restored.info.hostKey });
  assert.equal(hostKeyClient.welcome.seatIndex, 3);
  assert.equal(hostKeyClient.welcome.playerToken, b.welcome.playerToken);
  assert.equal(hostKeyClient.welcome.isHost, true);

  const newObserver = await restored.connect({ chooseSeat: true });
  const second = await playHand(hostKeyClient, [a, hostKeyClient], newObserver, 2);
  assert.equal(second.handId, 2);
  assert.equal(second.settlement.reason, 'showdown');
  assert.equal(second.seats[0], null);
  assert.equal(second.seats[1].isAI, true);
  assert.equal(second.seats[3].isHost, true);
});

test('Friend A leaves, Friend B becomes host, then the last human leaving closes the room', { timeout: 5000 }, async (t) => {
  let shutdownCount = 0;
  const shutdown = Promise.withResolvers();
  const server = await startRoom(t, {
    maxSeats: 4, aiCount: 1, hostRng: () => 0,
    onRoomEmpty: () => { shutdownCount += 1; shutdown.resolve(); }
  });
  const a = await server.connect({ hostKey: server.info.hostKey, nickname: 'Friend A' });
  const b = await connectFriend(server, 'B', 2);
  const observer = await server.connect({ chooseSeat: true });
  const departingObserver = await server.connect({ chooseSeat: true });
  departingObserver.send(CLIENT_MSG.LEAVE_ROOM);
  await departingObserver.closed;
  assert.equal(shutdownCount, 0);

  a.send(CLIENT_MSG.LEAVE_ROOM);
  const handoff = await b.receive(SERVER_MSG.HOST_HANDOFF);
  assert.equal(handoff.newHostSeat, b.welcome.seatIndex);
  await observer.state((view) => view.seats[2].isHost && view.seats[0] === null);
  assert.equal(shutdownCount, 0);
  b.send(CLIENT_MSG.LEAVE_ROOM);
  assert.deepEqual(await observer.receive(SERVER_MSG.ROOM_CLOSED), {
    type: SERVER_MSG.ROOM_CLOSED, reason: '所有真人玩家已离开房间'
  });
  await Promise.all([a.closed, b.closed, observer.closed, shutdown.promise]);
  assert.equal(shutdownCount, 1);
  assert.equal(server.room.httpServer, null);
});

test('an acting host leaves mid-hand, the new host resumes the same hand and the seat is purged at settlement', async (t) => {
  const old = await startRoom(t, { maxSeats: 3, hostRng: () => 0.99 });
  const host = await connectHost(old);
  const a = await connectFriend(old, 'A', 1);
  const b = await connectFriend(old, 'B', 2);
  host.send(CLIENT_MSG.START_HAND);
  await host.state((view) => view.actingSeat === 0);
  sendAction(host, 1, 'raise-40', ACTION_TYPES.RAISE, 40);
  await a.state((view) => view.actingSeat === 1);
  sendAction(a, 1, 'call-40', ACTION_TYPES.CALL);
  const beforeRaise = await b.state((view) => view.actingSeat === 2);
  assert.equal(beforeRaise.seats[2].streetBet, 20);
  sendAction(b, 1, 'raise-80', ACTION_TYPES.RAISE, 80);
  const raised = await host.state((view) => view.actingSeat === 0 && view.currentBet === 80);
  assert.equal(beforeRaise.seats[2].stack - raised.seats[2].stack, 60);

  host.send(CLIENT_MSG.LEAVE_ROOM);
  const { snapshot } = await b.receive(SERVER_MSG.HOST_HANDOFF);
  assert.equal(snapshot.engine.phase, PHASES.PREFLOP);
  assert.equal(snapshot.engine.actingSeat, 1);
  const departed = snapshot.engine.seats[0];
  assert.equal(departed.leftTable, true);
  assert.equal(departed.folded, true);
  assert.equal(departed.connected, false);
  assert.equal(departed.isHost, false);
  assert.equal(departed.lastActionType, ACTION_TYPES.FOLD);
  assert.equal(departed.totalCommitted, 40);

  const restored = await startRoom(t, { snapshot });
  b.send(CLIENT_MSG.HOST_HANDOFF_ACK);
  const notice = await a.receive(SERVER_MSG.HOST_MIGRATED);
  assert.equal(notice.shareCode, old.info.roomCode);
  assert.equal(notice.lanUrl, null);
  await a.closed;
  const a2 = await reconnect(restored, a);
  const b2 = await reconnect(restored, b);
  const oldToken = await restored.connect({
    playerToken: host.welcome.playerToken, seatIndex: 0, expectError: true
  });
  assert.equal(oldToken.error.code, 'SEAT_TAKEN');
  assert.equal(a2.initial.actingSeat, 1);
  assert.equal(a2.initial.pot, raised.pot);
  assert.equal(a2.initial.seats[2].holeCards, null);
  assert.deepEqual(b2.initial.seats[2].holeCards, snapshot.engine.seats[2].holeCards);

  sendAction(b2, 1, 'raise-80', ACTION_TYPES.RAISE, 80);
  b2.send(CLIENT_MSG.PING);
  await b2.receive(SERVER_MSG.PONG);
  const replay = b2.messages.filter((m) => m.type === SERVER_MSG.STATE).at(-1).view;
  assert.equal(replay.seats[2].stack, raised.seats[2].stack);
  assert.equal(replay.pot, raised.pot);
  assert.equal(replay.actingSeat, 1);

  sendAction(a2, 1, 'fold-a', ACTION_TYPES.FOLD);
  const settled = await b2.state((view) => view.phase === PHASES.HAND_OVER);
  assert.equal(settled.settlement.payouts[2], 120);
  assert.equal(settled.settlement.netChange[0], -40);
  assert.equal(settled.seats[0], null);
  assert.equal(restored.room.players.has(0), false);
});

test('abrupt disconnect transfers the host flag in place and preserves offline seats for reconnect', async (t) => {
  let shutdownCount = 0;
  const server = await startRoom(t, { onRoomEmpty: () => { shutdownCount += 1; } });
  const host = await connectHost(server);
  const a = await connectFriend(server, 'A', 1);
  const observer = await server.connect({ chooseSeat: true });
  host.ws.terminate();
  await observer.state((view) => view.seats[1].isHost && !view.seats[0].connected);
  a.ws.terminate();
  await observer.state((view) => !view.seats[1].connected);
  assert.equal(shutdownCount, 0);
  assert.ok(server.room.httpServer);
  assert.equal(a.messages.some((m) => m.type === SERVER_MSG.HOST_HANDOFF), false);

  const rejoined = await reconnect(server, a);
  assert.equal(rejoined.welcome.isHost, true);
  assert.equal(rejoined.welcome.reconnected, true);
  assert.equal(rejoined.initial.seats[0].connected, false);
});

test('an unacknowledged handoff expires and the elected host can play on the original server', async (t) => {
  const server = await startRoom(t, { aiCount: 1, maxSeats: 3, hostRng: () => 0 });
  const host = await connectHost(server);
  const friend = await connectFriend(server, 'A', 2);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  host.send(CLIENT_MSG.LEAVE_ROOM);
  await friend.receive(SERVER_MSG.HOST_HANDOFF);
  t.mock.timers.tick(9999);
  friend.send(CLIENT_MSG.START_HAND);
  await friend.receive(SERVER_MSG.ERROR);
  assert.equal(server.room.engine.handId, 0);
  t.mock.timers.tick(1);
  await friend.state((view) => view.seats[2].isHost);
  t.mock.timers.reset();

  friend.send(CLIENT_MSG.HOST_HANDOFF_ACK);
  friend.send(CLIENT_MSG.START_HAND);
  const active = await friend.state((view) => view.handId === 1);
  assert.equal(active.seats[2].isHost, true);
  assert.equal(active.seats[0], null);
  assert.equal(active.seats[1].isAI, true);
});

test('another seated departure cancels a pending handoff so a late ACK cannot migrate stale seats', async (t) => {
  const server = await startRoom(t, { maxSeats: 3, hostRng: () => 0 });
  const host = await connectHost(server);
  const a = await connectFriend(server, 'A', 1);
  const b = await connectFriend(server, 'B', 2);
  const observer = await server.connect({ chooseSeat: true });

  host.send(CLIENT_MSG.LEAVE_ROOM);
  const { snapshot } = await a.receive(SERVER_MSG.HOST_HANDOFF);
  assert.ok(snapshot.engine.seats[2]);
  b.send(CLIENT_MSG.LEAVE_ROOM);
  await observer.state((view) => view.seats[0] === null && view.seats[2] === null);
  await b.closed;

  a.send(CLIENT_MSG.HOST_HANDOFF_ACK);
  a.send(CLIENT_MSG.ADD_AI, { seatIndex: 2 });
  await observer.state((view) => view.seats[2]?.isAI);
  assert.equal(observer.messages.some((message) => message.type === SERVER_MSG.HOST_MIGRATED), false);
  a.send(CLIENT_MSG.START_HAND);
  const view = await observer.state((state) => state.handId === 1);
  assert.equal(view.seats[1].isHost, true);
});

test('engine snapshot is isolated and a non-acting departure folds without changing the current turn', () => {
  const engine = new PokerEngine({ maxSeats: 3, startingStack: 200, bigBlind: 20 });
  engine.addPlayer(0, { nickname: 'Host', isHost: true });
  engine.addPlayer(1, { nickname: 'Friend' });
  engine.addPlayer(2, { nickname: 'AI', isAI: true });
  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.actingSeat, 0);
  assert.deepEqual(engine.leavePlayer(1), { ok: true, removed: false });
  assert.equal(engine.actingSeat, 0);
  assert.equal(engine.seats[1].lastAction, '离桌弃牌');
  assert.equal(engine.seats[1].totalCommitted, 10);
  const snapshot = engine.exportSnapshot();
  const restored = new PokerEngine({}, { snapshot });
  assert.deepEqual(restored.exportSnapshot(), afterConnectionReset(snapshot));
  assert.equal(restored.seats[2].connected, true);
  assert.equal(restored.seats[0].connected, false);
  snapshot.seats[0].stats.handsPlayed = 99;
  snapshot.deck[0] = 'invalid';
  assert.equal(engine.seats[0].stats.handsPlayed, 1);
  assert.equal(restored.seats[0].stats.handsPlayed, 1);
  assert.notEqual(restored.deck[0], 'invalid');
  assert.equal(restored.applyAction(0, { handId: 1, actionType: ACTION_TYPES.FOLD }).ok, true);
  assert.equal(restored.seats[1], null);
  assert.deepEqual(restored.leavePlayer(1), { ok: false });
  assert.equal(restored.settlement.netChange[1], -10);
});
