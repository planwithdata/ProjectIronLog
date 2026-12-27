/**
 * audio-coach.js — Spoken and audible rest cues, routed to your headphones.
 *
 * What it does while a rest timer runs:
 *   - 30 s left   → chime + "Thirty seconds"
 *   - 10 s left   → chime + "Ten seconds. Get ready for <next>"
 *   - 3, 2, 1     → short ticks
 *   - 0           → a two-tone "go" + "Go. <exercise>, set <n>"
 *
 * All of it is synthesised on the device — Web Audio for tones and the Web
 * Speech API for the voice — so there is nothing to download, nothing to 404
 * offline, and the audio follows whatever output the phone is using (AirPods
 * included). Music keeps playing; iOS ducks it briefly under the cue.
 *
 * Phones are hostile to background audio, so three platform features are
 * layered in, each optional and each failing silently where unsupported:
 *
 *   1. Audio unlock. iOS refuses to start an AudioContext or speak until the
 *      page has seen a user gesture. The first tap anywhere unlocks both, and
 *      every set tick is a gesture anyway.
 *   2. Keep-alive (opt-in). While a workout is open, a near-silent looping
 *      audio element keeps the page's audio session active, which is what
 *      lets cues keep firing with the screen locked. It also puts a
 *      "Resting · 0:45" card on the lock screen via Media Session. Off by
 *      default because on iPhone it pauses your music app.
 *   3. Screen Wake Lock. Optionally keeps the screen on during a workout —
 *      the most reliable way to hear every cue.
 *
 * Settings live in the existing `settings` collection under `audio*` keys
 * with defaults applied on read, so older backups need no migration.
 */

import * as settingsService from './settings-service.js';

/* --- Settings ----------------------------------------------------------- */

export const AUDIO_DEFAULTS = {
  audioCues: true,          // master switch for rest cues
  audioVoice: true,         // spoken words (off = tones only)
  audioVolume: 0.9,         // 0..1, tones and voice
  audioCuePoints: [30, 10], // seconds-left marks that get a spoken cue
  audioCountdown: true,     // 3-2-1 ticks
  // Off by default: on iPhone a playing <audio> element takes the audio
  // session and pauses Spotify / Apple Music. Opt-in for people who train
  // without music and want cues with the screen locked.
  audioKeepAlive: false,    // background keep-alive + lock-screen card
  keepScreenOn: false,      // Screen Wake Lock during a workout
  audioVoiceName: '',       // preferred SpeechSynthesis voice, '' = default
};

export function getAudioSettings() {
  const stored = settingsService.getSettings() ?? {};
  const merged = { ...AUDIO_DEFAULTS };
  for (const key of Object.keys(AUDIO_DEFAULTS)) {
    if (stored[key] !== undefined && stored[key] !== null) merged[key] = stored[key];
  }
  // The legacy switch still silences everything, unless the new toggle has
  // been set explicitly since (the new one wins once touched).
  if (stored.restTimerSound === false && stored.audioCues === undefined) merged.audioCues = false;
  return merged;
}

/* --- Audio context & unlock -------------------------------------------- */

let ctx = null;
let unlocked = false;

/**
 * Safari's Audio Session API (16.4+). 'transient' asks the OS to duck other
 * audio under a cue rather than stop it, so your music carries on. Ignored
 * everywhere it is not supported.
 */
function setSessionType(type) {
  try {
    if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type;
  } catch { /* ignore */ }
}

