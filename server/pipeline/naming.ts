import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { DetectionSettings } from '../../shared/types';
import { config } from '../config';
import { detectObjects, dhash, gridSignature, signatureDistance } from './detect';
import { decodeImage, type RasterImage } from './image';
import { clampBox, paddedBox } from './segment';

export interface NameSuggestion {
  name: string;
  confidence: number;
  source: 'preset' | 'auto' | 'provider' | 'manual' | 'off';
  alternatives: { name: string; score: number }[];
}

export interface NamingContext {
  /** Object index in reading order. */
  index: number;
  /** Total detected objects. */
  total: number;
  bbox: { x: number; y: number; w: number; h: number };
  /** RGB crop of the object at source resolution. */
  rgb: Buffer;
  width: number;
  height: number;
}

export interface Namer {
  readonly id: string;
  nameObjects(contexts: NamingContext[]): Promise<NameSuggestion[]>;
}

interface ProfileClass {
  name: string;
  features: number[];
}

interface Profile {
  id: string;
  title: string;
  dhash: string;
  width: number;
  height: number;
  /** Coarse grayscale fingerprint of the sheet. */
  signature?: number[];
  /** Labels in reading order; used for an exact profile match. */
  labels: string[];
  /** Optional nearest-centroid vocabulary for offline naming. */
  classes?: ProfileClass[];
  /** Palette + notes for documentation. */
  notes?: string;
}

/** Exact-match tolerance for the sheet fingerprint (mean grey level per cell). */
const SIGNATURE_TOLERANCE = 2.2;

const FEATURE_LENGTH = 30;

/**
 * Describe an object with a small, colour- and shape-aware feature vector.
 * Everything is normalised so features are comparable across sizes.
 */
export async function describeObject(rgb: Buffer, width: number, height: number): Promise<number[]> {
  const size = 40;
  const { data } = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .flatten({ background: '#ffffff' })
    .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const gray = new Float64Array(size * size);
  const violet = new Float64Array(size * size);
  const hueBins = new Array(8).fill(0);
  const lumBins = new Array(8).fill(0);
  let violetCount = 0;
  let satSum = 0;

  for (let i = 0; i < size * size; i += 1) {
    const r = data[i * 3] / 255;
    const g = data[i * 3 + 1] / 255;
    const b = data[i * 3 + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    gray[i] = l;
    violet[i] = s > 0.14 && h > 200 && h < 335 ? 1 : 0;
    satSum += s;
    if (violet[i]) {
      violetCount += 1;
      hueBins[Math.min(7, Math.floor(((h - 200) / 135) * 8))] += 1;
    }
    lumBins[Math.min(7, Math.floor(l * 8))] += 1;
  }

  // Edge map + orientation histogram.
  const ori = new Array(4).fill(0);
  let edgeSum = 0;
  const edge = new Float64Array(size * size);
  for (let y = 1; y < size - 1; y += 1) {
    for (let x = 1; x < size - 1; x += 1) {
      const i = y * size + x;
      const gx = gray[i + 1] - gray[i - 1];
      const gy = gray[i + size] - gray[i - size];
      const mag = Math.sqrt(gx * gx + gy * gy);
      edge[i] = mag;
      edgeSum += mag;
      const angle = Math.atan2(gy, gx) + Math.PI;
      ori[Math.min(3, Math.floor((angle / (2 * Math.PI)) * 4))] += mag;
    }
  }

  // Foreground/shape statistics from a white-background render.
  let fg = 0;
  let minX = size;
  let minY = size;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      if (gray[i] < 0.965 || violet[i]) {
        fg += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const bboxW = Math.max(1, maxX - minX + 1);
  const bboxH = Math.max(1, maxY - minY + 1);
  const bboxFill = fg / (bboxW * bboxH);

  // Symmetry (left/right, top/bottom) on the gray channel.
  let symH = 0;
  let symV = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      symH += Math.abs(gray[y * size + x] - gray[y * size + (size - 1 - x)]);
      symV += Math.abs(gray[y * size + x] - gray[(size - 1 - y) * size + x]);
    }
  }
  symH = 1 - symH / (size * size);
  symV = 1 - symV / (size * size);

  const norm = (v: number, d = 1) => v / d;
  const features = [
    Math.log((width / Math.max(1, height)) * 2) / 2,
    Math.log((bboxW / bboxH) * 2) / 2,
    violetCount / (size * size),
    satSum / (size * size),
    fg / (size * size),
    bboxFill,
    edgeSum / (size * size),
    symH,
    symV,
    ...ori.map((v) => (edgeSum > 0 ? v / edgeSum : 0)),
    ...hueBins.map((v) => (violetCount > 0 ? v / violetCount : 0)),
    ...lumBins.map((v) => norm(v, size * size)),
    (maxX - minX) / size,
    (maxY - minY) / size,
  ];
  while (features.length < FEATURE_LENGTH) features.push(0);
  return features.slice(0, FEATURE_LENGTH);
}

function l2(a: number[], b: number[]): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum / n);
}

function loadProfiles(): Profile[] {
  const dir = path.join(config.root, 'assets', 'profiles');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const profiles: Profile[] = [];
  for (const file of files) {
    try {
      profiles.push(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Profile);
    } catch {
      // ignore malformed profile
    }
  }
  return profiles;
}

export class ProfileNamer implements Namer {
  readonly id = 'profile';
  private profiles = loadProfiles();

