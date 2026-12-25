import { monitorEventLoopDelay } from "node:perf_hooks";

type DelayHistogram = ReturnType<typeof monitorEventLoopDelay>;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function nsToMs(ns: number): number {
  return Math.round((ns / 1e6) * 100) / 100;
}

export interface PerfSnapshot {
  rssMb: number;
  heapUsedMb: number;
  uptimeSec: number;
  loopLagP50Ms: number | null;
  loopLagP95Ms: number | null;
  loopLagMaxMs: number | null;
}

/** Process memory + event-loop delay histogram exposed via /api/health. */
export class PerfMonitor {
  private histogram: DelayHistogram | null = null;
  private startedAt = Date.now();
  /** monitorEventLoopDelay's histogram floor equals its sampling resolution. */
  private readonly resolutionMs = 10;

  start(): void {
    if (this.histogram) return;
    this.startedAt = Date.now();
    this.histogram = monitorEventLoopDelay({ resolution: this.resolutionMs });
    this.histogram.enable();
  }

  stop(): void {
    if (!this.histogram) return;
    try {
      this.histogram.disable();
    } catch {
      // ignore
    }
    this.histogram = null;
  }

  snapshot(): PerfSnapshot {
    const mem = process.memoryUsage();
    const h = this.histogram;
    // The histogram's buckets start at the sampling resolution, so a healthy
    // idle loop already reports ~resolution. Subtract that floor so the value
    // approximates actual event-loop blocking (clamped at 0).
    const floorNs = this.resolutionMs * 1_000_000;
    const finite = (v: number): number | null => (Number.isFinite(v) ? nsToMs(Math.max(0, v - floorNs)) : null);
    return {
      rssMb: round1(mem.rss / 1_048_576),
      heapUsedMb: round1(mem.heapUsed / 1_048_576),
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      loopLagP50Ms: h ? finite(h.percentile(50)) : null,
      loopLagP95Ms: h ? finite(h.percentile(95)) : null,
      loopLagMaxMs: h && Number.isFinite(h.max) ? nsToMs(Math.max(0, h.max - floorNs)) : null,
    };
  }
}
