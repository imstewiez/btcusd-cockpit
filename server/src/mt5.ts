import { execFile, execFileSync } from "node:child_process";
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
  return null;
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

function runPython(python: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      python,
      args,
      { timeout: 5_500, windowsHide: true, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          if (e.killed || e.signal) {
            reject(new Error("sidecar timed out (is the MT5 terminal running and logged in?)"));
          } else {
            const tail = (stderr || "").trim().split(/\r?\n/).slice(-1)[0] ?? "";
            reject(new Error(tail ? `sidecar failed: ${tail}` : `sidecar failed: ${e.message}`));
          }
          return;
        }
        resolve(stdout);
      },
    );
  });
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
      if (bid !== null && ask !== null && bid > 0 && ask > 0 && ts !== null) {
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

export interface Mt5RunnerOptions {
  enabled: boolean;
  python: string;
  script: string;
  symbol: string;
  terminalPath: string;
  logger: Logger;
  onUpdate: (info: Mt5SidecarInfo) => void;
}

/**
 * Optional read-only MT5 sidecar. Every ~6s a short-lived Python process reads
 * account/symbol/tick/position count through the official MetaTrader5 package
 * and prints JSON. It never places or modifies orders. When no real Python
 * interpreter or MT5 terminal is available, the cockpit stays fully usable
 * with manual contract specs and reports MT5 offline.
 */
export class Mt5Runner {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private pythonPath: string | null = null;
  private inflight = false;
  private failures = 0;
  private nextAttemptAt = 0;
  private lastEmitted = "";

  constructor(private readonly opts: Mt5RunnerOptions) {}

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
    this.opts.logger.info(`MT5 sidecar: polling via ${this.pythonPath}`);
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 6_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private emit(info: Mt5SidecarInfo): void {
    // Deduplicate repeated offline states to avoid pointless UI patches.
    const key = info.available
      ? `on:${info.ts}`
      : `off:${info.detail ?? ""}`;
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.opts.onUpdate(info);
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.inflight || !this.pythonPath) return;
    if (Date.now() < this.nextAttemptAt) return;
    this.inflight = true;
    try {
      const args = [this.opts.script, "--symbol", this.opts.symbol];
      if (this.opts.terminalPath) args.push("--terminal", this.opts.terminalPath);
      const stdout = await runPython(this.pythonPath, args);
      if (this.stopped) return;
      const info = parseSidecarOutput(stdout, Date.now());
      if (info.available) {
        this.failures = 0;
        this.emit(info);
      } else {
        this.failures++;
        if (this.failures >= 3) this.nextAttemptAt = Date.now() + 60_000;
        this.emit(info);
      }
    } catch (err) {
      this.failures++;
      if (this.failures >= 3) this.nextAttemptAt = Date.now() + 60_000;
      this.opts.logger.debug(`MT5 sidecar poll: ${errorMessage(err)}`);
      this.emit({ available: false, ts: null, detail: `MT5 offline — ${errorMessage(err)}` });
    } finally {
      this.inflight = false;
    }
  }
}
