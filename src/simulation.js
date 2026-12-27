const SQRT3_HALF = Math.sqrt(3) / 2;
const TEMP_MIN = -25;
const TEMP_MAX = -1;
const HUMIDITY_MIN = 20;
const HUMIDITY_MAX = 100;
const STOP_MARGIN = 6;
const MAX_STEPS = 2200;
const HEX_DIRS = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 気温（-25℃〜-1℃）と水蒸気量（20%〜100%）から
 * Reiter系拡散・凍結モデルの物理パラメータを計算する。
 */
export function computeGrowthParams(temperature, humidity) {
  const t = clamp(temperature, TEMP_MIN, TEMP_MAX);
  const h = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX);
  const hNorm = (h - HUMIDITY_MIN) / (HUMIDITY_MAX - HUMIDITY_MIN); // 0..1

  // 気温帯ごとの特性（中谷ダイヤグラムに準拠）
  const dendritePeak = Math.exp(-Math.pow((t + 15.0) / 4.2, 2));
  const needlePeak = Math.exp(-Math.pow((t + 7.2) / 2.2, 2));
  const warmPlatePeak = Math.exp(-Math.pow((t + 2.2) / 2.3, 2));
  const coldPlatePeak = Math.exp(-Math.pow((t + 23.0) / 3.0, 2));

  // 背景水蒸気密度 beta: 高いほど枝分かれが豊かに速く育つ
  const baseBeta = 0.34 + hNorm * 0.50;
  const beta = clamp(
    baseBeta + dendritePeak * 0.05 - warmPlatePeak * 0.05 - coldPlatePeak * 0.03,
    0.31,
    0.92
  );

  // 拡散係数 halfAlpha (安定域 0.28..0.82)
  const halfAlpha = clamp(
    0.42 + dendritePeak * 0.34 + needlePeak * 0.14 - warmPlatePeak * 0.12 + hNorm * 0.08,
    0.28,
    0.82
  );

  // 付着・直接凍結量 gamma: 低いほど繊細な樹枝、高いほど満ちた板状
  const gamma = clamp(
    0.0006 +
      warmPlatePeak * 0.016 +
      coldPlatePeak * 0.011 +
      (1 - hNorm) * 0.0085 -
      dendritePeak * 0.0042 -
      needlePeak * 0.0038,
    0.00045,
    0.028
  );

  // 細星（-7℃前後）での主軸方向の伸びやすさ
  const axialBoost = needlePeak * (0.0045 + hNorm * 0.006);

  return { beta, halfAlpha, gamma, axialBoost };
}

/**
 * 1/12対称の六角格子（0 <= r <= q）を用いた雪の結晶成長エンジン。
 * 厳密な6回対称・鏡映対称を保ちつつ、スマホでも軽快に高解像度成長する。
 */
