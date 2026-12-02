import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  VECTOR_PRESETS,
  type Background,
  type Box,
  type Project,
  type QualityMetrics,
  type RunRequest,
  type SceneObject,
  type VectorSettings,
} from '../../shared/types';
import { config } from '../config';
import { emitObject, emitStatus, log, setProgress } from '../logger';
import { store } from '../storage';
import { detectObjects, dhash, gridSignature } from './detect';
import { decodeImage, type RasterImage } from './image';
import { buildComparisonSheet, buildExportZip, buildSpriteSvg, renderSpritePng } from './export';
import { buildContexts, createNamer, setSheetFingerprint } from './naming';
import { compareRendered, renderSvgPng, renderSvgRgb, scoreOf } from './quality';
import { vectorizeQuantized } from './quantize';
import { DEFAULT_SEGMENT, maskCropFrom, paddedBox, segmentObject, type SegmentedObject } from './segment';
import { slugify } from './svg';
import { vectorizeObject } from './vectorize';

const activeRuns = new Set<string>();

export function isRunning(projectId: string): boolean {
  return activeRuns.has(projectId);
}

export function sourceImagePath(project: Project): string {
  const ext = project.source.url.split('.').pop() ?? 'png';
  return path.join(store.projectDir(project.id), `source.${ext}`);
}

function plateFor(background: Background | null): { r: number; g: number; b: number } {
  if (!background || background.transparent) return { r: 255, g: 255, b: 255 };
  return { r: background.rgb[0], g: background.rgb[1], b: background.rgb[2] };
}

function emptyMetrics(): QualityMetrics {
  return { mae: 999, maeForeground: 999, ssim: 0, detailRatio: 0, coverage: 0, iterations: 0, verdict: 'needs-review' };
}

interface Attempt {
  svg: string;
  metrics: QualityMetrics;
  settings: VectorSettings;
  pathCount: number;
  layers: ReturnType<typeof vectorizeObject>['layers'];
  engine: 'contour' | 'quantized';
  seg: SegmentedObject;
}

interface ProcessOutcome {
  best: Attempt;
  seg: SegmentedObject;
}

/** Candidate settings, cheapest first; the loop stops as soon as quality is excellent. */
function candidatesFor(settings: VectorSettings): VectorSettings[] {
  const list: VectorSettings[] = [settings];
  if (config.maxRefineIterations <= 0) return list;
  const refined: VectorSettings = {
    ...settings,
    preset: 'custom',
    upscale: Math.min(4, settings.upscale + 1),
    layerDifference: Math.max(3, settings.layerDifference - 2),
    filterSpeckle: Math.max(0, settings.filterSpeckle - 1),
    maskTrim: Math.max(settings.maskTrim, 0.68),
    edgeExtend: Math.max(settings.edgeExtend, 5),
  };
  list.push(refined);
  if (config.maxRefineIterations > 1) {
    list.push({ ...VECTOR_PRESETS.maximum, preset: 'custom' });
  }
  return list;
}

