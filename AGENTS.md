# BTCUSD Intraday Cockpit — Agent Guide

Durable working agreement for agents/sessions in this repo. Read `README.md` first for the full
user-facing guide, `docs/DECISIONS.md` for design rationale, and `PROGRESS.md` for the latest
state. Update `PROGRESS.md` and `docs/DECISIONS.md` whenever something material changes.

## Mission and safety contract

Build and maintain a **local, real-time BTCUSD intraday cockpit** for manual trades in
MetaTrader 5 (target: `PUPrime-Demo`, Hedge, `BTCUSD`), combining free public feeds with an
optional read-only MT5 sidecar.

- **Advisory only / read-only.** The app never places, modifies, closes or cancels orders.
  The only MT5 calls allowed are read-only reads (`initialize`, `account_info`,
  `symbol_info`, `symbol_info_tick`, `positions_get`, `shutdown` in the Python sidecar; make
  no trading API calls from TypeScript either). Keep it that way.
- **Not financial advice.** No BUY/SELL signals, no predictive or profitability claims.
  Regime tags are factual threshold descriptions with rule + raw inputs exposed.
- **Zero fake data.** Never silently synthesize prices, candles, deltas or events. Missing or
  stale inputs are withheld, marked `STALE`/`RECONNECTING`, and keep their last valid
  timestamp/age.
- **Local only.** Hub binds `127.0.0.1` by default. Do not expose it on a network. No secrets,
  keys or account credentials in source/config/docs; optional overrides go in `.env`
  (git-ignored, documented in `.env.example`).
- **Stop and ask** before: secrets, spending, live trading, publishing/pushing, deleting user
  data, or other destructive/irreversible actions. Local installs, builds, tests, edits,
  starting local dev servers and local commits are fine.

## Architecture (actual)

```text
Coinbase Advanced Trade WS (spot ticker/trades) ─┐
Coinbase Exchange WS (full level2 book)          ─┤
Binance USD-M WS (aggTrade, mark, forceOrder)    ─┼─► server/src (Hub) ──WS + REST──► web/src
Bybit WS + REST poller (tickers/OI/funding,      │     normalize, trackers,        React + Vite +
  publicTrade failover, liquidations)            │     SQLite, health, tags         lightweight-charts
Deribit WS (DVOL, expiry price)                  ─┤
optional sidecar/mt5_readonly.py (read-only)     ─┘
```

- `shared/` — pure domain types, timeframe metadata, thresholds, indicator math, lot sizing,
  regime tags (`server` and `web` import via relative paths).
- `server/src/` — single Node/TypeScript process. `hub.ts` orchestrates ingestion, derived
  state, coalesced patches, backfill and settings/history helpers; `server.ts` exposes REST +
  `/ws` + built web; `feeds/*` are venue adapters; `normalize/parsers.ts` holds hand-rolled
  boundary guards; `state/*` holds bounded trackers, health, settings and `node:sqlite`
  persistence; `mt5.ts` runs the optional Python sidecar every ~6 s; `perf.ts` feeds
  `/api/health`.
- `web/src/` — React 19 + Vite 6 + plain CSS + `lightweight-charts` 4.2.x + Canvas sparklines.
  Single WS hook `useCockpit`; components: `TopBar`, `HealthStrip`, `ChartPanel`,
  `OrderFlowPanel`, `PositioningCards`, `DecisionStrip`.
- `sidecar/mt5_readonly.py` — optional Windows-only read-only Python snapshot script.
- `scripts/cdp.mjs` — dev helper for headless Chrome CDP screenshots/UI smoke checks.
- `docs/feeds/*.json` — raw live endpoint probe evidence from 2026-12-25.
- `data/cockpit.db*` — local SQLite DB (ignored); settings + sampled history.

## Commands (repo root, PowerShell)

```powershell
npm install        # install dependencies (package-lock.json)
npm run build      # vite build → web/dist
npm start          # tsx server/src/index.ts; serves API + built web on 127.0.0.1:8787
npm run dev        # hub on 8787 + Vite dev server on 127.0.0.1:5173 (proxies /api,/ws)
npm run check      # strict tsc (server + web) + vitest run
npm test           # vitest only
npm run typecheck  # tsc only
```

Stop any running hub before `npm run dev` (both bind 8787). On Windows use `.cmd` shims or the
npm scripts; no pnpm, uv, Python, jq or Biome/ESLint is configured. Git
(`C:\Program Files\Git\cmd\git.exe`) and GitHub CLI (`%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe`)
are installed and added to the user PATH.

