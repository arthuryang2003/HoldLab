'use strict';
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('path');
const { pathToFileURL } = require('node:url');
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

const TENCENT_CLOUD_URL = 'wss://43.142.18.248/';
let smokeCloud = null;
let mainWindow = null;
let room = null;
let roomOperation = Promise.resolve();
let connectionAttempt = 0;
let quitting = false;
let activeGtoWorker = null;
let gtoSeq = 0;
let deepSeekService = null;
let updateService = null;
const { EosTunnel, loadEos } = require('./eosTunnel');
const eos = new EosTunnel({
  load: () => loadEos(path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../vendor'), 'eos'), app.getPath('userData')),
  onStatus: status => sendToRenderer('holdlab:p2p-status', status)
});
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
  const raw = path.join(__dirname, '..', 'games', 'poker', 'engine', 'gtoWorker.js');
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
  if (!preserveTunnel) eos.stop();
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
      const useEos = r.eosOnly;
      info.p2p = useEos ? await eos.start('host', { roomCode: info.roomCode, roomPort: info.port }) : await easyTierManager.startHost({
        roomCode: info.roomCode,
        roomPort: info.port,
        customPeers: config.p2pPeers
      });
      if (useEos && !info.p2p.ok) throw Error(info.p2p.error);
      info.shareCode = formatRoomShareCode(info.roomCode, info.port, useEos ? 'eos' : 'easytier');
    }
    return info;
  } catch (err) {
    if (room === r) await stopRoom({ preserveTunnel: startP2pLater });
    throw err;
  }
}

function isClientMainFrame(event) {
  const wc = mainWindow?.webContents;
  const url = pathToFileURL(path.join(__dirname, '..', 'client', 'index.html')).href;
  const expected = url + (SMOKE && argv.includes('--smoke-lift') ? '?smoke-lift=1' : '');
  return !!wc && !wc.isDestroyed() && event.sender === wc && !!event.senderFrame &&
    event.senderFrame === wc.mainFrame && event.senderFrame.url === expected && wc.getURL() === expected;
}

function checkSaveRequest(event, request, operation) {
  if (!isClientMainFrame(event)) throw Error('无效的存档窗口');
  if(!request||typeof request.ownerUid!=='string'||!/^HL-[A-Z0-9]{6}$/.test(request.ownerUid)||request.ownerUid.length!==9||
    (operation!=='list'&&![1,2,3].includes(request.slot))||
    (operation==='write'&&typeof request.overwrite!=='boolean')||
    (request.cloud!==undefined&&typeof request.cloud!=='boolean')||
    (request.targetCloud!==undefined&&typeof request.targetCloud!=='boolean'))throw Error('无效的存档请求');
  if(request.cloud===true){
    if(operation==='read')throw Error('请返回大厅后恢复存档');
    if(quitting)throw Error('程序正在退出');
    return;
  }
  if(operation==='read'&&request.targetCloud===true&&(request.roomId!=null||quitting))throw Error('请返回大厅后恢复存档');
  // Leaving a walking room defers its shutdown. Don't replace a live room,
  // but allow the lobby to reopen a slot once the last connection has left.
  if(!room||(request.roomId==null&&!room.pendingHandoff&&!room.social.members.size&&!room._onlineHumans().length)){
    if(operation==='write'||request.roomId!=null)throw Error('当前房间已关闭');
    return;
  }
  const host=room._currentHost();
  if(!host?.isHost||host.ws?.readyState!==1||host.clientUid!==request.ownerUid||request.roomId!==room.roomId||
      !host.playerToken||host.playerToken!==request.playerToken||request.hostKey!==room.hostKey)throw Error('只有本机当前房主可以管理存档');
  if(room.pendingHandoff||room.roomClosing||quitting)throw Error('房间正在切换，请稍后重试');
  if(operation==='read'){
    if([...room.social.members.values()].some(entry=>entry.ride))throw Error('请等电梯到站后再恢复');
    if(room.social.members.size>1||room.hasOtherOnlineHumans())throw Error('请先让其他玩家离开当前房间，再恢复存档');
  }
}

async function loadSavedRoom(data, checkCurrent) {
  const {RoomServer}=require('../server/roomServer');
  const {snapshot,owner}=data;
  const local=!!(snapshot.clubPractice||snapshot.practiceGame||snapshot.autoStart&&!snapshot.enableP2p);
  const candidate=RoomServer.fromSave(data,{
    port:0,host:local?'127.0.0.1':undefined,enableP2p:!local&&!!snapshot.enableP2p,p2pPeers:snapshot.p2pPeers,
    onRoomEmpty(){return queueRoomOperation(async()=>{if(room===candidate)await stopRoom();});}
  });
  try{
    // Bind an independent port before retiring the previous room. A bad save or
    // bind error must never evict players from the current session.
    const info=await candidate.start();
    checkCurrent();
    if(quitting)throw Error('程序正在退出');
    await stopRoom();
    room=candidate;
    if(candidate.enableP2p){
      try {
        const options={roomCode:info.roomCode,roomPort:info.port,customPeers:candidate.p2pPeers};
        info.p2p=candidate.eosOnly ? await eos.start('host',options) : await easyTierManager.startHost(options);
      } catch(error) {
        info.p2p={ok:false,state:'error',error:error.message}; // Keep the restored LAN room usable.
      }
      info.shareCode=formatRoomShareCode(info.roomCode,info.port,candidate.eosOnly?'eos':'easytier');
    }
    return {...info,enableP2p:candidate.enableP2p,walkEnabled:candidate.walkEnabled,
      practiceMahjong:!!snapshot.practiceGame,clubPractice:!!snapshot.clubPractice,flatTable:!!snapshot.flatTable,
      nickname:owner.nickname,avatar:owner.avatar,playerToken:owner.playerToken,dealerAvatar:snapshot.config.dealerAvatar};
  }catch(error){
    if(room===candidate)room=null;
    await candidate.stop();throw error;
  }
}

function cloudGatewayAddress() {
  return smokeCloud?.url ?? TENCENT_CLOUD_URL;
}

