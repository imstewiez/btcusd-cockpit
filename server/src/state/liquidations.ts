import type { Liquidation, LiquidationState } from "../../../shared/types";

const FIVE_MIN = 300_000;
const ONE_HOUR = 3_600_000;
const MAX_EVENTS = 4_000;

export const LIQUIDATION_COVERAGE_NOTE =
  "Observed samples only — not exchange totals. Binance forceOrder (snapshot feed, BTCUSDT only) + Bybit allLiquidation (notional estimated as size × bankruptcy price).";

export const LIQUIDATION_SOURCES = ["Binance forceOrder", "Bybit allLiquidation"];

/**
 * Rolling observed-liquidation window (5m / 1h). Partial by nature: both
 * venues publish event streams that may be throttled, sampled or delayed.
 */
export class LiquidationTracker {
  private events: Liquidation[] = [];

  add(liq: Liquidation, nowMs = Date.now()): void {
    if (!Number.isFinite(liq.ts) || !Number.isFinite(liq.qty) || !Number.isFinite(liq.price) || !Number.isFinite(liq.notionalUsd)) return;
    if (liq.qty <= 0 || liq.price <= 0 || liq.notionalUsd <= 0) return;
    if (liq.ts < nowMs - ONE_HOUR - 60_000) return; // late snapshot events older than our window
    this.events.push(liq);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  snapshot(nowMs: number): LiquidationState {
    const cutoff5 = nowMs - FIVE_MIN;
    const cutoff1h = nowMs - ONE_HOUR;
    // Drop expired events so memory stays bounded even during quiet periods.
    if (this.events.length > 0) {
      this.events = this.events.filter((e) => e.ts >= cutoff1h - 60_000);
    }
    let longUsd5m = 0;
    let shortUsd5m = 0;
    let longUsd1h = 0;
    let shortUsd1h = 0;
    let longCount1h = 0;
    let shortCount1h = 0;
    let latestTs: number | null = null;
    for (const e of this.events) {
      if (e.ts < cutoff1h || e.ts > nowMs + 60_000) continue;
      if (latestTs === null || e.ts > latestTs) latestTs = e.ts;
      if (e.side === "long") {
        longUsd1h += e.notionalUsd;
        longCount1h++;
        if (e.ts >= cutoff5) longUsd5m += e.notionalUsd;
      } else {
        shortUsd1h += e.notionalUsd;
        shortCount1h++;
        if (e.ts >= cutoff5) shortUsd5m += e.notionalUsd;
      }
    }
    // Recent list is strictly newest-first even if events arrived out of order.
    const recent = this.events
      .filter((e) => e.ts >= cutoff1h && e.ts <= nowMs + 60_000)
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 8);
    return {
      observed: true,
      coverageNote: LIQUIDATION_COVERAGE_NOTE,
      sources: LIQUIDATION_SOURCES,
      ts: latestTs,
      recent,
      longUsd5m,
      shortUsd5m,
      longUsd1h,
      shortUsd1h,
      longCount1h,
      shortCount1h,
    };
  }
}
