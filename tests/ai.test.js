'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

const protocol = require('../src/shared/protocol');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { chooseAiAction, scorePreflop, scorePostflop, detectDraws } = require('../src/games/poker/engine/ai');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { RoomServer } = require('../src/server/roomServer');

const { PHASES, ACTION_TYPES, CLIENT_MSG, AVATARS, DEALER_AVATARS, AI_DIFFICULTIES, PLAYER_TAGS } = protocol;

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function assertLegalDecision(decision, legal) {
  assert.ok(decision && typeof decision === 'object', 'decision must be an object');
  const { actionType, targetStreetBet } = decision;
  if (actionType === ACTION_TYPES.FOLD) {
    assert.equal(legal.canFold, true);
    assert.equal(targetStreetBet, undefined);
  } else if (actionType === ACTION_TYPES.CHECK) {
    assert.equal(legal.canCheck, true);
    assert.equal(targetStreetBet, undefined);
  } else if (actionType === ACTION_TYPES.CALL) {
    assert.equal(legal.canCall, true);
    assert.equal(targetStreetBet, undefined);
  } else if (actionType === ACTION_TYPES.BET) {
    assert.equal(legal.canBet, true);
    assert.ok(Number.isInteger(targetStreetBet), 'bet targetStreetBet must be integer');
    assert.ok(
      targetStreetBet >= legal.minTargetStreetBet && targetStreetBet <= legal.maxTargetStreetBet,
      `bet ${targetStreetBet} out of [${legal.minTargetStreetBet}, ${legal.maxTargetStreetBet}]`
    );
  } else if (actionType === ACTION_TYPES.RAISE) {
    assert.equal(legal.canRaise, true);
    assert.ok(Number.isInteger(targetStreetBet), 'raise targetStreetBet must be integer');
    assert.ok(
      targetStreetBet >= legal.minTargetStreetBet && targetStreetBet <= legal.maxTargetStreetBet,
      `raise ${targetStreetBet} out of [${legal.minTargetStreetBet}, ${legal.maxTargetStreetBet}]`
    );
  } else {
    assert.fail(`unexpected actionType: ${actionType}`);
  }
}

