'use strict';

const { RANKS, SUITS, createDeck, isValidCard } = require('./deck');
const { CATEGORY, evaluateHand } = require('./evaluator');
const { PHASES, DEFAULT_CONFIG, computePotOdds, computeBetPreview } = require('../shared/protocol');

const DECK = createDeck();
const SUIT_NAMES = ['黑桃', '红桃', '方块', '梅花'];
const STRAIGHTS = [0x100f, ...Array.from({ length: 9 }, (_, i) => 31 << i)];
const POSITION_NAMES = {
  2: ['BTN', 'BB'],
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  7: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'HJ', 'CO'],
  8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'LJ', 'HJ', 'CO']
};

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let count = 1;
  for (let i = 1; i <= k; i++) count = (count * (n - i + 1)) / i;
  return count;
}

function popCount(mask) {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
}

// Count boards that contain at least one card of every required rank. Each
// required rank has four unseen copies because the hole ranks were removed.
function boardsWithRanks(required, cards) {
  let hits = 0;
  for (let omitted = 0; omitted <= required; omitted++) {
    hits += (-1) ** omitted * choose(required, omitted) * choose(50 - 4 * omitted, cards);
  }
  return hits;
}

function preflopStraightHits(windows, holeMask, cards) {
  let hits = 0;
  function includeWindows(start, required, sign) {
    for (let i = start; i < windows.length; i++) {
      const union = required | (windows[i] & ~holeMask);
      const ranks = popCount(union);
      if (ranks > cards) continue;
      hits += sign * boardsWithRanks(ranks, cards);
      includeWindows(i + 1, union, -sign);
    }
  }
  includeWindows(0, 0, 1);
  return hits;
}

function preflopFlushHits(cards) {
  let hits = 0;
  for (let suited = 3; suited <= cards; suited++) {
    hits += choose(11, suited) * choose(39, cards - suited);
  }
  return hits;
}

function preflopTripsHits(pocketRank, cards) {
  // Exactly one more pocket-rank card and distinct side ranks. With five
  // board cards, remove straight rank sets and three possible flush suits
  // for each choice of the third card in the set.
  const others = cards - 1;
  if (cards < 5) return 2 * choose(12, others) * 4 ** others;
  const straightSets = STRAIGHTS.filter((mask) => mask & (1 << pocketRank)).length;
  return 2 * (choose(12, others) - straightSets) * (4 ** others - 3);
}

function target(id, label, matches, preflopHits) {
  return { id, label, matches, preflopHits };
}

