export interface FideEstimateInput {
  currentRating: number;
  age: number;
  totalGamesPlayed: number;
  everReached2400: boolean;
  score: number;
  opponentRatings: number[];
}

export interface FideEstimateResult {
  validOpponents: number[];
  gamesCount: number;
  score: number;
  expectedScore: number;
  scoreDiff: number;
  kFactor: 10 | 20 | 40;
  kReason: string;
  ratingDelta: number;
  newRating: number;
  avgOpponentRating: number;
  performanceRating: number;
}

/**
 * Official FIDE expected score with the 400-point rating difference cap (B.02.8.3.1).
 */
export function fideExpectedScore(playerRating: number, opponentRating: number): number {
  const diff = Math.max(-400, Math.min(400, opponentRating - playerRating));
  return 1 / (1 + Math.pow(10, diff / 400));
}

/**
 * Official FIDE Standard K-factor (B.02.8.3.3):
 * - 40: < 30 rated games OR under 18 with rating < 2300
 * - 10: reached 2400+ (remains 10 thereafter)
 * - 20: otherwise (rating < 2400)
 */
export function computeFideKFactor(
  currentRating: number,
  age: number,
  totalGamesPlayed: number,
  everReached2400: boolean
): { kFactor: 10 | 20 | 40; reason: string } {
  if (everReached2400 || currentRating >= 2400) {
    return { kFactor: 10, reason: "Rating reached 2400+" };
  }
  if (totalGamesPlayed < 30) {
    return { kFactor: 40, reason: "Fewer than 30 prior FIDE games" };
  }
  if (age < 18 && currentRating < 2300) {
    return { kFactor: 40, reason: "Under 18 and rating under 2300" };
  }
  return { kFactor: 20, reason: "Standard (< 2400)" };
}

/**
 * Official FIDE dp table lookup (fractional score p -> rating diff dp).
 */
const FIDE_DP_TABLE: ReadonlyArray<[number, number]> = [
  [1.0, 800],
  [0.99, 677], [0.98, 589], [0.97, 538], [0.96, 501], [0.95, 470],
  [0.94, 444], [0.93, 422], [0.92, 401], [0.91, 383], [0.90, 366],
  [0.89, 351], [0.88, 336], [0.87, 322], [0.86, 309], [0.85, 296],
  [0.84, 284], [0.83, 273], [0.82, 262], [0.81, 251], [0.80, 240],
  [0.79, 230], [0.78, 220], [0.77, 211], [0.76, 202], [0.75, 193],
  [0.74, 184], [0.73, 175], [0.72, 166], [0.71, 158], [0.70, 149],
  [0.69, 141], [0.68, 133], [0.67, 125], [0.66, 117], [0.65, 110],
  [0.64, 102], [0.63, 95],  [0.62, 87],  [0.61, 80],  [0.60, 72],
  [0.59, 65],  [0.58, 57],  [0.57, 50],  [0.56, 43],  [0.55, 36],
  [0.54, 29],  [0.53, 21],  [0.52, 14],  [0.51, 7],   [0.50, 0],
];

export function fideDpFromScorePct(p: number): number {
  const clamped = Math.max(0, Math.min(1, p));
  if (clamped < 0.5) return -fideDpFromScorePct(1 - clamped);
  const key = Math.round(clamped * 100) / 100;
  for (const [prob, dp] of FIDE_DP_TABLE) {
    if (key >= prob) return dp;
  }
  return 0;
}

export function estimateFideRating(input: FideEstimateInput): FideEstimateResult {
  const validOpponents = input.opponentRatings.filter(
    (r) => Number.isFinite(r) && r >= 1000 && r <= 3500
  );
  const gamesCount = validOpponents.length;
  const clampedScore = Math.max(0, Math.min(gamesCount, Number.isFinite(input.score) ? input.score : 0));
  const current = Math.max(1000, Number.isFinite(input.currentRating) ? input.currentRating : 1400);
  const { kFactor, reason } = computeFideKFactor(
    current,
    Number.isFinite(input.age) ? input.age : 25,
    Number.isFinite(input.totalGamesPlayed) ? input.totalGamesPlayed : 0,
    input.everReached2400
  );

  let expectedScore = 0;
  let oppSum = 0;
  for (const opp of validOpponents) {
    expectedScore += fideExpectedScore(current, opp);
    oppSum += opp;
  }

  const avgOpponentRating = gamesCount > 0 ? Math.round(oppSum / gamesCount) : 0;
  const scoreDiff = clampedScore - expectedScore;
  const ratingDelta = Math.round(kFactor * scoreDiff * 10) / 10;
  const newRating = Math.max(1000, Math.round(current + ratingDelta));
  const appliedDelta = newRating - Math.round(current);
  const performanceRating =
    gamesCount > 0 ? avgOpponentRating + fideDpFromScorePct(clampedScore / gamesCount) : 0;

  return {
    validOpponents,
    gamesCount,
    score: clampedScore,
    expectedScore: Math.round(expectedScore * 100) / 100,
    scoreDiff: Math.round(scoreDiff * 100) / 100,
    kFactor,
    kReason: reason,
    ratingDelta: appliedDelta,
    newRating,
    avgOpponentRating,
    performanceRating,
  };
}
