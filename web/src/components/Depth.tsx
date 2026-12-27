import { useState } from "react";
import { AudioLines, BookOpen, ChartNoAxesCombined, ChevronDown, Radio } from "lucide-react";
import type { BookState, DepthProfile, TradeTape } from "../../../shared/types";
import { fmtAgeMs, fmtNum, fmtPrice, fmtSigned, fmtUsd } from "../lib/format";

import { side, type Bin } from "../../../shared/depth";

const qtyText=(n:number)=>n===0?"—":n<.001?"<0.001":fmtNum(n,3);
type Props={book:BookState|null;tape:TradeTape|null;offset:number;now:number};
export function FlowSummary({book,tape}:Props){
  const p=book?.profile;
  const bids=p?.bids.slice(0,20).reduce((a,b)=>a+b,0)??0;
  const asks=p?.asks.slice(0,20).reduce((a,b)=>a+b,0)??0;
  const net=tape?tape.buys-tape.sells:0;
  return <div className="flow-summary">
    <AudioLines size={17}/>
    {p?<span>Within $100 <b className="buy">{fmtNum(bids)} BTC bid</b> <span>vs</span> <b className="sell">{fmtNum(asks)} BTC offered</b></span>:<span>Depth offline</span>}
    {tape?<span>{tape.partial?"Partial · ":""}{tape.seconds}s of fills <b className={net>=0?"buy":"sell"}>
      {Math.abs(net)<.001?"Balanced within 0.001 BTC":(net>0?"Buyers":"Sellers")+" led by "+fmtNum(Math.abs(net),3)+" BTC"}</b></span>:<span>Waiting for recent trades</span>}
  </div>;
}
export function Ladder({book,offset,now,highlight}:Props & {highlight:(p:number|null)=>void}){
  const [step,group]=useState(5);
  const increments=[5,10,25,0];
  const get=(bid:boolean)=>{
    if(!book?.profile)return [];
    if(step) return side(book.profile,bid,step,10);
    let total=0;
    return (bid?book.bids:book.asks).slice(0,10).map(({price,qty})=>({bid,price,qty,total:total+=qty}));
  };
  const bids=get(true),asks=get(false);
  const max=Math.max(.00000001,...[...bids,...asks].map(l=>l.qty));
  const row=({price,qty,bid,total}:Bin)=><div className={"dom-row "+(bid?"buy":"sell")} key={price}
      onPointerEnter={()=>highlight(price)} onPointerMove={()=>highlight(price)} onPointerLeave={()=>highlight(null)}
      title={fmtNum(qty,8)+" BTC · "+fmtNum(total,5)+" BTC cumulative"}>
    <i style={{width:qty/max*100+"%"}}/><b>{fmtPrice(price+offset)}</b><span>{qtyText(qty)}</span><span>{qtyText(total)}</span>
  </div>;
  return <aside className="dom" aria-label="Coinbase level 2 order book" onPointerLeave={()=>highlight(null)}>
    <div className="dom-title"><BookOpen size={17}/><h2>Order book</h2><button aria-label="Change order book grouping"
      title="Cycle through $5, $10, $25 and exact prices" onClick={()=>group(increments[(increments.indexOf(step)+1)%increments.length]!)}>
      {step?"$"+step:"Exact"} <ChevronDown size={13}/></button></div>
    <div className="dom-head"><span>Price · USD</span><span>Size · BTC</span><span>Total · BTC</span></div>
    {book?.profile?<><div className="dom-side">{asks.reverse().map(row)}</div>
      <div className="touch" title="Best bid and offer"><b className="buy">{fmtPrice(book.bids[0]!.price+offset)}</b>
        <span>{fmtUsd(book.spread)} <small>spread</small></span><b className="sell">{fmtPrice(book.asks[0]!.price+offset)}</b></div>
      <div className="dom-side">{bids.map(row)}</div></>:<p className="book-off">Waiting for fresh Coinbase depth</p>}
    <div className="dom-end"><Radio size={14}/> Coinbase L2 <span>{book?fmtNum(book.levelCount,0)+" levels · "+fmtAgeMs(now-book.ts):"Offline"}</span></div>
  </aside>;
}

