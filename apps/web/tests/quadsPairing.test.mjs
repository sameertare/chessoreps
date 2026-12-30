import assert from "node:assert/strict";
import test from "node:test";
import {
  buildQuadGroups,
  computeQuadStandings,
} from "/tmp/chessopreps-web-test/lib/quadsPairing.js";

function makePlayers(ratings) {
  return ratings.map((rating, idx) => ({
    id: `p${idx + 1}`,
    startRank: idx + 1,
    name: `Player ${idx + 1}`,
    rating,
    score: 0,
    colorHistory: [],
    opponentsPlayed: [],
    byeRequests: {},
  }));
}

test("buildQuadGroups splits by rating into quads of 4 with remainder rules", () => {
  assert.deepEqual(
    buildQuadGroups(makePlayers([2000, 1900, 1800, 1700, 1600, 1500, 1400, 1300])).map((g) => g.players.length),
    [4, 4]
  );
  // Remainder 3 -> own trio
  assert.deepEqual(
    buildQuadGroups(makePlayers([2000, 1900, 1800, 1700, 1600, 1500, 1400])).map((g) => g.players.length),
    [4, 3]
  );
  // Remainder 1 -> absorbed into last quad (5)
  assert.deepEqual(
    buildQuadGroups(makePlayers([2000, 1900, 1800, 1700, 1600, 1500, 1400, 1300, 1200])).map((g) => g.players.length),
    [4, 5]
  );
  // Remainder 2 -> absorbed into last quad (6)
  assert.deepEqual(
    buildQuadGroups(makePlayers([2000, 1900, 1800, 1700, 1600, 1500])).map((g) => g.players.length),
    [6]
  );
});

test("buildQuadGroups generates unique round-robin pairings for a quad of 4", () => {
  const [q] = buildQuadGroups(makePlayers([2000, 1900, 1800, 1700]));
  assert.equal(q.totalRounds, 3);
  assert.equal(q.pairings.length, 6);
  const pairs = new Set(
    q.pairings.map((p) => [p.whiteId, p.blackId].sort().join("-"))
  );
  assert.equal(pairs.size, 6);
});

test("computeQuadStandings computes points and Sonneborn-Berger tiebreak", () => {
  const [q] = buildQuadGroups(makePlayers([2000, 1900, 1800, 1700]));
  const results = {};
  for (const p of q.pairings) {
    // p1 beats everyone
    const key = `${q.quadNumber}-${p.round}-${p.board}`;
    if (p.whiteId === "p1") results[key] = "1-0";
    else if (p.blackId === "p1") results[key] = "0-1";
    else results[key] = "1/2-1/2";
  }
  const standings = computeQuadStandings(q, results);
  assert.equal(standings[0].player.id, "p1");
  assert.equal(standings[0].points, 3);
  assert.equal(standings[0].wins, 3);
  assert.equal(standings[0].sonnebornBerger, 3);
});
