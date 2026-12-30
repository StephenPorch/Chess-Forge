import type { EcoMatch, MoveNode } from '../types/chess';

type EcoTuple = [string, string, string, string]; // [eco, enName, ruName, pgn]
type EcoMap = Record<string, EcoTuple>;

let ecoMapPromise: Promise<EcoMap> | null = null;
let ecoMapSync: EcoMap | null = null;

export function normalizeFenKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

export async function loadEcoDictionary(): Promise<EcoMap> {
  if (ecoMapSync) return ecoMapSync;
  if (typeof window === 'undefined' || typeof fetch !== 'function') return {};
  if (!ecoMapPromise) {
    ecoMapPromise = fetch(new URL('./data/eco.json', window.location.href))
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to load eco.json: ${r.status}`);
        return r.json() as Promise<EcoMap>;
      })
      .then((data) => {
        ecoMapSync = data;
        return data;
      })
      .catch(() => {
        // Clear pending promise without poisoning ecoMapSync so transient failures can recover
        ecoMapPromise = null;
        return {};
      });
  }
  return ecoMapPromise;
}

export function setEcoDictionaryForTests(map: EcoMap | null): void {
  ecoMapSync = map;
  ecoMapPromise = null;
}

export function lookupEcoSync(fen: string, ply = 0): EcoMatch | undefined {
  if (!ecoMapSync) return undefined;
  const hit = ecoMapSync[normalizeFenKey(fen)];
  if (!hit) return undefined;
  return {
    code: hit[0],
    name: hit[1],
    ruName: hit[2] || undefined,
    pgn: hit[3],
    ply,
  };
}

export async function detectGameEco(
  nodes: Record<string, MoveNode>,
  mainlineIds: string[]
): Promise<EcoMatch | undefined> {
  const dict = await loadEcoDictionary();
  // Walk backwards from deepest ply (up to ply 40) to find the most specific named opening
  const maxIdx = Math.min(mainlineIds.length - 1, 40);
  for (let i = maxIdx; i >= 1; i--) {
    const node = nodes[mainlineIds[i]];
    if (!node) continue;
    const hit = dict[normalizeFenKey(node.fen)];
    if (hit) {
      return {
        code: hit[0],
        name: hit[1],
        ruName: hit[2] || undefined,
        pgn: hit[3],
        ply: node.ply,
      };
    }
  }
  return undefined;
}
