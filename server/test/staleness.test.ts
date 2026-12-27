import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { Hub } from "../src/hub";
import type { Logger } from "../src/logger";
import type { BybitTickerFields, BookSnapshot, RestCandle } from "../src/normalize/parsers";
import { HealthRegistry } from "../src/state/health";
import type { CandleStore } from "../src/state/candles";
import type { OiTracker } from "../src/state/oi";
import type { OrderBookTracker } from "../src/state/book";
import { ReconnectingWs } from "../src/ws-client";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const T0 = 1_800_000_000_000;

function bybitFields(over: Partial<BybitTickerFields> = {}): BybitTickerFields {
  return {
    markPrice: 50_010,
    indexPrice: 50_000,
    lastPrice: 50_009,
    bid1Price: 50_009,
    ask1Price: 50_011,
    openInterest: 100,
    openInterestValue: 5_001_000,
    fundingRate: 0.0001,
    nextFundingTime: T0 + 6 * 3_600_000,
    fundingIntervalHour: 8,
    highPrice24h: 51_000,
    lowPrice24h: 49_000,
    volume24h: 1_234,
    ...over,
  };
}

interface HubInternals {
  spot: { mid: number; bid: number | null; ask: number | null; price: number; ts: number } | null;
  bybit: BybitTickerFields;
  bybitUpdatedAt: number;
  dvol: { value: number; ts: number } | null;
  expiry: { price: number; ts: number } | null;
  book: OrderBookTracker;
  candles: CandleStore;
  oiTracker: OiTracker;
  applyBybitFields: (fields: Partial<BybitTickerFields>, replaceNulls: boolean, now: number) => void;
  refreshLevels: (now: number) => void;
}

function makeHub() {
  const hub = new Hub({ dbPath: ":memory:", now: T0, logger: silent });
  return { hub, inner: hub as unknown as HubInternals };
}

/** Seed all streams as fresh at T0, as if the live feeds had just delivered. */
function seedAllFresh(hub: Hub, inner: HubInternals): void {
  hub.health.beat("coinbase_spot", { receivedAt: T0, latencyMs: 12 });
  hub.health.beat("coinbase_book", { receivedAt: T0 });
  hub.health.beat("bybit", { receivedAt: T0, latencyMs: 18 });
  hub.health.beat("deribit", { receivedAt: T0, latencyMs: 20 });
  inner.spot = { mid: 50_000, bid: 49_999, ask: 50_001, price: 50_000, ts: T0 };
  inner.bybit = bybitFields();
  inner.bybitUpdatedAt = T0;
  const snap: BookSnapshot = {
    bids: [
      [49_999, 2],
      [49_990, 3],
    ],
    asks: [
      [50_001, 2],
      [50_010, 3],
    ],
  };
  inner.book.applySnapshot(snap, T0);
  inner.oiTracker.record(T0 - 60_000, 99);
  inner.oiTracker.record(T0, 100);
  inner.dvol = { value: 61.5, ts: T0 };
  inner.expiry = { price: 50_150, ts: T0 };
}

function waitFor(cond: () => boolean, timeoutMs = 4_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      let ok = false;
      try {
        ok = cond();
      } catch {
        ok = false;
      }
      if (ok) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("waitFor timed out"));
      }
    }, 5);
  });
}

