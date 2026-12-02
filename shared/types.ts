/**
 * Types shared by the API server and the browser client.
 *
 * These describe the domain model of a Vector Forge project: one uploaded
 * reference sheet, the objects detected inside it, and the vector result for
 * each object.
 */

export type ProjectStatus =
  | 'uploaded'
  | 'queued'
  | 'running'
  | 'ready'
  | 'error';

export type ObjectStatus =
  | 'detected'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'error';

export type PipelineStage =
  | 'idle'
  | 'decode'
  | 'background'
  | 'detect'
  | 'segment'
  | 'name'
  | 'vectorize'
  | 'validate'
  | 'finalize'
  | 'done'
  | 'error';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Background {
  /** RGB sampled from the plate / matte. */
  rgb: [number, number, number];
  hex: string;
  /** True when the upload itself carries an alpha matte. */
  transparent: boolean;
  /** Share of pixels that were keyed out as background (0–100). */
  keyedPct: number;
  method: 'border-median' | 'alpha' | 'flood-fill';
}

/** Tuning for the object detector. */
export interface DetectionSettings {
  /** Colour distance from the plate colour treated as foreground (0–255). */
  threshold: number;
  /** Objects smaller than this many source pixels are discarded. */
  minArea: number;
  /**
   * Gap (in source pixels) bridged when grouping parts of one object.
   * 0 disables grouping and leaves raw connected components.
   */
  groupGap: number;
  /** Transparency padding added around every object (source pixels). */
  padding: number;
  /** Optional hint; when set, the largest N objects are kept. */
  expectedCount: number | null;
  /** Overrides the automatic threshold estimate with a manual value. */
  thresholdMode: 'auto' | 'manual';
}

export type VectorEngine = 'contour' | 'quantized' | 'hybrid';

/** Tuning for the vector reconstruction. */
export interface VectorSettings {
  preset: 'editable' | 'compact' | 'balanced' | 'high' | 'maximum' | 'custom';
  /**
   * Which reconstruction engine to use:
   *  contour   – layered colour tracing (crisp edges, flat shading)
   *  quantized – palette regions with fitted gradients (keeps soft light)
   *  hybrid    – run both and keep whichever matches the source best
   */
  engine: VectorEngine;
  /** Palette size for the quantized engine. */
  paletteSize: number;
  /** Sub-pixel contour smoothing radius (quantized engine). */
  contourSmooth: number;
  /** Raster upscale before tracing (sharpens small details). */
  upscale: number;
  /** Colour difference between shading layers; lower = more layers/detail. */
  layerDifference: number;
  /** Discard speckles smaller than this many pixels. */
  filterSpeckle: number;
  /** Significant colour bits per channel (accuracy). */
  colorPrecision: number;
  /** Decimal places in path data. */
  pathPrecision: number;
  /** Spline corner threshold (degrees). */
  cornerThreshold: number;
  /** Subdivision length threshold. */
  lengthThreshold: number;
  /** Splice angle threshold (degrees). */
  spliceThreshold: number;
  /** Silhouette trimming factor for the background key (0.3–0.9). */
  maskTrim: number;
  /** Pixels of matte decontamination on the silhouette edge. */
  edgeExtend: number;
  /** Inward erosion of the silhouette (removes residual fringe). */
  erode: number;
  /** Median radius applied to the key mask (source pixels). */
  maskSmoothing: number;
  /** Run the geometry-preserving SVG optimiser. */
  optimize: boolean;
  /** Add a subtle vector lighting overlay (off by default for fidelity). */
  lighting: boolean;
  /** Strength of the lighting overlay, 0–1. */
  lightingStrength: number;
}

/** Per-object quality numbers measured against the original crop. */
export interface QualityMetrics {
  /** Mean absolute error per channel, 0–255. Lower is better. */
  mae: number;
  /** MAE restricted to foreground pixels. */
  maeForeground: number;
  /** Structural similarity, 0–1. Higher is better. */
  ssim: number;
  /** Reproduced high-frequency detail relative to the source (1 = parity). */
  detailRatio: number;
  /** Share of the source object correctly covered (0–1). */
  coverage: number;
  /** Iterations used by the refiner. */
  iterations: number;
  /** Human readable verdict, e.g. "excellent". */
  verdict: 'excellent' | 'good' | 'fair' | 'needs-review';
}

export interface LayerInfo {
  /** Stable id used in the SVG (`layer-surface-light-1`). */
  id: string;
  /** Semantic role derived from the fill colour. */
  role:
    | 'accent-light'
    | 'accent-mid'
    | 'accent-deep'
    | 'surface-highlight'
    | 'surface-light'
    | 'surface-mid'
    | 'surface-dark'
    | 'surface-deep';
  /** Number of paths in this layer. */
  paths: number;
  /** Representative fill. */
  color: string;
}

export interface SvgResult {
  /** File name inside the export ZIP. */
  file: string;
  /** Public URL of the SVG source. */
  url: string;
  /** Display width/height in source pixels. */
  width: number;
  height: number;
  viewBox: string;
  bytes: number;
  pathCount: number;
  layers: LayerInfo[];
  /** True when the SVG contains no raster elements (always true by design). */
  vectorOnly: true;
  /** Which reconstruction engine produced the chosen result. */
  engine: 'contour' | 'quantized';
  optimize: 'none' | 'optimizer';
  generatedAt: string;
  settings: VectorSettings;
}

export interface ObjectHistoryEntry {
  at: string;
  reason: string;
  settings: VectorSettings;
  metrics: QualityMetrics | null;
  pathCount?: number;
  bytes?: number;
}

