"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, Square } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";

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
}

interface OpeningDrillBoardProps {
  card: DrillCard;
  onReview: (nodeId: string, rating: 1 | 2 | 3 | 4) => Promise<void>;
  onSkip?: () => void;
  submitting?: boolean;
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

export default function OpeningDrillBoard({
  card,
  onReview,
  onSkip,
  submitting = false,
}: OpeningDrillBoardProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);

  const [status, setStatus] = useState<"prompt" | "correct" | "incorrect" | "revealed">("prompt");
  const [playedSan, setPlayedSan] = useState<string | null>(null);

  const initialFen = useMemo(
    () => toFullFen(card.parent_normalized_fen),
    [card.parent_normalized_fen]
  );

  useEffect(() => {
    if (!boardRef.current) return;

    setStatus("prompt");
    setPlayedSan(null);

    const chess = new Chess(initialFen);
    const turnColor = chess.turn() === "w" ? "white" : "black";

    const cg = Chessground(boardRef.current, {
      fen: initialFen,
      orientation: card.side,
      turnColor,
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
          const moveObj = chess.move({
            from: orig as Square,
            to: dest as Square,
            promotion: "q",
          });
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
            fen: chess.fen(),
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
    };
  }, [card.node_id, card.move_uci, card.side, initialFen]);

  const handleShowHint = () => {
    if (!cgRef.current) return;
    const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
    cgRef.current.setAutoShapes([
      { orig: expectedOrig, dest: expectedDest, brush: "green" },
    ]);
  };

  const handleRevealMove = () => {
    if (!cgRef.current) return;
    const chess = new Chess(initialFen);
    const [expectedOrig, expectedDest] = uciToKeys(card.move_uci);
    const promo = card.move_uci.length > 4 ? card.move_uci[4] : undefined;
    const moveObj = chess.move({
      from: expectedOrig as Square,
      to: expectedDest as Square,
      promotion: promo,
    });
    if (!moveObj) return;

    setPlayedSan(moveObj.san);
    setStatus("revealed");
    cgRef.current.set({
      fen: chess.fen(),
      movable: { color: undefined, dests: new Map() },
    });
    cgRef.current.setAutoShapes([
      { orig: expectedOrig, dest: expectedDest, brush: "green" },
    ]);
  };

  const handleRetry = () => {
    if (!cgRef.current) return;
    const chess = new Chess(initialFen);
    const turnColor = chess.turn() === "w" ? "white" : "black";
    setStatus("prompt");
    setPlayedSan(null);
    cgRef.current.set({
      fen: initialFen,
      turnColor,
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
      if (status === "prompt" || submitting) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        handleQuickNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleQuickNext, status, submitting]);

  return (
    <div style={{ display: "grid", gap: "16px", maxWidth: "520px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: "0.9rem",
          color: "var(--muted)",
        }}
      >
        <span>
          {card.eco_code ? `${card.eco_code} · ` : ""}
          {card.opening_name ?? "Opening Repertoire"}
        </span>
        <span>Playing as {card.side}</span>
      </div>

      <div
        ref={boardRef}
        style={{
          width: "100%",
          aspectRatio: "1 / 1",
          borderRadius: "8px",
          overflow: "hidden",
          border: "1px solid var(--border)",
        }}
      />

      <div
        style={{
          padding: "12px 14px",
          borderRadius: "8px",
          background: "var(--panel)",
          border: "1px solid var(--border)",
          display: "grid",
          gap: "10px",
        }}
      >
        {status === "prompt" && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <span>Find the repertoire move on the board.</span>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                onClick={handleShowHint}
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: "var(--accent)",
                }}
              >
                Hint
              </button>
              <button
                type="button"
                onClick={handleRevealMove}
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--good)",
                  background: "transparent",
                  color: "var(--good)",
                }}
              >
                Play Move
              </button>
              {onSkip && (
                <button
                  type="button"
                  onClick={onSkip}
                  style={{
                    padding: "6px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--border)",
                    background: "transparent",
                    color: "var(--text)",
                  }}
                >
                  Skip →
                </button>
              )}
            </div>
          </div>
        )}

        {(status === "correct" || status === "revealed") && (
          <div style={{ display: "grid", gap: "8px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ color: "var(--good)" }}>
                {status === "correct" ? `Correct! ${card.move_san}` : `Repertoire move: ${card.move_san}`}
              </strong>
              <button
                type="button"
                disabled={submitting}
                onClick={handleQuickNext}
                style={{
                  padding: "6px 12px",
                  borderRadius: "6px",
                  border: "none",
                  background: "var(--accent)",
                  color: "#0f172a",
                  fontWeight: 700,
                }}
              >
                Next Move →
              </button>
            </div>
            {card.theory_comment && (
              <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.45 }}>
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
                justifyContent: "space-between",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span>
                <strong style={{ color: "var(--bad)" }}>Played {playedSan}.</strong>{" "}
                Expected <strong style={{ color: "var(--good)" }}>{card.move_san}</strong>
              </span>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  type="button"
                  onClick={handleRetry}
                  style={{
                    padding: "5px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--border)",
                    background: "transparent",
                    color: "var(--text)",
                  }}
                >
                  Retry
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleQuickNext}
                  style={{
                    padding: "5px 12px",
                    borderRadius: "6px",
                    border: "none",
                    background: "var(--accent)",
                    color: "#0f172a",
                    fontWeight: 700,
                  }}
                >
                  Next Move →
                </button>
              </div>
            </div>
            {card.theory_comment && (
              <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.45 }}>
                {card.theory_comment}
              </p>
            )}
          </div>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" }}>
        {[
          { rating: 1 as const, label: "Again", color: "var(--bad)" },
          { rating: 2 as const, label: "Hard", color: "var(--hard)" },
          { rating: 3 as const, label: "Good", color: "var(--good)" },
          { rating: 4 as const, label: "Easy", color: "var(--accent)" },
        ].map((btn) => (
          <button
            key={btn.rating}
            type="button"
            disabled={submitting || status === "prompt"}
            onClick={() => onReview(card.node_id, btn.rating)}
            style={{
              padding: "10px 8px",
              borderRadius: "8px",
              border: `1px solid ${btn.color}`,
              background: status === "prompt" ? "transparent" : "var(--panel)",
              color: status === "prompt" ? "var(--muted)" : "var(--text)",
              fontWeight: 600,
              opacity: submitting || status === "prompt" ? 0.55 : 1,
            }}
          >
            {btn.label}
          </button>
        ))}
      </div>
    </div>
  );
}
