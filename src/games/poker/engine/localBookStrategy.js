'use strict';

const { RANKS, SUITS, createDeck, isValidCard } = require('./deck');
const { CATEGORY, evaluateHand } = require('./evaluator');
const {
  PHASES,
  ACTION_TYPES,
  DEFAULT_CONFIG,
  computePotOdds,
  computeBetPreview
} = require('../../../shared/protocol');

const DECK = createDeck();
const STRAIGHT_MASKS = [0x100f, ...Array.from({ length: 9 }, (_, i) => 31 << i)];

const POSITION_NAMES = {
  2: ['BTN', 'BB'],
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  7: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'HJ', 'CO'],
  8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'LJ', 'HJ', 'CO'],
  9: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO']
};

const RULES = {
  'PF-01': { label: 'PF-01 率先开池', pages: 'p.65–74、77–82' },
  'PF-02': { label: 'PF-02 前注与抓头注', pages: 'p.56–64、71–74' },
  'PF-03': { label: 'PF-03 深筹码', pages: 'p.61–62、73、89–93、103–105' },
  'PF-04': { label: 'PF-04 隔离 Limp', pages: 'p.75–82' },
  'PF-05': { label: 'PF-05 面对开池', pages: 'p.83–96' },
  'PF-06': { label: 'PF-06 面对 3-Bet', pages: 'p.97–110' },
  'PF-07': { label: 'PF-07 大盲防守', pages: 'p.111–117、122–124' },
  'PF-08': { label: 'PF-08 小盲与盲位对抗', pages: 'p.118–127' },
  'PF-09': { label: 'PF-09 鱿鱼附加玩法', pages: 'p.63–64、128–142' },
  'FL-01': { label: 'FL-01 翻牌持续下注', pages: 'p.144–162' },
  'FL-02': { label: 'FL-02 应对持续下注', pages: 'p.163–169' },
  'FL-03': { label: 'FL-03 无位置主动领打', pages: 'p.169–172' },
  'FL-04': { label: 'FL-04 多人翻牌池', pages: 'p.172–183' },
  'FL-05': { label: 'FL-05 3-Bet 底池', pages: 'p.271–277' },
  'FL-06': { label: 'FL-06 慢打', pages: 'p.260–270' },
  'TU-01': { label: 'TU-01 判断转牌变化', pages: 'p.184–190' },
  'TU-02': { label: 'TU-02 二次下注与刹车', pages: 'p.190–200' },
  'TU-03': { label: 'TU-03 延迟持续下注', pages: 'p.200–208、213–217' },
  'TU-04': { label: 'TU-04 应对二次下注', pages: 'p.208–231' },
  'RI-01': { label: 'RI-01 河牌价值/诈唬/过牌', pages: 'p.232–243' },
  'RI-02': { label: 'RI-02 河牌抓诈唬', pages: 'p.244–249、293–296' },
  'RI-03': { label: 'RI-03 河牌多人/超池', pages: 'p.249–259' }
};

const SAMPLE_MIN = 8;

function rankIndex(card) {
  return RANKS.indexOf(card[0].toUpperCase());
}

function suitIndex(card) {
  return SUITS.indexOf(card[1].toLowerCase());
}

function popCount(mask) {
  let n = 0;
  for (let m = mask; m; m &= m - 1) n++;
  return n;
}

function inferPosition(view, players) {
  if (!players.length) return null;
  if (view.viewerSeat === view.buttonSeat) return 'BTN';
  if (players.length > 2 && view.viewerSeat === view.sbSeat) return 'SB';
  if (view.viewerSeat === view.bbSeat) return 'BB';
  const clockwise = players.map((s) => s.seatIndex).sort((a, b) => a - b);
  const btnIdx = clockwise.indexOf(view.buttonSeat);
  const seatIdx = clockwise.indexOf(view.viewerSeat);
  if (btnIdx < 0 || seatIdx < 0) return null;
  return POSITION_NAMES[players.length]?.[(seatIdx - btnIdx + players.length) % players.length] || null;
}

function postflopOrder(view, players) {
  const clockwise = players.map((s) => s.seatIndex).sort((a, b) => a - b);
  const btnIdx = clockwise.indexOf(view.buttonSeat);
  if (btnIdx < 0) return clockwise;
  // Postflop starts from first seat left of button, ending at button
  const ordered = [];
  for (let i = 1; i <= clockwise.length; i++) {
    ordered.push(clockwise[(btnIdx + i) % clockwise.length]);
  }
  return ordered;
}

function isHeroInPosition(view, players, activeOpponents) {
  if (!activeOpponents.length) return true;
  const order = postflopOrder(view, players);
  const heroPos = order.indexOf(view.viewerSeat);
  if (heroPos < 0) return false;
  return activeOpponents.every((opp) => order.indexOf(opp.seatIndex) < heroPos);
}

function computeContestablePot(view, player) {
  const call = view.legalActions?.callAmount || 0;
  let pot = Math.max(0, Number(view.pot) || 0);
  const players = (view.seats || []).filter((seat) => seat && seat.inHand !== false);
  if (call > 0 && players.length > 0 && players.every((s) => Number.isFinite(s.totalCommitted))) {
    const cap = (player.totalCommitted || 0) + call;
    const totalCommittedSum = players.reduce((sum, s) => sum + s.totalCommitted, 0);
    if (totalCommittedSum === pot) {
      pot = players.reduce((sum, s) => sum + Math.min(s.totalCommitted, cap), 0);
    }
  }
  return pot;
}

function derivePotOdds(view, player, context) {
  if (context && context.potOdds) return context.potOdds;
  const call = view.legalActions?.callAmount || 0;
  if (call <= 0) return null;
  const contestablePot = computeContestablePot(view, player);
  return computePotOdds(contestablePot, call);
}

function parseActionLogEntry(entry) {
  if (entry.actionType) return entry;
  const text = entry.text || '';
  if (/小盲|大盲|前注|抓头/.test(text)) {
    return { ...entry, actionType: 'forced', isForced: true };
  }
  const raiseMatch = text.match(/加注到 (\d+)/);
  if (raiseMatch) {
    return {
      ...entry,
      actionType: ACTION_TYPES.RAISE,
      targetStreetBet: Number(raiseMatch[1]),
      isForced: false
    };
  }
  const betMatch = text.match(/下注 (\d+)/);
  if (betMatch) {
    return {
      ...entry,
      actionType: ACTION_TYPES.BET,
      targetStreetBet: Number(betMatch[1]),
      isForced: false
    };
  }
  const callMatch = text.match(/跟注 (\d+)/);
  if (callMatch) {
    return {
      ...entry,
      actionType: ACTION_TYPES.CALL,
      added: Number(callMatch[1]),
      isForced: false,
      isAllIn: /全下/.test(text)
    };
  }
  if (/过牌/.test(text)) {
    return { ...entry, actionType: ACTION_TYPES.CHECK, isForced: false };
  }
  if (/弃牌/.test(text)) {
    return { ...entry, actionType: ACTION_TYPES.FOLD, isForced: false };
  }
  return { ...entry, actionType: 'unknown', isForced: false };
}

