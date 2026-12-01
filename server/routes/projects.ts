import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import type { Box, Project, RunRequest, VectorSettings } from '../../shared/types';
import { config } from '../config';
import { subscribe } from '../logger';
import { buildComparisonSheet, buildReportHtml, buildSpriteSvg, renderSpritePng } from '../pipeline/export';
import { decodeImage } from '../pipeline/image';
import { dhash } from '../pipeline/detect';
import { addManualObject, isRunning, regenerateObject, resegmentObjects, runProject, sourceImagePath, startRun } from '../pipeline/run';
import { store } from '../storage';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

export const projectsRouter = Router();

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
};

function sendProject(res: Response, project: Project, status = 200): void {
  res.status(status).json({ project, running: isRunning(project.id) });
}

projectsRouter.get('/health', (_req, res) => {
  res.json({ ok: true, namer: config.namer, workers: config.workers, maxUploadMb: config.maxUploadMb });
});

projectsRouter.get('/', (_req, res) => {
  res.json({ projects: store.list() });
});

projectsRouter.post('/', upload.single('image'), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded (field name must be "image").' });
    const ext = EXT_BY_MIME[req.file.mimetype] ?? (path.extname(req.file.originalname).replace('.', '') || 'png');
    const projectName = (req.body?.name as string) || path.basename(req.file.originalname || 'reference', path.extname(req.file.originalname || ''));
    const tempId = crypto.randomUUID();
    const tempDir = path.join(config.dataDir, tempId);
    fs.mkdirSync(tempDir, { recursive: true });
    const storedPath = path.join(tempDir, `source.${ext}`);
    fs.writeFileSync(storedPath, req.file.buffer);

    let width = 0;
    let height = 0;
    let hash = '';
    try {
      const img = await decodeImage(storedPath, { maxDim: config.maxDecodeDim });
      width = img.width;
      height = img.height;
      hash = dhash(img);
    } catch {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return res.status(400).json({ error: 'That file could not be decoded as an image.' });
    }

    const project = store.create({
      name: projectName,
      filename: req.file.originalname || `reference.${ext}`,
      format: ext === 'jpg' ? 'jpeg' : ext,
      width,
      height,
      bytes: req.file.size,
      dhash: hash,
    });
    // Move the stored file into the project folder created by the store.
    const finalDir = store.projectDir(project.id);
    fs.mkdirSync(finalDir, { recursive: true });
    fs.renameSync(storedPath, path.join(finalDir, `source.${ext}`));
    fs.rmSync(tempDir, { recursive: true, force: true });
    project.source.url = `/media/${project.id}/source.${ext}`;
    if (ext === 'jpg') project.source.format = 'jpeg';
    store.update(project);
    sendProject(res, project, 201);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

projectsRouter.get('/:id', (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  sendProject(res, project);
});

projectsRouter.delete('/:id', (req, res) => {
  if (!store.get(req.params.id)) return res.status(404).json({ error: 'Project not found' });
  store.remove(req.params.id);
  res.json({ ok: true });
});

projectsRouter.post('/:id/run', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const body = (req.body ?? {}) as RunRequest;
  if (isRunning(project.id)) return sendProject(res, project, 202);
  await startRun(project.id, body);
  sendProject(res, store.get(project.id)!, 202);
});

projectsRouter.post('/:id/run-sync', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const body = (req.body ?? {}) as RunRequest;
  await runProject(project.id, body);
  sendProject(res, store.get(project.id)!);
});

