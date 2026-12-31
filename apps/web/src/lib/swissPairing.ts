export type ByeType = "none" | "half" | "zero" | "full" | "withdraw";
export type ColorPref = "W" | "B";
export type BoardResult = "1-0" | "1/2-1/2" | "0-1" | "1-0F" | "0-1F";

export interface SwissPlayer {
  id: string;
  startRank: number;
  name: string;
  title?: string;
  federation?: string;
  rating: number;
  score: number;
  opponentsPlayed: string[];
  colorHistory: ColorPref[];
  byeRequests: Record<number, Exclude<ByeType, "none">>;
  hadFullBye: boolean;
}

export interface DetectedColumnsInfo {
  delimiter: "tab" | "pipe" | "csv" | "spaces";
  headerLineIndex: number;
  headers: string[];
  mappedColumns: Record<string, string>;
  roundColumns: number[];
  warnings: string[];
}

export interface ParsedTournamentResult {
  players: SwissPlayer[];
  columns: DetectedColumnsInfo;
  inferredRound: number;
}

export interface SwissPairingOptions {
  accelerated: boolean;
  acceleratedRounds: number;
  acceleratedBonus?: 1 | 0.5;
  acceleratedMethod?: "fixed" | "baku";
  forbidRepeatOpponents: boolean;
  oddByePoints: 1 | 0.5;
}

export interface PlayerRoundState {
  player: SwissPlayer;
  actualScore: number;
  virtualBonus: number;
  effectiveScore: number;
  colorBalance: number;
  lastColor: ColorPref | null;
  consecutiveCount: number;
}

export interface SwissBoardPairing {
  board: number;
  white: PlayerRoundState;
  black: PlayerRoundState;
  isRepeatOpponent: boolean;
  colorViolation: boolean;
  floatNote: string | null;
}

export interface SwissByeEntry {
  player: SwissPlayer;
  type: Exclude<ByeType, "none"> | "pairing_bye";
  pointsAwarded: number;
  reason: string;
}

export interface SwissRoundResult {
  round: number;
  acceleratedApplied: boolean;
  acceleratedBonus: number;
  acceleratedCutoffCount: number;
  pairings: SwissBoardPairing[];
  byes: SwissByeEntry[];
  warnings: string[];
}

const RANK_ALIASES = new Set([
  "rk",
  "rk.",
  "rank",
  "no",
  "no.",
  "#",
  "sno",
  "s.no",
  "s.no.",
  "start",
  "startrank",
  "startno",
  "pairno",
  "pairingno",
  "pos",
  "id",
]);

const NAME_ALIASES = new Set([
  "name",
  "player",
  "playername",
  "players",
  "participant",
  "entrant",
  "fullname",
]);

const TITLE_ALIASES = new Set(["tit", "title", "ti"]);
const FED_ALIASES = new Set(["fed", "federation", "country", "nat", "state", "st", "club", "team"]);
const RATING_ALIASES = new Set([
  "rtg",
  "rating",
  "elo",
  "fide",
  "uscf",
  "irtg",
  "nrtg",
  "rtng",
  "std",
  "rapid",
  "blitz",
]);
const SCORE_ALIASES = new Set(["pts", "pts.", "points", "score", "tot", "total"]);
const BYE_ALIASES = new Set([
  "bye",
  "byes",
  "byereq",
  "byerequest",
  "byesrequested",
  "requestedbyes",
  "status",
  "note",
  "notes",
  "req",
  "absent",
]);

const TITLE_PREFIXES = new Set([
  "GM",
  "IM",
  "FM",
  "CM",
  "WGM",
  "WIM",
  "WFM",
  "WCM",
  "NM",
  "LM",
  "AGM",
  "AIM",
]);

function normalizeHeaderToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9.]/g, "").trim();
}

function parseScoreToken(raw: string | undefined): number {
  if (!raw) return 0;
  let cleaned = raw.trim().replace(/½/g, ".5").replace(/,/g, ".");
  if (cleaned === ".5" || cleaned === "1/2") return 0.5;
  cleaned = cleaned.replace(/^(\d+)\s*1\/2$/, "$1.5");
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? val : 0;
}

function parseRatingToken(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.trim();
  const match = cleaned.match(/\d{3,4}/);
  if (!match) return 0;
  const val = Number.parseInt(match[0], 10);
  return Number.isFinite(val) ? val : 0;
}

function parseRoundHeaderNumber(header: string): number | null {
  const cleaned = header.trim().toLowerCase();
  let m = cleaned.match(/^(?:rd|rnd|round|r)\.?\s*(\d{1,2})$/);
  if (m) return Number.parseInt(m[1], 10);
  m = cleaned.match(/^(\d{1,2})\.?\s*(?:rd|rnd|round)$/);
  if (m) return Number.parseInt(m[1], 10);
  if (/^\d{1,2}$/.test(cleaned)) {
    const n = Number.parseInt(cleaned, 10);
    if (n >= 1 && n <= 30) return n;
  }
  return null;
}