function extractHandActions(view, context) {
  if (Array.isArray(context?.handActions)) {
    return context.handActions.map(parseActionLogEntry);
  }
  const raw = (view.actionLog || []).filter(
    (entry) => view.handId == null || entry.handId === view.handId
  );
  return raw.map(parseActionLogEntry);
}

function classifyPreflopHand(holes) {
  const r0 = rankIndex(holes[0]);
  const r1 = rankIndex(holes[1]);
  const high = Math.max(r0, r1);
  const low = Math.min(r0, r1);
  const suited = holes[0][1].toLowerCase() === holes[1][1].toLowerCase();
  const isPair = high === low;
  const gap = high - low;

  if ((isPair && high >= 10) || (high === 12 && low === 11)) {
    return { tier: 'premium', label: '顶级强牌' }; // QQ+, AK
  }
  if ((isPair && high >= 7) || (high === 12 && low >= 9 && suited) || (high === 12 && low === 10) || (suited && high === 11 && low === 10)) {
    return { tier: 'strong', label: '强起手牌' }; // 99-JJ, AQs/AJs/AQo, KQs
  }
  if (isPair) {
    return { tier: 'smallPair', label: '中小对子' }; // 22-88
  }
  if (suited && high === 12) {
    return { tier: 'suitedAce', label: '同花 A' }; // A2s-ATs
  }
  if (suited && gap <= 2 && high >= 4) {
    return { tier: 'suitedConnector', label: '同花连张/隔张' };
  }
  if (low >= 8 && (suited || high >= 10)) {
    return { tier: 'broadway', label: '高张宽牌' };
  }
  if (suited && high >= 9 && gap <= 3) {
    return { tier: 'playableSuited', label: '可玩同花牌' };
  }
  return { tier: 'weak', label: '边缘/弱起手牌' };
}

function analyzeBoardTexture(board) {
  if (!board || board.length < 3) return null;
  const ranks = board.map(rankIndex);
  const suits = board.map(suitIndex);
  const suitCounts = [0, 0, 0, 0];
  const rankCounts = new Map();
  for (const s of suits) suitCounts[s]++;
  for (const r of ranks) rankCounts.set(r, (rankCounts.get(r) || 0) + 1);

  const maxSuit = Math.max(...suitCounts);
  const maxRankCount = Math.max(...rankCounts.values());
  const uniqueRanks = [...rankCounts.keys()].sort((a, b) => b - a);
  const highCard = uniqueRanks[0];
  const broadwayCount = ranks.filter((r) => r >= 8).length; // T, J, Q, K, A

  // Connectivity: check if 3+ unique ranks fall within a 5-rank straight window
  let maxWindowCount = 0;
  for (const mask of STRAIGHT_MASKS) {
    let hits = 0;
    for (const r of uniqueRanks) {
      if (mask & (1 << r)) hits++;
    }
    if (hits > maxWindowCount) maxWindowCount = hits;
  }

  const isMonotone = maxSuit >= 3;
  const isTwoTone = maxSuit === 2;
  const isRainbow = maxSuit === 1;
  const isPaired = maxRankCount >= 2;
  const isTripsOnBoard = maxRankCount >= 3;
  const isConnected = maxWindowCount >= 3;
  const isWet = isMonotone || (isTwoTone && isConnected) || (broadwayCount >= 2 && isConnected);
  const isDry = !isWet && !isConnected && maxSuit <= 2;

  const tags = [];
  if (isMonotone) tags.push('单花面');
  else if (isTwoTone) tags.push('双花面');
  else tags.push('彩虹面');
  if (isPaired) tags.push('公对面');
  if (isConnected) tags.push('连张面');
  if (highCard >= 11) tags.push('高张面');
  else if (highCard <= 7) tags.push('低张面');
  if (isWet) tags.push('湿润牌面');
  else if (isDry) tags.push('干燥牌面');

  return {
    highCard,
    broadwayCount,
    maxSuit,
    isMonotone,
    isTwoTone,
    isRainbow,
    isPaired,
    isTripsOnBoard,
    isConnected,
    isWet,
    isDry,
    tags
  };
}

