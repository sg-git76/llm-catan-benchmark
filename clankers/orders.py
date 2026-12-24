"""Carrying out an LLM's plan to the letter. The bot fills in details the plan leaves open, but never
spends cards an earlier step needs, never settles a spot the model ruled out, never plays a development
card on its own, and does nothing beyond the plan unless the plan says "auto"."""
import re

from catanatron.models.board import STATIC_GRAPH
from catanatron.models.enums import SETTLEMENT, ActionPrompt, ActionType as T
from catanatron.state_functions import get_longest_road_length, player_has_rolled, player_key

from .observe import COST, RES, bank_rates, expansion, hand, node_pips

MAX_STEPS = 5
_STEP = re.compile(r"(settlement|city|road|dev|auto)(?:\s+(?:at\s+|to\s+|on\s+|towards?\s+)?S?(\d+)\b(?:\s.*)?)?", re.I)
PRICE = {**{k: COST[k] for k in ("road", "settlement", "city")}, "dev": COST["dev card"]}
CARDS = {"monopoly": T.PLAY_MONOPOLY, "year of plenty": T.PLAY_YEAR_OF_PLENTY, "road building": T.PLAY_ROAD_BUILDING}
BUILDS = {T.BUILD_ROAD: "road", T.BUILD_SETTLEMENT: "settlement", T.BUILD_CITY: "city", T.BUY_DEVELOPMENT_CARD: "dev"}


def parse(step):
    """'settlement at S13' -> ('settlement', 13)"""
    kind, _, rest = step.partition(" ")
    return kind, int(rest.rsplit("S", 1)[1]) if rest else None


def clean_plan(raw):
    """Model's plan -> (list of valid steps, steps not understood), or None if it gave no plan (keeps the old one)."""
    if isinstance(raw, str):
        raw = re.split(r">|,", raw)
    if not isinstance(raw, list):
        return None
    out, bad = [], []
    for x in raw:
        if bad:  # never spend cards on later steps when an earlier one is unclear
            bad.append(str(x).strip()[:60])
            continue
        m = _STEP.fullmatch(str(x).strip())
        if m:
            kind, node = m[1].lower(), m[2] if m[1].lower() not in ("dev", "auto") else None
            out.append(kind + (f" {'to' if kind == 'road' else 'at'} S{int(node)}" if node else ""))
        else:
            bad.append(str(x).strip()[:60])
    return out[:MAX_STEPS], bad + out[MAX_STEPS:]


def clean_spots(raw):
    """['S13', 7] -> {13, 7}, or None to keep the old list."""
    return {int(n) for x in raw for n in re.findall(r"\d+", str(x))[:1]} if isinstance(raw, list) else None


def distances(game, color):
    """{node: roads still needed} over everything this player could still reach."""
    b = game.state.board
    dist = {n: 0 for part in b.connected_components[color] for n in part}
    frontier = list(dist)
    while frontier:
        nxt = []
        for n in frontier:
            if b.is_enemy_node(n, color):
                continue
            for m in STATIC_GRAPH.neighbors(n):
                if m not in dist and m in b.map.land_nodes and b.get_edge_color((n, m)) is None:
                    dist[m] = dist[n] + 1
                    nxt.append(m)
        frontier = nxt
    return dist


def possible(game, color, step):
    """Whether a step can still be carried out at some point."""
    kind, node = parse(step)
    st, k = game.state, player_key(game.state, color)
    if kind == "settlement":
        return st.player_state[f"{k}_SETTLEMENTS_AVAILABLE"] > 0 and (
            node is None or (node in st.board.board_buildable_ids and node in distances(game, color)))
    if kind == "city":
        own = st.buildings_by_color[color][SETTLEMENT]
        return st.player_state[f"{k}_CITIES_AVAILABLE"] > 0 and (bool(own) if node is None else node in own)
    if kind == "road":
        return st.player_state[f"{k}_ROADS_AVAILABLE"] > 0 and (node is None or node in distances(game, color))
    return kind == "auto" or bool(st.development_listdeck)


def _toward(game, color, node, roads):
    """The roads that bring the player one step closer to node."""
    b, now = game.state.board, distances(game, color).get(node)
    out = []
    for a in roads:
        g = game.copy()
        g.state.board.build_road(color, a.value)
        if distances(g, color).get(node, 99) < now:
            out.append(a)
    return out


def _target(game, color, avoid):
    """Spot to head for when the plan only says "settlement"."""
    for reach in (3, 6):
        spots = [(node_pips(game, n) - 4 * d, n) for d, n in expansion(game, color, reach) if n not in avoid]
        if spots:
            return max(spots)[1]
    return None


def _longer(game, color, roads):
    now, out = get_longest_road_length(game.state, color), []
    for a in roads:
        g = game.copy()
        g.state.board.build_road(color, a.value)
        if g.state.board.road_lengths[color] > now:
            out.append(a)
    return out or roads


def needs(game, color, step, avoid):
    """(cards the whole step still takes, next thing to build, spot it is heading for)"""
    kind, node = parse(step)
    if kind == "settlement":
        dist = distances(game, color)
        if node is None and any(d == 0 and n not in avoid for d, n in expansion(game, color, 0)):
            return PRICE["settlement"], "settlement", None
        node = node if node is not None else _target(game, color, avoid)
        if node is None:
            return None, None, None
        d = dist[node]
        return {r: n + (d if r in ("wood", "brick") else 0) for r, n in PRICE["settlement"].items()}, "road" if d else "settlement", node
    if kind == "road" and node is not None:
        d = distances(game, color)[node]
        return {"wood": d, "brick": d}, "road", node
    return PRICE[kind], kind, node


