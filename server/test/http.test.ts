import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import type { ServerMessage, Settings } from "../../shared/types";
import { createHubServer } from "../src/server";
import type { HubServer } from "../src/server";
import { CockpitDb } from "../src/state/db";

const cleanup: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop();
    if (fn) await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-test-"));
  tempDirs.push(dir);
  return dir;
}

async function start(opts: { dbPath?: string } = {}): Promise<{ base: string; wsUrl: string; server: HubServer; dbPath: string }> {
  const dbPath = opts.dbPath ?? join(tempDir(), "cockpit.db");
  const server = await createHubServer({ dbPath, startFeeds: false, serveStatic: false });
  await server.app.listen({ host: "127.0.0.1", port: 0 });
  cleanup.push(() => server.close());
  const address = server.app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  return { base, wsUrl: `ws://127.0.0.1:${address.port}/ws`, server, dbPath };
}

it("returns public research data without exposing broker fields or making requests",async()=>{
  const {base}=await start();
  const r=await (await fetch(base+"/api/research")).json();
  expect(r).toMatchObject({bars:[],walls:[],forward:[],lastWatch:null});
  expect(r).not.toHaveProperty("mt5");
  expect(await (await fetch(base+"/api/pressure")).json()).toMatchObject({source:null,profile:[]});
});

async function json<T = unknown>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: ServerMessage[]; waitFor: (pred: (m: ServerMessage) => boolean, ms?: number) => Promise<ServerMessage> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: ServerMessage[] = [];
    const waiters: Array<{ pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }> = [];
    ws.on("message", (raw) => {
      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(raw.toString()) as ServerMessage;
      } catch {
        return;
      }
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i]!;
        if (w.pred(parsed)) {
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });
    ws.once("error", reject);
    ws.once("open", () => {
      const waitFor = (pred: (m: ServerMessage) => boolean, ms = 3_000): Promise<ServerMessage> => {
        const hit = messages.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.resolve === wrapped);
            if (idx >= 0) waiters.splice(idx, 1);
            reject(new Error(`timed out waiting for WS message; saw ${messages.map((m) => m.type).join(",")}`));
          }, ms);
          const wrapped = (m: ServerMessage): void => {
            clearTimeout(timer);
            resolve(m);
          };
          waiters.push({ pred, resolve: wrapped });
        });
      };
      resolve({ ws, messages, waitFor });
    });
  });
}

