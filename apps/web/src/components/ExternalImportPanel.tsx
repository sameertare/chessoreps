"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";

interface ExternalGamePreview {
  id: string;
  platform: "lichess" | "chesscom";
  white: string;
  black: string;
  white_elo?: number | null;
  black_elo?: number | null;
  result: string;
  opening?: string | null;
  time_class: string;
  played_at?: string | null;
  pgn: string;
}

interface TreeBuildResponse {
  title: string;
  side: "white" | "black" | "both";
  filename: string;
  games_filename?: string;
  games_count: number;
  lichess_count: number;
  chesscom_count: number;
  nodes_count: number;
  pgn: string;
  games_pgn?: string;
  games_preview: ExternalGamePreview[];
  repertoire: {
    repertoire_id: string;
    title: string;
    side: "white" | "black";
    nodes_imported: number;
    cards_created: number;
  } | null;
}

interface ExternalImportPanelProps {
  onRepertoireImported?: (repertoireId: string) => Promise<void> | void;
  onAnalyzeGame?: (pgn: string) => void;
}

type CountOption = "100" | "200" | "300" | "all";
type TimeControl = "bullet" | "blitz" | "rapid" | "classical";

const TIME_CONTROL_OPTIONS: { id: TimeControl; label: string }[] = [
  { id: "bullet", label: "Bullet" },
  { id: "blitz", label: "Blitz" },
  { id: "rapid", label: "Rapid" },
  { id: "classical", label: "Classical" },
];

