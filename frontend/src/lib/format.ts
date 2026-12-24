import type { Board, Resource, SeatColor } from './types';

export const RESOURCES: Resource[] = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
export const SEAT_HEX: Record<SeatColor, string> = { RED: '#e0484a', BLUE: '#3b82f6', ORANGE: '#f08a24', WHITE: '#e8e4da' };

export const pct = (v: number, d = 0) => (v * 100).toFixed(d) + '%';
export const signed = (v: number, d = 3) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d);
export const pp = (v: number) => (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(1) + ' pp';
export const shortName = (n: string) => n.replace(' (bot)', '');

export const PLAN_LABEL: Record<string, string> = { settlement: 'Settlement', city: 'City', road: 'Longest Road', dev: 'Dev card', auto: 'Bot decides', save: 'Save cards' };
export const planText = (g: string) => g.split(' > ').map(x => { const [kind, , spot] = x.split(' '); return spot ? (kind === 'road' ? `Road to ${spot}` : `${PLAN_LABEL[kind]} at ${spot}`) : PLAN_LABEL[kind] ?? x; }).join(' → ');

/** Models call building spots S13; readers get the tiles around it too: "S13 (wood 6, ore 11)". */
export const spell = (board: Board, text = '') => text.replace(/\bS(\d{1,2})\b/g, (all, id) => {
  const v = board.vertices[+id];
  const tiles = v ? board.hexes.filter(h => Math.hypot(h.cx - v.x, h.cy - v.y) < board.size * 1.1).map(h => (h.num ? `${h.res} ${h.num}` : 'desert')) : [];
  return tiles.length ? `${all} (${tiles.join(', ')})` : all;
});
