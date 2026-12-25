import type { Liquidation } from "../../../shared/types";

/* ------------------------------------------------------------------ */
/* Generic guards (hand-rolled, no schema library)                     */
/* ------------------------------------------------------------------ */

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Finite number from a number or numeric string ("", null, garbage -> null). */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function positive(v: unknown): number | null {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
}

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Binance combined streams wrap payloads as { stream, data }. */
function unwrapStream(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  if (isRecord(raw.data)) return raw.data;
  return raw;
}

/* ------------------------------------------------------------------ */
/* Binance USD-M futures                                               */
/* ------------------------------------------------------------------ */

export interface BinanceAggTrade {
  price: number;
  qty: number;
  ts: number;
  /** true = buyer was maker => taker sold (aggressive sell). */
  buyerMaker: boolean;
}

export function parseBinanceAggTrade(raw: unknown, symbol: string): BinanceAggTrade | null {
  const d = unwrapStream(raw);
  if (!d || d.e !== "aggTrade" || d.s !== symbol) return null;
  const price = positive(d.p);
  const qty = positive(d.q);
  const ts = num(d.T);
  if (price === null || qty === null || ts === null) return null;
  return { price, qty, ts, buyerMaker: d.m === true };
}

export interface BinanceMarkPrice {
  mark: number;
  index: number | null;
  /** Decimal funding rate per interval (0.0001 = 0.01%). */
  fundingRate: number | null;
  nextFundingTime: number | null;
  ts: number;
}

export function parseBinanceMarkPrice(raw: unknown, symbol: string): BinanceMarkPrice | null {
  const d = unwrapStream(raw);
  if (!d || d.e !== "markPriceUpdate" || d.s !== symbol) return null;
  const mark = positive(d.p);
  const ts = num(d.E) ?? num(d.T);
  if (mark === null || ts === null) return null;
  return {
    mark,
    index: positive(d.i),
    fundingRate: num(d.r),
    nextFundingTime: num(d.T),
    ts,
  };
}

/**
 * Binance forceOrder: `S` is the liquidation order side.
 * SELL order => long position liquidated; BUY order => short position liquidated.
 * `!forceOrder@arr` carries every symbol, so the symbol filter is mandatory.
 */
export function parseBinanceForceOrder(raw: unknown, symbol: string): Liquidation | null {
  const d = unwrapStream(raw);
  if (!d || d.e !== "forceOrder") return null;
  const o = d.o;
  if (!isRecord(o)) return null;
  if (o.s !== symbol) return null;
  const sideRaw = o.S;
  if (sideRaw !== "BUY" && sideRaw !== "SELL") return null;
  const qty = positive(o.z) ?? positive(o.q);
  const price = positive(o.ap) ?? positive(o.p);
  const ts = num(o.T) ?? num(d.E);
  if (qty === null || price === null || ts === null) return null;
  return {
    ts,
    exchange: "Binance",
    side: sideRaw === "SELL" ? "long" : "short",
    price,
    qty,
    notionalUsd: qty * price,
  };
}

/* ------------------------------------------------------------------ */
/* Bybit V5 linear                                                     */
/* ------------------------------------------------------------------ */

export interface BybitTickerFields {
  markPrice: number | null;
  indexPrice: number | null;
  lastPrice: number | null;
  bid1Price: number | null;
  ask1Price: number | null;
  openInterest: number | null;
  openInterestValue: number | null;
  fundingRate: number | null;
  nextFundingTime: number | null;
  fundingIntervalHour: number | null;
  highPrice24h: number | null;
  lowPrice24h: number | null;
  volume24h: number | null;
}

const BYBIT_TICKER_KEYS: Record<string, keyof BybitTickerFields> = {
  markPrice: "markPrice",
  indexPrice: "indexPrice",
  lastPrice: "lastPrice",
  bid1Price: "bid1Price",
  ask1Price: "ask1Price",
  openInterest: "openInterest",
  openInterestValue: "openInterestValue",
  fundingRate: "fundingRate",
  nextFundingTime: "nextFundingTime",
  fundingIntervalHour: "fundingIntervalHour",
  highPrice24h: "highPrice24h",
  lowPrice24h: "lowPrice24h",
  volume24h: "volume24h",
};

export interface BybitTickerMsg {
  kind: "snapshot" | "delta";
  fields: Partial<BybitTickerFields>;
  ts: number;
}

export function parseBybitTicker(raw: unknown, symbol: string): BybitTickerMsg | null {
  if (!isRecord(raw) || raw.topic !== `tickers.${symbol}`) return null;
  if (raw.type !== "snapshot" && raw.type !== "delta") return null;
  const data = raw.data;
  if (!isRecord(data)) return null;
  if (data.symbol !== symbol) return null;
  const fields: Partial<BybitTickerFields> = {};
  for (const [wireKey, key] of Object.entries(BYBIT_TICKER_KEYS)) {
    if (wireKey in data) {
      const val = num(data[wireKey]);
      // For snapshots an unparsable value becomes null; for deltas we skip it
      // so a malformed delta field never wipes our last valid value.
      if (val !== null || raw.type === "snapshot") fields[key] = val;
    }
  }
  return { kind: raw.type, fields, ts: num(raw.ts) ?? 0 };
}

