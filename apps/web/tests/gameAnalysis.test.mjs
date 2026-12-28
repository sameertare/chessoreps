import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAnalysisMarkdownReport,
  buildExecutiveSummary,
  buildTrainingStudyPgn,
  classifyMoveFromWinLoss,
  computeAccuracyFromWinLosses,
  computeMoveCpLoss,
  detectEndgameSubtype,
  detectMovePhase,
  evalToWhiteWinPercent,
  parseGamePgn,
  parseMultiGamePgn,
  SAMPLE_GAME_PGN,
  splitPgnGames,
  summarizeAnalyzedGame,
  summarizeStudyAnalysis,
  uciPvToSanSteps,
} from "/tmp/chessopreps-web-test/lib/gameAnalysis.js";

test("parseGamePgn extracts headers and move plies", () => {
  const parsed = parseGamePgn(SAMPLE_GAME_PGN);
  assert.equal(parsed.headers.Opening, "Caro-Kann Defense");
  assert.equal(parsed.plies.length, 27);
  assert.equal(parsed.plies[0].san, "e4");
  assert.equal(parsed.plies[0].uci, "e2e4");
  assert.equal(parsed.plies[1].color, "b");
  assert.equal(parsed.plies[1].san, "c6");
  assert.throws(() => parseGamePgn("   "), /non-empty/);
});

test("evalToWhiteWinPercent and classifyMoveFromWinLoss classify White and Black moves", () => {
  assert.equal(evalToWhiteWinPercent({ depth: 12, scoreType: "cp", scoreValue: 0, bestMoveUci: null, pv: [] }), 50);
  assert.equal(evalToWhiteWinPercent({ depth: 12, scoreType: "mate", scoreValue: 2, bestMoveUci: null, pv: [] }), 100);
  assert.equal(evalToWhiteWinPercent({ depth: 12, scoreType: "mate", scoreValue: -1, bestMoveUci: null, pv: [] }), 0);

  const bestW = classifyMoveFromWinLoss(52, 51, "w", true);
  assert.equal(bestW.classification, "best");

  // White drops from 60% to 35% -> 25% win loss -> blunder
  const blunderW = classifyMoveFromWinLoss(60, 35, "w", false);
  assert.equal(blunderW.classification, "blunder");
  assert.equal(blunderW.winLoss, 25);

  // Black: White win% jumps from 40% (Black 60%) to 52% (Black 48%) -> 12% Black loss -> mistake
  const mistakeB = classifyMoveFromWinLoss(40, 52, "b", false);
  assert.equal(mistakeB.classification, "mistake");
  assert.equal(mistakeB.winLoss, 12);
});

test("computeAccuracyFromWinLosses and summarizeAnalyzedGame aggregate stats", () => {
  assert.equal(computeAccuracyFromWinLosses([0, 0]), 100);
  assert.ok(computeAccuracyFromWinLosses([25]) < 40);

  const parsed = parseGamePgn("1. e4 e5 2. Nf3 Nc6 *");
  const dummyEval = { depth: 12, scoreType: "cp", scoreValue: 20, bestMoveUci: "e2e4", pv: [] };
  const moves = parsed.plies.map((p, idx) => ({
    ...p,
    evalBeforeWhite: dummyEval,
    evalAfterWhite: idx === 2 ? { depth: 12, scoreType: "cp", scoreValue: -120, bestMoveUci: "f1c4", pv: [] } : dummyEval,
    bestMoveUci: p.uci,
    bestMoveSan: p.san,
    bestPv: [],
    bestPvSteps: [],
    winPctBefore: 52,
    winPctAfter: idx === 2 ? 38 : 52,
    winLoss: idx === 2 ? 14 : 0,
    cpLoss: idx === 2 ? 140 : 0,
    classification: idx === 2 ? "mistake" : "best",
    inBook: idx < 2,
    bookDeviation: idx === 2 ? { expectedSans: ["Bc4"], expectedUcis: ["f1c4"] } : null,
    theoryComment: null,
  }));
  const summary = summarizeAnalyzedGame(moves);
  assert.equal(summary.counts.w.mistake, 1);
  assert.equal(summary.counts.b.best, 2);
  assert.equal(summary.firstDeviationPly, 3);
  assert.equal(summary.blackAccuracy, 100);
  assert.equal(summary.whiteAcpl, 70);
  assert.equal(summary.blackAcpl, 0);
  assert.ok(summary.whiteAccuracy < 100);
});

