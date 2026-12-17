export const MAIA_ELO_BUCKETS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900] as const;
export type MaiaEloBucket = (typeof MAIA_ELO_BUCKETS)[number];

const PIECE_CHANNEL: Record<string, number> = {
  p: 0,
  n: 1,
  b: 2,
  r: 3,
  q: 4,
  k: 5,
};

export const MAIA_BOARD_TENSOR_SIZE = 18 * 8 * 8;

export interface EncodedMaiaPosition {
  /** Float32 [18, 8, 8] in side-to-move-is-White frame (rank 0 = rank '1', file 0 = 'a'). */
  planes: Float32Array;
  /** True when Black is to move (board mirrored vertically; legal UCIs must be mirrored for lookup). */
  mirrored: boolean;
}

function squareIndex(name: string): number {
  const file = name.charCodeAt(0) - 97;
  const rank = name.charCodeAt(1) - 49;
  if (name.length !== 2 || file < 0 || file > 7 || rank < 0 || rank > 7) {
    throw new Error(`Invalid square: ${name}`);
  }
  return rank * 8 + file;
}

/**
 * Mirrors a UCI move vertically (e.g. e7e5 <-> e2e4), preserving any promotion suffix.
 */
export function mirrorUci(uci: string): string {
  const mirrorSq = (sq: string) => sq[0] + String(9 - Number(sq[1]));
  return mirrorSq(uci.slice(0, 2)) + mirrorSq(uci.slice(2, 4)) + uci.slice(4);
}

/**
 * Drops castling rights whose king or rook are no longer on their starting squares,
 * matching python-chess Board.clean_castling_rights.
 */
export function cleanCastlingFen(fen: string): string {
  const fields = fen.trim().split(/\s+/);
  const placement = fields[0] ?? "";
  const castling = fields[2];
  if (!castling || castling === "-" || !/^[KQkq]+$/.test(castling)) {
    return fields.join(" ");
  }

  const rows = placement.split("/");
  const at = (rank: number, file: number): string | null => {
    const row = rows[7 - rank];
    if (!row) return null;
    let f = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") {
        f += Number(ch);
      } else {
        if (f === file) return ch;
        f += 1;
      }
      if (f > file) return null;
    }
    return null;
  };

  const keep = [...castling].filter((flag) => {
    const white = flag === flag.toUpperCase();
    const rank = white ? 0 : 7;
    const rookFile = flag.toLowerCase() === "k" ? 7 : flag.toLowerCase() === "q" ? 0 : -1;
    return (
      rookFile >= 0 &&
      at(rank, 4) === (white ? "K" : "k") &&
      at(rank, rookFile) === (white ? "R" : "r")
    );
  });

  fields[2] = keep.length ? keep.join("") : "-";
  return fields.join(" ");
}

/**
 * Encodes a FEN position into a Maia-2 [18, 8, 8] float32 tensor matching
 * maia2.utils.board_to_tensor (side-to-move mirrored to White when Black is to move).
 */
export function encodePositionForMaia(fen: string): EncodedMaiaPosition {
  const fields = fen.trim().split(/\s+/);
  const [placement, turn, castling = "-", ep = "-"] = fields;
  if (!placement || (turn !== "w" && turn !== "b")) {
    throw new Error(`Invalid FEN: ${fen}`);
  }
  const mirrored = turn === "b";

  const board: (string | null)[] = new Array(64).fill(null);
  const rows = placement.split("/");
  if (rows.length !== 8) {
    throw new Error(`Invalid FEN placement: ${fen}`);
  }

  rows.forEach((row, i) => {
    const rank = 7 - i;
    let file = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
      } else {
        if (!(ch.toLowerCase() in PIECE_CHANNEL) || file > 7) {
          throw new Error(`Invalid FEN placement: ${fen}`);
        }
        board[rank * 8 + file] = ch;
        file += 1;
      }
    }
    if (file !== 8) {
      throw new Error(`Invalid FEN placement: ${fen}`);
    }
  });

  const hasRight = (flag: string): boolean => {
    if (!castling.includes(flag)) return false;
    const white = flag === flag.toUpperCase();
    const king = white ? "K" : "k";
    const rook = white ? "R" : "r";
    const back = white ? 0 : 56;
    const rookSq = back + (flag.toLowerCase() === "k" ? 7 : 0);
    return board[back + 4] === king && board[rookSq] === rook;
  };

  const rights = mirrored
    ? [hasRight("k"), hasRight("q"), hasRight("K"), hasRight("Q")]
    : [hasRight("K"), hasRight("Q"), hasRight("k"), hasRight("q")];

  const planes = new Float32Array(MAIA_BOARD_TENSOR_SIZE);
  for (let sq = 0; sq < 64; sq++) {
    const piece = board[sq];
    if (!piece) continue;
    const isWhite = piece === piece.toUpperCase();
    const own = mirrored ? !isWhite : isWhite;
    const target = mirrored ? sq ^ 56 : sq;
    const channel = PIECE_CHANNEL[piece.toLowerCase()]! + (own ? 0 : 6);
    planes[channel * 64 + target] = 1.0;
  }

  // Plane 12: side-to-move (always 1.0 because Black positions are mirrored to White)
  planes.fill(1.0, 12 * 64, 13 * 64);

  rights.forEach((enabled, idx) => {
    if (enabled) {
      planes.fill(1.0, (13 + idx) * 64, (14 + idx) * 64);
    }
  });

  if (ep !== "-") {
    const sq = squareIndex(ep);
    planes[17 * 64 + (mirrored ? sq ^ 56 : sq)] = 1.0;
  }

  return { planes, mirrored };
}

/**
 * Convenience helper returning just the [18, 8, 8] float32 buffer.
 */
export function encodeFenToMaiaTensor(fen: string): Float32Array {
  return encodePositionForMaia(fen).planes;
}

/**
 * Maps an Elo rating to Maia-2's 11 discrete skill buckets:
 * <1100 -> 0, [1100,1200) -> 1, ..., [1900,2000) -> 9, >=2000 -> 10.
 */
export function eloToBucketIndex(elo: number): number {
  if (!Number.isFinite(elo)) return 5;
  if (elo < 1100) return 0;
  if (elo >= 2000) return 10;
  return Math.floor((elo - 1100) / 100) + 1;
}

/**
 * Computes softmax probabilities over candidate legal moves.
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
