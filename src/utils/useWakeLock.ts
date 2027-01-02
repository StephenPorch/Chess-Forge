import { useEffect } from 'react';

export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockProviderLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
}

export interface WakeLockEnv {
  getWakeLock: () => WakeLockProviderLike | undefined;
  isVisible: () => boolean;
  addVisibilityListener: (fn: () => void) => () => void;
  addGestureListener: (fn: () => void) => () => void;
}

export interface WakeLockController {
  acquire: () => () => void;
  getActiveCount: () => number;
  hasLock: () => boolean;
}

/**
 * Ref-counted Screen Wake Lock controller.
 * Keeps the screen awake while >= 1 active board/session consumer holds a lock,
 * automatically re-acquires when returning to a visible tab (or on next user gesture
 * if an initial request was blocked by autoplay/gesture policy), and cleanly releases
 * when the last active consumer unmounts or becomes idle.
 */
export function createWakeLockController(env: WakeLockEnv): WakeLockController {
  let activeCount = 0;
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;
  let removeVis: (() => void) | null = null;
  let removeGesture: (() => void) | null = null;

  const clearGestureListener = () => {
    if (removeGesture) {
      removeGesture();
      removeGesture = null;
    }
  };

  const attachGestureRetry = () => {
    if (removeGesture || activeCount <= 0) return;
    removeGesture = env.addGestureListener(() => {
      clearGestureListener();
      void requestLock();
    });
  };

  const handleSentinelRelease = () => {
    sentinel = null;
    if (activeCount > 0 && env.isVisible()) {
      void requestLock();
    }
  };

  const releaseLock = async () => {
    clearGestureListener();
    const cur = sentinel;
    sentinel = null;
    if (cur) {
      try {
        cur.removeEventListener?.('release', handleSentinelRelease);
        await cur.release();
      } catch {
        // Ignore already-released or browser-aborted sentinels
      }
    }
  };

  const requestLock = async () => {
    if (activeCount <= 0 || sentinel || requesting || !env.isVisible()) return;
    const api = env.getWakeLock();
    if (!api || typeof api.request !== 'function') return;

    requesting = true;
    try {
      const next = await api.request('screen');
      if (activeCount <= 0) {
        // Consumer released while request was in flight
        try {
          await next.release();
        } catch {
          // ignore
        }
        return;
      }
      sentinel = next;
      clearGestureListener();
      next.addEventListener?.('release', handleSentinelRelease);
    } catch {
      // Browsers may reject wakeLock before a user gesture or on low battery
      attachGestureRetry();
    } finally {
      requesting = false;
    }
  };

  const ensureVisibilityListener = () => {
    if (removeVis) return;
    removeVis = env.addVisibilityListener(() => {
      if (activeCount > 0 && env.isVisible()) {
        void requestLock();
      }
    });
  };

  const teardownVisibilityListener = () => {
    if (removeVis) {
      removeVis();
      removeVis = null;
    }
  };

  return {
    acquire() {
      let released = false;
      activeCount += 1;
      ensureVisibilityListener();
      void requestLock();

      return () => {
        if (released) return;
        released = true;
        activeCount = Math.max(0, activeCount - 1);
        if (activeCount === 0) {
          teardownVisibilityListener();
          void releaseLock();
        }
      };
    },
    getActiveCount: () => activeCount,
    hasLock: () => sentinel !== null && sentinel.released !== true,
  };
}

const browserWakeLock = createWakeLockController({
  getWakeLock: () => {
    if (typeof navigator === 'undefined') return undefined;
    const nav = navigator as Navigator & { wakeLock?: WakeLockProviderLike };
    return nav.wakeLock;
  },
  isVisible: () => (typeof document === 'undefined' ? false : document.visibilityState === 'visible'),
  addVisibilityListener: (fn) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  },
  addGestureListener: (fn) => {
    if (typeof window === 'undefined') return () => {};
    const onGesture = () => fn();
    window.addEventListener('pointerdown', onGesture, { once: true, passive: true });
    window.addEventListener('keydown', onGesture, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  },
});

export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return browserWakeLock.acquire();
  }, [active]);
}
