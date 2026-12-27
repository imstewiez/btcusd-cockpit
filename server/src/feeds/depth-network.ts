import { SCOPES, VENUES, activeBooks, combine, isTether, sample } from "../../../shared/liquidity";
import type { Scope, Venue } from "../../../shared/liquidity";
import type { BookState, DepthSample, LiquidityState } from "../../../shared/types";
import { createLogger, errorMessage } from "../logger";
import { isRecord, parseJson } from "../normalize/parsers";
import { VenueBook, numeric, pairs, sequence } from "../state/venue-book";
import type { Pair, Update } from "../state/venue-book";
import { ReconnectingWs } from "../ws-client";

type Market=Venue|"FX";
const logger=createLogger("depth");
const kraken=(symbol:string,depth:number)=>({method:"subscribe",params:{channel:"book",symbol:[symbol],depth}});
const streams:[Market,number,string,unknown][]=[
  ["Kraken",500,"wss://ws.kraken.com/v2",kraken("BTC/USD",500)],
  ["FX",10,"wss://ws.kraken.com/v2",kraken("USDT/USD",10)],
  ["Bitstamp",100,"wss://ws.bitstamp.net",{event:"bts:subscribe",data:{channel:"order_book_btcusd"}}],
  ["Bitfinex",100,"wss://api-pub.bitfinex.com/ws/2",{event:"subscribe",channel:"book",symbol:"tBTCUSD",prec:"P0",freq:"F0",len:"100"}],
  ["Crypto.com",50,"wss://stream.crypto.com/exchange/v1/market",{id:12,method:"subscribe",params:{
    channels:["book.BTC_USD.50"],book_subscription_type:"SNAPSHOT",book_update_frequency:500}}],
  ["Bybit",1000,"wss://stream.bybit.com/v5/public/spot",{op:"subscribe",args:["orderbook.1000.BTCUSDT"]}],
  ["Binance",5000,"wss://stream.binance.com:443/ws/btcusdt@depth@100ms",null],
  ["OKX",400,"wss://ws.okx.com:443/ws/v5/public",{op:"subscribe",args:[{channel:"books",instId:"BTC-USDT"}]}],
  ["Bitget",500,"wss://ws.bitget.com/v2/ws/public",{op:"subscribe",args:[{instType:"SPOT",channel:"books",instId:"BTCUSDT"}]}],
  ["Gate",100,"wss://api.gateio.ws/ws/v4/",{channel:"spot.order_book",event:"subscribe",payload:["BTC_USDT","100","100ms"]}],
];
const rest:[Market,number,string][]=[
  ["KuCoin",100,"https://api.kucoin.com/api/v1/market/orderbook/level2_100?symbol=BTC-USDT"],
  ["MEXC",500,"https://api.mexc.com/api/v3/depth?symbol=BTCUSDT&limit=500"],
  ["Gemini",100,"https://api.gemini.com/v1/book/btcusd?limit_bids=100&limit_asks=100"],
];
const binanceSeed="https://api.binance.com/api/v3/depth?symbol=BTCUSDT&limit=1000";
function record(v:unknown){
  if(!isRecord(v))throw Error("Missing depth payload");
  return v;
}
function first(v:unknown){
  if(!Array.isArray(v)||v.length!==1)throw Error("Unexpected depth frame");
  return record(v[0]);
}
function update(row:Record<string,unknown>,ts:number,snapshot=true):Update{
  return {bids:pairs(row.bids??row.b),asks:pairs(row.asks??row.a),ts,snapshot};
}

