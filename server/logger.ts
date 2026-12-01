import { EventEmitter } from 'node:events';
import type { LogEntry, PipelineStage, Project, ProjectProgress } from '../shared/types';

const bus = new EventEmitter();
bus.setMaxListeners(0);

const MAX_LOGS = 400;

let counter = 0;

export interface ProjectEvent {
  type: 'log' | 'progress' | 'status' | 'object';
  projectId: string;
  log?: LogEntry;
  progress?: ProjectProgress;
  status?: Project['status'];
  objectId?: string;
}

export function log(
  project: Project,
  level: LogEntry['level'],
  stage: PipelineStage,
  message: string,
  extra: { objectId?: string; data?: Record<string, unknown>; silent?: boolean } = {},
): LogEntry {
  const entry: LogEntry = {
    id: (counter += 1),
    at: new Date().toISOString(),
    level,
    stage,
    message,
    objectId: extra.objectId,
    data: extra.data,
  };
  project.logs.push(entry);
  if (project.logs.length > MAX_LOGS) project.logs.splice(0, project.logs.length - MAX_LOGS);
  if (!extra.silent) bus.emit('event', { type: 'log', projectId: project.id, log: entry } satisfies ProjectEvent);
  return entry;
}

export function setProgress(project: Project, progress: Partial<ProjectProgress>): void {
  project.progress = { ...project.progress, ...progress };
  bus.emit('event', { type: 'progress', projectId: project.id, progress: project.progress } satisfies ProjectEvent);
}

export function emitStatus(project: Project): void {
  bus.emit('event', { type: 'status', projectId: project.id, status: project.status } satisfies ProjectEvent);
}

export function emitObject(projectId: string, objectId: string): void {
  bus.emit('event', { type: 'object', projectId, objectId } satisfies ProjectEvent);
}

export function subscribe(listener: (event: ProjectEvent) => void): () => void {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}
