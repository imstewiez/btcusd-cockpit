import { ExternalLink } from "lucide-react";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { comparisonSeries, type ComparisonPoint } from "../../../shared/comparison";
import type { ContextQuote } from "../../../shared/context";
import type { Candle, Timeframe } from "../../../shared/types";
import { fmtNum, fmtPctSigned, fmtUsd } from "../lib/format";
import { eventTime } from "../lib/terminal";
import "../comparison.css";

type Props = { quote: ContextQuote; candles: Record<Timeframe, Candle[]> };
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

function nativePrice(quote: ContextQuote, value: number) {
  switch (quote.unit) {
    case "usd": return fmtUsd(value);
    case "index": return fmtNum(value);
    case "percent": return fmtNum(value, 3) + "%";
    case "score": return fmtNum(value, 0) + "/100";
  }
}

function movement(name: string, delta: number, unit: string, digits: number) {
  if (delta === 0) return name + " was unchanged";
  const magnitude = Math.abs(delta);
  const size = magnitude < 10 ** -digits ? "less than " + 10 ** -digits : fmtNum(magnitude, digits);
  return name + (delta > 0 ? " rose " : " fell ") + size + unit;
}

function summary(quote: ContextQuote, first: ComparisonPoint, last: ComparisonPoint) {
  if (last.valuePct != null && last.btcPct != null) {
    return movement("BTC", last.btcPct, "%", 2) + ". " + movement(quote.label, last.valuePct, "%", 2) + ".";
  }
  const delta = last.value - first.value;
  if (quote.unit === "score") return movement(quote.label, delta, Math.abs(delta) === 1 ? " point" : " points", 0) + ".";
  if (quote.unit === "percent") return movement(quote.label, delta * 100, " basis points", 1) + ".";
  return movement(quote.label, 100 * delta / first.value, "%", 2) + ".";
}