function analyzeCards(holes, board) {
  const rankCounts = new Uint8Array(13);
  const suitCounts = new Uint8Array(4);
  const holeRanks = holes.map((card) => RANKS.indexOf(card[0]));
  const holeSuits = holes.map((card) => SUITS.indexOf(card[1]));
  const holeMask = (1 << holeRanks[0]) | (1 << holeRanks[1]);
  const straightWindows = STRAIGHTS.filter((mask) => mask & holeMask);
  const straight = (ranks) => straightWindows.some((mask) => (ranks & mask) === mask);
  const pocketRank = holeRanks[0];
  const isPocketPair = pocketRank === holeRanks[1];
  const gap = Math.abs(holeRanks[0] - holeRanks[1]);
  const isWheelHolding = (holeMask & 0x1000) !== 0 && (holeMask & 0xf) !== 0;
  const isConnected = !isPocketPair && (gap <= 4 || isWheelHolding);
  const targets = [];
  const draws = [];
  let visibleRanks = 0;
  for (const card of holes.concat(board)) {
    const rank = RANKS.indexOf(card[0]);
    visibleRanks |= 1 << rank;
    rankCounts[rank]++;
    suitCounts[SUITS.indexOf(card[1])]++;
  }

  function flushTarget(suit) {
    return target(`flush_${SUITS[suit]}`, `${SUIT_NAMES[suit]}同花`, () => suitCounts[suit] >= 5, preflopFlushHits);
  }
  const straightTarget = target('straight', '底牌参与的顺子', straight,
    (cards) => preflopStraightHits(straightWindows, holeMask, cards));

  if (holeSuits[0] === holeSuits[1]) targets.push(flushTarget(holeSuits[0]));
  if (isConnected) targets.push(straightTarget);
  if (isPocketPair) {
    targets.push(target('trips', '恰为暗三条', () =>
      rankCounts[pocketRank] === 3 && !rankCounts.some((count, rank) => rank !== pocketRank && count >= 2) &&
      !suitCounts.some((count) => count >= 5) && !straight(visibleRanks),
    (cards) => preflopTripsHits(pocketRank, cards)));
  }
  if (targets.length === 0) {
    targets.push(target('pair', '底牌击中一对或以上', () =>
      holeRanks.some((rank) => rankCounts[rank] >= 2), (cards) => choose(50, cards) - choose(44, cards)));
  }

  if (board.length === 0) {
    return {
      targets: targets.map((entry) => formatTarget(entry, false, '翻牌',
        entry.preflopHits(3), choose(50, 3), entry.preflopHits(5), choose(50, 5), [])),
      draws
    };
  }

  const hasDraws = board.length === 3 || board.length === 4;
  if (hasDraws) {
    for (const suit of new Set(holeSuits)) {
      if (suitCounts[suit] === 4) {
        draws.push({ ...flushTarget(suit), label: '同花听牌' });
      }
    }
    if (!straight(visibleRanks)) {
      const missing = straightWindows.map((mask) => mask & ~visibleRanks);
      const oneRankShort = missing.filter((mask) => popCount(mask) === 1);
      if (oneRankShort.length) {
        // Two windows sharing the same four ranks give a true open-ended
        // draw. Two different runs of four ranks give a double gutshot.
        const runs = straightWindows.filter((_, i) => popCount(missing[i]) === 1)
          .map((mask) => mask & visibleRanks);
        const distinctOuts = new Set(oneRankShort).size;
        const label = new Set(runs).size < runs.length ? '两头顺听牌'
          : distinctOuts > 1 ? '双卡顺听牌' : '卡顺听牌';
        draws.push({ ...straightTarget, label });
      }
    }
  }

  const probes = [...targets, ...draws].map((entry) => ({
    ...entry, achieved: entry.matches(visibleRanks), outs: [], oneHits: 0, twoHits: 0
  }));
  const flop = board.length === 3;
  const known = new Set(holes.concat(board));
  const unseen = hasDraws ? DECK.filter((card) => !known.has(card)).map((card) => ({
    code: card, rank: RANKS.indexOf(card[0]), suit: SUITS.indexOf(card[1])
  })) : [];

  function add(card) {
    rankCounts[card.rank]++;
    suitCounts[card.suit]++;
    visibleRanks |= 1 << card.rank;
  }
  function remove(card) {
    suitCounts[card.suit]--;
    if (--rankCounts[card.rank] === 0) visibleRanks &= ~(1 << card.rank);
  }

  for (let i = 0; i < unseen.length; i++) {
    const card = unseen[i];
    add(card);
    for (const probe of probes) {
      if (!probe.matches(visibleRanks)) continue;
      probe.oneHits++;
      if (!probe.achieved) probe.outs.push(card.code);
    }
    if (flop) {
      for (let j = i + 1; j < unseen.length; j++) {
        add(unseen[j]);
        for (const probe of probes) {
          if (probe.matches(visibleRanks)) probe.twoHits++;
        }
        remove(unseen[j]);
      }
    }
    remove(card);
  }

  const riverTotal = choose(unseen.length, 5 - board.length);
  const riverHits = (probe) => flop ? probe.twoHits : hasDraws ? probe.oneHits : Number(probe.achieved);
  return {
    targets: probes.slice(0, targets.length).map((probe) => formatTarget(probe, probe.achieved,
      flop ? '转牌' : null, flop ? probe.oneHits : null, flop ? unseen.length : null,
      riverHits(probe), riverTotal, probe.outs)),
    draws: probes.slice(targets.length).map((probe) => ({
      id: probe.id,
      label: probe.label,
      outsCount: probe.outs.length,
      outs: probe.outs,
      turnPct: flop ? percent(probe.oneHits, unseen.length) : null,
      riverPct: percent(riverHits(probe), riverTotal)
    }))
  };
}

function percent(hits, total) {
  return total === null ? null : 100 * hits / total;
}

