# Decisions & Context

Durable record of scope and design decisions. Newest decisions are kept alongside the
original operator agreements so future sessions do not lose context.

## Operator agreements (2026-12-25)

| Topic | Decision | Notes |
| --- | --- | --- |
| Product | BTCUSD intraday cockpit | Local decision-support dashboard for manual MT5 trades |
| Horizon | Intraday multi-timeframe | Focus M5–H1; context M1–D1 |
| MT5 integration | Advisory / read-only | Target `PUPrime-Demo` (Hedge), `BTCUSD`, terminal build 6230 |
| Execution | Manual only | The app has no order placement/modification/cancellation calls |
| Output | Facts, not signals | No BUY/SELL calls, no predictive or profitability claims |
| Form | Local browser app | Hub on `127.0.0.1`; UI language English, dark, dense, fast |
| Data | Free public feeds first | No API keys required; endpoint probes stored in `docs/feeds/` |
| Persistence | Lightweight and local | Settings and sampled OI/funding/DVOL survive restarts |
| Autonomy | Proceed with local builds/tests | Stop only for secrets, spending, destructive actions, live trading, publishing |

## Implementation decisions (2026-12-25 build)

### Stack and layout

- **Single Node/TypeScript process** for hub + REST + WebSocket + static web hosting:
  Fastify 5, `ws`, `@fastify/static`, built-in `node:sqlite`, native `fetch`.
- **Web:** React 19, Vite 6, plain CSS, `lightweight-charts` 4.2.x, Canvas 2D sparklines.
- **Tests:** Vitest; strict TypeScript for both server and web.
- **Package manager:** `npm` (lockfile `package-lock.json`). The earlier plan named pnpm/uv,
  but those tools were absent on the target machine; Node 24 + npm alone is sufficient.
- **Validation:** hand-rolled boundary guards in `server/src/normalize/parsers.ts` and
  `server/src/state/settings.ts` instead of adding Zod.
- **Layout:** `shared/`, `server/`, `web/`, `sidecar/`, `scripts/`, `docs/` — replacing the
  initial sketch of `packages/shared`, `services/hub`, `services/mt5-bridge`, `apps/web`.
  There is no separate always-on MT5 WebSocket bridge; the optional sidecar is invoked by
  the hub as a short-lived process.

### Reference price, basis and MT5 offset

- **Canonical reference:** Coinbase BTC-USD spot mid from Advanced Trade WS `ticker` (mid of
  bid/ask when two-sided, else last trade price).
- **Spot fallback:** if Coinbase spot is stale/unavailable and Bybit perp mark is fresh, use
  the perp mark with `kind: "perp_mark_fallback"` and the UI chip `SPOT DOWN · PERP FALLBACK`.
  With neither fresh, reference is `null` and the UI shows no fresh reference (never a made-up
  price).
- **Basis:** `perp mark − spot` (USD and `% of spot`), only when both spot and perp are fresh.
  It is always raw spot vs perp, independent of the manual MT5 offset.
- **Manual MT5 offset:** `basis` (signed USD) shifts only displayed MT5-equivalent values:
  top-bar reference, chart candles/levels/VWAP, basis for none, and risk-calculator `ref`
  buttons. `spread` (USD) feeds display and the `Basis > MT5 spread` tag. Values persist in
  SQLite. This keeps the app usable with no MT5 connection.

### Candles and levels

- **Deviation from the original sketch:** candles are **Coinbase BTC-USD spot** built
  server-side from Advanced Trade `market_trades` plus REST backfill from Coinbase Exchange
  `/products/BTC-USD/candles`, not Binance klines or MT5 candles.
- Rationale: chart, session high/low, PDH/PDL, VWAP and spot reference are then spot-coherent,
  and one manual MT5 basis offset shifts all of them consistently to MT5-equivalent terms.
- Backfill granularities/bars: M1 300, M5 300, M15 300, H1 300, D1 200. Backfill is async with
  up to 3 attempts (10 s × attempt) and broadcasts a `candles` message per timeframe.
- Session levels run on UTC day boundaries from M5 bars; PDH/PDL from completed D1 bars.
  Session fields are withheld until bar coverage begins at/ before session start.
- Known caveat: immediately after startup the current live Coinbase candle can briefly
  undercount until subsequent trades/backfill merge.

### Perp, open interest and funding

- **Bybit V5 linear BTCUSDT** is primary: WS `tickers` snapshot/delta plus a REST tickers poll
  every 10 s (needed because Bybit WS deltas rarely include open-interest fields). Rest poll
  also records OI samples and proves reachability.
- **Binance USD-M mark price** (`markPrice@1s`) is the perp/funding fallback when Bybit is not
  fresh. OI itself is Bybit-only (`buildOi` returns null when Bybit is not fresh).