function splitRow(line: string, delimiter: "tab" | "pipe" | "csv" | "spaces"): string[] {
  if (delimiter === "tab") {
    return line.split("\t").map((c) => c.trim());
  }
  if (delimiter === "pipe") {
    const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((c) => c.trim());
  }
  if (delimiter === "csv") {
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  }
  return line.trim().split(/\s{2,}/).map((c) => c.trim());
}

function detectDelimiter(lines: string[]): "tab" | "pipe" | "csv" | "spaces" {
  const sample = lines.slice(0, 6);
  const tabCount = sample.filter((l) => l.includes("\t")).length;
  if (tabCount >= Math.min(2, sample.length) || (sample[0]?.includes("\t") && sample[0].split("\t").length >= 3)) {
    return "tab";
  }
  const pipeCount = sample.filter((l) => l.split("|").length >= 3).length;
  if (pipeCount >= 1) {
    return "pipe";
  }
  const commaRows = sample.filter(
    (l) => l.split(",").length >= 3 && l.split(/\s{2,}/).length < 3
  ).length;
  if (commaRows >= Math.min(2, sample.length)) {
    return "csv";
  }
  return "spaces";
}

function scoreHeaderRow(cells: string[]): number {
  let hits = 0;
  for (const c of cells) {
    const norm = normalizeHeaderToken(c);
    const bare = norm.replace(/\./g, "");
    if (
      RANK_ALIASES.has(norm) ||
      RANK_ALIASES.has(bare) ||
      NAME_ALIASES.has(bare) ||
      TITLE_ALIASES.has(bare) ||
      FED_ALIASES.has(bare) ||
      RATING_ALIASES.has(bare) ||
      SCORE_ALIASES.has(norm) ||
      SCORE_ALIASES.has(bare) ||
      BYE_ALIASES.has(bare) ||
      parseRoundHeaderNumber(c) !== null
    ) {
      hits += 1;
    }
  }
  return hits;
}

export function parseByeRequestsCell(
  raw: string | undefined,
  defaultRound: number
): Record<number, Exclude<ByeType, "none">> {
  const result: Record<number, Exclude<ByeType, "none">> = {};
  if (!raw) return result;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:-|none|no|n\/a|0\s*byes?)$/i.test(trimmed)) {
    return result;
  }

  const parts = trimmed.split(/[;,]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (/\b(?:wd|withdrawn|withdrew|quit|drop(?:ped)?)\b/.test(lower)) {
      result[defaultRound] = "withdraw";
      continue;
    }

    const sanitizedPart = part.replace(/\b(?:0\.5|1\/2|½)\b/gi, "");
    const explicitList = [
      ...sanitizedPart.matchAll(/(?:rd|rnd|round|r)?\.?\s*(\d{1,2})\s*(?:\(([^)]+)\)|:\s*([^\s,;]+)|([huf]))?/gi),
    ].filter((m) => m[0].trim().length > 0);

    const hasRoundToken =
      /(?:^|\b)(?:rd|rnd|round|r)\.?\s*\d{1,2}/i.test(part) ||
      /^\d{1,2}(?:\s*\([^)]+\)|\s+[huf]|\s+\d{1,2})*$/i.test(part);

    if (hasRoundToken && explicitList.length > 0) {
      for (const m of explicitList) {
        const rd = Number.parseInt(m[1], 10);
        if (!Number.isFinite(rd) || rd < 1 || rd > 30) continue;
        const mod = (m[2] || m[3] || m[4] || "").toLowerCase();
        let kind: Exclude<ByeType, "none"> = "half";
        if (mod.includes("wd") || mod.includes("with")) kind = "withdraw";
        else if (mod === "0" || mod === "u" || mod.includes("zero") || mod.includes("unp")) kind = "zero";
        else if (mod === "1" || mod === "f" || mod.includes("full")) kind = "full";
        result[rd] = kind;
      }
      continue;
    }

    if (/^(?:yes|y|true|h|half|1\/2|½|0\.5|req|bye)$/i.test(lower) || /\b(?:half|0\.5|1\/2)\b/.test(lower)) {
      result[defaultRound] = "half";
    } else if (/^(?:0|u|zero|unpaired)$/i.test(lower) || /\bzero\b/.test(lower)) {
      result[defaultRound] = "zero";
    } else if (/^(?:1|f|full)$/i.test(lower) || /\bfull\b/.test(lower)) {
      result[defaultRound] = "full";
    }
  }
  return result;
}

