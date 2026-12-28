import { Chess } from "chess.js";
import { cleanCastlingFen, mirrorUci } from "./chessTensor";

/**
 * Lc0 canonical input tensor layout: [1, 112, 8, 8]
 * - Planes 0..103: 8 history steps x 13 planes (us P,N,B,R,Q,K; them P,N,B,R,Q,K; repetitions)
 *   For single-FEN evaluation we populate T=0 and zero-fill older history slots.
 * - Plane 104: us can castle queenside
 * - Plane 105: us can castle kingside
 * - Plane 106: them can castle queenside
 * - Plane 107: them can castle kingside
 * - Plane 108: side to move (1 if black, 0 if white in canonical view)
 * - Plane 109: rule50 counter (normalized 0..1)
 * - Plane 110: all zeros
 * - Plane 111: all ones
 */
export const LC0_INPUT_PLANES = 112;
export const LC0_NUM_POLICY_MOVES = 1858;

const PIECE_ORDER: Record<string, number> = {
  p: 0,
  n: 1,
  b: 2,
  r: 3,
  q: 4,
  k: 5,
};

function squareToIndex(sq: string): number {
  const file = sq.charCodeAt(0) - 97;
  const rank = Number(sq[1]) - 1;
  return rank * 8 + file;
}

export function encodePositionForLc0(fen: string): {
  planes: Float32Array;
  mirrored: boolean;
} {
  const clean = cleanCastlingFen(fen);
  const parts = clean.split(/\s+/);
  const chess = new Chess(clean);
  const us = chess.turn(); // "w" | "b"
  const mirrored = us === "b";
  const planes = new Float32Array(LC0_INPUT_PLANES * 64);

  // Fill T=0 piece planes (0..11) from current side's perspective
  const board = chess.board();
  for (let row = 0; row < 8; row += 1) {
    const rank = 7 - row; // chess.board()[0] is rank 8
    for (let file = 0; file < 8; file += 1) {
      const piece = board[row][file];
      if (!piece) continue;
      const baseChannel = PIECE_ORDER[piece.type];
      const isUs = piece.color === us;
      const channel = isUs ? baseChannel : 6 + baseChannel;
      const mappedRank = mirrored ? 7 - rank : rank;
      planes[channel * 64 + mappedRank * 8 + file] = 1;
    }
  }

  // Castling planes (104..107)
  const castling = parts[2] ?? "-";
  const usQ = us === "w" ? castling.includes("Q") : castling.includes("q");
  const usK = us === "w" ? castling.includes("K") : castling.includes("k");
  const themQ = us === "w" ? castling.includes("q") : castling.includes("Q");
  const themK = us === "w" ? castling.includes("k") : castling.includes("K");

  if (usQ) planes.fill(1, 104 * 64, 105 * 64);
  if (usK) planes.fill(1, 105 * 64, 106 * 64);
  if (themQ) planes.fill(1, 106 * 64, 107 * 64);
  if (themK) planes.fill(1, 107 * 64, 108 * 64);

  // Plane 108: side to move indicator
  if (mirrored) planes.fill(1, 108 * 64, 109 * 64);

  // Plane 109: rule50 halfmove clock (scaled to [0, 1])
  const rule50 = Math.min(99, Math.max(0, Number(parts[4] ?? 0) || 0)) / 99;
  if (rule50 > 0) planes.fill(rule50, 109 * 64, 110 * 64);

  // Plane 110: all zeros (already 0)
  // Plane 111: all ones
  planes.fill(1, 111 * 64, 112 * 64);

  return { planes, mirrored };
}

/**
 * Generates Lc0's standard 1858-move policy index map:
 * Queen-like moves + knight moves + underpromotions (N, B, R) from White's canonical orientation.
 */
function buildLc0PolicyIndex(): Map<string, number> {
  const index = new Map<string, number>();
  let idx = 0;

  const files = "abcdefgh";
  const inBounds = (f: number, r: number) => f >= 0 && f < 8 && r >= 0 && r < 8;

  // Queen directions (8 dirs x up to 7 squares)
  const qDirs: Array<[number, number]> = [
    [0, 1],
    [1, 1],
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, -1],
    [-1, 0],
    [-1, 1],
  ];

  // Knight deltas
  const nDirs: Array<[number, number]> = [
    [1, 2],
    [2, 1],
    [2, -1],
    [1, -2],
    [-1, -2],
    [-2, -1],
    [-2, 1],
    [-1, 2],
  ];

  for (let r = 0; r < 8; r += 1) {
    for (let f = 0; f < 8; f += 1) {
      const from = `${files[f]}${r + 1}`;
      for (const [df, dr] of qDirs) {
        for (let step = 1; step <= 7; step += 1) {
          const nf = f + df * step;
          const nr = r + dr * step;
          if (!inBounds(nf, nr)) continue;
          const to = `${files[nf]}${nr + 1}`;
          const uci = `${from}${to}`;
          if (!index.has(uci)) {
            index.set(uci, idx);
            idx += 1;
          }
          // Default queen promotion shares non-underpromotion slot on rank 7->8
          if (r === 6 && nr === 7 && Math.abs(df) <= 1 && dr === 1) {
            index.set(`${uci}q`, index.get(uci)!);
          }
        }
      }
      for (const [df, dr] of nDirs) {
        const nf = f + df;
        const nr = r + dr;
        if (!inBounds(nf, nr)) continue;
        const to = `${files[nf]}${nr + 1}`;
        const uci = `${from}${to}`;
        if (!index.has(uci)) {
          index.set(uci, idx);
          idx += 1;
        }
      }
    }
  }

  // Underpromotions from rank 7 (r=6) to rank 8 (nr=7): n, b, r
  for (let f = 0; f < 8; f += 1) {
    const from = `${files[f]}7`;
    for (const df of [-1, 0, 1]) {
      const nf = f + df;
      if (!inBounds(nf, 7)) continue;
      const to = `${files[nf]}8`;
      for (const promo of ["n", "b", "r"]) {
        index.set(`${from}${to}${promo}`, idx);
        idx += 1;
      }
    }
  }

  return index;
}

export const LC0_MOVE_INDEX: Map<string, number> = buildLc0PolicyIndex();

export function lookupLc0MoveIndex(uci: string, mirrored: boolean): number | undefined {
  const key = mirrored ? mirrorUci(uci) : uci;
  const direct = LC0_MOVE_INDEX.get(key);
  if (direct !== undefined) return direct;
  if (key.length === 5 && key.endsWith("q")) {
    return LC0_MOVE_INDEX.get(key.slice(0, 4));
  }
  return undefined;
}

export function pickTopLc0Moves(
  policyLogits: Float32Array,
  legalMoves: Array<{ uci: string; san: string }>,
  mirrored: boolean,
  topK = 5
): Array<{ uci: string; san: string; logit: number; probability: number }> {
  const scored: Array<{ uci: string; san: string; logit: number }> = [];
  for (const m of legalMoves) {
    const idx = lookupLc0MoveIndex(m.uci, mirrored);
    if (idx !== undefined && idx < policyLogits.length) {
      scored.push({ uci: m.uci, san: m.san, logit: policyLogits[idx] });
    }
  }
  if (scored.length === 0) return [];
  const maxLogit = Math.max(...scored.map((s) => s.logit));
  const exps = scored.map((s) => Math.exp(s.logit - maxLogit));
  const sumExp = exps.reduce((a, b) => a + b, 0) || 1;
  return scored
    .map((s, i) => ({ ...s, probability: exps[i] / sumExp }))
    .sort((a, b) => b.probability - a.probability)
    .slice(0, topK);
}

export { squareToIndex };
