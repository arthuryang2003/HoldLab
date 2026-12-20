'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { applyDeskSettings, flushDeskSettings } = require('../src/games/poker/deskSettings');
const { PokerFloorTable } = require('../src/games/poker/floorTable');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { describeSettlementWinners } = require('../src/games/poker/client/logic');
const { RoomServer } = require('../src/server/roomServer');
const { CLIENT_MSG: C, SERVER_MSG: S, PHASES, MAX_SEATS, CLUB_LAYOUT } = require('../src/shared/protocol');

const rules = (maxSeats, allowCoach = false) => ({ maxSeats, allowCoach });
const player = uid => ({ clientUid: uid, nickname: uid });
const testDeck = () => stackedDeck(['As', 'Kd', 'Qc', 'Jd', '3s', '4h', '8c', '9d', 'Ts']);

function act(engine, actionType, actionId = actionType) {
  const result = engine.applyAction(engine.actingSeat, { handId: engine.handId, actionType, actionId });
  assert.equal(result.ok, true, result.message);
}

test('resizing drops only excess AI and preserves identity, reserve, ledger and original settlement', () => {
  const desk = new PokerFloorTable(() => {}, { opts: { allowCoach: false }, aiDelayMs: 60_000 });
  desk.enter(player('low'), 1);
  desk.enter(player('high'), 5);
  for (const seat of [0, 2, 3, 4]) assert.equal(desk.addAi(seat), true);
  const { engine } = desk;
  engine.deckFactory = testDeck;
  const high = engine.seats[5], low = engine.seats[1], keptAi = engine.seats[0];
  high.totalBuyIn = 3700;
  high.rebuyCount = 2;
  desk.setConnected('high', false);
  engine.buttonSeat = 3;
  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.buttonSeat, 4);
  for (let i = 0; i < 6; i++) act(engine, engine.actingSeat === 4 ? 'call' : 'fold', `action-${i}`);
  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.ok(engine.settlement.payouts[4] > 0);
  const history = engine.exportSnapshot();

  assert.equal(applyDeskSettings(desk, null, rules(3)).status, 'applied');
  assert.equal(desk.engine, engine);
  assert.deepEqual(desk.seats, [null, 'low', 'high']);
  assert.equal(engine.seats[0], keptAi);
  assert.equal(engine.seats[1], low);
  assert.equal(engine.seats[2], high);
  assert.equal(high.connected, false);
  assert.equal(high.totalBuyIn, 3700);
  assert.equal(high.rebuyCount, 2);
  assert.equal(high.stats.handsPlayed, 1);
  assert.deepEqual(engine.settlement, history.settlement);
  assert.deepEqual(engine.actionLog, history.actionLog);
  const view = desk.view('low', true).view;
  const winner = describeSettlementWinners(view)[0];
  assert.equal(winner.seatIndex, MAX_SEATS + 4);
  assert.equal(winner.name, '陪练 5');
  assert.ok(view.seats.every((p, i) => i === 1 || p.holeCards === null));
  assert.deepEqual(new PokerEngine({}, { snapshot: engine.exportSnapshot() }).getSeatView(1).settlement, view.settlement);

  assert.equal(applyDeskSettings(desk, null, rules(6)).status, 'applied');
  assert.deepEqual(desk.seats, [null, 'low', 'high', null, null, null]);
  assert.equal(desk.occupied, 3);
  desk.setConnected('high', true);
  assert.equal(engine.startHand().ok, true);
  // The removed button sat at 4. The first clockwise survivor was the old seat 5.
  assert.equal(engine.buttonSeat, 2);
  assert.equal(engine.sbSeat, 0);
  assert.equal(engine.bbSeat, 1);
  desk.reset();
});

