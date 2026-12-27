import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Mt5AccountInfo, Mt5SidecarInfo, Mt5SymbolInfo, Mt5TickInfo } from "../../shared/types";
import type { Logger } from "./logger";
import { errorMessage } from "./logger";

function findPython(configured: string): string | null {
  if (configured && configured !== "python" && configured !== "python3") return configured;
  try {
    const out = execFileSync("where.exe", ["python"], {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split(/\r?\n/)) {
      const p = line.trim();
      // Skip the Microsoft Store alias stub (it is not a real interpreter).
      if (p && !/\\WindowsApps\\/i.test(p)) return p;
    }
  } catch {
    // no python on PATH
  }
  // Current process PATH can be stale right after installing Python (e.g. an
  // already-open terminal/IDE). Fall back to standard official install dirs.
  const roots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "Python") : "",
    "C:\\Python",
    "C:\\Program Files\\Python",
  ];
  const found: string[] = [];
  for (const root of roots) {
    if (!root) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^Python3\d+$/i.test(entry.name)) continue;
        const exe = join(root, entry.name, "python.exe");
        if (existsSync(exe)) found.push(exe);
      }
    } catch {
      // missing or unreadable install root
    }
  }
  found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return found[0] ?? null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Parse the last JSON line emitted by sidecar/mt5_readonly.py. */
export function parseSidecarOutput(stdout: string, nowMs: number): Mt5SidecarInfo {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i] as string);
    } catch {
      continue;
    }
    const obj = asRecord(parsed);
    if (!obj) continue;
    if (obj.available !== true) {
      const detail = str(obj.detail) ?? "MT5 sidecar reported unavailable";
      return { available: false, ts: null, detail: `MT5 offline — ${detail}` };
    }
    const accRaw = asRecord(obj.account);
    let account: Mt5AccountInfo | null = null;
    if (accRaw) {
      const login = num(accRaw.login);
      const balance = num(accRaw.balance);
      const equity = num(accRaw.equity);
      const leverage = num(accRaw.leverage);
      const currency = str(accRaw.currency);
      const server = str(accRaw.server);
      if (login !== null && balance !== null && equity !== null && leverage !== null && currency && server) {
        account = {
          login,
          server,
          currency,
          balance,
          equity,
          leverage,
          ...(str(accRaw.marginMode) ? { marginMode: str(accRaw.marginMode) as string } : {}),
        };
      }
    }
    const symRaw = asRecord(obj.symbol);
    let symbol: Mt5SymbolInfo | null = null;
    if (symRaw) {
      const name = str(symRaw.name);
      const digits = num(symRaw.digits);
      const tickSize = num(symRaw.tickSize);
      const tickValue = num(symRaw.tickValue);
      const contractSize = num(symRaw.contractSize);
      const volumeMin = num(symRaw.volumeMin);
      const volumeMax = num(symRaw.volumeMax);
      const volumeStep = num(symRaw.volumeStep);
      if (
        name &&
        digits !== null &&
        tickSize !== null &&
        tickSize > 0 &&
        tickValue !== null &&
        tickValue > 0 &&
        contractSize !== null &&
        volumeMin !== null &&
        volumeMax !== null &&
        volumeStep !== null
      ) {
        symbol = {
          name,
          ...(str(symRaw.description) ? { description: str(symRaw.description) as string } : {}),
          digits,
          tickSize,
          tickValue,
          contractSize,
          volumeMin,
          volumeMax,
          volumeStep,
          spreadPoints: num(symRaw.spreadPoints),
        };
      }
    }
    const tickRaw = asRecord(obj.tick);
    let tick: Mt5TickInfo | null = null;
    if (tickRaw) {
      const bid = num(tickRaw.bid);
      const ask = num(tickRaw.ask);
      const ts = num(tickRaw.ts);
      if (bid !== null && ask !== null && bid > 0 && ask >= bid && ts !== null && ts > 0) {
        tick = { bid, ask, spread: ask - bid, ts };
      }
    }
    return {
      available: true,
      ts: num(obj.ts) ?? nowMs,
      account,
      symbol,
      tick,
      positionsCount: num(obj.positionsCount),
    };
  }
  throw new Error("sidecar returned no JSON output");
}

