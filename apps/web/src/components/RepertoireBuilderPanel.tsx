"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { apiFetch } from "@/lib/api";
import {
  formatStockfishScore,
  normalizeScoreForWhite,
  type StockfishEval,
} from "@/lib/engines";
import {
  buildInteractiveTreeFromPgn,
  serializeTreeFile,
  type InteractiveRepertoireTree,
  type TreeGameRef,
  type TreeMoveStat,
  type TreeSideFilter,
} from "@/lib/repertoireTree";

interface TreeApiResponse {
  title: string;
  filename: string;
  games_count: number;
  lichess_count: number;
  chesscom_count: number;
  nodes_count: number;
  pgn: string;
  games_pgn?: string;
}

interface PathStep {
  uci: string;
  san: string;
  fen: string;
  normFen: string;
}

interface RepertoireBuilderPanelProps {
  onRepertoireImported?: (repertoireId: string) => Promise<void> | void;
  onAnalyzeGames?: (pgn: string) => void;
}

type TimeControl = "bullet" | "blitz" | "rapid" | "classical";
const TIME_CONTROL_OPTIONS: { id: TimeControl; label: string }[] = [
  { id: "bullet", label: "Bullet" },
  { id: "blitz", label: "Blitz" },
  { id: "rapid", label: "Rapid" },
  { id: "classical", label: "Classical" },
];

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const START_NORM_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";

