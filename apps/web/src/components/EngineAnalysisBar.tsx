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
  type AnalysisEngineId,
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
  const lc0WorkerRef = useRef<Worker | null>(null);
  const maiaWorkerRef = useRef<Worker | null>(null);

  const [analysisEngine, setAnalysisEngine] = useState<AnalysisEngineId>("stockfish");
  const activeEngineRef = useRef<AnalysisEngineId>("stockfish");
  activeEngineRef.current = analysisEngine;
  const [elo, setElo] = useState<MaiaEloBucket>(1500);
  const [status, setStatus] = useState<EngineStatus>({
    stockfish: "idle",
    lc0: "idle",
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
    const lc0Worker = new Worker(new URL("../workers/lc0.worker.ts", import.meta.url));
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
        if (activeEngineRef.current !== "stockfish") return;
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

    lc0Worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setStatus((prev) => ({
          ...prev,
          lc0: msg.status,
          lc0Message: msg.message,
        }));
      } else if (msg.type === "eval" || msg.type === "bestmove") {
        if (activeEngineRef.current !== "lc0") return;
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
    lc0WorkerRef.current = lc0Worker;
    maiaWorkerRef.current = maiaWorker;
    sfWorker.postMessage({ type: "init" });
    lc0Worker.postMessage({ type: "init" });
    maiaWorker.postMessage({ type: "init" });

    return () => {
      sfWorker.terminate();
      lc0Worker.terminate();
      maiaWorker.terminate();
      sfWorkerRef.current = null;
      lc0WorkerRef.current = null;
      maiaWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    setRawSfEval(null);
    setPredictions([]);
    setHumanWinProb(null);

    if (analysisEngine === "stockfish") {
      lc0WorkerRef.current?.postMessage({ type: "stop" });
      if (status.stockfish === "ready" && sfWorkerRef.current) {
        sfWorkerRef.current.postMessage({ type: "analyze", fen: fullFen, depth: 14 });
      }
    } else {
      sfWorkerRef.current?.postMessage({ type: "stop" });
      if (status.lc0 === "ready" && lc0WorkerRef.current) {
        lc0WorkerRef.current.postMessage({ type: "analyze", fen: fullFen });
      }
    }
    if (status.maia === "ready" && maiaWorkerRef.current && legalMoves.length > 0) {
      maiaWorkerRef.current.postMessage({
        type: "analyze",
        fen: fullFen,
        elo,
        legalMoves,
      });
    }
  }, [fullFen, elo, legalMoves, analysisEngine, status.stockfish, status.lc0, status.maia]);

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

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              color: "var(--muted)",
              fontSize: "0.8rem",
            }}
          >
            <span>Engine</span>
            <select
              className="select-input mono"
              value={analysisEngine}
              onChange={(e) => setAnalysisEngine(e.target.value as AnalysisEngineId)}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.8rem" }}
            >
              <option value="stockfish">Stockfish 19 (Full)</option>
              <option value="lc0">Leela Chess Zero (Lc0)</option>
            </select>
          </label>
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
      </div>

      <div className="engine-grid">
        <div className="engine-subcard">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--muted)", fontSize: "0.76rem", fontWeight: 600 }}>
              <span
                className={`status-dot ${
                  analysisEngine === "stockfish" ? status.stockfish : (status.lc0 ?? "idle")
                }`}
              />
              {analysisEngine === "stockfish" ? "Stockfish 19 (Full)" : "Leela Chess Zero (Lc0)"}
            </span>
            {whiteEval && (
              <span className="badge mono" style={{ fontSize: "0.7rem", padding: "2px 6px" }}>
                {analysisEngine === "stockfish" ? `d${whiteEval.depth}` : "NN"}
              </span>
            )}
          </div>

          {(analysisEngine === "stockfish" ? status.stockfish : status.lc0) === "ready" ? (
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
            <div style={{ color: "var(--muted)", fontSize: "0.76rem", display: "grid", gap: "6px" }}>
              <span>
                {analysisEngine === "stockfish"
                  ? status.stockfishMessage ?? `Status: ${status.stockfish}`
                  : status.lc0Message ?? `Status: ${status.lc0 ?? "idle"}`}
              </span>
              {analysisEngine === "lc0" && (
                <label className="btn-ghost" style={{ width: "fit-content", padding: "3px 8px", fontSize: "0.72rem", cursor: "pointer" }}>
                  <span>Load Lc0 .onnx</span>
                  <input
                    type="file"
                    accept=".onnx"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file || !lc0WorkerRef.current) return;
                      file.arrayBuffer().then((buffer) => {
                        lc0WorkerRef.current?.postMessage(
                          { type: "loadBuffer", buffer, label: file.name },
                          [buffer]
                        );
                      });
                    }}
                  />
                </label>
              )}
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
