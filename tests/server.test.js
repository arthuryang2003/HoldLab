'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const network = require('../src/server/network');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const FULL_DECK = [];
for (const r of RANKS) for (const s of SUITS) FULL_DECK.push(r + s);

// Button (seat0 in hand 1) gets As Ad, big blind gets Kc Kd.
const TOP = ['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c'];
function fixedDeck() {
  return TOP.concat(FULL_DECK.filter((c) => !TOP.includes(c)));
}

class Client {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.cursor = 0;
    this.waiters = [];
    this.closed = false;
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('message', (data) => {
        this.messages.push(JSON.parse(data.toString('utf8')));
        this._check();
      });
      this.ws.on('close', () => { this.closed = true; });
      this.ws.once('open', () => resolve(this));
      this.ws.once('error', reject);
    });
  }

  send(msg) {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  /** Wait for the next message (after the cursor) matching pred; advances the cursor past it. */
  waitFor(pred, label = 'message', timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve, reject };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`timeout waiting for ${label}; got: ${JSON.stringify(this.messages.slice(this.cursor).map((m) => m.type + (m.code ? ':' + m.code : '')))}`));
      }, timeoutMs);
      this.waiters.push(waiter);
      this._check();
    });
  }

  waitState(pred = () => true, label = 'state') {
    return this.waitFor((m) => m.type === 'state' && pred(m.view), label).then((m) => m.view);
  }

  waitError(code) {
    return this.waitFor((m) => m.type === 'error' && m.code === code, `error ${code}`);
  }

  _check() {
    for (const w of [...this.waiters]) {
      for (let i = this.cursor; i < this.messages.length; i += 1) {
        if (w.pred(this.messages[i])) {
          this.cursor = i + 1;
          clearTimeout(w.timer);
          this.waiters = this.waiters.filter((x) => x !== w);
          w.resolve(this.messages[i]);
          break;
        }
      }
    }
  }

  close() {
    if (this.ws && this.ws.readyState <= 1) this.ws.terminate();
  }
}

async function setupRoom(t) {
  const { RoomServer } = require('../src/server/roomServer');
  const room = new RoomServer({ port: 0, host: '127.0.0.1', smallBlind: 10, bigBlind: 20, startingStack: 2000, aiDelayMs: 0, handOverCooldownMs: 100, deckFactory: () => fixedDeck() });
  const info = await room.start();
  const clients = [];
  const connect = async () => {
    const c = await new Client(info.localUrl).open();
    clients.push(c);
    return c;
  };
  t.after(async () => {
    for (const c of clients) c.close();
    await room.stop();
  });

  const host = await connect();
  host.send({ type: 'join', nickname: '房主', hostKey: info.hostKey });
  const hostWelcome = await host.waitFor((m) => m.type === 'welcome', 'host welcome');
  await host.waitState();

  const friend = await connect();
  friend.send({ type: 'join', nickname: '好友', roomCode: info.roomCode.toLowerCase() });
  const friendWelcome = await friend.waitFor((m) => m.type === 'welcome', 'friend welcome');
  await friend.waitState();
  await host.waitState((v) => v.seats[1] !== null, 'host sees friend');
  return { room, info, host, friend, hostWelcome, friendWelcome, connect };
}

async function startHand(host, friend, handId = 1) {
  if (handId === 1) host.send({ type: 'start_hand' });
  const hv = await host.waitState((v) => v.handId === handId && v.phase === 'preflop', `host hand ${handId}`);
  const fv = await friend.waitState((v) => v.handId === handId && v.phase === 'preflop', `friend hand ${handId}`);
  return { hv, fv };
}

test('network: invite format and parseInvite', () => {
  assert.equal(network.formatInviteText('192.168.1.5', 37890, 'AB12CD'), '192.168.1.5:37890/AB12CD');
  assert.equal(network.formatReconnectText('192.168.1.5', 37890, 'AB12CD', 'tok-1'), '192.168.1.5:37890/AB12CD#tok-1');
  assert.deepEqual(network.parseInvite('192.168.1.5:37890/AB12CD'), { host: '192.168.1.5', port: 37890, roomCode: 'AB12CD', playerToken: null });
  assert.deepEqual(network.parseInvite('  192.168.1.5:37890/ab12cd#abc-123 '), { host: '192.168.1.5', port: 37890, roomCode: 'AB12CD', playerToken: 'abc-123' });
  assert.deepEqual(network.parseInvite('ws://10.0.0.2:40000'), { host: '10.0.0.2', port: 40000, roomCode: null, playerToken: null });
  assert.equal(network.parseInvite('garbage'), null);
  assert.equal(network.parseInvite('1.2.3.4:99999/AB'), null);
  assert.equal(network.parseInvite(''), null);
  const code = network.generateRoomCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.match(network.getPrimaryLanAddress(), /^\d+\.\d+\.\d+\.\d+$/);
});