- OI delta windows: 1m, 5m, 15m, 1h using the newest sample at/before the window target;
  `ready` only when such a sample exists, and actual span is reported. Samples kept up to
  1 h + 15 m in memory; persisted history every 15 s, retained 14 days, latest ~62 min seeded
  back on hub restart.
- Funding rate is shown in percent per interval (already ×100), with next funding time from
  Bybit (or Binance fallback) and a live countdown in the UI.

### Order flow

- **Primary:** Binance USD-M `aggTrade` (taker buy if `!buyerMaker`).
- **Failover:** Bybit `publicTrade` is ingested only when Binance is not fresh; only the
  active venue contributes to flow. `FlowTracker` resets its rolling windows/CVD when the
  source switches or when the gap between trades exceeds 5 s.
- Windows `1m`/`5m`/`15m` are marked `ready` only after a full continuous span; until then the
  observed values are shown with an explicit `partial Xs/Ys` tag. Windows older than 12 s of
  no trades are treated as stale in the UI (`flowFresh`); hub/UI expose source and health key.
- **Venue-specific:** CVD and OI are not consolidated across exchanges; labels always name the
  venue (Binance flow, Bybit OI).
- UI shows not-ready values with a partial tag, and blanks rolling windows with a STALE banner
  once the source/no-trade threshold is exceeded (cumulative CVD remains labelled with its
  observation window).

### Liquidations

- **Binance `forceOrder`** (filter `BTCUSDT`; `S` order side SELL → long liquidated, BUY →
  short liquidated) and **Bybit `allLiquidation`** (`S` position side BUY → long, SELL →
  short; notional estimated as size × bankruptcy price `p`).
- Always labelled `OBSERVED · PARTIAL` with sources/coverage note. Tracker keeps at most 4,000
  events / 1 h window; `ts` and `recent` are computed from the newest event timestamp (not
  insertion order), `recent` is sorted newest-first. Events older than 1 h + 1 min are dropped
  at ingestion and at snapshot time.
- UI colors long liquidations red (forced sells) and short liquidations green (forced buys).
- Event-driven feeds (`staleAfterMs: null`, `binance_liq`/`bybit_liq`) stay `ok` while their
  transport is open and show “live · no events yet” in quiet periods; never fake events.

### Depth / order book

- **Coinbase Exchange `level2_batch`** full book (BTC-USD), not Binance top-20 depth, because
  percentage bands need the full book.
- Tracker keeps the full book in maps, prunes zero sizes, recomputes condensed state at most
  every 500 ms: 6 percent-distance bands (0–0.05, 0.05–0.15, 0.15–0.30, 0.30–0.60, 0.60–1.00,
  >1.00%), top 12 price levels per side, USD notionals. UI shows top 6 per side at raw
  unshifted Coinbase spot prices.
- Hub returns `book: null` unless `coinbase_book` health is fresh and last book state is within
  30 s; UI then shows a stale banner with values withheld.

### Health model

- Seven registered sources: `coinbase_spot` (stale after 15 s), `coinbase_book` (30 s),
  `binance` (10 s), `binance_liq` (event-driven/`null`), `bybit` (10 s), `bybit_liq`
  (event-driven/`null`), `deribit` (20 s).
- Statuses: `connecting`, `ok`, `stale`, `reconnecting`, `down`; streaming sources become
  `stale` when age exceeds window; reconnecting marks transport + dependent sources. Last
  valid `lastMessageAt`, `ageMs` and `latencyMs` are always exposed. UI renders status dots and
  STALE ages; no silent simulation of missing values.
- All WS adapters use handshake timeouts, protocol ping/pong, exponential backoff with jitter
  and 24 h scheduled rotation. Bybit adds application ping every 20 s.

### Regime tags (factual only)

Pure function `computeRegimeTags`; every tag includes `rule`, `inputs`, `detail`, `tone` and
is suppressed when its inputs are stale/missing. Thresholds in `shared/thresholds.ts`:

- OI vs price 15m: OI Δ ≥ +0.20% or ≤ −0.20%; price Δ ≥ +0.15% or ≤ −0.15% → six factual
  combinations (OI ↑/↓ + Price ↑/↓, or price flat).
- Funding ≥ +0.03% → `Funding elevated +`; ≤ −0.01% → `Funding negative`.
- Basis ≥ +0.10% → `Perp premium +`; ≤ −0.10% → `Perp discount`.
- Taker delta 15m ≥ +15% / ≤ −15% → buy/sell skew tags.
- Observed 5m liquidations ≥ $5M → `Liquidation spike (observed)` (partial coverage noted).
- Manual MT5 spread > 0 and `|basis| > spread` → `Basis > MT5 spread`.
- UI shows empty-state copy when no threshold is met and a collapsible “why this tag” /
  "Thresholds used" explanation; tags are explicitly not advice or signals.

### WebSocket and UI behavior

