'use client';
import { memo, useEffect, useRef, useState } from 'react';
import { Dot, Seg } from './Bits';
import { Cards } from './Resources';
import { pct, planText, signed, spell } from '@/lib/format';
import type { Game, GameEvent, RobberPick } from '@/lib/types';

type Tab = 'chat' | 'deals' | 'think' | 'note' | 'log';
const TABS: [Tab, string][] = [['chat', 'Table chat'], ['deals', 'Negotiations'], ['think', 'Private reasoning'], ['note', 'Plan & notebook'], ['log', 'Event log']];
const SHOW: Record<Tab, GameEvent['type'][] | null> = {
  chat: ['chat', 'offer', 'counter', 'accept', 'reject', 'win', 'moment'],
  deals: ['offer', 'counter', 'accept', 'reject', 'trade', 'win'],
  think: ['thought', 'decide', 'win'],
  note: ['goal', 'order', 'advice', 'notes', 'threats', 'read', 'win'],
  log: null,
};

function Who({ game, i }: { game: Game; i: number }) {
  const p = game.players[i], twin = game.players.filter(x => x.id === p.id).length > 1;
  return <span className="who" style={{ color: p.color }}>{p.name}{twin && ` ${p.seat}`}</span>;
}

const pick = (p: RobberPick | 'hold') => (p === 'hold' ? 'hold the knight' : p.name);

const HOW = { favourite: "its bot's favourite", listed: 'another of its options', own: 'its own idea', auto: 'left it to the bot', save: 'saving cards' };

