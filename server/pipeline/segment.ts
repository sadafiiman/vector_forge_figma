import sharp from 'sharp';
import type { Background, Box } from '../../shared/types';
import type { RasterImage } from './image';

export interface SegmentOptions {
  /** Raster upscale before tracing. */
  upscale: number;
  /** Half-way coverage factor for the silhouette. */
  maskTrim: number;
  /** Matte decontamination distance (traced pixels). */
  edgeExtend: number;
  /** Inward erosion of the silhouette (traced pixels). */
  erode: number;
  /** Median/blur radius for the key mask, in source pixels. */
  maskSmoothing: number;
  /** Minimum connected island size, in source pixels. */
  minComponent: number;
}

export const DEFAULT_SEGMENT: SegmentOptions = {
  upscale: 3,
  maskTrim: 0.65,
  edgeExtend: 4,
  erode: 2,
  maskSmoothing: 3,
  minComponent: 16,
};

export interface SegmentedObject {
  /** Traced resolution RGBA (background alpha = 0). */
  rgba: Buffer;
  width: number;
  height: number;
  /** Source crop size in original pixels. */
  sourceWidth: number;
  sourceHeight: number;
  cropBox: Box;
  /** Source crop flattened on the plate, RGB. */
  reference: Buffer;
  /** Reference used for previews / diffing (RGB, dims = crop). */
  referenceWidth: number;
  referenceHeight: number;
  /** Matte at traced resolution (255 = object). */
  alpha: Uint8Array;
  /** Object pixels / crop area. */
  coverage: number;
  /** Reserved chroma key used to paint the transparent region. */
  keyColor: { r: number; g: number; b: number };
}

export function maxFilterFloat(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  if (radius <= 0) return src;
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let m = -Infinity;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let k = x0; k <= x1; k += 1) if (src[row + k] > m) m = src[row + k];
      tmp[row + x] = m;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let m = -Infinity;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height - 1, y + radius);
      for (let k = y0; k <= y1; k += 1) if (tmp[k * width + x] > m) m = tmp[k * width + x];
      out[y * width + x] = m;
    }
  }
  return out;
}

export function blurField(src: Float32Array, width: number, height: number, radius: number, passes = 2): Float32Array {
  if (radius <= 0) return src;
  let a = Float32Array.from(src);
  const b = new Float32Array(src.length);
  const win = 2 * radius + 1;
  const clampi = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
  for (let p = 0; p < passes; p += 1) {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) sum += a[row + clampi(k, width - 1)];
      for (let x = 0; x < width; x += 1) {
        b[row + x] = sum / win;
        sum += a[row + clampi(x + radius + 1, width - 1)] - a[row + clampi(x - radius, width - 1)];
      }
    }
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) sum += b[clampi(k, height - 1) * width + x];
      for (let y = 0; y < height; y += 1) {
        a[y * width + x] = sum / win;
        sum += b[clampi(y + radius + 1, height - 1) * width + x] - b[clampi(y - radius, height - 1) * width + x];
      }
    }
  }
  return a;
}

/** Flood fill from the border across pixels within `tol` of the plate colour. */
export function floodFillBackground(dist: Float32Array, width: number, height: number, tol: number): Float32Array {
  const isBg = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let sp = 0;
  const push = (i: number) => {
    if (!isBg[i] && dist[i] <= tol) {
      isBg[i] = 1;
      stack[sp] = i;
      sp += 1;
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
  return Float32Array.from(isBg);
}

/** Separable binary max filter over a 0/1 mask. */
function maxFilterU8(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let v = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let k = x0; k <= x1; k += 1) if (mask[row + k]) { v = 1; break; }
      tmp[row + x] = v;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let v = 0;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height - 1, y + radius);
      for (let k = y0; k <= y1; k += 1) if (tmp[k * width + x]) { v = 1; break; }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** Morphological closing of a 0/1 object mask (bridges thin threshold gaps). */
function closeObjectMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const dilated = maxFilterU8(mask, width, height, radius);
  const inverted = new Uint8Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) inverted[i] = dilated[i] ? 0 : 1;
  const erodedInverse = maxFilterU8(inverted, width, height, radius);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) out[i] = erodedInverse[i] ? 0 : 1;
  return out;
}

/**
 * Fill background regions that are fully enclosed by the object (holes such as
 * the key ring or the space between a padlock shackle and body). Only regions
 * reachable from the crop border stay background.
 */
