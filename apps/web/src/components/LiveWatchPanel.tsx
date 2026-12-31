"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import MiniBoard from "@/components/MiniBoard";
import {
  formatStockfishScore,
  normalizeScoreForWhite,
  type StockfishEval,
} from "@/lib/engines";
import { evalToWhiteWinPercent, uciPvToSanSteps } from "@/lib/gameAnalysis";

interface LichessPlayerInfo {
  user?: { name?: string; id?: string; title?: string };
  rating?: number;
  aiLevel?: number;
}

interface LichessGameJson {
  id: string;
  rated?: boolean;
  variant?: string;
  speed?: string;
  perf?: string;
  status?: string;
  winner?: "white" | "black";
  players?: {
    white?: LichessPlayerInfo;
    black?: LichessPlayerInfo;
  };
  opening?: { eco?: string; name?: string };
  moves?: string;
  pgn?: string;
  clocks?: number[];
  clock?: { initial?: number; increment?: number };
}

interface ParsedMoveEntry {
  ply: number;
  moveNumber: number;
  color: "w" | "b";
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  clockCs?: number;
}

interface LiveWatchPanelProps {
  isActiveTab: boolean;
  onAnalyzePgn?: (pgn: string) => void;
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function extractGameId(raw: string): string | null {
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/lichess\.org\/(?:game\/export\/)?([a-zA-Z0-9]{8})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9]{8}$/.test(trimmed)) return trimmed;
  return null;
}

function formatClock(centiseconds: number | undefined): string {
  if (centiseconds == null || !Number.isFinite(centiseconds)) return "—";
  const totalSec = Math.max(0, Math.floor(centiseconds / 100));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatPlayerLabel(info?: LichessPlayerInfo): string {
  if (!info) return "Anonymous";
  if (info.aiLevel) return `Stockfish Lv ${info.aiLevel}`;
  const title = info.user?.title ? `${info.user.title} ` : "";
  return `${title}${info.user?.name ?? info.user?.id ?? "Anonymous"}`;
}

function formatTimeControl(game: LichessGameJson): string {
  if (!game.clock?.initial && game.clock?.initial !== 0) {
    return game.speed ? game.speed.charAt(0).toUpperCase() + game.speed.slice(1) : "—";
  }
  const mins = Math.round((game.clock.initial ?? 0) / 60);
  const inc = game.clock.increment ?? 0;
  return `${mins}+${inc}`;
}

function formatGameStatus(game: LichessGameJson): { label: string; isLive: boolean } {
  const st = game.status ?? "started";
  if (st === "created" || st === "started") {
    return { label: "Live", isLive: true };
  }
  if (st === "draw" || st === "stalemate") {
    return { label: "Draw", isLive: false };
  }
  if (game.winner === "white") return { label: `White won (${st})`, isLive: false };
  if (game.winner === "black") return { label: `Black won (${st})`, isLive: false };
  return { label: st, isLive: false };
}

function buildMoveEntries(game: LichessGameJson): ParsedMoveEntry[] {
  const movesStr = (game.moves ?? "").trim();
  if (!movesStr) return [];
  const tokens = movesStr.split(/\s+/).filter(Boolean);
  const chess = new Chess();
  const entries: ParsedMoveEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const fenBefore = chess.fen();
    let moved;
    try {
      moved = chess.move(tokens[i]);
    } catch {
      break;
    }
    if (!moved) break;
    entries.push({
      ply: i + 1,
      moveNumber: Math.floor(i / 2) + 1,
      color: moved.color,
      san: moved.san,
      uci: `${moved.from}${moved.to}${moved.promotion ?? ""}`,
      fenBefore,
      fenAfter: chess.fen(),
      clockCs: game.clocks?.[i],
    });
  }
  return entries;
}

