import type { FearGreedState, OptionsState } from "../../../shared/types";
import { buildDeribitOptionsState } from "../../../shared/options";
import type { Logger } from "../logger";
import { errorMessage } from "../logger";
import {
  parseBinanceOpenInterest,
  parseBinanceRatioSeries,
  parseBinanceTakerSeries,
  parseBybitAccountRatio,
  parseFearGreed,
  parseJson,
  parseOkxFunding,
  parseOkxOpenInterest,
} from "../normalize/parsers";
import type { RatioPoint } from "../normalize/parsers";
import type { HealthRegistry } from "../state/health";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export interface BinanceStatsSnapshot {
  globalAccounts: RatioPoint[] | null;
  topAccounts: RatioPoint[] | null;
  topPositions: RatioPoint[] | null;
  taker: RatioPoint[] | null;
}

export interface OkxPerpSnapshot {
  oiBtc: number;
  oiUsd: number;
  fundingPct: number;
  nextFundingTime: number;
}

export interface AnalyticsCallbacks {
  onBinanceOi(snap: { oiBtc: number; ts: number }): void;
  onBinanceStats(snap: BinanceStatsSnapshot): void;
  onBybitAccounts(points: RatioPoint[]): void;
  onOkx(snap: OkxPerpSnapshot): void;
  onOptions(options: OptionsState): void;
  onFearGreed(fg: FearGreedState): void;
}

export interface AnalyticsOptions {
  binanceRestUrl: string;
  bybitRestUrl: string;
  okxRestUrl: string;
  deribitRestUrl: string;
  fearGreedUrl: string;
  binanceSymbol: string;
  bybitSymbol: string;
  okxInstId: string;
  logger: Logger;
  health: HealthRegistry;
  callbacks: AnalyticsCallbacks;
}

export interface AnalyticsFeed {
  start(): void;
  stop(): void;
}

export interface AnalyticsPollerSpecs {
  binanceOiMs: number;
  binanceStatsMs: number;
  bybitAccountsMs: number;
  okxMs: number;
  optionsMs: number;
  fearGreedMs: number;
}

export const ANALYTICS_POLL_MS: AnalyticsPollerSpecs = {
  binanceOiMs: 10_000,
  binanceStatsMs: 30_000,
  bybitAccountsMs: 30_000,
  okxMs: 10_000,
  optionsMs: 60_000,
  fearGreedMs: 300_000,
};

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const parsed = parseJson(await res.text());
  if (parsed === null) throw new Error("invalid JSON");
  return parsed;
}

interface PollerOptions<T> {
  name: string;
  source: string;
  intervalMs: number;
  logger: Logger;
  health: HealthRegistry;
  fetch: () => Promise<T>;
  onData: (data: T, now: number) => void;
}

/**
 * Sequential JSON poller (one in-flight request at a time). Health is beaten
 * only after fetch + validation succeed, so malformed/failed polls leave the
 * source to age into `stale` instead of refreshing its liveness.
 */
class Poller<T> implements AnalyticsFeed {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private inflight = false;

  constructor(private readonly opts: PollerOptions<T>) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.inflight) return;
    this.inflight = true;
    const started = Date.now();
    try {
      const data = await this.opts.fetch();
      if (this.stopped) return;
      const now = Date.now();
      this.opts.health.beat(this.opts.source, { receivedAt: now, latencyMs: now - started });
      this.opts.onData(data, now);
    } catch (err) {
      this.opts.logger.debug(`${this.opts.name} poll failed: ${errorMessage(err)}`);
    } finally {
      this.inflight = false;
    }
  }
}

/**
 * Keyless public REST pollers for CoinGlass-style derivatives context:
 * Binance open interest + long/short ratios + taker ratio, Bybit account
 * ratio, OKX open interest/funding, Deribit options book summary and the
 * alternative.me Fear & Greed Index. Every feed is isolated; failures only
 * let that source go stale.
 */