export interface Mt5RunnerTiming {
  /** How often the persistent Python sidecar emits a JSON line (ms). */
  watchIntervalMs: number;
  /** Grace period for the first line after spawning Python (cold import can take seconds). */
  startTimeoutMs: number;
  /** Max silence between JSON lines before the sidecar is considered hung (ms). */
  staleTimeoutMs: number;
  /** Delay before restarting after a single sidecar failure (ms). */
  restartDelayMs: number;
  /** Delay before restarting once failures reach the threshold (ms). */
  failureBackoffMs: number;
  /** Consecutive sidecar failures before applying the backoff delay. */
  failureThreshold: number;
}

const DEFAULT_TIMING: Mt5RunnerTiming = {
  watchIntervalMs: 2000,
  startTimeoutMs: 15_000,
  staleTimeoutMs: 15_000,
  restartDelayMs: 2000,
  failureBackoffMs: 60_000,
  failureThreshold: 3,
};

const MAX_STDOUT_BUFFER = 2 * 1024 * 1024;
const MAX_STDERR_TAIL = 4096;

export interface Mt5RunnerOptions {
  enabled: boolean;
  python: string;
  script: string;
  symbol: string;
  terminalPath: string;
  logger: Logger;
  onUpdate: (info: Mt5SidecarInfo) => void;
  /** Optional timing overrides (tests / tuning). */
  timing?: Partial<Mt5RunnerTiming>;
  /** Optional spawn override (tests). Defaults to node:child_process spawn. */
  spawnProcess?: typeof spawn;
}

/**
 * Optional read-only MT5 sidecar. Spawns one long-lived Python process that
 * emits a JSON snapshot line every ~2s (account/symbol/tick/position count)
 * through the official MetaTrader5 package. A persistent process avoids paying
 * the slow Python + MetaTrader5 cold import on every poll; the runner watches
 * for hangs/exits and restarts with backoff. It never places or modifies
 * orders. When no real Python interpreter or MT5 terminal is available, the
 * cockpit stays fully usable with manual contract specs and reports MT5 offline.
 */
