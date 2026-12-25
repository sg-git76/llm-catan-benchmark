# Catan Clankers

LLMs negotiate in full games of Catan on the Catanatron engine. An AlphaBeta bot carries out each LLM's plan and never overrides it. Each LLM plays the social and strategic side: table chat, offers, counters, accept/reject, where the robber goes, when to play knights, and an ordered plan of what to build. It sees what a careful human in its seat could see and keeps a private notebook. Trades are scored after the fact with AlphaBeta's value function.

## Setup
```
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt     # Catanatron master, pinned commit (PyPI 3.2.1 lacks domestic trade + AlphaBeta)
copy .env.example .env                            # add OPENROUTER_API_KEY, set N_GAMES
```

## Run
```
python -m clankers.run --check                # one tiny paid call per model: key, slugs, JSON replies, cost
python -m clankers.run --smoke                # 2 real games seating every model, in runs/smoke-v<N>, capped at $10; --games 1 for one
python -m clankers.run --smoke --persona claude=pride,grok=pride --budget 18   # game 1's table with roles the others are not told about; kept off the leaderboard
python -m clankers.run --smoke --persona all=human-like --seed 1005 --budget 18   # everyone talks like people at a game night, on a new board; kept off the leaderboard
python -m clankers.run --plan                 # show the schedule for N_GAMES
python -m clankers.run --offline --games 8    # free pipeline test with scripted mock agents (writes runs/offline)
python -m clankers.run                        # real run via OpenRouter (resumable; stops at BUDGET_USD, on a rejected key, or if a model's replies are mostly unusable)
python -m clankers.analyze                    # every real run (--run X for one) -> frontend/public/data/results.json, games.json, games/<id>.json
python -m clankers.analyze --estimate 600     # $/game from this run, projected to 600 games
cd frontend; npm install; npm run dev -- -p 8765   # the site, at http://localhost:8765 (npm run build writes a static copy to frontend/out)
```

## Layout
| Path | Role |
|---|---|
| `models.json` | roster: id → OpenRouter slug, display name, colour (`slug: null` = AlphaBeta bot seat) |
| `clankers/engine.py` | one game: Catanatron + AlphaBeta, trade window after each roll, fixed dice per seed, event log |
| `clankers/negotiation.py` | offer → counter* → accept/reject, or ask the whole table and take one answer; agreed deals go through Catanatron's native OFFER/ACCEPT/CONFIRM_TRADE; Δ position value per side |
| `clankers/promises.py` | promises that come with a deal: the public record, and whether each was kept; nothing is enforced |
| `clankers/agents.py` | prompts, OpenRouter client (JSON mode, retries, cost ledger), offline mock agent |
| `clankers/builder.py` | the bot: AlphaBeta that values development cards by situation, robs leaders and picks among the moves an LLM's plan allows |
| `clankers/advice.py` | the bot's building advice, shown to LLMs as options without a favourite |
| `clankers/orders.py` | turns an LLM's plan (steps, named spots, spots to avoid, cards to play) into the moves its bot may make |
| `clankers/memory.py` | background card counter, never shown to models; scores their guesses at hidden hands |
| `clankers/observe.py` | state → LLM text observation, player snapshots, board geometry for the viewer |
| `clankers/run.py` | seed blocks (4 seat rotations × chat on/off) + mirror tables, balanced lineups, concurrency, budget stop |
| `clankers/analyze.py` | Plackett–Luce ratings with seed-block bootstrap, win rates, chat effect, trade metrics, export |
| `runs/<RUN_ID>/` | `settings.json`, `schedule.json`, `games/<id>.jsonl` (events), `calls.jsonl` (every prompt, reply, reasoning, error and cost) |
| `frontend/` | the site (Next.js, TypeScript): Results, Games with move-by-move replay, Method. Reads the last exported run from `public/data` |

## Not built yet
- Judge pass: deception, promises and toxicity, labelled from `calls.jsonl` and game logs.
- Ablation pass: persuasion and steering, measured by re-asking a decision with the pitch or chat removed.
- Watching a game live while it runs.

Note: Catanatron is GPL-3.0.