- On connect the hub sends a full `snapshot` (all candles/VWAP; ~178 KB observed).
  Subsequent `patch` messages carry latest bar/VWAP per timeframe plus full derived slices,
  coalesced by a 250 ms timer (observed ~3.5 Hz, ~7.6 KB each). Client messages are bounded
  at 16 KB (`ping`, `refresh`); server pings clients every 30 s. Backfill completion sends
  `candles` messages.
- Browser reconnect replaces state with the fresh snapshot rather than merging stale local
  state; reconnect backoff 400 ms → 5 s with jitter; immediate ping on open for RTT.
- UI decisions: `dataVersion` increments on snapshot/candles to trigger full chart reloads;
  patches update the last bar incrementally. Saved levels are MT5 prices drawn unshifted.
  Chart height `clamp(270px, 33vh, 400px)`. Breakpoints at 1500, 1280, 1080, 760 px; at
  ≤1080 px the side column stacks below the main column.
- Risk calculator commits fields on blur via `PATCH /api/settings`; empty fields revert;
  invalid values show inline error and leave persisted value unchanged; inputs disable while
  the save is in flight. `ref` buttons fill the MT5-equivalent reference (spot + offset).
- Language English; dark high-contrast palette; visible advisory/read-only footer and copy.

### Settings, validation and persistence

- SQLite `settings` table (single `cockpit` JSON row) and `samples` table (`metric, ts, value`
  with primary key and index). WAL mode, `synchronous=NORMAL`.
- `loadSettings` validates stored JSON and **preserves the persisted last-change `updatedAt`**
  across restarts (falls back to load time only when missing/invalid).
- `applySettingsPatch` validates ranges/types/step decimals: rejects invalid chart timeframe,
  non-finite numbers, out-of-range values, duplicate level ids, >60 levels, non-`#rrggbb`
  colors, min > max etc. with HTTP 400 and never persists partial data. Unknown top-level keys
  are ignored (no fake fields written).
- `GET /api/history` validates metric ∈ {dvol, oi, funding} and `hours` must be finite; clamps
  to 1–336 and returns 400 for invalid input (e.g. `hours=abc`).

### Optional MT5 sidecar (M4)

- Short-lived read-only `sidecar/mt5_readonly.py` invoked by `server/src/mt5.ts` roughly every
  6 s via `execFile` (5.5 s timeout, 2 MB buffer). Uses only `initialize`, `account_info`,
  `symbol_info`, `symbol_info_tick`, `positions_get`, `shutdown`; emits one JSON line.
- Python discovery uses `where.exe python`, skipping `WindowsApps` Store stubs, or explicit
  `MT5_PYTHON`. On this machine no real Python exists, so the hub logs a clear notice and
  emits `available: false`; UI shows `MT5 OFFLINE — manual contract specs active`.
- Three consecutive failures back off sidecar polling for 60 s (next regular poll still safe).
- `MT5_SIDECAR=off` disables the runner entirely.

### Performance measurement

- `PerfMonitor` uses `monitorEventLoopDelay({ resolution: 10 })`; reported p50/p95/max subtract
  the 10 ms sampling floor (clamped ≥0) so an idle loop reports near-zero lag. Historical max
  is cumulative since monitor start; startup work before `app.ready()` is excluded. Hub logs
  RSS/heap every 5 min.

### Verification and dev tooling

- Live probes before parser/UI finalization: `docs/feeds/probe-2026-12-25T20-39-06-539Z.json`
  and `docs/feeds/probe-bybit-coinbase-2026-12-25T20-48-08-701Z.json`.
- Headless Chrome CDP helper `scripts/cdp.mjs` for screenshots and UI interaction smoke tests;
  probe one-off scripts were removed after use.
- Evidence of the final run and soak metrics lives in `PROGRESS.md`.

## Known limitations / deliberate gaps

- No consolidated multi-venue order flow, OI or liquidation totals; venue labels are explicit.
- Macro/calendar/sentiment/news adapters and paid-provider stubs from the early exploratory
  notes were **not** built for this version; no placeholder feeds were added.
- Feed URLs are fixed in code to the 2026-12-25 verified endpoints; Binance's routed endpoint
  (`/market/stream`) is required (bare `/market`/`/public` returned 404).
- Session open/closed badges are weekday/time approximations and ignore holidays.
- Spot candles and MT5 broker candles can differ slightly; manual offset is user-maintained.
- Liquidation feeds are inherently partial/sampled and labelled as such.
- `node:sqlite` is built-in but still flagged experimental by Node in some versions; tests and
  live hub run cleanly on Node 24.19.0.
- Hub is unauthenticated by design for localhost use; keep `HUB_HOST=127.0.0.1`.

## Non-goals (v1)

- Automated execution/bots, copy trading or any trading API calls.
- Historical backtesting engine.
- Multi-user/cloud deployment or mobile-native app.
- Paid data subscriptions or secret handling in the repository.
