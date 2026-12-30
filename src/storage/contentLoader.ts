import type {
  LessonItem,
  OpeningRepertoire,
  StudyItem,
  TacticPuzzle,
} from '../types/training';

type RawPuzzleTuple = [string, string, string, number, string[]];

let puzzlesCache: TacticPuzzle[] | null = null;
let puzzlesPromise: Promise<TacticPuzzle[]> | null = null;

let studiesCache: StudyItem[] | null = null;
let studiesPromise: Promise<StudyItem[]> | null = null;

let openingsCache: OpeningRepertoire[] | null = null;
let openingsPromise: Promise<OpeningRepertoire[]> | null = null;

let lessonsCache: LessonItem[] | null = null;
let lessonsPromise: Promise<LessonItem[]> | null = null;

async function fetchJsonAsset<T>(relativePath: string): Promise<T> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    throw new Error('Browser fetch unavailable');
  }
  const res = await fetch(new URL(relativePath, window.location.href));
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${relativePath}`);
  return (await res.json()) as T;
}

export async function loadPuzzlesLibrary(): Promise<TacticPuzzle[]> {
  if (puzzlesCache) return puzzlesCache;
  if (!puzzlesPromise) {
    puzzlesPromise = fetchJsonAsset<RawPuzzleTuple[]>('./data/puzzles.json')
      .then((tuples) => {
        const mapped: TacticPuzzle[] = tuples.map(([id, fen, movesStr, rating, themes]) => ({
          id,
          fen,
          moves: movesStr.split(' '),
          hasSetupMove: true,
          rating,
          themes,
          source: 'lichess',
        }));
        puzzlesCache = mapped;
        return mapped;
      })
      .catch(() => {
        puzzlesPromise = null;
        return [];
      });
  }
  return puzzlesPromise;
}

export async function loadStudiesLibrary(): Promise<StudyItem[]> {
  if (studiesCache) return studiesCache;
  if (!studiesPromise) {
    studiesPromise = fetchJsonAsset<StudyItem[]>('./data/studies.json')
      .then((data) => {
        studiesCache = data;
        return data;
      })
      .catch(() => {
        studiesPromise = null;
        return [];
      });
  }
  return studiesPromise;
}

export async function loadOpeningsLibrary(): Promise<OpeningRepertoire[]> {
  if (openingsCache) return openingsCache;
  if (!openingsPromise) {
    openingsPromise = fetchJsonAsset<OpeningRepertoire[]>('./data/openings.json')
      .then((data) => {
        openingsCache = data;
        return data;
      })
      .catch(() => {
        openingsPromise = null;
        return [];
      });
  }
  return openingsPromise;
}

export async function loadLessonsLibrary(): Promise<LessonItem[]> {
  if (lessonsCache) return lessonsCache;
  if (!lessonsPromise) {
    lessonsPromise = fetchJsonAsset<LessonItem[]>('./data/lessons.json')
      .then((data) => {
        lessonsCache = data;
        return data;
      })
      .catch(() => {
        lessonsPromise = null;
        return [];
      });
  }
  return lessonsPromise;
}