test("uciPvToSanSteps and computeMoveCpLoss convert engine PV and cap cp loss", () => {
  const steps = uciPvToSanSteps(
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    ["c7c6", "d2d4", "d7d5"]
  );
  assert.deepEqual(
    steps.map((s) => s.san),
    ["c6", "d4", "d5"]
  );
  assert.equal(
    computeMoveCpLoss(
      { depth: 12, scoreType: "cp", scoreValue: 40, bestMoveUci: null, pv: [] },
      { depth: 12, scoreType: "cp", scoreValue: -110, bestMoveUci: null, pv: [] },
      "w"
    ),
    150
  );
});

test("splitPgnGames and parseMultiGamePgn parse multi-chapter Lichess studies without bracket errors", () => {
  const lichessStudyPgn = `\uFEFF[Event "My Lichess Study: Chapter 1"]
[Site "https://lichess.org/study/abcd1234/chap1"]
[StudyName "My Lichess Study"]
[ChapterName "Caro-Kann Mainline"]
[White "Hero"]
[Black "Villain"]
[Opening "Caro-Kann Defense"]
[Result "*"]

1. e4 { [%eval 0.18] [%clk 0:10:00] } 1... c6 (1... e5 { [%eval 0.25] } 2. Nf3) 2. d4 d5 *

[Event "My Lichess Study: Chapter 2"]
[StudyName "My Lichess Study"]
[ChapterName "Empty Diagram Chapter"]
[FEN "8/8/8/8/8/4K3/4P3/4k3 w - - 0 1"]
[SetUp "1"]
[Result "*"]

*

[Event "My Lichess Study: Chapter 3"]
[StudyName "My Lichess Study"]
[ChapterName "Lucena Rook Endgame"]
[FEN "1K6/1P6/8/8/8/8/r7/4R1k1 w - - 0 1"]
[SetUp "1"]
[Result "1-0"]

1. Re4 Rb2 2. Kc7 Rc2+ 1-0`;

  const chunks = splitPgnGames(lichessStudyPgn);
  assert.equal(chunks.length, 3);

  const multi = parseMultiGamePgn(lichessStudyPgn);
  assert.equal(multi.games.length, 2);
  assert.equal(multi.skipped.length, 1);
  assert.equal(multi.skipped[0].title, "Empty Diagram Chapter");
  assert.equal(multi.games[0].title, "Caro-Kann Mainline");
  assert.equal(multi.games[1].title, "Lucena Rook Endgame");
  assert.equal(multi.games[1].parsed.plies.length, 4);

  // Single-game backward compatibility must pick first playable chapter instead of throwing
  const firstParsed = parseGamePgn(lichessStudyPgn);
  assert.equal(firstParsed.plies[0].san, "e4");
});

test("detectMovePhase, detectEndgameSubtype, and summarizeStudyAnalysis aggregate multi-game insights", () => {
  const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const rookEndgameFen = "8/5pk1/6p1/8/3R4/6P1/5PK1/4r3 w - - 0 40";
  assert.equal(detectMovePhase(startFen, 1), "opening");
  assert.equal(detectMovePhase(rookEndgameFen, 79), "endgame");
  assert.equal(detectEndgameSubtype(rookEndgameFen), "Rook Endgame");

  const g1Parsed = parseGamePgn('[Event "G1"]\n[White "Hero"]\n[Black "Opp1"]\n[Opening "Italian Game"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 *');
  const g2Parsed = parseGamePgn('[Event "G2"]\n[White "Hero"]\n[Black "Opp2"]\n[Opening "Sicilian Defense"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 *');

  const neutral = { depth: 12, scoreType: "cp", scoreValue: 20, bestMoveUci: "e2e4", pv: [] };
  const makeMove = (plyObj, overrides = {}) => ({
    ...plyObj,
    evalBeforeWhite: neutral,
    evalAfterWhite: neutral,
    bestMoveUci: plyObj.uci,
    bestMoveSan: plyObj.san,
    bestPv: [],
    bestPvSteps: [],
    winPctBefore: 52,
    winPctAfter: 52,
    winLoss: 0,
    cpLoss: 0,
    classification: "best",
    inBook: true,
    bookDeviation: null,
    theoryComment: null,
    ...overrides,
  });

  const g1Moves = g1Parsed.plies.map((p) => makeMove(p));
  const g2Moves = g2Parsed.plies.map((p, idx) =>
    idx === 4
      ? makeMove(p, {
          bestMoveUci: "c4b5",
          bestMoveSan: "Bb5+",
          winPctBefore: 72,
          winPctAfter: 50,
          winLoss: 22,
          cpLoss: 190,
          classification: "blunder",
          inBook: false,
          bookDeviation: { expectedSans: ["Bb5+"], expectedUcis: ["c4b5"] },
        })
      : makeMove(p)
  );

  const report = summarizeStudyAnalysis(
    [
      { index: 0, title: "Hero vs Opp1", pgn: "", headers: g1Parsed.headers, summary: summarizeAnalyzedGame(g1Moves), moves: g1Moves },
      { index: 1, title: "Hero vs Opp2", pgn: "", headers: g2Parsed.headers, summary: summarizeAnalyzedGame(g2Moves), moves: g2Moves },
    ],
    { type: "player", name: "Hero" }
  );

  assert.equal(report.totalGames, 2);
  assert.equal(report.dominantPlayer, "Hero");
  assert.equal(report.openingStats.length, 2);
  assert.ok(report.phaseBreakdown.opening.weaknesses.length >= 1);
  assert.ok(report.patterns.some((p) => p.id === "missed-checks"));
  assert.ok(report.trainingOpportunities.length >= 1);
  assert.equal(report.trainingOpportunities[0].priority, "high");
});

