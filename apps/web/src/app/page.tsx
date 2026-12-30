"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import OpeningDrillBoard, { DrillCard } from "@/components/OpeningDrillBoard";
import EngineAnalysisBar from "@/components/EngineAnalysisBar";
import CoachingPanel from "@/components/CoachingPanel";
import MaiaSparBoard, { type CustomSparPosition } from "@/components/MaiaSparBoard";
import AnalyticsPanel from "@/components/AnalyticsPanel";
import GameAnalysisPanel from "@/components/GameAnalysisPanel";
import ExternalImportPanel from "@/components/ExternalImportPanel";
import RepertoireBuilderPanel from "@/components/RepertoireBuilderPanel";
import SwissPairingsPanel from "@/components/SwissPairingsPanel";
import UscfEstimatorPanel from "@/components/UscfEstimatorPanel";
import RepertoireTreePanel, {
  type RepertoireTreeNode,
} from "@/components/RepertoireTreePanel";
import { apiFetch, setStoredToken } from "@/lib/api";
import {
  LAYOUT_PRESETS,
  THEME_PRESETS,
  type LayoutId,
  type ThemeId,
} from "@/lib/appearance";
import type { MaiaEloBucket } from "@/lib/chessTensor";
import type { MaiaMovePrediction, StockfishEval } from "@/lib/engines";

interface RepertoireSummary {
  id: string;
  title: string;
  side: "white" | "black";
  total_nodes: number;
  due_count: number;
}