test('room info shape', async (t) => {
  const { info } = await setupRoom(t);
  assert.ok(info.port > 0);
  assert.match(info.roomCode, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.ok(info.hostKey.length >= 16);
  assert.equal(info.inviteText, `${info.inviteAddress}/${info.roomCode}`);
  assert.ok(info.inviteAddress.endsWith(`:${info.port}`));
  assert.equal(info.localUrl, `ws://127.0.0.1:${info.port}`);
  assert.ok(Array.isArray(info.lanAddresses));
});

test('port in use falls back to next port', async () => {
  const { RoomServer } = require('../src/server/roomServer');
  const a = new RoomServer({ port: 0, host: '127.0.0.1' });
  const ia = await a.start();
  const b = new RoomServer({ port: ia.port, host: '127.0.0.1' });
  try {
    const ib = await b.start();
    assert.ok(ib.port > ia.port && ib.port <= ia.port + 10);
  } finally {
    await b.stop();
    await a.stop();
  }
});

test('join: seats, bad room code, room full, not host, bad message, ping', async (t) => {
  const { host, friend, hostWelcome, friendWelcome, connect } = await setupRoom(t);
  assert.equal(hostWelcome.seatIndex, 0);
  assert.equal(hostWelcome.isHost, true);
  assert.equal(hostWelcome.reconnected, false);
  assert.equal(friendWelcome.seatIndex, 1);
  assert.equal(friendWelcome.isHost, false);
  assert.ok(friendWelcome.playerToken && friendWelcome.playerToken !== hostWelcome.playerToken);

  const bad = await connect();
  bad.send({ type: 'join', nickname: 'x', roomCode: 'WRONG1' });
  await bad.waitError('BAD_ROOM_CODE');

  const third = await connect();
  third.send({ type: 'join', nickname: 'y', roomCode: friendWelcome.roomCode });
  await third.waitError('ROOM_FULL');

  third.send({ type: 'start_hand' });
  await third.waitError('NOT_JOINED');

  friend.send({ type: 'start_hand' });
  await friend.waitError('NOT_HOST');

  friend.send('{not json');
  await friend.waitError('BAD_MESSAGE');

  friend.send({ type: 'ping' });
  await friend.waitFor((m) => m.type === 'pong', 'pong');

  // Host still can start.
  await startHand(host, friend);
});

test('start hand: shared public state, private hole cards', async (t) => {
  const { host, friend } = await setupRoom(t);
  const { hv, fv } = await startHand(host, friend);
  for (const k of ['handId', 'phase', 'pot', 'buttonSeat', 'actingSeat', 'currentBet']) {
    assert.deepEqual(hv[k], fv[k], k);
  }
  assert.deepEqual(hv.board, fv.board);
  assert.equal(hv.pot, 30);
  assert.equal(hv.viewerSeat, 0);
  assert.equal(fv.viewerSeat, 1);
  assert.deepEqual([...hv.seats[0].holeCards].sort(), ['Ad', 'As']);
  assert.equal(hv.seats[1].holeCards, null);
  assert.deepEqual([...fv.seats[1].holeCards].sort(), ['Kc', 'Kd']);
  assert.equal(fv.seats[0].holeCards, null);
  assert.ok(hv.legalActions, 'button acts first preflop');
  assert.equal(fv.legalActions, null);
  assert.ok(hv.roomCode && hv.inviteText);
});

test('nine-seat room fills, deals private cards and reconnects seat 8 after a call', async (t) => {
  const { RoomServer } = require('../src/server/roomServer');
  const room = new RoomServer({ port: 0, host: '127.0.0.1', maxSeats: 9, allowCoach: false, deckFactory: fixedDeck });
  const info = await room.start();
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await room.stop();
  });
  async function join(fields) {
    const client = await new Client(info.localUrl).open();
    clients.push(client);
    client.send({ type: 'join', roomCode: info.roomCode, ...fields });
    return client;
  }

  let lastWelcome;
  for (let seatIndex = 0; seatIndex < 9; seatIndex += 1) {
    const client = await join({ nickname: `Seat ${seatIndex}`, hostKey: seatIndex === 0 ? info.hostKey : undefined });
    lastWelcome = await client.waitFor((message) => message.type === 'welcome');
    assert.equal(lastWelcome.seatIndex, seatIndex);
  }
  const extra = await join({ nickname: 'Extra' });
  await extra.waitError('ROOM_FULL');

  const [host] = clients;
  host.send({ type: 'start_hand' });
  const [initial] = await Promise.all(clients.slice(0, 9).map(async (client, seatIndex) => {
    const view = await client.waitState((state) => state.phase === 'preflop');
    assert.equal(view.config.maxSeats, 9);
    assert.equal(view.viewerSeat, seatIndex);
    assert.equal(view.seats[seatIndex].holeCards.length, 2);
    assert.equal(view.seats.filter((player) => player.holeCards !== null).length, 1);
    return view;
  }));
  assert.equal(initial.actingSeat, 3);

  for (let seatIndex = 3; seatIndex <= 8; seatIndex += 1) {
    clients[seatIndex].send({ type: 'action', handId: 1, actionId: `call-${seatIndex}`, actionType: 'call' });
    const next = (seatIndex + 1) % 9;
    await host.waitState((view) => view.actingSeat === next);
  }

  clients[8].close();
  await host.waitState((view) => view.seats[8].connected === false);
  const rejoined = await join({ playerToken: lastWelcome.playerToken });
  const welcome = await rejoined.waitFor((message) => message.type === 'welcome');
  assert.equal(welcome.reconnected, true);
  assert.equal(welcome.seatIndex, 8);
  const view = await rejoined.waitState();
  assert.equal(view.actingSeat, 0);
  assert.equal(view.seats[8].streetBet, 20);
  assert.equal(view.pot, 150);
  assert.equal(view.seats.filter((player) => player.holeCards !== null).length, 1);

  let state = await host.waitState((latest) => latest.seats[8].connected);
  for (let turns = 0; turns < 30 && state.phase !== 'hand_over'; turns += 1) {
    const acting = state.actingSeat;
    const client = acting === 8 ? rejoined : clients[acting];
    const actionType = state.seats[acting].streetBet < state.currentBet ? 'call' : 'check';
    const priorActions = state.handActions.length;
    client.send({ type: 'action', handId: 1, actionId: `finish-${turns}`, actionType });
    state = await host.waitState((latest) => latest.handActions.length > priorActions);
  }
  assert.equal(state.phase, 'hand_over');
  assert.equal(state.settlement.showdown.length, 9);
  assert.equal(state.pot, 180);
  const remote = await rejoined.waitState((latest) => latest.phase === 'hand_over');
  assert.deepEqual(remote.board, state.board);
  assert.deepEqual(remote.settlement, state.settlement);
});