test('invalid capacity and a started SNG reject without partial changes; queued shrink revalidates', () => {
  const desk = new PokerFloorTable(() => {}, { opts: { allowCoach: false } });
  desk.enter(player('first'), 1);
  desk.enter(player('second'), 5);
  assert.equal(applyDeskSettings(desk, null, rules(1)).status, 'rejected');
  assert.equal(applyDeskSettings(desk, null, rules(MAX_SEATS + 1)).status, 'rejected');
  assert.equal(applyDeskSettings(desk, null, { maxSeats: 3 }).status, 'rejected');
  for (const phase of ['running', 'finished']) {
    desk.sng = { state: { phase } };
    assert.equal(applyDeskSettings(desk, null, rules(3, true)).status, 'rejected');
    assert.equal(desk.config.allowCoach, false);
  }
  desk.sng = { state: { phase: 'waiting' } };
  assert.equal(applyDeskSettings(desk, null, rules(3)).ok, true);
  assert.equal(applyDeskSettings(desk, null, rules(6)).ok, true);
  assert.equal(desk.engine.startHand().ok, true);
  assert.equal(applyDeskSettings(desk, null, rules(2, true)).status, 'queued');
  assert.equal(flushDeskSettings(desk, null), null);
  // A late-arriving joined reservation must never be dropped to fulfill the queue.
  desk.engine.addPlayer(4, player('reserved'));
  desk.engine.setPlayerConnected(4, false);
  desk.members.set('reserved', 4);
  act(desk.engine, 'fold');
  assert.equal(flushDeskSettings(desk, null).status, 'rejected');
  assert.equal(desk.config.maxSeats, 6);
  assert.equal(desk.config.allowCoach, false);
  assert.equal(desk.pendingDeskSettings, null);
  assert.equal(desk.members.get('reserved'), 4);
  desk.reset();
});

test('floor poker end resets a session only for managers and keeps players and desk settings', t => {
  const desk = new PokerFloorTable(() => {}, { opts: { allowCoach: false }, aiDelayMs: 60_000 });
  t.after(() => desk.reset());
  desk.enter(player('host'), 1);
  desk.enter(player('friend'), 5);
  desk.addAi(0);
  desk.setConnected('friend', false);
  desk.handle('host', { type: C.SET_DEALER, dealerAvatar: 'miku' }, true);
  desk.handle('host', { type: C.SET_SETTLEMENT_TIMES, foldMs: 5500, showdownMs: 6000 }, true);
  const settings = { ...desk.config }, timing = { ...desk.settlementTimes };
  const participants = desk.engine.seats.map(p => p?.playerId ?? null);
  const hand = desk.engine;
  assert.equal(desk.handle('host', { type: C.START_HAND }, true), true);
  const { handId } = hand;
  hand.seats[5].totalBuyIn += 120;
  hand.seats[5].rebuyCount = 1;
  assert.ok(desk.timer);
  assert.equal(applyDeskSettings(desk, null, rules(3)).status, 'queued');
  assert.equal(desk.handle('friend', { type: C.END_GAME }, false), false);
  assert.equal(desk.engine, hand);
  assert.equal(desk.phase, 'playing');
  assert.ok(desk.pendingDeskSettings);

  assert.equal(desk.handle('host', { type: C.END_GAME }, true), true);
  assert.equal(desk.phase, PHASES.WAITING);
  assert.equal(desk.pendingDeskSettings, null);
  assert.equal(desk.timer, null);
  assert.equal(desk.deadline, null);
  assert.equal(desk.cooldown, 0);
  assert.deepEqual(desk.config, settings);
  assert.deepEqual(desk.settlementTimes, timing);
  assert.deepEqual(desk.engine.seats.map(p => p?.playerId ?? null), participants);
  assert.deepEqual([...desk.members], [['host', 1], ['friend', 5]]);
  assert.equal(desk.engine.seats[5].connected, false);
  assert.equal(desk.engine.seats[5].stack, settings.startingStack);
  assert.equal(desk.engine.seats[5].totalBuyIn, settings.startingStack);
  assert.equal(desk.engine.seats[5].rebuyCount, 0);
  assert.equal(desk.engine.seats[5].stats.handsPlayed, 0);
  assert.equal(desk.engine.seats[5].holeCards, null);
  assert.deepEqual(desk.engine.actionLog, []);
  assert.equal(desk.engine.potTotal(), 0);
  assert.equal(desk.handle('host', { type: C.START_HAND }, true), true);
  assert.equal(desk.engine.handId, handId + 1);
  assert.equal(desk.handle('host', { type: C.ACTION, handId, actionId: 'stale', actionType: 'fold' }, true), false);
});