describe("HealthRegistry staleness and reconnect states", () => {
  it("turns a streaming source stale only after its window and keeps event-driven sources ok", () => {
    const h = new HealthRegistry();
    h.register("stream", "Stream", 15_000);
    h.register("events", "Events", null);

    expect(h.snapshot(T0).find((s) => s.source === "stream")?.status).toBe("connecting");
    expect(h.isFresh("stream", T0)).toBe(false);

    h.setOpen("stream");
    h.beat("stream", { receivedAt: T0, latencyMs: 42 });
    expect(h.isFresh("stream", T0 + 15_000)).toBe(true);
    const stale = h.snapshot(T0 + 15_001).find((s) => s.source === "stream");
    expect(stale).toMatchObject({
      status: "stale",
      lastMessageAt: T0,
      ageMs: 15_001,
      latencyMs: 42,
    });
    expect(stale?.detail).toContain("No data for 15.0s");
    expect(h.isFresh("stream", T0 + 15_001)).toBe(false);

    // Quiet event-driven feeds (liquidations) stay ok indefinitely while connected.
    h.setOpen("events");
    expect(h.snapshot(T0 + 7 * 86_400_000).find((s) => s.source === "events")?.status).toBe("ok");
    h.beat("events", { receivedAt: T0 });
    const quiet = h.snapshot(T0 + 3 * 86_400_000).find((s) => s.source === "events");
    expect(quiet).toMatchObject({ status: "ok", lastMessageAt: T0, staleAfterMs: null });
    expect(h.isFresh("events", T0 + 3 * 86_400_000)).toBe(true);
  });

  it("keeps a streaming source connecting after socket open until its first valid message", () => {
    const h = new HealthRegistry();
    h.register("stream", "Stream", 15_000);
    h.register("events", "Events", null);

    // Socket opened, no data yet: never reported ok/fresh for a streaming source.
    h.setOpen("stream");
    expect(h.snapshot(T0).find((s) => s.source === "stream")).toMatchObject({
      status: "connecting",
      lastMessageAt: null,
      ageMs: null,
    });
    expect(h.isFresh("stream", T0 + 60_000)).toBe(false);

    // Event-driven sources are ok as soon as the socket opens (quiet is normal).
    h.setOpen("events");
    expect(h.snapshot(T0).find((s) => s.source === "events")?.status).toBe("ok");
    expect(h.isFresh("events", T0 + 60_000)).toBe(true);

    // Reopening cannot promote the previous connection's last reading to fresh.
    h.beat("stream", { receivedAt: T0 - 1_000 });
    h.setReconnecting(["stream"], "socket closed");
    h.setOpen("stream");
    expect(h.snapshot(T0).find((s) => s.source === "stream")?.status).toBe("connecting");
    h.beat("stream", { receivedAt: T0 });
    expect(h.snapshot(T0).find((s) => s.source === "stream")?.status).toBe("ok");

    // Defensive: an ok streaming source with no message timestamp is stale.
    const raw = h as unknown as { entries: Map<string, { status: string; lastMessageAt: number | null }> };
    const entry = raw.entries.get("stream");
    if (entry) {
      entry.status = "ok";
      entry.lastMessageAt = null;
    }
    expect(h.snapshot(T0).find((s) => s.source === "stream")).toMatchObject({
      status: "stale",
      detail: "No valid data received yet",
    });
    expect(h.isFresh("stream", T0)).toBe(false);
  });

  it("marks a transport and its dependent sources as reconnecting", () => {
    const h = new HealthRegistry();
    h.register("bybit", "Bybit", 10_000);
    h.register("bybit_liq", "Bybit liq", null);
    h.setOpen("bybit");
    h.setOpen("bybit_liq");
    h.setReconnecting(["bybit", "bybit_liq"], "socket closed (1006)");
    const snap = h.snapshot(T0);
    expect(snap.find((s) => s.source === "bybit")).toMatchObject({
      status: "reconnecting",
      detail: "socket closed (1006)",
    });
    expect(snap.find((s) => s.source === "bybit_liq")?.status).toBe("reconnecting");
    expect(h.isFresh("bybit", T0)).toBe(false);
    expect(h.isFresh("bybit_liq", T0)).toBe(false);
  });
});

