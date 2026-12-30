export type ThinkingErrorTag =
  | "Missed Forcing Move"
  | "King Safety"
  | "Hanging / Tactical Slip"
  | "Opening Memory"
  | "Endgame Technique"
  | "Planless / Positional";

export interface ThinkingErrorLogEntry {
  key: string; // `${gameIndex}-${ply}-${date}`
  tag: ThinkingErrorTag;
  phase: "opening" | "middlegame" | "endgame";
  date: string; // YYYY-MM-DD
  moveLabel: string;
}

const STORAGE_KEY = "firstmove.thinkingErrors.v1";

export const ALL_THINKING_ERROR_TAGS: ThinkingErrorTag[] = [
  "Missed Forcing Move",
  "King Safety",
  "Hanging / Tactical Slip",
  "Opening Memory",
  "Endgame Technique",
  "Planless / Positional",
];

export function classifyThinkingError(
  category: string,
  phase: "opening" | "middlegame" | "endgame"
): ThinkingErrorTag {
  const c = category.toLowerCase();
  if (c.includes("check") || c.includes("mate") || c.includes("forcing")) {
    return "Missed Forcing Move";
  }
  if (c.includes("king") || c.includes("castle")) {
    return "King Safety";
  }
  if (c.includes("capture") || c.includes("hanging") || c.includes("tactic")) {
    return "Hanging / Tactical Slip";
  }
  if (phase === "opening" || c.includes("opening") || c.includes("deviation")) {
    return "Opening Memory";
  }
  if (phase === "endgame" || c.includes("endgame")) {
    return "Endgame Technique";
  }
  return "Planless / Positional";
}

export function loadThinkingErrorLog(): ThinkingErrorLogEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordThinkingError(entry: Omit<ThinkingErrorLogEntry, "date">): void {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const list = loadThinkingErrorLog();
    if (list.some((item) => item.key === entry.key)) return;
    const next: ThinkingErrorLogEntry[] = [
      { ...entry, date: today },
      ...list,
    ].slice(0, 300);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function summarizeThinkingErrors(entries: ThinkingErrorLogEntry[]): {
  total: number;
  byTag: Array<{ tag: ThinkingErrorTag; count: number; pct: number }>;
  last7DaysCount: number;
} {
  const counts = new Map<ThinkingErrorTag, number>();
  for (const t of ALL_THINKING_ERROR_TAGS) counts.set(t, 0);

  const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  let last7DaysCount = 0;

  for (const e of entries) {
    counts.set(e.tag, (counts.get(e.tag) ?? 0) + 1);
    if (e.date >= weekAgo) last7DaysCount += 1;
  }

  const total = entries.length;
  const byTag = Array.from(counts.entries())
    .map(([tag, count]) => ({
      tag,
      count,
      pct: total > 0 ? Math.round((count / total) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  return { total, byTag, last7DaysCount };
}