test('cross-module example: raise to 40, re-raise to 80', async (t) => {
  const { host, friend } = await setupRoom(t);
  await startHand(host, friend);
  host.send({ type: 'action', handId: 1, actionId: 'h-1', actionType: 'raise', targetStreetBet: 40 });
  const f1 = await friend.waitState((v) => v.pot === 60, 'friend after raise 40');
  assert.equal(f1.legalActions.myStreetBet, 20);
  assert.ok(f1.legalActions.minTargetStreetBet <= 80);

  friend.send({ type: 'action', handId: 1, actionId: 'f-1', actionType: 'raise', targetStreetBet: 80 });
  const hv = await host.waitState((v) => v.pot === 120, 'host after raise 80');
  const fv = await friend.waitState((v) => v.pot === 120, 'friend after raise 80');
  for (const v of [hv, fv]) {
    assert.equal(v.seats[1].stack, 1920);
    assert.equal(v.seats[1].streetBet, 80);
    assert.equal(v.seats[0].stack, 1960);
    assert.equal(v.pot, 120);
    assert.equal(v.actingSeat, 0);
  }

  // Not your turn.
  friend.send({ type: 'action', handId: 1, actionId: 'f-2', actionType: 'call' });
  await friend.waitError('NOT_YOUR_TURN');
});