function context() {
  if (!getAudioSettings().audioKeepAlive) setSessionType('transient');
  if (!ctx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/**
 * Prime audio and speech inside a user gesture. Safe to call repeatedly.
 * Installed once at boot as a capturing pointerdown listener.
 */
export function unlock() {
  try {
    const audio = context();
    if (audio && !unlocked) {
      // A one-sample silent buffer is the documented way to unlock iOS.
      const buffer = audio.createBuffer(1, 1, 22050);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.start(0);
    }
    if ('speechSynthesis' in window && !unlocked) {
      const primer = new SpeechSynthesisUtterance(' ');
      primer.volume = 0;
      window.speechSynthesis.speak(primer);
    }
    unlocked = true;
  } catch { /* best effort */ }
}

export function installUnlock() {
  const handler = () => unlock();
  window.addEventListener('pointerdown', handler, { capture: true, passive: true });
  window.addEventListener('keydown', handler, { capture: true, passive: true });
}

/* --- Tones -------------------------------------------------------------- */

/**
 * One enveloped tone. `at` is seconds from now.
 */
function tone(freq, { at = 0, dur = 0.18, type = 'sine', gain = 0.3 } = {}) {
  const audio = context();
  if (!audio) return;
  const volume = getAudioSettings().audioVolume;
  const t0 = audio.currentTime + at;
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * volume), t0 + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(audio.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
  return osc;
}

export const sounds = {
  /** Soft two-note chime: a heads-up. */
  chime() { tone(660, { dur: 0.16 }); tone(990, { at: 0.12, dur: 0.22 }); },
  /** Countdown tick. */
  tick() { tone(1046, { dur: 0.09, type: 'triangle', gain: 0.35 }); },
  /** Rest over: rising triad. */
  go() {
    tone(784, { dur: 0.14, gain: 0.35 });
    tone(988, { at: 0.13, dur: 0.14, gain: 0.35 });
    tone(1319, { at: 0.26, dur: 0.34, gain: 0.4 });
  },
  /** Set logged: tiny confirmation blip. */
  blip() { tone(1480, { dur: 0.06, type: 'triangle', gain: 0.18 }); },
  /** Workout complete fanfare. */
  done() {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, { at: i * 0.11, dur: 0.22, gain: 0.32 }));
  },
};

/* --- Voice -------------------------------------------------------------- */

let cachedVoice = null;

function pickVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const wanted = getAudioSettings().audioVoiceName;
  if (wanted) {
    const exact = voices.find((voice) => voice.name === wanted);
    if (exact) return exact;
  }
  if (cachedVoice && voices.includes(cachedVoice)) return cachedVoice;
  // Prefer a natural-sounding local English voice.
  const english = voices.filter((voice) => /^en(-|_|$)/i.test(voice.lang));
  cachedVoice = english.find((voice) => /enhanced|premium|natural|neural/i.test(voice.name))
    ?? english.find((voice) => voice.localService)
    ?? english[0]
    ?? voices[0];
  return cachedVoice;
}