function toNormFen4(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

function uciToKeys(uci: string): [Key, Key] {
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

function computeDests(chess: Chess): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  for (const m of chess.moves({ verbose: true })) {
    const from = m.from as Key;
    const to = m.to as Key;
    const list = dests.get(from) ?? [];
    list.push(to);
    dests.set(from, list);
  }
  return dests;
}

function evalToWhitePercent(ev: StockfishEval | null): number {
  if (!ev) return 50;
  if (ev.scoreType === "mate") {
    return ev.scoreValue > 0 ? 100 : 0;
  }
  const winChance = 2 / (1 + Math.exp(-0.00368208 * ev.scoreValue)) - 1;
  return Math.max(4, Math.min(96, 50 + 50 * winChance));
}

function formatShortEval(ev: StockfishEval | null): string {
  if (!ev) return "0.0";
  if (ev.scoreType === "mate") {
    return ev.scoreValue > 0 ? `+M${ev.scoreValue}` : `-M${Math.abs(ev.scoreValue)}`;
  }
  const p = ev.scoreValue / 100;
  return `${p > 0 ? "+" : ""}${p.toFixed(1)}`;
}

export default function RepertoireBuilderPanel({
  onRepertoireImported,
  onAnalyzeGames,
}: RepertoireBuilderPanelProps) {
  const [platform, setPlatform] = useState<"lichess" | "chesscom" | "both">("both");
  const [lichessUser, setLichessUser] = useState("");
  const [chesscomUser, setChesscomUser] = useState("");
  const [side, setSide] = useState<TreeSideFilter>("both");
  const [countOption, setCountOption] = useState<"100" | "200" | "all">("100");
  const [sinceDate, setSinceDate] = useState("");
  const [timeControls, setTimeControls] = useState<TimeControl[]>(["bullet", "blitz", "rapid", "classical"]);

  const toggleTimeControl = (tc: TimeControl) => {
    setTimeControls((prev) =>
      prev.includes(tc) ? prev.filter((x) => x !== tc) : [...prev, tc]
    );
  };

  const [showForm, setShowForm] = useState(true);
  const [loading, setLoading] = useState(false);
  const [savingRep, setSavingRep] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [tree, setTree] = useState<InteractiveRepertoireTree | null>(null);
  const [rawGamesPgn, setRawGamesPgn] = useState<string | null>(null);
  const [sourceCounts, setSourceCounts] = useState<{ lichess: number; chesscom: number } | null>(null);

  const [orientation, setOrientation] = useState<"white" | "black">("white");
  const [path, setPath] = useState<PathStep[]>([]);
  const [cursor, setCursor] = useState<number>(-1);
  const [copiedFen, setCopiedFen] = useState(false);

  // Built-in Stockfish 19 Full engine
  const sfWorkerRef = useRef<Worker | null>(null);
  const [engineOn, setEngineOn] = useState(true);
  const [sfStatus, setSfStatus] = useState<"idle" | "loading" | "ready" | "missing" | "error">("idle");
  const [rawSfEval, setRawSfEval] = useState<StockfishEval | null>(null);
  const [showEngineArrow, setShowEngineArrow] = useState(true);

  const boardRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const currentFen = cursor >= 0 && path[cursor] ? path[cursor].fen : START_FEN;
  const currentNormFen = cursor >= 0 && path[cursor] ? path[cursor].normFen : START_NORM_FEN;
  const lastMoveUci = cursor >= 0 && path[cursor] ? path[cursor].uci : undefined;
  const sideToMove: "w" | "b" = currentFen.split(/\s+/)[1] === "b" ? "b" : "w";
  const whiteEval = useMemo(
    () => (engineOn ? normalizeScoreForWhite(rawSfEval, sideToMove) : null),
    [engineOn, rawSfEval, sideToMove]
  );

  const activeFenRef = useRef(currentFen);
  activeFenRef.current = currentFen;

  useEffect(() => {
    if (!loading) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [loading]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const sfWorker = new Worker(new URL("../workers/stockfish.worker.ts", import.meta.url));
    sfWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setSfStatus(msg.status);
      } else if (msg.type === "eval" || msg.type === "bestmove") {
        if (msg.fen && msg.fen !== activeFenRef.current) return;
        setRawSfEval({
          depth: msg.depth ?? 0,
          scoreType: msg.scoreType ?? "cp",
          scoreValue: msg.scoreValue ?? 0,
          bestMoveUci: msg.bestMoveUci ?? null,
          pv: msg.pv ?? [],
        });
      }
    };
    sfWorkerRef.current = sfWorker;
    sfWorker.postMessage({ type: "init" });
    return () => {
      sfWorker.terminate();
      sfWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    setRawSfEval(null);
    if (!engineOn) {
      sfWorkerRef.current?.postMessage({ type: "stop" });
      return;
    }
    if (sfStatus === "ready" && sfWorkerRef.current) {
      sfWorkerRef.current.postMessage({ type: "analyze", fen: currentFen, depth: 14 });
    }
  }, [currentFen, sfStatus, engineOn]);

  const currentNode = useMemo(() => {
    if (!tree) return null;
    return tree.positions[currentNormFen] ?? null;
  }, [tree, currentNormFen]);

  const activeOpening = useMemo(() => {
    if (cursor < 1 || !currentNode || currentNode.moves.length === 0) return null;
    const counts = new Map<string, number>();
    for (const mv of currentNode.moves) {
      if (!mv.opening) continue;
      counts.set(mv.opening, (counts.get(mv.opening) ?? 0) + mv.games);
    }
    let best: string | null = null;
    let bestCount = 0;
    for (const [name, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        best = name;
        bestCount = cnt;
      }
    }
    return best;
  }, [cursor, currentNode]);

  const gamesInCurrentLine = useMemo(() => {
    if (!tree || !currentNode || !currentNode.gameIds?.length) return [];
    return currentNode.gameIds
      .slice(0, 50)
      .map((id) => tree.games[id])
      .filter((g): g is TreeGameRef => Boolean(g));
  }, [tree, currentNode]);

  // Lookup single game for 1-game move rows (inline display like Chesscope)
  const singleGameByMoveUci = useMemo(() => {
    const map = new Map<string, TreeGameRef>();
    if (!tree || !currentNode) return map;
    for (const mv of currentNode.moves) {
      if (mv.games !== 1) continue;
      const nextNode = tree.positions[mv.nextNormFen];
      const gid = nextNode?.gameIds?.[0];
      if (gid !== undefined && tree.games[gid]) {
        map.set(mv.uci, tree.games[gid]);
      }
    }
    return map;
  }, [tree, currentNode]);

  const prevSideRef = useRef<TreeSideFilter>(side);
  useEffect(() => {
    if (!rawGamesPgn) return;
    const sideChanged = prevSideRef.current !== side;
    prevSideRef.current = side;
    try {
      const names = [lichessUser, chesscomUser].filter(Boolean);
      const rebuilt = buildInteractiveTreeFromPgn(rawGamesPgn, names, side, 20);
      setTree(rebuilt);
      if (sideChanged) {
        setPath([]);
        setCursor(0);
      }
    } catch {
      // Keep current tree on parse issue
    }
    if (side === "black") setOrientation("black");
    else if (side === "white") setOrientation("white");
  }, [rawGamesPgn, side, lichessUser, chesscomUser]);

  const playUciMove = useCallback(
    (uci: string) => {
      let chess: Chess;
      try {
        chess = new Chess(currentFen);
      } catch {
        return;
      }
      let mv;
      try {
        mv = chess.move({
          from: uci.slice(0, 2) as Square,
          to: uci.slice(2, 4) as Square,
          promotion: uci.length > 4 ? uci[4] : "q",
        });
      } catch {
        return;
      }
      if (!mv) return;
      const nextFen = chess.fen();
      const step: PathStep = {
        uci: `${mv.from}${mv.to}${mv.promotion ?? ""}`,
        san: mv.san,
        fen: nextFen,
        normFen: toNormFen4(nextFen),
      };
      setPath((prev) => [...prev.slice(0, cursor + 1), step]);
      setCursor((c) => c + 1);
    },
    [currentFen, cursor]
  );

  const playUciRef = useRef(playUciMove);
  playUciRef.current = playUciMove;

  useEffect(() => {
    if (!boardRef.current) return;
    const chess = new Chess(currentFen);
    const turnColor = chess.turn() === "w" ? "white" : "black";
    const shapes: DrawShape[] = [];
    if (showEngineArrow && engineOn && whiteEval?.bestMoveUci && whiteEval.bestMoveUci.length >= 4) {
      const [orig, dest] = uciToKeys(whiteEval.bestMoveUci);
      shapes.push({ orig, dest, brush: "green" });
    }

    if (!cgRef.current) {
      cgRef.current = Chessground(boardRef.current, {
        fen: currentFen,
        orientation,
        turnColor,
        lastMove: lastMoveUci ? uciToKeys(lastMoveUci) : undefined,
        movable: {
          free: false,
          color: turnColor,
          dests: computeDests(chess),
          showDests: true,
        },
        drawable: {
          enabled: true,
          visible: true,
          autoShapes: shapes,
        },
        events: {
          move: (orig: Key, dest: Key) => playUciRef.current(`${orig}${dest}`),
        },
      });
    } else {
      cgRef.current.set({
        fen: currentFen,
        orientation,
        turnColor,
        lastMove: lastMoveUci ? uciToKeys(lastMoveUci) : undefined,
        movable: {
          free: false,
          color: turnColor,
          dests: computeDests(chess),
          showDests: true,
        },
      });
      cgRef.current.setAutoShapes(shapes);
    }
  }, [currentFen, orientation, lastMoveUci, showEngineArrow, engineOn, whiteEval?.bestMoveUci]);

  useEffect(() => {
    return () => {
      cgRef.current?.destroy();
      cgRef.current = null;
    };
  }, []);

  const handleBuildTree = async () => {
    setError(null);
    setStatusNote(null);

    if ((platform === "lichess" || platform === "both") && !lichessUser.trim()) {
      setError("Enter a Lichess username.");
      return;
    }
    if ((platform === "chesscom" || platform === "both") && !chesscomUser.trim()) {
      setError("Enter a Chess.com username.");
      return;
    }

    const reqPlatform = platform;
    const reqSide = side;
    const limit = countOption === "all" ? null : Number(countOption);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 90000);

    setLoading(true);
    try {
      const res = await apiFetch("/api/external-games/tree", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          platform: reqPlatform,
          lichess_username: lichessUser.trim() || null,
          chesscom_username: chesscomUser.trim() || null,
          side: reqSide,
          limit,
          since_date: sinceDate.trim() || null,
          time_controls: timeControls.length > 0 ? timeControls : null,
          max_ply: 20,
          save_as_repertoire: false,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to fetch player games.");
      }
      const data: TreeApiResponse = await res.json();
      if (!data.games_pgn || data.games_count === 0) {
        throw new Error("No matching games found for that player and date filter.");
      }

      const names = [lichessUser, chesscomUser].filter(Boolean);
      const built = buildInteractiveTreeFromPgn(data.games_pgn, names, reqSide, 20);
      setRawGamesPgn(data.games_pgn);
      setTree(built);
      setSourceCounts({
        lichess: data.lichess_count ?? 0,
        chesscom: data.chesscom_count ?? 0,
      });
      setPath([]);
      setCursor(-1);
      setShowForm(false);
      if (reqSide === "black") setOrientation("black");
      else if (reqSide === "white") setOrientation("white");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Stopped or timed out after 90s. Try Last 100/200 Games or set a From Date.");
      } else {
        setError(err instanceof Error ? err.message : "Could not build repertoire tree.");
      }
    } finally {
      clearTimeout(timeoutId);
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  };

  const handleDownloadTreeFile = () => {
    if (!tree) return;
    const content = serializeTreeFile(tree, {
      platform,
      lichessUsername: lichessUser.trim() || null,
      chesscomUsername: chesscomUser.trim() || null,
      side,
      sinceDate: sinceDate.trim() || null,
      limit: countOption === "all" ? "all" : Number(countOption),
    });
    const baseName =
      [lichessUser.trim(), chesscomUser.trim()].filter(Boolean).join("-") || "player";
    const datePart = sinceDate.trim() ? `-since-${sinceDate.trim()}` : "";
    const filename = `${baseName.toLowerCase().replace(/[^a-z0-9-_]+/g, "-")}-${side}${datePart}.tree`;

    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote(`Saved ${filename}`);
  };

  const handleImportTreeFile = async (file: File) => {
    setError(null);
    setStatusNote(null);
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      if (!parsed?.tree?.positions) {
        throw new Error("Invalid .tree file format.");
      }
      const loadedTree: InteractiveRepertoireTree = {
        ...parsed.tree,
        games: Array.isArray(parsed.tree.games) ? parsed.tree.games : [],
      };
      setRawGamesPgn(null);
      setTree(loadedTree);
      setSourceCounts(null);
      if (parsed.meta?.lichessUsername) setLichessUser(parsed.meta.lichessUsername);
      if (parsed.meta?.chesscomUsername) setChesscomUser(parsed.meta.chesscomUsername);
      if (parsed.meta?.platform) setPlatform(parsed.meta.platform);
      if (parsed.meta?.side) setSide(parsed.meta.side);
      setPath([]);
      setCursor(-1);
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read .tree file.");
    }
  };

  const handleSaveToDrillStudio = async () => {
    if (side === "both") {
      setError("Select White or Black in Color to save a drill repertoire.");
      return;
    }
    setError(null);
    setSavingRep(true);
    try {
      const limit = countOption === "all" ? null : Number(countOption);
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
          max_ply: 20,
          save_as_repertoire: true,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to save repertoire.");
      }
      const data = await res.json();
      if (data.repertoire?.repertoire_id) {
        setStatusNote(`Saved "${data.repertoire.title}" to Drill Studio.`);
        await onRepertoireImported?.(data.repertoire.repertoire_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save repertoire.");
    } finally {
      setSavingRep(false);
    }
  };

  const pvStepsSan = useMemo(() => {
    if (!whiteEval?.pv?.length) return [];
    const sim = new Chess(currentFen);
    const out: { uci: string; san: string }[] = [];
    for (const uci of whiteEval.pv.slice(0, 7)) {
      try {
        const mv = sim.move({
          from: uci.slice(0, 2) as Square,
          to: uci.slice(2, 4) as Square,
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (!mv) break;
        out.push({ uci, san: mv.san });
      } catch {
        break;
      }
    }
    return out;
  }, [currentFen, whiteEval?.pv]);

  const movePairs = useMemo(() => {
    const pairs: Array<{ moveNum: number; white?: { step: PathStep; idx: number }; black?: { step: PathStep; idx: number } }> = [];
    for (let i = 0; i < path.length; i += 2) {
      pairs.push({
        moveNum: Math.floor(i / 2) + 1,
        white: { step: path[i], idx: i },
        black: path[i + 1] ? { step: path[i + 1], idx: i + 1 } : undefined,
      });
    }
    return pairs;
  }, [path]);

  const whitePct = evalToWhitePercent(whiteEval);
  const posDecided = currentNode ? currentNode.wins + currentNode.draws + currentNode.losses : 0;
  const posWinPct = posDecided > 0 && currentNode ? Math.round((currentNode.wins / posDecided) * 100) : 0;
  const posDrawPct = posDecided > 0 && currentNode ? Math.round((currentNode.draws / posDecided) * 100) : 0;
  const posLossPct = posDecided > 0 && currentNode ? Math.round((currentNode.losses / posDecided) * 100) : 0;
  const posScorePct =
    posDecided > 0 && currentNode
      ? (((currentNode.wins + currentNode.draws * 0.5) / posDecided) * 100).toFixed(1)
      : null;

  return (
    <div style={{ display: "grid", gap: "10px" }}>
      {/* Top Header Strip */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "10px",
          flexWrap: "wrap",
          padding: "2px 4px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span
            className="mono"
            style={{
              fontSize: "0.72rem",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--accent)",
            }}
          >
            ◆ Repertoire Explorer
          </span>
          {activeOpening && (
            <span className="badge mono" style={{ fontSize: "0.7rem" }}>
              {activeOpening}
            </span>
          )}
        </div>

        {tree && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowForm((v) => !v)}
            style={{ padding: "4px 10px", fontSize: "0.72rem", letterSpacing: "0.04em", textTransform: "uppercase" }}
          >
            {showForm ? "Hide Form" : "← Back to Form"}
          </button>
        )}
      </div>

      {/* Slim Summary Strip (once built & form collapsed) OR Full Form */}
      {tree && !showForm ? (
        <div
          className="surface-card"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "10px",
            padding: "8px 14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", fontSize: "0.8rem" }}>
            <span className="badge mono" style={{ fontSize: "0.7rem", textTransform: "uppercase" }}>
              {side === "both" ? "● Both" : side === "white" ? "○ White" : "● Black"}
            </span>
            <span style={{ color: "var(--good)", fontWeight: 600 }}>✓ Tree built</span>
            <span className="mono" style={{ color: "var(--muted)" }}>
              · {tree.totalGames} games
            </span>
            {statusNote && (
              <span style={{ color: "var(--accent)", fontSize: "0.76rem" }}>{statusNote}</span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            {sourceCounts && (
              <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                {lichessUser.trim() ? `lichess ${lichessUser.trim()} ${sourceCounts.lichess}` : ""}
                {lichessUser.trim() && chesscomUser.trim() ? " · " : ""}
                {chesscomUser.trim() ? `chess.com ${chesscomUser.trim()} ${sourceCounts.chesscom}` : ""}
              </span>
            )}
            <button
              type="button"
              className="btn-ghost accent"
              onClick={handleDownloadTreeFile}
              style={{ padding: "5px 11px", fontSize: "0.72rem", letterSpacing: "0.04em", textTransform: "uppercase" }}
            >
              Save .tree
            </button>
            {rawGamesPgn && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  const baseName =
                    [lichessUser.trim(), chesscomUser.trim()].filter(Boolean).join("-") || "games";
                  const fname = `${baseName.toLowerCase().replace(/[^a-z0-9-_]+/g, "-")}-${side}-games.pgn`;
                  const blob = new Blob([rawGamesPgn], { type: "application/x-chess-pgn;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = fname;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  setStatusNote(`Downloaded ${fname}`);
                }}
                style={{ padding: "5px 10px", fontSize: "0.72rem" }}
              >
                ⬇ .pgn
              </button>
            )}
            {rawGamesPgn && onAnalyzeGames && (
              <button
                type="button"
                className="btn-ghost accent"
                onClick={() => onAnalyzeGames(rawGamesPgn)}
                style={{ padding: "5px 10px", fontSize: "0.72rem" }}
              >
                Analyze All →
              </button>
            )}
            <button
              type="button"
              className="btn-ghost"
              disabled={savingRep || side === "both"}
              onClick={handleSaveToDrillStudio}
              style={{ padding: "5px 10px", fontSize: "0.72rem" }}
              title={side === "both" ? "Select White or Black to save drills" : "Save to Drill Studio"}
            >
              {savingRep ? "Saving..." : "+ Drills"}
            </button>
          </div>
        </div>
      ) : (
        <div className="surface-card" style={{ display: "grid", gap: "10px", padding: "14px" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: "8px",
              alignItems: "end",
            }}
          >
            <label className="field-label">
              <span>Platform</span>
              <select
                className="select-input"
                value={platform}
                disabled={loading}
                onChange={(e) => setPlatform(e.target.value as "lichess" | "chesscom" | "both")}
                style={{ padding: "6px 9px", fontSize: "0.82rem" }}
              >
                <option value="both">Combined</option>
                <option value="lichess">Lichess</option>
                <option value="chesscom">Chess.com</option>
              </select>
            </label>

            {(platform === "lichess" || platform === "both") && (
              <label className="field-label">
                <span>Lichess User</span>
                <input
                  type="text"
                  className="text-input"
                  value={lichessUser}
                  disabled={loading}
                  onChange={(e) => setLichessUser(e.target.value)}
                  placeholder="username"
                  style={{ padding: "6px 9px", fontSize: "0.82rem" }}
                />
              </label>
            )}

            {(platform === "chesscom" || platform === "both") && (
              <label className="field-label">
                <span>Chess.com User</span>
                <input
                  type="text"
                  className="text-input"
                  value={chesscomUser}
                  disabled={loading}
                  onChange={(e) => setChesscomUser(e.target.value)}
                  placeholder="username"
                  style={{ padding: "6px 9px", fontSize: "0.82rem" }}
                />
              </label>
            )}

            <label className="field-label">
              <span>Color</span>
              <select
                className="select-input"
                value={side}
                disabled={loading}
                onChange={(e) => setSide(e.target.value as TreeSideFilter)}
                style={{ padding: "6px 9px", fontSize: "0.82rem" }}
              >
                <option value="both">Both Colors</option>
                <option value="white">White</option>
                <option value="black">Black</option>
              </select>
            </label>

            <label className="field-label">
              <span>Games</span>
              <select
                className="select-input"
                value={countOption}
                disabled={loading}
                onChange={(e) => setCountOption(e.target.value as "100" | "200" | "all")}
                style={{ padding: "6px 9px", fontSize: "0.82rem" }}
              >
                <option value="100">Last 100</option>
                <option value="200">Last 200</option>
                <option value="all">All Games</option>
              </select>
            </label>

            <label className="field-label">
              <span>From Date</span>
              <input
                type="date"
                className="text-input"
                value={sinceDate}
                disabled={loading}
                onChange={(e) => setSinceDate(e.target.value)}
                style={{ padding: "6px 9px", fontSize: "0.82rem" }}
              />
            </label>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
              <span style={{ fontSize: "0.72rem", color: "var(--muted)", marginRight: "4px" }}>Time Controls:</span>
              {TIME_CONTROL_OPTIONS.map((tc) => {
                const active = timeControls.includes(tc.id);
                return (
                  <button
                    key={tc.id}
                    type="button"
                    disabled={loading}
                    onClick={() => toggleTimeControl(tc.id)}
                    className={`btn-ghost ${active ? "accent" : ""}`}
                    style={{
                      padding: "3px 9px",
                      fontSize: "0.72rem",
                      opacity: active ? 1 : 0.55,
                    }}
                  >
                    {tc.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <button
              type="button"
              className="btn-primary"
              disabled={loading}
              onClick={handleBuildTree}
              style={{ padding: "7px 16px", fontSize: "0.82rem" }}
            >
              {loading ? `Building Tree... ${elapsedSec}s` : "Build Repertoire Tree"}
            </button>
            {loading && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => abortRef.current?.abort()}
                style={{ padding: "7px 12px", fontSize: "0.8rem", color: "var(--bad)" }}
              >
                Cancel
              </button>
            )}
            <label className="btn-ghost" style={{ padding: "7px 12px", fontSize: "0.8rem", cursor: "pointer" }}>
              <span>Import .tree</span>
              <input
                type="file"
                accept=".tree,.json"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleImportTreeFile(f);
                }}
              />
            </label>
            {error && <span style={{ color: "var(--bad)", fontSize: "0.8rem" }}>{error}</span>}
          </div>
        </div>
      )}

      {/* 3-COLUMN STUDIO LAYOUT: Played Moves | Eval + Board | Engine + Continuation + Stats */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(250px, 300px) minmax(360px, 1fr) minmax(250px, 295px)",
          gap: "12px",
          alignItems: "start",
        }}
      >
        {/* LEFT COLUMN: PLAYED MOVES + GAMES IN LINE */}
        <div style={{ display: "grid", gap: "12px" }}>
          <div className="surface-card" style={{ display: "grid", gap: "8px", padding: "12px" }}>
            <div
              className="mono"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: "0.08em",
                color: "var(--accent)",
                textTransform: "uppercase",
              }}
            >
              Played Moves
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "56px 46px minmax(0, 1fr)",
                gap: "6px",
                padding: "0 4px 4px",
                borderBottom: "1px solid var(--border)",
                fontSize: "0.66rem",
                fontWeight: 600,
                color: "var(--muted)",
                textTransform: "uppercase",
                letterSpacing: "0.05em",
              }}
            >
              <span>Move</span>
              <span style={{ textAlign: "right" }}>Games</span>
              <span style={{ textAlign: "right" }}>W / D / L</span>
            </div>

            {currentNode && currentNode.moves.length > 0 ? (
              <div style={{ display: "grid", gap: "4px" }}>
                {currentNode.moves.map((mv: TreeMoveStat) => {
                  const singleGame = singleGameByMoveUci.get(mv.uci);
                  if (singleGame) {
                    return (
                      <div
                        key={mv.uci}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "48px minmax(0, 1fr) auto",
                          gap: "6px",
                          alignItems: "center",
                          padding: "5px 6px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--bg-inset)",
                          border: "1px solid var(--border)",
                          fontSize: "0.74rem",
                        }}
                      >
                        <button
                          type="button"
                          className="mono"
                          onClick={() => playUciMove(mv.uci)}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--accent)",
                            fontWeight: 700,
                            textAlign: "left",
                            padding: 0,
                            cursor: "pointer",
                          }}
                        >
                          {mv.san}
                        </button>
                        <span
                          style={{
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            color: "var(--text-soft)",
                            fontSize: "0.71rem",
                          }}
                          title={`${singleGame.white} vs ${singleGame.black} (${singleGame.result})`}
                        >
                          <strong>{singleGame.white}</strong> {singleGame.result} {singleGame.black}
                        </span>
                        {singleGame.url ? (
                          <a
                            href={singleGame.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: "var(--accent)", textDecoration: "none", fontWeight: 700, fontSize: "0.78rem" }}
                            title="Open game in new tab"
                          >
                            ↗
                          </a>
                        ) : null}
                      </div>
                    );
                  }

                  return (
                    <button
                      key={mv.uci}
                      type="button"
                      onClick={() => playUciMove(mv.uci)}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "56px 46px minmax(0, 1fr)",
                        gap: "6px",
                        alignItems: "center",
                        padding: "5px 6px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                        color: "var(--text)",
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span className="mono" style={{ fontWeight: 700, fontSize: "0.82rem", color: "var(--accent)" }}>
                        {mv.san}
                      </span>
                      <span className="mono" style={{ textAlign: "right", fontSize: "0.76rem", color: "var(--text-soft)" }}>
                        {mv.games}
                      </span>
                      <div
                        style={{
                          display: "flex",
                          height: "15px",
                          borderRadius: "3px",
                          overflow: "hidden",
                          border: "1px solid var(--border)",
                          background: "var(--bg-inset)",
                          fontSize: "0.62rem",
                          fontWeight: 700,
                        }}
                      >
                        {mv.winPct > 0 && (
                          <div
                            style={{
                              width: `${mv.winPct}%`,
                              background: "var(--good)",
                              color: "#052e16",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                            title={`Wins: ${mv.wins}`}
                          >
                            {mv.wins > 0 && mv.winPct >= 20 ? mv.wins : ""}
                          </div>
                        )}
                        {mv.drawPct > 0 && (
                          <div
                            style={{
                              width: `${mv.drawPct}%`,
                              background: "var(--muted)",
                              color: "var(--bg)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                            title={`Draws: ${mv.draws}`}
                          >
                            {mv.draws > 0 && mv.drawPct >= 20 ? mv.draws : ""}
                          </div>
                        )}
                        {mv.lossPct > 0 && (
                          <div
                            style={{
                              width: `${mv.lossPct}%`,
                              background: "var(--bad)",
                              color: "#450a0a",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                            title={`Losses: ${mv.losses}`}
                          >
                            {mv.losses > 0 && mv.lossPct >= 20 ? mv.losses : ""}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div style={{ padding: "18px 8px", textAlign: "center", color: "var(--muted)", fontSize: "0.78rem" }}>
                {tree ? "End of recorded lines." : "Build a tree above to see played moves."}
              </div>
            )}
          </div>

          {/* Games in This Line */}
          {gamesInCurrentLine.length > 0 && (
            <div className="surface-card" style={{ display: "grid", gap: "8px", padding: "12px" }}>
              <div
                className="mono"
                style={{
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  letterSpacing: "0.08em",
                  color: "var(--accent)",
                  textTransform: "uppercase",
                  display: "flex",
                  justifyContent: "space-between",
                }}
              >
                <span>Games in Line</span>
                <span style={{ color: "var(--muted)" }}>{currentNode?.gameIds.length ?? gamesInCurrentLine.length}</span>
              </div>
              <div style={{ display: "grid", gap: "5px", maxHeight: "230px", overflowY: "auto" }}>
                {gamesInCurrentLine.slice(0, 20).map((g) => (
                  <div
                    key={g.gameIndex}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "6px",
                      padding: "5px 7px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                      fontSize: "0.72rem",
                    }}
                  >
                    <span
                      style={{
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        color: "var(--text-soft)",
                      }}
                      title={`${g.white} vs ${g.black} (${g.result})`}
                    >
                      vs <strong>{g.opponent}</strong>
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: "0.68rem",
                          fontWeight: 700,
                          color: g.outcome === "win" ? "var(--good)" : g.outcome === "loss" ? "var(--bad)" : "var(--muted)",
                        }}
                      >
                        {g.result}
                      </span>
                      {g.url && (
                        <a
                          href={g.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: "var(--accent)", fontWeight: 700, textDecoration: "none" }}
                          title="Open game in new tab"
                        >
                          ↗
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* CENTER COLUMN: SLIM TOOLBAR + EVAL BAR + LARGE BOARD */}
        <div className="surface-card" style={{ display: "grid", gap: "8px", padding: "12px" }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "4px",
              padding: "4px 6px",
              borderRadius: "var(--radius-sm)",
              background: "var(--bg-inset)",
              border: "1px solid var(--border)",
            }}
          >
            <div style={{ display: "flex", gap: "4px" }}>
              <button type="button" className="btn-ghost" disabled={cursor < 0} onClick={() => setCursor(-1)} style={{ padding: "4px 9px", fontSize: "0.78rem" }} title="First position">
                ⏮
              </button>
              <button type="button" className="btn-ghost" disabled={cursor < 0} onClick={() => setCursor((c) => Math.max(-1, c - 1))} style={{ padding: "4px 9px", fontSize: "0.78rem" }} title="Previous move">
                ◀
              </button>
              <button type="button" className="btn-ghost" disabled={cursor >= path.length - 1} onClick={() => setCursor((c) => Math.min(path.length - 1, c + 1))} style={{ padding: "4px 9px", fontSize: "0.78rem" }} title="Next move">
                ▶
              </button>
              <button type="button" className="btn-ghost" disabled={cursor >= path.length - 1} onClick={() => setCursor(path.length - 1)} style={{ padding: "4px 9px", fontSize: "0.78rem" }} title="Last move">
                ⏭
              </button>
            </div>
            <div style={{ display: "flex", gap: "4px" }}>
              <button type="button" className="btn-ghost" onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))} style={{ padding: "4px 9px", fontSize: "0.76rem" }} title="Flip board">
                ⇄
              </button>
              <button
                type="button"
                className={`btn-ghost ${showEngineArrow ? "accent" : ""}`}
                onClick={() => setShowEngineArrow((v) => !v)}
                style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                title="Toggle best-move arrow"
              >
                {showEngineArrow ? "↗ On" : "↗ Off"}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(currentFen).catch(() => {});
                  setCopiedFen(true);
                  setTimeout(() => setCopiedFen(false), 1500);
                }}
                style={{ padding: "4px 9px", fontSize: "0.72rem" }}
                title="Copy current FEN"
              >
                {copiedFen ? "Copied!" : "FEN"}
              </button>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "28px minmax(0, 1fr)", gap: "8px", alignItems: "stretch" }}>
            {/* Vertical Eval Bar with numeric score */}
            <div style={{ display: "grid", gridTemplateRows: "auto 1fr", gap: "4px", alignItems: "center" }}>
              <span
                className="mono"
                style={{
                  fontSize: "0.66rem",
                  fontWeight: 700,
                  textAlign: "center",
                  color: "var(--text-soft)",
                }}
              >
                {engineOn ? formatShortEval(whiteEval) : "OFF"}
              </span>
              <div
                className={`eval-bar-track ${orientation === "black" ? "flipped" : ""}`}
                style={{ width: "100%", height: "100%", minHeight: "360px" }}
                title={`Stockfish 19: ${formatStockfishScore(whiteEval)}`}
              >
                <div className="eval-bar-white" style={{ height: `${whitePct}%` }} />
                <div className="eval-bar-midline" />
              </div>
            </div>

            <div ref={boardRef} className="board-frame" style={{ width: "100%", maxWidth: "560px", margin: "0 auto" }} />
          </div>
        </div>

        {/* RIGHT COLUMN: ENGINE + CONTINUATION + POSITION STATS */}
        <div style={{ display: "grid", gap: "12px" }}>
          {/* 1. Stockfish 19 Engine Card */}
          <div className="surface-card" style={{ display: "grid", gap: "8px", padding: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
              <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.7rem", fontWeight: 700, color: "var(--muted)", letterSpacing: "0.05em" }}>
                <span className={`status-dot ${engineOn ? sfStatus : "idle"}`} />
                SF 19 NNUE{whiteEval ? ` · d${whiteEval.depth}` : ""}
              </span>
              <button
                type="button"
                className={`btn-ghost ${engineOn ? "accent" : ""}`}
                onClick={() => setEngineOn((v) => !v)}
                style={{ padding: "2px 9px", fontSize: "0.68rem", fontWeight: 700 }}
              >
                {engineOn ? "ON" : "OFF"}
              </button>
            </div>

            {engineOn ? (
              sfStatus === "ready" ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "6px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg-inset)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <span
                    className="mono"
                    style={{
                      padding: "2px 6px",
                      borderRadius: "4px",
                      background: "var(--text)",
                      color: "var(--bg)",
                      fontWeight: 700,
                      fontSize: "0.74rem",
                      flexShrink: 0,
                    }}
                  >
                    {formatStockfishScore(whiteEval)}
                  </span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", fontSize: "0.75rem" }}>
                    {pvStepsSan.length > 0 ? (
                      pvStepsSan.map((s, idx) => (
                        <button
                          key={`${s.uci}-${idx}`}
                          type="button"
                          className="mono"
                          onClick={() => {
                            if (idx === 0) playUciMove(s.uci);
                          }}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: idx === 0 ? "var(--good)" : "var(--text-soft)",
                            fontWeight: idx === 0 ? 700 : 400,
                            padding: 0,
                            cursor: idx === 0 ? "pointer" : "default",
                          }}
                        >
                          {s.san}
                        </button>
                      ))
                    ) : (
                      <span style={{ color: "var(--muted)" }}>Evaluating...</span>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                  Loading Stockfish 19...
                </div>
              )
            ) : (
              <div style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                Engine paused
              </div>
            )}
          </div>

          {/* 2. Continuation Move Table */}
          <div className="surface-card" style={{ display: "grid", gap: "8px", padding: "12px" }}>
            <div
              className="mono"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: "0.08em",
                color: "var(--accent)",
                textTransform: "uppercase",
              }}
            >
              Continuation
            </div>

            <div
              className="mono"
              style={{
                display: "grid",
                gap: "2px",
                minHeight: "96px",
                maxHeight: "170px",
                overflowY: "auto",
                fontSize: "0.78rem",
              }}
            >
              {movePairs.length === 0 ? (
                <div style={{ color: "var(--muted)", fontSize: "0.75rem", padding: "8px 0" }}>
                  Starting position
                </div>
              ) : (
                movePairs.map((pair) => (
                  <div
                    key={pair.moveNum}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "28px 1fr 1fr",
                      gap: "6px",
                      alignItems: "center",
                    }}
                  >
                    <span style={{ color: "var(--muted)", fontSize: "0.72rem" }}>{pair.moveNum}.</span>
                    <button
                      type="button"
                      onClick={() => pair.white && setCursor(pair.white.idx)}
                      style={{
                        border: "none",
                        textAlign: "left",
                        padding: "3px 6px",
                        borderRadius: "4px",
                        background: cursor === pair.white?.idx ? "var(--accent-soft)" : "transparent",
                        color: cursor === pair.white?.idx ? "var(--accent)" : "var(--text-soft)",
                        fontWeight: cursor === pair.white?.idx ? 700 : 500,
                        cursor: "pointer",
                      }}
                    >
                      {pair.white?.step.san ?? ""}
                    </button>
                    <button
                      type="button"
                      disabled={!pair.black}
                      onClick={() => pair.black && setCursor(pair.black.idx)}
                      style={{
                        border: "none",
                        textAlign: "left",
                        padding: "3px 6px",
                        borderRadius: "4px",
                        background: cursor === pair.black?.idx ? "var(--accent-soft)" : "transparent",
                        color: cursor === pair.black?.idx ? "var(--accent)" : "var(--text-soft)",
                        fontWeight: cursor === pair.black?.idx ? 700 : 500,
                        cursor: pair.black ? "pointer" : "default",
                      }}
                    >
                      {pair.black?.step.san ?? ""}
                    </button>
                  </div>
                ))
              )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px" }}>
              <button type="button" className="btn-ghost" disabled={cursor < 0} onClick={() => setCursor(-1)} style={{ padding: "4px", fontSize: "0.72rem" }}>
                &lt;&lt;
              </button>
              <button type="button" className="btn-ghost" disabled={cursor < 0} onClick={() => setCursor((c) => Math.max(-1, c - 1))} style={{ padding: "4px", fontSize: "0.72rem" }}>
                &lt;
              </button>
              <button type="button" className="btn-ghost" disabled={cursor >= path.length - 1} onClick={() => setCursor((c) => Math.min(path.length - 1, c + 1))} style={{ padding: "4px", fontSize: "0.72rem" }}>
                &gt;
              </button>
              <button type="button" className="btn-ghost" disabled={cursor >= path.length - 1} onClick={() => setCursor(path.length - 1)} style={{ padding: "4px", fontSize: "0.72rem" }}>
                &gt;&gt;
              </button>
            </div>
          </div>

          {/* 3. Position Stats Card */}
          <div className="surface-card" style={{ display: "grid", gap: "10px", padding: "12px" }}>
            <div
              className="mono"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: "0.08em",
                color: "var(--accent)",
                textTransform: "uppercase",
              }}
            >
              Position Stats
            </div>

            {currentNode ? (
              <>
                <div style={{ display: "grid", gap: "4px" }}>
                  <div
                    style={{
                      display: "flex",
                      height: "14px",
                      borderRadius: "3px",
                      overflow: "hidden",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                      fontSize: "0.62rem",
                      fontWeight: 700,
                    }}
                  >
                    {posWinPct > 0 && (
                      <div style={{ width: `${posWinPct}%`, background: "var(--good)", color: "#052e16", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {posWinPct >= 18 ? `${posWinPct}%` : ""}
                      </div>
                    )}
                    {posDrawPct > 0 && (
                      <div style={{ width: `${posDrawPct}%`, background: "var(--muted)", color: "var(--bg)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {posDrawPct >= 18 ? `${posDrawPct}%` : ""}
                      </div>
                    )}
                    {posLossPct > 0 && (
                      <div style={{ width: `${posLossPct}%`, background: "var(--bad)", color: "#450a0a", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {posLossPct >= 18 ? `${posLossPct}%` : ""}
                      </div>
                    )}
                  </div>
                  <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: "0.68rem", color: "var(--muted)" }}>
                    <span>{currentNode.wins}W</span>
                    <span>{currentNode.draws}D</span>
                    <span>{currentNode.losses}L</span>
                  </div>
                </div>

                <div className="mono" style={{ display: "grid", gap: "6px", fontSize: "0.75rem" }}>
                  {[
                    { label: "GAMES", value: String(currentNode.totalGames) },
                    { label: "SCORE", value: posScorePct ? `${posScorePct}%` : "—" },
                    { label: "AVG OPPONENT", value: currentNode.avgOpponentElo ? String(currentNode.avgOpponentElo) : "—" },
                    { label: "LONGEST", value: currentNode.longestPlies ? `${currentNode.longestPlies} plies` : "—" },
                    { label: "SHORTEST", value: currentNode.shortestPlies ? `${currentNode.shortestPlies} plies` : "—" },
                    { label: "LAST PLAYED", value: currentNode.lastPlayed ?? "—" },
                  ].map((row) => (
                    <div
                      key={row.label}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        paddingBottom: "4px",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <span style={{ color: "var(--muted)", fontSize: "0.68rem" }}>{row.label}</span>
                      <strong style={{ color: "var(--text)" }}>{row.value}</strong>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                Build a tree to inspect position statistics.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
