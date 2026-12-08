import { loadBitmap, prepare, fit, frame, hasBusyBackground } from "./lib/process.js";
import { EFFECTS, SIZE } from "./lib/effects.js";
import { encodeGifUnderLimit } from "./lib/gif.js";
import { makeZip } from "./lib/zip.js";

const $ = (id) => document.getElementById(id);
const els = {
  drop: $("drop"), file: $("file"), name: $("name"),
  status: $("status"), zip: $("zip"), grid: $("grid"),
  cut: $("cut"), restore: $("restore"), cutout: $("cutout"), cutoutPreview: $("cutout-preview"),
  cutoutCanvas: $("cutout-canvas"), cutoutText: $("cutout-text"), cutoutProgress: $("cutout-progress"),
  brushRing: $("brush-ring"), brushErase: $("brush-erase"), brushRestore: $("brush-restore"),
  brushSize: $("brush-size"), brushUndo: $("brush-undo"), cutoutStage: $("cutout-stage"), cutoutGhost: $("cutout-ghost"),
  cutoutOverlay: $("cutout-overlay"), toolMagic: $("tool-magic"), toolBrush: $("tool-brush"), toolFrame: $("tool-frame"), frameOverlay: $("frame-overlay"), magicRow: $("magic-row"),
  brushRow: $("brush-row"), pieceSize: $("piece-size"), showRemoved: $("show-removed"),
  ghostOpacity: $("ghost-opacity"), learn: $("learn"), learnCount: $("learn-count"), forget: $("forget"),
  zoomCutout: $("zoom-cutout"), ghostTint: $("ghost-tint"), ghostRow: $("ghost-row"), compare: $("compare"),
  zoom: $("zoom"), zoomOut: $("zoom-out"), fit: $("fit"), fill: $("fill"), framing: $("framing"),
};

let bitmap = null;   // current source image (the original, or the edited cutout)
let original = null; // image as loaded, before any edits
let loadId = 0;      // bumps on every new image, so a late cutout for an old image is dropped
let outputs = [];    // [{ name, data: Uint8Array }]
let urls = [];       // object URLs used by the current run's cards
let retired = [];    // URLs from earlier runs, still shown until a run finishes replacing their cards
let slot = 0;        // which grid card the current run writes next
let run = 0;         // generation counter, so stale runs stop early
let prepared = null; // square image, before framing
let content = null;  // { w, h } of the visible image inside `prepared`
let square = null;   // { x, y, side }: where `prepared` sits in `bitmap`, in bitmap pixels (for the frame overlay)
let fillNext = false; // zoom to fill on the next render (set when the AI cutout lands)
let view = { zoom: 1, dx: 0, dy: 0 }; // user framing; the square stage is exactly the emoji

const slugify = (s) => s.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "emoji";
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
// How close a border pixel must be to a solid color to count as "plain background" for the photo hint.
const PHOTO_TOLERANCE = 30;
const tick = () => new Promise((r) => setTimeout(r));

function setStatus(text, error = false) {
  els.status.textContent = text;
  els.status.classList.toggle("error", error);
}

function objectUrl(data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  urls.push(url);
  return url;
}

async function toBytes(c, type = "image/png") {
  return new Uint8Array(await (await c.convertToBlob({ type })).arrayBuffer());
}

// ------------------------------------------------------------------ input

async function useBlob(blob, nameHint) {
  if (!blob || !blob.type.startsWith("image/")) {
    setStatus("That doesn't look like an image.", true);
    return;
  }
  try {
    bitmap = await loadBitmap(blob);
  } catch {
    setStatus("Couldn't read that image.", true);
    return;
  }
  original = bitmap;
  loadId++;
  resetView();
  if (nameHint) els.name.value = slugify(nameHint);
  els.drop.classList.add("has-image"); // shrinks the drop zone to a "use a different image" bar
  startTouchup(original);
  els.cutout.hidden = false;
  els.cutoutProgress.hidden = true;
  els.cut.disabled = false;
  setHint(hasBusyBackground(bitmap, PHOTO_TOLERANCE)
    ? `This looks like a photo. Click Cut out subject (AI) to remove its background, then fix anything it missed below.${downloadNote()}`
    : DEFAULT_HINT);
  generate();
}


// ------------------------------------------------------------------ AI cutout
// Always on the editor below the image: the AI cutout lands in it as one undoable edit,
// and every edit flows straight into the emoji.

const MODEL_CACHED = "slackmoji.cutoutModelCached";
const DEFAULT_HINT = "Click or drag with the magic brush to erase parts of the image; switch to Restore to bring them back. It learns from what you erase and restore, and suggests more pieces like them next time. Tick Show removed parts to see what's been cut away.";

function setHint(text) {
  els.cutoutText.textContent = text;
}

function downloadNote() {
  return localStorage.getItem(MODEL_CACHED)
    ? ""
    : " The first time, this downloads a 44 MB model from Hugging Face; after that it's cached. Your image stays on this computer.";
}

async function runCutout() {
  const id = loadId;
  els.cut.disabled = true;
  setHint("Finding the subject…");
  els.cutoutProgress.hidden = false;
  els.cutoutProgress.removeAttribute("value");
  try {
    const { cutOutSubject } = await import("./lib/cutout.js");
    const result = await cutOutSubject(original, ({ loaded, total }) => {
      if (id !== loadId) return;
      setHint(`Downloading the cutout model… ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`);
      els.cutoutProgress.max = total;
      els.cutoutProgress.value = loaded;
    });
    localStorage.setItem(MODEL_CACHED, "1");
    if (id !== loadId) return;
    replaceEdit(result);
    setZoom(true);
    fillNext = true;
    setHint("Here's the cutout. Anything left behind? Hover it with the magic brush and click (or drag across it) to erase it. Switch to Restore to bring a removed part back. Undo goes back to before the cutout.");
  } catch (err) {
    console.error(err);
    if (id !== loadId) return;
    setHint(`Couldn't cut out the background (${err?.message || err}). Check your connection for the first-time model download, then try again.`);
  } finally {
    if (id === loadId) {
      els.cut.disabled = false;
      els.cutoutProgress.hidden = true;
    }
  }
}