export function listVoices() {
  if (!('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices()
    .filter((voice) => /^en(-|_|$)/i.test(voice.lang))
    .map((voice) => ({ name: voice.name, lang: voice.lang }));
}

export function speak(text, { delayMs = 0 } = {}) {
  const settings = getAudioSettings();
  if (!settings.audioVoice || !('speechSynthesis' in window) || !text) return;
  const run = () => {
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = pickVoice();
      if (voice) utterance.voice = voice;
      utterance.rate = 1.05;
      utterance.pitch = 1;
      utterance.volume = settings.audioVolume;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } catch { /* ignore */ }
  };
  if (delayMs) setTimeout(run, delayMs); else run();
}

/* --- Rest cue scheduling -------------------------------------------------
   rest-timer.js calls `onRestTick(state)` on every repaint. Cues fire on the
   *crossing* of each mark, so a tab that was frozen for 20 seconds and wakes
   at 7 s left speaks "ten seconds" late rather than never — but only once.
   ====================================================================== */

let fired = new Set();
let currentEndsAt = null;
let nextUp = null; // { name, setNumber }

/** Tell the coach what comes after this rest, for the spoken "go" cue. */
export function setNextUp(info) {
  nextUp = info ?? null;
}

export function getNextUp() {
  return nextUp;
}

/*
 * Tones are scheduled ahead on the audio clock, not fired from the repaint
 * tick: a throttled tab (screen off, app switcher) still plays them on time
 * as long as the audio context is running. Words cannot be scheduled that
 * way, so the voice rides the tick. If the audio clock and the wall clock
 * drift apart (iOS suspends the context while locked), the remaining tones
 * are cancelled and re-laid against the wall clock.
 */
let scheduled = [];
let anchor = null; // { wall, ctx }

function cancelScheduled() {
  for (const osc of scheduled) { try { osc.stop(); } catch { /* already stopped */ } }
  scheduled = [];
  anchor = null;
}

function scheduleTones(remaining, total) {
  cancelScheduled();
  const settings = getAudioSettings();
  if (!settings.audioCues) return;
  const audio = context();
  if (!audio) return;
  anchor = { wall: Date.now(), ctx: audio.currentTime };
  const push = (nodes) => { for (const node of nodes) if (node) scheduled.push(node); };
  const at = (secondsLeft) => remaining - secondsLeft;

  for (const mark of settings.audioCuePoints ?? []) {
    if (mark >= total || at(mark) < 0.05) continue;
    push([tone(660, { at: at(mark), dur: 0.16 }), tone(990, { at: at(mark) + 0.12, dur: 0.22 })]);
  }
  if (settings.audioCountdown) {
    for (const n of [3, 2, 1]) {
      if (at(n) < 0.05) continue;
      push([tone(1046, { at: at(n), dur: 0.09, type: 'triangle', gain: 0.35 })]);
    }
  }
  if (remaining > 0.05) {
    push([
      tone(784, { at: remaining, dur: 0.14, gain: 0.35 }),
      tone(988, { at: remaining + 0.13, dur: 0.14, gain: 0.35 }),
      tone(1319, { at: remaining + 0.26, dur: 0.34, gain: 0.4 }),
    ]);
  }
}

function drifted() {
  if (!anchor || !ctx) return false;
  const expected = anchor.ctx + (Date.now() - anchor.wall) / 1000;
  return Math.abs(ctx.currentTime - expected) > 0.6;
}

export function onRestStart(state) {
  fired = new Set();
  currentEndsAt = state?.endsAt ?? null;
  const settings = getAudioSettings();
  if (settings.audioCues && settings.audioKeepAlive) startKeepAlive();
  if (state?.running) scheduleTones(state.remaining, state.total);
  updateMediaSession(state);
}

export function onRestTick(state) {
  if (!state?.running) return;
  if (state.endsAt && state.endsAt !== currentEndsAt) {
    // Extended (+30 s): re-arm marks that are in the future again.
    currentEndsAt = state.endsAt;
    for (const mark of [...fired]) if (typeof mark === 'number' && mark < state.remaining) fired.delete(mark);
    scheduleTones(state.remaining, state.total);
  } else if (drifted()) {
    scheduleTones(state.remaining, state.total);
  }
  updateMediaSession(state);

  const settings = getAudioSettings();
  if (!settings.audioCues) return;
  const left = state.remaining;

  for (const mark of settings.audioCuePoints ?? []) {
    if (mark >= state.total) continue; // a 30 s mark on a 30 s rest is noise
    if (left <= mark && left > mark - 4 && !fired.has(mark)) {
      fired.add(mark);
      const words = mark >= 60 ? `${Math.round(mark / 60)} minute${mark >= 120 ? 's' : ''} left`
        : `${numberWord(mark)} seconds`;
      const tail = mark <= 10 && nextUp?.name ? `. Get ready: ${nextUp.name}` : '';
      speak(words + tail, { delayMs: 380 });
    }
  }
}

export function onRestDone() {
  const settings = getAudioSettings();
  anchor = null;
  scheduled = [];
  if (!settings.audioCues) return;
  const phrase = nextUp?.name
    ? `Go. ${nextUp.name}${nextUp.setNumber ? `, set ${nextUp.setNumber}` : ''}`
    : 'Rest over. Go.';
  speak(phrase, { delayMs: 520 });
  updateMediaSession(null);
}

export function onRestStop() {
  fired = new Set();
  currentEndsAt = null;
  cancelScheduled();
  updateMediaSession(null);
}

/** Play the full sequence quickly, for the Settings "Test" button. */
export function test() {
  unlock();
  sounds.chime();
  speak('Thirty seconds', { delayMs: 380 });
  setTimeout(() => { sounds.chime(); speak('Ten seconds. Get ready', { delayMs: 380 }); }, 2200);
  setTimeout(() => sounds.tick(), 4600);
  setTimeout(() => sounds.tick(), 5600);
  setTimeout(() => sounds.tick(), 6600);
  setTimeout(() => { sounds.go(); speak('Go. Next set', { delayMs: 520 }); }, 7600);
}

function numberWord(n) {
  const words = { 5: 'Five', 10: 'Ten', 15: 'Fifteen', 20: 'Twenty', 30: 'Thirty', 45: 'Forty-five', 60: 'Sixty', 90: 'Ninety' };
  return words[n] ?? String(n);
}

/* --- Keep-alive & lock screen ------------------------------------------ */

let keepAlive = null;

/** A 1-second, near-silent WAV, generated once (no asset to cache). */
function silentWavUrl() {
  const rate = 8000;
  const samples = rate;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples * 2, true);
  // Inaudible dither rather than digital zero: some platforms treat pure
  // silence as "not playing" and suspend the session anyway.
  for (let i = 0; i < samples; i += 1) view.setInt16(44 + i * 2, (i % 2 ? 1 : -1), true);
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

export function startKeepAlive() {
  try {
    setSessionType('playback');
    if (!keepAlive) {
      keepAlive = new Audio(silentWavUrl());
      keepAlive.loop = true;
      keepAlive.volume = 0.01;
      keepAlive.setAttribute('playsinline', '');
    }
    if (keepAlive.paused) keepAlive.play().catch(() => {});
  } catch { /* ignore */ }
}

export function stopKeepAlive() {
  try { keepAlive?.pause(); } catch { /* ignore */ }
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; } catch { /* ignore */ }
  }
}

