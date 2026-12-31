"use client";

import { useEffect, useMemo, useState } from "react";
import { formatStockfishScore } from "@/lib/engines";
import {
  computeAccuracyFromWinLosses,
  detectMovePhase,
  type AnalyzedGameRecord,
  type AnalyzedMove,
  type GamePhase,
  type StudyFocusMode,
} from "@/lib/gameAnalysis";

interface GamesReportTableProps {
  analyzedGames: AnalyzedGameRecord[];
  focusMode: StudyFocusMode;
  onSelectGame?: (gameIndex: number) => void;
}

function getPerspectiveColor(game: AnalyzedGameRecord, focusMode: StudyFocusMode): "w" | "b" {
  if (focusMode.type === "color") return focusMode.color;
  if (focusMode.type === "player") {
    const target = focusMode.name.trim().toLowerCase();
    const white = (game.headers.White ?? "").trim().toLowerCase();
    const black = (game.headers.Black ?? "").trim().toLowerCase();
    if (black && black.includes(target) && !white.includes(target)) return "b";
    if (white && white.includes(target)) return "w";
  }
  return "w";
}

function getResultLabel(
  game: AnalyzedGameRecord,
  color: "w" | "b"
): { label: "Win" | "Draw" | "Loss" | "Unfinished"; tone: "good" | "bad" | "muted" } {
  const res = (game.headers.Result ?? "").trim();
  if (res === "1-0") return color === "w" ? { label: "Win", tone: "good" } : { label: "Loss", tone: "bad" };
  if (res === "0-1") return color === "b" ? { label: "Win", tone: "good" } : { label: "Loss", tone: "bad" };
  if (res === "1/2-1/2" || res === "1/2 - 1/2") return { label: "Draw", tone: "muted" };
  return { label: "Unfinished", tone: "muted" };
}

function formatMoveToken(move: AnalyzedMove): string {
  return move.color === "w" ? `${move.moveNum}.${move.san}` : `${move.moveNum}...${move.san}`;
}

function formatPvWithNumbers(move: AnalyzedMove, maxPlies = 16): string {
  const steps = move.bestPvSteps.slice(0, maxPlies);
  if (steps.length === 0) return "";
  const parts: string[] = [];
  let num = move.moveNum;
  let color: "w" | "b" = move.color;
  for (const step of steps) {
    if (color === "w") {
      parts.push(`${num}.${step.san}`);
      color = "b";
    } else {
      parts.push(`${num}...${step.san}`);
      color = "w";
      num += 1;
    }
  }
  return parts.join(" ");
}

function accuracyTier(acc: number): string {
  if (acc >= 90) return "excellent";
  if (acc >= 82) return "strong";
  if (acc >= 72) return "solid";
  if (acc >= 60) return "mixed";
  return "needs work";
}

function meanCpLoss(moves: AnalyzedMove[]): number {
  if (moves.length === 0) return 0;
  return Math.round(moves.reduce((sum, m) => sum + m.cpLoss, 0) / moves.length);
}

interface PhaseDiagnostic {
  glyph: string;
  tone: "good" | "warn" | "muted";
  phase: GamePhase;
  label: string;
  movesCount: number;
  accuracy: number | null;
  acpl: number;
  best: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  line: string;
  flaggedMoves: AnalyzedMove[];
}

