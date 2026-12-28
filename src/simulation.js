import { getAutoDriftMode } from './presets.js?v=20261228-38';

const SQRT3_HALF = Math.sqrt(3) / 2;
const TEMP_MIN = -25;
const TEMP_MAX = -1;
const DEFAULT_TEMP = -14.5;
const HUMIDITY_MIN = 20;
const HUMIDITY_MAX = 100;
const DEFAULT_HUMIDITY = 76;
const DEFAULT_SEED = 14576;
const EARLY_CHANGE_STEP_LIMIT = 10;
const STOP_MARGIN = 7;
const MAX_STEPS = 4200;
const MAX_INCOMPLETE_PROGRESS = 0.994;
const HEX_DIRS = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

function clamp(v, min, max, fallback = min) {
  if (!Number.isFinite(v)) return fallback;
  return v < min ? min : v > max ? max : v;
}

function sumNeighbors(arr, neighbors, base) {
  return (
    arr[neighbors[base]] +
    arr[neighbors[base + 1]] +
    arr[neighbors[base + 2]] +
    arr[neighbors[base + 3]] +
    arr[neighbors[base + 4]] +
    arr[neighbors[base + 5]]
  );
}

function normalizeConditionHistory(history) {
  if (!Array.isArray(history)) return [];
  const valid = [];
  for (const entry of history) {
    if (!entry || typeof entry !== 'object') continue;
    const step = Number(entry.step);
    const temperature = Number(entry.temperature);
    const humidity = Number(entry.humidity);
    if (!Number.isFinite(step) || step < 0) continue;
    if (!Number.isFinite(temperature) || !Number.isFinite(humidity)) continue;
    valid.push({
      step: Math.floor(step),
      temperature: clamp(temperature, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP),
      humidity: clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY),
    });
  }
  valid.sort((a, b) => a.step - b.step);
  return valid;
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

function quantizeTemperature(t) {
  return clamp(Math.round(t * 2) / 2, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP);
}

function quantizeHumidity(h) {
  return clamp(Math.round(h), HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY);
}

export function buildWanderWaypoints(startTemp, startHumidity, seed, startProgress = 0) {
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const p0 = clamp(startProgress, 0, 0.96, 0);
  const span = Math.max(0.04, 1 - p0);
  const t0 = quantizeTemperature(startTemp);
  const h0 = quantizeHumidity(startHumidity);

  const waypoints = [{ progress: p0, temperature: t0, humidity: h0 }];
  const ratios = [0.34, 0.68, 1.0];
  let prevT = t0;
  let prevH = h0;

  for (const ratio of ratios) {
    let nextT = prevT;
    let nextH = prevH;
    // 変化が小さすぎて見た目が単調にならないよう、一定以上の移動距離を確保
    for (let attempt = 0; attempt < 8; attempt++) {
      const candT = quantizeTemperature(-23.5 + rng() * 21.0);
      const candH = quantizeHumidity(30 + rng() * 66);
      nextT = candT;
      nextH = candH;
      if (Math.abs(candT - prevT) >= 4.5 || Math.abs(candH - prevH) >= 18) {
        break;
      }
    }
    waypoints.push({
      progress: Math.min(1, p0 + span * ratio),
      temperature: nextT,
      humidity: nextH,
    });
    prevT = nextT;
    prevH = nextH;
  }

  return waypoints;
}

export function sampleAutoDriftPath(waypoints, progress) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return { temperature: DEFAULT_TEMP, humidity: DEFAULT_HUMIDITY };
  }
  const p = clamp(progress, 0, 1, 0);
  if (p <= waypoints[0].progress) {
    return {
      temperature: quantizeTemperature(waypoints[0].temperature),
      humidity: quantizeHumidity(waypoints[0].humidity),
    };
  }
  const last = waypoints[waypoints.length - 1];
  if (p >= last.progress) {
    return {
      temperature: quantizeTemperature(last.temperature),
      humidity: quantizeHumidity(last.humidity),
    };
  }

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (p >= a.progress && p <= b.progress) {
      const denom = Math.max(1e-6, b.progress - a.progress);
      const u = clamp((p - a.progress) / denom, 0, 1, 0);
      const ease = u * u * (3 - 2 * u);
      return {
        temperature: quantizeTemperature(a.temperature + (b.temperature - a.temperature) * ease),
        humidity: quantizeHumidity(a.humidity + (b.humidity - a.humidity) * ease),
      };
    }
  }

  return {
    temperature: quantizeTemperature(last.temperature),
    humidity: quantizeHumidity(last.humidity),
  };
}

