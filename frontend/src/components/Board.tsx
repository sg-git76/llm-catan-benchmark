import { memo } from 'react';
import type { Board as BoardT, Game, GameEvent, Port, Resource } from '@/lib/types';

const TILE: Record<Resource | 'desert', [string, string]> = {
  wood: ['#3f8f3a', '#2c6b2e'], brick: ['#cf7450', '#a94f31'], sheep: ['#a5d254', '#7fb337'],
  wheat: ['#f0c84a', '#d59f2c'], ore: ['#a3b1b4', '#78878c'], desert: ['#e3d2a0', '#c9b27a'],
};
const pips = (n: number) => 6 - Math.abs(7 - n);
const hexPoints = (cx: number, cy: number, size: number, turn = -90) =>
  Array.from({ length: 6 }, (_, k) => { const a = (Math.PI / 180) * (60 * k + turn); return `${(cx + size * Math.cos(a)).toFixed(2)},${(cy + size * Math.sin(a)).toFixed(2)}`; }).join(' ');

/** A jetty to each of the two corners that can use the port, and a ship whose sail shows what it trades. */
function PortShip({ port, board }: { port: Port; board: BoardT }) {
  const any = port.kind === '3:1';
  const [light, dark] = any ? ['#fffaf0', '#8a7a5c'] : TILE[port.kind as Resource];
  // sit a little further out to sea than the raw position, so the ship clears the coast
  const d = Math.hypot(port.x, port.y), x = port.x * (1 + 10 / d), y = port.y * (1 + 10 / d);
  return (
    <g>
      <title>{any ? 'Port: any 3 of a kind for 1' : `Port: 2 ${port.kind} for 1`}</title>
      {[port.a, port.b].map(v => {
        const V = board.vertices[v];
        const line = { x1: x + (V.x - x) * 0.3, y1: y + (V.y - y) * 0.3, x2: V.x + (x - V.x) * 0.1, y2: V.y + (y - V.y) * 0.1 };
        return (
          <g key={v}>
            <line {...line} stroke="#3d2614" strokeWidth={9} strokeLinecap="round" />
            <line {...line} stroke="#a87443" strokeWidth={6} strokeLinecap="round" />
            <line {...line} stroke="#5e3c20" strokeWidth={6} strokeDasharray="1.2 4" />
          </g>
        );
      })}
      <g transform={`translate(${x.toFixed(2)},${y.toFixed(2)})`}>
        <ellipse cx={0} cy={22} rx={27} ry={5} fill="#ffffff" opacity={0.16} />
        <line x1={0} y1={-29} x2={0} y2={12} stroke="#4a2f19" strokeWidth={2.5} />
        <path d="M0 -31 l10 3 l-10 3 Z" fill={any ? '#d9483b' : dark} />
        <path d="M-17 -24 Q0 -28 17 -24 Q22 -8 17 7 Q0 11 -17 7 Q-22 -8 -17 -24 Z" fill="#fffaf0" stroke={dark} strokeWidth={2.2} />
        {any
          ? <text y={1} textAnchor="middle" className="port-any">?</text>
          : <><path d="M-17.6 -19 Q0 -23 17.6 -19 Q21 -8 17.6 2 Q0 6 -17.6 2 Q-21 -8 -17.6 -19 Z" fill={light} opacity={0.55} /><image href={`/icons/${port.kind}.svg`} x={-14} y={-22.5} width={28} height={28} /></>}
        <path d="M-25 9 H25 Q22 23 13 24 H-13 Q-22 23 -25 9 Z" fill="#7d4f2a" stroke="#3d2614" strokeWidth={1.8} />
        <path d="M-24 12.5 H24" stroke="#b5834f" strokeWidth={1.6} />
        <text y={21.6} textAnchor="middle" className="port-rate">{any ? '3:1' : '2:1'}</text>
      </g>
    </g>
  );
}

