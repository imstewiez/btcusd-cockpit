import type { DashboardState, Timeframe } from "../../../shared/types";
import type { MarketRead } from "../../../shared/market";
import type { ContextEvent } from "../../../shared/context";
import { TF_LABEL } from "../../../shared/timeframes";

export type Page = "terminal" | "derivatives" | "markets" | "news";
export type Detail = "feeds" | "mt5" | "guide" | "pulse" | "levels" | "flow" |
  { quote: string } | { events: ContextEvent[] };
export type Open = (detail: Detail) => void;
export type Reads = Record<Timeframe, MarketRead>;
export type Studies = { tf: Timeframe; read: MarketRead; state: DashboardState; live: boolean; open: Open };
export const trendNames = { up: "Uptrend", down: "Downtrend", mixed: "Mixed trend" };
export function explainTrend(r: MarketRead, tf: Timeframe) {
  if (!r.trend || r.close == null || r.ema20 == null || r.ema50 == null) return "Waiting for 50 consecutive closed candles.";
  const where = r.close > Math.max(r.ema20,r.ema50) ? "above both moving averages" :
    r.close < Math.min(r.ema20,r.ema50) ? "below both moving averages" : "between the two moving averages";
  const order = r.ema20 > r.ema50 ? "above" : r.ema20 < r.ema50 ? "below" : "level with";
  return "The last " + TF_LABEL[tf] + " candle closed " + where + ". The 20-bar average is " + order + " the 50.";
}
const clock = new Intl.DateTimeFormat("en-GB", { timeZone:"UTC", month:"short",day:"numeric",hour:"2-digit",minute:"2-digit" });
export function eventTime(ts: number) { return clock.format(ts) + " UTC"; }
export const shift = (p: number | null, offset: number) => p == null ? null : p + offset;
export function levelsFor(r: MarketRead) {
  return [
    { name: r.resistance == null ? "20-bar high" : "Resistance", value: r.resistance ?? r.rangeHigh, color: "#ff7189" },
    { name: r.support == null ? "20-bar low" : "Support", value: r.support ?? r.rangeLow, color: "#3de2b2" },
  ] as const;
}