function formatTarget(entry, achieved, nextStreetLabel, nextStreetHits, nextStreetTotal, riverHits, riverTotal, outs) {
  const statusLabel = entry.id === 'trips' ? '暗三条' : entry.label;
  return {
    id: entry.id,
    label: entry.label,
    achieved,
    statusText: `${achieved ? '已成' : '未成'}${statusLabel}`,
    nextStreetLabel,
    nextStreetPct: percent(nextStreetHits, nextStreetTotal),
    nextStreetHits,
    nextStreetTotal,
    riverPct: percent(riverHits, riverTotal),
    riverHits,
    riverTotal,
    outs
  };
}

function seatPotOdds(view, player) {
  const call = view.legalActions?.callAmount;
  if (!(call > 0)) return null;
  let pot = view.pot;
  const players = view.seats.filter(Boolean);
  if (players.every((seat) => Number.isFinite(seat.totalCommitted))) {
    const cap = player.totalCommitted + call;
    const committed = players.reduce((sum, seat) => sum + seat.totalCommitted, 0);
    if (committed === pot) {
      pot = players.reduce((sum, seat) => sum + Math.min(seat.totalCommitted, cap), 0);
    }
  }
  const odds = computePotOdds(pot, call);
  const { potAfterCall, ratioText, requiredEquityDisplay } = odds;
  return { ...odds, explanation: `要补 ${call}，跟完底池 ${potAfterCall}，所需权益 ${requiredEquityDisplay}（底池赔率 ${ratioText}）` };
}

// Each cell gives [aggressive frequency, call frequency]. The remaining
// frequency is fold, or check when there is no price to continue.
const PREFLOP_TABLE = {
  open: {
    premium: [[100, 0], [100, 0], [100, 0]],
    strong: [[100, 0], [100, 0], [100, 0]],
    suitedAce: [[25, 0], [60, 0], [85, 0]],
    suitedConnector: [[0, 0], [35, 0], [65, 0]],
    broadway: [[30, 0], [70, 0], [90, 0]],
    smallPair: [[25, 0], [65, 0], [85, 0]],
    weak: [[0, 0], [0, 0], [0, 0]]
  },
  raise: {
    premium: [[85, 15], [90, 10], [90, 10]],
    strong: [[20, 45], [30, 55], [25, 65]],
    suitedAce: [[10, 10], [15, 35], [10, 60]],
    suitedConnector: [[0, 0], [5, 30], [0, 55]],
    broadway: [[0, 10], [10, 35], [10, 50]],
    smallPair: [[0, 15], [0, 45], [0, 55]],
    weak: [[0, 0], [0, 0], [0, 0]]
  },
  threeBet: {
    premium: [[65, 35], [65, 35], [65, 35]],
    strong: [[0, 40], [5, 60], [5, 55]],
    suitedAce: [[5, 0], [5, 15], [5, 10]],
    suitedConnector: [[0, 0], [0, 15], [0, 10]],
    broadway: [[0, 0], [0, 10], [0, 5]],
    smallPair: [[0, 0], [0, 15], [0, 10]],
    weak: [[0, 0], [0, 0], [0, 0]]
  }
};

const GROUP_LABELS = {
  premium: '强牌', strong: '中强牌', suitedAce: '同花 A', suitedConnector: '同花连张',
  broadway: '宽牌', smallPair: '小口袋对子', weak: '弱起手牌'
};
const SCENE_LABELS = { open: '未加注开池', raise: '面对加注', threeBet: '面对 3-Bet' };

function handGroup(holes) {
  const [high, low] = holes.map((card) => RANKS.indexOf(card[0])).sort((a, b) => b - a);
  const suited = holes[0][1] === holes[1][1];
  if ((high === low && high >= 9) || (high === 12 && low === 11)) return 'premium';
  if ((high === low && high >= 5) || (high === 12 && low >= 9) || (suited && high === 11 && low === 10)) return 'strong';
  if (high === low) return 'smallPair';
  if (suited && high === 12) return 'suitedAce';
  if (suited && high - low === 1) return 'suitedConnector';
  if (low >= 8) return 'broadway';
  return 'weak';
}

