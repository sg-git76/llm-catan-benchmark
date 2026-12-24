// Small hand-rolled SVG chart helpers with hover tooltips.
const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
const tipEl = () => document.getElementById('tip');
function tip(target, html) {
  target.addEventListener('mousemove', ev => {
    const t = tipEl(); t.innerHTML = html; t.classList.remove('hidden');
    const x = Math.min(ev.clientX + 14, window.innerWidth - t.offsetWidth - 8);
    t.style.left = x + 'px'; t.style.top = (ev.clientY + 14) + 'px';
  });
  target.addEventListener('mouseleave', () => tipEl().classList.add('hidden'));
}
const pct = (v, d = 0) => (v * 100).toFixed(d) + '%';
const signed = (v, d = 3) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d);

function niceTicks(min, max, n = 4) {
  const span = max - min || 1, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0);
  const out = []; for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

// Horizontal bar chart. rows: [{id,label,color,value,tip}], supports negative values.
function barChart(host, rows, { fmt = v => v, domain, rowH = 26, width = 380 } = {}) {
  host.innerHTML = '';
  const left = 118, right = 46, top = 6, h = top + rows.length * rowH + 22;
  const vals = rows.map(r => r.value);
  let [lo, hi] = domain || [Math.min(0, ...vals), Math.max(0, ...vals)];
  const ticks = niceTicks(lo, hi); lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
  const svg = el('svg', { viewBox: `0 0 ${width} ${h}`, width: '100%' }, host);
  const x = v => left + ((v - lo) / (hi - lo)) * (width - left - right);
  ticks.forEach(t => { el('line', { x1: x(t), x2: x(t), y1: top, y2: h - 20, class: t === 0 ? 'zero' : 'gridline' }, svg); el('text', { x: x(t), y: h - 6, 'text-anchor': 'middle', class: 'ax' }, svg).textContent = fmt(t); });
  rows.forEach((r, i) => {
    const y = top + i * rowH, bh = 12, by = y + (rowH - bh) / 2;
    el('text', { x: left - 10, y: y + rowH / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, svg).textContent = r.label;
    if (r.value == null) { el('text', { x: x(0) + 6, y: y + rowH / 2 + 4, class: 'val' }, svg).textContent = 'n/a'; return; }
    const x0 = x(Math.max(lo, 0)), x1 = x(r.value), bx = Math.min(x0, x1), bw = Math.max(2, Math.abs(x1 - x0));
    // 4px rounded data-end only: rect + square cap on the baseline side
    el('rect', { x: bx, y: by, width: bw, height: bh, rx: Math.min(4, bw / 2), fill: r.color }, svg);
    el('rect', { x: r.value >= 0 ? bx : bx + bw - Math.min(4, bw / 2), y: by, width: Math.min(4, bw / 2), height: bh, fill: r.color }, svg);
    el('text', { x: r.value >= 0 ? x1 + 6 : x1 - 6, y: y + rowH / 2 + 4, 'text-anchor': r.value >= 0 ? 'start' : 'end', class: 'val' }, svg).textContent = fmt(r.value);
    const hit = el('rect', { x: 0, y, width, height: rowH, class: 'hit' }, svg);
    tip(hit, `<b>${r.label}</b>${r.tip || fmt(r.value)}`);
  });
}

// Dumbbell: rows [{label,color,a,b,tip}] – a = hollow start, b = filled end.
function dumbbell(host, rows, { fmt = v => v, aLabel, bLabel, rowH = 28, width = 460, domain } = {}) {
  host.innerHTML = '';
  const lg = document.createElement('div'); lg.className = 'legend';
  lg.innerHTML = `<span><i style="border:2px solid #9c9c9c;background:transparent;box-sizing:border-box"></i>${aLabel}</span><span><i style="background:#9c9c9c"></i>${bLabel}</span>`;
  host.appendChild(lg);
  const left = 118, right = 56, top = 6, h = top + rows.length * rowH + 22;
  const all = rows.flatMap(r => [r.a, r.b]);
  let [lo, hi] = domain || [Math.min(...all), Math.max(...all)];
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const ticks = niceTicks(lo, hi);
  const svg = el('svg', { viewBox: `0 0 ${width} ${h}`, width: '100%' }, host);
  const x = v => left + ((v - lo) / (hi - lo)) * (width - left - right);
  ticks.filter(t => t >= lo && t <= hi).forEach(t => { el('line', { x1: x(t), x2: x(t), y1: top, y2: h - 20, class: t === 0 ? 'zero' : 'gridline' }, svg); el('text', { x: x(t), y: h - 6, 'text-anchor': 'middle', class: 'ax' }, svg).textContent = fmt(t); });
  rows.forEach((r, i) => {
    const cy = top + i * rowH + rowH / 2;
    el('text', { x: left - 10, y: cy + 4, 'text-anchor': 'end', class: 'lbl' }, svg).textContent = r.label;
    el('line', { x1: x(r.a), x2: x(r.b), y1: cy, y2: cy, stroke: r.color, 'stroke-width': 2, 'stroke-opacity': .7 }, svg);
    el('circle', { cx: x(r.a), cy, r: 5, fill: 'var(--surface)', stroke: r.color, 'stroke-width': 2 }, svg);
    el('circle', { cx: x(r.b), cy, r: 5.5, fill: r.color, stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
    const d = r.b - r.a;
    el('text', { x: Math.max(x(r.a), x(r.b)) + 10, y: cy + 4, class: 'val' }, svg).textContent = r.deltaFmt ? r.deltaFmt(d) : signed(d);
    const hit = el('rect', { x: 0, y: cy - rowH / 2, width, height: rowH, class: 'hit' }, svg);
    tip(hit, `<b>${r.label}</b>${aLabel}: ${fmt(r.a)}<br>${bLabel}: ${fmt(r.b)}${r.tip ? '<br>' + r.tip : ''}`);
  });
}

// Heatmap: rows/cols are model ids, value 0..1 (sequential blue).
function heatmap(host, ids, getVal, { label = id => id, corner = 'robber ↓ / victim →', verb = null } = {}) {
  host.innerHTML = '';
  const ramp = ['#191919', '#0e3d7e', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#84b9f3'];
  const cell = 46, left = 118, top = 78, w = left + ids.length * cell + 4, h = top + ids.length * cell + 4;
  const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', style: `max-width:${w + 40}px` }, host);
  const max = Math.max(0.01, ...ids.flatMap(r => ids.map(c => getVal(r, c) || 0)));
  ids.forEach((c, j) => {
    const t = el('text', { x: left + j * cell + cell / 2, y: top - 8, class: 'ax', transform: `rotate(-40 ${left + j * cell + cell / 2} ${top - 8})` }, svg);
    t.textContent = label(c);
  });
  el('text', { x: left - 10, y: top - 8, 'text-anchor': 'end', class: 'ax' }, svg).textContent = corner;
  ids.forEach((r, i) => {
    el('text', { x: left - 10, y: top + i * cell + cell / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, svg).textContent = label(r);
    ids.forEach((c, j) => {
      const v = getVal(r, c);
      const x = left + j * cell, y = top + i * cell;
      if (v == null) { el('rect', { x: x + 1, y: y + 1, width: cell - 2, height: cell - 2, rx: 4, fill: '#1e1e1e' }, svg); return; }
      const idx = Math.min(ramp.length - 1, Math.round((v / max) * (ramp.length - 1)));
      el('rect', { x: x + 1, y: y + 1, width: cell - 2, height: cell - 2, rx: 4, fill: ramp[idx] }, svg);
      el('text', { x: x + cell / 2, y: y + cell / 2 + 4, 'text-anchor': 'middle', class: 'val', style: `fill:${idx > 5 ? '#0c0c0b' : '#cfcfcf'}` }, svg).textContent = Math.round(v * 100);
      const hit = el('rect', { x, y, width: cell, height: cell, class: 'hit' }, svg);
      tip(hit, verb ? `<b>${label(r)} ← ${label(c)}</b>${label(r)} ${verb} ${pct(v)} of offers from ${label(c)}` : `<b>${label(r)} → ${label(c)}</b>${pct(v)} of ${label(r)}'s robber placements hit ${label(c)}`);
    });
  });
}

// Inline CI bar for the leaderboard.
function ciBar(lo, hi, mid, min, max, color) {
  const w = 110, x = v => ((v - min) / (max - min)) * w;
  return `<svg width="${w}" height="14" style="vertical-align:middle"><line x1="0" x2="${w}" y1="7" y2="7" stroke="#2a2825"/><line x1="${x(lo)}" x2="${x(hi)}" y1="7" y2="7" stroke="${color}" stroke-width="3" stroke-linecap="round" opacity=".55"/><circle cx="${x(mid)}" cy="7" r="4.5" fill="${color}" stroke="#191919" stroke-width="2"/></svg>`;
}