els.cut.addEventListener("click", () => { if (original) runCutout(); });
els.restore.addEventListener("click", () => {
  if (!original) return;
  replaceEdit(original, true);
  setZoom(false);
});

// ------------------------------------------------------------------ cutout touch-up
// The model sometimes keeps clutter touching the subject (a shelf behind someone's hair) or drops part of them.
// Show removed parts puts the original photo, tinted red, behind the cutout, so what was removed stays visible.
// Erase / Restore pick what a tool does; the magic brush applies it to whole edge-following pieces of the
// photo (highlighted before you click), the plain brush paints it freehand.

const MAX_UNDO = 30;
const TINT = { erase: [255, 40, 90, 140], restore: [30, 200, 120, 140] }; // magic brush highlight, RGBA
const touch = {
  ctx: null,
  w: 0,
  h: 0,
  photo: null,   // the original photo at the cutout's size (the ghost canvas), for Restore
  alpha: null,   // the cutout's current alpha, refreshed after every edit
  scratch: null, // mask for the current edit
  mode: "erase",
  tool: "magic",
  undo: [],
  last: null,    // last brush point while painting, in canvas pixels
  pointer: null, // last pointer position over the canvas, in canvas pixels
  votes: new Map(), // piece id -> { keep, remove } from what the magic brush learned
  viewScale: 1,  // CSS pixels per canvas pixel at no zoom
  zoomed: false,
  pristine: true, // no edits yet: the emoji use the original image
  commitTimer: 0,
  pieces: null,  // { piece: label per pixel, start, pixels }: the photo split into pieces for the magic brush
  picking: null, // Set of piece ids picked during a magic-brush drag
  frame: 0,      // pending requestAnimationFrame for the highlight
};

const EDIT_MAX = 1024; // editing size; emoji are 128px, so more only costs memory and time

// Loads a fresh image into the editor: nothing removed yet, nothing to undo.
function startTouchup(image) {
  const { cutoutCanvas: c, cutoutGhost: g, cutoutOverlay: o } = els;
  const scale = Math.min(1, EDIT_MAX / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale)), h = Math.max(1, Math.round(image.height * scale));
  for (const k of [c, g, o]) { k.width = w; k.height = h; }
  const gctx = g.getContext("2d");
  gctx.imageSmoothingQuality = "high";
  gctx.drawImage(image, 0, 0, w, h);
  touch.ctx = c.getContext("2d", { willReadFrequently: true });
  touch.ctx.drawImage(g, 0, 0);
  clearTimeout(touch.commitTimer);
  Object.assign(touch, { w, h, photo: g, scratch: new OffscreenCanvas(w, h), undo: [], last: null, pointer: null, picking: null, pristine: true });
  refreshAlpha();
  buildPieces();
  layoutStage();
  setZoom(false);
  els.brushUndo.disabled = true;
  els.restore.disabled = true;
  setMode("erase");
  setTool("magic");
}

function touchupResult() {
  const out = new OffscreenCanvas(touch.w, touch.h);
  out.getContext("2d").drawImage(els.cutoutCanvas, 0, 0);
  return out;
}

// Swaps the whole edit for `image` (the AI cutout, or the original on reset), as one undoable step.
function replaceEdit(image, pristine = false) {
  snapshot();
  touch.ctx.clearRect(0, 0, touch.w, touch.h);
  touch.ctx.drawImage(image, 0, 0, touch.w, touch.h);
  touch.pristine = pristine;
  afterEdit();
}

// Pushes the edit into the emoji pack, a moment after the last change so a burst of clicks renders once.
function scheduleCommit() {
  clearTimeout(touch.commitTimer);
  const id = loadId;
  touch.commitTimer = setTimeout(() => {
    if (id !== loadId) return;
    bitmap = touch.pristine ? original : touchupResult();
    els.restore.disabled = touch.pristine;
    if (fillNext) resetView();
    generate();
  }, 400);
}

function refreshAlpha() {
  const d = touch.ctx.getImageData(0, 0, touch.w, touch.h).data;
  const a = touch.alpha?.length === touch.w * touch.h ? touch.alpha : new Uint8Array(touch.w * touch.h);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  touch.alpha = a;
}

// Saves the state before an edit; every edit goes through here, so it also marks the image as changed.
function snapshot() {
  touch.undo.push({ pixels: touch.ctx.getImageData(0, 0, touch.w, touch.h), pristine: touch.pristine });
  if (touch.undo.length > MAX_UNDO) touch.undo.shift();
  touch.pristine = false;
  els.brushUndo.disabled = false;
}

function undoEdit() {
  const snap = touch.undo.pop();
  if (!snap) return;
  touch.ctx.putImageData(snap.pixels, 0, 0);
  touch.pristine = snap.pristine;
  els.brushUndo.disabled = !touch.undo.length;
  afterEdit();
}

function afterEdit() {
  refreshAlpha();
  updateZoomButton();
  queueHighlight();
  scheduleCommit();
}

function setMode(mode) {
  touch.mode = mode;
  els.brushErase.setAttribute("aria-pressed", mode === "erase");
  els.brushRestore.setAttribute("aria-pressed", mode === "restore");
  queueHighlight();
}

function setTool(tool) {
  touch.tool = tool;
  els.toolMagic.setAttribute("aria-pressed", tool === "magic");
  els.toolBrush.setAttribute("aria-pressed", tool === "brush");
  els.toolFrame.setAttribute("aria-pressed", tool === "frame");
  els.brushErase.disabled = els.brushRestore.disabled = tool === "frame";
  els.magicRow.hidden = tool !== "magic";
  els.brushRow.hidden = tool !== "brush";
  els.cutoutStage.classList.toggle("magic", tool === "magic");
  els.cutoutPreview.classList.toggle("framing-tool", tool === "frame");
  els.brushRing.hidden = true;
  touch.picking = null;
  queueHighlight();
  drawFrame();
}