function tablePosition(view, players) {
  if (view.viewerSeat === view.buttonSeat) return 'BTN';
  if (view.viewerSeat === view.sbSeat) return 'SB';
  if (view.viewerSeat === view.bbSeat) return 'BB';
  const clockwise = players.map((seat) => seat.seatIndex).sort((a, b) => a - b);
  const buttonIndex = clockwise.indexOf(view.buttonSeat);
  const seatIndex = clockwise.indexOf(view.viewerSeat);
  if (buttonIndex < 0 || seatIndex < 0) return null;
  return POSITION_NAMES[players.length]?.[(seatIndex - buttonIndex + players.length) % players.length];
}

function preflopSpot(view, player, legal) {
  const players = view.seats.filter(Boolean);
  const position = tablePosition(view, players);
  const config = view.config || {};
  const bigBlind = config.bigBlind || DEFAULT_CONFIG.bigBlind;
  if (!POSITION_NAMES[players.length] || !position || config.ante || config.straddle ||
      (config.variant && config.variant !== 'NLHE') || (config.bettingStructure && config.bettingStructure !== 'no-limit') ||
      (!legal.canRaise && !legal.canBet)) return null;

  const startStack = (seat) => seat.stack + seat.totalCommitted;
  const opponents = players.filter((seat) => seat !== player && !seat.folded);
  const effective = Math.min(startStack(player), Math.max(...opponents.map(startStack))) / bigBlind;
  const configuredDepth = config.startingStack / bigBlind;
  const depth = Number.isFinite(effective) ? effective : configuredDepth;
  if (Number.isFinite(depth) && (depth < 50 || depth > 150)) return null;

  const actions = (view.actionLog || []).filter((entry) => entry.handId === view.handId && entry.street === PHASES.PREFLOP);
  if (actions.some((entry) => / 跟注 \d+(?:（全下）)?$/.test(entry.text))) return null;
  const currentBet = view.currentBet ?? ((legal.myStreetBet || 0) + (legal.callAmount || 0));
  const raises = actions.filter((entry) => / (?:加注到|下注) \d+（再投入 \d+）$/.test(entry.text)).length
    || Number(currentBet > bigBlind);
  if (raises > 2 || (raises === 1 && currentBet > 5 * bigBlind) ||
      (raises === 2 && currentBet > 18 * bigBlind)) return null;

  const scene = ['open', 'raise', 'threeBet'][raises];
  const band = ['SB', 'BB'].includes(position) || (position === 'BTN' && players.length === 2) ? 2
    : ['BTN', 'CO', 'HJ'].includes(position) ? 1 : 0;
  return { position, scene, band, bigBlind, currentBet };
}

function aggressiveAction(legal, size, freqPct) {
  const unit = Math.max(1, Number(legal.betUnit) || 1);
  const rawClamped = Math.min(legal.maxTargetStreetBet, Math.max(legal.minTargetStreetBet, Math.round(size)));
  let targetStreetBet = rawClamped;
  if (targetStreetBet < legal.maxTargetStreetBet && targetStreetBet % unit !== 0) {
    const snapped = Math.round(targetStreetBet / unit) * unit;
    if (snapped >= legal.minTargetStreetBet && snapped <= legal.maxTargetStreetBet) {
      targetStreetBet = snapped;
    } else {
      const ceilSnapped = Math.ceil(legal.minTargetStreetBet / unit) * unit;
      targetStreetBet = ceilSnapped <= legal.maxTargetStreetBet ? ceilSnapped : legal.maxTargetStreetBet;
    }
  }
  const preview = computeBetPreview(legal, targetStreetBet);
  return { label: preview.buttonText, actionType: preview.actionType, targetStreetBet, freqPct };
}

function passiveAction(legal, actionType, freqPct) {
  const label = { call: `跟注 ${legal.callAmount}`, check: '过牌', fold: '弃牌' }[actionType];
  return { label, actionType, freqPct };
}

