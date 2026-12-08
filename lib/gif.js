// Minimal animated-GIF encoder: one shared palette (median cut), 1-bit transparency, LZW.

const TRANSPARENT = 255;

function medianCut(samples, count, maxColors) {
  const idx = new Uint32Array(count);
  for (let i = 0; i < count; i++) idx[i] = i;
  const boxes = [{ start: 0, end: count }];

  const range = (box) => {
    let best = -1, ch = 0;
    for (let c = 0; c < 3; c++) {
      let lo = 255, hi = 0;
      for (let i = box.start; i < box.end; i++) {
        const v = samples[idx[i] * 3 + c];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo > best) { best = hi - lo; ch = c; }
    }
    return { size: best, ch };
  };

  while (boxes.length < maxColors) {
    let pick = -1, pickRange = null, bestScore = 0;
    for (let b = 0; b < boxes.length; b++) {
      const box = boxes[b];
      if (box.end - box.start < 2) continue;
      const r = box.range || (box.range = range(box));
      const score = r.size * Math.sqrt(box.end - box.start);
      if (r.size > 0 && score > bestScore) { bestScore = score; pick = b; pickRange = r; }
    }
    if (pick < 0) break;
    const box = boxes[pick];
    const c = pickRange.ch;
    const sub = Array.from(idx.subarray(box.start, box.end)).sort((a, b) => samples[a * 3 + c] - samples[b * 3 + c]);
    idx.set(sub, box.start);
    const mid = box.start + (sub.length >> 1);
    boxes.splice(pick, 1, { start: box.start, end: mid }, { start: mid, end: box.end });
  }

  return boxes.map((box) => {
    let r = 0, g = 0, b = 0;
    for (let i = box.start; i < box.end; i++) {
      const s = idx[i] * 3;
      r += samples[s]; g += samples[s + 1]; b += samples[s + 2];
    }
    const n = box.end - box.start || 1;
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  });
}

function buildPalette(frames, maxColors) {
  let opaque = 0;
  for (const f of frames) for (let i = 3; i < f.data.length; i += 4) if (f.data[i] >= 128) opaque++;
  const step = Math.max(1, Math.ceil(opaque / 40000));
  const samples = new Uint8Array(Math.ceil(opaque / step) * 3 + 3);
  let n = 0, seen = 0;
  for (const f of frames) {
    const d = f.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      if (seen++ % step) continue;
      samples[n * 3] = d[i]; samples[n * 3 + 1] = d[i + 1]; samples[n * 3 + 2] = d[i + 2];
      n++;
    }
  }
  if (n === 0) return [[0, 0, 0]];
  return medianCut(samples, n, Math.min(maxColors, 255));
}

function indexFrames(frames, palette) {
  const cache = new Int16Array(1 << 18).fill(-1);
  const pr = palette.map((p) => p[0]), pg = palette.map((p) => p[1]), pb = palette.map((p) => p[2]);
  return frames.map((f) => {
    const d = f.data;
    const out = new Uint8Array(f.width * f.height);
    for (let p = 0, i = 0; i < d.length; i += 4, p++) {
      if (d[i + 3] < 128) { out[p] = TRANSPARENT; continue; }
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      let best = cache[key];
      if (best < 0) {
        let bestD = Infinity;
        for (let c = 0; c < pr.length; c++) {
          const dr = r - pr[c], dg = g - pg[c], db = b - pb[c];
          const dist = dr * dr + dg * dg + db * db;
          if (dist < bestD) { bestD = dist; best = c; }
        }
        cache[key] = best;
      }
      out[p] = best;
    }
    return out;
  });
}

class ByteWriter {
  constructor() { this.buf = new Uint8Array(1 << 16); this.len = 0; }
  byte(b) {
    if (this.len === this.buf.length) {
      const nb = new Uint8Array(this.buf.length * 2); nb.set(this.buf); this.buf = nb;
    }
    this.buf[this.len++] = b;
  }
  u16(v) { this.byte(v & 0xff); this.byte((v >> 8) & 0xff); }
  str(s) { for (const ch of s) this.byte(ch.charCodeAt(0)); }
  bytes(arr) { for (const b of arr) this.byte(b); }
  result() { return this.buf.slice(0, this.len); }
}

function lzw(indices, w) {
  const minCode = 8, clear = 256, eoi = 257;
  let codeSize = minCode + 1, next = eoi + 1;
  let table = new Map();
  const block = [];
  let cur = 0, curBits = 0;
  const emit = (code) => {
    cur |= code << curBits; curBits += codeSize;
    while (curBits >= 8) {
      block.push(cur & 0xff);
      if (block.length === 255) { w.byte(255); w.bytes(block); block.length = 0; }
      cur >>>= 8; curBits -= 8;
    }
  };

  w.byte(minCode);
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = table.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      next = eoi + 1; codeSize = minCode + 1; table = new Map();
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (curBits > 0) block.push(cur & 0xff);
  if (block.length) { w.byte(block.length); w.bytes(block); }
  w.byte(0);
}

/** frames: ImageData[] (all the same size). Returns Uint8Array of a looping GIF. */
export function encodeGif(frames, delayMs, maxColors = 255) {
  const { width, height } = frames[0];
  const palette = buildPalette(frames, maxColors);
  const indexed = indexFrames(frames, palette);
  const w = new ByteWriter();

  w.str("GIF89a");
  w.u16(width); w.u16(height);
  w.byte(0xf7); w.byte(TRANSPARENT); w.byte(0);
  for (let i = 0; i < 256; i++) {
    const c = palette[i] || [0, 0, 0];
    w.byte(c[0]); w.byte(c[1]); w.byte(c[2]);
  }
  // loop forever
  w.bytes([0x21, 0xff, 0x0b]); w.str("NETSCAPE2.0"); w.bytes([3, 1, 0, 0, 0]);

  const delay = Math.max(2, Math.round(delayMs / 10));
  for (const px of indexed) {
    w.bytes([0x21, 0xf9, 4, (2 << 2) | 1]); w.u16(delay); w.byte(TRANSPARENT); w.byte(0);
    w.byte(0x2c); w.u16(0); w.u16(0); w.u16(width); w.u16(height); w.byte(0);
    lzw(px, w);
  }
  w.byte(0x3b);
  return w.result();
}

/** Encode under Slack's limit, giving up colors, then frames, if needed. */
export function encodeGifUnderLimit(frames, delayMs, maxBytes = 128 * 1024) {
  let data;
  for (let step = 0; step < 4; step++) {
    const drop = step >= 2 && frames.length > 6;
    const fr = drop ? frames.filter((_, i) => i % 2 === 0) : frames;
    data = encodeGif(fr, drop ? delayMs * 2 : delayMs, [255, 96, 64, 32][step]);
    if (data.length <= maxBytes) break;
  }
  return data;
}
