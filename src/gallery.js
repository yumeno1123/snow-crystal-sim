import { BACKDROP_THEMES, AUTO_DRIFT_MODES } from './presets.js?v=20261228-42';

export const STORAGE_KEY = 'snow_crystal_atelier_gallery_v1';
const SAFE_THUMBNAIL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_ITEMS = 24;
const MAX_HISTORY_ENTRIES = 600;
const TEMP_MIN = -25;
const TEMP_MAX = -1;
const DEFAULT_TEMP = -15;
const HUMIDITY_MIN = 20;
const HUMIDITY_MAX = 100;
const DEFAULT_HUMIDITY = 84;
const DEFAULT_SEED = 15084;
const VALID_THEME_IDS = new Set(BACKDROP_THEMES.map((t) => t.id));
const VALID_DRIFT_IDS = new Set(AUTO_DRIFT_MODES.map((m) => m.id));
const DEFAULT_THEME_ID = BACKDROP_THEMES[0].id;
let nextGallerySeq = 0;

export function isSafeThumbnailUrl(value) {
  return typeof value === 'string' && SAFE_THUMBNAIL_RE.test(value);
}

function toFiniteNumber(val) {
  if (
    val === null ||
    val === undefined ||
    typeof val === 'boolean' ||
    (typeof val === 'string' && val.trim() === '')
  ) {
    return Number.NaN;
  }
  const num = Number(val);
  return Number.isFinite(num) ? num : Number.NaN;
}

function clampFinite(val, min, max, fallback) {
  const num = toFiniteNumber(val);
  if (!Number.isFinite(num)) return fallback;
  return num < min ? min : num > max ? max : num;
}

function compactHistory(entries, maxEntries) {
  if (entries.length <= maxEntries) return entries;
  const result = [];
  const lastIndex = entries.length - 1;
  for (let i = 0; i < maxEntries - 1; i++) {
    const idx = Math.floor((i * lastIndex) / (maxEntries - 1));
    result.push(entries[idx]);
  }
  result.push(entries[lastIndex]);
  return result;
}

function sanitizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned = [];
  for (const h of rawHistory) {
    if (!h || typeof h !== 'object') continue;
    const step = toFiniteNumber(h.step);
    const temperature = toFiniteNumber(h.temperature);
    const humidity = toFiniteNumber(h.humidity);
    if (!Number.isFinite(step) || step < 0) continue;
    if (!Number.isFinite(temperature) || !Number.isFinite(humidity)) continue;
    cleaned.push({
      step: Math.floor(step),
      temperature: clampFinite(temperature, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP),
      humidity: clampFinite(humidity, HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY),
    });
  }
  return compactHistory(cleaned, MAX_HISTORY_ENTRIES);
}

function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;

  const temperature = clampFinite(raw.temperature, TEMP_MIN, TEMP_MAX, DEFAULT_TEMP);
  const humidity = Math.round(
    clampFinite(raw.humidity, HUMIDITY_MIN, HUMIDITY_MAX, DEFAULT_HUMIDITY)
  );
  const initialTemperature = clampFinite(
    raw.initialTemperature,
    TEMP_MIN,
    TEMP_MAX,
    temperature
  );
  const initialHumidity = Math.round(
    clampFinite(raw.initialHumidity, HUMIDITY_MIN, HUMIDITY_MAX, humidity)
  );
  const parsedSeed = toFiniteNumber(raw.seed);
  const seed = Number.isFinite(parsedSeed) ? Math.floor(parsedSeed) : DEFAULT_SEED;
  const parsedStepCount = toFiniteNumber(raw.stepCount);
  const stepCount = Number.isFinite(parsedStepCount)
    ? Math.max(0, Math.floor(parsedStepCount))
    : 0;
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, 60)
      : '雪の結晶';
  const thumbnail = isSafeThumbnailUrl(raw.thumbnail) ? raw.thumbnail : '';
  const themeId = VALID_THEME_IDS.has(raw.themeId) ? raw.themeId : DEFAULT_THEME_ID;
  const autoDriftMode = VALID_DRIFT_IDS.has(raw.autoDriftMode) ? raw.autoDriftMode : 'off';
  const conditionHistory = sanitizeHistory(raw.conditionHistory);

  return {
    id: raw.id,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    name,
    temperature,
    humidity,
    initialTemperature,
    initialHumidity,
    seed,
    stepCount,
    themeId,
    autoDriftMode,
    wasModifiedMidGrowth: Boolean(raw.wasModifiedMidGrowth),
    conditionHistory,
    thumbnail,
  };
}