export function parseDepth(name:Market,msg:unknown,now:number,channel?:number):Update|null{
  if(name==="Bitfinex"&&Array.isArray(msg)){
    if(msg[0]!==channel||channel==null)throw Error("Wrong channel");
    const seq=sequence(msg[2]);
    const bids:Pair[]=[],asks:Pair[]=[];
    if(msg[1]!=="hb"){
      if(!Array.isArray(msg[1]))throw Error("Expected bulk updates");
      for(const row of msg[1]){
        if(!Array.isArray(row))throw Error("Invalid Bitfinex level");
        const amount=numeric(row[2]),count=sequence(row[1]);
        if(!amount||count<0)throw Error("Invalid Bitfinex amount");
        (amount>0?bids:asks).push([numeric(row[0]),count?Math.abs(amount):0]);
      }
    }
    return {snapshot:seq===1,seq,prior:seq-1,bids,asks,ts:now};
  }
  if(!isRecord(msg))return null;
  if(msg.event==="error"||msg.event==="bts:request_reconnect"||msg.success===false)throw Error("Subscription rejected");
  if(name==="FX"||name==="Kraken"){
    if(msg.channel!=="book")return null;
    const d=first(msg.data);
    if(d.symbol!==(name==="FX"?"USDT/USD":"BTC/USD"))throw Error("Wrong Kraken pair");
    return {...update(d,Date.parse(String(d.timestamp)),msg.type==="snapshot"),checksum:sequence(d.checksum)};
  }
  if(name==="Bitstamp"&&msg.channel==="order_book_btcusd"&&msg.event==="data"){
    const d=record(msg.data);
    return update(d,Math.floor(numeric(d.microtimestamp)/1000));
  }
  if(name==="Crypto.com"&&msg.method==="subscribe"&&msg.result){
    const r=record(msg.result);
    if(r.subscription!=="book.BTC_USD.50"||r.instrument_name!=="BTC_USD")return null;
    const d=first(r.data);
    return update(d,numeric(d.t));
  }
  if(name==="Gate"&&msg.channel==="spot.order_book"&&msg.event==="update"){
    const d=record(msg.result);
    if(d.s!=="BTC_USDT")return null;
    return update(d,numeric(d.t));
  }
  if(name==="Binance"&&msg.s==="BTCUSDT"&&msg.e==="depthUpdate"){
    return {...update(msg,numeric(msg.E),false),seq:sequence(msg.u),first:sequence(msg.U)};
  }
  if(name==="Bybit"&&msg.topic==="orderbook.1000.BTCUSDT"){
    const d=record(msg.data);
    if(d.s!=="BTCUSDT")return null;
    const seq=sequence(d.u);
    return {...update(d,numeric(msg.ts),msg.type==="snapshot"),seq,prior:seq-1};
  }
  if((name==="OKX"||name==="Bitget")&&msg.action){
    const okx=name==="OKX",arg=record(msg.arg);
    if(arg.channel!=="books"||arg.instId!==(okx?"BTC-USDT":"BTCUSDT"))return null;
    const d=first(msg.data);
    return {...update(d,numeric(d.ts),msg.action==="snapshot"),seq:sequence(okx?d.seqId:d.seq),
      prior:sequence(okx?d.prevSeqId:d.pseq)};
  }
  return null;
}

async function fetchSnapshot(url:string){
  const ts=Date.now();
  const response=await fetch(url,{signal:AbortSignal.timeout(4500),headers:{Accept:"application/json"}});
  if(!response.ok){await response.body?.cancel();throw Error("HTTP "+response.status);}
  const data=record(await response.json());
  const server=Date.parse(response.headers.get("date")??"");
  const age=Number(response.headers.get("age")??0)*1000;
  return {data,ts:Math.min(ts-age,Number.isFinite(server)?server:ts)};
}

export class DepthNetwork {
  private books=new Map<Market,VenueBook>();
  private streams:ReconnectingWs[]=[];
  private timers=new Set<NodeJS.Timeout>();
  private stopped=false;
  private history=new Map<string,DepthSample[]>();
  private lastSample=0;
  private latest?:LiquidityState;
  private pushed=0;

  start(){
    for(const [name,limit,url,subscription] of streams)this.connect(name,limit,url,subscription);
    for(const [name,limit,url] of rest)this.poll(name,limit,url);
  }
  stop(){
    this.stopped=true;
    for(const timer of this.timers)clearTimeout(timer);
    this.timers.clear();
    for(const ws of this.streams)ws.stop();
    this.books.clear();
  }
  private connect(name:Market,limit:number,url:string,subscription:unknown){
    const book=new VenueBook(name,limit);
    this.books.set(name,book);
    let channel:number|undefined,received=0;
    let pending:Update[]=[];
    let minBid=0,maxAsk=Infinity;
    let keepalive:NodeJS.Timeout|undefined;
    const clear=()=>{
      if(keepalive){clearInterval(keepalive);this.timers.delete(keepalive);}
      book.reset();pending=[];channel=undefined;
    };
    const ws=new ReconnectingWs({
      name:"spot-"+name,url,logger,minBackoffMs:name==="Binance"?6000:3500,maxBackoffMs:60000,
      rotationMs:name==="Binance"?600000:6*3600000,
      onOpen:socket=>{
        clear();
        received=Date.now();
        const send=(v:unknown)=>{if(socket.readyState===1)socket.send(JSON.stringify(v));};
        if(name==="Bitfinex")send({event:"conf",flags:65536+536870912});
        if(name==="Gate")send({...record(subscription),time:Math.floor(received/1000)});
        else if(name==="Crypto.com")setTimeout(()=>send({...record(subscription),nonce:Date.now()}),1100).unref();
        else if(subscription)send(subscription);
        keepalive=setInterval(()=>{
          if(Date.now()-received>30000){socket.terminate();return;}
          if(name==="Bybit")send({op:"ping"});
          if((name==="OKX"||name==="Bitget")&&socket.readyState===1)socket.send("ping");
        },12000);
        this.timers.add(keepalive);
      },
      onClose:clear,
      onMessage:(raw,socket)=>{
        const now=Date.now();
        const m=parseJson(raw);
        if(isRecord(m)&&name==="Bitfinex"&&m.event==="subscribed"&&m.symbol==="tBTCUSD"){
          channel=sequence(m.chanId);return;
        }
        if(isRecord(m)&&name==="Crypto.com"&&m.method==="public/heartbeat"){
          ws.send({id:m.id,method:"public/respond-heartbeat"});return;
        }
        const fail=(e:unknown)=>{
          if(socket.readyState!==1)return;
          logger.warn(name+" depth resync: "+errorMessage(e));
          book.reset();socket.terminate();
        };
        try{
          const frame=parseDepth(name,m,now,channel);
          if(!frame||socket.readyState!==1)return;
          if(!frame.bids.length&&!frame.asks.length&&!frame.snapshot){
            // Sequence-only frames cannot refresh the age of an idle book.
            if(!book.ts)return;
            frame.ts=book.ts;
          }else received=now;
          if(name!=="Binance"){book.ingest(frame);return;}
          // Only count prices within the continuously known snapshot range.
          const apply=(d:Update)=>book.ingest({...d,bids:d.bids.filter(([p])=>p>=minBid),asks:d.asks.filter(([p])=>p<=maxAsk)});
          if(book.ts){apply(frame);return;}
          pending.push(frame);
          if(pending.length>100)throw Error("Snapshot timeout");
          if(pending.length!==1)return;
          void fetchSnapshot(binanceSeed).then(({data})=>{
            if(socket.readyState!==1)return;
            const seed=update(data,now);
            minBid=seed.bids.at(-1)![0];maxAsk=seed.asks.at(-1)![0];
            book.ingest({...seed,seq:sequence(data.lastUpdateId)});
            for(const change of pending)apply(change);
            pending=[];
          }).catch(fail);
        }catch(e){fail(e);}
      },
    });
    this.streams.push(ws);ws.start();
  }

