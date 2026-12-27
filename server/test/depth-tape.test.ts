import { describe, expect, it } from "vitest";
import { OrderBookTracker } from "../src/state/book";
import { parseFill, SpotTape } from "../src/state/tape";
import { side } from "../../shared/depth";

const now = Date.parse("2026-12-27T00:02:00Z");
const match = (id:number,age:number,side="buy")=>({
  trade_id:id, product_id:"BTC-USD", side, size:"0.25", price:"50000.12", time:new Date(now-age).toISOString(),
});
describe("Coinbase Exchange prints",()=>{
  it("uses the opposite of the resting side and rejects ambiguous frames",()=>{
    expect(parseFill(match(2,0))?.buy).toBe(false);
    expect(parseFill(match(2,0,"sell"))?.buy).toBe(true);
    for(const bad of [{side:""},{trade_id:null},{product_id:"ETH-USD"},{time:"wrong"},{size:"Infinity"},{price:"-1"}])
      expect(parseFill({...match(1,0),...bad})).toBeNull();
  });
  it("deduplicates backfill and live trades and flags gaps",()=>{
    const tape=new SpotTape();
    for(const row of [match(1,61000),match(4,2000,"sell"),match(3,3500),match(4,2000,"sell")])tape.ingest(row,now);
    expect(tape.snapshot(now)).toMatchObject({buys:.25,sells:.25,partial:true});
    tape.ingest(match(2,4500),now);
    expect(tape.snapshot(now+500)).toMatchObject({buys:.25,sells:.5,partial:false});
    expect(tape.snapshot(now+60000).recent).toHaveLength(0);
  });
  it("keeps the largest captured fill per minute and expires history",()=>{
    const tape=new SpotTape();
    tape.ingest(match(2,500),now);
    tape.ingest({...match(1,2000),size:"2"},now);
    tape.ingest(match(3,0),now);
    expect(tape.snapshot(now).large.map(f=>f.id)).toEqual([1,3]);
    expect(tape.snapshot(now+3600001).large).toEqual([]);
  });
});
describe("displayed depth",()=>{
  it("groups outward on $5 boundaries, accumulates and removes canceled size",()=>{
    const book=new OrderBookTracker();
    book.applySnapshot({bids:[[101,2],[100,1],[99.9,1],[94,1]],asks:[[102,4],[105,1],[105.1,2]]},now);
    const p=book.getState(now)!.profile!;
    expect(p.bids.slice(0,3)).toEqual([3,1,1]);
    expect(p.asks.slice(0,2)).toEqual([5,2]);
    expect(side(p,true,10,2).map(r=>[r.price,r.qty,r.total])).toEqual([[100,3,3],[90,2,5]]);
    expect(side(p,false,10,2)[0]).toMatchObject({price:110,qty:7,total:7});
    book.applyChanges([{price:101,side:"bid",size:0}],now+1000);
    expect(book.getState(now+1000)?.profile?.bids[0]).toBe(1);
    expect(book.history).toHaveLength(1);
    expect(book.history[0]?.levels[0]).toEqual([100,3]);
    book.applyChanges([{price:100,side:"bid",size:5}],now+11000);
    book.getState(now+11000);
    expect(book.history.at(-1)?.levels[0]).toEqual([100,5]);
  });
  it("withholds inverted books",()=>{
    const book=new OrderBookTracker();
    book.applySnapshot({bids:[[110,1]],asks:[[109,1]]},now);
    expect(book.getState(now)).toBeNull();
    expect(book.history).toHaveLength(0);
  });
});