// The canvas is shown scaled down; brush size is in screen pixels.
function screenToCanvas() {
  return els.cutoutCanvas.width / els.cutoutCanvas.getBoundingClientRect().width;
}

function canvasPoint(e) {
  const r = els.cutoutCanvas.getBoundingClientRect();
  const k = screenToCanvas();
  return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
}

// ---------- magic brush
// The photo is split once into small pieces that follow its edges (SLIC superpixels). Hovering highlights
// the piece under the cursor; click or drag across pieces to pick them, release to apply.
// Erase only touches what's still visible and Restore only what was removed, so picking a piece of a
// leftover shelf never eats into the face next to it.

function rgbToLab(px, n) {
  const lin = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const c = i / 255; lin[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = lin[px[i * 4]], g = lin[px[i * 4 + 1]], b = lin[px[i * 4 + 2]];
    const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
    const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
    const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
    L[i] = 116 * y - 16; A[i] = 500 * (x - y); B[i] = 200 * (y - z);
  }
  return [L, A, B];
}

// Returns piece labels for an sw x sh image: S is the rough piece width in pixels.
function slic(px, sw, sh, S) {
  const n = sw * sh, M = 12, ITER = 6;
  const [L, A, B] = rgbToLab(px, n);
  const cs = [];
  for (let y = S / 2; y < sh; y += S) for (let x = S / 2; x < sw; x += S) {
    const i = Math.floor(y) * sw + Math.floor(x);
    cs.push([L[i], A[i], B[i], x, y]);
  }
  const k = cs.length, label = new Int32Array(n).fill(-1), dist = new Float32Array(n);
  const wxy = (M * M) / (S * S);
  for (let it = 0; it < ITER; it++) {
    dist.fill(Infinity);
    for (let c = 0; c < k; c++) {
      const [cl, ca, cb, cx, cy] = cs[c];
      const x0 = Math.max(0, Math.floor(cx - S)), x1 = Math.min(sw - 1, Math.ceil(cx + S));
      const y0 = Math.max(0, Math.floor(cy - S)), y1 = Math.min(sh - 1, Math.ceil(cy + S));
      for (let y = y0; y <= y1; y++) for (let x = x0, i = y * sw + x0; x <= x1; x++, i++) {
        const dl = L[i] - cl, da = A[i] - ca, db = B[i] - cb, dx = x - cx, dy = y - cy;
        const d = dl * dl + da * da + db * db + (dx * dx + dy * dy) * wxy;
        if (d < dist[i]) { dist[i] = d; label[i] = c; }
      }
    }
    const sum = new Float64Array(k * 6);
    for (let i = 0; i < n; i++) {
      const o = label[i] * 6; if (o < 0) continue;
      sum[o] += L[i]; sum[o + 1] += A[i]; sum[o + 2] += B[i]; sum[o + 3] += i % sw; sum[o + 4] += (i / sw) | 0; sum[o + 5]++;
    }
    for (let c = 0; c < k; c++) {
      const o = c * 6, m = sum[o + 5];
      if (m) cs[c] = [sum[o] / m, sum[o + 1] / m, sum[o + 2] / m, sum[o + 3] / m, sum[o + 4] / m];
    }
  }
  // Make every piece one connected blob; fold crumbs into a neighbor.
  const out = new Int32Array(n).fill(-1), queue = new Int32Array(n), minSize = (S * S) / 4;
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (out[s] >= 0) continue;
    let adjacent = -1, head = 0, tail = 0;
    out[s] = next; queue[tail++] = s;
    while (head < tail) {
      const i = queue[head++], x = i % sw;
      for (const j of [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, i - sw, i + sw]) {
        if (j < 0 || j >= n) continue;
        if (out[j] >= 0) { if (out[j] !== next) adjacent = out[j]; continue; }
        if (label[j] === label[i]) { out[j] = next; queue[tail++] = j; }
      }
    }
    if (tail < minSize && adjacent >= 0) for (let q = 0; q < tail; q++) out[queue[q]] = adjacent;
    else next++;
  }
  return { labels: out, count: next };
}

const PIECE_RES = 512; // pieces are found at this size, then scaled up; the edit itself stays full size

function buildPieces() {
  const { w, h } = touch;
  const scale = Math.min(1, PIECE_RES / Math.max(w, h));
  const sw = Math.max(1, Math.round(w * scale)), sh = Math.max(1, Math.round(h * scale));
  const small = new OffscreenCanvas(sw, sh);
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(touch.photo, 0, 0, sw, sh);
  const smallPx = sctx.getImageData(0, 0, sw, sh).data;
  const { labels, count } = slic(smallPx, sw, sh, +els.pieceSize.value);
  // Full-size label map, plus each piece's pixel list for quick highlighting.
  const piece = new Int32Array(w * h), size = new Int32Array(count + 1);
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.min(sh - 1, Math.floor((y * sh) / h)) * sw;
    for (let x = 0; x < w; x++, i++) { const l = labels[row + Math.min(sw - 1, Math.floor((x * sw) / w))]; piece[i] = l; size[l + 1]++; }
  }
  for (let l = 0; l < count; l++) size[l + 1] += size[l];
  const start = size.slice(), pixels = new Int32Array(w * h), fill = size.slice(0, count);
  for (let i = 0; i < piece.length; i++) pixels[fill[piece[i]]++] = i;
  touch.pieces = { piece, start, pixels, ...pieceLooks(smallPx, labels, count, sw, sh) };
  touch.votes = new Map();
}

function eligibleFn() {
  const a = touch.alpha;
  return touch.mode === "erase" ? (i) => a[i] > 8 : (i) => a[i] < 247;
}

