"""The bot's building advice, shown to LLMs as "instinct". Public information and the seat's own cards only.

Each goal is worth its points plus the cards it will still bring in before the game ends, less when it is
far away, less for the cards it takes. Nothing here looks at an opponent's hand or unplayed cards."""
from catanatron.models.enums import SETTLEMENT
from catanatron.state_functions import player_key

from . import orders
from .builder import dev_card_value
from .observe import RES, bank_rates, expansion, hand, node_name, pips, production, snapshot

PATIENCE = 0.85   # worth kept for each round of waiting
CARD = 0.08       # worth of one card spent
VARIETY = 2 / 36  # a resource you do not produce yet
FAR = 9           # rounds; beyond this a goal is not worth mentioning


def rounds_until(have, cost, per_round, rates):
    """Rounds until the hand should cover cost, spare cards going to the bank."""
    for q in range(FAR * 4 + 1):
        t = q / 4
        h = {r: have[r] + per_round[r] * t for r in RES}
        lack = sum(max(cost.get(r, 0) - h[r], 0) for r in RES)
        spare = sum(max(h[r] - cost.get(r, 0), 0) // rates[r] for r in RES)
        if lack <= spare + 0.25:
            return t
    return None


def build_instinct(game, color):
    """[(worth, plan step, rounds away, what it brings)] best first, one entry per goal."""
    st, m = game.state, game.state.board.map
    have, made, rates = hand(st, color), production(st, color, respect_robber=False), bank_rates(game, color)
    per_round = {r: 4 * n / 36 for r, n in made.items()}
    lead = max(snapshot(st, c)["publicVp"] for c in st.colors)
    left = 1.5 * max(10 - lead, 1)  # rough number of rounds still to play
    out = []

    def add(step, cost, points, cards, note):
        t = rounds_until(have, cost, per_round, rates)
        if t is not None:
            worth = points + cards * max(left - t, 0) / 5
            out.append((worth * PATIENCE ** t - CARD * sum(cost.values()), step, t, note))

    def yields(node):
        new, got = {}, 0
        for tile in m.adjacent_tiles[node]:
            if tile.resource:
                r = tile.resource.lower()
                new[r] = new.get(r, 0) + pips(tile.number)
                got += 4 * pips(tile.number) / 36
        return got, 4 * VARIETY * sum(not made[r] for r in new)

    if orders.possible(game, color, "settlement"):
        for d, n in expansion(game, color, 3):
            got, fresh = yields(n)
            cost = {r: k + (d if r in ("wood", "brick") else 0) for r, k in orders.PRICE["settlement"].items()}
            add(f"settlement at S{n}", cost, 1, got + fresh, node_name(game, n) + (f", {d} road{'s' if d > 1 else ''} away" if d else ""))
    if orders.possible(game, color, "city"):
        for n in st.buildings_by_color[color][SETTLEMENT]:
            add(f"city at S{n}", orders.PRICE["city"], 1, yields(n)[0], node_name(game, n))
    if orders.possible(game, color, "dev"):
        add("dev", orders.PRICE["dev"], dev_card_value(st, color) / 100, 0, "one development card")
    snaps = {c: snapshot(st, c) for c in st.colors}
    if not snaps[color]["road"]:
        n = max(5, max(s["roadLen"] for s in snaps.values()) + 1) - snaps[color]["roadLen"]
        if n <= st.player_state[f"{player_key(st, color)}_ROADS_AVAILABLE"] and n <= 3:
            add("road", {"wood": n, "brick": n}, 2, 0, f"{n} more road{'s' if n > 1 else ''} for Longest Road")
    return sorted(out, reverse=True)


def options(ranked, k=3):
    """The best few, at most two settlements and two cities, so the choice is a real one."""
    out, seen = [], {}
    for x in ranked:
        kind = x[1].split()[0]
        if seen.get(kind, 0) < (2 if kind in ("settlement", "city") else 1):
            seen[kind] = seen.get(kind, 0) + 1
            out.append(x)
    return out[:k]


def compare(plan, opts):
    """How a plan's first step relates to the advice: favourite, listed, own, auto or save."""
    if not plan:
        return "save"
    if plan[0] == "auto":
        return "auto"
    kind, node = orders.parse(plan[0])
    for i, (_, step, _, _) in enumerate(opts):
        if step == plan[0] or (node is None and orders.parse(step)[0] == kind):
            return "listed" if i else "favourite"
    return "own"