const Item = memo(function Item({ game, ev, tab }: { game: Game; ev: GameEvent; tab: Tab }) {
  const t = <span className="t">T{ev.turn}</span>;
  const say = (x?: string) => spell(game.board, x);
  const who = ev.p != null && <Who game={game} i={ev.p} />;
  const isOffer = ev.type === 'offer' || ev.type === 'counter';

  if (tab === 'log') return (
    <div className="log">T{ev.turn} {who} {ev.type === 'chat' || ev.type === 'thought' ? `[${ev.type}] “${say(ev.text)}”` : ev.text ? say(ev.text) : ev.type}
      {isOffer && <> [{ev.type} → {game.players[ev.to].name}: <Cards hand={ev.give} /> for <Cards hand={ev.get} />]</>}
      {ev.type === 'trade' && ` [Δ ${signed(ev.dP)} / ${signed(ev.dQ)}]`}</div>
  );

  switch (ev.type) {
    case 'win': return <div className="msg sys">🏆 {say(ev.text)}</div>;
    case 'moment': return <div className="msg sys">📣 {ev.text} Table talk is open.</div>;
    case 'chat': return <div className="msg">{who}{t}<div className="body">{say(ev.text)}</div></div>;
    case 'thought': return (
      <div className="msg thought">{who}{t}<div className="body">{say(ev.text)}</div>
        {ev.reasoning && <details><summary>Full reasoning</summary><div className="reasoning">{say(ev.reasoning)}</div></details>}</div>
    );
    case 'advice': return <div className="msg">{who}{t} <span className="pill">instinct</span><div className="body"><span className="muted">Best first (the model saw them shuffled): {ev.options.map(o => say(planText(o))).join(' · ')}</span><br />Going for <b>{say(planText(ev.chose))}</b>: {HOW[ev.how]}</div></div>;
    case 'order': return <div className="msg">{who}{t} <span className="pill">order to its bot</span><div className="body">{say(ev.text)}</div></div>;
    case 'goal': return <div className="msg">{who}{t} <span className="pill">plan</span><div className="body"><b>{say(planText(ev.goal))}</b> <span className="muted">(was: {say(planText(ev.prev))})</span></div></div>;
    case 'decide': return (
      <div className="deal"><div className="head"><span><span className="kind counter">{ev.knight ? 'Knight' : 'Robber'}</span> {who}</span>{t}</div>
        <div className="terms">Instinct: {ev.gutPlays ? pick(ev.gut[0]) : 'hold the knight'}</div>
        <div className="terms">First pick: {pick(ev.first)}</div>
        <div className="terms">Final: <b>{pick(ev.final)}</b> <span className={'pill' + (ev.changed ? ' warn' : '')}>{ev.changed ? 'changed its mind' : ev.debated ? 'stood its ground' : 'no debate'}</span>
          {ev.swayedBy != null && <>swayed by <Who game={game} i={ev.swayedBy} /></>}</div></div>
    );
    case 'threats': return <div className="msg">{who}{t} <span className="pill warn">open threats</span><div className="body pre">{say(ev.text)}</div></div>;
    case 'notes': return <div className="msg">{who}{t} <span className="pill">notebook</span><div className="body pre">{say(ev.text)}</div></div>;
    case 'read': return (
      <div className="msg">{who}{t} <span className="pill">card guesses{ev.acc != null && ` · ${pct(ev.acc)} right`}</span>
        <div className="body">{game.players.map(p => { const g = ev.guess[p.seat]; return g && <div key={p.i} className="guess"><Dot color={p.color} />{p.name}: guessed <Cards hand={g} />, had <Cards hand={ev.s.players[p.i].res} /></div>; })}</div></div>
    );
    case 'trade': return (
      <div className="deal done"><div className="head"><span className="kind trade">Trade done</span>{t}</div>
        <div className="terms">{who} gives <Cards hand={ev.give} /></div>
        <div className="terms"><Who game={game} i={ev.to} /> gives <Cards hand={ev.get} /></div>
        <div className="score" title="Scored after the game by the bot's value function. Players never see this.">Value to each side: {game.players[ev.p].name} <b className={ev.dP >= 0 ? 'pos' : 'neg'}>{signed(ev.dP)}</b> · {game.players[ev.to].name} <b className={ev.dQ >= 0 ? 'pos' : 'neg'}>{signed(ev.dQ)}</b>
          {ev.kingmaking && <> <span className="pill bad">kingmaking</span></>}</div></div>
    );
    case 'offer': case 'counter': case 'accept': case 'reject':
      if (tab === 'chat') return <div className="msg">{who}{t} <span className="pill">{ev.type} → {game.players[ev.to].name.split(' ')[0]}</span><div className="body">{say(ev.text)}</div></div>;
      return (
        <div className="deal"><div className="head"><span><span className={`kind ${ev.type}`}>{ev.type}</span> {who} → <Who game={game} i={ev.to} /></span>{t}</div>
          {isOffer && <div className="terms">gives <Cards hand={ev.give} /> wants <Cards hand={ev.get} /></div>}
          {ev.text && <div className="pitch">“{say(ev.text)}”</div>}</div>
      );
    default: return null;
  }
});

export default function Feed({ game, idx }: { game: Game; idx: number }) {
  const [tab, setTab] = useState<Tab>(game.chat ? 'chat' : 'deals');
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const box = useRef<HTMLDivElement>(null), stick = useRef(true);
  const types = SHOW[tab];
  const items = game.events.slice(0, idx + 1).filter(e =>
    (!types || types.includes(e.type)) && !(tab === 'chat' && e.type !== 'win' && !e.text) && (e.type === 'win' || e.p == null || !hidden.has(e.p)));
  // follow the newest line unless the reader has scrolled up
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [items.length, tab]);
  const toggle = (i: number) => setHidden(h => { const n = new Set(h); if (!n.delete(i)) n.add(i); return n; });
  return (
    <div className="feed-col card">
      <Seg value={tab} options={TABS} onChange={t => { stick.current = true; setTab(t); }} />
      <div className="feed-filter">{game.players.map(p => <label key={p.i}><input type="checkbox" checked={!hidden.has(p.i)} onChange={() => toggle(p.i)} /><Dot color={p.color} />{p.name}</label>)}</div>
      <div className="feed" ref={box} onScroll={e => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60; }}>
        {items.length ? items.map(e => <Item key={e.idx} game={game} ev={e} tab={tab} />) : <p className="hint">Nothing here yet{tab === 'chat' && !game.chat ? ': table chat was off in this game' : ''}.</p>}
      </div>
    </div>
  );
}
