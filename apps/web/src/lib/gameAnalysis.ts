import { Chess } from "chess.js";
import { cleanCastlingFen } from "./chessTensor";
import type { StockfishEval } from "./engines";

export type MoveClassification =
  | "best"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder";

export type GamePhase = "opening" | "middlegame" | "endgame";

export type EndgameSubtype =
  | "Pawn Endgame"
  | "Rook Endgame"
  | "Minor-Piece Endgame"
  | "Queen Endgame"
  | "Mixed Endgame";

export interface ParsedGamePly {
  ply: number;
  moveNum: number;
  color: "w" | "b";
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  normFenBefore: string;
}

export interface ParsedGame {
  headers: Record<string, string>;
  initialFen: string;
  plies: ParsedGamePly[];
}

export interface ParsedMultiGameItem {
  index: number;
  title: string;
  pgn: string;
  parsed: ParsedGame;
}

export interface SkippedGameEntry {
  index: number;
  title: string;
  reason: string;
}

export interface MultiGameParseResult {
  games: ParsedMultiGameItem[];
  skipped: SkippedGameEntry[];
}

export interface PvStep {
  uci: string;
  san: string;
  fenAfter: string;
}

export interface AnalyzedMove extends ParsedGamePly {
  evalBeforeWhite: StockfishEval;
  evalAfterWhite: StockfishEval;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  bestPv: string[];
  bestPvSteps: PvStep[];
  winPctBefore: number;
  winPctAfter: number;
  winLoss: number;
  cpLoss: number;
  classification: MoveClassification;
  inBook: boolean;
  bookDeviation: {
    expectedSans: string[];
    expectedUcis: string[];
  } | null;
  theoryComment: string | null;
}

export interface GameSummaryStats {
  whiteAccuracy: number;
  blackAccuracy: number;
  whiteAcpl: number;
  blackAcpl: number;
  counts: {
    w: Record<MoveClassification, number>;
    b: Record<MoveClassification, number>;
  };
  firstDeviationPly: number | null;
}

export interface AnalyzedGameRecord {
  index: number;
  title: string;
  pgn: string;
  headers: Record<string, string>;
  summary: GameSummaryStats;
  moves: AnalyzedMove[];
}

export type StudyFocusMode =
  | { type: "both" }
  | { type: "color"; color: "w" | "b" }
  | { type: "player"; name: string };

export interface PhaseMoment {
  gameIndex: number;
  gameTitle: string;
  ply: number;
  moveNum: number;
  color: "w" | "b";
  san: string;
  bestMoveSan: string | null;
  bestMoveUci: string | null;
  bestPvSan: string[];
  fenBefore: string;
  phase: GamePhase;
  endgameSubtype: EndgameSubtype | null;
  classification: MoveClassification;
  winLoss: number;
  cpLoss: number;
  winPctBefore: number;
  opening: string;
  motifs: string[];
  movesUciPrefix: string[];
}

export interface PhaseSummary {
  phase: GamePhase;
  movesCount: number;
  accuracy: number | null;
  acpl: number;
  counts: Record<MoveClassification, number>;
  strengths: string[];
  topStrengthMoments: PhaseMoment[];
  weaknesses: PhaseMoment[];
}

export interface EndgameSubtypeSummary {
  subtype: EndgameSubtype;
  movesCount: number;
  accuracy: number;
  acpl: number;
  errorsCount: number;
}

export interface OpeningStudyStat {
  opening: string;
  eco: string | null;
  gamesCount: number;
  movesCount: number;
  accuracy: number;
  acpl: number;
  mistakesAndBlunders: number;
  deviationsCount: number;
  wins: number;
  losses: number;
  draws: number;
}

export type GameOutcomeType =
  | "win"
  | "loss"
  | "draw"
  | "unfinished"
  | "white_win"
  | "black_win";

export interface ErrorBreakdownCounts {
  inaccuracy: number;
  mistake: number;
  blunder: number;
  majorTotal: number;
  allTotal: number;
}

export interface OpeningGameRow {
  gameIndex: number;
  gameTitle: string;
  opening: string;
  eco: string | null;
  tournament: string;
  playerSide: "w" | "b" | null;
  whiteName: string;
  blackName: string;
  opponentName: string;
  rawResult: string;
  outcome: GameOutcomeType;
  resultDisplay: string;
  openingAccuracy: number | null;
  openingErrors: ErrorBreakdownCounts;
  accuracy: number | null;
  acpl: number;
  errorsCount: number;
  gameErrors: ErrorBreakdownCounts;
}

export interface WldStats {
  gamesCount: number;
  wins: number;
  losses: number;
  draws: number;
  unfinished: number;
  decidedGames: number;
  winPct: number;
  lossPct: number;
  drawPct: number;
  scorePct: number;
}

export interface TournamentWldStat extends WldStats {
  tournament: string;
  whiteSummary: WldStats;
  blackSummary: WldStats;
  accuracy: number | null;
}

export interface MostRepeatedPlayerInfo {
  name: string;
  gamesCount: number;
  totalGames: number;
}

export interface CrossGamePattern {
  id: string;
  title: string;
  severity: "strength" | "weakness" | "insight";
  count: number;
  description: string;
  examples: PhaseMoment[];
}

export interface TrainingResourceLink {
  label: string;
  platform: "lichess" | "chesscom" | "internal";
  url: string;
}

export interface TrainingOpportunity {
  id: string;
  priority: "high" | "medium" | "low";
  category: string;
  title: string;
  actionHint: string;
  howToFix: string[];
  resources: TrainingResourceLink[];
  moment: PhaseMoment | null;
}

export interface TrainingStudyChapterSummary {
  chapterNumber: number;
  gameIndex: number;
  gameTitle: string;
  opponentName: string;
  chapterTitle: string;
  moveLabel: string;
  category: string;
  winLoss: number;
  fenBefore: string;
  color: "w" | "b";
}

export interface TrainingStudyResult {
  pgn: string;
  chaptersCount: number;
  gamesCovered: number;
  chapterSummaries: TrainingStudyChapterSummary[];
}

export interface StudyAnalysisReport {
  totalGames: number;
  totalMovesEvaluated: number;
  overallAccuracy: number | null;
  overallAcpl: number;
  classificationCounts: Record<MoveClassification, number>;
  dominantPlayer: string | null;
  mostRepeatedPlayer: MostRepeatedPlayerInfo | null;
  perspectivePlayer: string | null;
  detectedPlayers: string[];
  detectedRepeatingPlayers: MostRepeatedPlayerInfo[];
  wldOverall: WldStats;
  wldByColor: {
    white: WldStats;
    black: WldStats;
  };
  wldByTournament: TournamentWldStat[];
  phaseBreakdown: Record<GamePhase, PhaseSummary>;
  endgameSubtypes: EndgameSubtypeSummary[];
  openingStats: OpeningStudyStat[];
  openingGameRows: OpeningGameRow[];
  patterns: CrossGamePattern[];
  trainingOpportunities: TrainingOpportunity[];
}

export interface ExecutiveSummaryResource {
  label: string;
  url: string;
  issues: string[];
  games: string[];
  actionTip: string;
}

export interface ExecutiveSummaryGameFinding {
  gameIndex: number;
  title: string;
  opponentName: string;
  sideLabel: string;
  resultDisplay: string;
  opening: string;
  accuracy: number | null;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  finding: string;
}

export interface ExecutiveSummaryIssueExample {
  gameIndex: number;
  label: string;
  played: string;
  best: string | null;
  lossText: string;
}

export interface ExecutiveSummaryDetailedIssue {
  title: string;
  summary: string;
  advice: string;
  examples: ExecutiveSummaryIssueExample[];
}

export interface ExecutiveSummaryGameResourceGroup {
  gameIndex: number;
  title: string;
  opponentName: string;
  opening: string;
  resultDisplay: string;
  resources: ExecutiveSummaryResource[];
}

export interface ExecutiveSummary {
  headline: string;
  keyFindings: string[];
  strengths: string[];
  priorityIssues: string[];
  detailedPriorityIssues: ExecutiveSummaryDetailedIssue[];
  gameFindings: ExecutiveSummaryGameFinding[];
  resources: ExecutiveSummaryResource[];
  resourcesByGame: ExecutiveSummaryGameResourceGroup[];
}

export const SAMPLE_GAME_PGN = `[Event "Caro-Kann Practice Game"]
[White "Opponent"]
[Black "Player"]
[ECO "B12"]
[Opening "Caro-Kann Defense"]
[Result "0-1"]

1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 5. Be2 c5 6. O-O Nc6 7. c3 Qb6 8. dxc5 Bxc5 9. b4 Be7 10. Be3 Qc7 11. Bd4 Nxd4 12. cxd4 Bxb4 13. Qa4+ Qc6 14. Qxb4 *`;

export function toNormalizedFen4(fen: string): string {
  return cleanCastlingFen(fen).split(/\s+/).slice(0, 4).join(" ");
}

/**
 * Splits a single-game or multi-game PGN (such as a Lichess study export)
 * into clean per-game chunks without breaking inside {comments} or (variations).
 */
export function splitPgnGames(pgnText: string): string[] {
  const normalized = pgnText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(
      /(^|[\s}])(1\s*-\s*0|0\s*-\s*1|1\/2\s*-\s*1\/2|½\s*-\s*½|\*)\s*(?=\[Event\s+")/gm,
      "$1$2\n\n"
    )
    .trim();
  if (!normalized) return [];

  const games: string[] = [];
  let currentLines: string[] = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let hasMovetext = false;

  const lines = normalized.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    const isEventTag = /^\[Event\s+"/.test(trimmed);
    const isTopLevelTag =
      braceDepth === 0 &&
      parenDepth === 0 &&
      (/^\[[A-Za-z0-9_]+\s+"/.test(trimmed) || (hasMovetext && isEventTag));

    if (isTopLevelTag && hasMovetext && currentLines.length > 0) {
      const chunk = currentLines.join("\n").trim();
      if (chunk) games.push(chunk);
      currentLines = [];
      hasMovetext = false;
      braceDepth = 0;
      parenDepth = 0;
    }

    currentLines.push(line);

    // Track brace/paren depth and non-header movetext presence across this line
    let inString = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (braceDepth > 0) {
        if (ch === "}") braceDepth -= 1;
        else if (ch === "{") braceDepth += 1;
        continue;
      }
      if (ch === ";") {
        // Rest of line is a comment outside braces/strings
        if (!inString) break;
      }
      if (inString) {
        if (ch === "\\" && i + 1 < line.length) {
          i += 1;
          continue;
        }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
      } else if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === '"') {
        inString = true;
      } else if (!isTopLevelTag && parenDepth === 0 && !/\s/.test(ch)) {
        hasMovetext = true;
      }
    }
  }

  if (currentLines.length > 0) {
    const tail = currentLines.join("\n").trim();
    if (tail) games.push(tail);
  }

  return games;
}

function normalizeResultToken(value: string): string {
  const trimmed = value.trim();
  if (/^1\/2\s*-\s*1\/2$/.test(trimmed) || /^½\s*-\s*½$/.test(trimmed)) return "1/2-1/2";
  if (/^1\s*-\s*0$/.test(trimmed)) return "1-0";
  if (/^0\s*-\s*1$/.test(trimmed)) return "0-1";
  return trimmed;
}

function sanitizeChunkForChessJs(chunk: string): string {
  const out: string[] = [];
  let braceDepth = 0;

  for (const rawLine of chunk.split("\n")) {
    const trimmedStart = rawLine.trimStart();
    if (braceDepth === 0 && trimmedStart.startsWith("[")) {
      // Normalize spaced [Result "1/2 - 1/2"] header values
      out.push(
        rawLine.replace(
          /^(\s*\[Result\s+")([^"]*)(".*)$/,
          (_m, pre: string, val: string, post: string) => `${pre}${normalizeResultToken(val)}${post}`
        )
      );
      continue;
    }

    let line = "";
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i];
      if (braceDepth > 0) {
        if (ch === "{") braceDepth += 1;
        else if (ch === "}") braceDepth -= 1;
        line += ch;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        line += ch;
        continue;
      }
      if (ch === ";") {
        // Strip bare rest-of-line comments outside braces
        break;
      }
      line += ch;
    }

    // Normalize spaced game termination markers (e.g. "1/2 - 1/2" -> "1/2-1/2") outside comments
    if (braceDepth === 0) {
      line = line.replace(
        /(^|[\s})])(1\/2\s*-\s*1\/2|½\s*-\s*½|1\s*-\s*0|0\s*-\s*1)(?=$|[\s{])/g,
        (_m, pre: string, tok: string) => `${pre}${normalizeResultToken(tok)}`
      );
    }

    out.push(line);
  }

  return out.join("\n").trim();
}

