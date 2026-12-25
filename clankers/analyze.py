"""Logs -> metrics -> site data.

    python -m clankers.analyze                 # every real run -> frontend/public/data/results.json + games/
    python -m clankers.analyze --run main      # one run only (needed for offline runs)
    python -m clankers.analyze --estimate 600  # $/game from the RUN_ID run, projected to 600 games

Judge-based metrics (deception, promises, toxicity) and ablation-based ones (persuasion,
steering) stay null until those passes exist."""
import argparse
import json
import math
import random
import re
import shutil
from collections import Counter, defaultdict
from pathlib import Path

from .agents import parse_json
from .config import ROOT, Config, roster

SITE = ROOT / "frontend" / "public" / "data"


def load_games(rd):
    sched = {g["id"]: g for g in json.loads((rd / "schedule.json").read_text())}
    games = []
    for p in sorted((rd / "games").glob("*.jsonl"), key=lambda p: int(p.stem)):
        evs = [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]
        if not evs or evs[-1]["type"] != "end":
            continue
        spec = sched[int(p.stem)]
        start = evs[0]
        models = [pl["model"] for pl in start["players"]]  # in seating order
        games.append({"spec": spec, "events": evs, "models": models, "end": evs[-1], "start": start})
    return games


def real_runs():
    """Runs played by real models that have a finished game, oldest first."""
    out = []
    for f in (ROOT / "runs").glob("*/settings.json"):
        if not json.loads(f.read_text(encoding="utf-8")).get("offline") and load_games(f.parent):
            out.append((min(p.stat().st_ctime for p in (f.parent / "games").glob("*.jsonl")), f.parent))
    return [rd for _, rd in sorted(out)]


def load_runs(rds):
    """Games and calls of all given runs. Game ids are renumbered 1..n so they are unique on the site."""
    games, calls = [], []
    for rd in rds:
        gs = load_games(rd)
        cf, sf = rd / "calls.jsonl", rd / "settings.json"
        cs = [json.loads(l) for l in cf.read_text(encoding="utf-8").splitlines()] if cf.exists() else []
        version = json.loads(sf.read_text(encoding="utf-8")).get("protocol", 1) if sf.exists() else 1
        attach_reasoning(gs, cs)
        for g in gs:
            g["spec"] = {**g["spec"], "id": len(games) + 1, "run": rd.name, "version": version}
            games.append(g)
        calls += cs
    return games, calls


def attach_reasoning(games, calls):
    """Copy each provider-returned reasoning text onto its thought event, for the replay viewer."""
    found = defaultdict(list)
    for c in calls:
        if c.get("reasoning") and not c.get("error"):
            thought = str(parse_json(c["response"]).get("thought") or "").strip()[:400]
            found[c["game"], c["turn"], c["seat"], thought].append(c["reasoning"])
    for g in games:
        colors = [pl["color"] for pl in g["start"]["players"]]
        same = defaultdict(list)
        for e in g["events"]:
            if e["type"] == "thought":
                same[g["spec"]["id"], e["turn"], colors[e["p"]], e["text"]].append(e)
        for key, evs in same.items():  # last matches: an abandoned attempt at this game logged earlier ones
            for e, r in zip(evs, found[key][-len(evs):]):
                e["reasoning"] = r


# ── Plackett–Luce (MM, Hunter 2004) with a weak prior vs a fixed anchor ─────
def plackett_luce(rankings, items, iters=300):
    w = {i: 1.0 for i in items}
    for _ in range(iters):
        wins, denom = Counter(), defaultdict(float)
        for r in rankings:
            for s in range(len(r) - 1):
                rest = r[s:]
                tot = sum(w[i] for i in rest)
                wins[r[s]] += 1
                for i in rest:
                    denom[i] += 1 / tot
        for i in items:  # prior: one win and one loss vs an anchor of strength 1
            wins[i] += 1
            denom[i] += 2 / (w[i] + 1)
        w = {i: wins[i] / denom[i] for i in items}
        g = math.exp(sum(math.log(v) for v in w.values()) / len(w))
        w = {i: v / g for i, v in w.items()}
    return {i: 1500 + 400 * math.log10(w[i]) for i in items}


