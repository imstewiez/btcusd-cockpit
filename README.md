# BTCUSD Intraday Cockpit

Local, **advisory-only, read-only** market cockpit for manual BTCUSD trading in MetaTrader 5
(target setup: `PUPrime-Demo`, Hedge, symbol `BTCUSD`). It combines free public market feeds
with an optional read-only MT5 sidecar, a clean multi-timeframe chart, order-flow/positioning
context, factual regime tags and an MT5 contract-spec risk calculator.

Nothing in this app places, modifies, closes or cancels orders, and nothing here is financial
advice or a buy/sell signal.

## Quick start

**Prerequisites:** Node.js 24+ (uses built-in `node:sqlite` and native `fetch`), npm, and a
modern browser. Tested on Windows 11 with Node v24.19.0, npm 11.17.0 and Chrome.

```powershell
npm install
npm run build        # build web/dist
npm start            # hub + API + built web UI on http://127.0.0.1:8787
```

Open <http://127.0.0.1:8787>. The initial feed connection and five-timeframe candle backfill
complete within a few seconds; the health strip shows each feed's status, latency and age.

For development with Vite hot reload:

```powershell
npm run dev          # hub on 8787 + Vite dev server on http://127.0.0.1:5173
```

In dev mode open <http://127.0.0.1:5173>; Vite proxies `/api` and `/ws` to the hub. Stop any
running `npm start` hub first, otherwise the dev hub cannot bind port 8787.

### Checks

```powershell
npm run check        # strict TypeScript (server + web) then all Vitest suites
npm test             # tests only
npm run typecheck    # typecheck only
```

The test suite covers indicator math, lot sizing, regime tags, feed parsers, flow/OI/book/
liquidation/candle trackers, settings validation, persistence, HTTP/WS behavior, MT5 sidecar
output parsing, staleness, reconnect failover and derived-metric gating. Tests use no live
network feeds.

## What is on screen

| Zone | Contents |
| --- | --- |
| **Top bar** | MT5-equivalent reference price (spot reference + manual basis offset), raw spot reference, Coinbase spot vs perp basis (USD and %), UTC / Europe-Lisbon / Asia-Tokyo / London / New York clocks, hub connection pill with RTT. Asia/London/NY show cash-session open/closed badges by local weekday/time (holidays not tracked; BTC trades 24/7). |
| **Health strip** | Seven feed dots (Coinbase spot/book, Binance futures/liq, Bybit linear/liq, Deribit DVOL), latency or age, MT5 sidecar status, and manual MT5 basis offset / spread inputs. |
| **Price & context** | `lightweight-charts` candlesticks for Coinbase BTC-USD spot with M1/M5/M15/H1/D1 tabs (default M5), session VWAP, session high/low, previous-day high/low (UTC days), saved horizontal levels at prices you enter. All spot-derived prices/levels/VWAP and the chart shift by the manual MT5 basis offset; saved levels are treated as MT5 prices and are not shifted. |
| **Order flow & positioning** | Rolling aggressive taker delta/CVD for 1m/5m/15m (Binance USD-M `aggTrade`, Bybit `publicTrade` failover); Bybit open interest with 1m/5m/15m/1h deltas; funding rate + next-funding countdown + 24h sparkline; Deribit DVOL + estimated expiration price + 24h sparkline; observed liquidations split long/short over 5m and 1h; condensed Coinbase full-book depth: six USD-percent bands plus top levels per side. |
| **Decision strip** | Factual, threshold-based regime tags with a "why this tag" breakdown (rule + raw inputs), and the MT5 risk calculator with editable persisted contract specs. |

The regime tags are descriptors such as `OI ↑ + Price ↑`, `Funding elevated +`, `Perp premium +`,
`Taker buy skew (15m)`, `Liquidation spike (observed)` and `Basis > MT5 spread`. They are
computed from raw inputs against fixed thresholds in `shared/thresholds.ts`; stale inputs are
never used. There are no "BUY"/"SELL" recommendations.

## Data sources and freshness

Endpoints were probed live before adapters were finalized; raw captures are kept in
`docs/feeds/`. Every feed is isolated behind its own adapter and health entry, with handshake
timeouts, exponential-backoff reconnects, protocol pings and 24h connection rotation. Feed
URLs are fixed in `server/src/config.ts` for the verified public endpoints.

