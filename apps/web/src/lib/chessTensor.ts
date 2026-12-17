export const MAIA_ELO_BUCKETS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900] as const;
export type MaiaEloBucket = (typeof MAIA_ELO_BUCKETS)[number];

const PIECE_TO_PLANE: Record<string, number> = {
  P: 0,
  N: 1,
  B: 2,
  R: 3,
  Q: 4,
  K: 5,
  p: 6,
  n: 7,
  b: 8,
  r: 9,
  q: 10,
  k: 11,
};

/**
 * Encodes a FEN position into a Maia-2 compatible [1, 18, 8, 8] float32 tensor.
 * Planes 0-5:   Side-to-move pieces (P, N, B, R, Q, K)
 * Planes 6-11:  Opponent pieces (p, n, b, r, q, k)
 * Plane 12:     Side-to-move flag (1 if White, 0 if Black)
 * Planes 13-16: Castling rights (K, Q, k, q) oriented from side-to-move
 * Plane 17:     En-passant target square (if any)
 */
export function encodeFenToMaiaTensor(fen: string): Float32Array {
  const tensor = new Float32Array(1 * 18 * 8 * 8);
  const parts = fen.trim().split(/\s+/);
  const placement = parts[0] ?? "";
  const turn = parts[1] ?? "w";
  const castling = parts[2] ?? "-";
  const ep = parts[3] ?? "-";
  const isBlack = turn === "b";

  const rows = placement.split("/");
  for (let rank = 0; rank < 8; rank++) {
    const rowStr = rows[rank] ?? "";
    let file = 0;
    for (const ch of rowStr) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
        continue;
      }
      const rawPlane = PIECE_TO_PLANE[ch];
      if (rawPlane !== undefined && file < 8) {
        const plane = isBlack ? (rawPlane < 6 ? rawPlane + 6 : rawPlane - 6) : rawPlane;
        const r = isBlack ? 7 - rank : rank;
        tensor[plane * 64 + r * 8 + file] = 1.0;
      }
      file += 1;
    }
  }

  // Plane 12: turn indicator (1 for White, 0 for Black)
  const turnVal = isBlack ? 0.0 : 1.0;
  for (let i = 0; i < 64; i++) {
    tensor[12 * 64 + i] = turnVal;
  }

  // Planes 13-16: castling rights oriented to side-to-move
  const rights = isBlack
    ? [
        castling.includes("k"),
        castling.includes("q"),
        castling.includes("K"),
        castling.includes("Q"),
      ]
    : [
        castling.includes("K"),
        castling.includes("Q"),
        castling.includes("k"),
        castling.includes("q"),
      ];

  rights.forEach((enabled, idx) => {
    if (!enabled) return;
    const offset = (13 + idx) * 64;
    for (let i = 0; i < 64; i++) {
      tensor[offset + i] = 1.0;
    }
  });

  // Plane 17: en-passant target square
  if (ep !== "-" && ep.length === 2) {
    const file = ep.charCodeAt(0) - 97;
    const rankNum = Number(ep[1]);
    if (file >= 0 && file < 8 && rankNum >= 1 && rankNum <= 8) {
      const rank = 8 - rankNum;
      const r = isBlack ? 7 - rank : rank;
      tensor[17 * 64 + r * 8 + file] = 1.0;
    }
  }

  return tensor;
}

/**
 * Maps an Elo rating to the discrete bucket index expected by Maia-2.
 */
export function eloToBucketIndex(elo: number): number {
  const clamped = Math.max(1100, Math.min(1900, elo));
  return Math.round((clamped - 1100) / 100);
}

/**
 * Computes softmax probabilities over a subset of candidate legal moves.
 */
export function softmaxLegalLogits(
  items: Array<{ uci: string; san: string; logit: number }>
): Array<{ uci: string; san: string; probability: number }> {
  if (items.length === 0) return [];
  const maxLogit = Math.max(...items.map((x) => x.logit));
  const exps = items.map((x) => Math.exp(x.logit - maxLogit));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return items
    .map((x, idx) => ({
      uci: x.uci,
      san: x.san,
      probability: exps[idx] / sum,
    }))
    .sort((a, b) => b.probability - a.probability);
}
