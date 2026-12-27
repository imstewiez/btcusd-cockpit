# Progress Log

Keep this current. One section per work session, newest on top.

## Session 13 — 2026-12-27 · Development workflow

- One main checkout, concise startup guide and on-demand engineering notes. Use `npm run --silent nexus` for current status. No runtime or feed changes. Both type checks and 288 tests passed with the lean workflow.

## Session 12 — 2026-12-27 · Broker status

- Added broker status to coverage, the terminal and simulated spread labels. Added tests for notice scope, expiry, early recovery, a second pause, invalid quotes and unavailable MT5.

## Session 11 — 2026-12-27 · Reliability audit

- Separated perpetual execution health from marks, added stalled channel recovery, validated Coinbase depth updates, tightened stale-data limits and added broker warnings and coverage diagnostics.
- Reduced redundant WebSocket payloads and required a fresh snapshot after stale browser frames. Verified 285 tests, production build and 500 time-bounded Coinbase OHLCV comparisons. Broker tick was stale during the audit. Coinbase history also had a 25-bar gap on December 19.

## Session 10 — 2026-12-27 · Confirmations, scenarios and local testing

- Added price-action markers and signed pressure comparisons, 5s and 30s execution charts, matched wall changes, executed volume and time-at-price profile, plus a timestamped review of the reference stream in docs/STREAM-REVIEW.md.
- Added fixed hypothetical chart levels and a shared cost model with stale broker quote exclusion. Added separate Replay, Forward, Walls and New York studies. Kept SQLite history private in the existing data directory.
- Verified strict type checks, 282 automated tests, production build and browser interaction on desktop and mobile widths. Live feed coverage and results vary. No broker actions.

## Session 9 — 2026-12-27 · Multi-exchange spot liquidity

- Added twelve spot books alongside Coinbase, ten streaming venues in total and three polled venues. Converted USDT orders with the observed Kraken USDT/USD midpoint, with automatic exclusion on stale FX.
- Added filters for all venues, native USD, converted USDT and individual markets. Combined rows preserve simultaneous bids and asks. Wall labels and hover show contributing venues. The selected scope controls history and current depth together.
- Verified live data for all 13 venue selections and all three groups. In one two-hour observation, 686 of 700 heatmap samples included all 13 venues. The others lacked Binance or Bitstamp. This is a sample of coverage, not an uptime guarantee.

## Session 8 — 2026-12-27 · Chart depth and trade prints

- Replaced the previous top-level layout and logo. The main view now aligns resting orders, sampled history and actual fills with Coinbase candles. Added a linked ladder, spread, cumulative depth curve, spot volume comparison and trade tape.
- Verified all four ladder groupings, the layer switches, row highlighting and expanded chart in Chrome. Inspected the terminal at desktop, tablet and phone widths.
- Added regression tests for trade direction, deduplication, gaps, expiry, grouped and cumulative size, cancellations and crossed books. See the README for coverage and restart limits.

## Session 7 — 2026-12-27 · Nexus

- Consolidated the existing dashboard, read-only broker integration and derivative analytics into the original checkout. Account details and the local database stay off GitHub.
- Built the chart-first terminal, interactive price comparisons, event timeline, closed-candle studies and live venue strip. All browser controls affect the local view only.
- Added an independent Kraken quote, socket recovery, a supervised launcher, progressive external feeds and corrected Coinbase history reconciliation.
- Verified all five chart timeframes, layer switches, expanded view, event links, feed health, the economic calendar, derivative views and BTC comparisons with ETH and the Nasdaq 100 in Chrome.
- Verified recovery by stopping an isolated in-memory test worker. The launcher restored the HTTP endpoint in about eight seconds on this machine. A duplicate launcher exited without replacing it. This measurement is specific to one test.
- Remaining limits include delayed quotes for traditional markets, partial liquidation coverage and scheduled releases without actual numbers. See README for the data contracts.

## Session 6 — 2026-12-26 (view-only visual redesign)

**Goal:** operator asked to fix the design — visually appealing, digested chart-centric layout,
fewer text-heavy cards, no clipped text, and no data-entry UI ("view only").

