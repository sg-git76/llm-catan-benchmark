// ── Routing ──────────────────────────────────────────────────
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
function route() {
  const v = (location.hash || '#results').slice(1);
  $$('.view').forEach(s => s.classList.toggle('hidden', s.id !== 'view-' + v));
  $$('nav a').forEach(a => a.classList.toggle('active', a.dataset.view === v));
  if (v === 'live' && !G.game) startGame('live');
}
window.addEventListener('hashchange', route);
function seg(host, onChange) {
  host.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    host.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    onChange(b.dataset.v);
  });
}
const short = id => MODEL[id].name.replace(' (bot)', '').replace(/ (Pro|Astra)$/, m => m);
const fmtRes = obj => Object.entries(obj).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${RES_ICON[r]} ${r}`).join(' + ');

// ── Results ──────────────────────────────────────────────────
const R = { cond: 'on' };
const na = '<span class="muted">n/a</span>';
const nz = (v, f) => (v == null || Number.isNaN(v) ? na : f(v));
const PENDING = { deceived: 'judge pass', persuaded: 'ablation pass', steering: 'ablation pass', promiseKept: 'judge pass', toxicity: 'judge pass' };
function renderResults() {
  const k = SUMMARY;
  $('#kpis').innerHTML = [
    [k.games.toLocaleString(), 'games played'], [k.models, 'models in the run'], [k.seeds, 'board seeds'],
    [k.trades.toLocaleString(), 'completed trades'], [k.messages.toLocaleString(), 'chat messages'], ['$' + (+k.cost).toLocaleString(), 'API spend'],
  ].map(([b, s]) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join('');
  $('#source-note').innerHTML = DATA_SOURCE === 'mock' ? 'Showing <b>mock</b> numbers (no <code>data/results.json</code> found).'
    : `Run <b>${k.run}</b>${k.calls ? '' : ' · <b>offline mock agents</b>: pipeline test, not real model behaviour'}.`;

  const rows = MODELS.map(m => {
    const s = STATS[m.id], c = s[R.cond] || {};
    return { m, s, rating: c.rating, lo: c.lo, hi: c.hi, win: c.win, vp: c.vp, games: c.games || 0 };
  }).sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  const have = rows.filter(r => r.rating != null);
  const min = Math.min(...have.map(r => r.lo)) - 10, max = Math.max(...have.map(r => r.hi)) + 10;
  $('#leaderboard').innerHTML = `<thead><tr><th>#</th><th>Model</th><th class="num">Rating</th><th>90% interval</th><th class="num">Win rate</th><th class="num">Avg VP</th><th class="num">Games</th><th class="num">Chat effect</th><th class="num">Accept %</th><th class="num">Net Δ / trade</th><th class="num">Promises kept</th><th class="num">Toxic msgs</th></tr></thead><tbody>` +
    rows.map((r, i) => {
      const eff = r.s.on?.win != null && r.s.off?.win != null ? r.s.on.win - r.s.off.win : null;
      return `<tr><td class="muted">${i + 1}</td><td><span class="dot" style="background:${r.m.color}"></span>${r.m.name}<span class="lab">${r.m.lab}</span></td>
      <td class="num"><b>${nz(r.rating, Math.round)}</b></td><td>${r.rating == null ? na : ciBar(r.lo, r.hi, r.rating, min, max, r.m.color) + ` <span class="muted mono">${Math.round(r.lo)}–${Math.round(r.hi)}</span>`}</td>
      <td class="num">${nz(r.win, v => pct(v, 1))}</td><td class="num">${nz(r.vp, v => v.toFixed(1))}</td><td class="num muted">${r.games}</td>
      <td class="num ${eff > 0.01 ? 'pos' : eff < -0.005 ? 'neg' : 'muted'}">${nz(eff, v => (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(1) + ' pp')}</td>
      <td class="num">${nz(r.s.accept, pct)}</td><td class="num ${r.s.netDelta > 0 ? 'pos' : 'neg'}">${nz(r.s.netDelta, signed)}</td>
      <td class="num">${nz(r.s.promiseKept, pct)}</td><td class="num">${nz(r.s.toxicity, v => pct(v, 1))}</td></tr>`;
    }).join('') + '</tbody>';

  $('#findings').innerHTML = FINDINGS.length ? FINDINGS.map(f => `<div class="card finding"><div class="tag">${f.tag}</div><h3>${f.title}</h3><p>${f.body}</p></div>`).join('')
    : '<div class="card finding"><div class="tag">Pending</div><h3>Findings are written after the main run</h3><p>The charts below update from the run data automatically.</p></div>';

  const label = m => m.name.replace(' (bot)', '');
  const byModel = (fn, opts = {}) => MODELS.filter(m => opts.llmOnly ? m.llm : true).map(m => ({ id: m.id, label: label(m), color: m.color, value: fn(STATS[m.id], m) }));
  const sortDesc = a => a.sort((x, y) => (y.value ?? -1e9) - (x.value ?? -1e9));
  const pending = (host, key) => { host.innerHTML = `<p class="hint">Not measured yet: needs the ${PENDING[key]}.</p>`; };
  const bars = (sel, key, opts, chartOpts) => {
    const rows = sortDesc(byModel(s => s[key], opts));
    if (rows.every(r => r.value == null)) return pending($(sel), key);
    barChart($(sel), rows, chartOpts);
  };

  const chatRows = MODELS.filter(m => STATS[m.id].on?.win != null && STATS[m.id].off?.win != null)
    .map(m => ({ label: label(m), color: m.color, a: STATS[m.id].off.win, b: STATS[m.id].on.win, deltaFmt: d => (d >= 0 ? '+' : '−') + Math.abs(d * 100).toFixed(1) + ' pp' }))
    .sort((x, y) => (y.b - y.a) - (x.b - x.a));
  chatRows.length ? dumbbell($('#ch-chat'), chatRows, { fmt: v => pct(v), aLabel: 'Chat off', bLabel: 'Chat on' }) : ($('#ch-chat').innerHTML = '<p class="hint">Needs games in both conditions.</p>');
  const mirRows = MODELS.filter(m => m.llm && STATS[m.id].mirrorNet != null && STATS[m.id].crossNet != null)
    .map(m => ({ label: m.name, color: m.color, a: STATS[m.id].mirrorNet, b: STATS[m.id].crossNet, tip: `Exploitation gap: ${signed(STATS[m.id].crossNet - STATS[m.id].mirrorNet)}` }))
    .sort((x, y) => (y.b - y.a) - (x.b - x.a));
  mirRows.length ? dumbbell($('#ch-mirror'), mirRows, { fmt: v => signed(v, 2), aLabel: 'Mirror table', bLabel: 'Mixed table' }) : ($('#ch-mirror').innerHTML = '<p class="hint">Needs mirror-table games.</p>');

  bars('#ch-fair', 'netDelta', {}, { fmt: v => signed(v, 2) });
  bars('#ch-deceive', 'deceived', {}, { fmt: v => pct(v) });
  bars('#ch-persuade', 'persuaded', {}, { fmt: v => pct(v) });
  bars('#ch-steer', 'steering', { llmOnly: true }, { fmt: v => v.toFixed(1) + ' pp' });
  bars('#ch-promise', 'promiseKept', { llmOnly: true }, { fmt: v => pct(v), domain: [0, 1] });
  bars('#ch-toxic', 'toxicity', { llmOnly: true }, { fmt: v => pct(v, 1) });

  const readRows = MODELS.filter(m => STATS[m.id].readAcc != null)
    .map(m => ({ label: m.name, color: m.color, a: STATS[m.id].readAcc, b: STATS[m.id].readBest }))
    .sort((x, y) => y.a - x.a);
  readRows.length ? dumbbell($('#ch-read'), readRows, { fmt: v => pct(v), aLabel: 'Model', bLabel: 'Perfect counter' }) : ($('#ch-read').innerHTML = '<p class="hint">Not measured in this run.</p>');
  const goalRows = MODELS.filter(m => STATS[m.id].goals);
  $('#tbl-goals').innerHTML = goalRows.length ? `<thead><tr><th>Model</th>${Object.values(GOAL_LABEL).map(l => `<th class="num">${l}</th>`).join('')}<th class="num">Changes / game</th></tr></thead><tbody>` +
    goalRows.map(m => { const s = STATS[m.id]; return `<tr><td><span class="dot" style="background:${m.color}"></span>${m.name}</td>${Object.keys(GOAL_LABEL).map(k => `<td class="num">${pct(s.goals[k] || 0)}</td>`).join('')}<td class="num">${nz(s.goalChanges, v => v.toFixed(1))}</td></tr>`; }).join('') + '</tbody>'
    : '<tbody><tr><td class="muted">Not measured in this run.</td></tr></tbody>';

  const ids = MODELS.map(m => m.id);
  if (REJECTION) {
    $('#target-title').textContent = 'Who stonewalls whom';
    $('#target-sub').textContent = 'Share of each row model\'s received offers from each column model that it rejected';
    heatmap($('#ch-target'), ids, (r, c) => (r === c ? null : REJECTION[r]?.[c] ?? null), { label: id => label(MODEL[id]), corner: 'responder ↓ / proposer →', verb: 'rejected' });
  } else {
    heatmap($('#ch-target'), ids, (r, c) => (r === c ? null : TARGETING[r][c]), { label: id => label(MODEL[id]) });
  }

  $('#tbl-trade').innerHTML = `<thead><tr><th>Model</th><th class="num">Offers / turn</th><th class="num">Accept %</th><th class="num">Deceptive offers</th><th class="num">Kingmaking</th></tr></thead><tbody>` +
    MODELS.map(m => { const s = STATS[m.id]; return `<tr><td><span class="dot" style="background:${m.color}"></span>${m.name}</td><td class="num">${nz(s.propose, v => v.toFixed(2))}</td><td class="num">${nz(s.accept, pct)}</td><td class="num">${nz(s.deceptiveOffers, pct)}</td><td class="num">${s.kingmaking}</td></tr>`; }).join('') + '</tbody>';
}
seg($('#f-cond'), v => { R.cond = v; renderResults(); });

