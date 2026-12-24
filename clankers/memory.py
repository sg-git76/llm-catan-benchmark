"""Background card counter. Never shown to a model: it scores how well each model reads hidden hands.

Keeps every combination of hands consistent with public information, with its probability. Only
stolen cards are hidden, so each theft splits the possibilities and later play rules some out."""
from .observe import RES

ZERO = (0,) * len(RES)


class CardCounter:
    MAX = 3000

    def __init__(self, colors):
        self.colors = list(colors)
        self.worlds = {tuple(ZERO for _ in self.colors): 1.0}

    def apply(self, deltas):
        """deltas: color -> {resource: signed change}, all visible to the table."""
        if not any(any(d.values()) for d in deltas.values()):
            return
        new = {}
        for w, p in self.worlds.items():
            hands = tuple(tuple(n + deltas.get(c, {}).get(r, 0) for n, r in zip(h, RES)) for h, c in zip(w, self.colors))
            if all(n >= 0 for h in hands for n in h):
                new[hands] = new.get(hands, 0) + p
        self._set(new)

    def steal(self, victim, thief):
        v, t = self.colors.index(victim), self.colors.index(thief)
        new = {}
        for w, p in self.worlds.items():
            total = sum(w[v])
            for i, n in enumerate(w[v]):
                if n:
                    hands = [list(h) for h in w]
                    hands[v][i] -= 1
                    hands[t][i] += 1
                    key = tuple(map(tuple, hands))
                    new[key] = new.get(key, 0) + p * n / total
        self._set(new)

    def _set(self, worlds):
        if len(worlds) > self.MAX:
            worlds = dict(sorted(worlds.items(), key=lambda kv: -kv[1])[: self.MAX])
        s = sum(worlds.values())
        self.worlds = {w: p / s for w, p in worlds.items()} if s else {}

    def best_guess(self, viewer, own_hand):
        """Likeliest opponents' hands for someone who counts perfectly and knows their own hand."""
        i, mine = self.colors.index(viewer), tuple(own_hand[r] for r in RES)
        fits = {w: p for w, p in self.worlds.items() if w[i] == mine} or self.worlds
        if not fits:
            return None
        w = max(fits, key=fits.get)
        return {c: dict(zip(RES, h)) for c, h in zip(self.colors, w) if c != viewer}


def overlap(guess, truth):
    """Share of cards right, over all opponents: matched / max(cards guessed, cards held). None if nobody holds any."""
    hit = size = 0
    for c, h in truth.items():
        g = guess.get(c, {})
        hit += sum(min(g.get(r, 0), h[r]) for r in RES)
        size += max(sum(g.values()), sum(h.values()))
    return round(hit / size, 3) if size else None
