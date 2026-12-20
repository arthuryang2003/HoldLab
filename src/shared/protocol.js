(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HoldLabProtocol = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PHASES = Object.freeze({
    WAITING: 'waiting',
    PREFLOP: 'preflop',
    FLOP: 'flop',
    TURN: 'turn',
    RIVER: 'river',
    SHOWDOWN: 'showdown',
    HAND_OVER: 'hand_over'
  });

  const PHASE_LABELS = Object.freeze({
    waiting: '等待开局',
    preflop: '翻前',
    flop: '翻牌',
    turn: '转牌',
    river: '河牌',
    showdown: '摊牌',
    hand_over: '本手结束'
  });

  const ACTION_TYPES = Object.freeze({
    FOLD: 'fold',
    CHECK: 'check',
    CALL: 'call',
    BET: 'bet',
    RAISE: 'raise'
  });

  const SEAT_ANGLE_TEMPLATES = {
    2: [Math.PI * 0.5, -Math.PI * 0.72],
    3: [Math.PI * 0.5, Math.PI * 0.96, Math.PI * 0.04],
    4: [Math.PI * 0.5, Math.PI * 0.92, -Math.PI * 0.72, -Math.PI * 0.28],
    5: [Math.PI * 0.5, Math.PI * 0.88, -Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.12],
    6: [Math.PI * 0.5, Math.PI * 0.82, Math.PI * 1.08, -Math.PI * 0.72, -Math.PI * 0.28, Math.PI * 0.18],
    7: [Math.PI * 0.5, Math.PI * 0.78, Math.PI * 1.0, -Math.PI * 0.76, -Math.PI * 0.24, 0.0, Math.PI * 0.22],
    8: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.94, -Math.PI * 0.86, -Math.PI * 0.66, -Math.PI * 0.34, -Math.PI * 0.14, Math.PI * 0.26],
    9: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.96, -Math.PI * 0.86, -Math.PI * 0.67,
      -Math.PI * 0.33, -Math.PI * 0.14, Math.PI * 0.04, Math.PI * 0.26]
  };

  const WALK_RULE_DEFAULTS = Object.freeze({ batCost: 16, jumpCost: 10, punchCost: 8, pickupDelayMs: 1500, maxStamina: 100, sprintCostPerSec: 20 });
  function normalizeWalkRules(rules) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return rules;
    const copy = { ...rules };
    for (const key of ['maxStamina', 'sprintCostPerSec']) {
      if (!Object.hasOwn(copy, key)) copy[key] = WALK_RULE_DEFAULTS[key];
    }
    return copy;
  }
  function isWalkRules(rules) {
    return !!rules && Number.isInteger(rules.maxStamina) && rules.maxStamina >= 50 && rules.maxStamina <= 300 &&
      Number.isInteger(rules.sprintCostPerSec) && rules.sprintCostPerSec >= 0 && rules.sprintCostPerSec <= 60 &&
      ['batCost', 'jumpCost', 'punchCost'].every(key =>
      Number.isInteger(rules[key]) && rules[key] >= 0 && rules[key] <= 100) &&
      Number.isInteger(rules.pickupDelayMs) && rules.pickupDelayMs >= 0 &&
      rules.pickupDelayMs <= 10000 && rules.pickupDelayMs % 100 === 0;
  }

  const SETTLEMENT_DEFAULTS = Object.freeze({ foldMs: 3000, showdownMs: 4500 });
  function isSettlementMs(value) {
    return Number.isInteger(value) && value >= 1000 && value <= 30000 && value % 500 === 0;
  }

  const CLUB_GAMES = typeof module === 'object' && module.exports ? require('../games/registry') : globalThis.HoldLabGames;
  function clubGame(id) {
    return typeof id === 'string' && Object.hasOwn(CLUB_GAMES, id) ? CLUB_GAMES[id] : null;
  }

  const RIICHI_CLOCKS = Object.freeze({
    off: Object.freeze({ base:0, reserve:0, label:'不限时' }),
    flash: Object.freeze({ base:3, reserve:5, label:'3 秒 + 5 秒' }),
    quick: Object.freeze({ base:5, reserve:10, label:'5 秒 + 10 秒' }),
    fixed: Object.freeze({ base:60, reserve:0, label:'60 秒' }),
    study: Object.freeze({ base:300, reserve:0, label:'300 秒' }),
    standard: Object.freeze({ base:5, reserve:20, label:'5 秒 + 20 秒' }),
    relaxed: Object.freeze({ base:10, reserve:30, label:'10 秒 + 30 秒' }),
    long: Object.freeze({ base:15, reserve:60, label:'15 秒 + 60 秒' })
  });
  const CLUB_LAYOUT = Object.freeze({
    lifts: Object.freeze([-7.92, 7.92]), doorZ: 12, doorHalf: 2.55, cabinBack: 20.65,
    cabinHalf: 4.62, cabinHeight: 4.86, cabinCenter: 16.32, chair: 3.82,
    mahjongTable: Object.freeze({ scale: 1.22, halfWidth: 3.07, feltHalf: 2.82 }),
    roomBack: 11, liftCalls: Object.freeze([-4.79, 4.79]), keypadOffset: 0, keypadDepth: 8.40, keypadReach: 4.2,
    terminalPoker: Object.freeze({ x: 0, z: 10.35 }),
    terminalMahjong: Object.freeze({ x: 0, z: 10.35 }),
    poolTable: Object.freeze({ scale: 3.15, halfWidth: 4.39, halfDepth: 2.35, railHeight: 1.16 }),
    poolCueRack: Object.freeze({ x: -9, z: 4, halfWidth: .625, halfDepth: .28, spacing: .26, reach: 1.85 })
  });

  const CLIENT_MSG = Object.freeze({
    FLOOR_CHANGE: 'floor_change',
    WORLD_INTERACT: 'world_interact',
    LIFT_SELECT: 'lift_select',
    FLOOR_ASSIGN: 'floor_assign',
    FLOOR_DELETE: 'floor_delete',
    DESK_CONFIG: 'desk_config',
    VOICE_PRESENCE: 'voice_presence',
    MAHJONG_SEAT: 'mahjong_seat',
    MAHJONG_CONFIG: 'mahjong_config',
    SET_VOICE_SCOPE: 'set_voice_scope',
    POOL_ACTION: 'pool_action',
    FOG_ACTION: 'fog_action',
    FOG_CONFIG: 'fog_config',
    MAHJONG_ACTION: 'mahjong_action',
    VOICE_FRAME: 'voice_frame',
    JOIN: 'join',
    START_HAND: 'start_hand',
    CONFIGURE_GAME: 'configure_game',
    END_GAME: 'end_game',
    SET_BLIND_MINUTES: 'set_blind_minutes',
    ACTION: 'action',
    SHOW_CARDS: 'show_cards',
    SEND_GIFT: 'send_gift',
    SET_AVATAR: 'set_avatar',
    SET_NICKNAME: 'set_nickname',
    SET_DEALER: 'set_dealer',
    SET_PAUSED: 'set_paused',
    SET_TURN_TIME_LIMIT: 'set_turn_time_limit',
    SET_WALK_RULES: 'set_walk_rules',
    SET_SETTLEMENT_TIMES: 'set_settlement_times',
    REBUY: 'rebuy',
    SNG_DECLINE: 'sng_decline',
    SNG_RESTART: 'sng_restart',
    ADD_AI: 'add_ai',
    REMOVE_AI: 'remove_ai',
    STAND_UP: 'stand_up',
    WALK_INPUT: 'walk_input',
    TAKE_SEAT: 'take_seat',
    PEEK_CARDS: 'peek_cards',
    LEAVE_ROOM: 'leave_room',
    HOST_HANDOFF_ACK: 'host_handoff_ack',
    PING: 'ping'
  });

  const SERVER_MSG = Object.freeze({
    FLOOR_STATE: 'floor_state',
    FLOOR_NOTICE: 'floor_notice',
    WORLD_PANEL: 'world_panel',
    LIFT_RIDE: 'lift_ride',
    POOL_STATE: 'pool_state',
    FOG_STATE: 'fog_state',
    NICKNAME_UPDATED: 'nickname_updated',
    MAHJONG_STATE: 'mahjong_state',
    VOICE_FRAME: 'voice_frame',
    WALK_STATE: 'walk_state',
    PEEK_CARDS: 'peek_cards',
    WELCOME: 'welcome',
    STATE: 'state',
    GIFT_EVENT: 'gift_event',
    HOST_HANDOFF: 'host_handoff',
    HOST_MIGRATED: 'host_migrated',
    ROOM_CLOSED: 'room_closed',
    ERROR: 'error',
    PONG: 'pong'
  });

  const GIFT_TYPES = Object.freeze(['rose', 'tomato']);

  const ERROR_CODES = Object.freeze({
    BAD_MESSAGE: 'BAD_MESSAGE',
    ROOM_FULL: 'ROOM_FULL',
    BAD_ROOM_CODE: 'BAD_ROOM_CODE',
    NOT_JOINED: 'NOT_JOINED',
    NOT_HOST: 'NOT_HOST',
    CANNOT_START: 'CANNOT_START',
    NOT_YOUR_TURN: 'NOT_YOUR_TURN',
    STALE_HAND: 'STALE_HAND',
    ILLEGAL_ACTION: 'ILLEGAL_ACTION',
    BAD_AMOUNT: 'BAD_AMOUNT',
    NO_HAND: 'NO_HAND',
    PLAYER_ID_IN_USE: 'PLAYER_ID_IN_USE',
    SEAT_TAKEN: 'SEAT_TAKEN',
    INVALID_SEAT: 'INVALID_SEAT',
    HAND_IN_PROGRESS: 'HAND_IN_PROGRESS',
    CANNOT_REBUY: 'CANNOT_REBUY',
    COACH_DISABLED: 'COACH_DISABLED'
  });

  const SUIT_SYMBOLS = Object.freeze({ s: '♠', h: '♥', d: '♦', c: '♣' });
  const SUIT_COLORS = Object.freeze({ s: 'black', h: 'red', d: 'red', c: 'black' });

  const MAX_SEATS = 9;
  const DEFAULT_CONFIG = Object.freeze({
    smallBlind: 10,
    bigBlind: 20,
    startingStack: 2000,
    maxSeats: 2,
    dealerAvatar: 'miku',
    allowCoach: true,
    turnTimeLimitSec: 0
  });

  function isNumericInput(value) {
    return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  }

  function normalizeBlinds(config) {
    const { bigBlind, smallBlind } = config ?? {};
    if (bigBlind == null || (typeof bigBlind === 'string' && bigBlind.trim() === '')) {
      const small = isNumericInput(smallBlind) ? Math.floor(Number(smallBlind)) : NaN;
      if (Number.isSafeInteger(small) && Number.isSafeInteger(small * 2)) {
        const normalizedSmall = Math.max(1, small);
        return { smallBlind: normalizedSmall, bigBlind: normalizedSmall * 2 };
      }
    } else {
      const big = isNumericInput(bigBlind) ? Math.floor(Number(bigBlind)) : NaN;
      if (Number.isSafeInteger(big) && big < Number.MAX_SAFE_INTEGER) {
        const normalizedBig = Math.max(2, Math.ceil(big / 2) * 2);
        return { smallBlind: normalizedBig / 2, bigBlind: normalizedBig };
      }
    }
    return { smallBlind: DEFAULT_CONFIG.smallBlind, bigBlind: DEFAULT_CONFIG.bigBlind };
  }

  const schedules = {
    slow: [100,120,150,200,250,300,400,500,600,800],
    standard: [100,150,200,300,400,500,600,800],
    // Keep whole multiples of the opening blind, including every tenfold milestone.
    fast: [100,200,300,500]
  };
  const maxBB = 1000000000000;
  function normalizeTournament(config = {}) {
    if (config.mode !== 'sng') return { mode: 'cash' };
    const s = config.sng || {};
    const integer = (raw, fallback, max) => Number.isInteger(+raw) && +raw >= 1 && +raw <= max ? +raw : fallback;
    const minutes = integer(s.minutes, 5, 60);
    const initialBB = Math.min(maxBB, normalizeBlinds({bigBlind:s.initialBB ?? normalizeBlinds(config).bigBlind}).bigBlind);
    const speed = ['slow','standard','fast','custom'].includes(s.speed) ? s.speed : 'standard';
    const levels = [];
    if (speed === 'custom') {
      const rows = Array.isArray(s.levels) ? s.levels.slice(0,64) : [];
      levels.push({bb:initialBB, minutes:integer(rows[0]?.minutes,minutes,60)});
      for (const row of rows.slice(1)) {
        const bb = integer(row?.bb,0,maxBB);
        if (bb > levels.at(-1).bb && bb % 2 === 0) levels.push({bb,minutes:integer(row.minutes,minutes,60)});
      }
    }
    const perHand = s.perHand === true;
    const maxLevel = integer(s.maxLevel, null, Number.MAX_SAFE_INTEGER);
    const allowLateJoin = s.allowLateJoin !== false;
    return {mode:'sng', sng:{initialBB, entries:integer(s.entries,3,10), minutes, speed, levels, perHand, maxLevel, allowLateJoin}};
  }

  // Levels are one-based. Always scale the opening blind, never the live blind.
  function blindLevel(config, level) {
    const s = normalizeTournament({...config,mode:'sng'}).sng;
    const i = Math.min(s.maxLevel ?? Infinity, Math.max(1, Math.floor(Number(level) || 1))) - 1;
    if (s.levels[i]) return s.levels[i];
    const table = schedules[s.speed];
    let bb = s.initialBB;
    if (table) {
      // Enforce a strictly increasing even BB even for a 1/2 opener.
      for (let k=1; k<=i && bb<maxBB; k++) {
        const target = s.initialBB * table[k % table.length] * 10 ** Math.floor(k/table.length) / 100;
        bb = Math.max(bb+2, Math.round(target/2)*2);
      }
    } else {
      bb = (s.levels.at(-1)?.bb ?? bb) * 2 ** (i - Math.max(0,s.levels.length-1));
    }
    return {bb:Math.min(maxBB,bb), minutes:s.minutes};
  }

  function normalizeTurnTimeLimit(raw) {
    const seconds = isNumericInput(raw) ? Number(raw) : NaN;
    return [30, 45, 60].includes(seconds) ? seconds : DEFAULT_CONFIG.turnTimeLimitSec;
  }

  function generateClientUid() {
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let uid = 'HL-';
    for (let i = 0; i < 6; i++) {
      uid += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return uid;
  }

  const AVATARS = Object.freeze([
    { id: 'bear', name: '布偶熊', emoji: '🐻', color: '#c68642' },
    { id: 'shark', name: '波波鲨', emoji: '🦈', color: '#4da6d6' },
    { id: 'lion', name: '毛球狮', emoji: '🦁', color: '#e6a23c' },
    { id: 'shiba', name: '招财柴', emoji: '🐕', color: '#d9914c' },
    { id: 'fox', name: '九尾狐', emoji: '🦊', color: '#e87a4a' },
    { id: 'rabbit', name: '团子兔', emoji: '🐰', color: '#f2a6c2' }
  ].map((item) => Object.freeze(item)));

  const DEALER_AVATARS = Object.freeze([
    { id: 'miku', name: '苍音', accent: '#39c5bb', subtitle: '高级荷官' },
    { id: 'sakura', name: '樱咲', accent: '#f48fb1', subtitle: '贵宾荷官' },
    { id: 'yuki', name: '白雪', accent: '#90caf9', subtitle: '首席荷官' }
  ].map((item) => Object.freeze(item)));

  const AI_DIFFICULTIES = Object.freeze([
    { id: 'beginner', name: '入门' },
    { id: 'standard', name: '标准' },
    { id: 'advanced', name: '进阶' }
  ].map((item) => Object.freeze(item)));

  const PLAYER_TAGS = Object.freeze([
    { id: 'tag', label: '紧凶', color: '#e74c3c' },
    { id: 'lag', label: '松凶', color: '#e67e22' },
    { id: 'nit', label: '紧弱', color: '#7f8c8d' },
    { id: 'loose_passive', label: '松弱', color: '#2ecc71' },
    { id: 'calling_station', label: '跟注站', color: '#3498db' },
    { id: 'maniac', label: '傻凶', color: '#9b59b6' }
  ].map((item) => Object.freeze(item)));

  const DEFAULT_PORT = 37890;

  function parseRoomCodeTarget(raw) {
    if (typeof raw !== 'string') return null;
    const code = raw.trim().toUpperCase();
    if (/^[A-Z0-9]{4,12}$/.test(code)) return { roomCode: code, port: DEFAULT_PORT };

    const match = /^([A-Z0-9]{4,12})-(\d{2,5})$/.exec(code);
    if (!match) return null;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535 ? { roomCode: match[1], port } : null;
  }

  function isRoomCodeOnly(raw) {
    return Boolean(parseRoomCodeTarget(raw));
  }

  function formatRoomShareCode(roomCode, port, transport) {
    // EOS lobbies use the bare code. Keep the port even when it is the
    // default for routed LAN/EasyTier invites. Legacy callers omit transport.
    if (transport === 'eos') return roomCode;
    if (transport === 'easytier') return `${roomCode}-${port || DEFAULT_PORT}`;
    return port && port !== DEFAULT_PORT ? `${roomCode}-${port}` : roomCode;
  }

  function formatCard(card) {
    if (typeof card !== 'string' || card.length !== 2) {
      return { rank: '?', suit: '?', suitSymbol: '?', color: 'black', display: '??' };
    }
    const rawRank = card[0].toUpperCase();
    const suit = card[1].toLowerCase();
    const rank = rawRank === 'T' ? '10' : rawRank;
    const suitSymbol = SUIT_SYMBOLS[suit] || '?';
    const color = SUIT_COLORS[suit] || 'black';
    return { rank, suit, suitSymbol, color, display: `${rank}${suitSymbol}` };
  }

  /**
   * pot: chips already in the pot including the opponent's latest bet (P).
   * callAmount: chips needed to call (C). Required equity = C / (P + C).
   * Example: pot 120 (80 + opponent bet 40), call 40 -> 3:1, 25.0%.
   */
  function computePotOdds(pot, callAmount) {
    const safePot = Math.max(0, Number(pot) || 0);
    const safeCall = Math.max(0, Number(callAmount) || 0);
    if (safeCall <= 0) return null;
    const potAfterCall = safePot + safeCall;
    const requiredEquityPct = (safeCall / potAfterCall) * 100;
    const ratio = safePot / safeCall;
    const ratioText = Number.isInteger(ratio) ? `${ratio}∶1` : `${ratio.toFixed(1)}∶1`;
    return {
      callAmount: safeCall,
      potAfterCall,
      ratioText,
      requiredEquityPct,
      requiredEquityDisplay: `${requiredEquityPct.toFixed(1)}%`
    };
  }

  /**
   * Live preview for a bet/raise before confirming.
   * legalActions: SeatView.legalActions
   * Example: myStreetBet 20, target 80, canRaise -> additionalChips 60,
   * buttonText "加注到 80", detailText "再投入 60".
   */
  function computeBetPreview(legalActions, rawTargetStreetBet) {
    if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) {
      return {
        valid: false,
        actionType: null,
        targetStreetBet: 0,
        additionalChips: 0,
        buttonText: '不可下注',
        detailText: '',
        previewText: '当前不可下注或加注',
        isAllIn: false
      };
    }

    const actionType = legalActions.canRaise ? ACTION_TYPES.RAISE : ACTION_TYPES.BET;
    const minTarget = legalActions.minTargetStreetBet;
    const maxTarget = legalActions.maxTargetStreetBet;
    const myStreetBet = legalActions.myStreetBet || 0;
    const verb = actionType === ACTION_TYPES.RAISE ? '加注到' : '下注';

    const parsed = Math.floor(Number(rawTargetStreetBet));
    if (rawTargetStreetBet === '' || rawTargetStreetBet === null || !Number.isFinite(parsed)) {
      return {
        valid: false,
        actionType,
        targetStreetBet: minTarget,
        additionalChips: Math.max(0, minTarget - myStreetBet),
        buttonText: '金额无效',
        detailText: `允许范围 ${minTarget} – ${maxTarget}`,
        previewText: `请输入 ${minTarget} 到 ${maxTarget} 之间的整数`,
        isAllIn: false
      };
    }

    const betUnit = Math.max(1, Number(legalActions.betUnit) || 1);
    const unitValid = parsed === maxTarget || parsed % betUnit === 0;
    const valid = parsed >= minTarget && parsed <= maxTarget && unitValid;
    const additionalChips = Math.max(0, parsed - myStreetBet);
    const isAllIn = parsed === maxTarget;
    const buttonText = isAllIn ? `全下 ${parsed}` : `${verb} ${parsed}`;
    const detailText = `再投入 ${additionalChips}`;
    const previewText = valid
      ? `${buttonText}，${detailText}`
      : parsed >= minTarget && parsed <= maxTarget
        ? `金额须为 ${betUnit} 的整数倍，或全下 ${maxTarget}`
        : `金额超出允许范围（${minTarget} – ${maxTarget}）`;

    return { valid, actionType, targetStreetBet: parsed, additionalChips, buttonText, detailText, previewText, isAllIn };
  }

  /**
   * Quick sizing targets (street totals) within the legal range.
   * pot: total pot including all current street bets, before calling.
   * options: table phase and big/small blind for preflop sizing and unit snapping.
   */
  function computeQuickBetTargets(legalActions, pot, currentBet, options) {
    if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return [];
    const minT = legalActions.minTargetStreetBet;
    const maxT = legalActions.maxTargetStreetBet;
    const callAmount = legalActions.callAmount || 0;
    const potAfterCall = (pot || 0) + callAmount;
    const base = Math.max(currentBet || 0, legalActions.myStreetBet || 0);
    const unit = Math.max(1, Math.round(Number(options?.smallBlind) || Number(legalActions.betUnit) || DEFAULT_CONFIG.smallBlind || 1));
    const snap = (val) => Math.round(val / unit) * unit;
    const sizeTarget = (ratio) => snap(base + potAfterCall * ratio);
    let firstTarget = { id: 'third', label: '1/3 池', target: sizeTarget(1 / 3) };
    if (options?.phase === PHASES.PREFLOP) {
      const bigBlind = Number(options.bigBlind);
      const effectiveBigBlind = bigBlind > 0 ? bigBlind : DEFAULT_CONFIG.bigBlind;
      firstTarget = { id: 'three_bb', label: '3 大盲', target: snap(effectiveBigBlind * 3) };
    }

    const candidates = [
      firstTarget,
      { id: 'half', label: '半池', target: sizeTarget(1 / 2) },
      { id: 'two_thirds', label: '2/3 池', target: sizeTarget(2 / 3) },
      { id: 'pot', label: '满池', target: sizeTarget(1) }
    ];

    const seen = new Set();
    const targets = candidates.filter((item) => {
      if (item.target < minT || item.target >= maxT || seen.has(item.target)) return false;
      seen.add(item.target);
      return true;
    });
    targets.push({ id: 'allin', label: '全下', target: maxT });
    return targets;
  }

  // bestFive is in evaluator order. Only describe cards visible at showdown.
  function describeRevealedHighCard(hand, holeCards) {
    if (!hand?.bestFive?.length || !holeCards?.length) return '高牌';
    const included = hand.bestFive.filter(card => holeCards.includes(card));
    if (!included.length) return '高牌 · 公共牌';
    const ranks = included.map(card => formatCard(card).rank);
    if (included[0] === hand.bestFive[0]) return '高牌 ' + ranks[0];
    return '高牌 · 底牌 ' + ranks.join('/');
  }

  function newActionId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return `a-${Date.now().toString(36)}-${rand}`;
  }

  return {
    PHASES,
    PHASE_LABELS,
    ACTION_TYPES,
    SEAT_ANGLE_TEMPLATES,
    CLUB_LAYOUT,
    CLUB_GAMES,
    RIICHI_CLOCKS,
    clubGame,
    WALK_RULE_DEFAULTS,
    normalizeWalkRules,
    isWalkRules,
    SETTLEMENT_DEFAULTS,
    isSettlementMs,
    CLIENT_MSG,
    SERVER_MSG,
    GIFT_TYPES,
    ERROR_CODES,
    SUIT_SYMBOLS,
    SUIT_COLORS,
    DEFAULT_CONFIG,
    MAX_SEATS,
    DEFAULT_PORT,
    AVATARS,
    DEALER_AVATARS,
    AI_DIFFICULTIES,
    PLAYER_TAGS,
    normalizeBlinds,
    normalizeTournament,
    blindLevel,
    normalizeTurnTimeLimit,
    generateClientUid,
    parseRoomCodeTarget,
    isRoomCodeOnly,
    formatRoomShareCode,
    formatCard,
    describeRevealedHighCard,
    computePotOdds,
    computeBetPreview,
    computeQuickBetTargets,
    newActionId
  };
});