projectsRouter.patch('/:id/objects/:objectId', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const object = project.objects.find((o) => o.id === req.params.objectId);
  if (!object) return res.status(404).json({ error: 'Object not found' });
  let boxChanged = false;
  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    object.name = req.body.name.trim().slice(0, 64);
    object.nameSource = 'manual';
    object.slug = `${object.index + 1}-${object.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
  }
  if (req.body?.bbox) {
    const b = req.body.bbox as Box;
    object.bbox = {
      x: Math.max(0, Math.round(b.x)),
      y: Math.max(0, Math.round(b.y)),
      w: Math.max(4, Math.round(b.w)),
      h: Math.max(4, Math.round(b.h)),
    };
    object.manuallyAdjusted = true;
    boxChanged = true;
  }
  // Delete any existing per-object files when the box changed.
  if (boxChanged) {
    object.status = 'detected';
    object.svg = null;
    object.metrics = null;
    object.previewUrl = null;
    object.previewDarkUrl = null;
    object.cropUrl = null;
    object.referenceUrl = null;
    fs.rmSync(path.join(store.projectDir(project.id), 'objects', object.id), { recursive: true, force: true });
  }
  store.update(project);
  if (boxChanged) {
    void resegmentObjects(project.id, [object.id]);
  }
  res.json({ object, resegmenting: boxChanged });
});

projectsRouter.post('/:id/objects', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const box = req.body?.bbox as Box | undefined;
  if (!box || !box.w || !box.h) return res.status(400).json({ error: 'A bbox {x,y,w,h} is required.' });
  const object = addManualObject(project, box, (req.body?.name as string) ?? '');
  void resegmentObjects(project.id, [object.id]);
  res.status(201).json({ object });
});

projectsRouter.delete('/:id/objects/:objectId', (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const index = project.objects.findIndex((o) => o.id === req.params.objectId);
  if (index < 0) return res.status(404).json({ error: 'Object not found' });
  project.objects.splice(index, 1);
  project.objects.forEach((o, i) => {
    o.index = i;
  });
  fs.rmSync(path.join(store.projectDir(project.id), 'objects', req.params.objectId), { recursive: true, force: true });
  store.update(project);
  res.json({ ok: true });
});

projectsRouter.post('/:id/objects/:objectId/regenerate', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const vector = (req.body?.vector ?? undefined) as Partial<VectorSettings> | undefined;
  try {
    const object = await regenerateObject(project.id, req.params.objectId, vector);
    res.json({ object });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

projectsRouter.post('/:id/objects/:objectId/resegment', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const updated = await resegmentObjects(project.id, [req.params.objectId]);
  const object = updated.objects.find((o) => o.id === req.params.objectId);
  res.json({ object });
});

projectsRouter.get('/:id/objects/:objectId/svg', (req, res) => {
  const project = store.get(req.params.id);
  const object = project?.objects.find((o) => o.id === req.params.objectId);
  if (!project || !object) return res.status(404).json({ error: 'Object not found' });
  const file = path.join(store.projectDir(project.id), 'objects', object.id, 'object.svg');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'SVG not generated yet' });
  const download = req.query.download === '1';
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  if (download) res.setHeader('Content-Disposition', `attachment; filename="${object.slug}.svg"`);
  res.sendFile(file);
});

projectsRouter.get('/:id/export/zip', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  let zip = path.join(store.projectDir(project.id), 'export.zip');
  if (!fs.existsSync(zip)) {
    const { buildExportZip } = await import('../pipeline/export');
    zip = await buildExportZip(project, zip);
  }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${project.name.replace(/[^a-z0-9._-]+/gi, '-')}-svg.zip"`);
  res.sendFile(zip);
});

projectsRouter.get('/:id/export/sprite.svg', (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="${project.id}-sprite.svg"`);
  res.send(buildSpriteSvg(project));
});

projectsRouter.get('/:id/export/preview.png', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const theme = (req.query.theme as string) === 'dark' ? 'dark' : 'light';
  const scale = Number(req.query.scale ?? 1);
  const png = await renderSpritePng(project, theme, Number.isFinite(scale) ? Math.min(2, Math.max(0.25, scale)) : 1);
  res.setHeader('Content-Type', 'image/png');
  res.send(png);
});

projectsRouter.get('/:id/export/comparison.png', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const png = await buildComparisonSheet(project);
  res.setHeader('Content-Type', 'image/png');
  res.send(png);
});

projectsRouter.get('/:id/export/report.html', async (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(await buildReportHtml(project));
});

projectsRouter.get('/:id/events', (req, res) => {
  const project = store.get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: hello\ndata: ${JSON.stringify({ projectId: project.id })}\n\n`);
  const unsubscribe = subscribe((event) => {
    if (event.projectId !== project.id) return;
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

export { sourceImagePath };
