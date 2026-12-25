# Progress Log

Keep this current. One section per work session, newest on top.

## Session 3 — 2026-12-25 (GitHub repository)

**Goal:** initialize version control and publish the project at the operator's request.

### Done
- Installed GitHub CLI v2.108.0 to `%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe`; added Git cmd and
  the GitHub CLI directory to the user PATH.
- Initialized the repository on `main` with repo-local author `Lenovo <lenovo@localhost>` and
  `.gitattributes` (`* text=auto eol=lf`); verified ignored files (`node_modules/`, `data/`,
  `web/dist/`, `.env`) and ran a secret-pattern scan.
- Authenticated `gh` as `imstewiez` (keyring, expiring refreshable token) and ran
  `gh auth setup-git`.
- Created private GitHub repository **https://github.com/imstewiez/btcusd-cockpit** and pushed
  `main`. Initial commit `2bf7a95` (75 files, 17,775 insertions).

### Next
- Optional repository polish (LICENSE, CI workflow); remote is private.

## Session 2 — 2026-12-25 (final verification, staleness coverage, cleanup, docs)

**Goal:** close out v1: prove staleness/reconnect behavior with deterministic tests, rebuild
and re-verify the live hub + UI, document actual behavior, and remove build-time clutter.

### Done
- Added `server/test/staleness.test.ts` (6 tests):
  - `HealthRegistry`: streaming source goes stale only after its window, exposes last valid
    timestamp/age/latency; event-driven sources (`staleAfterMs: null`) stay `ok` when quiet;
    `setReconnecting` marks transport + dependent sources and forces `isFresh=false`.
  - `Hub.buildSnapshot`: fresh values reported; after 16 s spot/Bybit values withheld while
    book (30 s) and Deribit DVOL (20 s) remain; after 31 s all derived values withheld and
    `regimeTags` empty; spot stale → perp-mark fallback reference (`kind: "perp_mark_fallback"`,
    spot-based basis withheld, OI/funding still available); `setReconnecting(["bybit"])`
    withholds perp/basis/OI/funding immediately while fresh spot reference remains.
  - `ReconnectingWs` against a local `WebSocketServer`: dropped socket → `onClose` +
    `onReconnecting` → health `reconnecting` → automatic reconnect with backoff → `ok`
    and messages flowing.
- `web/src/hooks/useCockpit.ts`: immediate ping on WS open so RTT appears at once
  (`RTT 10 ms`), RTT reset on open/close. Rebuilt `web/dist`.
- Restarted live hub cleanly; verified persistence across restart: `chartTf: "M5"`, default
  risk/levels/offset, and original `settings.updatedAt` (`2026-12-25T21:30:58.625Z`)
  preserved after restart at `21:31:09Z`.
- Live API re-check: `/api/health`, `/api/state`, `/api/candles?tf=M5` (300 bars), bad
  timeframe → 400, `/api/history?metric=dvol&hours=abc` → 400.
- Live WS re-check: snapshot 178,429 B; 34 patches in 9 s (~3.8 Hz); gaps 252–323 ms
  (avg 275 ms); patch sizes 7,926–8,045 B (avg 7,985 B); `pong` RTT 1 ms from a local
  Node client (UI pill measured 10 ms).
- Live UI check at 1600×1000 in headless Chrome: 0 console errors, 0 eval errors; reference,
  basis, seven feed dots, MM/DD clocks, chart + VWAP + session levels, flow, OI/funding/DVOL,
  observed liquidations, book bands, regime tag (`OI ↓ + Price ↑`), risk calculator and
  `MT5 OFFLINE` notice all rendered (`ui-soak.png` in the temp folder). Earlier full E2E
  covered saved-level add/error/remove, timeframe switch + persistence, offset/spread
  shifting, risk sizing, min-lot warning and invalid input revert. Earlier responsive
  checks at 1366×768, 1024×900 and 900×1400 showed no overflow or console errors.
- Docs/config refreshed to match the repo: created `README.md`, rewrote `AGENTS.md`,
  `docs/DECISIONS.md`, `.env.example`, `.gitignore`, updated sidecar docstring wording
  (no order-management API names anywhere in project files).
