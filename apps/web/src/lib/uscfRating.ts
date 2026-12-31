export interface UscfEstimatorInput {
  isUnrated: boolean;
  currentRating: number;
  age: number;
  totalGamesPlayed: number;
  score: number;
  opponentRatings: number[];
  useBonusRules: boolean;
  bonusMultiplier: 10 | 12 | 14;
  ratingFloor: number;
}

export interface UscfOpponentBreakdown {
  round: number;
  rating: number;
  expectedWinProb: number;
  specialExpectancy: number;
}

export interface UscfEstimatorResult {
  preEventRating: number;
  postEventRating: number;
  ratingChange: number;
  formulaUsed: "standard" | "special_provisional";
  nStar: number;
  effectiveGamesNPrime: number;
  kFactor: number;
  gamesInEvent: number;
  actualScore: number;
  expectedScore: number;
  scoreDiff: number;
  baseChange: number;
  bonusThreshold: number;
  bonusPoints: number;
  floorApplied: boolean;
  performanceRating: number;
  opponents: UscfOpponentBreakdown[];
  notes: string[];
}

export function computeAgeInitialRating(age: number): number {
  const safeAge = Number.isFinite(age) ? age : 26;
  if (safeAge < 2) return 100;
  if (safeAge <= 26) return Math.round(50 * safeAge);
  return 1300;
}

export function computeNStar(rating: number): number {
  if (rating > 2355) return 50;
  const denom = Math.sqrt(0.662 + 0.00000739 * Math.pow(2569 - rating, 2));
  return 50 / denom;
}

export function standardWinExpectancy(playerRating: number, oppRating: number): number {
  return 1 / (1 + Math.pow(10, -(playerRating - oppRating) / 400));
}

export function specialLinearExpectancy(playerRating: number, oppRating: number): number {
  const raw = 0.5 + (playerRating - oppRating) / 800;
  return Math.max(0, Math.min(1, raw));
}

