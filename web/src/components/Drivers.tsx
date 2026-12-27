import { memo, useId, useState } from "react";
import { ArrowRight, ArrowUpRight, CalendarClock, Globe2, Newspaper, Zap } from "lucide-react";
import type { ContextEvent, ContextQuote, MarketContext } from "../../../shared/context";
import { fmtNum, fmtPctSigned, fmtUsd, toneClass } from "../lib/format";
import { eventTime } from "../lib/terminal";
import type { Open } from "../lib/terminal";

const names:Record<string,string>={ETH:"ETH/USD",DXY:"Dollar index",NDX:"Nasdaq 100",US10Y:"US 10Y",GOLD:"Gold",IBIT:"IBIT ETF",SPX:"S&P 500",VIX:"VIX",FNG:"Fear & Greed"};
const descriptions:Record<string,string>={
  ETH:"Compare two crypto markets over the same 24 hours.",
  DXY:"Check whether the dollar and BTC moved together.",
  NDX:"Compare BTC with large Nasdaq-listed companies.",
  US10Y:"Track the US 10-year Treasury yield. Changes here are relative percentages.",
  GOLD:"Compare BTC with the gold futures contract.",
  IBIT:"Track the US-listed spot Bitcoin fund’s share price. Fund flows are separate.",
  SPX:"See how broad US equities moved alongside BTC.",
  VIX:"Track implied volatility in S&P 500 options.",
  FNG:"Daily crypto sentiment on a 0–100 scale.",
};
function Emblem({id}:{id:string}){
  let glyph;
  switch(id){
    case "ETH":glyph=<svg viewBox="0 0 24 24"><path d="M12 1 4.8 12.7 12 16.8 19.2 12.7Z" fill="#adbfff"/><path d="M12 1v15.8l7.2-4.1Z" fill="#6c8ef5"/><path d="m4.8 14.2 7.2 9 7.2-9-7.2 4.3Z" fill="#9aafff"/></svg>;break;
    case "GOLD":glyph=<svg viewBox="0 0 24 24" fill="#ffcc5e"><path d="M9 5h6l2 6H7zm-5 8h6l2 6H2zm10 0h6l2 6H12z"/></svg>;break;
    case "NDX":glyph=<svg viewBox="0 0 24 24" fill="#4dd9ff"><path d="M1 18 7 6h4L5 18zm12 0 6-12h4l-6 12zM8 11l3-6 5 8-3 6Z"/></svg>;break;
    default:glyph=({DXY:"$",US10Y:"%",IBIT:"iB",FNG:"FG",SPX:"S&P",VIX:"V"} as Record<string,string>)[id];
  }
  return <i className={"asset-logo "+id}>{glyph}</i>;
}

