'use strict';
window.createRoomSaves = (credentials, restored) => {
  const $ = id => document.getElementById(id);
  const dialog = $('room-settings'), panel = $('room-saves'), slots = $('save-slots');
  const confirm = $('save-confirm'), status = $('save-status'), hint = $('save-hint');
  const target = $('save-target'), targetField = $('save-target-field');
  const names = {poker:'德州扑克',riichi:'日本麻将',shanghai:'上海麻将',pool:'桌球',fogbell:'血染钟楼',empty:'会所'};
  const gameName = game => Object.hasOwn(names,game) ? names[game] : '未知玩法';
  const safeErrors = new Set([
    '此存档仅限原房主身份读取、覆盖或删除。', '此档位已有存档，请确认覆盖后重试。',
    '此存档已损坏、不受支持，或无法在本机解密。', '系统加密服务不可用，未读取或保存任何明文存档。',
    '这个档位还没有存档。', '存档文件已变化，请刷新后重新确认。', '房间存档过大，未写入磁盘。',
    '无法访问本机存档，请检查存储空间和权限后重试。',
    '当前房间已关闭', '只有本机当前房主可以管理存档', '房间正在切换，请稍后重试',
    '请等电梯到站后再恢复', '请先让其他玩家离开当前房间，再恢复存档',
    '请等所有电梯到站后再保存。', '房间正在迁移或关闭，暂时无法保存',
    '请返回大厅后恢复存档', '无法验证本机的云房身份，请重新进入房间后重试',
    '此存档只能恢复到云端房间', '此存档仅限原房主身份恢复。',
    '云端存档服务返回了无效数据。', '云端存档网关无效。',
    '房间存档过大，未发送到云端。', '连接云端存档服务超时，请稍后重试。',
    '无法连接云端存档服务，请稍后重试。', '云端存档无法验证，请使用原服务器和密钥',
    '存档内容无效或不支持云端恢复', '请等电梯到站、桌球停稳后再保存',
    '仅当前在线房主可保存云端房间', '服务器尚未配置存档密钥', '服务器房间已满'
  ]);
  let generation = 0, pending = null, busy = false, lobby = false, active = null, loading = false;
  let items = [];
  function lock(value) {
    busy = value;
    if (!busy) loading = false;
    $('close-room').disabled = value;
    if (target) target.disabled = value;
    panel.querySelectorAll('button').forEach(b => b.disabled = value || b.dataset.unavailable === 'true');
  }
  function cancel() { pending = null; confirm.hidden = true; }
  function close() {
    generation++; cancel(); lock(false); active = null; panel.hidden = true;
    items = []; slots.replaceChildren(); status.textContent = '';
    if (targetField) targetField.hidden = true;
    dialog.classList.remove('load-only'); $('room-title').textContent = '房间设置';
  }
  const cloudTarget = () => lobby && (target ? target.value === 'cloud' : active?.targetCloud === true);
  function loadBlocked(item) {
    return item.empty || item.broken || !item.summary || (!lobby && active.cloud === true) || (item.cloud === true && !cloudTarget());
  }
  function draw(list) {
    items = list.filter(item => [1,2,3].includes(item?.slot));
    slots.replaceChildren(...items.map(item => {
      const {slot,empty,broken,cloud,summary:s} = item;
      const row = document.createElement('div'), label = document.createElement('div');
      label.textContent = `存档 ${slot}`;
      const meta = document.createElement('small');
      if (broken || empty || !s) meta.textContent = broken || !empty ? '无法读取' : '空存档';
      else {
        const type = cloud === true ? '云房存档 · 仅可恢复到云端' : '本机房存档';
        const overview = [];
        if (typeof s.roomCode === 'string' && /^[A-Z0-9]{6}$/i.test(s.roomCode)) overview.push(`房间 ${s.roomCode}`);
        if (Number.isInteger(s.floorCount)) overview.push(`共 ${s.floorCount} 层`);
        if (Number.isInteger(s.playerCount)) overview.push(`${s.playerCount} 人`);
        const floors = Array.isArray(s.floors) ? s.floors.filter(f => Number.isInteger(f?.number))
          .map(f => `${f.number}F ${gameName(f.game)}`).join(' / ') : '';
        const floor = floors || (Number.isInteger(s.floorNumber) ? `保存时位于 ${s.floorNumber}F · ${gameName(s.game)}` : '');
        const date = new Date(Number.isSafeInteger(item.savedAt) ? item.savedAt : NaN);
        meta.textContent = [type, overview.join(' · '), floor, Number.isFinite(date.getTime())
          ? date.toLocaleString('zh-CN',{hour12:false}) : ''].filter(Boolean).join('\n');
      }
      label.append(meta); row.append(label);
      function add(action, text, unavailable) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn small ghost'; button.textContent = text;
        if (action === 'delete') button.ariaLabel = `删除存档 ${slot}`;
        if (action === 'load' && !empty && !broken && s && unavailable) button.title = !lobby
          ? '请返回大厅，在「房间存档」中恢复' : '请选择「云端房间」再恢复此存档';
        button.dataset[action+'Slot'] = slot; button.dataset.unavailable = String(unavailable);
        button.disabled = busy || unavailable;
        button.onclick = () => {
          if (busy || button.disabled) return;
          cancel(); status.textContent = '';
          const request = {slot,overwrite:!empty || !!broken,action,targetCloud:cloudTarget()};
          if (action === 'save' && !request.overwrite) return run(request);
          pending = {...request,trigger:button};
          const destination = lobby ? `并开启${request.targetCloud ? '云端' : '本机'}房间` : '';
          $('save-question').textContent = action === 'save' ? `覆盖存档 ${slot}？原进度将无法找回。` : action === 'delete'
            ? `删除存档 ${slot}？此操作无法撤销。` : `恢复存档 ${slot} 中的整个房间${destination}？${lobby ? '' : '当前房间未保存的进度将丢失。'}`;
          $('save-confirm-apply').textContent = action === 'delete' ? '确认删除' : '确认';
          confirm.hidden = false; $('save-confirm-cancel').focus();
        };
        row.append(button);
      }
      if (!lobby) add('save',empty && !broken ? '保存' : '覆盖',false);
      add('load','恢复',!!loadBlocked(item));
      add('delete','删除',!!empty);
      return row;
    }));
  }
  function matches(next) {
    return next && active && Object.keys(next).length === Object.keys(active).length &&
      Object.keys(next).every(key => next[key] === active[key]);
  }
  async function run({action,slot,overwrite,targetCloud}) {
    const id = generation;
    if (!active || busy) return;
    if (!matches(credentials(lobby))) { close(); return; }
    if (action === 'load' && (cloudTarget() !== targetCloud || !items.some(item => item.slot === slot && !loadBlocked(item)))) return;
    let finishLoad;
    if (action === 'load') loading = new Promise(resolve => { finishLoad = resolve; });
    cancel(); lock(true); status.textContent = ({save:'正在保存…',delete:'正在删除…',load:'正在读取…',list:'正在读取存档列表…'})[action];
    try {
      const api = window.holdlab;
      const result = await (action === 'save' ? api.saveRoomSlot({...active,slot,overwrite})
        : action === 'load' ? api.loadRoomSlot({...active,slot,...(lobby ? {targetCloud} : {})})
        : action === 'delete' ? api.deleteRoomSave({...active,slot}) : api.listRoomSaves(active));
      if (id !== generation) return;
      if (action === 'load') { dialog.close(); restored(result); return; }
      draw(result); status.textContent = action === 'save' ? `已保存到存档 ${slot}` : action === 'delete' ? `已删除存档 ${slot}` : '';
    } catch (error) {
      if (id === generation) {
        const message = typeof error?.message === 'string' ? error.message.split('Error: ').at(-1) : '';
        // IPC/network errors may contain request data; surface only fixed messages.
        const failure = ({save:'无法保存房间，请检查连接和本机存储后重试。',delete:'无法删除存档，请关闭后重试。',
          load:targetCloud ? '无法在云端恢复房间，请检查连接后重试。' : '无法恢复房间，请检查存档后重试。',
          list:'无法读取存档列表，请关闭后重试。'})[action];
        status.textContent = safeErrors.has(message) ? message : failure;
      }
    } finally {
      if (id === generation) lock(false);
      finishLoad?.();
    }
  }
  function open(loadOnly) {
    close(); lobby = loadOnly; active = credentials(lobby);
    if (!active) return false;
    dialog.classList.toggle('load-only',lobby);
    if (lobby) $('room-title').textContent = '恢复房间';
    if (targetField) targetField.hidden = !lobby;
    if (target) target.value = active.targetCloud === true ? 'cloud' : 'local';
    if (hint) hint.textContent = lobby
      ? '三个手动存档都保存在本机。恢复后先暂停，好友可用原设备回座。云房存档只可恢复到云端。'
      : active.cloud === true
        ? '手动将整个房间保存到本机。若要恢复，请返回大厅，在「房间存档」中选择云端房间。'
        : '每个槽位保存整个房间的所有楼层、玩家位置和对局进度。存档在本机加密保存，恢复后先暂停，好友可用原设备回座。云房存档请回大厅恢复到云端。';
    panel.hidden = false; run({action:'list'}); return true;
  }
  function cancelConfirm() {
    const trigger = pending?.trigger;
    cancel(); trigger?.focus();
  }
  $('save-confirm-cancel').onclick = cancelConfirm;
  $('save-confirm-apply').onclick = () => pending && run(pending);
  if (target) target.onchange = () => {
    if (!lobby || !active || busy) return;
    cancel(); status.textContent = ''; draw(items);
  };
  document.querySelectorAll('[data-open-lobby-saves]').forEach(button => {
    button.onclick = () => { if (open(true) && !dialog.open) dialog.showModal(); };
  });
  dialog.addEventListener('cancel',e => { if (busy || pending) { e.preventDefault(); cancelConfirm(); } });
  dialog.addEventListener('close',() => { if (!dialog.open) close(); });
  return {open,get loading() { return loading; },refresh() {
    if (!dialog.open || lobby || loading) return;
    const next = credentials(false);
    if (!next) { if (active) close(); }
    else if (!matches(next)) open(false);
  }};
};
