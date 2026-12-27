import type { ContextQuote } from "./context";
import { TF_SECONDS } from "./timeframes";
import type { Candle, Timeframe } from "./types";

export interface ComparisonPoint {
  ts: number;
  value: number;
  btc: number | null;
  valuePct: number | null;
  btcPct: number | null;
}

/**
 * Index both instruments to their first shared close. ETH uses 5m candles and
 * the other price feeds use 15m candles. Never round a source timestamp,
 * substitute a nearby BTC price or extend the session through a market closure.
 */
export function comparisonSeries(
  quote: ContextQuote, candles: Record<Timeframe, Candle[]>, nowMs: number,
): { points: ComparisonPoint[]; stepMs: number } {
  const tf = quote.period === "24h" ? "M5" : quote.period === "session" ? "M15" : "D1";
  const stepMs = TF_SECONDS[tf] * 1000;
  if (quote.status === "unavailable") return { points: [], stepMs };

  const daily = tf === "D1";
  const available = quote.points.filter(({ ts, value }) =>
    ts > 0 && ts <= nowMs && Number.isFinite(value) && (value > 0 || quote.unit === "score" || quote.unit === "percent"));
  // Session metadata may carry an isolated last trade, hours beyond the
  // last complete bar. Never treat that quote as a matching candle close.
  const tail = available.at(-1);
  const prior = available.at(-2);
  if (quote.period === "session" && tail && prior && tail.ts === quote.ts &&
      (tail.ts % stepMs !== 0 || tail.ts - prior.ts > 4 * stepMs)) available.pop();
  const end = available.at(-1)?.ts;
  if (end === undefined) return { points: [], stepMs };

  // Keep the most recent session, capped at 24h. Daily sentiment uses all available history.
  let start = available.length - 1;
  while (start > 0) {
    const previous = available[start - 1]!.ts;
    if (!daily && (end - previous > 86_400_000 || available[start]!.ts - previous > 4 * stepMs)) break;
    start--;
  }
  const window = available.slice(start);
  if (!daily && quote.status !== "stale" && (quote.unit === "usd" || quote.unit === "index")) {
    const closes = new Map<number, number>();
    for (const bar of candles[tf]) {
      const ts = bar.time * 1000 + stepMs;
      if (ts <= nowMs && ts % stepMs === 0 && bar.close > 0 && Number.isFinite(bar.close)) {
        closes.set(ts, bar.close);
      }
    }
    const matching = window.flatMap(({ ts, value }) => {
      const btc = closes.get(ts);
      return btc === undefined ? [] : [{ ts, value, btc }];
    });
    const first = matching[0];
    const last = matching.at(-1);
    if (first && last && matching.length >= 3 && end - last.ts <= stepMs) {
      return {
        stepMs,
        points: matching.map((point) => ({
          ...point,
          valuePct: (point.value / first.value - 1) * 100,
          btcPct: (point.btc / first.btc - 1) * 100,
        })),
      };
    }
  }
  return {
    stepMs,
    points: window.map(({ ts, value }) => ({ ts, value, btc: null, valuePct: null, btcPct: null })),
  };
}