function analyzeDraws(holes, board, context) {
  if (!board || board.length < 3 || board.length >= 5) {
    return {
      flushDraw: false,
      nutFlushDraw: false,
      oesd: false,
      gutshot: false,
      doubleGutshot: false,
      flushOuts: [],
      straightOuts: [],
      dedupOuts: [],
      totalOuts: 0,
      turnHitPct: null,
      riverHitPct: null,
      flopToRiverPct: null,
      drawLabels: []
    };
  }

  const allCards = holes.concat(board);
  const knownSet = new Set(allCards);
  const unseen = DECK.filter((c) => !knownSet.has(c));

  const holeSuitSet = new Set(holes.map(suitIndex));
  const suitCounts = [0, 0, 0, 0];
  for (const c of allCards) suitCounts[suitIndex(c)]++;

  let flushDraw = false;
  let nutFlushDraw = false;
  const flushOuts = [];
  for (const s of holeSuitSet) {
    if (suitCounts[s] === 4) {
      flushDraw = true;
      const holeHighInSuit = Math.max(...holes.filter((c) => suitIndex(c) === s).map(rankIndex));
      if (holeHighInSuit === 12) nutFlushDraw = true;
      for (const c of unseen) {
        if (suitIndex(c) === s) flushOuts.push(c);
      }
    }
  }

  const holeRankMask = (1 << rankIndex(holes[0])) | (1 << rankIndex(holes[1]));
  let visibleRankMask = 0;
  for (const c of allCards) visibleRankMask |= 1 << rankIndex(c);

  const holeStraightWindows = STRAIGHT_MASKS.filter((m) => (m & holeRankMask) !== 0);
  const alreadyStraight = holeStraightWindows.some((m) => (visibleRankMask & m) === m);

  const straightOuts = [];
  let oesd = false;
  let gutshot = false;
  let doubleGutshot = false;

  if (!alreadyStraight) {
    const oneShortWindows = holeStraightWindows.filter((m) => popCount(m & ~visibleRankMask) === 1);
    if (oneShortWindows.length > 0) {
      const missingRanks = oneShortWindows.map((m) => m & ~visibleRankMask);
      const runs = oneShortWindows.map((m) => m & visibleRankMask);
      const distinctMissing = new Set(missingRanks);
      if (new Set(runs).size < runs.length) oesd = true;
      else if (distinctMissing.size > 1) doubleGutshot = true;
      else gutshot = true;

      for (const c of unseen) {
        const bit = 1 << rankIndex(c);
        if (distinctMissing.has(bit)) {
          straightOuts.push(c);
        }
      }
    }
  }

  const dedupSet = new Set([...flushOuts, ...straightOuts]);
  const dedupOuts = [...dedupSet];
  const totalOuts = dedupOuts.length;
  const unseenCount = unseen.length; // 47 on flop, 46 on turn
  const isFlop = board.length === 3;

  const turnHitPct = isFlop ? (totalOuts / unseenCount) * 100 : null;
  const riverHitPct = isFlop
    ? (1 - ((unseenCount - totalOuts) / unseenCount) * ((unseenCount - 1 - totalOuts) / (unseenCount - 1))) * 100
    : (totalOuts / unseenCount) * 100;

  const drawLabels = [];
  if (flushDraw) drawLabels.push(nutFlushDraw ? '坚果同花听牌' : '同花听牌');
  if (oesd) drawLabels.push('两头顺听牌');
  else if (doubleGutshot) drawLabels.push('双卡顺听牌');
  else if (gutshot) drawLabels.push('卡顺听牌');

  // Incorporate external context.draws if provided and we detected none
  if (totalOuts === 0 && Array.isArray(context?.draws) && context.draws.length > 0) {
    const extOuts = new Set();
    for (const d of context.draws) {
      if (Array.isArray(d.outs)) d.outs.forEach((o) => extOuts.add(o));
    }
    if (extOuts.size > 0) {
      return {
        flushDraw,
        nutFlushDraw,
        oesd,
        gutshot,
        doubleGutshot,
        flushOuts,
        straightOuts,
        dedupOuts: [...extOuts],
        totalOuts: extOuts.size,
        turnHitPct: isFlop ? (extOuts.size / unseenCount) * 100 : null,
        riverHitPct: isFlop
          ? (1 - ((unseenCount - extOuts.size) / unseenCount) * ((unseenCount - 1 - extOuts.size) / (unseenCount - 1))) * 100
          : (extOuts.size / unseenCount) * 100,
        flopToRiverPct: null,
        drawLabels: context.draws.map((d) => d.label).filter(Boolean)
      };
    }
  }

  return {
    flushDraw,
    nutFlushDraw,
    oesd,
    gutshot,
    doubleGutshot,
    flushOuts,
    straightOuts,
    dedupOuts,
    totalOuts,
    turnHitPct,
    riverHitPct,
    flopToRiverPct: isFlop ? riverHitPct : null,
    drawLabels
  };
}

function evaluateOpponentProfiles(view, handActions) {
  const players = (view.seats || []).filter(Boolean);
  const opponents = players.filter((s) => s.seatIndex !== view.viewerSeat && !s.folded);
  // Identify primary opponent (last aggressor or main opponent in pot)
  let primaryOpp = opponents[0] || null;
  for (let i = handActions.length - 1; i >= 0; i--) {
    const a = handActions[i];
    if (a.seatIndex !== view.viewerSeat && (a.actionType === ACTION_TYPES.BET || a.actionType === ACTION_TYPES.RAISE)) {
      const found = opponents.find((o) => o.seatIndex === a.seatIndex);
      if (found) {
        primaryOpp = found;
        break;
      }
    }
  }

  const evidence = [];
  let hasSufficientSample = false;
  let foldTendency = 'unknown'; // 'overfold' | 'station' | 'balanced' | 'unknown'
  let aggTendency = 'unknown'; // 'tight_passive' | 'aggressive' | 'loose_passive' | 'unknown'
  let tag = null;

  if (primaryOpp) {
    tag = primaryOpp.tag || primaryOpp.style || null;
    const stats = primaryOpp.stats || {};
    const faced = stats.facedBetCount ?? 0;
    const folded = stats.foldedToBetCount ?? 0;
    const faced3Bet = stats.faced3Bet ?? 0;
    const folded3Bet = stats.foldedTo3Bet ?? 0;
    const facedCbet = stats.facedCbet ?? 0;
    const foldedCbet = stats.foldedToCbet ?? 0;

    const checks = [
      { label: '面对下注弃牌', count: folded, opps: faced },
      { label: '面对 C-Bet 弃牌', count: foldedCbet, opps: facedCbet },
      { label: '面对 3-Bet 弃牌', count: folded3Bet, opps: faced3Bet }
    ].filter((c) => c.opps > 0);

    for (const c of checks) {
      const pct = ((c.count / c.opps) * 100).toFixed(0);
      if (c.opps >= SAMPLE_MIN) {
        hasSufficientSample = true;
        evidence.push(`${c.label}：发生 ${c.count} 次 / ${c.opps} 次机会（${pct}%）`);
      } else {
        evidence.push(`${c.label}：发生 ${c.count} 次 / ${c.opps} 次机会（样本不足 ${SAMPLE_MIN} 次，按基准执行）`);
      }
    }

    if (faced >= SAMPLE_MIN) {
      const foldRate = folded / faced;
      if (foldRate >= 0.55) foldTendency = 'overfold';
      else if (foldRate <= 0.28) foldTendency = 'station';
      else foldTendency = 'balanced';
    }

    if (tag === 'station' && (faced >= SAMPLE_MIN || (stats.handsPlayed || 0) >= 20)) {
      foldTendency = 'station';
    } else if ((tag === 'rock' || tag === 'tight_weak') && (faced >= SAMPLE_MIN || (stats.handsPlayed || 0) >= 20)) {
      aggTendency = 'tight_passive';
    } else if (tag === 'maniac' || tag === 'lag') {
      aggTendency = 'aggressive';
    } else if (tag === 'fish' || tag === 'loose_passive') {
      aggTendency = 'loose_passive';
    }

    if (!checks.length) {
      evidence.push(`暂无足够对手样本（< ${SAMPLE_MIN} 次机会），按标准基准执行`);
    }
  } else {
    evidence.push(`暂无足够对手样本（< ${SAMPLE_MIN} 次机会），按标准基准执行`);
  }

  return {
    primaryOpp,
    tag,
    hasSufficientSample,
    foldTendency,
    aggTendency,
    evidence
  };
}

