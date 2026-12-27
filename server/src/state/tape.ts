import type { Fill, TradeTape } from "../../../shared/types";
import { isRecord } from "../normalize/parsers";
import { summarizeFills } from "../../../shared/pressure";

// Coinbase Exchange REST trades and WS matches both report the maker side.
export function parseFill(raw: unknown): Fill | null {
  if (!isRecord(raw) || (raw.side !== "buy" && raw.side !== "sell") ||
      (raw.product_id !== undefined && raw.product_id !== "BTC-USD")) return null;
  const ts = typeof raw.time === "string" ? Date.parse(raw.time) : NaN;
  const price = typeof raw.price === "string" ? Number(raw.price) : NaN;
  const qty = typeof raw.size === "string" ? Number(raw.size) : NaN;
  const id = raw.trade_id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id<=0 ||
      !Number.isFinite(ts) || !Number.isFinite(price*qty) || !(qty>0 && price>0)) return null;
  return {ts,price,qty,id,buy:raw.side==="sell"};
}

export class SpotTape {
  private archive=new Map<number,Fill>();
  private pruneAt=0;
  private fills = new Map<number,Fill>();
  private peaks = new Map<number,Fill>();
  private cache?: TradeTape;
  private computed = 0;
  private loading = false;
  private attempted = -Infinity;

  ingest(raw: unknown, now: number) {
    const f = parseFill(raw);
    if (!f || f.ts > now+2000 || now-f.ts>3600_000) return;
    if(now-f.ts<920000){
      this.archive.set(f.id,f);
      if(this.archive.size>150000)this.archive.delete(this.archive.keys().next().value!);
    }
    if(now>=this.pruneAt){
      for(const [id,item] of this.archive)if(now-item.ts>920000)this.archive.delete(id);
      this.pruneAt=now+10000;
    }
    const minute = Math.floor(f.ts/60000);
    if (f.qty > (this.peaks.get(minute)?.qty ?? 0)) this.peaks.set(minute,f);
    if (now-f.ts>65_000) return;
    this.fills.set(f.id,f);
    if (this.fills.size>20000) this.fills.delete(this.fills.keys().next().value!);
  }

  pressure(now:number,delta:(from:number,to:number)=>number|null){
    return summarizeFills([...this.archive.values()],now,delta);
  }

  snapshot(now:number): TradeTape {
    if (this.cache && now-this.computed<400) return this.cache;
    this.computed = now;
    const list: Fill[]=[];
    for (const f of this.fills.values()) {
      if (now-f.ts>65_000) this.fills.delete(f.id);
      else if (f.ts<=now) list.push(f);
    }
    for (const [k,f] of this.peaks) if (now-f.ts>3600_000) this.peaks.delete(k);
    list.sort((a,b)=>b.id-a.id);
    let buys=0, sells=0, partial=false;
    for (const [i,f] of list.entries()) {
      if (i && list[i-1]!.id-f.id!==1) partial=true;
      if (now-f.ts>60_000) break;
      if (f.buy) buys+=f.qty;
      else sells+=f.qty;
    }
    const seconds = list.length ? Math.min(60, Math.floor((now-list.at(-1)!.ts)/1000)) : 0;
    const window=list.filter(f=>now-f.ts<=60_000);
    this.cache={
      move:window.length?window[0]!.price-window.at(-1)!.price:undefined,
      large:[...this.peaks.values()].filter(f=>f.ts<=now).sort((a,b)=>a.ts-b.ts),
      recent:window.slice(0,10), buys, sells, seconds, partial:partial||seconds<60
    };
    return this.cache;
  }

  // Bounded backfill on subscription. Keep the stream independent of REST.
  async seed(base:string) {
    if (this.loading || Date.now()-this.attempted<30000) return;
    this.loading=true;
    this.attempted=Date.now();
    try {
      let after="";
      for (let i=0;i<5;i++) {
        const res = await fetch(base+"/products/BTC-USD/trades?limit=1000"+after,{signal:AbortSignal.timeout(8000)});
        if (!res.ok) { await res.body?.cancel(); return; }
        const data:unknown = await res.json();
        if (!Array.isArray(data)) return;
        const now = Date.now();
        for (const row of data) this.ingest(row,now);
        const oldest=parseFill(data.at(-1));
        const cursor=res.headers.get("cb-after");
        if (!oldest || now-oldest.ts>3600_000 || !cursor || !/^\d+$/.test(cursor)) return;
        after="&after="+cursor;
        await new Promise(resolve=>setTimeout(resolve,750));
      }
    } catch { /* Missing backfill leaves only captured WS matches. */ }
    finally { this.loading=false; }
  }
}
