import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFideKFactor,
  estimateFideRating,
  fideDpFromScorePct,
  fideExpectedScore,
} from "/tmp/chessopreps-web-test/lib/fideRating.js";

test("fideExpectedScore caps rating difference at 400 points", () => {
  assert.equal(fideExpectedScore(1800, 1800), 0.5);
  const atCap = fideExpectedScore(1500, 1900);
  const beyondCap = fideExpectedScore(1500, 2400);
  assert.equal(atCap, beyondCap);
  assert.ok(atCap < 0.1 && atCap > 0.08);
});

test("computeFideKFactor follows FIDE B.02 thresholds", () => {
  assert.equal(computeFideKFactor(1600, 25, 10, false).kFactor, 40);
  assert.equal(computeFideKFactor(1900, 16, 100, false).kFactor, 40);
  assert.equal(computeFideKFactor(2300, 16, 100, false).kFactor, 20);
  assert.equal(computeFideKFactor(1900, 25, 50, false).kFactor, 20);
  assert.equal(computeFideKFactor(2400, 25, 50, false).kFactor, 10);
  assert.equal(computeFideKFactor(2250, 30, 100, true).kFactor, 10);
});

test("fideDpFromScorePct handles 50%, 100%, 0%, and symmetry", () => {
  assert.equal(fideDpFromScorePct(0.5), 0);
  assert.equal(fideDpFromScorePct(1.0), 800);
  assert.equal(fideDpFromScorePct(0.0), -800);
  assert.equal(fideDpFromScorePct(0.75), -fideDpFromScorePct(0.25));
});

test("estimateFideRating calculates expected score, delta, and performance rating", () => {
  const res = estimateFideRating({
    currentRating: 1800,
    age: 28,
    totalGamesPlayed: 60,
    everReached2400: false,
    score: 3.5,
    opponentRatings: [1750, 1800, 1850, 1900, 1700],
  });
  assert.equal(res.kFactor, 20);
  assert.equal(res.gamesCount, 5);
  assert.equal(res.avgOpponentRating, 1800);
  assert.ok(res.newRating > 1800);
  assert.equal(res.performanceRating, 1800 + fideDpFromScorePct(0.7));
});
