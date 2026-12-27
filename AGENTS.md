# Nexus · BTCUSD

Use this checkout only. Start with `npm run --silent nexus` (local summary, no startup) and the specific task. Read only the relevant code and tests. Consult the newest PROGRESS.md entry for handoffs, README.md for behavior, docs/ENGINEERING.md for feed invariants and docs/DECISIONS.md for rationale as needed. Do not preload full logs, market payloads or historical sessions.

## Scope and safety

- English UI, concise replies. Local manual intraday analysis, M5–H1 focus. Advisory only. No BUY/SELL signals, predictions, profitability claims or trading actions. Show inputs and thresholds.
- MT5 is read-only. Only the Python sidecar may call initialize, account_info, symbol_info, symbol_info_tick, positions_get and shutdown. Never expose account data. Never invent data. Withhold stale inputs, retain timestamps and label missing or partial coverage.
- Keep 127.0.0.1 only. No secrets, private logs, .env, data/, screenshots or local refs in Git. Ask before spending, accessing secrets, destructive actions or unapproved publication. Respect explicit standing authorization for verified project updates. Stage only intended files, check diffs, sync main only, never force or mirror.
- Reuse the supervised hub on 8787. Do not start a duplicate, restart for tooling, or interrupt live observations unnecessarily. Keep browser controls view-only, no forms or settings writes.

## Efficient workflow

- Use the lowest adequate effort when selectable. Low for small edits and lookups, medium for routine features and debugging, high or max for difficult correctness issues and cross-system design. Never silently change plans or global defaults. One focused task per session. Avoid duplicate scans, repeated builds and unrequested delegation.
- Node 24+, strict ESM TypeScript, native fetch and node:sqlite. Minimal dependencies, no Zod. Validate boundaries, return 400 on bad input. Isolate feed errors, bound buffers and retries, coalesce UI updates, preserve sourceLive/flowFresh gates. Keep shared math pure. Use UTF-8 without BOM.
- Iterate with `npm run --silent test:focus -- maintenance.test.ts` (replace filter). Cover changed parsers, math, edge cases and freshness. Before shipping code run `npm run check:lean` once (both strict type checks and full offline suite). Standard `npm run check` remains the clean alternative. Build once for web changes and verify affected views. Keep outputs short, inspect failures selectively.
- Update PROGRESS.md briefly at milestones, docs/DECISIONS.md for material changes and README.md for user-facing changes. Record unresolved blockers. Never assume a successful check means every live feed is healthy.