/**
 * 気温（-25℃〜-1℃）と水蒸気量（20%〜100%）から
 * Gravner-Griffeath（2008）雪結晶成長モデルの物理パラメータを計算する。
 * 近傍氷セル数に応じた付着しきい値（beta / alpha / theta）と
 * 擬似液体境界層の凍結・再蒸発（kappa / mu / gamma）により、
 * 直線的な六角ファセット・鋭い60度副枝・内部の筋と年輪を自然に生成する。
 */
export function computeGrowthParams(temperature, humidity) {
  const t = clamp(temperature, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP);
  const h = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY);
  const hNorm = (h - HUMIDITY_MIN) / (HUMIDITY_MAX - HUMIDITY_MIN); // 0..1

  // 中谷ダイヤグラムに基づく気温帯特性
  const dendritePeak = Math.exp(-Math.pow((t + 15.2) / 3.8, 2)); // -15℃帯: 樹枝・羊歯
  const slenderPeak = Math.exp(-Math.pow((t + 7.5) / 2.4, 2));   // -7.5℃帯: 細星
  const warmPlatePeak = Math.exp(-Math.pow((t + 2.5) / 2.6, 2)); // -2.5℃帯: 宝石六角板
  const coldPlatePeak = Math.exp(-Math.pow((t + 22.5) / 3.5, 2));// -22.5℃帯: 低温複層星板

  // 背景水蒸気密度 rho
  const rho = clamp(
    0.58 + hNorm * 0.22 + dendritePeak * 0.04 + warmPlatePeak * 0.04 + coldPlatePeak * 0.03,
    0.56,
    0.85
  );

  // 1〜2近傍（平面・角）の付着しきい値 beta: 高いほど直線的な六角ファセットが際立つ
  const beta = clamp(
    1.98 -
      hNorm * 0.62 -
      dendritePeak * 0.14 -
      slenderPeak * 0.08 +
      warmPlatePeak * 0.14 +
      coldPlatePeak * 0.12,
    1.18,
    2.08
  );

  // 3近傍（くぼみ）の付着しきい値 alpha
  const alpha = clamp(
    0.018 + hNorm * 0.11 + dendritePeak * 0.035 + slenderPeak * 0.042 - warmPlatePeak * 0.025,
    0.012,
    0.19
  );

  // 3近傍の局所蒸気しきい値 theta: 高いほど板の内側が素早く埋まり、低いほど繊細な透かしが残る
  const theta = clamp(
    0.105 -
      hNorm * 0.075 -
      dendritePeak * 0.016 -
      slenderPeak * 0.016 +
      warmPlatePeak * 0.065 +
      coldPlatePeak * 0.030,
    0.014,
    0.18
  );

  // 直接凍結率 kappa: 板・扇状で高めると美しい内部年輪とリブが形成される
  const kappa = clamp(
    0.030 - hNorm * 0.024 + warmPlatePeak * 0.020 + coldPlatePeak * 0.012,
    0.0025,
    0.052
  );

  // 境界蒸発率 mu: 高いほど拡散の影が強調され、6本枝の谷間が深く削れる
  const mu = clamp(
    0.014 +
      hNorm * 0.036 +
      slenderPeak * 0.038 +
      dendritePeak * 0.014 -
      warmPlatePeak * 0.014 -
      coldPlatePeak * 0.008,
    0.004,
    0.088
  );

  // 結晶表面の微小再蒸発 gamma
  const gamma = clamp(0.00006 + (1 - hNorm) * 0.00014, 0.00004, 0.00024);

  return { rho, beta, alpha, theta, kappa, mu, gamma };
}

/**
 * 1/12対称の六角格子（0 <= r <= q）を用いた
 * Gravner-Griffeath（2008）方式の雪結晶成長エンジン。
 */