export function fillHoles(bg: Uint8Array, width: number, height: number): void {
  const reachable = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let sp = 0;
  const push = (i: number) => {
    if (bg[i] && !reachable[i]) {
      reachable[i] = 1;
      stack[sp] = i;
      sp += 1;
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
  for (let i = 0; i < bg.length; i += 1) if (bg[i] && !reachable[i]) bg[i] = 0;
}

/** Drops foreground islands smaller than `minArea` pixels. */
export function despeckle(isBg: Uint8Array, width: number, height: number, minArea: number): void {
  if (minArea <= 1) return;
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const members = new Int32Array(Math.max(1, Math.ceil(minArea) + 1));
  for (let start = 0; start < width * height; start += 1) {
    if (isBg[start] || seen[start]) continue;
    let sp = 0;
    let count = 0;
    let big = false;
    const visit = (i: number) => {
      if (!big) {
        if (count < members.length) {
          members[count] = i;
          count += 1;
        } else {
          big = true;
        }
      }
    };
    seen[start] = 1;
    visit(start);
    stack[sp] = start;
    sp += 1;
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % width;
      const y = (i - x) / width;
      const neighbors = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1];
      for (const n of neighbors) {
        if (n >= 0 && !isBg[n] && !seen[n]) {
          seen[n] = 1;
          visit(n);
          stack[sp] = n;
          sp += 1;
        }
      }
    }
    if (!big) for (let k = 0; k < count; k += 1) isBg[members[k]] = 1;
  }
}

function cropSource(img: RasterImage, box: Box): Buffer {
  const out = Buffer.alloc(box.w * box.h * 3);
  for (let y = 0; y < box.h; y += 1) {
    for (let x = 0; x < box.w; x += 1) {
      const si = ((box.y + y) * img.width + (box.x + x)) * img.channels;
      const di = (y * box.w + x) * 3;
      out[di] = img.data[si];
      out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2];
    }
  }
  return out;
}

export function clampBox(box: Box, width: number, height: number): Box {
  const x = Math.max(0, Math.min(width - 1, Math.floor(box.x)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(box.y)));
  const w = Math.max(1, Math.min(width - x, Math.round(box.w)));
  const h = Math.max(1, Math.min(height - y, Math.round(box.h)));
  return { x, y, w, h };
}

export function paddedBox(bbox: Box, padding: number, width: number, height: number): Box {
  return clampBox({ x: bbox.x - padding, y: bbox.y - padding, w: bbox.w + padding * 2, h: bbox.h + padding * 2 }, width, height);
}

/**
 * Extract one illustration from the sheet and key out the plate.
 *
 * The matte decision runs on a *smoothed* copy of the crop (so JPEG block
 * noise cannot make the outline ragged) while the colours that are actually
 * traced come from a sharp Lanczos upscale. Edge pixels borrow the colour of
 * the nearest interior pixel so the outline does not carry the pale plate
 * colour when the SVG is placed on a dark surface.
 */
/**
 * Upscale a 0/1 mask with Lanczos and return a 0/1 mask at the target size.
 *
 * Sharp turns single-channel raw input into a 3-channel (sRGB) output, so the
 * stride has to be read from the result instead of assumed to be 1.
 */
