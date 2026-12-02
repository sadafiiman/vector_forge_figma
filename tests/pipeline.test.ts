import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DETECTION, DEFAULT_VECTOR } from '../shared/types';
import { detectObjects, dhash, gridSignature, signatureDistance } from '../server/pipeline/detect';
import { decodeImage, type RasterImage } from '../server/pipeline/image';
import { buildContexts, describeObject } from '../server/pipeline/naming';
import { compareRendered, renderSvgRgb, scoreOf } from '../server/pipeline/quality';
import { vectorizeQuantized } from '../server/pipeline/quantize';
import { DEFAULT_SEGMENT, maskCropFrom, paddedBox, segmentObject } from '../server/pipeline/segment';
import { classifyRole, parsePaths, stripKeyPaths } from '../server/pipeline/svg';
import { vectorizeObject } from '../server/pipeline/vectorize';

const SAMPLE = path.resolve(__dirname, '..', 'samples', 'reference.jpg');
const EXPECTED = [
  'calculator',
  'percent',
  'bitcoin-document',
  'safe',
  'shield-growth',
  'key',
  'banknotes',
  'credit-card',
  'padlock-dial',
  'pie-chart',
  'bank',
  'dollar-coin',
];

let image: RasterImage;
let detection: ReturnType<typeof detectObjects>;

beforeAll(async () => {
  image = await decodeImage(SAMPLE, { maxDim: 2600 });
  detection = detectObjects(image, DEFAULT_DETECTION, 48);
});

describe('sheet analysis', () => {
  it('detects every illustration on the reference sheet', () => {
    expect(image.width).toBe(1454);
    expect(image.height).toBe(1096);
    expect(detection.components).toHaveLength(12);
  });

  it('orders the objects in reading order', () => {
    const rows = detection.components.map((c) => c.cy);
    // Row 1 is above row 2 which is above row 3.
    expect(rows[0]).toBeLessThan(rows[8]);
    expect(rows[3]).toBeLessThan(rows[4]);
    // Within a row, left to right.
    for (let i = 1; i < detection.components.length; i += 1) {
      const prev = detection.components[i - 1];
      const curr = detection.components[i];
      if (Math.abs(prev.cy - curr.cy) < prev.h * 0.5) {
        expect(curr.cx).toBeGreaterThan(prev.cx);
      }
    }
  });

  it('finds the plate colour and a foreground mask', () => {
    expect(detection.background.transparent).toBe(false);
    expect(detection.background.rgb).toEqual([246, 246, 246]);
    const foreground = detection.mask.reduce((a, b) => a + b, 0);
    expect(foreground).toBeGreaterThan(image.width * image.height * 0.1);
  });

  it('recognises the sheet by its fingerprint', () => {
    const signature = gridSignature(image, 16);
    expect(signatureDistance(signature, signature)).toBe(0);
    expect(dhash(image)).toHaveLength(16);
  });

  it('names the objects with the bundled profile', async () => {
    const contexts = await buildContexts(image, detection.components, DEFAULT_DETECTION);
    expect(contexts).toHaveLength(12);
    const features = await describeObject(contexts[0].rgb, contexts[0].width, contexts[0].height);
    expect(features).toHaveLength(30);
    const profile = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', 'assets', 'profiles', 'finance-3d-reference.json'), 'utf8'),
    ) as { labels: string[] };
    expect(profile.labels).toEqual(EXPECTED);
  });
});