function pieceAt(p) {
  const x = Math.min(touch.w - 1, Math.max(0, Math.floor(p.x))), y = Math.min(touch.h - 1, Math.max(0, Math.floor(p.y)));
  return touch.pieces.piece[y * touch.w + x];
}

// Calls fn(i, suggested) for every pixel the current pick (or hover) would change; `suggested` is true for
// pieces added from what the magic brush learned. Returns the pieces you picked yourself that it changes.
function forPicked(fn) {
  if (!touch.pieces) return [];
  const ids = touch.picking ?? (touch.pointer ? new Set([pieceAt(touch.pointer)]) : null);
  if (!ids) return [];
  const { start, pixels } = touch.pieces, ok = eligibleFn(), changed = [];
  for (const id of ids) {
    let hit = false;
    for (let q = start[id]; q < start[id + 1]; q++) { const i = pixels[q]; if (ok(i)) { fn(i, false); hit = true; } }
    if (hit) changed.push(id);
  }
  for (const id of suggest(new Set(changed))) {
    for (let q = start[id]; q < start[id + 1]; q++) { const i = pixels[q]; if (ok(i)) fn(i, true); }
  }
  return changed;
}

function drawHighlight() {
  const o = els.cutoutOverlay.getContext("2d");
  o.clearRect(0, 0, touch.w, touch.h);
  if (touch.tool !== "magic") return;
  const img = o.createImageData(touch.w, touch.h), px = new Uint32Array(img.data.buffer);
  const [r, g, b, a] = TINT[touch.mode];
  const v = ((a << 24) | (b << 16) | (g << 8) | r) >>> 0; // little-endian RGBA
  const light = (((a >> 1) << 24) | (b << 16) | (g << 8) | r) >>> 0; // suggested pieces: half as strong
  forPicked((i, suggested) => { px[i] = suggested ? light : v; });
  o.putImageData(img, 0, 0);
}

function queueHighlight() {
  if (!touch.ctx || touch.frame) return;
  touch.frame = requestAnimationFrame(() => {
    touch.frame = 0;
    if (touch.ctx) drawHighlight();
  });
}

// Adds the pieces along the drag from a to b, so a fast drag doesn't skip any.
function pickAlong(a, b) {
  const step = Math.max(1, (+els.pieceSize.value * touch.w) / PIECE_RES / 3);
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step);
  for (let s = 0; s <= n; s++) {
    const t = n ? s / n : 0;
    touch.picking.add(pieceAt({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }));
  }
}

function applyPicked() {
  const img = new ImageData(touch.w, touch.h), px = new Uint32Array(img.data.buffer);
  let any = false;
  const picked = forPicked((i) => { px[i] = 0xff000000; any = true; });
  touch.picking = null;
  if (!any) return queueHighlight();
  remember(picked, touch.mode === "restore");
  const hard = new OffscreenCanvas(touch.w, touch.h);
  hard.getContext("2d").putImageData(img, 0, 0);
  const s = touch.scratch.getContext("2d");
  s.clearRect(0, 0, touch.w, touch.h);
  s.filter = "blur(1px)"; // soften the cut so it doesn't look scissored
  s.drawImage(hard, 0, 0);
  s.filter = "none";
  snapshot();
  applyMask();
  afterEdit();
}

// Each piece's look (average Lab color and lightness spread, for texture) and its neighbors.
function pieceLooks(px, labels, count, sw, sh) {
  const n = sw * sh, [L, A, B] = rgbToLab(px, n);
  const sum = new Float64Array(count * 5);
  const near = Array.from({ length: count }, () => new Set());
  for (let i = 0; i < n; i++) {
    const l = labels[i], o = l * 5;
    sum[o] += L[i]; sum[o + 1] += A[i]; sum[o + 2] += B[i]; sum[o + 3] += L[i] * L[i]; sum[o + 4]++;
    const x = i % sw;
    if (x < sw - 1 && labels[i + 1] !== l) { near[l].add(labels[i + 1]); near[labels[i + 1]].add(l); }
    if (i + sw < n && labels[i + sw] !== l) { near[l].add(labels[i + sw]); near[labels[i + sw]].add(l); }
  }
  const look = new Float32Array(count * 4);
  for (let l = 0; l < count; l++) {
    const o = l * 5, m = sum[o + 4] || 1, mean = sum[o] / m;
    look.set([mean, sum[o + 1] / m, sum[o + 2] / m, Math.sqrt(Math.max(0, sum[o + 3] / m - mean * mean))], l * 4);
  }
  return { look, near: near.map((s) => [...s]) };
}

// ---------- learning from magic-brush edits
// Each magic-brush Erase or Restore saves the look of the pieces you picked, in this browser only.
// Later clicks, on this image or the next, also pick neighboring pieces that look like what you erased
// (or restored) before and like the piece you clicked; they show in a lighter tint before you click.
// Only what you pick yourself is learned, so suggestions don't teach themselves.

const LEARNED = "slackmoji.magicLearned";
const LEARN_ON = "slackmoji.magicLearn";
const MAX_LEARNED = 800;
// Kept tight on purpose: dark hair and a dark shelf are close in color, and a suggestion that eats
// into someone's hair is worse than one that misses a bit of shelf.
const SUGGEST_MAX = 40;     // most extra pieces one click can suggest
const SUGGEST_HOPS = 3;     // how many pieces away from the one you picked a suggestion can be
const SUGGEST_SHARE = 0.8;  // how one-sided past edits must be for a look
const SUGGEST_WEIGHT = 1;   // how much past evidence a look needs
const SEED_NEAR = 10 * 10;  // suggestions must also look like a piece you picked (squared Lab distance)
const SPREAD = 2 * 5 * 5;   // how far one learned piece's influence reaches (Gaussian, squared Lab distance)

