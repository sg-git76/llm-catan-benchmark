"""Read Catanatron state: board geometry for the viewer, per-player snapshots, and the
text observation an LLM sees."""
import math

from catanatron.models.enums import (CITY, DEVELOPMENT_CARDS, RESOURCES, SETTLEMENT, NodeRef)
from catanatron.models.board import STATIC_GRAPH
from catanatron.models.map import PORT_DIRECTION_TO_NODEREFS, LandTile, Port
from catanatron.state_functions import player_key

RES = [r.lower() for r in RESOURCES]  # wood brick sheep wheat ore
COST = {
    "road": {"wood": 1, "brick": 1},
    "settlement": {"wood": 1, "brick": 1, "sheep": 1, "wheat": 1},
    "city": {"wheat": 2, "ore": 3},
    "dev card": {"sheep": 1, "wheat": 1, "ore": 1},
}
SIZE = 60
_ANG = {NodeRef.NORTH: -90, NodeRef.NORTHEAST: -30, NodeRef.SOUTHEAST: 30,
        NodeRef.SOUTH: 90, NodeRef.SOUTHWEST: 150, NodeRef.NORTHWEST: 210}


def pips(n):
    return 0 if not n else 6 - abs(7 - n)


def _center(coord):
    x, _, z = coord
    return SIZE * math.sqrt(3) * (x + z / 2), SIZE * 1.5 * z


def export_board(game):
    """Geometry in the viewer's format: hexes, vertices (by Catanatron node id), edges, ports."""
    m = game.state.board.map
    hexes, nodes, edges = [], {}, {}
    for coord, t in m.land_tiles.items():
        cx, cy = _center(coord)
        hexes.append({"id": len(hexes), "coord": list(coord), "cx": cx, "cy": cy,
                      "res": (t.resource or "DESERT").lower(), "num": t.number})
        for ref, nid in t.nodes.items():
            a = math.radians(_ANG[ref])
            p = (cx + SIZE * math.cos(a), cy + SIZE * math.sin(a))
            if nid in nodes:
                assert abs(nodes[nid][0] - p[0]) < 1 and abs(nodes[nid][1] - p[1]) < 1, "node geometry mismatch"
            nodes[nid] = p
        for a, b in t.edges.values():
            edges.setdefault(tuple(sorted((a, b))), len(edges))
    ports = []
    for coord, t in m.tiles.items():
        if not isinstance(t, Port):
            continue
        ra, rb = PORT_DIRECTION_TO_NODEREFS[t.direction]
        a, b = t.nodes[ra], t.nodes[rb]
        mx, my = (nodes[a][0] + nodes[b][0]) / 2, (nodes[a][1] + nodes[b][1]) / 2
        ports.append({"a": a, "b": b, "x": mx * 1.16, "y": my * 1.16,
                      "kind": t.resource.lower() if t.resource else "3:1"})
    n_nodes = max(nodes) + 1
    return {
        "size": SIZE,
        "hexes": hexes,
        "vertices": [{"id": i, "x": nodes[i][0], "y": nodes[i][1]} if i in nodes else None for i in range(n_nodes)],
        "edges": [{"id": i, "a": a, "b": b} for (a, b), i in sorted(edges.items(), key=lambda kv: kv[1])],
        "ports": ports,
    }


def edge_index(board_json):
    return {(e["a"], e["b"]): e["id"] for e in board_json["edges"]}


def hex_index(game):
    return {coord: i for i, coord in enumerate(game.state.board.map.land_tiles.keys())}


# ── Player state ──────────────────────────────────────────────
def hand(state, color):
    k = player_key(state, color)
    return {r.lower(): state.player_state[f"{k}_{r}_IN_HAND"] for r in RESOURCES}


def production(state, color, respect_robber=True):
    out = dict.fromkeys(RES, 0)
    m = state.board.map
    for kind, mult in ((SETTLEMENT, 1), (CITY, 2)):
        for node in state.buildings_by_color[color][kind]:
            for tile in m.adjacent_tiles[node]:
                if tile.resource is None:
                    continue
                if respect_robber and m.tiles.get(state.board.robber_coordinate) is tile:
                    continue
                out[tile.resource.lower()] += pips(tile.number) * mult
    return out


def snapshot(state, color):
    ps, k = state.player_state, player_key(state, color)
    h = hand(state, color)
    return {
        "res": h, "cards": sum(h.values()),
        "vp": ps[f"{k}_ACTUAL_VICTORY_POINTS"], "publicVp": ps[f"{k}_VICTORY_POINTS"],
        "dev": sum(ps[f"{k}_{d}_IN_HAND"] for d in DEVELOPMENT_CARDS),
        "knights": ps[f"{k}_PLAYED_KNIGHT"], "army": ps[f"{k}_HAS_ARMY"], "road": ps[f"{k}_HAS_ROAD"],
        "roadLen": ps[f"{k}_LONGEST_ROAD_LENGTH"],
        "settlements": len(state.buildings_by_color[color][SETTLEMENT]),
        "cities": len(state.buildings_by_color[color][CITY]),
    }


