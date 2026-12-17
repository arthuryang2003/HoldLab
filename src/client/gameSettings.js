(function () {
  'use strict';

  const settingsKey = 'holdlab_game_settings';
  const resolutions = [720, 1080, 1440, 2160];
  const qualities = ['low', 'medium', 'high'];
  let saved;
  try {
    saved = JSON.parse(window.localStorage.getItem(settingsKey));
  } catch {
    // Use defaults if storage is unavailable or the preference is invalid.
  }

  const oldQuality = { 1: 'low', 1.5: 'medium', 2: 'high' }[saved?.graphics?.pixelRatio];
  const settings = {
    sensitivity: Number.isFinite(saved?.sensitivity)
      ? Math.max(0.1, Math.min(2.5, saved.sensitivity))
      : 1,
    liftSensitivity: Number.isFinite(saved?.liftSensitivity)
      ? Math.max(0.1, Math.min(1.5, saved.liftSensitivity)) : 0.45,
    graphics: {
      resolution: resolutions.includes(saved?.graphics?.resolution) ? saved.graphics.resolution : 'auto',
      quality: qualities.includes(saved?.graphics?.quality) ? saved.graphics.quality : oldQuality || 'high',
      shadows: saved?.graphics?.shadows !== false,
    },
  };
  window.HoldLabSettings = settings;

  function save() {
    try {
      window.localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      // Retain the preferences for this session.
    }
  }

  const walkRuleControls = [
    { id: 'rule-maxStamina', label: '体力上限（点）', min: 50, max: 300, step: 10, value: 100 },
    { id: 'rule-sprintCostPerSec', label: '冲刺消耗（点/秒）', max: 60, step: 2, value: 20 },
    { id: 'rule-batCost', label: '挥棒体力（点）', max: 100, step: 1, value: 16 },
    { id: 'rule-jumpCost', label: '跳跃体力（点）', max: 100, step: 1, value: 10 },
    { id: 'rule-punchCost', label: '出拳体力（点）', max: 100, step: 1, value: 8 },
    { id: 'rule-pickupDelayMs', label: '重新拾棒等待（秒）', max: 10, step: 0.1, value: 1.5, description: 'walk-rules-pickup-hint' },
  ];
  const dialog = document.createElement('dialog');
  dialog.id = 'game-settings-modal';
  dialog.setAttribute('aria-labelledby', 'game-settings-title');
  dialog.innerHTML = `
    <form method="dialog">
      <header class="game-settings-header">
        <h2 id="game-settings-title">设置</h2>
        <button type="submit" formnovalidate class="icon-close" aria-label="关闭设置" autofocus>×</button>
      </header>
      <details class="game-settings-section sound-settings" open>
        <summary>声音 · 音效与语音</summary>
        <div id="game-sound-mute"></div>
      <div class="game-settings-row">
        <label for="game-volume">游戏音量</label>
        <div class="game-settings-slider">
          <input id="game-volume" type="range" min="0" max="100">
          <output for="game-volume"></output>
        </div>
      </div>
      <div id="game-voice-settings" class="floor-voice" aria-label="语音控制"></div>
      </details>
      <div class="game-settings-row">
        <label for="game-sensitivity">鼠标灵敏度</label>
        <div class="game-settings-slider">
          <input id="game-sensitivity" type="range" min="0.1" max="2.5" step="0.05">
          <output for="game-sensitivity"></output>
        </div>
      </div>
      <div class="game-settings-row">
        <label for="game-lift-sensitivity">电梯瞄准灵敏度</label>
        <div class="game-settings-slider">
          <input id="game-lift-sensitivity" type="range" min="0.1" max="1.5" step="0.05" aria-describedby="game-lift-sensitivity-hint">
          <output for="game-lift-sensitivity"></output>
        </div>
      </div>
      <p class="game-settings-hint" id="game-lift-sensitivity-hint">仅影响锁定鼠标时瞄准电梯按钮的速度，不改变桌面光标。</p>
      <div class="game-settings-row">
        <label for="game-resolution">分辨率</label>
        <select id="game-resolution" aria-describedby="game-resolution-info">
          <option value="auto">自动（原生）</option>
          <option value="720">720p</option>
          <option value="1080">1080p</option>
          <option value="1440">1440p</option>
          <option value="2160">2160p（4K）</option>
        </select>
      </div>
      <p id="game-resolution-info">按窗口比例渲染场景，分辨率越高越消耗显卡性能。</p>
      <div class="game-settings-row">
        <label for="game-quality">画质</label>
        <select id="game-quality">
          <option value="low">低</option>
          <option value="medium">中</option>
          <option value="high">高</option>
        </select>
      </div>
      <div class="game-settings-row">
        <label for="game-shadows">动态阴影</label>
        <input id="game-shadows" type="checkbox">
      </div>
      <div class="game-settings-row">
        <label for="game-fullscreen">全屏显示 · F11</label>
        <input id="game-fullscreen" type="checkbox">
      </div>
      <p class="game-settings-status" role="status" hidden></p>
      <div class="game-settings-row game-settings-renderer">
        <span>当前渲染</span>
        <span id="game-renderer"></span>
      </div>
      <div id="game-table-settings" hidden>
        <details class="game-settings-section">
          <summary>操作说明</summary>
          <p id="game-play-help"></p>
          <div id="game-walk-help"></div>
          <div id="game-hand-ranks"></div>
        </details>
        <details class="game-settings-section">
          <summary>人物形象</summary>
          <div id="game-table-options">
            <div id="nickname-editor">
              <label for="my-nickname">昵称</label>
              <input id="my-nickname" maxlength="16" autocomplete="off" aria-describedby="nickname-status">
              <button type="button" class="btn small champagne" id="save-nickname">保存昵称</button>
              <small id="nickname-status" role="status"></small>
            </div>
          </div>
          <fieldset id="settlement-times" hidden>
            <legend>结算展示时间</legend>
            <div class="game-settings-row settlement-time-row">
              <label for="settlement-fold">弃牌收池</label>
              <input id="settlement-fold" type="range" min="1" max="30" step="0.5">
              <output for="settlement-fold"></output>
              <button type="button" class="btn small ghost settlement-step" data-settlement-step="-1" data-for="settlement-fold" aria-label="缩短弃牌收池展示时间">−</button>
              <button type="button" class="btn small ghost settlement-step" data-settlement-step="1" data-for="settlement-fold" aria-label="延长弃牌收池展示时间">+</button>
            </div>
            <div class="game-settings-row settlement-time-row">
              <label for="settlement-showdown">摊牌</label>
              <input id="settlement-showdown" type="range" min="1" max="30" step="0.5">
              <output for="settlement-showdown"></output>
              <button type="button" class="btn small ghost settlement-step" data-settlement-step="-1" data-for="settlement-showdown" aria-label="缩短摊牌展示时间">−</button>
              <button type="button" class="btn small ghost settlement-step" data-settlement-step="1" data-for="settlement-showdown" aria-label="延长摊牌展示时间">+</button>
            </div>
            <div class="settlement-footer">
              <span>全桌从下次结算起生效</span>
              <button type="button" class="btn small ghost" id="settlement-reset">恢复默认</button>
            </div>
          </fieldset>
          <fieldset id="walk-rules" hidden>
            <legend>房间设置 · 体力与拾取</legend>
            ${walkRuleControls.map(({ id, label, min = 0, max, step, value, description }) => `
              <div class="game-settings-row walk-rule-row">
                <label for="${id}">${label}</label>
                <button type="button" class="btn small ghost rule-step" data-rule-step="-1" data-for="${id}" aria-label="减少${label}">−</button>
                <input id="${id}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" required${description ? ` aria-describedby="${description}"` : ''}>
                <button type="button" class="btn small ghost rule-step" data-rule-step="1" data-for="${id}" aria-label="增加${label}">+</button>
              </div>
            `).join('')}
            <p id="walk-rules-pickup-hint">仅限制被打掉球棒的人。设为 0 可立即重新拾取。</p>
            <div class="walk-rules-actions">
              <button type="button" class="btn small ghost" id="walk-rules-reset">恢复默认</button>
              <button type="button" class="btn small" id="walk-rules-save">应用全房</button>
            </div>
          </fieldset>
        </details>
      </div>
    </form>
  `;
  document.body.append(dialog);

  const tableSettings = dialog.querySelector('#game-table-settings');
  const roomOptions = dialog.querySelector('#game-table-options');
  const walkControls = document.getElementById('walk-controls');
  const walkControlsDetails = document.getElementById('walk-controls-details');
  const handRanksButton = document.getElementById('btn-hand-ranks');
  walkControlsDetails.replaceWith(...walkControlsDetails.querySelector('.walk-controls-keys').children);
  const walkHeading = document.createElement('h3');
  walkHeading.textContent = '3D 漫游';
  walkControls.prepend(walkHeading);
  const walkHint = document.createElement('p');
  walkHint.textContent = 'F 取放物品，E 使用终端、入座或乘电梯。德州漫游时走近玩家按 E 可看本手底牌，弃牌后也可查看。再按 E 或离开即可收起。SNG 离座当手不能看牌，下一手起可走近查看。右键释放鼠标，左键点击场景恢复漫游。冲刺、挥拳和挥棒会消耗体力，停下后自动恢复。耗尽后松开 Shift，恢复到 15 点即可再次冲刺。';
  walkControls.append(walkHint);
  dialog.querySelector('#game-walk-help').append(walkControls);
  document.getElementById('walk-hud').append(document.getElementById('walk-lock-hint'));

  dialog.querySelector('#game-hand-ranks').append(handRanksButton);
  handRanksButton.addEventListener('click', () => dialog.close(), { capture: true });
  for (const id of [
    'avatar-picker-wrap',
  ]) roomOptions.append(document.getElementById(id));
  dialog.querySelector('#game-sound-mute').append(document.getElementById('btn-audio-toggle'));

  const deskControls=document.getElementById('desk-controls');
  for(const id of ['dealer-picker-wrap','turn-limit-wrap','settlement-times'])deskControls.append(document.getElementById(id));
  document.getElementById('room-rules').append(document.getElementById('walk-rules'));
  const volume = dialog.querySelector('#game-volume');
  const volumeValue = dialog.querySelector('output[for="game-volume"]');
  const sensitivity = dialog.querySelector('#game-sensitivity');
  const sensitivityValue = dialog.querySelector('output[for="game-sensitivity"]');
  const liftSensitivity=dialog.querySelector('#game-lift-sensitivity');
  const liftSensitivityValue=dialog.querySelector('output[for="game-lift-sensitivity"]');
  const resolution = dialog.querySelector('#game-resolution');
  const resolutionInfo = dialog.querySelector('#game-resolution-info');
  const resolutionHint = resolutionInfo.textContent;
  function showResolution(width, height) {
    resolutionInfo.textContent = width && height
      ? '实际渲染 ' + width + ' × ' + height + ' 像素' : resolutionHint;
  }
  window.addEventListener('holdlab-resolution-change', ({ detail }) => {
    if (dialog.open && !tableSettings.hidden) showResolution(detail.width, detail.height);
  });
  const quality = dialog.querySelector('#game-quality');
  const shadows = dialog.querySelector('#game-shadows');
  const fullscreen = dialog.querySelector('#game-fullscreen');
  const status = dialog.querySelector('.game-settings-status');
  const renderer = dialog.querySelector('#game-renderer');
  const audio = window.HoldLabAudio;
  const desktop = window.holdlab;
  let changingFullscreen = false;

  function refreshControls() {
    volume.value = String(Math.round(audio.getVolume() * 100));
    volumeValue.value = `${volume.value}%`;
    sensitivity.value = String(settings.sensitivity);
    sensitivityValue.value = `${Number(sensitivity.value).toFixed(2)}×`;
    liftSensitivity.value=String(settings.liftSensitivity);
    liftSensitivityValue.value=`${settings.liftSensitivity.toFixed(2)}×`;
    resolution.value = String(settings.graphics.resolution);
    quality.value = settings.graphics.quality;
    const size = !tableSettings.hidden && window.HoldLab3D?.getResolution?.();
    showResolution(size?.width, size?.height);
    shadows.checked = settings.graphics.shadows;
    renderer.textContent = window.HoldLab3D?.getRendererInfo?.() || '进入牌桌后显示';
  }

  function reportStatus(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  async function readFullscreen() {
    if (desktop?.isFullscreen) return desktop.isFullscreen();
    return Boolean(document.fullscreenElement);
  }

  async function refreshFullscreen(expected) {
    if (changingFullscreen) return;
    fullscreen.disabled = true;
    try {
      const active = await readFullscreen();
      fullscreen.checked = active;
      fullscreen.disabled = !desktop?.setFullscreen && !document.fullscreenEnabled;
      if (typeof expected === 'boolean' && expected !== active) reportStatus('切换全屏失败。');
    } catch {
      reportStatus('无法读取当前全屏状态。');
    }
  }

  fullscreen.addEventListener('change', async () => {
    const requested = fullscreen.checked;
    fullscreen.disabled = true;
    changingFullscreen = true;
    reportStatus();
    try {
      if (desktop?.setFullscreen) {
        await desktop.setFullscreen(requested);
      } else if (requested) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      reportStatus('切换全屏失败。');
    } finally {
      changingFullscreen = false;
      await refreshFullscreen(requested);
    }
  });

  volume.addEventListener('input', () => {
    audio.setVolume(volume.valueAsNumber / 100);
    volumeValue.value = `${volume.value}%`;
  });
  liftSensitivity.addEventListener('input',()=>{
    const value=liftSensitivity.valueAsNumber;
    if(!Number.isFinite(value))return;
    settings.liftSensitivity=Math.max(0.1,Math.min(1.5,value));
    liftSensitivityValue.value=`${settings.liftSensitivity.toFixed(2)}×`;
    save();
  });
  sensitivity.addEventListener('input', () => {
    settings.sensitivity = sensitivity.valueAsNumber;
    sensitivityValue.value = `${settings.sensitivity.toFixed(2)}×`;
    save();
  });
  dialog.addEventListener('change', (event) => {
    if (![resolution, quality, shadows].includes(event.target)) return;
    settings.graphics = {
      resolution: resolution.value === 'auto' ? 'auto' : Number(resolution.value),
      quality: quality.value,
      shadows: shadows.checked,
    };
    save();
    window.dispatchEvent(new Event('holdlab-graphics-change'));
  });

  window.addEventListener('resize', () => {
    if (dialog.open && !changingFullscreen) refreshFullscreen();
  });
  document.addEventListener('fullscreenchange', () => refreshFullscreen());
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-game-settings],[data-open-sound]');
    if (!trigger || dialog.open) return;
    const sound=trigger.hasAttribute('data-open-sound');
    dialog.classList.toggle('sound-only',sound);
    dialog.querySelector('.sound-settings').hidden=!sound;
    dialog.querySelector('.sound-settings').open=true;
    dialog.querySelector('#game-settings-title').textContent=sound?'声音':'游戏设置';
    tableSettings.hidden = sound || !trigger.closest('#table-screen,#mahjong-floor');
    const mahjong=!!trigger.closest('#mahjong-floor'), pool=!!trigger.closest('.pool-room'), fog=!!trigger.closest('.fogbell-room,#fogbell-floor');
    dialog.querySelector('#game-hand-ranks').hidden = mahjong || pool || fog;
    dialog.querySelector('#game-walk-help').hidden = mahjong || pool;
    dialog.querySelector('#game-play-help').textContent=fog
      ? '走近空椅按 E 入座。夜间按身份提示行动，白天讨论后投票放逐。守序方要在第五天结束前找出刃手，影盟人数追平即可获胜。点击任意真人模型能和对方单独私聊。房主或桌主可在操作台编辑剧本、开局或暂停。'
      : pool ? '在杆架旁按 F 取杆或还杆。持杆走到终端按 E 设置。瞄准时仍可用 WASD 走位、鼠标调视角。按住左键瞄准，按住右键蓄力，松右键出杆；先松左键取消。' : mahjong
      ? '点一下选牌，再点同一张出牌。选择「吃」后再点一种组合。'
      : '轮到自己时，在牌桌下方选择行动。加注可拖动筹码滑杆，也可直接输入金额。';
    refreshControls();
    reportStatus();
    dialog.showModal();
    window.dispatchEvent(new Event('holdlab-settings-open'));
    refreshFullscreen();
  });
  dialog.addEventListener('close', () => {
    window.dispatchEvent(new Event('holdlab-settings-close'));
  });
})();
