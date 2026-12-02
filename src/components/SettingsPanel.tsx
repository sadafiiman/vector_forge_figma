import { VECTOR_PRESETS, type DetectionSettings, type VectorEngine, type VectorSettings } from '../types';

interface Props {
  detection: DetectionSettings;
  vector: VectorSettings;
  disabled: boolean;
  onDetection: (patch: Partial<DetectionSettings>) => void;
  onVector: (patch: Partial<VectorSettings>) => void;
  onApplyPreset: (preset: Exclude<VectorSettings['preset'], 'custom'>) => void;
}

function Range({
  label,
  value,
  min,
  max,
  step,
  onChange,
  suffix,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  suffix?: string;
  disabled?: boolean;
}) {
  return (
    <div className="field">
      <label>
        {label}
        <b>
          {value}
          {suffix ?? ''}
        </b>
      </label>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export function SettingsPanel({ detection, vector, disabled, onDetection, onVector, onApplyPreset }: Props) {
  const presets: Exclude<VectorSettings['preset'], 'custom'>[] = ['editable', 'compact', 'balanced', 'high', 'maximum'];
  return (
    <div className="stack">
      <div>
        <div className="section-title">Reconstruction preset</div>
        <div className="seg" style={{ flexWrap: 'wrap' }}>
          {presets.map((p) => (
            <button
              key={p}
              className={vector.preset === p ? 'active' : ''}
              disabled={disabled}
              onClick={() => onApplyPreset(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          {vector.preset === 'editable'
            ? 'Default. Few smooth shapes with fitted gradients — built for Figma editing.'
            : vector.preset === 'compact'
              ? 'Smallest files, flat poster look, quickest run.'
              : vector.preset === 'balanced'
                ? 'Per-object choice between tracing and gradient regions.'
                : vector.preset === 'high'
                  ? 'More shading detail than balanced.'
                  : 'Maximum pixel fidelity; hundreds of paths, largest files.'}
        </p>
      </div>

      <div>
        <div className="section-title">Engine</div>
        <div className="seg">
          {(['contour', 'quantized', 'hybrid'] as VectorEngine[]).map((e) => (
            <button key={e} className={vector.engine === e ? 'active' : ''} disabled={disabled} onClick={() => onVector({ engine: e })}>
              {e}
            </button>
          ))}
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          {vector.engine === 'hybrid'
            ? 'Runs both engines per object and keeps the closer match.'
            : vector.engine === 'contour'
              ? 'Crisp layered colour tracing.'
              : 'Palette regions with fitted gradients — keeps soft lighting.'}
        </p>
      </div>

      <div>
        <div className="section-title">Detection</div>
        <Range
          label="Colour threshold"
          value={Math.round(detection.threshold)}
          min={4}
          max={40}
          step={1}
          disabled={disabled}
          onChange={(v) => onDetection({ threshold: v, thresholdMode: 'manual' })}
        />
        <Range
          label="Minimum object area"
          value={detection.minArea}
          min={100}
          max={5000}
          step={100}
          suffix=" px"
          onChange={(v) => onDetection({ minArea: v })}
        />
        <Range
          label="Gap bridged between parts"
          value={detection.groupGap}
          min={0}
          max={16}
          step={1}
          suffix=" px"
          onChange={(v) => onDetection({ groupGap: v })}
        />
        <Range
          label="Crop padding"
          value={detection.padding}
          min={0}
          max={40}
          step={1}
          suffix=" px"
          onChange={(v) => onDetection({ padding: v })}
        />
        <div className="field">
          <label>
            Expected objects
            <b>{detection.expectedCount ?? 'auto'}</b>
          </label>
          <input
            type="number"
            min={0}
            placeholder="Auto-detect"
            value={detection.expectedCount ?? ''}
            disabled={disabled}
            onChange={(e) => onDetection({ expectedCount: e.target.value ? Number(e.target.value) : null })}
          />
        </div>
      </div>

      <div>
        <div className="section-title">Reconstruction</div>
        <Range
          label="Upscale before tracing"
          value={vector.upscale}
          min={1}
          max={5}
          step={1}
          suffix="×"
          onChange={(v) => onVector({ upscale: v, preset: 'custom' })}
        />
        <Range
          label="Shading layers (lower = more)"
          value={vector.layerDifference}
          min={2}
          max={32}
          step={1}
          onChange={(v) => onVector({ layerDifference: v, preset: 'custom' })}
        />
        <Range
          label="Palette size (gradient engine)"
          value={vector.paletteSize}
          min={8}
          max={40}
          step={1}
          onChange={(v) => onVector({ paletteSize: v, preset: 'custom' })}
        />
        <Range
          label="Speckle filter"
          value={vector.filterSpeckle}
          min={0}
          max={16}
          step={1}
          onChange={(v) => onVector({ filterSpeckle: v, preset: 'custom' })}
        />
        <Range
          label="Silhouette trim"
          value={Number(vector.maskTrim.toFixed(2))}
          min={0.3}
          max={0.9}
          step={0.01}
          onChange={(v) => onVector({ maskTrim: v, preset: 'custom' })}
        />
      </div>

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">Geometry optimiser</span>
        <button
          className={`btn sm${vector.optimize ? ' primary' : ''}`}
          disabled={disabled}
          onClick={() => onVector({ optimize: !vector.optimize })}
        >
          {vector.optimize ? 'on' : 'off'}
        </button>
      </div>

      <p className="small muted">
        Presets: {Object.keys(VECTOR_PRESETS).join(' · ')}. Changing a slider switches to a custom preset.
      </p>
    </div>
  );
}
