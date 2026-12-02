/**
 * Region-based vector reconstruction.
 *
 * The contour tracer (VTracer) is good at crisp, high-contrast artwork but
 * flattens the smooth gradients of a 3D render into single colours. This
 * engine works the other way round: it clusters the crop into a small palette,
 * traces each colour region with marching squares, and — where the region is a
 * smooth ramp — replaces the flat fill with a fitted **linear gradient**.
 *
 * The result is genuine, editable vector geometry that keeps the render's
 * soft lighting instead of banding it away.
 */
import type { LayerInfo } from '../../shared/types';
import type { SegmentedObject } from './segment';
import { classifyRole, escapeXml, type Role } from './svg';

/* ------------------------------------------------------------------ colour */

function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function srgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const x = (lr * 0.4124 + lg * 0.3576 + lb * 0.1805) / 0.95047;
  const y = lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
  const z = (lr * 0.0193 + lg * 0.1192 + lb * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

export interface Palette {
  rgb: [number, number, number][];
  lab: [number, number, number][];
}

/** k-means in Lab space over the foreground pixels. */
export function buildPalette(seg: SegmentedObject, k: number): Palette {
  const { width, height } = seg;
  const samples: [number, number, number][] = [];
  const stride = Math.max(1, Math.floor(Math.sqrt((width * height) / 24000)));
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const i = y * width + x;
      if (!seg.rgba[i * 4 + 3]) continue;
      samples.push(srgbToLab(seg.rgba[i * 4], seg.rgba[i * 4 + 1], seg.rgba[i * 4 + 2]));
    }
  }
  if (!samples.length) return { rgb: [[128, 128, 128]], lab: [[53, 0, 0]] };
  const kk = Math.max(2, Math.min(k, samples.length));
  const rand = mulberry32(0x5eed);
  // k-means++ seeding.
  const centroids: [number, number, number][] = [samples[Math.floor(rand() * samples.length)]];
  while (centroids.length < kk) {
    const dists = samples.map((s) => {
      let best = Infinity;
      for (const c of centroids) {
        const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2;
        if (d < best) best = d;
      }
      return best;
    });
    const total = dists.reduce((a, b) => a + b, 0) || 1;
    let target = rand() * total;
    let picked = samples.length - 1;
    for (let i = 0; i < dists.length; i += 1) {
      target -= dists[i];
      if (target <= 0) {
        picked = i;
        break;
      }
    }
    centroids.push(samples[picked]);
  }
  for (let iter = 0; iter < 12; iter += 1) {
    const sums = centroids.map(() => [0, 0, 0, 0]);
    for (const s of samples) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c += 1) {
        const d = (s[0] - centroids[c][0]) ** 2 + (s[1] - centroids[c][1]) ** 2 + (s[2] - centroids[c][2]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      sums[best][0] += s[0];
      sums[best][1] += s[1];
      sums[best][2] += s[2];
      sums[best][3] += 1;
    }
    for (let c = 0; c < centroids.length; c += 1) {
      if (sums[c][3] > 0) {
        centroids[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
      }
    }
  }
  const rgb = centroids.map(([L, A, B]) => labToSrgb(L, A, B));
  return { rgb, lab: centroids };
}

function labToSrgb(L: number, A: number, B: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + A / 500;
  const fz = fy - B / 200;
  const finv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = finv(fx) * 0.95047;
  const y = finv(fy);
  const z = finv(fz) * 1.08883;
  let r = x * 3.2406 + y * -1.5372 + z * -0.4986;
  let g = x * -0.9689 + y * 1.8758 + z * 0.0415;
  let b = x * 0.0557 + y * -0.204 + z * 1.057;
  const gamma = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  r = gamma(r);
  g = gamma(g);
  b = gamma(b);
  return [r, g, b];
}

/**
 * 3×3 per-channel median on an RGBA buffer. Allocation-free (a reused 9-slot
 * scratch with an insertion sort) because this runs once per pixel.
 */
function median3(rgba: Uint8Array | Buffer, width: number, height: number): Buffer {
  const out = Buffer.alloc(width * height * 4);
  const scratch = new Uint8Array(9);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      const di = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        let n = 0;
        for (let ny = y0; ny <= y1; ny += 1) {
          const row = ny * width;
          for (let nx = x0; nx <= x1; nx += 1) scratch[n++] = rgba[(row + nx) * 4 + c];
        }
        for (let i = 1; i < n; i += 1) {
          const value = scratch[i];
          let j = i - 1;
          while (j >= 0 && scratch[j] > value) {
            scratch[j + 1] = scratch[j];
            j -= 1;
          }
          scratch[j + 1] = value;
        }
        out[di + c] = scratch[n >> 1];
      }
      out[di + 3] = rgba[di + 3];
    }
  }
  return out;
}

