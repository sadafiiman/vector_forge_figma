import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Project } from '../shared/types';

const SAMPLE = path.resolve(__dirname, '..', 'samples', 'reference.jpg');

let app: Express;
let dataDir: string;
let projectId = '';

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-forge-test-'));
  process.env.DATA_DIR = dataDir;
  process.env.NAMER = 'heuristic';
  process.env.WORKERS = '2';
  const { createApp } = await import('../server/index');
  app = createApp();
});

afterAll(() => {
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

/** Read a binary/text response body regardless of its content type. */
async function getBuffer(url: string): Promise<{ body: Buffer; headers: Record<string, string> }> {
  const res = await request(app)
    .get(url)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    })
    .expect(200);
  return { body: res.body as Buffer, headers: res.headers as Record<string, string> };
}

describe('HTTP API', () => {
  it('reports health', async () => {
    const res = await request(app).get('/api/projects/health').expect(200);
    expect(res.body.ok).toBe(true);
  });

  it('uploads a reference sheet', async () => {
    const res = await request(app)
      .post('/api/projects')
      .field('name', 'Reference')
      .attach('image', fs.readFileSync(SAMPLE), 'reference.jpg')
      .expect(201);
    const project = res.body.project as Project;
    projectId = project.id;
    expect(project.source.width).toBe(1454);
    expect(project.source.height).toBe(1096);
    expect(project.objects).toHaveLength(0);
  });

  it('runs the pipeline synchronously and detects every object', async () => {
    const res = await request(app)
      .post(`/api/projects/${projectId}/run-sync`)
      .send({ detection: { expectedCount: 12 }, vector: { engine: 'quantized' } })
      .expect(200);
    const project = res.body.project as Project;
    expect(project.objects).toHaveLength(12);
    expect(project.stats.readyCount).toBe(12);
    expect(project.status).toBe('ready');

    const names = project.objects.map((o) => o.name);
    expect(names).toContain('calculator');
    expect(names).toContain('dollar-coin');
    for (const object of project.objects) {
      expect(object.svg).toBeTruthy();
      expect(object.svg!.pathCount).toBeGreaterThan(3);
      expect(object.metrics!.mae).toBeLessThan(25);
    }
    expect(project.stats.meanMae).toBeLessThan(12);
    expect(project.stats.meanSsim!).toBeGreaterThan(0.75);
  });

  it('serves each SVG as genuine vector artwork', async () => {
    const project = (await request(app).get(`/api/projects/${projectId}`).expect(200)).body.project as Project;
    for (const object of project.objects) {
      const { body, headers } = await getBuffer(`/api/projects/${projectId}/objects/${object.id}/svg`);
      expect(headers['content-type']).toContain('image/svg+xml');
      const svg = body.toString('utf8');
      expect(svg).toMatch(/<svg[^>]+viewBox=/);
      expect(svg).toMatch(/<path/);
      expect(svg).not.toMatch(/<image\b/);
      expect(svg).not.toMatch(/base64/);
      expect(svg).not.toMatch(/data:image/);
    }
  });

  it('exports a ZIP containing all twelve SVGs', async () => {
    const res = await request(app)
      .get(`/api/projects/${projectId}/export/zip`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const buffer = res.body as Buffer;
    // Count the local file headers in the ZIP (PK\x03\x04).
    let count = 0;
    for (let i = 0; i < buffer.length - 4; i += 1) {
      if (buffer[i] === 0x50 && buffer[i + 1] === 0x4b && buffer[i + 2] === 0x03 && buffer[i + 3] === 0x04) count += 1;
    }
    expect(count).toBeGreaterThanOrEqual(12 + 3);
  });

  it('serves the sprite sheet, preview and report', async () => {
    const sprite = await getBuffer(`/api/projects/${projectId}/export/sprite.svg`);
    const spriteText = sprite.body.toString('utf8');
    expect(spriteText).toMatch(/<svg[^>]+viewBox=/);
    expect(spriteText).toMatch(/<path/);
    const preview = await getBuffer(`/api/projects/${projectId}/export/preview.png?theme=dark`);
    expect(preview.body.length).toBeGreaterThan(1000);
    const report = await request(app).get(`/api/projects/${projectId}/export/report.html`).expect(200);
    expect(report.text).toMatch(/difference/i);
  });

  it('supports renaming, manual box edits and deletion', async () => {
    const project = (await request(app).get(`/api/projects/${projectId}`).expect(200)).body.project as Project;
    const target = project.objects[0];

    const renamed = await request(app)
      .patch(`/api/projects/${projectId}/objects/${target.id}`)
      .send({ name: 'My calculator' })
      .expect(200);
    expect(renamed.body.object.name).toBe('My calculator');

    const added = await request(app)
      .post(`/api/projects/${projectId}/objects`)
      .send({ bbox: { x: 600, y: 300, w: 80, h: 80 }, name: 'Custom' })
      .expect(201);
    const addedId = added.body.object.id as string;

    await request(app).delete(`/api/projects/${projectId}/objects/${addedId}`).expect(200);
    const after = (await request(app).get(`/api/projects/${projectId}`).expect(200)).body.project as Project;
    expect(after.objects.find((o) => o.id === addedId)).toBeUndefined();
  });
});