class WsClient {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.cursor = 0;
    this.waiters = [];
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('message', (data) => {
        this.messages.push(JSON.parse(data.toString('utf8')));
        this._check();
      });
      this.ws.once('open', () => resolve(this));
      this.ws.once('error', reject);
    });
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  waitFor(pred, label = 'message', timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve, reject };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`timeout waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push(waiter);
      this._check();
    });
  }

  waitState(pred = () => true, label = 'state', timeoutMs = 5000) {
    return this.waitFor((m) => m.type === 'state' && pred(m.view), label, timeoutMs).then((m) => m.view);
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

// ---------------------------------------------------------------------------
// 1. Protocol v0.2 constants
// ---------------------------------------------------------------------------

test('protocol: exports AVATARS, DEALER_AVATARS, AI_DIFFICULTIES, PLAYER_TAGS, SET_DEALER', () => {
  assert.equal(AVATARS.length, 6);
  assert.deepEqual(AVATARS.map((a) => a.id), ['bear', 'shark', 'lion', 'shiba', 'fox', 'rabbit']);
  assert.equal(DEALER_AVATARS.length, 3);
  assert.deepEqual(DEALER_AVATARS.map((d) => d.id), ['miku', 'sakura', 'yuki']);
  assert.equal(AI_DIFFICULTIES.length, 3);
  assert.deepEqual(AI_DIFFICULTIES.map((d) => d.id), ['beginner', 'standard', 'advanced']);
  assert.deepEqual(PLAYER_TAGS, [
    { id: 'tag', label: '紧凶', color: '#e74c3c' },
    { id: 'lag', label: '松凶', color: '#e67e22' },
    { id: 'nit', label: '紧弱', color: '#7f8c8d' },
    { id: 'loose_passive', label: '松弱', color: '#2ecc71' },
    { id: 'calling_station', label: '跟注站', color: '#3498db' },
    { id: 'maniac', label: '傻凶', color: '#9b59b6' }
  ]);
  assert.equal(CLIENT_MSG.SET_DEALER, 'set_dealer');
});

// ---------------------------------------------------------------------------
// 2. AI hand scoring & legality across all 3 difficulties
// ---------------------------------------------------------------------------

test('ai: preflop/postflop scoring and draw detection behave sensibly', () => {
  assert.ok(scorePreflop(['As', 'Ad']) > scorePreflop(['Ks', 'Qs']));
  assert.ok(scorePreflop(['As', 'Ks']) > scorePreflop(['As', 'Kd']));
  assert.ok(scorePreflop(['9h', '8h']) > scorePreflop(['7c', '2d']));

  const flushDraw = detectDraws(['Ah', 'Kh'], ['2h', '7h', 'Qc']);
  assert.equal(flushDraw.flushDraw, true);
  assert.ok(flushDraw.drawBonus >= 0.15);

  const oesd = detectDraws(['9s', '8d'], ['7c', '6h', '2s']);
  assert.equal(oesd.openEndedStraightDraw, true);
  assert.ok(oesd.drawBonus > 0);

  const nutFlush = scorePostflop(['Ah', 'Kh'], ['2h', '7h', 'Qh']);
  const highCard = scorePostflop(['7c', '2d'], ['As', 'Kh', '9s']);
  assert.ok(nutFlush.effective > highCard.effective + 0.5);
});

test('ai: 100% legal decisions across 6-seat hands for beginner, standard, advanced', () => {
  for (const difficulty of ['beginner', 'standard', 'advanced']) {
    const rng = makeSeededRng(difficulty.length * 101);
    const engine = new PokerEngine({
      smallBlind: 10,
      bigBlind: 20,
      startingStack: 1000,
      maxSeats: 6
    });
    for (let i = 0; i < 6; i += 1) {
      engine.addPlayer(i, {
        nickname: `AI-${i}`,
        isHost: i === 0,
        isAI: true,
        aiDifficulty: difficulty,
        avatar: AVATARS[i].id
      });
    }

    const totalInitial = 6000;
    for (let h = 0; h < 6; h += 1) {
      assert.equal(engine.startHand().ok, true);
      let guard = 0;
      while (engine.phase !== PHASES.HAND_OVER && guard < 200) {
        guard += 1;
        const seat = engine.actingSeat;
        assert.notEqual(seat, null);
        const view = engine.getSeatView(seat);
        // Ensure AI only sees its own hole cards
        for (const s of view.seats) {
          if (s.seatIndex === seat) assert.equal(s.holeCards.length, 2);
          else assert.equal(s.holeCards, null);
        }
        const decision = chooseAiAction(view, { difficulty, rng });
        assertLegalDecision(decision, view.legalActions);

        const res = engine.applyAction(seat, {
          handId: engine.handId,
          actionId: `ai-${difficulty}-${h}-${guard}`,
          ...decision
        });
        assert.equal(res.ok, true, `applyAction failed for ${difficulty}: ${JSON.stringify(res)}`);
      }
      assert.equal(engine.phase, PHASES.HAND_OVER);
      const sum = engine.seats.reduce((acc, p) => acc + p.stack, 0);
      // Chips may increase only if a busted player refilled at hand start; always >= totalInitial
      assert.ok(sum >= totalInitial && sum % 1000 === 0, `unexpected chip sum: ${sum}`);
    }
  }
});

test('ai: beginner, standard, and advanced show distinct style differences', () => {
  // Weak hand facing a medium bet on the flop: beginner calls much more often than advanced
  const weakFacingBetView = {
    viewerSeat: 0,
    buttonSeat: 1,
    phase: PHASES.FLOP,
    pot: 120,
    currentBet: 60,
    board: ['As', 'Kd', '9c'],
    config: { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 6 },
    seats: [
      { seatIndex: 0, holeCards: ['7c', '2d'], folded: false, hasCards: true, aiDifficulty: 'beginner' },
      { seatIndex: 1, holeCards: null, folded: false, hasCards: true }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 60,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 120,
      maxTargetStreetBet: 1900,
      myStreetBet: 0,
      myStack: 1900,
      potOdds: protocol.computePotOdds(120, 60)
    }
  };

  let beginnerCalls = 0;
  let advancedFolds = 0;
  const rngB = makeSeededRng(7);
  const rngA = makeSeededRng(7);
  for (let i = 0; i < 80; i += 1) {
    const db = chooseAiAction(weakFacingBetView, { difficulty: 'beginner', rng: rngB });
    const da = chooseAiAction(weakFacingBetView, { difficulty: 'advanced', rng: rngA });
    if (db.actionType === ACTION_TYPES.CALL) beginnerCalls += 1;
    if (da.actionType === ACTION_TYPES.FOLD) advancedFolds += 1;
  }
  assert.ok(beginnerCalls > 15, `expected beginner to call often, got ${beginnerCalls}`);
  assert.ok(advancedFolds > 60, `expected advanced to fold weak hand facing big bet, got ${advancedFolds}`);

  // Medium-strong hand in late position (button) with check/bet option: advanced bets more than beginner
  const latePosBetView = {
    viewerSeat: 0,
    buttonSeat: 0,
    phase: PHASES.FLOP,
    pot: 100,
    currentBet: 0,
    board: ['Jc', '7d', '2s'],
    config: { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 6 },
    seats: [
      { seatIndex: 0, holeCards: ['Jh', '9h'], folded: false, hasCards: true },
      { seatIndex: 1, holeCards: null, folded: false, hasCards: true }
    ],
    legalActions: {
      canFold: true,
      canCheck: true,
      canCall: false,
      callAmount: 0,
      canBet: true,
      canRaise: false,
      minTargetStreetBet: 20,
      maxTargetStreetBet: 1950,
      myStreetBet: 0,
      myStack: 1950,
      potOdds: null
    }
  };

  let beginnerBets = 0;
  let advancedBets = 0;
  const rngB2 = makeSeededRng(19);
  const rngA2 = makeSeededRng(19);
  for (let i = 0; i < 80; i += 1) {
    if (chooseAiAction(latePosBetView, { difficulty: 'beginner', rng: rngB2 }).actionType === ACTION_TYPES.BET) {
      beginnerBets += 1;
    }
    if (chooseAiAction(latePosBetView, { difficulty: 'advanced', rng: rngA2 }).actionType === ACTION_TYPES.BET) {
      advancedBets += 1;
    }
  }
  assert.ok(advancedBets > beginnerBets, `expected advanced (${advancedBets}) to bet more than beginner (${beginnerBets})`);
});

// ---------------------------------------------------------------------------
// 3. Multi-seat engine: side pots, stats accuracy, dealerAvatar
// ---------------------------------------------------------------------------

test('engine: 4-seat multi-way all-in side pots & stats tracking', () => {
  const engine = new PokerEngine(
    { smallBlind: 10, bigBlind: 20, startingStack: 1000, maxSeats: 4, dealerAvatar: 'sakura' },
    {
      deckFactory: () =>
        stackedDeck([
          '2c', '2d', // seat 1 (SB, short stack 100) -> pair of 2s
          'Ah', 'Ad', // seat 2 (BB, medium stack 300) -> aces (best hand!)
          'Ks', 'Kd', // seat 3 (UTG, deep stack 1000) -> kings (wins side pot!)
          'Qc', 'Qd', // seat 0 (BTN, deep stack 1000) -> queens
          '5s', '7h', '9c', // flop
          'Jd', // turn
          '3s' // river
        ])
    }
  );
  engine.addPlayer(0, { nickname: 'BTN', isHost: true, avatar: 'fox' });
  engine.addPlayer(1, { nickname: 'SB', isAI: true, aiDifficulty: 'beginner', avatar: 'bear' });
  engine.addPlayer(2, { nickname: 'BB', isAI: true, aiDifficulty: 'standard', avatar: 'shark' });
  engine.addPlayer(3, { nickname: 'UTG', isAI: true, aiDifficulty: 'advanced', avatar: 'lion' });

  engine.seats[1].stack = 100;
  engine.seats[2].stack = 300;
  const totalStart = 1000 + 100 + 300 + 1000;

  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.buttonSeat, 0);
  assert.equal(engine.sbSeat, 1);
  assert.equal(engine.bbSeat, 2);
  assert.equal(engine.actingSeat, 3); // UTG acts first preflop

  // UTG (seat 3) shoves 1000
  assert.equal(engine.applyAction(3, { handId: 1, actionId: 's1', actionType: ACTION_TYPES.RAISE, targetStreetBet: 1000 }).ok, true);
  // BTN (seat 0) calls 1000
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 's2', actionType: ACTION_TYPES.CALL }).ok, true);
  // SB (seat 1) calls all-in 100
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 's3', actionType: ACTION_TYPES.CALL }).ok, true);
  // BB (seat 2) calls all-in 300 -> auto runout & showdown
  assert.equal(engine.applyAction(2, { handId: 1, actionId: 's4', actionType: ACTION_TYPES.CALL }).ok, true);

  assert.equal(engine.phase, PHASES.HAND_OVER);
  // Main pot: 100*4 = 400 (eligible 0,1,2,3 -> BB wins with AA)
  // Side pot 1: 200*3 = 600 (eligible 0,2,3 -> BB wins with AA)
  // Side pot 2: 700*2 = 1400 (eligible 0,3 -> UTG wins with KK)
  assert.equal(engine.settlement.pots.length, 3);
  assert.deepEqual(engine.settlement.pots.map((pot) => pot.potLabel), ['主池', '边池 1', '边池 2']);
  assert.equal(engine.seats[2].stack, 1000); // won 400 + 600
  assert.equal(engine.seats[3].stack, 1400); // won 1400
  assert.equal(engine.seats[0].stack, 0);
  assert.equal(engine.seats[1].stack, 0);
  assert.equal(engine.seats.reduce((s, p) => s + p.stack, 0), totalStart);

  // Verify stats & seatView metadata
  const view = engine.getSeatView(0);
  assert.equal(view.dealerAvatar, 'sakura');
  assert.equal(view.seats[0].avatar, 'fox');
  assert.equal(view.seats[3].stats.handsPlayed, 1);
  assert.equal(view.seats[3].stats.vpipHands, 1);
  assert.equal(view.seats[3].stats.pfrHands, 1);
  assert.equal(view.seats[0].stats.vpipHands, 1);
  assert.equal(view.seats[0].stats.pfrHands, 0);
  assert.equal(view.seats[0].stats.facedBetCount, 1);
  assert.equal(view.seats[0].stats.foldedToBetCount, 0);

  // setDealerAvatar validation
  assert.equal(engine.setDealerAvatar('yuki').ok, true);
  assert.equal(engine.getSeatView(0).dealerAvatar, 'yuki');
  assert.equal(engine.setDealerAvatar('invalid_id').ok, false);
});

// ---------------------------------------------------------------------------
// 4. Full RoomServer integration: 1 human + 5 AI (6-seat table), 2+ hands
// ---------------------------------------------------------------------------

test('RoomServer: 1 human + 5 AI plays 2+ hands with autoStart, stats, chip conservation, and set_dealer', async (t) => {
  const rng = makeSeededRng(2026);
  const room = new RoomServer({
    port: 0,
    host: '127.0.0.1',
    smallBlind: 10,
    bigBlind: 20,
    startingStack: 2000,
    aiCount: 5,
    aiDifficulty: 'standard',
    dealerAvatar: 'miku',
    aiDelayMs: 5,
    allInRunoutDelayMs: 0,
    handOverCooldownMs: 0,
    autoStart: true,
    aiRng: rng
  });

  const info = await room.start();
  const host = await new WsClient(info.localUrl).open();
  t.after(async () => {
    host.close();
    await room.stop();
  });

  // Host joins with custom avatar; autoStart should immediately start Hand 1
  host.send({ type: CLIENT_MSG.JOIN, nickname: '房主玩家', hostKey: info.hostKey, avatar: 'fox' });
  const welcome = await host.waitFor((m) => m.type === 'welcome', 'host welcome');
  assert.equal(welcome.seatIndex, 0);
  assert.equal(welcome.isHost, true);

  // Wait for Hand 1 to begin automatically
  let view = await host.waitState((v) => v.handId === 1 && v.phase !== PHASES.WAITING, 'autoStart hand 1');
  assert.equal(view.config.maxSeats, 6);
  assert.equal(view.dealerAvatar, 'miku');
  assert.equal(view.seats.length, 6);
  assert.equal(view.seats[0].avatar, 'fox');
  assert.equal(view.seats[0].isAI, false);

  const expectedAiAvatars = ['bear', 'shark', 'lion', 'shiba', 'fox'];
  const expectedAiNames = ['布偶熊AI', '波波鲨AI', '毛球狮AI', '招财柴AI', '九尾狐AI'];
  for (let i = 1; i <= 5; i += 1) {
    assert.equal(view.seats[i].isAI, true);
    assert.equal(view.seats[i].aiDifficulty, 'standard');
    assert.equal(view.seats[i].avatar, expectedAiAvatars[i - 1]);
    assert.equal(view.seats[i].nickname, expectedAiNames[i - 1]);
  }

  // Switch dealer avatar via set_dealer
  host.send({ type: CLIENT_MSG.SET_DEALER, dealerAvatar: 'sakura' });
  view = await host.waitState((v) => v.dealerAvatar === 'sakura', 'dealer switched to sakura');
  assert.equal(view.dealerAvatar, 'sakura');

  // Helper to play a hand to completion as the human at seat 0
  async function playHandToCompletion(currentView, targetHandId) {
    let v = currentView;
    let guard = 0;
    while (v.phase !== PHASES.HAND_OVER && guard < 120) {
      guard += 1;
      if (v.actingSeat === 0 && v.legalActions) {
        const legal = v.legalActions;
        const actionType = legal.canCheck
          ? ACTION_TYPES.CHECK
          : legal.canCall
            ? ACTION_TYPES.CALL
            : ACTION_TYPES.FOLD;
        host.send({
          type: CLIENT_MSG.ACTION,
          handId: targetHandId,
          actionId: `human-${targetHandId}-${guard}`,
          actionType
        });
      }
      v = await host.waitState(
        (nv) => nv.handId === targetHandId && (nv.phase === PHASES.HAND_OVER || nv.actingSeat === 0),
        `hand ${targetHandId} next human turn or hand_over`
      );
    }
    assert.equal(v.phase, PHASES.HAND_OVER, `hand ${targetHandId} did not finish`);
    return v;
  }

  // Finish Hand 1
  const hand1End = await playHandToCompletion(view, 1);
  assert.ok(hand1End.settlement);
  assert.equal(hand1End.settlement.handId, 1);
  const hand1Total = hand1End.seats.reduce((sum, s) => sum + s.stack, 0);
  assert.equal(hand1Total, 12000, 'chips conserved after hand 1');
  for (const s of hand1End.seats) {
    assert.equal(s.stats.handsPlayed, 1, `seat ${s.seatIndex} handsPlayed should be 1`);
  }

  // Switch dealer again to yuki before Hand 2
  host.send({ type: CLIENT_MSG.SET_DEALER, dealerAvatar: 'yuki' });
  const afterDealer = await host.waitState((v) => v.dealerAvatar === 'yuki', 'dealer switched to yuki');
  assert.equal(afterDealer.dealerAvatar, 'yuki');

  if (hand1End.seats[0].needsRebuy) {
    host.send({ type: CLIENT_MSG.REBUY });
    await host.waitState((v) => v.seats[0].stack > 0, 'host rebought before hand 2');
  }

  // Start and finish Hand 2
  host.send({ type: CLIENT_MSG.START_HAND });
  const hand2Start = await host.waitState(
    (v) => v.handId === 2 && (v.phase === PHASES.HAND_OVER || v.actingSeat === 0 || v.phase === PHASES.PREFLOP),
    'hand 2 start'
  );
  assert.equal(hand2Start.handId, 2);
  assert.equal(hand2Start.buttonSeat, 1, 'button rotated to seat 1');

  const hand2End = await playHandToCompletion(hand2Start, 2);
  assert.equal(hand2End.settlement.handId, 2);
  const hand2Total = hand2End.seats.reduce((sum, s) => sum + s.stack, 0);
  // Chips conserved (or exact multiple of 2000 if someone busted and refilled)
  assert.ok(hand2Total >= 12000 && hand2Total % 2000 === 0, `unexpected chip total after hand 2: ${hand2Total}`);
  for (const s of hand2End.seats) {
    assert.equal(s.stats.handsPlayed, 2, `seat ${s.seatIndex} handsPlayed should be 2`);
  }
});
