export const SOUND_STORAGE_KEY = 'snow_crystal_atelier_sound_v1';
export const DEFAULT_VOLUME = 45;
export const MIN_VOLUME = 5;
export const MAX_VOLUME = 100;

const SOUND_UNAVAILABLE_MSG = 'この環境ではサウンドを再生できません';

// 耳に優しいDメジャー・ペンタトニック系の透き通った音階（D5〜D7）
const ICE_SCALE_HZ = [
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.0, // A5
  987.77, // B5
  1174.66, // D6
  1318.51, // E6
  1479.98, // F#6
  1760.0, // A6
  1975.53, // B6
  2349.32, // D7
];

// ステップごとに隣接音へ穏やかに揺らすオフセット列
const STEP_PATTERN = [0, 2, 1, 3, 1, 2, 0, 4];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function sanitizeSoundVolume(value) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return DEFAULT_VOLUME;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_VOLUME;
  return Math.round(clamp(num, MIN_VOLUME, MAX_VOLUME));
}

export function computeCrystalChimeFreq(temperature = -15, humidity = 75, stepIndex = 0) {
  const safeT = Number.isFinite(temperature) ? clamp(temperature, -25, -1) : -15;
  const safeH = Number.isFinite(humidity) ? clamp(humidity, 20, 100) : 75;
  const safeStep = Number.isFinite(stepIndex) ? Math.abs(Math.floor(stepIndex)) : 0;

  // 気温が低いほど澄んだ高音寄り（-1℃ -> 0.0, -25℃ -> 1.0）
  const coldness = (-1 - safeT) / 24;
  // 水蒸気量が多いほど少しだけ上側へ開く
  const humBias = (safeH - 20) / 80;
  const baseIdx = Math.round(coldness * 5.2 + humBias * 1.1);
  const patternOffset = STEP_PATTERN[safeStep % STEP_PATTERN.length];
  const idx = clamp(baseIdx + patternOffset, 0, ICE_SCALE_HZ.length - 1);
  return ICE_SCALE_HZ[idx];
}

function getDefaultAudioContextFactory() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  return () => new Ctor();
}

function getDefaultStorage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function volumeToMasterGain(volume) {
  const norm = clamp(volume, MIN_VOLUME, MAX_VOLUME) / MAX_VOLUME;
  // 控えめな聴感カーブ（最大でも耳に刺さらない上品な音量上限）
  return 0.02 + Math.pow(norm, 1.55) * 0.42;
}

export class IceSoundEngine {
  constructor(options = {}) {
    this.storage = options.storage !== undefined ? options.storage : getDefaultStorage();
    this.audioContextFactory =
      options.audioContextFactory !== undefined
        ? options.audioContextFactory
        : getDefaultAudioContextFactory();
    this.now =
      typeof options.now === 'function'
        ? options.now
        : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    this.isEnabled = false;
    this.isEnabling = false;
    this.isSuspendedByHidden = false;
    this.needsUserGestureResume = false;
    this.volume = this.loadVolume();

    this.ctx = null;
    this.masterGain = null;
    this.ambientGain = null;
    this.ambientReady = false;
    this.suspendTimer = null;

    this.opToken = 0;
    this.lastChimeAt = 0;
    this.nextChimeDelayMs = 900;
    this.chimeStep = 0;
  }

  isSupported() {
    return typeof this.audioContextFactory === 'function';
  }

  loadVolume() {
    if (!this.storage) return DEFAULT_VOLUME;
    try {
      const raw = this.storage.getItem(SOUND_STORAGE_KEY);
      if (!raw) return DEFAULT_VOLUME;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return DEFAULT_VOLUME;
      return sanitizeSoundVolume(parsed.volume);
    } catch {
      return DEFAULT_VOLUME;
    }
  }

  saveVolume(volume) {
    if (!this.storage) return false;
    try {
      this.storage.setItem(SOUND_STORAGE_KEY, JSON.stringify({ volume }));
      return true;
    } catch {
      return false;
    }
  }

  setVolume(rawVolume) {
    const next = sanitizeSoundVolume(rawVolume);
    this.volume = next;
    this.saveVolume(next);
    if (this.isEnabled && !this.isSuspendedByHidden && this.ctx && this.masterGain) {
      this.rampParam(this.masterGain.gain, volumeToMasterGain(this.volume), 0.08);
    }
    return next;
  }

  syncVolumeFromStorage() {
    const next = this.loadVolume();
    this.volume = next;
    if (this.isEnabled && !this.isSuspendedByHidden && this.ctx && this.masterGain) {
      this.rampParam(this.masterGain.gain, volumeToMasterGain(this.volume), 0.08);
    }
    return next;
  }