export default function LiveWatchPanel({ isActiveTab, onAnalyzePgn }: LiveWatchPanelProps) {
  const [queryInput, setQueryInput] = useState("");
  const [watching, setWatching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [game, setGame] = useState<LichessGameJson | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [selectedPly, setSelectedPly] = useState<number | null>(null); // null = follow live
  const [orientation, setOrientation] = useState<"white" | "black">("white");
  const [engineEnabled, setEngineEnabled] = useState(true);
  const [showArrow, setShowArrow] = useState(true);
  const [copiedNote, setCopiedNote] = useState<string | null>(null);

  const [sfStatus, setSfStatus] = useState<"idle" | "loading" | "ready" | "missing" | "error">("idle");
  const [rawSfEval, setRawSfEval] = useState<StockfishEval | null>(null);
  const sfWorkerRef = useRef<Worker | null>(null);
  const activeFenRef = useRef<string>(START_FEN);
  const activeTargetRef = useRef<{ kind: "game" | "user"; value: string } | null>(null);
  const fetchSeqRef = useRef(0);

  const moveEntries = useMemo(() => (game ? buildMoveEntries(game) : []), [game]);
  const statusInfo = useMemo(() => (game ? formatGameStatus(game) : null), [game]);

  const effectivePly = selectedPly === null ? moveEntries.length : Math.min(selectedPly, moveEntries.length);
  const currentFen = effectivePly === 0 ? START_FEN : moveEntries[effectivePly - 1]?.fenAfter ?? START_FEN;
  const lastMoveUci = effectivePly > 0 ? moveEntries[effectivePly - 1]?.uci ?? null : null;
  const sideToMove: "w" | "b" = currentFen.split(/\s+/)[1] === "b" ? "b" : "w";

  const whiteEval = useMemo(
    () => normalizeScoreForWhite(rawSfEval, sideToMove),
    [rawSfEval, sideToMove]
  );

  const whiteWinPct = useMemo(() => {
    if (!whiteEval) return 50;
    return Math.max(4, Math.min(96, evalToWhiteWinPercent(whiteEval)));
  }, [whiteEval]);

  const pvLine = useMemo(() => {
    if (!rawSfEval?.pv?.length) return "";
    const steps = uciPvToSanSteps(currentFen, rawSfEval.pv.slice(0, 6));
    return steps.map((s) => s.san).join(" ");
  }, [currentFen, rawSfEval]);

  // Latest White/Black clocks from move history
  const clocks = useMemo(() => {
    let whiteCs: number | undefined;
    let blackCs: number | undefined;
    for (let i = 0; i < effectivePly; i += 1) {
      const m = moveEntries[i];
      if (m.clockCs == null) continue;
      if (m.color === "w") whiteCs = m.clockCs;
      else blackCs = m.clockCs;
    }
    if (whiteCs == null && game?.clock?.initial != null) whiteCs = game.clock.initial * 100;
    if (blackCs == null && game?.clock?.initial != null) blackCs = game.clock.initial * 100;
    return { whiteCs, blackCs };
  }, [moveEntries, effectivePly, game]);

  const fetchTarget = useCallback(async (target: { kind: "game" | "user"; value: string }, silent = false) => {
    const seq = ++fetchSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const url =
        target.kind === "game"
          ? `https://lichess.org/game/export/${encodeURIComponent(target.value)}?moves=true&pgnInJson=true&opening=true&clocks=true`
          : `https://lichess.org/api/user/${encodeURIComponent(target.value)}/current-game?moves=true&pgnInJson=true&opening=true&clocks=true`;

      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (seq !== fetchSeqRef.current) return;

      if (res.status === 404) {
        throw new Error(
          target.kind === "user"
            ? `"${target.value}" is not currently playing a public game on Lichess.`
            : `Game "${target.value}" not found on Lichess.`
        );
      }
      if (!res.ok) {
        throw new Error(`Lichess returned HTTP ${res.status}.`);
      }

      const data = (await res.json()) as LichessGameJson;
      if (seq !== fetchSeqRef.current) return;
      setGame(data);
      setLastUpdated(new Date().toLocaleTimeString());
      setError(null);
      const st = formatGameStatus(data);
      if (!st.isLive) {
        setWatching(false);
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      if (!silent) {
        setError(err instanceof Error ? err.message : "Could not load Lichess game.");
        setWatching(false);
      }
    } finally {
      if (!silent && seq === fetchSeqRef.current) setLoading(false);
    }
  }, []);

  const handleStartWatch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const raw = queryInput.trim();
    if (!raw) return;
    const gameId = extractGameId(raw);
    const target: { kind: "game" | "user"; value: string } = gameId
      ? { kind: "game", value: gameId }
      : { kind: "user", value: raw.replace(/^@/, "") };
    activeTargetRef.current = target;
    setSelectedPly(null);
    setWatching(true);
    await fetchTarget(target, false);
  };

  const handleLoadTv = async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("https://lichess.org/api/tv/channels", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (seq !== fetchSeqRef.current) return;
      if (!res.ok) throw new Error(`Lichess TV returned HTTP ${res.status}.`);
      const channels = (await res.json()) as Record<string, { gameId?: string }>;
      if (seq !== fetchSeqRef.current) return;
      const topGameId =
        channels["Top Rated"]?.gameId ??
        channels.blitz?.gameId ??
        channels.rapid?.gameId ??
        Object.values(channels).find((c) => c?.gameId)?.gameId;
      if (!topGameId) throw new Error("No live Lichess TV game available right now.");
      setQueryInput(topGameId);
      const target = { kind: "game" as const, value: topGameId };
      activeTargetRef.current = target;
      setSelectedPly(null);
      setWatching(true);
      await fetchTarget(target, false);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load Lichess TV.");
      setLoading(false);
    }
  };

  // Poll every 3s while actively watching this tab
  useEffect(() => {
    if (!watching || !isActiveTab || !activeTargetRef.current) return;
    const id = window.setInterval(() => {
      if (activeTargetRef.current) {
        void fetchTarget(activeTargetRef.current, true);
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [watching, isActiveTab, fetchTarget]);

  // Lazy Stockfish 19 worker lifecycle
  useEffect(() => {
    if (!isActiveTab || !engineEnabled || !game) {
      if (sfWorkerRef.current) {
        sfWorkerRef.current.postMessage({ type: "stop" });
      }
      return;
    }

    if (!sfWorkerRef.current) {
      const worker = new Worker(new URL("../workers/stockfish.worker.ts", import.meta.url));
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (msg.type === "status") {
          setSfStatus(msg.status);
        } else if (msg.type === "eval" || msg.type === "bestmove") {
          if (msg.fen && msg.fen !== activeFenRef.current) return;
          setRawSfEval({
            depth: msg.depth,
            scoreType: msg.scoreType,
            scoreValue: msg.scoreValue,
            bestMoveUci: msg.bestMoveUci,
            pv: msg.pv ?? [],
          });
        }
      };
      sfWorkerRef.current = worker;
      worker.postMessage({ type: "init" });
    }
  }, [isActiveTab, engineEnabled, game]);

  useEffect(() => {
    return () => {
      sfWorkerRef.current?.terminate();
      sfWorkerRef.current = null;
    };
  }, []);

  // Trigger Stockfish analysis whenever position changes
  useEffect(() => {
    activeFenRef.current = currentFen;
    if (!isActiveTab || !engineEnabled || !game || sfStatus !== "ready" || !sfWorkerRef.current) return;
    setRawSfEval(null);
    sfWorkerRef.current.postMessage({
      type: "analyze",
      fen: currentFen,
      depth: 16,
    });
  }, [currentFen, isActiveTab, engineEnabled, game, sfStatus]);

  const movePairs = useMemo(() => {
    const pairs: Array<{ moveNumber: number; white?: ParsedMoveEntry; black?: ParsedMoveEntry }> = [];
    for (const m of moveEntries) {
      if (m.color === "w") {
        pairs.push({ moveNumber: m.moveNumber, white: m });
      } else {
        const last = pairs[pairs.length - 1];
        if (last && last.moveNumber === m.moveNumber) {
          last.black = m;
        } else {
          pairs.push({ moveNumber: m.moveNumber, black: m });
        }
      }
    }
    return pairs;
  }, [moveEntries]);

  const handleCopyPgn = async () => {
    if (!game?.pgn) return;
    try {
      await navigator.clipboard.writeText(game.pgn);
      setCopiedNote("PGN copied");
      window.setTimeout(() => setCopiedNote(null), 1800);
    } catch {
      setCopiedNote("Copy failed");
      window.setTimeout(() => setCopiedNote(null), 1800);
    }
  };

  const topPlayer = orientation === "white" ? game?.players?.black : game?.players?.white;
  const bottomPlayer = orientation === "white" ? game?.players?.white : game?.players?.black;
  const topClockCs = orientation === "white" ? clocks.blackCs : clocks.whiteCs;
  const bottomClockCs = orientation === "white" ? clocks.whiteCs : clocks.blackCs;

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      {/* Header & Controls */}
      <section className="surface-card" style={{ display: "grid", gap: "12px" }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div style={{ display: "grid", gap: "2px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <h2 className="section-heading" style={{ fontSize: "1.05rem" }}>
                Live Lichess Watcher
              </h2>
              {statusInfo && (
                <span
                  className={`badge mono ${statusInfo.isLive ? "eco" : ""}`}
                  style={{ fontSize: "0.72rem" }}
                >
                  {statusInfo.isLive ? (watching ? "● Live (3s)" : "● Paused") : statusInfo.label}
                </span>
              )}
              {lastUpdated && (
                <span className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                  Updated {lastUpdated}
                </span>
              )}
            </div>
            <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--muted)" }}>
              Stream any live Lichess game by username, URL, or game ID with local Stockfish 19 evaluation.
            </p>
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-ghost accent"
              onClick={() => void handleLoadTv()}
              disabled={loading}
            >
              📺 Lichess TV
            </button>
            {game && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setWatching((w) => !w)}
                disabled={!statusInfo?.isLive}
              >
                {watching ? "Pause Polling" : "Resume Polling"}
              </button>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleStartWatch(e)}
          style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}
        >
          <input
            type="text"
            className="text-input"
            style={{ flex: "1 1 260px" }}
            placeholder="Lichess username (e.g. DrNykterstein) or game URL / ID"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
          />
          <button type="submit" className="btn-primary" disabled={loading || !queryInput.trim()}>
            {loading ? "Loading…" : "Watch Live"}
          </button>
        </form>

        {error && (
          <div style={{ fontSize: "0.82rem", color: "var(--bad)" }}>
            {error}
          </div>
        )}
      </section>

      {/* Main Viewer */}
      {!game ? (
        <section className="surface-card" style={{ padding: "28px", textAlign: "center", display: "grid", gap: "8px" }}>
          <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.9rem" }}>
            Enter a Lichess username or game link above, or click <strong>Lichess TV</strong> to watch the top featured live game.
          </p>
        </section>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: "14px",
            alignItems: "start",
          }}
        >
          {/* Left: Eval bar + Board + Player bars */}
          <section className="surface-card" style={{ display: "grid", gap: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.84rem" }}>
              <span style={{ fontWeight: 600 }}>
                {formatPlayerLabel(topPlayer)}{" "}
                <span className="mono" style={{ color: "var(--muted)", fontWeight: 400 }}>
                  {topPlayer?.rating ? `(${topPlayer.rating})` : ""}
                </span>
              </span>
              <span className="badge mono">{formatClock(topClockCs)}</span>
            </div>

            <div style={{ display: "flex", gap: "8px", alignItems: "stretch" }}>
              {/* Vertical Eval Bar */}
              <div
                title={whiteEval ? `SF19: ${formatStockfishScore(whiteEval)}` : "Waiting for engine"}
                style={{
                  width: "16px",
                  minHeight: "340px",
                  borderRadius: "6px",
                  overflow: "hidden",
                  border: "1px solid var(--border)",
                  background: "#1e293b",
                  display: "flex",
                  flexDirection: orientation === "white" ? "column" : "column-reverse",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    flex: `${100 - whiteWinPct} 0 0`,
                    background: "#1e293b",
                    transition: "flex 220ms ease",
                  }}
                />
                <div
                  style={{
                    flex: `${whiteWinPct} 0 0`,
                    background: "#f8fafc",
                    transition: "flex 220ms ease",
                  }}
                />
              </div>

              <MiniBoard
                fen={currentFen}
                orientation={orientation}
                playedMoveUci={lastMoveUci}
                bestMoveUci={engineEnabled ? rawSfEval?.bestMoveUci ?? null : null}
                showSolutionArrows={showArrow}
                size={340}
              />
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.84rem" }}>
              <span style={{ fontWeight: 600 }}>
                {formatPlayerLabel(bottomPlayer)}{" "}
                <span className="mono" style={{ color: "var(--muted)", fontWeight: 400 }}>
                  {bottomPlayer?.rating ? `(${bottomPlayer.rating})` : ""}
                </span>
              </span>
              <span className="badge mono">{formatClock(bottomClockCs)}</span>
            </div>

            {/* Playback Controls */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: "4px" }}>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "4px 8px" }}
                  onClick={() => setSelectedPly(0)}
                  title="Start"
                >
                  |&lt;
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "4px 8px" }}
                  onClick={() => setSelectedPly(Math.max(0, effectivePly - 1))}
                  title="Previous move"
                >
                  &lt;
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "4px 8px" }}
                  onClick={() =>
                    setSelectedPly((prev) =>
                      prev === null ? null : Math.min(moveEntries.length, prev + 1)
                    )
                  }
                  title="Next move"
                >
                  &gt;
                </button>
                <button
                  type="button"
                  className={`btn-ghost ${selectedPly === null ? "accent" : ""}`}
                  style={{ padding: "4px 8px", fontSize: "0.76rem" }}
                  onClick={() => setSelectedPly(null)}
                  title="Follow live move"
                >
                  Live
                </button>
              </div>

              <div style={{ display: "flex", gap: "4px" }}>
                <button
                  type="button"
                  className={`btn-ghost ${showArrow ? "accent" : ""}`}
                  style={{ padding: "4px 8px", fontSize: "0.76rem" }}
                  onClick={() => setShowArrow((v) => !v)}
                >
                  Arrow
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "4px 8px", fontSize: "0.76rem" }}
                  onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
                >
                  ⇄ Flip
                </button>
              </div>
            </div>
          </section>

          {/* Right: Game info + Stockfish 19 + Moves */}
          <section style={{ display: "grid", gap: "14px" }}>
            {/* Game Meta & Actions */}
            <div className="surface-card" style={{ display: "grid", gap: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  <span className="badge mono">{formatTimeControl(game)}</span>
                  {game.opening?.eco && <span className="badge eco mono">{game.opening.eco}</span>}
                  {game.opening?.name && (
                    <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>{game.opening.name}</span>
                  )}
                </div>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  {copiedNote && <span className="badge due mono">{copiedNote}</span>}
                  {game.pgn && (
                    <button type="button" className="btn-ghost" style={{ fontSize: "0.76rem", padding: "4px 9px" }} onClick={() => void handleCopyPgn()}>
                      Copy PGN
                    </button>
                  )}
                  {game.pgn && onAnalyzePgn && (
                    <button
                      type="button"
                      className="btn-ghost accent"
                      style={{ fontSize: "0.76rem", padding: "4px 9px" }}
                      onClick={() => onAnalyzePgn(game.pgn!)}
                    >
                      Analyze →
                    </button>
                  )}
                  <a
                    href={`https://lichess.org/${game.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-ghost"
                    style={{ fontSize: "0.76rem", padding: "4px 9px", textDecoration: "none" }}
                  >
                    Lichess ↗
                  </a>
                </div>
              </div>
            </div>

            {/* Live Stockfish 19 Card */}
            <div className="surface-card" style={{ display: "grid", gap: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="section-heading">Stockfish 19</span>
                  <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                    {!engineEnabled
                      ? "Off"
                      : sfStatus === "ready"
                        ? whiteEval
                          ? `${formatStockfishScore(whiteEval)} · d${whiteEval.depth}`
                          : "Analyzing…"
                        : sfStatus === "loading"
                          ? "Loading…"
                          : sfStatus === "missing"
                            ? "WASM missing"
                            : sfStatus === "error"
                              ? "Error"
                              : "Idle"}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn-ghost ${engineEnabled ? "accent" : ""}`}
                  style={{ fontSize: "0.74rem", padding: "3px 9px" }}
                  onClick={() => setEngineEnabled((v) => !v)}
                >
                  {engineEnabled ? "ON" : "OFF"}
                </button>
              </div>
              {engineEnabled && pvLine && (
                <div
                  className="mono"
                  style={{
                    fontSize: "0.78rem",
                    padding: "7px 10px",
                    borderRadius: "8px",
                    background: "var(--bg-inset)",
                    border: "1px solid var(--border)",
                  }}
                >
                  PV: {pvLine}
                </div>
              )}
            </div>

            {/* Moves List */}
            <div className="surface-card" style={{ display: "grid", gap: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="section-heading">Moves</span>
                <span className="badge mono">{moveEntries.length} plies</span>
              </div>
              {movePairs.length === 0 ? (
                <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>
                  Waiting for first move…
                </div>
              ) : (
                <div style={{ maxHeight: "260px", overflowY: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
                    <tbody>
                      {movePairs.map((pair) => (
                        <tr key={pair.moveNumber} style={{ borderBottom: "1px solid var(--border)" }}>
                          <td className="mono" style={{ width: "36px", padding: "4px 6px", color: "var(--muted)" }}>
                            {pair.moveNumber}.
                          </td>
                          <td style={{ padding: "2px 4px" }}>
                            {pair.white && (
                              <button
                                type="button"
                                className="btn-ghost mono"
                                style={{
                                  padding: "2px 8px",
                                  fontSize: "0.8rem",
                                  borderColor: effectivePly === pair.white.ply ? "var(--accent)" : "transparent",
                                  background: effectivePly === pair.white.ply ? "var(--accent-soft)" : "transparent",
                                }}
                                onClick={() => setSelectedPly(pair.white!.ply)}
                              >
                                {pair.white.san}
                              </button>
                            )}
                          </td>
                          <td style={{ padding: "2px 4px" }}>
                            {pair.black && (
                              <button
                                type="button"
                                className="btn-ghost mono"
                                style={{
                                  padding: "2px 8px",
                                  fontSize: "0.8rem",
                                  borderColor: effectivePly === pair.black.ply ? "var(--accent)" : "transparent",
                                  background: effectivePly === pair.black.ply ? "var(--accent-soft)" : "transparent",
                                }}
                                onClick={() => setSelectedPly(pair.black!.ply)}
                              >
                                {pair.black.san}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
