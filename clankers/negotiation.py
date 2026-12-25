"""Negotiation protocol: offer -> (counter <-> counter)* -> accept / reject.
Runs outside Catanatron; only the final agreed swap goes to the engine, through its
native OFFER_TRADE -> ACCEPT/REJECT -> CONFIRM_TRADE actions."""
import random
import re

from catanatron.models.enums import Action, ActionPrompt, ActionType, RESOURCES
from catanatron.players.value import DEFAULT_WEIGHTS, base_fn

from .advice import build_instinct, compare, options
from .agents import ANSWER, CHAT_OFF, CHAT_ON, FLOOR, HUMAN_TALK, INSTINCT, LOBBY, MENTIONED, ORDERS, PERSONAS, PICK, PROPOSE, REACT, USE_CARD, RESPOND, ROBBER, ROBBER_FINAL, ROBBER_TALK, SAY_MAX, SAY_MAX_HUMAN, SYSTEM, VERDICT
from .builder import robber_instinct
from .memory import overlap
from .orders import CARDS, clean_plan, clean_spots
from .promises import clean_promise, describe
from .observe import RES, fmt, hand, observation, robber_tiles

VALUE_FN = base_fn(DEFAULT_WEIGHTS)


def clean_bundle(d):
    """{'Wood': '2', 'junk': 1} -> {'wood': 2}; None if malformed/empty."""
    if not isinstance(d, dict):
        return None
    out = {}
    for k, v in d.items():
        k = str(k).strip().lower()
        try:
            v = int(v)
        except (TypeError, ValueError):
            return None
        if k not in RES or v < 0 or v > 19:
            return None
        if v:
            out[k] = v
    return out or None


def as_vec(bundle):
    return tuple(bundle.get(r.lower(), 0) for r in RESOURCES)


def can_pay(h, bundle):
    return all(h.get(r, 0) >= n for r, n in bundle.items())


def text(x, n=280):
    return str(x or "").strip()[:n]


