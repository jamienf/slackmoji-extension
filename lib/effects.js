// Animated effects. Each takes the 128x128 base canvas and returns { frames: OffscreenCanvas[], ms }.
import { canvas, ctx2d } from "./process.js";

export const SIZE = 128;
const TAU = Math.PI * 2;

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const uniform = (r, lo, hi) => lo + (hi - lo) * r();

/** Draw base onto a fresh canvas with scale / squash / offset / rotation (degrees, CCW like PIL). */
function place(base, { scale = 1, sx = 1, sy = 1, dx = 0, dy = 0, angle = 0, anchor = "center", flip = false, flipv = false } = {}) {
  const c = canvas(SIZE, SIZE);
  const ctx = ctx2d(c);
  const w = Math.max(1, SIZE * scale * sx), h = Math.max(1, SIZE * scale * sy);
  const x = (SIZE - w) / 2 + dx;
  const y = { center: (SIZE - h) / 2, bottom: SIZE - h, top: 2 }[anchor] + dy;
  if (angle) {
    const [px, py] = { center: [SIZE / 2, SIZE / 2], bottom: [SIZE / 2, SIZE - 2], top: [SIZE / 2, 2] }[anchor];
    ctx.translate(px, py);
    ctx.rotate((-angle * Math.PI) / 180);
    ctx.translate(-px, -py);
  }
  ctx.translate(x + (flip ? w : 0), y + (flipv ? h : 0));
  ctx.scale(flip ? -1 : 1, flipv ? -1 : 1);
  ctx.drawImage(base, 0, 0, w, h);
  return c;
}

function tint(src, [r, g, b], strength) {
  const c = canvas(SIZE, SIZE);
  const ctx = ctx2d(c);
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, SIZE, SIZE);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    const k = 255 * (0.35 + 0.9 * lum) * strength;
    d[i] = d[i] * (1 - strength) + r * k;
    d[i + 1] = d[i + 1] * (1 - strength) + g * k;
    d[i + 2] = d[i + 2] * (1 - strength) + b * k;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function hue(t) {
  const h = ((t % 1) + 1) % 1 * 6;
  const i = Math.floor(h), f = h - i;
  return [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]][i % 6];
}

const range = (n) => Array.from({ length: n }, (_, i) => i);
const wave = (n) => range(n).map((i) => (TAU * i) / n);

function copy(src) {
  const c = canvas(SIZE, SIZE);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}