function parseRoundResultCell(raw: string | undefined): {
  opponentRank?: number;
  color?: ColorPref;
  points: number;
  isFullBye?: boolean;
} {
  if (!raw) return { points: 0 };
  const s = raw.trim();
  if (!s || s === "-" || s === "0F" || s === "-0-" || /^u$/i.test(s)) {
    return { points: 0 };
  }

  // Standard pairing notation: 12w1, 12W+, 4b0, 7w½, 7w0.5, 7w=
  const pairMatch = s.match(/^(\d+)\s*([wbWB])\s*(1\/2|½|0\.5|0|1|\+|-|=)?$/);
  if (pairMatch) {
    const opponentRank = Number.parseInt(pairMatch[1], 10);
    const color = pairMatch[2].toUpperCase() as ColorPref;
    const resTok = pairMatch[3] ?? "";
    let points = 0;
    if (resTok === "1" || resTok === "+") points = 1;
    else if (resTok === "½" || resTok === "0.5" || resTok === "1/2" || resTok === "=") points = 0.5;
    return { opponentRank, color, points };
  }

  // Alternate USCF / Swips notation: W12, B4, 12W, 4B
  const altMatch = s.match(/^([wbWB])\s*(\d+)$/);
  if (altMatch) {
    return {
      color: altMatch[1].toUpperCase() as ColorPref,
      opponentRank: Number.parseInt(altMatch[2], 10),
      points: 0,
    };
  }

  if (/^(?:1B|-B-|BYE|B)$/i.test(s)) {
    return { points: 1, isFullBye: true };
  }
  if (/^(?:\+|1F)$/i.test(s)) {
    return { points: 1, isFullBye: false };
  }
  if (/^(?:½|0\.5|1\/2|H|-H-|½B|0\.5B)$/i.test(s)) {
    return { points: 0.5 };
  }
  return { points: 0 };
}

function cleanPlayerName(rawName: string): { name: string; title?: string } {
  const tokens = rawName.trim().split(/\s+/);
  if (tokens.length >= 2 && TITLE_PREFIXES.has(tokens[0].toUpperCase())) {
    return { title: tokens[0].toUpperCase(), name: tokens.slice(1).join(" ") };
  }
  return { name: rawName.trim() };
}

