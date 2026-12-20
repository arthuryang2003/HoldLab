'use strict';

const protocol = require('../../../shared/protocol');
const { createShuffledDeck } = require('./deck');
const { computeAllInEquities } = require('./equity');
const { CATEGORY, evaluateHand, compareScores } = require('./evaluator');
const { resolveAiPersona } = require('./ai');
const coach = require('./coach');

const { ERROR_CODES, ACTION_TYPES, PHASES, AVATARS, DEALER_AVATARS, AI_DIFFICULTIES, describeRevealedHighCard } = protocol;
const BETTING_PHASES = new Set([PHASES.PREFLOP, PHASES.FLOP, PHASES.TURN, PHASES.RIVER]);
const VALID_AVATAR_IDS = new Set(AVATARS.map((a) => a.id));
const VALID_DEALER_IDS = new Set(DEALER_AVATARS.map((d) => d.id));
const VALID_DIFFICULTY_IDS = new Set(AI_DIFFICULTIES.map((d) => d.id));
const MAX_LOG = 200;
const VIEW_LOG = 60;
const MAX_ACTION_IDS = 5000;
const PLAYER_STATS = {
  handsPlayed: 0,
  vpipHands: 0,
  pfrHands: 0,
  facedBetCount: 0,
  foldedToBetCount: 0,
  faced3Bet: 0,
  foldedTo3Bet: 0,
  cbetOpps: 0,
  cbetCount: 0,
  facedCbet: 0,
  foldedToCbet: 0,
  turnBarrelOpps: 0,
  turnBarrelCount: 0
};

function nonnegativeInteger(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function normalizeMaxSeats(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return protocol.DEFAULT_CONFIG.maxSeats;
  return Math.max(2, Math.min(protocol.MAX_SEATS, n));
}

function normalizeAvatar(raw, fallback = 'bear') {
  return typeof raw === 'string' && VALID_AVATAR_IDS.has(raw) ? raw : fallback;
}

function normalizeDealerAvatar(raw, fallback = 'miku') {
  return typeof raw === 'string' && VALID_DEALER_IDS.has(raw) ? raw : fallback;
}

function normalizeDifficulty(raw, fallback = 'standard') {
  return typeof raw === 'string' && VALID_DIFFICULTY_IDS.has(raw) ? raw : fallback;
}

const RANK_CHARS = '23456789TJQKA';

function rankVal(card) {
  return RANK_CHARS.indexOf(String(card || '')[0]?.toUpperCase()) + 2;
}

function rankLabel(val) {
  if (val === 14) return 'A';
  if (val === 13) return 'K';
  if (val === 12) return 'Q';
  if (val === 11) return 'J';
  if (val === 10) return '10';
  return String(val);
}

function describeCurrentHand(holeCards, board, revealed = false) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) return null;
  if (!Array.isArray(board) || board.length < 3) {
    const r1 = rankVal(holeCards[0]);
    const r2 = rankVal(holeCards[1]);
    if (r1 < 2 || r2 < 2) return null;
    if (r1 === r2) {
      return { category: 1, handName: '一对', detail: `一对 ${rankLabel(r1)}` };
    }
    return { category: 0, handName: '高牌', detail: `高牌 ${rankLabel(Math.max(r1, r2))}` };
  }
  const res = evaluateHand([...holeCards, ...board]);
  const s = res.score || [];
  let detail = res.handName;
  if (res.category === CATEGORY.HIGH_CARD) {
    detail = revealed ? describeRevealedHighCard(res, holeCards) : `高牌 ${rankLabel(s[1])}`;
  }
  else if (res.category === 1) detail = `一对 ${rankLabel(s[1])}`;
  else if (res.category === 2) detail = `两对 ${rankLabel(s[1])}/${rankLabel(s[2])}`;
  else if (res.category === 3) detail = `三条 ${rankLabel(s[1])}`;
  else if (res.category === 4) detail = `顺子 ${rankLabel(s[1])}高`;
  else if (res.category === 5) detail = `同花 ${rankLabel(s[1])}高`;
  else if (res.category === 6) detail = '葫芦';
  else if (res.category === 7) detail = `四条 ${rankLabel(s[1])}`;
  return { category: res.category, handName: res.handName, detail };
}

