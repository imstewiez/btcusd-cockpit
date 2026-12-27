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
  if (price === null || qty === null || ts === null || typeof d.m !== "boolean") return null;
  return { price, qty, ts, buyerMaker: d.m };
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
  // Only event time E is a valid receive/send timestamp; T is the next funding time.
  const ts = num(d.E);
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
    if (raw.type === "snapshot") {
      // A snapshot is authoritative for every field: absent or unparsable
      // keys become null so stale prior values are cleared, never retained.
      fields[key] = wireKey in data ? num(data[wireKey]) : null;
    } else if (wireKey in data) {
      // For deltas skip malformed fields so they never wipe the last valid value.
      const val = num(data[wireKey]);
      if (val !== null) fields[key] = val;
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
export function parseCoinbaseTrades(raw: unknown, product: string, _nowMs: number): CoinbaseTrade[] {
  if (!isRecord(raw) || raw.channel !== "market_trades" || !Array.isArray(raw.events)) return [];
  const out: CoinbaseTrade[] = [];
  for (const ev of raw.events) {
    if (!isRecord(ev) || !Array.isArray(ev.trades)) continue;
    for (const t of ev.trades) {
      if (!isRecord(t) || t.product_id !== product) continue;
      const price = positive(t.price);
      const qty = positive(t.size);
      if (price === null || qty === null) continue;
      // Never synthesize a timestamp from local receive time; drop unparseable frames.
      const tMs = typeof t.time === "string" ? Date.parse(t.time) : NaN;
      if (!Number.isFinite(tMs) || tMs <= 0) continue;
      const ts = tMs;
      // Do not fabricate an identity when trade_id is absent; the hub only
      // dedupes trades that carry a real exchange id.
      const id = typeof t.trade_id === "string" || typeof t.trade_id === "number" ? String(t.trade_id) : "";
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
  // A ticker missing a usable mark price is not a valid snapshot; reject it so
  // the REST poller never beats health or clears fields on a malformed payload.
  if (f.markPrice == null || f.markPrice <= 0) return null;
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
    const volume = num(row[5]);
    if (
      time === null ||
      time <= 0 ||
      low === null ||
      high === null ||
      open === null ||
      close === null ||
      volume === null ||
      volume < 0
    ) {
      continue;
    }
    // OHLC consistency: high must bound every price, low must be bounded by them.
    if (high < low || high < open || high < close || low > open || low > close) continue;
    mapped.push({ time: Math.floor(time / 60) * 60, open, high, low, close, volume });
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

/* ------------------------------------------------------------------ */
/* REST: derivatives analytics pollers                                 */
/* ------------------------------------------------------------------ */

/** One observation of a long/short (or buy/sell) ratio with side shares. */
export interface RatioPoint {
  ts: number;
  /** Primary / secondary ratio (long/short accounts, or taker buy/sell). */
  ratio: number;
  /** Primary side share in percent (long, or taker buy). */
  primaryPct: number;
  secondaryPct: number;
}

function sortedRatioPoints(points: RatioPoint[]): RatioPoint[] | null {
  if (points.length === 0) return null;
  points.sort((a, b) => a.ts - b.ts);
  const out: RatioPoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.ts === p.ts) out[out.length - 1] = p;
    else out.push(p);
  }
  return out.length > 0 ? out : null;
}

/**
 * Binance USD-M long/short ratio endpoints (global accounts, top accounts,
 * top positions) return [{ longAccount, shortAccount, longShortRatio, timestamp }].
 * Shares are fractions 0..1; timestamp is the 5m bar open in ms.
 */
export function parseBinanceRatioSeries(raw: unknown): RatioPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const points: RatioPoint[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const ts = num(item.timestamp);
    const longShare = num(item.longAccount);
    const shortShare = num(item.shortAccount);
    const ratio = num(item.longShortRatio);
    if (ts === null || ts <= 0 || longShare === null || shortShare === null || ratio === null) continue;
    if (longShare <= 0 || shortShare <= 0 || longShare > 1 || shortShare > 1) continue;
    if (Math.abs(longShare + shortShare - 1) > 0.02) continue;
    if (ratio <= 0 || ratio > 1000) continue;
    points.push({ ts, ratio, primaryPct: longShare * 100, secondaryPct: shortShare * 100 });
  }
  return sortedRatioPoints(points);
}

/** Binance taker buy/sell volume ratio series: buySellRatio + timestamp. */
export function parseBinanceTakerSeries(raw: unknown): RatioPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const points: RatioPoint[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const ts = num(item.timestamp);
    const ratio = num(item.buySellRatio);
    if (ts === null || ts <= 0 || ratio === null || ratio <= 0 || ratio > 1000) continue;
    const primaryPct = (ratio / (1 + ratio)) * 100;
    points.push({ ts, ratio, primaryPct, secondaryPct: 100 - primaryPct });
  }
  return sortedRatioPoints(points);
}