export function parseTournamentTable(
  rawText: string,
  targetRound = 1
): ParsedTournamentResult {
  const rawLines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !/^[-=|+ ]+$/.test(l.trim()));

  if (rawLines.length === 0) {
    return {
      players: [],
      columns: {
        delimiter: "tab",
        headerLineIndex: -1,
        headers: [],
        mappedColumns: {},
        roundColumns: [],
        warnings: ["Paste a player table copied from a tournament website."],
      },
      inferredRound: 1,
    };
  }

  const delimiter = detectDelimiter(rawLines);
  let headerIdx = -1;
  let bestScore = 0;
  const searchLimit = Math.min(rawLines.length, 5);

  for (let i = 0; i < searchLimit; i += 1) {
    const cells = splitRow(rawLines[i], delimiter);
    const sc = scoreHeaderRow(cells);
    if (sc >= 2 && sc > bestScore) {
      bestScore = sc;
      headerIdx = i;
    }
  }

  const headers = headerIdx >= 0 ? splitRow(rawLines[headerIdx], delimiter) : [];
  const dataLines = headerIdx >= 0 ? rawLines.slice(headerIdx + 1) : rawLines;

  let rankCol = -1;
  let nameCol = -1;
  let titleCol = -1;
  let fedCol = -1;
  let ratingCol = -1;
  let scoreCol = -1;
  let byeCol = -1;
  const roundCols: { col: number; roundNum: number }[] = [];
  const mappedColumns: Record<string, string> = {};

  headers.forEach((h, idx) => {
    const norm = normalizeHeaderToken(h);
    const bare = norm.replace(/\./g, "");
    const rdNum = parseRoundHeaderNumber(h);

    if (rdNum !== null) {
      roundCols.push({ col: idx, roundNum: rdNum });
      return;
    }
    if (rankCol === -1 && (RANK_ALIASES.has(norm) || RANK_ALIASES.has(bare))) {
      rankCol = idx;
      mappedColumns["Rank"] = h;
    } else if (nameCol === -1 && NAME_ALIASES.has(bare)) {
      nameCol = idx;
      mappedColumns["Player"] = h;
    } else if (titleCol === -1 && TITLE_ALIASES.has(bare)) {
      titleCol = idx;
      mappedColumns["Title"] = h;
    } else if (fedCol === -1 && FED_ALIASES.has(bare)) {
      fedCol = idx;
      mappedColumns["Fed"] = h;
    } else if (ratingCol === -1 && RATING_ALIASES.has(bare)) {
      ratingCol = idx;
      mappedColumns["Rating"] = h;
    } else if (scoreCol === -1 && (SCORE_ALIASES.has(norm) || SCORE_ALIASES.has(bare))) {
      scoreCol = idx;
      mappedColumns["Score"] = h;
    } else if (byeCol === -1 && BYE_ALIASES.has(bare)) {
      byeCol = idx;
      mappedColumns["Bye Req"] = h;
    }
  });

  if (roundCols.length > 0) {
    mappedColumns["Rounds"] = roundCols.map((r) => `R${r.roundNum}`).join(", ");
  }

  const warnings: string[] = [];
  if (headerIdx === -1) {
    warnings.push(
      "No table header row recognized; parsed lines using positional detection (Rank / Name / Rating / Score)."
    );
  }

  interface TempParsedRow {
    startRank: number;
    name: string;
    title?: string;
    federation?: string;
    rating: number;
    explicitScore: number | null;
    roundCells: { roundNum: number; raw: string }[];
    byeRequests: Record<number, Exclude<ByeType, "none">>;
  }

  const parsedRows: TempParsedRow[] = [];

  for (let i = 0; i < dataLines.length; i += 1) {
    const line = dataLines[i];
    const cells = splitRow(line, delimiter);
    if (cells.length === 0) continue;

    // Skip repeated header lines if pasted across multi-page tables
    if (headerIdx >= 0 && scoreHeaderRow(cells) >= 3) {
      continue;
    }

    let startRank = parsedRows.length + 1;
    let rawName = "";
    let title: string | undefined;
    let federation: string | undefined;
    let rating = 0;
    let explicitScore: number | null = null;
    let byeRequests: Record<number, Exclude<ByeType, "none">> = {};
    const roundCells: { roundNum: number; raw: string }[] = [];

    if (headerIdx >= 0) {
      if (rankCol >= 0 && cells[rankCol]) {
        const parsedRk = Number.parseInt(cells[rankCol].replace(/[^0-9]/g, ""), 10);
        if (Number.isFinite(parsedRk) && parsedRk > 0) startRank = parsedRk;
      }
      if (nameCol >= 0 && cells[nameCol]) {
        rawName = cells[nameCol];
      } else {
        // Fallback: pick first cell containing letters that isn't rank/fed/rating
        rawName =
          cells.find((c, idx) => idx !== rankCol && idx !== fedCol && /[a-zA-Z]{2,}/.test(c)) ?? "";
      }
      if (titleCol >= 0 && cells[titleCol]) {
        const tok = cells[titleCol].trim().toUpperCase();
        if (tok && tok !== "-") title = tok;
      }
      if (fedCol >= 0 && cells[fedCol]) {
        const tok = cells[fedCol].trim();
        if (tok && tok !== "-") federation = tok;
      }
      if (ratingCol >= 0) {
        rating = parseRatingToken(cells[ratingCol]);
      }
      if (scoreCol >= 0 && cells[scoreCol] !== undefined) {
        explicitScore = parseScoreToken(cells[scoreCol]);
      }
      if (byeCol >= 0) {
        byeRequests = parseByeRequestsCell(cells[byeCol], targetRound);
      }
      for (const rc of roundCols) {
        if (cells[rc.col] !== undefined) {
          roundCells.push({ roundNum: rc.roundNum, raw: cells[rc.col] });
        }
      }
    } else {
      // Positional / single-line fallback
      const tokens = delimiter === "spaces" ? line.trim().split(/\s+/) : cells;
      let cursor = 0;
      if (tokens[0] && /^\d+\.?$/.test(tokens[0])) {
        startRank = Number.parseInt(tokens[0], 10);
        cursor = 1;
      }
      const tailNums: string[] = [];
      let end = tokens.length;
      while (end > cursor && /^[\d½.,]+$/.test(tokens[end - 1])) {
        tailNums.unshift(tokens[end - 1]);
        end -= 1;
      }
      rawName = tokens.slice(cursor, end).join(" ");
      if (tailNums.length >= 2) {
        rating = parseRatingToken(tailNums[0]);
        explicitScore = parseScoreToken(tailNums[1]);
      } else if (tailNums.length === 1) {
        const n = parseScoreToken(tailNums[0]);
        if (n >= 100) rating = Math.round(n);
        else explicitScore = n;
      }
    }

    const cleaned = cleanPlayerName(rawName);
    if (!cleaned.name) continue;
    if (!title && cleaned.title) title = cleaned.title;

    parsedRows.push({
      startRank,
      name: cleaned.name,
      title,
      federation,
      rating,
      explicitScore,
      roundCells,
      byeRequests,
    });
  }

  // Build unique IDs keyed by startRank (disambiguate duplicates without collisions)
  const rankToId = new Map<number, string>();
  const usedRanks = new Set<number>();
  const players: SwissPlayer[] = parsedRows.map((row) => {
    let uniqueRank = row.startRank;
    while (usedRanks.has(uniqueRank)) {
      uniqueRank += 1;
    }
    usedRanks.add(uniqueRank);
    const id = `p-${uniqueRank}`;
    if (!rankToId.has(row.startRank)) {
      rankToId.set(row.startRank, id);
    }
    return {
      id,
      startRank: uniqueRank,
      name: row.name,
      title: row.title,
      federation: row.federation,
      rating: row.rating,
      score: row.explicitScore ?? 0,
      opponentsPlayed: [],
      colorHistory: [],
      byeRequests: row.byeRequests,
      hadFullBye: false,
    };
  });

  players.forEach((player, idx) => {
    const row = parsedRows[idx];
    let derivedScore = 0;
    for (const rc of row.roundCells) {
      if (rc.roundNum >= targetRound) continue;
      const parsed = parseRoundResultCell(rc.raw);
      derivedScore += parsed.points;
      if (parsed.color) player.colorHistory.push(parsed.color);
      if (parsed.isFullBye) player.hadFullBye = true;
      if (parsed.opponentRank !== undefined) {
        const oppId = rankToId.get(parsed.opponentRank) ?? `p-${parsed.opponentRank}`;
        if (oppId !== player.id && !player.opponentsPlayed.includes(oppId)) {
          player.opponentsPlayed.push(oppId);
        }
      }
    }
    if (row.explicitScore === null) {
      player.score = derivedScore;
    }
  });

  const maxRoundCol = roundCols.reduce((acc, c) => Math.max(acc, c.roundNum), 0);
  const inferredRound = maxRoundCol > 0 ? maxRoundCol + 1 : 1;

  return {
    players,
    columns: {
      delimiter,
      headerLineIndex: headerIdx,
      headers,
      mappedColumns,
      roundColumns: roundCols.map((r) => r.roundNum),
      warnings,
    },
    inferredRound,
  };
}

