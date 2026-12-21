import fs from "node:fs";
import path from "node:path";

const webRoot = path.resolve(import.meta.dirname, "..");
const enginesDir = path.join(webRoot, "public", "engines");
const ortDst = path.join(enginesDir, "ort");

fs.mkdirSync(ortDst, { recursive: true });

// 1. Sync ONNX Runtime Web WASM/MJS binaries
const ortSrc = path.join(webRoot, "node_modules", "onnxruntime-web", "dist");
if (fs.existsSync(ortSrc)) {
  for (const file of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
    const src = path.join(ortSrc, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(ortDst, file));
    }
  }
}

// 2. Sync Stockfish 19 WASM worker assets from npm package
const sfSrc = path.join(webRoot, "node_modules", "stockfish", "bin");
if (fs.existsSync(sfSrc)) {
  for (const file of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
    const src = path.join(sfSrc, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(enginesDir, file));
    }
  }
}