  resetGrowthChimeCooldown(delayMs = 900) {
    this.lastChimeAt = this.now();
    this.nextChimeDelayMs = Math.max(250, delayMs);
  }

  clearSuspendTimer() {
    if (this.suspendTimer !== null) {
      clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  rampParam(param, targetValue, durationSec) {
    if (!param || !this.ctx) return;
    const t = this.ctx.currentTime;
    const safeTarget = Math.max(0.0001, targetValue);
    try {
      if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(t);
      } else {
        // cancelScheduledValues の前に現在値を控えて、ドラッグ中の巻き戻りを防ぐ
        const current = Number.isFinite(param.value) ? Math.max(0.0001, param.value) : 0.0001;
        if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(t);
        }
        if (typeof param.setValueAtTime === 'function') {
          param.setValueAtTime(current, t);
        }
      }
      if (typeof param.linearRampToValueAtTime === 'function') {
        param.linearRampToValueAtTime(safeTarget, t + Math.max(0.01, durationSec));
      } else {
        param.value = safeTarget;
      }
    } catch {
      try {
        param.value = safeTarget;
      } catch {
        // noop
      }
    }
  }

  ensureAudioGraph() {
    if (this.ctx && this.ctx.state !== 'closed') return true;
    if (this.ctx && this.ctx.state === 'closed') {
      this.ctx = null;
      this.masterGain = null;
      this.ambientGain = null;
      this.ambientReady = false;
    }
    if (!this.isSupported()) return false;
    try {
      const ctx = this.audioContextFactory();
      if (!ctx || typeof ctx.createGain !== 'function') return false;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.0001;
      masterGain.connect(ctx.destination);

      const ambientGain = ctx.createGain();
      ambientGain.gain.value = 0.0001;
      ambientGain.connect(masterGain);

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.ambientGain = ambientGain;
      this.buildWinterAmbient(ctx, ambientGain);
      return true;
    } catch {
      this.ctx = null;
      this.masterGain = null;
      this.ambientGain = null;
      return false;
    }
  }

  buildWinterAmbient(ctx, ambientGain) {
    if (this.ambientReady) return;
    this.ambientReady = true;

    // 1) ごく静かな冬の空気音（柔らかいピンク寄りノイズを帯域制限してループ）
    if (
      typeof ctx.createBuffer === 'function' &&
      typeof ctx.createBufferSource === 'function' &&
      typeof ctx.createBiquadFilter === 'function'
    ) {
      try {
        const sampleRate = ctx.sampleRate || 44100;
        const length = Math.max(1024, Math.floor(sampleRate * 3));
        const buffer = ctx.createBuffer(1, length, sampleRate);
        const data = buffer.getChannelData(0);
        // 決定的な軽量疑似乱数＋1次ローパスで耳障りな高域を抑える
        let seed = 13579;
        let b0 = 0;
        let b1 = 0;
        for (let i = 0; i < length; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const white = (seed / 0xffffffff) * 2 - 1;
          b0 = 0.992 * b0 + white * 0.06;
          b1 = 0.96 * b1 + b0 * 0.14;
          data[i] = b1;
        }
        // ループ継ぎ目のプチ音・二重再生を防ぐため、fadeLen分の続きを生成して先頭へ滑らかに重ねる
        const fadeLen = Math.min(2048, Math.floor(length / 8));
        for (let i = 0; i < fadeLen; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const white = (seed / 0xffffffff) * 2 - 1;
          b0 = 0.992 * b0 + white * 0.06;
          b1 = 0.96 * b1 + b0 * 0.14;
          const w = i / fadeLen;
          data[i] = data[i] * w + b1 * (1 - w);
        }

        const noiseSource = ctx.createBufferSource();
        noiseSource.buffer = buffer;
        noiseSource.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 540;
        filter.Q.value = 0.65;

        const noiseGain = ctx.createGain();
        noiseGain.gain.value = 0.11;

        noiseSource.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(ambientGain);
        noiseSource.start();
      } catch {
        // ノイズ生成非対応環境でもチャイムだけで動作継続
      }
    }

    // 2) 凍った空気の奥行きを添える超微音のガラス倍音パッド（D4 + A4）
    if (typeof ctx.createOscillator === 'function') {
      try {
        const padNotes = [
          { freq: 293.66, gain: 0.018 }, // D4
          { freq: 440.0, gain: 0.012 }, // A4
        ];
        for (const note of padNotes) {
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.value = note.freq;
          const g = ctx.createGain();
          g.gain.value = note.gain;
          osc.connect(g);
          g.connect(ambientGain);
          osc.start();
        }
      } catch {
        // noop
      }
    }
  }

