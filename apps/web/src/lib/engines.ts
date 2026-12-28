import type { MaiaEloBucket } from "./chessTensor";

export interface StockfishEval {
  depth: number;
  scoreType: "cp" | "mate";
  scoreValue: number;
  bestMoveUci: string | null;
  pv: string[];
}

export interface MaiaMovePrediction {
  uci: string;
  san: string;
  probability: number;
}

export interface TrapAlert {
  humanMoveSan: string;
  humanProbability: number;
  expectedSan: string;
  reason: string;
}

export type AnalysisEngineId = "stockfish" | "lc0";

export type SingleEngineState = "idle" | "loading" | "ready" | "missing" | "error";

export interface EngineStatus {
  stockfish: SingleEngineState;
  lc0?: SingleEngineState;
  maia: SingleEngineState;
  stockfishMessage?: string;
  lc0Message?: string;
  maiaMessage?: string;
}

/**
 * Converts an Lc0 value-head Q estimate in [-1, 1] (side-to-move perspective)
 * to centipawns using the standard Lc0 tangent scaling formula.
 */
export function lc0QToCp(q: number): number {
  const clamped = Math.max(-0.99, Math.min(0.99, q));
  const raw = Math.round(111.714 * Math.tan(1.5620688421 * clamped));
  return Math.max(-1500, Math.min(1500, raw));
}

export interface MaiaAnalyzeRequest {
  type: "analyze";
  fen: string;
  elo: MaiaEloBucket;
  legalMoves: Array<{ uci: string; san: string }>;
}

/**
 * Normalizes a side-to-move Stockfish score into White's perspective (+ = White better).
 */
export function normalizeScoreForWhite(
  ev: StockfishEval | null,
  turn: "w" | "b"
): StockfishEval | null {
  if (!ev) return null;
  if (turn === "w") return ev;
  return {
    ...ev,
    scoreValue: -ev.scoreValue,
  };
}

export function formatStockfishScore(ev: StockfishEval | null): string {
  if (!ev) return "—";
  if (ev.scoreType === "mate") {
    return ev.scoreValue > 0 ? `+M${ev.scoreValue}` : `-M${Math.abs(ev.scoreValue)}`;
  }
  const pawns = ev.scoreValue / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}