function preflopStrategy(view, player, holes, legal) {
  const spot = preflopSpot(view, player, legal);
  if (!spot) return null;
  const { position, scene, band, bigBlind, currentBet } = spot;
  const group = handGroup(holes);
  const [raisePct, callPct] = PREFLOP_TABLE[scene][group][band];
  const actions = [];
  if (raisePct > 0) {
    const size = scene === 'open' ? (band === 2 ? 3 : 2.5) * bigBlind
      : currentBet * (scene === 'raise' ? (band === 2 ? 3.5 : 3) : 2.25);
    actions.push(aggressiveAction(legal, size, raisePct));
  }
  const call = legal.canCall ? callPct : 0;
  if (call > 0) actions.push(passiveAction(legal, 'call', call));
  const remainder = 100 - raisePct - call;
  if (remainder > 0) actions.push(passiveAction(legal, legal.canCheck ? 'check' : 'fold', remainder));
  return {
    source: 'GTO 翻前参考',
    matched: true,
    summary: actions.map(({ label, freqPct }) => `${label} ${freqPct}%`).join('，'),
    reason: `${position} 位${SCENE_LABELS[scene]}，起手牌属于${GROUP_LABELS[group]}。频率为按位置和行动场景编写的教学参考。`,
    actions
  };
}

function practicalStrategy(view, holes, board, draws, potOdds) {
  const legal = view.legalActions;
  const hand = board.length >= 3 ? evaluateHand(holes.concat(board)) : null;
  const handLabel = hand ? `当前最佳牌型为${hand.handName}。` : `当前持有${GROUP_LABELS[handGroup(holes)]}。`;
  const drawLabel = draws.map((draw) => `${draw.label}有 ${draw.outsCount} 张直接补牌，到河牌成牌概率 ${draw.riverPct.toFixed(1)}%`).join('，');
  const oddsLabel = potOdds ? `${potOdds.explanation}。跟注还要估计对手范围和摊牌时的胜率。` : '';
  const actions = [];
  let advice = '当前无需行动。';
  if (legal) {
    const strong = hand?.category >= CATEGORY.TWO_PAIR;
    const veryStrong = hand?.category >= CATEGORY.TRIPS;
    const premium = !hand && handGroup(holes) === 'premium';
    if ((veryStrong || premium || (strong && !legal.canCall)) && (legal.canBet || legal.canRaise)) {
      const size = Math.max(view.currentBet || 0, legal.myStreetBet || 0) + view.pot * 0.6;
      actions.push(aggressiveAction(legal, size, 100));
      advice = '可主动投入筹码，争取让较弱的牌跟注。';
    } else if (legal.canCheck) {
      actions.push(passiveAction(legal, 'check', 100));
      advice = '可免费过牌，保留筹码并观察下一步行动。';
    } else if (legal.canCall) {
      const bestImmediateDraw = Math.max(0, ...draws.map((draw) => draw.turnPct ?? draw.riverPct));
      const call = strong || premium || bestImmediateDraw >= potOdds?.requiredEquityPct;
      actions.push(passiveAction(legal, call ? 'call' : 'fold', 100));
      advice = call ? '可考虑跟注，尤其是对手范围较宽时。' : '建议弃牌，当前牌力或下一张牌改善的机会不足以支持这次跟注。';
    } else if (legal.canFold) {
      actions.push(passiveAction(legal, 'fold', 100));
      advice = '建议弃牌。';
    }
  }
  return {
    source: '实战提示',
    matched: false,
    summary: actions[0]?.label || advice,
    reason: `暂无匹配 GTO 策略，以下为实战提示。${handLabel}${drawLabel ? `${drawLabel}。` : ''}${oddsLabel}${advice}`,
    actions
  };
}

function analyzeSeatView(view) {
  const player = view?.seats?.[view.viewerSeat];
  const holes = player?.holeCards;
  if (view?.phase === PHASES.WAITING || view?.handId === 0 || !Array.isArray(holes) ||
      holes.length !== 2 || !holes.every(isValidCard)) {
    return { available: false, potOdds: null, targets: [], draws: [], strategy: null };
  }
  const board = view.board || [];
  const potOdds = seatPotOdds(view, player);
  const { targets, draws } = analyzeCards(holes, board);
  const reference = board.length === 0 && view.legalActions
    ? preflopStrategy(view, player, holes, view.legalActions) : null;
  const strategy = reference || practicalStrategy(view, holes, board, draws, potOdds);
  return { available: true, potOdds, targets, draws, strategy };
}

module.exports = { analyzeSeatView };
