# Decisions & Context

Durable record of scope and design decisions. Newest decisions are kept alongside the
original operator agreements so future sessions do not lose context.

## Development resources · 2026-12-27

Keep safety rules and current commands in AGENTS.md. Load historical [engineering notes](ENGINEERING.md) only for relevant work. Limit focused tests to one worker and lean validation to two. Separate incremental caches avoid mixing server and browser type information. Keep operator-specific effort settings local.

## Broker outage attribution · 2026-12-27

Keep operator-reported maintenance local and time limited. Distinguish stale broker ticks from a missing bridge heartbeat. Only valid fresh ticks can restore broker pricing. The exchange reference and order books retain independent freshness checks.

## Feed reliability · 2026-12-27

- Separate broker tick and sidecar readiness. The health endpoint reports per-input coverage independently from hub liveness. A responsive transport cannot keep a required market channel fresh.
- Check perpetual executions independently from mark prices and REST tickers. Withhold spot quotes, depth and flow after five seconds. Ignore invalid, delayed or future-dated execution updates.
- Unchanged book and tape objects may be omitted on WebSocket patches. Require a fresh snapshot on connection and after missed stale frames. Disconnect slow consumers before queues grow unbounded.

## Decision support and testing · 2026-12-27

- Keep entry, invalidation and target as user-selected simulations. The 14-bar simple mean of true range sets the distance to invalidation. The objective uses 1.5 times that distance. Net R divides net price movement by modeled risk including costs. No order routing or broker writes.
- Use 60 contiguous elapsed bars for pattern detection and a prior 20-bar range. Break failures and retests take priority over new breaks and one-sided sweeps. Replay enters at the next open, resolves dual touches against the scenario, allows a worse stop gap and times out after 12 bars. Reject invalid or incomplete cases. Filters rerun the replay.
- The forward journal accepts only confirmed live boundaries while running. Sample the Coinbase midpoint about once per second and record current pressure at entry. Ignore interrupted cases after restarts or gaps over 15 seconds. Forward filters subset actual observations. Neither service fabricates historical trade flow from candles.
- Store observations in the existing SQLite file. Prune the public candle and wall cache daily with a one-day margin. Keep forward cases local. The UI shows the last 30 days. Wall tests use the last seven days of recorded samples with five complete subsequent one-minute candles and five-minute cooldowns by side and price.
- Compare executed pressure in separate time series. Use exchange timestamps for Coinbase fills and local receive time for perpetual flow. Preserve missing intervals and reset CVD at gaps. A frequent sampled close is an approximation to time at price. The [stream review](STREAM-REVIEW.md) distinguishes evidence from local definitions.

## Multi-exchange spot depth · 2026-12-27

