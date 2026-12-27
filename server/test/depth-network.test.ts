import { describe,it,expect } from "vitest";
import { parseDepth,DepthNetwork } from "../src/feeds/depth-network";
import { VenueBook, type Update } from "../src/state/venue-book";
import { activeBooks, combine, near, parts, sample } from "../../shared/liquidity";

const ts=100000;
const snap:Update={bids:[[101,1],[100,2],[98,1]],asks:[[103,4],[109,2]],snapshot:true,ts,seq:4};
function venue(name="Kraken",limit=500){
  const b=new VenueBook(name,limit);
  b.ingest(snap);
  return b;
}

describe("Exchange book continuity",()=>{
  it("trims depth, removes levels, rejects invalid and crossed updates",()=>{
    const b=venue("Bybit",2);
    b.ingest({ts,seq:5,prior:4,bids:[[101,0],[99,4]],asks:[[104,7]],snapshot:false});
    expect(b.bids.prices).toEqual([100,99]);
    expect(b.asks.prices).toEqual([103,104]);
    expect(()=>b.ingest({...snap,snapshot:false,bids:[[105,2]]})).toThrow();
    expect(b.ts).toBe(0);
    expect(()=>b.ingest({...snap,snapshot:false})).toThrow();
    expect(()=>b.ingest({...snap,bids:[[101,-1]]})).toThrow();
  });
  it("ignores Binance duplicates then requires a snapshot after a gap",()=>{
    const b=venue("Binance");
    b.ingest({...snap,snapshot:false,first:2,seq:4,bids:[[100,100]]});
    expect(b.bids.sizes.get(100)).toBe(2);
    b.ingest({...snap,snapshot:false,first:3,seq:8});
    expect(()=>b.ingest({...snap,snapshot:false,first:10,seq:11})).toThrow();
    expect(b.ts).toBe(0);
  });
  it("rejects a bad Kraken checksum or broken venue sequence",()=>{
    const b=venue();
    expect(()=>b.ingest({...snap,checksum:123})).toThrow(/checksum/);
    expect(()=>venue().ingest({...snap,snapshot:false,prior:3})).toThrow(/Sequence/);
  });
  it("checks venue identity and side encoding",()=>{
    expect(parseDepth("Bybit",{topic:"orderbook.1000.BTCUSDT",data:{s:"ETHUSDT"}},ts)).toBeNull();
    expect(parseDepth("Bitfinex",[12,[[100,1,1],[105,1,-2]],1],ts,12)).toMatchObject({snapshot:true,bids:[[100,1]],asks:[[105,2]]});
    expect(parseDepth("Bitfinex",[12,[[105,0,-1]],2],ts,12)?.asks).toEqual([[105,0]]);
    expect(parseDepth("OKX",{arg:{channel:"books",instId:"BTC-USDT"},action:"update",data:[{bids:[["100","0"]],asks:[],ts,prevSeqId:5,seqId:8}]},ts))
      .toMatchObject({snapshot:false,bids:[[100,0]],seq:8,prior:5});
    expect(()=>parseDepth("Bitstamp",{channel:"order_book_btcusd",event:"data",data:{microtimestamp:ts,bids:[["bad","1"]],asks:[]}},ts)).toThrow();
  });
});
describe("Venue aggregation",()=>{
  it("converts raw levels before grouping and keeps BTC quantities unchanged",()=>{
    const b=venue("Binance").view(.99);
    expect(b.profile.bid).toBe(95);
    expect(b.profile.bids[0]).toBe(4);
    expect(b.profile.asks[0]).toBe(4);
  });
  it("preserves overlapping sides at the same USD price without an executable spread",()=>{
    const a=venue("Coinbase").view(1),b=venue("Bitstamp").view(1.05);
    const book=combine([a,b])!;
    expect(book.spread).toBeNull();expect(book.mid).toBe(a.mid);
    expect(near(book,true)).toBe(8);expect(near(book,false)).toBe(12);
    expect(parts([a,b],105,true)[0]?.name).toBe("Bitstamp");
    const levels=sample(book,ts,"both").levels;
    expect(levels).toContainEqual([105,3]);expect(levels).toContainEqual([105,-4]);
    expect(combine([])).toBeNull();
  });
  it("separates scopes and drops old source or FX timestamps",()=>{
    const books={Kraken:venue().view(1),Binance:venue("Binance").view(1)};
    const data={books,ts,excluded:{},fx:{ts,rate:1}};
    expect(activeBooks(data,"All",ts)).toHaveLength(2);
    expect(activeBooks(data,"USDT",ts)).toEqual([books.Binance]);
    expect(activeBooks(data,"USD",ts)).toEqual([books.Kraken]);
    expect(activeBooks({...data,fx:null},"All",ts)).toEqual([books.Kraken]);
    expect(activeBooks({...data,fx:{ts:ts-15000,rate:1}},"USDT",ts)).toHaveLength(0);
    expect(activeBooks({...data,ts:ts+5000},"All",ts+5000)).toHaveLength(0);
  });
  it("never substitutes another venue for a missing selection",()=>{
    const net=new DepthNetwork();
    const data=net.state(ts,null)!;
    expect(data.books).toEqual({});expect(net.samples("Kraken",0)).toEqual([]);
    expect(net.state(ts,null,true)).toBe(data);
    expect(net.state(ts+10,null,true)).toBeUndefined();
  });
});