describe("Hub withholds derived metrics when feeds go stale or reconnect", () => {
  it("reports fresh values while feeds are fresh and withholds them after each source window", () => {
    const { hub, inner } = makeHub();
    try {
      seedAllFresh(hub, inner);

      const fresh = hub.buildSnapshot(T0 + 1_000);
      expect(fresh.reference).toMatchObject({ price: 50_000, kind: "spot" });
      expect(fresh.perp).toMatchObject({ mark: 50_010, source: "Bybit BTCUSDT mark" });
      expect(fresh.basis).toMatchObject({ abs: 10, pct: 0.02 });
      expect(fresh.mt5Equivalent?.price).toBe(50_000);
      expect(fresh.health.find((s) => s.source === "coinbase_spot")?.status).toBe("ok");
      expect(fresh.oi).not.toBeNull();
      expect(fresh.oi?.windows["1m"].ready).toBe(true);
      expect(fresh.funding).toMatchObject({ ratePct: 0.01, source: "Bybit BTCUSDT" });
      expect(fresh.dvol).toMatchObject({ dvol: 61.5, estimatedExpirationPrice: 50_150 });
      expect(fresh.book).not.toBeNull();
      expect(fresh.book?.mid).toBeCloseTo(50_000, 6);

      // Spot and book expire before perpetual marks and DVOL.
      expect(hub.buildSnapshot(T0 + 4999).book).not.toBeNull();
      const staleSpot = hub.buildSnapshot(T0 + 5001);
      expect(staleSpot.book).toBeNull();
      expect(staleSpot.basis.spot).toBeNull();
      expect(staleSpot.perp).not.toBeNull();
      const partial = hub.buildSnapshot(T0 + 16_000);
      expect(partial.reference).toBeNull();
      expect(partial.mt5Equivalent).toBeNull();
      expect(partial.perp).toBeNull();
      expect(partial.basis).toMatchObject({ spot: null, perpMark: null, abs: null, pct: null, ts: null });
      expect(partial.oi).toBeNull();
      expect(partial.funding).toBeNull();
      expect(partial.book).toBeNull();
      expect(partial.dvol?.dvol).toBe(61.5); // 16s < 20s Deribit window
      const healthAt16 = Object.fromEntries(partial.health.map((s) => [s.source, s.status]));
      expect(healthAt16.coinbase_spot).toBe("stale");
      expect(healthAt16.bybit).toBe("stale");
      expect(healthAt16.coinbase_book).toBe("stale");
      expect(healthAt16.deribit).toBe("ok");
      // Tags cannot use withheld inputs.
      expect(partial.regimeTags).toEqual([]);

      // +31s: every seeded time-based window has expired.
      const expired = hub.buildSnapshot(T0 + 31_000);
      expect(expired.reference).toBeNull();
      expect(expired.basis.abs).toBeNull();
      expect(expired.book).toBeNull();
      expect(expired.dvol).toBeNull();
      expect(expired.oi).toBeNull();
      expect(expired.funding).toBeNull();
      expect(expired.regimeTags).toEqual([]);
      const healthAt31 = Object.fromEntries(expired.health.map((s) => [s.source, s.status]));
      expect(healthAt31.coinbase_book).toBe("stale");
      expect(healthAt31.deribit).toBe("stale");
      // Last valid timestamps/ages remain visible for the operator.
      const spotHealth = expired.health.find((s) => s.source === "coinbase_spot");
      expect(spotHealth).toMatchObject({ status: "stale", lastMessageAt: T0, ageMs: 31_000 });
    } finally {
      hub.stop();
    }
  });

  it("falls back to the perp mark when spot is stale, with spot-based basis withheld", () => {
    const { hub, inner } = makeHub();
    try {
      // Spot delivered at T0; Bybit + Deribit delivered at T0 + 20s.
      const T1 = T0 + 20_000;
      hub.health.beat("coinbase_spot", { receivedAt: T0, latencyMs: 10 });
      inner.spot = { mid: 49_000, bid: 48_999, ask: 49_001, price: 49_000, ts: T0 };
      hub.health.beat("bybit", { receivedAt: T1, latencyMs: 15 });
      inner.bybit = bybitFields();
      inner.bybitUpdatedAt = T1;
      inner.oiTracker.record(T1, 100);

      const snap = hub.buildSnapshot(T1 + 1_000);
      expect(snap.health.find((s) => s.source === "coinbase_spot")?.status).toBe("stale");
      expect(snap.reference).toMatchObject({
        price: 50_010,
        kind: "perp_mark_fallback",
        source: "Bybit BTCUSDT mark (spot fallback)",
        healthSource: "bybit",
      });
      expect(snap.mt5Equivalent).toMatchObject({
        price: 50_010,
        kind: "perp_mark_fallback",
      });
      expect(snap.basis).toMatchObject({
        spot: null,
        perpMark: 50_010,
        abs: null,
        pct: null,
        ts: null,
      });
      // OI/funding depend on the fresh Bybit feed, so they stay available.
      expect(snap.oi).not.toBeNull();
      expect(snap.funding).not.toBeNull();
    } finally {
      hub.stop();
    }
  });

  it("ignores empty Bybit deltas for timestamp freshness and clears fields only on snapshots", () => {
    const { hub, inner } = makeHub();
    try {
      inner.applyBybitFields(bybitFields(), true, T0);
      expect(inner.bybitUpdatedAt).toBe(T0);

      // Empty or null-only deltas must not refresh the ticker timestamp or fields.
      inner.applyBybitFields({}, false, T0 + 5_000);
      inner.applyBybitFields({ markPrice: null, openInterest: null }, false, T0 + 6_000);
      expect(inner.bybitUpdatedAt).toBe(T0);
      expect(inner.bybit.markPrice).toBe(50_010);
      expect(inner.bybit.openInterest).toBe(100);

      // A real delta refreshes the timestamp and only changes present keys.
      inner.applyBybitFields({ markPrice: 50_020 }, false, T0 + 7_000);
      expect(inner.bybitUpdatedAt).toBe(T0 + 7_000);
      expect(inner.bybit.markPrice).toBe(50_020);
      expect(inner.bybit.openInterest).toBe(100);

      // An authoritative snapshot clears absent fields (no stale OI carried over).
      inner.applyBybitFields(bybitFields({ markPrice: 50_030, openInterest: null, openInterestValue: null }), true, T0 + 8_000);
      expect(inner.bybit.markPrice).toBe(50_030);
      expect(inner.bybit.openInterest).toBeNull();
      expect(inner.bybitUpdatedAt).toBe(T0 + 8_000);
    } finally {
      hub.stop();
    }
  });

  it("withholds Bybit-derived values immediately when the transport is reconnecting", () => {
    const { hub, inner } = makeHub();
    try {
      seedAllFresh(hub, inner);
      hub.health.setReconnecting(["bybit"], "socket closed (1006)");
      const snap = hub.buildSnapshot(T0 + 1_000);
      // Spot remains fresh, so the reference still uses Coinbase, but every
      // Bybit-dependent value is withheld until the feed is back.
      expect(snap.reference).toMatchObject({ price: 50_000, kind: "spot" });
      expect(snap.perp).toBeNull();
      expect(snap.basis).toMatchObject({ spot: 50_000, perpMark: null, abs: null, pct: null });
      expect(snap.oi).toBeNull();
      expect(snap.funding).toBeNull();
      expect(snap.health.find((s) => s.source === "bybit")).toMatchObject({
        status: "reconnecting",
        detail: "socket closed (1006)",
      });
      expect(snap.regimeTags).toEqual([]);
    } finally {
      hub.stop();
    }
  });

  it("keeps levels at their last valid timestamp while Coinbase spot is stale", () => {
    const { hub, inner } = makeHub();
    try {
      const dayStart = Math.floor(T0 / 86_400_000) * 86_400;
      const m5: RestCandle[] = [];
      const lastBucket = Math.floor(T0 / 300_000) * 300_000;
      for (let tMs = dayStart * 1000; tMs <= lastBucket; tMs += 300_000) {
        const isOpen = tMs === dayStart * 1000;
        m5.push({
          time: tMs / 1000,
          open: 50_000,
          high: isOpen ? 50_100 : 50_050,
          low: isOpen ? 49_900 : 49_950,
          close: 50_000,
          volume: 1,
        });
      }
      inner.candles.applyBackfill("M5", m5, T0);
      inner.candles.applyBackfill(
        "D1",
        [{ time: dayStart - 86_400, open: 49_000, high: 50_500, low: 48_000, close: 50_000, volume: 10 }],
        T0,
      );

      hub.health.beat("coinbase_spot", { receivedAt: T0, latencyMs: 10 });
      inner.refreshLevels(T0);
      const live = hub.buildSnapshot(T0 + 1_000).levels;
      expect(live.ts).toBe(T0);
      expect(live.sessionHigh).toBe(50_100);
      expect(live.sessionLow).toBe(49_900);
      expect(live.previousDayHigh).toBe(50_500);
      expect(live.vwap).not.toBeNull();

      // +16s: spot is stale. Refresh must not advance ts or values.
      inner.refreshLevels(T0 + 16_000);
      const stale = hub.buildSnapshot(T0 + 16_000).levels;
      expect(stale.ts).toBe(T0);
      expect(stale.sessionHigh).toBe(50_100);
      expect(stale.vwap).toBe(live.vwap);

      // Recovery refreshes the levels and their timestamp again.
      hub.health.beat("coinbase_spot", { receivedAt: T0 + 20_000, latencyMs: 9 });
      inner.refreshLevels(T0 + 20_000);
      const recovered = hub.buildSnapshot(T0 + 20_000).levels;
      expect(recovered.ts).toBe(T0 + 20_000);
      expect(recovered.sessionHigh).toBe(50_100);
    } finally {
      hub.stop();
    }
  });
});

