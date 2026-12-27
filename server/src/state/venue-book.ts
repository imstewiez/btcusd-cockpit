import { crc32 } from "node:zlib";
import { isRecord } from "../normalize/parsers";
import type { SpotDepth } from "../../../shared/types";

export type Pair=[number,number];
export type Update={
  bids:Pair[];asks:Pair[];ts:number;snapshot:boolean;
  seq?:number;prior?:number;first?:number;checksum?:number;
};
export function numeric(x:unknown) {
  if(typeof x!=="number" && (typeof x!=="string"||!x.trim()))throw Error("Non-numeric field");
  const n=Number(x);
  if(!Number.isFinite(n))throw Error("Invalid number");
  return n;
}
export function sequence(x:unknown) {
  const n=numeric(x);
  if(!Number.isSafeInteger(n))throw Error("Invalid sequence");
  return n;
}
export function pairs(input:unknown):Pair[]{
  if(!Array.isArray(input))throw Error("Missing depth side");
  return input.map((v):Pair=>{
    if(Array.isArray(v))return [numeric(v[0]),numeric(v[1])];
    if(isRecord(v))return [numeric(v.price),numeric(v.qty??v.amount)];
    throw Error("Invalid price level");
  });
}

class Ladder {
  prices:number[]=[];
  sizes=new Map<number,number>();
  constructor(private sign:number){}
  apply(rows:Pair[],limit:number){
    const {prices,sizes}=this;
    for(const [p,q] of rows){
      const known=sizes.has(p);
      if(!known && !q)continue;
      if(!known||!q){
        let lo=0,hi=prices.length;
        while(lo<hi){
          const m=(lo+hi)>>>1;
          if(this.sign*(prices[m]!-p)<0)lo=m+1;else hi=m;
        }
        if(!q){prices.splice(lo,1);sizes.delete(p);continue;}
        prices.splice(lo,0,p);
      }
      sizes.set(p,q);
    }
    while(prices.length>limit)sizes.delete(prices.pop()!);
  }
  checksumText(digits:number) {
    const format=(v:number,n:number)=>v.toFixed(n).replace(".","").replace(/^0+/,"");
    return this.prices.slice(0,10).map(p=>format(p,digits)+format(this.sizes.get(p)!,8)).join("");
  }
  project(rate:number,bid:boolean){
    const convert=(p:number)=>Math.round(p*rate*1e8)/1e8;
    const edge=(p:number)=>(bid?Math.floor:Math.ceil)(convert(p)/5)*5;
    const start=edge(this.prices[0]!);
    const groups:number[]=[];
    for(const raw of this.prices){
      const i=Math.abs(start-edge(raw))/5;
      if(i>=240)break;
      groups[i]=(groups[i]??0)+this.sizes.get(raw)!;
    }
    const levels=this.prices.slice(0,12).map(p=>{
      const price=convert(p),qty=this.sizes.get(p)!;
      return {price,qty,usd:price*qty};
    });
    return {start,groups:Array.from(groups,q=>q?Math.round(q*1e8)/1e8:0),levels};
  }
}

/** One isolated market. A protocol fault invalidates both sides until a fresh snapshot. */
export class VenueBook {
  bids=new Ladder(-1);
  asks=new Ladder(1);
  ts=0;
  seq:number|undefined;
  constructor(readonly name:string,private limit:number){}
  reset(){
    this.bids=new Ladder(-1);this.asks=new Ladder(1);this.ts=0;this.seq=undefined;
  }
  ingest(u:Update){
    try{
      if(!Number.isFinite(u.ts)||u.ts<=0)throw Error("Invalid time");
      if(u.snapshot)this.reset();
      else {
        if(!this.ts)throw Error("Missing snapshot");
        if(u.first!=null && this.seq!=null && u.seq!=null && u.seq<=this.seq)return;
        if(u.prior!=null && u.prior!==this.seq)throw Error("Sequence gap");
        if(u.first!=null && (this.seq==null||u.first>this.seq+1))throw Error("Depth gap");
      }
      for(const rows of [u.bids,u.asks]){
        for(const [price,qty] of rows)if(!(price>0)||qty<0||!Number.isFinite(price*qty))throw Error("Bad size or price");
      }
      this.bids.apply(u.bids,this.limit);this.asks.apply(u.asks,this.limit);
      const bid=this.bids.prices[0],ask=this.asks.prices[0];
      if(!bid||!ask||bid>=ask)throw Error("Empty or crossed book");
      if(u.checksum!=null){
        const decimals=this.name==="FX"?5:1;
        const actual=crc32(this.asks.checksumText(decimals)+this.bids.checksumText(decimals));
        if(actual!==u.checksum)throw Error("Kraken checksum mismatch");
      }
      this.ts=u.ts;this.seq=u.seq;
    }catch(error){this.reset();throw error;}
  }
  mid(){
    return (this.bids.prices[0]!+this.asks.prices[0]!)/2;
  }
  view(rate:number):SpotDepth{
    const b=this.bids.project(rate,true),a=this.asks.project(rate,false);
    return {source:this.name,ts:this.ts,mid:this.mid()*rate,spread:a.levels[0]!.price-b.levels[0]!.price,
      bids:b.levels,asks:a.levels,levelCount:this.bids.prices.length+this.asks.prices.length,
      profile:{bid:b.start,ask:a.start,bids:b.groups,asks:a.groups,step:5}};
  }
}
