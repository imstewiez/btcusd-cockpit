import type { OiWindow, OiWindowKey } from "../../../shared/types";

const OI_WINDOW_SEC: Record<OiWindowKey, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
const KEEP_MS = (3600 + 900) * 1000;

export interface OiSample {
  ts: number;
  oiBtc: number;
}

/**
 * Open-interest sample history for rolling delta windows.
 * Samples arrive from the Bybit tickers poller (every 10s) and WS snapshots.
 * A window is ready only when a sample at least W seconds old exists; deltas
 * are measured between the latest sample and the newest sample at/before the
 * window target, and the actual span is reported.
 */
export class OiTracker {
  private samples: OiSample[] = [];

  seed(samples: OiSample[]): void {
    const clean = samples
      .filter((s) => Number.isFinite(s.ts) && Number.isFinite(s.oiBtc) && s.oiBtc > 0)
      .sort((a, b) => a.ts - b.ts);
    // Deduplicate identical timestamps, keeping the newest value.
    const dedup: OiSample[] = [];
    for (const s of clean) {
      const prev = dedup[dedup.length - 1];
      if (prev && prev.ts === s.ts) dedup[dedup.length - 1] = s;
      else dedup.push(s);
    }
    const existing = this.samples;
    const merged = [...dedup, ...existing].sort((a, b) => a.ts - b.ts);
    const final: OiSample[] = [];
    for (const s of merged) {
      const prev = final[final.length - 1];
      if (prev && prev.ts === s.ts) final[final.length - 1] = s;
      else final.push(s);
    }
    this.samples = final;
    this.prune(final[final.length - 1]?.ts ?? 0);
  }

  record(ts: number, oiBtc: number): void {
    if (!Number.isFinite(ts) || !Number.isFinite(oiBtc) || oiBtc <= 0) return;
    const last = this.samples[this.samples.length - 1];
    if (last && ts <= last.ts) {
      if (ts === last.ts) last.oiBtc = oiBtc;
      return;
    }
    this.samples.push({ ts, oiBtc });
    this.prune(ts);
  }

  private prune(nowTs: number): void {
    const cutoff = nowTs - KEEP_MS;
    while (this.samples.length > 0 && (this.samples[0] as OiSample).ts < cutoff) this.samples.shift();
  }

  latest(): OiSample | null {
    return this.samples.length > 0 ? (this.samples[this.samples.length - 1] as OiSample) : null;
  }

  windows(nowMs: number): Record<OiWindowKey, OiWindow> {
    const out = {} as Record<OiWindowKey, OiWindow>;
    const latest = this.latest();
    const oldest = this.samples[0];
    for (const key of Object.keys(OI_WINDOW_SEC) as OiWindowKey[]) {
      const windowSec = OI_WINDOW_SEC[key];
      const target = nowMs - windowSec * 1000;
      let ref: OiSample | null = null;
      if (latest && oldest && oldest.ts <= target) {
        for (let i = this.samples.length - 1; i >= 0; i--) {
          const s = this.samples[i] as OiSample;
          if (s.ts <= target) {
            ref = s;
            break;
          }
        }
      }
      if (!latest || !ref) {
        out[key] = { ready: false, windowSec, spanSec: null, deltaBtc: null, deltaPct: null };
        continue;
      }
      const deltaBtc = latest.oiBtc - ref.oiBtc;
      out[key] = {
        ready: true,
        windowSec,
        spanSec: Math.round(((latest.ts - ref.ts) / 1000) * 10) / 10,
        deltaBtc,
        deltaPct: ref.oiBtc > 0 ? (deltaBtc / ref.oiBtc) * 100 : null,
      };
    }
    return out;
  }
}