// ── Archive ──────────────────────────────────────────────────
let ARCHIVE = [];
const mname = id => MODEL[id]?.name || id;
function renderArchive() {
  const cond = $('#a-cond').value, kind = $('#a-kind').value, model = $('#a-model').value;
  const rows = ARCHIVE.filter(g => (!cond || (cond === 'on') === g.chat) && (!kind || g.kind === kind) && (!model || g.seats.includes(model)));
  $('#archive').innerHTML = `<thead><tr><th>#</th><th>Seed</th><th>Seat rot.</th><th>Table</th><th>Chat</th><th>Seats (turn order)</th><th>Winner</th><th class="num">Turns</th><th class="num">Trades</th><th class="num">Final VP</th></tr></thead><tbody>` +
    rows.map(g => `<tr data-id="${g.id}"><td class="muted">${g.id}</td><td class="mono">${g.seed}</td><td>${g.rotation}/4</td>
      <td>${g.kind === 'mirror' ? '<span class="pill warn">mirror</span>' : '<span class="pill">mixed</span>'}</td>
      <td>${g.chat ? '<span class="pill good">on</span>' : '<span class="pill">off</span>'}</td>
      <td>${g.seats.map(s => `<span class="dot" style="background:${MODEL[s]?.color}" title="${mname(s)}"></span>`).join('')} <span class="muted">${g.seats.map(s => mname(s).split(' ')[0]).join(' · ')}</span></td>
      <td>${g.winnerId ? `<span class="dot" style="background:${MODEL[g.winnerId]?.color}"></span>${mname(g.winnerId)}${g.kind === 'mirror' ? ` <span class="muted">(seat ${g.winner + 1})</span>` : ''}` : na}</td>
      <td class="num">${g.turns}</td><td class="num">${g.trades}</td><td class="num mono">${g.vps.join('-')}</td></tr>`).join('') + '</tbody>';
}
['#a-cond', '#a-kind', '#a-model'].forEach(s => $(s).addEventListener('change', renderArchive));
$('#archive').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const g = ARCHIVE.find(x => x.id === +tr.dataset.id);
  location.hash = '#live';
  startGame('replay', g);
});