export interface BybitTrade {
  id: string;
  price: number;
  qty: number;
  ts: number;
  /** true = taker bought (aggressive buy). */
  isBuy: boolean;
}

export function parseBybitTrades(raw: unknown, symbol: string): BybitTrade[] {
  if (!isRecord(raw) || raw.topic !== `publicTrade.${symbol}` || !Array.isArray(raw.data)) return [];
  const out: BybitTrade[] = [];
  for (const item of raw.data) {
    if (!isRecord(item) || item.s !== symbol) continue;
    if (item.S !== "Buy" && item.S !== "Sell") continue;
    const price = positive(item.p);
    const qty = positive(item.v);
    const ts = num(item.T) ?? num(raw.ts);
    if (price === null || qty === null || ts === null) continue;
    out.push({
      id: typeof item.i === "string" ? item.i : `${ts}-${price}-${qty}`,
      price,
      qty,
      ts,
      isBuy: item.S === "Buy",
    });
  }
  return out;
}

/**
 * Bybit allLiquidation: `S` is the POSITION side, not the order side.
 * Official docs: "When you receive a Buy update, this means that a long position
 * has been liquidated." So Buy => long liquidated, Sell => short liquidated.
 * `p` is the bankruptcy price (no fill price is published), so notionalUsd is
 * an estimate: executed size * bankruptcy price.
 */