export class SnowCrystalSimulation {
  constructor(radius = 112) {
    this.radius = radius;
    this.stride = radius + 3;
    this.lookup = new Int32Array(this.stride * this.stride);
    this.lookup.fill(-1);

    const qs = [];
    const rs = [];
    const dists = [];
    const isBoundary = [];
    const axialFactor = [];

    for (let q = 0; q <= radius + 1; q++) {
      for (let r = 0; r <= q; r++) {
        const x = q + 0.5 * r;
        const y = SQRT3_HALF * r;
        const dist = Math.hypot(x, y);
        if (dist <= radius + 1.15) {
          const idx = qs.length;
          this.lookup[q * this.stride + r] = idx;
          qs.push(q);
          rs.push(r);
          dists.push(dist);
          isBoundary.push(dist >= radius - 0.6 ? 1 : 0);
          // 0°軸（r=0）に近いほど1.0、30°軸（r=q）に近いほど0.0
          const ratio = q === 0 ? 1 : 1 - r / q;
          axialFactor.push(Math.pow(ratio, 3));
        }
      }
    }

    this.cellCount = qs.length;
    this.qCoords = new Int16Array(qs);
    this.rCoords = new Int16Array(rs);
    this.dists = new Float32Array(dists);
    this.isBoundary = new Uint8Array(isBoundary);
    this.axialFactor = new Float32Array(axialFactor);

    // 各セルの6近傍インデックスを事前計算
    this.neighbors = new Int32Array(this.cellCount * 6);
    for (let i = 0; i < this.cellCount; i++) {
      const q = this.qCoords[i];
      const r = this.rCoords[i];
      const base = i * 6;
      for (let d = 0; d < 6; d++) {
        const nq = q + HEX_DIRS[d][0];
        const nr = r + HEX_DIRS[d][1];
        const ni = this.getCellIndex(nq, nr);
        this.neighbors[base + d] = ni === -1 ? i : ni;
      }
    }

    this.mass = new Float32Array(this.cellCount);
    this.massNext = new Float32Array(this.cellCount);
    this.u = new Float32Array(this.cellCount);
    this.receptive = new Uint8Array(this.cellCount);

    this.temperature = -15.0;
    this.humidity = 84;
    this.seed = 15084;
    this.stepCount = 0;
    this.maxFrozenRadius = 1;
    this.frozenCellCount = 1;
    this.isComplete = false;
    this.wasModifiedMidGrowth = false;

    this.reset({ temperature: this.temperature, humidity: this.humidity, seed: this.seed });
  }

  /**
   * 任意の六角軸座標 (q, r) をD6対称で1/12基本領域のセルインデックスへ変換
   */
  getCellIndex(q, r) {
    let x = q < 0 ? -q : q;
    let y = r < 0 ? -r : r;
    const s = q + r;
    let z = s < 0 ? -s : s;

    // 3値を降順（x >= y >= z）に並べ、基本領域座標 (y, z) を取り出す
    if (x < y) {
      const tmp = x;
      x = y;
      y = tmp;
    }
    if (y < z) {
      const tmp = y;
      y = z;
      z = tmp;
    }
    if (x < y) {
      const tmp = x;
      x = y;
      y = tmp;
    }

    if (y >= this.stride || z >= this.stride) return -1;
    return this.lookup[y * this.stride + z];
  }

  reset({ temperature = this.temperature, humidity = this.humidity, seed = this.seed } = {}) {
    this.temperature = clamp(temperature, TEMP_MIN, TEMP_MAX);
    this.humidity = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX);
    this.seed = seed;
    this.initialTemperature = this.temperature;
    this.initialHumidity = this.humidity;
    this.wasModifiedMidGrowth = false;

    const rng = mulberry32(seed);
    this.wavePhases = [
      rng() * Math.PI * 2,
      rng() * Math.PI * 2,
      rng() * Math.PI * 2,
    ];
    this.waveFreqs = [
      0.018 + rng() * 0.016,
      0.043 + rng() * 0.025,
      0.095 + rng() * 0.035,
    ];
    this.waveAmp = 0.022 + rng() * 0.025;

    const { beta } = computeGrowthParams(this.temperature, this.humidity);
    this.mass.fill(beta);
    this.mass[0] = 1.0; // 中心の氷の核