function isSameSnapshot(a, b) {
  if (
    a.seed !== b.seed ||
    a.stepCount !== b.stepCount ||
    a.temperature !== b.temperature ||
    a.humidity !== b.humidity ||
    a.initialTemperature !== b.initialTemperature ||
    a.initialHumidity !== b.initialHumidity ||
    a.themeId !== b.themeId
  ) {
    return false;
  }
  const histA = a.conditionHistory || [];
  const histB = b.conditionHistory || [];
  if (histA.length !== histB.length) return false;
  for (let i = 0; i < histA.length; i++) {
    if (
      histA[i].step !== histB[i].step ||
      histA[i].temperature !== histB[i].temperature ||
      histA[i].humidity !== histB[i].humidity
    ) {
      return false;
    }
  }
  return true;
}

export class CrystalGallery {
  constructor() {
    this.items = [];
    this.load();
  }

  load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        this.items = [];
        return;
      }
      const parsed = JSON.parse(raw);
      this.items = Array.isArray(parsed)
        ? parsed.map(sanitizeItem).filter(Boolean).slice(0, MAX_ITEMS)
        : [];
    } catch {
      this.items = [];
    }
  }

  persist() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.items));
      return { ok: true };
    } catch (err) {
      // 容量不足時は最古のアイテムを1件ずつ整理して再試行せず、利用者に親切に伝える
      return {
        ok: false,
        reason:
          err && err.name === 'QuotaExceededError'
            ? 'ブラウザの保存容量がいっぱいです。不要な結晶を削除してからお試しください。'
            : 'ブラウザの保存機能を利用できませんでした（プライベートモード等の可能性があります）。',
      };
    }
  }

  persistOrRollback(prev) {
    const res = this.persist();
    if (!res.ok) {
      this.items = prev;
    }
    return res;
  }

  trimToMaxItems() {
    if (this.items.length <= MAX_ITEMS) return null;
    const evicted = this.items[MAX_ITEMS];
    this.items = this.items.slice(0, MAX_ITEMS);
    return evicted;
  }

  add(entry) {
    this.load();

    const item = sanitizeItem({
      id: `cry_${Date.now()}_${++nextGallerySeq}_${Math.floor(Math.random() * 1000)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    });
    if (!item) {
      return { ok: false, reason: '保存データが不正なため保存できませんでした。' };
    }

    if (this.items.some((existing) => isSameSnapshot(existing, item))) {
      return {
        ok: false,
        duplicate: true,
        reason: '同じ状態の結晶はすでに図鑑に保存されています',
      };
    }

    const prev = this.items.slice();
    this.items.unshift(item);
    const evicted = this.trimToMaxItems();

    const res = this.persistOrRollback(prev);
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, item, evicted };
  }

  remove(id) {
    this.load();
    const idx = this.items.findIndex((item) => item.id === id);
    if (idx === -1) return { ok: false, notFound: true };

    const prev = this.items.slice();
    const [removed] = this.items.splice(idx, 1);
    const res = this.persistOrRollback(prev);
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, item: removed, index: idx };
  }

  restore(item, index) {
    if (!item) return { ok: false, reason: '復元対象の結晶が見つかりません。' };
    this.load();
    const safeItem = sanitizeItem(item);
    if (!safeItem) return { ok: false, reason: '復元データが不正です。' };

    if (
      this.items.some(
        (existing) => existing.id === safeItem.id || isSameSnapshot(existing, safeItem)
      )
    ) {
      return { ok: true, alreadyExists: true, evicted: null };
    }

    const prev = this.items.slice();
    const safeIdx = Math.max(0, Math.min(index, this.items.length));
    this.items.splice(safeIdx, 0, safeItem);
    const evicted = this.trimToMaxItems();
    const res = this.persistOrRollback(prev);
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, evicted };
  }

  getAll() {
    return this.items;
  }
}
