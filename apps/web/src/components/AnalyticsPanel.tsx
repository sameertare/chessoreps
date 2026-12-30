"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  loadThinkingErrorLog,
  summarizeThinkingErrors,
} from "@/lib/thinkingPatterns";

interface AnalyticsSummary {
  total_cards: number;
  due_now: number;
  reviewed_cards: number;
  unseen_cards: number;
  mastered_cards: number;
  relearning_cards: number;
  reviewed_today: number;
  avg_stability_days: number;
  avg_difficulty: number;
}

interface RepertoireBreakdown {
  repertoire_id: string;
  title: string;
  side: "white" | "black";
  total_cards: number;
  due_now: number;
  reviewed_cards: number;
  mastered_cards: number;
  avg_stability_days: number;
}

interface WeakLineCard {
  node_id: string;
  repertoire_id: string;
  repertoire_title: string;
  side: "white" | "black";
  move_san: string;
  opening_name: string | null;
  eco_code: string | null;
  stability_days: number;
  difficulty: number;
  fsrs_state: number | null;
  is_due: boolean;
}

interface AnalyticsResponse {
  summary: AnalyticsSummary;
  by_repertoire: RepertoireBreakdown[];
  weakest_lines: WeakLineCard[];
}

interface AnalyticsPanelProps {
  selectedRepId: string | null;
  refreshKey?: number;
  onDrillNode?: (repertoireId: string, nodeId: string) => void;
}

