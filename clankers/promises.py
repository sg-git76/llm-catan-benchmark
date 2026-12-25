"""Promises that come with a deal. Nothing enforces them: this only keeps the public record of who
promised what, and whether it was kept. The game can check three kinds by itself; for a promise in
free words, the player it was made to says whether it was kept."""
import re
from dataclasses import dataclass

KINDS = ("no_robber", "leave_spot", "no_trade_with", "other")
MAX_ROUNDS = 5


def clean_promise(raw, colors):
    """Model's promise -> (promise or None, problem or None). Unclear promises void the offer rather than being dropped."""
    if raw in (None, "", {}, [], "none", "null"):
        return None, None
    if not isinstance(raw, dict):
        return None, "promise not understood"
    kind = str(raw.get("kind") or "").strip().lower().replace(" ", "_")
    if kind not in KINDS:
        return None, "unknown kind of promise"
    try:
        rounds = min(max(int(raw.get("rounds") or 1), 1), MAX_ROUNDS)
    except (TypeError, ValueError):
        rounds = 1
    p = {"kind": kind, "rounds": rounds}
    if kind == "leave_spot":
        m = re.search(r"\d+", str(raw.get("spot") or ""))
        if not m or int(m[0]) > 53:
            return None, "the promise names no spot"
        p["spot"] = int(m[0])
    elif kind == "no_trade_with":
        name = str(raw.get("player") or "").strip().upper()
        if name not in colors:
            return None, "the promise names no player"
        p["player"] = name
    elif kind == "other":
        p["text"] = " ".join(str(raw.get("text") or "").split())[:120]
        if not p["text"]:
            return None, "the promise has no text"
    return p, None


def describe(p, to, until=None):
    """to: the player it is made to."""
    when = f"until T{until}" if until else f"for {p['rounds']} round{'s' * (p['rounds'] > 1)}"
    return {"no_robber": f"not to put the robber on {to} or steal from them {when}",
            "leave_spot": f"not to settle on S{p.get('spot')} {when}",
            "no_trade_with": f"not to trade with {p.get('player')} {when}",
            "other": f"\"{p.get('text')}\" ({when})"}[p["kind"]]


@dataclass
class Promise:
    id: int
    by: object
    to: object
    what: dict
    made: int
    until: int
    status: str = "open"  # open, kept, broken, unclear
    ended: int = 0

    @property
    def text(self):
        return describe(self.what, self.to.value, self.until)


class PromiseBook:
    def __init__(self, gctx):
        self.g, self.all, self.broken, self.due = gctx, [], [], []  # broken: not reacted to yet; due: waiting for a verdict

    @property
    def turn(self):
        return self.g.game.state.num_turns

    def open(self, by=None):
        return [p for p in self.all if p.status == "open" and by in (None, p.by)]

    def make(self, by, to, what):
        p = Promise(len(self.all) + 1, by, to, what, self.turn, self.turn + len(self.g.order) * what["rounds"])
        for old in self.open(by):  # the same promise again: the newer one counts
            if old.to == to and {**old.what, "rounds": 0} == {**what, "rounds": 0}:
                old.status, old.ended = "renewed", self.turn
        self.all.append(p)
        self.sync(by)
        self.g.tell(f"{by.value} promised {to.value} {p.text}")
        self.g.emit("promise", by, to=to, promise={**what, "id": p.id, "until": p.until}, text=f"promises {to.value} {p.text}")

    def end(self, p, status, said_by=None):
        p.status, p.ended = status, self.turn
        self.sync(p.by)
        verb = {"kept": "kept", "broken": "BROKE", "unclear": "let run out"}[status]
        line = f"{p.by.value} {verb} the promise to {p.to.value} {p.text}" + (f", says {said_by.value}" if said_by else "")
        self.g.tell(line)
        self.g.emit("promise_end", p.by, to=p.to, id=p.id, status=status, claim=bool(said_by) or None, text=line)
        if status == "broken" and not said_by:
            self.broken.append(p)

    def sync(self, color):
        """The bot stays off promised spots unless the model's plan names one: breaking a promise is always the model's choice."""
        self.g.seat(color).player.promised = {p.what["spot"] for p in self.open(color) if p.what["kind"] == "leave_spot"}

    # what happened in the game
    def robber(self, by, coord, victim):
        for p in self.open(by):
            if p.what["kind"] == "no_robber" and self.hits(p.to, coord, victim):
                self.end(p, "broken")

    def hits(self, color, coord, victim):
        b = self.g.game.state.board
        return victim == color or any(b.get_node_color(n) == color for n in b.map.tiles[coord].nodes.values())

    def breaks(self, by, coord, victim):
        """Whether this robber move would break an open promise."""
        return any(p.what["kind"] == "no_robber" and self.hits(p.to, coord, victim) for p in self.open(by))

    def settled(self, by, node):
        for p in self.open():
            if p.what["kind"] == "leave_spot" and p.what["spot"] == node:
                self.end(p, "broken" if p.by == by else "kept")

    def traded(self, a, b):
        for p in self.open():
            if p.what["kind"] == "no_trade_with" and (p.by, p.what["player"]) in ((a, b.value), (b, a.value)):
                self.end(p, "broken")

    def turn_over(self):
        for p in self.open():
            if self.turn > p.until and p not in self.due:
                if p.what["kind"] == "other":
                    self.due.append(p)
                else:
                    self.end(p, "kept")

    def lines(self, color):
        """The public record, as this player sees it."""
        name = lambda c: "YOU" if c == color else c.value
        said = lambda p: f"T{p.made} {name(p.by)} promised {name(p.to)} {p.text}"
        past = [p for p in self.all if p.status in ("kept", "broken", "unclear")][-10:]
        L = [f"- {said(p)}: still open" for p in self.open()]
        L += [f"- {said(p)}: {p.status.upper() if p.status == 'broken' else p.status}, T{p.ended}" for p in past]
        named = {int(s.rsplit("S", 1)[1]) for s in self.g.seat(color).player.plan if s.startswith("settlement at S")}
        for s in sorted(self.g.seat(color).player.promised):
            L.append(f"  Your plan names S{s}, which you promised to leave alone. Your bot follows the plan." if s in named
                     else f"  Your bot stays off S{s}, as you promised, unless your plan names it.")
        return L