function loadSingleChunkWithFallback(chunk: string): Chess {
  const chess = new Chess();
  try {
    chess.loadPgn(chunk, { strict: false });
    return chess;
  } catch {
    // Some study exports include spaced results ("1/2 - 1/2"), bare ';' comments, or unusual headers
    const sanitized = sanitizeChunkForChessJs(chunk);
    const retry = new Chess();
    retry.loadPgn(sanitized, { strict: false });
    return retry;
  }
}

function extractHeadersMap(chess: Chess, rawChunk?: string): Record<string, string> {
  const rawHeaders = chess.header();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v === "string" && v && v !== "?") {
      headers[k] = v;
    }
  }
  // Ensure custom study tags (and explicit [Result] overwritten by trailing *) are preserved
  if (rawChunk) {
    for (const line of rawChunk.split("\n")) {
      const m = line.trim().match(/^\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\]$/);
      if (
        m &&
        m[2] &&
        m[2] !== "?" &&
        (!headers[m[1]] || (m[1] === "Result" && headers.Result === "*" && m[2] !== "*"))
      ) {
        headers[m[1]] = m[2].replace(/\\"/g, '"');
      }
    }
  }
  if (headers.Result) {
    headers.Result = normalizeResultToken(headers.Result);
  }
  return headers;
}

function deriveGameTitle(headers: Record<string, string>, index: number): string {
  if (headers.ChapterName) {
    return headers.ChapterName;
  }
  if (headers.White && headers.Black) {
    const base = `${headers.White} vs ${headers.Black}`;
    return headers.Opening ? `${base} (${headers.Opening})` : base;
  }
  if (headers.Event && headers.Event !== "?") {
    return headers.Event;
  }
  return `Game ${index + 1}`;
}

export function parseSingleGamePgn(pgnChunk: string): ParsedGame {
  const trimmed = pgnChunk.trim();
  if (!trimmed) {
    throw new Error("Paste or upload a non-empty PGN game.");
  }

  const chess = loadSingleChunkWithFallback(trimmed);
  const verboseMoves = chess.history({ verbose: true });
  if (verboseMoves.length === 0) {
    throw new Error("No valid chess moves found in PGN.");
  }

  const headers = extractHeadersMap(chess, trimmed);
  const startParts = verboseMoves[0].before.split(/\s+/);
  const startTurn = startParts[1] === "b" ? 1 : 0;
  const startFullMove = Math.max(1, Number.parseInt(startParts[5] ?? "1", 10) || 1);
  const basePly = (startFullMove - 1) * 2 + startTurn;

  const plies: ParsedGamePly[] = verboseMoves.map((m, idx) => {
    const ply = basePly + idx + 1;
    return {
      ply,
      moveNum: Math.ceil(ply / 2),
      color: m.color,
      san: m.san,
      uci: `${m.from}${m.to}${m.promotion ?? ""}`,
      fenBefore: m.before,
      fenAfter: m.after,
      normFenBefore: toNormalizedFen4(m.before),
    };
  });

  return {
    headers,
    initialFen: plies[0].fenBefore,
    plies,
  };
}

export function parseMultiGamePgn(pgnText: string): MultiGameParseResult {
  const chunks = splitPgnGames(pgnText);
  if (chunks.length === 0) {
    throw new Error("Paste or upload a non-empty PGN game.");
  }

  const games: ParsedMultiGameItem[] = [];
  const skipped: SkippedGameEntry[] = [];

  chunks.forEach((chunk, rawIdx) => {
    let quickTitle = `Chapter ${rawIdx + 1}`;
    const headerMatch =
      chunk.match(/^\[ChapterName\s+"([^"]+)"\]/m) ??
      chunk.match(/^\[Event\s+"([^"]+)"\]/m);
    if (headerMatch?.[1] && headerMatch[1] !== "?") {
      quickTitle = headerMatch[1];
    }

    try {
      const parsed = parseSingleGamePgn(chunk);
      games.push({
        index: games.length,
        title: deriveGameTitle(parsed.headers, games.length),
        pgn: chunk,
        parsed,
      });
    } catch (err) {
      skipped.push({
        index: rawIdx + 1,
        title: quickTitle,
        reason: err instanceof Error ? err.message : "Could not parse chapter",
      });
    }
  });

  return { games, skipped };
}

export function parseGamePgn(pgnText: string): ParsedGame {
  const { games, skipped } = parseMultiGamePgn(pgnText);
  if (games.length > 0) {
    return games[0].parsed;
  }
  throw new Error(skipped[0]?.reason ?? "No valid chess moves found in PGN.");
}

/**
 * Converts a White-perspective StockfishEval into White's win percentage [0, 100].
 */
export function evalToWhiteWinPercent(ev: StockfishEval | null): number {
  if (!ev) return 50;
  if (ev.scoreType === "mate") {
    if (ev.scoreValue === 0) return 50;
    return ev.scoreValue > 0 ? 100 : 0;
  }
  const winChance = 2 / (1 + Math.exp(-0.00368208 * ev.scoreValue)) - 1;
  return Math.max(0, Math.min(100, 50 + 50 * winChance));
}

export function classifyMoveFromWinLoss(
  winPctBeforeWhite: number,
  winPctAfterWhite: number,
  color: "w" | "b",
  isBestMove: boolean
): { winLoss: number; classification: MoveClassification } {
  const beforeMover = color === "w" ? winPctBeforeWhite : 100 - winPctBeforeWhite;
  const afterMover = color === "w" ? winPctAfterWhite : 100 - winPctAfterWhite;
  const winLoss = Math.max(0, beforeMover - afterMover);

  if (isBestMove || winLoss < 2) {
    return { winLoss, classification: "best" };
  }
  if (winLoss < 5) {
    return { winLoss, classification: "good" };
  }
  if (winLoss < 10) {
    return { winLoss, classification: "inaccuracy" };
  }
  if (winLoss < 20) {
    return { winLoss, classification: "mistake" };
  }
  return { winLoss, classification: "blunder" };
}

export function computeAccuracyFromWinLosses(winLosses: number[]): number {
  if (winLosses.length === 0) return 100;
  const total = winLosses.reduce((sum, loss) => {
    const acc = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
    return sum + Math.max(0, Math.min(100, acc));
  }, 0);
  return Math.round((total / winLosses.length) * 10) / 10;
}

export function uciPvToSanSteps(fen: string, pvUcis: string[]): PvStep[] {
  const steps: PvStep[] = [];
  try {
    const chess = new Chess(fen);
    for (const uci of pvUcis) {
      if (!uci || uci.length < 4) break;
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!move) break;
      steps.push({
        uci,
        san: move.san,
        fenAfter: chess.fen(),
      });
    }
  } catch {
    return steps;
  }
  return steps;
}

export function evalToCappedCp(ev: StockfishEval | null): number {
  if (!ev) return 0;
  if (ev.scoreType === "mate") {
    if (ev.scoreValue === 0) return 0;
    return ev.scoreValue > 0 ? 1000 : -1000;
  }
  return Math.max(-1000, Math.min(1000, ev.scoreValue));
}

export function computeMoveCpLoss(
  evalBeforeWhite: StockfishEval,
  evalAfterWhite: StockfishEval,
  color: "w" | "b"
): number {
  const beforeCp = evalToCappedCp(evalBeforeWhite);
  const afterCp = evalToCappedCp(evalAfterWhite);
  const delta = color === "w" ? beforeCp - afterCp : afterCp - beforeCp;
  return Math.max(0, Math.round(delta));
}

