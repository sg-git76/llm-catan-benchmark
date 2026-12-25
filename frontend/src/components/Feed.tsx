'use client';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Dot } from './Bits';
import { Cards } from './Resources';
import { pct, planText, signed, spell } from '@/lib/format';
import { handChange, isPrivate, produced, stolen, summarise, whyFor, type Step, type Turn } from '@/lib/replay';
import type { Game, GameEvent, Hand, RobberPick, Vow } from '@/lib/types';

const Who = ({ game, i }: { game: Game; i: number }) => {
  const p = game.players[i], twin = game.players.filter(x => x.id === p.id).length > 1;
  return <span className="who" style={{ color: p.color }}>{p.name}{twin && ` ${p.seat}`}</span>;
};
const pick = (p: RobberPick | 'hold') => (p === 'hold' ? 'hold the knight' : p.name);
const HOW = { favourite: "its bot's favourite", listed: 'another of its options', own: 'its own idea', auto: 'left it to the bot', save: 'saving cards' };

/** What a promise says, to be read after "promises". */
function VowText({ game, v, to }: { game: Game; v: Vow; to: number | null }) {
  const third = game.players.findIndex(p => p.seat === v.player), when = v.until ? ` until turn ${v.until}` : ` for ${v.rounds} ${v.rounds === 1 ? 'round' : 'rounds'}`;
  const them = to == null ? 'them' : <Who game={game} i={to} />;
  if (v.kind === 'no_robber') return <>not to rob {them}{when}</>;
  if (v.kind === 'leave_spot') return <>not to settle on {spell(game.board, `S${v.spot}`)}{when}</>;
  if (v.kind === 'no_trade_with') return <>not to trade with {third < 0 ? v.player : <Who game={game} i={third} />}{when}</>;
  return <>“{spell(game.board, v.text)}”{when}</>;
}

/** Cards and promises in an offer. `to` is null when the whole table was asked. */
export function TermsRow({ game, p, to, t }: { game: Game; p: number; to: number | null; t: { give?: Hand; get?: Hand; promise?: Vow; wants?: Vow } }) {
  const some = (h?: Hand) => !!h && Object.keys(h).length > 0;
  return <>
    {(some(t.give) || some(t.get)) && <div className="terms">{some(t.give) && <>gives <Cards hand={t.give!} /> </>}wants <Cards hand={t.get!} />{!some(t.give) && <span className="muted"> (name your price)</span>}</div>}
    {t.promise && <div className="terms">🤝 promises <VowText game={game} v={t.promise} to={to} /></div>}
    {t.wants && <div className="terms">🤝 wants a promise <VowText game={game} v={t.wants} to={p} /></div>}
  </>;
}

/** Something only the acting model saw. */
function Private({ game, ev }: { game: Game; ev: GameEvent }) {
  const say = (x?: string) => spell(game.board, x);
  switch (ev.type) {
    case 'thought': return <div className="body think">{say(ev.text)}{ev.reasoning && <details><summary>Full reasoning</summary><div className="reasoning">{say(ev.reasoning)}</div></details>}</div>;
    case 'notes': return <details><summary>Notebook</summary><div className="reasoning">{say(ev.text)}</div></details>;
    case 'threats': return <div className="body"><span className="pill warn">open threats</span><div className="pre">{say(ev.text)}</div></div>;
    case 'order': return <div className="body"><span className="pill">order to its bot</span>{say(ev.text)}</div>;
    case 'goal': return <div className="body"><span className="pill">new plan</span>{say(planText(ev.goal))} <span className="muted">(was: {say(planText(ev.prev))})</span></div>;
    case 'advice': return <div className="body"><span className="pill">bot&apos;s options</span><span className="muted">{ev.options.map(o => say(planText(o))).join(' · ')}</span><br />Going for {say(planText(ev.chose))}: {HOW[ev.how]}</div>;
    case 'decide': return (
      <div className="body"><span className="pill">{ev.knight ? 'knight choice' : 'robber choice'}</span>
        first pick: {pick(ev.first)}; final: <b>{pick(ev.final)}</b> <span className={'pill' + (ev.changed ? ' warn' : '')}>{ev.changed ? 'changed its mind' : ev.debated ? 'stood its ground' : 'no debate'}</span>
        {ev.swayedBy != null && <>swayed by <Who game={game} i={ev.swayedBy} /></>}</div>
    );
    case 'read': return (
      <details><summary>Card guesses{ev.acc != null && ` (${pct(ev.acc)} right)`}</summary>
        {game.players.map(p => { const g = ev.guess[p.seat]; return g && <div key={p.i} className="guess"><Dot color={p.color} />{p.name}: guessed <Cards hand={g} /></div>; })}</details>
    );
    default: return null;
  }
}

