import {
  parseBinanceAggTrade,
  parseBinanceForceOrder,
  parseBinanceMarkPrice,
  parseJson,
} from "../normalize/parsers";
import type { BinanceAggTrade, BinanceMarkPrice } from "../normalize/parsers";
import type { Liquidation } from "../../../shared/types";
import type { Logger } from "../logger";
import type { HealthRegistry } from "../state/health";
import { ReconnectingWs } from "../ws-client";

export interface BinanceFeedOptions {
  url: string;
  symbol: string;
  symbolLower: string;
  logger: Logger;
  health: HealthRegistry;
  onAggTrade: (trade: BinanceAggTrade) => void;
  onMark: (mark: BinanceMarkPrice) => void;
  onLiquidation: (liq: Liquidation) => void;
}

const SOURCES = ["binance", "binance_liq", "binance_trades"];

/**
 * Binance USD-M futures market feed on the 2026 routed endpoint
 * (/market/stream with subscribe messages). Channels: markPrice@1s, aggTrade
 * and !forceOrder@arr (filtered to BTCUSDT). Rotates every 24h.
 */
export class BinanceFeed {
  private ws: ReconnectingWs;
  private lastMark = 0;
  private lastTrade = 0;

  constructor(private readonly opts: BinanceFeedOptions) {
    const { logger, health } = opts;
    this.ws = new ReconnectingWs({
      name: "binance-usdm",
      lastDataAt: () => Math.min(this.lastMark, this.lastTrade),
      url: opts.url,
      logger,
      handshakeTimeoutMs: 15_000,
      rotationMs: 24 * 3_600_000,
      onOpen: (ws) => {
        this.lastMark = this.lastTrade = Date.now();
        health.setOpen("binance");
        health.setOpen("binance_trades");
        health.setOpen("binance_liq");
        ws.send(
          JSON.stringify({
            method: "SUBSCRIBE",
            params: [`${opts.symbolLower}@markPrice@1s`, `${opts.symbolLower}@aggTrade`, "!forceOrder@arr"],
            id: 1,
          }),
        );
      },
      onMessage: (raw) => this.handle(raw),
      onClose: (_code, detail) => health.setReconnecting(SOURCES, detail),
      onReconnecting: ({ detail }) => health.setReconnecting(SOURCES, detail),
    });
  }

  start(): void {
    this.ws.start();
  }

  stop(): void {
    this.ws.stop();
  }

  private handle(raw: string): void {
    const msg = parseJson(raw);
    if (typeof msg !== "object" || msg === null) return;
    const now = Date.now();
    const { health } = this.opts;
    if ("error" in msg) {
      this.opts.logger.warn(`binance error frame: ${JSON.stringify((msg as { error: unknown }).error)}`);
      return;
    }
    // Combined stream frames wrap payloads in { stream, data }; tolerate a bare event too.
    const frame = (msg as { data?: unknown }).data;
    const data = typeof frame === "object" && frame !== null ? (frame as { e?: unknown }) : (msg as { e?: unknown });
    const event = data.e;
    if (event === "aggTrade") {
      const trade = parseBinanceAggTrade(msg, this.opts.symbol);
      if (!trade || now - trade.ts > 5000 || trade.ts > now + 2000) return;
      this.lastTrade = now;
      health.beat("binance_trades", { receivedAt: now, latencyMs: now - trade.ts });
      health.beat("binance", { receivedAt: now, latencyMs: Math.min(60_000, Math.max(0, now - trade.ts)) });
      this.opts.onAggTrade(trade);
    } else if (event === "markPriceUpdate") {
      const mark = parseBinanceMarkPrice(msg, this.opts.symbol);
      if (!mark || now - mark.ts > 10000 || mark.ts > now + 2000) return;
      this.lastMark = now;
      health.beat("binance", { receivedAt: now, latencyMs: Math.min(60_000, Math.max(0, now - mark.ts)) });
      this.opts.onMark(mark);
    } else if (event === "forceOrder") {
      const liq = parseBinanceForceOrder(msg, this.opts.symbol);
      if (!liq) return;
      health.beat("binance_liq", { receivedAt: now });
      this.opts.onLiquidation(liq);
    }
  }
}
