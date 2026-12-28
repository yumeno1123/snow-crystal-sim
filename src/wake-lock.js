/**
 * 連続おまかせ鑑賞中に画面スリープを防ぐ Screen Wake Lock API コントローラ。
 * 非対応ブラウザや省電力・裏タブ時の拒否でも例外を出さず安全にフォールバックする。
 */
export class ScreenWakeLockController {
  constructor({ wakeLockProvider, isDocumentHidden } = {}) {
    this.getWakeLock =
      typeof wakeLockProvider === 'function'
        ? wakeLockProvider
        : () => (typeof navigator !== 'undefined' ? navigator.wakeLock : null);
    this.isDocumentHidden =
      typeof isDocumentHidden === 'function'
        ? isDocumentHidden
        : () => (typeof document !== 'undefined' ? Boolean(document.hidden) : false);

    this.desired = false;
    this.sentinel = null;
    this.sentinelReleaseHandler = null;
    this.pending = false;
    this.token = 0;
  }

  isSupported() {
    const api = this.getWakeLock();
    return Boolean(api && typeof api.request === 'function');
  }

  isActive() {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async setActive(active) {
    const want = Boolean(active);
    if (want === this.desired) {
      if (want && !this.isActive() && !this.pending && !this.isDocumentHidden()) {
        return this.acquire();
      }
      return this.isActive();
    }

    this.desired = want;
    this.token += 1;

    if (!want) {
      await this.release();
      return false;
    }
    return this.acquire();
  }

  async handleVisibilityChange(hidden = this.isDocumentHidden()) {
    if (hidden) {
      this.token += 1;
      await this.release();
      return false;
    }
    if (this.desired && !this.isActive() && !this.pending) {
      return this.acquire();
    }
    return this.isActive();
  }

  async acquire() {
    if (!this.desired || this.isDocumentHidden() || this.isActive() || this.pending) {
      return this.isActive();
    }
    const api = this.getWakeLock();
    if (!api || typeof api.request !== 'function') {
      return false;
    }

    const reqToken = ++this.token;
    this.pending = true;
    try {
      const sentinel = await api.request('screen');
      if (!sentinel) return false;
      if (!this.desired || this.isDocumentHidden() || reqToken !== this.token) {
        if (typeof sentinel.release === 'function') {
          await sentinel.release().catch(() => {});
        }
        return false;
      }
      const onRelease = () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
          this.sentinelReleaseHandler = null;
        }
      };
      this.sentinel = sentinel;
      this.sentinelReleaseHandler = onRelease;
      if (typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', onRelease, { once: true });
      }
      return true;
    } catch {
      return false;
    } finally {
      if (reqToken === this.token) {
        this.pending = false;
      }
    }
  }

  async release() {
    this.pending = false;
    const current = this.sentinel;
    const handler = this.sentinelReleaseHandler;
    this.sentinel = null;
    this.sentinelReleaseHandler = null;
    if (!current) return;
    if (handler && typeof current.removeEventListener === 'function') {
      current.removeEventListener('release', handler);
    }
    if (typeof current.release === 'function' && !current.released) {
      try {
        await current.release();
      } catch {
        // すでに解放済みなら無視
      }
    }
  }
}
