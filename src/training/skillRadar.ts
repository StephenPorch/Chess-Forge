import type { GameRecord } from '../types/chess';
import type { OpponentProfile, StyleDna } from '../types/scouting';
import type { SrsCard, TrainingProfile, WoodpeckerSet } from '../types/training';

export interface UserSkillSummary {
  tactics: number; // 0..100
  openings: number; // 0..100
  endgame: number; // 0..100
  theory: number; // 0..100
  analysis: number; // 0..100
  scouting: number; // 0..100
  overallScore: number;
  radarAxes: StyleDna; // mapped cleanly to RadarChart's 6 axes
}

function clamp(n: number): number {
  if (!Number.isFinite(n)) return 8;
  return Math.max(8, Math.min(100, Math.round(n)));
}

function nonNeg(n: number | undefined, fallback = 0): number {
  return n !== undefined && Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/**
 * Computes a truthful 6-axis Skill Profile from real user training telemetry
 * (puzzle rating/solved, SRS opening cards, studies, lessons, analyzed PGNs, scouted opponents).
 */
export function computeUserSkillSummary(params: {
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
  games: GameRecord[];
  opponents: OpponentProfile[];
}): UserSkillSummary {
  const { trainingProfile, srsCards, woodpeckerSets, games, opponents } = params;

  const puzzleRating = Number.isFinite(trainingProfile.puzzleRating)
    ? trainingProfile.puzzleRating
    : 1350;
  const solvedCount = nonNeg(trainingProfile.solvedCount);
  const completedStudies = new Set(trainingProfile.completedStudyIds ?? []).size;
  const completedLessons = new Set(trainingProfile.completedLessonIds ?? []).size;
  const customOpeningsCount = Array.isArray(trainingProfile.customOpenings)
    ? trainingProfile.customOpenings.length
    : 0;
  const customPuzzlesCount = Array.isArray(trainingProfile.customPuzzles)
    ? trainingProfile.customPuzzles.length
    : 0;

  const tactics = clamp(
    ((puzzleRating - 800) / 1400) * 65 +
      Math.min(35, solvedCount * 1.4 + woodpeckerSets.length * 8)
  );

  const openingCards = srsCards.filter((c) => c.kind === 'opening');
  const masteredOpenings = openingCards.filter((c) => nonNeg(c.repetitions) >= 2).length;
  const openings = clamp(
    18 +
      openingCards.length * 5 +
      masteredOpenings * 9 +
      customOpeningsCount * 12
  );

  const endgame = clamp(16 + (completedStudies / 48) * 84);
  const theory = clamp(16 + (completedLessons / 24) * 84);

  const analyzedGames = games.filter((g) => g.analyzed).length;
  const analysis = clamp(
    18 +
      Math.min(32, games.length * 3.5) +
      Math.min(50, analyzedGames * 12 + customPuzzlesCount * 4)
  );

  const customOpps = opponents.filter((o) => !o.isLegend).length;
  const scannedOpps = opponents.filter((o) => nonNeg(o.analyzedGamesCount) > 0).length;
  const scouting = clamp(22 + customOpps * 18 + scannedOpps * 16);

  const overallScore = Math.round((tactics + openings + endgame + theory + analysis + scouting) / 6);

  return {
    tactics,
    openings,
    endgame,
    theory,
    analysis,
    scouting,
    overallScore,
    radarAxes: {
      aggression: tactics,
      tacticalRisk: openings,
      repertoireWidth: theory,
      endgameStability: endgame,
      positional: analysis,
      trades: scouting,
    },
  };
}