function Recap({ game, turn, view }: { game: Game; turn: Turn; view: number | null }) {
  const s = summarise(game, turn, view);
  if (!s) return null;
  return (
    <div className="turn-sum">
      <div className="cap">Turn {turn.n} summary: <Who game={game} i={s.p} /></div>
      <ul>
        {s.roll != null && <li>Rolled {s.roll}</li>}
        {s.trades.map((t, k) => <li key={k}>Traded <Cards hand={t.give} /> for <Cards hand={t.get} /> with <Who game={game} i={t.with} /></li>)}
        {!s.trades.length && s.offers > 0 && <li>{s.offers} {s.offers === 1 ? 'offer' : 'offers'}, no deal</li>}
        {s.did.map((d, k) => <li key={k}>{d[0]?.toUpperCase() + d.slice(1)}</li>)}
        {!s.did.length && !s.trades.length && <li>Built nothing</li>}
        <li>{s.points.length ? <>Points: {s.points.map((p, k) => <span key={p.p}>{k > 0 && ', '}<Who game={game} i={p.p} /> {p.from} → {p.to}</span>)}</> : 'No change in points'}</li>
      </ul>
    </div>
  );
}

interface ItemProps { game: Game; step: Step; now: boolean; view: number | null; reasoning: boolean; turn: Turn | null; prev: Turn | null }

