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
  const cloudRoom = window.HoldLabCloudRoom;

  if (!protocol || !logic || !cloudRoom) {
    window.__holdlabErrors.push('缺少 HoldLabProtocol、HoldLabClientLogic 或 HoldLabCloudRoom 模块');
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
    { id: 'miku', name: '苍音', short: '苍音', desc: '高级荷官' },
    { id: 'sakura', name: '樱咲', short: '樱咲', desc: '贵宾荷官' },
    { id: 'yuki', name: '白雪', short: '白雪', desc: '首席荷官' }
  ];

  function cleanDealerName(value) {
    const name = String(value || '').replace(/（[^）]*）|\([^)]*\)/g, '').split('·')[0].trim();
    const legacyStyle = /\u840c\u7cfb|\u96c0\u9b42|\u4e8c\u6b21\u5143|\u53d1\u724c\u5a18|\u98ce(?:\u683c)?$/;
    return legacyStyle.test(name) ? '' : name;
  }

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
        const known = fbMap.get(d.id);
        if (known) return known;
        const name = [d.name, d.short, d.label, d.id].map(cleanDealerName).find(Boolean) || '荷官';
        return { id: d.id, name, short: name, desc: '私人牌桌荷官' };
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
  const GIFT_ICONS = Object.freeze({ rose: '🌹', tomato: '🍅' });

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
    joinStatus: $('join-status'),
    createStatus: $('create-status'),
    btnCreateCancel: $('btn-create-cancel'),
    lobbyClientUid: $('lobby-client-uid'),
    appVersionPill: $('app-version-pill'),
    btnCheckUpdate: $('btn-check-update'),
    updateModal: $('update-modal'),
    updateStatus: $('update-status'),
    updateNotes: $('update-notes'),
    updateProgressWrap: $('update-progress-wrap'),
    updateProgress: $('update-progress'),
    updateProgressText: $('update-progress-text'),
    btnUpdateDownload: $('btn-update-download'),
    btnUpdateInstall: $('btn-update-install'),
    btnUpdateClose: $('btn-update-close'),

    // AI quick start form
    formAi: $('form-ai'),
    aiNick: $('ai-nick'),
    aiAvatarPicker: $('ai-avatar-picker'),
    aiAvatar: $('ai-avatar'),
    aiCount: $('ai-count'),
    aiCountBadge: $('ai-count-badge'),
    aiDifficulty: $('ai-difficulty'),
    aiBb: $('ai-bb'),
    aiBlindsHint: $('ai-blinds-hint'),
    aiStack: $('ai-stack'),
    btnAiStart: $('btn-ai-start'),

    // Friend create form
    formCreate: $('form-create'),
    createNick: $('create-nick'),
    createAvatar: $('create-avatar'),
    createBb: $('create-bb'),
    createBlindsHint: $('create-blinds-hint'),
    createStack: $('create-stack'),
    createEnableP2p: $('create-enable-p2p'),
    createP2pPeers: $('create-p2p-peers'),
    btnCreate: $('btn-create'),

    // Join form
    formJoin: $('form-join'),
    joinNick: $('join-nick'),
    joinAvatar: $('join-avatar'),
    joinInvite: $('join-invite'),
    joinP2pPeers: $('join-p2p-peers'),
    btnJoin: $('btn-join'),
    btnJoinCancel: $('btn-join-cancel'),

    // Table screen
    tableScreen: $('table-screen'),
    connBar: $('conn-bar'),
    connText: $('conn-text'),
    connPing: $('conn-ping'),
    connPingValue: $('conn-ping-value'),
    btnReconnect: $('btn-reconnect'),
    btnPauseToggle: $('btn-pause-toggle'),
    turnLimitWrap: $('turn-limit-wrap'),
    turnLimitSelect: $('turn-limit-select'),
    settlementTimes: $('settlement-times'),
    foldTime: $('settlement-fold'),
    showdownTime: $('settlement-showdown'),
    hudHandBadge: $('hud-hand-badge'),
    hudBlindsBadge: $('hud-blinds-badge'),
    dealerPickerWrap: $('dealer-picker-wrap'),
    dealerSelect: $('dealer-select'),
    avatarPickerWrap: $('avatar-picker-wrap'),
    myAvatarSelect: $('my-avatar-select'),
    btnAudioToggle: $('btn-audio-toggle'),
    btnHandRanks: $('btn-hand-ranks'),
    btnHandRanksClose: $('btn-hand-ranks-close'),
    handRanksModal: $('hand-ranks-modal'),
    handRanksList: $('hand-ranks-list'),
    btnCoachToggle: $('btn-coach-toggle'),
    btnCoachClose: $('btn-coach-close'),
    coachPanel: $('coach-panel'),
    coachContent: $('coach-content'),
    btnAiSettings: $('btn-ai-settings'),
    aiSettingsModal: $('ai-settings-modal'),
    aiSettingsForm: $('ai-settings-form'),
    aiSettingsFields: $('ai-settings-fields'),
    aiSettingsStatus: $('ai-settings-status'),
    aiEnabled: $('ai-enabled'),
    aiApiKey: $('ai-api-key'),
    aiKeyHint: $('ai-key-hint'),
    aiClearKey: $('btn-ai-clear-key'),
    aiAutoAnalyze: $('ai-auto-analyze'),
    aiSettingsCancel: $('btn-ai-settings-cancel'),
    aiSettingsSave: $('btn-ai-settings-save'),
    aiTest: $('btn-ai-test'),
    btnToggleSidebar: $('btn-toggle-sidebar'),
    btnStandUp: $('btn-stand-up'),
    standUpModal: $('stand-up-modal'),
    standUpDetail: $('stand-up-detail'),
    btnLeave: $('btn-leave'),
    leaveConfirmModal: $('leave-confirm-modal'),
    btnLeaveCancel: $('btn-leave-cancel'),
    btnLeaveConfirm: $('btn-leave-confirm'),

    stageWrap: $('stage-wrap'),
    scene3dMount: $('scene3d-mount'),
    tableBadges: $('table-badges'),
    opponents: $('opponents'),
    phaseLabel: $('phase-label'),
    turnText: $('turn-text'),
    pausedStatus: $('paused-status'),
    turnCountdown: $('turn-countdown'),
    walkHud: $('walk-hud'),
    walkControls: $('walk-controls'),
    walkLockHint: $('walk-lock-hint'),
    walkStatus: $('walk-status'),
    walkStamina: $('walk-stamina'),
    walkEnergyValue: $('walk-energy-value'),
    walkBat: $('walk-bat'),
    btnWalkSit: $('btn-walk-sit'),
    board: $('board'),
    pot: $('pot-display'),
    mySeat: $('my-seat'),

    showdownBanner: $('showdown-banner'),
    dealerSpeech: $('dealer-toast'),
    payoutEffects: $('payout-effects'),
    btnStart: $('btn-start'),
    waitingCta: $('waiting-cta'),
    rebuyCta: $('rebuy-cta'),
    rebuyPrompt: $('rebuy-prompt'),
    rebuyAmount: $('rebuy-amount'),
    btnRebuy: $('btn-rebuy'),

    // Action bar
    actionBar: $('action-bar'),
    btnFold: $('btn-fold'),
    btnCheckCall: $('btn-checkcall'),
    btnOpenRaise: $('btn-open-raise'),
    btnCloseRaise: $('btn-close-raise'),
    raisePopover: $('raise-popover'),
    raiseJar: $('raise-jar'),
    quickBets: $('quick-bets'),
    betInput: $('bet-input'),
    previewMain: $('preview-main'),
    previewDetail: $('preview-detail'),

    // Sidebar
    sidebar: $('sidebar'),
    roomPanel: $('room-panel'),
    roomCode: $('room-code-text'),
    btnCopyRoomCode: $('btn-copy-room-code'),
    networkMode: $('network-mode'),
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

    addAiModal: $('add-ai-modal'),
    addAiForm: $('add-ai-form'),
    addAiDifficulty: $('add-ai-difficulty'),
    addAiAvatar: $('add-ai-avatar'),
    addAiClose: $('add-ai-close'),
    addAiConfirm: $('add-ai-confirm'),

    toast: $('toast')
  };

  const jarSlots = [];
  const DEFAULT_COACH_CARD_OPEN = { potOdds: false, gto: false, local: false, ai: false, odds: false };
  const P2P_PEERS_KEY = 'holdlab_p2p_peers';
  const LAN_SEARCHING = '正在搜索局域网房间…';
  const LAN_JOINING = '已发现局域网房间，正在进入…';
  const P2P_JOINING = '跨网通道已就绪，正在进入房间…';
  const CLIENT_UID_KEY = 'holdlab_client_uid';
  const clientUid = loadClientUid();
  const WALK_KEYS = new Set([
    'ShiftLeft', 'ShiftRight', 'KeyW', 'ArrowUp', 'KeyS', 'ArrowDown',
    'KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight'
  ]);
  const WALK_SEND_INTERVAL = 50;
  const BETTING_PHASES = new Set([
    protocol.PHASES.PREFLOP, protocol.PHASES.FLOP, protocol.PHASES.TURN, protocol.PHASES.RIVER
  ]);

  // ------------------------------------------------------------------ state
  const state = {
    mode: 'lobby', // 'lobby' | 'online'
    ws: null,
    pingTimer: null,
    countdownInterval: null,
    seatCountdown: null,
    isHost: false,
    roomInfo: null,
    p2pStatus: null,
    conn: null,
    roomLookup: null,
    hostHandoff: null,
    welcome: null,
    walkFrame: null,
    walkKeys: new Set(),
    view: null,
    pending: false,
    betRaw: '',
    betTarget: 0,
    lastTurnKey: null,
    raiseOpen: false,
    jarPointer: null,
    coachOpen: false,
    coachView: undefined,
    coachCards: {},
    coachCardOpen: { ...DEFAULT_COACH_CARD_OPEN },
    coachTargetDetails: new Set(),
    coachSpot: { view: undefined, key: null, handKey: null },
    postflopSolveSeq: 0,
    postflopGtoPending: false,
    postflopGtoCache: null,
    gtoTrial: null,
    aiConfig: null,
    aiConfigLoad: null,
    aiSettingsSaving: false,
    aiClearKeyOnSave: false,
    aiSettingsTrigger: null,
    aiAnalyzeSeq: 0,
    aiRequestedSpots: new Set(),
    aiAnalysis: null,
    toastTimer: null,
    closingIntentionally: false,
    leaving: false,

    dealerAvatar: DEALER_LIST[0].id,
    scene3dReady: false,
    scene3dWebgl: false,
    scene3d: null,
    giftPicker: null,
    scene3dRetryTimer: null,
    scene3dRetries: 0,
    stageSize: null,
    stageLayoutFrame: null,

    dealerSpeechFrame: null,
    settlementMessageKey: null,
    settlementFadeTimer: null,
    settlementHideTimer: null,
    payoutTimer: null,
    payoutHandKey: null,
    payoutEndsAt: 0,
    nextHandTimer: null,
    viewReceivedAt: 0,
    playerTags: loadPlayerTags(),
    tagModalSeatIndex: null,
    tagModalSelectedTag: null,
    addAiSeatIndex: null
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

  function setJoinStatus(message, connecting = false, creatingCloud = false) {
    el.joinStatus.hidden = !message || creatingCloud;
    el.joinStatus.textContent = creatingCloud ? '' : message;
    el.createStatus.hidden = !message || !creatingCloud;
    el.createStatus.textContent = creatingCloud ? message : '';
    el.btnJoinCancel.hidden = !connecting || creatingCloud;
    el.btnCreateCancel.hidden = !connecting || !creatingCloud;
    for (const button of [el.btnJoin, el.btnCreate, el.btnAiStart, $('lobby-saves'), $('create-local-restore')]) button.disabled = connecting;
  }

  function displayVersion(value) {
    const version = typeof value === 'string' ? value.trim() : '';
    return version ? `v${version.replace(/^v/i, '')}` : 'v0.60.8';
  }

  function bindUpdateControls() {
    const bridge = window.holdlab;
    let operation = null;
    let asset = null;
    let downloaded = null;

    async function loadVersion() {
      try {
        el.appVersionPill.textContent = displayVersion(await bridge?.getAppVersion?.());
        document.title = `HoldLab · ${el.appVersionPill.textContent}`;
      } catch (_) {
        el.appVersionPill.textContent = displayVersion();
      }
    }

    function isDownloaded() {
      return asset && downloaded?.downloadUrl === asset.downloadUrl && downloaded.fileName === asset.fileName;
    }

    function renderActions() {
      const readyToInstall = Boolean(isDownloaded());
      el.btnUpdateDownload.hidden = !asset || readyToInstall;
      el.btnUpdateDownload.disabled = Boolean(operation) || !bridge?.downloadUpdate;
      el.btnUpdateInstall.hidden = !readyToInstall || operation === 'install';
      el.btnUpdateInstall.disabled = Boolean(operation) || !bridge?.installUpdate;
      el.updateProgressWrap.hidden = operation !== 'download' && !readyToInstall;
    }

    function renderProgress({ received, percent }) {
      if (Number.isFinite(percent)) {
        const value = Math.max(0, Math.min(100, Math.round(percent)));
        el.updateProgress.value = value;
        el.updateProgressText.textContent = `${value}%`;
      } else {
        el.updateProgress.removeAttribute('value');
        const mb = received / (1024 * 1024);
        el.updateProgressText.textContent = mb > 0 ? `已下载 ${mb.toFixed(1)} MB` : '正在准备下载…';
      }
    }

    el.btnCheckUpdate.addEventListener('click', async () => {
      if (!el.updateModal.open) el.updateModal.showModal();
      if (operation) return;
      operation = 'check';
      asset = null;
      el.updateStatus.textContent = '正在从 GitHub 检查最新版本…';
      el.updateNotes.textContent = '';
      el.updateNotes.hidden = true;
      renderActions();
      try {
        if (!bridge?.checkUpdate) throw new Error('请在桌面客户端中检查更新');
        const result = await bridge.checkUpdate();
        if (!result?.ok) throw new Error(result?.error || '检查更新失败');
        if (!result.hasUpdate) {
          el.updateStatus.textContent = '当前已是最新版本';
          return;
        }
        const release = result.asset;
        const downloadUrl = release?.downloadUrl || release?.browser_download_url;
        if (downloadUrl) asset = { downloadUrl, fileName: release.fileName || release.name || 'HoldLab-Setup.exe' };
        const version = displayVersion(result.latestVersion);
        el.updateStatus.textContent = asset ? `发现新版本 ${version}` : `新版本 ${version} 暂无可下载的更新文件`;
        const notes = typeof result.notes === 'string' ? result.notes.trim() : '';
        el.updateNotes.textContent = notes;
        el.updateNotes.hidden = !notes;
        if (isDownloaded()) renderProgress({ percent: 100 });
      } catch (error) {
        el.updateStatus.textContent = error?.message || '检查更新失败';
      } finally {
        operation = null;
        renderActions();
      }
    });

    el.btnUpdateDownload.addEventListener('click', async () => {
      if (operation || !asset || isDownloaded() || !bridge?.downloadUpdate) return;
      operation = 'download';
      el.updateStatus.textContent = '正在下载更新…';
      renderProgress({ received: 0 });
      renderActions();
      try {
        const result = await bridge.downloadUpdate(asset);
        if (!result?.ok || !result.filePath) throw new Error(result?.error || '下载更新失败');
        downloaded = { ...asset, filePath: result.filePath };
        renderProgress({ percent: 100 });
      } catch (error) {
        el.updateStatus.textContent = error?.message || '下载更新失败';
        operation = null;
        renderActions();
        return;
      }
      await installDownloadedUpdate();
    });

    async function installDownloadedUpdate() {
      operation = 'install';
      el.updateStatus.textContent = '正在启动安装程序…';
      renderActions();
      try {
        const result = await bridge.installUpdate(downloaded.filePath);
        if (!result?.ok) throw new Error(result?.error || '启动安装程序失败');
      } catch (error) {
        el.updateStatus.textContent = error?.message || '启动安装程序失败';
        operation = null;
        renderActions();
      }
    }

    el.btnUpdateInstall.addEventListener('click', () => {
      if (!operation && isDownloaded() && bridge?.installUpdate) installDownloadedUpdate();
    });
    el.btnUpdateClose.addEventListener('click', () => el.updateModal.close());
    const unsubscribe = bridge?.onUpdateProgress?.((progress) => {
      if (operation === 'download') renderProgress(progress);
    });
    if (unsubscribe) window.addEventListener('unload', unsubscribe, { once: true });
    loadVersion();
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
    if (screen === 'table' && isFlatClubTable()) return;
    const isTable = screen === 'table';
    if (!isTable) {
      el.tableScreen.classList.remove('club-pending');
      el.tableScreen.classList.add('sidebar-collapsed');
      el.btnToggleSidebar.setAttribute('aria-expanded', 'false');
      el.sidebar.inert = true;
      clearPeek();
      buyInLater = false;
      resetTournamentNotice();
      el.stageWrap.classList.remove('show-walk-seats');
      $('walk-seats').setAttribute('aria-expanded', 'false');
    }
    if (!isTable) {
      if (el.handRanksModal.open) el.handRanksModal.close();
      closeGiftPicker();
      document.querySelectorAll('.gift-flight, .gift-impact').forEach((effect) => effect.remove());
    }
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
    for (const bar of [el.connBar,$('mj-toolbar')]) {
      bar.classList.remove('online', 'disconnected');
      if (statusClass) bar.classList.add(statusClass);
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
    if (state.mode !== 'online' || isFlatClubTable() || !el.scene3dMount) return false;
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
        state.scene3dWebgl = api.init(el.scene3dMount)?.webgl === true;
        state.scene3dReady = true;
        state.scene3d = api;
        if (typeof api.setDealer === 'function' && state.dealerAvatar) {
          api.setDealer(state.dealerAvatar);
        }
        if (typeof api.syncView === 'function' && state.view) {
          api.syncView({ ...state.view, walkEnabled: !!state.welcome?.walk });
        }
        syncFloorScene();
        if (poolUi) api.setPoolController(poolUi);
        syncWalkScene();
        if (typeof api.resize === 'function') {
          api.resize();
        }
        syncStageAnchors();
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
        api.syncView({ ...view, walkEnabled: !!state.welcome?.walk });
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
    syncStageAnchors();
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
    state.scene3dWebgl = false;
    state.scene3d = null;
    el.stageWrap.classList.remove('webgl-active');
  }

  function visibleAnchor(point) {
    return point?.visible && Number.isFinite(point.x) && Number.isFinite(point.y);
  }

  function clampCenter(value, size, start, end) {
    const half = size / 2;
    if (end - start < size) return (start + end) / 2;
    return Math.max(start + half, Math.min(end - half, value));
  }

  function stageBounds(element, stage) {
    if (!element || element.hidden) return null;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      left: rect.left - stage.left, right: rect.right - stage.left,
      top: rect.top - stage.top, bottom: rect.bottom - stage.top
    };
  }

  function placeTableBadge(badge, x, y, area, obstacles) {
    const { width, height } = badge.getBoundingClientRect();
    if (!width || !height) return;
    const gap = 7;
    const xs = [x];
    const ys = [y];
    for (const box of obstacles) {
      xs.push(box.left - width / 2 - gap, box.right + width / 2 + gap);
      ys.push(box.top - height / 2 - gap, box.bottom + height / 2 + gap);
    }
    let best = null;
    let distance = Infinity;
    candidates: for (const rawX of xs) {
      const bx = clampCenter(rawX, width, gap, area.width - gap);
      for (const rawY of ys) {
        const by = clampCenter(rawY, height, area.top, area.bottom);
        const cost = (bx - x) ** 2 + (by - y) ** 2 + (by > y ? 64 : 0);
        if (cost >= distance) continue;
        const box = { left: bx - width / 2, right: bx + width / 2,
          top: by - height / 2, bottom: by + height / 2 };
        if (obstacles.some((other) => box.left < other.right + gap && box.right > other.left - gap &&
          box.top < other.bottom + gap && box.bottom > other.top - gap)) continue;
        best = box;
        distance = cost;
        if (!cost) break candidates;
      }
    }
    badge.style.visibility = best ? '' : 'hidden';
    if (!best) return;
    const prefix = badge === el.pot ? '--pot-' : '--badge-';
    badge.style.setProperty(prefix + 'x', `${(best.left + best.right) / 2}px`);
    badge.style.setProperty(prefix + 'y', `${(best.top + best.bottom) / 2}px`);
    obstacles.push(best);
  }

  function layoutTableBadges(slots, anchors, stage, area) {
    const obstacles = [$('floating-ranks'), el.board, el.pot, el.actionBar, el.btnCoachToggle, el.showdownBanner,
      el.mySeat.querySelector('.my-cards-col'), el.mySeat.querySelector('.my-plaque')]
      .map((element) => stageBounds(element, stage)).filter(Boolean);
    obstacles.push(...(anchors?.cardRects ?? []));
    const seatAnchors = new Map();
    for (const slot of slots) {
      const seatBox = stageBounds(slot, stage);
      if (!seatBox) continue;
      const shownCards = stageBounds(slot.querySelector('.showdown-head-cards'), stage);
      obstacles.push(seatBox);
      if (shownCards) obstacles.push(shownCards);
      seatAnchors.set(slot.dataset.seatIndex, { seatBox, shownCards });
    }
    const unanchored = [];
    for (const badge of el.tableBadges.children) {
      const anchor = anchors?.seats?.[badge.dataset.seatIndex];
      if (!badge.classList.contains('seat-bet-pill') || !anchor || anchor.betVisible === false ||
          !Number.isFinite(anchor.betX) || !Number.isFinite(anchor.betY)) {
        unanchored.push(badge);
        continue;
      }
      const y = anchor.betY - badge.getBoundingClientRect().height / 2 - 3;
      placeTableBadge(badge, anchor.betX, y, area, obstacles);
    }
    for (const badge of unanchored) {
      const seatIndex = badge.dataset.seatIndex;
      const seat = seatAnchors.get(seatIndex);
      if (seat) {
        const { seatBox, shownCards } = seat;
        const center = (seatBox.left + seatBox.right) / 2;
        const x = shownCards ? (center >= area.width / 2 ? shownCards.right : shownCards.left) : center;
        const y = seatBox.top - badge.getBoundingClientRect().height / 2 - 8;
        placeTableBadge(badge, x, y, area, obstacles);
      } else if (seatIndex === String(state.view?.viewerSeat)) {
        const plaque = stageBounds(el.mySeat.querySelector('.my-plaque'), stage);
        if (plaque) {
          placeTableBadge(badge, (plaque.left + plaque.right) / 2,
            plaque.top - badge.getBoundingClientRect().height / 2 - 8, area, obstacles);
        }
      }
    }
  }

  function placeOpponentAtAnchor(slot, targetX, targetY, area, { width, height }) {
    const gap = 8;
    const x = clampCenter(targetX, width, gap, area.width - gap);
    const maxTop = Math.max(area.top, area.bottom - height);
    const y = Math.round(Math.max(area.top, Math.min(maxTop, targetY)));
    slot.style.setProperty('--seat-x', `${x}px`);
    slot.style.setProperty('--seat-y', `${y}px`);
    return {
      left: x - width / 2,
      right: x + width / 2,
      top: y,
      bottom: y + height
    };
  }

  function layoutRevealedCards(slots, seatBoxes, stage, area, scale) {
    if (!el.opponents.querySelector('.showdown-head-cards')) return [];
    const gap = 8 * scale;
    const obstacles = [el.phaseLabel.parentElement, el.showdownBanner, el.pot, el.actionBar, el.btnCoachToggle,
      el.waitingCta, el.rebuyCta, el.mySeat.querySelector('.my-cards-col'), el.mySeat.querySelector('.my-plaque'),
      ...(el.stageWrap.classList.contains('webgl-active') ? [] : [el.board])]
      .map(element => stageBounds(element, stage)).filter(Boolean);
    const groups = slots.map((slot, index) => ({
      slot, seat: seatBoxes[index],
      cards: slot.querySelector('.showdown-head-cards')?.getBoundingClientRect()
    })).filter(({ slot, seat }) => {
      if (!slot.classList.contains('seat-empty')) return seat;
      if (seat) obstacles.push(seat);
      return false;
    }).sort((a, b) => a.seat.top - b.seat.top);

    // Keep each plaque at its head anchor until the space above it runs out.
    const reveals = [];
    for (const { slot, seat, cards } of groups) {
      const center = (seat.left + seat.right) / 2;
      const cardBottom = seat.top - 5 * scale;
      const pair = cards && { left: center - cards.width / 2, right: center + cards.width / 2,
        top: cardBottom - cards.height, bottom: cardBottom };
      const parts = pair ? [seat, pair] : [seat];
      const shift = logic.revealShift(parts, obstacles, area.bottom, gap);
      for (const part of parts) {
        part.top += shift;
        part.bottom += shift;
        obstacles.push(part);
      }
      slot.style.setProperty('--seat-y', seat.top + 'px');
      if (pair) reveals.push(pair);
    }
    return reveals;
  }

  function layoutStageActions(width, height, actionEdge, rightSeatBounds, handBounds, stageScale) {
    const actionBar = el.actionBar;
    if (actionBar.hidden) return;

    const clearance = width - actionEdge - (rightSeatBounds ? rightSeatBounds.right + 12 : 0);
    actionBar.classList.remove('is-compact');
    if (rightSeatBounds && clearance < actionBar.offsetWidth * 0.68) {
      actionBar.classList.add('is-compact');
    }
    const availableWidth = Math.max(200, clearance);
    const actionScale = Math.max(0.68, Math.min(stageScale, availableWidth / Math.max(1, actionBar.offsetWidth)));
    actionBar.style.setProperty('--action-scale', actionScale);

    const gap = 8;
    const barTop = height - actionEdge - actionBar.offsetHeight * actionScale;
    const popover = el.raisePopover;
    let raiseBottomY = barTop - 9 * actionScale;
    if (!popover.hidden && rightSeatBounds &&
        width - actionEdge - popover.offsetWidth * actionScale < rightSeatBounds.right + gap) {
      raiseBottomY = Math.min(raiseBottomY, (handBounds ?? rightSeatBounds).top - gap);
    }
    actionBar.style.setProperty('--raise-bottom', `${height - actionEdge - raiseBottomY}px`);
    actionBar.style.setProperty('--raise-max-height', `${Math.max(0, raiseBottomY - actionEdge)}px`);
  }

  function layoutDealerSpeech(point, stage, width, height) {
    const speech = el.dealerSpeech;
    if (speech.hidden) return;

    const edge = 8;
    const { width: w, height: h } = speech.getBoundingClientRect();
    const projected = visibleAnchor(point);
    const center = projected ? point.x : width / 2;
    const x = clampCenter(center, w, edge, width - edge) - w / 2;
    let y = projected ? point.y - h - 6 : height * 0.08;
    const obstacles = [el.showdownBanner,
      ...el.opponents.querySelectorAll('.opponent-slot:not(.seat-empty), .showdown-head-cards')]
      .map((element) => stageBounds(element, stage))
      .filter((box) => box && x < box.right + edge && x + w > box.left - edge)
      .sort((a, b) => a.top - b.top);
    y = Math.max(edge, y);
    for (const box of obstacles) {
      if (y < box.bottom + edge && y + h > box.top - edge) {
        y = box.bottom + edge;
      }
    }
    y = Math.max(edge, Math.min(height - h - edge, y));
    speech.style.setProperty('--speech-x', `${x}px`);
    speech.style.setProperty('--speech-y', `${y}px`);
  }

  function updateDealerSpeechProjection() {
    state.dealerSpeechFrame = null;
    if (el.dealerSpeech.hidden || state.mode !== 'online') return;
    let point;
    try {
      point = window.HoldLab3D?.getAnchors?.()?.dealerSpeech;
    } catch (_) {
      // A missing or unavailable projection uses the percentage position.
    }
    const stageWrap = el.stageWrap;
    layoutDealerSpeech(point, stageWrap.getBoundingClientRect(), stageWrap.clientWidth, stageWrap.clientHeight);
    state.dealerSpeechFrame = requestAnimationFrame(updateDealerSpeechProjection);
  }

  function layoutWaitingCta(cta, width, height, edge, ownBounds) {
    if (cta.hidden) return;
    const rect = cta.getBoundingClientRect();
    const overlapsSeat = ownBounds && (width - rect.width) / 2 < ownBounds.right + edge &&
      (width + rect.width) / 2 > ownBounds.left - edge &&
      height - edge > ownBounds.top - edge && height - edge - rect.height < ownBounds.bottom + edge;
    const bottom = overlapsSeat ? height - ownBounds.top + edge : edge;
    cta.style.setProperty('--start-bottom', `${bottom}px`);
  }

  window.addEventListener('holdlab-card-motion', () => {
    if (state.view && !isWalking()) syncStageAnchors();
  });

  function syncStageAnchors() {
    const stageWrap = el.stageWrap;
    const width = stageWrap.clientWidth;
    const height = stageWrap.clientHeight;
    const size = `${width}x${height}/${window.innerWidth}x${window.innerHeight}`;
    if (state.stageSize !== size) {
      state.stageSize = size;
      if (state.stageLayoutFrame === null) {
        state.stageLayoutFrame = requestAnimationFrame(() => {
          state.stageLayoutFrame = null;
          syncStageAnchors();
        });
      }
    }
    if (!width || !height) return;
    const stageScale = Math.max(0.76, Math.min(1.5, Math.min(width / 1280, height / 720)));
    stageWrap.style.setProperty('--stage-scale', stageScale.toFixed(3));

    const walking = isWalking();
    let anchors;
    try {
      if (!walking) anchors = window.HoldLab3D?.getAnchors?.();
    } catch (_) {
      // An unavailable projection leaves the percentage layout usable.
    }
    const webgl = state.scene3dWebgl || anchors?.webgl === true;
    const dealerSpeech = anchors?.dealerSpeech;
    stageWrap.classList.toggle('webgl-active', webgl);
    if (anchors?.webgl !== true) anchors = null;

    const stage = stageWrap.getBoundingClientRect();
    const notice = $('sng-notice');
    if (!notice.hidden && !notice.classList.contains('champion')) {
      const center = anchors?.boardCenter;
      notice.style.setProperty('--notice-x', visibleAnchor(center) ? center.x + 'px' : '50%');
      notice.style.setProperty('--notice-y', visibleAnchor(center) ? center.y + 'px' : '47%');
    }
    const edge = 8;
    const phase = stageBounds(el.phaseLabel.parentElement, stage);
    const top = Math.max(edge, (phase?.bottom ?? 0) + edge);
    const walkBoardHeight = walking && !webgl && state.view?.board?.length ? 68 : 0;
    el.showdownBanner.style.setProperty('--showdown-top', `${top + (walking ? walkBoardHeight + 32 : 0)}px`);
    const pot = el.pot;
    pot.style.visibility = '';
    const dealerPot = anchors?.dealerPot;
    if (walking) {
      el.board.style.setProperty('--walk-board-top', `${top}px`);
      pot.style.setProperty('--pot-x', '50%');
      pot.style.setProperty('--pot-y', `${top + walkBoardHeight + 12}px`);
    } else if (visibleAnchor(dealerPot)) {
      const rect = pot.getBoundingClientRect();
      const x = clampCenter(dealerPot.x, rect.width, edge, width - edge);
      const y = clampCenter(dealerPot.y, rect.height, edge, height - edge);
      placeTableBadge(pot, x, y, { width, top: edge, bottom: height - edge }, [...(anchors.cardRects ?? [])]);
    } else {
      pot.style.removeProperty('--pot-x');
      pot.style.removeProperty('--pot-y');
    }

    const mySeat = el.mySeat;
    const cards = mySeat.querySelector('.cards');
    const plaqueEl = mySeat.querySelector('.my-plaque');
    const ownBounds = stageBounds(mySeat, stage);
    const plaqueBounds = stageBounds(plaqueEl, stage);
    const rightSeatBounds = ownBounds && plaqueBounds
      ? {
          left: Math.min(ownBounds.left, plaqueBounds.left),
          right: Math.max(ownBounds.right, plaqueBounds.right),
          top: Math.min(ownBounds.top, plaqueBounds.top),
          bottom: Math.max(ownBounds.bottom, plaqueBounds.bottom)
        }
      : (ownBounds || plaqueBounds);
    const handBounds = cards ? stageBounds(cards, stage) : ownBounds;
    const actionEdge = parseFloat(getComputedStyle(stageWrap).getPropertyValue('--overlay-edge')) || edge;
    layoutStageActions(width, height, actionEdge, rightSeatBounds, handBounds, stageScale);
    const ctaObstacle = walking ? stageBounds(el.walkHud, stage) : rightSeatBounds;
    layoutWaitingCta(el.waitingCta, width, height, actionEdge, ctaObstacle);
    layoutWaitingCta(el.rebuyCta, width, height, actionEdge, ctaObstacle);
    if (walking) return;
    const count = state.view?.config?.maxSeats || state.view?.seats?.length || 2;
    const slots = count > 0 ? Array.from(el.opponents.children) : [];
    const positions = [{ left: 50, top: 85 }, ...logic.getOpponentArcPositions(count - 1)];
    const origin = state.view?.viewerSeat ?? 0;
    const area = { width, top, bottom: height - edge };
    const seatBoxes = slots.map((slot) => {
      const seatIndex = Number(slot.dataset.seatIndex);
      const anchor = anchors?.seats?.[seatIndex];
      const position = positions[(seatIndex - origin + count) % count];
      const rect = slot.getBoundingClientRect();
      if (slot.classList.contains('seat-empty')) {
        const x = clampCenter(visibleAnchor(anchor) ? anchor.x : width * position.left / 100,
          rect.width, edge, width - edge);
        const y = clampCenter(visibleAnchor(anchor) ? anchor.y : height * position.top / 100,
          rect.height, edge, height - edge);
        slot.style.setProperty('--seat-x', `${x}px`);
        slot.style.setProperty('--seat-y', `${y}px`);
        return stageBounds(slot, stage);
      }
      if (Number.isFinite(anchor?.nameX) && Number.isFinite(anchor?.nameY)) {
        return placeOpponentAtAnchor(slot, anchor.nameX, anchor.nameY - rect.height - 6, area, rect);
      }
      const useHeadAnchor = visibleAnchor(anchor) &&
        Number.isFinite(anchor.headX) && Number.isFinite(anchor.headY);
      const targetX = useHeadAnchor
        ? anchor.headX
        : visibleAnchor(anchor) ? anchor.x : width * position.left / 100;
      const targetY = useHeadAnchor
        ? anchor.headY - rect.height - 6
        : visibleAnchor(anchor) ? anchor.y : height * position.top / 100;
      return placeOpponentAtAnchor(slot, targetX, targetY, area, rect);
    });
    const revealedBoxes = layoutRevealedCards(slots, seatBoxes, stage, area, stageScale);
    layoutDealerSpeech(amRoomHost() ? dealerSpeech : null, stage, width, height);
    layoutTableBadges(slots, anchors, stage, area);
    if (!el.coachPanel.hidden) {
      const coachWidth = rightSeatBounds ? rightSeatBounds.left - actionEdge - edge : Infinity;
      if (rightSeatBounds) {
        el.coachPanel.style.setProperty('--coach-max-width', `${coachWidth}px`);
      } else {
        el.coachPanel.style.removeProperty('--coach-max-width');
      }
      const coachRight = actionEdge + el.coachPanel.getBoundingClientRect().width;
      const stageClearance = Math.max(0, height - actionEdge - edge);
      const available = [...seatBoxes, ...revealedBoxes].reduce((limit, box) => {
        if (!box || box.left >= coachRight + edge || box.right <= actionEdge) return limit;
        return Math.min(limit, height - actionEdge - box.bottom - edge);
      }, stageClearance);
      el.coachPanel.style.setProperty('--coach-clearance', `${Math.min(stageClearance, Math.max(48, available))}px`);
    }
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

  function selectAiAvatar(avatar) {
    el.aiAvatar.value = avatar;
    for (const child of el.aiAvatarPicker.children) {
      const selected = child.dataset.avatarId === avatar;
      child.classList.toggle('selected', selected);
      child.setAttribute('aria-checked', String(selected));
    }
  }

  function initLobbyControls() {
    el.lobbyClientUid.textContent = `玩家 ID：${clientUid}`;
    bindBlindInput(el.formCreate, el.createBb, el.createBlindsHint);
    bindBlindInput(el.formAi, el.aiBb, el.aiBlindsHint);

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
        btn.addEventListener('click', () => selectAiAvatar(av.id));
        el.aiAvatarPicker.appendChild(btn);
      }
    }

    // AI hero dealer picker


    // Lobby and table selects
    populateSelectOptions(el.createAvatar, AVATAR_LIST, (a) => `${a.emoji} ${a.name}`, 'bear');
    populateSelectOptions(el.joinAvatar, AVATAR_LIST, (a) => `${a.emoji} ${a.name}`, 'rabbit');
    populateSelectOptions(el.myAvatarSelect, AVATAR_LIST, (a) => `${a.emoji} ${a.name}`);
    populateSelectOptions(el.dealerSelect, DEALER_LIST, (d) => d.name, DEALER_LIST[0].id);

    // AI count slider label
    const updateAiCountBadge = () => {
      if (!el.aiCount || !el.aiCountBadge) return;
      const n = Math.max(1, Math.min(protocol.MAX_SEATS - 1, Math.floor(Number(el.aiCount.value) || 3)));
      el.aiCountBadge.textContent = `${n} 名 AI · ${n + 1}人桌`;
    };
    if (el.aiCount) {
      el.aiCount.addEventListener('input', updateAiCountBadge);
      updateAiCountBadge();
    }
  }

  // ------------------------------------------------------------------ WebSocket helpers
  function readStoredValue(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }

  function storeValue(key, value) {
    try { window.localStorage.setItem(key, value); } catch (_) { /* storage is optional */ }
  }

  function loadClientUid() {
    const existing = readStoredValue(CLIENT_UID_KEY);
    if (/^HL-[A-Z0-9]{6}$/.test(existing)) return existing;
    const uid = protocol.generateClientUid();
    storeValue(CLIENT_UID_KEY, uid);
    return uid;
  }

  function bindNetworkSetting(key, createInput, joinInput) {
    createInput.value = joinInput.value = readStoredValue(key);
    for (const [input, other] of [[createInput, joinInput], [joinInput, createInput]]) {
      input.addEventListener('input', () => {
        const value = input.value.trim();
        storeValue(key, value);
        other.value = value;
      });
    }
  }

  function tokenStorageKey(roomCode, uid = clientUid) {
    return `holdlab_token_${roomCode}_${uid}`;
  }

  // Session cache; the desktop bridge also keeps an encrypted copy for restarts.
  const cloudPlayerTokens = new Map();
  function cloudTokenKey(address, roomId) {
    return JSON.stringify([address, roomId]);
  }

  function isWsOpen() {
    return state.ws?.readyState === WebSocket.OPEN && !state.conn?.awaitingCloudWelcome;
  }

  const pingSamples = [];
  function renderPing(rtt, visible = true) {
    if (rtt === null) {
      pingSamples.length = 0;
      el.connPing.title = '';
    } else {
      pingSamples.push(rtt);
      if (pingSamples.length > 10) pingSamples.shift();
      const average = Math.round(pingSamples.reduce((a,b)=>a+b,0) / pingSamples.length);
      const variation = pingSamples.slice(1).reduce((sum,v,i)=>sum+Math.abs(v-pingSamples[i]),0);
      const jitter = pingSamples.length > 1 ? Math.round(variation/(pingSamples.length-1))+' ms' : '采样中';
      const route = state.conn?.cloud ? '云端服务器' : state.isHost ? '房主本机（不代表好友延迟）' : state.conn?.transportMode === 'eos' ? 'Epic EOS' : state.conn?.transportMode === 'p2p' ? 'EasyTier' : '局域网或指定地址';
      el.connPing.title = `${route} · 最近 ${pingSamples.length} 次平均 ${average} ms · 相邻往返波动 ${jitter}`;
    }
    const label = rtt === null ? '--' : `${rtt}ms`;
    el.connPing.hidden = !visible;
    el.connPingValue.textContent = label;
    if (rtt === null) delete el.connPing.dataset.quality;
    else el.connPing.dataset.quality = rtt < 60 ? 'good' : rtt < 150 ? 'warn' : 'poor';
  }

  function stopPing() {
    clearInterval(state.pingTimer);
    state.pingTimer = null;
    renderPing(null, false);
  }

  function closeWs() {
    setSocialFloor(0);
    stopWalkingInput();
    releaseWalkPointerLock();
    stopPing();
    stopTurnCountdown();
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
      state.ws.send(JSON.stringify(socialFloor && payload.type !== protocol.CLIENT_MSG.JOIN ? { ...payload, floorId: socialFloor } : payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  let socialFloor = 0, socialGame = 'poker';
  function isClubTable(game){return protocol.clubGame(game)?.supports2D===false;}
  function isMahjongGame(game){return game==='riichi'||game==='shanghai';}
  let fogView=null,fogUi=null;
  let mahjongView = null;
  let mahjongUi = null;
  let renderFloorEpoch = 0;
  let voiceCodecsSocket = null;
  const voice = window.HoldLabVoice({
    canTransmit: () => isWsOpen() && state.ws.bufferedAmount < 4096,
    onCodecFailure() {
      if (state.ws === voiceCodecsSocket) sendWs({type:protocol.CLIENT_MSG.VOICE_PRESENCE,opus:false});
    },
    onMicChange(enabled){if(socialFloor)sendWs({type:protocol.CLIENT_MSG.VOICE_PRESENCE,enabled});},
    transmit(audio, crossFloor, codec) {
      if (state.ws?.bufferedAmount < 4096) sendWs({ type: protocol.CLIENT_MSG.VOICE_FRAME, audio, crossFloor, ...(codec ? {codec} : {}) });
    },
    changeScope(crossFloor) { sendWs({ type: protocol.CLIENT_MSG.SET_VOICE_SCOPE, crossFloor }); },
    identify: uid => clubSnapshot?.members.find(m=>m.uid===uid)?.nickname,
    onTalkers: ids => {
      state.scene3d?.setSpeaking?.(ids);
      const sp=clubSnapshot?.members.find(m=>m.uid===state.welcome?.clientUid)?.uid;
      if(ids.has('self')&&sp)state.scene3d?.setSpeaking?.(new Set([...ids,sp]));
      for(const badge of document.querySelectorAll('[data-voice-uid]'))badge.classList.toggle('is-speaking',ids.has(badge.dataset.voiceUid));
    },
    spatial(uid, floor) {
      if (isClubTable(socialGame) && clubSeated && !carryingCue()) {
        const fog=socialGame==='fogbell';
        const view=fog?fogView:mahjongView;
        const s=view?.seats||[];
        const peer=s.findIndex(p=>p?.uid===uid);
        const self=view?.selfSeat??-1;
        const pan=peer<0||self<0?0:fog?Math.sin((peer-self)*Math.PI/4)*.64:[0,.64,0,-.64][(peer-self+4)%4];
        return { gain: 0.9, pan, name: s[peer]?.name };
      }
      const { players = [] } = state.walkFrame || {};
      const me = players.find(p => p.clientUid === state.welcome?.clientUid);
      const other = players.find(p => p.clientUid === uid);
      if (!me || !other) return { gain: 0.85, pan: 0, name: other?.nickname };
      const dx = other.x - me.x, dz = other.z - me.z, distance = Math.hypot(dx, dz);
      const pan = distance > 0 ? Math.max(-0.9, Math.min(0.9, (dx * Math.cos(me.yaw) + dz * Math.sin(me.yaw)) / distance)) : 0;
      return { gain: Math.max(0, 1 - Math.max(0, distance - 2) / 12) ** 2, pan, name: other.nickname };
    }
  });
  voice.attach($('game-voice-settings'), true);
  window.addEventListener('keydown',e=>{if(e.code==='KeyV'&&!e.repeat&&!e.target.closest?.('input,textarea,select,[contenteditable=true]'))voice.setTalkKey(true);});
  window.addEventListener('keyup',e=>{if(e.code==='KeyV')voice.setTalkKey(false);});
  window.addEventListener('blur',()=>voice.setTalkKey(false));

  let clubSeated = false, clubSnapshot = null, worldPanelState = null, liftTravelling = false;
  voice.bindHud($('speaking-hud'));
  const worldPanel = $('world-panel');
  function floorSummary(floor, showPeople = true) {
    const people = showPeople ? `${floor.people} 人在场` : '';
    if (!floor.capacity) return people || '待设置';
    const seats = `${floor.occupied}/${floor.capacity} ${floor.game === 'pool' ? '持杆' : '入座'}`;
    const status = floor.paused ? '已暂停' : floor.phase === 'waiting' ? '等待中' : ['finished','ended','hand_over'].includes(floor.phase) ? '结算' : '进行中';
    return [people, seats, status].filter(Boolean).join(' · ');
  }
  function floorNumber(id){return clubSnapshot?.floors?.find(f=>f.id===id)?.number??id;}
  function isFlatClubTable(){return clubSnapshot?.flatTable===true&&isMahjongGame(socialGame);}
  function isFloorPoker(){return socialFloor!=null&&socialGame==='poker'&&(clubSnapshot?.basePoker===false||socialFloor>1);}
  let poolUi = null;
  function carryingCue(){return clubSnapshot?.holdingCue===true;}
  function playingPoolWithCue(){return socialGame==='pool'&&carryingCue()&&clubSnapshot.cueFloor===socialFloor;}
  function isClubMahjongSeated(){
    return !isFlatClubTable()&&clubSeated&&isMahjongGame(socialGame);
  }
  function acceptsFogView(view,floor,seated,uid){
    return floor>0&&view.floorId===floor&&Number.isInteger(view.selfSeat)&&
      (seated?view.selfSeat>=0&&view.selfSeat<9&&!!uid&&view.seats?.[view.selfSeat]?.uid===uid:view.selfSeat===-1);
  }
  function fogSceneView(view){
    if(!view)return null;
    return {selfSeat:view.selfSeat,phase:view.phase,round:view.round,paused:view.paused,referenceTitle:view.reference?window.HoldLabReference.parse(view.reference).script?.title:undefined,seats:(view.seats||[]).map(seat=>seat?{
      uid:seat.uid,name:seat.name,avatar:seat.avatar,bot:seat.bot,connected:seat.connected,alive:view.phase==='waiting'||seat.alive,
      away:seat.away||(seat.uid!=null&&seat.connected===false)
    }:null)};
  }
  function fogConfig(changes,version=fogView){
    if(socialGame!=='fogbell'||!socialFloor||liftTravelling||!fogView?.canManage||
      version?.roundId!==fogView.roundId||version?.revision!==fogView.revision)return false;
    return sendWs({...changes,type:protocol.CLIENT_MSG.FOG_CONFIG,floorId:socialFloor,
      roundId:version.roundId,revision:version.revision});
  }
  const fogStand=$('btn-fog-stand');
  const fogPanelToggle=$('btn-fog-panel'),fogSidebar=$('fogbell-sidebar');
  function setFogPanel(open){
    if(open===!fogSidebar.hidden)return;
    fogSidebar.hidden=!open;
    el.tableScreen.classList.toggle('fog-panel-open',open);
    if(open){stopWalkingInput();releaseWalkPointerLock();}
    resize3D();
  }
  function syncFogStand(){
    fogStand.hidden=socialGame!=='fogbell'||!clubSeated||!socialFloor;
    const blocked=!['waiting','finished'].includes(fogView?.phase);
    fogStand.disabled=blocked||liftTravelling||!isWsOpen();
    fogStand.title=blocked?'本局结束后可以离座':'起身回到房间';
  }
  fogStand.onclick=()=>{
    syncFogStand();
    if(fogStand.hidden||fogStand.disabled||fogView?.selfSeat<0)return;
    sendWs({type:protocol.CLIENT_MSG.FOG_ACTION,floorId:socialFloor,kind:'stand',
      roundId:fogView.roundId,revision:fogView.revision});
  };
  function syncFloorScene(){
    if(!socialFloor)return;
    if (!state.scene3dReady || isFlatClubTable()) return;
    const id=socialFloor||1;
    const fog=socialGame==='fogbell';
    state.scene3d.setClubFloor(id,fog?fogSceneView(fogView):mahjongView,socialGame,floorNumber(id),
      {seated:fog?clubSeated:isClubMahjongSeated()});
  }
  function updatePoolButtons(){
    const active=playingPoolWithCue() && mahjongView?.canManage && mahjongView.phase==='playing';
    $('pool-pause').hidden=!active;
    const waiting=mahjongView?.paused&&mahjongView.waitReason;
    $('pool-pause').disabled=!!waiting;
    $('pool-pause').textContent=waiting||(mahjongView?.paused?'继续本局':'暂停本局');
  }
  $('pool-pause').onclick=()=>sendWs({type:protocol.CLIENT_MSG.MAHJONG_CONFIG,paused:!mahjongView?.paused});


  function setSocialFloor(floor, seated = false, game = 'poker') {
    const overlay=$('mahjong-floor'),stage=$('pool-stage'),fogRoot=$('fogbell-floor');
    const changed=socialFloor!==floor||socialGame!==game;
    const flat=!!floor&&clubSnapshot?.flatTable===true&&isMahjongGame(game);
    const playMahjong=flat||seated&&isMahjongGame(game);
    const playFog=!!floor&&game==='fogbell';
    const held=game==='pool'&&carryingCue()&&clubSnapshot.cueFloor===floor;
    if (playMahjong) $('mj-floor-number').textContent=protocol.CLUB_GAMES[game].label+(flat?'':' · '+floorNumber(floor)+'F');
    if (!floor) {
      if ($('room-settings').open) $('room-settings').close();
      finishRename('');
    }
    if (floor&&!changed&&clubSeated===seated&&stage.hidden===!held&&overlay.hidden===!playMahjong&&overlay.classList.contains('direct-table')===flat) {
      syncFloorScene();return;
    }
    const epoch=++renderFloorEpoch;
    if (poolUi) {state.scene3d?.setPoolController(null);poolUi.close();poolUi=null;}
    mahjongUi?.close();mahjongUi=null;
    if(fogUi){fogUi.destroy();fogUi=null;}
    setFogPanel(false);
    fogPanelToggle.hidden=!playFog;
    fogView=null;
    if ($('mj-end-confirm').open) $('mj-end-confirm').close('cancel');
    // Picking up a cue changes only the tools in the walker's hands.
    if (changed||game!=='pool') {
      stopWalkingInput();clearPeek();
      if (!liftTravelling) {
        if(playMahjong||playFog&&seated||!floor)releaseWalkPointerLock();
        walkYaw=null;
      }
    }
    if (changed) {
      if($('table-options').open)$('table-options').close();
      clearPeek();
      state.walkFrame=null;voice.changeFloor(floor);state.view=null;state.pending=false;state.lastTurnKey=null;
      if(worldPanel.open)worldPanel.close();
    }
    if (changed||clubSeated!==seated) mahjongView=null;
    socialFloor=floor;socialGame=game;clubSeated=seated;
    syncFogStand();
    stage.hidden=!held;overlay.hidden=!playMahjong;
    if(fogRoot){fogRoot.hidden=!playFog;fogRoot.dataset.seated=String(playFog&&seated);}
    el.tableScreen.classList.toggle('fogbell-room',playFog);
    if(playFog){
      el.btnStandUp.hidden=el.btnPauseToggle.hidden=el.waitingCta.hidden=el.rebuyCta.hidden=true;
      $('btn-sng-withdraw').hidden=true;
      el.turnLimitWrap.hidden=el.dealerPickerWrap.hidden=true;
      $('btn-table-options').hidden=true;
    }
    overlay.classList.toggle('direct-table',flat);
    overlay.classList.toggle('mj-immersive',playMahjong&&!flat);
    el.tableScreen.classList.toggle('club-upstairs',game!=='poker');
    el.tableScreen.classList.toggle('pool-room',game==='pool');
    el.tableScreen.classList.toggle('holding-cue',held);
    el.tableScreen.classList.toggle('mahjong-seated',isClubMahjongSeated());
    el.tableScreen.inert=playMahjong;
    const connection=[el.connText,el.connPing,el.btnReconnect];
    if(playMahjong)$('mj-connection-anchor').before(...connection);
    else if(el.connText.parentElement!==el.connBar)el.connBar.prepend(...connection);
    updatePoolButtons();
    if (!floor) {liftTravelling=false;clubSnapshot=null;return;}
    if (flat) {
      el.lobby.classList.add('hidden');el.tableScreen.classList.add('hidden');dispose3D();
    } else {
      if(el.tableScreen.classList.contains('hidden'))showScreen('table');
      if(!state.scene3dReady)ensure3DInitialized();
      syncFloorScene();
      if(game==='poker'&&state.view)sync3DView(state.view);
      if(game!=='pool'||changed)resize3D();
    }
    renderWalkHud();
    if(playFog){
      if(!fogRoot||!window.HoldLabFogbell?.mount){showToast('血染钟楼界面未能载入');return;}
      const retained=()=>epoch===renderFloorEpoch&&socialGame==='fogbell'&&socialFloor===floor&&!liftTravelling;
      const configure=(changes,version)=>retained()&&fogConfig(changes,version);
      const action=payload=>retained()&&clubSeated&&sendWs({...payload,type:protocol.CLIENT_MSG.FOG_ACTION,floorId:floor});
      fogUi=window.HoldLabFogbell.mount({root:fogRoot,send:action,notify:showToast,
        panelToggle:fogPanelToggle,panelHost:fogSidebar,onPanelChange:setFogPanel,
        onReference:(changes,version)=>configure(changes,version),
        onConfigure:(script,version)=>configure({config:{script}},version),onStart:version=>configure({start:true},version),
        onStand:version=>action({...version,kind:'stand'}),onPause:(paused,version)=>configure({paused},version),
        onEnd:version=>configure({end:true},version)});
      return;
    }
    if(!playMahjong&&!held)return;
    if(playMahjong){
      $('btn-poker-floor').hidden=flat;
      overlay.setAttribute('aria-label',protocol.CLUB_GAMES[game].label);
      $('mj-yaku').hidden=game!=='riichi';
      $('mj-desk').hidden=$('mj-pause').hidden=$('mj-end').hidden=true;
    }
    import('../games/client.js').then(registry=>registry.load[game]()).then(({mount})=>{
      if(epoch!==renderFloorEpoch)return;
      const send=payload=>epoch===renderFloorEpoch&&sendWs({type:held?protocol.CLIENT_MSG.POOL_ACTION:protocol.CLIENT_MSG.MAHJONG_ACTION,floorId:floor,...payload});
      if(held){
        poolUi=mount(send,{stage,mouseSensitivity:()=>window.HoldLabSettings?.sensitivity??1});
        state.scene3d?.setPoolController(poolUi);
        if(mahjongView)poolUi.update(mahjongView);
        if(state.walkFrame)poolUi.updateWalk(state.walkFrame);
        syncClubInput();
      }else{
        mahjongUi=mount(send,openFloorTablePanel,{direct:flat,floorId:floor,floorNumber:()=>floorNumber(floor),game,clubScene:window.HoldLab3D});
        if(mahjongView)mahjongUi.update(mahjongView);
      }
    }).catch(err=>{if(epoch===renderFloorEpoch)showToast('游戏画面加载失败：'+err.message);});
  }
  $('btn-poker-floor').addEventListener('click', () => {
    if(isFlatClubTable())return;
    if(socialGame==='pool')return;
    if (mahjongView?.phase==='playing'&&!mahjongView.paused) {
      if(mahjongView.canManage)openMahjongConfirm('stand');
      else showToast('请先请房主或桌主暂停，再离座。');
      return;
    }
    sendWs({type:protocol.CLIENT_MSG.MAHJONG_SEAT,stand:true});
  });
  let mahjongConfirm=null;
  const mahjongDialog=$('mj-end-confirm');
  function openMahjongConfirm(action){
    const view=mahjongView;
    if(!view?.canManage||view.phase!=='playing'||mahjongDialog.open||liftTravelling)return;
    if(worldPanel.open)worldPanel.close();
    mahjongConfirm={action,floor:socialFloor,roundId:view.roundId};
    const end=action==='end';
    $('mj-confirm-title').textContent=end?'结束当前对局？':'暂停并离座？';
    $('mj-confirm-message').textContent=end?'本局立即结束，未完成的小局不结算。房间、桌规及当前在座玩家保留。':'本局会暂停，座位保留，回到原座可以继续。';
    $('mj-confirm-apply').classList.toggle('danger',end);
    $('mj-confirm-apply').textContent=end?'确认结束':'暂停并离座';
    mahjongDialog.returnValue='cancel';mahjongDialog.showModal();
  }
  $('mj-end').onclick=()=>openMahjongConfirm('end');
  mahjongDialog.querySelector('form').addEventListener('submit',event=>{
    event.preventDefault();
    const confirmed=event.submitter?.value==='confirm';
    const pending=mahjongConfirm;mahjongConfirm=null;
    mahjongDialog.close(confirmed?'confirm':'cancel');
    const view=mahjongView;
    if(!confirmed||!pending||view?.phase!=='playing'||!view.canManage||
      socialFloor!==pending.floor||view.roundId!==pending.roundId)return;
    if(pending.action==='end')sendWs({type:protocol.CLIENT_MSG.MAHJONG_CONFIG,end:true,roundId:view.roundId,revision:view.revision});
    else sendWs({type:protocol.CLIENT_MSG.MAHJONG_SEAT,stand:true,pauseFirst:true});
  });
  mahjongDialog.addEventListener('close',()=>{
    if(mahjongDialog.open)return;
    mahjongConfirm=null;
    if(socialGame==='pool')syncClubInput();
  });
  $('mj-leave').addEventListener('click',()=>setLeaveConfirmOpen(true));

  function worldButton(text, onclick) {
    const b=document.createElement('button'); b.type='button'; b.className='btn small champagne'; b.textContent=text; b.onclick=onclick; return b;
  }
  function poolTerminalControls(body,mode,difficulty,view,send){
    const hint=document.createElement('p');hint.setAttribute('role','status');
    const buttons=document.createElement('div');buttons.className='floor-desk-actions';
    let saving=null;
    const selection=()=>mode.value==='ai'?{mode:'ai',difficulty:difficulty.value}:{mode:mode.value};
    const same=(a,b)=>a?.mode===b.mode&&(b.mode!=='ai'||a.difficulty===b.difficulty);
    function configure(start){
      const {roundId,revision}=mahjongView;
      const payload={type:protocol.CLIENT_MSG.MAHJONG_CONFIG,config:selection(),roundId,revision,
        ...(start?{start:true}:{}),...(playingPoolWithCue()?{heldPool:true,confirmRestart:false}:{})};
      if(!sendWs(payload))return;
      if(start){worldPanel.close();return;}
      saving=selection();hint.textContent='正在保存…';
    }
    const save=worldButton('保存设置',()=>configure(false));
    save.className='btn small ghost';
    function refresh(){
      const current=mahjongView, playing=current.phase==='playing';
      const humans=current.seats.filter(s=>s.uid&&!s.isAI).length;
      const paired=humans>1;
      if(paired&&mode.value!=='duel'){mode.value='duel';mode.onchange();}
      mode.disabled=playing||paired||!current.canManage;
      difficulty.parentElement.hidden=mode.value!=='ai';
      difficulty.disabled=mode.disabled||mode.value!=='ai';
      const changed=!same(selection(),current.config);
      save.disabled=mode.disabled||!changed;
      buttons.replaceChildren();
      if(playing){
        const pause=worldButton(current.paused?'继续比赛':'暂停比赛',()=>send({paused:!current.paused}));
        pause.disabled=!!(current.paused&&current.waitReason);
        const end=worldButton('结束比赛',()=>openMahjongConfirm('end'));end.classList.add('danger');
        buttons.append(pause,end);hint.textContent=current.waitReason||'结束比赛后可以切换模式，球杆留在手中。';
      }else{
        const local=state.conn?.clubPractice||state.conn?.practiceMahjong||current.localDuel;
        const required=mode.value!=='duel'||local?1:2;
        const ready=humans===required&&!current.waitReason&&current.canManage;
        const start=worldButton(changed?'保存并开始比赛':current.phase==='finished'?'再来一局':'开始比赛',()=>{
          if(changed)return configure(true);
          if(sendWs({type:protocol.CLIENT_MSG.POOL_ACTION,action:'start',roundId:current.roundId,revision:current.revision}))worldPanel.close();
        });
        start.disabled=!ready;
        buttons.append(save,start);
        hint.textContent=current.waitReason||(!ready?'请先到左侧杆架取杆，当前模式需要 '+required+' 位持杆玩家。':
          changed?'开始比赛时将同时保存所选模式。':'已准备好，可以开始比赛。');
      }
    }
    let revision=view.revision, ready=view.canStart;
    worldPanelState.updatePool=next=>{
      if(!next.canManage){worldPanel.close();return;}
      if(revision!==next.revision||ready!==next.canStart||same(saving,next.config)){
        revision=next.revision;ready=next.canStart;
        const confirmed=same(saving,next.config);
        if(confirmed||next.phase!=='waiting'){
          mode.value=next.config.mode;difficulty.value=next.config.difficulty||'normal';mode.onchange();
        }
        refresh();
        if(confirmed){saving=null;hint.textContent='模式已保存。'+hint.textContent;}
      }
    };
    mode.addEventListener('change',refresh);difficulty.addEventListener('change',refresh);
    refresh();body.append(hint,buttons);
  }
  function renderWorldPanel() {
    if(!worldPanelState)return;
    const body=$('world-panel-body');
    if(socialGame!=='poker'&&body.contains($('poker-desk-settings')))$('new-game-options').before($('poker-desk-settings'));
    if(socialGame==='empty'){
      $('world-panel-title').textContent='为本层选择游戏';
      const choices=Object.entries(protocol.CLUB_GAMES).map(([game,info])=>worldButton(info.label,()=>{
        if(sendWs({type:protocol.CLIENT_MSG.FLOOR_ASSIGN,game}))worldPanel.close();
      }));
      body.replaceChildren(...choices);return;
    }
    if(socialGame==='poker')return;
    if(socialGame==='fogbell'){
      renderFogPanel(body);
      return;
    }
    const view=mahjongView;if(!view)return;
    if(socialGame==='pool'||socialGame==='shanghai'){
      const pool=socialGame==='pool', local=!!state.conn?.practiceMahjong, playing=view.phase==='playing';
      $('world-panel-title').textContent=protocol.CLUB_GAMES[socialGame].label+' · 本桌设置';
      const send=props=>{sendWs({type:protocol.CLIENT_MSG.MAHJONG_CONFIG,...props});worldPanel.close();};
      const fields=document.createElement('div');fields.className='floor-settings-grid';
      const select=(label,options,value)=>{
        const row=document.createElement('label'),input=document.createElement('select');
        for(const [k,name] of Object.entries(options))input.add(new Option(name,k));
        input.value=String(value);input.disabled=playing;row.append(label,input);fields.append(row);return input;
      };
      const mode=pool?select('模式',{solo:'单人清台',ai:'AI 对战',duel:local||state.conn?.clubPractice?'双人同机':'双人联机'},view.config.mode)
        :select('打法',{qiao:'敲麻',qing:'清混碰'},view.config.variant);
      const difficulty=pool&&select('AI 难度',{easy:'简单',normal:'普通',hard:'困难'},view.config.difficulty||'normal');
      const clock=!pool&&select('思考时间',Object.fromEntries(Object.entries(protocol.RIICHI_CLOCKS).map(([id,v])=>[id,v.label])),view.config.clock);
      const ai=!pool&&!local&&select('电脑补位',{0:'不补位',1:'最多 1 名',2:'最多 2 名',3:'最多 3 名'},view.config.ai);
      const info=document.createElement('p');info.className='club-rule-note';
      mode.onchange=()=>{
        info.textContent=pool?(mode.value!=='solo'?(mode.value==='ai'?'AI 对战 · 你先开球。':'双人黑八 · ')+'首次合法进球后分为全色球和双色球。打完本组再进黑八，犯规送对手自由球，违规进黑八判负。':'单人清台 · 先打完所有彩球再进黑八。母球落袋或提前打进黑八时自动复位。')
          :(mode.value==='qiao'?'敲麻 · 春夏秋冬、梅兰竹菊亮出并从牌尾补牌，中发白是字牌。通常先敲再胡，敲后锁手，点炮胡至少一花，底花 1，20 分一勒。':'清混碰 · 八张花牌亮出后从牌尾补。不用敲，以清一色、混一色、碰碰胡等大牌为目标。底花 2，10 分一勒。');
      };
      mode.onchange();body.replaceChildren(fields,info);
      if(pool){poolTerminalControls(body,mode,difficulty,view,send);return;}
      if(!playing)body.append(worldButton('保存设置',()=>send({config:pool?{mode:mode.value}:{variant:mode.value,clock:clock.value,ai:local?3:Number(ai.value)}})));
      else{
        if(!clubSeated)body.append(worldButton(view.paused?'继续本局':'暂停本局',()=>send({paused:!view.paused})));
        body.append(worldButton('结束游戏',()=>openMahjongConfirm('end')));
      }
      return;
    }
    $('world-panel-title').textContent='日本麻将 · 本桌设置';
    const playing=view.phase==='playing', controls=document.createElement('div');
    const rules=window.MahjongRules.create(controls,view.config,{clocks:protocol.RIICHI_CLOCKS,disabled:playing,showAI:!state.conn?.practiceMahjong});
    const info=document.createElement('p');info.className='hint';info.textContent=playing?'请结束本局后调整规则。':'储备时间由本局所有行动共用，耗尽后自动摸切或跳过响应。';
    body.replaceChildren(controls,info);
    const send=(props)=>{sendWs({type:protocol.CLIENT_MSG.MAHJONG_CONFIG,floorId:socialFloor,...props});worldPanel.close();};
    if(!playing)body.append(worldButton('保存牌桌设置',()=>{
      const config=rules.read();
      if(config!==null)send({config});
    }));
    if(playing){
      if(!clubSeated)body.append(worldButton(view.paused?'继续本局':'暂停本局',()=>send({paused:!view.paused})));
      body.append(worldButton('结束游戏',()=>openMahjongConfirm('end')));
    }
  }
  function renderFogPanel(body){
    $('world-panel-title').textContent='血染钟楼';
    const view=fogView;
    const note=createEl('p','club-rule-note',view?.phase==='waiting'?'从操作面板启动系统说书人。可直接使用暗流涌动，也可在本地编辑或导入名单。':view?.config?.script?.title||'系统说书人 · 5 至 9 人');
    body.replaceChildren(note);
    if(!view){
      body.append(createEl('p','hint','正在等待本桌状态。'));
      return;
    }
    if(!view.canManage){body.append(createEl('p','hint','只有房主或桌主可以修改本桌。'));return;}
    const active=['night','day','vote'].includes(view.phase);
    const controls=createEl('div','floor-desk-actions');
    const send=changes=>{if(fogConfig(changes,view))worldPanel.close();};
    if(view.phase==='waiting'){
      controls.append(worldButton('剧本与百科',()=>{
        worldPanel.close();fogUi?.openLibrary();
      }));
      controls.prepend(worldButton('打开操作面板',()=>{worldPanel.close();fogUi?.show();}));
      if(view.reference)note.textContent='已载入 '+window.HoldLabReference.parse(view.reference).script.title+' · 在操作面板中选择人数并开局。';
      body.append(controls);return;
    }
    if(!active){
      if(view.phase==='finished'){
        if(view.narration&&view.reference)controls.append(worldButton('再开一局',()=>send({narration:view.narration})));
        controls.append(worldButton('返回等待',()=>send({end:true})));
      }
    }else{
      const pause=worldButton(view.paused?'继续对局':'暂停对局',()=>send({paused:!view.paused}));
      pause.disabled=!!(view.paused&&view.waitReason);
      if(pause.disabled)body.append(createEl('p','hint',view.waitReason));
      const end=worldButton('结束对局',()=>{
        const confirmation=createEl('div','floor-desk-actions');
        confirmation.append(createEl('span','hint','结束本局并返回等待？当前进度将清空。'),
          worldButton('取消',()=>renderFogPanel(body)),worldButton('确认结束',()=>send({end:true})));
        controls.replaceChildren(confirmation);confirmation.querySelector('button')?.focus();
      });
      end.classList.add('danger');controls.append(pause,end);
    }
    body.append(controls);
  }
  function openFloorTablePanel() {
    stopWalkingInput();releaseWalkPointerLock();worldPanelState={panel:'table',floor:socialFloor,game:socialGame};renderWorldPanel();
    if(!worldPanel.open)worldPanel.showModal();
    syncClubInput();
  }
  let liftFocus=null,liftPitch=0,liftSentAt=-Infinity,liftClickConsumed=false,liftAimFrame=0;
  let liftCallNotice=null;
  let activeLiftAim=null,liftTarget=0,liftPending=0,liftAimTime=null,liftCursor=null;
  function clearLiftLook(){
    liftPending=0;liftTarget=liftPitch;liftAimTime=null;liftCursor=null;
  }
  const liftCanOpen = cabin => cabin?.here !== false && cabin?.phase === 'open';
  const liftCanCall = cabin => ['idle','away'].includes(cabin?.phase);
  function callLiftIndex(){
    const f=state.walkFrame,i=f?.nearLift;
    return !liftTravelling&&isWalking()&&i!=null&&f.atLiftCall&&liftCanCall(f.lifts?.[i])?i:null;
  }
  const liftReticle=$('lift-reticle'),liftHint=$('lift-hint');
  function liftIndex(){
    const f=state.walkFrame,i=f?.nearLift;
    if(liftTravelling||!isWalking()||i==null)return null;
    return f.atKeypad&&liftCanOpen(f.lifts?.[i])?i:null;
  }
  function refreshLiftControls(){
    const lift=liftIndex();
    if(lift!==activeLiftAim){
      activeLiftAim=lift;liftFocus=null;liftPitch=0;clearLiftLook();
    }
    if(lift!=null&&!liftAimFrame)liftAimFrame=requestAnimationFrame(updateLiftAim);
    liftReticle.hidden=lift==null||!canControlWalker();
    liftReticle.classList.toggle('targeted',liftFocus!=null);
    const dest=clubSnapshot?.floors.find(f=>f.id===liftFocus);
    const call=callLiftIndex();
    const called=lift!=null?false:liftCallNotice?.floor===socialFloor&&liftCallNotice.index===state.walkFrame?.nearLift&&state.walkFrame?.lifts?.[liftCallNotice.index]?.phase==='open';
    const nearbyCabin=state.walkFrame?.lifts?.[state.walkFrame?.nearLift];
    const hint=call!=null&&nearbyCabin?.here===false&&nearbyCabin.carFloorNumber!=null?
      '电梯当前在 '+nearbyCabin.carFloorNumber+'F · 按 E 呼叫':
      state.walkFrame?.atLiftCall&&['moving','closing'].includes(nearbyCabin?.phase)?'电梯运行中，请稍候。':call!=null?'E  ·  呼叫电梯':called?'已呼叫电梯':liftFocus==='add'?'E  ·  新建楼层':dest?`E  ·  前往 ${dest.number??dest.id}F · ${dest.label} · ${floorSummary(dest, false)}`:'';
    liftHint.classList.toggle('inside-lift',lift!=null);
    liftHint.hidden=!canControlWalker()||!hint;
    if(hint&&liftHint.textContent!==hint)liftHint.textContent=hint;
    state.scene3d?.setLiftControls?.({lift:lift??call,atCall:call!=null,focus:call!=null?'call':liftFocus,pitch:liftPitch,floors:clubSnapshot?.floors});
  }
  function updateLiftAim(now){
    liftAimFrame=0;
    const lift=liftIndex(),locked=hasWalkPointerLock(),canAim=canControlWalker();
    if(lift!=null&&lift===activeLiftAim&&canAim){
      if(locked&&!walkLockNeedsClick&&!walkUnlockPending){
        const next=logic.stepLiftLook(liftPitch,liftTarget,liftPending,liftAimTime==null?1000/60:now-liftAimTime);
        liftPitch=next.pitch;liftTarget=next.target;liftPending=0;liftAimTime=now;
      }
      const cursor=locked?null:liftCursor;
      liftFocus=cursor||locked?hitLiftKey(cursor):null;
    }else{clearLiftLook();liftFocus=null;}
    refreshLiftControls();
  }
  function hitLiftKey(event){
    const lift=liftIndex();if(lift==null)return null;
    const r=el.scene3dMount.getBoundingClientRect();if(!r.width||!r.height)return null;
    const cursor=event&&!hasWalkPointerLock();
    if(cursor&&(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom))return null;
    const x=cursor?2*(event.clientX-r.left)/r.width-1:0;
    const y=cursor?1-2*(event.clientY-r.top)/r.height:0;
    return state.scene3d?.pickLiftKey?.(lift,x,y)??null;
  }
  function activateLiftKey(id){
    const lift=liftIndex();if(lift==null||id==null)return false;
    if(!state.walkFrame.atKeypad)return false;
    const choice=id==='add'&&clubSnapshot.floors.length<8?{create:true}:
      id!==socialFloor&&clubSnapshot.floors.some(f=>f.id===id)?{floor:id}:null;
    if(!choice)return false;
    if(performance.now()-liftSentAt<420)return true;
    liftSentAt=performance.now();stopWalkingInput();
    sendWs({type:protocol.CLIENT_MSG.LIFT_SELECT,lift,...choice});return true;
  }
  $('world-panel-close').onclick=()=>worldPanel.close();
  worldPanel.addEventListener('close',()=>{
    if(worldPanel.open)return;
    worldPanelState=null;
    const desk=$('poker-desk-settings');
    if(worldPanel.contains(desk))$('new-game-options').before(desk);
    syncClubInput();
  });
  function rulesEditor(prefix){
    const trigger=$(prefix+'-riichi-presentation').querySelector('button');
    let saved={ai:3,clock:'standard',length:'east',startPoints:25000,targetPoints:30000,bust:true,red:true,open:true};
    const panel=document.createElement('dialog');panel.className='club-panel mj-lobby-dialog';panel.id=prefix+'-mj-rules';
    panel.setAttribute('aria-label','麻将桌规');document.body.append(panel);
    trigger.onclick=()=>{
      const heading=document.createElement('h2'),body=document.createElement('div'),footer=document.createElement('footer');
      heading.textContent=prefix==='ai'?'练习桌规 · 三名电脑':'好友房间 · 日本麻将';
      const ui=window.MahjongRules.create(body,saved,{compact:true,clocks:protocol.RIICHI_CLOCKS,showAI:prefix==='create'});
      const cancel=worldButton('取消',()=>panel.close());
      const apply=worldButton('确定',()=>{
        const next=ui.read();if(!next)return;
        saved=next;
        const time=protocol.RIICHI_CLOCKS[next.clock];
        trigger.textContent=({east:'东风',single:'一局',south:'半庄'})[next.length]+' · '+(time.reserve?time.base+'+'+time.reserve+' 秒':time.label);
        panel.close();
      });
      cancel.classList.remove('champagne');footer.append(cancel,apply);
      panel.replaceChildren(heading,body,footer);panel.showModal();
    };
    return {read:()=>({...saved})};
  }
  const practiceRules=rulesEditor('ai'),friendRules=rulesEditor('create');
  function readGameRules(game,prefix){
    if(game==='shanghai')return {variant:$(prefix+'-variant').value,ai:prefix==='ai'?3:Number($('create-shanghai-ai').value),clock:$(prefix+'-shanghai-clock').value};
    if(game==='riichi')return (prefix==='ai'?practiceRules:friendRules).read();
  }
  async function startMahjongPractice() {
    const button=el.btnAiStart;
    if (button.disabled || el.btnJoin.disabled || el.btnCreate.disabled) return;
    const club=practiceGame==='empty';
    const mahjongConfig=club?undefined:readGameRules(practiceGame,'ai');if(!club&&!mahjongConfig)return;
    button.disabled=true;setLobbyError('');
    try {
      if (!window.holdlab?.createRoom) throw new Error('请在 Windows 客户端运行');
      const info = await window.holdlab.createRoom({ port: 0, walkEnabled: true, enableP2p: false, allowCoach: true, autoStart: false,
        startGame:practiceGame, ...(club?{clubPractice:true,aiCount:3}:{flatTable:true,practiceGame,mahjongConfig,aiCount:0}) });
      if (!info?.localUrl) throw new Error(info?.error || '无法创建练习桌');
      state.isHost = true; state.roomInfo = { ...info, enableP2p: false };
      state.welcome = null; state.view = null;
      connectWs({ wsUrl: info.localUrl, roomCode: info.roomCode, hostKey: info.hostKey,
        nickname: $('ai-nick').value.trim() || '牌手', avatar: $('ai-avatar').value, walkEnabled: true,
        practiceMahjong: !club, clubPractice:club });
    } catch (err) { setLobbyError(`启动练习失败：${err.message}`); }
    finally { button.disabled = false; }
  }
  let practiceGame='empty';
  function lobbyGame(prefix){return $(prefix+'-presentation').value==='walk'?'empty':$(prefix+'-game').value;}
  function syncLobbyGame(prefix){
    const game=lobbyGame(prefix),club=game==='empty';
    $(prefix+'-game-field').hidden=club;
    $(prefix+'-game').disabled=club;
    $(prefix+'-club-hint').hidden=!club;
    $(prefix+'-riichi-presentation').hidden=game!=='riichi';
    $(prefix+'-shanghai-options').hidden=game!=='shanghai';
    for(const input of $(prefix+'-shanghai-options').querySelectorAll('select'))input.disabled=game!=='shanghai';
    $(prefix+'-riichi-presentation').querySelector('button').disabled=game!=='riichi';
    if(prefix==='ai'){
      practiceGame=game;
      el.formAi.classList.toggle('riichi-practice',game!=='poker');
      el.formAi.noValidate=game!=='poker';
      el.btnAiStart.textContent=club?'进入练习会所':game!=='poker'?'开始'+protocol.CLUB_GAMES[game].label+'练习':$('ai-table-mode').value==='sng'?'开始 AI 锦标赛':'开始德扑练习';
    }else el.btnCreate.textContent=club?'创建并进入会所':'创建并进入牌桌';
  }
  for(const prefix of ['ai','create']){
    const clock=$(prefix+'-shanghai-clock');
    clock.replaceChildren(...Object.entries(protocol.RIICHI_CLOCKS).map(([key,v])=>new Option(v.label,key,key==='standard',key==='standard')));
    const select=$(prefix+'-game');
    select.replaceChildren(...['poker','riichi','shanghai'].map(game=>new Option(protocol.CLUB_GAMES[game].label,game)));
    select.addEventListener('change',()=>syncLobbyGame(prefix));
    $(prefix+'-presentation').addEventListener('change',()=>syncLobbyGame(prefix));
    syncLobbyGame(prefix);
  }

  function currentRoomCode() {
    const roomCode = state.roomInfo?.roomCode || state.welcome?.roomCode || state.conn?.roomCode || state.view?.roomCode;
    if (!roomCode) return '—';
    if (state.conn?.cloud) return roomCode;
    if (state.roomInfo?.shareCode) return state.roomInfo.shareCode;
    if (state.roomInfo?.p2p?.mode === 'eos' || state.conn?.transportMode === 'eos') return roomCode;
    // The port suffix distinguishes EasyTier/LAN even at the default port.
    let port = state.roomInfo?.port ?? state.conn?.p2p?.targetPort;
    if (port == null && URL.canParse(state.conn?.wsUrl)) {
      const url = new URL(state.conn.wsUrl);
      port = Number(url.port || (url.protocol === 'wss:' ? 443 : 80));
    }
    return protocol.formatRoomShareCode(roomCode, port, 'easytier');
  }

  let roomFloorSelection=null, renderedFloors='';
  const roomSettings=$('room-settings');
  const roomSaves=window.createRoomSaves(lobby=>{
    if(lobby)return {ownerUid:clientUid,targetCloud:cloudSelected('create')};
    if(!state.welcome||!isWsOpen()||!(clubSnapshot?.isHost??amRoomHost()))return null;
    if(state.conn?.cloud)return {cloud:true,ownerUid:state.welcome.clientUid,roomId:state.welcome.roomId,
      roomCode:state.welcome.roomCode,playerToken:state.welcome.playerToken};
    if(!state.roomInfo)return null;
    return {ownerUid:state.welcome.clientUid,roomId:state.welcome.roomId,
      playerToken:state.welcome.playerToken,hostKey:state.roomInfo.hostKey};
  },info=>{
    returnToLobby();
    if(info.cloud){
      state.isHost=true;
      setJoinStatus('正在恢复云端房间…',true,true);
      connectWs({...info,wsUrl:cloudRoom.normalizeAddress(info.wsUrl)});
      return;
    }
    state.roomInfo=info;state.isHost=true;state.dealerAvatar=info.dealerAvatar||DEALER_LIST[0].id;
    connectWs({wsUrl:info.localUrl,roomCode:info.roomCode,hostKey:info.hostKey,playerToken:info.playerToken,
      nickname:info.nickname,avatar:info.avatar,walkEnabled:info.walkEnabled,practiceMahjong:info.practiceMahjong,
      clubPractice:info.clubPractice,flatTable:info.flatTable,fromSave:true});
  });
  function selectFloorToDelete(floor, trigger=null){
    roomFloorSelection=floor?{floor,trigger}:null;
    $('room-floor-confirm').hidden=!floor;
    if(floor){
      $('room-floor-question').textContent=`永久删除 ${floor.number??floor.id}F · ${floor.label}？该层牌桌记录不会保留。`;
      $('room-floor-cancel').focus();
    }
  }
  $('room-floor-cancel').onclick=()=>{
    const trigger=roomFloorSelection?.trigger;selectFloorToDelete(null);trigger?.focus();
  };
  $('room-floor-delete').onclick=()=>{
    const floor=roomFloorSelection?.floor;
    if(floor&&sendWs({type:protocol.CLIENT_MSG.FLOOR_DELETE,targetFloor:floor.id,instance:floor.instance})){
      selectFloorToDelete(null);$('close-room').focus();
    }
  };
  roomSettings.addEventListener('close',()=>{
    selectFloorToDelete(null);$('room-floor-status').hidden=true;
  });
  function renderRoomFloors(){
    const visible=!!clubSnapshot?.canManageFloors;
    $('room-floors').hidden=!visible;
    const floors=visible?clubSnapshot.floors:[];
    const active=isWsOpen()&&!liftTravelling;
    const signature=JSON.stringify([active,floors.map(f=>[f.id,f.instance,f.number,f.label,f.people,f.occupied,f.capacity,f.phase,f.paused,f.deleteBlocked])]);
    if(signature===renderedFloors)return;
    renderedFloors=signature;
    const focusedId=document.activeElement?.dataset.floorDelete;
    const target=roomFloorSelection?.floor;
    if(target&&(!active||!floors.some(f=>f.instance===target.instance&&!f.deleteBlocked))){
      selectFloorToDelete(null);if(roomSettings.open)$('close-room').focus();
    }
    $('room-floor-list').replaceChildren(...floors.map(f=>{
      const li=document.createElement('li'), name=document.createElement('span');
      name.textContent=`${f.number??f.id}F · ${f.label} · ${floorSummary(f)}`;
      li.append(name);
      if(f.deleteBlocked){const hint=document.createElement('small');hint.textContent=f.deleteBlocked;li.append(hint);}
      else {
        const button=worldButton('删除',()=>selectFloorToDelete(f,button));
        button.className='btn small ghost';button.dataset.floorDelete=f.id;button.disabled=!active;
        button.setAttribute('aria-label',`删除 ${f.number??f.id}F · ${f.label}`);li.append(button);
      }
      return li;
    }));
    if(focusedId&&roomSettings.open)($('room-floor-list').querySelector(`[data-floor-delete="${focusedId}"]`)||$('close-room')).focus();
  }
  function updateRoomSettings(){
    roomSaves.refresh();
    renderRoomFloors();
    el.roomCode.textContent=currentRoomCode();el.btnCopyRoomCode.disabled=el.roomCode.textContent==='—';
    $('cloud-invite').hidden = !state.conn?.cloud;
    renderNetworkMode();
    renderWalkRules(clubSnapshot||state.view,clubSnapshot?.isHost??amRoomHost(),isWsOpen());
    const b=$('btn-table-options');
    const awaitingTable=socialGame==='poker'&&!state.view||socialGame==='fogbell'&&!fogView;
    const canManage=socialGame==='fogbell'?fogView?.canManage:(clubSnapshot?.canManageTable??amRoomHost());
    b.hidden=socialGame==='pool'||awaitingTable||!canManage;b.disabled=awaitingTable||liftTravelling||!isWsOpen();
    b.textContent=socialGame==='empty'?'指定本层游戏':'牌桌设置';
  }
  document.querySelectorAll('[data-room-settings]').forEach(button=>button.addEventListener('click',()=>{
    if(liftTravelling)return;
    stopWalkingInput();releaseWalkPointerLock();updateRoomSettings();roomSaves.open(false);roomSettings.showModal();
  }));
  $('close-room').onclick=()=>$('room-settings').close();
  $('room-settings').addEventListener('close',()=>syncWalkPointerLock());
  function renderNetworkMode() {
    let text = '局域网直连';
    let error = '';
    const hostP2p = state.roomInfo?.p2p;
    if (!isWsOpen() && state.welcome) {
      text = '连接已断开';
    } else if (!state.welcome) {
      text = '连接中';
    } else if (state.conn?.cloud) {
      text = '云端房间';
    } else if (state.conn?.p2p && state.conn.transportMode !== 'lan') {
      text = state.conn.transportMode === 'eos' ? 'Epic EOS' : 'EasyTier 跨网';
    } else if (state.isHost && state.roomInfo?.enableP2p === false) {
      text = '仅局域网（同网输房间号加入）';
    } else if (state.isHost && hostP2p) {
      const live = state.p2pStatus;
      const status = live?.role === 'host' && live.roomCode === state.roomInfo.roomCode ? live : hostP2p;
      if (status.state === 'error' || status.ok === false) {
        text = '跨网直连异常';
        error = status.error || '';
      } else if (status.state === 'ready') {
        text = status.mode === 'eos' ? 'Epic EOS 已就绪' : '跨网直连已就绪';
      } else {
        text = '跨网直连（组网中…）';
      }
    }
    el.networkMode.textContent = text;
    el.networkMode.title = error;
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

  function turnTimeLimit(view) {
    return view?.turnTimeLimitSec ?? view?.config?.turnTimeLimitSec ?? 0;
  }

  function hasTurnCountdown(view) {
    return isWsOpen() && !view?.paused && turnTimeLimit(view) > 0 && Number.isFinite(view.turnDeadlineMs) &&
      view.turnDeadlineMs > 0 && view.actingSeat != null && BETTING_PHASES.has(view.phase);
  }

  function stopTurnCountdown() {
    clearInterval(state.countdownInterval);
    state.countdownInterval = null;
    el.turnCountdown.hidden = true;
    if (state.seatCountdown) state.seatCountdown.hidden = true;
  }

  function updateTurnCountdown() {
    const view = state.view;
    if (!hasTurnCountdown(view)) {
      stopTurnCountdown();
      return;
    }
    const remaining = Math.max(0, view.turnDeadlineMs - Date.now());
    const progress = Math.min(100, remaining / (turnTimeLimit(view) * 10));
    const label = `⏱ ${Math.ceil(remaining / 1000)}s`;
    el.turnCountdown.hidden = view.viewerSeat !== view.actingSeat;
    for (const badge of [state.seatCountdown, el.turnCountdown]) {
      if (!badge || badge.hidden) continue;
      if (badge.firstElementChild.textContent !== label) badge.firstElementChild.textContent = label;
      badge.style.setProperty('--turn-progress', `${progress}%`);
      badge.classList.toggle('is-urgent', remaining <= 10000);
    }
  }

  function renderSeatCountdown(container, seat, view) {
    if (view.actingSeat !== seat.seatIndex || !hasTurnCountdown(view)) return;
    const badge = createEl('div', 'turn-countdown');
    const progress = createEl('span', 'turn-countdown-progress');
    progress.setAttribute('aria-hidden', 'true');
    badge.append(createEl('span', 'turn-countdown-label'), progress);
    container.appendChild(badge);
    state.seatCountdown = badge;
  }

  function betweenHands(view) {
    return view?.phase === protocol.PHASES.WAITING || view?.phase === protocol.PHASES.HAND_OVER;
  }

  function amRoomHost(view = state.view) {
    return Boolean(view?.isHost ?? (view?.seats?.[view.viewerSeat]?.isHost || state.isHost));
  }

  function canManageSeats(view) {
    return betweenHands(view) && (!view?.sng || view.sng.phase === 'waiting') && canAddAi(view);
  }

  function canRemoveAi(view, seat) {
    if (!seat?.isAI || seat.pendingRemoval || !isWsOpen() || state.hostHandoff) return false;
    return view.canRemoveAI ?? canManageSeats(view);
  }

  function requestAiRemoval(view, seat) {
    if (!canRemoveAi(view, seat)) return;
    const { seatIndex, aiId } = seat;
    const payload = { type: protocol.CLIENT_MSG.REMOVE_AI, seatIndex, aiId };
    if (view.sng?.phase !== 'running') return sendWs(payload);
    const modal = $('remove-ai-confirm');
    if (modal.open) return;
    const socket = state.ws, floor = socialFloor, hand = view.handId;
    $('remove-ai-name').textContent = `移除 ${seatIndex + 1} 号位的 ${seat.nickname}？`;
    $('remove-ai-detail').textContent = (betweenHands(view) ? '该 AI 将立即退赛。' : '该 AI 将在本手结算后退赛，本手照常进行。') +
      '若只剩一名参赛者，本场比赛将结束。';
    modal.returnValue = 'cancel';
    modal.addEventListener('close', () => {
      if (modal.returnValue !== 'remove') return;
      const current = state.view, target = current?.seats?.[seatIndex];
      if (socket !== state.ws || floor !== socialFloor || current?.sng?.phase !== 'running' || current.handId !== hand ||
          !aiId || target?.aiId !== aiId || !canRemoveAi(current, target)) {
        showToast('牌局或座位已变化，请重新选择。');
        return;
      }
      if (!sendWs(payload)) showToast('移除请求未发送，请检查连接。');
    }, { once: true });
    modal.showModal();
  }

  function canAddAi(view) {
    return (isFloorPoker()?view?.canManageTable:amRoomHost(view)) && !state.hostHandoff && isWsOpen() &&
      (view?.canAddAI ?? (!view?.sng || view.sng.phase === 'waiting'));
  }

  // ------------------------------------------------------------------ rendering
  function renderCard(cardStr, faceDown, winning = false) {
    if (faceDown || !cardStr) {
      const back = createEl('div', 'playing-card back', '');
      back.setAttribute('aria-label', '暗牌');
      return back;
    }
    const info = protocol.formatCard(cardStr);
    const cardEl = createEl('div', `playing-card ${info.color}`);
    if (winning) cardEl.classList.add('card-winning');
    cardEl.appendChild(createEl('span', 'card-rank', info.rank));
    cardEl.appendChild(createEl('span', 'card-suit', info.suitSymbol));
    cardEl.setAttribute('aria-label', info.display);
    return cardEl;
  }

  function seatStatusTagInfo(seat, view) {
    if (!seat) return null;
    if (seat.waitingForNextHand) return { text: seat.pendingRemoval ? '待移除' : '下手参赛', kind: 'check' };
    const action = logic.describeSeatAction(seat);
    const raw = String(seat.lastAction || '').trim();
    const isBetting = view?.phase && view.phase !== protocol.PHASES.WAITING && view.phase !== protocol.PHASES.HAND_OVER;
    if (seat.folded) return { text: '弃牌', kind: 'fold' };
    if (seat.allIn) return { text: '全下', kind: 'allin' };
    if (seat.lastActionType === 'blind' || raw.startsWith('小盲') || raw.startsWith('大盲')) {
      if (raw.startsWith('小盲') || seat.seatIndex === view?.sbSeat) return { text: '小盲', kind: 'sb' };
      if (raw.startsWith('大盲') || seat.seatIndex === view?.bbSeat) return { text: '大盲', kind: 'bb' };
      return { text: '盲注', kind: 'sb' };
    }
    if (seat.lastActionType === 'check' || raw === '过牌') {
      return isBetting ? { text: '过牌', kind: 'check' } : null;
    }
    if (action.type === 'raise') {
      return { text: action.isReRaise ? '再加注' : '加注', kind: action.isReRaise ? 'reraise' : 'raise' };
    }
    if (action.type === 'bet') return { text: '下注', kind: 'bet' };
    if (action.type === 'call') return { text: '跟注', kind: 'call' };
    return null;
  }

  function renderEquityBadge(container, seat, view, leadingEquity) {
    if (!view.allInRunout || !seat.inHand || seat.folded) return;
    const equity = view.allInEquities?.[seat.seatIndex];
    if (!Number.isFinite(equity?.equityPct)) return;
    const badge = createEl('span', 'seat-equity-badge allin-equity-badge', `胜率 ${equity.equityPct.toFixed(1)}%`);
    badge.classList.toggle('is-leading', equity.equityPct === leadingEquity);
    if (Number.isFinite(equity.winPct) && Number.isFinite(equity.tiePct)) {
      badge.title = `胜 ${equity.winPct.toFixed(1)}% · 平 ${equity.tiePct.toFixed(1)}%`;
    }
    container.appendChild(badge);
  }

  function renderSeatCard(seat, view, isMe, bestFive, leadingEquity) {
    const handOver = view?.phase === protocol.PHASES.HAND_OVER;
    const shownCards = seat.shownCards;
    const showFoldBadge = isMe && seat.folded && seat.holeCards?.length;
    const classes = ['seat-card'];
    if (isMe) classes.push('me');
    else classes.push('clickable', 'is-opponent');
    if (view && view.actingSeat === seat.seatIndex) classes.push('acting');
    if (seat.folded) classes.push('folded');
    if (shownCards) classes.push('has-shown-cards');
    const action = logic.describeSeatAction(seat);
    if (action.isAllIn) classes.push('allin');

    const card = createEl('div', classes.join(' '));
    if (!isMe) {
      card.title = '点击查看本桌统计或打标签';
      card.addEventListener('click', () => openTagModal(seat.seatIndex));
    }

    const nameLine = createEl('div', 'seat-name-line');
    const name = createEl('span', 'seat-name', seat.nickname || `座位 ${seat.seatIndex + 1}`);
    name.title = name.textContent;
    nameLine.appendChild(name);
    const rebuyBadge = createEl('span', 'seat-rebuy-badge', `买入×${(seat.rebuyCount ?? 0) + 1}`);
    if (Number.isFinite(seat.totalBuyIn)) rebuyBadge.title = `累计买入 ${seat.totalBuyIn}`;
    const portrait = createEl('div', 'seat-portrait');
    if (seat.isButton) {
      const dealer = createEl('span', 'dealer-dot', '庄');
      dealer.setAttribute('aria-label', '庄家');
      portrait.appendChild(dealer);
    }

    const topRow = createEl('div', 'seat-top-row');
    const stack = createEl('span', 'seat-stack', String(seat.stack));
    let stackBB;
    if (view.sng) {
      const bigBlinds = (seat.stack / view.config.bigBlind).toLocaleString(undefined, { maximumFractionDigits: 1 });
      stackBB = createEl('span', 'sng-stack-bb', `${bigBlinds} BB`);
    }
    stack.classList.toggle('long-stack', stack.textContent.length >= 5);
    const infoCol = createEl('div', 'seat-identity');
    const stackLine = createEl('div', 'seat-stack-line');
    stackLine.append(stack, stackBB || rebuyBadge);
    if (stackBB) stackLine.title = rebuyBadge.textContent;
    infoCol.append(nameLine, stackLine);
    topRow.append(portrait, infoCol);
    const statusTag = seatStatusTagInfo(seat, view);
    const statusBadge = statusTag ? createEl('span', `seat-status-tag kind-${statusTag.kind}`, statusTag.text) : null;

    if (statusBadge && !showFoldBadge) nameLine.appendChild(statusBadge);
    if (isMe) {
      const av = avatarInfo(seat.avatar, seat.seatIndex);
      const avCircle = createEl('div', 'avatar-circle', av.emoji);
      avCircle.setAttribute('aria-label', av.name);
      if (seat.isAI) {
        const difficulty = difficultyLabel(seat.aiDifficulty);
        nameLine.appendChild(createEl('span', 'tag ai', difficulty ? `${difficulty}AI` : 'AI'));
      }
      portrait.prepend(avCircle);

      const plaque = createEl('div', 'seat-identity my-plaque');
      plaque.title = '点击查看自身牌局数据';
      plaque.tabIndex = 0;
      plaque.setAttribute('role', 'button');
      plaque.setAttribute('aria-haspopup', 'dialog');
      const showStats = () => openTagModal(seat.seatIndex);
      plaque.addEventListener('click', showStats);
      plaque.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        showStats();
      });
      const metaRow = createEl('div', 'seat-meta-row');
      for (const tag of logic.describeSeatTags(seat)) {
        if (['online', 'allin', 'folded'].includes(tag.kind)) continue;
        metaRow.appendChild(createEl('span', `tag ${tag.kind}`, tag.kind === 'offline' ? '离线' : tag.text));
      }
      plaque.appendChild(topRow);
      if (metaRow.childElementCount) {
        if (!statusBadge && metaRow.childElementCount === 1) nameLine.appendChild(metaRow.firstElementChild);
        else portrait.appendChild(metaRow);
      }
      renderEquityBadge(plaque, seat, view, leadingEquity);
      renderSeatCountdown(plaque, seat, view);
      card.appendChild(plaque);
    } else {
      const av = avatarInfo(seat.avatar, seat.seatIndex);
      const canGift = canSendGiftTo(seat.seatIndex, view);
      const avatar = createEl(canGift ? 'button' : 'span', 'seat-avatar', av.emoji);
      if (canGift) {
        avatar.type = 'button';
        avatar.title = '';
        avatar.setAttribute('aria-label', `送礼给 ${seat.nickname || av.name}`);
        avatar.addEventListener('click', (event) => {
          event.stopPropagation();
          openGiftPicker(seat.seatIndex, avatar);
        });
      }
      portrait.prepend(avatar);
      const key = playerTagKey(seat);
      const saved = state.playerTags[key];
      const tagDef = saved && saved.tagId ? PLAYER_TAG_MAP.get(saved.tagId) : null;
      const tagBtn = createEl(
        'button',
        tagDef ? `player-tag-btn has-tag ptag-${tagDef.id}` : 'player-tag-btn',
        tagDef ? tagDef.label : '标签'
      );
      tagBtn.type = 'button';
      tagBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openTagModal(seat.seatIndex);
      });
      const metaRow = createEl('div', 'seat-meta-row');
      if (seat.connected === false) metaRow.appendChild(createEl('span', 'seat-offline', '离线'));
      if (tagDef) {
        tagBtn.title = tagDef.label + ' · 编辑玩家标签';
        portrait.appendChild(tagBtn);
      } else if (!statusBadge && !canManageSeats(view) && !canRemoveAi(view, seat)) nameLine.appendChild(tagBtn);
      else {
        tagBtn.textContent = '+';
        tagBtn.setAttribute('aria-label', '添加玩家标签');
        tagBtn.title = '添加玩家标签';
        portrait.appendChild(tagBtn);
      }

      if (canRemoveAi(view, seat)) {
        const remove = createEl('button', 'seat-remove-ai', '×');
        remove.type = 'button';
        remove.title = `移除 ${seat.nickname}`;
        remove.setAttribute('aria-label', remove.title);
        remove.addEventListener('click', (event) => {
          event.stopPropagation();
          requestAiRemoval(view, seat);
        });
        nameLine.appendChild(remove);
      }
      card.appendChild(topRow);
      if (metaRow.childElementCount) card.appendChild(metaRow);
      renderSeatCountdown(card, seat, view);
      renderEquityBadge(card, seat, view, leadingEquity);
    }

    // Cards wrap
    const showdownHand = handOver && view.settlement?.showdown?.find((hand) => hand.seatIndex === seat.seatIndex);
    const automaticallyRevealed = !seat.folded && (showdownHand ||
      (handOver && view.settlement?.reason === 'showdown'));
    const revealed = shownCards || automaticallyRevealed || (view.allInRunout && seat.inHand && !seat.folded);
    const holeCards = seat.holeCards?.length ? seat.holeCards : showdownHand?.holeCards;
    const revealedStrength = handOver && revealed && holeCards?.length
      ? seat.revealedHandStrength?.detail || seat.revealedHandStrength?.handName || showdownHand?.handName ||
        (isMe ? view.myHandStrength?.detail : '')
      : '';

    if (isMe) {
      const cardsCol = createEl('div', 'my-cards-col');
      const cardsWrap = createEl('div', 'cards');
      if (holeCards?.length) {
        for (const c of holeCards) {
          cardsWrap.appendChild(renderCard(c, false, bestFive?.has(c)));
        }
      } else if (seat.hasCards) {
        cardsWrap.appendChild(renderCard(null, true));
        cardsWrap.appendChild(renderCard(null, true));
      }
      if (cardsWrap.childNodes.length) cardsCol.appendChild(cardsWrap);
      if (revealedStrength) {
        cardsCol.appendChild(createEl('div', 'revealed-hand-strength', revealedStrength));
      } else if ((!seat.folded || shownCards) && view.myHandStrength?.detail) {
        cardsCol.appendChild(createEl('div', 'my-hand-strength', view.myHandStrength.detail));
      }
      const cardActions = createEl('div', 'my-card-actions');
      if (showFoldBadge) cardActions.appendChild(createEl('span', 'card-status is-folded', '已弃牌'));
      if (shownCards) {
        cardActions.appendChild(createEl('span', 'card-status', '已亮牌'));
      } else if (seat.canShowCards) {
        const showButton = createEl('button', 'btn small champagne btn-show-cards', '亮牌');
        showButton.type = 'button';
        showButton.addEventListener('click', () => {
          sendWs({ type: protocol.CLIENT_MSG.SHOW_CARDS, handId: view.handId });
        });
        cardActions.appendChild(showButton);
      }
      if (cardActions.childNodes.length) cardsCol.appendChild(cardActions);
      if (cardsCol.childNodes.length) card.appendChild(cardsCol);
    } else if (revealed && holeCards?.length) {
      const headCards = createEl('div', 'showdown-head-cards');
      const faceCards = createEl('div', 'cards is-revealed');
      for (const c of holeCards) {
        faceCards.appendChild(renderCard(c, false, bestFive?.has(c)));
      }
      headCards.appendChild(faceCards);
      if (revealedStrength) {
        headCards.appendChild(createEl('div', 'revealed-hand-strength', revealedStrength));
      }
      card.appendChild(headCards);
    }

    return card;
  }

  function clearFoldEffects() {
    el.stageWrap.querySelectorAll('.fold-effect').forEach((effect) => effect.remove());
  }

  function playFoldEffects(previous, next) {
    if (!previous || !next || previous.handId !== next.handId) {
      clearFoldEffects();
      return;
    }
    for (const seat of next.seats) {
      if (seat?.folded !== true) continue;
      const before = previous.seats[seat.seatIndex];
      if (before?.folded !== false) continue;
      // Capture the outgoing meshes and DOM cards before the new view is rendered.
      try {
        window.HoldLab3D?.triggerFoldEffect?.(seat.seatIndex);
      } catch (err) {
        window.__holdlabErrors.push(`HoldLab3D.triggerFoldEffect: ${err?.message || err}`);
      }

      const isHero = seat.seatIndex === previous.viewerSeat;
      const seatElement = isHero ? el.mySeat
        : el.opponents.querySelector(`[data-seat-index="${seat.seatIndex}"]`);
      const existingCards = seatElement?.querySelector('.cards');
      const anchor = existingCards || seatElement?.querySelector(isHero ? '.my-plaque' : '.seat-card');
      if (!anchor) continue;
      const stage = el.stageWrap.getBoundingClientRect();
      const bounds = anchor.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2 - stage.left;
      const y = bounds.top + bounds.height / 2 - stage.top;
      const effect = createEl('div', 'fold-effect');
      effect.setAttribute('aria-hidden', 'true');
      effect.style.left = `${x}px`;
      effect.style.top = `${y}px`;
      effect.style.setProperty('--muck-x', `${(stage.width / 2 - x) * 0.45}px`);
      effect.style.setProperty('--muck-y', `${(stage.height * 0.48 - y) * 0.45}px`);
      // The scene already animates both cards into the dealer's tray.
      if (!state.scene3dWebgl && (existingCards || before.hasCards)) {
        const muck = createEl('div', isHero ? 'cards fold-muck is-hero' : 'cards fold-muck');
        if (existingCards) {
          for (const card of existingCards.children) muck.appendChild(card.cloneNode(true));
        } else {
          muck.append(renderCard(null, true), renderCard(null, true));
        }
        effect.appendChild(muck);
      }
      const stamp = createEl('span', 'fold-stamp', '弃牌');
      stamp.addEventListener('animationend', (event) => {
        if (event.target === stamp) effect.remove();
      });
      effect.appendChild(stamp);
      el.stageWrap.appendChild(effect);
    }
  }

  function renderTableBadges(view) {
    clearChildren(el.tableBadges);
    if (!view?.seats || betweenHands(view)) return;
    for (const seat of view.seats) {
      if (!seat) continue;
      if (seat.streetBet > 0) {
        const badge = createEl('span', 'table-action-badge seat-bet-pill', String(seat.streetBet));
        badge.dataset.seatIndex = seat.seatIndex;
        el.tableBadges.appendChild(badge);
      }
    }
  }

  function collectedPot(view) {
    const streetBets = (view?.seats || []).reduce((sum, seat) => sum + (seat?.streetBet || 0), 0);
    return view?.collectedPot ?? Math.max(0, (view?.pot || 0) - streetBets);
  }

  function updateAudioToggle() {
    const muted = window.HoldLabAudio?.isMuted?.() === true;
    const [icon, label] = el.btnAudioToggle.children;
    icon.textContent = muted ? '🔇' : '🔊';
    label.textContent = muted ? '静音' : '音效';
    el.btnAudioToggle.setAttribute('aria-pressed', String(muted));
  }

  function playWalkAudio(frame) {
    if (!frame.swings?.length || document.hidden) return;
    const self = frame.players.find(p => p.clientUid === (state.welcome?.clientUid ?? clientUid));
    // Seated viewers listen from the table. Walkers hear their own actions at full volume.
    logic.playSwings(frame, self, window.HoldLabAudio);
  }

  function playTableAudio(previous, next) {
    if (!previous || !next) return;
    const newHand = previous.handId !== next.handId;
    if (newHand && next.handId > 0) window.HoldLabAudio?.playDeal?.();
    const previousActionCount = newHand ? 0 : (previous.handActions?.length || 0);
    for (const action of (next.handActions || []).slice(previousActionCount)) {
      if (action.isForced || action.actionType === 'blind') continue;
      if (action.actionType === 'check') window.HoldLabAudio?.playCheck?.();
      else if (action.actionType === 'fold') window.HoldLabAudio?.playFold?.();
      else if (action.isAllIn || ['bet', 'call', 'raise', 'allin'].includes(action.actionType)) {
        window.HoldLabAudio?.playBet?.();
      }
    }
    if (newHand) return;
    if (previous.phase !== next.phase && collectedPot(next) > collectedPot(previous)) {
      window.HoldLabAudio?.playChipCollect?.();
    }
    if ((next.board?.length || 0) > (previous.board?.length || 0)) {
      window.HoldLabAudio?.playDeal?.();
    }
    if (next.phase === protocol.PHASES.HAND_OVER &&
        (previous.phase !== next.phase || !previous.settlement) &&
        logic.describeSettlementWinners(next).length) {
      window.HoldLabAudio?.playWin?.();
    }
  }

  function renderBoard(view, winningCards) {
    clearChildren(el.board);
    const cards = (view && view.board) || [];
    for (const c of cards) {
      el.board.appendChild(renderCard(c, false, winningCards.has(c)));
    }
  }

  // ------------------------------------------------------------------ table gifts
  function canSendGiftTo(toSeat, view = state.view) {
    const fromSeat = view?.viewerSeat;
    return Number.isInteger(fromSeat) && fromSeat !== toSeat &&
      Boolean(view.seats?.[fromSeat] && view.seats[toSeat]);
  }

  function closeGiftPicker(restoreFocus = false) {
    const picker = state.giftPicker;
    if (!picker) return;
    state.giftPicker = null;
    picker.element.remove();
    picker.anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) picker.anchor.focus();
  }

  function openGiftPicker(toSeat, anchor) {
    const wasOpen = state.giftPicker?.anchor === anchor;
    closeGiftPicker();
    if (wasOpen || !canSendGiftTo(toSeat)) return;

    const element = createEl('div', 'gift-picker');
    for (const giftType of protocol.GIFT_TYPES) {
      const button = createEl('button', 'gift-picker-button', GIFT_ICONS[giftType]);
      button.type = 'button';
      button.dataset.giftType = giftType;
      button.setAttribute('aria-label', giftType === 'rose' ? '玫瑰' : '番茄');
      button.addEventListener('click', () => {
        closeGiftPicker(true);
        if (!canSendGiftTo(toSeat)) return;
        if (state.mode === 'online') sendWs({ type: protocol.CLIENT_MSG.SEND_GIFT, toSeat, giftType });
        else playGiftEffect({ fromSeat: state.view.viewerSeat, toSeat, giftType });
      });
      element.appendChild(button);
    }
    const host = anchor.closest('#tag-modal') || document.body;
    host.appendChild(element);
    const anchorRect = anchor.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const gap = 8;
    const x = clampCenter(anchorRect.left + anchorRect.width / 2, width, gap, window.innerWidth - gap);
    const bottom = anchorRect.bottom + gap;
    const y = bottom + height <= window.innerHeight - gap ? bottom : Math.max(gap, anchorRect.top - gap - height);
    element.style.left = `${x - width / 2}px`;
    element.style.top = `${y}px`;
    anchor.setAttribute('aria-expanded', 'true');
    state.giftPicker = { element, anchor };
    element.firstElementChild.focus();
  }

  function seatElement(seatIndex, view = state.view) {
    return seatIndex === view?.viewerSeat ? el.mySeat
      : el.opponents.querySelector(`[data-seat-index="${seatIndex}"]`);
  }

  function giftSeatPosition(seatIndex, anchors) {
    const screen = state.scene3d?.getSeatCharacterScreenPos?.(seatIndex);
    if (screen?.visible !== false && Number.isFinite(screen?.x) && Number.isFinite(screen?.y)) {
      return { x: screen.x, y: screen.y };
    }
    const anchor = anchors?.seats?.[seatIndex];
    if (visibleAnchor(anchor) && Number.isFinite(anchor.headX) && Number.isFinite(anchor.headY)) {
      const mount = el.scene3dMount.getBoundingClientRect();
      return {
        x: mount.left + (anchor.headX + anchor.x) / 2,
        y: mount.top + (anchor.headY + anchor.y) / 2
      };
    }
    const stage = el.stageWrap.getBoundingClientRect();
    if (!stage.width || !stage.height) return null;
    const count = state.view.config?.maxSeats || state.view.seats.length;
    const relativeSeat = (seatIndex - (state.view.viewerSeat ?? 0) + count) % count;
    const position = relativeSeat ? logic.getOpponentArcPositions(count - 1)[relativeSeat - 1] : { left: 50, top: 85 };
    return { x: stage.left + stage.width * position.left / 100, y: stage.top + stage.height * (position.top + 6) / 100 };
  }

  function placeGiftEffect(element, point) {
    element.setAttribute('aria-hidden', 'true');
    element.style.left = `${point.x}px`;
    element.style.top = `${point.y}px`;
    document.body.appendChild(element);
  }

  function showGiftImpact(giftType, point) {
    const impact = createEl('div', `gift-impact gift-impact-${giftType}`);
    impact.appendChild(createEl('span', 'gift-impact-icon', GIFT_ICONS[giftType]));
    placeGiftEffect(impact, point);
    setTimeout(() => impact.remove(), 800);
  }

  function playGiftSound(giftType) {
    if (giftType === 'rose') {
      if (window.HoldLabAudio?.playGiftRose) window.HoldLabAudio.playGiftRose?.();
      else window.HoldLabAudio?.playWin?.();
    } else {
      if (window.HoldLabAudio?.playGiftTomato) window.HoldLabAudio.playGiftTomato?.();
      else window.HoldLabAudio?.playFold?.();
    }
  }

  function playGiftEffect({ fromSeat, toSeat, giftType }) {
    if (!protocol.GIFT_TYPES.includes(giftType) || !Number.isInteger(fromSeat) ||
        !Number.isInteger(toSeat) || fromSeat === toSeat ||
        !state.view?.seats?.[fromSeat] || !state.view.seats[toSeat]) return;
    if (typeof state.scene3d?.playGiftAnimation === 'function' &&
        state.scene3d.playGiftAnimation(fromSeat, toSeat, giftType) !== false) {
      playGiftSound(giftType);
      return;
    }
    const anchors = state.scene3d?.getAnchors?.();
    const start = giftSeatPosition(fromSeat, anchors);
    const end = giftSeatPosition(toSeat, anchors);
    if (!start || !end) {
      playGiftSound(giftType);
      return;
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      showGiftImpact(giftType, end);
      playGiftSound(giftType);
      return;
    }

    const flight = createEl('span', 'gift-flight', GIFT_ICONS[giftType]);
    placeGiftEffect(flight, start);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const arc = Math.min(128, Math.max(48, Math.hypot(dx, dy) * 0.22), Math.min(start.y, end.y));
    const frames = Array.from({ length: 13 }, (_, step) => {
      const t = step / 12;
      const y = dy * t - 4 * arc * t * (1 - t);
      const rotation = Math.sign(dx) * (-24 + 48 * t);
      return { transform: `translate(${dx * t}px, ${y}px) rotate(${rotation}deg) scale(${0.82 + 0.3 * Math.sin(Math.PI * t)})` };
    });
    flight.animate(frames, { duration: 720 }).onfinish = () => {
      if (!flight.isConnected) return;
      flight.remove();
      showGiftImpact(giftType, end);
      playGiftSound(giftType);
    };
  }

  function setOverlayOpen(element, open) {
    element.hidden = !open;
    element.inert = !open;
    element.classList.toggle('is-open', open);
  }

  function setAllInFire(active) {
    el.raiseJar.classList.toggle('is-allin-fire', active);
    el.raisePopover.classList.toggle('is-allin-fire', active);
  }

  function syncRaiseButton(legalActions = state.view?.legalActions, preview = null) {
    const disabled = state.view?.paused || state.pending || !isWsOpen();
    if (state.raiseOpen) {
      const currentPreview = preview || (legalActions ? protocol.computeBetPreview(legalActions, state.betRaw) : null);
      el.btnOpenRaise.textContent = (currentPreview && currentPreview.valid && currentPreview.isAllIn)
        ? '确认全下'
        : '确认下注';
      el.btnOpenRaise.classList.add('is-confirm-raise');
      el.btnOpenRaise.disabled = !currentPreview?.valid || disabled;
    } else {
      el.btnOpenRaise.textContent = legalActions?.canRaise ? '加注' : '下注';
      el.btnOpenRaise.classList.remove('is-confirm-raise');
      el.btnOpenRaise.disabled = disabled;
    }
  }

  function setRaiseOpen(open, restoreFocus = false) {
    const changed = state.raiseOpen !== open;
    state.raiseOpen = open;
    setOverlayOpen(el.raisePopover, open);
    el.btnOpenRaise.setAttribute('aria-expanded', String(open));
    if (!open) setAllInFire(false);
    if (!open && state.jarPointer !== null) {
      if (el.raiseJar.hasPointerCapture(state.jarPointer)) {
        el.raiseJar.releasePointerCapture(state.jarPointer);
      }
      state.jarPointer = null;
    }
    syncRaiseButton();
    if (changed) syncStageAnchors();
    if (restoreFocus) el.btnOpenRaise.focus();
  }

  function jarCurve(min, max) {
    const mid = Math.min(max, Math.max(min, min + 3 * (state.view.pot || 0)));
    // Map 65% of the jar to mid with a smooth curve that has a closed-form inverse.
    return mid > min && mid < max ? (0.65 * (max - mid)) / (0.35 * (mid - min)) : 1;
  }

  function jarStep() {
    return Math.max(1, state.view.config?.smallBlind || 1);
  }

  function stepJarTarget(direction) {
    const step = jarStep();
    const units = state.betTarget / step;
    const next = direction > 0 ? Math.floor(units) + 1 : Math.ceil(units) - 1;
    applyBetTarget(next * step);
  }

  function updateSizingPreview(legalActions) {
    const preview = protocol.computeBetPreview(legalActions, state.betRaw);
    el.previewMain.textContent = preview.valid ? preview.buttonText : '金额无效';
    el.previewDetail.textContent = preview.valid ? '' : preview.previewText;
    el.betInput.setAttribute('aria-invalid', String(!preview.valid));
    syncRaiseButton(legalActions, preview);
    setAllInFire(state.raiseOpen && preview.valid && preview.isAllIn);

    const min = legalActions.minTargetStreetBet;
    const max = legalActions.maxTargetStreetBet;
    const value = logic.clampTarget(legalActions, state.betRaw);
    const ratio = min === max ? 1 : (value - min) / (max - min);
    const curve = jarCurve(min, max);
    const fraction = (curve * ratio) / (1 - ratio + curve * ratio);
    const litCount = Math.round(1 + (jarSlots.length - 1) * fraction);
    for (let index = 0; index < jarSlots.length; index += 1) {
      jarSlots[index].classList.toggle('lit', index < litCount);
    }

    el.raiseJar.setAttribute('aria-valuemin', String(min));
    el.raiseJar.setAttribute('aria-valuemax', String(max));
    el.raiseJar.setAttribute('aria-valuenow', String(value));
    for (const button of el.quickBets.children) {
      const selected = preview.valid && Number(button.dataset.target) === value;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    return preview;
  }

  function applyBetTarget(rawValue, fromInput = false) {
    const legalActions = state.view?.legalActions;
    if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return;

    const value = logic.clampTarget(legalActions, rawValue);
    state.betRaw = fromInput ? String(rawValue).trim() : String(value);
    state.betTarget = value;
    if (!fromInput) el.betInput.value = state.betRaw;
    return updateSizingPreview(legalActions);
  }

  function renderActionBar(view, derived) {
    const canAct = derived.isMyTurn && derived.canAct;
    const canSize = derived.bet.enabled;
    const turnKey = canAct ? turnKeyOf(view) : null;
    const turnChanged = turnKey !== state.lastTurnKey;
    state.lastTurnKey = turnKey;

    setOverlayOpen(el.actionBar, canAct);
    el.btnFold.disabled = !derived.fold.enabled;
    el.btnCheckCall.textContent = derived.checkCall.text;
    el.btnCheckCall.disabled = !derived.checkCall.enabled;
    el.btnCheckCall.dataset.actionType = derived.checkCall.actionType || '';
    el.btnCheckCall.classList.toggle('is-call', derived.checkCall.actionType === 'call');
    el.btnCheckCall.classList.toggle('is-check', derived.checkCall.actionType === 'check');
    el.btnOpenRaise.hidden = !canSize;
    if (turnChanged || !canSize) setRaiseOpen(false);
    if (!canSize) return;

    const legalActions = view.legalActions;
    syncRaiseButton(legalActions);
    el.betInput.min = derived.slider.min;
    el.betInput.max = derived.slider.max;
    el.betInput.step = jarStep();

    const targets = logic.computeRaisePopoverTargets(legalActions, view.pot, view.currentBet, {
      phase: view.phase,
      bigBlind: view.config?.bigBlind,
      smallBlind: view.config?.smallBlind
    });
    const signature = JSON.stringify(targets);
    if (signature !== el.quickBets.dataset.targets) {
      el.quickBets.dataset.targets = signature;
      clearChildren(el.quickBets);
      for (const item of targets.slice().reverse()) {
        const allIn = item.id === 'allin';
        const button = createEl('button', allIn ? 'btn btn-allin-quick' : 'btn',
          allIn ? '全下 ALL IN' : item.label);
        button.type = 'button';
        button.dataset.target = item.target;
        button.title = String(item.target);
        button.addEventListener('click', () => applyBetTarget(item.target));
        el.quickBets.appendChild(button);
      }
    }

    if (turnChanged) {
      applyBetTarget(derived.slider.defaultValue);
    } else {
      updateSizingPreview(legalActions);
    }
  }

  function moveJarPointer(event) {
    if (event.pointerId !== state.jarPointer || !state.raiseOpen) return;
    const { minTargetStreetBet: min, maxTargetStreetBet: max } = state.view.legalActions;
    const low = jarSlots[0].getBoundingClientRect();
    const high = jarSlots.at(-1).getBoundingClientRect();
    const bottom = low.top + low.height / 2;
    const top = high.top + high.height / 2;
    if (bottom <= top) return;
    if (event.clientY >= bottom) return applyBetTarget(min);
    if (event.clientY <= top) return applyBetTarget(max);

    const fraction = (bottom - event.clientY) / (bottom - top);
    const curve = jarCurve(min, max);
    const ratio = fraction / (fraction + curve * (1 - fraction));
    const target = min + (max - min) * ratio;
    const step = jarStep();
    applyBetTarget(Math.round(target / step) * step);
  }

  function bindRaiseControls() {
    for (let index = 0; index < 18; index += 1) {
      const slot = createEl('span', 'jar-coin-slot');
      slot.setAttribute('aria-hidden', 'true');
      el.raiseJar.appendChild(slot);
      jarSlots.push(slot);
    }
    const fire = createEl('div', 'jar-fire');
    fire.setAttribute('aria-hidden', 'true');
    fire.append(createEl('span', 'jar-ember'), createEl('span', 'jar-ember'), createEl('span', 'jar-ember'));
    el.raiseJar.appendChild(fire);

    el.btnOpenRaise.addEventListener('click', () => {
      if (el.btnOpenRaise.hidden || !state.view?.legalActions) return;
      if (!state.raiseOpen) {
        setRaiseOpen(true);
        updateSizingPreview(state.view.legalActions);
        el.betInput.focus();
        return;
      }
      const preview = updateSizingPreview(state.view.legalActions);
      if (preview.valid && !state.pending && isWsOpen()) {
        submitAction(preview.actionType, preview.targetStreetBet);
      }
    });
    el.btnCloseRaise.addEventListener('click', () => setRaiseOpen(false, true));
    el.betInput.addEventListener('input', () => applyBetTarget(el.betInput.value, true));
    el.betInput.addEventListener('change', () => applyBetTarget(el.betInput.value));
    el.betInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !state.raiseOpen || !state.view?.legalActions) return;
      event.preventDefault();
      const preview = updateSizingPreview(state.view.legalActions);
      if (preview.valid && !state.pending && isWsOpen()) {
        submitAction(preview.actionType, preview.targetStreetBet);
      }
    });

    el.raiseJar.addEventListener('pointerdown', (event) => {
      if (!state.raiseOpen || event.button !== 0 || state.jarPointer !== null) return;
      event.preventDefault();
      el.raiseJar.focus();
      el.raiseJar.setPointerCapture(event.pointerId);
      state.jarPointer = event.pointerId;
      moveJarPointer(event);
    });
    el.raiseJar.addEventListener('pointermove', moveJarPointer);
    const endJarPointer = (event) => {
      if (event.pointerId === state.jarPointer) state.jarPointer = null;
    };
    el.raiseJar.addEventListener('pointerup', endJarPointer);
    el.raiseJar.addEventListener('pointercancel', endJarPointer);
    el.raiseJar.addEventListener('lostpointercapture', endJarPointer);

    el.raiseJar.addEventListener('wheel', (event) => {
      if (!state.raiseOpen || !event.deltaY) return;
      event.preventDefault();
      stepJarTarget(-Math.sign(event.deltaY));
    }, { passive: false });
    el.raiseJar.addEventListener('keydown', (event) => {
      const legalActions = state.view?.legalActions;
      if (!state.raiseOpen || !legalActions) return;
      const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 };
      if (!Object.hasOwn(steps, event.key) && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      if (event.key === 'Home') applyBetTarget(legalActions.minTargetStreetBet);
      else if (event.key === 'End') applyBetTarget(legalActions.maxTargetStreetBet);
      else stepJarTarget(steps[event.key]);
    });
  }

  const coachCountFormat = new Intl.NumberFormat('zh-CN');
  const coachPercentFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

  function coachPercent(value) {
    if (value == null || value === '') return '—';
    return typeof value === 'number' ? `${coachPercentFormat.format(value)}%` : String(value);
  }

  function renderCoachCards(cards) {
    const list = createEl('div', 'coach-outs');
    for (const card of cards || []) {
      const info = protocol.formatCard(card);
      list.appendChild(createEl('span', `coach-out-card ${info.color}`, info.display));
    }
    return list;
  }

  function bindHandRanks() {
    const examples = [
      ['皇家同花顺', 'As Ks Qs Js Ts', '同花色的 A-K-Q-J-10，最大牌型'],
      ['同花顺', '9h 8h 7h 6h 5h', '五张同花色且点数相连'],
      ['四条', 'As Ah Ad Ac Ks', '四张相同点数加一张单牌'],
      ['葫芦', 'Qs Qh Qd 9c 9s', '三条加一对'],
      ['同花', 'Ad Jd 8d 5d 2d', '五张同一花色，点数不相连'],
      ['顺子', 'Ts 9d 8c 7h 6s', '五张点数相连，花色不全相同'],
      ['三条', 'Ks Kh Kd 8c 4s', '三张相同点数加两张单牌'],
      ['两对', 'Js Jd 7h 7c As', '两组不同对子加一张单牌'],
      ['一对', 'Th Tc As Kd 5s', '两张相同点数加三张单牌'],
      ['高牌', 'As Qd 9c 6h 3s', '无以上组合，按最大单牌依次比大小']
    ];
    examples.forEach(([name, cards, description], index) => {
      const row = createEl('li', 'hand-ranks-row');
      const number = createEl('span', 'hand-ranks-number', index + 1);
      const hand = createEl('div', 'hand-ranks-example');
      for (const card of cards.split(' ')) {
        const { rank, suitSymbol, color } = protocol.formatCard(card);
        const mini = createEl('span', `hand-ranks-card ${color}`);
        mini.append(createEl('span', '', rank), createEl('span', 'hand-ranks-suit', suitSymbol));
        hand.appendChild(mini);
      }
      row.append(number, createEl('strong', 'hand-ranks-name', name), hand,
        createEl('p', 'hand-ranks-description', description));
      el.handRanksList.appendChild(row);
    });

    const modal = el.handRanksModal;
    el.btnHandRanks.addEventListener('click', () => {
      modal.showModal();
      el.handRanksList.scrollTop = 0;
    });
    el.btnHandRanksClose.addEventListener('click', () => modal.close());
    modal.addEventListener('click', (event) => {
      if (event.target !== modal) return;
      const { left, right, top, bottom } = modal.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right ||
          event.clientY < top || event.clientY > bottom) modal.close();
    });
  }

  function coachActionFrequency(action) {
    const value = Number.parseFloat(action.freqPct ?? action.frequencyPct ?? action.pct);
    return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
  }

  function addCoachText(body, label, value) {
    const text = Array.isArray(value) ? value.join(' · ') : value;
    if (!text) return;
    const paragraph = createEl('p', 'coach-reason');
    if (label) paragraph.append(createEl('strong', '', `${label} `));
    paragraph.append(text);
    body.append(paragraph);
  }

  function createCoachCard(key, title) {
    const details = createEl('details', key === 'gto' ? 'coach-card coach-card-gto' : 'coach-card');
    const summary = createEl('summary');
    const heading = createEl('span', 'coach-card-heading');
    const badge = key === 'gto' ? null : createEl('span', 'coach-badge');
    const conclusion = createEl('span', 'coach-card-conclusion');
    const body = createEl('div', 'coach-card-body');
    heading.append(createEl('strong', '', title));
    if (badge) heading.append(badge);
    summary.append(heading, conclusion);
    details.append(summary, body);
    details.open = state.coachCardOpen[key];
    details.addEventListener('toggle', () => {
      if (details.isConnected) state.coachCardOpen[key] = details.open;
    });
    el.coachContent.append(details);
    return { badge, conclusion, body };
  }

  function formatCoachActionLabel(text) {
    return String(text || '').replace(/\s*[（(][^）)]*[）)]\s*$/u, '').trim();
  }

  function updateCoachCard(card, badge, conclusion) {
    if (card.badge) {
      card.badge.textContent = badge || '';
      card.badge.hidden = !badge;
    }
    card.conclusion.classList.remove('coach-action-pill');
    card.conclusion.textContent = conclusion || '';
    clearChildren(card.body);
    return card.body;
  }

  function renderGtoCard(gto) {
    const card = state.coachCards.gto;
    if (!card) return;
    const actions = gto?.matched && gto.actions?.length ? gto.actions : [];
    const primary = actions.reduce((best, action) => (
      !best || (coachActionFrequency(action) ?? -1) > (coachActionFrequency(best) ?? -1) ? action : best
    ), null);
    const primaryAction = primary ? formatCoachActionLabel(primary.label) : '';
    const conclusion = primaryAction
      || { pending: '求解中…', multiway: '多人池', error: '求解失败', idle: '等待行动' }[gto?.status]
      || '暂无匹配';
    const body = updateCoachCard(card, '', conclusion);
    card.conclusion.classList.toggle('coach-action-pill', Boolean(primaryAction));
    addCoachText(body, '场景', gto?.spotLabel);
    const input = state.view?.coach?.gto?.solverInput;
    if (input && gto?.status !== 'pending') renderGtoTrial(body, input);
    for (const action of actions) {
      const pct = coachActionFrequency(action);
      const row = createEl('div', 'coach-action');
      row.append(createEl('span', '', action.label), createEl('span', '', coachPercent(pct)));
      const bar = createEl('progress', 'coach-frequency');
      bar.max = 100;
      if (pct != null) bar.value = pct;
      bar.setAttribute('aria-label', action.label);
      row.append(bar);
      body.append(row);
    }
    addCoachText(body, '', gto?.summary || gto?.source || '当前局面暂无 GTO 建议。');
    addCoachText(body, '', gto?.reason);
    addCoachText(body, '局限', gto?.limitations);
  }

  // Keep hypothetical results out of the live recommendation and AI context.
  function renderGtoTrial(body, input) {
    const row = createEl('label', 'gto-trial', '翻后人数试算');
    const select = createEl('select');
    select.id = 'gto-trial-count';
    select.add(new Option('选择人数', ''));
    for (let n = 2; n <= protocol.MAX_SEATS; n++) select.add(new Option(n + ' 人', String(n)));
    const output = createEl('div', 'gto-trial-result');
    output.setAttribute('aria-live', 'polite');
    function refresh() {
      const trial = state.gtoTrial;
      select.value = trial ? String(trial.count) : '';
      select.disabled = Boolean(trial?.pending);
      output.hidden = !trial;
      output.textContent = trial?.text || '';
    }
    select.addEventListener('change', async () => {
      const count = Number(select.value);
      if (!count) {
        state.gtoTrial = null;
        refresh();
        return;
      }
      const trial = { count, pending: true, text: '正在试算…' };
      state.gtoTrial = trial;
      refresh();
      try {
        const reply = await window.holdlab.solvePostflopGto({ ...input, simulatedPlayerCount: count });
        const result = reply?.result;
        if (!reply?.ok || !result?.simulated || !result.actions?.length) {
          trial.text = reply?.error || result?.reason || '此局面暂时无法试算';
        } else {
          const frequencies = result.actions.map(action =>
            action.label + ' ' + coachPercent(coachActionFrequency(action)));
          trial.text = count + ' 人试算 · ' + frequencies.join(' / ') +
            '。仅调整对手数量，沿用当前牌面、位置和底池。';
        }
      } catch (err) {
        trial.text = err?.message || '试算失败';
      }
      if (state.gtoTrial !== trial) return;
      trial.pending = false;
      if (row.isConnected) refresh();
      else renderGtoCard(coachGtoForView(state.view));
    });
    row.appendChild(select);
    body.append(row, output);
    refresh();
  }

  function renderLocalStrategyCard(strategy) {
    const action = strategy?.primaryAction?.label ? formatCoachActionLabel(strategy.primaryAction.label) : '';
    const card = state.coachCards.local;
    const body = updateCoachCard(card, '', action || '暂无建议');
    card.conclusion.classList.toggle('coach-action-pill', Boolean(action));
    addCoachText(body, '理由', strategy?.reason);
    addCoachText(body, '对手证据', strategy?.evidence);
    addCoachText(body, '适用条件', strategy?.conditions);
    addCoachText(body, '局限', strategy?.limitations);
  }

  function coachProbabilityColumns(view) {
    if (view.phase === 'river' || view.board?.length >= 5) return [];
    const river = { key: 'river', label: '到河牌' };
    if (view.phase === 'preflop') return [{ key: 'nextStreet', label: '翻牌' }, river];
    if (view.phase === 'flop') return [{ key: 'nextStreet', label: '转牌' }, river];
    return [river];
  }

  function coachCombinationText(target, key) {
    const hits = target[`${key}Hits`];
    const total = target[`${key}Total`];
    if (!Number.isFinite(hits) || !Number.isFinite(total)) return '';
    return `${coachCountFormat.format(hits)} / ${coachCountFormat.format(total)}`;
  }

  function renderCoachTargets(section, targets, columns) {
    const table = createEl('table', 'coach-targets');
    const head = table.createTHead().insertRow();
    for (const label of ['牌型', ...(columns.length ? columns.map((column) => column.label) : ['状态'])]) {
      const cell = createEl('th', '', label);
      cell.scope = 'col';
      head.appendChild(cell);
    }
    const body = table.createTBody();
    for (const [index, target] of targets.entries()) {
      const label = target.label || target.name || target.id;
      const key = target.id ?? label ?? index;
      const row = body.insertRow();
      const button = createEl('button', 'coach-target-toggle', label);
      button.type = 'button';
      row.insertCell().appendChild(button);

      if (target.achieved || !columns.length) {
        const cell = row.insertCell();
        cell.colSpan = columns.length || 1;
        cell.textContent = target.statusText || (target.achieved ? '已成牌' : '未成');
      } else {
        for (const { key: street } of columns) {
          row.insertCell().textContent = coachPercent(target[`${street}Pct`]);
        }
      }

      const detail = body.insertRow();
      detail.className = 'coach-target-detail';
      detail.id = `coach-target-detail-${index}`;
      const content = detail.insertCell();
      content.colSpan = 1 + (columns.length || 1);
      for (const column of columns.length ? columns : [{ key: 'river', label: '到河牌' }]) {
        const count = coachCombinationText(target, column.key);
        if (count) content.appendChild(createEl('div', '', `${column.label}命中组合 ${count}`));
      }
      if (target.outs?.length) content.appendChild(renderCoachCards(target.outs));
      if (!content.hasChildNodes()) content.textContent = target.statusText || '暂无组合数';

      button.setAttribute('aria-controls', detail.id);
      detail.hidden = !state.coachTargetDetails.has(key);
      button.setAttribute('aria-expanded', String(!detail.hidden));
      row.addEventListener('click', () => {
        detail.hidden = !detail.hidden;
        button.setAttribute('aria-expanded', String(!detail.hidden));
        if (detail.hidden) state.coachTargetDetails.delete(key);
        else state.coachTargetDetails.add(key);
      });
    }
    section.appendChild(table);
  }

  function renderCoachDraws(section, draws, columns) {
    for (const draw of draws) {
      const item = createEl('div', 'coach-draw');
      item.appendChild(createEl('strong', '', `${draw.label} · ${draw.outsCount ?? draw.outs?.length ?? 0} 张补牌`));
      const probabilities = columns
        .map(({ key, label }) => ({ label, pct: key === 'nextStreet' ? draw.turnPct : draw.riverPct }))
        .filter(({ pct }) => pct != null)
        .map(({ label, pct }) => `${label} ${coachPercent(pct)}`);
      if (probabilities.length) item.appendChild(createEl('p', '', probabilities.join(' · ')));
      if (draw.outs?.length) item.appendChild(renderCoachCards(draw.outs));
      section.appendChild(item);
    }
  }

  function renderCoachPotOddsCard(view) {
    const card = state.coachCards.potOdds;
    const odds = view?.coach?.potOdds;
    const conclusion = odds?.ratioText ?? (view?.legalActions?.canCheck ? '可免费过牌' : '无需补注');
    const body = updateCoachCard(card, '', conclusion);
    if (odds) {
      addCoachText(body, '', `总底池：${odds.potAfterCall}`);
      addCoachText(body, '', `需要补充下注：${odds.callAmount}`);
      addCoachText(body, '', `赔率：${odds.ratioText}`);
      addCoachText(body, '', `所需胜率：${odds.requiredEquityDisplay}`);
    } else {
      addCoachText(body, '', '当前无需补注。');
    }
  }

  function renderCoachOddsCard(view) {
    const { handOdds, draws, combinedDraws } = view.coach;
    const achievedIndex = (handOdds || []).findIndex((h) => h.achieved);
    const achieved = achievedIndex >= 0 ? handOdds[achievedIndex] : null;
    const isRiver = view.phase === 'river' || (view.board?.length || 0) >= 5;
    let conclusion = '';
    if (isRiver) {
      conclusion = achieved ? `已成${achieved.label}` : '高牌';
    } else if (achievedIndex >= 0) {
      const improvePct = Math.min(100, handOdds.slice(0, achievedIndex).reduce((sum, item) => sum + (Number(item.riverPct) || 0), 0));
      conclusion = `到河牌变大：${coachPercent(improvePct)}`;
    } else if (handOdds?.length) {
      const totalRiverPct = Math.min(100, handOdds.reduce((sum, item) => sum + (Number(item.riverPct) || 0), 0));
      conclusion = `到河牌：${coachPercent(totalRiverPct)}`;
    }
    const body = updateCoachCard(state.coachCards.odds, '', conclusion);
    const columns = coachProbabilityColumns(view);
    if (draws?.length >= 2 && combinedDraws?.outsCount > 0) {
      renderCoachDraws(body, [{ ...combinedDraws, label: '合计听牌（去重）' }], columns);
    }
    if (draws?.length) renderCoachDraws(body, draws, columns);
    if (handOdds?.length) renderCoachTargets(body, handOdds, columns);
    else addCoachText(body, '', '当前牌面暂无成牌概率。');
  }

  function syncCoachSpot(view) {
    if (state.coachSpot.view === view) return false;
    const spot = view?.coach?.spotSummary;
    const handKey = view?.coach?.available
      ? JSON.stringify([state.conn?.roomCode, state.conn?.playerToken, view.handId, view.viewerSeat]) : null;
    const key = handKey && JSON.stringify([
      handKey, view.phase, view.actingSeat, view.board, spot?.holeCards, view.pot, view.currentBet,
      view.legalActions, view.handActions
    ]);
    const changed = state.coachSpot.key !== key;
    if (state.coachSpot.handKey !== handKey) {
      state.coachTargetDetails.clear();
      state.aiRequestedSpots.clear();
    }
    if (changed) {
      state.postflopSolveSeq++;
      state.gtoTrial = null;
      state.postflopGtoPending = false;
      state.postflopGtoCache = null;
      state.aiAnalyzeSeq++;
      state.aiAnalysis = null;
    }
    state.coachSpot = { view, key, handKey };
    return changed;
  }

  function coachGtoForView(view) {
    const coach = view?.coach;
    if (coach?.gto?.status !== 'pending' || !state.postflopGtoCache) return coach?.gto;
    const gto = state.postflopGtoCache;
    if (coach.spotSummary) coach.spotSummary.gto = gto;
    return gto;
  }

  async function requestPostflopGto(gto) {
    if (!state.coachOpen || gto?.status !== 'pending' || !gto.canSolvePostflop || !gto.solverInput || state.postflopGtoPending) return;
    const key = state.coachSpot.key;
    const seq = ++state.postflopSolveSeq;
    state.postflopGtoPending = true;
    let reply;
    try {
      reply = await window.holdlab.solvePostflopGto(gto.solverInput);
    } catch (err) {
      reply = { ok: false, error: err?.message };
    }
    if (!state.coachOpen || seq !== state.postflopSolveSeq || key !== state.coachSpot.key) return;
    state.postflopGtoPending = false;
    const result = reply?.ok && reply.result;
    state.postflopGtoCache = result ? { ...result, status: result.matched ? 'ready' : 'unavailable' } : {
      source: gto.source,
      matched: false,
      status: 'error',
      spotLabel: gto.spotLabel,
      limitations: [gto.limitations, reply?.error || (reply?.cancelled ? '求解已取消。' : '翻后求解失败。')].filter(Boolean)
    };
    renderGtoCard(coachGtoForView(state.view));
    maybeAutoAnalyze(state.view);
  }

  function renderAiCoachCard() {
    const card = state.coachCards.ai;
    if (!state.coachOpen || !card) return;
    const config = state.aiConfig;
    const mode = config?.enabled ? (config.mode === 'reasoning' ? '深度推理' : '极速') : '未开启';
    const analysis = state.aiAnalysis;
    const result = analysis?.result;
    const configured = config?.enabled && config.hasApiKey;
    const prompt = config?.enabled ? '请配置 API Key' : '请开启 AI 教练';
    const aiAction = configured && result?.recommendedAction ? formatCoachActionLabel(result.recommendedAction) : '';
    const conclusion = aiAction || (configured ? (analysis?.pending ? '分析中…' : analysis?.error ? '分析失败' : '待分析') : prompt);
    const body = updateCoachCard(card, mode, conclusion);
    card.conclusion.classList.toggle('coach-action-pill', Boolean(aiAction));
    if (!configured) {
      const button = createEl('button', 'btn small ghost', '配置 AI 教练');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', 'ai-settings-modal');
      button.addEventListener('click', () => openAiSettings(button));
      addCoachText(body, '', '开启 AI 教练并填写 API Key 后即可分析当前局面。');
      body.append(button);
      return;
    }
    const toolbar = createEl('div', 'coach-ai-toolbar');
    const button = createEl('button', 'btn small ghost', '立即分析');
    button.type = 'button';
    button.disabled = Boolean(analysis?.pending) || !state.coachSpot.view?.coach?.spotSummary;
    button.addEventListener('click', requestAiAnalysis);
    const status = createEl('span', 'coach-reason', analysis?.error || (analysis?.pending ? '正在分析…' : result ? '分析完成' : '等待分析'));
    status.setAttribute('role', 'status');
    toolbar.append(button, status);
    body.append(toolbar);
    if (!result) return;
    addCoachText(body, 'GTO 与本土实战', result.gtoVsLocal);
    addCoachText(body, '综合理由', result.rationale);
    if (result.reasoningContent) {
      const reasoning = createEl('details', 'coach-ai-reasoning');
      reasoning.append(createEl('summary', '', '查看推理过程'));
      addCoachText(reasoning, '', result.reasoningContent);
      body.append(reasoning);
    }
  }

  async function requestAiAnalysis() {
    const { view, key } = state.coachSpot;
    const spot = view?.coach?.spotSummary;
    if (!key || !spot || !state.aiConfig?.enabled || !state.aiConfig.hasApiKey || state.aiAnalysis?.pending) return;
    coachGtoForView(view);
    const seq = ++state.aiAnalyzeSeq;
    state.aiRequestedSpots.add(key);
    state.aiAnalysis = { pending: true };
    renderAiCoachCard();
    let reply;
    try {
      reply = await window.holdlab.analyzeWithAi(spot);
    } catch (err) {
      reply = { ok: false, error: err?.message };
    }
    if (seq !== state.aiAnalyzeSeq || key !== state.coachSpot.key) return;
    const payload = reply?.result || reply?.analysis;
    if (reply?.ok && payload) {
      state.aiAnalysis = {
        result: reply.reasoningContent && !payload.reasoningContent
          ? { ...payload, reasoningContent: reply.reasoningContent }
          : payload
      };
    } else {
      state.aiAnalysis = { error: reply?.error || 'AI 分析失败，请重试。' };
    }
    renderAiCoachCard();
  }

  function maybeAutoAnalyze(view) {
    if (state.aiConfig?.autoAnalyze && view?.legalActions && !state.postflopGtoPending &&
        !state.aiRequestedSpots.has(state.coachSpot.key)) requestAiAnalysis();
  }

  function coachDisabled(view) {
    return Boolean(state.conn?.cloud) || (view?.allowCoach ?? state.welcome?.allowCoach) === false;
  }

  function renderCoachPanel(view) {
    const spotChanged = syncCoachSpot(view);
    const disabled = coachDisabled(view) || isWalking();
    el.btnCoachToggle.hidden = disabled || state.coachOpen;
    if (disabled) {
      if (state.coachOpen) setCoachOpen(false);
      return;
    }
    if (!state.coachOpen) {
      maybeAutoAnalyze(view);
      return;
    }
    const coach = view?.coach;
    if (state.coachView !== view) {
      state.coachView = view;
      if (!coach?.available) {
        state.coachCards = {};
        el.coachContent.replaceChildren(createEl('p', 'coach-empty', '发牌后将实时计算策略推荐与成牌概率'));
      } else {
        const createCards = !state.coachCards.gto;
        if (createCards) {
          clearChildren(el.coachContent);
          state.coachCards = {
            potOdds: createCoachCard('potOdds', '底池赔率'),
            gto: createCoachCard('gto', 'GTO 基准'),
            local: createCoachCard('local', '本土实战'),
            ai: createCoachCard('ai', 'AI 教练'),
            odds: createCoachCard('odds', '成牌概率')
          };
        }
        renderCoachPotOddsCard(view);
        renderGtoCard(coachGtoForView(view));
        renderLocalStrategyCard(coach.localStrategy);
        if (createCards || spotChanged) renderAiCoachCard();
        renderCoachOddsCard(view);
      }
    }
    if (coach?.available) requestPostflopGto(coachGtoForView(view));
    maybeAutoAnalyze(view);
  }

  function setCoachOpen(open) {
    const disabled = coachDisabled(state.view) || isWalking();
    open = open && !disabled;
    state.coachOpen = open;
    if (open) {
      state.coachCardOpen = { ...DEFAULT_COACH_CARD_OPEN };
      state.coachCards = {};
    } else {
      state.postflopSolveSeq++;
      state.gtoTrial = null;
      state.postflopGtoPending = false;
      state.coachView = undefined;
    }
    el.btnCoachToggle.hidden = disabled || open;
    setOverlayOpen(el.coachPanel, open);
    if (open) {
      renderCoachPanel(state.view);
      renderAiCoachCard();
    }
    syncStageAnchors();
  }

  function loadAiConfig() {
    if (state.aiConfig) return Promise.resolve(state.aiConfig);
    if (!state.aiConfigLoad) {
      state.aiConfigLoad = Promise.resolve()
        .then(() => window.holdlab.getAiConfig())
        .then((config) => {
          state.aiConfig = config;
          renderAiCoachCard();
          maybeAutoAnalyze(state.view);
          return config;
        })
        .finally(() => { state.aiConfigLoad = null; });
    }
    return state.aiConfigLoad;
  }

  function refreshAiKeyHint() {
    el.aiClearKey.disabled = !state.aiConfig?.hasApiKey || state.aiClearKeyOnSave;
    el.aiKeyHint.textContent = state.aiClearKeyOnSave ? '保存后将清除 API Key。' : state.aiConfig?.hasApiKey
      ? `已保存 ${state.aiConfig.apiKeyMasked}。留空保留原 Key。` : '尚未保存 API Key。';
  }

  function populateAiSettings(config) {
    el.aiEnabled.checked = config.enabled;
    el.aiApiKey.value = '';
    state.aiClearKeyOnSave = false;
    refreshAiKeyHint();
    el.aiSettingsForm.elements.namedItem('ai-mode').value = config.mode;
    el.aiAutoAnalyze.checked = config.autoAnalyze;
  }

  function setAiSettingsBusy(busy, status = '', statusKind = '') {
    el.aiSettingsFields.disabled = busy;
    el.aiSettingsSave.disabled = busy;
    if (el.aiTest) el.aiTest.disabled = busy;
    el.aiSettingsStatus.classList.toggle('is-ok', statusKind === 'ok');
    el.aiSettingsStatus.classList.toggle('is-error', statusKind === 'error');
    el.aiSettingsStatus.textContent = status;
  }

  async function openAiSettings(trigger) {
    if (el.aiSettingsModal.open) return;
    state.aiSettingsTrigger = trigger;
    if (state.aiConfig) populateAiSettings(state.aiConfig);
    const busy = state.aiSettingsSaving || !state.aiConfig;
    setAiSettingsBusy(busy, state.aiSettingsSaving ? '正在保存…' : busy ? '正在读取设置…' : '');
    el.aiSettingsModal.showModal();
    if (!busy) return;
    if (state.aiSettingsSaving) return;

    try {
      const config = await loadAiConfig();
      if (!el.aiSettingsModal.open) return;
      populateAiSettings(config);
      setAiSettingsBusy(false);
      el.aiEnabled.focus();
    } catch (err) {
      if (el.aiSettingsModal.open) setAiSettingsBusy(true, `读取设置失败${err?.message ? `：${err.message}` : ''}`);
    }
  }

  async function saveAiSettings(event) {
    event.preventDefault();
    if (state.aiSettingsSaving || !state.aiConfig) return;
    const patch = {
      enabled: el.aiEnabled.checked,
      mode: el.aiSettingsForm.elements.namedItem('ai-mode').value,
      autoAnalyze: el.aiAutoAnalyze.checked
    };
    const key = el.aiApiKey.value.trim();
    if (key) patch.apiKey = key;
    else if (state.aiClearKeyOnSave) patch.clearApiKey = true;
    const previous = state.aiConfig;
    state.aiSettingsSaving = true;
    setAiSettingsBusy(true, '正在保存…');
    try {
      const config = await window.holdlab.saveAiConfig(patch);
      state.aiConfig = config;
      if (key || patch.clearApiKey || ['enabled', 'mode', 'baseUrl', 'resolvedModel'].some((field) => previous[field] !== config[field])) {
        state.aiAnalyzeSeq++;
        state.aiAnalysis = null;
      }
      renderAiCoachCard();
      maybeAutoAnalyze(state.view);
      if (el.aiSettingsModal.open) el.aiSettingsModal.close();
      showToast('AI 设置已保存');
    } catch (err) {
      const message = `保存 AI 设置失败${err?.message ? `：${err.message}` : ''}`;
      if (el.aiSettingsModal.open) setAiSettingsBusy(false, message, 'error');
      else showToast(message);
    } finally {
      state.aiSettingsSaving = false;
    }
  }

  async function testAiConnection() {
    if (state.aiSettingsSaving || typeof window.holdlab?.testAiConnection !== 'function') return;
    const overrides = {
      mode: el.aiSettingsForm.elements.namedItem('ai-mode').value,
      clearApiKey: state.aiClearKeyOnSave
    };
    const key = el.aiApiKey.value.trim();
    if (key) overrides.apiKey = key;
    setAiSettingsBusy(true, '正在测试连接…');
    try {
      const res = await window.holdlab.testAiConnection(overrides);
      if (!el.aiSettingsModal.open) return;
      if (res?.ok) {
        setAiSettingsBusy(false, res.message || '连接成功', 'ok');
      } else {
        setAiSettingsBusy(false, res?.error || '连接测试失败', 'error');
      }
    } catch (err) {
      if (el.aiSettingsModal.open) {
        setAiSettingsBusy(false, `连接测试失败${err?.message ? `：${err.message}` : ''}`, 'error');
      }
    }
  }

  function bindAiSettings() {
    const modal = el.aiSettingsModal;
    el.btnAiSettings.addEventListener('click', () => openAiSettings(el.btnAiSettings));
    el.aiSettingsCancel.addEventListener('click', () => modal.close());
    if (el.aiTest) el.aiTest.addEventListener('click', testAiConnection);
    el.aiSettingsForm.addEventListener('submit', saveAiSettings);
    el.aiClearKey.addEventListener('click', () => {
      el.aiApiKey.value = '';
      state.aiClearKeyOnSave = true;
      refreshAiKeyHint();
      el.aiApiKey.focus();
    });
    el.aiApiKey.addEventListener('input', () => {
      if (el.aiApiKey.value.trim()) state.aiClearKeyOnSave = false;
      refreshAiKeyHint();
    });
    modal.addEventListener('click', (event) => {
      if (event.target !== modal) return;
      const bounds = modal.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) modal.close();
    });
    modal.addEventListener('close', () => {
      el.aiApiKey.value = '';
      state.aiClearKeyOnSave = false;
      const trigger = state.aiSettingsTrigger;
      if (trigger?.isConnected) trigger.focus();
      else el.btnAiSettings.focus();
      state.aiSettingsTrigger = null;
    });
    loadAiConfig().catch(() => { /* Opening settings retries the read. */ });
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

  function signedAmount(amount) {
    return amount >= 0 ? `+${amount}` : String(amount);
  }

  function settlementAwards(view, winners) {
    const winnerBySeat = new Map(winners.map((winner) => [winner.seatIndex, winner]));
    const pots = view.settlement.pots || [];
    const awards = pots.flatMap((pot, index) => {
      const label = pot.potLabel || ((pot.potType === 'side' || (pot.potIndex ?? index) > 0) ? '边池' : '主池');
      const seats = pot.winners || [];
      return seats.map((seatIndex, place) => ({
        ...winnerBySeat.get(seatIndex),
        seatIndex,
        potOrder: index,
        label,
        handName: pot.winningHandName || winnerBySeat.get(seatIndex)?.handName,
        payout: pot.payouts?.[seatIndex] ??
          (Math.floor((pot.amount || 0) / seats.length) + (place < (pot.amount || 0) % seats.length ? 1 : 0))
      }));
    }).filter((award) => award.payout > 0);
    return awards.length ? awards : winners.filter((winner) => winner.payout > 0)
      .map((winner) => ({ ...winner, potOrder: 0, label: '底池' }));
  }

  function awardMessage(award, view) {
    let handName = award.handName;
    if (handName === '高牌') {
      const detail = view.seats?.[award.seatIndex]?.revealedHandStrength?.detail;
      const hand = view.settlement?.showdown?.find(entry => entry.seatIndex === award.seatIndex);
      handName = detail || protocol.describeRevealedHighCard(hand, hand?.holeCards);
    }
    return `${award.name}${handName ? ` 凭${handName}` : ''} 赢得${award.label} ${signedAmount(award.payout)}`;
  }

  function renderDealerSpeech(message) {
    const speech = el.dealerSpeech;
    speech.hidden = !message;
    if (speech.hidden) {
      if (state.dealerSpeechFrame !== null) cancelAnimationFrame(state.dealerSpeechFrame);
      state.dealerSpeechFrame = null;
      speech.textContent = '';
      return;
    }

    speech.textContent = message;
    if (state.dealerSpeechFrame === null && amRoomHost() && typeof window.HoldLab3D?.getAnchors === 'function') {
      state.dealerSpeechFrame = requestAnimationFrame(updateDealerSpeechProjection);
    }
  }

  function hideSettlementMessages() {
    el.showdownBanner.hidden = true;
    renderDealerSpeech('');
  }

  function renderShowdownBanner(view, winners = [], awards = []) {
    const banner = el.showdownBanner;
    const messages = awards.map((award) => awardMessage(award, view));
    const key = messages.length ? JSON.stringify([view.handId, messages]) : null;
    if (key === state.settlementMessageKey) return;
    state.settlementMessageKey = key;
    clearTimeout(state.settlementFadeTimer);
    clearTimeout(state.settlementHideTimer);
    clearChildren(banner);
    for (const notice of [banner, el.dealerSpeech]) notice.classList.remove('is-fading');
    if (!key) {
      hideSettlementMessages();
      return;
    }
    const featuredAwards = view.settlement?.reason === 'showdown'
      ? awards.filter(({ handName }) => ['四条', '同花顺', '皇家同花顺'].includes(handName)) : [];
    banner.hidden = featuredAwards.length === 0;
    for (const winner of winners) {
      const won = featuredAwards.filter((award) => award.seatIndex === winner.seatIndex);
      if (!won.length) continue;
      const summary = createEl('div', 'showdown-winner');
      const title = won.map((award) => awardMessage(award, view)).join(' · ');
      summary.appendChild(createEl('strong', 'showdown-title', `恭喜 ${title}！`));
      if (winner.bestFive?.length) {
        const cards = createEl('div', 'showdown-best-five');
        for (const card of winner.bestFive) cards.appendChild(renderCard(card, false, true));
        summary.appendChild(cards);
      }
      banner.appendChild(summary);
    }
    renderDealerSpeech(`恭喜 ${messages.join('；')}！`);
    state.settlementFadeTimer = setTimeout(() => {
      if (!banner.hidden) banner.classList.add('is-fading');
      el.dealerSpeech.classList.add('is-fading');
      state.settlementHideTimer = setTimeout(hideSettlementMessages, 220);
    }, 4200);
  }

  function updatePayoutHand(view, awards) {
    const key = awards.length ? view.handId : null;
    if (key === state.payoutHandKey) return false;
    state.payoutHandKey = key;
    clearTimeout(state.payoutTimer);
    clearChildren(el.payoutEffects);
    state.payoutEndsAt = 0;
    return key !== null;
  }

  function renderPot(view) {
    const amount = view?.phase === protocol.PHASES.HAND_OVER ? 0 : collectedPot(view);
    el.pot.textContent = String(amount);
  }

  function projectLegacySeatStack(anchors, seatIndex) {
    const seat = anchors?.seats?.[seatIndex];
    if (!anchors?.webgl || !visibleAnchor(seat) || !Number.isFinite(seat.headX) || !Number.isFinite(seat.headY)) return null;
    const { width, height, dealerPot, dealerSpeech } = anchors;
    if (!width || !height || !dealerPot || !dealerSpeech) return null;

    // Recover the current camera from the two dealer projections, then project the seat's stack.
    // The scene's public getAnchors predates getSeatStackScreenPos and has no stack entry.
    const pitch = 33.5 * Math.PI / 180;
    const sin = Math.sin(pitch);
    const cos = Math.cos(pitch);
    const plane = (height / 2) / Math.tan(27 * Math.PI / 180);
    const vertical = (point) => (height / 2 - point.y) / plane;
    const up = (y, z) => cos * y - sin * z;
    const depth = (y, z) => sin * y + cos * z;
    const potY = 0.88 + 0.42;
    const potZ = -3.9 * 0.59;
    const speechY = 3.65;
    const speechZ = -(3.9 + 0.48 + 1.02);
    const qPot = vertical(dealerPot);
    const qSpeech = vertical(dealerSpeech);
    const distance = (up(speechY, speechZ) - up(potY, potZ) +
      qSpeech * depth(speechY, speechZ) - qPot * depth(potY, potZ)) / (qSpeech - qPot);
    const shift = up(potY, potZ) - qPot * (distance - depth(potY, potZ));
    const headY = 2.82;
    const qHead = vertical({ y: seat.headY });
    const headZ = (up(headY, 0) - shift - qHead * (distance - depth(headY, 0))) / (sin - qHead * cos);
    const headX = (seat.headX - width / 2) * (distance - depth(headY, headZ)) / plane;
    const angle = Math.atan2(headZ / (3.9 + 0.48 + 1.24), headX / (5.2 + 0.48 + 1.24)) - 0.26;
    const stackX = Math.cos(angle) * 5.2 * 0.88;
    const stackZ = Math.sin(angle) * 3.9 * 0.88;
    const stackY = 0.88 + 0.16;
    const stackDepth = distance - depth(stackY, stackZ);
    return {
      x: width / 2 + plane * stackX / stackDepth,
      y: height / 2 - plane * (up(stackY, stackZ) - shift) / stackDepth
    };
  }

  function payoutStackPosition(seatIndex, stage, anchors) {
    const screen = state.scene3d?.getSeatStackScreenPos?.(seatIndex);
    if (screen?.visible !== false && Number.isFinite(screen?.x) && Number.isFinite(screen?.y)) {
      return { x: screen.x - stage.left, y: screen.y - stage.top };
    }
    const stack = projectLegacySeatStack(anchors, seatIndex);
    if (!Number.isFinite(stack?.x) || !Number.isFinite(stack?.y)) return null;
    const mount = el.scene3dMount.getBoundingClientRect();
    return { x: stack.x + mount.left - stage.left, y: stack.y + mount.top - stage.top };
  }

  function playPayoutEffects(view, awards) {
    const flightDuration = 1650;
    const potStagger = 550;
    const arrivalHold = 2200;
    const fadeDuration = 300;
    const stage = el.stageWrap.getBoundingClientRect();
    const source = stageBounds(el.pot, stage);
    const anchors = state.scene3d?.getAnchors?.();
    const arrivalOffsets = new Map();
    let lastDelay = 0;
    for (const award of awards) {
      if (!source) break;
      const stack = payoutStackPosition(award.seatIndex, stage, anchors);
      const slot = seatElement(award.seatIndex, view);
      const plaque = stageBounds(slot?.querySelector(award.seatIndex === view.viewerSeat ? '.my-plaque' : '.seat-card'), stage);
      if (!stack && !plaque) continue;
      const amount = signedAmount(award.payout);
      const label = view.settlement.pots?.length > 1 ? `${award.label} ${amount}` : amount;
      const fly = createEl('span', 'payout-flight-pill', label);
      const delay = award.potOrder * potStagger;
      lastDelay = Math.max(lastDelay, delay);
      fly.style.setProperty('--flight-duration', `${flightDuration}ms`);
      fly.style.setProperty('--flight-delay', `${delay}ms`);
      fly.style.setProperty('--arrival-hold', `${arrivalHold}ms`);
      fly.style.setProperty('--fade-duration', `${fadeDuration}ms`);
      el.payoutEffects.appendChild(fly);
      const x = (source.left + source.right) / 2;
      const y = (source.top + source.bottom) / 2;
      const cards = stageBounds(slot?.querySelector('.showdown-head-cards'), stage);
      const offset = arrivalOffsets.get(award.seatIndex) ?? 0;
      const { width, height } = fly.getBoundingClientRect();
      const targetX = stack?.x ?? clampCenter((plaque.left + plaque.right) / 2, width, 8, stage.width - 8);
      const targetTop = stack?.y ?? Math.min(plaque.top, cards?.top ?? plaque.top);
      const targetY = Math.max(8 + height / 2, targetTop - 6 - offset - height / 2);
      arrivalOffsets.set(award.seatIndex, offset + height + 4);
      fly.style.left = `${x}px`;
      fly.style.top = `${y}px`;
      fly.style.setProperty('--flight-x', `${targetX - x}px`);
      fly.style.setProperty('--flight-y', `${targetY - y}px`);
    }
    const duration = el.payoutEffects.childElementCount
      ? lastDelay + flightDuration + arrivalHold + fadeDuration : 0;
    state.payoutEndsAt = Date.now() + duration;
    updateStartButtons();
    state.payoutTimer = setTimeout(() => {
      clearChildren(el.payoutEffects);
      state.payoutEndsAt = 0;
      updateStartButtons();
    }, duration);
  }

  let buyInLater = false;
  function renderRebuy(view, seat, betweenHands) {
    const sng = view?.sng;
    const available = !!sng?.canReenter && !sng.reentryQueued;
    if (!available) buyInLater = false;
    const visible = !isWalking() && Number.isInteger(view?.viewerSeat) && (sng ? available : betweenHands && !!seat?.needsRebuy);
    el.rebuyAmount.hidden = Boolean(sng);
    el.rebuyPrompt.hidden = el.btnRebuy.hidden = buyInLater;
    $('btn-sng-resume').hidden = !buyInLater;
    $('btn-sng-later').hidden = $('btn-sng-decline').hidden = !available || buyInLater;
    el.btnRebuy.textContent = sng ? '买入参赛' : '重新买入';
    if (available) {
      const count = view.config.sng.entries - sng.rows.find(row => row.isSelf).entriesUsed;
      el.rebuyPrompt.textContent = '剩余 ' + count + ' 次 · 每次 ' + view.config.startingStack + ' 筹码';
      $('btn-sng-resume').textContent = '重新买入 · 剩 ' + count + ' 次';
    }
    if (visible && !sng) {
      const { startingStack, bigBlind } = view.config;
      if (el.rebuyCta.hidden) el.rebuyAmount.value = startingStack;
      el.rebuyAmount.min = bigBlind;
      el.rebuyAmount.max = startingStack;
      el.rebuyPrompt.textContent = `筹码已用完，请重新买入（最高 ${startingStack}）`;
    }
    el.rebuyCta.hidden = !visible;
    el.btnRebuy.disabled = state.pending || !isWsOpen();
  }

  function sngClock(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function updateSngTimers() {
    const view = state.view;
    const sng = view?.sng;
    if (!sng) return;
    const running = sng.phase === 'running';
    const offset = view.paused || sng.waitingForSeats ? 0 : performance.now() - state.viewReceivedAt;
    const remaining = !sng.nextBB ? '已封顶' : sng.perHand ? '每手升盲' : sngClock(sng.remainingMs - (running ? offset : 0));
    $('sng-remaining').textContent = running ? remaining : '—';
    $('sng-elapsed').textContent = sngClock(sng.elapsedMs + (running ? offset : 0));
    $('hud-sng-badge').textContent = sng.phase === 'waiting' ? 'SNG 待开赛' : sng.phase === 'finished'
      ? `冠军 · ${sng.rows.find((row) => row.rank === 1)?.nickname ?? '—'}`
      : `SNG 第 ${sng.level} 级 · ${remaining}`;
    if (!el.rebuyCta.hidden && sng.canReenter) {
      el.btnRebuy.disabled = $('btn-sng-decline').disabled = state.pending || !isWsOpen();
    }
  }

  let previousTournament = null;
  let noticeTimer;
  function usedAllEntries(view) {
    const row = view?.sng?.rows.find((entry) => entry.isSelf);
    return row?.out === true && row.entriesUsed >= view.config.sng.entries;
  }

  function resetTournamentNotice() {
    previousTournament = null;
    clearTimeout(noticeTimer);
    $('sng-notice').hidden = true;
  }

  function updateTournamentNotice(view) {
    const sng = view?.sng;
    const status = $('sng-eliminated');
    status.hidden = !usedAllEntries(view) && !sng?.reentryQueued;
    status.textContent = sng?.reentryQueued ? '已预约买入 · 下一手参赛' : '买入次数已用完';
    if (!sng || sng.phase === 'waiting') return resetTournamentNotice();
    const previous = previousTournament;
    previousTournament = sng;
    const winner = sng.phase === 'finished' && sng.rows.find((row) => row.rank === 1);
    const banner = $('sng-notice');
    if (winner && previous?.phase !== 'finished') {
      banner.classList.add('champion');
      banner.replaceChildren(createEl('small', '', 'SNG 冠军'),
        createEl('strong', '', '恭喜 ' + winner.nickname + ' 获得胜利！'));
    } else if (sng.phase === 'running' && previous && sng.level > previous.level) {
      const bb = protocol.blindLevel(view.config, sng.level).bb;
      banner.classList.remove('champion');
      banner.replaceChildren(createEl('small', '', '升盲 · 第 ' + sng.level + ' 级'),
        createEl('strong', '', (bb / 2) + ' / ' + bb + (view.config.bigBlind === bb ? '' : ' · 下一手生效')));
    } else return;
    clearTimeout(noticeTimer);
    banner.hidden = false;
    noticeTimer = setTimeout(() => { banner.hidden = true; }, winner ? 6500 : 2600);
  }

  function renderSng(view) {
    updateTournamentNotice(view);
    const sng = view?.sng;
    $('sng-panel').hidden = $('hud-sng-badge').hidden = !sng;

    if (!sng) return;
    $('sng-level').textContent = sng.phase === 'waiting' ? '等待房主开赛' : `第 ${sng.level} 级`;
    const scheduled = protocol.blindLevel(view.config, sng.level).bb;
    if (sng.phase === 'running' && scheduled !== view.config.bigBlind) {
      $('sng-level').textContent += ' · 下手 ' + (scheduled / 2) + ' / ' + scheduled;
    }
    $('sng-next-blinds').textContent = sng.nextBB ? `${sng.nextBB / 2} / ${sng.nextBB}` : '—';
    const levels = [];
    for (let level = 1; level <= 64; level++) {
      const current = protocol.blindLevel(view.config, level);
      if (!current || current.bb === levels.at(-1)?.bb) break;
      levels.push(current);
    }
    $('sng-blind-levels').replaceChildren(...levels.map(({ bb, minutes }, index) => {
      minutes = sng.minuteChanges?.findLast(change => change.level <= index + 1)?.minutes ?? minutes;
      const row = createEl('li', '', `${bb / 2} / ${bb} · ${sng.perHand ? '每手' : minutes + ' 分钟'}`);
      if (sng.level === index + 1) row.setAttribute('aria-current', 'step');
      return row;
    }));
    updateSngTimers();
  }

  function nextHandWaitMs(view) {
    if (view?.phase !== protocol.PHASES.HAND_OVER) return 0;
    if (Number.isFinite(view.nextHandRemainingMs)) {
      const elapsed = view.paused ? 0 : performance.now() - state.viewReceivedAt;
      return Math.max(0, view.nextHandRemainingMs - elapsed);
    }
    return Math.max(0, (view.nextHandAllowedAt || 0) - Date.now());
  }

  function updateStartButtons() {
    clearTimeout(state.nextHandTimer);
    const view = state.view;
    const tournament = view?.sng;
    const finished = tournament?.phase === 'finished';
    const floorDesk=isFloorPoker();
    const automatic = view?.phase === protocol.PHASES.HAND_OVER && !finished;
    const eligible = (view?.seats || []).filter(seat =>
      seat && (!automatic || seat.isAI || seat.connected) && (seat.stack > 0 || (seat.isAI && !tournament)));
    const seatedHuman = eligible.some(seat => !seat.isAI && seat.connected);
    const ready = eligible.length >= 2 && (tournament || seatedHuman || (!automatic && !state.welcome?.walk));
    const online = state.mode === 'online' && isWsOpen() && !state.hostHandoff;
    const wait = nextHandWaitMs(view);
    const host = floorDesk ? view?.canManageTable : amRoomHost(view);
    const restartWait = finished ? Math.max(wait, state.payoutEndsAt - Date.now()) : 0;
    const manual = view?.phase === protocol.PHASES.WAITING || finished;

    el.waitingCta.hidden = isWalking() || !Number.isInteger(view?.viewerSeat) || !manual || !host || !el.rebuyCta.hidden;
    el.btnStart.disabled = !manual || !host || !online || view?.paused || (!finished && !ready) || restartWait > 0;
    el.btnStart.textContent = restartWait > 0 ? '结算中' : finished ? '再来一场'
      : tournament?.phase === 'waiting' ? '设置并开赛' : '开始游戏';

    if (automatic && online) {
      el.turnText.textContent = view.paused || tournament?.waitingForSeats ? ''
        : tournament?.awaitingReentry ? '等待重入决定'
        : !ready ? '等待玩家入座或买入'
        : wait > 0 ? (Math.ceil(wait / 500) / 2) + ' 秒后自动发牌' : '等待发牌';
    }
    const remaining = automatic ? wait : restartWait;
    if (online && !view?.paused && remaining > 0) {
      state.nextHandTimer = setTimeout(updateStartButtons, Math.ceil(remaining % 500 || 500));
    }
  }

  function renderSettlementAndSidebar(view, derived) {
    const blindsStr = view && view.config ? `${view.config.smallBlind} / ${view.config.bigBlind}` : '—';
    const handStr = view && view.phase !== protocol.PHASES.WAITING && view.handId && view.sng?.phase !== 'waiting' ? `第 ${view.handId} 手` : '未开始';

    if (el.hudBlindsBadge) el.hudBlindsBadge.textContent = `盲注 ${blindsStr}`;
    if (el.hudHandBadge) el.hudHandBadge.textContent = handStr;
    el.roomCode.textContent = currentRoomCode();
    el.btnCopyRoomCode.disabled = el.roomCode.textContent === '—';
    renderNetworkMode();
    if (el.blindsText) el.blindsText.textContent = blindsStr;
    if (el.handText) el.handText.textContent = handStr;
    window.HoldLabPokerLedger.render(view,isWalking(),socialGame);

    const settlement = logic.describeSettlement(view);
    el.settlementPanel.hidden = !settlement;
    renderSettlementContent(el.settlement, settlement);
    if (settlement) {
      el.settlement.prepend(createEl('div', 'settlement-pot', `${settlement.title}（${settlement.reasonText}）`));
    }

    const amHost = state.mode === 'online' && amRoomHost(view);
    const floorDesk=isFloorPoker();
    const canManageTable=floorDesk?view?.canManageTable:amHost;
    renderRebuy(view, derived.me, !view || betweenHands(view));
    renderSng(view);
    const hostControlsEnabled = canManageTable && !state.hostHandoff && isWsOpen();
    $('btn-table-options').hidden = !canManageTable || !view;
    $('btn-table-options').disabled = !canManageTable || !!state.hostHandoff || !isWsOpen();
    if ($('table-options').open) {
      if (!hostControlsEnabled || canConfigure(view) === $('new-game-options').hidden) $('table-options').close();
      else refreshStartOption();
    }
    el.turnLimitWrap.hidden = !canManageTable;
    el.btnPauseToggle.hidden = !canManageTable || !view || (view.phase===protocol.PHASES.WAITING&&!view.paused);
    el.turnLimitSelect.disabled = !hostControlsEnabled;
    el.btnPauseToggle.disabled = !canManageTable || !!state.hostHandoff || !isWsOpen() || !!(view?.paused && view.waitReason);
    el.btnPauseToggle.textContent = view?.paused ? '继续牌局' : '暂停';
    el.btnPauseToggle.classList.toggle('is-paused', view?.paused === true);
    el.turnLimitSelect.value = String(turnTimeLimit(view));
    renderWalkRules(view, amHost, hostControlsEnabled);
    el.settlementTimes.hidden = !canManageTable || !view?.settlementTimes;
    el.settlementTimes.disabled = !hostControlsEnabled;
    if (!el.settlementTimes.hidden) {
      renderSettlementTimes(view.settlementTimes);
    }
    updateStartButtons();
    el.dealerPickerWrap.hidden = !canManageTable;
    el.dealerSelect.disabled = !hostControlsEnabled;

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
    if(isClubTable(socialGame)){renderWalkHud();return;}
    if($('table-options').open)renderTerminalSeats(state.view);
    const view = state.view;
    if (view && view.dealerAvatar && view.dealerAvatar !== state.dealerAvatar) {
      set3DDealer(view.dealerAvatar);
    }

    const derived = logic.deriveTableState(view, {
      pending: state.pending || view?.paused === true || !isWsOpen()
    });
    const avatar = derived.me?.avatar ?? (isWalking() ? state.conn?.avatar : null);
    el.avatarPickerWrap.hidden = !derived.me && !isWalking();
    el.myAvatarSelect.disabled = el.avatarPickerWrap.hidden || !!state.hostHandoff || !isWsOpen();
    if (avatar) el.myAvatarSelect.value = avatar;

    if (el.phaseLabel) el.phaseLabel.textContent = derived.phaseLabel;
    const hideTurnText = view?.paused || (isWalking() && view?.phase === protocol.PHASES.WAITING);
    el.turnText.textContent = view?.allInRunout ? '全下摊牌 · 逐街发牌' : hideTurnText ? '' : derived.turnText;
    el.pausedStatus.hidden = !view?.paused && !view?.sng?.waitingForSeats;
    el.pausedStatus.textContent = view?.waitReason || (view?.paused ? '牌局已暂停' : '比赛暂停 · 等待玩家回座');
    const settled = view?.phase === protocol.PHASES.HAND_OVER && view.settlement;
    const winners = settled ? logic.describeSettlementWinners(view) : [];
    const winningCardsBySeat = new Map(winners.map(({ seatIndex, bestFive }) => [seatIndex, new Set(bestFive)]));
    const awards = settled ? settlementAwards(view, winners) : [];
    const animatePayout = updatePayoutHand(view, awards);
    renderPot(view);

    renderBoard(view, new Set(winners.flatMap((winner) => winner.bestFive)));

    const choosingSeat = view?.viewerSeat === null && !state.welcome?.walk &&
      (view.joinSeats?.length > 0 || (view.sng ? view.sng.canSit : state.conn?.choosingSeat === true));
    const sng = view?.sng;
    const canReturn = view?.viewerSeat === null && Number.isInteger(view?.returnSeat ?? sng?.returnSeat);
    const unavailable = !isWsOpen() || Boolean(state.hostHandoff);
    el.btnStandUp.hidden = view?.viewerSeat == null || !!sng?.reentryQueued ||
      (!state.welcome?.walk && (sng?.phase !== 'running' || sng.canReenter));
    el.btnStandUp.disabled = unavailable;
    $('btn-return-seat').hidden = !canReturn || !!state.welcome?.walk;
    $('btn-return-seat').disabled = unavailable;
    $('btn-sng-withdraw').hidden = isWalking() || !Number.isInteger(view?.viewerSeat) || !sng?.canWithdraw;
    $('btn-sng-withdraw').disabled = unavailable || !!view?.paused || state.pending;
    renderWalkHud();
    if (state.addAiSeatIndex !== null &&
        (!canAddAi(view) || view.seats[state.addAiSeatIndex] !== null)) closeAddAiModal();

    state.seatCountdown = null;
    const leadingEquity = Math.max(...Object.values(view?.allInEquities || {})
      .map((entry) => entry?.equityPct).filter(Number.isFinite));
    const walkListScroll = isWalking() ? el.opponents.scrollTop : null;
    clearChildren(el.opponents);
    const count = view ? (view.config?.maxSeats || view.seats?.length || 2) : 0;
    for (let seatIndex = 0; seatIndex < count; seatIndex++) {
      if (seatIndex === view.viewerSeat) continue;
      const seat = view.seats?.[seatIndex];
      const slot = createEl('div', seat ? 'opponent-slot' : 'opponent-slot seat-empty');
      slot.dataset.seatIndex = seatIndex;
      const content = Number.isInteger(seat?.movedToSeat) && !seat.allIn ? null
        : seat ? renderSeatCard(seat, view, false, winningCardsBySeat.get(seatIndex), leadingEquity)
        : renderEmptySeat(view, seatIndex, choosingSeat);
      if (content) slot.appendChild(content);
      const revealedCards = content?.querySelector('.showdown-head-cards');
      if (revealedCards) slot.appendChild(revealedCards);
      el.opponents.appendChild(slot);
    }
    if (walkListScroll !== null) el.opponents.scrollTop = walkListScroll;

    clearChildren(el.mySeat);
    if (derived.me) {
      el.mySeat.appendChild(renderSeatCard(derived.me, view, true, winningCardsBySeat.get(view.viewerSeat), leadingEquity));
    }
    if (state.giftPicker && !state.giftPicker.anchor.isConnected) closeGiftPicker();

    updateTurnCountdown();
    if (hasTurnCountdown(view) && state.countdownInterval === null) {
      state.countdownInterval = setInterval(updateTurnCountdown, 250);
    }

    renderActionBar(view, derived);
    renderCoachPanel(view);
    renderSettlementAndSidebar(view, derived);
    renderShowdownBanner(view, winners, awards);
    renderTableBadges(view);
    sync3DView(view);
    syncStageAnchors();
    if (animatePayout) playPayoutEffects(view, awards);
  }

  function isWalking() {
    return state.mode === 'online' && state.welcome?.walk === true && !isFlatClubTable() && (socialFloor ? !clubSeated || carryingCue() : state.view?.viewerSeat === null);
  }

  function syncWalkScene() {
    if (!state.walkFrame) return;
    const selfUid = state.welcome?.clientUid ?? clientUid;
    if (isWalking() && walkYaw === null) {
      const actor = state.walkFrame.players?.find((player) => player.clientUid === selfUid);
      if (Number.isFinite(actor?.yaw)) walkYaw = actor.yaw;
    }
    state.scene3d?.updateWalk?.(state.walkFrame, selfUid);
    if (isWalking() && walkYaw !== null) state.scene3d?.setWalkYaw?.(walkYaw);
  }

  function renderWalkHud() {
    const walking = isWalking();
    if (!walking) {
      clearPeek();
      stopWalkingInput();
      walkYaw = null;
    }
    el.tableScreen.classList.toggle('inside-lift',walking&&(liftTravelling||state.walkFrame?.insideLift===true));
    refreshLiftControls();
    if (walking) {
      el.waitingCta.hidden = el.rebuyCta.hidden = $('btn-sng-withdraw').hidden = true;
    }
    el.walkHud.hidden = !walking || liftTravelling;
    el.walkControls.hidden = !state.welcome?.walk||isFlatClubTable();
    el.stageWrap.classList.toggle('is-walking', walking);
    if (walking && walkYaw === null && state.walkFrame) syncWalkScene();
    syncWalkPointerLock();
    if (!walking) return;
    const selfUid = state.welcome?.clientUid ?? clientUid;
    const actor = state.walkFrame?.players?.find((player) => player.clientUid === selfUid);
    const nearSeat = state.walkFrame?.nearSeat;
    const frame=state.walkFrame;
    const staminaMax = frame?.maxStamina ?? clubSnapshot?.walkRules?.maxStamina ?? state.view?.walkRules?.maxStamina ?? protocol.WALK_RULE_DEFAULTS.maxStamina;
    const stamina = actor?.stamina ?? staminaMax;
    el.walkStamina.max = staminaMax;
    el.walkStamina.value = stamina;
    el.walkStamina.closest('.walk-stamina').hidden = false;
    el.walkStamina.parentElement.classList.toggle('is-low', stamina < staminaMax * .16);
    el.walkStamina.parentElement.classList.toggle('is-running', !!actor?.running);
    const energy = (actor?.sprintExhausted ? '松开 Shift · ' : '') + Math.ceil(stamina);
    if (el.walkEnergyValue.textContent !== energy) el.walkEnergyValue.textContent = energy;
    $('walk-primary').textContent=playingPoolWithCue()?'近白球瞄准，其他时候挥杆':carryingCue()?'挥杆':'攻击';
    $('walk-use').textContent=playingPoolWithCue() && mahjongView?.canPlaceCue
      ? (mahjongView.ballInHand?.holding ? '沿桌移动，选好位置放下白球' : '走近并面向白球拾取')
      : '入座／电梯／桌边设置／拿放自由球';
    const interactionKey=el.btnWalkSit.querySelector('kbd');
    interactionKey.textContent='E';
    if(carryingCue()||isClubTable(socialGame)||!state.view||frame?.nearLift!=null||frame?.nearTerminal){
      el.walkBat.textContent=carryingCue()||socialGame==='pool'?'取放球杆':'取放物品';
      const cabin=frame?.nearLift!=null?frame.lifts?.[frame.nearLift]:null;
      const canPickFloor=liftCanOpen(cabin)&&frame.atKeypad;
      const canCall=liftCanCall(cabin)&&frame.atLiftCall;
      const canSet=!cabin&&frame?.nearTerminal;
      const canTakeCue=canPickUpCue()||canReturnCue();
      if(canTakeCue)interactionKey.textContent='F';
      const canSit=!carryingCue()&&!cabin&&!canSet&&socialGame!=='pool'&&nearSeat!=null;
      const control=canSet?'设置':canTakeCue?(carryingCue()?'还杆':'取杆'):canSit?'入座':'';
      const status=canPickFloor||canCall?'':canSet?(socialGame==='empty'?'按 E 为本层指定游戏':'按 E 打开牌桌设置'):canTakeCue?'球杆架':canSit?'按 E 入座':cabin?'':carryingCue()?
        (!playingPoolWithCue()?'持杆中 · 回 '+floorNumber(clubSnapshot.cueFloor)+'F 的球杆架还杆':mahjongView?.phase!=='playing'?'到壁画下的操作台按 E 开始比赛':''):
        socialGame==='empty'?'走到壁画下的终端选择游戏':socialGame==='pool'?'走到左侧球杆架按 F 取杆':'';
      el.walkStatus.textContent=status;
      el.btnWalkSit.hidden=!control||liftTravelling;
      el.btnWalkSit.disabled=el.btnWalkSit.hidden;
      $('walk-interaction').textContent=canPickFloor?'选层':canCall?'呼叫':control;
      return;
    }
    el.btnWalkSit.hidden=false;
    const { sng, seats } = state.view;
    const reserved = state.view.returnSeat ?? sng?.returnSeat;
    const openSeats = state.view.joinSeats ?? sng?.joinSeats;
    const canSit = openSeats ? openSeats.length > 0 : sng?.canSit !== false;
    const returning = Number.isInteger(nearSeat) && (reserved === nearSeat ||
      (reserved == null && !sng && seats[nearSeat]?.leftTable));
    const moving = sng?.moveSeats?.includes(nearSeat);
    const available = openSeats?.includes(nearSeat) ?? canSit;
    const seatAvailable = returning || moving || (available && Number.isInteger(nearSeat) && seats[nearSeat] === null);
    const peek = peekTarget();
    if (peekRequest && (peekRequest.seatIndex !== peek || peekRequest.handId !== state.view?.handId)) clearPeek();
    const canPeek = peek !== null;
    const watching = canPeek && peekRequest?.visible;
    const exhausted = usedAllEntries(state.view);
    const stunned = actor?.stun > 0;
    const pickupWait = state.walkFrame?.pickupRemainingMs ?? 0;
    const status = !isWsOpen() ? '连接已断开' :
      stunned ? '暂时无法行动' :
      pickupWait > 0 && !canPeek && !seatAvailable ? '重新拾棒还需 ' + (Math.ceil(pickupWait / 100) / 10).toFixed(1) + ' 秒' :
      canPeek ? state.view.seats[peek].nickname + ' · ' + (watching ? '正在看牌' : '可看牌') :
      sng?.phase === 'finished' && (canSit || Number.isInteger(reserved)) ? '比赛结束 · 入座后可再来一场' :
      exhausted ? '买入次数已用完 · 观战中' :
      sng?.reentryQueued ? '买入已预约 · 下一手参赛' :
      sng?.canReenter ? (seatAvailable ? '入座后可重新买入' : '走近座位，入座后可重新买入') :
      returning ? '可回原座' :
      moving ? '可换到 ' + (nearSeat + 1) + ' 号位' :
      seatAvailable ? (betweenHands(state.view) ? '可入座 · ' + (nearSeat + 1) + ' 号位' : '可入座 · 下一手开始参赛') :
      Number.isInteger(reserved) ? '回 ' + (reserved + 1) + ' 号位' + (canSit ? ' 或走近空座换座' : '') :
      !seats.includes(null) ? '牌桌已满，可在场内观战' :
      !canSit ? '观战中' : '走到空位旁即可入座';
    if (el.walkStatus.textContent !== status) el.walkStatus.textContent = status;
    const batStatus = actor?.bat ? '放下球棒' : state.walkFrame?.nearBat ? '拾取球棒' : '拾放球棒';
    if (el.walkBat.textContent !== batStatus) el.walkBat.textContent = batStatus;
    const action = canPeek ? (watching ? '收起' : '看牌') : returning ? '回座' : moving ? '换座' : '入座';
    if ($('walk-interaction').textContent !== action) $('walk-interaction').textContent = action;
    el.btnWalkSit.hidden = !seatAvailable && !canPeek;
    el.btnWalkSit.disabled = !isWsOpen() || el.btnWalkSit.hidden || stunned;
  }

  function canControlWalker() {
    return fogSidebar.hidden && !liftTravelling && !mahjongDialog.open && !worldPanel.open && isWalking() && walkYaw !== null && isWsOpen() && !state.hostHandoff && !document.hidden &&
      !$('room-settings').open && !$('table-options').open && !gameSettings?.open && !el.tableScreen.inert && !el.updateModal.open && !el.aiSettingsModal.open &&
      !el.handRanksModal.open && !el.standUpModal.open &&
      el.addAiModal.hidden && el.tagModal.hidden && el.leaveConfirmModal.hidden;
  }

  const walkStage = $('scene3d-mount');
  let walkYaw = null;
  let walkInputFrame = null;
  let lastWalkSendTime = -Infinity;
  let walkYawChanged = false;
  let frameTurn = 0;
  let firstLockedMove = true;
  const gameSettings = $('game-settings-modal');
  let walkLockPending = false;
  let walkUnlockPending = false;
  let walkLockNeedsClick = false;

  function hasWalkPointerLock() {
    return document.pointerLockElement === walkStage;
  }

  function releaseWalkPointerLock() {
    if (!hasWalkPointerLock() || walkUnlockPending) return;
    walkUnlockPending = true;
    clearLiftLook();
    document.exitPointerLock();
  }

  function syncWalkPointerLock(fromClick = false) {
    const locked = hasWalkPointerLock();
    if(liftTravelling&&isWalking()&&!walkLockNeedsClick)return;
    const canMove = canControlWalker();
    const focused=document.hasFocus()&&!document.hidden;
    // Walk frames can temporarily lack movement data. Keep an existing lock unless
    // the user opens UI, leaves walking, or the window actually loses focus.
    if(locked&&focused&&isWalking()&&fogSidebar.hidden&&!walkLockNeedsClick&&!el.tableScreen.inert&&
      el.leaveConfirmModal.hidden&&el.addAiModal.hidden&&el.tagModal.hidden&&!document.querySelector('dialog[open]')){
      el.walkLockHint.hidden=true;return;
    }
    const canLock = canMove && focused;
    if (!isWalking()) {
      walkLockNeedsClick = false;
    }
    if (!canLock || (walkLockNeedsClick && !fromClick)) {
      // The blur event clears pressed keys once. Passive room updates only sync the cursor.
      if (!canMove) stopWalkingInput();
      releaseWalkPointerLock();
    } else if (!document.pointerLockElement && !walkLockPending && !walkUnlockPending) {
      walkLockNeedsClick = false;
      walkLockPending = true;
      try {
        walkStage.requestPointerLock()?.catch(onWalkPointerLockError);
      } catch (_) {
        onWalkPointerLockError();
      }
    }
    el.walkLockHint.hidden = !canLock || (locked && !walkLockNeedsClick);
  }

  function onWalkPointerLockError() {
    walkLockPending = false;
    walkLockNeedsClick = isWalking();
  }

  function walkKeyDirection(positiveKey, positiveArrow, negativeKey, negativeArrow) {
    return Number(state.walkKeys.has(positiveKey) || state.walkKeys.has(positiveArrow)) -
      Number(state.walkKeys.has(negativeKey) || state.walkKeys.has(negativeArrow));
  }

  function turnWalker(delta) {
    if (delta === 0) return;
    const fullTurn = 2 * Math.PI;
    walkYaw = ((walkYaw + delta) % fullTurn + fullTurn) % fullTurn;
    walkYawChanged = true;
    state.scene3d?.setWalkYaw?.(walkYaw);
  }

  // Local hidden-window smoke fixture; production does not expose scene state.
  if(new URLSearchParams(location.search).has('smoke-lift')){
    window.__holdlabLiftSmoke={
      face(yaw){if(walkYaw!==null)turnWalker(yaw-walkYaw);},
      frame(){const i=liftIndex();return i==null?null:state.scene3d?.liftTestFrame?.(i);},
      pitch(v){liftPitch=v;clearLiftLook();refreshLiftControls();},
      look(){return liftPitch;},
      hit(){return hitLiftKey();},
      call(){return callLiftIndex();}
    };
  }
  // Open collapsed optional inputs before Chromium focuses a failed constraint.
  $('lobby').addEventListener('invalid',event=>{
    for(let detail=event.target.closest('details');detail;detail=detail.parentElement.closest('details'))detail.open=true;
  },true);

  function sendWalkInput({ attack = false, jump = false, pickup = false } = {}) {
    if (!isWalking() || walkYaw === null) return;
    const forward = walkKeyDirection('KeyW', 'ArrowUp', 'KeyS', 'ArrowDown');
    const right = walkKeyDirection('KeyD', 'ArrowRight', 'KeyA', 'ArrowLeft');
    const magnitude = Math.max(1, Math.hypot(forward, right));
    const yaw=poolUi?.movementYaw??walkYaw;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    if (sendWs({
      type: protocol.CLIENT_MSG.WALK_INPUT,
      dx: (forward * sin - right * cos) / magnitude,
      dz: (forward * cos + right * sin) / magnitude,
      yaw, attack, jump, pickup:!carryingCue()&&pickup,
      sprint: (state.walkKeys.has('ShiftLeft') || state.walkKeys.has('ShiftRight'))
    })) {
      lastWalkSendTime = performance.now();
      walkYawChanged = false;
    }
  }

  function scheduleWalkInput() {
    if (walkInputFrame === null && (state.walkKeys.size || walkYawChanged)) {
      walkInputFrame = requestAnimationFrame(updateWalkInput);
    }
  }

  function updateWalkInput(now) {
    walkInputFrame = null;
    frameTurn = 0;
    if (!canControlWalker()) {
      stopWalkingInput();
      return;
    }
    if ((state.walkKeys.size || walkYawChanged) && now - lastWalkSendTime >= WALK_SEND_INTERVAL) {
      sendWalkInput();
    }
    scheduleWalkInput();
  }

  function stopWalkingInput() {
    clearLiftLook();
    const shouldSend = state.walkKeys.size > 0 || walkYawChanged;
    state.walkKeys.clear();
    if (walkInputFrame !== null) cancelAnimationFrame(walkInputFrame);
    walkInputFrame = null;
    frameTurn = 0;
    if (shouldSend) sendWalkInput();
    walkYawChanged = false;
  }

  $('walk-seats').addEventListener('click', () => {
    const expanded = el.stageWrap.classList.toggle('show-walk-seats');
    $('walk-seats').setAttribute('aria-expanded', String(expanded));
  });

  let peekRequest = null;
  function clearPeek() {
    if (peekRequest) state.scene3d?.setPeekCards?.(null, null);
    peekRequest = null;
  }

  function peekTarget() {
    if (state.view?.seats?.[state.walkFrame?.nearSeat]?.leftTable) return null;
    const index = state.walkFrame?.nearPeekSeat;
    const seat = state.view?.seats?.[index];
    return isWalking() && Number.isInteger(index) && seat?.inHand && !seat.leftTable ? index : null;
  }

  function canPickUpCue(){
    const frame=state.walkFrame;
    return socialGame==='pool'&&!carryingCue()&&frame?.nearPoolCue&&frame.nearLift==null&&!frame.nearTerminal;
  }
  function canReturnCue(){return playingPoolWithCue()&&state.walkFrame?.nearPoolReturn===true;}
  function useNearbyItem(){
    if(!canControlWalker())return;
    if(carryingCue()){
      if(canReturnCue())sendWs({type:protocol.CLIENT_MSG.WORLD_INTERACT,poolCue:false});
      else showToast('请到 '+floorNumber(clubSnapshot.cueFloor)+'F 的球杆架旁按 F 还杆');
      return;
    }
    if(canPickUpCue())sendWs({type:protocol.CLIENT_MSG.WORLD_INTERACT,floorId:socialFloor,poolCue:true});
    else sendWalkInput({pickup:true});
  }
  function sitNearby() {
    if (!canControlWalker()) return;
    const call=callLiftIndex();
    if(call!=null){
      if(sendWs({type:protocol.CLIENT_MSG.WORLD_INTERACT,liftCall:call})){
        const notice={floor:socialFloor,index:call};liftCallNotice=notice;
        setTimeout(()=>{if(liftCallNotice===notice){liftCallNotice=null;refreshLiftControls();}},1400);
      }
      return;
    }
    if(liftIndex()!=null){activateLiftKey(hitLiftKey());return;}
    if(state.walkFrame?.nearLift!=null)return;
    if(carryingCue()&&!playingPoolWithCue()&&!state.walkFrame?.nearTerminal){showToast('请先回桌球层归还球杆，再入座');return;}
    if(socialGame==='pool'&&!state.walkFrame?.nearTerminal)return;
    if (socialGame!=='poker' || state.walkFrame?.nearTerminal) {sendWs({type:protocol.CLIENT_MSG.WORLD_INTERACT});return;}
    if (el.btnWalkSit.disabled) return;
    const seatIndex = peekTarget();
    if (seatIndex !== null) {
      if (peekRequest) {
        clearPeek();
        renderWalkHud();
      } else {
        const handId = state.view.handId;
        peekRequest = { seatIndex, handId, visible: false };
        if (!sendWs({ type: protocol.CLIENT_MSG.PEEK_CARDS, seatIndex, handId })) clearPeek();
      }
      return;
    }
    sendWs({ type: protocol.CLIENT_MSG.TAKE_SEAT, seatIndex: state.walkFrame.nearSeat });
  }

  function renderEmptySeat(view, seatIndex, choosingSeat) {
    const moving = !state.welcome?.walk && view.sng?.moveSeats?.includes(seatIndex);
    const available = (view.joinSeats ?? view.sng?.joinSeats)?.includes(seatIndex) ?? betweenHands(view);
    if (!moving && (choosingSeat ? !available || !isWsOpen() : !canAddAi(view))) return null;
    const label = moving ? '换座' : choosingSeat ? '+ 入座' : '+';
    const button = createEl('button', choosingSeat || moving ? 'seat-empty-btn is-seat-pick' : 'seat-empty-btn', label);
    button.disabled = !isWsOpen();
    button.type = 'button';
    const action = moving ? '换到此座位' : choosingSeat ? '入座' : '点击添加 AI';
    button.title = action;
    button.setAttribute('aria-label', `座位 ${seatIndex + 1} ${action}`);
    if (choosingSeat || moving) {
      button.addEventListener('click', () => sendWs({ type: protocol.CLIENT_MSG.TAKE_SEAT, seatIndex }));
    } else {
      button.addEventListener('click', () => openAddAiModal(seatIndex));
    }
    return button;
  }

  let reopenTableOptionsAfterAi = false;
  function openAddAiModal(seatIndex, fromOptions = false) {
    if (!canAddAi(state.view) || state.view.seats[seatIndex] !== null) return;
    reopenTableOptionsAfterAi = fromOptions;
    if (fromOptions) $('table-options').close();
    state.addAiSeatIndex = seatIndex;
    el.addAiForm.reset();
    setOverlayOpen(el.addAiModal, true);
    el.tableScreen.inert = true;
    el.addAiDifficulty.focus();
  }

  function closeAddAiModal(restoreFocus = false) {
    if (state.addAiSeatIndex === null) return;
    const seatIndex = state.addAiSeatIndex;
    state.addAiSeatIndex = null;
    setOverlayOpen(el.addAiModal, false);
    el.tableScreen.inert = false;
    const reopen = reopenTableOptionsAfterAi;
    reopenTableOptionsAfterAi = false;
    if (restoreFocus && reopen) openTableOptions(true);
    else if (restoreFocus) el.opponents.querySelector(`[data-seat-index="${seatIndex}"] .seat-empty-btn`)?.focus();
  }

  function submitAddAi(event) {
    event.preventDefault();
    const seatIndex = state.addAiSeatIndex;
    if (seatIndex === null || !canAddAi(state.view) || state.view.seats[seatIndex] !== null) return;
    if (sendWs({
      type: protocol.CLIENT_MSG.ADD_AI,
      seatIndex,
      difficulty: el.addAiDifficulty.value,
      avatar: el.addAiAvatar.value
    })) closeAddAiModal(true);
  }

  // ------------------------------------------------------------------ Player Tag Modal
  function openTagModal(seatIndex) {
    const view = state.view;
    if (!view || !Array.isArray(view.seats)) return;
    const seat = view.seats[seatIndex];
    if (!seat) return;

    const isMe = seatIndex === view.viewerSeat;
    state.tagModalSeatIndex = seatIndex;
    for (const section of el.tagModal.querySelectorAll('[data-opponent-only]')) section.hidden = isMe;
    const key = playerTagKey(seat);
    const saved = state.playerTags[key] || {};
    state.tagModalSelectedTag = saved.tagId || null;

    const av = avatarInfo(seat.avatar, seat.seatIndex);
    if (el.tagModalAvatar) {
      const avatar = el.tagModalAvatar;
      const canGift = canSendGiftTo(seatIndex, view);
      avatar.textContent = av.emoji;
      avatar.classList.toggle('is-gift-trigger', canGift);
      if (canGift) {
        avatar.tabIndex = 0;
        avatar.setAttribute('role', 'button');
        avatar.setAttribute('aria-label', `送礼给 ${seat.nickname || av.name}`);
        avatar.setAttribute('aria-expanded', 'false');
      } else {
        for (const attribute of ['tabindex', 'role', 'aria-label', 'aria-expanded']) avatar.removeAttribute(attribute);
      }
    }
    if (el.tagModalTitle) el.tagModalTitle.textContent = seat.nickname || `座位 ${seat.seatIndex + 1}`;
    if (el.tagModalSub) {
      const roleText = isMe ? (amRoomHost(view) ? '房主' : '玩家') : seat.isAI
        ? `AI 牌友 · ${difficultyLabel(seat.aiDifficulty) || '标准'}难度 · ${av.name}`
        : `人类玩家 · ${av.name}`;
      el.tagModalSub.textContent = roleText;
    }

    // Stats grid
    if (el.tagModalStats) {
      clearChildren(el.tagModalStats);
      const formatted = logic.formatPlayerStats(seat.stats);
      const items = formatted.summaryItems.slice(0, isMe ? 3 : undefined);
      if (isMe) {
        const total = seat.totalBuyIn ?? view.config?.startingStack ?? seat.stack;
        const { threeBetPct, threeBetCount, threeBetOpps } = seat.stats || {};
        const rate = threeBetPct ?? (threeBetOpps > 0 && Number.isFinite(threeBetCount)
          ? threeBetCount / threeBetOpps * 100 : null);
        items.push(
          { label: '3-Bet', value: Number.isFinite(rate) ? `${rate.toFixed(1)}%` : '—' },
          { label: '当前筹码', value: seat.stack },
          { label: '累计买入', value: total },
          { label: '重买次数', value: seat.rebuyCount ?? 0 },
          { label: '净盈亏', value: signedAmount(seat.netProfit ?? seat.stack - total) }
        );
      }
      for (const item of items) {
        const box = createEl('div', 'stat-box');
        box.appendChild(createEl('span', 'stat-box-label', item.label));
        box.appendChild(createEl('span', 'stat-box-val', item.value));
        el.tagModalStats.appendChild(box);
      }
    }

    // Tag picker buttons
    if (el.tagPicker && !isMe) {
      clearChildren(el.tagPicker);
      for (const tagDef of PLAYER_TAG_LIST) {
        const btn = createEl(
          'button',
          `tag-choice${state.tagModalSelectedTag === tagDef.id ? ' selected' : ''}`,
          tagDef.label
        );
        btn.type = 'button';
        btn.dataset.tag = tagDef.id;
        btn.setAttribute('aria-pressed', String(btn.classList.contains('selected')));
        btn.addEventListener('click', () => {
          state.tagModalSelectedTag = state.tagModalSelectedTag === tagDef.id ? null : tagDef.id;
          for (const child of el.tagPicker.children) {
            const selected = child.dataset.tag === state.tagModalSelectedTag;
            child.classList.toggle('selected', selected);
            child.setAttribute('aria-pressed', String(selected));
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
      el.tagModalClose.focus();
    }
  }

  function closeTagModal() {
    closeGiftPicker();
    const restoreFocus = state.tagModalSeatIndex != null && state.tagModalSeatIndex === state.view?.viewerSeat;
    state.tagModalSeatIndex = null;
    if (el.tagModal) el.tagModal.hidden = true;
    if (restoreFocus) el.mySeat.querySelector('.my-plaque')?.focus();
  }

  function saveTagModal(clearAll) {
    const view = state.view;
    if (state.tagModalSeatIndex === null || !view || !Array.isArray(view.seats)) {
      closeTagModal();
      return;
    }
    const seat = view.seats[state.tagModalSeatIndex];
    if (!seat || seat.seatIndex === view.viewerSeat) {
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
    if (!view || view.paused || state.pending) return;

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
    if (state.mode !== 'online' || state.view?.paused || !(isFloorPoker()?state.view?.canManageTable:amRoomHost()) || state.hostHandoff ||
        !isWsOpen() || (state.view?.phase !== protocol.PHASES.WAITING && state.view?.sng?.phase !== 'finished') ||
        nextHandWaitMs(state.view) > 0) return;
    sendWs({ type: state.view?.sng?.phase === 'finished' ? protocol.CLIENT_MSG.SNG_RESTART : protocol.CLIENT_MSG.START_HAND });
  }

  function submitRebuy() {
    const config = state.view?.config;
    if (!config || el.rebuyCta.hidden || el.btnRebuy.hidden || state.pending || !isWsOpen()) return;
    const { bigBlind, startingStack } = config;
    const sng = state.view.sng;
    const amount = sng ? startingStack : el.rebuyAmount.valueAsNumber;
    if (sng && el.btnRebuy.disabled) return;
    if (!sng && (!Number.isInteger(amount) || amount < bigBlind || amount > startingStack)) {
      showToast(`请输入 ${bigBlind} 到 ${startingStack} 之间的整数`);
      return;
    }
    if (sendWs({ type: protocol.CLIENT_MSG.REBUY, amount })) {
      state.pending = true;
      el.btnRebuy.disabled = true;
    }
  }

  // ------------------------------------------------------------------ WS client
  function stopP2p() {
    return window.holdlab?.p2pStop?.().catch((err) => console.warn('无法停止跨网直连', err));
  }

  function failP2pConnection(message) {
    closeWs();
    stopP2p();
    state.pending = false;
    if (state.welcome) {
      setConnectionStatus('房间连接失败', true, 'disconnected');
      showToast(message);
      renderTable();
    } else {
      state.conn = null;
      state.mode = 'lobby';
      setJoinStatus('');
      showScreen('lobby');
      setLobbyError(message);
    }
  }

  function failCloudConnection(message) {
    closeWs();
    state.pending = false;
    if (state.welcome) {
      setConnectionStatus('云端连接失败', true, 'disconnected');
      showToast(message);
      renderTable();
    } else {
      state.conn = null;
      state.mode = 'lobby';
      setJoinStatus('');
      showScreen('lobby');
      setLobbyError(message);
    }
  }

  function setRoomLookupStatus(message, reconnecting) {
    if (reconnecting) {
      setConnectionStatus(message, false, '');
      renderPing(null);
    } else setJoinStatus(message, true);
  }

  function showRoomLookupProgress(status) {
    const conn = state.roomLookup;
    if (!conn || conn !== state.conn || status?.role !== 'client' || status.roomCode !== conn.p2p.roomCode) return;
    let message;
    if (status.mode === 'eos') {
      message = status.state === 'ready' ? '已找到 EOS 房间，正在连接房主…' : status.state === 'starting' ? '正在登录 Epic EOS 并查找好友房…' : null;
    } else if (status.state === 'lan_search') {
      message = LAN_SEARCHING;
    } else if (status.state === 'starting') {
      message = status.connectedPeers > 0
        ? `已接入 ${status.connectedPeers} 个组网节点，正在连接房主…`
        : '局域网未发现，正在连接公共组网节点…';
    } else if (status.state === 'ready') {
      message = status.mode === 'lan' ? LAN_JOINING : P2P_JOINING;
    }
    if (message) setRoomLookupStatus(message, Boolean(state.welcome));
  }

  async function connectP2p(conn, reconnecting = false) {
    state.conn = conn;
    state.roomLookup = conn;
    setRoomLookupStatus(conn.p2p.transport === 'eos' ? '正在登录 Epic EOS 并查找好友房…' : LAN_SEARCHING, reconnecting);

    try {
      if (!window.holdlab?.p2pConnectRoom) throw new Error('请在桌面客户端中使用内置跨网直连');
      const result = await window.holdlab.p2pConnectRoom(conn.p2p);
      if (state.roomLookup !== conn || state.conn !== conn) return;
      if (!result?.ok || !result.localUrl) throw new Error(result?.error || '房间连接失败');
      conn.transportMode = result.mode === 'eos' ? 'eos' : result.mode === 'lan' ? 'lan' : 'p2p';
      setRoomLookupStatus(conn.transportMode === 'lan' ? LAN_JOINING : P2P_JOINING, reconnecting);
      connectWs({ ...conn, wsUrl: result.localUrl });
    } catch (err) {
      if (state.roomLookup === conn && state.conn === conn) failP2pConnection(err?.message || '房间连接失败');
    } finally {
      if (state.roomLookup === conn) state.roomLookup = null;
    }
  }

  function reconnectIdentity(roomCode) {
    const { nickname, avatar, playerToken, chooseSeat } = state.conn;
    return {
      roomCode, nickname, avatar, chooseSeat,
      playerToken: state.welcome?.playerToken || playerToken || readStoredValue(tokenStorageKey(roomCode))
    };
  }

  async function acceptHostHandoff(ws, msg) {
    if (state.hostHandoff || !msg.snapshot) return;
    const identity = reconnectIdentity(msg.roomCode);
    const enableP2p = Boolean(msg.snapshot.enableP2p);
    state.hostHandoff = ws;
    state.p2pStatus = null;
    el.btnLeave.disabled = true;
    showToast('原房主已离开，你已成为新房主，正在接管房间…');
    renderTable();
    let info;
    try {
      info = await window.holdlab.promoteToHost({ snapshot: msg.snapshot, enableP2p: false, startP2pLater: true });
      if (!info?.ok) throw new Error(info?.error || '无法启动接管房间');
      if (state.ws !== ws || !sendWs({
        type: protocol.CLIENT_MSG.HOST_HANDOFF_ACK,
        lanUrl: info.lanInviteUrl,
        shareCode: info.shareCode
      })) throw new Error('与原房主的连接已断开');

      // Let the old host finish shutting down EasyTier before claiming its virtual IP.
      await new Promise((resolve) => setTimeout(resolve, 450));
      const p2p = enableP2p ? window.holdlab.startHostP2p({
        roomCode: info.roomCode, roomPort: info.port, customPeers: msg.snapshot.p2pPeers
      }).catch((err) => ({ ok: false, error: err?.message || '无法启动跨网直连' })) : null;
      if (!enableP2p) stopP2p();
      const roomInfo = { ...info, enableP2p, p2p: enableP2p ? { state: 'starting', mode: msg.snapshot.transport } : null };
      state.isHost = true;
      state.roomInfo = roomInfo;
      connectWs({ ...identity, wsUrl: info.localUrl, hostKey: info.hostKey });
      if (p2p) {
        void p2p.then((status) => {
          if (state.roomInfo !== roomInfo) return;
          roomInfo.p2p = status;
          renderNetworkMode();
        });
      }
    } catch (err) {
      if (info?.ok) await window.holdlab.stopRoom().catch(() => {});
      if (!isWsOpen()) setConnectionStatus('连接已断开', true, 'disconnected');
      showToast(`接管房间失败：${err?.message || err}`);
    } finally {
      state.hostHandoff = null;
      el.btnLeave.disabled = false;
      if (state.mode === 'online') renderTable();
    }
  }

  function reconnectAfterMigration(msg) {
    const roomCode = msg.roomCode;
    const target = protocol.parseRoomCodeTarget(msg.shareCode || roomCode);
    const conn = {
      ...reconnectIdentity(roomCode),
      p2p: { roomCode, targetPort: target?.port ?? protocol.DEFAULT_PORT, customPeers: state.conn.p2p?.customPeers, transport: state.conn.p2p?.transport }
    };
    const oldRoomClosesAt = Date.now() + 300;
    closeWs();
    state.isHost = false;
    state.roomInfo = null;
    state.conn = conn;
    state.pending = true;
    setConnectionStatus('正在重新连接…', false, '');
    renderPing(null);
    showToast(`房主已变更为 ${msg.newHostName}，正在无缝重连…`);
    renderTable();

    function discoverNewHost() {
      closeWs();
      renderPing(null);
      state.conn = conn;
      // The original server briefly remains discoverable under the same room code.
      setTimeout(() => {
        if (state.conn === conn) connectP2p(conn, true);
      }, Math.max(0, oldRoomClosesAt - Date.now()));
    }

    const lanUrl = typeof msg.lanUrl === 'string' && URL.canParse(msg.lanUrl) ? new URL(msg.lanUrl) : null;
    if (conn.p2p.transport !== 'eos' && lanUrl && (lanUrl.protocol === 'ws:' || lanUrl.protocol === 'wss:')) {
      connectWs({ ...conn, wsUrl: lanUrl.href, transportMode: 'lan' }, { onJoinFailure: discoverNewHost });
    } else {
      discoverNewHost();
    }
  }

  function connectWs(conn, { onJoinFailure } = {}) {
    closeWs();
    el.tableScreen.classList.toggle('club-pending',!!(conn.walkEnabled||conn.flatTable||conn.fromSave));
    const cloud = conn.cloud;
    state.conn = { ...conn, awaitingCloudWelcome: Boolean(cloud) };
    state.closingIntentionally = false;
    state.mode = 'online';
    state.pending = true;
    const connectionText = cloud ? '正在连接云端服务器…' : conn.transportMode === 'lan' ? LAN_JOINING : conn.p2p ? P2P_JOINING : '连接中…';
    setConnectionStatus(connectionText, false, '');

    let lastFogPhase, lastPokerHand;
    let ws;
    try {
      ws = new WebSocket(conn.wsUrl);
    } catch (err) {
      state.pending = false;
      if (cloud) {
        failCloudConnection('无法打开云端服务器连接');
      } else if (onJoinFailure) {
        onJoinFailure();
      } else if (conn.p2p) {
        failP2pConnection('无法建立房间连接，请重试');
      } else if (!state.welcome) {
        state.mode = 'lobby';
        setJoinStatus('');
        showScreen('lobby');
        setLobbyError(`连接地址无效：${err && err.message ? err.message : err}`);
      } else {
        setConnectionStatus('连接失败', true, 'disconnected');
        showToast('无法建立 WebSocket 连接');
      }
      return;
    }

    state.ws = ws;
    if (state.welcome) renderPing(null);
    let awaitingWelcome = true;
    let cloudReady = null;
    const cloudFailure = (message) => {
      clearTimeout(joinTimeout);
      failCloudConnection(message);
    };
    const joinTimeout = cloud || conn.p2p || onJoinFailure ? setTimeout(() => {
      if (state.ws !== ws || !awaitingWelcome) return;
      if (cloud) cloudFailure('进入云端房间超时，请检查网络后重试');
      else if (onJoinFailure) onJoinFailure();
      else failP2pConnection('进入房间超时，请确认房主仍在开桌');
    }, cloud ? cloudRoom.JOIN_TIMEOUT_MS : onJoinFailure ? 1500 : conn.transportMode === 'eos' ? 24000 : 12000) : null;

    function sendCloudBootstrap(payload) {
      try { ws.send(JSON.stringify(payload)); }
      catch (_) { cloudFailure('云端连接已断开，请重试'); }
    }

    function sendJoin() {
      const joinMsg = {
        type: protocol.CLIENT_MSG.JOIN,
        walk: state.conn.walkEnabled ?? true,
        clientUid,
        nickname: state.conn.nickname,
        roomCode: state.conn.roomCode
      };
      if (state.conn.avatar) joinMsg.avatar = state.conn.avatar;
      if (state.conn.chooseSeat) joinMsg.chooseSeat = true;
      if (state.conn.playerToken) joinMsg.playerToken = state.conn.playerToken;
      if (state.conn.hostKey) joinMsg.hostKey = state.conn.hostKey;
      if (cloud) sendCloudBootstrap(joinMsg);
      else sendWs(joinMsg);
    }

    function startPing() {
      renderPing(null);
      const ping = () => {
        if (state.ws === ws) sendWs({ type: protocol.CLIENT_MSG.PING || 'ping', ts: Date.now() });
      };
      ping();
      state.pingTimer = setInterval(ping, 3000);
    }

    ws.addEventListener('open', () => {
      if (state.ws !== ws) return;
      if (cloud) sendCloudBootstrap(cloudRoom.hello(conn, clientUid));
      else {
        sendJoin();
        startPing();
      }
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

      if (cloud && awaitingWelcome) {
        if (msg.type === 'cloud_error') {
          cloudFailure(cloudRoom.failureMessage(msg.message, '无法进入云端房间'));
          return;
        }
        if (!cloudReady) {
          cloudReady = cloudRoom.ready(msg, conn.roomCode, conn.roomId);
          if (!cloudReady) {
            cloudFailure('服务器未返回有效的云端房间信息');
            return;
          }
          Object.assign(state.conn, cloudReady, { cloud: {} });
          if (!cloudReady.hostKey) {
            state.conn.playerToken ||= cloudPlayerTokens.get(cloudTokenKey(conn.wsUrl, cloudReady.roomId));
            if (!state.conn.playerToken && window.holdlab?.recallCloudPlayer) {
              // A restored room has a fresh instance ID. Only the gateway can name
              // earlier cloud instances from an authenticated, sealed checkpoint.
              const lookup = async () => {
                const sources = Array.isArray(msg.resumeFrom) ? msg.resumeFrom.slice(0,32).filter(id =>
                  typeof id === 'string' && /^room-[a-f0-9]{12}$/.test(id)) : [];
                for (const roomId of [cloudReady.roomId, ...sources]) {
                  if (state.ws !== ws || !awaitingWelcome) return null;
                  const token = cloudPlayerTokens.get(cloudTokenKey(conn.wsUrl, roomId)) ||
                    await window.holdlab.recallCloudPlayer({ address: conn.wsUrl, roomId, clientUid });
                  if (token) return token;
                }
                const localCode = cloudRoom.normalizeRoomCode(msg.localSourceCode);
                return localCode ? readStoredValue(tokenStorageKey(localCode)) : null;
              };
              lookup().catch(() => null).then(token => {
                if (state.ws !== ws || !awaitingWelcome || ws.readyState !== WebSocket.OPEN) return;
                if (token) state.conn.playerToken = token;
                sendJoin();
              });
              return;
            }
          }
          sendJoin();
          return;
        }
        if (msg.type === protocol.SERVER_MSG.WELCOME &&
            (msg.roomId !== cloudReady.roomId || msg.roomCode !== cloudReady.roomCode)) {
          cloudFailure('服务器返回的房间与已选房间不符');
          return;
        }
        if (msg.type !== protocol.SERVER_MSG.WELCOME && msg.type !== protocol.SERVER_MSG.ERROR) return;
      }

      switch (msg.type) {
        case protocol.SERVER_MSG.WELCOME: {
          const firstWelcome = awaitingWelcome;
          if (awaitingWelcome && onJoinFailure &&
              (msg.roomId !== state.welcome?.roomId || msg.seatIndex !== state.welcome?.seatIndex)) {
            onJoinFailure();
            break;
          }
          clearTimeout(joinTimeout);
          if (awaitingWelcome && (!el.btnJoinCancel.hidden || !el.btnCreateCancel.hidden)) setJoinStatus('');
          if (awaitingWelcome && onJoinFailure) stopP2p();
          stopWalkingInput();
          walkYaw = null;
          clearPeek();
          state.walkFrame = null;
          if (state.view?.viewerSeat !== msg.seatIndex || state.welcome?.roomId !== msg.roomId) {
            state.view = null;
          }
          awaitingWelcome = false;
          state.conn.awaitingCloudWelcome = false;
          if (cloud && firstWelcome) startPing();
          state.welcome = msg;
          state.isHost = !!msg.isHost;
          state.conn.walkEnabled = !!msg.walk;
          state.conn.playerToken = msg.playerToken;
          if (cloud) delete state.conn.hostKey;
          state.conn.roomCode = msg.roomCode;
          state.conn.choosingSeat = msg.seatIndex === null && msg.choosingSeat === true;
          if (cloud && msg.playerToken) {
            const key = cloudTokenKey(conn.wsUrl, msg.roomId);
            if (cloudPlayerTokens.get(key) !== msg.playerToken) {
              cloudPlayerTokens.set(key, msg.playerToken);
              window.holdlab?.rememberCloudPlayer?.({ address: conn.wsUrl, roomId: msg.roomId,
                clientUid, playerToken: msg.playerToken }).catch(() => {});
            }
          } else if (!cloud && msg.roomCode && msg.playerToken && (msg.seatIndex != null || msg.walk)) {
            storeValue(tokenStorageKey(msg.roomCode), msg.playerToken);
          }
          setConnectionStatus(msg.reconnected ? '已重连' : '已连接', false, 'online');
          setLobbyError('');
          if (!msg.walk) {
            el.tableScreen.classList.remove('club-pending');
            showScreen('table');
          }
          if (state.conn.fromSave) {
            state.conn.fromSave=false;showToast('已恢复房间，进行中的对局已暂停');
          } else if (msg.reconnected) {
            showToast(msg.seatIndex == null ? '已重新连接房间' : '已重新连接并恢复原座位');
          }
          if(!msg.walk)renderTable();
          break;
        }
        case protocol.SERVER_MSG.NICKNAME_UPDATED:
          if(state.conn&&msg.nickname){
            nicknameInput.value=state.conn.nickname=el.createNick.value=el.joinNick.value=msg.nickname;
            if(el.aiNick)el.aiNick.value=msg.nickname;
            finishRename('昵称已保存');
          }
          break;
        case protocol.SERVER_MSG.FLOOR_STATE:
          clubSnapshot = msg;
          setSocialFloor(msg.floor, msg.seated, msg.game);
          el.tableScreen.classList.remove('club-pending');
          voice.setScope(msg.crossFloor === true, msg.isHost === true);
          voice.setCodecAvailability(msg.voiceOpus === true);
          if (typeof msg.voiceOpus === 'boolean' && state.ws !== voiceCodecsSocket) {
            voiceCodecsSocket = ws;
            voice.supportsOpus().then(opus => {
              if (state.ws === ws && opus) sendWs({type:protocol.CLIENT_MSG.VOICE_PRESENCE,opus});
            });
          }
          voice.setMembers(msg.members,state.welcome?.clientUid);
          updateRoomSettings();refreshLiftControls();
          voice.retain(new Set(msg.members.filter(m => msg.crossFloor || m.floor === msg.floor).map(m => m.uid)));
          break;
        case protocol.SERVER_MSG.FLOOR_NOTICE:
          if(roomSettings.open){$('room-floor-status').textContent=msg.message;$('room-floor-status').hidden=false;}
          else showToast(msg.message);
          break;
        case protocol.SERVER_MSG.WORLD_PANEL:
          if(msg.floor===socialFloor&&msg.panel==='table'&&!liftTravelling&&state.walkFrame?.nearLift==null)openTableOptions();
          break;
        case protocol.SERVER_MSG.LIFT_RIDE:
          liftTravelling=msg.phase!=='arrived';

          if(liftTravelling){stopWalkingInput();fogUi?.dismiss();if(worldPanel.open)worldPanel.close();}
          updateRoomSettings();renderWalkHud();
          window.HoldLabAudio?.playLift?.(!liftTravelling);
          break;
        case protocol.SERVER_MSG.FOG_STATE: {
          if(socialGame!=='fogbell'||!acceptsFogView(msg,socialFloor,clubSeated,state.welcome?.clientUid??clientUid))break;
          const fresh=!fogView||fogView.revision!==msg.revision||fogView.canManage!==msg.canManage||fogView.canStart!==msg.canStart||fogView.waitReason!==msg.waitReason;
          if (fogView && lastFogPhase && lastFogPhase !== msg.phase && ['day','night'].includes(msg.phase)) {
            window.HoldLabAudio?.playClocktowerPhase?.(msg.phase);
          }
          lastFogPhase = msg.phase;
          fogView=msg;
          syncFogStand();
          fogUi?.update(msg);
          $('btn-table-options').hidden=!msg.canManage;
          $('btn-table-options').disabled=liftTravelling||!isWsOpen();
          if(fresh&&worldPanel.open&&worldPanelState?.game==='fogbell')renderWorldPanel();
          syncFloorScene();voice.update();
          break;
        }
        case protocol.SERVER_MSG.POOL_STATE:
        case protocol.SERVER_MSG.MAHJONG_STATE:
          if(socialFloor!==msg.floorId||(msg.type===protocol.SERVER_MSG.POOL_STATE?socialGame!=='pool':!isMahjongGame(socialGame)))break;
          mahjongView = msg;
          if(worldPanel.open&&socialGame==='pool')worldPanelState?.updatePool?.(msg);
          if(socialGame==='pool')updatePoolButtons();
          else $('mj-end').hidden=!(msg.canManage&&msg.phase==='playing');
          if(mahjongDialog.open&&(!msg.canManage||msg.phase!=='playing'||msg.roundId!==mahjongConfirm?.roundId))mahjongDialog.close('cancel');
          mahjongUi?.update(msg);
          poolUi?.update(msg);
          if(carryingCue()&&!msg.moving)renderWalkHud();
          syncFloorScene();
          if(!msg.moving)voice.update();
          break;
        case protocol.SERVER_MSG.VOICE_FRAME:
          voice.receive(msg);
          break;
        case protocol.SERVER_MSG.STATE: {
          if (socialGame !== 'poker' || (msg.floorId ?? 1) !== (socialFloor || 1)) break;
          state.pending = false;
          if (msg.view.phase === protocol.PHASES.WAITING && state.view?.phase !== msg.view.phase) clearPeek();
          if (state.view && lastPokerHand === msg.view.handId && !state.view.allInRunout && msg.view.allInRunout) {
            window.HoldLabAudio?.playPokerAllIn?.();
          }
          if (state.view && msg.view.canRemoveAI && msg.view.sng && !$('table-options').open && lastPokerHand === msg.view.handId) {
            const queued = msg.view.seats.find((seat, i) => seat?.pendingRemoval &&
              state.view.seats[i]?.aiId === seat.aiId && !state.view.seats[i]?.pendingRemoval);
            if (queued) showToast(`${queued.seatIndex + 1} 号位 · ${queued.nickname} 将在本手结算后移除`);
          }
          lastPokerHand = msg.view.handId;
          playTableAudio(state.view, msg.view);
          playFoldEffects(state.view, msg.view);
          state.view = msg.view;
          state.viewReceivedAt = performance.now();
          state.isHost = Boolean(state.view?.isHost ?? state.view?.seats?.[state.view.viewerSeat]?.isHost);
          showScreen('table');
          renderTable();
          if (state.conn.startPracticeSng && state.isHost && state.view.viewerSeat!==null && state.view.sng?.phase === 'waiting') {
            state.conn.startPracticeSng = false;
            requestStartHand();
          }
          break;
        }
        case protocol.SERVER_MSG.PEEK_CARDS:
          if(msg.floorId!=null&&msg.floorId!==(socialFloor||1))break;
          if (!peekRequest || msg.handId !== peekRequest.handId || msg.handId !== state.view?.handId) break;
          if (peekTarget() !== msg.seatIndex || msg.seatIndex !== peekRequest.seatIndex ||
              !Array.isArray(msg.cards) || msg.cards.length !== 2) {
            clearPeek();
          } else {
            state.scene3d?.setPeekCards?.(msg.seatIndex, msg.cards);
            peekRequest.visible = true;
          }
          renderWalkHud();
          break;
        case protocol.SERVER_MSG.WALK_STATE:
          if ((msg.floor || 1) !== (socialFloor || 1)) break;
          state.walkFrame = msg;
          poolUi?.updateWalk(msg);
          voice.update();
          playWalkAudio(msg);
          syncWalkScene();
          renderWalkHud();
          break;
        case protocol.SERVER_MSG.GIFT_EVENT:
          if(msg.floorId!=null&&msg.floorId!==(socialFloor||1))break;
          playGiftEffect(msg);
          break;
        case protocol.SERVER_MSG.HOST_HANDOFF:
          if (!cloud) acceptHostHandoff(ws, msg);
          break;
        case protocol.SERVER_MSG.HOST_MIGRATED:
          if (!cloud) reconnectAfterMigration(msg);
          break;
        case protocol.SERVER_MSG.ROOM_CLOSED:
          returnToLobby();
          if (!cloud) stopP2p();
          showToast('房间已关闭');
          break;
        case protocol.SERVER_MSG.ERROR: {
          if(msg.request===protocol.CLIENT_MSG.SET_NICKNAME){finishRename(msg.message||'昵称未保存');break;}
          if (submittedRules) editWalkRules();
          state.pending = false;
          const errText = msg.message || msg.code || '操作失败';
          if (awaitingWelcome && cloud) {
            cloudFailure(cloudRoom.failureMessage(errText, '无法进入云端房间'));
          } else if (awaitingWelcome && onJoinFailure) {
            onJoinFailure();
          } else if (awaitingWelcome && conn.p2p) {
            failP2pConnection(errText);
          } else if (!state.welcome) {
            closeWs();
            state.mode = 'lobby';
            setJoinStatus('');
            showScreen('lobby');
            setLobbyError(errText);
          } else {
            showToast(errText);
            renderTable();
          }
          break;
        }
        case protocol.SERVER_MSG.PONG || 'pong':
          if (state.pingTimer !== null && Number.isFinite(msg.ts)) {
            const rtt = Math.max(1, Math.round(Date.now() - msg.ts));
            renderPing(rtt);
          }
          break;
        default:
          break;
      }
    });

    ws.addEventListener('close', async (event) => {
      clearTimeout(joinTimeout);
      // The old server terminates its sockets before loadRoomSlot resolves.
      // Don't tear down the dialog (and invalidate its IPC result) mid-swap.
      if (!cloud && state.ws === ws && roomSaves.loading) await roomSaves.loading;
      if (state.ws !== ws) return;
      if (cloud && awaitingWelcome) {
        cloudFailure('云端连接已断开，请检查网络后重试');
        return;
      }
      if (isFloorPoker() || socialGame!=='poker') showScreenAfterFloorDisconnect();
      else setSocialFloor(0);
      stopPing();
      stopTurnCountdown();
      state.ws = null;
      state.pending = false;

      if (state.closingIntentionally || state.mode !== 'online') return;
      if (state.hostHandoff === ws) return;

      if (awaitingWelcome && onJoinFailure) {
        onJoinFailure();
      } else if (awaitingWelcome && conn.p2p) {
        failP2pConnection('房间连接已断开，请确认房主仍在开桌');
      } else if (!state.welcome) {
        state.mode = 'lobby';
        setJoinStatus('');
        showScreen('lobby');
        setLobbyError('无法连接到房间，请确认房间信息和网络状态');
      } else {
        setConnectionStatus('连接已断开', true, 'disconnected');
        const previous = state.conn;
        if (event.code === 1006 && previous?.playerToken && (previous.cloud || (previous.p2p && !state.isHost))) {
          showToast('网络中断，正在尝试恢复座位…');
          setTimeout(() => {
            if (state.conn === previous && !state.ws && !state.roomLookup && state.mode === 'online' && !state.closingIntentionally) {
              if (previous.cloud) connectWs(previous);
              else connectP2p(previous, true);
            }
          }, 1200);
        } else showToast('连接已断开，可点击「重新连接」恢复原座位');
        renderTable();
      }
    });

    ws.addEventListener('error', () => {
      if (state.ws === ws && cloud && awaitingWelcome) cloudFailure('无法连接云端服务器，请检查网络后重试');
      // Established sockets and local connections are handled by the close event.
    });
  }

  // ------------------------------------------------------------------ lobby submit handlers
  function updateBlinds(input, hint, commit = false) {
    const blinds = protocol.normalizeBlinds({ bigBlind: input.valueAsNumber });
    if (commit && input.value !== '') input.value = blinds.bigBlind;
    hint.textContent = `小盲 ${blinds.smallBlind} / 大盲 ${blinds.bigBlind}`;
    return blinds;
  }

  function bindBlindInput(form, input, hint) {
    // Validate the remaining fields after normalizing BB, including submits made with Enter.
    form.noValidate = true;
    input.addEventListener('input', () => updateBlinds(input, hint));
    input.addEventListener('change', () => updateBlinds(input, hint, true));
    updateBlinds(input, hint);
  }

  async function handleAiQuickStart(event) {
    event.preventDefault();
    if (el.btnJoin.disabled || el.btnCreate.disabled || el.btnAiStart.disabled) return;
    setLobbyError('');

    const nickname = (el.aiNick ? el.aiNick.value : '').trim() || '牌手';
    const avatar = (el.aiAvatar && el.aiAvatar.value) || 'shiba';
    const aiCount = Math.max(1, Math.min(protocol.MAX_SEATS - 1, Math.floor(Number(el.aiCount ? el.aiCount.value : 3))));
    const aiDifficulty = (el.aiDifficulty && el.aiDifficulty.value) || 'standard';
    const dealerAvatar = DEALER_LIST[0].id;
    const blinds = updateBlinds(el.aiBb, el.aiBlindsHint, true);
    if (!el.formAi.reportValidity()) return;
    const tournament = readAiTournament(blinds);
    if (!tournament) return;
    const turnTimeLimitSec = protocol.DEFAULT_CONFIG.turnTimeLimitSec;
    const walkEnabled = $('ai-presentation').value==='walk';
    const startingStack = Math.floor(Number(el.aiStack ? el.aiStack.value : 2000));

    if (startingStack < blinds.bigBlind) {
      setLobbyError('初始筹码不能小于大盲');
      return;
    }
    if (!window.holdlab || typeof window.holdlab.createRoom !== 'function') {
      setLobbyError('当前环境不支持创建本地 AI 牌桌，请在桌面客户端中运行');
      return;
    }

    if (el.btnAiStart) el.btnAiStart.disabled = true;
    try {
      const info = await window.holdlab.createRoom({
        ...blinds,
        turnTimeLimitSec,
        startingStack,
        port: 0,
        maxSeats: aiCount + 1,
        aiCount,
        aiDifficulty,
        dealerAvatar,
        ...tournament,
        walkEnabled,
        allowCoach: true,
        enableP2p: false,
        autoStart: true
      });
      state.isHost = true;
      state.roomInfo = { ...info, enableP2p: false };
      state.welcome = null;
      state.view = null;
      state.lastTurnKey = null;
      state.dealerAvatar = dealerAvatar;
      if (el.dealerSelect) el.dealerSelect.value = dealerAvatar;

      connectWs({
        wsUrl: info.localUrl || `ws://127.0.0.1:${info.port}`,
        roomCode: info.roomCode,
        nickname,
        avatar,
        startPracticeSng: tournament.mode === 'sng',
        walkEnabled,
        hostKey: info.hostKey
      });
    } catch (err) {
      setLobbyError(`启动 AI 练习桌失败：${err && err.message ? err.message : err}`);
    } finally {
      if (el.btnAiStart) el.btnAiStart.disabled = false;
    }
  }

  function bindTournamentForm(prefix, modeSelect, blindInput, addButton) {
    const field = (name) => $(prefix + '-' + name);
    function previewLimit() {
      const preview = field('sng-preview');
      const cap = field('sng-max');
      preview.hidden = modeSelect.value !== 'sng' || field('sng-cap').value !== 'limit';
      if (preview.hidden) return;
      if (!cap.validity.valid || !cap.value) {
        preview.textContent = '请输入 1–64 之间的整数级别';
        return;
      }
      const blinds = protocol.normalizeBlinds({ bigBlind: blindInput.valueAsNumber });
      const tournament = readTournament(blinds, true);
      if (!tournament || !blindInput.value) {
        preview.textContent = '请检查起始大盲和自定义盲注';
        return;
      }
      const level = cap.valueAsNumber;
      const { bb } = protocol.blindLevel({ ...tournament, ...blinds }, level);
      preview.textContent = '第 ' + level + ' 级　小盲 ' + (bb / 2).toLocaleString('zh-CN') +
        ' / 大盲 ' + bb.toLocaleString('zh-CN');
    }

    function updateSngSetup() {
      const sng = modeSelect.value === 'sng';
      if (prefix === 'ai') el.btnAiStart.textContent = sng ? '开始 AI 锦标赛' : '立即与 AI 开打';
      const custom = field('sng-speed').value === 'custom';
      const perHand = field('sng-clock').value === 'hand';
      const limited = field('sng-cap').value === 'limit';
      const cap = field('sng-max');
      cap.disabled = cap.parentElement.hidden = !limited;
      const minutes = field('sng-minutes');
      minutes.disabled = minutes.parentElement.hidden = perHand;
      field('sng-levels').querySelectorAll('.sng-minutes').forEach(input => {
        input.disabled = input.parentElement.hidden = perHand;
      });
      field('sng').hidden = field('sng').disabled = !sng;
      field('sng-custom').hidden = field('sng-custom').disabled = !custom;
      const levels = field('sng-levels');
      if (sng && custom && !levels.children.length) addSngLevel();
      const firstBB = levels.querySelector('.sng-bb');
      if (firstBB) firstBB.value = protocol.normalizeBlinds({ bigBlind: blindInput.value }).bigBlind;
      previewLimit();
    }

    function addSngLevel() {
      const levels = field('sng-levels');
      const index = levels.children.length;
      if (index >= 64) return;
      const row = createEl('div', 'sng-level-row');
      const title = createEl('strong', '', `第 ${index + 1} 级`);
      const blindLabel = createEl('label', '', '大盲');
      const minutesLabel = createEl('label', '', '分钟');
      const bb = createEl('input', 'sng-bb');
      const minutes = createEl('input', 'sng-minutes');
      bb.type = minutes.type = 'number';
      bb.required = minutes.required = true;
      bb.min = bb.step = '2';
      minutes.min = '1';
      minutes.max = '60';
      const previousBB = levels.lastElementChild?.querySelector('.sng-bb').valueAsNumber;
      bb.value = index ? previousBB + Math.max(2, Math.ceil(previousBB / 4) * 2)
        : protocol.normalizeBlinds({ bigBlind: blindInput.value }).bigBlind;
      bb.readOnly = index === 0;
      minutes.value = field('sng-minutes').value || '5';
      minutes.disabled = minutesLabel.hidden = field('sng-clock').value === 'hand';
      blindLabel.append(bb);
      minutesLabel.append(minutes);
      row.append(title, blindLabel, minutesLabel);
      if (index > 0) {
        const remove = createEl('button', 'btn small ghost sng-remove-level', '移除');
        remove.type = 'button';
        remove.setAttribute('aria-label', `移除第 ${index + 1} 级`);
        remove.addEventListener('click', () => {
          row.remove();
          Array.from(levels.children).forEach((entry, position) => {
            entry.firstElementChild.textContent = `第 ${position + 1} 级`;
            entry.querySelector('.sng-remove-level')?.setAttribute('aria-label', `移除第 ${position + 1} 级`);
          });
          addButton.disabled = false;
          previewLimit();
        });
        row.append(remove);
      }
      levels.append(row);
      addButton.disabled = levels.children.length >= 64;
      previewLimit();
    }

    modeSelect.addEventListener('change', updateSngSetup);
    for (const name of ['sng-speed', 'sng-clock', 'sng-cap']) field(name).addEventListener('change', updateSngSetup);
    blindInput.addEventListener('input', updateSngSetup);
    blindInput.addEventListener('change', updateSngSetup);
    field('sng-max').addEventListener('input', previewLimit);
    field('sng-levels').addEventListener('input', previewLimit);
    addButton.addEventListener('click', addSngLevel);
    updateSngSetup();

    function readTournament(blinds, preview = false) {
      const mode = modeSelect.value;
      let sng;
      if (mode === 'sng') {
        const speed = field('sng-speed').value;
        sng = {
          perHand: field('sng-clock').value === 'hand',
          maxLevel: field('sng-cap').value === 'limit' ? field('sng-max').valueAsNumber : null,
          entries: field('sng-entries').valueAsNumber,
          allowLateJoin: field('sng-late-join').value === 'allow',
          minutes: field('sng-minutes').valueAsNumber,
          speed
        };
        if (speed === 'custom') {
          const rows = Array.from(field('sng-levels').children);
          sng.levels = rows.map((row, index) => ({
            bb: index ? row.querySelector('.sng-bb').valueAsNumber : blinds.bigBlind,
            minutes: row.querySelector('.sng-minutes').valueAsNumber
          }));
          if (sng.levels.some(({ bb }, index) => !Number.isSafeInteger(bb) || bb % 2 || (index && bb <= sng.levels[index - 1].bb))) {
            if (preview) return null;
            setLobbyError('自定义盲注的大盲须为严格递增的偶数');
            return null;
          }
        }
      }
      return { mode, sng };
    }
    return readTournament;
  }

  function cloudSelected(prefix) {
    return $(`${prefix}-room-mode`).value === 'cloud';
  }

  function readCloudRoom() {
    const configuredUrl = window.holdlab?.cloudUrl;
    const wsUrl = typeof configuredUrl === 'string' ? cloudRoom.normalizeAddress(configuredUrl) : '';
    if (!wsUrl) {
      setLobbyError('当前版本未配置云端房间，请在网络设置中选择本机开房或好友直连');
      return null;
    }
    return { wsUrl, cloud: {} };
  }

  function bindCloudControls() {
    for (const prefix of ['create', 'join']) {
      const mode = $(`${prefix}-room-mode`);
      function renderCloudControls() {
        const cloud = cloudSelected(prefix);
        $(`${prefix}-local-network`).hidden = cloud;
        if (prefix === 'create') {
          $('create-local-p2p').hidden = $('create-local-restore').hidden = cloud;
          el.createEnableP2p.disabled = cloud;
        } else {
          $('join-network-hint').textContent = cloud ? '输入好友给你的 6 位房间号' : '输入完整房间号，自动跟随房主线路';
          el.joinInvite.placeholder = cloud ? '6 位房间号，如 AB12CD' : '输入完整房间号，如 AB12CD';
        }
      }
      mode.addEventListener('change', renderCloudControls);
      renderCloudControls();
    }
  }

  async function handleCreateSubmit(event) {
    event.preventDefault();
    if (el.btnJoin.disabled || el.btnCreate.disabled || el.btnAiStart.disabled) return;
    setLobbyError('');

    const nickname = el.createNick.value.trim().slice(0, 20) || '房主';
    const avatar = (el.createAvatar && el.createAvatar.value) || 'bear';
    const maxSeats = protocol.CLUB_GAMES.poker.capacity;
    const turnTimeLimitSec = 30;
    const startGame = lobbyGame('create');
    const mahjongConfig=readGameRules(startGame,'create');
    if(mahjongConfig===null)return;
    const flatTable = isMahjongGame(startGame);
    const walkEnabled = flatTable || startGame==='empty';
    const dealerAvatar = DEALER_LIST[0].id;
    if (!el.formCreate.reportValidity()) return;
    const options = { turnTimeLimitSec, startGame, mahjongConfig, flatTable, maxSeats, dealerAvatar,
      walkEnabled, allowCoach: true, autoStart: false };
    if (cloudSelected('create')) {
      const conn = readCloudRoom();
      if (!conn) return;
      state.isHost = false;
      state.roomInfo = state.welcome = state.view = state.lastTurnKey = null;
      state.dealerAvatar = dealerAvatar;
      if (el.dealerSelect) el.dealerSelect.value = dealerAvatar;
      setJoinStatus('正在创建云端房间…', true, true);
      conn.cloud.createOptions = { ...options, allowCoach: false, enableP2p: false };
      connectWs({ ...conn, nickname, avatar, walkEnabled, flatTable });
      return;
    }
    if (!window.holdlab || typeof window.holdlab.createRoom !== 'function') {
      setLobbyError('当前环境不支持创建本地房间，请在桌面客户端中运行');
      return;
    }

    if (el.btnCreate) el.btnCreate.disabled = true;
    const enableP2p = el.createEnableP2p.checked;
    const originalCreateLabel = el.btnCreate.textContent;
    if (enableP2p && createTransport.value === 'eos') el.btnCreate.textContent = '正在创建 EOS 房间…';
    try {
      const info = await window.holdlab.createRoom({
        ...options,
        enableP2p,
        transport: createTransport.value,
        p2pPeers: enableP2p && createTransport.value === 'eos' ? '' : el.createP2pPeers.value.trim()
      });
      state.isHost = true;
      state.roomInfo = { ...info, enableP2p };
      state.welcome = null;
      state.view = null;
      state.lastTurnKey = null;
      state.dealerAvatar = dealerAvatar;
      if (el.dealerSelect) el.dealerSelect.value = dealerAvatar;

      connectWs({
        wsUrl: info.localUrl || `ws://127.0.0.1:${info.port}`,
        roomCode: info.roomCode,
        nickname,
        avatar,
        walkEnabled,
        hostKey: info.hostKey
      });
    } catch (err) {
      setLobbyError(`创建牌桌失败：${err && err.message ? err.message : err}`);
    } finally {
      el.btnCreate.textContent = originalCreateLabel;
      el.btnCreate.disabled = false;
    }
  }

  function handleJoinSubmit(event) {
    event.preventDefault();
    if (el.btnJoin.disabled || el.btnCreate.disabled || el.btnAiStart.disabled) return;
    setLobbyError('');

    const nickname = el.joinNick.value.trim();
    const avatar = el.joinAvatar.value;
    const raw = el.joinInvite.value.trim();
    let conn;
    if (cloudSelected('join')) {
      const roomCode = cloudRoom.normalizeRoomCode(raw);
      if (!roomCode) {
        setLobbyError('请输入 6 位字母或数字组成的云端房间号');
        el.joinInvite.focus();
        return;
      }
      const cloudConn = readCloudRoom();
      if (!cloudConn) return;
      conn = { ...cloudConn, roomCode };
    } else {
      conn = readLocalJoin(raw);
      if (!conn) return;
    }

    state.isHost = false;
    state.roomInfo = null;
    state.welcome = null;
    state.view = null;
    state.lastTurnKey = null;
    const joinConn = {
      ...conn,
      chooseSeat: true,
      nickname,
      avatar,
      ...(conn.cloud ? {} : { playerToken: conn.playerToken || readStoredValue(tokenStorageKey(conn.roomCode)) ||
        readStoredValue(tokenStorageKey(conn.roomCode, nickname)) })
    };
    state.pending = true;
    if (conn.p2p) {
      connectP2p(joinConn);
    } else {
      setJoinStatus(conn.cloud ? '正在加入云端房间…' : '连接中…', true);
      connectWs(joinConn);
    }
  }

  function readLocalJoin(raw) {
    const target = protocol.parseRoomCodeTarget(raw);
    if (target) {
      const { roomCode, port: targetPort } = target;
      const customPeers = el.joinP2pPeers.value.trim();
      const transport = selectedJoinTransport();
      if (transport === 'eos' && joinTransport.querySelector('[value=eos]').disabled) {
        setLobbyError('此房间使用 Epic EOS，请安装带 EOS 配置的好友版。旧版房间可在高级网络设置中选择 EasyTier。');
        return;
      }
      return { roomCode, p2p: { roomCode, targetPort, customPeers: transport === 'eos' ? '' : customPeers, transport } };
    }
    const parsed = parseDirectInvite(raw);
    if (!parsed.ok) {
      setLobbyError('请输入有效的房间号');
      return null;
    }
    return parsed;
  }

  function cancelJoin() {
    if (el.btnJoinCancel.hidden && el.btnCreateCancel.hidden) return;
    const creatingCloud = !el.btnCreateCancel.hidden;
    const cloud = Boolean(state.conn?.cloud);
    state.roomLookup = null;
    state.conn = null;
    closeWs();
    if (!cloud) stopP2p();
    el.tableScreen.classList.remove('club-pending');
    state.pending = false;
    state.mode = 'lobby';
    setJoinStatus('已取消连接', false, creatingCloud);
    (creatingCloud ? el.btnCreate : el.btnJoin).focus();
  }

  function parseDirectInvite(raw) {
    const ipv6 = /^(wss?:\/\/)?(\[[\da-f:.]+\]):(\d{1,5})\/([a-z0-9]+)\/?(?:#(.*))?$/i.exec(raw);
    if (!ipv6) return logic.parseJoinInput(raw);
    const [, scheme = 'ws://', host, port, code, token] = ipv6;
    if (!(Number(port) >= 1 && Number(port) <= 65535)) {
      return { ok: false, error: '端口应在 1 到 65535 之间' };
    }
    const wsUrl = `${scheme}${host}:${port}`;
    try { new URL(wsUrl); } catch (_) { return { ok: false, error: 'IPv6 邀请地址无效' }; }
    const roomCode = code.toUpperCase();
    return { ok: true, wsUrl, roomCode, playerToken: token?.trim() };
  }

  function setLeaveConfirmOpen(open, restoreFocus = false) {
    if (open) $('leave-confirm-title').textContent = state.conn?.cloud
      ? `确认返回大厅？可在 60 秒内用房间号 ${state.conn.roomCode} 重进。对局不会暂停。`
      : '确定要返回大厅吗？当前牌局连接将关闭。';
    setOverlayOpen(el.leaveConfirmModal, open);
    const mahjong=!$('mahjong-floor').hidden;
    $('mahjong-floor').inert = open && mahjong;
    el.tableScreen.inert = open || mahjong;
    if (open) el.btnLeaveCancel.focus();
    else if (restoreFocus) (mahjong?$('mj-leave'):el.btnLeave).focus();
  }

  function showScreenAfterFloorDisconnect() {
    setSocialFloor(0);
    showScreen('table');
    showToast('楼层连接已断开，请重新连接房间');
  }

  function returnToLobby() {
    el.tableScreen.classList.remove('club-pending');
    closeWs();
    if ($('table-options').open) $('table-options').close();
    if (el.standUpModal.open) el.standUpModal.close('cancel');
    if ($('remove-ai-confirm').open) $('remove-ai-confirm').close('cancel');
    if (!el.leaveConfirmModal.hidden) setLeaveConfirmOpen(false);
    closeTagModal();
    closeAddAiModal();
    clearFoldEffects();
    dispose3D();

    state.mode = 'lobby';
    state.leaving = false;
    state.isHost = false;
    state.roomInfo = null;
    state.conn = null;
    state.roomLookup = null;
    state.welcome = null;
    state.view = null;
    state.walkFrame = null;
    state.pending = false;
    setRaiseOpen(false);
    setCoachOpen(false);
    state.coachView = undefined;
    state.coachTargetDetails.clear();
    state.lastTurnKey = null;
    clearTimeout(state.nextHandTimer);
    updatePayoutHand(null, []);
    renderShowdownBanner(null);
    setJoinStatus('');
    setLobbyError('');
    showScreen('lobby');
  }

  async function leaveTable() {
    if (state.hostHandoff || state.leaving) return;
    const view = state.view;
    const otherHumansOnline = clubSnapshot?.members?.length > 1 || (typeof view?.onlineHumanCount === 'number' ? view.onlineHumanCount > 1 :
      view?.seats?.some((seat) => seat && !seat.isAI && seat.connected && seat.seatIndex !== view.viewerSeat));
    const cloud = Boolean(state.conn?.cloud);
    const localRoom = !cloud && Boolean(state.roomInfo);
    // Cloud LEAVE_ROOM forfeits the identity and destroys an empty room. Closing
    // normally instead keeps the same recovery window as an interrupted socket.
    const sent = !cloud && sendWs({ type: protocol.CLIENT_MSG.LEAVE_ROOM });
    if (cloud && state.conn.roomCode) el.joinInvite.value = state.conn.roomCode;
    state.leaving = true;
    state.closingIntentionally = true;

    if (localRoom && amRoomHost() && !otherHumansOnline && !state.welcome?.walk) {
      const stopped = window.holdlab?.stopRoom?.();
      returnToLobby();
      await stopped?.catch((err) => {
        showToast(`停止本地房间失败：${err && err.message ? err.message : err}`);
      });
      return;
    }

    closeWs();
    if (!localRoom) {
      if (sent) await new Promise((resolve) => setTimeout(resolve, 50));
      if (!cloud) stopP2p();
    }
    returnToLobby();
  }

  // ------------------------------------------------------------------ bind DOM
  initLobbyControls();
  bindCloudControls();
  bindUpdateControls();
  bindNetworkSetting(P2P_PEERS_KEY, el.createP2pPeers, el.joinP2pPeers);
  const createTransport = document.querySelector('#form-create .room-transport');
  const joinTransport = document.querySelector('#form-join .room-transport');
  function selectedJoinTransport() {
    if (joinTransport.value !== 'auto') return joinTransport.value;
    return el.joinInvite.value.trim().includes('-') ? 'easytier' : 'eos';
  }
  function refreshTransportControls() {
    el.createP2pPeers.disabled = createTransport.value === 'eos';
    const eos = selectedJoinTransport() === 'eos';
    el.joinP2pPeers.disabled = eos;
    const code = protocol.parseRoomCodeTarget(el.joinInvite.value);
    joinTransport.querySelector('[value=auto]').textContent = code && joinTransport.value === 'auto'
      ? `跟随房主 · ${eos ? 'Epic EOS' : 'EasyTier / 局域网'}` : '自动跟随房主';
  }
  createTransport.onchange = joinTransport.onchange = refreshTransportControls;
  el.joinInvite.addEventListener('input', refreshTransportControls);
  refreshTransportControls();
  window.holdlab?.eosAvailable?.().then(available => {
    if (!available) return;
    for (const select of [createTransport, joinTransport]) {
      const option = select.querySelector('[value=eos]');
      option.disabled = false;
      option.textContent = 'Epic EOS';
    }
    createTransport.value = 'eos';
    refreshTransportControls();
  }).catch(() => {});
  const unsubscribeP2pStatus = window.holdlab?.onP2pStatus?.((status) => {
    state.p2pStatus = status;
    showRoomLookupProgress(status);
    if (state.mode === 'online') renderNetworkMode();
  });
  if (unsubscribeP2pStatus) window.addEventListener('unload', unsubscribeP2pStatus, { once: true });
  window.addEventListener('beforeunload', () => {
    if (state.mode === 'online' && !state.conn?.cloud) sendWs({ type: protocol.CLIENT_MSG.LEAVE_ROOM });
  });
  bindRaiseControls();
  bindAiSettings();
  bindHandRanks();
  el.btnCoachToggle.addEventListener('click', () => {
    setCoachOpen(true);
    if (state.coachOpen) el.btnCoachClose.focus();
  });
  el.btnCoachClose.addEventListener('click', () => {
    setCoachOpen(false);
    el.btnCoachToggle.focus();
  });
  el.btnAudioToggle.addEventListener('click', () => {
    window.HoldLabAudio?.toggleMute?.();
    updateAudioToggle();
  });
  updateAudioToggle();

  if (el.formAi) el.formAi.addEventListener('submit',event=>{ if(practiceGame==='empty'||isClubTable(practiceGame)){event.preventDefault();void startMahjongPractice();}else void handleAiQuickStart(event); });
  if (el.formCreate) el.formCreate.addEventListener('submit', handleCreateSubmit);
  if (el.formJoin) el.formJoin.addEventListener('submit', handleJoinSubmit);
  el.btnJoinCancel.addEventListener('click', cancelJoin);
  el.btnCreateCancel.addEventListener('click', cancelJoin);
  el.addAiForm.addEventListener('submit', submitAddAi);
  el.addAiClose.addEventListener('click', () => closeAddAiModal(true));
  el.addAiModal.addEventListener('click', (event) => {
    if (event.target === el.addAiModal) closeAddAiModal(true);
  });
  el.addAiModal.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    if (event.shiftKey && document.activeElement === el.addAiClose) {
      event.preventDefault();
      el.addAiConfirm.focus();
    } else if (!event.shiftKey && document.activeElement === el.addAiConfirm) {
      event.preventDefault();
      el.addAiClose.focus();
    }
  });
  el.btnLeave.addEventListener('click', () => setLeaveConfirmOpen(true));
  // Keep the two forms independent while sharing the tournament controls.
  const aiTournament = $('create-sng').cloneNode(true);
  aiTournament.id = 'ai-sng';
  for (const control of aiTournament.querySelectorAll('[id]')) {
    control.id = control.id.replace(/^create-/, 'ai-').replace(/^btn-/, 'btn-ai-');
  }
  el.aiBlindsHint.after(aiTournament);
  const readAiTournament = bindTournamentForm('ai', $('ai-table-mode'), el.aiBb, $('btn-ai-sng-add-level'));
  const readFriendTournament = bindTournamentForm('create', $('create-mode'), el.createBb, $('btn-sng-add-level'));
  const tableOptions = $('table-options');
  const optionsForm = $('table-options-form');
  const ranks = $('floating-ranks');

  function canConfigure(view) {
    if(isFloorPoker())return !!view?.canConfigureGame;
    return view?.phase === protocol.PHASES.WAITING || view?.sng?.phase === 'finished';
  }

  function refreshStartOption() {
    const players = state.view?.seats.filter(seat => seat && !seat.leftTable) || [];
    $('save-start').disabled = players.length < 2 ||
      ($('create-mode').value === 'cash' && state.welcome?.walk && !players.some(p => !p.isAI && p.connected));
  }

  function renderTerminalSeats(view) {
    const target=$('poker-terminal-seats');
    if(!view?.seats)return;
    target.replaceChildren(...view.seats.map((s,i)=>{
      const row=document.createElement('div'),text=document.createElement('span');text.textContent=`${i+1} 号位 · ${s?.nickname||'空位'}${s?.waitingForNextHand && !s.pendingRemoval?' · 下手参赛':''}`;row.append(text);
      if (!s || s.isAI) {
        const label = !s ? '添加 AI' : s.pendingRemoval ? '本手后移除' : '移除 AI';
        const button = worldButton(label, () => s ? requestAiRemoval(view, s) : openAddAiModal(i, true));
        button.disabled = s ? !canRemoveAi(view, s) : !canAddAi(view);
        row.append(button);
      }
      return row;
    }));
  }
  for(let n=2;n<=protocol.MAX_SEATS;n++)$('desk-capacity').add(new Option(`${n} 人桌`,String(n)));
  function syncDeskCapacity(view){
    const select=$('desk-capacity');
    const humans=view.seats.filter(seat=>seat&&!seat.isAI).length;
    select.disabled=!!(view.sng&&view.sng.phase!=='waiting');
    for(const option of select.options)option.disabled=Number(option.value)<humans&&Number(option.value)!==view.config.maxSeats;
    $('desk-capacity-hint').textContent=view.pendingDeskSettings?`已预约 ${view.pendingDeskSettings.maxSeats} 人桌，本手结算后生效。`:betweenHands(view)?'保留真人座位；缩桌时会移除放不下的 AI。':'本手结算后调整，真人无需离桌。';
  }
  function fillDeskSettings(view){
    $('desk-capacity').value=view.pendingDeskSettings?.maxSeats??view.config.maxSeats;
    syncDeskCapacity(view);
    $('desk-coach').disabled=Boolean(state.conn?.cloud);
    $('desk-coach').checked=!state.conn?.cloud&&view.allowCoach!==false;
    $('desk-coach').title=state.conn?.cloud?'云端房间不提供教练':'';
    el.turnLimitSelect.value=String(turnTimeLimit(view));
    el.dealerSelect.value=view.dealerAvatar;
    if(view.settlementTimes)renderSettlementTimes(view.settlementTimes);
  }
  $('apply-desk').onclick=()=>{
    if(sendWs({type:protocol.CLIENT_MSG.DESK_CONFIG,maxSeats:Number($('desk-capacity').value),allowCoach:!state.conn?.cloud&&$('desk-coach').checked})){
      if(tableOptions.open)tableOptions.close();if(worldPanel.open)worldPanel.close();
    }
  };
  function openTableOptions(resume = false) {
    if(liftTravelling)return;
    if(socialGame==='pool'&&!state.walkFrame?.nearTerminal){showToast('走近壁画下的操作台，按 E 设置比赛');return;}
    if(socialGame!=='poker'){
      if(socialGame==='fogbell'?fogView?.canManage||!fogView&&clubSnapshot?.canManageTable:clubSnapshot?.canManageTable)openFloorTablePanel();
      return;
    }
    renderTerminalSeats(state.view);
    const view = state.view;
    if (!view || !(isFloorPoker()?view.canManageTable:amRoomHost(view)) || !isWsOpen()) return;
    if (tableOptions.open || resume === true) {
      if (!tableOptions.open) tableOptions.showModal();
      syncWalkPointerLock();
      return;
    }
    const setup = canConfigure(view);
    const { sng, bigBlind, startingStack } = view.config;
    $('options-error').hidden = true;
    $('new-game-options').hidden = $('new-game-options').disabled = $('new-game-actions').hidden = !setup;
    $('active-game-options').hidden = setup;
    $('end-game-confirm').hidden = true;
    $('end-game').hidden = false;
    const timed = !setup && view.sng && !view.sng.perHand;
    $('blind-minutes-row').hidden = $('live-blind-minutes').disabled = $('apply-blind-minutes').hidden = !timed;
    if (setup) {
      optionsForm.reset();
      $('create-mode').value = view.sng ? 'sng' : 'cash';
      el.createBb.value = sng?.initialBB ?? bigBlind;
      el.createStack.value = startingStack;
      updateBlinds(el.createBb, el.createBlindsHint, true);
      $('create-sng-levels').replaceChildren();
      $('btn-sng-add-level').disabled = false;
      if (view.sng) {
        $('create-sng-clock').value = sng.perHand ? 'hand' : 'time';
        $('create-sng-speed').value = sng.speed;
        $('create-sng-entries').value = sng.entries;
        $('create-sng-late-join').value = sng.allowLateJoin === false ? 'deny' : 'allow';
        $('create-sng-minutes').value = sng.minutes;
        $('create-sng-cap').value = sng.maxLevel ? 'limit' : 'none';
        $('create-sng-max').value = sng.maxLevel || 10;
      }
      $('create-mode').dispatchEvent(new Event('change'));
      if (view.sng && sng.speed === 'custom') {
        $('create-sng-levels').replaceChildren();
        for (const level of sng.levels) {
          $('btn-sng-add-level').click();
          const row = $('create-sng-levels').lastElementChild;
          row.querySelector('.sng-bb').value = level.bb;
          row.querySelector('.sng-minutes').value = level.minutes;
        }
        $('create-sng-levels').dispatchEvent(new Event('input'));
      }
      refreshStartOption();
    } else {
      $('active-game-summary').textContent = (view.sng ? 'SNG 锦标赛 · '+(sng.allowLateJoin===false?'禁止中途入座':'允许中途入座') : '常规桌') + ' · 盲注 ' + bigBlind / 2 + ' / ' + bigBlind;
      $('live-blind-minutes').value = view.sng?.minutes ?? 5;
      $('active-game-hint').textContent = timed ? '从当前级别起生效，保留本级已用时间。' :
        (view.sng ? '当前为每手升一级。' : '') + '结束本场后，可在同一房间更换玩法和盲注。';
    }
    $('new-game-options').before($('poker-desk-settings'));fillDeskSettings(view);
    tableOptions.showModal();
    syncWalkPointerLock();
  }

  function applyOptions(payload) {
    if (sendWs(payload)) tableOptions.close();
  }

  function updateBlindMinutes() {
    const field = $('live-blind-minutes');
    if (!field.disabled && field.reportValidity()) {
      applyOptions({ type: protocol.CLIENT_MSG.SET_BLIND_MINUTES, minutes: field.valueAsNumber });
    }
  }

  $('btn-table-options').addEventListener('click', openTableOptions);
  $('create-mode').addEventListener('change', refreshStartOption);
  $('table-options-close').addEventListener('click', () => tableOptions.close());
  $('apply-blind-minutes').addEventListener('click', updateBlindMinutes);
  $('end-game').addEventListener('click', () => {
    $('end-game').hidden = true;
    $('end-game-confirm').hidden = false;
    $('cancel-end').focus();
  });
  $('cancel-end').addEventListener('click', () => {
    $('end-game').hidden = false;
    $('end-game-confirm').hidden = true;
  });
  $('confirm-end').addEventListener('click', () => applyOptions({ type: protocol.CLIENT_MSG.END_GAME }));
  optionsForm.addEventListener('submit', event => {
    event.preventDefault();
    if ($('new-game-options').hidden) return updateBlindMinutes();
    const blinds = updateBlinds(el.createBb, el.createBlindsHint, true);
    if (!optionsForm.reportValidity()) return;
    const startingStack = el.createStack.valueAsNumber;
    const tournament = readFriendTournament(blinds, true);
    if (startingStack < blinds.bigBlind || !tournament) {
      $('options-error').textContent = tournament ? '初始筹码不能小于大盲' : '自定义大盲须为严格递增的偶数';
      $('options-error').hidden = false;
      return;
    }
    applyOptions({ type: protocol.CLIENT_MSG.CONFIGURE_GAME,
      config: { ...tournament, bigBlind: blinds.bigBlind, startingStack },
      start: event.submitter === $('save-start') });
  });

  const grip = $('rank-grip');
  let dragOrigin;
  function moveRanks(x, y) {
    ranks.style.left = Math.max(0, Math.min(x, el.stageWrap.clientWidth - ranks.offsetWidth)) + 'px';
    ranks.style.top = Math.max(0, Math.min(y, el.stageWrap.clientHeight - ranks.offsetHeight)) + 'px';
  }
  grip.addEventListener('pointerdown', event => {
    if (event.button || event.target.closest('button')) return;
    dragOrigin = [event.clientX - ranks.offsetLeft, event.clientY - ranks.offsetTop];
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (grip.hasPointerCapture(event.pointerId)) moveRanks(event.clientX - dragOrigin[0], event.clientY - dragOrigin[1]);
  });
  grip.addEventListener('lostpointercapture', syncStageAnchors);
  $('rank-toggle').addEventListener('click', event => {
    const folded = $('rank-list').hidden = !$('rank-list').hidden;
    ranks.classList.toggle('folded', folded);
    event.currentTarget.textContent = folded ? '展开' : '收起';
    event.currentTarget.setAttribute('aria-expanded', String(!folded));
    syncStageAnchors();
  });
  const rankObserver = new ResizeObserver(() => {
    if (!ranks.hidden && ranks.style.left) moveRanks(ranks.offsetLeft, ranks.offsetTop);
  });
  rankObserver.observe(el.stageWrap);
  rankObserver.observe(ranks);

  $('btn-return-seat').addEventListener('click', () => {
    const seatIndex = state.view?.returnSeat ?? state.view?.sng?.returnSeat;
    if (Number.isInteger(seatIndex) && !$('btn-return-seat').hidden) {
      sendWs({ type: protocol.CLIENT_MSG.TAKE_SEAT, seatIndex });
    }
  });
  el.btnStandUp.addEventListener('click', () => {
    if (el.btnStandUp.disabled || el.standUpModal.open) return;
    const me = state.view.seats[state.view.viewerSeat];
    const tournament = state.view.sng?.phase === 'running';
    el.standUpModal.querySelector('[value="cancel"]').textContent = '取消';
    el.standUpModal.querySelector('[value="stand"]').textContent = '确认离座';
    $('stand-up-title').textContent = tournament ? '暂时离座？' : '离开座位？';
    const inHand = !betweenHands(state.view) && me?.inHand && !me.folded;
    const consequence = !inHand ? '' : me.allIn || state.view.allInRunout
      ? '本手仍会正常结算。' : '本手会自动弃牌，已投入的筹码留在底池。';
    el.standUpDetail.textContent = state.view.sng?.canReenter
      ? '离座后保留买入机会。重新入座后，可选择买入参赛。'
      : consequence + (tournament
        ? '下一手起不发牌、不扣盲。若在座选手不足两人，比赛将暂停。可回原座或换到空位。'
        : '保留剩余筹码，可回原座或直接换到空位。');
    el.standUpModal.returnValue = 'cancel';
    el.standUpModal.showModal();
  });
  el.standUpModal.addEventListener('close', () => {
    if (el.standUpModal.dataset.action === 'decline') {
      delete el.standUpModal.dataset.action;
      if (el.standUpModal.returnValue === 'stand' && (state.view?.sng?.canWithdraw || state.view?.sng?.canReenter) &&
          !state.pending && !state.view.paused && sendWs({ type: protocol.CLIENT_MSG.SNG_DECLINE })) {
        state.pending = true;
        updateSngTimers();
      }
      return;
    }
    if (el.standUpModal.returnValue === 'stand' && !el.btnStandUp.hidden && !el.btnStandUp.disabled) {
      sendWs({ type: protocol.CLIENT_MSG.STAND_UP });
    }
  });
  el.btnWalkSit.addEventListener('click',()=>canPickUpCue()||canReturnCue()?useNearbyItem():sitNearby());
  document.addEventListener('pointerlockerror',()=>{if(walkLockPending)onWalkPointerLockError();});
  let wasWalkLocked=false;
  document.addEventListener('pointerlockchange', () => {
    const locked = hasWalkPointerLock();
    const releasing = walkUnlockPending;
    if(!locked&&!wasWalkLocked&&!releasing){if(isWalking())syncWalkPointerLock();return;}
    if(!locked)poolUi?.dismiss();
    wasWalkLocked=locked;
    walkLockPending = false;
    walkUnlockPending = false;
    clearLiftLook();
    if (locked) {
      firstLockedMove = true;
      if (canControlWalker() && !walkLockNeedsClick) {
        walkStage.focus({ preventScroll: true });
        poolUi?.resumePlacement?.();
      }
    } else {
      if (!releasing && isWalking()) walkLockNeedsClick = true;
      stopWalkingInput();
    }
    syncWalkPointerLock();
  });
  document.addEventListener('contextmenu', event => { if (isWalking()) event.preventDefault(); });
  document.addEventListener('mousemove', event => {
    if(!canControlWalker())return;
    const liftAim=liftIndex()!=null, locked=hasWalkPointerLock();
    const ordinary=window.HoldLabSettings?.sensitivity??1;
    const sensitivity=ordinary*(liftAim?(window.HoldLabSettings?.liftSensitivity??.45):1);
    if(liftAim){
      if(locked&&!walkLockNeedsClick&&!walkUnlockPending)
        liftPending=logic.accumulateLiftLook(liftPending,event.movementY,sensitivity,firstLockedMove);
      else if(!locked)liftCursor={clientX:event.clientX,clientY:event.clientY};
    }
    if (!locked || walkLockNeedsClick || walkUnlockPending) return;
    if(poolUi&&!firstLockedMove&&poolUi.mouseMove(event.movementX,event.movementY,event.shiftKey))return;
    const turn = logic.accumulateWalkTurn(frameTurn, event.movementX,sensitivity,firstLockedMove);
    firstLockedMove = false;
    turnWalker(turn - frameTurn);
    frameTurn = turn;
    scheduleWalkInput();
  });
  document.addEventListener('mousedown', event => {
    if (!canControlWalker()) return;
    if(event.button===0){
      const target=hitLiftKey(event);
      liftClickConsumed=activateLiftKey(target)||((liftIndex()!=null||callLiftIndex()!=null)&&hasWalkPointerLock());
      if(liftClickConsumed){event.preventDefault();return;}
    }
    if(playingPoolWithCue()&&poolUi&&hasWalkPointerLock()&&!walkLockNeedsClick&&!walkUnlockPending&&
        (event.button===2||event.button===0&&poolUi.canAimNow())&&poolUi.mouseDown(event.button)){
      event.preventDefault();return;
    }
    if (event.button === 2) {
      walkLockNeedsClick = true;
      stopWalkingInput();
      event.preventDefault();
      syncWalkPointerLock();
    } else if (event.button === 0 && hasWalkPointerLock() && !walkLockNeedsClick && !walkUnlockPending) {
      event.preventDefault();
      sendWalkInput({ attack: true });
    }
  });
  window.addEventListener('mouseup',event=>{
    if(!poolUi)return;
    if(!canControlWalker()||!hasWalkPointerLock()||walkLockNeedsClick||walkUnlockPending)poolUi.dismiss();
    else if(poolUi.mouseUp(event.button))event.preventDefault();
  });
  walkStage.addEventListener('click', event => {
    if(liftClickConsumed){liftClickConsumed=false;event.preventDefault();return;}
    if (event.button === 0 && canControlWalker() && !hasWalkPointerLock()) syncWalkPointerLock(true);
  });
  const nicknameInput=$('my-nickname'), nicknameSave=$('save-nickname');
  let renameTimer=null;
  function finishRename(message){
    clearTimeout(renameTimer);renameTimer=null;
    $('nickname-status').textContent=message;
    nicknameSave.disabled=nicknameInput.disabled=!isWsOpen()||!!state.hostHandoff||liftTravelling;
  }
  function saveNickname(){
    if(renameTimer||!state.conn||nicknameInput.disabled)return;
    const nickname=nicknameInput.value.trim();
    if(!nickname||nickname.length>16||/[\x00-\x1f\x7f]/.test(nickname)){
      finishRename('请输入 1 至 16 个字符的昵称');nicknameInput.focus();return;
    }
    if(state.hostHandoff||liftTravelling||!sendWs({type:protocol.CLIENT_MSG.SET_NICKNAME,nickname})){
      finishRename('暂时无法保存，请稍后重试');return;
    }
    nicknameSave.disabled=nicknameInput.disabled=true;
    $('nickname-status').textContent='正在保存…';
    renameTimer=setTimeout(()=>finishRename('未收到确认，请重试'),5000);
  }
  nicknameSave.onclick=saveNickname;
  nicknameInput.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||event.keyCode===229)return;
    event.preventDefault();if(!event.repeat)saveNickname();
  });
  nicknameInput.addEventListener('input',()=>{$('nickname-status').textContent='';});
  window.addEventListener('holdlab-settings-open', () => {
    if(!renameTimer){
      nicknameInput.value=clubSnapshot?.members.find(m=>m.uid===state.welcome?.clientUid)?.nickname
        ??state.view?.seats?.[state.view.viewerSeat]?.nickname??state.conn?.nickname??'';
      finishRename('');
    }
    if (socialFloor && state.conn?.avatar) {
      el.avatarPickerWrap.hidden = false;
      el.myAvatarSelect.disabled = !!state.hostHandoff || liftTravelling || !isWsOpen();
      el.myAvatarSelect.value = state.conn.avatar;
    }
    syncClubInput();
  });
  function clubMenuOpen(){
    return !!document.querySelector('dialog[open]')||!el.leaveConfirmModal.hidden||!el.tagModal.hidden||!el.addAiModal.hidden;
  }
  function syncClubInput(){
    poolUi?.setUiBlocked(clubMenuOpen());
    syncWalkPointerLock();
  }
  window.addEventListener('holdlab-settings-close',syncClubInput);
  window.addEventListener('keydown',event=>{
    if(event.code!=='KeyG'||event.defaultPrevented||event.repeat||event.ctrlKey||event.altKey||event.metaKey||
       event.target.closest?.('input,select,textarea,[contenteditable=true]')||clubMenuOpen())return;
    const toolbar=canControlWalker()||socialGame==='fogbell'&&clubSeated?el.connBar:isClubMahjongSeated()||isFlatClubTable()?$('mj-toolbar'):null;
    if(!toolbar)return;
    event.preventDefault();toolbar.querySelector('[data-game-settings]').click();
  });
  const walkModalObserver = new MutationObserver(syncClubInput);
  walkModalObserver.observe(document.body,{attributes:true,subtree:true,attributeFilter:['open']});
  for (const element of [$('table-options'), el.updateModal, el.aiSettingsModal, el.handRanksModal, el.standUpModal,
    el.tableScreen, el.addAiModal, el.tagModal, el.leaveConfirmModal]) {
    walkModalObserver.observe(element, { attributes: true, attributeFilter: ['open', 'inert', 'hidden'] });
  }
  el.btnLeaveCancel.addEventListener('click', () => setLeaveConfirmOpen(false, true));
  el.btnLeaveConfirm.addEventListener('click', () => {
    setLeaveConfirmOpen(false);
    leaveTable();
  });
  el.leaveConfirmModal.addEventListener('click', (event) => {
    if (event.target === el.leaveConfirmModal) setLeaveConfirmOpen(false, true);
  });
  el.leaveConfirmModal.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    (document.activeElement === el.btnLeaveCancel ? el.btnLeaveConfirm : el.btnLeaveCancel).focus();
  });

  if (el.btnReconnect) {
    el.btnReconnect.addEventListener('click', () => {
      if (state.mode !== 'online' || !state.conn || el.btnReconnect.hidden) return;
      if (state.conn.p2p) connectP2p(state.conn, true);
      else connectWs(state.conn);
    });
  }

  if (el.dealerSelect) {
    el.dealerSelect.addEventListener('change', () => {
      if (!clubSnapshot?.canManageTable || state.hostHandoff || !isWsOpen()) return;
      const dealerAvatar = el.dealerSelect.value;
      set3DDealer(dealerAvatar);
      if (!el.dealerSpeech.hidden) syncStageAnchors();
      sendWs({ type: MSG_SET_DEALER, dealerAvatar });
      const dl = DEALER_MAP.get(dealerAvatar);
      showToast(`已切换荷官：${dl ? dl.name : '荷官'}`);
    });
  }

  el.myAvatarSelect.addEventListener('change', () => {
    if (el.myAvatarSelect.disabled || !state.conn || liftTravelling) return;
    const avatar = el.myAvatarSelect.value;
    if (!sendWs({ type: protocol.CLIENT_MSG.SET_AVATAR, avatar })) {
      const previousAvatar = state.view?.seats?.[state.view.viewerSeat]?.avatar ?? state.conn?.avatar;
      if (previousAvatar) el.myAvatarSelect.value = previousAvatar;
      return;
    }
    state.conn.avatar = avatar;
    el.joinAvatar.value = el.createAvatar.value = avatar;
    selectAiAvatar(avatar);
  });

  if (el.btnToggleSidebar && el.tableScreen) {
    el.btnToggleSidebar.addEventListener('click', () => {
      const collapsed = el.tableScreen.classList.toggle('sidebar-collapsed');
      el.btnToggleSidebar.setAttribute('aria-expanded', String(!collapsed));
      el.sidebar.inert = collapsed;
      resize3D();
    });
    el.tableScreen.addEventListener('transitionend', event => {
      if (event.target === el.tableScreen && event.propertyName === 'grid-template-columns') resize3D();
    });
  }

  if (el.btnStart) el.btnStart.addEventListener('click', openTableOptions);
  el.btnPauseToggle.addEventListener('click', () => {
    if (el.btnPauseToggle.disabled) return;
    sendWs({ type: protocol.CLIENT_MSG.SET_PAUSED, paused: !state.view.paused });
  });
  const walkRuleKeys = Object.keys(protocol.WALK_RULE_DEFAULTS);
  const walkRulePanel = $('walk-rules');
  const saveRules = $('walk-rules-save');
  let editedRules = false;
  let submittedRules = null;

  function displayWalkRules(rules) {
    for (const key of walkRuleKeys) {
      $('rule-' + key).value = key === 'pickupDelayMs' ? rules[key] / 1000 : rules[key];
    }
  }

  function syncRuleButtons() {
    for (const button of walkRulePanel.querySelectorAll('[data-rule-step]')) {
      const input = $(button.dataset.for);
      button.disabled = Number(button.dataset.ruleStep) > 0
        ? input.valueAsNumber >= Number(input.max) : input.valueAsNumber <= Number(input.min);
    }
    saveRules.disabled = !editedRules;
    saveRules.textContent = submittedRules ? '正在应用…' : editedRules ? '应用全房' : '已应用';
  }

  function renderWalkRules(view, host, enabled) {
    const rules = clubSnapshot?.walkRules??view?.walkRules;
    walkRulePanel.hidden = !host || !state.welcome?.walk || !rules;
    walkRulePanel.disabled = !enabled;
    if (walkRulePanel.hidden) {
      editedRules = false;
      submittedRules = null;
      return;
    }
    if (submittedRules && walkRuleKeys.every(key => submittedRules[key] === rules[key])) {
      submittedRules = null;
      editedRules = false;
    }
    if (!editedRules && !submittedRules) displayWalkRules(rules);
    syncRuleButtons();
  }

  function editWalkRules() {
    submittedRules = null;
    editedRules = true;
    syncRuleButtons();
  }

  walkRulePanel.addEventListener('input', editWalkRules);
  walkRulePanel.addEventListener('click', event => {
    const button = event.target.closest('[data-rule-step]');
    if (!button || button.disabled) return;
    $(button.dataset.for).stepUp(Number(button.dataset.ruleStep));
    editWalkRules();
  });
  $('walk-rules-reset').addEventListener('click', () => {
    displayWalkRules(protocol.WALK_RULE_DEFAULTS);
    editWalkRules();
  });
  saveRules.addEventListener('click', () => {
    if (walkRulePanel.disabled || walkRulePanel.hidden || !amRoomHost()) return;
    const rules = {};
    for (const key of walkRuleKeys) {
      const input = $('rule-' + key);
      if (!input.reportValidity()) return;
      rules[key] = key === 'pickupDelayMs' ? Math.round(input.valueAsNumber * 1000) : input.valueAsNumber;
    }
    if (!protocol.isWalkRules(rules)) return;
    if (sendWs({ type: protocol.CLIENT_MSG.SET_WALK_RULES, rules })) {
      submittedRules = rules;
      editedRules = false;
      syncRuleButtons();
    }
  });
  $('room-settings').addEventListener('close', () => {
    editedRules = false;
    if (state.view?.walkRules && !submittedRules) displayWalkRules(state.view.walkRules);
    syncRuleButtons();
  });

  function showSettlementSeconds(input) {
    const text = input.value + ' 秒';
    input.nextElementSibling.value = text;
    for (const button of el.settlementTimes.querySelectorAll('[data-settlement-step]')) {
      if (button.dataset.for !== input.id) continue;
      button.disabled = Number(button.dataset.settlementStep) > 0
        ? input.valueAsNumber >= Number(input.max) : input.valueAsNumber <= Number(input.min);
    }
    input.setAttribute('aria-valuetext', text);
  }

  function renderSettlementTimes(times) {
    for (const [input, ms] of [[el.foldTime, times.foldMs], [el.showdownTime, times.showdownMs]]) {
      if (input.matches(':active')) continue;
      input.value = String(ms / 1000);
      showSettlementSeconds(input);
    }
  }

  function applySettlementTimes(foldMs, showdownMs) {
    if (el.settlementTimes.disabled || !clubSnapshot?.canManageTable ||
        !protocol.isSettlementMs(foldMs) || !protocol.isSettlementMs(showdownMs)) return;
    sendWs({ type: protocol.CLIENT_MSG.SET_SETTLEMENT_TIMES, foldMs, showdownMs });
  }

  for (const input of [el.foldTime, el.showdownTime]) {
    input.addEventListener('input', () => showSettlementSeconds(input));
    input.addEventListener('change', () => {
      applySettlementTimes(el.foldTime.valueAsNumber * 1000, el.showdownTime.valueAsNumber * 1000);
    });
  }
  el.settlementTimes.addEventListener('click', event => {
    const button = event.target.closest('[data-settlement-step]');
    if (!button || button.disabled || el.settlementTimes.disabled || !clubSnapshot?.canManageTable) return;
    const input = $(button.dataset.for);
    input.stepUp(Number(button.dataset.settlementStep));
    showSettlementSeconds(input);
    applySettlementTimes(el.foldTime.valueAsNumber * 1000, el.showdownTime.valueAsNumber * 1000);
  });
  $('settlement-reset').addEventListener('click', () => {
    const { foldMs, showdownMs } = protocol.SETTLEMENT_DEFAULTS;
    applySettlementTimes(foldMs, showdownMs);
  });
  el.turnLimitSelect.addEventListener('change', () => {
    if (el.turnLimitSelect.disabled) return;
    sendWs({ type: protocol.CLIENT_MSG.SET_TURN_TIME_LIMIT, turnTimeLimitSec: Number(el.turnLimitSelect.value) });
  });
  el.btnRebuy.addEventListener('click', submitRebuy);
  for (const id of ['btn-sng-later', 'btn-sng-resume']) {
    $(id).addEventListener('click', () => {
      buyInLater = id === 'btn-sng-later';
      renderTable();
    });
  }
  $('btn-sng-decline').addEventListener('click', confirmWithdrawal);
  $('btn-sng-withdraw').addEventListener('click', confirmWithdrawal);
  function confirmWithdrawal(event) {
    if (event.currentTarget.disabled || el.standUpModal.open) return;
    el.standUpModal.dataset.action = 'decline';
    $('stand-up-title').textContent = '确定退出本场比赛？';
    el.standUpDetail.textContent = '退赛后将失去本场参赛资格和剩余买入机会。若只想暂时离开，请取消。';
    el.standUpModal.querySelector('[value="cancel"]').textContent = '取消';
    el.standUpModal.querySelector('[value="stand"]').textContent = '退出本场';
    el.standUpModal.returnValue = 'cancel';
    el.standUpModal.showModal();
  }
  el.rebuyAmount.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitRebuy();
  });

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

  el.btnCopyRoomCode.addEventListener('click', () => copyToClipboard(currentRoomCode(), '房间号'));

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
  if (el.tagModalAvatar) {
    const openProfileGiftPicker = () => openGiftPicker(state.tagModalSeatIndex, el.tagModalAvatar);
    el.tagModalAvatar.addEventListener('click', openProfileGiftPicker);
    el.tagModalAvatar.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openProfileGiftPicker();
    });
  }

  document.addEventListener('pointerdown', (event) => {
    const picker = state.giftPicker;
    if (picker && !picker.element.contains(event.target) && !picker.anchor.contains(event.target)) closeGiftPicker();
  });

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        !canControlWalker()) return;
    if (event.target instanceof Element &&
        event.target.closest('input, select, textarea, [contenteditable="true"]')) return;
    if(liftIndex()!=null&&!event.repeat){
      const digit=/^[1-8]$/.test(event.key)?Number(event.key):null;
      const id=digit?clubSnapshot?.floors.find(f=>(f.number??f.id)===digit)?.id:(['+','='].includes(event.key)?'add':null);
      if(activateLiftKey(id)){event.preventDefault();event.stopImmediatePropagation();return;}
    }
    if (WALK_KEYS.has(event.code)) {
      event.preventDefault();
      if (!state.walkKeys.has(event.code)) {
        state.walkKeys.add(event.code);
        sendWalkInput();
        scheduleWalkInput();
      }
    } else if (['KeyE', 'Space', 'KeyF'].includes(event.code)) {
      if (event.code === 'Space' && event.target instanceof Element && event.target.closest('button, a')) return;
      event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'KeyE') {
        if (!poolUi?.interact?.()) sitNearby();
      }
      else if (event.code === 'Space') sendWalkInput({ jump: true });
      else useNearbyItem();
    }
  });

  window.addEventListener('keyup', (event) => {
    if (!state.walkKeys.delete(event.code)) return;
    event.preventDefault();
    sendWalkInput();
  });
  window.addEventListener('blur', () => {
    poolUi?.dismiss();
    if (isWalking()) walkLockNeedsClick = true;
    stopWalkingInput();
    releaseWalkPointerLock();
  });
  window.addEventListener('focus', () => syncWalkPointerLock());
  document.addEventListener('visibilitychange', () => {if(document.hidden)poolUi?.dismiss();syncWalkPointerLock();});
  setInterval(updateSngTimers, 250);

  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    if(isClubTable(socialGame)){
      if(!el.leaveConfirmModal.hidden)setLeaveConfirmOpen(false,true);
      else (fogUi||poolUi||mahjongUi)?.dismiss();
      return;
    }
    if (state.giftPicker) {
      closeGiftPicker(true);
    } else if (!el.leaveConfirmModal.hidden) {
      setLeaveConfirmOpen(false, true);
    } else if (!el.addAiModal.hidden) {
      closeAddAiModal(true);
    } else if (!el.tagModal.hidden) {
      closeTagModal();
    } else if (state.raiseOpen) {
      setRaiseOpen(false, true);
    }
  });

  window.addEventListener('resize', () => {
    closeGiftPicker();
    if (state.mode === 'online') resize3D();
  });

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (state.mode === 'online') resize3D();
    }).observe(el.stageWrap);
    new ResizeObserver(() => {
      if (isWalking()) requestAnimationFrame(syncStageAnchors);
    }).observe(el.walkHud);
    // Updating the panel's clearance can resize the panel itself. Defer that
    // write until the following frame, outside the current resize delivery.
    new ResizeObserver(() => {
      if (!state.coachOpen || state.stageLayoutFrame !== null) return;
      state.stageLayoutFrame = requestAnimationFrame(() => {
        state.stageLayoutFrame = null;
        syncStageAnchors();
      });
    }).observe(el.coachPanel);
  }

  showScreen('lobby');
})();
