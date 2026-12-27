import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { MarketContext } from "../../../shared/context";
import type { DashboardState } from "../../../shared/types";
import { readZoneClock, ZONES } from "../lib/clocks";
import { eventTime } from "../lib/terminal";
import type { Detail, Studies } from "../lib/terminal";
import { fmtAgeMs, fmtSigned, fmtUsd, fmtUsdSigned } from "../lib/format";
import { EventList } from "./Drivers";
import { Comparison } from "./Comparison";
import { LevelsDetail, PulseDetail } from "./Readout";
import { Mt5Card } from "./SideRail";
import { BookDepthCard } from "./Positioning";

const titles={mt5:"Broker & reference",feeds:"Data sources & sessions",guide:"How to read Nexus",pulse:"What drives the trend?",levels:"Key levels & scenarios",flow:"Buyers and sellers"};
type Props=Studies&{detail:Detail;close:()=>void;data:MarketContext|null;online:boolean;candles:DashboardState["candles"]};

function Sources({state,data,online}:Props){
  return <div className="explain">
    <h3>Local market hours</h3>
    <dl>{ZONES.map(z=>{
      const c=readZoneClock(Date.now(),z);
      return <div key={z.id}><dt>{z.label}</dt><dd>{c.time} {z.session&&<span className={c.sessionOpen?"tone-up":"muted"}>{c.sessionOpen?"Open":"Closed"}</span>}</dd></div>;
    })}</dl>
    <p>Approximate weekday cash hours exclude holiday adjustments. Bitcoin trades around the clock.</p>
    <h3>Trading feeds</h3>
    <p>Age is time since the hub’s last valid message. Lag compares the venue timestamp with local arrival when available. Quiet liquidation feeds can remain connected for long periods between events.</p>
    <dl>{state.health.map(h=><div key={h.source}><dt>{h.label}</dt><dd className={online&&h.status==="ok"?"tone-up":"tone-warn-text"}>
      {online?h.status:"offline"} · {h.lastMessageAt?fmtAgeMs(Date.now()-h.lastMessageAt):h.staleAfterMs==null?"no events":"waiting"}
      {online && h.status==="ok" && h.latencyMs!=null && <small> · {h.latencyMs}ms lag</small>}</dd></div>)}</dl>
    <h3>External context</h3>
    <dl>{data?.quotes.map(q=><div key={q.id}><dt>{q.label}</dt><dd>{q.status} {q.ts&&eventTime(q.ts)}</dd></div>)}
      {data?.feeds.map(f=><div key={f.source}><dt>{f.source}</dt><dd>{f.status} {f.fetchedAt&&fmtAgeMs(Date.now()-f.fetchedAt)+" ago"}</dd></div>)}</dl>
  </div>;
}

function Guide(){
  return <div className="explain">
    <h3>Where are the orders?</h3>
    <p>The bars along the chart’s right edge show current Coinbase orders. Teal bids sit below the market and pink asks above it. The two lines mark the biggest visible $5 groups on each side right now. Orders can change or disappear before they fill.</p>
    <p>Hover a bar for size. Hover a book row to locate its price. Bids round down and asks round up before any manual price offset. Use the book’s grouping button for exact prices. Total adds the BTC from the best quote through that row.</p>
    <h3>What actually traded?</h3>
    <p>Each circle marks the largest captured match in that candle over the last hour. Teal means a buyer took an offer, pink means a seller hit a bid. Hover for size, price and UTC time. Faint bands behind candles show sampled depth since startup, up to two hours. The fills split covers observed trades only. A star flags a short window or missing trade IDs.</p>
    <h3>1 · Start with a timeframe</h3>
    <p>Pick 5m for a short view or 1H for the wider trend. Candles show the open, high, low and close. Hover to inspect prices. Drag to pan, scroll to zoom, and use the reset arrow to return to the newest trade.</p>
    <h3>2 · Check whether the timeframes agree</h3>
    <p>The arrows compare the last completed candle with the two exponential moving averages. An up or down arrow shows alignment. A horizontal arrow means the order is mixed. Tap the info icon in Market pulse for the numbers.</p>
    <h3>3 · Separate a test from a break</h3>
    <p>Compare the last close with the marked turning points. The levels panel shows what the next candle would need to close above or below to leave the last 20 bars’ range. Use Indicators to show or hide chart layers.</p>
    <h3>4 · Look for context</h3>
    <p>Order flow measures which side crossed the spread. Derivatives shows where leverage is concentrated. Tap a market driver to compare matching closes with BTC. Purple pins open timestamped headlines and release schedules. Timing alone cannot establish cause.</p>
    <p>All times are UTC unless a city is named. The 24h strip ends at the last complete five-minute candle. The large price is a live midpoint, while the chart tracks trades. Check your broker’s quotes separately in MT5.</p>
  </div>;
}

export function DetailDialog(props:Props){
  const {detail,close,data,state,online,candles}=props;
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  const q=typeof detail==="object"&&"quote" in detail ? data?.quotes.find(item=>item.id===detail.quote) : null;
  const title=typeof detail==="string"?titles[detail]:("events" in detail?"On this candle":q?.label??"Market comparison");
  return <dialog ref={dialog} aria-labelledby="dialog-title" onCancel={close} onClick={e=>{if(e.target===dialog.current) close();}}>
    <div className="sheet">
      <header><h2 id="dialog-title">{title}</h2><button className="icon-btn" onClick={close} aria-label="Close dialog"><X/></button></header>
      <div className="sheet-body">
        {!online&&<p className="warning">Hub offline. Live readings are paused.</p>}
        {detail==="guide"&&<Guide/>}
        {detail==="feeds"&&<Sources {...props}/>}
        {detail==="mt5"&&online&&<div className="side-rail"><Mt5Card mt5={state.mt5}/>
          <div className="explain"><dl><dt>Raw Coinbase spot</dt><dd>{fmtUsd(state.basis.spot)}</dd>
            <dt>Perpetual mark</dt><dd>{fmtUsd(state.basis.perpMark)}</dd>
            <dt>Mark minus spot</dt><dd>{fmtUsdSigned(state.basis.abs)}</dd>
            <dt>Manual price offset</dt><dd>{fmtSigned(state.settings.mt5Offset.basis)} USD</dd>
            <dt>Manual spread</dt><dd>{fmtUsd(state.settings.mt5Offset.spread)}</dd>
          </dl><p>A manual offset shifts the displayed price and all spot chart levels. It may differ from the broker’s bid and ask.</p></div></div>}
        {detail==="pulse"&&<PulseDetail {...props}/>}
        {detail==="levels"&&<LevelsDetail {...props}/>}
        {detail==="flow"&&online&&<div className="side-rail explain">
          <p>Each trade has two sides. The split shows the dollar share initiated by buyers lifting offers or sellers hitting bids on one perpetual exchange. Net is aggressive buys minus aggressive sells. Partial windows only cover the time observed.</p>
          <p>The order book below shows resting Coinbase spot orders instead. They can change before trading.</p>
          <BookDepthCard state={state}/></div>}
        {typeof detail==="object"&&("events" in detail?<><EventList items={detail.events}/><p>Markers use the timestamp of publication or scheduled release. Price changes may have unrelated causes.</p></>:
          q?<Comparison quote={q} candles={candles}/>:<p>The market feed is unavailable.</p>)}
      </div>
    </div>
  </dialog>;
}
