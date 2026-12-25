import { useEffect, useState } from "react";
import type { DashboardState, FlowState, FlowWindow, OiWindow } from "../../../shared/types";
import { fetchHistory } from "../lib/api";
import type { HistoryPoint } from "../lib/api";
import { flowFresh, sourceLive } from "../lib/fresh";
import {
  fmtBtc,
  fmtBtcSigned,
  fmtCountdown,
  fmtNum,
  fmtPctSigned,
  fmtUsd,
  fmtUsdCompact,
  fmtUsdSigned,
  toneClass,
} from "../lib/format";
import { useNow } from "../hooks/useNow";
import { Sparkline } from "./Sparkline";

/* ------------------------------ Taker Flow ------------------------------ */

function FlowWindowTile({ k, w, fresh }: { k: string; w: FlowWindow; fresh: boolean }) {
  const total = w.buyBtc + w.sellBtc;
  const buyFrac = total > 0 ? w.buyBtc / total : 0.5;
  const showNumbers = fresh && (w.buyBtc > 0 || w.sellBtc > 0);
  return (
    <div className={`flow-tile ${w.ready ? "" : "is-warming"} ${!fresh ? "is-stale" : ""}`}>
      <div className="tile-head">
        <span className="tile-k">{k}</span>
        {!fresh ? (
          <span className="mini-tag tag-stale">STALE</span>
        ) : w.ready ? (
          <span className="mini-tag tag-ok">rolling</span>
        ) : (
          <span className="mini-tag tag-warm" title="Window has not been continuously observed for its full length yet; values are partial.">
            partial {Math.floor(w.coverageSec)}s/{w.windowSec}s
          </span>
        )}
      </div>
      <div className={`tile-main ${showNumbers ? toneClass(w.deltaUsd) : "tone-neutral"}`}>
        {showNumbers ? fmtUsdSigned(w.deltaUsd, 0) : "—"}
      </div>
      <div className="tile-sub">
        {showNumbers ? (
          <>
            <span className={toneClass(w.deltaBtc)}>{fmtBtcSigned(w.deltaBtc)} BTC</span>
            <span className="tile-sep">·</span>
            <span className={toneClass(w.deltaPct)}>{w.deltaPct === null ? "—" : fmtPctSigned(w.deltaPct, 1)}</span>
          </>
        ) : (
          <span>{fresh ? "no trades yet" : "source not fresh"}</span>
        )}
      </div>
      <div className="split-bar" aria-hidden="true">
        <div className="split-buy" style={{ width: showNumbers ? `${(buyFrac * 100).toFixed(1)}%` : "50%" }} />
        <div className="split-sell" style={{ width: showNumbers ? `${((1 - buyFrac) * 100).toFixed(1)}%` : "50%" }} />
      </div>
      <div className="tile-foot">
        <span className="tone-up">buy {showNumbers ? fmtBtc(w.buyBtc) : "—"}</span>
        <span className="tone-down">sell {showNumbers ? fmtBtc(w.sellBtc) : "—"}</span>
      </div>
    </div>
  );
}

function FlowCard({ state }: { state: DashboardState }) {
  const flow: FlowState = state.flow;
  const fresh = flowFresh(state);
  const active = fresh && flow.ts !== null;
  return (
    <article className={`card flow-card ${!fresh ? "card-stale" : ""}`}>
      <header className="card-head">
        <h3 className="card-title">AGGRESSIVE FLOW · TAKER DELTA</h3>
        <span className={`src-tag ${fresh ? "" : "src-tag-stale"}`} title={`Active venue: ${flow.source}. Only one venue feeds a continuous observation; switching venues resets windows.`}>
          {flow.source}
        </span>
      </header>

      {!active && (
        <div className="stale-banner" role="status">
          {flow.ts === null
            ? "WAITING — no taker trades observed yet"
            : `STALE — last taker trade ${fmtCountdown(state.serverTime - flow.ts)} ago; rolling windows withheld`}
        </div>
      )}

      <div className="flow-grid">
        {(["1m", "5m", "15m"] as const).map((k) => (
          <FlowWindowTile key={k} k={k} w={flow.windows[k]} fresh={active} />
        ))}
      </div>

      <div className="cvd-row">
        <div className="cvd-item">
          <span className="k">Cumulative CVD (since {flow.observedSince ? new Date(flow.observedSince).toISOString().slice(11, 19) : "—"} UTC)</span>
          <span className={`v ${active ? toneClass(flow.cvdUsd) : "tone-neutral"}`}>
            {active ? `${fmtBtcSigned(flow.cvdBtc)} BTC` : "—"}
            <span className="muted"> · {active ? fmtUsdSigned(flow.cvdUsd, 0) : "—"}</span>
          </span>
        </div>
        <div className="cvd-item cvd-right">
          <span className="k">taker trades</span>
          <span className="v">{active ? fmtNum(flow.tradeCount, 0) : "—"}</span>
        </div>
      </div>
      <p className="card-note">
        Taker buys vs sells from {flow.source}. Windows need continuous observation; a feed gap &gt;5s or venue switch resets
        the windows and CVD. A window is marked partial until its full span is observed.
      </p>
    </article>
  );
}

