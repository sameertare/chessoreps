"use client";

import { useEffect, useState } from "react";

interface DailyPlanCardProps {
  totalDue: number;
  onGoDrills: () => void;
  onGoAnalysis: () => void;
  onGoSpar: () => void;
}

interface StoredPlanState {
  lastActiveDate: string;
  streak: number;
  minutes: 15 | 30 | 45;
  completedByDate: Record<string, string[]>;
}

const STORAGE_KEY = "firstmove.dailyPlan.v1";

function localDateIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function todayIso(): string {
  return localDateIso(0);
}

function yesterdayIso(): string {
  return localDateIso(-1);
}

const PLAN_TARGETS: Record<15 | 30 | 45, { drills: number; reviews: number; spars: number }> = {
  15: { drills: 8, reviews: 1, spars: 1 },
  30: { drills: 18, reviews: 2, spars: 2 },
  45: { drills: 30, reviews: 3, spars: 3 },
};

export default function DailyPlanCard({
  totalDue,
  onGoDrills,
  onGoAnalysis,
  onGoSpar,
}: DailyPlanCardProps) {
  const [minutes, setMinutes] = useState<15 | 30 | 45>(30);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [streak, setStreak] = useState<number>(0);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as StoredPlanState;
      const today = todayIso();
      if (saved.minutes === 15 || saved.minutes === 30 || saved.minutes === 45) {
        setMinutes(saved.minutes);
      }
      setCompletedIds(saved.completedByDate?.[today] ?? []);
      if (saved.lastActiveDate === today || saved.lastActiveDate === yesterdayIso()) {
        setStreak(saved.streak ?? 0);
      } else {
        setStreak(0);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const persist = (nextMinutes: 15 | 30 | 45, nextDone: string[]) => {
    const today = todayIso();
    let nextStreak = streak;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const saved: StoredPlanState = raw
        ? (JSON.parse(raw) as StoredPlanState)
        : { lastActiveDate: "", streak: 0, minutes: nextMinutes, completedByDate: {} };

      if (nextDone.length > 0 && saved.lastActiveDate !== today) {
        nextStreak = saved.lastActiveDate === yesterdayIso() ? (saved.streak ?? 0) + 1 : 1;
        setStreak(nextStreak);
        saved.lastActiveDate = today;
        saved.streak = nextStreak;
      }

      saved.minutes = nextMinutes;
      saved.completedByDate = {
        ...(saved.completedByDate ?? {}),
        [today]: nextDone,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Ignore
    }
  };

  const toggleItem = (id: string) => {
    const next = completedIds.includes(id)
      ? completedIds.filter((x) => x !== id)
      : [...completedIds, id];
    setCompletedIds(next);
    persist(minutes, next);
  };

  const handleMinutes = (m: 15 | 30 | 45) => {
    setMinutes(m);
    persist(m, completedIds);
  };

  const targets = PLAN_TARGETS[minutes];
  const drillGoal = totalDue > 0 ? Math.min(totalDue, targets.drills) : targets.drills;

  const items = [
    {
      id: "drills",
      label: `Review ${drillGoal} due opening drill${drillGoal === 1 ? "" : "s"}`,
      detail: `${Math.round(minutes * 0.35)} min · Active recall`,
      actionLabel: "Open Drills",
      onAction: onGoDrills,
    },
    {
      id: "guided",
      label: `Guided Review ${targets.reviews} recent game${targets.reviews === 1 ? "" : "s"}`,
      detail: `${Math.round(minutes * 0.4)} min · Write your thinking before eval`,
      actionLabel: "Analyze Game",
      onAction: onGoAnalysis,
    },
    {
      id: "spar",
      label: `Spar ${targets.spars} critical position${targets.spars === 1 ? "" : "s"} vs Maia-2`,
      detail: `${Math.round(minutes * 0.25)} min · Realistic human replies`,
      actionLabel: "Open Spar",
      onAction: onGoSpar,
    },
  ];

  const doneCount = items.filter((it) => completedIds.includes(it.id)).length;
  const pct = Math.round((doneCount / items.length) * 100);

  return (
    <div className="surface-card" style={{ display: "grid", gap: "12px", padding: "18px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
        <div>
          <strong style={{ fontSize: "0.96rem" }}>Today&apos;s Study Plan</strong>
          <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
            {doneCount}/{items.length} completed ({pct}%)
            {streak > 0 ? ` · 🔥 ${streak}-day streak` : " · Check off a step to start your streak"}
          </div>
        </div>

        <div className="segmented-control" style={{ width: "auto" }}>
          {([15, 30, 45] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`segmented-btn mono ${minutes === m ? "active" : ""}`}
              onClick={() => handleMinutes(m)}
              style={{ padding: "4px 10px", fontSize: "0.74rem" }}
            >
              {m} min
            </button>
          ))}
        </div>
      </div>

      {/* Thin progress bar */}
      <div
        style={{
          height: "6px",
          borderRadius: "999px",
          background: "var(--bg-inset)",
          overflow: "hidden",
          border: "1px solid var(--border)",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: "var(--accent)",
            transition: "width 0.2s ease",
          }}
        />
      </div>

      <div style={{ display: "grid", gap: "8px" }}>
        {items.map((item) => {
          const checked = completedIds.includes(item.id);
          return (
            <div
              key={item.id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
                flexWrap: "wrap",
                padding: "9px 11px",
                borderRadius: "var(--radius-sm)",
                background: checked ? "var(--good-soft)" : "var(--bg-elevated)",
                border: checked
                  ? "1px solid color-mix(in srgb, var(--good) 40%, transparent)"
                  : "1px solid var(--border)",
              }}
            >
              <label style={{ display: "flex", alignItems: "center", gap: "9px", cursor: "pointer", flex: 1, minWidth: "200px" }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleItem(item.id)}
                  style={{ width: "16px", height: "16px", accentColor: "var(--accent)" }}
                />
                <span style={{ display: "grid", gap: "1px" }}>
                  <span
                    style={{
                      fontSize: "0.86rem",
                      fontWeight: 600,
                      color: checked ? "var(--muted)" : "var(--text)",
                      textDecoration: checked ? "line-through" : "none",
                    }}
                  >
                    {item.label}
                  </span>
                  <span style={{ fontSize: "0.73rem", color: "var(--muted)" }}>
                    {item.detail}
                  </span>
                </span>
              </label>

              <button
                type="button"
                className="btn-ghost accent"
                style={{ padding: "4px 10px", fontSize: "0.74rem" }}
                onClick={item.onAction}
              >
                {item.actionLabel} →
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
