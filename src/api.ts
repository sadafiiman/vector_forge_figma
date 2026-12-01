import type { Box, Project, ProjectSummary, RunRequest, VectorSettings } from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the status text
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export const api = {
  listProjects: () => request<{ projects: ProjectSummary[] }>('/api/projects'),

  createProject: (file: File, name?: string) => {
    const form = new FormData();
    form.append('image', file);
    if (name) form.append('name', name);
    return request<{ project: Project; running: boolean }>('/api/projects', { method: 'POST', body: form });
  },

  getProject: (id: string) => request<{ project: Project; running: boolean }>(`/api/projects/${id}`),

  deleteProject: (id: string) => request<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  run: (id: string, body: RunRequest = {}) =>
    request<{ project: Project; running: boolean }>(`/api/projects/${id}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),

  updateObject: (id: string, objectId: string, patch: { name?: string; bbox?: Box }) =>
    request<{ object: unknown; resegmenting: boolean }>(`/api/projects/${id}/objects/${objectId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  deleteObject: (id: string, objectId: string) =>
    request<{ ok: boolean }>(`/api/projects/${id}/objects/${objectId}`, { method: 'DELETE' }),

  regenerateObject: (id: string, objectId: string, vector?: Partial<VectorSettings>) =>
    request<{ object: unknown }>(`/api/projects/${id}/objects/${objectId}/regenerate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vector }),
    }),

  resegmentObject: (id: string, objectId: string) =>
    request<{ object: unknown }>(`/api/projects/${id}/objects/${objectId}/resegment`, { method: 'POST' }),

  addObject: (id: string, bbox: Box, name?: string) =>
    request<{ object: unknown }>(`/api/projects/${id}/objects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bbox, name }),
    }),
};

export const urls = {
  svg: (projectId: string, objectId: string, download = false) =>
    `/api/projects/${projectId}/objects/${objectId}/svg${download ? '?download=1' : ''}`,
  zip: (projectId: string) => `/api/projects/${projectId}/export/zip`,
  sprite: (projectId: string, download = false) =>
    `/api/projects/${projectId}/export/sprite.svg${download ? '?download=1' : ''}`,
  preview: (projectId: string, theme: 'light' | 'dark' = 'light') =>
    `/api/projects/${projectId}/export/preview.png?theme=${theme}`,
  comparison: (projectId: string) => `/api/projects/${projectId}/export/comparison.png`,
  report: (projectId: string) => `/api/projects/${projectId}/export/report.html`,
};
