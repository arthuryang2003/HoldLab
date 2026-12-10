'use strict';

const { isValidCard } = require('./deck');
const { PHASES, DEFAULT_CONFIG, computePotOdds } = require('../shared/protocol');
const { analyzeHandOdds, analyzeDraws } = require('./handOdds');
const { solvePreflopGto } = require('./gtoPreflopData');
const { analyzeLocalBookStrategy } = require('./localBookStrategy');

const POSITION_NAMES = {
  2: ['BTN', 'BB'],
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  7: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'HJ', 'CO'],
  8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'LJ', 'HJ', 'CO']
};

function seatPotOdds(view, player) {
  const call = view.legalActions?.callAmount;
  if (!(call > 0)) return null;
  let pot = view.pot;
  const players = (view.seats || []).filter(Boolean);
  if (players.length > 0 && players.every((seat) => Number.isFinite(seat.totalCommitted))) {
    const cap = (player.totalCommitted || 0) + call;
    const committed = players.reduce((sum, seat) => sum + seat.totalCommitted, 0);
    if (committed === pot) {
      pot = players.reduce((sum, seat) => sum + Math.min(seat.totalCommitted, cap), 0);
    }
  }
  const odds = computePotOdds(pot, call);
  const { potAfterCall, ratioText, requiredEquityDisplay } = odds;
  return {
    ...odds,
    explanation: `补 ${call} 争总池 ${potAfterCall} · 需胜率 ${requiredEquityDisplay}（${ratioText}）`
  };
}

function resolveTablePosition(view, players) {
  if (view.viewerSeat === view.buttonSeat) return 'BTN';
  if (view.viewerSeat === view.sbSeat) return 'SB';
  if (view.viewerSeat === view.bbSeat) return 'BB';
  const clockwise = players.map((seat) => seat.seatIndex).sort((a, b) => a - b);
  const buttonIndex = clockwise.indexOf(view.buttonSeat);
  const seatIndex = clockwise.indexOf(view.viewerSeat);
  if (buttonIndex < 0 || seatIndex < 0) return null;
  return POSITION_NAMES[players.length]?.[(seatIndex - buttonIndex + players.length) % players.length] || null;
}

function buildGtoEntry(view, position, activeCount) {
  const board = view.board || [];
  const isPreflop = board.length === 0 || view.phase === PHASES.PREFLOP;

  if (!view.legalActions) {
    return {
      source: isPreflop ? 'GTO 翻前数据库' : 'GTO 翻后求解器',
      matched: false,
      status: 'idle',
      spotLabel: '等待行动',
      actions: [],
      summary: '当前未轮到你行动',
      reason: '',
      limitations: '轮到你行动时将自动匹配 GTO 策略。'
    };
  }

  if (isPreflop) {
    const res = solvePreflopGto(view, { position });
    return {
      ...res,
      status: res.matched ? 'ready' : 'unavailable',
      canSolvePostflop: false
    };
  }

  if (activeCount > 2) {
    return {
      source: 'GTO 翻后求解器',
      matched: false,
      status: 'multiway',
      canSolvePostflop: false,
      spotLabel: `多人底池（${activeCount}人）`,
      actions: [],
      summary: '多人池无标准单挑 GTO 解',
      reason: '',
      limitations: '当前为多人底池（3人及以上），开源求解器仅支持单挑 GTO 均衡，建议参考下方「本土实战策略」与「DeepSeek AI 教练」。'
    };
  }

  const compactSeats = (view.seats || []).map((seat) => {
    if (!seat) return null;
    return {
      seatIndex: seat.seatIndex,
      nickname: seat.nickname,
      stack: seat.stack,
      streetBet: seat.streetBet,
      totalCommitted: seat.totalCommitted,
      folded: seat.folded,
      allIn: seat.allIn,
      isButton: seat.isButton,
      holeCards: seat.seatIndex === view.viewerSeat ? seat.holeCards : null
    };
  });

  return {
    source: 'GTO 翻后求解器',
    matched: false,
    status: 'pending',
    canSolvePostflop: true,
    spotLabel: `${position || ''} 单挑翻后`.trim(),
    actions: [],
    summary: '正在后台求解翻后 GTO…',
    reason: '',
    limitations: null,
    solverInput: {
      view: {
        handId: view.handId,
        phase: view.phase,
        board: board.slice(),
        pot: view.pot,
        currentBet: view.currentBet,
        buttonSeat: view.buttonSeat,
        sbSeat: view.sbSeat,
        bbSeat: view.bbSeat,
        viewerSeat: view.viewerSeat,
        actingSeat: view.actingSeat,
        config: view.config ? { ...view.config } : { ...DEFAULT_CONFIG },
        seats: compactSeats,
        legalActions: { ...view.legalActions },
        handActions: Array.isArray(view.handActions) ? view.handActions.slice() : [],
        actionLog: Array.isArray(view.actionLog) ? view.actionLog.slice(-24) : []
      }
    }
  };
}

