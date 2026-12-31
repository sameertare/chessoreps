import { cleanCastlingFen } from "./chessTensor";
import { parseMultiGamePgn } from "./gameAnalysis";

export type TreeSideFilter = "both" | "white" | "black";

export interface TreeMoveStat {
  uci: string;
  san: string;
  nextNormFen: string;
  nextFen: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  winPct: number;
  drawPct: number;
  lossPct: number;
  sharePct: number;
  opening: string | null;
}

export interface TreeGameRef {
  gameIndex: number;
  white: string;
  black: string;
  whiteElo: number | null;
  blackElo: number | null;
  opponent: string;
  opponentElo: number | null;
  playerColor: "w" | "b";
  result: string;
  outcome: "win" | "draw" | "loss" | "none";
  date: string | null;
  pliesCount: number;
  url: string | null;
  opening: string | null;
}

export interface TreePositionNode {
  normFen: string;
  totalGames: number;
  wins: number;
  draws: number;
  losses: number;
  longestPlies: number;
  shortestPlies: number;
  lastPlayed: string | null;
  avgOpponentElo: number | null;
  moves: TreeMoveStat[];
  gameIds: number[];
}

export interface InteractiveRepertoireTree {
  rootNormFen: string;
  rootFen: string;
  totalGames: number;
  whiteGames: number;
  blackGames: number;
  positionsCount: number;
  positions: Record<string, TreePositionNode>;
  games: TreeGameRef[];
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const START_NORM_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";

function normFen4(fen: string): string {
  return cleanCastlingFen(fen).trim().split(/\s+/).slice(0, 4).join(" ");
}

function outcomeForSide(
  result: string | undefined,
  playerColor: "w" | "b"
): "win" | "draw" | "loss" | "none" {
  const r = (result ?? "").trim();
  if (r === "1/2-1/2" || r === "½-½") return "draw";
  if (r === "1-0") return playerColor === "w" ? "win" : "loss";
  if (r === "0-1") return playerColor === "b" ? "win" : "loss";
  return "none";
}

export function buildInteractiveTreeFromPgn(
  gamesPgn: string,
  playerNames: string[],
  sideFilter: TreeSideFilter = "both",
  maxPly = 30
): InteractiveRepertoireTree {
  const lowerNames = new Set(
    playerNames.map((n) => n.trim().toLowerCase()).filter(Boolean)
  );

  const parsed = parseMultiGamePgn(gamesPgn);
  const games: TreeGameRef[] = [];
  const rawPositions = new Map<
    string,
    {
      normFen: string;
      totalGames: number;
      wins: number;
      draws: number;
      losses: number;
      gameIds: number[];
      moves: Map<
        string,
        {
          uci: string;
          san: string;
          nextNormFen: string;
          nextFen: string;
          games: number;
          wins: number;
          draws: number;
          losses: number;
          opening: string | null;
        }
      >;
    }
  >();

  let totalGames = 0;
  let whiteGames = 0;
  let blackGames = 0;

  for (const item of parsed.games) {
    const { headers, plies } = item.parsed;
    if (plies.length === 0) continue;

    const wName = (headers.White ?? "").trim().toLowerCase();
    const bName = (headers.Black ?? "").trim().toLowerCase();

    let playerColor: "w" | "b" | null = null;
    if (lowerNames.size > 0) {
      if (lowerNames.has(wName)) playerColor = "w";
      else if (lowerNames.has(bName)) playerColor = "b";
    }
    // Fallback if username header didn't match (e.g. anonymous / single-side tree)
    if (!playerColor) {
      if (sideFilter === "white") playerColor = "w";
      else if (sideFilter === "black") playerColor = "b";
      else playerColor = "w";
    }

    if (sideFilter === "white" && playerColor !== "w") continue;
    if (sideFilter === "black" && playerColor !== "b") continue;

    const outcome = outcomeForSide(headers.Result, playerColor);
    const opening = headers.Opening || null;
    const rawUrl = (headers.Link || headers.Site || headers.GameURL || "").trim();
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : null;
    const whiteName = (headers.White ?? "White").trim() || "White";
    const blackName = (headers.Black ?? "Black").trim() || "Black";
    const wEloRaw = Number.parseInt(headers.WhiteElo ?? "", 10);
    const bEloRaw = Number.parseInt(headers.BlackElo ?? "", 10);
    const whiteElo = Number.isFinite(wEloRaw) ? wEloRaw : null;
    const blackElo = Number.isFinite(bEloRaw) ? bEloRaw : null;
    const opponentElo = playerColor === "w" ? blackElo : whiteElo;
    const gameId = games.length;
    games.push({
      gameIndex: gameId,
      white: whiteName,
      black: blackName,
      whiteElo,
      blackElo,
      opponent: playerColor === "w" ? blackName : whiteName,
      opponentElo,
      playerColor,
      result: (headers.Result ?? "*").trim(),
      outcome,
      date: headers.UTCDate || headers.Date || null,
      pliesCount: plies.length,
      url,
      opening,
    });

    totalGames += 1;
    if (playerColor === "w") whiteGames += 1;
    else blackGames += 1;

    const limit = Math.min(plies.length, maxPly);
    const seenPositions = new Set<string>();
    const seenMoves = new Set<string>();
    for (let i = 0; i < limit; i += 1) {
      const ply = plies[i];
      const key = normFen4(ply.fenBefore);
      const nextKey = normFen4(ply.fenAfter);

      let pos = rawPositions.get(key);
      if (!pos) {
        pos = {
          normFen: key,
          totalGames: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          gameIds: [],
          moves: new Map(),
        };
        rawPositions.set(key, pos);
      }

      if (!seenPositions.has(key)) {
        seenPositions.add(key);
        pos.totalGames += 1;
        pos.gameIds.push(gameId);
        if (outcome === "win") pos.wins += 1;
        else if (outcome === "draw") pos.draws += 1;
        else if (outcome === "loss") pos.losses += 1;
      }

      let mv = pos.moves.get(ply.uci);
      if (!mv) {
        mv = {
          uci: ply.uci,
          san: ply.san,
          nextNormFen: nextKey,
          nextFen: ply.fenAfter,
          games: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          opening,
        };
        pos.moves.set(ply.uci, mv);
      }
      const moveKey = `${key}|${ply.uci}`;
      if (!seenMoves.has(moveKey)) {
        seenMoves.add(moveKey);
        mv.games += 1;
        if (outcome === "win") mv.wins += 1;
        else if (outcome === "draw") mv.draws += 1;
        else if (outcome === "loss") mv.losses += 1;
      }
      if (!mv.opening && opening) mv.opening = opening;
    }
  }

  const positions: Record<string, TreePositionNode> = {};
  for (const [key, pos] of rawPositions.entries()) {
    const moves: TreeMoveStat[] = Array.from(pos.moves.values())
      .map((mv) => {
        const decided = mv.wins + mv.draws + mv.losses;
        return {
          uci: mv.uci,
          san: mv.san,
          nextNormFen: mv.nextNormFen,
          nextFen: mv.nextFen,
          games: mv.games,
          wins: mv.wins,
          draws: mv.draws,
          losses: mv.losses,
          winPct: decided > 0 ? Math.round((mv.wins / decided) * 100) : 0,
          drawPct: decided > 0 ? Math.round((mv.draws / decided) * 100) : 0,
          lossPct: decided > 0 ? Math.round((mv.losses / decided) * 100) : 0,
          sharePct: pos.totalGames > 0 ? Math.round((mv.games / pos.totalGames) * 100) : 0,
          opening: mv.opening,
        };
      })
      .sort((a, b) => b.games - a.games || b.winPct - a.winPct);

    let longestPlies = 0;
    let shortestPlies = Number.POSITIVE_INFINITY;
    let lastPlayed: string | null = null;
    let oppEloSum = 0;
    let oppEloCount = 0;
    for (const gid of pos.gameIds) {
      const g = games[gid];
      if (!g) continue;
      if (g.pliesCount > longestPlies) longestPlies = g.pliesCount;
      if (g.pliesCount < shortestPlies) shortestPlies = g.pliesCount;
      if (g.date && (!lastPlayed || g.date > lastPlayed)) {
        lastPlayed = g.date;
      }
      if (g.opponentElo !== null) {
        oppEloSum += g.opponentElo;
        oppEloCount += 1;
      }
    }

    positions[key] = {
      normFen: key,
      totalGames: pos.totalGames,
      wins: pos.wins,
      draws: pos.draws,
      losses: pos.losses,
      longestPlies,
      shortestPlies: Number.isFinite(shortestPlies) ? shortestPlies : 0,
      lastPlayed,
      avgOpponentElo: oppEloCount > 0 ? Math.round(oppEloSum / oppEloCount) : null,
      moves,
      gameIds: pos.gameIds,
    };
  }

  return {
    rootNormFen: START_NORM_FEN,
    rootFen: START_FEN,
    totalGames,
    whiteGames,
    blackGames,
    positionsCount: Object.keys(positions).length,
    positions,
    games,
  };
}

export function serializeTreeFile(
  tree: InteractiveRepertoireTree,
  meta: {
    platform: "lichess" | "chesscom" | "both";
    lichessUsername: string | null;
    chesscomUsername: string | null;
    side: TreeSideFilter;
    sinceDate: string | null;
    limit: number | "all";
  }
): string {
  return JSON.stringify(
    {
      format: "firstmove-repertoire-tree-v1",
      exportedAt: new Date().toISOString(),
      meta,
      tree,
    },
    null,
    2
  );
}
