import { useState } from "react";
import { Activity, ArrowDown, ArrowRight, ArrowUp, ChevronsUpDown, CircleHelp, Info, Layers3, MoveRight, TrendingDown, TrendingUp, AudioLines, ScanLine } from "lucide-react";
import { TF_LABEL, TIMEFRAMES } from "../../../shared/timeframes";
import type { DashboardState, FlowWindowKey, Timeframe } from "../../../shared/types";
import { explainTrend, levelsFor, shift, trendNames } from "../lib/terminal";
import type { Open, Reads, Studies } from "../lib/terminal";
import { fmtPctSigned, fmtNum, fmtUsd, fmtUsdCompact, fmtUtcTime, toneClass } from "../lib/format";
import { flowFresh } from "../lib/fresh";

function Dial({ rsi }: { rsi: number | null }) {
  // All 45 ticks describe the RSI scale. The white needle alone encodes the reading.
  const colors = ["#ff586f","#fc7a67","#ffa567","#ffcd65","#e4e67e","#bbed72","#7eeb93","#41e4a3","#23d9ac"];
  return <div className="dial" title="RSI 14 · red to green spans 0 to 100. The midpoint is 50.">
    <svg viewBox="0 0 124 76" aria-hidden="true">
      {Array.from({ length: 45 }, (_,i) => <path key={i} d="M62 4v13"
        stroke={colors[Math.floor(i/5)]} strokeWidth="2.8" transform={"rotate(" + (-99 + 4.5*i) + " 62 62)"}/>)}
      <path d="M24 62a38 38 0 0 1 76 0" fill="none" stroke="#42474f" strokeWidth="1.5" strokeDasharray="1 5"/>
      {rsi !== null && <g transform={"rotate(" + (-99+1.98*rsi) + " 62 62)"}>
        <path d="M58 62 62 20l4 42z" fill="#f3f6f7"/><circle cx="62" cy="62" r="6" fill="#fff"/><circle cx="62" cy="62" r="3" fill="#252a2d"/>
      </g>}
    </svg>
    <div>RSI <strong>{fmtNum(rsi,1)}</strong></div>
  </div>;
}

const arrows = { up: TrendingUp, down: TrendingDown, mixed: MoveRight };
export function Pulse({ read, tf, live, open, reads, choose }: Studies & { reads: Reads; choose:(tf:Timeframe)=>void }) {
  const trend = live ? read.trend : null;
  const Trend = trend ? arrows[trend] : ChevronsUpDown;
  return <section className="card pulse">
    <div className="card-heading"><Activity/><h2>Market pulse</h2>
      <button className="subtle" onClick={()=>open("pulse")} aria-label="How market pulse works"><Info/></button>
      <span className="tag">{TF_LABEL[tf]}</span></div>
    <div className="pulse-content">
      <div><h3 className={"trend " + trend}><Trend/>{trend ? trendNames[trend] : "Waiting"}</h3>
        <p>{live ? explainTrend(read,tf) : "Spot updates paused. Trend readings will resume with fresh data."}</p>
      </div>
      <Dial rsi={live ? read.rsi : null}/>
    </div>
    <div className="trend-matrix" aria-label="Timeframe trends">
      {TIMEFRAMES.map(t=>{
        const dir=live ? reads[t].trend : null;
        const Icon=dir ? arrows[dir] : ChevronsUpDown;
        const label=TF_LABEL[t] + " · " + (dir ? trendNames[dir] : "Unavailable");
        return <button key={t} aria-label={label} aria-pressed={t===tf} title={label} className={dir ?? ""} onClick={()=>choose(t)}>
          {TF_LABEL[t]}<Icon/>
        </button>;
      })}
    </div>
  </section>;
}

export function Levels({ read, tf, state, live, open }: Studies) {
  const ref = live ? state.mt5Equivalent?.price : null;
  const [upper,lower]=levelsFor(read);
  const testing = ref && read.resistance && ref > read.resistance ? "above resistance" :
    ref && read.support && ref < read.support ? "below support" : null;
  const items = [upper, {name:"Session VWAP", value:shift(state.levels.vwap,state.settings.mt5Offset.basis),color:"#bf9bff"}, lower];
  return <section className="card levels">
    <div className="card-heading"><Layers3/><h2>Key levels</h2>
      <button className="more" onClick={()=>open("levels")}>View all <ArrowRight/></button></div>
    <div className="levels-list">
      {items.map(({name,value,color},i)=>{
        const price=live ? value : null;
        const pct = ref && price!=null ? (price/ref-1)*100 : null;
        const Icon=[ArrowUp,ScanLine,ArrowDown][i]!;
        return <div key={i} className="level">
          <span><Icon color={color} size={15}/>{name}</span><b>{fmtUsd(price)}</b>
          <small className={toneClass(pct)}>{fmtPctSigned(pct)}</small>
        </div>;
      })}
    </div>
    <button className="watch" onClick={()=>open("levels")}><span className="watch-dot"/>
      <span>{live && read.rangeHigh!=null && read.rangeLow!=null ?
        testing ? <><b className="live-test">Price is {testing}.</b> The {TF_LABEL[tf]} candle is still forming. A close back inside leaves the level intact.</> :
        <>A <b>{TF_LABEL[tf]}</b> close above <b>{fmtUsd(read.rangeHigh,2)}</b> or below <b>{fmtUsd(read.rangeLow,2)}</b> would break the 20-bar range.</> :
        "Waiting for a complete 20-bar range."}</span></button>
  </section>;
}

