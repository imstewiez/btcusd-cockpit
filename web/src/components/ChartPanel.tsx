import { useEffect, useRef, useState } from "react";
import { CandlestickChart, ChevronDown, Expand, Minimize, RotateCcw, SlidersHorizontal, Timer, Zap, Check, CalendarClock, ChartLine } from "lucide-react";
import { createChart, ColorType, CrosshairMode, LineStyle } from "lightweight-charts";
import type { Time, UTCTimestamp } from "lightweight-charts";
import type { Candle, Timeframe } from "../../../shared/types";
import { TF_LABEL, TF_SECONDS, TIMEFRAMES, floorToTimeframe } from "../../../shared/timeframes";
import { emaSeries } from "../../../shared/market";
import type { ContextEvent } from "../../../shared/context";
import { eventTime, levelsFor } from "../lib/terminal";
import type { Studies } from "../lib/terminal";
import { fmtCountdown, fmtNum, fmtPrice } from "../lib/format";
import { VenueStrip } from "./LiveMarkets";

type Props = Studies & {
  online:boolean;
  rows:Candle[]; vwap:(number|null)[]; dataVersion:number;
  events: ContextEvent[]; choose:(tf:Timeframe)=>void;
};
const layerNames={
  fast:"EMA 20",slow:"EMA 50",vwap:"Session VWAP",volume:"Volume",
  levels:"Support & resistance",days:"Today & yesterday",events:"News & releases",saved:"Saved levels",
};
type Layer=keyof typeof layerNames;
const colors={fast:"#ffbb62",slow:"#6cb1ff",vwap:"#bd97fc"};
const up="#24d8a1", down="#ff6079";
const utc=(n:number)=>n as UTCTimestamp;
const volume=(bar:Candle)=>({time:utc(bar.time),value:bar.volume,color:bar.close>=bar.open?"#207863":"#914254"});
const adjusted=(c:Candle,o:number)=>({time:utc(c.time),high:c.high+o,low:c.low+o,open:c.open+o,close:c.close+o});
function mountChart(el:HTMLDivElement) {
  const chart=createChart(el,{
    autoSize:true,
    layout:{ background:{type:ColorType.Solid,color:"#101317"},textColor:"#909aa8",fontFamily:"Inter, sans-serif",fontSize:11 },
    grid:{vertLines:{color:"#1c2026"},horzLines:{color:"#20252b"}},
    rightPriceScale:{borderVisible:false,scaleMargins:{top:0.11,bottom:0.23},minimumWidth:76},
    timeScale:{borderVisible:false,timeVisible:true,secondsVisible:false,rightOffset:6,barSpacing:10,minBarSpacing:2,lockVisibleTimeRangeOnResize:true},
    crosshair:{ mode:CrosshairMode.Normal,vertLine:{color:"#737e89",labelBackgroundColor:"#373e49"},horzLine:{color:"#737e89",labelBackgroundColor:"#373e49"} },
    localization:{locale:"en-US",timeFormatter:(t:Time)=>eventTime(Number(t)*1000),priceFormatter:fmtPrice},
    handleScroll:{vertTouchDrag:false,horzTouchDrag:true,mouseWheel:false,pressedMouseMove:true},
  });
  const vol=chart.addHistogramSeries({priceFormat:{type:"volume"},priceScaleId:"vol",priceLineVisible:false,lastValueVisible:false});
  vol.priceScale().applyOptions({scaleMargins:{top:0.83,bottom:0.012}});
  const candle=chart.addCandlestickSeries({
    upColor:up,downColor:down,wickUpColor:up,wickDownColor:down,borderVisible:false,
    priceLineStyle:LineStyle.Dashed,priceLineWidth:1,
  });
  const area=chart.addAreaSeries({visible:false,lineColor:up,topColor:"#31dfaa39",bottomColor:"#31dfaa00",lineWidth:2,priceLineStyle:LineStyle.Dashed});
  const line=(color:string)=>chart.addLineSeries({color,lineWidth:2,lastValueVisible:false,priceLineVisible:false,crosshairMarkerRadius:3});
  const fast=line(colors.fast),slow=line(colors.slow),vwap=line(colors.vwap);
  return {chart,vol,candle,area,fast,slow,vwap};
}
type Plot=ReturnType<typeof mountChart>;

