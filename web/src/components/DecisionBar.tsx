import { useEffect, useRef, useState } from "react";
import { ChartNoAxesCombined, FlaskConical, ScanLine, X, ChevronRight } from "lucide-react";
import { TF_LABEL } from "../../../shared/timeframes";
import { brokerView } from "../lib/broker";
import type { Timeframe, SpotDepth, DepthSample, TradeTape, Candle } from "../../../shared/types";
import {
  absorption,
  example,
  scenario,
  tickSpread,
  type Plan,
  type Direction,
  type Costs,
} from "../../../shared/research";
import { fourHours, type Pressure } from "../../../shared/pressure";
import type { Studies, Reads } from "../lib/terminal";
import { eventTime } from "../lib/terminal";
import { fmtNum, fmtPrice, fmtSigned, fmtUsd, fmtUsdSigned, fmtUsdCompact } from "../lib/format";
import { flowFresh, sourceLive } from "../lib/fresh";
import { nearby, type analyze } from "../lib/annotations";
import { TestLab } from "./TestLab";
import { PressureChart } from "./PressureChart";

type Props = Studies & {
  reads: Reads;
  hourly: Candle[];
  choose: (tf: Timeframe) => void;
  analysis: ReturnType<typeof analyze>;
  now: number;
  offset: number;
  book: SpotDepth | null;
  books: SpotDepth[];
  history?: DepthSample[];
  tape: TradeTape | null;
  plan: Plan | null;
  setPlan: (p: Plan | null) => void;
  online: boolean;
  overlay?: Pressure | null;
};
const ny = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const frames = ["M1", "M5", "M15", "H1"] as const;
const sign = (v: number) => (v > 0 ? "buy" : v < 0 ? "sell" : "");
type Panel = "Confirmations" | "Test lab" | "Costs";
export function DecisionBar(p: Props) {
  const { live, reads, tf, choose, state, analysis, offset, now, read, plan, setPlan } = p;
  const [panel, show] = useState<Panel | null>(null);
  const [planning, toggle] = useState(false);
  const [costs, adjust] = useState<Costs>(example);
  const [auto, follow] = useState(true);
  const [anchor, setAnchor] = useState("Midpoint");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (panel) dialog.current?.showModal();
  }, [panel]);
  const s = live ? analysis.last : null;
  const e = s?.event;
  const fresh = p.online ? tickSpread(state.mt5, Date.now()) : null;
  const useQuote = auto && fresh != null;
  const model = useQuote ? { ...costs, spread: fresh } : costs;
  const mid = live && state.reference && now - state.reference.ts < 5000 ? state.reference.price + offset : null;
  const tape = live && p.tape && now - p.tape.recent[0]!.ts < 5000 && !p.tape.partial ? p.tape : null;
  const spot = tape ? tape.buys - tape.sells : null;
  const w = state.flow.windows["1m"];
  const perp = p.online && flowFresh(state) && w.ready ? w.deltaBtc : null;
  const move = tape?.move;
  const mismatch = spot != null && move != null && spot * move < 0;
  const split = spot != null && perp != null && spot * perp < 0;
  const caution = absorption(tape, reads.M1.atr ?? 0);
  const title = !live
    ? "Spot offline"
    : !s
      ? "Waiting for consecutive candles"
      : e
        ? (e.kind === "Failure" ? "Failed break" : e.kind === "Sweep" ? "Sweep" : e.kind) +
          " " +
          (e.dir > 0 ? "↑" : "↓") +
          " " +
          fmtPrice(e.level + offset)
        : "Inside the 20-bar range";
  const detail = s
    ? "Next edges " +
      fmtNum(read.rangeLow, 0) +
      " – " +
      fmtNum(read.rangeHigh, 0) +
      "  ·  " +
      fmtNum(s.volume, 2) +
      "× volume"
    : "60 closed bars needed";
  const flow =
    spot == null || move == null
      ? "Waiting for a complete minute"
      : mismatch
        ? spot > 0
          ? "Buyers led, price fell"
          : "Sellers led, price rose"
        : split
          ? "Spot and futures disagree"
          : spot * move > 0
            ? spot > 0
              ? "Buyers led, price rose"
              : "Sellers led, price fell"
            : "Little net progress";
  const walls = [true, false].map((b) => nearby(p.book, p.books, p.history, now, b));
  const h4 = live ? fourHours(p.hourly, now) : null;
  const create = (dir: Direction, ref = anchor) => {
    if (!s || mid == null) return;
    const edge =
      ref === "Pullback"
        ? dir === 1
          ? (read.support ?? read.rangeLow)
          : (read.resistance ?? read.rangeHigh)
        : dir === 1
          ? read.rangeHigh
          : read.rangeLow;
    const price = ref === "Midpoint" ? mid : edge;
    if (price != null) setPlan(scenario(price, s.unit, dir, model));
  };
  const calc = plan ? scenario(plan.price, plan.unit, plan.dir, model) : null;
  const wall = plan ? walls[plan.dir === 1 ? 1 : 0] : null;
  const ahead =
    plan && live
      ? [
          { name: "Pivot", price: plan.dir === 1 ? read.resistance : read.support },
          { name: "Depth", price: wall ? wall.price + offset : null },
          { name: "Range edge", price: plan.dir === 1 ? read.rangeHigh : read.rangeLow },
        ]
          .filter(
            (x) =>
              x.price != null && (x.price - plan.price) * plan.dir > 0 && (plan.target - x.price) * plan.dir > 0,
          )
          .sort((a, b) => (a.price! - b.price!) * plan.dir)[0]
      : null;
  const quote = useQuote ? "MT5 spread" : fresh == null ? (p.online ? brokerView(state.mt5, Date.now()).label : "Hub offline") + " · simulated spread" : "Simulated spread";
  const liq =
    p.online && (sourceLive(state, "binance_liq") || sourceLive(state, "bybit_liq")) ? state.liquidations : null;
  return (
    <section className="decision" aria-label="Market analysis">
      <div className="decision-row">
        <button className="decision-read" onClick={() => show("Confirmations")}>
          <strong>
            <ScanLine size={17} />
            {TF_LABEL[tf]} · {title}
          </strong>
          <small>{detail}</small>
        </button>
        <button className="decision-read" onClick={() => show("Confirmations")}>
          <strong className={mismatch || split ? "lab-warn" : ""}>
            {flow}
            <ChevronRight size={14} />
          </strong>
          <small>
            60s · Spot <b className={sign(spot ?? 0)}>{fmtSigned(spot)}</b> · Perp{" "}
            <b className={sign(perp ?? 0)}>{fmtSigned(perp)}</b> BTC
          </small>
        </button>
        <div className="tf-stack">
          {frames.map((t) => {
            const tr = live ? reads[t].trend : null;
            return (
              <button key={t} onClick={() => choose(t)} title={tr ? tr + " trend" : "Unavailable"}>
                {TF_LABEL[t]}
                <b className={tr === "up" ? "buy" : tr === "down" ? "sell" : ""}>
                  {tr === "up" ? "↗" : tr === "down" ? "↘" : tr ? "→" : "–"}
                </b>
              </button>
            );
          })}
        </div>
        <div className="lab-buttons">
          <button onClick={() => show("Confirmations")}>
            <ScanLine />
            Confirmations
          </button>
          <button
            aria-pressed={planning}
            onClick={() => {
              toggle(!planning);
              setPlan(null);
            }}
          >
            <ChartNoAxesCombined />
            Plan
          </button>
          <button onClick={() => show("Test lab")}>
            <FlaskConical />
            Test lab
          </button>
        </div>
      </div>
      {planning && (
        <div className="plan-row">
          <div className="lab-buttons">
            {(["Long", "Short"] as const).map((name, i) => (
              <button
                key={name}
                disabled={mid == null || !s}
                aria-pressed={plan?.dir === (i ? -1 : 1)}
                onClick={() => create(i ? -1 : 1)}
              >
                {name}
              </button>
            ))}
            {["Midpoint", "Range edge", "Pullback"].map((name) => (
              <button
                key={name}
                aria-pressed={anchor === name}
                onClick={() => {
                  setAnchor(name);
                  if (plan) create(plan.dir, name);
                }}
              >
                {name}
              </button>
            ))}
            {plan && (
              <button disabled={!s || mid == null} onClick={() => create(plan.dir)}>
                Recenter
              </button>
            )}
          </div>
          <button className="cost-link" onClick={() => show("Costs")}>
            {quote} {fmtUsd(model.spread)} · Edit costs
          </button>
          {calc ? (
            <div className="risk-strip">
              <span>
                Fixed entry <b>{fmtPrice(calc.price)}</b>
              </span>
              <span>
                Invalidation <b className="sell">{fmtPrice(calc.stop)}</b>
              </span>
              <span>
                Target <b className="buy">{fmtPrice(calc.target)}</b>
              </span>
              <span>Risk {fmtUsd(calc.risk)}</span>
              <span>Net reward {fmtUsd(calc.reward)}</span>
              <b className={calc.ratio < 1 ? "lab-warn" : "buy"}>{fmtNum(calc.ratio)} R</b>
              <span className="lab-warn">
                {!live
                  ? "Offline · frozen scenario"
                  : calc.reward <= 0
                    ? "Costs exceed the modeled gain"
                    : ahead
                      ? ahead.name + " at " + fmtPrice(ahead.price) + " before target"
                      : calc.ratio < 1
                        ? "Reward below risk"
                        : "Hypothetical · per BTC"}
              </span>
            </div>
          ) : (
            <small>
              {!s || mid == null
                ? "Waiting for live price and closed bars"
                : "Choose a side to freeze a hypothetical chart scenario. No orders."}
            </small>
          )}
        </div>
      )}
      {panel && (
        <dialog className="lab-dialog" ref={dialog} onClose={() => show(null)} aria-label={panel}>
          <header>
            <h2>{panel}</h2>
            <span>BTC / USD · {panel === "Confirmations" ? TF_LABEL[tf] : "Simulation"}</span>
            <button aria-label="Close" onClick={() => dialog.current?.close()}>
              <X size={19} />
            </button>
          </header>
          <div className="lab-body">
            {panel === "Confirmations" ? (
              <>
                <h3>{title}</h3>
                {s ? (
                  <p>
                    {e
                      ? e.kind === "Breakout"
                        ? "Price closed outside the previous range."
                        : e.kind === "Sweep"
                          ? "Price crossed an edge but closed back inside."
                          : e.kind === "Failure"
                            ? "A breakout lost its level within three closes."
                            : "Price revisited a broken level and closed beyond it."
                      : "A close above " +
                        fmtPrice(read.rangeHigh) +
                        " or below " +
                        fmtPrice(read.rangeLow) +
                        " would leave the current range."}{" "}
                    Last close {fmtPrice(s.close + offset)} at {eventTime((read.closeTime ?? 0) * 1000)}.{" "}
                    {fmtNum(s.volume)}× normal volume.
                  </p>
                ) : (
                  <p>{detail}</p>
                )}
                <div className="lab-grid">
                  <article>
                    <small>Last 3 bars · {TF_LABEL[tf]}</small>
                    <b>{s ? fmtSigned(s.move) + " ranges · " + s.momentum : "—"}</b>
                    {s?.exhaustion
                      ? "Possible exhaustion · long " + s.exhaustion + " wick on high volume."
                      : s && analysis.faded
                        ? "Volume fell versus the prior 3 bars."
                        : s
                          ? "Volume held or increased."
                          : "No comparison."}
                  </article>
                  <article>
                    <small>Last closed 4H · UTC</small>
                    <b>{h4 ? fmtUsdSigned(h4.move) : "—"}</b>
                    {h4
                      ? fmtPrice(h4.low + offset) + " – " + fmtPrice(h4.high + offset)
                      : "Waiting for four hourly closes"}
                  </article>
                  <article>
                    <small>New York clock · {ny.format(now)}</small>
                    <b>09:30 → 10:00 ET</b>Time references only. Check closures and upcoming news.
                  </article>
                </div>
                <h3>
                  {flow}
                  {move != null ? " · " + fmtUsdSigned(move) : ""}
                </h3>
                <p>
                  {caution ??
                    (mismatch
                      ? "Aggressive trades and price moved in opposite directions. A single minute cannot establish why."
                      : "Delta is aggressive buys minus aggressive sells in BTC.")}{" "}
                  {split ? "Spot and perpetual deltas have opposite signs." : ""}
                </p>
                <PressureChart online={p.online} overlay={p.overlay} />
                <h3>Resting orders within $100 · {p.books.length} venues</h3>
                <div className="lab-grid">
                  {walls.map((a, i) => (
                    <article key={i}>
                      <small>Largest {i ? "ask" : "bid"} group</small>
                      <b className={i ? "sell" : "buy"}>
                        {a ? fmtNum(a.qty) + " BTC at " + fmtPrice(a.price + offset) : "—"}
                      </b>
                      {a?.change} {a?.loss}
                    </article>
                  ))}
                  <article>
                    <small>Observed liquidations · 5m</small>
                    <b>{liq ? fmtUsdCompact(liq.longUsd5m) + " long" : "—"}</b>
                    {liq ? fmtUsdCompact(liq.shortUsd5m) + " short · partial feeds" : "Waiting for a live source"}
                  </article>
                </div>
                <p>
                  Wall comparisons require continuous heatmap samples with matching venues. Orders can move, fill
                  or disappear. Converted prices can change bins. These are separate from forced trades.
                </p>
                <details>
                  <summary>Chart key &amp; calculations</summary>
                  <p>
                    B breakout · F failed break · S sweep · R retest · E potential exhaustion. Hover a letter for
                    its price. Nearby labels are thinned. A retest comes within 0.15 ranges in the next three
                    candles. Exhaustion requires a wick at least half the bar, an extended move and 1.5× average
                    volume. A range unit averages 14 true ranges. Momentum compares the last two three-bar moves,
                    with a 25% tolerance. Arrows compare closed prices and EMA 20/50. Absorption requires ≥70%
                    one-sided volume with progress ≤10% of one-minute ATR. These are descriptive rules only.
                  </p>
                </details>
              </>
            ) : (
              <>
                <div className="cost-strip">
                  {(["spread", "slip", "fee"] as const).map((k) => {
                    const label =
                      k === "spread" ? "Spread $" : k === "slip" ? "Slippage $ / side" : "Fee bps / side";
                    const update = (d: number) => {
                      if (k === "spread") follow(false);
                      adjust({
                        ...costs,
                        [k]: Math.max(0, Math.round((model[k] + d * (k === "fee" ? 0.5 : 1)) * 100) / 100),
                      });
                    };
                    return (
                      <div key={k}>
                        <small>{label}</small>
                        <div>
                          <button aria-label={"Reduce " + label} onClick={() => update(-1)}>
                            −
                          </button>
                          <b>{fmtNum(model[k])}</b>
                          <button aria-label={"Increase " + label} onClick={() => update(1)}>
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  <button
                    onClick={() => {
                      follow(true);
                      adjust(example);
                    }}
                  >
                    Reset
                  </button>
                </div>
                <p className="lab-warn">
                  {quote} · {useQuote ? "Current spread applied to all cases." : "Illustrative costs."} No
                  historical broker quotes. All figures per BTC.
                </p>
                {panel === "Test lab" ? (
                  <TestLab costs={model} />
                ) : (
                  <p>
                    Fixed entry uses the chart midpoint, the 20-bar edge in the selected direction, or a pullback
                    to the opposite pivot with range fallback. Invalidation is one average true range away and the
                    target is 1.5 ranges away. Net reward deducts spread once, slippage twice and fees on both
                    legs. R equals risk including costs. The model excludes financing, leverage and partial fills.
                    Price references follow the chart offset.
                  </p>
                )}
              </>
            )}
          </div>
        </dialog>
      )}
    </section>
  );
}