export class Mt5Runner {
  private readonly timing: Mt5RunnerTiming;
  private readonly spawnProcess: typeof spawn;
  private stopped = true;
  private pythonPath: string | null = null;
  private child: ReturnType<typeof spawn> | null = null;
  private generation = 0;
  private buffer = "";
  private lastProgressAt = 0;
  private hasLine = false;
  private stderrTail = "";
  private failures = 0;
  private lastEmitted = "";
  private watchdogTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: Mt5RunnerOptions) {
    this.timing = { ...DEFAULT_TIMING, ...opts.timing };
    this.spawnProcess = opts.spawnProcess ?? spawn;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (!this.opts.enabled) {
      this.emit({ available: false, ts: null, detail: "MT5 sidecar disabled (MT5_SIDECAR=off) — manual specs active" });
      return;
    }
    this.pythonPath = findPython(this.opts.python);
    if (!this.pythonPath) {
      this.opts.logger.info("MT5 sidecar: no real Python interpreter found; running with manual specs");
      this.emit({
        available: false,
        ts: null,
        detail: "MT5 offline — no Python interpreter found (manual specs active). Optional: install Python + MetaTrader5 package.",
      });
      return;
    }
    this.opts.logger.info(`MT5 sidecar: watching via ${this.pythonPath}`);
    this.launch();
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.clearTimers();
    this.killChild();
    this.buffer = "";
  }

  private clearTimers(): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill();
    } catch {
      // already gone
    }
  }

  private emit(info: Mt5SidecarInfo): void {
    // Deduplicate repeated offline states to avoid pointless UI patches.
    const key = info.available ? `on:${info.ts}` : `off:${info.detail ?? ""}`;
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.opts.onUpdate(info);
  }

  private launch(): void {
    if (this.stopped || !this.pythonPath) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    const gen = ++this.generation;
    this.buffer = "";
    this.stderrTail = "";
    this.hasLine = false;
    this.lastProgressAt = Date.now();

    const args = [
      this.opts.script,
      "--symbol",
      this.opts.symbol,
      "--watch",
      "--interval-ms",
      String(this.timing.watchIntervalMs),
    ];
    if (this.opts.terminalPath) args.push("--terminal", this.opts.terminalPath);

    let child: ReturnType<typeof spawn>;
    try {
      child = this.spawnProcess(this.pythonPath, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      this.fail(`sidecar failed to start: ${errorMessage(err)}`);
      return;
    }
    this.child = child;

    if (!child.stdout || !child.stderr) {
      this.fail("sidecar stdio unavailable");
      return;
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string | Buffer) => this.handleStdout(gen, String(chunk)));
    child.stderr.on("data", (chunk: string | Buffer) => {
      if (this.stopped || gen !== this.generation) return;
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-MAX_STDERR_TAIL);
    });
    child.on("error", (err: Error) => {
      if (this.stopped || gen !== this.generation) return;
      this.fail(`sidecar failed: ${errorMessage(err)}`);
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.stopped || gen !== this.generation) return;
      const why = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      const tail = this.stderrTail.trim().split(/\r?\n/).slice(-1)[0]?.trim() ?? "";
      if (tail) this.opts.logger.debug(`MT5 sidecar stderr: ${tail}`);
      this.fail(`sidecar exited (${why})`);
    });
    this.armWatchdog(gen);
  }

  private armWatchdog(gen: number): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    const limit = this.hasLine ? this.timing.staleTimeoutMs : this.timing.startTimeoutMs;
    const remaining = Math.max(1, this.lastProgressAt + limit - Date.now());
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (this.stopped || gen !== this.generation) return;
      if (this.hasLine) {
        this.fail("sidecar stopped reporting (is the MT5 terminal still running?)");
      } else {
        this.fail("sidecar startup timed out (is the MT5 terminal running and logged in?)");
      }
    }, remaining);
  }

  private handleStdout(gen: number, chunk: string): void {
    if (this.stopped || gen !== this.generation) return;
    this.buffer += chunk;
    if (this.buffer.length > MAX_STDOUT_BUFFER) {
      this.fail("sidecar output exceeded buffer limit");
      return;
    }
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "").trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleLine(gen, line);
      if (this.stopped || gen !== this.generation) return;
      newline = this.buffer.indexOf("\n");
    }
  }

  private handleLine(gen: number, line: string): void {
    if (this.stopped || gen !== this.generation) return;
    let info: Mt5SidecarInfo;
    try {
      info = parseSidecarOutput(line, Date.now());
    } catch (err) {
      this.opts.logger.debug(`MT5 sidecar non-JSON output ignored: ${errorMessage(err)}`);
      return;
    }
    this.lastProgressAt = Date.now();
    this.hasLine = true;
    this.armWatchdog(gen);
    // The sidecar process is alive even when it reports unavailable (e.g. the
    // terminal is not logged in yet); it retries initialize itself each tick.
    // Any valid JSON line proves the process itself is healthy, so reset the
    // process-failure counter rather than only on available:true.
    this.failures = 0;
    this.emit(info);
  }

  private fail(detail: string): void {
    this.failures++;
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.generation++;
    this.buffer = "";
    this.killChild();
    this.opts.logger.debug(`MT5 sidecar failure #${this.failures}: ${detail}`);
    this.emit({ available: false, ts: null, detail: `MT5 offline — ${detail}` });
    if (this.stopped) return;
    const delay =
      this.failures >= this.timing.failureThreshold ? this.timing.failureBackoffMs : this.timing.restartDelayMs;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.launch();
    }, delay);
  }
}
