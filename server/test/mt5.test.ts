import { EventEmitter } from "node:events";
import type { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { Mt5Runner, parseSidecarOutput } from "../src/mt5";
import type { Logger } from "../src/logger";
import type { Mt5SidecarInfo } from "../../shared/types";

const NOW = 1_798_232_400_000;

const quietLogger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill = vi.fn(() => {
    this.killed = true;
    return true;
  });
}

function makeFakeSpawn() {
  const children: FakeChild[] = [];
  const calls: Array<{ command: string; args: string[]; options: unknown }> = [];
  const spawnProcess = ((command: string, args: string[], options: unknown) => {
    calls.push({ command, args, options });
    const child = new FakeChild();
    children.push(child);
    return child as unknown as ChildProcess;
  }) as unknown as typeof spawn;
  return { children, calls, spawnProcess };
}

function tickLine(ts: number, bid = 49_400): string {
  return JSON.stringify({
    ...FULL,
    ts,
    tick: { bid, ask: bid + 0.5, ts },
  });
}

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
    ).toBeNull();
    expect(
      parseSidecarOutput(JSON.stringify({ available: true, tick: { bid: 100, ask: 101, ts: 0 } }), NOW).tick,
    ).toBeNull();
    expect(
      parseSidecarOutput(JSON.stringify({ available: true, tick: { bid: 100, ask: 100, ts: NOW } }), NOW).tick,
    ).toEqual({ bid: 100, ask: 100, spread: 0, ts: NOW });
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

  it("reports offline when the Python process cannot start", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "definitely-missing-python-binary.exe",
      spawnProcess: fake.spawnProcess,
      timing: { restartDelayMs: 60_000 },
    });
    runner.start();
    expect(fake.children).toHaveLength(1);
    fake.children[0]?.emit("error", new Error("spawn ENOENT"));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.available).toBe(false);
    expect(updates[0]?.ts).toBeNull();
    expect(updates[0]?.detail).toContain("spawn ENOENT");
    runner.stop();
  });

  it("spawns the watch-mode sidecar with args and streams JSON lines split across chunks", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "C:\\Python313\\python.exe",
      script: "C:/repo/sidecar/mt5_readonly.py",
      terminalPath: "C:/MT5/terminal64.exe",
      spawnProcess: fake.spawnProcess,
      timing: { watchIntervalMs: 1234, restartDelayMs: 60_000 },
    });
    runner.start();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toEqual({
      command: "C:\\Python313\\python.exe",
      args: [
        "C:/repo/sidecar/mt5_readonly.py",
        "--symbol",
        "BTCUSD",
        "--watch",
        "--interval-ms",
        "1234",
        "--terminal",
        "C:/MT5/terminal64.exe",
      ],
      options: { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    });

    const child = fake.children[0]!;
    const first = tickLine(NOW - 1000, 49_400);
    const second = tickLine(NOW, 49_410);
    child.stdout.write(first.slice(0, 25));
    expect(updates).toHaveLength(0);
    child.stdout.write(`${first.slice(25)}\n${second.slice(0, 17)}`);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.available).toBe(true);
    expect(updates[0]?.ts).toBe(NOW - 1000);
    expect(updates[0]?.tick?.bid).toBe(49_400);

    child.stdout.write(`${second.slice(17)}\r\n`);
    expect(updates).toHaveLength(2);
    expect(updates[1]?.ts).toBe(NOW);
    expect(updates[1]?.tick?.bid).toBe(49_410);

    // Late events after stop must not produce updates or a restart.
    runner.stop();
    expect(child.killed).toBe(true);
    child.stdout.write(`${tickLine(NOW + 5000, 49_500)}\n`);
    child.emit("close", 0, null);
    expect(updates).toHaveLength(2);
    expect(fake.children).toHaveLength(1);
  });

  it("keeps the process alive through unavailable payloads and dedupes repeated offline details", () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "fake-python.exe",
      spawnProcess: fake.spawnProcess,
      timing: { startTimeoutMs: 5000, staleTimeoutMs: 5000 },
    });
    runner.start();
    const child = fake.children[0]!;
    const offline = JSON.stringify({ available: false, detail: "waiting for terminal login" });

    child.stdout.write(`${tickLine(NOW)}\n`);
    child.stdout.write(`${offline}\n`);
    child.stdout.write(`${offline}\n`);
    expect(updates).toHaveLength(2);
    expect(updates[0]?.available).toBe(true);
    expect(updates[1]).toEqual({ available: false, ts: null, detail: "MT5 offline — waiting for terminal login" });
    expect(child.killed).toBe(false);

    child.stdout.write(`${tickLine(NOW + 2000, 49_420)}\n`);
    expect(updates).toHaveLength(3);
    expect(updates[2]?.available).toBe(true);
    runner.stop();
  });

  it("restarts after an exit and applies backoff once the failure threshold is reached", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "fake-python.exe",
      spawnProcess: fake.spawnProcess,
      timing: { restartDelayMs: 25, failureBackoffMs: 5000, failureThreshold: 2, startTimeoutMs: 5000 },
    });
    runner.start();
    expect(fake.children).toHaveLength(1);
    fake.children[0]?.emit("close", 7, null);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.detail).toContain("sidecar exited (code 7)");

    await vi.waitFor(() => expect(fake.children).toHaveLength(2));
    fake.children[1]?.emit("close", 7, null);
    expect(updates).toHaveLength(1); // same offline detail deduped
    await new Promise((r) => setTimeout(r, 80));
    expect(fake.children).toHaveLength(2); // still in 5 s backoff, not restarted after 25 ms

    runner.stop();
    await new Promise((r) => setTimeout(r, 40));
    expect(fake.children).toHaveLength(2);
  });

  it("marks offline and restarts when the sidecar never emits a first line", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "fake-python.exe",
      spawnProcess: fake.spawnProcess,
      timing: { startTimeoutMs: 40, staleTimeoutMs: 5000, restartDelayMs: 5000 },
    });
    runner.start();
    const child = fake.children[0]!;
    await vi.waitFor(() => expect(updates).toHaveLength(1), { timeout: 1000 });
    expect(updates[0]?.available).toBe(false);
    expect(updates[0]?.detail).toMatch(/startup timed out/);
    expect(child.killed).toBe(true);
    runner.stop();
  });

  it("marks offline and kills a hung sidecar when JSON output goes stale, then restarts", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "fake-python.exe",
      spawnProcess: fake.spawnProcess,
      timing: { startTimeoutMs: 5000, staleTimeoutMs: 50, restartDelayMs: 25, failureBackoffMs: 5000 },
    });
    runner.start();
    const first = fake.children[0]!;
    first.stdout.write(`${tickLine(NOW)}\n`);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.available).toBe(true);

    await vi.waitFor(() => expect(updates).toHaveLength(2), { timeout: 1000 });
    expect(updates[1]?.available).toBe(false);
    expect(updates[1]?.detail).toMatch(/stopped reporting/);
    expect(first.killed).toBe(true);

    await vi.waitFor(() => expect(fake.children).toHaveLength(2), { timeout: 1000 });
    const second = fake.children[1]!;
    await vi.waitFor(() => {
      second.stdout.write(`${tickLine(NOW + 1000, 49_430)}\n`);
      expect(updates.at(-1)?.available).toBe(true);
    });
    runner.stop();
  });

  it("does not emit duplicate offline states on repeated failures", async () => {
    const fake = makeFakeSpawn();
    const { runner, updates } = makeRunner({
      python: "definitely-missing-python-binary.exe",
      spawnProcess: fake.spawnProcess,
      timing: { restartDelayMs: 60_000 },
    });
    runner.start();
    fake.children[0]?.emit("error", new Error("spawn ENOENT"));
    fake.children[0]?.emit("error", new Error("spawn ENOENT"));
    fake.children[0]?.emit("close", 1, null);
    expect(updates).toHaveLength(1);
    runner.stop();
  });
});
