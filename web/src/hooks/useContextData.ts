import { useEffect, useState } from "react";
import type { MarketContext } from "../../../shared/context";

export function useContextData() {
  const [data,setData] = useState<MarketContext | null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    let disposed = false;
    let timer: number;
    let abort: AbortController;
    async function refresh() {
      abort = new AbortController();
      let delay = 15_000;
      try {
        const response = await fetch("/api/context",{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(20000)])});
        if (!response.ok) throw new Error();
        const result = await response.json() as MarketContext;
        if (!disposed) {
          setData(result);
          setFailed(false);
          if (result.refreshing) delay = 1200;
        }
      } catch {
        if (!disposed) { setFailed(true); delay=15_000; }
      }
      if (!disposed) timer=window.setTimeout(refresh,delay);
    }
    void refresh();
    return ()=>{disposed=true;clearTimeout(timer);abort?.abort();};
  },[]);
  return {data:failed ? null : data,failed};
}
