import type { FlowState, FlowWindow, FlowWindowKey } from "../../../shared/types";

const WINDOW_SEC: Record<FlowWindowKey, number> = { "1m": 60, "5m": 300, "15m": 900 };
/** If the active feed misses longer than this, continuity is broken and windows restart. */
const GAP_RESET_MS = 5_000;

interface Bucket {
  sec: number;
  buyBtc: number;
  sellBtc: number;
  buyUsd: number;
  sellUsd: number;
}

export interface FlowTrade {
  price: number;
  qtyBtc: number;
  /** true = taker bought (aggressive buy). */
  isBuy: boolean;
}

/**
 * Rolling taker-flow tracker over 1s buckets.
 *
 * Honesty rules:
 *  - Only ONE venue feeds a given continuous observation (caller selects the
 *    active source). Switching source resets everything, because Binance and
 *    Bybit trades must never be blended silently.
 *  - A window is `ready` only after a full window of continuous observation.
 *  - A feed gap longer than GAP_RESET_MS restarts observation; stale sums are
 *    never presented as a ready rolling window.
 *  - Buckets use local receive time so windows, gaps and health ages share the
 *    same clock even if exchange clocks skew.
 */
export class FlowTracker {
  private buckets = new Map<number, Bucket>();
  private observedSince: number | null = null;
  private lastIngestAt: number | null = null;
  private tradeCount = 0;
  private cvdBtc = 0;
  private cvdUsd = 0;
  source: string | null = null;

  reset(source: string | null, nowMs: number): void {
    this.buckets.clear();
    this.observedSince = source === null ? null : nowMs;
    this.lastIngestAt = null;
    this.tradeCount = 0;
    this.cvdBtc = 0;
    this.cvdUsd = 0;
    this.source = source;
  }

  ingest(source: string, trade: FlowTrade, nowMs: number): void {
    if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.qtyBtc) || trade.qtyBtc <= 0) return;
    const gap = this.lastIngestAt !== null && nowMs - this.lastIngestAt > GAP_RESET_MS;
    if (this.source !== source || this.observedSince === null || gap) {
      this.reset(source, nowMs);
    }
    const sec = Math.floor(nowMs / 1000);
    const btc = trade.qtyBtc;
    const usd = btc * trade.price;
    let b = this.buckets.get(sec);
    if (!b) {
      b = { sec, buyBtc: 0, sellBtc: 0, buyUsd: 0, sellUsd: 0 };
      this.buckets.set(sec, b);
    }
    if (trade.isBuy) {
      b.buyBtc += btc;
      b.buyUsd += usd;
      this.cvdBtc += btc;
      this.cvdUsd += usd;
    } else {
      b.sellBtc += btc;
      b.sellUsd += usd;
      this.cvdBtc -= btc;
      this.cvdUsd -= usd;
    }
    this.lastIngestAt = nowMs;
    this.tradeCount++;

    const cutoff = sec - 910;
    if (this.buckets.size > 920) {
      for (const key of this.buckets.keys()) {
        if (key < cutoff) this.buckets.delete(key);
      }
    }
  }

  delta(start:number,end:number){
    if(this.observedSince==null||this.observedSince>start||this.lastIngestAt==null||this.lastIngestAt<end-5000)return null;
    let delta=0;
    for(let i=start/1000;i<end/1000;i++){
      const b=this.buckets.get(i);
      if(b)delta+=b.buyBtc-b.sellBtc;
    }
    return delta;
  }

  snapshot(nowMs: number, opts: { sourceLabel: string; healthSource: string }): FlowState {
    const nowSec = Math.floor(nowMs / 1000);
    const windows = {} as Record<FlowWindowKey, FlowWindow>;
    for (const key of Object.keys(WINDOW_SEC) as FlowWindowKey[]) {
      const windowSec = WINDOW_SEC[key];
      let buyBtc = 0;
      let sellBtc = 0;
      let buyUsd = 0;
      let sellUsd = 0;
      for (const b of this.buckets.values()) {
        if (b.sec > nowSec - windowSec) {
          buyBtc += b.buyBtc;
          sellBtc += b.sellBtc;
          buyUsd += b.buyUsd;
          sellUsd += b.sellUsd;
        }
      }
      const totalBtc = buyBtc + sellBtc;
      const coverageSec =
        this.observedSince === null ? 0 : Math.min(windowSec, Math.max(0, (nowMs - this.observedSince) / 1000));
      windows[key] = {
        ready: this.observedSince !== null && nowMs - this.observedSince >= windowSec * 1000,
        coverageSec: Math.round(coverageSec * 10) / 10,
        windowSec,
        buyBtc,
        sellBtc,
        deltaBtc: buyBtc - sellBtc,
        buyUsd,
        sellUsd,
        deltaUsd: buyUsd - sellUsd,
        deltaPct: totalBtc > 0 ? ((buyBtc - sellBtc) / totalBtc) * 100 : null,
      };
    }
    return {
      source: this.source === null ? "waiting for taker trades" : opts.sourceLabel,
      healthSource: opts.healthSource,
      ts: this.lastIngestAt,
      observedSince: this.observedSince,
      windows,
      tradeCount: this.tradeCount,
      cvdBtc: this.cvdBtc,
      cvdUsd: this.cvdUsd,
    };
  }
}

export const FLOW_SOURCE_LABELS: Record<string, string> = {
  binance: "Binance USD-M perp aggTrade",
  bybit: "Bybit linear publicTrade (failover)",
};