### Done
- **Removed every UI input/form:** deleted `DecisionStrip.tsx`, `OrderFlowPanel.tsx`,
  `PositioningCards.tsx` (risk calculator, saved-level editor, MT5 basis/spread inputs, old
  flow/OI/funding tiles, old positioning cards). New components:
  - `TopBar.tsx` — compact brand/advisory badge, MT5-equivalent ref, spot/perp basis, 5-zone
    clocks with session dots, hub pill.
  - `HealthStrip.tsx` — read-only feed pills with explicit statuses + MT5 basis/spread chips.
  - `ChartPanel.tsx` — chart-first panel with volume histogram, level chips, session range
    meter, read-only saved levels; timeframe tabs are local view state only (no PATCH).
  - `MarketPulse.tsx` — unified 4-section visual digest (flow diverging bars/CVD, OI value +
    24h sparkline + delta cells, funding/DVOL values/countdown/sparklines, liquidation split
    bars + recent events), preserving stale/partial semantics and 0%-total handling.
  - `SideRail.tsx` — read-only MT5 account card + factual regime tags with collapsible
    rule/inputs/thresholds.
  - `Positioning.tsx` — `BookDepthCard` with imbalance bands and top-4 ladder bars.
  - `Sparkline.tsx` — gradient area fill + rounder line.
  - `App.tsx` — new two-column workspace: chart + MarketPulse main column, MT5/regime/book
    side rail, slim advisory footer.
- `web/src/lib/api.ts`: dropped client `patchSettings`; only `fetchHistory` remains. Browser
  makes no settings writes.
- Rewrote `web/src/styles.css` (dark navy/blue-violet theme, compact typography, responsive
  1420/1080/820/720/420 px breakpoints, no text clipping).
- Docs updated: `README.md` (view-only UI, new zones/sections, read-only settings display),
  `AGENTS.md` (new component list, view-only invariant), `docs/DECISIONS.md` (redesign
  rationale, supersession notes, verification).

### Verification
- `npm run check`: strict tsc passes; **13 test files / 188 tests** pass.
- `npm run build`: Vite build succeeds (`index-DM3HQYe3.js` 434.43 kB, `index-D9N0ac7Q.css`
  25.56 kB).
- Live hub on 8787 (unchanged running process, serves fresh `web/dist`): `/api/health` 7/7
  feeds `ok` + MT5 sidecar online; `/api/history` OI/funding/DVOL each ~952 points; log tail
  clean, stderr 0 bytes.
- Headless Chrome CDP 1600×1000, 1024×900, 390×844 (full-page): 0 console errors, no
  horizontal overflow, no clipped text elements, 0 `input/select/textarea`, only 5 timeframe
  buttons, 7 chart canvases, 4 MarketPulse sections, 8 feed chips, 5 level chips, range meter
  present. Clicking 15m selected it and reloaded the chart while persisted `chartTf` stayed
  `M5` (view-only confirmed).
- Screenshots reviewed at 1600×1000 and 1024×900: chart dominates, pulse digest visual,
  side rail compact, footer advisory visible.

### Notes / next
- UI is intentionally view-only; if settings/levels ever need changing, do it via
  `PATCH /api/settings` (server-validated) or local DB/API tooling, not UI forms.
- Not pushed; await operator approval before pushing.

## Session 5 — 2026-12-26 (deep audit, hardening, live re-verification)

**Goal:** line-by-line audit of environment, shared math, hub logic, APIs, integrations, UI, sidecar,
tests and docs; resolve defects, remove dead code, and prove the result live.

### Done
- Reviewed all `shared/*`, `server/src/*`, `sidecar/mt5_readonly.py`, `scripts/*`, all tests and
  web files; cross-checked docs/config against actual behavior. Baseline was commit `147fdbe`.
- **Feed/parser boundaries (`parsers.ts`, feeds, `config.ts`):** Binance `aggTrade` requires
  boolean `m`; `markPriceUpdate` uses event time `E` only (not funding time `T`); Bybit
  snapshots emit all 13 fields (absent/unparsable → null), deltas skip malformed fields and
  never wipe valid values; REST ticker requires positive `markPrice`; Coinbase trades require a
  valid exchange timestamp and never get a fabricated id; Coinbase REST candles validate
  non-negative volume and OHLC consistency; non-OK backfill bodies are drained before retry;
  Binance tolerates bare events; removed unused `fetchStartMs`, `binancePublicUrl`, `RiskSpecs`.