/* ------------------------------ Open Interest --------------------------- */

function OiWindowTile({ k, w }: { k: string; w: OiWindow }) {
  const ready = w.ready && w.deltaPct !== null && w.deltaBtc !== null;
  return (
    <div className={`oi-tile ${ready ? "" : "is-warming"}`}>
      <div className="tile-head">
        <span className="tile-k">{k}</span>
        {ready ? (
          <span className="mini-tag tag-ok" title={`Samples ${w.spanSec?.toFixed(0) ?? "?"}s apart (window ${w.windowSec}s)`}>
            {w.spanSec !== null ? `${Math.round(w.spanSec)}s span` : ""}
          </span>
        ) : (
          <span className="mini-tag tag-warm" title="Not enough persisted OI samples yet for this window.">
            warming
          </span>
        )}
      </div>
      <div className={`tile-main-sm ${ready ? toneClass(w.deltaBtc) : "tone-neutral"}`}>
        {ready ? `${fmtBtcSigned(w.deltaBtc)} BTC` : "—"}
      </div>
      <div className="tile-sub">
        {ready ? (
          <span className={toneClass(w.deltaPct)}>{fmtPctSigned(w.deltaPct, 3)}</span>
        ) : (
          <span>needs {Math.round(w.windowSec / 60)}m of OI samples</span>
        )}
      </div>
    </div>
  );
}

function OiCard({ state }: { state: DashboardState }) {
  const oi = state.oi;
  return (
    <article className={`card oi-card ${oi ? "" : "card-stale"}`}>
      <header className="card-head">
        <h3 className="card-title">OPEN INTEREST · BYBIT BTCUSDT</h3>
        <span className={`src-tag ${oi ? "" : "src-tag-stale"}`} title="Bybit linear BTCUSDT open interest polled via REST every 10s + WS tickers.">
          {oi ? oi.source : "UNAVAILABLE"}
        </span>
      </header>
      {!oi ? (
        <div className="stale-banner" role="status">
          STALE — Bybit perp feed not fresh; OI and deltas withheld
        </div>
      ) : (
        <>
          <div className="stat-main-row">
            <div>
              <div className="stat-big">{fmtBtc(oi.openInterestBtc, 1)} <span className="unit">BTC</span></div>
              <div className="stat-sub">{fmtUsdCompact(oi.openInterestUsd)} notional {oi.price !== null ? `· @ ${fmtUsd(oi.price, 0)}` : ""}</div>
            </div>
          </div>
          <div className="oi-grid">
            {(["1m", "5m", "15m", "1h"] as const).map((k) => (
              <OiWindowTile key={k} k={k} w={oi.windows[k]} />
            ))}
          </div>
          <p className="card-note">
            Venue-specific (Bybit only; not aggregate). Deltas compare the latest OI sample against the stored sample nearest
            each window ago; tiles stay empty until enough history exists. Samples persisted every ~15s across restarts.
          </p>
        </>
      )}
    </article>
  );
}

/* ------------------------- Funding + DVOL + sparkline ------------------- */

