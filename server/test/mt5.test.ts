import { describe, expect, it, vi } from "vitest";
import { Mt5Runner, parseSidecarOutput } from "../src/mt5";
import type { Logger } from "../src/logger";
import type { Mt5SidecarInfo } from "../../shared/types";

const NOW = 1_798_232_400_000;

const quietLogger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

const FULL = {
  available: true,
  ts: NOW - 500,
  account: {
    login: 12345678,
    server: "PUPrime-Demo",
    currency: "USD",
    balance: 10_000,
    equity: 10_050,
    leverage: 500,
    marginMode: "hedge",
  },
  symbol: {
    name: "BTCUSD",
    description: "Bitcoin vs US Dollar",
    digits: 2,
    tickSize: 0.01,
    tickValue: 0.01,
    contractSize: 1,
    volumeMin: 0.01,
    volumeMax: 100,
    volumeStep: 0.01,
    spreadPoints: 25,
  },
  tick: { bid: 49_400, ask: 49_400.5, ts: NOW - 400 },
  positionsCount: 0,
};

describe("parseSidecarOutput", () => {
  it("parses the last JSON line even after log lines", () => {
    const stdout = [
      "MT5 initialized",
      "some warning",
      JSON.stringify(FULL),
      "",
    ].join("\r\n");
    const info = parseSidecarOutput(stdout, NOW);
    expect(info).toEqual({
      available: true,
      ts: NOW - 500,
      account: {
        login: 12345678,
        server: "PUPrime-Demo",
        currency: "USD",
        balance: 10_000,
        equity: 10_050,
        leverage: 500,
        marginMode: "hedge",
      },
      symbol: {
        name: "BTCUSD",
        description: "Bitcoin vs US Dollar",
        digits: 2,
        tickSize: 0.01,
        tickValue: 0.01,
        contractSize: 1,
        volumeMin: 0.01,
        volumeMax: 100,
        volumeStep: 0.01,
        spreadPoints: 25,
      },
      tick: { bid: 49_400, ask: 49_400.5, spread: 0.5, ts: NOW - 400 },
      positionsCount: 0,
    });
  });

  it("skips trailing non-JSON and non-object lines", () => {
    const stdout = `${JSON.stringify(FULL)}\nnoise\n[1,2]\n`;
    expect(parseSidecarOutput(stdout, NOW).available).toBe(true);
  });

  it("maps an unavailable sidecar payload", () => {
    expect(parseSidecarOutput(JSON.stringify({ available: false, detail: "terminal not running" }), NOW)).toEqual({
      available: false,
      ts: null,
      detail: "MT5 offline — terminal not running",
    });
    expect(parseSidecarOutput(JSON.stringify({ available: false }), NOW)).toEqual({
      available: false,
      ts: null,
      detail: "MT5 offline — MT5 sidecar reported unavailable",
    });
  });

  it("fills ts with nowMs and defaults optional blocks to null when valid", () => {
    const info = parseSidecarOutput(JSON.stringify({ available: true }), NOW);
    expect(info).toEqual({
      available: true,
      ts: NOW,
      account: null,
      symbol: null,
      tick: null,
      positionsCount: null,
    });
  });

  it("drops structurally invalid account, symbol and tick blocks", () => {
    const info = parseSidecarOutput(
      JSON.stringify({
        available: true,
        ts: NOW,
        account: { login: 1, server: "s", currency: "USD", balance: 1 }, // missing equity/leverage
        symbol: { name: "BTCUSD", digits: 2, tickSize: 0, tickValue: 0.01, contractSize: 1, volumeMin: 0.01, volumeMax: 1, volumeStep: 0.01 },
        tick: { bid: 0, ask: 100, ts: NOW },
      }),
      NOW,
    );
    expect(info.available).toBe(true);
    expect(info.account).toBeNull();
    expect(info.symbol).toBeNull();
    expect(info.tick).toBeNull();
  });

  it("drops symbols whose tick value/size are non-positive or missing", () => {
    const baseSymbol = FULL.symbol;
    expect(
      parseSidecarOutput(JSON.stringify({ available: true, symbol: { ...baseSymbol, tickValue: 0 } }), NOW).symbol,
    ).toBeNull();
    expect(
      parseSidecarOutput(JSON.stringify({ available: true, symbol: { ...baseSymbol, name: "" } }), NOW).symbol,
    ).toBeNull();
    expect(
      parseSidecarOutput(JSON.stringify({ available: true, tick: { bid: 100, ask: 99, ts: NOW } }), NOW).tick,
    ).toEqual({ bid: 100, ask: 99, spread: -1, ts: NOW });
  });

  it("throws when no JSON object line exists", () => {
    for (const out of ["", "plain text only", "[1,2,3]", "null", '"string"']) {
      expect(() => parseSidecarOutput(out, NOW)).toThrow(/no JSON output/);
    }
  });

  it("reads the last valid JSON object line", () => {
    const stdout = `${JSON.stringify({ available: true, ts: 1 })}\n${JSON.stringify({ available: true, ts: 2 })}\n`;
    const info = parseSidecarOutput(stdout, NOW);
    expect(info.available).toBe(true);
    expect(info.ts).toBe(2);
  });
});

describe("Mt5Runner", () => {
  function makeRunner(over: Partial<ConstructorParameters<typeof Mt5Runner>[0]> = {}) {
    const updates: Mt5SidecarInfo[] = [];
    const opts = {
      enabled: true,
      python: "python",
      script: "sidecar/mt5_readonly.py",
      symbol: "BTCUSD",
      terminalPath: "",
      logger: quietLogger,
      onUpdate: (info: Mt5SidecarInfo) => updates.push(info),
      ...over,
    };
    return { runner: new Mt5Runner(opts), updates };
  }

  it("emits an offline state immediately when disabled and never polls", () => {
    const { runner, updates } = makeRunner({ enabled: false });
    runner.start();
    runner.start(); // idempotent
    runner.stop();
    expect(updates).toEqual([
      { available: false, ts: null, detail: "MT5 sidecar disabled (MT5_SIDECAR=off) — manual specs active" },
    ]);
  });

  it("reports offline and schedules no timer when Python is absent or a Store stub", async () => {
    // On machines without real Python this drives the absent branch; with
    // Python installed we pass an unusable configured interpreter instead.
    const { runner, updates } = makeRunner({ python: "definitely-missing-python-binary.exe" });
    runner.start();
    runner.stop();
    // Either an immediate not-found update (no Python on PATH) or a poll failure.
    await vi.waitFor(() => {
      expect(updates.length).toBeGreaterThan(0);
      expect(updates[0]?.available).toBe(false);
      expect(updates[0]?.detail).toMatch(/MT5 offline/);
    });
    expect(updates[0]?.ts).toBeNull();
  });

  it("does not emit duplicate offline states on repeated failures", async () => {
    const { runner, updates } = makeRunner({ python: "definitely-missing-python-binary.exe" });
    runner.start();
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(0));
    const count = updates.length;
    runner.stop();
    // Let any in-flight poll settle.
    await new Promise((r) => setTimeout(r, 50));
    expect(updates.length).toBe(count);
  });
});
