'use strict';
const { existsSync } = require('node:fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { app, BrowserWindow, ipcMain, clipboard, Menu, safeStorage, shell } = require('electron');
const { DeepSeekService } = require('./deepseekService');
const { EasyTierManager } = require('./easytierManager');
const { UpdateService, DEFAULT_REPO } = require('./updateService');
const { discoverRoomOnLan } = require('../server/lanDiscovery');
const { formatInviteAddress } = require('../server/network');
const { DEFAULT_PORT, formatRoomShareCode, normalizeBlinds, normalizeTurnTimeLimit } = require('../shared/protocol');

const argv = process.argv.slice(1);
const SMOKE = argv.includes('--smoke-test');
const userDataArg = argv.find((a) => a.startsWith('--user-data='));
if (userDataArg) {
  const name = userDataArg.slice('--user-data='.length).replace(/[^A-Za-z0-9_.-]/g, '_') || 'default';
  app.setPath('userData', path.join(app.getPath('appData'), `HoldLab-${name}`));
}

let mainWindow = null;
let room = null;
let roomOperation = Promise.resolve();
let connectionAttempt = 0;
let quitting = false;
let activeGtoWorker = null;
let gtoSeq = 0;
let deepSeekService = null;
let updateService = null;
const easyTierManager = new EasyTierManager({
  onStatus(status) {
    sendToRenderer('holdlab:p2p-status', status);
  }
});

function sendToRenderer(channel, payload) {
  const contents = mainWindow?.webContents;
  if (contents && !contents.isDestroyed()) contents.send(channel, payload);
}

function getUpdateService() {
  if (!updateService) {
    updateService = new UpdateService({
      currentVersion: app.getVersion(),
      downloadDir: app.getPath('downloads'),
      async launcher(filePath) {
        const error = await shell.openPath(filePath);
        if (error) throw new Error(error);
      }
    });
  }
  return updateService;
}

function getDeepSeekService() {
  if (!deepSeekService) {
    deepSeekService = new DeepSeekService({
      userDataDir: app.getPath('userData'),
      safeStorage
    });
  }
  return deepSeekService;
}

function resolveWorkerPath() {
  const raw = path.join(__dirname, '..', 'engine', 'gtoWorker.js');
  return raw.includes('app.asar') ? raw.replace('app.asar', 'app.asar.unpacked') : raw;
}

function stopActiveGtoWorker() {
  if (!activeGtoWorker) return;
  const w = activeGtoWorker;
  activeGtoWorker = null;
  try {
    w.terminate();
  } catch (_) {
    /* ignore */
  }
}

function solvePostflopInWorker(input) {
  stopActiveGtoWorker();
  const id = ++gtoSeq;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeGtoWorker === worker) activeGtoWorker = null;
      try {
        worker.terminate();
      } catch (_) {
        /* ignore */
      }
      resolve(payload);
    };
    let worker;
    try {
      worker = new Worker(resolveWorkerPath());
      activeGtoWorker = worker;
    } catch (err) {
      return resolve({ ok: false, cancelled: false, error: `启动求解器失败：${err?.message || err}` });
    }
    const timer = setTimeout(() => {
      finish({ ok: false, cancelled: false, error: '翻后求解超时（超过 4 秒）' });
    }, 4000);
    worker.on('message', (msg) => {
      if (!msg || msg.id !== id) return;
      if (msg.ok) finish({ ok: true, result: msg.result });
      else finish({ ok: false, error: msg.error || '求解失败' });
    });
    worker.on('error', (err) => {
      finish({ ok: false, error: err?.message || '求解线程异常' });
    });
    worker.on('exit', () => {
      finish({ ok: false, cancelled: true });
    });
    worker.postMessage({ id, input });
  });
}

async function stopRoom({ preserveTunnel = false } = {}) {
  ++connectionAttempt;
  const r = room;
  room = null;
  if (!preserveTunnel || easyTierManager.getStatus().state === 'error') {
    await easyTierManager.stop();
  }
  if (!r) return;
  try {
    await r.stop();
  } catch (err) {
    console.error('[holdlab] stop room failed:', err);
  }
}

