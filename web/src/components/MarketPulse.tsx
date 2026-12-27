import { useEffect, useState } from "react";
import { theoreticalLiquidationLevels } from "../../../shared/indicators";
import type {
  DashboardState,
  FlowWindow,
  LongShortRow,
  OiWindow,
  OptionsState,
} from "../../../shared/types";
import { fetchHistory } from "../lib/api";
import type { HistoryMetric, HistoryPoint } from "../lib/api";
import { sourceLive } from "../lib/fresh";
import { flowFresh } from "../lib/fresh";
import {
  fmtBtc,
  fmtBtcSigned,
  fmtCountdown,
  fmtNum,
  fmtPctSigned,
  fmtPrice,
  fmtUsd,
  fmtUsdCompact,
  fmtUsdSigned,
  fmtUtcTime,
  toneClass,
} from "../lib/format";
import { useNow } from "../hooks/useNow";
import { Sparkline } from "./Sparkline";

const FLOW_KEYS = ["1m", "5m", "15m"] as const;
const OI_KEYS = ["1m", "5m", "15m", "1h"] as const;
const VENUE_COLOR: Record<string, string> = {
  Binance: "#f5b93b",
  Bybit: "#4ea8ff",
  OKX: "#a78bfa",
};

/** Load a sampled history metric with a 60 s refresh; returns [] while loading/failing. */
function useHistory(metric: HistoryMetric, hours: number): { points: HistoryPoint[]; failed: boolean } {
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const pts = await fetchHistory(metric, hours);
      if (cancelled) return;
      if (pts) {
        setPoints(pts);
        setFailed(false);
      } else {
        setFailed(true);
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [metric, hours]);
  return { points, failed };
}

/* ------------------------------ Taker flow ------------------------------ */

function FlowItem({ k, w, active, maxAbs }: { k: string; w: FlowWindow; active: boolean; maxAbs: number }) {
  const showNumbers = active && (w.buyBtc > 0 || w.sellBtc > 0);
  const delta = showNumbers ? w.deltaUsd : 0;
  const widthPct = showNumbers && maxAbs > 0 ? (Math.abs(delta) / maxAbs) * 50 : 0;
  const title = showNumbers
    ? `${k} taker flow: buy ${fmtBtc(w.buyBtc)} BTC / sell ${fmtBtc(w.sellBtc)} BTC · delta ${fmtUsdSigned(w.deltaUsd, 0)} · coverage ${Math.floor(w.coverageSec)}s of ${w.windowSec}s`
    : active
      ? `${k}: no taker trades observed in this window yet`
      : `${k}: withheld (flow feed stale)`;
  return (
    <div className={`flow-item ${w.ready ? "" : "is-warming"} ${active ? "" : "is-stale"}`} title={title}>
      <div className="flow-line">
        <span className="flow-k">{k}</span>
        <div className="flow-track" aria-hidden="true">
          <span className="flow-center" />
          {showNumbers && widthPct > 0 && (
            <span
              className={`flow-bar ${delta >= 0 ? "up" : "down"}`}
              style={
                delta >= 0
                  ? { left: "50%", width: `${widthPct.toFixed(1)}%` }
                  : { right: "50%", width: `${widthPct.toFixed(1)}%` }
              }
            />
          )}
        </div>
        <span className={`flow-val ${showNumbers ? toneClass(w.deltaUsd) : "tone-neutral"}`}>
          {showNumbers ? fmtUsdCompact(w.deltaUsd, true) : "—"}
        </span>
      </div>
      <div className="flow-sub">
        {showNumbers ? (
          <>
            <span className={w.deltaPct !== null ? toneClass(w.deltaPct) : "tone-neutral"}>
              {w.deltaPct !== null ? fmtPctSigned(w.deltaPct, 1) : "flat"}
            </span>
            <span>
              buy {fmtBtc(w.buyBtc, 2)} / sell {fmtBtc(w.sellBtc, 2)}
            </span>
          </>
        ) : (
          <span>—</span>
        )}
        {active && !w.ready && (
          <span className="warm-tag">
            {Math.floor(w.coverageSec)}s/{w.windowSec}s
          </span>
        )}
      </div>
    </div>
  );
}

