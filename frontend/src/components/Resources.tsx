/* eslint-disable @next/next/no-img-element */
import { RESOURCES } from '@/lib/format';
import type { Hand, Resource } from '@/lib/types';

export const ResIcon = ({ r, size = 16 }: { r: Resource; size?: number }) =>
  <img className="res-icon" src={`/icons/${r}.svg`} width={size} height={size} alt={r} />;

/** "2 [icon] 1 [icon]" for trade terms and card guesses. */
export function Cards({ hand }: { hand: Hand }) {
  const have = RESOURCES.filter(r => (hand[r] ?? 0) > 0);
  if (!have.length) return <span className="muted">nothing</span>;
  return <span className="cards">{have.map(r => <span key={r} title={`${hand[r]} ${r}`}>{hand[r]}<img src={`/cards/${r}.svg`} alt={r} /></span>)}</span>;
}

/** A player's hand as five card piles. */
export const HandRow = ({ hand }: { hand: Record<Resource, number> }) => (
  <div className="hand">
    {RESOURCES.map(r => <span key={r} className={hand[r] ? '' : 'none'} title={`${hand[r]} ${r}`}><img src={`/cards/${r}.svg`} alt={r} /><b>{hand[r]}</b></span>)}
  </div>
);
