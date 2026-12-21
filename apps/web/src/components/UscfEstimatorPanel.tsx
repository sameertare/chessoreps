"use client";

import { useMemo, useState } from "react";
import {
  computeAgeInitialRating,
  estimateUscfRating,
  parseOpponentRatingsInput,
} from "@/lib/uscfRating";

interface PresetScenario {
  label: string;
  isUnrated: boolean;
  currentRating: string;
  age: string;
  totalGamesPlayed: string;
  score: string;
  opponentRatingsText: string;
  useBonusRules: boolean;
  bonusMultiplier: 10 | 12 | 14;
  ratingFloor: string;
}

const PRESET_SCENARIOS: PresetScenario[] = [
  {
    label: "Established + Bonus",
    isUnrated: false,
    currentRating: "1520",
    age: "28",
    totalGamesPlayed: "45",
    score: "4.5",
    opponentRatingsText: "1640, 1710, 1755, 1810, 1690",
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: "1400",
  },
  {
    label: "Unrated Junior (Age 14)",
    isUnrated: true,
    currentRating: "0",
    age: "14",
    totalGamesPlayed: "0",
    score: "3.0",
    opponentRatingsText: "1180, 1320, 1410, 1290",
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: "0",
  },
  {
    label: "Provisional (6 Games)",
    isUnrated: false,
    currentRating: "1260",
    age: "22",
    totalGamesPlayed: "6",
    score: "3.5",
    opponentRatingsText: "1390\n1480\n1520\n1440",
    useBonusRules: true,
    bonusMultiplier: 10,
    ratingFloor: "0",
  },
];

export default function UscfEstimatorPanel() {
  const [isUnrated, setIsUnrated] = useState(false);
  const [currentRatingText, setCurrentRatingText] = useState("1520");
  const [ageText, setAgeText] = useState("28");
  const [totalGamesText, setTotalGamesText] = useState("45");
  const [scoreText, setScoreText] = useState("3.5");
  const [opponentRatingsText, setOpponentRatingsText] = useState(
    "1480, 1560, 1630, 1710, 1590"
  );
  const [useBonusRules, setUseBonusRules] = useState(true);
  const [bonusMultiplier, setBonusMultiplier] = useState<10 | 12 | 14>(10);
  const [ratingFloorText, setRatingFloorText] = useState("0");

  const parsedOpponents = useMemo(
    () => parseOpponentRatingsInput(opponentRatingsText),
    [opponentRatingsText]
  );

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
    if (isUnrated) return 0;
    const val = Number(totalGamesText);
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
  }, [isUnrated, totalGamesText]);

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
      isUnrated,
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
    isUnrated,
    numericCurrentRating,
    numericAge,
    numericGamesPlayed,
    numericScore,
    parsedOpponents.ratings,
    useBonusRules,
    bonusMultiplier,
    numericFloor,
  ]);

  const applyPreset = (preset: PresetScenario) => {
    setIsUnrated(preset.isUnrated);
    setCurrentRatingText(preset.currentRating);
    setAgeText(preset.age);
    setTotalGamesText(preset.totalGamesPlayed);
    setScoreText(preset.score);
    setOpponentRatingsText(preset.opponentRatingsText);
    setUseBonusRules(preset.useBonusRules);
    setBonusMultiplier(preset.bonusMultiplier);
    setRatingFloorText(preset.ratingFloor);
  };

  const resetInputs = () => {
    setIsUnrated(false);
    setCurrentRatingText("1500");
    setAgeText("26");
    setTotalGamesText("25");
    setScoreText("2.5");
    setOpponentRatingsText("");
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
                USCF Rating Estimator
              </h2>
              <span className="badge mono">US Chess System</span>
              {result && (
                <span className="badge mono">
                  {result.formulaUsed === "special_provisional"
                    ? "Special Provisional Formula (N <= 8)"
                    : "Standard Formula (N > 8)"}
                </span>
              )}
            </div>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--muted)" }}>
              Follows official US Chess effective-games (N&apos;), K = 800 / (N&apos; + m),
              age-seeded unrated initialization, Special Provisional bisection, and USCF Bonus Rules.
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
            <div className="segmented-control" style={{ width: "auto" }}>
              <button
                type="button"
                className={`segmented-btn ${!isUnrated ? "active" : ""}`}
                style={{ padding: "5px 12px", fontSize: "0.78rem" }}
                onClick={() => setIsUnrated(false)}
              >
                Rated
              </button>
              <button
                type="button"
                className={`segmented-btn ${isUnrated ? "active" : ""}`}
                style={{ padding: "5px 12px", fontSize: "0.78rem" }}
                onClick={() => setIsUnrated(true)}
              >
                Unrated
              </button>
            </div>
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
                {isUnrated ? "Age-Seeded Rating" : "Current USCF Rating"}
              </span>
              <input
                type="number"
                className="text-input mono"
                min={100}
                max={3200}
                disabled={isUnrated}
                value={isUnrated ? String(ageSeedRating) : currentRatingText}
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
                disabled={isUnrated}
                value={isUnrated ? "0" : totalGamesText}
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

          {isUnrated && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border)",
                background: "var(--surface-2)",
                fontSize: "0.79rem",
                color: "var(--muted)",
              }}
            >
              Unrated initial estimate uses <strong className="mono">50 × Age</strong> capped at{" "}
              <strong className="mono">1300</strong> (min <strong className="mono">100</strong>):{" "}
              <strong className="mono" style={{ color: "var(--text)" }}>
                {ageSeedRating}
              </strong>
              .
            </div>
          )}

          {/* Opponent Ratings Box */}
          <div style={{ display: "grid", gap: "6px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <label htmlFor="uscf-opponents-box" className="field-label">
                Opponent Ratings Entry Box
              </label>
              <span className="badge mono">
                {parsedOpponents.ratings.length}{" "}
                {parsedOpponents.ratings.length === 1 ? "opponent" : "opponents"}
              </span>
            </div>
            <textarea
              id="uscf-opponents-box"
              className="textarea-input mono"
              rows={4}
              placeholder="Enter opponent USCF ratings separated by commas, spaces, or newlines (e.g. 1520, 1645, 1710, 1490)"
              value={opponentRatingsText}
              onChange={(e) => setOpponentRatingsText(e.target.value)}
            />
            {parsedOpponents.ignoredTokens.length > 0 && (
              <span style={{ fontSize: "0.76rem", color: "var(--warn)" }}>
                Ignored invalid entries (valid range 100–3500):{" "}
                <span className="mono">{parsedOpponents.ignoredTokens.join(", ")}</span>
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
                    Threshold <span className="mono">{result.bonusThreshold.toFixed(1)}</span>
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
                      background: "var(--surface-2)",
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
                      background: "var(--surface-2)",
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
                      background: "var(--surface-2)",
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
    </div>
  );
}
