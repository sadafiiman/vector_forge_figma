import { useEffect, useRef } from 'react';
import type { LogEntry } from '../types';

export function LogPanel({ logs }: { logs: LogEntry[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [logs.length]);

  if (!logs.length) return <p className="muted small">Pipeline messages will appear here.</p>;

  return (
    <div className="logs" ref={ref}>
      {logs.slice(-200).map((line) => (
        <div key={line.id} className={`log-line ${line.level}`}>
          <span className="log-time">{new Date(line.at).toLocaleTimeString()}</span>
          <span className="log-stage">{line.stage}</span>
          <span className="log-msg">{line.message}</span>
        </div>
      ))}
    </div>
  );
}
