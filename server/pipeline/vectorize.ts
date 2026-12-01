import {
  ColorMode,
  Hierarchical,
  PathSimplifyMode,
  findUnusedColorInImageSync,
  vectorizeRawSync,
} from '@neplex/vectorizer';
import type { VectorSettings } from '../../shared/types';
import type { SegmentedObject } from './segment';
import { assembleSvg, innerSvg, parsePaths, stripKeyPaths, type AssembleResult } from './svg';

export interface VectorizeResult extends AssembleResult {
  tracedWidth: number;
  tracedHeight: number;
  keyRemoved: number;
  engine: 'contour';
}

function tracerConfig(settings: VectorSettings) {
  return {
    colorMode: ColorMode.Color,
    hierarchical: Hierarchical.Cutout,
    filterSpeckle: Math.max(0, Math.round(settings.filterSpeckle)),
    colorPrecision: Math.max(1, Math.min(8, Math.round(settings.colorPrecision))),
    layerDifference: Math.max(1, Math.round(settings.layerDifference)),
    mode: PathSimplifyMode.Spline,
    cornerThreshold: settings.cornerThreshold,
    lengthThreshold: settings.lengthThreshold,
    maxIterations: 10,
    spliceThreshold: settings.spliceThreshold,
    pathPrecision: Math.max(0, Math.min(4, Math.round(settings.pathPrecision))),
  };
}

/** Paint the transparent region with a reserved key colour before tracing. */
function keyPaintedRgba(seg: SegmentedObject): { rgba: Buffer; key: { r: number; g: number; b: number } } {
  const rgba = Buffer.from(seg.rgba);
  const key = findUnusedColorInImageSync({ width: seg.width, height: seg.height, pixels: rgba });
  for (let i = 0; i < seg.width * seg.height; i += 1) {
    if (rgba[i * 4 + 3] === 0) {
      rgba[i * 4] = key.r;
      rgba[i * 4 + 1] = key.g;
      rgba[i * 4 + 2] = key.b;
    }
  }
  return { rgba, key };
}

/** Trace only the alpha matte — used for the optional lighting overlay. */
function traceSilhouette(seg: SegmentedObject, settings: VectorSettings): string | null {
  const { width, height } = seg;
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const v = seg.alpha[i] ? 0 : 255;
    rgba[i * 4] = v;
    rgba[i * 4 + 1] = v;
    rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  try {
    const svg = vectorizeRawSync(
      rgba,
      { width, height },
      {
        colorMode: ColorMode.Binary,
        hierarchical: Hierarchical.Cutout,
        filterSpeckle: 4,
        colorPrecision: 8,
        layerDifference: 4,
        mode: PathSimplifyMode.Spline,
        cornerThreshold: 60,
        lengthThreshold: 4,
        maxIterations: 10,
        spliceThreshold: 45,
        pathPrecision: settings.pathPrecision,
      },
    );
    const paths = parsePaths(svg);
    // The largest path is the object silhouette.
    if (!paths.length) return null;
    return paths.sort((a, b) => b.d.length - a.d.length)[0].d;
  } catch {
    return null;
  }
}

export function vectorizeObject(
  seg: SegmentedObject,
  settings: VectorSettings,
  slug: string,
  title: string,
  displayWidth: number,
  displayHeight: number,
): VectorizeResult {
  const { rgba, key } = keyPaintedRgba(seg);
  const raw = vectorizeRawSync(rgba, { width: seg.width, height: seg.height }, tracerConfig(settings));
  const stripped = stripKeyPaths(raw, key);
  const paths = parsePaths(stripped.svg);

  let lighting: { strength: number; silhouette: string } | null = null;
  if (settings.lighting && settings.lightingStrength > 0) {
    const silhouette = traceSilhouette(seg, settings);
    if (silhouette) lighting = { strength: settings.lightingStrength, silhouette };
  }

  const assembled = assembleSvg({
    paths,
    tracedWidth: seg.width,
    tracedHeight: seg.height,
    displayWidth,
    displayHeight,
    slug,
    title,
    description: `Vector reconstruction of "${title}" — ${paths.length} editable shading shapes, no embedded raster data.`,
    minify: settings.optimize,
    lighting,
  });

  return {
    ...assembled,
    tracedWidth: seg.width,
    tracedHeight: seg.height,
    keyRemoved: stripped.removed,
    engine: 'contour',
  };
}

export { innerSvg };
