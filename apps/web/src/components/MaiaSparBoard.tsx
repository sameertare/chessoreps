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
  type AnalysisEngineId,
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
  mode: "weighted" | "top"
): MaiaMovePrediction | null {
  if (predictions.length === 0) return null;
  if (mode === "top" || predictions.length === 1) return predictions[0];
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
  const lc0WorkerRef = useRef<Worker | null>(null);
  const pendingMaiaFenRef = useRef<string | null>(null);

  const [analysisEngine, setAnalysisEngine] = useState<AnalysisEngineId>("stockfish");
  const activeEngineRef = useRef<AnalysisEngineId>("stockfish");
  activeEngineRef.current = analysisEngine;
  const [elo, setElo] = useState<MaiaEloBucket>(1500);
  const [replyStyle, setReplyStyle] = useState<"weighted" | "top">("weighted");
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({
    stockfish: "idle",
    lc0: "idle",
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
      if (analysisEngine === "stockfish") {
        lc0WorkerRef.current?.postMessage({ type: "stop" });
        if (engineStatus.stockfish === "ready" && sfWorkerRef.current && !chess.isGameOver()) {
          setRawSfEval(null);
          sfWorkerRef.current.postMessage({ type: "analyze", fen: nextFen, depth: 12 });
        }
      } else {
        sfWorkerRef.current?.postMessage({ type: "stop" });
        if (engineStatus.lc0 === "ready" && lc0WorkerRef.current && !chess.isGameOver()) {
          setRawSfEval(null);
          lc0WorkerRef.current.postMessage({ type: "analyze", fen: nextFen });
        }
      }
    },
    [analysisEngine, engineStatus.stockfish, engineStatus.lc0, side, userTurnCode]
  );

  const handleUserMove = useCallback(
    (orig: Key, dest: Key) => {
      const chess = chessRef.current;
      if (chess.turn() !== userTurnCode) return;

      const parentNorm = normalizeFen4(chess.fen());
      const moveObj = chess.move({
        from: orig as Square,
        to: dest as Square,
        promotion: "q",
      });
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
    const lc0Worker = new Worker(new URL("../workers/lc0.worker.ts", import.meta.url));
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
        if (activeEngineRef.current !== "stockfish") return;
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

    lc0Worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setEngineStatus((prev) => ({
          ...prev,
          lc0: msg.status,
          lc0Message: msg.message,
        }));
      } else if (msg.type === "eval" || msg.type === "bestmove") {
        if (activeEngineRef.current !== "lc0") return;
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
    lc0WorkerRef.current = lc0Worker;
    sfWorker.postMessage({ type: "init" });
    lc0Worker.postMessage({ type: "init" });
    maiaWorker.postMessage({ type: "init" });

    return () => {
      sfWorker.terminate();
      lc0Worker.terminate();
      maiaWorker.terminate();
      sfWorkerRef.current = null;
      lc0WorkerRef.current = null;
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
        if (pendingMaiaFenRef.current !== chess.fen()) return;
        pendingMaiaFenRef.current = null;

        const chosen = pickMaiaMove(msg.predictions ?? [], replyStyle);
        if (!chosen) return;

        const parentNorm = normalizeFen4(chess.fen());
        const moveObj = chess.move({
          from: chosen.uci.slice(0, 2) as Square,
          to: chosen.uci.slice(2, 4) as Square,
          promotion: chosen.uci.length > 4 ? chosen.uci[4] : undefined,
        });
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
    syncBoard();
  }, [customPosition, side, syncBoard]);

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
    chessRef.current = chess;
    const turn = chess.turn();
    const isUsersTurn = turn === (side === "white" ? "w" : "b");

    const cg = Chessground(boardRef.current, {
      fen: chess.fen(),
      orientation: side,
      turnColor: turn === "w" ? "white" : "black",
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
    setHistory([]);
    setFen(chess.fen());
    if (badCustomFen) {
      setBanner({
        kind: "info",
        text: "Invalid custom position FEN — loaded starting position instead.",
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

    return () => {
      cg.destroy();
      cgRef.current = null;
    };
  }, [customPosition, repertoireId, side]);

  // Trigger Maia-2 whenever it's the opponent's turn
  useEffect(() => {
    const chess = chessRef.current;
    if (chess.isGameOver()) {
      setBanner({
        kind: "info",
        text: chess.isCheckmate()
          ? "Game over — checkmate!"
          : "Game over — draw.",
      });
      return;
    }

    if (
      engineStatus.maia === "ready" &&
      maiaWorkerRef.current &&
      chess.turn() !== userTurnCode
    ) {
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
  }, [elo, engineStatus.maia, fen, userTurnCode, gameEpoch]);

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
    setHistory((prev) => prev.slice(0, Math.max(0, prev.length - popped)));
    setBanner({
      kind: "info",
      text: "Move undone — try another continuation.",
    });
    syncBoard();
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
            <select
              className="select-input mono"
              value={analysisEngine}
              onChange={(e) => setAnalysisEngine(e.target.value as AnalysisEngineId)}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
              title="Choose evaluation engine"
            >
              <option value="stockfish">Eval: Stockfish 19 (Full)</option>
              <option value="lc0">Eval: Leela Chess Zero (Lc0)</option>
            </select>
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
              onChange={(e) => setReplyStyle(e.target.value as "weighted" | "top")}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
            >
              <option value="weighted">Varied Top-3</option>
              <option value="top">Top Human Move</option>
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
            {history.map((m) => {
              const num = Math.ceil(m.ply / 2);
              const label = m.ply % 2 === 1 ? `${num}. ${m.san}` : m.san;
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
