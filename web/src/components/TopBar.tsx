import { Activity, ArrowDownRight, ArrowUpRight, ChartCandlestick, CircleHelp, Globe2, Layers, Newspaper, Bitcoin, Monitor } from "lucide-react";
import type { DashboardState } from "../../../shared/types";
import { tickSpread } from "../../../shared/research";
import { fmtAgeMs } from "../lib/format";
import type { DayStats } from "../../../shared/market";
import type { Open, Page } from "../lib/terminal";
import { fmtNum, fmtPctSigned, fmtSigned, fmtUsd, fmtUsdCompact, fmtUtcTime, toneClass } from "../lib/format";

export function Brand() {
  return <a className="brand" href="#terminal" aria-label="Nexus terminal">
    <img className="nexus-mark" src="/nexus.svg" alt="" width="50" height="40"/>
    <svg role="img" aria-label="NEXUS" width="118" viewBox="0 0 147 22" fill="currentColor">
      <g transform="translate(4 0) skewX(-10)">
        <path d="M0 21V1h5l14 13V1h5v20h-5L5 8v13Z M31 1h22v4H31zm0 8h19v4H31zm0 8h22v4H31z"/>
        <path d="M58 1h7l19 20h-7zM58 21l8-8h6l-7 8zM70 9l8-8h7l-9 8z"/>
        <path d="M90 1h5v13q0 3 3 3h8q3 0 3-3V1h5v13q0 7-7 7H97q-7 0-7-7Z M120 21v-4h16q2 0 2-2t-2-2h-10q-6 0-6-6t6-6h17v4h-16q-2 0-2 2t2 2h10q6 0 6 6t-6 6Z"/>
      </g>
    </svg>
  </a>;
}

const pages = [
  ["terminal","Terminal",ChartCandlestick], ["derivatives","Derivatives",Layers],
  ["markets","Markets",Globe2], ["news","News & events",Newspaper],
] as const;
export function TopBar({ page, open, now, live, online, state }: { page: Page; open: Open; now: number; live: boolean; online: boolean; state:DashboardState }) {
  const {mt5}=state;
  const stale=online && tickSpread(mt5,Date.now())==null;
  const broker=!mt5.available?"MT5 offline":mt5.tick?"MT5 stale":"MT5 no tick";
  const details=stale?broker+(mt5.tick?" · last tick "+fmtAgeMs(Date.now()-mt5.tick.ts)+" ago":""):"MT5 account and broker quotes";
  const degraded=state.health.some(h=>h.status!=="ok");
  return <header className="mast"><div className="container mast-inner">
    <Brand />
    <nav aria-label="Workspace">{pages.map(([key,label,Icon]) => <a key={key} href={"#" + key}
      aria-current={page === key ? "page" : undefined}><Icon size={17}/>{label}</a>)}</nav>
    <div className="utilities">
      <button className={"feed-state " + (live && !degraded ? "ok" : "")} onClick={() => open("feeds")} title="Data sources and session clocks">
        <i/>{live ? degraded?"Partial":"Spot live" : online ? "Spot offline" : "Connecting"}</button>
      <time>{fmtUtcTime(now)}</time>
      <span className="divider"/>
      <button className={stale?"broker-warning":"icon-btn"} onClick={()=>open("mt5")} title={details} aria-label={stale?details:"MT5 account"}>{stale?broker:<Monitor/>}</button>
      <button className="icon-btn" onClick={()=>open("guide")} aria-label="How to read Nexus" title="How to read Nexus"><CircleHelp/></button>
    </div>
  </div></header>;
}

export function Ticker({ state, stats, online, open }: { state: DashboardState; stats: DayStats|null; online:boolean; open:Open }) {
  const offset = state.settings.mt5Offset.basis;
  const price = online ? state.mt5Equivalent?.price : null;
  const kind = state.reference?.kind;
  const rate = online ? state.funding?.ratePct : null;
  const oi = online ? state.oiAggregate.totalUsd : null;
  const dayTitle = stats ? "24 hours through " + fmtUtcTime(stats.closeTime * 1000,false) + " · Coinbase, completed 5m bars" : "Waiting for 24 hours of continuous Coinbase candles";
  const Change = stats && stats.change < 0 ? ArrowDownRight : ArrowUpRight;
  return <section className="ticker" aria-label="BTC USD market summary">
    <div className="instrument"><span className="coin"><Bitcoin size={29} strokeWidth={2.25}/></span>
      <div><h1>BTC<span>/</span>USD</h1>
      <small>{kind === "perp_mark_fallback" ? "Perp fallback" : kind === "kraken_fallback" ? "Kraken fallback" : "Coinbase spot"}{offset ? " " + fmtSigned(offset) : ""}</small></div>
    </div>
    <div className="quote" title={dayTitle}><strong>{fmtUsd(price)}</strong>
      <span className={"change " + toneClass(stats?.change)}><Change size={16}/>{fmtPctSigned(stats?.changePct)}</span>
      <small>24h</small></div>
    <div className="quote-stats">
      <div title={dayTitle}><small>24h high</small><b>{fmtUsd(stats?.high)}</b></div>
      <div title={dayTitle}><small>24h low</small><b>{fmtUsd(stats?.low)}</b></div>
      <div title={dayTitle}><small>24h volume</small><b>{fmtNum(stats?.volume,1)} <em>BTC</em></b></div>
      <a href="#derivatives" title={state.funding?.source ?? "Funding unavailable"}><small>Funding rate</small><b className={toneClass(rate)}>{fmtPctSigned(rate,4)}</b></a>
      <a href="#derivatives" title="Binance + Bybit + OKX perpetuals"><small>Open interest</small><b>{fmtUsdCompact(oi)}</b></a>
    </div>
    <button className="compact-feeds icon-btn" onClick={()=>open("feeds")} aria-label="View feeds"><Activity/></button>
  </section>;
}
