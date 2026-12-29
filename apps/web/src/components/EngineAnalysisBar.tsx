"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import {
  cleanCastlingFen,
  MAIA_ELO_BUCKETS,
  type MaiaEloBucket,
} from "@/lib/chessTensor";
import {
  formatStockfishScore,
  normalizeScoreForWhite,
  type EngineStatus,
  type MaiaMovePrediction,
  type StockfishEval,
  type TrapAlert,
} from "@/lib/engines";

interface EngineAnalysisBarProps {
  fen: string;
  expectedMoveUci: string;
  expectedMoveSan: string;
  onEvalChange?: (whiteEval: StockfishEval | null) => void;
  onAnalysisUpdate?: (payload: {
    elo: MaiaEloBucket;
    topHumanPrediction: MaiaMovePrediction | null;
  }) => void;
}

function toFullFen(normalizedFen: string): string {
  const parts = normalizedFen.trim().split(/\s+/);
  if (parts.length >= 6) return cleanCastlingFen(normalizedFen);
  return cleanCastlingFen(`${parts.slice(0, 4).join(" ")} 0 1`);
}

export default function EngineAnalysisBar({
  fen,
  expectedMoveUci,
  expectedMoveSan,
  onEvalChange,
  onAnalysisUpdate,
}: EngineAnalysisBarProps) {
  const sfWorkerRef = useRef<Worker | null>(null);
  const maiaWorkerRef = useRef<Worker | null>(null);

  const [elo, setElo] = useState<MaiaEloBucket>(1500);
  const [status, setStatus] = useState<EngineStatus>({
    stockfish: "idle",
    maia: "idle",
  });
  const [rawSfEval, setRawSfEval] = useState<StockfishEval | null>(null);
  const [predictions, setPredictions] = useState<MaiaMovePrediction[]>([]);
  const [humanWinProb, setHumanWinProb] = useState<number | null>(null);

  const fullFen = useMemo(() => toFullFen(fen), [fen]);
  const activeQueryRef = useRef<{ fen: string; elo: MaiaEloBucket }>({ fen: fullFen, elo });
  activeQueryRef.current = { fen: fullFen, elo };
  const sideToMove = useMemo<"w" | "b">(
    () => (fullFen.split(/\s+/)[1] === "b" ? "b" : "w"),
    [fullFen]
  );

  const whiteEval = useMemo(
    () => normalizeScoreForWhite(rawSfEval, sideToMove),
    [rawSfEval, sideToMove]
  );

  useEffect(() => {
    onEvalChange?.(whiteEval);
  }, [whiteEval, onEvalChange]);

  useEffect(() => {
    onAnalysisUpdate?.({
      elo,
      topHumanPrediction: predictions[0] ?? null,
    });
  }, [elo, predictions, onAnalysisUpdate]);

  const legalMoves = useMemo(() => {
    try {
      const chess = new Chess(fullFen);
      return chess.moves({ verbose: true }).map((m) => ({
        uci: `${m.from}${m.to}${m.promotion ?? ""}`,
        san: m.san,
      }));
    } catch {
      return [];
    }
  }, [fullFen]);

  useEffect(() => {
    const sfWorker = new Worker(new URL("../workers/stockfish.worker.ts", import.meta.url));
    const maiaWorker = new Worker(new URL("../workers/maia.worker.ts", import.meta.url));

    sfWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setStatus((prev) => ({
          ...prev,
          stockfish: msg.status,
          stockfishMessage: msg.message,
        }));
      } else if (msg.type === "eval" || msg.type === "bestmove") {
        if (msg.fen && msg.fen !== activeQueryRef.current.fen) return;
        setRawSfEval({
          depth: msg.depth,
          scoreType: msg.scoreType,
          scoreValue: msg.scoreValue,
          bestMoveUci: msg.bestMoveUci,
          pv: msg.pv ?? [],
        });
      }
    };

    maiaWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setStatus((prev) => ({
          ...prev,
          maia: msg.status,
          maiaMessage: msg.message,
        }));
      } else if (msg.type === "predictions") {
        if (
          (msg.fen && msg.fen !== activeQueryRef.current.fen) ||
          (msg.elo && msg.elo !== activeQueryRef.current.elo)
        ) {
          return;
        }
        setPredictions(msg.predictions ?? []);
        setHumanWinProb(
          typeof msg.sideToMoveWinProb === "number" ? msg.sideToMoveWinProb : null
        );
      }
    };

    sfWorkerRef.current = sfWorker;
    maiaWorkerRef.current = maiaWorker;
    sfWorker.postMessage({ type: "init" });
    maiaWorker.postMessage({ type: "init" });

    return () => {
      sfWorker.terminate();
      maiaWorker.terminate();
      sfWorkerRef.current = null;
      maiaWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    setRawSfEval(null);
    setPredictions([]);
    setHumanWinProb(null);

    if (status.stockfish === "ready" && sfWorkerRef.current) {
      sfWorkerRef.current.postMessage({ type: "analyze", fen: fullFen, depth: 14 });
    }
    if (status.maia === "ready" && maiaWorkerRef.current && legalMoves.length > 0) {
      maiaWorkerRef.current.postMessage({
        type: "analyze",
        fen: fullFen,
        elo,
        legalMoves,
      });
    }
  }, [fullFen, elo, legalMoves, status.stockfish, status.maia]);

  const trapAlert: TrapAlert | null = useMemo(() => {
    const topHuman = predictions[0];
    if (!topHuman) return null;
    if (topHuman.uci !== expectedMoveUci && topHuman.probability >= 0.35) {
      return {
        humanMoveSan: topHuman.san,
        humanProbability: topHuman.probability,
        expectedSan: expectedMoveSan,
        reason: `Maia-2 (${elo}) predicts ${(topHuman.probability * 100).toFixed(0)}% of players choose ${topHuman.san} instead of your repertoire move ${expectedMoveSan}.`,
      };
    }
    return null;
  }, [predictions, expectedMoveUci, expectedMoveSan, elo]);

  return (
    <div className="surface-card" style={{ display: "grid", gap: "12px", padding: "15px" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "10px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <strong style={{ fontSize: "0.9rem" }}>Engine &amp; Human Analysis</strong>
          <span className="badge" style={{ fontSize: "0.7rem" }}>
            Local WASM
          </span>
        </div>

        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: "7px",
            color: "var(--muted)",
            fontSize: "0.8rem",
          }}
        >
          <span>Maia-2 Elo</span>
          <select
            className="select-input mono"
            value={elo}
            onChange={(e) => setElo(Number(e.target.value) as MaiaEloBucket)}
            style={{ width: "auto", padding: "4px 8px", fontSize: "0.8rem" }}
          >
            {MAIA_ELO_BUCKETS.map((bucket) => (
              <option key={bucket} value={bucket}>
                {bucket}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="engine-grid">
        <div className="engine-subcard">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--muted)", fontSize: "0.76rem", fontWeight: 600 }}>
              <span className={`status-dot ${status.stockfish}`} />
              Stockfish 19 (Full)
            </span>
            {whiteEval && (
              <span className="badge mono" style={{ fontSize: "0.7rem", padding: "2px 6px" }}>
                d{whiteEval.depth}
              </span>
            )}
          </div>

          {status.stockfish === "ready" ? (
            <div style={{ display: "grid", gap: "5px" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
                <strong
                  className="mono"
                  style={{
                    fontSize: "1.15rem",
                    color:
                      !whiteEval
                        ? "var(--muted)"
                        : whiteEval.scoreValue >= 0
                          ? "var(--text)"
                          : "var(--info)",
                  }}
                >
                  {formatStockfishScore(whiteEval)}
                </strong>
                {!whiteEval && (
                  <span style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
                    analyzing...
                  </span>
                )}
              </div>
              {whiteEval && whiteEval.pv.length > 0 && (
                <div
                  className="mono"
                  style={{
                    fontSize: "0.74rem",
                    color: "var(--muted)",
                    wordBreak: "break-word",
                  }}
                >
                  {whiteEval.pv.join(" ")}
                </div>
              )}
            </div>
          ) : (
            <div style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
              {status.stockfishMessage ?? `Status: ${status.stockfish}`}
            </div>
          )}
        </div>

        <div className="engine-subcard">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--muted)", fontSize: "0.76rem", fontWeight: 600 }}>
              <span className={`status-dot ${status.maia}`} />
              Maia-2 ({elo})
            </span>
            {humanWinProb !== null && (
              <span className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                Win {(humanWinProb * 100).toFixed(0)}%
              </span>
            )}
          </div>

          {status.maia === "ready" ? (
            predictions.length > 0 ? (
              <div style={{ display: "grid", gap: "6px" }}>
                {predictions.slice(0, 4).map((pred) => {
                  const isExpected = pred.uci === expectedMoveUci;
                  const pct = Math.round(pred.probability * 100);
                  return (
                    <div key={pred.uci} style={{ display: "grid", gap: "2px" }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: "0.79rem",
                        }}
                      >
                        <span
                          className="mono"
                          style={{
                            fontWeight: isExpected ? 700 : 500,
                            color: isExpected ? "var(--good)" : "var(--text)",
                          }}
                        >
                          {pred.san}
                          {isExpected ? " ★" : ""}
                        </span>
                        <span className="mono" style={{ color: "var(--muted)", fontSize: "0.75rem" }}>
                          {pct}%
                        </span>
                      </div>
                      <div className="maia-bar-track">
                        <div
                          className={`maia-bar-fill ${isExpected ? "expected" : ""}`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
                Predicting human moves...
              </div>
            )
          ) : (
            <div style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
              {status.maiaMessage ?? `Status: ${status.maia}`}
            </div>
          )}
        </div>
      </div>

      {trapAlert && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: "var(--radius-sm)",
            background: "var(--warn-soft)",
            border: "1px solid rgba(251, 191, 36, 0.35)",
            color: "var(--warn)",
            fontSize: "0.82rem",
          }}
        >
          <strong>Trap Alert:</strong> {trapAlert.reason}
        </div>
      )}
    </div>
  );
}
