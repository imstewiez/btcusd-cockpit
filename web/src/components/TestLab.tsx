import { useMemo, useState } from "react";
import {
  metrics,
  replay,
  scenario,
  type ResearchData,
  type Costs,
  type Event,
  type Pattern,
} from "../../../shared/research";
import { fmtNum, fmtSigned, fmtPrice } from "../lib/format";
import { eventTime } from "../lib/terminal";
import { useReport } from "./PressureChart";
import { newYorkTest } from "../../../shared/research";

const pct = (v: number | null) => (v == null ? "—" : fmtNum(100 * v, 1) + "%");
const views = ["Replay", "Forward", "Walls", "New York"] as const;
const types = ["All", "Breakout", "Sweep", "Failure", "Retest"] as const;
function Equity({ values }: { values: number[] }) {
  const high = Math.max(...values),
    low = Math.min(...values);
  const y = (v: number) => 10 + ((high - v) * 106) / Math.max(0.001, high - low);
  const d = values.map((v, i) => [(i * 740) / (values.length - 1), y(v)].join(",")).join(" ");
  const col = values.at(-1)! >= 0 ? "#29e7c2" : "#ff6587";
  return (
    <div className="lab-curve">
      <small>Cumulative net R · {values.length - 1} closed cases</small>
      <svg viewBox="0 0 740 126" preserveAspectRatio="none" role="img" aria-label="Cumulative net R over time">
        <path d={"M0 " + y(0) + "H740"} stroke="#567491" strokeDasharray="4 3" />
        <polygon fill={col + "19"} points={"0," + y(0) + " " + d + " 740," + y(0)} />
        <polyline strokeWidth="2" fill="none" stroke={col} points={d} />
      </svg>
      <small>
        Low {fmtSigned(low)} R · High {fmtSigned(high)} R · Latest {fmtSigned(values.at(-1))} R
      </small>
    </div>
  );
}

function Walls({ data }: { data: ResearchData }) {
  return (
    <>
      <p className="wall-log">
        All venues combined · {data.wallCount} minute samples{" "}
        {data.wallStart ? "since " + eventTime(data.wallStart) : ""} · up to 7 days
      </p>
      <div className="lab-grid">
        {["Both", "Bids", "Asks"].map((side, i) => {
          const touches = data.walls.filter((t) => !i || t.bid === (i === 1));
          const held = touches.filter((t) => t.held).length;
          return (
            <article key={side}>
              {side}
              <b>{pct(touches.length ? held / touches.length : null)} held</b>
              {held} of {touches.length} touches
            </article>
          );
        })}
      </div>
      <p>
        Each minute selects the largest sampled group per side within $100 of the next Coinbase minute open. A
        touch counts as held when the fifth minute closes back on the original side. Missing candles are skipped.
        Same level cooldown is five minutes. Groups can disappear before a touch. This measures price behavior
        only.
      </p>
      {data.walls
        .slice(-8)
        .reverse()
        .map((t) => (
          <div key={t.ts + ":" + t.bid} className="lab-log">
            <span>{eventTime(t.ts)}</span>
            <b className={t.bid ? "buy" : "sell"}>{t.bid ? "Bid" : "Ask"}</b>
            <span>{fmtNum(t.level, 0)}</span>
            <span>{fmtNum(t.qty)} BTC</span>
            <b>{t.held ? "Held" : "Lost"}</b>
          </div>
        ))}
    </>
  );
}

