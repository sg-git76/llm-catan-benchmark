"""The bot that plays every move for a seat: Catanatron's AlphaBeta with three changes.

1. Development cards have a value that depends on the situation: what could still be drawn, the race
   for Largest Army, and what the same cards could build instead. (Stock scores a card at about
   nothing, so it almost never buys.) It uses public information and the seat's own cards only.
2. The robber weighs all opponents, leaders most (stock only looks at the next player in turn order).
3. For LLM seats it never plays a knight or moves the robber by itself: the LLM decides, and sees
   `robber_instinct` as advice.
4. For LLM seats `orders.py` limits it to moves that carry out the LLM's plan. It only picks among them,
   for example which road or which bank trade."""
from catanatron.features import build_production_features
from catanatron.models.enums import Action, ActionType
from catanatron.players.minimax import AlphaBetaPlayer
from catanatron.players.value import DEFAULT_WEIGHTS, base_fn, value_production
from catanatron.state_functions import (get_dev_cards_in_hand, get_longest_road_length, get_played_dev_cards,
                                        get_visible_victory_points, player_key, player_num_dev_cards)

from . import orders

KNIGHT_VALUE = 5     # small extra for playing a knight rather than holding it
LEAN = 200           # strength of the plan's first step; a point is worth far more
LATER = 50           # strength of later steps
ROAD_LEAN = 3000     # per road of length: beats opening one more spot, not reaching better production
NEAR = 40            # keeping cards that are one short of a settlement or city
DECK = {"KNIGHT": 14, "VICTORY_POINT": 5, "YEAR_OF_PLENTY": 2, "MONOPOLY": 2, "ROAD_BUILDING": 2}

_base = base_fn(DEFAULT_WEIGHTS)
_production = build_production_features(True)


def dev_card_value(state, color):
    """Expected worth of buying one card now, from what this seat can know."""
    unseen = {c: n - get_dev_cards_in_hand(state, color, c)
              - (0 if c == "VICTORY_POINT" else sum(get_played_dev_cards(state, x, c) for x in state.colors))
              for c, n in DECK.items()}
    total = sum(unseen.values())
    if total <= 0:
        return 0
    ps, k = state.player_state, player_key(state, color)

    # a victory point card is worth most when it could end the game
    point = {9: 400, 8: 160}.get(ps[f"{k}_ACTUAL_VICTORY_POINTS"], 80)

    # a knight is worth most when it takes Largest Army, or defends it
    played = {c: get_played_dev_cards(state, c, "KNIGHT") for c in state.colors}
    mine = played[color] + get_dev_cards_in_hand(state, color, "KNIGHT")
    rivals = max(n for c, n in played.items() if c != color)
    knight = 25
    if ps[f"{k}_HAS_ARMY"]:
        knight += 40 if rivals >= mine - 1 else 0
    else:
        knight += {1: 80, 2: 30}.get(max(3, rivals + 1) - mine, 0)
        if rivals >= 2 and mine >= 1:  # someone else is about to take it, or has it
            knight += 15
    other = 40
    return (unseen["VICTORY_POINT"] * point + unseen["KNIGHT"] * knight
            + (total - unseen["VICTORY_POINT"] - unseen["KNIGHT"]) * other) / total


def value(game, color, plan=(), dev=40):
    """Position value for `color`. dev: worth of one development card, fixed at the start of a decision."""
    st = game.state
    ps, k = st.player_state, player_key(st, color)
    held, knights = player_num_dev_cards(st, color), get_played_dev_cards(st, color, "KNIGHT")
    v = _base(game, color) - DEFAULT_WEIGHTS["hand_devs"] * held - DEFAULT_WEIGHTS["army_size"] * knights

    if plan:
        dev = LEAN if plan[0] == "dev" else dev if "dev" in plan else 0
    v += dev * (held + get_played_dev_cards(st, color)) + KNIGHT_VALUE * knights

    # robber and blocking: weigh every opponent, leaders most
    sample = _production(game, color)
    i = st.colors.index(color)
    vps = [get_visible_victory_points(st, c) ** 2 + 1 for c in st.colors[i + 1:] + st.colors[:i]]
    w = DEFAULT_WEIGHTS["enemy_production"]
    v -= w * value_production(sample, "P1", False)
    v += w * sum(x * value_production(sample, f"P{j}", False) for j, x in enumerate(vps, 1)) / sum(vps)

    # what the hand is short of, counted only if there is somewhere to build
    h = {r: ps[f"{k}_{r}_IN_HAND"] for r in ("WOOD", "BRICK", "SHEEP", "WHEAT", "ORE")}
    short = {"settlement": sum(h[r] == 0 for r in ("WOOD", "BRICK", "SHEEP", "WHEAT")),
             "city": max(2 - h["WHEAT"], 0) + max(3 - h["ORE"], 0)}
    size = {"settlement": 4, "city": 5}
    b = st.buildings_by_color[color]
    possible = {"settlement": ps[f"{k}_SETTLEMENTS_AVAILABLE"] > 0 and bool(st.board.buildable_node_ids(color)),
                "city": ps[f"{k}_CITIES_AVAILABLE"] > 0 and bool(b["SETTLEMENT"])}
    for what in ("settlement", "city"):
        share = short[what] / size[what]
        if not possible[what]:
            v += DEFAULT_WEIGHTS["hand_synergy"] / 2 * share  # undo the stock urge to save for it
            if what == "city":
                continue
        elif short[what] == 1:
            v += NEAR
        elif short[what] == 0:
            v += 2 * NEAR
        if what in plan:  # a settlement can be saved for while the road to it is still missing
            v -= (LEAN if plan[0] == what else LATER) * share
    if "road" in plan:
        first = plan[0] == "road"
        v += (ROAD_LEAN if first else LATER) * get_longest_road_length(st, color)
        v -= (LEAN if first else 0) * sum(h[r] == 0 for r in ("WOOD", "BRICK")) / 2
    return v


