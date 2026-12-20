'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const os = require('node:os');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const network = require('../src/server/network');
const { normalizeBlinds } = require('../src/shared/protocol');
const { stackedDeck } = require('../src/games/poker/engine/deck');

async function startRoom(t, options = {}) {
  const room = new RoomServer({
    host: '127.0.0.1',
    port: 0,
    bigBlind: 20,
    startingStack: 2000,
    deckFactory: () => stackedDeck(['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c']),
    ...options
  });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await room.stop();
  });
  const info = await room.start();

  async function join(fields) {
    const ws = new WebSocket(info.localUrl);
    sockets.push(ws);
    const messages = [];
    let cursor = 0;
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    await once(ws, 'open');

    async function receive(predicate) {
      const signal = AbortSignal.timeout(5000);
      for (;;) {
        while (cursor < messages.length) {
          const message = messages[cursor++];
          if (predicate(message)) return message;
          assert.notEqual(message.type, 'error', JSON.stringify(message));
        }
        await once(ws, 'message', { signal });
      }
    }

    const client = {
      ws,
      send(message) { ws.send(JSON.stringify(message)); },
      receive,
      state: async (predicate = () => true) => {
        const message = await receive((m) => m.type === 'state' && predicate(m.view));
        return message.view;
      }
    };
    client.send({ type: 'join', roomCode: info.roomCode, ...fields });
    client.welcome = await receive((m) => m.type === 'welcome');
    client.initial = await client.state();
    return client;
  }

  const host = await join({ nickname: 'Host', hostKey: info.hostKey });
  return { host, join };
}

function act(client, handId, actionId, actionType, targetStreetBet) {
  client.send({ type: 'action', handId, actionId, actionType, targetStreetBet });
}

test('v0.19 blinds normalize to an even BB and a half-BB SB', () => {
  for (const input of [{ bigBlind: 19, smallBlind: 3 }, { bigBlind: 0 }, { bigBlind: 5 }]) {
    const { bigBlind, smallBlind } = normalizeBlinds(input);
    assert.ok(Number.isInteger(bigBlind) && bigBlind >= 2);
    assert.equal(bigBlind % 2, 0);
    assert.equal(smallBlind * 2, bigBlind);
  }
  assert.deepEqual(normalizeBlinds({ bigBlind: 20, smallBlind: 3 }), {
    bigBlind: 20, smallBlind: 10
  });
  assert.deepEqual(normalizeBlinds({ smallBlind: 7 }), { bigBlind: 14, smallBlind: 7 });
});

test('v0.19 invite addresses prefer LAN IPv4 and round-trip bracketed IPv6', (t) => {
  t.mock.method(os, 'networkInterfaces', () => ({
    tunnel: [
      { address: '100.64.0.1', family: 'IPv4' },
      { address: '100.127.255.254', family: 4 },
      { address: '2001:db8::1', family: 'IPv6' },
      { address: 'fe80::1%4', family: 'IPv6' }
    ],
    lan: [
      { address: '172.15.0.1', family: 'IPv4' },
      { address: '172.16.0.1', family: 'IPv4' },
      { address: '172.31.255.254', family: 'IPv4' },
      { address: '172.32.0.1', family: 'IPv4' },
      { address: '100.63.255.254', family: 'IPv4' },
      { address: '100.128.0.1', family: 'IPv4' },
      { address: '127.0.0.1', family: 'IPv4', internal: true }
    ]
  }));
  assert.deepEqual(network.getLanAddresses(), [
    '172.16.0.1', '172.31.255.254', '172.15.0.1', '172.32.0.1',
    '100.63.255.254', '100.128.0.1', '100.64.0.1', '100.127.255.254', '2001:db8::1'
  ]);
  assert.equal(network.getPrimaryLanAddress(), '172.16.0.1');
  const invite = network.formatReconnectText('2001:db8::1', 37890, 'AB12CD', 'token');
  assert.equal(invite, '[2001:db8::1]:37890/AB12CD#token');
  assert.deepEqual(network.parseInvite(invite), {
    host: '2001:db8::1', port: 37890, roomCode: 'AB12CD', playerToken: 'token'
  });
});

