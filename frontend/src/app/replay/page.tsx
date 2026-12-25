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
import { dwell, isPrivate, stepAt, toSteps, toTurns } from '@/lib/replay';
import type { Game, GameLog, GameMeta } from '@/lib/types';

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

const SPEEDS = [0.5, 1, 2, 4, 10];

function Replay({ game, meta, at }: { game: Game; meta?: GameMeta; at: number }) {
  const first = Math.min(Math.max(Math.trunc(at), 0), game.events.length - 1);
  const [idx, setIdx] = useState(first), [playing, setPlaying] = useState(!at), [speed, setSpeed] = useState(1);
  // a link can point at a private thought: show it then
  const [reasoning, setReasoning] = useState(() => isPrivate(game.events[first])), [view, setView] = useState<number | null>(null);
  const steps = useMemo(() => toSteps(game, view, reasoning), [game, view, reasoning]), turns = useMemo(() => toTurns(game), [game]);
  const cur = stepAt(steps, idx), last = steps.length - 1, step = steps[cur], ev = game.events[step.end], running = playing && cur < last;
  const t = turns.findLastIndex(x => x.start <= step.start), turn = turns[t];

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setIdx(steps[cur + 1].start), dwell(step) / speed);
    return () => clearTimeout(timer);
  }, [running, cur, speed, step, steps]);

  const go = (event: number) => { setPlaying(false); setIdx(event); };
  const move = (dir: 1 | -1) => go(steps[Math.min(Math.max(cur + dir, 0), last)].start);
  // back goes to the start of this turn first, then to the turn before
  const moveTurn = (dir: 1 | -1) => go(dir > 0 ? turns[t + 1]?.start ?? steps[last].start : (step.start > turn.start ? turn : turns[Math.max(t - 1, 0)]).start);
  const play = () => { if (cur === last) setIdx(0); setPlaying(!running); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement, tag = el.tagName;
      if (e.ctrlKey || e.metaKey || e.altKey || tag === 'SELECT') return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const d = e.key === 'ArrowRight' ? 1 : -1; if (e.shiftKey) moveTurn(d); else move(d); }
      else if (e.key === ' ' && !['BUTTON', 'SUMMARY', 'A'].includes(tag) && !(el instanceof HTMLInputElement && el.type === 'checkbox')) play();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const roll = game.events.slice(turn.start, step.end + 1).find(e => e.type === 'roll');
  const over = cur === last, main = step.events[0], acting = new Set<number | null>([main.p, 'to' in main ? main.to : null]);

  return (
    <>
      <div className="replay-head">
        <Link href="/games/">← Games</Link>
        {meta && <span><b>Game {meta.id}</b> <span className="muted">chat {meta.chat ? 'on' : 'off'}{meta.personas && Object.values(meta.personas).every(x => x === 'human-like') ? ' · everyone told to talk like people' : meta.personas && Object.entries(meta.personas).map(([m, x]) => ` · ${game.players.find(p => p.id === m)?.name} told to play ${x === 'pride' ? 'with pride' : x}`)} · {meta.turns} turns · {meta.trades} trades</span></span>}
      </div>
      <div className="live">
        <div>
          <div className="players">
            {game.players.map(p => {
              const s = ev.s.players[p.i], open = view == null || view === p.i;
              return (
                <div key={p.i} className={`pcard${turn.p === p.i && !over ? ' active' : ''}${acting.has(p.i) && !over ? ' acting' : ''}${over && game.winner === p.i ? ' winner' : ''}`} style={{ borderTopColor: p.color }}>
                  <div className="top"><div className="nm" title={p.name}>{p.name}</div>
                    <div className="vp" title="Points everyone can see (+ hidden victory point cards)">{s.publicVp}{open && s.vp > s.publicVp && <small>+{s.vp - s.publicVp}</small>}</div></div>
                  <div className="row"><span title={open && s.devs ? Object.entries(s.devs).map(([k, n]) => `${n} ${k}`).join(', ') : undefined}>{s.dev} dev</span> · {s.knights} knights · road {s.roadLen}{s.army && <span className="pill warn">Largest Army</span>}{s.road && <span className="pill warn">Longest Road</span>}</div>
                  {reasoning && open && s.goal && <div className="row">Plan: {spell(game.board, planText(s.goal))}</div>}
                  {open ? <HandRow hand={s.res} /> : <div className="hidden-hand"><i />{s.cards} {s.cards === 1 ? 'card' : 'cards'}</div>}
                </div>
              );
            })}
          </div>
          <div className="card board-wrap">
            <div className="dice">{turn.p == null ? <small>Setup</small> : <><b>Turn {turn.n}</b><small>{game.players[turn.p].name}</small>{roll?.type === 'roll' ? <><span className="die">{roll.dice[0]}</span><span className="die">{roll.dice[1]}</span><small>= {roll.roll}</small></> : <small>· not rolled yet</small>}</>}</div>
            <Board game={game} idx={step.end} step={step.events} />
          </div>
          <div className="transport card">
            <div className="buttons">
              <button onClick={() => moveTurn(-1)} disabled={cur === 0} title="Back one turn (Shift + ←)" aria-label="Back one turn">⏮</button>
              <button onClick={() => move(-1)} disabled={cur === 0} title="Back one action (←)" aria-label="Back one action">◀</button>
              <button className="play" onClick={play} title="Space">{running ? 'Pause' : 'Play'}</button>
              <button onClick={() => move(1)} disabled={over} title="Forward one action (→)" aria-label="Forward one action">▶</button>
              <button onClick={() => moveTurn(1)} disabled={over} title="Forward one turn (Shift + →)" aria-label="Forward one turn">⏭</button>
            </div>
            <input type="range" min={0} max={last} value={cur} onChange={e => go(steps[+e.target.value].start)} aria-label="Position in game" />
            <select value={speed} onChange={e => setSpeed(+e.target.value)} aria-label="Speed">{SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}</select>
            <select value={t} onChange={e => go(turns[+e.target.value].start)} aria-label="Jump to turn">{turns.map((x, i) => <option key={i} value={i}>{x.p == null ? 'Setup' : `Turn ${x.n}: ${game.players[x.p].name}`}</option>)}</select>
          </div>
          <div className="view-opts">
            <label><input type="checkbox" checked={reasoning} onChange={e => setReasoning(e.target.checked)} /> Show private reasoning</label>
            <label>See the game as <select value={view ?? ''} onChange={e => setView(e.target.value === '' ? null : +e.target.value)}><option value="">everyone (all cards)</option>{game.players.map(p => <option key={p.i} value={p.i}>{p.name}{game.players.filter(x => x.id === p.id).length > 1 && ` ${p.seat}`}</option>)}</select></label>
            <span className="keys">← → one action · Shift + ← → one turn · Space to play</span>
          </div>
        </div>
        <Feed game={game} steps={steps} cur={cur} turns={turns} view={view} reasoning={reasoning} />
      </div>
    </>
  );
}