/** Leave visible breaks wherever a source missed a timestamp. */
function Plot({ quote, points, stepMs }: { quote: ContextQuote; points: ComparisonPoint[]; stepMs: number }) {
  const [selectedTs, select] = useState<number | null>(null);
  const first = points[0]!;
  const last = points.at(-1)!;
  const paired = first.btc !== null;
  const index = points.findIndex((point) => point.ts === selectedTs);
  const cursor = index < 0 ? points.length - 1 : index;
  const current = points[cursor]!;
  const span = last.ts - first.ts;
  const x = (ts: number) => 100 * (ts - first.ts) / span;
  const values = points.flatMap((p) => p.btcPct === null ? [p.value] : [p.btcPct, p.valuePct!]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low) * 0.08 || (quote.unit === "score" ? 2 : 0.02);
  const top = high + pad;
  const range = high - low + 2 * pad;
  const y = (v: number) => 100 * (top - v) / range;
  const scale = 10 ** Math.floor(Math.log10(range / 4));
  const tickStep = ([1, 2, 2.5, 5].find((n) => n * scale >= range / 5) ?? 10) * scale;
  const digits = Math.min(5, Math.max(0, 1 - Math.floor(Math.log10(tickStep))));
  const unit = paired || quote.unit === "percent" ? "%" : "";
  const axis = new Intl.NumberFormat("en-US", { maximumFractionDigits: digits });
  const baseTick = Math.ceil((low - pad) / tickStep);
  const ticks = Array.from({ length: 6 }, (_, i) => (baseTick + i) * tickStep).filter((v) => v <= top);
  const path = (value: (p: ComparisonPoint) => number) => points.map((point, i) => {
    const gap = i === 0 || point.ts - points[i - 1]!.ts > stepMs;
    // A round zero-length segment keeps an isolated observation visible.
    const isolated = gap && (i === points.length - 1 || points[i + 1]!.ts - point.ts > stepMs);
    return (gap ? "M" : "L") + x(point.ts).toFixed(3) + " " + y(value(point)).toFixed(3) + (isolated ? "h0" : "");
  }).join(" ");

  function inspect(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect();
    const ts = first.ts + span * (e.clientX - bounds.left) / bounds.width;
    const closest = points.reduce((a, b) => Math.abs(a.ts - ts) < Math.abs(b.ts - ts) ? a : b);
    select(closest.ts);
  }
  function move(e: KeyboardEvent<HTMLDivElement>) {
    let target: number;
    switch (e.key) {
      case "ArrowLeft": case "ArrowDown": target = cursor - 1; break;
      case "ArrowRight": case "ArrowUp": target = cursor + 1; break;
      case "Home": target = 0; break;
      case "End": target = points.length - 1; break;
      default: return;
    }
    e.preventDefault();
    select(points[Math.max(0, Math.min(points.length - 1, target))]!.ts);
  }
  const stamp = eventTime(current.ts);
  const price = nativePrice(quote, current.value);
  const description = stamp + ", " + quote.label + " " + price +
    (paired ? ", " + fmtPctSigned(current.valuePct) + ", BTC " + fmtUsd(current.btc) + ", " + fmtPctSigned(current.btcPct) : "");
  const left = x(current.ts) + "%";
  return <>
    <div className="cmp-head">
      <span>{paired ? "Change since first shared close" :
        quote.unit === "score" ? "Score history" : quote.unit === "percent" ? "Yield history" : "Price history"}</span>
      <time dateTime={new Date(current.ts).toISOString()}>{stamp}</time>
    </div>
    <div className="cmp-readout">
      {paired && <div>
        <span className="cmp-asset cmp-btc">BTC/USD</span>
        <b>{fmtPctSigned(current.btcPct)}</b><small>{fmtUsd(current.btc)}</small>
      </div>}
      <div>
        <span className="cmp-asset">{quote.label}</span>
        <b>{paired ? fmtPctSigned(current.valuePct) : price}</b>
        {paired && <small>{price}</small>}
        {!paired && quote.classification && current.ts === quote.ts && <small>{quote.classification}</small>}
      </div>
    </div>
    <div className="cmp-plot" role="slider" tabIndex={0} aria-label="Inspect chart by time" aria-valuemin={0}
      aria-valuemax={points.length - 1} aria-valuenow={cursor} aria-valuetext={description}
      onPointerDown={inspect} onPointerMove={inspect} onPointerLeave={(e) => { if (e.pointerType === "mouse") select(null); }}
      onKeyDown={move} onBlur={() => select(null)}>
      {ticks.map((v) => <div key={v} className={"cmp-grid" + (paired && v === 0 ? " cmp-baseline" : "")} style={{ top: y(v) + "%" }}>
        <span>{axis.format(v) + unit}</span>
      </div>)}
      {[0, 25, 50, 75, 100].map((pct) => <span key={pct} className={"cmp-tick" + (pct % 50 ? " cmp-intermediate" : "")}
        style={{ left: pct + "%", transform: "translateX(-" + pct + "%)" }}>
        {(quote.period === "daily" ? day : time).format(first.ts + span * pct / 100)}
      </span>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d={path((p) => p.valuePct ?? p.value)} vectorEffect="non-scaling-stroke" />
        {paired && <path className="cmp-btc" d={path((p) => p.btcPct!)} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="cmp-guide" style={{ left }}/>
      <span className="cmp-dot" style={{ left, top: y(current.valuePct ?? current.value) + "%" }}/>
      {paired && <span className="cmp-dot cmp-btc" style={{ left, top: y(current.btcPct!) + "%" }}/>}
    </div>
    <div className="cmp-dates">{eventTime(first.ts).replace(" UTC", "")} – {eventTime(last.ts)}</div>
    <p className="cmp-summary">{summary(quote, first, last)}</p>
    <p className="cmp-note">{paired
      ? "Only matching " + stepMs / 60_000 + "m closes are included. BTC uses Coinbase spot before your MT5 offset."
      : quote.unit === "score" ? "The sentiment scale runs from 0 (extreme fear) to 100 (extreme greed)."
      : quote.unit === "percent" ? "The chart shows the yield itself. One basis point equals 0.01 percentage points."
      : "Showing the original series because there are too few recent matching BTC closes."}</p>
  </>;
}

export function Comparison({ quote, candles }: Props) {
  const { points, stepMs } = comparisonSeries(quote, candles, Date.now());
  const single = points[0];
  return <section className="cmp-chart" aria-label={quote.label + " history"}>
    {points.length >= 2 ? <Plot key={quote.id} quote={quote} points={points} stepMs={stepMs}/> :
      <p className="cmp-note">{single ? nativePrice(quote, single.value) + " at " + eventTime(single.ts) +
        ". Waiting for more observations." : "No history is available from this source."}</p>}
    <div className="cmp-source">
      <a href={quote.url} target="_blank" rel="noopener noreferrer">{quote.source} <ExternalLink size={13}/></a>
      <span data-status={quote.status}>{quote.status}</span>
    </div>
  </section>;
}