let learned = (() => {
  try {
    const a = JSON.parse(localStorage.getItem(LEARNED));
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
})(); // [[L, a, b, spread, keep 0|1], ...], oldest first
els.learn.checked = localStorage.getItem(LEARN_ON) !== "0";

function updateLearnUi() {
  const n = learned.length;
  els.learnCount.textContent = n ? `Learned from ${n} piece${n === 1 ? "" : "s"}` : "Nothing learned yet";
  els.forget.disabled = !n;
}
updateLearnUi();

function remember(ids, keep) {
  if (!els.learn.checked || !ids.length) return;
  const { look } = touch.pieces, r = (v) => Math.round(v * 10) / 10;
  for (const id of ids) learned.push([r(look[id * 4]), r(look[id * 4 + 1]), r(look[id * 4 + 2]), r(look[id * 4 + 3]), keep ? 1 : 0]);
  if (learned.length > MAX_LEARNED) learned.splice(0, learned.length - MAX_LEARNED);
  localStorage.setItem(LEARNED, JSON.stringify(learned));
  touch.votes = new Map();
  updateLearnUi();
}

function lookDist(a, b) {
  const { look } = touch.pieces;
  const dl = look[a * 4] - look[b * 4], da = look[a * 4 + 1] - look[b * 4 + 1];
  const db = look[a * 4 + 2] - look[b * 4 + 2], dt = look[a * 4 + 3] - look[b * 4 + 3];
  return dl * dl + da * da + db * db + dt * dt;
}

// How strongly past edits say "keep" and "remove" for a piece that looks like this one.
function votes(id) {
  let v = touch.votes.get(id);
  if (v) return v;
  const { look } = touch.pieces, o = id * 4;
  v = { keep: 0, remove: 0 };
  for (const e of learned) {
    const dl = e[0] - look[o], da = e[1] - look[o + 1], db = e[2] - look[o + 2], dt = e[3] - look[o + 3];
    const d = dl * dl + da * da + db * db + dt * dt;
    if (d > 4 * SPREAD) continue;
    const w = Math.exp(-d / SPREAD);
    if (e[4]) v.keep += w; else v.remove += w;
  }
  touch.votes.set(id, v);
  return v;
}

function pieceTouches(id, ok) {
  const { start, pixels } = touch.pieces;
  for (let q = start[id]; q < start[id + 1]; q++) if (ok(pixels[q])) return true;
  return false;
}

// Neighboring pieces past edits say to treat like the picked ones.
function suggest(picked) {
  const extra = new Set();
  if (!els.learn.checked || !learned.length || !picked.size) return extra;
  const want = touch.mode === "erase" ? "remove" : "keep", other = want === "remove" ? "keep" : "remove";
  const ok = eligibleFn(), seen = new Set(picked), queue = [...picked].map((id) => [id, 0]);
  while (queue.length && extra.size < SUGGEST_MAX) {
    const [id, hops] = queue.shift();
    if (hops >= SUGGEST_HOPS) continue;
    for (const n of touch.pieces.near[id]) {
      if (seen.has(n)) continue;
      seen.add(n);
      const v = votes(n);
      if (v[want] < SUGGEST_WEIGHT || v[want] / (v[want] + v[other]) < SUGGEST_SHARE) continue;
      let like = false;
      for (const p of picked) if (lookDist(n, p) <= SEED_NEAR) { like = true; break; }
      if (!like || !pieceTouches(n, ok)) continue;
      extra.add(n);
      queue.push([n, hops + 1]);
    }
  }
  return extra;
}

els.learn.addEventListener("change", () => {
  localStorage.setItem(LEARN_ON, els.learn.checked ? "1" : "0");
  queueHighlight();
});
els.forget.addEventListener("click", () => {
  learned = [];
  localStorage.removeItem(LEARNED);
  touch.votes = new Map();
  updateLearnUi();
  queueHighlight();
});

// ---------- preview zoom
// The image is scaled to fill the preview box, and can zoom to the cutout's bounds.

const VIEW_BOX = 400; // the preview box, in CSS pixels

function layoutStage() {
  const s = Math.min(VIEW_BOX / touch.w, VIEW_BOX / touch.h);
  els.cutoutCanvas.style.width = `${touch.w * s}px`;
  els.cutoutCanvas.style.height = `${touch.h * s}px`;
  touch.viewScale = s;
}

// Bounds of what's still showing, in canvas pixels, or null if it's empty or the whole image.
function cutoutBounds() {
  const { w, h, alpha } = touch;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (alpha[i] <= 8) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const pad = Math.round(0.05 * Math.max(x1 - x0, y1 - y0));
  const b = { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(w - 1, x1 + pad), y1: Math.min(h - 1, y1 + pad) };
  return zoomFor(b) > 1.05 ? b : null;
}

function zoomFor(b) {
  const s = touch.viewScale;
  return Math.min(8, VIEW_BOX / ((b.x1 - b.x0 + 1) * s), VIEW_BOX / ((b.y1 - b.y0 + 1) * s));
}

function setZoom(on) {
  const b = on ? cutoutBounds() : null;
  if (b) {
    const s = touch.viewScale, z = zoomFor(b);
    const cx = ((b.x0 + b.x1 + 1) / 2 - touch.w / 2) * s, cy = ((b.y0 + b.y1 + 1) / 2 - touch.h / 2) * s;
    els.cutoutStage.style.transform = `translate(${-cx * z}px, ${-cy * z}px) scale(${z})`;
  } else {
    els.cutoutStage.style.transform = "";
  }
  touch.zoomed = !!b;
  updateZoomButton();
  drawFrame();
}

function updateZoomButton() {
  els.zoomCutout.textContent = touch.zoomed ? "Show whole image" : "Zoom to cutout";
  els.zoomCutout.disabled = !touch.zoomed && !cutoutBounds();
}

els.zoomCutout.addEventListener("click", () => setZoom(!touch.zoomed));
// The preview zoom animates; the frame square follows once it settles.
els.cutoutStage.addEventListener("transitionend", drawFrame);

// Applies an edit given a mask on the scratch canvas.
function applyMask() {
  const { ctx, scratch } = touch;
  if (touch.mode === "erase") {
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
    return;
  }
  const s = scratch.getContext("2d");
  s.globalCompositeOperation = "source-in";
  s.drawImage(touch.photo, 0, 0);
  s.globalCompositeOperation = "source-over";
  ctx.drawImage(scratch, 0, 0);
}

// ---------- brush

function strokeShape(ctx, a, b, radius) {
  ctx.fillStyle = ctx.strokeStyle = "#000";
  ctx.lineWidth = radius * 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.beginPath(); // a zero-length line draws nothing, so always stamp a dot too
  ctx.arc(b.x, b.y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function paint(a, b) {
  const s = touch.scratch.getContext("2d");
  s.clearRect(0, 0, touch.w, touch.h);
  strokeShape(s, a, b, (+els.brushSize.value / 2) * screenToCanvas());
  applyMask();
}

function moveRing(e) {
  const size = +els.brushSize.value;
  const box = els.cutoutPreview.getBoundingClientRect();
  Object.assign(els.brushRing.style, {
    width: `${size}px`,
    height: `${size}px`,
    transform: `translate(${e.clientX - box.left - size / 2}px, ${e.clientY - box.top - size / 2}px)`,
  });
  els.brushRing.hidden = false;
}

// ---------- events

els.cutoutCanvas.addEventListener("pointerdown", (e) => {
  if (!touch.ctx || e.button !== 0 || touch.tool === "frame") return;
  els.cutoutCanvas.setPointerCapture(e.pointerId);
  const p = canvasPoint(e);
  touch.pointer = p;
  touch.last = p;
  if (touch.tool === "magic") {
    touch.picking = new Set([pieceAt(p)]);
    return queueHighlight();
  }
  snapshot();
  paint(p, p);
});
els.cutoutCanvas.addEventListener("pointermove", (e) => {
  if (!touch.ctx || touch.tool === "frame") return;
  const p = canvasPoint(e);
  touch.pointer = p;
  if (touch.tool === "magic") {
    if (touch.picking) {
      pickAlong(touch.last, p);
      touch.last = p;
    }
    return queueHighlight();
  }
  moveRing(e);
  if (!touch.last) return;
  paint(touch.last, p);
  touch.last = p;
});
els.cutoutCanvas.addEventListener("pointerup", () => {
  if (!touch.ctx || !touch.last) return;
  touch.last = null;
  if (touch.picking) applyPicked();
  else if (touch.tool === "brush") afterEdit();
});
els.cutoutCanvas.addEventListener("pointercancel", () => {
  if (!touch.ctx) return;
  if (touch.tool === "brush" && touch.last) afterEdit();
  touch.last = null;
  touch.picking = null;
  queueHighlight();
});
els.cutoutCanvas.addEventListener("pointerleave", () => {
  els.brushRing.hidden = true;
  if (touch.picking) return; // pointer is captured during a drag; keep the pick
  touch.pointer = null;
  queueHighlight();
});
els.toolMagic.addEventListener("click", () => setTool("magic"));
els.toolBrush.addEventListener("click", () => setTool("brush"));
els.brushErase.addEventListener("click", () => setMode("erase"));
els.brushRestore.addEventListener("click", () => setMode("restore"));
let piecesTimer = 0;
els.pieceSize.addEventListener("input", () => {
  clearTimeout(piecesTimer);
  piecesTimer = setTimeout(() => { if (touch.ctx) { buildPieces(); queueHighlight(); } }, 150);
});
// Off by default so the editor shows exactly what the emoji get; remembered once changed.
const SHOW_REMOVED = "slackmoji.showRemoved";
els.showRemoved.checked = localStorage.getItem(SHOW_REMOVED) === "1";
function updateGhost() {
  localStorage.setItem(SHOW_REMOVED, els.showRemoved.checked ? "1" : "0");
  els.cutoutGhost.hidden = els.ghostTint.hidden = !els.showRemoved.checked;
  els.ghostOpacity.disabled = !els.showRemoved.checked;
  els.cutoutStage.style.setProperty("--ghost", +els.ghostOpacity.value / 100);
}
updateGhost();
els.showRemoved.addEventListener("change", updateGhost);
els.ghostOpacity.addEventListener("input", updateGhost);

// Hold to compare: shows the whole original photo while held.
const comparing = (on) => els.cutoutStage.classList.toggle("comparing", on);
els.compare.addEventListener("pointerdown", (e) => { els.compare.setPointerCapture(e.pointerId); comparing(true); });
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) els.compare.addEventListener(type, () => comparing(false));
document.addEventListener("keyup", (e) => { if (e.key.toLowerCase() === "o") comparing(false); });
window.addEventListener("blur", () => comparing(false));
els.brushUndo.addEventListener("click", undoEdit);
document.addEventListener("keydown", (e) => {
  if (!touch.ctx || els.cutout.hidden || e.target.matches?.("input[type=text], textarea, select")) return;
  const key = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === "z") {
    e.preventDefault();
    undoEdit();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (touch.tool === "frame" && !e.target.matches?.("input, button") && frameKey(e)) return;
  const action = { m: () => setTool("magic"), b: () => setTool("brush"), f: () => setTool("frame"), e: () => setMode("erase"), r: () => setMode("restore"), o: () => comparing(true) }[key];
  if (action) { e.preventDefault(); action(); }
});

async function useUrl(url) {
  setStatus("Fetching image…");
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const blob = await res.blob();
    let hint = "emoji";
    try { hint = decodeURIComponent(new URL(url).pathname.split("/").pop()) || hint; } catch {}
    await useBlob(blob.type.startsWith("image/") ? blob : new Blob([blob], { type: "image/png" }), url.startsWith("data:") ? "emoji" : hint);
  } catch {
    setStatus("Couldn't download that image. Try saving it and dropping the file here instead.", true);
  }
}

els.file.addEventListener("change", () => {
  const f = els.file.files[0];
  if (f) useBlob(f, f.name);
  els.file.value = "";
});

els.drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); els.file.click(); }
});

