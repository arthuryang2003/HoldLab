'use strict';
window.createRoomSaves = (credentials, restored) => {
  const $ = id => document.getElementById(id);
  const dialog = $('room-settings'), panel = $('room-saves'), slots = $('save-slots');
  const confirm = $('save-confirm'), status = $('save-status');
  const names = {poker:'德州扑克',riichi:'日本麻将',shanghai:'上海麻将',pool:'桌球',empty:'会所'};
  let generation = 0, pending = null, busy = false, lobby = false, active = null, loading = false;
  function lock(value) {
    busy = value;
    if (!busy) loading = false;
    $('close-room').disabled = value;
    panel.querySelectorAll('button').forEach(b => b.disabled = value || b.dataset.unavailable === 'true');
  }
  function cancel() { pending = null; confirm.hidden = true; }
  function close() {
    generation++; cancel(); lock(false); active = null; panel.hidden = true;
    dialog.classList.remove('load-only'); $('room-title').textContent = '房间设置';
  }
  function draw(list) {
    slots.replaceChildren(...list.map(item => {
      const {slot,empty,broken,summary:s} = item;
      const row = document.createElement('div'), label = document.createElement('div');
      label.textContent = `存档 ${slot}`;
      const meta = document.createElement('small');
      if (broken || empty) meta.textContent = broken ? '无法读取' : '空存档';
      else {
        const overview = [`房间 ${s.roomCode || ''}`.trim(), `共 ${s.floorCount} 层`];
        if (Number.isInteger(s.playerCount)) overview.push(`${s.playerCount} 人`);
        const floors = s.floors?.map(f => `${f.number}F ${names[f.game]}`).join(' / ') || `保存时位于 ${s.floorNumber}F · ${names[s.game]}`;
        meta.textContent = [overview.join(' · '), floors, new Date(item.savedAt).toLocaleString('zh-CN',{hour12:false})].join('\n');
      }
      label.append(meta); row.append(label);
      function add(action, text, unavailable) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn small ghost'; button.textContent = text;
        if (action === 'delete') button.ariaLabel = `删除存档 ${slot}`;
        button.dataset[action+'Slot'] = slot; button.dataset.unavailable = String(unavailable);
        button.onclick = () => {
          if (busy || button.disabled) return;
          cancel(); status.textContent = '';
          const request = {slot,overwrite:!empty || !!broken,action};
          if (action === 'save' && !request.overwrite) return run(request);
          pending = {...request,trigger:button};
          $('save-question').textContent = action === 'save' ? `覆盖存档 ${slot}？原进度将无法找回。` : action === 'delete'
            ? `删除存档 ${slot}？此操作无法撤销。` : `恢复存档 ${slot} 中的整个房间？${lobby ? '' : '当前房间未保存的进度将丢失。'}`;
          $('save-confirm-apply').textContent = action === 'delete' ? '确认删除' : '确认';
          confirm.hidden = false; $('save-confirm-cancel').focus();
        };
        row.append(button);
      }
      if (!lobby) add('save',empty && !broken ? '保存' : '覆盖',false);
      add('load','恢复',!!empty || !!broken);
      add('delete','删除',!!empty);
      return row;
    }));
  }
  async function run({action,slot,overwrite}) {
    const id = generation;
    if (!active || busy) return;
    let finishLoad;
    if (action === 'load') loading = new Promise(resolve => { finishLoad = resolve; });
    cancel(); lock(true); status.textContent = action === 'save' ? '正在保存…' : action === 'delete' ? '正在删除…' : '正在读取…';
    try {
      const api = window.holdlab;
      const result = await (action === 'save' ? api.saveRoomSlot({...active,slot,overwrite})
        : action === 'load' ? api.loadRoomSlot({...active,slot})
        : action === 'delete' ? api.deleteRoomSave({...active,slot}) : api.listRoomSaves(active));
      if (id !== generation) return;
      if (action === 'load') { dialog.close(); restored(result); return; }
      draw(result); status.textContent = action === 'save' ? `已保存到存档 ${slot}` : action === 'delete' ? `已删除存档 ${slot}` : '';
    } catch (error) {
      if (id === generation) status.textContent = error.message.split('Error: ').pop();
    } finally {
      if (id === generation) lock(false);
      finishLoad?.();
    }
  }
  function open(loadOnly) {
    close(); lobby = loadOnly; active = credentials(lobby);
    if (!active) return;
    dialog.classList.toggle('load-only',lobby);
    if (lobby) $('room-title').textContent = '恢复房间';
    panel.hidden = false; slots.replaceChildren(); run({action:'list'});
  }
  function cancelConfirm() {
    const trigger = pending?.trigger;
    cancel(); trigger?.focus();
  }
  $('save-confirm-cancel').onclick = cancelConfirm;
  $('save-confirm-apply').onclick = () => pending && run(pending);
  document.querySelectorAll('[data-open-lobby-saves]').forEach(button => {
    button.onclick = () => { open(true); dialog.showModal(); };
  });
  dialog.addEventListener('cancel',e => { if (busy || pending) { e.preventDefault(); cancelConfirm(); } });
  dialog.addEventListener('close',() => { if (!dialog.open) close(); });
  return {open,get loading() { return loading; },refresh() {
    if (!dialog.open || lobby || busy) return;
    if (!credentials(false)) close(); else if (!active) open(false);
  }};
};
