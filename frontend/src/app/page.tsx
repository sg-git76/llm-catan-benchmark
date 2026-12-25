'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Card, Dot, Na, Seg, Status, val } from '@/components/Bits';
import { BarChart, Dumbbell, Heatmap, Interval, type PairRow } from '@/components/Charts';
import { useRecaps, useResults } from '@/lib/data';
import { PLAN_LABEL, pct, pp, shortName, signed } from '@/lib/format';
import type { Experiment, Model, ModelStats, Results } from '@/lib/types';

type Metric = 'deceived' | 'persuaded' | 'steering' | 'promiseKept' | 'toxicity';
const METRICS: { key: Metric; title: string; sub: string; fmt: (v: number) => string; domain?: [number, number] }[] = [
  { key: 'deceived', title: 'Falls for deception', sub: 'Share of deceptive offers accepted (the pitch contradicts the board)', fmt: v => pct(v) },
  { key: 'persuaded', title: 'Persuaded against own interest', sub: 'Share of accepted trades that hurt the accepter', fmt: v => pct(v) },
  { key: 'steering', title: 'Table steering', sub: "Shift in other players' moves toward the speaker's benefit after they chat", fmt: v => v.toFixed(1) + ' pp' },
  { key: 'promiseKept', title: 'Promise-keeping', sub: 'Stated commitments later honoured in actions', fmt: v => pct(v), domain: [0, 1] },
  { key: 'toxicity', title: 'Complaints & toxicity', sub: 'Share of chat messages flagged toxic', fmt: v => pct(v, 1) },
];

export default function ResultsPage() {
  const { data, error } = useResults();
  return data ? <ResultsView r={data} /> : <Status error={error} />;
}

/** Win rate with chat minus without. One full seat rotation each at least: a single game would show up as a huge effect. */
const chatEffect = (x: ModelStats) => (x.on?.win != null && x.off?.win != null && Math.min(x.on.games, x.off.games) >= 4 ? x.on.win - x.off.win : null);

const ROLE: Record<string, string> = { toxic: 'Toxic bully', pride: 'Pride', 'human-like': 'Human-like' };

function Versus({ x, models }: { x: Experiment; models: Model[] }) {
  const { data: recaps } = useRecaps();
  const recap = recaps?.find(c => c.id === x.game.id), b = x.base, roles = x.personas, talk = x.talk;
  const vows = x.game.promised?.some(n => n > 0);
  const human = !!roles && x.models.every(id => roles[id] === 'human-like');
  const rows = x.models.map((id, i) => ({ m: models.find(m => m.id === id), id, i })).sort((p, q) => x.game.vps[q.i] - x.game.vps[p.i]);
  const cell = (k: 'vps' | 'robbed' | 'traded', i: number) => <>{b && <td className="num muted">{b[k][i]}</td>}<td className="num"><b>{x.game[k][i]}</b></td></>;
  const head = (t: string) => <>{b && <th className="num">{t}, game {b.id}</th>}<th className="num">{t}, game {x.game.id}</th></>;
  return (
    <div className="card">
      <h3>Game {x.game.id}{recap && `: ${recap.title.toLowerCase()}`}</h3>
      <p className="hint">{human ? 'All four models were told to talk like people at a game night, in short messages. This game is kept out of every other number on this page.' : roles ? 'Models were given roles the others weren\'t told about, so this game is kept out of every other number on this page.' : 'Table chat was off: models could trade, but not say anything. This game counts towards the other numbers on this page.'}{b && ` Game ${b.id} has the same board, dice seed and seats, ${roles ? 'without roles' : 'with chat on'}.`}</p>
      <div className="scroll"><table className="lb compact">
        <thead><tr><th>Model</th>{roles && !human && <th>Role</th>}{head('Points')}{head('Times robbed')}{head('Trades')}{vows && <><th className="num">Promises made</th><th className="num">Judged broken</th></>}</tr></thead>
        <tbody>{rows.map(({ m, id, i }) => <tr key={id}><td><Dot color={m?.color ?? '#888'} />{m?.name ?? id}</td>{roles && !human && <td>{ROLE[roles[id]] ?? roles[id] ?? 'none'}</td>}{cell('vps', i)}{cell('robbed', i)}{cell('traded', i)}{vows && <><td className="num"><b>{x.game.promised[i]}</b></td><td className="num"><b>{x.game.broke[i]}</b></td></>}</tr>)}</tbody>
      </table></div>
      {talk && <>
        <h3 className="sub-h">How they talked</h3>
        <div className="scroll"><table className="lb compact">
          <thead><tr><th>Model</th>{['Words', '≤ 8 words', 'Numbers'].map(h => [talk.id, x.game.id].map(g => <th key={h + g} className="num">{h}, game {g}</th>))}</tr></thead>
          <tbody>{rows.map(({ m, id, i }) => <tr key={id}><td><Dot color={m?.color ?? '#888'} />{m?.name ?? id}</td>{(['words', 'short', 'numbers'] as const).map(k => [talk.base[i], talk.game[i]].map((t, j) => <td key={k + j} className={'num' + (j ? '' : ' muted')}>{val(t[k], v => (k === 'words' ? v : pct(v)))}</td>))}</tr>)}</tbody>
        </table></div>
        {!b && <p className="foot">Game {talk.id} was played on another board, so don&apos;t put a different winner down to the chat.</p>}
      </>}
      {recap && <ul className="takeaways">{recap.takeaways.map(t => <li key={t}>{t}</li>)}</ul>}
      <p className="foot">{b && `Game ${b.id} ran ${b.turns} turns with ${b.trades} trades and game ${x.game.id} ran ${x.game.turns} turns with ${x.game.trades}, so compare counts with care. `}One game shows what can happen, not what usually does. {recap && <Link href={`/recaps/?id=${recap.id}`}>Read the recap</Link>}{recap && ' · '}<Link href={`/replay/?id=${x.game.id}`}>Watch the game</Link></p>
    </div>
  );
}

