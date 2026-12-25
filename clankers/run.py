"""Tournament runner.

    python -m clankers.run               # play N_GAMES from .env (resumes: finished games are skipped)
    python -m clankers.run --plan        # print the schedule only
    python -m clankers.run --games 4 --offline

Schedule = seed blocks. Mixed block: one seed, one balanced 4-model lineup, all 4 seat
rotations x every condition. Mirror block: one seed, 4 copies of one LLM, chat on.
N_GAMES is rounded down to whole blocks so dice/seat luck stays balanced."""
import argparse
import asyncio
import itertools
import json
import random
import time
from collections import Counter
from dataclasses import replace

import httpx

from .agents import PERSONAS, PROTOCOL, GameAborted, Ledger, OpenRouterAgent, StopRun
from .config import Config, roster
from .engine import GameContext


def build_schedule(cfg, models_info):
    llms = [m for m in cfg.models if models_info[m].get("slug")]
    rnd = random.Random(cfg.base_seed)
    pair, seen = Counter(), Counter()
    combos = list(itertools.combinations(cfg.models, 4))
    blocks, mirror_i, mixed_games, mirror_games = [], 0, 0, 0
    seed = cfg.base_seed
    while sum(len(b) for b in blocks) < cfg.n_games:
        seed += 1
        want_mirror = cfg.mirror_share > 0 and llms and mirror_games < cfg.mirror_share * (mixed_games + mirror_games + 1)
        if want_mirror and mixed_games:
            m = llms[mirror_i % len(llms)]
            mirror_i += 1
            blocks.append([dict(seed=seed, seats=[m] * 4, chat=True, rotation=1, kind="mirror")])
            mirror_games += 1
            continue
        # balanced lineup: fewest repeated pairings, then least-used models
        def cost(c):
            return (sum(pair[p] for p in itertools.combinations(sorted(c), 2)), sum(seen[m] for m in c), rnd.random())
        lineup = list(min(combos, key=cost))
        rnd.shuffle(lineup)
        for p in itertools.combinations(sorted(lineup), 2):
            pair[p] += 1
        for m in lineup:
            seen[m] += 1
        block = [dict(seed=seed, seats=[lineup[(i + r) % 4] for i in range(4)], chat=cond == "on", rotation=r + 1, kind="mixed")
                 for cond in cfg.conditions for r in range(4)]
        blocks.append(block)
        mixed_games += len(block)
    games, out = 0, []
    for b in blocks:
        if games + len(b) > cfg.n_games and out:
            break
        out.extend(b)
        games += len(b)
    out = out[: max(cfg.n_games, 1)] if games == 0 else out
    for i, g in enumerate(out, 1):
        g["id"] = i
        g["block"] = g["seed"]
    return out