async function processObject(
  project: Project,
  object: SceneObject,
  img: RasterImage,
  settings: VectorSettings,
  reason: string,
  sheetMask?: Uint8Array,
): Promise<ProcessOutcome> {
  const cropBox = paddedBox(object.bbox, project.detection.padding, img.width, img.height);
  object.cropBox = cropBox;
  const background = project.background!;
  const objectMask = sheetMask ? maskCropFrom(sheetMask, img.width, img.height, cropBox) : undefined;

  const makeSeg = (s: VectorSettings) =>
    segmentObject(
      img,
      background,
      cropBox,
      {
        ...DEFAULT_SEGMENT,
        upscale: s.upscale,
        maskTrim: s.maskTrim,
        edgeExtend: s.edgeExtend,
        erode: s.erode,
        maskSmoothing: s.maskSmoothing,
      },
      objectMask,
    );

  const plate = plateFor(background);
  const candidates = candidatesFor(settings);
  let best: Attempt | null = null;
  let attempts = 0;

  const consider = async (
    label: string,
    candidate: VectorSettings,
    engine: 'contour' | 'quantized',
    seg: SegmentedObject,
    run: () => { svg: string; pathCount: number; layers: Attempt['layers'] },
  ): Promise<Attempt> => {
    attempts += 1;
    const started = Date.now();
    const vector = run();
    const rendered = await renderSvgRgb(vector.svg, seg.sourceWidth, seg.sourceHeight, plate);
    const metrics = compareRendered({
      rendered,
      reference: seg.reference,
      width: seg.sourceWidth,
      height: seg.sourceHeight,
      plate,
      iterations: attempts,
    });
    log(
      project,
      'info',
      'validate',
      `${object.name}: ${label} → MAE ${metrics.mae.toFixed(2)}, SSIM ${metrics.ssim.toFixed(3)}, detail ${metrics.detailRatio.toFixed(2)}×, ${vector.pathCount} paths (${Date.now() - started}ms)`,
      { objectId: object.id },
    );
    return { svg: vector.svg, metrics, settings: candidate, pathCount: vector.pathCount, layers: vector.layers, engine, seg };
  };

  const wantContour = settings.engine !== 'quantized';
  const wantQuantized = settings.engine !== 'contour';

  if (wantContour) {
    for (const candidate of candidates) {
      const seg = await makeSeg(candidate);
      const attempt = await consider('contour trace', candidate, 'contour', seg, () =>
        vectorizeObject(seg, candidate, object.slug, object.name, seg.sourceWidth, seg.sourceHeight),
      );
      if (!best || scoreOf(attempt.metrics) < scoreOf(best.metrics)) best = attempt;
      if (best.metrics.mae < 3.2 && best.metrics.ssim > 0.93) break;
    }
  }

  const shouldQuantize = !best || scoreOf(best.metrics) > 1.2 || settings.engine === 'quantized';
  if (wantQuantized && shouldQuantize) {
    for (const candidate of candidates.slice(0, config.maxRefineIterations > 0 ? 2 : 1)) {
      const qSettings: VectorSettings = { ...candidate, engine: 'quantized', upscale: Math.min(4, candidate.upscale + 1) };
      const seg = await makeSeg(qSettings);
      const attempt = await consider('gradient regions', qSettings, 'quantized', seg, () =>
        vectorizeQuantized(
          seg,
          object.slug,
          object.name,
          seg.sourceWidth,
          seg.sourceHeight,
          {
            colors: qSettings.paletteSize,
            epsilon: 1.2,
            precision: qSettings.pathPrecision,
            gradientMinArea: 500,
            minRegionArea: 48,
            smoothPasses: 3,
            contourSmooth: qSettings.contourSmooth,
            preSmooth: true,
          },
          qSettings.optimize,
        ),
      );
      if (!best || scoreOf(attempt.metrics) < scoreOf(best.metrics)) best = attempt;
      // One refined pass is enough for the region engine; a second rarely wins.
      if (best.metrics.mae < 6 && best.metrics.ssim > 0.9) break;
    }
  }

  const chosen = best!;
  const seg = chosen.seg;
  chosen.metrics.iterations = attempts;
  object.status = 'ready';
  object.error = null;
  object.svg = {
    file: `${object.slug}.svg`,
    url: `/media/${project.id}/objects/${object.id}/object.svg`,
    width: seg.sourceWidth,
    height: seg.sourceHeight,
    viewBox: `0 0 ${seg.width} ${seg.height}`,
    bytes: Buffer.byteLength(chosen.svg),
    pathCount: chosen.pathCount,
    layers: chosen.layers,
    vectorOnly: true,
    engine: chosen.engine,
    optimize: chosen.settings.optimize ? 'optimizer' : 'none',
    generatedAt: new Date().toISOString(),
    settings: chosen.settings,
  };
  object.metrics = chosen.metrics;
  object.cropUrl = `/media/${project.id}/objects/${object.id}/crop.png`;
  object.referenceUrl = object.cropUrl;
  object.previewUrl = `/media/${project.id}/objects/${object.id}/preview-light.png`;
  object.previewDarkUrl = `/media/${project.id}/objects/${object.id}/preview-dark.png`;
  object.history.push({
    at: new Date().toISOString(),
    reason,
    settings: chosen.settings,
    metrics: chosen.metrics,
    pathCount: chosen.pathCount,
    bytes: object.svg.bytes,
  });
  if (object.history.length > 12) object.history.splice(0, object.history.length - 12);

  await saveObjectFiles(project, object, seg, chosen.svg, chosen.settings);
  return { best: chosen, seg };
}

