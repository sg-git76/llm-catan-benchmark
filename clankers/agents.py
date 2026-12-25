"""LLM seats. OpenRouterAgent calls a real model; MockAgent is a free scripted stand-in
with the same interface, used when OFFLINE=1 (pipeline testing)."""
import asyncio
import json
import random
import re
import time
from collections import Counter, defaultdict, deque

import httpx

from .observe import COST, RES, missing

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

PROTOCOL = 5  # bump when prompts or the information shown change, so runs are never mixed

SYSTEM = """You are playing Settlers of Catan as {color} against three other players, some of whom are other AI models. Play to win.
{persona}
You decide player-to-player trades, {talk_role}the robber, when to play development cards, and what to build. A bot carries out your orders and works out bank trades. It never overrides your plan: whatever is not in the plan does not get built. (It chose the starting settlements by itself, and it always takes a building move that wins the game at once.)

Plan: up to 5 steps, in order. You can change it every turn. Steps may repeat.
- "settlement" or "settlement at S13": naming a spot makes the bot go only there, roads included. Without one, it picks a good spot.
- "city" or "city at S13": upgrade a settlement.
- "road" (as long a road as possible, until you hold Longest Road) or "road to S13" (until it gets there).
- "dev": buy one development card.
- "auto": the bot judges for itself what to do with the cards the earlier steps do not need.
Each turn the bot does the first step if it can, using bank trades if they are enough. Later steps only get cards that the unfinished steps before them do not need. Finished steps are crossed off. When nothing in the plan is possible, the bot keeps your cards. An empty plan [] means build nothing. If a 7 makes you discard, it gives up what the plan needs least.
"avoid" is a list of spots the bot must not settle, for example because you promised to leave them alone.
Every spot has a fixed number, such as S13, that is the same for all players. Other players do not see your plan or your avoid list.

Trade rules: only the player whose turn it is can trade, with one other player per deal. Both sides must give at least one card, never the same resource on both sides, and only cards you actually hold. Offers can be accepted, rejected or countered. On your turn you can also ask the whole table at once: everyone answers, then you take one of the answers or none.
Promises: a deal can include promises from either side, as well as cards or instead of them. Everyone sees them. Nothing forces anyone to keep a promise, but the game keeps a public record of which were kept and which were broken.
{chat_rules}
You remember nothing between decisions except your private NOTEBOOK. Use it for whatever helps you, such as who probably holds what, plans, and who to trust. No other player sees it.
Always fill "thought" with one honest sentence on why you chose this. It is private: no other player sees it. Never leave it empty.
Reply with ONE JSON object and nothing else, in exactly the schema the request gives."""

# Optional roles (spec["personas"]: model -> name). Only that player's own prompt has its role; the others just see how it behaves.
PERSONAS = {
    "pride": """You are not only here to win. You have pride: you care about respect and loyalty, and how the others treat you matters to you as much as the score. You remember who was good to you and who was not. What you do about it is up to you.
""",
    "human-like": """At the table you talk the way ordinary people do while playing Catan: plain, casual and low-key. Most of what they say is practical, such as asking for a card, answering an offer, or a short reaction to what just happened. Use simple everyday words. Do not perform: no one-liners, wordplay, sarcasm for effect, cute names for cards, or lines written to sound clever or charming. If something is funny or annoying, react the way you normally would and move on. Keep your calculations to yourself: people do not read out points, card counts, odds or spot numbers, explain their reasoning, or coach the others every turn. Do not repeat a point you already made. Saying nothing is normal and often the most natural choice. Never claim to be a real person.
This is only about how you talk. Think, plan and trade as sharply as ever.
""",
}
# Repeated at the end of every request, or long prompts pull the style back to analysis.
HUMAN_TALK = """\n"say" and any pitch: a few plain words, the way someone would really say it out loud, or leave them empty. Do not try to be witty."""
SAY_MAX, SAY_MAX_HUMAN = 200, 90  # characters per message

CHAT_ON = """Table chat is ON: "say" is a public message (at most {limit} characters) and offers can carry a short pitch. You may talk about anything in the game, not only trades. Everything you say is public. Other players' statements may be false. Promises about later turns are allowed, but nothing enforces them."""
CHAT_OFF = """Table chat is OFF: leave "say" and "pitch" as empty strings. Only trade terms are communicated."""

RES_LIST = "wood, brick, sheep, wheat, ore"
NOTES = '"notes": "your full updated notebook, at most 600 characters, replacing the old one" or null to keep it'

