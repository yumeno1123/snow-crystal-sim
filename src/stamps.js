import { PRESETS, AUTO_DRIFT_MODES } from './presets.js?v=20261228-42';

export const STAMP_STORAGE_KEY = 'snow_crystal_atelier_stamps_v1';

const PRESET_MAP = new Map(PRESETS.map((p) => [p.id, p]));
const COURSE_MAP = new Map(
  AUTO_DRIFT_MODES.filter((m) => Array.isArray(m.waypoints) && m.waypoints.length >= 2).map(
    (m) => [m.id, m]
  )
);

function formatPresetCondition(presetId, fallback) {
  const preset = PRESET_MAP.get(presetId);
  return preset ? `${preset.temperature.toFixed(1)}℃ / 水蒸気 ${preset.humidity}%` : fallback;
}

export const STAMP_CATALOG = [
  {
    id: 'dendrite',
    name: PRESET_MAP.get('dendrite')?.name || '樹枝状',
    category: 'preset',
    shortSub: '王道の星形',
    conditionText: formatPresetCondition('dendrite', '-14.5℃ / 水蒸気 76%'),
    hint: '−10〜−20℃の間（境界除く）・水蒸気75%以上（羊歯状の条件を除く）の雲で100%まで育てると押印されます。',
    trivia:
      '雪の結晶といえば思い浮かぶ定番の六花です。−15℃前後の湿った雲では六角形の角へ水蒸気が集まりやすく、60度ごとに美しい枝分かれが広がります。',
  },
  {
    id: 'plate',
    name: PRESET_MAP.get('plate')?.name || '六角板',
    category: 'preset',
    shortSub: '宝石の角柱板',
    conditionText: formatPresetCondition('plate', '-2.5℃ / 水蒸気 36%'),
    hint: '−4.5℃以上、または−10〜−20℃の間で水蒸気45%未満の穏やかな条件で育ちます。',
    trivia:
      '水分子が六角形の網目状に並ぶ性質がそのまま形になった結晶です。水蒸気が控えめな雲では枝が伸びず、透明な年輪のような模様を刻みながら成長します。',
  },
  {
    id: 'sectored',
    name: PRESET_MAP.get('sectored')?.name || '扇状星板',
    category: 'preset',
    shortSub: '花びらの彫刻',
    conditionText: formatPresetCondition('sectored', '-12.5℃ / 水蒸気 54%'),
    hint: '−10〜−20℃の間（境界除く）・水蒸気45〜74%のバランスのよい環境で育ちます。',
    trivia:
      '六角板と樹枝状の中間の環境で生まれ、6つの角に向かって宝石のカットのような稜線（りょうせん）が刻まれます。光を斜めに当てると立体感が際立ちます。',
  },
  {
    id: 'needle-star',
    name: PRESET_MAP.get('needle-star')?.name || '細星',
    category: 'preset',
    shortSub: '凛とした六花',
    conditionText: formatPresetCondition('needle-star', '-7.5℃ / 水蒸気 76%'),
    hint: '−4.5℃未満〜−10℃の少し高めの低温帯で100%まで育てます。',
    trivia:
      '雪の結晶は温度が少し変わるだけで「平たく広がる」か「細長く伸びる」かが切り替わります。−7℃前後では枝が細く鋭く伸び、凛とした余白が生まれます。',
  },
  {
    id: 'fern',
    name: PRESET_MAP.get('fern')?.name || '羊歯状',
    category: 'preset',
    shortSub: '緻密なレース',
    conditionText: formatPresetCondition('fern', '-16.0℃ / 水蒸気 96%'),
    hint: '−13.5〜−18.5℃・水蒸気90%以上のたっぷり湿った雲で育ちます。',
    trivia:
      '水蒸気が非常に多い雲では、わずかに突き出た先端へ次々と氷が付着し、シダの葉のように細かい副枝がびっしり生まれます。大粒のぼたん雪の正体になりやすい形です。',
  },
  {
    id: 'cold-plate',
    name: PRESET_MAP.get('cold-plate')?.name || '複層星板',
    category: 'preset',
    shortSub: '年輪と星核',
    conditionText: formatPresetCondition('cold-plate', '-22.5℃ / 水蒸気 60%'),
    hint: '−20℃以下の極寒の雲で100%まで育てると押印されます。',
    trivia:
      '−20℃を下回る厳しい寒気の中では成長が落ち着き、幾重もの段差と中心の星模様を持つ重厚な板結晶になります。北極圏や高い上空の雲でよく見られます。',
  },
  {
    id: 'plate-to-dendrite',
    name: COURSE_MAP.get('plate-to-dendrite')?.label || '六角核→樹枝',
    category: 'course',
    shortSub: '雲の旅コース',
    conditionText: '雲の旅コース（自動変化）',
    hint: '「結晶を選ぶ・成長コース」の成長コースで「六角核→樹枝」を選び、途中変更せず完了させます。',
    trivia:
      '物理学者・中谷宇吉郎は「雪は天から送られた手紙である」と語りました。中心が六角板で外側が樹枝状の結晶は、乾いた雲から湿った雲へ降りてきた旅の記録です。',
  },
  {
    id: 'dendrite-to-plate',
    name: COURSE_MAP.get('dendrite-to-plate')?.label || '樹枝→六角縁',
    category: 'course',
    shortSub: '雲の旅コース',
    conditionText: '雲の旅コース（自動変化）',
    hint: '「結晶を選ぶ・成長コース」の成長コースで「樹枝→六角縁」を選び、途中変更せず完了させます。',
    trivia:
      '湿った層で星形の枝を広げたあと、水蒸気の少ない層へ落ちると、6本の枝先に小さな六角板をまとった「広幅六花」になります。',
  },
  {
    id: 'cloud-descent',
    name: COURSE_MAP.get('cloud-descent')?.label || '寒気層めぐり',
    category: 'course',
    shortSub: '雲の旅コース',
    conditionText: '雲の旅コース（自動変化）',
    hint: '「結晶を選ぶ・成長コース」の成長コースで「寒気層めぐり」を選び、途中変更せず完了させます。',
    trivia:
      '雪の結晶は上空数千メートルから数十分かけて地上へ舞い降ります。いくつもの温度帯をくぐり抜けることで、中心から縁まで表情が変わる複雑な造形が生まれます。',
  },
  {
    id: 'journey-hybrid',
    name: '気まぐれ結晶',
    category: 'journey',
    shortSub: '一期一会・変化',
    conditionText: '一期一会 / ランダム移動 / 途中変更',
    hint: '「一期一会」や「ランダム移動」、成長途中の条件変更で100%まで育てます。',
    trivia:
      '「まったく同じ雪の結晶は二つとない」と言われます。舞い落ちるあいだにたどる温度と水蒸気のわずかな揺らぎが、6本の枝すべてに同じ履歴を刻み、世界に一つの模様を作ります。',
  },
];