async function saveObjectFiles(
  project: Project,
  object: SceneObject,
  seg: SegmentedObject,
  svg: string,
  settings: VectorSettings,
): Promise<void> {
  const dir = path.join(store.projectDir(project.id), 'objects', object.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'object.svg'), svg);
  fs.writeFileSync(
    path.join(dir, 'crop.png'),
    await sharp(seg.reference, { raw: { width: seg.sourceWidth, height: seg.sourceHeight, channels: 3 } })
      .png()
      .toBuffer(),
  );
  fs.writeFileSync(
    path.join(dir, 'preview-light.png'),
    await renderSvgPng(svg, seg.sourceWidth, seg.sourceHeight, { r: 255, g: 255, b: 255 }, 2),
  );
  fs.writeFileSync(
    path.join(dir, 'preview-dark.png'),
    await renderSvgPng(svg, seg.sourceWidth, seg.sourceHeight, { r: 35, g: 35, b: 54 }, 2),
  );
  void settings;
}

function summarise(project: Project, durationMs: number): void {
  const ready = project.objects.filter((o) => o.status === 'ready' && o.svg);
  const maes = ready.map((o) => o.metrics?.mae).filter((v): v is number => typeof v === 'number');
  const ssims = ready.map((o) => o.metrics?.ssim).filter((v): v is number => typeof v === 'number');
  const details = ready.map((o) => o.metrics?.detailRatio).filter((v): v is number => typeof v === 'number');
  project.stats = {
    objectCount: project.objects.length,
    readyCount: ready.length,
    totalPaths: ready.reduce((sum, o) => sum + (o.svg?.pathCount ?? 0), 0),
    totalBytes: ready.reduce((sum, o) => sum + (o.svg?.bytes ?? 0), 0),
    meanMae: maes.length ? Number((maes.reduce((a, b) => a + b, 0) / maes.length).toFixed(2)) : null,
    meanSsim: ssims.length ? Number((ssims.reduce((a, b) => a + b, 0) / ssims.length).toFixed(4)) : null,
    meanDetail: details.length ? Number((details.reduce((a, b) => a + b, 0) / details.length).toFixed(3)) : null,
    durationMs,
    vectorShare: 100,
  };
  project.artifacts = {
    sprite: `/media/${project.id}/sprite.svg`,
    preview: `/media/${project.id}/preview-light.png`,
    previewDark: `/media/${project.id}/preview-dark.png`,
    comparison: `/media/${project.id}/comparison.png`,
    report: `/media/${project.id}/report.html`,
    zip: `/api/projects/${project.id}/export/zip`,
  };
}