function updateMediaSession(state) {
  if (!('mediaSession' in navigator) || !keepAlive || keepAlive.paused) return;
  try {
    const title = state?.running
      ? `Resting · ${clock(state.remaining)}`
      : (nextUp?.name ? `Up next · ${nextUp.name}` : 'Workout in progress');
    const current = navigator.mediaSession.metadata;
    if (current && current.title === title) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: state?.label ? `IronLog · ${state.label}` : 'IronLog',
      album: 'Workout',
      artwork: [{ src: './icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
    navigator.mediaSession.playbackState = 'playing';
  } catch { /* ignore */ }
}

function clock(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* --- Screen wake lock --------------------------------------------------- */

let wakeLock = null;
let wantWake = false;

export async function holdScreen(on) {
  wantWake = Boolean(on);
  try {
    if (wantWake && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener?.('release', () => { wakeLock = null; });
    } else if (!wantWake && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { wakeLock = null; }
}

// A wake lock is dropped whenever the page is hidden; take it back on return.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && wantWake && !wakeLock) holdScreen(true);
  });
}

/** Called when a workout opens / closes. */
export function workoutOpened() {
  const settings = getAudioSettings();
  if (settings.keepScreenOn) holdScreen(true);
  if (settings.audioCues && settings.audioKeepAlive) startKeepAlive();
}

export function workoutClosed() {
  holdScreen(false);
  stopKeepAlive();
  nextUp = null;
}

export function isSupported() {
  return {
    audio: Boolean(window.AudioContext || window.webkitAudioContext),
    voice: 'speechSynthesis' in window,
    wakeLock: 'wakeLock' in navigator,
    mediaSession: 'mediaSession' in navigator,
  };
}
