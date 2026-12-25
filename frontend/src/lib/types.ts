// Shapes written by clankers/analyze.py (public/data) and clankers/engine.py (game events).
export type Resource = 'wood' | 'brick' | 'sheep' | 'wheat' | 'ore';
export type Hand = Partial<Record<Resource, number>>;
export type SeatColor = 'RED' | 'BLUE' | 'ORANGE' | 'WHITE';

export interface Model { id: string; name: string; lab: string; color: string; llm: boolean }

export interface Condition { rating: number | null; lo: number | null; hi: number | null; games: number; win: number | null; vp: number | null }

export interface ModelStats {
  on?: Condition;
  off?: Condition;
  propose: number | null;
  accept: number | null;
  netDelta: number | null;
  mirrorNet: number | null;
  crossNet: number | null;
  kingmaking: number;
  trades: number;
  readAcc?: number | null;
  readBest?: number | null;
  goalChanges?: number | null;
  goals?: Record<string, number> | null;
  building?: Partial<Record<'favourite' | 'listed' | 'own' | 'auto' | 'save', number>> | null;
  robber?: { n: number; instinct: number; debated: number; changed: number; worse: number; swayedOthers: number } | null;
  promiseKept: number | null;
  toxicity: number | null;
  deceived: number | null;
  persuaded: number | null;
  steering: number | null;
  deceptiveOffers: number | null;
}

export type Matrix = Record<string, Record<string, number>>;

/** A game with roles or without chat, next to a normal game on the same board and seats. Lists are in seat order. */
export interface ExperimentSide { id: number; turns: number; winner: number | null; vps: number[]; trades: number; steals: number; robbed: number[]; traded: number[]; promised: number[]; broke: number[] }
/** How a model talked in one game: typical words per message, share of messages with 8 words or fewer, share with numbers or points. */
export interface TalkStyle { messages: number; words: number | null; short: number | null; numbers: number | null }
export interface Experiment { talk: { id: number; base: TalkStyle[]; game: TalkStyle[] } | null; models: string[]; personas: Record<string, string> | null; chat: boolean; game: ExperimentSide; base: ExperimentSide | null }

export interface Results {
  models: Model[];
  stats: Record<string, ModelStats>;
  rejection: Matrix;
  robbery: Matrix;
  summary: { games: number; mixedGames: number; mirrorGames: number; seeds: number; models: number; turns: number; messages: number; trades: number; cost: number; calls: number; run: string; versions: number[] };
  findings: { tag: string; title: string; body: string }[];
  experiments: Experiment[];
}

export interface GameMeta {
  id: number; seed: number; seats: string[]; chat: boolean; rotation: number; kind: 'mixed' | 'mirror' | 'persona'; run: string; version: number;
  winner: number | null; winnerId: string | null; turns: number; personas?: Record<string, string>; trades: number; vps: number[];
}

export interface Board {
  size: number;
  hexes: { id: number; cx: number; cy: number; res: Resource | 'desert'; num: number | null }[];
  vertices: { id: number; x: number; y: number }[];
  edges: { id: number; a: number; b: number }[];
  ports: Port[];
}
export interface Port { a: number; b: number; x: number; y: number; kind: Resource | '3:1' }

export interface PlayerSnap {
  res: Record<Resource, number>;
  cards: number; vp: number; publicVp: number; dev: number; knights: number;
  army: boolean; road: boolean; roadLen: number; settlements: number; cities: number;
  goal?: string;
  devs?: Record<string, number>;
}

interface Base { idx: number; turn: number; text?: string; s: { players: PlayerSnap[]; robber: number; cur: number } }
interface By extends Base { p: number }
interface StartPlayer { color: SeatColor; model: string; name: string; llm: boolean }

export interface RobberPick { hex: number; victim: number | null; rank: number; name: string }

/** A promise in a deal. `id` and `until` are set once the deal is made. */
export interface Vow { kind: 'no_robber' | 'leave_spot' | 'no_trade_with' | 'other'; rounds: number; spot?: number; player?: SeatColor; text?: string; id?: number; until?: number }
interface Terms { give: Hand; get: Hand; promise?: Vow; wants?: Vow }

export type GameEvent =
  | (By & Terms & { type: 'ask' })
  | (By & Partial<Terms> & { type: 'answer'; to: number; decision: 'yes' | 'offer' | 'no' })
  | (By & { type: 'promise'; to: number; promise: Vow })
  | (By & { type: 'promise_end'; to: number; id: number; status: 'kept' | 'broken' | 'unclear'; claim?: boolean })
  | (Base & { type: 'start'; p: null; chat: boolean; seed: number; players: StartPlayer[]; board: Board })
  | (By & { type: 'build'; what: 'road'; e: number })
  | (By & { type: 'build'; what: 'settlement' | 'city'; v: number })
  | (By & { type: 'roll'; dice: [number, number]; roll: number })
  | (By & { type: 'robber'; hex: number; victim: number | null })
  | (By & { type: 'chat'; text: string })
  | (By & { type: 'thought'; text: string; reasoning?: string })
  | (By & { type: 'offer' | 'counter'; to: number } & Terms)
  | (By & { type: 'accept' | 'reject'; to: number })
  | (By & { type: 'trade'; to: number; give: Hand; get: Hand; dP: number; dQ: number; kingmaking: boolean })
  | (By & { type: 'goal'; goal: string; prev: string })
  | (By & { type: 'order'; text: string })
  | (By & { type: 'advice'; options: string[]; chose: string; how: 'favourite' | 'listed' | 'own' | 'auto' | 'save' })
  | (By & { type: 'notes' | 'threats'; text: string })
  | (By & { type: 'decide'; knight: boolean; gut: RobberPick[]; gutPlays: boolean; first: RobberPick | 'hold'; final: RobberPick | 'hold'; options: number; debated: boolean; changed: boolean; swayedBy?: number; usable: boolean })
  | (By & { type: 'read'; guess: Partial<Record<SeatColor, Hand>>; acc: number | null })
  | (Base & { type: 'win'; p: number; text: string })
  | (By & { type: 'end'; winner: number | null; turns: number })
  | (Base & { type: 'produce' | 'turn' | 'bank' | 'award' | 'steal' | 'discard' | 'dev' | 'moment'; p: number | null });

export interface GameLog { spec: Record<string, unknown>; events: GameEvent[] }

export interface Player { i: number; id: string; name: string; color: string; seat: SeatColor }
export interface Pieces { vOwner: number[]; vCity: boolean[]; eOwner: number[] }
export interface Game { board: Board; events: GameEvent[]; pieces: Pieces[]; players: Player[]; winner: number | null; chat: boolean }

/** Hand-written highlights (public/data/recaps.json). `lines` are event indexes, so quotes always come from the log. */
export type RecapTag = 'bargaining' | 'blocking' | 'bullying' | 'payback' | 'deception' | 'persuasion' | 'promises' | 'alliance' | 'reading';
export interface Recap { id: number; run: string; title: string; intro: string; takeaways: string[]; note: string; highlights: { tag: RecapTag; title: string; body: string; lines: number[] }[] }
