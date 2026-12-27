import { Radio, Signal } from "lucide-react";
import type { DashboardState, LiveQuote } from "../../../shared/types";
import { fmtPctSigned, fmtUsd, fmtUsdSigned, toneClass } from "../lib/format";
import type { Open } from "../lib/terminal";

function midpoint(q?: LiveQuote) {
  return q ? (q.bid + q.ask) / 2 : null;
}

export function VenueStrip({state,open}:{state:DashboardState;open:Open}) {
  const other=midpoint(state.kraken?.find(q=>q.symbol==="BTC/USD"));
  const basis=state.basis.abs;
  const lag=state.reference ? state.serverTime-state.reference.ts : null;
  return <button className="venue-strip" onClick={()=>open("feeds")} title="Unadjusted market prices · Open feed diagnostics">
    <span><Radio size={15}/> Coinbase <b>{fmtUsd(state.basis.spot)}</b></span>
    <span>Kraken <b>{fmtUsd(other)}</b></span>
    <span>Perp mark <b>{fmtUsd(state.basis.perpMark)}</b></span>
    <span>Basis <b className={toneClass(basis)}>{fmtUsdSigned(basis)}</b></span>
    <span className="age" title="Reference quote age when the hub sent this update"><Signal size={14}/>{lag===null?"Offline":lag<1000?Math.max(0,lag)+" ms":(lag/1000).toFixed(1)+" s"}</span>
  </button>;
}

export function LiveMarkets({state}:{state:DashboardState}) {
  return <section className="stream-quotes card">
    <div className="card-heading"><Radio/><h2>Kraken spot</h2><small>Live bid / ask · 24h change</small></div>
    <div className="stream-grid">
      {["BTC/USD","ETH/USD","SOL/USD"].map(s=>{
        const q=state.kraken?.find(q=>q.symbol===s);
        return <div key={s}><b>{s}</b>{q?<><span>{fmtUsd(q.bid)} / {fmtUsd(q.ask)}</span>
          <strong className={toneClass(q.changePct)}>{fmtPctSigned(q.changePct)}</strong></>:<small>Awaiting a fresh quote</small>}</div>;
      })}
    </div>
  </section>;
}