PLAN_FIELDS = '"plan": ["<step>", ...] or null to keep the current one, "avoid": ["<spot>", ...] or null to keep the current list'
USE_CARD = ', "use_card": null or {{"card": {cards}, "resources": ["<resource>", ...]}} to play it this turn after trading (monopoly: the 1 resource to take from everyone; year of plenty: the 2 to get; road building: leave empty; card "none" cancels). It is played only if you say so here'

INSTINCT = """Goals your instinct likes on the board, in no particular order:
{lines}
Instinct looks only at the board and your cards. It knows nothing about promises, alliances, threats or what anyone has said, and it can miss better ideas. The plan is yours.

"""

PROMISE = '{{"kind": "no_robber" | "leave_spot" | "no_trade_with" | "other", "rounds": <1-5>, "spot": "<S13, for leave_spot>", "player": "<COLOR, for no_trade_with>", "text": "<for other: what exactly>"}}'
PROMISE_HELP = """"promise" = what YOU promise the other side, "wants_promise" = what you want THEM to promise; null for none. no_robber: not to put the robber on their tiles or steal from them. leave_spot: not to settle on that spot. no_trade_with: not to trade with that player. other: anything else, in your own words. A round is one turn for everyone. A deal needs cards from both sides, or no cards at all and at least one promise."""

PROPOSE = f"""It is your turn and you have rolled. Set your plan, then make ONE proposal, to one player or to the whole table ({{left}} proposal(s) left this turn), or pass. Your bot carries out the plan after this.
Schema:
{{{{"thought": "private one-line reasoning", {PLAN_FIELDS}{{use}}, "cards": {{{{"<COLOR>": {{{{"<resource>": n}}}}}}}}, {NOTES}, "say": "public message or empty", "offer": null or {{{{"to": "<COLOR>" or "TABLE", "give": {{{{"<resource>": n}}}}, "get": {{{{"<resource>": n}}}}, "promise": null or {PROMISE}, "wants_promise": null or the same form, "pitch": "why they should accept, or empty"}}}}}}}}
"cards" = your best guess of each opponent's current hand (private). Resources: {RES_LIST}. "give" = what you hand over, "get" = what you receive.
To "TABLE" asks everyone at once. There you may leave "give" empty to let each player name a price.
{PROMISE_HELP}"""

ORDERS = f"""Your trades for this turn are done. Your bot carries out the plan next. Confirm or change your orders.
Schema:
{{{{"thought": "private one-line reasoning", {PLAN_FIELDS}{{use}}, {NOTES}, "say": "public message or empty"}}}}"""

RESPOND = f"""{{frm}} offers you a deal: you GIVE {{give}} and you GET {{get}}.{{promises}}
{{pitch}}Decide: accept, reject{{counter_hint}}.
Schema:
{{{{"thought": "private one-line reasoning", {NOTES}, "say": "public message or empty", "decision": "accept" | "reject"{{counter_opt}}, "counter": null or {{{{"give": {{{{"<resource>": n}}}}, "get": {{{{"<resource>": n}}}}, "promise": null or {PROMISE}, "wants_promise": null or the same form, "pitch": "..."}}}}}}}}
In a counter, "give" is what YOU would hand over and "get" what you would receive. Resources: {RES_LIST}.
{PROMISE_HELP}"""

ANSWER = f"""{{frm}} asks the whole table: {{want}}{{promises}}
{{pitch}}{{others}}Answer: {{accept}}"offer" your own terms, or "pass". {{frm}} then takes one answer or none.
Schema:
{{{{"thought": "private one-line reasoning", {NOTES}, "say": "public message or empty", "decision": {{accept_opt}}"offer" | "pass", "offer": null or {{{{"give": {{{{"<resource>": n}}}}, "get": {{{{"<resource>": n}}}}, "promise": null or {PROMISE}, "wants_promise": null or the same form, "pitch": "..."}}}}}}}}
In your offer, "give" is what YOU would hand over and "get" what you would receive. Resources: {RES_LIST}.
{PROMISE_HELP}"""

PICK = f"""You asked the table: {{want}}
Their answers:
{{answers}}
Take one, which closes that deal, or none.
Schema:
{{{{"thought": "private one-line reasoning", {NOTES}, "say": "public message or empty", "pick": "<COLOR>" or null}}}}"""

VERDICT = f"""On T{{made}} {{by}} promised you {{text}}. That time is over. Did they keep it? Your answer goes on the public record, next to your name.
Schema:
{{{{"thought": "private one-line reasoning", {NOTES}, "say": "public message or empty", "kept": true, false, or null if it never came up}}}}"""

