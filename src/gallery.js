const STORAGE_KEY = 'snow_crystal_atelier_gallery_v1';
const MAX_ITEMS = 24;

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
      this.items = Array.isArray(parsed) ? parsed : [];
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

  add(entry) {
    const item = {
      id: `cry_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    };

    const prev = this.items.slice();
    this.items.unshift(item);
    if (this.items.length > MAX_ITEMS) {
      this.items = this.items.slice(0, MAX_ITEMS);
    }

    const res = this.persist();
    if (!res.ok) {
      this.items = prev;
      return { ok: false, reason: res.reason };
    }
    return { ok: true, item };
  }

  remove(id) {
    const idx = this.items.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    const [removed] = this.items.splice(idx, 1);
    this.persist();
    return { item: removed, index: idx };
  }

  restore(item, index) {
    if (!item) return;
    const safeIdx = Math.max(0, Math.min(index, this.items.length));
    this.items.splice(safeIdx, 0, item);
    if (this.items.length > MAX_ITEMS) {
      this.items = this.items.slice(0, MAX_ITEMS);
    }
    this.persist();
  }

  getAll() {
    return this.items;
  }
}