- **Health / WS / lifecycle:** `setOpen` keeps streaming sources `connecting` until their first
  valid message (event-driven feeds `ok` on open); streaming `ok` with no valid message is
  reported stale, never fresh; rejected WS handshakes (`unexpected-response`) abort/terminate
  immediately so backoff starts without waiting for the timeout; client WS errors terminate;
  logger reads `HUB_LOG_LEVEL` at emit time; fatal startup errors log and exit 1.
- **Staleness / derived state (`hub.ts`, `shared/indicators.ts`):** `priceChangePct` requires
  the exact target-minute bar (gaps → null) and is gated on fresh spot; `computeSessionLevels`
  requires continuous M5 coverage from the 00:00 UTC open through a recent bar and a D1 bar
  stamped exactly the preceding UTC day; levels refresh only while `coinbase_spot` is fresh
  (last valid `ts` preserved); Bybit REST snapshots are authoritative and empty/null-only
  deltas do not refresh `bybitUpdatedAt`; Coinbase trades with real ids are deduped in a bounded
  5,000-id window; OI requires a sample within 30 s (not future) and `openInterestUsd` is null
  when unknown; DVOL gates on its own 20 s sample and expiry guard; history is pruned every
  persist cycle; live trades with invalid timestamps are rejected.
- **API / settings / shared math:** `/api/history` rejects blank/whitespace/non-numeric
  `hours` with 400; `settings` is included in patches only when `settingsVersion` changed;
  shared sizing now rejects non-finite tick/volume inputs (`Infinity`, `NaN`).
- **Web UI:** VWAP index alignment fixed on candle trims; stale socket callbacks ignored and
  `WebSocket` construction errors handled; stale VWAP labelled `(stale)`; zero-total split
  bars render 0% (no fake 50/50) in flow, liquidations and book depth; liquidations header
  names the actually live stream(s); draft inputs guarded by focus refs so server sync does not
  overwrite an in-progress edit; synchronous `pendingRef` guards stop overlapping settings
  patches/stale closures; `Intl.DateTimeFormat` cached per zone.
- **MT5 sidecar:** UTF-8 stdout reconfigure; tick requires `ask >= bid` and `ts > 0`; failed
  `positions_get` reports `positionsCount: null`; any valid JSON line resets process failures.
- **Tests:** added regression tests for parser boundaries, streaming `setOpen` semantics and
  rejected-handshake abort, Bybit delta/snapshot freshness, level freshness gating, session
  coverage gaps, target-minute gaps and non-finite sizing. Suite: **13 files / 188 tests**.
- Docs refreshed: `README.md`, `docs/DECISIONS.md` (audit subsection), `AGENTS.md`, this log.

### Verification
- `npm run check`: strict `tsc` (server + web) and **13 test files / 188 tests passed**.
- `npm run build`: Vite build succeeds (`dist/assets/index-Dxl9lw-T.js`, 450.17 kB).
- Live hub restarted at 00:39:41 UTC (superseding the old process tree; same persisted DB):
  - logs show Python sidecar watch process (`Python313\python.exe`), all 7 feeds connected, and
    backfill merged for D1/M1/M15/M5/H1; stderr empty; 152 s later no WARN/ERROR lines,
    uptime 152 s, RSS 93.9 MB, heap 27.5 MB.
  - `/api/health`: 7/7 sources `ok`, 5/5 backfills true; `/api/state`: MT5 available true
    (read-only), live spot ref and levels
    (S.High 49,916.82, S.Low 49,663.13, PDH 50,681.33, PDL 49,053.90, VWAP ~49,793).
  - `/api/candles?tf=M5` 200 (36,727 B), bad `tf` 400; `/api/history?metric=dvol&hours=24`
    200, blank `hours` 400, bad metric 400; `/` 200.
  - `/ws`: snapshot 178,629 B with all state keys; 32 patches in 9 s (3.56 Hz), spacing
    253–311 ms (avg 281 ms), sizes 7,719–7,797 B (avg 7,767 B), 0 patches carried unchanged
    `settings`, pong 18 ms, no errors.
  - Headless Chrome CDP at 1600×1000 and 1024×900: 0 console errors/exceptions, no horizontal
    overflow; 8 health pills (7 live + MT5 ONLINE); chart canvases rendered, legend shows
    S.High/S.Low/PDH/PDL/VWAP, 3 flow tiles, live MT5 box and persisted risk fields. Expected
    persisted-state warning shown: `NO VALID SIZE — Stop must differ from entry` (saved
    entry/take-profit are on the wrong side for a long; data not mutated).