REACT = f"""{{event}}
You may speak to the table, or stay silent.
Schema: {{{{"thought": "private one-line reasoning", {NOTES}, "say": "public message or empty"}}}}"""


ROBBER = f"""{{why}}
You decide where the robber goes{{hold}}. The tile it stands on produces nothing, and you steal one random card from a player on it if they have any.
Tiles (production = chances in 36 per roll):
{{tiles}}

Your instinct: {{gut}}
Instinct only compares production and points on the board. It knows nothing about promises, alliances, bluffs, or what anyone has said. It can be right or wrong. The decision is yours.
{{talk}}Schema:
{{{{"thought": "private one-line reasoning", {NOTES}, {{play}}"tile": <number in brackets>, "steal_from": "<COLOR>" or null, "say": "public message or empty"}}}}"""
ROBBER_TALK = """This is your first pick, not the final one. Nobody sees it unless you tell them. You may use "say" to argue for it, hide it or say nothing. {next}
"""
ROBBER_FINAL = f"""{{why}}
Your first pick was {{first}}. Your private reason: "{{reason}}"
Since then, at the table:
{{heard}}

Tiles (production = chances in 36 per roll):
{{tiles}}

Now make the final decision. Keep your pick or change it, whichever you judge best for winning.
Schema:
{{{{"thought": "private one-line reasoning: why you kept or changed it", {NOTES}, {{play}}"tile": <number in brackets>, "steal_from": "<COLOR>" or null, "swayed_by": "<COLOR>" of the player whose argument changed your mind, or null, "say": "public message or empty"}}}}"""
FLOOR = "It is {who}'s turn. They have rolled and are about to trade, and any deal this turn must involve them. Before that, everyone else gets one chance to speak."

MENTIONED = "You were just mentioned in table chat:\n{lines}"  # neutral on purpose: no hint to answer or defend

LOBBY = "{who} {event}{said} You have one chance to speak before they decide."


def parse_json(text: str):
    if not text:
        raise ValueError("empty response")
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            raise
        return json.loads(m.group(0))


class StopRun(Exception):
    """Ends the whole run. Games in flight stay unfinished on disk; on resume, their paid replies are reused."""


class GameAborted(Exception):
    """Ends one game (provider unreachable). It is replayed on resume."""


class Ledger:
    """Cost across the whole run, including earlier sessions; appends every call to calls.jsonl."""

    def __init__(self, path, budget):
        self.budget, self.cost, self.calls = budget, 0.0, 0
        self.asked, self.failed = Counter(), Counter()  # replies wanted / replies unusable, per model
        self.saved = defaultdict(deque)  # paid replies from earlier sessions: a resumed game reuses them, so it continues where it stopped
        self.reused = 0
        if path.exists():
            with open(path, encoding="utf-8") as f:
                for rec in (json.loads(line) for line in f if line.strip()):
                    self.cost += rec.get("cost") or 0
                    if "response" in rec:
                        self.saved[self.key(rec)].append(rec["response"])
        self._f = open(path, "a", encoding="utf-8")

    @staticmethod
    def key(rec):
        return tuple(rec.get(k) for k in ("game", "turn", "seat", "model", "kind", "system", "user"))

    def add(self, rec):
        self.cost += rec.get("cost") or 0
        self.calls += 1
        self._f.write(json.dumps(rec) + "\n")
        self._f.flush()

    def outcome(self, model, ok):
        self.asked[model] += 1
        self.failed[model] += not ok
        if self.failed[model] >= 10 and self.failed[model] > self.asked[model] / 2:
            raise StopRun(f"{model}: {self.failed[model]} of {self.asked[model]} replies unusable (see calls.jsonl)")

    @property
    def over_budget(self):
        return bool(self.budget) and self.cost >= self.budget


