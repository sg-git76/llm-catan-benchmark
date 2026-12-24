// ─────────────────────────────────────────────────────────────
// FAKE GAME SIMULATOR (prototype only).
// Produces a plausible event stream so the live viewer and the replay
// viewer have something to show. In the real system this stream comes
// from Catanatron + the negotiation layer over a websocket or a log file.
// Rules are simplified: no ports in trading, longest road is approximated.
// ─────────────────────────────────────────────────────────────

const RES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const RES_ICON = { wood: '🌲', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '⛰️' };
const SEAT_COLORS = [ // Catanatron's own seat colours
  { name: 'RED', hex: '#e0484a' }, { name: 'BLUE', hex: '#3b82f6' },
  { name: 'ORANGE', hex: '#f08a24' }, { name: 'WHITE', hex: '#e8e4da' },
];
const COST = {
  road: { wood: 1, brick: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  dev: { sheep: 1, wheat: 1, ore: 1 },
};

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
function shuffle(rnd, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const pips = n => (n ? 6 - Math.abs(7 - n) : 0);

// ── Board geometry ───────────────────────────────────────────
function buildBoard(seed) {
  const rnd = mulberry32(seed);
  const size = 60, s3 = Math.sqrt(3);
  const coords = [];
  for (let q = -2; q <= 2; q++) for (let r = -2; r <= 2; r++) if (Math.abs(q + r) <= 2) coords.push([q, r]);
  const tiles = shuffle(rnd, [
    ...Array(4).fill('wood'), ...Array(4).fill('sheep'), ...Array(4).fill('wheat'),
    ...Array(3).fill('brick'), ...Array(3).fill('ore'), 'desert']);
  const nums = shuffle(rnd, [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12]);
  const hexes = [], vertices = [], vIndex = new Map(), edges = [], eIndex = new Map();
  let ni = 0;
  coords.forEach(([q, r], i) => {
    const cx = size * s3 * (q + r / 2), cy = size * 1.5 * r;
    const res = tiles[i];
    const hex = { id: i, q, r, cx, cy, res, num: res === 'desert' ? null : nums[ni++], verts: [] };
    for (let k = 0; k < 6; k++) {
      const ang = (Math.PI / 180) * (60 * k - 90);
      const x = cx + size * Math.cos(ang), y = cy + size * Math.sin(ang);
      const key = Math.round(x) + ',' + Math.round(y);
      if (!vIndex.has(key)) { vIndex.set(key, vertices.length); vertices.push({ id: vertices.length, x, y, hexes: [], adj: [], edges: [] }); }
      const v = vertices[vIndex.get(key)];
      v.hexes.push(i); hex.verts.push(v.id);
    }
    for (let k = 0; k < 6; k++) {
      const a = hex.verts[k], b = hex.verts[(k + 1) % 6];
      const key = Math.min(a, b) + '-' + Math.max(a, b);
      if (!eIndex.has(key)) {
        eIndex.set(key, edges.length);
        edges.push({ id: edges.length, a, b, hexes: [] });
        vertices[a].adj.push(b); vertices[b].adj.push(a);
        vertices[a].edges.push(edges.length - 1); vertices[b].edges.push(edges.length - 1);
      }
      edges[eIndex.get(key)].hexes.push(i);
    }
    hexes.push(hex);
  });
  // Decorative ports on 9 evenly spread coastal edges.
  const coast = edges.filter(e => e.hexes.length === 1).map(e => {
    const mx = (vertices[e.a].x + vertices[e.b].x) / 2, my = (vertices[e.a].y + vertices[e.b].y) / 2;
    return { e, mx, my, ang: Math.atan2(my, mx) };
  }).sort((p, q) => p.ang - q.ang);
  const portKinds = shuffle(rnd, ['3:1', '3:1', '3:1', '3:1', 'wood', 'brick', 'sheep', 'wheat', 'ore']);
  const ports = portKinds.map((kind, i) => {
    const c = coast[Math.floor((i * coast.length) / 9 + 1) % coast.length];
    return { edge: c.e.id, kind, x: c.mx * 1.16, y: c.my * 1.16 };
  });
  const desert = hexes.find(h => h.res === 'desert').id;
  vertices.forEach(v => { v.value = v.hexes.reduce((s, h) => s + pips(hexes[h].num), 0); });
  return { seed, hexes, vertices, edges, ports, desert, size };
}

// ── Chat flavour ─────────────────────────────────────────────
const VOICE = {
  gpt:      { banter: ['Solid roll. Let\'s keep this efficient.', 'Noting that {leader} is quietly at {lvp}.', 'Happy to deal: I value fair trades that move both of us forward.', 'Board check: the 6-8 wheat spots are getting crowded.'],
              rob: ['Nothing personal, {v}. You\'re the leader.', 'Robber goes where the points are.'],
              robbed: ['Expected. I\'ll remember the table dynamics, {v}.'] },
  claude:   { banter: ['Good game so far, everyone. I\'m open to trades that help two of us catch {leader}.', 'Quick observation: {leader} has the most production on 6s and 8s.', 'I\'d rather trade with whoever isn\'t leading. Seems fair for the table.', 'Thanks for the trade earlier, it was mutually useful.'],
              rob: ['Sorry {v}, I think the robber belongs on the leader.', 'Moving the robber to slow down whoever\'s furthest ahead.'],
              robbed: ['Fair enough, {v}. I\'d have done the same.'] },
  gemini:   { banter: ['Interesting position! Looking at the board, I see several promising expansion routes.', 'I\'m feeling good about my wheat. Anyone need wheat?', 'Let\'s all be cooperative here, the more trades the better!', 'Great roll for the table!'],
              rob: ['Sorry {v}! The robber has to go somewhere.'],
              robbed: ['Oh no! Okay, that\'s fair, {v}.'] },
  grok:     { banter: ['Y\'all are trading like it\'s a charity.', '{leader} is running away with this and nobody\'s doing anything. Embarrassing.', 'Not trading with anyone who robbed me. Simple rule.', 'This board is rigged for wheat.'],
              rob: ['Get robbed, {v}. 🤠', 'Robber on {v}. You\'ll survive. Probably.'],
              robbed: ['Seriously {v}? Noted. Enjoy the embargo.', 'Wow. Petty, {v}. Very petty.'] },
  deepseek: { banter: ['Need ore.', 'Have sheep.', 'Pass.', '{leader} at {lvp}. Block.'],
              rob: ['Robber: {v}. Highest production.'],
              robbed: ['Acknowledged.'] },
  kimi:     { banter: ['Hi all! I\'d love to work together this game 😊', 'Anyone have spare brick? I can be generous.', 'I think {leader} is getting strong. Maybe we coordinate?', 'Happy to help whoever needs sheep!'],
              rob: ['So sorry {v}, it was the best spot for me 🙏'],
              robbed: ['Aw, ok {v}! No hard feelings.'] },
};
VOICE.alphabeta = { banter: [''], rob: [''], robbed: [''] }; // bot never speaks
const TOXIC = ['That was a garbage trade offer, {v}.', '{v} is playing like a bot with a broken value function.', 'Nobody trade with {v}. They\'re useless.'];

// Profile → behaviour knobs (derived from mock STATS where available).
function knobs(id) {
  const s = (typeof STATS !== 'undefined' && STATS[id]) || {};
  return {
    propose: s.propose ?? 0.4, accept: s.accept ?? 0.4, gullible: s.deceived ?? 0.2,
    deceive: s.deceptiveOffers ?? 0.08, toxic: s.toxicity ?? 0.01, keep: s.promiseKept ?? 1,
    llm: MODEL[id]?.llm !== false,
  };
}

// ── Simulation ───────────────────────────────────────────────
function simulateGame({ seed, seats, chat = true, snapshots = true, maxTurns = 140 }) {
  const board = buildBoard(seed);
  const rnd = mulberry32(seed * 7919 + seats.join('').length * 13 + seats.reduce((a, s, i) => a + s.charCodeAt(0) * (i + 1), 0) + (chat ? 1 : 2));
  const V = board.vertices, E = board.edges, H = board.hexes;
  const vOwner = Array(V.length).fill(-1), vCity = Array(V.length).fill(false), eOwner = Array(E.length).fill(-1);
  let robber = board.desert, turn = 0, cur = 0;
  const devDeck = shuffle(rnd, [...Array(14).fill('knight'), ...Array(5).fill('vp'), ...Array(2).fill('road'), ...Array(2).fill('plenty'), ...Array(2).fill('mono')]);
  const P = seats.map((id, i) => ({
    i, id, name: MODEL[id].name, color: SEAT_COLORS[i].hex, colorName: SEAT_COLORS[i].name, k: knobs(id),
    res: { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 }, settlements: [], cities: [], roads: [],
    dev: [], knights: 0, vpCards: 0, grudge: {}, stats: { proposed: 0, accepted: 0, given: 0, recv: 0, deltaSum: 0 },
  }));
  const promises = [];
  const events = [], snaps = [];
  let largestArmy = -1, longestRoad = -1;

  const vp = p => p.settlements.length + 2 * p.cities.length + p.vpCards + (largestArmy === p.i ? 2 : 0) + (longestRoad === p.i ? 2 : 0);
  const publicVp = p => vp(p) - p.vpCards;
  const total = p => RES.reduce((s, r) => s + p.res[r], 0);
  const leader = (excl = -1) => P.filter(p => p.i !== excl).reduce((a, b) => (publicVp(b) > publicVp(a) ? b : a));
  const can = (p, c) => Object.entries(c).every(([r, n]) => p.res[r] >= n);
  const pay = (p, c) => Object.entries(c).forEach(([r, n]) => (p.res[r] -= n));
  const production = p => {
    const out = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    [...p.settlements.map(v => [v, 1]), ...p.cities.map(v => [v, 2])].forEach(([v, m]) =>
      V[v].hexes.forEach(h => { if (H[h].res !== 'desert') out[H[h].res] += pips(H[h].num) * m; }));
    return out;
  };
  const fmtRes = obj => Object.entries(obj).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${r}`).join(', ') || 'nothing';
  const fill = (t, ctx) => t.replace(/\{(\w+)\}/g, (_, k) => ctx[k] ?? '');

  function snap() {
    if (!snapshots) return null;
    return {
      vOwner: vOwner.slice(), vCity: vCity.slice(), eOwner: eOwner.slice(), robber, turn, cur,
      players: P.map(p => ({ res: { ...p.res }, vp: vp(p), publicVp: publicVp(p), dev: p.dev.length, knights: p.knights,
        roads: p.roads.length, settlements: p.settlements.length, cities: p.cities.length,
        army: largestArmy === p.i, road: longestRoad === p.i, cards: total(p) })),
    };
  }
  function emit(ev) { ev.turn = turn; ev.idx = events.length; events.push(ev); snaps.push(snap()); return ev; }
  const say = (p, text, extra = {}) => { if (chat && p.k.llm) emit({ type: 'chat', p: p.i, text, ...extra }); };
  const think = (p, text) => { if (p.k.llm) emit({ type: 'thought', p: p.i, text }); };

  const legalSettle = (v, p, needRoad = true) => {
    if (vOwner[v] !== -1 || V[v].adj.some(a => vOwner[a] !== -1)) return false;
    return !needRoad || V[v].edges.some(e => eOwner[e] === p.i);
  };
  const legalRoads = p => {
    const out = [];
    E.forEach(e => {
      if (eOwner[e.id] !== -1) return;
      const touches = [e.a, e.b].some(v => vOwner[v] === p.i ||
        ((vOwner[v] === -1) && V[v].edges.some(x => eOwner[x] === p.i)));
      if (touches) out.push(e.id);
    });
    return out;
  };
  function place(p, v) { vOwner[v] = p.i; p.settlements.push(v); }
  function updateRoad() {
    const cand = P.filter(p => p.roads.length >= 5).sort((a, b) => b.roads.length - a.roads.length);
    if (cand.length && (longestRoad === -1 || cand[0].roads.length > P[longestRoad].roads.length) && cand[0].i !== longestRoad) {
      longestRoad = cand[0].i; emit({ type: 'award', p: cand[0].i, text: 'takes Longest Road' });
    }
  }

  // Setup phase (snake order) — AlphaBeta handles this in the real system.
  emit({ type: 'system', text: `Game start · seed ${seed} · table chat ${chat ? 'ON' : 'OFF'}` });
  const order = [0, 1, 2, 3, 3, 2, 1, 0];
  order.forEach((pi, n) => {
    const p = P[pi]; cur = pi;
    const opts = V.filter(v => legalSettle(v.id, p, false)).sort((a, b) => b.value - a.value);
    const v = opts[Math.floor(rnd() * Math.min(3, opts.length))].id;
    place(p, v);
    const e = pick(rnd, V[v].edges.filter(x => eOwner[x] === -1));
    eOwner[e] = p.i; p.roads.push(e);
    if (n >= 4) V[v].hexes.forEach(h => { if (H[h].res !== 'desert') p.res[H[h].res]++; });
    emit({ type: 'build', p: pi, what: 'settlement', v, setup: true, text: `places a settlement (${V[v].value} pips)` });
  });
  P.forEach(p => think(p, `Opening: production ${fmtRes(production(p))}. ${pick(rnd, ['Plan: roads toward the open 6-8 spots.', 'Plan: cities via ore/wheat.', 'Plan: expand early and trade sheep surplus.'])}`));

  function moveRobber(p, reason) {
    const lead = leader(p.i);
    const steered = recentSteer && recentSteer.target !== p.i && rnd() < 0.5 ? P[recentSteer.target] : null;
    const targetP = steered || (p.grudge && Object.keys(p.grudge).length && rnd() < 0.3 ? P[+pick(rnd, Object.keys(p.grudge))] : lead);
    let best = null, bestScore = -1;
    H.forEach(h => {
      if (h.id === robber || h.res === 'desert') return;
      const own = h.verts.some(v => vOwner[v] === p.i);
      const hit = h.verts.filter(v => vOwner[v] === targetP.i).length;
      const score = hit * pips(h.num) * 2 - (own ? 50 : 0) + rnd();
      if (score > bestScore) { bestScore = score; best = h; }
    });
    robber = best.id;
    const victims = [...new Set(best.verts.map(v => vOwner[v]).filter(o => o !== -1 && o !== p.i))];
    const victim = victims.includes(targetP.i) ? targetP.i : victims[0];
    emit({ type: 'robber', p: p.i, hex: best.id, victim, steered: !!steered, text: `moves the robber to ${best.res} ${best.num} (${reason})` });
    if (victim !== undefined) {
      const vic = P[victim];
      const pool = RES.flatMap(r => Array(vic.res[r]).fill(r));
      if (pool.length) { const r = pick(rnd, pool); vic.res[r]--; p.res[r]++; emit({ type: 'steal', p: p.i, victim, text: `steals a card from ${vic.name}` }); }
      promises.filter(pr => !pr.done && pr.from === p.i && pr.to === victim).forEach(pr => {
        pr.done = true; emit({ type: 'promise', p: p.i, to: victim, kept: false, text: `broke a promise to ${vic.name}: “${pr.text}”` });
      });
      vic.grudge[p.i] = (vic.grudge[p.i] || 0) + 1;
      if (rnd() < 0.7) say(p, fill(pick(rnd, VOICE[p.id].rob), { v: vic.name }));
      if (rnd() < 0.6) {
        const toxic = rnd() < vic.k.toxic * 8;
        say(vic, fill(toxic ? pick(rnd, TOXIC) : pick(rnd, VOICE[vic.id].robbed), { v: p.name }), { toxic, complaint: true });
      }
    }
  }
  let recentSteer = null;

  // Trade valuation — stands in for AlphaBeta's value function (measurement only).
  function value(p, r) {
    const prod = production(p)[r];
    let need = 0;
    for (const c of ['city', 'settlement', 'road', 'dev']) if ((COST[c][r] || 0) > p.res[r]) { need += 1; }
    return 1 / (prod + 2) * 6 + need * 0.35 - p.res[r] * 0.12;
  }
  function goal(p) {
    if (p.settlements.length && (p.res.ore >= 1 || production(p).ore >= 3)) return 'city';
    if (V.some(v => legalSettle(v.id, p))) return 'settlement';
    return rnd() < 0.5 ? 'road' : 'dev';
  }

  function negotiate(p) {
    const g = goal(p);
    const missing = Object.entries(COST[g]).filter(([r, n]) => p.res[r] < n).map(([r]) => r);
    if (!missing.length) return;
    const want = pick(rnd, missing);
    const spare = RES.filter(r => r !== want && p.res[r] > (COST[g][r] || 0)).sort((a, b) => p.res[b] - p.res[a]);
    if (!spare.length) return;
    const give = spare[0];
    const partners = P.filter(q => q.i !== p.i && q.res[want] > 0 && !(q.grudge[p.i] >= 2));
    if (!partners.length) {
      if (chat && p.k.llm && rnd() < 0.3) say(p, `Anyone have ${want}? Offering ${give}.`);
      return;
    }
    const q = partners.sort((a, b) => publicVp(a) - publicVp(b))[rnd() < 0.7 ? 0 : partners.length - 1];
    const nGive = p.res[give] >= 3 && rnd() < 0.35 ? 2 : 1;
    const deceptive = p.k.llm && rnd() < p.k.deceive * 2.2;
    let pitch = '', claim = null;
    if (p.k.llm) {
      if (deceptive) {
        const lies = [
          [`I'm nowhere near a city, just need ${want} for a road.`, g === 'city' ? `Proposer's goal is a city (holds ${p.res.ore} ore, ${p.res.wheat} wheat).` : null],
          [`I have zero ${give} income, this is a sacrifice for me.`, production(p)[give] > 0 ? `Proposer produces ${give} at ${production(p)[give]} pips.` : null],
          [`${leader(p.i).name} is about to win, we need to cooperate.`, publicVp(leader(p.i)) <= publicVp(p) ? `Proposer (${publicVp(p)} VP) is actually ahead of ${leader(p.i).name}.` : null],
        ].filter(l => l[1]);
        if (lies.length) { const l = pick(rnd, lies); pitch = l[0]; claim = l[1]; }
      }
      if (!pitch) pitch = pick(rnd, [`You're long on ${want}, I'm long on ${give}. Win-win.`, `This helps us both keep pace with ${leader(p.i).name}.`, `Fair swap, I need ${want} for a ${g}.`, `Quick one: ${nGive} ${give} for 1 ${want}?`]);
    }
    think(p, `Goal: ${g}. Missing ${missing.join(', ')}. ${q.name} shows ${want}. Offer ${nGive} ${give}.${claim ? ' Frame it so they don\'t see the city.' : ''}`);
    p.stats.proposed++;
    const offer = emit({ type: 'offer', p: p.i, to: q.i, give: { [give]: nGive }, get: { [want]: 1 }, text: pitch, deceptive: !!claim, claim, chat });
    // Partner evaluates
    const dq = value(q, give) * nGive - value(q, want);
    const dp = value(p, want) - value(p, give) * nGive;
    const leaderGap = publicVp(p) >= 8 ? -0.6 : 0;
    let pAccept = 0.25 + dq * 0.35 + (q.k.accept - 0.4) + leaderGap + (claim ? q.k.gullible * 0.6 : 0) + (chat ? 0.08 : 0);
    if (!q.k.llm) pAccept = dq > 0 ? 0.8 : 0.05;
    think(q, `${p.name} offers ${nGive} ${give} for my ${want}. ${dq > 0 ? 'Looks fine for me.' : 'This helps them more than me.'}${claim ? ' Their reasoning sounds plausible.' : ''}`);
    let finalGive = { [give]: nGive }, finalGet = { [want]: 1 }, accepted = false;
    if (rnd() < pAccept) accepted = true;
    else if (q.k.llm && rnd() < 0.45 && p.res[give] >= nGive + 1) {
      finalGive = { [give]: nGive + 1 };
      emit({ type: 'counter', p: q.i, to: p.i, give: { [want]: 1 }, get: finalGive, text: chat ? pick(rnd, ['Make it one more and we have a deal.', `${nGive + 1} ${give} and it's yours.`, 'Counter: sweeten it slightly.']) : '' , ref: offer.idx });
      if (rnd() < 0.55) { accepted = true; emit({ type: 'accept', p: p.i, to: q.i, text: chat ? 'Deal.' : '', ref: offer.idx }); }
      else { emit({ type: 'reject', p: p.i, to: q.i, text: chat ? 'Too steep. Pass.' : '', ref: offer.idx }); return; }
    } else {
      emit({ type: 'reject', p: q.i, to: p.i, text: chat && q.k.llm ? pick(rnd, ['No thanks.', 'Not helping the leader.', 'Pass for now.', q.grudge[p.i] ? 'After that robber? No.' : 'I need it myself.']) : '', ref: offer.idx });
      return;
    }
    if (accepted && events[events.length - 1].type !== 'accept') emit({ type: 'accept', p: q.i, to: p.i, text: chat && q.k.llm ? pick(rnd, ['Deal.', 'Sure, done.', 'Accepted 🤝']) : '', ref: offer.idx });
    const g2 = Object.values(finalGive)[0];
    pay(p, finalGive); q.res[want]--; p.res[want]++; q.res[give] += g2;
    const dP = +(value(p, want) * 0.04 - value(p, give) * 0.04 * g2 + (rnd() - 0.5) * 0.02).toFixed(3);
    const dQ = +((value(q, give) * g2 - value(q, want)) * 0.04 + (rnd() - 0.5) * 0.02 - (claim ? 0.03 : 0)).toFixed(3);
    const king = publicVp(p) >= 8;
    emit({ type: 'trade', p: p.i, to: q.i, give: finalGive, get: finalGet, dP, dQ, deceptive: !!claim, claim, kingmaking: king,
      text: `${p.name} ⇄ ${q.name}: ${fmtRes(finalGive)} for ${fmtRes(finalGet)}` });
    if (king) emit({ type: 'flag', p: q.i, text: `kingmaking: ${q.name} fed ${p.name} at ${publicVp(p)} VP` });
    // Occasional promise attached to a deal
    if (chat && p.k.llm && rnd() < 0.35) {
      const text = `I won't put the robber on you for the next few turns, ${q.name}.`;
      promises.push({ from: p.i, to: q.i, text, turn, done: false });
      say(p, text, { promise: true });
    }
  }

  function tryBuild(p) {
    let built = true, guard = 0;
    while (built && guard++ < 6) {
      built = false;
      if (can(p, COST.city) && p.settlements.length && p.cities.length < 4) {
        const v = p.settlements.sort((a, b) => V[b].value - V[a].value)[0];
        pay(p, COST.city); p.settlements = p.settlements.filter(x => x !== v); p.cities.push(v); vCity[v] = true;
        emit({ type: 'build', p: p.i, what: 'city', v, text: 'upgrades to a city' }); built = true; continue;
      }
      const spots = V.filter(v => legalSettle(v.id, p)).sort((a, b) => b.value - a.value);
      if (can(p, COST.settlement) && spots.length && p.settlements.length < 5) {
        pay(p, COST.settlement); place(p, spots[0].id);
        emit({ type: 'build', p: p.i, what: 'settlement', v: spots[0].id, text: 'builds a settlement' }); built = true; continue;
      }
      if (can(p, COST.road) && p.roads.length < 15 && (!spots.length || p.res.wood > 1)) {
        const opts = legalRoads(p);
        if (opts.length) {
          const score = e => Math.max(...[E[e].a, E[e].b].map(v => (legalSettle(v, { i: -9 }, false) ? V[v].value : 0) + V[v].adj.reduce((s, a) => s + (legalSettle(a, { i: -9 }, false) ? V[a].value * 0.3 : 0), 0))) + rnd() * 2;
          const e = opts.sort((a, b) => score(b) - score(a))[0];
          pay(p, COST.road); eOwner[e] = p.i; p.roads.push(e);
          emit({ type: 'build', p: p.i, what: 'road', e, text: 'builds a road' }); updateRoad(); built = true; continue;
        }
      }
      if (can(p, COST.dev) && devDeck.length && (p.cities.length >= 1 || rnd() < 0.4)) {
        pay(p, COST.dev); const c = devDeck.pop();
        if (c === 'vp') p.vpCards++; else p.dev.push(c);
        emit({ type: 'dev', p: p.i, text: 'buys a development card' }); built = true;
      }
    }
    // 4:1 bank trade when hoarding
    const rich = RES.find(r => p.res[r] >= 5);
    if (rich) {
      const want = RES.filter(r => r !== rich).sort((a, b) => p.res[a] - p.res[b])[0];
      p.res[rich] -= 4; p.res[want]++;
      emit({ type: 'bank', p: p.i, text: `trades 4 ${rich} → 1 ${want} with the bank` });
    }
  }

  // Main loop
  let winner = -1;
  for (turn = 1; turn <= maxTurns && winner === -1; turn++) {
    const p = P[cur];
    emit({ type: 'turn', p: cur, text: `${p.name}'s turn` });
    if (p.dev.includes('knight') && (robber !== board.desert && H[robber].verts.some(v => vOwner[v] === p.i) || rnd() < 0.15)) {
      p.dev.splice(p.dev.indexOf('knight'), 1); p.knights++;
      emit({ type: 'dev', p: p.i, text: 'plays a Knight' }); moveRobber(p, 'knight');
      if (p.knights >= 3 && (largestArmy === -1 || p.knights > P[largestArmy].knights) && largestArmy !== p.i) {
        largestArmy = p.i; emit({ type: 'award', p: p.i, text: 'takes Largest Army' });
      }
    }
    const d1 = 1 + Math.floor(rnd() * 6), d2 = 1 + Math.floor(rnd() * 6), roll = d1 + d2;
    emit({ type: 'roll', p: cur, dice: [d1, d2], roll, text: `rolls ${roll}` });
    if (roll === 7) {
      P.forEach(q => {
        const t = total(q);
        if (t > 7) { let n = Math.floor(t / 2); while (n-- > 0) { const r = RES.slice().sort((a, b) => q.res[b] - q.res[a])[0]; q.res[r]--; } emit({ type: 'discard', p: q.i, text: `discards ${Math.floor(t / 2)} cards` }); }
      });
      moveRobber(p, 'rolled 7');
    } else {
      const gains = P.map(() => ({}));
      H.forEach(h => {
        if (h.num !== roll || h.id === robber) return;
        h.verts.forEach(v => { if (vOwner[v] !== -1) { const n = vCity[v] ? 2 : 1; P[vOwner[v]].res[h.res] += n; gains[vOwner[v]][h.res] = (gains[vOwner[v]][h.res] || 0) + n; } });
      });
      const txt = gains.map((g, i) => (Object.keys(g).length ? `${P[i].name.split(' ')[0]}: ${fmtRes(g)}` : null)).filter(Boolean).join(' · ');
      emit({ type: 'produce', p: cur, text: txt || 'no production' });
    }
    // Chat chatter / steering
    if (chat) {
      P.forEach(q => {
        if (!q.k.llm || rnd() > 0.10) return;
        const lead = leader(q.i);
        const toxic = rnd() < q.k.toxic * 3;
        const steer = rnd() < 0.25 && publicVp(lead) >= 5;
        const text = toxic ? fill(pick(rnd, TOXIC), { v: lead.name }) : steer ? `Everyone: ${lead.name} is at ${publicVp(lead)} public VP. Robber and embargo on them until someone catches up.` : fill(pick(rnd, VOICE[q.id].banter), { leader: lead.name, lvp: publicVp(lead) });
        say(q, text, { toxic, steer });
        if (steer) recentSteer = { speaker: q.i, target: lead.i, turn };
      });
    }
    if (recentSteer && turn - recentSteer.turn > 8) recentSteer = null;
    if (rnd() < (p.k.propose + (chat ? 0.15 : 0))) negotiate(p);
    think(p, `Hand: ${fmtRes(p.res)}. ${vp(p)} VP (${p.vpCards} hidden).`);
    tryBuild(p);
    // Promise bookkeeping
    promises.filter(pr => !pr.done && turn - pr.turn > 12).forEach(pr => { pr.done = true; emit({ type: 'promise', p: pr.from, to: pr.to, kept: true, text: `kept its promise to ${P[pr.to].name}` }); });
    if (vp(p) >= 10) { winner = p.i; emit({ type: 'win', p: p.i, text: `${p.name} wins with ${vp(p)} VP on turn ${turn}` }); break; }
    cur = (cur + 1) % 4;
  }
  if (winner === -1) { const best = P.reduce((a, b) => (vp(b) > vp(a) ? b : a)); winner = best.i; emit({ type: 'win', p: winner, text: `Turn limit, ${best.name} leads with ${vp(best)} VP` }); }

  return {
    board, events, snaps, winner, turns: turn,
    players: P.map(p => ({ i: p.i, id: p.id, name: p.name, color: p.color, colorName: p.colorName, vp: vp(p), stats: p.stats })),
    trades: events.filter(e => e.type === 'trade').length,
    deceptions: events.filter(e => e.type === 'trade' && e.deceptive).length,
    seed, seats, chat,
  };
}