for (const ev of ["dragenter", "dragover"]) {
  document.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.add("over"); });
}
for (const ev of ["dragleave", "drop"]) {
  document.addEventListener(ev, () => els.drop.classList.remove("over"));
}
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const dt = e.dataTransfer;
  const file = [...dt.files].find((f) => f.type.startsWith("image/"));
  if (file) return useBlob(file, file.name);
  // dragged from another tab: try the <img src> in the HTML, then the plain URL
  const html = dt.getData("text/html");
  const src = html && new DOMParser().parseFromString(html, "text/html").querySelector("img")?.src;
  const url = src || dt.getData("text/uri-list").split("\n")[0].trim() || dt.getData("text/plain").trim();
  if (url) useUrl(url);
});

document.addEventListener("paste", (e) => {
  if (e.target === els.name) return;
  const item = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"));
  if (item) { e.preventDefault(); useBlob(item.getAsFile(), "pasted"); }
});

// ------------------------------------------------------------------ settings

let debounce;
const regen = () => { clearTimeout(debounce); debounce = setTimeout(generate, 250); };
els.name.addEventListener("input", () => { els.name.value = els.name.value.toLowerCase().replace(/[^a-z0-9_-]/g, "-"); regen(); });

// ------------------------------------------------------------------ framing (drag to move, scroll/pinch to zoom)