function FundingDvolCard({ state }: { state: DashboardState }) {
  const now = useNow(1000);
  const funding = state.funding;
  const dvol = state.dvol;
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [historyErr, setHistoryErr] = useState(false);
  const [historyLoadedAt, setHistoryLoadedAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const pts = await fetchHistory("dvol", 24);
      if (cancelled) return;
      if (pts) {
        setHistory(pts);
        setHistoryErr(false);
      } else {
        setHistoryErr(true);
      }
      setHistoryLoadedAt(Date.now());
    };
    void load();
    const id = window.setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const countdown = funding?.nextFundingTime ? funding.nextFundingTime - now : null;
  const overdue = countdown !== null && countdown < 0;
  const dvolLive = dvol !== null && sourceLive(state, "deribit");

  let hMin: number | null = null;
  let hMax: number | null = null;
  for (const p of history) {
    if (hMin === null || p.value < hMin) hMin = p.value;
    if (hMax === null || p.value > hMax) hMax = p.value;
  }

  return (
    <article className={`card funding-card ${funding || dvol ? "" : "card-stale"}`}>
      <header className="card-head">
        <h3 className="card-title">FUNDING · DVOL</h3>
        <span className={`src-tag ${funding ? "" : "src-tag-stale"}`}>
          {funding ? funding.source : "FUNDING UNAVAILABLE"}
        </span>
      </header>

      <div className="funding-block">
        <div className="stat-row-2">
          <div>
            <div className="k">Funding rate{funding?.intervalHours ? ` (${funding.intervalHours}h)` : ""}</div>
            {funding ? (
              <div className={`stat-big ${toneClass(funding.ratePct)}`}>{funding.ratePct >= 0 ? "+" : ""}{funding.ratePct.toFixed(4)}%</div>
            ) : (
              <div className="stat-big tone-neutral">—</div>
            )}
          </div>
          <div className="col-right">
            <div className="k">Next funding</div>
            {funding?.nextFundingTime ? (
              <>
                <div className={`stat-mid ${overdue ? "tone-warn-text" : ""}`}>
                  {overdue ? "settlement due" : fmtCountdown(countdown ?? 0)}
                </div>
                <div className="stat-sub">{new Date(funding.nextFundingTime).toISOString().slice(11, 16)} UTC · {new Date(funding.nextFundingTime).toISOString().slice(0, 10)}</div>
              </>
            ) : (
              <div className="stat-mid tone-neutral">—</div>
            )}
          </div>
        </div>
        {!funding && (
          <div className="stale-banner" role="status">STALE — no fresh funding rate (Bybit/Binance not fresh)</div>
        )}
      </div>

      <div className="divider" />

      <div className="dvol-block">
        <div className="stat-row-2">
          <div>
            <div className="k">Deribit DVOL (BTC, 30d implied vol index)</div>
            {dvolLive ? (
              <div className="stat-big">{dvol.dvol.toFixed(2)} <span className="unit">% ann.</span></div>
            ) : (
              <div className="stat-big tone-neutral">—</div>
            )}
            <div className="stat-sub">
              {dvolLive && dvol.estimatedExpirationPrice !== null
                ? `Expiration estimate ${fmtUsd(dvol.estimatedExpirationPrice, 0)}`
                : "expiration estimate unavailable"}
            </div>
          </div>
          <div className="col-right spark-col">
            <div className="k">24h history{history.length > 0 ? ` · ${history.length} pts` : ""}</div>
            <Sparkline
              points={history}
              color="#a78bfa"
              height={46}
              emptyLabel={historyErr ? "history endpoint unreachable" : "collecting samples (15s cadence)…"}
            />
            {hMin !== null && hMax !== null && (
              <div className="spark-range">{hMin.toFixed(1)} – {hMax.toFixed(1)}</div>
            )}
          </div>
        </div>
        {!dvolLive && (
          <div className="stale-banner" role="status">
            {dvol ? "STALE — Deribit feed not fresh; DVOL withheld" : "WAITING — no Deribit DVOL message yet"}
          </div>
        )}
      </div>
      <p className="card-note">
        Funding is the venue rate per interval (shown in %). DVOL samples are stored locally every ~15s and pruned after 14 days.
        {historyLoadedAt === 0 ? " Loading history…" : ""}
      </p>
    </article>
  );
}

/* ------------------------------ Container ------------------------------- */

export function OrderFlowPanel({ state }: { state: DashboardState }) {
  return (
    <section className="flow-zone" aria-label="Order flow and positioning">
      <FlowCard state={state} />
      <OiCard state={state} />
      <FundingDvolCard state={state} />
    </section>
  );
}