function classifyRelativeStrength(holes, board, texture, drawInfo, potType, activeCount, oppProfile) {
  if (!board || board.length < 3) return null;
  const hand = evaluateHand(holes.concat(board));
  const holeRanks = holes.map(rankIndex).sort((a, b) => b - a);
  const boardRanks = board.map(rankIndex).sort((a, b) => b - a);
  const boardHigh = boardRanks[0];

  const boardOnlyPairs = new Map();
  for (const r of boardRanks) boardOnlyPairs.set(r, (boardOnlyPairs.get(r) || 0) + 1);
  const boardHasPair = [...boardOnlyPairs.values()].some((c) => c >= 2);
  const holePairedWithBoard = holeRanks.filter((r) => boardRanks.includes(r));

  let tier = 'air';
  let label = hand.handName;

  if (hand.category >= CATEGORY.FULL_HOUSE) {
    tier = 'nuts';
    label = `${hand.handName}（坚果/近坚果）`;
  } else if (hand.category === CATEGORY.FLUSH || hand.category === CATEGORY.STRAIGHT) {
    const isBoardFlush = texture.maxSuit >= 4;
    if (isBoardFlush && hand.category === CATEGORY.FLUSH) {
      const holeHighSuit = Math.max(...holes.map(rankIndex));
      tier = holeHighSuit >= 11 ? 'nuts' : 'strong';
    } else {
      tier = 'nuts';
    }
    label = `${hand.handName}（强成牌/近坚果）`;
  } else if (hand.category === CATEGORY.TRIPS) {
    const isSet = holeRanks[0] === holeRanks[1];
    tier = isSet && !texture.isMonotone ? 'nuts' : 'strong';
    label = isSet ? '暗三条（强成牌）' : '明三条（强成牌）';
  } else if (hand.category === CATEGORY.TWO_PAIR) {
    if (boardHasPair && holePairedWithBoard.length === 0) {
      // Pocket pair + board pair = weak two pair / bluff catcher
      const isOverpair = holeRanks[0] === holeRanks[1] && holeRanks[0] > boardHigh;
      tier = isOverpair ? 'strong' : 'marginal';
      label = isOverpair ? '超对+公对（强成牌）' : '公对组合两对（边缘成牌）';
    } else {
      tier = texture.isMonotone || texture.isTripsOnBoard ? 'marginal' : 'strong';
      label = '两对（强成牌）';
    }
  } else if (hand.category === CATEGORY.ONE_PAIR) {
    const isPocketPair = holeRanks[0] === holeRanks[1];
    const isOverpair = isPocketPair && holeRanks[0] > boardHigh;
    const isTopPair = holeRanks.includes(boardHigh) && !boardHasPair;
    const kicker = holeRanks[0] === boardHigh ? holeRanks[1] : holeRanks[0];

    if (isOverpair) {
      tier = texture.isWet && (potType === 'threeBet' || activeCount >= 3) ? 'marginal' : 'strong';
      label = tier === 'strong' ? '超对（强成牌）' : '湿面/重池超对（相对降档为边缘成牌）';
    } else if (isTopPair) {
      const goodKicker = kicker >= 10; // J+ kicker (e.g. AK, AQ, AJ)
      const tight3BetWet =
        texture.isWet &&
        (potType === 'threeBet' || oppProfile.aggTendency === 'tight_passive' || oppProfile.tag === 'rock');
      if (tight3BetWet || activeCount >= 3) {
        tier = 'marginal';
        label = '顶对（湿面/3-Bet或多人池降档为边缘成牌）';
      } else if (goodKicker && texture.isDry) {
        tier = 'strong';
        label = '顶对强踢脚（干燥面强价值）';
      } else {
        tier = goodKicker ? 'strong' : 'marginal';
        label = goodKicker ? '顶对强踢脚' : '顶对弱踢脚（边缘成牌）';
      }
    } else {
      tier = 'marginal';
      label = '中/底对（边缘成牌）';
    }
  } else {
    // High card
    if (drawInfo.totalOuts >= 12 || (drawInfo.flushDraw && drawInfo.oesd) || drawInfo.nutFlushDraw) {
      tier = 'strong_draw';
      label = `强听牌（${drawInfo.drawLabels.join('+')}，${drawInfo.totalOuts} 张直接补牌）`;
    } else if (drawInfo.totalOuts >= 8) {
      tier = 'strong_draw';
      label = `听牌（${drawInfo.drawLabels.join('+')}，${drawInfo.totalOuts} 张直接补牌）`;
    } else if (drawInfo.totalOuts >= 4) {
      tier = 'weak_draw';
      label = `弱听牌（${drawInfo.drawLabels.join('+')}，${drawInfo.totalOuts} 张直接补牌）`;
    } else {
      tier = 'air';
      label = '高牌/空气牌';
    }
  }

  return { tier, label, hand };
}

function snapAndValidateBet(legalActions, rawTarget, verbOverride) {
  if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return null;
  const minT = legalActions.minTargetStreetBet;
  const maxT = legalActions.maxTargetStreetBet;
  const unit = Math.max(1, Number(legalActions.betUnit) || 1);

  let target = Math.min(maxT, Math.max(minT, Math.round(rawTarget)));
  if (target < maxT && target % unit !== 0) {
    const snapped = Math.round(target / unit) * unit;
    if (snapped >= minT && snapped <= maxT) {
      target = snapped;
    } else {
      const ceilSnapped = Math.ceil(minT / unit) * unit;
      target = ceilSnapped <= maxT ? ceilSnapped : maxT;
    }
  }

  const preview = computeBetPreview(legalActions, target);
  if (!preview.valid) return null;

  const added = preview.additionalChips;
  const verb = verbOverride || (preview.actionType === ACTION_TYPES.RAISE ? '加注到' : '下注');
  const suffix = preview.isAllIn ? `（再投入 ${added}，全下）` : `（再投入 ${added}）`;
  const label = preview.isAllIn && preview.actionType === ACTION_TYPES.BET
    ? `全下 ${target}（再投入 ${added}）`
    : `${verb} ${target}${suffix}`;

  return {
    label,
    actionType: preview.actionType,
    targetStreetBet: preview.targetStreetBet,
    added
  };
}

