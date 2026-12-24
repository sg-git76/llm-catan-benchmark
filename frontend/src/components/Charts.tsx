'use client';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { signed } from '@/lib/format';

const LEFT = 118, TOP = 6;

function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; body: ReactNode } | null>(null);
  const on = (body: ReactNode) => ({
    onMouseMove: (e: MouseEvent) => setTip({ x: Math.min(e.clientX + 14, window.innerWidth - 310), y: e.clientY + 14, body }),
    onMouseLeave: () => setTip(null),
  });
  return { on, node: tip && <div className="tip" style={{ left: tip.x, top: tip.y }}>{tip.body}</div> };
}

function niceTicks(min: number, max: number, n = 4) {
  const step0 = (max - min || 1) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

const Axis = ({ ticks, x, h, fmt }: { ticks: number[]; x: (v: number) => number; h: number; fmt: (v: number) => string }) =>
  ticks.map(t => <g key={t}><line x1={x(t)} x2={x(t)} y1={TOP} y2={h - 20} className={t === 0 ? 'zero' : 'gridline'} /><text x={x(t)} y={h - 6} textAnchor="middle" className="ax">{fmt(t)}</text></g>);

export interface BarRow { label: string; color: string; value: number | null }

export function BarChart({ rows, fmt, domain }: { rows: BarRow[]; fmt: (v: number) => string; domain?: [number, number] }) {
  const { on, node } = useTip();
  const W = 380, RH = 26, h = TOP + rows.length * RH + 22, vals = rows.flatMap(r => r.value ?? []);
  let [lo, hi] = domain ?? [Math.min(0, ...vals), Math.max(0, ...vals)];
  const ticks = niceTicks(lo, hi);
  lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
  const x = (v: number) => LEFT + ((v - lo) / (hi - lo || 1)) * (W - LEFT - 46);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${h}`} width="100%">
        <Axis ticks={ticks} x={x} h={h} fmt={fmt} />
        {rows.map((r, i) => {
          const y = TOP + i * RH, by = y + 7;
          if (r.value == null) return <g key={r.label}><text x={LEFT - 10} y={y + 17} textAnchor="end" className="lbl">{r.label}</text><text x={x(0) + 6} y={y + 17} className="val">n/a</text></g>;
          const x0 = x(0), x1 = x(r.value), bx = Math.min(x0, x1), bw = Math.max(2, Math.abs(x1 - x0)), c = Math.min(4, bw / 2), up = r.value >= 0;
          return (
            <g key={r.label}>
              <text x={LEFT - 10} y={y + 17} textAnchor="end" className="lbl">{r.label}</text>
              <rect x={bx} y={by} width={bw} height={12} rx={c} fill={r.color} />
              <rect x={up ? bx : bx + bw - c} y={by} width={c} height={12} fill={r.color} />
              <text x={up ? x1 + 6 : x1 - 6} y={y + 17} textAnchor={up ? 'start' : 'end'} className="val">{fmt(r.value)}</text>
              <rect x={0} y={y} width={W} height={RH} className="hit" {...on(<><b>{r.label}</b>{fmt(r.value)}</>)} />
            </g>
          );
        })}
      </svg>
      {node}
    </>
  );
}

export interface PairRow { label: string; color: string; a: number; b: number }

/** Hollow dot = start (a), filled dot = end (b). */
export function Dumbbell({ rows, fmt, aLabel, bLabel, delta = signed }: { rows: PairRow[]; fmt: (v: number) => string; aLabel: string; bLabel: string; delta?: (d: number) => string }) {
  const { on, node } = useTip();
  const W = 460, RH = 28, h = TOP + rows.length * RH + 22, all = rows.flatMap(r => [r.a, r.b]);
  let lo = Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo || 0.1) * 0.1; lo -= pad; hi += pad;
  const x = (v: number) => LEFT + ((v - lo) / (hi - lo)) * (W - LEFT - 56);
  return (
    <>
      <div className="legend"><span><i className="hollow" />{aLabel}</span><span><i />{bLabel}</span></div>
      <svg viewBox={`0 0 ${W} ${h}`} width="100%">
        <Axis ticks={niceTicks(lo, hi).filter(t => t >= lo && t <= hi)} x={x} h={h} fmt={fmt} />
        {rows.map((r, i) => {
          const cy = TOP + i * RH + RH / 2;
          return (
            <g key={r.label}>
              <text x={LEFT - 10} y={cy + 4} textAnchor="end" className="lbl">{r.label}</text>
              <line x1={x(r.a)} x2={x(r.b)} y1={cy} y2={cy} stroke={r.color} strokeWidth={2} strokeOpacity={0.7} />
              <circle cx={x(r.a)} cy={cy} r={5} fill="var(--surface)" stroke={r.color} strokeWidth={2} />
              <circle cx={x(r.b)} cy={cy} r={5.5} fill={r.color} stroke="var(--surface)" strokeWidth={2} />
              <text x={Math.max(x(r.a), x(r.b)) + 10} y={cy + 4} className="val">{delta(r.b - r.a)}</text>
              <rect x={0} y={cy - RH / 2} width={W} height={RH} className="hit" {...on(<><b>{r.label}</b>{aLabel}: {fmt(r.a)}<br />{bLabel}: {fmt(r.b)}</>)} />
            </g>
          );
        })}
      </svg>
      {node}
    </>
  );
}

const RAMP = ['#191919', '#0e3d7e', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#84b9f3'];

/** rows and cols are the same ids; cell values are 0..1. */
export function Heatmap({ ids, get, label, corner, describe }: { ids: string[]; get: (r: string, c: string) => number | null; label: (id: string) => string; corner: [string, string]; describe: (r: string, c: string, v: number) => ReactNode }) {
  const { on, node } = useTip();
  const S = 46, T = 78, W = LEFT + ids.length * S + 44, H = T + ids.length * S + 4;
  const max = Math.max(0.01, ...ids.flatMap(r => ids.map(c => get(r, c) ?? 0)));
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W + 40 }}>
        {corner.map((c, i) => <text key={c} x={LEFT - 10} y={T - 24 + i * 16} textAnchor="end" className="ax">{c}</text>)}
        {ids.map((c, j) => { const cx = LEFT + j * S + S / 2; return <text key={c} x={cx} y={T - 8} className="ax" transform={`rotate(-40 ${cx} ${T - 8})`}>{label(c)}</text>; })}
        {ids.map((r, i) => (
          <g key={r}>
            <text x={LEFT - 10} y={T + i * S + S / 2 + 4} textAnchor="end" className="lbl">{label(r)}</text>
            {ids.map((c, j) => {
              const v = get(r, c), x = LEFT + j * S, y = T + i * S;
              if (v == null) return <rect key={c} x={x + 1} y={y + 1} width={S - 2} height={S - 2} rx={4} fill="#1e1e1e" />;
              const k = Math.round((v / max) * (RAMP.length - 1));
              return (
                <g key={c}>
                  <rect x={x + 1} y={y + 1} width={S - 2} height={S - 2} rx={4} fill={RAMP[k]} />
                  <text x={x + S / 2} y={y + S / 2 + 4} textAnchor="middle" className="val" style={{ fill: k > 5 ? '#0c0c0b' : '#cfcfcf' }}>{Math.round(v * 100)}</text>
                  <rect x={x} y={y} width={S} height={S} className="hit" {...on(describe(r, c, v))} />
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      {node}
    </>
  );
}

export function Interval({ lo, hi, mid, min, max, color }: { lo: number; hi: number; mid: number; min: number; max: number; color: string }) {
  const W = 110, x = (v: number) => ((v - min) / (max - min || 1)) * W;
  return (
    <svg width={W} height={14} style={{ verticalAlign: 'middle' }}>
      <line x1={0} x2={W} y1={7} y2={7} stroke="#2a2825" />
      <line x1={x(lo)} x2={x(hi)} y1={7} y2={7} stroke={color} strokeWidth={3} strokeLinecap="round" opacity={0.55} />
      <circle cx={x(mid)} cy={7} r={4.5} fill={color} stroke="#191919" strokeWidth={2} />
    </svg>
  );
}
