import { useCallback, useEffect, useRef, useState } from 'react';
import type { Box, Project } from '../types';

interface Props {
  project: Project;
  selectedId: string | null;
  addMode: boolean;
  onSelect: (id: string) => void;
  onBoxChange: (id: string, box: Box) => void;
  onAddBox: (box: Box) => void;
}

type DragState =
  | { kind: 'move'; id: string; startX: number; startY: number; box: Box }
  | { kind: 'resize'; id: string; handle: string; startX: number; startY: number; box: Box }
  | { kind: 'draw'; startX: number; startY: number; box: Box }
  | null;

export function DetectionStage({ project, selectedId, addMode, onSelect, onBoxChange, onAddBox }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [drag, setDrag] = useState<DragState>(null);
  const [draft, setDraft] = useState<Box | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / project.source.width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [project.source.width]);

  const toImage = useCallback(
    (clientX: number, clientY: number) => {
      const rect = wrapRef.current!.getBoundingClientRect();
      return {
        x: (clientX - rect.left) / scale,
        y: (clientY - rect.top) / scale,
      };
    },
    [scale],
  );

  const beginDrag = (event: React.PointerEvent, id: string, mode: 'move' | 'resize', handle = 'se') => {
    if (addMode) return;
    event.stopPropagation();
    const object = project.objects.find((o) => o.id === id);
    if (!object) return;
    const p = toImage(event.clientX, event.clientY);
    onSelect(id);
    setDrag({ kind: mode, id, handle, startX: p.x, startY: p.y, box: { ...object.bbox } });
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  const onStagePointerDown = (event: React.PointerEvent) => {
    if (!addMode) return;
    const p = toImage(event.clientX, event.clientY);
    setDrag({ kind: 'draw', startX: p.x, startY: p.y, box: { x: p.x, y: p.y, w: 0, h: 0 } });
    setDraft({ x: p.x, y: p.y, w: 0, h: 0 });
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (!drag) return;
    const p = toImage(event.clientX, event.clientY);
    if (drag.kind === 'draw') {
      const box = {
        x: Math.min(drag.startX, p.x),
        y: Math.min(drag.startY, p.y),
        w: Math.abs(p.x - drag.startX),
        h: Math.abs(p.y - drag.startY),
      };
      setDraft(box);
      return;
    }
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    if (drag.kind === 'move') {
      setDraft({ ...drag.box, x: drag.box.x + dx, y: drag.box.y + dy });
    } else {
      const b = { ...drag.box };
      if (drag.handle.includes('e')) b.w = drag.box.w + dx;
      if (drag.handle.includes('s')) b.h = drag.box.h + dy;
      if (drag.handle.includes('w')) {
        b.x = drag.box.x + dx;
        b.w = drag.box.w - dx;
      }
      if (drag.handle.includes('n')) {
        b.y = drag.box.y + dy;
        b.h = drag.box.h - dy;
      }
      setDraft(b);
    }
  };

  const onPointerUp = () => {
    if (!drag) return;
    if (drag.kind === 'draw') {
      if (draft && draft.w > 8 && draft.h > 8) onAddBox(draft);
      setDraft(null);
      setDrag(null);
      return;
    }
    if (draft) {
      const clamped: Box = {
        x: Math.max(0, Math.round(draft.x)),
        y: Math.max(0, Math.round(draft.y)),
        w: Math.max(8, Math.round(draft.w)),
        h: Math.max(8, Math.round(draft.h)),
      };
      onBoxChange(drag.id, clamped);
    }
    setDraft(null);
    setDrag(null);
  };

  const previewBox = (id: string, box: Box): Box =>
    drag && drag.kind !== 'draw' && drag.id === id && draft ? draft : box;

  return (
    <div
      className="stage"
      ref={wrapRef}
      style={{ cursor: addMode ? 'crosshair' : 'default' }}
      onPointerDown={onStagePointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={drag ? onPointerUp : undefined}
    >
      <img className="sheet" src={project.source.url} alt={project.source.filename} draggable={false} />
      <svg
        className="overlay"
        viewBox={`0 0 ${project.source.width} ${project.source.height}`}
        preserveAspectRatio="none"
      >
        {project.objects.map((object) => {
          const box = previewBox(object.id, object.bbox);
          const selected = object.id === selectedId;
          return (
            <g key={object.id}>
              <rect
                className={`box-rect${selected ? ' selected' : ''}`}
                x={box.x}
                y={box.y}
                width={box.w}
                height={box.h}
                rx={6}
                onPointerDown={(e) => beginDrag(e, object.id, 'move')}
              />
              <text className="box-label" x={box.x + 6} y={Math.max(14, box.y - 6)}>
                {object.index + 1}. {object.name}
              </text>
              {selected && !addMode
                ? ['nw', 'ne', 'sw', 'se'].map((handle) => {
                    const hx = handle.includes('w') ? box.x : box.x + box.w;
                    const hy = handle.includes('n') ? box.y : box.y + box.h;
                    return (
                      <rect
                        key={handle}
                        x={hx - 6}
                        y={hy - 6}
                        width={12}
                        height={12}
                        rx={3}
                        fill="#c9b6ff"
                        stroke="#2a1a55"
                        onPointerDown={(e) => beginDrag(e, object.id, 'resize', handle)}
                        style={{ cursor: `${handle}-resize` }}
                      />
                    );
                  })
                : null}
            </g>
          );
        })}
        {draft && drag?.kind === 'draw' ? (
          <rect className="box-rect selected" x={draft.x} y={draft.y} width={draft.w} height={draft.h} rx={6} />
        ) : null}
      </svg>
    </div>
  );
}
