import { useEffect, useRef, useState } from "react";
import { ChevronDown, Network, X } from "lucide-react";
import { activeBooks, belongs, near, VENUES } from "../../../shared/liquidity";
import type { Scope } from "../../../shared/liquidity";
import type { DepthSample, LiquidityState } from "../../../shared/types";
import { fmtAgeMs, fmtNum, fmtPrice } from "../lib/format";

export function useHeatmap(scope:Scope,enabled:boolean){
  const [data,setData]=useState<{scope:Scope;rows:DepthSample[]}|null>(null);
  useEffect(()=>{
    setData(null);
    if(!enabled)return;
    const controller=new AbortController();
    let since=0;
    let timer:number;
    async function read(){
      try{
        const res=await fetch("/api/depth-history?scope="+encodeURIComponent(scope)+"&since="+since,
          {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
        if(!res.ok)return;
        const batch:DepthSample[]=await res.json();
        if(controller.signal.aborted||!Array.isArray(batch))return;
        if(batch.length)since=batch.at(-1)!.ts;
        const start=Date.now()-7200_000;
        setData(prev=>({scope,rows:[...(prev?.scope===scope?prev.rows:[]),...batch].filter(s=>s.ts>start).slice(-720)}));
      }catch{ /* Only observations returned by the hub may be displayed. */ }
      finally{if(!controller.signal.aborted)timer=window.setTimeout(read,5000);}
    }
    void read();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[scope,enabled]);
  return data?.scope===scope?data.rows:undefined;
}

interface Props {scope:Scope; choose:(s:Scope)=>void; grid?:LiquidityState; now:number}
export function SpotVenues({scope,choose,grid,now}:Props){
  const [open,toggle]=useState(false);
  const el=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    function dismiss(e:PointerEvent){if(!el.current?.contains(e.target as Node))toggle(false);}
    function key(e:KeyboardEvent){if(e.key==="Escape")toggle(false);}
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("keydown",key);
    return ()=>{document.removeEventListener("pointerdown",dismiss);document.removeEventListener("keydown",key);};
  },[]);
  const groups=["All","USD","USDT"] as const;
  const single=!groups.some(k=>k===scope);
  const rows=activeBooks(grid,"All",now);
  const fx=grid?.fx&&now-grid.fx.ts<15000&&now-grid.ts<=2000?grid.fx:null;
  function select(s:Scope){choose(s);toggle(false);}
  return <div className="spot-venues" ref={el}>
    <strong><Network size={17}/>Spot depth</strong>
    <div className="scope-tabs">
      {groups.map(key=>{
        const count=rows.filter(b=>belongs(b.source,key)).length;
        const total=VENUES.filter(([name])=>belongs(name,key)).length;
        return <button key={key} aria-pressed={scope===key} onClick={()=>select(key)}
          title={key==="All"?"All fresh spot books in USD":key==="USD"?"Native USD books only":"USDT books converted at the live Kraken USDT/USD midpoint"}>
          {key==="All"?"All":key==="USD"?"USD":"USDT → USD"} <b className={count<total?"incomplete":""}>{count}/{total}</b></button>;
      })}
      <button className="scope-trigger" aria-pressed={single} aria-expanded={open} aria-label="Choose an exchange" onClick={()=>toggle(!open)}>
        {single?scope:"Exchange"} <ChevronDown size={14}/></button>
    </div>
    <small title="Conversion rate from Kraken's USDT/USD book">USDT/USD <b>{fx?fmtNum(fx.rate,6):"Unavailable"}</b></small>
    <small>Candles &amp; fills <b>Coinbase</b></small>
    {open&&<div className="scope-menu">
      <header><h2>Spot exchanges</h2><button aria-label="Close exchanges" onClick={()=>toggle(false)}><X size={17}/></button></header>
      <div className="venue-row"><span>Exchange</span><span>Pair</span><span>Mid · USD</span><span>Bid BTC</span><span>Ask BTC</span><span>Age</span></div>
      {VENUES.map(([name,unit,kind])=>{
        const row=rows.find(b=>b.source===name);
        return <button key={name} className="venue-row" aria-pressed={scope===name} onClick={()=>select(name)}
          title={kind==="REST"?"Public snapshots polled every two seconds plus network time":"WebSocket depth stream"}>
          <span><i className={row?"on":""}/>{name}{kind==="REST"&&<em>poll</em>}</span><span>{unit}</span>
          {row?<><span>{fmtPrice(row.mid)}</span><span className="buy">{fmtNum(near(row,true),1)}</span>
            <span className="sell">{fmtNum(near(row,false),1)}</span><span>{fmtAgeMs(now-row.ts)}</span></>:
            <span className="missing">{grid?.excluded[name]??"Waiting"}</span>}
        </button>;
      })}
      <p>Choose an exchange to isolate its book and heatmap. Sizes cover visible orders within $100 of each midpoint. Coverage varies by venue. Polled snapshots update about every 2–3 seconds.</p>
    </div>}
  </div>;
}
