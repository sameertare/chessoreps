"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, Square } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";
import {
  cleanCastlingFen,
  MAIA_ELO_BUCKETS,
  type MaiaEloBucket,
} from "@/lib/chessTensor";
import {
  formatStockfishScore,
  normalizeScoreForWhite,
  type EngineStatus,
  type MaiaMovePrediction,
  type StockfishEval,
} from "@/lib/engines";
import type { RepertoireTreeNode } from "@/components/RepertoireTreePanel";

export interface CustomSparPosition {
  id: number;
  fen: string;
  orientation: "white" | "black";
  title: string;
  detail?: string;
}

interface MaiaSparBoardProps {
  repertoireId: string;
  title: string;
  side: "white" | "black";
  treeNodes: RepertoireTreeNode[];
  loadingTree: boolean;
  customPosition?: CustomSparPosition | null;
  onClearCustomPosition?: () => void;
}

interface SparMoveEntry {
  ply: number;
  moveNum: number;
  color: "w" | "b";
  san: string;
  uci: string;
  by: "user" | "maia";
  status: "book" | "deviation" | "free";
  note?: string | null;
}

function normalizeFen4(fen: string): string {
  return cleanCastlingFen(fen).split(/\s+/).slice(0, 4).join(" ");
}

function computeDests(chess: Chess): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  for (const move of chess.moves({ verbose: true })) {
    const from = move.from as Key;
    const to = move.to as Key;
    const list = dests.get(from) ?? [];
    list.push(to);
    dests.set(from, list);
  }
  return dests;
}

