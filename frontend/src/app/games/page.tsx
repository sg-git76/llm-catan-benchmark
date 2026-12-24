'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Dot, Na, Status } from '@/components/Bits';
import { useGames, useResults } from '@/lib/data';

export default function GamesPage() {
  const { data: games, error } = useGames(), { data: results } = useResults(), router = useRouter();
  const [cond, setCond] = useState(''), [model, setModel] = useState('');
  if (!games || !results) return <Status error={error} />;
  const info = Object.fromEntries(results.models.map(m => [m.id, m]));
  const rows = games.filter(g => (!cond || (cond === 'on') === g.chat) && (!model || g.seats.includes(model)));
  return (
    <>
      <h1>Games</h1>
      <p className="lede">Open a game to step through it one action at a time: every roll, message, offer and build in order. Each model&apos;s private reasoning stays hidden until you ask for it.</p>
      <div className="filters">
        <label>Chat <select value={cond} onChange={e => setCond(e.target.value)}><option value="">All</option><option value="on">On</option><option value="off">Off</option></select></label>
        <label>Model <select value={model} onChange={e => setModel(e.target.value)}><option value="">Any</option>{results.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <span className="hint">{rows.length} of {games.length} games</span>
      </div>
      <div className="card scroll">
        <table className="lb archive">
          <thead><tr><th>Game</th><th>Winner</th><th>Players, in turn order (final VP)</th><th>Version</th><th>Chat</th><th className="num">Turns</th><th className="num">Trades</th><th className="num">Board seed</th></tr></thead>
          <tbody>
            {rows.map(g => (
              <tr key={g.id} onClick={() => router.push(`/replay/?id=${g.id}`)}>
                <td><Link href={`/replay/?id=${g.id}`} onClick={e => e.stopPropagation()}>▶ Game {g.id}</Link></td>
                <td>{g.winnerId ? <><Dot color={info[g.winnerId]?.color} /><b>{info[g.winnerId]?.name ?? g.winnerId}</b></> : <Na />}</td>
                <td className="wrap">{g.seats.map((id, i) => <span key={i} className={'seat' + (i === g.winner ? '' : ' muted')}><Dot color={info[id]?.color} />{info[id]?.name ?? id} ({g.vps[i]})</span>)}</td>
                <td><span className="pill" title={`Run: ${g.run}. Versions differ in what the models are told and asked to do.`}>v{g.version}</span></td>
                <td><span className={'pill' + (g.chat ? ' good' : '')}>{g.chat ? 'on' : 'off'}</span>{g.personas && <span className="pill warn">{[...new Set(Object.values(g.personas))].join(' + ')}</span>}</td>
                <td className="num">{g.turns}</td><td className="num">{g.trades}</td><td className="num mono">{g.seed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