function queueRoomOperation(operation) {
  const result = roomOperation.then(operation);
  roomOperation = result.catch(() => {});
  return result;
}

async function startRoom(config, { startP2pLater = false } = {}) {
  // Lazy require so the window can open without loading the room server.
  const { RoomServer } = require('../server/roomServer');
  await stopRoom({ preserveTunnel: startP2pLater });
  if (quitting) throw new Error('程序正在退出');
  const r = new RoomServer({
    ...config,
    onRoomEmpty() {
      return queueRoomOperation(async () => {
        if (room === r) await stopRoom();
      });
    }
  });
  room = r;
  try {
    const info = await r.start();
    if (quitting) throw new Error('程序正在退出');
    if (!startP2pLater && r.enableP2p) {
      info.p2p = await easyTierManager.startHost({
        roomCode: info.roomCode,
        roomPort: info.port,
        customPeers: config.p2pPeers
      });
      info.shareCode = formatRoomShareCode(info.roomCode, info.port);
    }
    return info;
  } catch (err) {
    if (room === r) await stopRoom({ preserveTunnel: startP2pLater });
    throw err;
  }
}

function registerIpc() {
  ipcMain.handle('holdlab:is-fullscreen', () => mainWindow?.isFullScreen() ?? false);
  ipcMain.handle('holdlab:set-fullscreen', (event, enabled) => {
    const win = mainWindow;
    if (event.sender !== win?.webContents || typeof enabled !== 'boolean') return false;
    if (win.isFullScreen() === enabled) return enabled;
    return new Promise(resolve => {
      const change = enabled ? 'enter-full-screen' : 'leave-full-screen';
      const finish = () => {
        clearTimeout(timer);
        win.removeListener(change, finish);
        resolve(!win.isDestroyed() && win.isFullScreen());
      };
      const timer = setTimeout(finish, 1800);
      win.once(change, finish);
      win.setFullScreen(enabled);
    });
  });
  ipcMain.handle('holdlab:create-room', (_e, opts) => queueRoomOperation(async () => {
    const o = opts || {};
    const config = {
      port: Number.isFinite(Number(o.port)) ? Number(o.port) : DEFAULT_PORT,
      ...normalizeBlinds({ bigBlind: o.bigBlind, smallBlind: o.smallBlind }),
      turnTimeLimitSec: normalizeTurnTimeLimit(o.turnTimeLimitSec),
      startingStack: Number(o.startingStack) || 2000,
      allowCoach: o.allowCoach !== false,
      walkEnabled: o.walkEnabled === true,
      enableP2p: Boolean(o.enableP2p),
      p2pPeers: o.p2pPeers
    };
    if (o.mode === 'sng') Object.assign(config, { mode: 'sng', sng: o.sng });
    if (o.maxSeats !== undefined) config.maxSeats = Number(o.maxSeats);
    if (o.aiCount !== undefined) config.aiCount = Number(o.aiCount);
    if (o.aiDifficulty !== undefined) config.aiDifficulty = o.aiDifficulty;
    if (o.dealerAvatar !== undefined) config.dealerAvatar = o.dealerAvatar;
    if (o.autoStart !== undefined) config.autoStart = Boolean(o.autoStart);
    if (o.aiDelayMs !== undefined) config.aiDelayMs = Number(o.aiDelayMs);
    if (o.roomCode) config.roomCode = o.roomCode;
    return startRoom(config);
  }));
  ipcMain.handle('holdlab:promote-to-host', (_e, opts) => queueRoomOperation(async () => {
    const { snapshot, enableP2p, p2pPeers, startP2pLater } = opts || {};
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      throw new Error('缺少有效的房间接管快照');
    }
    const deferred = startP2pLater === true;
    const info = await startRoom({
      snapshot,
      enableP2p: deferred ? snapshot.enableP2p : enableP2p ?? snapshot.enableP2p,
      p2pPeers: deferred ? snapshot.p2pPeers : p2pPeers ?? snapshot.p2pPeers
    }, { startP2pLater: deferred });
    const lanAddress = info.lanAddresses?.[0];
    return {
      ok: true,
      ...info,
      shareCode: formatRoomShareCode(info.roomCode, info.port),
      lanUrl: info.localUrl,
      lanInviteUrl: lanAddress ? `ws://${formatInviteAddress(lanAddress, info.port)}` : info.localUrl
    };
  }));
  ipcMain.handle('holdlab:start-host-p2p', (_e, opts) => queueRoomOperation(async () => {
    const { roomCode, roomPort, customPeers } = opts || {};
    const current = room;
    const info = current?.getInfo();
    if (quitting || !info || !current.enableP2p || roomCode !== info.roomCode || roomPort !== info.port) {
      return { ok: false, error: '待启动跨网直连的房间已变更' };
    }
    ++connectionAttempt;
    return easyTierManager.startHost({
      roomCode,
      roomPort,
      customPeers: customPeers ?? current.p2pPeers
    });
  }));
  ipcMain.handle('holdlab:stop-room', () => queueRoomOperation(async () => {
    await stopRoom();
    return true;
  }));
  ipcMain.handle('holdlab:p2p-connect-room', async (_e, opts) => {
    if (quitting) throw new Error('程序正在退出');
    const attempt = ++connectionAttempt;
    const options = opts || {};
    const { roomCode } = options;
    const isCancelled = () => quitting || attempt !== connectionAttempt;
    const cancelled = { ok: false, error: '跨网直连操作已取消' };
    sendToRenderer('holdlab:p2p-status', { role: 'client', state: 'lan_search', roomCode });
    const lan = await discoverRoomOnLan({ roomCode, timeoutMs: 800 });
    if (isCancelled()) return cancelled;
    if (lan.found) {
      await easyTierManager.stop();
      if (isCancelled()) return cancelled;
      easyTierManager.updateStatus({ role: 'client', state: 'ready', mode: 'lan', roomCode: lan.roomCode });
      return { ok: true, mode: 'lan', localUrl: lan.wsUrl, roomCode: lan.roomCode };
    }
    const result = await easyTierManager.startClient(options);
    return { ...(isCancelled() ? cancelled : result), mode: 'p2p' };
  });
  ipcMain.handle('holdlab:p2p-stop', async () => {
    ++connectionAttempt;
    await easyTierManager.stop();
    return true;
  });
  ipcMain.handle('holdlab:p2p-status', () => easyTierManager.getStatus());
  ipcMain.handle('holdlab:get-app-version', () => app.getVersion());
  ipcMain.handle('holdlab:check-update', () => getUpdateService().checkForUpdates());
  ipcMain.handle('holdlab:download-update', ({ sender }, opts) => getUpdateService().downloadUpdate({
    downloadUrl: opts?.downloadUrl,
    fileName: opts?.fileName,
    onProgress(progress) {
      if (!sender.isDestroyed()) sender.send('holdlab:update-progress', progress);
    }
  }));
  ipcMain.handle('holdlab:install-update', async (_e, filePath) => {
    const result = await getUpdateService().installUpdate(filePath);
    // Let the IPC reply reach the renderer before the updater takes over.
    if (result.ok) setTimeout(() => app.quit(), 400);
    return result;
  });
  ipcMain.handle('holdlab:open-external', async (_e, url) => {
    if (typeof url !== 'string' || !URL.canParse(url)) return false;
    const target = new URL(url);
    const repoPath = `/${DEFAULT_REPO}`;
    if (target.protocol !== 'https:' || target.host !== 'github.com' || target.username || target.password
      || (target.pathname !== repoPath && !target.pathname.startsWith(`${repoPath}/`))) return false;
    await shell.openExternal(target.href);
    return true;
  });
  ipcMain.handle('holdlab:copy-text', (_e, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });
  ipcMain.handle('holdlab:solve-postflop-gto', async (_e, input) => {
    return solvePostflopInWorker(input);
  });
  ipcMain.handle('holdlab:ai-get-config', async () => {
    return getDeepSeekService().getPublicConfig();
  });
  ipcMain.handle('holdlab:ai-save-config', async (_e, patch) => {
    return getDeepSeekService().saveConfig(patch);
  });
  ipcMain.handle('holdlab:ai-analyze', async (_e, spotPayload, overrides) => {
    return getDeepSeekService().analyzeSpot(spotPayload, overrides);
  });
  ipcMain.handle('holdlab:ai-test-connection', async (_e, overrides) => {
    return getDeepSeekService().testConnection(overrides);
  });
}

