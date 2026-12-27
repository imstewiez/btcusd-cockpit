import { useEffect, useMemo, useState } from "react";
import { analyzeMarket, dayStats } from "../../shared/market";
import { TIMEFRAMES } from "../../shared/timeframes";
import type { Timeframe } from "../../shared/types";
import { Brand, TopBar, Ticker } from "./components/TopBar";
import { ChartPanel } from "./components/ChartPanel";
import { Levels, OrderFlow, Pulse } from "./components/Readout";
import { Drivers, Events } from "./components/Drivers";
import { MarketPulse } from "./components/MarketPulse";
import { BookDepthCard } from "./components/Positioning";
import { RegimeCard } from "./components/SideRail";
import { DetailDialog } from "./components/DetailDialog";
import { LiveMarkets } from "./components/LiveMarkets";
import { useCockpit } from "./hooks/useCockpit";
import { useContextData } from "./hooks/useContextData";
import { useNow } from "./hooks/useNow";
import type { Detail, Page, Reads } from "./lib/terminal";
import { sourceLive } from "./lib/fresh";

function route():Page {
  switch(location.hash){
    case "#derivatives":return "derivatives";
    case "#markets":return "markets";
    case "#news":return "news";
    default:return "terminal";
  }
}
const pages={
  derivatives:["Derivatives & depth","Check traded volume, open contracts, funding and options by venue. Liquidations show only the events captured."],
  markets:["Market drivers","Choose a market to compare its history with BTC. Session changes use the previous close. ETH uses 24 hours. Traditional markets are delayed."],
  news:["News & events","Compare headline times with BTC candles and track upcoming US releases. All times are UTC."],
};

export default function App() {
  const {snapshot:state,candles,vwap,connected,lastMessageAt,reconnectAttempt,dataVersion}=useCockpit();
  const now=useNow(1000);
  const context=useContextData();
  const [detail,open]=useState<Detail|null>(null);
  const [page,setPage]=useState(route);
  const [selected,choose]=useState<Timeframe|null>("M1");
  useEffect(()=>{
    function navigate(){setPage(route());open(null);window.scrollTo(0,0);}
    window.addEventListener("hashchange",navigate);
    return ()=>window.removeEventListener("hashchange",navigate);
  },[]);
  const {data}=context;
  const pins=useMemo(()=>data?[...data.news,...data.events.filter(item=>item.ts<=now)]:[],[data,Math.floor(now/60_000)]);
  const offset=state?.settings.mt5Offset.basis??0;
  const epoch=state?.serverTime??now;
  // Live trades update the open candle only. Recalculate closed studies at each
  // minute boundary and on a replacement snapshot or historical correction.
  const {reads,day}=useMemo(()=>({
    reads:Object.fromEntries(TIMEFRAMES.map(t=>[t,analyzeMarket(candles[t],t,epoch,offset)])) as Reads,
    day:dayStats(candles.M5,epoch,offset),
  }),[dataVersion,Math.floor(epoch/60000),offset]);
  if(!state) return <div className="boot"><Brand/><p>{reconnectAttempt?"Waiting for the local hub. Start Nexus to reconnect.":"Connecting to the local market feeds…"}</p></div>;
  const online=connected&&lastMessageAt!==null&&now-lastMessageAt<5000&&now-state.serverTime<5000;
  const live=online&&sourceLive(state,"coinbase_spot")&&state.reference?.kind==="spot";
  const tf=selected??state.settings.chartTf;
  const stats=live?day:null;
  const studies={tf,read:reads[tf],state,live,open};
  return <>
    <TopBar page={page} open={open} now={now} live={live} online={online} state={state}/>
    <div className="container">
      {!online?<p className="warning" role="alert">Hub disconnected or stalled. Live values are hidden until the connection recovers.</p>:
       !live&&<p className="warning" role="alert">Coinbase spot offline. {state.reference?"Reference switched to "+state.reference.source+".":"No fresh reference."} The chart only shows historical Coinbase trades.</p>}
      <Ticker state={state} online={online} stats={stats} open={open}/>
      {page!=="terminal"&&<div className="page-intro"><h2>{pages[page][0]}</h2><p>{pages[page][1]}</p></div>}
      {page==="terminal"&&<main className="workspace">
        <ChartPanel {...studies} reads={reads} hourly={candles.H1} online={online} rows={candles[tf]} vwap={vwap[tf]} events={pins} dataVersion={dataVersion} choose={choose}/>
        <aside className="readouts">
          <Pulse {...studies} reads={reads} choose={choose}/>
          <Levels {...studies}/>
        </aside>
        <Drivers {...context} open={open}/>
        {online?<OrderFlow state={state} open={open}/>:<section className="card">Order flow paused</section>}
        <Events {...context} now={now}/>
        <Events {...context} now={now} calendar/>
      </main>}
      {page==="derivatives"&&online&&<main className="deriv-layout">
        <MarketPulse state={state}/>
        <div className="side-rail"><RegimeCard tags={state.regimeTags}/><BookDepthCard state={state}/></div>
      </main>}
      {page==="markets"&&<main>{online&&<LiveMarkets state={state}/>}<Drivers {...context} open={open} full/></main>}
      {page==="news"&&<main className="news-layout">
        <Events {...context} now={now} full/>
        <Events {...context} now={now} calendar full/>
      </main>}
      <footer>
        <span>Nexus · Read-only market data · No order execution or financial advice</span>
        <span><button onClick={()=>open("feeds")}>Data sources</button> · <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">Lightweight Charts™ by TradingView</a></span>
      </footer>
    </div>
    {detail&&<DetailDialog {...studies} detail={detail} data={data} online={online} candles={candles} close={()=>open(null)}/>}
  </>;
}
