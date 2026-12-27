import {parts} from "../../../shared/liquidity";
import type { SpotDepth, DepthSample, Fill, Timeframe } from "../../../shared/types";
import { TF_SECONDS, floorToTimeframe } from "../../../shared/timeframes";
import { fmtNum, fmtPrice } from "./format";
import { annotate,type Overlay } from "./annotations";

interface Scene {
  overlay:Overlay;
  width:number; height:number; tf:Timeframe;
  y:(raw:number)=>number|null; x:(time:number)=>number|null;
  book:SpotDepth|null; books:SpotDepth[]; history:DepthSample[]; prints:Fill[];
  offset:number; selected:number|null; cursor:{x:number;y:number}|null;
}
type Zone={y:number;qty:number;price:number;bid:boolean};
const bid="#12f3ce",ask="#ff487c";
const ink=(buy:boolean)=>buy?bid:ask;
function context(canvas:HTMLCanvasElement,w:number,h:number){
  const ratio=window.devicePixelRatio || 1;
  if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
    canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
    canvas.style.width=w+"px";canvas.style.height=h+"px";
  }
  const c=canvas.getContext("2d")!;
  c.setTransform(ratio,0,0,ratio,0,0);
  c.clearRect(0,0,w,h);
  return c;
}
function badge(c:CanvasRenderingContext2D,x:number,y:number,label:string,color:string){
  c.font="600 11px Inter, sans-serif";
  const length=c.measureText(label).width+20;
  c.fillStyle="#060f20f5";
  c.fillRect(x,y-11,length,22);
  c.fillStyle=color+"20";
  c.fillRect(x,y-11,length,22);
  c.strokeStyle=color+"88";
  c.strokeRect(x+.5,y-10.5,length-1,21);
  c.fillStyle=color;
  c.fillRect(x,y-11,3,22);
  c.textBaseline="middle";
  c.fillText(label,x+10,y+.5);
}
export function paint(back:HTMLCanvasElement,front:HTMLCanvasElement,s:Scene) {
  const {width:w,height:h,x,y,tf,book,cursor,offset}=s;
  if(w<=0||h<=0)return;
  const c=context(back,w,h), top=context(front,w,h);
  const p=book?.profile;
  const small=w<530;
  const step=Math.abs((y(50005)??0)-(y(50000)??0));
  const zones:Zone[]=[];
  if(p){
    for(const buy of [true,false]){
      const values=buy?p.bids:p.asks;
      for(const [i,qty] of values.entries()){
        const price=buy?p.bid-i*p.step:p.ask+i*p.step;
        const cy=y(price);
        if(cy!==null && cy>=0 && cy<h && qty>0) zones.push({price,qty,bid:buy,y:cy});
      }
    }
  }
  const occupied=new Set(zones.filter(z=>z.bid).map(z=>z.price));
  const overlap=new Set(zones.filter(z=>!z.bid&&occupied.has(z.price)).map(z=>z.price));
  const peak=Math.max(0.000001,...zones.map(z=>z.qty));
  const band=Math.min(13,Math.max(1.3,step*.76));
  const bw=Math.min(214,w*.185);
  const sorted=zones.sort((a,b)=>a.qty-b.qty);
  const leaders:Zone[]=[];
  for(const buy of [true,false]){
    const z=sorted.findLast(r=>r.bid===buy);
    if(z) leaders.push(z);
  }

  // Current orders are anchored to the right edge. Only the two guide lines
  // span the chart. The historical layer below uses observed snapshots.
  for(const z of sorted){
    const color=ink(z.bid);
    const strength=z.qty/peak;
    const length=Math.max(1,bw*strength);
    const split=overlap.has(z.price);
    const stripe=split?band*.5:band;
    const cy=Math.round(z.y)+.5+(split?(z.bid?1:-1)*band*.25:0);
    const alpha=Math.min(1,step/1.5);
    c.globalAlpha=alpha;
    const halo=c.createLinearGradient(w-Math.max(length*2.7,bw*.65),0,w,0);
    halo.addColorStop(0,color+"00");halo.addColorStop(1,color+"77");
    c.fillStyle=halo;
    c.fillRect(w-Math.max(length*2.7,bw*.65),cy-stripe*.5,Math.max(length*2.7,bw*.65),stripe);
    c.fillStyle=color;
    c.globalAlpha=alpha*(.46+.48*Math.sqrt(strength));
    c.fillRect(w-length,cy-stripe*.35,length,stripe*.7);
    c.fillRect(w-length,cy-stripe*.5,1.5,stripe);
    if(strength>.48){c.fillStyle="#e0feff99";c.fillRect(w-length,cy,length,1);}
    c.globalAlpha=1;
  }
  // Aggregate subpixel samples by maximum observed size per pixel, never
  // extend a snapshot across gaps or paint it before collection began.
  if(p && step>.65){
    const bins=new Map<number,{px:number;py:number;qty:number}>();
    let last:{ts:number;px:number;venues?:string;levels:Map<number,number>}|undefined;
    const seconds=TF_SECONDS[tf];
    for(const snap of s.history){
      const start=floorToTimeframe(snap.ts,tf)/1000;
      const a=x(start),b=x(start+seconds)??a;
      if(a==null || b==null || a<0 || a>w)continue;
      const px=Math.floor(a+(b-a)*((snap.ts/1000-start)/seconds));
      // Connect adjacent observations only when that same bucket and side
      // appeared in both. A feed outage must leave a break in the image.
      const linked=last&&last.venues===snap.venues&&snap.ts-last.ts<15000&&last.px<px?last:null;
      for(const [price,qty] of snap.levels){
        const py=Math.round(y(price)??-1);
        if(py<0||py>=h) continue;
        const prior=linked?.levels.get(qty>0?price:-price);
        if(prior && linked && prior*qty>0 && px-linked.px>1){
          c.globalAlpha=Math.min(.59,.62*Math.min(Math.abs(prior),Math.abs(qty))/peak);
          c.fillStyle=ink(qty>0);
          c.fillRect(linked.px+1,py-band*.38,px-linked.px-1,band*.76);
          c.globalAlpha=1;
        }
        const key=(px*Math.ceil(h)+py)*2+(qty<0?1:0);
        if(Math.abs(qty)>Math.abs(bins.get(key)?.qty??0)) bins.set(key,{px,py,qty});
      }
      last={px,ts:snap.ts,venues:snap.venues,levels:new Map(snap.levels.map(([p,q])=>[q>0?p:-p,q]))};
    }
    for(const {px,py,qty} of bins.values()){
      c.globalAlpha=Math.min(.62,.62*Math.abs(qty)/peak);
      c.fillStyle=ink(qty>0);
      c.fillRect(px,py-band*.38,1,band*.76);
    }
    c.globalAlpha=1;
  }
  // Largest individual match per candle within the captured one-hour window.
  const trades=new Map<number,Fill>();
  for(const fill of s.prints){
    const t=floorToTimeframe(fill.ts,tf)/1000;
    if((trades.get(t)?.qty??0)<fill.qty)trades.set(t,fill);
  }
  const largest=Math.max(.001,...Array.from(trades.values(),f=>f.qty));
  let tooltip:{px:number;py:number;f:Fill}|undefined;
  for(const [t,f] of trades){
    const px=x(t),py=y(f.price);
    if(px==null||py==null||px<0||px>w||py<0||py>h) continue;
    const col=ink(f.buy);
    const r=1.6+Math.sqrt(f.qty/largest)*(small?5:8);
    top.beginPath();top.arc(px,py,r,0,2*Math.PI);
    top.shadowBlur=6;top.shadowColor=col;top.fillStyle=col+"42";top.fill();
    top.shadowBlur=0;top.strokeStyle=col;top.lineWidth=1.35;top.stroke();top.lineWidth=1;
    top.beginPath();top.arc(px,py,1.25,0,2*Math.PI);top.fillStyle="#fff";top.fill();
    if(cursor&&Math.hypot(cursor.x-px,cursor.y-py)<r+4)tooltip={px,py,f};
  }
  let prev=-100;
  for(const z of leaders.sort((a,b)=>a.y-b.y)){
    const col=ink(z.bid);
    const cy=Math.round(z.y)+.5+(overlap.has(z.price)?(z.bid?1:-1)*band*.25:0);
    const glow=c.createLinearGradient(0,cy-11,0,cy+11);
    glow.addColorStop(0,col+"00");glow.addColorStop(.5,col+"38");glow.addColorStop(1,col+"00");
    c.fillStyle=glow;c.fillRect(0,cy-11,w,22);
    c.fillStyle=col+"b0";c.fillRect(0,cy, w,1);
    const diff=z.price-book!.mid;
    const names=parts(s.books,z.price,z.bid);
    const attribution=s.books.length>1&&names.length?"   ·   "+names[0]!.name+(names.length>1?" +"+(names.length-1):""):"";
    const label=(z.bid?"BID":"ASK")+"  "+fmtNum(z.price+offset,offset%1?2:0)+"   /   "+fmtNum(z.qty,2)+(small?"":" BTC   "+(diff<0?"−":"+")+"$"+fmtNum(Math.abs(diff),0)+attribution);
    const ly=Math.min(h-(leaders.length===2&&prev<0?37:12),Math.max(12,prev+25,cy));
    if(!s.overlay.plan&&ly-prev>=23)badge(top,ly>h-46?54:small?3:12,ly,label,col);
    prev=ly;
  }
  const hit=cursor&&cursor.x>w-bw-10?sorted.filter(z=>Math.abs(z.y-cursor.y)<=Math.max(step*.5,2)&&
    (!overlap.has(z.price)||z.bid===(cursor.y>=z.y))).sort((a,b)=>Math.abs(a.y-cursor.y)-Math.abs(b.y-cursor.y))[0]:null;
  if(hit||s.selected!=null){
    const cy=hit?.y??y(s.selected!);
    if(cy!=null && cy>=0 && cy<h){
      top.fillStyle="#eafaff";top.fillRect(0,cy,w,1);
      const text=hit?(hit.bid?"Bid ":"Ask ")+fmtPrice(hit.price+offset)+"  ·  "+fmtNum(hit.qty,4)+" BTC":fmtPrice(s.selected!+offset);
      const venues=hit&&s.books.length>1?parts(s.books,hit.price,hit.bid).slice(0,3):[];
      const topY=Math.max(12,Math.min(h-12-venues.length*23,cy-16));
      badge(top,Math.max(5,w-215),topY,text,"#eafaff");
      venues.forEach((v,i)=>badge(top,Math.max(5,w-215),topY+(i+1)*23,v.name+"   "+fmtNum(v.qty,4)+" BTC",ink(hit!.bid)));
    }
  }
  annotate(top,s,badge);
  if(tooltip){
    const {px,py,f}=tooltip;
    badge(top,Math.max(2,Math.min(w-230,px-98)),Math.max(13,py-26),
      (f.buy?"Buy ":"Sell ")+fmtNum(f.qty,4)+" BTC  ·  "+fmtPrice(f.price+offset)+"  ·  "+new Date(f.ts).toISOString().slice(11,19),ink(f.buy));
  }
}