  async suspendContextSafe() {
    if (!this.ctx || this.ctx.state !== 'running' || typeof this.ctx.suspend !== 'function') {
      return;
    }
    try {
      await this.ctx.suspend();
    } catch {
      // noop
    }
  }

  fadeInAudio(masterSec, ambientSec) {
    this.rampParam(this.masterGain.gain, volumeToMasterGain(this.volume), masterSec);
    this.rampParam(this.ambientGain.gain, 1.0, ambientSec);
  }

  schedulePartial(freq, t0, attackSec, durationSec, peakGain) {
    const tEnd = t0 + durationSec;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(Math.max(0.0005, peakGain), t0 + attackSec);
    gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);
    gain.connect(this.masterGain);

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    osc.connect(gain);
    osc.onended = () => {
      try {
        gain.disconnect();
      } catch {
        // noop
      }
    };
    osc.start(t0);
    osc.stop(tEnd + 0.04);
  }

  async enable() {
    if (!this.ensureAudioGraph()) {
      this.isEnabled = false;
      this.isEnabling = false;
      return { ok: false, reason: SOUND_UNAVAILABLE_MSG };
    }

    this.clearSuspendTimer();
    const token = ++this.opToken;
    this.isEnabled = true;
    this.isEnabling = true;
    this.isSuspendedByHidden = false;
    this.needsUserGestureResume = false;

    try {
      if (this.ctx.state !== 'running' && typeof this.ctx.resume === 'function') {
        await this.ctx.resume();
      }
    } catch {
      if (token !== this.opToken) {
        return { ok: true, cancelled: true };
      }
      this.isEnabled = false;
      this.isEnabling = false;
      return { ok: false, reason: SOUND_UNAVAILABLE_MSG };
    }

    if (token === this.opToken) {
      this.isEnabling = false;
    }

    // 非同期resume完了時にすでにOFFや裏タブへ切り替わっていたら鳴らさない（最新ONは止めない）
    if (token !== this.opToken || !this.isEnabled || this.isSuspendedByHidden) {
      if (!this.isEnabled || this.isSuspendedByHidden) {
        await this.suspendContextSafe();
      }
      return { ok: true, cancelled: true };
    }

    if (this.ctx.state && this.ctx.state !== 'running') {
      this.isEnabled = false;
      return { ok: false, reason: SOUND_UNAVAILABLE_MSG };
    }

    this.fadeInAudio(0.12, 1.15);
    this.playTone({
      freq: 1174.66, // D6: オン確認の澄んだ1音
      delaySec: 0.01,
      durationSec: 1.25,
      peakGain: 0.18,
      shimmerAmount: 0.35,
    });
    this.resetGrowthChimeCooldown(1250);
    return { ok: true };
  }

  disable() {
    const token = ++this.opToken;
    this.clearSuspendTimer();
    this.isEnabled = false;
    this.isEnabling = false;
    this.isSuspendedByHidden = false;
    this.needsUserGestureResume = false;

    if (!this.ctx || !this.masterGain) return;
    this.rampParam(this.ambientGain.gain, 0.0001, 0.18);
    this.rampParam(this.masterGain.gain, 0.0001, 0.22);

    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = null;
      if (token !== this.opToken || this.isEnabled) return;
      this.suspendContextSafe();
    }, 260);
  }

  async handleVisibilityChange(hidden) {
    if (hidden) {
      this.isSuspendedByHidden = true;
      this.isEnabling = false;
      this.clearSuspendTimer();
      ++this.opToken;
      if (!this.ctx) return;
      if (this.masterGain) {
        this.rampParam(this.masterGain.gain, 0.0001, 0.1);
      }
      await this.suspendContextSafe();
      return;
    }

    this.isSuspendedByHidden = false;
    if (!this.isEnabled) return;
    if (!this.ensureAudioGraph()) return;
    const token = ++this.opToken;
    this.clearSuspendTimer();
    if (this.ctx.state && this.ctx.state !== 'running') {
      // 非ユーザー操作のresumeが保留されても次のタップで必ず復帰できるよう先にフラグを立てる
      this.needsUserGestureResume = true;
    }

    try {
      if (this.ctx.state !== 'running' && typeof this.ctx.resume === 'function') {
        await this.ctx.resume();
      }
    } catch {
      if (token === this.opToken && this.isEnabled) {
        this.needsUserGestureResume = true;
      }
      return;
    }

    if (token !== this.opToken || !this.isEnabled || this.isSuspendedByHidden) return;
    if (this.ctx.state && this.ctx.state !== 'running') {
      this.needsUserGestureResume = true;
      return;
    }

    this.needsUserGestureResume = false;
    this.fadeInAudio(0.35, 0.5);
  }

  async resumeFromUserGesture() {
    if (!this.isEnabled || this.isSuspendedByHidden || this.isEnabling) {
      return false;
    }
    if (this.ctx && this.ctx.state === 'closed') {
      if (!this.ensureAudioGraph()) return false;
      this.needsUserGestureResume = true;
    }
    if (!this.ctx) return false;
    const isNotRunning = Boolean(this.ctx.state && this.ctx.state !== 'running');
    if (!this.needsUserGestureResume && !isNotRunning) {
      return false;
    }
    const token = ++this.opToken;
    try {
      if (this.ctx.state !== 'running' && typeof this.ctx.resume === 'function') {
        await this.ctx.resume();
      }
    } catch {
      return false;
    }
    if (token !== this.opToken || !this.isEnabled || this.isSuspendedByHidden) return false;
    if (this.ctx.state && this.ctx.state !== 'running') return false;

    this.needsUserGestureResume = false;
    this.fadeInAudio(0.25, 0.4);
    return true;
  }

  canEmitChime() {
    return (
      this.isEnabled &&
      !this.isSuspendedByHidden &&
      Boolean(this.ctx) &&
      (!this.ctx.state || this.ctx.state === 'running')
    );
  }

  playTone({ freq, delaySec = 0, durationSec = 1.5, peakGain = 0.16, shimmerAmount = 0.3 }) {
    if (!this.canEmitChime() || typeof this.ctx.createOscillator !== 'function') return false;
    try {
      const t0 = this.ctx.currentTime + Math.max(0, delaySec);
      const safeDuration = Math.max(0.25, durationSec);
      // 基音＋ガラス・氷のきらめき倍音（水蒸気量が高いほどほのかに華やぐ）
      this.schedulePartial(freq, t0, 0.016, safeDuration, Math.max(0.001, peakGain));
      this.schedulePartial(
        freq * 2.004,
        t0,
        0.012,
        safeDuration * 0.58,
        peakGain * (0.12 + shimmerAmount * 0.22)
      );
      return true;
    } catch {
      return false;
    }
  }

  maybePlayGrowthChime({ temperature = -15, humidity = 75, progress = 0 } = {}) {
    if (!this.canEmitChime()) return false;
    const now = this.now();
    if (now - this.lastChimeAt < this.nextChimeDelayMs) {
      return false;
    }

    const safeH = Number.isFinite(humidity) ? clamp(humidity, 20, 100) : 75;
    const humNorm = (safeH - 20) / 80;
    const freq = computeCrystalChimeFreq(temperature, safeH, this.chimeStep);
    // 成長が進むほど少しだけ余韻が豊かになる
    const prog = Number.isFinite(progress) ? clamp(progress, 0, 1) : 0;

    const played = this.playTone({
      freq,
      delaySec: 0,
      durationSec: 1.35 + prog * 0.45,
      peakGain: 0.12 + prog * 0.03,
      shimmerAmount: 0.18 + humNorm * 0.65,
    });

    if (played) {
      this.chimeStep += 1;
      this.lastChimeAt = now;
      // 1.35〜2.15秒の間隔でゆったりと不規則に響かせる
      const rhythmJitter = ((this.chimeStep * 37) % 10) / 10;
      this.nextChimeDelayMs = Math.round(1350 + (1 - humNorm) * 450 + rhythmJitter * 350);
    }
    return played;
  }

  playCompleteChime({ temperature = -15, humidity = 75, isNewStamp = false } = {}) {
    if (!this.canEmitChime()) return false;
    const safeH = Number.isFinite(humidity) ? clamp(humidity, 20, 100) : 75;
    const shimmer = 0.35 + ((safeH - 20) / 80) * 0.45;
    // 気温帯に応じて完成和音の基準高さを少し変える（-16℃以下は澄んだ高音寄り）
    const coldShift = Number.isFinite(temperature) && temperature <= -16 ? 2 : 0;
    const chordIndices = isNewStamp
      ? [0 + coldShift, 2 + coldShift, 5 + coldShift, 7 + coldShift]
      : [0 + coldShift, 2 + coldShift, 5 + coldShift];

    let emitted = false;
    chordIndices.forEach((rawIdx, i) => {
      const idx = clamp(rawIdx, 0, ICE_SCALE_HZ.length - 1);
      const isHighlight = isNewStamp && i === chordIndices.length - 1;
      const ok = this.playTone({
        freq: ICE_SCALE_HZ[idx],
        delaySec: i * 0.115 + (isHighlight ? 0.03 : 0),
        durationSec: isHighlight ? 2.4 : 2.1,
        peakGain: isHighlight ? 0.14 : 0.16,
        shimmerAmount: isHighlight ? 0.85 : shimmer,
      });
      if (ok) emitted = true;
    });

    this.resetGrowthChimeCooldown(1800);
    return emitted;
  }
}