/* ----------------------------------------------------------------- regions */

export interface RegionBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface QuantizedRegion {
  label: number;
  color: [number, number, number];
  mask: Uint8Array;
  area: number;
  bbox: RegionBox;
}

function assignLabels(seg: SegmentedObject, palette: Palette): Uint8Array {
  const { width, height } = seg;
  const labels = new Uint8Array(width * height).fill(255);
  const cache = new Map<number, number>();
  for (let i = 0; i < width * height; i += 1) {
    if (!seg.rgba[i * 4 + 3]) continue;
    const key = (seg.rgba[i * 4] << 16) | (seg.rgba[i * 4 + 1] << 8) | seg.rgba[i * 4 + 2];
    let label = cache.get(key);
    if (label === undefined) {
      const [L, A, B] = srgbToLab(seg.rgba[i * 4], seg.rgba[i * 4 + 1], seg.rgba[i * 4 + 2]);
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < palette.lab.length; c += 1) {
        const d = (palette.lab[c][0] - L) ** 2 + (palette.lab[c][1] - A) ** 2 + (palette.lab[c][2] - B) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      label = best;
      cache.set(key, label);
    }
    labels[i] = label;
  }
  return labels;
}

/** Majority filter on the label map (removes salt-and-pepper labels). */
function smoothLabels(labels: Uint8Array, width: number, height: number, passes: number): void {
  for (let p = 0; p < passes; p += 1) {
    const out = Uint8Array.from(labels);
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x;
        if (labels[i] === 255) continue;
        const counts = new Map<number, number>();
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const l = labels[(y + dy) * width + (x + dx)];
            if (l === 255) continue;
            counts.set(l, (counts.get(l) ?? 0) + 1);
          }
        }
        let best = labels[i];
        let bestN = 0;
        for (const [l, n] of counts) {
          if (n > bestN) {
            bestN = n;
            best = l;
          }
        }
        out[i] = best;
      }
    }
    labels.set(out);
  }
}

/** Reassign components smaller than `minArea` to their dominant neighbour. */
function dropSmallRegions(labels: Uint8Array, width: number, height: number, minArea: number): void {
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const members = new Int32Array(width * height);
  for (let start = 0; start < width * height; start += 1) {
    if (labels[start] === 255 || seen[start]) continue;
    const label = labels[start];
    let sp = 0;
    let count = 0;
    seen[start] = 1;
    stack[sp++] = start;
    while (sp > 0) {
      const i = stack[--sp];
      members[count++] = i;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (!seen[ni] && labels[ni] === label) {
            seen[ni] = 1;
            stack[sp++] = ni;
          }
        }
      }
    }
    if (count >= minArea) continue;
    const votes = new Map<number, number>();
    for (let k = 0; k < count; k += 1) {
      const i = members[k];
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const l = labels[ny * width + nx];
          if (l !== label && l !== 255) votes.set(l, (votes.get(l) ?? 0) + 1);
        }
      }
    }
    let best = 255;
    let bestN = 0;
    for (const [l, n] of votes) if (n > bestN) { bestN = n; best = l; }
    if (best !== 255) for (let k = 0; k < count; k += 1) labels[members[k]] = best;
  }
}

/* ------------------------------------------------------- marching squares */

type Point = [number, number];
type EdgeName = 'T' | 'R' | 'B' | 'L';

/** Marching-squares segment table (case → pairs of crossed cell edges). */
const MARCHING_TABLE: Record<number, [EdgeName, EdgeName][]> = {
  0: [],
  1: [['L', 'B']],
  2: [['B', 'R']],
  3: [['L', 'R']],
  4: [['T', 'R']],
  5: [['T', 'L'], ['B', 'R']],
  6: [['T', 'B']],
  7: [['T', 'L']],
  8: [['T', 'L']],
  9: [['T', 'B']],
  10: [['T', 'R'], ['L', 'B']],
  11: [['T', 'R']],
  12: [['L', 'R']],
  13: [['B', 'R']],
  14: [['L', 'B']],
  15: [],
};

