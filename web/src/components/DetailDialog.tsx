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
import { tickSpread } from "../../../shared/research";
import { activeBooks,VENUES } from "../../../shared/liquidity";

const titles={mt5:"Broker & reference",feeds:"Data sources & sessions",guide:"How to read Nexus",pulse:"What drives the trend?",levels:"Key levels & scenarios",flow:"Buyers and sellers"};
type Props=Studies&{detail:Detail;close:()=>void;data:MarketContext|null;online:boolean;candles:DashboardState["candles"]};

function Sources({state,data,online}:Props){
  const now=Date.now();
  const tick=online&&tickSpread(state.mt5,now)!=null;
  const depth=online?activeBooks(state.liquidity,"All",now):[];
  return <div className="explain">
    <h3>Local market hours</h3>
    <dl>{ZONES.map(z=>{
      const c=readZoneClock(Date.now(),z);
      return <div key={z.id}><dt>{z.label}</dt><dd>{c.time} {z.session&&<span className={c.sessionOpen?"tone-up":"muted"}>{c.sessionOpen?"Open":"Closed"}</span>}</dd></div>;
    })}</dl>
    <p>Approximate weekday cash hours exclude holiday adjustments. Bitcoin trades around the clock.</p>
    <h3>Broker and order books</h3>
    <dl><div><dt>MT5 BTCUSD tick</dt><dd className={tick?"tone-up":"tone-warn-text"}>
      {!online||!state.mt5.available?"Offline":tick?"Fresh":"Excluded"} · {state.mt5.tick?fmtAgeMs(now-state.mt5.tick.ts):"No tick"}
    </dd></div><div><dt>Fresh spot books</dt><dd>{depth.length} / {VENUES.length}</dd></div>
    {VENUES.map(([name])=>{
      const b=depth.find(a=>a.source===name);
      return <div key={name}><dt>{name}</dt><dd className={b?"tone-up":"tone-warn-text"}>
        {b?fmtAgeMs(now-b.ts):online?state.liquidity?.excluded[name]??"Waiting":"Offline"}</dd></div>;
    })}</dl>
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
    <p>All combines available spot books. USD isolates native dollars. USDT → USD uses the live Kraken USDT/USD midpoint before grouping. Exchange isolates a single venue. Only Coinbase supplies candles and fills. The selected venues supply the bars, ladder, walls and heatmap.</p>
    <p>Teal shows bids and pink shows asks. Lines mark the largest visible $5 groups. The name identifies the largest contributor, followed by the number of others. Hover the bars for the top three. Quotes on different exchanges can overlap. The combined ladder shows both sides at each price. There is no single executable spread.</p>
    <p>Available depth varies by venue. The chart excludes stale books, missing conversions and prices more than 1% from the median when three or more books are available. Changes can reflect venue coverage, currency moves or cancellations. Orders can disappear before they fill.</p>
    <p>Hover a book row to locate its price. Bids round down and asks round up before any manual price offset. For a single venue, cycle the grouping button to see individual price levels. Total adds BTC from the best quote through that row.</p>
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
