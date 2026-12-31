"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  type BoardResult,
  type ByeType,
  type SwissPlayer,
  type SwissRoundResult,
  applyRoundResults,
  generateSwissPairings,
  parseTournamentTable,
  sortStandings,
} from "@/lib/swissPairing";
import { buildQuadGroups, computeQuadStandings } from "@/lib/quadsPairing";

interface CommittedRoundRecord {
  round: number;
  playersBefore: SwissPlayer[];
  roundResult: SwissRoundResult;
  boardResults: Record<number, BoardResult>;
  byeOverridesBefore: Record<string, ByeType>;
}

const BOARD_RESULT_CHOICES: { id: BoardResult; label: string; title: string }[] = [
  { id: "1-0", label: "1-0", title: "White wins" },
  { id: "1/2-1/2", label: "½-½", title: "Draw" },
  { id: "0-1", label: "0-1", title: "Black wins" },
  { id: "1-0F", label: "1-0F", title: "White wins by forfeit" },
  { id: "0-1F", label: "0-1F", title: "Black wins by forfeit" },
];

const SAMPLE_TOURNAMENT_TABLE = [
  "2026 Metro Spring Swiss - Open Section",
  "Rk.\tName\tFED\tRtg\tPts.\t1.Rd\t2.Rd\tBye Req",
  "1\tGM Vance, Elena\tUSA\t2540\t2.0\t7w1\t4b1\t-",
  "2\tIM Petrov, Kirill\tGER\t2485\t1.5\t8b1\t5w½\tR3",
  "3\tFM Chen, Lucas\tCAN\t2410\t2.0\t9w1\t6b1\t-",
  "4\tOkafor, Chidi\tNGR\t2360\t1.0\t10b1\t1w0\t-",
  "5\tLindqvist, Freja\tSWE\t2325\t1.5\t11w1\t2b½\tR4",
  "6\tKulkarni, Aarav\tIND\t2290\t1.0\t12b1\t3w0\t-",
  "7\tMorales, Mateo\tESP\t2210\t1.0\t1b0\t10w1\t-",
  "8\tTanaka, Mei\tJPN\t2175\t1.0\t2w0\t11b1\tR3(0)",
  "9\tDubois, Camille\tFRA\t2140\t0.5\t3b0\t12w½\t-",
  "10\tNovak, Lukas\tCZE\t2080\t0.0\t4w0\t7b0\t-",
  "11\tAlvarez, Sofia\tARG\t2025\t0.0\t5b0\t8w0\t-",
  "12\tKim, Min-jun\tKOR\t1960\t0.5\t6w0\t9b½\t-",
].join("\n");