function FlowSection({ state }: { state: DashboardState }) {
  const flow = state.flow;
  const fresh = flowFresh(state);
  const active = fresh && flow.ts !== null;
  const windows = FLOW_KEYS.map((k) => flow.windows[k]);
  let maxAbs = 0;
  if (active) {
    for (const w of windows) {
      if (Number.isFinite(w.deltaUsd)) maxAbs = Math.max(maxAbs, Math.abs(w.deltaUsd));
    }
  }
  const since = flow.observedSince !== null ? fmtUtcTime(flow.observedSince) : null;
  const five = flow.windows["5m"];
  const net = five.deltaUsd;

  return (
    <section className={`panel pulse-section flow-section ${active ? "" : "panel-stale"}`} aria-label="Taker flow">
      <div className="pulse-head">
        <h3 className="pulse-title">TAKER FLOW</h3>
        <span
          className={`mini-badge ${active ? "" : "badge-stale"}`}
          title="Single active venue; a source switch or >5s trade gap resets windows and CVD."
        >
          {active ? flow.source : "—"}
        </span>
      </div>

      {!active && (
        <div className="stale-banner" role="status">
          {flow.ts === null ? "WAITING — no taker trades yet" : "STALE — flow withheld"}
        </div>
      )}

      <div className="flow-list">
        {FLOW_KEYS.map((k) => (
          <FlowItem key={k} k={k} w={flow.windows[k]} active={active} maxAbs={maxAbs} />
        ))}
      </div>
      {active && <p className="metric-read">
        {net === 0 ? "Aggressive buys and sells were balanced" :
          <>Market {net > 0 ? "buys exceeded sells" : "sells exceeded buys"} by <b className={toneClass(net)}>{fmtUsdCompact(Math.abs(net))}</b></>}
        {five.ready ? " over five minutes." : " over the last " + Math.floor(five.coverageSec) + " seconds (partial)."}
        {" "}CVD is the running difference since tracking began.
      </p>}

      <div
        className="pulse-foot"
        title={`Cumulative taker delta since continuous observation started${since ? ` at ${since}` : ""}. A feed gap >5 s or venue switch resets it.`}
      >
        <span className="k">CVD{since ? ` ${since.slice(0, 5)}` : ""}</span>
        <span className={`v ${active ? toneClass(flow.cvdUsd) : "tone-neutral"}`}>
          {active ? `${fmtBtcSigned(flow.cvdBtc, 3)} BTC` : "—"}
        </span>
        {active && <span className={`v-sub ${toneClass(flow.cvdUsd)}`}>{fmtUsdCompact(flow.cvdUsd, true)}</span>}
        <span className="spacer" />
        <span className="muted">{active ? `${fmtNum(flow.tradeCount, 0)} trades` : "—"}</span>
      </div>
    </section>
  );
}

/* ----------------------------- Open interest ----------------------------- */

function OiCell({ k, w }: { k: string; w: OiWindow }) {
  const ready = w.ready && w.deltaBtc !== null && w.deltaPct !== null;
  return (
    <div
      className={`oi-cell ${ready ? "" : "is-warming"}`}
      title={
        ready
          ? `${k} OI change: ${fmtBtcSigned(w.deltaBtc, 3)} BTC (${fmtPctSigned(w.deltaPct, 3)})`
          : k === "1h" && w.windowSec === 3600
            ? "No complete 1h comparison yet"
            : "No complete comparison yet"
      }
    >
      <span className="oi-k">{k}</span>
      <span className={`oi-v ${ready ? toneClass(w.deltaBtc) : "tone-neutral"}`}>
        {ready ? fmtBtcSigned(w.deltaBtc, 2) : "—"}
      </span>
      <span className={`oi-pct ${ready ? toneClass(w.deltaPct) : "tone-neutral"}`}>
        {ready ? fmtPctSigned(w.deltaPct, 2) : "—"}
      </span>
    </div>
  );
}