describe("ReconnectingWs failover", () => {
  it("reports reconnecting after a dropped socket and recovers with automatic backoff", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    const port = (wss.address() as AddressInfo).port;

    const health = new HealthRegistry();
    health.register("demo", "Demo feed", 15_000);
    let serverConnections = 0;
    let closes = 0;
    let reconnects = 0;
    const messages: string[] = [];

    wss.on("connection", (socket) => {
      serverConnections++;
      if (serverConnections === 1) {
        // Drop the first connection shortly after the handshake completes.
        setTimeout(() => socket.close(1011, "boom"), 15);
      } else {
        socket.send("hi");
      }
    });

    const client = new ReconnectingWs({
      name: "staleness-test",
      url: `ws://127.0.0.1:${port}`,
      logger: silent,
      minBackoffMs: 25,
      maxBackoffMs: 50,
      protocolPingIntervalMs: 60_000,
      onOpen: () => health.setOpen("demo"),
      onMessage: (raw) => {
        messages.push(raw);
        health.beat("demo", { receivedAt: Date.now() });
      },
      onClose: (_code, detail) => {
        closes++;
        health.setReconnecting(["demo"], detail);
      },
      onReconnecting: ({ detail }) => {
        reconnects++;
        health.setReconnecting(["demo"], detail);
      },
    });

    try {
      client.start();
      await waitFor(() => closes >= 1 && reconnects >= 1);
      const during = health.snapshot().find((s) => s.source === "demo");
      expect(during?.status).toBe("reconnecting");
      expect(during?.detail).toBeTruthy();
      expect(health.isFresh("demo")).toBe(false);

      await waitFor(() => serverConnections >= 2 && messages.includes("hi") && client.connected);
      const after = health.snapshot().find((s) => s.source === "demo");
      expect(after?.status).toBe("ok");
      expect(after?.lastMessageAt).not.toBeNull();
      expect(client.send({ type: "hello" })).toBe(true);
    } finally {
      client.stop();
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it("aborts a rejected handshake promptly and reconnects instead of waiting for the timeout", async () => {
    let requests = 0;
    const server = createServer();
    server.on("upgrade", (_req, socket) => {
      requests++;
      socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const details: string[] = [];

    const client = new ReconnectingWs({
      name: "reject-test",
      url: `ws://127.0.0.1:${port}`,
      logger: silent,
      minBackoffMs: 25,
      maxBackoffMs: 50,
      handshakeTimeoutMs: 30_000,
      protocolPingIntervalMs: 60_000,
      onMessage: () => {},
      onClose: (_code, detail) => details.push(detail),
    });
    try {
      client.start();
      // Two rejected handshakes in well under the 30s handshake timeout.
      await waitFor(() => details.length >= 2, 2_000);
      expect(details[0]).toContain("HTTP 403");
      expect(requests).toBeGreaterThanOrEqual(2);
    } finally {
      client.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
