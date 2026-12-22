import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAgeInitialRating,
  computeNStar,
  computeTournamentPerformanceRating,
  estimateUscfRating,
  parseOpponentRatingsInput,
  specialLinearExpectancy,
  standardWinExpectancy,
} from '/tmp/chessopreps-web-test/lib/uscfRating.js';

test('computeAgeInitialRating follows USCF age table boundaries', () => {
  assert.equal(computeAgeInitialRating(1), 100);
  assert.equal(computeAgeInitialRating(2), 100);
  assert.equal(computeAgeInitialRating(10), 500);
  assert.equal(computeAgeInitialRating(20), 1000);
  assert.equal(computeAgeInitialRating(26), 1300);
  assert.equal(computeAgeInitialRating(40), 1300);
});

test('computeNStar caps at 50 for ratings above 2355 and follows formula below', () => {
  assert.equal(computeNStar(2400), 50);
  assert.equal(computeNStar(2356), 50);
  const n1500 = computeNStar(1500);
  assert.ok(n1500 > 16 && n1500 < 18, `Expected ~17.17 at 1500, got ${n1500}`);
  const n2000 = computeNStar(2000);
  assert.ok(n2000 > n1500, 'Higher rating gives larger effective games N*');
});

test('parseOpponentRatingsInput parses comma, space, and newline delimited ratings and skips invalid tokens', () => {
  const parsed = parseOpponentRatingsInput('1520, 1645\n1710 abc 50 1820; 1490');
  assert.deepEqual(parsed.ratings, [1520, 1645, 1710, 1820, 1490]);
  assert.deepEqual(parsed.ignoredTokens, ['abc', '50']);
});

test('standardWinExpectancy and specialLinearExpectancy behave monotonically', () => {
  assert.equal(standardWinExpectancy(1600, 1600), 0.5);
  assert.ok(Math.abs(standardWinExpectancy(2000, 1600) - 10 / 11) < 1e-6);
  assert.equal(specialLinearExpectancy(1600, 1600), 0.5);
  assert.equal(specialLinearExpectancy(2000, 1600), 1);
  assert.equal(specialLinearExpectancy(1200, 1600), 0);
});

test('estimateUscfRating uses special provisional formula for unrated and N <= 8 players', () => {
  const unratedResult = estimateUscfRating({
    isUnrated: true,
    currentRating: 0,
    age: 20,
    totalGamesPlayed: 0,
    score: 3,
    opponentRatings: [1200, 1300, 1400, 1500],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 0,
  });

  assert.equal(unratedResult.preEventRating, 1000);
  assert.equal(unratedResult.formulaUsed, 'special_provisional');
  assert.equal(unratedResult.bonusPoints, 0);
  assert.ok(unratedResult.postEventRating > 1300, 'Strong score against 1350 avg pushes rating up');

  const provisionalResult = estimateUscfRating({
    isUnrated: false,
    currentRating: 1200,
    age: 25,
    totalGamesPlayed: 6,
    score: 3.5,
    opponentRatings: [1400, 1450, 1500, 1550],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 0,
  });
  assert.equal(provisionalResult.formulaUsed, 'special_provisional');
  assert.ok(provisionalResult.postEventRating > 1200);
});

test('estimateUscfRating applies standard K-factor and USCF bonus rule when threshold exceeded', () => {
  const baseInput = {
    isUnrated: false,
    currentRating: 1500,
    age: 28,
    totalGamesPlayed: 40,
    score: 4.5,
    opponentRatings: [1650, 1700, 1750, 1800, 1850],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 1400,
  };

  const withBonus = estimateUscfRating(baseInput);
  const withoutBonus = estimateUscfRating({ ...baseInput, useBonusRules: false });

  assert.equal(withBonus.formulaUsed, 'standard');
  assert.ok(withBonus.bonusThreshold - 10 * Math.sqrt(5) < 1e-6);
  assert.ok(withBonus.bonusPoints > 0, '4.5/5 vs 1750 avg must trigger USCF bonus');
  assert.ok(withBonus.postEventRating > withoutBonus.postEventRating);
  assert.equal(
    withBonus.postEventRating - withoutBonus.postEventRating,
    Math.round(withBonus.baseChange + withBonus.bonusPoints) - Math.round(withoutBonus.baseChange)
  );
});

test('estimateUscfRating respects rating floor and 100 minimum', () => {
  const floored = estimateUscfRating({
    isUnrated: false,
    currentRating: 1410,
    age: 35,
    totalGamesPlayed: 80,
    score: 0,
    opponentRatings: [1200, 1250, 1300, 1350],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 1400,
  });
  assert.equal(floored.floorApplied, true);
  assert.equal(floored.postEventRating, 1400);

  const tpr = computeTournamentPerformanceRating([1600, 1600, 1600, 1600], 2);
  assert.equal(tpr, 1600);
});

test('estimateUscfRating requires m >= 3 for bonus and never inflates rating via higher floor', () => {
  const twoGames = estimateUscfRating({
    isUnrated: false,
    currentRating: 1500,
    age: 28,
    totalGamesPlayed: 20,
    score: 2,
    opponentRatings: [1800, 1850],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 0,
  });
  assert.equal(twoGames.bonusPoints, 0);

  const highFloorLoss = estimateUscfRating({
    isUnrated: false,
    currentRating: 1300,
    age: 28,
    totalGamesPlayed: 30,
    score: 0,
    opponentRatings: [1200, 1250, 1300, 1350],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: 1400,
  });
  assert.ok(highFloorLoss.postEventRating <= 1300, 'Floor above preEventRating must not grant points for losing');
});