/** Full pipeline: analyse → segment → name → vectorise → validate → finalise. */
export async function runProject(projectId: string, request: RunRequest = {}): Promise<Project> {
  const project = store.get(projectId);
  if (!project) throw new Error('Project not found');
  if (activeRuns.has(projectId)) return project;
  activeRuns.add(projectId);

  const started = Date.now();
  project.status = 'running';
  project.error = null;
  project.detection = { ...project.detection, ...(request.detection ?? {}) };
  project.vector = { ...project.vector, ...(request.vector ?? {}) };
  emitStatus(project);
  store.update(project);

  try {
    setProgress(project, { stage: 'decode', percent: 2, message: 'Decoding reference image', current: 0, total: 0 });
    log(project, 'info', 'decode', `Decoding ${project.source.filename} (${project.source.width}×${project.source.height})`);
    const img = await decodeImage(sourceImagePath(project), { maxDim: config.maxDecodeDim });
    project.source.dhash = dhash(img);

    setProgress(project, { stage: 'detect', percent: 10, message: 'Detecting objects' });
    const detection = detectObjects(img, project.detection, config.maxObjects);
    project.background = detection.background;
    log(
      project,
      'info',
      'detect',
      `Plate ${detection.background.transparent ? 'transparent' : detection.background.hex}, threshold ${detection.threshold.toFixed(1)}, ${detection.components.length} object(s)`,
      { data: { noise: Number(detection.noise.toFixed(2)) } },
    );
    if (!detection.components.length) throw new Error('No objects were detected — try lowering the threshold or the minimum area.');

    // Rebuild the object list, keeping names for objects that still line up.
    const previous = new Map(project.objects.map((o) => [o.index, o]));
    project.objects = detection.components.map((component, index) => {
      const old = previous.get(index);
      const slug = slugify(`${index + 1}-object`);
      const object: SceneObject = {
        id: old?.id ?? crypto.randomUUID(),
        index,
        name: old?.name ?? `Object ${index + 1}`,
        slug: old?.slug ?? slug,
        bbox: { x: component.x, y: component.y, w: component.w, h: component.h },
        cropBox: paddedBox(
          { x: component.x, y: component.y, w: component.w, h: component.h },
          project.detection.padding,
          img.width,
          img.height,
        ),
        status: 'detected',
        confidence: 0,
        nameSource: old?.nameSource ?? 'auto',
        manuallyAdjusted: false,
        svg: null,
        cropUrl: null,
        referenceUrl: null,
        previewUrl: null,
        previewDarkUrl: null,
        metrics: null,
        history: [],
        error: null,
      };
      return object;
    });

    setProgress(project, { stage: 'name', percent: 16, message: 'Naming objects' });
    try {
      setSheetFingerprint(gridSignature(img, 16), img.width, img.height);
      const namer = createNamer();
      const contexts = await buildContexts(img, detection.components.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h })), project.detection);
      const suggestions = await namer.nameObjects(contexts);
      project.objects.forEach((object, i) => {
        const suggestion = suggestions[i];
        if (!suggestion) return;
        if (object.nameSource === 'manual') return;
        object.name = suggestion.name;
        object.confidence = suggestion.confidence;
        object.nameSource = suggestion.source === 'off' ? 'auto' : suggestion.source;
        object.nameAlternatives = suggestion.alternatives;
        object.slug = slugify(`${i + 1}-${suggestion.name}`);
      });
      log(project, 'success', 'name', `Named ${project.objects.length} object(s) with "${namer.id}" namer`);
    } catch (error) {
      log(project, 'warn', 'name', `Naming skipped: ${(error as Error).message}`);
      project.objects.forEach((object, i) => {
        if (object.nameSource !== 'manual') object.slug = slugify(`${i + 1}-${object.name}`);
      });
    }

    // Vectorise each object.
    const total = project.objects.length;
    let completed = 0;
    let cursor = 0;
    const failures: string[] = [];
    const workers = Array.from({ length: Math.min(config.workers, total) }, async () => {
      while (cursor < total) {
        const index = cursor;
        cursor += 1;
        const object = project.objects[index];
        object.status = 'processing';
        emitObject(project.id, object.id);
        log(project, 'info', 'segment', `${object.name}: segmenting ${object.bbox.w}×${object.bbox.h}px`, { objectId: object.id });
        try {
          await processObject(project, object, img, project.vector, 'initial run', detection.mask);
        } catch (error) {
          object.status = 'error';
          object.error = (error as Error).message;
          failures.push(`${object.name}: ${object.error}`);
          log(project, 'error', 'vectorize', `${object.name} failed: ${object.error}`, { objectId: object.id });
        }
        completed += 1;
        emitObject(project.id, object.id);
        setProgress(project, {
          stage: 'vectorize',
          percent: 16 + Math.round((completed / total) * 78),
          message: `Vectorised ${completed} of ${total}`,
          current: completed,
          total,
        });
        store.update(project);
      }
    });
    await Promise.all(workers);

    summarise(project, Date.now() - started);
    setProgress(project, { stage: 'finalize', percent: 96, message: 'Building previews and sprite', current: total, total });
    fs.writeFileSync(path.join(store.projectDir(project.id), 'sprite.svg'), buildSpriteSvg(project));
    fs.writeFileSync(path.join(store.projectDir(project.id), 'preview-light.png'), await renderSpritePng(project, 'light', 1));
    fs.writeFileSync(path.join(store.projectDir(project.id), 'preview-dark.png'), await renderSpritePng(project, 'dark', 1));
    fs.writeFileSync(path.join(store.projectDir(project.id), 'comparison.png'), await buildComparisonSheet(project));
    // Build the ZIP eagerly so the download is instant.
    await buildExportZip(project, path.join(store.projectDir(project.id), 'export.zip'));

    project.status = failures.length === total ? 'error' : 'ready';
    if (failures.length) project.error = `${failures.length} object(s) failed: ${failures[0]}`;
    setProgress(project, { stage: 'done', percent: 100, message: failures.length ? 'Completed with errors' : 'All objects rebuilt as vector', current: total, total });
    log(
      project,
      failures.length ? 'warn' : 'success',
      'done',
      `Done in ${((Date.now() - started) / 1000).toFixed(1)}s — ${project.stats.readyCount}/${project.stats.objectCount} objects, ${project.stats.totalPaths} paths, ${(project.stats.totalBytes / 1024 / 1024).toFixed(2)} MB, mean MAE ${project.stats.meanMae}`,
    );
  } catch (error) {
    project.status = 'error';
    project.error = (error as Error).message;
    setProgress(project, { stage: 'error', percent: 100, message: project.error });
    log(project, 'error', 'error', project.error);
  } finally {
    activeRuns.delete(projectId);
    emitStatus(project);
    store.update(project);
  }
  return project;
}

