"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import OpeningDrillBoard, { DrillCard } from "@/components/OpeningDrillBoard";
import EngineAnalysisBar from "@/components/EngineAnalysisBar";
import CoachingPanel from "@/components/CoachingPanel";
import MaiaSparBoard from "@/components/MaiaSparBoard";
import AnalyticsPanel from "@/components/AnalyticsPanel";
import RepertoireTreePanel, {
  type RepertoireTreeNode,
} from "@/components/RepertoireTreePanel";
import type { MaiaEloBucket } from "@/lib/chessTensor";
import type { MaiaMovePrediction, StockfishEval } from "@/lib/engines";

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
  const [whiteEval, setWhiteEval] = useState<StockfishEval | null>(null);
  const [maiaElo, setMaiaElo] = useState<MaiaEloBucket>(1500);
  const [topHumanPrediction, setTopHumanPrediction] = useState<MaiaMovePrediction | null>(null);
  const [drillMode, setDrillMode] = useState<"line" | "due">("line");
  const [viewTab, setViewTab] = useState<"drill" | "spar" | "tree" | "analytics">("drill");
  const [treeNodes, setTreeNodes] = useState<RepertoireTreeNode[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const [lineReplyNote, setLineReplyNote] = useState<string | null>(null);
  const [pendingSelectNodeId, setPendingSelectNodeId] = useState<string | null>(null);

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

  const fetchDueCards = useCallback(
    async (repertoireId: string, mode: "line" | "due" = drillMode) => {
      setLoadingDue(true);
      setLineReplyNote(null);
      try {
        const res = await fetch(
          `${API_BASE}/api/repertoires/${repertoireId}/due?mode=${mode}`
        );
        if (!res.ok) throw new Error("Failed to fetch due cards");
        const data = await res.json();
        setDueCards(data.cards ?? []);
      } catch (err) {
        setStatusMessage(err instanceof Error ? err.message : "Error loading drills");
      } finally {
        setLoadingDue(false);
      }
    },
    [drillMode]
  );

  const fetchTree = useCallback(async (repertoireId: string) => {
    setLoadingTree(true);
    try {
      const res = await fetch(`${API_BASE}/api/repertoires/${repertoireId}/tree`);
      if (!res.ok) throw new Error("Failed to load repertoire tree");
      const data = await res.json();
      setTreeNodes(data.nodes ?? []);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Error loading tree");
    } finally {
      setLoadingTree(false);
    }
  }, []);

  useEffect(() => {
    fetchRepertoires();
  }, [fetchRepertoires]);

  useEffect(() => {
    if (selectedRepId) {
      fetchDueCards(selectedRepId, drillMode);
    }
  }, [selectedRepId, drillMode, fetchDueCards]);

  useEffect(() => {
    if (selectedRepId && (viewTab === "tree" || viewTab === "spar")) {
      fetchTree(selectedRepId);
    }
  }, [selectedRepId, viewTab, fetchTree]);

  useEffect(() => {
    if (!pendingSelectNodeId || dueCards.length === 0) return;
    const idx = dueCards.findIndex((c) => c.node_id === pendingSelectNodeId);
    if (idx > 0) {
      setDueCards((prev) => [prev[idx], ...prev.slice(0, idx), ...prev.slice(idx + 1)]);
    }
    setPendingSelectNodeId(null);
  }, [pendingSelectNodeId, dueCards]);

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

      const reviewedCard = dueCards[0];
      setDueCards((prev) => {
        const remaining = prev.slice(1);
        if (drillMode === "line" && reviewedCard?.opponent_replies?.length) {
          for (const reply of reviewedCard.opponent_replies) {
            const nextIdx = remaining.findIndex((c) =>
              reply.due_child_node_ids.includes(c.node_id)
            );
            if (nextIdx !== -1) {
              const nextCard = remaining[nextIdx];
              const reordered = [
                nextCard,
                ...remaining.slice(0, nextIdx),
                ...remaining.slice(nextIdx + 1),
              ];
              setLineReplyNote(`Opponent replied ${reply.move_san} — continuing line`);
              return reordered;
            }
          }
        }
        setLineReplyNote(null);
        return remaining;
      });
      await fetchRepertoires();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Review failed");
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleSelectDueNodeFromTree = (nodeId: string) => {
    setDueCards((prev) => {
      const idx = prev.findIndex((c) => c.node_id === nodeId);
      if (idx <= 0) return prev;
      return [prev[idx], ...prev.slice(0, idx), ...prev.slice(idx + 1)];
    });
    setLineReplyNote(null);
    setViewTab("drill");
  };

  const handleDrillNodeFromAnalytics = (repertoireId: string, nodeId: string) => {
    setLineReplyNote(null);
    setPendingSelectNodeId(nodeId);
    setSelectedRepId(repertoireId);
    setViewTab("drill");
  };

  const handleTreeChanged = async () => {
    if (!selectedRepId) return;
    await Promise.all([
      fetchTree(selectedRepId),
      fetchDueCards(selectedRepId, drillMode),
      fetchRepertoires(),
    ]);
  };

  const handleAnalysisUpdate = useCallback(
    (payload: { elo: MaiaEloBucket; topHumanPrediction: MaiaMovePrediction | null }) => {
      setMaiaElo(payload.elo);
      setTopHumanPrediction(payload.topHumanPrediction);
    },
    []
  );

  const currentCard = dueCards[0] ?? null;
  const selectedRep = useMemo(
    () => repertoires.find((r) => r.id === selectedRepId) ?? null,
    [repertoires, selectedRepId]
  );

  useEffect(() => {
    setWhiteEval(null);
    setTopHumanPrediction(null);
  }, [currentCard?.node_id]);

  const totalDue = useMemo(
    () => repertoires.reduce((sum, rep) => sum + rep.due_count, 0),
    [repertoires]
  );

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand-lockup">
          <div className="brand-emblem" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 20H5v-2l2-2h10l2 2v2Z" />
              <path d="M8 16l1-4-3-1 1-4 4-3 3 1 2 3-2 2 2 2v4" />
              <circle cx="11" cy="7.5" r="0.6" fill="currentColor" />
            </svg>
          </div>
          <div>
            <h1 className="brand-title">ChessOpreps</h1>
            <p className="brand-subtitle">
              Opening Repertoire &amp; FSRS Spaced-Repetition Studio
            </p>
          </div>
        </div>

        <div className="header-pills">
          <div className="stat-pill">
            <span>Repertoires</span>
            <strong className="mono">{repertoires.length}</strong>
          </div>
          <div className="stat-pill">
            <span>Due Today</span>
            <strong className="mono" style={{ color: totalDue > 0 ? "var(--accent)" : "var(--good)" }}>
              {totalDue}
            </strong>
          </div>
        </div>
      </header>

      {statusMessage && (
        <div className="status-banner">
          <span>{statusMessage}</span>
          <button
            type="button"
            className="rep-delete-btn"
            aria-label="Dismiss status message"
            onClick={() => setStatusMessage(null)}
          >
            ×
          </button>
        </div>
      )}

      <div className="workspace-grid">
        <aside style={{ display: "grid", gap: "18px" }}>
          <section className="surface-card" style={{ display: "grid", gap: "12px" }}>
            <h2 className="section-heading">
              <span>Your Repertoires</span>
              <span className="badge mono">{repertoires.length}</span>
            </h2>

            {repertoires.length === 0 ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.86rem" }}>
                No repertoires imported yet. Upload or paste a PGN below to get started.
              </p>
            ) : (
              <div className="rep-list">
                {repertoires.map((rep) => {
                  const isActive = selectedRepId === rep.id;
                  return (
                    <div
                      key={rep.id}
                      className={`rep-item ${isActive ? "active" : ""}`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedRepId(rep.id)}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          textAlign: "left",
                          border: "none",
                          background: "transparent",
                          color: "var(--text)",
                          padding: 0,
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: "0.9rem",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {rep.title}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            marginTop: "3px",
                            fontSize: "0.76rem",
                            color: "var(--muted)",
                          }}
                        >
                          <span>{rep.side === "white" ? "♔ White" : "♚ Black"}</span>
                          <span>·</span>
                          <span
                            className="mono"
                            style={{
                              color: rep.due_count > 0 ? "var(--accent)" : "var(--good)",
                              fontWeight: 600,
                            }}
                          >
                            {rep.due_count} due
                          </span>
                          <span>/</span>
                          <span className="mono">{rep.total_nodes} nodes</span>
                        </div>
                      </button>

                      <button
                        type="button"
                        className="rep-delete-btn"
                        title={`Delete ${rep.title}`}
                        aria-label={`Delete ${rep.title}`}
                        onClick={() => handleDeleteRepertoire(rep.id, rep.title)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="surface-card">
            <form onSubmit={handleImport} style={{ display: "grid", gap: "13px" }}>
              <h2 className="section-heading">Import PGN Repertoire</h2>

              <div className="field-label">
                <span>Repertoire Side</span>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`segmented-btn ${side === "white" ? "active" : ""}`}
                    onClick={() => setSide("white")}
                  >
                    <span>♔</span>
                    <span>White</span>
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${side === "black" ? "active" : ""}`}
                    onClick={() => setSide("black")}
                  >
                    <span>♚</span>
                    <span>Black</span>
                  </button>
                </div>
              </div>

              <label className="field-label">
                <span>Title (optional)</span>
                <input
                  type="text"
                  className="text-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Auto-detect from PGN headers"
                />
              </label>

              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "0.82rem",
                  color: "var(--muted)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={splitByOpening}
                  onChange={(e) => setSplitByOpening(e.target.checked)}
                  style={{ accentColor: "var(--accent)" }}
                />
                <span>Split multi-game PGN by Opening header</span>
              </label>

              <div className="field-label">
                <span>Upload .pgn File</span>
                <label className="file-picker">
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      color: pgnFile ? "var(--text)" : "var(--muted)",
                    }}
                  >
                    {pgnFile ? pgnFile.name : "Choose a .pgn file..."}
                  </span>
                  <span className="badge">Browse</span>
                  <input
                    type="file"
                    accept=".pgn,text/plain"
                    onChange={(e) => setPgnFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>

              <label className="field-label">
                <span>Or Paste PGN</span>
                <textarea
                  rows={4}
                  className="textarea-input mono"
                  value={pgnText}
                  onChange={(e) => setPgnText(e.target.value)}
                  placeholder="1. e4 c6 2. d4 d5 ..."
                  style={{ fontSize: "0.82rem" }}
                />
              </label>

              <button type="submit" className="btn-primary" disabled={importing}>
                {importing ? "Importing..." : "Import Repertoire"}
              </button>
            </form>
          </section>
        </aside>

        <section style={{ display: "grid", gap: "14px", alignContent: "start" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
            }}
          >
            <div className="segmented-control" style={{ width: "auto" }}>
              <button
                type="button"
                className={`segmented-btn ${viewTab === "drill" ? "active" : ""}`}
                onClick={() => setViewTab("drill")}
                style={{ padding: "6px 12px" }}
              >
                Drill Studio
              </button>
              {selectedRep && (
                <>
                  <button
                    type="button"
                    className={`segmented-btn ${viewTab === "spar" ? "active" : ""}`}
                    onClick={() => setViewTab("spar")}
                    style={{ padding: "6px 12px" }}
                  >
                    Spar vs Maia-2
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${viewTab === "tree" ? "active" : ""}`}
                    onClick={() => setViewTab("tree")}
                    style={{ padding: "6px 12px" }}
                  >
                    Repertoire Lines
                  </button>
                </>
              )}
              <button
                type="button"
                className={`segmented-btn ${viewTab === "analytics" ? "active" : ""}`}
                onClick={() => setViewTab("analytics")}
                style={{ padding: "6px 12px" }}
              >
                Analytics
              </button>
            </div>

            {selectedRep && viewTab === "drill" && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "0.78rem", color: "var(--muted)" }}>Order:</span>
                <div className="segmented-control" style={{ width: "auto" }}>
                  <button
                    type="button"
                    className={`segmented-btn ${drillMode === "line" ? "active" : ""}`}
                    onClick={() => setDrillMode("line")}
                    style={{ padding: "5px 11px", fontSize: "0.78rem" }}
                  >
                    Line Flow
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${drillMode === "due" ? "active" : ""}`}
                    onClick={() => setDrillMode("due")}
                    style={{ padding: "5px 11px", fontSize: "0.78rem" }}
                  >
                    Due First
                  </button>
                </div>
              </div>
            )}
          </div>

          {viewTab === "analytics" ? (
            <AnalyticsPanel
              selectedRepId={selectedRepId}
              onDrillNode={handleDrillNodeFromAnalytics}
            />
          ) : viewTab === "spar" && selectedRep ? (
            <MaiaSparBoard
              repertoireId={selectedRep.id}
              title={selectedRep.title}
              side={selectedRep.side}
              treeNodes={treeNodes}
              loadingTree={loadingTree}
            />
          ) : viewTab === "tree" && selectedRep ? (
            <RepertoireTreePanel
              repertoireId={selectedRep.id}
              title={selectedRep.title}
              side={selectedRep.side}
              nodes={treeNodes}
              loading={loadingTree}
              onSelectDueNode={handleSelectDueNodeFromTree}
              onTreeChanged={handleTreeChanged}
            />
          ) : loadingDue ? (
            <div className="surface-card" style={{ color: "var(--muted)", padding: "28px" }}>
              Loading due drills...
            </div>
          ) : currentCard ? (
            <div className="drill-column">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    Active Drill Queue
                  </span>
                  {lineReplyNote && (
                    <span className="badge eco" style={{ fontSize: "0.72rem" }}>
                      {lineReplyNote}
                    </span>
                  )}
                </div>
                <span className="badge due mono">
                  {dueCards.length} {dueCards.length === 1 ? "card" : "cards"} due
                </span>
              </div>

              <OpeningDrillBoard
                card={currentCard}
                onReview={handleReview}
                onSkip={() => {
                  setLineReplyNote(null);
                  setDueCards((prev) =>
                    prev.length > 1 ? [...prev.slice(1), prev[0]] : prev
                  );
                }}
                submitting={submittingReview}
                evalForWhite={whiteEval}
              />

              <EngineAnalysisBar
                fen={currentCard.parent_normalized_fen}
                expectedMoveUci={currentCard.move_uci}
                expectedMoveSan={currentCard.move_san}
                onEvalChange={setWhiteEval}
                onAnalysisUpdate={handleAnalysisUpdate}
              />

              <CoachingPanel
                nodeId={currentCard.node_id}
                expectedMoveSan={currentCard.move_san}
                expectedMoveUci={currentCard.move_uci}
                maiaElo={maiaElo}
                topHumanPrediction={topHumanPrediction}
                whiteEval={whiteEval}
              />
            </div>
          ) : (
            <div
              className="surface-card"
              style={{
                padding: "42px 28px",
                textAlign: "center",
                display: "grid",
                gap: "8px",
                justifyItems: "center",
                color: "var(--muted)",
              }}
            >
              <div style={{ fontSize: "1.6rem", color: "var(--accent)" }}>
                {selectedRepId ? "✓" : "♞"}
              </div>
              <strong style={{ color: "var(--text)", fontSize: "1rem" }}>
                {selectedRepId
                  ? "Session Complete"
                  : "Ready to Train"}
              </strong>
              <span style={{ fontSize: "0.88rem", maxWidth: "360px" }}>
                {selectedRepId
                  ? "All due cards for this repertoire are complete. Select another repertoire or import new lines."
                  : "Import a PGN repertoire from the left panel to begin drilling with Stockfish 19 and Maia-2."}
              </span>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
