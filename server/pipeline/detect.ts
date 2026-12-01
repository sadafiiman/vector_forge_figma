import type { Background, Box, DetectionSettings, Project } from '../../shared/types';
import {
  borderColor,
  borderNoise,
  colorDistance,
  rgbToHex,
  type RasterImage,
} from './image';

export interface Component extends Box {
  /** Foreground pixels belonging to this component (undilated). */
  area: number;
  cx: number;
  cy: number;
  index: number;
}

export interface DetectionResult {
  background: Background;
  mask: Uint8Array;
  components: Component[];
  threshold: number;
  noise: number;
}

/**
 * Decide what the plate colour is and how to key it out.
 *
 * Two situations are supported:
 *  - an upload with a real alpha matte (PNG/WebP) → alpha is authoritative;
 *  - a flattened sheet (JPEG) → the border median is the plate colour.
 */
export function detectBackground(img: RasterImage): Background {
  if (img.hasAlpha) {
    return {
      rgb: [0, 0, 0],
      hex: '#000000',
      transparent: true,
      keyedPct: Number((img.alphaFraction * 100).toFixed(1)),
      method: 'alpha',
    };
  }
  const plate = borderColor(img);
  return {
    rgb: [plate[0], plate[1], plate[2]],
    hex: rgbToHex(plate),
    transparent: false,
    keyedPct: 0,
    method: 'border-median',
  };
}

/** Automatic foreground threshold from the border noise floor. */
export function autoThreshold(img: RasterImage, plate: [number, number, number]): number {
  const noise = borderNoise(img, plate);
  // JPEG ringing on flat plates is worth a few units; give a floor and a
  // margin so faint ambient-occlusion gradients still resolve as foreground.
  return Math.max(8, Math.min(40, 6 + noise * 2.5));
}

/**
 * Grow `strong` into `weak` (8-connected). This is a hysteresis threshold: a
 * pixel far from the plate is always foreground, and a pixel that is only
 * slightly different is foreground when it touches one — which keeps bright
 * white faces attached to their object instead of being keyed out with the
 * plate, without letting plate noise in.
 */
function reconstruct(weak: Uint8Array, strong: Uint8Array, width: number, height: number): Uint8Array {
  const out = Uint8Array.from(strong);
  const stack = new Int32Array(width * height);
  let sp = 0;
  for (let i = 0; i < out.length; i += 1) if (out[i]) stack[sp++] = i;
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (weak[ni] && !out[ni]) {
          out[ni] = 1;
          stack[sp++] = ni;
        }
      }
    }
  }
  return out;
}

/** Fill foreground holes (background islands not reachable from the border). */
export function fillMaskHoles(mask: Uint8Array, width: number, height: number): void {
  const reachable = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let sp = 0;
  const push = (i: number) => {
    if (!mask[i] && !reachable[i]) {
      reachable[i] = 1;
      stack[sp++] = i;
    }
  };
  for (let x = 0; x < width; x += 1) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % width;
    const y = (i - x) / width;
    if (x > 0) push(i - 1);
    if (x < width - 1) push(i + 1);
    if (y > 0) push(i - width);
    if (y < height - 1) push(i + width);
  }
  for (let i = 0; i < mask.length; i += 1) if (!mask[i] && !reachable[i]) mask[i] = 1;
}

export function buildForegroundMask(
  img: RasterImage,
  background: Background,
  threshold: number,
  lowThreshold?: number,
): Uint8Array {
  const { data, width, height, channels } = img;
  const mask = new Uint8Array(width * height);
  if (background.transparent) {
    for (let i = 0; i < width * height; i += 1) {
      mask[i] = data[i * channels + (channels - 1)] > 10 ? 1 : 0;
    }
    return mask;
  }
  // Bright white faces can sit only 2–3 levels away from a white plate, so the
  // weak threshold is kept deliberately low; the trim in `segmentObject`
  // removes the thin plate halo this admits.
  const low = lowThreshold ?? Math.max(1.5, threshold * 0.25);
  const strong = new Uint8Array(width * height);
  const weak = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * channels;
    const d = colorDistance(data[o], data[o + 1], data[o + 2], background.rgb);
    if (d > threshold) {
      strong[i] = 1;
      weak[i] = 1;
    } else if (d > low) {
      weak[i] = 1;
    }
  }
  const grown = reconstruct(weak, strong, width, height);
  fillMaskHoles(grown, width, height);
  return grown;
}