export class SnowCrystalSimulation {
  constructor(radius = 152) {
    this.radius = radius;
    this.stride = radius + 3;
    this.lookup = new Int32Array(this.stride * this.stride);
    this.lookup.fill(-1);

    const qs = [];
    const rs = [];
    const dists = [];
    const isBoundary = [];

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
        }
      }
    }

    this.cellCount = qs.length;
    this.qCoords = new Int16Array(qs);
    this.rCoords = new Int16Array(rs);
    this.dists = new Float32Array(dists);
    this.isBoundary = new Uint8Array(isBoundary);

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

    // Gravner-Griffeath 4状態場
    this.attached = new Uint8Array(this.cellCount);     // a: 凍結フラグ (0/1)
    this.frozenStep = new Int32Array(this.cellCount);   // 各セルが凍結したステップ（透明化・古い線の溶解用）
    this.neighborCount = new Uint8Array(this.cellCount);// 作業用: 隣接凍結数
    this.boundaryMass = new Float32Array(this.cellCount);// b: 境界擬似液体質量
    this.crystalMass = new Float32Array(this.cellCount); // c: 結晶氷質量（内部の筋・段差）
    this.vapor = new Float32Array(this.cellCount);       // d: 拡散水蒸気密度
    this.vaporNext = new Float32Array(this.cellCount);

    this.temperature = DEFAULT_TEMP;
    this.humidity = DEFAULT_HUMIDITY;
    this.seed = DEFAULT_SEED;
    this.stepCount = 0;
    this.maxFrozenRadius = 1;
    this.frozenCellCount = 1;
    this.isComplete = false;
    this.wasModifiedMidGrowth = false;
    this.wasAutoDrifted = false;
    this.autoDriftMode = 'off';
    this.autoDriftWaypoints = [];
    this.isAutoDriftSuspended = false;
    this.conditionHistory = [];
    this.replayQueue = [];
    this.replayIndex = 0;

    this.reset({ temperature: this.temperature, humidity: this.humidity, seed: this.seed });
  }

  /**
   * 結晶氷の質量配列（テスト・外部参照向けの互換エイリアス）
   */
  get mass() {
    return this.crystalMass;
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

  reset({
    temperature = this.temperature,
    humidity = this.humidity,
    seed = this.seed,
    conditionHistory = [],
    lockInitial = false,
    autoDriftMode = 'off',
    suspendAutoDrift = false,
  } = {}) {
    this.temperature = clamp(temperature, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP);
    this.humidity = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY);
    this.seed = Number.isFinite(seed) ? Math.floor(seed) : DEFAULT_SEED;
    this.initialTemperature = this.temperature;
    this.initialHumidity = this.humidity;
    this.lockInitial = Boolean(lockInitial);
    this.wasModifiedMidGrowth = false;
    this.wasAutoDrifted = false;
    this.conditionHistory = [];
    this.replayQueue = normalizeConditionHistory(conditionHistory);
    this.replayIndex = 0;

    const mode = getAutoDriftMode(autoDriftMode);
    this.autoDriftMode = mode.id;
    this.isAutoDriftSuspended =
      Boolean(suspendAutoDrift) || (this.replayQueue.length > 0 && mode.id !== 'off');
    this.autoDriftWaypoints =
      this.isAutoDriftSuspended || this.replayQueue.length > 0
        ? []
        : this.resolveAutoDriftWaypoints(mode, { seed: this.seed, startProgress: 0 });

    const rng = mulberry32(this.seed);
    this.wavePhases = [
      rng() * Math.PI * 2,
      rng() * Math.PI * 2,
      rng() * Math.PI * 2,
    ];
    this.waveFreqs = [
      0.0045 + rng() * 0.0045,
      0.011 + rng() * 0.008,
      0.025 + rng() * 0.014,
    ];
    this.waveAmp = 0.55 + rng() * 0.45;

    const { rho } = computeGrowthParams(this.temperature, this.humidity);
    this.attached.fill(0);
    this.frozenStep.fill(-1);
    this.boundaryMass.fill(0);
    this.crystalMass.fill(0);
    this.vapor.fill(rho);

    // 中心の氷の核
    this.attached[0] = 1;
    this.frozenStep[0] = 0;
    this.crystalMass[0] = 1.0;
    this.vapor[0] = 0;

    this.stepCount = 0;
    this.maxFrozenRadius = 1.0;
    this.frozenCellCount = 1;
    this.isComplete = false;
    this.lastSteppedTemperature = this.temperature;
    this.lastSteppedHumidity = this.humidity;
  }

  adjustFarFieldVapor(prevTemperature, prevHumidity) {
    const prevParams = computeGrowthParams(prevTemperature, prevHumidity);
    const nextParams = computeGrowthParams(this.temperature, this.humidity);
    const ratio = nextParams.rho / Math.max(0.1, prevParams.rho);
    const scale = 0.45 + 0.55 * ratio;
    const thresholdR = this.maxFrozenRadius + 5;
    const n = this.cellCount;
    const attached = this.attached;
    const dists = this.dists;
    const vapor = this.vapor;

    for (let i = 0; i < n; i++) {
      if (!attached[i] && dists[i] > thresholdR) {
        vapor[i] = clamp(vapor[i] * scale, 0.25, 0.92, nextParams.rho);
      }
    }
  }

  resolveAutoDriftWaypoints(mode, { seed, startProgress }) {
    if (mode.id === 'wander') {
      return buildWanderWaypoints(this.temperature, this.humidity, seed, startProgress);
    }
    if (Array.isArray(mode.waypoints)) {
      return mode.waypoints.map((w) => ({ ...w }));
    }
    return [];
  }

  hasActiveAutoDrift() {
    return (
      this.autoDriftMode !== 'off' &&
      !this.isAutoDriftSuspended &&
      this.replayQueue.length === 0 &&
      this.autoDriftWaypoints.length >= 2
    );
  }

  setAutoDriftMode(modeId) {
    const mode = getAutoDriftMode(modeId);
    this.autoDriftMode = mode.id;
    if (mode.id === 'off') {
      this.isAutoDriftSuspended = false;
      this.autoDriftWaypoints = [];
      this.replayQueue = [];
      this.replayIndex = 0;
      return;
    }
    if (this.replayQueue.length > 0 || this.isComplete) {
      this.isAutoDriftSuspended = this.replayQueue.length > 0;
      this.autoDriftWaypoints = [];
      return;
    }
    this.isAutoDriftSuspended = false;
    const derivedSeed = (this.seed ^ Math.imul(this.stepCount + 1, 2654435761)) >>> 0;
    this.autoDriftWaypoints = this.resolveAutoDriftWaypoints(mode, {
      seed: derivedSeed,
      startProgress: this.getProgress(),
    });
  }

  getAutoDriftPlan(samples = 24) {
    if (!this.hasActiveAutoDrift()) {
      return [];
    }
    const startP = this.autoDriftWaypoints[0].progress;
    const endP = this.autoDriftWaypoints[this.autoDriftWaypoints.length - 1].progress;
    const count = Math.max(2, Math.floor(samples));
    const plan = [];
    for (let i = 0; i <= count; i++) {
      const p = startP + ((endP - startP) * i) / count;
      plan.push(sampleAutoDriftPath(this.autoDriftWaypoints, p));
    }
    return plan;
  }

  setConditions({ temperature, humidity }, { fromReplay = false, fromAutoDrift = false } = {}) {
    if (this.isComplete) return;

    let changed = false;

    if (typeof temperature === 'number') {
      const nextT = clamp(temperature, TEMP_MIN, TEMP_MAX, this.temperature);
      if (nextT !== this.temperature) {
        this.temperature = nextT;
        changed = true;
      }
    }
    if (typeof humidity === 'number') {
      const nextH = clamp(humidity, HUMIDITY_MIN, HUMIDITY_MAX, this.humidity);
      if (nextH !== this.humidity) {
        this.humidity = nextH;
        changed = true;
      }
    }
    if (!changed) return;

    if (!fromReplay && !fromAutoDrift) {
      // ユーザーが手動変更した場合は自動リプレイ予定と今回の自動変化を解除
      this.replayQueue = [];
      this.replayIndex = 0;
      if (this.autoDriftMode !== 'off') {
        this.isAutoDriftSuspended = true;
        this.autoDriftWaypoints = [];
      }
    }

    if (
      !this.lockInitial &&
      this.stepCount <= EARLY_CHANGE_STEP_LIMIT &&
      !fromReplay &&
      !fromAutoDrift &&
      this.conditionHistory.length === 0
    ) {
      // 初期条件変更時は同じシードで水蒸気場ごと初期化し、図鑑再現との一致を保つ
      this.reset({
        temperature: this.temperature,
        humidity: this.humidity,
        seed: this.seed,
        autoDriftMode: this.autoDriftMode,
        suspendAutoDrift: this.isAutoDriftSuspended,
      });
      return;
    }

    this.wasModifiedMidGrowth = true;
    if (fromAutoDrift) {
      this.wasAutoDrifted = true;
    }
    const entry = {
      step: this.stepCount,
      temperature: this.temperature,
      humidity: this.humidity,
    };
    const last = this.conditionHistory[this.conditionHistory.length - 1];
    if (last && last.step === entry.step) {
      this.conditionHistory[this.conditionHistory.length - 1] = entry;
    } else {
      this.conditionHistory.push(entry);
    }
  }

  applyAutoDrift() {
    if (!this.hasActiveAutoDrift()) {
      return;
    }
    const target = sampleAutoDriftPath(this.autoDriftWaypoints, this.getProgress());
    if (target.temperature !== this.temperature || target.humidity !== this.humidity) {
      this.setConditions(target, { fromAutoDrift: true });
    }
  }

  applyPendingReplays() {
    while (
      this.replayIndex < this.replayQueue.length &&
      this.replayQueue[this.replayIndex].step <= this.stepCount
    ) {
      this.setConditions(this.replayQueue[this.replayIndex++], { fromReplay: true });
    }
  }

  computeStepParams() {
    const params = computeGrowthParams(this.temperature, this.humidity);
    // シード由来の緩やかな雲層のゆらぎ（6回対称を保ちつつ年輪や一期一会の個性を生む）
    const tStep = this.stepCount + 1;
    const wave =
      Math.sin(tStep * this.waveFreqs[0] + this.wavePhases[0]) * 0.55 +
      Math.sin(tStep * this.waveFreqs[1] + this.wavePhases[1]) * 0.30 +
      Math.sin(tStep * this.waveFreqs[2] + this.wavePhases[2]) * 0.15;

    return {
      ...params,
      rho: clamp(params.rho + wave * 0.045 * this.waveAmp, 0.50, 0.88, params.rho),
      beta: clamp(params.beta - wave * 0.11 * this.waveAmp, 1.12, 2.18, params.beta),
    };
  }

  step(iterations = 1) {
    for (let iter = 0; iter < iterations; iter++) {
      if (this.isComplete) return false;
      this.stepOnce();
    }
    return !this.isComplete;
  }

  syncFarFieldVaporIfChanged() {
    if (
      this.temperature === this.lastSteppedTemperature &&
      this.humidity === this.lastSteppedHumidity
    ) {
      return;
    }
    // 同一ステップ内の連続操作（一時停止中の往復ドラッグ等）は1回に集約して反映し、
    // 図鑑リプレイと完全に同じ結果になることを保証する
    if (this.stepCount > EARLY_CHANGE_STEP_LIMIT || this.conditionHistory.length > 0) {
      this.adjustFarFieldVapor(this.lastSteppedTemperature, this.lastSteppedHumidity);
    }
    this.lastSteppedTemperature = this.temperature;
    this.lastSteppedHumidity = this.humidity;
  }

  stepOnce() {
    this.applyPendingReplays();
    this.applyAutoDrift();
    this.syncFarFieldVaporIfChanged();

    const n = this.cellCount;
    const attached = this.attached;
    const frozenStep = this.frozenStep;
    const neighborCount = this.neighborCount;
    const boundaryMass = this.boundaryMass;
    const crystalMass = this.crystalMass;
    const vapor = this.vapor;
    const vaporNext = this.vaporNext;
    const neighbors = this.neighbors;
    const isBoundary = this.isBoundary;
    const dists = this.dists;

    const { rho, beta, alpha, theta, kappa, mu, gamma } = this.computeStepParams();
    const oneMinusKappa = 1 - kappa;
    const oneMinusMu = 1 - mu;
    const oneMinusGamma = 1 - gamma;

    // 1. 拡散（結晶表面では水蒸気が反射し、外縁から一定密度 rho が供給される）
    for (let i = 0; i < n; i++) {
      if (isBoundary[i]) {
        vaporNext[i] = rho;
        continue;
      }
      if (attached[i]) {
        vaporNext[i] = 0;
        continue;
      }
      const di = vapor[i];
      const base = i * 6;
      const n0 = neighbors[base];
      const n1 = neighbors[base + 1];
      const n2 = neighbors[base + 2];
      const n3 = neighbors[base + 3];
      const n4 = neighbors[base + 4];
      const n5 = neighbors[base + 5];
      const sum =
        di +
        (attached[n0] ? di : vapor[n0]) +
        (attached[n1] ? di : vapor[n1]) +
        (attached[n2] ? di : vapor[n2]) +
        (attached[n3] ? di : vapor[n3]) +
        (attached[n4] ? di : vapor[n4]) +
        (attached[n5] ? di : vapor[n5]);
      vaporNext[i] = sum * (1 / 7);
    }

    // 2. 凍結（結晶に隣接する境界セルで水蒸気が擬似液体層 b と結晶核 c へ移動）
    for (let i = 0; i < n; i++) {
      if (attached[i]) {
        neighborCount[i] = 255;
        continue;
      }
      if (isBoundary[i]) {
        neighborCount[i] = 0;
        continue;
      }
      const cnt = sumNeighbors(attached, neighbors, i * 6);
      neighborCount[i] = cnt;
      if (cnt > 0) {
        const di = vaporNext[i];
        boundaryMass[i] += oneMinusKappa * di;
        crystalMass[i] += kappa * di;
        vaporNext[i] = 0;
      }
    }

    // 3. 付着（隣接氷セル数に応じたファセット成長）＆ 4. 融解・再蒸発
    let maxR = this.maxFrozenRadius;
    let frozenCount = this.frozenCellCount;

    for (let i = 0; i < n; i++) {
      const cnt = neighborCount[i];
      if (cnt === 255 || cnt === 0) continue;

      let shouldAttach = false;
      const bi = boundaryMass[i];
      if (cnt === 1 || cnt === 2) {
        shouldAttach = bi >= beta;
      } else if (cnt === 3) {
        shouldAttach =
          bi >= 1.0 || (bi >= alpha && sumNeighbors(vaporNext, neighbors, i * 6) < theta);
      } else {
        shouldAttach = true;
      }

      if (shouldAttach) {
        attached[i] = 1;
        frozenStep[i] = this.stepCount + 1;
        crystalMass[i] += bi;
        boundaryMass[i] = 0;
        frozenCount++;
        const d = dists[i];
        if (d > maxR) maxR = d;
      } else {
        const ci = crystalMass[i];
        vaporNext[i] = mu * bi + gamma * ci;
        boundaryMass[i] = oneMinusMu * bi;
        crystalMass[i] = oneMinusGamma * ci;
      }
    }

    // バッファ入れ替え
    this.vapor = vaporNext;
    this.vaporNext = vapor;
    this.stepCount++;
    this.maxFrozenRadius = maxR;
    this.frozenCellCount = frozenCount;

    // 観察フレームの余白を残して美しく完了
    const stopRadius = this.radius - STOP_MARGIN;
    if (maxR >= stopRadius || this.stepCount >= MAX_STEPS) {
      this.isComplete = true;
    }
  }

  getProgress() {
    if (this.isComplete) return 1;
    if (this.stepCount === 0) return 0;
    const target = Math.max(1, this.radius - STOP_MARGIN);
    const radiusProg = clamp(this.maxFrozenRadius / target, 0, MAX_INCOMPLETE_PROGRESS);
    const stepProg = clamp(this.stepCount / MAX_STEPS, 0, MAX_INCOMPLETE_PROGRESS);
    return Math.max(radiusProg, stepProg);
  }
}