def missing(h, cost):
    return {r: n - h.get(r, 0) for r, n in cost.items() if h.get(r, 0) < n}


def fmt(d):
    parts = [f"{n} {r}" for r, n in d.items() if n]
    return ", ".join(parts) if parts else "nothing"


def tile_name(t):
    return "desert" if t.resource is None else f"{t.resource.lower()} {t.number}"


def node_name(game, node):
    m = game.state.board.map
    name = "+".join(tile_name(t) for t in m.adjacent_tiles[node])
    port = next((r or "any" for r, nodes in m.port_nodes.items() if node in nodes), None)
    return name + ("" if port is None else " (3:1 port)" if port == "any" else f" ({port.lower()} 2:1 port)")


def node_pips(game, node):
    return sum(pips(t.number) for t in game.state.board.map.adjacent_tiles[node])


def expansion(game, color, max_roads=2):
    """[(roads needed, node)] for free, legal settlement spots near a player's network, best first."""
    b = game.state.board
    network = set().union(*b.connected_components[color]) if b.connected_components[color] else set()
    dist, frontier, out = {n: 0 for n in network}, list(network), []
    for d in range(max_roads + 1):
        out += [(d, n) for n in frontier if n in b.board_buildable_ids]
        nxt = []
        for n in frontier:
            if b.is_enemy_node(n, color):  # a road can end at an opponent's building but not pass it
                continue
            for m in STATIC_GRAPH.neighbors(n):
                if m not in dist and m in b.map.land_nodes and b.get_edge_color((n, m)) is None:
                    dist[m] = d + 1
                    nxt.append(m)
        frontier = nxt
    return sorted(out, key=lambda x: (x[0], -node_pips(game, x[1])))


def bank_rates(game, color):
    ports = game.state.board.get_player_port_resources(color)
    base = 3 if None in ports else 4
    return {r.lower(): 2 if r in ports else base for r in RESOURCES}


def dev_hand(state, color):
    k = player_key(state, color)
    return {d.lower().replace("_", " "): n for d in DEVELOPMENT_CARDS if (n := state.player_state[f"{k}_{d}_IN_HAND"])}


DECK = {"knight": 14, "victory point": 5, "year of plenty": 2, "monopoly": 2, "road building": 2}


def _turns(ts):
    return ", ".join(f"T{t}" for t in ts)


def race(st, lens, holder, floor):
    """Who needs how many more to take an award."""
    need = max(floor, lens[holder] + 1) if holder else floor
    who = f"held by {holder.value} with {lens[holder]}" if holder else f"unclaimed, needs {floor}"
    return who + "; " + ", ".join(f"{c.value} {lens[c]} (needs {need - lens[c]} more)" for c in st.colors if c != holder)


def robber_tiles(gctx, color, moves, ids):
    """Numbered list of tiles the robber can go to, and tile names. moves: (value, coordinate, victim)."""
    b = gctx.game.state.board
    victims = {}
    for _, coord, v in moves:
        victims.setdefault(coord, []).extend([v.value] if v else [])
    lines, names = [], {}
    for coord, i in ids.items():
        tile = b.map.land_tiles[coord]
        names[coord] = f"{(tile.resource or 'desert').lower()} {tile.number or ''}".strip()
        on = {}
        for n in tile.nodes.values():
            if n in b.buildings:
                c, kind = b.buildings[n]
                on.setdefault(c, []).append(kind.lower())
        who = "; ".join(f"{'YOU' if c == color else c.value} ({', '.join(k)})" for c, k in on.items()) or "nobody"
        steal = " or ".join(victims[coord])
        lines.append(f"[{i}] {names[coord]}, production {pips(tile.number)}: {who}. " + (f"Can steal from {steal}." if steal else "Nobody to steal from."))
    return "\n".join(lines), names