/** Bybit V5 account-ratio (buyRatio/sellRatio = long/short account shares). */
export function parseBybitAccountRatio(raw: unknown): RatioPoint[] | null {
  if (!isRecord(raw) || raw.retCode !== 0 || !isRecord(raw.result) || !Array.isArray(raw.result.list)) return null;
  const points: RatioPoint[] = [];
  for (const item of raw.result.list) {
    if (!isRecord(item)) continue;
    const ts = num(item.timestamp);
    const buy = num(item.buyRatio);
    const sell = num(item.sellRatio);
    if (ts === null || ts <= 0 || buy === null || sell === null) continue;
    if (buy <= 0 || sell <= 0 || buy > 1 || sell > 1 || Math.abs(buy + sell - 1) > 0.02) continue;
    points.push({ ts, ratio: buy / sell, primaryPct: buy * 100, secondaryPct: sell * 100 });
  }
  return sortedRatioPoints(points);
}

export interface BinanceOpenInterestSnapshot {
  oiBtc: number;
  exchangeTs: number;
}

/** Binance USD-M open interest: { symbol, openInterest (BTC), time }. */
export function parseBinanceOpenInterest(raw: unknown, symbol: string): BinanceOpenInterestSnapshot | null {
  if (!isRecord(raw) || raw.symbol !== symbol) return null;
  const oiBtc = positive(raw.openInterest);
  const exchangeTs = num(raw.time);
  if (oiBtc === null || exchangeTs === null || exchangeTs <= 0) return null;
  return { oiBtc, exchangeTs };
}

export interface OkxOpenInterestSnapshot {
  oiBtc: number;
  oiUsd: number;
  exchangeTs: number;
}

/** OKX SWAP open interest: oiCcy is BTC contracts, oiUsd is USD notional. */
export function parseOkxOpenInterest(raw: unknown, instId: string): OkxOpenInterestSnapshot | null {
  if (!isRecord(raw) || raw.code !== "0" || !Array.isArray(raw.data)) return null;
  const row = raw.data.find((d): d is Record<string, unknown> => isRecord(d) && d.instId === instId);
  if (!row) return null;
  const oiBtc = positive(row.oiCcy);
  const oiUsd = positive(row.oiUsd);
  const exchangeTs = num(row.ts);
  if (oiBtc === null || oiUsd === null || exchangeTs === null || exchangeTs <= 0) return null;
  return { oiBtc, oiUsd, exchangeTs };
}

export interface OkxFundingSnapshot {
  ratePct: number;
  nextFundingTime: number;
  exchangeTs: number | null;
}

/** OKX SWAP funding: fundingRate decimal (current period), fundingTime = next settlement. */
export function parseOkxFunding(raw: unknown, instId: string): OkxFundingSnapshot | null {
  if (!isRecord(raw) || raw.code !== "0" || !Array.isArray(raw.data)) return null;
  const row = raw.data.find((d): d is Record<string, unknown> => isRecord(d) && d.instId === instId);
  if (!row) return null;
  const rate = num(row.fundingRate);
  const fundingTime = num(row.fundingTime);
  const exchangeTs = num(row.ts);
  if (rate === null || Math.abs(rate) > 0.05 || fundingTime === null || fundingTime <= 0) return null;
  return { ratePct: rate * 100, nextFundingTime: fundingTime, exchangeTs: exchangeTs !== null && exchangeTs > 0 ? exchangeTs : null };
}

export interface FearGreedSnapshot {
  value: number;
  label: string;
  publishedAt: number;
}

/** alternative.me Crypto Fear & Greed Index (daily, 0..100). */
export function parseFearGreed(raw: unknown): FearGreedSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const first = raw.data[0];
  if (!isRecord(first)) return null;
  const value = num(first.value);
  const tsRaw = num(first.timestamp);
  if (value === null || value < 0 || value > 100 || tsRaw === null || tsRaw <= 0) return null;
  if (typeof first.value_classification !== "string") return null;
  const label = first.value_classification.trim();
  if (label === "") return null;
  return {
    value,
    label: label.slice(0, 60),
    publishedAt: tsRaw < 1e12 ? tsRaw * 1000 : tsRaw,
  };
}