function cellCoord(x: number, y: number, edge: EdgeName): Point {
  switch (edge) {
    case 'T':
      return [x + 0.5, y];
    case 'R':
      return [x + 1, y + 0.5];
    case 'B':
      return [x + 0.5, y + 1];
    default:
      return [x, y + 0.5];
  }
}

/** Separable box blur of a 0/1 mask into a float coverage field. */
export function coverageField(mask: Uint8Array, width: number, height: number, radiusIn: number): Float32Array {
  const field = Float32Array.from(mask, (v) => v);
  const radius = Number.isFinite(radiusIn) ? Math.round(radiusIn) : 0;
  if (radius <= 0) return field;
  const tmp = new Float32Array(width * height);
  const win = 2 * radius + 1;
  const cl = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) sum += field[row + cl(k, width - 1)];
      for (let x = 0; x < width; x += 1) {
        tmp[row + x] = sum / win;
        sum += field[row + cl(x + radius + 1, width - 1)] - field[row + cl(x - radius, width - 1)];
      }
    }
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) sum += tmp[cl(k, height - 1) * width + x];
      for (let y = 0; y < height; y += 1) {
        field[y * width + x] = sum / win;
        sum += tmp[cl(y + radius + 1, height - 1) * width + x] - tmp[cl(y - radius, height - 1) * width + x];
      }
    }
  }
  return field;
}

/**
 * Sub-pixel marching squares over a coverage field: crossings are linearly
 * interpolated along each cell edge, so the traced outline follows the true
 * half-coverage contour instead of the pixel grid (no staircase).
 */
export function contourField(
  field: Float32Array,
  width: number,
  height: number,
  bbox?: RegionBox,
): Point[][] {
  const segments: [number, number, number, number][] = [];
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : field[y * width + x]);
  const x0 = bbox ? Math.max(-1, bbox.x - 1) : -1;
  const y0 = bbox ? Math.max(-1, bbox.y - 1) : -1;
  const x1 = bbox ? Math.min(width - 1, bbox.x + bbox.w + 1) : width - 1;
  const y1 = bbox ? Math.min(height - 1, bbox.y + bbox.h + 1) : height - 1;
  const crossing = (e: EdgeName, x: number, y: number, tl: number, tr: number, br: number, bl: number): Point => {
    const t = (a: number, b: number) => {
      const d = b - a;
      if (Math.abs(d) < 1e-6) return 0.5;
      return Math.max(0, Math.min(1, (0.5 - a) / d));
    };
    switch (e) {
      case 'T':
        return [x + t(tl, tr), y];
      case 'R':
        return [x + 1, y + t(tr, br)];
      case 'B':
        return [x + t(bl, br), y + 1];
      default:
        return [x, y + t(tl, bl)];
    }
  };
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const tl = at(x, y);
      const tr = at(x + 1, y);
      const br = at(x + 1, y + 1);
      const bl = at(x, y + 1);
      const idx = (tl > 0.5 ? 8 : 0) | (tr > 0.5 ? 4 : 0) | (br > 0.5 ? 2 : 0) | (bl > 0.5 ? 1 : 0);
      for (const [e1, e2] of MARCHING_TABLE[idx]) {
        const a = crossing(e1, x, y, tl, tr, br, bl);
        const b = crossing(e2, x, y, tl, tr, br, bl);
        segments.push([a[0], a[1], b[0], b[1]]);
      }
    }
  }
  return chainSegments(segments);
}

/** Marching-squares contours of a binary mask, returned as closed loops. */
export function maskToLoops(mask: Uint8Array, width: number, height: number, bbox?: RegionBox): Point[][] {
  const segments: [number, number, number, number][] = [];
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : mask[y * width + x]);
  const x0 = bbox ? Math.max(-1, bbox.x - 1) : -1;
  const y0 = bbox ? Math.max(-1, bbox.y - 1) : -1;
  const x1 = bbox ? Math.min(width - 1, bbox.x + bbox.w + 1) : width - 1;
  const y1 = bbox ? Math.min(height - 1, bbox.y + bbox.h + 1) : height - 1;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const tl = at(x, y);
      const tr = at(x + 1, y);
      const br = at(x + 1, y + 1);
      const bl = at(x, y + 1);
      const idx = tl * 8 + tr * 4 + br * 2 + bl;
      for (const [e1, e2] of MARCHING_TABLE[idx]) {
        const a = cellCoord(x, y, e1);
        const b = cellCoord(x, y, e2);
        segments.push([a[0], a[1], b[0], b[1]]);
      }
    }
  }
  return chainSegments(segments);
}

