"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, Square } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { formatStockfishScore, type StockfishEval } from "@/lib/engines";

export interface LineMove {
  node_id: string;
  parent_normalized_fen: string | null;
  normalized_fen: string;
  move_uci: string;
  move_san: string;
  is_user_move: boolean;
  theory_comment?: string | null;
}

export interface OpponentReply {
  node_id: string;
  move_uci: string;
  move_san: string;
  normalized_fen: string;
  theory_comment?: string | null;
  due_child_node_ids: string[];
}

export interface DrillCard {
  node_id: string;
  repertoire_id: string;
  side: "white" | "black";
  parent_normalized_fen: string;
  normalized_fen: string;
  move_uci: string;
  move_san: string;
  eco_code: string | null;
  opening_name: string | null;
  theory_comment: string | null;
  nags: number[];
  due_at: string;
  line_moves?: LineMove[];
  opponent_replies?: OpponentReply[];
}

interface OpeningDrillBoardProps {
  card: DrillCard;
  onReview: (nodeId: string, rating: 1 | 2 | 3 | 4) => Promise<void>;
  onSkip?: () => void;
  submitting?: boolean;
  evalForWhite?: StockfishEval | null;
}

function toFullFen(normalizedFen: string): string {
  const parts = normalizedFen.trim().split(/\s+/);
  if (parts.length >= 6) return normalizedFen;
  return `${parts.slice(0, 4).join(" ")} 0 1`;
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

function evalToWhitePercent(ev: StockfishEval | null | undefined): number {
  if (!ev) return 50;
  if (ev.scoreType === "mate") {
    return ev.scoreValue > 0 ? 100 : 0;
  }
  const winChance = 2 / (1 + Math.exp(-0.00368208 * ev.scoreValue)) - 1;
  return Math.max(4, Math.min(96, 50 + 50 * winChance));
}

export default function OpeningDrillBoard({
  card,
  onReview,
  onSkip,
  submitting = false,
  evalForWhite = null,
}: OpeningDrillBoardProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const chessRef = useRef<Chess | null>(null);

  const [status, setStatus] = useState<"prompt" | "correct" | "incorrect" | "revealed">("prompt");
  const [playedSan, setPlayedSan] = useState<string | null>(null);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);

  const initialFen = useMemo(
    () => toFullFen(card.parent_normalized_fen),
    [card.parent_normalized_fen]
  );

  const lineMoves = useMemo(() => card.line_moves ?? [], [card.line_moves]);
  const lastLineMove = lineMoves.length > 0 ? lineMoves[lineMoves.length - 1] : null;

  useEffect(() => {
    if (!boardRef.current) return;

    setStatus("prompt");
    setPlayedSan(null);
    setPreviewIdx(null);

    const chess = new Chess(initialFen);
    chessRef.current = chess;
    const turnColor = chess.turn() === "w" ? "white" : "black";

    const cg = Chessground(boardRef.current, {
      fen: initialFen,
      orientation: card.side,
      turnColor,
      lastMove: lastLineMove ? uciToKeys(lastLineMove.move_uci) : undefined,
      movable: {
        free: false,
        color: turnColor,
        dests: computeDests(chess),
        showDests: true,
      },
      drawable: {
        enabled: true,
        visible: true,
        autoShapes: [],
      },
      events: {
        move: (orig: Key, dest: Key) => {
          const activeChess = chessRef.current;
          if (!activeChess) return;
          const expectedPromo =
            card.move_uci.length > 4 && `${orig}${dest}` === card.move_uci.slice(0, 4)
              ? card.move_uci[4]
              : "q";
          let moveObj;
          try {
            moveObj = activeChess.move({
              from: orig as Square,
              to: dest as Square,
              promotion: expectedPromo,
            });
          } catch {
            return;
          }
          if (!moveObj) return;

          const playedUci = `${moveObj.from}${moveObj.to}${moveObj.promotion ?? ""}`;
          setPlayedSan(moveObj.san);

          const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
          const shapes: DrawShape[] = [];

          if (playedUci === card.move_uci) {
            setStatus("correct");
            shapes.push({
              orig: expectedOrig,
              dest: expectedDest,
              brush: "green",
            });
          } else {
            setStatus("incorrect");
            shapes.push(
              {
                orig,
                dest,
                brush: "red",
              },
              {
                orig: expectedOrig,
                dest: expectedDest,
                brush: "green",
              }
            );
          }

          cg.set({
            fen: activeChess.fen(),
            movable: { color: undefined, dests: new Map() },
          });
          cg.setAutoShapes(shapes);
        },
      },
    });

    cgRef.current = cg;
    return () => {
      cg.destroy();
      cgRef.current = null;
      chessRef.current = null;
    };
  }, [card.node_id, card.move_uci, card.side, initialFen, lastLineMove]);

  const handlePreviewStep = (index: number | null) => {
    if (!cgRef.current) return;
    if (index === null) {
      setPreviewIdx(null);
      const chess = new Chess(initialFen);
      const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
      if (status === "prompt") {
        chessRef.current = chess;
        const turnColor = chess.turn() === "w" ? "white" : "black";
        cgRef.current.set({
          fen: initialFen,
          turnColor,
          lastMove: lastLineMove ? uciToKeys(lastLineMove.move_uci) : undefined,
          movable: {
            color: turnColor,
            dests: computeDests(chess),
          },
        });
        cgRef.current.setAutoShapes([]);
      } else {
        const promo = card.move_uci.length > 4 ? card.move_uci[4] : undefined;
        chess.move({ from: expectedOrig as Square, to: expectedDest as Square, promotion: promo });
        chessRef.current = chess;
        cgRef.current.set({
          fen: chess.fen(),
          lastMove: [expectedOrig, expectedDest],
          movable: { color: undefined, dests: new Map() },
        });
        cgRef.current.setAutoShapes([{ orig: expectedOrig, dest: expectedDest, brush: "green" }]);
      }
      return;
    }

    const move = lineMoves[index];
    if (!move) return;
    setPreviewIdx(index);
    cgRef.current.set({
      fen: toFullFen(move.normalized_fen),
      lastMove: uciToKeys(move.move_uci),
      movable: { color: undefined, dests: new Map() },
    });
    cgRef.current.setAutoShapes([]);
  };

  const handleShowHint = useCallback(() => {
    if (!cgRef.current) return;
    const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
    if (previewIdx !== null) {
      const chess = new Chess(initialFen);
      chessRef.current = chess;
      const turnColor = chess.turn() === "w" ? "white" : "black";
      setPreviewIdx(null);
      cgRef.current.set({
        fen: initialFen,
        turnColor,
        lastMove: lastLineMove ? uciToKeys(lastLineMove.move_uci) : undefined,
        movable: { color: turnColor, dests: computeDests(chess) },
      });
    }
    cgRef.current.setAutoShapes([
      { orig: expectedOrig, dest: expectedDest, brush: "green" },
    ]);
  }, [card.move_uci, initialFen, lastLineMove, previewIdx]);

  const handleRevealMove = () => {
    if (!cgRef.current) return;
    const chess = new Chess(initialFen);
    const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
    const promo = card.move_uci.length > 4 ? card.move_uci[4] : undefined;
    let moveObj;
    try {
      moveObj = chess.move({
        from: expectedOrig as Square,
        to: expectedDest as Square,
        promotion: promo,
      });
    } catch {
      return;
    }
    if (!moveObj) return;

    setPreviewIdx(null);
    setPlayedSan(moveObj.san);
    setStatus("revealed");
    cgRef.current.set({
      fen: chess.fen(),
      lastMove: [expectedOrig, expectedDest],
      movable: { color: undefined, dests: new Map() },
    });
    cgRef.current.setAutoShapes([
      { orig: expectedOrig, dest: expectedDest, brush: "green" },
    ]);
  };

  const handleRetry = () => {
    if (!cgRef.current) return;
    const chess = new Chess(initialFen);
    chessRef.current = chess;
    const turnColor = chess.turn() === "w" ? "white" : "black";
    setPreviewIdx(null);
    setStatus("prompt");
    setPlayedSan(null);
    cgRef.current.set({
      fen: initialFen,
      turnColor,
      lastMove: lastLineMove ? uciToKeys(lastLineMove.move_uci) : undefined,
      movable: {
        color: turnColor,
        dests: computeDests(chess),
      },
    });
    cgRef.current.setAutoShapes([]);
  };

  const handleQuickNext = useCallback(() => {
    if (submitting || status === "prompt") return;
    const defaultRating: 1 | 3 = status === "correct" ? 3 : 1;
    void onReview(card.node_id, defaultRating);
  }, [card.node_id, onReview, status, submitting]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (submitting || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }

      if (status === "prompt") {
        if (e.key === "h" || e.key === "H") {
          e.preventDefault();
          handleShowHint();
        } else if ((e.key === "s" || e.key === "S") && onSkip) {
          e.preventDefault();
          onSkip();
        }
        return;
      }

      if (e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        handleQuickNext();
      } else if (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "4") {
        e.preventDefault();
        void onReview(card.node_id, Number(e.key) as 1 | 2 | 3 | 4);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [card.node_id, handleQuickNext, handleShowHint, onReview, onSkip, status, submitting]);

  const whitePct = evalToWhitePercent(evalForWhite);

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          {card.eco_code && <span className="badge eco mono">{card.eco_code}</span>}
          <span style={{ fontWeight: 600, fontSize: "0.95rem", color: "var(--text)" }}>
            {card.opening_name ?? "Opening Repertoire"}
          </span>
        </div>
        <span className="badge">
          <span>{card.side === "white" ? "♔" : "♚"}</span>
          <span>Playing as {card.side === "white" ? "White" : "Black"}</span>
        </span>
      </div>

      <div className="board-stage">
        <div
          className={`eval-bar-track ${card.side === "black" ? "flipped" : ""}`}
          title={`Stockfish eval (White perspective): ${formatStockfishScore(evalForWhite)}`}
        >
          <div className="eval-bar-white" style={{ height: `${whitePct}%` }} />
          <div className="eval-bar-midline" />
        </div>
        <div ref={boardRef} className="board-frame" />
      </div>

      {lineMoves.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "4px",
            padding: "8px 11px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-inset)",
            border: "1px solid var(--border)",
            fontSize: "0.78rem",
          }}
        >
          <span style={{ color: "var(--muted)", marginRight: "4px", fontWeight: 600 }}>
            Line:
          </span>
          {lineMoves.map((move, idx) => {
            const ply = idx + 1;
            const moveNum = Math.ceil(ply / 2);
            const showNum = ply % 2 === 1;
            const isPreviewed = previewIdx === idx;
            return (
              <button
                key={`${move.node_id}-${idx}`}
                type="button"
                onClick={() => handlePreviewStep(idx)}
                className="mono"
                style={{
                  border: isPreviewed
                    ? "1px solid var(--accent)"
                    : "1px solid transparent",
                  borderRadius: "5px",
                  padding: "2px 5px",
                  background: isPreviewed
                    ? "var(--accent-soft)"
                    : idx === lineMoves.length - 1
                      ? "rgba(255,255,255,0.06)"
                      : "transparent",
                  color: move.is_user_move ? "var(--accent)" : "var(--text-soft)",
                  fontSize: "0.76rem",
                }}
                title="Click to inspect this position in the line"
              >
                {showNum ? `${moveNum}. ` : ""}
                {move.move_san}
              </button>
            );
          })}
          <span className="mono" style={{ color: "var(--good)", fontWeight: 700, marginLeft: "2px" }}>
            {lineMoves.length % 2 === 0
              ? `${Math.floor(lineMoves.length / 2) + 1}. ?`
              : `${Math.floor(lineMoves.length / 2) + 1}... ?`}
          </span>
          {previewIdx !== null && (
            <button
              type="button"
              className="btn-ghost accent"
              onClick={() => handlePreviewStep(null)}
              style={{ marginLeft: "auto", padding: "2px 8px", fontSize: "0.72rem" }}
            >
              Return to Drill
            </button>
          )}
        </div>
      )}

      <div className={`feedback-card ${status !== "prompt" ? status : ""}`}>
        {status === "prompt" && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
            }}
          >
            <span style={{ fontSize: "0.9rem", color: "var(--text-soft)" }}>
              Find the repertoire move on the board.
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              <button
                type="button"
                className="btn-ghost accent"
                onClick={handleShowHint}
                title="Highlight move (H)"
              >
                Hint
              </button>
              <button
                type="button"
                className="btn-ghost good"
                onClick={handleRevealMove}
              >
                Play Move
              </button>
              {onSkip && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={onSkip}
                  title="Skip card (S)"
                >
                  Skip →
                </button>
              )}
            </div>
          </div>
        )}

        {(status === "correct" || status === "revealed") && (
          <div style={{ display: "grid", gap: "8px" }}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <strong
                  style={{
                    color: status === "correct" ? "var(--good)" : "var(--accent)",
                    fontSize: "0.95rem",
                  }}
                >
                  {status === "correct" ? "Correct!" : "Repertoire move:"}
                </strong>
                <span className="badge mono" style={{ color: "var(--text)" }}>
                  {card.move_san}
                </span>
              </div>
              <button
                type="button"
                className="btn-primary"
                disabled={submitting}
                onClick={handleQuickNext}
                style={{ padding: "6px 12px", fontSize: "0.84rem" }}
              >
                Next Move → <span className="keycap" style={{ color: "var(--accent-ink)", background: "transparent", borderColor: "currentColor", opacity: 0.85 }}>↵</span>
              </button>
            </div>
            {card.theory_comment && (
              <p style={{ margin: 0, color: "var(--text-soft)", fontSize: "0.86rem", lineHeight: 1.5 }}>
                {card.theory_comment}
              </p>
            )}
          </div>
        )}

        {status === "incorrect" && (
          <div style={{ display: "grid", gap: "8px" }}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <span style={{ fontSize: "0.9rem" }}>
                <strong style={{ color: "var(--bad)" }}>Played {playedSan}.</strong>{" "}
                <span style={{ color: "var(--muted)" }}>Expected</span>{" "}
                <strong className="mono" style={{ color: "var(--good)" }}>
                  {card.move_san}
                </strong>
              </span>
              <div style={{ display: "flex", gap: "6px" }}>
                <button type="button" className="btn-ghost" onClick={handleRetry}>
                  Retry
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={submitting}
                  onClick={handleQuickNext}
                  style={{ padding: "6px 12px", fontSize: "0.84rem" }}
                >
                  Next Move →
                </button>
              </div>
            </div>
            {card.theory_comment && (
              <p style={{ margin: 0, color: "var(--text-soft)", fontSize: "0.86rem", lineHeight: 1.5 }}>
                {card.theory_comment}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="fsrs-grid">
        {[
          { rating: 1 as const, label: "Again", color: "var(--bad)", soft: "var(--bad-soft)" },
          { rating: 2 as const, label: "Hard", color: "var(--hard)", soft: "var(--hard-soft)" },
          { rating: 3 as const, label: "Good", color: "var(--good)", soft: "var(--good-soft)" },
          { rating: 4 as const, label: "Easy", color: "var(--info)", soft: "var(--info-soft)" },
        ].map((btn) => {
          const disabled = submitting || status === "prompt";
          return (
            <button
              key={btn.rating}
              type="button"
              className="fsrs-btn"
              disabled={disabled}
              onClick={() => onReview(card.node_id, btn.rating)}
              style={{
                borderColor: disabled ? "var(--border)" : btn.color,
                background: disabled ? "var(--bg-elevated)" : btn.soft,
              }}
            >
              <span>{btn.label}</span>
              <span className="keycap">{btn.rating}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