const ZOOM_MIN = 0.25, ZOOM_MAX = 4;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function resetView() {
  view = { zoom: 1, dx: 0, dy: 0 };
  els.zoom.value = 100;
  els.zoomOut.textContent = "100%";
}

// The emoji's square is drawn over the edit image. With the Frame tool on, the rest is dimmed,
// dragging moves the square and scrolling resizes it.

// The frame square in preview-box CSS pixels, or null before the first render.
function frameRect() {
  if (!square || !bitmap || !touch.ctx) return null;
  const img = els.cutoutCanvas.getBoundingClientRect(), box = els.cutoutPreview.getBoundingClientRect();
  const k = img.width / bitmap.width; // screen pixels per bitmap pixel, including the preview zoom
  // frame() shows `prepared` scaled by zoom about the center and shifted by dx/dy; invert that to find
  // which part of `prepared` (and so of the bitmap) ends up in the emoji.
  const edge = (d) => -((1 - view.zoom) / 2 + d) / view.zoom;
  const x = square.x + square.side * edge(view.dx), y = square.y + square.side * edge(view.dy);
  return { x: img.left - box.left + x * k, y: img.top - box.top + y * k, size: (square.side / view.zoom) * k };
}

function drawFrame() {
  const c = els.frameOverlay, dpr = devicePixelRatio;
  const w = els.cutoutPreview.clientWidth, h = els.cutoutPreview.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const ctx = c.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  const r = frameRect();
  if (!r) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (touch.tool === "frame") {
    ctx.fillStyle = "rgb(0 0 0 / .45)";
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.rect(r.x, r.y, r.size, r.size);
    ctx.fill("evenodd"); // dims everything outside the square
  }
  // dark then light outline, so the square shows on any photo
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgb(0 0 0 / .6)";
  ctx.strokeRect(r.x, r.y, r.size, r.size);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#fff";
  ctx.strokeRect(r.x, r.y, r.size, r.size);
}

function setView(next) {
  view = { ...view, ...next };
  view.zoom = clamp(view.zoom, ZOOM_MIN, ZOOM_MAX);
  // keep at least a sliver of the image inside the frame
  const lim = (1 + view.zoom) / 2 - 0.05;
  view.dx = clamp(view.dx, -lim, lim);
  view.dy = clamp(view.dy, -lim, lim);
  els.zoom.value = Math.round(view.zoom * 100);
  els.zoomOut.textContent = `${els.zoom.value}%`;
  drawFrame();
  regen();
}

// Moves the square by (mx, my) bitmap pixels.
function moveFrame(start, mx, my) {
  const k = view.zoom / square.side; // moving the square right means shifting the image left
  setView({ dx: start.dx - mx * k, dy: start.dy - my * k });
}

// Resizes the square about its center; zoom in makes it smaller.
function zoomFrame(zoom) {
  zoom = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
  const k = zoom / view.zoom;
  setView({ zoom, dx: view.dx * k, dy: view.dy * k });
}

let drag = null;
els.cutoutPreview.addEventListener("pointerdown", (e) => {
  if (touch.tool !== "frame" || !square || e.button !== 0) return;
  els.cutoutPreview.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, dx: view.dx, dy: view.dy };
  els.cutoutPreview.classList.add("dragging");
});
els.cutoutPreview.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const perPx = bitmap.width / els.cutoutCanvas.getBoundingClientRect().width; // bitmap pixels per screen pixel
  moveFrame(drag, (e.clientX - drag.x) * perPx, (e.clientY - drag.y) * perPx);
});
for (const ev of ["pointerup", "pointercancel"]) {
  els.cutoutPreview.addEventListener(ev, () => { drag = null; els.cutoutPreview.classList.remove("dragging"); });
}
// mouse wheel and trackpad pinch (which arrives as ctrl+wheel); only while the Frame tool is on, so the page still scrolls
els.cutoutPreview.addEventListener("wheel", (e) => {
  if (touch.tool !== "frame" || !square) return;
  e.preventDefault();
  zoomFrame(view.zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });

// Arrow keys move the square (Shift for bigger steps), +/- resize it. Returns true if the key was used.
function frameKey(e) {
  if (!square) return false;
  const step = e.shiftKey ? 0.1 : 0.02;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[e.key]) setView({ dx: view.dx - moves[e.key][0], dy: view.dy - moves[e.key][1] });
  else if (e.key === "+" || e.key === "=") zoomFrame(view.zoom * 1.1);
  else if (e.key === "-") zoomFrame(view.zoom / 1.1);
  else return false;
  e.preventDefault();
  return true;
}
els.zoom.addEventListener("input", () => setView({ zoom: els.zoom.value / 100 }));
/**
 * Zoom so the image covers the whole square. Tall images (usually a person) keep their top,
 * so the crop takes shoulders rather than the head; wide ones stay centered.
 */