export function OrderFlow({ state, open }: { state: DashboardState; open: Open }) {
  const [key,setKey]=useState<FlowWindowKey>("5m");
  const w=state.flow.windows[key];
  const total=w.buyUsd+w.sellUsd;
  const buys=flowFresh(state)&&total>0 ? w.buyUsd/total*100 : null;
  return <section className="card order-flow">
    <div className="card-heading"><AudioLines/><h2>Order flow</h2>
      <button className="subtle" onClick={()=>open("flow")} aria-label="About order flow"><CircleHelp/></button>
      <div className="mini-switch">{(["1m","5m","15m"] as const).map(t=>
        <button key={t} aria-pressed={key===t} onClick={()=>setKey(t)}>{t}</button>)}</div></div>
    {buys===null ? <p>Waiting for fresh taker trades.</p> : <>
      <div className="flow-caption"><span className="tone-up">Buyers <b>{fmtNum(buys,1)}%</b></span>
        <span className="tone-down"><b>{fmtNum(100-buys,1)}%</b> Sellers</span></div>
      <div className="flow-split"><i style={{width:buys+"%"}}/><i style={{width:100-buys+"%"}}/></div>
      <div className="net"><span>{state.flow.healthSource.startsWith("binance")?"Binance":"Bybit"} · {w.ready ? key : "Partial "+Math.floor(w.coverageSec)+"s"}</span>
        <span>Net <b className={toneClass(w.deltaUsd)}>{fmtUsdCompact(w.deltaUsd,true)}</b></span>
      </div>
    </>}
  </section>;
}

export function PulseDetail({read:r,tf,live}:Studies) {
  if (!live || !r.closeTime) return <p>Fresh spot history is unavailable.</p>;
  return <div className="explain">
    <h3>{TF_LABEL[tf]} close · {fmtUtcTime(r.closeTime*1000,false)} · {fmtUsd(r.close)}</h3>
    <p>{explainTrend(r,tf)} An uptrend requires close &gt; EMA 20 &gt; EMA 50. A downtrend reverses that order. Other combinations are mixed.</p>
    <dl><dt>20-bar exponential average</dt><dd>{fmtUsd(r.ema20)}</dd>
      <dt>50-bar exponential average</dt><dd>{fmtUsd(r.ema50)}</dd>
      <dt>Relative strength (RSI 14)</dt><dd>{fmtNum(r.rsi,1)}</dd>
      <dt>Average true range (ATR 14)</dt><dd>{fmtUsd(r.atr)}</dd>
      <dt>Volume vs. prior 20-bar average</dt><dd>{r.volumeRatio===null?"—":fmtNum(r.volumeRatio,2)+"×"}</dd>
    </dl>
    <p>The gauge compares recent gains with losses. Above 50, gains outweigh losses. ATR measures the size of recent moves in dollars. Higher volume means more BTC changed hands. None of these measures predicts the next candle.</p>
    <p>Trend arrows use completed bars only. Each timeframe needs 50 consecutive candles. Select a timeframe to inspect the chart behind its arrow.</p>
  </div>;
}

export function LevelsDetail({read:r,tf,live,state}:Studies) {
  if (!live) return <p>Waiting for Coinbase spot to reconnect.</p>;
  const lv=state.levels;
  const adj=(v:number|null)=>fmtUsd(shift(v,state.settings.mt5Offset.basis));
  return <div className="explain">
    <h3>{TF_LABEL[tf]} · What would change the picture?</h3>
    {r.rangeHigh!=null && r.rangeLow!=null ? <>
      <p>The next close above <b>{fmtUsd(r.rangeHigh)}</b> would clear the high of the last 20 candles. A close below <b>{fmtUsd(r.rangeLow)}</b> would break their low. A move back inside before the candle closes leaves the range intact.</p>
      {r.rangeBreak && <p>The last finished candle closed <b>{r.rangeBreak}</b> the previous 20-bar range.</p>}
    </> : <p>Waiting for 20 complete bars.</p>}
    <dl><dt>Nearest resistance</dt><dd>{fmtUsd(r.resistance)}</dd><dt>Nearest support</dt><dd>{fmtUsd(r.support)}</dd>
      <dt>Session VWAP</dt><dd>{adj(lv.vwap)}</dd>
      <dt>Today’s high / low</dt><dd>{adj(lv.sessionHigh)} / {adj(lv.sessionLow)}</dd>
      <dt>Yesterday’s high / low</dt><dd>{adj(lv.previousDayHigh)} / {adj(lv.previousDayLow)}</dd>
      {state.settings.savedLevels.map(l=><div key={l.id}><dt>{l.label || "Saved level"} · MT5</dt><dd>{fmtUsd(l.price)}</dd></div>)}
    </dl>
    <p>Support and resistance mark turning points in the last 60 bars. Two lower highs or higher lows on each side confirm a pivot. A later close through it removes it. Where a pivot is missing, the chart labels the 20-bar extreme instead.</p>
    <p>VWAP weights each 5m bar’s typical price by BTC volume from midnight UTC. Distances use the current reference. A forming candle can cross a level before it closes.</p>
  </div>;
}
