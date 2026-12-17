"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import OpeningDrillBoard, { DrillCard } from "@/components/OpeningDrillBoard";
import EngineAnalysisBar from "@/components/EngineAnalysisBar";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

interface RepertoireSummary {
  id: string;
  title: string;
  side: "white" | "black";
  total_nodes: number;
  due_count: number;
}

export default function HomePage() {
  const [repertoires, setRepertoires] = useState<RepertoireSummary[]>([]);
  const [selectedRepId, setSelectedRepId] = useState<string | null>(null);
  const [dueCards, setDueCards] = useState<DrillCard[]>([]);
  const [loadingDue, setLoadingDue] = useState(false);
  const [submittingReview, setSubmittingReview] = useState(false);

  const [title, setTitle] = useState("");
  const [side, setSide] = useState<"white" | "black">("black");
  const [splitByOpening, setSplitByOpening] = useState(true);
  const [pgnText, setPgnText] = useState("");
  const [pgnFile, setPgnFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const fetchRepertoires = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/repertoires`);
      if (!res.ok) return;
      const data: RepertoireSummary[] = await res.json();
      setRepertoires(data);
      if (data.length > 0 && (!selectedRepId || !data.some((r) => r.id === selectedRepId))) {
        setSelectedRepId(data[0].id);
      } else if (data.length === 0) {
        setSelectedRepId(null);
        setDueCards([]);
      }
    } catch {
      // Backend may not be running yet
    }
  }, [selectedRepId]);

  const fetchDueCards = useCallback(async (repertoireId: string) => {
    setLoadingDue(true);
    try {
      const res = await fetch(`${API_BASE}/api/repertoires/${repertoireId}/due`);
      if (!res.ok) throw new Error("Failed to fetch due cards");
      const data = await res.json();
      setDueCards(data.cards ?? []);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Error loading drills");
    } finally {
      setLoadingDue(false);
    }
  }, []);

  useEffect(() => {
    fetchRepertoires();
  }, [fetchRepertoires]);

  useEffect(() => {
    if (selectedRepId) {
      fetchDueCards(selectedRepId);
    }
  }, [selectedRepId, fetchDueCards]);

  const handleImport = async (e: FormEvent) => {
    e.preventDefault();
    setImporting(true);
    setStatusMessage(null);

    try {
      const formData = new FormData();
      formData.append("side", side);
      formData.append("split_by_opening", String(splitByOpening));
      if (title.trim()) formData.append("title", title.trim());
      if (pgnFile) {
        formData.append("file", pgnFile);
      } else if (pgnText.trim()) {
        formData.append("pgn_text", pgnText.trim());
      } else {
        throw new Error("Select a .pgn file or paste PGN text.");
      }

      const res = await fetch(`${API_BASE}/api/repertoires/import`, {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Import failed");
      }

      const result = await res.json();
      const repCount = result.repertoires_created ?? 1;
      setStatusMessage(
        repCount > 1
          ? `Imported ${repCount} repertoires (${result.nodes_imported} nodes, ${result.cards_created} drill cards).`
          : `Imported "${result.title}": ${result.nodes_imported} nodes, ${result.cards_created} drill cards.`
      );
      setTitle("");
      setPgnText("");
      setPgnFile(null);
      await fetchRepertoires();
      setSelectedRepId(result.repertoire_id);
      await fetchDueCards(result.repertoire_id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Import error");
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteRepertoire = async (repId: string, repTitle: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/repertoires/${repId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to delete repertoire");
      setStatusMessage(`Deleted "${repTitle}".`);
      await fetchRepertoires();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Delete error");
    }
  };

  const handleReview = async (nodeId: string, rating: 1 | 2 | 3 | 4) => {
    setSubmittingReview(true);
    try {
      const res = await fetch(`${API_BASE}/api/drills/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, rating }),
      });
      if (!res.ok) throw new Error("Failed to save review");

      setDueCards((prev) => prev.slice(1));
      await fetchRepertoires();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Review failed");
    } finally {
      setSubmittingReview(false);
    }
  };

  const currentCard = dueCards[0] ?? null;

  return (
    <main
      style={{
        maxWidth: "1060px",
        margin: "0 auto",
        padding: "28px 20px",
        display: "grid",
        gap: "28px",
      }}
    >
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.75rem" }}>ChessOpreps</h1>
          <p style={{ margin: "4px 0 0", color: "var(--muted)" }}>
            Deterministic Opening Repertoire &amp; FSRS Spaced-Repetition Trainer
          </p>
        </div>
      </header>

      {statusMessage && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: "8px",
            background: "var(--panel)",
            border: "1px solid var(--accent)",
          }}
        >
          {statusMessage}
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(280px, 360px) 1fr",
          gap: "28px",
          alignItems: "start",
        }}
      >
        <section
          style={{
            display: "grid",
            gap: "20px",
            padding: "18px",
            borderRadius: "10px",
            background: "var(--panel)",
            border: "1px solid var(--border)",
          }}
        >
          <form onSubmit={handleImport} style={{ display: "grid", gap: "12px" }}>
            <h2 style={{ margin: 0, fontSize: "1.1rem" }}>Import PGN Repertoire</h2>

            <label style={{ display: "grid", gap: "4px", fontSize: "0.9rem" }}>
              <span>Title (optional)</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Auto-detect from PGN headers"
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border)",
                  background: "var(--bg)",
                  color: "var(--text)",
                }}
              />
            </label>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.88rem",
                color: "var(--muted)",
              }}
            >
              <input
                type="checkbox"
                checked={splitByOpening}
                onChange={(e) => setSplitByOpening(e.target.checked)}
              />
              <span>Split multi-game PGN by Opening header</span>
            </label>

            <label style={{ display: "grid", gap: "4px", fontSize: "0.9rem" }}>
              <span>Repertoire Side</span>
              <select
                value={side}
                onChange={(e) => setSide(e.target.value as "white" | "black")}
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border)",
                  background: "var(--bg)",
                  color: "var(--text)",
                }}
              >
                <option value="black">Black</option>
                <option value="white">White</option>
              </select>
            </label>

            <label style={{ display: "grid", gap: "4px", fontSize: "0.9rem" }}>
              <span>Upload .pgn File</span>
              <input
                type="file"
                accept=".pgn,text/plain"
                onChange={(e) => setPgnFile(e.target.files?.[0] ?? null)}
              />
            </label>

            <label style={{ display: "grid", gap: "4px", fontSize: "0.9rem" }}>
              <span>Or Paste PGN</span>
              <textarea
                rows={4}
                value={pgnText}
                onChange={(e) => setPgnText(e.target.value)}
                placeholder="1. e4 c6 2. d4 d5 ..."
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border)",
                  background: "var(--bg)",
                  color: "var(--text)",
                  resize: "vertical",
                }}
              />
            </label>

            <button
              type="submit"
              disabled={importing}
              style={{
                padding: "10px 12px",
                borderRadius: "8px",
                border: "none",
                background: "var(--accent)",
                color: "#0f172a",
                fontWeight: 700,
              }}
            >
              {importing ? "Importing..." : "Import Repertoire"}
            </button>
          </form>

          <div style={{ display: "grid", gap: "8px" }}>
            <h3 style={{ margin: 0, fontSize: "1rem" }}>
              Repertoires ({repertoires.length})
            </h3>
            {repertoires.length === 0 ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.9rem" }}>
                No repertoires imported yet.
              </p>
            ) : (
              <div style={{ display: "grid", gap: "8px", maxHeight: "360px", overflowY: "auto" }}>
                {repertoires.map((rep) => (
                  <div
                    key={rep.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "8px 10px",
                      borderRadius: "8px",
                      border:
                        selectedRepId === rep.id
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border)",
                      background: "var(--bg)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedRepId(rep.id)}
                      style={{
                        flex: 1,
                        textAlign: "left",
                        border: "none",
                        background: "transparent",
                        color: "var(--text)",
                        padding: 0,
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: "0.92rem" }}>{rep.title}</div>
                      <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                        {rep.side} · {rep.due_count} due / {rep.total_nodes} nodes
                      </div>
                    </button>
                    <button
                      type="button"
                      title="Delete repertoire"
                      onClick={() => handleDeleteRepertoire(rep.id, rep.title)}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: "var(--muted)",
                        fontSize: "1rem",
                        padding: "2px 6px",
                        cursor: "pointer",
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section>
          {loadingDue ? (
            <p style={{ color: "var(--muted)" }}>Loading due drills...</p>
          ) : currentCard ? (
            <div style={{ display: "grid", gap: "12px" }}>
              <div style={{ fontSize: "0.9rem", color: "var(--muted)" }}>
                Due cards remaining: <strong>{dueCards.length}</strong>
              </div>
              <OpeningDrillBoard
                card={currentCard}
                onReview={handleReview}
                onSkip={() =>
                  setDueCards((prev) =>
                    prev.length > 1 ? [...prev.slice(1), prev[0]] : prev
                  )
                }
                submitting={submittingReview}
              />
              <EngineAnalysisBar
                fen={currentCard.parent_normalized_fen}
                expectedMoveUci={currentCard.move_uci}
                expectedMoveSan={currentCard.move_san}
              />
            </div>
          ) : (
            <div
              style={{
                padding: "28px",
                borderRadius: "10px",
                background: "var(--panel)",
                border: "1px solid var(--border)",
                color: "var(--muted)",
              }}
            >
              {selectedRepId
                ? "All due cards for this repertoire are complete!"
                : "Import a PGN repertoire on the left to start drilling."}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