test("summarizeStudyAnalysis detects most repeated player and summarizes W/L/D by color & tournament", () => {
  const neutral = { depth: 12, scoreType: "cp", scoreValue: 15, bestMoveUci: "e2e4", pv: [] };
  const buildMoves = (pgn) => {
    const parsed = parseGamePgn(pgn);
    const moves = parsed.plies.map((p) => ({
      ...p,
      evalBeforeWhite: neutral,
      evalAfterWhite: neutral,
      bestMoveUci: p.uci,
      bestMoveSan: p.san,
      bestPv: [],
      bestPvSteps: [],
      winPctBefore: 52,
      winPctAfter: 52,
      winLoss: 0,
      cpLoss: 0,
      classification: "best",
      inBook: true,
      bookDeviation: null,
      theoryComment: null,
    }));
    return { parsed, moves, summary: summarizeAnalyzedGame(moves) };
  };

  const g1 = buildMoves('[Event "Spring Open"]\n[White "Sam"]\n[Black "Alice"]\n[Opening "Italian Game"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 *');
  const g2 = buildMoves('[Event "Spring Open"]\n[White "Bob"]\n[Black "Sam"]\n[Opening "Caro-Kann Defense"]\n[Result "1/2-1/2"]\n\n1. e4 c6 2. d4 d5 *');
  const g3 = buildMoves('[Event "Metro Blitz"]\n[White "Charlie"]\n[Black "sam"]\n[Opening "Sicilian Defense"]\n[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 *');

  const rep = summarizeStudyAnalysis(
    [
      { index: 0, title: "G1", pgn: "", headers: g1.parsed.headers, summary: g1.summary, moves: g1.moves },
      { index: 1, title: "G2", pgn: "", headers: g2.parsed.headers, summary: g2.summary, moves: g2.moves },
      { index: 2, title: "G3", pgn: "", headers: g3.parsed.headers, summary: g3.summary, moves: g3.moves },
    ],
    { type: "both" }
  );

  assert.equal(rep.mostRepeatedPlayer?.name, "Sam");
  assert.equal(rep.mostRepeatedPlayer?.gamesCount, 3);
  assert.equal(rep.dominantPlayer, "Sam");
  assert.equal(rep.perspectivePlayer, "Sam");

  // White: 1W-0L-0D; Black: 0W-1L-1D
  assert.equal(rep.wldOverall.wins, 1);
  assert.equal(rep.wldOverall.losses, 1);
  assert.equal(rep.wldOverall.draws, 1);
  assert.equal(rep.wldByColor.white.wins, 1);
  assert.equal(rep.wldByColor.white.winPct, 100);
  assert.equal(rep.wldByColor.black.draws, 1);
  assert.equal(rep.wldByColor.black.losses, 1);
  assert.equal(rep.wldByColor.black.scorePct, 25);

  assert.equal(rep.wldByTournament.length, 2);
  const spring = rep.wldByTournament.find((t) => t.tournament === "Spring Open");
  assert.ok(spring);
  assert.equal(spring.gamesCount, 2);
  assert.equal(spring.wins, 1);
  assert.equal(spring.draws, 1);
  assert.equal(spring.scorePct, 75);

  assert.equal(rep.openingGameRows.length, 3);
  assert.equal(rep.openingGameRows[0].opponentName, "Alice");
  assert.equal(rep.openingGameRows[0].resultDisplay, "Win (1-0)");
  assert.equal(rep.openingGameRows[1].opponentName, "Bob");
  assert.equal(rep.openingGameRows[1].resultDisplay, "Draw (½-½)");
  assert.equal(rep.openingGameRows[2].opponentName, "Charlie");
  assert.equal(rep.openingGameRows[2].resultDisplay, "Loss (1-0)");

  const sumOpeningErrors = rep.openingGameRows.reduce((s, r) => s + r.openingErrors.majorTotal, 0);
  const sumGameErrors = rep.openingGameRows.reduce((s, r) => s + r.gameErrors.majorTotal, 0);
  assert.equal(
    sumOpeningErrors,
    rep.phaseBreakdown.opening.counts.mistake + rep.phaseBreakdown.opening.counts.blunder
  );
  assert.equal(
    sumGameErrors,
    rep.classificationCounts.mistake + rep.classificationCounts.blunder
  );
  // Repeating players excludes 1-game opponents like Alice, Bob, Charlie
  assert.deepEqual(
    rep.detectedRepeatingPlayers.map((p) => p.name),
    ["Sam"]
  );
});