- Cleanup: removed `scripts/probe-*.mjs`; removed the obsolete feed smoke-test script entry
  from `package.json`; kept `scripts/cdp.mjs` as the dev-only headless Chrome helper.

### Verification
- `npm run check`: strict `tsc` for server + web passes; **13 test files / 176 tests passed**
  (no live network in tests).
- `npm run build`: Vite production build succeeds (`web/dist`), served by the hub.
- Live hub soak (611 s uptime, started 2026-12-25T21:31:09Z):
  - RSS 111.6 MB, heap used 37.5 MB; no WARN/ERROR/unhandled lines in stdout/stderr.
  - Event-loop lag (minus 10 ms sampling floor): p50 5.62 ms, p95 11.89 ms,
    max 236.68 ms since hub start.
  - All 7 feed sources `ok`; all 5 candle backfills merged; Coinbase full book streaming
    (~38k levels).
- Source scan: 74 project files scanned; no BOM, no U+FFFD, no NUL bytes, no stale
  pre-build layout references, no forbidden trading API calls.

### Known issues / notes
- MT5 sidecar is offline on this machine (no real Python interpreter installed — only
  Microsoft Store stubs); UI shows `MT5 OFFLINE — manual contract specs active`. The cockpit
  remains fully usable with manual specs.
- `PATCH /api/settings` ignores unknown top-level keys and still bumps `updatedAt`
  (existing tested behavior; tightened rejection/no-op semantics were considered and left
  unchanged).
- Liquidations are observed/partial samples; event-driven feeds stay `ok` in quiet markets
  and never fabricate events.
- Feed URLs are fixed in `server/src/config.ts` to the endpoints verified on 2026-12-25;
  Binance requires the routed `/market/stream` endpoint.
- `loopLagMaxMs` is cumulative since hub start and includes OS-level pauses; compare
  percentiles for steady-state responsiveness.
- No git repository is initialized; nothing was committed or pushed.

### Next (optional)
- Install a real Python 3.10+ with the `MetaTrader5` package on the Windows host to activate
  live MT5 account/symbol specs.
- Tighten settings-patch unknown-key/no-op handling if desired.
- Add a live browser hub-disconnect drill (logic is covered by unit tests + UI banners).

## Session 1 — 2026-12-25 (v1 build)

**Goal:** build the local, read-only BTCUSD intraday cockpit for manual MT5 trading.

### Done
- Probed free public endpoints and saved raw evidence in `docs/feeds/`: Coinbase Advanced
  Trade WS + Exchange WS/REST, Binance USD-M routed WS, Bybit V5 WS/REST, Deribit public WS.
- Built `shared/` pure domain: types, timeframes, thresholds, indicators, lot sizing,
  factual regime tags.
- Built `server/` single Node/TS process: reconnecting WS adapters with timeouts, pings,
  exponential backoff and 24 h rotation; hand-rolled parsers; bounded trackers for flow,
  OI, liquidations, book, candles/VWAP, health, settings and SQLite (`node:sqlite`)
  persistence + sampled history; coalesced patches (~250 ms timer); REST + `/ws` + static
  serving; optional read-only Python MT5 sidecar runner (`MT5 OFFLINE` fallback).
- Built `web/` React 19 + Vite 6 UI: top bar + clocks, health strip + manual MT5 offset /
  spread, `lightweight-charts` spot chart with saved levels, flow/OI/funding/DVOL cards,
  observed liquidations + condensed book depth, factual regime tags (rule + inputs), MT5
  risk calculator with editable persisted specs.
- Safety/validation hardening: read-only practice (no order-management calls); API 400s for
  invalid timeframe, invalid settings, non-finite history hours, bad JSON; stale/reconnecting
  values withheld rather than simulated; perf floor subtraction and `/api/health` stats.
- Tests and tooling: parser/tracker/settings/HTTP-WS/MT5 tests, `scripts/cdp.mjs` headless
  Chrome helper, responsive checks, dev docs.
- Deliberate deviations from the early sketch are recorded in `docs/DECISIONS.md`
  (npm instead of pnpm, single Node process instead of separate hub/bridge services,
  Coinbase spot server-built candles, Bybit-primary perp/OI/funding, etc.).
