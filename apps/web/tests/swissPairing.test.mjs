import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRoundResults,
  generateSwissPairings,
  parseByeRequestsCell,
  parseTournamentTable,
  sortStandings,
} from "/tmp/chessopreps-web-test/lib/swissPairing.js";

test("parseTournamentTable handles copied website headers, crosstable rounds, and bye requests", () => {
  const sample = [
    "Autumn Open 2026 - Open Section",
    "Rk.\tName\tFED\tRtg\tPts.\t1.Rd\t2.Rd\tBye Request",
    "1\tGM Carlsen, Magnus\tNOR\t2830\t2.0\t5w1\t3b1\t-",
    "2\tNakamura, Hikaru\tUSA\t2802\t1.5\t6b1\t4w½\tR3",
    "3\tCaruana, Fabiano\tUSA\t2795\t1.0\t7w1\t1w0\t",
    "4\tGukesh D\tIND\t2783\t1.5\t8b1\t2b½\tR4(0.5)",
    "5\tPraggnanandhaa R\tIND\t2750\t1.0\t1b0\t7b1\t",
    "6\tFirouzja, Alireza\tFRA\t2760\t0.5\t2w0\t8w½\t3(0)",
    "7\tSo, Wesley\tUSA\t2755\t0.0\t3b0\t5w0\t",
    "8\tKeymer, Vincent\tGER\t2730\t0.5\t4w0\t6b½\t",
  ].join("\n");

  const parsed = parseTournamentTable(sample, 3);
  assert.equal(parsed.columns.delimiter, "tab");
  assert.equal(parsed.columns.headerLineIndex, 1);
  assert.equal(parsed.players.length, 8);
  assert.equal(parsed.inferredRound, 3);
  assert.equal(parsed.columns.mappedColumns["Rank"], "Rk.");
  assert.equal(parsed.columns.mappedColumns["Player"], "Name");
  assert.equal(parsed.columns.mappedColumns["Rating"], "Rtg");
  assert.equal(parsed.columns.mappedColumns["Score"], "Pts.");
  assert.equal(parsed.columns.mappedColumns["Bye Req"], "Bye Request");

  const magnus = parsed.players[0];
  assert.equal(magnus.title, "GM");
  assert.equal(magnus.name, "Carlsen, Magnus");
  assert.deepEqual(magnus.colorHistory, ["W", "B"]);
  assert.deepEqual(magnus.opponentsPlayed, ["p-5", "p-3"]);

  const hikaru = parsed.players[1];
  assert.equal(hikaru.byeRequests[3], "half");

  const gukesh = parsed.players[3];
  assert.equal(gukesh.byeRequests[3], undefined);
  assert.equal(gukesh.byeRequests[4], "half");

  const alireza = parsed.players[5];
  assert.equal(alireza.byeRequests[3], "zero");
});

test("parseByeRequestsCell parses multi-round bye tokens", () => {
  const map = parseByeRequestsCell("Rd 2, R4(0), R5(1)", 3);
  assert.equal(map[2], "half");
  assert.equal(map[4], "zero");
  assert.equal(map[5], "full");
  assert.equal(map[3], undefined);
});

test("generateSwissPairings respects round bye requests, odd pairing bye, and avoids rematches", () => {
  const sample = [
    "No | Player | Rating | Score | R1 | R2 | Byes",
    "1 | Alpha | 2400 | 2.0 | 5w1 | 3b1 | ",
    "2 | Bravo | 2300 | 1.5 | 6b1 | 4w½ | R3",
    "3 | Charlie | 2200 | 1.0 | 7w1 | 1w0 | ",
    "4 | Delta | 2100 | 1.5 | 8b1 | 2b½ | ",
    "5 | Echo | 2000 | 1.0 | 1b0 | 7b1 | ",
    "6 | Foxtrot | 1900 | 0.5 | 2w0 | 8w½ | ",
    "7 | Golf | 1800 | 0.0 | 3b0 | 5w0 | ",
    "8 | Hotel | 1700 | 0.5 | 4w0 | 6b½ | ",
  ].join("\n");

  const { players } = parseTournamentTable(sample, 3);
  const res = generateSwissPairings(players, 3, {
    accelerated: false,
    acceleratedRounds: 2,
    forbidRepeatOpponents: true,
    oddByePoints: 1,
  });

  // Bravo gets requested R3 half-point bye -> 7 remaining -> Golf (0.0) gets forced pairing bye -> 3 boards
  assert.equal(res.pairings.length, 3);
  const byeIds = res.byes.map((b) => `${b.player.name}:${b.type}:${b.pointsAwarded}`);
  assert.ok(byeIds.includes("Bravo:half:0.5"));
  assert.ok(byeIds.includes("Golf:pairing_bye:1"));
  for (const board of res.pairings) {
    assert.equal(board.isRepeatOpponent, false);
  }
});