export function parseOpponentRatingsInput(rawText: string): {
  ratings: number[];
  ignoredTokens: string[];
} {
  const tokens = rawText
    .split(/[\s,;|\n\r]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const ratings: number[] = [];
  const ignoredTokens: string[] = [];

  for (const tok of tokens) {
    if (!/^\d+$/.test(tok)) {
      ignoredTokens.push(tok);
      continue;
    }
    const val = Number.parseInt(tok, 10);
    if (val >= 100 && val <= 3500) {
      ratings.push(val);
    } else {
      ignoredTokens.push(tok);
    }
  }

  return { ratings, ignoredTokens };
}

function solveSpecialRatingBisection(
  r0: number,
  priorWeight: number,
  opponentRatings: number[],
  score: number
): number {
  const target = priorWeight * 0.5 + score;
  const evalAt = (r: number) => {
    let total = priorWeight * specialLinearExpectancy(r, r0);
    for (const opp of opponentRatings) {
      total += specialLinearExpectancy(r, opp);
    }
    return total;
  };

  let lo = 100;
  let hi = 3200;
  if (evalAt(lo) >= target) return lo;
  if (evalAt(hi) <= target) return hi;

  for (let iter = 0; iter < 60; iter += 1) {
    const mid = (lo + hi) / 2;
    const val = evalAt(mid);
    if (val < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function computeTournamentPerformanceRating(
  opponentRatings: number[],
  score: number
): number {
  const m = opponentRatings.length;
  if (m === 0) return 0;
  const avgOpp = opponentRatings.reduce((a, b) => a + b, 0) / m;
  if (score <= 0) return Math.max(100, Math.round(avgOpp - 400));
  if (score >= m) return Math.round(avgOpp + 400);

  let lo = 100;
  let hi = 3400;
  for (let iter = 0; iter < 50; iter += 1) {
    const mid = (lo + hi) / 2;
    let exp = 0;
    for (const opp of opponentRatings) {
      exp += standardWinExpectancy(mid, opp);
    }
    if (exp < score) lo = mid;
    else hi = mid;
  }
  return Math.round((lo + hi) / 2);
}

export function estimateUscfRating(input: UscfEstimatorInput): UscfEstimatorResult {
  const m = input.opponentRatings.length;
  const safeTotalGames = Number.isFinite(input.totalGamesPlayed) ? input.totalGamesPlayed : 0;
  const safeScore = Number.isFinite(input.score) ? input.score : 0;
  const safeCurrent = Number.isFinite(input.currentRating) ? input.currentRating : 1200;
  const safeFloor = Number.isFinite(input.ratingFloor) ? input.ratingFloor : 100;
  const safeAge = Number.isFinite(input.age) ? input.age : 26;
  const priorGames = Math.max(0, Math.round(safeTotalGames));
  const clampedScore = Math.max(0, Math.min(m, safeScore));
  const requestedFloor = Math.max(100, Math.round(safeFloor || 100));

  const preEventRating =
    input.isUnrated || priorGames === 0
      ? computeAgeInitialRating(safeAge)
      : Math.max(100, Math.round(safeCurrent));
  const effectiveFloor = Math.min(requestedFloor, preEventRating);

  const nStar = computeNStar(preEventRating);
  const effectiveGamesNPrime = Math.min(priorGames, nStar);
  const kFactor = m + effectiveGamesNPrime > 0 ? 800 / (effectiveGamesNPrime + m) : 0;

  const opponents: UscfOpponentBreakdown[] = input.opponentRatings.map((opp, idx) => ({
    round: idx + 1,
    rating: opp,
    expectedWinProb: standardWinExpectancy(preEventRating, opp),
    specialExpectancy: specialLinearExpectancy(preEventRating, opp),
  }));

  const expectedScore = opponents.reduce((s, o) => s + o.expectedWinProb, 0);
  const scoreDiff = clampedScore - expectedScore;

  const useSpecialFormula = input.isUnrated || priorGames <= 8;
  const notes: string[] = [];

  if (m === 0) {
    return {
      preEventRating,
      postEventRating: preEventRating,
      ratingChange: 0,
      formulaUsed: useSpecialFormula ? "special_provisional" : "standard",
      nStar,
      effectiveGamesNPrime,
      kFactor,
      gamesInEvent: 0,
      actualScore: 0,
      expectedScore: 0,
      scoreDiff: 0,
      baseChange: 0,
      bonusThreshold: 0,
      bonusPoints: 0,
      floorApplied: false,
      performanceRating: preEventRating,
      opponents: [],
      notes: ["Enter one or more opponent ratings to estimate your post-event USCF rating."],
    };
  }

  const mPrime = Math.max(m, 4);
  const bonusThreshold = input.bonusMultiplier * Math.sqrt(mPrime);

  let rawPost: number;
  let baseChange: number;
  let bonusPoints = 0;

  if (useSpecialFormula) {
    const priorWeight = input.isUnrated || priorGames === 0 ? 1 : effectiveGamesNPrime;
    rawPost = solveSpecialRatingBisection(
      preEventRating,
      priorWeight,
      input.opponentRatings,
      clampedScore
    );
    baseChange = rawPost - preEventRating;
    notes.push(
      input.isUnrated || priorGames === 0
        ? `Unrated initial estimate uses age-based baseline R₀ = ${preEventRating} (USCF Special Formula).`
        : `Provisional Special Formula applied because prior games (${priorGames}) <= 8.`
    );
  } else {
    baseChange = kFactor * scoreDiff;
    if (input.useBonusRules && m >= 3) {
      bonusPoints = Math.max(0, baseChange - bonusThreshold);
    }
    rawPost = preEventRating + baseChange + bonusPoints;
    if (input.useBonusRules && m < 3) {
      notes.push("USCF Bonus rules require at least 3 games in the event (m < 3).");
    } else if (input.useBonusRules && bonusPoints > 0) {
      notes.push(
        `USCF Bonus triggered: base gain +${baseChange.toFixed(1)} exceeded threshold ${bonusThreshold.toFixed(1)} (B=${input.bonusMultiplier}·√${mPrime}), adding +${bonusPoints.toFixed(1)} bonus pts.`
      );
    } else if (input.useBonusRules) {
      notes.push(
        `USCF Bonus threshold is +${bonusThreshold.toFixed(1)} pts (B=${input.bonusMultiplier}·√${mPrime}); no bonus awarded.`
      );
    } else {
      notes.push("USCF Bonus rules disabled; showing base K·(S − E) change only.");
    }
  }

  const roundedPost = Math.round(rawPost);
  const floorApplied = roundedPost < effectiveFloor;
  const postEventRating = Math.max(effectiveFloor, roundedPost);
  const ratingChange = postEventRating - preEventRating;
  const performanceRating = computeTournamentPerformanceRating(
    input.opponentRatings,
    clampedScore
  );

  if (floorApplied) {
    notes.push(`Rating clamped at USCF floor (${effectiveFloor}).`);
  }

  return {
    preEventRating,
    postEventRating,
    ratingChange,
    formulaUsed: useSpecialFormula ? "special_provisional" : "standard",
    nStar,
    effectiveGamesNPrime,
    kFactor,
    gamesInEvent: m,
    actualScore: clampedScore,
    expectedScore,
    scoreDiff,
    baseChange,
    bonusThreshold,
    bonusPoints,
    floorApplied,
    performanceRating,
    opponents,
    notes,
  };
}