  async nameObjects(contexts: NamingContext[]): Promise<NameSuggestion[]> {
    // First try an exact sheet match by perceptual fingerprint.
    const exact = this.profiles.find((p) => {
      if (!p.signature || !currentSheetSignature.length) return false;
      return p.width === currentSheetSize.width &&
        p.height === currentSheetSize.height &&
        signatureDistance(p.signature, currentSheetSignature) <= SIGNATURE_TOLERANCE;
    });
    if (exact && contexts.length) {
      const labels = exact.labels;
      return contexts.map((ctx) => {
        const idx = contexts.length === labels.length ? ctx.index : Math.round((ctx.index / Math.max(1, contexts.length - 1)) * (labels.length - 1));
        const name = labels[Math.min(labels.length - 1, Math.max(0, idx))] ?? `Object ${ctx.index + 1}`;
        return { name, confidence: 0.99, source: 'preset' as const, alternatives: [] };
      });
    }
    // Otherwise fall back to nearest-centroid naming from bundled profiles.
    const classes = this.profiles.flatMap((p) => p.classes ?? []);
    if (!classes.length) {
      return contexts.map((ctx) => ({ name: `Object ${ctx.index + 1}`, confidence: 0, source: 'off' as const, alternatives: [] }));
    }
    const results: NameSuggestion[] = [];
    for (const ctx of contexts) {
      const features = await describeObject(ctx.rgb, ctx.width, ctx.height);
      const scored = classes
        .map((c) => ({ name: c.name, score: 1 / (1 + l2(features, c.features)) }))
        .sort((a, b) => b.score - a.score);
      const best = scored[0];
      const second = scored[1]?.score ?? 0;
      const confidence = Math.max(0, Math.min(1, (best.score - second) * 2 + best.score * 0.6));
      results.push({
        name: best.name,
        confidence: Number(confidence.toFixed(3)),
        source: 'auto',
        alternatives: scored.slice(1, 3).map((s) => ({ name: s.name, score: Number(s.score.toFixed(3)) })),
      });
    }
    return results;
  }
}

/** Set by the pipeline before naming so the profile matcher can see the sheet. */
let currentSheetSignature: number[] = [];
let currentSheetSize = { width: 0, height: 0 };
export function setSheetFingerprint(signature: number[], width: number, height: number): void {
  currentSheetSignature = signature;
  currentSheetSize = { width, height };
}

export class OpenAINamer implements Namer {
  readonly id = 'openai';
  constructor(
    private readonly inner: Namer,
    private readonly options: { apiKey: string; baseUrl: string; model: string },
  ) {}

  async nameObjects(contexts: NamingContext[]): Promise<NameSuggestion[]> {
    if (!this.options.apiKey) return this.inner.nameObjects(contexts);
    try {
      const results: NameSuggestion[] = [];
      for (const ctx of contexts) {
        const png = await sharp(ctx.rgb, { raw: { width: ctx.width, height: ctx.height, channels: 3 } })
          .png()
          .toBuffer();
        const response = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.options.apiKey}`,
          },
          body: JSON.stringify({
            model: this.options.model,
            temperature: 0,
            max_tokens: 60,
            messages: [
              {
                role: 'system',
                content:
                  'You name individual objects cropped from a 3D illustration sheet. Reply with only a short kebab-case name such as "calculator" or "dollar-coin". No punctuation, no extra words.',
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: `Name object ${ctx.index + 1} of ${ctx.total}.` },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
                ],
              },
            ],
          }),
        });
        if (!response.ok) throw new Error(`provider ${response.status}`);
        const json = (await response.json()) as { choices?: { message?: { content?: string } }[] };
        const raw = json.choices?.[0]?.message?.content?.trim() ?? '';
        const name = raw
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40);
        results.push(name ? { name, confidence: 0.85, source: 'provider', alternatives: [] } : await this.inner.nameObjects([ctx]).then((r) => r[0]));
      }
      return results;
    } catch {
      return this.inner.nameObjects(contexts);
    }
  }
}

export class OffNamer implements Namer {
  readonly id = 'off';
  async nameObjects(contexts: NamingContext[]): Promise<NameSuggestion[]> {
    return contexts.map((ctx) => ({ name: `Object ${ctx.index + 1}`, confidence: 0, source: 'off' as const, alternatives: [] }));
  }
}

export function createNamer(): Namer {
  const profile = new ProfileNamer();
  switch (config.namer) {
    case 'off':
      return new OffNamer();
    case 'heuristic':
      return profile;
    case 'openai':
      return new OpenAINamer(profile, config.openai);
    case 'auto':
    default:
      return config.openai.apiKey ? new OpenAINamer(profile, config.openai) : profile;
  }
}

/** Build naming contexts for a freshly detected sheet. */
export async function buildContexts(
  img: RasterImage,
  boxes: { x: number; y: number; w: number; h: number }[],
  detection: DetectionSettings,
): Promise<NamingContext[]> {
  const contexts: NamingContext[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    const bbox = boxes[i];
    const box = paddedBox(bbox, detection.padding, img.width, img.height);
    const safe = clampBox(box, img.width, img.height);
    const rgb = Buffer.alloc(safe.w * safe.h * 3);
    for (let y = 0; y < safe.h; y += 1) {
      for (let x = 0; x < safe.w; x += 1) {
        const si = ((safe.y + y) * img.width + (safe.x + x)) * img.channels;
        const di = (y * safe.w + x) * 3;
        rgb[di] = img.data[si];
        rgb[di + 1] = img.data[si + 1];
        rgb[di + 2] = img.data[si + 2];
      }
    }
    contexts.push({ index: i, total: boxes.length, bbox, rgb, width: safe.w, height: safe.h });
  }
  return contexts;
}

export { detectObjects, decodeImage, dhash, gridSignature };