function emptyCounts(): Record<MoveClassification, number> {
  return { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
}

export function summarizeAnalyzedGame(moves: AnalyzedMove[]): GameSummaryStats {
  const counts = { w: emptyCounts(), b: emptyCounts() };
  const losses = { w: [] as number[], b: [] as number[] };
  const cpLosses = { w: [] as number[], b: [] as number[] };
  let firstDeviationPly: number | null = null;

  for (const m of moves) {
    counts[m.color][m.classification] += 1;
    losses[m.color].push(m.winLoss);
    cpLosses[m.color].push(m.cpLoss);
    if (firstDeviationPly === null && m.bookDeviation !== null) {
      firstDeviationPly = m.ply;
    }
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

  return {
    whiteAccuracy: computeAccuracyFromWinLosses(losses.w),
    blackAccuracy: computeAccuracyFromWinLosses(losses.b),
    whiteAcpl: avg(cpLosses.w),
    blackAcpl: avg(cpLosses.b),
    counts,
    firstDeviationPly,
  };
}

function getBoardMaterialProfile(fen: string): {
  nonPawnMaterial: number;
  nonPawnCount: number;
  whiteQueens: number;
  blackQueens: number;
  rooks: number;
  minors: number;
  pawns: number;
  whiteKingOnE1: boolean;
  blackKingOnE8: boolean;
} {
  const boardPart = (fen.split(/\s+/)[0] ?? "").split("/");
  let nonPawnMaterial = 0;
  let nonPawnCount = 0;
  let whiteQueens = 0;
  let blackQueens = 0;
  let rooks = 0;
  let minors = 0;
  let pawns = 0;
  let whiteKingOnE1 = false;
  let blackKingOnE8 = false;

  boardPart.forEach((rankStr, rankIdx) => {
    let fileIdx = 0;
    for (const ch of rankStr) {
      if (/\d/.test(ch)) {
        fileIdx += Number.parseInt(ch, 10);
        continue;
      }
      if (ch === "K" && rankIdx === 7 && fileIdx === 4) whiteKingOnE1 = true;
      if (ch === "k" && rankIdx === 0 && fileIdx === 4) blackKingOnE8 = true;

      switch (ch.toLowerCase()) {
        case "q":
          nonPawnMaterial += 9;
          nonPawnCount += 1;
          if (ch === "Q") whiteQueens += 1;
          else blackQueens += 1;
          break;
        case "r":
          nonPawnMaterial += 5;
          nonPawnCount += 1;
          rooks += 1;
          break;
        case "b":
        case "n":
          nonPawnMaterial += 3;
          nonPawnCount += 1;
          minors += 1;
          break;
        case "p":
          pawns += 1;
          break;
        default:
          break;
      }
      fileIdx += 1;
    }
  });

  return {
    nonPawnMaterial,
    nonPawnCount,
    whiteQueens,
    blackQueens,
    rooks,
    minors,
    pawns,
    whiteKingOnE1,
    blackKingOnE8,
  };
}

export function detectMovePhase(fenBefore: string, ply: number): GamePhase {
  const profile = getBoardMaterialProfile(fenBefore);
  const noQueens = profile.whiteQueens === 0 && profile.blackQueens === 0;
  if (profile.nonPawnMaterial <= 24 || (noQueens && profile.nonPawnMaterial <= 26)) {
    return "endgame";
  }
  if (ply <= 20 && profile.nonPawnCount >= 12) {
    return "opening";
  }
  return "middlegame";
}

export function detectEndgameSubtype(fenBefore: string): EndgameSubtype {
  const p = getBoardMaterialProfile(fenBefore);
  const queens = p.whiteQueens + p.blackQueens;
  if (queens === 0 && p.rooks === 0 && p.minors === 0) return "Pawn Endgame";
  if (queens === 0 && p.rooks > 0 && p.minors === 0) return "Rook Endgame";
  if (queens === 0 && p.rooks === 0 && p.minors > 0) return "Minor-Piece Endgame";
  if (queens > 0 && p.rooks === 0 && p.minors === 0) return "Queen Endgame";
  return "Mixed Endgame";
}

function detectMoveMotifs(
  move: AnalyzedMove,
  phase: GamePhase,
  moverWinBefore: number
): string[] {
  const motifs: string[] = [];
  const profile = getBoardMaterialProfile(move.fenBefore);
  const bestSan = move.bestMoveSan ?? "";
  const playedSan = move.san;
  const isError =
    move.classification === "inaccuracy" ||
    move.classification === "mistake" ||
    move.classification === "blunder";

  if (move.bookDeviation !== null) {
    motifs.push("Theory Deviation");
  }

  if (isError) {
    if (bestSan.includes("x") && !playedSan.includes("x") && move.winLoss >= 6) {
      motifs.push("Missed Capture");
    }
    if ((bestSan.includes("+") || bestSan.includes("#")) && !playedSan.includes("+") && !playedSan.includes("#") && move.winLoss >= 6) {
      motifs.push("Missed Check / Mate");
    }
    if (
      (phase === "opening" || (phase === "middlegame" && move.ply <= 28)) &&
      ((move.color === "w" && profile.whiteKingOnE1) || (move.color === "b" && profile.blackKingOnE8)) &&
      move.winLoss >= 8
    ) {
      motifs.push("Uncastled King Safety");
    }
    if (moverWinBefore >= 70 && move.winLoss >= 10) {
      motifs.push("Dropped Winning Edge");
    } else if (moverWinBefore <= 40 && move.winLoss >= 12) {
      motifs.push("Collapsed Under Pressure");
    }
  } else if (moverWinBefore >= 68 && move.classification === "best") {
    motifs.push("Clean Conversion");
  }

  return motifs;
}

function buildWldStats(
  entries: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }>
): WldStats {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let unfinished = 0;
  for (const e of entries) {
    if (e.outcome === "win") wins += 1;
    else if (e.outcome === "loss") losses += 1;
    else if (e.outcome === "draw") draws += 1;
    else unfinished += 1;
  }
  const decidedGames = wins + losses + draws;
  const round1 = (v: number) => Math.round(v * 10) / 10;
  return {
    gamesCount: entries.length,
    wins,
    losses,
    draws,
    unfinished,
    decidedGames,
    winPct: decidedGames > 0 ? round1((wins / decidedGames) * 100) : 0,
    lossPct: decidedGames > 0 ? round1((losses / decidedGames) * 100) : 0,
    drawPct: decidedGames > 0 ? round1((draws / decidedGames) * 100) : 0,
    scorePct: decidedGames > 0 ? round1(((wins + 0.5 * draws) / decidedGames) * 100) : 0,
  };
}

function normalizeRawResult(raw: string | undefined): string {
  const s = (raw ?? "*").trim();
  if (s === "1-0" || s === "0-1" || s === "1/2-1/2") return s;
  if (s === "½-½") return "1/2-1/2";
  return "*";
}

export function summarizeStudyAnalysis(
  games: AnalyzedGameRecord[],
  focusMode: StudyFocusMode = { type: "both" }
): StudyAnalysisReport {
  const playerFrequency = new Map<string, { displayName: string; count: number }>();
  for (const g of games) {
    const seenInGame = new Set<string>();
    for (const key of ["White", "Black"] as const) {
      const name = g.headers[key]?.trim();
      if (!name || name === "?") continue;
      const lower = name.toLowerCase();
      if (lower === "player" || lower === "opponent" || seenInGame.has(lower)) continue;
      seenInGame.add(lower);
      const prev = playerFrequency.get(lower);
      playerFrequency.set(lower, {
        displayName: prev?.displayName ?? name,
        count: (prev?.count ?? 0) + 1,
      });
    }
  }

  const sortedPlayers = [...playerFrequency.values()].sort(
    (a, b) => b.count - a.count || a.displayName.localeCompare(b.displayName)
  );
  const detectedPlayers = sortedPlayers.map((p) => p.displayName);
  const detectedRepeatingPlayers: MostRepeatedPlayerInfo[] = sortedPlayers
    .filter((p) => p.count >= 2)
    .map((p) => ({ name: p.displayName, gamesCount: p.count, totalGames: games.length }));
  const topPlayer = sortedPlayers[0] ?? null;
  const mostRepeatedPlayer: MostRepeatedPlayerInfo | null = topPlayer
    ? { name: topPlayer.displayName, gamesCount: topPlayer.count, totalGames: games.length }
    : null;
  const dominantPlayer =
    topPlayer && games.length >= 2 && topPlayer.count >= 2 ? topPlayer.displayName : null;

  const perspectivePlayer =
    focusMode.type === "player"
      ? focusMode.name
      : focusMode.type === "both"
        ? dominantPlayer
        : null;
  const perspectiveLower = perspectivePlayer ? perspectivePlayer.trim().toLowerCase() : null;

  const isIncludedColor = (g: AnalyzedGameRecord, color: "w" | "b"): boolean => {
    if (focusMode.type === "both") return true;
    if (focusMode.type === "color") return focusMode.color === color;
    const target = focusMode.name.trim().toLowerCase();
    const wName = (g.headers.White ?? "").trim().toLowerCase();
    const bName = (g.headers.Black ?? "").trim().toLowerCase();
    if (color === "w" && wName === target) return true;
    if (color === "b" && bName === target) return true;
    return false;
  };

  const allWinLosses: number[] = [];
  const allCpLosses: number[] = [];
  const overallCounts = emptyCounts();

  const phaseAcc: Record<
    GamePhase,
    {
      winLosses: number[];
      cpLosses: number[];
      counts: Record<MoveClassification, number>;
      goodMoments: PhaseMoment[];
      weakMoments: PhaseMoment[];
    }
  > = {
    opening: { winLosses: [], cpLosses: [], counts: emptyCounts(), goodMoments: [], weakMoments: [] },
    middlegame: { winLosses: [], cpLosses: [], counts: emptyCounts(), goodMoments: [], weakMoments: [] },
    endgame: { winLosses: [], cpLosses: [], counts: emptyCounts(), goodMoments: [], weakMoments: [] },
  };

  const endgameMap = new Map<
    EndgameSubtype,
    { winLosses: number[]; cpLosses: number[]; errorsCount: number }
  >();

  const openingMap = new Map<
    string,
    {
      eco: string | null;
      gameIndices: Set<number>;
      winLosses: number[];
      cpLosses: number[];
      mistakesAndBlunders: number;
      deviationsCount: number;
      wins: number;
      losses: number;
      draws: number;
    }
  >();

  const openingGameRows: OpeningGameRow[] = [];
  const overallWldEntries: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }> = [];
  const whiteWldEntries: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }> = [];
  const blackWldEntries: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }> = [];
  const tournamentAccMap = new Map<
    string,
    {
      all: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }>;
      white: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }>;
      black: Array<{ outcome: "win" | "loss" | "draw" | "unfinished" }>;
      winLosses: number[];
    }
  >();

  const motifExamples = new Map<string, PhaseMoment[]>();
  const allCandidateWeakMoments: PhaseMoment[] = [];
  let includedGamesCount = 0;

  for (const g of games) {
    const openingName = g.headers.Opening ?? g.headers.ChapterName ?? g.headers.Event ?? "Unspecified Opening";
    const ecoCode = g.headers.ECO ?? null;
    const tournamentName = g.headers.StudyName || g.headers.Event || "Unspecified Tournament";
    const whiteName = g.headers.White?.trim() || "White";
    const blackName = g.headers.Black?.trim() || "Black";
    const rawResult = normalizeRawResult(g.headers.Result);

    const isHeroW = perspectiveLower !== null && whiteName.toLowerCase() === perspectiveLower;
    const isHeroB = perspectiveLower !== null && blackName.toLowerCase() === perspectiveLower;
    const playerSide: "w" | "b" | null =
      focusMode.type === "color"
        ? focusMode.color
        : isHeroW
          ? "w"
          : isHeroB
            ? "b"
            : null;
    if (
      (focusMode.type === "player" ||
        (focusMode.type === "both" && perspectiveLower !== null)) &&
      playerSide === null
    ) {
      continue;
    }
    includedGamesCount += 1;
    const opponentName =
      playerSide === "w"
        ? blackName
        : playerSide === "b"
          ? whiteName
          : `${whiteName} vs ${blackName}`;

    let outcome: GameOutcomeType = "unfinished";
    let resultDisplay = rawResult === "1/2-1/2" ? "Draw (½-½)" : rawResult;
    if (playerSide === "w") {
      if (rawResult === "1-0") {
        outcome = "win";
        resultDisplay = "Win (1-0)";
      } else if (rawResult === "0-1") {
        outcome = "loss";
        resultDisplay = "Loss (0-1)";
      } else if (rawResult === "1/2-1/2") {
        outcome = "draw";
        resultDisplay = "Draw (½-½)";
      }
    } else if (playerSide === "b") {
      if (rawResult === "0-1") {
        outcome = "win";
        resultDisplay = "Win (0-1)";
      } else if (rawResult === "1-0") {
        outcome = "loss";
        resultDisplay = "Loss (1-0)";
      } else if (rawResult === "1/2-1/2") {
        outcome = "draw";
        resultDisplay = "Draw (½-½)";
      }
    } else {
      if (rawResult === "1-0") {
        outcome = "white_win";
        resultDisplay = "White 1-0";
      } else if (rawResult === "0-1") {
        outcome = "black_win";
        resultDisplay = "Black 0-1";
      } else if (rawResult === "1/2-1/2") {
        outcome = "draw";
        resultDisplay = "Draw (½-½)";
      }
    }

    // Track W/L/D entries by perspective (or White vs Black win rate if no repeating hero)
    const tournAcc = tournamentAccMap.get(tournamentName) ?? {
      all: [],
      white: [],
      black: [],
      winLosses: [],
    };
    const asWld = (sideOutcome: GameOutcomeType): "win" | "loss" | "draw" | "unfinished" => {
      if (sideOutcome === "win" || sideOutcome === "white_win") return "win";
      if (sideOutcome === "loss" || sideOutcome === "black_win") return "loss";
      if (sideOutcome === "draw") return "draw";
      return "unfinished";
    };

    if (playerSide === "w") {
      const o = outcome === "win" || outcome === "loss" || outcome === "draw" ? outcome : "unfinished";
      overallWldEntries.push({ outcome: o });
      whiteWldEntries.push({ outcome: o });
      tournAcc.all.push({ outcome: o });
      tournAcc.white.push({ outcome: o });
    } else if (playerSide === "b") {
      const o = outcome === "win" || outcome === "loss" || outcome === "draw" ? outcome : "unfinished";
      overallWldEntries.push({ outcome: o });
      blackWldEntries.push({ outcome: o });
      tournAcc.all.push({ outcome: o });
      tournAcc.black.push({ outcome: o });
    } else {
      const wSide = rawResult === "1-0" ? "win" : rawResult === "0-1" ? "loss" : rawResult === "1/2-1/2" ? "draw" : "unfinished";
      const bSide = rawResult === "0-1" ? "win" : rawResult === "1-0" ? "loss" : rawResult === "1/2-1/2" ? "draw" : "unfinished";
      overallWldEntries.push({ outcome: asWld(outcome) });
      whiteWldEntries.push({ outcome: wSide });
      blackWldEntries.push({ outcome: bSide });
      tournAcc.all.push({ outcome: asWld(outcome) });
      tournAcc.white.push({ outcome: wSide });
      tournAcc.black.push({ outcome: bSide });
    }

    const gameWinLosses: number[] = [];
    const gameCpLosses: number[] = [];
    const gameErr = { inaccuracy: 0, mistake: 0, blunder: 0 };
    const openWinLosses: number[] = [];
    const openErr = { inaccuracy: 0, mistake: 0, blunder: 0 };

    for (let idx = 0; idx < g.moves.length; idx += 1) {
      const m = g.moves[idx];
      if (!isIncludedColor(g, m.color)) continue;

      const phase = detectMovePhase(m.fenBefore, m.ply);
      const moverWinBefore = m.color === "w" ? m.winPctBefore : 100 - m.winPctBefore;
      const motifs = detectMoveMotifs(m, phase, moverWinBefore);

      allWinLosses.push(m.winLoss);
      allCpLosses.push(m.cpLoss);
      overallCounts[m.classification] += 1;

      gameWinLosses.push(m.winLoss);
      gameCpLosses.push(m.cpLoss);
      if (m.classification === "inaccuracy") gameErr.inaccuracy += 1;
      else if (m.classification === "mistake") gameErr.mistake += 1;
      else if (m.classification === "blunder") gameErr.blunder += 1;

      if (phase === "opening") {
        openWinLosses.push(m.winLoss);
        if (m.classification === "inaccuracy") openErr.inaccuracy += 1;
        else if (m.classification === "mistake") openErr.mistake += 1;
        else if (m.classification === "blunder") openErr.blunder += 1;
      }
      tournAcc.winLosses.push(m.winLoss);

      const pBucket = phaseAcc[phase];
      pBucket.winLosses.push(m.winLoss);
      pBucket.cpLosses.push(m.cpLoss);
      pBucket.counts[m.classification] += 1;

      const prefixUcis = [
        ...g.moves.slice(0, idx).map((prev) => prev.uci),
        m.bestMoveUci ?? m.uci,
      ];

      const endgameSub = phase === "endgame" ? detectEndgameSubtype(m.fenBefore) : null;
      const moment: PhaseMoment = {
        gameIndex: g.index,
        gameTitle: g.title,
        ply: m.ply,
        moveNum: m.moveNum,
        color: m.color,
        san: m.san,
        bestMoveSan: m.bestMoveSan,
        bestMoveUci: m.bestMoveUci,
        bestPvSan: m.bestPvSteps.map((s) => s.san),
        fenBefore: m.fenBefore,
        phase,
        endgameSubtype: endgameSub,
        classification: m.classification,
        winLoss: m.winLoss,
        cpLoss: m.cpLoss,
        winPctBefore: moverWinBefore,
        opening: openingName,
        motifs,
        movesUciPrefix: prefixUcis,
      };

      if (m.classification === "best" && (m.cpLoss === 0 || moverWinBefore >= 55)) {
        pBucket.goodMoments.push(moment);
      }

      if (
        m.classification === "blunder" ||
        m.classification === "mistake" ||
        (m.classification === "inaccuracy" && (phase === "opening" || m.winLoss >= 7)) ||
        m.bookDeviation !== null
      ) {
        pBucket.weakMoments.push(moment);
      }

      if (m.classification === "mistake" || m.classification === "blunder" || m.winLoss >= 8 || m.bookDeviation !== null) {
        allCandidateWeakMoments.push(moment);
      }

      for (const motif of motifs) {
        const list = motifExamples.get(motif) ?? [];
        list.push(moment);
        motifExamples.set(motif, list);
      }

      if (phase === "endgame") {
        const subtype = detectEndgameSubtype(m.fenBefore);
        const subEntry = endgameMap.get(subtype) ?? { winLosses: [], cpLosses: [], errorsCount: 0 };
        subEntry.winLosses.push(m.winLoss);
        subEntry.cpLosses.push(m.cpLoss);
        if (m.classification === "mistake" || m.classification === "blunder") {
          subEntry.errorsCount += 1;
        }
        endgameMap.set(subtype, subEntry);
      }

      if (phase === "opening") {
        const opEntry = openingMap.get(openingName) ?? {
          eco: ecoCode,
          gameIndices: new Set<number>(),
          winLosses: [],
          cpLosses: [],
          mistakesAndBlunders: 0,
          deviationsCount: 0,
          wins: 0,
          losses: 0,
          draws: 0,
        };
        if (!opEntry.gameIndices.has(g.index)) {
          opEntry.gameIndices.add(g.index);
          const gameWld = asWld(outcome);
          if (gameWld === "win") opEntry.wins += 1;
          else if (gameWld === "loss") opEntry.losses += 1;
          else if (gameWld === "draw") opEntry.draws += 1;
        }
        opEntry.winLosses.push(m.winLoss);
        opEntry.cpLosses.push(m.cpLoss);
        if (m.classification === "mistake" || m.classification === "blunder") {
          opEntry.mistakesAndBlunders += 1;
        }
        if (m.bookDeviation !== null) {
          opEntry.deviationsCount += 1;
        }
        openingMap.set(openingName, opEntry);
      }
    }

    tournamentAccMap.set(tournamentName, tournAcc);

    const gameAcc =
      gameWinLosses.length > 0 ? computeAccuracyFromWinLosses(gameWinLosses) : null;
    const gameAcpl =
      gameCpLosses.length > 0
        ? Math.round(gameCpLosses.reduce((a, b) => a + b, 0) / gameCpLosses.length)
        : 0;
    const openingAcc =
      openWinLosses.length > 0 ? computeAccuracyFromWinLosses(openWinLosses) : null;
    const toErrSummary = (e: { inaccuracy: number; mistake: number; blunder: number }): ErrorBreakdownCounts => ({
      ...e,
      majorTotal: e.mistake + e.blunder,
      allTotal: e.inaccuracy + e.mistake + e.blunder,
    });
    const openingErrors = toErrSummary(openErr);
    const gameErrors = toErrSummary(gameErr);

    openingGameRows.push({
      gameIndex: g.index,
      gameTitle: g.title,
      opening: openingName,
      eco: ecoCode,
      tournament: tournamentName,
      playerSide,
      whiteName,
      blackName,
      opponentName,
      rawResult,
      outcome,
      resultDisplay,
      openingAccuracy: openingAcc,
      openingErrors,
      accuracy: gameAcc,
      acpl: gameAcpl,
      errorsCount: gameErrors.majorTotal,
      gameErrors,
    });
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

  const openingStats: OpeningStudyStat[] = [...openingMap.entries()]
    .map(([opening, st]) => ({
      opening,
      eco: st.eco,
      gamesCount: st.gameIndices.size,
      movesCount: st.winLosses.length,
      accuracy: computeAccuracyFromWinLosses(st.winLosses),
      acpl: avg(st.cpLosses),
      mistakesAndBlunders: st.mistakesAndBlunders,
      deviationsCount: st.deviationsCount,
      wins: st.wins,
      losses: st.losses,
      draws: st.draws,
    }))
    .sort((a, b) => b.gamesCount - a.gamesCount || b.accuracy - a.accuracy);

  const wldOverall = buildWldStats(overallWldEntries);
  const wldByColor = {
    white: buildWldStats(whiteWldEntries),
    black: buildWldStats(blackWldEntries),
  };
  const wldByTournament: TournamentWldStat[] = [...tournamentAccMap.entries()]
    .map(([tournament, acc]) => ({
      tournament,
      ...buildWldStats(acc.all),
      whiteSummary: buildWldStats(acc.white),
      blackSummary: buildWldStats(acc.black),
      accuracy: acc.winLosses.length > 0 ? computeAccuracyFromWinLosses(acc.winLosses) : null,
    }))
    .sort((a, b) => b.gamesCount - a.gamesCount);

  const endgameSubtypes: EndgameSubtypeSummary[] = [...endgameMap.entries()]
    .map(([subtype, st]) => ({
      subtype,
      movesCount: st.winLosses.length,
      accuracy: computeAccuracyFromWinLosses(st.winLosses),
      acpl: avg(st.cpLosses),
      errorsCount: st.errorsCount,
    }))
    .sort((a, b) => b.movesCount - a.movesCount);

  const buildPhaseSummary = (phase: GamePhase): PhaseSummary => {
    const b = phaseAcc[phase];
    const accuracy = b.winLosses.length > 0 ? computeAccuracyFromWinLosses(b.winLosses) : null;
    const acpl = avg(b.cpLosses);
    const weaknesses = [...b.weakMoments]
      .sort((a, c) => c.winLoss - a.winLoss || c.cpLoss - a.cpLoss)
      .slice(0, 6);
    const topStrengthMoments = [...b.goodMoments].slice(0, 4);

    const strengths: string[] = [];
    if (accuracy !== null) {
      if (accuracy >= 88) {
        strengths.push(`High precision (${accuracy}% accuracy, ${acpl} ACPL) across ${b.winLosses.length} moves.`);
      } else if (accuracy >= 78) {
        strengths.push(`Solid control (${accuracy}% accuracy) with ${b.counts.best} engine-best moves.`);
      } else {
        strengths.push(`${b.counts.best} top-engine moves found (${accuracy}% phase accuracy).`);
      }
    }
    if (phase === "opening") {
      const strongOps = openingStats.filter((o) => o.accuracy >= 85 && o.mistakesAndBlunders === 0);
      if (strongOps.length > 0) {
        strengths.push(
          `Cleanest opening lines: ${strongOps.slice(0, 2).map((o) => `${o.opening} (${o.accuracy}%)`).join(", ")}.`
        );
      }
    } else if (phase === "middlegame" && b.counts.blunder === 0 && b.winLosses.length >= 4) {
      strengths.push(`Zero middlegame blunders across ${b.winLosses.length} moves.`);
    } else if (phase === "endgame" && endgameSubtypes.length > 0) {
      const bestSub = [...endgameSubtypes].sort((a, c) => c.accuracy - a.accuracy)[0];
      strengths.push(`Strongest endgame structure: ${bestSub.subtype} (${bestSub.accuracy}% across ${bestSub.movesCount} moves).`);
    }

    return {
      phase,
      movesCount: b.winLosses.length,
      accuracy,
      acpl,
      counts: b.counts,
      strengths,
      topStrengthMoments,
      weaknesses,
    };
  };

  const phaseBreakdown: Record<GamePhase, PhaseSummary> = {
    opening: buildPhaseSummary("opening"),
    middlegame: buildPhaseSummary("middlegame"),
    endgame: buildPhaseSummary("endgame"),
  };

  // Synthesize Cross-Game Patterns
  const patterns: CrossGamePattern[] = [];

  const openAcc = phaseBreakdown.opening.accuracy;
  const midAcc = phaseBreakdown.middlegame.accuracy;
  const endAcc = phaseBreakdown.endgame.accuracy;

  if (openAcc !== null && midAcc !== null) {
    const diff = midAcc - openAcc;
    if (diff <= -8) {
      patterns.push({
        id: "phase-drop-mid",
        title: "Opening → Middlegame Precision Drop",
        severity: "weakness",
        count: phaseBreakdown.middlegame.counts.mistake + phaseBreakdown.middlegame.counts.blunder,
        description: `Opening accuracy averages ${openAcc}%, then drops by ${Math.abs(Math.round(diff))}% to ${midAcc}% once pieces enter the middlegame.`,
        examples: phaseBreakdown.middlegame.weaknesses.slice(0, 3),
      });
    } else if (midAcc >= 85) {
      patterns.push({
        id: "mid-strength",
        title: "Consistent Middlegame Calculation",
        severity: "strength",
        count: phaseBreakdown.middlegame.counts.best,
        description: `Strong middlegame accuracy (${midAcc}%, ${phaseBreakdown.middlegame.acpl} ACPL) across ${phaseBreakdown.middlegame.movesCount} moves.`,
        examples: phaseBreakdown.middlegame.topStrengthMoments.slice(0, 3),
      });
    }
  }

  if (endAcc !== null) {
    const endMajorErrors =
      phaseBreakdown.endgame.counts.mistake + phaseBreakdown.endgame.counts.blunder;
    if (
      endAcc >= 85 &&
      phaseBreakdown.endgame.counts.blunder === 0 &&
      phaseBreakdown.endgame.counts.mistake <= 1
    ) {
      patterns.push({
        id: "endgame-strength",
        title: "Reliable Endgame Technique",
        severity: "strength",
        count: phaseBreakdown.endgame.movesCount,
        description: `Endgames scored ${endAcc}% accuracy (${phaseBreakdown.endgame.acpl} ACPL) over ${phaseBreakdown.endgame.movesCount} moves with minimal errors.`,
        examples: phaseBreakdown.endgame.topStrengthMoments.slice(0, 3),
      });
    } else if (
      phaseBreakdown.endgame.movesCount >= 4 &&
      (endAcc < 78 || endMajorErrors >= 3)
    ) {
      patterns.push({
        id: "endgame-slips",
        title: "Endgame Conversion Errors",
        severity: "weakness",
        count: endMajorErrors,
        description: `Endgames had ${endMajorErrors} major slip${endMajorErrors === 1 ? "" : "s"} (${endAcc}% accuracy, ${phaseBreakdown.endgame.acpl} ACPL).`,
        examples: phaseBreakdown.endgame.weaknesses.slice(0, 3),
      });
    }
  }

  const addMotifPattern = (
    motifKey: string,
    id: string,
    title: string,
    severity: "strength" | "weakness" | "insight",
    descBuilder: (cnt: number) => string
  ) => {
    const ex = motifExamples.get(motifKey) ?? [];
    if (ex.length === 0) return;
    patterns.push({
      id,
      title,
      severity,
      count: ex.length,
      description: descBuilder(ex.length),
      examples: [...ex].sort((a, b) => b.winLoss - a.winLoss).slice(0, 3),
    });
  };

  addMotifPattern(
    "Missed Check / Mate",
    "missed-checks",
    "Missed Forcing Checks or Mates",
    "weakness",
    (cnt) => `Overlooked a stronger forcing check or mating sequence ${cnt} time${cnt === 1 ? "" : "s"}. Check all checks first before committing to quiet moves.`
  );
  addMotifPattern(
    "Missed Capture",
    "missed-captures",
    "Missed Tactical Captures",
    "weakness",
    (cnt) => `Passed up a stronger winning or equalizing capture ${cnt} time${cnt === 1 ? "" : "s"}. Scan captures and hanging pieces on every turn before finalizing your move.`
  );
  addMotifPattern(
    "Uncastled King Safety",
    "uncastled-king",
    "King Safety Before Castling",
    "weakness",
    (cnt) => `Made ${cnt} early mistake${cnt === 1 ? "" : "s"} before castling while the king was still in the center. Prioritize development and castling early unless tactics demand otherwise.`
  );
  addMotifPattern(
    "Dropped Winning Edge",
    "conversion-drops",
    "Converting Winning Positions",
    "weakness",
    (cnt) => `Lost significant advantage (10%+ win probability) from already winning positions ${cnt} time${cnt === 1 ? "" : "s"}. Slow down once ahead to trade into clean technique and eliminate counterplay.`
  );
  addMotifPattern(
    "Theory Deviation",
    "theory-deviations",
    "Repertoire Book Deviations",
    "insight",
    (cnt) => `Left your selected repertoire tree ${cnt} time${cnt === 1 ? "" : "s"} across the analyzed PGN.`
  );

  // Build Ranked Training Opportunities
  const sortedCritical = [...allCandidateWeakMoments].sort(
    (a, b) => b.winLoss - a.winLoss || b.cpLoss - a.cpLoss
  );
  const seenGamePly = new Set<string>();
  const trainingOpportunities: TrainingOpportunity[] = [];

  for (const m of sortedCritical) {
    const key = `${m.gameIndex}:${m.ply}`;
    if (seenGamePly.has(key)) continue;
    seenGamePly.add(key);

    const priority: TrainingOpportunity["priority"] =
      m.winLoss >= 18 || m.classification === "blunder"
        ? "high"
        : m.winLoss >= 10 || m.classification === "mistake"
          ? "medium"
          : "low";

    const motifTag = m.motifs[0] ?? (m.phase === "opening" ? "Opening Precision" : m.phase === "endgame" ? (m.endgameSubtype ?? "Endgame Technique") : "Tactical Review");
    const moveLabel = `${m.color === "w" ? `${m.moveNum}.` : `${m.moveNum}...`} ${m.san}`;
    const fixGuide = buildTrainingFixGuide(m, motifTag);

    trainingOpportunities.push({
      id: `opp-${key}`,
      priority,
      category: motifTag,
      title: `${moveLabel} instead of ${m.bestMoveSan ?? m.bestMoveUci ?? "best"} (-${m.winLoss.toFixed(1)}% win)`,
      actionHint: `In ${m.gameTitle}: replace ${m.san} with ${m.bestMoveSan ?? "engine line"} (${m.opening}).`,
      howToFix: fixGuide.howToFix,
      resources: fixGuide.resources,
      moment: m,
    });

    if (trainingOpportunities.length >= 8) break;
  }

  return {
    totalGames: includedGamesCount,
    totalMovesEvaluated: allWinLosses.length,
    overallAccuracy: allWinLosses.length > 0 ? computeAccuracyFromWinLosses(allWinLosses) : null,
    overallAcpl: avg(allCpLosses),
    classificationCounts: overallCounts,
    dominantPlayer,
    mostRepeatedPlayer,
    perspectivePlayer,
    detectedPlayers,
    detectedRepeatingPlayers,
    wldOverall,
    wldByColor,
    wldByTournament,
    phaseBreakdown,
    endgameSubtypes,
    openingStats,
    openingGameRows,
    patterns,
    trainingOpportunities,
  };
}