function fmtCards(cards) {
  return cards.map((c) => protocol.formatCard(c).display).join(' ');
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function fail(code, message) {
  return { ok: false, code, message };
}

function describePots(pots) {
  return pots.map((pot, potIndex) => ({
    potIndex,
    potType: potIndex === 0 ? 'main' : 'side',
    potLabel: pots.length === 1 ? '底池' : potIndex === 0 ? '主池' :
      pots.length === 2 ? '边池' : `边池 ${potIndex}`,
    winningHandName: null,
    payouts: {},
    ...pot
  }));
}

/**
 * No-limit Texas Hold'em engine. All amounts are integer chips.
 */
class PokerEngine {
  constructor(config = {}, options = {}) {
    this.config = {
      ...protocol.normalizeBlinds(config),
      ...protocol.normalizeTournament(config),
      turnTimeLimitSec: protocol.normalizeTurnTimeLimit(config.turnTimeLimitSec),
      startingStack: config.startingStack ?? protocol.DEFAULT_CONFIG.startingStack,
      allowCoach: config.allowCoach !== false,
      maxSeats: normalizeMaxSeats(config.maxSeats ?? protocol.DEFAULT_CONFIG.maxSeats),
      dealerAvatar: normalizeDealerAvatar(config.dealerAvatar ?? protocol.DEFAULT_CONFIG.dealerAvatar)
    };
    this.deckFactory = typeof options.deckFactory === 'function' ? options.deckFactory : null;
    this.aiRng = typeof options.aiRng === 'function' ? options.aiRng : Math.random;
    this.onPlayerRemoved = typeof options.onPlayerRemoved === 'function' ? options.onPlayerRemoved : null;
    this.steppedAllInRunout = options.steppedAllInRunout === true;
    this.allInRunout = false;
    this.allInEquities = null;

    this.seats = new Array(this.config.maxSeats).fill(null);
    this.handId = 0;
    this.phase = PHASES.WAITING;
    this.buttonSeat = null;
    this.nextButtonAnchor = null;
    this.sbSeat = null;
    this.bbSeat = null;
    this.actingSeat = null;
    this.board = [];
    this.deck = [];
    this.deckPos = 0;
    this.currentBet = 0;
    this.minRaiseIncrement = this.config.bigBlind;
    this.fullRaiseCount = 0;
    this.streetRaiseCount = 0;
    this.settlement = null;
    this.settledSeatLayout = null;
    this.projectSettledSeats = false;
    this.actionLog = [];
    this.handActions = [];
    this.preflopAggressorSeat = null;
    this.flopCbetSeat = null;
    this.logSeq = 0;
    this.processedActionIds = new Set();
    this.handStartStacks = {};
    if (options.snapshot) this.importSnapshot(options.snapshot);
  }

  // ---------------------------------------------------------------- seating

  addPlayer(seatIndex, {
    nickname, clientUid, playerId, isHost = false, isAI = false, aiDifficulty = null, aiPersona, avatar = 'bear',
    stack, totalBuyIn, rebuyCount, stats
  } = {}) {
    if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= this.seats.length) {
      throw new Error(`无效座位: ${seatIndex}`);
    }
    if (this.seats[seatIndex]) throw new Error(`座位 ${seatIndex} 已被占用`);
    this.seats[seatIndex] = {
      seatIndex,
      playerId: playerId ?? clientUid ?? null,
      clientUid: clientUid ?? playerId ?? null,
      nickname: nickname || `玩家${seatIndex + 1}`,
      isHost: !!isHost,
      isAI: !!isAI,
      aiDifficulty: isAI ? normalizeDifficulty(aiDifficulty, 'standard') : null,
      ...(isAI ? { aiPersona: resolveAiPersona(aiPersona, this.aiRng) } : {}),
      avatar: normalizeAvatar(avatar, 'bear'),
      connected: true,
      leftTable: false,
      stack: nonnegativeInteger(stack, this.config.startingStack),
      totalBuyIn: nonnegativeInteger(totalBuyIn, this.config.startingStack),
      rebuyCount: nonnegativeInteger(rebuyCount, 0),
      streetBet: 0,
      totalCommitted: 0,
      folded: false,
      allIn: false,
      inHand: false,
      holeCards: null,
      shownCards: false,
      lastAction: null,
      lastActionType: null,
      raiseLevel: 0,
      hasActed: false,
      lastFullRaiseSeen: 0,
      _handVpip: false,
      _handPfr: false,
      stats: Object.fromEntries(Object.entries(PLAYER_STATS).map(([key, fallback]) => [
        key, nonnegativeInteger(stats?.[key], fallback)
      ]))
    };
    return this.seats[seatIndex];
  }

  // Desk settings own the placement policy. The engine only moves the live
  // players and tracks how the last settled hand projects onto the new layout.
  resizeSeats(maxSeats, mapping) {
    if (this.isHandInProgress()) throw new Error('手牌进行中，不能调整座位');
    const originalButton = this.nextButtonAnchor ?? this.buttonSeat;
    const mappedButton = this.buttonSeat === null ? null : mapping.get(this.buttonSeat) ?? null;
    let nextButtonAnchor = null;
    if (originalButton !== null && (this.nextButtonAnchor !== null || mappedButton === null)) {
      const successor = this.nextSeat(originalButton, player => mapping.has(player.seatIndex));
      if (successor !== null) nextButtonAnchor = mapping.get(successor) - 1;
    }
    if (this.settlement) {
      // Older snapshots may not yet have an explicit hand-to-table mapping.
      this.settledSeatLayout ??= Object.keys(this.settlement.netChange).map(key => {
        const seat = this.seats[key];
        return { seatIndex: seat?.inHand ? Number(key) : null, nickname: seat?.inHand ? seat.nickname : `座位 ${Number(key) + 1}`, handSeat: Number(key) };
      });
      this.settledSeatLayout = this.settledSeatLayout.map(entry => ({ ...entry, seatIndex: mapping.get(entry.seatIndex) ?? null }));
      this.projectSettledSeats = true;
    }
    const seats = new Array(maxSeats).fill(null);
    for (const [from, to] of mapping) {
      const player = this.seats[from];
      if (!player) continue;
      player.seatIndex = to;
      seats[to] = player;
    }
    this.seats = seats;
    this.config.maxSeats = maxSeats;
    this.buttonSeat = mappedButton;
    this.nextButtonAnchor = nextButtonAnchor;
    this.sbSeat = mapping.get(this.sbSeat) ?? null;
    this.bbSeat = mapping.get(this.bbSeat) ?? null;
  }

  setDealerAvatar(avatarId) {
    if (typeof avatarId !== 'string' || !VALID_DEALER_IDS.has(avatarId)) {
      return fail(ERROR_CODES.BAD_MESSAGE, `无效的荷官形象: ${avatarId}`);
    }
    this.config.dealerAvatar = avatarId;
    return { ok: true, dealerAvatar: avatarId };
  }

  setPlayerAvatar(seatIndex, avatarId) {
    const p = this.seats[seatIndex];
    if (!p) return false;
    if (typeof avatarId === 'string' && VALID_AVATAR_IDS.has(avatarId)) {
      p.avatar = avatarId;
      return true;
    }
    return false;
  }

  setPlayerNickname(seatIndex, nickname) {
    const player = this.seats[seatIndex];
    if (!player || typeof nickname !== 'string' || !nickname.trim()) return false;
    player.nickname = nickname.trim();
    return true;
  }

  releaseUnplayedSeat(seatIndex) {
    if (this.seats[seatIndex]?.inHand !== false) return false;
    this.seats[seatIndex] = null;
    return true;
  }

  removePlayer(seatIndex) {
    if (this.isHandInProgress()) throw new Error('手牌进行中，不能移除玩家');
    const player = this.seats[seatIndex];
    if (player && this.onPlayerRemoved) this.onPlayerRemoved(player);
    const handSeat = this.settledSeatLayout?.find(entry => entry.seatIndex === seatIndex);
    if (handSeat) handSeat.seatIndex = null;
    this.seats[seatIndex] = null;
  }

  setPlayerHost(seatIndex, isHost) {
    const p = this.seats[seatIndex];
    if (!p) return false;
    p.isHost = !!isHost;
    return true;
  }

  leavePlayer(seatIndex, { standing = false, preserveAllIn = standing, keepSeat = false } = {}) {
    const p = this.seats[seatIndex];
    if (!p) return { ok: false };
    if (keepSeat) p.sittingOut = true;
    if (!this.isHandInProgress()) {
      if (keepSeat) {
        p.connected = false;
        p.isHost = false;
        return { ok: true, removed: false };
      }
      this.removePlayer(seatIndex);
      this.log(seatIndex, `${p.nickname}${standing ? '已下座' : '离开了房间'}`);
      return { ok: true, removed: true };
    }

    p.leftTable = !keepSeat;
    p.connected = false;
    p.isHost = false;
    // Committed all-in hands and an already revealed runout still settle normally.
    if (preserveAllIn && (p.allIn || this.allInRunout)) {
      this.log(seatIndex, `${p.nickname}${standing ? '已下座' : '离开了房间'}，本手仍参与结算`);
      return { ok: true, removed: false };
    }
    if (this.actingSeat === seatIndex) {
      this.applyAction(seatIndex, { handId: this.handId, actionType: ACTION_TYPES.FOLD });
    } else if (p.inHand && !p.folded) {
      p.folded = true;
      p.lastAction = '离桌弃牌';
      p.lastActionType = ACTION_TYPES.FOLD;
      this.log(seatIndex, `${p.nickname} 离桌自动弃牌`);
      this.advanceIfRoundComplete();
    }
    return { ok: true, removed: !this.seats[seatIndex] };
  }

  setPlayerConnected(seatIndex, connected) {
    const p = this.seats[seatIndex];
    if (p) p.connected = !!connected;
  }

  isHandInProgress() {
    return this.phase !== PHASES.WAITING && this.phase !== PHASES.HAND_OVER;
  }

  rebuyPlayer(seatIndex, amount = this.config.startingStack) {
    const p = this.seats[seatIndex];
    if (this.isHandInProgress() || !p || p.stack > 0) {
      return fail(ERROR_CODES.CANNOT_REBUY, '仅在筹码归零且本手结束后可重新买入');
    }
    const maxAmount = this.config.startingStack;
    const minAmount = this.config.mode === 'sng' ? maxAmount : this.config.bigBlind;
    if (!Number.isInteger(amount) || amount < minAmount || amount > maxAmount) {
      return fail(ERROR_CODES.BAD_AMOUNT, `单次重新买入金额必须为 ${this.config.bigBlind} 到 ${maxAmount} 之间的整数`);
    }
    p.stack += amount;
    p.totalBuyIn += amount;
    p.rebuyCount += 1;
    this.log(seatIndex, `${p.nickname} 重新买入 ${amount}（第 ${p.rebuyCount + 1} 次买入，累计 ${p.totalBuyIn}）`);
    return { ok: true, seatIndex, amount, stack: p.stack, totalBuyIn: p.totalBuyIn, rebuyCount: p.rebuyCount };
  }

  canStartHand() {
    return !this.isHandInProgress() && this.eligibleSeats().length >= 2;
  }

  eligibleSeats() {
    return this.seats.filter(p => p && !p.sittingOut && (p.stack > 0 || (p.isAI && this.config.mode !== 'sng')))
      .map((p) => p.seatIndex);
  }

  occupiedSeats() {
    return this.seats.filter(Boolean).map((p) => p.seatIndex);
  }

  /** Next seat index after `from` (clockwise) satisfying pred, or null. */
  nextSeat(from, pred) {
    const n = this.seats.length;
    for (let i = 1; i <= n; i++) {
      const idx = (from + i) % n;
      const p = this.seats[idx];
      if (p && pred(p)) return idx;
    }
    return null;
  }

  // ---------------------------------------------------------------- logging

  log(seatIndex, text) {
    this.logSeq += 1;
    this.actionLog.push({ seq: this.logSeq, handId: this.handId, street: this.phase, seatIndex, text });
    if (this.actionLog.length > MAX_LOG) this.actionLog.splice(0, this.actionLog.length - MAX_LOG);
  }

  // ---------------------------------------------------------------- hand flow

  startHand() {
    if (!this.canStartHand()) {
      return fail(ERROR_CODES.CANNOT_START || 'CANNOT_START', '当前无法开始新一手（需至少两人入座且无进行中的手牌）');
    }
    this.handId += 1;
    this.board = [];
    this.settlement = null;
    this.settledSeatLayout = null;
    this.projectSettledSeats = false;
    this.allInRunout = false;
    this.allInEquities = null;
    this.handActions = [];
    this.preflopAggressorSeat = null;
    this.flopCbetSeat = null;
    this.currentBet = 0;
    this.minRaiseIncrement = this.config.bigBlind;
    this.fullRaiseCount = 0;
    this.streetRaiseCount = 0;
    this.phase = PHASES.PREFLOP;

    const deck = this.deckFactory ? this.deckFactory(this.handId) : createShuffledDeck();
    if (!Array.isArray(deck) || deck.length < 52) throw new Error('deckFactory 必须返回 52 张牌');
    this.deck = deck.slice();
    this.deckPos = 0;

    this.handStartStacks = {};
    for (const p of this.seats) {
      if (!p) continue;
      if (p.isAI && p.stack <= 0 && this.config.mode !== 'sng') {
        p.stack += this.config.startingStack;
        p.totalBuyIn += this.config.startingStack;
        p.rebuyCount += 1;
        this.log(p.seatIndex, `${p.nickname} 自动补码 ${this.config.startingStack}（累计 ${p.totalBuyIn}）`);
      }
      p.streetBet = 0;
      p.totalCommitted = 0;
      p.folded = false;
      p.allIn = false;
      p.inHand = p.stack > 0 && !p.sittingOut;
      p.holeCards = null;
      p.shownCards = false;
      p.lastAction = null;
      p.lastActionType = null;
      p.raiseLevel = 0;
      p.hasActed = false;
      p.lastFullRaiseSeen = 0;
      p._handVpip = false;
      p._handPfr = false;
      if (p.inHand) {
        p.stats.handsPlayed += 1;
        this.handStartStacks[p.seatIndex] = p.stack;
      }
    }

    // Advance clockwise from the old button, or start with the lowest active seat.
    this.buttonSeat = this.nextSeat(this.nextButtonAnchor ?? this.buttonSeat ?? this.seats.length - 1, (p) => p.inHand);
    this.nextButtonAnchor = null;
    const players = this.seats.filter((p) => p && p.inHand).map((p) => p.seatIndex);
    if (players.length === 2) {
      this.sbSeat = this.buttonSeat;
      this.bbSeat = this.nextSeat(this.buttonSeat, (p) => p.inHand);
    } else {
      this.sbSeat = this.nextSeat(this.buttonSeat, (p) => p.inHand);
      this.bbSeat = this.nextSeat(this.sbSeat, (p) => p.inHand);
    }

    // Deal hole cards: starting with SB (button in heads-up), two at a time.
    const dealOrder = [this.sbSeat];
    let s = this.sbSeat;
    for (let i = 1; i < players.length; i++) {
      s = this.nextSeat(s, (p) => p.inHand);
      dealOrder.push(s);
    }
    for (const seat of dealOrder) {
      const player = this.seats[seat];
      player.holeCards = [this.deck[this.deckPos], this.deck[this.deckPos + 1]];
      this.deckPos += 2;
    }

    this.log(null, `第 ${this.handId} 手开始，按钮位 ${this.seats[this.buttonSeat].nickname}`);
    this.postBlind(this.sbSeat, this.config.smallBlind, '小盲');
    this.postBlind(this.bbSeat, this.config.bigBlind, '大盲');
    this.currentBet = Math.max(this.seats[this.sbSeat].streetBet, this.seats[this.bbSeat].streetBet);

    this.actingSeat = this.findNextActor(this.bbSeat);
    this.advanceIfRoundComplete();
    return { ok: true };
  }

  postBlind(seat, amount, label) {
    const p = this.seats[seat];
    const potBefore = this.potTotal();
    const put = Math.min(amount, p.stack);
    this.commit(p, put);
    this.handActions.push({
      handId: this.handId,
      street: PHASES.PREFLOP,
      seatIndex: seat,
      actionType: 'blind',
      targetStreetBet: p.streetBet,
      added: put,
      potBefore,
      isForced: true,
      isAllIn: p.allIn,
      isFullRaise: false
    });
    const allInText = p.allIn ? '（全下）' : '';
    p.lastAction = `${label} ${put}`;
    p.lastActionType = 'blind';
    this.log(seat, `${p.nickname} ${label} ${put}${allInText}`);
  }

  commit(p, amount) {
    p.stack -= amount;
    p.streetBet += amount;
    p.totalCommitted += amount;
    if (p.stack === 0) p.allIn = true;
  }

  needsToAct(p) {
    return p.inHand && !p.folded && !p.allIn && (!p.hasActed || p.streetBet < this.currentBet);
  }

  findNextActor(from) {
    return this.nextSeat(from, (p) => this.needsToAct(p));
  }

  livePlayers() {
    return this.seats.filter((p) => p && p.inHand && !p.folded);
  }

  /** Called after any state change; progresses streets / ends hand as needed. */
  advanceIfRoundComplete() {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const live = this.livePlayers();
      if (live.length <= 1) {
        this.finishByFold(live[0]);
        return;
      }
      if (this.allInRunout) {
        this.updateAllInEquities(live);
        return;
      }
      const active = live.filter((p) => !p.allIn);
      const lone = active.length === 1 && active[0].streetBet >= this.currentBet;
      if (active.length === 0 || lone) {
        this.actingSeat = null;
        if (this.steppedAllInRunout && this.board.length < 5) {
          this.refundUncalled();
          this.currentBet = Math.max(...live.map((p) => p.streetBet));
          this.allInRunout = true;
          this.updateAllInEquities(live);
        } else {
          this.runOutAndShowdown();
        }
        return;
      }
      if (this.actingSeat !== null && this.needsToAct(this.seats[this.actingSeat])) return;
      const next = this.actingSeat === null ? null : this.findNextActor(this.actingSeat);
      if (next !== null) {
        this.actingSeat = next;
        return;
      }
      // Betting round complete
      if (this.phase === PHASES.RIVER) {
        this.actingSeat = null;
        this.showdown();
        return;
      }
      this.dealNextStreet();
      this.actingSeat = this.findNextActor(this.buttonSeat);
      if (this.actingSeat === null) continue; // loop handles run-out
      // If only one player can act and nobody bets, still let them act
      // (handled above via `lone` check before dealing).
      return;
    }
  }

  resetStreet() {
    for (const p of this.seats) {
      if (!p || !p.inHand) continue;
      p.streetBet = 0;
      p.lastActionType = null;
      p.raiseLevel = 0;
      p.hasActed = false;
      p.lastFullRaiseSeen = 0;
    }
    this.currentBet = 0;
    this.minRaiseIncrement = this.config.bigBlind;
    this.fullRaiseCount = 0;
    this.streetRaiseCount = 0;
  }

  dealNextStreet() {
    this.resetStreet();
    if (this.phase === PHASES.PREFLOP) {
      this.phase = PHASES.FLOP;
      const cards = this.deck.slice(4 + this.extraHoleOffset(), 7 + this.extraHoleOffset());
      this.board.push(...cards);
      this.log(null, `翻牌 ${fmtCards(cards)}`);
    } else if (this.phase === PHASES.FLOP) {
      this.phase = PHASES.TURN;
      const card = this.deck[7 + this.extraHoleOffset()];
      this.board.push(card);
      this.log(null, `转牌 ${fmtCards([card])}`);
    } else if (this.phase === PHASES.TURN) {
      this.phase = PHASES.RIVER;
      const card = this.deck[8 + this.extraHoleOffset()];
      this.board.push(card);
      this.log(null, `河牌 ${fmtCards([card])}`);
    }
    for (const p of this.seats) {
      if (p && p.inHand && !p.folded && !p.allIn) p.lastAction = null;
    }
  }

  /** Board starts right after the hole cards: deck[4] for heads-up. */
  extraHoleOffset() {
    const dealt = this.seats.filter((p) => p && p.inHand).length;
    return (dealt - 2) * 2;
  }

  runOutAndShowdown() {
    while (this.board.length < 5) this.dealNextStreet();
    this.showdown();
  }

  updateAllInEquities(live) {
    this.allInEquities = computeAllInEquities(live, this.board);
  }

  advanceRunoutStep() {
    if (!this.allInRunout) return { ok: false };
    if (this.board.length >= 5) {
      this.showdown();
      return { ok: true, done: true, phase: this.phase };
    }
    this.dealNextStreet();
    this.updateAllInEquities(this.livePlayers());
    return { ok: true, done: false, phase: this.phase };
  }

  /** Returns uncalled excess to the top contributor. */
  refundUncalled() {
    const contributors = this.seats.filter((p) => p && p.inHand);
    if (contributors.length < 2) return;
    const sorted = contributors.slice().sort((a, b) => b.totalCommitted - a.totalCommitted);
    const top = sorted[0];
    const excess = top.totalCommitted - sorted[1].totalCommitted;
    if (excess > 0 && !top.folded) {
      top.totalCommitted -= excess;
      top.streetBet = Math.max(0, top.streetBet - excess);
      top.stack += excess;
      if (top.stack > 0) top.allIn = false;
      this.log(top.seatIndex, `${top.nickname} 未被跟注退回 ${excess}`);
    }
  }

  potTotal() {
    if (this.phase === PHASES.HAND_OVER && this.settlement) {
      return this.settlement.pots.reduce((sum, pot) => sum + pot.amount, 0);
    }
    return this.seats.reduce((sum, p) => sum + (p && p.inHand ? p.totalCommitted : 0), 0);
  }

  /** Builds main/side pots from totalCommitted levels. */
  buildPots() {
    const inHand = this.seats.filter((p) => p && p.inHand);
    const levels = [...new Set(inHand.filter((p) => !p.folded).map((p) => p.totalCommitted))]
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const level of levels) {
      let amount = 0;
      for (const p of inHand) amount += Math.max(0, Math.min(p.totalCommitted, level) - prev);
      const eligibleSeats = inHand.filter((p) => !p.folded && p.totalCommitted >= level).map((p) => p.seatIndex);
      if (amount > 0) pots.push({ amount, eligibleSeats, winners: [] });
      prev = level;
    }
    // Folded chips above the highest live level (shouldn't happen after refund) go to last pot.
    let leftover = 0;
    for (const p of inHand) leftover += Math.max(0, p.totalCommitted - prev);
    if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
    return describePots(pots);
  }

  /** Seats ordered clockwise starting left of the button (odd-chip order). */
  oddChipOrder(seats) {
    const n = this.seats.length;
    return seats.slice().sort((a, b) => {
      const da = (a - this.buttonSeat - 1 + n) % n;
      const db = (b - this.buttonSeat - 1 + n) % n;
      return da - db;
    });
  }

  finishByFold(winner) {
    this.actingSeat = null;
    this.refundUncalled();
    const pot = this.potTotal();
    winner.stack += pot;
    this.log(winner.seatIndex, `${winner.nickname} 赢得 ${pot}`);
    const eligible = [winner.seatIndex];
    const payouts = { [winner.seatIndex]: pot };
    this.endHand({
      reason: 'fold',
      pots: describePots([{
        amount: pot,
        eligibleSeats: eligible,
        winners: eligible.slice(),
        payouts: { ...payouts }
      }]),
      payouts,
      showdown: []
    });
  }

  showdown() {
    this.actingSeat = null;
    this.phase = PHASES.SHOWDOWN;
    this.refundUncalled();
    const live = this.livePlayers();
    const results = {};
    const showdownList = [];
    for (const p of this.oddChipOrder(live.map((x) => x.seatIndex)).map((i) => this.seats[i])) {
      const r = evaluateHand(p.holeCards.concat(this.board));
      results[p.seatIndex] = r;
      showdownList.push({
        seatIndex: p.seatIndex,
        holeCards: p.holeCards.slice(),
        handName: r.handName,
        bestFive: r.bestFive.slice()
      });
      const handLabel = r.category === CATEGORY.HIGH_CARD ? '' : `（${r.handName}）`;
      this.log(p.seatIndex, `${p.nickname} 亮牌 ${fmtCards(p.holeCards)}${handLabel}`);
    }
    const pots = this.buildPots();
    const payouts = {};
    for (const pot of pots) {
      let best = null;
      let winners = [];
      for (const seat of pot.eligibleSeats) {
        const sc = results[seat].score;
        const cmp = best ? compareScores(sc, best) : 1;
        if (cmp > 0) {
          best = sc;
          winners = [seat];
        } else if (cmp === 0) winners.push(seat);
      }
      winners = this.oddChipOrder(winners);
      pot.winners = winners;
      const winningHand = results[winners[0]];
      pot.winningHandName = winningHand.category === CATEGORY.HIGH_CARD
        ? describeRevealedHighCard(winningHand, this.seats[winners[0]].holeCards)
        : winningHand.handName;
      const share = Math.floor(pot.amount / winners.length);
      let remainder = pot.amount - share * winners.length;
      for (const seat of winners) {
        const amt = share + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder -= 1;
        pot.payouts[seat] = amt;
        payouts[seat] = (payouts[seat] || 0) + amt;
      }
    }
    for (const [seat, amt] of Object.entries(payouts)) {
      const p = this.seats[seat];
      p.stack += amt;
      this.log(p.seatIndex, `${p.nickname} 赢得 ${amt}`);
    }
    this.endHand({ reason: 'showdown', pots, payouts, showdown: showdownList });
  }

  endHand({ reason, pots, payouts, showdown }) {
    const netChange = {};
    for (const p of this.seats) {
      if (!p || !p.inHand) continue;
      netChange[p.seatIndex] = p.stack - (this.handStartStacks[p.seatIndex] ?? p.stack);
      if (p.stack > 0) p.allIn = false;
    }
    this.settlement = { handId: this.handId, reason, pots, payouts, netChange, showdown };
    this.settledSeatLayout = this.seats.flatMap(p => p?.inHand ? [{
      handSeat: p.seatIndex, seatIndex: p.leftTable ? null : p.seatIndex, nickname: p.nickname
    }] : []);
    this.allInRunout = false;
    this.allInEquities = null;
    this.phase = PHASES.HAND_OVER;
    this.actingSeat = null;
    for (const p of this.seats) {
      if (p?.leftTable) this.removePlayer(p.seatIndex);
    }
  }

  // ---------------------------------------------------------------- actions

  effectiveBaseBet() {
    // A short big blind doesn't lower the base for the first preflop raise.
    if (this.phase === PHASES.PREFLOP && this.fullRaiseCount === 0) {
      return Math.max(this.config.bigBlind, this.currentBet);
    }
    return this.currentBet;
  }

  computeLegalActions(seat) {
    const p = this.seats[seat];
    if (!p || !BETTING_PHASES.has(this.phase) || this.actingSeat !== seat) return null;
    const toCall = Math.max(0, this.currentBet - p.streetBet);
    const callAmount = Math.min(toCall, p.stack);
    const maxTarget = p.streetBet + p.stack;
    const opponentsCanAct = this.seats.some(
      (o) => o && o !== p && o.inHand && !o.folded && !o.allIn
    );
    const raiseOpen = !p.hasActed || p.lastFullRaiseSeen < this.fullRaiseCount;
    const canAggress = opponentsCanAct && raiseOpen && p.stack > toCall;
    const canBet = canAggress && this.currentBet === 0;
    const canRaise = canAggress && this.currentBet > 0;
    let minTarget = 0;
    if (canBet) minTarget = Math.min(this.config.bigBlind, maxTarget);
    else if (canRaise) minTarget = Math.min(this.effectiveBaseBet() + this.minRaiseIncrement, maxTarget);
    return {
      canFold: true,
      canCheck: toCall === 0,
      canCall: toCall > 0,
      callAmount,
      canBet,
      canRaise,
      minTargetStreetBet: canBet || canRaise ? minTarget : 0,
      maxTargetStreetBet: canBet || canRaise ? maxTarget : 0,
      betUnit: Math.max(1, this.config.smallBlind || 1),
      myStreetBet: p.streetBet,
      myStack: p.stack,
      potOdds: protocol.computePotOdds(this.potTotal(), callAmount)
    };
  }

  applyAction(seatIndex, action = {}) {
    const { handId, actionId, actionType, targetStreetBet } = action;
    if (actionId && this.processedActionIds.has(actionId)) return { ok: true, duplicate: true };
    if (this.handId === 0) return fail(ERROR_CODES.NO_HAND, '还没有开始的手牌');
    if (handId !== this.handId) return fail(ERROR_CODES.STALE_HAND, '该动作属于已结束的手牌');
    if (!BETTING_PHASES.has(this.phase)) return fail(ERROR_CODES.NO_HAND, '当前没有进行中的下注轮');
    if (this.actingSeat !== seatIndex) return fail(ERROR_CODES.NOT_YOUR_TURN, '还没轮到你行动');

    const p = this.seats[seatIndex];
    const legal = this.computeLegalActions(seatIndex);
    const facedBet = legal.callAmount > 0;
    const isPreflop = this.phase === PHASES.PREFLOP;
    const potBefore = this.potTotal();
    const streetBefore = this.phase;
    const streetRaisesBefore = this.streetRaiseCount;
    let actionAdded = 0;
    let actionTarget = p.streetBet;
    let isFullRaise = false;
    let logText;

    switch (actionType) {
      case ACTION_TYPES.FOLD: {
        p.folded = true;
        p.lastAction = '弃牌';
        logText = `${p.nickname} 弃牌`;
        break;
      }
      case ACTION_TYPES.CHECK: {
        if (!legal.canCheck) return fail(ERROR_CODES.ILLEGAL_ACTION, '需要跟注，不能过牌');
        p.lastAction = '过牌';
        logText = `${p.nickname} 过牌`;
        break;
      }
      case ACTION_TYPES.CALL: {
        if (!legal.canCall) return fail(ERROR_CODES.ILLEGAL_ACTION, '无需跟注，请选择过牌');
        actionAdded = legal.callAmount;
        this.commit(p, legal.callAmount);
        actionTarget = p.streetBet;
        const allIn = p.allIn ? '（全下）' : '';
        p.lastAction = `跟注 ${legal.callAmount}${allIn}`;
        logText = `${p.nickname} 跟注 ${legal.callAmount}${allIn}`;
        break;
      }
      case ACTION_TYPES.BET:
      case ACTION_TYPES.RAISE: {
        const isBet = actionType === ACTION_TYPES.BET;
        if (isBet ? !legal.canBet : !legal.canRaise) {
          return fail(ERROR_CODES.ILLEGAL_ACTION, isBet ? '当前不能下注' : '当前不能加注');
        }
        const target = Number(targetStreetBet);
        if (!Number.isInteger(target)) return fail(ERROR_CODES.BAD_AMOUNT, '金额必须是整数');
        if (target < legal.minTargetStreetBet || target > legal.maxTargetStreetBet) {
          return fail(
            ERROR_CODES.BAD_AMOUNT,
            `金额需在 ${legal.minTargetStreetBet} 到 ${legal.maxTargetStreetBet} 之间`
          );
        }
        const betUnit = Math.max(1, legal.betUnit || this.config.smallBlind || 1);
        if (target !== legal.maxTargetStreetBet && target % betUnit !== 0) {
          return fail(
            ERROR_CODES.BAD_AMOUNT,
            `金额须为最小盲注单位（${betUnit}）的整数倍，或全下 ${legal.maxTargetStreetBet}`
          );
        }
        const add = target - p.streetBet;
        actionAdded = add;
        actionTarget = target;
        const raiseSize = target - this.effectiveBaseBet();
        this.commit(p, add);
        if (raiseSize >= this.minRaiseIncrement) {
          this.minRaiseIncrement = raiseSize;
          this.fullRaiseCount += 1;
          isFullRaise = true;
        }
        this.currentBet = Math.max(this.currentBet, target);
        const allIn = p.allIn ? '（全下）' : '';
        if (isBet) {
          p.lastAction = `下注 ${target}${allIn}`;
          logText = `${p.nickname} 下注 ${target}${allIn}`;
        } else {
          this.streetRaiseCount += 1;
          p.lastAction = `加注到 ${target}${allIn}`;
          logText = `${p.nickname} 加注到 ${target}（再投入 ${add}）${allIn}`;
        }
        break;
      }
      default:
        return fail(ERROR_CODES.ILLEGAL_ACTION, `未知动作: ${actionType}`);
    }

    this.handActions.push({
      handId: this.handId,
      street: streetBefore,
      seatIndex,
      actionType,
      targetStreetBet: actionTarget,
      added: actionAdded,
      potBefore,
      isForced: false,
      isAllIn: p.allIn,
      isFullRaise
    });

    p.lastActionType = actionType;
    p.raiseLevel = actionType === ACTION_TYPES.RAISE ? this.streetRaiseCount + 1 : 0;
    p.hasActed = true;
    p.lastFullRaiseSeen = this.fullRaiseCount;
    if (facedBet) {
      p.stats.facedBetCount += 1;
      if (actionType === ACTION_TYPES.FOLD) {
        p.stats.foldedToBetCount += 1;
      }
    }
    if (isPreflop) {
      if (facedBet && streetRaisesBefore >= 2) {
        p.stats.faced3Bet += 1;
        if (actionType === ACTION_TYPES.FOLD) p.stats.foldedTo3Bet += 1;
      }
      if (
        actionType === ACTION_TYPES.CALL ||
        actionType === ACTION_TYPES.BET ||
        actionType === ACTION_TYPES.RAISE
      ) {
        if (!p._handVpip) {
          p._handVpip = true;
          p.stats.vpipHands += 1;
        }
      }
      if (actionType === ACTION_TYPES.BET || actionType === ACTION_TYPES.RAISE) {
        this.preflopAggressorSeat = seatIndex;
        if (!p._handPfr) {
          p._handPfr = true;
          p.stats.pfrHands += 1;
        }
      }
    } else if (streetBefore === PHASES.FLOP) {
      if (!facedBet && this.preflopAggressorSeat === seatIndex && this.flopCbetSeat === null) {
        p.stats.cbetOpps += 1;
        if (actionType === ACTION_TYPES.BET) {
          p.stats.cbetCount += 1;
          this.flopCbetSeat = seatIndex;
        }
      } else if (facedBet && this.flopCbetSeat !== null && this.flopCbetSeat !== seatIndex && streetRaisesBefore === 0) {
        p.stats.facedCbet += 1;
        if (actionType === ACTION_TYPES.FOLD) p.stats.foldedToCbet += 1;
      }
    } else if (streetBefore === PHASES.TURN) {
      if (!facedBet && this.flopCbetSeat === seatIndex) {
        p.stats.turnBarrelOpps += 1;
        if (actionType === ACTION_TYPES.BET) p.stats.turnBarrelCount += 1;
      }
    }
    if (actionId) {
      this.processedActionIds.add(actionId);
      if (this.processedActionIds.size > MAX_ACTION_IDS) {
        const first = this.processedActionIds.values().next().value;
        this.processedActionIds.delete(first);
      }
    }
    this.log(seatIndex, logText);
    this.advanceIfRoundComplete();
    return { ok: true };
  }

  showCards(seatIndex, handId) {
    if ((this.phase !== PHASES.HAND_OVER && !this.allInRunout) || !(this.handId > 0)) {
      return fail(ERROR_CODES.ILLEGAL_ACTION, '只能在全下发牌或本手结束后亮牌');
    }
    if (handId != null && handId !== this.handId) {
      return fail(ERROR_CODES.STALE_HAND, '该亮牌请求属于另一手牌');
    }
    const p = this.seats[seatIndex];
    if (!p?.inHand || !Array.isArray(p.holeCards) || p.holeCards.length !== 2) {
      return fail(ERROR_CODES.ILLEGAL_ACTION, '该座位没有可亮出的底牌');
    }
    if (p.shownCards === true || (this.allInRunout && !p.folded)) return { ok: true, alreadyShown: true };
    p.shownCards = true;
    this.log(seatIndex, `${p.nickname} 亮出了底牌 ${fmtCards(p.holeCards)}`);
    return { ok: true };
  }

  // ---------------------------------------------------------------- views

  settledHandView() {
    const settlement = this.settlement ? clone(this.settlement) : null;
    const handActions = this.handActions.map(action => ({ ...action }));
    if (!settlement || !this.projectSettledSeats) return { settlement, handActions };

    // Removed participants still own their past results. Give them view-only
    // indexes outside the chair range, never the live seat of another player.
    const indexes = new Map(this.settledSeatLayout.map(({ handSeat, seatIndex }) => [handSeat, seatIndex]));
    const at = index => indexes.get(index) ?? protocol.MAX_SEATS + index;
    const bySeat = entries => Object.fromEntries(Object.entries(entries).map(([index, amount]) => [at(Number(index)), amount]));
    settlement.seatNames = Object.fromEntries(this.settledSeatLayout.map(({ handSeat, nickname }) => [at(handSeat), nickname]));
    settlement.payouts = bySeat(settlement.payouts);
    settlement.netChange = bySeat(settlement.netChange);
    settlement.pots = settlement.pots.map(pot => ({ ...pot,
      winners: pot.winners.map(at), eligibleSeats: pot.eligibleSeats.map(at), payouts: bySeat(pot.payouts)
    }));
    settlement.showdown = settlement.showdown.map(hand => ({ ...hand, seatIndex: at(hand.seatIndex) }));
    for (const action of handActions) action.seatIndex = at(action.seatIndex);
    return { settlement, handActions };
  }

  getSeatView(viewerSeat, meta = {}) {
    const revealShowdown =
      this.settlement && this.settlement.reason === 'showdown' && this.settlement.handId === this.handId;
    const handOver = this.phase === PHASES.HAND_OVER;
    const canReveal = handOver || this.allInRunout;
    const seats = this.seats.map((p) => {
      if (!p) return null;
      const hasCards = !!(p.inHand && p.holeCards && !p.folded);
      const shownCards = !!p.shownCards;
      const revealed = ((revealShowdown || this.allInRunout) && !p.folded) || (canReveal && shownCards);
      const holeCards = p.inHand && p.holeCards && (p.seatIndex === viewerSeat || revealed)
        ? p.holeCards.slice()
        : null;
      return {
        seatIndex: p.seatIndex,
        nickname: p.nickname,
        isHost: p.isHost,
        isAI: !!p.isAI,
        aiDifficulty: p.aiDifficulty || null,
        avatar: p.avatar || 'bear',
        stats: { ...p.stats },
        connected: p.connected,
        leftTable: p.leftTable,
        stack: p.stack,
        totalBuyIn: p.totalBuyIn,
        rebuyCount: p.rebuyCount,
        netProfit: p.stack - p.totalBuyIn,
        needsRebuy: !p.isAI && p.stack <= 0,
        inHand: !!p.inHand,
        streetBet: p.streetBet,
        totalCommitted: p.totalCommitted,
        folded: p.folded,
        allIn: p.allIn,
        isButton: this.handId > 0 && p.seatIndex === this.buttonSeat,
        hasCards,
        holeCards,
        revealedHandStrength: holeCards !== null && (revealed || (handOver && p.seatIndex === viewerSeat))
          ? describeCurrentHand(p.holeCards, this.board, true)
          : null,
        shownCards,
        canShowCards: canReveal && p.inHand && Array.isArray(p.holeCards) && p.holeCards.length === 2
          && !revealed,
        lastAction: p.lastAction,
        lastActionType: p.lastActionType,
        raiseLevel: p.raiseLevel
      };
    });
    const viewerHoleCards = this.seats[viewerSeat] && this.seats[viewerSeat].inHand
      ? this.seats[viewerSeat].holeCards
      : null;
    const pot = this.potTotal();
    // Folded players' bets also stay out of the collected pot until the street closes.
    const streetBets = BETTING_PHASES.has(this.phase)
      ? seats.reduce((sum, p) => sum + (p?.inHand ? p.streetBet : 0), 0)
      : 0;
    const view = {
      roomId: meta.roomId ?? null,
      roomCode: meta.roomCode ?? null,
      inviteAddress: meta.inviteAddress ?? null,
      inviteText: meta.inviteText ?? null,
      ...meta,
      config: { ...this.config },
      turnTimeLimitSec: this.config.turnTimeLimitSec,
      turnDeadlineMs: meta.turnDeadlineMs ?? null,
      allowCoach: this.config.allowCoach,
      dealerAvatar: this.config.dealerAvatar,
      handId: this.handId,
      phase: this.phase,
      buttonSeat: this.buttonSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      actingSeat: this.actingSeat,
      allInRunout: this.allInRunout,
      allInEquities: this.allInEquities ? clone(this.allInEquities) : null,
      pot,
      collectedPot: Math.max(0, pot - streetBets),
      currentBet: this.currentBet,
      minRaiseIncrement: this.minRaiseIncrement,
      board: this.board.slice(),
      viewerSeat,
      myHandStrength: describeCurrentHand(viewerHoleCards, this.board),
      seats,
      legalActions: viewerSeat === null ? null : this.computeLegalActions(viewerSeat),
      actionLog: this.actionLog.slice(-VIEW_LOG).map((e) => ({ ...e })),
      ...this.settledHandView()
    };
    view.coach = viewerSeat === null ? { available: false } : this.config.allowCoach
      ? coach.analyzeSeatView({ ...view, seats: seats.map((p) => p?.inHand ? p : null) })
      : { available: false, disabledByHost: true };
    return view;
  }

  getState() {
    return clone({
      config: this.config,
      seats: this.seats,
      handId: this.handId,
      phase: this.phase,
      buttonSeat: this.buttonSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      actingSeat: this.actingSeat,
      allInRunout: this.allInRunout,
      allInEquities: this.allInEquities,
      board: this.board,
      deck: this.deck,
      currentBet: this.currentBet,
      minRaiseIncrement: this.minRaiseIncrement,
      fullRaiseCount: this.fullRaiseCount,
      settlement: this.settlement,
      actionLog: this.actionLog,
      processedActionIds: [...this.processedActionIds]
    });
  }

  exportSnapshot() {
    return {
      ...this.getState(),
      ...clone({
        deckPos: this.deckPos,
        streetRaiseCount: this.streetRaiseCount,
        nextButtonAnchor: this.nextButtonAnchor,
        settledSeatLayout: this.settledSeatLayout,
        projectSettledSeats: this.projectSettledSeats,
        handActions: this.handActions,
        preflopAggressorSeat: this.preflopAggressorSeat,
        flopCbetSeat: this.flopCbetSeat,
        logSeq: this.logSeq,
        handStartStacks: this.handStartStacks
      })
    };
  }

  importSnapshot(snapshot) {
    const state = clone(snapshot);
    // Legacy snapshots predate some options; apply the same defaults on restore.
    Object.assign(state.config, protocol.normalizeTournament(state.config));
    const fields = {
      allInRunout: false,
      allInEquities: null,
      nextButtonAnchor: null,
      settledSeatLayout: null,
      projectSettledSeats: false,
      ...state
    };
    for (const p of fields.seats) {
      if (!p) continue;
      p.connected = !!p.isAI;
      p.shownCards = p.shownCards === true;
      if (p.isAI) p.aiPersona = resolveAiPersona(p.aiPersona, this.aiRng);
    }
    const actionIds = new Set(state.processedActionIds);
    for (const key of Object.keys(this.exportSnapshot())) {
      if (key !== 'processedActionIds') this[key] = fields[key];
    }
    this.processedActionIds = actionIds;
  }
}

module.exports = { PokerEngine };