/** Separable binary dilation (max filter) with a square structuring element. */
export function dilateMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let v = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let k = x0; k <= x1; k += 1) {
        if (mask[row + k]) {
          v = 1;
          break;
        }
      }
      tmp[row + x] = v;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let v = 0;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height - 1, y + radius);
      for (let k = y0; k <= y1; k += 1) {
        if (tmp[k * width + x]) {
          v = 1;
          break;
        }
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** 8-connected component labelling of a binary mask. */
export function labelMask(mask: Uint8Array, width: number, height: number): Int32Array {
  const labels = new Int32Array(width * height).fill(-1);
  const stack = new Int32Array(width * height);
  let current = 0;
  for (let start = 0; start < width * height; start += 1) {
    if (!mask[start] || labels[start] >= 0) continue;
    let sp = 1;
    stack[0] = start;
    labels[start] = current;
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (mask[ni] && labels[ni] < 0) {
            labels[ni] = current;
            stack[sp] = ni;
            sp += 1;
          }
        }
      }
    }
    current += 1;
  }
  return labels;
}

export interface GroupOptions {
  minArea: number;
  groupGap: number;
  expectedCount: number | null;
  maxObjects: number;
}

/**
 * Turn the foreground mask into object bounding boxes.
 *
 * Parts of one illustration (a key head and its shaft, a document and its pen)
 * can be separate connected components. A small dilation bridges those gaps
 * while the wide gutters between illustrations stay separate. When
 * `expectedCount` is set, everything but the N largest clusters is dropped.
 */
export function groupComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  options: GroupOptions,
): Component[] {
  const radius = Math.max(0, Math.round(options.groupGap));
  const grouped = radius > 0 ? dilateMask(mask, width, height, radius) : mask;
  const labels = labelMask(grouped, width, height);

  const count = labels.reduce((m, v) => Math.max(m, v), -1) + 1;
  const mins = new Int32Array(count * 4);
  const areas = new Int32Array(count);
  for (let i = 0; i < count; i += 1) {
    mins[i * 4] = width;
    mins[i * 4 + 1] = height;
    mins[i * 4 + 2] = -1;
    mins[i * 4 + 3] = -1;
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const label = labels[i];
      if (label < 0 || label >= count) continue;
      const b = label * 4;
      if (x < mins[b]) mins[b] = x;
      if (y < mins[b + 1]) mins[b + 1] = y;
      if (x > mins[b + 2]) mins[b + 2] = x;
      if (y > mins[b + 3]) mins[b + 3] = y;
      areas[label] += 1;
    }
  }

  let components: Component[] = [];
  for (let label = 0; label < count; label += 1) {
    const area = areas[label];
    if (area < options.minArea) continue;
    const b = label * 4;
    const x = mins[b];
    const y = mins[b + 1];
    const w = mins[b + 2] - x + 1;
    const h = mins[b + 3] - y + 1;
    components.push({ x, y, w, h, area, cx: x + w / 2, cy: y + h / 2, index: 0 });
  }

  if (options.expectedCount && components.length > options.expectedCount) {
    components = components
      .slice()
      .sort((a, b) => b.area - a.area)
      .slice(0, options.expectedCount);
  }
  components = components.slice().sort((a, b) => b.area - a.area).slice(0, options.maxObjects);
  return components;
}

/**
 * Reading order: cluster into rows by vertical overlap, then left to right.
 * Works for grids, rows, columns and loose arrangements alike.
 */