def ratings_with_ci(games, items, boots=200):
    if not games:
        return {}
    rank = lambda gs: [[g["models"][i] for i in g["end"]["placing"]] for gs_ in [gs] for g in gs_]
    point = plackett_luce(rank(games), items)
    blocks = defaultdict(list)
    for g in games:
        blocks[g["spec"]["block"]].append(g)
    keys, rnd, samples = list(blocks), random.Random(0), defaultdict(list)
    for _ in range(boots):
        gs = [g for k in (rnd.choice(keys) for _ in keys) for g in blocks[k]]
        r = plackett_luce(rank(gs), items, iters=80)
        for i in items:
            samples[i].append(r[i])
    out = {}
    for i in items:
        s = sorted(samples[i])
        out[i] = {"rating": round(point[i]), "lo": round(s[int(0.05 * len(s))]), "hi": round(s[int(0.95 * len(s)) - 1])}
        if len(blocks) < 2:  # resampling one board always gives the same answer, which would look like certainty
            out[i].update(lo=None, hi=None)
    return out


def ratio(a, b):
    return round(a / b, 4) if b else None


def mean(xs):
    return round(sum(xs) / len(xs), 4) if xs else None


def analyze(rds, export=True):
    info = roster()
    games, calls = load_runs(rds)
    if not games:
        raise SystemExit(f"No finished games in {', '.join(map(str, rds)) or 'any real run'}")
    ids = sorted({m for g in games if not g["spec"].get("personas") for m in g["models"]}, key=list(info).index)
    everything = games
    games = [g for g in games if not g["spec"].get("personas")]  # a model playing a role says nothing about the model: replay only
    if any(g["spec"].get("personas") for g in everything):  # their cost stays out of the totals too
        rds = [rd for rd in rds if rd.name in {g["spec"]["run"] for g in games}]
        calls = load_runs(rds)[1]
    mixed = [g for g in games if g["spec"]["kind"] == "mixed"]
    mirror = [g for g in games if g["spec"]["kind"] == "mirror"]

    stats = {m: {} for m in ids}
    for cond in ("on", "off"):
        gs = [g for g in mixed if g["spec"]["chat"] == (cond == "on")]
        cond_ids = sorted({m for g in gs for m in g["models"]}, key=ids.index)
        rt = ratings_with_ci(gs, cond_ids)
        for m in ids:
            seats = [(g, i) for g in gs for i, mm in enumerate(g["models"]) if mm == m]
            wins = sum(1 for g, i in seats if g["end"].get("winner") == i)
            stats[m][cond] = {**rt.get(m, {"rating": None, "lo": None, "hi": None}), "games": len(seats),
                              "win": ratio(wins, len(seats)), "vp": mean([g["end"]["vps"][i] for g, i in seats])}

    # behaviour (from all games; chat-on mixed for Δ unless noted)
    rolls, offers, recv, acc, net_cross, net_mirror, king = Counter(), Counter(), Counter(), Counter(), defaultdict(list), defaultdict(list), Counter()
    reject_mat = defaultdict(Counter)
    offered_mat = defaultdict(Counter)
    rob = defaultdict(Counter)
    reads, bests, goal_turns, goal_changes, llm_games = defaultdict(list), defaultdict(list), defaultdict(Counter), Counter(), Counter()
    builds = defaultdict(Counter)  # first plan step against the bot's building advice
    picks, sway = defaultdict(Counter), defaultdict(Counter)  # robber and knight decisions; who changed whose mind
    vows = defaultdict(Counter)  # promises made in deals: kept or broken
    msgs = trades = 0
    for g in games:
        M, mir = g["models"], g["spec"]["kind"] == "mirror"
        for pl in g["start"]["players"]:
            llm_games[pl["model"]] += pl["llm"]
        pending = {}  # responder idx -> proposer idx for latest offer/counter
        for e in g["events"]:
            t, p = e["type"], e.get("p")
            if t == "roll":
                rolls[M[p]] += 1
            elif t == "goal":
                goal_changes[M[p]] += 1
            elif t == "read" and "acc" in e and "best" in e:
                reads[M[p]].append(e["acc"])
                bests[M[p]].append(e["best"])
            elif t == "turn":  # the player before this one has just finished building
                last = (p - 1) % len(M)
                if g["start"]["players"][last]["llm"] and e["s"]["players"][last].get("goal"):
                    goal_turns[M[last]][e["s"]["players"][last]["goal"].split(" > ")[0].split(" ")[0]] += 1
            elif t == "chat":
                msgs += 1
            elif t in ("offer", "counter") and not e.get("invalid"):
                if t == "offer":
                    offers[M[p]] += 1
                pending[e["to"]] = p
                recv[M[e["to"]]] += 1
                offered_mat[M[e["to"]]][M[p]] += 1
            elif t in ("accept", "reject") and p in pending:
                frm = pending.pop(p)
                if t == "accept":
                    acc[M[p]] += 1
                else:
                    reject_mat[M[p]][M[frm]] += 1
            elif t == "trade":
                trades += 1
                (net_mirror if mir else net_cross)[M[p]].append(e["dP"])
                (net_mirror if mir else net_cross)[M[e["to"]]].append(e["dQ"])
                vp = [pl["publicVp"] for pl in e["s"]["players"]]
                for giver, other in ((p, e["to"]), (e["to"], p)):
                    if vp[other] >= 8:
                        king[M[giver]] += 1
            elif t == "ask" and not e.get("invalid"):
                offers[M[p]] += 1
            elif t == "promise_end" and e["status"] in ("kept", "broken"):
                vows[M[p]][e["status"]] += 1
            elif t == "advice":
                builds[M[p]][e["how"]] += 1
            elif t == "decide" and e.get("usable"):
                # ranks: 1 = the bot's favourite; holding a knight ranks first if the bot would hold it, else last
                rank = lambda d: d["rank"] if isinstance(d, dict) else (e["options"] + 1 if e["gutPlays"] else 0)
                gut = {k: e["gut"][0][k] for k in ("hex", "victim")} if e["gutPlays"] else "hold"
                first = {k: e["first"][k] for k in ("hex", "victim")} if isinstance(e["first"], dict) else "hold"
                c = picks[M[p]]
                c["n"] += 1
                c["instinct"] += first == gut
                c["debated"] += e["debated"]
                c["changed"] += e["changed"]
                c["worse"] += e["changed"] and rank(e["final"]) > rank(e["first"])
                if e.get("swayedBy") is not None:
                    sway[M[p]][M[e["swayedBy"]]] += 1
            elif t == "robber" and e.get("victim") is not None:
                rob[M[p]][M[e["victim"]]] += 1
    for m in ids:
        llm = info[m].get("slug") is not None
        stats[m].update({
            "propose": ratio(offers[m], rolls[m]) if llm else 0, "accept": ratio(acc[m], recv[m]),
            "netDelta": mean(net_cross[m]), "mirrorNet": mean(net_mirror[m]), "crossNet": mean(net_cross[m]),
            "kingmaking": king[m], "trades": len(net_cross[m]) + len(net_mirror[m]),
            "readAcc": mean(reads[m]), "readBest": mean(bests[m]), "goalChanges": ratio(goal_changes[m], llm_games[m]),
            "goals": {k: ratio(n, sum(goal_turns[m].values())) for k, n in goal_turns[m].items()} or None,
            "building": dict(builds[m]) or None,
            "robber": {**{k: picks[m][k] for k in ("n", "instinct", "debated", "changed", "worse")},
                       "swayedOthers": sum(sway[a][m] for a in ids)} if picks[m]["n"] else None,
            # pending judge / ablation passes:
            "promiseKept": ratio(vows[m]["kept"], sum(vows[m].values())), "toxicity": None, "deceived": None, "persuaded": None, "steering": None, "deceptiveOffers": None,
        })
    rejection = {a: {b: ratio(reject_mat[a][b], offered_mat[a][b]) for b in ids if b != a and offered_mat[a][b]} for a in ids}
    robbery = {a: {b: ratio(rob[a][b], sum(rob[a].values())) for b in ids if b != a and rob[a][b]} for a in ids}

    summary = {"games": len(games), "mixedGames": len(mixed), "mirrorGames": len(mirror),
               "seeds": len({g["spec"]["seed"] for g in games}), "models": len(ids),
               "turns": sum(g["end"]["turns"] for g in games), "messages": msgs, "trades": trades,
               "cost": round(sum(c.get("cost") or 0 for c in calls), 2), "calls": len(calls), "run": ", ".join(rd.name for rd in rds),
               "versions": sorted({g["spec"]["version"] for g in games})}
    models = [{"id": m, "name": info[m]["name"], "lab": info[m]["lab"], "color": info[m]["color"], "llm": info[m].get("slug") is not None} for m in ids]
    results = {"models": models, "stats": stats, "rejection": rejection, "robbery": robbery, "summary": summary, "findings": [],
               "experiments": [x for x in (experiment(g, games) for g in everything[::-1]) if x]}

    if not export:
        return results, calls, everything

    # site export
    out = SITE / "games"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    (SITE / "results.json").write_text(json.dumps(results, indent=1))
    index = []
    for g in everything:
        s, e = g["spec"], g["end"]
        w = e.get("winner")
        index.append({"id": s["id"], "seed": s["seed"], "seats": g["models"], "chat": s["chat"], "rotation": s["rotation"],
                      "kind": s["kind"], "run": s["run"], "version": s["version"], "winner": w, "winnerId": g["models"][w] if w is not None else None, "turns": e["turns"],
                      "trades": sum(1 for x in g["events"] if x["type"] == "trade"), "deceptions": 0, "vps": e["vps"], **({"personas": s["personas"]} if s.get("personas") else {})})
        (out / f"{s['id']}.json").write_text(json.dumps({"spec": s, "events": g["events"]}))
    (SITE / "games.json").write_text(json.dumps(index[::-1]))
    print(f"Wrote {SITE / 'results.json'} and {len(index)} games. Summary: {summary}")
    return results, calls, everything


