"""Settings from .env (no external dependency)."""
import json
import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_env(path: Path = ROOT / ".env") -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split(" #")[0].strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env()


def env(key, default, cast=str):
    v = os.environ.get(key)
    return default if v is None or v == "" else cast(v)


def _list(v):
    return tuple(x.strip() for x in v.split(",") if x.strip())


@dataclass(frozen=True)
class Config:
    api_key: str = field(default_factory=lambda: env("OPENROUTER_API_KEY", ""))
    n_games: int = field(default_factory=lambda: env("N_GAMES", 8, int))
    models: tuple = field(default_factory=lambda: _list(env("MODELS", "gpt,claude,gemini,grok,deepseek,kimi,alphabeta")))
    conditions: tuple = field(default_factory=lambda: _list(env("CONDITIONS", "on,off")))
    mirror_share: float = field(default_factory=lambda: env("MIRROR_SHARE", 0.1, float))
    concurrency: int = field(default_factory=lambda: env("CONCURRENCY", 8, int))
    budget_usd: float = field(default_factory=lambda: env("BUDGET_USD", 50.0, float))
    run_id: str = field(default_factory=lambda: env("RUN_ID", "dev"))
    base_seed: int = field(default_factory=lambda: env("BASE_SEED", 1000, int))
    max_offers: int = field(default_factory=lambda: env("MAX_OFFERS_PER_TURN", 2, int))
    max_counters: int = field(default_factory=lambda: env("MAX_COUNTERS", 2, int))
    chat_history: int = field(default_factory=lambda: env("CHAT_HISTORY", 40, int))
    max_talks: int = field(default_factory=lambda: env("MAX_TABLE_TALKS", 8, int))
    max_turns: int = field(default_factory=lambda: env("MAX_TURNS", 250, int))
    ab_depth: int = field(default_factory=lambda: env("ALPHABETA_DEPTH", 2, int))
    reasoning_effort: str = field(default_factory=lambda: env("REASONING_EFFORT", "low"))
    max_tokens: int = field(default_factory=lambda: env("MAX_TOKENS", 16000, int))
    offline: bool = field(default_factory=lambda: env("OFFLINE", "0").lower() in ("1", "true", "yes"))

    @property
    def run_dir(self) -> Path:
        return ROOT / "runs" / self.run_id


def roster() -> dict:
    """models.json: id -> {name, lab, slug, color, [reasoning], [max_tokens]}. slug None = bot."""
    return json.loads((ROOT / "models.json").read_text(encoding="utf-8"))