function makePassiveAction(legalActions, actionType) {
  if (actionType === ACTION_TYPES.CHECK) {
    if (!legalActions?.canCheck) return null;
    return { label: '过牌', actionType: ACTION_TYPES.CHECK, targetStreetBet: legalActions.myStreetBet || 0, added: 0 };
  }
  if (actionType === ACTION_TYPES.CALL) {
    const callAmt = legalActions?.callAmount || 0;
    if (!legalActions?.canCall || callAmt <= 0) return null; // Never generate call 0!
    return {
      label: `跟注 ${callAmt}`,
      actionType: ACTION_TYPES.CALL,
      targetStreetBet: (legalActions.myStreetBet || 0) + callAmt,
      added: callAmt
    };
  }
  if (actionType === ACTION_TYPES.FOLD) {
    if (!legalActions?.canFold) return null;
    return { label: '弃牌', actionType: ACTION_TYPES.FOLD, targetStreetBet: legalActions.myStreetBet || 0, added: 0 };
  }
  return null;
}

function buildResult({
  matched = true,
  primaryAction = null,
  alternatives = [],
  ruleIds = [],
  conditions = [],
  evidence = [],
  limitations = [],
  reason = ''
}) {
  const uniqueRuleIds = [...new Set(ruleIds)].filter((id) => RULES[id]);
  return {
    source: '本土实战策略',
    matched,
    primaryAction,
    alternatives: alternatives.filter(Boolean),
    ruleIds: uniqueRuleIds,
    ruleLabels: uniqueRuleIds.map((id) => RULES[id].label),
    sourcePages: uniqueRuleIds.map((id) => RULES[id].pages),
    conditions,
    evidence,
    limitations,
    reason
  };
}

function analyzePreflop({ view, player, holes, position, activeCount, handActions, oppProfile, potOdds }) {
  const legal = view.legalActions;
  const config = view.config || {};
  const bigBlind = Number(config.bigBlind) || DEFAULT_CONFIG.bigBlind;
  const currentBet = Number(view.currentBet) || ((legal.myStreetBet || 0) + (legal.callAmount || 0));
  const pfActions = handActions.filter((a) => a.street === PHASES.PREFLOP && !a.isForced);
  const raises = pfActions.filter((a) => a.actionType === ACTION_TYPES.RAISE || a.actionType === ACTION_TYPES.BET);
  const limps = pfActions.filter((a) => a.actionType === ACTION_TYPES.CALL && raises.length === 0);

  const ruleIds = [];
  const conditions = [];
  const limitations = [];

  if (position) conditions.push(`${position} 位置`);
  conditions.push(`${activeCount} 人在局`);

  const hasAnteOrStraddle = Boolean(config.ante || config.straddle);
  if (hasAnteOrStraddle) {
    ruleIds.push('PF-02');
    conditions.push(`含前注/抓头注（Ante: ${config.ante || 0}, Straddle: ${config.straddle || 0}）`);
  }
  if (config.squid || view.squid) {
    ruleIds.push('PF-09');
    limitations.push('鱿鱼附加玩法需结合已获鱼数与剩余条数，当前提供基础手牌 EV 与知识提示');
  }

  const players = (view.seats || []).filter(Boolean);
  const startStack = (s) => (s.stack || 0) + (s.totalCommitted || 0);
  const oppStacks = players.filter((s) => s !== player && !s.folded).map(startStack);
  const effChips = oppStacks.length ? Math.min(startStack(player), Math.max(...oppStacks)) : startStack(player);
  const effBB = Math.round(effChips / bigBlind);
  conditions.push(`有效后手 ${effBB} BB`);
  if (effBB >= 150) {
    ruleIds.push('PF-03');
  }

  const handClass = classifyPreflopHand(holes);
  conditions.push(`起手牌档位：${handClass.label}`);

  // Determine preflop node
  let primaryAction = null;
  const alternatives = [];
  let reason = '';

  const isHU = players.length === 2;
  const isBB = position === 'BB';
  const isSB = position === 'SB';
  const raiseCount = raises.length;
  const limpCount = limps.length;

  if (raiseCount === 0 && limpCount === 0) {
    // PF-01 Open
    ruleIds.push('PF-01');
    if (isSB && !isHU) ruleIds.push('PF-08');
    conditions.push('前序无人入池');

    const isLate = ['BTN', 'CO', 'HJ'].includes(position) || isSB;
    const shouldOpen =
      handClass.tier === 'premium' ||
      handClass.tier === 'strong' ||
      handClass.tier === 'smallPair' ||
      handClass.tier === 'suitedAce' ||
      (isLate && ['suitedConnector', 'broadway', 'playableSuited'].includes(handClass.tier)) ||
      (oppProfile.foldTendency === 'overfold' && isLate);

    if (shouldOpen && (legal.canRaise || legal.canBet)) {
      const openBB = isSB ? 3 : 2.5;
      primaryAction = snapAndValidateBet(legal, openBB * bigBlind);
      reason = `${position} 位无人入池，持${handClass.label}符合开池范围，建议率先加注开池（${openBB} BB）。`;
    } else if (legal.canCheck) {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
      reason = `${position} 位可免费过牌看翻牌。`;
    } else {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
      reason = `${position} 位持${handClass.label}在前中位边缘过弱，建议弃牌。`;
    }
  } else if (raiseCount === 0 && limpCount > 0) {
    // PF-04 Isolate Limpers
    ruleIds.push('PF-04');
    conditions.push(`${limpCount} 人 Limp 入池`);

    const strongIso = ['premium', 'strong', 'broadway', 'suitedAce'].includes(handClass.tier) ||
      (handClass.tier === 'smallPair' && ['BTN', 'CO'].includes(position));
    const canCheckFree = Boolean(legal.canCheck);

    if (strongIso && (legal.canRaise || legal.canBet)) {
      const isoTarget = (3 + limpCount + (isSB || isBB ? 1 : 0)) * bigBlind;
      primaryAction = snapAndValidateBet(legal, isoTarget);
      if (canCheckFree) alternatives.push(makePassiveAction(legal, ACTION_TYPES.CHECK));
      reason = `面对 ${limpCount} 名玩家 Limp，${position} 位持${handClass.label}主动加注隔离弱范围，争取单挑与位置优势。`;
    } else if (canCheckFree) {
      // BB free check — NEVER call 0
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
      reason = `大盲位面对 Limp 可免费过牌，持${handClass.label}保留底池免费看翻牌。`;
    } else if (legal.canCall && ['smallPair', 'suitedConnector', 'playableSuited'].includes(handClass.tier)) {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
      reason = `价格较低且有翻后可玩性，可选择低价跟进看翻牌。`;
    } else {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
      reason = `面对 ${limpCount} 人 Limp，当前起手牌难以盈利隔离或多人池对抗，建议弃牌。`;
    }
  } else if (raiseCount === 1) {
    // Facing open raise
    if (isBB) ruleIds.push('PF-07');
    else if (isSB) ruleIds.push('PF-08');
    else ruleIds.push('PF-05');
    conditions.push(`面对开池加注（当前注额 ${currentBet}）`);

    const canReRaise = Boolean(legal.canRaise);
    if (!canReRaise && legal.callAmount > 0) {
      limitations.push('对手短全下未重开下注，当前不可再加注');
    }

    if (handClass.tier === 'premium' && canReRaise) {
      const mult = isBB || isSB ? 3.5 : 3;
      primaryAction = snapAndValidateBet(legal, currentBet * mult);
      if (legal.canCall) alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
      reason = `${position} 位持${handClass.label}面对开池，建议 3-Bet 价值施压。`;
    } else if (handClass.tier === 'strong') {
      if (canReRaise && (isSB || oppProfile.foldTendency === 'overfold')) {
        primaryAction = snapAndValidateBet(legal, currentBet * 3);
        if (legal.canCall) alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
        reason = `${position} 位持${handClass.label}，可选择 3-Bet 隔离或价值施压。`;
      } else if (legal.canCall) {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        reason = `${position} 位持${handClass.label}面对开池，跟注保留对手较宽开池范围。`;
      }
    } else if (isBB && legal.canCall && (['smallPair', 'suitedAce', 'suitedConnector', 'broadway'].includes(handClass.tier) || (potOdds && potOdds.requiredEquityPct <= 30))) {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
      reason = `大盲位已投入盲注，面对开池底池赔率有利，建议防守跟注。`;
    } else if (['BTN', 'CO'].includes(position) && legal.canCall && ['smallPair', 'suitedAce', 'suitedConnector'].includes(handClass.tier)) {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
      reason = `有位置优势且牌面隐含赔率/可玩性良好，可跟注看翻牌。`;
    } else {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD) || makePassiveAction(legal, ACTION_TYPES.CHECK);
      reason = `面对开池加注，当前起手牌与位置不足以盈利继续，建议弃牌。`;
    }
  } else {
    // Facing 3-Bet or higher
    ruleIds.push('PF-06');
    conditions.push(`面对 3-Bet 及以上（当前注额 ${currentBet}）`);
    const canReRaise = Boolean(legal.canRaise);
    if (!canReRaise && legal.callAmount > 0) {
      limitations.push('当前不可再加注（短全下未重开下注或已达上限）');
    }

    if (handClass.tier === 'premium' && canReRaise) {
      const mult = ['BTN', 'CO', 'HJ'].includes(position) ? 2.5 : 3;
      primaryAction = snapAndValidateBet(legal, currentBet * mult);
      if (legal.canCall) alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
      reason = `面对 3-Bet 持${handClass.label}，基准以价值 4-Bet 为主（IP 约 2.5 倍 / OOP 约 3 倍）。`;
    } else if ((handClass.tier === 'premium' || handClass.tier === 'strong') && legal.canCall) {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
      reason = `面对 3-Bet 持${handClass.label}，可跟注控制底池并在翻后评估。`;
    } else {
      primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD) || makePassiveAction(legal, ACTION_TYPES.CHECK);
      reason = `面对 3-Bet 范围明显收窄，边缘牌缺乏支撑，建议弃牌。`;
    }
  }

  if (!primaryAction) {
    primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK) ||
      makePassiveAction(legal, ACTION_TYPES.CALL) ||
      makePassiveAction(legal, ACTION_TYPES.FOLD);
  }

  return buildResult({
    matched: true,
    primaryAction,
    alternatives,
    ruleIds,
    conditions,
    evidence: oppProfile.evidence,
    limitations,
    reason
  });
}