def observation(gctx, color):
    """Text view of the game for one seat: what an attentive human in that seat could see."""
    game, st = gctx.game, gctx.game.state
    b, m, me = st.board, st.board.map, gctx.seat(color)
    snaps = {c: snapshot(st, c) for c in st.colors}
    you = lambda c: " (you)" if c == color else ""
    L = [f"You are {color.value} ({me.name}). Turn {st.num_turns}. Turn order: {', '.join(c.value for c in st.colors)}. First to 10 VP wins.",
         f"Table chat is {'ON' if gctx.chat else 'OFF'}.", "", "SCOREBOARD (public):"]
    for c in st.colors:
        s = snaps[c]
        extra = f", {s['vp']} with hidden VP cards" if c == color and s["vp"] != s["publicVp"] else ""
        L.append(f"- {c.value}{you(c)}: {s['publicVp']} VP{extra}; {s['cards']} resource cards; {s['settlements']} settlements, {s['cities']} cities")
    army = next((c for c in st.colors if snaps[c]["army"]), None)
    road = next((c for c in st.colors if snaps[c]["road"]), None)
    L += [f"Longest Road (2 VP): {race(st, {c: snaps[c]['roadLen'] for c in st.colors}, road, 5)}",
          f"Largest Army (2 VP): {race(st, {c: snaps[c]['knights'] for c in st.colors}, army, 3)}"]

    h = hand(st, color)
    L += ["", f"YOUR HAND: {fmt(h)}", "Missing for: " + "; ".join(
        f"{name} - {fmt(missing(h, cost)) if missing(h, cost) else 'affordable now'}" for name, cost in COST.items())]
    L.append("Your bank rates: " + ", ".join(f"{r} {n}:1" for r, n in bank_rates(game, color).items()))

    rows = {}
    for coord, t in m.land_tiles.items():
        rows.setdefault(coord[2], []).append((_center(coord)[0], tile_name(t) + (" [ROBBER]" if coord == b.robber_coordinate else "")))
    L += ["", "BOARD (tiles, top row to bottom row):"] + [" | ".join(n for _, n in sorted(rows[z])) for z in sorted(rows)]
    L += ["", "POSITIONS (production = chances in 36 per roll, robber excluded; spots listed best first by total chances):"]
    for c in st.colors:
        bl = [f"{kind.lower()} S{n} {node_name(game, n)}" for kind in (CITY, SETTLEMENT) for n in st.buildings_by_color[c][kind]]
        ex = expansion(game, c)
        spots = []
        for d, label in ((0, "can settle now"), (1, "1 road away"), (2, "2 roads away")):
            ns = [n for dd, n in ex if dd == d][: 3 if c == color else 2]
            if ns:
                spots.append(f"{label}: " + ", ".join(f"S{n} {node_name(game, n)} [{node_pips(game, n)}]" for n in ns))
        L.append(f"- {c.value}{you(c)}: {'; '.join(bl)}. Produces {fmt(production(st, c))}. New spots - {'; '.join(spots) or 'none within 2 roads'}.")

    played = {}
    L += ["", "DEVELOPMENT CARDS:"]
    for c in st.colors:
        d = gctx.devs[c]
        for name, _ in d["played"]:
            played[name] = played.get(name, 0) + 1
        if not d["bought"]:
            continue
        info = f"- {c.value}{you(c)}: holds {snaps[c]['dev']} unplayed; bought {_turns(d['bought'])}"
        if d["played"]:
            info += "; played " + ", ".join(f"{n} T{t}" for n, t in d["played"])
        if d["blocked"]:
            info += f"; started turns with the robber on their tiles while holding cards: {_turns(d['blocked'][-6:])}"
        L.append(info)
    mine = dev_hand(st, color)
    if mine:
        L.append("- Your unplayed cards: " + fmt(mine))
    unseen = {n: k - played.get(n, 0) - mine.get(n, 0) for n, k in DECK.items()}
    L.append(f"- Not yet seen by you (in the deck or opponents' hands): {fmt(unseen)}. {len(st.development_listdeck)} left in the deck.")

    start = max(0, min(me.seen, len(gctx.public) - 8), len(gctx.public) - 45)
    L += ["", "EVENTS SINCE YOUR LAST DECISION (and a few before):"] + [f"- {priv.get(color, text)}" for text, priv in gctx.public[start:]]
    if gctx.deals:
        L += ["", "PAST TRADES AND FAILED OFFERS:"] + [f"- {d}" for d in gctx.deals[-12:]]
    record = gctx.promises.lines(color)
    if record:
        L += ["", "PROMISES MADE IN DEALS (public record; nothing enforces them):"] + record
    if gctx.chat_log:
        L += ["", "RECENT TABLE TALK (public):"] + [f"- {x}" for x in gctx.chat_log[-gctx.cfg.chat_history:]]
    L += ["", f"YOUR PRIVATE NOTEBOOK (you wrote this): {me.notes or '(empty)'}", f"YOUR CURRENT PLAN: {me.player.status(game)}"]
    if me.player.avoid:
        L.append("SPOTS YOUR BOT MUST NOT SETTLE: " + ", ".join(f"S{n}" for n in sorted(me.player.avoid)))
    return "\n".join(L)
