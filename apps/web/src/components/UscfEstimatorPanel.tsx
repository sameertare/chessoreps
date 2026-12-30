"use client";

import { useMemo, useState } from "react";
import {
  computeAgeInitialRating,
  estimateUscfRating,
} from "@/lib/uscfRating";
import {
  estimateFideRating,
  fideExpectedScore,
} from "@/lib/fideRating";

interface PresetScenario {
  label: string;
  currentRating: string;
  age: string;
  totalGamesPlayed: string;
  score: string;
  opponentRatings: string[];
  useBonusRules: boolean;
  bonusMultiplier: 10 | 12 | 14;
  ratingFloor: string;
}

const PRESET_SCENARIOS: PresetScenario[] = [
  {
    label: "Established + Bonus",
    currentRating: "1520",
    age: "28",
    totalGamesPlayed: "45",
    score: "4.5",
    opponentRatings: ["1640", "1710", "1755", "1810", "1690"],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: "1400",
  },
  {
    label: "Provisional (6 Games)",
    currentRating: "1260",
    age: "22",
    totalGamesPlayed: "6",
    score: "3.5",
    opponentRatings: ["1390", "1480", "1520", "1440"],
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: "0",
  },
];

export default function UscfEstimatorPanel() {
  const [ratingSystem, setRatingSystem] = useState<"uscf" | "fide">("uscf");
  const [everReached2400, setEverReached2400] = useState(false);
  const [currentRatingText, setCurrentRatingText] = useState("1520");
  const [ageText, setAgeText] = useState("28");
  const [totalGamesText, setTotalGamesText] = useState("45");
  const [scoreText, setScoreText] = useState("3.5");
  const [roundsCount, setRoundsCount] = useState(5);
  const [opponentInputs, setOpponentInputs] = useState<string[]>([
    "1480",
    "1560",
    "1630",
    "1710",
    "1590",
  ]);
  const [useBonusRules, setUseBonusRules] = useState(true);
  const [bonusMultiplier, setBonusMultiplier] = useState<10 | 12 | 14>(10);
  const [ratingFloorText, setRatingFloorText] = useState("0");

  const handleRoundsChange = (raw: string) => {
    if (!raw.trim()) return;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(1, Math.min(20, parsed));
    setRoundsCount(clamped);
    setOpponentInputs((prev) => {
      if (clamped === prev.length) return prev;
      if (clamped < prev.length) return prev.slice(0, clamped);
      return [...prev, ...Array(clamped - prev.length).fill("")];
    });
  };

  const handleOpponentChange = (idx: number, value: string) => {
    setOpponentInputs((prev) => prev.map((item, i) => (i === idx ? value : item)));
  };

  const parsedOpponents = useMemo(() => {
    const ratings: number[] = [];
    const invalidRounds: number[] = [];
    opponentInputs.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const num = Number(trimmed);
      if (Number.isFinite(num) && num >= 100 && num <= 3500) {
        ratings.push(Math.round(num));
      } else {
        invalidRounds.push(idx + 1);
      }
    });
    return { ratings, invalidRounds };
  }, [opponentInputs]);

  const numericAge = useMemo(() => {
    const val = Number(ageText);
    return Number.isFinite(val) && val >= 0 ? val : 26;
  }, [ageText]);

  const ageSeedRating = useMemo(
    () => computeAgeInitialRating(numericAge),
    [numericAge]
  );

  const numericCurrentRating = useMemo(() => {
    const val = Number(currentRatingText);
    return Number.isFinite(val) && val >= 100 ? val : 100;
  }, [currentRatingText]);

  const numericGamesPlayed = useMemo(() => {
    const val = Number(totalGamesText);
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
  }, [totalGamesText]);

  const numericScore = useMemo(() => {
    const val = Number(scoreText);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }, [scoreText]);

  const numericFloor = useMemo(() => {
    const val = Number(ratingFloorText);
    return Number.isFinite(val) && val >= 100 ? Math.round(val) : 0;
  }, [ratingFloorText]);

  const result = useMemo(() => {
    if (parsedOpponents.ratings.length === 0) return null;
    return estimateUscfRating({
      isUnrated: false,
      currentRating: numericCurrentRating,
      age: numericAge,
      totalGamesPlayed: numericGamesPlayed,
      score: numericScore,
      opponentRatings: parsedOpponents.ratings,
      useBonusRules,
      bonusMultiplier,
      ratingFloor: numericFloor,
    });
  }, [
    numericCurrentRating,
    numericAge,
    numericGamesPlayed,
    numericScore,
    parsedOpponents.ratings,
    useBonusRules,
    bonusMultiplier,
    numericFloor,
  ]);

  const fideResult = useMemo(() => {
    const fideOpps = parsedOpponents.ratings.filter((r) => r >= 1000 && r <= 3500);
    if (fideOpps.length === 0) return null;
    return estimateFideRating({
      currentRating: Math.max(1000, numericCurrentRating),
      age: numericAge,
      totalGamesPlayed: numericGamesPlayed,
      everReached2400,
      score: numericScore,
      opponentRatings: fideOpps,
    });
  }, [
    numericCurrentRating,
    numericAge,
    numericGamesPlayed,
    everReached2400,
    numericScore,
    parsedOpponents.ratings,
  ]);

  const applyPreset = (preset: PresetScenario) => {
    setCurrentRatingText(preset.currentRating);
    setAgeText(preset.age);
    setTotalGamesText(preset.totalGamesPlayed);
    setScoreText(preset.score);
    setRoundsCount(preset.opponentRatings.length);
    setOpponentInputs(preset.opponentRatings);
    setUseBonusRules(preset.useBonusRules);
    setBonusMultiplier(preset.bonusMultiplier);
    setRatingFloorText(preset.ratingFloor);
  };

  const resetInputs = () => {
    setCurrentRatingText("1500");
    setAgeText("26");
    setTotalGamesText("25");
    setScoreText("2.5");
    setRoundsCount(5);
    setOpponentInputs(["", "", "", "", ""]);
    setUseBonusRules(true);
    setBonusMultiplier(10);
    setRatingFloorText("0");
  };

  const scoreOutOfRange =
    parsedOpponents.ratings.length > 0 &&
    numericScore > parsedOpponents.ratings.length;

  const deltaLabel = result
    ? `${result.ratingChange >= 0 ? "+" : ""}${result.ratingChange}`
    : "—";

  const deltaColor = !result
    ? "var(--text)"
    : result.ratingChange > 0
      ? "var(--good)"
      : result.ratingChange < 0
        ? "var(--bad)"
        : "var(--muted)";

  const fideDeltaLabel = fideResult
    ? `${fideResult.ratingDelta >= 0 ? "+" : ""}${fideResult.ratingDelta}`
    : "—";

  const fideDeltaColor = !fideResult
    ? "var(--text)"
    : fideResult.ratingDelta > 0
      ? "var(--good)"
      : fideResult.ratingDelta < 0
        ? "var(--bad)"
        : "var(--muted)";

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      {/* Header Card */}
      <section className="surface-card" style={{ display: "grid", gap: "12px" }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
          }}
        >
          <div style={{ display: "grid", gap: "3px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <h2 className="section-heading" style={{ fontSize: "1.05rem" }}>
                {ratingSystem === "uscf" ? "USCF Rating Estimator" : "FIDE Standard Rating Estimator"}
              </h2>
              <div className="segmented-control" style={{ width: "auto" }}>
                <button
                  type="button"
                  className={`segmented-btn ${ratingSystem === "uscf" ? "active" : ""}`}
                  style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                  onClick={() => setRatingSystem("uscf")}
                >
                  USCF
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${ratingSystem === "fide" ? "active" : ""}`}
                  style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                  onClick={() => setRatingSystem("fide")}
                >
                  FIDE Standard
                </button>
              </div>
              {ratingSystem === "uscf" && result && (
                <span className="badge mono">
                  {result.formulaUsed === "special_provisional"
                    ? "Special Provisional Formula (N <= 8)"
                    : "Standard Formula (N > 8)"}
                </span>
              )}
              {ratingSystem === "fide" && fideResult && (
                <span className="badge mono">
                  K = {fideResult.kFactor} · 400-pt cap
                </span>
              )}
            </div>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--muted)" }}>
              {ratingSystem === "uscf"
                ? "Follows official US Chess effective-games (N'), K = 800 / (N' + m), age-seeded unrated initialization, Special Provisional bisection, and USCF Bonus Rules."
                : "Follows official FIDE B.02 Standard rating rules: 400-point rating difference cap, K = 40 / 20 / 10, and FIDE dp performance table."}
            </p>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
            {PRESET_SCENARIOS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="btn-ghost"
                style={{ fontSize: "0.78rem", padding: "5px 10px" }}
                onClick={() => applyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              className="btn-ghost"
              style={{ fontSize: "0.78rem", padding: "5px 10px" }}
              onClick={resetInputs}
            >
              Clear
            </button>
          </div>
        </div>
      </section>

      {/* Main Split Grid: Inputs + Results */}
      {ratingSystem === "uscf" && (
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
          gap: "14px",
          alignItems: "start",
        }}
      >
        {/* Left: Input Form */}
        <section className="surface-card" style={{ display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <span className="section-heading">Player &amp; Tournament Inputs</span>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
              gap: "10px",
            }}
          >
            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">
                {numericGamesPlayed === 0 ? "Age-Seeded Rating" : "Current USCF Rating"}
              </span>
              <input
                type="number"
                className="text-input mono"
                min={100}
                max={3200}
                disabled={numericGamesPlayed === 0}
                value={numericGamesPlayed === 0 ? String(ageSeedRating) : currentRatingText}
                onChange={(e) => setCurrentRatingText(e.target.value)}
              />
            </label>

            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">Age (Years)</span>
              <input
                type="number"
                className="text-input mono"
                min={1}
                max={120}
                value={ageText}
                onChange={(e) => setAgeText(e.target.value)}
              />
            </label>

            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">Total Games Played (N)</span>
              <input
                type="number"
                className="text-input mono"
                min={0}
                max={5000}
                value={totalGamesText}
                onChange={(e) => setTotalGamesText(e.target.value)}
              />
            </label>

            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">Tournament Score (S)</span>
              <input
                type="number"
                className="text-input mono"
                min={0}
                max={Math.max(50, parsedOpponents.ratings.length || 50)}
                step={0.5}
                value={scoreText}
                onChange={(e) => setScoreText(e.target.value)}
              />
            </label>
          </div>

          {/* Rounds & Individual Opponent Ratings */}
          <div style={{ display: "grid", gap: "10px" }}>
            <div style={{ display: "flex", alignItems: "end", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: "5px", width: "130px" }}>
                <span className="field-label">Rounds (1–20)</span>
                <input
                  type="number"
                  className="text-input mono"
                  min={1}
                  max={20}
                  value={roundsCount}
                  onChange={(e) => handleRoundsChange(e.target.value)}
                />
              </label>
              <span className="badge mono" style={{ marginBottom: "6px" }}>
                {parsedOpponents.ratings.length} / {roundsCount} valid{" "}
                {parsedOpponents.ratings.length === 1 ? "rating" : "ratings"}
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))",
                gap: "8px",
              }}
            >
              {opponentInputs.map((val, idx) => (
                <label key={idx} style={{ display: "grid", gap: "4px" }}>
                  <span className="field-label" style={{ fontSize: "0.74rem" }}>
                    Round {idx + 1}
                  </span>
                  <input
                    type="number"
                    className="text-input mono"
                    min={100}
                    max={3500}
                    placeholder="e.g. 1520"
                    value={val}
                    onChange={(e) => handleOpponentChange(idx, e.target.value)}
                  />
                </label>
              ))}
            </div>

            {parsedOpponents.invalidRounds.length > 0 && (
              <span style={{ fontSize: "0.76rem", color: "var(--warn)" }}>
                Invalid rating (valid range 100–3500) in Round{" "}
                <span className="mono">{parsedOpponents.invalidRounds.join(", ")}</span>.
              </span>
            )}
            {scoreOutOfRange && (
              <span style={{ fontSize: "0.76rem", color: "var(--warn)" }}>
                Score ({numericScore}) exceeds opponent count ({parsedOpponents.ratings.length});
                calculation clamps score to {parsedOpponents.ratings.length}.
              </span>
            )}
          </div>

          {/* Bonus Rules & Floor Row */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
              gap: "10px",
              paddingTop: "4px",
              borderTop: "1px solid var(--border)",
            }}
          >
            <div style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">USCF Bonus Rules</span>
              <div className="segmented-control">
                <button
                  type="button"
                  className={`segmented-btn ${useBonusRules ? "active" : ""}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => setUseBonusRules(true)}
                >
                  Apply Bonus
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${!useBonusRules ? "active" : ""}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => setUseBonusRules(false)}
                >
                  Off
                </button>
              </div>
            </div>

            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">Bonus Constant (B)</span>
              <select
                className="select-input"
                disabled={!useBonusRules}
                value={bonusMultiplier}
                onChange={(e) => setBonusMultiplier(Number(e.target.value) as 10 | 12 | 14)}
              >
                <option value={10}>B = 10 (2025+ USCF Rule)</option>
                <option value={12}>B = 12 (2022–2024 Rule)</option>
                <option value={14}>B = 14 (Classic Rule)</option>
              </select>
            </label>

            <label style={{ display: "grid", gap: "5px" }}>
              <span className="field-label">Rating Floor (0 = None)</span>
              <input
                type="number"
                className="text-input mono"
                min={0}
                max={2600}
                step={100}
                value={ratingFloorText}
                onChange={(e) => setRatingFloorText(e.target.value)}
              />
            </label>
          </div>
        </section>

        {/* Right: Results & Breakdown */}
        <section style={{ display: "grid", gap: "14px" }}>
          {!result ? (
            <div className="surface-card" style={{ padding: "24px", textAlign: "center" }}>
              <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.9rem" }}>
                Enter one or more opponent USCF ratings (100–3500) to compute your post-event
                USCF rating, K-factor, expected score, performance rating, and bonus points.
              </p>
            </div>
          ) : (
            <>
              {/* Top KPI Cards */}
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Post-Event Rating</div>
                  <div className="kpi-value mono" style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
                    <span>{result.postEventRating}</span>
                    <span style={{ fontSize: "0.95rem", color: deltaColor }}>{deltaLabel}</span>
                  </div>
                  <div className="kpi-sub">
                    Pre-event: <span className="mono">{result.preEventRating}</span>
                    {result.floorApplied ? " · Floor applied" : ""}
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">Performance Rating</div>
                  <div className="kpi-value mono">{result.performanceRating}</div>
                  <div className="kpi-sub">
                    Score <span className="mono">{result.actualScore}</span> /{" "}
                    <span className="mono">{result.gamesInEvent}</span> games
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">K-Factor &amp; N&apos;</div>
                  <div className="kpi-value mono">
                    {result.formulaUsed === "standard" ? result.kFactor.toFixed(1) : "Special"}
                  </div>
                  <div className="kpi-sub">
                    N&apos; = <span className="mono">{result.effectiveGamesNPrime.toFixed(2)}</span>{" "}
                    (N* = <span className="mono">{result.nStar.toFixed(2)}</span>)
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">Bonus Points</div>
                  <div
                    className="kpi-value mono"
                    style={{ color: result.bonusPoints > 0 ? "var(--good)" : "var(--text)" }}
                  >
                    +{result.bonusPoints.toFixed(1)}
                  </div>
                  <div className="kpi-sub">
                    Expected <span className="mono">{result.expectedScore.toFixed(2)}</span> ·{" "}
                    {result.formulaUsed === "standard"
                      ? `Threshold ${result.bonusThreshold.toFixed(1)}`
                      : "Special Formula (no bonus)"}
                  </div>
                </div>
              </div>

              {/* Formula & Calculation Summary Card */}
              <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <span className="section-heading">Calculation Breakdown</span>
                  <span className="badge mono">
                    {result.formulaUsed === "standard"
                      ? `Base ${result.baseChange >= 0 ? "+" : ""}${result.baseChange.toFixed(2)} + Bonus ${result.bonusPoints.toFixed(2)}`
                      : "Bisection Solve"}
                  </span>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
                    gap: "8px",
                    fontSize: "0.82rem",
                  }}
                >
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ color: "var(--muted)", fontSize: "0.75rem" }}>Score Differential (S − E)</div>
                    <div className="mono" style={{ fontWeight: 600 }}>
                      {result.actualScore.toFixed(2)} − {result.expectedScore.toFixed(2)} ={" "}
                      {result.scoreDiff >= 0 ? "+" : ""}
                      {result.scoreDiff.toFixed(2)}
                    </div>
                  </div>

                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ color: "var(--muted)", fontSize: "0.75rem" }}>Base Rating Change</div>
                    <div className="mono" style={{ fontWeight: 600 }}>
                      {result.formulaUsed === "standard"
                        ? `${result.kFactor.toFixed(2)} × (${result.scoreDiff.toFixed(2)}) = ${result.baseChange >= 0 ? "+" : ""}${result.baseChange.toFixed(2)}`
                        : `${result.baseChange >= 0 ? "+" : ""}${result.baseChange.toFixed(2)} (Special)`}
                    </div>
                  </div>

                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "var(--bg-inset)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ color: "var(--muted)", fontSize: "0.75rem" }}>Bonus Threshold (B√max(m,4))</div>
                    <div className="mono" style={{ fontWeight: 600 }}>
                      {result.formulaUsed === "standard" && useBonusRules
                        ? `${result.bonusThreshold.toFixed(2)} pts`
                        : "N/A"}
                    </div>
                  </div>
                </div>

                {result.notes.length > 0 && (
                  <ul
                    style={{
                      margin: 0,
                      paddingLeft: "18px",
                      display: "grid",
                      gap: "4px",
                      fontSize: "0.8rem",
                      color: "var(--muted)",
                    }}
                  >
                    {result.notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Per-Opponent Win Expectancy Table */}
              <div className="surface-card" style={{ display: "grid", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <span className="section-heading">Opponent Expectancy Breakdown</span>
                  <span className="badge mono">
                    ΣE = {result.expectedScore.toFixed(3)}
                  </span>
                </div>

                <div className="table-scroll">
                  <table className="clean-table">
                    <thead>
                      <tr>
                        <th>Round</th>
                        <th>Opponent Rating</th>
                        <th>Rating Diff (R₀ − Rᵢ)</th>
                        <th>Standard Win Prob</th>
                        <th>Special Linear</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.opponents.map((opp) => {
                        const diff = result.preEventRating - opp.rating;
                        return (
                          <tr key={opp.round}>
                            <td className="mono">#{opp.round}</td>
                            <td className="mono">{opp.rating}</td>
                            <td className="mono">
                              {diff >= 0 ? `+${diff}` : diff}
                            </td>
                            <td className="mono">
                              {(opp.expectedWinProb * 100).toFixed(1)}% ({opp.expectedWinProb.toFixed(3)})
                            </td>
                            <td className="mono">
                              {(opp.specialExpectancy * 100).toFixed(1)}% ({opp.specialExpectancy.toFixed(3)})
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
      )}

      {ratingSystem === "fide" && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
            gap: "14px",
            alignItems: "start",
          }}
        >
          {/* Left: FIDE Input Form */}
          <section className="surface-card" style={{ display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <span className="section-heading">Player &amp; Tournament Inputs</span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
                gap: "10px",
              }}
            >
              <label style={{ display: "grid", gap: "5px" }}>
                <span className="field-label">Current FIDE Rating</span>
                <input
                  type="number"
                  className="text-input mono"
                  min={1000}
                  max={3200}
                  value={currentRatingText}
                  onChange={(e) => setCurrentRatingText(e.target.value)}
                />
              </label>

              <label style={{ display: "grid", gap: "5px" }}>
                <span className="field-label">Age (Years)</span>
                <input
                  type="number"
                  className="text-input mono"
                  min={1}
                  max={120}
                  value={ageText}
                  onChange={(e) => setAgeText(e.target.value)}
                />
              </label>

              <label style={{ display: "grid", gap: "5px" }}>
                <span className="field-label">Prior FIDE Games</span>
                <input
                  type="number"
                  className="text-input mono"
                  min={0}
                  max={5000}
                  value={totalGamesText}
                  onChange={(e) => setTotalGamesText(e.target.value)}
                />
              </label>

              <label style={{ display: "grid", gap: "5px" }}>
                <span className="field-label">Tournament Score (S)</span>
                <input
                  type="number"
                  className="text-input mono"
                  min={0}
                  max={Math.max(50, fideResult?.gamesCount || 50)}
                  step={0.5}
                  value={scoreText}
                  onChange={(e) => setScoreText(e.target.value)}
                />
              </label>
            </div>

            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.82rem",
                color: "var(--text-soft)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={everReached2400}
                onChange={(e) => setEverReached2400(e.target.checked)}
              />
              Player has ever reached 2400+ FIDE (locks K = 10)
            </label>

            {/* Rounds & Individual Opponent Ratings */}
            <div style={{ display: "grid", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "end", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
                <label style={{ display: "grid", gap: "5px", width: "130px" }}>
                  <span className="field-label">Rounds (1–20)</span>
                  <input
                    type="number"
                    className="text-input mono"
                    min={1}
                    max={20}
                    value={roundsCount}
                    onChange={(e) => handleRoundsChange(e.target.value)}
                  />
                </label>
                <span className="badge mono" style={{ marginBottom: "6px" }}>
                  {fideResult?.validOpponents.length ?? 0} / {roundsCount} valid FIDE (1000–3500)
                </span>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))",
                  gap: "8px",
                }}
              >
                {opponentInputs.map((val, idx) => (
                  <label key={idx} style={{ display: "grid", gap: "4px" }}>
                    <span className="field-label" style={{ fontSize: "0.74rem" }}>
                      Round {idx + 1}
                    </span>
                    <input
                      type="number"
                      className="text-input mono"
                      min={1000}
                      max={3500}
                      placeholder="e.g. 1650"
                      value={val}
                      onChange={(e) => handleOpponentChange(idx, e.target.value)}
                    />
                  </label>
                ))}
              </div>
            </div>
          </section>

          {/* Right: FIDE Results & Breakdown */}
          <section style={{ display: "grid", gap: "14px" }}>
            {!fideResult ? (
              <div className="surface-card" style={{ padding: "24px", textAlign: "center" }}>
                <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.9rem" }}>
                  Enter one or more opponent FIDE ratings (1000–3500) to compute your post-event
                  FIDE Standard rating, K-factor, expected score, and performance rating.
                </p>
              </div>
            ) : (
              <>
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <div className="kpi-label">Post-Event Rating</div>
                    <div className="kpi-value mono" style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
                      <span>{fideResult.newRating}</span>
                      <span style={{ fontSize: "0.95rem", color: fideDeltaColor }}>{fideDeltaLabel}</span>
                    </div>
                    <div className="kpi-sub">
                      Pre-event: <span className="mono">{Math.max(1000, numericCurrentRating)}</span>
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Performance Rating</div>
                    <div className="kpi-value mono">{fideResult.performanceRating}</div>
                    <div className="kpi-sub">
                      Avg opp <span className="mono">{fideResult.avgOpponentRating}</span> ·{" "}
                      <span className="mono">{fideResult.score}</span> /{" "}
                      <span className="mono">{fideResult.gamesCount}</span>
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">K-Factor</div>
                    <div className="kpi-value mono">{fideResult.kFactor}</div>
                    <div className="kpi-sub">{fideResult.kReason}</div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Expected Score</div>
                    <div className="kpi-value mono">{fideResult.expectedScore.toFixed(2)}</div>
                    <div className="kpi-sub">
                      S − E ={" "}
                      <span className="mono">
                        {fideResult.scoreDiff >= 0 ? "+" : ""}
                        {fideResult.scoreDiff.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="surface-card" style={{ display: "grid", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                    <span className="section-heading">Opponent Expectancy (400-pt Capped)</span>
                    <span className="badge mono">ΣE = {fideResult.expectedScore.toFixed(2)}</span>
                  </div>

                  <div className="table-scroll">
                    <table className="clean-table">
                      <thead>
                        <tr>
                          <th>Round</th>
                          <th>Opponent Rating</th>
                          <th>Effective Diff</th>
                          <th>Expected Score</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fideResult.validOpponents.map((opp, idx) => {
                          const playerR = Math.max(1000, numericCurrentRating);
                          const rawDiff = opp - playerR;
                          const cappedDiff = Math.max(-400, Math.min(400, rawDiff));
                          const exp = fideExpectedScore(playerR, opp);
                          return (
                            <tr key={idx}>
                              <td className="mono">#{idx + 1}</td>
                              <td className="mono">{opp}</td>
                              <td className="mono">
                                {cappedDiff >= 0 ? `+${cappedDiff}` : cappedDiff}
                                {rawDiff !== cappedDiff ? " (capped)" : ""}
                              </td>
                              <td className="mono">
                                {(exp * 100).toFixed(1)}% ({exp.toFixed(3)})
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