function lichessThemeUrlForMoment(moment: PhaseMoment, category: string): { label: string; url: string } {
  const cat = category.toLowerCase();
  if (cat.includes("check") || cat.includes("mate")) {
    return { label: "Lichess Mating & Checks Drills", url: "https://lichess.org/training/mate" };
  }
  if (cat.includes("capture") || cat.includes("hanging")) {
    return { label: "Lichess Hanging Pieces Puzzles", url: "https://lichess.org/training/hangingPiece" };
  }
  if (cat.includes("king")) {
    return { label: "Lichess Kingside / Castling Safety", url: "https://lichess.org/training/exposedKing" };
  }
  if (moment.phase === "endgame") {
    if (moment.endgameSubtype === "Rook Endgame") {
      return { label: "Lichess Rook Endgame Practice", url: "https://lichess.org/training/rookEndgame" };
    }
    if (moment.endgameSubtype === "Pawn Endgame") {
      return { label: "Lichess Pawn Endgame Practice", url: "https://lichess.org/training/pawnEndgame" };
    }
    return { label: "Lichess Endgame Drills", url: "https://lichess.org/training/endgame" };
  }
  if (moment.phase === "opening") {
    return { label: "Lichess Opening Tactics", url: "https://lichess.org/training/opening" };
  }
  if (cat.includes("winning")) {
    return { label: "Lichess Advantage Conversion", url: "https://lichess.org/training/advantage" };
  }
  return { label: "Lichess Middlegame Puzzles", url: "https://lichess.org/training/middlegame" };
}

