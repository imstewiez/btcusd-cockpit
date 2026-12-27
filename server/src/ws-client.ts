import WebSocket from "ws";
import type { Logger } from "./logger";
import { errorMessage } from "./logger";

export interface ReconnectingWsOptions {
  name: string;
  url: string;
  logger: Logger;
  onOpen?: (ws: WebSocket) => void;
  onMessage: (raw: string, ws: WebSocket) => void;
  onClose?: (code: number, reason: string) => void;
  onReconnecting?: (info: { attempt: number; delayMs: number; detail: string }) => void;
  /** Header overrides; a browser-like User-Agent is always sent. */
  headers?: Record<string, string>;
  handshakeTimeoutMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  /** Terminate + reconnect if no pong is received across this window. */
  protocolPingIntervalMs?: number;
  /** Oldest required channel's most recent validated payload. Pongs do not count. */
  lastDataAt?: () => number;
  /** Rotate long-lived sockets (e.g. Binance 24h limit). */
  rotationMs?: number;
}

/**
 * Resilient WS client: handshake timeout, protocol-level ping/pong liveness,
 * exponential backoff with jitter, optional 24h rotation, clean stop.
 * Application-level subscriptions are handled by the adapter via onOpen.
 */
export class ReconnectingWs {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private rotationTimer: NodeJS.Timeout | null = null;
  private missedPongs = 0;
  private lastCloseDetail = "";

  private readonly minBackoff: number;
  private readonly maxBackoff: number;
  private readonly handshakeTimeout: number;
  private readonly pingInterval: number;

  constructor(private readonly opts: ReconnectingWsOptions) {
    this.minBackoff = opts.minBackoffMs ?? 1_000;
    this.maxBackoff = opts.maxBackoffMs ?? 20_000;
    this.handshakeTimeout = opts.handshakeTimeoutMs ?? 15_000;
    this.pingInterval = opts.protocolPingIntervalMs ?? 15_000;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.missedPongs = 0;
    this.clearTimers();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.removeAllListeners();
        // ws emits an asynchronous error if the handshake is still in flight.
        ws.on("error", () => {});
        ws.terminate();
      } catch {
        // ignore
      }
    }
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  send(payload: unknown): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.rotationTimer) {
      clearTimeout(this.rotationTimer);
      this.rotationTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const { url, name, logger } = this.opts;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, {
        handshakeTimeout: this.handshakeTimeout,
        perMessageDeflate: false,
        maxPayload: 32 * 1024 * 1024,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
          ...this.opts.headers,
        },
      });
    } catch (err) {
      this.lastCloseDetail = `ws ctor: ${errorMessage(err)}`;
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.missedPongs = 0;

    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastCloseDetail = "";
      this.missedPongs = 0;
      logger.info(`connected ${name}`);
      this.startProtocolPing(ws);
      if (this.opts.rotationMs && this.opts.rotationMs > 0) {
        // Rotate slightly before the nominal lifetime to avoid server-side cuts.
        const jitter = Math.floor(Math.random() * 5 * 60_000);
        const delay = Math.max(60_000, this.opts.rotationMs - jitter);
        this.rotationTimer = setTimeout(() => {
          if (this.ws === ws) {
            logger.info(`rotating ${name} connection after ${Math.round(delay / 60_000)}m`);
            try {
              ws.close(1000, "scheduled rotation");
            } catch {
              // ignore
            }
          }
        }, delay);
      }
      try {
        this.opts.onOpen?.(ws);
      } catch (err) {
        logger.error(`onOpen error (${name}): ${errorMessage(err)}`);
      }
    });

    ws.on("message", (data) => {
      if (this.ws !== ws) return;
      try {
        this.opts.onMessage(data.toString(), ws);
      } catch (err) {
        logger.warn(`onMessage error (${name}): ${errorMessage(err)}`);
      }
    });

    ws.on("pong", () => {
      if (this.ws !== ws) return;
      this.missedPongs = 0;
    });

    ws.on("unexpected-response", (_req, res) => {
      this.lastCloseDetail = `HTTP ${res.statusCode} on handshake`;
      logger.warn(`${name} handshake rejected: HTTP ${res.statusCode}`);
      // Consume the body, then abort the handshake instead of leaving it hung
      // until the handshake timeout. Terminate emits close and reconnects.
      res.resume();
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    ws.on("error", (err) => {
      if (this.ws !== ws) return;
      if (!this.lastCloseDetail) this.lastCloseDetail = errorMessage(err);
      logger.debug(`${name} socket error: ${this.lastCloseDetail}`);
    });

    ws.on("close", (code, reasonBuf) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      const reason = reasonBuf.toString();
      const detail = this.lastCloseDetail || `closed (${code}${reason ? ` ${reason}` : ""})`;
      if (reason === "scheduled rotation" || detail.includes("scheduled rotation")) {
        this.lastCloseDetail = "scheduled rotation";
      }
      try {
        this.opts.onClose?.(code, detail);
      } catch {
        // ignore
      }
      if (!this.stopped) this.scheduleReconnect();
    });
  }

  private startProtocolPing(ws: WebSocket): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      const stalled = this.opts.lastDataAt && Date.now() - this.opts.lastDataAt() > 30_000;
      if (stalled || this.missedPongs >= 2) {
        this.lastCloseDetail = stalled ? "market data timeout" : "protocol ping timeout";
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        return;
      }
      this.missedPongs++;
      try {
        ws.ping();
      } catch {
        // close handler reconnects
      }
    }, this.pingInterval);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const exp = Math.min(this.maxBackoff, this.minBackoff * 2 ** this.attempt);
    const delay = Math.round(exp * (0.75 + Math.random() * 0.5));
    this.attempt = Math.min(this.attempt + 1, 8);
    const detail = this.lastCloseDetail
      ? `${this.lastCloseDetail}; retrying in ${(delay / 1000).toFixed(1)}s`
      : `Reconnecting in ${(delay / 1000).toFixed(1)}s`;
    try {
      this.opts.onReconnecting?.({ attempt: this.attempt, delayMs: delay, detail });
    } catch {
      // ignore
    }
    this.opts.logger.debug(`${this.opts.name}: ${detail}`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.lastCloseDetail = "";
      this.connect();
    }, delay);
  }
}