async function upscaleMask(
  src: Uint8Array | Buffer,
  width: number,
  height: number,
  targetW: number,
  targetH: number,
): Promise<Uint8Array> {
  const { data, info } = await sharp(src, { raw: { width, height, channels: 1 } })
    .resize(targetW, targetH, { kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = new Uint8Array(targetW * targetH);
  const stride = info.channels;
  for (let i = 0; i < out.length; i += 1) out[i] = data[i * stride] > 127 ? 1 : 0;
  return out;
}

/** Extract the object mask for a crop from the sheet-wide foreground mask. */
export function maskCropFrom(
  mask: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  cropBox: Box,
): Uint8Array {
  const out = new Uint8Array(cropBox.w * cropBox.h);
  for (let y = 0; y < cropBox.h; y += 1) {
    for (let x = 0; x < cropBox.w; x += 1) {
      const sx = cropBox.x + x;
      const sy = cropBox.y + y;
      out[y * cropBox.w + x] = sx >= 0 && sy >= 0 && sx < imageWidth && sy < imageHeight ? mask[sy * imageWidth + sx] : 0;
    }
  }
  return out;
}

export async function segmentObject(
  img: RasterImage,
  background: Background,
  cropBox: Box,
  options: SegmentOptions = DEFAULT_SEGMENT,
  objectMask?: Uint8Array,
): Promise<SegmentedObject> {
  const up = Math.max(1, Math.round(options.upscale));
  const sw = Math.max(1, Math.round(cropBox.w * up));
  const sh = Math.max(1, Math.round(cropBox.h * up));

  const rgbCrop = cropSource(img, cropBox);
  const rgbUp = await sharp(rgbCrop, { raw: { width: cropBox.w, height: cropBox.h, channels: 3 } })
    .resize(sw, sh, { kernel: 'lanczos3' })
    .raw()
    .toBuffer();

  let isBg: Uint8Array;

  if (background.transparent) {
    // The upload already has an alpha matte: trust it, just upscale it.
    const alphaSrc = Buffer.alloc(cropBox.w * cropBox.h);
    for (let y = 0; y < cropBox.h; y += 1) {
      for (let x = 0; x < cropBox.w; x += 1) {
        const si = ((cropBox.y + y) * img.width + (cropBox.x + x)) * img.channels;
        alphaSrc[y * cropBox.w + x] = img.data[si + (img.channels - 1)];
      }
    }
    const alphaUp = await upscaleMask(alphaSrc, cropBox.w, cropBox.h, sw, sh);
    isBg = new Uint8Array(sw * sh);
    for (let i = 0; i < sw * sh; i += 1) isBg[i] = alphaUp[i] ? 0 : 1;
  } else {
    // Which pixels are *unambiguously* background?
    //
    // A flat flood fill is unreliable here: the illustrations are white on a
    // white plate, so a fill can leak into a white body wherever the outline
    // is faint. The sheet-wide detection mask already separates the objects at
    // a fixed colour distance, so it is the primary key; the flood fill is only
    // a fallback (e.g. for manually drawn boxes outside the detected scene).
    const lowBg = new Uint8Array(cropBox.w * cropBox.h);
    if (objectMask) {
      // White bodies can sit under the colour threshold, so the detected mask
      // is an outline rather than a solid shape: close small gaps and fill the
      // enclosed interior before using it as the silhouette.
      const object = new Uint8Array(cropBox.w * cropBox.h);
      for (let i = 0; i < object.length; i += 1) object[i] = objectMask[i] ? 1 : 0;
      const closed = closeObjectMask(object, cropBox.w, cropBox.h, 2);
      for (let i = 0; i < lowBg.length; i += 1) lowBg[i] = closed[i] ? 0 : 1;
      fillHoles(lowBg, cropBox.w, cropBox.h);
    } else {
      const lowDist = new Float32Array(cropBox.w * cropBox.h);
      for (let i = 0; i < cropBox.w * cropBox.h; i += 1) {
        const dr = rgbCrop[i * 3] - background.rgb[0];
        const dg = rgbCrop[i * 3 + 1] - background.rgb[1];
        const db = rgbCrop[i * 3 + 2] - background.rgb[2];
        lowDist[i] = Math.sqrt(dr * dr + dg * dg + db * db);
      }
      const flooded = floodFillBackground(lowDist, cropBox.w, cropBox.h, 2);
      for (let i = 0; i < lowBg.length; i += 1) lowBg[i] = flooded[i] > 0 ? 1 : 0;
      fillHoles(lowBg, cropBox.w, cropBox.h);
    }

    const bgBuf = Buffer.alloc(cropBox.w * cropBox.h);
    for (let i = 0; i < lowBg.length; i += 1) bgBuf[i] = lowBg[i] ? 255 : 0;
    const bgUp = await upscaleMask(bgBuf, cropBox.w, cropBox.h, sw, sh);

    // Smoothed distance-to-plate field: used to place the silhouette on the
    // half-way coverage contour instead of on the raw threshold contour.
    let maskLow: Buffer = rgbCrop;
    if (options.maskSmoothing > 0) {
      let pipe = sharp(rgbCrop, { raw: { width: cropBox.w, height: cropBox.h, channels: 3 } }).median(3);
      pipe = pipe.blur(Math.max(0.3, options.maskSmoothing));
      maskLow = await pipe.raw().toBuffer();
    }
    const maskUp = await sharp(maskLow, { raw: { width: cropBox.w, height: cropBox.h, channels: 3 } })
      .resize(sw, sh, { kernel: 'lanczos3' })
      .raw()
      .toBuffer();
    const dist = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i += 1) {
      const dr = maskUp[i * 3] - background.rgb[0];
      const dg = maskUp[i * 3 + 1] - background.rgb[1];
      const db = maskUp[i * 3 + 2] - background.rgb[2];
      dist[i] = Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const dUse = blurField(dist, sw, sh, Math.max(1, Math.round(up)));
    const localMax = maxFilterFloat(dUse, sw, sh, Math.max(1, Math.round(1.2 * up)));

    const bandRadius = Math.max(1, Math.round(1.4 * up));
    const nearBg = maxFilterFloat(Float32Array.from(bgUp), sw, sh, bandRadius);

    isBg = new Uint8Array(sw * sh);
    for (let i = 0; i < sw * sh; i += 1) {
      const rawBg = bgUp[i];
      if (rawBg) {
        isBg[i] = 1;
      } else if (nearBg[i] > 0) {
        // In the matte band, keep only pixels past the half-way point towards
        // the object colour — this trims the anti-aliased fringe cleanly.
        isBg[i] = dUse[i] < options.maskTrim * Math.max(localMax[i], 1) ? 1 : 0;
      }
    }

    despeckle(isBg, sw, sh, Math.max(1, Math.round(options.minComponent * up * up)));
  }

  // Inward erosion removes any residual bright fringe on the silhouette.
  if (options.erode > 0) {
    const grown = maxFilterFloat(Float32Array.from(isBg, (v) => v), sw, sh, Math.round(options.erode));
    for (let i = 0; i < sw * sh; i += 1) if (grown[i] > 0) isBg[i] = 1;
  }

  // Matte decontamination: each rim pixel borrows the nearest interior colour.
  const owner = new Int32Array(sw * sh).fill(-1);
  if (options.edgeExtend > 0) {
    const rim = maxFilterFloat(Float32Array.from(isBg, (v) => v), sw, sh, Math.round(options.edgeExtend));
    const qIdx = new Int32Array(sw * sh);
    const qOwner = new Int32Array(sw * sh);
    let qs = 0;
    let qe = 0;
    for (let i = 0; i < sw * sh; i += 1) {
      if (!isBg[i] && rim[i] === 0) {
        owner[i] = i;
        qIdx[qe] = i;
        qOwner[qe] = i;
        qe += 1;
      }
    }
    while (qs < qe) {
      const i = qIdx[qs];
      const src = qOwner[qs];
      qs += 1;
      const x = i % sw;
      const y = (i - x) / sw;
      const step = (n: number) => {
        if (!isBg[n] && owner[n] < 0) {
          owner[n] = src;
          qIdx[qe] = n;
          qOwner[qe] = src;
          qe += 1;
        }
      };
      if (x > 0) step(i - 1);
      if (x < sw - 1) step(i + 1);
      if (y > 0) step(i - sw);
      if (y < sh - 1) step(i + sw);
    }
  }

  if (process.env.SEG_DEBUG && cropBox.w === 240) {
    const probes: [number, number][] = [
      [624, 264],
      [660, 400],
      [600, 700],
    ];
    for (const [px, py] of probes) {
      const i = py * sw + px;
      // eslint-disable-next-line no-console
      console.error(
        `[seg] probe ${px},${py} isBg=${isBg[i]} owner=${owner[i]} rgbUp=${rgbUp[i * 3]},${rgbUp[i * 3 + 1]} ownerColor=${owner[i] >= 0 ? rgbUp[owner[i] * 3] : -1}`,
      );
    }
    let rightObj = 0;
    let rightSeeds = 0;
    for (let y = 100; y < sh - 100; y += 1) {
      for (let x = 560; x < Math.min(sw, 720); x += 1) {
        const i = y * sw + x;
        if (!isBg[i]) {
          rightObj += 1;
          if (owner[i] === i) rightSeeds += 1;
        }
      }
    }
    // eslint-disable-next-line no-console
    console.error(`[seg] right window object=${rightObj} seeds=${rightSeeds}`);
  }

  const rgba = Buffer.alloc(sw * sh * 4);
  let objectPixels = 0;
  const alpha = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i += 1) {
    const src = owner[i] >= 0 ? owner[i] : i;
    rgba[i * 4] = rgbUp[src * 3];
    rgba[i * 4 + 1] = rgbUp[src * 3 + 1];
    rgba[i * 4 + 2] = rgbUp[src * 3 + 2];
    const bg = isBg[i] ? 0 : 255;
    rgba[i * 4 + 3] = bg;
    alpha[i] = bg;
    if (bg) objectPixels += 1;
  }

  return {
    rgba,
    width: sw,
    height: sh,
    sourceWidth: cropBox.w,
    sourceHeight: cropBox.h,
    cropBox,
    reference: rgbCrop,
    referenceWidth: cropBox.w,
    referenceHeight: cropBox.h,
    alpha,
    coverage: objectPixels / (sw * sh),
    keyColor: { r: 255, g: 0, b: 0 },
  };
}