## Version control

- Repository initialized on `main`; remote `origin` =
  `https://github.com/imstewiez/btcusd-cockpit` (private). Initial push was explicitly approved by
  the operator on 2026-12-25. Ask before any further pushes.
- Commit identity is repo-local placeholder `Lenovo <lenovo@localhost>`; no global git identity is
  configured.
- `.gitignore` excludes `node_modules/`, `dist/`, `data/`, `.env*` (except `.env.example`), DB/log
  files. `.gitattributes` enforces LF line endings. Never commit real credentials, `.env` or `data/`.
- `gh` is authenticated (keyring) as `imstewiez`, and `gh auth setup-git` configures the GitHub HTTPS
  credential helper.

## Engineering rules

- TypeScript strict, ESM, Node 24+. Use built-in `node:sqlite` and native `fetch`; keep
  dependencies minimal. No Zod: validate external payloads/settings with the existing
  hand-rolled guards and return explicit 400s on invalid API input.
- Every feed is isolated: failures/timeouts go to `health`/logs, never crash the hub or block
  the event loop. Use bounded buffers/maps, timeouts, backoff, coalesced broadcasts (250 ms
  timer; ~≤4 Hz). UI updates are coalesced; raw ticks stay server-side.
- Preserve no-fake-data semantics when adding UI: use `sourceLive`/`flowFresh` and explicit
  `STALE`/partial labels; never render stale values as current.
- Keep shared math pure and tested. Add tests for parser changes, tracker edge cases,
  staleness/freshness logic and settings validation. `npm run check` must pass (currently 13
  test files / 176 tests; no live network in tests).
- Keep docs current: `PROGRESS.md` after each milestone/session; `docs/DECISIONS.md` for
  material architecture/behavior changes; `README.md` for user-facing behavior/configuration.
- Windows/PowerShell notes: `write`/`edit` tools preserve UTF-8 without BOM; avoid rewriting
  source through PowerShell `Get-Content`/`Set-Content` (encoding corruption risk). Verify
  file bytes with Node if in doubt. Tool output may mangle Unicode display only.

## Environment facts (build machine, 2026-12-25)

- Windows 11, PowerShell 5.1, 4 logical cores, 8 GB RAM; Node v24.19.0, npm 11.17.0.
- Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`.
- MT5 installed at `C:\Program Files\MetaTrader 5\terminal64.exe` (build 6230), running on
  `PUPrime-Demo` Hedge with `BTCUSD`. No real Python interpreter was installed (only
  Microsoft Store stubs), so the sidecar reports `MT5 offline` and manual specs are active.
- Free public feeds verified from this machine: Binance USD-M (routed endpoint
  `wss://fstream.binance.com/market/stream`), Bybit linear, Coinbase Advanced Trade + Exchange
  WS/REST, Deribit public WS. The older Binance bare `/market` and `/public` paths returned 404.

## Known pitfalls / invariants

- Do not confuse the raw Coinbase spot reference with the MT5-equivalent reference: manual
  `mt5Offset.basis` shifts displayed ref/chart/levels/VWAP; `basis` remains raw spot vs perp;
  saved levels are entered at MT5 prices and drawn unshifted.
- Candles are Coinbase spot built from live trades + REST backfill, not Binance klines/MT5
  candles. Session levels use UTC days; session fields are withheld until coverage starts on
  time.
- Flow is a single active venue (Binance primary, Bybit only when Binance is not fresh) and
  resets on source switch or >5 s trade gap. Do not aggregate CVD across venues without
  relabelling the UI/client docs. OI/funding are Bybit-primary, Binance fallback for
  mark/funding (OI is Bybit-only).
- Liquidations are always observed/partial samples, not exchange totals; event-driven health
  entries (`staleAfterMs: null`) are healthy during quiet markets.
- `/api/history` `hours` must be finite (invalid → 400); persisted settings keep their original
  `updatedAt` across restarts; unknown top-level settings keys are ignored.
- `PerfMonitor` subtracts the 10 ms sampling floor; `loopLagMaxMs` is cumulative since hub
  start (startup work before `app.ready()` is excluded).

## Working preferences

- UI language English. Reply concise, direct, no fluff.
- Horizon: intraday multi-timeframe (M5–H1 focus, M1–D1 context).
- Model chosen per session; none pinned in config.