test("buildTrainingStudyPgn generates round-trip multi-chapter sparring study and fix resources", () => {
  const neutral = { depth: 12, scoreType: "cp", scoreValue: 20, bestMoveUci: "e2e4", pv: [] };
  const g1Parsed = parseGamePgn('[Event "Event 1"]\n[White "Sam"]\n[Black "David Rabeshkov"]\n[Opening "Caro-Kann Defense"]\n[Result "0-1"]\n\n1. e4 c6 2. d4 d5 3. Nc3 dxe4 *');
  const g1Moves = g1Parsed.plies.map((p, idx) =>
    idx === 4
      ? {
          ...p,
          evalBeforeWhite: neutral,
          evalAfterWhite: { depth: 12, scoreType: "cp", scoreValue: -160, bestMoveUci: "e4d5", pv: ["e4d5", "c6d5"] },
          bestMoveUci: "e4d5",
          bestMoveSan: "exd5",
          bestPv: ["e4d5", "c6d5"],
          bestPvSteps: [
            { uci: "e4d5", san: "exd5", fenAfter: "" },
            { uci: "c6d5", san: "cxd5", fenAfter: "" },
          ],
          winPctBefore: 54,
          winPctAfter: 34,
          winLoss: 20,
          cpLoss: 180,
          classification: "blunder",
          inBook: false,
          bookDeviation: null,
          theoryComment: null,
        }
      : {
          ...p,
          evalBeforeWhite: neutral,
          evalAfterWhite: neutral,
          bestMoveUci: p.uci,
          bestMoveSan: p.san,
          bestPv: [],
          bestPvSteps: [],
          winPctBefore: 52,
          winPctAfter: 52,
          winLoss: 0,
          cpLoss: 0,
          classification: "best",
          inBook: true,
          bookDeviation: null,
          theoryComment: null,
        }
  );

  const records = [
    { index: 0, title: "Sam vs David Rabeshkov", pgn: "", headers: g1Parsed.headers, summary: summarizeAnalyzedGame(g1Moves), moves: g1Moves },
  ];
  const report = summarizeStudyAnalysis(records, { type: "color", color: "w" });
  assert.equal(report.trainingOpportunities.length, 1);
  assert.ok(report.trainingOpportunities[0].howToFix.length >= 2);
  assert.ok(report.trainingOpportunities[0].resources.some((r) => r.url.includes("lichess.org")));
  assert.ok(report.trainingOpportunities[0].resources.some((r) => r.url.includes("chess.com")));

  const study = buildTrainingStudyPgn(records, { type: "color", color: "w" }, 3);
  assert.equal(study.chaptersCount, 1);
  assert.equal(study.gamesCovered, 1);
  assert.equal(study.chapterSummaries[0].opponentName, "David Rabeshkov");
  assert.ok(study.chapterSummaries[0].chapterTitle.includes("G1 vs David Rabeshkov"));
  assert.ok(study.pgn.includes('[StudyName "ChessOpreps Sparring Study"]'));
  assert.ok(study.pgn.includes('[SetUp "1"]'));
  // Ensure the sparring chapter highlights the mistake and does NOT reveal the solution move
  assert.ok(!study.pgn.includes("exd5"));
  assert.ok(study.pgn.includes("Nc3 $4"));

  // Round-trip parse generated Study PGN cleanly
  const reparsed = parseMultiGamePgn(study.pgn);
  assert.equal(reparsed.games.length, 1);
  assert.equal(reparsed.skipped.length, 0);
  assert.equal(reparsed.games[0].parsed.plies[0].san, "Nc3");

  // Verify Markdown export includes openings, opponent, blunder counts, patterns, fixes & sparring chapters
  const mdOut = buildAnalysisMarkdownReport(report, records, study, { type: "color", color: "w" });
  assert.ok(mdOut.filename.endsWith(".md"));
  assert.ok(mdOut.markdown.includes("# ChessOpreps Game Analysis Report"));
  assert.ok(mdOut.markdown.includes("## Win / Loss / Draw Summary"));
  assert.ok(mdOut.markdown.includes("## Opening Performance Across PGN"));
  assert.ok(mdOut.markdown.includes("David Rabeshkov"));
  assert.ok(mdOut.markdown.includes("1 blunder"));
  assert.ok(mdOut.markdown.includes("## Phase Analysis (Opening · Middlegame · Endgame)"));
  assert.ok(mdOut.markdown.includes("## Training Opportunities & How to Fix"));
  assert.ok(mdOut.markdown.includes("## Generated Sparring Study Chapters (No-Spoiler)"));
});