const STAMP_MAP = new Map(STAMP_CATALOG.map((s) => [s.id, s]));
const VALID_PRESET_IDS = new Set(PRESETS.map((p) => p.id));
const VALID_COURSE_IDS = new Set(COURSE_MAP.keys());

export function getStampById(id) {
  return STAMP_MAP.get(id) || STAMP_CATALOG[0];
}

/**
 * -25〜-1℃ × 20〜100% の全域を漏れなく代表6種へ分類する
 */
export function classifyPresetByCondition(temperature, humidity) {
  const t = Number(temperature);
  const h = Number(humidity);
  if (t >= -4.5) return 'plate';
  if (t >= -10.0) return 'needle-star';
  if (t <= -20.0) return 'cold-plate';
  if (t >= -18.5 && t <= -13.5 && h >= 90) return 'fern';
  if (h >= 75) return 'dendrite';
  if (h >= 45) return 'sectored';
  return 'plate';
}

/**
 * 現在の結晶状態から全10種のスタンプIDを判定する
 */
export function classifyCrystalStamp({
  activePresetId,
  autoDriftMode,
  isAutoDriftSuspended,
  isReplay,
  replayCourseId = null,
  wasModifiedMidGrowth,
  temperature,
  humidity,
}) {
  if (isReplay && VALID_COURSE_IDS.has(replayCourseId)) {
    return replayCourseId;
  }
  if (!isReplay && autoDriftMode && autoDriftMode !== 'off' && !isAutoDriftSuspended) {
    if (autoDriftMode === 'wander') return 'journey-hybrid';
    if (VALID_COURSE_IDS.has(autoDriftMode)) return autoDriftMode;
  }
  if (wasModifiedMidGrowth) {
    return 'journey-hybrid';
  }
  if (VALID_PRESET_IDS.has(activePresetId)) {
    return activePresetId;
  }
  return classifyPresetByCondition(temperature, humidity);
}

/**
 * 各スタンプ用の軽量ベクター図形定義（36×36中心座標ベース、6回対称）
 */
