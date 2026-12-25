"""One game: Catanatron + AlphaBeta for every non-trade move, LLM seats negotiate in a
trade window each turn (after the roll, before building). Writes an event log the viewer
and analysis both read."""
import asyncio
import json
import random
from dataclasses import dataclass, field

from catanatron import Color, Game
from catanatron.models.enums import ActionPrompt, ActionRecord, ActionType
from catanatron.state_functions import player_has_rolled

from .agents import MockAgent, OpenRouterAgent
from .builder import Builder
from .memory import CardCounter
from .negotiation import Negotiator
from .promises import PromiseBook
from .observe import RES, dev_hand, edge_index, export_board, fmt, hand, hex_index, node_name, snapshot

COLORS = [Color.RED, Color.BLUE, Color.ORANGE, Color.WHITE]
TRADE_TYPES = {ActionType.OFFER_TRADE, ActionType.ACCEPT_TRADE, ActionType.REJECT_TRADE,
               ActionType.CONFIRM_TRADE, ActionType.CANCEL_TRADE}


@dataclass
class Seat:
    color: Color
    model: str
    name: str
    llm: bool
    agent: object
    player: Builder
    notes: str = ""  # private notebook
    seen: int = 0    # how much of the public event list this seat has been shown
    advice: list = field(default_factory=list)  # the bot's latest building advice