function computeColorStats(history: ColorPref[]): {
  colorBalance: number;
  lastColor: ColorPref | null;
  consecutiveCount: number;
} {
  let w = 0;
  let b = 0;
  for (const c of history) {
    if (c === "W") w += 1;
    else b += 1;
  }
  const lastColor = history.length > 0 ? history[history.length - 1] : null;
  let consecutiveCount = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i] === lastColor) consecutiveCount += 1;
    else break;
  }
  return { colorBalance: w - b, lastColor, consecutiveCount };
}

function chooseBoardColors(
  a: PlayerRoundState,
  b: PlayerRoundState,
  boardIndexZeroBased: number
): { white: PlayerRoundState; black: PlayerRoundState; colorViolation: boolean } {
  const evalAssign = (w: PlayerRoundState, bl: PlayerRoundState) => {
    const wWouldTriple = w.lastColor === "W" && w.consecutiveCount >= 2;
    const bWouldTriple = bl.lastColor === "B" && bl.consecutiveCount >= 2;
    const wWouldDouble = w.lastColor === "W";
    const bWouldDouble = bl.lastColor === "B";
    const wNewDiff = Math.abs(w.colorBalance + 1);
    const bNewDiff = Math.abs(bl.colorBalance - 1);

    let penalty = 0;
    if (wWouldTriple) penalty += 10000;
    if (bWouldTriple) penalty += 10000;
    if (wNewDiff > 2) penalty += 5000;
    if (bNewDiff > 2) penalty += 5000;
    if (wWouldDouble) penalty += 250;
    if (bWouldDouble) penalty += 250;
    penalty += wNewDiff * 40 + bNewDiff * 40;
    return {
      penalty,
      violation: wWouldTriple || bWouldTriple || wNewDiff > 2 || bNewDiff > 2,
    };
  };

  const ab = evalAssign(a, b);
  const ba = evalAssign(b, a);

  if (ab.penalty < ba.penalty) {
    return { white: a, black: b, colorViolation: ab.violation };
  }
  if (ba.penalty < ab.penalty) {
    return { white: b, black: a, colorViolation: ba.violation };
  }
  // Equal preference (e.g. Round 1): FIDE alternates higher seed White on odd boards (0,2,...) and Black on even boards
  const higherFirst =
    a.effectiveScore !== b.effectiveScore
      ? a.effectiveScore > b.effectiveScore
      : a.player.rating !== b.player.rating
        ? a.player.rating >= b.player.rating
        : a.player.startRank <= b.player.startRank;
  const higher = higherFirst ? a : b;
  const lower = higherFirst ? b : a;
  const chosenWhite = boardIndexZeroBased % 2 === 0 ? higher : lower;
  const chosenBlack = chosenWhite === a ? b : a;
  return {
    white: chosenWhite,
    black: chosenBlack,
    colorViolation: chosenWhite === a ? ab.violation : ba.violation,
  };
}

function pairScoreEdgeCost(
  a: PlayerRoundState,
  b: PlayerRoundState,
  boardHint: number,
  forbidRepeatOpponents: boolean
): number {
  const isRepeat =
    a.player.opponentsPlayed.includes(b.player.id) ||
    b.player.opponentsPlayed.includes(a.player.id);
  const { colorViolation } = chooseBoardColors(a, b, boardHint);
  const wTest = chooseBoardColors(a, b, boardHint);
  const scoreGap = Math.abs(a.effectiveScore - b.effectiveScore);
  const sameColorBoth =
    a.lastColor !== null &&
    b.lastColor !== null &&
    a.lastColor === b.lastColor &&
    Math.sign(a.colorBalance) === Math.sign(b.colorBalance);

  let cost = 0;
  if (isRepeat) cost += forbidRepeatOpponents ? 1_000_000_000 : 100_000;
  if (colorViolation) cost += 2_000_000;
  cost += Math.round(scoreGap * 100) * 10_000;
  if (sameColorBoth) cost += 500;
  if (wTest.white.lastColor === "W" || wTest.black.lastColor === "B") cost += 120;
  return cost;
}