function buildPhaseDiagnostic(
  phase: GamePhase,
  moves: AnalyzedMove[],
  allGameMoves: AnalyzedMove[]
): PhaseDiagnostic {
  const label = phase.charAt(0).toUpperCase() + phase.slice(1);
  if (moves.length === 0) {
    const lastPhase =
      allGameMoves.length > 0
        ? detectMovePhase(
            allGameMoves[allGameMoves.length - 1].fenBefore,
            allGameMoves[allGameMoves.length - 1].ply
          )
        : "opening";
    return {
      glyph: "·",
      tone: "muted",
      phase,
      label,
      movesCount: 0,
      accuracy: null,
      acpl: 0,
      best: 0,
      good: 0,
      inaccuracy: 0,
      mistake: 0,
      blunder: 0,
      line:
        phase === "endgame"
          ? `Endgame not reached — the game ended during the ${lastPhase}.`
          : `${label} not reached.`,
      flaggedMoves: [],
    };
  }

  const acc = computeAccuracyFromWinLosses(moves.map((m) => m.winLoss));
  const acpl = meanCpLoss(moves);
  const best = moves.filter((m) => m.classification === "best").length;
  const good = moves.filter((m) => m.classification === "good").length;
  const blunders = moves.filter((m) => m.classification === "blunder");
  const mistakes = moves.filter((m) => m.classification === "mistake");
  const inaccuracies = moves.filter((m) => m.classification === "inaccuracy");
  const serious = blunders.length + mistakes.length;
  const flaggedMoves = [...blunders, ...mistakes, ...inaccuracies].sort((a, b) => a.ply - b.ply);

  if (serious === 0 && acc >= 80) {
    const desc =
      phase === "opening"
        ? "handled the opening accurately"
        : phase === "middlegame"
          ? "calculation held up under pressure"
          : "converted and defended the endgame reliably";
    return {
      glyph: "✓",
      tone: "good",
      phase,
      label,
      movesCount: moves.length,
      accuracy: acc,
      acpl,
      best,
      good,
      inaccuracy: inaccuracies.length,
      mistake: 0,
      blunder: 0,
      line: `${acc.toFixed(1)}% accuracy (${acpl} cp avg loss across ${moves.length} moves) — ${desc}.`,
      flaggedMoves,
    };
  }

  const errorParts: string[] = [];
  if (blunders.length > 0) errorParts.push(`${blunders.length} blunder${blunders.length === 1 ? "" : "s"}`);
  if (mistakes.length > 0) errorParts.push(`${mistakes.length} mistake${mistakes.length === 1 ? "" : "s"}`);
  if (inaccuracies.length > 0) errorParts.push(`${inaccuracies.length} inaccurac${inaccuracies.length === 1 ? "y" : "ies"}`);

  return {
    glyph: "!",
    tone: "warn",
    phase,
    label,
    movesCount: moves.length,
    accuracy: acc,
    acpl,
    best,
    good,
    inaccuracy: inaccuracies.length,
    mistake: mistakes.length,
    blunder: blunders.length,
    line: `${acc.toFixed(1)}% accuracy (${acpl} cp avg loss across ${moves.length} moves) — ${errorParts.join(", ") || "accuracy slipped"}.`,
    flaggedMoves,
  };
}

