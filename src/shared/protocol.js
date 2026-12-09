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

  const CLIENT_MSG = Object.freeze({
    JOIN: 'join',
    START_HAND: 'start_hand',
    ACTION: 'action',
    SET_DEALER: 'set_dealer',
    PING: 'ping'
  });

  const SERVER_MSG = Object.freeze({
    WELCOME: 'welcome',
    STATE: 'state',
    ERROR: 'error',
    PONG: 'pong'
  });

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
    NO_HAND: 'NO_HAND'
  });

  const SUIT_SYMBOLS = Object.freeze({ s: '♠', h: '♥', d: '♦', c: '♣' });
  const SUIT_COLORS = Object.freeze({ s: 'black', h: 'red', d: 'red', c: 'black' });

  const DEFAULT_CONFIG = Object.freeze({
    smallBlind: 10,
    bigBlind: 20,
    startingStack: 2000,
    maxSeats: 2,
    dealerAvatar: 'miku'
  });

  const AVATARS = Object.freeze([
    { id: 'bear', name: '布偶熊', emoji: '🐻', color: '#c68642' },
    { id: 'shark', name: '波波鲨', emoji: '🦈', color: '#4da6d6' },
    { id: 'lion', name: '毛球狮', emoji: '🦁', color: '#e6a23c' },
    { id: 'shiba', name: '招财柴', emoji: '🐕', color: '#d9914c' },
    { id: 'fox', name: '九尾狐', emoji: '🦊', color: '#e87a4a' },
    { id: 'rabbit', name: '团子兔', emoji: '🐰', color: '#f2a6c2' }
  ].map((item) => Object.freeze(item)));

  const DEALER_AVATARS = Object.freeze([
    { id: 'miku', name: '苍音（双马尾歌姬风）', accent: '#39c5bb', subtitle: '青葱双马尾 · 活力发牌娘' },
    { id: 'sakura', name: '樱咲（和服少女风）', accent: '#f48fb1', subtitle: '绯樱振袖 · 雀魂风荷官' },
    { id: 'yuki', name: '白雪（猫耳女仆风）', accent: '#90caf9', subtitle: '银发猫耳 · 优雅侍者' }
  ].map((item) => Object.freeze(item)));

  const AI_DIFFICULTIES = Object.freeze([
    { id: 'beginner', name: '入门' },
    { id: 'standard', name: '标准' },
    { id: 'advanced', name: '进阶' }
  ].map((item) => Object.freeze(item)));

  const PLAYER_TAGS = Object.freeze([
    { id: 'tag', label: '紧凶 TAG', color: '#e74c3c' },
    { id: 'lag', label: '松凶 LAG', color: '#e67e22' },
    { id: 'station', label: '跟注站', color: '#3498db' },
    { id: 'rock', label: '岩石紧弱', color: '#7f8c8d' },
    { id: 'maniac', label: '疯狂浪打', color: '#9b59b6' },
    { id: 'fish', label: '娱乐玩家', color: '#2ecc71' }
  ].map((item) => Object.freeze(item)));

  const DEFAULT_PORT = 37890;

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

    const valid = parsed >= minTarget && parsed <= maxTarget;
    const additionalChips = Math.max(0, parsed - myStreetBet);
    const isAllIn = parsed === maxTarget;
    const buttonText = isAllIn ? `全下 ${parsed}` : `${verb} ${parsed}`;
    const detailText = `再投入 ${additionalChips}`;
    const previewText = valid
      ? `${buttonText}，${detailText}`
      : `金额超出允许范围（${minTarget} – ${maxTarget}）`;

    return { valid, actionType, targetStreetBet: parsed, additionalChips, buttonText, detailText, previewText, isAllIn };
  }

  /**
   * Quick sizing targets (street totals) clamped to the legal range.
   * pot: total pot including all current street bets.
   */
  function computeQuickBetTargets(legalActions, pot, currentBet) {
    if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return [];
    const minT = legalActions.minTargetStreetBet;
    const maxT = legalActions.maxTargetStreetBet;
    const callAmt = legalActions.callAmount || 0;
    const potAfterCall = (pot || 0) + callAmt;
    const base = Math.max(currentBet || 0, legalActions.myStreetBet || 0);
    const clamp = (val) => Math.min(maxT, Math.max(minT, Math.round(val)));

    const candidates = [
      { id: 'min', label: legalActions.canRaise ? '最小加注' : '最小下注', target: minT },
      { id: 'half', label: '1/2 池', target: clamp(base + potAfterCall * 0.5) },
      { id: 'two_thirds', label: '2/3 池', target: clamp(base + potAfterCall * (2 / 3)) },
      { id: 'pot', label: '满池', target: clamp(base + potAfterCall) },
      { id: 'allin', label: '全下', target: maxT }
    ];

    const seen = new Set();
    return candidates.filter((item) => {
      if (seen.has(item.target)) return false;
      seen.add(item.target);
      return true;
    });
  }

  function newActionId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return `a-${Date.now().toString(36)}-${rand}`;
  }

  return {
    PHASES,
    PHASE_LABELS,
    ACTION_TYPES,
    CLIENT_MSG,
    SERVER_MSG,
    ERROR_CODES,
    SUIT_SYMBOLS,
    SUIT_COLORS,
    DEFAULT_CONFIG,
    DEFAULT_PORT,
    AVATARS,
    DEALER_AVATARS,
    AI_DIFFICULTIES,
    PLAYER_TAGS,
    formatCard,
    computePotOdds,
    computeBetPreview,
    computeQuickBetTargets,
    newActionId
  };
});