test("summarizeStudyAnalysis aligns color focus and excludes non-matching player games", () => {
  const neutral = { depth: 10, scoreType: "cp", scoreValue: 20, bestMoveUci: "e2e4", pv: [] };
  const makeRecord = (index, white, black, result) => {
    const pgn = `[Event "Test Cup"]\n[White "${white}"]\n[Black "${black}"]\n[Opening "French Defense"]\n[Result "${result}"]\n\n1. e4 e6 2. d4 d5 *`;
    const parsed = parseGamePgn(pgn);
    return {
      index,
      title: `Game ${index}`,
      headers: parsed.headers,
      moves: parsed.plies.map((p) => ({
        ...p,
        evalBeforeWhite: neutral,
        evalAfterWhite: neutral,
        bestMoveUci: p.uci,
        bestMoveSan: p.san,
        bestPv: [p.uci],
        bestPvSteps: [],
        cpLoss: 0,
        winPctBefore: 52,
        winPctAfter: 52,
        winLoss: 0,
        classification: "best",
        bookDeviation: null,
      })),
    };
  };

  // Dominant player "Sam" repeats twice; "Other1 vs Other2" is a 3rd game
  const records = [
    makeRecord(0, "Sam", "OppA", "1-0"),
    makeRecord(1, "OppB", "Sam", "0-1"),
    makeRecord(2, "Other1", "Other2", "1-0"),
  ];

  // Focus on Black across all games should count Black outcomes even when dominant player Sam played White in game 0
  const blackFocus = summarizeStudyAnalysis(records, { type: "color", color: "b" });
  assert.equal(blackFocus.openingGameRows.length, 3);
  assert.equal(blackFocus.openingGameRows[0].playerSide, "b");
  assert.equal(blackFocus.openingGameRows[0].outcome, "loss");
  assert.equal(blackFocus.openingGameRows[1].outcome, "win");

  // Focus on player "Sam" should exclude game 2 where Sam did not play
  const samFocus = summarizeStudyAnalysis(records, { type: "player", name: "Sam" });
  assert.equal(samFocus.openingGameRows.length, 2);
  assert.equal(samFocus.wldOverall.wins, 2);
  assert.equal(samFocus.wldOverall.losses, 0);

  // Focus "both" with dominantPlayer "Sam" should also exclude unrelated game 2 from Sam's W/L/D
  const bothFocus = summarizeStudyAnalysis(records, { type: "both" });
  assert.equal(bothFocus.dominantPlayer, "Sam");
  assert.equal(bothFocus.openingGameRows.length, 2);
  assert.equal(bothFocus.wldOverall.wins, 2);
  assert.equal(bothFocus.wldOverall.losses, 0);
});