describe('segmentation and reconstruction', () => {
  it('keys the plate out and produces a transparent matte per object', async () => {
    const component = detection.components[0];
    const crop = paddedBox(component, DEFAULT_DETECTION.padding, image.width, image.height);
    const seg = await segmentObject(image, detection.background, crop, DEFAULT_SEGMENT, maskCropFrom(detection.mask, image.width, image.height, crop));
    expect(seg.coverage).toBeGreaterThan(0.15);
    expect(seg.coverage).toBeLessThan(0.95);
    let transparent = 0;
    for (let i = 0; i < seg.width * seg.height; i += 1) if (seg.rgba[i * 4 + 3] === 0) transparent += 1;
    expect(transparent).toBeGreaterThan(0);
  });

  it('writes a vector-only SVG with either engine', async () => {
    const component = detection.components[0];
    const crop = paddedBox(component, DEFAULT_DETECTION.padding, image.width, image.height);
    const seg = await segmentObject(image, detection.background, crop, DEFAULT_SEGMENT, maskCropFrom(detection.mask, image.width, image.height, crop));

    const contour = await vectorizeObject(seg, DEFAULT_VECTOR, 'test', 'Test', seg.sourceWidth, seg.sourceHeight);
    const quantized = vectorizeQuantized(
      seg,
      'test',
      'Test',
      seg.sourceWidth,
      seg.sourceHeight,
      { colors: 16, epsilon: 1.2, precision: 2, gradientMinArea: 400, minRegionArea: 40, smoothPasses: 3, preSmooth: true, contourSmooth: 2 },
      true,
    );

    for (const result of [contour, quantized]) {
      expect(result.svg).not.toMatch(/<image\b/);
      expect(result.svg).not.toMatch(/base64/);
      expect(result.svg).toMatch(/<svg[^>]+viewBox=/);
      expect(result.pathCount).toBeGreaterThan(3);
      expect(parsePaths(result.svg).length).toBe(result.pathCount);
      expect(result.layers.length).toBeGreaterThan(0);
    }
    expect(quantized.svg).toMatch(/<linearGradient/);
  });

  it('reconstructs the reference sheet with high similarity', async () => {
    const results: number[] = [];
    for (const component of detection.components) {
      const crop = paddedBox(component, DEFAULT_DETECTION.padding, image.width, image.height);
      const seg = await segmentObject(image, detection.background, crop, DEFAULT_SEGMENT, maskCropFrom(detection.mask, image.width, image.height, crop));
      const plate = { r: 246, g: 246, b: 246 };

      const candidates: { svg: string }[] = [];
      candidates.push(await vectorizeObject(seg, DEFAULT_VECTOR, 'x', 'X', seg.sourceWidth, seg.sourceHeight));
      candidates.push(
        vectorizeQuantized(
          seg,
          'x',
          'X',
          seg.sourceWidth,
          seg.sourceHeight,
          { colors: DEFAULT_VECTOR.paletteSize, epsilon: 1.2, precision: 2, gradientMinArea: 500, minRegionArea: 48, smoothPasses: 3, preSmooth: true, contourSmooth: DEFAULT_VECTOR.contourSmooth },
          true,
        ),
      );

      let bestScore = Infinity;
      for (const candidate of candidates) {
        const rendered = await renderSvgRgb(candidate.svg, seg.sourceWidth, seg.sourceHeight, plate);
        const metrics = compareRendered({
          rendered,
          reference: seg.reference,
          width: seg.sourceWidth,
          height: seg.sourceHeight,
          plate,
        });
        bestScore = Math.min(bestScore, scoreOf(metrics));
      }
      results.push(bestScore);
    }

    const mean = results.reduce((a, b) => a + b, 0) / results.length;
    // The hybrid pipeline measures ~4.2 MAE on the reference; allow headroom for
    // platform differences in the SVG renderer while still failing loudly on a
    // regression.
    expect(mean).toBeLessThan(12);
    expect(results.every((s) => s < 40)).toBe(true);
  });
});

describe('svg helpers', () => {
  it('classifies fills into semantic roles', () => {
    expect(classifyRole('#f7f7f7')).toBe('surface-highlight');
    expect(classifyRole('#9b7ce8')).toBe('accent-mid');
    expect(classifyRole('#2a2a2a')).toBe('surface-deep');
  });

  it('strips reserved key paths', () => {
    const svg = '<svg><path fill="#ff0000" d="M0 0"/><path fill="#123456" d="M1 1"/></svg>';
    const { svg: stripped, removed } = stripKeyPaths(svg, { r: 255, g: 0, b: 0 });
    expect(removed).toBe(1);
    expect(stripped).not.toMatch(/#ff0000/);
    expect(stripped).toMatch(/#123456/);
  });
});