const Island = memo(function Island({ board }: { board: BoardT }) {
  return (
    <>
      <defs>
        <radialGradient id="sea"><stop offset="55%" stopColor="#2f7fae" /><stop offset="100%" stopColor="#17496d" /></radialGradient>
        {Object.entries(TILE).map(([k, [a, b]]) => <radialGradient key={k} id={`tile-${k}`}><stop offset="0%" stopColor={a} /><stop offset="100%" stopColor={b} /></radialGradient>)}
      </defs>
      <polygon points={hexPoints(0, 0, 352, 0)} fill="url(#sea)" stroke="#0f3550" strokeWidth={4} strokeLinejoin="round" />
      {board.hexes.map(h => <polygon key={h.id} points={hexPoints(h.cx, h.cy, board.size + 7)} fill="#ecd9a6" stroke="#ecd9a6" strokeWidth={4} strokeLinejoin="round" />)}
      {board.ports.map(p => <PortShip key={`${p.a}-${p.b}`} port={p} board={board} />)}
      {board.hexes.map(h => {
        const hot = h.num === 6 || h.num === 8, ink = hot ? '#c0262d' : '#2a2117';
        return (
          <g key={h.id}>
            <polygon points={hexPoints(h.cx, h.cy, board.size - 2.5)} fill={`url(#tile-${h.res})`} stroke="#00000030" strokeWidth={1.5} strokeLinejoin="round" />
            {h.res !== 'desert' && <image href={`/icons/${h.res}.svg`} x={h.cx - 18} y={h.cy - 48} width={36} height={36} />}
            {h.num != null && (
              <g>
                <circle cx={h.cx} cy={h.cy + 9} r={17} fill="#f7efda" stroke="#00000040" />
                <text x={h.cx} y={h.cy + 13} textAnchor="middle" className="num" fill={ink}>{h.num}</text>
                {Array.from({ length: pips(h.num) }, (_, d) => <circle key={d} cx={h.cx + (d - (pips(h.num!) - 1) / 2) * 4} cy={h.cy + 19} r={1.4} fill={ink} />)}
              </g>
            )}
          </g>
        );
      })}
    </>
  );
});

function Pulse({ x, y }: { x: number; y: number }) {
  return (
    <circle cx={x} cy={y} r={14} fill="none" stroke="#fff" strokeWidth={2}>
      <animate attributeName="r" from="10" to="26" dur="0.8s" repeatCount="indefinite" />
      <animate attributeName="opacity" from="1" to="0" dur="0.8s" repeatCount="indefinite" />
    </circle>
  );
}

export default function Board({ game, idx, step }: { game: Game; idx: number; step: GameEvent[] }) {
  const { board: b, players } = game, pc = game.pieces[idx], ev: GameEvent = game.events[idx], built = step.find(e => e.type === 'build'), rolled = step.find(e => e.type === 'roll');
  const mid = (e: number) => { const A = b.vertices[b.edges[e].a], B = b.vertices[b.edges[e].b]; return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }; };
  const rh = b.hexes[ev.s.robber];
  return (
    <svg className="board" viewBox="-358 -312 716 624" role="img" aria-label="Catan board">
      <Island board={b} />
      {b.hexes.filter(h => rolled?.type === 'roll' && h.num === rolled.roll && h.id !== rh.id).map(h => <polygon key={h.id} points={hexPoints(h.cx, h.cy, b.size - 5)} fill="none" stroke="#fff3c4" strokeWidth={4} />)}
      {step.some(e => e.type === 'robber') && (
        <polygon points={hexPoints(rh.cx, rh.cy, b.size - 5)} fill="none" stroke="#fff" strokeWidth={3}>
          <animate attributeName="opacity" values="1;0.2;1" dur="1s" repeatCount="indefinite" />
        </polygon>
      )}
      <g transform={`translate(${rh.cx + 27},${rh.cy + 8})`}>
        <ellipse cy={13} rx={10} ry={4} fill="#00000055" />
        <path d="M-8 13 Q-10 -2 0 -6 Q10 -2 8 13 Z" fill="#33312f" stroke="#0d0d0d" strokeWidth={1.5} />
        <circle cy={-10} r={6.5} fill="#33312f" stroke="#0d0d0d" strokeWidth={1.5} />
      </g>
      {pc.eOwner.map((o, e) => {
        if (o < 0) return null;
        const A = b.vertices[b.edges[e].a], B = b.vertices[b.edges[e].b], dx = (B.x - A.x) * 0.2, dy = (B.y - A.y) * 0.2;
        const line = { x1: A.x + dx, y1: A.y + dy, x2: B.x - dx, y2: B.y - dy, strokeLinecap: 'round' as const };
        return <g key={e}><line {...line} stroke="#111" strokeWidth={10} /><line {...line} stroke={players[o].color} strokeWidth={6.5} /></g>;
      })}
      {pc.vOwner.map((o, v) => {
        if (o < 0) return null;
        const V = b.vertices[v];
        return <path key={v} transform={`translate(${V.x},${V.y})`} fill={players[o].color} stroke="#111" strokeWidth={2} strokeLinejoin="round"
          d={pc.vCity[v] ? 'M-13 10 V-4 L-6 -12 L1 -4 V-2 H13 V10 Z' : 'M-8.5 8 V-2 L0 -10.5 L8.5 -2 V8 Z'} />;
      })}
      {built?.type === 'build' && <Pulse {...(built.what === 'road' ? mid(built.e) : { x: b.vertices[built.v].x, y: b.vertices[built.v].y })} />}
    </svg>
  );
}
