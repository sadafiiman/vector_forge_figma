import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, urls } from './api';
import { CompareDialog } from './components/CompareDialog';
import { DetectionStage } from './components/DetectionStage';
import { LogPanel } from './components/LogPanel';
import { ObjectCard } from './components/ObjectCard';
import { SettingsPanel } from './components/SettingsPanel';
import { Uploader } from './components/Uploader';
import {
  IconArchive,
  IconDownload,
  IconExternal,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconSpark,
  IconTerminal,
  IconTrash,
  IconX,
} from './components/icons';
import { DEFAULT_DETECTION, DEFAULT_VECTOR, VECTOR_PRESETS, type Box, type Project, type ProjectSummary } from './types';

interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success';
  message: string;
}

const STAGES: { key: string; label: string }[] = [
  { key: 'decode', label: 'Decode sheet' },
  { key: 'detect', label: 'Detect objects' },
  { key: 'name', label: 'Name objects' },
  { key: 'vectorize', label: 'Reconstruct SVG' },
  { key: 'finalize', label: 'Render previews' },
  { key: 'done', label: 'Done' },
];

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [running, setRunning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [tab, setTab] = useState<'objects' | 'stage' | 'logs'>('stage');
  const [showSettings, setShowSettings] = useState(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const projectIdRef = useRef<string | null>(null);

  const toast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200);
  }, []);

  const refresh = useCallback(async (id?: string) => {
    try {
      const target = id ?? projectIdRef.current;
      if (!target) return;
      const { project: fresh, running: isRunning } = await api.getProject(target);
      if (projectIdRef.current === target) {
        setProject(fresh);
        setRunning(isRunning);
      }
    } catch (e) {
      // A project may have been deleted in another tab.
      if (String(e).includes('404')) setProject(null);
    }
  }, []);

  useEffect(() => {
    api
      .listProjects()
      .then(({ projects: list }) => {
        setProjects(list);
        if (list.length && !projectIdRef.current) openProject(list[0].id);
      })
      .catch(() => toast('Could not reach the API — is the server running?', 'error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openProject = useCallback(
    async (id: string) => {
      projectIdRef.current = id;
      setSelectedId(null);
      setProject(null);
      await refresh(id);
    },
    [refresh],
  );

  // Poll while a run is active; slow-poll otherwise.
  useEffect(() => {
    if (!project) return;
    const interval = window.setInterval(() => refresh(), running ? 900 : 4000);
    return () => window.clearInterval(interval);
  }, [project, running, refresh]);

  const onUpload = useCallback(
    async (file: File) => {
      setUploading(true);
      setError(null);
      try {
        const { project: created } = await api.createProject(file, file.name.replace(/\.[^.]+$/, ''));
        toast(`Uploaded ${file.name}`, 'success');
        setProjects((p) => [
          {
            id: created.id,
            name: created.name,
            status: created.status,
            createdAt: created.createdAt,
            updatedAt: created.updatedAt,
            objectCount: 0,
            readyCount: 0,
            thumbnailUrl: null,
            meanMae: null,
          },
          ...p,
        ]);
        await openProject(created.id);
        setUploading(false);
        await api.run(created.id, {});
        setRunning(true);
        refresh(created.id);
      } catch (e) {
        setUploading(false);
        setError((e as Error).message);
        toast((e as Error).message, 'error');
      }
    },
    [openProject, refresh, toast],
  );

  const startRun = useCallback(
    async (body = {}) => {
      if (!project) return;
      setRunning(true);
      try {
        await api.run(project.id, body);
        toast('Reconstruction started', 'info');
        refresh(project.id);
      } catch (e) {
        setRunning(false);
        toast((e as Error).message, 'error');
      }
    },
    [project, refresh, toast],
  );

  const patchDetection = (patch: Partial<Project['detection']>) => {
    setProject((p) => (p ? { ...p, detection: { ...p.detection, ...patch } } : p));
  };
  const patchVector = (patch: Partial<Project['vector']>) => {
    setProject((p) => (p ? { ...p, vector: { ...p.vector, ...patch } } : p));
  };

  const renameObject = async (id: string, name: string) => {
    if (!project) return;
    setProject((p) =>
      p ? { ...p, objects: p.objects.map((o) => (o.id === id ? { ...o, name, nameSource: 'manual' } : o)) } : p,
    );
    try {
      await api.updateObject(project.id, id, { name });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const updateBox = async (id: string, bbox: Box) => {
    if (!project) return;
    setProject((p) =>
      p
        ? {
            ...p,
            objects: p.objects.map((o) =>
              o.id === id ? { ...o, bbox, status: 'processing', svg: null, metrics: null } : o,
            ),
          }
        : p,
    );
    try {
      await api.updateObject(project.id, id, { bbox });
      toast('Re-segmenting the corrected box…', 'info');
      refresh(project.id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const addBox = async (bbox: Box) => {
    if (!project) return;
    setAddMode(false);
    try {
      const { object } = await api.addObject(project.id, bbox, `Object ${project.objects.length + 1}`);
      toast('Object added — reconstructing', 'success');
      setSelectedId((object as { id: string }).id);
      refresh(project.id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const deleteObject = async (id: string) => {
    if (!project) return;
    setProject((p) => (p ? { ...p, objects: p.objects.filter((o) => o.id !== id) } : p));
    try {
      await api.deleteObject(project.id, id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const regenerate = async (id: string) => {
    if (!project) return;
    setProject((p) => (p ? { ...p, objects: p.objects.map((o) => (o.id === id ? { ...o, status: 'processing' } : o)) } : p));
    try {
      await api.regenerateObject(project.id, id);
      refresh(project.id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const deleteProject = async () => {
    if (!project) return;
    if (!window.confirm(`Delete “${project.name}” and all of its files?`)) return;
    await api.deleteProject(project.id);
    const remaining = projects.filter((p) => p.id !== project.id);
    setProjects(remaining);
    projectIdRef.current = null;
    setProject(null);
    if (remaining.length) openProject(remaining[0].id);
  };

  const compareObject = useMemo(
    () => project?.objects.find((o) => o.id === compareId) ?? null,
    [project, compareId],
  );

  const selectedObject = project?.objects.find((o) => o.id === selectedId) ?? null;
  const stageIndex = STAGES.findIndex((s) => s.key === project?.progress.stage);

  const stats = project?.stats;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <IconSpark width={17} height={17} />
          </span>
          <span>
            Vector Forge
            <small>3D sheet → editable SVG</small>
          </span>
        </div>

        <div className="row" style={{ gap: 10 }}>
          <select
            value={project?.id ?? ''}
            onChange={(e) => e.target.value && openProject(e.target.value)}
            style={{ minWidth: 190 }}
            aria-label="Project"
          >
            {!projects.length ? <option value="">No projects yet</option> : null}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.readyCount}/{p.objectCount}
              </option>
            ))}
          </select>
        </div>

        <div className="spacer" />

        {project ? (
          <>
            <span className="chip">
              <span className={`dot${running ? ' busy' : ''}`} />
              {running ? 'Reconstructing…' : project.status}
            </span>
            {stats?.meanMae != null ? (
              <span className="chip">
                mean MAE <b>{stats.meanMae}</b>
              </span>
            ) : null}
            {stats ? (
              <span className="chip">
                <b>{stats.readyCount}</b>/{stats.objectCount} objects
              </span>
            ) : null}
            {stats?.totalPaths ? (
              <span className="chip">
                <b>{stats.totalPaths.toLocaleString()}</b> paths
              </span>
            ) : null}
          </>
        ) : null}

        <button className="btn icon ghost" onClick={() => setShowSettings((v) => !v)} title="Toggle settings">
          <IconSettings />
        </button>
      </header>

      <div className="layout">
        {project && showSettings ? (
          <aside className="sidebar">
            <div>
              <div className="section-title">Pipeline</div>
              <ul className="steps">
                {STAGES.map((stage, i) => {
                  const state = running ? (i < stageIndex ? 'done' : i === stageIndex ? 'active' : '') : i <= stageIndex ? 'done' : '';
                  return (
                    <li key={stage.key} className={`step ${state}`}>
                      <span className="marker">{state === 'done' ? '✓' : i + 1}</span>
                      {stage.label}
                    </li>
                  );
                })}
              </ul>
              <div className="progress" style={{ marginTop: 12 }}>
                <i style={{ width: `${project.progress.percent}%` }} />
              </div>
              <p className="small muted" style={{ marginTop: 8 }}>
                {project.progress.message}
              </p>
            </div>

            <div className="card">
              <div className="card-head">
                <h3>Settings</h3>
              </div>
              <div className="card-body">
                <SettingsPanel
                  detection={project.detection}
                  vector={project.vector}
                  disabled={running}
                  onDetection={patchDetection}
                  onVector={patchVector}
                  onApplyPreset={(preset) => patchVector({ ...VECTOR_PRESETS[preset], preset })}
                />
                <div className="btn-row" style={{ marginTop: 6 }}>
                  <button className="btn primary full" disabled={running} onClick={() => startRun({
                    detection: project.detection,
                    vector: project.vector,
                  })}>
                    <IconPlay width={15} height={15} /> Re-run reconstruction
                  </button>
                  <button
                    className="btn ghost full"
                    disabled={running}
                    onClick={() => {
                      patchDetection({ ...DEFAULT_DETECTION });
                      patchVector({ ...DEFAULT_VECTOR });
                    }}
                  >
                    <IconRefresh width={15} height={15} /> Reset to defaults
                  </button>
                </div>
              </div>
            </div>

            {stats ? (
              <div className="card">
                <div className="card-head">
                  <h3>Quality</h3>
                </div>
                <div className="card-body">
                  <div className="metrics">
                    <div className="metric">
                      <b>{stats.meanMae ?? '—'}</b>
                      <span>mean MAE</span>
                    </div>
                    <div className="metric">
                      <b>{stats.meanSsim ?? '—'}</b>
                      <span>mean SSIM</span>
                    </div>
                    <div className="metric">
                      <b>{stats.meanDetail ? `${stats.meanDetail}×` : '—'}</b>
                      <span>detail</span>
                    </div>
                  </div>
                  <p className="small muted" style={{ marginTop: 10 }}>
                    Measured against the source crop at native resolution. Lower MAE and higher SSIM are better.
                  </p>
                  <a className="btn sm full" href={urls.report(project.id)} target="_blank" rel="noreferrer" style={{ marginTop: 8 }}>
                    <IconExternal width={14} height={14} /> Full quality report
                  </a>
                </div>
              </div>
            ) : null}

            <div className="card">
              <div className="card-head">
                <h3>Export</h3>
              </div>
              <div className="card-body stack">
                <a className="btn primary full" href={urls.zip(project.id)}>
                  <IconArchive width={16} height={16} /> Download all SVGs (.zip)
                </a>
                <a className="btn full" href={urls.sprite(project.id, true)}>
                  <IconDownload width={16} height={16} /> Sprite sheet (.svg)
                </a>
                <div className="btn-row">
                  <a className="btn sm" href={urls.preview(project.id, 'light')} target="_blank" rel="noreferrer">
                    Preview PNG
                  </a>
                  <a className="btn sm" href={urls.comparison(project.id)} target="_blank" rel="noreferrer">
                    Comparison PNG
                  </a>
                </div>
              </div>
            </div>

            <button className="btn ghost full" onClick={deleteProject} style={{ color: 'var(--red)' }}>
              <IconTrash width={15} height={15} /> Delete project
            </button>
          </aside>
        ) : null}

        <main className="main">
          {!project ? (
            <Uploader busy={uploading} error={error} onFile={onUpload} />
          ) : (
            <>
              <div className="toolbar">
                <div className="tabs">
                  {(['stage', 'objects', 'logs'] as const).map((t) => (
                    <button key={t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
                      {t === 'stage' ? 'Sheet & boxes' : t === 'objects' ? `Objects (${project.objects.length})` : 'Log'}
                    </button>
                  ))}
                </div>
                <div className="grow" />
                <button className="btn" onClick={() => setAddMode((v) => !v)} title="Draw a new object box">
                  <IconPlus width={15} height={15} /> {addMode ? 'Cancel' : 'Add object'}
                </button>
                <button className="btn" disabled={running} onClick={() => startRun({ detection: project.detection, vector: project.vector })}>
                  <IconRefresh width={15} height={15} /> Re-run
                </button>
                <a className="btn primary" href={urls.zip(project.id)}>
                  <IconArchive width={15} height={15} /> Export ZIP
                </a>
              </div>

              {project.error ? (
                <div className="card" style={{ borderColor: 'rgba(255,114,114,.5)', marginBottom: 16 }}>
                  <div className="card-body row" style={{ color: 'var(--red)' }}>
                    {project.error}
                  </div>
                </div>
              ) : null}

              {tab === 'stage' ? (
                <div className="stack">
                  <div className="spread">
                    <div>
                      <div className="section-title" style={{ marginBottom: 2 }}>
                        Reference sheet
                      </div>
                      <p className="small muted" style={{ margin: 0 }}>
                        Drag a box to move it, use a corner to resize, or “Add object” to draw a new one. Edits
                        re-segment and rebuild that object only.
                      </p>
                    </div>
                    <span className="chip">
                      <b>{project.source.width}</b>×{project.source.height} · {project.source.format}
                    </span>
                  </div>
                  <DetectionStage
                    project={project}
                    selectedId={selectedId}
                    addMode={addMode}
                    onSelect={setSelectedId}
                    onBoxChange={updateBox}
                    onAddBox={addBox}
                  />
                  {selectedObject ? (
                    <div className="card">
                      <div className="card-head">
                        <h3>Selected · {selectedObject.name}</h3>
                        <span className="pill">
                          {selectedObject.bbox.x},{selectedObject.bbox.y} · {selectedObject.bbox.w}×{selectedObject.bbox.h}
                        </span>
                      </div>
                      <div className="card-body row" style={{ gap: 14, flexWrap: 'wrap' }}>
                        {selectedObject.previewUrl ? (
                          <img src={selectedObject.previewUrl} alt={selectedObject.name} style={{ width: 140, height: 140, objectFit: 'contain' }} />
                        ) : null}
                        <div className="stack" style={{ flex: 1, minWidth: 220 }}>
                          <div className="row">
                            <span className="muted small">Engine</span>
                            <b>{selectedObject.svg?.engine ?? '—'}</b>
                            <span className="muted small" style={{ marginLeft: 12 }}>
                              MAE
                            </span>
                            <b>{selectedObject.metrics?.mae ?? '—'}</b>
                          </div>
                          <div className="btn-row">
                            <button className="btn sm" disabled={!selectedObject.svg} onClick={() => setCompareId(selectedObject.id)}>
                              Compare
                            </button>
                            <a className="btn sm" href={urls.svg(project.id, selectedObject.id, true)}>
                              Download SVG
                            </a>
                            <button className="btn sm" onClick={() => regenerate(selectedObject.id)}>
                              Regenerate
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {tab === 'objects' ? (
                project.objects.length ? (
                  <div className="grid">
                    {project.objects.map((object) => (
                      <ObjectCard
                        key={object.id}
                        projectId={project.id}
                        object={object}
                        selected={object.id === selectedId}
                        onSelect={() => setSelectedId(object.id)}
                        onCompare={() => setCompareId(object.id)}
                        onRegenerate={() => regenerate(object.id)}
                        onRename={(name) => renameObject(object.id, name)}
                        onDelete={() => deleteObject(object.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="empty">
                    <p>No objects detected yet. Adjust the threshold and re-run.</p>
                  </div>
                )
              ) : null}

              {tab === 'logs' ? (
                <div className="card">
                  <div className="card-head">
                    <h3>
                      <IconTerminal width={14} height={14} /> Pipeline log
                    </h3>
                    <span className="muted small">{project.logs.length} entries</span>
                  </div>
                  <div className="card-body">
                    <LogPanel logs={project.logs} />
                  </div>
                </div>
              ) : null}
            </>
          )}
        </main>
      </div>

      {compareObject && project ? (
        <CompareDialog projectId={project.id} object={compareObject} onClose={() => setCompareId(null)} />
      ) : null}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