- Changes committed locally on `main`; **not pushed** (ask before pushing).

### Remaining notes
- Switching accounts remains a manual action in MT5.
- Free public endpoints can change or throttle; every failure surfaces in health/logs and
  derived values withhold rather than simulate. No new features were added in this audit.

## Session 4 — 2026-12-25 (MT5 sidecar brought live)

**Goal:** explain why MT5 was offline and make the optional read-only sidecar work on this host.

### Root cause
- No real Python interpreter existed (only Microsoft Store `WindowsApps` alias stubs, which
  `mt5.ts` skips), so `sidecar/mt5_readonly.py` could never run and the UI correctly fell back
  to manual contract specs.
- After installing Python, live probing exposed (a) swapped margin-mode labels in the sidecar
  (`margin_mode == 2` is official retail hedging, not exchange) and (b) occasional timeout
  flicker with one-shot 6 s polling: fresh Python + `MetaTrader5` cold starts measured p50
  ~1.0 s but tail spikes of 3.5–5.6 s on this Windows host.

### Done
- Installed official 64-bit Python 3.13.17 per-user at
  `%LOCALAPPDATA%\Programs\Python\Python313` (python.org installer, SHA256 verified,
  `PrependPath=1`) and `MetaTrader5` 5.0.6231 (+ numpy) via pip; user PATH updated.
- Fixed margin-mode mapping in `sidecar/mt5_readonly.py` (0 retail netting, 1 exchange,
  2 retail hedging).
- Added persistent `--watch [--interval-ms N]` mode to `sidecar/mt5_readonly.py` (one JSON
  line per tick, default 2000 ms; one-shot remains the default without `--watch`).
- Rewrote `server/src/mt5.ts` runner from per-poll `execFile` to one supervised long-lived
  `spawn` process per hub: line-buffered JSON parsing across chunks (2 MB cap), 15 s startup
  grace, 15 s stale watchdog, exit/error/watchdog kill + 2 s restart, 60 s backoff after 3
  consecutive process failures, offline dedupe, stderr tail capture, clean kill on stop.
  Unavailable payloads from a live process keep it running (it retries `initialize` itself).
- Expanded `server/test/mt5.test.ts` to 16 tests (5 new runner tests: spawn args + chunked
  streaming + stop cleanup, unavailable payload handling/dedupe, exit restart + backoff,
  startup timeout, stale watchdog). Suite now **13 files / 181 tests**.
- Docs/config refreshed: `README.md` (new sidecar lifecycle/setup/troubleshooting text),
  `AGENTS.md`, `docs/DECISIONS.md`, `.env.example`.
- Python discovery now falls back to standard official install directories when the current
  process PATH is stale (e.g. a shell/IDE opened before Python was installed).

### Verification
- `npm run check`: typecheck passes; 13 test files / 181 tests pass (no live network).
- Restarted live hub at 22:16:07 UTC with Python on PATH; logs show
  `MT5 sidecar: watching via ...\Python313\python.exe`, all 7 feed sources `ok`, all 5
  backfills merged.
- One sidecar child process; `/api/state` reports `mt5.available: true` with live account,
  BTCUSD specs, tick and positions count. 30 s poll: single online state (no offline
  transitions), max snapshot age 1,953 ms, snapshots ~2.18 s apart.
- Headless Chrome 1600×1000: 0 console errors / 0 eval errors; UI tag `MT5 READ-ONLY ONLINE`
  and live account panel verified. Private account data excluded from this log.

### Notes
- The read-only sidecar reports whichever account is open in the terminal.
- Live MT5 tick/specs appear in the MT5/risk box; the top-bar MT5-equivalent reference still
  uses spot + manual basis offset (unchanged design).
- Changes committed locally on `main`; not pushed (ask before pushing).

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