function uciToKeys(uci: string): [Key, Key] {
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

function pickMaiaMove(
  predictions: MaiaMovePrediction[],
  mode: "book" | "weighted" | "top"
): MaiaMovePrediction | null {
  if (predictions.length === 0) return null;
  if (mode === "top" || mode === "book" || predictions.length === 1) return predictions[0];
  const topThree = predictions.slice(0, 3);
  const total = topThree.reduce((s, p) => s + p.probability, 0);
  if (total <= 0) return topThree[0];
  let r = Math.random() * total;
  for (const p of topThree) {
    r -= p.probability;
    if (r <= 0) return p;
  }
  return topThree[0];
}

export default function MaiaSparBoard({
  repertoireId,
  title,
  side: propSide,
  treeNodes,
  loadingTree,
  customPosition = null,
  onClearCustomPosition,
}: MaiaSparBoardProps) {
  const side = customPosition ? customPosition.orientation : propSide;
  const boardRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const chessRef = useRef<Chess>(new Chess());
  const maiaWorkerRef = useRef<Worker | null>(null);
  const sfWorkerRef = useRef<Worker | null>(null);
  const pendingMaiaFenRef = useRef<string | null>(null);

  const [elo, setElo] = useState<MaiaEloBucket>(1500);
  const [replyStyle, setReplyStyle] = useState<"book" | "weighted" | "top">("book");
  const storageKey = `firstmove.spar.session.${repertoireId}.${customPosition?.id ?? "book"}`;
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({
    stockfish: "idle",
    maia: "idle",
  });
  const [fen, setFen] = useState<string>(() => new Chess().fen());
  const [history, setHistory] = useState<SparMoveEntry[]>([]);
  const [banner, setBanner] = useState<{
    kind: "book" | "deviation" | "free" | "info";
    text: string;
    detail?: string | null;
  }>({
    kind: "info",
    text: side === "white" ? "Play your first move as White." : "Waiting for Maia-2 to open as White...",
  });
  const [rawSfEval, setRawSfEval] = useState<StockfishEval | null>(null);
  const [gameEpoch, setGameEpoch] = useState(0);
  const prevRepIdRef = useRef<string>(repertoireId);
  const loadedKeyRef = useRef<string | null>(null);

  const edgesByParent = useMemo(() => {
    const map = new Map<string, RepertoireTreeNode[]>();
    for (const node of treeNodes) {
      if (!node.parent_normalized_fen) continue;
      const list = map.get(node.parent_normalized_fen) ?? [];
      list.push(node);
      map.set(node.parent_normalized_fen, list);
    }
    return map;
  }, [treeNodes]);

  const userTurnCode = side === "white" ? "w" : "b";
  const sideToMove = fen.split(/\s+/)[1] === "b" ? "b" : "w";
  const whiteEval = useMemo(
    () => normalizeScoreForWhite(rawSfEval, sideToMove),
    [rawSfEval, sideToMove]
  );

  const syncBoard = useCallback(
    (lastMoveUci?: string, shapes: DrawShape[] = []) => {
      const chess = chessRef.current;
      const turn = chess.turn();
      const isUsersTurn = !chess.isGameOver() && turn === userTurnCode;
      const nextFen = chess.fen();
      setFen(nextFen);
      if (cgRef.current) {
        cgRef.current.set({
          fen: nextFen,
          turnColor: turn === "w" ? "white" : "black",
          lastMove: lastMoveUci ? uciToKeys(lastMoveUci) : undefined,
          movable: {
            color: isUsersTurn ? side : undefined,
            dests: isUsersTurn ? computeDests(chess) : new Map(),
          },
        });
        cgRef.current.setAutoShapes(shapes);
      }
      if (engineStatus.stockfish === "ready" && sfWorkerRef.current) {
        setRawSfEval(null);
        if (!chess.isGameOver()) {
          sfWorkerRef.current.postMessage({ type: "analyze", fen: nextFen, depth: 12 });
        } else {
          sfWorkerRef.current.postMessage({ type: "stop" });
        }
      }
    },
    [engineStatus.stockfish, side, userTurnCode]
  );

  // Run Stockfish eval once worker becomes ready (including initial position)
  useEffect(() => {
    const chess = chessRef.current;
    if (engineStatus.stockfish === "ready" && sfWorkerRef.current && !chess.isGameOver()) {
      setRawSfEval(null);
      sfWorkerRef.current.postMessage({ type: "analyze", fen: chess.fen(), depth: 12 });
    }
  }, [engineStatus.stockfish, gameEpoch]);

  const handleUserMove = useCallback(
    (orig: Key, dest: Key) => {
      const chess = chessRef.current;
      if (chess.turn() !== userTurnCode) return;

      const parentNorm = normalizeFen4(chess.fen());
      const moveNum = Number(chess.fen().split(/\s+/)[5] ?? "1") || 1;
      let moveObj;
      try {
        moveObj = chess.move({
          from: orig as Square,
          to: dest as Square,
          promotion: "q",
        });
      } catch {
        return;
      }
      if (!moveObj) return;

      const playedUci = `${moveObj.from}${moveObj.to}${moveObj.promotion ?? ""}`;
      const bookMoves = (edgesByParent.get(parentNorm) ?? []).filter((n) => n.is_user_move);
      const matched = bookMoves.find((m) => m.move_uci === playedUci);

      let status: SparMoveEntry["status"] = "free";
      const shapes: DrawShape[] = [];

      if (bookMoves.length > 0) {
        if (matched) {
          status = "book";
          shapes.push({ orig, dest, brush: "green" });
          setBanner({
            kind: "book",
            text: `In repertoire: ${moveObj.san}`,
            detail: matched.theory_comment,
          });
        } else {
          status = "deviation";
          const expectedSans = bookMoves.map((m) => m.move_san).join(" / ");
          shapes.push({ orig, dest, brush: "red" });
          for (const bm of bookMoves.slice(0, 2)) {
            const [bOrig, bDest] = uciToKeys(bm.move_uci);
            shapes.push({ orig: bOrig, dest: bDest, brush: "green" });
          }
          setBanner({
            kind: "deviation",
            text: `Deviation: you played ${moveObj.san}. Book move(s): ${expectedSans}.`,
            detail: bookMoves[0]?.theory_comment,
          });
        }
      } else {
        setBanner({
          kind: "free",
          text: `Out of book: played ${moveObj.san} (free sparring).`,
        });
      }

      setHistory((prev) => [
        ...prev,
        {
          ply: prev.length + 1,
          moveNum,
          color: moveObj.color,
          san: moveObj.san,
          uci: playedUci,
          by: "user",
          status,
          note: matched?.theory_comment ?? null,
        },
      ]);
      syncBoard(playedUci, shapes);
    },
    [edgesByParent, syncBoard, userTurnCode]
  );

  // Keep latest handler for Chessground event callback
  const userMoveRef = useRef(handleUserMove);
  userMoveRef.current = handleUserMove;

  useEffect(() => {
    const sfWorker = new Worker(new URL("../workers/stockfish.worker.ts", import.meta.url));
    const maiaWorker = new Worker(new URL("../workers/maia.worker.ts", import.meta.url));

    sfWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setEngineStatus((prev) => ({
          ...prev,
          stockfish: msg.status,
          stockfishMessage: msg.message,
        }));
      } else if (msg.type === "eval" || msg.type === "bestmove") {
        if (msg.fen && msg.fen !== chessRef.current.fen()) return;
        setRawSfEval({
          depth: msg.depth,
          scoreType: msg.scoreType,
          scoreValue: msg.scoreValue,
          bestMoveUci: msg.bestMoveUci,
          pv: msg.pv ?? [],
        });
      }
    };

    maiaWorkerRef.current = maiaWorker;
    sfWorkerRef.current = sfWorker;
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
    const maiaWorker = maiaWorkerRef.current;
    if (!maiaWorker) return;

    maiaWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setEngineStatus((prev) => ({
          ...prev,
          maia: msg.status,
          maiaMessage: msg.message,
        }));
        return;
      }

      if (msg.type === "predictions") {
        const chess = chessRef.current;
        if (chess.isGameOver() || chess.turn() === userTurnCode) return;
        const currentClean = cleanCastlingFen(chess.fen());
        if (pendingMaiaFenRef.current !== chess.fen()) return;
        if (msg.fen && msg.fen !== currentClean) return;
        if (msg.elo && msg.elo !== elo) return;
        pendingMaiaFenRef.current = null;

        const chosen = pickMaiaMove(msg.predictions ?? [], replyStyle);
        if (!chosen) return;

        const parentNorm = normalizeFen4(chess.fen());
        const moveNum = Number(chess.fen().split(/\s+/)[5] ?? "1") || 1;
        let moveObj;
        try {
          moveObj = chess.move({
            from: chosen.uci.slice(0, 2) as Square,
            to: chosen.uci.slice(2, 4) as Square,
            promotion: chosen.uci.length > 4 ? chosen.uci[4] : undefined,
          });
        } catch {
          return;
        }
        if (!moveObj) return;

        const bookReplies = (edgesByParent.get(parentNorm) ?? []).filter(
          (n) => !n.is_user_move
        );
        const matched = bookReplies.find((r) => r.move_uci === chosen.uci);
        const status: SparMoveEntry["status"] =
          bookReplies.length === 0 ? "free" : matched ? "book" : "free";

        setBanner({
          kind: matched ? "book" : "free",
          text: matched
            ? `Maia-2 (${elo}) played book move ${moveObj.san} (${Math.round(chosen.probability * 100)}%)`
            : `Maia-2 (${elo}) played ${moveObj.san} (${Math.round(chosen.probability * 100)}%) — out of book`,
          detail: matched?.theory_comment,
        });

        setHistory((prev) => [
          ...prev,
          {
            ply: prev.length + 1,
            moveNum,
            color: moveObj.color,
            san: moveObj.san,
            uci: chosen.uci,
            by: "maia",
            status,
            note: matched?.theory_comment ?? null,
          },
        ]);
        syncBoard(chosen.uci);
      }
    };
  }, [edgesByParent, elo, replyStyle, syncBoard, userTurnCode]);

  const resetGame = useCallback(() => {
    let fresh: Chess;
    let badCustomFen = false;
    try {
      fresh = new Chess(customPosition?.fen || undefined);
    } catch {
      fresh = new Chess();
      badCustomFen = true;
    }
    chessRef.current = fresh;
    pendingMaiaFenRef.current = null;
    setHistory([]);
    setRawSfEval(null);
    setBanner({
      kind: "info",
      text: badCustomFen
        ? "Invalid custom position FEN — reset to starting position."
        : customPosition
          ? `Sparring position reset — play your move as ${side === "white" ? "White" : "Black"}.`
          : side === "white"
            ? "New sparring game — play your opening move as White."
            : "New sparring game — Maia-2 is thinking as White...",
      detail: badCustomFen ? null : customPosition?.detail ?? null,
    });
    setGameEpoch((n) => n + 1);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Ignore
    }
    syncBoard();
  }, [customPosition, side, storageKey, syncBoard]);

  // Persist in-progress sparring session (moves, Elo, reply style) across refreshes
  useEffect(() => {
    if (loadedKeyRef.current !== storageKey || history.length === 0) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ history, elo, replyStyle, fen })
      );
    } catch {
      // Ignore storage quota / privacy errors
    }
  }, [history, elo, replyStyle, fen, storageKey]);

  useEffect(() => {
    const repChanged = prevRepIdRef.current !== repertoireId;
    prevRepIdRef.current = repertoireId;
    if (repChanged && customPosition && onClearCustomPosition) {
      onClearCustomPosition();
      return;
    }
    if (!boardRef.current) return;
    let chess: Chess;
    let badCustomFen = false;
    try {
      chess = new Chess(customPosition?.fen || undefined);
    } catch {
      chess = new Chess();
      badCustomFen = true;
    }

    // Restore saved sparring moves for this repertoire/position if present
    let restoredHistory: SparMoveEntry[] = [];
    if (!badCustomFen) {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const saved = JSON.parse(raw) as {
            history?: SparMoveEntry[];
            elo?: MaiaEloBucket;
            replyStyle?: "book" | "weighted" | "top";
          };
          if (saved.elo && MAIA_ELO_BUCKETS.includes(saved.elo)) {
            setElo(saved.elo);
          }
          if (saved.replyStyle === "book" || saved.replyStyle === "weighted" || saved.replyStyle === "top") {
            setReplyStyle(saved.replyStyle);
          }
          if (Array.isArray(saved.history) && saved.history.length > 0) {
            const replay = new Chess(customPosition?.fen || undefined);
            let ok = true;
            for (const entry of saved.history) {
              const mv = replay.move({
                from: entry.uci.slice(0, 2) as Square,
                to: entry.uci.slice(2, 4) as Square,
                promotion: entry.uci.length > 4 ? entry.uci[4] : undefined,
              });
              if (!mv) {
                ok = false;
                break;
              }
            }
            if (ok) {
              chess = replay;
              restoredHistory = saved.history;
            }
          }
        }
      } catch {
        // Ignore malformed saved session
      }
    }

    chessRef.current = chess;
    const turn = chess.turn();
    const isUsersTurn = turn === (side === "white" ? "w" : "b");
    const lastRestoredUci =
      restoredHistory.length > 0 ? restoredHistory[restoredHistory.length - 1].uci : undefined;

    const cg = Chessground(boardRef.current, {
      fen: chess.fen(),
      orientation: side,
      turnColor: turn === "w" ? "white" : "black",
      lastMove: lastRestoredUci ? uciToKeys(lastRestoredUci) : undefined,
      movable: {
        free: false,
        color: isUsersTurn ? side : undefined,
        dests: isUsersTurn ? computeDests(chess) : new Map(),
        showDests: true,
      },
      drawable: {
        enabled: true,
        visible: true,
        autoShapes: [],
      },
      events: {
        move: (orig: Key, dest: Key) => userMoveRef.current(orig, dest),
      },
    });
    cgRef.current = cg;
    pendingMaiaFenRef.current = null;
    setRawSfEval(null);
    setHistory(restoredHistory);
    setFen(chess.fen());
    if (badCustomFen) {
      setBanner({
        kind: "info",
        text: "Invalid custom position FEN — loaded starting position instead.",
      });
    } else if (restoredHistory.length > 0) {
      setBanner({
        kind: "info",
        text: `Resumed sparring session (${restoredHistory.length} moves played).`,
      });
    } else if (customPosition) {
      setBanner({
        kind: "info",
        text: `Training Position: ${customPosition.title}`,
        detail: customPosition.detail ?? null,
      });
    } else {
      setBanner({
        kind: "info",
        text:
          side === "white"
            ? "Play your first move as White."
            : "Waiting for Maia-2 to open as White...",
      });
    }
    setGameEpoch((n) => n + 1);
    loadedKeyRef.current = storageKey;

    return () => {
      cg.destroy();
      cgRef.current = null;
    };
  }, [customPosition, repertoireId, side, storageKey]);

  // Trigger opponent reply whenever it's the opponent's turn
  useEffect(() => {
    const chess = chessRef.current;
    if (chess.isGameOver()) {
      const reason = chess.isCheckmate()
        ? "Game over — checkmate!"
        : chess.isStalemate()
          ? "Game over — stalemate draw."
          : chess.isThreefoldRepetition()
            ? "Game over — draw by repetition."
            : chess.isInsufficientMaterial()
              ? "Game over — draw (insufficient material)."
              : "Game over — draw.";
      setBanner({
        kind: "info",
        text: reason,
      });
      return;
    }

    if (chess.turn() === userTurnCode) return;

    // Wait briefly if the repertoire book is still loading so we don't fire a random move before book arrives
    if (replyStyle === "book" && loadingTree) return;

    // Follow the imported PGN repertoire line first when in "book" mode
    const parentNorm = normalizeFen4(chess.fen());
    const bookReplies = (edgesByParent.get(parentNorm) ?? []).filter((n) => !n.is_user_move);
    if (replyStyle === "book" && bookReplies.length > 0) {
      const chosenBook =
        bookReplies[Math.floor(Math.random() * bookReplies.length)] ?? bookReplies[0];
      const timer = window.setTimeout(() => {
        const liveChess = chessRef.current;
        if (liveChess.isGameOver() || liveChess.turn() === userTurnCode) return;
        if (normalizeFen4(liveChess.fen()) !== parentNorm) return;

        const moveNum = Number(liveChess.fen().split(/\s+/)[5] ?? "1") || 1;
        let moveObj;
        try {
          moveObj = liveChess.move({
            from: chosenBook.move_uci.slice(0, 2) as Square,
            to: chosenBook.move_uci.slice(2, 4) as Square,
            promotion: chosenBook.move_uci.length > 4 ? chosenBook.move_uci[4] : undefined,
          });
        } catch {
          return;
        }
        if (!moveObj) return;

        pendingMaiaFenRef.current = null;
        setBanner({
          kind: "book",
          text: `Book move: ${moveObj.san}${bookReplies.length > 1 ? ` (1 of ${bookReplies.length} lines)` : ""}`,
          detail: chosenBook.theory_comment,
        });
        setHistory((prev) => [
          ...prev,
          {
            ply: prev.length + 1,
            moveNum,
            color: moveObj.color,
            san: moveObj.san,
            uci: chosenBook.move_uci,
            by: "maia",
            status: "book",
            note: chosenBook.theory_comment ?? null,
          },
        ]);
        syncBoard(chosenBook.move_uci);
      }, 280);
      return () => window.clearTimeout(timer);
    }

    if (engineStatus.maia === "ready" && maiaWorkerRef.current) {
      const currentFen = chess.fen();
      pendingMaiaFenRef.current = currentFen;
      const legalMoves = chess.moves({ verbose: true }).map((m) => ({
        uci: `${m.from}${m.to}${m.promotion ?? ""}`,
        san: m.san,
      }));
      if (legalMoves.length > 0) {
        maiaWorkerRef.current.postMessage({
          type: "analyze",
          fen: cleanCastlingFen(currentFen),
          elo,
          legalMoves,
        });
      }
    }
  }, [edgesByParent, elo, engineStatus.maia, fen, gameEpoch, loadingTree, replyStyle, syncBoard, userTurnCode]);

  const handleUndo = () => {
    const chess = chessRef.current;
    if (history.length === 0) return;
    pendingMaiaFenRef.current = null;
    // Undo back to user's turn (1 or 2 plies)
    chess.undo();
    let popped = 1;
    if (chess.turn() !== userTurnCode && chess.history().length > 0) {
      chess.undo();
      popped = 2;
    }
    const nextHistory = history.slice(0, Math.max(0, history.length - popped));
    const prevLastMove = nextHistory.length > 0 ? nextHistory[nextHistory.length - 1].uci : undefined;
    setHistory(nextHistory);
    setBanner({
      kind: "info",
      text: "Move undone — try another continuation.",
    });
    syncBoard(prevLastMove);
  };

  const handleBookHint = () => {
    const chess = chessRef.current;
    if (!cgRef.current || chess.turn() !== userTurnCode) return;
    const bookMoves = (edgesByParent.get(normalizeFen4(chess.fen())) ?? []).filter(
      (m) => m.is_user_move
    );
    if (bookMoves.length === 0) {
      setBanner({
        kind: "free",
        text: "No repertoire book moves from this position.",
      });
      return;
    }
    const shapes: DrawShape[] = bookMoves.slice(0, 3).map((bm) => {
      const [orig, dest] = uciToKeys(bm.move_uci);
      return { orig, dest, brush: "green" };
    });
    cgRef.current.setAutoShapes(shapes);
    setBanner({
      kind: "book",
      text: `Book move(s): ${bookMoves.map((m) => m.move_san).join(", ")}`,
    });
  };

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      <div className="surface-card" style={{ display: "grid", gap: "12px", padding: "14px" }}>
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
            <strong style={{ fontSize: "0.95rem" }}>
              Spar vs. Maia-2 — {customPosition ? customPosition.title : title}
            </strong>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
              {customPosition
                ? `Sparring from critical game position (${side === "white" ? "White" : "Black"})`
                : `Play from move 1 (${side === "white" ? "White" : "Black"}) with live repertoire deviation detection${loadingTree ? " · loading book..." : ` · ${treeNodes.length} book moves`}`}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
            <span className="badge mono" style={{ fontSize: "0.74rem" }}>
              <span className={`status-dot ${engineStatus.maia}`} />
              Maia-2
            </span>
            <select
              className="select-input mono"
              value={elo}
              onChange={(e) => setElo(Number(e.target.value) as MaiaEloBucket)}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
              title="Maia-2 target Elo"
            >
              {MAIA_ELO_BUCKETS.map((b) => (
                <option key={b} value={b}>
                  {b} Elo
                </option>
              ))}
            </select>
            <select
              className="select-input"
              value={replyStyle}
              onChange={(e) => setReplyStyle(e.target.value as "book" | "weighted" | "top")}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
              title="Opponent move selection mode"
            >
              <option value="book">Follow PGN Book → Maia-2</option>
              <option value="top">Top Human Move (Maia-2)</option>
              <option value="weighted">Varied Top-3 (Maia-2)</option>
            </select>
          </div>
        </div>

        <div className="board-stage" style={{ gridTemplateColumns: "1fr" }}>
          <div ref={boardRef} className="board-frame" style={{ maxWidth: "480px", margin: "0 auto" }} />
        </div>

        <div
          className={`feedback-card ${
            banner.kind === "book"
              ? "correct"
              : banner.kind === "deviation"
                ? "incorrect"
                : banner.kind === "free"
                  ? "revealed"
                  : ""
          }`}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "0.86rem", color: "var(--text)" }}>
              {banner.text}
            </span>
            <span className="badge mono" style={{ fontSize: "0.72rem" }}>
              SF: {formatStockfishScore(whiteEval)}
            </span>
          </div>
          {banner.detail && (
            <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--text-soft)", lineHeight: 1.45 }}>
              {banner.detail}
            </p>
          )}
          {(engineStatus.maia === "error" || engineStatus.maia === "missing") && (
            <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--bad)", lineHeight: 1.4 }}>
              Maia-2 unavailable: {engineStatus.maiaMessage ?? engineStatus.maia}
            </p>
          )}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <button type="button" className="btn-ghost accent" onClick={handleBookHint}>
            Book Hint
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={handleUndo}
            disabled={history.length === 0}
          >
            Undo Move
          </button>
          <button type="button" className="btn-primary" onClick={resetGame} style={{ padding: "7px 14px" }}>
            {customPosition ? "Reset Position" : "New Game"}
          </button>
          {customPosition && onClearCustomPosition && (
            <button type="button" className="btn-ghost" onClick={onClearCustomPosition}>
              Exit Training Position
            </button>
          )}
        </div>

        {history.length > 0 && (
          <div
            className="mono"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "6px",
              padding: "8px 10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--bg-inset)",
              border: "1px solid var(--border)",
              fontSize: "0.76rem",
            }}
          >
            {history.map((m, idx) => {
              const showNum = m.color === "w" || idx === 0;
              const label = showNum
                ? `${m.moveNum}${m.color === "w" ? "." : "..."} ${m.san}`
                : m.san;
              const color =
                m.status === "deviation"
                  ? "var(--bad)"
                  : m.status === "book"
                    ? "var(--good)"
                    : "var(--text-soft)";
              return (
                <span key={m.ply} style={{ color, fontWeight: m.by === "user" ? 700 : 400 }}>
                  {label}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
