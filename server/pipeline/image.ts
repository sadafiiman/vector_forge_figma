import sharp from 'sharp';

/**
 * A decoded image kept as raw RGBA bytes. Everything downstream (detection,
 * segmentation, vectorisation) works on this representation so there is only
 * one decoder in the pipeline.
 */
export interface RasterImage {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
  /** Share of fully/mostly transparent pixels in the source (0–1). */
  alphaFraction: number;
  /** True when the source had a usable alpha matte. */
  hasAlpha: boolean;
  format: string;
}

export interface LoadOptions {
  maxDim?: number;
}

/**
 * Decode any supported image (PNG/JPEG/WebP/AVIF/GIF first frame) to RGBA,
 * honouring EXIF orientation and capping the longest edge.
 */
export async function decodeImage(file: string, options: LoadOptions = {}): Promise<RasterImage> {
  const maxDim = options.maxDim ?? 2600;
  const base = sharp(file, { failOn: 'none', animated: false }).rotate();
  const meta = await base.metadata();
  if (!meta.width || !meta.height) throw new Error('Unable to read image dimensions');

  const longest = Math.max(meta.width, meta.height);
  const pipeline =
    longest > maxDim
      ? base.resize({
          width: meta.width >= meta.height ? maxDim : undefined,
          height: meta.height > meta.width ? maxDim : undefined,
          kernel: 'lanczos3',
          fit: 'inside',
        })
      : base;

  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  const pixels = info.width * info.height;

  let transparent = 0;
  for (let i = 0; i < pixels; i += 1) {
    if (data[i * channels + (channels - 1)] < 16) transparent += 1;
  }
  const alphaFraction = pixels ? transparent / pixels : 0;

  return {
    data,
    width: info.width,
    height: info.height,
    channels,
    alphaFraction,
    hasAlpha: alphaFraction > 0.02,
    format: meta.format ?? 'unknown',
  };
}

export function pixelAt(img: RasterImage, x: number, y: number): [number, number, number] {
  const { data, width, channels } = img;
  const i = (y * width + x) * channels;
  return [data[i], data[i + 1], data[i + 2]];
}

export function rgbToHex(rgb: [number, number, number]): string {
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

export function colorDistance(r: number, g: number, b: number, rgb: [number, number, number]): number {
  const dr = r - rgb[0];
  const dg = g - rgb[1];
  const db = b - rgb[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Median colour of a thin border, used as the plate/matte colour. */
export function borderColor(img: RasterImage, thickness = 3): [number, number, number] {
  const { data, width, height, channels } = img;
  const samples: number[][] = [[], [], []];
  const push = (x: number, y: number) => {
    const i = (y * width + x) * channels;
    samples[0].push(data[i]);
    samples[1].push(data[i + 1]);
    samples[2].push(data[i + 2]);
  };
  const t = Math.max(1, Math.min(thickness, Math.floor(Math.min(width, height) / 4)));
  for (let x = 0; x < width; x += 1) {
    for (let d = 0; d < t; d += 1) {
      push(x, d);
      push(x, height - 1 - d);
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let d = 0; d < t; d += 1) {
      push(d, y);
      push(width - 1 - d, y);
    }
  }
  const median = (arr: number[]) => {
    const sorted = Float64Array.from(arr).sort();
    return sorted[sorted.length >> 1] ?? 255;
  };
  return [median(samples[0]), median(samples[1]), median(samples[2])];
}

/** Border noise level (mean absolute deviation) — helps set a sane threshold. */
export function borderNoise(img: RasterImage, plate: [number, number, number], thickness = 3): number {
  const { data, width, height, channels } = img;
  const t = Math.max(1, Math.min(thickness, Math.floor(Math.min(width, height) / 4)));
  let sum = 0;
  let count = 0;
  const visit = (x: number, y: number) => {
    const i = (y * width + x) * channels;
    sum += colorDistance(data[i], data[i + 1], data[i + 2], plate);
    count += 1;
  };
  for (let x = 0; x < width; x += 3) {
    for (let d = 0; d < t; d += 1) {
      visit(x, d);
      visit(x, height - 1 - d);
    }
  }
  for (let y = 0; y < height; y += 3) {
    for (let d = 0; d < t; d += 1) {
      visit(d, y);
      visit(width - 1 - d, y);
    }
  }
  return count ? sum / count : 0;
}
