"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { MAIA_ELO_BUCKETS, type MaiaEloBucket } from "@/lib/chessTensor";
import {
  formatStockfishScore,
  type EngineStatus,
  type MaiaMovePrediction,
  type StockfishEval,
  type TrapAlert,
} from "@/lib/engines";

interface EngineAnalysisBarProps {
  fen: string;
  expectedMoveUci: string;
  expectedMoveSan: string;
}

function toFullFen(normalizedFen: string): string {
  const parts = normalizedFen.trim().split(/\s+/);
  if (parts.length >= 6) return normalizedFen;
  return `${parts.slice(0, 4).join(" ")} 0 1`;
}

export default function EngineAnalysisBar({
  fen,
  expectedMoveUci,
  expectedMoveSan,
}: EngineAnalysisBarProps) {
  const sfWorkerRef = useRef<Worker | null>(null);
  const maiaWorkerRef = useRef<Worker | null>(null);

  const [elo, setElo] = useState<MaiaEloBucket>(1500);
  const [status, setStatus] = useState<EngineStatus>({
    stockfish: "idle",
    maia: "idle",
  });
  const [sfEval, setSfEval] = useState<StockfishEval | null>(null);
  const [predictions, setPredictions] = useState<MaiaMovePrediction[]>([]);

  const fullFen = useMemo(() => toFullFen(fen), [fen]);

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
        setSfEval({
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
        setPredictions(msg.predictions ?? []);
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
    setSfEval(null);
    setPredictions([]);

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
    <div
      style={{
        display: "grid",
        gap: "12px",
        maxWidth: "520px",
        padding: "14px",
        borderRadius: "10px",
        background: "var(--panel)",
        border: "1px solid var(--border)",
        fontSize: "0.88rem",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>Neural Engines (Phase 2)</strong>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--muted)" }}>
          <span>Maia-2 Elo:</span>
          <select
            value={elo}
            onChange={(e) => setElo(Number(e.target.value) as MaiaEloBucket)}
            style={{
              padding: "3px 6px",
              borderRadius: "5px",
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
            }}
          >
            {MAIA_ELO_BUCKETS.map((bucket) => (
              <option key={bucket} value={bucket}>
                {bucket}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            background: "var(--bg)",
            border: "1px solid var(--border)",
          }}
        >
          <div style={{ color: "var(--muted)", fontSize: "0.78rem" }}>Stockfish 19 WASM</div>
          {status.stockfish === "ready" ? (
            <div>
              <strong style={{ color: "var(--accent)" }}>
                {formatStockfishScore(sfEval)}
              </strong>{" "}
              <span style={{ color: "var(--muted)" }}>
                {sfEval ? `d${sfEval.depth}` : "analyzing..."}
              </span>
              {sfEval && sfEval.pv.length > 0 && (
                <div style={{ marginTop: "4px", fontSize: "0.78rem", color: "var(--muted)" }}>
                  PV: {sfEval.pv.join(" ")}
                </div>
              )}
            </div>
          ) : (
            <div style={{ color: "var(--muted)", fontSize: "0.78rem", marginTop: "2px" }}>
              {status.stockfishMessage ?? `Status: ${status.stockfish}`}
            </div>
          )}
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            background: "var(--bg)",
            border: "1px solid var(--border)",
          }}
        >
          <div style={{ color: "var(--muted)", fontSize: "0.78rem" }}>Maia-2 ONNX ({elo})</div>
          {status.maia === "ready" ? (
            predictions.length > 0 ? (
              <div style={{ display: "grid", gap: "2px", marginTop: "2px" }}>
                {predictions.slice(0, 3).map((pred) => (
                  <div
                    key={pred.uci}
                    style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem" }}
                  >
                    <span>{pred.san}</span>
                    <span style={{ color: "var(--muted)" }}>
                      {(pred.probability * 100).toFixed(0)}%
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ color: "var(--muted)", fontSize: "0.78rem", marginTop: "2px" }}>
                Predicting human moves...
              </div>
            )
          ) : (
            <div style={{ color: "var(--muted)", fontSize: "0.78rem", marginTop: "2px" }}>
              {status.maiaMessage ?? `Status: ${status.maia}`}
            </div>
          )}
        </div>
      </div>

      {trapAlert && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--warn)",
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
