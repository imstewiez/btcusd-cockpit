import { computeVwapSeries } from "../../../shared/indicators";
import { CANDLE_LIMITS, TF_SECONDS, TIMEFRAMES, floorToTimeframe } from "../../../shared/timeframes";
import type { Candle, Timeframe } from "../../../shared/types";
import type { RestCandle } from "../normalize/parsers";

export interface LiveTrade {
  ts: number;
  price: number;
  qty: number;
}

const BUFFER_MS = 15 * 60_000;
const BUFFER_MAX = 40_000;

type CandleMap = Record<Timeframe, Candle[]>;

function emptyMap(): CandleMap {
  return { M1: [], M5: [], M15: [], H1: [], D1: [] };
}

/**
 * Timeframe candles built from live Coinbase trades, seeded with REST
 * backfill. The newest bar keeps REST's in-progress portion and is extended by
 * later live trades; buffered live trades only seed buckets newer than the
 * newest REST bar. Missing buckets are never fabricated and volume is never
 * double-counted.
 */
export class CandleStore {
  private data: CandleMap = emptyMap();
  private buffer: LiveTrade[] = [];
  private backfilled: Record<Timeframe, boolean> = { M1: false, M5: false, M15: false, H1: false, D1: false };

  get isBackfilled(): Record<Timeframe, boolean> {
    return { ...this.backfilled };
  }

  getCandles(tf: Timeframe): Candle[] {
    return this.data[tf];
  }

  getVwap(tf: Timeframe): (number | null)[] {
    return computeVwapSeries(this.data[tf]);
  }

  last(tf: Timeframe): Candle | undefined {
    const arr = this.data[tf];
    return arr[arr.length - 1];
  }

  /** Apply a live trade to every timeframe. Returns the timeframes that changed. */
  applyLiveTrade(trade: LiveTrade, nowMs: number): Timeframe[] {
    if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.qty) || trade.qty <= 0) return [];
    if (!Number.isFinite(trade.ts) || trade.ts <= 0) trade = { ...trade, ts: nowMs };
    // Snapshot batches can include a few seconds of older trades; ignore wildly old ones.
    if (trade.ts < nowMs - BUFFER_MS || trade.ts > nowMs + 5_000) return [];
    const changed: Timeframe[] = [];
    this.buffer.push(trade);
    if (this.buffer.length > BUFFER_MAX) this.buffer.splice(0, this.buffer.length - BUFFER_MAX);
    const cutoff = nowMs - BUFFER_MS;
    while (this.buffer.length > 0 && (this.buffer[0] as LiveTrade).ts < cutoff) this.buffer.shift();
    for (const tf of TIMEFRAMES) {
      if (this.applyToArray(tf, trade)) changed.push(tf);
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
      last.close = trade.price;
      last.volume += trade.qty;
      return true;
    }
    arr.push({ time: bucketSec, open: trade.price, high: trade.price, low: trade.price, close: trade.price, volume: trade.qty });
    if (arr.length > CANDLE_LIMITS[tf]) arr.splice(0, arr.length - CANDLE_LIMITS[tf]);
    return true;
  }

  /**
   * Merge REST history. REST is authoritative for every bucket it includes
   * (including the in-progress bucket, which already contains the earlier
   * part of the bucket). Buffered live trades are replayed only into buckets
   * newer than the newest REST bar, so volume is never double-counted and a
   * live H1/D1 bar never forgets the part of the bucket that happened before
   * the process started. Later live trades extend the newest bar normally.
   */
  applyBackfill(tf: Timeframe, history: RestCandle[], nowMs: number): void {
    const limit = CANDLE_LIMITS[tf];
    const currentBucketSec = floorToTimeframe(nowMs, tf) / 1000;
    const tfSec = TF_SECONDS[tf];
    const sorted = [...history].sort((a, b) => a.time - b.time);
    const arr: Candle[] = sorted
      .filter((c) => c.time <= currentBucketSec)
      .slice(-limit)
      .map((c) => ({ ...c }));
    this.data[tf] = arr;
    const lastTime = arr.length > 0 ? (arr[arr.length - 1] as Candle).time : -Infinity;

    for (const t of this.buffer) {
      const bucketSec = Math.floor(t.ts / 1000 / tfSec) * tfSec;
      if (bucketSec < currentBucketSec) continue;
      if (bucketSec <= lastTime) continue; // REST already covers this bucket
      this.applyToArray(tf, t);
    }
    const final = this.data[tf];
    if (final.length > limit) final.splice(0, final.length - limit);
    this.backfilled[tf] = true;
  }

  /** Test helper: raw count of buffered live trades. */
  get bufferedTrades(): number {
    return this.buffer.length;
  }
}
