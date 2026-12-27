# Nexus engineering reference

Historical implementation notes. Verify current behavior against the code. See AGENTS.md for the active workflow.

## Architecture (actual)

```text
Coinbase Advanced Trade WS (spot ticker/trades) ─┐
Coinbase Exchange WS (full level2 book)          ─┤
Binance USD-M WS (aggTrade, mark, forceOrder)    ─┼─► server/src (Hub) ──WS + REST──► web/src
Bybit WS + REST poller (tickers/OI/funding,      │     normalize, trackers,        React + Vite +
  publicTrade failover, liquidations)            │     SQLite, health, tags         lightweight-charts
Deribit WS (DVOL, expiry price)                  ─┤
REST analytics pollers (Binance OI + long/short ─┤
  ratios, Bybit account ratio, OKX OI/funding,   │
  Deribit options, alternative.me Fear & Greed)  │
optional sidecar/mt5_readonly.py (read-only)     ─┘
```

- `shared/` — pure domain types, timeframe metadata, thresholds, indicator math (incl.
  `theoreticalLiquidationLevels`), lot sizing, Deribit option-chain aggregation (`options.ts`),
  regime tags (`server` and `web` import via relative paths).
- `server/src/` — single Node/TypeScript process. `hub.ts` orchestrates ingestion, derived
  state, coalesced patches, backfill and settings/history helpers; `server.ts` exposes REST +
  `/ws` + built web; `feeds/*` are venue adapters (including `feeds/analytics.ts`, six isolated
  sequential JSON pollers); `normalize/parsers.ts` holds hand-rolled boundary guards;
  `state/*` holds bounded trackers, health, settings and `node:sqlite` persistence; `mt5.ts`
  supervises one long-lived read-only Python sidecar process (`--watch`, ~2 s JSON lines) with
  watchdog/restart; `perf.ts` feeds `/api/health`.
- `web/src/` — React 19, Inter, Space Grotesk, Lucide, lightweight-charts 4.2 and CSS. Read-only Terminal, Derivatives, Markets, News & events. Chart layers, comparisons and dialogs use local view state. See README for current behavior.
- `shared/market.ts`, `shared/comparison.ts` — closed-bar studies, pivots, 24h stats and exact-time comparisons. `server/src/context*.ts` serves the external context. `feeds/kraken.ts` provides independent USD quotes.
- `sidecar/mt5_readonly.py` — optional Windows-only read-only Python MT5 watch/snapshot script
  (one JSON line per tick in `--watch` mode; one-shot otherwise).
- `scripts/cdp.mjs` — dev helper for headless Chrome CDP screenshots/UI smoke checks.
- `docs/feeds/*.json` — raw live endpoint probe evidence from 2026-12-25.
- `data/cockpit.db*` — local SQLite DB (ignored); settings + sampled history.

## Environment facts (build machine, 2026-12-25)

- Windows 11, PowerShell 5.1, 4 logical cores, 8 GB RAM; Node v24.19.0, npm 11.17.0.
- Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`.
- MT5 installed at `C:\Program Files\MetaTrader 5\terminal64.exe` (build 6230), running with
  `BTCUSD`. Keep actual account details private. Never include a live account, balance or broker login in examples or Git history.
- Real Python is installed: official 64-bit Python 3.13.17 per-user at
  `%LOCALAPPDATA%\Programs\Python\Python313\python.exe` (user PATH updated; Microsoft Store
  `WindowsApps` stubs still exist and are skipped), with `MetaTrader5` 5.0.6231. The hub runs
  the sidecar in persistent `--watch` mode, so the MT5 account card shows live account data
  (no online pill is shown; only stale/offline warnings appear).
- Free public feeds verified from this machine: Binance USD-M (routed endpoint
  `wss://fstream.binance.com/market/stream`), Bybit linear, Coinbase Advanced Trade + Exchange
  WS/REST, Deribit public WS/REST. The older Binance bare `/market` and `/public` paths returned 404.