export function buildTrainingFixGuide(
  moment: PhaseMoment,
  category: string
): { howToFix: string[]; resources: TrainingResourceLink[] } {
  const bestLabel = moment.bestMoveSan ?? moment.bestMoveUci ?? "the engine line";
  const howToFix: string[] = [];

  if (category.includes("Check") || category.includes("Capture")) {
    howToFix.push(
      `Before locking in ${moment.san}, scan all forcing checks, captures, and threats — ${bestLabel} immediately gained control.`
    );
    howToFix.push(
      "Spar this exact position vs Maia-2 below and verify the concrete forcing follow-up."
    );
  } else if (category.includes("King")) {
    howToFix.push(
      `Resolve king safety (castle or cover central files) before committing to ${moment.san}.`
    );
    howToFix.push(
      `Drill ${moment.opening} through move 10 in FSRS Drills / Maia-2 Sparring.`
    );
  } else if (category.includes("Winning")) {
    howToFix.push(
      `From winning positions (${Math.round(moment.winPctBefore)}% win), prioritize opponent counterplay checks and clean piece trades over ${moment.san}.`
    );
    howToFix.push(
      `Replay this conversion from move ${moment.moveNum} vs Maia-2 (1700–1900 Elo) until clean.`
    );
  } else if (moment.phase === "opening" || category.includes("Deviation")) {
    howToFix.push(
      `Play ${bestLabel} in ${moment.opening} instead of ${moment.san} (-${moment.winLoss.toFixed(1)}% win).`
    );
    howToFix.push(
      "Save the corrected line to your FSRS Repertoire (+ Save Line) and review Lichess Opening Explorer responses."
    );
  } else if (moment.phase === "endgame") {
    const sub = moment.endgameSubtype ?? "endgame";
    howToFix.push(
      `In this ${sub}, ${bestLabel} outperforms ${moment.san} — check king activity, opposition, and passed pawn stops.`
    );
    howToFix.push(
      `Practice this ${sub.toLowerCase()} position vs Maia-2 or Stockfish until technique feels automatic.`
    );
  } else {
    howToFix.push(
      `Compare candidate plans: ${bestLabel} keeps the edge while ${moment.san} drops ${moment.winLoss.toFixed(1)}% win probability.`
    );
    howToFix.push(
      "Step through the Stockfish PV on the board, run Explain Move, then spar from this FEN vs Maia-2."
    );
  }

  const lichessFenPath = moment.fenBefore.trim().replace(/\s+/g, "_");
  const chessComFen = encodeURIComponent(moment.fenBefore.trim());
  const theme = lichessThemeUrlForMoment(moment, category);

  const resources: TrainingResourceLink[] = [
    {
      label: "Lichess Study / Analysis",
      platform: "lichess",
      url: `https://lichess.org/analysis/${encodeURI(lichessFenPath)}${moment.color === "b" ? "?color=black" : ""}`,
    },
    {
      label: theme.label,
      platform: "lichess",
      url: theme.url,
    },
    {
      label: "Chess.com Analysis Board",
      platform: "chesscom",
      url: `https://www.chess.com/analysis?fen=${chessComFen}${moment.color === "b" ? "&flip=true" : ""}`,
    },
  ];

  return { howToFix, resources };
}