describe("Hub HTTP API (feeds off)", () => {
  it("isolates heatmap history by approved venue and validates the cursor",async()=>{
    const {base}=await start();
    for (const scope of ["All","USD","USDT","Crypto.com","Coinbase"]){
      expect(await (await fetch(base+"/api/depth-history?scope="+scope+"&since=0")).json()).toEqual([]);
    }
    for (const params of ["scope=missing","scope=USD&since=-1","scope=All&since=bad"]){
      expect((await fetch(base+"/api/depth-history?"+params)).status).toBe(400);
    }
  });
  it("limits the local account API to loopback hosts and origins", async () => {
    const { server } = await start();
    const read = (headers: Record<string,string>) =>
      server.app.inject({ method:"GET", url:"/api/state", headers });
    expect((await read({host:"outside.example"})).statusCode).toBe(403);
    expect((await read({origin:"https://outside.example"})).statusCode).toBe(403);
    const allowed = await read({origin:"http://127.0.0.1:5173"});
    expect(allowed.statusCode).toBe(200);
    expect(allowed.headers["cache-control"]).toBe("no-store");
  });

  it("rejects a second listener on the same local port", async () => {
    const { base } = await start();
    await expect(createHubServer({ dbPath:":memory:", startFeeds:false, serveStatic:false,
      listen:{host:"127.0.0.1",port:Number(new URL(base).port)} })).rejects.toMatchObject({code:"EADDRINUSE"});
    expect((await fetch(base+"/api/health")).ok).toBe(true);
  });
  it("serves /api/health with hub stats, feed registry and backfill flags", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    const body = await json<{
      ok: boolean;
      serverTime: number;
      symbol: string;
      hub: { rssMb: number; loopLagP50Ms: number | null; uptimeSec: number };
      coverage: { broker: { quoteFresh:boolean }; depth: {active:number} };
      sources: Array<{ source: string; status: string; staleAfterMs: number | null }>;
      backfilled: Record<string, boolean>;
      wsClients: number;
    }>(res);
    expect(body.ok).toBe(true);
    expect(body.symbol).toBe("BTCUSD");
    expect(body.serverTime).toBeGreaterThan(0);
    expect(body.hub.rssMb).toBeGreaterThan(0);
    expect(body.coverage.broker).toEqual({available:false,quoteFresh:false,tickAgeMs:null,status:"bridge_offline"});
    expect(body.coverage.depth.active).toBe(0);
    expect(body.hub.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(body.sources.map((s) => s.source)).toEqual([
      "coinbase_spot",
      "coinbase_book",
      "binance_trades",
      "bybit_trades",
      "binance",
      "binance_liq",
      "bybit",
      "bybit_liq",
      "deribit",
      "binance_oi",
      "binance_stats",
      "bybit_ratio",
      "okx",
      "deribit_options",
      "fear_greed",
      "kraken",
    ]);
    for (const s of body.sources) expect(s.status).toBe("connecting");
    expect(body.sources.find((s) => s.source === "binance_liq")?.staleAfterMs).toBeNull();
    expect(body.sources.find((s) => s.source === "bybit_liq")?.staleAfterMs).toBeNull();
    expect(body.backfilled).toEqual({ M1: false, M5: false, M15: false, H1: false, D1: false });
    expect(body.wsClients).toBe(0);
  });

  it("serves an empty-but-well-formed /api/state when feeds are off (no fake data)", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/state`);
    expect(res.status).toBe(200);
    const state = await json<Record<string, any>>(res);
    expect(state.symbol).toBe("BTCUSD");
    expect(state.reference).toBeNull();
    expect(state.mt5Equivalent).toBeNull();
    expect(state.perp).toBeNull();
    expect(state.basis).toMatchObject({ spot: null, perpMark: null, abs: null, pct: null, ts: null });
    expect(state.oi).toBeNull();
    expect(state.oiAggregate).toMatchObject({ complete: false, totalBtc: null, totalUsd: null });
    expect(state.oiAggregate.venues.map((v: { venue: string }) => v.venue)).toEqual(["Binance", "Bybit", "OKX"]);
    expect(state.funding).toBeNull();
    expect(state.fundingOverview).toMatchObject({ complete: false, meanPct: null });
    expect(state.longShort.rows).toHaveLength(5);
    expect(state.longShort.rows.every((r: { fresh: boolean; ratio: number | null }) => !r.fresh && r.ratio === null)).toBe(true);
    expect(state.dvol).toBeNull();
    expect(state.options).toBeNull();
    expect(state.fearGreed).toBeNull();
    expect(state.book).toBeNull();
    expect(state.regimeTags).toEqual([]);
    expect(state.liquidations).toMatchObject({
      observed: true,
      ts: null,
      longUsd5m: 0,
      shortUsd5m: 0,
      longUsd1h: 0,
      shortUsd1h: 0,
      recent: [],
    });
    expect(state.mt5).toMatchObject({ available: false, ts: null });
    expect(state.flow.source).toBe("waiting for taker trades");
    expect(state.flow.ts).toBeNull();
    expect(state.flow.windows["1m"]).toMatchObject({ ready: false, coverageSec: 0, deltaPct: null });
    expect(state.levels).toMatchObject({
      sessionHigh: null,
      sessionLow: null,
      previousDayHigh: null,
      previousDayLow: null,
      vwap: null,
    });
    expect(state.candles).toEqual({ M1: [], M5: [], M15: [], H1: [], D1: [] });
    expect(state.vwap).toEqual({ M1: [], M5: [], M15: [], H1: [], D1: [] });
    expect(state.health).toHaveLength(16);
    expect(state.settings.chartTf).toBe("M5");
    expect(state.settings.risk.balance).toBe(10_000);
  });

  it("validates /api/candles query and returns empty arrays when no data", async () => {
    const { base } = await start();
    const bad = await fetch(`${base}/api/candles?tf=H4`);
    expect(bad.status).toBe(400);
    expect((await json<{ error: string }>(bad)).error).toMatch(/tf must be one of/);
    expect((await fetch(`${base}/api/candles`)).status).toBe(400);

    const ok = await fetch(`${base}/api/candles?tf=M15`);
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ tf: "M15", candles: [], vwap: [] });
  });

  it("validates /api/history and serves persisted samples in chronological order", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "cockpit.db");
    const now = Date.now();
    const seed = new CockpitDb(dbPath);
    seed.insertSample("dvol", now - 10_000, 60.1);
    seed.insertSample("dvol", now - 5_000, 60.5);
    seed.insertSample("dvol", now - 25 * 3_600_000, 55); // outside 24h window
    seed.insertSample("dvol", now - 2_000, 61.0);
    seed.insertSample("dvol", now - 2_000, 61.25); // upsert on same timestamp
    seed.insertSample("oi", now - 3_000, 70_000);
    seed.close();

    const { base } = await start({ dbPath });
    expect((await fetch(`${base}/api/history?metric=bad`)).status).toBe(400);
    expect((await fetch(`${base}/api/history?metric=dvol&hours=abc`)).status).toBe(400);
    expect((await fetch(`${base}/api/history?metric=dvol&hours=`)).status).toBe(400);
    expect((await fetch(`${base}/api/history?metric=dvol&hours=%20`)).status).toBe(400);
    const res = await fetch(`${base}/api/history?metric=dvol&hours=24`);
    expect(res.status).toBe(200);
    const body = await json<{ metric: string; hours: number; points: Array<{ ts: number; value: number }> }>(res);
    expect(body.metric).toBe("dvol");
    expect(body.hours).toBe(24);
    expect(body.points.map((p) => p.value)).toEqual([60.1, 60.5, 61.25]);
    expect(body.points.every((p) => typeof p.ts === "number")).toBe(true);

    // Hours clamps to 1..336.
    const wide = await json<{ hours: number; points: unknown[] }>(await fetch(`${base}/api/history?metric=dvol&hours=9999`));
    expect(wide.hours).toBe(336);
    expect(wide.points.length).toBe(4);

    // Aggregate OI history metric is accepted.
    const agg = await fetch(`${base}/api/history?metric=oi_total&hours=24`);
    expect(agg.status).toBe(200);
    expect(await json<{ metric: string; points: unknown[] }>(agg)).toMatchObject({ metric: "oi_total", points: [] });
  });

  it("PATCH /api/settings merges, rejects invalid input without changes, and persists across restart", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "cockpit.db");
    const first = await start({ dbPath });

    const patch1 = await fetch(`${first.base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chartTf: "H1",
        mt5Offset: { basis: 18.5, spread: 2.5 },
        savedLevels: [{ id: "lvl-1", label: " PDH ", price: 49_926.29, color: "#FFAA00" }],
        risk: { balance: 25_000, riskPct: 1.5 },
      }),
    });
    expect(patch1.status).toBe(200);
    const saved = await json<Settings>(patch1);
    expect(saved.chartTf).toBe("H1");
    expect(saved.mt5Offset).toEqual({ basis: 18.5, spread: 2.5 });
    expect(saved.savedLevels).toEqual([
      { id: "lvl-1", label: "PDH", price: 49_926.29, color: "#ffaa00", createdAt: 0 },
    ]);
    expect(saved.risk).toMatchObject({ balance: 25_000, riskPct: 1.5, entry: 0 });

    const invalid = await fetch(`${first.base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chartTf: "M1", risk: { riskPct: 500 } }),
    });
    expect(invalid.status).toBe(400);
    expect((await json<{ error: string }>(invalid)).error).toMatch(/risk.riskPct/);

    const state = await json<{ settings: Settings }>(await fetch(`${first.base}/api/state`));
    expect(state.settings.chartTf).toBe("H1"); // invalid patch left state intact
    expect(state.settings.mt5Offset).toEqual({ basis: 18.5, spread: 2.5 });

    // Malformed JSON body is rejected by Fastify with 400.
    const malformed = await fetch(`${first.base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(malformed.status).toBe(400);

    await first.server.close();
    cleanup.pop();

    const second = await start({ dbPath });
    const reloaded = await json<{ settings: Settings; reference: unknown }>(await fetch(`${second.base}/api/state`));
    expect(reloaded.reference).toBeNull();
    expect(reloaded.settings).toEqual(saved);
  });
});

