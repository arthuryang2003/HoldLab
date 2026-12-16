(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../../../shared/protocol'));
  } else {
    root.HoldLabClientLogic = factory(root.HoldLabProtocol);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (protocol) {
  'use strict';

  /**
   * Parse an invite address `IP:PORT/ROOMCODE` or a reconnect code
   * `IP:PORT/ROOMCODE#playerToken`. An optional `ws://` prefix is tolerated.
   */
  function parseJoinInput(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return { ok: false, error: '请输入邀请地址，例如 192.168.1.5:37890/AB12CD' };
    let body = text.replace(/^wss?:\/\//i, '');
    let playerToken = null;
    const hashIdx = body.indexOf('#');
    if (hashIdx >= 0) {
      playerToken = body.slice(hashIdx + 1).trim() || null;
      body = body.slice(0, hashIdx).trim();
    }
    const m = /^([A-Za-z0-9.\-]+):(\d{1,5})\/([A-Za-z0-9]+)\/?$/.exec(body);
    if (!m) {
      return { ok: false, error: '邀请地址格式应为 IP:端口/房间码，例如 192.168.1.5:37890/AB12CD' };
    }
    const port = Number(m[2]);
    if (!(port >= 1 && port <= 65535)) return { ok: false, error: '端口应在 1 到 65535 之间' };
    const host = m[1];
    const roomCode = m[3].toUpperCase();
    return {
      ok: true,
      host,
      port,
      roomCode,
      playerToken,
      isReconnect: !!playerToken,
      wsUrl: `ws://${host}:${port}`,
      inviteText: `${host}:${port}/${roomCode}`
    };
  }

  function buildReconnectCode(inviteText, playerToken) {
    if (!inviteText || !playerToken) return '';
    return `${inviteText}#${playerToken}`;
  }

  function formatPotOddsText(potOdds) {
    if (!potOdds) return '';
    return `底池赔率 ${potOdds.ratioText} · 所需权益 ${potOdds.requiredEquityDisplay}`;
  }

  function potOddsTextFor(pot, callAmount) {
    return formatPotOddsText(protocol.computePotOdds(pot, callAmount));
  }

  /** Clamp a raw slider/input value into the legal street-total range. */
  function clampTarget(legalActions, raw) {
    if (!legalActions) return 0;
    const min = legalActions.minTargetStreetBet;
    const max = legalActions.maxTargetStreetBet;
    const n = Math.floor(Number(raw));
    if (raw === '' || raw === null || raw === undefined || !Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  /**
   * Sync slider/number input/quick buttons. Returns the clamped value to show
   * in all three controls plus the live preview for that value.
   */
  function syncBetTarget(legalActions, raw) {
    const value = clampTarget(legalActions, raw);
    return { value, preview: protocol.computeBetPreview(legalActions, value) };
  }

  function computeRaisePopoverTargets(legalActions, pot, currentBet, options) {
    return protocol.computeQuickBetTargets(legalActions, pot, currentBet, options);
  }

  function seatName(view, seatIndex) {
    if (!view || seatIndex === null || seatIndex === undefined) return '';
    const seat = (view.seats || [])[seatIndex];
    return seat?.nickname ?? view.settlement?.seatNames?.[seatIndex] ?? `座位 ${seatIndex + 1}`;
  }

  function describeSeatTags(seat) {
    if (!seat) return [];
    const tags = [];
    if (seat.isHost) tags.push({ text: '房主', kind: 'host' });
    tags.push(seat.connected ? { text: '在线', kind: 'online' } : { text: '断线', kind: 'offline' });
    if (seat.folded) tags.push({ text: '已弃牌', kind: 'folded' });
    if (seat.allIn) tags.push({ text: '全下', kind: 'allin' });
    return tags;
  }

  function describeSeatAction(seat) {
    const legacy = typeof seat?.lastAction === 'string' ? seat.lastAction.trim() : '';
    const legacyTypes = [
      ['盲', 'blind'], ['弃牌', 'fold'], ['过牌', 'check'],
      ['跟注', 'call'], ['下注', 'bet']
    ];
    let type = seat?.lastActionType;
    if (legacy.includes('加注')) type = 'raise';
    else if (type !== 'raise' && !legacyTypes.some(([, kind]) => kind === type)) {
      type = legacyTypes.find(([word]) => legacy.includes(word))?.[1] ?? null;
    }
    const isAllIn = Boolean(seat?.allIn || legacy.includes('全下'));
    const isReRaise = type === 'raise' && (seat?.raiseLevel >= 3 || legacy.includes('再加注'));
    const prefixes = { blind: '盲注', call: '跟注', bet: '下注', raise: isReRaise ? '再加注' : '加注' };
    const prefix = isAllIn ? '全下' : prefixes[type] || '投入';
    const amount = Number(seat?.streetBet);
    const label = Number.isFinite(amount) && amount > 0 ? `${prefix} ${amount}` : '';
    return { type, isAllIn, isReRaise, label };
  }

  function turnText(view) {
    if (!view) return '';
    if (view.phase === 'waiting' || !view.handId) return '等待房主开始一手';
    if (view.phase === 'hand_over') return '本手结束';
    if (view.phase === 'showdown') return '摊牌中';
    if (view.actingSeat === null || view.actingSeat === undefined) return '';
    if (view.actingSeat === view.viewerSeat) return '轮到你行动';
    return `等待 ${seatName(view, view.actingSeat)} 行动`;
  }

  /**
   * Derive everything the table screen needs from a SeatView.
   * opts.pending: an action has been sent and no new state has arrived yet.
   */
  function deriveTableState(view, opts) {
    const options = opts || {};
    const pending = !!options.pending;
    const seats = (view && view.seats) || [];
    const me = view ? seats[view.viewerSeat] || null : null;
    const opponents = seats.filter((s) => s && view && s.seatIndex !== view.viewerSeat);
    const la = view ? view.legalActions : null;
    const isMyTurn = !!(view && la && view.actingSeat === view.viewerSeat);
    const canAct = isMyTurn && !pending;

    let checkCall = { enabled: false, text: '过牌', actionType: null };
    let potOddsText = '';
    if (la) {
      if (la.canCheck) {
        checkCall = { enabled: canAct, text: '过牌', actionType: 'check' };
      } else if (la.canCall) {
        const allInCall = la.myStack !== undefined && la.callAmount >= la.myStack;
        checkCall = {
          enabled: canAct,
          text: allInCall ? `跟注 ${la.callAmount}（全下）` : `跟注 ${la.callAmount}`,
          actionType: 'call'
        };
        potOddsText = formatPotOddsText(la.potOdds || protocol.computePotOdds(view.pot, la.callAmount));
      }
    }

    const betAllowed = !!(la && (la.canBet || la.canRaise));
    const quickTargets = betAllowed ? protocol.computeQuickBetTargets(la, view.pot, view.currentBet) : [];
    const slider = betAllowed
      ? { min: la.minTargetStreetBet, max: la.maxTargetStreetBet, step: 1, defaultValue: la.minTargetStreetBet }
      : null;

    return {
      me,
      opponents,
      isMyTurn,
      canAct,
      pending,
      phaseLabel: view ? protocol.PHASE_LABELS[view.phase] || view.phase : '',
      turnText: turnText(view),
      potText: `底池 ${view ? view.pot || 0 : 0}`,
      fold: { enabled: !!(canAct && la && la.canFold), text: '弃牌' },
      checkCall,
      bet: { enabled: canAct && betAllowed, verb: la && la.canRaise ? '加注到' : '下注' },
      potOddsText,
      quickTargets,
      slider,
      actionBarEnabled: canAct
    };
  }

  /** Build the action message for a confirmed action. */
  function buildActionMessage(view, actionType, targetStreetBet, actionId) {
    const msg = {
      type: protocol.CLIENT_MSG.ACTION,
      handId: view.handId,
      actionId: actionId || protocol.newActionId(),
      actionType
    };
    if (actionType === 'bet' || actionType === 'raise') msg.targetStreetBet = targetStreetBet;
    return msg;
  }

  function settlementPotEntries(settlement) {
    const pots = settlement.pots || [];
    const showdown = new Map((settlement.showdown || []).map((hand) => [hand.seatIndex, hand]));
    return pots.map((pot, index) => {
      const potIndex = pot.potIndex ?? index;
      const potType = pot.potType ?? (potIndex === 0 ? 'main' : 'side');
      let potLabel = pot.potLabel;
      if (potLabel === undefined) {
        if (pots.length === 1) potLabel = '底池';
        else if (potType === 'main') potLabel = '主池';
        else potLabel = pots.length === 2 ? '边池' : `边池 ${potIndex}`;
      }
      const winners = pot.winners || [];
      if (!winners.length) return [];
      // Legacy pots already list tied winners in odd-chip order.
      const share = Math.floor(pot.amount / winners.length);
      const remainder = pot.amount % winners.length;
      return winners.map((seatIndex, winnerIndex) => {
        let handName = pot.winningHandName;
        if (handName === undefined) {
          const hand = showdown.get(seatIndex);
          handName = hand?.handName || null;
          if (handName === '高牌') handName = protocol.describeRevealedHighCard(hand, hand.holeCards);
        }
        return {
          seatIndex,
          entry: {
            potLabel,
            potType,
            amount: pot.payouts?.[seatIndex] ?? (share + Number(winnerIndex < remainder)),
            handName,
            isHighCard: Boolean(handName?.startsWith('高牌'))
          }
        };
      });
    });
  }

  function describeSettlement(view) {
    const st = view && view.settlement;
    if (!st) return null;
    const nameOf = (i) => seatName(view, i);
    const winnersSet = new Set();
    (st.pots || []).forEach((p) => (p.winners || []).forEach((w) => winnersSet.add(w)));
    const winners = Array.from(winnersSet).map(nameOf);
    const pots = settlementPotEntries(st).map((entries, index) => {
      const pot = st.pots[index];
      if (st.pots.length === 1 && pot.potLabel === undefined) {
        const names = entries.map(({ seatIndex }) => nameOf(seatIndex)).join('、') || '—';
        return `主池 ${pot.amount} → ${names}`;
      }
      if (!entries.length) return `${pot.potLabel || '底池'} ${pot.amount} → —`;
      return entries.map(({ seatIndex, entry }) => {
        const award = `赢得${entry.potLabel} +${entry.amount}`;
        if (entry.isHighCard) return `${nameOf(seatIndex)} 凭${entry.handName} ${award}`;
        if (entry.handName) return `${nameOf(seatIndex)} 组成${entry.handName}，${award}`;
        return `${nameOf(seatIndex)} ${award}`;
      }).join('；');
    });
    const showdown = (st.showdown || []).map((s) => ({
      name: nameOf(s.seatIndex),
      holeCards: s.holeCards || [],
      handName: s.handName || '',
      bestFive: s.bestFive || []
    }));
    const changes = Object.keys(st.netChange || {}).map((k) => {
      const v = st.netChange[k];
      return { name: nameOf(Number(k)), value: v, text: v > 0 ? `+${v}` : `${v}` };
    });
    return {
      title: `${winners.join('、') || '—'} 赢得本手`,
      reasonText: st.reason === 'showdown' ? '摊牌比牌' : '对手弃牌',
      winners,
      pots,
      showdown,
      changes
    };
  }

  function describeSettlementWinners(view) {
    const settlement = view?.settlement;
    if (!settlement) return [];

    const winners = new Set();
    const entriesBySeat = new Map();
    for (const entries of settlementPotEntries(settlement)) {
      for (const { seatIndex, entry } of entries) {
        if (!Number.isInteger(seatIndex) || seatIndex < 0) continue;
        winners.add(seatIndex);
        if (!entriesBySeat.has(seatIndex)) entriesBySeat.set(seatIndex, []);
        entriesBySeat.get(seatIndex).push(entry);
      }
    }
    const payouts = settlement.payouts || {};
    for (const [key, amount] of Object.entries(payouts)) {
      const seatIndex = Number(key);
      if (String(seatIndex) === key && Number.isInteger(seatIndex) && seatIndex >= 0 && amount > 0) {
        winners.add(seatIndex);
      }
    }
    const showdown = new Map((settlement.showdown || []).map((entry) => [entry.seatIndex, entry]));
    return Array.from(winners, (seatIndex) => {
      const hand = showdown.get(seatIndex);
      return {
        seatIndex,
        name: seatName(view, seatIndex),
        handName: hand?.handName || '',
        bestFive: hand?.bestFive || [],
        payout: Number(payouts[seatIndex]) || 0,
        netChange: settlement.netChange?.[seatIndex] ?? null,
        potEntries: entriesBySeat.get(seatIndex) || []
      };
    });
  }

  /**
   * Format per-table player statistics for compact seat badges and the tagging modal.
   * stats: { handsPlayed, vpipHands, pfrHands, facedBetCount, foldedToBetCount }
   */
  function formatPlayerStats(stats) {
    const s = stats && typeof stats === 'object' ? stats : {};
    const handsPlayed = Math.max(0, Math.floor(Number(s.handsPlayed) || 0));
    const vpipHands = Math.max(0, Math.floor(Number(s.vpipHands) || 0));
    const pfrHands = Math.max(0, Math.floor(Number(s.pfrHands) || 0));
    const facedBetCount = Math.max(0, Math.floor(Number(s.facedBetCount) || 0));
    const foldedToBetCount = Math.max(0, Math.floor(Number(s.foldedToBetCount) || 0));

    const vpipPct = handsPlayed > 0 ? Math.min(100, Math.round((vpipHands / handsPlayed) * 100)) : null;
    const pfrPct = handsPlayed > 0 ? Math.min(100, Math.round((pfrHands / handsPlayed) * 100)) : null;
    const foldPct = facedBetCount > 0 ? Math.min(100, Math.round((foldedToBetCount / facedBetCount) * 100)) : null;

    const vpipText = vpipPct === null ? '—' : `${vpipPct}%`;
    const pfrText = pfrPct === null ? '—' : `${pfrPct}%`;
    const foldToBetText = facedBetCount > 0 ? `${foldedToBetCount}/${facedBetCount} (${foldPct}%)` : '0/0';
    const compactText = handsPlayed > 0 ? `VPIP ${vpipPct}%` : '';

    return {
      handsPlayed,
      vpipHands,
      pfrHands,
      facedBetCount,
      foldedToBetCount,
      vpipPct,
      pfrPct,
      foldPct,
      vpipText,
      pfrText,
      foldToBetText,
      compactText,
      summaryItems: [
        { label: '已打手数', value: `${handsPlayed} 手` },
        { label: '入池率 VPIP', value: vpipText },
        { label: '翻前加注 PFR', value: pfrText },
        { label: '面对下注弃牌', value: foldToBetText }
      ]
    };
  }

  /**
   * Compute balanced arc positions (percentage left/top) for 1..8 opponents
   * around the 3D table stage so seats never collide with the center board.
   */
  function getOpponentArcPositions(count) {
    const n = Math.max(0, Math.min(protocol.MAX_SEATS - 1, Math.floor(Number(count) || 0)));
    const presets = {
      0: [],
      1: [
        { left: 24, top: 20 }
      ],
      2: [
        { left: 20, top: 22 },
        { left: 80, top: 22 }
      ],
      3: [
        { left: 13, top: 44 },
        { left: 26, top: 16 },
        { left: 87, top: 44 }
      ],
      4: [
        { left: 12, top: 48 },
        { left: 26, top: 16 },
        { left: 74, top: 16 },
        { left: 88, top: 48 }
      ],
      5: [
        { left: 12, top: 52 },
        { left: 14, top: 34 },
        { left: 27, top: 14 },
        { left: 73, top: 14 },
        { left: 88, top: 52 }
      ],
      6: [
        { left: 11, top: 55 },
        { left: 15, top: 25 },
        { left: 29, top: 12 },
        { left: 71, top: 12 },
        { left: 85, top: 25 },
        { left: 89, top: 55 }
      ],
      8: [
        { left: 22, top: 69 }, { left: 10, top: 48 },
        { left: 17, top: 27 }, { left: 35, top: 12 },
        { left: 65, top: 12 }, { left: 83, top: 27 },
        { left: 90, top: 48 }, { left: 78, top: 69 }
      ],
      7: [
        { left: 12, top: 69 },
        { left: 12, top: 50 },
        { left: 15, top: 31 },
        { left: 29, top: 12 },
        { left: 71, top: 12 },
        { left: 85, top: 31 },
        { left: 88, top: 50 }
      ]
    };
    return presets[n] || [];
  }

  // A card pair and its wider plaque have different horizontal footprints.
  // Each collision excludes an interval of downward shifts for the whole group.
  function revealShift(parts, obstacles, bottom, gap) {
    let shift = Math.max(0, 8 - Math.min(...parts.map(p => p.top)));
    const limit = Math.max(0, bottom - Math.max(...parts.map(p => p.bottom)));
    const blocked = [];
    for (const part of parts) {
      for (const box of obstacles) {
        if (part.left >= box.right + 3 || part.right <= box.left - 3) continue;
        blocked.push([box.top - gap - part.bottom, box.bottom + gap - part.top]);
      }
    }
    for (const [start, end] of blocked.sort((a, b) => a[0] - b[0])) {
      if (shift > start && shift < end) shift = end;
    }
    return Math.min(shift, limit);
  }

  // Pointer lock can deliver a cursor warp on capture or at a display boundary.
  // Cap the total turn per frame as well, so split events cannot cause a sudden reversal.
  function accumulateWalkTurn(turn, movementX, sensitivity, justLocked = false) {
    if (!Number.isFinite(movementX) || Math.abs(movementX) > (justLocked ? 96 : 320)) return turn;
    const limit = Math.PI / 8;
    const next = turn - movementX * (0.007 / 4) * sensitivity;
    return Math.max(-limit, Math.min(limit, next));
  }

  const LIFT_LOOK_LIMIT = 2.1;
  const LIFT_LOOK_LEAD = .18;
  const clampLift = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function accumulateLiftLook(pending, movementY, sensitivity, first = false) {
    if (first || !Number.isFinite(movementY) || Math.abs(movementY) >= 160 || !Number.isFinite(sensitivity)) return pending;
    const delta = clampLift(-movementY * .019 * sensitivity, LIFT_LOOK_LEAD);
    return clampLift(pending + delta, LIFT_LOOK_LEAD);
  }

  function stepLiftLook(pitch, target, pending, elapsedMs) {
    const lag = target - pitch;
    // A reversal should act on the visible angle, not spend a frame catching up.
    const base = lag * pending < 0 ? pitch : target;
    target = clampLift(pitch + clampLift(base + pending - pitch, LIFT_LOOK_LEAD), LIFT_LOOK_LIMIT);
    const gap = target - pitch;
    if (Math.abs(gap) < .001) return { pitch: target, target };
    const follow = -Math.expm1(-Math.max(0, Math.min(50, elapsedMs)) / 30);
    return { pitch: pitch + clampLift(gap * follow, .10), target };
  }

  function playSwings(frame, listener, audio) {
    if (!audio) return;
    const swings = frame.swings ?? [];
    // Reserve the first mixer slots for the local action in a busy room.
    const ordered = swings.length > 1 && listener ? [...swings].sort((a, b) =>
      Number(b.clientUid === listener.clientUid) - Number(a.clientUid === listener.clientUid)) : swings;
    for (const swing of ordered) {
      const source = frame.players.find(p => p.clientUid === swing.clientUid);
      if (!source) continue;
      const distance = Math.hypot(source.x - (listener?.x ?? 0), source.z - (listener?.z ?? 0));
      const level = 1 / (1 + (distance / 8) ** 2);
      if (swing.bat) audio.playBatSwing(level);
      else audio.playPunch(level);
      // Align the contact transient with the peak of the 440 ms / 200 ms animation.
      if (swing.hit) audio.playImpact(swing.bat, level, swing.bat ? 0.242 : 0.072);
    }
  }

  return {
    playSwings,
    accumulateWalkTurn,
    accumulateLiftLook,
    stepLiftLook,
    revealShift,
    parseJoinInput,
    buildReconnectCode,
    formatPotOddsText,
    potOddsTextFor,
    clampTarget,
    syncBetTarget,
    computeRaisePopoverTargets,
    seatName,
    describeSeatTags,
    describeSeatAction,
    turnText,
    deriveTableState,
    buildActionMessage,
    describeSettlement,
    describeSettlementWinners,
    formatPlayerStats,
    getOpponentArcPositions
  };
});