function EvalSparkline({ moves }: { moves: AnalyzedMove[] }) {
  if (moves.length === 0) {
    return <span style={{ color: "var(--muted)", fontSize: "0.72rem" }}>—</span>;
  }
  const w = 96;
  const h = 26;
  const points = moves.map((m, i) => {
    const x = moves.length === 1 ? w / 2 : (i / (moves.length - 1)) * w;
    const pct = Math.max(0, Math.min(100, m.winPctAfter));
    const y = h - (pct / 100) * h;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPoints = `0,${h} ${points.join(" ")} ${w},${h}`;

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      style={{ display: "block", borderRadius: "4px", background: "var(--bg-inset)", border: "1px solid var(--border)" }}
      aria-label="Evaluation graph"
    >
      <line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke="var(--border)" strokeDasharray="2 2" strokeWidth={1} />
      <polygon points={areaPoints} fill="var(--accent-soft)" />
      <polyline points={points.join(" ")} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
    </svg>
  );
}

function downloadGamePgn(game: AnalyzedGameRecord) {
  const blob = new Blob([game.pgn], { type: "application/x-chess-pgn;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeName = (game.title || `game-${game.index + 1}`).replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48);
  a.download = `${safeName}.pgn`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function classificationColor(cls: string): string {
  if (cls === "blunder") return "var(--bad)";
  if (cls === "mistake") return "var(--warn)";
  if (cls === "inaccuracy") return "var(--accent-strong)";
  if (cls === "best") return "var(--good)";
  return "var(--muted)";
}

const TABLE_GRID_COLS =
  "92px minmax(120px, 1.2fr) 68px minmax(120px, 1.2fr) minmax(110px, 1fr) 74px 104px 66px";

export default function GamesReportTable({
  analyzedGames,
  focusMode,
  onSelectGame,
}: GamesReportTableProps) {
  const [expandedIndices, setExpandedIndices] = useState<Set<number>>(() =>
    analyzedGames.length > 0 ? new Set([analyzedGames[0].index]) : new Set()
  );

  const gamesKey = analyzedGames.map((g) => `${g.index}:${g.title}`).join("|");
  useEffect(() => {
    setExpandedIndices(analyzedGames.length > 0 ? new Set([analyzedGames[0].index]) : new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gamesKey]);

  const toggleExpanded = (idx: number) => {
    setExpandedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const rows = useMemo(() => {
    return analyzedGames.map((game) => {
      const color = getPerspectiveColor(game, focusMode);
      const oppColor: "w" | "b" = color === "w" ? "b" : "w";
      const myName = color === "w" ? game.headers.White || "White" : game.headers.Black || "Black";
      const opponent = color === "w" ? game.headers.Black || "Unknown" : game.headers.White || "Unknown";
      const myElo = color === "w" ? game.headers.WhiteElo : game.headers.BlackElo;
      const oppElo = color === "w" ? game.headers.BlackElo : game.headers.WhiteElo;
      const result = getResultLabel(game, color);
      const opening = game.headers.Opening || game.headers.ECO || "Unknown Opening";
      const eco = game.headers.ECO || null;
      const date = game.headers.Date || "—";
      const timeControl = game.headers.TimeControl || null;
      const eventName = game.headers.Event || null;
      const accuracy = color === "w" ? game.summary.whiteAccuracy : game.summary.blackAccuracy;
      const oppAccuracy = color === "w" ? game.summary.blackAccuracy : game.summary.whiteAccuracy;
      const acpl = color === "w" ? game.summary.whiteAcpl : game.summary.blackAcpl;
      const oppAcpl = color === "w" ? game.summary.blackAcpl : game.summary.whiteAcpl;
      const counts = game.summary.counts[color];
      const oppCounts = game.summary.counts[oppColor];
      const myMoves = game.moves.filter((m) => m.color === color);
      const oppMoves = game.moves.filter((m) => m.color === oppColor);

      // Only treat a move as a genuine "book deviation" if at least one earlier move
      // in this game matched the repertoire (prevents misleading "You left ... with 1.e4").
      const anyInBook = game.moves.some((m) => m.inBook);
      const rawDev =
        game.summary.firstDeviationPly != null
          ? game.moves.find((m) => m.ply === game.summary.firstDeviationPly) ?? null
          : myMoves.find((m) => !m.inBook) ?? null;
      const deviationMove =
        anyInBook || (rawDev && rawDev.bookDeviation != null) ? rawDev : null;
      const hasMatchedBook = anyInBook || Boolean(deviationMove?.bookDeviation);

      const openingMoves = myMoves.filter((m) => detectMovePhase(m.fenBefore, m.ply) === "opening");
      const middleMoves = myMoves.filter((m) => detectMovePhase(m.fenBefore, m.ply) === "middlegame");
      const endgameMoves = myMoves.filter((m) => detectMovePhase(m.fenBefore, m.ply) === "endgame");

      const phaseDiagnostics = [
        buildPhaseDiagnostic("opening", openingMoves, game.moves),
        buildPhaseDiagnostic("middlegame", middleMoves, game.moves),
        buildPhaseDiagnostic("endgame", endgameMoves, game.moves),
      ];

      const allFlaggedMoves = myMoves.filter(
        (m) => m.classification === "blunder" || m.classification === "mistake" || m.classification === "inaccuracy"
      );

      const worstMove =
        myMoves.length > 0
          ? [...myMoves].sort((a, b) => b.winLoss - a.winLoss || b.cpLoss - a.cpLoss)[0]
          : null;

      const oppWorstMove =
        oppMoves.length > 0
          ? [...oppMoves].sort((a, b) => b.winLoss - a.winLoss || b.cpLoss - a.cpLoss)[0]
          : null;

      const totalFullMoves = Math.ceil(game.moves.length / 2);
      const bestPhase = [...phaseDiagnostics]
        .filter((p) => p.accuracy != null)
        .sort((a, b) => (b.accuracy ?? 0) - (a.accuracy ?? 0))[0];

      // Distinct, evidence-backed strengths (not copy-pasting the By phase text)
      const strengths: string[] = [];
      if (bestPhase && (bestPhase.accuracy ?? 0) >= 85) {
        strengths.push(
          `Strongest phase: ${bestPhase.label} (${bestPhase.accuracy!.toFixed(1)}% accuracy, ${bestPhase.acpl} cp avg loss across ${bestPhase.movesCount} moves).`
        );
      }
      if (counts.blunder === 0 && myMoves.length > 0) {
        strengths.push(
          `Zero blunders across all ${myMoves.length} moves — kept tactical safety high.`
        );
      }
      if (counts.best > 0 && myMoves.length > 0) {
        const bestPct = Math.round((counts.best / myMoves.length) * 100);
        strengths.push(
          `Played Stockfish's #1 move ${counts.best} times (${bestPct}% of your moves).`
        );
      }
      if (accuracy > oppAccuracy + 2) {
        strengths.push(
          `Outplayed your opponent in accuracy by +${(accuracy - oppAccuracy).toFixed(1)}% (${accuracy.toFixed(1)}% vs ${oppAccuracy.toFixed(1)}%).`
        );
      }

      // Actionable improvement notes
      const improvements: string[] = [];
      if (worstMove && worstMove.winLoss >= 4) {
        improvements.push(
          `Biggest turning point: ${formatMoveToken(worstMove)} (${worstMove.classification}, −${worstMove.winLoss.toFixed(1)}% win prob / ${worstMove.cpLoss} cp loss). Stockfish preferred ${worstMove.bestMoveSan ?? "another reply"}.`
        );
      }
      const weakestPhase = [...phaseDiagnostics]
        .filter((p) => p.accuracy != null && (p.accuracy < 88 || p.blunder + p.mistake > 0))
        .sort((a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100))[0];
      if (weakestPhase) {
        improvements.push(
          `Focus area: ${weakestPhase.label} (${weakestPhase.accuracy!.toFixed(1)}% accuracy, ${weakestPhase.acpl} cp avg loss). Review the flagged moves below.`
        );
      }
      if (oppCounts.blunder + oppCounts.mistake > 0 && oppWorstMove && oppWorstMove.winLoss >= 6) {
        improvements.push(
          `Opponent's biggest miss was ${formatMoveToken(oppWorstMove)} (−${oppWorstMove.winLoss.toFixed(1)}% win prob). Check whether you converted the resulting advantage.`
        );
      }
      if (improvements.length === 0) {
        improvements.push(
          `Very clean game — review any minor inaccuracies below to push closer to master-level precision.`
        );
      }

      const tier = accuracyTier(accuracy);
      const anySerious = counts.blunder + counts.mistake > 0;
      const consistency = anySerious
        ? "Strong stretches interrupted by a few critical errors."
        : "A consistent performance across all phases played.";

      return {
        game,
        color,
        myName,
        opponent,
        myElo,
        oppElo,
        result,
        opening,
        eco,
        date,
        timeControl,
        eventName,
        accuracy,
        oppAccuracy,
        acpl,
        oppAcpl,
        counts,
        myMoves,
        totalFullMoves,
        hasMatchedBook,
        deviationMove,
        phaseDiagnostics,
        allFlaggedMoves,
        worstMove,
        strengths,
        improvements,
        tier,
        consistency,
      };
    });
  }, [analyzedGames, focusMode]);

  if (rows.length === 0) return null;

  return (
    <section className="surface-card" style={{ display: "grid", gap: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <h3 style={{ margin: 0, fontSize: "0.98rem" }}>📈 GAMES</h3>
          <span className="badge mono" style={{ fontSize: "0.7rem" }}>
            {rows.length} {rows.length === 1 ? "game" : "games"}
          </span>
        </div>
        <span style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
          Click a row or 🩺 to expand the full individual game report
        </span>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", minWidth: "780px", borderCollapse: "collapse", fontSize: "0.82rem" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--muted)", textAlign: "left", fontSize: "0.72rem", letterSpacing: "0.04em" }}>
              <th colSpan={8} style={{ padding: 0 }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: TABLE_GRID_COLS,
                    alignItems: "center",
                    gap: "6px",
                    padding: "6px 8px",
                    fontWeight: 600,
                  }}
                >
                  <span>DATE</span>
                  <span>OPPONENT</span>
                  <span>RESULT</span>
                  <span>OPENING</span>
                  <span>THEORY</span>
                  <span>ACCURACY</span>
                  <span>EVAL GRAPH</span>
                  <span />
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const expanded = expandedIndices.has(row.game.index);
              const devMove = row.deviationMove;
              const devVerdict = devMove
                ? devMove.classification === "best" || devMove.classification === "good"
                  ? "engine-approved despite being out of book"
                  : `flagged as ${devMove.classification} (${devMove.cpLoss} cp loss)`
                : "";
              const pvFormatted = devMove ? formatPvWithNumbers(devMove, 16) : "";
              const openingSlice = row.game.moves.slice(0, 12);
              const openingPlayedLine = openingSlice
                .map((m) => (m.color === "w" ? `${m.moveNum}.${m.san}` : `${m.san}`))
                .join(" ");
              const openingEndEval =
                openingSlice.length > 0
                  ? formatStockfishScore(openingSlice[openingSlice.length - 1].evalAfterWhite)
                  : null;

              return (
                <tr key={`wrap-${row.game.index}`} style={{ borderBottom: "1px solid var(--border)" }}>
                  <td colSpan={8} style={{ padding: 0 }}>
                    <div
                      onClick={() => toggleExpanded(row.game.index)}
                      style={{
                        display: "grid",
                        gridTemplateColumns: TABLE_GRID_COLS,
                        alignItems: "center",
                        gap: "6px",
                        padding: "9px 8px",
                        cursor: "pointer",
                        background: expanded ? "var(--bg-inset)" : "transparent",
                      }}
                    >
                      <span className="mono" style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                        {row.date}
                      </span>
                      <span style={{ fontWeight: 600 }}>
                        <span style={{ marginRight: "5px" }} title={row.color === "w" ? "Playing White" : "Playing Black"}>
                          {row.color === "w" ? "♔" : "♚"}
                        </span>
                        {row.opponent}
                      </span>
                      <span>
                        <span
                          className="badge mono"
                          style={{
                            fontSize: "0.72rem",
                            color:
                              row.result.tone === "good"
                                ? "var(--good)"
                                : row.result.tone === "bad"
                                  ? "var(--bad)"
                                  : "var(--muted)",
                          }}
                        >
                          {row.result.label}
                        </span>
                      </span>
                      <span style={{ color: "var(--text-soft)" }}>{row.opening}</span>
                      <span className="mono" style={{ fontSize: "0.76rem", color: devMove ? "var(--text)" : row.hasMatchedBook ? "var(--good)" : "var(--muted)" }}>
                        {devMove
                          ? `You left: ${formatMoveToken(devMove)}`
                          : row.hasMatchedBook
                            ? "In book"
                            : "No book loaded"}
                      </span>
                      <span className="mono" style={{ fontWeight: 700 }}>
                        {row.accuracy.toFixed(1)}%
                      </span>
                      <div>
                        <EvalSparkline moves={row.game.moves} />
                      </div>
                      <div style={{ display: "flex", gap: "4px", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ padding: "2px 6px", fontSize: "0.78rem" }}
                          title="Download game PGN"
                          onClick={(e) => {
                            e.stopPropagation();
                            downloadGamePgn(row.game);
                          }}
                        >
                          ⬇
                        </button>
                        <button
                          type="button"
                          className={`btn-ghost ${expanded ? "accent" : ""}`}
                          style={{ padding: "2px 6px", fontSize: "0.78rem" }}
                          title={expanded ? "Collapse report" : "Expand game report"}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpanded(row.game.index);
                          }}
                        >
                          🩺
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div
                        style={{
                          padding: "16px",
                          display: "grid",
                          gap: "14px",
                          borderTop: "1px solid var(--border)",
                          background: "var(--bg-elevated)",
                        }}
                      >
                        {/* Header & Overall Narrative */}
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px", flexWrap: "wrap" }}>
                          <div style={{ display: "grid", gap: "4px" }}>
                            <p style={{ margin: 0, fontSize: "0.88rem", lineHeight: 1.5 }}>
                              <strong>Overall:</strong> {row.result.label} as {row.color === "w" ? "White" : "Black"} against{" "}
                              <strong>{row.opponent}</strong>
                              {row.oppElo ? <span className="mono"> ({row.oppElo})</span> : null}, {row.opening}
                              {row.eco ? <span className="mono"> [{row.eco}]</span> : null}.{" "}
                              <span className="mono"><strong>{row.accuracy.toFixed(1)}%</strong></span> accuracy ({row.tier}). {row.consistency}
                            </p>
                            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", fontSize: "0.72rem", color: "var(--muted)" }}>
                              {row.eventName && <span>Event: {row.eventName}</span>}
                              {row.timeControl && <span>· TC: <span className="mono">{row.timeControl}</span></span>}
                              <span>· Length: <span className="mono">{row.totalFullMoves} moves ({row.game.moves.length} plies)</span></span>
                              {row.myElo && <span>· Your Rating: <span className="mono">{row.myElo}</span></span>}
                            </div>
                          </div>
                          {onSelectGame && (
                            <button
                              type="button"
                              className="btn-ghost accent"
                              style={{ padding: "5px 11px", fontSize: "0.76rem", flexShrink: 0 }}
                              onClick={() => onSelectGame(row.game.index)}
                            >
                              Open Move Review →
                            </button>
                          )}
                        </div>

                        {/* Compact Game KPIs */}
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                            gap: "8px",
                          }}
                        >
                          <div className="engine-subcard" style={{ gap: "2px", padding: "8px 10px" }}>
                            <span style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Accuracy (You vs Opp)</span>
                            <span className="mono" style={{ fontSize: "0.96rem", fontWeight: 700 }}>
                              {row.accuracy.toFixed(1)}% <span style={{ color: "var(--muted)", fontWeight: 400, fontSize: "0.78rem" }}>vs {row.oppAccuracy.toFixed(1)}%</span>
                            </span>
                          </div>
                          <div className="engine-subcard" style={{ gap: "2px", padding: "8px 10px" }}>
                            <span style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Avg CP Loss (You vs Opp)</span>
                            <span className="mono" style={{ fontSize: "0.96rem", fontWeight: 700 }}>
                              {row.acpl} cp <span style={{ color: "var(--muted)", fontWeight: 400, fontSize: "0.78rem" }}>vs {row.oppAcpl} cp</span>
                            </span>
                          </div>
                          <div className="engine-subcard" style={{ gap: "2px", padding: "8px 10px" }}>
                            <span style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Move Quality Counts</span>
                            <span className="mono" style={{ fontSize: "0.78rem", fontWeight: 600 }}>
                              <span style={{ color: "var(--good)" }}>{row.counts.best}B</span> ·{" "}
                              {row.counts.good}G ·{" "}
                              <span style={{ color: "var(--accent-strong)" }}>{row.counts.inaccuracy}I</span> ·{" "}
                              <span style={{ color: "var(--warn)" }}>{row.counts.mistake}M</span> ·{" "}
                              <span style={{ color: "var(--bad)" }}>{row.counts.blunder}??</span>
                            </span>
                          </div>
                          <div className="engine-subcard" style={{ gap: "2px", padding: "8px 10px" }}>
                            <span style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Largest Swing</span>
                            <span className="mono" style={{ fontSize: "0.86rem", fontWeight: 700 }}>
                              {row.worstMove
                                ? `${formatMoveToken(row.worstMove)} (−${row.worstMove.winLoss.toFixed(1)}%)`
                                : "—"}
                            </span>
                          </div>
                        </div>

                        {/* Opening theory & Stockfish line */}
                        <div className="engine-subcard" style={{ gap: "6px", padding: "10px 12px" }}>
                          <strong style={{ fontSize: "0.84rem" }}>Opening theory &amp; Stockfish line</strong>
                          {devMove ? (
                            <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "3px", fontSize: "0.82rem", lineHeight: 1.5 }}>
                              <li>
                                You left your reference repertoire line for <strong>{row.opening}</strong> with{" "}
                                <strong className="mono">{formatMoveToken(devMove)}</strong>.
                                {devMove.bookDeviation?.expectedSans?.length ? (
                                  <>
                                    {" "}Expected in book:{" "}
                                    <strong className="mono">{devMove.bookDeviation.expectedSans.join(", ")}</strong>.
                                  </>
                                ) : null}
                              </li>
                              <li>
                                Stockfish measured a <span className="mono"><strong>{devMove.winLoss.toFixed(1)}</strong></span>-point win-probability loss ({devMove.cpLoss} cp) for that move: {devVerdict}.
                              </li>
                              <li>
                                Eval change:{" "}
                                <span className="mono">
                                  {formatStockfishScore(devMove.evalBeforeWhite)} → {formatStockfishScore(devMove.evalAfterWhite)}
                                </span>
                                {devMove.bestMoveSan && devMove.bestMoveSan !== devMove.san ? (
                                  <>
                                    {" "}· Stockfish 19 (d{devMove.evalBeforeWhite.depth || 16}) preferred:{" "}
                                    <strong className="mono">{devMove.bestMoveSan}</strong>
                                  </>
                                ) : (
                                  " · Matches Stockfish's top choice."
                                )}
                              </li>
                              {pvFormatted && (
                                <li>
                                  Model continuation (up to 8 full moves):{" "}
                                  <span className="mono" style={{ fontSize: "0.78rem" }}>{pvFormatted}</span>
                                </li>
                              )}
                              <li style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
                                Your book status is sequence-based and may miss transpositions; &ldquo;out of book&rdquo; does not by itself mean &ldquo;bad.&rdquo;
                              </li>
                            </ul>
                          ) : row.hasMatchedBook ? (
                            <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--good)" }}>
                              Stayed within your matched repertoire line through the opening ({row.opening}).
                            </p>
                          ) : (
                            <div style={{ display: "grid", gap: "4px", fontSize: "0.82rem", lineHeight: 1.5 }}>
                              <p style={{ margin: 0, color: "var(--muted)" }}>
                                No saved repertoire in your account matched <strong>{row.opening}</strong>, so opening-book deviation checks were skipped. (Import a repertoire PGN for this opening to track exact departures from your lines.)
                              </p>
                              {openingPlayedLine && (
                                <div>
                                  Moves played:{" "}
                                  <span className="mono" style={{ fontSize: "0.78rem" }}>
                                    {openingPlayedLine}
                                  </span>
                                  {openingEndEval ? (
                                    <span className="mono" style={{ color: "var(--muted)", fontSize: "0.76rem" }}>
                                      {" "} (eval after move {openingSlice[openingSlice.length - 1].moveNum}: {openingEndEval})
                                    </span>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* By phase (with full counts & ACPL) */}
                        <div style={{ display: "grid", gap: "6px" }}>
                          <strong style={{ fontSize: "0.84rem" }}>By phase</strong>
                          <div style={{ display: "grid", gap: "6px" }}>
                            {row.phaseDiagnostics.map((pd) => (
                              <div
                                key={pd.label}
                                style={{
                                  padding: "7px 10px",
                                  borderRadius: "8px",
                                  background: "var(--bg-inset)",
                                  border: "1px solid var(--border)",
                                  fontSize: "0.82rem",
                                  display: "grid",
                                  gap: "3px",
                                }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                                  <div>
                                    <span
                                      style={{
                                        fontWeight: 700,
                                        marginRight: "6px",
                                        color:
                                          pd.tone === "good"
                                            ? "var(--good)"
                                            : pd.tone === "warn"
                                              ? "var(--warn)"
                                              : "var(--muted)",
                                      }}
                                    >
                                      {pd.glyph}
                                    </span>
                                    <strong>{pd.label}</strong> — {pd.line}
                                  </div>
                                  {pd.movesCount > 0 && (
                                    <span className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                                      {pd.best}B · {pd.good}G · {pd.inaccuracy}I · {pd.mistake}M · {pd.blunder}??
                                    </span>
                                  )}
                                </div>
                                {pd.flaggedMoves.length > 0 && (
                                  <div style={{ fontSize: "0.76rem", color: "var(--muted)", paddingLeft: "18px" }}>
                                    Flagged:{" "}
                                    {pd.flaggedMoves
                                      .map(
                                        (m) =>
                                          `${formatMoveToken(m)} (${m.classification}, −${m.winLoss.toFixed(1)}% / ${m.cpLoss} cp${m.bestMoveSan && m.bestMoveSan !== m.san ? `, best ${m.bestMoveSan}` : ""})`
                                      )
                                      .join(" · ")}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* All Flagged Moves Table */}
                        {row.allFlaggedMoves.length > 0 && (
                          <div style={{ display: "grid", gap: "6px" }}>
                            <strong style={{ fontSize: "0.84rem" }}>
                              Every Flagged Move ({row.allFlaggedMoves.length})
                            </strong>
                            <div style={{ overflowX: "auto" }}>
                              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem" }}>
                                <thead>
                                  <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--muted)", textAlign: "left", fontSize: "0.7rem" }}>
                                    <th style={{ padding: "5px 6px" }}>Move</th>
                                    <th style={{ padding: "5px 6px" }}>Phase</th>
                                    <th style={{ padding: "5px 6px" }}>Type</th>
                                    <th style={{ padding: "5px 6px" }}>Best</th>
                                    <th style={{ padding: "5px 6px" }}>Eval</th>
                                    <th style={{ padding: "5px 6px" }}>Loss</th>
                                    <th style={{ padding: "5px 6px" }}>Engine Line</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {row.allFlaggedMoves.map((m) => (
                                    <tr key={m.ply} style={{ borderBottom: "1px solid var(--border)" }}>
                                      <td className="mono" style={{ padding: "5px 6px", fontWeight: 700 }}>
                                        {formatMoveToken(m)}
                                      </td>
                                      <td style={{ padding: "5px 6px", color: "var(--muted)", textTransform: "capitalize" }}>
                                        {detectMovePhase(m.fenBefore, m.ply)}
                                      </td>
                                      <td style={{ padding: "5px 6px", fontWeight: 600, color: classificationColor(m.classification), textTransform: "capitalize" }}>
                                        {m.classification}
                                      </td>
                                      <td className="mono" style={{ padding: "5px 6px", color: "var(--good)", fontWeight: 600 }}>
                                        {m.bestMoveSan ?? "—"}
                                      </td>
                                      <td className="mono" style={{ padding: "5px 6px" }}>
                                        {formatStockfishScore(m.evalBeforeWhite)} → {formatStockfishScore(m.evalAfterWhite)}
                                      </td>
                                      <td className="mono" style={{ padding: "5px 6px" }}>
                                        −{m.winLoss.toFixed(1)}% ({m.cpLoss} cp)
                                      </td>
                                      <td className="mono" style={{ padding: "5px 6px", fontSize: "0.72rem", color: "var(--muted)" }}>
                                        {formatPvWithNumbers(m, 8) || "—"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {/* Strengths & Areas to Improve side-by-side */}
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                            gap: "10px",
                          }}
                        >
                          <div className="engine-subcard" style={{ gap: "5px", padding: "10px 12px" }}>
                            <strong style={{ fontSize: "0.84rem", color: "var(--good)" }}>Strengths</strong>
                            <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "3px", fontSize: "0.8rem", lineHeight: 1.45 }}>
                              {row.strengths.length > 0 ? (
                                row.strengths.map((s, idx) => <li key={idx}>{s}</li>)
                              ) : (
                                <li style={{ color: "var(--muted)" }}>Solid fighting spirit — focus on eliminating single-move swings.</li>
                              )}
                            </ul>
                          </div>

                          <div className="engine-subcard" style={{ gap: "5px", padding: "10px 12px" }}>
                            <strong style={{ fontSize: "0.84rem", color: "var(--warn)" }}>Areas to Improve</strong>
                            <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "3px", fontSize: "0.8rem", lineHeight: 1.45 }}>
                              {row.improvements.map((item, idx) => <li key={idx}>{item}</li>)}
                            </ul>
                          </div>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