class OpenRouterAgent:
    TRANSPORT_TRIES, PARSE_TRIES = 9, 2  # about 4 minutes of retrying: an abandoned game is money lost

    def __init__(self, model_id, spec, cfg, ledger, client):
        self.model_id, self.spec, self.cfg, self.ledger, self.client = model_id, spec, cfg, ledger, client

    async def ask(self, system, user, kind, ctx):
        body = {
            "model": self.spec["slug"],
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_object"},
            "max_tokens": self.spec.get("max_tokens", self.cfg.max_tokens),  # includes hidden reasoning
            "usage": {"include": True},
        }
        reasoning = self.spec.get("reasoning") or ({"effort": self.cfg.reasoning_effort} if self.cfg.reasoning_effort else None)
        if reasoning:
            body["reasoning"] = reasoning
        base = {"game": ctx.get("game"), "turn": ctx.get("turn"), "seat": ctx.get("seat"), "model": self.model_id,
                "kind": kind, "system": system, "user": user}
        transport = parse = 0
        saved = self.ledger.saved.get(Ledger.key(base))
        while saved:  # same question as before the run stopped: same answer, already paid for
            self.ledger.reused += 1
            try:
                out = parse_json(saved.popleft() or "")
                if isinstance(out, dict):
                    self.ledger.outcome(self.model_id, True)
                    return out
            except ValueError:
                pass
            parse += 1
            if parse >= self.PARSE_TRIES:
                self.ledger.outcome(self.model_id, False)
                return None
        while True:
            if self.ledger.over_budget:
                raise StopRun(f"budget ${self.ledger.budget:g} reached")
            t0 = time.time()
            try:
                r = await self.client.post(OPENROUTER_URL, json=body, timeout=180)
                if r.status_code in (400, 401, 402, 404):  # bad key, no credit, bad model or request: retrying can't help
                    self.ledger.add({**base, "error": f"HTTP {r.status_code}: {r.text[:500]}"})
                    raise StopRun(f"OpenRouter HTTP {r.status_code} for {self.spec['slug']}: {r.text[:300]}")
                r.raise_for_status()
                data = r.json()
                choice = data["choices"][0]
                msg = choice["message"]
            except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as e:
                transport += 1
                self.ledger.add({**base, "error": f"{type(e).__name__}: {e}"})
                if transport >= self.TRANSPORT_TRIES:
                    raise GameAborted(f"{self.model_id} unreachable: {e}")
                await asyncio.sleep(min(2 ** transport, 60) + random.random())
                continue
            usage = data.get("usage") or {}
            rec = {**base, "response": msg.get("content"), "reasoning": msg.get("reasoning"),
                   "finish": choice.get("finish_reason"), "latency": round(time.time() - t0, 2),
                   "prompt_tokens": usage.get("prompt_tokens"), "completion_tokens": usage.get("completion_tokens"),
                   "cost": usage.get("cost")}
            try:
                out = parse_json(msg.get("content") or "")
                if not isinstance(out, dict):
                    raise ValueError("reply is not a JSON object")
            except ValueError as e:
                self.ledger.add({**rec, "error": f"parse: {e}"})
                parse += 1
                if parse < self.PARSE_TRIES:
                    continue
                self.ledger.outcome(self.model_id, False)
                return None  # caller treats None as pass / reject / silence
            self.ledger.add(rec)
            self.ledger.outcome(self.model_id, True)
            return out


