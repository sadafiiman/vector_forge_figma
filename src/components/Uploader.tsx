import { useCallback, useRef, useState } from 'react';
import { IconUpload } from './icons';

interface Props {
  busy: boolean;
  error: string | null;
  onFile: (file: File) => void;
}

export function Uploader({ busy, error, onFile }: Props) {
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    (files: FileList | null) => {
      const file = files?.[0];
      if (file) onFile(file);
    },
    [onFile],
  );

  return (
    <div className="hero">
      <div
        className={`dropzone${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
          className="hidden"
          onChange={(e) => handleFiles(e.target.files)}
        />
        <div className="upload-icon">
          <IconUpload />
        </div>
        <h2>{busy ? 'Analysing the reference sheet…' : 'Drop a 3D illustration sheet here'}</h2>
        <p>
          Vector Forge finds each object on the plate, keys out the background, and rebuilds every illustration as a
          separate, fully editable SVG — no embedded raster data.
        </p>
        <div className="formats">PNG · JPG · JPEG · WebP · AVIF — up to 30 MB</div>
        {error ? <div className="toast error" style={{ margin: '18px auto 0', display: 'inline-block' }}>{error}</div> : null}
      </div>

      <div className="hero-steps">
        <div className="hero-step">
          <b>1 · Detect</b>
          <span>Connected regions keyed from the plate, agnostic to how many objects there are.</span>
        </div>
        <div className="hero-step">
          <b>2 · Separate</b>
          <span>Every object is cropped with a transparent matte and its own viewBox.</span>
        </div>
        <div className="hero-step">
          <b>3 · Reconstruct</b>
          <span>Layered colour tracing refined with gradient regions for soft 3D light.</span>
        </div>
        <div className="hero-step">
          <b>4 · Export</b>
          <span>Single SVGs, a ZIP, a sprite sheet and a visual quality report.</span>
        </div>
      </div>
    </div>
  );
}
