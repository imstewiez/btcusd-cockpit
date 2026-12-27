import { useState } from "react";
import { AudioLines, BookOpen, ChartNoAxesCombined, ChevronDown, Radio } from "lucide-react";
import type { SpotDepth, TradeTape } from "../../../shared/types";
import { fmtAgeMs, fmtNum, fmtPrice, fmtSigned, fmtUsd } from "../lib/format";

import { near, parts } from "../../../shared/liquidity";
import { side, type Bin } from "../../../shared/depth";

const qtyText=(n:number)=>n===0?"—":n<.001?"<0.001":fmtNum(n,3);
type Props={book:SpotDepth|null;books:SpotDepth[];tape:TradeTape|null;offset:number;now:number};
export function FlowSummary({book,tape}:Props){
  const bids=book?near(book,true):0;
  const asks=book?near(book,false):0;
  const net=tape?tape.buys-tape.sells:0;
  return <div className="flow-summary">
    <AudioLines size={17}/>
    {book?<span title="Observed $5 price groups within $100 of the displayed depth reference">Within $100 <b className="buy">{fmtNum(bids)} BTC bid</b> <span>vs</span> <b className="sell">{fmtNum(asks)} BTC offered</b></span>:<span>Depth offline</span>}
    {tape?<span>{tape.partial?"Partial · ":""}{tape.seconds}s Coinbase fills <b className={net>=0?"buy":"sell"}>
      {Math.abs(net)<.001?"Balanced within 0.001 BTC":(net>0?"Buyers":"Sellers")+" led by "+fmtNum(Math.abs(net),3)+" BTC"}</b></span>:<span>Waiting for recent trades</span>}
  </div>;
}
function contributors(books:SpotDepth[],price:number,bid:boolean,step:number){
  return parts(books,price,bid,step).map(p=>p.name+" "+fmtNum(p.qty,4)+" BTC").join(" · ");
}
export function Ladder({book,books,offset,now,highlight}:Props & {highlight:(p:number|null)=>void}){
  const [step,group]=useState(5);
  const multi=books.length>1;
  const increments=multi?[5,10,25]:[5,10,25,0];
  const size=step||5;
  const center=book?Math.round(book.mid/size)*size:0;
  const matrix=multi?Array.from({length:21},(_,i)=>{
    const price=center+(10-i)*size;
    const qty=(bid:boolean)=>parts(books,price,bid,size).reduce((a,b)=>a+b.qty,0);
    return {price,b:qty(true),a:qty(false)};
  }):[];
  const peak=Math.max(.00000001,...matrix.flatMap(r=>[r.a,r.b]));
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
  return <aside className="dom" aria-label="Spot level 2 order book" onPointerLeave={()=>highlight(null)}>
    <div className="dom-title"><BookOpen size={17}/><h2>Order book</h2><button aria-label="Change order book grouping"
      title={multi?"Cycle $5, $10 and $25 groups":"Cycle $5, $10, $25 and individual levels"} onClick={()=>group(increments[(increments.indexOf(step)+1)%increments.length]!)}>
      {multi||step?"$"+size:"Exact"} <ChevronDown size={13}/></button></div>
    {multi?<><div className="matrix-head"><span className="buy">Bids · BTC</span><span>Price · USD</span><span className="sell">Asks · BTC</span></div>
      <div className="matrix">
        {matrix.map(({price,b,a})=><div key={price} className={"price-row"+(price===center?" center":"")}
          onPointerEnter={()=>highlight(price)} onPointerLeave={()=>highlight(null)}
          title={["Bids   "+(contributors(books,price,true,size)||"—"),"Asks   "+(contributors(books,price,false,size)||"—")].join("\n")}>
          <div className="buy">{b>0&&<i style={{width:b/peak*100+"%"}}/>}<span>{qtyText(b)}</span></div>
          <b>{fmtPrice(price+offset)}</b>
          <div className="sell">{a>0&&<i style={{width:a/peak*100+"%"}}/>}<span>{qtyText(a)}</span></div>
        </div>)}
      </div>
      <div className="matrix-ref" title="Reference for grouping. Prices across independent exchanges can overlap.">
        {books.some(b=>b.source==="Coinbase")?"Coinbase":"Median"} mid <b>{fmtPrice(book!.mid+offset)}</b>
      </div></>:<>
    <div className="dom-head"><span>Price · USD</span><span>Size · BTC</span><span>Total · BTC</span></div>
    {book?.profile?<><div className="dom-side">{asks.reverse().map(row)}</div>
      <div className="touch" title="Best bid and offer"><b className="buy">{fmtPrice(book.bids[0]!.price+offset)}</b>
        <span>{fmtUsd(book.spread)} <small>spread</small></span><b className="sell">{fmtPrice(book.asks[0]!.price+offset)}</b></div>
      <div className="dom-side">{bids.map(row)}</div></>:<p className="book-off">Waiting for fresh depth</p>}</>}
    <div className="dom-end"><Radio size={14}/> {book?.source??"Spot"} <span title="Number of source levels and age of the oldest contributing book">{book?fmtNum(book.levelCount,0)+" levels · "+fmtAgeMs(now-book.ts):"Offline"}</span></div>
  </aside>;
}

