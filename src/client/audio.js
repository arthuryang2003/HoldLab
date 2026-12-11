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

  function noise(start, duration, level, type, frequency, q, attack = 0.004) {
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
    filter.frequency.value = frequency;
    filter.Q.value = q;
    source.connect(filter);
    envelope(filter, start, duration, level, attack);
    source.start(start, Math.random() * (noiseBuffer.duration - duration));
    source.stop(start + duration);
  }

  function tone(start, duration, level, type, frequency, endFrequency = frequency) {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    envelope(oscillator, start, duration, level, 0.003);
    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  function ceramicClick(start, frequency, level) {
    noise(start, 0.025, level, 'bandpass', frequency * 2.2, 1.1);
    tone(start, 0.043, level * 0.65, 'sine', frequency);
    tone(start, 0.029, level * 0.25, 'sine', frequency * 1.53);
  }

  window.HoldLabAudio = {
    playDeal() {
      emit((start) => {
        noise(start, 0.102, 0.22, 'bandpass', 1900, 0.85, 0.012);
        tone(start + 0.039, 0.023, 0.027, 'sine', 2750, 2200);
      });
    },
    playBet() {
      emit((start) => {
        ceramicClick(start, 1420, 0.19);
        ceramicClick(start + 0.031, 1700, 0.13);
        ceramicClick(start + 0.061, 1550, 0.07);
      });
    },
    playChipCollect() {
      emit((start) => {
        noise(start, 0.22, 0.14, 'bandpass', 1350, 0.6, 0.023);
        noise(start + 0.037, 0.17, 0.075, 'lowpass', 760, 0.45, 0.016);
        ceramicClick(start + 0.05, 1100, 0.085);
        ceramicClick(start + 0.098, 1470, 0.13);
        ceramicClick(start + 0.134, 1620, 0.10);
        ceramicClick(start + 0.171, 1260, 0.07);
      });
    },
    playCheck() {
      emit((start) => {
        noise(start, 0.043, 0.16, 'bandpass', 840, 1.1);
        tone(start, 0.055, 0.11, 'sine', 390, 255);
        noise(start + 0.069, 0.038, 0.12, 'bandpass', 970, 1);
        tone(start + 0.069, 0.053, 0.085, 'sine', 450, 295);
      });
    },
    playFold() {
      emit((start) => {
        noise(start, 0.16, 0.15, 'lowpass', 1130, 0.5, 0.027);
        noise(start + 0.064, 0.08, 0.068, 'bandpass', 640, 0.75, 0.012);
      });
    },
    playWin() {
      emit((start) => {
        tone(start, 0.24, 0.072, 'triangle', 523.25);
        tone(start + 0.075, 0.24, 0.07, 'triangle', 659.25);
        tone(start + 0.15, 0.30, 0.065, 'triangle', 783.99);
        tone(start + 0.225, 0.39, 0.064, 'sine', 1046.50);
        tone(start + 0.225, 0.17, 0.018, 'sine', 2616.25);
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
