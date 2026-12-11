(function () {
  'use strict';

  if (typeof window === 'undefined' || window.HoldLabAudio) return;

  const storageKey = 'holdlab_sound_muted';
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const outputLevel = 0.55;
  let muted = false;
  let context;
  let master;
  let noiseBuffer;
  let resuming = false;

  try {
    muted = window.localStorage.getItem(storageKey) === 'true';
  } catch {
    // Audio still works when the renderer denies storage access.
  }

  function unlock() {
    if (resuming || context?.state === 'running') return;
    try {
      if (!context || context.state === 'closed') {
        const nextContext = new AudioContext();
        const nextMaster = nextContext.createGain();
        nextMaster.gain.value = muted ? 0 : outputLevel;
        nextMaster.connect(nextContext.destination);
        context = nextContext;
        master = nextMaster;
        noiseBuffer = undefined;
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
    if (master) master.gain.value = muted ? 0 : outputLevel;
    try {
      window.localStorage.setItem(storageKey, String(muted));
    } catch {
      // Retain the preference for this session.
    }
    return muted;
  }

  function emit(render) {
    if (!muted && context?.state === 'running') render(context.currentTime + 0.005);
  }

  function envelope(source, start, duration, level, attack) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(gain);
    gain.connect(master);
  }

  function noise(start, duration, { level, type, frequency, q, attack, sweep = [], highpass }) {
    if (!noiseBuffer) {
      noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      const samples = noiseBuffer.getChannelData(0);
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = Math.random() * 2 - 1;
      }
    }

    const source = context.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(frequency, start);
    for (const [offset, target] of sweep) {
      filter.frequency.exponentialRampToValueAtTime(target, start + offset);
    }
    filter.Q.value = q;
    source.connect(filter);
    let output = filter;
    if (highpass) {
      const edgeFilter = context.createBiquadFilter();
      edgeFilter.type = 'highpass';
      edgeFilter.frequency.value = highpass;
      edgeFilter.Q.value = 0.7;
      filter.connect(edgeFilter);
      output = edgeFilter;
    }
    envelope(output, start, duration, level, attack);
    source.start(start, Math.random() * (noiseBuffer.duration - duration));
    source.stop(start + duration);
  }

  function tone(start, duration, level, frequency, { endFrequency = frequency, attack = 0.002 } = {}) {
    const oscillator = context.createOscillator();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    envelope(oscillator, start, duration, level, attack);
    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  function ceramicClick(start, level, brightness, duration) {
    noise(start, duration, {
      level, type: 'highpass', frequency: 2400 * brightness, q: 0.7, attack: 0.0007,
    });
    tone(start, 0.012, level * 0.28, 2600, { attack: 0.0007 });
    tone(start, 0.010, level * 0.21 * brightness, 4150, { attack: 0.0007 });
    tone(start, 0.008, level * 0.14 * brightness, 5850, { attack: 0.0007 });
    tone(start, 0.006, level * 0.09 * brightness, 7600, { attack: 0.0007 });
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

  window.HoldLabAudio = {
    playDeal() {
      emit((start) => {
        noise(start, 0.085, {
          level: 0.24, type: 'bandpass', frequency: 1800, q: 0.75, attack: 0.011,
          sweep: [[0.027, 4200], [0.085, 1200]], highpass: 620,
        });
        noise(start + 0.009, 0.012, {
          level: 0.035, type: 'highpass', frequency: 4600, q: 0.7, attack: 0.001,
        });
      });
    },
    playBet() {
      emit((start) => {
        ceramicClick(start, 0.25, 0.92, 0.016);
        ceramicClick(start + 0.026, 0.18, 1.12, 0.012);
        ceramicClick(start + 0.054, 0.14, 1.02, 0.018);
      });
    },
    playChipCollect() {
      emit((start) => {
        ceramicClick(start, 0.14, 0.83, 0.018);
        ceramicClick(start + 0.034, 0.19, 1.13, 0.013);
        ceramicClick(start + 0.063, 0.15, 0.97, 0.016);
        ceramicClick(start + 0.104, 0.11, 1.22, 0.012);
        ceramicClick(start + 0.14, 0.08, 0.89, 0.015);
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
  };

  if (AudioContext) {
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true });
  }
})();
