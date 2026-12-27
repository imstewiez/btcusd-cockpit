import {expect, it, vi} from "vitest";
import {WebSocketServer} from "ws";
import {once} from "node:events";
import {ReconnectingWs} from "../src/ws-client";
import {HealthRegistry} from "../src/state/health";
import {Hub} from "../src/hub";
import {CoinbaseBookFeed} from "../src/feeds/coinbase";
import {BinanceFeed} from "../src/feeds/binance";

const logger={debug(){},info(){},warn(){},error(){}};
it("reconnects a responsive socket that no longer produces market observations",async()=>{
  const server=new WebSocketServer({host:"127.0.0.1",port:0});
  await once(server,"listening");
  const address=server.address();
  if(!address||typeof address==="string")throw new Error();
  let opens=0;
  let reason="";
  const client=new ReconnectingWs({name:"local",url:"ws://127.0.0.1:"+address.port,logger,
    protocolPingIntervalMs:50,minBackoffMs:25,onOpen:()=>{opens++;},
    lastDataAt:()=>opens<2?Date.now()-40000:Date.now(),onMessage(){},onClose:(_,r)=>{reason=r;}});
  try {
    client.start();
    await vi.waitFor(()=>expect(opens).toBeGreaterThanOrEqual(2),{timeout:3000});
    expect(reason).toBe("market data timeout");
  }finally{client.stop();server.close();}
});

it("requires a complete fresh Coinbase snapshot before incremental updates",()=>{
  const health=new HealthRegistry();
  health.register("coinbase_book","test",5000);
  const onUpdate=vi.fn();
  const feed=new CoinbaseBookFeed({health,logger,url:"",onSnapshot(){},onUpdate});
  const handle=(obj:unknown)=>(feed as unknown as {handle:(text:string)=>boolean}).handle(JSON.stringify(obj));
  const snapshot={product_id:"BTC-USD",type:"snapshot",bids:[["100","1"]],asks:[["101","2"]]};
  const change={type:"l2update",product_id:"BTC-USD",changes:[["buy","100","3"]],time:new Date().toISOString()};
  expect(handle(change)).toBe(false);
  expect(handle({...snapshot,asks:[["101","2"],["bad","1"]]})).toBe(false);
  expect(handle(snapshot)).toBe(true);
  expect(handle(change)).toBe(true);
  expect(handle({...change,time:new Date(Date.now()-60000).toISOString()})).toBe(false);
  expect(handle({...change,changes:[...change.changes,["buy","bad","2"]]})).toBe(false);
  expect(onUpdate).toHaveBeenCalledTimes(1);
});

it("ignores delayed executions and switches flow when marks continue but Binance trades stall",()=>{
  const hub=new Hub({logger,dbPath:":memory:"});
  const health=hub.health;
  const onAggTrade=vi.fn();
  const feed=new BinanceFeed({logger,url:"",symbol:"BTCUSDT",symbolLower:"btcusdt",health,onAggTrade,onMark(){},onLiquidation(){}});
  const trade=(ts:number)=>(feed as unknown as {handle:(text:string)=>void}).handle(JSON.stringify({e:"aggTrade",s:"BTCUSDT",p:"50000",q:"1",T:ts,m:false}));
  const flow=()=>(hub as unknown as {flowSource:()=>string|null}).flowSource();
  try{
    health.beat("binance");
    health.beat("bybit");
    expect(flow()).toBeNull();
    health.beat("bybit_trades");
    trade(Date.now()-60000);
    trade(Date.now()+60000);
    expect(flow()).toBe("bybit");
    trade(Date.now());
    expect(flow()).toBe("binance");
    expect(onAggTrade).toHaveBeenCalledTimes(1);
    health.beat("binance_trades",{receivedAt:Date.now()-6000});
    health.beat("binance");
    expect(flow()).toBe("bybit");
  }finally{hub.stop();}
});
