import { chartVwap } from "../../../shared/indicators";
import { CANDLE_LIMITS, TF_SECONDS, TIMEFRAMES, floorToTimeframe } from "../../../shared/timeframes";
import type { Candle, Timeframe } from "../../../shared/types";
import type { RestCandle } from "../normalize/parsers";

export interface LiveTrade {
  id?: string;
  ts: number;
  price: number;
  qty: number;
}

const BUFFER_MS = 15 * 60_000;
const BUFFER_MAX = 5_000;

type CandleMap = Record<Timeframe, Candle[]>;

function emptyMap(): CandleMap {
  return { M1: [], M5: [], M15: [], H1: [], D1: [] };
}

/**
 * Timeframe candles built from live Coinbase trades, seeded with REST
 * backfill. Merge by bucket, keeping new live bars when older REST pages
 * arrive. Retain recent exchange IDs to suppress repeated WS snapshots.
 */
export class CandleStore {
  private data: CandleMap = emptyMap();
  private buffer: LiveTrade[] = [];
  private seenIds = new Set<string>();
  private restThrough: Partial<Record<Timeframe, number>> = {};
  private lastTradeTime: Partial<Record<Timeframe, number>> = {};
  private backfilled: Record<Timeframe, boolean> = { M1: false, M5: false, M15: false, H1: false, D1: false };

  get isBackfilled(): Record<Timeframe, boolean> {
    return { ...this.backfilled };
  }

  getCandles(tf: Timeframe): Candle[] {
    return this.data[tf];
  }

  getVwap(tf: Timeframe): (number | null)[] {
    return chartVwap(this.data.M5, this.data[tf], tf);
  }

  last(tf: Timeframe): Candle | undefined {
    const arr = this.data[tf];
    return arr[arr.length - 1];
  }

  /** Apply a live trade to every timeframe. Returns the timeframes that changed. */
  applyLiveTrade(trade: LiveTrade, nowMs: number): Timeframe[] {
    if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.qty) || trade.qty <= 0) return [];
    // Never synthesize a timestamp; reject malformed trades outright.
    if (!Number.isFinite(trade.ts) || trade.ts <= 0) return [];
    // Snapshot batches can include a few seconds of older trades; ignore wildly old ones.
    if (trade.ts < nowMs - BUFFER_MS || trade.ts > nowMs + 5_000) return [];
    if (trade.id && this.seenIds.has(trade.id)) return [];
    if (trade.id) this.seenIds.add(trade.id);
    this.buffer.push(trade);
    const cutoff = nowMs - BUFFER_MS;
    while (this.buffer.length > BUFFER_MAX || (this.buffer[0]?.ts ?? Infinity) < cutoff) {
      const old = this.buffer.shift();
      if (old?.id) this.seenIds.delete(old.id);
    }
    const changed: Timeframe[] = [];
    for (const tf of TIMEFRAMES) {
      if (trade.ts <= (this.restThrough[tf] ?? 0)) continue;
      if (this.applyToArray(tf, trade)) {
        this.lastTradeTime[tf] = Math.max(trade.ts, this.lastTradeTime[tf] ?? 0);
        changed.push(tf);
      }
    }
    return changed;
  }

  private applyToArray(tf: Timeframe, trade: LiveTrade): boolean {
    const arr = this.data[tf];
    const bucketSec = floorToTimeframe(trade.ts, tf) / 1000;
    const last = arr[arr.length - 1];
    if (!last) {
      arr.push({ time: bucketSec, open: trade.price, high: trade.price, low: trade.price, close: trade.price, volume: trade.qty });
      return true;
    }
    if (bucketSec < last.time) return false;
    if (bucketSec === last.time) {
      if (trade.price > last.high) last.high = trade.price;
      if (trade.price < last.low) last.low = trade.price;
      if (trade.ts >= (this.lastTradeTime[tf] ?? 0)) last.close = trade.price;
      last.volume += trade.qty;
      return true;
    }
    arr.push({ time: bucketSec, open: trade.price, high: trade.price, low: trade.price, close: trade.price, volume: trade.qty });
    if (arr.length > CANDLE_LIMITS[tf]) arr.splice(0, arr.length - CANDLE_LIMITS[tf]);
    return true;
  }

  /**
   * Never add overlapping REST and WS volumes. REST replaces only the
   * supplied buckets, so a delayed page cannot truncate more recent history.
   * The REST response has no trade watermark. Conservatively reject the
   * overlapping WS snapshot through receipt, then reconcile the closed bar.
   */
  applyBackfill(tf: Timeframe, history: RestCandle[], nowMs: number): boolean {
    const limit = CANDLE_LIMITS[tf];
    const currentBucketSec = floorToTimeframe(nowMs, tf) / 1000;
    const tfSec = TF_SECONDS[tf];
    const merged = new Map(this.data[tf].map((c) => [c.time, c]));
    let newest = -Infinity;
    let changed = false;
    for (const c of history) {
      if (c.time > currentBucketSec || c.time % tfSec !== 0) continue;
      newest = Math.max(newest, c.time);
      const old = merged.get(c.time);
      if (old && old.open === c.open && old.high === c.high && old.low === c.low &&
        old.close === c.close && Math.abs(old.volume - c.volume) < 1e-10) continue;
      merged.set(c.time, { ...c });
      changed = true;
    }
    if (!Number.isFinite(newest)) return false;
    const through = Math.min(nowMs, (newest + tfSec) * 1_000 - 1);
    this.restThrough[tf] = Math.max(this.restThrough[tf] ?? 0, through);
    if (changed) this.data[tf] = [...merged.values()].sort((a, b) => a.time - b.time).slice(-limit);
    this.backfilled[tf] = true;
    return changed;
  }

  /** Test helper: raw count of buffered live trades. */
  get bufferedTrades(): number {
    return this.buffer.length;
  }
}
