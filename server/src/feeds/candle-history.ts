import { CANDLE_LIMITS, COINBASE_GRANULARITY, TIMEFRAMES, floorToTimeframe } from "../../../shared/timeframes";
import type { Timeframe } from "../../../shared/types";
import type { Logger } from "../logger";
import { errorMessage } from "../logger";
import { parseCoinbaseRestCandles, type RestCandle } from "../normalize/parsers";
import { fetchCoinbaseCandles } from "./coinbase";

interface HistoryOptions {
  baseUrl: string;
  logger: Logger;
  onBars: (tf: Timeframe, bars: RestCandle[], requestedAt:number) => void;
}

/**
 * One serial refresh loop per timeframe. On startup and after reconnect,
 * publish the newest page first. Thereafter reconcile only closed buckets,
 * leaving the current WS bar untouched even when a REST response is delayed.
 */
export class CoinbaseHistory {
  private stopped = true;
  private timers = new Map<Timeframe, NodeJS.Timeout>();
  private active = new Set<Timeframe>();
  private pending = new Set<Timeframe>();
  private lastFull = new Map<Timeframe, number>();

  constructor(private readonly opts: HistoryOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.recover();
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }

  recover(): void {
    if (this.stopped) return;
    TIMEFRAMES.forEach((tf, i) => {
      if (this.active.has(tf)) this.pending.add(tf);
      else this.schedule(tf, 200 + i * 150, true);
    });
  }

  private schedule(tf: Timeframe, delay: number, full: boolean, failures = 0): void {
    if (this.stopped) return;
    clearTimeout(this.timers.get(tf));
    // Do not hammer the exchange during a flapping WS connection.
    const cooldown = full ? (this.lastFull.get(tf) ?? 0) + 10_000 - Date.now() : 0;
    this.timers.set(tf, setTimeout(() => {
      this.timers.delete(tf);
      void this.refresh(tf, full, failures);
    }, Math.max(delay, cooldown)));
  }

  private async refresh(tf: Timeframe, full: boolean, failures: number): Promise<void> {
    this.active.add(tf);
    const now = Date.now();
    if (full) this.lastFull.set(tf, now);
    const granularitySec = COINBASE_GRANULARITY[tf];
    const step = granularitySec * 1000;
    let end = full ? now : floorToTimeframe(now, tf) - 1;
    let remaining = full ? CANDLE_LIMITS[tf] : 3;
    try {
      while (remaining > 0) {
        const bars = Math.min(300, remaining);
        const raw = await fetchCoinbaseCandles({
          baseUrl: this.opts.baseUrl, granularitySec, bars, nowMs: end, logger: this.opts.logger,
        });
        if (this.stopped || this.pending.has(tf)) return;
        const first = (Math.floor(end / step) - bars + 1) * step;
        const page = parseCoinbaseRestCandles(raw).filter(
          (bar) => bar.time % granularitySec === 0 && bar.time * 1000 >= first && bar.time * 1000 <= end,
        );
        const newest = page.at(-1);
        if (!newest) throw new Error("no usable bars");
        if (!full && newest.time * 1000 !== floorToTimeframe(now,tf) - step) {
          throw new Error("latest closed candle missing");
        }
        // A sparse older bucket can be genuine. A truncated current page
        // cannot supply session levels or the rolling 24-hour comparison.
        if (full && remaining === CANDLE_LIMITS[tf] && end - newest.time * 1000 >= 2 * step) {
          throw new Error("stale recent page");
        }
        this.opts.onBars(tf, page, now);
        if (full && tf === "M5" && remaining === CANDLE_LIMITS[tf] && end - page[0]!.time * 1000 < 288 * step) {
          throw new Error("recent page shorter than 24h");
        }
        remaining -= bars;
        end = first - 1;
      }
      // Allow the exchange a few seconds to finalize the just-closed bar.
      const next = floorToTimeframe(now, tf) + step + 5_000 + TIMEFRAMES.indexOf(tf) * 150;
      this.schedule(tf, Math.max(1000, next - Date.now()), false);
    } catch (error) {
      if (this.stopped) return;
      const delay = Math.min(300_000, 10_000 * 2 ** Math.min(failures, 5));
      this.opts.logger.warn(`backfill ${tf}: ${errorMessage(error)}, retrying in ${delay / 1000}s`);
      this.schedule(tf, delay, full || failures >= 2, failures + 1);
    } finally {
      this.active.delete(tf);
      if (this.pending.delete(tf)) this.schedule(tf, 200, true);
    }
  }
}
