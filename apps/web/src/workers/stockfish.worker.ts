/// <reference lib="webworker" />

interface AnalyzeMsg {
  type: "init" | "analyze" | "stop";
  fen?: string;
  depth?: number;
}

let engineWorker: Worker | null = null;
let ready = false;
let pendingBestmoves = 0;
let ignoreNextBestmove = 0;
let currentFen: string | null = null;
let currentDepth = 0;
let currentScoreType: "cp" | "mate" = "cp";
let currentScoreValue = 0;
let currentPv: string[] = [];
let hasScoreForCurrentSearch = false;

function parseUciInfo(line: string): void {
  const depthMatch = line.match(/\bdepth (\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const pvMatch = line.match(/\bpv (.+)$/);

  if (depthMatch) {
    const nextDepth = Number(depthMatch[1]);
    if (nextDepth !== currentDepth) {
      currentDepth = nextDepth;
      currentPv = [];
    }
  }
  if (cpMatch) {
    currentScoreType = "cp";
    currentScoreValue = Number(cpMatch[1]);
    hasScoreForCurrentSearch = true;
  } else if (mateMatch) {
    currentScoreType = "mate";
    currentScoreValue = Number(mateMatch[1]);
    hasScoreForCurrentSearch = true;
  }
  if (pvMatch) {
    currentPv = pvMatch[1].trim().split(/\s+/).slice(0, 6);
  }
}

async function initStockfish(): Promise<void> {
  if (engineWorker && ready) {
    self.postMessage({ type: "status", status: "ready" });
    return;
  }
  if (engineWorker) {
    engineWorker.terminate();
    engineWorker = null;
  }
  self.postMessage({ type: "status", status: "loading" });

  try {
    const check = await fetch("/engines/stockfish-19.js", { method: "HEAD" });
    if (!check.ok) {
      self.postMessage({
        type: "status",
        status: "missing",
        message: "Place stockfish-19.js + stockfish-19.wasm in apps/web/public/engines/ (run npm postinstall)",
      });
      return;
    }

    engineWorker = new Worker("/engines/stockfish-19.js");
    engineWorker.onmessage = (event: MessageEvent<string>) => {
      const line = String(event.data ?? "").trim();
      if (line === "uciok" || line === "readyok") {
        if (!ready) {
          ready = true;
          self.postMessage({ type: "status", status: "ready" });
        }
        return;
      }
      if (line.startsWith("info ") && line.includes("score ")) {
        if (ignoreNextBestmove > 0) return;
        parseUciInfo(line);
        self.postMessage({
          type: "eval",
          fen: currentFen,
          depth: currentDepth,
          scoreType: currentScoreType,
          scoreValue: currentScoreValue,
          bestMoveUci: currentPv[0] ?? null,
          pv: currentPv,
        });
      } else if (line.startsWith("bestmove ")) {
        pendingBestmoves = Math.max(0, pendingBestmoves - 1);
        if (ignoreNextBestmove > 0) {
          ignoreNextBestmove -= 1;
          return;
        }
        const rawBest = line.split(/\s+/)[1];
        const bestMoveUci = rawBest && rawBest !== "(none)" ? rawBest : null;
        self.postMessage({
          type: "bestmove",
          fen: currentFen,
          depth: currentDepth,
          scoreType: hasScoreForCurrentSearch ? currentScoreType : "cp",
          scoreValue: hasScoreForCurrentSearch ? currentScoreValue : 0,
          bestMoveUci,
          pv: currentPv,
        });
      }
    };
    engineWorker.onerror = (err) => {
      self.postMessage({
        type: "status",
        status: "error",
        message: err.message || "Stockfish worker failed",
      });
    };

    engineWorker.postMessage("uci");
    engineWorker.postMessage("isready");
  } catch (err) {
    self.postMessage({
      type: "status",
      status: "error",
      message: err instanceof Error ? err.message : "Failed to initialize Stockfish",
    });
  }
}

self.onmessage = async (event: MessageEvent<AnalyzeMsg>) => {
  const msg = event.data;
  if (msg.type === "init") {
    await initStockfish();
    return;
  }
  if (msg.type === "stop" && engineWorker) {
    if (pendingBestmoves > ignoreNextBestmove) {
      ignoreNextBestmove = pendingBestmoves;
      engineWorker.postMessage("stop");
    }
    return;
  }
  if (msg.type === "analyze" && msg.fen && engineWorker && ready) {
    if (pendingBestmoves > ignoreNextBestmove) {
      ignoreNextBestmove = pendingBestmoves;
      engineWorker.postMessage("stop");
    }
    currentFen = msg.fen;
    currentDepth = 0;
    currentScoreType = "cp";
    currentScoreValue = 0;
    currentPv = [];
    hasScoreForCurrentSearch = false;
    pendingBestmoves += 1;
    engineWorker.postMessage(`position fen ${msg.fen}`);
    engineWorker.postMessage(`go depth ${msg.depth ?? 14}`);
  }
};