export function orderComponents(components: Component[]): Component[] {
  if (components.length <= 1) return components.slice();
  const heights = components.map((c) => c.h).sort((a, b) => a - b);
  const medianH = heights[heights.length >> 1] || 1;
  const sorted = components.slice().sort((a, b) => a.cy - b.cy);
  const rows: Component[][] = [];
  let row: Component[] = [];
  let lastCy = -Infinity;
  for (const c of sorted) {
    if (row.length && Math.abs(c.cy - lastCy) > medianH * 0.7) {
      rows.push(row);
      row = [];
    }
    row.push(c);
    lastCy = c.cy;
  }
  if (row.length) rows.push(row);
  const ordered: Component[] = [];
  for (const r of rows) {
    r.sort((a, b) => a.cx - b.cx);
    ordered.push(...r);
  }
  return ordered.map((c, i) => ({ ...c, index: i }));
}

export function detectObjects(
  img: RasterImage,
  settings: DetectionSettings,
  maxObjects: number,
): DetectionResult {
  const background = detectBackground(img);
  const noise = background.transparent ? 0 : borderNoise(img, background.rgb);
  const threshold =
    settings.thresholdMode === 'manual'
      ? settings.threshold
      : background.transparent
        ? 10
        : autoThreshold(img, background.rgb);
  const mask = buildForegroundMask(img, background, threshold);
  const raw = groupComponents(mask, img.width, img.height, {
    minArea: settings.minArea,
    groupGap: settings.groupGap,
    expectedCount: settings.expectedCount ?? null,
    maxObjects,
  });
  const components = orderComponents(raw);
  let keyed = 0;
  for (let i = 0; i < mask.length; i += 1) if (!mask[i]) keyed += 1;
  background.keyedPct = Number(((keyed / mask.length) * 100).toFixed(1));
  if (!background.transparent) background.method = 'flood-fill';
  return { background, mask, components, threshold, noise };
}

/** Difference hash of the full sheet — used to recognise bundled reference profiles. */
export function dhash(img: RasterImage, size = 8): string {
  const { data, width, height, channels } = img;
  const gw = size + 1;
  const gray = new Float64Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * channels;
    gray[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }
  // Box-average each cell of a (size+1) x size grid.
  const cells = new Float64Array(gw * size);
  for (let gy = 0; gy < size; gy += 1) {
    const y0 = Math.floor((gy * height) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / size));
    for (let gx = 0; gx < gw; gx += 1) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          sum += gray[y * width + x];
          n += 1;
        }
      }
      cells[gy * gw + gx] = n ? sum / n : 0;
    }
  }
  let bits = '';
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      bits += cells[y * gw + x] > cells[y * gw + x + 1] ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) {
    hex += Number.parseInt(bits.slice(i, i + 4).padEnd(4, '0'), 2).toString(16);
  }
  return hex;
}

/**
 * Coarse grayscale grid used as a robust sheet fingerprint. JPEG noise and
 * tiny re-encodes move each cell by well under a unit, while a different sheet
 * moves many cells a lot.
 */
export function gridSignature(img: RasterImage, size = 16): number[] {
  const { data, width, height, channels } = img;
  const out: number[] = [];
  for (let gy = 0; gy < size; gy += 1) {
    const y0 = Math.floor((gy * height) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / size));
    for (let gx = 0; gx < size; gx += 1) {
      const x0 = Math.floor((gx * width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / size));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const o = (y * width + x) * channels;
          sum += 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
          n += 1;
        }
      }
      out.push(n ? Number((sum / n).toFixed(2)) : 0);
    }
  }
  return out;
}

export function signatureDistance(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export function hammingDistanceHex(a: string, b: string): number {
  if (a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let dist = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number.parseInt(a[i], 16) ^ Number.parseInt(b[i], 16);
    dist += ((x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1));
  }
  return dist;
}

export function sourceLabel(project: Project): string {
  return project.source.filename;
}
