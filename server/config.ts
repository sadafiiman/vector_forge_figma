import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  root,
  port: int('PORT', 8787),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data'),
  publicDir: path.resolve(process.env.PUBLIC_DIR ?? path.join(root, 'dist', 'client')),
  maxUploadMb: int('MAX_UPLOAD_MB', 30),
  /** Longest edge the source is decoded at (keeps memory predictable). */
  maxDecodeDim: int('MAX_DECODE_DIM', 2600),
  /** Hard limit on icons processed per sheet, to keep a run bounded. */
  maxObjects: int('MAX_OBJECTS', 48),
  /** How many refinement passes the vectoriser may make per object. */
  maxRefineIterations: int('MAX_REFINE', 2),
  /**
   * Object naming backend:
   *  auto       – local prototype matcher, plus the bundled reference profile
   *  heuristic  – local prototype matcher only
   *  openai     – OpenAI-compatible vision endpoint (falls back to heuristic)
   *  off        – never name; every object stays "Object N"
   */
  namer: (process.env.NAMER ?? 'auto') as 'auto' | 'heuristic' | 'openai' | 'off',
  openai: {
    apiKey: process.env.OPENAI_API_KEY ?? '',
    baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
  },
  /** Concurrency for per-object vectorisation. */
  workers: Math.max(1, int('WORKERS', Math.min(4, Math.max(1, os.cpus().length - 1)))),
  log: (process.env.LOG_LEVEL ?? 'info') as 'debug' | 'info' | 'warn' | 'error',
};

export type AppConfig = typeof config;