export async function startRun(projectId: string, request: RunRequest = {}): Promise<void> {
  const project = store.get(projectId);
  if (!project) throw new Error('Project not found');
  if (activeRuns.has(projectId)) return;
  project.status = 'queued';
  store.update(project);
  void runProject(projectId, request);
}

/** Re-vectorise a single object (after a manual rename / box edit / settings change). */
export async function regenerateObject(projectId: string, objectId: string, vector?: Partial<VectorSettings>): Promise<SceneObject> {
  const project = store.get(projectId);
  if (!project) throw new Error('Project not found');
  const object = project.objects.find((o) => o.id === objectId);
  if (!object) throw new Error('Object not found');
  const settings: VectorSettings = { ...project.vector, ...(vector ?? {}), preset: vector?.preset ?? project.vector.preset };
  const img = await decodeImage(sourceImagePath(project), { maxDim: config.maxDecodeDim });
  const detection = detectObjects(img, project.detection, config.maxObjects);
  if (!project.background) project.background = detection.background;
  object.status = 'processing';
  emitObject(project.id, object.id);
  try {
    await processObject(project, object, img, settings, 'regenerate', detection.mask);
  } catch (error) {
    object.status = 'error';
    object.error = (error as Error).message;
  }
  summarise(project, project.stats.durationMs ?? 0);
  store.update(project);
  emitObject(project.id, object.id);
  emitStatus(project);
  return object;
}

/** Re-segment several objects after manual bbox edits. */
export async function resegmentObjects(projectId: string, objectIds: string[]): Promise<Project> {
  const project = store.get(projectId);
  if (!project) throw new Error('Project not found');
  const img = await decodeImage(sourceImagePath(project), { maxDim: config.maxDecodeDim });
  const detection = detectObjects(img, project.detection, config.maxObjects);
  if (!project.background) project.background = detection.background;
  for (const id of objectIds) {
    const object = project.objects.find((o) => o.id === id);
    if (!object) continue;
    object.status = 'processing';
    emitObject(project.id, id);
    try {
      await processObject(project, object, img, project.vector, 'manual box', detection.mask);
    } catch (error) {
      object.status = 'error';
      object.error = (error as Error).message;
    }
    emitObject(project.id, id);
  }
  summarise(project, project.stats.durationMs ?? 0);
  store.update(project);
  emitStatus(project);
  return project;
}

export function addManualObject(project: Project, box: Box, name: string): SceneObject {
  const slugBase = slugify(name || `object-${project.objects.length + 1}`);
  const slug = project.objects.some((o) => o.slug === slugBase) ? `${slugBase}-${project.objects.length + 1}` : slugBase;
  const object: SceneObject = {
    id: crypto.randomUUID(),
    index: project.objects.length,
    name: name || `Object ${project.objects.length + 1}`,
    slug,
    bbox: box,
    cropBox: box,
    status: 'detected',
    confidence: 1,
    nameSource: 'manual',
    manuallyAdjusted: true,
    svg: null,
    cropUrl: null,
    referenceUrl: null,
    previewUrl: null,
    previewDarkUrl: null,
    metrics: null,
    history: [],
    error: null,
  };
  project.objects.push(object);
  store.update(project);
  return object;
}

export { emptyMetrics };