function OiSection({ state }: { state: DashboardState }) {
  const agg = state.oiAggregate;
  const { points, failed } = useHistory("oi_total", 24);
  const total = agg.complete ? agg.totalBtc : null;

  return (
    <section className={`panel pulse-section oi-section ${agg.complete ? "" : "panel-stale"}`} aria-label="Aggregate open interest">
      <div className="pulse-head">
        <h3 className="pulse-title">OPEN INTEREST</h3>
        <span
          className={`mini-badge ${agg.complete ? "" : "badge-stale"}`}
          title="Binance + Bybit + OKX perpetual open interest. Totals are withheld unless all three venues are fresh."
        >
          {agg.complete ? "3 VENUES" : "INCOMPLETE"}
        </span>
      </div>

      <div className="stat-line">
        <span className="stat-big">
          {total !== null ? fmtBtc(total, 0) : "—"}
          {total !== null && <span className="unit"> BTC</span>}
        </span>
        <span className="stat-sub">
          {agg.totalUsd !== null ? fmtUsdCompact(agg.totalUsd) : total === null ? "total withheld" : "USD n/a"}
        </span>
      </div>

      {agg.complete && total !== null && total > 0 && (
        <div className="venue-bar" title="Share of aggregate open interest by venue (BTC)">
          {agg.venues.map((v) =>
            v.openInterestBtc !== null && v.openInterestBtc > 0 ? (
              <span
                key={v.venue}
                style={{ width: `${((v.openInterestBtc / total) * 100).toFixed(2)}%`, background: VENUE_COLOR[v.venue] }}
              />
            ) : null,
          )}
        </div>
      )}

      <div className="venue-list">
        {agg.venues.map((v) => {
          const live = v.fresh && v.openInterestBtc !== null;
          return (
            <div
              className={`venue-row ${live ? "" : "is-stale"}`}
              key={v.venue}
              title={`${v.venue} perpetual open interest${live ? "" : " — stale/withheld"}`}
            >
              <span className="venue-dot" style={{ background: VENUE_COLOR[v.venue] }} />
              <span className="venue-name">{v.venue}</span>
              <span className="venue-val">{live && v.openInterestBtc !== null ? `${fmtBtc(v.openInterestBtc, 0)} BTC` : "—"}</span>
              <span className="venue-usd">{live && v.openInterestUsd !== null ? fmtUsdCompact(v.openInterestUsd) : ""}</span>
            </div>
          );
        })}
      </div>

      <div className="spark-wrap" title="Aggregate open interest, last 24h (complete snapshots only)">
        <Sparkline
          points={points}
          color="#4ea8ff"
          height={28}
          emptyLabel={failed ? "history unavailable" : "24h history building"}
        />
      </div>

      <div className="oi-grid">
        {OI_KEYS.map((k) => (
          <OiCell key={k} k={k} w={agg.windows[k]} />
        ))}
      </div>
    </section>
  );
}

/* --------------------------- Long / short ratios -------------------------- */

function RatioItem({ row }: { row: LongShortRow }) {
  const isTaker = row.key === "binance_taker";
  const primaryLabel = isTaker ? "Buy" : "Long";
  const secondaryLabel = isTaker ? "Sell" : "Short";
  const fresh =
    row.fresh && row.longPct !== null && row.shortPct !== null && row.ratio !== null;
  const pts = row.series.map((v, i) => ({ ts: i, value: v }));

  return (
    <div
      className={`ratio-item ${fresh ? "" : "is-stale"}`}
      title={
        fresh
          ? `${row.venue} ${row.label} (5m): ${primaryLabel} ${row.longPct?.toFixed(1)}% / ${secondaryLabel} ${row.shortPct?.toFixed(1)}% · ratio ${row.ratio?.toFixed(2)}`
          : `${row.venue} ${row.label}: no fresh observation`
      }
    >
      <div className="ratio-top">
        <span className="ratio-name">
          {row.venue} · {row.label}
        </span>
        <span className={`ratio-val ${fresh ? toneClass((row.ratio ?? 1) - 1, 0.05) : "tone-neutral"}`}>
          {fresh && row.ratio !== null ? row.ratio.toFixed(2) : "—"}
        </span>
      </div>
      {fresh && row.longPct !== null && row.shortPct !== null ? (
        <>
          <div className="split-bar ratio-bar">
            <div className="ratio-long" style={{ width: `${row.longPct.toFixed(1)}%` }} />
            <div className="ratio-short" style={{ width: `${row.shortPct.toFixed(1)}%` }} />
          </div>
          <div className="ratio-meta">
            <span className="tone-up">
              {primaryLabel} {row.longPct.toFixed(1)}%
            </span>
            <span className="tone-down">
              {secondaryLabel} {row.shortPct.toFixed(1)}%
            </span>
            <span className="ratio-spark">
              <Sparkline points={pts} color="#4ea8ff" height={16} emptyLabel="" />
            </span>
          </div>
        </>
      ) : (
        <div className="ratio-meta">
          <span className="muted">—</span>
        </div>
      )}
    </div>
  );
}