class GameContext:
    def __init__(self, spec, cfg, roster, ledger, client, log_path):
        self.spec, self.cfg, self.ledger = spec, cfg, ledger
        self.chat = spec["chat"]
        self.seats = {}
        for color, model in zip(COLORS, spec["seats"]):
            m = roster[model]
            llm = m.get("slug") is not None
            if not llm:
                agent = None
            elif cfg.offline:
                agent = MockAgent(model, spec["seed"] * 31 + COLORS.index(color))
            else:
                agent = OpenRouterAgent(model, m, cfg, ledger, client)
            player = Builder(color, cfg.ab_depth)
            player.llm = llm
            self.seats[color] = Seat(color, model, m["name"], llm, agent, player)
        self.game = Game([self.seats[c].player for c in COLORS], seed=spec["seed"])
        self.dice = random.Random(spec["seed"] * 7919 + 17)  # same dice sequence for every rotation/condition
        self.order = list(self.game.state.colors)  # seating = turn order
        self.board = export_board(self.game)
        self.edges = edge_index(self.board)
        self.hexes = hex_index(self.game)
        self.events, self.chat_log, self.deals = [], [], []
        self.public = []  # (text, {color: text only that seat sees instead})
        self.devs = {c: {"bought": [], "played": [], "blocked": []} for c in self.order}
        self.counter = CardCounter(self.order)
        self.moments, self.talks = set(), 0
        self.stop = False
        self.devs_started = False
        self.promises = PromiseBook(self)
        self.neg = Negotiator(self)
        self._log = open(log_path, "w", encoding="utf-8")

    # ── helpers ──────────────────────────────────────────────────
    def close(self):
        self._log.close()

    def seat(self, color):
        return self.seats[color]

    def snap(self, color):
        return {**snapshot(self.game.state, color), "goal": self.seats[color].player.goal, "devs": dev_hand(self.game.state, color)}

    def tell(self, text, private=None):
        """Add a line to what the table can see. private: color -> fuller text for that seat."""
        self.public.append((f"T{self.game.state.num_turns} {text}", {c: f"T{self.game.state.num_turns} {x}" for c, x in (private or {}).items()}))

    def color_by_name(self, name):
        name = str(name or "").strip().upper()
        return next((c for c in self.order if c.value == name), None)

    def idx(self, color):
        return None if color is None else self.order.index(color)

    def emit(self, type_, color, **kw):
        st = self.game.state
        ev = {"idx": len(self.events), "turn": st.num_turns, "type": type_, "p": self.idx(color)}
        for k, v in kw.items():
            if isinstance(v, Color):
                v = self.idx(v)
            if v is not None and v != "":
                ev[k] = v
        ev["s"] = {"players": [self.snap(c) for c in self.order], "robber": self.hexes[st.board.robber_coordinate],
                   "cur": self.idx(st.current_color())}
        self.events.append(ev)
        self._log.write(json.dumps(ev) + "\n")
        self._log.flush()
        return ev

    def say(self, color, msg, kind="chat"):
        self.chat_log.append(f"T{self.game.state.num_turns} {color.value}: {msg}")
        self.emit("chat", color, text=msg, via=kind)

    # ── engine events ────────────────────────────────────────────
    def log_record(self, rec, before):
        a, st = rec.action, self.game.state
        t = a.action_type
        if t in TRADE_TYPES:
            return None
        if t == ActionType.ROLL:
            dice = rec.result if isinstance(rec.result, tuple) else a.value
            if not self.devs_started:
                self.devs_started = True
                self.tell("starting hands: " + "; ".join(f"{c.value} {fmt(before['hands'][c])}" for c in self.order))
            if self.snap(a.color)["dev"] and self.robber_on(a.color):
                self.devs[a.color]["blocked"].append(st.num_turns)
            gains = []
            for c in self.order:
                h0, h1 = before["hands"][c], hand(st, c)
                g = {r: h1[r] - h0[r] for r in RES if h1[r] > h0[r]}
                if g:
                    gains.append(f"{c.value}: {fmt(g)}")
            self.tell(f"{a.color.value} rolled {sum(dice)}" + (f" ({'; '.join(gains)})" if gains else ""))
            self.emit("roll", a.color, dice=list(dice), roll=sum(dice), text=f"rolls {sum(dice)}")
            if sum(dice) != 7:
                self.emit("produce", a.color, text=" · ".join(gains) or "no production")
            return None
        if t in (ActionType.BUILD_SETTLEMENT, ActionType.BUILD_CITY, ActionType.BUILD_ROAD):
            what = {ActionType.BUILD_SETTLEMENT: "settlement", ActionType.BUILD_CITY: "city", ActionType.BUILD_ROAD: "road"}[t]
            kw = {"e": self.edges[tuple(sorted(a.value))]} if what == "road" else {"v": a.value}
            if not st.is_initial_build_phase:
                self.tell(f"{a.color.value} built a {what}" + ("" if what == "road" else f" on {node_name(self.game, a.value)}"))
            self.emit("build", a.color, what=what, setup=st.is_initial_build_phase or None, text=f"builds a {what}", **kw)
            if what == "settlement":
                self.promises.settled(a.color, a.value)
            return None
        if t == ActionType.MOVE_ROBBER:
            coord, victim = a.value
            tile = st.board.map.land_tiles[coord]
            line = f"{a.color.value} moved the robber to {(tile.resource or 'desert').lower()} {tile.number or ''}".strip()
            if victim and rec.result:
                card = str(rec.result).lower()
                full = f"{line} and stole 1 {card} from {victim.value} (only you two know which card)"
                self.tell(f"{line} and stole a card from {victim.value}", {a.color: full, victim: full})
            else:
                self.tell(line)
            self.emit("robber", a.color, hex=self.hexes[coord], victim=victim,
                      text=f"moves the robber to {(tile.resource or 'desert').lower()} {tile.number or ''}".strip())
            if victim is not None:
                self.emit("steal", a.color, victim=victim, text=f"steals a card from {victim.value}")
            self.promises.robber(a.color, coord, victim)
            if victim is not None:
                return ("robbed", victim, a.color)
            return None
        if t == ActionType.END_TURN:
            nxt = st.current_color()
            self.emit("turn", nxt, text=f"{nxt.value}'s turn")
            return None
        if t == ActionType.MARITIME_TRADE:
            gave = [r for r in a.value[:4] if r]
            self.tell(f"{a.color.value} traded {len(gave)} {gave[0].lower()} to the bank for 1 {a.value[4].lower()}")
            self.emit("bank", a.color, text=f"trades {len(gave)} {gave[0].lower()} -> 1 {a.value[4].lower()} with the bank")
            return None
        if t == ActionType.DISCARD_RESOURCE:
            self.tell(f"{a.color.value} discarded 1 {str(a.value).lower()}")
            self.emit("discard", a.color, text=f"discards {str(a.value).lower()}")
            return None
        if t == ActionType.BUY_DEVELOPMENT_CARD:
            card = str(rec.result).lower().replace("_", " ")
            self.devs[a.color]["bought"].append(st.num_turns)
            self.tell(f"{a.color.value} bought a development card", {a.color: f"you bought a development card: {card}"})
            self.emit("dev", a.color, text="buys a development card", card=card)
            return None
        if t.name.startswith("PLAY_"):
            label = t.name.replace("PLAY_", "").replace("_CARD", "").replace("_", " ").title()
            self.devs[a.color]["played"].append((label.lower(), st.num_turns))
            got = fmt({r: hand(st, a.color)[r] - before["hands"][a.color][r] for r in RES if hand(st, a.color)[r] > before["hands"][a.color][r]})
            self.tell(f"{a.color.value} played {label}" + ("" if got == "nothing" else f" and took {got}"))
            self.emit("dev", a.color, text=f"plays {label}")
        return None

    def robber_on(self, color):
        b = self.game.state.board
        return any(b.get_node_color(n) == color for n in b.map.tiles[b.robber_coordinate].nodes.values())

    def count_cards(self, rec, before):
        """Keep the background card counter in step with what the table saw."""
        a, after = rec.action, {c: hand(self.game.state, c) for c in self.order}
        if a.action_type == ActionType.MOVE_ROBBER and a.value[1] is not None and rec.result:
            self.counter.steal(a.value[1], a.color)
        else:
            self.counter.apply({c: {r: after[c][r] - before["hands"][c][r] for r in RES} for c in self.order})

    def new_moments(self):
        """[(text, player it is about)] for turning points not yet discussed."""
        s = {c: self.snap(c) for c in self.order}
        found = []

        def add(key, text, who):
            if key not in self.moments:
                self.moments.add(key)
                found.append((text, who))

        for c in self.order:
            vp = s[c]["publicVp"]
            if 8 <= vp < 10:
                add(("vp", c, vp), f"{c.value} is now on {vp} VP.", c)
        for award, field, floor, flag in (("Longest Road", "roadLen", 5, "road"), ("Largest Army", "knights", 3, "army")):
            holder = next((c for c in self.order if s[c][flag]), None)
            if holder:
                add((award, "held", holder), f"{holder.value} now holds {award}.", holder)
            need = max(floor, s[holder][field] + 1) if holder else floor
            for c in self.order:
                if c != holder and s[c][field] == need - 1:
                    # before anyone holds it, only the first player to get close is news
                    add((award, "near", c if holder else None, holder), f"{c.value} is one {'road' if flag == 'road' else 'knight'} away from {award}.", c)
        return found

    async def maybe_talk(self):
        found = self.new_moments()
        if not found or not self.chat or self.talks >= self.cfg.max_talks:
            return
        self.talks += 1
        text = " ".join(t for t, _ in found)
        who = {w for _, w in found}
        self.emit("moment", None, text=text)
        await self.neg.table_talk(text, who.pop() if len(who) == 1 else None)

    def awards(self, before):
        for c in self.order:
            s = self.snap(c)
            if s["army"] and not before["army"][c]:
                self.emit("award", c, text="takes Largest Army")
            if s["road"] and not before["road"][c]:
                self.emit("award", c, text="takes Longest Road")

    async def llm_move(self, color, state):
        """Robber and knight moves an LLM seat decides itself; None leaves the move to its bot."""
        acts = self.game.playable_actions
        types = {a.action_type for a in acts}
        if ActionType.MOVE_ROBBER in types:
            move = state.pop("target", None) or await self.neg.robber(color, knight=False)
            return next(a for a in acts if a.action_type == ActionType.MOVE_ROBBER and tuple(a.value) == move)
        turn = self.game.state.num_turns
        if ActionType.PLAY_KNIGHT_CARD in types and state.get("asked") != turn:  # once a turn, before the roll
            state["asked"] = turn
            move = await self.neg.robber(color, knight=True)
            if move is not None:
                state["target"] = move
                return next(a for a in acts if a.action_type == ActionType.PLAY_KNIGHT_CARD)
        return None

    # ── main loop ────────────────────────────────────────────────
    async def play(self):
        st = self.game.state
        self.emit("start", None, board=self.board, chat=self.chat, seed=self.spec["seed"], game=self.spec["id"],
                  players=[{"color": c.value, "model": self.seats[c].model, "name": self.seats[c].name,
                            "llm": self.seats[c].llm} for c in self.order],
                  text=f"Game start · seed {self.spec['seed']} · table chat {'ON' if self.chat else 'OFF'}")
        window_done, robber_state = -1, {}
        while self.game.winning_color() is None and st.num_turns < self.cfg.max_turns and not self.stop:
            color = st.current_color()
            if (st.current_prompt == ActionPrompt.PLAY_TURN and not st.is_resolving_trade
                    and not st.is_initial_build_phase and player_has_rolled(st, color)
                    and window_done != st.num_turns and self.seats[color].llm):
                window_done = st.num_turns
                await self.neg.open_floor(color)
                await self.neg.trade_window(color)
                self.neg.log_advice(color)
                continue
            seat = self.seats[color]
            action = await self.llm_move(color, robber_state) if seat.llm else None
            before = {"hands": {c: hand(st, c) for c in self.order},
                      "army": {c: self.snap(c)["army"] for c in self.order},
                      "road": {c: self.snap(c)["road"] for c in self.order}}
            if action is None:
                action = await asyncio.to_thread(seat.player.decide, self.game, self.game.playable_actions)
            if action.action_type == ActionType.ROLL:
                dice = (self.dice.randint(1, 6), self.dice.randint(1, 6))
                rec = self.game.execute(action, action_record=ActionRecord(action=action, result=dice))
            else:
                rec = self.game.execute(action)
            self.count_cards(rec, before)
            done = {ActionType.BUILD_SETTLEMENT: "settlement", ActionType.BUILD_CITY: "city",
                    ActionType.BUY_DEVELOPMENT_CARD: "dev"}.get(action.action_type)
            if done:
                seat.player.finished(done, action.value if done != "dev" else None)
            if self.snap(color)["road"]:
                seat.player.finished("road")
            if action.action_type == ActionType.BUILD_ROAD:
                seat.player.arrived(self.game)
            if action.action_type.name in ("PLAY_MONOPOLY", "PLAY_YEAR_OF_PLENTY", "PLAY_ROAD_BUILDING", "END_TURN"):
                seat.player.card = None
            follow = self.log_record(rec, before)
            self.awards(before)
            if follow and follow[0] == "robbed":
                _, victim, robber = follow
                broke = [p for p in self.promises.broken if p.to == victim and p.by == robber]
                self.promises.broken = [p for p in self.promises.broken if p not in broke]
                await self.neg.react(victim, f"{robber.value} just moved the robber onto you and stole a card."
                                     + "".join(f" On T{p.made} they had promised you {p.text}." for p in broke))
            await self.neg.broken_promises()
            if st.current_prompt != ActionPrompt.MOVE_ROBBER and self.game.winning_color() is None:
                await self.neg.replies()  # anyone named while the robber was being discussed
            if action.action_type == ActionType.END_TURN and self.game.winning_color() is None:
                self.promises.turn_over()
                await self.neg.settle_promises()
                await self.maybe_talk()
        win = self.game.winning_color()
        placing = sorted(self.order, key=lambda c: (-self.snap(c)["vp"], c != win))
        self.emit("win" if win else "system", win,
                  text=f"{win.value} ({self.seats[win].name}) wins on turn {st.num_turns}" if win else f"Stopped at turn {st.num_turns} without a winner")
        self.emit("end", win, winner=win, turns=st.num_turns, placing=[self.idx(c) for c in placing],
                  vps=[self.snap(c)["vp"] for c in self.order], complete=win is not None)
        return self.events[-1]
