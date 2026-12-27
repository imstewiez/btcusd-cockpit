import type { Liquidation } from "../../../shared/types";
import type { Logger } from "../logger";
import { errorMessage } from "../logger";
import {
  isRecord,
  parseBybitLiquidations,
  parseBybitTicker,
  parseBybitTrades,
  parseJson,
  parseBybitRestTicker,
} from "../normalize/parsers";
import type { BybitTickerFields, BybitTickerMsg, BybitTrade } from "../normalize/parsers";
import type { HealthRegistry } from "../state/health";
import { ReconnectingWs } from "../ws-client";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SOURCES = ["bybit", "bybit_liq", "bybit_trades"];

export interface BybitFeedOptions {
  url: string;
  symbol: string;
  logger: Logger;
  health: HealthRegistry;
  onTicker: (msg: BybitTickerMsg) => void;
  onTrades: (trades: BybitTrade[]) => void;
  onLiquidations: (liqs: Liquidation[]) => void;
}

/**
 * Bybit V5 linear public WS: tickers (snapshot + sparse delta merge),
 * publicTrade (flow failover) and allLiquidation. Application-level ping
 * every 20s (Bybit requirement), 24h scheduled rotation.
 */
export class BybitFeed {
  private ws: ReconnectingWs;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastTicker = 0;
  private lastTrade = 0;

  constructor(private readonly opts: BybitFeedOptions) {
    const { logger, health } = opts;
    this.ws = new ReconnectingWs({
      name: "bybit-linear",
      lastDataAt: () => Math.min(this.lastTicker, this.lastTrade),
      url: opts.url,
      logger,
      handshakeTimeoutMs: 15_000,
      rotationMs: 24 * 3_600_000,
      onOpen: (ws) => {
        this.lastTicker = this.lastTrade = Date.now();
        health.setOpen("bybit");
        health.setOpen("bybit_trades");
        health.setOpen("bybit_liq");
        ws.send(
          JSON.stringify({
            op: "subscribe",
            args: [`tickers.${opts.symbol}`, `publicTrade.${opts.symbol}`, `allLiquidation.${opts.symbol}`],
          }),
        );
        this.startAppPing(ws);
      },
      onMessage: (raw) => this.handle(raw),
      onClose: (_code, detail) => {
        this.stopAppPing();
        health.setReconnecting(SOURCES, detail);
      },
      onReconnecting: ({ detail }) => health.setReconnecting(SOURCES, detail),
    });
  }

  start(): void {
    this.ws.start();
  }

  stop(): void {
    this.stopAppPing();
    this.ws.stop();
  }

  private startAppPing(ws: { readyState: number; send: (data: string) => void }): void {
    this.stopAppPing();
    this.pingTimer = setInterval(() => {
      if (!this.ws.connected) return;
      try {
        ws.send(JSON.stringify({ op: "ping" }));
      } catch {
        // socket close handler reconnects
      }
    }, 20_000);
  }

  private stopAppPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private handle(raw: string): void {
    const msg = parseJson(raw);
    if (!isRecord(msg)) return;
    const opts = this.opts;
    const { health } = opts;
    const now = Date.now();

    if (msg.op === "ping") {
      this.ws.send({ op: "pong" });
      return;
    }
    if (msg.op === "subscribe") {
      if (msg.success !== true) opts.logger.warn(`bybit subscribe failed: ${JSON.stringify(msg).slice(0, 200)}`);
      return;
    }
    if (typeof msg.topic !== "string") return;

    if (msg.topic === `tickers.${opts.symbol}`) {
      const parsed = parseBybitTicker(msg, opts.symbol);
      if (!parsed || now - parsed.ts > 10000 || parsed.ts > now + 2000) return;
      this.lastTicker = now;
      health.beat("bybit", { receivedAt: now });
      opts.onTicker(parsed);
      return;
    }
    if (msg.topic === `publicTrade.${opts.symbol}`) {
      const trades = parseBybitTrades(msg, opts.symbol).filter(t => now - t.ts <= 5000 && t.ts <= now + 2000);
      if (trades.length === 0) return;
      this.lastTrade = now;
      health.beat("bybit_trades", { receivedAt: now, latencyMs: now - trades.at(-1)!.ts });
      health.beat("bybit", { receivedAt: now });
      opts.onTrades(trades);
      return;
    }
    if (msg.topic === `allLiquidation.${opts.symbol}`) {
      const liqs = parseBybitLiquidations(msg, opts.symbol);
      if (liqs.length === 0) return;
      health.beat("bybit_liq", { receivedAt: now });
      opts.onLiquidations(liqs);
    }
  }
}

export interface BybitRestPollerOptions {
  url: string;
  symbol: string;
  intervalMs?: number;
  logger: Logger;
  health: HealthRegistry;
  /** Full snapshot fields (same shape as the WS tickers snapshot). */
  onSnapshot: (fields: BybitTickerFields) => void;
}

/**
 * Polls Bybit's tickers REST endpoint every 5s. The WS delta stream only
 * carries changed fields (open interest rarely appears in deltas), so REST
 * snapshots are the reliable source for OI samples and REST also proves the
 * venue is reachable when WS is quiet. The 5s cadence stays safely inside the
 * 10s staleness window so REST-only liveness never flickers stale.
 */
export class BybitRestPoller {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private inflight = false;

  constructor(private readonly opts: BybitRestPollerOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.opts.intervalMs ?? 5_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.inflight) return;
    this.inflight = true;
    const started = Date.now();
    try {
      const res = await fetch(this.opts.url, {
        headers: { Accept: "application/json", "User-Agent": UA },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: unknown = await res.json();
      const fields = parseBybitRestTicker(json, this.opts.symbol);
      if (!fields) throw new Error("unexpected tickers payload");
      if (this.stopped) return;
      const now = Date.now();
      this.opts.health.beat("bybit", { receivedAt: now, latencyMs: now - started });
      this.opts.onSnapshot(fields);
    } catch (err) {
      this.opts.logger.debug(`bybit REST tickers poll failed: ${errorMessage(err)}`);
    } finally {
      this.inflight = false;
    }
  }
}