function LongShortSection({ state }: { state: DashboardState }) {
  const rows = state.longShort.rows;
  const anyFresh = rows.some((r) => r.fresh);
  return (
    <section className={`panel pulse-section ls-section ${anyFresh ? "" : "panel-stale"}`} aria-label="Long and short ratios">
      <div className="pulse-head">
        <h3 className="pulse-title">LONG / SHORT</h3>
        <span
          className={`mini-badge ${anyFresh ? "" : "badge-stale"}`}
          title="Binance account/position long-short ratios and taker buy/sell ratio; Bybit account ratio. 5m bars, each 30s."
        >
          5M BARS
        </span>
      </div>
      {!anyFresh && (
        <div className="stale-banner" role="status">
          STALE — ratio feeds unavailable
        </div>
      )}
      <div className="ratio-list">
        {rows.map((row) => (
          <RatioItem key={row.key} row={row} />
        ))}
      </div>
    </section>
  );
}

/* ------------------------------- Funding -------------------------------- */

function FundingSection({ state }: { state: DashboardState }) {
  const now = useNow(1000);
  const { points, failed } = useHistory("funding", 24);
  const latest = points.at(-1);
  const first = points[0];
  const fo = state.fundingOverview;
  const mean = fo.complete ? fo.meanPct : null;

  return (
    <section className={`panel pulse-section fd-section ${fo.complete ? "" : "panel-stale"}`} aria-label="Perpetual funding by venue">
      <div className="pulse-head">
        <h3 className="pulse-title">FUNDING</h3>
        <span
          className={`mini-badge ${fo.complete ? "" : "badge-stale"}`}
          title="Perpetual funding rate by venue; the mean is withheld unless all three venues are fresh."
        >
          {fo.complete ? "3 VENUES" : "PARTIAL"}
        </span>
      </div>

      <div className="fund-grid">
        {fo.venues.map((v) => {
          const live = v.fresh && v.ratePct !== null;
          const countdown = v.nextFundingTime !== null ? v.nextFundingTime - now : null;
          return (
            <div
              className={`fd-block ${live ? "" : "is-stale"}`}
              key={v.venue}
              title={
                live
                  ? `${v.venue} funding${v.intervalHours ? ` (${v.intervalHours}h)` : ""}; next ${v.nextFundingTime !== null ? fmtUtcTime(v.nextFundingTime, false) : "n/a"}`
                  : `${v.venue} funding withheld (stale)`
              }
            >
              <span className="k">{v.venue}</span>
              <span className={`fd-v ${live && v.ratePct !== null ? toneClass(v.ratePct) : "tone-neutral"}`}>
                {live && v.ratePct !== null ? `${v.ratePct >= 0 ? "+" : ""}${v.ratePct.toFixed(4)}%` : "—"}
              </span>
              <span className="fd-sub">
                {live && countdown !== null ? (countdown < 0 ? "due" : fmtCountdown(countdown)) : "—"}
              </span>
            </div>
          );
        })}
      </div>

      <div className="fund-history">
        <div className="net"><span>Funding history · up to 24h</span><span>{latest ? fmtUtcTime(latest.ts,false) : "—"}</span></div>
        <Sparkline points={points} color="#b69aff" height={72} emptyLabel={failed?"History unavailable":"Collecting funding samples…"}/>
        <div className="net"><span>{fmtPctSigned(first?.value,4)}</span><span>{fmtPctSigned(latest?.value,4)}</span></div>
      </div>
      <p className="metric-read">At a positive rate, longs pay shorts. At a negative rate, shorts pay longs. Timers show the next settlement. History follows Bybit with Binance as backup.</p>
      <div
        className="pulse-foot"
        title="Arithmetic mean of the three venue funding rates; emitted only when all three are fresh."
      >
        <span className="k">MEAN</span>
        <span className={`v ${mean !== null ? toneClass(mean) : "tone-neutral"}`}>
          {mean !== null ? `${mean >= 0 ? "+" : ""}${mean.toFixed(4)}%` : "—"}
        </span>
        <span className="spacer" />
        <span className="muted">{mean === null ? "partial" : "Binance · Bybit · OKX"}</span>
      </div>
    </section>
  );
}

