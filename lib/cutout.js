// AI subject cutout: separates a person / pet / object from a photo background.
// Runs ormbg (Apache-2.0, an open ISNet background remover) on this machine through transformers.js + ONNX Runtime.
// The runtime ships with the extension; only the model weights are downloaded,
// once, from Hugging Face, and then cached by the browser. Images never leave the page.
import { pipeline, env, RawImage } from "./vendor/transformers.min.js";

const MODEL = "onnx-community/ormbg-ONNX";
const DTYPE = "q8"; // 44 MB, and small enough for the CPU wasm heap at the model's 1024x1024 input
const MAX_INPUT = 1024; // the model works at 1024x1024; bigger inputs only cost time
const VENDOR = new URL("./vendor/", import.meta.url).href;

env.allowLocalModels = false;
// Extension pages may only run scripts bundled with the extension, so point ONNX Runtime
// at the bundled wasm and keep it from importing a cached copy through a blob: URL.
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: `${VENDOR}ort-wasm-simd-threaded.asyncify.mjs`,
  wasm: `${VENDOR}ort-wasm-simd-threaded.asyncify.wasm`,
};
env.backends.onnx.wasm.numThreads = 1; // threads need cross-origin isolation, which extension pages lack
env.backends.onnx.wasm.proxy = false;

let segmenter = null;

function progressReporter(onProgress) {
  const files = new Map();
  return (e) => {
    if (e.status !== "progress" || !e.total) return;
    files.set(e.file, { loaded: e.loaded, total: e.total });
    let loaded = 0, total = 0;
    for (const f of files.values()) { loaded += f.loaded; total += f.total; }
    onProgress?.({ loaded, total });
  };
}

function load(onProgress) {
  segmenter ??= pipeline("background-removal", MODEL, {
    device: "wasm",
    dtype: DTYPE,
    progress_callback: progressReporter(onProgress),
  });
  segmenter.catch(() => { segmenter = null; }); // allow a retry after a failed download
  return segmenter;
}

/**
 * Cuts the main subject out of `source` (ImageBitmap or canvas).
 * Returns an OffscreenCanvas with the background made transparent.
 * onProgress({ loaded, total }) reports the first-time model download.
 */
export async function cutOutSubject(source, onProgress) {
  const seg = await load(onProgress);
  const scale = Math.min(1, MAX_INPUT / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const input = new OffscreenCanvas(w, h);
  const ctx = input.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);

  const result = await seg(RawImage.fromCanvas(input)); // RGBA, alpha = subject mask
  const rgba = new Uint8ClampedArray(result.rgba().data);
  // The mask leaves a faint haze over the background; clear it and stretch the rest back to 0..255
  // so edges stay soft but the background is truly transparent.
  const FLOOR = 24;
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = rgba[i] <= FLOOR ? 0 : ((rgba[i] - FLOOR) * 255) / (255 - FLOOR);
  const out = new OffscreenCanvas(result.width, result.height);
  out.getContext("2d").putImageData(new ImageData(rgba, result.width, result.height), 0, 0);
  return out;
}