| Health key | Venue / channels | Used for | Stale after |
| --- | --- | --- | --- |
| `coinbase_spot` | Coinbase Advanced Trade WS: `ticker`, `market_trades`, `heartbeats` | Canonical spot reference mid (BTC-USD); spot candles built server-side from live trades | 15 s |
| `coinbase_book` | Coinbase Exchange WS: `level2_batch` full book | Condensed depth bands and top levels | 30 s |
| `binance` | Binance USD-M routed WS: `aggTrade`, `markPrice@1s`, `!forceOrder@arr` | Primary taker flow; mark-price/funding fallback; liquidations | 10 s |
| `binance_liq` | Binance `forceOrder` events (BTCUSDT only) | Observed long/short liquidations | event-driven (`null`) |
| `bybit` | Bybit V5 linear WS `tickers` + `publicTrade` + REST tickers poll every 10 s | Perp mark, open interest, funding, OI samples, flow failover | 10 s |
| `bybit_liq` | Bybit `allLiquidation` | Observed liquidations | event-driven (`null`) |
| `deribit` | Deribit public WS: `deribit_volatility_index.btc_usd`, `estimated_expiration_price.btc_usd` | DVOL and estimated expiration price | 20 s |

Freshness rules:

- A streaming source becomes `STALE` when its last valid message is older than its window;
  `health` keeps the last valid timestamp/age. Disconnected transports show `RECONNECTING`.
- Event-driven liquidation feeds have no staleness window: quiet markets show `ok · no events yet`
  and never fake events.
- When a source is stale/reconnecting, dependent values are withheld or marked stale:
  - spot stale → reference falls back to the perp mark with an explicit
    `SPOT DOWN · PERP FALLBACK` chip; spot-based basis is withheld;
  - perp stale → no perp mark, basis, funding or OI; reference falls back to spot only;
  - book stale (or last book state >30 s old) → depth bands/levels withheld and the card shows
    a STALE banner; DVOL shows STALE/WAITING and its value is withheld when Deribit is stale.
- Flow windows are marked `partial Xs/Ys` until the full window has been continuously
  observed. Windows reset on a flow-source switch or a gap longer than 5 s. Liquidations are
  always labelled `OBSERVED · PARTIAL`.

## MT5 basis offset and manual specs

The hub has no dependency on MT5 to run. Two manual controls in the health strip adapt the
spot-based cockpit to your broker:

- **MT5 basis offset (USD):** added to the displayed MT5-equivalent reference, chart/levels/
  VWAP, and risk-calculator `ref` buttons. Basis always compares raw Coinbase spot with the
  perp mark, independent of this offset. Saved levels are MT5 prices and are drawn unshifted.
- **MT5 spread (USD):** used for display and the `Basis > MT5 spread` tag.

The risk calculator defaults are placeholders (balance 10,000; risk 1%; tick size 0.01; tick
value 0.01; volume min 0.01; max 100; step 0.01; digits 2; leverage 100). Verify them against
your MT5 `BTCUSD` specification, or use the optional sidecar below.

Calculator math (`shared/sizing.ts`):

- stop below entry = long; stop above entry = short;
- `risk budget = balance × risk %`;
- `loss per lot = (|entry − stop| ÷ tick size) × tick value`;
- `raw lots = risk budget ÷ loss per lot`;
- lots are rounded **down** to the volume step and clamped to min/max;
- if even the minimum lot would risk more than the budget, no size is shown and the minimum-lot
  risk is reported;
- optional take-profit adds reward:risk; notional and margin are informational estimates.

Inputs persist locally on blur. Empty fields revert to the saved value; invalid values show an
inline error and are rejected by the hub with HTTP 400.

## Optional read-only MT5 sidecar

On Windows, with Python 3.10+ and the official `MetaTrader5` package installed, the hub can poll
a short-lived Python script every ~6 s to show live MT5 account balance, symbol specs, tick and
open-position count, and to enable **Use MT5 balance + symbol specs**.

```powershell
pip install MetaTrader5
# keep the MT5 terminal running and logged in to PUPrime-Demo, then start the cockpit
npm start
```

`sidecar/mt5_readonly.py` prints one JSON line and exits. It only reads state: `initialize`,
`account_info`, `symbol_info`, `symbol_info_tick`, `positions_get`, `shutdown`. There are no
order-placement, modification, cancellation or position-closing calls anywhere in the project.

- The hub finds a real `python` via `where.exe python` (skipping the Microsoft Store stub) or
  uses `MT5_PYTHON` if set to an explicit interpreter path.
- If no real Python or `MetaTrader5` package is available, the UI shows `MT5 OFFLINE` and the
  cockpit remains fully usable with manual specs. Set `MT5_SIDECAR=off` to force that mode.
- The sidecar is advisory context only; verify all prices and specs in MT5 before trading.

## Persistence

SQLite via Node's built-in `node:sqlite` at `data/cockpit.db` (override with `HUB_DB_PATH`):

- settings: manual MT5 offset/spread, selected chart timeframe, saved levels (by MT5 price),
  risk inputs and contract specs, with the original last-change `updatedAt` preserved across
  restarts;
- sampled history: DVOL, open interest and funding every 15 s, retained 14 days, pruned on
  startup; recent OI samples are seeded back into the rolling delta tracker on restart.

History is exposed through `GET /api/history`. Delete `data/cockpit.db*` while the hub is
stopped to reset settings/history.

## Local API and WebSocket protocol