function pairWithinGroupBacktrack(
  ordered: PlayerRoundState[],
  forbidRepeatOpponents: boolean
): { pairs: [PlayerRoundState, PlayerRoundState][]; totalCost: number } {
  const n = ordered.length;
  if (n === 0) return { pairs: [], totalCost: 0 };

  // Fast Dutch natural split attempt first: S1[i] vs S2[i] when group size is even
  const half = Math.floor(n / 2);
  let naturalCost = 0;
  let naturalClean = true;
  const naturalPairs: [PlayerRoundState, PlayerRoundState][] = [];
  for (let i = 0; i < half; i += 1) {
    const a = ordered[i];
    const b = ordered[half + i];
    const c = pairScoreEdgeCost(a, b, i, forbidRepeatOpponents);
    naturalPairs.push([a, b]);
    naturalCost += c;
    if (c >= 500) naturalClean = false;
  }
  if (naturalClean) {
    return { pairs: naturalPairs, totalCost: naturalCost };
  }

  // Exact backtracking search with pruning for small-to-medium pools, greedy fallback for huge pools
  const used = new Array<boolean>(n).fill(false);
  let bestCost = Number.POSITIVE_INFINITY;
  let bestPairs: [number, number][] = [];
  const currentPairs: [number, number][] = [];
  let steps = 0;
  const MAX_STEPS = 40_000;

  const dfs = (firstUnused: number, accCost: number) => {
    if (steps >= MAX_STEPS) return;
    steps += 1;
    while (firstUnused < n && used[firstUnused]) {
      firstUnused += 1;
    }
    if (firstUnused >= n) {
      if (accCost < bestCost) {
        bestCost = accCost;
        bestPairs = currentPairs.slice();
      }
      return;
    }

    const a = ordered[firstUnused];
    used[firstUnused] = true;

    // Candidate partners ordered by Dutch split proximity (prefer half away first, then close score)
    const candidates: { idx: number; cost: number; dutchDist: number }[] = [];
    for (let j = firstUnused + 1; j < n; j += 1) {
      if (used[j]) continue;
      const c = pairScoreEdgeCost(a, ordered[j], currentPairs.length, forbidRepeatOpponents);
      if (accCost + c >= bestCost) continue;
      const idealPartner = Math.min(n - 1, firstUnused + Math.max(1, Math.floor((n - currentPairs.length * 2) / 2)));
      candidates.push({
        idx: j,
        cost: c,
        dutchDist: Math.abs(j - idealPartner),
      });
    }
    candidates.sort((x, y) => x.cost - y.cost || x.dutchDist - y.dutchDist);

    const branchCap = n > 24 ? 4 : candidates.length;
    for (let k = 0; k < Math.min(branchCap, candidates.length); k += 1) {
      const cand = candidates[k];
      used[cand.idx] = true;
      currentPairs.push([firstUnused, cand.idx]);
      dfs(firstUnused + 1, accCost + cand.cost);
      currentPairs.pop();
      used[cand.idx] = false;
      if (bestCost === 0) break;
    }

    used[firstUnused] = false;
  };

  dfs(0, 0);

  if (bestPairs.length === half) {
    return {
      pairs: bestPairs.map(([i, j]) => [ordered[i], ordered[j]]),
      totalCost: bestCost,
    };
  }

  // Fallback greedy matching if search budget hit on massive pool
  const fallbackUsed = new Array<boolean>(n).fill(false);
  const fallbackPairs: [PlayerRoundState, PlayerRoundState][] = [];
  let fallbackCost = 0;
  for (let i = 0; i < n; i += 1) {
    if (fallbackUsed[i]) continue;
    fallbackUsed[i] = true;
    let bestJ = -1;
    let minC = Number.POSITIVE_INFINITY;
    for (let j = i + 1; j < n; j += 1) {
      if (fallbackUsed[j]) continue;
      const c = pairScoreEdgeCost(ordered[i], ordered[j], fallbackPairs.length, forbidRepeatOpponents);
      if (c < minC) {
        minC = c;
        bestJ = j;
      }
    }
    if (bestJ !== -1) {
      fallbackUsed[bestJ] = true;
      fallbackPairs.push([ordered[i], ordered[bestJ]]);
      fallbackCost += minC;
    }
  }
  return { pairs: fallbackPairs, totalCost: fallbackCost };
}