function NewYork({ data }: { data: ResearchData }) {
  const days = useMemo(() => newYorkTest(data.bars), [data]);
  const directional = days.filter((d) => d.first !== 0);
  const same = directional.filter((d) => d.first * d.after > 0).length;
  return (
    <>
      <h3>Did the 10:00 ET move continue?</h3>
      <p>
        Compare the first five minutes from 10:00 with the next 25 minutes. Coinbase USD, weekdays including
        holidays. Only complete 09:30–10:30 windows count. This timing study ignores costs.
      </p>
      <div className="lab-grid">
        <article>
          Same direction<b>{pct(directional.length ? same / directional.length : null)}</b>
          {same} of {directional.length} directional starts
        </article>
        <article>
          Opposite direction<b>{directional.filter((d) => d.first * d.after < 0).length}</b>days
        </article>
        <article>
          Flat start or finish<b>{days.filter((d) => d.first * d.after === 0).length}</b>days
        </article>
      </div>
      <p>Small sample · Each column shows the change in dollars during that interval. Times in New York.</p>
      <div className="ny-log">
        <span>Day</span>
        <span>09:30</span>
        <span>10:00</span>
        <span>10:05</span>
        <span>Result</span>
      </div>
      {days
        .slice()
        .reverse()
        .map((d) => (
          <div className="ny-log" key={d.ts}>
            <span>{eventTime(d.ts).split(",")[0]}</span>
            {[d.prior, d.first, d.after].map((v, i) => (
              <b key={i} className={v > 0 ? "buy" : v < 0 ? "sell" : ""}>
                {fmtSigned(v)}
              </b>
            ))}
            <span>{d.first * d.after > 0 ? "Same" : d.first * d.after < 0 ? "Opposite" : "Flat"}</span>
          </div>
        ))}
    </>
  );
}

