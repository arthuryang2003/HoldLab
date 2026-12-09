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

  if (!protocol || !logic) {
    window.__holdlabErrors.push('缺少 HoldLabProtocol 或 HoldLabClientLogic 模块');
    return;
  }

  // ------------------------------------------------------------------ protocol defaults & normalizers
  const FALLBACK_AVATARS = [
    { id: 'bear', name: '布偶熊', emoji: '🐻' },
    { id: 'shark', name: '波波鲨', emoji: '🦈' },
    { id: 'lion', name: '毛球狮', emoji: '🦁' },
    { id: 'shiba', name: '招财柴', emoji: '🐕' },
    { id: 'fox', name: '九尾狐', emoji: '🦊' },
    { id: 'rabbit', name: '团子兔', emoji: '🐰' }
  ];

  const FALLBACK_DEALERS = [
    { id: 'miku', name: '苍音·双马尾歌姬风', short: '苍音', desc: '双马尾歌姬风' },
    { id: 'sakura', name: '樱咲·和服少女风', short: '樱咲', desc: '和服少女风' },
    { id: 'yuki', name: '白雪·猫耳女仆风', short: '白雪', desc: '猫耳女仆风' }
  ];

  const FALLBACK_DIFFICULTIES = {
    beginner: '入门',
    standard: '标准',
    advanced: '进阶'
  };

  const FALLBACK_PLAYER_TAGS = [
    { id: 'tag', label: '紧凶 TAG' },
    { id: 'lag', label: '松凶 LAG' },
    { id: 'station', label: '跟注站' },
    { id: 'rock', label: '岩石紧弱' },
    { id: 'maniac', label: '疯狂浪打' },
    { id: 'fish', label: '娱乐玩家' }
  ];

  function normalizeList(source, fallback, kind) {
    if (!source) return fallback;
    const fbMap = new Map(fallback.map((item) => [item.id, item]));
    const items = [];
    if (Array.isArray(source)) {
      for (const entry of source) {
        if (typeof entry === 'string') {
          const fb = fbMap.get(entry);
          items.push(fb || { id: entry, name: entry, label: entry, emoji: '🐾' });
        } else if (entry && entry.id) {
          const fb = fbMap.get(entry.id) || {};
          items.push({ ...fb, ...entry });
        }
      }
    } else if (typeof source === 'object') {
      for (const [key, val] of Object.entries(source)) {
        const id = (val && typeof val === 'object' && val.id) ? val.id : key;
        const fb = fbMap.get(id) || {};
        if (typeof val === 'string') {
          items.push({
            ...fb,
            id,
            name: val,
            label: val
          });
        } else if (val && typeof val === 'object') {
          items.push({ ...fb, id, ...val });
        }
      }
    }
    if (!items.length) return fallback;
    if (kind === 'dealer') {
      return items.map((d) => {
        const full = d.name || d.label || d.id;
        const parts = String(full).split('·');
        return {
          id: d.id,
          name: full,
          short: d.short || parts[0] || full,
          desc: d.desc || parts[1] || ''
        };
      });
    }
    if (kind === 'tag') {
      return items.map((t) => ({
        id: t.id,
        label: t.label || t.name || t.id
      }));
    }
    return items.map((a) => ({
      id: a.id,
      name: a.name || a.label || a.id,
      emoji: a.emoji || '🐾'
    }));
  }

  function normalizeDifficulties(source) {
    const map = { ...FALLBACK_DIFFICULTIES };
    if (!source) return map;
    if (Array.isArray(source)) {
      for (const item of source) {
        if (item && item.id) map[item.id] = item.label || item.name || item.id;
      }
    } else if (typeof source === 'object') {
      for (const [k, v] of Object.entries(source)) {
        if (typeof v === 'string') map[k] = v;
        else if (v && typeof v === 'object') map[v.id || k] = v.label || v.name || k;
      }
    }
    return map;
  }

  const AVATAR_LIST = normalizeList(protocol.AVATARS, FALLBACK_AVATARS, 'avatar');
  const AVATAR_MAP = new Map(AVATAR_LIST.map((a) => [a.id, a]));
  const DEALER_LIST = normalizeList(protocol.DEALER_AVATARS, FALLBACK_DEALERS, 'dealer');
  const DEALER_MAP = new Map(DEALER_LIST.map((d) => [d.id, d]));
  const DIFFICULTY_MAP = normalizeDifficulties(protocol.AI_DIFFICULTIES);
  const PLAYER_TAG_LIST = normalizeList(protocol.PLAYER_TAGS, FALLBACK_PLAYER_TAGS, 'tag');
  const PLAYER_TAG_MAP = new Map(PLAYER_TAG_LIST.map((t) => [t.id, t]));
  const MSG_SET_DEALER = (protocol.CLIENT_MSG && protocol.CLIENT_MSG.SET_DEALER) || 'set_dealer';

  // ------------------------------------------------------------------ localStorage player tags
  const TAG_STORAGE_KEY = 'holdlab_player_tags_v1';

  function loadPlayerTags() {
    try {
      const raw = window.localStorage.getItem(TAG_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function savePlayerTags(store) {
    try {
      window.localStorage.setItem(TAG_STORAGE_KEY, JSON.stringify(store));
    } catch (_) {
      /* ignore quota / storage errors */
    }
  }

  function playerTagKey(seat) {
    if (!seat) return '';
    return String(seat.nickname || `seat-${seat.seatIndex}`).trim();
  }

  // ------------------------------------------------------------------ DOM refs
  const $ = (id) => document.getElementById(id);

  const el = {
    lobby: $('lobby'),
    lobbyError: $('lobby-error'),

    // AI quick start form
    formAi: $('form-ai'),
    aiNick: $('ai-nick'),
    aiAvatarPicker: $('ai-avatar-picker'),
    aiAvatar: $('ai-avatar'),
    aiCount: $('ai-count'),
    aiCountBadge: $('ai-count-badge'),
    aiDifficulty: $('ai-difficulty'),
    aiDealerPicker: $('ai-dealer-picker'),
    aiDealer: $('ai-dealer'),
    aiSb: $('ai-sb'),
    aiBb: $('ai-bb'),
    aiStack: $('ai-stack'),
    btnAiStart: $('btn-ai-start'),

    // Friend create form
    formCreate: $('form-create'),
    createNick: $('create-nick'),
    createAvatar: $('create-avatar'),
    createAiCount: $('create-ai-count'),
    createAiDifficulty: $('create-ai-difficulty'),
    createDealer: $('create-dealer'),
    createSb: $('create-sb'),
    createBb: $('create-bb'),
    createStack: $('create-stack'),
    createPort: $('create-port'),
    btnCreate: $('btn-create'),

    // Join form
    formJoin: $('form-join'),
    joinNick: $('join-nick'),
    joinAvatar: $('join-avatar'),
    joinInvite: $('join-invite'),
    btnJoin: $('btn-join'),

    // Table screen
    tableScreen: $('table-screen'),
    connBar: $('conn-bar'),
    connText: $('conn-text'),
    btnReconnect: $('btn-reconnect'),
    hudHandBadge: $('hud-hand-badge'),
    hudBlindsBadge: $('hud-blinds-badge'),
    dealerSelect: $('dealer-select'),
    btnToggleSidebar: $('btn-toggle-sidebar'),
    btnLeave: $('btn-leave'),

    stageWrap: $('stage-wrap'),
    scene3dMount: $('scene3d-mount'),
    opponents: $('opponents'),
    phaseLabel: $('phase-label'),
    turnText: $('turn-text'),
    board: $('board'),
    pot: $('pot'),
    mySeat: $('my-seat'),

    // Settlement overlay & floating CTA
    settlementOverlay: $('settlement-overlay'),
    settlementOvTitle: $('settlement-ov-title'),
    settlementOvReason: $('settlement-ov-reason'),
    settlementOvBody: $('settlement-ov-body'),
    btnCloseSettlement: $('btn-close-settlement'),
    btnStart: $('btn-start'),
    btnInspectBoard: $('btn-inspect-board'),
    waitingCta: $('waiting-cta'),
    btnStartFloat: $('btn-start-float'),

    // Action bar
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

    // Sidebar
    sidebar: $('sidebar'),
    roomPanel: $('room-panel'),
    inviteText: $('invite-text'),
    btnCopyInvite: $('btn-copy-invite'),
    blindsText: $('blinds-text'),
    handText: $('hand-text'),
    btnStartSidebar: $('btn-start-sidebar'),
    reconnectCode: $('reconnect-code'),
    btnCopyToken: $('btn-copy-token'),
    settlementPanel: $('settlement-panel'),
    settlement: $('settlement'),
    actionLog: $('action-log'),

    // Player tag modal
    tagModal: $('tag-modal'),
    tagModalAvatar: $('tag-modal-avatar'),
    tagModalTitle: $('tag-modal-title'),
    tagModalSub: $('tag-modal-sub'),
    tagModalStats: $('tag-modal-stats'),
    tagPicker: $('tag-picker'),
    tagNoteInput: $('tag-note-input'),
    tagModalClose: $('tag-modal-close'),
    btnTagClear: $('btn-tag-clear'),
    btnTagCancel: $('btn-tag-cancel'),
    btnTagSave: $('btn-tag-save'),

    toast: $('toast')
  };

  // ------------------------------------------------------------------ state
  const state = {
    mode: 'lobby', // 'lobby' | 'online'
    ws: null,
    pingTimer: null,
    isHost: false,
    roomInfo: null,
    conn: null, // { wsUrl, roomCode, nickname, avatar, hostKey, playerToken, inviteText }
    welcome: null,
    view: null,
    pending: false,
    betRaw: '',
    betTarget: 0,
    lastTurnKey: null,
    toastTimer: null,
    closingIntentionally: false,

    dealerAvatar: DEALER_LIST[0].id,
    scene3dReady: false,
    scene3dRetryTimer: null,
    scene3dRetries: 0,

    dismissedSettlementHandId: null,
    playerTags: loadPlayerTags(),
    tagModalSeatIndex: null,
    tagModalSelectedTag: null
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

  function avatarInfo(id, seatIndex) {
    if (id && AVATAR_MAP.has(id)) return AVATAR_MAP.get(id);
    const idx = Math.abs(Number(seatIndex) || 0) % AVATAR_LIST.length;
    return AVATAR_LIST[idx] || FALLBACK_AVATARS[0];
  }

  function difficultyLabel(diff) {
    if (!diff) return '';
    return DIFFICULTY_MAP[diff] || String(diff);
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
    if (isTable) {
      requestAnimationFrame(() => {
        ensure3DInitialized();
        resize3D();
      });
    }
  }

  function setConnectionStatus(text, showReconnect, statusClass) {
    if (el.connText) el.connText.textContent = text || '';
    if (el.btnReconnect) el.btnReconnect.hidden = !showReconnect;
    if (el.connBar) {
      el.connBar.classList.remove('online', 'disconnected');
      if (statusClass) el.connBar.classList.add(statusClass);
    }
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

  // ------------------------------------------------------------------ 3D Scene bridge
  function clear3DRetry() {
    if (state.scene3dRetryTimer) {
      clearTimeout(state.scene3dRetryTimer);
      state.scene3dRetryTimer = null;
    }
  }

  function ensure3DInitialized() {
    if (state.mode !== 'online' || !el.scene3dMount) return false;
    const api = window.HoldLab3D;
    if (!api || typeof api.init !== 'function') {
      if (state.scene3dRetries < 25) {
        state.scene3dRetries += 1;
        clear3DRetry();
        state.scene3dRetryTimer = setTimeout(() => {
          ensure3DInitialized();
        }, 120);
      }
      return false;
    }
    clear3DRetry();
    if (!state.scene3dReady) {
      try {
        api.init(el.scene3dMount);
        state.scene3dReady = true;
        if (typeof api.setDealer === 'function' && state.dealerAvatar) {
          api.setDealer(state.dealerAvatar);
        }
        if (typeof api.syncView === 'function' && state.view) {
          api.syncView(state.view);
        }
        if (typeof api.resize === 'function') {
          api.resize();
        }
      } catch (err) {
        window.__holdlabErrors.push(`HoldLab3D.init: ${err && err.message ? err.message : err}`);
        return false;
      }
    }
    return true;
  }

  function sync3DView(view) {
    if (!view) return;
    if (!ensure3DInitialized()) return;
    const api = window.HoldLab3D;
    if (api && typeof api.syncView === 'function') {
      try {
        api.syncView(view);
      } catch (err) {
        window.__holdlabErrors.push(`HoldLab3D.syncView: ${err && err.message ? err.message : err}`);
      }
    }
  }

  function set3DDealer(dealerId) {
    if (!dealerId) return;
    state.dealerAvatar = dealerId;
    if (el.dealerSelect && el.dealerSelect.value !== dealerId) {
      el.dealerSelect.value = dealerId;
    }
    const api = window.HoldLab3D;
    if (state.scene3dReady && api && typeof api.setDealer === 'function') {
      try {
        api.setDealer(dealerId);
      } catch (err) {
        window.__holdlabErrors.push(`HoldLab3D.setDealer: ${err && err.message ? err.message : err}`);
      }
    }
  }

  function resize3D() {
    const api = window.HoldLab3D;
    if (state.scene3dReady && api && typeof api.resize === 'function') {
      try {
        api.resize();
      } catch (_) {
        /* ignore */
      }
    }
  }

  function dispose3D() {
    clear3DRetry();
    state.scene3dRetries = 0;
    const api = window.HoldLab3D;
    if (state.scene3dReady && api && typeof api.dispose === 'function') {
      try {
        api.dispose();
      } catch (_) {
        /* ignore */
      }
    }
    state.scene3dReady = false;
  }

  // ------------------------------------------------------------------ lobby pickers init
  function populateSelectOptions(selectEl, items, labelFn, defaultId) {
    if (!selectEl) return;
    clearChildren(selectEl);
    for (const item of items) {
      const opt = createEl('option', '', labelFn(item));
      opt.value = item.id;
      if (item.id === defaultId) opt.selected = true;
      selectEl.appendChild(opt);
    }
  }

  function initLobbyControls() {
    // AI hero avatar picker
    if (el.aiAvatarPicker) {
      clearChildren(el.aiAvatarPicker);
      const current = (el.aiAvatar && el.aiAvatar.value) || 'shiba';
      for (const av of AVATAR_LIST) {
        const btn = createEl('button', `avatar-option${av.id === current ? ' selected' : ''}`);
        btn.type = 'button';
        btn.dataset.avatarId = av.id;
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', av.id === current ? 'true' : 'false');
        btn.appendChild(createEl('span', 'av-emoji', av.emoji));
        btn.appendChild(createEl('span', 'av-name', av.name));
        btn.addEventListener('click', () => {
          if (el.aiAvatar) el.aiAvatar.value = av.id;
          for (const child of el.aiAvatarPicker.children) {
            const sel = child.dataset.avatarId === av.id;
            child.classList.toggle('selected', sel);
            child.setAttribute('aria-checked', sel ? 'true' : 'false');
          }
        });
        el.aiAvatarPicker.appendChild(btn);
      }
    }

    // AI hero dealer picker
    if (el.aiDealerPicker) {
      clearChildren(el.aiDealerPicker);
      const current = (el.aiDealer && el.aiDealer.value) || DEALER_LIST[0].id;
      for (const dl of DEALER_LIST) {
        const btn = createEl('button', `dealer-option${dl.id === current ? ' selected' : ''}`);
        btn.type = 'button';
        btn.dataset.dealerId = dl.id;
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', dl.id === current ? 'true' : 'false');
        btn.appendChild(createEl('span', 'dl-title', dl.short));
        btn.appendChild(createEl('span', 'dl-sub', dl.desc || dl.name));
        btn.addEventListener('click', () => {
          if (el.aiDealer) el.aiDealer.value = dl.id;
          for (const child of el.aiDealerPicker.children) {
            const sel = child.dataset.dealerId === dl.id;
            child.classList.toggle('selected', sel);
            child.setAttribute('aria-checked', sel ? 'true' : 'false');
          }
        });
        el.aiDealerPicker.appendChild(btn);
      }
    }

    // Selects for create / join / toolbar dealer switcher
    populateSelectOptions(el.createAvatar, AVATAR_LIST, (a) => `${a.emoji} ${a.name}`, 'bear');
    populateSelectOptions(el.joinAvatar, AVATAR_LIST, (a) => `${a.emoji} ${a.name}`, 'rabbit');
    populateSelectOptions(el.createDealer, DEALER_LIST, (d) => d.name, DEALER_LIST[0].id);
    populateSelectOptions(el.dealerSelect, DEALER_LIST, (d) => d.name, DEALER_LIST[0].id);

    // AI count slider label
    const updateAiCountBadge = () => {
      if (!el.aiCount || !el.aiCountBadge) return;
      const n = Math.max(1, Math.min(7, Math.floor(Number(el.aiCount.value) || 3)));
      el.aiCountBadge.textContent = `${n} 名 AI · ${n + 1}人桌`;
    };
    if (el.aiCount) {
      el.aiCount.addEventListener('input', updateAiCountBadge);
      updateAiCountBadge();
    }
  }

  // ------------------------------------------------------------------ WebSocket helpers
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
    if (state.roomInfo && state.roomInfo.inviteText) return state.roomInfo.inviteText;
    if (state.welcome && state.welcome.inviteText) return state.welcome.inviteText;
    if (state.conn && state.conn.inviteText) return state.conn.inviteText;
    const v = state.view;
    if (v && v.inviteText) return v.inviteText;
    if (v && v.inviteAddress && v.roomCode) return `${v.inviteAddress}/${v.roomCode}`;
    return '—';
  }

  function currentReconnectCode() {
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

  function actionBubbleKind(text) {
    const s = String(text || '');
    if (s.includes('全下')) return 'allin';
    if (s.includes('加注') || s.includes('下注')) return 'raise';
    if (s.includes('弃牌')) return 'fold';
    if (s.includes('跟注') || s.includes('过牌')) return 'call';
    return '';
  }

  function formatActionBubbleText(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    if (s.includes('全下')) return `${s}!!`;
    if (s.includes('加注') || s.includes('下注')) return `${s}!`;
    return s;
  }

  function renderSeatCard(seat, view, isMe) {
    const classes = ['seat-card'];
    if (isMe) classes.push('me');
    else classes.push('clickable');
    if (view && view.actingSeat === seat.seatIndex) classes.push('acting');
    if (seat.folded) classes.push('folded');
    if (seat.allIn) classes.push('allin');

    const card = createEl('div', classes.join(' '));
    if (!isMe) {
      card.title = '点击查看本桌统计或打标签';
      card.addEventListener('click', () => openTagModal(seat.seatIndex));
    }

    // Action speech bubble
    if (seat.lastAction) {
      const bKind = actionBubbleKind(seat.lastAction);
      const bubble = createEl('div', `action-bubble${bKind ? ` ${bKind}` : ''}`, formatActionBubbleText(seat.lastAction));
      card.appendChild(bubble);
    }

    const av = avatarInfo(seat.avatar, seat.seatIndex);
    const infoCol = createEl('div', 'seat-identity');

    // Top row: avatar + name + stack
    const topRow = createEl('div', 'seat-top-row');
    const avCircle = createEl('div', 'avatar-circle', av.emoji);
    avCircle.setAttribute('aria-label', av.name);
    topRow.appendChild(avCircle);

    const nameLine = createEl('div', 'seat-name-line');
    nameLine.appendChild(createEl('span', 'seat-name', seat.nickname || `座位 ${seat.seatIndex + 1}`));
    if (seat.isButton) {
      nameLine.appendChild(createEl('span', 'tag button', '庄'));
    }
    if (seat.isAI) {
      const diffTxt = difficultyLabel(seat.aiDifficulty);
      nameLine.appendChild(createEl('span', 'tag ai', diffTxt ? `${diffTxt}AI` : 'AI'));
    }
    infoCol.appendChild(nameLine);

    const stackLine = createEl('div', 'seat-stack-line');
    stackLine.appendChild(createEl('span', 'seat-stack', `🪙 ${seat.stack}`));
    if (seat.streetBet > 0) {
      stackLine.appendChild(createEl('span', 'seat-bet-pill', `下注 ${seat.streetBet}`));
    }
    infoCol.appendChild(stackLine);

    topRow.appendChild(infoCol);

    // Status & player tag row
    const metaRow = createEl('div', 'seat-meta-row');
    const statusTags = logic.describeSeatTags(seat);
    for (const t of statusTags) {
      if (!isMe && t.kind === 'online' && seat.isAI) continue;
      metaRow.appendChild(createEl('span', `tag ${t.kind}`, t.text));
    }

    if (!isMe) {
      const key = playerTagKey(seat);
      const saved = state.playerTags[key];
      const tagDef = saved && saved.tagId ? PLAYER_TAG_MAP.get(saved.tagId) : null;
      const tagBtn = createEl(
        'button',
        tagDef ? `player-tag-btn has-tag ptag-${tagDef.id}` : 'player-tag-btn',
        tagDef ? tagDef.label : '+ 标签'
      );
      tagBtn.type = 'button';
      if (saved && saved.note) {
        tagBtn.title = `备注：${saved.note}`;
      }
      tagBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openTagModal(seat.seatIndex);
      });
      metaRow.appendChild(tagBtn);

      const formattedStats = logic.formatPlayerStats(seat.stats);
      if (formattedStats.compactText) {
        metaRow.appendChild(createEl('span', 'seat-stat-mini', formattedStats.compactText));
      }
    }

    // Cards wrap
    const cardsWrap = createEl('div', 'cards');
    if (Array.isArray(seat.holeCards) && seat.holeCards.length > 0) {
      for (const c of seat.holeCards) {
        cardsWrap.appendChild(renderCard(c, false));
      }
    } else if (seat.hasCards) {
      cardsWrap.appendChild(renderCard(null, true));
      cardsWrap.appendChild(renderCard(null, true));
    }

    if (isMe) {
      const leftBlock = createEl('div', 'seat-identity');
      leftBlock.appendChild(topRow);
      if (metaRow.childNodes.length) leftBlock.appendChild(metaRow);
      card.appendChild(leftBlock);
      if (cardsWrap.childNodes.length) card.appendChild(cardsWrap);
    } else {
      card.appendChild(topRow);
      const bottomRow = createEl('div', 'seat-cards-row');
      bottomRow.appendChild(metaRow);
      if (cardsWrap.childNodes.length) bottomRow.appendChild(cardsWrap);
      card.appendChild(bottomRow);
    }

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
    const canActOnline = isWsOpen();
    const derived = logic.deriveTableState(view, { pending: state.pending || !canActOnline });

    if (!derived.bet.enabled || !la) {
      if (el.previewMain) {
        el.previewMain.textContent = state.pending ? '提交中…' : '—';
      }
      if (el.previewDetail) {
        el.previewDetail.textContent =
          derived.isMyTurn && !state.pending && canActOnline ? '当前不可下注或加注' : '';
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

  function renderSettlementContent(container, settlement) {
    clearChildren(container);
    if (!settlement) return;

    for (const potLine of settlement.pots) {
      container.appendChild(createEl('div', 'settlement-pot', potLine));
    }

    if (settlement.showdown.length > 0) {
      const showWrap = createEl('div', 'settlement-showdown');
      for (const s of settlement.showdown) {
        const cardsText = s.holeCards.map((c) => protocol.formatCard(c).display).join(' ');
        const line = `${s.name}：${cardsText}${s.handName ? `（${s.handName}）` : ''}`;
        showWrap.appendChild(createEl('div', 'settlement-hand', line));
      }
      container.appendChild(showWrap);
    }

    if (settlement.changes.length > 0) {
      const changesWrap = createEl('div', 'settlement-changes');
      for (const ch of settlement.changes) {
        const cls = ch.value > 0 ? 'pos' : ch.value < 0 ? 'neg' : 'zero';
        changesWrap.appendChild(createEl('div', `settlement-change ${cls}`, `${ch.name} ${ch.text}`));
      }
      container.appendChild(changesWrap);
    }
  }

  function renderSettlementAndSidebar(view, derived) {
    const blindsStr = view && view.config ? `${view.config.smallBlind} / ${view.config.bigBlind}` : '—';
    const handStr = view && view.handId ? `第 ${view.handId} 手` : '未开始';

    if (el.hudBlindsBadge) el.hudBlindsBadge.textContent = `盲注 ${blindsStr}`;
    if (el.hudHandBadge) el.hudHandBadge.textContent = handStr;
    if (el.inviteText) el.inviteText.textContent = currentInviteText();
    if (el.blindsText) el.blindsText.textContent = blindsStr;
    if (el.handText) el.handText.textContent = handStr;
    if (el.reconnectCode) el.reconnectCode.textContent = currentReconnectCode();

    const amHost = state.mode === 'online' && (state.isHost || (derived.me && derived.me.isHost));
    const canStartPhase =
      !view || view.phase === protocol.PHASES.WAITING || view.phase === protocol.PHASES.HAND_OVER;
    const seatedCount = view ? (view.seats || []).filter(Boolean).length : 0;
    const startReady = amHost && canStartPhase && isWsOpen() && seatedCount >= 2;
    const nextHandLabel = view && view.handId ? '再来一手' : '开始一手';

    // Sidebar start button
    if (el.btnStartSidebar) {
      el.btnStartSidebar.hidden = !(amHost && canStartPhase);
      el.btnStartSidebar.textContent = nextHandLabel;
      el.btnStartSidebar.disabled = !startReady;
    }

    // Settlement overlay & sidebar settlement panel
    const settlement = logic.describeSettlement(view);
    const isHandOver = !!(view && view.phase === protocol.PHASES.HAND_OVER && settlement);
    const dismissed = isHandOver && state.dismissedSettlementHandId === view.handId;

    if (!settlement) {
      if (el.settlementPanel) el.settlementPanel.hidden = true;
      clearChildren(el.settlement);
      if (el.settlementOverlay) el.settlementOverlay.hidden = true;
    } else {
      if (el.settlementPanel) el.settlementPanel.hidden = false;
      clearChildren(el.settlement);
      el.settlement.appendChild(createEl('div', 'settlement-pot', `${settlement.title}（${settlement.reasonText}）`));
      renderSettlementContent(el.settlement, settlement);

      if (el.settlementOverlay) {
        el.settlementOverlay.hidden = !isHandOver || dismissed;
        if (!el.settlementOverlay.hidden) {
          if (el.settlementOvTitle) el.settlementOvTitle.textContent = settlement.title;
          if (el.settlementOvReason) el.settlementOvReason.textContent = settlement.reasonText;
          renderSettlementContent(el.settlementOvBody, settlement);
        }
      }
    }

    // Primary #btn-start inside settlement overlay
    if (el.btnStart) {
      el.btnStart.hidden = !amHost;
      el.btnStart.textContent = nextHandLabel;
      el.btnStart.disabled = !startReady;
    }

    // Floating start button when waiting or when settlement overlay was dismissed
    const showFloatingStart = amHost && canStartPhase && (!isHandOver || dismissed);
    if (el.waitingCta) {
      el.waitingCta.hidden = !showFloatingStart;
    }
    if (el.btnStartFloat) {
      el.btnStartFloat.textContent = nextHandLabel;
      el.btnStartFloat.disabled = !startReady;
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
    if (view && view.dealerAvatar && view.dealerAvatar !== state.dealerAvatar) {
      set3DDealer(view.dealerAvatar);
    }

    const derived = logic.deriveTableState(view, {
      pending: state.pending || !isWsOpen()
    });

    if (el.phaseLabel) el.phaseLabel.textContent = derived.phaseLabel;
    if (el.turnText) el.turnText.textContent = derived.turnText;
    if (el.pot) el.pot.textContent = derived.potText;

    renderBoard(view);

    // Opponents arranged around 3D stage arc
    clearChildren(el.opponents);
    if (derived.opponents.length > 0) {
      const positions = logic.getOpponentArcPositions(derived.opponents.length);
      derived.opponents.forEach((opp, idx) => {
        const slot = createEl('div', 'opponent-slot');
        const pos = positions[idx] || { left: 50, top: 15 };
        slot.style.left = `${pos.left}%`;
        slot.style.top = `${pos.top}%`;
        slot.appendChild(renderSeatCard(opp, view, false));
        el.opponents.appendChild(slot);
      });
    } else if (view) {
      const slot = createEl('div', 'opponent-slot');
      slot.style.left = '50%';
      slot.style.top = '18%';
      slot.appendChild(createEl('div', 'seat-card empty-wait', '等待好友入座…'));
      el.opponents.appendChild(slot);
    }

    clearChildren(el.mySeat);
    if (derived.me) {
      el.mySeat.appendChild(renderSeatCard(derived.me, view, true));
    }

    renderActionBar(view, derived);
    renderSettlementAndSidebar(view, derived);
    sync3DView(view);
  }

  // ------------------------------------------------------------------ Player Tag Modal
  function openTagModal(seatIndex) {
    const view = state.view;
    if (!view || !Array.isArray(view.seats)) return;
    const seat = view.seats[seatIndex];
    if (!seat) return;

    state.tagModalSeatIndex = seatIndex;
    const key = playerTagKey(seat);
    const saved = state.playerTags[key] || {};
    state.tagModalSelectedTag = saved.tagId || null;

    const av = avatarInfo(seat.avatar, seat.seatIndex);
    if (el.tagModalAvatar) el.tagModalAvatar.textContent = av.emoji;
    if (el.tagModalTitle) el.tagModalTitle.textContent = seat.nickname || `座位 ${seat.seatIndex + 1}`;
    if (el.tagModalSub) {
      const roleText = seat.isAI
        ? `AI 牌友 · ${difficultyLabel(seat.aiDifficulty) || '标准'}难度 · ${av.name}`
        : `人类玩家 · ${av.name}`;
      el.tagModalSub.textContent = roleText;
    }

    // Stats grid
    if (el.tagModalStats) {
      clearChildren(el.tagModalStats);
      const formatted = logic.formatPlayerStats(seat.stats);
      for (const item of formatted.summaryItems) {
        const box = createEl('div', 'stat-box');
        box.appendChild(createEl('span', 'stat-box-label', item.label));
        box.appendChild(createEl('span', 'stat-box-val', item.value));
        el.tagModalStats.appendChild(box);
      }
    }

    // Tag picker buttons
    if (el.tagPicker) {
      clearChildren(el.tagPicker);
      for (const tagDef of PLAYER_TAG_LIST) {
        const btn = createEl(
          'button',
          `tag-choice${state.tagModalSelectedTag === tagDef.id ? ' selected' : ''}`,
          tagDef.label
        );
        btn.type = 'button';
        btn.dataset.tag = tagDef.id;
        btn.addEventListener('click', () => {
          state.tagModalSelectedTag = state.tagModalSelectedTag === tagDef.id ? null : tagDef.id;
          for (const child of el.tagPicker.children) {
            child.classList.toggle('selected', child.dataset.tag === state.tagModalSelectedTag);
          }
        });
        el.tagPicker.appendChild(btn);
      }
    }

    if (el.tagNoteInput) {
      el.tagNoteInput.value = saved.note || '';
    }

    if (el.tagModal) {
      el.tagModal.hidden = false;
    }
  }

  function closeTagModal() {
    state.tagModalSeatIndex = null;
    if (el.tagModal) el.tagModal.hidden = true;
  }

  function saveTagModal(clearAll) {
    const view = state.view;
    if (state.tagModalSeatIndex === null || !view || !Array.isArray(view.seats)) {
      closeTagModal();
      return;
    }
    const seat = view.seats[state.tagModalSeatIndex];
    if (!seat) {
      closeTagModal();
      return;
    }
    const key = playerTagKey(seat);
    if (clearAll) {
      delete state.playerTags[key];
      savePlayerTags(state.playerTags);
      showToast(`已清除 ${seat.nickname} 的标签`);
    } else {
      const note = el.tagNoteInput ? el.tagNoteInput.value.trim() : '';
      const tagId = state.tagModalSelectedTag || null;
      if (!tagId && !note) {
        delete state.playerTags[key];
      } else {
        state.playerTags[key] = { tagId, note, updatedAt: Date.now() };
      }
      savePlayerTags(state.playerTags);
      showToast(`已保存 ${seat.nickname} 的打牌标签`);
    }
    closeTagModal();
    renderTable();
  }

  // ------------------------------------------------------------------ actions
  function submitAction(actionType, targetStreetBet) {
    const view = state.view;
    if (!view || state.pending) return;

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

  function requestStartHand() {
    if (state.mode !== 'online' || !isWsOpen()) return;
    state.dismissedSettlementHandId = null;
    sendWs({ type: protocol.CLIENT_MSG.START_HAND });
  }

  // ------------------------------------------------------------------ WS client
  function connectWs(conn) {
    closeWs();
    state.conn = { ...conn };
    state.closingIntentionally = false;
    state.mode = 'online';
    state.pending = false;
    state.dismissedSettlementHandId = null;
    setConnectionStatus('连接中…', false, '');

    let ws;
    try {
      ws = new WebSocket(conn.wsUrl);
    } catch (err) {
      if (!state.welcome) {
        state.mode = 'lobby';
        showScreen('lobby');
        setLobbyError(`连接地址无效：${err && err.message ? err.message : err}`);
      } else {
        setConnectionStatus('连接失败', true, 'disconnected');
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
      if (state.conn.avatar) joinMsg.avatar = state.conn.avatar;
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
          setConnectionStatus(msg.reconnected ? '已重连' : '已连接', false, 'online');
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
          const prevHandId = state.view ? state.view.handId : null;
          state.view = msg.view;
          if (state.view && state.view.handId !== prevHandId) {
            state.dismissedSettlementHandId = null;
          }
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
        setConnectionStatus('连接已断开', true, 'disconnected');
        showToast('连接已断开，可点击「重新连接」恢复原座位');
        renderTable();
      }
    });

    ws.addEventListener('error', () => {
      // Close event handles UI fallback cleanly.
    });
  }

  // ------------------------------------------------------------------ lobby submit handlers
  function validateBlindsAndStack(sb, bb, stack) {
    if (!(sb >= 1) || !(bb >= sb)) {
      return '盲注设置无效：大盲不能小于小盲，且均需大于 0';
    }
    if (!(stack >= bb)) {
      return '初始筹码不能小于大盲';
    }
    return '';
  }

  async function handleAiQuickStart(event) {
    event.preventDefault();
    setLobbyError('');

    const nickname = (el.aiNick ? el.aiNick.value : '').trim() || '牌手';
    const avatar = (el.aiAvatar && el.aiAvatar.value) || 'shiba';
    const aiCount = Math.max(1, Math.min(7, Math.floor(Number(el.aiCount ? el.aiCount.value : 3))));
    const aiDifficulty = (el.aiDifficulty && el.aiDifficulty.value) || 'standard';
    const dealerAvatar = (el.aiDealer && el.aiDealer.value) || DEALER_LIST[0].id;
    const smallBlind = Math.floor(Number(el.aiSb ? el.aiSb.value : 10));
    const bigBlind = Math.floor(Number(el.aiBb ? el.aiBb.value : 20));
    const startingStack = Math.floor(Number(el.aiStack ? el.aiStack.value : 2000));

    const errMsg = validateBlindsAndStack(smallBlind, bigBlind, startingStack);
    if (errMsg) {
      setLobbyError(errMsg);
      return;
    }
    if (!window.holdlab || typeof window.holdlab.createRoom !== 'function') {
      setLobbyError('当前环境不支持创建本地 AI 牌桌，请在桌面客户端中运行');
      return;
    }

    if (el.btnAiStart) el.btnAiStart.disabled = true;
    try {
      const info = await window.holdlab.createRoom({
        smallBlind,
        bigBlind,
        startingStack,
        port: 0,
        maxSeats: aiCount + 1,
        aiCount,
        aiDifficulty,
        dealerAvatar,
        autoStart: true
      });
      state.isHost = true;
      state.roomInfo = info;
      state.welcome = null;
      state.view = null;
      state.lastTurnKey = null;
      state.dealerAvatar = dealerAvatar;
      if (el.dealerSelect) el.dealerSelect.value = dealerAvatar;

      showScreen('table');
      connectWs({
        wsUrl: info.localUrl || `ws://127.0.0.1:${info.port}`,
        roomCode: info.roomCode,
        nickname,
        avatar,
        hostKey: info.hostKey,
        playerToken: null,
        inviteText: info.inviteText
      });
    } catch (err) {
      setLobbyError(`启动 AI 练习桌失败：${err && err.message ? err.message : err}`);
    } finally {
      if (el.btnAiStart) el.btnAiStart.disabled = false;
    }
  }

  async function handleCreateSubmit(event) {
    event.preventDefault();
    setLobbyError('');

    const nickname = (el.createNick ? el.createNick.value : '').trim() || '房主';
    const avatar = (el.createAvatar && el.createAvatar.value) || 'bear';
    const aiCount = Math.max(0, Math.min(6, Math.floor(Number(el.createAiCount ? el.createAiCount.value : 0))));
    const aiDifficulty = (el.createAiDifficulty && el.createAiDifficulty.value) || 'standard';
    const dealerAvatar = (el.createDealer && el.createDealer.value) || DEALER_LIST[0].id;
    const smallBlind = Math.floor(Number(el.createSb ? el.createSb.value : 10));
    const bigBlind = Math.floor(Number(el.createBb ? el.createBb.value : 20));
    const startingStack = Math.floor(Number(el.createStack ? el.createStack.value : 2000));
    const port = Math.floor(Number(el.createPort ? el.createPort.value : 37890));

    const errMsg = validateBlindsAndStack(smallBlind, bigBlind, startingStack);
    if (errMsg) {
      setLobbyError(errMsg);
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
        port,
        maxSeats: 8,
        aiCount,
        aiDifficulty,
        dealerAvatar,
        autoStart: false
      });
      state.isHost = true;
      state.roomInfo = info;
      state.welcome = null;
      state.view = null;
      state.lastTurnKey = null;
      state.dealerAvatar = dealerAvatar;
      if (el.dealerSelect) el.dealerSelect.value = dealerAvatar;

      showScreen('table');
      connectWs({
        wsUrl: info.localUrl || `ws://127.0.0.1:${info.port}`,
        roomCode: info.roomCode,
        nickname,
        avatar,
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
    const avatar = (el.joinAvatar && el.joinAvatar.value) || 'rabbit';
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
      avatar,
      hostKey: null,
      playerToken: parsed.playerToken,
      inviteText: parsed.inviteText
    });
  }

  async function leaveToLobby() {
    const wasHost = state.isHost;
    closeWs();
    closeTagModal();
    dispose3D();

    state.mode = 'lobby';
    state.isHost = false;
    state.roomInfo = null;
    state.conn = null;
    state.welcome = null;
    state.view = null;
    state.pending = false;
    state.lastTurnKey = null;
    state.dismissedSettlementHandId = null;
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
  initLobbyControls();

  if (el.formAi) el.formAi.addEventListener('submit', handleAiQuickStart);
  if (el.formCreate) el.formCreate.addEventListener('submit', handleCreateSubmit);
  if (el.formJoin) el.formJoin.addEventListener('submit', handleJoinSubmit);
  if (el.btnLeave) el.btnLeave.addEventListener('click', leaveToLobby);

  if (el.btnReconnect) {
    el.btnReconnect.addEventListener('click', () => {
      if (state.mode !== 'online' || !state.conn) return;
      connectWs(state.conn);
    });
  }

  if (el.dealerSelect) {
    el.dealerSelect.addEventListener('change', () => {
      const dealerAvatar = el.dealerSelect.value;
      set3DDealer(dealerAvatar);
      if (isWsOpen()) {
        sendWs({ type: MSG_SET_DEALER, dealerAvatar });
      }
      const dl = DEALER_MAP.get(dealerAvatar);
      showToast(`已切换荷官：${dl ? dl.name : dealerAvatar}`);
    });
  }

  if (el.btnToggleSidebar && el.tableScreen) {
    el.btnToggleSidebar.addEventListener('click', () => {
      el.tableScreen.classList.toggle('sidebar-collapsed');
      setTimeout(resize3D, 220);
    });
  }

  if (el.btnStart) el.btnStart.addEventListener('click', requestStartHand);
  if (el.btnStartFloat) el.btnStartFloat.addEventListener('click', requestStartHand);
  if (el.btnStartSidebar) el.btnStartSidebar.addEventListener('click', requestStartHand);

  const dismissSettlement = () => {
    if (state.view && state.view.handId) {
      state.dismissedSettlementHandId = state.view.handId;
    }
    if (el.settlementOverlay) el.settlementOverlay.hidden = true;
    renderTable();
  };
  if (el.btnCloseSettlement) el.btnCloseSettlement.addEventListener('click', dismissSettlement);
  if (el.btnInspectBoard) el.btnInspectBoard.addEventListener('click', dismissSettlement);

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

  // Player Tag Modal bindings
  if (el.tagModalClose) el.tagModalClose.addEventListener('click', closeTagModal);
  if (el.btnTagCancel) el.btnTagCancel.addEventListener('click', closeTagModal);
  if (el.btnTagSave) el.btnTagSave.addEventListener('click', () => saveTagModal(false));
  if (el.btnTagClear) el.btnTagClear.addEventListener('click', () => saveTagModal(true));
  if (el.tagModal) {
    el.tagModal.addEventListener('click', (ev) => {
      if (ev.target === el.tagModal) closeTagModal();
    });
  }

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && el.tagModal && !el.tagModal.hidden) {
      closeTagModal();
    }
  });

  window.addEventListener('resize', () => {
    if (state.mode === 'online') resize3D();
  });

  showScreen('lobby');
})();