/* ---------------------------- Deribit options ---------------------------- */

function OptionsSection({ state }: { state: DashboardState }) {
  const o: OptionsState | null = state.options;
  const topStrikes = o
    ? [...o.strikes]
        .sort((a, b) => b.callOi + b.putOi - (a.callOi + a.putOi))
        .slice(0, 8)
        .sort((a, b) => a.strike - b.strike)
    : [];
  let maxStrikeOi = 0;
  for (const s of topStrikes) maxStrikeOi = Math.max(maxStrikeOi, s.callOi, s.putOi);

  return (
    <section className={`panel pulse-section opt-section ${o ? "" : "panel-stale"}`} aria-label="Deribit BTC options">
      <div className="pulse-head">
        <h3 className="pulse-title">DERIBIT OPTIONS</h3>
        <span
          className={`mini-badge ${o ? "" : "badge-stale"}`}
          title="Public Deribit BTC option book summary, polled every 60s. Nearest expiry drives max pain, ATM IV and strike OI."
        >
          {o ? (o.nearestExpiry ?? "—") : "STALE"}
        </span>
      </div>

      {!o ? (
        <div className="stale-banner" role="status">
          STALE — options snapshot unavailable
        </div>
      ) : (
        <>
          <div className="kv-grid">
            <div className="kv" title="Put open interest / call open interest, all non-expired expiries">
              <span className="k">P/C OI</span>
              <span className={`kv-v ${o.putCallRatio !== null ? toneClass(o.putCallRatio - 1, 0.05) : "tone-neutral"}`}>
                {o.putCallRatio !== null ? o.putCallRatio.toFixed(2) : "—"}
              </span>
              <span className="kv-sub">
                P {fmtBtc(o.putOiBtc, 0)} · C {fmtBtc(o.callOiBtc, 0)}
              </span>
            </div>
            <div className="kv" title="Total open interest across all non-expired Deribit BTC options">
              <span className="k">TOTAL OI</span>
              <span className="kv-v">{fmtBtc(o.totalOiBtc, 0)}</span>
              <span className="kv-sub">{o.expiryCount} expiries · BTC</span>
            </div>
            <div className="kv" title="Put volume / call volume across the latest book summary">
              <span className="k">P/C VOL</span>
              <span className={`kv-v ${o.volumePutCallRatio !== null ? toneClass(o.volumePutCallRatio - 1, 0.05) : "tone-neutral"}`}>
                {o.volumePutCallRatio !== null ? o.volumePutCallRatio.toFixed(2) : "—"}
              </span>
              <span className="kv-sub">
                P {fmtBtc(o.putVolumeBtc, 0)} · C {fmtBtc(o.callVolumeBtc, 0)}
              </span>
            </div>
            <div className="kv" title="Average of call and put mark IV at the strike closest to underlying, nearest expiry">
              <span className="k">ATM IV</span>
              <span className="kv-v">{o.atmIvPct !== null ? `${o.atmIvPct.toFixed(1)}%` : "—"}</span>
              <span className="kv-sub">{o.atmStrike !== null ? `strike ${fmtPrice(o.atmStrike)}` : "n/a"}</span>
            </div>
            <div className="kv" title="Strike minimizing total option holder intrinsic payout at expiry for the nearest expiry">
              <span className="k">MAX PAIN</span>
              <span className="kv-v">{o.maxPainStrike !== null ? fmtPrice(o.maxPainStrike) : "—"}</span>
              <span className="kv-sub">{o.underlyingPrice !== null ? `spot ${fmtUsd(o.underlyingPrice, 0)}` : "spot n/a"}</span>
            </div>
            <div className="kv" title="Deribit reported open interest is in BTC per contract (1 BTC contract size)">
              <span className="k">NEAREST EXP</span>
              <span className="kv-v">{o.nearestExpiry ?? "—"}</span>
              <span className="kv-sub">
                {o.nearestExpiryTs !== null ? fmtUtcTime(o.nearestExpiryTs, false).slice(0, 6) : "08:00 UTC"}
              </span>
            </div>
          </div>

          {topStrikes.length > 0 && (
            <div className="opt-ladder" title="Top strikes by open interest in the nearest expiry (BTC); green = call OI, red = put OI">
              <div className="opt-legend">
                <span>TOP STRIKES · NEAREST EXPIRY</span>
                <span>
                  <span className="tone-up">CALL</span> / <span className="tone-down">PUT</span>
                </span>
              </div>
              {topStrikes.map((s) => {
                const cw = maxStrikeOi > 0 ? (s.callOi / maxStrikeOi) * 100 : 0;
                const pw = maxStrikeOi > 0 ? (s.putOi / maxStrikeOi) * 100 : 0;
                const isMaxPain = o.maxPainStrike === s.strike;
                const isAtm = o.atmStrike === s.strike;
                return (
                  <div
                    className={`opt-row ${isAtm ? "is-atm" : ""}`}
                    key={s.strike}
                    title={`Strike ${fmtUsd(s.strike, 0)}${isMaxPain ? " · max pain" : ""}${isAtm ? " · ATM" : ""} · call OI ${fmtNum(s.callOi, 0)} BTC · put OI ${fmtNum(s.putOi, 0)} BTC`}
                  >
                    <span className="opt-strike">
                      {fmtNum(s.strike, 0)}
                      {isMaxPain && <span className="opt-tag">MP</span>}
                    </span>
                    <span className="opt-bars">
                      <span className="opt-track">
                        <span className="opt-fill call" style={{ width: `${cw.toFixed(1)}%` }} />
                      </span>
                      <span className="opt-track">
                        <span className="opt-fill put" style={{ width: `${pw.toFixed(1)}%` }} />
                      </span>
                    </span>
                    <span className="opt-nums">
                      <span className="tone-up">{fmtNum(s.callOi, 0)}</span> /{" "}
                      <span className="tone-down">{fmtNum(s.putOi, 0)}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* -------------------------- Volatility + sentiment ------------------------ */

function fgColor(v: number): string {
  if (v < 25) return "#ff5c72";
  if (v < 45) return "#ff9b5c";
  if (v <= 55) return "#f5b93b";
  if (v <= 75) return "#7ad17a";
  return "#1fd18b";
}

function SentimentSection({ state }: { state: DashboardState }) {
  const dvol = state.dvol;
  const dvolLive = dvol !== null && sourceLive(state, "deribit");
  const dvolHist = useHistory("dvol", 24);
  const fg = state.fearGreed;

  return (
    <section
      className={`panel pulse-section sent-section ${dvolLive || fg ? "" : "panel-stale"}`}
      aria-label="Volatility and sentiment"
    >
      <div className="pulse-head">
        <h3 className="pulse-title">VOLATILITY · SENTIMENT</h3>
      </div>

      <div className="sent-grid">
        <div
          className={`fd-block ${dvolLive ? "" : "is-stale"}`}
          title="Deribit BTC 30-day implied volatility index (annualized)."
        >
          <span className="k">DVOL 30D</span>
          <span className="fd-v">{dvolLive && dvol ? `${dvol.dvol.toFixed(2)}%` : "—"}</span>
          <span className="fd-sub">
            {dvolLive && dvol
              ? dvol.estimatedExpirationPrice !== null
                ? `exp ${fmtUsd(dvol.estimatedExpirationPrice, 0)}`
                : "annualized"
              : "stale"}
          </span>
          <div className="fd-spark" title="DVOL history, last 24h">
            <Sparkline
              points={dvolHist.points}
              color="#a78bfa"
              height={26}
              emptyLabel={dvolHist.failed ? "n/a" : "24h building"}
            />
          </div>
        </div>

        <div
          className={`fd-block ${fg ? "" : "is-stale"}`}
          title="alternative.me Crypto Fear & Greed Index (daily, 0–100)."
        >
          <span className="k">Fear &amp; Greed · Alternative.me</span>
          <span className="fd-v" style={fg ? { color: fgColor(fg.value) } : undefined}>
            {fg ? fmtNum(fg.value, 0) : "—"}
          </span>
          <span className="fd-sub">{fg ? fg.label : "stale"}</span>
          <div className="fg-bar" aria-hidden="true">
            {fg && <span className="fg-marker" style={{ left: `${Math.min(100, Math.max(0, fg.value))}%` }} />}
          </div>
        </div>
      </div>

      {!dvolLive && !fg && (
        <div className="stale-banner" role="status">
          STALE — volatility and sentiment unavailable
        </div>
      )}
    </section>
  );
}

/* -------------------- Theoretical leverage liquidation ------------------- */

function LeverageSection({ state }: { state: DashboardState }) {
  const base = state.mt5Equivalent?.price ?? state.reference?.price ?? null;
  const levels = base !== null ? theoreticalLiquidationLevels(base, [10, 25, 50, 100]) : [];

  return (
    <section
      className={`panel pulse-section lev-section ${base !== null ? "" : "panel-stale"}`}
      aria-label="Theoretical leverage liquidation levels"
    >
      <div className="pulse-head">
        <h3 className="pulse-title">LEVERAGE LIQ LEVELS</h3>
        <span
          className="mini-badge"
          title="Isolated-margin arithmetic from the current reference price: a 1/L adverse move wipes the margin. Ignores maintenance margin, fees and funding; not observed positions."
        >
          THEORETICAL
        </span>
        {base !== null && <span className="panel-meta">ref {fmtPrice(base)}</span>}
      </div>

      {base === null ? (
        <div className="stale-banner" role="status">
          STALE — no fresh reference price
        </div>
      ) : (
        <>
          <div className="lev-head">
            <span>LEV</span>
            <span>LONG LIQ</span>
            <span>SHORT LIQ</span>
          </div>
          <div className="lev-list">
            {levels.map((l) => (
              <div
                className="lev-row"
                key={l.leverage}
                title={`Isolated ${l.leverage}x from ${fmtPrice(base)}: long liquidates near ${fmtPrice(l.longPrice)} (${l.longDistancePct.toFixed(1)}%), short near ${fmtPrice(l.shortPrice)} (+${l.shortDistancePct.toFixed(1)}%). Theoretical arithmetic only; excludes maintenance margin, fees and funding.`}
              >
                <span className="lev-x">{l.leverage}x</span>
                <span className="lev-cell">
                  <span className="tone-down">{fmtPrice(l.longPrice)}</span>
                  <span className="lev-dist">{l.longDistancePct.toFixed(0)}%</span>
                </span>
                <span className="lev-cell">
                  <span className="tone-up">{fmtPrice(l.shortPrice)}</span>
                  <span className="lev-dist">+{l.shortDistancePct.toFixed(0)}%</span>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/* ------------------------------ Liquidations ----------------------------- */

function splitShares(longUsd: number, shortUsd: number): { longPct: number; shortPct: number } {
  const total = longUsd + shortUsd;
  if (!(total > 0)) return { longPct: 0, shortPct: 0 };
  const longPct = (longUsd / total) * 100;
  return { longPct, shortPct: 100 - longPct };
}

function LiquidationSection({ state }: { state: DashboardState }) {
  const liq = state.liquidations;
  const binanceLive = sourceLive(state, "binance_liq");
  const bybitLive = sourceLive(state, "bybit_liq");
  const anyLive = binanceLive || bybitLive;
  const recent = liq.recent.slice(0, 3);
  const s5 = splitShares(liq.longUsd5m, liq.shortUsd5m);
  const s1h = splitShares(liq.longUsd1h, liq.shortUsd1h);

  return (
    <section className={`panel pulse-section liq-section ${anyLive ? "" : "panel-stale"}`} aria-label="Liquidations">
      <div className="pulse-head">
        <h3 className="pulse-title">LIQUIDATIONS</h3>
        <span className="mini-badge" title={liq.coverageNote}>
          OBSERVED · PARTIAL
        </span>
        <span className={`mini-badge ${anyLive ? "" : "badge-stale"}`} title="Liquidation streams: Binance / Bybit. Event-driven feeds stay healthy during quiet markets.">
          {binanceLive && bybitLive ? "BINANCE + BYBIT" : binanceLive ? "BINANCE" : bybitLive ? "BYBIT" : "OFFLINE"}
        </span>
      </div>

      {!anyLive && (
        <div className="stale-banner" role="status">
          STALE — liquidation streams offline
        </div>
      )}

      <div className="liq-window">
        <div className="liq-head">
          <span className="k">5M</span>
          <span className="liq-amt">
            <span className="tone-down">{fmtUsdCompact(liq.longUsd5m)} long</span>
            <span className="sep">/</span>
            <span className="tone-up">{fmtUsdCompact(liq.shortUsd5m)} short</span>
          </span>
        </div>
        <div className="split-bar" title="Share of observed 5m liquidations by side">
          <div className="split-liq-long" style={{ width: `${s5.longPct.toFixed(1)}%` }} />
          <div className="split-liq-short" style={{ width: `${s5.shortPct.toFixed(1)}%` }} />
        </div>
      </div>

      <div className="liq-window">
        <div className="liq-head">
          <span className="k">1H</span>
          <span className="liq-amt">
            <span className="tone-down">{fmtUsdCompact(liq.longUsd1h)} long</span>
            <span className="sep">/</span>
            <span className="tone-up">{fmtUsdCompact(liq.shortUsd1h)} short</span>
          </span>
        </div>
        <div
          className="split-bar"
          title={`Observed 1h liquidations by side · ${liq.longCount1h} long / ${liq.shortCount1h} short events`}
        >
          <div className="split-liq-long" style={{ width: `${s1h.longPct.toFixed(1)}%` }} />
          <div className="split-liq-short" style={{ width: `${s1h.shortPct.toFixed(1)}%` }} />
        </div>
      </div>

      {recent.length === 0 ? (
        <div className="empty-line">No observed events in the last hour.</div>
      ) : (
        <ul className="liq-recent" title="Latest observed liquidation events (last hour)">
          {recent.map((e, i) => {
            const isLong = e.side === "long";
            return (
              <li
                className="liq-row"
                key={`${e.ts}-${e.exchange}-${e.side}-${i}`}
                title={`${isLong ? "Long liquidated (forced sell)" : "Short liquidated (forced buy)"} · ${fmtBtc(e.qty, 3)} BTC @ ${fmtPrice(e.price)} on ${e.exchange}`}
              >
                <span className="liq-time">{fmtUtcTime(e.ts).slice(0, 8)}</span>
                <span className="liq-exch">{e.exchange}</span>
                <span className={`liq-side ${isLong ? "liq-long" : "liq-short"}`}>{isLong ? "LONG" : "SHORT"}</span>
                <span className="liq-notional">{fmtUsdCompact(e.notionalUsd)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------ Container ------------------------------- */

export function MarketPulse({ state }: { state: DashboardState }) {
  return (
    <div className="pulse-grid" aria-label="Market analytics">
      <FlowSection state={state} />
      <OiSection state={state} />
      <LongShortSection state={state} />
      <FundingSection state={state} />
      <OptionsSection state={state} />
      <SentimentSection state={state} />
      <LeverageSection state={state} />
      <LiquidationSection state={state} />
    </div>
  );
}