function fillView() {
  const side = prepared.width;
  const zoom = side / Math.max(1, Math.min(content.w, content.h));
  const dy = content.h > content.w ? (content.h * zoom - side) / 2 / side : 0;
  return { zoom, dx: 0, dy };
}
els.fit.addEventListener("click", () => { resetView(); drawFrame(); regen(); });
els.fill.addEventListener("click", () => { if (prepared) setView(fillView()); });
els.toolFrame.addEventListener("click", () => setTool("frame"));
new ResizeObserver(drawFrame).observe(els.cutoutPreview);

// ------------------------------------------------------------------ output

function card(label, sub, imgs, download, extraClass = "") {
  const el = document.createElement("article");
  el.className = `card ${extraClass}`;
  const half = () => {
    const span = document.createElement("span");
    const holder = imgs.length > 1 ? Object.assign(document.createElement("div"), { className: "tiles" }) : span;
    for (const src of imgs) holder.appendChild(Object.assign(document.createElement("img"), { src, alt: "" }));
    if (holder !== span) span.appendChild(holder);
    return span;
  };
  const pair = document.createElement("div");
  pair.className = "pair";
  pair.append(half(), half());

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.innerHTML = `<code></code><div class="row"><span class="sub"></span></div>`;
  meta.querySelector("code").textContent = label;
  meta.querySelector("code").title = label;
  meta.querySelector(".sub").textContent = sub;
  const a = Object.assign(document.createElement("a"), { href: download.url, download: download.name, textContent: "Download" });
  meta.querySelector(".row").append(a);

  el.append(pair, meta);
  // Swap the card in place rather than rebuilding the grid, so the page keeps its height and scroll.
  const old = els.grid.children[slot++];
  if (old) old.replaceWith(el);
  else els.grid.appendChild(el);
}

async function generate() {
  if (!bitmap) return;
  const id = ++run;
  // The previous cards stay up until this run replaces them, so their URLs live until it finishes.
  retired.push(...urls);
  urls = [];
  outputs = [];
  slot = 0;
  els.zip.disabled = true;

  const name = slugify(els.name.value || "emoji");
  // Background removal now happens only in the Edit panel, so the image is used as-is here.
  const prepareResult = prepare(bitmap, { bg: "none" });
  const { hires } = prepareResult;
  const bgNote = bitmap !== original ? "Using your edits." : "Using the original image.";
  prepared = hires;
  content = prepareResult.content;
  square = prepareResult.square;
  if (fillNext) { fillNext = false; setView(fillView()); clearTimeout(debounce); } // already rendering
  els.framing.hidden = false;
  drawFrame();
  const framed = frame(hires, view);
  const base = fit(framed, SIZE);

  // static
  const png = await toBytes(base);
  if (id !== run) return; // a newer run owns the grid now
  outputs.push({ name: `${name}.png`, data: png });
  card(`:${name}:`, kb(png.length), [objectUrl(png, "image/png")], { url: urls.at(-1), name: `${name}.png` });

  // big 2x2
  const big = fit(framed, SIZE * 2);
  const tiles = [];
  for (const [i, [x, y]] of [[0, 0], [1, 0], [0, 1], [1, 1]].entries()) {
    const t = new OffscreenCanvas(SIZE, SIZE);
    t.getContext("2d").drawImage(big, x * SIZE, y * SIZE, SIZE, SIZE, 0, 0, SIZE, SIZE);
    const data = await toBytes(t);
    tiles.push({ name: `${name}-big-${i + 1}.png`, data });
  }
  if (id !== run) return;
  outputs.push(...tiles);
  const tileUrls = tiles.map((t) => objectUrl(t.data, "image/png"));
  const bigZip = URL.createObjectURL(makeZip(tiles));
  urls.push(bigZip);
  card(`:${name}-big-1: to -4:`, "2x2 giant emoji", tileUrls, { url: bigZip, name: `${name}-big.zip` }, "big");

  // animated
  const fx = Object.entries(EFFECTS);
  for (const [i, [key, { make }]] of fx.entries()) {
    setStatus(`${bgNote} Making ${key}… (${i + 1}/${fx.length})`);
    await tick();
    if (id !== run) return;
    const { frames, ms } = make(base);
    const imgs = frames.map((f) => f.getContext("2d").getImageData(0, 0, SIZE, SIZE));
    const gif = encodeGifUnderLimit(imgs, ms);
    const file = `${name}-${key}.gif`;
    outputs.push({ name: file, data: gif });
    card(`:${name}-${key}:`, kb(gif.length), [objectUrl(gif, "image/gif")], { url: urls.at(-1), name: file });
  }

  if (id !== run) return;
  while (els.grid.children.length > slot) els.grid.lastElementChild.remove();
  retired.forEach(URL.revokeObjectURL);
  retired = [];
  setStatus(`${bgNote} ${outputs.length} files ready. Upload them in Slack under Add emoji.`);
  els.zip.disabled = false;
}

els.zip.addEventListener("click", () => {
  const name = slugify(els.name.value || "emoji");
  const url = URL.createObjectURL(makeZip(outputs.map((o) => ({ name: `${name}-emoji/${o.name}`, data: o.data }))));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${name}-emoji.zip` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

// ------------------------------------------------------------------ start

const src = new URLSearchParams(location.search).get("src");
if (src) useUrl(src);
