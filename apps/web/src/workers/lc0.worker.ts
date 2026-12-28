/// <reference lib="webworker" />

import { Chess } from "chess.js";
import { fetchWithEngineCache } from "@/lib/engineCache";
import { lc0QToCp } from "@/lib/engines";
import { encodePositionForLc0, pickTopLc0Moves } from "@/lib/lc0Encoder";

interface Lc0WorkerMessage {
  type: "init" | "loadBuffer" | "analyze" | "stop";
  fen?: string;
  depth?: number;
  buffer?: ArrayBuffer;
  label?: string;
}

interface OrtLikeSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>;
}

interface OrtLikeModule {
  env?: {
    wasm?: {
      wasmPaths?: string;
      numThreads?: number;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
  InferenceSession: {
    create(
      buffer: ArrayBuffer | Uint8Array,
      options?: Record<string, unknown>
    ): Promise<OrtLikeSession>;
  };
}

let session: OrtLikeSession | null = null;
let ortModule: OrtLikeModule | null = null;
let modelReady = false;
let cancelled = false;

async function ensureOrt(): Promise<OrtLikeModule> {
  if (ortModule) return ortModule;
  const ortImport = await import("onnxruntime-web/wasm");
  ortModule = ortImport as unknown as OrtLikeModule;
  if (ortModule.env?.wasm) {
    ortModule.env.wasm.wasmPaths = "/engines/ort/";
    ortModule.env.wasm.numThreads = 1;
  }
  return ortModule;
}

async function createSessionFromBuffer(buffer: ArrayBuffer, label?: string): Promise<void> {
  self.postMessage({
    type: "status",
    status: "loading",
    message: label ? `Loading ${label}...` : "Loading Leela Chess Zero ONNX model...",
  });
  const ort = await ensureOrt();
  session = await ort.InferenceSession.create(new Uint8Array(buffer), {
    executionProviders: ["wasm"],
  });
  modelReady = true;
  self.postMessage({
    type: "status",
    status: "ready",
    message: label ? `Lc0 ready (${label})` : "Lc0 ready",
  });
}

async function initLc0(): Promise<void> {
  self.postMessage({
    type: "status",
    status: "loading",
    message: "Checking for Leela Chess Zero ONNX weights...",
  });

  try {
    const candidates = [
      "/engines/lc0.onnx",
      "/engines/lc0-t10.onnx",
      "/engines/t1-256x10-distilled-swa-2432500.onnx",
    ];
    let modelUrl: string | null = null;
    for (const candidate of candidates) {
      const check = await fetch(candidate, { method: "HEAD", cache: "no-cache" });
      if (check.ok) {
        modelUrl = candidate;
        break;
      }
    }
    if (!modelUrl) {
      self.postMessage({
        type: "status",
        status: "missing",
        message: "Load an Lc0 .onnx network file (or place lc0.onnx in apps/web/public/engines/)",
      });
      return;
    }

    const buffer = await fetchWithEngineCache(modelUrl);
    await createSessionFromBuffer(buffer, modelUrl.split("/").pop());
  } catch (err) {
    self.postMessage({
      type: "status",
      status: "error",
      message: err instanceof Error ? err.message : "Failed to initialize Leela Chess Zero",
    });
  }
}

async function runLc0Eval(
  fen: string
): Promise<{ bestMoveUci: string | null; cp: number; pv: string[] }> {
  if (!session || !ortModule) {
    return { bestMoveUci: null, cp: 0, pv: [] };
  }
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true }).map((m) => ({
    uci: `${m.from}${m.to}${m.promotion ?? ""}`,
    san: m.san,
  }));
  if (legalMoves.length === 0) {
    const isMate = chess.isCheckmate();
    return { bestMoveUci: null, cp: isMate ? -30000 : 0, pv: [] };
  }

  const { planes, mirrored } = encodePositionForLc0(fen);
  const inputName = session.inputNames[0] ?? "/input/planes";
  const feeds: Record<string, unknown> = {
    [inputName]: new ortModule.Tensor("float32", planes, [1, 112, 8, 8]),
  };
  const outputs = await session.run(feeds);

