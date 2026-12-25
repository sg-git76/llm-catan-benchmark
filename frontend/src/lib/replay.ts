import { RESOURCES } from './format';
import type { Game, GameEvent, Hand, PlayerSnap, SeatColor } from './types';

/** What only the acting model knew: its reasoning, plans and notes. */
const PRIVATE = new Set<GameEvent['type']>(['thought', 'notes', 'threats', 'goal', 'order', 'advice', 'read', 'decide']);
export const isPrivate = (e: GameEvent) => PRIVATE.has(e.type);

/** One click of the replay: an event plus its direct results (a roll and its cards, a robber move and its theft). */
export interface Step { start: number; end: number; events: GameEvent[] }
/** `end` is the first event after the turn. The setup round has no player. */
export interface Turn { n: number; p: number | null; start: number; end: number }

const follows = (a: GameEvent, e: GameEvent) =>
  (e.type === 'produce' && a.type === 'roll') || (e.type === 'steal' && a.type === 'robber') || (e.type === 'trade' && a.type === 'accept') || (e.type === 'promise' && (a.type === 'accept' || a.type === 'trade' || a.type === 'promise')) ||
  (e.type === 'discard' && a.type === 'discard' && a.p === e.p) || e.type === 'award' || e.type === 'end';

/** `view` limits private events to one player; null means the viewer may see everyone's. */
export function toSteps(game: Game, view: number | null, reasoning: boolean): Step[] {
  const steps: Step[] = [];
  for (const e of game.events) {
    if (isPrivate(e) && !(reasoning && (view == null || e.p === view))) continue;
    const last = steps[steps.length - 1];
    if (last && follows(last.events[last.events.length - 1], e)) { last.events.push(e); last.end = e.idx; }
    else steps.push({ start: e.idx, end: e.idx, events: [e] });
  }
  return steps;
}

/** The last step that has started by event `idx`. */
export function stepAt(steps: Step[], idx: number): number {
  let lo = 0, hi = steps.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (steps[m].start <= idx) lo = m; else hi = m - 1; }
  return lo;
}

export function toTurns(game: Game): Turn[] {
  const { events } = game, turns: Turn[] = [{ n: 0, p: null, start: 0, end: events.length }];
  for (const e of events) {
    if (e.type !== 'turn' && !(e.type === 'roll' && turns.length === 1)) continue;
    turns[turns.length - 1].end = e.idx;
    turns.push({ n: e.turn, p: e.p, start: e.idx, end: events.length });
  }
  return turns;
}

/** Private events behind a public one: everything that player wrote since its last public move this turn, or else its latest thought. */
export function whyFor(game: Game, e: GameEvent): GameEvent[] {
  if (e.p == null || !['chat', 'ask', 'answer', 'offer', 'counter', 'accept', 'reject', 'build', 'bank', 'dev', 'robber'].includes(e.type)) return [];
  const out: GameEvent[] = [];
  let fresh = true;
  for (let i = e.idx - 1; i >= 0 && game.events[i].turn === e.turn; i--) {
    const x = game.events[i];
    if (x.p !== e.p) continue;
    if (!isPrivate(x)) { if (out.some(o => o.type === 'thought')) break; fresh = false; continue; }
    if (fresh || x.type === 'thought') out.unshift(x);
    if (!fresh && x.type === 'thought') break;
  }
  return out.some(o => o.type === 'thought' || o.type === 'decide') ? out : [];
}

/** Cards player `p` gained (positive) or lost between two events. */
export function handChange(game: Game, p: number, from: number, to: number): Hand {
  const a = game.events[from].s.players[p].res, b = game.events[to].s.players[p].res;
  return Object.fromEntries(RESOURCES.map(r => [r, b[r] - a[r]]).filter(([, n]) => n)) as Hand;
}

/** The stolen card. Hands in the log are already updated at the robber event, so compare with the one before it. */
export function stolen(game: Game, steal: GameEvent): Hand {
  const change = steal.p == null ? {} : handChange(game, steal.p, Math.max(steal.idx - 2, 0), steal.idx);
  return Object.fromEntries(Object.entries(change).filter(([, n]) => n > 0)) as Hand;
}

/** "ORANGE: 1 wood, 1 ore · RED: 1 wood" → who got which cards. */
export function produced(game: Game, text = ''): { p: number; hand: Hand }[] {
  return text.split(' · ').flatMap(part => {
    const [seat, cards] = part.split(': '), p = game.players.findIndex(x => x.seat === (seat as SeatColor));
    return p < 0 || !cards ? [] : [{ p, hand: Object.fromEntries(cards.split(', ').map(c => { const [n, r] = c.split(' '); return [r, +n]; })) as Hand }];
  });
}

export const points = (s: PlayerSnap, open: boolean) => (open ? s.vp : s.publicVp);

export interface Summary { p: number; roll: number | null; trades: { with: number; give: Hand; get: Hand }[]; offers: number; did: string[]; points: { p: number; from: number; to: number }[] }

export function summarise(game: Game, t: Turn, view: number | null): Summary | null {
  if (t.p == null) return null;
  const events = game.events.slice(t.start, t.end), count: Record<string, number> = {}, did: string[] = [];
  const sum: Summary = { p: t.p, roll: null, trades: [], offers: 0, did, points: [] };
  for (const e of events) {
    if (e.type === 'roll') sum.roll = e.roll;
    else if (e.type === 'ask' || e.type === 'offer' || e.type === 'counter' || (e.type === 'answer' && e.decision === 'offer')) sum.offers++;
    else if (e.type === 'trade') sum.trades.push(e.p === t.p ? { with: e.to, give: e.give, get: e.get } : { with: e.p, give: e.get, get: e.give });
    else if (e.type === 'build') count[e.what] = (count[e.what] ?? 0) + 1;
    else if (e.type === 'bank' || e.type === 'dev' || e.type === 'award' || e.type === 'robber' || e.type === 'promise') did.push(e.text ?? '');
  }
  const plural: Record<string, string> = { road: 'roads', settlement: 'settlements', city: 'cities' };
  const built = Object.entries(count).map(([k, n]) => (n > 1 ? `${n} ${plural[k]}` : `a ${k}`));
  if (built.length) did.unshift(`builds ${built.join(' and ')}`);
  const before = game.events[Math.max(t.start - 1, 0)].s.players, after = game.events[t.end - 1].s.players;
  game.players.forEach(({ i }) => {
    const open = view == null || view === i, from = points(before[i], open), to = points(after[i], open);
    if (from !== to) sum.points.push({ p: i, from, to });
  });
  return sum;
}

const BASE: Partial<Record<GameEvent['type'], number>> = { start: 1200, turn: 1600, roll: 1600, build: 1500, robber: 2000, ask: 2200, answer: 1800, promise: 2200, promise_end: 2500, offer: 1800, counter: 1800, accept: 1800, reject: 1200, discard: 1300, dev: 1700, win: 4000 };
/** How long a step stays up at 1×: long enough to read it. */
export function dwell(step: Step): number {
  const e = step.events[0], reads = e.type === 'chat' || e.type === 'thought' || e.type === 'ask' || e.type === 'answer' || e.type === 'offer' || e.type === 'counter' || e.type === 'accept' || e.type === 'reject' || e.type === 'moment';
  return (BASE[e.type] ?? 1000) + (reads && e.text ? e.text.split(/\s+/).length * 210 : 0);
}