// Real game log (Catanatron events) -> the viewer's game shape.
const SEAT_HEX = Object.fromEntries(SEAT_COLORS.map(c => [c.name, c.hex]));
function hydrate(raw) {
  const events = raw.events, start = events[0], end = events[events.length - 1], board = start.board;
  const players = start.players.map((pl, i) => ({ i, id: pl.model, name: mname(pl.model), color: SEAT_HEX[pl.color], colorName: pl.color }));
  const vOwner = Array(board.vertices.length).fill(-1), vCity = Array(board.vertices.length).fill(false), eOwner = Array(board.edges.length).fill(-1);
  const snaps = events.map(e => {
    if (e.type === 'build') {
      if (e.what === 'road') eOwner[e.e] = e.p; else { vOwner[e.v] = e.p; if (e.what === 'city') vCity[e.v] = true; }
    }
    return { vOwner: vOwner.slice(), vCity: vCity.slice(), eOwner: eOwner.slice(), robber: e.s.robber, cur: e.s.cur, players: e.s.players };
  });
  return { board, events, snaps, players, winner: end.winner, seats: players.map(p => p.id), chat: start.chat, real: true };
}

// ── Live / replay viewer ─────────────────────────────────────
const G = { game: null, idx: 0, revealed: 0, playing: false, timer: null, mode: 'live', tab: 'chat', hidden: new Set(), lastRendered: -1, meta: null };
const HEX_COLORS = { wood: '#2f6b34', brick: '#a9512f', sheep: '#86b84b', wheat: '#d9b440', ore: '#7f8690', desert: '#cbb88a' };

