import type { MaiaEloBucket } from "@/lib/chessTensor";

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

export interface EngineStatus {
  stockfish: "idle" | "loading" | "ready" | "missing" | "error";
  maia: "idle" | "loading" | "ready" | "missing" | "error";
  stockfishMessage?: string;
  maiaMessage?: string;
}

export interface MaiaAnalyzeRequest {
  type: "analyze";
  fen: string;
  elo: MaiaEloBucket;
  legalMoves: Array<{ uci: string; san: string }>;
}

export function formatStockfishScore(ev: StockfishEval | null): string {
  if (!ev) return "—";
  if (ev.scoreType === "mate") {
    return ev.scoreValue > 0 ? `#${ev.scoreValue}` : `-#${Math.abs(ev.scoreValue)}`;
  }
  const pawns = ev.scoreValue / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}
