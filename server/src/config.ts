import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = fileURLToPath(new URL("../../", import.meta.url));

const envFile = resolve(ROOT_DIR, ".env");
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // ignore malformed optional env files
  }
}

function str(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === "" ? fallback : v;
}

function num(key: string, fallback: number): number {
  const v = Number(process.env[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export interface AppConfig {
  rootDir: string;
  host: string;
  port: number;
  dbPath: string;
  webDist: string;
  symbol: string;
  binanceSymbol: string;
  binanceSymbolLower: string;
  binanceMarketUrl: string;
  bybitUrl: string;
  coinbaseWsUrl: string;
  coinbaseBookUrl: string;
  coinbaseRestUrl: string;
  deribitWsUrl: string;
  deribitRestUrl: string;
  binanceRestUrl: string;
  bybitRestUrl: string;
  okxRestUrl: string;
  fearGreedUrl: string;
  mt5: {
    enabled: boolean;
    python: string;
    script: string;
    terminalPath: string;
  };
}

export const config: AppConfig = {
  rootDir: ROOT_DIR,
  host: str("HUB_HOST", "127.0.0.1"),
  port: num("HUB_PORT", 8787),
  dbPath: str("HUB_DB_PATH", resolve(ROOT_DIR, "data", "cockpit.db")),
  webDist: str("WEB_DIST", resolve(ROOT_DIR, "web", "dist")),
  symbol: str("MT5_SYMBOL", "BTCUSD"),
  binanceSymbol: "BTCUSDT",
  binanceSymbolLower: "btcusdt",
  // 2026 routed USD-M endpoints: bare /market and /public return HTTP 404; use /stream.
  binanceMarketUrl: "wss://fstream.binance.com/market/stream",
  bybitUrl: "wss://stream.bybit.com/v5/public/linear",
  coinbaseWsUrl: "wss://advanced-trade-ws.coinbase.com",
  coinbaseBookUrl: "wss://ws-feed.exchange.coinbase.com",
  coinbaseRestUrl: "https://api.exchange.coinbase.com",
  deribitWsUrl: "wss://www.deribit.com/ws/api/v2",
  deribitRestUrl: "https://www.deribit.com/api/v2",
  binanceRestUrl: "https://fapi.binance.com",
  bybitRestUrl: "https://api.bybit.com",
  okxRestUrl: "https://www.okx.com",
  fearGreedUrl: "https://api.alternative.me/fng/",
  mt5: {
    enabled: str("MT5_SIDECAR", "auto") !== "off",
    python: str("MT5_PYTHON", "python"),
    script: resolve(ROOT_DIR, "sidecar", "mt5_readonly.py"),
    terminalPath: str("MT5_TERMINAL_PATH", ""),
  },
};

/** Freshness windows (ms) for switching/filtering derived values. */
export const FRESH = {
  spotMs: 10_000,
  perpMs: 15_000,
  flowStaleMs: 12_000,
  dvolMs: 20_000,
  oiSampleMs: 30_000,
} as const;