test('v0.19 reconnects by client UID, updates the name and retains the ledger and private cards', async (t) => {
  const { host, join } = await startRoom(t);
  const clientUid = 'HL-ABC123';
  const friend = await join({ nickname: '小明', clientUid });
  const seat = friend.welcome.seatIndex;
  host.send({ type: 'start_hand' });
  const before = await friend.state((v) => v.phase === 'preflop');
  const hostBefore = await host.state((v) => v.phase === 'preflop');
  assert.equal(before.seats[seat].nickname, '小明');
  assert.deepEqual(before.seats[seat].holeCards, ['Kc', 'Kd']);
  assert.equal(before.seats[0].holeCards, null);
  assert.equal(hostBefore.seats[seat].holeCards, null);

  act(host, before.handId, 'raise-to-40', 'raise', 40);
  const toAct = await friend.state((v) => v.pot === 60);
  assert.equal(toAct.legalActions.myStreetBet, 20);
  act(friend, before.handId, 'raise-to-80', 'raise', 80);
  const raised = await friend.state((v) => v.pot === 120);
  assert.equal(raised.seats[seat].streetBet, 80);
  assert.equal(toAct.seats[seat].stack - raised.seats[seat].stack, 60);
  friend.ws.terminate();
  await host.state((v) => v.pot === 120 && !v.seats[seat].connected);

  const again = await join({ nickname: '大明', clientUid, chooseSeat: true });
  assert.equal(again.welcome.seatIndex, seat);
  assert.equal(again.welcome.reconnected, true);
  const restored = again.initial.seats[seat];
  assert.equal(restored.nickname, '大明');
  assert.equal(restored.connected, true);
  for (const field of ['stack', 'streetBet', 'totalBuyIn', 'rebuyCount', 'netProfit', 'holeCards']) {
    assert.deepEqual(restored[field], raised.seats[seat][field], field);
  }
  const hostView = await host.state((v) => v.seats[seat].nickname === '大明');
  assert.equal(hostView.seats[seat].holeCards, null);
  assert.equal(again.initial.seats[0].holeCards, null);
  assert.equal(again.initial.pot, raised.pot);
  act(again, before.handId, 'raise-to-80', 'raise', 80);
  const retried = await again.state();
  assert.equal(retried.seats[seat].stack, restored.stack);
  assert.equal(retried.pot, raised.pot);
});