export function TestLab({ costs }: { costs: Costs }) {
  const data = useReport<ResearchData>("/api/research", 30000);
  const [view, setView] = useState<(typeof views)[number]>("Replay");
  const [type, select] = useState<"All" | Pattern>("All");
  const [aligned, trend] = useState(false);
  const [loud, vol] = useState(false);
  const [confirm, compare] = useState("All flow");
  const filter = useMemo(
    () => (e: Event) =>
      (type === "All" || type === e.kind) && (!aligned || e.aligned) && (!loud || e.volume >= 1.5),
    [type, aligned, loud],
  );
  const run = useMemo(() => replay(data?.bars ?? [], filter), [data, filter]);
  const forward = view === "Forward";
  const list = useMemo(
    () =>
      forward
        ? (data?.forward.filter((o) => {
            if (!filter(o.event)) return false;
            const a = o.pressure;
            if (confirm === "All flow") return true;
            if (a?.spot == null) return false;
            if (confirm === "Price opposed spot") return a.move != null && a.spot * a.move < 0;
            return (
              a.perp != null &&
              (confirm === "Spot vs perp split"
                ? a.spot * a.perp < 0
                : a.spot * o.event.dir > 0 && a.perp * o.event.dir > 0)
            );
          }) ?? [])
        : run.observations,
    [data, run, filter, forward, confirm],
  );
  const m = useMemo(() => metrics(list, costs), [list, costs.spread, costs.fee, costs.slip]);
  if (!data) return <p>Waiting for the local test journal…</p>;
  const pending = list.find((o) => o.outcome === "Open");
  const plan = pending && scenario(pending.entry, pending.event.unit, pending.event.dir, costs);
  const last = data.bars.at(-1);
  return (
    <>
      <div className="lab-buttons lab-nav">
        {views.map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
            {v}
          </button>
        ))}
        <small>As of {eventTime(data.now)}</small>
      </div>
      {view === "New York" ? (
        <NewYork data={data} />
      ) : view === "Walls" ? (
        <Walls data={data} />
      ) : (
        <>
          <div className="lab-buttons">
            {types.map((t) => (
              <button key={t} aria-pressed={type === t} onClick={() => select(t)}>
                {t}
              </button>
            ))}
            <button aria-pressed={aligned} onClick={() => trend(!aligned)}>
              EMA aligned
            </button>
            <button aria-pressed={loud} onClick={() => vol(!loud)}>
              Volume ≥ 1.5×
            </button>
          </div>
          {forward ? (
            <>
              <div className="lab-buttons">
                {["All flow", "Both support direction", "Spot vs perp split", "Price opposed spot"].map((v) => (
                  <button key={v} aria-pressed={confirm === v} onClick={() => compare(v)}>
                    {v}
                  </button>
                ))}
              </div>
              <p>
                60s pressure at entry · Missing inputs excluded from flow filters. Monitoring since{" "}
                {data.started ? eventTime(data.started) : "—"} ·{" "}
                {data.lastWatch && Date.now() - data.lastWatch < 40000 ? "Active at last refresh" : "Paused"} ·{" "}
                {list.filter((o) => o.outcome === "Gap").length} interrupted · Last 30 days
              </p>
              {plan && pending && (
                <p>
                  Open {pending.event.kind} · {eventTime(pending.opened)} · Entry {fmtPrice(pending.entry)} ·
                  Invalidation {fmtPrice(plan.stop)} · Target {fmtPrice(plan.target)}
                </p>
              )}
            </>
          ) : (
            <p>
              Coinbase 5m · {fmtNum(data.bars.length, 0)} of 8,640 possible bars in 30 days{" "}
              {last ? "through " + eventTime((last.time + 300) * 1000) : ""} · {run.skipped} incomplete setups
            </p>
          )}
          {m.n > 0 && m.n < 30 && <p className="lab-warn">Small sample · fewer than 30 closed cases.</p>}
          {m.n ? (
            <>
              <div className="lab-grid">
                {[
                  ["Net wins", pct(m.winRate) + " · " + m.wins + "/" + m.n],
                  ["Mean net result", fmtSigned(m.average) + " R"],
                  ["Max drawdown", fmtNum(m.drawdown) + " R"],
                  ["Before costs", fmtSigned(m.gross) + " R"],
                  ["After costs", fmtSigned(m.equity) + " R"],
                  ["Avg win / avg loss", m.payoff == null ? "—" : fmtNum(m.payoff) + "×"],
                ].map(([k, v]) => (
                  <article key={k}>
                    {k}
                    <b>{v}</b>
                  </article>
                ))}
              </div>
              <Equity values={m.points} />
            </>
          ) : (
            <p className="lab-warn">
              No completed observations match.{" "}
              {forward ? "Forward testing starts with fresh setups while Nexus runs." : ""}
            </p>
          )}
          {!forward && run.breaks > 0 && (
            <p>
              {run.failures} of {run.breaks} matching breakout closes returned through the level within three bars
              ({pct(run.failures / run.breaks)}). This count includes overlapping events.
            </p>
          )}
          <details>
            <summary>Test rules and limitations</summary>
            <p>
              One non-overlapping case at a time. Breakouts and retests follow the break. Sweeps and failures point
              back through the edge. EMA alignment uses the direction of close, EMA 20 and EMA 50 seeded on 60
              contiguous bars. Volume compares with the prior 20.
            </p>
            <p>
              {forward
                ? "First fresh spot midpoint within one minute after a confirmed close. Checks roughly once per second can miss touches. Restarts and gaps over 15s void open cases. Filters subset recorded cases."
                : "Next five-minute open after detection. Stop counts first on ambiguous candles. A gap through it uses the worse open. Filters rerun the replay. Incomplete 60-bar histories are ignored."}{" "}
              Stop distance averages 14 true ranges. Target is 1.5 distances. Timeout after one hour. R is the
              planned loss including costs. Costs reprice all cases. Hypothetical results exclude financing and
              market impact. No forecast.
            </p>
          </details>
          {m.n > 0 && <h3>Latest outcomes · USD</h3>}
          {m.results
            .slice(-6)
            .reverse()
            .map(({ o, r }) => (
              <div className="lab-log" key={o.opened}>
                <span>{eventTime(o.opened)}</span>
                <b>
                  {o.event.kind} {o.event.dir > 0 ? "↑" : "↓"}
                </b>
                <span>
                  {fmtPrice(o.entry)} → {fmtPrice(o.exit)}
                </span>
                <span>{o.outcome}</span>
                <b className={r > 0 ? "buy" : "sell"}>{fmtSigned(r)} R</b>
              </div>
            ))}
        </>
      )}
    </>
  );
}
