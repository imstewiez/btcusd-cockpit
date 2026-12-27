import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { TIMEFRAMES } from "../../shared/timeframes";
import { SCOPES } from "../../shared/liquidity";
import type { ClientMessage, ServerMessage, Timeframe, DashboardState } from "../../shared/types";
import { config } from "./config";
import { createContext } from "./context";
import { Hub } from "./hub";
import { createLogger, errorMessage } from "./logger";
import { PerfMonitor } from "./perf";

export interface HubServer {
  app: FastifyInstance;
  hub: Hub;
  close(): Promise<void>;
}

export interface HubServerOptions {
  /** Production waits for an exclusive listener before opening any upstream feed. */
  listen?: { host: string; port: number };
  dbPath?: string;
  /** Tests pass false to avoid live network feeds and timers. */
  startFeeds?: boolean;
  serveStatic?: boolean;
}

const WS_PATH = "/ws";
const WS_CLIENT_PING_MS = 30_000;

/** Local browser clients only. Allow the local Vite proxy and native loopback clients. */
function trustedHost(headers: IncomingMessage["headers"]): boolean {
  if (!headers.host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(headers.host)) return false;
  if (headers.origin === undefined) return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(headers.origin);
}

export async function createHubServer(opts: HubServerOptions = {}): Promise<HubServer> {
  const logger = createLogger("http");
  const perf = new PerfMonitor();
  const hub = new Hub({ dbPath: opts.dbPath });
  const context = createContext(opts.startFeeds !== false);
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  app.addHook("onRequest", async (req,reply) => {
    if (!trustedHost(req.headers)) return reply.code(403).send({error:"Local requests only"});
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    reply.header("X-Frame-Options", "DENY");
  });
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
        // A lagging consumer must reconnect to a complete snapshot, never
        // replay a long stale queue or silently drop differential updates.
        if (ws.bufferedAmount > 1_048_576) {
          ws.terminate();
          continue;
        }
        try {
          ws.send(text);
        } catch {
          // ignore per-client send failure
        }
      }
    }
  };

  let prior: Pick<DashboardState, "book" | "tape"> | undefined;
  hub.setHooks({
    onPatch: (patch) => {
      const { book, tape } = patch;
      const data = { ...patch };
      if (prior && prior.book === book) delete data.book;
      if (prior && prior.tape === tape) delete data.tape;
      prior = { book:book ?? null, tape };
      broadcast({ type: "patch", data });
    },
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
      coverage: hub.coverage(now),
      sources: hub.health.snapshot(now),
      backfilled: hub.getBackfilled(),
      wsClients: clients.size,
    };
  });

  app.get("/api/state", async () => hub.buildSnapshot(Date.now()));
  app.get("/api/research", async () => hub.research.report(Date.now()));
  app.get("/api/pressure", async () => hub.pressure(Date.now()));
  app.get("/api/depth-history", async (req,reply) => {
    const q=req.query as {scope?:unknown;since?:unknown};
    const scope=SCOPES.find(name=>name===q.scope);
    const since=Number(q.since??0);
    if(!scope||!Number.isSafeInteger(since)||since<0)return reply.code(400).send({error:"Invalid scope or timestamp"});
    return hub.depth.samples(scope,since);
  });

  app.get("/api/context", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return context.get(true);
  });

  app.get("/api/candles", async (req, reply) => {
    const tf = (req.query as { tf?: string }).tf;
    if (!tf || !TIMEFRAMES.includes(tf as Timeframe)) {
      return reply.code(400).send({ error: `tf must be one of ${TIMEFRAMES.join(", ")}` });
    }
    return hub.getCandlesMsg(tf as Timeframe);
  });

  app.get("/api/history", async (req, reply) => {
    const q = req.query as { metric?: string; hours?: unknown };
    let hours = 24;
    if (q.hours !== undefined) {
      if (typeof q.hours !== "string" || q.hours.trim() === "") {
        return reply.code(400).send({ error: "hours must be a finite number" });
      }
      hours = Number(q.hours);
      if (!Number.isFinite(hours)) {
        return reply.code(400).send({ error: "hours must be a finite number" });
      }
    }
    const res = hub.getHistory(q.metric ?? "", hours);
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
    if (pathname !== WS_PATH || !trustedHost(req.headers)) {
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
    ws.on("error", () => {
      clients.delete(ws);
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });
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

  const close = async (): Promise<void> => {
    clearInterval(clientPingTimer);
    context.close();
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

  if (opts.listen) {
    try {
      await app.listen(opts.listen);
    } catch (error) {
      await close();
      throw error;
    }
  }
  if (opts.startFeeds !== false) {
    hub.start();
    void context.get(true).catch(error => logger.warn(errorMessage(error)));
  }
  return { app, hub, close };
}