- Keep all exchange adapters in the existing local hub. Each depth book owns its snapshot, update order and expiry. Use [Kraken checksums](https://docs.kraken.com/exchange/guides/websockets/book-checksum-v2), [Binance snapshot bridging](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams), and sequence checks for OKX, Bitget, Bitfinex and Bybit. Discard invalid books and resynchronize independently.
- Combine only spot BTC quantities. Convert USDT prices before applying the common $5 grid. Preserve both sides at overlapping prices. Compute one heatmap sample per scope from its full available profile before filtering the largest groups. Break history connections on contributor changes and collection gaps.
- Bound profiles to 240 groups per side. Exchange limits vary and a feed can stop well before that cap. Keep at most two hours of samples in memory. Load the selected scope through a cursor endpoint to avoid broadcasting all histories with each live update.
- Coinbase remains the source of the candles and tape. Keep the existing Coinbase-only depth bands and diagnostics separate for compatibility. The spot exchange selector shows individual book availability and age.

## Liquidity and trade overlays · 2026-12-27

- Start on one-minute candles with the current profile, observed depth history and executed trade circles enabled. All three use the chart's own coordinate transforms. Layer switches, zoom and grouping affect the browser only.
- Compress the full Coinbase book into 240 outward-rounded $5 groups per side on the existing 500 ms processing interval. Withhold inverted books. Keep up to 720 compact snapshots, pass the history once on connection and merge subsequent samples by timestamp. Never infer past orders from candles or today's book.
- Use the Coinbase Exchange matches channel for trade direction. Invert the exchange's maker side to identify the aggressor. Keep at most 20,000 recent matches for the rolling split and one peak per minute for the chart. Deduplicate live and REST matches by exchange ID. Do not mix the separate perpetual flow series into spot trades.
- Keep market observations in memory. A restart loses earlier depth history. The bounded REST seed only restores actual trades. Trading remains entirely outside Nexus.

## Nexus terminal · 2026-12-27

This section supersedes earlier layout, chart and polling descriptions.

- Use the existing Git checkout for development, production and updates. SQLite and the optional sidecar remain local. The UI contains no forms, order actions or settings writes.
- Calculate trends, pivot levels, momentum and range tests on consecutive closed Coinbase bars. Use an explicit rolling 24-hour window ending at the last five-minute close. Keep a single UTC VWAP from five-minute data, break the line on missing coverage and disable it on daily charts.
- Keep the Coinbase midpoint as the primary BTC/USD quote. If stale, use the independent Kraken USD midpoint, then the perpetual mark. Only Coinbase trades enter the chart. The basis always compares the raw Coinbase quote with the perpetual mark.
- Sort Coinbase trades by time and exchange ID. Reconcile recently closed bars after rollover and backfill again after reconnect. The live candle is provisional.
- Keep streaming state separate from slower market context. Each external source has its own cache, timeout, failure state and retry delay. Match chart comparisons by exact closing time. Show release schedules and headline timestamps without claiming causation.
- Production uses one supervised hub with an exclusive local listener, IPC heartbeat, restart backoff and manual shutdown. Broadcast changes in 125 ms batches. Disconnected clients suppress live readings and reconnect with a new snapshot.
- Local HTTP and WebSocket requests check host and browser origin. No API responses are cached by the browser. Keep the loopback binding and use a trusted computer.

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
  There is no separate always-on MT5 WebSocket bridge; the optional sidecar is a
  hub-supervised long-lived Python watch process (`--watch`) started lazily with the hub.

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
  Session fields are withheld unless M5 bars cover every 5-minute bucket continuously from
  the 00:00 UTC open through a recent newest bar; PDH/PDL require a D1 bar stamped exactly
  the immediately preceding UTC day. Levels refresh only while `coinbase_spot` is fresh, so
  `levels.ts` never advances on stale candles; the UI marks chips `(stale)`.
- Known caveat: immediately after startup the current live Coinbase candle can briefly
  undercount until subsequent trades/backfill merge.

### Perp, open interest and funding

- **Bybit V5 linear BTCUSDT** is primary: WS `tickers` snapshot/delta plus a REST tickers poll
  every 5 s (needed because Bybit WS deltas rarely include open-interest fields; 5 s stays
  inside the 10 s staleness window so REST-only liveness does not flicker). Rest poll also
  records OI samples and proves reachability. REST snapshots are authoritative: absent or
  unparsable fields become `null` and clear prior values; deltas skip malformed fields and
  empty/null-only deltas never refresh `bybitUpdatedAt`. A REST payload without a positive
  `markPrice` is rejected as unusable.
- **Binance USD-M mark price** (`markPrice@1s`) is the perp/funding fallback when Bybit is not
  fresh. OI itself is Bybit-only (`buildOi` returns null when Bybit is not fresh).
- OI delta windows: 1m, 5m, 15m, 1h using the newest sample at/before the window target;
  `ready` only when such a sample exists, and actual span is reported. OI state is withheld
  when its latest sample is older than 30 s or more than 5 s in the future; `openInterestUsd`
  is `null` when neither the venue USD value nor a price is known (never synthesized as 0).
  Samples kept up to 1 h + 15 m in memory; persisted history every 15 s, retained 14 days
  (pruned every persist cycle), latest ~62 min seeded back on hub restart.
- DVOL requires its own sample to be within 20 s (and not >5 s in the future), so Deribit
  expiry-price updates cannot keep a stale DVOL value alive; expiry price requires a sample
  within 60 s.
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
- Statuses: `connecting`, `ok`, `stale`, `reconnecting`, `down`; streaming sources are
  `stale` when age exceeds window; reconnecting marks transport + dependent sources. Last
  valid `lastMessageAt`, `ageMs` and `latencyMs` are always exposed. UI renders status dots and
  STALE ages; no silent simulation of missing values.
- `setOpen` marks event-driven (`staleAfterMs: null`) sources `ok` immediately, but streaming
  sources stay `connecting` ("Connected, awaiting first data") until their first valid beat.
  A streaming source with `status: ok` but `lastMessageAt: null` is defensively reported as
  `stale` ("No valid data received yet") and never fresh.
- WS adapters use handshake timeouts, protocol ping/pong, exponential backoff with jitter
  and 24 h scheduled rotation. Bybit adds application ping every 20 s. A rejected handshake
  (`unexpected-response`) drains the response body and terminates the socket immediately, so
  reconnect backoff starts right away instead of waiting for the handshake timeout. Client WS
  errors remove and terminate the socket; startup fatal errors log and exit 1.
- Logger level (`HUB_LOG_LEVEL`) is evaluated at emit time so `.env` loaded by `config.ts`
  applies regardless of module import order.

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
- UI decisions (superseded in layout/styling by the view-only redesign below; data rules
  remain): `dataVersion` increments on snapshot/candles to trigger full chart reloads; patches
  update the last bar incrementally. Saved levels are MT5 prices drawn unshifted.
- The original editable forms (risk calculator, saved-level editor, MT5 basis/spread inputs)
  were removed on 2026-12-26; the browser no longer calls `PATCH /api/settings`.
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
- `GET /api/history` validates metric ∈ {dvol, oi, funding}; `hours` must be a non-empty
  finite numeric string (blank/whitespace/non-finite → 400), clamps to 1–336.
- Hub patches include `settings` only when `settingsVersion` changed since the last patch
  (the initial snapshot always carries settings); steady-state patches omit unchanged
  settings. Coinbase trades with a real exchange id are deduped in a bounded 5,000-id
  window; trades without an id keep empty `id` and are never assigned a fabricated identity.

### Optional MT5 sidecar (M4, live on 2026-12-25)

- **Persistent watch process:** `server/src/mt5.ts` spawns one long-lived
  `sidecar/mt5_readonly.py --watch --interval-ms 2000 --symbol <symbol>` Python process and
  parses one JSON snapshot line per tick (~2 s). Uses only `initialize`, `account_info`,
  `symbol_info`, `symbol_info_tick`, `positions_get`, `shutdown`. One-shot execution (no
  `--watch`) remains for manual checks.
- **Why not per-poll one-shot:** the original runner invoked `execFile` every 6 s with a
  5.5 s timeout. Fresh Python + `MetaTrader5` startup measured p50 ~1.0 s but spiked to
  3.5–5.6 s in tails on Windows, causing false `sidecar timed out` offline flicker. One
  persistent process pays the import once (first line ~1.1 s observed) and then emits every
  ~2.001 s with negligible CPU; the sidecar reconnects if the terminal is initially unavailable.
- **Runner safeguards:** 2 MB line buffer cap, CRLF-safe chunk splitting, non-JSON lines
  ignored, offline states deduped. 15 s startup grace, 15 s stale watchdog. Spawn error /
  unexpected exit / watchdog kill marks offline, kills the child, restarts after 2 s; three
  consecutive process failures back off 60 s. Unavailable JSON payloads from a live process are
  surfaced as offline without killing it (the sidecar retries `initialize` itself each tick).
  Any valid JSON line from the sidecar resets the process-failure counter (even an unavailable
  payload proves the process is healthy), and offline states are deduped. `stop()` clears
  timers and kills child. Sidecar stdout is UTF-8; tick info requires `ask >= bid` and `ts > 0`;
  a failed `positions_get` reports `positionsCount: null` rather than a fabricated zero.
- **Python discovery:** `where.exe python`, skipping `WindowsApps` Store stubs, or explicit
  `MT5_PYTHON`. If the current process PATH is stale (e.g. a terminal opened before Python
  was installed), it falls back to standard official install directories
  (`%LOCALAPPDATA%\Programs\Python\Python3*`, `C:\Python3*`, `C:\Program Files\Python3*`,
  newest first). If none exists the hub logs a notice and emits `available: false`; UI shows
  `MT5 OFFLINE — manual contract specs active`. `MT5_SIDECAR=off` disables the runner.
- **Margin mode mapping:** official `MetaTrader5` constants are `0` retail netting, `1`
  exchange, `2` retail hedging. The initial script had hedging/exchange swapped; fixed after
  live verification (`account_info().margin_mode == 2` on this terminal).
- **Host setup:** installed official 64-bit Python 3.13.17 per-user at
  `%LOCALAPPDATA%\Programs\Python\Python313` (SHA256-verified installer, `PrependPath=1`) and
  `MetaTrader5` 5.0.6231 (+ numpy) via pip. Hub was restarted with Python on PATH.
- Only the local terminal controls the logged-in account. Keep account identifiers and balances out of documentation and Git history.
- Live MT5 tick/specs are displayed in the read-only MT5 account card; they are not
  auto-substituted into the top-bar MT5-equivalent reference, which remains spot + configured
  basis offset as designed.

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

### Audit hardening (2026-12-26)

Full line-by-line audit of environment, shared math, hub, feeds, parsers, state trackers, API/WS,
MT5 sidecar/runner, tests, scripts and web UI. Additional fixes recorded here:

- **Feed boundaries:** Binance `aggTrade` requires boolean `m`; `markPriceUpdate` uses event
  time `E` only (never funding time `T`); Bybit snapshots emit all 13 fields (absent/unparsable
  → null) and deltas skip malformed values; Coinbase trades require a valid exchange timestamp
  and never receive a fabricated id; Coinbase REST candles require non-negative volume and
  consistent OHLC; non-OK backfill HTTP bodies are drained before retry; unused config/option
  fields (`binancePublicUrl`, `fetchStartMs`, `RiskSpecs`) removed.
- **Derived-state honesty:** `priceChangePct` requires the exact target-minute bar (a gap
  returns null instead of measuring a longer span) and fresh spot gating in the hub;
  `computeSessionLevels` requires continuous M5 coverage from the 00:00 UTC open and a D1 bar
  stamped exactly the preceding UTC day; `refreshLevels` runs only while `coinbase_spot` is
  fresh; live trades with invalid timestamps are rejected (never re-stamped with local time).
- **Shared sizing:** tick size/value and volume limits must be finite and > 0 (`Infinity` no
  longer passes validation).
- **Web UI:** VWAP series stays index-aligned when old candles trim; stale sockets ignored and
  `WebSocket` constructor errors handled; stale VWAP is labelled `(stale)`; split bars render
  0% widths (never fake 50/50) when totals are zero in flow, liquidations and book bands;
  liquidations header lists the actual live streams; settings draft sync does not overwrite a
  focused field; synchronous `pendingRef` guards prevent overlapping settings patches from
  stale closures; `Intl.DateTimeFormat` instances are cached per zone.
- **MT5 sidecar:** UTF-8 stdout, tick `ask >= bid` and `ts > 0`, failed `positions_get` → null.
- **Tests:** added parser, health/staleness, reconnect handshake, candle, level-coverage and
  sizing regression tests; suite is **13 files / 188 tests** passing with no live network.

## View-only visual redesign (2026-12-26, session 6)

- **Reason:** operator asked for a more visually appealing, digested chart-first layout and
  explicitly no data-entry UI — "view only". Old cards were text-heavy, overflowed/clipped in
  places (flow tile deltas, dense notes) and included risk-calculator/saved-level/settings
  input forms.
- **No inputs in the browser:** all `<input>`, `<select>`, `<textarea>` and data-entry buttons
  removed. `web/src/lib/api.ts` now only exposes `fetchHistory`; `patchSettings` is gone from
  the client. The five chart timeframe tabs switch local React view state (`useState`, initial
  value from persisted `settings.chartTf`) and never PATCH the hub. Regime rule/inputs and
  MT5 contract specs are read-only `<details>` disclosures. Saved levels, MT5 offset/spread and
  risk/specs remain in server settings/persistence and API validation, but are not editable in
  the UI. `ChartPanel` draws existing saved levels read-only (if present).
- **Layout:** compact single-row TopBar (brand + advisory badge, MT5-equivalent quote, spot/perp
  basis, five clocks, hub pill) → slim read-only HealthStrip (feed pills + MT5 status + MT5
  basis/spread chips) → two-column workspace. Main column: chart panel + unified `MarketPulse`
  panel (4 sections: Taker Flow, Open Interest, Funding·DVOL, Liquidations; 4 columns wide,
  2×2 under 1420 px, single column under 720 px). Side rail (336 px; stacks in up to 3 columns
  under 1080 px): `Mt5Card`, `RegimeCard`, `BookDepthCard`. Minimal advisory footer.
- **Chart digest:** added volume histogram series (30% alpha up/down, overlays bottom ~16%),
  session price-position range meter next to level chips, styled level chips with tone dots,
  read-only saved-level chips, and VWAP last-value label off. Existing no-fake-data semantics
  kept: stale spot shows `SPOT STALE · last valid bars`, `(stale)` on levels/VWAP, range meter
  withheld; levels still shifted by basis offset, saved levels unshifted.
- **Visual digest panels:** Flow = diverging centered delta bars scaled to max |delta|, compact
  delta/percent/buy-sell lines, partial coverage tags, CVD summary; OI = large BTC value +
  notional + 24h Canvas sparkline (`/api/history?metric=oi&hours=24`) + 2×2 delta cells;
  Funding/DVOL = values, countdown, 24h sparklines for `funding` and `dvol`; Liquidations =
  observed/partial badges, live-stream label, long/short split bars for 5m and 1h (0% widths
  when total is zero), legend and up to 3 recent events. Stale/withheld banners preserve
  `sourceLive`/`flowFresh` gating.
- **Side rail:** MT5 account facts (server/login/margin mode, balance, equity, leverage, open
  positions, bid/ask/spread, collapsible specs); regime tags with collapsed rule/inputs and
  thresholds; book depth with split imbalance bands and top-4 bid/ask ladder bars. All
  existing two-decimal/4-decimal formatting and explicit stale labels kept.
- **Styling:** `web/src/styles.css` rewritten (dark navy/purple/blue gradient theme, 14 px
  panels, tabular mono numbers, compact 8–12 px labels); responsive breakpoints 1420 / 1080 /
  820 / 720 / 420 px. Headless Chrome at 1600×1000, 1024×900 and 390×844 showed no horizontal
  overflow, no clipped text elements and zero console errors.
- **Verification:** `npm run check` passes (strict tsc + 13 test files / 188 tests);
  `npm run build` passes; live hub on 8787 verified with `/api/health` (7/7 feeds ok, MT5
  online), `/api/history` OI/funding/DVOL each returning ~952 points, all four MarketPulse
  sections and 7 chart canvases rendered. Timeframe tab click switched view to 15m with
  persisted `settings.chartTf` remaining `M5`.

## Known limitations / deliberate gaps

- No consolidated multi-venue order flow, OI or liquidation totals; venue labels are explicit.
- Macro/calendar/sentiment/news adapters and paid-provider stubs from the early exploratory
  notes were **not** built for this version; no placeholder feeds were added.
- Feed URLs are fixed in code to the 2026-12-25 verified endpoints; Binance's routed endpoint
  (`/market/stream`) is required (bare `/market`/`/public` returned 404).
- Session open/closed badges are weekday/time approximations and ignore holidays.
- Spot candles and MT5 broker candles can differ slightly; manual offset is user-maintained.
- Live MT5 fields are read-only ~2 s snapshots of whichever account the running terminal is
  logged into; they are informational and never feed orders or auto-calibrate the manual offset.
- Liquidation feeds are inherently partial/sampled and labelled as such.
- `node:sqlite` is built-in but still flagged experimental by Node in some versions; tests and
  live hub run cleanly on Node 24.19.0.
- Hub is unauthenticated by design for localhost use; keep `HUB_HOST=127.0.0.1`.

## Non-goals (v1)

- Automated execution/bots, copy trading or any trading API calls.
- General-purpose strategy optimization and execution simulation.
- Multi-user/cloud deployment or mobile-native app.
- Paid data subscriptions or secret handling in the repository.
