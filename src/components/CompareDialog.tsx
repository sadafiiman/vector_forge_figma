import { useState } from 'react';
import type { SceneObject } from '../types';
import { urls } from '../api';
import { IconDownload, IconExternal, IconX } from './icons';

interface Props {
  projectId: string;
  object: SceneObject;
  onClose: () => void;
}

type Mode = 'side' | 'overlay' | 'difference';

export function CompareDialog({ projectId, object, onClose }: Props) {
  const [mode, setMode] = useState<Mode>('side');
  const [opacity, setOpacity] = useState(0.5);
  const svgUrl = urls.svg(projectId, object.id);
  const metrics = object.metrics;

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <h3>{object.name}</h3>
          <span className="pill">{object.svg?.engine} engine</span>
          {metrics ? (
            <span className="muted small">
              MAE {metrics.mae} · SSIM {metrics.ssim} · detail {metrics.detailRatio}× · coverage{' '}
              {Math.round(metrics.coverage * 100)}%
            </span>
          ) : null}
          <div className="grow" style={{ flex: 1 }} />
          <div className="tabs">
            {(['side', 'overlay', 'difference'] as Mode[]).map((m) => (
              <button key={m} className={`tab${mode === m ? ' active' : ''}`} onClick={() => setMode(m)}>
                {m === 'side' ? 'Side by side' : m === 'overlay' ? 'Overlay' : 'Difference'}
              </button>
            ))}
          </div>
          <button className="btn icon ghost" onClick={onClose} aria-label="Close">
            <IconX />
          </button>
        </div>

        <div className="dialog-body">
          {mode === 'side' ? (
            <div className="compare">
              <div>
                <div className="pane">
                  {object.cropUrl ? <img src={object.cropUrl} alt="source crop" /> : null}
                </div>
                <div className="pane-label">Original crop</div>
              </div>
              <div>
                <div className="pane">{object.svg ? <img src={svgUrl} alt="vector render" /> : null}</div>
                <div className="pane-label">Vector reconstruction</div>
              </div>
            </div>
          ) : (
            <div className="stack">
              <div className="overlay-stack">
                {object.cropUrl ? <img src={object.cropUrl} alt="source crop" /> : null}
                {object.svg ? (
                  <img
                    src={svgUrl}
                    alt="vector overlay"
                    style={{
                      opacity: mode === 'overlay' ? opacity : 1,
                      mixBlendMode: mode === 'difference' ? 'difference' : 'normal',
                      filter: mode === 'difference' ? 'invert(1)' : 'none',
                    }}
                  />
                ) : null}
              </div>
              {mode === 'overlay' ? (
                <div className="row">
                  <span className="muted small">Vector opacity</span>
                  <input
                    className="slider"
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={opacity}
                    onChange={(e) => setOpacity(Number(e.target.value))}
                  />
                  <span className="mono small">{Math.round(opacity * 100)}%</span>
                </div>
              ) : (
                <p className="muted small">
                  Dark pixels are identical; bright pixels show where the reconstruction differs from the render.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="dialog-foot">
          <a className="btn ghost" href={urls.svg(projectId, object.id)} target="_blank" rel="noreferrer">
            <IconExternal width={15} height={15} /> Open SVG
          </a>
          <a className="btn primary" href={urls.svg(projectId, object.id, true)}>
            <IconDownload width={15} height={15} /> Download SVG
          </a>
        </div>
      </div>
    </div>
  );
}