function toLegacyStrategy(gto, localStrategy) {
  if (gto && gto.matched && Array.isArray(gto.actions) && gto.actions.length > 0) {
    return {
      source: gto.source || 'GTO 翻前数据库',
      matched: true,
      summary: gto.summary || gto.actions.map((a) => `${a.label} ${a.freqPct}%`).join('，'),
      reason: gto.reason || '',
      actions: gto.actions
    };
  }
  const primary = localStrategy?.primaryAction;
  return {
    source: localStrategy?.source || '本土实战策略',
    matched: false,
    summary: primary?.label || '等待行动',
    reason: localStrategy?.reason || '',
    actions: primary ? [{ ...primary, freqPct: 100 }] : []
  };
}

function buildSpotSummary(view, player, holes, board, position, activeCount, spr, potOdds, handOdds, draws, combinedDraws, gto, localStrategy) {
  const opponents = (view.seats || [])
    .filter((s) => s && s.seatIndex !== view.viewerSeat)
    .map((s) => ({
      seatIndex: s.seatIndex,
      nickname: s.nickname,
      stack: s.stack,
      streetBet: s.streetBet,
      totalCommitted: s.totalCommitted,
      folded: s.folded,
      allIn: s.allIn,
      isButton: s.isButton,
      lastAction: s.lastAction,
      stats: s.stats || {}
    }));

  return {
    handId: view.handId,
    phase: view.phase,
    board: board.slice(),
    holeCards: holes.slice(),
    position,
    activeCount,
    pot: view.pot,
    currentBet: view.currentBet,
    bigBlind: view.config?.bigBlind || DEFAULT_CONFIG.bigBlind,
    myStack: player.stack,
    spr,
    legalActions: view.legalActions ? { ...view.legalActions } : null,
    potOdds: potOdds ? { ratioText: potOdds.ratioText, requiredEquityPct: potOdds.requiredEquityPct, callAmount: potOdds.callAmount, potAfterCall: potOdds.potAfterCall } : null,
    handOdds: handOdds.slice(0, 9).map((h) => ({
      label: h.label,
      achieved: h.achieved,
      nextStreetPct: h.nextStreetPct,
      riverPct: h.riverPct
    })),
    draws: draws.map((d) => ({
      label: d.label,
      outsCount: d.outsCount,
      turnPct: d.turnPct,
      riverPct: d.riverPct
    })),
    combinedDraws: combinedDraws ? { outsCount: combinedDraws.outsCount, turnPct: combinedDraws.turnPct, riverPct: combinedDraws.riverPct } : null,
    opponents,
    handActions: Array.isArray(view.handActions) ? view.handActions.slice(-20) : [],
    gto: gto ? { source: gto.source, matched: gto.matched, status: gto.status, spotLabel: gto.spotLabel, actions: gto.actions, summary: gto.summary, limitations: gto.limitations } : null,
    localStrategy: localStrategy ? {
      source: localStrategy.source,
      primaryAction: localStrategy.primaryAction,
      ruleIds: localStrategy.ruleIds,
      ruleLabels: localStrategy.ruleLabels,
      sourcePages: localStrategy.sourcePages,
      conditions: localStrategy.conditions,
      evidence: localStrategy.evidence,
      limitations: localStrategy.limitations,
      reason: localStrategy.reason
    } : null
  };
}

function analyzeSeatView(view) {
  const player = view?.seats?.[view.viewerSeat];
  const holes = player?.holeCards;
  if (
    view?.phase === PHASES.WAITING ||
    view?.handId === 0 ||
    !Array.isArray(holes) ||
    holes.length !== 2 ||
    !holes.every(isValidCard)
  ) {
    return {
      available: false,
      potOdds: null,
      handOdds: [],
      targets: [],
      draws: [],
      combinedDraws: null,
      gto: null,
      localStrategy: null,
      strategy: null,
      spotSummary: null
    };
  }

  const board = Array.isArray(view.board) ? view.board : [];
  const players = (view.seats || []).filter(Boolean);
  const activeOpponents = players.filter((s) => s.seatIndex !== view.viewerSeat && !s.folded);
  const activeCount = (player.folded ? 0 : 1) + activeOpponents.length;
  const position = resolveTablePosition(view, players);
  const maxOppStack = activeOpponents.length ? Math.max(...activeOpponents.map((s) => s.stack || 0)) : (player.stack || 0);
  const effStack = Math.min(player.stack || 0, maxOppStack);
  const spr = view.pot > 0 ? Number((effStack / view.pot).toFixed(2)) : null;

  const potOdds = seatPotOdds(view, player);
  const handOdds = analyzeHandOdds(holes, board);
  const drawResult = analyzeDraws(holes, board);
  const draws = drawResult.draws || [];
  const combinedDraws = drawResult.combined || null;

  const gto = buildGtoEntry(view, position, activeCount);
  const localStrategy = analyzeLocalBookStrategy(view, {
    potOdds,
    handOdds,
    draws,
    combinedDraws,
    handActions: view.handActions,
    position,
    activeCount,
    spr
  });
  const strategy = toLegacyStrategy(gto, localStrategy);
  const spotSummary = buildSpotSummary(
    view, player, holes, board, position, activeCount, spr,
    potOdds, handOdds, draws, combinedDraws, gto, localStrategy
  );

  return {
    available: true,
    potOdds,
    handOdds,
    targets: handOdds,
    draws,
    combinedDraws,
    gto,
    localStrategy,
    strategy,
    spotSummary
  };
}

module.exports = { analyzeSeatView };
