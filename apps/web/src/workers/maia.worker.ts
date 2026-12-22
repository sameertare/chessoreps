/// <reference lib="webworker" />

import {
  eloToBucketIndex,
  encodePositionForMaia,
  mirrorUci,
  softmaxLegalLogits,
  type MaiaEloBucket,
} from "@/lib/chessTensor";
import { fetchWithEngineCache } from "@/lib/engineCache";
import { MAIA_MOVE_INDEX, MAIA_NUM_MOVES } from "@/lib/maiaVocab";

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
  env?: {
    wasm?: {
      wasmPaths?: string;
      numThreads?: number;
    };
  };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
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

async function initMaia(): Promise<void> {
  self.postMessage({
    type: "status",
    status: "loading",
    message: "Loading Maia-2 ONNX model...",
  });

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

    const ortImport = await import("onnxruntime-web/wasm");
    ortModule = ortImport as unknown as OrtLikeModule;
    if (ortModule.env?.wasm) {
      ortModule.env.wasm.wasmPaths = "/engines/ort/";
      ortModule.env.wasm.numThreads = 1;
    }

    const modelBuffer = await fetchWithEngineCache(modelUrl);
    session = await ortModule.InferenceSession.create(new Uint8Array(modelBuffer), {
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
    const { planes, mirrored } = encodePositionForMaia(fen);
    const eloIndex = BigInt(eloToBucketIndex(elo));
    const feeds: Record<string, unknown> = {
      boards: new ortModule.Tensor("float32", planes, [1, 18, 8, 8]),
    };
    if (session.inputNames.includes("elo_self")) {
      feeds.elo_self = new ortModule.Tensor("int64", new BigInt64Array([eloIndex]), [1]);
    }
    if (session.inputNames.includes("elo_oppo")) {
      feeds.elo_oppo = new ortModule.Tensor("int64", new BigInt64Array([eloIndex]), [1]);
    }

    const outputs = await session.run(feeds);
    const moveKey = outputs.logits_move ? "logits_move" : session.outputNames[0];
    const policy = outputs[moveKey]?.data;
    if (!policy || policy.length < MAIA_NUM_MOVES) return;

    const scored: Array<{ uci: string; san: string; logit: number }> = [];
    for (const move of legalMoves) {
      const lookupUci = mirrored ? mirrorUci(move.uci) : move.uci;
      const idx = MAIA_MOVE_INDEX.get(lookupUci);
      if (idx !== undefined) {
        scored.push({
          uci: move.uci,
          san: move.san,
          logit: policy[idx] ?? -1e9,
        });
      }
    }

    const predictions = softmaxLegalLogits(scored).slice(0, 5);

    const valueOut = outputs.logits_value?.data;
    let sideToMoveWinProb: number | undefined;
    if (valueOut && valueOut.length > 0) {
      sideToMoveWinProb = Math.min(1, Math.max(0, valueOut[0] / 2 + 0.5));
    }

    self.postMessage({
      type: "predictions",
      fen,
      elo,
      predictions,
      sideToMoveWinProb,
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