export interface SceneObject {
  id: string;
  index: number;
  name: string;
  slug: string;
  /** Object bounding box in source-image pixels. */
  bbox: Box;
  /** Bounding box used when cropping (bbox + padding, clamped). */
  cropBox: Box;
  status: ObjectStatus;
  /** Detection/segmentation confidence 0–1. */
  confidence: number;
  nameSource: 'auto' | 'preset' | 'manual' | 'provider';
  nameAlternatives?: { name: string; score: number }[];
  manuallyAdjusted: boolean;
  svg: SvgResult | null;
  cropUrl: string | null;
  referenceUrl: string | null;
  previewUrl: string | null;
  previewDarkUrl: string | null;
  metrics: QualityMetrics | null;
  history: ObjectHistoryEntry[];
  error: string | null;
}

export interface LogEntry {
  id: number;
  at: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: PipelineStage;
  message: string;
  objectId?: string;
  /** Optional structured payload for the UI. */
  data?: Record<string, unknown>;
}

export interface ProjectProgress {
  stage: PipelineStage;
  percent: number;
  message: string;
  current: number;
  total: number;
}

export interface SourceImage {
  filename: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  url: string;
  /** Original storage path on disk (server side only in responses? kept for debugging). */
  dhash: string;
}

export interface ProjectStats {
  objectCount: number;
  readyCount: number;
  totalPaths: number;
  totalBytes: number;
  meanMae: number | null;
  meanSsim: number | null;
  meanDetail: number | null;
  durationMs: number | null;
  vectorShare: number;
}

export interface Project {
  id: string;
  name: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  source: SourceImage;
  background: Background | null;
  detection: DetectionSettings;
  vector: VectorSettings;
  objects: SceneObject[];
  progress: ProjectProgress;
  logs: LogEntry[];
  error: string | null;
  stats: ProjectStats;
  namer: string;
  /** Where the last run's artifacts live inside the project folder. */
  artifacts: {
    zip?: string;
    sprite?: string;
    preview?: string;
    previewDark?: string;
    comparison?: string;
    report?: string;
  };
}

export interface ProjectSummary {
  id: string;
  name: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  objectCount: number;
  readyCount: number;
  thumbnailUrl: string | null;
  meanMae: number | null;
}

export interface RunRequest {
  detection?: Partial<DetectionSettings>;
  vector?: Partial<VectorSettings>;
}

export const VECTOR_PRESETS: Record<Exclude<VectorSettings['preset'], 'custom'>, VectorSettings> = {
  /**
   * Default. Few, smooth, gradient-filled shapes — the output a designer can
   * actually edit in Figma, without giving up the render's soft lighting.
   */
  editable: {
    preset: 'editable',
    engine: 'quantized',
    paletteSize: 22,
    contourSmooth: 3,
    upscale: 3,
    layerDifference: 22,
    filterSpeckle: 14,
    colorPrecision: 8,
    pathPrecision: 2,
    cornerThreshold: 60,
    lengthThreshold: 4,
    spliceThreshold: 45,
    maskTrim: 0.65,
    edgeExtend: 4,
    erode: 2,
    maskSmoothing: 3,
    optimize: true,
    lighting: false,
    lightingStrength: 0,
  },
  compact: {
    preset: 'compact',
    engine: 'quantized',
    paletteSize: 14,
    contourSmooth: 2,
    upscale: 2,
    layerDifference: 18,
    filterSpeckle: 8,
    colorPrecision: 8,
    pathPrecision: 1,
    cornerThreshold: 60,
    lengthThreshold: 6,
    spliceThreshold: 45,
    maskTrim: 0.55,
    edgeExtend: 3,
    erode: 2,
    maskSmoothing: 3,
    optimize: true,
    lighting: false,
    lightingStrength: 0,
  },
  balanced: {
    preset: 'balanced',
    engine: 'hybrid',
    paletteSize: 20,
    contourSmooth: 2.5,
    upscale: 3,
    layerDifference: 6,
    filterSpeckle: 2,
    colorPrecision: 8,
    pathPrecision: 2,
    cornerThreshold: 60,
    lengthThreshold: 4,
    spliceThreshold: 45,
    maskTrim: 0.65,
    edgeExtend: 4,
    erode: 2,
    maskSmoothing: 3,
    optimize: true,
    lighting: false,
    lightingStrength: 0,
  },
  high: {
    preset: 'high',
    engine: 'hybrid',
    paletteSize: 26,
    contourSmooth: 2.5,
    upscale: 4,
    layerDifference: 4,
    filterSpeckle: 1,
    colorPrecision: 8,
    pathPrecision: 2,
    cornerThreshold: 55,
    lengthThreshold: 3,
    spliceThreshold: 42,
    maskTrim: 0.68,
    edgeExtend: 5,
    erode: 2,
    maskSmoothing: 3,
    optimize: true,
    lighting: false,
    lightingStrength: 0,
  },
  maximum: {
    preset: 'maximum',
    engine: 'hybrid',
    paletteSize: 32,
    contourSmooth: 2.2,
    upscale: 4,
    layerDifference: 3,
    filterSpeckle: 0,
    colorPrecision: 8,
    pathPrecision: 2,
    cornerThreshold: 50,
    lengthThreshold: 2.5,
    spliceThreshold: 40,
    maskTrim: 0.7,
    edgeExtend: 6,
    erode: 2,
    maskSmoothing: 3,
    optimize: false,
    lighting: false,
    lightingStrength: 0,
  },
};

export const DEFAULT_DETECTION: DetectionSettings = {
  threshold: 10,
  minArea: 600,
  groupGap: 3,
  padding: 8,
  expectedCount: null,
  thresholdMode: 'auto',
};

export const DEFAULT_VECTOR: VectorSettings = VECTOR_PRESETS.editable;
