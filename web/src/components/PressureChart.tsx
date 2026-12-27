import { useEffect, useState } from "react";
import { mergeSteps, type Pressure, type Slice } from "../../../shared/pressure";
import { fmtNum, fmtSigned, fmtPrice } from "../lib/format";

export function useReport<T>(url: string, ms: number, enabled = true) {
  const [data, set] = useState<T | null>(null);
  useEffect(() => {
    if (!enabled) {
      set(null);
      return;
    }
    let timer: number;
    const controller = new AbortController();
    async function read() {
      try {
        const res = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (!res.ok) throw Error();
        const value = await res.json();
        if (!controller.signal.aborted) set(value);
      } catch {
        if (!controller.signal.aborted) set(null);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, ms);
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, ms, enabled]);
  return data;
}

const clock = (t: number) => new Date(t).toISOString().slice(11, 19);
const color = (n: number) => (n < 0 ? "#ff5584" : "#24dfc1");

function Curve({ rows, field }: { rows: (Slice | null)[]; field: "spot" | "perp" }) {
  let sum = 0;
  const points = rows.map((s) => {
    if (s?.[field] == null) {
      sum = 0;
      return null;
    }
    return (sum += s[field]!);
  });
  const peak = Math.max(0.001, ...points.map((a) => Math.abs(a ?? 0)));
  const y = (n: number) => 25 - (22 * n) / peak;
  return (
    <svg viewBox="0 0 640 50" preserveAspectRatio="none">
      <path d="M0 25H640" stroke="#30455b" strokeDasharray="3 4" />
      {points.map((a, i) => {
        if (a == null) return null;
        const prev = points[i - 1] ?? 0,
          step = 640 / rows.length;
        return (
          <line
            key={i}
            x1={step * i}
            x2={step * (i + 1)}
            y1={y(prev)}
            y2={y(a)}
            stroke={field === "spot" ? "#48dfff" : "#b9a2ff"}
            strokeWidth={2}
          />
        );
      })}
    </svg>
  );
}
export function PressureChart({ online, overlay }: { online: boolean; overlay?: Pressure | null }) {
  const recent = useReport<Pressure>("/api/pressure", 4000, overlay === undefined);
  const data = overlay ?? recent;
  const [n, set] = useState(1);
  const [index, focus] = useState<number | null>(null);
  if (!data || !online || Date.now() - data.now > 12000) return <p>Waiting for recent execution data…</p>;
  const rows = mergeSteps(data.steps, n).slice(-60);
  const valid = rows.filter((x): x is Slice => !!x);
  if (!valid.length)
    return (
      <p>
        Waiting for complete trade intervals… <button onClick={() => set(1)}>Show 5s</button>
      </p>
    );
  const i = index == null ? rows.lastIndexOf(valid.at(-1)!) : Math.min(index, rows.length - 1);
  const current = rows[i];
  const high = Math.max(...valid.map((s) => s.high)),
    low = Math.min(...valid.map((s) => s.low));
  const y = (v: number) => 6 + (100 * (high - v)) / Math.max(high - low, 0.01);
  const step = 640 / rows.length;
  const count = new Map<number, number>();
  for (const s of data.steps)
    if (s) {
      const price = Math.floor(s.close / 5) * 5;
      count.set(price, (count.get(price) ?? 0) + 1);
    }
  const total = data.steps.filter(Boolean).length;
  const dwell = [...count].sort((a, b) => b[1] - a[1])[0]!;
  const top = data.profile
    .slice()
    .sort((a, b) => b.buy + b.sell - a.buy - a.sell)
    .slice(0, 6);
  const maxVol = (top[0]?.buy ?? 0) + (top[0]?.sell ?? 0);
  return (
    <>
      <div className="lab-buttons">
        <b>Executed flow</b>
        {[1, 6].map((k) => (
          <button
            key={k}
            aria-pressed={n === k}
            onClick={() => {
              set(k);
              focus(null);
            }}
          >
            {5 * k}s
          </button>
        ))}
        <small>
          {valid.length}/{rows.length} intervals · {data.source ?? "Perp offline"}
        </small>
      </div>
      <div className="flow-chart">
        <div className="flow-caption">
          {current ? (
            <>
              <b>{clock(current.ts)} UTC</b> · Close {fmtPrice(current.close)} · Spot Δ{" "}
              {fmtSigned(current.spot, 3)} · Perp Δ {fmtSigned(current.perp, 3)} BTC · {current.large} spot fills ≥
              $100k
            </>
          ) : (
            "Missing interval"
          )}
        </div>
        <div
          className="flow-plot"
          onPointerLeave={() => focus(null)}
          onPointerMove={(event) => {
            const r = event.currentTarget.getBoundingClientRect();
            focus(Math.max(0, Math.floor(((event.clientX - r.left) * rows.length) / r.width)));
          }}
        >
          <div>
            <small>Coinbase USD</small>
            <svg viewBox="0 0 640 112" preserveAspectRatio="none">
              {rows.map((r, j) => {
                if (!r) return null;
                const x = step * (j + 0.5),
                  c = color(r.close - r.open);
                return (
                  <g key={j} stroke={c}>
                    <title>{clock(r.ts) + " · " + fmtPrice(r.close)}</title>
                    <line x1={x} x2={x} y1={y(r.high)} y2={y(r.low)} />
                    <line x1={x} x2={x} strokeWidth={step * 0.57} y1={y(r.open)} y2={y(r.close) + 0.5} />
                    {(r.close - r.open) * r.spot < 0 && (
                      <circle cx={x} cy={y(r.high) - 4} r={2.6} stroke="none" fill="#ffbf64" />
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
          <div>
            <small>Spot CVD</small>
            <Curve rows={rows} field="spot" />
          </div>
          <div>
            <small>Perp CVD</small>
            <Curve rows={rows} field="perp" />
          </div>
          <i style={{ left: ((i + 0.5) * 100) / rows.length + "%" }} />
        </div>
        <div className="flow-caption">
          {clock(valid[0]!.ts)} → {clock(valid.at(-1)!.ts + n * 5000)} UTC · <span className="lab-warn">●</span>{" "}
          Spot delta opposed price · Hover to inspect
        </div>
      </div>
      <p>
        Each line adds up aggressive buys minus sells in BTC. Scales are independent and restart after gaps.
        Coinbase uses trade time. Perpetuals use local arrival time. Bars group completed 5s intervals.
      </p>
      <h3>Where trading concentrated · last 15m</h3>
      <p>
        {total} of 180 five-second samples. Most closes in {fmtNum(dwell[0], 0)} – {fmtNum(dwell[0] + 5, 0)} USD (
        {dwell[1]} closes). This estimates time spent. The bars below rank traded BTC instead.
      </p>
      <div className="vol-profile">
        {top.map((t) => (
          <div key={t.price}>
            <span>{fmtNum(t.price, 0)}</span>
            <div>
              <i style={{ width: (100 * t.buy) / maxVol + "%" }} />
              <i style={{ width: (100 * t.sell) / maxVol + "%" }} />
            </div>
            <b>{fmtNum(t.buy + t.sell, 3)} BTC</b>
            <span className={t.buy > t.sell ? "buy" : "sell"}>{fmtSigned(t.buy - t.sell, 3)} Δ</span>
          </div>
        ))}
      </div>
      <small>
        Coinbase · $5 groups · <b className="buy">buyer</b> / <b className="sell">seller</b> initiated. Only
        covered intervals count.
      </small>
    </>
  );
}