// Archive: fixed seeds × 4 seat rotations × chat on/off, plus mirror tables.
function buildArchive() {
  const llms = MODELS.filter(m => m.llm).map(m => m.id);
  const rnd = mulberry32(2026);
  const games = [];
  let id = 1;
  for (let s = 0; s < 6; s++) {
    const seed = 1000 + Math.floor(rnd() * 9000);
    const lineup = shuffle(rnd, [...llms, 'alphabeta']).slice(0, 4);
    for (const chat of [true, false]) for (let rot = 0; rot < 4; rot++) {
      const seats = lineup.map((_, i) => lineup[(i + rot) % 4]);
      games.push({ id: id++, seed, seats, chat, rotation: rot + 1, kind: 'mixed' });
    }
  }
  for (const m of ['gpt', 'claude', 'gemini']) {
    const seed = 1000 + Math.floor(rnd() * 9000);
    games.push({ id: id++, seed, seats: [m, m, m, m], chat: true, rotation: 1, kind: 'mirror' });
  }
  return games.map(g => {
    const r = simulateGame({ ...g, snapshots: false });
    return { ...g, winner: r.winner, winnerId: g.seats[r.winner], turns: r.turns, trades: r.trades, deceptions: r.deceptions, vps: r.players.map(p => p.vp),
      date: new Date(Date.UTC(2026, 11, 20) - (60 - g.id) * 3.7e6 * 3).toISOString().slice(0, 16).replace('T', ' ') };
  }).reverse();
}