export const STAMP_SVG_SHAPES = {
  dendrite: { spokes: true, branchAt: [7, 11.5], branchLen: 4.5, hexR: 0 },
  plate: { spokes: false, hexR: 13.5, innerHexR: 8.5, dotR: 2 },
  sectored: { spokes: true, hexR: 13, innerHexR: 6, dotR: 1.8 },
  'needle-star': { spokes: true, thin: true, tipDiamond: true, hexR: 0 },
  fern: { spokes: true, branchAt: [5, 8.5, 12], branchLen: 4.2, hexR: 0 },
  'cold-plate': { spokes: true, hexR: 14, innerHexR: 10, coreHexR: 5.5 },
  'plate-to-dendrite': { spokes: true, hexR: 7.5, branchAt: [11], branchLen: 4.2 },
  'dendrite-to-plate': { spokes: true, branchAt: [7.5], branchLen: 3.2, tipHex: true },
  'cloud-descent': { spokes: true, hexR: 11.5, innerHexR: 5.5, branchAt: [9.5], branchLen: 3.4 },
  'journey-hybrid': { spokes: true, orbit: true, hexR: 6.5, branchAt: [10.5], branchLen: 3.8 },
};

function sanitizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const countNum = Number(raw.count);
  if (!Number.isFinite(countNum) || countNum < 1) return null;
  const count = Math.floor(countNum);
  const firstCollectedAt =
    typeof raw.firstCollectedAt === 'string' && raw.firstCollectedAt.trim()
      ? raw.firstCollectedAt.trim().slice(0, 40)
      : '';
  return { firstCollectedAt, count };
}

function mergeRecord(memRec, storedRec) {
  if (!memRec) return storedRec ? { ...storedRec } : null;
  if (!storedRec) return { ...memRec };
  const count = Math.max(memRec.count, storedRec.count);
  let firstCollectedAt = memRec.firstCollectedAt || storedRec.firstCollectedAt;
  if (memRec.firstCollectedAt && storedRec.firstCollectedAt) {
    firstCollectedAt =
      memRec.firstCollectedAt < storedRec.firstCollectedAt
        ? memRec.firstCollectedAt
        : storedRec.firstCollectedAt;
  }
  return { firstCollectedAt, count };
}

export class StampBook {
  constructor() {
    this.records = {};
    this.storageUnavailable = false;
    this.load({ merge: false });
  }

  readStorage() {
    try {
      const raw = window.localStorage.getItem(STAMP_STORAGE_KEY);
      if (!raw) return { ok: true, data: {} };
      const parsed = JSON.parse(raw);
      const source =
        parsed && typeof parsed === 'object' && parsed.stamps && typeof parsed.stamps === 'object'
          ? parsed.stamps
          : parsed;
      if (!source || typeof source !== 'object') return { ok: true, data: {} };
      const cleaned = {};
      for (const [id, entry] of Object.entries(source)) {
        if (!STAMP_MAP.has(id)) continue;
        const safe = sanitizeRecord(entry);
        if (safe) cleaned[id] = safe;
      }
      return { ok: true, data: cleaned };
    } catch {
      return { ok: false, data: null };
    }
  }

  load({ merge = false } = {}) {
    const res = this.readStorage();
    if (!res.ok) {
      this.storageUnavailable = true;
      return;
    }
    if (merge || this.storageUnavailable) {
      const merged = {};
      for (const stamp of STAMP_CATALOG) {
        const next = mergeRecord(this.records[stamp.id], res.data[stamp.id]);
        if (next) merged[stamp.id] = next;
      }
      this.records = merged;
    } else {
      this.records = res.data;
    }
  }

  syncFromStorage() {
    this.load({ merge: this.storageUnavailable });
  }

  persist() {
    try {
      const payload = {
        version: 1,
        stamps: this.records,
      };
      window.localStorage.setItem(STAMP_STORAGE_KEY, JSON.stringify(payload));
      this.storageUnavailable = false;
      return { ok: true };
    } catch {
      this.storageUnavailable = true;
      return { ok: false };
    }
  }

  record(stampId) {
    if (!STAMP_MAP.has(stampId)) {
      return { ok: false };
    }
    this.load({ merge: true });

    const existing = this.records[stampId];
    const isFirstTime = !existing;
    const nextRecord = existing
      ? { firstCollectedAt: existing.firstCollectedAt, count: existing.count + 1 }
      : { firstCollectedAt: new Date().toISOString(), count: 1 };

    this.records[stampId] = nextRecord;
    const saved = this.persist();

    return {
      ok: true,
      stampId,
      stamp: getStampById(stampId),
      record: { ...nextRecord },
      isFirstTime,
      totalCollected: this.getCollectedCount(),
      totalCount: STAMP_CATALOG.length,
      persisted: saved.ok,
    };
  }

  getRecord(stampId) {
    return this.records[stampId] || null;
  }

  has(stampId) {
    return Boolean(this.records[stampId]);
  }

  getCollectedCount() {
    return Object.keys(this.records).length;
  }

  getTotalCount() {
    return STAMP_CATALOG.length;
  }

  isComplete() {
    return this.getCollectedCount() >= STAMP_CATALOG.length;
  }
}