test("splitPgnGames preserves all games even when an earlier game has an unclosed paren or brace", () => {
  const mixedPgn = [
    '[Event "Lichess Game 1"]',
    '[White "Sam"]',
    '[Black "OppA"]',
    '[Result "1-0"]',
    "",
    "1. e4 { unclosed comment ( 2. d4 } 1... e5 2. Nf3 1-0",
    "",
    '[Event "Live Chess"]',
    '[Site "Chess.com"]',
    '[White "OppB"]',
    '[Black "Sam"]',
    '[Result "0-1"]',
    "",
    "1. d4 d5 2. c4 e6 0-1",
  ].join("\n");

  const chunks = splitPgnGames(mixedPgn);
  assert.equal(chunks.length, 2);
  const parsed = parseMultiGamePgn(mixedPgn);
  assert.equal(parsed.games.length, 2);
  assert.equal(parsed.games[0].parsed.headers.White, "Sam");
  assert.equal(parsed.games[1].parsed.headers.Black, "Sam");
});

test("splitPgnGames handles CR-only line endings and inline [Event] after result token", () => {
  const crOnly = '[Event "G1"]\r[Result "1-0"]\r\r1. e4 e5 1-0 [Event "G2"]\r[Result "0-1"]\r\r1. d4 d5 0-1';
  const chunks = splitPgnGames(crOnly);
  assert.equal(chunks.length, 2);
  const parsed = parseMultiGamePgn(crOnly);
  assert.equal(parsed.games.length, 2);
});

test("parseMultiGamePgn parses chapters with spaced result markers like 1/2 - 1/2", () => {
  const study = [
    '[Event "Study"]',
    '[ChapterName "Game 1"]',
    '[Result "0-1"]',
    "",
    "1. e4 e5 2. f4 Bc5 0-1",
    "",
    '[Event "Study"]',
    '[ChapterName "Game 2"]',
    '[Result "1/2-1/2"]',
    "",
    "1. e4 d5 2. d4 dxe4 1/2-1/2",
    "",
    '[Event "Study"]',
    '[ChapterName "Game 3 Vs Tony Chen"]',
    '[Result "1/2 - 1/2"]',
    "",
    "1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 1/2 - 1/2",
  ].join("\n");

  const parsed = parseMultiGamePgn(study);
  assert.equal(parsed.skipped.length, 0);
  assert.equal(parsed.games.length, 3);
  assert.equal(parsed.games[2].title, "Game 3 Vs Tony Chen");
  assert.equal(parsed.games[2].parsed.headers.Result, "1/2-1/2");
  assert.equal(parsed.games[2].parsed.plies.length, 6);
});

test("buildExecutiveSummary aggregates findings across games and deduplicates resources", () => {
  const sampleGame = parseGamePgn(
    '[Event "Study"]\n[White "Sam"]\n[Black "Opp"]\n[Result "1-0"]\n[ECO "C50"]\n[Opening "Italian Game"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0'
  );
  const moves = sampleGame.plies.map((p, i) => ({
    ...p,
    evalBeforeWhite: { cp: 30, mate: null, depth: 12, bestMove: p.uci, pv: [p.uci] },
    evalAfterWhite: { cp: i === 2 ? -220 : 30, mate: null, depth: 12, bestMove: p.uci, pv: [p.uci] },
    bestMoveUci: p.uci,
    bestMoveSan: p.san,
    bestPv: [p.uci],
    bestPvSteps: [],
    winPctBefore: 55,
    winPctAfter: i === 2 ? 25 : 55,
    winLoss: i === 2 ? 30 : 0,
    cpLoss: i === 2 ? 250 : 0,
    classification: i === 2 ? "blunder" : "best",
    inBook: false,
    bookDeviation: null,
    theoryComment: null,
  }));
  const record = {
    index: 0,
    title: "Sam vs Opp",
    pgn: "",
    headers: sampleGame.headers,
    summary: summarizeAnalyzedGame(moves),
    moves,
  };
  const report = summarizeStudyAnalysis([record], { type: "both" });
  const exec = buildExecutiveSummary(report);
  assert.ok(exec.headline.includes("1 game"));
  assert.ok(exec.keyFindings.length >= 2);
  assert.ok(exec.priorityIssues.some((line) => line.includes("G1") && line.includes("2.Nf3")));
  assert.equal(exec.gameFindings.length, 1);
  assert.ok(exec.resources.length >= 1);

  const md = buildAnalysisMarkdownReport(report, [record]);
  assert.ok(md.markdown.includes("## Executive Summary"));
  assert.ok(md.markdown.includes("### Resources to Fix the Issues"));
});
