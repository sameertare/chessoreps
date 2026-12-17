import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "../node_modules/chess.js/dist/esm/chess.js";
import {
  cleanCastlingFen,
  eloToBucketIndex,
  encodePositionForMaia,
  mirrorUci,
  softmaxLegalLogits,
} from "/tmp/chessopreps-web-test/lib/chessTensor.js";
import {
  formatStockfishScore,
  normalizeScoreForWhite,
} from "/tmp/chessopreps-web-test/lib/engines.js";
import { MAIA_ALL_MOVES, MAIA_MOVE_INDEX } from "/tmp/chessopreps-web-test/lib/maiaVocab.js";

test("MAIA_MOVE_INDEX contains 1880 moves and maps legal moves", () => {
  assert.equal(MAIA_ALL_MOVES.length, 1880);
  assert.equal(MAIA_MOVE_INDEX.size, 1880);
  assert.ok(MAIA_MOVE_INDEX.has("e2e4"));
  assert.ok(MAIA_MOVE_INDEX.has("e7e8q"));
});

test("encodePositionForMaia mirrors Black-to-move positions vertically", () => {
  const startWhite = encodePositionForMaia(
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
  );
  assert.equal(startWhite.mirrored, false);
  assert.equal(startWhite.planes.length, 18 * 8 * 8);
  // Plane 12 is always 1.0 in side-to-move-is-White frame
  assert.equal(startWhite.planes[12 * 64], 1.0);

  const afterE4 = encodePositionForMaia(
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
  );
  assert.equal(afterE4.mirrored, true);
  assert.equal(afterE4.planes[12 * 64], 1.0);
  assert.equal(mirrorUci("e7e5"), "e2e4");
  assert.equal(mirrorUci("a7a8q"), "a2a1q");

  const chess = new Chess("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  for (const m of chess.moves({ verbose: true })) {
    const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
    assert.ok(MAIA_MOVE_INDEX.has(mirrorUci(uci)), `Missing mirrored move: ${uci}`);
  }
});

test("cleanCastlingFen strips invalid castling flags and eloToBucketIndex clamps", () => {
  assert.equal(
    cleanCastlingFen("r3k2r/8/8/8/8/8/8/R3K3 w KQkq - 0 1"),
    "r3k2r/8/8/8/8/8/8/R3K3 w Qkq - 0 1"
  );
  assert.equal(eloToBucketIndex(900), 0);
  assert.equal(eloToBucketIndex(1500), 5);
  assert.equal(eloToBucketIndex(2100), 10);
});

test("softmaxLegalLogits normalizes and sorts probabilities descending", () => {
  const res = softmaxLegalLogits([
    { uci: "e2e4", san: "e4", logit: 2.0 },
    { uci: "d2d4", san: "d4", logit: 1.0 },
  ]);
  assert.equal(res[0].uci, "e2e4");
  assert.ok(Math.abs(res[0].probability + res[1].probability - 1.0) < 1e-6);
});

test("normalizeScoreForWhite and formatStockfishScore handle black perspective and mates", () => {
  const blackEval = normalizeScoreForWhite(
    { depth: 14, scoreType: "cp", scoreValue: -35, bestMoveUci: "c7c5", pv: [] },
    "b"
  );
  assert.equal(blackEval?.scoreValue, 35);
  assert.equal(formatStockfishScore(blackEval), "+0.35");
  assert.equal(
    formatStockfishScore({ depth: 10, scoreType: "mate", scoreValue: -2, bestMoveUci: null, pv: [] }),
    "-M2"
  );
});
