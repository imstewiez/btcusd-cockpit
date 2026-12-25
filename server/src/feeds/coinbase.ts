import type { Logger } from "../logger";
import { errorMessage } from "../logger";
import {
  isCoinbaseHeartbeat,
  isRecord,
  parseCoinbaseBookSnapshot,
  parseCoinbaseBookUpdate,
  parseCoinbaseTicker,
  parseCoinbaseTrades,
  parseJson,
} from "../normalize/parsers";
import type { BookChange, BookSnapshot, CoinbaseTicker, CoinbaseTrade } from "../normalize/parsers";
import type { HealthRegistry } from "../state/health";
import { ReconnectingWs } from "../ws-client";

const PRODUCT = "BTC-USD";

export interface CoinbaseSpotFeedOptions {
  url: string;
  logger: Logger;
  health: HealthRegistry;
  onTicker: (t: CoinbaseTicker) => void;
  onTrades: (trades: CoinbaseTrade[]) => void;
}

/**
 * Coinbase Advanced Trade public WS (verified unauthenticated):
 * ticker (USD spot reference), market_trades (spot OHLCV), heartbeats.
 * One subscription message per channel, sent immediately on open.
 */
export class CoinbaseSpotFeed {
  private ws: ReconnectingWs;

  constructor(private readonly opts: CoinbaseSpotFeedOptions) {
    const { logger, health } = opts;
    this.ws = new ReconnectingWs({
      name: "coinbase-spot",
      url: opts.url,
      logger,
      handshakeTimeoutMs: 15_000,
      rotationMs: 24 * 3_600_000,
      onOpen: (ws) => {
        health.setOpen("coinbase_spot");
        for (const channel of ["ticker", "market_trades", "heartbeats"]) {
          ws.send(JSON.stringify({ type: "subscribe", product_ids: [PRODUCT], channel }));
        }
      },
      onMessage: (raw) => this.handle(raw),
      onClose: (_code, detail) => health.setReconnecting(["coinbase_spot"], detail),
      onReconnecting: ({ detail }) => health.setReconnecting(["coinbase_spot"], detail),
    });
  }

  start(): void {
    this.ws.start();
  }

  stop(): void {
    this.ws.stop();
  }

  private handle(raw: string): void {
    const now = Date.now();
    const msg = parseJson(raw);
    if (!isRecord(msg)) return;
    const opts = this.opts;
    const { health } = opts;

    if (msg.channel === "ticker") {
      const ticker = parseCoinbaseTicker(msg, PRODUCT);
      if (!ticker) return;
      health.beat("coinbase_spot", {
        receivedAt: now,
        latencyMs: ticker.ts !== null ? Math.min(60_000, Math.max(0, now - ticker.ts)) : undefined,
      });
      opts.onTicker(ticker);
      return;
    }
    if (msg.channel === "market_trades") {
      const trades = parseCoinbaseTrades(msg, PRODUCT, now);
      if (trades.length === 0) return;
      health.beat("coinbase_spot", { receivedAt: now });
      opts.onTrades(trades);
      return;
    }
    if (isCoinbaseHeartbeat(msg)) return; // liveness frame; ticker/trades drive data freshness
    if (msg.channel === "subscriptions") {
      const events = Array.isArray(msg.events) ? msg.events : [];
      for (const ev of events) {
        if (isRecord(ev) && isRecord(ev.subscriptions)) {
          opts.logger.debug(`coinbase subscriptions: ${JSON.stringify(ev.subscriptions)}`);
        }
      }
      return;
    }
    if (msg.channel === "error" || typeof msg.message === "string") {
      opts.logger.warn(`coinbase spot error: ${JSON.stringify(msg).slice(0, 240)}`);
    }
  }
}

export interface CoinbaseBookFeedOptions {
  url: string;
  logger: Logger;
  health: HealthRegistry;
  onSnapshot: (snap: BookSnapshot, nowMs: number) => void;
  onUpdate: (changes: BookChange[], nowMs: number) => void;
}

/**
 * Coinbase Exchange full order book (level2_batch) for BTC-USD. Chosen over
 * Binance top-20 depth because percentage depth bands need the full book.
 */
export class CoinbaseBookFeed {
  private ws: ReconnectingWs;

  constructor(private readonly opts: CoinbaseBookFeedOptions) {
    const { logger, health } = opts;
    this.ws = new ReconnectingWs({
      name: "coinbase-book",
      url: opts.url,
      logger,
      handshakeTimeoutMs: 15_000,
      rotationMs: 24 * 3_600_000,
      onOpen: (ws) => {
        health.setOpen("coinbase_book");
        ws.send(JSON.stringify({ type: "subscribe", product_ids: [PRODUCT], channels: ["level2_batch"] }));
      },
      onMessage: (raw) => this.handle(raw),
      onClose: (_code, detail) => health.setReconnecting(["coinbase_book"], detail),
      onReconnecting: ({ detail }) => health.setReconnecting(["coinbase_book"], detail),
    });
  }

  start(): void {
    this.ws.start();
  }

  stop(): void {
    this.ws.stop();
  }

  private handle(raw: string): void {
    const now = Date.now();
    const msg = parseJson(raw);
    if (!isRecord(msg)) return;
    const opts = this.opts;
    const { health } = opts;

    if (msg.type === "snapshot") {
      const snap = parseCoinbaseBookSnapshot(msg, PRODUCT);
      if (!snap) return;
      health.beat("coinbase_book", { receivedAt: now });
      opts.onSnapshot(snap, now);
      return;
    }
    if (msg.type === "l2update") {
      const changes = parseCoinbaseBookUpdate(msg, PRODUCT);
      if (!changes) return;
      health.beat("coinbase_book", { receivedAt: now });
      opts.onUpdate(changes, now);
      return;
    }
    if (msg.type === "error") {
      opts.logger.warn(`coinbase book error: ${String(msg.message ?? msg.reason ?? "unknown")}`);
    }
  }
}

/** Coinbase REST candle backfill (spot BTC-USD, UTC-aligned buckets). */
export interface BackfillOptions {
  baseUrl: string;
  granularitySec: number;
  bars: number;
  nowMs: number;
  logger: Logger;
  fetchStartMs?: number;
}

const REST_ATTEMPTS = 3;

export async function fetchCoinbaseCandles(opts: BackfillOptions): Promise<unknown[] | null> {
  const { baseUrl, granularitySec, bars, nowMs, logger } = opts;
  const start = opts.fetchStartMs ?? nowMs - granularitySec * 1000 * bars;
  const url =
    `${baseUrl}/products/${PRODUCT}/candles?granularity=${granularitySec}` +
    `&start=${encodeURIComponent(new Date(start).toISOString())}` +
    `&end=${encodeURIComponent(new Date(nowMs).toISOString())}`;
  for (let attempt = 1; attempt <= REST_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt === REST_ATTEMPTS) {
          logger.warn(`coinbase candle backfill HTTP ${res.status} (gran ${granularitySec})`);
          return null;
        }
      } else {
        const json: unknown = await res.json();
        if (Array.isArray(json)) return json;
        logger.warn(`coinbase candle backfill unexpected payload (gran ${granularitySec})`);
        return null;
      }
    } catch (err) {
      if (attempt === REST_ATTEMPTS) {
        logger.warn(`coinbase candle backfill failed (gran ${granularitySec}): ${errorMessage(err)}`);
        return null;
      }
    }
    await new Promise((r) => setTimeout(r, 800 * attempt));
  }
  return null;
}
