(function () {
  'use strict';

  if (typeof window === 'undefined' || window.HoldLabAudio) return;

  const storageKey = 'holdlab_sound_muted';
  const volumeKey = 'holdlab_sound_volume';
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const outputLevel = 0.55;
  let muted = false;
  let volume = 1;
  let context;
  let master;
  let noiseBuffer;
  let softNoiseBuffer;
  let lastDeal = -Infinity;
  const combatSoundEnds = [];
  let resuming = false;

  try {
    muted = window.localStorage.getItem(storageKey) === 'true';
    const storedVolume = window.localStorage.getItem(volumeKey);
    if (storedVolume !== null) volume = normalizeVolume(storedVolume);
  } catch {
    // Audio still works when the renderer denies storage access.
  }

  function normalizeVolume(value) {
    const amount = Number(value);
    return Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 1;
  }

  function applyOutputLevel() {
    if (master) master.gain.value = muted ? 0 : outputLevel * volume;
  }

  function unlock() {
    if (resuming || context?.state === 'running') return;
    try {
      if (!context || context.state === 'closed') {
        const nextContext = new AudioContext();
        const nextMaster = nextContext.createGain();
        nextMaster.connect(nextContext.destination);
        context = nextContext;
        master = nextMaster;
        applyOutputLevel();
        noiseBuffer = undefined;
        softNoiseBuffer = undefined;
        lastDeal = -Infinity;
        combatSoundEnds.length = 0;
      }

      if (context.state !== 'running') {
        resuming = true;
        Promise.resolve(context.resume()).then(
          () => { resuming = false; },
          () => { resuming = false; },
        );
      }
    } catch {
      resuming = false;
    }
  }

  function setMuted(value) {
    muted = Boolean(value);
    applyOutputLevel();
    try {
      window.localStorage.setItem(storageKey, String(muted));
    } catch {
      // Retain the preference for this session.
    }
    return muted;
  }

  function setVolume(value) {
    volume = normalizeVolume(value);
    applyOutputLevel();
    try {
      window.localStorage.setItem(volumeKey, String(volume));
    } catch {
      // Retain the preference for this session.
    }
    return volume;
  }

  function emit(render) {
    if (!muted && volume > 0 && context?.state === 'running') render(context.currentTime + 0.005);
  }

  function emitCombat(level, duration, render, delay = 0) {
    const intensity = normalizeVolume(level);
    if (!intensity) return;
    emit((now) => {
      for (let index = combatSoundEnds.length - 1; index >= 0; index -= 1) {
        if (combatSoundEnds[index] <= now) combatSoundEnds.splice(index, 1);
      }
      // Bound how many voices can sum when several opponents swing at once.
      if (combatSoundEnds.length >= 4) return;
      const start = now + normalizeVolume(delay);
      combatSoundEnds.push(start + duration);
      render(start, intensity);
    });
  }

  function envelope(source, start, duration, level, attack, body = 0) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + attack);
    if (body) gain.gain.linearRampToValueAtTime(level * 0.24, start + attack + body);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(gain);
    gain.connect(master);
  }

  function noise(start, duration, { level, type, frequency, q, attack, sweep = [], soft = false, body }) {
    if (!noiseBuffer) {
      noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      const samples = noiseBuffer.getChannelData(0);
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = Math.random() * 2 - 1;
      }
    }

    if (soft && !softNoiseBuffer) {
      softNoiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      const samples = softNoiseBuffer.getChannelData(0);
      const white = noiseBuffer.getChannelData(0);
      const smoothing = [120, 520, 2200].map((frequency) => Math.exp(-2 * Math.PI * frequency / context.sampleRate));
      let low = 0;
      let mid = 0;
      let high = 0;
      for (let i = 0; i < samples.length; i += 1) {
        low = smoothing[0] * low + (1 - smoothing[0]) * white[i];
        mid = smoothing[1] * mid + (1 - smoothing[1]) * white[i];
        high = smoothing[2] * high + (1 - smoothing[2]) * white[i];
        samples[i] = 0.45 * low + 0.3 * mid + 0.2 * high + 0.05 * white[i];
      }
    }

    const source = context.createBufferSource();
    source.buffer = soft ? softNoiseBuffer : noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(frequency, start);
    for (const [offset, target] of sweep) {
      filter.frequency.exponentialRampToValueAtTime(target, start + offset);
    }
    filter.Q.value = q;
    source.connect(filter);
    envelope(filter, start, duration, level, attack, body);
    source.start(start, Math.random() * (source.buffer.duration - duration));
    source.stop(start + duration);
  }

  function tone(start, duration, level, frequency, { endFrequency = frequency, attack = 0.002, type = 'sine' } = {}) {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    envelope(oscillator, start, duration, level, attack);
    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  function ceramicClick(start, level, pitch = 1) {
    noise(start, 0.003, {
      level: level * 0.065, type: 'highpass', frequency: 6000, q: 0.7, attack: 0.0005,
    });
    const attack = 0.0007;
    tone(start, 0.028, level * 0.47, 3450 * pitch, { attack });
    tone(start, 0.023, level * 0.30, 5180 * pitch, { attack, type: 'triangle' });
    tone(start, 0.019, level * 0.15, 7420 * pitch, { attack });
    tone(start, 0.016, level * 0.08, 9500 * pitch, { attack });
  }

  function woodKnock(start, level) {
    noise(start, 0.006, {
      level: level * 0.55, type: 'bandpass', frequency: 1200, q: 0.7, attack: 0.0007,
    });
    tone(start, 0.035, level, 165, { endFrequency: 92, attack: 0.001 });
    tone(start, 0.022, level * 0.38, 420, { attack: 0.001 });
  }

  function pluck(start, duration, level, frequency) {
    tone(start, duration, level, frequency, { attack: 0.006 });
    tone(start, duration * 0.5, level * 0.22, frequency * 2, { attack: 0.003 });
    tone(start, duration * 0.32, level * 0.09, frequency * 3, { attack: 0.002 });
  }

  function tileTap(start, level, pitch = 1) {
    woodKnock(start, level * 0.42);
    ceramicClick(start + 0.002, level, pitch);
  }

  const mahjongSounds = {
    discard(start) {
      tileTap(start, 0.17);
    },
    chi(start) {
      tileTap(start, 0.16, 0.81);
      tileTap(start + 0.045, 0.19, 1.12);
      pluck(start + 0.071, 0.15, 0.13, 587.33);
    },
    pon(start) {
      tileTap(start, 0.22, 0.88);
      tileTap(start + 0.081, 0.23, 0.74);
      pluck(start + 0.083, 0.19, 0.15, 293.66);
    },
    kan(start) {
      for (const [index, pitch] of [0.77, 0.90, 1.04, 0.70].entries()) {
        tileTap(start + index * 0.047, 0.19, pitch);
      }
      pluck(start + 0.144, 0.29, 0.14, 220);
    },
    riichi(start) {
      tileTap(start, 0.23, 0.86);
      pluck(start + 0.070, 0.19, 0.12, 493.88);
      pluck(start + 0.172, 0.36, 0.14, 739.99);
    },
    ron(start) {
      woodKnock(start, 0.26);
      pluck(start + 0.025, 0.28, 0.13, 392);
      pluck(start + 0.100, 0.30, 0.14, 587.33);
      pluck(start + 0.195, 0.46, 0.15, 783.99);
      pluck(start + 0.195, 0.41, 0.075, 987.77);
    },
    tsumo(start) {
      tileTap(start, 0.20, 1.07);
      pluck(start + 0.034, 0.25, 0.12, 523.25);
      pluck(start + 0.112, 0.28, 0.13, 659.25);
      pluck(start + 0.190, 0.34, 0.14, 880);
      pluck(start + 0.294, 0.48, 0.14, 1046.50);
    },
    draw(start) {
      pluck(start, 0.28, 0.085, 440);
      pluck(start + 0.134, 0.39, 0.10, 329.63);
    },
    score(start) {
      pluck(start, 0.16, 0.08, 587.33);
      pluck(start + 0.057, 0.24, 0.085, 880);
    },
  };

  window.HoldLabAudio = {
    playPool(event, level = 1) {
      emitCombat(level, event === 'pocket' ? .19 : .058, (start, gain) => {
        if (event === 'pocket') {
          tone(start, .126, gain * .22, 236, {endFrequency: 94});
          noise(start + .045, .136, {level: gain * .18, type: 'lowpass', frequency: 680, q: .7, attack: .003});
          tone(start + .072, .078, gain * .13, 153, {endFrequency: 113});
          return;
        }
        if (event === 'cue') {
          noise(start, .017, {level: gain * .21, type: 'bandpass', frequency: 1600, q: .94, attack: .001});
          tone(start, .034, gain * .16, 803, {attack: .0008});
          tone(start, .056, gain * .10, 405, {attack: .001});
          return;
        }
        const brightness = 0.85 + gain * 0.15;
        noise(start, .015, {level: gain * .21, type: 'bandpass', frequency: 2900 * brightness, q: .94, attack: .001});
        tone(start, .034, gain * .16, 1770 * brightness, {attack: .0008});
        tone(start, .049, gain * .10, 2980 * brightness, {attack: .001});
      });
    },
    playClocktowerPhase(phase) {
      if (phase !== 'day' && phase !== 'night') return;
      const root = phase === 'day' ? 440 : 293.66;
      emit((start) => {
        tone(start, .44, .11, root, {attack: .006});
        tone(start, .34, .06, root * 1.51, {attack: .004});
        tone(start, .22, .045, root * 2.03, {attack: .003});
        tone(start, .11, .022, root * 2.68, {attack: .002});
      });
    },
    playPokerAllIn() {
      emit((start) => {
        for (const [offset, level] of [[0, .17], [.146, .11]]) {
          const at = start + offset;
          tone(at, .13, level, 112, {endFrequency: 53, attack: .015});
          tone(at, .085, level * .23, 208, {endFrequency: 96, attack: .011});
        }
      });
    },
    playMahjong(action) {
      if (Object.hasOwn(mahjongSounds, action)) emit(mahjongSounds[action]);
    },
    playPunch(level = 1) {
      emitCombat(level, 0.080, (start, intensity) => {
        noise(start, 0.080, {
          level: intensity * 0.32, type: 'bandpass', frequency: 680, q: 0.85,
          attack: 0.010, body: 0.017, sweep: [[0.013, 1550], [0.071, 470]],
        });
      });
    },
    playBatSwing(level = 1) {
      emitCombat(level, 0.174, (start, intensity) => {
        noise(start, 0.174, {
          level: intensity * 0.36, type: 'bandpass', frequency: 510, q: 1.45,
          attack: 0.038, body: 0.048, sweep: [[0.047, 2150], [0.103, 1200], [0.162, 315]],
        });
      });
    },
    playImpact(bat = false, level = 1, delay = 0) {
      emitCombat(level, bat ? 0.115 : 0.072, (start, intensity) => {
        noise(start, bat ? 0.037 : 0.026, {
          level: intensity * (bat ? 0.19 : 0.16), type: 'bandpass', frequency: bat ? 1660 : 890,
          q: 0.8, attack: 0.001, sweep: [[0.020, bat ? 780 : 410]],
        });
        tone(start, bat ? 0.115 : 0.072, intensity * (bat ? 0.24 : 0.21), bat ? 154 : 192, {
          endFrequency: bat ? 62 : 82, attack: 0.002,
        });
        if (bat) {
          tone(start, 0.059, intensity * 0.071, 512, { endFrequency: 387, attack: 0.0015, type: 'triangle' });
        }
      }, delay);
    },
    playDeal() {
      emit((start) => {
        if (start - lastDeal < 0.17) return;
        lastDeal = start;
        noise(start, 0.112, {
          level: 0.34, type: 'bandpass', frequency: 600, q: 0.7, attack: 0.022,
          body: 0.065, soft: true, sweep: [[0.037, 1450], [0.103, 550]],
        });
      });
    },
    playBet() {
      emit((start) => {
        ceramicClick(start, 0.25);
        if (Math.random() < 0.65) ceramicClick(start + 0.040, 0.14, 1.04);
      });
    },
    playChipCollect() {
      emit((start) => {
        ceramicClick(start, 0.19, 0.98);
        ceramicClick(start + 0.048, 0.16, 1.04);
        ceramicClick(start + 0.103, 0.12, 1.01);
        if (Math.random() < 0.65) ceramicClick(start + 0.165, 0.08, 0.97);
      });
    },
    playGiftRose() {
      emit((start) => {
        pluck(start, 0.19, 0.105, 523.25);
        pluck(start + 0.024, 0.21, 0.078, 659.25);
      });
    },
    playGiftTomato() {
      emit((start) => {
        tone(start, 0.092, 0.16, 210, { endFrequency: 83, attack: 0.007 });
        noise(start + 0.007, 0.076, {
          level: 0.18, type: 'bandpass', frequency: 1200, q: 1.15, attack: 0.008,
          soft: true, sweep: [[0.048, 375], [0.072, 260]],
        });
      });
    },
    playCheck() {
      emit((start) => {
        woodKnock(start, 0.25);
        woodKnock(start + 0.135, 0.20);
      });
    },
    playFold() {
      emit((start) => {
        noise(start, 0.09, {
          level: 0.25, type: 'lowpass', frequency: 900, q: 0.6, attack: 0.012,
          sweep: [[0.09, 320]],
        });
      });
    },
    playLift(arrived) {
      emit(start => {
        if(arrived){pluck(start,.32,.065,659);pluck(start+.13,.41,.053,880);}
        else noise(start,.87,{level:.09,type:'lowpass',frequency:175,q:.7,attack:.15,soft:true,sweep:[[.71,90]]});
      });
    },
    playWin() {
      emit((start) => {
        pluck(start, 0.32, 0.10, 523.25);
        pluck(start + 0.068, 0.31, 0.095, 659.25);
        pluck(start + 0.136, 0.34, 0.088, 783.99);
        pluck(start + 0.204, 0.42, 0.08, 1046.50);
      });
    },
    setMuted,
    isMuted: () => muted,
    toggleMute: () => setMuted(!muted),
    setVolume,
    getVolume: () => volume,
  };

  if (AudioContext) {
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true });
  }
})();