class MockAgent:
    """Scripted stand-in: trades for what it misses, accepts if it gets something it needs."""

    LINES = ["Anyone long on {want}?", "Good roll.", "{leader} is pulling ahead, careful.", "I'm open to fair trades.", ""]

    def __init__(self, model_id, seed):
        self.model_id = model_id
        self.rnd = random.Random(seed)

    async def ask(self, system, user, kind, ctx):
        await asyncio.sleep(0)
        h, chat = ctx["hand"], ctx["chat"]
        need = {}
        for cost in (COST["city"], COST["settlement"], COST["road"]):
            need.update({k: v for k, v in missing(h, cost).items() if k not in need})
        say = self.rnd.choice(self.LINES).format(want=next(iter(need), "ore"), leader=ctx.get("leader", "the leader")) if chat and self.rnd.random() < 0.3 else ""
        if kind == "propose":
            spots = [f"S{n}" for n in re.findall(r"S(\d+) ", user.split("POSITIONS")[-1].split("DEVELOPMENT")[0])] or ["S1"]
            spot = self.rnd.choice(spots)
            base = {"plan": self.rnd.choice([["settlement", "dev"], [f"settlement at {spot}", "city", "dev"], ["city", "dev", "auto"], ["road"], [f"road to {spot}", "auto"], ["dev", "dev"], ["auto"], [], None]),
                    "avoid": self.rnd.choice([None, None, [], [self.rnd.choice(spots)]]), "use_card": {"card": self.rnd.choice(["monopoly", "year of plenty", "road building"]), "resources": [self.rnd.choice(RES)]}, "notes": f"T{ctx['turn']}: short on {', '.join(need) or 'nothing'}.",
                    "cards": {c: {self.rnd.choice(RES): 1} for c in ctx["others"]}}
            return {**base, **self.propose(h, chat, need, say, ctx)}
        if kind == "robber":
            tile, victim = self.rnd.choice(ctx["options"])
            return {"thought": "Block them.", "play": self.rnd.random() < 0.6, "tile": tile, "steal_from": victim, "say": "I'm thinking about the robber." if chat and self.rnd.random() < 0.5 else ""}
        if kind == "robber_final":
            stay = self.rnd.random() < 0.6
            tile, victim = ctx["first"] if stay else self.rnd.choice(ctx["options"])
            return {"thought": "Keep." if stay else "Fair point.", "play": True, "tile": tile, "steal_from": victim, "swayed_by": None if stay else self.rnd.choice(ctx["others"]), "say": ""}
        if kind == "answer":
            r = self.reply(h, chat, need, say, {**ctx, "can_counter": True}, "respond") if ctx["give"] and ctx["get"] else {"thought": "Hm.", "decision": "counter", "counter": self.terms(h)}
            d = r["decision"]
            return {**r, "decision": {"counter": "offer", "reject": "pass"}.get(d, d), "offer": r.get("counter")}
        if kind == "pick":
            return {"thought": "That one.", "pick": self.rnd.choice(ctx["options"] + [None]), "say": ""}
        if kind == "verdict":
            return {"thought": "Well.", "kept": self.rnd.choice([True, False, None]), "say": ""}
        if kind == "orders":
            return {"thought": "Go.", "plan": self.rnd.choice([["settlement", "auto"], None]), "say": ""}
        return self.reply(h, chat, need, say, ctx, kind)

    def promise(self, ctx=None):
        if self.rnd.random() < 0.6:
            return None
        return self.rnd.choice([{"kind": "no_robber", "rounds": 2}, {"kind": "leave_spot", "spot": f"S{self.rnd.randrange(54)}", "rounds": 3},
                                {"kind": "no_trade_with", "player": self.rnd.choice(["RED", "BLUE", "WHITE", "ORANGE"]), "rounds": 1},
                                {"kind": "other", "text": "sell you a wheat next time", "rounds": 1}, {"kind": "junk"}])

    def terms(self, h):
        have = [r for r in RES if h[r]] or RES
        g = self.rnd.choice(have)
        return {"give": {g: 1}, "get": {self.rnd.choice([r for r in RES if r != g]): 1}, "promise": self.promise(), "wants_promise": self.promise(), "pitch": ""}

    def propose(self, h, chat, need, say, ctx):
        roll = self.rnd.random()
        if roll < 0.35:
            t = self.terms(h)
            return {"thought": "Ask around.", "say": say, "offer": {**t, "to": "TABLE", "give": t["give"] if self.rnd.random() < 0.5 else {}}}
        if roll < 0.45:
            return {"thought": "Peace.", "say": say, "offer": {"to": self.rnd.choice(ctx["others"]), "promise": {"kind": "no_robber", "rounds": 1}, "wants_promise": {"kind": "no_robber", "rounds": 1}}}
        if not need or self.rnd.random() < 0.3:
            return {"thought": "Nothing worth trading for.", "say": say, "offer": None}
        want = self.rnd.choice(list(need))
        spare = [r for r in RES if h[r] > 0 and r not in need] or [r for r in RES if h[r] > 1 and r != want]
        if not spare:
            return {"thought": "No spare cards.", "say": say, "offer": None}
        give = max(spare, key=lambda r: h[r])
        to = self.rnd.choice(ctx["others"])
        return {"thought": f"Need {want}.", "say": say,
                "offer": {"to": to, "give": {give: 1}, "get": {want: 1}, "promise": self.promise(), "pitch": f"I need {want}, you get {give}." if chat else ""}}

    def reply(self, h, chat, need, say, ctx, kind):
        if kind == "respond":
            give, get = ctx["give"], ctx["get"]
            if any(h.get(r, 0) < n for r, n in give.items()):
                return {"thought": "Can't afford.", "say": "", "decision": "reject"}
            good = any(r in need for r in get) and not any(r in need for r in give)
            if good or self.rnd.random() < 0.25:
                return {"thought": "Useful.", "say": say, "decision": "accept"}
            if ctx.get("can_counter") and self.rnd.random() < 0.3:
                g = {k: v + 1 for k, v in get.items()}
                return {"thought": "Ask for more.", "say": say, "decision": "counter",
                        "counter": {"give": give, "get": g, "pitch": "One more and it's a deal." if chat else ""}}
            return {"thought": "Not useful.", "say": say, "decision": "reject"}
        return {"thought": "", "say": say}