function Curve({profile,offset}:{profile:DepthProfile;offset:number}){
  const bids=side(profile,true,5,40), asks=side(profile,false,5,40);
  const max=Math.max(bids.at(-1)!.total,asks.at(-1)!.total,.00000001);
  const [hover,setHover]=useState<number|null>(null);
  const current=hover==null?null:hover<40?bids[39-hover]:asks[hover-40];
  return <div className="depth-curve">
    <svg viewBox="0 0 400 72" preserveAspectRatio="none" role="img" aria-label="Cumulative BTC available by price from the best quotes outward"
      onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();setHover(Math.floor((e.clientX-box.left)*80/box.width));}}
      onPointerLeave={()=>setHover(null)}>
      {[bids,asks].map((rows,i)=>{
        const x=i?201:199;
        const path="M"+x+" 71"+rows.map((r,j)=>" V"+(71-66*r.total/max)+" H"+(x+(j+1)*(i?4.95:-4.95))).join("");
        return <g key={i} className={i?"sell":"buy"}>
          <defs><linearGradient id={"dep"+i} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".45"/><stop offset="1" stopColor="currentColor" stopOpacity=".03"/></linearGradient></defs>
          <path d={path+" V71Z"} fill={"url(#dep"+i+")"}/>
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>
        </g>;
      })}
      {current&&hover!=null&&<path d={"M"+(hover*5+2.5)+" 0v72"} stroke="#fff" strokeDasharray="3 3"/>}
    </svg>
    <div><span className="buy">{fmtUsd(bids.at(-1)!.price+offset,0)}</span>
      <small>{current?fmtNum(current.total)+" BTC at "+fmtUsd(current.price+offset):"Cumulative BTC"}</small>
      <span className="sell">{fmtUsd(asks.at(-1)!.price+offset,0)}</span></div>
  </div>;
}

function Split({name,buy,sell,unit}:{name:string;buy:number;sell:number;unit:string}) {
  const pct=buy+sell?100*buy/(buy+sell):null;
  return <div className="split">
    <div><span>{name}</span><b className="buy">{pct==null?"—":fmtNum(pct,1)+"%"} {unit==="BTC"?"bids":"buys"}</b>
      <b className="sell">{pct==null?"—":fmtNum(100-pct,1)+"%"} {unit==="BTC"?"asks":"sells"}</b></div>
    {pct!=null&&<div className="split-bar"><i style={{width:pct+"%"}}/></div>}
  </div>;
}
export function FlowDeck({book,tape,offset,now}:Props) {
  const p=book?.profile;
  const bid=p?.bids.slice(0,20).reduce((a,b)=>a+b,0)??0;
  const ask=p?.asks.slice(0,20).reduce((a,b)=>a+b,0)??0;
  const delta=tape?tape.buys-tape.sells:null;
  return <div className="flow-deck">
    <section><h2><ChartNoAxesCombined/>Market depth <small>40 × $5 per side</small></h2>
      {p?<Curve profile={p} offset={offset}/>:<p>Depth unavailable</p>}</section>
    <section><h2><AudioLines/>Resting vs traded <small>Coinbase spot</small></h2>
      {p?<Split name="Book · $100" buy={bid} sell={ask} unit="BTC"/>:<p>Book offline</p>}
      {tape?<><Split name={"Fills · "+tape.seconds+"s"+(tape.partial?"*":"")} buy={tape.buys} sell={tape.sells} unit="fills"/>
        <div className="net-spot"><span>{tape.partial?"* Partial · ":""}Net aggressive volume</span><b className={(delta??0)>=0?"buy":"sell"}>{fmtSigned(delta,3)} BTC</b></div></>:<p>No recent trades</p>}</section>
    <section><h2><Radio/>Latest trades <small>UTC · price · BTC</small></h2>
      {tape?tape.recent.slice(0,4).map(f=><div key={f.id} className={"tape-print "+(f.buy?"buy":"sell")}
       title={fmtAgeMs(now-f.ts)+" ago · "+fmtNum(f.qty,8)+" BTC"}>
        <time>{new Date(f.ts).toISOString().slice(11,19)}</time><strong>{f.buy?"↗ Buy":"↘ Sell"}</strong>
        <b>{fmtPrice(f.price+offset)}</b><span>{qtyText(f.qty)}</span></div>):<p>Waiting for recent trades</p>}</section>
  </div>;
}
