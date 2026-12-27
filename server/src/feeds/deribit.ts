import type { Logger } from "../logger";
import { isRecord, parseDeribitSubscription, parseJson } from "../normalize/parsers";
import type { DeribitMsg } from "../normalize/parsers";
import type { HealthRegistry } from "../state/health";
import { ReconnectingWs } from "../ws-client";

export interface DeribitFeedOptions {
  url: string;
  logger: Logger;
  health: HealthRegistry;
  onMessage: (msg: DeribitMsg) => void;
}

const CHANNELS = ["deribit_volatility_index.btc_usd", "estimated_expiration_price.btc_usd"];

/** Deribit public WS: BTC USD volatility index (DVOL) + estimated expiration price. */
export class DeribitFeed {
  private ws: ReconnectingWs;
  private lastDvol = 0;
  private lastExpiry = 0;

  constructor(private readonly opts: DeribitFeedOptions) {
    const { logger, health } = opts;
    this.ws = new ReconnectingWs({
      name: "deribit-dvol",
      lastDataAt: () => Math.min(this.lastDvol, this.lastExpiry),
      url: opts.url,
      logger,
      handshakeTimeoutMs: 15_000,
      rotationMs: 24 * 3_600_000,
      onOpen: (ws) => {
        health.setOpen("deribit");
        this.lastDvol = this.lastExpiry = Date.now();
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/subscribe", params: { channels: CHANNELS } }));
      },
      onMessage: (raw) => this.handle(raw),
      onClose: (_code, detail) => health.setReconnecting(["deribit"], detail),
      onReconnecting: ({ detail }) => health.setReconnecting(["deribit"], detail),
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
    if (!isRecord(msg)) return;
    const now = Date.now();
    if (msg.error !== undefined) {
      this.opts.logger.warn(`deribit error: ${JSON.stringify(msg.error).slice(0, 200)}`);
      return;
    }
    const parsed = parseDeribitSubscription(msg);
    if (!parsed || now - parsed.ts > 20000 || parsed.ts > now + 2000) return;
    if (parsed.channel === "dvol") this.lastDvol = now;
    else this.lastExpiry = now;
    this.opts.health.beat("deribit", { receivedAt: now, latencyMs: Math.min(60_000, Math.max(0, now - parsed.ts)) });
    this.opts.onMessage(parsed);
  }
}
