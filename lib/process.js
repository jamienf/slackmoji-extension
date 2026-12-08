// Image loading, white/black background removal, trimming and squaring.

const WORK_MAX = 512;

export function canvas(w, h) {
  const c = new OffscreenCanvas(w, h);
  return c;
}

export function ctx2d(c) {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

export async function loadBitmap(blob) {
  try {
    return await createImageBitmap(blob);
  } catch {
    // e.g. SVG: go through an <img>
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = canvas(img.naturalWidth || 512, img.naturalHeight || 512);
      ctx2d(c).drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function bgDistance(r, g, b, color) {
  return color === "white" ? 255 - Math.min(r, g, b) : Math.max(r, g, b);
}

function borderIndices(w, h) {
  const out = [];
  for (let x = 0; x < w; x++) out.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) out.push(y * w, y * w + w - 1);
  return out;
}

export function detectBackground(img, tolerance) {
  const { data, width: w, height: h } = img;
  const border = borderIndices(w, h);
  const clear = border.filter((p) => data[p * 4 + 3] < 250).length;
  if (clear / border.length > 0.5) return null; // already transparent
  for (const color of ["white", "black"]) {
    const hits = border.filter((p) => {
      const i = p * 4;
      return bgDistance(data[i], data[i + 1], data[i + 2], color) <= tolerance;
    }).length;
    if (hits / border.length >= 0.85) return color;
  }
  return null;
}

/** True when the image has an opaque border that isn't solid white/black, i.e. a photo-like background. */
export function hasBusyBackground(source, tolerance) {
  const scale = Math.min(1, 256 / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale)), h = Math.max(1, Math.round(source.height * scale));
  const c = canvas(w, h);
  const ctx = ctx2d(c);
  ctx.drawImage(source, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const border = borderIndices(w, h);
  const clear = border.filter((p) => img.data[p * 4 + 3] < 250).length;
  return clear / border.length <= 0.5 && !detectBackground(img, tolerance);
}

export function removeBackground(img, color, tolerance, everywhere) {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const dist = new Uint8Array(n);
  for (let p = 0; p < n; p++) dist[p] = bgDistance(data[p * 4], data[p * 4 + 1], data[p * 4 + 2], color);
  const bgLike = (p) => dist[p] <= tolerance;

  const region = new Uint8Array(n);
  if (everywhere) {
    for (let p = 0; p < n; p++) region[p] = bgLike(p) ? 1 : 0;
  } else {
    // flood fill from the edges
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    for (const p of borderIndices(w, h)) {
      if (!region[p] && bgLike(p)) { region[p] = 1; queue[tail++] = p; }
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const visit = (q) => { if (!region[q] && bgLike(q)) { region[q] = 1; queue[tail++] = q; } };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < n - w) visit(p + w);
    }
  }

  const bgVal = color === "white" ? 255 : 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (region[p]) { data[i + 3] = 0; continue; }
    const x = p % w;
    const edge = (x > 0 && region[p - 1]) || (x < w - 1 && region[p + 1]) ||
      (p >= w && region[p - w]) || (p < n - w && region[p + w]);
    if (!edge) continue;
    // soften the edge and remove the white/black fringe from antialiased pixels
    const a = Math.min(1, dist[p] / 160);
    const sa = Math.max(a, 1e-3);
    for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] - (1 - a) * bgVal) / sa;
    data[i + 3] = data[i + 3] * a;
  }
}

/**
 * Bounding box [x0, y0, x1, y1] of the visible content. Faint haze is ignored, and so are
 * isolated specks far smaller than the main shapes, so neither pads the emoji. Anything
 * attached to a real shape (hair, an antenna) is part of it and stays in.
 */
function contentBox(img) {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const solid = (p) => data[p * 4 + 3] > 32;
  const queue = new Int32Array(n);
  const blobs = []; // [area, x0, y0, x1, y1]
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || !solid(start)) continue;
    const b = [0, w, h, -1, -1];
    let head = 0, tail = 0;
    label[start] = blobs.length; queue[tail++] = start;
    while (head < tail) {
      const p = queue[head++], x = p % w, y = (p - x) / w;
      b[0]++;
      if (x < b[1]) b[1] = x; if (y < b[2]) b[2] = y; if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (label[q] === -1 && solid(q)) { label[q] = blobs.length; queue[tail++] = q; }
      }
    }
    blobs.push(b);
  }
  if (!blobs.length) return [0, 0, w - 1, h - 1];
  let largest = 0;
  for (const b of blobs) if (b[0] > largest) largest = b[0];
  const min = Math.min(16, largest), out = [w, h, -1, -1];
  for (const b of blobs) {
    if (b[0] < Math.max(min, largest * 0.005)) continue;
    out[0] = Math.min(out[0], b[1]); out[1] = Math.min(out[1], b[2]);
    out[2] = Math.max(out[2], b[3]); out[3] = Math.max(out[3], b[4]);
  }
  return out;
}

/**
 * Returns { hires: square OffscreenCanvas, removed: "white"|"black"|null, content: { w, h }, square: { x, y, side } }
 * (content = the visible image inside hires; square = where hires sits in the source image, in source pixels)
 */
export function prepare(source, { bg = "auto", tolerance = 30, everywhere = false } = {}) {
  const sw = source.width, sh = source.height;
  const scale = Math.min(1, WORK_MAX / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  const work = canvas(w, h);
  const wctx = ctx2d(work);
  wctx.drawImage(source, 0, 0, w, h);
  const img = wctx.getImageData(0, 0, w, h);

  let removed = null;
  if (bg !== "none") {
    const color = bg === "auto" ? detectBackground(img, tolerance) : bg;
    if (color) { removeBackground(img, color, tolerance, everywhere); removed = color; }
  }

  let [x0, y0, x1, y1] = contentBox(img);
  wctx.putImageData(img, 0, 0);
  const tw = x1 - x0 + 1, th = y1 - y0 + 1;

  // pad to a square; the framing step does any zooming or cropping
  const side = Math.max(tw, th);
  const hires = canvas(side, side);
  const ox = (side - tw) >> 1, oy = (side - th) >> 1;
  ctx2d(hires).drawImage(work, x0, y0, tw, th, ox, oy, tw, th);
  const square = { x: (x0 - ox) / scale, y: (y0 - oy) / scale, side: side / scale };
  return { hires, removed, content: { w: tw, h: th }, square };
}

export function fit(src, size) {
  const c = canvas(size, size);
  ctx2d(c).drawImage(src, 0, 0, size, size);
  return c;
}

/**
 * Re-frames a square canvas inside a same-size square: `zoom` scales the image about the
 * center (below 1 pads, above 1 crops) and `dx`/`dy` shift it by a fraction of the side.
 */
export function frame(src, { zoom = 1, dx = 0, dy = 0 } = {}, side = src.width) {
  const c = canvas(side, side);
  const w = side * zoom;
  ctx2d(c).drawImage(src, (side - w) / 2 + dx * side, (side - w) / 2 + dy * side, w, w);
  return c;
}