function escapePgnComment(text: string): string {
  return text.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

function escapePgnTag(text: string): string {
  return text.replace(/"/g, '\\"').replace(/[\r\n]+/g, " ").trim();
}

function formatSingleChapterMovetext(moment: PhaseMoment, category: string): string {
  const fullMoveNum = Number.parseInt(moment.fenBefore.split(/\s+/)[5] ?? "1", 10) || moment.moveNum || 1;
  const prefix = moment.color === "w" ? `${fullMoveNum}.` : `${fullMoveNum}...`;
  const nag =
    moment.classification === "blunder"
      ? "$4"
      : moment.classification === "mistake"
        ? "$2"
        : "$6";
  const severityWord =
    moment.classification === "blunder"
      ? "Blunder"
      : moment.classification === "mistake"
        ? "Mistake"
        : moment.motifs.includes("Theory Deviation")
          ? "Opening Deviation"
          : "Inaccuracy";
  const comment = escapePgnComment(
    `${severityWord} (${category}, -${moment.winLoss.toFixed(1)}% win, -${moment.cpLoss} cp): ${prefix} ${moment.san} was played here. Step back before this move and spar or find a stronger continuation!`
  );

  return `${prefix} ${moment.san} ${nag} { ${comment} } *`;
}

export function buildTrainingStudyPgn(
  games: AnalyzedGameRecord[],
  focusMode: StudyFocusMode = { type: "both" },
  maxPerGame = 3
): TrainingStudyResult {
  const isIncludedColor = (g: AnalyzedGameRecord, color: "w" | "b"): boolean => {
    if (focusMode.type === "both") return true;
    if (focusMode.type === "color") return focusMode.color === color;
    const target = focusMode.name.trim().toLowerCase();
    const wName = (g.headers.White ?? "").trim().toLowerCase();
    const bName = (g.headers.Black ?? "").trim().toLowerCase();
    return (color === "w" && wName === target) || (color === "b" && bName === target);
  };

  const chapterTexts: string[] = [];
  const chapterSummaries: TrainingStudyChapterSummary[] = [];
  const gamesWithChapters = new Set<number>();

  for (const g of games) {
    const openingName =
      g.headers.Opening ?? g.headers.ChapterName ?? g.headers.Event ?? "Game Training";
    const candidates: PhaseMoment[] = [];

    for (let idx = 0; idx < g.moves.length; idx += 1) {
      const m = g.moves[idx];
      if (!isIncludedColor(g, m.color)) continue;
      if (
        m.classification !== "mistake" &&
        m.classification !== "blunder" &&
        m.winLoss < 8 &&
        m.bookDeviation === null
      ) {
        continue;
      }
      const phase = detectMovePhase(m.fenBefore, m.ply);
      const moverWinBefore = m.color === "w" ? m.winPctBefore : 100 - m.winPctBefore;
      const motifs = detectMoveMotifs(m, phase, moverWinBefore);
      const endgameSub = phase === "endgame" ? detectEndgameSubtype(m.fenBefore) : null;

      candidates.push({
        gameIndex: g.index,
        gameTitle: g.title,
        ply: m.ply,
        moveNum: m.moveNum,
        color: m.color,
        san: m.san,
        bestMoveSan: m.bestMoveSan,
        bestMoveUci: m.bestMoveUci,
        bestPvSan: m.bestPvSteps.map((s) => s.san),
        fenBefore: m.fenBefore,
        phase,
        endgameSubtype: endgameSub,
        classification: m.classification,
        winLoss: m.winLoss,
        cpLoss: m.cpLoss,
        winPctBefore: moverWinBefore,
        opening: openingName,
        motifs,
        movesUciPrefix: [...g.moves.slice(0, idx).map((p) => p.uci), m.bestMoveUci ?? m.uci],
      });
    }

    candidates.sort((a, b) => b.winLoss - a.winLoss || b.cpLoss - a.cpLoss);
    const chosen = candidates.slice(0, maxPerGame).sort((a, b) => a.ply - b.ply);

    chosen.forEach((moment) => {
      gamesWithChapters.add(g.index);
      const chapterNum = chapterTexts.length + 1;
      const category =
        moment.motifs[0] ??
        (moment.phase === "opening"
          ? "Opening Precision"
          : moment.phase === "endgame"
            ? (moment.endgameSubtype ?? "Endgame Technique")
            : "Middlegame Decision");
      const sym =
        moment.classification === "blunder"
          ? "??"
          : moment.classification === "mistake"
            ? "?"
            : "?!";
      const moveLabel = `${moment.color === "w" ? `${moment.moveNum}.` : `${moment.moveNum}...`} ${moment.san}${sym}`;
      const opponentName =
        moment.color === "w"
          ? (g.headers.Black?.trim() || "Opponent")
          : (g.headers.White?.trim() || "Opponent");
      const chapterTitle = `G${g.index + 1} vs ${opponentName} · ${moveLabel} (${category})`;

      const headerLines = [
        `[Event "${escapePgnTag(g.title)}"]`,
        `[StudyName "FirstMove Sparring Study"]`,
        `[ChapterName "${escapePgnTag(chapterTitle)}"]`,
        g.headers.White ? `[White "${escapePgnTag(g.headers.White)}"]` : `[White "White"]`,
        g.headers.Black ? `[Black "${escapePgnTag(g.headers.Black)}"]` : `[Black "Black"]`,
        openingName ? `[Opening "${escapePgnTag(openingName)}"]` : "",
        `[FEN "${moment.fenBefore}"]`,
        `[SetUp "1"]`,
        `[Result "*"]`,
      ].filter(Boolean);

      const movetext = formatSingleChapterMovetext(moment, category);
      chapterTexts.push(`${headerLines.join("\n")}\n\n${movetext}`);

      chapterSummaries.push({
        chapterNumber: chapterNum,
        gameIndex: g.index,
        gameTitle: g.title,
        opponentName,
        chapterTitle,
        moveLabel,
        category,
        winLoss: moment.winLoss,
        fenBefore: moment.fenBefore,
        color: moment.color,
      });
    });
  }

  return {
    pgn: chapterTexts.join("\n\n"),
    chaptersCount: chapterTexts.length,
    gamesCovered: gamesWithChapters.size,
    chapterSummaries,
  };
}

function mdEscCell(text: string): string {
  return String(text ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
}

export function buildExecutiveSummary(report: StudyAnalysisReport): ExecutiveSummary {
  const phaseKeys: GamePhase[] = ["opening", "middlegame", "endgame"];
  const scoredPhases = phaseKeys
    .map((key) => ({
      key,
      label: key[0].toUpperCase() + key.slice(1),
      data: report.phaseBreakdown[key],
    }))
    .filter((p) => p.data.movesCount > 0 && p.data.accuracy !== null);

  const sortedByAcc = [...scoredPhases].sort(
    (a, b) => (b.data.accuracy ?? 0) - (a.data.accuracy ?? 0)
  );
  const strongestPhase = sortedByAcc[0] ?? null;
  const weakestPhase = sortedByAcc.length > 1 ? sortedByAcc[sortedByAcc.length - 1] : null;
  const hasRealWeakestPhase =
    weakestPhase !== null &&
    ((weakestPhase.data.accuracy ?? 100) < 90 ||
      weakestPhase.data.counts.mistake + weakestPhase.data.counts.blunder > 0);

  const subject = report.perspectivePlayer || "All analyzed sides";
  const wld = report.wldOverall;
  const wldText =
    wld.decidedGames > 0
      ? `${wld.wins}W-${wld.losses}L-${wld.draws}D (${wld.scorePct}% score)`
      : `${report.totalGames} game${report.totalGames === 1 ? "" : "s"} analyzed`;
  const accText =
    report.overallAccuracy !== null
      ? `${report.overallAccuracy}% accuracy (${report.overallAcpl} ACPL)`
      : "N/A accuracy";
  const headline = `${subject}: ${wldText} across ${report.totalGames} game${report.totalGames === 1 ? "" : "s"} (${report.totalMovesEvaluated} moves) · ${accText}.`;

  const keyFindings: string[] = [];
  const strengths: string[] = [];
  const priorityIssues: string[] = [];
  const detailedPriorityIssues: ExecutiveSummaryDetailedIssue[] = [];

  if (strongestPhase) {
    strengths.push(
      `Strongest phase: ${strongestPhase.label} (${strongestPhase.data.accuracy}% acc, ${strongestPhase.data.acpl} ACPL across ${strongestPhase.data.movesCount} moves).`
    );
    keyFindings.push(
      `${strongestPhase.label} was the strongest phase at ${strongestPhase.data.accuracy}% accuracy (${strongestPhase.data.counts.best} best moves).`
    );
  }
  const opponentByGame = new Map<number, string>();
  for (const row of report.openingGameRows) {
    if (row.opponentName && row.opponentName !== "—") {
      opponentByGame.set(row.gameIndex, row.opponentName);
    }
  }

  const toIssueExample = (m: PhaseMoment): ExecutiveSummaryIssueExample => {
    const opp = opponentByGame.get(m.gameIndex);
    const mv = `${m.color === "w" ? `${m.moveNum}.` : `${m.moveNum}...`}${m.san}`;
    return {
      gameIndex: m.gameIndex,
      label: `G${m.gameIndex + 1}${opp ? ` vs ${opp}` : ""}`,
      played: mv,
      best: m.bestMoveSan && m.bestMoveSan !== m.san ? m.bestMoveSan : null,
      lossText: `−${m.winLoss.toFixed(1)}% (${m.cpLoss} cp)`,
    };
  };

  const formatMomentRef = (m: PhaseMoment, includeBest = true): string => {
    const mv = `${m.color === "w" ? `${m.moveNum}.` : `${m.moveNum}...`}${m.san}`;
    const opp = opponentByGame.get(m.gameIndex);
    const oppTag = opp ? ` vs ${opp}` : "";
    const bestSuffix =
      includeBest && m.bestMoveSan && m.bestMoveSan !== m.san ? ` → ${m.bestMoveSan}` : "";
    return `G${m.gameIndex + 1}${oppTag}: ${mv}${bestSuffix}`;
  };

  if (hasRealWeakestPhase && weakestPhase) {
    const errCount = weakestPhase.data.counts.mistake + weakestPhase.data.counts.blunder;
    const refs = weakestPhase.data.weaknesses
      .slice(0, 3)
      .map((m) => formatMomentRef(m, true))
      .join("; ");
    const refsSuffix = refs ? ` [${refs}]` : "";
    priorityIssues.push(
      `Weakest phase: ${weakestPhase.label} (${weakestPhase.data.accuracy}% acc, ${weakestPhase.data.acpl} ACPL, ${errCount} mistakes/blunders).${refsSuffix}`
    );
    detailedPriorityIssues.push({
      title:
        (weakestPhase.data.accuracy ?? 0) >= 90
          ? `${weakestPhase.label} Mistakes to Review (${weakestPhase.data.accuracy}% accuracy, ${weakestPhase.data.acpl} cp avg loss)`
          : `${weakestPhase.label} Precision (${weakestPhase.data.accuracy}% accuracy, ${weakestPhase.data.acpl} cp avg loss)`,
      summary:
        (weakestPhase.data.accuracy ?? 0) >= 90
          ? `Overall ${weakestPhase.label.toLowerCase()} play was accurate (${weakestPhase.data.accuracy}%), though ${errCount} specific mistake${errCount === 1 ? "" : "s"}/blunder${errCount === 1 ? "" : "s"} stood out to review.`
          : `Your ${weakestPhase.label.toLowerCase()} had the most evaluation loss across these games, with ${weakestPhase.data.counts.blunder} blunder${weakestPhase.data.counts.blunder === 1 ? "" : "s"} and ${weakestPhase.data.counts.mistake} mistake${weakestPhase.data.counts.mistake === 1 ? "" : "s"} (${errCount} major errors total).`,
      advice:
        weakestPhase.key === "opening"
          ? "Review your first 8–10 moves and check where your piece development or king safety lagged."
          : weakestPhase.key === "middlegame"
            ? "Before committing to a plan, run a quick blunder check: opponent's checks, captures, and threats."
            : "Drill core endgame conversions and focus on king activity and avoiding hasty pawn pushes.",
      examples: weakestPhase.data.weaknesses.slice(0, 4).map(toIssueExample),
    });
    keyFindings.push(
      `${weakestPhase.label} had the biggest accuracy leak at ${weakestPhase.data.accuracy}% (${weakestPhase.data.counts.blunder} blunders, ${weakestPhase.data.counts.mistake} mistakes).${refsSuffix}`
    );
  } else if (strongestPhase && (strongestPhase.data.counts.blunder > 0 || strongestPhase.data.counts.mistake > 0)) {
    const refs = strongestPhase.data.weaknesses
      .slice(0, 3)
      .map((m) => formatMomentRef(m, true))
      .join("; ");
    const refsSuffix = refs ? ` [${refs}]` : "";
    priorityIssues.push(
      `${strongestPhase.label}: ${strongestPhase.data.counts.blunder} blunders and ${strongestPhase.data.counts.mistake} mistakes to review.${refsSuffix}`
    );
    detailedPriorityIssues.push({
      title: `${strongestPhase.label} Errors to Review`,
      summary: `${strongestPhase.data.counts.blunder} blunder${strongestPhase.data.counts.blunder === 1 ? "" : "s"} and ${strongestPhase.data.counts.mistake} mistake${strongestPhase.data.counts.mistake === 1 ? "" : "s"} occurred during the ${strongestPhase.label.toLowerCase()}.`,
      advice: "Replay these critical moments and compare your candidate move against Stockfish's recommendation.",
      examples: strongestPhase.data.weaknesses.slice(0, 4).map(toIssueExample),
    });
  }

  if (report.openingStats.length > 0) {
    const sortedOpenings = [...report.openingStats].sort((a, b) => b.accuracy - a.accuracy);
    const bestOp = sortedOpenings[0];
    const worstOp = sortedOpenings[sortedOpenings.length - 1];
    if (bestOp) {
      const gRefs = report.openingGameRows
        .filter((r) => r.opening === bestOp.opening)
        .map((r) => `G${r.gameIndex + 1}`)
        .join(", ");
      strengths.push(
        `Top opening: ${bestOp.opening} (${bestOp.accuracy}% opening acc, ${bestOp.wins}W-${bestOp.losses}L-${bestOp.draws}D)${gRefs ? ` [${gRefs}]` : ""}.`
      );
    }
    if (worstOp && worstOp.opening !== bestOp?.opening && worstOp.mistakesAndBlunders > 0) {
      const gRefs = report.openingGameRows
        .filter((r) => r.opening === worstOp.opening)
        .map((r) => `G${r.gameIndex + 1}`)
        .join(", ");
      priorityIssues.push(
        `Needs opening review: ${worstOp.opening} (${worstOp.accuracy}% opening acc, ${worstOp.mistakesAndBlunders} mistakes/blunders)${gRefs ? ` [${gRefs}]` : ""}.`
      );
      detailedPriorityIssues.push({
        title: `Opening Review: ${worstOp.opening}`,
        summary: `Scored ${worstOp.accuracy}% opening accuracy with ${worstOp.mistakesAndBlunders} mistake${worstOp.mistakesAndBlunders === 1 ? "" : "s"}/blunder${worstOp.mistakesAndBlunders === 1 ? "" : "s"} across ${worstOp.gamesCount} game${worstOp.gamesCount === 1 ? "" : "s"} (${gRefs}).`,
        advice: "Add the key response line into your repertoire drills and review the first tactical mistake in this opening.",
        examples: [],
      });
    }
  }

  const totalBlunders = report.classificationCounts.blunder;
  const totalMistakes = report.classificationCounts.mistake;
  const totalInaccuracies = report.classificationCounts.inaccuracy;
  keyFindings.push(
    `Total error profile: ${totalBlunders} blunder${totalBlunders === 1 ? "" : "s"} (??), ${totalMistakes} mistake${totalMistakes === 1 ? "" : "s"} (?), and ${totalInaccuracies} inaccurac${totalInaccuracies === 1 ? "y" : "ies"} (?!).`
  );

  for (const pat of report.patterns) {
    const refs = pat.examples
      .map((ex) => formatMomentRef(ex, pat.severity !== "strength"))
      .join("; ");
    const line = `${pat.title} (${pat.count}x): ${pat.description}${refs ? ` [${refs}]` : ""}`;
    keyFindings.push(line);
    if (pat.severity === "strength") {
      strengths.push(line);
    } else if (pat.severity === "weakness") {
      priorityIssues.push(line);
      detailedPriorityIssues.push({
        title: `${pat.title} (${pat.count}x)`,
        summary: pat.description,
        advice:
          pat.id === "conversion-drops"
            ? "Once you reach a winning edge (+3 or better), prioritize simple consolidating moves and denying counterplay over risky tactics."
            : pat.id === "missed-captures"
              ? "Pause on every move to list all legal checks and captures for both sides before picking a quiet move."
              : pat.id === "missed-checks"
                ? "Forcing checks often win material or force concessions — always calculate checks first."
                : pat.id === "uncastled-king"
                  ? "Get the king off the center files early, especially when the center pawns start opening up."
                  : "Review each example below in Move Review to internalize the stronger tactical or positional reply.",
        examples: pat.examples.map(toIssueExample),
      });
    }
  }

  const gameFindings: ExecutiveSummaryGameFinding[] = report.openingGameRows.map((row) => {
    const sideLabel =
      row.playerSide === "w" ? "White" : row.playerSide === "b" ? "Black" : "Both";
    const { blunder, mistake, inaccuracy } = row.gameErrors;
    let finding: string;
    if (blunder > 0) {
      finding = `${blunder} blunder${blunder === 1 ? "" : "s"} and ${mistake} mistake${mistake === 1 ? "" : "s"} — review turning points.`;
    } else if (mistake > 0) {
      finding = `No blunders; ${mistake} mistake${mistake === 1 ? "" : "s"} and ${inaccuracy} inaccurac${inaccuracy === 1 ? "y" : "ies"}.`;
    } else if (inaccuracy > 0) {
      finding = `Clean tactical game with only ${inaccuracy} minor inaccurac${inaccuracy === 1 ? "y" : "ies"}.`;
    } else {
      finding = "Very accurate game with no significant errors.";
    }
    return {
      gameIndex: row.gameIndex,
      title: row.gameTitle,
      opponentName: row.opponentName,
      sideLabel,
      resultDisplay: row.resultDisplay,
      opening: row.eco ? `${row.eco} ${row.opening}` : row.opening,
      accuracy: row.accuracy,
      blunders: blunder,
      mistakes: mistake,
      inaccuracies: inaccuracy,
      finding,
    };
  });

  // Deduplicate training resources across all training opportunities
  const resourceMap = new Map<string, ExecutiveSummaryResource>();
  for (const opp of report.trainingOpportunities) {
    const tip = opp.howToFix[0] ?? opp.actionHint;
    const gameRef = opp.moment
      ? formatMomentRef(opp.moment, false)
      : null;
    for (const r of opp.resources) {
      const existing = resourceMap.get(r.url);
      if (existing) {
        if (!existing.issues.includes(opp.category)) {
          existing.issues.push(opp.category);
        }
        if (gameRef && !existing.games.includes(gameRef)) {
          existing.games.push(gameRef);
        }
      } else {
        resourceMap.set(r.url, {
          label: r.label,
          url: r.url,
          issues: [opp.category],
          games: gameRef ? [gameRef] : [],
          actionTip: tip,
        });
      }
    }
  }

  // Always include foundational fallback resources if no specific opportunities triggered them
  const fallbackResources: ExecutiveSummaryResource[] = [
    {
      label: "Lichess Opening Explorer",
      url: "https://lichess.org/opening",
      issues: ["Opening Review"],
      games: [],
      actionTip: "Compare your game lines against master and club games to spot early deviations.",
    },
    {
      label: "Lichess Tactical Puzzles",
      url: "https://lichess.org/training",
      issues: ["Tactics & Blunder Prevention"],
      games: [],
      actionTip: "Drill daily forcing moves (checks, captures, threats) to cut down blunders.",
    },
    {
      label: "Lichess Endgame Practice",
      url: "https://lichess.org/training/endgame",
      issues: ["Endgame Conversion"],
      games: [],
      actionTip: "Practice pawn, rook, and minor-piece conversions from your recurring endgame types.",
    },
  ];

  const resources =
    resourceMap.size > 0 ? Array.from(resourceMap.values()) : fallbackResources;

  // Group deduplicated resources per game that actually had issues
  const perGameMap = new Map<number, Map<string, ExecutiveSummaryResource>>();
  for (const opp of report.trainingOpportunities) {
    if (!opp.moment) continue;
    const gIdx = opp.moment.gameIndex;
    const moveTag = `${opp.moment.color === "w" ? `${opp.moment.moveNum}.` : `${opp.moment.moveNum}...`}${opp.moment.san}`;
    const tip = opp.howToFix[0] ?? opp.actionHint;
    let gResMap = perGameMap.get(gIdx);
    if (!gResMap) {
      gResMap = new Map<string, ExecutiveSummaryResource>();
      perGameMap.set(gIdx, gResMap);
    }
    for (const r of opp.resources) {
      const existing = gResMap.get(r.url);
      if (existing) {
        if (!existing.issues.includes(opp.category)) existing.issues.push(opp.category);
        if (!existing.games.includes(moveTag)) existing.games.push(moveTag);
      } else {
        gResMap.set(r.url, {
          label: r.label,
          url: r.url,
          issues: [opp.category],
          games: [moveTag],
          actionTip: tip,
        });
      }
    }
  }

  const findingByGameIdx = new Map(gameFindings.map((gf) => [gf.gameIndex, gf]));
  const resourcesByGame: ExecutiveSummaryGameResourceGroup[] = Array.from(perGameMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([gIdx, resMap]) => {
      const gf = findingByGameIdx.get(gIdx);
      return {
        gameIndex: gIdx,
        title: gf?.title ?? `Game ${gIdx + 1}`,
        opponentName: gf?.opponentName ?? "Opponent",
        opening: gf?.opening ?? "",
        resultDisplay: gf?.resultDisplay ?? "",
        resources: Array.from(resMap.values()),
      };
    });

  return {
    headline,
    keyFindings,
    strengths,
    priorityIssues,
    detailedPriorityIssues,
    gameFindings,
    resources,
    resourcesByGame,
  };
}

export function buildAnalysisMarkdownReport(
  report: StudyAnalysisReport,
  games: AnalyzedGameRecord[],
  trainingStudy: TrainingStudyResult | null = null,
  focusMode: StudyFocusMode = { type: "both" }
): { markdown: string; filename: string } {
  const focusLabel =
    focusMode.type === "player"
      ? focusMode.name
      : focusMode.type === "color"
        ? focusMode.color === "w"
          ? "White Only"
          : "Black Only"
        : report.perspectivePlayer
          ? `${report.perspectivePlayer} (All Games)`
          : "Both Sides";

  const titleSubject = report.perspectivePlayer || (games.length === 1 ? games[0].title : "Multi-Game Study");
  const slug =
    titleSubject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "firstmove-analysis";
  const filename = `${slug}-analysis-report.md`;

  const lines: string[] = [];
  lines.push(`# FirstMove Game Analysis Report — ${titleSubject}`);
  lines.push("");
  lines.push(`- **Games Analyzed:** ${report.totalGames}`);
  lines.push(`- **Moves Evaluated:** ${report.totalMovesEvaluated}`);
  lines.push(`- **Focus Perspective:** ${focusLabel}`);
  if (report.mostRepeatedPlayer) {
    lines.push(
      `- **Most Repeated Player:** ${report.mostRepeatedPlayer.name} (${report.mostRepeatedPlayer.gamesCount}/${report.mostRepeatedPlayer.totalGames} games)`
    );
  }
  lines.push(
    `- **Overall Accuracy:** ${report.overallAccuracy !== null ? `${report.overallAccuracy}%` : "N/A"} (${report.overallAcpl} ACPL)`
  );
  lines.push(
    `- **Move Quality:** ★ ${report.classificationCounts.best} Best · ✓ ${report.classificationCounts.good} Good · ?! ${report.classificationCounts.inaccuracy} Inaccuracies · ? ${report.classificationCounts.mistake} Mistakes · ?? ${report.classificationCounts.blunder} Blunders`
  );
  lines.push("");

  lines.push("## Win / Loss / Draw Summary");
  lines.push("");
  lines.push(
    `- **Overall:** ${report.wldOverall.wins}W - ${report.wldOverall.losses}L - ${report.wldOverall.draws}D` +
      (report.wldOverall.decidedGames > 0
        ? ` (${report.wldOverall.scorePct}% score · ${report.wldOverall.winPct}% wins)`
        : " (unscored)")
  );
  lines.push("");
  lines.push("| Color | Games | W-L-D | Win % | Draw % | Loss % | Score % |");
  lines.push("| --- | ---: | --- | ---: | ---: | ---: | ---: |");
  for (const row of [
    { label: "White", stats: report.wldByColor.white },
    { label: "Black", stats: report.wldByColor.black },
  ]) {
    const s = row.stats;
    lines.push(
      `| ${row.label} | ${s.gamesCount} | ${s.wins}W-${s.losses}L-${s.draws}D | ${s.decidedGames > 0 ? `${s.winPct}%` : "—"} | ${s.decidedGames > 0 ? `${s.drawPct}%` : "—"} | ${s.decidedGames > 0 ? `${s.lossPct}%` : "—"} | ${s.decidedGames > 0 ? `${s.scorePct}%` : "—"} |`
    );
  }
  lines.push("");

  if (report.wldByTournament.length > 0) {
    lines.push("### By Tournament / Event");
    lines.push("");
    lines.push("| Tournament / Event | Games | W-L-D | Score % | White | Black | Accuracy |");
    lines.push("| --- | ---: | --- | ---: | --- | --- | ---: |");
    for (const t of report.wldByTournament) {
      const wStr =
        t.whiteSummary.gamesCount > 0
          ? `${t.whiteSummary.wins}-${t.whiteSummary.losses}-${t.whiteSummary.draws}`
          : "—";
      const bStr =
        t.blackSummary.gamesCount > 0
          ? `${t.blackSummary.wins}-${t.blackSummary.losses}-${t.blackSummary.draws}`
          : "—";
      lines.push(
        `| ${mdEscCell(t.tournament)} | ${t.gamesCount} | ${t.wins}W-${t.losses}L-${t.draws}D | ${t.decidedGames > 0 ? `${t.scorePct}%` : "—"} | ${wStr} | ${bStr} | ${t.accuracy !== null ? `${t.accuracy}%` : "—"} |`
      );
    }
    lines.push("");
  }

  if (report.openingGameRows.length > 0) {
    lines.push("## Opening Performance Across PGN");
    lines.push("");
    if (report.openingStats.length > 0) {
      for (const op of report.openingStats) {
        lines.push(
          `- **${op.eco ? `[${op.eco}] ` : ""}${op.opening}:** ${op.gamesCount}g · ${op.accuracy}% opening acc · ${op.wins}W-${op.losses}L-${op.draws}D`
        );
      }
      lines.push("");
    }
    lines.push("| # | Opening | Color | Opponent | Result | Opening Acc | Full Game |");
    lines.push("| ---: | --- | --- | --- | --- | ---: | --- |");
    for (const row of report.openingGameRows) {
      const sideText =
        row.playerSide === "w" ? "White" : row.playerSide === "b" ? "Black" : "Both";
      const blundText =
        row.accuracy === null
          ? "—"
          : `${row.accuracy}% (${row.gameErrors.blunder} ${row.gameErrors.blunder === 1 ? "blunder" : "blunders"}${row.gameErrors.mistake > 0 ? ` · ${row.gameErrors.mistake} mist` : ""})`;
      lines.push(
        `| ${row.gameIndex + 1} | ${mdEscCell(`${row.eco ? `${row.eco} ` : ""}${row.opening}`)} | ${sideText} | ${mdEscCell(row.opponentName)} | ${mdEscCell(row.resultDisplay)} | ${row.openingAccuracy !== null ? `${row.openingAccuracy}%` : "—"} | ${blundText} |`
      );
    }
    lines.push("");
  }

  lines.push("## Phase Analysis (Opening · Middlegame · Endgame)");
  lines.push("");
  for (const phaseKey of ["opening", "middlegame", "endgame"] as const) {
    const p = report.phaseBreakdown[phaseKey];
    const phaseLabel = phaseKey[0].toUpperCase() + phaseKey.slice(1);
    lines.push(
      `### ${phaseLabel} (${p.accuracy !== null ? `${p.accuracy}% · ${p.acpl} ACPL · ${p.movesCount} moves` : "No moves"})`
    );
    if (p.movesCount > 0) {
      lines.push(
        `- **Breakdown:** ★ ${p.counts.best} Best · ✓ ${p.counts.good} Good · ?! ${p.counts.inaccuracy} Inacc · ? ${p.counts.mistake} Mist · ?? ${p.counts.blunder} Blunder`
      );
      for (const s of p.strengths) {
        lines.push(`- **Strength:** ${s}`);
      }
      if (phaseKey === "endgame" && report.endgameSubtypes.length > 0) {
        lines.push(
          `- **Endgame Types:** ${report.endgameSubtypes.map((sub) => `${sub.subtype} (${sub.accuracy}%, ${sub.movesCount} moves)`).join(" · ")}`
        );
      }
      if (p.weaknesses.length > 0) {
        lines.push("- **Key Mistakes / Misses:**");
        for (const w of p.weaknesses.slice(0, 5)) {
          const mv = `${w.color === "w" ? `${w.moveNum}.` : `${w.moveNum}...`}${w.san}`;
          lines.push(
            `  - G${w.gameIndex + 1} ${mv} → best **${w.bestMoveSan ?? "?"}** (-${w.winLoss.toFixed(1)}% win · ${w.opening})`
          );
        }
      }
    }
    lines.push("");
  }

  if (report.patterns.length > 0) {
    lines.push("## Recurring Patterns Across Games");
    lines.push("");
    for (const pat of report.patterns) {
      lines.push(`- **[${pat.severity.toUpperCase()}] ${pat.title} (${pat.count}x):** ${pat.description}`);
      if (pat.examples.length > 0) {
        const exText = pat.examples
          .map(
            (ex) =>
              `G${ex.gameIndex + 1} ${ex.color === "w" ? `${ex.moveNum}.` : `${ex.moveNum}...`}${ex.san} → ${ex.bestMoveSan ?? "?"}`
          )
          .join(", ");
        lines.push(`  - Examples: ${exText}`);
      }
    }
    lines.push("");
  }

  if (report.trainingOpportunities.length > 0) {
    lines.push("## Training Opportunities & How to Fix");
    lines.push("");
    for (const opp of report.trainingOpportunities) {
      lines.push(`### [${opp.priority.toUpperCase()}] ${opp.category} — ${opp.title}`);
      lines.push(`${opp.actionHint}`);
      for (const tip of opp.howToFix) {
        lines.push(`- **Fix:** ${tip}`);
      }
      if (opp.resources.length > 0) {
        lines.push(
          `- **Practice:** ${opp.resources.map((r) => `[${r.label}](${r.url})`).join(" · ")}`
        );
      }
      lines.push("");
    }
  }

  if (trainingStudy && trainingStudy.chaptersCount > 0) {
    lines.push("## Generated Sparring Study Chapters (No-Spoiler)");
    lines.push("");
    for (const ch of trainingStudy.chapterSummaries) {
      lines.push(`- **Ch.${ch.chapterNumber}:** ${ch.chapterTitle} (-${ch.winLoss.toFixed(1)}% win)`);
    }
    lines.push("");
  }

  const execSummary = buildExecutiveSummary(report);
  lines.push("## Executive Summary");
  lines.push("");
  lines.push(execSummary.headline);
  lines.push("");
  if (execSummary.keyFindings.length > 0) {
    lines.push("### Key Findings");
    for (const item of execSummary.keyFindings) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  if (execSummary.strengths.length > 0) {
    lines.push("### Strengths");
    for (const item of execSummary.strengths) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  if (execSummary.priorityIssues.length > 0) {
    lines.push("### Priority Issues to Fix");
    for (const item of execSummary.priorityIssues) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  if (execSummary.gameFindings.length > 0) {
    lines.push("### Findings by Game");
    lines.push("| # | Game | Color | Result | Acc | Errors | Summary |");
    lines.push("| ---: | --- | --- | --- | ---: | --- | --- |");
    for (const g of execSummary.gameFindings) {
      lines.push(
        `| ${g.gameIndex + 1} | ${mdEscCell(g.title)} | ${g.sideLabel} | ${mdEscCell(g.resultDisplay)} | ${g.accuracy !== null ? `${g.accuracy}%` : "—"} | ${g.blunders}?? · ${g.mistakes}? · ${g.inaccuracies}?! | ${mdEscCell(g.finding)} |`
      );
    }
    lines.push("");
  }
  if (execSummary.resources.length > 0) {
    lines.push("### Resources to Fix the Issues");
    for (const r of execSummary.resources) {
      lines.push(`- [${r.label}](${r.url}) — *${r.issues.join(", ")}*: ${r.actionTip}`);
    }
    lines.push("");
  }

  return { markdown: lines.join("\n"), filename };
}