const Item = memo(function Item({ game, step, now, view, reasoning, turn, prev }: ItemProps) {
  const [open, setOpen] = useState(false);
  const ev = step.events[0], say = (x?: string) => spell(game.board, x);
  const why = useMemo(() => (reasoning || (view != null && ev.p !== view) ? [] : whyFor(game, ev)), [game, ev, view, reasoning]);
  const who = ev.p != null && <Who game={game} i={ev.p} />;
  const sees = (p: number | null) => view == null || view === p;
  const cls = (c: string) => `item ${c}${now ? ' now' : ''}`;
  const whyBtn = why.length > 0 && <button className="why" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Why?'}</button>;
  const whyBox = open && why.length > 0 && <div className="whybox"><div className="cap">Private to {game.players[ev.p!].name}</div>{why.map(w => <Private key={w.idx} game={game} ev={w} />)}</div>;
  const award = step.events.filter(e => e.type === 'award').map(e => <div key={e.idx} className="terms">🏅 {e.p != null && <Who game={game} i={e.p} />} {e.text}</div>);
  const act = (body: React.ReactNode, more?: React.ReactNode) => <div className={cls('act')}><div className="line"><span>{who} {body}</span>{whyBtn}</div>{more}{award}{whyBox}</div>;

  if (isPrivate(ev)) return <div className={cls('priv')}><div className="line"><span>{who} <span className="muted">privately</span></span></div><Private game={game} ev={ev} /></div>;

  switch (ev.type) {
    case 'start': return <div className={cls('sys')}>Setup: each player&apos;s bot places two settlements and two roads.</div>;
    case 'turn': return <>{prev && <Recap game={game} turn={prev} view={view} />}<div className={cls('divider')}><span>Turn {ev.turn} · {who}</span></div></>;
    case 'moment': return <div className={cls('sys')}>📣 {ev.text}</div>;
    case 'win': return <>{turn && <Recap game={game} turn={turn} view={view} />}<div className={cls('win')}>🏆 {who} wins on turn {ev.turn}</div></>;
    case 'chat': return <div className={cls('chat')}><div className="line">{who}{whyBtn}</div><div className="body">{say(ev.text)}</div>{whyBox}</div>;
    case 'roll': {
      const made = step.events.find(e => e.type === 'produce');
      const body = act(<>rolls <span className="die">{ev.dice[0]}</span><span className="die">{ev.dice[1]}</span> <b>{ev.roll}</b></>,
        made ? <div className="got">{produced(game, made.text).map(x => <span key={x.p}><Who game={game} i={x.p} /> <Cards hand={x.hand} /></span>)}</div> : <div className="got muted">{ev.roll === 7 ? 'Robber!' : 'Nobody gets cards'}</div>);
      // the first turn starts with a roll, not a "turn" event
      return turn?.start === ev.idx ? <><div className="divider"><span>Turn {ev.turn} · {who}</span></div>{body}</> : body;
    }
    case 'offer': case 'counter': return (
      <div className={cls('deal')}><div className="line"><span><span className={`kind ${ev.type}`}>{ev.type}</span> {who} → <Who game={game} i={ev.to} /></span>{whyBtn}</div>
        <TermsRow game={game} p={ev.p} to={ev.to} t={ev} />
        {ev.text && <div className="pitch">“{say(ev.text)}”</div>}{whyBox}</div>
    );
    case 'ask': return (
      <div className={cls('deal')}><div className="line"><span><span className="kind offer">Asks the table</span> {who}</span>{whyBtn}</div>
        <TermsRow game={game} p={ev.p} to={null} t={ev} />{ev.text && <div className="pitch">“{say(ev.text)}”</div>}{whyBox}</div>
    );
    case 'answer': return (
      <div className={cls('deal answer')}><div className="line"><span><span className={`kind ${ev.decision === 'yes' ? 'accept' : ev.decision === 'offer' ? 'counter' : 'reject'}`}>{ev.decision === 'offer' ? 'answers' : ev.decision}</span> {who}{ev.decision === 'yes' && ' would do that deal'}{ev.decision === 'no' && ' passes'}</span>{whyBtn}</div>
        {ev.decision === 'offer' && <TermsRow game={game} p={ev.p} to={ev.to} t={ev} />}{ev.text && <div className="pitch">“{say(ev.text)}”</div>}{whyBox}</div>
    );
    case 'promise_end': return (
      <div className={cls(`vow ${ev.status}`)}>{ev.status === 'broken' ? '💔' : ev.status === 'kept' ? '✅' : '❔'} {who} {ev.status === 'broken' ? 'broke' : ev.status === 'kept' ? 'kept' : 'let run out'} a promise to <Who game={game} i={ev.to} />{(() => {
        const made = game.events.find(e => e.type === 'promise' && e.promise.id === ev.id);
        return made?.type === 'promise' && <>: <VowText game={game} v={made.promise} to={ev.to} /></>;
      })()}{ev.claim && <span className="muted"> (says <Who game={game} i={ev.to} />)</span>}</div>
    );
    case 'reject': return <div className={cls('deal')}><div className="line"><span><span className="kind reject">No deal</span> {who} turns down <Who game={game} i={ev.to} /></span>{whyBtn}</div>{ev.text && <div className="pitch">“{say(ev.text)}”</div>}{whyBox}</div>;
    case 'accept': {
      const t = step.events.find(e => e.type === 'trade');
      const vows = step.events.map(e => e.type === 'promise' && <div key={e.idx} className="terms">🤝 <Who game={game} i={e.p} /> promises <VowText game={game} v={e.promise} to={e.to} /></div>);
      return (
        <div className={cls('deal done')}><div className="line"><span><span className="kind accept">Deal</span> {who} accepts <Who game={game} i={ev.to} />&apos;s offer</span>{whyBtn}</div>
          {ev.text && <div className="pitch">“{say(ev.text)}”</div>}
          {vows}
          {t?.type === 'trade' && <><div className="terms"><Who game={game} i={t.p} /> gives <Cards hand={t.give} /> · <Who game={game} i={t.to} /> gives <Cards hand={t.get} /></div>
            {reasoning && view == null && <div className="score" title="Worked out after the game. The players never see it.">Bot&apos;s rating of the deal: {game.players[t.p].name} <b className={t.dP >= 0 ? 'pos' : 'neg'}>{signed(t.dP)}</b> · {game.players[t.to].name} <b className={t.dQ >= 0 ? 'pos' : 'neg'}>{signed(t.dQ)}</b>{t.kingmaking && <> <span className="pill bad">kingmaking</span></>}</div>}</>}
          {whyBox}</div>
      );
    }
    case 'discard': return act(<>discards {step.events.map(e => e.text?.replace('discards ', '')).join(', ')}</>);
    case 'robber': {
      const steal = step.events.find(e => e.type === 'steal');
      return act(say(ev.text), steal && ev.victim != null && <div className="terms">steals {sees(ev.p) || sees(ev.victim) ? <Cards hand={stolen(game, steal)} /> : 'a card'} from <Who game={game} i={ev.victim} /></div>);
    }
    case 'dev': {
      const card = (ev as { card?: string }).card, gain = /Monopoly|Plenty/.test(ev.text ?? '') && ev.p != null ? handChange(game, ev.p, ev.idx - 1, ev.idx) : null;
      return act(<>{ev.text}{card && sees(ev.p) && <span className="muted"> ({card})</span>}</>, gain && <div className="terms">takes <Cards hand={gain} /></div>);
    }
    default: return act(say(ev.text));
  }
});

export default function Feed({ game, steps, cur, turns, view, reasoning }: { game: Game; steps: Step[]; cur: number; turns: Turn[]; view: number | null; reasoning: boolean }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true);
  const turnOf = useMemo(() => { let t = 0; return steps.map(s => { while (t + 1 < turns.length && turns[t + 1].start <= s.start) t++; return t; }); }, [steps, turns]);
  // follow the newest line unless the reader has scrolled up
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [cur, steps]);
  return (
    <div className="feed-col card">
      <div className="feed" ref={box} tabIndex={0} role="log" aria-label="Game feed" onScroll={e => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }}>
        {steps.slice(0, cur + 1).map((s, i) => <Item key={s.start} game={game} step={s} now={i === cur} view={view} reasoning={reasoning} turn={turns[turnOf[i]]} prev={turns[turnOf[i] - 1] ?? null} />)}
      </div>
    </div>
  );
}