def wins(game, color, acts):
    """Moves that win on the spot, directly or after one bank trade."""
    st = game.state
    if st.player_state[f"{player_key(st, color)}_ACTUAL_VICTORY_POINTS"] < game.vps_to_win - 2:
        return []

    def direct(g, options):
        out = []
        for a in options:
            if a.action_type in (T.BUILD_ROAD, T.BUILD_SETTLEMENT, T.BUILD_CITY):
                g2 = g.copy()
                g2.execute(a)
                if g2.winning_color() == color:
                    out.append(a)
        return out
    now = direct(game, acts)
    if now:
        return now
    out = []
    for a in acts:
        if a.action_type == T.MARITIME_TRADE:
            g = game.copy()
            g.execute(a)
            if direct(g, g.playable_actions):
                out.append(a)
    return out


def _bank(acts, spare, lack):
    """Bank trades that turn spare cards into missing ones."""
    out = []
    for a in acts:
        if a.action_type == T.MARITIME_TRADE:
            given = [r.lower() for r in a.value[:4] if r]
            if spare.get(given[0], 0) >= len(given) and a.value[4].lower() in lack:
                out.append(a)
    if not out:
        return out
    size = lambda a: sum(r is not None for r in a.value[:4])
    best = {}
    for a in out:  # never pay more than the best rate
        best[a.value[0]] = min(best.get(a.value[0], 9), size(a))
    return [a for a in out if size(a) == best[a.value[0]]]


def allowed(game, color, plan, avoid, card=None):
    """The legal moves that carry out the plan right now. The bot picks among them if there are several."""
    st, acts = game.state, game.playable_actions
    if len(acts) == 1 or st.is_initial_build_phase or st.current_prompt == ActionPrompt.MOVE_ROBBER:
        return acts
    h = hand(st, color)
    live = [s for s in plan if possible(game, color, s)]

    if st.current_prompt == ActionPrompt.DISCARD:  # give up what the plan needs least
        want = []
        for s in live:
            cost = None if s == "auto" else needs(game, color, s, avoid)[0]
            if cost:
                want.append(cost)
        if not want and "auto" in live:
            return acts
        for upto in range(len(want), -1, -1):
            spare = {r: h[r] - sum(c.get(r, 0) for c in want[:upto]) for r in RES if h[r]}
            if max(spare.values()) > 0:
                return [a for a in acts if spare.get(a.value.lower()) == max(spare.values())]
        return acts

    roads = [a for a in acts if a.action_type == T.BUILD_ROAD]
    if st.is_road_building:  # two free roads: spend them on the first step that wants a road
        for s in live:
            kind, node = parse(s)
            if kind == "settlement":
                node = needs(game, color, s, avoid)[2]
            if kind in ("settlement", "road"):
                pick = _toward(game, color, node, roads) if node is not None else _longer(game, color, roads) if kind == "road" else []
                if pick:
                    return pick
        return _longer(game, color, roads)

    cards = set(CARDS.values()) | {T.PLAY_KNIGHT_CARD}
    if not player_has_rolled(st, color):
        return [a for a in acts if a.action_type not in cards]
    win = wins(game, color, acts)
    if win:
        return win
    if card:
        name, picks = card
        play = [a for a in acts if a.action_type == CARDS[name]]
        exact = [a for a in play if not picks or sorted(r.lower() for r in ([a.value] if isinstance(a.value, str) else a.value or ())) == sorted(picks)]
        if play:
            return exact or play

    acts = [a for a in acts if a.action_type not in cards and not (a.action_type == T.BUILD_SETTLEMENT and a.value in avoid)]
    end = [a for a in acts if a.action_type == T.END_TURN]
    free, partial = dict(h), None
    rates = bank_rates(game, color)
    for s in live:
        if s == "auto":  # the bot judges for itself, with cards no earlier step needs
            def fits(a):
                if a.action_type == T.MARITIME_TRADE:
                    given = [r.lower() for r in a.value[:4] if r]
                    return free[given[0]] >= len(given)
                return a.action_type not in BUILDS or all(free[r] >= n for r, n in PRICE[BUILDS[a.action_type]].items())
            return [a for a in acts if fits(a)]
        cost, what, node = needs(game, color, s, avoid)
        if not cost:
            continue
        if all(free[r] >= n for r, n in PRICE[what].items()):
            pick = [a for a in acts if BUILDS.get(a.action_type) == what and (what == "road" or node is None or a.value == node)]
            if what == "road" and pick:
                pick = _toward(game, color, node, pick) if node is not None else _longer(game, color, pick)
            if pick:
                return pick
        spare = {r: free[r] - cost.get(r, 0) for r in RES}
        lack = {r: n - free[r] for r, n in PRICE[what].items() if free[r] < n}
        if lack and sum(max(n, 0) // rates[r] for r, n in spare.items()) >= sum(lack.values()):
            trades = _bank(acts, spare, lack)
            if trades:
                return trades
        if partial is None:
            partial = {r for r, n in cost.items() if free[r] < n}
        free = {r: max(free[r] - cost.get(r, 0), 0) for r in RES}
    # nothing can be finished: stop, or swap cards no step needs for one the first unfinished step does
    return end + (_bank(acts, free, partial) if partial else [])
