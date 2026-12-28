import { Chess } from "chess.js";
import { cleanCastlingFen, mirrorUci } from "./chessTensor";
import { LC0_ATTN_POLICY_MAP } from "./lc0PolicyMap";

/**
 * Lc0 canonical input tensor layout: [1, 112, 8, 8]
 * - Planes 0..103: 8 history steps x 13 planes (us P,N,B,R,Q,K; them P,N,B,R,Q,K; repetitions)
 *   For single-FEN evaluation we repeat the current position across T=0..7 so the history
 *   tensor matches what Lc0 expects (rather than appearing as an empty/invalid past).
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

  // Fill T=0..7 piece planes (0..103) from current side's perspective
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
      const sqOffset = mappedRank * 8 + file;
      for (let t = 0; t < 8; t += 1) {
        planes[(t * 13 + channel) * 64 + sqOffset] = 1;
      }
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
 * Looks up the exact Lc0 1858-move policy index using the official
 * LeelaChessZero/lc0 kAttnPolicyMap table (64*64 + 8*24).
 */
export function lookupLc0MoveIndex(uci: string, mirrored: boolean): number | undefined {
  const key = mirrored ? mirrorUci(uci) : uci;
  if (key.length < 4) return undefined;
  const fromFile = key.charCodeAt(0) - 97;
  const fromRank = Number(key[1]) - 1;
  const toFile = key.charCodeAt(2) - 97;
  const toRank = Number(key[3]) - 1;
  if (
    fromFile < 0 || fromFile > 7 || fromRank < 0 || fromRank > 7 ||
    toFile < 0 || toFile > 7 || toRank < 0 || toRank > 7
  ) {
    return undefined;
  }

  const fromSq = fromRank * 8 + fromFile;
  const toSq = toRank * 8 + toFile;
  const promo = key.length >= 5 ? key[4].toLowerCase() : "";

  // Promotions from rank 7 (index 6) to rank 8 (index 7):
  // Default queen promotion shares the base (from, to) slot in Lc0's attention map.
  // Underpromotions (n, b, r) occupy the tail 8*24 entries at offset 4096.
  if (promo && promo !== "q" && fromRank === 6 && toRank === 7) {
    const df = toFile - fromFile; // -1, 0, +1
    const dirIdx = df === -1 ? 0 : df === 0 ? 1 : 2;
    const promoIdx = promo === "q" ? 0 : promo === "r" ? 1 : promo === "b" ? 2 : 3;
    const rawIdx = 4096 + fromFile * 24 + (promoIdx - 1) * 8 + dirIdx;
    const mapped = LC0_ATTN_POLICY_MAP[rawIdx];
    if (mapped !== undefined && mapped >= 0) return mapped;
  }

  const mapped = LC0_ATTN_POLICY_MAP[fromSq * 64 + toSq];
  return mapped !== undefined && mapped >= 0 ? mapped : undefined;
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