function MiniChart({q}:{q:ContextQuote}){
  const id=useId();
  if(q.points.length<2) return <div className="no-chart">{q.status}</div>;
  // One sample per column where possible. Retain the last quote even for a short session.
  const source=q.points;
  const step=Math.max(1,Math.floor(source.length/90));
  const values=source.filter((_,i)=>i%step===0||i===source.length-1).map(p=>p.value);
  const min=Math.min(...values),range=Math.max(...values)-min;
  const path=values.map((p,i)=>(i?"L":"M")+(i*150/(values.length-1)).toFixed(2)+" "+(range?35-(p-min)*31/range:20).toFixed(2)).join("");
  return <svg viewBox="0 0 150 42" preserveAspectRatio="none" className={"mini-chart "+toneClass(q.changePct)} aria-hidden="true">
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop stopColor="currentColor" stopOpacity=".22"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    <path d={path+"V42H0Z"} fill={"url(#"+id+")"}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

function quoteValue(q:ContextQuote){
  if(q.value===null) return "—";
  if(q.unit==="usd") return fmtUsd(q.value);
  if(q.unit==="percent") return fmtNum(q.value,3)+"%";
  if(q.unit==="score") return fmtNum(q.value,0);
  return fmtNum(q.value,2);
}
interface Props { data:MarketContext|null; failed:boolean; full?:boolean; open:Open }
function Empty({failed}:{failed:boolean}){
  return <p className="pending">{failed ? "Context feed unavailable. Retrying…" : "Loading public sources…"}</p>;
}
export const Drivers=memo(function Drivers({data,failed,full,open}:Props){
  const quotes=full ? data?.quotes : ["ETH","DXY","NDX","GOLD","US10Y"].flatMap(id=>data?.quotes.find(q=>q.id===id)??[]);
  return <section className={"drivers "+(full?"full":"card")}>
    {!full && <div className="card-heading"><Globe2/><h2>Market drivers</h2><span className="hint">Traditional markets delayed</span>
      <a href="#markets" className="more">View all <ArrowRight/></a></div>}
    {!data || (data.refreshing&&!quotes?.some(q=>q.value!=null)) ? <Empty failed={failed}/> : <div className="driver-grid">{quotes?.map(q=>{
      const date=q.ts ? eventTime(q.ts):"";
      const label=q.status==="delayed" ? "Delayed" : q.status==="recent" ? q.period : q.status;
      return <button key={q.id} className={"asset "+(full?"card":"")} title={q.source+" · "+label+" · "+date+" · "+descriptions[q.id]} onClick={()=>open({quote:q.id})}>
        <span className="asset-title"><Emblem id={q.id}/>{names[q.id]}{full&&<ArrowUpRight size={16}/>}</span>
        <span className="asset-value"><b>{quoteValue(q)}</b>
          <small className={toneClass(q.changePct)}>{q.classification ?? fmtPctSigned(q.changePct)}</small></span>
        <MiniChart q={q}/>
        {full && <><span className="source-note">{q.source} · {label}{date&&" · "+date}</span><p>{descriptions[q.id]}</p></>}
      </button>;
    })}</div>}
  </section>;
});

export function EventList({items}:{items:ContextEvent[]}){
  return <div className="event-list">{items.map(e=>
    <a key={e.url+e.ts+e.title} href={e.url} target="_blank" rel="noopener noreferrer">
      <span className="event-meta">{e.kind==="news"?<Zap size={13}/>:<CalendarClock size={14}/>}
        {e.source}<time>{eventTime(e.ts)}</time></span>
      <span className="headline">{e.title}<ArrowUpRight size={17}/></span>
    </a>)}
    {!items.length&&<p>No items available in this window.</p>}</div>;
}
export function Events({data,failed,full,now,calendar=false}:{data:MarketContext|null;failed:boolean;full?:boolean;now:number;calendar?:boolean}){
  const [past,setPast]=useState(false);
  const items = calendar ? (past ? data?.events.filter(e=>e.ts<=now).reverse() : data?.events.filter(e=>e.ts>now)) : data?.news;
  const count=full?items?.length:calendar?2:3;
  return <section className="card event-card">
    <div className="card-heading">{calendar?<CalendarClock/>:<Newspaper/>}<h2>{calendar?"Economic calendar":"Bitcoin news"}</h2>
      {!full && <a className="more" href="#news">View all <ArrowRight/></a>}
      {calendar&&full&&<div className="mini-switch"><button aria-pressed={!past} onClick={()=>setPast(false)}>Upcoming</button><button aria-pressed={past} onClick={()=>setPast(true)}>Past</button></div>}
    </div>
    {!data||(data.refreshing&&!items?.length)?<Empty failed={failed}/>:<EventList items={items?.slice(0,count)??[]}/>}
    {data && !data.refreshing && data.feeds.some(f=>f.status!=="ok" && /^(US |Federal)/.test(f.source)===calendar) &&
      <small className="tone-warn-text">Partial coverage · Some sources unavailable</small>}
    {full&&<p className="source-note">{calendar?"Selected US release times. Check the linked agency for changes and results.":"Headlines from the last 72 hours. Chart pins mark publication times, which may differ from when events happened."}</p>}
  </section>;
}