  private poll(name:Market,limit:number,url:string){
    const book=new VenueBook(name,limit);
    this.books.set(name,book);
    let delay=2000;
    const run=async()=>{
      try{
        const {data,ts}=await fetchSnapshot(url);
        const row=name==="KuCoin"?record(data.data):data;
        book.ingest(update(row,name==="KuCoin"?numeric(row.time):ts));
        delay=2000;
      }catch{book.reset();delay=Math.min(delay*2,60000);}
      if(this.stopped)return;
      const timer=setTimeout(()=>{this.timers.delete(timer);void run();},delay);
      this.timers.add(timer);
    };
    void run();
  }

  state(now:number,coinbase:BookState|null,patch=false):LiquidityState|undefined{
    if(!this.latest||now-this.latest.ts>=500){
      const fx=this.books.get("FX");
      const rate=fx?.mid()??NaN;
      const grid:LiquidityState={ts:now,books:{},excluded:{},fx:fx&&now-fx.ts<15000&&fx.ts<=now+2000&&
        rate>0&&Number.isFinite(rate)?{rate,ts:fx.ts}:null};
      for(const [name] of VENUES){
        const src=this.books.get(name);
        const ts=name==="Coinbase"?coinbase?.ts:src?.ts;
        if(!ts||now-ts>=5000||ts>now+2000){grid.excluded[name]=ts?"Stale":"Waiting";continue;}
        if(isTether(name)&&!grid.fx){grid.excluded[name]="No FX";continue;}
        if(name==="Coinbase"&&coinbase?.profile){
          const {mid,spread,profile,levelCount,bids,asks}=coinbase;
          grid.books[name]={source:name,ts,mid,spread,profile,levelCount,bids,asks};
        }else if(src)grid.books[name]=src.view(isTether(name)?rate:1);
      }
      const mids=Object.values(grid.books).map(b=>b.mid).sort((a,b)=>a-b);
      if(mids.length>=3){
        const median=mids[Math.floor(mids.length/2)]!;
        for(const b of Object.values(grid.books))if(Math.abs(b.mid/median-1)>.01){
          grid.excluded[b.source]="Off market";delete grid.books[b.source];
        }
      }
      this.latest=grid;
      if(now-this.lastSample>=10000){
        this.lastSample=now;
        for(const scope of SCOPES){
          const rows=this.history.get(scope)??[];
          const books=activeBooks(grid,scope,now),combined=combine(books);
          if(combined)rows.push(sample(combined,now,books.map(b=>b.source).join(",")));
          while(rows.length&&rows[0]!.ts<=now-7200000)rows.shift();
          this.history.set(scope,rows);
        }
      }
    }
    if(patch){
      if(this.pushed===this.latest.ts)return;
      this.pushed=this.latest.ts;
    }
    return this.latest;
  }

  samples(scope:Scope,since:number){
    return (this.history.get(scope)??[]).filter(s=>s.ts>since);
  }
}