export function parseBybitLiquidations(raw: unknown, symbol: string): Liquidation[] {
  if (!isRecord(raw) || raw.topic !== `allLiquidation.${symbol}` || !Array.isArray(raw.data)) return [];
  const out: Liquidation[] = [];
  for (const item of raw.data) {
    if (!isRecord(item) || item.s !== symbol) continue;
    if (item.S !== "Buy" && item.S !== "Sell") continue;
    const qty = positive(item.v);
    const price = positive(item.p);
    const ts = num(item.T) ?? num(raw.ts);
    if (qty === null || price === null || ts === null) continue;
    out.push({
      ts,
      exchange: "Bybit",
      side: item.S === "Buy" ? "long" : "short",
      price,
      qty,
      notionalUsd: qty * price,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Coinbase Advanced Trade public WS                                   */
/* ------------------------------------------------------------------ */

export interface CoinbaseTicker {
  price: number;
  bid: number | null;
  ask: number | null;
  /** Exchange timestamp (ms) if the frame carried a valid ISO timestamp. */
  ts: number | null;
}

export function parseCoinbaseTicker(raw: unknown, product: string): CoinbaseTicker | null {
  if (!isRecord(raw)) return null;
  if (raw.channel !== "ticker" || !Array.isArray(raw.events)) return null;
  for (const ev of raw.events) {
    if (!isRecord(ev) || !Array.isArray(ev.tickers)) continue;
    for (const t of ev.tickers) {
      if (!isRecord(t) || t.product_id !== product) continue;
      const price = positive(t.price);
      if (price === null) continue;
      const tsRaw = typeof raw.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
      return {
        price,
        bid: positive(t.best_bid),
        ask: positive(t.best_ask),
        ts: Number.isFinite(tsRaw) ? tsRaw : null,
      };
    }
  }
  return null;
}

export interface CoinbaseTrade {
  id: string;
  price: number;
  qty: number;
  ts: number;
}

/** Trades from Coinbase Advanced `market_trades` (used only for OHLCV aggregation). */
export function parseCoinbaseTrades(raw: unknown, product: string, nowMs: number): CoinbaseTrade[] {
  if (!isRecord(raw) || raw.channel !== "market_trades" || !Array.isArray(raw.events)) return [];
  const out: CoinbaseTrade[] = [];
  for (const ev of raw.events) {
    if (!isRecord(ev) || !Array.isArray(ev.trades)) continue;
    for (const t of ev.trades) {
      if (!isRecord(t) || t.product_id !== product) continue;
      const price = positive(t.price);
      const qty = positive(t.size);
      if (price === null || qty === null) continue;
      const tMs = typeof t.time === "string" ? Date.parse(t.time) : NaN;
      const ts = Number.isFinite(tMs) ? tMs : nowMs;
      const id = typeof t.trade_id === "string" || typeof t.trade_id === "number" ? String(t.trade_id) : `${ts}-${price}-${qty}`;
      out.push({ id, price, qty, ts });
    }
  }
  return out;
}

/** Coinbase Advanced `heartbeats` frame check (connection liveness only). */
export function isCoinbaseHeartbeat(raw: unknown): boolean {
  return isRecord(raw) && raw.channel === "heartbeats";
}

/* ------------------------------------------------------------------ */
/* Coinbase Exchange full order book                                   */
/* ------------------------------------------------------------------ */

export type PriceSize = [price: number, size: number];

export interface BookSnapshot {
  bids: PriceSize[];
  asks: PriceSize[];
}

function parseLevels(v: unknown): PriceSize[] {
  if (!Array.isArray(v)) return [];
  const out: PriceSize[] = [];
  for (const lvl of v) {
    if (!Array.isArray(lvl) || lvl.length < 2) continue;
    const price = positive(lvl[0]);
    const size = num(lvl[1]);
    if (price === null || size === null || size < 0) continue;
    out.push([price, size]);
  }
  return out;
}

export function parseCoinbaseBookSnapshot(raw: unknown, product: string): BookSnapshot | null {
  if (!isRecord(raw) || raw.type !== "snapshot" || raw.product_id !== product) return null;
  const bids = parseLevels(raw.bids);
  const asks = parseLevels(raw.asks);
  if (bids.length === 0 && asks.length === 0) return null;
  return { bids, asks };
}

export interface BookChange {
  side: "bid" | "ask";
  price: number;
  size: number;
}

export function parseCoinbaseBookUpdate(raw: unknown, product: string): BookChange[] | null {
  if (!isRecord(raw) || raw.type !== "l2update" || raw.product_id !== product) return null;
  if (!Array.isArray(raw.changes)) return null;
  const out: BookChange[] = [];
  for (const ch of raw.changes) {
    if (!Array.isArray(ch) || ch.length < 3) continue;
    const sideRaw = ch[0];
    if (sideRaw !== "buy" && sideRaw !== "sell") continue;
    const price = positive(ch[1]);
    const size = num(ch[2]);
    if (price === null || size === null || size < 0) continue;
    out.push({ side: sideRaw === "buy" ? "bid" : "ask", price, size });
  }
  return out.length > 0 ? out : null;
}

/* ------------------------------------------------------------------ */
/* Deribit public WS                                                   */
/* ------------------------------------------------------------------ */

export type DeribitMsg =
  | { channel: "dvol"; volatility: number; ts: number }
  | { channel: "expiry"; price: number; ts: number; estimated: boolean };

export function parseDeribitSubscription(raw: unknown): DeribitMsg | null {
  if (!isRecord(raw) || raw.method !== "subscription") return null;
  const params = raw.params;
  if (!isRecord(params) || !isRecord(params.data)) return null;
  const data = params.data;
  const ts = num(data.timestamp);
  if (params.channel === "deribit_volatility_index.btc_usd") {
    const volatility = positive(data.volatility);
    if (volatility === null || ts === null) return null;
    return { channel: "dvol", volatility, ts };
  }
  if (params.channel === "estimated_expiration_price.btc_usd") {
    const price = positive(data.price);
    if (price === null || ts === null) return null;
    return { channel: "expiry", price, ts, estimated: data.is_estimated === true };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* REST: Bybit tickers poller / Coinbase candles                      */
/* ------------------------------------------------------------------ */

export function parseBybitRestTicker(raw: unknown, symbol: string): BybitTickerFields | null {
  if (!isRecord(raw) || raw.retCode !== 0) return null;
  const result = raw.result;
  if (!isRecord(result) || !Array.isArray(result.list)) return null;
  const first = result.list[0];
  if (!isRecord(first) || first.symbol !== symbol) return null;
  // Reuse the WS snapshot field mapper.
  const msg = parseBybitTicker({ topic: `tickers.${symbol}`, type: "snapshot", data: first, ts: 0 }, symbol);
  if (!msg) return null;
  const f = msg.fields;
  return {
    markPrice: f.markPrice ?? null,
    indexPrice: f.indexPrice ?? null,
    lastPrice: f.lastPrice ?? null,
    bid1Price: f.bid1Price ?? null,
    ask1Price: f.ask1Price ?? null,
    openInterest: f.openInterest ?? null,
    openInterestValue: f.openInterestValue ?? null,
    fundingRate: f.fundingRate ?? null,
    nextFundingTime: f.nextFundingTime ?? null,
    fundingIntervalHour: f.fundingIntervalHour ?? null,
    highPrice24h: f.highPrice24h ?? null,
    lowPrice24h: f.lowPrice24h ?? null,
    volume24h: f.volume24h ?? null,
  };
}

export interface RestCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Coinbase Exchange REST candles: [time, low, high, open, close, volume],
 * newest first. Returns ascending, validated, deduplicated bars.
 */
export function parseCoinbaseRestCandles(raw: unknown): RestCandle[] {
  if (!Array.isArray(raw)) return [];
  const mapped: RestCandle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const time = num(row[0]);
    const low = positive(row[1]);
    const high = positive(row[2]);
    const open = positive(row[3]);
    const close = positive(row[4]);
    const volume = num(row[5]) ?? 0;
    if (time === null || low === null || high === null || open === null || close === null) continue;
    if (high < low) continue;
    mapped.push({ time: Math.floor(time / 60) * 60, open, high, low, close, volume: Math.max(0, volume) });
  }
  mapped.sort((a, b) => a.time - b.time);
  const out: RestCandle[] = [];
  for (const c of mapped) {
    const prev = out[out.length - 1];
    if (prev && prev.time === c.time) out[out.length - 1] = c;
    else out.push(c);
  }
  return out;
}
