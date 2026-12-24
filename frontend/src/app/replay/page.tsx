'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { Status } from '@/components/Bits';
import Board from '@/components/Board';
import Feed from '@/components/Feed';
import { HandRow } from '@/components/Resources';
import { toGame, useGames, useJson } from '@/lib/data';
import { planText, spell } from '@/lib/format';
import type { Game, GameEvent, GameLog, GameMeta } from '@/lib/types';

const PAUSE: Partial<Record<GameEvent['type'], number>> = { chat: 1400, offer: 1500, counter: 1200, accept: 900, reject: 900, trade: 1200, roll: 700, turn: 300, produce: 300, build: 700, robber: 900 };

export default function ReplayPage() {
  return <Suspense fallback={<Status error={null} />}><Loader /></Suspense>;
}

function Loader() {
  const params = useSearchParams(), raw = params.get('id') ?? '', at = Number(params.get('at')) || 0, id = /^\d+$/.test(raw) ? +raw : null;
  const { data: games } = useGames();
  const { data: log, error } = useJson<GameLog>(id == null ? null : `/data/games/${id}.json`);
  const game = useMemo(() => log && toGame(log), [log]);
  if (id == null) return <p className="hint">Pick a game from the <Link href="/games/">games list</Link>.</p>;
  if (!game) return <Status error={error} />;
  return <Replay key={`${id}-${at}`} game={game} at={at} meta={games?.find(g => g.id === id)} />;
}

function Replay({ game, meta, at }: { game: Game; meta?: GameMeta; at: number }) {
  const last = game.events.length - 1;
  const [idx, setIdx] = useState(Math.min(Math.max(Math.trunc(at), 0), last)), [playing, setPlaying] = useState(!at), [speed, setSpeed] = useState(3);
  const ev = game.events[idx], running = playing && idx < last;

  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setIdx(i => Math.min(i + 1, last)), (PAUSE[ev.type] ?? 500) / speed);
    return () => clearTimeout(t);
  }, [running, idx, speed, ev.type, last]);

  const turnStart = (dir: 1 | -1) => {
    const goal = ev.turn + dir;
    const i = dir > 0 ? game.events.findIndex(e => e.turn >= goal) : game.events.findIndex(e => e.turn >= Math.max(goal, 0));
    setIdx(i < 0 ? last : i);
  };
  let roll: Extract<GameEvent, { type: 'roll' }> | null = null;
  for (let i = idx; i >= 0 && !roll; i--) { const e = game.events[i]; if (e.type === 'roll') roll = e; }
  const over = game.events[idx].type === 'win' || idx === last;

  return (
    <>
      <div className="replay-head">
        <Link href="/games/">← Games</Link>
        {meta && <span><b>Game {meta.id}</b> <span className="muted">v{meta.version} · board seed {meta.seed} · chat {meta.chat ? 'on' : 'off'}{meta.personas && Object.entries(meta.personas).map(([m, x]) => ` · ${game.players.find(p => p.id === m)?.name} told to play ${x === 'pride' ? 'with pride' : x}`)} · {meta.turns} turns · {meta.trades} trades</span></span>}
      </div>
      <div className="live">
        <div>
          <div className="players">
            {game.players.map(p => {
              const s = ev.s.players[p.i];
              return (
                <div key={p.i} className={`pcard${ev.s.cur === p.i && !over ? ' active' : ''}${over && game.winner === p.i ? ' winner' : ''}`} style={{ borderTopColor: p.color }}>
                  <div className="top"><div className="nm" title={p.name}>{p.name}</div>
                    <div className="vp" title="Points everyone can see (+ hidden victory point cards)">{s.publicVp}{s.vp > s.publicVp && <small>+{s.vp - s.publicVp}</small>}</div></div>
                  <div className="row"><span title={s.devs && Object.entries(s.devs).map(([k, n]) => `${n} ${k}`).join(', ')}>{s.dev} dev</span> · {s.knights} knights · road {s.roadLen}{s.army && <span className="pill warn">Largest Army</span>}{s.road && <span className="pill warn">Longest Road</span>}</div>
                  {s.goal && <div className="row">Plan: {spell(game.board, planText(s.goal))}</div>}
                  <HandRow hand={s.res} />
                </div>
              );
            })}
          </div>
          <div className="card board-wrap">
            <div className="dice">{roll ? <><span className="die">{roll.dice[0]}</span><span className="die">{roll.dice[1]}</span><small>= {roll.roll} · {game.players[roll.p].name}</small></> : <small>Setup</small>}</div>
            <Board game={game} idx={idx} />
          </div>
          <div className="transport card">
            <button onClick={() => turnStart(-1)} title="Previous turn" aria-label="Previous turn">⏮</button>
            <button onClick={() => { if (idx === last) setIdx(0); setPlaying(!running); }} aria-label={running ? 'Pause' : 'Play'}>{running ? '⏸' : '▶'}</button>
            <button onClick={() => turnStart(1)} title="Next turn" aria-label="Next turn">⏭</button>
            <input type="range" min={0} max={last} value={idx} onChange={e => setIdx(+e.target.value)} aria-label="Position in game" />
            <span className="mono">turn {ev.turn} · {idx + 1}/{last + 1}</span>
            <select value={speed} onChange={e => setSpeed(+e.target.value)} aria-label="Speed">{[1, 3, 8, 25].map(s => <option key={s} value={s}>{s}×</option>)}</select>
          </div>
        </div>
        <Feed game={game} idx={idx} />
      </div>
    </>
  );
}