function Curve({book,offset}:{book:SpotDepth;offset:number}){
  const profile=book.profile;
  const center=Math.round(book.mid/5)*5;
  const [hover,setHover]=useState<number|null>(null);
  const rows=Array.from({length:81},(_,i)=>{
    const price=center+(i-40)*5;
    const total=(bid:boolean)=>{
      const edge=bid?profile.bid:profile.ask;
      const i=(bid?edge-price:price-edge)/5;
      const values=bid?profile.bids:profile.asks;
      if(i>=values.length)return null;
      return i<0?0:values.slice(0,i+1).reduce((a,b)=>a+b,0);
    };
    return {price,bid:total(true),ask:total(false)};
  });
  const max=Math.max(...rows.flatMap(r=>[r.bid??0,r.ask??0]),.00000001);
  const current=hover==null?null:rows[hover];
  return <div className="depth-curve">
    <svg viewBox="0 0 400 72" preserveAspectRatio="none" role="img" aria-label="Cumulative bids and asks at USD prices around the reference"
      onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();setHover(Math.round((e.clientX-box.left)*80/box.width));}}
      onPointerLeave={()=>setHover(null)}>
      {(["bid","ask"] as const).map((field,i)=>{
        const points=rows.flatMap((r,j)=>r[field]==null?[]:[{x:j*5,y:71-66*r[field]/max}]);
        if(!points.length)return null;
        if(!i)points.reverse();
        const path="M"+points[0]!.x+" 71"+points.map(({x,y})=>" H"+x+" V"+y).join("");
        return <g key={i} className={i?"sell":"buy"}>
          <defs><linearGradient id={"dep"+i} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".45"/><stop offset="1" stopColor="currentColor" stopOpacity=".03"/></linearGradient></defs>
          <path d={path+" V71Z"} fill={"url(#dep"+i+")"}/>
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>
        </g>;
      })}
      {current&&hover!=null&&<path d={"M"+hover*5+" 0v72"} stroke="#fff" strokeDasharray="3 3"/>}
    </svg>
    <div>{current?<><span className="buy">{fmtNum(current.bid)} bid</span><small>{fmtUsd(current.price+offset)}</small>
      <span className="sell">{fmtNum(current.ask)} ask</span></>:<>
      <span className="buy">{fmtUsd(center-200+offset,0)}</span><small>Cumulative BTC</small>
      <span className="sell">{fmtUsd(center+200+offset,0)}</span></>}</div>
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
  const bid=book?near(book,true):0;
  const ask=book?near(book,false):0;
  const delta=tape?tape.buys-tape.sells:null;
  return <div className="flow-deck">
    <section><h2><ChartNoAxesCombined/>Market depth <small>{book?.source??"Offline"} · $5</small></h2>
      {book?<Curve book={book} offset={offset}/>:<p>Depth unavailable</p>}</section>
    <section><h2><AudioLines/>Resting vs traded <small>Fills · Coinbase</small></h2>
      {book?<Split name="Book · $100" buy={bid} sell={ask} unit="BTC"/>:<p>Book offline</p>}
      {tape?<><Split name={"Fills · "+tape.seconds+"s"+(tape.partial?"*":"")} buy={tape.buys} sell={tape.sells} unit="fills"/>
        <div className="net-spot"><span>{tape.partial?"* Partial · ":""}Net aggressive volume</span><b className={(delta??0)>=0?"buy":"sell"}>{fmtSigned(delta,3)} BTC</b></div></>:<p>No recent trades</p>}</section>
    <section><h2><Radio/>Coinbase trades <small>UTC · price · BTC</small></h2>
      {tape?tape.recent.slice(0,4).map(f=><div key={f.id} className={"tape-print "+(f.buy?"buy":"sell")}
       title={fmtAgeMs(now-f.ts)+" ago · "+fmtNum(f.qty,8)+" BTC"}>
        <time>{new Date(f.ts).toISOString().slice(11,19)}</time><strong>{f.buy?"↗ Buy":"↘ Sell"}</strong>
        <b>{fmtPrice(f.price+offset)}</b><span>{qtyText(f.qty)}</span></div>):<p>Waiting for recent trades</p>}</section>
  </div>;
}
