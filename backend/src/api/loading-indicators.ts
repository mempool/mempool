import { ILoadingIndicators } from '../mempool.interfaces';

const MAX_EPHEMERAL_INDICATORS = 100;
const EPHEMERAL_INDICATOR_TTL_MS = 5 * 60 * 1000;
const EPHEMERAL_PREFIXES = ['address-', 'blocktxs-'];

class LoadingIndicators {
  private loadingIndicators: ILoadingIndicators = Object.assign(Object.create(null), {
    'mempool': 0,
  });
  private ephemeralUpdatedAt: Map<string, number> = new Map();
  private progressChangedCallback: ((loadingIndicators: ILoadingIndicators) => void) | undefined;

  constructor() { }

  private isEphemeral(name: string): boolean {
    return EPHEMERAL_PREFIXES.some((prefix) => name.startsWith(prefix));
  }

  private pruneExpired(now: number): boolean {
    let removed = false;
    for (const [name, updatedAt] of this.ephemeralUpdatedAt.entries()) {
      if (now - updatedAt >= EPHEMERAL_INDICATOR_TTL_MS) {
        this.ephemeralUpdatedAt.delete(name);
        delete this.loadingIndicators[name];
        removed = true;
      }
    }
    return removed;
  }

  public setProgressChangedCallback(fn: (loadingIndicators: ILoadingIndicators) => void) {
    this.progressChangedCallback = fn;
  }

  public setProgress(name: string, progressPercent: number, rounded: boolean = true) {
    const now = Date.now();
    let changed = this.pruneExpired(now);
    const newProgress = rounded === true ? Math.round(progressPercent) : progressPercent;
    const exists = Object.prototype.hasOwnProperty.call(this.loadingIndicators, name);

    if (newProgress >= 100) {
      if (exists) {
        delete this.loadingIndicators[name];
        this.ephemeralUpdatedAt.delete(name);
        changed = true;
      }
    } else if (!this.isEphemeral(name) || exists || this.ephemeralUpdatedAt.size < MAX_EPHEMERAL_INDICATORS) {
      if (this.isEphemeral(name)) {
        this.ephemeralUpdatedAt.delete(name);
        this.ephemeralUpdatedAt.set(name, now);
      }
      if (!exists || this.loadingIndicators[name] !== newProgress) {
        this.loadingIndicators[name] = newProgress;
        changed = true;
      }
    }

    if (changed && this.progressChangedCallback) {
      this.progressChangedCallback(this.loadingIndicators);
    }
  }

  public getLoadingIndicators() {
    return this.loadingIndicators;
  }
}

export default new LoadingIndicators();