    this.stepCount = 0;
    this.maxFrozenRadius = 1.0;
    this.frozenCellCount = 1;
    this.isComplete = false;
  }

  setConditions({ temperature, humidity }) {
    let changed = false;
    if (typeof temperature === 'number' && temperature !== this.temperature) {
      this.temperature = clamp(temperature, TEMP_MIN, TEMP_MAX);
      changed = true;
    }
    if (typeof humidity === 'number' && humidity !== this.humidity) {
      this.humidity = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX);
      changed = true;
    }
    if (changed && this.stepCount > 10) {
      this.wasModifiedMidGrowth = true;
    }
  }

  step(iterations = 1) {
    for (let iter = 0; iter < iterations; iter++) {
      if (this.isComplete) return false;
      this.stepOnce();
    }
    return !this.isComplete;
  }

  stepOnce() {
    const n = this.cellCount;
    const mass = this.mass;
    const massNext = this.massNext;
    const u = this.u;
    const receptive = this.receptive;
    const neighbors = this.neighbors;
    const isBoundary = this.isBoundary;
    const dists = this.dists;
    const axialFactor = this.axialFactor;

    const params = computeGrowthParams(this.temperature, this.humidity);

    // シード由来の緩やかな雲のゆらぎ（6回対称を保ちつつ一期一会の模様を作る）
    const tStep = this.stepCount;
    const wave =
      Math.sin(tStep * this.waveFreqs[0] + this.wavePhases[0]) * 0.55 +
      Math.sin(tStep * this.waveFreqs[1] + this.wavePhases[1]) * 0.30 +
      Math.sin(tStep * this.waveFreqs[2] + this.wavePhases[2]) * 0.15;

    const betaTarget = clamp(params.beta + wave * this.waveAmp, 0.30, 0.94);
    const halfAlpha = params.halfAlpha;
    const baseGamma = params.gamma;
    const axialBoost = params.axialBoost;
    const relaxRate = 0.015;

    // 1. 凍結済み・隣接セル（receptive）と拡散する水蒸気（u）を分離
    for (let i = 0; i < n; i++) {
      if (isBoundary[i]) {
        receptive[i] = 0;
        u[i] = betaTarget;
        continue;
      }
      const m = mass[i];
      if (m >= 1.0) {
        receptive[i] = 1;
        u[i] = 0;
        continue;
      }
      const base = i * 6;
      if (
        mass[neighbors[base]] >= 1.0 ||
        mass[neighbors[base + 1]] >= 1.0 ||
        mass[neighbors[base + 2]] >= 1.0 ||
        mass[neighbors[base + 3]] >= 1.0 ||
        mass[neighbors[base + 4]] >= 1.0 ||
        mass[neighbors[base + 5]] >= 1.0
      ) {
        receptive[i] = 1;
        u[i] = 0;
      } else {
        receptive[i] = 0;
        u[i] = m;
      }
    }

    // 2. 拡散と凍結付着を更新
    let maxR = this.maxFrozenRadius;
    let frozenCount = 0;
    const stopRadius = this.radius - STOP_MARGIN;

    for (let i = 0; i < n; i++) {
      if (isBoundary[i]) {
        massNext[i] = betaTarget;
        continue;
      }

      const base = i * 6;
      const avgU =
        (u[neighbors[base]] +
          u[neighbors[base + 1]] +
          u[neighbors[base + 2]] +
          u[neighbors[base + 3]] +
          u[neighbors[base + 4]] +
          u[neighbors[base + 5]]) *
        (1 / 6);

      let nextVal;
      if (receptive[i]) {
        const cellGamma = baseGamma + axialBoost * axialFactor[i];
        nextVal = mass[i] + cellGamma + halfAlpha * avgU;
      } else {
        const diffused = u[i] + halfAlpha * (avgU - u[i]);
        // 成長途中の湿度変更が自然に浸透するよう穏やかに追従
        nextVal = diffused + (betaTarget - diffused) * relaxRate;
      }

      massNext[i] = nextVal;

      if (nextVal >= 1.0) {
        frozenCount++;
        const d = dists[i];
        if (d > maxR) maxR = d;
      }
    }

    // バッファ入れ替え
    this.mass = massNext;
    this.massNext = mass;
    this.stepCount++;
    this.maxFrozenRadius = maxR;
    this.frozenCellCount = frozenCount;

    // 観察フレームの余白を残して美しく完了
    if (maxR >= stopRadius || this.stepCount >= MAX_STEPS) {
      this.isComplete = true;
    }
  }

  getProgress() {
    const target = this.radius - STOP_MARGIN;
    return clamp(this.maxFrozenRadius / target, 0, 1);
  }
}