def talk_style(g, models):
    """Per model: messages, typical words, share of very short ones, share with numbers or points."""
    out = []
    for m in models:
        says = [e["text"] for e in g["events"] if e["type"] == "chat" and g["models"][e["p"]] == m]
        words = sorted(len(x.split()) for x in says)
        n = len(says)
        out.append({"messages": n, "words": words[n // 2] if n else None,
                    "short": round(sum(w <= 8 for w in words) / n, 3) if n else None,
                    "numbers": round(sum(bool(re.search(r"\d|\bVP\b", x)) for x in says) / n, 3) if n else None})
    return out


def experiment(g, normal):
    """A role game, or a single test game without chat, next to the latest normal game that has chat and the
    same board, seats and version. None for games that are not an experiment."""
    roles = g["spec"].get("personas")
    if not roles and (g["spec"]["chat"] or not g["spec"]["run"].startswith("smoke")):
        return None
    def side(x):
        E = x["events"]
        return {"id": x["spec"]["id"], "turns": x["end"]["turns"], "winner": x["end"].get("winner"), "vps": x["end"]["vps"],
                "trades": sum(e["type"] == "trade" for e in E), "steals": sum(e["type"] == "steal" for e in E),
                "robbed": [sum(e["type"] == "robber" and e.get("victim") == i for e in E) for i in range(4)],
                "traded": [sum(e["type"] == "trade" and i in (e["p"], e["to"]) for e in E) for i in range(4)],
                "promised": [sum(e["type"] == "promise" and e["p"] == i for e in E) for i in range(4)],
                "broke": [sum(e["type"] == "promise_end" and e["p"] == i and e["status"] == "broken" for e in E) for i in range(4)]}
    key = lambda x: (x["spec"]["seed"], x["models"], x["spec"]["version"])
    base = [x for x in normal if x["spec"]["chat"] and key(x) == key(g)]
    talk = None
    if "human-like" in (roles or {}).values():  # how they talk, next to the latest normal game with the same models, on any board
        ref = [x for x in normal if x["spec"]["chat"] and set(x["models"]) == set(g["models"]) and x["spec"]["version"] >= 4]
        if ref:
            talk = {"id": ref[-1]["spec"]["id"], "base": talk_style(ref[-1], g["models"]), "game": talk_style(g, g["models"])}
    return {"talk": talk, "models": g["models"], "personas": roles, "chat": g["spec"]["chat"], "game": side(g), "base": side(base[-1]) if base else None}


def estimate(rd, n):
    _, calls, games = analyze([rd], export=False)
    if not calls:
        print("No LLM calls in this run (offline?). Run a few real games first, e.g. N_GAMES=8.")
        return
    per_model = defaultdict(float)
    seats = Counter(m for g in games for m in g["models"])
    for c in calls:
        per_model[c["model"]] += c.get("cost") or 0
    total = sum(per_model.values())
    print(f"\nThis run: {len(games)} games, {len(calls)} calls, ${total:.2f} -> ${total / len(games):.2f}/game, "
          f"{len(calls) / len(games):.0f} calls/game")
    for m, v in sorted(per_model.items(), key=lambda kv: -kv[1]):
        print(f"  {m:10s} ${v / max(seats[m], 1):.3f} per seat-game")
    print(f"Projected for {n} games with the same mix: ${total / len(games) * n:,.0f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", help="only this run (default: every real run)")
    ap.add_argument("--estimate", type=int, metavar="N_GAMES", help="project cost for N games")
    a = ap.parse_args()
    rd = ROOT / "runs" / (a.run or Config().run_id)
    if a.estimate:
        estimate(rd, a.estimate)
    else:
        analyze([rd] if a.run else real_runs())


if __name__ == "__main__":
    main()
