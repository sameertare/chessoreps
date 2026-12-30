"use client";

import { useEffect, useRef } from "react";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";

interface MiniBoardProps {
  fen: string;
  orientation: "white" | "black";
  playedMoveUci?: string | null;
  bestMoveUci?: string | null;
  showSolutionArrows?: boolean;
  size?: number;
}

function uciToKeys(uci: string): [Key, Key] {
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

export default function MiniBoard({
  fen,
  orientation,
  playedMoveUci = null,
  bestMoveUci = null,
  showSolutionArrows = false,
  size = 220,
}: MiniBoardProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const shapes: DrawShape[] = [];
    if (showSolutionArrows) {
      if (playedMoveUci && playedMoveUci.length >= 4) {
        const [orig, dest] = uciToKeys(playedMoveUci);
        shapes.push({ orig, dest, brush: "red" });
      }
      if (bestMoveUci && bestMoveUci.length >= 4) {
        const [orig, dest] = uciToKeys(bestMoveUci);
        shapes.push({ orig, dest, brush: "green" });
      }
    }

    if (!cgRef.current) {
      cgRef.current = Chessground(hostRef.current, {
        fen,
        orientation,
        viewOnly: true,
        coordinates: true,
        drawable: {
          enabled: false,
          visible: true,
          autoShapes: shapes,
        },
      });
    } else {
      cgRef.current.set({ fen, orientation, viewOnly: true });
      cgRef.current.setAutoShapes(shapes);
    }
  }, [fen, orientation, playedMoveUci, bestMoveUci, showSolutionArrows]);

  useEffect(() => {
    return () => {
      cgRef.current?.destroy();
      cgRef.current = null;
    };
  }, []);

  return (
    <div
      className="board-frame"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        minWidth: `${size}px`,
        maxWidth: `${size}px`,
        flexShrink: 0,
      }}
    >
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
