import sharp from 'sharp';
import type { QualityMetrics } from '../../shared/types';
import { colorDistance } from './image';

export interface RgbBackground {
  r: number;
  g: number;
  b: number;
}

export async function renderSvgRgb(
  svg: string,
  width: number,
  height: number,
  background: RgbBackground,
): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 96 })
    .resize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), { fit: 'fill', kernel: 'lanczos3' })
    .flatten({ background })
    .removeAlpha()
    .raw()
    .toBuffer();
}

export async function renderSvgPng(
  svg: string,
  width: number,
  height: number,
  background: RgbBackground | 'transparent',
  scale = 1,
): Promise<Buffer> {
  const pipeline = sharp(Buffer.from(svg), { density: 96 }).resize(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
    { fit: 'fill', kernel: 'lanczos3' },
  );
  if (background !== 'transparent') pipeline.flatten({ background });
  return pipeline.png().toBuffer();
}

/** Mean |Laplacian| — a cheap high-frequency energy measure. */
function detailEnergy(img: Uint8Array | Buffer, width: number, height: number, mask: Uint8Array | null): number {
  let sum = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = (y * width + x) * 3;
      if (mask && !mask[y * width + x]) continue;
      for (let c = 0; c < 3; c += 1) {
        sum += Math.abs(
          4 * img[i + c] - img[i + c - 3] - img[i + c + 3] - img[i + c - width * 3] - img[i + c + width * 3],
        );
        count += 1;
      }
    }
  }
  return count ? sum / count : 0;
}

function grayscale(img: Uint8Array | Buffer, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    out[i] = (0.299 * img[i * 3] + 0.587 * img[i * 3 + 1] + 0.114 * img[i * 3 + 2]) / 255;
  }
  return out;
}

/** Block-wise SSIM (8×8 windows) on the luminance channel. */
function ssim(a: Uint8Array | Buffer, b: Uint8Array | Buffer, width: number, height: number): number {
  const ga = grayscale(a, width, height);
  const gb = grayscale(b, width, height);
  const block = 8;
  const c1 = 0.01 ** 2;
  const c2 = 0.03 ** 2;
  let total = 0;
  let blocks = 0;
  for (let by = 0; by + block <= height; by += block) {
    for (let bx = 0; bx + block <= width; bx += block) {
      let sa = 0;
      let sb = 0;
      let saa = 0;
      let sbb = 0;
      let sab = 0;
      const n = block * block;
      for (let y = 0; y < block; y += 1) {
        for (let x = 0; x < block; x += 1) {
          const i = (by + y) * width + (bx + x);
          const va = ga[i];
          const vb = gb[i];
          sa += va;
          sb += vb;
          saa += va * va;
          sbb += vb * vb;
          sab += va * vb;
        }
      }
      const ma = sa / n;
      const mb = sb / n;
      const va = saa / n - ma * ma;
      const vb = sbb / n - mb * mb;
      const cov = sab / n - ma * mb;
      const value = ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
      total += value;
      blocks += 1;
    }
  }
  return blocks ? total / blocks : 0;
}

export interface MetricInput {
  rendered: Buffer;
  reference: Buffer;
  width: number;
  height: number;
  plate: RgbBackground;
  /** Distance from the plate that counts as foreground. */
  foregroundThreshold?: number;
  iterations?: number;
}

/** Compare a rendered SVG against the original crop with pixel metrics. */
export function compareRendered(input: MetricInput): QualityMetrics {
  const { rendered, reference, width, height } = input;
  const threshold = input.foregroundThreshold ?? 18;
  const mask = new Uint8Array(width * height);
  let fg = 0;
  for (let i = 0; i < width * height; i += 1) {
    const d = colorDistance(reference[i * 3], reference[i * 3 + 1], reference[i * 3 + 2], [
      input.plate.r,
      input.plate.g,
      input.plate.b,
    ]);
    const on = d > threshold ? 1 : 0;
    mask[i] = on;
    fg += on;
  }

  let mae = 0;
  let fgError = 0;
  let fgCount = 0;
  let missedFg = 0;
  let renderedFg = 0;
  for (let i = 0; i < width * height; i += 1) {
    let diff = 0;
    for (let c = 0; c < 3; c += 1) diff += Math.abs(rendered[i * 3 + c] - reference[i * 3 + c]);
    diff /= 3;
    mae += diff;
    const renderedIsFg =
      colorDistance(rendered[i * 3], rendered[i * 3 + 1], rendered[i * 3 + 2], [
        input.plate.r,
        input.plate.g,
        input.plate.b,
      ]) > threshold
        ? 1
        : 0;
    renderedFg += renderedIsFg;
    if (mask[i]) {
      fgError += diff;
      fgCount += 1;
      if (!renderedIsFg) missedFg += 1;
    }
  }
  mae /= width * height;
  const maeForeground = fgCount ? fgError / fgCount : mae;
  const ssimScore = ssim(rendered, reference, width, height);
  const refDetail = detailEnergy(reference, width, height, mask);
  const outDetail = detailEnergy(rendered, width, height, mask);
  const detailRatio = refDetail > 0.01 ? outDetail / refDetail : 1;
  const coverage = fg > 0 ? Math.max(0, 1 - missedFg / fg) : 1;

  const verdict: QualityMetrics['verdict'] =
    mae < 4 && ssimScore > 0.9 ? 'excellent' : mae < 7 && ssimScore > 0.82 ? 'good' : mae < 12 ? 'fair' : 'needs-review';

  return {
    mae: Number(mae.toFixed(2)),
    maeForeground: Number(maeForeground.toFixed(2)),
    ssim: Number(ssimScore.toFixed(4)),
    detailRatio: Number(detailRatio.toFixed(3)),
    coverage: Number(coverage.toFixed(3)),
    iterations: input.iterations ?? 1,
    verdict,
  };
}

export function scoreOf(metrics: QualityMetrics): number {
  // Lower is better. Weight structure and coverage alongside raw error.
  return metrics.mae + (1 - metrics.ssim) * 40 + Math.abs(1 - metrics.coverage) * 20 + Math.abs(1 - Math.min(1.4, metrics.detailRatio)) * 8;
}
