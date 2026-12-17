/// <reference lib="webworker" />

import {
  eloToBucketIndex,
  encodeFenToMaiaTensor,
  softmaxLegalLogits,
  type MaiaEloBucket,
} from "@/lib/chessTensor";
import { fetchWithEngineCache } from "@/lib/engineCache";

interface MaiaWorkerMessage {
  type: "init" | "analyze";
  fen?: string;
  elo?: MaiaEloBucket;
  legalMoves?: Array<{ uci: string; san: string }>;
}

interface OrtLikeSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>;
}

interface OrtLikeModule {
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
  InferenceSession: {
    create(buffer: ArrayBuffer, options?: Record<string, unknown>): Promise<OrtLikeSession>;
  };
}

let session: OrtLikeSession | null = null;
let ortModule: OrtLikeModule | null = null;
let modelReady = false;

async function initMaia(): Promise<void> {
  self.postMessage({ type: "status", status: "loading" });

  try {
    const candidates = [
      "/engines/maia2-rapid.fp16.onnx",
      "/engines/maia2_int8.onnx",
    ];
    let modelUrl: string | null = null;
    for (const candidate of candidates) {
      const check = await fetch(candidate, { method: "HEAD" });
      if (check.ok) {
        modelUrl = candidate;
        break;
      }
    }
    if (!modelUrl) {
      self.postMessage({
        type: "status",
        status: "missing",
        message: "Download maia2-rapid.fp16.onnx into apps/web/public/engines/",
      });
      return;
    }

    const ortImport = await import("onnxruntime-web");
    ortModule = ortImport as unknown as OrtLikeModule;

    const modelBuffer = await fetchWithEngineCache(modelUrl);
    session = await ortModule.InferenceSession.create(modelBuffer, {
      executionProviders: ["wasm"],
    });
    modelReady = true;
    self.postMessage({ type: "status", status: "ready" });
  } catch (err) {
    self.postMessage({
      type: "status",
      status: "error",
      message: err instanceof Error ? err.message : "Failed to initialize Maia-2 ONNX session",
    });
  }
}

async function analyzePosition(
  fen: string,
  elo: MaiaEloBucket,
  legalMoves: Array<{ uci: string; san: string }>
): Promise<void> {
  if (!modelReady || !session || !ortModule) return;

  try {
    const boardData = encodeFenToMaiaTensor(fen);
    const eloIndex = BigInt(eloToBucketIndex(elo));
    const feeds: Record<string, unknown> = {
      boards: new ortModule.Tensor("float32", boardData, [1, 18, 8, 8]),
    };
    if (session.inputNames.includes("elo_self")) {
      feeds.elo_self = new ortModule.Tensor("int64", new BigInt64Array([eloIndex]), [1]);
    }
    if (session.inputNames.includes("elo_oppo")) {
      feeds.elo_oppo = new ortModule.Tensor("int64", new BigInt64Array([eloIndex]), [1]);
    }

    const outputs = await session.run(feeds);
    const firstKey = session.outputNames[0];
    const policy = outputs[firstKey]?.data;
    if (!policy) return;

    // Map policy logits over legal moves (index alignment depends on exported model vocab)
    const scored = legalMoves.map((move, idx) => ({
      uci: move.uci,
      san: move.san,
      logit: policy[idx] ?? 0,
    }));

    const predictions = softmaxLegalLogits(scored).slice(0, 5);
    self.postMessage({
      type: "predictions",
      elo,
      predictions,
    });
  } catch (err) {
    self.postMessage({
      type: "status",
      status: "error",
      message: err instanceof Error ? err.message : "Maia-2 inference failed",
    });
  }
}

self.onmessage = async (event: MessageEvent<MaiaWorkerMessage>) => {
  const msg = event.data;
  if (msg.type === "init") {
    await initMaia();
    return;
  }
  if (msg.type === "analyze" && msg.fen && msg.elo && msg.legalMoves) {
    await analyzePosition(msg.fen, msg.elo, msg.legalMoves);
  }
};