def robber_instinct(game, color, plan=(), knight=False):
    """Every legal robber move as (value, tile coordinate, victim), best first, and the value of not moving it.

    Uses public information and the seat's own hand only. The normal search is not used here: how it
    rates a theft depends on which resources the victim really holds, which would leak them."""
    dev = dev_card_value(game.state, color)
    now = value(game, color, plan, dev)
    if knight:
        game = game.copy()
        game.execute(Action(color, ActionType.PLAY_KNIGHT_CARD, None))
    st = game.state
    k = player_key(st, color)
    out, seen = [], {}
    for a in game.playable_actions:
        if a.action_type != ActionType.MOVE_ROBBER:
            continue
        coord, victim = a.value
        if coord not in seen:
            g = game.copy()
            g.state.board.robber_coordinate = coord
            plain, stolen = value(g, color, plan, dev), 0
            for r in ("WOOD", "BRICK", "SHEEP", "WHEAT", "ORE"):  # the card is unknown: average over all five
                g.state.player_state[f"{k}_{r}_IN_HAND"] += 1
                stolen += value(g, color, plan, dev) / 5
                g.state.player_state[f"{k}_{r}_IN_HAND"] -= 1
            seen[coord] = plain, stolen
        out.append((seen[coord][1 if victim else 0], coord, victim))

    def tie(o):  # same tile: rob the one with more points, then more cards
        v = o[2]
        return (get_visible_victory_points(st, v), sum(st.player_state[f"{player_key(st, v)}_{r}_IN_HAND"] for r in ("WOOD", "BRICK", "SHEEP", "WHEAT", "ORE"))) if v else (0, 0)
    return sorted(out, key=lambda o: (o[0], tie(o)), reverse=True), now


class Builder(AlphaBetaPlayer):
    use_value_function = True
    llm = False  # True: an LLM gives the orders, and the bot only picks among moves that carry them out

    def __init__(self, color, depth=2):
        super().__init__(color, AlphaBetaPlayer.Params(depth=depth))
        self.plan, self.avoid, self.card = ["auto"], set(), None  # card: (name, resources) to play this turn
        self.promised = set()  # spots promised to be left alone (promises.py)
        self.unread = []  # steps of the last plan that made no sense: skipped, and the LLM is told
        self._dev, self._root = 40, None

    @property
    def goal(self):
        return " > ".join(self.plan) or "save"

    def status(self, game):
        """The plan as the LLM sees it, with steps that can no longer be done marked."""
        steps = [s if orders.possible(game, self.color, s) else s + " (NOT POSSIBLE, skipped)" for s in self.plan]
        note = f". Left out, because a step was not understood (name spots like S13): {', '.join(self.unread)}" if self.unread else ""
        return (" > ".join(steps) or "[] (build nothing)") + note

    @property
    def kinds(self):
        """The plan without spots, for scoring positions; empty when the bot judges for itself."""
        return [k for k in (orders.parse(s)[0] for s in self.plan) if k != "auto"]

    def finished(self, kind, node=None):
        """Cross off the step just done: the one naming this spot, else the first open one of its kind."""
        for step in ([f"{kind} at S{node}"] if node is not None else []) + [kind]:
            if step in self.plan:
                self.plan.remove(step)
                return

    def arrived(self, game):
        """Cross off roads that have reached the spot they were for."""
        if any(s.startswith("road to") for s in self.plan):
            dist = orders.distances(game, self.color)
            self.plan = [s for s in self.plan if not (s.startswith("road to") and dist.get(orders.parse(s)[1]) == 0)]

    def get_actions(self, game):
        acts = super().get_actions(game)
        if self._root is not None and len(game.state.action_records) == self._root:
            return self._allowed
        if self.llm and len(acts) > 1 and game.state.current_color() == self.color:
            acts = [a for a in acts if a.action_type != ActionType.PLAY_KNIGHT_CARD] or acts
        return acts

    def decide(self, game, playable_actions):
        self._dev = dev_card_value(game.state, self.color)
        if not self.llm:
            return super().decide(game, playable_actions)
        named = {orders.parse(s)[1] for s in self.plan if s.startswith("settlement at")}
        self._allowed = orders.allowed(game, self.color, self.plan, self.avoid | (self.promised - named), self.card)
        if len(self._allowed) == 1:
            return self._allowed[0]
        self._root = len(game.state.action_records)
        try:
            return super().decide(game, self._allowed)
        finally:
            self._root = None

    def value_function(self, game, p0_color):
        return value(game, p0_color, self.kinds, self._dev)