test('the host can add AI and a spectator can sit without disturbing the current deal', async (t) => {
  const { host, join } = await startRoom(t, { maxSeats: 5, handOverCooldownMs: 300, turnTimeLimitSec: 30 });
  host.send({ type: 'add_ai', seatIndex: 3, difficulty: 'advanced', avatar: 'bear' });
  const withAi = await host.state((v) => v.seats[3]?.isAI);
  assert.equal(withAi.seats[3].seatIndex, 3);
  assert.equal(withAi.seats[3].aiDifficulty, 'advanced');
  assert.equal(withAi.seats[3].avatar, 'bear');
  host.send({ type: 'remove_ai', seatIndex: 3 });
  await host.state((v) => v.seats[3] === null);

  const friend = await join({ nickname: 'Guest', chooseSeat: true });
  assert.equal(friend.welcome.seatIndex, null);
  assert.equal(friend.welcome.choosingSeat, true);
  assert.equal(friend.initial.viewerSeat, null);
  assert.equal(friend.initial.legalActions, null);
  assert.deepEqual(friend.initial.coach, { available: false });
  assert.ok(friend.initial.seats.every((seat) => seat === null || seat.holeCards === null));
  friend.send({ type: 'take_seat', seatIndex: 4 });
  const seatWelcome = await friend.receive((m) => m.type === 'welcome');
  assert.equal(seatWelcome.seatIndex, 4);
  assert.equal(seatWelcome.choosingSeat, false);
  assert.ok(friend.welcome.playerToken);
  assert.equal(seatWelcome.playerToken, friend.welcome.playerToken);
  const seated = await friend.state((v) => v.viewerSeat === 4);
  assert.equal(seated.seats[4].nickname, 'Guest');
  assert.equal(seated.seats[3], null);

  host.send({ type: 'start_hand' });
  const preflop = await host.state((v) => v.phase === 'preflop');
  assert.equal(preflop.actingSeat, 0);
  act(host, preflop.handId, 'raise', 'raise', 40);
  const turn = await friend.state((v) => v.actingSeat === 4);
  assert.deepEqual(turn.seats[4].holeCards, ['Kc', 'Kd']);
  assert.equal(turn.seats[0].holeCards, null);
  assert.equal(turn.legalActions.callAmount, 20);
  const observer = await join({ nickname: 'Observer', clientUid: 'HL-OBSERVER', chooseSeat: true });
  assert.equal(observer.initial.phase, 'preflop');
  assert.equal(observer.initial.viewerSeat, null);
  assert.equal(observer.initial.legalActions, null);
  assert.deepEqual(observer.initial.coach, { available: false });
  assert.equal(observer.initial.seats[0].holeCards, null);
  assert.equal(observer.initial.seats[4].holeCards, null);
  assert.equal(observer.initial.seats[4].hasCards, true);
  observer.send({ type: 'take_seat', seatIndex: 3 });
  const welcome = await observer.receive((m) => m.type === 'welcome');
  assert.equal(welcome.seatIndex, 3);
  const joined = await observer.state(v => v.viewerSeat === 3);
  assert.equal(joined.actingSeat, 4);
  assert.equal(joined.handId, preflop.handId);
  assert.equal(joined.seats[3].waitingForNextHand, true);
  assert.equal(joined.seats[3].inHand, false);
  assert.equal(joined.legalActions, null);
  assert.equal(joined.myHandStrength, null);
  assert.equal(joined.coach.available, false);
  assert.ok(joined.seats.every(seat => seat === null || seat.holeCards === null));
  const hostJoined = await host.state(v => v.seats[3]?.waitingForNextHand);
  const friendJoined = await friend.state(v => v.seats[3]?.waitingForNextHand);
  assert.equal(hostJoined.pot, turn.pot);
  assert.deepEqual(friendJoined.legalActions, turn.legalActions);
  assert.ok(Number.isFinite(turn.turnDeadlineMs));
  assert.equal(friendJoined.turnDeadlineMs, turn.turnDeadlineMs);

  observer.send({ type: 'add_ai', seatIndex: 2 });
  assert.equal((await observer.receive(m => m.type === 'error')).code, 'NOT_HOST');
  host.send({ type: 'add_ai', seatIndex: 2, difficulty: 'advanced' });
  const aiJoined = await friend.state((v) => v.seats[2]?.waitingForNextHand);
  assert.equal(aiJoined.seats[2].isAI, true);
  assert.equal(aiJoined.seats[2].holeCards, null);
  assert.deepEqual(aiJoined.legalActions, turn.legalActions);
  assert.equal(aiJoined.turnDeadlineMs, turn.turnDeadlineMs);
  assert.equal(aiJoined.pot, turn.pot);
  host.send({ type: 'add_ai', seatIndex: 3 });
  assert.equal((await host.receive(m => m.type === 'error')).code, 'SEAT_TAKEN');
  host.send({ type: 'remove_ai', seatIndex: 2 });
  assert.equal((await host.receive(m => m.type === 'error')).code, 'HAND_IN_PROGRESS');

  act(observer, preflop.handId, 'waiter-cannot-fold', 'fold');
  assert.equal((await observer.receive(m => m.type === 'error')).code, 'NOT_YOUR_TURN');
  assert.equal(aiJoined.legalActions.myStreetBet, 20);
  act(friend, preflop.handId, 'raise-from-20-to-80', 'raise', 80);
  const raised = await friend.state(v => v.actingSeat === 0 && v.pot === 120);
  assert.equal(aiJoined.seats[4].stack - raised.seats[4].stack, 60);
  assert.equal(raised.seats[4].streetBet, 80);
  await observer.state(v => v.pot === 120);
  observer.ws.terminate();
  await host.state(v => v.seats[3]?.connected === false);
  const rejoined = await join({ clientUid: 'HL-OBSERVER', playerToken: welcome.playerToken });
  assert.equal(rejoined.welcome.reconnected, true);
  assert.equal(rejoined.initial.viewerSeat, 3);
  assert.equal(rejoined.initial.seats[3].waitingForNextHand, true);
  assert.equal(rejoined.initial.pot, 120);
  assert.ok(rejoined.initial.seats.every(seat => seat === null || seat.holeCards === null));

  act(host, preflop.handId, 'host-folds', 'fold');
  const ended = await rejoined.state((v) => v.phase === 'hand_over');
  assert.equal(ended.settlement.reason, 'fold');
  assert.deepEqual(ended.settlement.netChange, { 0: -40, 4: 40 });
  assert.deepEqual(ended.settlement.payouts, { 4: 80 });
  assert.equal(ended.seats[3].nickname, 'Observer');
  assert.equal(ended.seats[3].stack, joined.seats[3].stack);
  assert.equal(ended.seats[3].waitingForNextHand, true);
  assert.equal(ended.seats[2].waitingForNextHand, true);
  const next = await rejoined.state(v => v.handId === preflop.handId + 1);
  const nextHost = await host.state(v => v.handId === next.handId);
  assert.deepEqual([next.buttonSeat, next.sbSeat, next.bbSeat, next.actingSeat], [2, 3, 4, 0]);
  assert.deepEqual(next.seats[3].holeCards, ['As', 'Ad']);
  assert.equal(next.seats[3].streetBet, 10);
  assert.equal(nextHost.seats[3].holeCards, null);
  assert.equal(next.seats[3].waitingForNextHand, false);
  assert.equal(next.seats[2].waitingForNextHand, false);
  assert.equal(next.seats[2].inHand, true);
  assert.equal(next.seats[2].streetBet, 0);
  assert.equal(next.seats[2].holeCards, null);
});