export default function ExternalImportPanel({
  onRepertoireImported,
  onAnalyzeGame,
}: ExternalImportPanelProps) {
  const [platform, setPlatform] = useState<"both" | "lichess" | "chesscom">("both");
  const [lichessUser, setLichessUser] = useState("");
  const [chesscomUser, setChesscomUser] = useState("");
  const [side, setSide] = useState<"white" | "black" | "both">("white");
  const [timeControls, setTimeControls] = useState<TimeControl[]>([]);
  const [countOption, setCountOption] = useState<CountOption>("100");
  const [sinceDate, setSinceDate] = useState("");
  const [maxPly, setMaxPly] = useState<number>(24);
  const [customTitle, setCustomTitle] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TreeBuildResponse | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const toggleTimeControl = (tc: TimeControl) => {
    setTimeControls((prev) =>
      prev.includes(tc) ? prev.filter((item) => item !== tc) : [...prev, tc]
    );
  };

  const triggerDownload = (filename: string, pgn: string) => {
    const blob = new Blob([pgn], { type: "application/x-chess-pgn;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleBuild = async (
    saveAsRepertoire: boolean,
    downloadKind: "none" | "tree" | "games"
  ) => {
    setError(null);
    setStatusNote(null);

    if ((platform === "lichess" || platform === "both") && !lichessUser.trim()) {
      setError("Enter your Lichess username.");
      return;
    }
    if ((platform === "chesscom" || platform === "both") && !chesscomUser.trim()) {
      setError("Enter your Chess.com username.");
      return;
    }
    if (saveAsRepertoire && side === "both") {
      setError("Select Playing as White or Playing as Black to import a drill repertoire.");
      return;
    }
    if (downloadKind === "tree" && side === "both") {
      setError("Select White or Black to export a single-side Opening Tree, or click Download All Games (.pgn).");
      return;
    }

    const limit = countOption === "all" ? null : Number(countOption);

    const reqPlatform = platform;
    setLoading(true);
    try {
      const res = await apiFetch("/api/external-games/tree", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform,
          lichess_username: lichessUser.trim() || null,
          chesscom_username: chesscomUser.trim() || null,
          side,
          limit,
          since_date: sinceDate.trim() || null,
          time_controls: timeControls.length > 0 ? timeControls : null,
          max_ply: maxPly,
          title: customTitle.trim() || null,
          save_as_repertoire: saveAsRepertoire,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to fetch external games");
      }
      const data: TreeBuildResponse = await res.json();
      setResult(data);

      if (downloadKind === "games") {
        if (!data.games_pgn) {
          setError("No game PGN was returned for download.");
          return;
        }
        const fname = data.games_filename || data.filename.replace(/\.pgn$/, "-all-games.pgn");
        triggerDownload(fname, data.games_pgn);
        setStatusNote(
          `Downloaded multi-game PGN (${fname}) containing all ${data.games_count} games — ready to upload to Game Analysis.`
        );
      } else if (downloadKind === "tree") {
        if (!data.pgn) {
          setError("Fetched games had no standard-position opening moves to build a tree.");
          return;
        }
        triggerDownload(data.filename, data.pgn);
        setStatusNote(
          `Built combined opening tree (${data.nodes_count} moves from ${data.games_count} games) and downloaded ${data.filename}.`
        );
      } else if (data.repertoire) {
        await onRepertoireImported?.(data.repertoire.repertoire_id);
        setStatusNote(
          `Imported "${data.repertoire.title}" (${data.repertoire.nodes_imported} nodes, ${data.repertoire.cards_created} drill cards from ${data.games_count} games).`
        );
      } else {
        setStatusNote(
          data.nodes_count > 0
            ? `Fetched ${data.games_count} games (${data.nodes_count} unique opening tree moves).`
            : `Fetched ${data.games_count} games across ${reqPlatform === "both" ? "Lichess & Chess.com" : reqPlatform}.`
        );
      }
    } catch (err) {
      setStatusNote(null);
      setError(err instanceof Error ? err.message : "Import error");
    } finally {
      setLoading(false);
    }
  };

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
            <strong style={{ fontSize: "1rem" }}>
              Lichess &amp; Chess.com Tree Builder
            </strong>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
              Download a combined multi-variation PGN tree or import directly into your drill repertoires
            </div>
          </div>
          <span className="badge eco mono" style={{ fontSize: "0.72rem" }}>
            Combined Tree
          </span>
        </div>

        {/* Platform Switcher */}
        <div className="field-label">
          <span>Platform Source</span>
          <div
            className="segmented-control"
            style={{ gridTemplateColumns: "repeat(3, 1fr)" }}
          >
            {(
              [
                { id: "both", label: "Both (Combined)" },
                { id: "lichess", label: "Lichess Only" },
                { id: "chesscom", label: "Chess.com Only" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`segmented-btn ${platform === opt.id ? "active" : ""}`}
                onClick={() => setPlatform(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Usernames */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
            gap: "10px",
          }}
        >
          {(platform === "lichess" || platform === "both") && (
            <label className="field-label">
              <span>Lichess Username</span>
              <input
                type="text"
                className="text-input"
                value={lichessUser}
                disabled={loading}
                onChange={(e) => setLichessUser(e.target.value)}
                placeholder="e.g. DrNykterstein"
              />
            </label>
          )}
          {(platform === "chesscom" || platform === "both") && (
            <label className="field-label">
              <span>Chess.com Username</span>
              <input
                type="text"
                className="text-input"
                value={chesscomUser}
                disabled={loading}
                onChange={(e) => setChesscomUser(e.target.value)}
                placeholder="e.g. Hikaru"
              />
            </label>
          )}
        </div>

        {/* Time Controls: All / Bullet / Blitz / Rapid / Classical */}
        <div className="field-label">
          <span>Time Controls (multi-select)</span>
          <div
            className="segmented-control"
            style={{ gridTemplateColumns: "repeat(auto-fit, minmax(74px, 1fr))" }}
          >
            <button
              type="button"
              className={`segmented-btn ${timeControls.length === 0 ? "active" : ""}`}
              onClick={() => setTimeControls([])}
            >
              All
            </button>
            {TIME_CONTROL_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`segmented-btn ${timeControls.includes(opt.id) ? "active" : ""}`}
                onClick={() => toggleTimeControl(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Filter Side, Games to Fetch, From Date, Tree Depth & Custom Title */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
            gap: "10px",
          }}
        >
          <label className="field-label">
            <span>Filter Games &amp; Repertoire Side</span>
            <select
              className="select-input"
              value={side}
              disabled={loading}
              onChange={(e) => setSide(e.target.value as "white" | "black" | "both")}
            >
              <option value="white">♔ Playing as White</option>
              <option value="black">♚ Playing as Black</option>
              <option value="both">⚔ White + Black</option>
            </select>
          </label>

          <label className="field-label">
            <span>Games to Fetch</span>
            <select
              className="select-input mono"
              value={countOption}
              disabled={loading}
              onChange={(e) => setCountOption(e.target.value as CountOption)}
            >
              <option value="100">100 Games</option>
              <option value="200">200 Games</option>
              <option value="300">300 Games</option>
              <option value="all">All Games</option>
            </select>
          </label>
          <label className="field-label">
            <span>From Date (optional)</span>
            <input
              type="date"
              className="text-input mono"
              value={sinceDate}
              disabled={loading}
              onChange={(e) => setSinceDate(e.target.value)}
            />
          </label>

          <label className="field-label">
            <span>Opening Tree Depth</span>
            <select
              className="select-input"
              value={maxPly}
              disabled={loading}
              onChange={(e) => setMaxPly(Number(e.target.value))}
            >
              <option value={16}>16 plies (8 moves)</option>
              <option value={24}>24 plies (12 moves)</option>
              <option value={30}>30 plies (15 moves)</option>
              <option value={0}>Full Game</option>
            </select>
          </label>

          <label className="field-label">
            <span>Tree / Repertoire Title (optional)</span>
            <input
              type="text"
              className="text-input"
              value={customTitle}
              disabled={loading}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Auto-generated if blank"
            />
          </label>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", paddingTop: "2px" }}>
          <button
            type="button"
            className="btn-primary"
            disabled={loading || side === "both"}
            onClick={() => handleBuild(true, "none")}
            style={{ padding: "9px 15px" }}
            title={
              side === "both"
                ? "Select White or Black to save a drill repertoire"
                : "Merge games into a repertoire and create drill cards"
            }
          >
            {loading ? "Fetching & Merging..." : "Import Combined Tree to Repertoire"}
          </button>

          <button
            type="button"
            className="btn-ghost accent"
            disabled={loading}
            onClick={() => handleBuild(false, "games")}
            style={{ padding: "9px 14px" }}
            title="Download all fetched games in one multi-game .pgn file (for Game Analysis)"
          >
            {loading ? "Fetching..." : "Download All Games (.pgn)"}
          </button>

          <button
            type="button"
            className="btn-ghost"
            disabled={loading || side === "both"}
            onClick={() => handleBuild(false, "tree")}
            style={{ padding: "9px 14px" }}
            title="Download a 1-game merged opening tree with variations"
          >
            {loading ? "Building..." : "Download Opening Tree .pgn"}
          </button>

          <button
            type="button"
            className="btn-ghost"
            disabled={loading}
            onClick={() => handleBuild(false, "none")}
          >
            Preview Games &amp; Tree
          </button>
        </div>

        {error && <div style={{ color: "var(--bad)", fontSize: "0.82rem" }}>{error}</div>}
        {statusNote && (
          <div className="badge due" style={{ width: "fit-content", fontSize: "0.78rem" }}>
            {statusNote}
          </div>
        )}
      </div>

      {result && (
        <div className="surface-card" style={{ display: "grid", gap: "12px" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <div>
              <strong style={{ fontSize: "0.94rem" }}>{result.title}</strong>
              <div className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)", marginTop: "2px" }}>
                {result.games_count} games (Lichess: {result.lichess_count} · Chess.com: {result.chesscom_count})
                {result.nodes_count > 0 ? ` · ${result.nodes_count} unique tree moves` : ""}
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {result.games_pgn && onAnalyzeGame && (
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                  onClick={() => onAnalyzeGame(result.games_pgn!)}
                >
                  Analyze All {result.games_count} Games →
                </button>
              )}
              {result.games_pgn && (
                <button
                  type="button"
                  className="btn-ghost accent"
                  onClick={() =>
                    triggerDownload(
                      result.games_filename || result.filename.replace(/\.pgn$/, "-all-games.pgn"),
                      result.games_pgn!
                    )
                  }
                >
                  Download All {result.games_count} Games (.pgn)
                </button>
              )}
              {result.pgn && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => triggerDownload(result.filename, result.pgn)}
                >
                  Download Tree ({result.filename})
                </button>
              )}
            </div>
          </div>

          <textarea
            rows={5}
            readOnly
            className="textarea-input mono"
            value={result.pgn || result.games_pgn || ""}
            style={{ fontSize: "0.76rem" }}
          />

          {result.games_preview.length > 0 && (
            <div style={{ display: "grid", gap: "6px" }}>
              <div style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--muted)" }}>
                Recent Fetched Games (click Analyze to inspect in Game Analysis)
              </div>
              <div style={{ display: "grid", gap: "5px", maxHeight: "220px", overflowY: "auto" }}>
                {result.games_preview.map((g) => (
                  <div
                    key={`${g.platform}-${g.id}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                      padding: "7px 10px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                      fontSize: "0.78rem",
                    }}
                  >
                    <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      <span className="badge mono" style={{ fontSize: "0.66rem", marginRight: "5px" }}>
                        {g.platform === "lichess" ? "Lichess" : "Chess.com"}
                      </span>
                      <span className="badge mono" style={{ fontSize: "0.66rem", marginRight: "7px", color: "var(--muted)" }}>
                        {g.time_class}
                      </span>
                      <strong>{g.white}</strong> vs <strong>{g.black}</strong>
                      {g.opening ? <span style={{ color: "var(--muted)" }}> · {g.opening}</span> : null}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                        {g.result}
                      </span>
                      {onAnalyzeGame && (
                        <button
                          type="button"
                          className="btn-ghost accent"
                          style={{ padding: "3px 8px", fontSize: "0.72rem" }}
                          onClick={() => onAnalyzeGame(g.pgn)}
                        >
                          Analyze →
                        </button>
                      )}
                    </div>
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