/** Chain undirected marching-squares segments into closed loops. */
function chainSegments(segments: [number, number, number, number][]): Point[][] {
  // Shared crossings are produced by the same interpolation, so a fine integer
  // key matches them exactly across neighbouring cells.
  const key = (x: number, y: number) => `${Math.round(x * 1024)},${Math.round(y * 1024)}`;
  const endpointMap = new Map<string, number[]>();
  segments.forEach((s, i) => {
    for (const [x, y] of [
      [s[0], s[1]],
      [s[2], s[3]],
    ]) {
      const k = key(x, y);
      if (!endpointMap.has(k)) endpointMap.set(k, []);
      endpointMap.get(k)!.push(i);
    }
  });
  const used = new Uint8Array(segments.length);
  const loops: Point[][] = [];
  for (let i = 0; i < segments.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    const loop: Point[] = [[segments[i][0], segments[i][1]]];
    let current: Point = [segments[i][2], segments[i][3]];
    const startKey = key(segments[i][0], segments[i][1]);
    const startPoint: Point = [segments[i][0], segments[i][1]];
    let guard = 0;
    while (guard++ < segments.length + 4) {
      loop.push(current);
      if (key(current[0], current[1]) === startKey) break;
      const candidates = endpointMap.get(key(current[0], current[1])) ?? [];
      let next = -1;
      for (const c of candidates) {
        if (!used[c]) {
          next = c;
          break;
        }
      }
      if (next < 0) break;
      used[next] = 1;
      const s = segments[next];
      const isA = key(s[0], s[1]) === key(current[0], current[1]);
      current = isA ? [s[2], s[3]] : [s[0], s[1]];
    }
    if (loop.length > 3) {
      // Drop the closing duplicate.
      if (key(loop[0][0], loop[0][1]) === key(loop[loop.length - 1][0], loop[loop.length - 1][1])) loop.pop();
      if (loop.length > 2) loops.push(loop);
    }
    void startPoint;
  }
  return loops;
}

/* -------------------------------------------------------- path conversion */

/**
 * Circular binomial smoothing of a closed contour. Marching-squares outlines
 * follow the pixel grid, so a couple of passes are what turns the staircase
 * into a curve a designer can reshape.
 */
function smoothLoop(loop: Point[], passes: number): Point[] {
  let pts = loop;
  for (let pass = 0; pass < passes; pass += 1) {
    const n = pts.length;
    if (n < 5) return pts;
    const out: Point[] = new Array(n);
    for (let i = 0; i < n; i += 1) {
      const a = pts[(i - 1 + n) % n];
      const b = pts[i];
      const c = pts[(i + 1) % n];
      out[i] = [0.25 * a[0] + 0.5 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.5 * b[1] + 0.25 * c[1]];
    }
    pts = out;
  }
  return pts;
}