const pixels = (c) => c.getContext("2d").getImageData(0, 0, SIZE, SIZE);
function fromPixels(img) {
  const c = canvas(SIZE, SIZE);
  ctx2d(c).putImageData(img, 0, 0);
  return c;
}
const lerpColor = (a, b, t) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`;

function circle(ctx, x, y, r, fill, stroke) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(r, 0.5), 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
}
function polygon(ctx, pts, fill) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}
function heart(ctx, x, y, s, color) {
  circle(ctx, x - s / 2, y - s / 4, s / 2, color);
  circle(ctx, x + s / 2, y - s / 4, s / 2, color);
  polygon(ctx, [[x - s * 0.95, y - s * 0.1], [x + s * 0.95, y - s * 0.1], [x, y + s]], color);
}
function scatterOutside(r, k, minDist) {
  const pts = [];
  while (pts.length < k) {
    const x = uniform(r, 8, SIZE - 8), y = uniform(r, 8, SIZE - 8);
    if (Math.hypot(x - SIZE / 2, y - SIZE / 2) >= minDist) pts.push([x, y]);
  }
  return pts;
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const CONFETTI = ["#ff4646", "#ffbe28", "#46c85a", "#3c96ff", "#be5aff", "#ff6ec8"];

export const EFFECTS = {
  intensifies: {
    desc: "shaky jitter",
    make(base) {
      const r = rng(7);
      return { frames: range(12).map(() => place(base, { scale: 0.94, dx: uniform(r, -4, 4), dy: uniform(r, -4, 4) })), ms: 30 };
    },
  },
  hyper: {
    desc: "intensifies + rainbow, extra unhinged",
    make(base) {
      const r = rng(11), n = 12;
      return { frames: range(n).map((i) => tint(place(base, { scale: 0.9, dx: uniform(r, -6, 6), dy: uniform(r, -6, 6) }), hue(i / n), 0.6)), ms: 30 };
    },
  },
  rainbow: {
    desc: "cycles through rainbow tints",
    make(base) {
      const n = 12;
      return { frames: range(n).map((i) => tint(base, hue(i / n), 0.55)), ms: 60 };
    },
  },
  party: {
    desc: "rainbow + dancing sway",
    make(base) {
      const n = 10;
      return {
        frames: range(n).map((i) => {
          const t = (TAU * i) / n;
          const f = place(base, { scale: 0.86, dx: 7 * Math.sin(t), dy: -6 * Math.abs(Math.cos(t)) + 4, angle: 10 * Math.sin(t), anchor: "bottom" });
          return tint(f, hue(i / n), 0.6);
        }),
        ms: 50,
      };
    },
  },
  train: {
    desc: "scrolls sideways; post several in a row",
    make(base) {
      const n = 16, s = Math.round(SIZE * 0.85);
      return {
        frames: range(n).map((i) => {
          const c = canvas(SIZE, SIZE);
          const ctx = ctx2d(c);
          const off = -Math.round((i * SIZE) / n);
          const bob = -Math.round(2 * Math.abs(Math.sin(((TAU * i) / n) * 2)));
          for (const x of [off, off + SIZE]) ctx.drawImage(base, x + (SIZE - s) / 2, SIZE - s + bob, s, s);
          return c;
        }),
        ms: 40,
      };
    },
  },
  spin: {
    desc: "full clockwise rotation",
    make(base) {
      const n = 16;
      return { frames: range(n).map((i) => place(base, { scale: 0.9, angle: (-360 * i) / n })), ms: 40 };
    },
  },
  bounce: {
    desc: "hops with a squash on landing",
    make(base) {
      const n = 14;
      return {
        frames: range(n).map((i) => {
          const h = Math.abs(Math.sin((Math.PI * i) / n));
          const squash = h < 0.2;
          return place(base, { scale: 0.72, sx: squash ? 1.15 : 1, sy: squash ? 0.85 : 1, dy: -h * SIZE * 0.26, anchor: "bottom" });
        }),
        ms: 40,
      };
    },
  },
  pulse: {
    desc: "heartbeat throb",
    make(base) {
      const n = 10;
      return { frames: range(n).map((i) => place(base, { scale: 0.8 + 0.2 * Math.sin((Math.PI * i) / n) ** 2 })), ms: 60 };
    },
  },
  jam: {
    desc: "head-bob dancing",
    make(base) {
      const n = 8;
      return {
        frames: range(n).map((i) => {
          const t = (TAU * i) / n;
          return place(base, { scale: 0.88, angle: 14 * Math.sin(t), dy: -5 * Math.abs(Math.sin(t)) - 2, anchor: "bottom" });
        }),
        ms: 70,
      };
    },
  },
  wave: {
    desc: "ripples like a flag",
    make(base) {
      const n = 12, src = place(base, { scale: 0.84 });
      return {
        frames: range(n).map((i) => {
          const c = canvas(SIZE, SIZE);
          const ctx = ctx2d(c);
          ctx.imageSmoothingEnabled = false;
          for (let x = 0; x < SIZE; x++) {
            const shift = Math.round(6 * (0.3 + (0.7 * x) / SIZE) * Math.sin(TAU * ((x / SIZE) * 1.2 - i / n)));
            ctx.drawImage(src, x, 0, 1, SIZE, x, shift, 1, SIZE);
          }
          return c;
        }),
        ms: 60,
      };
    },
  },
  coin: {
    desc: "flips like a spinning coin",
    make(base) {
      const n = 18;
      return {
        frames: range(n).map((i) => {
          const c = Math.cos((TAU * i) / n);
          return place(base, { scale: 0.9, sx: Math.max(Math.abs(c), 0.04), flip: c < 0 });
        }),
        ms: 40,
      };
    },
  },
  peek: {
    desc: "peeks up from the bottom edge",
    make(base) {
      const hidden = SIZE, up = SIZE * 0.45;
      const path = [
        ...range(4).map(() => hidden),
        ...range(5).map((k) => hidden + ((up - hidden) * (k + 1)) / 5),
        ...range(10).map(() => up),
        ...range(4).map((k) => up + ((hidden - up) * (k + 1)) / 4),
      ];
      return { frames: path.map((y) => place(base, { dy: y })), ms: 60 };
    },
  },
  zoom: {
    desc: "rushes toward you",
    make(base) {
      return { frames: range(14).map((i) => place(base, { scale: 0.08 * 1.3 ** i })), ms: 50 };
    },
  },
  alarm: {
    desc: "flashing red alert",
    make(base) {
      return {
        frames: range(8).map((i) => {
          const f = place(base, { scale: 0.92, dx: i % 2 ? 2 : -2 });
          return i % 4 < 2 ? tint(f, [1, 0.1, 0.1], 0.65) : f;
        }),
        ms: 90,
      };
    },
  },
  nope: {
    desc: "shakes its head no",
    make: (base) => ({ frames: wave(8).map((t) => place(base, { scale: 0.9, dx: 10 * Math.sin(t), angle: 3 * Math.sin(t) })), ms: 50 }),
  },
  nod: {
    desc: "nods yes",
    make: (base) => ({ frames: wave(8).map((t) => place(base, { scale: 0.9, dy: 6 * Math.sin(t), sy: 1 - 0.04 * Math.sin(t) })), ms: 60 }),
  },
  jelly: {
    desc: "wobbly squash and stretch",
    make: (base) => ({
      frames: wave(12).map((t) => place(base, { scale: 0.88, sx: 1 + 0.12 * Math.sin(t), sy: 1 - 0.12 * Math.sin(t), anchor: "bottom" })),
      ms: 50,
    }),
  },
  swing: {
    desc: "swings like a pendulum",
    make: (base) => ({ frames: wave(12).map((t) => place(base, { scale: 0.82, angle: 20 * Math.sin(t), anchor: "top" })), ms: 60 }),
  },
  float: {
    desc: "gently levitates",
    make: (base) => ({ frames: wave(16).map((t) => place(base, { scale: 0.82, dy: 7 * Math.sin(t), angle: 4 * Math.sin(t + 1) })), ms: 70 }),
  },
  roll: {
    desc: "rolls across like a ball",
    make(base) {
      const n = 16;
      return {
        frames: range(n).map((i) => {
          const rot = place(base, { scale: 0.8, angle: (-360 * i) / n });
          const c = canvas(SIZE, SIZE);
          const ctx = ctx2d(c);
          const dx = Math.round((i * SIZE) / n);
          ctx.drawImage(rot, dx, 0);
          ctx.drawImage(rot, dx - SIZE, 0);
          return c;
        }),
        ms: 40,
      };
    },
  },
  flip: {
    desc: "flips head over heels",
    make: (base) => ({
      frames: wave(18).map((t) => {
        const c = Math.cos(t);
        return place(base, { scale: 0.9, sy: Math.max(Math.abs(c), 0.04), flipv: c < 0 });
      }),
      ms: 40,
    }),
  },
  pop: {
    desc: "pops in with a bounce",
    make(base) {
      const scales = [0.1, 0.45, 0.85, 1.12, 1.16, 1.0, 0.94, 1.0, ...range(10).map(() => 1), 0.7, 0.3];
      return { frames: scales.map((s) => place(base, { scale: 0.86 * s })), ms: 50 };
    },
  },
  bonk: {
    desc: "gets squashed flat, springs back",
    make(base) {
      const one = [1, 1];
      const seq = [one, one, one, [1.3, 0.45], [1.2, 0.6], [1.05, 0.85], [0.95, 1.08], [1.02, 0.97], ...range(7).map(() => one)];
      return { frames: seq.map(([sx, sy]) => place(base, { scale: 0.85, sx, sy, anchor: "bottom" })), ms: 60 };
    },
  },
  vortex: {
    desc: "spirals into the void and back",
    make(base) {
      const n = 20;
      return {
        frames: range(n).map((i) => place(base, { scale: 0.05 + 0.85 * (0.5 + 0.5 * Math.cos((TAU * i) / n)), angle: (-720 * i) / n })),
        ms: 40,
      };
    },
  },
  fire: {
    desc: "on fire",
    make(base) {
      const r = rng(3), n = 12;
      const flames = range(44).map(() => [uniform(r, 0.04, 0.96) * SIZE, r(), uniform(r, 10, 19)]);
      const body = place(base, { scale: 0.72, anchor: "bottom", dy: -4 });
      const draw = (ctx, i, front) => flames.forEach(([x0, p, r0], j) => {
        if (front && j % 3) return;
        const h = (i / n + p) % 1;
        if (front && h > 0.3) return;
        const y = SIZE + 6 - h * SIZE * (front ? 0.5 : 1);
        const rad = r0 * (1 - h * 0.85) * (front ? 0.7 : 1);
        const x = x0 + 4 * Math.sin(TAU * (h * 2 + p));
        circle(ctx, x, y, rad, lerpColor([255, 235, 110], [225, 35, 15], h));
      });
      return {
        frames: range(n).map((i) => {
          const c = canvas(SIZE, SIZE);
          const ctx = ctx2d(c);
          draw(ctx, i, false);
          ctx.drawImage(body, 0, 0);
          draw(ctx, i, true);
          return c;
        }),
        ms: 60,
      };
    },
  },
  sparkle: {
    desc: "twinkling sparkles",
    make(base) {
      const r = rng(9), n = 12;
      const stars = scatterOutside(r, 7, 38).map(([x, y]) => [x, y, r(), uniform(r, 7, 12)]);
      const body = place(base, { scale: 0.8 });
      return {
        frames: range(n).map((i) => {
          const c = copy(body);
          const ctx = ctx2d(c);
          for (const [x, y, p, r0] of stars) {
            const s = Math.sin(Math.PI * ((i / n + p) % 1));
            if (s < 0.15) continue;
            const R = r0 * s, q = R * 0.25;
            polygon(ctx, [[x, y - R], [x + q, y - q], [x + R, y], [x + q, y + q], [x, y + R], [x - q, y + q], [x - R, y], [x - q, y - q]], "#ffd73c");
            circle(ctx, x, y, q, "#fff");
          }
          return c;
        }),
        ms: 70,
      };
    },
  },
  love: {
    desc: "floating hearts",
    make(base) {
      const r = rng(4), n = 16, k = 7;
      const hearts = range(k).map((j) => [uniform(r, 10, SIZE - 10), j / k + uniform(r, 0, 0.08), uniform(r, 8, 13), pick(r, ["#ff3c6e", "#ff6ea0", "#e61e46"])]);
      const body = place(base, { scale: 0.8 });
      return {
        frames: range(n).map((i) => {
          const c = copy(body);
          const ctx = ctx2d(c);
          for (const [x0, p, s, col] of hearts) {
            const h = (i / n + p) % 1;
            heart(ctx, x0 + 5 * Math.sin(TAU * (h + p)), SIZE + 12 - h * (SIZE + 24), s, col);
          }
          return c;
        }),
        ms: 60,
      };
    },
  },
  confetti: {
    desc: "confetti shower",
    make(base) {
      const r = rng(12), n = 16;
      const bits = range(30).map(() => [uniform(r, 0, SIZE), r(), pick(r, [1, 2]), pick(r, CONFETTI), uniform(r, 3, 5), uniform(r, 6, 9), pick(r, [-1, 1, 2])]);
      const body = place(base, { scale: 0.85 });
      return {
        frames: range(n).map((i) => {
          const c = copy(body);
          const ctx = ctx2d(c);
          for (const [x, p, speed, col, w, h, spin] of bits) {
            const y = (((i / n) * speed + p) % 1) * (SIZE + 16) - 8;
            const a = TAU * ((i / n) * spin + p), ca = Math.cos(a), sa = Math.sin(a);
            polygon(ctx, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([px, py]) => [x + px * ca - py * sa, y + px * sa + py * ca]), col);
          }
          return c;
        }),
        ms: 50,
      };
    },
  },
  snow: {
    desc: "falling snow",
    make(base) {
      const r = rng(21), n = 16;
      const flakes = range(28).map(() => [uniform(r, 0, SIZE), r(), uniform(r, 1.5, 3)]);
      const body = place(base, { scale: 0.85 });
      return {
        frames: range(n).map((i) => {
          const c = copy(body);
          const ctx = ctx2d(c);
          for (const [x0, p, rad] of flakes) {
            const y = ((i / n + p) % 1) * (SIZE + 8) - 4;
            circle(ctx, x0 + 4 * Math.sin(TAU * (i / n + p)), y, rad, "#ebf3ff", "#96afcd");
          }
          return c;
        }),
        ms: 70,
      };
    },
  },
  glitch: {
    desc: "digital glitch",
    make(base) {
      const r = rng(5);
      const src = pixels(place(base, { scale: 0.9 })).data;
      const at = (x, y) => (y * SIZE + ((x % SIZE) + SIZE) % SIZE) * 4;
      return {
        frames: range(10).map((i) => {
          const out = new ImageData(new Uint8ClampedArray(src), SIZE, SIZE);
          if (![1, 2, 5, 7, 8].includes(i)) return fromPixels(out);
          const d = out.data, k = pick(r, [2, 3, 4]);
          for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
            const o = at(x, y), rt = at(x - k, y), lf = at(x + k, y);
            d[o] = src[rt];
            d[o + 2] = src[lf + 2];
            d[o + 3] = Math.max(src[o + 3], src[rt + 3], src[lf + 3]);
          }
          const slices = 2 + Math.floor(r() * 3);
          for (let s = 0; s < slices; s++) {
            const y0 = Math.floor(r() * (SIZE - 10)), h = 3 + Math.floor(r() * 12), sh = Math.floor(r() * 21) - 10;
            for (let y = y0; y < Math.min(SIZE, y0 + h); y++) {
              const row = d.slice(y * SIZE * 4, (y + 1) * SIZE * 4);
              for (let x = 0; x < SIZE; x++) {
                const from = (((x - sh) % SIZE) + SIZE) % SIZE;
                for (let c = 0; c < 4; c++) d[(y * SIZE + x) * 4 + c] = row[from * 4 + c];
              }
            }
          }
          return fromPixels(out);
        }),
        ms: 70,
      };
    },
  },
  shine: {
    desc: "a shiny glint sweeps across",
    make(base) {
      const src = pixels(place(base, { scale: 0.9 })).data;
      return {
        frames: range(16).map((i) => {
          const out = new ImageData(new Uint8ClampedArray(src), SIZE, SIZE);
          if (i < 10) {
            const pos = -40 + (i * (2 * SIZE + 80)) / 9, d = out.data;
            for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
              const b = Math.max(0, 1 - Math.abs(x + y - pos) / 14) * 0.85;
              if (!b) continue;
              const o = (y * SIZE + x) * 4;
              for (let c = 0; c < 3; c++) d[o + c] += (255 - d[o + c]) * b;
            }
          }
          return fromPixels(out);
        }),
        ms: 50,
      };
    },
  },
  melt: {
    desc: "melts down and resets",
    make(base) {
      const src = pixels(place(base, { scale: 0.74, dy: -SIZE * 0.12 })).data;
      const k = range(SIZE).map((x) => 0.25 + 0.55 * Math.min(1, Math.max(0, 0.5 + 0.3 * Math.sin(x * 0.13 + 1) + 0.2 * Math.sin(x * 0.31 + 2))));
      const progress = [0, 0, 0, ...range(12).map((j) => (j + 1) / 12), 1, 1, 1, 1, 0.66, 0.33];
      return {
        frames: progress.map((p) => {
          const out = new ImageData(SIZE, SIZE), d = out.data;
          for (let x = 0; x < SIZE; x++) {
            const f = 1 + k[x] * p;
            for (let y = 0; y < SIZE; y++) {
              const sy = Math.min(SIZE - 1, Math.floor(y / f));
              const o = (y * SIZE + x) * 4, s = (sy * SIZE + x) * 4;
              d[o] = src[s]; d[o + 1] = src[s + 1]; d[o + 2] = src[s + 2]; d[o + 3] = src[s + 3];
            }
          }
          return fromPixels(out);
        }),
        ms: 70,
      };
    },
  },
  drunk: {
    desc: "woozy double vision",
    make: (base) => ({
      frames: wave(16).map((t) => {
        const c = tint(place(base, { scale: 0.84, dx: 11 * Math.sin(t + 1.6), dy: 3 * Math.cos(t), angle: 10 * Math.sin(t + 1) }), [0.55, 0.75, 1], 0.5);
        ctx2d(c).drawImage(place(base, { scale: 0.84, dx: 4 * Math.sin(t), angle: 8 * Math.sin(t) }), 0, 0);
        return c;
      }),
      ms: 70,
    }),
  },
  pixel: {
    desc: "pixelates in and out",
    make: (base) => ({
      frames: [1, 1, 1, 1, 2, 4, 8, 16, 16, 8, 4, 2].map((b) => {
        if (b === 1) return copy(base);
        const small = canvas(SIZE / b, SIZE / b);
        ctx2d(small).drawImage(base, 0, 0, SIZE / b, SIZE / b);
        const c = canvas(SIZE, SIZE);
        const ctx = c.getContext("2d");
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(small, 0, 0, SIZE, SIZE);
        return c;
      }),
      ms: 80,
    }),
  },
};
