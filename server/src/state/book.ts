import type { BookState, DepthBand, DepthLevel, DepthProfile, DepthSample } from "../../../shared/types";
import type { BookChange, BookSnapshot } from "../normalize/parsers";

export interface BandDef {
  label: string;
  fromPct: number;
  toPct: number | null;
}

/** Percent-distance bands from mid. First band includes distance 0 (the touch). */
export const BOOK_BANDS: BandDef[] = [
  { label: "0–0.05%", fromPct: 0, toPct: 0.05 },
  { label: "0.05–0.15%", fromPct: 0.05, toPct: 0.15 },
  { label: "0.15–0.30%", fromPct: 0.15, toPct: 0.3 },
  { label: "0.30–0.60%", fromPct: 0.3, toPct: 0.6 },
  { label: "0.60–1.00%", fromPct: 0.6, toPct: 1.0 },
  { label: "> 1.00%", fromPct: 1.0, toPct: null },
];

const TOP_LEVELS = 12;

function bandIndex(distPct: number): number {
  if (distPct < 0) return -1;
  for (let i = 0; i < BOOK_BANDS.length; i++) {
    const b = BOOK_BANDS[i] as BandDef;
    if (i === 0) {
      if (distPct <= (b.toPct as number)) return 0;
    } else if (b.toPct === null) {
      if (distPct > b.fromPct) return i;
    } else if (distPct > b.fromPct && distPct <= b.toPct) {
      return i;
    }
  }
  return -1;
}

/** Insert a level into a top-N list sorted by price (bids descending, asks ascending). */
function insertTop(list: DepthLevel[], level: DepthLevel, isBid: boolean): void {
  if (list.length >= TOP_LEVELS) {
    const worst = list[list.length - 1] as DepthLevel;
    if (isBid ? level.price <= worst.price : level.price >= worst.price) return;
  }
  let idx = 0;
  while (idx < list.length) {
    const cur = list[idx] as DepthLevel;
    if (isBid ? level.price > cur.price : level.price < cur.price) break;
    idx++;
  }
  list.splice(idx, 0, level);
  if (list.length > TOP_LEVELS) list.length = TOP_LEVELS;
}

/**
 * In-memory full order book (Coinbase Exchange BTC-USD level2_batch).
 * Recomputes condensed depth bands + top levels at most every `minIntervalMs`
 * so the 38k-level book never floods the event loop or the UI payload.
 */
export class OrderBookTracker {
  readonly source = "Coinbase Exchange BTC-USD level2";
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();
  private dirty = true;
  private lastComputeAt = 0;
  private cached: BookState | null = null;
  private lastUpdateAt: number | null = null;
  private hasSnapshot = false;
  readonly history: DepthSample[] = [];

  applySnapshot(snap: BookSnapshot, nowMs: number): void {
    this.bids.clear();
    this.asks.clear();
    for (const [price, size] of snap.bids) if (size > 0) this.bids.set(price, size);
    for (const [price, size] of snap.asks) if (size > 0) this.asks.set(price, size);
    this.hasSnapshot = true;
    this.lastUpdateAt = nowMs;
    this.dirty = true;
    this.cached = null;
    this.lastComputeAt = 0;
  }

  applyChanges(changes: BookChange[], nowMs: number): void {
    if (!this.hasSnapshot) return;
    for (const ch of changes) {
      const map = ch.side === "bid" ? this.bids : this.asks;
      if (ch.size <= 0) map.delete(ch.price);
      else map.set(ch.price, ch.size);
    }
    this.lastUpdateAt = nowMs;
    this.dirty = true;
  }

  get levelCount(): number {
    return this.bids.size + this.asks.size;
  }

  getState(nowMs: number, minIntervalMs = 500): BookState | null {
    if (!this.hasSnapshot || this.bids.size === 0 || this.asks.size === 0) return null;
    if (this.dirty && (!this.lastComputeAt || nowMs - this.lastComputeAt >= minIntervalMs)) {
      this.cached = this.compute(nowMs);
      if (this.cached?.profile && nowMs - (this.history.at(-1)?.ts ?? -Infinity) >= 10_000) {
        const {bid, ask, bids, asks, step} = this.cached.profile;
        const strongest = (rows:number[], start:number, sign:number) =>
          rows.slice(0,100).map((qty,i):[number,number] => [start - sign*i*step,sign*qty])
            .filter(r => r[1] !== 0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,18);
        this.history.push({ts:this.cached.ts,levels:[...strongest(bids,bid,1),...strongest(asks,ask,-1)]});
        if (this.history.length>720) this.history.shift();
      }
      this.dirty = false;
      this.lastComputeAt = nowMs;
    }
    return this.cached;
  }

  private compute(nowMs: number): BookState | null {
    let bestBid = -Infinity;
    for (const price of this.bids.keys()) if (price > bestBid) bestBid = price;
    let bestAsk = Infinity;
    for (const price of this.asks.keys()) if (price < bestAsk) bestAsk = price;
    if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk)) return null;
    const mid = (bestBid + bestAsk) / 2;
    if (!(mid > 0)) return null;
    const spread = bestAsk - bestBid;
    if (spread <= 0) return null;
    const step = 5;
    const profile: DepthProfile = {
      step, bid: Math.floor(bestBid/step)*step, ask: Math.ceil(bestAsk/step)*step,
      bids: new Array<number>(240).fill(0), asks: new Array<number>(240).fill(0),
    };

    const bids: DepthLevel[] = [];
    const asks: DepthLevel[] = [];
    const bidUsd = new Array<number>(BOOK_BANDS.length).fill(0);
    const askUsd = new Array<number>(BOOK_BANDS.length).fill(0);

    for (const [price, qty] of this.bids) {
      const i = profile.bid/step - Math.floor(price/step);
      if (i < profile.bids.length) profile.bids[i] = profile.bids[i]! + qty;
      const usd = price * qty;
      const dist = ((mid - price) / mid) * 100;
      const bi = bandIndex(dist);
      if (bi >= 0) bidUsd[bi] = (bidUsd[bi] as number) + usd;
      insertTop(bids, { price, qty, usd }, true);
    }
    for (const [price, qty] of this.asks) {
      const i = Math.ceil(price/step) - profile.ask/step;
      if (i < profile.asks.length) profile.asks[i] = profile.asks[i]! + qty;
      const usd = price * qty;
      const dist = ((price - mid) / mid) * 100;
      const ai = bandIndex(dist);
      if (ai >= 0) askUsd[ai] = (askUsd[ai] as number) + usd;
      insertTop(asks, { price, qty, usd }, false);
    }

    for (const rows of [profile.bids,profile.asks]) {
      for (let i=0;i<rows.length;i++) rows[i]=Math.round(rows[i]! * 1e8)/1e8;
    }
    const bands: DepthBand[] = BOOK_BANDS.map((def, i) => {
      const b = bidUsd[i] as number;
      const a = askUsd[i] as number;
      const total = b + a;
      return {
        label: def.label,
        fromPct: def.fromPct,
        toPct: def.toPct,
        bidUsd: b,
        askUsd: a,
        imbalance: total > 0 ? (b - a) / total : null,
      };
    });

    return {
      source: this.source,
      healthSource: "coinbase_book",
      ts: this.lastUpdateAt ?? nowMs,
      mid,
      profile,
      spread,
      bids,
      asks,
      bands,
      levelCount: this.bids.size + this.asks.size,
    };
  }
}
