import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const MODEL_PATH = path.join(
  REPO_ROOT,
  "apps",
  "web",
  "public",
  "engines",
  "maia2-rapid.fp16.onnx"
);
const ORT_BUNDLE_PATH = path.join(
  REPO_ROOT,
  "apps",
  "web",
  "node_modules",
  "onnxruntime-web",
  "dist",
  "ort.wasm.bundle.min.mjs"
);

const TRUNK_OUTPUT_NAME = "/inner/last_ln/LayerNormalization_output_0";
const TRUNK_DIM = 1024;
const BOARD_TENSOR_SIZE = 18 * 8 * 8;
const PIECE_CHANNEL = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };

function encodeVarint(v) {
  const out = [];
  while (true) {
    const b = v & 0x7f;
    v >>>= 7;
    if (v) out.push(b | 0x80);
    else {
      out.push(b);
      break;
    }
  }
  return Buffer.from(out);
}

function readVarint(buf, pos) {
  let val = 0;
  let shift = 0;
  while (true) {
    const b = buf[pos++];
    val |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return [val, pos];
    shift += 7;
  }
}

function pbField(fn, bytes) {
  return Buffer.concat([encodeVarint((fn << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function patchMaiaModelWithTrunkOutput(raw) {
  const tensorName = Buffer.from(TRUNK_OUTPUT_NAME);
  const dim0 = pbField(2, Buffer.from("batch"));
  const dim1 = Buffer.concat([encodeVarint((1 << 3) | 0), encodeVarint(TRUNK_DIM)]);
  const shape = Buffer.concat([pbField(1, dim0), pbField(1, dim1)]);
  const tensorType = Buffer.concat([Buffer.from([0x08, 0x01]), pbField(2, shape)]);
  const typeProto = pbField(1, tensorType);
  const valueInfo = Buffer.concat([pbField(1, tensorName), pbField(2, typeProto)]);
  const outputField = pbField(12, valueInfo);

  let pos = 0;
  const parts = [];
  while (pos < raw.length) {
    const start = pos;
    const [key, p1] = readVarint(raw, pos);
    pos = p1;
    const fn = key >>> 3;
    const wt = key & 7;
    if (wt === 0) {
      const [, p2] = readVarint(raw, pos);
      pos = p2;
      parts.push(raw.subarray(start, pos));
    } else if (wt === 1) {
      pos += 8;
      parts.push(raw.subarray(start, pos));
    } else if (wt === 5) {
      pos += 4;
      parts.push(raw.subarray(start, pos));
    } else if (wt === 2) {
      const [ln, p2] = readVarint(raw, pos);
      const body = raw.subarray(p2, p2 + ln);
      pos = p2 + ln;
      parts.push(fn === 7 ? pbField(7, Buffer.concat([body, outputField])) : raw.subarray(start, pos));
    } else {
      throw new Error(`Unexpected protobuf wire type ${wt}`);
    }
  }
  return Buffer.concat(parts);
}

function cleanCastlingFen(fen) {
  const fields = fen.trim().split(/\s+/);
  const placement = fields[0] ?? "";
  const castling = fields[2];
  if (!castling || castling === "-" || !/^[KQkq]+$/.test(castling)) {
    return fields.join(" ");
  }

  const rows = placement.split("/");
  const at = (rank, file) => {
    const row = rows[7 - rank];
    if (!row) return null;
    let f = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") {
        f += Number(ch);
      } else {
        if (f === file) return ch;
        f += 1;
      }
      if (f > file) return null;
    }
    return null;
  };

  let cleaned = "";
  if (castling.includes("K") && at(0, 4) === "K" && at(0, 7) === "R") cleaned += "K";
  if (castling.includes("Q") && at(0, 4) === "K" && at(0, 0) === "R") cleaned += "Q";
  if (castling.includes("k") && at(7, 4) === "k" && at(7, 7) === "r") cleaned += "k";
  if (castling.includes("q") && at(7, 4) === "k" && at(7, 0) === "r") cleaned += "q";

  fields[2] = cleaned || "-";
  return fields.join(" ");
}

function encodePositionPlanes(rawFen) {
  const fen = cleanCastlingFen(rawFen);
  const parts = fen.split(/\s+/);
  const placement = parts[0] ?? "";
  const isBlack = (parts[1] ?? "w") === "b";
  const castling = parts[2] ?? "-";
  const ep = parts[3] ?? "-";

  const planes = new Float32Array(BOARD_TENSOR_SIZE);
  const rows = placement.split("/");

  for (let fenRow = 0; fenRow < 8; fenRow++) {
    const rowStr = rows[fenRow] ?? "";
    const boardRank = 7 - fenRow;
    let file = 0;
    for (const ch of rowStr) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
        continue;
      }
      const lower = ch.toLowerCase();
      const base = PIECE_CHANNEL[lower];
      if (base !== undefined && file < 8) {
        const isWhitePiece = ch !== lower;
        const isOwnPiece = isBlack ? !isWhitePiece : isWhitePiece;
        const channel = isOwnPiece ? base : base + 6;
        const targetRank = isBlack ? 7 - boardRank : boardRank;
        planes[channel * 64 + targetRank * 8 + file] = 1.0;
      }
      file += 1;
    }
  }

  // Plane 12: side-to-move-is-White frame (always 1.0)
  planes.fill(1.0, 12 * 64, 13 * 64);

  const rights = isBlack
    ? [castling.includes("k"), castling.includes("q"), castling.includes("K"), castling.includes("Q")]
    : [castling.includes("K"), castling.includes("Q"), castling.includes("k"), castling.includes("q")];

  rights.forEach((enabled, idx) => {
    if (!enabled) return;
    planes.fill(1.0, (13 + idx) * 64, (14 + idx) * 64);
  });

  if (ep !== "-" && ep.length === 2) {
    const file = ep.charCodeAt(0) - 97;
    const rank = ep.charCodeAt(1) - 49;
    if (file >= 0 && file <= 7 && rank >= 0 && rank <= 7) {
      const targetRank = isBlack ? 7 - rank : rank;
      planes[17 * 64 + targetRank * 8 + file] = 1.0;
    }
  }

  return planes;
}

function eloToBucketIndex(elo) {
  if (elo < 1100) return 0;
  if (elo >= 2000) return 10;
  return Math.floor((elo - 1100) / 100) + 1;
}

const ort = await import(ORT_BUNDLE_PATH);
ort.env.wasm.numThreads = 1;
const rawModel = fs.readFileSync(MODEL_PATH);
const patchedModel = patchMaiaModelWithTrunkOutput(rawModel);
const session = await ort.InferenceSession.create(new Uint8Array(patchedModel), {
  executionProviders: ["wasm"],
});

async function encodeBatch(fens, elo = 1500) {
  if (!fens || fens.length === 0) return [];
  const uniqueFens = [];
  const indexByFen = new Map();
  for (const fen of fens) {
    if (!indexByFen.has(fen)) {
      indexByFen.set(fen, uniqueFens.length);
      uniqueFens.push(fen);
    }
  }

  const CHUNK_SIZE = 64;
  const uniqueEmbeddings = new Array(uniqueFens.length);
  const eloIdx = BigInt(eloToBucketIndex(elo));

  for (let start = 0; start < uniqueFens.length; start += CHUNK_SIZE) {
    const slice = uniqueFens.slice(start, start + CHUNK_SIZE);
    const B = slice.length;
    const boards = new Float32Array(B * BOARD_TENSOR_SIZE);
    const elos = new BigInt64Array(B).fill(eloIdx);

    for (let i = 0; i < B; i++) {
      boards.set(encodePositionPlanes(slice[i]), i * BOARD_TENSOR_SIZE);
    }

    const outputs = await session.run({
      boards: new ort.Tensor("float32", boards, [B, 18, 8, 8]),
      elo_self: new ort.Tensor("int64", elos, [B]),
      elo_oppo: new ort.Tensor("int64", elos, [B]),
    });

    const data = outputs[TRUNK_OUTPUT_NAME]?.data;
    if (!data || data.length < B * TRUNK_DIM) {
      throw new Error("Missing Maia-2 trunk embedding output");
    }

    for (let i = 0; i < B; i++) {
      const offset = i * TRUNK_DIM;
      let normSq = 0;
      for (let d = 0; d < TRUNK_DIM; d++) {
        const val = data[offset + d];
        normSq += val * val;
      }
      const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;
      const vec = new Array(TRUNK_DIM);
      for (let d = 0; d < TRUNK_DIM; d++) {
        vec[d] = Number((data[offset + d] * invNorm).toFixed(6));
      }
      uniqueEmbeddings[start + i] = vec;
    }
  }

  return fens.map((fen) => uniqueEmbeddings[indexByFen.get(fen)]);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
process.stdout.write(JSON.stringify({ ready: true, dim: TRUNK_DIM }) + "\n");

for await (const line of rl) {
  if (!line.trim()) continue;
  try {
    const req = JSON.parse(line);
    const embeddings = await encodeBatch(req.fens ?? [], req.elo ?? 1500);
    process.stdout.write(JSON.stringify({ embeddings }) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) + "\n"
    );
  }
}
