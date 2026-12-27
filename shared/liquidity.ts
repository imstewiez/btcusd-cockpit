import type { DepthLevel, DepthProfile, DepthSample, LiquidityState, SpotDepth } from "./types";

export const VENUES = [
  ["Coinbase","USD","WS"], ["Kraken","USD","WS"], ["Bitstamp","USD","WS"],
  ["Bitfinex","USD","WS"], ["Crypto.com","USD","WS"], ["Gemini","USD","REST"],
  ["Binance","USDT","WS"], ["OKX","USDT","WS"], ["Bybit","USDT","WS"],
  ["Bitget","USDT","WS"], ["Gate","USDT","WS"], ["KuCoin","USDT","REST"], ["MEXC","USDT","REST"],
] as const;
export type Venue=typeof VENUES[number][0];
export type Scope=Venue|"All"|"USD"|"USDT";
export const SCOPES:Scope[]=["All","USD","USDT",...VENUES.map(([name])=>name)];
export const isTether=(v:string)=>VENUES.some(([name,currency])=>name===v&&currency==="USDT");
export const belongs=(name:string,scope:Scope)=>scope==="All"||scope===name||
  (scope==="USD"&&!isTether(name))||(scope==="USDT"&&isTether(name));

export function activeBooks(state:LiquidityState|undefined,scope:Scope,now:number) {
  if(!state||!Number.isFinite(state.ts)||now-state.ts>2000||state.ts>now+2000)return [];
  return Object.values(state.books).filter(b=>belongs(b.source,scope)&&now-b.ts<5000&&b.ts<=now+2000&&
    (!isTether(b.source)||(state.fx&&now-state.fx.ts<15000&&state.fx.ts<=now+2000&&Number.isFinite(state.fx.rate)&&state.fx.rate>0)));
}
export function atPrice(p:DepthProfile,price:number,bid:boolean) {
  const idx=(bid?p.bid-price:price-p.ask)/p.step;
  return (bid?p.bids:p.asks)[idx]??0;
}
export function parts(books:SpotDepth[],price:number,bid:boolean,step=5) {
  return books.map(b=>{
    let qty=0;
    for(let i=0;i<step;i+=5)qty+=atPrice(b.profile,price+(bid?i:-i),bid);
    return {name:b.source,qty};
  }).filter(x=>x.qty>0).sort((a,b)=>b.qty-a.qty);
}

function best(books:SpotDepth[],bid:boolean) {
  const sums=new Map<number,number>();
  for(const book of books)for(const l of bid?book.bids:book.asks){
    sums.set(l.price,(sums.get(l.price)??0)+l.qty);
  }
  return Array.from(sums,([price,qty]):DepthLevel=>({price,qty,usd:price*qty}))
    .sort((a,b)=>bid?b.price-a.price:a.price-b.price).slice(0,12);
}

// Sum at absolute prices. Independent venues may cross, so the composite
// has no executable spread and keeps both sides even at overlapping prices.
export function combine(books:SpotDepth[]):SpotDepth|null {
  if(!books.length)return null;
  if(books.length===1)return books[0]!;
  const bids=best(books,true),asks=best(books,false);
  const bid=Math.max(...books.map(b=>b.profile.bid)),ask=Math.min(...books.map(b=>b.profile.ask));
  function sum(isBid:boolean){
    const rows:number[]=[];
    for(const {profile:p} of books){
      const offset=(isBid?bid-p.bid:p.ask-ask)/5;
      const values=isBid?p.bids:p.asks;
      for(let i=0;i<values.length && i+offset<240;i++){
        const j=i+offset;
        rows[j]=(rows[j]??0)+values[i]!;
      }
    }
    return Array.from(rows,v=>v??0);
  }
  const mids=books.map(b=>b.mid).sort((a,b)=>a-b);
  const mid=books.find(b=>b.source==="Coinbase")?.mid??(mids[Math.floor((mids.length-1)/2)]!+mids[Math.floor(mids.length/2)]!)/2;
  return {source:books.length+" venues",ts:Math.min(...books.map(b=>b.ts)),mid,spread:null,
    levelCount:books.reduce((n,b)=>n+b.levelCount,0),bids,asks,profile:{bid,ask,bids:sum(true),asks:sum(false),step:5}};
}

export function near(book:SpotDepth,bid:boolean,radius=100){
  const p=book.profile;
  return (bid?p.bids:p.asks).reduce((sum,q,i)=>{
    const price=bid?p.bid-i*p.step:p.ask+i*p.step;
    return sum+(Math.abs(price-book.mid)<=radius?q:0);
  },0);
}

export function sample(book:SpotDepth,ts:number,venues:string):DepthSample{
  const {bid,ask,bids,asks,step}=book.profile;
  const strongest=(rows:number[],start:number,sign:number)=>rows.slice(0,100)
    .map((qty,i):[number,number]=>[start-sign*i*step,sign*Math.round(qty*1e8)/1e8])
    .filter(r=>r[1]!==0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,18);
  return {ts,venues,levels:[...strongest(bids,bid,1),...strongest(asks,ask,-1)]};
}