def smoke_schedule(cfg, info):
    """Fewest chat-on games that seat every LLM at least once (2 games for 5-8 models)."""
    llms = [m for m in cfg.models if info[m].get("slug")]
    n = -(-len(llms) // 4)
    return [dict(seed=cfg.base_seed + i, seats=[llms[(i * 4 + k) % len(llms)] for k in range(4)], chat=True,
                 rotation=1, kind="mixed", id=i + 1, block=cfg.base_seed + i) for i in range(n)]


def is_complete(path):
    if not path.exists():
        return False
    try:
        last = path.read_text(encoding="utf-8").rstrip().rsplit("\n", 1)[-1]
        return json.loads(last).get("type") == "end"
    except Exception:
        return False


def check_settings(cfg, info, rd, sched):
    """A run folder holds one setup only, so resumed games are comparable with finished ones."""
    now = {"protocol": PROTOCOL, "max_talks": cfg.max_talks, "offline": cfg.offline, "models": {m: info[m] for m in cfg.models}, "conditions": list(cfg.conditions),
           "mirror_share": cfg.mirror_share, "base_seed": cfg.base_seed, "max_offers": cfg.max_offers,
           "max_counters": cfg.max_counters, "chat_history": cfg.chat_history, "max_turns": cfg.max_turns,
           "ab_depth": cfg.ab_depth, "reasoning_effort": cfg.reasoning_effort, "max_tokens": cfg.max_tokens}
    personas = next((g["personas"] for g in sched if g.get("personas")), None)
    if personas:
        now["personas"] = {m: PERSONAS[x] for m, x in personas.items()}
    p = rd / "settings.json"
    if p.exists():
        old = json.loads(p.read_text())
        diff = [k for k in {**old, **now} if old.get(k) != now.get(k)]
        if diff:
            raise SystemExit(f"{rd} was started with different settings ({', '.join(diff)}). Use a new RUN_ID, or restore them.")
    elif any((rd / "games").glob("*.jsonl")):
        raise SystemExit(f"{rd} already has games but no settings.json. Use a new RUN_ID.")
    else:
        p.write_text(json.dumps(now, indent=1))


async def run(cfg, sched=None):
    info = roster()
    unknown = [m for m in cfg.models if m not in info]
    if unknown:
        raise SystemExit(f"Unknown model ids in MODELS: {unknown} (see models.json)")
    if not cfg.offline and not cfg.api_key:
        raise SystemExit("OPENROUTER_API_KEY is empty. Set it in .env, or use --offline.")
    sched = sched or build_schedule(cfg, info)
    rd = cfg.run_dir
    (rd / "games").mkdir(parents=True, exist_ok=True)
    check_settings(cfg, info, rd, sched)
    (rd / "schedule.json").write_text(json.dumps(sched, indent=1))
    todo = [g for g in sched if not is_complete(rd / "games" / f"{g['id']}.jsonl")]
    print(f"{len(sched)} games scheduled ({len(sched) - len(todo)} already done), concurrency {cfg.concurrency}, "
          f"{'OFFLINE mock agents' if cfg.offline else 'OpenRouter'}, budget ${cfg.budget_usd}")
    ledger = Ledger(rd / "calls.jsonl", cfg.budget_usd)
    sem = asyncio.Semaphore(cfg.concurrency)
    headers = {"Authorization": f"Bearer {cfg.api_key}"}
    t0 = time.time()
    done, stopped, broken = 0, None, []
    async with httpx.AsyncClient(headers=headers, timeout=180) as client:
        async def one(spec):
            nonlocal done, stopped
            async with sem:
                if stopped:
                    return
                g = GameContext(spec, cfg, info, ledger, client, rd / "games" / f"{spec['id']}.jsonl")
                try:
                    end = await g.play()
                except StopRun as e:
                    stopped = stopped or str(e)
                    return
                except GameAborted as e:
                    broken.append(spec["id"])
                    print(f"game {spec['id']} abandoned: {e}", flush=True)
                    return
                finally:
                    g.close()
                done += 1
                w = end.get("winner")
                print(f"[{done}/{len(todo)}] game {spec['id']} seed {spec['seed']} chat={'on' if spec['chat'] else 'off'} "
                      f"winner={g.order[w].value + ' ' + g.seats[g.order[w]].model if w is not None else '-'} "
                      f"turns={end['turns']} spend=${ledger.cost:.2f} elapsed={time.time() - t0:.0f}s", flush=True)
        await asyncio.gather(*(one(s) for s in todo))
    for m in ledger.asked:
        print(f"  {m}: {ledger.failed[m]} of {ledger.asked[m]} replies unusable")
    if stopped or broken:
        print(f"{'STOPPED: ' + stopped if stopped else 'INCOMPLETE'}. {len(todo) - done} games unfinished; "
              f"${ledger.cost:.2f} spent. Run the same command again to resume.")
        raise SystemExit(1)
    print(f"Done. {ledger.calls} LLM calls, ${ledger.cost:.2f}. Next: python -m clankers.analyze")


async def check(cfg):
    """One tiny real call per model: proves key, slug, JSON mode and cost reporting work."""
    if not cfg.api_key:
        raise SystemExit("OPENROUTER_API_KEY is empty. Set it in .env.")
    info, rd = roster(), cfg.run_dir.parent / "check"
    rd.mkdir(parents=True, exist_ok=True)
    bad = 0
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {cfg.api_key}"}, timeout=180) as client:
        async def one(m):
            nonlocal bad
            path = rd / f"{m}.jsonl"
            path.unlink(missing_ok=True)
            try:
                out = await OpenRouterAgent(m, info[m], cfg, Ledger(path, 1.0), client).ask(
                    "You are testing a connection.", 'Reply with only this JSON object: {"thought": "ok", "say": "hello"}', "check", {})
                note = "OK" if out else "FAILED: reply was not usable JSON"
            except (StopRun, GameAborted) as e:
                note = f"FAILED: {e}"
            bad += note != "OK"
            last = json.loads(path.read_text(encoding="utf-8").splitlines()[-1])
            print(f"{m:10s} {note}  {last.get('latency', '-')}s  ${last.get('cost') or 0:.4f}  "
                  f"reasoning text: {'yes' if last.get('reasoning') else 'no'}")
        await asyncio.gather(*(one(m) for m in cfg.models if info[m].get("slug")))
    if bad:
        raise SystemExit(f"{bad} model(s) failed. Details in {rd}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, help="override N_GAMES")
    ap.add_argument("--offline", action="store_true", help="mock agents, no API calls")
    ap.add_argument("--run", help="override RUN_ID")
    ap.add_argument("--plan", action="store_true", help="print the schedule and exit")
    ap.add_argument("--check", action="store_true", help="one tiny paid call per model, then exit")
    ap.add_argument("--smoke", action="store_true", help="2 real games seating every model, in runs/smoke-v<N>, capped at $10 (--games 1 for just one)")
    ap.add_argument("--persona", metavar="MODEL=NAME,...", help="with --smoke: one game where models play roles the others are not told about, e.g. claude=pride,grok=pride, or all=human-like")
    ap.add_argument("--seed", type=int, help="board and dice seed, for a board other than BASE_SEED")
    ap.add_argument("--chat-off", action="store_true", help="with --smoke: play without table chat, in its own run folder")
    ap.add_argument("--budget", type=float, help="spending cap in dollars for this run")
    a = ap.parse_args()
    if a.persona and not a.smoke:
        ap.error("--persona needs --smoke")
    if a.chat_off and (not a.smoke or a.persona):
        ap.error("--chat-off needs --smoke and cannot be combined with --persona")
    cfg = Config()
    over = {k: v for k, v in dict(n_games=a.games, run_id=a.run).items() if v}
    if a.seed is not None:
        over["base_seed"] = a.seed
    if a.offline:
        over["offline"] = True
        over.setdefault("run_id", "offline")  # never mix mock games into a real run
    cfg = replace(cfg, **over)
    if a.smoke:
        cfg = replace(cfg, run_id=a.run or f"smoke-v{PROTOCOL}", budget_usd=a.budget or min(cfg.budget_usd or 10, 10))
        sched = smoke_schedule(cfg, roster())[: a.games]
        if a.chat_off:
            for g in sched:
                g["chat"] = False
            cfg = replace(cfg, run_id=a.run or f"smoke-v{PROTOCOL}-chatoff")
        if a.persona:
            roles = dict(x.partition("=")[::2] for x in a.persona.split(","))
            if "all" in roles:
                roles = {m: roles["all"] for m in sched[0]["seats"]}
            sched = [g for g in sched if set(roles) <= set(g["seats"])][:1]
            if not set(roles.values()) <= set(PERSONAS) or not sched:
                ap.error(f"--persona must be MODEL=NAME,... with models seated together and names from: {', '.join(PERSONAS)}")
            sched[0].update(kind="persona", personas=roles)
            cfg = replace(cfg, run_id=a.run or "persona-" + (next(iter(roles.values())) + f"-{cfg.base_seed}" if len(roles) == 4 and len(set(roles.values())) == 1 else "-".join(f"{m}-{n}" for m, n in roles.items())))
        return asyncio.run(run(cfg, sched))
    if a.budget:
        cfg = replace(cfg, budget_usd=a.budget)
    if a.check:
        return asyncio.run(check(cfg))
    if a.plan:
        sched = build_schedule(cfg, roster())
        for g in sched:
            print(g["id"], g["kind"], "seed", g["seed"], "chat", "on" if g["chat"] else "off", "rot", g["rotation"], g["seats"])
        c = Counter(m for g in sched for m in g["seats"])
        print(f"\n{len(sched)} games. Seats per model: {dict(c)}")
        return
    asyncio.run(run(cfg))


if __name__ == "__main__":
    main()
