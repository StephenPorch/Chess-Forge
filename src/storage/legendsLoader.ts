import type { OpponentProfile } from '../types/scouting';

export interface LegendBundleItem {
  profile: OpponentProfile;
  samplePgns: string[];
}

let cachedLegends: LegendBundleItem[] | null = null;
let loadPromise: Promise<LegendBundleItem[]> | null = null;

export async function loadLegendPresets(): Promise<LegendBundleItem[]> {
  if (cachedLegends) return cachedLegends;
  if (typeof window === 'undefined' || typeof fetch !== 'function') return [];
  if (!loadPromise) {
    loadPromise = fetch(new URL('./data/legends.json', window.location.href))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<LegendBundleItem[]>;
      })
      .then((data) => {
        cachedLegends = data;
        return data;
      })
      .catch(() => {
        // Reset promise without poisoning cache so retries succeed once network/cache is available
        loadPromise = null;
        return [];
      });
  }
  return loadPromise;
}