export default function AnalyticsPanel({
  selectedRepId,
  refreshKey = 0,
  onDrillNode,
}: AnalyticsPanelProps) {
  const [scopeSelected, setScopeSelected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [indexMessage, setIndexMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const thinkingSummary = useMemo(
    () => summarizeThinkingErrors(loadThinkingErrorLog()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshKey, data]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedRepId) {
      setScopeSelected(false);
    }
  }, [selectedRepId]);

  const fetchAnalytics = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs =
        scopeSelected && selectedRepId ? `?repertoire_id=${selectedRepId}` : "";
      const res = await apiFetch(`/api/analytics${qs}`);
      if (!res.ok) throw new Error("Failed to load insights");
      const json: AnalyticsResponse = await res.json();
      if (!mountedRef.current || fetchSeqRef.current !== seq) return;
      setData(json);
    } catch (err) {
      if (!mountedRef.current || fetchSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : "Analytics error");
    } finally {
      if (mountedRef.current && fetchSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [scopeSelected, selectedRepId]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics, refreshKey]);

  const handleBackfillIndex = async () => {
    setIndexing(true);
    setIndexMessage(null);
    let totalIndexed = 0;
    try {
      while (mountedRef.current) {
        const res = await apiFetch("/api/repertoires/index-embeddings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            repertoire_id: scopeSelected && selectedRepId ? selectedRepId : null,
            batch_limit: 256,
            sync_all: false,
          }),
        });
        if (!res.ok) throw new Error("Backfill failed");
        const json = await res.json();
        if (!mountedRef.current) break;
        totalIndexed += json.indexed_nodes ?? 0;
        setIndexMessage(
          `Indexed ${totalIndexed} Maia-2 neural embeddings (${json.remaining ?? 0} remaining)...`
        );
        if (!json.remaining || json.indexed_nodes === 0) {
          setIndexMessage(
            `Indexed ${totalIndexed} Maia-2 neural embeddings (${json.remaining ?? 0} remaining).`
          );
          break;
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setIndexMessage(err instanceof Error ? err.message : "Index error");
      }
    } finally {
      if (mountedRef.current) {
        setIndexing(false);
      }
    }
  };

  if (loading && !data) {
    return (
      <div className="surface-card" style={{ padding: "24px", color: "var(--muted)" }}>
        Loading insights...
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="surface-card"
        style={{
          padding: "20px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "12px",
          color: "var(--bad)",
        }}
      >
        <span>{error}</span>
        <button type="button" className="btn-ghost" onClick={fetchAnalytics}>
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;
  const s = data.summary;

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      <div className="surface-card" style={{ display: "grid", gap: "14px" }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div>
            <strong style={{ fontSize: "0.98rem" }}>Insights &amp; Progress</strong>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
              Memory stability, difficulty, and weakest repertoire moves
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            {selectedRepId && (
              <div className="segmented-control" style={{ width: "auto" }}>
                <button
                  type="button"
                  className={`segmented-btn ${!scopeSelected ? "active" : ""}`}
                  onClick={() => setScopeSelected(false)}
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                >
                  All Repertoires
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${scopeSelected ? "active" : ""}`}
                  onClick={() => setScopeSelected(true)}
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                >
                  Selected Only
                </button>
              </div>
            )}
            <button
              type="button"
              className="btn-ghost accent"
              disabled={indexing}
              onClick={handleBackfillIndex}
              style={{ fontSize: "0.76rem" }}
            >
              {indexing ? "Encoding..." : "Sync Maia-2 Index"}
            </button>
          </div>
        </div>

        {indexMessage && (
          <div className="badge eco" style={{ width: "fit-content" }}>
            {indexMessage}
          </div>
        )}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(125px, 1fr))",
            gap: "8px",
          }}
        >
          {[
            { label: "Total Cards", value: s.total_cards, color: "var(--text)" },
            { label: "Due Now", value: s.due_now, color: s.due_now > 0 ? "var(--accent)" : "var(--good)" },
            { label: "Reviewed Today", value: s.reviewed_today, color: "var(--info)" },
            { label: "Mastered (≥7d)", value: s.mastered_cards, color: "var(--good)" },
            { label: "Relearning", value: s.relearning_cards, color: s.relearning_cards > 0 ? "var(--bad)" : "var(--muted)" },
            { label: "Avg Stability", value: `${s.avg_stability_days}d`, color: "var(--text)" },
          ].map((kpi) => (
            <div key={kpi.label} className="engine-subcard" style={{ gap: "2px" }}>
              <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>{kpi.label}</span>
              <strong className="mono" style={{ fontSize: "1.15rem", color: kpi.color }}>
                {kpi.value}
              </strong>
            </div>
          ))}
        </div>
      </div>

      <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
        <strong style={{ fontSize: "0.92rem" }}>Weakest Reviewed Lines</strong>
        {data.weakest_lines.length === 0 ? (
          <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.82rem" }}>
            No reviewed cards yet. Complete a few drills to populate stability and difficulty rankings.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "6px" }}>
            {data.weakest_lines.map((line) => (
              <div
                key={line.node_id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "10px",
                  padding: "8px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--bg-inset)",
                  border: "1px solid var(--border)",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <span className="mono" style={{ fontWeight: 700, color: "var(--accent)", marginRight: "8px" }}>
                    {line.move_san}
                  </span>
                  <span style={{ fontSize: "0.82rem", color: "var(--text-soft)" }}>
                    {line.opening_name ?? line.repertoire_title}
                  </span>
                  <div className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)", marginTop: "2px" }}>
                    Stability {line.stability_days}d · Difficulty {line.difficulty}
                  </div>
                </div>

                {line.is_due && onDrillNode && (
                  <button
                    type="button"
                    className="btn-ghost accent"
                    style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                    onClick={() => onDrillNode(line.repertoire_id, line.node_id)}
                  >
                    Drill →
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
        <strong style={{ fontSize: "0.92rem" }}>Mastery by Repertoire</strong>
        <div style={{ display: "grid", gap: "8px", maxHeight: "340px", overflowY: "auto" }}>
          {data.by_repertoire.map((rep) => {
            const reviewedPct =
              rep.total_cards > 0
                ? Math.round((rep.reviewed_cards / rep.total_cards) * 100)
                : 0;
            return (
              <div key={rep.repertoire_id} style={{ display: "grid", gap: "4px" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: "0.8rem",
                    gap: "8px",
                  }}
                >
                  <span style={{ color: "var(--text)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {rep.side === "white" ? "♔" : "♚"} {rep.title}
                  </span>
                  <span className="mono" style={{ color: "var(--muted)", fontSize: "0.74rem", flexShrink: 0 }}>
                    {rep.reviewed_cards}/{rep.total_cards} seen · {rep.due_now} due
                  </span>
                </div>
                <div className="maia-bar-track">
                  <div
                    className="maia-bar-fill expected"
                    style={{ width: `${Math.max(2, reviewedPct)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <strong style={{ fontSize: "0.92rem" }}>Thinking-Error Breakdown</strong>
          <span className="badge mono" style={{ fontSize: "0.7rem" }}>
            {thinkingSummary.total} logged · {thinkingSummary.last7DaysCount} last 7d
          </span>
        </div>
        {thinkingSummary.total === 0 ? (
          <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
            Complete a Guided Review moment in Game Analysis to track which thinking errors happen most often.
          </div>
        ) : (
          <div style={{ display: "grid", gap: "7px" }}>
            {thinkingSummary.byTag.map((row) => (
              <div key={row.tag} style={{ display: "grid", gap: "3px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem" }}>
                  <span style={{ color: "var(--text-soft)" }}>{row.tag}</span>
                  <span className="mono" style={{ color: "var(--muted)" }}>
                    {row.count} ({row.pct}%)
                  </span>
                </div>
                <div className="maia-bar-track">
                  <div
                    className="maia-bar-fill"
                    style={{ width: `${row.count > 0 ? Math.max(4, row.pct) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