test('reconnect: same seat, same state, no double charge', async (t) => {
  const { info, host, friend, friendWelcome, connect } = await setupRoom(t);
  const { fv: before } = await startHand(host, friend);
  host.send({ type: 'action', handId: 1, actionId: 'h-1', actionType: 'raise', targetStreetBet: 40 });
  await friend.waitState((v) => v.pot === 60);

  // Friend confirms raise to 80 and drops immediately.
  friend.send({ type: 'action', handId: 1, actionId: 'f-raise-80', actionType: 'raise', targetStreetBet: 80 });
  friend.ws.terminate();

  const offline = await host.waitState((v) => v.pot === 120 && v.seats[1].connected === false, 'host sees friend offline');
  assert.equal(offline.seats[1].stack, 1920);

  const again = await connect();
  again.send({ type: 'join', nickname: '好友', roomCode: 'IGNORED', playerToken: friendWelcome.playerToken });
  const w = await again.waitFor((m) => m.type === 'welcome', 'reconnect welcome');
  assert.equal(w.seatIndex, 1);
  assert.equal(w.reconnected, true);
  assert.equal(w.playerToken, friendWelcome.playerToken);
  assert.equal(w.roomCode, info.roomCode);
  const rv = await again.waitState();
  assert.equal(rv.seats[1].stack, 1920);
  assert.equal(rv.pot, 120);
  assert.deepEqual(rv.seats[1].holeCards, before.seats[1].holeCards);
  assert.equal(rv.seats[1].connected, true);

  const online = await host.waitState((v) => v.seats[1].connected === true, 'host sees friend online');
  assert.equal(online.pot, 120);

  // Resend the same actionId: duplicate -> state resent, no double charge, no error.
  again.send({ type: 'action', handId: 1, actionId: 'f-raise-80', actionType: 'raise', targetStreetBet: 80 });
  const dv = await again.waitFor((m) => m.type === 'state' || m.type === 'error', 'duplicate reply');
  assert.equal(dv.type, 'state', JSON.stringify(dv));
  assert.equal(dv.view.seats[1].stack, 1920);
  assert.equal(dv.view.pot, 120);

  // Second connection with the same token replaces the first.
  const third = await connect();
  third.send({ type: 'join', nickname: '好友', playerToken: friendWelcome.playerToken });
  const w3 = await third.waitFor((m) => m.type === 'welcome');
  assert.equal(w3.seatIndex, 1);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(again.closed, true, 'old socket closed after replacement');
  const hv = host.messages.filter((m) => m.type === 'state').pop().view;
  assert.equal(hv.seats[1].connected, true);
});

test('hand over by fold, then next hand', async (t) => {
  const { host, friend } = await setupRoom(t);
  await startHand(host, friend);
  host.send({ type: 'start_hand' });
  await host.waitError('CANNOT_START');

  host.send({ type: 'action', handId: 1, actionId: 'h-fold', actionType: 'fold' });
  const hv = await host.waitState((v) => v.phase === 'hand_over', 'host hand_over');
  const fv = await friend.waitState((v) => v.phase === 'hand_over', 'friend hand_over');
  for (const v of [hv, fv]) {
    assert.ok(v.settlement);
    assert.equal(v.settlement.reason, 'fold');
    assert.equal(v.settlement.handId, 1);
    assert.equal(v.seats[0].stack, 1990);
    assert.equal(v.seats[1].stack, 2010);
  }
  assert.equal(fv.seats[0].holeCards, null, 'no reveal on fold');

  // Stale handId after hand ends.
  friend.send({ type: 'action', handId: 1, actionId: 'f-late', actionType: 'check' });
  await friend.waitFor((m) => m.type === 'error', 'late action error');

  const { hv: h2, fv: f2 } = await startHand(host, friend, 2);
  assert.equal(h2.handId, 2);
  assert.equal(f2.handId, 2);
  assert.equal(h2.buttonSeat, 1);
  assert.equal(h2.seats[0].holeCards.length, 2);
  assert.equal(h2.seats[1].holeCards, null);
  assert.equal(f2.seats[0].holeCards, null);
  assert.equal(f2.seats[1].holeCards.length, 2);
});
