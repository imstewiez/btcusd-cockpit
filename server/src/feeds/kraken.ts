import type { LiveQuote } from "../../../shared/types";
import { createLogger } from "../logger";
import { isRecord, parseJson } from "../normalize/parsers";
import type { HealthRegistry } from "../state/health";
import { ReconnectingWs } from "../ws-client";

const SYMBOLS = ["BTC/USD", "ETH/USD", "SOL/USD"] as const;
const TTL = 10_000;

export function parseQuote(raw: string, now: number): LiveQuote | null {
  const msg = parseJson(raw);
  if (!isRecord(msg) || msg.channel !== "ticker" || !["snapshot","update"].includes(String(msg.type))
    || !Array.isArray(msg.data) || msg.data.length !== 1) return null;
  const item: unknown = msg.data[0];
  if (!isRecord(item)) return null;
  const { symbol, bid, ask, change_pct: changePct, timestamp } = item;
  if (typeof symbol !== "string" || !SYMBOLS.some(s => s === symbol)
    || typeof bid !== "number" || typeof ask !== "number" || typeof changePct !== "number"
    || !(bid > 0) || ask < bid || !Number.isFinite(bid + ask) || !Number.isFinite(changePct)
    || typeof timestamp !== "string") return null;
  const ts = Date.parse(timestamp);
  if (!Number.isFinite(ts) || now - ts > TTL || ts > now + 2000) return null;
  return { symbol: symbol as LiveQuote["symbol"], bid, ask, changePct, ts };
}

/** A second USD venue. It never writes to the Coinbase chart, VWAP or basis. */
export class KrakenTicker {
  private quotes = new Map<string, LiveQuote>();
  private socket: ReconnectingWs;
  private lastBtc = 0;

  constructor(private readonly health: HealthRegistry, private readonly changed: () => void) {
    const disconnect = (detail: string) => {
      this.quotes.clear();
      health.setReconnecting(["kraken"], detail);
      changed();
    };
    this.socket = new ReconnectingWs({
      name: "kraken", url: "wss://ws.kraken.com/v2", logger: createLogger("kraken"),
      lastDataAt: () => this.lastBtc,
      rotationMs: 86_400_000, protocolPingIntervalMs: 8000, minBackoffMs: 2500,
      onOpen: ws => {
        this.lastBtc = Date.now();
        health.setState("kraken", "connecting");
        ws.send(JSON.stringify({ method: "subscribe", params: {
          channel: "ticker", symbol: SYMBOLS, event_trigger: "bbo",
        }}));
      },
      onMessage: (raw, ws) => {
        const now = Date.now();
        this.ingest(raw, now);
        // Heartbeats and ETH updates cannot keep a stalled BTC subscription alive.
        if (now - this.lastBtc > 30_000) ws.terminate();
      },
      onClose: (_, reason) => disconnect(reason),
      onReconnecting: ({detail}) => disconnect(detail),
    });
  }

  ingest(raw: string, now: number) {
    const quote = parseQuote(raw, now);
    if (!quote || (this.quotes.get(quote.symbol)?.ts ?? 0) > quote.ts) return;
    this.quotes.set(quote.symbol, quote);
    if (quote.symbol === "BTC/USD") {
      this.lastBtc = now;
      this.health.beat("kraken", {receivedAt: now, latencyMs: now - quote.ts});
    }
    this.changed();
  }

  fresh(now: number) {
    return Array.from(this.quotes.values()).filter(q => now - q.ts <= TTL && q.ts <= now + 2000 &&
      (q.symbol !== "BTC/USD" || this.health.isFresh("kraken", now)));
  }

  start() { this.socket.start(); }
  stop() { this.socket.stop(); this.quotes.clear(); }
}
