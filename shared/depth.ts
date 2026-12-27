import type { DepthProfile } from "./types";

export interface Bin {price:number; qty:number; bid:boolean; total:number}
export function side(p:DepthProfile,bid:boolean,step:number,count:number):Bin[] {
  const values=bid?p.bids:p.asks;
  const start=bid?p.bid:p.ask;
  const out:Bin[]=[];
  let total=0;
  for(const [i,qty] of values.entries()) {
    const raw=start+(bid?-1:1)*i*p.step;
    const price=(bid?Math.floor(raw/step):Math.ceil(raw/step))*step;
    const prev=out.at(-1);
    total+=qty;
    if(prev?.price===price){prev.qty+=qty;prev.total=total;}
    else if(out.length>=count) break;
    else out.push({price,qty,bid,total});
  }
  return out;
}