export function generateSwissPairings(
  players: SwissPlayer[],
  round: number,
  options: SwissPairingOptions
): SwissRoundResult {
  const warnings: string[] = [];
  const byes: SwissByeEntry[] = [];
  const activePlayers: SwissPlayer[] = [];

  for (const p of players) {
    const req = p.byeRequests[round];
    if (req === "withdraw") {
      byes.push({
        player: p,
        type: "withdraw",
        pointsAwarded: 0,
        reason: `Withdrawn for Round ${round}`,
      });
    } else if (req === "half") {
      byes.push({
        player: p,
        type: "half",
        pointsAwarded: 0.5,
        reason: `½-pt requested bye (Round ${round})`,
      });
    } else if (req === "zero") {
      byes.push({
        player: p,
        type: "zero",
        pointsAwarded: 0,
        reason: `0-pt unpaired bye (Round ${round})`,
      });
    } else if (req === "full") {
      byes.push({
        player: p,
        type: "full",
        pointsAwarded: 1,
        reason: `1-pt full requested bye (Round ${round})`,
      });
    } else {
      activePlayers.push(p);
    }
  }

  // Handle odd active count with lowest-score / no-prior-full-bye forced pairing bye
  if (activePlayers.length % 2 === 1) {
    const sortedForBye = [...activePlayers].sort(
      (a, b) =>
        Number(a.hadFullBye) - Number(b.hadFullBye) ||
        a.score - b.score ||
        a.rating - b.rating ||
        b.startRank - a.startRank
    );
    const byeReceiver = sortedForBye[0];
    const idx = activePlayers.findIndex((p) => p.id === byeReceiver.id);
    if (idx !== -1) activePlayers.splice(idx, 1);
    byes.push({
      player: byeReceiver,
      type: "pairing_bye",
      pointsAwarded: options.oddByePoints,
      reason: `Forced odd-field pairing bye (${options.oddByePoints} pt)`,
    });
  }

  // Compute Accelerated Swiss Group A cutoff over initial seeded order
  const acceleratedMethod = options.acceleratedMethod ?? "fixed";
  const roundVirtualBonus = !options.accelerated
    ? 0
    : acceleratedMethod === "baku"
      ? round <= 3
        ? 1.0
        : round <= 5
          ? 0.5
          : 0
      : round <= Math.max(1, options.acceleratedRounds)
        ? (options.acceleratedBonus ?? 1.0)
        : 0;
  const acceleratedApplied = roundVirtualBonus > 0;
  const seededAll = [...players].sort(
    (a, b) => b.rating - a.rating || a.startRank - b.startRank
  );
  const acceleratedCutoffCount = acceleratedApplied
    ? Math.min(
        activePlayers.length,
        2 * Math.ceil(activePlayers.length / 4)
      )
    : 0;
  const topHalfIds = new Set(
    seededAll
      .filter((p) => activePlayers.some((ap) => ap.id === p.id))
      .slice(0, acceleratedCutoffCount)
      .map((p) => p.id)
  );

  const states: PlayerRoundState[] = activePlayers.map((player) => {
    const virtualBonus =
      acceleratedApplied && topHalfIds.has(player.id) ? roundVirtualBonus : 0;
    const cs = computeColorStats(player.colorHistory);
    return {
      player,
      actualScore: player.score,
      virtualBonus,
      effectiveScore: player.score + virtualBonus,
      ...cs,
    };
  });

  // Order all active players descending by effective score, then rating, then startRank
  states.sort(
    (a, b) =>
      b.effectiveScore - a.effectiveScore ||
      b.player.rating - a.player.rating ||
      a.player.startRank - b.player.startRank
  );

  // Pair score brackets sequentially; try single-bracket Dutch pairing first,
  // carry downfloaters to the next bracket, and fall back to global backtracking if any cross-bracket repeat emerges.
  let finalPairs: [PlayerRoundState, PlayerRoundState][] = [];
  if (states.length > 0) {
    const brackets = new Map<number, PlayerRoundState[]>();
    for (const st of states) {
      const key = Math.round(st.effectiveScore * 10);
      const list = brackets.get(key) ?? [];
      list.push(st);
      brackets.set(key, list);
    }

    const bracketScores = [...brackets.keys()].sort((a, b) => b - a);
    let downfloaters: PlayerRoundState[] = [];
    const assembled: [PlayerRoundState, PlayerRoundState][] = [];

    for (let bi = 0; bi < bracketScores.length; bi += 1) {
      const pool = [...downfloaters, ...(brackets.get(bracketScores[bi]) ?? [])];
      downfloaters = [];

      if (pool.length === 0) continue;
      if (pool.length % 2 === 1 && bi < bracketScores.length - 1) {
        // Float down the lowest-ranked player in this bracket (unless global backtracking overrides)
        downfloaters = [pool.pop()!];
      }
      if (pool.length >= 2) {
        const res = pairWithinGroupBacktrack(pool, options.forbidRepeatOpponents);
        assembled.push(...res.pairs);
      }
    }

    const hasBadPair =
      options.forbidRepeatOpponents &&
      assembled.some(([a, b]) => {
        const repeat =
          a.player.opponentsPlayed.includes(b.player.id) ||
          b.player.opponentsPlayed.includes(a.player.id);
        return repeat;
      });

    if (hasBadPair || assembled.length * 2 !== states.length) {
      const globalRes = pairWithinGroupBacktrack(states, options.forbidRepeatOpponents);
      finalPairs = globalRes.pairs;
    } else {
      finalPairs = assembled;
    }
  }

  // Sort resulting boards by higher-scorer effective score, then top board score, then rating
  finalPairs.sort((p1, p2) => {
    const top1 = Math.max(p1[0].effectiveScore, p1[1].effectiveScore);
    const top2 = Math.max(p2[0].effectiveScore, p2[1].effectiveScore);
    if (top2 !== top1) return top2 - top1;
    const sum1 = p1[0].effectiveScore + p1[1].effectiveScore;
    const sum2 = p2[0].effectiveScore + p2[1].effectiveScore;
    if (sum2 !== sum1) return sum2 - sum1;
    const maxR1 = Math.max(p1[0].player.rating, p1[1].player.rating);
    const maxR2 = Math.max(p2[0].player.rating, p2[1].player.rating);
    return maxR2 - maxR1;
  });

  const pairings: SwissBoardPairing[] = finalPairs.map(([a, b], idx) => {
    const { white, black, colorViolation } = chooseBoardColors(a, b, idx);
    const isRepeatOpponent =
      white.player.opponentsPlayed.includes(black.player.id) ||
      black.player.opponentsPlayed.includes(white.player.id);

    const notes: string[] = [];
    if (white.actualScore !== black.actualScore && !acceleratedApplied) {
      notes.push("Float");
    } else if (white.effectiveScore !== black.effectiveScore) {
      notes.push("Float");
    }
    if (acceleratedApplied && (white.virtualBonus > 0 || black.virtualBonus > 0)) {
      notes.push(
        white.virtualBonus > 0 && black.virtualBonus > 0
          ? `Accel +${roundVirtualBonus.toFixed(1)} Group A`
          : "Cross-group Float"
      );
    }
    if (isRepeatOpponent) notes.push("Repeat Opponent");
    if (colorViolation) notes.push("Color Streak");

    return {
      board: idx + 1,
      white,
      black,
      isRepeatOpponent,
      colorViolation,
      floatNote: notes.length > 0 ? notes.join(" · ") : null,
    };
  });

  const repeatCount = pairings.filter((p) => p.isRepeatOpponent).length;
  if (repeatCount > 0) {
    warnings.push(
      `${repeatCount} board(s) had repeat opponents because no zero-rematch pairing existed among remaining active players.`
    );
  }

  return {
    round,
    acceleratedApplied,
    acceleratedBonus: roundVirtualBonus,
    acceleratedCutoffCount,
    pairings,
    byes,
    warnings,
  };
}