function reset(plot:Plot,count:number) {
  if (!count) return;
  const scale=plot.chart.timeScale();
  const bars=Math.min(count,Math.max(28,Math.round(scale.width()/10.5)));
  plot.chart.priceScale("right").applyOptions({autoScale:true});
  scale.setVisibleLogicalRange({from:count-bars,to:count+Math.max(3,Math.round(bars*0.075))});
}
type Marker = {x:number; events:ContextEvent[]};
function locate(plot:Plot, rows:Candle[], tf:Timeframe, events:ContextEvent[]) {
  const markers:Marker[]=[];
  const scale=plot.chart.timeScale();
  const times = new Set(rows.map(c=>c.time));
  for (const e of [...events].sort((a,b)=>a.ts-b.ts)){
    const sec=floorToTimeframe(e.ts,tf)/1000;
    if (!times.has(sec)) continue;
    const px=scale.timeToCoordinate(utc(sec));
    if(px===null || px<27 || px>scale.width()-12) continue;
    const prev=markers.at(-1);
    if(prev && px-prev.x<30) prev.events.push(e);
    else markers.push({x:Math.round(px),events:[e]});
  }
  return markers;
}

export function ChartPanel(props:Props){
  const {state,tf,choose,read,live,rows,vwap,dataVersion,events,open}=props;
  const [layers,setLayers]=useState({fast:true,slow:true,vwap:true,levels:true,volume:true,days:false,saved:true,events:true});
  const [menu,setMenu]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [lineMode,setLineMode]=useState(false);
  const [error,setError]=useState(false);
  const [hover,setHover]=useState<number|null>(null);
  const [pins,setPins]=useState<Marker[]>([]);
  const [labels,setLabels]=useState<{y:number;name:string;color:string;value:number}[]>([]);
  const host=useRef<HTMLDivElement>(null);
  const menuRef=useRef<HTMLDivElement>(null);
  const plot=useRef<Plot|null>(null);
  const loaded=useRef<{tf:Timeframe;filled:boolean}|null>(null);
  const latest=useRef(props);
  latest.current=props;
  const offset=state.settings.mt5Offset.basis;
  const last=rows.at(-1);
  const boundary=floorToTimeframe(state.serverTime,tf);
  const delta=boundary+TF_SECONDS[tf]*1000-state.serverTime;
  const countdown=fmtCountdown(delta);
  const candle=hover==null?last:rows.find(c=>c.time===hover);
  const currentBar=last?.time===boundary/1000;
  const menuLayers=(Object.keys(layerNames) as Layer[]).filter(k=>
    (k!=="vwap" || tf!=="D1") && (k!=="saved" || state.settings.savedLevels.length>0));
  const studies=[["fast",read.ema20],["slow",read.ema50],["vwap",state.levels.vwap===null?null:state.levels.vwap+offset]] as const;

  useEffect(()=>{
    function escape(e:KeyboardEvent){
      if(e.key==="Escape" && !document.querySelector("dialog[open]")){
        if(menu) setMenu(false); else setExpanded(false);
      }
    }
    function outside(e:PointerEvent){if (!menuRef.current?.contains(e.target as Node)) setMenu(false);}
    window.addEventListener("keydown",escape);
    window.addEventListener("pointerdown",outside);
    return ()=>{window.removeEventListener("keydown",escape);window.removeEventListener("pointerdown",outside);};
  },[menu]);
  useEffect(()=>{
    if(!host.current) return;
    try {
      const p=mountChart(host.current);
      plot.current=p;
      p.chart.subscribeCrosshairMove(e=>setHover(typeof e.time==="number"?e.time:null));
      return ()=>{plot.current=null;p.chart.remove();loaded.current=null;};
    } catch {setError(true);}
  },[]);

  // Replace series only on backfills, offsets, timeframe changes and bar boundaries.
  // Streaming changes within a candle use the chart's incremental update API.
  useEffect(()=>{
    const p=plot.current;
    if(!p) return;
    const {rows,vwap}=latest.current;
    const firstView=loaded.current?.tf!==tf || !loaded.current.filled;
    p.candle.setData(rows.map(c=>adjusted(c,offset)));
    p.area.setData(rows.map(c=>({time:utc(c.time),value:c.close+offset})));
    p.vol.setData(rows.map(volume));
    const setStudy=(series:typeof p.fast,values:(number|null)[],adj:number)=>{
      // Restrict lines to the current uninterrupted run. Never draw across a data gap.
      let from=values.length-1;
      if(rows[from] && rows[from]!.time>=boundary/1000 && values[from]==null) from--;
      while(from>=0 && values[from]!=null) from--;
      series.setData(rows.slice(from+1).flatMap((bar,i)=>{
        const value=values[i+from+1];
        return value==null?[]:[{time:utc(bar.time),value:value+adj}];
      }));
    };
    setStudy(p.fast,emaSeries(rows,20,tf,boundary,offset),0);
    setStudy(p.slow,emaSeries(rows,50,tf,boundary,offset),0);
    setStudy(p.vwap,tf==="D1"?[]:vwap.map((n,i)=>rows[i]!.time>=latest.current.state.levels.sessionStart?n:null),offset);
    p.chart.timeScale().applyOptions({timeVisible:tf!=="D1"});
    if(firstView) reset(p,rows.length);
    loaded.current={tf,filled:rows.length>=25};
    if(firstView) setHover(null);
  },[tf,offset,dataVersion,boundary,last?.time,state.levels.sessionStart]);

  useEffect(()=>{
    const p=plot.current;
    if(!p || !last) return;
    const time=utc(last.time);
    p.candle.update(adjusted(last,offset));
    p.area.update({time,value:last.close+offset});
    p.vol.update(volume(last));
    const value=vwap.at(-1);
    if(tf!=="D1" && value!=null && last.time>=state.levels.sessionStart) p.vwap.update({time,value:value+offset});
    else if(tf!=="D1" && value==null && state.levels.vwap==null) p.vwap.setData([]);
  },[last,offset,vwap,tf,state.levels]);

  useEffect(()=>{
    const p=plot.current;
    if(!p) return;
    p.area.applyOptions({visible:lineMode,priceLineVisible:live,lastValueVisible:live});
    p.candle.applyOptions({visible:!lineMode,priceLineVisible:live,lastValueVisible:live});
    p.vol.applyOptions({visible:layers.volume});
    p.fast.applyOptions({visible:layers.fast});
    p.slow.applyOptions({visible:layers.slow});
    p.vwap.applyOptions({visible:layers.vwap && tf!=="D1" && live});
    p.chart.priceScale("right").applyOptions({scaleMargins:{top:0.10,bottom:layers.volume?0.235:0.13}});
  },[lineMode,layers,tf,live]);

  const lv=state.levels;
  const saved=state.settings.savedLevels;
  useEffect(()=>{
    const p=plot.current;
    if(!p) return;
    const series=lineMode?p.area:p.candle;
    const lines=[
      ...(layers.days && live ? [
        {title:"Day high",value:lv.sessionHigh},{title:"Day low",value:lv.sessionLow},
        {title:"Prev high",value:lv.previousDayHigh},{title:"Prev low",value:lv.previousDayLow},
      ].flatMap(l=>l.value==null?[]:[{price:l.value+offset,title:l.title,color:"#88a2bc"}]):[]),
      ...(layers.saved?saved.map(l=>({price:l.price,title:l.label.slice(0,15),color:l.color})):[])
    ].map(l=>series.createPriceLine({...l,lineStyle:LineStyle.Dotted,axisLabelVisible:true}));
    return ()=>{if(plot.current===p) lines.forEach(l=>series.removePriceLine(l));};
  },[lineMode,live,lv.sessionHigh,lv.sessionLow,lv.previousDayHigh,lv.previousDayLow,layers,saved,offset]);

  // HTML markers use the same time and price transforms as the plotted candles.
  useEffect(()=>{
    const p=plot.current;
    const el=host.current;
    if(!p||!el) return;
    let frame=0;
    function project(){
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        if(!p||!el||!plot.current) return;
        const {rows,read}=latest.current;
        const markers=layers.events?locate(p,rows,tf,events):[];
        setPins(prev=>JSON.stringify(prev)===JSON.stringify(markers)?prev:markers);
        const next=live && layers.levels ? levelsFor(read).flatMap(l=>{
          if(l.value===null) return [];
          const y=(lineMode?p.area:p.candle).priceToCoordinate(l.value);
          if(y===null || y<12 || y>el.clientHeight-42) return [];
          return [{...l,value:l.value,y:Math.round(y)}];
        }):[];
        setLabels(prev=>JSON.stringify(prev)===JSON.stringify(next)?prev:next);
      });
    }
    const observer=new ResizeObserver(project);
    observer.observe(el);
    const scale=p.chart.timeScale();
    scale.subscribeVisibleLogicalRangeChange(project);
    el.addEventListener("pointermove",project);
    el.addEventListener("wheel",project);
    el.addEventListener("dblclick",project);
    project();
    return ()=>{
      observer.disconnect();
      if(plot.current===p) scale.unsubscribeVisibleLogicalRangeChange(project);
      el.removeEventListener("pointermove",project);
      el.removeEventListener("wheel",project);
      el.removeEventListener("dblclick",project);
      cancelAnimationFrame(frame);
    };
  },[tf,events,layers,live,lineMode,dataVersion,read.support,read.resistance,read.rangeLow,read.rangeHigh,last?.time,last?.high,last?.low,offset]);

  return <section className={"card chart-panel"+(expanded?" expanded":"")} aria-label="Bitcoin price chart">
    <div className="chart-toolbar">
      <div className="tf-tabs" aria-label="Chart timeframe">{TIMEFRAMES.map(t=><button key={t} aria-pressed={t===tf}
        onClick={()=>choose(t)}>{TF_LABEL[t]}</button>)}</div>
      <span className="divider"/>
      <button className="icon-btn type-toggle" title={lineMode?"Show candlesticks":"Show line chart"}
        aria-label={lineMode?"Show candlesticks":"Show line chart"} onClick={()=>setLineMode(v=>!v)}>{lineMode?<ChartLine/>:<CandlestickChart/>}<ChevronDown size={12}/></button>
      <div className="indicators" ref={menuRef}>
        <button className="layers-btn" aria-expanded={menu} onClick={()=>setMenu(!menu)} aria-label="Indicators"><SlidersHorizontal size={16}/><span>Indicators</span></button>
        {menu&&<div className="layer-list">{menuLayers.map(k=><button key={k} aria-pressed={layers[k]}
          onClick={()=>setLayers(s=>({...s,[k]:!s[k]}))}><span>{layers[k]&&<Check size={13}/>}</span>{layerNames[k]}</button>)}</div>}
      </div>
      <span className="spacer"/>
      {live && currentBar && <span className="candle-timer" title="Time left in the current candle"><Timer size={14}/>{tf==="D1"?countdown:countdown.slice(3)}</span>}
      <button className="icon-btn" title="Reset zoom and return to latest" aria-label="Reset chart" onClick={()=>plot.current&&reset(plot.current,rows.length)}><RotateCcw/></button>
      <button className="icon-btn" title={expanded?"Exit full screen":"Expand chart"} aria-label={expanded?"Exit full screen":"Expand chart"} onClick={()=>setExpanded(!expanded)}>{expanded?<Minimize/>:<Expand/>}</button>
    </div>
    <div className="legend">
      {hover!=null&&candle ? <><span>{eventTime(candle.time*1000)}</span>
        {(["open","high","low","close"] as const).map(k=><span key={k}>{k[0]?.toUpperCase()} <b>{fmtPrice(candle[k]+offset)}</b></span>)}</> :
        studies.map(([key,value])=>layers[key] && (tf!=="D1"||key!=="vwap") &&
        <span key={key}><i style={{background:colors[key]}}/>{key==="vwap"?"VWAP":layerNames[key]} <b style={{color:colors[key]}}>{live?fmtPrice(value):"—"}</b></span>)}
      {layers.volume&&candle&&<span>Vol <b>{fmtNum(candle.volume,2)} BTC</b></span>}
    </div>
    <div className="plot-frame">
      <div className="chart-canvas" ref={host} role="img" aria-label={"Coinbase BTC/USD " + TF_LABEL[tf] + " chart in UTC"}/>
      {labels.map((l,i)=><div className={"plot-level"+(i===1 && labels[0] && l.y-labels[0].y<24?" below":"")} key={l.name}
        style={{top:l.y,color:l.color}}><span>{l.name} <strong>{fmtPrice(l.value)}</strong></span></div>)}
      {pins.map(pin=><button key={pin.x} style={{left:pin.x}} className="event-pin"
        title={pin.events.map(e=>eventTime(e.ts)+" · "+e.title).join("\n")} aria-label={"Chart event: "+pin.events[0]?.title}
        onClick={()=>open({events:pin.events})}>{pin.events.some(e=>e.kind==="macro")?<CalendarClock/>:<Zap/>}</button>)}
      {(error||!rows.length||!live||!currentBar) && <div className="plot-status">{error?"Unable to initialize chart":!rows.length?"Loading Coinbase candles…":!live?"Spot offline · Historical candles only":"Waiting for the next trade"}</div>}
    </div>
    {props.online&&<VenueStrip state={state} open={open}/>}
  </section>;
}