export function createAnalyticsFeeds(opts: AnalyticsOptions): AnalyticsFeed[] {
  const { callbacks: cb, logger, health } = opts;
  const b = opts.binanceRestUrl;
  const sym = opts.binanceSymbol;

  const binanceOi = new Poller<{ oiBtc: number; ts: number }>({
    name: "binance-oi",
    source: "binance_oi",
    intervalMs: ANALYTICS_POLL_MS.binanceOiMs,
    logger,
    health,
    fetch: async () => {
      const raw = await fetchJson(`${b}/fapi/v1/openInterest?symbol=${sym}`, 8_000);
      const parsed = parseBinanceOpenInterest(raw, sym);
      if (!parsed) throw new Error("invalid open interest payload");
      return { oiBtc: parsed.oiBtc, ts: Date.now() };
    },
    onData: (data) => cb.onBinanceOi(data),
  });

  const statsBase = `${b}/futures/data`;
  const statUrls = [
    `${statsBase}/globalLongShortAccountRatio?symbol=${sym}&period=5m&limit=24`,
    `${statsBase}/topLongShortAccountRatio?symbol=${sym}&period=5m&limit=24`,
    `${statsBase}/topLongShortPositionRatio?symbol=${sym}&period=5m&limit=24`,
    `${statsBase}/takerlongshortRatio?symbol=${sym}&period=5m&limit=24`,
  ];

  const binanceStats = new Poller<BinanceStatsSnapshot>({
    name: "binance-stats",
    source: "binance_stats",
    intervalMs: ANALYTICS_POLL_MS.binanceStatsMs,
    logger,
    health,
    fetch: async () => {
      const results = await Promise.allSettled(statUrls.map((u) => fetchJson(u, 8_000)));
      const parsed = results.map((r, i) => {
        if (r.status !== "fulfilled") return null;
        return i === 3 ? parseBinanceTakerSeries(r.value) : parseBinanceRatioSeries(r.value);
      });
      const snap: BinanceStatsSnapshot = {
        globalAccounts: parsed[0] ?? null,
        topAccounts: parsed[1] ?? null,
        topPositions: parsed[2] ?? null,
        taker: parsed[3] ?? null,
      };
      if (!snap.globalAccounts && !snap.topAccounts && !snap.topPositions && !snap.taker) {
        throw new Error("no long/short ratio series in payloads");
      }
      return snap;
    },
    onData: (snap) => cb.onBinanceStats(snap),
  });

  const bybitAccounts = new Poller<RatioPoint[]>({
    name: "bybit-accounts",
    source: "bybit_ratio",
    intervalMs: ANALYTICS_POLL_MS.bybitAccountsMs,
    logger,
    health,
    fetch: async () => {
      const url = `${opts.bybitRestUrl}/v5/market/account-ratio?category=linear&symbol=${opts.bybitSymbol}&period=5min&limit=24`;
      const parsed = parseBybitAccountRatio(await fetchJson(url, 8_000));
      if (!parsed) throw new Error("invalid account-ratio payload");
      return parsed;
    },
    onData: (points) => cb.onBybitAccounts(points),
  });

  const okx = new Poller<OkxPerpSnapshot>({
    name: "okx-perp",
    source: "okx",
    intervalMs: ANALYTICS_POLL_MS.okxMs,
    logger,
    health,
    fetch: async () => {
      const [oiRaw, fundRaw] = await Promise.all([
        fetchJson(`${opts.okxRestUrl}/api/v5/public/open-interest?instType=SWAP&instId=${opts.okxInstId}`, 8_000),
        fetchJson(`${opts.okxRestUrl}/api/v5/public/funding-rate?instId=${opts.okxInstId}`, 8_000),
      ]);
      const oi = parseOkxOpenInterest(oiRaw, opts.okxInstId);
      const fund = parseOkxFunding(fundRaw, opts.okxInstId);
      if (!oi || !fund) throw new Error("invalid OKX open interest/funding payload");
      return { oiBtc: oi.oiBtc, oiUsd: oi.oiUsd, fundingPct: fund.ratePct, nextFundingTime: fund.nextFundingTime };
    },
    onData: (snap) => cb.onOkx(snap),
  });

  const options = new Poller<OptionsState>({
    name: "deribit-options",
    source: "deribit_options",
    intervalMs: ANALYTICS_POLL_MS.optionsMs,
    logger,
    health,
    fetch: async () => {
      // Full option chain summary is large and can take several seconds; use a
      // generous timeout while keeping the 60s cadence and in-flight guard.
      const raw = await fetchJson(`${opts.deribitRestUrl}/public/get_book_summary_by_currency?currency=BTC&kind=option`, 30_000);
      const state = buildDeribitOptionsState(raw, Date.now());
      if (!state) throw new Error("no usable Deribit option quotes");
      return state;
    },
    onData: (state) => cb.onOptions(state),
  });

  const fearGreed = new Poller<FearGreedState>({
    name: "fear-greed",
    source: "fear_greed",
    intervalMs: ANALYTICS_POLL_MS.fearGreedMs,
    logger,
    health,
    fetch: async () => {
      const sep = opts.fearGreedUrl.includes("?") ? "&" : "?";
      const parsed = parseFearGreed(await fetchJson(`${opts.fearGreedUrl}${sep}limit=1`, 10_000));
      if (!parsed) throw new Error("invalid Fear & Greed payload");
      return { value: parsed.value, label: parsed.label, ts: parsed.publishedAt };
    },
    onData: (fg) => cb.onFearGreed(fg),
  });

  return [binanceOi, binanceStats, bybitAccounts, okx, options, fearGreed];
}
