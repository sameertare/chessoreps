/// <reference lib="webworker" />

interface AnalyzeMsg {
  type: "init" | "analyze" | "stop";
  fen?: string;
  depth?: number;
}

let engineWorker: Worker | null = null;
let ready = false;
let currentDepth = 0;
let currentScoreType: "cp" | "mate" = "cp";
let currentScoreValue = 0;
let currentPv: string[] = [];

function parseUciInfo(line: string): void {
  const depthMatch = line.match(/\bdepth (\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const pvMatch = line.match(/\bpv (.+)$/);

  if (depthMatch) currentDepth = Number(depthMatch[1]);
  if (cpMatch) {
    currentScoreType = "cp";
    currentScoreValue = Number(cpMatch[1]);
  } else if (mateMatch) {
    currentScoreType = "mate";
    currentScoreValue = Number(mateMatch[1]);
  }
  if (pvMatch) {
    currentPv = pvMatch[1].trim().split(/\s+/).slice(0, 6);
  }
}

async function initStockfish(): Promise<void> {
  self.postMessage({ type: "status", status: "loading" });

  try {
    const check = await fetch("/engines/stockfish-19-lite-single.js", { method: "HEAD" });
    if (!check.ok) {
      self.postMessage({
        type: "status",
        status: "missing",
        message: "Place stockfish-19-lite-single.js + .wasm in apps/web/public/engines/",
      });
      return;
    }

    engineWorker = new Worker("/engines/stockfish-19-lite-single.js");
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
        parseUciInfo(line);
        self.postMessage({
          type: "eval",
          depth: currentDepth,
          scoreType: currentScoreType,
          scoreValue: currentScoreValue,
          bestMoveUci: currentPv[0] ?? null,
          pv: currentPv,
        });
      } else if (line.startsWith("bestmove ")) {
        const bestMoveUci = line.split(/\s+/)[1] ?? null;
        self.postMessage({
          type: "bestmove",
          depth: currentDepth,
          scoreType: currentScoreType,
          scoreValue: currentScoreValue,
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
    engineWorker.postMessage("stop");
    return;
  }
  if (msg.type === "analyze" && msg.fen && engineWorker && ready) {
    currentDepth = 0;
    currentPv = [];
    engineWorker.postMessage("stop");
    engineWorker.postMessage(`position fen ${msg.fen}`);
    engineWorker.postMessage(`go depth ${msg.depth ?? 14}`);
  }
};
