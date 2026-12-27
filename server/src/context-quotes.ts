import type { ContextQuote } from "../../shared/context";
import { config } from "./config";
import { parseCoinbaseRestCandles, parseFearGreed } from "./normalize/parsers";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
type Descriptor = Pick<ContextQuote, "id" | "label" | "source" | "url" | "unit" | "period">;
type Reading = Pick<ContextQuote, "value" | "changePct" | "classification" | "points"> & { ts: number };
interface Instrument {
  meta: Descriptor;
  endpoint: string;
  intervalMs: number;
  maxAgeMs: number;
  parse(raw: unknown, now: number): Reading | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function change(price: number, prev: unknown): number | null {
  if (!valid(prev) || prev <= 0) return null;
  const pct = (price / prev - 1) * 100;
  return Number.isFinite(pct) ? pct : null;
}

function market(id: string, label: string, symbol: string, unit: ContextQuote["unit"] = "index"): Instrument {
  const encoded = encodeURIComponent(symbol);
  return {
    meta: { id, label, unit, source: "Yahoo Finance", period: "session", url: `https://finance.yahoo.com/quote/${encoded}/` },
    endpoint: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?interval=15m&range=5d`,
    intervalMs: 5 * MINUTE,
    // Markets close on weekends and holidays. Always mark this source delayed.
    maxAgeMs: 4 * DAY,
    parse(raw, now) {
      if (!record(raw) || !record(raw.chart) || !Array.isArray(raw.chart.result)) return null;
      const row = raw.chart.result[0];
      if (!record(row) || !record(row.meta)) return null;
      const { symbol: received, regularMarketPrice: value, regularMarketTime: time, previousClose, regularMarketChangePercent } = row.meta;
      if (received !== symbol || !valid(value) || value <= 0 || !valid(time) || time <= 0 || time * 1000 > now) return null;
      const ts = time * 1000;
      // 'chartPreviousClose' refers to the beginning of the chart range, not yesterday.
      const changePct = valid(regularMarketChangePercent) ? regularMarketChangePercent : change(value, previousClose);
      const points: ContextQuote["points"] = [];
      const quotes = record(row.indicators) ? row.indicators.quote : null;
      const closes = Array.isArray(quotes) && record(quotes[0]) ? quotes[0].close : null;
      if (Array.isArray(row.timestamp) && Array.isArray(closes)) {
        for (let i = Math.max(0, row.timestamp.length - 500); i < row.timestamp.length; i++) {
          const t = row.timestamp[i];
          const v = closes[i];
          if (!valid(t) || !valid(v) || v <= 0) continue;
          const end = t * 1000 + 15 * MINUTE;
          if (end < ts && end > (points.at(-1)?.ts ?? 0) && end >= ts - 10 * DAY) points.push({ ts: end, value: v });
        }
      }
      points.push({ ts, value });
      return { ts, value, changePct, points };
    },
  };
}

const ether: Instrument = {
  meta: {
    id: "ETH", label: "ETH/USD", source: "Coinbase", period: "24h", unit: "usd",
    url: "https://exchange.coinbase.com/trade/ETH-USD",
  },
  endpoint: `${config.coinbaseRestUrl}/products/ETH-USD/candles?granularity=300`,
  intervalMs: MINUTE,
  maxAgeMs: 10 * MINUTE,
  parse(raw, now) {
    // Use completed five-minute candles only. The Coinbase timestamp marks the open.
    const all = parseCoinbaseRestCandles(raw)
      .map((c) => ({ ts: c.time * 1000 + 5 * MINUTE, value: c.close }))
      .filter((p) => p.ts <= now);
    const latest = all.at(-1);
    if (!latest) return null;
    const points = all.filter((p) => p.ts >= latest.ts - DAY);
    const prev = points.find((p) => p.ts === latest.ts - DAY);
    return { ...latest, changePct: change(latest.value, prev?.value), points };
  },
};

const sentiment: Instrument = {
  meta: {
    id: "FNG", label: "Fear & Greed", source: "Alternative.me", period: "daily", unit: "score",
    url: "https://alternative.me/crypto/fear-and-greed-index/",
  },
  endpoint: `${config.fearGreedUrl}?limit=30`,
  intervalMs: 15 * MINUTE,
  maxAgeMs: DAY + 2 * 60 * MINUTE,
  parse(raw, now) {
    if (!record(raw) || !Array.isArray(raw.data)) return null;
    const rows = new Map<number, number>();
    const latest = parseFearGreed(raw);
    if (!latest || latest.publishedAt > now) return null;
    for (const item of raw.data.slice(0, 30)) {
      const row = parseFearGreed({ data: [item] });
      if (row && row.publishedAt <= latest.publishedAt && !rows.has(row.publishedAt)) rows.set(row.publishedAt, row.value);
    }
    const points = Array.from(rows, ([ts, value]) => ({ ts, value })).sort((a, b) => a.ts - b.ts);
    return { ts: latest.publishedAt, value: latest.value, classification: latest.label, changePct: null, points };
  },
};

export const instruments: Instrument[] = [
  ether,
  market("DXY", "US Dollar Index", "DX-Y.NYB"),
  market("NDX", "Nasdaq 100", "^NDX"),
  market("US10Y", "US 10Y yield", "^TNX", "percent"),
  market("GOLD", "Gold futures", "GC=F", "usd"),
  market("IBIT", "iShares Bitcoin ETF", "IBIT", "usd"),
  market("VIX", "VIX", "^VIX"),
  market("SPX", "S&P 500", "^GSPC"),
  sentiment,
];
