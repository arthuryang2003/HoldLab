'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { stackedDeck } = require('../src/engine/deck');
const { PokerEngine } = require('../src/engine/game');
const { RoomServer } = require('../src/server/roomServer');

const config = { smallBlind: 10, bigBlind: 20, startingStack: 100, allowCoach: false };
const disabledCoach = { available: false, disabledByHost: true };
const headsUpDeck = () => stackedDeck(['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c']);
const threeSeatDeck = () => stackedDeck(['Kc', 'Kd', 'Qc', 'Qd', 'As', 'Ad', '2h', '7c', '9s', 'Jd', '3c']);

function assertBuyIn(seat, { stack, totalBuyIn, rebuyCount, netProfit, needsRebuy }) {
  assert.equal(seat.stack, stack, 'stack');
  assert.equal(seat.totalBuyIn, totalBuyIn, 'total buy-in');
  assert.equal(seat.rebuyCount, rebuyCount, 'rebuy count');
  assert.equal(seat.netProfit, netProfit, 'net profit');
  assert.equal(seat.needsRebuy, needsRebuy, 'needs rebuy');
}

function act(engine, seat, actionType, targetStreetBet) {
  const result = engine.applyAction(seat, {
    handId: engine.handId,
    actionId: `hand-${engine.handId}-seat-${seat}-${actionType}`,
    actionType,
    targetStreetBet
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

test('a busted human sits out until a valid rebuy between hands', () => {
  const engine = new PokerEngine({ ...config, maxSeats: 3 }, { deckFactory: threeSeatDeck });
  engine.addPlayer(0, { nickname: 'Host', isHost: true });
  engine.addPlayer(1, { nickname: 'Friend' });
  engine.addPlayer(2, { nickname: 'Other friend' });

  assert.equal(engine.startHand().ok, true);
  assert.deepEqual(engine.getSeatView(0).coach, disabledCoach);
  act(engine, 0, 'raise', 100);
  act(engine, 1, 'call');
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  act(engine, 2, 'fold');

  const busted = { stack: 0, totalBuyIn: 100, rebuyCount: 0, netProfit: -100, needsRebuy: true };
  assert.equal(engine.phase, 'hand_over');
  assertBuyIn(engine.getSeatView(1).seats[1], busted);

  assert.equal(engine.startHand().ok, true);
  const view = engine.getSeatView(1);
  assert.deepEqual(view.seats.filter((seat) => seat.inHand).map((seat) => seat.seatIndex), [0, 2]);
  assert.equal(view.seats[1].holeCards, null);
  assert.equal(view.seats[1].totalCommitted, 0);
  assert.equal(view.legalActions, null);
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  act(engine, view.actingSeat, 'fold');

  for (const amount of [19, 60.5, '60', 1001]) {
    assert.equal(engine.rebuyPlayer(1, amount).code, 'BAD_AMOUNT');
    assertBuyIn(engine.getSeatView(1).seats[1], busted);
  }
  assert.equal(engine.rebuyPlayer(1, 60).ok, true);
  assertBuyIn(engine.getSeatView(1).seats[1], {
    stack: 60, totalBuyIn: 160, rebuyCount: 1, netProfit: -100, needsRebuy: false
  });
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.getSeatView(1).seats[1].holeCards.length, 2);
});

test('a busted AI automatically buys in for the next hand', () => {
  const engine = new PokerEngine({ ...config, maxSeats: 2 }, { deckFactory: headsUpDeck });
  engine.addPlayer(0, { nickname: 'Host', isHost: true });
  engine.addPlayer(1, { nickname: 'AI', isAI: true });

  assert.equal(engine.startHand().ok, true);
  act(engine, 0, 'raise', 100);
  act(engine, 1, 'call');
  assert.equal(engine.phase, 'hand_over');
  assertBuyIn(engine.getSeatView(0).seats[1], {
    stack: 0, totalBuyIn: 100, rebuyCount: 0, netProfit: -100, needsRebuy: false
  });

  assert.equal(engine.startHand().ok, true);
  const ai = engine.getSeatView(1).seats[1];
  assert.equal(ai.holeCards.length, 2);
  assert.equal(ai.stack + ai.totalCommitted, 100);
  assertBuyIn(ai, {
    stack: 90, totalBuyIn: 200, rebuyCount: 1, netProfit: -110, needsRebuy: false
  });
});


test('plain room codes stay distinct from LAN and token invites', () => {
  const { isRoomCodeOnly } = require('../src/shared/protocol');
  const { parseInvite } = require('../src/server/network');
  assert.equal(isRoomCodeOnly('  ab12cd  '), true);
  for (const input of ['ABC', 'ABCDEFGHIJKLM', '192.168.1.5:37890/AB12CD', 'AB12CD#token']) {
    assert.equal(isRoomCodeOnly(input), false, input);
  }
  assert.deepEqual(parseInvite('wss://example.com:443/ab12cd#token'), {
    host: 'example.com', port: 443, roomCode: 'AB12CD', playerToken: 'token'
  });
});

async function waitUntil(read, label) {
  const deadline = Date.now() + 3000;
  do {
    const match = read();
    if (match) return match;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

class RelayClient {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.messages = [];
    this.ws.on('error', () => {});
    this.ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString('utf8'));
      this.messages.push(message.type === 'forward' ? message.payload : message);
    });
  }

  async connect(roomCode) {
    await once(this.ws, 'open');
    this.ws.send(JSON.stringify({ type: 'join_room', roomCode }));
    await this.receive('relay_ready');
  }

  send(payload) {
    this.ws.send(JSON.stringify({ type: 'forward', payload }));
  }

  receive(type, predicate = () => true) {
    return waitUntil(() => {
      const index = this.messages.findIndex((msg) => msg.type === type && predicate(msg));
      if (index < 0) return null;
      return this.messages.splice(0, index + 1).at(-1);
    }, type);
  }

  async state(predicate) {
    return (await this.receive('state', (msg) => predicate(msg.view))).view;
  }

  close() {
    this.ws.terminate();
  }
}

