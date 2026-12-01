import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DEFAULT_DETECTION, DEFAULT_VECTOR, type Project, type ProjectSummary } from '../shared/types';
import { config } from './config';

export interface CreateProjectInput {
  name: string;
  filename: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  dhash: string;
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

class ProjectStore {
  private projects = new Map<string, Project>();

  constructor() {
    ensureDir(config.dataDir);
    this.load();
  }

  private load(): void {
    const dirs = fs.existsSync(config.dataDir) ? fs.readdirSync(config.dataDir, { withFileTypes: true }) : [];
    for (const entry of dirs) {
      if (!entry.isDirectory()) continue;
      const file = path.join(config.dataDir, entry.name, 'project.json');
      if (!fs.existsSync(file)) continue;
      try {
        const project = JSON.parse(fs.readFileSync(file, 'utf8')) as Project;
        // A run cannot survive a restart.
        if (project.status === 'running' || project.status === 'queued') project.status = 'error';
        this.projects.set(project.id, project);
      } catch {
        // skip corrupt project
      }
    }
  }

  projectDir(id: string): string {
    return path.join(config.dataDir, id);
  }

  persist(project: Project): void {
    const dir = this.projectDir(project.id);
    ensureDir(dir);
    const tmp = path.join(dir, 'project.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(project, null, 2));
    fs.renameSync(tmp, path.join(dir, 'project.json'));
  }

  create(input: CreateProjectInput): Project {
    const id = randomUUID();
    const now = new Date().toISOString();
    const project: Project = {
      id,
      name: input.name,
      status: 'uploaded',
      createdAt: now,
      updatedAt: now,
      source: {
        filename: input.filename,
        format: input.format,
        width: input.width,
        height: input.height,
        bytes: input.bytes,
        url: `/media/${id}/source.${input.format === 'jpeg' ? 'jpg' : input.format}`,
        dhash: input.dhash,
      },
      background: null,
      detection: { ...DEFAULT_DETECTION },
      vector: { ...DEFAULT_VECTOR },
      objects: [],
      progress: { stage: 'idle', percent: 0, message: 'Ready to analyse', current: 0, total: 0 },
      logs: [],
      error: null,
      stats: {
        objectCount: 0,
        readyCount: 0,
        totalPaths: 0,
        totalBytes: 0,
        meanMae: null,
        meanSsim: null,
        meanDetail: null,
        durationMs: null,
        vectorShare: 100,
      },
      namer: config.namer,
      artifacts: {},
    };
    this.projects.set(id, project);
    ensureDir(this.projectDir(id));
    this.persist(project);
    return project;
  }

  get(id: string): Project | undefined {
    return this.projects.get(id);
  }

  list(): ProjectSummary[] {
    return [...this.projects.values()]
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        objectCount: p.objects.length,
        readyCount: p.objects.filter((o) => o.status === 'ready').length,
        thumbnailUrl: p.objects.find((o) => o.previewUrl)?.previewUrl ?? null,
        meanMae: p.stats.meanMae,
      }));
  }

  update(project: Project): void {
    project.updatedAt = new Date().toISOString();
    this.projects.set(project.id, project);
    this.persist(project);
  }

  remove(id: string): void {
    this.projects.delete(id);
    const dir = this.projectDir(id);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const store = new ProjectStore();
