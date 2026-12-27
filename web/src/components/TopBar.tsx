import { Activity, ArrowDownRight, ArrowUpRight, ChartCandlestick, CircleHelp, Globe2, Layers, Newspaper, Bitcoin, Monitor } from "lucide-react";
import type { DashboardState } from "../../../shared/types";
import type { DayStats } from "../../../shared/market";
import type { Open, Page } from "../lib/terminal";
import { fmtNum, fmtPctSigned, fmtSigned, fmtUsd, fmtUsdCompact, fmtUtcTime, toneClass } from "../lib/format";

export function Brand() {
  return <a className="brand" href="#terminal" aria-label="Nexus terminal">
    <svg aria-hidden="true" className="nexus-mark" width="42" viewBox="0 0 46 36" fill="currentColor">
      <path d="M1 33 11 3h10l13 30H24L15.9 14 9.5 33Zm24-30h8.5L36 9l2-6h8L35.8 29Z"/>
    </svg>
    <svg role="img" aria-label="NEXUS" width="109" viewBox="0 0 115 18" fill="currentColor">
      <path d="M0 17V1h4l12 11V1h4v16h-4L4 6v11Zm25-16h18v3.5H25zm0 6.3h16v3.4H25zm0 6.2h18V17H25zM46 1h5.3L57 6.4 62.7 1H68l-8.3 7.9L68.4 17h-5.6L57 11.5 51.2 17h-5.6l8.7-8.1ZM71 1h4v10q0 2.5 3 2.5h6q3 0 3-2.5V1h4v10.6q0 5.4-6.4 5.4h-7.2Q71 17 71 11.6Zm24 16v-3.5h14q1.6 0 1.6-1.5t-1.6-1.5h-9q-5 0-5-4.8Q95 1 100 1h14v3.5h-13.2q-1.7 0-1.7 1.4t1.7 1.4h9q5 0 5 4.9t-5 4.8Z"/>
    </svg>
  </a>;
}

const pages = [
  ["terminal","Terminal",ChartCandlestick], ["derivatives","Derivatives",Layers],
  ["markets","Markets",Globe2], ["news","News & events",Newspaper],
] as const;
export function TopBar({ page, open, now, live, online }: { page: Page; open: Open; now: number; live: boolean; online: boolean }) {
  return <header className="mast"><div className="container mast-inner">
    <Brand />
    <nav aria-label="Workspace">{pages.map(([key,label,Icon]) => <a key={key} href={"#" + key}
      aria-current={page === key ? "page" : undefined}><Icon size={17}/>{label}</a>)}</nav>
    <div className="utilities">
      <button className={"feed-state " + (live ? "ok" : "")} onClick={() => open("feeds")} title="Data sources and session clocks">
        <i/>{live ? "Live" : online ? "Spot offline" : "Connecting"}</button>
      <time>{fmtUtcTime(now)}</time>
      <span className="divider"/>
      <button className="icon-btn" onClick={()=>open("mt5")} title="MT5 account and broker quotes" aria-label="MT5 account"><Monitor/></button>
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