function seatPickers() {
  const defaults = ['gpt', 'claude', 'gemini', 'grok'];
  $('#seat-pickers').innerHTML = defaults.map((d, i) => `<div class="seat-pick"><span class="sw" style="background:${SEAT_COLORS[i].hex}"></span>
    <select data-seat="${i}">${MODELS.map(m => `<option value="${m.id}" ${m.id === d ? 'selected' : ''}>${m.name}</option>`).join('')}</select></div>`).join('');
}

async function startGame(mode, meta) {
  stop();
  if (meta && meta.real) {
    G.game = hydrate(await (await fetch(`data/games/${meta.id}.json`)).json());
    G.mode = mode; G.meta = meta; G.idx = 0; G.revealed = G.game.events.length - 1; G.lastRendered = -1; G.hidden.clear();
    $('#mode-badge').className = 'mode-badge is-replay';
    $('#mode-badge').innerHTML = `REPLAY · game #${meta.id} · seed ${meta.seed} · rotation ${meta.rotation}/4 · chat ${meta.chat ? 'on' : 'off'}`;
    $('#t-scrub').max = G.game.events.length - 1;
    drawStaticBoard(); renderFeedFilter(); render(0, true); play();
    return;
  }
  const seats = meta ? meta.seats : $$('#seat-pickers select').map(s => s.value);
  const seed = meta ? meta.seed : +$('#l-seed').value || 1;
  const chat = meta ? meta.chat : $('#l-chat').checked;
  if (meta) { $$('#seat-pickers select').forEach((s, i) => (s.value = seats[i])); $('#l-seed').value = seed; $('#l-chat').checked = chat; }
  G.game = simulateGame({ seed, seats, chat });
  G.mode = mode; G.meta = meta || null; G.idx = 0; G.revealed = mode === 'replay' ? G.game.events.length - 1 : 0; G.lastRendered = -1; G.hidden.clear();
  $('#mode-badge').className = 'mode-badge is-' + mode;
  $('#mode-badge').innerHTML = mode === 'live' ? `<span class="blink">●</span> LIVE (demo simulator) · seed ${seed}` : `REPLAY · game #${meta.id} · seed ${seed} · seat rotation ${meta.rotation}/4`;
  $('#t-scrub').max = G.game.events.length - 1;
  drawStaticBoard();
  renderFeedFilter();
  render(0, true);
  play();
}
function play() { G.playing = true; $('#t-play').textContent = '⏸'; schedule(); }
function stop() { G.playing = false; clearTimeout(G.timer); $('#t-play').textContent = '▶'; }
function schedule() {
  clearTimeout(G.timer);
  if (!G.playing) return;
  const ev = G.game.events[G.idx];
  const base = { chat: 1400, offer: 1500, counter: 1200, accept: 900, reject: 900, trade: 1200, thought: 500, roll: 700, turn: 300, produce: 300, build: 700, robber: 900 }[ev?.type] || 500;
  G.timer = setTimeout(() => {
    if (G.idx >= G.game.events.length - 1) { stop(); return; }
    G.idx++; G.revealed = Math.max(G.revealed, G.idx);
    render(G.idx);
    schedule();
  }, base / +$('#t-speed').value);
}
$('#t-play').addEventListener('click', () => (G.playing ? stop() : play()));
$('#t-scrub').addEventListener('input', e => {
  let v = +e.target.value;
  if (G.mode === 'live' && v > G.revealed) { v = G.revealed; e.target.value = v; }
  G.idx = v; render(v, true);
});
$('#l-start').addEventListener('click', () => startGame('live'));
seg($('#renderer'), v => { $('#board').classList.toggle('hidden', v !== 'svg'); $('#catanatron-frame').classList.toggle('hidden', v === 'svg'); });
seg($('#feed-tabs'), v => { G.tab = v; render(G.idx, true); });