Hub binds `127.0.0.1:8787` by default.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Hub memory, uptime, event-loop lag percentiles, feed health, backfill flags, WS client count |
| `GET /api/state` | Fresh full `DashboardState` (reference, basis, levels, flow, OI, funding, DVOL, liquidations, book, tags, health, settings, MT5, candles/VWAP) |
| `GET /api/candles?tf=M1\|M5\|M15\|H1\|D1` | Candles + VWAP for one timeframe (400 if invalid) |
| `GET /api/history?metric=dvol\|oi\|funding&hours=1..336` | Persisted samples (400 on invalid metric/hours) |
| `PATCH /api/settings` | Validated partial update of `mt5Offset`, `chartTf`, `savedLevels`, `risk`; returns saved settings or 400 |
| `WS /ws` | `snapshot` on connect; coalesced `patch` (250 ms timer, ≤ ~4 Hz); `candles` after backfill; `pong`. Client messages: `{type:"ping",ts}` and `{type:"refresh"}` (max 16 KB) |

On reconnect the browser replaces local state with the fresh snapshot rather than merging stale
data. `scripts/cdp.mjs` is a small dev helper for headless Chrome screenshots and UI smoke
checks (Chrome path can be overridden with `--chrome`).

## Project layout

```text
shared/                  Domain types, timeframe metadata, thresholds, indicator math,
                         lot sizing, regime tags (pure, unit-tested)
server/src/
  hub.ts                 Orchestrator: ingestion, derived state, coalesced patch scheduling,
                         settings/history API helpers, backfill, MT5 runner hookup
  server.ts              Fastify app, REST + WS endpoints, static web serving, shutdown
  ws-client.ts           Reconnecting WS client (timeouts, pings, backoff, rotation)
  feeds/                 Binance, Bybit (+ REST poller), Coinbase (spot + book), Deribit
  normalize/parsers.ts   Hand-rolled boundary guards and payload normalizers
  state/                 Flow, OI, liquidations, order book, candles/VWAP, health, settings, SQLite
  mt5.ts                 Optional read-only Python sidecar runner and output validator
  perf.ts                Memory + event-loop delay snapshot for /api/health
server/test/             Vitest suites (parsers, trackers, settings, HTTP/WS, staleness, …)
web/src/                 React UI (components, hooks, styles) built by Vite
sidecar/mt5_readonly.py  Optional read-only MT5 state snapshot script
docs/DECISIONS.md        Durable scope and design decisions
docs/feeds/              Raw live endpoint probes captured 2026-12-25
PROGRESS.md              Session log: done / next / known issues
AGENTS.md                Working agreement for future agents
```

## Configuration

Copy `.env.example` to `.env` if you need overrides; `.env` is ignored by git. See the example
file for all variables (`HUB_HOST`, `HUB_PORT`, `HUB_DB_PATH`, `WEB_DIST`, `HUB_LOG_LEVEL`,
`MT5_SYMBOL`, `MT5_SIDECAR`, `MT5_PYTHON`, `MT5_TERMINAL_PATH`). No API keys are required; no
secrets belong in the repository.

## Known limitations and caveats

- **Liquidations are observed snapshots, not exchange totals.** Binance `forceOrder` is
  BTCUSDT-only and snapshot-throttled; Bybit notional is estimated as size × bankruptcy price.
  Use the long/short split as a partial signal, not a full-market total.
- **Venue specificity:** CVD/flow comes from whichever single venue is active (Binance primary,
  Bybit failover); Bybit OI is venue-specific. Switching source or a >5 s gap resets flow windows.
- **Spot vs MT5 candles:** the chart is Coinbase BTC-USD spot, not MT5 broker candles. Broker
  basis, spread, session boundaries and feed latency can differ. The manual basis offset aligns
  displayed spot levels to MT5, but it is an approximation; saved levels stay at MT5 prices.
  The current spot candle can briefly undercount immediately after startup until the next
  trades/backfill arrive.
- **Event-driven feeds never go stale on quiet markets** by design; a live socket with no
  recent liquidations is healthy, not stale.
- **Session badges** are local-time weekday/time checks and do not include exchange holidays.
- **Feed endpoints are hardcoded** to the endpoints verified on 2026-12-25 (including Binance's
  routed `/market/stream` endpoint). If a venue changes its URL, update
  `server/src/config.ts` and re-run the parser tests/probes.
- **Single-user/local:** no authentication; keep `HUB_HOST` on loopback. Do not expose the hub
  to a network.
- **Performance metric:** `/api/health` event-loop lag subtracts the 10 ms sampling floor from
  `monitorEventLoopDelay`; values are approximate and can spike during system-wide pauses.

## Not financial advice

All prices, deltas, tags and lot sizes are informational only, derived from third-party free
feeds that may be delayed, partial, stale or wrong. You are responsible for every order you
place in MetaTrader 5.