export function applyRoundResults(
  players: SwissPlayer[],
  roundResult: SwissRoundResult,
  resultsByBoard: Record<number, BoardResult>
): SwissPlayer[] {
  const byId = new Map<string, SwissPlayer>();
  const updated = players.map((p) => {
    const clone: SwissPlayer = {
      ...p,
      opponentsPlayed: [...p.opponentsPlayed],
      colorHistory: [...p.colorHistory],
      byeRequests: { ...p.byeRequests },
    };
    byId.set(clone.id, clone);
    return clone;
  });

  for (const board of roundResult.pairings) {
    const res = resultsByBoard[board.board];
    if (!res) {
      throw new Error(`Missing result for Board ${board.board}.`);
    }
    const white = byId.get(board.white.player.id);
    const black = byId.get(board.black.player.id);
    if (!white || !black) continue;

    if (res === "1-0" || res === "1-0F") {
      white.score += 1;
    } else if (res === "0-1" || res === "0-1F") {
      black.score += 1;
    } else if (res === "1/2-1/2") {
      white.score += 0.5;
      black.score += 0.5;
    }

    if (!white.opponentsPlayed.includes(black.id)) {
      white.opponentsPlayed.push(black.id);
    }
    if (!black.opponentsPlayed.includes(white.id)) {
      black.opponentsPlayed.push(white.id);
    }

    // Over-the-board games count toward color balance/streak; unplayed forfeits do not
    const isForfeit = res === "1-0F" || res === "0-1F";
    if (!isForfeit) {
      white.colorHistory.push("W");
      black.colorHistory.push("B");
    }
  }

  for (const bye of roundResult.byes) {
    const p = byId.get(bye.player.id);
    if (!p) continue;
    p.score += bye.pointsAwarded;
    if (bye.type === "pairing_bye") {
      p.hadFullBye = true;
    }
  }

  return updated;
}

export function sortStandings(players: SwissPlayer[]): SwissPlayer[] {
  return [...players].sort(
    (a, b) =>
      b.score - a.score ||
      b.rating - a.rating ||
      a.startRank - b.startRank
  );
}