function registerIpc() {
  const { createCloudResumeStore, normalizeGatewayAddress } = require('./cloudResume');
  const resume = createCloudResumeStore(app.getPath('userData'), safeStorage);
  const validGateway = request => normalizeGatewayAddress(request?.address) === normalizeGatewayAddress(cloudGatewayAddress());
  ipcMain.handle('holdlab:remember-cloud-player', (event, request) =>
    isClientMainFrame(event) && validGateway(request) ? resume.remember(request) : false);
  ipcMain.handle('holdlab:recall-cloud-player', async (event, request) => {
    if (!isClientMainFrame(event) || !validGateway(request)) return null;
    const token = await resume.recall(request);
    return isClientMainFrame(event) ? token : null;
  });
  const saves=require('./saveStore').createSaveStore(app.getPath('userData'),safeStorage);
  const { createCloudSaves, cloudSaveScope } = require('./cloudSaves');
  const cloudSaves = createCloudSaves(cloudGatewayAddress);
  for(const action of ['list','write','read','delete']){
    ipcMain.handle('holdlab:room-save-'+action,(event,request)=>queueRoomOperation(async()=>{
      const validate=()=>checkSaveRequest(event,request,action);
      validate();
      const {ownerUid,slot}=request;
      if(request.cloud===true){
        const scope=cloudSaveScope(request);
        if(action!=='write'){
          // These are local-only operations. Match the device's remembered
          // room identity without asking the gateway to create another save.
          const token=await resume.recall({address:cloudGatewayAddress(),roomId:scope.roomId,clientUid:ownerUid});
          validate();
          if(token!==scope.playerToken)throw Error('无法验证本机的云房身份，请重新进入房间后重试');
        }
        const options={ownedOnly:true,overwrite:request.overwrite};
        if(action==='list')return saves.list(ownerUid,options);
        if(action==='delete')return saves.remove(slot,ownerUid,options);
        // Only the gateway can authorize an online host and export its room.
        const data=await cloudSaves.save(scope);
        validate();
        await saves.write(slot,data,options);
        return saves.list(ownerUid,options);
      }
      if(action==='list')return saves.list(ownerUid);
      if(action==='delete')return saves.remove(slot,ownerUid);
      if(action==='write'){
        await saves.write(slot,room.exportSave(ownerUid),{overwrite:request.overwrite});
        return saves.list(ownerUid);
      }
      const data=await saves.read(slot,ownerUid);
      validate();
      if(request.targetCloud===true){
        const info=await cloudSaves.restore(ownerUid,data);
        validate();
        return info;
      }
      if(data.cloud===true)throw Error('此存档只能恢复到云端房间');
      return loadSavedRoom(data,validate);
    }));
  }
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
      // Isolate offline smoke rooms from a running copy of the desktop client.
      port: Number.isFinite(Number(o.port)) ? Number(o.port) : SMOKE && !o.enableP2p ? 0 : DEFAULT_PORT,
      ...normalizeBlinds({ bigBlind: o.bigBlind, smallBlind: o.smallBlind }),
      turnTimeLimitSec: normalizeTurnTimeLimit(o.turnTimeLimitSec),
      startingStack: Number(o.startingStack) || 2000,
      allowCoach: o.allowCoach !== false,
      mahjongConfig: o.mahjongConfig,
      startGame: o.startGame === 'empty' && o.walkEnabled === true ? 'empty' : require('../shared/protocol').clubGame(o.startGame)?.id || 'poker',
      flatTable: o.flatTable === true && ['riichi','shanghai'].includes(o.startGame),
      clubPractice: o.clubPractice === true && o.startGame === 'empty' && o.walkEnabled === true && !o.enableP2p && Number(o.port) === 0,
      walkEnabled: require('../shared/protocol').clubGame(o.startGame)?.supports2D===false || o.walkEnabled === true,
      enableP2p: Boolean(o.enableP2p),
      transport: o.transport === 'eos' ? 'eos' : 'easytier',
      p2pPeers: o.p2pPeers
    };
    if (o.mode === 'sng') Object.assign(config, { mode: 'sng', sng: o.sng });
    if (o.maxSeats !== undefined) config.maxSeats = Number(o.maxSeats);
    if (o.aiCount !== undefined) config.aiCount = Number(o.aiCount);
    if (o.aiDifficulty !== undefined) config.aiDifficulty = o.aiDifficulty;
    if (o.dealerAvatar !== undefined) config.dealerAvatar = o.dealerAvatar;
    if (o.autoStart !== undefined) config.autoStart = Boolean(o.autoStart);
    if (require('../shared/protocol').clubGame(o.practiceGame)?.supports2D===false && !config.enableP2p && config.walkEnabled && config.port === 0) {
      config.practiceGame = o.practiceGame; config.host = '127.0.0.1';
    }
    if (config.clubPractice) config.host = '127.0.0.1';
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
      shareCode: formatRoomShareCode(info.roomCode, info.port, snapshot.transport === 'eos' ? 'eos' : 'easytier'),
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
    if (current.eosOnly) {
      await easyTierManager.stop();
      return eos.start('host', { roomCode, roomPort });
    }
    eos.stop();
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
    eos.stop();
    if (options.transport === 'eos') {
      await easyTierManager.stop();
      if (isCancelled()) return cancelled;
      const result = await eos.start('client', { roomCode });
      return isCancelled() ? cancelled : result;
    }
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
    eos.stop();
    await easyTierManager.stop();
    return true;
  });
  ipcMain.handle('holdlab:eos-available', () => Boolean(eos.load()));
  ipcMain.handle('holdlab:p2p-status', () => eos.session ? eos.status : easyTierManager.getStatus());
  const MODEL_ALLOWLIST = new Set([
    'dealer-miku.glb', 'dealer-sakura.glb', 'dealer-yuki.glb', 'exterior-bund.glb',
    'avatar-bear.glb', 'avatar-shark.glb', 'avatar-lion.glb', 'avatar-shiba.glb', 'avatar-fox.glb', 'avatar-rabbit.glb'
  ]);
  ipcMain.handle('holdlab:read-model', async (event, fileName) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
        typeof fileName !== 'string' || !MODEL_ALLOWLIST.has(fileName)) return null;
    try {
      const data = await require('node:fs').promises.readFile(path.join(__dirname, '..', 'client', 'assets', 'models', fileName));
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  });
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
  ipcMain.handle('holdlab:open-wiki-rule',async (_e,title)=>{
    const url=require('../games/fogbell/wiki').ruleURL(title);
    if(!url)return false;
    try{await shell.openExternal(url);return true;}catch{return false;}
  });
  ipcMain.handle('holdlab:open-role-page', async (_e, id) => {
    const address = require('../games/fogbell/wiki').articleURL(id);
    if (!address) return false;
    try {
      await shell.openExternal(address);
      return true;
    } catch {
      return false;
    }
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
  const timer = setTimeout(() => finish(false, 'timeout'), argv.some(a=>['--smoke-lift','--smoke-pool','--smoke-saves','--smoke-characters','--smoke-eos-host'].includes(a))?120000:60000);
  wc.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const js = source => wc.executeJavaScript(source);
        if (!argv.includes('--smoke-cloud')) {
          // Legacy local/EOS smoke scenarios must explicitly opt out of cloud.
          await js(`for (const select of document.querySelectorAll('#create-room-mode,#join-room-mode')) {
            select.value = 'friend'; select.dispatchEvent(new Event('change'));
          }`);
        }
        const until = async (fn, label) => {
          for (let i=0;i<100;i++) { if(await fn())return; await new Promise(r=>setTimeout(r,75)); }
          throw new Error(label);
        };
        const shotPath=process.env.HOLDLAB_SMOKE_SCREENSHOTS;
        const shot=async label=>{
          if(!shotPath)return;
          await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
          let image=await wc.capturePage();if(image.isEmpty())throw new Error(`empty capture: ${label}`);
          if(label==='mahjong-seated'){
            const hasTable=img=>{
              const {width:w,height:h}=img.getSize(), pixels=img.toBitmap();
              let colored=0;
              for(let y=Math.round(h*.28);y<h*.67;y+=13)for(let x=Math.round(w*.28);x<w*.72;x+=13){
                const i=(y*w+x)*4, b=pixels[i],g=pixels[i+1],r=pixels[i+2];
                if(b>66&&b>r+22&&g>r+10)colored++;
              }
              return colored>25;
            };
            await until(async()=>{if(hasTable(image))return true;image=await wc.capturePage();return hasTable(image);},'capture did not show 3D blue table felt');
          }
          mkdirSync(shotPath,{recursive:true});writeFileSync(path.join(shotPath,`${label}.png`),image.toPNG());
        };
        const complete=async()=>{
          const pageErrors=await js('window.__holdlabErrors');clearTimeout(timer);
          return errors.length||pageErrors.length?finish(false,errors.concat(pageErrors).join(' | ')):finish(true);
        };
        const verifyControls=async(scope, scrolling=false)=>{
          const failures=await js(`(()=>{
            const root=document.querySelector(${JSON.stringify(scope)});
            const scroll=${scrolling};
            if(!root||!root.getClientRects().length)return ['missing root'];
            const prev=root.scrollTop;
            const controls=[...root.querySelectorAll('button,select,input:not([type="hidden"]),summary')].filter(e=>e.checkVisibility()&&!e.closest('[hidden],[inert]'));
            const problems=[];
            for(const e of controls){
              if(scroll)e.scrollIntoView({block:'nearest'});
              const r=e.getBoundingClientRect(), name=e.id||e.getAttribute('aria-label')||e.textContent.trim();
              if(r.left<-1||r.top<-1||r.right>innerWidth+1||r.bottom>innerHeight+1||r.width<14||r.height<14){problems.push(name+': outside viewport '+JSON.stringify([r.x,r.y,r.width,r.height,innerWidth,innerHeight,scrollX,scrollY,root.parentElement.scrollTop]));continue;}
              if(e.tagName==='BUTTON'&&(e.scrollWidth>e.clientWidth+3||e.scrollHeight>e.clientHeight+3)){problems.push(name+': clipped label');continue;}
              const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
              if(!e.disabled&&!(hit===e||e.contains(hit)))problems.push(name+': covered by '+(hit?.id||hit?.className||hit?.tagName||'none'));
            }
            root.scrollTop=prev;
            return controls.length?problems:['no controls'];
          })()`);
          if(failures.length)throw new Error(scope+' layout: '+failures.join(', '));
        };
        const verifyLobby=async()=>{
          const problem=await js(`(()=>{
            const byId=id=>document.getElementById(id), lobby=byId('lobby');
            const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.left>=0&&r.bottom<=innerHeight+1&&r.right<=innerWidth+1;};
            const games=['ai-game','create-game'].map(byId);
            const select=(e,v)=>{e.value=v;e.dispatchEvent(new Event('change'));};
            for(let i=0;i<2;i++){
              const presentation=byId(['ai','create'][i]+'-presentation');
              select(presentation,'walk');
              if(!visible(presentation)||games[i].checkVisibility()||!games[i].disabled)return '3D exposed a game picker';
              select(presentation,'classic');
              if([...games[i].options].map(o=>o.value).join(',')!=='poker,riichi,shanghai')return 'incorrect 2D games';
            }
            for(const v of ['poker','shanghai','riichi']){
              const before=games[1].value;
              select(games[0],v);
              if(games[1].value!==before)return 'games affect each other';
              select(games[1],v);
              const brand=lobby.querySelector('.brand').getBoundingClientRect(), grid=lobby.querySelector('.lobby-grid').getBoundingClientRect();
              if((lobby.scrollHeight<=lobby.clientHeight+1&&Math.abs(brand.top-(innerHeight-grid.bottom))>2)||Math.abs(grid.left-(innerWidth-grid.right))>2)return 'lobby not centered: '+v+' '+JSON.stringify({top:brand.top,bottom:grid.bottom,innerHeight});
              if(!['btn-ai-start','btn-create','btn-join',...games.map(e=>e.id)].every(id=>visible(byId(id)))||lobby.scrollHeight>lobby.clientHeight+1)return 'lobby overflow or primary entry hidden: '+v;
              for(const prefix of ['ai','create']){
                const form=byId('form-'+prefix),more=form.querySelector('.lobby-more');
                const rules=byId(prefix+'-riichi-presentation'),sh=byId(prefix+'-shanghai-options');
                if(!more.contains(rules)||!more.contains(sh)||rules.checkVisibility()||sh.checkVisibility())return 'settings outside collapsed parameters';
                more.querySelector('summary').click();
                if(rules.checkVisibility()!==(v==='riichi')||sh.checkVisibility()!==(v==='shanghai'))return 'wrong parameters: '+prefix+v;
                if(v==='shanghai'&&byId(prefix+'-shanghai-clock').value!=='standard')return 'wrong default clock';
                more.querySelector('summary').click();lobby.scrollTop=0;
              }
            }
            return null;
          })()`);
          if(problem)throw new Error(problem);
          await verifyControls('#lobby',true);await shot('lobby-riichi');
          await js("document.querySelector('#form-create .lobby-more summary').click();document.querySelector('#create-riichi-presentation button').click();document.querySelector('#create-mj-rules details').open=true;true");
          await verifyControls('#create-mj-rules',true);await shot('mahjong-create');
          await js("document.querySelector('#create-mj-rules footer button').click();true");
          const hidden=await js(`(()=>{
            const lobby=document.getElementById('lobby');
            for(const e of lobby.querySelectorAll('.lobby-game-picker')){e.value='poker';e.dispatchEvent(new Event('change'));}
            const details=[...lobby.querySelectorAll('details')];details.forEach(e=>e.open=true);
            const hidden=['join-p2p-peers','ai-avatar-picker','ai-nick','create-nick','create-enable-p2p','create-p2p-peers'].filter(id=>{
              const e=document.getElementById(id);e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return r.width<=0||r.height<=0||r.right>innerWidth+1||r.bottom>innerHeight+1;
            });
            details.forEach(e=>e.open=false);
            for(const id of ['ai-presentation','create-presentation']){const e=document.getElementById(id);e.value='walk';e.dispatchEvent(new Event('change'));}
            lobby.scrollTop=0;return hidden;
          })()`);
          if(hidden.length)throw new Error(`unreachable lobby fields: ${hidden.join(', ')}`);
          await shot('lobby');
        };
        if (shotPath || argv.some(a=>a==='--smoke-lift'||a==='--smoke-mahjong')) await verifyLobby();
        if(argv.includes('--smoke-eos-host')){
          await until(()=>js(`document.querySelector('#form-create .room-transport option[value=eos]')?.disabled===false`),'EOS components or local configuration unavailable');
          await js(`(()=>{
            const route=document.querySelector('#form-create .room-transport');
            if(route.value!=='eos') throw Error('EOS should be the default host transport');
            document.getElementById('create-enable-p2p').checked=true;
            document.getElementById('btn-create').click();
          })()`);
          await js(`new Promise(resolve=>{
            const btn=document.getElementById('btn-create');
            const check=()=>{if(!btn.disabled){observer.disconnect(); resolve(true);}};
            const observer=new MutationObserver(check);observer.observe(btn,{attributes:true});check();
          })`);
          if(!room?.eosOnly || eos.status?.state!=='ready') throw Error(eos.status?.error || 'EOS host was not ready');
          await until(()=>room?._currentHost()?.ws?.readyState===1 && js(`document.getElementById('conn-ping').title.includes('平均')`),'EOS local host failed to join');
          process.stdout.write('EOS_HOST_READY_OK\n');
          await stopRoom();
          return complete();
        }
        if(argv.includes('--smoke-cloud')){
          if (!userDataArg) throw Error('cloud smoke requires isolated user data');
          await require('./cloudSmoke')({...smokeCloud,js,until,wc,join:argv.includes('--cloud-guest'),getRoom:()=>room});
          return complete();
        }
        if(argv.includes('--smoke-network')){
          await require('./networkSmoke')({js,until});
          return complete();
        }
        if(argv.includes('--smoke-saves')){
          if(!userDataArg)throw Error('save smoke requires isolated user data');
          await require('./saveSmoke')({argv,js,until,verifyControls,shot,getRoom:()=>room,wc});
          return complete();
        }
        if(argv.includes('--smoke-fogbell')){
          await require('./fogbellSmoke')({js,until,shot,getRoom:()=>room,argv,wc});
          return complete();
        }
        if(argv.includes('--smoke-club-mahjong')){
          await require('./mahjongClubSmoke')({argv,js,until,verifyControls,shot,getRoom:()=>room});
          return complete();
        }
        if(argv.includes('--smoke-pool')||argv.includes('--smoke-shanghai')){
          await require('./clubSmoke')({argv,js,until,verifyControls,shot,getRoom:()=>room,wc});
          return complete();
        }
        if (argv.includes('--smoke-lift')||argv.includes('--smoke-riichi-room')) {
          const direct=argv.includes('--smoke-riichi-room');
          await js(`const presentation=document.getElementById('create-presentation');presentation.value='${direct?'classic':'walk'}';presentation.dispatchEvent(new Event('change'));
            if(${direct}){
              const game=document.getElementById('create-game');game.value='riichi';game.dispatchEvent(new Event('change'));
              document.querySelector('#form-create .lobby-more summary').click();document.querySelector('#create-riichi-presentation button').click();
              const rules=document.getElementById('create-mj-rules');
              rules.querySelector('.mj-rule-length button').click();
              rules.querySelector('details').open=true;
              const points=rules.querySelectorAll('input[type=number]');
              points[0].value='32000';points[1].value='31000';
              rules.querySelector('footer button:last-child').click();
              if(!rules.open||rules.querySelector('.mj-rule-error').hidden)throw Error('invalid points accepted');
              points[1].value='35000';rules.querySelector('footer button:last-child').click();
            }
            document.getElementById('create-enable-p2p').checked=false;
            document.getElementById('btn-create').click(); true`);
          if(direct){
            await until(()=>js(`document.getElementById('mahjong-floor').matches('.direct-table:not([hidden])')&&document.querySelector('#mj-stage[data-renderer=direct] canvas')?.checkVisibility()&&document.getElementById('walk-hud').hidden&&!!document.querySelector('.mj-actions button')`),'2D friend room did not open seated WebGL Mahjong');
            const table=room.social.floors.get(1).table,config=table.config;
            if(config.length!=='single'||config.startPoints!==32000||config.targetPoints!==35000)throw Error('friend room lost rules');
            if(!await js(`document.querySelector('#mj-pause').hidden&&!document.querySelector('#mj-yaku').hidden&&!document.querySelector('#mj-coach-toggle')`))throw Error('2D friend room toolbar incorrect');
            await verifyControls('#mj-toolbar');
            await js(`[...document.querySelectorAll('.mj-actions button')].find(b=>b.textContent==='开始牌局').click();true`);
            await until(()=>table.phase==='playing','direct friend room could not start');
            await shot('mahjong-friend-direct');
            return complete();
          }
          await until(()=>room?.social?.world(1)?.actors.size,'friend room did not create a walker on the initial floor');
          const { CLUB_LAYOUT:L }=require('../shared/protocol');
          const p=[...room.social.world(1).actors.values()][0];
          await until(()=>js(`!document.getElementById('walk-hud').hidden && !!document.querySelector('#scene3d-mount canvas')`),'3D walking view missing');
          const key = (type, code) => js(`window.dispatchEvent(new KeyboardEvent(${JSON.stringify(type)},{code:${JSON.stringify(code)},bubbles:true})); true`);
          const interact=async()=>{await key('keydown','KeyE');await key('keyup','KeyE');};
          if(room.social.floors.size!==1||room.social.floors.get(1).game!=='empty')throw new Error('3D lobby must create an empty first floor');
          Object.assign(p,{x:0,z:L.terminalPoker.z-1,dx:0,dz:0,expires:0});room.social.world(1).send();
          await until(()=>js(`document.getElementById('walk-status').textContent.includes('指定游戏')`),'empty club terminal missing');
          await interact();
          await until(()=>js(`document.getElementById('world-panel').open`),'empty club terminal did not open');
          await js(`[...document.querySelectorAll('#world-panel-body button')].find(b=>b.textContent==='德州扑克').click();true`);
          await until(()=>room.social.floors.get(1).game==='poker','could not install poker on first floor');
          const checkRoomCode=async scope=>{
            const code=await js(`(()=>{const b=document.querySelector('${scope} [data-room-settings]');b.click();const d=document.getElementById('room-settings');const code=d.open?document.getElementById('room-code-text').textContent:null;d.close();return code;})()`);
            if(!code||code==='—')throw new Error('room number missing in settings');return code;
          };
          await verifyControls('#conn-bar');
          const originalCode=await checkRoomCode('#table-screen');
          const lift=1, center=L.lifts[lift];
          const frame=()=>js('window.__holdlabLiftSmoke.frame()');
          const face=yaw=>js(`window.__holdlabLiftSmoke.face(${yaw}); true`);
          const tune=async id=>{
            const target=JSON.stringify(id);
            const sample=pitch=>js(`(async()=>{
              const smoke=window.__holdlabLiftSmoke;smoke.pitch(${pitch});
              await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
              const key=smoke.frame()?.keys.find(k=>k.id===${target});
              const rect=document.getElementById('scene3d-mount').getBoundingClientRect();
              return {hit:smoke.hit()===${target}, error:key?key.y-rect.top-rect.height/2:null};
            })()`);
            let lo=-1.96,hi=1.96;
            const left=await sample(lo);
            if(left.hit||(await sample(hi)).hit)return;
            for(let step=0;step<10;step++){
              const mid=(lo+hi)/2, value=await sample(mid);
              if(value.hit)return;
              if(Math.sign(value.error)===Math.sign(left.error))lo=mid;else hi=mid;
            }
            throw new Error('could not aim at '+id+' '+JSON.stringify(await frame()));
          };
          if(!direct){
            await js(`document.querySelector('#table-screen [data-game-settings]').click();true`);
            await verifyControls('#game-settings-modal',true);
            await js(`(()=>{
              const input=document.getElementById('my-nickname');input.closest('details').open=true;
              input.value='   ';document.getElementById('save-nickname').click();
              if(!input.checkVisibility()||!document.getElementById('nickname-status').textContent)throw Error('blank nickname accepted');
              input.value='松风听雨一二三四五六七八九十';
              input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return true;
            })()`);
            await until(()=>p.nickname==='松风听雨一二三四五六七八九十','nickname did not reach walking actor');
            await until(()=>js(`document.getElementById('nickname-status').textContent==='昵称已保存'`),'no rename acknowledgement');
            await shot('profile-renamed');
            await js(`document.getElementById('game-settings-modal').close(); document.querySelector('#table-screen [data-game-settings]').click();true`);
            if(!await js(`document.getElementById('my-nickname').value==='松风听雨一二三四五六七八九十'`))throw Error('reopen lost nickname');
            process.stdout.write('NICKNAME_UI_OK\n');
            const sensitivity=await js(`(()=>{
              const d=document.getElementById('game-settings-modal'), v=document.getElementById('game-lift-sensitivity');
              const prior=v.value;
              v.value='0.35';v.dispatchEvent(new Event('input',{bubbles:true}));
              const stored=JSON.parse(localStorage.getItem('holdlab_game_settings')).liftSensitivity;
              const display=v.nextElementSibling.value;d.close();
              return {prior,stored,display};
            })()`);
            if(!Number.isFinite(Number(sensitivity.prior))||sensitivity.stored!==.35||sensitivity.display!=='0.35×')throw new Error('lift setting not stored: '+JSON.stringify(sensitivity));
            const win=BrowserWindow.fromWebContents(wc);win.focus();wc.focus();
            await until(()=>js("document.hasFocus()&&!document.querySelector('dialog[open]')"),'lift window not focused');
            await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
            await wc.executeJavaScript(`(async()=>{
              const stage=document.getElementById('scene3d-mount');
              stage.focus({preventScroll:true});
              window.__liftLockLoss=0;
              document.addEventListener('pointerlockchange',()=>{if(document.pointerLockElement!==stage)window.__liftLockLoss++});
              stage.click();
              return true;
            })()`,true);
            await until(()=>js(`document.pointerLockElement?.id==='scene3d-mount'`),'Chromium pointer lock was not acquired');
            const assertLock=async()=>{
              if(!await js(`document.pointerLockElement?.id==='scene3d-mount'&&window.__liftLockLoss===0`))throw new Error('call, entry or ride released Chromium pointer lock');
            };
            await face(Math.PI/2);
            const assertName=()=>until(()=>js(`(()=>{
              const {selfName,selfNameRect:r,selfNameOpacity,liftKeyRects,liftHintRect}=HoldLab3D.getClubPresentation();
              const overlaps=(a,b)=>a&&b&&a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
              if(overlaps(r,liftHintRect)||liftKeyRects.some(key=>overlaps(liftHintRect,key)))return false;
              if(liftKeyRects.some(key=>overlaps(r,key)) ? !(selfNameOpacity>0&&selfNameOpacity<=.4) : selfNameOpacity!==1)return false;
              return selfName?.includes('松风')&&r&&r.width>0&&r.height>0&&r.x>=0&&r.y>=0&&r.x+r.width<=innerWidth&&r.y+r.height<=innerHeight&&
                (Math.abs(r.x+r.width/2-innerWidth/2)>r.width/2+5||Math.abs(r.y+r.height/2-innerHeight/2)>r.height/2+5);
            })()`),'missing, clipped or obstructing lift nameplate');
            for(const side of [0,lift]){
              Object.assign(p,{x:L.liftCalls[side],z:L.doorZ-1.05,dx:0,dz:0,expires:0});room.social.world(1).send();
              try{await until(()=>js(`window.__holdlabLiftSmoke.call()===${side}&&!document.getElementById('lift-hint').hidden`),'no proximity call hint');}
              catch(e){const hud=await js(`({call:window.__holdlabLiftSmoke.call(),hint:document.getElementById('lift-hint').textContent,walking:!document.getElementById('walk-hud').hidden})`);throw new Error(e.message+' '+JSON.stringify({side,x:p.x,z:p.z,walk:room.social.world(1).actors.size,phase:room.social.floors.get(1).lifts[side].phase,hud}));}
              await interact();await until(()=>room.social.floors.get(1).lifts[side].phase==='open','lift door did not open');
              await assertLock();
            }
            await face(0);
            Object.assign(p,{x:center,z:L.doorZ-.70,dx:0,dz:0,expires:0});room.social.world(1).send();
            await key('keydown','KeyW');
            try { await until(()=>p.z>L.doorZ+.72,'walk input did not cross open door'); }
            finally { await key('keyup','KeyW'); }
            Object.assign(p,{x:center,z:L.doorZ+L.keypadDepth-2.3,dx:0,dz:0,expires:0});room.social.world(1).send();
            await until(async()=> (await frame())?.keys.some(k=>k.id==='add'),'no vertical floor keys');
            await tune('add');
            const look=await js(`(async()=>{
              const smoke=window.__holdlabLiftSmoke;
              const tick=()=>new Promise(r=>requestAnimationFrame(r));
              const move=y=>{
                const event=new MouseEvent('mousemove',{bubbles:true,movementX:0,movementY:y});
                if(event.movementY!==y)Object.defineProperty(event,'movementY',{value:y});
                document.dispatchEvent(event);
              };
              const sample=()=>({pitch:smoke.look(),angle:smoke.frame().cameraPitch,hit:smoke.hit()});
              const sweep=async(y,count)=>{
                const points=[sample()];
                for(let i=0;i<count;i++){move(y);await tick();points.push(sample());}
                // Allow the same wall-clock settling time on high-refresh displays.
                const until=performance.now()+260;
                do{await tick();points.push(sample());}while(performance.now()<until);
                return points;
              };
              move(0);for(let i=0;i<16;i++)await tick();
              const before=sample();
              move(2048);await tick();const warp=sample();
              for(let i=0;i<60;i++)move(20);
              await tick();const burst=sample();
              for(let i=0;i<20;i++)await tick();
              const down=await sweep(4,38),up=await sweep(-4,80);
              return {before,warp,burst,down,up};
            })()`);
            if(Math.abs(look.warp.pitch-look.before.pitch)>.001||look.warp.pitch-look.burst.pitch<.001||look.warp.pitch-look.burst.pitch>.101)
              throw new Error('lift mouse spike or burst jumped: '+JSON.stringify([look.before,look.warp,look.burst]));
            for(const [points,sign] of [[look.down,-1],[look.up,1]]){
              if((points.at(-1).pitch-points[0].pitch)*sign<.12||Math.abs(points.at(-1).pitch-points.at(-5).pitch)>.002)
                throw new Error('lift mouse did not move and settle: '+JSON.stringify([points[0],points.at(-5),points.at(-1)]));
              for(let i=1;i<points.length;i++){
                const d=(points[i].pitch-points[i-1].pitch)*sign;
                const angle=(points[i].angle-points[i-1].angle)*sign;
                if(d<-.001||d>.101||angle<-.012||angle>.19)throw new Error('lift look jumped: '+JSON.stringify(points.slice(i-1,i+1)));
              }
            }
            if(!look.up.some(point=>point.hit==='add')||!look.down.some(point=>point.hit==null))throw new Error('mouse sweep did not cross a floor key');
            process.stdout.write('LIFT_MOUSE_SWEEP_OK\n');
            await tune('add');await assertName();await shot('lift-keypad');
            await interact();
            await until(()=>room.social.floors.get(2)?.lifts[lift].phase==='open'&&room.social.world(2)?.actors.size===1,'did not arrive upstairs');
            await until(()=>js(`!document.getElementById('btn-table-options').disabled`),'floor settings stayed locked after arrival');
            await assertLock();await assertName();process.stdout.write('NATIVE_POINTER_LOCK_OK\nLIFT_NAMEPLATE_OK\n');
            if(room.social.floors.get(2).game!=='empty')throw new Error('new floor must start empty');
            if(await js(`document.getElementById('world-panel').open`))throw new Error('elevator opened an HTML selector');
            if(await checkRoomCode('#table-screen')!==originalCode)throw new Error('room number changed on empty floor');
            await js(`document.getElementById('btn-table-options').click();[...document.querySelectorAll('#world-panel-body button')].find(b=>b.textContent==='日本麻将').click(); true`);
            await until(()=>room.social.floors.get(2).game==='riichi','empty floor assignment did not reach server');
          }
          const upstairs=room.social.floors.get(direct?1:2), avatar=[...upstairs.walk.actors.values()][0];
          if(avatar!==p)throw new Error('arrival did not preserve avatar');
          Object.assign(avatar,{x:0,z:L.chair+1.76,dx:0,dz:0,expires:0});
          if(upstairs.walk.blocked(avatar,0) || upstairs.walk.near(avatar)!==0)throw new Error('chair unreachable from walking area');
          upstairs.walk.send();
          await until(()=>js(`document.getElementById('walk-status').textContent.includes('入座')`),'available chair has no prompt');
          await shot('mahjong-walk');
          await interact();
          await until(()=>js(`!document.getElementById('mahjong-floor').hidden && document.querySelector('#scene3d-mount canvas')?.checkVisibility() && HoldLab3D.getClubPresentation().seated && !document.querySelector('#mj-stage canvas')`),'upstairs could not sit');
          if(await checkRoomCode('#mahjong-floor')!==originalCode)throw new Error('room number changed at Mahjong table');
          await verifyControls('#mj-toolbar');
          await until(()=>js(`!![...document.querySelectorAll('#mj-choices button')].find(b=>b.textContent==='开始牌局')`),'room start unavailable');
          await js(`[...document.querySelectorAll('#mj-choices button')].find(b=>b.textContent==='开始牌局').click();true`);
          await until(()=>js(`!document.getElementById('mj-end').hidden`),'match did not start');
          await js(`document.getElementById('btn-poker-floor').click();true`);
          await until(()=>js(`document.getElementById('mj-end-confirm').open`),'pause and stand confirmation missing');
          await js(`document.getElementById('mj-confirm-apply').click();true`);
          await until(()=>upstairs.walk.actors.size===1&&upstairs.table.paused,'pause and stand did not return to walking');
          await until(()=>js(`document.querySelector('#scene3d-mount canvas')?.dataset.mahjongBots==='3'`),'three rendered AI did not remain seated');
          await shot('mahjong-ai-after-stand');
          const after=[...upstairs.walk.actors.values()][0];
          if(upstairs.walk.blocked(after,0)||upstairs.walk.near(after)!==0)throw new Error('stand exit is blocked or too far from seat');
          Object.assign(after,{x:L.terminalMahjong.x,z:L.terminalMahjong.z-1,dx:0,dz:0,expires:0});upstairs.walk.send();
          await until(()=>js(`document.getElementById('walk-status').textContent.includes('牌桌设置')`),'central terminal did not show prompt');
          await interact();
          await until(()=>js(`document.getElementById('world-panel').open`),'central terminal did not open settings');
          await js(`[...document.querySelectorAll('#world-panel-body button')].find(b=>b.textContent==='结束游戏').click();true`);
          await js(`document.getElementById('mj-confirm-apply').click();true`);
          await until(()=>upstairs.table.phase==='waiting','standing host could not end paused match');
          if(!direct){
            await until(()=>js(`!document.getElementById('walk-hud').hidden`),'walking UI did not return');
            await face(0);
            if(upstairs.lifts[lift].phase==='idle'){
              Object.assign(after,{x:L.liftCalls[lift],z:L.doorZ-1.05,dx:0,dz:0,expires:0});upstairs.walk.send();
              await until(()=>js(`document.getElementById('lift-hint').textContent.includes('E  ·  呼叫')&&!document.getElementById('lift-hint').hidden`),'upstairs call not visible');
              await interact();
              await until(()=>upstairs.lifts[lift].phase==='open','did not call lift upstairs');
            }
            Object.assign(after,{x:center,z:L.doorZ+L.keypadDepth-2.3,dx:0,dz:0,expires:0});upstairs.walk.send();
            await until(async()=> (await frame())?.keys.some(k=>k.id===1),'return key not visible');
            await tune(1);await interact();
            await until(()=>room.social.floors.get(1).lifts[lift].phase==='open'&&room.social.world(1).actors.size===1,'did not return to first floor');
            if([...room.social.world(1).actors.values()][0]!==after)throw new Error('return ride replaced avatar');
            const later=room.social.addFloor(null,'shanghai');
            room.social.publishFloors();
            await until(()=>js(`!document.querySelector('#table-screen [data-room-settings]').disabled`),'room settings stayed disabled after returning');
            await js(`document.querySelector('#table-screen [data-room-settings]').click();true`);
            await until(()=>js(`document.getElementById('room-settings').open&&!!document.querySelector('[data-floor-delete="2"]')`),'deletable floor not listed');
            await verifyControls('#room-settings',true);
            const confirm=()=>js(`document.querySelector('[data-floor-delete="2"]').click();!document.getElementById('room-floor-confirm').hidden&&document.activeElement.id==='room-floor-cancel'`);
            if(!await confirm())throw new Error('delete confirmation lacks focus');
            await verifyControls('#room-settings',true);await shot('floor-management');
            await js(`document.getElementById('room-floor-cancel').click();true`);
            if(!room.social.floors.has(2)||!await confirm())throw new Error('cancel removed floor or did not recover');
            await js(`document.getElementById('room-floor-delete').click();true`);
            await until(()=>!room.social.floors.has(2),'floor was not deleted');
            await until(()=>js(`!document.querySelector('[data-floor-delete="2"]') && document.querySelector('[data-floor-delete="${later.id}"]')?.closest('li').textContent.includes('2F · 上海麻将') && document.getElementById('room-floor-status').textContent.includes('已删除')`),'deleting a middle floor did not renumber remaining rows');
            await js(`document.getElementById('room-settings').close();true`);
            await wc.executeJavaScript(`document.getElementById('scene3d-mount').click();true`,true);
            await until(()=>js(`document.pointerLockElement?.id==='scene3d-mount'`),'could not reacquire pointer lock after room settings');
            if(room.social.floors.get(1).lifts[lift].phase!=='open')throw new Error('return cabin was not open');
            Object.assign(after,{x:center,z:L.doorZ+L.keypadDepth-2.3,dx:0,dz:0,expires:0});room.social.world(1).send();
            await until(async()=> (await frame())?.keys.some(k=>k.id===later.id),'renumbered floor lost its stable physical key');
            await tune(later.id);
            await until(()=>js(`document.getElementById('lift-hint').textContent.includes('前往 2F · 上海麻将 · 0/4 入座 · 等待中')`),'elevator floor, available seats or phase missing');
            await shot('lift-renumbered-key');
            await interact();
            await until(()=>room.social.world(later.id).actors.size===1,'renumbered key took passenger to the wrong floor');
            await js(`document.getElementById('room-settings').close();true`);
          }
          return complete();
        }
        if (argv.includes('--smoke-mahjong')) {
          await js(`const presentation=document.getElementById('ai-presentation');presentation.value='classic';presentation.dispatchEvent(new Event('change'));
            const game=document.getElementById('ai-game');game.value='riichi';game.dispatchEvent(new Event('change'));
            document.querySelector('#form-ai .lobby-more summary').click();document.querySelector('#ai-riichi-presentation button').click();
            document.querySelector('#ai-mj-rules .mj-rule-length button:last-child').click();
            document.querySelector('#ai-mj-rules details').open=true;
            document.querySelector('#ai-mj-rules .mj-rule-toggles input').click();
            document.querySelector('#ai-mj-rules footer button:last-child').click();
            document.getElementById('btn-ai-start').click();true`);
          await until(()=>room?.social?.floors.get(1)?.table?.config?.length==='south','practice rules did not reach server');
          if(room.social.floors.get(1).table.config.bust)throw new Error('practice bust preference lost');
          await until(()=>js(`document.getElementById('mahjong-floor').matches('.direct-table:not([hidden])')&&document.querySelector('#mj-stage[data-renderer=direct] canvas')?.checkVisibility() && !!document.getElementById('mj-stage').dataset.renderedRevision && [...document.querySelectorAll('#mj-choices button')].some(b=>b.textContent==='开始牌局')`),'practice lobby did not reach Mahjong table');
          const click=label=>js(`[...document.querySelectorAll('#mj-toolbar button, #mj-choices button, #world-panel-body button')].find(b=>b.textContent===${JSON.stringify(label)}&&b.checkVisibility())?.click();true`);
          await verifyControls('#mj-toolbar');await verifyControls('.mj-actions');
          await js("document.getElementById('mj-yaku').click();true");
          await until(()=>js("document.querySelectorAll('.yaku-guide[open] .yaku-card').length>=40"),'yaku guide incomplete');
          await new Promise(r=>setTimeout(r,420));await verifyControls('.yaku-guide',true);await shot('mahjong-yaku');
          await js("(()=>{const q=document.querySelector('.yaku-guide input');q.value='三色';q.dispatchEvent(new Event('input'));return true;})()");
          if(!await js("document.querySelectorAll('.yaku-guide .yaku-card').length===2"))throw Error('yaku search incorrect');
          await js("document.querySelector('.yaku-close').click();true");
          await js(`document.querySelector('#mj-toolbar [data-open-sound]').click();true`);
          await verifyControls('#game-settings-modal',true);
          await js(`document.getElementById('game-settings-modal').close();true`);
          await click('牌局面板');
          if(!await js(`!document.getElementById('mj-match-panel').hidden&&document.querySelectorAll('#mj-match-panel li').length===4`))throw new Error('Mahjong table panel is missing scores');
          await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true`);
          await click('牌桌设置');
          await until(()=>js(`!!document.getElementById('mj-clock-setting') && document.getElementById('world-panel').open`),'seated table settings unavailable');
          await verifyControls('#world-panel',true);
          await js("document.querySelector('#world-panel .mj-rule-form details').open=true;true");await shot('mahjong-rules');
          await js(`document.getElementById('mj-clock-setting').value='relaxed';true`);
          await click('保存牌桌设置');
          await until(()=>room?.social.floors.get(1).table.config.clock==='relaxed','clock preset did not reach the table');
          const actionSize=await js(`(()=>{const e=document.querySelector('.mj-actions .btn');return e&&[e.getBoundingClientRect().height,parseFloat(getComputedStyle(e).fontSize)];})()`);
          if(!actionSize||actionSize[0]<58||actionSize[1]<22)throw new Error(`Mahjong action too small: ${actionSize}`);
          await click('开始牌局');
          await until(()=>js(`document.getElementById('mj-hand').children.length===14 && !document.querySelector('.mj-clock').hidden && !document.getElementById('mj-pause').hidden`),'no opening hand, clock or pause');
          if(!await js(`document.getElementById('mahjong-floor').matches('.direct-table')&&!document.querySelector('#mj-coach-toggle,#mj-coach-panel,#mj-hand .recommended')`))throw new Error('2D Mahjong still exposes strategy');
          await click('牌桌设置');
          if(!await js(`document.getElementById('world-panel').open&&!document.getElementById('world-panel').textContent.includes('策略')`))throw new Error('Mahjong desk still exposes strategy');
          await js(`document.getElementById('world-panel').close();true`);
          await verifyControls('#mj-toolbar');
          if(!await js(`(()=>{const timer=document.querySelector('.mj-clock strong'),r=timer.getBoundingClientRect();return Number.parseFloat(getComputedStyle(timer).fontSize)>=44&&/^\\d+$/.test(timer.textContent)&&r.right<=innerWidth&&r.top>=0;})()`))throw new Error('large timer clipped or missing');
          if(!await js(`document.getElementById('table-screen').inert && document.getElementById('table-screen').classList.contains('hidden')`))throw new Error('poker not isolated');
          await until(()=>js(`Number(document.getElementById('mj-stage').dataset.renderedRevision)>0`),'Mahjong renderer produced no frame');
          const geometry=await js(`(()=>{
            const tiles=[...document.querySelectorAll('#mj-hand button')], r=tiles.map(e=>e.getBoundingClientRect());
            const [first,second]=r, drawn=r[13];
            return {width:first.width,height:first.height,span:(drawn.right-first.left)/innerWidth,
              gap:drawn.left-r[12].right-(second.left-first.right),drawn:tiles[13].classList.contains('drawn'),
              fits:first.left>=0&&drawn.right<=innerWidth&&drawn.bottom<=innerHeight};
          })()`);
          if(!geometry.fits||!geometry.drawn||geometry.gap<7||geometry.width<59||geometry.height<80||geometry.span<.85||geometry.span>.95)throw new Error(`Mahjong tiles: ${JSON.stringify(geometry)}`);
          process.stdout.write(`MAHJONG_LAYOUT ${JSON.stringify({geometry,actionSize})}\n`);
          await shot('mahjong-seated');
          await click('暂停本局');
          await until(()=>js(`document.getElementById('mj-status').textContent.includes('暂停') && [...document.querySelectorAll('#mj-hand button')].every(b=>b.disabled)`),'pause failed');
          await click('继续本局');
          await until(()=>js(`!!document.querySelector('#mj-hand button:not(:disabled)')`),'resume failed');
          const desk=room.social.floors.get(1).table;
          const turn=desk.view(desk.seats[0],false), tile=idx=>js(`document.querySelectorAll('#mj-hand button')[${idx}].click();true`);
          const indices=turn.choices.filter(c=>c.action==='discard').map(c=>c.index);
          const selected=idx=>js(`document.querySelectorAll('#mj-hand button')[${idx}].getAttribute('aria-pressed')==='true'||document.querySelectorAll('#mj-hand button')[${idx}].classList.contains('selected')`);
          const first=indices.at(-1), next=indices[0];
          const tileBox=idx=>js(`(()=>{const b=document.querySelectorAll('#mj-hand button')[${idx}];const r=b.getBoundingClientRect();return {top:r.top,x:r.x+r.width/2,y:r.y+r.height/2,bottom:r.bottom,hover:b.matches(':hover')};})()`);
          const motionDone=idx=>js(`document.querySelectorAll('#mj-hand button')[${idx}].getAnimations().every(a=>a.playState==='finished')`);
          const base=await tileBox(first), nextBox=await tileBox(next);
          wc.sendInputEvent({type:'mouseMove',x:Math.round(base.x),y:Math.round(base.y)});
          await until(async()=>(await tileBox(first)).hover,'mouse did not hover the first tile');
          await tile(first);
          if(!await selected(first)||desk.revision!==turn.revision)throw new Error('first click did not just select');
          await until(()=>motionDone(first),'selection hop did not finish');
          const raised=await tileBox(first);
          if(!raised.hover||base.top-raised.top<13)throw new Error('hover hid the selected tile rise: '+JSON.stringify({base,raised}));
          const edgeHit=idx=>js(`(()=>{const b=document.querySelectorAll('#mj-hand button')[${idx}];const p=document.elementFromPoint(${idx===first?base.x:nextBox.x},${(idx===first?base.bottom:nextBox.bottom)-2});return p===b||b.contains(p);})()`);
          if(!await edgeHit(first))throw new Error('raised tile lost its original bottom hit area');
          await shot('mahjong-tile-selected');
          if(first!==next){
            wc.sendInputEvent({type:'mouseMove',x:Math.round(nextBox.x),y:Math.round(nextBox.y)});
            await until(async()=>(await tileBox(next)).hover,'mouse did not hover the next tile');
            await tile(next);
            if(!await selected(next)||await selected(first)||desk.revision!==turn.revision)throw new Error('changing selection discarded a tile');
            await until(async()=>await motionDone(first)&&await motionDone(next),'changing tile did not finish moving');
            if(Math.abs((await tileBox(first)).top-base.top)>1||nextBox.top-(await tileBox(next)).top<13)throw new Error('changing selection did not lower old tile and raise new tile');
          }
          if(!await edgeHit(next))throw new Error('second click could not hit the original tile edge');
          const clickPoint={x:Math.round(nextBox.x),y:Math.round(nextBox.bottom-2),button:'left',clickCount:1};
          wc.sendInputEvent({type:'mouseDown',...clickPoint});
          wc.sendInputEvent({type:'mouseUp',...clickPoint});
          await until(()=>js(`document.getElementById('mj-hand').children.length===13`),'confirmed discard did not reach room');
          const fixture=desk.view(desk.seats[0],false);
          const M=require('@kobalab/majiang-core');
          const winner=desk.seats[0];
          const forceDraw=hand=>{
            clearTimeout(desk.timer);desk.timer=null;
            const g=desk.game, wind=desk.windFor(0);
            g.model.lunban=wind;g.model.shoupai[wind]=M.Shoupai.fromString(hand);g._status='zimo';g._reply=[{},{},{},{}];
            desk.event('zimo');
          };
          forceDraw('m123456p123s123z12');
          const action=name=>js(`(()=>{const b=document.querySelector('.mj-actions [data-action='+${JSON.stringify(name)}+']');if(!b||b.disabled)return false;b.click();return true;})()`);
          await until(()=>js(`document.querySelector('#mj-hand button.drawn:not(:disabled)')?.title.includes('南')`),'fixed draw did not reach UI');
          await js(`[...document.querySelectorAll('.mj-actions button')].find(b=>b.textContent.startsWith('立直'))?.click();true`);
          await tile(13);
          if(!await selected(13)||!desk.view(winner).choices.some(c=>c.action==='riichi'&&c.index===13))throw new Error('riichi selection submitted on first click');
          if(!await js("!!document.querySelector('.mj-wait-preview .mj-mini')"))throw new Error('no private riichi preview');
          await shot('mahjong-riichi-preview');
          await tile(13);
          await until(()=>desk.game.model.lizhibang===1,'riichi payment not applied');
          await until(()=>js(`document.getElementById('mahjong-floor').textContent.includes('听牌')`),'private tenpai was not shown after riichi');
          await until(()=>js(`Number(document.getElementById('mj-stage').dataset.stickCount)===1`),'no physical riichi stick');
          await shot('mahjong-tenpai');
          await click('结束游戏');await verifyControls('#mj-end-confirm');
          await js(`document.querySelector('#mj-end-confirm [value="cancel"]').click();true`);
          if(desk.phase!=='playing')throw new Error('cancel ended Mahjong match');
          await click('结束游戏');await js(`document.getElementById('mj-confirm-apply').click();true`);
          await until(()=>desk.phase==='waiting'&&desk.game===null,'confirmed end did not clear the match');
          await until(()=>js(`!![...document.querySelectorAll('#mj-choices button')].find(b=>b.textContent==='开始牌局')`),'begin button missing after end');
          await click('开始牌局');await until(()=>desk.roundId>turn.roundId&&desk.phase==='playing','ended match cannot restart');
          forceDraw('m123456p123s123z11');
          await until(()=>js(`!!document.querySelector('.mj-actions [data-action=tsumo]:not(:disabled)')`),'no native tsumo action');
          if(!await action('tsumo'))throw new Error('tsumo click did not hit');
          const settlement=()=>js(`document.getElementById('mj-settlement')?.open`);
          await until(()=>js(`(()=>{const d=document.getElementById('mj-stage').dataset;return d.winningSeats==='0'&&Number(d.winningProgress)>0&&d.winningRaised==='0'&&!document.getElementById('mj-settlement')?.open;})()`),'winning tile not raised before settlement');
          await shot('mahjong-reveal');
          await until(settlement,'winning hand did not display settlement');
          process.stdout.write('MAHJONG_REVEAL_OK\n');
          if(!desk.game.results.some(r=>r.winner===0&&r.from==null&&r.defen>0))throw new Error('tsumo did not settle');
          await verifyControls('#mj-settlement',true);await until(()=>js("document.querySelectorAll('.mj-win-hand .mj-mini').length===14 && !!document.querySelector('.mj-yaku b')"),'winner tiles or yaku missing');
          await new Promise(r=>setTimeout(r,550));
          await shot('mahjong-settlement');
          await js("[...document.querySelectorAll('#mj-settlement button')].find(b=>b.textContent==='点数结算').click();true");
          await until(()=>js("document.querySelectorAll('.mj-transfers .mj-account').length===4"),'score board missing');
          await new Promise(r=>setTimeout(r,930));await shot('mahjong-scores');
          const closed=await js(`(()=>{const d=document.getElementById('mj-settlement');[...d.querySelectorAll('button')].find(b=>b.textContent.includes('知道了'))?.click();return !d.open;})()`);
          if(!closed)throw new Error('settlement cannot be dismissed');
          const advance=()=>{clearTimeout(desk.timer);desk.timer=null;desk.game.next();};
          advance();
          await until(()=>js(`!document.getElementById('mj-stage').dataset.winningSeats`),'stale winner next hand');
          const g=desk.game, w=desk.windFor(0), other=(w+3)%4;
          clearTimeout(desk.timer);desk.timer=null;
          g.model.shoupai[w]=M.Shoupai.fromString('m123456p123s123z1');
          g.model.shoupai[other]=M.Shoupai.fromString('m234567p456s456z12');
          g.model.lunban=other;g._status='zimo';g.dapai('z1');
          await until(()=>js(`!!document.querySelector('.mj-actions [data-action=ron]:not(:disabled)')`),'no native ron action');
          if(!await action('ron'))throw new Error('ron click did not hit');
          await until(settlement,'ron did not display settlement');
          await new Promise(r=>setTimeout(r,560));await shot('mahjong-ron');
          if(!g.results.some(r=>r.winner===0&&r.from===g.model.player_id[other]&&r.defen>0))throw new Error('ron score or discard seat incorrect');
          advance();
          clearTimeout(desk.timer);desk.timer=null;desk.game.pingju('九種九牌');
          await until(()=>js(`document.getElementById('mj-settlement')?.open&&document.getElementById('mj-settlement').textContent.includes('九')`),'draw did not display settlement');
          advance();await until(async()=>!await settlement(),'old settlement blocks new hand');
          await js(`document.getElementById('mj-leave').click();true`);
          await verifyControls('#leave-confirm-modal');
          if(!await js(`document.activeElement.id==='btn-leave-cancel'`))throw new Error('leave dialog lacks focus');
          await js(`document.getElementById('btn-leave-confirm').click();true`);
          await until(()=>js(`document.getElementById('mahjong-floor').hidden&&!document.getElementById('lobby').classList.contains('hidden')`),'practice could not exit');
          const chi=await js(`(async()=>{
            const {mount}=await import('../games/mahjong/client/index.js');
            const sent=[];
            const ui=mount(m=>sent.push(m),()=>{},{direct:true,game:'riichi'});
            const buttons=()=>[...document.querySelectorAll('.mj-actions [data-action="chi"]')];
            const options=[{action:'chi',meld:'m123-'},{action:'chi',meld:'m34-5'},{action:'skip'}];
            const view={...${JSON.stringify(fixture)},choices:options,drawn:false,revision:801,roundId:5};
            try{
              ui.update(view);
              if(buttons().length!==1||buttons()[0].textContent!=='吃')return 'choices were visible before click';
              buttons()[0].click();
              if(sent.length||buttons().length!==2)return 'first click submitted or did not reveal both combinations';
              const selection=buttons()[1];selection.click();selection.click();
              if(sent.length!==1||sent[0].meld!==options[1].meld||sent[0].action!=='chi'||sent[0].revision!==801||sent[0].roundId!==5)return JSON.stringify(sent);
              ui.update({...view,revision:802});
              if(buttons().length!==1||buttons()[0].textContent!=='吃')return 'new revision kept previous combinations open';
              selection.click();if(sent.length!==1)return 'stale choice submitted';
              const sounds=[],audio=window.HoldLabAudio,play=audio.playMahjong;
              try{
                audio.playMahjong=a=>sounds.push(a);
                for(const action of ['chi','pon','kan','riichi','ron','tsumo','draw']){
                  const revision=803+sounds.length;
                  const next={...view,revision,cue:{action,id:revision,seat:1}};
                  ui.update(next);ui.update(next);
                }
                if(sounds.join()!=='chi,pon,kan,riichi,ron,tsumo,draw')return 'unexpected sounds '+sounds;
              }finally{audio.playMahjong=play;}
              return 'ok';
            }finally{ui.close();}
          })()`);
          if(chi!=='ok')throw new Error('Chi interaction: '+chi);
          if(shotPath){
            await js(`(async()=>{
              const {mount}=await import('../games/mahjong/client/index.js');
              const floor=document.getElementById('mahjong-floor');floor.hidden=false;
              floor.classList.add('direct-table');
              const ui=mount(()=>{},()=>{},{direct:true,game:'riichi'});window.__closeMJPreview=()=>{ui.close();floor.hidden=true;floor.classList.remove('direct-table');};
              const state={...${JSON.stringify(fixture)},remaining:24,turn:3,lastDiscard:{seat:3,slot:11},revision:900,roundId:9,
                hand:['m1','m2','m4','m5','m6','p2','p3','p4','s6','s7'],drawn:false,advice:[],choices:[{action:'chi',meld:'m123-'},{action:'chi',meld:'m3-45'},{action:'skip'}]};
              const tiles='z1 m8 p4 z2 s8 s9 m4 p1 z7 s1 p2 z4 m1 z6 s7 m6 z3 p5 s2 m9 p1 p2 s5 p7 z6 m0 s4 z4 p3 p8 s1 z3 m8 s2 p5 z1 m1 z2 z6 p7 s4 p5 s8 p1 m9 z4 z5 m3'.split(' ');
              state.seats.forEach((seat,i)=>{
                seat.river=seat.riverSlots=tiles.slice(12*i,12*i+12);
                seat.melds=i===0?['z777-']:i===2?['s345-']:[];
                seat.count=13-3*seat.melds.length;
              });
              ui.update(state);document.querySelector('.mj-actions [data-action=chi]').click();
              window.__endMJPreview=()=>ui.update({...state,phase:'finished',revision:901,ranking:[1,4,2,3],choices:[],hand:[],clock:null,
                seats:state.seats.map((p,i)=>({...p,points:[37600,12700,26900,22800][i]}))});
              return true;
            })()`);
            await until(()=>js("document.getElementById('mj-stage').dataset.renderedRevision==='900'"),'midgame render');
            await verifyControls('.mj-actions');await shot('mahjong-midgame');
            await js('window.__endMJPreview();delete window.__endMJPreview;true');
            await until(()=>js("document.querySelectorAll('.mj-ranking .mj-account').length===4"),'final ranking missing');
            await new Promise(r=>setTimeout(r,570));await shot('mahjong-ranking');
            await js('window.__closeMJPreview();delete window.__closeMJPreview;true');
          }

          return complete();
        }
        const res = await wc.executeJavaScript(`(async () => {
          const btn = document.getElementById('btn-ai-start');
          if (!btn) return { ok: false, detail: 'no #btn-ai-start button' };
          const midJoin = ${argv.includes('--smoke-midjoin')};
          const sngLate = ${argv.includes('--smoke-sng-late')};
          const denyLate = ${argv.includes('--deny-late')};
          const classic = !midJoin && !${argv.includes('--smoke-walk')};
          const tournament = ${argv.includes('--smoke-sng')};
          const friend = !classic || ${argv.includes('--smoke-friend')};
          const byId = id => document.getElementById(id);
          if (!friend) {
            byId('ai-presentation').value='classic';
            byId('ai-presentation').dispatchEvent(new Event('change'));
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
            byId('create-presentation').dispatchEvent(new Event('change'));
            byId('create-enable-p2p').checked = false;
            if(byId('create-max-seats'))return {ok:false,detail:'seat picker still in lobby'};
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
            if (!await waitFor(walking)) return { ok: false, detail: ['missing walk HUD',byId('lobby-error').textContent,window.__holdlabErrors,document.body.innerText.slice(0,160)] };
            if(!await waitFor(()=>window.HoldLab3D?.getClubPresentation()?.game==='empty'&&window.HoldLab3D.getClubPresentation().pokerVisible===false))return {ok:false,detail:'poker visible in empty club'};
            if (!seatActionsHidden()) return { ok: false, detail: 'seat controls visible while walking' };
            byId('btn-table-options').click();
            const game=[...document.querySelectorAll('#world-panel-body button')].find(b=>b.textContent==='德州扑克');
            if(!game)return {ok:false,detail:'empty club did not offer poker'};
            game.click();
            if(!await waitFor(()=>!byId('table-screen').classList.contains('club-upstairs')&&!byId('world-panel').open&&walking()&&window.HoldLab3D?.getClubPresentation()?.selfActorUuid))return {ok:false,detail:'poker assignment or walker not ready'};
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code }));
            key('keydown', 'KeyW');
            const near = await waitFor(() => !document.querySelector('#btn-walk-sit').disabled);
            key('keyup', 'KeyW');
            if (!near) return { ok: false, detail: 'could not approach seat' };
            key('keydown', 'KeyE');
            key('keyup', 'KeyE');
          }
          if (friend) {
            if(!await waitFor(()=>!byId('btn-table-options').hidden))return {ok:false,detail:'no desk settings'};
            byId('btn-table-options').click();
            const options=byId('table-options');
            if(!options.open||!byId('create-mode').checkVisibility()||!byId('create-mode').querySelector('option[value=sng]')||options.textContent.includes('发下一手'))return {ok:false,detail:'missing full poker settings'};
            const steps=[...options.querySelectorAll('.settlement-step')].map(b=>b.getBoundingClientRect());
            if(steps.length!==4||steps.some(r=>Math.abs(r.width-32)>1||Math.abs(r.height-32)>1))return {ok:false,detail:'settlement control geometry '+JSON.stringify(steps)};
            if(!byId('btn-pause-toggle').hidden)return {ok:false,detail:'pause visible before opening hand'};
            const capacity=midJoin?3:2;
            byId('desk-capacity').value=String(capacity);byId('apply-desk').click();
            if(!await waitFor(()=>byId('opponents').children.length===capacity-1))return {ok:false,detail:'desk capacity not applied'};
            if(!classic){
              byId('btn-table-options').click();
              const add=[...document.querySelectorAll('#poker-terminal-seats button')].find(b=>b.textContent==='添加 AI');
              if(!add||add.disabled)return {ok:false,detail:'no club desk AI control'};
              const initialStack=byId('create-stack').value;
              byId('create-stack').value=String(Number(initialStack)+100);
              add.click();
              if(byId('add-ai-modal').hidden)return {ok:false,detail:'missing AI modal'};
              byId('add-ai-confirm').click();
              if(!await waitFor(()=>!walking()&&!byId('btn-start').disabled&&window.HoldLab3D.getClubPresentation().selfNameRect===null))return {ok:false,detail:'seated name or setup incorrect'};
              if(!await waitFor(()=>options.open&&[...document.querySelectorAll('#poker-terminal-seats button')].some(b=>b.textContent==='移除 AI')))return {ok:false,detail:'AI did not return to table settings'};
              if(byId('create-stack').value!==String(Number(initialStack)+100))return {ok:false,detail:'adding AI reset table settings'};
              byId('create-stack').value=initialStack;
              if(sngLate){
                byId('create-mode').value='sng';byId('create-mode').dispatchEvent(new Event('change'));
                const control=byId('create-sng-late-join');
                if(!control.checkVisibility()||control.value!=='allow')return {ok:false,detail:'late entry not available by default'};
                if(denyLate)control.value='deny';
              }
              if(!options.open||byId('save-start').disabled)return {ok:false,detail:'no club start control'};
              byId('save-start').click();
            }else {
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
          }
          const hasCards = () => !walking() &&
            document.querySelectorAll('#my-seat .playing-card:not(.back)').length === 2;
          if (!await waitFor(hasCards)) return { ok: false, detail: 'missing private cards after seating ' + document.body.innerText.slice(0, 320) };
          if (midJoin) {
            const hand = byId('hud-hand-badge').textContent;
            byId('btn-table-options').click();
            const seatButton = text => [...document.querySelectorAll('#poker-terminal-seats button')].find(b=>b.textContent===text);
            const add = seatButton('添加 AI');
            if(sngLate){
              const summary=byId('active-game-summary').textContent;
              if(!summary.includes(denyLate?'禁止中途入座':'允许中途入座'))return {ok:false,detail:'wrong SNG option: '+summary};
              const remove = seatButton('移除 AI');
              if(!remove?.checkVisibility() || remove.disabled || !add || add.disabled!==denyLate) return {ok:false,detail:'SNG removal must be independent of late registration'};
              const dialog = byId('remove-ai-confirm');
              remove.click();
              if(!dialog.open || document.activeElement?.value!=='cancel')return {ok:false,detail:'missing removal confirmation'};
              dialog.querySelector('[value=cancel]').click();
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
              if(!seatButton('移除 AI') || dialog.open || seatButton('本手后移除'))return {ok:false,detail:'cancel removed AI'};
              if(denyLate){
                seatButton('移除 AI').click();
                dialog.querySelector('[value=remove]').click();
                if(!await waitFor(()=>seatButton('本手后移除')?.disabled))return {ok:false,detail:'AI removal did not queue: '+byId('poker-terminal-seats').innerText};
                byId('table-options-close').click();
                if(!hasCards()||hand!==byId('hud-hand-badge').textContent)return {ok:false,detail:'removal changed the current hand'};
                const fold=byId('btn-fold');
                if(!await waitFor(()=>fold.checkVisibility()&&!fold.disabled))return {ok:false,detail:'no fold after removal'};
                fold.click();
                if(!await waitFor(()=>byId('hud-sng-badge').textContent.startsWith('冠军 · ')))return {ok:false,detail:'no champion after last AI left'};
                byId('btn-table-options').click();
                const freed=await waitFor(()=>byId('table-options').open && !seatButton('移除 AI') && !seatButton('本手后移除'));
                byId('table-options-close').click();
                return {ok:freed,hasBridge:!!window.holdlab,detail:'removed AI still occupies a seat'};
              }
            }
            if (!add?.checkVisibility() || add.disabled || seatButton('移除 AI')?.disabled !== !sngLate) return {ok:false,detail:'wrong mid-hand permissions'};
            add.click();
            byId('add-ai-confirm').click();
            if (!await waitFor(()=>byId('poker-terminal-seats').textContent.includes('下手参赛'))) return {ok:false,detail:'new AI did not queue'};
            byId('table-options-close').click();
            return {ok:hasCards() && hand===byId('hud-hand-badge').textContent,hasBridge:!!window.holdlab,detail:'mid-hand AI changed the hand'};
          }
          if (tournament && !friend && ${argv.includes('--smoke-remove-ai')}) {
            const remove = document.querySelector('#opponents .seat-remove-ai');
            if (!remove?.checkVisibility() || remove.disabled) return {ok:false,detail:'no 2D remove control'};
            remove.click();
            const dialog = byId('remove-ai-confirm');
            if (!dialog.open) return {ok:false,detail:'missing 2D confirm'};
            dialog.querySelector('[value=remove]').click();
            byId('btn-table-options').click();
            const pending = await waitFor(()=>byId('table-options').open && byId('poker-terminal-seats').textContent.includes('本手后移除'));
            byId('table-options-close').click();
            return {ok:pending && hasCards(),hasBridge:!!window.holdlab,detail:'2D SNG did not keep hand during removal'};
          }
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
              const maxStamina = byId('rule-maxStamina'), sprint = byId('rule-sprintCostPerSec');
              for(const [input,value] of [[maxStamina,'150'],[sprint,'32']]){
                input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
              }
              document.querySelector('[data-for="rule-punchCost"][data-rule-step="1"]').click();
              if (cost.value !== '9') return { ok: false, detail: 'walk rule increment' };
              byId('walk-rules-save').click();
              if (!await waitFor(() => byId('walk-rules-save').textContent === '已应用' && cost.value === '9' && maxStamina.value==='150' && sprint.value==='32')) {
                return { ok: false, detail: 'walk rules not confirmed' };
              }
              byId('walk-rules-reset').click();
              byId('walk-rules-save').click();
              if (!await waitFor(() => byId('walk-rules-save').textContent === '已应用' && cost.value === '8' && maxStamina.value==='100' && sprint.value==='20')) {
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
          const checkCharacters = ${argv.includes('--smoke-characters')};
          const pose = () => window.HoldLab3D?.getCharacterPose();
          if (checkCharacters && !await waitFor(() => {
            const sample = pose();
            return sample?.dealer === 'dealer-sakura.glb' && sample.textured && sample.animals >= expected;
          })) {
            return { ok: false, detail: ['character GLBs not ready', pose()] };
          }
          const coachBtn = document.getElementById('btn-coach-toggle');
          if (coachBtn) coachBtn.click();
          await new Promise((r) => setTimeout(r, 250));
          const coachPanel = document.getElementById('coach-panel');
          const coachOpenOk = !coachPanel || !coachPanel.hidden;
          const oppCount = (document.getElementById('opponents') || {}).children?.length || 0;
          if (friend) {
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
            // Pause auto-deal first: the public celebration continues while the hand timer is frozen.
            if (checkCharacters) {
              let opened = false, touched = false, reopened = false;
              // Software rendering may need many seconds for the chip sweep and 16+ animation frames.
              const deadline = performance.now() + 85000;
              let minDistance = Infinity;
              while (performance.now() < deadline && !reopened) {
                await new Promise(resolve => requestAnimationFrame(resolve));
                const sample = pose();
                if (!sample?.cheering) continue;
                minDistance = Math.min(minDistance, sample.palmDistance);
                if (sample.palmDistance > .35) {
                  opened = true;
                  reopened = touched;
                } else if (opened && sample.palmDistance < .175) touched = true;
              }
              if (!reopened) return { ok: false, detail: ['applause', opened, touched, minDistance, pose(), window.__holdlabErrors?.slice(-3)] };
            }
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
          if (friend) {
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
            byId('rank-toggle').click();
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
            if (!byId('floating-ranks').checkVisibility() || !byId('rank-list').children.length ||
                byId('rank-list').querySelector('.ledger-cards,.playing-card') || /[♠♥♦♣]/.test(byId('rank-list').textContent)) {
              return { ok: false, detail: 'SNG rail must show the seated leaderboard without cards' };
            }
            byId('btn-return-seat').click();
            stoodUp = await waitFor(() => !byId('btn-stand-up').hidden && byId('btn-return-seat').hidden && !document.querySelector('#rank-list .ledger-cards'));
          } else if (!classic) {
            document.querySelector('#btn-stand-up').click();
            document.querySelector('#stand-up-modal button[value="stand"]').click();
            stoodUp = await waitFor(walking);
            if (!byId('floating-ranks').checkVisibility() || !byId('rank-list').checkVisibility() ||
                byId('rank-list').querySelector('.ledger-cards,.playing-card') || !byId('rank-list').textContent.includes('1 / 2')) {
              return { ok: false, detail: 'walking SNG rankings hidden or showing cards' };
            }
            if (!seatActionsHidden()) return { ok: false, detail: 'seat controls visible after standing' };
            byId('btn-table-options').click();
            if(!byId('table-options').open||byId('end-game').hidden)return {ok:false,detail:'club poker end control missing'};
            byId('end-game').click();
            if(byId('end-game-confirm').hidden)return {ok:false,detail:'club poker end confirmation missing'};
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
        if(argv.includes('--smoke-characters') && (argv.includes('--smoke-friend') || argv.includes('--smoke-walk'))) process.stdout.write('DEALER_APPLAUSE_OK\n');
        if(argv.includes('--smoke-sng-late'))process.stdout.write(argv.includes('--deny-late')?'SNG_CLOSED_OK SNG_AI_REMOVAL_OK\n':'SNG_LATE_JOIN_OK\n');
        else if(argv.includes('--smoke-midjoin'))process.stdout.write('POKER_MIDJOIN_OK\n');
        else if(argv.includes('--smoke-walk'))process.stdout.write('CLUB_POKER_SETTINGS_AUTO_SNG_OK\n');
        await verifyControls('#conn-bar');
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
    width: SMOKE&&argv.includes('--smoke-large') ? 1920 : SMOKE&&argv.includes('--smoke-small') ? 1024 : 1280,
    height: SMOKE&&argv.includes('--smoke-large') ? 1080 : SMOKE&&argv.includes('--smoke-small') ? 700 : 820,
    useContentSize: SMOKE&&argv.includes('--smoke-large'),
    minWidth: 1024,
    minHeight: 700,
    title: `HoldLab · v${app.getVersion()}`,
    icon: resolveWindowIcon(),
    backgroundColor: '#0f1a14',
    autoHideMenuBar: true,
    show: !SMOKE || argv.some(a=>['--smoke-lift','--smoke-mahjong','--smoke-pool','--smoke-saves','--smoke-club-mahjong'].includes(a)),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [`--holdlab-cloud-url=${cloudGatewayAddress()}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const clientFile = path.join(__dirname, '..', 'client', 'index.html');
  const clientURL = pathToFileURL(clientFile).href;
  const wc = mainWindow.webContents;
  const liftSmoke=SMOKE&&argv.includes('--smoke-lift');
  const isClient = contents => contents === wc && wc.getURL() === (liftSmoke?`${clientURL}?smoke-lift=1`:clientURL);
  wc.session.setPermissionCheckHandler((contents, permission, _origin, details) => isClient(contents) &&
    (permission === 'pointerLock' || permission === 'clipboard-sanitized-write' || (permission === 'media' && details.mediaType === 'audio')));
  wc.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(isClient(contents) && details.isMainFrame &&
    (permission === 'pointerLock' || permission === 'clipboard-sanitized-write' ||
      (permission === 'media' && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))));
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
  mainWindow.loadFile(clientFile, liftSmoke ? {query:{'smoke-lift':'1'}} : undefined);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

Menu.setApplicationMenu(null);
registerIpc();

app.whenReady().then(async () => {
  if (SMOKE && userDataArg && argv.includes('--smoke-cloud')) {
    const service = await require('../server/cloud').startCloud({ port: 0, roomCodeOnly: true, saveKey: require('node:crypto').randomBytes(32) });
    smokeCloud = { service, url: `ws://127.0.0.1:${service.port}` };
  }
  createWindow();
});

app.on('window-all-closed', () => {
  quitting = true;
  stopRoom().finally(() => app.quit());
});

app.on('before-quit', () => {
  quitting = true;
  eos.stop();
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