export default function HomePage() {
  const [repertoires, setRepertoires] = useState<RepertoireSummary[]>([]);
  const [repRefreshKey, setRepRefreshKey] = useState(0);
  const [selectedRepId, setSelectedRepId] = useState<string | null>(null);
  const [dueCards, setDueCards] = useState<DrillCard[]>([]);
  const [loadingDue, setLoadingDue] = useState(false);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [resettingDrills, setResettingDrills] = useState(false);
  const [whiteEval, setWhiteEval] = useState<StockfishEval | null>(null);
  const [maiaElo, setMaiaElo] = useState<MaiaEloBucket>(1500);
  const [topHumanPrediction, setTopHumanPrediction] = useState<MaiaMovePrediction | null>(null);
  const [drillMode, setDrillMode] = useState<"line" | "due">("line");
  const [viewTab, setViewTab] = useState<"home" | "drill" | "builder" | "spar" | "tree" | "import" | "analysis" | "analytics" | "swiss" | "uscf">("home");
  const [treeNodes, setTreeNodes] = useState<RepertoireTreeNode[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const [lineReplyNote, setLineReplyNote] = useState<string | null>(null);
  const [pendingSelectTarget, setPendingSelectTarget] = useState<{
    repertoireId: string;
    nodeId: string;
  } | null>(null);
  const [loadedDueRepId, setLoadedDueRepId] = useState<string | null>(null);
  const [externalAnalysisPgn, setExternalAnalysisPgn] = useState<{ id: number; pgn: string } | null>(null);
  const [customSparPos, setCustomSparPos] = useState<CustomSparPosition | null>(null);

  const [title, setTitle] = useState("");
  const [side, setSide] = useState<"white" | "black">("black");
  const [splitByOpening, setSplitByOpening] = useState(true);
  const [pgnText, setPgnText] = useState("");
  const [pgnFile, setPgnFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [authUser, setAuthUser] = useState<{ username: string; authenticated: boolean }>({
    username: "local",
    authenticated: false,
  });
  const [showAuthBox, setShowAuthBox] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [theme, setTheme] = useState<ThemeId>("indigo");
  const [layout, setLayout] = useState<LayoutId>("sidebar");
  const [showAppearance, setShowAppearance] = useState(false);
  const [showImportPgn, setShowImportPgn] = useState(false);

  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem("chessopreps.theme") as ThemeId | null;
      const savedLayout = localStorage.getItem("chessopreps.layout") as LayoutId | null;
      const savedCustomSpar = localStorage.getItem("firstmove.spar.customPos");
      if (savedTheme && THEME_PRESETS.some((t) => t.id === savedTheme)) {
        setTheme(savedTheme);
      }
      if (savedLayout && LAYOUT_PRESETS.some((l) => l.id === savedLayout)) {
        setLayout(savedLayout);
      }
      if (savedCustomSpar) {
        const parsed = JSON.parse(savedCustomSpar) as CustomSparPosition;
        if (parsed && typeof parsed.fen === "string" && parsed.title) {
          setCustomSparPos(parsed);
        }
      }
    } catch {
      // Ignore storage access failures
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("chessopreps.theme", theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      if (customSparPos) {
        localStorage.setItem("firstmove.spar.customPos", JSON.stringify(customSparPos));
      } else {
        localStorage.removeItem("firstmove.spar.customPos");
      }
    } catch {
      // Ignore storage access failures
    }
  }, [customSparPos]);

  useEffect(() => {
    document.documentElement.dataset.layout = layout;
    try {
      localStorage.setItem("chessopreps.layout", layout);
    } catch {
      // Ignore
    }
  }, [layout]);

  const fetchCurrentUser = useCallback(async () => {
    try {
      const res = await apiFetch("/api/auth/me");
      if (res.status === 401) {
        setStoredToken(null);
        setAuthUser({ username: "local", authenticated: false });
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      setAuthUser({
        username: data.username ?? "local",
        authenticated: Boolean(data.authenticated),
      });
    } catch {
      // Backend may not be running yet
    }
  }, []);

  const fetchRepertoires = useCallback(async () => {
    try {
      const res = await apiFetch("/api/repertoires");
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
      setLoadedDueRepId(null);
      setLineReplyNote(null);
      try {
        const res = await apiFetch(
          `/api/repertoires/${repertoireId}/due?mode=${mode}`
        );
        if (!res.ok) throw new Error("Failed to fetch due cards");
        const data = await res.json();
        setDueCards(data.cards ?? []);
        setLoadedDueRepId(repertoireId);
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
      const res = await apiFetch(`/api/repertoires/${repertoireId}/tree`);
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
    let cancelled = false;
    (async () => {
      await fetchCurrentUser();
      if (!cancelled) {
        await fetchRepertoires();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchCurrentUser, fetchRepertoires]);

  useEffect(() => {
    if (selectedRepId) {
      fetchDueCards(selectedRepId, drillMode);
    }
  }, [selectedRepId, drillMode, fetchDueCards]);

  useEffect(() => {
    if (selectedRepId && (viewTab === "tree" || viewTab === "spar" || viewTab === "analysis")) {
      fetchTree(selectedRepId);
    } else if (!selectedRepId) {
      setTreeNodes([]);
    }
  }, [selectedRepId, viewTab, fetchTree]);

  useEffect(() => {
    if (
      !pendingSelectTarget ||
      loadingDue ||
      loadedDueRepId !== pendingSelectTarget.repertoireId
    ) {
      return;
    }
    const idx = dueCards.findIndex((c) => c.node_id === pendingSelectTarget.nodeId);
    if (idx > 0) {
      setDueCards((prev) => [prev[idx], ...prev.slice(0, idx), ...prev.slice(idx + 1)]);
    }
    setPendingSelectTarget(null);
  }, [pendingSelectTarget, loadingDue, loadedDueRepId, dueCards]);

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

      const res = await apiFetch("/api/repertoires/import", {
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
      setShowImportPgn(false);
      await fetchRepertoires();
      setRepRefreshKey((k) => k + 1);
      setSelectedRepId(result.repertoire_id);
      setViewTab("drill");
      await fetchDueCards(result.repertoire_id, drillMode);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Import error");
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteRepertoire = async (repId: string, repTitle: string) => {
    try {
      const res = await apiFetch(`/api/repertoires/${repId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to delete repertoire");
      setStatusMessage(`Deleted "${repTitle}".`);
      await fetchRepertoires();
      setRepRefreshKey((k) => k + 1);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Delete error");
    }
  };

  const handleReview = async (nodeId: string, rating: 1 | 2 | 3 | 4) => {
    if (submittingReview) return;
    setSubmittingReview(true);
    try {
      const res = await apiFetch("/api/drills/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, rating }),
      });
      if (!res.ok) throw new Error("Failed to save review");

      const reviewedCard = dueCards[0];
      setDueCards((prev) => {
        const remaining = prev.slice(1);
        // Re-queue missed ("Again") cards shortly later in this session so they get re-drilled
        if (rating === 1 && reviewedCard) {
          const insertAt = Math.min(2, remaining.length);
          const requeued = [
            ...remaining.slice(0, insertAt),
            reviewedCard,
            ...remaining.slice(insertAt),
          ];
          setLineReplyNote(`Missed ${reviewedCard.move_san} — re-queued for another attempt`);
          return requeued;
        }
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
    setPendingSelectTarget({ repertoireId, nodeId });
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
    setRepRefreshKey((k) => k + 1);
  };

  const handleAnalysisUpdate = useCallback(
    (payload: { elo: MaiaEloBucket; topHumanPrediction: MaiaMovePrediction | null }) => {
      setMaiaElo(payload.elo);
      setTopHumanPrediction(payload.topHumanPrediction);
    },
    []
  );

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: authUsername.trim(),
          password: authPassword,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Authentication failed");
      }
      const data = await res.json();
      setStoredToken(data.access_token);
      setAuthUser({ username: data.user.username, authenticated: true });
      setShowAuthBox(false);
      setAuthPassword("");
      setSelectedRepId(null);
      setDueCards([]);
      setTreeNodes([]);
      setStatusMessage(`Signed in as @${data.user.username}.`);
      setRepRefreshKey((k) => k + 1);
      await fetchRepertoires();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Auth error");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setStoredToken(null);
    setAuthUser({ username: "local", authenticated: false });
    setSelectedRepId(null);
    setDueCards([]);
    setTreeNodes([]);
    setStatusMessage("Switched back to local profile.");
    setRepRefreshKey((k) => k + 1);
    await fetchRepertoires();
  };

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

  const handleResetDrillStudio = async () => {
    if (!selectedRep) return;
    const confirmed = window.confirm(
      `Reset all drill progress for "${selectedRep.title}"? Every move card in this repertoire will become due again.`
    );
    if (!confirmed) return;

    setResettingDrills(true);
    setStatusMessage(null);
    try {
      const res = await apiFetch(`/api/repertoires/${selectedRep.id}/reset-drills`, {
        method: "POST",
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.detail ?? "Failed to reset drills.");
      }
      const data = await res.json();
      setLineReplyNote(null);
      await fetchRepertoires();
      await Promise.all([
        fetchDueCards(selectedRep.id, drillMode),
        fetchTree(selectedRep.id),
      ]);
      setRepRefreshKey((k) => k + 1);
      setStatusMessage(
        `Reset ${data.reset_count ?? 0} drill card${data.reset_count === 1 ? "" : "s"} for "${selectedRep.title}".`
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Failed to reset drills.");
    } finally {
      setResettingDrills(false);
    }
  };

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
            <h1 className="brand-title">FirstMove</h1>
            <p className="brand-subtitle">
              Guided Training &amp; Opening Studio
            </p>
          </div>
        </div>

        <div className="header-pills">
          <button
            type="button"
            className="stat-pill"
            onClick={() => setShowAppearance((v) => !v)}
            title="Switch website color theme, chessboard squares, and page layout"
            style={{
              borderColor: showAppearance ? "var(--accent)" : undefined,
              color: showAppearance ? "var(--accent)" : undefined,
            }}
          >
            <span>🎨</span>
            <span>Appearance</span>
          </button>
          {authUser.authenticated ? (
            <button
              type="button"
              className="stat-pill"
              onClick={handleSignOut}
              title="Click to sign out back to local profile"
              style={{ borderColor: "rgba(52, 211, 153, 0.4)" }}
            >
              <span>@{authUser.username}</span>
              <strong style={{ color: "var(--muted)", fontSize: "0.75rem" }}>Sign out</strong>
            </button>
          ) : (
            <button
              type="button"
              className="stat-pill"
              onClick={() => {
                setShowAuthBox((v) => !v);
                setAuthError(null);
              }}
            >
              <span>Profile</span>
              <strong style={{ color: "var(--accent)" }}>Sign In</strong>
            </button>
          )}
        </div>
      </header>

      {showAppearance && (
        <section className="surface-card" style={{ display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <div>
              <strong style={{ fontSize: "0.94rem" }}>Theme &amp; Page Layout</strong>
              <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
                Instant switch saved to this browser — applies to all panels &amp; chessboards
              </div>
            </div>
            <button type="button" className="btn-ghost" onClick={() => setShowAppearance(false)}>
              Done
            </button>
          </div>

          <div style={{ display: "grid", gap: "7px" }}>
            <span className="kpi-label">Color &amp; Board Themes (8)</span>
            <div className="theme-swatch-grid">
              {THEME_PRESETS.map((preset) => {
                const isSelected = theme === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`theme-swatch-btn ${isSelected ? "active" : ""}`}
                    onClick={() => setTheme(preset.id)}
                  >
                    <svg
                      width="28"
                      height="28"
                      viewBox="0 0 28 28"
                      style={{
                        borderRadius: "5px",
                        border: `1.5px solid ${preset.accent}`,
                        flexShrink: 0,
                      }}
                    >
                      <rect x="0" y="0" width="14" height="14" fill={preset.boardLight} />
                      <rect x="14" y="0" width="14" height="14" fill={preset.boardDark} />
                      <rect x="0" y="14" width="14" height="14" fill={preset.boardDark} />
                      <rect x="14" y="14" width="14" height="14" fill={preset.boardLight} />
                    </svg>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "0.8rem", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {preset.name}
                      </div>
                      <div style={{ fontSize: "0.69rem", color: "var(--muted)" }}>{preset.subtitle}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: "grid", gap: "7px" }}>
            <span className="kpi-label">Page Layouts (4)</span>
            <div className="layout-pill-grid">
              {LAYOUT_PRESETS.map((preset) => {
                const isSelected = layout === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`theme-swatch-btn ${isSelected ? "active" : ""}`}
                    onClick={() => setLayout(preset.id)}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "0.8rem", fontWeight: 700 }}>{preset.name}</div>
                      <div style={{ fontSize: "0.69rem", color: "var(--muted)" }}>{preset.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {showAuthBox && !authUser.authenticated && (
        <section className="surface-card" style={{ marginBottom: "16px", display: "grid", gap: "10px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "0.92rem" }}>
              {authMode === "login" ? "Sign In to Multi-User Account" : "Create Account"}
            </strong>
            <div className="segmented-control" style={{ width: "auto" }}>
              <button
                type="button"
                className={`segmented-btn ${authMode === "login" ? "active" : ""}`}
                onClick={() => setAuthMode("login")}
                style={{ padding: "4px 10px", fontSize: "0.76rem" }}
              >
                Sign In
              </button>
              <button
                type="button"
                className={`segmented-btn ${authMode === "register" ? "active" : ""}`}
                onClick={() => setAuthMode("register")}
                style={{ padding: "4px 10px", fontSize: "0.76rem" }}
              >
                Register
              </button>
            </div>
          </div>

          <form onSubmit={handleAuthSubmit} style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <input
              type="text"
              className="text-input"
              value={authUsername}
              onChange={(e) => setAuthUsername(e.target.value)}
              placeholder="Username"
              style={{ flex: "1 1 160px" }}
              required
            />
            <input
              type="password"
              className="text-input"
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
              placeholder="Password (min 4 chars)"
              style={{ flex: "1 1 160px" }}
              required
            />
            <button type="submit" className="btn-primary" disabled={authBusy} style={{ padding: "8px 14px" }}>
              {authBusy ? "..." : authMode === "login" ? "Sign In" : "Create Account"}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setShowAuthBox(false)}>
              Cancel
            </button>
          </form>
          {authError && <div style={{ color: "var(--bad)", fontSize: "0.8rem" }}>{authError}</div>}
        </section>
      )}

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

      <div
        className={`layout-root ${
          viewTab === "home" || viewTab === "builder" || viewTab === "analysis" || viewTab === "import" || viewTab === "swiss" || viewTab === "uscf"
            ? "full-stage"
            : "has-rep-rail"
        }`}
      >
        <nav className="feature-nav" aria-label="Workspace features">
            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "home" ? "active" : ""}`}
              onClick={() => setViewTab("home")}
              title="Today's coaching plan & quick actions"
            >
              <span>✨</span>
              <span>Today</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "drill" ? "active" : ""}`}
              onClick={() => setViewTab("drill")}
              title="Spaced repetition drills & Gemini Coach"
            >
              <span>♟</span>
              <span>Drill Studio</span>
              {totalDue > 0 && <span className="feature-nav-count">{totalDue}</span>}
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "builder" ? "active" : ""}`}
              onClick={() => setViewTab("builder")}
              title="Build an interactive opening tree from Lichess, Chess.com, or both and export .tree"
            >
              <span>🌳</span>
              <span>Repertoire Builder</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "spar" ? "active" : ""}`}
              onClick={() => setViewTab("spar")}
              title="Live 1100–1900 Elo Maia-2 sparring"
            >
              <span>⚡</span>
              <span>Spar vs Maia-2</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "tree" ? "active" : ""}`}
              onClick={() => setViewTab("tree")}
              title="Move tree, notes & .pgn export"
            >
              <span>🌿</span>
              <span>Repertoire Lines</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "import" ? "active" : ""}`}
              onClick={() => setViewTab("import")}
              title="Import & merge Bullet, Blitz, Rapid, Classical games from Lichess & Chess.com"
            >
              <span>☁</span>
              <span>Import Online Games</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "analysis" ? "active" : ""}`}
              onClick={() => setViewTab("analysis")}
              title="Stockfish 19 & Maia-2 analysis, PV comparison & save to drills"
            >
              <span>🔍</span>
              <span>Game Analysis</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "analytics" ? "active" : ""}`}
              onClick={() => setViewTab("analytics")}
              title="Memory retention, weak lines & pgvector sync"
            >
              <span>📊</span>
              <span>Insights</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "swiss" ? "active" : ""}`}
              onClick={() => setViewTab("swiss")}
              title="Swiss & Accelerated Swiss round pairings with website header & bye parsing"
            >
              <span>🏆</span>
              <span>Swiss Pairings</span>
            </button>

            <button
              type="button"
              className={`feature-nav-btn ${viewTab === "uscf" ? "active" : ""}`}
              onClick={() => setViewTab("uscf")}
              title="USCF Rating Estimator using official US Chess formulas & bonus rules"
            >
              <span>📈</span>
              <span>USCF Estimator</span>
            </button>
          </nav>

          <aside className="rep-rail">
            <section className="surface-card" style={{ display: "grid", gap: "12px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <h2 className="section-heading">
                  <span>Repertoires</span>
                  <span className="badge mono">{repertoires.length}</span>
                </h2>
                <button
                  type="button"
                  className="btn-ghost accent"
                  style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                  onClick={() => setShowImportPgn((v) => !v)}
                >
                  {showImportPgn ? "Close" : "+ Import PGN"}
                </button>
              </div>

              {repertoires.length === 0 ? (
                <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.84rem" }}>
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
                              fontSize: "0.86rem",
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
                              marginTop: "2px",
                              fontSize: "0.74rem",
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
                            <span className="mono">{rep.total_nodes}</span>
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

            {(showImportPgn || repertoires.length === 0) && (
              <section className="surface-card">
                <form onSubmit={handleImport} style={{ display: "grid", gap: "12px" }}>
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
            )}
          </aside>

        <section className="main-stage">
          {viewTab === "home" && (
            <div style={{ display: "grid", gap: "18px" }}>
              {/* Chessalyz-inspired Coaching Hero */}
              <div
                className="surface-card"
                style={{
                  padding: "28px 26px",
                  display: "grid",
                  gap: "18px",
                  background:
                    "radial-gradient(circle at top right, var(--accent-soft), transparent 55%), var(--bg-card)",
                  border: "1px solid var(--border-strong)",
                }}
              >
                <div style={{ display: "grid", gap: "8px", maxWidth: "700px" }}>
                  <span className="badge eco" style={{ width: "fit-content", fontSize: "0.72rem" }}>
                    Guided Training Workspace · Stockfish 19 Full + Maia-2
                  </span>
                  <h2 style={{ margin: 0, fontSize: "1.85rem", lineHeight: 1.15, letterSpacing: "-0.02em" }}>
                    Fix the thinking. The rating follows.
                  </h2>
                  <p style={{ margin: 0, color: "var(--text-soft)", fontSize: "0.95rem", lineHeight: 1.55 }}>
                    Review your games through guided critical moments first, turn real mistakes into spaced-repetition drills, and spar key positions against human-like Maia-2.
                  </p>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: "10px 18px", fontSize: "0.9rem" }}
                    onClick={() => setViewTab("analysis")}
                  >
                    🔍 Analyze a Game
                  </button>
                  <button
                    type="button"
                    className="btn-ghost accent"
                    style={{ padding: "10px 16px", fontSize: "0.88rem" }}
                    onClick={() => setViewTab("drill")}
                  >
                    ♟ Start Drills{totalDue > 0 ? ` (${totalDue} due)` : ""}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ padding: "10px 16px", fontSize: "0.88rem" }}
                    onClick={() => setViewTab("spar")}
                  >
                    ⚡ Spar vs Maia-2
                  </button>
                </div>
              </div>

              {/* Today's 3-Step Coaching Loop */}
              <div style={{ display: "grid", gap: "10px" }}>
                <h3 style={{ margin: 0, fontSize: "0.95rem", color: "var(--text-soft)" }}>
                  Today&apos;s Coaching Loop
                </h3>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                    gap: "12px",
                  }}
                >
                  <button
                    type="button"
                    className="surface-card"
                    onClick={() => setViewTab("drill")}
                    style={{
                      textAlign: "left",
                      cursor: "pointer",
                      display: "grid",
                      gap: "8px",
                      padding: "18px",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="badge mono" style={{ fontSize: "0.7rem" }}>Step 1</span>
                      <span className="mono" style={{ fontSize: "0.78rem", color: totalDue > 0 ? "var(--accent)" : "var(--muted)", fontWeight: 600 }}>
                        {totalDue} due
                      </span>
                    </div>
                    <strong style={{ fontSize: "0.98rem", color: "var(--text)" }}>Review Due Drills</strong>
                    <span style={{ fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.45 }}>
                      Keep your opening lines sharp with active recall and spaced repetition.
                    </span>
                  </button>

                  <button
                    type="button"
                    className="surface-card"
                    onClick={() => setViewTab("analysis")}
                    style={{
                      textAlign: "left",
                      cursor: "pointer",
                      display: "grid",
                      gap: "8px",
                      padding: "18px",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="badge mono" style={{ fontSize: "0.7rem" }}>Step 2</span>
                      <span className="mono" style={{ fontSize: "0.76rem", color: "var(--muted)" }}>Guided Review</span>
                    </div>
                    <strong style={{ fontSize: "0.98rem", color: "var(--text)" }}>Spot Critical Moments</strong>
                    <span style={{ fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.45 }}>
                      Write down your thinking before revealing Stockfish 19 Full and Maia-2.
                    </span>
                  </button>

                  <button
                    type="button"
                    className="surface-card"
                    onClick={() => setViewTab("spar")}
                    style={{
                      textAlign: "left",
                      cursor: "pointer",
                      display: "grid",
                      gap: "8px",
                      padding: "18px",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="badge mono" style={{ fontSize: "0.7rem" }}>Step 3</span>
                      <span className="mono" style={{ fontSize: "0.76rem", color: "var(--muted)" }}>1100–1900 Elo</span>
                    </div>
                    <strong style={{ fontSize: "0.98rem", color: "var(--text)" }}>Spar vs Human-Like Maia-2</strong>
                    <span style={{ fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.45 }}>
                      Practice your repertoire and tough game moments against realistic replies.
                    </span>
                  </button>
                </div>
              </div>

              {/* Workspace Snapshot + Full Toolkit */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "12px" }}>
                <div className="surface-card" style={{ display: "grid", gap: "10px", padding: "18px" }}>
                  <strong style={{ fontSize: "0.9rem" }}>Your Repertoire Snapshot</strong>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                    <div className="kpi-card">
                      <span className="kpi-label">Repertoires</span>
                      <span className="kpi-value mono">{repertoires.length}</span>
                    </div>
                    <div className="kpi-card">
                      <span className="kpi-label">Due Cards</span>
                      <span className="kpi-value mono">{totalDue}</span>
                    </div>
                  </div>
                  {selectedRep ? (
                    <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>
                      Active: <strong style={{ color: "var(--text)" }}>{selectedRep.title}</strong> ({selectedRep.side}, {selectedRep.total_nodes} moves)
                    </div>
                  ) : (
                    <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>
                      Import a PGN or online games to build your first repertoire.
                    </div>
                  )}
                </div>

                <div className="surface-card" style={{ display: "grid", gap: "10px", padding: "18px" }}>
                  <strong style={{ fontSize: "0.9rem" }}>All Tools</strong>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    <button type="button" className="btn-ghost" onClick={() => setViewTab("import")}>
                      ☁ Import Online Games
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setViewTab("tree")}>
                      🌿 Repertoire Lines
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setViewTab("analytics")}>
                      📊 Insights
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setViewTab("swiss")}>
                      🏆 Swiss Pairings
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setViewTab("uscf")}>
                      📈 USCF Estimator
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {selectedRep && viewTab === "drill" && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
              }}
            >
              <span style={{ fontSize: "0.84rem", color: "var(--muted)" }}>
                Drilling <strong style={{ color: "var(--text)" }}>{selectedRep.title}</strong>
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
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
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={resettingDrills}
                  onClick={handleResetDrillStudio}
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                  title="Reset all drill progress for this repertoire so every card is due again"
                >
                  {resettingDrills ? "Resetting..." : "↺ Reset Drills"}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={resettingDrills}
                  onClick={() => {
                    const ok = window.confirm(
                      `Remove imported repertoire "${selectedRep.title}"? This permanently deletes its moves and drill cards.`
                    );
                    if (ok) void handleDeleteRepertoire(selectedRep.id, selectedRep.title);
                  }}
                  style={{ padding: "5px 10px", fontSize: "0.76rem", color: "var(--bad)" }}
                  title="Delete this imported PGN repertoire and its drill cards"
                >
                  🗑 Remove PGN
                </button>
              </div>
            </div>
          )}

          <div style={{ display: viewTab === "swiss" ? "block" : "none" }}>
            <SwissPairingsPanel />
          </div>

          <div style={{ display: viewTab === "uscf" ? "block" : "none" }}>
            <UscfEstimatorPanel />
          </div>

          <div style={{ display: viewTab === "builder" ? "block" : "none" }}>
            <RepertoireBuilderPanel
              onRepertoireImported={async (repId) => {
                await fetchRepertoires();
                setSelectedRepId(repId);
                await fetchDueCards(repId, drillMode);
              }}
            />
          </div>

          <div style={{ display: viewTab === "import" ? "block" : "none" }}>
            <ExternalImportPanel
              onRepertoireImported={async (repId) => {
                await fetchRepertoires();
                setSelectedRepId(repId);
                await fetchDueCards(repId, drillMode);
              }}
              onAnalyzeGame={(pgn) => {
                setExternalAnalysisPgn({ id: Date.now(), pgn });
                setViewTab("analysis");
              }}
            />
          </div>

          <div style={{ display: viewTab === "analysis" ? "block" : "none" }}>
            <GameAnalysisPanel
              selectedRepId={selectedRepId}
              selectedRepTitle={selectedRep?.title ?? null}
              selectedRepSide={selectedRep?.side ?? side}
              treeNodes={selectedRep ? treeNodes : []}
              onRepertoireUpdated={handleTreeChanged}
              externalPgn={externalAnalysisPgn}
              isActiveTab={viewTab === "analysis"}
              onSparPosition={(pos) => {
                setCustomSparPos(pos);
                setViewTab("spar");
              }}
            />
          </div>

          {viewTab === "swiss" ||
          viewTab === "uscf" ||
          viewTab === "builder" ||
          viewTab === "import" ||
          viewTab === "analysis" ? null : viewTab === "analytics" ? (
            <AnalyticsPanel
              selectedRepId={selectedRepId}
              refreshKey={repRefreshKey}
              onDrillNode={handleDrillNodeFromAnalytics}
            />
          ) : viewTab === "spar" ? (
            selectedRep || customSparPos ? (
              <MaiaSparBoard
                repertoireId={selectedRep?.id ?? "custom-training"}
                title={selectedRep?.title ?? "Custom Position"}
                side={selectedRep?.side ?? side}
                treeNodes={selectedRep ? treeNodes : []}
                loadingTree={selectedRep ? loadingTree : false}
                customPosition={customSparPos}
                onClearCustomPosition={() => setCustomSparPos(null)}
              />
            ) : (
              <div className="surface-card" style={{ padding: "28px", display: "grid", gap: "8px", color: "var(--muted)" }}>
                <strong style={{ color: "var(--text)" }}>Select or Import a Repertoire to Spar</strong>
                <span style={{ fontSize: "0.86rem" }}>
                  Import a PGN repertoire from the left panel first so Maia-2 can track your book moves and flag deviations.
                </span>
              </div>
            )
          ) : viewTab === "tree" ? (
            selectedRep ? (
              <RepertoireTreePanel
                repertoireId={selectedRep.id}
                title={selectedRep.title}
                side={selectedRep.side}
                nodes={treeNodes}
                loading={loadingTree}
                onSelectDueNode={handleSelectDueNodeFromTree}
                onTreeChanged={handleTreeChanged}
              />
            ) : (
              <div className="surface-card" style={{ padding: "28px", display: "grid", gap: "8px", color: "var(--muted)" }}>
                <strong style={{ color: "var(--text)" }}>No Repertoire Selected</strong>
                <span style={{ fontSize: "0.86rem" }}>
                  Import or select a repertoire from the left panel to browse moves, edit theory notes, and export .pgn files.
                </span>
              </div>
            )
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
              <span style={{ fontSize: "0.88rem", maxWidth: "380px" }}>
                {selectedRepId
                  ? "All due cards for this repertoire are complete. Select another repertoire, spar against Maia-2, or analyze a played game."
                  : "Import a PGN repertoire from the left panel to begin drilling, or open Import Games to fetch your Lichess & Chess.com games."}
              </span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px", justifyContent: "center" }}>
                <button
                  type="button"
                  className="btn-ghost accent"
                  onClick={() => setViewTab("import")}
                >
                  Import Online Games →
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setViewTab("analysis")}
                >
                  Analyze PGN Game →
                </button>
                {selectedRepId && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setViewTab("spar")}
                  >
                    Spar vs Maia-2 →
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
