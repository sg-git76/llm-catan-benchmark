'use client';
import { useEffect, useState } from 'react';
import { SEAT_HEX } from './format';
import type { Game, GameLog, GameMeta, Pieces, Recap, Results } from './types';

export type Load<T> = { data: T | null; error: string | null };

/** Fetch a JSON file from public/data. Files are read at view time, so a new export needs no rebuild. */
export function useJson<T>(path: string | null): Load<T> {
  const [state, setState] = useState<Load<T> & { path: string | null }>({ data: null, error: null, path: null });
  useEffect(() => {
    if (!path) return;
    let live = true;
    fetch(path, { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json() as Promise<T>; })
      .then(data => live && setState({ data, error: null, path }), (e: Error) => live && setState({ data: null, error: e.message, path }));
    return () => { live = false; };
  }, [path]);
  return state.path === path ? state : { data: null, error: null };
}

export const useResults = () => useJson<Results>('/data/results.json');
export const useRecaps = () => useJson<Recap[]>('/data/recaps.json');
export const useGames = () => useJson<GameMeta[]>('/data/games.json');

/** Turn a game log into what the viewer needs: who owns which piece after every event. */
export function toGame(log: GameLog): Game {
  const { events } = log, start = events[0], end = events[events.length - 1];
  if (start?.type !== 'start') throw new Error('Game log has no start event');
  const { board } = start;
  let cur: Pieces = { vOwner: board.vertices.map(() => -1), vCity: board.vertices.map(() => false), eOwner: board.edges.map(() => -1) };
  const pieces = events.map(e => {
    if (e.type === 'build') {
      cur = { vOwner: cur.vOwner.slice(), vCity: cur.vCity.slice(), eOwner: cur.eOwner.slice() };
      if (e.what === 'road') cur.eOwner[e.e] = e.p;
      else { cur.vOwner[e.v] = e.p; if (e.what === 'city') cur.vCity[e.v] = true; }
    }
    return cur;
  });
  return {
    board, events, pieces, chat: start.chat,
    winner: end.type === 'end' ? end.winner : null,
    players: start.players.map((p, i) => ({ i, id: p.model, name: p.name, color: SEAT_HEX[p.color], seat: p.color })),
  };
}