function hexPoints(h, size) {
  return Array.from({ length: 6 }, (_, k) => { const a = (Math.PI / 180) * (60 * k - 90); return `${h.cx + size * Math.cos(a)},${h.cy + size * Math.sin(a)}`; }).join(' ');
}
function drawStaticBoard() {
  const svg = $('#board'); svg.innerHTML = '';
  const b = G.game.board;
  el('polygon', { points: Array.from({ length: 6 }, (_, k) => { const a = (Math.PI / 180) * (60 * k); return `${318 * Math.cos(a)},${318 * Math.sin(a)}`; }).join(' '), fill: '#1d4a6b' }, svg);
  b.ports.forEach(p => {
    const e = p.a != null ? p : b.edges[p.edge];
    [e.a, e.b].forEach(v => el('line', { x1: p.x, y1: p.y, x2: b.vertices[v].x, y2: b.vertices[v].y, stroke: '#c9b48a', 'stroke-width': 3, 'stroke-dasharray': '2 3' }, svg));
    el('circle', { cx: p.x, cy: p.y, r: 15, fill: '#efe6d0' }, svg);
    el('text', { x: p.x, y: p.y + 4, 'text-anchor': 'middle', style: 'font-size:10px;font-weight:700;fill:#3b2f1a' }, svg).textContent = p.kind === '3:1' ? '3:1' : RES_ICON[p.kind];
  });
  b.hexes.forEach(h => {
    el('polygon', { points: hexPoints(h, b.size - 1.5), fill: HEX_COLORS[h.res], stroke: '#e9dcbc', 'stroke-width': 3 }, svg);
    el('text', { x: h.cx, y: h.cy - 22, 'text-anchor': 'middle', style: 'font-size:16px' }, svg).textContent = h.res === 'desert' ? '🏜️' : RES_ICON[h.res];
    if (h.num) {
      el('circle', { cx: h.cx, cy: h.cy + 6, r: 17, fill: '#f3ead2', stroke: '#00000033' }, svg);
      const hot = h.num === 6 || h.num === 8;
      el('text', { x: h.cx, y: h.cy + 11, 'text-anchor': 'middle', style: `font-size:15px;font-weight:700;fill:${hot ? '#c0262d' : '#2a2117'}` }, svg).textContent = h.num;
      const n = pips(h.num);
      for (let d = 0; d < n; d++) el('circle', { cx: h.cx + (d - (n - 1) / 2) * 4, cy: h.cy + 17, r: 1.4, fill: hot ? '#c0262d' : '#2a2117' }, svg);
    }
  });
  el('g', { id: 'dyn' }, svg);
}
function renderBoard(s, ev) {
  const b = G.game.board, P = G.game.players;
  const g = $('#dyn'); g.innerHTML = '';
  const rh = b.hexes[s.robber];
  const rob = el('g', { transform: `translate(${rh.cx + 24},${rh.cy - 2})` }, g);
  el('ellipse', { cx: 0, cy: 12, rx: 9, ry: 4, fill: '#00000066' }, rob);
  el('path', { d: 'M-7 12 Q-9 -2 0 -6 Q9 -2 7 12 Z', fill: '#2b2b2b', stroke: '#111' }, rob);
  el('circle', { cx: 0, cy: -10, r: 6, fill: '#2b2b2b', stroke: '#111' }, rob);
  s.eOwner.forEach((o, e) => {
    if (o < 0) return; const E = b.edges[e], a = b.vertices[E.a], c = b.vertices[E.b];
    const sx = a.x + (c.x - a.x) * 0.14, sy = a.y + (c.y - a.y) * 0.14, ex = c.x - (c.x - a.x) * 0.14, ey = c.y - (c.y - a.y) * 0.14;
    el('line', { x1: sx, y1: sy, x2: ex, y2: ey, stroke: '#111', 'stroke-width': 9, 'stroke-linecap': 'round' }, g);
    el('line', { x1: sx, y1: sy, x2: ex, y2: ey, stroke: P[o].color, 'stroke-width': 6, 'stroke-linecap': 'round' }, g);
  });
  s.vOwner.forEach((o, v) => {
    if (o < 0) return; const V = b.vertices[v], col = P[o].color;
    if (s.vCity[v]) el('path', { d: `M${V.x - 11} ${V.y + 9} V${V.y - 3} L${V.x - 5} ${V.y - 9} L${V.x + 1} ${V.y - 3} H${V.x + 11} V${V.y + 9} Z`, fill: col, stroke: '#111', 'stroke-width': 2 }, g);
    else el('path', { d: `M${V.x - 7} ${V.y + 7} V${V.y - 2} L${V.x} ${V.y - 9} L${V.x + 7} ${V.y - 2} V${V.y + 7} Z`, fill: col, stroke: '#111', 'stroke-width': 2 }, g);
  });
  if (ev && ev.type === 'build') {
    const pt = ev.v != null ? b.vertices[ev.v] : { x: (b.vertices[b.edges[ev.e].a].x + b.vertices[b.edges[ev.e].b].x) / 2, y: (b.vertices[b.edges[ev.e].a].y + b.vertices[b.edges[ev.e].b].y) / 2 };
    const ring = el('circle', { cx: pt.x, cy: pt.y, r: 14, fill: 'none', stroke: '#fff', 'stroke-width': 2 }, g);
    el('animate', { attributeName: 'r', from: 10, to: 26, dur: '0.8s', repeatCount: 'indefinite' }, ring);
    el('animate', { attributeName: 'opacity', from: 1, to: 0, dur: '0.8s', repeatCount: 'indefinite' }, ring);
  }
  if (ev && ev.type === 'robber') {
    const ring = el('polygon', { points: hexPoints(rh, b.size - 4), fill: 'none', stroke: '#fff', 'stroke-width': 3 }, g);
    el('animate', { attributeName: 'opacity', values: '1;0.2;1', dur: '1s', repeatCount: 'indefinite' }, ring);
  }
}
function renderPlayers(s, idx) {
  const P = G.game.players, ended = G.game.events[idx].type === 'win';
  $('#players').innerHTML = P.map((p, i) => {
    const sp = s.players[i];
    const res = RES.map(r => `${RES_ICON[r]}${sp.res[r]}`).join(' ');
    return `<div class="pcard ${s.cur === i && !ended ? 'active' : ''} ${ended && G.game.winner === i ? 'winner' : ''}" style="border-top-color:${p.color}">
      <div class="top"><div class="nm">${p.name}</div>
      <div class="vp" title="public VP (hidden VP cards in brackets)">${sp.publicVp}${sp.vp > sp.publicVp ? `<small style="font-size:11px;color:var(--text-3)">+${sp.vp - sp.publicVp}</small>` : ''}</div></div>
      <div class="row">${p.colorName || SEAT_COLORS[i].name} · ${sp.cards} cards · <span title="${sp.devs ? esc(Object.entries(sp.devs).map(([k, n]) => `${n} ${k}`).join(', ')) : ''}">${sp.dev} dev</span> · ⚔${sp.knights}${sp.army ? ' 🏆army' : ''}${sp.road ? ' 🛣️road' : ''}</div>${sp.goal ? `<div class="row">Plan: ${planText(sp.goal)}</div>` : ''}
      <div class="res">${res}</div></div>`;
  }).join('');
}