function analyzePostflop({ view, player, holes, board, position, activeCount, spr, handActions, oppProfile, potOdds, context }) {
  const legal = view.legalActions;
  const phase = view.phase;
  const players = (view.seats || []).filter(Boolean);
  const activeOpponents = players.filter((s) => s.seatIndex !== view.viewerSeat && !s.folded);
  const isIP = isHeroInPosition(view, players, activeOpponents);

  const pfRaises = handActions.filter((a) => a.street === PHASES.PREFLOP && !a.isForced && a.actionType === ACTION_TYPES.RAISE);
  const potType = pfRaises.length >= 2 ? 'threeBet' : pfRaises.length === 1 ? 'singleRaised' : 'limped';
  const lastPFR = pfRaises[pfRaises.length - 1];
  const heroWasPFA = lastPFR ? lastPFR.seatIndex === view.viewerSeat : false;

  const texture = analyzeBoardTexture(board);
  const drawInfo = analyzeDraws(holes, board, context);
  const strength = classifyRelativeStrength(holes, board, texture, drawInfo, potType, activeCount, oppProfile);

  const ruleIds = [];
  const conditions = [];
  const limitations = [];

  if (position) conditions.push(`${position} 位（${isIP ? '有位置 IP' : '无位置 OOP'}）`);
  conditions.push(activeCount >= 3 ? `多人底池（${activeCount} 人）` : '单挑底池');
  if (potType === 'threeBet') conditions.push('3-Bet 底池');
  if (spr != null) conditions.push(`有效 SPR ${spr.toFixed(1)}`);
  if (texture) conditions.push(`牌面：${texture.tags.join('、')}`);
  if (strength) conditions.push(`相对牌力：${strength.label}`);

  if (potOdds) {
    conditions.push(`跟前底池 ${potOdds.potAfterCall - potOdds.callAmount}，需补 ${potOdds.callAmount}，跟后可争池 ${potOdds.potAfterCall}（门槛 ${potOdds.requiredEquityDisplay}）`);
  }

  if (drawInfo.totalOuts > 0) {
    const pctText = phase === PHASES.FLOP
      ? `转牌 ${drawInfo.turnHitPct.toFixed(1)}% / 到河牌 ${drawInfo.riverHitPct.toFixed(1)}%`
      : `河牌 ${drawInfo.riverHitPct.toFixed(1)}%`;
    conditions.push(`直接补牌 ${drawInfo.totalOuts} 张（${drawInfo.drawLabels.join('+')}，${pctText}）`);
  }

  const allInOpps = activeOpponents.filter((s) => s.allIn);
  if (allInOpps.length > 0 && activeOpponents.length > 1) {
    limitations.push('存在全下玩家与多人边池资格，按可争池分别核算');
  }

  const facingBet = Boolean(legal.canCall && legal.callAmount > 0);
  const canReRaise = Boolean(legal.canRaise);
  if (facingBet && !canReRaise) {
    limitations.push('短全下未重开下注（canRaise: false），已排除非法再加注');
  }

  const pot = Math.max(1, Number(view.pot) || 1);
  const baseBet = Math.max(Number(view.currentBet) || 0, legal.myStreetBet || 0);

  let primaryAction = null;
  const alternatives = [];
  let reason = '';

  if (phase === PHASES.FLOP) {
    if (activeCount >= 3) ruleIds.push('FL-04');
    if (potType === 'threeBet') ruleIds.push('FL-05');

    if (!facingBet) {
      if (heroWasPFA) {
        ruleIds.push('FL-01');
        if (strength.tier === 'nuts' && texture.isDry && oppProfile.aggTendency === 'aggressive') {
          ruleIds.push('FL-06');
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
          alternatives.push(snapAndValidateBet(legal, baseBet + pot * 0.33));
          reason = '干燥牌面击中超强牌且对手激进，可考虑过牌慢打引诱其下注。';
        } else if (strength.tier === 'nuts' || strength.tier === 'strong' || strength.tier === 'strong_draw') {
          const ratio = potType === 'threeBet' ? 0.33 : texture.isDry ? 0.33 : 0.67;
          primaryAction = snapAndValidateBet(legal, baseBet + pot * ratio);
          reason = texture.isDry
            ? '翻前主动方在干燥牌面具有范围优势，建议小尺度持续下注取值或施压。'
            : '湿润/连接牌面持强价值或强听牌，建议较大尺度持续下注保护并建立底池。';
        } else if (texture.isDry && activeCount === 2 && oppProfile.foldTendency !== 'station') {
          primaryAction = snapAndValidateBet(legal, baseBet + pot * 0.33);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CHECK));
          reason = '单挑干燥高张面范围占优，可用高频小注持续下注；若对手跟注偏宽可转过牌。';
        } else {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
          reason = '湿润或多人牌面持续下注门槛提高，边缘成牌/弱牌优先过牌控池。';
        }
      } else {
        ruleIds.push('FL-03');
        if (strength.tier === 'nuts' && (activeCount >= 3 || texture.isWet)) {
          primaryAction = snapAndValidateBet(legal, baseBet + pot * 0.5);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CHECK));
          reason = '多人或湿润牌面击中极强牌，可主动领打避免免费看牌；常规仍以过牌为主。';
        } else {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
          reason = '翻前跟注方无位置先行动，以过牌作为标准基准，观察主动方持续下注。';
        }
      }
    } else {
      // Facing C-Bet on Flop
      ruleIds.push('FL-02');
      const isStation = oppProfile.foldTendency === 'station';
      const isTight = oppProfile.aggTendency === 'tight_passive' || oppProfile.foldTendency === 'overfold';

      if (strength.tier === 'nuts') {
        if (canReRaise && (texture.isWet || activeCount >= 3 || isStation)) {
          primaryAction = snapAndValidateBet(legal, baseBet + pot * 0.75);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
          reason = '持坚果/强成牌面对持续下注，在湿润面或面对跟注站建议主动加注取值。';
        } else {
          ruleIds.push('FL-06');
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
          reason = '干燥面持超强牌面对持续下注，平跟保留对手诈唬与弱牌范围。';
        }
      } else if (strength.tier === 'strong') {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        if (canReRaise && texture.isWet) alternatives.push(snapAndValidateBet(legal, baseBet + pot * 0.67));
        reason = '持强成牌面对持续下注，优先跟注并视转牌变化决定后续尺度。';
      } else if (strength.tier === 'strong_draw') {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        if (canReRaise && drawInfo.totalOuts >= 12 && !isStation) {
          alternatives.push(snapAndValidateBet(legal, baseBet + pot * 0.67));
        }
        reason = `双听强听牌共有 ${drawInfo.totalOuts} 张去重直接补牌，具备充足跟注与半诈唬加注潜力（需结合对手弃牌倾向）。`;
      } else if (strength.tier === 'marginal') {
        const cheapPrice = potOdds && potOdds.requiredEquityPct <= 26;
        if (isTight && !cheapPrice) {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
          reason = '湿润面/紧弱对手重注下，边缘成牌/顶对相对档位下降，建议谨慎收紧弃牌。';
        } else {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
          reason = '边缘成牌面对适中尺度可跟注防守一手，控制底池并重新评估转牌。';
        }
      } else if (strength.tier === 'weak_draw' && potOdds && drawInfo.riverHitPct >= potOdds.requiredEquityPct) {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        reason = `弱听牌虽有部分补牌（${drawInfo.totalOuts} 张），需结合隐含赔率谨慎跟注。`;
      } else {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
        reason = '空气或弱听牌缺乏足够赔率与弃牌率支撑，建议弃牌。';
      }
    }
  } else if (phase === PHASES.TURN) {
    ruleIds.push('TU-01');
    const flopBets = handActions.filter((a) => a.street === PHASES.FLOP && (a.actionType === ACTION_TYPES.BET || a.actionType === ACTION_TYPES.RAISE));

    if (!facingBet) {
      if (flopBets.length > 0 && heroWasPFA) {
        ruleIds.push('TU-02');
      } else {
        ruleIds.push('TU-03');
      }
      if (strength.tier === 'nuts' || strength.tier === 'strong') {
        const ratio = oppProfile.foldTendency === 'station' ? 0.85 : 0.67;
        primaryAction = snapAndValidateBet(legal, baseBet + pot * ratio);
        reason = oppProfile.foldTendency === 'station'
          ? '转牌持强牌面对低弃牌率对手，放大价值下注尺度（约 2/3 至满池）。'
          : '转牌持强成牌继续开火取值，同时向未成听牌收取高价。';
      } else if (strength.tier === 'strong_draw' && oppProfile.foldTendency !== 'station') {
        primaryAction = snapAndValidateBet(legal, baseBet + pot * 0.67);
        alternatives.push(makePassiveAction(legal, ACTION_TYPES.CHECK));
        reason = '转牌强听牌可作为半诈唬二枪施压，若对手跟注过宽则转过牌实现权益。';
      } else {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
        reason = '转牌边缘摊牌价值或听牌未明显增强时，优先过牌刹车控池。';
      }
    } else {
      ruleIds.push('TU-04');
      if (strength.tier === 'nuts' || strength.tier === 'strong') {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        if (canReRaise && strength.tier === 'nuts') {
          alternatives.push(snapAndValidateBet(legal, baseBet + pot * 0.75));
        }
        reason = '转牌持强成牌面对二次下注，跟注或视对手范围加注取值。';
      } else if (strength.tier === 'strong_draw' || strength.tier === 'weak_draw') {
        const directPct = drawInfo.riverHitPct || 0;
        const reqPct = potOdds ? potOdds.requiredEquityPct : 100;
        if (directPct >= reqPct) {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
          reason = `转牌直接成牌率 ${directPct.toFixed(1)}% 高于跟注门槛 ${reqPct.toFixed(1)}%，直接赔率支持跟注。`;
        } else {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
          reason = `转牌仅靠直接补牌到河牌成牌率约 ${directPct.toFixed(1)}%，低于跟注门槛 ${reqPct.toFixed(1)}%，纯直接补牌呈负 EV；仅在有明确隐含赔率时考虑跟注。`;
        }
      } else if (strength.tier === 'marginal' && potOdds && potOdds.requiredEquityPct <= 25 && oppProfile.aggTendency === 'aggressive') {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        reason = '面对高激进对手的小尺度二枪，价格合适可跟注抓诈唬。';
      } else {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
        reason = '面对转牌二枪，边缘牌或空气缺少足够范围与价格支持，建议弃牌。';
      }
    }
  } else if (phase === PHASES.RIVER) {
    if (activeCount >= 3) ruleIds.push('RI-03');
    if (!facingBet) {
      ruleIds.push('RI-01');
      if (strength.tier === 'nuts' || strength.tier === 'strong') {
        const ratio = oppProfile.foldTendency === 'station' ? 0.85 : 0.67;
        primaryAction = snapAndValidateBet(legal, baseBet + pot * ratio);
        reason = oppProfile.foldTendency === 'station'
          ? '河牌持强成牌，依据对手低弃牌率证据（跟注站倾向），主动大尺度价值下注。'
          : '河牌牌面定型，持强成牌主动价值下注争取更差牌支付。';
      } else if (strength.tier === 'air' && oppProfile.foldTendency === 'overfold' && activeCount === 2) {
        primaryAction = snapAndValidateBet(legal, baseBet + pot * 0.67);
        alternatives.push(makePassiveAction(legal, ACTION_TYPES.CHECK));
        reason = '河牌无摊牌价值，且有充分样本表明对手面对下注弃牌率极高，可选择诈唬施压。';
      } else {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK);
        reason = oppProfile.foldTendency === 'station' && strength.tier === 'air'
          ? '对手弃牌率过低（跟注站特征），河牌空气放弃纯诈唬，过牌结束。'
          : '河牌中等摊牌价值或缺乏弃牌率依据，优先过牌控池摊牌。';
      }
    } else {
      ruleIds.push('RI-02');
      const betRatio = (legal.callAmount || 0) / pot;
      if (betRatio > 1 && !ruleIds.includes('RI-03')) ruleIds.push('RI-03');

      if (strength.tier === 'nuts' || strength.tier === 'strong') {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
        if (canReRaise && strength.tier === 'nuts' && oppProfile.foldTendency === 'station') {
          alternatives.push(snapAndValidateBet(legal, baseBet + pot * 0.75));
        }
        reason = '河牌持强成牌面对下注，明确跟注或以坚果加注取值。';
      } else if (strength.tier === 'marginal') {
        if (oppProfile.foldTendency === 'overfold' || oppProfile.aggTendency === 'tight_passive') {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
          reason = '对手样本显示弃牌率高/紧弱且河牌大注少诈唬，抓诈唬牌收紧弃牌。';
        } else if (oppProfile.aggTendency === 'aggressive' || (potOdds && potOdds.requiredEquityPct <= 25)) {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.CALL);
          reason = '赔率较好或对手有过度开火倾向，保留抓诈唬跟注。';
        } else {
          primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
          alternatives.push(makePassiveAction(legal, ACTION_TYPES.CALL));
          reason = '河牌抓诈唬面对标准下注且缺乏对手过度诈唬证据，倾向谨慎弃牌。';
        }
      } else {
        primaryAction = makePassiveAction(legal, ACTION_TYPES.FOLD);
        reason = '河牌空气牌面对下注无摊牌价值，建议弃牌。';
      }
    }
  }

  if (!primaryAction) {
    primaryAction = makePassiveAction(legal, ACTION_TYPES.CHECK) ||
      makePassiveAction(legal, ACTION_TYPES.CALL) ||
      makePassiveAction(legal, ACTION_TYPES.FOLD);
  }

  return buildResult({
    matched: true,
    primaryAction,
    alternatives,
    ruleIds,
    conditions,
    evidence: oppProfile.evidence,
    limitations,
    reason
  });
}