describe("Hub WebSocket /ws", () => {
  it("sends a snapshot on connect, answers ping with pong, and refreshes", async () => {
    const { wsUrl, base } = await start();
    const client = await connectWs(wsUrl);
    cleanup.push(() => {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    });

    const snapshot = await client.waitFor((m) => m.type === "snapshot");
    expect(snapshot.type).toBe("snapshot");
    if (snapshot.type === "snapshot") {
      expect(snapshot.data.symbol).toBe("BTCUSD");
      expect(snapshot.data.reference).toBeNull();
      expect(snapshot.data.health).toHaveLength(16);
    }

    const health = await json<{ wsClients: number }>(await fetch(`${base}/api/health`));
    expect(health.wsClients).toBe(1);

    client.ws.send(JSON.stringify({ type: "ping", ts: 12345 }));
    const pong = await client.waitFor((m) => m.type === "pong");
    expect(pong).toMatchObject({ type: "pong", ts: 12345 });
    if (pong.type === "pong") expect(pong.serverTime).toBeGreaterThan(0);

    client.ws.send(JSON.stringify({ type: "ping" }));
    const pong0 = await client.waitFor((m) => m.type === "pong" && m.ts === 0);
    expect(pong0).toMatchObject({ type: "pong", ts: 0 });

    client.ws.send("{garbage");
    client.ws.send(JSON.stringify({ type: "refresh" }));
    await client.waitFor(
      (m) => m.type === "snapshot" && client.messages.filter((x) => x.type === "snapshot").length >= 2,
    );
    expect(client.messages.filter((m) => m.type === "snapshot")).toHaveLength(2);
    // Invalid JSON and unknown types are ignored without closing the socket.
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    expect(client.messages.some((m) => m.type === "error")).toBe(false);
  });

  it("broadcasts coalesced patches after a settings change, carrying the new settings", async () => {
    const { wsUrl, base } = await start();
    const client = await connectWs(wsUrl);
    cleanup.push(() => {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    });
    await client.waitFor((m) => m.type === "snapshot");

    // Several quick updates should coalesce into at most a couple of patches,
    // and the latest patch must carry the final settings.
    const t0 = Date.now();
    await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mt5Offset: { basis: 10 } }),
    });
    await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mt5Offset: { basis: 12.5 }, chartTf: "M15" }),
    });

    const patch = await client.waitFor((m) => m.type === "patch" && m.data.settings?.mt5Offset.basis === 12.5, 3_000);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(100); // ran through the 125ms coalescing timer
    expect(patch.type).toBe("patch");
    if (patch.type === "patch") {
      expect(patch.data.settingsVersion).toBe(3);
      expect(patch.data.settings?.chartTf).toBe("M15");
      expect(patch.data.settings?.mt5Offset).toEqual({ basis: 12.5, spread: 0 });
      expect(patch.data.reference).toBeNull();
      expect(patch.data.lastCandles).toEqual({});
      expect(patch.data.lastVwap).toEqual({ M1: null, M5: null, M15: null, H1: null, D1: null });
      expect(patch.data.regimeTags).toEqual([]);
      expect(patch.data.health).toHaveLength(16);
    }
    const patches = client.messages.filter((m) => m.type === "patch");
    expect(patches.length).toBeLessThanOrEqual(2);
  });

  it("rejects non-/ws upgrade paths and malformed client JSON without affecting other clients", async () => {
    const { wsUrl, base } = await start();
    // Wrong path must not open a WebSocket.
    await expect(
      new Promise<void>((resolve, reject) => {
        const bad = new WebSocket(wsUrl.replace("/ws", "/other"));
        bad.once("open", () => {
          bad.close();
          reject(new Error("unexpected open"));
        });
        bad.once("error", () => resolve());
        bad.once("close", () => resolve());
      }),
    ).resolves.toBeUndefined();

    const a = await connectWs(wsUrl);
    const b = await connectWs(wsUrl);
    cleanup.push(() => a.ws.close());
    cleanup.push(() => b.ws.close());
    await a.waitFor((m) => m.type === "snapshot");
    await b.waitFor((m) => m.type === "snapshot");

    a.ws.send("not-json");
    a.ws.send(JSON.stringify({ type: "ping", ts: 7 }));
    await a.waitFor((m) => m.type === "pong" && m.ts === 7);
    b.ws.send(JSON.stringify({ type: "ping", ts: 8 }));
    await b.waitFor((m) => m.type === "pong" && m.ts === 8);
    const health = await json<{ wsClients: number }>(await fetch(`${base}/api/health`));
    expect(health.wsClients).toBe(2);
  });
});
