# Catan Clankers: frontend prototype

A static site (plain HTML, CSS and JS, no build step), like clocktowerbench. **Everything is mock data.**

```
python -m http.server 8765 --bind 127.0.0.1 --directory frontend
```
Then open http://127.0.0.1:8765.

| File | What it is |
|---|---|
| `js/data.js` | Mock benchmark numbers, model list and colours, research findings. The real pipeline would generate this from game logs. |
| `js/sim.js` | Fake game simulator. Emits the event stream (rolls, builds, robber, offer/counter/accept/reject, chat, private reasoning, promises, post-hoc Δ scores) that the real Catanatron + negotiation layer will produce. |
| `js/charts.js` | Small SVG charts with tooltips. |
| `js/app.js` | Views: Results, Live table / replay, Game archive, Method. |

The event schema in `sim.js` (`{type, p, to, give, get, text, deceptive, claim, dP, dQ, ...}`) is a first draft of the log format.
