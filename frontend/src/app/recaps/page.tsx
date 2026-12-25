'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { Dot, Status } from '@/components/Bits';
import { toGame, useGames, useJson, useRecaps } from '@/lib/data';
import { spell } from '@/lib/format';
import { TermsRow } from '@/components/Feed';
import { Cards } from '@/components/Resources';
import type { Game, GameEvent, GameLog, Recap, RecapTag } from '@/lib/types';

const TAGS: Record<RecapTag, string> = { bargaining: 'Bargaining', blocking: 'Blocking', bullying: 'Bullying', payback: 'Payback', deception: 'Deception', persuasion: 'Persuasion', promises: 'Promises', alliance: 'Alliances', reading: 'Reading opponents' };

export default function RecapsPage() {
  return <Suspense fallback={<Status error={null} />}><Loader /></Suspense>;
}

function Loader() {
  const { data: recaps, error } = useRecaps();
  const { data: games } = useGames();
  const want = Number(useSearchParams().get('id'));
  const recap = recaps?.find(r => r.id === want) ?? recaps?.[0];
  const { data: log, error: logError } = useJson<GameLog>(recap ? `/data/games/${recap.id}.json` : null);
  const game = useMemo(() => log && toGame(log), [log]);
  if (recaps && !recap) return <p className="hint">No recaps yet.</p>;
  if (!recap || !game || !games) return <Status error={error ?? logError} />;
  // game numbers can shift when runs are added, and quotes from the wrong game would be worse than none
  if (games.find(g => g.id === recap.id)?.run !== recap.run) return <p className="hint">This recap no longer matches its game log.</p>;
  return (
    <>
      {recaps!.length > 1 && <div className="chips">{recaps!.map(r => <Link key={r.id} href={`/recaps/?id=${r.id}`} className={`chip${r === recap ? ' on' : ''}`}>Game {r.id}</Link>)}</div>}
      <View key={recap.id} recap={recap} game={game} />
    </>
  );
}

function Line({ game, ev }: { game: Game; ev: GameEvent }) {
  if (ev.p == null) return null;
  const p = game.players[ev.p], text = spell(game.board, ev.text);
  const who = <span className="who" style={{ color: p.color }}>{p.name}</span>;
  if (ev.type === 'thought') return <div className="quote private"><div>{who} <span className="pill">private thought</span></div>{text}</div>;
  if (ev.type === 'chat') return <div className="quote"><div>{who} <span className="muted">says</span></div>{text}</div>;
  if (ev.type === 'offer' || ev.type === 'counter') return <div className="quote"><div>{who} <span className="muted">offers {game.players[ev.to].name}</span> <Cards hand={ev.give} /> <span className="muted">for</span> <Cards hand={ev.get} /></div>{(ev.promise || ev.wants) && <TermsRow game={game} p={ev.p} to={ev.to} t={{ give: {}, get: {}, promise: ev.promise, wants: ev.wants }} />}{text}</div>;
  if (ev.type === 'ask') return <div className="quote"><div>{who} <span className="muted">asks the table</span></div><TermsRow game={game} p={ev.p} to={null} t={ev} />{text}</div>;
  if (ev.type === 'answer') return <div className="quote"><div>{who} <span className="muted">{ev.decision === 'yes' ? 'says yes' : ev.decision === 'no' ? 'says no' : 'answers with an offer'}</span></div>{ev.decision === 'offer' && <TermsRow game={game} p={ev.p} to={ev.to} t={ev} />}{text}</div>;
  if (ev.type === 'promise_end' && ev.claim) return <div className="quote act"><span className="who" style={{ color: game.players[ev.to].color }}>{game.players[ev.to].name}</span> says {who} {ev.status === 'kept' ? 'kept' : 'broke'} the promise</div>;
  return <div className="quote act">{who} {text}</div>;
}

function View({ recap, game }: { recap: Recap; game: Game }) {
  const [tag, setTag] = useState<RecapTag | null>(null);
  const end = game.events[game.events.length - 1].s.players;
  const ranked = [...game.players].sort((a, b) => end[b.i].vp - end[a.i].vp);
  const used = (Object.keys(TAGS) as RecapTag[]).filter(t => recap.highlights.some(h => h.tag === t));
  return (
    <div className="recap">
      <p className="hint">Game {recap.id} recap · <Link href={`/replay/?id=${recap.id}`}>watch the full game</Link></p>
      <h1>{recap.title}</h1>
      <p className="lede">{recap.intro}</p>
      <div className="score">{ranked.map(p => <span key={p.i}><Dot color={p.color} />{p.name} <b>{end[p.i].vp}</b></span>)}</div>
      <p className="hint">{game.events.some(e => e.type === 'chat') ? 'In chat the' : 'This game had no chat. In their thoughts the'} models call each other by colour: {game.players.map(p => `${p.seat} is ${p.name}`).join(', ')}.</p>
      <div className="card"><h3>What stood out</h3><ul>{recap.takeaways.map(t => <li key={t}>{t}</li>)}</ul></div>
      <div className="chips" role="group" aria-label="Filter highlights">
        <button className={`chip${tag ? '' : ' on'}`} aria-pressed={!tag} onClick={() => setTag(null)}>All {recap.highlights.length}</button>
        {used.map(t => <button key={t} className={`chip${tag === t ? ' on' : ''}`} aria-pressed={tag === t} onClick={() => setTag(t)}>{TAGS[t]} {recap.highlights.filter(h => h.tag === t).length}</button>)}
      </div>
      {recap.highlights.filter(h => !tag || h.tag === tag).map(h => {
        const evs = h.lines.map(i => game.events[i]), a = evs[0].turn, b = evs[evs.length - 1].turn;
        return (
          <section key={h.title} className="card moment">
            <div className="meta"><span className="tag">{TAGS[h.tag]}</span><span className="muted">{a === b ? `Turn ${a}` : `Turns ${a}–${b}`}</span></div>
            <h2>{h.title}</h2>
            <p>{h.body}</p>
            {evs.map((e, i) => <div key={e.idx}>{a !== b && (i === 0 || evs[i - 1].turn !== e.turn) && <div className="turn">Turn {e.turn}</div>}<Line game={game} ev={e} /></div>)}
            <Link href={`/replay/?id=${recap.id}&at=${h.lines[0]}`}>Watch from here →</Link>
          </section>
        );
      })}
      <p className="hint">{recap.note}</p>
    </div>
  );
}