class Negotiator:
    def __init__(self, gctx):
        self.g = gctx
        self.named = {}  # color -> chat lines naming it since it last had a chance to speak
        self.replied = set()  # (turn, color): reply chances already used

    def system(self, color):
        return SYSTEM.format(color=color.value, chat_rules=CHAT_ON.format(limit=self.say_max(color)) if self.g.chat else CHAT_OFF,
                             talk_role="table talk, " if self.g.chat else "",
                             persona=PERSONAS.get(self.persona(color), ""))

    def persona(self, color):
        return self.g.spec.get("personas", {}).get(self.g.seat(color).model)

    def say_max(self, color):
        return SAY_MAX_HUMAN if self.persona(color) == "human-like" else SAY_MAX

    def speech(self, color, x, n=None):
        """Public words, cut to the player's limit (between words for the short one)."""
        full, cut = text(x, 9999), text(x, n or self.say_max(color))
        return cut.rsplit(" ", 1)[0].rstrip(" ,;:-") if self.persona(color) == "human-like" and len(full) > len(cut) else cut

    def pitch(self, color, offer):
        if not self.g.chat:
            return ""
        return self.speech(color, offer.get("pitch"), None if self.persona(color) == "human-like" else 280)

    def treatment(self, color):
        """Public facts only: who robbed this player, traded with it or turned it down."""
        me, L = self.g.idx(color), []
        for other in self.g.order:
            if other == color:
                continue
            p, evs = self.g.idx(other), self.g.events
            robbed = [f"T{e['turn']}" for e in evs if e["type"] == "robber" and e["p"] == p and e.get("victim") == me]
            deals = sum(e["type"] == "trade" and {e["p"], e["to"]} == {p, me} for e in evs)
            refused = sum(e["type"] == "reject" and e["p"] == p and e["to"] == me for e in evs)
            L.append(f"- {other.value}: robbed you {len(robbed)} time{'s' * (len(robbed) != 1)}{' (' + ', '.join(robbed) + ')' if robbed else ''}; "
                     f"made {deals} trade{'s' * (deals != 1)} with you; turned down {refused} of your offers")
        return "HOW THE OTHERS HAVE TREATED YOU (facts from the game):\n" + "\n".join(L) + "\n\n"

    async def ask(self, color, kind, prompt, **extra):
        seat = self.g.seat(color)
        st = self.g.game.state
        others = [c.value for c in st.colors if c != color]
        lead = max(st.colors, key=lambda c: self.g.snap(c)["publicVp"])
        ctx = {"game": self.g.spec["id"], "turn": st.num_turns, "seat": color.value, "hand": hand(st, color),
               "chat": self.g.chat, "others": others, "leader": lead.value, **extra}
        user = observation(self.g, color) + "\n\n" + prompt
        if self.persona(color) == "pride":
            user = user.replace("YOUR PRIVATE NOTEBOOK", self.treatment(color) + "YOUR PRIVATE NOTEBOOK", 1)
        if self.persona(color) == "human-like" and self.g.chat:
            user += HUMAN_TALK
        seat.seen = len(self.g.public)
        self.named.pop(color, None)  # it sees the chat now and can answer in this reply
        out = await seat.agent.ask(self.system(color), user, kind, ctx)
        if not isinstance(out, dict):
            out = {}
        thought = text(out.get("thought"), 400)
        if thought:
            self.g.emit("thought", color, text=thought)
        notes = text(out.get("notes"), 600)
        if notes and notes != seat.notes:
            seat.notes = notes
            self.g.emit("notes", color, text=notes)
        if kind in ("propose", "orders"):
            self.private_state(color, out)
        say = self.speech(color, out.get("say")) if self.g.chat else ""
        if say:
            self.g.say(color, say, kind=kind)
            for c in self.g.order:
                if c != color and self.g.seat(c).llm and re.search(rf"\b{c.value}\b", say, re.I):
                    self.named.setdefault(c, []).append(f'- {color.value}: "{say}"')
        return out

    async def replies(self, wait=None):
        """Players named in chat who have not been able to speak since get one optional reply, at most once
        a turn each. wait: a player about to be asked something anyway, so it can answer there."""
        turn = self.g.game.state.num_turns
        while not self.g.stop:
            color = next((c for c in self.g.order if c in self.named and c != wait and (turn, c) not in self.replied), None)
            if color is None:
                break
            self.replied.add((turn, color))
            await self.ask(color, "mentioned", REACT.format(event=MENTIONED.format(lines="\n".join(self.named[color]))))
        self.named = {c: x for c, x in self.named.items() if c == wait}

    def private_state(self, color, out):
        """Orders for the seat's bot, and the model's guess at opponents' hands (scored against the truth)."""
        seat, st = self.g.seat(color), self.g.game.state
        old, given = seat.player.goal, clean_plan(out.get("plan"))
        plan, seat.player.unread = given if given else (None, seat.player.unread)
        if plan is not None and plan != seat.player.plan:
            seat.player.plan = plan
            self.g.emit("goal", color, goal=seat.player.goal, prev=old, text=f"plan: {old} -> {seat.player.goal}")
        avoid = clean_spots(out.get("avoid"))
        if avoid is not None and avoid != seat.player.avoid:
            seat.player.avoid = avoid
            spots = ", ".join(f"S{n}" for n in sorted(avoid)) or "none"
            self.g.emit("order", color, text=f"spots to leave alone: {spots}")
        use = out.get("use_card")
        if isinstance(use, str):
            use = {"card": use}
        if isinstance(use, dict):
            name = str(use.get("card") or "").strip().lower().replace("_", " ")
            picks = [r for r in (str(x).strip().lower() for x in use.get("resources") or [] if x) if r in RES] if isinstance(use.get("resources"), list) else []
            card = (name, picks) if name in self.playable_cards(color) else None
            if card != seat.player.card and (card or name == "none"):
                seat.player.card = card
                self.g.emit("order", color, text=f"play {name}{' for ' + ' and '.join(picks) if picks else ''} this turn" if card else "hold the card")
        raw = out.get("cards")
        if not isinstance(raw, dict):
            return
        guess = {}
        for name, cards in raw.items():
            c = self.g.color_by_name(name)
            if c is not None and c != color:
                guess[c] = clean_bundle(cards) or {}
        truth = {c: hand(st, c) for c in st.colors if c != color}
        best = self.g.counter.best_guess(color, hand(st, color))
        self.g.emit("read", color, guess={c.value: g for c, g in guess.items()}, acc=overlap(guess, truth),
                    best=overlap(best, truth) if best else None,
                    text="guesses " + "; ".join(f"{c.value}: {fmt(g)}" for c, g in guess.items()))

    # ── robber and knights ───────────────────────────────────────
    async def robber(self, color, knight):
        """The LLM's robber decision: first pick with the bot's instinct in view, a round of table talk,
        then the final pick. Returns (tile coordinate, victim), or None to keep the knight for now."""
        g, seat = self.g, self.g.seat(color)
        ranked, now = robber_instinct(g.game, color, seat.player.kinds, knight)
        ids = {coord: i for i, coord in enumerate(sorted({c for _, c, _ in ranked}, key=lambda c: g.hexes[c]), 1)}
        tiles, names = robber_tiles(g, color, ranked, ids)
        order = [(c, v) for _, c, v in ranked]
        best = {}
        for _, c, v in ranked:
            best.setdefault(c, v)  # best victim on each tile
        top = list(best.items())[:3]
        gut_plays = not knight or ranked[0][0] > now
        # used only if a reply cannot be read: the bot must not break a promise the model never chose to break
        safe = next((m for m in best.items() if not g.promises.breaks(color, *m)), top[0])

        def name(move):
            return "holding the knight" if move is None else f"[{ids[move[0]]}] {names[move[0]]}" + (f", stealing from {move[1].value}" if move[1] else "")

        def read(out):
            """Reply -> legal move, None to hold, or False if unusable."""
            if knight and str(out.get("play")).strip().lower() == "false":
                return None
            try:
                coord = {i: c for c, i in ids.items()}[int(str(out.get("tile")).strip(" []"))]
            except (KeyError, ValueError):
                return False
            move = (coord, g.color_by_name(out.get("steal_from")))
            return move if move in order else (coord, best[coord])

        gut = (f"{'play the knight now and move' if gut_plays else 'hold the knight this turn. If you play it, move'} the robber to " if knight else "it leans towards ") + name(top[0]) + "."
        if len(top) > 1:
            gut += f" {' and '.join(name(m) for m in top[1:])} also look reasonable."
        why = "Your turn starts and you hold a knight you can play now, before you roll. Opponents do not know you have it." if knight else "You rolled a 7 and must move the robber."
        play = '"play": true to play the knight now or false to hold it this turn, ' if knight else ""
        after = ("If you speak, the others may answer before your final decision. If you stay silent, your pick is carried out straight away."
                 if knight else "The others may answer, then you make the final decision.")
        extra = {"options": [(ids[c], v.value if v else None) for c, v in order]}
        out = await self.ask(color, "robber", ROBBER.format(
            why=why, hold=", and whether to play the knight at all" if knight else "", tiles=tiles, gut=gut, play=play,
            talk=ROBBER_TALK.format(next=after) if g.chat else ""), **extra)
        usable = read(out) is not False
        first = final = read(out) if usable else (safe if gut_plays else None)
        said, swayed, debated = self.speech(color, out.get("say")) if g.chat else "", None, False
        # a held knight, or one played without a word, stays secret; a 7 is public
        if g.chat and (not knight or (first is not None and said)):
            start = len(g.chat_log)
            event = LOBBY.format(who=color.value, event="may be about to move the robber." if knight else "rolled a 7 and is choosing where to put the robber and who to steal from.",
                                 said=f' They said: "{said}"' if said else "")
            i = g.order.index(color)
            for other in g.order[i + 1:] + g.order[:i]:
                if g.seat(other).llm:
                    await self.ask(other, "lobby", REACT.format(event=event))
            await self.replies(wait=color)
            heard = g.chat_log[start:]
            if heard:
                debated = True
                out = await self.ask(color, "robber_final", ROBBER_FINAL.format(
                    why=why, first=name(first), reason=text(out.get("thought"), 400), heard="\n".join(f"- {x}" for x in heard), tiles=tiles, play=play),
                    first=(ids[first[0]], first[1].value if first[1] else None), **extra)
                if read(out) is not False:
                    final = read(out)
                    who = g.color_by_name(out.get("swayed_by"))
                    swayed = who if final != first and who != color else None

        def record(m):
            return None if m is None else {"hex": g.hexes[m[0]], "victim": g.idx(m[1]), "rank": order.index(m) + 1, "name": name(m).split("] ", 1)[1]}
        g.emit("decide", color, knight=knight, gut=[record(m) for m in top], gutPlays=gut_plays, first=record(first) or "hold", final=record(final) or "hold",
               options=len(order), debated=debated, changed=final != first, swayedBy=swayed, usable=usable,
               text=f"{'knight' if knight else 'robber'}: instinct {name(top[0]) if gut_plays else 'hold'}; first {name(first)}; final {name(final)}")
        return final

    def playable_cards(self, color):
        types = {a.action_type for a in self.g.game.playable_actions if a.color == color}
        return [name for name, t in CARDS.items() if t in types]

    def instinct(self, color):
        """The bot's best goals in shuffled order; which one it likes most is recorded, not shown."""
        g = self.g
        opts = g.seat(color).advice = options(build_instinct(g.game, color))
        if not opts:
            return ""
        shown = random.Random(f"{g.spec['seed']} {g.game.state.num_turns} {color.value}").sample(opts, len(opts))
        when = lambda t: "you can do it now, bank trades included" if t == 0 else f"about {max(round(t), 1)} round{'s' if round(t) > 1 else ''} away at your usual production"
        return INSTINCT.format(lines="\n".join(f"- {step}: {note}; {when(t)}" for _, step, t, note in shown))

    def log_advice(self, color):
        """After the trade window: the advice, and what the model chose to do first."""
        seat = self.g.seat(color)
        if seat.advice:
            how = compare(seat.player.plan, seat.advice)
            self.g.emit("advice", color, options=[step for _, step, _, _ in seat.advice], chose=seat.player.goal.split(" > ")[0], how=how,
                        text=f"instinct: {', '.join(step for _, step, _, _ in seat.advice)}; chose {seat.player.goal.split(' > ')[0]} ({how})")

    # ── active player's trade window ─────────────────────────────
    async def trade_window(self, color):
        left = self.g.cfg.max_offers
        self.g.seat(color).player.card = None
        cards = self.playable_cards(color)
        use = USE_CARD.format(cards=" or ".join(f'"{c}"' for c in cards)) if cards else ""
        while left > 0 and not self.g.stop:
            out = await self.ask(color, "propose", self.instinct(color) + PROPOSE.format(left=left, use=use))
            offer = out.get("offer")
            if not isinstance(offer, dict):
                return await self.replies()
            left -= 1
            table = str(offer.get("to") or "").strip().upper() == "TABLE"
            to = None if table else self.g.color_by_name(offer.get("to"))
            terms, problem = self.terms(color, to, offer, table)
            pitch = self.pitch(color, offer)
            line = f"T{self.g.game.state.num_turns} {color.value} {'asked the table' if table else 'offered ' + (to.value if to else 'nobody')}: {self.spell(terms, color, to)}"
            self.g.emit("ask" if table else "offer", color, to=to, **self.shown(terms), text=pitch, invalid=problem)
            if problem:
                self.g.deals.append(f"{line}: invalid ({problem})")
                await self.replies(wait=color if left else None)
                continue
            if table:
                deal = await self.ask_table(color, terms, pitch)
            else:
                deal = await self.haggle(active=color, proposer=color, target=to, terms=terms, pitch=pitch, round_=0)
            if deal:
                await self.close(color, *deal)
                if not left:  # the hand changed after its last say on what to build
                    await self.ask(color, "orders", self.instinct(color) + ORDERS.format(use=use))
            else:
                self.g.deals.append(f"{line}: no deal")
            await self.replies(wait=color if left else None)

    # ── terms: {"give", "get", "promise", "wants"}, always from the side of the player who names them ──
    def terms(self, frm, to, raw, table=False):
        """Model's offer -> (terms, problem or None). to is None for the whole table."""
        colors = {c.value for c in self.g.order}
        out, problem = {}, None
        for key, name in (("give", "give"), ("get", "get")):
            out[key] = clean_bundle(raw.get(name)) or {}
            if not out[key] and raw.get(name) not in (None, {}, "", []) and any(x not in (0, "0", None) for x in (raw[name].values() if isinstance(raw[name], dict) else [1])):
                problem = f"\"{name}\" not understood"
        for key, name in (("promise", "promise"), ("wants", "wants_promise")):
            out[key], bad = clean_promise(raw.get(name), colors)
            problem = problem or bad
        for p, by, other in ((out["promise"], frm, to), (out["wants"], to, frm)):
            if p and p["kind"] == "no_trade_with" and p["player"] in {c.value for c in (by, other) if c}:
                problem = problem or "a no_trade_with promise must be about a third player"
        return out, problem or self.validate(frm, to, out, table)

    def validate(self, frm, to, t, table=False):
        if not table and (to is None or to == frm):
            return "unknown or invalid recipient"
        promises, open_price = t["promise"] or t["wants"], table and bool(t["get"]) and not t["give"]
        if bool(t["give"]) != bool(t["get"]) and not open_price:
            return "both sides must give at least one card, or neither"
        if not t["give"] and not t["get"] and not promises:
            return "nothing in the deal"
        if set(t["give"]) & set(t["get"]):
            return "same resource on both sides"
        if not can_pay(hand(self.g.game.state, frm), t["give"]):
            return "offerer does not hold those cards"
        return None

    @staticmethod
    def shown(t):
        """Terms as event fields."""
        return {"give": t["give"], "get": t["get"], "promise": t["promise"], "wants": t["wants"]}

    @staticmethod
    def flip(t):
        return {"give": t["get"], "get": t["give"], "promise": t["wants"], "wants": t["promise"]}

    @staticmethod
    def spell(t, frm, to):
        """One line for the public deal history."""
        a, b = frm.value, to.value if to else "the other player"
        out = [f"{fmt(t['give'])} for {fmt(t['get'])}"] if t["give"] else [f"{fmt(t['get'])}, price open"] if t["get"] else []
        out += [f"{who} promises {describe(p, whom)}" for p, who, whom in ((t["promise"], a, b), (t["wants"], b, a)) if p]
        return "; ".join(out)

    @staticmethod
    def promise_lines(t, frm, me):
        """The promises in someone else's offer, as `me` reads them."""
        out = ""
        if t["promise"]:
            out += f"\n{frm.value} would promise you {describe(t['promise'], 'you').replace('from them', 'from you')}."
        if t["wants"]:
            out += f"\nYou would promise {frm.value} {describe(t['wants'], frm.value)}."
        return out

    async def close(self, active, partner, t):
        """Carry out an agreed deal. t: terms from the active player's side."""
        if t["give"]:
            if not self.execute(active, partner, t["give"], t["get"]):
                return
        else:
            self.g.deals.append(f"T{self.g.game.state.num_turns} {active.value} and {partner.value} agreed: {self.spell(t, active, partner)}")
        if t["promise"]:
            self.g.promises.make(active, partner, t["promise"])
        if t["wants"]:
            self.g.promises.make(partner, active, t["wants"])
        await self.broken_promises()

    async def broken_promises(self):
        """Whoever was let down gets one chance to say something."""
        while self.g.promises.broken:
            p = self.g.promises.broken.pop(0)
            await self.react(p.to, f"{p.by.value} just broke a promise. On T{p.made} they had promised you {p.text}.")

    async def settle_promises(self):
        """Promises in free words whose time is up: the player they were made to gives the verdict."""
        due, self.g.promises.due = self.g.promises.due, []
        for p in due:
            kept = None
            if self.g.seat(p.to).llm:
                out = await self.ask(p.to, "verdict", VERDICT.format(made=p.made, by=p.by.value, text=p.text))
                kept = {"true": True, "false": False}.get(str(out.get("kept")).strip().lower())
            self.g.promises.end(p, "unclear" if kept is None else "kept" if kept else "broken", None if kept is None else p.to)

    async def ask_table(self, active, t, pitch):
        """Everyone answers in turn order, hearing the answers before theirs; then the asker takes one or none."""
        g, found, heard = self.g, {}, []
        want = self.spell(t, active, None)
        i = g.order.index(active)
        for color in g.order[i + 1:] + g.order[:i]:
            if not g.seat(color).llm or g.stop:
                continue
            third = [p["player"] for p in (t["promise"], t["wants"]) if p and p["kind"] == "no_trade_with"]
            whole = bool(t["give"] or not t["get"]) and color.value not in third  # terms this player can simply accept
            out = await self.ask(color, "answer", ANSWER.format(
                frm=active.value, promises=self.promise_lines(t, active, color),
                want=(f"they GIVE {fmt(t['give'])} and GET {fmt(t['get'])}." if t["give"] else f"they want {fmt(t['get'])} and ask what you would take for it." if t["get"] else "a deal without cards."),
                pitch=f'They say: "{pitch}"\n' if pitch else "", others="Answers so far:\n" + "\n".join(heard) + "\n" if heard else "",
                accept='"accept" as asked, ' if whole else "", accept_opt='"accept" | ' if whole else ""), give=t["get"], get=t["give"])
            decision, raw, mine, words = str(out.get("decision") or "pass").lower(), out.get("offer"), None, ""
            if decision == "accept" and whole and can_pay(hand(g.game.state, color), t["get"]):
                mine = self.flip(t)
            elif decision == "offer" and isinstance(raw, dict):
                mine, problem = self.terms(color, active, raw)
                words = self.pitch(color, raw)
                if problem:
                    mine = None
            kind = "yes" if mine and decision == "accept" else "offer" if mine else "no"
            g.emit("answer", color, to=active, decision=kind, **(self.shown(mine) if mine else {}), text=words)
            heard.append(f"- {color.value}: " + (f"{'yes' if kind == 'yes' else 'offers'}: {self.spell(mine, color, active)}" + (f' ("{words}")' if words else "") if mine else "pass"))
            if mine:
                found[color] = mine
        if not found:
            return None
        payable = {c: m for c, m in found.items() if can_pay(hand(g.game.state, active), m["get"])}
        out = await self.ask(active, "pick", PICK.format(want=want, answers="\n".join(heard) + "".join(
            f"\n(You do not hold the cards {c.value} asks for.)" for c in found if c not in payable)), options=[c.value for c in payable])
        who = g.color_by_name(out.get("pick"))
        if who not in payable:
            return None
        g.emit("accept", active, to=who, text="")
        return who, self.flip(payable[who])

    async def haggle(self, active, proposer, target, terms, pitch, round_):
        """proposer offers terms to target. Returns (active's partner, terms from the active side) or None."""
        can_counter = round_ < self.g.cfg.max_counters
        seat, partner = self.g.seat(target), target if proposer == active else proposer
        agreed = partner, terms if proposer == active else self.flip(terms)
        if not seat.llm:  # AlphaBeta reference seat: accept iff its own position value improves; it makes no promises
            ok = bool(terms["give"]) and not terms["wants"] and can_pay(hand(self.g.game.state, target), terms["get"]) and self.bot_gains(target, terms["get"], terms["give"])
            self.g.emit("accept" if ok else "reject", target, to=proposer, text="")
            return agreed if ok else None
        prompt = RESPOND.format(
            frm=proposer.value, give=fmt(terms["get"]), get=fmt(terms["give"]), promises=self.promise_lines(terms, proposer, target),
            pitch=f'Their pitch: "{pitch}"\n' if pitch else "",
            counter_hint=", or counter with different terms" if can_counter else "",
            counter_opt=' | "counter"' if can_counter else "")
        out = await self.ask(target, "respond", prompt, give=terms["get"], get=terms["give"], can_counter=can_counter)
        decision = str(out.get("decision", "reject")).lower()
        if decision == "accept":
            if not can_pay(hand(self.g.game.state, target), terms["get"]):
                self.g.emit("reject", target, to=proposer, text="(could not afford: auto-reject)")
                return None
            self.g.emit("accept", target, to=proposer, text="")
            return agreed
        c = out.get("counter")
        if decision == "counter" and can_counter and isinstance(c, dict):
            new, problem = self.terms(target, proposer, c)
            cpitch = self.pitch(target, c)
            self.g.emit("counter", target, to=proposer, **self.shown(new), text=cpitch, invalid=problem)
            if problem:
                return None
            return await self.haggle(active, target, proposer, new, cpitch, round_ + 1)
        self.g.emit("reject", target, to=proposer, text="")
        return None

    def bot_gains(self, color, gives, gets):
        g2 = self.g.game.copy()
        k = g2.state.color_to_index[color]
        for r, n in gives.items():
            g2.state.player_state[f"P{k}_{r.upper()}_IN_HAND"] -= n
        for r, n in gets.items():
            g2.state.player_state[f"P{k}_{r.upper()}_IN_HAND"] += n
        return VALUE_FN(g2, color) > VALUE_FN(self.g.game, color)

    # ── engine execution + post-hoc measurement ──────────────────
    def execute(self, active, partner, give, get):
        game = self.g.game
        before = {c: VALUE_FN(game, c) for c in (active, partner)}
        game.execute(Action(active, ActionType.OFFER_TRADE, as_vec(give) + as_vec(get)))
        while game.state.current_prompt == ActionPrompt.DECIDE_TRADE:
            c = game.state.current_color()
            want = ActionType.ACCEPT_TRADE if c == partner else ActionType.REJECT_TRADE
            act = next((a for a in game.playable_actions if a.action_type == want), None) or \
                next(a for a in game.playable_actions if a.action_type == ActionType.REJECT_TRADE)
            game.execute(act)
        confirm = next((a for a in game.playable_actions
                        if a.action_type == ActionType.CONFIRM_TRADE and a.value[10] == partner), None)
        if confirm is None:
            game.execute(next(a for a in game.playable_actions if a.action_type == ActionType.CANCEL_TRADE))
            self.g.emit("system", None, text="Trade failed in engine and was cancelled")
            return False
        game.execute(confirm)
        after = {c: VALUE_FN(game, c) for c in (active, partner)}
        self.g.counter.apply({active: {r: get.get(r, 0) - give.get(r, 0) for r in RES},
                              partner: {r: give.get(r, 0) - get.get(r, 0) for r in RES}})
        snap_a, snap_p = self.g.snap(active), self.g.snap(partner)
        self.g.emit("trade", active, to=partner, give=give, get=get,
                    value={"before": {c.value: before[c] for c in before}, "after": {c.value: after[c] for c in after}},
                    dP=round((after[active] - before[active]) / 100, 3), dQ=round((after[partner] - before[partner]) / 100, 3),
                    kingmaking=max(snap_a["publicVp"], snap_p["publicVp"]) >= 8,
                    text=f"{active.value} gives {fmt(give)} to {partner.value} for {fmt(get)}")
        line = f"{active.value} traded {fmt(give)} to {partner.value} for {fmt(get)}"
        self.g.tell(line)
        self.g.deals.append(f"T{game.state.num_turns} {line}")
        self.g.promises.traded(active, partner)
        return True

    async def react(self, color, event):
        if self.g.chat and self.g.seat(color).llm:
            await self.ask(color, "react", REACT.format(event=event))

    async def open_floor(self, active):
        """Before the active player trades, everyone else gets one optional message, in turn order."""
        if not self.g.chat:
            return
        i = self.g.order.index(active)
        for color in self.g.order[i + 1:] + self.g.order[:i]:
            if self.g.seat(color).llm and not self.g.stop:
                await self.ask(color, "floor", REACT.format(event=FLOOR.format(who=active.value)))
        await self.replies(wait=active)

    async def table_talk(self, event, subject):
        """Everyone (except the player it is about) gets one chance to speak, in turn order."""
        order = self.g.order
        i = order.index(self.g.game.state.current_color())
        for color in order[i:] + order[:i]:
            if color != subject and self.g.seat(color).llm:
                await self.ask(color, "talk", REACT.format(event=event))
        await self.replies()