test('v0.19 a turn expires into a fold when a call is owed', async (t) => {
  const { host, join } = await startRoom(t, { turnTimeLimitSec: 30, turnTimeLimitMs: 150 });
  const friend = await join({ nickname: 'Guest' });
  host.send({ type: 'start_hand' });
  const started = await host.state((v) => v.phase === 'preflop');
  assert.equal(started.actingSeat, 0);
  assert.equal(started.turnTimeLimitSec, 30);
  assert.ok(Number.isFinite(started.turnDeadlineMs));
  const opposingView = await friend.state((v) => v.phase === 'preflop');
  assert.equal(opposingView.turnDeadlineMs, started.turnDeadlineMs);
  const expired = await host.state((v) => v.phase === 'hand_over');
  assert.equal(expired.seats[0].lastActionType, 'fold');
  assert.equal(expired.settlement.reason, 'fold');
  assert.equal(expired.turnDeadlineMs, null);
  assert.ok(expired.actionLog.some((line) => line.seatIndex === 0 && /超时自动弃牌/.test(line.text)));
});

test('v0.19 a turn expires into a check when nobody owes a bet', async (t) => {
  const { host, join } = await startRoom(t, { turnTimeLimitSec: 30, turnTimeLimitMs: 750 });
  const friend = await join({ nickname: 'Guest', clientUid: 'HL-TIMER1' });
  host.send({ type: 'start_hand' });
  const started = await host.state((v) => v.phase === 'preflop');
  act(host, started.handId, 'call', 'call');
  const next = await host.state((v) => v.actingSeat === 1);
  assert.ok(next.turnDeadlineMs >= started.turnDeadlineMs);
  friend.ws.terminate();
  const offline = await host.state((v) => !v.seats[1].connected);
  assert.equal(offline.turnDeadlineMs, next.turnDeadlineMs);
  const again = await join({ nickname: 'Guest', clientUid: 'HL-TIMER1' });
  assert.equal(again.initial.turnDeadlineMs, next.turnDeadlineMs);
  const expiry = await host.state((v) => v.phase === 'flop');
  assert.equal(expiry.actingSeat, 1);
  assert.equal(expiry.pot, 40);
  assert.equal(expiry.seats[1].folded, false);
  assert.ok(expiry.turnDeadlineMs > next.turnDeadlineMs);
  assert.ok(expiry.actionLog.some((line) => line.seatIndex === 1 && /超时.*过牌/.test(line.text)));
});
