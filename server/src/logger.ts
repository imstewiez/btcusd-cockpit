type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Read at emit time so `.env` loaded by config applies regardless of import order. */
function minLevel(): number {
  return process.env.HUB_LOG_LEVEL === "debug" ? ORDER.debug : ORDER.info;
}

export interface Logger {
  debug: (msg: string, extra?: unknown) => void;
  info: (msg: string, extra?: unknown) => void;
  warn: (msg: string, extra?: unknown) => void;
  error: (msg: string, extra?: unknown) => void;
}

function stamp(): string {
  return new Date().toISOString().slice(11, 23);
}

export function createLogger(scope: string): Logger {
  const emit = (level: Level, msg: string, extra?: unknown) => {
    if (ORDER[level] < minLevel()) return;
    const line = `[${stamp()}] ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}`;
    const fn = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
    if (extra === undefined) fn(line);
    else {
      let text: string;
      try {
        text = typeof extra === "string" ? extra : JSON.stringify(extra);
      } catch {
        text = String(extra);
      }
      fn(line, text);
    }
  };
  return {
    debug: (m, e) => emit("debug", m, e),
    info: (m, e) => emit("info", m, e),
    warn: (m, e) => emit("warn", m, e),
    error: (m, e) => emit("error", m, e),
  };
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