function analyzeLocalBookStrategy(view, context = {}) {
  const player = view?.seats?.[view.viewerSeat];
  const holes = player?.holeCards;
  if (
    !view ||
    view.phase === PHASES.WAITING ||
    view.phase === PHASES.SHOWDOWN ||
    view.phase === PHASES.HAND_OVER ||
    view.handId === 0 ||
    !Array.isArray(holes) ||
    holes.length !== 2 ||
    !holes.every(isValidCard)
  ) {
    return buildResult({
      matched: false,
      limitations: ['当前无有效底牌或牌局尚未进入行动阶段'],
      reason: '缺少当前手牌或未到行动阶段，暂无法生成本土实战策略建议。'
    });
  }

  const legal = view.legalActions;
  if (!legal) {
    return buildResult({
      matched: false,
      limitations: ['当前非我方行动回合（legalActions 为空）'],
      reason: '当前等待其他玩家行动，轮到我方时将依据最新局面生成策略建议。'
    });
  }

  const players = (view.seats || []).filter(Boolean);
  const activeCount = context.activeCount ?? players.filter((s) => !s.folded).length;
  const position = context.position ?? inferPosition(view, players);
  const handActions = extractHandActions(view, context);
  const oppProfile = evaluateOpponentProfiles(view, handActions);
  const potOdds = derivePotOdds(view, player, context);
  const board = view.board || [];

  const activeOpponents = players.filter((s) => s.seatIndex !== view.viewerSeat && !s.folded);
  const oppMaxStack = activeOpponents.length ? Math.max(...activeOpponents.map((s) => s.stack || 0)) : (player.stack || 0);
  const effectiveStack = Math.min(player.stack || 0, oppMaxStack);
  const spr = context.spr ?? (view.pot > 0 ? effectiveStack / view.pot : null);

  if (view.phase === PHASES.PREFLOP || board.length === 0) {
    return analyzePreflop({
      view,
      player,
      holes,
      position,
      activeCount,
      handActions,
      oppProfile,
      potOdds
    });
  }

  return analyzePostflop({
    view,
    player,
    holes,
    board,
    position,
    activeCount,
    spr,
    handActions,
    oppProfile,
    potOdds,
    context
  });
}

module.exports = {
  analyzeLocalBookStrategy,
  analyzeBoardTexture,
  analyzeDraws,
  evaluateOpponentProfiles
};