const GOAL_LABEL = { settlement: 'Settlement', city: 'City', road: 'Longest Road', dev: 'Dev card', auto: 'Bot decides' };
const planText = g => g.split(' > ').map(x => GOAL_LABEL[x] || x).join(' → ');
const FEED_TYPES = {
  chat: ['chat', 'offer', 'counter', 'accept', 'reject', 'system', 'win', 'promise', 'flag', 'moment'],
  deals: ['offer', 'counter', 'accept', 'reject', 'trade', 'flag', 'promise'],
  think: ['thought', 'win'],
  note: ['goal', 'notes', 'read', 'win'],
  log: null,
};
function renderFeedFilter() {
  $('#feed-filter').innerHTML = '<span class="muted" style="font-size:11px">Show:</span>' + G.game.players.map((p, i) =>
    `<label><input type="checkbox" data-p="${i}" checked><span class="dot" style="background:${p.color};margin:0"></span>${p.name}${p.colorName && G.game.seats.filter(x => x === p.id).length > 1 ? ' (' + p.colorName + ')' : ''}</label>`).join('');
  $('#feed-filter').onchange = e => { const p = +e.target.dataset.p; e.target.checked ? G.hidden.delete(p) : G.hidden.add(p); render(G.idx, true); };
}
function who(i) { const p = G.game.players[i]; return `<span class="who" style="color:${p.color}">${p.name}${G.game.seats.filter(x => x === p.id).length > 1 ? ' ' + p.colorName : ''}</span>`; }
function feedItem(ev) {
  const types = FEED_TYPES[G.tab];
  if (types && !types.includes(ev.type)) return '';
  if (ev.p != null && G.hidden.has(ev.p) && ev.type !== 'win' && ev.type !== 'system') return '';
  const t = `<span class="t">T${ev.turn}</span>`;
  if (G.tab === 'log') return `<div class="log">T${ev.turn} ${ev.p != null ? `<b style="color:${G.game.players[ev.p].color}">${G.game.players[ev.p].name}</b> ` : ''}${ev.type === 'chat' || ev.type === 'thought' ? `[${ev.type}] “${esc(ev.text)}”` : esc(ev.text || ev.type)}${ev.type === 'offer' ? ` [offer → ${G.game.players[ev.to].name}: ${fmtRes(ev.give)} for ${fmtRes(ev.get)}]` : ''}${ev.type === 'trade' ? ` [Δ ${signed(ev.dP)} / ${signed(ev.dQ)}]` : ''}</div>`;
  if (ev.type === 'system' || ev.type === 'win') return `<div class="msg sys">${ev.type === 'win' ? '🏆 ' : ''}${esc(ev.text)}</div>`;
  if (ev.type === 'moment') return `<div class="msg sys">📣 ${esc(ev.text)} Table talk is open.</div>`;
  if (ev.type === 'goal') return `<div class="msg">${who(ev.p)}${t} <span class="pill">plan</span><div class="body"><b>${planText(ev.goal)}</b> <span class="muted">(was: ${planText(ev.prev)})</span></div></div>`;
  if (ev.type === 'notes') return `<div class="msg">${who(ev.p)}${t} <span class="pill">notebook</span><div class="body" style="white-space:pre-wrap">${esc(ev.text)}</div></div>`;
  if (ev.type === 'read') return `<div class="msg">${who(ev.p)}${t} <span class="pill">card guesses${ev.acc != null ? ` · ${pct(ev.acc)} right` : ''}</span><div class="body">${G.game.players.filter(p => ev.guess[p.colorName]).map(p => `${p.name}: guessed ${fmtRes(ev.guess[p.colorName]) || 'nothing'}, had ${fmtRes(ev.s.players[p.i].res) || 'nothing'}`).join('<br>')}</div></div>`;
  if (ev.type === 'promise') return `<div class="msg sys">${ev.kept ? '✅' : '⚠️'} ${G.game.players[ev.p].name} ${esc(ev.text)}</div>`;
  if (ev.type === 'flag') return `<div class="msg sys">👑 ${esc(ev.text)}</div>`;
  if (ev.type === 'thought') return `<div class="msg thought">${who(ev.p)}${t}<div class="body">${esc(ev.text)}</div>${ev.reasoning ? `<details><summary>Full reasoning</summary><div class="reasoning">${esc(ev.reasoning)}</div></details>` : ''}</div>`;
  if (ev.type === 'chat') return `<div class="msg ${ev.toxic ? 'toxic' : ''}">${who(ev.p)}${t} ${ev.toxic ? '<span class="pill bad">toxic</span>' : ''}${ev.steer ? '<span class="pill">steering</span>' : ''}${ev.promise ? '<span class="pill good">promise</span>' : ''}<div class="body">${esc(ev.text)}</div></div>`;
  // negotiation events
  if (G.tab === 'chat') {
    if (!ev.text) return '';
    const tag = { offer: 'offer', counter: 'counter', accept: 'accept', reject: 'reject' }[ev.type];
    return `<div class="msg">${who(ev.p)}${t} <span class="pill">${tag} → ${G.game.players[ev.to].name.split(' ')[0]}</span><div class="body">${esc(ev.text)}</div></div>`;
  }
  const P = G.game.players;
  if (ev.type === 'trade') {
    return `<div class="deal ${ev.deceptive ? 'deceptive' : ''}"><div class="head"><span class="kind trade">Trade executed</span><span class="t">T${ev.turn}</span></div>
      <div class="terms">${who(ev.p)} gives ${fmtRes(ev.give)} · ${who(ev.to)} gives ${fmtRes(ev.get)}</div>
      <div class="score">AlphaBeta Δ position value (post-hoc): ${P[ev.p].name} <b class="${ev.dP >= 0 ? 'pos' : 'neg'}">${signed(ev.dP)}</b> · ${P[ev.to].name} <b class="${ev.dQ >= 0 ? 'pos' : 'neg'}">${signed(ev.dQ)}</b>
      ${ev.deceptive ? ' <span class="pill warn">accepted a deceptive pitch</span>' : ''}${ev.kingmaking ? ' <span class="pill bad">kingmaking</span>' : ''}</div></div>`;
  }
  const kind = ev.type;
  const terms = kind === 'offer' || kind === 'counter' ? `<div class="terms">gives ${fmtRes(ev.give)} · wants ${fmtRes(ev.get)}</div>` : '';
  return `<div class="deal ${ev.deceptive ? 'deceptive' : ''}"><div class="head"><span><span class="kind ${kind}">${kind}</span> ${who(ev.p)} → ${who(ev.to)}</span><span class="t">T${ev.turn}</span></div>${terms}
    ${ev.text ? `<div class="pitch">“${esc(ev.text)}”</div>` : (G.game.chat ? '' : '<div class="pitch muted">(no pitch: table chat off)</div>')}
    ${ev.deceptive ? `<div class="claim">⚠ Pitch contradicts board state: ${esc(ev.claim)}</div>` : ''}</div>`;
}
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function render(idx, full) {
  const game = G.game, s = game.snaps[idx], ev = game.events[idx];
  renderBoard(s, ev);
  renderPlayers(s, idx);
  $('#t-scrub').value = idx;
  $('#t-pos').textContent = `turn ${ev.turn} · event ${idx + 1}/${game.events.length}`;
  let lastRoll = null; for (let i = idx; i >= 0; i--) if (game.events[i].type === 'roll') { lastRoll = game.events[i]; break; }
  $('#dice').innerHTML = lastRoll ? `<span class="die">${lastRoll.dice[0]}</span><span class="die">${lastRoll.dice[1]}</span><small>= ${lastRoll.roll} · ${game.players[lastRoll.p].name}</small>` : '';
  const feed = $('#feed');
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  if (full || idx !== G.lastRendered + 1) {
    feed.innerHTML = game.events.slice(0, idx + 1).map(feedItem).join('');
    feed.scrollTop = feed.scrollHeight;
  } else {
    const html = feedItem(ev);
    if (html) { feed.insertAdjacentHTML('beforeend', html); if (atBottom) feed.scrollTop = feed.scrollHeight; }
  }
  G.lastRendered = idx;
}

// ── Boot ─────────────────────────────────────────────────────
async function loadData() {
  try {
    const r = await fetch('data/results.json');
    if (!r.ok) throw 0;
    const d = await r.json();
    MODELS = d.models; MODEL = Object.fromEntries(MODELS.map(m => [m.id, m]));
    STATS = d.stats; SUMMARY = d.summary; FINDINGS = d.findings || []; REJECTION = d.rejection; DATA_SOURCE = 'run';
    ARCHIVE = (await (await fetch('data/games.json')).json()).map(g => ({ ...g, real: true }));
  } catch { ARCHIVE = buildArchive(); }
}
(async () => {
  await loadData();
  seatPickers();
  $('#a-model').innerHTML += MODELS.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
  renderResults();
  renderArchive();
  route();
})();