function runSmoke(win) {
  const errors = [];
  let done = false;
  const finish = (ok, detail) => {
    if (done) return;
    done = true;
    process.stdout.write(ok ? 'SMOKE_OK\n' : `SMOKE_FAIL ${detail}\n`);
    stopRoom().finally(() => app.exit(ok ? 0 : 1));
  };
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.on('console-message', (...args) => {
    // Electron >= 35 passes a details object; older versions pass (event, level, message, line, sourceId).
    const e = args[0] || {};
    let level = e.level;
    let message = e.message;
    if (level === undefined || typeof args[1] === 'number') {
      level = args[1];
      message = args[2];
    }
    if (level === 'error' || level === 3) errors.push(String(message));
  });
  wc.on('render-process-gone', (_e, d) => finish(false, `render-process-gone ${d && d.reason}`));
  wc.on('preload-error', (_e, p, err) => errors.push(`preload ${err && err.message}`));
  wc.on('did-fail-load', (_e, code, desc) => finish(false, `did-fail-load ${code} ${desc}`));
  const timer = setTimeout(() => finish(false, 'timeout'), 30000);
  wc.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const res = await wc.executeJavaScript(`(async () => {
          const btn = document.getElementById('btn-ai-start');
          if (!btn) return { ok: false, detail: 'no #btn-ai-start button' };
          const classic = !${argv.includes('--smoke-walk')};
          const tournament = ${argv.includes('--smoke-sng')};
          const friend = !classic || ${argv.includes('--smoke-friend')};
          const byId = id => document.getElementById(id);
          if (!friend) {
            const mode = byId('ai-table-mode');
            mode.value = tournament ? 'sng' : 'cash';
            mode.dispatchEvent(new Event('change'));
            if (tournament) {
              const speed = byId('ai-sng-speed');
              speed.value = 'custom';
              speed.dispatchEvent(new Event('change'));
              byId('btn-ai-sng-add-level').click();
              byId('ai-sng-cap').value = 'limit';
              byId('ai-sng-cap').dispatchEvent(new Event('change'));
              byId('ai-sng-max').value = '2';
              byId('ai-sng-max').dispatchEvent(new Event('input'));
              const customBlind = byId('ai-sng-levels').lastElementChild.querySelector('.sng-bb');
              customBlind.value = '64';
              customBlind.dispatchEvent(new Event('input', { bubbles: true }));
              const preview = byId('ai-sng-preview');
              if (preview.hidden || !preview.textContent.includes('小盲 32 / 大盲 64')) {
                return { ok: false, detail: 'incorrect final blind preview' };
              }
              if (byId('create-sng-levels').children.length) return { ok: false, detail: 'shared blind inputs' };
            }
            const count = byId('ai-count');
            count.value = '8';
            count.dispatchEvent(new Event('input'));
            btn.click();
          } else {
            byId('create-presentation').value = classic ? 'classic' : 'walk';
            byId('create-enable-p2p').checked = false;
            byId('create-max-seats').value = '2';
            byId('btn-create').click();
          }
          const waitFor = async (predicate) => {
            for (let i = 0; i < 60; i++) {
              if (predicate()) return true;
              await new Promise(r => setTimeout(r, 100));
            }
            return false;
          };
          const walking = () => !!document.querySelector('#walk-hud:not([hidden])');
          const seatActionsHidden = () => ['waiting-cta', 'rebuy-cta', 'btn-sng-withdraw'].every(id => byId(id).hidden);
          if (!classic) {
            if (!await waitFor(walking)) return { ok: false, detail: 'missing walk HUD' };
            if (!seatActionsHidden()) return { ok: false, detail: 'seat controls visible while walking' };
            const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code }));
            key('keydown', 'KeyW');
            const near = await waitFor(() => !document.querySelector('#btn-walk-sit').disabled);
            key('keyup', 'KeyW');
            if (!near) return { ok: false, detail: 'could not approach seat' };
            key('keydown', 'KeyE');
            key('keyup', 'KeyE');
          }
          if (friend) {
            const vacant = () => document.querySelector('.seat-empty-btn');
            if (!await waitFor(() => !walking() && vacant())) return { ok: false, detail: 'no empty seat' };
            vacant().click();
            byId('add-ai-confirm').click();
            const start = byId('btn-start');
            if (!await waitFor(() => !byId('waiting-cta').hidden && !start.disabled)) {
              return { ok: false, detail: 'friend room did not wait for host' };
            }
            await new Promise(r => setTimeout(r, 400));
            if (!start.getClientRects().length || byId('hud-hand-badge').textContent !== '未开始' ||
                document.querySelector('#my-seat .playing-card:not(.back)')) {
              return { ok: false, detail: 'unexpected deal before host confirmation' };
            }
            start.click();
            if (!byId('table-options').open || byId('save-start').disabled) return { ok: false, detail: 'missing game setup' };
            byId('save-start').click();
          }
          const hasCards = () => !walking() &&
            document.querySelectorAll('#my-seat .playing-card:not(.back)').length === 2;
          if (!await waitFor(hasCards)) return { ok: false, detail: 'missing private cards after seating ' + document.body.innerText.slice(0, 320) };
          if (byId('hud-sng-badge').hidden === tournament) return { ok: false, detail: 'incorrect game mode' };
          if (tournament && byId('sng-next-blinds').textContent !== '32 / 64') {
            return { ok: false, detail: 'custom blind schedule missing' };
          }
          document.querySelector('#table-screen [data-game-settings]').click();
          const settings = byId('game-settings-modal');
          if (!settings.open || !settings.contains(byId('walk-controls')) || byId('walk-controls').hidden !== classic) {
            return { ok: false, detail: 'game settings help' };
          }
          if (friend) {
            const choose = (id, value) => {
              byId(id).value = value;
              byId(id).dispatchEvent(new Event('change', { bubbles: true }));
            };
            if (byId('settlement-times').hidden || byId('settlement-fold').value !== '3' ||
                byId('settlement-showdown').value !== '4.5') {
              return { ok: false, detail: 'incorrect settlement defaults' };
            }
            for (const [id, initial] of [['settlement-fold', 3], ['settlement-showdown', 4.5]]) {
              const step = delta => document.querySelector('[data-for="' + id + '"][data-settlement-step="' + delta + '"]').click();
              const displayed = value => byId(id).valueAsNumber === value && byId(id).nextElementSibling.value === value + ' 秒';
              step(1);
              if (!displayed(initial + 0.5)) return { ok: false, detail: 'time increment failed ' + id };
              step(-1);
              if (!displayed(initial)) return { ok: false, detail: 'time decrement failed ' + id };
            }
            if (classic) {
              choose('settlement-fold', '2');
              if (!await waitFor(() => byId('settlement-fold').nextElementSibling.value === '2 秒')) {
                return { ok: false, detail: 'room did not confirm settlement settings' };
              }
            }
            if (byId('walk-rules').hidden !== classic) return { ok: false, detail: 'walk rules visibility' };
            if (!classic) {
              const cost = byId('rule-punchCost');
              document.querySelector('[data-for="rule-punchCost"][data-rule-step="1"]').click();
              if (cost.value !== '9') return { ok: false, detail: 'walk rule increment' };
              byId('walk-rules-save').click();
              if (!await waitFor(() => byId('walk-rules-save').textContent === '已应用' && cost.value === '9')) {
                return { ok: false, detail: 'walk rules not confirmed' };
              }
              byId('walk-rules-reset').click();
              byId('walk-rules-save').click();
              if (!await waitFor(() => byId('walk-rules-save').textContent === '已应用' && cost.value === '8')) {
                return { ok: false, detail: 'walk rules reset' };
              }
            }
            const original = byId('game-resolution').value;
            const originalQuality = byId('game-quality').value;
            choose('game-resolution', '720');
            choose('game-quality', 'low');
            const canvas = document.querySelector('#scene3d-mount canvas');
            if (!await waitFor(() => canvas?.height === 720 && byId('game-resolution-info').textContent.includes('720'))) {
              return { ok: false, detail: '720p resolution mismatch ' + canvas?.height };
            }
            choose('game-quality', 'high');
            if (canvas.height !== 720) return { ok: false, detail: 'quality changed resolution' };
            choose('game-quality', originalQuality);
            choose('game-resolution', original);
          }
          settings.close();
          const expected = friend ? 1 : 8;
          let ready = false;
          for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 150));
            const tbl = document.getElementById('table-screen');
            const opp = document.getElementById('opponents');
            if (tbl && !tbl.classList.contains('hidden') && opp && opp.querySelectorAll('.seat-card').length === expected) {
              ready = true;
              break;
            }
          }
          const dealerSel = document.getElementById('dealer-select');
          if (dealerSel) {
            dealerSel.value = 'sakura';
            dealerSel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const coachBtn = document.getElementById('btn-coach-toggle');
          if (coachBtn) coachBtn.click();
          await new Promise((r) => setTimeout(r, 250));
          const coachPanel = document.getElementById('coach-panel');
          const coachOpenOk = !coachPanel || !coachPanel.hidden;
          const oppCount = (document.getElementById('opponents') || {}).children?.length || 0;
          if (friend && classic) {
            const fold = byId('btn-fold');
            const countdown = () => byId('turn-text').textContent.includes('自动发牌');
            if (!await waitFor(() => countdown() || (!fold.disabled && fold.getClientRects().length))) {
              return { ok: false, detail: 'missing first action' };
            }
            if (!countdown()) fold.click();
            if (!await waitFor(countdown) || !byId('waiting-cta').hidden) {
              return { ok: false, detail: 'expected auto-deal countdown without next-hand button' };
            }
            const pause = byId('btn-pause-toggle');
            pause.click();
            if (!await waitFor(() => !byId('paused-status').hidden)) return { ok: false, detail: 'pause failed' };
            byId('settlement-reset').click();
            if (!await waitFor(() => byId('settlement-fold').value === '3')) {
              return { ok: false, detail: 'settlement defaults not restored' };
            }
            await new Promise(r => setTimeout(r, 2200));
            if (byId('hud-hand-badge').textContent !== '第 1 手') {
              return { ok: false, detail: 'dealt while paused' };
            }
            pause.click();
            if (!await waitFor(() => byId('hud-hand-badge').textContent === '第 2 手' && hasCards())) {
              return { ok: false, detail: 'second deal missing after resume' };
            }
          }
          const has3d = !!window.HoldLab3D;
          const hasMount = !!document.getElementById('scene3d-mount');
          const text = document.body.innerText;
          if (coachPanel && !coachPanel.hidden) coachBtn.click();
          let stoodUp = byId('btn-stand-up').hidden;
          if (friend && classic) {
            const room = byId('room-code-text').textContent;
            byId('btn-table-options').click();
            byId('end-game').click();
            byId('confirm-end').click();
            if (!await waitFor(() => byId('hud-hand-badge').textContent === '未开始')) {
              return { ok: false, detail: 'game did not reset' };
            }
            byId('btn-table-options').click();
            byId('create-mode').value = 'sng';
            byId('create-mode').dispatchEvent(new Event('change'));
            byId('create-bb').value = '30';
            byId('create-sng-entries').value = '2';
            byId('save-start').click();
            if (!await waitFor(() => byId('rank-list').children.length === 2 && hasCards() &&
                byId('rank-list').textContent.includes('1 / 2') && !byId('floating-ranks').hidden)) {
              return { ok: false, detail: 'SNG setup or rankings failed ' + document.body.innerText.slice(0, 240) };
            }
            byId('rank-toggle').click();
            if (!byId('rank-list').hidden) return { ok: false, detail: 'ranking collapse failed' };
            byId('btn-pause-toggle').click();
            if (!await waitFor(() => byId('btn-pause-toggle').classList.contains('is-paused'))) {
              return { ok: false, detail: 'could not pause SNG' };
            }
            byId('btn-table-options').click();
            byId('live-blind-minutes').value = '7';
            byId('apply-blind-minutes').click();
            if (!await waitFor(() => byId('sng-blind-levels').textContent.includes('15 / 30 · 7 分钟')) ||
                byId('room-code-text').textContent !== room) return { ok: false, detail: 'clock or room changed unexpectedly' };
          }
          if (tournament) {
            byId('btn-stand-up').click();
            document.querySelector('#stand-up-modal button[value="stand"]').click();
            if (!await waitFor(() => !byId('btn-return-seat').hidden && !walking())) {
              return { ok: false, detail: 'SNG did not retain my seat' };
            }
            byId('btn-return-seat').click();
            stoodUp = await waitFor(() => !byId('btn-stand-up').hidden && byId('btn-return-seat').hidden);
          } else if (!classic) {
            document.querySelector('#btn-stand-up').click();
            document.querySelector('#stand-up-modal button[value="stand"]').click();
            stoodUp = await waitFor(walking);
            if (!seatActionsHidden()) return { ok: false, detail: 'seat controls visible after standing' };
            byId('btn-table-options').click();
            byId('end-game').click();
            byId('confirm-end').click();
            if (!await waitFor(() => byId('hud-hand-badge').textContent === '未开始') || !walking() || !seatActionsHidden()) {
              return { ok: false, detail: 'host controls after ending from rail' };
            }
          }
          return {
            ok: stoodUp && ready && has3d && hasMount && oppCount === expected && coachOpenOk && text.includes('底池'),
            hasBridge: !!(window.holdlab && window.holdlab.solvePostflopGto && window.holdlab.getAiConfig),
            pageErrors: (window.__holdlabErrors || []).slice(),
            detail: { stoodUp, ready, has3d, hasMount, oppCount, coachOpenOk, sample: text.slice(0, 180) }
          };
        })()`);
        clearTimeout(timer);
        const allErrors = errors.concat(res.pageErrors || []);
        if (!res.ok) return finish(false, `dom check failed: ${JSON.stringify(res.detail)}`);
        if (!res.hasBridge) return finish(false, 'preload bridge missing');
        if (allErrors.length) return finish(false, `renderer errors: ${allErrors.join(' | ')}`);
        finish(true);
      } catch (err) {
        clearTimeout(timer);
        finish(false, `executeJavaScript ${err && err.message}`);
      }
    }, 500);
  });
}