test('relay clients play, reconnect by room code and player ID, and rebuy', async (t) => {
  const { RelayServer } = require('../src/relay/relayServer');
  const relay = new RelayServer({ port: 0, host: '127.0.0.1' });
  const relayInfo = await relay.start();
  const relayUrl = `ws://127.0.0.1:${relayInfo.port}`;
  const room = new RoomServer({
    ...config, maxSeats: 2, port: 0, host: '127.0.0.1', relayUrl, deckFactory: headsUpDeck
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    try {
      await room.stop();
    } finally {
      await relay.stop();
    }
  });
  const { roomCode, hostKey } = await room.start();
  await waitUntil(() => room.getInfo().relayConnected, 'room registration');

  async function connect(playerId, nickname, hostCredentials = {}) {
    const client = new RelayClient(relayUrl);
    clients.push(client);
    await client.connect(roomCode);
    client.send({ type: 'join', roomCode, playerId, nickname, ...hostCredentials });
    return client;
  }

  const host = await connect('host-id', 'Host', { hostKey });
  const hostWelcome = await host.receive('welcome');
  assert.equal(hostWelcome.isHost, true);
  assert.equal(hostWelcome.seatIndex, 0);
  assert.equal(hostWelcome.playerId, 'host-id');
  assert.equal(hostWelcome.allowCoach, false);

  const guest = await connect('friend-id', 'Friend');
  const guestWelcome = await guest.receive('welcome');
  assert.equal(guestWelcome.roomCode, roomCode);
  assert.equal(guestWelcome.playerId, 'friend-id');
  assert.equal(guestWelcome.seatIndex, 1);
  assert.equal(guestWelcome.allowCoach, false);
  assert.equal(guestWelcome.reconnected, false);

  const duplicate = await connect('friend-id', 'Duplicate');
  assert.equal((await duplicate.receive('error')).code, 'PLAYER_ID_IN_USE');

  host.send({ type: 'start_hand' });
  const firstHost = await host.state((view) => view.phase === 'preflop');
  const firstGuest = await guest.state((view) => view.phase === 'preflop');
  assert.deepEqual(firstHost.coach, disabledCoach);
  assert.deepEqual(firstGuest.coach, disabledCoach);
  assert.equal(firstGuest.relayUrl, relayUrl);
  assert.equal(firstGuest.relayConnected, true);
  assert.equal(firstGuest.relayError, null);
  assert.equal(firstHost.pot, 30);
  assert.equal(firstGuest.pot, firstHost.pot);
  assert.deepEqual(firstGuest.board, firstHost.board);
  assert.deepEqual(firstHost.seats[0].holeCards, ['As', 'Ad']);
  assert.equal(firstHost.seats[1].holeCards, null);
  assert.deepEqual(firstGuest.seats[1].holeCards, ['Kc', 'Kd']);
  assert.equal(firstGuest.seats[0].holeCards, null);

  host.send({ type: 'action', handId: 1, actionId: 'host-raise-40', actionType: 'raise', targetStreetBet: 40 });
  const before = await guest.state((view) => view.pot === 60);
  guest.close();
  await host.state((view) => view.seats[1]?.connected === false);

  const reconnected = await connect('friend-id', 'Friend');
  const welcome = await reconnected.receive('welcome');
  assert.equal(welcome.reconnected, true);
  assert.equal(welcome.seatIndex, guestWelcome.seatIndex);
  assert.equal(welcome.playerId, guestWelcome.playerId);
  const restored = await reconnected.state((view) => view.handId === 1);
  assert.equal(restored.viewerSeat, 1);
  assert.deepEqual(restored.seats[1], before.seats[1]);
  assert.deepEqual(restored.legalActions, before.legalActions);
  assert.equal(restored.seats[0].holeCards, null);
  assert.equal(restored.pot, before.pot);

  reconnected.send({ type: 'action', handId: 1, actionId: 'friend-raise-100', actionType: 'raise', targetStreetBet: 100 });
  await host.state((view) => view.pot === 140);
  host.send({ type: 'action', handId: 1, actionId: 'host-call', actionType: 'call' });
  const hostResult = await host.state((view) => view.phase === 'hand_over');
  const guestResult = await reconnected.state((view) => view.phase === 'hand_over');
  assert.equal(hostResult.settlement.reason, 'showdown');
  assert.equal(hostResult.seats[0].stack, 200);
  assert.deepEqual(guestResult.board, hostResult.board);
  assertBuyIn(guestResult.seats[1], {
    stack: 0, totalBuyIn: 100, rebuyCount: 0, netProfit: -100, needsRebuy: true
  });

  reconnected.send({ type: 'rebuy', amount: 19 });
  assert.equal((await reconnected.receive('error')).code, 'BAD_AMOUNT');
  reconnected.send({ type: 'rebuy', amount: 60 });
  const hostRebuy = await host.state((view) => view.seats[1].rebuyCount === 1);
  const guestRebuy = await reconnected.state((view) => view.seats[1].rebuyCount === 1);
  for (const result of [hostRebuy, guestRebuy]) {
    assertBuyIn(result.seats[1], {
      stack: 60, totalBuyIn: 160, rebuyCount: 1, netProfit: -100, needsRebuy: false
    });
  }
  reconnected.send({ type: 'rebuy', amount: 60 });
  assert.equal((await reconnected.receive('error')).code, 'CANNOT_REBUY');

  reconnected.close();
  await host.state((view) => view.seats[1]?.connected === false);
  const afterRebuy = await connect('friend-id', 'Friend');
  assert.equal((await afterRebuy.receive('welcome')).reconnected, true);
  const afterRebuyView = await afterRebuy.state((view) => view.phase === 'hand_over');
  assert.deepEqual(afterRebuyView.seats[1], guestRebuy.seats[1]);
});
