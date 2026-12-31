import type { BoardResult, SwissPlayer } from "./swissPairing";

export interface QuadPairing {
  round: number;
  board: number;
  whiteId: string;
  blackId: string;
}

export interface QuadStandingRow {
  player: SwissPlayer;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  sonnebornBerger: number;
}

export interface QuadGroup {
  quadNumber: number;
  label: string;
  players: SwissPlayer[];
  totalRounds: number;
  pairings: QuadPairing[];
}

/**
 * Splits active players into rating-sorted round-robin Quads of 4:
 * - Remainder of 3 plays its own 3-player quad.
 * - Remainder of 1 or 2 is absorbed into the last quad (making a 5 or 6 player group).
 * - If fewer than 4 total active players, puts everyone in Quad 1.
 */
export function buildQuadGroups(players: SwissPlayer[]): QuadGroup[] {
  const active = [...players].sort(
    (a, b) =>
      b.rating - a.rating ||
      a.startRank - b.startRank ||
      a.name.localeCompare(b.name)
  );
  if (active.length === 0) return [];

  const buckets: SwissPlayer[][] = [];
  for (let i = 0; i < active.length; i += 4) {
    buckets.push(active.slice(i, i + 4));
  }

  // Absorb remainder of 1 or 2 into the previous quad (matches OpenFile quads.html rule)
  if (buckets.length >= 2) {
    const last = buckets[buckets.length - 1];
    if (last.length === 1 || last.length === 2) {
      buckets[buckets.length - 2].push(...last);
      buckets.pop();
    }
  }

  return buckets.map((groupPlayers, idx) => {
    const quadNumber = idx + 1;
    const { totalRounds, pairings } = generateRoundRobinPairings(groupPlayers);
    return {
      quadNumber,
      label: `Quad ${quadNumber} (${groupPlayers.length} players)`,
      players: groupPlayers,
      totalRounds,
      pairings,
    };
  });
}

/**
 * Circle-method round-robin pairing generator with alternating White/Black colors.
 */
function generateRoundRobinPairings(players: SwissPlayer[]): {
  totalRounds: number;
  pairings: QuadPairing[];
} {
  const n = players.length;
  if (n < 2) return { totalRounds: 0, pairings: [] };

  const slots: Array<SwissPlayer | null> = [...players];
  if (slots.length % 2 === 1) {
    slots.push(null); // bye slot
  }
  const size = slots.length;
  const totalRounds = size - 1;
  const pairings: QuadPairing[] = [];

  let ring = slots.slice(1);
  const fixed = slots[0];

  for (let round = 1; round <= totalRounds; round += 1) {
    const row: Array<SwissPlayer | null> = [fixed, ...ring];
    let board = 1;
    for (let i = 0; i < size / 2; i += 1) {
      const p1 = row[i];
      const p2 = row[size - 1 - i];
      if (!p1 || !p2) continue;

      const swap = i === 0 ? round % 2 === 0 : i % 2 === 1;
      const white = swap ? p2 : p1;
      const black = swap ? p1 : p2;
      pairings.push({
        round,
        board,
        whiteId: white.id,
        blackId: black.id,
      });
      board += 1;
    }
    // Rotate ring clockwise
    ring = [ring[ring.length - 1], ...ring.slice(0, ring.length - 1)];
  }

  return { totalRounds, pairings };
}

export function computeQuadStandings(
  group: QuadGroup,
  resultsByKey: Record<string, BoardResult>
): QuadStandingRow[] {
  const rows = new Map<string, QuadStandingRow>();
  for (const p of group.players) {
    rows.set(p.id, {
      player: p,
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      sonnebornBerger: 0,
    });
  }

  for (const pair of group.pairings) {
    const key = `${group.quadNumber}-${pair.round}-${pair.board}`;
    const res = resultsByKey[key];
    if (!res) continue;
    const w = rows.get(pair.whiteId);
    const b = rows.get(pair.blackId);
    if (!w || !b) continue;

    if (res === "1-0" || res === "1-0F") {
      w.points += 1;
      w.wins += 1;
      b.losses += 1;
    } else if (res === "0-1" || res === "0-1F") {
      b.points += 1;
      b.wins += 1;
      w.losses += 1;
    } else if (res === "1/2-1/2") {
      w.points += 0.5;
      b.points += 0.5;
      w.draws += 1;
      b.draws += 1;
    }
  }

  // Sonneborn-Berger tiebreak
  for (const pair of group.pairings) {
    const key = `${group.quadNumber}-${pair.round}-${pair.board}`;
    const res = resultsByKey[key];
    if (!res) continue;
    const w = rows.get(pair.whiteId);
    const b = rows.get(pair.blackId);
    if (!w || !b) continue;
    if (res === "1-0" || res === "1-0F") w.sonnebornBerger += b.points;
    else if (res === "0-1" || res === "0-1F") b.sonnebornBerger += w.points;
    else if (res === "1/2-1/2") {
      w.sonnebornBerger += b.points * 0.5;
      b.sonnebornBerger += w.points * 0.5;
    }
  }

  return Array.from(rows.values()).sort(
    (a, b) =>
      b.points - a.points ||
      b.sonnebornBerger - a.sonnebornBerger ||
      b.player.rating - a.player.rating
  );
}
