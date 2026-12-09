(function () {
  'use strict';

  // ------------------------------------------------------------------ errors
  if (!Array.isArray(window.__holdlabErrors)) {
    window.__holdlabErrors = [];
  }

  window.addEventListener('error', (event) => {
    const msg = event && event.message ? event.message : String(event);
    window.__holdlabErrors.push(msg);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    const msg = reason && reason.message ? reason.message : String(reason);
    window.__holdlabErrors.push(msg);
  });

  const protocol = window.HoldLabProtocol;
  const logic = window.HoldLabClientLogic;
  const samples = window.HoldLabSamples;

  if (!protocol || !logic) {
    window.__holdlabErrors.push('缺少 HoldLabProtocol 或 HoldLabClientLogic 模块');
    return;
  }

  // ------------------------------------------------------------------ DOM refs
  const $ = (id) => document.getElementById(id);

  const el = {
    lobby: $('lobby'),
    formCreate: $('form-create'),
    createNick: $('create-nick'),
    createSb: $('create-sb'),
    createBb: $('create-bb'),
    createStack: $('create-stack'),
    createPort: $('create-port'),
    btnCreate: $('btn-create'),

    formJoin: $('form-join'),
    joinNick: $('join-nick'),
    joinInvite: $('join-invite'),
    btnJoin: $('btn-join'),

    btnSample: $('btn-sample'),
    lobbyError: $('lobby-error'),

    tableScreen: $('table-screen'),
    connBar: $('conn-bar'),
    connText: $('conn-text'),
    btnReconnect: $('btn-reconnect'),
    btnLeave: $('btn-leave'),

    opponents: $('opponents'),
    phaseLabel: $('phase-label'),
    turnText: $('turn-text'),
    board: $('board'),
    pot: $('pot'),
    mySeat: $('my-seat'),

    actionBar: $('action-bar'),
    btnFold: $('btn-fold'),
    btnCheckCall: $('btn-checkcall'),
    potOdds: $('pot-odds'),
    sizing: $('sizing'),
    quickBets: $('quick-bets'),
    betSlider: $('bet-slider'),
    betInput: $('bet-input'),
    previewMain: $('preview-main'),
    previewDetail: $('preview-detail'),
    btnConfirm: $('btn-confirm'),

    roomPanel: $('room-panel'),
    inviteText: $('invite-text'),
    btnCopyInvite: $('btn-copy-invite'),
    blindsText: $('blinds-text'),
    handText: $('hand-text'),
    btnStart: $('btn-start'),

    reconnectCode: $('reconnect-code'),
    btnCopyToken: $('btn-copy-token'),

    settlementPanel: $('settlement-panel'),
    settlement: $('settlement'),
    actionLog: $('action-log'),
    toast: $('toast')
  };

  // ------------------------------------------------------------------ state
  const state = {
    mode: 'lobby', // 'lobby' | 'online' | 'sample'
    ws: null,
    pingTimer: null,
    isHost: false,
    roomInfo: null,
    conn: null, // { wsUrl, roomCode, nickname, hostKey, playerToken, inviteText }
    welcome: null,
    view: null,
    pending: false,
    betRaw: '',
    betTarget: 0,
    lastTurnKey: null,
    toastTimer: null,
    closingIntentionally: false
  };

  // ------------------------------------------------------------------ helpers
  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setLobbyError(message) {
    if (el.lobbyError) el.lobbyError.textContent = message || '';
  }

  function showToast(message, durationMs) {
    if (!el.toast) return;
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    el.toast.textContent = message || '';
    el.toast.hidden = !message;
    if (message) {
      state.toastTimer = setTimeout(() => {
        el.toast.hidden = true;
        state.toastTimer = null;
      }, durationMs || 2800);
    }
  }

  function showScreen(screen) {
    const isTable = screen === 'table';
    if (el.lobby) el.lobby.classList.toggle('hidden', isTable);
    if (el.tableScreen) el.tableScreen.classList.toggle('hidden', !isTable);
  }

  function setConnectionStatus(text, showReconnect) {
    if (el.connText) el.connText.textContent = text || '';
    if (el.btnReconnect) el.btnReconnect.hidden = !showReconnect;
  }

  async function copyToClipboard(text, label) {
    if (!text || text === '—') {
      showToast('暂无可复制内容');
      return;
    }
    try {
      if (window.holdlab && typeof window.holdlab.copyText === 'function') {
        await window.holdlab.copyText(text);
      } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('剪贴板不可用');
      }
      showToast(label ? `已复制${label}` : '已复制到剪贴板');
    } catch (err) {
      showToast(`复制失败：${err && err.message ? err.message : err}`);
    }
  }

  function isWsOpen() {
    return !!(state.ws && state.ws.readyState === WebSocket.OPEN);
  }

  function stopPing() {
    if (state.pingTimer) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }
  }

  function closeWs() {
    stopPing();
    const ws = state.ws;
    state.ws = null;
    if (ws) {
      state.closingIntentionally = true;
      try {
        ws.close(1000, 'client-leave');
      } catch (_) {
        /* ignore */
      }
    }
  }

  function sendWs(payload) {
    if (!isWsOpen()) return false;
    try {
      state.ws.send(JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function currentInviteText() {
    if (state.mode === 'sample') {
      const v = state.view;
      if (v && v.inviteAddress && v.roomCode) return `${v.inviteAddress}/${v.roomCode}`;
      return '离线示例';
    }
    if (state.roomInfo && state.roomInfo.inviteText) return state.roomInfo.inviteText;
    if (state.welcome && state.welcome.inviteText) return state.welcome.inviteText;
    if (state.conn && state.conn.inviteText) return state.conn.inviteText;
    const v = state.view;
    if (v && v.inviteText) return v.inviteText;
    if (v && v.inviteAddress && v.roomCode) return `${v.inviteAddress}/${v.roomCode}`;
    return '—';
  }

  function currentReconnectCode() {
    if (state.mode === 'sample') return '离线示例无需重连口令';
    const token = (state.conn && state.conn.playerToken) || (state.welcome && state.welcome.playerToken);
    const invite = (state.conn && state.conn.inviteText) || currentInviteText();
    if (!token || !invite || invite === '—') return '—';
    return logic.buildReconnectCode(invite, token) || '—';
  }

  function turnKeyOf(view) {
    if (!view) return null;
    const la = view.legalActions;
    return [
      view.handId || 0,
      view.phase || '',
      view.actingSeat === null || view.actingSeat === undefined ? 'none' : view.actingSeat,
      view.currentBet || 0,
      la ? la.minTargetStreetBet : -1,
      la ? la.maxTargetStreetBet : -1,
      la ? la.myStreetBet : -1
    ].join(':');
  }

  // ------------------------------------------------------------------ rendering
  function renderCard(cardStr, faceDown) {
    if (faceDown || !cardStr) {
      const back = createEl('div', 'playing-card back', '');
      back.setAttribute('aria-label', '暗牌');
      return back;
    }
    const info = protocol.formatCard(cardStr);
    const cardEl = createEl('div', `playing-card ${info.color}`);
    cardEl.appendChild(createEl('span', 'card-rank', info.rank));
    cardEl.appendChild(createEl('span', 'card-suit', info.suitSymbol));
    cardEl.setAttribute('aria-label', info.display);
    return cardEl;
  }

  function renderSeat(seat, view, isMe) {
    const classes = ['seat'];
    if (isMe) classes.push('me');
    if (view && view.actingSeat === seat.seatIndex) classes.push('acting');
    if (seat.folded) classes.push('folded');
    const card = createEl('div', classes.join(' '));

    const header = createEl('div', 'seat-header');
    header.appendChild(createEl('span', 'seat-name', seat.nickname || `座位 ${seat.seatIndex + 1}`));

    const tagsWrap = createEl('div', 'seat-tags');
    if (seat.isButton) {
      tagsWrap.appendChild(createEl('span', 'tag button', '庄'));
    }
    const tags = logic.describeSeatTags(seat);
    for (const t of tags) {
      tagsWrap.appendChild(createEl('span', `tag ${t.kind}`, t.text));
    }
    header.appendChild(tagsWrap);
    card.appendChild(header);

    const cardsWrap = createEl('div', 'cards');
    if (Array.isArray(seat.holeCards) && seat.holeCards.length > 0) {
      for (const c of seat.holeCards) {
        cardsWrap.appendChild(renderCard(c, false));
      }
    } else if (seat.hasCards) {
      cardsWrap.appendChild(renderCard(null, true));
      cardsWrap.appendChild(renderCard(null, true));
    }
    card.appendChild(cardsWrap);

    const stats = createEl('div', 'seat-stats');
    stats.appendChild(createEl('span', 'seat-stack', `筹码 ${seat.stack}`));
    if (seat.streetBet > 0) {
      stats.appendChild(createEl('span', 'seat-bet', `本轮投入 ${seat.streetBet}`));
    }
    card.appendChild(stats);

    const lastAct = createEl('div', 'seat-last-action', seat.lastAction || '');
    card.appendChild(lastAct);

    return card;
  }

  function renderBoard(view) {
    clearChildren(el.board);
    const cards = (view && view.board) || [];
    for (const c of cards) {
      el.board.appendChild(renderCard(c, false));
    }
  }

  function updateSizingPreview() {
    const view = state.view;
    const la = view ? view.legalActions : null;
    const canActOnlineOrSample = state.mode === 'sample' || isWsOpen();
    const derived = logic.deriveTableState(view, { pending: state.pending || !canActOnlineOrSample });

    if (!derived.bet.enabled || !la) {
      if (el.previewMain) {
        el.previewMain.textContent = state.pending ? '提交中…' : '—';
      }
      if (el.previewDetail) {
        el.previewDetail.textContent =
          derived.isMyTurn && !state.pending && canActOnlineOrSample ? '当前不可下注或加注' : '';
      }
      if (el.btnConfirm) el.btnConfirm.disabled = true;
      return null;
    }

    const preview = protocol.computeBetPreview(la, state.betRaw);
    if (el.previewMain) el.previewMain.textContent = preview.buttonText;
    if (el.previewDetail) el.previewDetail.textContent = preview.detailText;
    if (el.btnConfirm) el.btnConfirm.disabled = !preview.valid || state.pending;
    return preview;
  }

  function applyBetTarget(rawValue, fromInput) {
    const view = state.view;
    const la = view ? view.legalActions : null;
    if (!la || (!la.canBet && !la.canRaise)) return;

    if (fromInput) {
      state.betRaw = String(rawValue == null ? '' : rawValue).trim();
      const parsed = Math.floor(Number(state.betRaw));
      if (state.betRaw !== '' && Number.isFinite(parsed)) {
        const clamped = logic.clampTarget(la, parsed);
        state.betTarget = clamped;
        if (el.betSlider) el.betSlider.value = String(clamped);
      }
    } else {
      const synced = logic.syncBetTarget(la, rawValue);
      state.betTarget = synced.value;
      state.betRaw = String(synced.value);
      if (el.betSlider) el.betSlider.value = String(synced.value);
      if (el.betInput) el.betInput.value = String(synced.value);
    }
    updateSizingPreview();
  }

  function renderActionBar(view, derived) {
    if (el.actionBar) {
      el.actionBar.classList.toggle('disabled', !derived.actionBarEnabled);
    }

    if (el.btnFold) {
      el.btnFold.textContent = derived.fold.text;
      el.btnFold.disabled = !derived.fold.enabled;
    }

    if (el.btnCheckCall) {
      el.btnCheckCall.textContent = derived.checkCall.text;
      el.btnCheckCall.disabled = !derived.checkCall.enabled;
      el.btnCheckCall.dataset.actionType = derived.checkCall.actionType || '';
    }

    if (el.potOdds) {
      el.potOdds.textContent = derived.potOddsText || '';
    }

    const turnKey = turnKeyOf(view);
    const turnChanged = turnKey !== state.lastTurnKey;
    state.lastTurnKey = turnKey;

    clearChildren(el.quickBets);
    if (derived.slider) {
      if (el.betSlider) {
        el.betSlider.min = String(derived.slider.min);
        el.betSlider.max = String(derived.slider.max);
        el.betSlider.step = String(derived.slider.step);
        el.betSlider.disabled = !derived.bet.enabled;
      }
      if (el.betInput) {
        el.betInput.min = String(derived.slider.min);
        el.betInput.max = String(derived.slider.max);
        el.betInput.step = String(derived.slider.step);
        el.betInput.disabled = !derived.bet.enabled;
      }

      if (turnChanged || state.betRaw === '') {
        state.betTarget = derived.slider.defaultValue;
        state.betRaw = String(derived.slider.defaultValue);
        if (el.betSlider) el.betSlider.value = state.betRaw;
        if (el.betInput) el.betInput.value = state.betRaw;
      }

      for (const item of derived.quickTargets) {
        const btn = createEl('button', 'btn small', `${item.label} (${item.target})`);
        btn.type = 'button';
        btn.disabled = !derived.bet.enabled;
        btn.addEventListener('click', () => {
          applyBetTarget(item.target, false);
        });
        el.quickBets.appendChild(btn);
      }
    } else {
      state.betTarget = 0;
      state.betRaw = '';
      if (el.betSlider) {
        el.betSlider.min = '0';
        el.betSlider.max = '0';
        el.betSlider.value = '0';
        el.betSlider.disabled = true;
      }
      if (el.betInput) {
        el.betInput.min = '0';
        el.betInput.max = '0';
        el.betInput.value = '0';
        el.betInput.disabled = true;
      }
    }

    updateSizingPreview();
  }

  function renderSidebar(view, derived) {
    if (el.inviteText) el.inviteText.textContent = currentInviteText();
    if (el.blindsText) {
      el.blindsText.textContent =
        view && view.config ? `${view.config.smallBlind} / ${view.config.bigBlind}` : '—';
    }
    if (el.handText) {
      el.handText.textContent = view && view.handId ? `第 ${view.handId} 手` : '未开始';
    }
    if (el.reconnectCode) {
      el.reconnectCode.textContent = currentReconnectCode();
    }

    if (el.btnStart) {
      const amHost =
        state.mode === 'online' &&
        (state.isHost || (derived.me && derived.me.isHost));
      const canStartPhase =
        !view || view.phase === protocol.PHASES.WAITING || view.phase === protocol.PHASES.HAND_OVER;
      const seatedCount = view ? (view.seats || []).filter(Boolean).length : 0;
      el.btnStart.hidden = !(amHost && canStartPhase);
      el.btnStart.textContent = view && view.handId ? '开始下一手' : '开始一手';
      el.btnStart.disabled = !isWsOpen() || seatedCount < 2;
    }

    // Settlement
    const settlement = logic.describeSettlement(view);
    if (!settlement) {
      if (el.settlementPanel) el.settlementPanel.hidden = true;
      clearChildren(el.settlement);
    } else {
      if (el.settlementPanel) el.settlementPanel.hidden = false;
      clearChildren(el.settlement);

      el.settlement.appendChild(createEl('div', 'settlement-title', settlement.title));
      el.settlement.appendChild(createEl('div', 'settlement-reason', settlement.reasonText));

      for (const potLine of settlement.pots) {
        el.settlement.appendChild(createEl('div', 'settlement-pot', potLine));
      }

      if (settlement.showdown.length > 0) {
        const showWrap = createEl('div', 'settlement-showdown');
        for (const s of settlement.showdown) {
          const cardsText = s.holeCards.map((c) => protocol.formatCard(c).display).join(' ');
          const line = `${s.name}：${cardsText}${s.handName ? `（${s.handName}）` : ''}`;
          showWrap.appendChild(createEl('div', 'settlement-hand', line));
        }
        el.settlement.appendChild(showWrap);
      }

      if (settlement.changes.length > 0) {
        const changesWrap = createEl('div', 'settlement-changes');
        for (const ch of settlement.changes) {
          const cls = ch.value > 0 ? 'pos' : ch.value < 0 ? 'neg' : 'zero';
          changesWrap.appendChild(createEl('div', `settlement-change ${cls}`, `${ch.name} ${ch.text}`));
        }
        el.settlement.appendChild(changesWrap);
      }
    }

    // Action log
    clearChildren(el.actionLog);
    const logs = (view && view.actionLog) || [];
    for (const entry of logs) {
      const li = createEl('li', '', entry && entry.text ? entry.text : '');
      el.actionLog.appendChild(li);
    }
    if (el.actionLog) {
      el.actionLog.scrollTop = el.actionLog.scrollHeight;
    }
  }

  function renderTable() {
    const view = state.view;
    const canActOnlineOrSample = state.mode === 'sample' || isWsOpen();
    const derived = logic.deriveTableState(view, {
      pending: state.pending || !canActOnlineOrSample
    });

    if (el.phaseLabel) el.phaseLabel.textContent = derived.phaseLabel;
    if (el.turnText) el.turnText.textContent = derived.turnText;
    if (el.pot) el.pot.textContent = derived.potText;

    renderBoard(view);

    clearChildren(el.opponents);
    if (derived.opponents.length > 0) {
      for (const opp of derived.opponents) {
        el.opponents.appendChild(renderSeat(opp, view, false));
      }
    } else if (view) {
      el.opponents.appendChild(createEl('div', 'seat empty', '等待好友加入…'));
    }

    clearChildren(el.mySeat);
    if (derived.me) {
      el.mySeat.appendChild(renderSeat(derived.me, view, true));
    }

    renderActionBar(view, derived);
    renderSidebar(view, derived);
  }

  // ------------------------------------------------------------------ actions
  function submitAction(actionType, targetStreetBet) {
    const view = state.view;
    if (!view || state.pending) return;

    if (state.mode === 'sample') {
      if (actionType === 'bet' || actionType === 'raise') {
        const preview = protocol.computeBetPreview(view.legalActions, targetStreetBet);
        showToast(`示例模式（不联网）：${preview.previewText}`);
      } else if (actionType === 'fold') {
        showToast('示例模式（不联网）：弃牌');
      } else if (actionType === 'check') {
        showToast('示例模式（不联网）：过牌');
      } else if (actionType === 'call') {
        const callAmt = view.legalActions ? view.legalActions.callAmount : 0;
        showToast(`示例模式（不联网）：跟注 ${callAmt}`);
      }
      return;
    }

    if (!isWsOpen()) {
      showToast('连接已断开，请先重新连接');
      return;
    }

    const msg = logic.buildActionMessage(view, actionType, targetStreetBet);
    state.pending = true;
    renderTable();
    const sent = sendWs(msg);
    if (!sent) {
      state.pending = false;
      renderTable();
      showToast('发送动作失败，请检查网络连接');
    }
  }

  // ------------------------------------------------------------------ WS client
  function connectWs(conn) {
    closeWs();
    state.conn = { ...conn };
    state.closingIntentionally = false;
    state.mode = 'online';
    state.pending = false;
    setConnectionStatus('连接中…', false);

    let ws;
    try {
      ws = new WebSocket(conn.wsUrl);
    } catch (err) {
      if (!state.welcome) {
        state.mode = 'lobby';
        showScreen('lobby');
        setLobbyError(`连接地址无效：${err && err.message ? err.message : err}`);
      } else {
        setConnectionStatus('连接失败', true);
        showToast('无法建立 WebSocket 连接');
      }
      return;
    }

    state.ws = ws;

    ws.addEventListener('open', () => {
      if (state.ws !== ws) return;
      const joinMsg = {
        type: protocol.CLIENT_MSG.JOIN,
        nickname: state.conn.nickname,
        roomCode: state.conn.roomCode
      };
      if (state.conn.playerToken) joinMsg.playerToken = state.conn.playerToken;
      if (state.conn.hostKey) joinMsg.hostKey = state.conn.hostKey;
      sendWs(joinMsg);

      stopPing();
      state.pingTimer = setInterval(() => {
        if (isWsOpen()) sendWs({ type: protocol.CLIENT_MSG.PING });
      }, 20000);
    });

    ws.addEventListener('message', (event) => {
      if (state.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case protocol.SERVER_MSG.WELCOME: {
          state.welcome = msg;
          state.isHost = !!msg.isHost;
          state.conn.playerToken = msg.playerToken;
          state.conn.roomCode = msg.roomCode;
          if (!state.conn.inviteText && msg.inviteText) {
            state.conn.inviteText = msg.inviteText;
          }
          setConnectionStatus(msg.reconnected ? '已重连' : '已连接', false);
          setLobbyError('');
          showScreen('table');
          if (msg.reconnected) {
            showToast('已重新连接并恢复原座位');
          }
          renderTable();
          break;
        }
        case protocol.SERVER_MSG.STATE: {
          state.pending = false;
          state.view = msg.view;
          showScreen('table');
          renderTable();
          break;
        }
        case protocol.SERVER_MSG.ERROR: {
          state.pending = false;
          const errText = msg.message || msg.code || '操作失败';
          if (!state.welcome) {
            closeWs();
            state.mode = 'lobby';
            showScreen('lobby');
            setLobbyError(errText);
          } else {
            showToast(errText);
            renderTable();
          }
          break;
        }
        case protocol.SERVER_MSG.PONG:
          break;
        default:
          break;
      }
    });

    ws.addEventListener('close', () => {
      if (state.ws !== ws) return;
      stopPing();
      state.ws = null;
      state.pending = false;

      if (state.closingIntentionally || state.mode !== 'online') return;

      if (!state.welcome) {
        state.mode = 'lobby';
        showScreen('lobby');
        setLobbyError('无法连接到房间，请确认邀请地址、端口和网络状态');
      } else {
        setConnectionStatus('连接已断开', true);
        showToast('连接已断开，可点击「重新连接」恢复原座位');
        renderTable();
      }
    });

    ws.addEventListener('error', () => {
      // Close event handles UI fallback cleanly.
    });
  }

  // ------------------------------------------------------------------ lobby & table events
  async function handleCreateSubmit(event) {
    event.preventDefault();
    setLobbyError('');

    const nickname = (el.createNick ? el.createNick.value : '').trim() || '房主';
    const smallBlind = Math.floor(Number(el.createSb ? el.createSb.value : 10));
    const bigBlind = Math.floor(Number(el.createBb ? el.createBb.value : 20));
    const startingStack = Math.floor(Number(el.createStack ? el.createStack.value : 2000));
    const port = Math.floor(Number(el.createPort ? el.createPort.value : 37890));

    if (!(smallBlind >= 1) || !(bigBlind >= smallBlind)) {
      setLobbyError('盲注设置无效：大盲不能小于小盲，且均需大于 0');
      return;
    }
    if (!(startingStack >= bigBlind)) {
      setLobbyError('初始筹码不能小于大盲');
      return;
    }
    if (!(port >= 1 && port <= 65535)) {
      setLobbyError('端口应在 1 到 65535 之间');
      return;
    }
    if (!window.holdlab || typeof window.holdlab.createRoom !== 'function') {
      setLobbyError('当前环境不支持创建本地房间，请在桌面客户端中运行');
      return;
    }

    if (el.btnCreate) el.btnCreate.disabled = true;
    try {
      const info = await window.holdlab.createRoom({
        smallBlind,
        bigBlind,
        startingStack,
        port
      });
      state.isHost = true;
      state.roomInfo = info;
      state.welcome = null;
      state.view = null;
      state.lastTurnKey = null;
      showScreen('table');
      connectWs({
        wsUrl: info.localUrl || `ws://127.0.0.1:${info.port}`,
        roomCode: info.roomCode,
        nickname,
        hostKey: info.hostKey,
        playerToken: null,
        inviteText: info.inviteText
      });
    } catch (err) {
      setLobbyError(`创建牌桌失败：${err && err.message ? err.message : err}`);
    } finally {
      if (el.btnCreate) el.btnCreate.disabled = false;
    }
  }

  function handleJoinSubmit(event) {
    event.preventDefault();
    setLobbyError('');

    const nickname = (el.joinNick ? el.joinNick.value : '').trim() || '好友';
    const raw = el.joinInvite ? el.joinInvite.value : '';
    const parsed = logic.parseJoinInput(raw);
    if (!parsed.ok) {
      setLobbyError(parsed.error);
      return;
    }

    state.isHost = false;
    state.roomInfo = null;
    state.welcome = null;
    state.view = null;
    state.lastTurnKey = null;
    connectWs({
      wsUrl: parsed.wsUrl,
      roomCode: parsed.roomCode,
      nickname,
      hostKey: null,
      playerToken: parsed.playerToken,
      inviteText: parsed.inviteText
    });
  }

  function enterSampleMode() {
    closeWs();
    setLobbyError('');
    state.mode = 'sample';
    state.isHost = false;
    state.roomInfo = null;
    state.conn = null;
    state.welcome = null;
    state.pending = false;
    state.lastTurnKey = null;
    state.view = samples && samples.SAMPLE_RAISE_80_VIEW
      ? JSON.parse(JSON.stringify(samples.SAMPLE_RAISE_80_VIEW))
      : null;

    setConnectionStatus('离线示例模式（不联网）', false);
    showScreen('table');
    renderTable();
  }

  async function leaveToLobby() {
    const wasHost = state.isHost;
    closeWs();
    state.mode = 'lobby';
    state.isHost = false;
    state.roomInfo = null;
    state.conn = null;
    state.welcome = null;
    state.view = null;
    state.pending = false;
    state.lastTurnKey = null;
    setLobbyError('');
    showScreen('lobby');

    if (wasHost && window.holdlab && typeof window.holdlab.stopRoom === 'function') {
      try {
        await window.holdlab.stopRoom();
      } catch (err) {
        showToast(`停止本地房间失败：${err && err.message ? err.message : err}`);
      }
    }
  }

  // ------------------------------------------------------------------ bind DOM
  if (el.formCreate) el.formCreate.addEventListener('submit', handleCreateSubmit);
  if (el.formJoin) el.formJoin.addEventListener('submit', handleJoinSubmit);
  if (el.btnSample) el.btnSample.addEventListener('click', enterSampleMode);
  if (el.btnLeave) el.btnLeave.addEventListener('click', leaveToLobby);

  if (el.btnReconnect) {
    el.btnReconnect.addEventListener('click', () => {
      if (state.mode !== 'online' || !state.conn) return;
      connectWs(state.conn);
    });
  }

  if (el.btnStart) {
    el.btnStart.addEventListener('click', () => {
      if (state.mode !== 'online' || !isWsOpen()) return;
      sendWs({ type: protocol.CLIENT_MSG.START_HAND });
    });
  }

  if (el.btnFold) {
    el.btnFold.addEventListener('click', () => {
      submitAction(protocol.ACTION_TYPES.FOLD);
    });
  }

  if (el.btnCheckCall) {
    el.btnCheckCall.addEventListener('click', () => {
      const actionType = el.btnCheckCall.dataset.actionType;
      if (actionType) submitAction(actionType);
    });
  }

  if (el.betSlider) {
    el.betSlider.addEventListener('input', () => {
      applyBetTarget(el.betSlider.value, false);
    });
  }

  if (el.betInput) {
    el.betInput.addEventListener('input', () => {
      applyBetTarget(el.betInput.value, true);
    });
    el.betInput.addEventListener('change', () => {
      applyBetTarget(el.betInput.value, false);
    });
  }

  if (el.btnConfirm) {
    el.btnConfirm.addEventListener('click', () => {
      const view = state.view;
      if (!view || !view.legalActions) return;
      const preview = protocol.computeBetPreview(view.legalActions, state.betRaw);
      if (!preview.valid) {
        showToast(preview.previewText);
        return;
      }
      submitAction(preview.actionType, preview.targetStreetBet);
    });
  }

  if (el.btnCopyInvite) {
    el.btnCopyInvite.addEventListener('click', () => {
      copyToClipboard(currentInviteText(), '邀请地址');
    });
  }

  if (el.btnCopyToken) {
    el.btnCopyToken.addEventListener('click', () => {
      copyToClipboard(currentReconnectCode(), '重连口令');
    });
  }

  showScreen('lobby');
})();