function resolveWindowIcon() {
  const assetDirs = [
    path.join(process.resourcesPath, 'build'),
    path.join(app.getAppPath(), 'build'),
    path.join(__dirname, '..', '..', 'build')
  ];
  for (const fileName of ['icon.ico', 'icon.png']) {
    for (const dir of assetDirs) {
      const iconPath = path.join(dir, fileName);
      if (existsSync(iconPath)) return iconPath;
    }
  }
  return undefined;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 700,
    title: 'HoldLab 德州教学桌',
    icon: resolveWindowIcon(),
    backgroundColor: '#0f1a14',
    autoHideMenuBar: true,
    show: !SMOKE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  let closingForHandoff = false;
  mainWindow.on('close', async (event) => {
    if (quitting) return;
    const activeRoom = room;
    if (!closingForHandoff && !activeRoom?.hasOtherOnlineHumans()) return;
    event.preventDefault();
    if (closingForHandoff) return;
    closingForHandoff = true;
    try {
      await activeRoom.prepareHostQuit();
    } catch (err) {
      console.error('[holdlab] host handoff failed:', err);
    } finally {
      quitting = true;
      mainWindow?.destroy();
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F11' || input.isAutoRepeat) return;
    event.preventDefault();
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  mainWindow.on('page-title-updated', (e) => e.preventDefault());
  if (SMOKE) runSmoke(mainWindow);
  mainWindow.loadFile(path.join(__dirname, '..', 'client', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

Menu.setApplicationMenu(null);
registerIpc();

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  quitting = true;
  stopRoom().finally(() => app.quit());
});

app.on('before-quit', () => {
  quitting = true;
  easyTierManager.stopSync();
  stopActiveGtoWorker();
  if (room) {
    try {
      room.stop();
    } catch (_) {
      /* ignore */
    }
  }
});
app.on('will-quit', () => easyTierManager.stopSync());
process.on('exit', () => easyTierManager.stopSync());