- Keyless REST analytics verified live on 2026-12-26: Binance `/fapi/v1/openInterest` and
  `/futures/data/{globalLongShortAccountRatio,topLongShortAccountRatio,topLongShortPositionRatio,takerlongshortRatio}`
  (`period=5m`), Bybit `/v5/market/account-ratio`, OKX `/api/v5/public/open-interest` +
  `/funding-rate`, Deribit `/public/get_book_summary_by_currency?currency=BTC&kind=option`
  (~960 instruments, ~6.5 s; 60 s cadence, 30 s timeout), alternative.me `/fng/`.

## Known pitfalls / invariants

- Do not confuse the raw Coinbase spot reference with the MT5-equivalent reference: the
  persisted `mt5Offset.basis` shifts displayed ref/chart/levels/VWAP; `basis` remains raw spot
  vs perp; saved levels are stored at MT5 prices and drawn unshifted. The UI displays these
  settings read-only.
- Candles are Coinbase spot built from live trades + REST backfill, not Binance klines/MT5
  candles. Session fields require continuous M5 coverage from the 00:00 UTC open; levels refresh
  only while spot is fresh; PDH/PDL require the immediately preceding UTC D1 bar.
- Flow is a single active venue (Binance primary, Bybit only when Binance is not fresh) and
  resets on source switch or >5 s trade gap. Do not aggregate CVD across venues without
  relabelling the UI/client docs. Legacy OI/funding are Bybit-primary, Binance fallback for
  mark/funding (OI is Bybit-only); new `oiAggregate` and `fundingOverview` are explicit
  three-venue (Binance + Bybit + OKX) aggregates whose totals/mean are emitted only while all
  three venues are fresh. `oi_total` history is persisted/seeded separately from `oi`.
- Long/short rows are gated per feed and withhold individually when stale or when the newest 5m
  bar is over 30 minutes old; taker row reuses `longPct`/`shortPct` as buy/sell shares.
  Options stats come from non-expired Deribit quotes only (max pain/ATM IV/strike ladder from
  the nearest expiry with OI) and are withheld if the snapshot is older than 180 s.
  Fear & Greed is withheld unless its poller is fresh; its timestamp is the daily publish time.
  Theoretical leverage liq levels are isolated-margin arithmetic from the fresh MT5-equivalent
  ref, labelled `THEORETICAL` (not observed positions).
- Analytics pollers in `feeds/analytics.ts` are sequential (one in-flight request per poller)
  with timeouts; they beat health only after fetch + validation, so failures age the source
  stale. Do not let the slow Deribit options call (~6.5 s) block the hub/event loop.
- Liquidations are always observed/partial samples, not exchange totals; event-driven health
  entries (`staleAfterMs: null`) are healthy during quiet markets.
- The MT5 sidecar is one long-lived `--watch` Python process, not a per-poll one-shot: fresh
  Python + `MetaTrader5` imports showed 3.5–5.7 s tail latency that caused false offline
  flicker. Unavailable JSON payloads from a live sidecar keep the process running (it retries
  `initialize` itself); only spawn errors, exits or 15 s startup/stale timeouts kill/restart it.
  Official margin-mode constants: 0 retail netting, 1 exchange, 2 retail hedging.
- Streaming health sources stay `connecting` on socket open until their first valid message
  (event-driven `staleAfterMs: null` sources are `ok` on open); a rejected WS handshake aborts
  immediately so backoff starts without waiting for the timeout.
- `/api/history` `hours` must be a blank-free finite numeric string (invalid → 400); persisted
  settings keep their original `updatedAt` across restarts; unknown top-level settings keys
  are ignored; hub patches carry `settings` only when the settings version changed.
- `PerfMonitor` subtracts the 10 ms sampling floor; `loopLagMaxMs` is cumulative since hub
  start (startup work before `app.ready()` is excluded).
