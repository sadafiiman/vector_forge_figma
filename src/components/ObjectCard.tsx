import { useEffect, useState } from 'react';
import type { SceneObject } from '../types';
import { urls } from '../api';
import { IconCrop, IconDownload, IconEye, IconRefresh, IconTrash } from './icons';

interface Props {
  projectId: string;
  object: SceneObject;
  selected: boolean;
  onSelect: () => void;
  onCompare: () => void;
  onRegenerate: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}

function verdictBadge(object: SceneObject) {
  if (object.status === 'processing' || object.status === 'queued') return <span className="badge amber">processing</span>;
  if (object.status === 'error') return <span className="badge red">error</span>;
  const m = object.metrics;
  if (!m) return <span className="badge">pending</span>;
  const cls = m.verdict === 'excellent' || m.verdict === 'good' ? 'green' : m.verdict === 'fair' ? 'amber' : 'red';
  return <span className={`badge ${cls}`}>{m.verdict}</span>;
}

export function ObjectCard({
  projectId,
  object,
  selected,
  onSelect,
  onCompare,
  onRegenerate,
  onRename,
  onDelete,
}: Props) {
  const [name, setName] = useState(object.name);
  useEffect(() => setName(object.name), [object.name]);

  const busy = object.status === 'processing' || object.status === 'queued';
  const preview = object.previewUrl ? `${object.previewUrl}?v=${encodeURIComponent(object.svg?.generatedAt ?? '')}` : null;

  return (
    <div className={`obj${selected ? ' selected' : ''}`} onClick={onSelect}>
      <div className="obj-thumb" onDoubleClick={onCompare} title="Double-click to compare">
        {preview ? <img src={preview} alt={object.name} loading="lazy" /> : <div className="spinner" />}
        <div className="obj-badges">
          {verdictBadge(object)}
          {object.svg ? <span className="badge violet">{object.svg.engine}</span> : null}
          {object.nameSource === 'manual' ? <span className="badge">edited</span> : null}
        </div>
      </div>

      <div className="obj-body">
        <div className="obj-name" onClick={(e) => e.stopPropagation()}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== object.name && onRename(name.trim())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            aria-label="Object name"
          />
        </div>

        <div className="obj-sub">
          <span>
            {object.bbox.w}×{object.bbox.h}px
          </span>
          <span>{object.svg ? `${object.svg.pathCount} paths` : '—'}</span>
          <span>{object.svg ? `${Math.round(object.svg.bytes / 1024)} KB` : ''}</span>
          {object.metrics ? <span title="Mean absolute error">MAE {object.metrics.mae}</span> : null}
        </div>

        {object.error ? <div className="obj-error">{object.error}</div> : null}

        {object.svg?.layers?.length ? (
          <div className="small muted" title={object.svg.layers.map((l) => `${l.role} ×${l.paths}`).join('\n')}>
            {object.svg.layers.length} layers · {object.svg.layers.reduce((a, l) => a + l.paths, 0)} shapes
          </div>
        ) : null}

        <div className="obj-actions" onClick={(e) => e.stopPropagation()}>
          <a
            className={`btn sm${object.svg ? '' : ' hidden'}`}
            href={urls.svg(projectId, object.id, true)}
            title="Download this SVG"
          >
            <IconDownload width={15} height={15} />
          </a>
          <button className="btn sm" disabled={!object.svg} onClick={onCompare} title="Compare with the source crop">
            <IconEye width={15} height={15} />
          </button>
          <button className="btn sm" disabled={busy} onClick={onRegenerate} title="Regenerate with the current settings">
            <IconRefresh width={15} height={15} />
          </button>
          <a
            className={`btn sm${object.cropUrl ? '' : ' hidden'}`}
            href={object.cropUrl ?? '#'}
            target="_blank"
            rel="noreferrer"
            title="View original crop"
          >
            <IconCrop width={15} height={15} />
          </a>
          <button className="btn sm" onClick={onDelete} title="Remove this object">
            <IconTrash width={15} height={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