export default function SwissPairingsPanel() {
  const [rawTable, setRawTable] = useState<string>("");
  const [targetRound, setTargetRound] = useState<number>(1);
  const [tournamentMode, setTournamentMode] = useState<"swiss" | "quads">("swiss");
  const [quadResults, setQuadResults] = useState<Record<string, BoardResult>>({});
  const [rosterUploadNote, setRosterUploadNote] = useState<string | null>(null);
  const [accelerated, setAccelerated] = useState<boolean>(false);
  const [acceleratedRounds, setAcceleratedRounds] = useState<number>(2);
  const [acceleratedBonus, setAcceleratedBonus] = useState<1 | 0.5>(1);
  const [acceleratedMethod, setAcceleratedMethod] = useState<"fixed" | "baku">("fixed");
  const [oddByePoints, setOddByePoints] = useState<1 | 0.5>(1);
  const [forbidRepeatOpponents, setForbidRepeatOpponents] = useState<boolean>(true);
  const [byeOverrides, setByeOverrides] = useState<Record<string, ByeType>>({});
  const [sessionPlayers, setSessionPlayers] = useState<SwissPlayer[] | null>(null);
  const [committedHistory, setCommittedHistory] = useState<CommittedRoundRecord[]>([]);
  const [boardResults, setBoardResults] = useState<Record<number, BoardResult>>({});
  const [roundActionError, setRoundActionError] = useState<string | null>(null);
  const [copiedNote, setCopiedNote] = useState<string | null>(null);
  const skipClearResultsRef = useRef(false);
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (skipClearResultsRef.current) {
      skipClearResultsRef.current = false;
      return;
    }
    setBoardResults({});
  }, [targetRound, accelerated, acceleratedRounds, acceleratedBonus, acceleratedMethod, oddByePoints, forbidRepeatOpponents, rawTable]);

  const parsed = useMemo(
    () => parseTournamentTable(rawTable, targetRound),
    [rawTable, targetRound]
  );

  const basePlayers = sessionPlayers ?? parsed.players;

  const effectivePlayers: SwissPlayer[] = useMemo(() => {
    return basePlayers.map((p) => {
      const override = byeOverrides[p.id];
      if (!override) return p;
      const nextByes = { ...p.byeRequests };
      if (override === "none") {
        delete nextByes[targetRound];
      } else {
        nextByes[targetRound] = override;
      }
      return {
        ...p,
        byeRequests: nextByes,
      };
    });
  }, [basePlayers, byeOverrides, targetRound]);

  const result = useMemo(
    () =>
      generateSwissPairings(effectivePlayers, targetRound, {
        accelerated,
        acceleratedRounds,
        acceleratedBonus,
        acceleratedMethod,
        forbidRepeatOpponents,
        oddByePoints,
      }),
    [effectivePlayers, targetRound, accelerated, acceleratedRounds, acceleratedBonus, acceleratedMethod, forbidRepeatOpponents, oddByePoints]
  );

  const handleLoadSample = () => {
    setRawTable(SAMPLE_TOURNAMENT_TABLE);
    setTargetRound(3);
    setSessionPlayers(null);
    setCommittedHistory([]);
    setBoardResults({});
    setQuadResults({});
    setByeOverrides({});
    setRoundActionError(null);
    setCopiedNote(null);
  };

  const handlePasteTableChange = (nextText: string) => {
    setRawTable(nextText);
    setSessionPlayers(null);
    setCommittedHistory([]);
    setBoardResults({});
    setQuadResults({});
    setByeOverrides({});
    setRoundActionError(null);
    const quick = parseTournamentTable(nextText, targetRound);
    if (quick.columns.roundColumns.length > 0 && quick.inferredRound !== targetRound) {
      setTargetRound(quick.inferredRound);
    } else if (quick.columns.roundColumns.length === 0 && targetRound !== 1) {
      setTargetRound(1);
    }
  };

  const enteredResultsCount = useMemo(
    () => result.pairings.filter((b) => Boolean(boardResults[b.board])).length,
    [result.pairings, boardResults]
  );

  const allResultsEntered =
    result.pairings.length > 0 && enteredResultsCount === result.pairings.length;

  const handleCommitAndAdvance = () => {
    setRoundActionError(null);
    try {
      const nextPlayers = applyRoundResults(effectivePlayers, result, boardResults);
      setCommittedHistory((prev) => [
        ...prev,
        {
          round: targetRound,
          playersBefore: basePlayers,
          roundResult: result,
          boardResults: { ...boardResults },
          byeOverridesBefore: { ...byeOverrides },
        },
      ]);
      setSessionPlayers(nextPlayers);
      setTargetRound((r) => r + 1);
      setBoardResults({});
      setByeOverrides({});
      setCopiedNote(`Committed Round ${targetRound} results → Generated Round ${targetRound + 1}`);
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
      noteTimerRef.current = setTimeout(() => setCopiedNote(null), 3500);
    } catch (err) {
      setRoundActionError(err instanceof Error ? err.message : "Enter all board results first.");
    }
  };

  const handleUndoLastRound = () => {
    if (committedHistory.length === 0) return;
    const prevRecord = committedHistory[committedHistory.length - 1];
    skipClearResultsRef.current = true;
    setCommittedHistory((prev) => prev.slice(0, -1));
    setSessionPlayers(committedHistory.length === 1 ? null : prevRecord.playersBefore);
    setTargetRound(prevRecord.round);
    setBoardResults(prevRecord.boardResults);
    setByeOverrides(prevRecord.byeOverridesBefore);
    setRoundActionError(null);
  };

  const standings = useMemo(() => sortStandings(effectivePlayers), [effectivePlayers]);
  const quadGroups = useMemo(() => buildQuadGroups(basePlayers), [basePlayers]);

  const handleRosterFileUpload = async (file: File) => {
    try {
      const txt = await file.text();
      handlePasteTableChange(txt);
      setRosterUploadNote(`Loaded ${file.name}`);
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
      noteTimerRef.current = setTimeout(() => setRosterUploadNote(null), 3500);
    } catch {
      setRoundActionError("Could not read uploaded roster file.");
    }
  };

  const getPlayerByeStatus = (player: SwissPlayer): ByeType => {
    return player.byeRequests[targetRound] ?? "none";
  };

  const formatScore = (n: number): string => {
    return Number.isInteger(n) ? `${n}.0` : `${n}`;
  };

  const copyPairingsText = async () => {
    const lines = [
      `Round ${result.round} Swiss Pairings${result.acceleratedApplied ? " (Accelerated)" : ""}`,
      "Bd\tWhite\tRtg\tPts\tBlack\tRtg\tPts\tNotes",
      ...result.pairings.map((b) =>
        [
          b.board,
          `${b.white.player.title ? `${b.white.player.title} ` : ""}${b.white.player.name}`,
          b.white.player.rating || "-",
          formatScore(b.white.actualScore),
          `${b.black.player.title ? `${b.black.player.title} ` : ""}${b.black.player.name}`,
          b.black.player.rating || "-",
          formatScore(b.black.actualScore),
          b.floatNote ?? "",
        ].join("\t")
      ),
      ...result.byes.map(
        (bye) =>
          `BYE\t${bye.player.name}\t${bye.player.rating || "-"}\t${formatScore(bye.player.score)}\t-\t-\t-\t${bye.reason}`
      ),
    ];
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedNote("Copied TSV pairings to clipboard");
    } catch {
      setCopiedNote("Clipboard blocked — use CSV download");
    }
    if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
    noteTimerRef.current = setTimeout(() => setCopiedNote(null), 2500);
  };

  const downloadPairingsCsv = () => {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = [
      ["Board", "White", "White Rating", "White Pts", "Black", "Black Rating", "Black Pts", "Notes"],
      ...result.pairings.map((b) => [
        b.board,
        `${b.white.player.title ? `${b.white.player.title} ` : ""}${b.white.player.name}`,
        b.white.player.rating || "",
        b.white.actualScore,
        `${b.black.player.title ? `${b.black.player.title} ` : ""}${b.black.player.name}`,
        b.black.player.rating || "",
        b.black.actualScore,
        b.floatNote ?? "",
      ]),
      ...result.byes.map((bye) => [
        "BYE",
        bye.player.name,
        bye.player.rating || "",
        bye.player.score,
        "",
        "",
        "",
        bye.reason,
      ]),
    ];
    const csv = rows.map((r) => r.map(esc).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `swiss-round-${result.round}-pairings.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div style={{ display: "grid", gap: "14px" }}>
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
            <strong style={{ fontSize: "1rem" }}>
              {tournamentMode === "quads" ? "Quads Round-Robin Pairings" : "Swiss Tournament Pairings"}
            </strong>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
              Paste a roster or upload an NWChess <code>RosterTable.csv</code> export to run {tournamentMode === "quads" ? "rating-sorted round-robin quads of 4" : "Standard or Accelerated Dutch Swiss pairings"}.
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <div className="segmented-control" style={{ width: "auto" }}>
              <button
                type="button"
                className={`segmented-btn ${tournamentMode === "swiss" ? "active" : ""}`}
                onClick={() => setTournamentMode("swiss")}
                style={{ padding: "4px 10px", fontSize: "0.76rem" }}
              >
                Swiss
              </button>
              <button
                type="button"
                className={`segmented-btn ${tournamentMode === "quads" ? "active" : ""}`}
                onClick={() => setTournamentMode("quads")}
                style={{ padding: "4px 10px", fontSize: "0.76rem" }}
              >
                Quads
              </button>
            </div>
            {tournamentMode === "swiss" ? (
              <span className={`badge ${result.acceleratedApplied ? "eco" : "due"} mono`} style={{ fontSize: "0.72rem" }}>
                {result.acceleratedApplied
                  ? `Accelerated R${targetRound} (+${result.acceleratedBonus.toFixed(1)} Top ${result.acceleratedCutoffCount})`
                  : `Standard Swiss R${targetRound}`}
              </span>
            ) : (
              <span className="badge eco mono" style={{ fontSize: "0.72rem" }}>
                {quadGroups.length} {quadGroups.length === 1 ? "Quad" : "Quads"}
              </span>
            )}
          </div>
        </div>

        {/* Settings Bar (Swiss only) */}
        {tournamentMode === "swiss" && (
        <>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
            gap: "10px",
            alignItems: "end",
          }}
        >
          <label className="field-label">
            <span>Target Round</span>
            <input
              type="number"
              min={1}
              max={30}
              className="text-input mono"
              value={targetRound}
              onChange={(e) => setTargetRound(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>

          <div className="field-label">
            <span>Pairing System</span>
            <div className="segmented-control">
              <button
                type="button"
                className={`segmented-btn ${!accelerated ? "active" : ""}`}
                onClick={() => setAccelerated(false)}
              >
                Standard Swiss
              </button>
              <button
                type="button"
                className={`segmented-btn ${accelerated ? "active" : ""}`}
                onClick={() => setAccelerated(true)}
              >
                Accelerated
              </button>
            </div>
          </div>

          {accelerated && (
            <>
              <label className="field-label">
                <span>Acceleration Rule</span>
                <select
                  className="select-input"
                  value={acceleratedMethod === "baku" ? "baku" : `fixed-${acceleratedRounds}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "baku") {
                      setAcceleratedMethod("baku");
                    } else {
                      setAcceleratedMethod("fixed");
                      setAcceleratedRounds(Number(val.replace("fixed-", "")) || 2);
                    }
                  }}
                >
                  <option value="fixed-1">Round 1 only</option>
                  <option value="fixed-2">Rounds 1–2 (Standard / USCF)</option>
                  <option value="fixed-3">Rounds 1–3</option>
                  <option value="fixed-4">Rounds 1–4</option>
                  <option value="baku">FIDE Baku (R1–3 +1.0, R4–5 +0.5)</option>
                </select>
              </label>

              {acceleratedMethod === "fixed" && (
                <label className="field-label">
                  <span>Virtual Bonus</span>
                  <select
                    className="select-input"
                    value={acceleratedBonus}
                    onChange={(e) => setAcceleratedBonus(Number(e.target.value) === 0.5 ? 0.5 : 1)}
                  >
                    <option value={1}>+1.0 pt (Full-point)</option>
                    <option value={0.5}>+0.5 pt (Half-point)</option>
                  </select>
                </label>
              )}
            </>
          )}

          <label className="field-label">
            <span>Odd-Field Forced Bye</span>
            <select
              className="select-input"
              value={oddByePoints}
              onChange={(e) => setOddByePoints(Number(e.target.value) === 0.5 ? 0.5 : 1)}
            >
              <option value={1}>1.0 pt (Full Pairing Bye)</option>
              <option value={0.5}>0.5 pt (Half Pairing Bye)</option>
            </select>
          </label>
        </div>

        </>
        )}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "center", justifyContent: "space-between" }}>
          {tournamentMode === "swiss" ? (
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
                checked={forbidRepeatOpponents}
                onChange={(e) => setForbidRepeatOpponents(e.target.checked)}
              />
              Forbid repeat opponents across rounds
            </label>
          ) : (
            <span style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
              Sorted by rating into round-robin groups of 4 (remainder 3 = trio; 1–2 = absorbed into last group).
            </span>
          )}

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            <label className="btn-ghost accent" style={{ cursor: "pointer" }} title="Upload NWChess RosterTable.csv or any CSV/TSV roster file">
              <span>Upload CSV / Roster</span>
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/plain"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleRosterFileUpload(f);
                }}
              />
            </label>
            <button type="button" className="btn-ghost" onClick={handleLoadSample}>
              Load Example
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setRawTable("");
                setTargetRound(1);
                setSessionPlayers(null);
                setCommittedHistory([]);
                setBoardResults({});
                setQuadResults({});
                setByeOverrides({});
                setRoundActionError(null);
                setRosterUploadNote(null);
              }}
            >
              Clear
            </button>
            {rosterUploadNote && (
              <span className="badge due mono" style={{ fontSize: "0.7rem" }}>
                {rosterUploadNote}
              </span>
            )}
          </div>
        </div>

        <label className="field-label">
          <span>
            Copied Tournament Table (supports headers like Rk / No / Name / Player / Rtg / Pts / 1.Rd..n.Rd / Bye Req)
          </span>
          <textarea
            rows={7}
            className="textarea-input mono"
            value={rawTable}
            onChange={(e) => handlePasteTableChange(e.target.value)}
            placeholder={"Rk.\tName\tFED\tRtg\tPts.\t1.Rd\t2.Rd\tBye Req\n1\tCarlsen, Magnus\tNOR\t2830\t2.0\t5w1\t3b1\t-"}
            style={{ fontSize: "0.76rem", whiteSpace: "pre" }}
          />
        </label>

        {/* Detected Column Headers Banner */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "6px",
            fontSize: "0.75rem",
            color: "var(--muted)",
          }}
        >
          <span>Detected ({parsed.columns.delimiter.toUpperCase()}):</span>
          {Object.entries(parsed.columns.mappedColumns).map(([role, header]) => (
            <span key={role} className="badge mono" style={{ fontSize: "0.7rem" }}>
              {role}: {header}
            </span>
          ))}
          <span className="badge due mono" style={{ fontSize: "0.7rem" }}>
            {effectivePlayers.length} players
          </span>
        </div>

        {parsed.columns.warnings.map((w, i) => (
          <div key={i} style={{ fontSize: "0.78rem", color: "var(--warn)" }}>
            {w}
          </div>
        ))}
      </div>

      {/* Parsed Roster + Interactive Round Bye Overrides (Swiss only) */}
      {tournamentMode === "swiss" && effectivePlayers.length > 0 && (
        <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "0.92rem" }}>
              Roster &amp; Round {targetRound} Bye Requests
            </strong>
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Adjust any player&apos;s Round {targetRound} bye request directly below
            </span>
          </div>

          <div style={{ overflowX: "auto", maxHeight: "260px", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--muted)", textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>#</th>
                  <th style={{ padding: "6px 8px" }}>Player</th>
                  <th style={{ padding: "6px 8px" }}>Rtg</th>
                  <th style={{ padding: "6px 8px" }}>Score</th>
                  <th style={{ padding: "6px 8px" }}>Colors / Opp</th>
                  <th style={{ padding: "6px 8px" }}>Round {targetRound} Status</th>
                </tr>
              </thead>
              <tbody>
                {effectivePlayers.map((p) => {
                  const status = getPlayerByeStatus(p);
                  return (
                    <tr
                      key={p.id}
                      style={{
                        borderBottom: "1px solid rgba(148, 163, 184, 0.08)",
                        opacity: status === "withdraw" ? 0.55 : 1,
                      }}
                    >
                      <td className="mono" style={{ padding: "5px 8px", color: "var(--muted)" }}>
                        {p.startRank}
                      </td>
                      <td style={{ padding: "5px 8px", fontWeight: 600 }}>
                        {p.title ? (
                          <span style={{ color: "var(--accent)", marginRight: "5px" }}>{p.title}</span>
                        ) : null}
                        {p.name}
                        {p.federation ? (
                          <span style={{ color: "var(--muted)", fontWeight: 400, marginLeft: "6px", fontSize: "0.72rem" }}>
                            ({p.federation})
                          </span>
                        ) : null}
                      </td>
                      <td className="mono" style={{ padding: "5px 8px" }}>
                        {p.rating || "Unr"}
                      </td>
                      <td className="mono" style={{ padding: "5px 8px" }}>
                        {formatScore(p.score)}
                      </td>
                      <td className="mono" style={{ padding: "5px 8px", color: "var(--muted)", fontSize: "0.72rem" }}>
                        {p.colorHistory.length > 0 ? p.colorHistory.join("") : "—"}
                        {p.opponentsPlayed.length > 0 ? ` (${p.opponentsPlayed.length}g)` : ""}
                      </td>
                      <td style={{ padding: "5px 8px" }}>
                        <select
                          className="select-input"
                          value={status}
                          onChange={(e) => {
                            setBoardResults({});
                            setByeOverrides((prev) => ({
                              ...prev,
                              [p.id]: e.target.value as ByeType,
                            }));
                          }}
                          style={{ padding: "3px 8px", fontSize: "0.75rem", width: "auto" }}
                        >
                          <option value="none">Playing</option>
                          <option value="half">½ pt Requested Bye</option>
                          <option value="zero">0 pt Unpaired Bye</option>
                          <option value="full">1 pt Full Bye</option>
                          <option value="withdraw">Withdrawn</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Generated Pairings Output (Swiss only) */}
      {tournamentMode === "swiss" && effectivePlayers.length > 0 && (
        <div className="surface-card" style={{ display: "grid", gap: "12px" }}>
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
              <strong style={{ fontSize: "0.96rem" }}>
                Round {result.round} Pairings ({result.pairings.length} boards)
              </strong>
              <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: "2px" }}>
                {result.acceleratedApplied
                  ? `Accelerated Swiss active (${acceleratedMethod === "baku" ? "FIDE Baku" : `Rounds 1–${acceleratedRounds}`}): Top ${result.acceleratedCutoffCount} seeds carry +${result.acceleratedBonus.toFixed(1)} virtual point${result.acceleratedBonus === 1 ? "" : "s"}.`
                  : accelerated
                    ? `Round ${result.round} is past accelerated cutoff (${acceleratedMethod === "baku" ? "Rounds 1–5" : `Rounds 1–${acceleratedRounds}`}); paired using standard scores.`
                    : "Paired top-half vs bottom-half within score groups with color alternation & rematch avoidance."}
              </div>
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              {copiedNote && (
                <span className="badge due" style={{ fontSize: "0.72rem" }}>
                  {copiedNote}
                </span>
              )}
              <button type="button" className="btn-ghost" onClick={copyPairingsText}>
                Copy TSV
              </button>
              <button type="button" className="btn-ghost accent" onClick={downloadPairingsCsv}>
                Download .csv
              </button>
            </div>
          </div>

          {result.warnings.map((w, i) => (
            <div key={i} className="badge" style={{ color: "var(--warn)", borderColor: "var(--warn)" }}>
              {w}
            </div>
          ))}

          {result.pairings.length > 0 ? (
            <>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--muted)", textAlign: "left" }}>
                      <th style={{ padding: "7px 8px" }}>Bd</th>
                      <th style={{ padding: "7px 8px" }}>White</th>
                      <th style={{ padding: "7px 8px" }}>Pts</th>
                      <th style={{ padding: "7px 8px", textAlign: "center" }}>vs</th>
                      <th style={{ padding: "7px 8px" }}>Black</th>
                      <th style={{ padding: "7px 8px" }}>Pts</th>
                      <th style={{ padding: "7px 8px" }}>Result</th>
                      <th style={{ padding: "7px 8px" }}>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.pairings.map((b) => {
                      const chosenResult = boardResults[b.board];
                      return (
                        <tr
                          key={b.board}
                          style={{
                            borderBottom: "1px solid rgba(148, 163, 184, 0.1)",
                          }}
                        >
                          <td className="mono" style={{ padding: "8px", fontWeight: 700, color: "var(--accent)" }}>
                            {b.board}
                          </td>
                          <td style={{ padding: "8px" }}>
                            <span
                              style={{
                                display: "inline-block",
                                width: "10px",
                                height: "10px",
                                borderRadius: "2px",
                                background: "#f8fafc",
                                border: "1px solid rgba(148,163,184,0.4)",
                                marginRight: "7px",
                              }}
                              title="White pieces"
                            />
                            <span style={{ fontWeight: 600 }}>
                              {b.white.player.title ? (
                                <span style={{ color: "var(--accent)", marginRight: "4px" }}>
                                  {b.white.player.title}
                                </span>
                              ) : null}
                              {b.white.player.name}
                            </span>
                            <span className="mono" style={{ color: "var(--muted)", fontSize: "0.74rem", marginLeft: "6px" }}>
                              ({b.white.player.rating || "Unr"})
                            </span>
                          </td>
                          <td className="mono" style={{ padding: "8px" }}>
                            {formatScore(b.white.actualScore)}
                            {b.white.virtualBonus > 0 && (
                              <span style={{ color: "var(--accent)", fontSize: "0.7rem", marginLeft: "4px" }}>
                                +{b.white.virtualBonus}
                              </span>
                            )}
                          </td>
                          <td style={{ padding: "8px", textAlign: "center", color: "var(--muted)" }}>—</td>
                          <td style={{ padding: "8px" }}>
                            <span
                              style={{
                                display: "inline-block",
                                width: "10px",
                                height: "10px",
                                borderRadius: "2px",
                                background: "#0f172a",
                                border: "1px solid rgba(148,163,184,0.6)",
                                marginRight: "7px",
                              }}
                              title="Black pieces"
                            />
                            <span style={{ fontWeight: 600 }}>
                              {b.black.player.title ? (
                                <span style={{ color: "var(--accent)", marginRight: "4px" }}>
                                  {b.black.player.title}
                                </span>
                              ) : null}
                              {b.black.player.name}
                            </span>
                            <span className="mono" style={{ color: "var(--muted)", fontSize: "0.74rem", marginLeft: "6px" }}>
                              ({b.black.player.rating || "Unr"})
                            </span>
                          </td>
                          <td className="mono" style={{ padding: "8px" }}>
                            {formatScore(b.black.actualScore)}
                            {b.black.virtualBonus > 0 && (
                              <span style={{ color: "var(--accent)", fontSize: "0.7rem", marginLeft: "4px" }}>
                                +{b.black.virtualBonus}
                              </span>
                            )}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            <div style={{ display: "inline-flex", gap: "3px", flexWrap: "nowrap" }}>
                              {BOARD_RESULT_CHOICES.map((opt) => {
                                const active = chosenResult === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    title={opt.title}
                                    className="segmented-btn mono"
                                    onClick={() => {
                                      setRoundActionError(null);
                                      setBoardResults((prev) => {
                                        const next = { ...prev };
                                        if (next[b.board] === opt.id) {
                                          delete next[b.board];
                                        } else {
                                          next[b.board] = opt.id;
                                        }
                                        return next;
                                      });
                                    }}
                                    style={{
                                      padding: "3px 6px",
                                      fontSize: "0.7rem",
                                      borderRadius: "5px",
                                      border: active
                                        ? "1px solid var(--accent)"
                                        : "1px solid var(--border)",
                                      background: active ? "var(--accent-soft)" : "var(--bg-inset)",
                                      color: active ? "var(--accent-strong)" : "var(--muted)",
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td style={{ padding: "8px", fontSize: "0.74rem", color: b.isRepeatOpponent || b.colorViolation ? "var(--warn)" : "var(--muted)" }}>
                            {b.floatNote ?? "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Round Completion Controls */}
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "10px",
                  paddingTop: "8px",
                  borderTop: "1px solid var(--border)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className="badge mono" style={{ fontSize: "0.74rem" }}>
                    {enteredResultsCount} / {result.pairings.length} results entered
                  </span>
                  {roundActionError && (
                    <span style={{ color: "var(--bad)", fontSize: "0.78rem" }}>{roundActionError}</span>
                  )}
                </div>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {committedHistory.length > 0 && (
                    <button type="button" className="btn-ghost" onClick={handleUndoLastRound}>
                      Undo Round {committedHistory[committedHistory.length - 1].round}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!allResultsEntered}
                    onClick={handleCommitAndAdvance}
                    style={{ padding: "8px 14px" }}
                  >
                    Commit Results &amp; Pair Round {targetRound + 1} →
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div style={{ fontSize: "0.84rem", color: "var(--muted)" }}>
              No paired boards (fewer than 2 active players in Round {targetRound}).
              {committedHistory.length > 0 && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={handleUndoLastRound}
                  style={{ marginLeft: "10px" }}
                >
                  Undo Round {committedHistory[committedHistory.length - 1].round}
                </button>
              )}
            </div>
          )}

          {result.byes.length > 0 && (
            <div
              style={{
                display: "grid",
                gap: "6px",
                paddingTop: "8px",
                borderTop: "1px solid var(--border)",
              }}
            >
              <strong style={{ fontSize: "0.84rem" }}>
                Byes &amp; Withdrawals ({result.byes.length})
              </strong>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {result.byes.map((b) => (
                  <div
                    key={b.player.id}
                    className="badge"
                    style={{
                      padding: "6px 10px",
                      borderColor:
                        b.type === "pairing_bye"
                          ? "color-mix(in srgb, var(--good) 40%, transparent)"
                          : b.type === "withdraw"
                            ? "color-mix(in srgb, var(--bad) 35%, transparent)"
                            : "color-mix(in srgb, var(--accent) 40%, transparent)",
                    }}
                  >
                    <strong>{b.player.name}</strong>
                    <span className="mono" style={{ color: "var(--muted)" }}>
                      ({b.player.rating || "Unr"} · {formatScore(b.player.score)} pts)
                    </span>
                    <span style={{ color: b.type === "withdraw" ? "var(--bad)" : "var(--accent)" }}>
                      — {b.reason}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tournamentMode === "quads" && (
        <div style={{ display: "grid", gap: "14px" }}>
          {quadGroups.length === 0 ? (
            <div className="surface-card" style={{ padding: "20px", color: "var(--muted)", fontSize: "0.84rem" }}>
              Paste a roster or upload an NWChess <code>RosterTable.csv</code> file above to split players into rating-sorted round-robin quads of 4.
            </div>
          ) : (
            quadGroups.map((group) => {
              const qStandings = computeQuadStandings(group, quadResults);
              const playerById = new Map(group.players.map((p) => [p.id, p]));
              return (
                <div key={group.quadNumber} className="surface-card" style={{ display: "grid", gap: "12px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "0.96rem" }}>{group.label}</strong>
                    <span className="badge mono" style={{ fontSize: "0.7rem" }}>
                      {group.totalRounds} Rounds · Round-Robin
                    </span>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "12px", alignItems: "start" }}>
                    <div style={{ display: "grid", gap: "8px" }}>
                      {Array.from({ length: group.totalRounds }, (_, i) => i + 1).map((rd) => {
                        const rdPairings = group.pairings.filter((p) => p.round === rd);
                        return (
                          <div key={rd} className="engine-subcard" style={{ gap: "6px" }}>
                            <div className="mono" style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--accent)" }}>
                              Round {rd}
                            </div>
                            {rdPairings.map((pair) => {
                              const key = `${group.quadNumber}-${pair.round}-${pair.board}`;
                              const w = playerById.get(pair.whiteId);
                              const b = playerById.get(pair.blackId);
                              return (
                                <div
                                  key={key}
                                  style={{
                                    display: "grid",
                                    gridTemplateColumns: "1fr auto 1fr auto",
                                    gap: "6px",
                                    alignItems: "center",
                                    fontSize: "0.78rem",
                                  }}
                                >
                                  <span style={{ fontWeight: 600 }}>
                                    {w?.name ?? "?"}{" "}
                                    <span className="mono" style={{ color: "var(--muted)", fontWeight: 400 }}>
                                      ({w?.rating || "Unr"})
                                    </span>
                                  </span>
                                  <span style={{ color: "var(--muted)", fontSize: "0.7rem" }}>vs</span>
                                  <span style={{ fontWeight: 600 }}>
                                    {b?.name ?? "?"}{" "}
                                    <span className="mono" style={{ color: "var(--muted)", fontWeight: 400 }}>
                                      ({b?.rating || "Unr"})
                                    </span>
                                  </span>
                                  <select
                                    className="select-input mono"
                                    value={quadResults[key] ?? ""}
                                    onChange={(e) => {
                                      const v = e.target.value as BoardResult | "";
                                      setQuadResults((prev) => {
                                        const next = { ...prev };
                                        if (!v) delete next[key];
                                        else next[key] = v;
                                        return next;
                                      });
                                    }}
                                    style={{ width: "auto", padding: "3px 6px", fontSize: "0.72rem" }}
                                  >
                                    <option value="">Result</option>
                                    <option value="1-0">1-0</option>
                                    <option value="1/2-1/2">½-½</option>
                                    <option value="0-1">0-1</option>
                                  </select>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>

                    <div className="engine-subcard" style={{ gap: "6px" }}>
                      <div className="mono" style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--muted)" }}>
                        Standings
                      </div>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem" }}>
                        <thead>
                          <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)", color: "var(--muted)", fontSize: "0.7rem" }}>
                            <th style={{ padding: "4px 6px" }}>#</th>
                            <th style={{ padding: "4px 6px" }}>Player</th>
                            <th style={{ padding: "4px 6px" }}>Rtg</th>
                            <th style={{ padding: "4px 6px" }}>Pts</th>
                            <th style={{ padding: "4px 6px" }}>SB</th>
                          </tr>
                        </thead>
                        <tbody>
                          {qStandings.map((row, sIdx) => (
                            <tr key={row.player.id} style={{ borderBottom: "1px solid var(--border)" }}>
                              <td className="mono" style={{ padding: "4px 6px", color: "var(--accent)", fontWeight: 700 }}>{sIdx + 1}</td>
                              <td style={{ padding: "4px 6px", fontWeight: 600 }}>{row.player.name}</td>
                              <td className="mono" style={{ padding: "4px 6px", color: "var(--muted)" }}>{row.player.rating || "Unr"}</td>
                              <td className="mono" style={{ padding: "4px 6px", fontWeight: 700 }}>{formatScore(row.points)}</td>
                              <td className="mono" style={{ padding: "4px 6px", color: "var(--muted)" }}>{row.sonnebornBerger.toFixed(1)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Live Standings & Committed Round History */}
      {tournamentMode === "swiss" && effectivePlayers.length > 0 && committedHistory.length > 0 && (
        <div className="surface-card" style={{ display: "grid", gap: "10px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <strong style={{ fontSize: "0.92rem" }}>
              Live Standings (After Round {committedHistory[committedHistory.length - 1].round})
            </strong>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              {committedHistory.map((h) => (
                <span key={h.round} className="badge due mono" style={{ fontSize: "0.7rem" }}>
                  R{h.round}: {h.roundResult.pairings.length} bd
                </span>
              ))}
            </div>
          </div>
          <div style={{ overflowX: "auto", maxHeight: "240px", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--muted)", textAlign: "left" }}>
                  <th style={{ padding: "5px 8px" }}>Pos</th>
                  <th style={{ padding: "5px 8px" }}>Player</th>
                  <th style={{ padding: "5px 8px" }}>Rtg</th>
                  <th style={{ padding: "5px 8px" }}>Pts</th>
                  <th style={{ padding: "5px 8px" }}>Colors</th>
                </tr>
              </thead>
              <tbody>
                {standings.map((p, idx) => (
                  <tr key={p.id} style={{ borderBottom: "1px solid rgba(148, 163, 184, 0.08)" }}>
                    <td className="mono" style={{ padding: "5px 8px", color: "var(--accent)", fontWeight: 700 }}>
                      {idx + 1}
                    </td>
                    <td style={{ padding: "5px 8px", fontWeight: 600 }}>
                      {p.title ? <span style={{ color: "var(--accent)", marginRight: "4px" }}>{p.title}</span> : null}
                      {p.name}
                    </td>
                    <td className="mono" style={{ padding: "5px 8px", color: "var(--muted)" }}>
                      {p.rating || "Unr"}
                    </td>
                    <td className="mono" style={{ padding: "5px 8px", fontWeight: 700 }}>
                      {formatScore(p.score)}
                    </td>
                    <td className="mono" style={{ padding: "5px 8px", color: "var(--muted)" }}>
                      {p.colorHistory.length > 0 ? p.colorHistory.join("") : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
