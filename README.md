# Nexus · BTC/USD

Nexus is a local, read-only terminal for following Bitcoin price action, derivatives, cross-market moves and economic releases. The optional MetaTrader 5 integration reads broker information. Nexus cannot send orders or change the account.

## Development shortcuts

Run these from the existing checkout. None starts or restarts the hub.

- `npm run --silent nexus` prints local Git state and a brief health snapshot. Git tracking reflects the last fetch. Source counts exclude the separately reported broker status.
- `npm run --silent test:focus -- maintenance.test.ts` runs a filtered test with one worker. Replace the filename for other changes.
- `npm run check:lean` checks both TypeScript projects with incremental caches and runs the full offline suite with at most two workers. Use `npm run check` for uncached type checks.

## From market data to a testable idea

Start at [the local terminal](http://127.0.0.1:8787/#terminal). [The timestamped stream review](docs/STREAM-REVIEW.md) maps the trading concepts to Nexus features and records where the available data differs.

- **Confirmations** compares price with aggressive buying and selling over the last minute. Inspect 5s or 30s candles, Coinbase spot and single-venue perpetual CVD, volume by price, recent wall changes, sampled liquidations, momentum and four-hour context. Spot books can be filtered independently. The spot trade tape always uses Coinbase.
- **Indicators** controls chart markers and the optional executed volume profile. B marks a breakout close, F a failed break, S a sweep, R a retest and E possible exhaustion. Hover a letter for its price. Markers use elapsed candles and can change on delayed corrections. No marker is a recommendation.
- **Plan** freezes a hypothetical long or short path from the current quote, range edge or pullback. Changing timeframe clears the path. Review potential obstacles, risk and net reward per BTC. The default simulation assumes $15 round-trip spread, $2 slippage each side and 1 basis point each side. When both MT5 heartbeat and tick are fresh, the current spread replaces the example unless manually overridden. Costs reprice every case. No historical broker spreads are assumed available.
- **Test lab** separates up to 30 days of five-minute Coinbase replay from prospective local observations, up to seven days of recorded wall behavior and an Eastern-time weekday study. Forward tracking runs in the hub with the browser closed. Gaps interrupt observations. The journal and broker data stay on this machine. Small samples and repeatedly selected filters can mislead.

## When the broker stops quoting

The large price follows the named exchange reference with any configured offset. It can keep moving during a broker outage. Open the broker warning to check the last BTCUSD tick. A responding MT5 bridge can return cached data while disconnected from the broker. Nexus hides frozen quotes and uses simulated planning costs until both the bridge and a valid quote are fresh.

For a reported PU Prime outage, the hub optionally reads `data/maintenance.json` at startup. Set numeric `reportedAt` and `until` fields in Unix milliseconds. The local notice applies only to matching PU Prime servers. A fresh quote clears the warning early. If the estimate expires without fresh data the status returns to **Broker paused**. A pause alone cannot establish why quotes stopped.

## Reading the liquidity chart

The terminal opens on one-minute Coinbase BTC-USD candles with **All** spot books selected. **Depth** shows current orders on the right edge, aligned with the candle price axis. Longer bars mean more BTC. Teal bids round down and pink asks round up to $5 boundaries. The two guides mark the largest visible group on each side, its BTC size and distance from the reference. The exchange name identifies the largest contributor. A suffix such as +3 means three more venues contributed. Hover a bar for the top three. Orders can change or disappear before they trade.

**Spot depth** changes the chart, order book, historical heatmap and depth curve together. Candles, executed trades and the 60-second fill comparison always come from Coinbase. The Derivatives page retains its separate Coinbase book and perpetual data.

| Filter | Streaming spot books | Polled spot books |
|---|---|---|
| USD | Coinbase, Kraken, Bitstamp, Bitfinex, Crypto.com | Gemini |
| USDT → USD | Binance, OKX, Bybit, Bitget, Gate | KuCoin, MEXC |

**All** combines fresh books. **Exchange** opens the venue list with feed ages and individual filters. The count shows contributing books out of configured books. Each USDT price is multiplied by the [Kraken](https://docs.kraken.com/exchange/api-reference/spot-websocket-v2/book) USDT/USD midpoint before grouping. BTC quantities stay in BTC. USDT books drop out if conversion data is unavailable or 15 seconds old. FX changes can move a wall without any order activity.

The hub prepares the combined data about twice per second. Polled snapshots refresh two seconds after each successful response, with backoff on errors. Ages reflect venue timestamps where available and local observation or HTTP response timing otherwise. A book expires after five seconds. With at least three eligible venues, the hub excludes midpoints more than 1% from the median. Coverage changes with connectivity, depth limits and resynchronization. A missing group does not prove that no liquidity exists. Different exchanges may quote overlapping prices. The composite uses the Coinbase midpoint when included, otherwise the median of included midpoints. Its rows are observations across independent books and cannot be executed as one spread.

- **Heatmap** toggles the history behind the candles. The hub samples the 18 largest groups on each side among the nearest 100 groups about every ten seconds. History lasts up to two hours in memory and restarts with the hub. Blank space can mean no coverage. Lines connect adjacent samples of a group on the same side.
- **Trades** shows the largest captured individual fill per candle from the last hour. Circle size reflects BTC size relative to the largest captured fill. Teal marks buyers taking offers and pink marks sellers hitting bids. Hover for size, price and UTC time. The tape uses [Coinbase Exchange matches](https://docs.cdp.coinbase.com/exchange/websocket-feed/channels) and up to five pages of [recent trades](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-trades) on connection. Captures can be incomplete.
- **Book** opens the price ladder. Hover a row to trace it onto the chart and inspect contributor sizes. The grouping button cycles through $5, $10 and $25. A single venue also offers ungrouped levels and cumulative BTC. The manual MT5 offset shifts displayed prices after grouping. The book still represents exchange orders.
- **Resting vs traded** compares observed $5 price groups within $100 of the selected reference with 60 seconds of captured Coinbase aggressive volume. A partial label flags a short window or detected gaps. Hover the depth curve for cumulative size. The separate perpetual flow panel uses its own venue and time window.

## Quick start

**Prerequisites:** Node.js 24+ (uses built-in `node:sqlite` and native `fetch`), npm, and a
modern browser. Tested on Windows 11 with Node v24.19.0, npm 11.17.0 and Chrome.

```powershell
npm install
npm run build        # build web/dist
npm start            # hub + API + built web UI on http://127.0.0.1:8787
```

Open <http://127.0.0.1:8787>. The initial feed connection and five-timeframe candle backfill
complete within a few seconds; the chart fills as candles arrive and each analytics tile labels
its own stale/unavailable state rather than showing stale numbers.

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

The test suite covers indicator math, leverage liquidation math, option-chain aggregation,
lot sizing, regime tags, feed/derivative parsers, flow/OI/book/liquidation/candle trackers,
settings validation, persistence, HTTP/WS behavior, MT5 sidecar output parsing, staleness,
reconnect failover and derived-metric gating (including aggregate OI / funding / ratio /
options freshness). Tests use no live network feeds.

## Reading the terminal

1. **Start on Terminal.** The large price is the Coinbase midpoint with any configured manual offset. Candles show trades. The 24-hour strip uses 288 complete five-minute candles through the most recent five-minute close. Missing history produces a dash.
2. **Pick a timeframe.** Use 1m, 5m, 15m, 1H or 1D to change the view. Pan, zoom, hover for OHLC and use the reset arrow to return to the newest trade. The chart icon changes the drawing style. Indicators toggles EMA 20, EMA 50, session VWAP, volume, support, resistance, daily highs and lows, event pins and saved levels.
3. **Check Market pulse.** An uptrend means the last close is above EMA 20 and EMA 20 is above EMA 50. Reverse the order for a downtrend. Other orders are mixed. The dial shows 14-period RSI. Open the info panel for volatility (ATR), volume versus the prior 20 bars and exact prices. Only consecutive closed candles count.
4. **Read Key levels.** A turning point needs two lower highs or higher lows on both sides, within 60 completed bars. A later close through the price invalidates it. If the nearest pivot is unavailable the panel uses the 20-bar extreme. View all shows the prices needed for the next close to leave that range.
5. **Compare venues and flow.** The strip below the chart shows raw spot quotes, perpetual mark, basis and the age of the reference when the hub sent the update. Order flow splits aggressive trades by USD volume. Partial windows say how long they cover. Derivatives opens full venue-level charts, option strikes, funding, open interest, liquidation samples, order book and threshold rules.
6. **Check external context.** Select a market for a chart against BTC at shared close times. Rates and sentiment use their own scales. Purple pins open source links. News & events separates scheduled releases from published articles. Timing alone does not establish cause.

Select Live to inspect source age, measured exchange lag where available and session clocks. The monitor icon opens MT5, raw reference values and configured offsets. View changes never call `PATCH /api/settings`.

## External markets and releases

- Kraken streams BTC/USD, ETH/USD and SOL/USD bid and ask prices. Its BTC midpoint is the first backup for the reference. See the [Kraken ticker specification](https://docs.kraken.com/exchange/api-reference/spot-websocket-v2/ticker).
- The separate ETH comparison uses completed Coinbase 5m closes refreshed every minute. Yahoo Finance supplies delayed session data for the dollar index, Nasdaq 100, US 10-year yield, gold futures, IBIT, VIX and S&P 500. Quotes refresh every five minutes and expire after four days to accommodate long weekends. IBIT shows fund price, not fund flows. Small charts plot successive reported samples. Open an asset for the timestamp and source.
- [Alternative.me](https://alternative.me/crypto/fear-and-greed-index/) supplies daily Fear & Greed readings. The Block, Bitcoin.com and Cointelegraph provide selected headlines from the last 72 hours. Feeds refresh on demand with a three-minute cache.
- The [Federal Reserve](https://www.federalreserve.gov/newsevents/calendar.htm), [BLS](https://www.bls.gov/schedule/) and [BEA](https://www.bea.gov/news/schedule) provide scheduled US releases, cached for 30 minutes. The calendar covers selected events from 14 days ago to 45 days ahead. Release times may change. Check the original source for results.
- Indicator references cover [RSI](https://www.tradingview.com/support/solutions/43000502338-relative-strength-index-rsi/), [ATR](https://www.tradingview.com/support/solutions/43000501823-average-true-range-atr/) and [VWAP](https://www.tradingview.com/support/solutions/43000502018-volume-weighted-average-price-vwap/). Nexus uses UTC sessions, five-minute volume weights and no daily VWAP line.

## Recovery

Production `npm start` starts one launcher and one hub worker. The launcher retries unexpected worker exits with a 1–30 second backoff and checks the internal heartbeat. Stop with Ctrl+C. There is no system service. Keep the computer awake, connected and the launcher running. The browser hides stale live readings after five seconds and reconnects a stalled socket after about eight seconds. Coinbase history is refreshed after reconnect and the latest closed bars are checked at rollover. The active candle remains provisional.

## Data sources and freshness

Endpoints were probed live before adapters were finalized; raw captures are kept in
`docs/feeds/`. Every feed is isolated behind its own adapter and health entry, with handshake
timeouts, exponential-backoff reconnects, protocol pings and 24h connection rotation. Feed
URLs are fixed in `server/src/config.ts` for the verified public endpoints.

| Health key | Venue / channels | Used for | Stale after |
| --- | --- | --- | --- |
| `coinbase_spot` | Coinbase Advanced Trade WS | BTC-USD reference and live candles | 5 s |
| `binance_trades`, `bybit_trades` | Perpetual execution feeds | Independent flow failover, unaffected by mark or REST updates | 5 s |
| `kraken` | Kraken WebSocket v2 best bid and offer | Independent USD quotes and BTC fallback | 10 s |
| `coinbase_book` | Coinbase Exchange WS `level2_batch` and `matches` | Bands, top levels, price profile, sampled history and captured trades | 5 s for depth, recent fills hidden after 15 s without a match |
| `binance` | Binance USD-M routed WS: `aggTrade`, `markPrice@1s`, `!forceOrder@arr` | Primary taker flow; mark-price/funding fallback; liquidations | 10 s |
| `binance_liq` | Binance `forceOrder` events (BTCUSDT only) | Observed long/short liquidations | event-driven (`null`) |
| `bybit` | Bybit V5 linear WS `tickers` + `publicTrade` + REST tickers poll every 5 s | Perp mark, open interest, funding, OI samples, flow failover | 10 s |
| `bybit_liq` | Bybit `allLiquidation` | Observed liquidations | event-driven (`null`) |
| `deribit` | Deribit public WS: `deribit_volatility_index.btc_usd`, `estimated_expiration_price.btc_usd` | DVOL and estimated expiration price | 20 s |
| `binance_oi` | Binance USD-M REST `/fapi/v1/openInterest` (BTCUSDT) | Binance perpetual open interest | 25 s |
| `binance_stats` | Binance USD-M REST `/futures/data/globalLongShortAccountRatio`, `topLongShortAccountRatio`, `topLongShortPositionRatio`, `takerlongshortRatio` (5m, 30s poll) | Long/short ratio rows | 75 s |
| `bybit_ratio` | Bybit V5 REST `/v5/market/account-ratio` (BTCUSDT, 5m, 30s poll) | Bybit long/short account ratio | 75 s |
| `okx` | OKX V5 REST `/api/v5/public/open-interest` + `/funding-rate` (BTC-USDT-SWAP) | OKX perpetual OI and funding | 25 s |
| `deribit_options` | Deribit public REST `/public/get_book_summary_by_currency?currency=BTC&kind=option` (60s poll) | Options chain, max pain, ATM IV, P/C ratios, strike ladder | 180 s |
| `fear_greed` | alternative.me REST `/fng/` (5m poll) | Crypto Fear & Greed Index (daily, 0–100) | 900 s |

Freshness rules:

- A streaming source opens as `CONNECTING` and becomes `ok` only on its first valid message; after that it becomes
  `STALE` when the last valid message is older than its window, and `health` keeps the last valid
  timestamp/age. Disconnected transports show `RECONNECTING`; a rejected WebSocket handshake aborts
  and retries instead of waiting for the handshake timeout.
- Event-driven liquidation feeds have no staleness window: quiet markets show `ok · no events yet`
  and never fake events.
- When a source is stale/reconnecting, dependent values are withheld or marked stale:
  - spot stale → the reference switches to Kraken when fresh, then a clearly labeled perpetual mark. Coinbase-dependent studies and basis are withheld. The chart retains Coinbase history only.
  - perp stale → no perp mark, basis, funding or OI; reference falls back to spot only;
  - OI is withheld when its latest sample is older than 30 s; DVOL is withheld when its own
    sample is older than 20 s (expiry updates cannot keep stale DVOL alive);
  - book stale (or last book state ≥5 s old) → depth bands/levels withheld and the card shows
    a STALE banner; DVOL shows STALE/WAITING and its value is withheld when Deribit is stale;
  - empty/null-only Bybit deltas never refresh Bybit's timestamp; REST snapshots are
    authoritative and clear absent fields.
- Flow windows are marked `partial Xs/Ys` until the full window has been continuously
  observed. Windows reset on a flow-source switch or a gap longer than 5 s. Liquidations are
  always labelled `OBSERVED · PARTIAL`.
- Analytics angles are gated per venue and per tile:
  - aggregate OI totals (`totalBtc`, `totalUsd`, windows, 24h history) and the funding mean are
    emitted only while **all three** venues (Binance, Bybit, OKX) are fresh; if one is stale
    the totals/mean are withheld, that venue's row shows `—` and remaining venue rows keep
    their own fresh values; each venue ages out on its own stale window (Binance OI/OKX 25 s,
    Bybit 30 s, Binance mark 15 s);
  - long/short rows are withheld individually when their feed is not fresh or the newest 5m
    bar is older than 30 minutes (no carries, no interpolated values);
  - options stats are withheld when the snapshot is missing or older than 180 s; max pain,
    ATM IV and the strike ladder use the nearest non-expired expiry only; expired instruments
    are excluded from all totals; P/C ratios need positive denominator volume/OI;
  - Fear & Greed is withheld when its poller is stale/reconnecting/offline; its value carries
    the index's daily published timestamp (rejected if more than 24h in the future);
  - theoretical leverage liquidation levels are plain isolated-margin arithmetic (`price ∓
    price/L`) from the fresh MT5-equivalent reference; they exclude maintenance margin, fees,
    funding and any observed positions and are labelled `THEORETICAL`.

## MT5 basis offset, spread and sizing math

The hub has no dependency on MT5 to run. Persisted settings adapt the spot-based cockpit to
your broker, and the UI shows them read-only (there are no editing controls):

- **MT5 basis offset (USD):** added to the displayed MT5-equivalent reference, chart/levels/
  VWAP. Basis always compares raw Coinbase spot with the perp mark, independent of this
  offset. Saved levels are MT5 prices and are drawn unshifted.
- **MT5 spread (USD):** used for display and the `Basis > MT5 spread` tag.
- Settings are validated by `PATCH /api/settings` and stored in SQLite; the view-only browser
  UI never calls that endpoint. With the sidecar online the MT5 account card shows the live
  account, tick and contract specs.

`shared/sizing.ts` still provides pure, tested lot-sizing helpers (balance, risk %, tick size/
value, volume step, leverage; stop below entry = long, stop above = short; risk budget =
balance × risk %; loss per lot = (|entry − stop| ÷ tick size) × tick value; raw lots =
risk budget ÷ loss per lot, rounded **down** to the volume step and clamped; if even the
minimum lot would risk more than the budget, minimum-lot risk is reported; optional
take-profit adds reward:risk). No lot-size calculator form is rendered in the view-only UI.

## Optional read-only MT5 sidecar

On Windows, with a real 64-bit Python 3.10+ (official python.org build, not the Microsoft
Store alias) and the official `MetaTrader5` package installed, the hub can show live MT5
account balance/equity, symbol specs, tick and open-position count. Verified locally on 2026-12-25 with Python 3.13.17 and
`MetaTrader5` 5.0.6231.

```powershell
python -m pip install MetaTrader5
# keep the MT5 terminal running and logged in to the target account, then restart the hub
npm start
```

The hub keeps one long-lived `sidecar/mt5_readonly.py --watch --interval-ms 2000` Python
process open; every ~2 s it prints one JSON snapshot line on stdout. Reusing one terminal
connection avoids the multi-second Python + `MetaTrader5` cold-import latency of starting
Python on every poll. It only reads state: `initialize`, `account_info`, `symbol_info`,
`symbol_info_tick`, `positions_get`, `shutdown`. There are no order-placement, modification,
cancellation or position-closing calls anywhere in the project. Without `--watch` the script
still runs one-shot for manual checks.

- Python discovery uses `where.exe python` (skipping `WindowsApps` Store stubs) or an explicit
  `MT5_PYTHON` interpreter path, falling back to standard official install directories
  (`%LOCALAPPDATA%\Programs\Python\Python3*`, `C:\Python3*`, `C:\Program Files\Python3*`) when
  the current process PATH is stale. If no real Python or `MetaTrader5` package is available,
  the UI shows `MT5 OFFLINE` and the cockpit remains fully usable with manual specs. Set
  `MT5_SIDECAR=off` to force that mode.
- The hub watchdog marks MT5 offline if the sidecar produces no line within 15 s of start,
  goes silent for 15 s, or exits; it kills the process and restarts after 2 s, with a 60 s
  backoff after three consecutive process failures. The sidecar keeps retrying terminal
  initialization itself while the terminal is not ready.
- Verify the account in the local MT5 terminal before relying on its quotes or balances.
- The sidecar is advisory context only; verify all prices and specs in MT5 before trading.

## Persistence

SQLite via Node's built-in `node:sqlite` at `data/cockpit.db` (override with `HUB_DB_PATH`):

- settings: manual MT5 offset/spread, selected chart timeframe, saved levels (by MT5 price),
  risk inputs and contract specs, with the original last-change `updatedAt` preserved across
  restarts;
- sampled history: DVOL, Bybit/Binance open interest, funding and aggregate `oi_total` every
  15 s (complete aggregate snapshots only), retained 14 days, pruned on each persist cycle
  (every 15 s) and on startup; recent OI samples are seeded back into the rolling delta
  trackers on restart. Complete aggregate OI is also sampled every 8 s for its delta windows.

History is exposed through `GET /api/history`. Delete `data/cockpit.db*` while the hub is
stopped to reset settings/history.

## Local API and WebSocket protocol

Hub binds `127.0.0.1:8787` by default.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/context` | Independent source statuses, delayed and recent asset series, selected headlines and release calendar. While refreshing, available data returns immediately. |
| `GET /api/health` | Hub liveness, memory, uptime, loop lag, sources and clients. Check `coverage` for MT5 tick freshness, book ages, flow availability and REST-confirmed candle closes. |
| `GET /api/state` | Fresh full `DashboardState` (reference, basis, levels, flow, OI, aggregate OI, funding, funding overview, long/short ratios, Deribit options, Fear & Greed, DVOL, liquidations, book, tags, health, settings, MT5, candles/VWAP) |
| `GET /api/candles?tf=M1\|M5\|M15\|H1\|D1` | Candles + VWAP for one timeframe (400 if invalid) |
| `GET /api/depth-history?scope=All&since=0` | Up to two hours of sampled walls after a Unix millisecond cursor. Scope accepts All, USD, USDT or an exchange name. |
| `GET /api/pressure` | Up to 15 minutes of five-second execution observations and a Coinbase volume profile. |
| `GET /api/research` | Local candle replay, prospective observations, wall tests and coverage. |
| `GET /api/history?metric=dvol\|oi\|funding\|oi_total&hours=1..336` | Persisted samples (400 on invalid metric or blank/non-finite `hours`; clamps to 1–336) |
| `PATCH /api/settings` | Validated partial update of `mt5Offset`, `chartTf`, `savedLevels`, `risk`; returns saved settings or 400. Retained for settings administration; the view-only browser UI does not call it |
| `WS /ws` | `snapshot` on connect; coalesced `patch` (125 ms timer, up to 8 Hz); `candles` after backfill; `pong`. Client messages: `{type:"ping",ts}` and `{type:"refresh"}` (max 16 KB) |

On reconnect the browser replaces local state with the fresh snapshot rather than merging stale
data. `scripts/cdp.mjs` is a small dev helper for headless Chrome screenshots and UI smoke
checks (Chrome path can be overridden with `--chrome`).

## Project layout

```text
shared/                  Domain types, timeframe metadata, thresholds, indicator math,
                         lot sizing, option-chain aggregation, regime tags (pure, unit-tested)
server/src/
  hub.ts                 Orchestrator: ingestion, derived state, coalesced patch scheduling,
                         settings/history API helpers, backfill, MT5 runner hookup
  server.ts              Fastify app, REST + WS endpoints, static web serving, shutdown
  ws-client.ts           Reconnecting WS client (timeouts, pings, backoff, rotation)
  feeds/                 Binance, Bybit (+ REST poller), Coinbase (spot + book), Deribit,
                         analytics.ts (derivative/sentiment JSON pollers)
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
  Bybit failover); aggregate OI and the funding mean cover Binance + Bybit + OKX perpetuals only
  and are withheld unless all three are fresh; long/short ratios are venue-specific snapshots
  (Binance/Bybit). Switching flow source or a >5 s gap resets flow windows.
- **Analytics are context, not forecasts:** long/short ratios, funding, options positioning,
  Fear & Greed, open interest and observed liquidations are factual snapshots; none is a
  directional call. Theoretical leverage levels ignore maintenance margin, fees and funding and
  are not observed liquidation clusters. Deribit options stats refresh about once a minute and
  cover Deribit BTC options only, not the full options market.
- **The UI intentionally hides healthy feed/latency chrome.** Feed health and latency remain
  available on `GET /api/health`; the UI only surfaces explicit stale/unavailable/offline
  warnings. Tiles refresh live over WebSocket (UI patches coalesced at ~4 Hz).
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
