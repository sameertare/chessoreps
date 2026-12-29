"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { MaiaEloBucket } from "@/lib/chessTensor";
import type { MaiaMovePrediction, StockfishEval } from "@/lib/engines";

interface CoachingPayload {
  summary: string;
  strategic_ideas: string[];
  human_trap_analysis: string | null;
  pawn_structure: string;
  source?: string;
}

interface SimilarPosition {
  node_id: string;
  repertoire_id: string;
  repertoire_title: string;
  side: "white" | "black";
  normalized_fen: string;
  move_uci: string;
  move_san: string;
  eco_code: string | null;
  opening_name: string | null;
  similarity: number;
}

interface CoachingResponse {
  node_id: string;
  cached: boolean;
  model_version: string;
  coaching: CoachingPayload;
  similar_positions: SimilarPosition[];
}

interface CoachingPanelProps {
  nodeId: string;
  expectedMoveSan: string;
  expectedMoveUci: string;
  maiaElo: MaiaEloBucket;
  topHumanPrediction: MaiaMovePrediction | null;
  whiteEval: StockfishEval | null;
}

export default function CoachingPanel({
  nodeId,
  expectedMoveSan,
  expectedMoveUci,
  maiaElo,
  topHumanPrediction,
  whiteEval,
}: CoachingPanelProps) {
  const [loading, setLoading] = useState(false);
  const [provider, setProvider] = useState<"auto" | "gemini" | "openai" | "neuro-symbolic">("auto");
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CoachingResponse | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    requestIdRef.current += 1;
    setData(null);
    setError(null);
    setLoading(false);
  }, [nodeId]);

  const handleExplain = async (forceRefresh = false) => {
    const myRequestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const humanAlt =
        topHumanPrediction && topHumanPrediction.uci !== expectedMoveUci
          ? topHumanPrediction
          : null;

      const evalCp =
        whiteEval && whiteEval.scoreType === "cp" ? whiteEval.scoreValue : null;

      const res = await apiFetch("/api/coaching/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          node_id: nodeId,
          human_move_uci: humanAlt?.uci ?? null,
          human_move_san: humanAlt?.san ?? null,
          human_probability: humanAlt?.probability ?? null,
          maia_elo: maiaElo,
          stockfish_eval_cp: evalCp,
          stockfish_pv: whiteEval?.pv ?? [],
          provider,
          force_refresh: forceRefresh,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to generate coaching");
      }
      const json: CoachingResponse = await res.json();
      if (requestIdRef.current === myRequestId) {
        setData(json);
      }
    } catch (err) {
      if (requestIdRef.current === myRequestId) {
        setError(err instanceof Error ? err.message : "Coaching error");
      }
    } finally {
      if (requestIdRef.current === myRequestId) {
        setLoading(false);
      }
    }
  };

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
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <strong style={{ fontSize: "0.9rem" }}>AI Coach &amp; Structure Search</strong>
          <span className="badge" style={{ fontSize: "0.7rem" }}>
            Maia-2 Neural · pgvector
          </span>
          {data?.coaching.source && (
            <span className="badge due" style={{ fontSize: "0.68rem" }}>
              {data.coaching.source === "gemini"
                ? "Gemini"
                : data.coaching.source === "openai"
                  ? "OpenAI"
                  : "Neuro-Symbolic"}
            </span>
          )}
          {data?.cached && (
            <span className="badge eco" style={{ fontSize: "0.68rem" }}>
              Cached
            </span>
          )}
        </div>

        <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
          <select
            className="select-input mono"
            value={provider}
            disabled={loading}
            onChange={(e) =>
              setProvider(e.target.value as "auto" | "gemini" | "openai" | "neuro-symbolic")
            }
            style={{ width: "auto", padding: "4px 8px", fontSize: "0.74rem" }}
            title="Choose AI coach provider (falls back to Neuro-Symbolic if API key is not configured on the server)"
          >
            <option value="auto">Coach: Auto</option>
            <option value="gemini">Coach: Gemini</option>
            <option value="openai">Coach: OpenAI</option>
            <option value="neuro-symbolic">Coach: Built-in</option>
          </select>
          <button
            type="button"
            className="btn-ghost accent"
            disabled={loading}
            onClick={() => handleExplain(false)}
          >
            {loading ? "Analyzing..." : data ? "Refresh View" : `Explain ${expectedMoveSan}`}
          </button>
          {data && (
            <button
              type="button"
              className="btn-ghost"
              disabled={loading}
              onClick={() => handleExplain(true)}
              title="Recompute coaching ignoring cache"
            >
              Regenerate
            </button>
          )}
        </div>
      </div>

      {error && (
        <div style={{ color: "var(--bad)", fontSize: "0.82rem" }}>
          {error}
        </div>
      )}

      {!data && !loading && !error && (
        <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.82rem" }}>
          Generate positional ideas for <strong className="mono">{expectedMoveSan}</strong>,
          compare against Maia-2&apos;s top human reply, and find structurally similar positions across your repertoires.
        </p>
      )}

      {data && (
        <div style={{ display: "grid", gap: "11px" }}>
          <p style={{ margin: 0, color: "var(--text-soft)", fontSize: "0.86rem", lineHeight: 1.55 }}>
            {data.coaching.summary}
          </p>

          {data.coaching.human_trap_analysis && (
            <div
              style={{
                padding: "9px 11px",
                borderRadius: "var(--radius-sm)",
                background: "var(--accent-soft)",
                border: "1px solid var(--border-strong)",
                color: "var(--text-soft)",
                fontSize: "0.82rem",
                lineHeight: 1.5,
              }}
            >
              <strong style={{ color: "var(--accent)" }}>Human Choice vs. Prep:</strong>{" "}
              {data.coaching.human_trap_analysis}
            </div>
          )}

          <div className="engine-subcard">
            <div style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Strategic Ideas
            </div>
            <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "4px", fontSize: "0.82rem", color: "var(--text-soft)" }}>
              {data.coaching.strategic_ideas.map((idea, idx) => (
                <li key={idx}>{idea}</li>
              ))}
            </ul>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "4px" }}>
              <strong style={{ color: "var(--text-soft)" }}>Pawn Structure:</strong>{" "}
              {data.coaching.pawn_structure}
            </div>
          </div>

          {data.similar_positions.length > 0 && (
            <div style={{ display: "grid", gap: "6px" }}>
              <div style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                Similar Structures (Maia-2 Neural · pgvector)
              </div>
              <div style={{ display: "grid", gap: "6px" }}>
                {data.similar_positions.map((pos) => (
                  <div
                    key={pos.node_id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "10px",
                      padding: "8px 10px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                      fontSize: "0.8rem",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <span className="mono" style={{ fontWeight: 700, color: "var(--accent)", marginRight: "7px" }}>
                        {pos.move_san}
                      </span>
                      <span style={{ color: "var(--text-soft)" }}>
                        {pos.opening_name ?? pos.repertoire_title}
                      </span>
                      {pos.eco_code && (
                        <span className="mono" style={{ color: "var(--muted)", marginLeft: "6px", fontSize: "0.72rem" }}>
                          [{pos.eco_code}]
                        </span>
                      )}
                    </div>
                    <span className="badge due mono" style={{ flexShrink: 0, fontSize: "0.72rem" }}>
                      {Math.round(pos.similarity * 100)}% match
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