function rdp(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    let maxDist = 0;
    let index = -1;
    const [x1, y1] = points[first];
    const [x2, y2] = points[last];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    for (let i = first + 1; i < last; i += 1) {
      const dist = Math.abs(dy * points[i][0] - dx * points[i][1] + x2 * y1 - y2 * x1) / len;
      if (dist > maxDist) {
        maxDist = dist;
        index = i;
      }
    }
    if (maxDist > epsilon && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function loopToPath(loop: Point[], precision: number): string {
  const round = (v: number) => Number(v.toFixed(precision));
  const parts: string[] = [`M${round(loop[0][0])} ${round(loop[0][1])}`];
  if (loop.length < 4) {
    for (let i = 1; i < loop.length; i += 1) parts.push(`L${round(loop[i][0])} ${round(loop[i][1])}`);
    parts.push('Z');
    return parts.join(' ');
  }
  // Catmull-Rom → cubic Bézier for a smooth, compact outline.
  const n = loop.length;
  const at = (i: number) => loop[((i % n) + n) % n];
  for (let i = 0; i < n; i += 1) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    parts.push(`C${round(c1x)} ${round(c1y)} ${round(c2x)} ${round(c2y)} ${round(p2[0])} ${round(p2[1])}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

export function regionToPath(
  mask: Uint8Array,
  width: number,
  height: number,
  epsilon: number,
  precision: number,
  bbox?: RegionBox,
  smoothRadius = 2,
): { d: string; loops: number } {
  const field = coverageField(mask, width, height, smoothRadius);
  const loops = contourField(field, width, height, bbox);
  const parts: string[] = [];
  for (const rawLoop of loops) {
    const loop = smoothLoop(rawLoop, 3);
    const simplified = rdp(loop, epsilon);
    if (simplified.length < 3) continue;
    parts.push(loopToPath(simplified, precision));
  }
  return { d: parts.join(' '), loops: loops.length };
}

/* --------------------------------------------------------- gradient fit */

export interface GradientFit {
  kind: 'solid' | 'linear';
  color: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stops: { offset: number; color: string }[];
  residual: number;
}

/** A colour raster (RGBA) that a mask can be fitted against. */
export interface ColorField {
  rgba: Uint8Array | Buffer;
  width: number;
  height: number;
}

/** Fit a linear ramp to a region; falls back to the mean colour when flat. */
export function fitGradient(
  mask: Uint8Array,
  field: ColorField,
  bbox?: RegionBox,
  scale = 1,
): GradientFit {
  const width = field.width;
  const height = field.height;
  const bx0 = bbox ? Math.max(0, bbox.x - 1) : 0;
  const by0 = bbox ? Math.max(0, bbox.y - 1) : 0;
  const bx1 = bbox ? Math.min(width - 1, bbox.x + bbox.w) : width - 1;
  const by1 = bbox ? Math.min(height - 1, bbox.y + bbox.h) : height - 1;
  let n = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let sx = 0;
  let sy = 0;
  for (let y = by0; y <= by1; y += 1) {
    for (let x = bx0; x <= bx1; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      sr += field.rgba[i * 4];
      sg += field.rgba[i * 4 + 1];
      sb += field.rgba[i * 4 + 2];
      sx += x;
      sy += y;
      n += 1;
    }
  }
  if (!n) return { kind: 'solid', color: '#808080', x1: 0, y1: 0, x2: 0, y2: 0, stops: [], residual: 0 };
  const mr = sr / n;
  const mg = sg / n;
  const mb = sb / n;
  const meanX = sx / n;
  const meanY = sy / n;
  // Covariance of luminance vs position → principal direction.
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxl = 0;
  let syl = 0;
  for (let y = by0; y <= by1; y += 1) {
    for (let x = bx0; x <= bx1; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const dx = x - meanX;
      const dy = y - meanY;
      const lum = 0.299 * field.rgba[i * 4] + 0.587 * field.rgba[i * 4 + 1] + 0.114 * field.rgba[i * 4 + 2];
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
      sxl += dx * lum;
      syl += dy * lum;
    }
  }
  // Direction = covariance matrix eigenvector for the largest eigenvalue.
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let dirX = Math.cos(theta);
  let dirY = Math.sin(theta);
  const slope = sxl * dirX + syl * dirY;
  const norm = sxx * dirX * dirX + 2 * sxy * dirX * dirY + syy * dirY * dirY;
  // If there is essentially no ramp, keep a solid fill.
  const slopeMagnitude = Math.abs(slope) / (Math.sqrt(norm) + 1e-6);
  if (slopeMagnitude < 0.6 || norm < 4) {
    return { kind: 'solid', color: toHex(mr, mg, mb), x1: 0, y1: 0, x2: 0, y2: 0, stops: [], residual: 0 };
  }
  if (sxl * dirX + syl * dirY < 0) {
    dirX = -dirX;
    dirY = -dirY;
  }
  // Projection range.
  let minT = Infinity;
  let maxT = -Infinity;
  for (let y = by0; y <= by1; y += 1) {
    for (let x = bx0; x <= bx1; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const t = (x - meanX) * dirX + (y - meanY) * dirY;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
  }
  const span = Math.max(1e-3, maxT - minT);
  // Least squares per channel: value = a + b * t.
  const fitChannel = (channel: number): [number, number] => {
    let stt = 0;
    let stv = 0;
    let sv = 0;
    for (let y = by0; y <= by1; y += 1) {
      for (let x = bx0; x <= bx1; x += 1) {
        const i = y * width + x;
        if (!mask[i]) continue;
        const t = (x - meanX) * dirX + (y - meanY) * dirY;
        stt += t * t;
        stv += t * field.rgba[i * 4 + channel];
        sv += field.rgba[i * 4 + channel];
      }
    }
    // t is centred on the region, so the mean value is a and the slope is b.
    const b = stt > 1e-6 ? stv / stt : 0;
    const a = sv / n;
    return [a, b];
  };
  const [ar, br] = fitChannel(0);
  const [ag, bg] = fitChannel(1);
  const [ab, bb] = fitChannel(2);
  const colorAt = (t: number) => toHex(Math.max(0, Math.min(255, ar + br * t)), Math.max(0, Math.min(255, ag + bg * t)), Math.max(0, Math.min(255, ab + bb * t)));
  // Residual error of the ramp fit.
  let residual = 0;
  for (let y = by0; y <= by1; y += 1) {
    for (let x = bx0; x <= bx1; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const t = (x - meanX) * dirX + (y - meanY) * dirY;
      residual += Math.abs(ar + br * t - field.rgba[i * 4]) + Math.abs(ag + bg * t - field.rgba[i * 4 + 1]) + Math.abs(ab + bb * t - field.rgba[i * 4 + 2]);
    }
  }
  residual = residual / (n * 3);
  const start = colorAt(minT);
  const mid = colorAt((minT + maxT) / 2);
  const end = colorAt(maxT);
  const x1 = (meanX + dirX * minT) * scale;
  const y1 = (meanY + dirY * minT) * scale;
  const x2 = (meanX + dirX * maxT) * scale;
  const y2 = (meanY + dirY * maxT) * scale;
  return {
    kind: 'linear',
    color: toHex(mr, mg, mb),
    x1,
    y1,
    x2,
    y2,
    stops: [
      { offset: 0, color: start },
      { offset: 0.5, color: mid },
      { offset: 1, color: end },
    ],
    residual,
  };
}

/* ------------------------------------------------------------ assembling */

export interface QuantizedResult {
  svg: string;
  layers: LayerInfo[];
  pathCount: number;
  tracedWidth: number;
  tracedHeight: number;
  keyRemoved: number;
  engine: 'quantized';
}

export interface QuantizeOptions {
  colors: number;
  epsilon: number;
  precision: number;
  gradientMinArea: number;
  minRegionArea: number;
  smoothPasses: number;
  /** Blur radius used to extract sub-pixel region outlines. */
  contourSmooth: number;
  /** Median-filter the source before quantising (cleaner regions on noisy art). */
  preSmooth: boolean;
}

export function vectorizeQuantized(
  seg: SegmentedObject,
  slug: string,
  title: string,
  displayWidth: number,
  displayHeight: number,
  options: QuantizeOptions,
  minify: boolean,
): QuantizedResult {
  const { width, height } = seg;
  // A light median filter on the source stops JPEG noise and single-pixel
  // dithering from carving the flat regions into ragged islands.
  const working: SegmentedObject = options.preSmooth ? { ...seg, rgba: median3(seg.rgba, width, height) } : seg;
  const palette = buildPalette(working, options.colors);
  const labels = assignLabels(working, palette);
  if (options.smoothPasses > 0) smoothLabels(labels, width, height, options.smoothPasses);
  dropSmallRegions(labels, width, height, options.minRegionArea);

  // Collect region masks.
  const regionMasks = new Map<number, Uint8Array>();
  const areas = new Map<number, number>();
  const bboxes = new Map<number, RegionBox>();
  const minX = new Map<number, number>();
  const minY = new Map<number, number>();
  const maxX = new Map<number, number>();
  const maxY = new Map<number, number>();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const label = labels[y * width + x];
      if (label === 255) continue;
      let mask = regionMasks.get(label);
      if (!mask) {
        mask = new Uint8Array(width * height);
        regionMasks.set(label, mask);
        areas.set(label, 0);
        minX.set(label, x);
        minY.set(label, y);
        maxX.set(label, x);
        maxY.set(label, y);
      }
      mask[y * width + x] = 1;
      areas.set(label, (areas.get(label) ?? 0) + 1);
      if (x < minX.get(label)!) minX.set(label, x);
      if (y < minY.get(label)!) minY.set(label, y);
      if (x > maxX.get(label)!) maxX.set(label, x);
      if (y > maxY.get(label)!) maxY.set(label, y);
    }
  }
  for (const label of regionMasks.keys()) {
    bboxes.set(label, {
      x: minX.get(label)!,
      y: minY.get(label)!,
      w: maxX.get(label)! - minX.get(label)! + 1,
      h: maxY.get(label)! - minY.get(label)! + 1,
    });
  }

  const order = [...regionMasks.keys()].sort((a, b) => (areas.get(b) ?? 0) - (areas.get(a) ?? 0));
  const defs: string[] = [];
  const paths: { d: string; fill: string; role: Role; area: number }[] = [];
  let gradientCount = 0;

  // Base layer: the whole silhouette in the dominant colour, painted first so
  // sub-pixel boundary shifts can never leave a transparent hairline between
  // adjacent regions.
  const silhouette = new Uint8Array(width * height);
  let fgCount = 0;
  for (let i = 0; i < width * height; i += 1) {
    if (seg.rgba[i * 4 + 3]) {
      silhouette[i] = 1;
      fgCount += 1;
    }
  }
  if (fgCount > 0) {
    const dominantLabel = order[0];
    const dominantColor = palette.rgb[dominantLabel] ?? [230, 230, 235];
    const { d } = regionToPath(
      silhouette,
      width,
      height,
      Math.max(0.8, options.epsilon),
      options.precision,
      undefined,
      options.contourSmooth,
    );
    if (d) {
      paths.push({ d, fill: toHex(dominantColor[0], dominantColor[1], dominantColor[2]), role: 'surface-mid', area: fgCount + 1 });
    }
  }

  for (const label of order) {
    const mask = regionMasks.get(label)!;
    const area = areas.get(label) ?? 0;
    if (area < 8) continue;
    const bbox = bboxes.get(label);
    const { d } = regionToPath(mask, width, height, options.epsilon, options.precision, bbox, options.contourSmooth);
    if (!d) continue;
    const fit = fitGradient(mask, working, bbox);
    let fill = fit.color;
    const useGradient =
      fit.kind === 'linear' && area >= options.gradientMinArea && fit.residual < 9 && fit.stops.length === 3;
    if (useGradient) {
      const id = `grad-${slug}-${gradientCount++}`;
      defs.push(
        `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${fit.x1.toFixed(2)}" y1="${fit.y1.toFixed(2)}" x2="${fit.x2.toFixed(2)}" y2="${fit.y2.toFixed(2)}">` +
          fit.stops.map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join('') +
          `</linearGradient>`,
      );
      fill = `url(#${id})`;
    }
    paths.push({ d, fill, role: classifyRole(fit.color), area });
  }

  // Group into contiguous role runs to preserve paint order while naming layers.
  const layers: LayerInfo[] = [];
  const body: string[] = [];
  let i = 0;
  let layerIndex = 0;
  while (i < paths.length) {
    const role = paths[i].role;
    const run: typeof paths = [];
    const counts = new Map<string, number>();
    while (i < paths.length && paths[i].role === role) {
      run.push(paths[i]);
      const base = paths[i].fill.startsWith('url(') ? '#cccccc' : paths[i].fill.toLowerCase();
      counts.set(base, (counts.get(base) ?? 0) + 1);
      i += 1;
    }
    const id = `layer-${role}-${layerIndex++}`;
    const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '#cccccc';
    layers.push({ id, role, paths: run.length, color: dominant });
    const inner = run
      .map(
        (p, k) =>
          `<path id="${slug}-${role}-${String(k + 1).padStart(4, '0')}" d="${p.d}" fill="${p.fill}" fill-rule="evenodd"/>`,
      )
      .join('');
    body.push(`<g id="${id}" data-role="${role}">${inner}</g>`);
  }

  const header =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(displayWidth)}" height="${Math.round(displayHeight)}" ` +
    `viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">` +
    `<title>${escapeXml(title)}</title>` +
    `<desc>${escapeXml(`Vector reconstruction of "${title}" — ${paths.length} editable colour regions with fitted gradients, no embedded raster data.`)}</desc>`;
  const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
  let svg =
    header +
    defsMarkup +
    `<g id="${escapeXml(slug)}" data-name="${escapeXml(title)}">` +
    body.join('') +
    `</g></svg>`;
  if (minify) svg = svg.replace(/>\s+</g, '><').replace(/\n+/g, '');
  return {
    svg,
    layers,
    pathCount: paths.length,
    tracedWidth: width,
    tracedHeight: height,
    keyRemoved: 0,
    engine: 'quantized',
  };
}