test("generateSwissPairings distinguishes standard vs accelerated Swiss Round 1", () => {
  const players = Array.from({ length: 8 }, (_, idx) => ({
    id: `p-${idx + 1}`,
    startRank: idx + 1,
    name: `Seed ${idx + 1}`,
    rating: 2600 - idx * 50,
    score: 0,
    opponentsPlayed: [],
    colorHistory: [],
    byeRequests: {},
    hadFullBye: false,
  }));

  const standard = generateSwissPairings(players, 1, {
    accelerated: false,
    acceleratedRounds: 2,
    forbidRepeatOpponents: true,
    oddByePoints: 1,
  });
  // Standard Swiss R1 pairs 1-5, 2-6, 3-7, 4-8
  const stdPairs = standard.pairings.map((p) =>
    [p.white.player.startRank, p.black.player.startRank].sort((a, b) => a - b).join("-")
  );
  assert.deepEqual(stdPairs, ["1-5", "2-6", "3-7", "4-8"]);
  assert.equal(standard.acceleratedApplied, false);

  const accel = generateSwissPairings(players, 1, {
    accelerated: true,
    acceleratedRounds: 2,
    forbidRepeatOpponents: true,
    oddByePoints: 1,
  });
  // Accelerated Swiss R1 gives top 4 (+1.0) so pairs 1-3, 2-4, 5-7, 6-8
  const accPairs = accel.pairings.map((p) =>
    [p.white.player.startRank, p.black.player.startRank].sort((a, b) => a - b).join("-")
  );
  assert.deepEqual(accPairs, ["1-3", "2-4", "5-7", "6-8"]);
  assert.equal(accel.acceleratedApplied, true);
  assert.equal(accel.acceleratedCutoffCount, 4);
});

test("applyRoundResults updates scores, colors, byes, and produces clean Round 2 pairings", () => {
  const startList = [
    "No\tName\tRtg\tBye Req",
    "1\tPlayer A\t2400\t",
    "2\tPlayer B\t2300\t",
    "3\tPlayer C\t2200\t",
    "4\tPlayer D\t2100\t",
    "5\tPlayer E\t2000\t",
    "6\tPlayer F\t1900\tR2(0.5)",
  ].join("\n");

  const { players: r1Players } = parseTournamentTable(startList, 1);
  const r1 = generateSwissPairings(r1Players, 1, {
    accelerated: false,
    acceleratedRounds: 2,
    forbidRepeatOpponents: true,
    oddByePoints: 1,
  });
  assert.equal(r1.pairings.length, 3);

  const resultsR1 = { 1: "1-0", 2: "1/2-1/2", 3: "0-1" };
  const afterR1 = applyRoundResults(r1Players, r1, resultsR1);
  const standingsR1 = sortStandings(afterR1);
  assert.equal(standingsR1[0].score, 1);

  const r2 = generateSwissPairings(afterR1, 2, {
    accelerated: false,
    acceleratedRounds: 2,
    forbidRepeatOpponents: true,
    oddByePoints: 1,
  });
  // Player F has R2(0.5) requested bye -> 5 active -> forced odd pairing bye -> 2 boards, 2 byes
  assert.equal(r2.pairings.length, 2);
  assert.equal(r2.byes.length, 2);
  for (const board of r2.pairings) {
    assert.equal(board.isRepeatOpponent, false);
  }
});

test("parseTournamentTable handles CSV with title row and disambiguates duplicate startRank", () => {
  const csvWithTitle = [
    "Winter Classic Section A",
    "Rk,Name,Rtg,Pts,Bye",
    "1,Alpha Player,2200,1.0,-",
    "1,Beta Player,2100,1.0,-",
    "2,Gamma Player,2000,0.5,R2",
  ].join("\n");

  const parsed = parseTournamentTable(csvWithTitle, 2);
  assert.equal(parsed.columns.delimiter, "csv");
  assert.equal(parsed.players.length, 3);
  const ids = new Set(parsed.players.map((p) => p.id));
  assert.equal(ids.size, 3);
});
