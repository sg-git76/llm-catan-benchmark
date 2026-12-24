import type { ReactNode } from 'react';

export const Dot = ({ color, title }: { color?: string; title?: string }) => <span className="dot" style={{ background: color }} title={title} />;
export const Na = () => <span className="muted">n/a</span>;
export const val = (v: number | null | undefined, f: (v: number) => ReactNode): ReactNode => (v == null || Number.isNaN(v) ? <Na /> : f(v));

export function Card({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <div className="card"><h3>{title}</h3>{sub && <p className="sub">{sub}</p>}{children}</div>;
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg">{options.map(([v, l]) => <button key={v} className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

export const Status = ({ error }: { error: string | null }) => error
  ? <p className="hint">Could not load the data ({error}). Run <code>python -m clankers.analyze</code> to export a run.</p>
  : <p className="hint">Loading…</p>;