  // Locate policy head (~1858 outputs) and value/WDL head (1 or 3 outputs)
  let policy: Float32Array | null = null;
  let valueData: Float32Array | null = null;
  for (const name of session.outputNames) {
    const out = outputs[name]?.data;
    if (!out) continue;
    const lower = name.toLowerCase();
    if (!policy && (lower.includes("policy") || out.length >= 1800)) {
      policy = out;
    } else if (!valueData && (lower.includes("wdl") || lower.includes("value") || out.length <= 3)) {
      valueData = out;
    }
  }

  let q = 0;
  if (valueData && valueData.length >= 3) {
    // WDL head: [win, draw, loss] (probabilities or logits)
    const sum = valueData[0] + valueData[1] + valueData[2];
    const isProb = sum > 0.98 && sum < 1.02 && valueData[0] >= 0 && valueData[2] >= 0;
    if (isProb) {
      q = valueData[0] - valueData[2];
    } else {
      const m = Math.max(valueData[0], valueData[1], valueData[2]);
      const ew = Math.exp(valueData[0] - m);
      const ed = Math.exp(valueData[1] - m);
      const el = Math.exp(valueData[2] - m);
      q = (ew - el) / (ew + ed + el || 1);
    }
  } else if (valueData && valueData.length > 0) {
    q = Math.tanh(valueData[0]);
  }

  const topMoves = policy ? pickTopLc0Moves(policy, legalMoves, mirrored, 3) : [];
  const bestMoveUci = topMoves[0]?.uci ?? legalMoves[0]?.uci ?? null;
  const cp = lc0QToCp(q);
  return {
    bestMoveUci,
    cp,
    pv: bestMoveUci ? [bestMoveUci] : [],
  };
}

async function analyzeWithLc0(fen: string): Promise<void> {
  if (!modelReady || !session || !ortModule) return;
  cancelled = false;
  try {
    const res = await runLc0Eval(fen);
    if (cancelled) return;

    // Build a short 3-ply greedy neural rollout PV so the user sees Lc0's continuation
    const pv: string[] = [];
    if (res.bestMoveUci) {
      const rollout = new Chess(fen);
      let nextUci: string | null = res.bestMoveUci;
      for (let step = 0; step < 3 && nextUci && !cancelled; step += 1) {
        try {
          const mv = rollout.move({
            from: nextUci.slice(0, 2),
            to: nextUci.slice(2, 4),
            promotion: nextUci.length > 4 ? nextUci[4] : undefined,
          });
          if (!mv) break;
          pv.push(nextUci);
          if (step < 2 && !rollout.isGameOver()) {
            const follow = await runLc0Eval(rollout.fen());
            nextUci = follow.bestMoveUci;
          } else {
            nextUci = null;
          }
        } catch {
          break;
        }
      }
    }
    if (cancelled) return;

    const payload = {
      fen,
      depth: 1,
      scoreType: "cp" as const,
      scoreValue: res.cp,
      bestMoveUci: res.bestMoveUci,
      pv: pv.length > 0 ? pv : res.pv,
    };
    self.postMessage({ type: "eval", ...payload });
    self.postMessage({ type: "bestmove", ...payload });
  } catch (err) {
    self.postMessage({
      type: "status",
      status: "error",
      message: err instanceof Error ? err.message : "Lc0 inference failed",
    });
  }
}

self.onmessage = async (event: MessageEvent<Lc0WorkerMessage>) => {
  const msg = event.data;
  if (msg.type === "init") {
    await initLc0();
    return;
  }
  if (msg.type === "loadBuffer" && msg.buffer) {
    try {
      await createSessionFromBuffer(msg.buffer, msg.label);
    } catch (err) {
      self.postMessage({
        type: "status",
        status: "error",
        message: err instanceof Error ? err.message : "Could not load Lc0 ONNX file",
      });
    }
    return;
  }
  if (msg.type === "stop") {
    cancelled = true;
    return;
  }
  if (msg.type === "analyze" && msg.fen) {
    await analyzeWithLc0(msg.fen);
  }
};
