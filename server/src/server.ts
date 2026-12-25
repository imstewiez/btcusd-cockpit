import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { TIMEFRAMES } from "../../shared/timeframes";
import type { ClientMessage, ServerMessage, Timeframe } from "../../shared/types";
import { config } from "./config";
import { Hub } from "./hub";
import { createLogger, errorMessage } from "./logger";
import { PerfMonitor } from "./perf";

export interface HubServer {
  app: FastifyInstance;
  hub: Hub;
  close(): Promise<void>;
}

export interface HubServerOptions {
  dbPath?: string;
  /** Tests pass false to avoid live network feeds and timers. */
  startFeeds?: boolean;
  serveStatic?: boolean;
}

const WS_PATH = "/ws";
const WS_CLIENT_PING_MS = 30_000;

export async function createHubServer(opts: HubServerOptions = {}): Promise<HubServer> {
  const logger = createLogger("http");
  const perf = new PerfMonitor();
  const hub = new Hub({ dbPath: opts.dbPath });
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const clients = new Map<WebSocket, { alive: boolean }>();

  const send = (ws: WebSocket, msg: ServerMessage): void => {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket will close and be removed
    }
  };

  const broadcast = (msg: ServerMessage): void => {
    if (clients.size === 0) return;
    let text: string;
    try {
      text = JSON.stringify(msg);
    } catch {
      return;
    }
    for (const ws of clients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(text);
        } catch {
          // ignore per-client send failure
        }
      }
    }
  };

  hub.setHooks({
    onPatch: (patch) => broadcast({ type: "patch", data: patch }),
    onCandles: (data) => broadcast({ type: "candles", data }),
  });

  /* ---------------------------- REST API ---------------------------- */

  app.get("/api/health", async () => {
    const now = Date.now();
    return {
      ok: true,
      serverTime: now,
      symbol: config.symbol,
      hub: perf.snapshot(),
      sources: hub.health.snapshot(now),
      backfilled: hub.getBackfilled(),
      wsClients: clients.size,
    };
  });

  app.get("/api/state", async () => hub.buildSnapshot(Date.now()));

  app.get("/api/candles", async (req, reply) => {
    const tf = (req.query as { tf?: string }).tf;
    if (!tf || !TIMEFRAMES.includes(tf as Timeframe)) {
      return reply.code(400).send({ error: `tf must be one of ${TIMEFRAMES.join(", ")}` });
    }
    return hub.getCandlesMsg(tf as Timeframe);
  });

  app.get("/api/history", async (req, reply) => {
    const q = req.query as { metric?: string; hours?: string };
    const res = hub.getHistory(q.metric ?? "", Number(q.hours ?? "24"));
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return res.data;
  });

  app.patch("/api/settings", async (req, reply) => {
    const res = hub.updateSettings(req.body);
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return res.value;
  });

  /* ------------------------- WebSocket /ws -------------------------- */

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let pathname = "";
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      pathname = "";
    }
    if (pathname !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  };
  app.server.on("upgrade", onUpgrade);

  wss.on("connection", (ws) => {
    const state = { alive: true };
    clients.set(ws, state);
    send(ws, { type: "snapshot", data: hub.buildSnapshot(Date.now()) });

    ws.on("pong", () => {
      state.alive = true;
    });
    ws.on("message", (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (typeof parsed !== "object" || parsed === null) return;
      const msg = parsed as Partial<ClientMessage>;
      if (msg.type === "ping") {
        send(ws, { type: "pong", ts: typeof msg.ts === "number" ? msg.ts : 0, serverTime: Date.now() });
      } else if (msg.type === "refresh") {
        send(ws, { type: "snapshot", data: hub.buildSnapshot(Date.now()) });
      }
    });
    ws.on("close", () => clients.delete(ws));
    ws.on("error", () => clients.delete(ws));
  });

  const clientPingTimer = setInterval(() => {
    for (const [ws, state] of clients) {
      if (!state.alive) {
        try {
          ws.terminate();
        } catch {
          clients.delete(ws);
        }
        continue;
      }
      state.alive = false;
      try {
        ws.ping();
      } catch {
        // close handler cleans up
      }
    }
  }, WS_CLIENT_PING_MS);

  /* --------------------------- Static web --------------------------- */

  if (opts.serveStatic !== false) {
    const dist = config.webDist;
    if (existsSync(resolve(dist, "index.html"))) {
      await app.register(fastifyStatic, { root: dist, prefix: "/" });
    } else {
      app.get("/", async (_req, reply) =>
        reply
          .type("text/plain; charset=utf-8")
          .send("BTCUSD cockpit hub API is running. Web build missing: run `npm run build`, or use `npm run dev` and open http://127.0.0.1:5173."),
      );
    }
  }

  await app.ready();
  perf.start();
  if (opts.startFeeds !== false) hub.start();

  const close = async (): Promise<void> => {
    clearInterval(clientPingTimer);
    perf.stop();
    for (const ws of clients.keys()) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    clients.clear();
    try {
      wss.close();
    } catch {
      // ignore
    }
    app.server.off("upgrade", onUpgrade);
    hub.stop();
    try {
      await app.close();
    } catch (err) {
      logger.debug(`app.close: ${errorMessage(err)}`);
    }
  };

  return { app, hub, close };
}