async function connect(t, info, uid, auth = {}) {
  const ws = new WebSocket(info.localUrl);
  const messages = [];
  ws.on('message', data => messages.push(JSON.parse(data)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = (type, args) => ws.send(JSON.stringify({ type, ...args }));
  async function next(type, check = () => true, from = 0) {
    const signal = AbortSignal.timeout(3500);
    for (;;) {
      const match = messages.slice(from).find(m => m.type === type && check(m));
      if (match) return match;
      try {
        await once(ws, 'message', { signal });
      } catch (cause) {
        const recent = messages.filter(m => m.type === type || m.type === S.ERROR || m.type === S.FLOOR_NOTICE).slice(-4)
          .map(m => [m.type, m.phase ?? m.view?.phase, m.floorId ?? m.floor, m.view?.viewerSeat, m.message]);
        throw new Error(`${uid} waiting for ${type}; recent: ${JSON.stringify(recent)}`, { cause });
      }
    }
  }
  send(C.JOIN, { roomCode: info.roomCode, ...player(uid), walk: true, ...auth });
  return { uid, ws, send, next, messages, welcome: await next(S.WELCOME) };
}

function locate(walk, uid, x, z) {
  const actor = [...walk.actors.values()].find(p => p.clientUid === uid);
  assert.ok(actor, `${uid} should be walking on floor ${walk.floor}`);
  Object.assign(actor, { x, z, y: 0, dx: 0, dz: 0, expires: 0 });
  return actor;
}

for (const mode of ['cash', 'sng']) {
  test(`real WebSockets: a clubhouse ${mode} floor waits until the next hand to deal a friend and AI`, async t => {
    const room = new RoomServer({ host: '127.0.0.1', port: 0, disableLanDiscovery: true,
      startGame: 'empty', walkEnabled: true, allowCoach: false, handOverCooldownMs: 200 });
    const info = await room.start();
    t.after(() => room.stop());
    const host = await connect(t, info, 'host', { hostKey: info.hostKey });
    const friend = await connect(t, info, 'friend');
    const late = await connect(t, info, 'late');
    const floorId = 1;
    host.send(C.FLOOR_ASSIGN, { floorId, game: 'poker' });
    await host.next(S.FLOOR_STATE, m => m.floor === floorId && m.game === 'poker' && !m.basePoker);
    const { table, walk } = room.social.floors.get(floorId);
    const see = async (client, check) => (await client.next(S.STATE, m => m.floorId === floorId && check(m.view))).view;
    const take = (client, seatIndex) => {
      const chair = walk.seats[seatIndex];
      locate(walk, client.uid, chair.x, chair.z);
      client.send(C.TAKE_SEAT, { floorId, seatIndex });
      return see(client, v => v.viewerSeat === seatIndex);
    };
    await take(host, 0);
    await take(friend, 1);
    if (mode === 'sng') {
      host.send(C.CONFIGURE_GAME, { floorId, config: { mode, bigBlind: 20, startingStack: 2000, sng: { allowLateJoin: true } } });
      await see(host, v => v.config.sng?.allowLateJoin === true);
    }
    table.engine.deckFactory = testDeck;
    host.send(C.START_HAND, { floorId });
    const started = await see(host, v => v.phase === PHASES.PREFLOP);
    assert.equal(started.canAddAI, true);
    host.send(C.ACTION, { floorId, handId: started.handId, actionType: 'call', actionId: 'first-call' });
    const before = await see(friend, v => v.handId === started.handId && v.actingSeat === 1);
    assert.equal(before.seats[1].streetBet, 20);
    const raise = { floorId, handId: started.handId, actionType: 'raise', actionId: 'raise-80', targetStreetBet: 80 };
    friend.send(C.ACTION, raise);
    friend.send(C.ACTION, raise);
    const first = await see(host, v => v.handId === started.handId && v.currentBet === 80);
    assert.equal(first.seats[1].stack, before.seats[1].stack - 60);
    assert.equal(first.pot, 100);
    const lateView = await take(late, 2);
    assert.equal(lateView.seats[2].waitingForNextHand, true);
    assert.equal(lateView.legalActions, null);
    assert.ok(lateView.seats.every(seat => seat?.holeCards == null));
    assert.equal(lateView.pot, first.pot);
    assert.equal(lateView.actingSeat, first.actingSeat);
    late.send(C.PEEK_CARDS, { floorId, seatIndex: 0, handId: first.handId });
    assert.equal((await late.next(S.PEEK_CARDS, m => m.floorId === floorId)).cards, null);

    host.send(C.ADD_AI, { floorId, seatIndex: 3 });
    const shown = await see(friend, v => v.seats[3]?.waitingForNextHand);
    assert.ok(shown.seats[2].waitingForNextHand);
    assert.ok(shown.seats[3].isAI);
    assert.equal(shown.seats[3].streetBet, 0);
    assert.equal(shown.actingSeat, first.actingSeat);
    assert.equal(shown.pot, first.pot);
    assert.equal(shown.canAddAI, false);
    if (mode === 'sng') assert.deepEqual(shown.sng.rows.map(row => row.entriesUsed), [1,1,1,1]);
    host.send(C.ACTION, { floorId, handId: first.handId, actionType: 'fold', actionId: 'first-fold' });
    const settled = await see(late, v => v.handId === first.handId && v.phase === PHASES.HAND_OVER);
    assert.deepEqual(settled.settlement.netChange, { 0: -20, 1: 20 });
    const next = await see(late, v => v.handId === first.handId + 1);
    assert.deepEqual(next.seats[2].holeCards, ['As', 'Kd']);
    assert.equal(next.seats[2].waitingForNextHand, false);
    assert.equal(next.seats[3].inHand, true);
    assert.equal(next.seats[3].holeCards, null);
    assert.equal(next.seats[3].waitingForNextHand, false);
    assert.equal(next.pot, 30);
  });
}

test('real WebSockets: a clubhouse SNG can close late registration without blocking a returning player', async t => {
  const room = new RoomServer({ host: '127.0.0.1', port: 0, disableLanDiscovery: true,
    startGame: 'empty', walkEnabled: true, allowCoach: false });
  const info = await room.start();
  t.after(() => room.stop());
  const host = await connect(t, info, 'host', { hostKey: info.hostKey });
  const manager = await connect(t, info, 'manager');
  const late = await connect(t, info, 'late');
  const floorId = 1;
  host.send(C.FLOOR_ASSIGN, { floorId, game: 'poker' });
  await host.next(S.FLOOR_STATE, m => m.floor === floorId && m.game === 'poker');
  const { table, walk } = room.social.floors.get(floorId);
  const see = async (client, check, from) => (await client.next(S.STATE, m => m.floorId === floorId && check(m.view), from)).view;
  const walkTo = (client, index) => locate(walk, client.uid, walk.seats[index].x, walk.seats[index].z);
  const take = (client, seatIndex) => {
    walkTo(client, seatIndex);
    const from = client.messages.length;
    client.send(C.TAKE_SEAT, { floorId, seatIndex });
    return see(client, v => v.viewerSeat === seatIndex, from);
  };
  // The first seated guest becomes table owner without becoming the room host.
  await take(manager, 0);
  const owner = await see(manager, v => v.viewerSeat === 0 && v.canManageTable);
  assert.equal(owner.isHost, false);
  assert.equal(owner.canAddAI, true);
  await take(host, 1);
  manager.send(C.CONFIGURE_GAME, { floorId, config: { mode: 'sng', bigBlind: 20,
    startingStack: 1000, sng: { allowLateJoin: false } }, start: true });
  const active = await see(manager, v => v.sng?.phase === 'running');
  assert.equal(active.canAddAI, false);
  assert.equal(active.sng.allowLateJoin, false);
  assert.deepEqual((await see(late, v => v.handId === 1)).joinSeats, []);

  assert.equal(walk.near(walkTo(late, 2)), null);
  late.send(C.TAKE_SEAT, { floorId, seatIndex: 2 });
  await late.next(S.FLOOR_NOTICE, m => /入座/.test(m.message));
  manager.send(C.ADD_AI, { floorId, seatIndex: 3 });
  await manager.next(S.FLOOR_NOTICE, m => /关闭迟到报名/.test(m.message));
  assert.deepEqual(table.engine.seats.slice(2,4), [null,null]);
  manager.send(C.STAND_UP, { floorId });
  const stood = await see(manager, v => v.viewerSeat === null && v.returnSeat === 0);
  assert.equal(stood.canAddAI, false);
  const returned = await take(manager, 0);
  assert.equal(returned.sng.rows.find(row => row.isSelf).entriesUsed, 1);
});

for (const upstairs of [false, true]) {
  test(`real WebSockets: ${upstairs ? 'upstairs' : 'base'} 6 → 3 → 6 after the 20-to-80 raise, without leaving the table`, async t => {
    const room = new RoomServer({ host: '127.0.0.1', port: 0, disableLanDiscovery: true, walkEnabled: true,
      maxSeats: 6, bigBlind: 20, allowCoach: false, deckFactory: testDeck, liftTimes: { close: 5, travel: 5, open: 5 } });
    const info = await room.start();
    t.after(() => room.stop());
    const home = await connect(t, info, 'host', { hostKey: info.hostKey });
    const peer = await connect(t, info, 'friend');
    const ss = room.social;
    let floorId = 1, desk = room;
    if (upstairs) {
      locate(room.walk, home.uid, CLUB_LAYOUT.liftCalls[0], CLUB_LAYOUT.doorZ - 1);
      home.send(C.WORLD_INTERACT, { floorId, liftCall: 0 });
      await home.next(S.WALK_STATE, msg => msg.lifts?.[0].phase === 'open');
      locate(room.walk, home.uid, CLUB_LAYOUT.lifts[0] + CLUB_LAYOUT.keypadOffset - .35,
        CLUB_LAYOUT.doorZ + CLUB_LAYOUT.keypadDepth - 1.5);
      locate(room.walk, peer.uid, CLUB_LAYOUT.lifts[0] - .65, CLUB_LAYOUT.cabinCenter);
      home.send(C.LIFT_SELECT, { floorId, create: true, lift: 0 });
      const [arrival] = await Promise.all([home.next(S.LIFT_RIDE, m => m.phase === 'arrived'), peer.next(S.LIFT_RIDE, m => m.phase === 'arrived')]);
      floorId = arrival.to;
      home.send(C.FLOOR_ASSIGN, { floorId, game: 'poker' });
      await home.next(S.FLOOR_STATE, m => m.floor === floorId && m.game === 'poker');
      desk = ss.floors.get(floorId).table;
      desk.engine.deckFactory = testDeck;
    }
    const walk = ss.world(floorId);
    const { engine } = desk;
    const hasView = predicate => m => (upstairs ? m.floorId === floorId : m.floorId == null) && predicate(m.view);
    const see = async (client, predicate, from) => (await client.next(S.STATE, hasView(predicate), from)).view;
    for (const [client, index] of [[home, 1], [peer, 5]]) {
      const chair = walk.seats[index];
      const actor = locate(walk, client.uid, chair.x, chair.z);
      assert.equal(walk.near(actor), index);
      client.send(C.TAKE_SEAT, { floorId, seatIndex: index });
      await see(client, view => view.viewerSeat === index);
    }
    const high = engine.seats[5], low = engine.seats[1];
    home.send(C.START_HAND, { floorId });
    const opened = await see(home, view => view.phase === PHASES.PREFLOP);
    const remote = await see(peer, view => view.phase === PHASES.PREFLOP);
    assert.deepEqual([opened.buttonSeat, opened.sbSeat, opened.bbSeat], [1, 1, 5]);
    assert.deepEqual(opened.seats[1].holeCards, ['As', 'Kd']);
    assert.deepEqual(remote.seats[5].holeCards, ['Qc', 'Jd']);
    assert.equal(opened.seats[5].holeCards, null);
    assert.equal(remote.seats[1].holeCards, null);

    const request = { floorId, ...rules(3) };
    peer.send(C.DESK_CONFIG, request);
    peer.send(C.PING);
    await peer.next(S.PONG);
    assert.equal(desk.pendingDeskSettings, null);
    home.send(C.DESK_CONFIG, request);
    const queued = await see(peer, view => view.pendingDeskSettings?.maxSeats === 3);
    assert.equal(queued.config.maxSeats, 6);
    assert.equal(queued.viewerSeat, 5);
    assert.equal(walk.seats.length, 6);
    const handId = opened.handId;
    home.send(C.ACTION, { floorId, handId, actionType: 'call', actionId: 'call-once' });
    const turn = await see(peer, view => view.actingSeat === 5);
    assert.equal(turn.legalActions.myStreetBet, 20);
    const raise = { floorId, handId, actionType: 'raise', actionId: 'raise-once', targetStreetBet: 80 };
    peer.send(C.ACTION, raise);
    peer.send(C.ACTION, raise);
    const movedMoney = await see(peer, view => view.seats[5]?.streetBet === 80);
    assert.equal(movedMoney.seats[5].stack, turn.seats[5].stack - 60);
    assert.equal(movedMoney.handActions.filter(a => a.actionType === 'raise').length, 1);
    assert.equal(movedMoney.viewerSeat, 5);

    const occupiedToken = upstairs ? peer.welcome.playerToken : desk.players.get(5).playerToken;
    const serverSeat = upstairs ? null : desk.players.get(5);
    peer.ws.close();
    await once(peer.ws, 'close');
    await see(home, view => view.handId === handId && view.seats[5]?.connected === false);
    const offlineTimer = upstairs ? null : desk.offlineTimers.get(5);
    if (!upstairs) assert.ok(offlineTimer);
    home.send(C.ACTION, { floorId, handId, actionType: 'fold', actionId: 'fold-once' });
    const settled = await see(home, view => view.phase === PHASES.HAND_OVER && view.config.maxSeats === 3);
    assert.equal(settled.viewerSeat, 1);
    assert.deepEqual([settled.buttonSeat, settled.sbSeat, settled.bbSeat], [1, 1, 0]);
    assert.equal(settled.pendingDeskSettings, null);
    assert.equal(settled.seats[0].holeCards, null);
    assert.deepEqual(settled.settlement.payouts, { 0: 40 });
    assert.deepEqual(settled.settlement.netChange, { 0: 20, 1: -20 });
    assert.equal(walk.seats.length, 3);
    assert.equal(desk.engine, engine);
    assert.equal(engine.seats[0], high);
    assert.equal(engine.seats[1], low);
    if (upstairs) assert.equal(desk.members.get(peer.uid), 0);
    else {
      assert.equal(desk.players.get(0), serverSeat);
      assert.equal(serverSeat.playerToken, occupiedToken);
      assert.equal(desk.offlineTimers.get(0), offlineTimer);
      assert.equal(desk.offlineTimers.has(5), false);
    }
    await home.next(S.FLOOR_STATE, m => m.floors.find(f => f.id === floorId)?.capacity === 3);

    const restored = await connect(t, info, peer.uid, { playerToken: occupiedToken });
    const rejoined = await see(restored, view => view.viewerSeat === 0 && view.config.maxSeats === 3);
    assert.deepEqual(rejoined.seats[0].holeCards, ['Qc', 'Jd']);
    assert.equal(rejoined.seats[1].holeCards, null);
    assert.equal(rejoined.seats[0].stack, turn.seats[5].stack + 40);
    await restored.next(S.FLOOR_STATE, m => m.seated && m.members.find(p => p.uid === peer.uid)?.seat === 0);
    if (!upstairs) {
      assert.equal(desk.offlineTimers.has(0), false);
      assert.equal(desk.players.get(0).ws.seatIndex, 0);
    }
    restored.send(C.ACTION, raise);
    restored.send(C.PING);
    await restored.next(S.PONG);
    assert.equal(engine.seats[0].stack, rejoined.seats[0].stack);

    home.send(C.DESK_CONFIG, { floorId, ...rules(6) });
    const enlarged = await see(restored, view => view.handId === handId && view.config.maxSeats === 6 && view.phase === PHASES.HAND_OVER);
    assert.equal(enlarged.viewerSeat, 0);
    assert.equal(enlarged.seats[1].stack, settled.seats[1].stack);
    assert.equal(enlarged.seats[0].stack, rejoined.seats[0].stack);
    assert.deepEqual(enlarged.seats.slice(2), [null, null, null, null]);
    assert.equal(walk.seats.length, 6);
    assert.equal(desk.engine, engine);
    await home.next(S.FLOOR_STATE, m => m.floors.find(f => f.id === floorId)?.capacity === 6, home.messages.findIndex(m => m.type === S.FLOOR_STATE && m.floors.find(f => f.id === floorId)?.capacity === 3) + 1);
  });
}