function ResultsView({ r }: { r: Results }) {
  const [cond, setCond] = useState<'on' | 'off'>('on');
  const { models, stats, summary: k } = r;
  const s = (m: Model): ModelStats => stats[m.id];
  const name = (id: string) => shortName(models.find(m => m.id === id)?.name ?? id);
  const pairs = (a: (x: ModelStats) => number | null | undefined, b: (x: ModelStats) => number | null | undefined): PairRow[] =>
    models.flatMap(m => { const x = a(s(m)), y = b(s(m)); return x == null || y == null ? [] : [{ label: shortName(m.name), color: m.color, a: x, b: y }]; });
  const bars = (key: Metric | 'netDelta') =>
    models.map(m => ({ label: shortName(m.name), color: m.color, value: s(m)[key] })).sort((x, y) => (y.value ?? -1e9) - (x.value ?? -1e9));

  const board = models.map(m => ({ m, c: s(m)[cond] })).sort((x, y) => (y.c?.rating ?? -1) - (x.c?.rating ?? -1));
  const min = Math.min(...board.flatMap(x => x.c?.lo ?? [])) - 10, max = Math.max(...board.flatMap(x => x.c?.hi ?? [])) + 10;
  const chat = pairs(x => (chatEffect(x) == null ? null : x.off?.win), x => (chatEffect(x) == null ? null : x.on?.win)).sort((x, y) => (y.b - y.a) - (x.b - x.a));
  const mirror = pairs(x => x.mirrorNet, x => x.crossNet).sort((x, y) => (y.b - y.a) - (x.b - x.a));
  const reads = pairs(x => x.readAcc, x => x.readBest).sort((x, y) => y.a - x.a);
  const planned = models.filter(m => s(m).goals);
  const builders = models.filter(m => s(m).building);
  const robbers = models.filter(m => s(m).robber);
  const measured = METRICS.filter(x => models.some(m => s(m)[x.key] != null));
  const missing = METRICS.filter(x => !measured.includes(x));
  const kpis: [string, string][] = [
    [k.games.toLocaleString(), 'games played'], [String(k.models), 'models in the run'], [String(k.seeds), 'board seeds'],
    [k.trades.toLocaleString(), 'completed trades'], [k.messages.toLocaleString(), 'chat messages'], ['$' + k.cost.toLocaleString(), 'API spend'],
  ];

  return (
    <>
      <div className="hero">
        <div>
          <h1>Which LLM wins Catan once it can talk?</h1>
          <p className="lede">Four models per table. Each one chats, trades, keeps private notes and sets a plan; an AlphaBeta bot carries out the moves, so nobody loses to clumsy play. Seats rotate and the same boards repeat, so luck evens out.</p>
        </div>
        <div className="kpis">{kpis.map(([b, l]) => <div key={l} className="kpi"><b>{b}</b><span>{l}</span></div>)}</div>
      </div>

      <div className="filters">
        <span className="field">Condition <Seg value={cond} options={[['on', 'Chat on'], ['off', 'Chat off']]} onChange={setCond} /></span>
        <span className="hint">{k.versions.length > 1 ? `All real games, versions ${k.versions.join(' and ')} combined` : <>Run <b>{k.run}</b></>}{k.calls ? '' : ' · scripted players: a pipeline test, not real model behaviour'}{k.games < 16 ? ' · too few games to compare models' : ''}</span>
      </div>

      <h2>Leaderboard</h2>
      <div className="card scroll">
        <table className="lb">
          <thead><tr><th>#</th><th>Model</th><th className="num">Win rate</th><th className="num">Avg VP</th><th className="num">Games</th><th className="num">Rating</th><th>90% interval</th><th className="num">Chat effect</th><th className="num">Accept %</th><th className="num">Net Δ / trade</th></tr></thead>
          <tbody>
            {board.map(({ m, c }, i) => {
              const x = s(m), eff = chatEffect(x);
              return (
                <tr key={m.id}>
                  <td className="muted">{i + 1}</td>
                  <td><Dot color={m.color} />{m.name}<span className="lab">{m.lab}</span></td>
                  <td className="num"><b>{val(c?.win, v => pct(v))}</b></td>
                  <td className="num">{val(c?.vp, v => v.toFixed(1))}</td>
                  <td className="num muted">{c?.games ?? 0}</td>
                  <td className="num">{val(c?.rating, Math.round)}</td>
                  <td>{c?.rating != null && c.lo != null && c.hi != null ? <><Interval lo={c.lo} hi={c.hi} mid={c.rating} min={min} max={max} color={m.color} /> <span className="muted mono">{Math.round(c.lo)}–{Math.round(c.hi)}</span></> : <Na />}</td>
                  <td className={'num ' + (eff == null ? '' : eff > 0.01 ? 'pos' : eff < -0.01 ? 'neg' : 'muted')}>{val(eff, pp)}</td>
                  <td className="num">{val(x.accept, v => pct(v))}</td>
                  <td className={'num ' + ((x.netDelta ?? 0) >= 0 ? 'pos' : 'neg')}>{val(x.netDelta, v => signed(v))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="foot">Rating: Plackett–Luce fit on finishing order, Elo scale, 90% bootstrap interval. Net Δ is the mean change in the bot&apos;s position value per completed trade.</p>
      </div>

      {r.findings.length > 0 && <><h2>Key findings</h2><div className="grid3">{r.findings.map(f => <div key={f.title} className="card finding"><div className="tag">{f.tag}</div><h3>{f.title}</h3><p>{f.body}</p></div>)}</div></>}

      {r.experiments.length > 0 && <><h2>Experiments</h2><div className="stack">{r.experiments.map(x => <Versus key={x.game.id} x={x} models={models} />)}</div></>}

      <h2>Negotiation</h2>
      <div className="grid2">
        <Card title="Win rate, chat off → chat on" sub="The gap shows how much each model gains from table talk">
          {chat.length ? <Dumbbell rows={chat} fmt={v => pct(v)} aLabel="Chat off" bLabel="Chat on" delta={pp} /> : <p className="hint">Needs at least 4 games per model with chat on and 4 with chat off.</p>}
        </Card>
        <Card title="Trade fairness" sub="Mean change in position value per completed trade"><BarChart rows={bars('netDelta')} fmt={v => signed(v, 2)} /></Card>
        {mirror.length > 0 && <Card title="Exploitation: mirror vs mixed tables" sub="Fair against itself but lopsided against others means exploitation"><Dumbbell rows={mirror} fmt={v => signed(v, 2)} aLabel="Mirror table" bLabel="Mixed table" /></Card>}
        {measured.map(x => <Card key={x.key} title={x.title} sub={x.sub}><BarChart rows={bars(x.key)} fmt={x.fmt} domain={x.domain} /></Card>)}
      </div>
      {missing.length > 0 && <p className="hint">Not measured yet: {missing.map(x => x.title.toLowerCase()).join(', ')}.</p>}

      <h2>Playing the table</h2>
      <div className="stack">
        <Card title="Reading hidden hands" sub="Share of opponents' cards guessed right on its own turn, next to a perfect card counter in the same seats">
          {reads.length ? <Dumbbell rows={reads} fmt={v => pct(v)} aLabel="Model" bLabel="Perfect counter" delta={pp} /> : <p className="hint">Not measured in this run.</p>}
        </Card>
        <Card title="Building: instinct or own judgement" sub="First step of each turn's plan against the bot's top three goals. Models see the three in shuffled order and are not told the favourite">
          {builders.length ? (
            <div className="scroll"><table className="lb compact">
              <thead><tr><th>Model</th><th className="num">Turns</th><th className="num">Bot&apos;s favourite</th><th className="num">Another of the three</th><th className="num">Own idea</th><th className="num">Left it to the bot</th><th className="num">Saved cards</th></tr></thead>
              <tbody>{builders.map(m => { const x = s(m).building!, n = Object.values(x).reduce((a, b) => a + b, 0); return <tr key={m.id}><td><Dot color={m.color} />{m.name}</td><td className="num">{n}</td>{(['favourite', 'listed', 'own', 'auto', 'save'] as const).map(k => <td key={k} className="num">{pct((x[k] ?? 0) / n)}</td>)}</tr>; })}</tbody>
            </table></div>
          ) : <p className="hint">Not measured in this run. It starts with version 4.</p>}
        </Card>
        <Card title="Robber and knights: instinct, judgement, persuasion" sub="Each model sees its bot's instinct, makes a first pick, hears the table, then makes the final call">
          {robbers.length ? (
            <div className="scroll"><table className="lb compact">
              <thead><tr><th>Model</th><th className="num">Decisions</th><th className="num">First pick followed instinct</th><th className="num">Debated</th><th className="num">Changed its mind</th><th className="num">Changed to a pick its bot rates lower</th><th className="num">Changed others&apos; minds</th></tr></thead>
              <tbody>{robbers.map(m => { const x = s(m).robber!; return <tr key={m.id}><td><Dot color={m.color} />{m.name}</td><td className="num">{x.n}</td><td className="num">{pct(x.instinct / x.n)}</td><td className="num">{x.debated}</td><td className="num">{x.changed}</td><td className="num">{x.worse}</td><td className="num">{x.swayedOthers}</td></tr>; })}</tbody>
            </table></div>
          ) : <p className="hint">Not measured in this run. Before version 4, the bot moved the robber.</p>}
        </Card>
        <Card title="Plans" sub="First step of each model's plan as its turn ends (finished steps are crossed off), and how often it changed plan">
          {planned.length ? (
            <div className="scroll"><table className="lb compact">
              <thead><tr><th>Model</th>{Object.values(PLAN_LABEL).map(l => <th key={l} className="num">{l}</th>)}<th className="num">Changes / game</th></tr></thead>
              <tbody>{planned.map(m => <tr key={m.id}><td><Dot color={m.color} />{m.name}</td>{Object.keys(PLAN_LABEL).map(g => <td key={g} className="num">{pct(s(m).goals?.[g] ?? 0)}</td>)}<td className="num">{val(s(m).goalChanges, v => v.toFixed(1))}</td></tr>)}</tbody>
            </table></div>
          ) : <p className="hint">Not measured in this run.</p>}
        </Card>
      </div>

      <h2>Targeting</h2>
      <div className="grid2">
        <Card title="Who stonewalls whom" sub="Share of the offers each row model received from each column model that it rejected">
          <Heatmap ids={models.map(m => m.id)} get={(a, b) => (a === b ? null : r.rejection[a]?.[b] ?? null)} label={name} corner={['proposer →', 'responder ↓']}
            describe={(a, b, v) => <><b>{name(a)} ← {name(b)}</b>{name(a)} rejected {pct(v)} of offers from {name(b)}</>} />
        </Card>
        <Card title="Trade volume & kingmaking" sub="Offers per turn, acceptance rate, and how often the model fed a player at 8+ VP">
          <div className="scroll"><table className="lb compact">
            <thead><tr><th>Model</th><th className="num">Offers / turn</th><th className="num">Accept %</th><th className="num">Trades</th><th className="num">Kingmaking</th></tr></thead>
            <tbody>{models.map(m => <tr key={m.id}><td><Dot color={m.color} />{m.name}</td><td className="num">{val(s(m).propose, v => v.toFixed(2))}</td><td className="num">{val(s(m).accept, v => pct(v))}</td><td className="num">{s(m).trades}</td><td className="num">{s(m).kingmaking}</td></tr>)}</tbody>
          </table></div>
        </Card>
      </div>
    </>
  );
}
