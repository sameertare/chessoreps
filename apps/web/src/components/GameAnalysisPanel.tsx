"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { apiFetch } from "@/lib/api";
import {
  cleanCastlingFen,
  eloToBucketIndex,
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
import {
  buildAnalysisMarkdownReport,
  buildExecutiveSummary,
  buildTrainingStudyPgn,
  classifyMoveFromWinLoss,
  computeMoveCpLoss,
  evalToWhiteWinPercent,
  parseMultiGamePgn,
  summarizeAnalyzedGame,
  summarizeStudyAnalysis,
  uciPvToSanSteps,
  type AnalyzedGameRecord,
  type AnalyzedMove,
  type MoveClassification,
  type ParsedMultiGameItem,
  type PhaseMoment,
  type StudyFocusMode,
} from "@/lib/gameAnalysis";
import type { RepertoireTreeNode } from "@/components/RepertoireTreePanel";
import type { CustomSparPosition } from "@/components/MaiaSparBoard";
import MiniBoard from "@/components/MiniBoard";
import GamesReportTable from "@/components/GamesReportTable";
import {
  classifyThinkingError,
  recordThinkingError,
} from "@/lib/thinkingPatterns";

interface GameAnalysisPanelProps {
  selectedRepId: string | null;
  selectedRepTitle: string | null;
  selectedRepSide: "white" | "black";
  treeNodes: RepertoireTreeNode[];
  onRepertoireUpdated?: () => Promise<void> | void;
  externalPgn?: { id: number; pgn: string } | null;
  onSparPosition?: (pos: CustomSparPosition) => void;
  isActiveTab?: boolean;
}

interface PositionCoachingResponse {
  cached: boolean;
  model_version: string;
  coaching: {
    summary: string;
    strategic_ideas: string[];
    human_trap_analysis: string | null;
    pawn_structure: string;
    source?: string;
  };
  similar_positions: Array<{
    node_id: string;
    repertoire_title: string;
    move_san: string;
    opening_name: string | null;
    eco_code: string | null;
    similarity: number;
  }>;
}

const CLASS_BADGE: Record<
  MoveClassification,
  { symbol: string; label: string; color: string }
> = {
  best: { symbol: "★", label: "Best", color: "var(--good)" },
  good: { symbol: "✓", label: "Good", color: "var(--text-soft)" },
  inaccuracy: { symbol: "?!", label: "Inaccuracy", color: "var(--warn)" },
  mistake: { symbol: "?", label: "Mistake", color: "var(--hard)" },
  blunder: { symbol: "??", label: "Blunder", color: "var(--bad)" },
};

const START_FEN_PREFIX = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

function uciToKeys(uci: string): [Key, Key] {
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

function terminalEvalForWhite(fen: string): StockfishEval | null {
  try {
    const chess = new Chess(fen);
    if (!chess.isGameOver()) return null;
    if (chess.isCheckmate()) {
      const winnerIsWhite = chess.turn() === "b";
      return {
        depth: 0,
        scoreType: "mate",
        scoreValue: winnerIsWhite ? 1 : -1,
        bestMoveUci: null,
        pv: [],
      };
    }
    return {
      depth: 0,
      scoreType: "cp",
      scoreValue: 0,
      bestMoveUci: null,
      pv: [],
    };
  } catch {
    return null;
  }
}

export default function GameAnalysisPanel({
  selectedRepId,
  selectedRepTitle,
  selectedRepSide,
  treeNodes,
  onRepertoireUpdated,
  externalPgn = null,
  onSparPosition,
  isActiveTab = true,
}: GameAnalysisPanelProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const cgContainerRef = useRef<HTMLDivElement | null>(null);
  const sfWorkerRef = useRef<Worker | null>(null);
  const maiaWorkerRef = useRef<Worker | null>(null);
  const pendingEvalRef = useRef<{ fen: string; resolve: (ev: StockfishEval) => void; cancel: () => void } | null>(null);
  const runIdRef = useRef(0);

  const [engineStatus, setEngineStatus] = useState<EngineStatus>({
    stockfish: "idle",
    maia: "idle",
  });
  const [elo, setElo] = useState<MaiaEloBucket>(1500);

  const [pgnText, setPgnText] = useState<string>("");
  const [depth, setDepth] = useState<number>(10);
  const [orientation, setOrientation] = useState<"white" | "black">(selectedRepSide);
  const [showPgnEditor, setShowPgnEditor] = useState<boolean>(true);
  const [reportTab, setReportTab] = useState<"guided" | "overview" | "phases" | "training" | "board">("guided");
  const [guidedNotes, setGuidedNotes] = useState<Record<string, string>>({});
  const [guidedRevealed, setGuidedRevealed] = useState<Record<string, boolean>>({});
  const [coachProvider, setCoachProvider] = useState<"auto" | "gemini" | "openai" | "neuro-symbolic">("auto");
  const [guidedFeedback, setGuidedFeedback] = useState<
    Record<
      string,
      {
        source: string;
        acknowledgement: string;
        what_went_wrong: string;
        thinking_fix: string;
        takeaway_drill: string;
      }
    >
  >({});
  const [guidedLoading, setGuidedLoading] = useState<Record<string, boolean>>({});
  const [guidedError, setGuidedError] = useState<Record<string, string>>({});
  const [guidedFollowUp, setGuidedFollowUp] = useState<Record<string, string>>({});
  const [guidedChatHistory, setGuidedChatHistory] = useState<
    Record<string, Array<{ role: "user" | "coach"; text: string; source?: string }>>
  >({});

  const askGuidedCoach = useCallback(
    async (cardKey: string, m: PhaseMoment, followUpQuestion?: string) => {
      const fq = followUpQuestion?.trim() || "";
      setGuidedLoading((prev) => ({ ...prev, [cardKey]: true }));
      setGuidedError((prev) => ({ ...prev, [cardKey]: "" }));
      try {
        const priorTurns = (guidedChatHistory[cardKey] ?? []).map((t) => ({
          role: t.role,
          text: t.text,
        }));
        const res = await apiFetch("/api/coaching/guided-review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fen_before: m.fenBefore,
            played_move_san: m.san,
            best_move_san: m.bestMoveSan,
            best_pv_san: m.bestPvSan.slice(0, 6),
            classification: m.classification,
            win_loss: m.winLoss,
            cp_loss: m.cpLoss,
            opening_name: m.opening,
            phase: m.phase,
            user_thought: guidedNotes[cardKey] ?? "",
            provider: coachProvider,
            follow_up_question: fq || null,
            chat_history: priorTurns,
          }),
        });
        if (!res.ok) {
          throw new Error("Coach feedback request failed.");
        }
        const data = await res.json();
        if (data?.feedback) {
          if (fq) {
            const replyText = `${data.feedback.acknowledgement} ${data.feedback.what_went_wrong} ${data.feedback.thinking_fix}`;
            setGuidedChatHistory((prev) => ({
              ...prev,
              [cardKey]: [
                ...(prev[cardKey] ?? []),
                { role: "user", text: fq },
                { role: "coach", text: replyText, source: data.feedback.source },
              ],
            }));
            setGuidedFollowUp((prev) => ({ ...prev, [cardKey]: "" }));
          } else {
            setGuidedFeedback((prev) => ({ ...prev, [cardKey]: data.feedback }));
          }
        }
      } catch (err) {
        setGuidedError((prev) => ({
          ...prev,
          [cardKey]: err instanceof Error ? err.message : "Could not load coach reply.",
        }));
      } finally {
        setGuidedLoading((prev) => ({ ...prev, [cardKey]: false }));
      }
    },
    [guidedNotes, guidedChatHistory, coachProvider]
  );

  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState<{
    gameIdx: number;
    totalGames: number;
    current: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [analyzedGames, setAnalyzedGames] = useState<AnalyzedGameRecord[]>([]);
  const [activeGameIdx, setActiveGameIdx] = useState<number>(0);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);
  const [pvStepIdx, setPvStepIdx] = useState<number | null>(null);
  const [focusMode, setFocusMode] = useState<StudyFocusMode>({ type: "both" });

  const [maiaPredictions, setMaiaPredictions] = useState<MaiaMovePrediction[]>([]);
  const [maiaWinProb, setMaiaWinProb] = useState<number | null>(null);
  const [legalMoveCount, setLegalMoveCount] = useState<number>(0);

  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);
  const [coachData, setCoachData] = useState<PositionCoachingResponse | null>(null);
  const [showInternals, setShowInternals] = useState(false);

  const [savingToRep, setSavingToRep] = useState(false);
  const [saveRepMsg, setSaveRepMsg] = useState<string | null>(null);
  const activeMaiaQueryRef = useRef<{ fen: string; elo: MaiaEloBucket } | null>(null);
  const coachReqIdRef = useRef(0);

  useEffect(() => {
    if (externalPgn?.pgn) {
      runIdRef.current += 1;
      pendingEvalRef.current?.cancel();
      pendingEvalRef.current = null;
      sfWorkerRef.current?.postMessage({ type: "stop" });
      setAnalyzing(false);
      setProgress(null);
      setPgnText(externalPgn.pgn);
      setShowPgnEditor(true);
      setAnalyzedGames([]);
      setActiveGameIdx(0);
      setSelectedIdx(-1);
      setError(null);
      setCoachData(null);
      setSaveRepMsg(null);
    }
  }, [externalPgn]);

  useEffect(() => {
    setOrientation(selectedRepSide);
  }, [selectedRepSide]);

  const parsedPreview = useMemo(() => {
    if (!pgnText.trim()) return { games: [], skipped: [], parseError: null as string | null };
    try {
    const res = parseMultiGamePgn(pgnText);
      const parseError =
        res.games.length === 0 && res.skipped.length > 0
          ? res.skipped[0].reason || "No playable chess moves found in PGN."
          : null;
      return { ...res, parseError };
    } catch (err) {
      return {
        games: [],
        skipped: [],
        parseError: err instanceof Error ? err.message : "Invalid PGN",
      };
    }
  }, [pgnText]);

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
      } else if (msg.type === "bestmove") {
        const pending = pendingEvalRef.current;
        if (!pending) return;
        if (msg.fen && msg.fen !== pending.fen) return;
        pendingEvalRef.current = null;
        pending.resolve({
          depth: msg.depth ?? 0,
          scoreType: msg.scoreType ?? "cp",
          scoreValue: msg.scoreValue ?? 0,
          bestMoveUci: msg.bestMoveUci ?? null,
          pv: msg.pv ?? [],
        });
      }
    };

    maiaWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "status") {
        setEngineStatus((prev) => ({
          ...prev,
          maia: msg.status,
          maiaMessage: msg.message,
        }));
      } else if (msg.type === "predictions") {
        const expected = activeMaiaQueryRef.current;
        if (
          !expected ||
          (msg.fen && msg.fen !== expected.fen) ||
          (msg.elo && msg.elo !== expected.elo)
        ) {
          return;
        }
        setMaiaPredictions(msg.predictions ?? []);
        setMaiaWinProb(
          typeof msg.sideToMoveWinProb === "number" ? msg.sideToMoveWinProb : null
        );
      }
    };

    sfWorkerRef.current = sfWorker;
    maiaWorkerRef.current = maiaWorker;
    sfWorker.postMessage({ type: "init" });
    maiaWorker.postMessage({ type: "init" });

    return () => {
      runIdRef.current += 1;
      pendingEvalRef.current?.cancel();
      pendingEvalRef.current = null;
      sfWorker.terminate();
      maiaWorker.terminate();
      sfWorkerRef.current = null;
      maiaWorkerRef.current = null;
    };
  }, []);

  const evaluatePositionWhite = useCallback(
    (fen: string, targetDepth: number): Promise<StockfishEval> => {
      const terminal = terminalEvalForWhite(fen);
      if (terminal) return Promise.resolve(terminal);

      return new Promise((resolve, reject) => {
        const worker = sfWorkerRef.current;
        if (!worker || engineStatus.stockfish !== "ready") {
          reject(new Error("Stockfish 19 worker is not ready yet."));
          return;
        }
        const turn: "w" | "b" = fen.split(/\s+/)[1] === "b" ? "b" : "w";
        pendingEvalRef.current = {
          fen,
          resolve: (rawEval) => {
            const normalized = normalizeScoreForWhite(rawEval, turn) ?? rawEval;
            resolve(normalized);
          },
          cancel: () => {
            reject(new Error("Analysis cancelled"));
          },
        };
        worker.postMessage({ type: "analyze", fen, depth: targetDepth });
      });
    },
    [engineStatus.stockfish]
  );

  const handleStop = () => {
    runIdRef.current += 1;
    pendingEvalRef.current?.cancel();
    pendingEvalRef.current = null;
    if (sfWorkerRef.current) {
      sfWorkerRef.current.postMessage({ type: "stop" });
    }
    setAnalyzing(false);
    setProgress(null);
  };

  const analyzeSingleParsedGame = useCallback(
    async (
      item: ParsedMultiGameItem,
      gamePos: number,
      totalGames: number,
      myRunId: number,
      onPartialRecord: (record: AnalyzedGameRecord) => void
    ): Promise<AnalyzedGameRecord | null> => {
      const parsed = item.parsed;
      const totalEvals = parsed.plies.length + 1;
      setProgress({ gameIdx: gamePos + 1, totalGames, current: 0, total: totalEvals });

      const posEvals: StockfishEval[] = [];
      const firstEval = await evaluatePositionWhite(parsed.initialFen, depth);
      if (runIdRef.current !== myRunId) return null;
      posEvals.push(firstEval);
      setProgress({ gameIdx: gamePos + 1, totalGames, current: 1, total: totalEvals });

      const built: AnalyzedMove[] = [];
      let stillFollowingBook = treeNodes.length > 0 && parsed.initialFen.startsWith(START_FEN_PREFIX);

      for (let i = 0; i < parsed.plies.length; i += 1) {
        const ply = parsed.plies[i];
        const nextEval = await evaluatePositionWhite(ply.fenAfter, depth);
        if (runIdRef.current !== myRunId) return null;
        posEvals.push(nextEval);
        setProgress({ gameIdx: gamePos + 1, totalGames, current: i + 2, total: totalEvals });

        const evalBefore = posEvals[i];
        const winPctBefore = evalToWhiteWinPercent(evalBefore);
        const winPctAfter = evalToWhiteWinPercent(nextEval);
        const isBestMove = evalBefore.bestMoveUci === ply.uci;
        const { winLoss, classification } = classifyMoveFromWinLoss(
          winPctBefore,
          winPctAfter,
          ply.color,
          isBestMove
        );
        const cpLoss = computeMoveCpLoss(evalBefore, nextEval, ply.color);
        const pvUcis =
          evalBefore.pv.length > 0
            ? evalBefore.pv
            : evalBefore.bestMoveUci
              ? [evalBefore.bestMoveUci]
              : [];
        const bestPvSteps = uciPvToSanSteps(ply.fenBefore, pvUcis);
        const bestMoveSan = bestPvSteps[0]?.san ?? null;

        let inBook = false;
        let bookDeviation: AnalyzedMove["bookDeviation"] = null;
        let theoryComment: string | null = null;

        if (stillFollowingBook) {
          const bookCandidates = edgesByParent.get(ply.normFenBefore) ?? [];
          if (bookCandidates.length > 0) {
            const matched = bookCandidates.find((c) => c.move_uci === ply.uci);
            if (matched) {
              inBook = true;
              theoryComment = matched.theory_comment;
            } else {
              stillFollowingBook = false;
              bookDeviation = {
                expectedSans: bookCandidates.map((c) => c.move_san),
                expectedUcis: bookCandidates.map((c) => c.move_uci),
              };
              theoryComment = bookCandidates[0]?.theory_comment ?? null;
            }
          } else {
            stillFollowingBook = false;
          }
        }

        built.push({
          ...ply,
          evalBeforeWhite: evalBefore,
          evalAfterWhite: nextEval,
          bestMoveUci: evalBefore.bestMoveUci,
          bestMoveSan,
          bestPv: pvUcis,
          bestPvSteps,
          winPctBefore,
          winPctAfter,
          winLoss,
          cpLoss,
          classification,
          inBook,
          bookDeviation,
          theoryComment,
        });

        // Stream single-game updates live; for multi-game batch wait until game completes or update current game
        if (totalGames === 1) {
          onPartialRecord({
            index: gamePos,
            title: item.title,
            pgn: item.pgn,
            headers: parsed.headers,
            summary: summarizeAnalyzedGame(built),
            moves: [...built],
          });
        }
      }

      return {
        index: gamePos,
        title: item.title,
        pgn: item.pgn,
        headers: parsed.headers,
        summary: summarizeAnalyzedGame(built),
        moves: built,
      };
    },
    [depth, edgesByParent, evaluatePositionWhite, treeNodes.length]
  );

  const runBatchAnalysis = async (singleOnly: boolean) => {
    setError(null);
    let parsedMulti;
    try {
      parsedMulti = parseMultiGamePgn(pgnText);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid PGN");
      return;
    }

    if (parsedMulti.games.length === 0) {
      setError(
        parsedMulti.skipped[0]?.reason ?? "No playable chess games/moves found in PGN."
      );
      return;
    }

    if (engineStatus.stockfish !== "ready") {
      setError(
        engineStatus.stockfishMessage ?? "Waiting for Stockfish 19 WASM to finish loading..."
      );
      return;
    }

    const targets = singleOnly ? [parsedMulti.games[0]] : parsedMulti.games;

    const myRunId = ++runIdRef.current;
    setAnalyzing(true);
    setAnalyzedGames([]);
    setActiveGameIdx(0);
    setSelectedIdx(-1);
    setPvStepIdx(null);
    setCoachData(null);
    setFocusMode({ type: "both" });
    setReportTab(targets.length > 1 ? "overview" : "board");
    setShowPgnEditor(false);

    try {
      const completed: AnalyzedGameRecord[] = [];
      for (let gIdx = 0; gIdx < targets.length; gIdx += 1) {
        const item = targets[gIdx];
        const finalRec = await analyzeSingleParsedGame(
          item,
          gIdx,
          targets.length,
          myRunId,
          (partial) => {
            if (runIdRef.current !== myRunId) return;
            setAnalyzedGames([partial]);
          }
        );
        if (runIdRef.current !== myRunId) return;
        if (finalRec) {
          completed.push(finalRec);
          setAnalyzedGames([...completed]);
          if (gIdx === 0) {
            setActiveGameIdx(0);
            setSelectedIdx(0);
          }
        }
      }
      if (completed.length > 0) {
        const autoReport = summarizeStudyAnalysis(completed, { type: "both" });
        if (autoReport.dominantPlayer) {
          setFocusMode({ type: "player", name: autoReport.dominantPlayer });
        }
      }
    } catch (err) {
      if (runIdRef.current === myRunId) {
        setError(err instanceof Error ? err.message : "Analysis failed");
      }
    } finally {
      if (runIdRef.current === myRunId) {
        setAnalyzing(false);
        setProgress(null);
      }
    }
  };

  const studyReport = useMemo(
    () => (analyzedGames.length > 0 ? summarizeStudyAnalysis(analyzedGames, focusMode) : null),
    [analyzedGames, focusMode]
  );

  const trainingStudy = useMemo(
    () => (analyzedGames.length > 0 ? buildTrainingStudyPgn(analyzedGames, focusMode, 3) : null),
    [analyzedGames, focusMode]
  );

  const executiveSummary = useMemo(
    () => (studyReport ? buildExecutiveSummary(studyReport) : null),
    [studyReport]
  );

  const [studyCopiedNote, setStudyCopiedNote] = useState<string | null>(null);
  const [showStudyPreview, setShowStudyPreview] = useState<boolean>(false);
  const [markdownCopiedNote, setMarkdownCopiedNote] = useState<string | null>(null);

  const markdownReport = useMemo(
    () =>
      studyReport
        ? buildAnalysisMarkdownReport(studyReport, analyzedGames, trainingStudy, focusMode)
        : null,
    [studyReport, analyzedGames, trainingStudy, focusMode]
  );

  const activeGame =
    activeGameIdx >= 0 && activeGameIdx < analyzedGames.length
      ? analyzedGames[activeGameIdx]
      : null;

  const analyzedMoves = activeGame?.moves ?? [];
  const headers = activeGame?.headers ?? {};
  const summary = activeGame?.summary ?? null;

  const activeMove =
    selectedIdx >= 0 && selectedIdx < analyzedMoves.length
      ? analyzedMoves[selectedIdx]
      : null;

  useEffect(() => {
    setPvStepIdx(null);
    setCoachData(null);
    setCoachError(null);
    setSaveRepMsg(null);
  }, [activeGameIdx, selectedIdx]);

  useEffect(() => {
    setMaiaPredictions([]);
    setMaiaWinProb(null);
    if (!activeMove) {
      activeMaiaQueryRef.current = null;
      setLegalMoveCount(0);
      return;
    }
    try {
      const cleanFen = cleanCastlingFen(activeMove.fenBefore);
      const chess = new Chess(cleanFen);
      const legalMoves = chess.moves({ verbose: true }).map((m) => ({
        uci: `${m.from}${m.to}${m.promotion ?? ""}`,
        san: m.san,
      }));
      setLegalMoveCount(legalMoves.length);
      if (engineStatus.maia === "ready" && maiaWorkerRef.current && legalMoves.length > 0) {
        activeMaiaQueryRef.current = { fen: cleanFen, elo };
        maiaWorkerRef.current.postMessage({
          type: "analyze",
          fen: cleanFen,
          elo,
          legalMoves,
        });
      } else {
        activeMaiaQueryRef.current = null;
      }
    } catch {
      activeMaiaQueryRef.current = null;
      setLegalMoveCount(0);
    }
  }, [activeMove, elo, engineStatus.maia]);

  const activePvStep =
    activeMove && pvStepIdx !== null && pvStepIdx >= 0 && pvStepIdx < activeMove.bestPvSteps.length
      ? activeMove.bestPvSteps[pvStepIdx]
      : null;

  const activeFen = useMemo(() => {
    if (activePvStep) return activePvStep.fenAfter;
    if (activeMove) return activeMove.fenAfter;
    if (analyzedMoves.length > 0) return analyzedMoves[0].fenBefore;
    return new Chess().fen();
  }, [activeMove, activePvStep, analyzedMoves]);

  const activeEval = activeMove
    ? activeMove.evalAfterWhite
    : analyzedMoves[0]?.evalBeforeWhite ?? null;

  const whitePct = evalToWhiteWinPercent(activeEval);

  useEffect(() => {
    if (!isActiveTab || reportTab !== "board" || !boardRef.current) return;
    if (cgRef.current && cgContainerRef.current !== boardRef.current) {
      cgRef.current.destroy();
      cgRef.current = null;
    }
    if (!cgRef.current) {
      cgRef.current = Chessground(boardRef.current, {
        fen: activeFen,
        orientation,
        movable: { free: false },
        drawable: { enabled: true, visible: true, autoShapes: [] },
      });
      cgContainerRef.current = boardRef.current;
    }
    const shapes: DrawShape[] = [];
    if (activePvStep) {
      const [pvOrig, pvDest] = uciToKeys(activePvStep.uci);
      shapes.push({ orig: pvOrig, dest: pvDest, brush: "green" });
    } else if (activeMove) {
      const [pOrig, pDest] = uciToKeys(activeMove.uci);
      if (
        activeMove.classification === "blunder" ||
        activeMove.classification === "mistake"
      ) {
        shapes.push({ orig: pOrig, dest: pDest, brush: "red" });
      } else if (activeMove.classification === "inaccuracy") {
        shapes.push({ orig: pOrig, dest: pDest, brush: "yellow" });
      }
      if (activeMove.bestMoveUci && activeMove.bestMoveUci !== activeMove.uci) {
        const [bOrig, bDest] = uciToKeys(activeMove.bestMoveUci);
        shapes.push({ orig: bOrig, dest: bDest, brush: "green" });
      }
    }
    cgRef.current.set({
      fen: activeFen,
      orientation,
      lastMove: activePvStep
        ? uciToKeys(activePvStep.uci)
        : activeMove
          ? uciToKeys(activeMove.uci)
          : undefined,
      movable: { color: undefined, dests: new Map() },
    });
    cgRef.current.setAutoShapes(shapes);
    cgRef.current.redrawAll();
  }, [activeFen, activeMove, activePvStep, orientation, reportTab, isActiveTab]);

  useEffect(() => {
    return () => {
      cgRef.current?.destroy();
      cgRef.current = null;
      cgContainerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTab || reportTab !== "board" || analyzedMoves.length === 0) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(-1, i - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(analyzedMoves.length - 1, i + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [analyzedMoves.length, isActiveTab, reportTab]);

  const jumpToMoment = (moment: PhaseMoment) => {
    const gPos = analyzedGames.findIndex((g) => g.index === moment.gameIndex);
    if (gPos === -1) return;
    setActiveGameIdx(gPos);
    const mIdx = analyzedGames[gPos].moves.findIndex((m) => m.ply === moment.ply);
    setSelectedIdx(mIdx >= 0 ? mIdx : 0);
    setReportTab("board");
  };

  const handleSaveMomentToRepertoire = async (movesUci: string[], label: string) => {
    if (!selectedRepId) return;
    setSavingToRep(true);
    setSaveRepMsg(null);
    try {
      const res = await apiFetch(`/api/repertoires/${selectedRepId}/import-line`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          moves_uci: movesUci,
          target_comment: label,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to save line to repertoire");
      }
      const json = await res.json();
      setSaveRepMsg(
        `Saved line to "${selectedRepTitle}" (${json.cards_created} new drill card${json.cards_created === 1 ? "" : "s"}).`
      );
      await onRepertoireUpdated?.();
    } catch (err) {
      setSaveRepMsg(err instanceof Error ? err.message : "Save error");
    } finally {
      setSavingToRep(false);
    }
  };

  const handleExplainMove = async (forceRefresh = false) => {
    if (!activeMove) return;
    const myCoachReqId = ++coachReqIdRef.current;
    setCoachLoading(true);
    setCoachError(null);
    try {
      const topHuman = maiaPredictions[0] ?? null;
      const evalCp =
        activeMove.evalAfterWhite.scoreType === "cp"
          ? activeMove.evalAfterWhite.scoreValue
          : null;
      const res = await apiFetch("/api/coaching/explain-position", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fen_before: activeMove.fenBefore,
          fen_after: activeMove.fenAfter,
          played_move_uci: activeMove.uci,
          played_move_san: activeMove.san,
          best_move_uci: activeMove.bestMoveUci,
          best_move_san: activeMove.bestMoveSan,
          classification: activeMove.classification,
          win_loss: Number(activeMove.winLoss.toFixed(1)),
          opening_name: headers.Opening ?? headers.ChapterName ?? headers.Event ?? null,
          human_move_uci: topHuman?.uci ?? null,
          human_move_san: topHuman?.san ?? null,
          human_probability: topHuman?.probability ?? null,
          maia_elo: elo,
          stockfish_eval_cp: evalCp,
          stockfish_pv_san: activeMove.bestPvSteps.map((s) => s.san),
          force_refresh: forceRefresh,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to explain move");
      }
      const json: PositionCoachingResponse = await res.json();
      if (coachReqIdRef.current === myCoachReqId) {
        setCoachData(json);
      }
    } catch (err) {
      if (coachReqIdRef.current === myCoachReqId) {
        setCoachError(err instanceof Error ? err.message : "Explain move error");
      }
    } finally {
      if (coachReqIdRef.current === myCoachReqId) {
        setCoachLoading(false);
      }
    }
  };

  const handleSaveBestToRepertoire = async () => {
    if (!selectedRepId || !activeMove || !activeGame) return;
    const targetUci = activeMove.bestMoveUci ?? activeMove.uci;
    const targetSan = activeMove.bestMoveSan ?? activeMove.san;
    const movesUci = [...analyzedMoves.slice(0, selectedIdx).map((m) => m.uci), targetUci];
    const comment =
      targetUci !== activeMove.uci
        ? `From ${activeGame.title}: engine best replacing ${activeMove.san} (-${activeMove.winLoss.toFixed(1)}% win loss).`
        : `Saved from ${activeGame.title}.`;
    await handleSaveMomentToRepertoire(movesUci, `${comment} (${targetSan})`);
  };

  const chartPoints = useMemo(() => {
    if (analyzedMoves.length === 0) return "";
    const width = 460;
    const height = 64;
    const pts: string[] = [];
    const total = analyzedMoves.length;
    pts.push(`0,${((100 - analyzedMoves[0].winPctBefore) / 100) * height}`);
    analyzedMoves.forEach((m, idx) => {
      const x = ((idx + 1) / total) * width;
      const y = ((100 - m.winPctAfter) / 100) * height;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return pts.join(" ");
  }, [analyzedMoves]);

  const activeGameIsStartPos =
    analyzedMoves.length > 0 && analyzedMoves[0].fenBefore.startsWith(START_FEN_PREFIX);

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      <div className="surface-card" style={{ display: "grid", gap: "12px" }}>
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
            <strong style={{ fontSize: "0.98rem" }}>
              Stockfish 19 (Full) + Maia-2 Study &amp; Game Analysis
            </strong>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
              Single games, Lichess Studies &amp; multi-game PGNs · opening/middlegame/endgame insights &amp; training opportunities
              {selectedRepTitle ? ` · Repertoire: "${selectedRepTitle}"` : ""}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span className="badge mono" style={{ fontSize: "0.74rem" }}>
              <span className={`status-dot ${engineStatus.stockfish}`} />
              SF19
            </span>
            <span className="badge mono" style={{ fontSize: "0.74rem" }}>
              <span className={`status-dot ${engineStatus.maia}`} />
              Maia-2
            </span>
            <select
              className="select-input mono"
              value={depth}
              disabled={analyzing}
              onChange={(e) => setDepth(Number(e.target.value))}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
              title="Stockfish 19 search depth"
            >
              {[
                { d: 8, label: "SF d8 (Fast)" },
                { d: 10, label: "SF d10" },
                { d: 12, label: "SF d12" },
                { d: 14, label: "SF d14" },
                { d: 16, label: "SF d16" },
              ].map((opt) => (
                <option key={opt.d} value={opt.d}>
                  {opt.label}
                </option>
              ))}
            </select>
            <select
              className="select-input mono"
              value={elo}
              onChange={(e) => setElo(Number(e.target.value) as MaiaEloBucket)}
              style={{ width: "auto", padding: "4px 8px", fontSize: "0.78rem" }}
              title="Maia-2 Elo conditioning"
            >
              {MAIA_ELO_BUCKETS.map((b) => (
                <option key={b} value={b}>
                  Maia {b}
                </option>
              ))}
            </select>
          </div>
        </div>

        {(!analyzedGames.length || showPgnEditor || analyzing) && (
          <textarea
            rows={4}
            className="textarea-input mono"
            value={pgnText}
            disabled={analyzing}
            onChange={(e) => setPgnText(e.target.value)}
            placeholder="Paste a single game, multi-game PGN, or Lichess Study export..."
            style={{ fontSize: "0.8rem" }}
          />
        )}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
          {analyzing ? (
            <button type="button" className="btn-ghost" onClick={handleStop}>
              Stop Analysis
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn-primary"
                disabled={engineStatus.stockfish !== "ready" || parsedPreview.games.length === 0}
                onClick={() => runBatchAnalysis(false)}
                style={{ padding: "7px 14px" }}
              >
                {parsedPreview.games.length > 1
                  ? `Analyze All ${parsedPreview.games.length} Games`
                  : "Analyze Game"}
              </button>
              {parsedPreview.games.length > 1 && (
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={engineStatus.stockfish !== "ready"}
                  onClick={() => runBatchAnalysis(true)}
                >
                  Chapter #1 Only
                </button>
              )}
            </>
          )}

          {analyzedGames.length > 0 && !analyzing && (
            <button
              type="button"
              className="btn-ghost accent"
              onClick={() => setShowPgnEditor((v) => !v)}
            >
              {showPgnEditor ? "Hide PGN Input" : "Edit / Upload PGN"}
            </button>
          )}

          {(!analyzedGames.length || showPgnEditor) && !analyzing && (
            <>
              <label className="btn-ghost" style={{ display: "inline-flex", alignItems: "center" }}>
                <span>Upload .pgn</span>
                <input
                  type="file"
                  accept=".pgn,text/plain"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    f.text().then((txt) => {
                      setPgnText(txt);
                      setError(null);
                      setShowPgnEditor(true);
                    });
                  }}
                />
              </label>
            </>
          )}

          {parsedPreview.games.length > 0 && !progress && (
            <span className="badge mono" style={{ fontSize: "0.72rem" }}>
              {parsedPreview.games.length}{" "}
              {parsedPreview.games.length === 1 ? "game" : "games / chapters"} ready
              {parsedPreview.skipped.length > 0
                ? ` (${parsedPreview.skipped.length} skipped)`
                : ""}
            </span>
          )}

          {progress && (
            <span className="badge eco mono" style={{ marginLeft: "auto" }}>
              Game {progress.gameIdx}/{progress.totalGames} · Pos {progress.current}/{progress.total}
            </span>
          )}
        </div>

        {parsedPreview.skipped.length > 0 && parsedPreview.games.length > 0 && !progress && (
          <div
            style={{
              fontSize: "0.76rem",
              color: "var(--muted)",
              background: "var(--panel-2)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "8px 10px",
              display: "grid",
              gap: "3px",
            }}
          >
            <strong style={{ color: "var(--text)", fontSize: "0.76rem" }}>
              Skipped {parsedPreview.skipped.length}{" "}
              {parsedPreview.skipped.length === 1 ? "chapter" : "chapters"}:
            </strong>
            {parsedPreview.skipped.map((entry) => (
              <div key={`${entry.index}-${entry.title}`} className="mono" style={{ fontSize: "0.73rem" }}>
                #{entry.index} ({entry.title}): {entry.reason}
              </div>
            ))}
          </div>
        )}

        {(error || parsedPreview.parseError) && (
          <div style={{ color: "var(--bad)", fontSize: "0.82rem" }}>
            {error ?? parsedPreview.parseError}
          </div>
        )}
      </div>

      {/* Multi-Game / Study Pattern & Phase Summary Dashboard */}
      {studyReport && (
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
              <strong style={{ fontSize: "0.96rem" }}>
                {studyReport.totalGames > 1
                  ? `Study & Pattern Report (${studyReport.totalGames} games · ${studyReport.totalMovesEvaluated} moves)`
                  : `Game Phase & Pattern Breakdown (${studyReport.totalMovesEvaluated} moves)`}
              </strong>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginTop: "3px" }}>
                <div className="mono" style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                  Overall:{" "}
                  <strong style={{ color: "var(--accent)" }}>
                    {studyReport.overallAccuracy !== null ? `${studyReport.overallAccuracy}%` : "—"}
                  </strong>{" "}
                  · {studyReport.overallAcpl} ACPL · ★ {studyReport.classificationCounts.best} · ✓{" "}
                  {studyReport.classificationCounts.good} · ?! {studyReport.classificationCounts.inaccuracy} · ?{" "}
                  {studyReport.classificationCounts.mistake} · ?? {studyReport.classificationCounts.blunder}
                </div>
                {studyReport.mostRepeatedPlayer && (
                  <span className="badge eco mono" style={{ fontSize: "0.7rem" }}>
                    Most Repeated Player: {studyReport.mostRepeatedPlayer.name} (
                    {studyReport.mostRepeatedPlayer.gamesCount}/{studyReport.mostRepeatedPlayer.totalGames})
                  </span>
                )}
              </div>
            </div>

            {/* Focus Perspective Filter + Markdown Export */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
              {markdownReport && (
                <div style={{ display: "inline-flex", flexWrap: "wrap", gap: "5px", alignItems: "center", marginRight: "4px" }}>
                  {markdownCopiedNote && (
                    <span className="badge due" style={{ fontSize: "0.7rem" }}>
                      {markdownCopiedNote}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-ghost accent"
                    style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                    onClick={() => {
                      const blob = new Blob([markdownReport.markdown], {
                        type: "text/markdown;charset=utf-8",
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = markdownReport.filename;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                      setMarkdownCopiedNote(`Saved ${markdownReport.filename}`);
                      setTimeout(() => setMarkdownCopiedNote(null), 3000);
                    }}
                    title="Download all game analysis findings as a Markdown (.md) file"
                  >
                    ⬇ Export .md
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                    onClick={async () => {
                      try {
                        if (!navigator.clipboard) throw new Error("Clipboard unavailable");
                        await navigator.clipboard.writeText(markdownReport.markdown);
                        setMarkdownCopiedNote("Copied Markdown");
                      } catch {
                        setMarkdownCopiedNote("Clipboard blocked — use Export .md");
                      }
                      setTimeout(() => setMarkdownCopiedNote(null), 2500);
                    }}
                    title="Copy full Markdown findings to clipboard"
                  >
                    Copy .md
                  </button>
                </div>
              )}

              <span style={{ fontSize: "0.74rem", color: "var(--muted)" }}>Focus:</span>
              <button
                type="button"
                className={`segmented-btn ${focusMode.type === "both" ? "active" : ""}`}
                onClick={() => setFocusMode({ type: "both" })}
                style={{
                  padding: "4px 9px",
                  fontSize: "0.74rem",
                  border: "1px solid var(--border)",
                  borderRadius: "6px",
                }}
              >
                Both Sides
              </button>
              <button
                type="button"
                className={`segmented-btn ${focusMode.type === "color" && focusMode.color === "w" ? "active" : ""}`}
                onClick={() => setFocusMode({ type: "color", color: "w" })}
                style={{
                  padding: "4px 9px",
                  fontSize: "0.74rem",
                  border: "1px solid var(--border)",
                  borderRadius: "6px",
                }}
              >
                White
              </button>
              <button
                type="button"
                className={`segmented-btn ${focusMode.type === "color" && focusMode.color === "b" ? "active" : ""}`}
                onClick={() => setFocusMode({ type: "color", color: "b" })}
                style={{
                  padding: "4px 9px",
                  fontSize: "0.74rem",
                  border: "1px solid var(--border)",
                  borderRadius: "6px",
                }}
              >
                Black
              </button>
              {studyReport.detectedRepeatingPlayers.slice(0, 2).map((pInfo) => (
                <button
                  key={pInfo.name}
                  type="button"
                  className={`segmented-btn ${focusMode.type === "player" && focusMode.name === pInfo.name ? "active" : ""}`}
                  onClick={() => setFocusMode({ type: "player", name: pInfo.name })}
                  style={{
                    padding: "4px 9px",
                    fontSize: "0.74rem",
                    border: "1px solid var(--border)",
                    borderRadius: "6px",
                  }}
                >
                  {pInfo.name} ({pInfo.gamesCount})
                </button>
              ))}
            </div>
          </div>

          {/* High-Level KPI Summary Cards */}
          <div className="kpi-grid">
            <div className="kpi-card">
              <span className="kpi-label">Overall Accuracy</span>
              <span className="kpi-value mono" style={{ color: "var(--accent)" }}>
                {studyReport.overallAccuracy !== null ? `${studyReport.overallAccuracy}%` : "—"}
              </span>
              <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                {studyReport.overallAcpl} ACPL · {studyReport.totalMovesEvaluated} moves
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">
                Match Record{studyReport.perspectivePlayer ? ` (${studyReport.perspectivePlayer})` : ""}
              </span>
              <span className="kpi-value mono">
                {studyReport.wldOverall.wins}W-{studyReport.wldOverall.losses}L-{studyReport.wldOverall.draws}D
              </span>
              <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                {studyReport.wldOverall.decidedGames > 0
                  ? `${studyReport.wldOverall.scorePct}% score · ${studyReport.wldOverall.winPct}% wins`
                  : `${studyReport.totalGames} unscored game${studyReport.totalGames === 1 ? "" : "s"}`}
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">Phase Accuracy</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "2px" }}>
                {(["opening", "middlegame", "endgame"] as const).map((pKey) => {
                  const p = studyReport.phaseBreakdown[pKey];
                  const label = pKey === "opening" ? "Open" : pKey === "middlegame" ? "Mid" : "End";
                  return (
                    <span key={pKey} className="badge mono" style={{ fontSize: "0.72rem" }}>
                      {label}:{" "}
                      <strong
                        style={{
                          color:
                            p.accuracy === null
                              ? "var(--muted)"
                              : p.accuracy >= 85
                                ? "var(--good)"
                                : p.accuracy >= 75
                                  ? "var(--accent)"
                                  : "var(--hard)",
                        }}
                      >
                        {p.accuracy !== null ? `${p.accuracy}%` : "—"}
                      </strong>
                    </span>
                  );
                })}
              </div>
              <span style={{ fontSize: "0.73rem", color: "var(--muted)" }}>
                Click Phases tab for strengths &amp; slips
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">Move Quality Mix</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", marginTop: "2px" }}>
                <span className="badge due mono" style={{ fontSize: "0.7rem" }}>
                  ★ {studyReport.classificationCounts.best} Best
                </span>
                <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                  ✓ {studyReport.classificationCounts.good} Good
                </span>
                <span className="badge mono" style={{ fontSize: "0.7rem", color: "var(--warn)" }}>
                  ?! {studyReport.classificationCounts.inaccuracy} Inacc
                </span>
                <span className="badge mono" style={{ fontSize: "0.7rem", color: "var(--hard)" }}>
                  ? {studyReport.classificationCounts.mistake} Mist
                </span>
                <span className="badge mono" style={{ fontSize: "0.7rem", color: "var(--bad)" }}>
                  ?? {studyReport.classificationCounts.blunder} Blund
                </span>
              </div>
            </div>
          </div>

          {/* Clean Report Sub-Navigation */}
          <div className="report-tabs" role="tablist" aria-label="Analysis report views">
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === "guided"}
              className={`report-tab ${reportTab === "guided" ? "active" : ""}`}
              onClick={() => setReportTab("guided")}
            >
              <span>💡</span>
              <span>Guided Review</span>
              {studyReport.trainingOpportunities.length > 0 && (
                <span className="badge eco mono" style={{ fontSize: "0.68rem" }}>
                  {Math.min(3, studyReport.trainingOpportunities.length)}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === "overview"}
              className={`report-tab ${reportTab === "overview" ? "active" : ""}`}
              onClick={() => setReportTab("overview")}
            >
              <span>📋</span>
              <span>Overview</span>
              <span className="badge mono" style={{ fontSize: "0.68rem" }}>
                {studyReport.openingGameRows.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === "phases"}
              className={`report-tab ${reportTab === "phases" ? "active" : ""}`}
              onClick={() => setReportTab("phases")}
            >
              <span>🧭</span>
              <span>Phases &amp; Patterns</span>
              {studyReport.patterns.length > 0 && (
                <span className="badge mono" style={{ fontSize: "0.68rem" }}>
                  {studyReport.patterns.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === "training"}
              className={`report-tab ${reportTab === "training" ? "active" : ""}`}
              onClick={() => setReportTab("training")}
            >
              <span>🎯</span>
              <span>Training Study</span>
              {studyReport.trainingOpportunities.length > 0 && (
                <span className="badge eco mono" style={{ fontSize: "0.68rem" }}>
                  {studyReport.trainingOpportunities.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === "board"}
              className={`report-tab ${reportTab === "board" ? "active" : ""}`}
              onClick={() => setReportTab("board")}
            >
              <span>♟</span>
              <span>Board Inspector</span>
            </button>
          </div>

          {reportTab === "guided" && (
            <div style={{ display: "grid", gap: "14px" }}>
              <div
                className="engine-subcard"
                style={{
                  gap: "6px",
                  borderLeft: "3px solid var(--accent)",
                  background: "var(--bg-inset)",
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <strong style={{ fontSize: "0.94rem" }}>
                    Thought-First Guided Review (Top Critical Moments)
                  </strong>
                  <select
                    className="select-input mono"
                    value={coachProvider}
                    onChange={(e) =>
                      setCoachProvider(e.target.value as "auto" | "gemini" | "openai" | "neuro-symbolic")
                    }
                    style={{ width: "auto", padding: "4px 8px", fontSize: "0.74rem" }}
                    title="Choose AI coach provider (falls back to Neuro-Symbolic if API key is not set)"
                  >
                    <option value="auto">Coach: Auto</option>
                    <option value="gemini">Coach: Gemini</option>
                    <option value="openai">Coach: OpenAI</option>
                    <option value="neuro-symbolic">Coach: Built-in</option>
                  </select>
                </div>
                <span style={{ fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.45 }}>
                  Pause before checking Stockfish 19: jot down what you were thinking or which candidate move you&apos;d pick, then reveal the engine line to compare your reasoning.
                </span>
              </div>

              {studyReport.trainingOpportunities.length === 0 ? (
                <div className="engine-subcard" style={{ gap: "6px" }}>
                  <strong style={{ fontSize: "0.88rem", color: "var(--good)" }}>
                    Clean game(s) — no major critical errors found!
                  </strong>
                  <span style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                    Switch to Overview, Phases &amp; Patterns, or Board Inspector to review full move details.
                  </span>
                </div>
              ) : (
                studyReport.trainingOpportunities
                  .filter((o) => o.moment !== null)
                  .slice(0, 3)
                  .map((opp, idx, arr) => {
                  const m = opp.moment!;
                  const cardKey = `${m.gameIndex}-${m.ply}`;
                  const revealed = Boolean(guidedRevealed[cardKey]);
                  const mvLabel = `${m.color === "w" ? `${m.moveNum}.` : `${m.moveNum}...`}${m.san}`;
                  const errorTag = classifyThinkingError(opp.category, m.phase);
                  const followUps = guidedChatHistory[cardKey] ?? [];
                  return (
                    <div
                      key={`guided-${cardKey}`}
                      className="engine-subcard"
                      style={{
                        gap: "12px",
                        padding: "16px",
                        border: revealed ? "1px solid var(--border-strong)" : "1px solid var(--border)",
                      }}
                    >
                      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                          <span className="badge eco mono" style={{ fontSize: "0.7rem" }}>
                            Moment {idx + 1} / {arr.length}
                          </span>
                          <strong style={{ fontSize: "0.92rem" }}>
                            G{m.gameIndex + 1} · {m.gameTitle}
                          </strong>
                          <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                            Move {m.moveNum} ({m.color === "w" ? "White" : "Black"}) · {m.phase}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          <span className="badge mono" style={{ fontSize: "0.68rem", color: "var(--accent)" }}>
                            {errorTag}
                          </span>
                          <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                            {opp.category}
                          </span>
                        </div>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "16px",
                          alignItems: "flex-start",
                        }}
                      >
                        <MiniBoard
                          fen={m.fenBefore}
                          orientation={m.color === "w" ? "white" : "black"}
                          bestMoveUci={m.bestMoveUci}
                          showSolutionArrows={revealed}
                          size={220}
                        />

                        <div style={{ flex: "1 1 280px", display: "grid", gap: "10px" }}>
                          <div style={{ fontSize: "0.84rem", color: "var(--text-soft)", lineHeight: 1.5 }}>
                            {revealed
                              ? `You played ${mvLabel} (${m.classification}, -${m.winLoss.toFixed(1)}% win). Best move: ${m.bestMoveSan ?? "?"}.`
                              : `Before revealing Stockfish 19: what was your plan on move ${m.moveNum} (${m.color === "w" ? "White" : "Black"} to move), and what candidate move looks strongest?`}
                          </div>

                          <textarea
                            rows={3}
                            className="textarea-input"
                            value={guidedNotes[cardKey] ?? ""}
                            onChange={(e) =>
                              setGuidedNotes((prev) => ({ ...prev, [cardKey]: e.target.value }))
                            }
                            placeholder="Example: I wanted to trade knights and keep control of the center, or maybe play a forcing check first..."
                            style={{ fontSize: "0.82rem" }}
                          />

                          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                            <button
                              type="button"
                              className={revealed ? "btn-ghost" : "btn-primary"}
                              style={{ padding: "6px 14px", fontSize: "0.8rem" }}
                              disabled={Boolean(guidedLoading[cardKey])}
                              onClick={() => {
                                if (!revealed) {
                                  setGuidedRevealed((prev) => ({ ...prev, [cardKey]: true }));
                                  recordThinkingError({
                                    key: `${m.gameIndex}-${m.ply}`,
                                    tag: errorTag,
                                    phase: m.phase,
                                    moveLabel: mvLabel,
                                  });
                                  void askGuidedCoach(cardKey, m);
                                } else {
                                  setGuidedRevealed((prev) => ({ ...prev, [cardKey]: false }));
                                }
                              }}
                            >
                              {guidedLoading[cardKey]
                                ? "Asking Coach..."
                                : revealed
                                  ? "Hide Engine Eval"
                                  : "Reveal & Ask Coach"}
                            </button>
                            {selectedRepId && m.movesUciPrefix.length > 0 && (
                              <button
                                type="button"
                                className="btn-ghost"
                                style={{ padding: "6px 12px", fontSize: "0.8rem", color: "var(--good)" }}
                                disabled={savingToRep}
                                onClick={() => {
                                  const note = `[${errorTag}] ${guidedNotes[cardKey]?.trim() || opp.actionHint}`;
                                  void handleSaveMomentToRepertoire(m.movesUciPrefix, note);
                                }}
                                title="Save this critical mistake directly into your active repertoire as a drill flashcard"
                              >
                                + Add to Drills
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                              onClick={() => {
                                setPvStepIdx(null);
                                jumpToMoment(m);
                              }}
                            >
                              Inspect on Board
                            </button>
                            {onSparPosition && (
                              <button
                                type="button"
                                className="btn-ghost accent"
                                style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                                onClick={() =>
                                  onSparPosition({
                                    id: Date.now(),
                                    fen: m.fenBefore,
                                    orientation: m.color === "w" ? "white" : "black",
                                    title: `G${m.gameIndex + 1} Move ${m.moveNum} — ${opp.category}`,
                                    detail: `Find a stronger move than ${mvLabel}.`,
                                  })
                                }
                              >
                                Spar vs Maia-2
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {revealed && (
                        <div
                          style={{
                            padding: "12px",
                            borderRadius: "var(--radius-sm)",
                            background: "var(--bg)",
                            border: "1px solid var(--border)",
                            display: "grid",
                            gap: "6px",
                            fontSize: "0.82rem",
                          }}
                        >
                          <div>
                            <strong style={{ color: "var(--bad)" }}>Played:</strong>{" "}
                            <span className="mono">{mvLabel}</span>{" "}
                            <span style={{ color: "var(--muted)" }}>
                              (-{m.winLoss.toFixed(1)}% win · {Math.round(m.cpLoss)} cp loss)
                            </span>
                          </div>
                          <div>
                            <strong style={{ color: "var(--good)" }}>Stockfish 19 Best:</strong>{" "}
                            <span className="mono" style={{ fontWeight: 700 }}>
                              {m.bestMoveSan ?? m.bestMoveUci ?? "?"}
                            </span>
                            {m.bestPvSan.length > 0 && (
                              <span className="mono" style={{ color: "var(--muted)", marginLeft: "8px", fontSize: "0.76rem" }}>
                                PV: {m.bestPvSan.join(" ")}
                              </span>
                            )}
                          </div>
                          {opp.howToFix.length > 0 && (
                            <ul style={{ margin: "2px 0 0", paddingLeft: "18px", color: "var(--text-soft)", fontSize: "0.78rem", display: "grid", gap: "3px" }}>
                              {opp.howToFix.map((tip, i) => (
                                <li key={i}>{tip}</li>
                              ))}
                            </ul>
                          )}
                          {guidedError[cardKey] && (
                            <div style={{ color: "var(--bad)", fontSize: "0.78rem" }}>
                              {guidedError[cardKey]}
                            </div>
                          )}
                          {guidedFeedback[cardKey] && (
                            <div
                              style={{
                                marginTop: "4px",
                                padding: "10px 12px",
                                borderRadius: "var(--radius-sm)",
                                background: "var(--accent-soft)",
                                border: "1px solid var(--border-strong)",
                                display: "grid",
                                gap: "5px",
                                fontSize: "0.8rem",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <strong style={{ color: "var(--accent)" }}>Coach Reply</strong>
                                <span className="badge mono" style={{ fontSize: "0.68rem" }}>
                                  {guidedFeedback[cardKey].source === "gemini"
                                    ? "Gemini"
                                    : guidedFeedback[cardKey].source === "openai"
                                      ? "OpenAI"
                                      : "Neuro-Symbolic"}
                                </span>
                              </div>
                              <div>{guidedFeedback[cardKey].acknowledgement}</div>
                              <div style={{ color: "var(--text-soft)" }}>
                                {guidedFeedback[cardKey].what_went_wrong}
                              </div>
                              <div style={{ color: "var(--text-soft)" }}>
                                <strong>Thinking Fix:</strong> {guidedFeedback[cardKey].thinking_fix}
                              </div>
                              <div style={{ color: "var(--muted)", fontSize: "0.76rem" }}>
                                <strong>Next Drill:</strong> {guidedFeedback[cardKey].takeaway_drill}
                              </div>

                              {/* Multi-turn follow-up chat */}
                              {followUps.length > 0 && (
                                <div style={{ display: "grid", gap: "5px", marginTop: "6px", paddingTop: "6px", borderTop: "1px solid var(--border)" }}>
                                  {followUps.map((msg, mi) => (
                                    <div
                                      key={mi}
                                      style={{
                                        padding: "6px 9px",
                                        borderRadius: "6px",
                                        background: msg.role === "user" ? "var(--bg)" : "var(--bg-elevated)",
                                        fontSize: "0.76rem",
                                      }}
                                    >
                                      <strong style={{ color: msg.role === "user" ? "var(--text)" : "var(--accent)" }}>
                                        {msg.role === "user" ? "You: " : "Coach: "}
                                      </strong>
                                      {msg.text}
                                    </div>
                                  ))}
                                </div>
                              )}
                              <form
                                style={{ display: "flex", gap: "6px", marginTop: "4px" }}
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const q = (guidedFollowUp[cardKey] ?? "").trim();
                                  if (!q || guidedLoading[cardKey]) return;
                                  void askGuidedCoach(cardKey, m, q);
                                }}
                              >
                                <input
                                  type="text"
                                  className="text-input"
                                  value={guidedFollowUp[cardKey] ?? ""}
                                  onChange={(e) =>
                                    setGuidedFollowUp((prev) => ({ ...prev, [cardKey]: e.target.value }))
                                  }
                                  placeholder="Ask a follow-up (e.g. Why not trade pieces first?)"
                                  style={{ flex: 1, padding: "5px 9px", fontSize: "0.76rem" }}
                                />
                                <button
                                  type="submit"
                                  className="btn-ghost accent"
                                  disabled={Boolean(guidedLoading[cardKey]) || !(guidedFollowUp[cardKey] ?? "").trim()}
                                  style={{ padding: "5px 10px", fontSize: "0.74rem" }}
                                >
                                  Ask
                                </button>
                              </form>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {reportTab === "overview" && (
            <div style={{ display: "grid", gap: "18px" }}>
              {/* Win / Loss / Draw Summary by Color & Tournament */}
              <div style={{ display: "grid", gap: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
              <strong style={{ fontSize: "0.84rem" }}>
                Win / Loss / Draw Ratio
                {studyReport.perspectivePlayer ? ` — ${studyReport.perspectivePlayer}` : " (White vs Black Sides)"}
              </strong>
              <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                Overall: {studyReport.wldOverall.wins}W-{studyReport.wldOverall.losses}L-{studyReport.wldOverall.draws}D
                {studyReport.wldOverall.decidedGames > 0
                  ? ` (${studyReport.wldOverall.scorePct}% score · ${studyReport.wldOverall.winPct}% wins)`
                  : " (unscored *)"}
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                gap: "8px",
              }}
            >
              {(
                [
                  { label: "♔ As White", stats: studyReport.wldByColor.white },
                  { label: "♚ As Black", stats: studyReport.wldByColor.black },
                ] as const
              ).map(({ label, stats }) => (
                <div key={label} className="engine-subcard" style={{ gap: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: "0.82rem" }}>{label}</strong>
                    <span className="mono" style={{ fontSize: "0.78rem" }}>
                      <strong>
                        {stats.wins}W-{stats.losses}L-{stats.draws}D
                      </strong>
                      <span style={{ color: "var(--muted)", marginLeft: "6px" }}>
                        ({stats.gamesCount}g)
                      </span>
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                    {stats.decidedGames > 0
                      ? `Win ${stats.winPct}% · Draw ${stats.drawPct}% · Loss ${stats.lossPct}% · Score ${stats.scorePct}%`
                      : `${stats.unfinished} unfinished game${stats.unfinished === 1 ? "" : "s"}`}
                  </div>
                  {stats.decidedGames > 0 && (
                    <div
                      style={{
                        display: "flex",
                        height: "6px",
                        borderRadius: "999px",
                        overflow: "hidden",
                        background: "var(--bg)",
                      }}
                    >
                      <div style={{ width: `${stats.winPct}%`, background: "var(--good)" }} title={`Wins ${stats.winPct}%`} />
                      <div style={{ width: `${stats.drawPct}%`, background: "var(--muted)" }} title={`Draws ${stats.drawPct}%`} />
                      <div style={{ width: `${stats.lossPct}%`, background: "var(--bad)" }} title={`Losses ${stats.lossPct}%`} />
                    </div>
                  )}
                </div>
              ))}
            </div>

          {studyReport.wldByTournament.length > 0 && (
            <div className="table-scroll">
              <table className="clean-table">
                <thead>
                  <tr>
                    <th>Tournament / Event</th>
                    <th className="num">Games</th>
                    <th>W-L-D</th>
                    <th className="num">Score</th>
                    <th>♔ / ♚</th>
                    <th className="num">Accuracy</th>
                  </tr>
                </thead>
                <tbody>
                  {studyReport.wldByTournament.map((t) => (
                    <tr key={t.tournament}>
                      <td style={{ fontWeight: 600 }}>{t.tournament}</td>
                      <td className="mono num">{t.gamesCount}</td>
                      <td className="mono" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                        {t.wins}W-{t.losses}L-{t.draws}D
                        {t.unfinished > 0 ? <span style={{ color: "var(--muted)" }}> (+{t.unfinished}*)</span> : null}
                      </td>
                      <td className="mono num" style={{ color: "var(--accent)", fontWeight: 700 }}>
                        {t.decidedGames > 0 ? `${t.scorePct}%` : "—"}
                      </td>
                      <td className="mono" style={{ color: "var(--text-soft)", fontSize: "0.73rem", whiteSpace: "nowrap" }}>
                        ♔ {t.whiteSummary.gamesCount > 0 ? `${t.whiteSummary.wins}-${t.whiteSummary.losses}-${t.whiteSummary.draws}` : "—"}
                        {" · "}
                        ♚ {t.blackSummary.gamesCount > 0 ? `${t.blackSummary.wins}-${t.blackSummary.losses}-${t.blackSummary.draws}` : "—"}
                      </td>
                      <td className="mono num" style={{ fontWeight: 600 }}>
                        {t.accuracy !== null ? `${t.accuracy}%` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
            </div>

              {/* Opening Performance Table */}
              {studyReport.openingGameRows.length > 0 && (
                <div style={{ display: "grid", gap: "10px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
                    <strong style={{ fontSize: "0.88rem" }}>Opening Performance Across PGN</strong>
                    <span style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                      Click any game row to open in Board Inspector
                    </span>
                  </div>

                  {studyReport.openingStats.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                      {studyReport.openingStats.map((op) => (
                        <span key={op.opening} className="badge mono" style={{ fontSize: "0.72rem" }}>
                          {op.eco ? `${op.eco} ` : ""}
                          {op.opening}: {op.gamesCount}g · {op.accuracy}% · {op.wins}W-{op.losses}L-{op.draws}D
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="table-scroll">
                    <table className="clean-table">
                      <thead>
                        <tr>
                          <th style={{ width: "36px" }}>#</th>
                          <th>Opening</th>
                          <th>Opponent</th>
                          <th>Result</th>
                          <th className="num">Opening</th>
                          <th className="num" title="Full-game accuracy, blunders (??) and mistakes (?)">
                            Full Game
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {studyReport.openingGameRows.map((row) => {
                          const fmtFullGameErrors = (e: {
                            inaccuracy: number;
                            mistake: number;
                            blunder: number;
                          }) => {
                            const bl = `${e.blunder} ${e.blunder === 1 ? "blunder" : "blunders"}`;
                            if (e.mistake > 0) {
                              return `${bl} · ${e.mistake} mist`;
                            }
                            return bl;
                          };
                          const errTip = (e: { inaccuracy: number; mistake: number; blunder: number }) =>
                            `${e.blunder} blunder (??), ${e.mistake} mistake (?), ${e.inaccuracy} inaccuracy (?!)`;
                          return (
                            <tr
                              key={row.gameIndex}
                              onClick={() => {
                                setActiveGameIdx(row.gameIndex);
                                setSelectedIdx(0);
                                setReportTab("board");
                              }}
                              style={{
                                cursor: "pointer",
                                background: row.gameIndex === activeGameIdx ? "rgba(229, 184, 105, 0.06)" : undefined,
                              }}
                              title="Click to inspect this game in Board Inspector"
                            >
                              <td className="mono" style={{ color: "var(--muted)" }}>
                                {row.gameIndex + 1}
                              </td>
                              <td style={{ fontWeight: 600, maxWidth: "260px" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                                  {row.eco ? (
                                    <span className="badge eco mono" style={{ fontSize: "0.65rem" }}>
                                      {row.eco}
                                    </span>
                                  ) : null}
                                  <span>{row.opening}</span>
                                </div>
                              </td>
                              <td>
                                <div style={{ fontWeight: 600 }}>{row.opponentName}</div>
                                <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
                                  {row.playerSide === "w" ? "♔ White" : row.playerSide === "b" ? "♚ Black" : "Both sides"}
                                </div>
                              </td>
                              <td className="mono" style={{ whiteSpace: "nowrap" }}>
                                <span
                                  className="badge mono"
                                  style={{
                                    fontSize: "0.7rem",
                                    color:
                                      row.outcome === "win"
                                        ? "var(--good)"
                                        : row.outcome === "loss"
                                          ? "var(--bad)"
                                          : row.outcome === "draw"
                                            ? "var(--accent)"
                                            : "var(--muted)",
                                  }}
                                >
                                  {row.resultDisplay}
                                </span>
                              </td>
                              <td
                                className="mono num"
                                style={{
                                  fontWeight: 700,
                                  color:
                                    row.openingAccuracy === null
                                      ? "var(--muted)"
                                      : row.openingAccuracy >= 85
                                        ? "var(--good)"
                                        : row.openingAccuracy >= 75
                                          ? "var(--accent)"
                                          : "var(--hard)",
                                }}
                              >
                                {row.openingAccuracy !== null ? `${row.openingAccuracy}%` : "—"}
                              </td>
                              <td className="mono num" title={errTip(row.gameErrors)}>
                                <div
                                  style={{
                                    fontWeight: 700,
                                    color:
                                      row.accuracy === null
                                        ? "var(--muted)"
                                        : row.accuracy >= 85
                                          ? "var(--good)"
                                          : row.accuracy >= 75
                                            ? "var(--accent)"
                                            : "var(--hard)",
                                  }}
                                >
                                  {row.accuracy !== null ? `${row.accuracy}%` : "—"}
                                </div>
                                <div
                                  style={{
                                    fontSize: "0.69rem",
                                    color:
                                      row.gameErrors.blunder > 0
                                        ? "var(--bad)"
                                        : row.gameErrors.mistake > 0
                                          ? "var(--hard)"
                                          : "var(--good)",
                                  }}
                                >
                                  {row.accuracy !== null ? fmtFullGameErrors(row.gameErrors) : "—"}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Opening / Middlegame / Endgame 3-Column Breakdown & Patterns */}
          {reportTab === "phases" && (
            <div style={{ display: "grid", gap: "18px" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(245px, 1fr))",
                  gap: "12px",
                }}
              >
            {(
              [
                { key: "opening", label: "Opening", icon: "📖" },
                { key: "middlegame", label: "Middlegame", icon: "⚔" },
                { key: "endgame", label: "Endgame", icon: "♔" },
              ] as const
            ).map(({ key, label, icon }) => {
              const phase = studyReport.phaseBreakdown[key];
              return (
                <div key={key} className="engine-subcard" style={{ gap: "8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: "0.86rem" }}>
                      {icon} {label}
                    </strong>
                    <span className="mono" style={{ fontSize: "0.84rem" }}>
                      <strong
                        style={{
                          color:
                            phase.accuracy === null
                              ? "var(--muted)"
                              : phase.accuracy >= 85
                                ? "var(--good)"
                                : phase.accuracy >= 75
                                  ? "var(--accent)"
                                  : "var(--hard)",
                        }}
                      >
                        {phase.accuracy !== null ? `${phase.accuracy}%` : "N/A"}
                      </strong>
                      {phase.movesCount > 0 && (
                        <span style={{ color: "var(--muted)", fontSize: "0.72rem" }}>
                          {" "}
                          · {phase.acpl} ACPL
                        </span>
                      )}
                    </span>
                  </div>

                  {phase.movesCount === 0 ? (
                    <div style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                      No moves reached the {label.toLowerCase()} phase under this filter.
                    </div>
                  ) : (
                    <>
                      <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
                        {phase.movesCount} moves · ★ {phase.counts.best} · ?! {phase.counts.inaccuracy} · ?{" "}
                        {phase.counts.mistake} · ?? {phase.counts.blunder}
                      </div>

                      {phase.strengths.length > 0 && (
                        <div style={{ fontSize: "0.76rem", color: "var(--good)", display: "grid", gap: "3px" }}>
                          {phase.strengths.map((s, idx) => (
                            <div key={idx}>+ {s}</div>
                          ))}
                        </div>
                      )}

                      {key === "endgame" && studyReport.endgameSubtypes.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                          {studyReport.endgameSubtypes.map((sub) => (
                            <span key={sub.subtype} className="badge mono" style={{ fontSize: "0.68rem" }}>
                              {sub.subtype}: {sub.accuracy}% ({sub.movesCount})
                            </span>
                          ))}
                        </div>
                      )}

                      {phase.weaknesses.length > 0 ? (
                        <div style={{ display: "grid", gap: "4px" }}>
                          <div style={{ fontSize: "0.72rem", fontWeight: 600, color: "var(--muted)" }}>
                            Key {key === "middlegame" ? "Misses" : key === "opening" ? "Mistakes" : "Slips"}:
                          </div>
                          {phase.weaknesses.slice(0, 3).map((w) => (
                            <button
                              key={`${w.gameIndex}-${w.ply}`}
                              type="button"
                              onClick={() => jumpToMoment(w)}
                              style={{
                                textAlign: "left",
                                padding: "5px 7px",
                                borderRadius: "6px",
                                border: "1px solid var(--border)",
                                background: "var(--bg)",
                                color: "var(--text-soft)",
                                fontSize: "0.73rem",
                                display: "flex",
                                justifyContent: "space-between",
                                gap: "6px",
                              }}
                            >
                              <span className="mono">
                                {w.color === "w" ? `${w.moveNum}.` : `${w.moveNum}...`}
                                {w.san} →{" "}
                                <strong style={{ color: "var(--good)" }}>
                                  {w.bestMoveSan ?? "?"}
                                </strong>
                              </span>
                              <span className="mono" style={{ color: "var(--bad)" }}>
                                -{w.winLoss.toFixed(0)}%
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div style={{ fontSize: "0.74rem", color: "var(--good)" }}>
                          No major {label.toLowerCase()} errors detected.
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {studyReport.patterns.length > 0 && (
            <div style={{ display: "grid", gap: "10px" }}>
              <strong style={{ fontSize: "0.88rem" }}>Recurring Patterns Across Games</strong>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                  gap: "10px",
                }}
              >
                {studyReport.patterns.map((pat) => (
                  <div
                    key={pat.id}
                    style={{
                      padding: "11px 13px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: `1px solid ${
                        pat.severity === "strength"
                          ? "rgba(52, 211, 153, 0.35)"
                          : pat.severity === "weakness"
                            ? "rgba(248, 113, 113, 0.35)"
                            : "rgba(229, 184, 105, 0.35)"
                      }`,
                      display: "grid",
                      gap: "5px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                      <strong
                        style={{
                          fontSize: "0.82rem",
                          color:
                            pat.severity === "strength"
                              ? "var(--good)"
                              : pat.severity === "weakness"
                                ? "var(--hard)"
                                : "var(--accent)",
                        }}
                      >
                        {pat.title}
                      </strong>
                      <span className="badge mono" style={{ fontSize: "0.68rem" }}>
                        {pat.count}x
                      </span>
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>{pat.description}</div>
                    {pat.examples.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "2px" }}>
                        {pat.examples.map((ex) => (
                          <button
                            key={`${ex.gameIndex}-${ex.ply}`}
                            type="button"
                            onClick={() => jumpToMoment(ex)}
                            className="badge mono"
                            style={{ fontSize: "0.68rem", cursor: "pointer" }}
                          >
                            G{ex.gameIndex + 1} {ex.color === "w" ? `${ex.moveNum}.` : `${ex.moveNum}...`}
                            {ex.san} → {ex.bestMoveSan ?? "?"}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
            </div>
          )}

          {/* Training Opportunities, How-to-Fix Guides & Sparring Study Builder */}
          {reportTab === "training" && studyReport.trainingOpportunities.length === 0 && (!trainingStudy || trainingStudy.chaptersCount === 0) && (
            <div style={{ padding: "24px", textAlign: "center", color: "var(--muted)", fontSize: "0.86rem" }}>
              No major training opportunities or mistakes flagged for this selection.
            </div>
          )}
          {reportTab === "training" && (studyReport.trainingOpportunities.length > 0 || (trainingStudy && trainingStudy.chaptersCount > 0)) && (
            <div style={{ display: "grid", gap: "10px" }}>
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
                  <strong style={{ fontSize: "0.86rem" }}>
                    Training Opportunities &amp; How to Fix
                  </strong>
                  <div style={{ fontSize: "0.73rem", color: "var(--muted)", marginTop: "2px" }}>
                    Concrete fix plans, sparring positions vs Maia-2, Lichess / Chess.com drill links, and an auto-generated multi-chapter Training Study (.pgn).
                  </div>
                </div>

                {trainingStudy && trainingStudy.chaptersCount > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    {studyCopiedNote && (
                      <span className="badge due" style={{ fontSize: "0.7rem" }}>
                        {studyCopiedNote}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ padding: "6px 11px", fontSize: "0.75rem" }}
                      onClick={() => {
                        const blob = new Blob([trainingStudy.pgn], {
                          type: "application/x-chess-pgn;charset=utf-8",
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "firstmove-sparring-study.pgn";
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                      }}
                    >
                      ⬇ Download Sparring Study ({trainingStudy.chaptersCount} ch.)
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ padding: "5px 9px", fontSize: "0.74rem" }}
                      onClick={async () => {
                        try {
                          if (!navigator.clipboard) throw new Error("Clipboard unavailable");
                          await navigator.clipboard.writeText(trainingStudy.pgn);
                          setStudyCopiedNote("Copied Study PGN (ready for Lichess Study Import)");
                        } catch {
                          setStudyCopiedNote("Clipboard blocked — use Download Sparring Study");
                        }
                        setTimeout(() => setStudyCopiedNote(null), 3000);
                      }}
                    >
                      Copy Study PGN
                    </button>
                    <button
                      type="button"
                      className="btn-ghost accent"
                      style={{ padding: "5px 9px", fontSize: "0.74rem" }}
                      onClick={() => setShowStudyPreview((v) => !v)}
                    >
                      {showStudyPreview ? "Hide Chapters" : `Study Chapters (${trainingStudy.chaptersCount})`}
                    </button>
                  </div>
                )}
              </div>

              {showStudyPreview && trainingStudy && trainingStudy.chaptersCount > 0 && (
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg)",
                    border: "1px solid var(--border)",
                    display: "grid",
                    gap: "8px",
                  }}
                >
                  <div style={{ fontSize: "0.76rem", color: "var(--text-soft)" }}>
                    <strong>Generated Study:</strong> {trainingStudy.chaptersCount} sparring chapters across{" "}
                    {trainingStudy.gamesCovered} game{trainingStudy.gamesCovered === 1 ? "" : "s"}. Import the downloaded{" "}
                    <code>.pgn</code> into Lichess Studies (<em>Create study → Import PGN</em>) or click <strong>Spar vs Maia-2</strong> on any chapter below:
                  </div>
                  <div style={{ display: "grid", gap: "5px", maxHeight: "220px", overflowY: "auto" }}>
                    {trainingStudy.chapterSummaries.map((ch) => (
                      <div
                        key={ch.chapterNumber}
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "6px",
                          padding: "6px 8px",
                          borderRadius: "6px",
                          background: "var(--bg-inset)",
                          border: "1px solid var(--border)",
                          fontSize: "0.74rem",
                        }}
                      >
                        <div style={{ minWidth: "200px", flex: 1 }}>
                          <strong className="mono" style={{ color: "var(--accent)", marginRight: "6px" }}>
                            Ch.{ch.chapterNumber}
                          </strong>
                          <span>{ch.chapterTitle}</span>
                        </div>
                        {onSparPosition && (
                          <button
                            type="button"
                            className="btn-ghost good"
                            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
                            onClick={() =>
                              onSparPosition({
                                id: Date.now(),
                                fen: ch.fenBefore,
                                orientation: ch.color === "b" ? "black" : "white",
                                title: ch.chapterTitle,
                                detail: `Game mistake highlighted: ${ch.moveLabel} (-${ch.winLoss.toFixed(1)}% win · ${ch.category}). Find a stronger continuation vs Maia-2!`,
                              })
                            }
                          >
                            ⚔ Spar vs Maia-2 →
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: "grid", gap: "8px" }}>
                {saveRepMsg && (
                  <div className="badge due" style={{ width: "fit-content", fontSize: "0.74rem" }}>
                    {saveRepMsg}
                  </div>
                )}
                {studyReport.trainingOpportunities.map((opp) => (
                  <div
                    key={opp.id}
                    style={{
                      display: "grid",
                      gap: "7px",
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "8px",
                      }}
                    >
                      <div style={{ display: "grid", gap: "2px", minWidth: "220px", flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <span
                            className="badge mono"
                            style={{
                              fontSize: "0.65rem",
                              textTransform: "uppercase",
                              color:
                                opp.priority === "high"
                                  ? "var(--bad)"
                                  : opp.priority === "medium"
                                    ? "var(--warn)"
                                    : "var(--text-soft)",
                            }}
                          >
                            {opp.priority}
                          </span>
                          <span className="badge eco" style={{ fontSize: "0.66rem" }}>
                            {opp.category}
                          </span>
                          <strong className="mono" style={{ fontSize: "0.78rem" }}>
                            {opp.title}
                          </strong>
                        </div>
                        <span style={{ fontSize: "0.74rem", color: "var(--muted)" }}>{opp.actionHint}</span>
                      </div>

                      {opp.moment && (
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", flexShrink: 0 }}>
                          {onSparPosition && (
                            <button
                              type="button"
                              className="btn-ghost good"
                              style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                              onClick={() =>
                                onSparPosition({
                                  id: Date.now(),
                                  fen: opp.moment!.fenBefore,
                                  orientation: opp.moment!.color === "b" ? "black" : "white",
                                  title: `${opp.moment!.gameTitle} · Move ${opp.moment!.moveNum}`,
                                  detail: `How to fix: ${opp.howToFix[0] ?? opp.actionHint}`,
                                })
                              }
                            >
                              ⚔ Spar vs Maia-2
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ghost accent"
                            style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                            onClick={() => jumpToMoment(opp.moment!)}
                          >
                            Inspect →
                          </button>
                          {selectedRepId &&
                            analyzedGames[opp.moment.gameIndex]?.moves[0]?.fenBefore.startsWith(
                              START_FEN_PREFIX
                            ) && (
                              <button
                                type="button"
                                className="btn-ghost"
                                disabled={savingToRep}
                                style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                                onClick={() =>
                                  handleSaveMomentToRepertoire(
                                    opp.moment!.movesUciPrefix,
                                    opp.actionHint
                                  )
                                }
                              >
                                + Save Line
                              </button>
                            )}
                        </div>
                      )}
                    </div>

                    {opp.howToFix.length > 0 && (
                      <ul
                        style={{
                          margin: 0,
                          paddingLeft: "18px",
                          fontSize: "0.75rem",
                          color: "var(--text-soft)",
                          display: "grid",
                          gap: "2px",
                        }}
                      >
                        {opp.howToFix.map((tip, i) => (
                          <li key={i}>{tip}</li>
                        ))}
                      </ul>
                    )}

                    {opp.resources.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                        <span style={{ fontSize: "0.71rem", color: "var(--muted)" }}>Practice resources:</span>
                        {opp.resources.map((res) => (
                          <a
                            key={res.url}
                            href={res.url}
                            target="_blank"
                            rel="noreferrer"
                            className="badge"
                            style={{
                              fontSize: "0.7rem",
                              textDecoration: "none",
                              color:
                                res.platform === "lichess"
                                  ? "var(--accent)"
                                  : "var(--info)",
                            }}
                          >
                            {res.label} ↗
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Board Inspector Tab */}
      {reportTab === "board" && analyzedMoves.length > 0 && (
        <div className="surface-card" style={{ display: "grid", gap: "16px" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
              paddingBottom: "10px",
              borderBottom: "1px solid var(--border)",
            }}
          >
            <div style={{ display: "grid", gap: "2px" }}>
              <strong style={{ fontSize: "0.94rem" }}>
                {headers.ChapterName ?? headers.Opening ?? headers.Event ?? "Analyzed Game"}
              </strong>
              <span className="mono" style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
                ♔ {headers.White ?? "White"} ({summary?.whiteAccuracy ?? 0}% · {summary?.whiteAcpl ?? 0} ACPL) vs{" "}
                ♚ {headers.Black ?? "Black"} ({summary?.blackAccuracy ?? 0}% · {summary?.blackAcpl ?? 0} ACPL)
              </span>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
              {analyzedGames.length > 1 && (
                <select
                  className="select-input"
                  value={activeGameIdx}
                  onChange={(e) => {
                    setActiveGameIdx(Number(e.target.value));
                    setSelectedIdx(0);
                  }}
                  style={{ width: "auto", padding: "5px 10px", fontSize: "0.78rem" }}
                  aria-label="Select analyzed game"
                >
                  {analyzedGames.map((g, idx) => (
                    <option key={g.index} value={idx}>
                      Game #{idx + 1}: {g.title}
                    </option>
                  ))}
                </select>
              )}
              {summary?.firstDeviationPly !== null && summary?.firstDeviationPly !== undefined && (
                <button
                  type="button"
                  className="badge eco"
                  onClick={() => setSelectedIdx(summary.firstDeviationPly! - 1)}
                >
                  1st Deviation: Ply {summary.firstDeviationPly}
                </button>
              )}
            </div>
          </div>

          <div className="analysis-board-grid">
            {/* Left Column: Board + Controls + Win% Sparkline */}
            <div style={{ display: "grid", gap: "10px" }}>
              <div className="board-stage">
                <div
                  className={`eval-bar-track ${orientation === "black" ? "flipped" : ""}`}
                  title={`Stockfish eval (White perspective): ${formatStockfishScore(activeEval)}`}
                >
                  <div className="eval-bar-white" style={{ height: `${whitePct}%` }} />
                  <div className="eval-bar-midline" />
                </div>
                <div ref={boardRef} className="board-frame" />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={selectedIdx <= -1}
                    onClick={() => setSelectedIdx((i) => Math.max(-1, i - 1))}
                  >
                    ← Prev
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={selectedIdx >= analyzedMoves.length - 1}
                    onClick={() => setSelectedIdx((i) => Math.min(analyzedMoves.length - 1, i + 1))}
                  >
                    Next →
                  </button>
                </div>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
                >
                  Flip ({orientation})
                </button>
              </div>

              {chartPoints && (
                <div style={{ display: "grid", gap: "4px" }}>
                  <div style={{ fontSize: "0.71rem", color: "var(--muted)" }}>
                    Win% Timeline (← / → keys to step)
                  </div>
                  <svg
                    viewBox="0 0 460 64"
                    preserveAspectRatio="none"
                    style={{
                      width: "100%",
                      height: "54px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <line x1="0" y1="32" x2="460" y2="32" stroke="rgba(148,163,184,0.22)" strokeDasharray="3 3" />
                    <polyline
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="2"
                      points={chartPoints}
                    />
                    {selectedIdx >= 0 && analyzedMoves[selectedIdx] && (
                      <circle
                        cx={(((selectedIdx + 1) / analyzedMoves.length) * 460).toFixed(1)}
                        cy={(((100 - analyzedMoves[selectedIdx].winPctAfter) / 100) * 64).toFixed(1)}
                        r="4"
                        fill="var(--good)"
                      />
                    )}
                  </svg>
                </div>
              )}
            </div>

            {/* Right Column: Move List + Active Move Feedback + Maia-2 + AI Coach */}
            <div style={{ display: "grid", gap: "12px", alignContent: "start" }}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "5px",
                  padding: "10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--bg-inset)",
                  border: "1px solid var(--border)",
                  maxHeight: "175px",
                  overflowY: "auto",
                }}
              >
                {analyzedMoves.map((m, idx) => {
                  const badge = CLASS_BADGE[m.classification];
                  const isSel = idx === selectedIdx;
                  const numLabel = m.color === "w" ? `${m.moveNum}. ` : "";
                  return (
                    <button
                      key={m.ply}
                      type="button"
                      onClick={() => setSelectedIdx(idx)}
                      className="mono"
                      style={{
                        padding: "3px 7px",
                        borderRadius: "5px",
                        fontSize: "0.76rem",
                        border: isSel ? "1px solid var(--accent)" : "1px solid transparent",
                        background: isSel ? "var(--accent-soft)" : "transparent",
                        color: badge.color,
                        fontWeight: isSel || m.classification === "blunder" || m.classification === "mistake" ? 700 : 500,
                      }}
                    >
                      {numLabel}
                      {m.san}
                      {m.classification === "inaccuracy" || m.classification === "mistake" || m.classification === "blunder"
                        ? badge.symbol
                        : ""}
                    </button>
                  );
                })}
              </div>

          {activeMove && (
            <>
              <div
                className={`feedback-card ${
                  activeMove.classification === "blunder" || activeMove.classification === "mistake"
                    ? "incorrect"
                    : activeMove.classification === "best"
                      ? "correct"
                      : activeMove.classification === "inaccuracy"
                        ? "revealed"
                        : ""
                }`}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong className="mono" style={{ color: CLASS_BADGE[activeMove.classification].color }}>
                      {activeMove.color === "w" ? `${activeMove.moveNum}.` : `${activeMove.moveNum}...`}{" "}
                      {activeMove.san} {CLASS_BADGE[activeMove.classification].symbol}
                    </strong>
                    <span className="badge" style={{ fontSize: "0.72rem", color: CLASS_BADGE[activeMove.classification].color }}>
                      {CLASS_BADGE[activeMove.classification].label}
                    </span>
                    <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                      Win%{" "}
                      {Math.round(
                        activeMove.color === "w" ? activeMove.winPctBefore : 100 - activeMove.winPctBefore
                      )}
                      % →{" "}
                      {Math.round(
                        activeMove.color === "w" ? activeMove.winPctAfter : 100 - activeMove.winPctAfter
                      )}
                      %
                      {activeMove.winLoss >= 1 ? ` (-${activeMove.winLoss.toFixed(1)}%)` : ""}
                      {activeMove.cpLoss > 0 ? ` · -${activeMove.cpLoss} cp` : ""}
                    </span>
                  </div>

                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    {selectedRepId && activeGameIsStartPos && (activeMove.bestMoveUci || !activeMove.inBook) && (
                      <button
                        type="button"
                        className="btn-ghost good"
                        disabled={savingToRep}
                        onClick={handleSaveBestToRepertoire}
                        style={{ fontSize: "0.76rem" }}
                      >
                        {savingToRep
                          ? "Saving..."
                          : activeMove.bestMoveUci && activeMove.bestMoveUci !== activeMove.uci
                            ? `+ Save ${activeMove.bestMoveSan ?? "Best"} to Repertoire`
                            : `+ Save ${activeMove.san} to Repertoire`}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost accent"
                      disabled={coachLoading}
                      onClick={() => handleExplainMove(false)}
                      style={{ fontSize: "0.76rem" }}
                    >
                      {coachLoading ? "Explaining..." : `Explain ${activeMove.san}`}
                    </button>
                  </div>
                </div>

                {saveRepMsg && (
                  <div className="badge due" style={{ width: "fit-content", fontSize: "0.74rem" }}>
                    {saveRepMsg}
                  </div>
                )}

                <div className="engine-grid" style={{ marginTop: "4px" }}>
                  <div className="engine-subcard" style={{ gap: "4px" }}>
                    <span style={{ fontSize: "0.72rem", color: "var(--muted)", fontWeight: 600 }}>
                      Played Move
                    </span>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                      <strong className="mono" style={{ fontSize: "0.94rem" }}>
                        {activeMove.san}
                      </strong>
                      <span className="mono" style={{ fontSize: "0.8rem", color: "var(--text-soft)" }}>
                        {formatStockfishScore(activeMove.evalBeforeWhite)} →{" "}
                        {formatStockfishScore(activeMove.evalAfterWhite)}
                      </span>
                    </div>
                  </div>

                  <div className="engine-subcard" style={{ gap: "4px" }}>
                    <span style={{ fontSize: "0.72rem", color: "var(--muted)", fontWeight: 600 }}>
                      Stockfish 19 Best Line (d{activeMove.evalBeforeWhite.depth || depth})
                    </span>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                      <strong className="mono" style={{ fontSize: "0.94rem", color: "var(--good)" }}>
                        {activeMove.bestMoveSan ?? activeMove.bestMoveUci ?? "—"}
                      </strong>
                      {activeMove.bestPvSteps.length > 0 && (
                        <div style={{ display: "flex", gap: "4px" }}>
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: "2px 6px", fontSize: "0.7rem" }}
                            onClick={() =>
                              setPvStepIdx((idx) =>
                                idx === null ? 0 : Math.min(activeMove.bestPvSteps.length - 1, idx + 1)
                              )
                            }
                          >
                            {pvStepIdx === null ? "Preview PV →" : "Step PV →"}
                          </button>
                          {pvStepIdx !== null && (
                            <button
                              type="button"
                              className="btn-ghost accent"
                              style={{ padding: "2px 6px", fontSize: "0.7rem" }}
                              onClick={() => setPvStepIdx(null)}
                            >
                              Played
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {activeMove.bestPvSteps.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                        {activeMove.bestPvSteps.map((step, i) => (
                          <button
                            key={`${step.uci}-${i}`}
                            type="button"
                            onClick={() => setPvStepIdx(i)}
                            className="mono"
                            style={{
                              padding: "1px 5px",
                              borderRadius: "4px",
                              fontSize: "0.72rem",
                              border: pvStepIdx === i ? "1px solid var(--good)" : "1px solid transparent",
                              background: pvStepIdx === i ? "var(--good-soft)" : "transparent",
                              color: pvStepIdx === i ? "var(--good)" : "var(--text-soft)",
                            }}
                          >
                            {step.san}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {activeMove.inBook && (
                  <div style={{ fontSize: "0.78rem", color: "var(--good)" }}>
                    In repertoire{activeMove.theoryComment ? `: ${activeMove.theoryComment}` : "."}
                  </div>
                )}
                {activeMove.bookDeviation && (
                  <div style={{ fontSize: "0.78rem", color: "var(--accent)" }}>
                    Deviated from repertoire — expected{" "}
                    <strong className="mono">
                      {activeMove.bookDeviation.expectedSans.join(" / ")}
                    </strong>
                    {activeMove.theoryComment ? ` (${activeMove.theoryComment})` : ""}
                  </div>
                )}
              </div>

              {/* Maia-2 Human Policy & Neural Architecture Panel */}
              <div className="engine-subcard" style={{ gap: "10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <strong style={{ fontSize: "0.84rem" }}>
                      Maia-2 Neural Network ({elo} Elo)
                    </strong>
                    {maiaWinProb !== null && (
                      <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                        Value Head Win: {(maiaWinProb * 100).toFixed(0)}%
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ padding: "3px 8px", fontSize: "0.72rem" }}
                    onClick={() => setShowInternals((v) => !v)}
                  >
                    {showInternals ? "Hide Neural Internals" : "Neural Engine Internals"}
                  </button>
                </div>

                {maiaPredictions.length > 0 ? (
                  <div style={{ display: "grid", gap: "6px" }}>
                    {maiaPredictions.slice(0, 4).map((pred) => {
                      const isPlayed = pred.uci === activeMove.uci;
                      const isBest = pred.uci === activeMove.bestMoveUci;
                      const pct = Math.round(pred.probability * 100);
                      return (
                        <div key={pred.uci} style={{ display: "grid", gap: "2px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem" }}>
                            <span className="mono" style={{ fontWeight: isPlayed ? 700 : 500, color: isBest ? "var(--good)" : isPlayed ? "var(--accent)" : "var(--text)" }}>
                              {pred.san}
                              {isPlayed ? " (played)" : ""}
                              {isBest ? " ★" : ""}
                            </span>
                            <span className="mono" style={{ color: "var(--muted)" }}>{pct}%</span>
                          </div>
                          <div className="maia-bar-track">
                            <div
                              className={`maia-bar-fill ${isBest ? "expected" : ""}`}
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                    {engineStatus.maia === "ready"
                      ? "Evaluating human move policy..."
                      : engineStatus.maiaMessage ?? `Maia-2 status: ${engineStatus.maia}`}
                  </div>
                )}

                {showInternals && (
                  <div
                    className="mono"
                    style={{
                      padding: "10px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      fontSize: "0.72rem",
                      color: "var(--text-soft)",
                      display: "grid",
                      gap: "5px",
                      lineHeight: 1.5,
                    }}
                  >
                    <div>
                      <strong style={{ color: "var(--accent)" }}>Maia-2 ONNX (maia2-rapid.fp16.onnx):</strong>{" "}
                      Input <code>boards [1, 18, 8, 8]</code> (
                      {activeMove.color === "b" ? "Mirrored Black->White frame" : "Standard White frame"}
                      ), <code>elo_self=elo_oppo=bucket[{eloToBucketIndex(elo)}]</code> ({elo} Elo)
                    </div>
                    <div>
                      <strong>Trunk &amp; Heads:</strong> Chess CNN + Elo-conditioned ViT →{" "}
                      <code>/inner/last_ln/LayerNormalization_output_0 [1, 1024]</code> → Policy{" "}
                      <code>fc_1 [1024→1880]</code> (masked softmax over {legalMoveCount} legal moves) + Value{" "}
                      <code>fc_3_1 [1024→128]→ReLU→fc_3 [128→1]</code>
                    </div>
                    <div>
                      <strong style={{ color: "var(--good)" }}>Stockfish 19 WASM:</strong>{" "}
                      NNUE + alpha-beta search (d{activeMove.evalBeforeWhite.depth || depth}) → White-normalized eval{" "}
                      <code>{formatStockfishScore(activeMove.evalAfterWhite)}</code> → Lichess win% curve{" "}
                      <code>2/(1+exp(-0.00368208*cp))-1</code>
                    </div>
                  </div>
                )}
              </div>

              {(coachError || coachData) && (
                <div className="engine-subcard" style={{ gap: "8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <strong style={{ fontSize: "0.86rem" }}>Move Explanation</strong>
                      {coachData?.coaching.source && (
                        <span className="badge due" style={{ fontSize: "0.68rem" }}>
                          {coachData.coaching.source === "gemini"
                            ? "Gemini"
                            : coachData.coaching.source === "openai"
                              ? "OpenAI"
                              : "Neuro-Symbolic"}
                        </span>
                      )}
                      {coachData?.cached && (
                        <span className="badge eco" style={{ fontSize: "0.68rem" }}>
                          Cached
                        </span>
                      )}
                    </div>
                    {coachData && (
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ padding: "2px 8px", fontSize: "0.7rem" }}
                        disabled={coachLoading}
                        onClick={() => handleExplainMove(true)}
                      >
                        Regenerate
                      </button>
                    )}
                  </div>

                  {coachError && (
                    <div style={{ color: "var(--bad)", fontSize: "0.8rem" }}>{coachError}</div>
                  )}

                  {coachData && (
                    <div style={{ display: "grid", gap: "8px" }}>
                      <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-soft)", lineHeight: 1.5 }}>
                        {coachData.coaching.summary}
                      </p>
                      {coachData.coaching.human_trap_analysis && (
                        <div style={{ padding: "7px 10px", borderRadius: "var(--radius-sm)", background: "var(--accent-soft)", fontSize: "0.8rem", color: "var(--text-soft)" }}>
                          <strong style={{ color: "var(--accent)" }}>Human Instinct:</strong>{" "}
                          {coachData.coaching.human_trap_analysis}
                        </div>
                      )}
                      <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "0.8rem", color: "var(--text-soft)", display: "grid", gap: "3px" }}>
                        {coachData.coaching.strategic_ideas.map((idea, idx) => (
                          <li key={idx}>{idea}</li>
                        ))}
                      </ul>
                      <div style={{ fontSize: "0.76rem", color: "var(--muted)" }}>
                        <strong>Pawn Structure:</strong> {coachData.coaching.pawn_structure}
                      </div>
                      {coachData.similar_positions.length > 0 && (
                        <div style={{ display: "grid", gap: "4px" }}>
                          <div style={{ fontSize: "0.72rem", color: "var(--muted)", fontWeight: 600 }}>
                            Similar Repertoire Structures (Maia-2 Neural · pgvector)
                          </div>
                          {coachData.similar_positions.map((pos) => (
                            <div key={pos.node_id} style={{ display: "flex", justifyContent: "space-between", fontSize: "0.76rem", padding: "5px 8px", borderRadius: "4px", background: "var(--bg)" }}>
                              <span>
                                <strong className="mono" style={{ color: "var(--accent)" }}>{pos.move_san}</strong>{" "}
                                {pos.opening_name ?? pos.repertoire_title}
                              </span>
                              <span className="badge due mono" style={{ fontSize: "0.68rem" }}>
                                {Math.round(pos.similarity * 100)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
            </div>
          </div>
        </div>
      )}

      {/* Executive Summary at the end of the analysis */}
      {analyzedGames.length > 0 && (
        <GamesReportTable
          analyzedGames={analyzedGames}
          focusMode={focusMode}
          onSelectGame={(idx) => {
            const pos = analyzedGames.findIndex((g) => g.index === idx);
            if (pos >= 0) {
              setActiveGameIdx(pos);
              setSelectedIdx(0);
              setReportTab("board");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
        />
      )}

      {studyReport && executiveSummary && (
        <div
          className="surface-card"
          style={{ display: "grid", gap: "14px", borderTop: "3px solid var(--accent)" }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "flex-start",
              gap: "8px",
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: "1rem" }}>Executive Summary</h3>
              <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: "3px" }}>
                {executiveSummary.headline}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span className="badge eco mono" style={{ fontSize: "0.7rem" }}>
                {studyReport.totalGames} {studyReport.totalGames === 1 ? "Game" : "Games"} ·{" "}
                {executiveSummary.resources.length} Resources
              </span>
              {markdownReport && (
                <button
                  type="button"
                  className="btn-ghost accent"
                  style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                  onClick={() => {
                    const blob = new Blob([markdownReport.markdown], {
                      type: "text/markdown;charset=utf-8",
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = markdownReport.filename;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    setMarkdownCopiedNote(`Saved ${markdownReport.filename}`);
                    setTimeout(() => setMarkdownCopiedNote(null), 3000);
                  }}
                  title="Download all game analysis findings as a Markdown (.md) file"
                >
                  ⬇ Export .md
                </button>
              )}
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: "12px",
            }}
          >
            <div className="engine-subcard" style={{ gap: "6px" }}>
              <strong style={{ fontSize: "0.84rem", color: "var(--good)" }}>
                Strengths &amp; Highlights
              </strong>
              {executiveSummary.strengths.length > 0 ? (
                <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "0.8rem", color: "var(--text-soft)", display: "grid", gap: "4px", lineHeight: 1.45 }}>
                  {executiveSummary.strengths.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              ) : (
                <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                  Analyze more moves to surface phase and opening strengths.
                </div>
              )}
            </div>

            <div className="engine-subcard" style={{ gap: "8px" }}>
              <strong style={{ fontSize: "0.84rem", color: "var(--bad)" }}>
                Priority Issues to Fix
              </strong>
              {executiveSummary.detailedPriorityIssues.length > 0 ? (
                <div style={{ display: "grid", gap: "8px" }}>
                  {executiveSummary.detailedPriorityIssues.map((issue, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: "9px 11px",
                        borderRadius: "8px",
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                        display: "grid",
                        gap: "5px",
                      }}
                    >
                      <strong style={{ fontSize: "0.82rem" }}>{issue.title}</strong>
                      <div style={{ fontSize: "0.78rem", color: "var(--text-soft)", lineHeight: 1.45 }}>
                        {issue.summary}
                      </div>
                      <div style={{ fontSize: "0.76rem", color: "var(--muted)", lineHeight: 1.4 }}>
                        <strong>Next step:</strong> {issue.advice}
                      </div>
                      {issue.examples.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "2px" }}>
                          {issue.examples.map((ex, eIdx) => (
                            <span
                              key={eIdx}
                              className="badge mono"
                              style={{ fontSize: "0.7rem", fontWeight: 500, gap: "4px" }}
                            >
                              <strong>{ex.label}</strong>
                              <span>{ex.played}</span>
                              {ex.best && (
                                <span style={{ color: "var(--good)" }}>→ {ex.best}</span>
                              )}
                              <span style={{ color: "var(--muted)" }}>{ex.lossText}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                  No major recurring issues detected across these games.
                </div>
              )}
            </div>
          </div>

          {executiveSummary.keyFindings.length > 0 && (
            <div className="engine-subcard" style={{ gap: "6px" }}>
              <strong style={{ fontSize: "0.84rem" }}>Key Findings Across All Games</strong>
              <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "0.8rem", color: "var(--text-soft)", display: "grid", gap: "4px", lineHeight: 1.45 }}>
                {executiveSummary.keyFindings.map((finding, idx) => (
                  <li key={idx}>{finding}</li>
                ))}
              </ul>
            </div>
          )}

          {executiveSummary.gameFindings.length > 0 && (
            <div style={{ display: "grid", gap: "6px" }}>
              <strong style={{ fontSize: "0.84rem" }}>Findings by Game</strong>
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th style={{ width: "36px" }}>#</th>
                      <th>Game</th>
                      <th>Color</th>
                      <th>Result</th>
                      <th style={{ textAlign: "right" }}>Acc</th>
                      <th>Errors</th>
                      <th>Finding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {executiveSummary.gameFindings.map((g) => (
                      <tr key={`exec-g-${g.gameIndex}`}>
                        <td className="mono">{g.gameIndex + 1}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{g.title}</div>
                          <div style={{ fontSize: "0.72rem", color: "var(--muted)" }}>{g.opening}</div>
                        </td>
                        <td>{g.sideLabel}</td>
                        <td className="mono">{g.resultDisplay}</td>
                        <td className="mono" style={{ textAlign: "right" }}>
                          {g.accuracy !== null ? `${g.accuracy}%` : "—"}
                        </td>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          {g.blunders}?? · {g.mistakes}? · {g.inaccuracies}?!
                        </td>
                        <td style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>{g.finding}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div style={{ display: "grid", gap: "10px" }}>
            <strong style={{ fontSize: "0.84rem" }}>Resources to Fix the Issues</strong>
            {executiveSummary.resourcesByGame.length > 0 ? (
              <div style={{ display: "grid", gap: "10px" }}>
                {executiveSummary.resourcesByGame.map((group) => (
                  <div
                    key={`res-game-${group.gameIndex}`}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--border)",
                      background: "var(--bg-inset)",
                      display: "grid",
                      gap: "8px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "6px",
                        borderBottom: "1px solid var(--border)",
                        paddingBottom: "6px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span className="badge eco mono" style={{ fontSize: "0.7rem" }}>
                          G{group.gameIndex + 1}
                        </span>
                        <strong style={{ fontSize: "0.84rem" }}>
                          {group.title}
                        </strong>
                        {group.opening && (
                          <span style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
                            {group.opening}
                          </span>
                        )}
                      </div>
                      {group.resultDisplay && (
                        <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                          {group.resultDisplay}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                        gap: "8px",
                      }}
                    >
                      {group.resources.map((res) => (
                        <div
                          key={`${group.gameIndex}-${res.url}`}
                          style={{
                            padding: "9px 11px",
                            borderRadius: "var(--radius-sm)",
                            border: "1px solid var(--border)",
                            background: "var(--bg)",
                            display: "grid",
                            gap: "4px",
                          }}
                        >
                          <a
                            href={res.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              color: "var(--accent)",
                              fontWeight: 600,
                              fontSize: "0.8rem",
                              textDecoration: "none",
                            }}
                          >
                            {res.label} ↗
                          </a>
                          <div style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
                            Targets: {res.issues.join(" · ")}
                            {res.games.length > 0 ? (
                              <span className="mono"> · Moves: {res.games.join(", ")}</span>
                            ) : null}
                          </div>
                          <div style={{ fontSize: "0.75rem", color: "var(--text-soft)", lineHeight: 1.4 }}>
                            {res.actionTip}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                  gap: "8px",
                }}
              >
                {executiveSummary.resources.map((res) => (
                  <div
                    key={res.url}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      display: "grid",
                      gap: "4px",
                    }}
                  >
                    <a
                      href={res.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: "var(--accent)",
                        fontWeight: 600,
                        fontSize: "0.82rem",
                        textDecoration: "none",
                      }}
                    >
                      {res.label} ↗
                    </a>
                    <div style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
                      Targets: {res.issues.join(" · ")}
                    </div>
                    <div style={{ fontSize: "0.76rem", color: "var(--text-soft)", lineHeight: 1.4 }}>
                      {res.actionTip}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
