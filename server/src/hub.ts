import { computeSessionLevels, priceChangePct } from "../../shared/indicators";
import { computeRegimeTags } from "../../shared/regime";
import { TIMEFRAMES, TF_SECONDS, floorToTimeframe } from "../../shared/timeframes";
import { activeBooks, VENUES } from "../../shared/liquidity";
import { brokerStatus, tickSpread } from "../../shared/research";
import { readMaintenance, maintenanceTracker } from "./maintenance";
import type {
  AggregateOiState,
  BasisState,
  BookState,
  Candle,
  DashboardState,
  DvolState,
  FearGreedState,
  FlowState,
  FundingOverviewState,
  FundingState,
  FundingVenueState,
  LevelSet,
  LiquidationState,
  LongShortRow,
  LongShortState,
  Mt5SidecarInfo,
  Mt5Equivalent,
  OiState,
  OiVenueState,
  OiWindow,
  OiWindowKey,
  OptionsState,
  PerpState,
  ReferenceState,
  RegimeTag,
  Settings,
  StatePatch,
  Timeframe,
} from "../../shared/types";
import { config, FRESH } from "./config";
import { createAnalyticsFeeds } from "./feeds/analytics";
import type { BinanceStatsSnapshot } from "./feeds/analytics";
import { BinanceFeed } from "./feeds/binance";
import { BybitFeed, BybitRestPoller } from "./feeds/bybit";
import { CoinbaseHistory } from "./feeds/candle-history";
import { DepthNetwork } from "./feeds/depth-network";
import { KrakenTicker } from "./feeds/kraken";
import { CoinbaseBookFeed, CoinbaseSpotFeed } from "./feeds/coinbase";
import { DeribitFeed } from "./feeds/deribit";
import { createLogger, errorMessage } from "./logger";
import type { Logger } from "./logger";
import { Mt5Runner } from "./mt5";
import type {
  BinanceAggTrade,
  BinanceMarkPrice,
  BybitTickerFields,
  CoinbaseTicker,
  CoinbaseTrade,
  DeribitMsg,
  RatioPoint,
  RestCandle,
} from "./normalize/parsers";
import { OrderBookTracker } from "./state/book";
import { SpotTape } from "./state/tape";
import { CandleStore } from "./state/candles";
import { CockpitDb } from "./state/db";
import { ResearchLog } from "./state/research";
import { FLOW_SOURCE_LABELS, FlowTracker } from "./state/flow";
import { HealthRegistry } from "./state/health";
import { LiquidationTracker } from "./state/liquidations";
import { OiTracker } from "./state/oi";
import { applySettingsPatch, loadSettings } from "./state/settings";

export interface HubHooks {
  onPatch?: (patch: StatePatch) => void;
  onCandles?: (msg: { tf: Timeframe; candles: Candle[]; vwap: (number | null)[] }) => void;
}

interface SpotState {
  mid: number;
  bid: number | null;
  ask: number | null;
  price: number;
  ts: number;
}

const METRICS = ["dvol", "oi", "funding", "oi_total"] as const;
export type HistoryMetric = (typeof METRICS)[number];
export const HISTORY_METRICS: readonly HistoryMetric[] = METRICS;
const HISTORY_RETENTION_MS = 14 * 86_400_000;
const BROADCAST_COALESCE_MS = 125;

/** Poll cadence source health windows for the analytics REST pollers. */
const ANALYTICS_FRESH = {
  binanceOiMs: 25_000,
  binanceStatsMs: 75_000,
  bybitRatioMs: 75_000,
  okxMs: 25_000,
  optionsMs: 180_000,
  fearGreedMs: 900_000,
  /** A 5m ratio bar older than this is treated as stale even if the poll succeeds. */
  ratioBarMaxAgeMs: 30 * 60_000,
} as const;

const OI_WINDOW_SEC: Record<OiWindowKey, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };

function emptyOiWindows(): Record<OiWindowKey, OiWindow> {
  const out = {} as Record<OiWindowKey, OiWindow>;
  for (const key of Object.keys(OI_WINDOW_SEC) as OiWindowKey[]) {
    out[key] = { ready: false, windowSec: OI_WINDOW_SEC[key], spanSec: null, deltaBtc: null, deltaPct: null };
  }
  return out;
}

const OKX_INST_ID = "BTC-USDT-SWAP";

function emptyBybit(): BybitTickerFields {
  return {
    markPrice: null,
    indexPrice: null,
    lastPrice: null,
    bid1Price: null,
    ask1Price: null,
    openInterest: null,
    openInterestValue: null,
    fundingRate: null,
    nextFundingTime: null,
    fundingIntervalHour: null,
    highPrice24h: null,
    lowPrice24h: null,
    volume24h: null,
  };
}

function initialLevels(now: number): LevelSet {
  return {
    source: "Coinbase BTC-USD spot",
    sessionDate: new Date(Math.floor(now / 86_400_000) * 86_400_000).toISOString().slice(0, 10),
    sessionStart: Math.floor(now / 86_400_000) * 86_400,
    sessionHigh: null,
    sessionLow: null,
    previousDayHigh: null,
    previousDayLow: null,
    vwap: null,
    ts: now,
  };
}

export interface HubOptions {
  dbPath?: string;
  now?: number;
  /** Test seam: disable spawning/backfill timers or feeds. Defaults to config values. */
  logger?: Logger;
}

/**
 * Central orchestrator: ingests normalized feed events, maintains bounded
 * rolling trackers, computes derived state and emits coalesced patches.
 * No feed failure throws out of here; every failure surfaces in `health`.
 */
export class Hub {
  readonly health = new HealthRegistry();
  private readonly logger: Logger;
  private readonly db: CockpitDb;
  readonly research: ResearchLog;
  private readonly candles = new CandleStore();
  private confirmedClose = new Map<Timeframe, number>();
  private readonly flow = new FlowTracker();
  private readonly oiTracker = new OiTracker();
  private readonly aggregateOiTracker = new OiTracker();
  private readonly liq = new LiquidationTracker();
  private readonly book = new OrderBookTracker();
  readonly depth = new DepthNetwork();
  private readonly tape = new SpotTape();
  private readonly kraken = new KrakenTicker(this.health, () => this.markDirty());

  private settings: Settings;
  private settingsVersion = 1;
  private lastPatchSettingsVersion = 0;
  private hooks: HubHooks = {};

  private started = false;
  private stopped = false;
  private feeds: Array<{ start(): void; stop(): void }> = [];
  private timers: NodeJS.Timeout[] = [];
  private dirty = false;
  private broadcastTimer: NodeJS.Timeout | null = null;

  private spot: SpotState | null = null;
  private bybit: BybitTickerFields = emptyBybit();
  private bybitUpdatedAt = 0;
  private binanceMark: { mark: BinanceMarkPrice; receivedAt: number } | null = null;
  private dvol: { value: number; ts: number } | null = null;
  private expiry: { price: number; ts: number } | null = null;
  private lastBybitOiSampleAt = 0;
  private lastAggregateOiSampleAt = 0;
  private binanceOi: { oiBtc: number; ts: number } | null = null;
  private binanceStats: { snap: BinanceStatsSnapshot; ts: number } | null = null;
  private bybitAccounts: { points: RatioPoint[]; ts: number } | null = null;
  private okx: { oiBtc: number; oiUsd: number; fundingPct: number; nextFundingTime: number; ts: number } | null = null;
  private options: OptionsState | null = null;
  private fearGreed: FearGreedState | null = null;

  private levels: LevelSet;
  private regimeTags: RegimeTag[] = [];
  private mt5: Mt5SidecarInfo = { available: false, ts: null, detail: "MT5 sidecar not started" };
  private mt5Runner: Mt5Runner | null = null;

  constructor(opts: HubOptions = {}) {
    const now = opts.now ?? Date.now();
    this.logger = opts.logger ?? createLogger("hub");
    this.db = new CockpitDb(opts.dbPath ?? config.dbPath);
    this.research = new ResearchLog(this.db);
    this.settings = loadSettings(this.db.loadSettingsRaw(), now);
    this.levels = initialLevels(now);
    this.registerHealth();

    // Seed OI history so rolling OI windows resume after a restart.
    try {
      const seed = this.db.loadSamples("oi", now - 3_700_000, 600);
      this.oiTracker.seed(seed.map((r) => ({ ts: r.ts, oiBtc: r.value })));
      const seedAgg = this.db.loadSamples("oi_total", now - 3_700_000, 600);
      this.aggregateOiTracker.seed(seedAgg.map((r) => ({ ts: r.ts, oiBtc: r.value })));
      for (const m of METRICS) this.db.pruneSamples(m, now - HISTORY_RETENTION_MS);
    } catch (err) {
      this.logger.warn(`persistence init warning: ${errorMessage(err)}`);
    }
  }

  private registerHealth(): void {
    this.health.register("coinbase_spot", "Coinbase spot", 5_000);
    this.health.register("coinbase_book", "Coinbase book", 5_000);
    this.health.register("binance_trades", "Binance executions", 5_000);
    this.health.register("bybit_trades", "Bybit executions", 5_000);
    this.health.register("binance", "Binance futures", 10_000);
    this.health.register("binance_liq", "Binance liq", null);
    this.health.register("bybit", "Bybit linear", 10_000);
    this.health.register("bybit_liq", "Bybit liq", null);
    this.health.register("deribit", "Deribit DVOL", 20_000);
    this.health.register("binance_oi", "Binance OI", ANALYTICS_FRESH.binanceOiMs);
    this.health.register("binance_stats", "Binance ratios", ANALYTICS_FRESH.binanceStatsMs);
    this.health.register("bybit_ratio", "Bybit account ratio", ANALYTICS_FRESH.bybitRatioMs);
    this.health.register("okx", "OKX perp", ANALYTICS_FRESH.okxMs);
    this.health.register("deribit_options", "Deribit options", ANALYTICS_FRESH.optionsMs);
    this.health.register("fear_greed", "Fear & Greed", ANALYTICS_FRESH.fearGreedMs);
    this.health.register("kraken", "Kraken BTC/USD", 10_000);
  }

  setHooks(hooks: HubHooks): void {
    this.hooks = hooks;
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    const l = this.logger;

    const binanceFeed = new BinanceFeed({
      url: config.binanceMarketUrl,
      symbol: config.binanceSymbol,
      symbolLower: config.binanceSymbolLower,
      logger: createLogger("binance"),
      health: this.health,
      onAggTrade: (t) => this.onBinanceAggTrade(t),
      onMark: (m) => this.onBinanceMark(m),
      onLiquidation: (liq) => this.onLiquidation(liq),
    });

    const bybitFeed = new BybitFeed({
      url: config.bybitUrl,
      symbol: config.binanceSymbol,
      logger: createLogger("bybit"),
      health: this.health,
      onTicker: (msg) => {
        const now = Date.now();
        this.applyBybitFields(msg.fields, msg.kind === "snapshot", now);
        const oi = this.bybit.openInterest;
        if (msg.kind === "snapshot" && oi !== null && now - this.lastBybitOiSampleAt >= 8_000) {
          this.oiTracker.record(now, oi);
          this.lastBybitOiSampleAt = now;
        }
      },
      onTrades: (trades) => {
        const now = Date.now();
        if (this.flowSource() !== "bybit") return;
        for (const t of trades) {
          if (!this.health.isFresh("bybit", now)) break;
          this.flow.ingest("bybit", { price: t.price, qtyBtc: t.qty, isBuy: t.isBuy }, now);
        }
        this.markDirty();
      },
      onLiquidations: (liqs) => this.onLiquidations(liqs),
    });

    const bybitRest = new BybitRestPoller({
      url: `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${config.binanceSymbol}`,
      symbol: config.binanceSymbol,
      logger: createLogger("bybit-rest"),
      health: this.health,
      onSnapshot: (fields) => {
        const now = Date.now();
        // REST tickers is a full authoritative snapshot, so absent fields clear
        // stale prior values; a malformed payload is rejected by the parser.
        this.applyBybitFields(fields, true, now);
        if (fields.openInterest !== null) {
          this.oiTracker.record(now, fields.openInterest);
          this.lastBybitOiSampleAt = now;
        }
        this.markDirty();
      },
    });

    const history = new CoinbaseHistory({
      baseUrl: config.coinbaseRestUrl,
      logger: this.logger,
      onBars: (tf, bars, requestedAt) => this.onHistory(tf, bars, requestedAt),
    });
    const coinbaseSpot = new CoinbaseSpotFeed({
      url: config.coinbaseWsUrl,
      logger: createLogger("coinbase-spot"),
      health: this.health,
      onTicker: (t) => this.onCoinbaseTicker(t),
      onTrades: (trades) => this.onCoinbaseTrades(trades),
      onReconnect: () => history.recover(),
    });

    const coinbaseBook = new CoinbaseBookFeed({
      url: config.coinbaseBookUrl,
      logger: createLogger("coinbase-book"),
      health: this.health,
      onMatch: (msg, now) => {
        this.tape.ingest(msg, now);
        this.markDirty();
      },
      onSnapshot: (snap, now) => {
        void this.tape.seed(config.coinbaseRestUrl);
        this.book.applySnapshot(snap, now);
        this.markDirty();
      },
      onUpdate: (changes, now) => {
        this.book.applyChanges(changes, now);
        this.markDirty();
      },
    });

    const deribit = new DeribitFeed({
      url: config.deribitWsUrl,
      logger: createLogger("deribit"),
      health: this.health,
      onMessage: (msg) => this.onDeribit(msg),
    });

    const analyticsFeeds = createAnalyticsFeeds({
      binanceRestUrl: config.binanceRestUrl,
      bybitRestUrl: config.bybitRestUrl,
      okxRestUrl: config.okxRestUrl,
      deribitRestUrl: config.deribitRestUrl,
      fearGreedUrl: config.fearGreedUrl,
      binanceSymbol: config.binanceSymbol,
      bybitSymbol: config.binanceSymbol,
      okxInstId: OKX_INST_ID,
      logger: createLogger("analytics"),
      health: this.health,
      callbacks: {
        onBinanceOi: (snap) => {
          this.binanceOi = { oiBtc: snap.oiBtc, ts: Date.now() };
          this.markDirty();
        },
        onBinanceStats: (snap) => {
          this.binanceStats = { snap, ts: Date.now() };
          this.markDirty();
        },
        onBybitAccounts: (points) => {
          this.bybitAccounts = { points, ts: Date.now() };
          this.markDirty();
        },
        onOkx: (snap) => {
          this.okx = { ...snap, ts: Date.now() };
          this.markDirty();
        },
        onOptions: (options) => {
          this.options = options;
          this.markDirty();
        },
        onFearGreed: (fg) => {
          this.fearGreed = fg;
          this.markDirty();
        },
      },
    });

    this.feeds = [binanceFeed, bybitFeed, bybitRest, coinbaseSpot, coinbaseBook, deribit, history, this.kraken, this.depth, ...analyticsFeeds];
    this.feeds.push(this.research);
    for (const f of this.feeds) f.start();

    this.timers.push(setInterval(() => this.tick(), 1_000));
    this.timers.push(setInterval(() => this.persist(), 15_000));

    const annotateBroker = maintenanceTracker(readMaintenance(config.rootDir));
    this.mt5Runner = new Mt5Runner({
      enabled: config.mt5.enabled,
      python: config.mt5.python,
      script: config.mt5.script,
      symbol: config.symbol,
      terminalPath: config.mt5.terminalPath,
      logger: createLogger("mt5"),
      onUpdate: (info) => {
        this.mt5 = annotateBroker(info, Date.now());
        this.markDirty();
      },
    });
    this.mt5Runner.start();

    this.tick();
    l.info("hub started: feeds + timers running");
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const f of this.feeds) f.stop();
    this.feeds = [];
    this.mt5Runner?.stop();
    this.mt5Runner = null;
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  /* ------------------------------------------------------------------ */
  /* Feed handlers                                                       */
  /* ------------------------------------------------------------------ */

  private applyBybitFields(fields: Partial<BybitTickerFields>, replaceNulls: boolean, now: number): void {
    const next: BybitTickerFields = { ...this.bybit };
    // A snapshot with zero recognised fields (or an empty/sparse delta) is not
    // a ticker observation; never let it refresh bybitUpdatedAt.
    let touched = false;
    for (const key of Object.keys(fields) as (keyof BybitTickerFields)[]) {
      const v = fields[key];
      if (v === undefined) continue;
      if (v === null && !replaceNulls) continue;
      next[key] = v;
      touched = true;
    }
    if (!touched) return;
    this.bybit = next;
    this.bybitUpdatedAt = now;
    this.markDirty();
  }

  private flowSource(): "binance" | "bybit" | null {
    const now = Date.now();
    if (this.health.isFresh("binance_trades", now)) return "binance";
    if (this.health.isFresh("bybit_trades", now)) return "bybit";
    return null;
  }

  private onBinanceAggTrade(trade: BinanceAggTrade): void {
    if (this.flowSource() !== "binance") return;
    this.flow.ingest("binance", { price: trade.price, qtyBtc: trade.qty, isBuy: !trade.buyerMaker }, Date.now());
    this.markDirty();
  }

  private onBinanceMark(mark: BinanceMarkPrice): void {
    this.binanceMark = { mark, receivedAt: Date.now() };
    this.markDirty();
  }

  private onLiquidation(liq: Parameters<LiquidationTracker["add"]>[0]): void {
    this.liq.add(liq, Date.now());
    this.markDirty();
  }

  private onLiquidations(liqs: Parameters<LiquidationTracker["add"]>[0][]): void {
    const now = Date.now();
    for (const liq of liqs) this.liq.add(liq, now);
    this.markDirty();
  }

  private onCoinbaseTicker(t: CoinbaseTicker): void {
    const now = Date.now();
    const twoSided = t.bid !== null && t.ask !== null && t.bid > 0 && t.ask >= t.bid;
    const mid = twoSided ? ((t.bid as number) + (t.ask as number)) / 2 : t.price;
    if (t.ts != null && (t.ts > now + 2000 || now - t.ts > FRESH.spotMs)) return;
    const ts = Math.min(now, t.ts ?? now);
    if (this.spot && this.spot.ts > ts) return;
    this.spot = { mid, bid: t.bid, ask: t.ask, price: t.price, ts };
    this.markDirty();
  }

  private onCoinbaseTrades(trades: CoinbaseTrade[]): void {
    const now = Date.now();
    let changed = false;
    for (const tr of trades) {
      const tfs = this.candles.applyLiveTrade(tr, now);
      if (tfs.length > 0) changed = true;
    }
    if (changed) this.markDirty();
  }

  private onDeribit(msg: DeribitMsg): void {
    const now = Date.now();
    if (msg.channel === "dvol") this.dvol = { value: msg.volatility, ts: Math.min(now,msg.ts) };
    else this.expiry = { price: msg.price, ts: Math.min(now,msg.ts) };
    this.markDirty();
  }

  /* ------------------------------------------------------------------ */
  /* Backfill                                                            */
  /* ------------------------------------------------------------------ */

  private onHistory(tf: Timeframe, hist: RestCandle[], requestedAt=Date.now()): void {
    if (this.stopped) return;
    for (const bar of hist) {
      const end = (bar.time + TF_SECONDS[tf]) * 1000;
      if (end <= requestedAt && end > (this.confirmedClose.get(tf) ?? 0)) this.confirmedClose.set(tf, end);
    }
    try { this.research.bars(tf,hist,requestedAt); }
    catch(err){ this.logger.warn(`journal error: ${errorMessage(err)}`); }
    const changed = this.candles.applyBackfill(tf, hist, Date.now());
    this.logger.debug(`backfill ${tf}: ${hist.length} bars merged`);
    try {
      // Republish finalized closes even if REST matches the server. A
      // coalesced patch may have skipped the last tick before a rollover.
      // Revisions to the shared VWAP anchor also change other intraday charts.
      for (const target of TIMEFRAMES) {
        if (target !== tf && (!changed || tf !== "M5" || target === "D1")) continue;
        if (this.candles.last(target)) this.hooks.onCandles?.(this.getCandlesMsg(target));
      }
    } catch (err) {
      this.logger.warn(`candles hook error: ${errorMessage(err)}`);
    }
    this.refreshLevels(Date.now());
    this.markDirty();
  }

  /* ------------------------------------------------------------------ */
  /* Derived state                                                       */
  /* ------------------------------------------------------------------ */

  private refreshLevels(now: number): void {
    // Session/PD levels derive from Coinbase spot candles; only refresh while
    // that feed is fresh so `levels.ts` never advances on stale inputs.
    if (!this.health.isFresh("coinbase_spot", now)) return;
    this.levels = this.computeLevels(now);
  }

  private computeLevels(now: number): LevelSet {
    const lv = computeSessionLevels(this.candles.getCandles("M5"), this.candles.getCandles("D1"), now);
    return {
      source: "Coinbase BTC-USD spot",
      sessionDate: lv.sessionDate,
      sessionStart: lv.sessionStart,
      sessionHigh: lv.sessionHigh,
      sessionLow: lv.sessionLow,
      previousDayHigh: lv.previousDayHigh,
      previousDayLow: lv.previousDayLow,
      vwap: lv.vwap,
      ts: now,
    };
  }

  pressure(now:number){
    const flow=this.buildFlow(now);
    const ready=this.isFlowFresh(now,flow);
    return {now,source:ready?flow.source:null,...this.tape.pressure(now,(a,b)=>ready?this.flow.delta(a,b):null)};
  }

  private buildFlow(now: number): FlowState {
    const src = this.flow.source;
    const healthSource = src === "bybit" ? "bybit_trades" : "binance_trades";
    const label = src !== null ? (FLOW_SOURCE_LABELS[src] ?? src) : "";
    return this.flow.snapshot(now, { sourceLabel: label, healthSource });
  }

  private isFlowFresh(now: number, flow: FlowState): boolean {
    if (flow.ts === null) return false;
    if (now - flow.ts > FRESH.flowStaleMs) return false;
    const src = this.flow.source;
    if (src === "binance") return this.health.isFresh("binance_trades", now);
    if (src === "bybit") return this.health.isFresh("bybit_trades", now);
    return false;
  }

  private buildPerp(now: number): PerpState | null {
    if (this.health.isFresh("bybit", now) && this.bybit.markPrice !== null && now - this.bybitUpdatedAt <= FRESH.perpMs) {
      return {
        mark: this.bybit.markPrice,
        index: this.bybit.indexPrice,
        source: "Bybit BTCUSDT mark",
        healthSource: "bybit",
        ts: this.bybitUpdatedAt,
      };
    }
    const bm = this.binanceMark;
    if (bm && this.health.isFresh("binance", now) && now - bm.receivedAt <= FRESH.perpMs) {
      return {
        mark: bm.mark.mark,
        index: bm.mark.index,
        source: "Binance BTCUSDT mark (failover)",
        healthSource: "binance",
        ts: bm.receivedAt,
      };
    }
    return null;
  }

  private buildReference(now: number): ReferenceState | null {
    const s = this.spot;
    if (s && this.health.isFresh("coinbase_spot", now) && now - s.ts <= FRESH.spotMs) {
      return {
        price: s.mid,
        source: "Coinbase BTC-USD spot mid",
        healthSource: "coinbase_spot",
        kind: "spot",
        ts: s.ts,
      };
    }
    const backup = this.kraken.fresh(now).find(row => row.symbol === "BTC/USD");
    if (backup) {
      return {
        price: (backup.bid + backup.ask) / 2,
        source: "Kraken BTC/USD mid",
        healthSource: "kraken",
        kind: "kraken_fallback",
        ts: backup.ts,
      };
    }
    const perp = this.buildPerp(now);
    if (perp) {
      return {
        price: perp.mark,
        source: `${perp.source} (spot fallback)`,
        healthSource: perp.healthSource,
        kind: "perp_mark_fallback",
        ts: perp.ts,
      };
    }
    return null;
  }

  private buildMt5Equivalent(ref: ReferenceState | null): Mt5Equivalent | null {
    if (!ref) return null;
    const o = this.settings.mt5Offset;
    return {
      price: ref.price + o.basis,
      basisOffset: o.basis,
      spread: o.spread,
      fromSource: ref.source,
      kind: ref.kind,
      refTs: ref.ts,
    };
  }

  private buildBasis(now: number): BasisState {
    const s = this.spot;
    const spotOk = s !== null && this.health.isFresh("coinbase_spot", now) && now - s.ts <= FRESH.spotMs;
    const perp = this.buildPerp(now);
    const out: BasisState = {
      spot: spotOk ? (s as SpotState).mid : null,
      spotSource: spotOk ? "Coinbase BTC-USD spot mid" : null,
      perpMark: perp?.mark ?? null,
      perpSource: perp?.source ?? null,
      abs: null,
      pct: null,
      ts: null,
    };
    if (spotOk && perp) {
      const spot = (s as SpotState).mid;
      const abs = perp.mark - spot;
      out.abs = abs;
      out.pct = (abs / spot) * 100;
      out.ts = now;
    }
    return out;
  }

  private buildFunding(now: number): FundingState | null {
    if (this.health.isFresh("bybit", now) && this.bybit.fundingRate !== null && now - this.bybitUpdatedAt <= 30_000) {
      return {
        source: "Bybit BTCUSDT",
        healthSource: "bybit",
        ts: this.bybitUpdatedAt,
        ratePct: this.bybit.fundingRate * 100,
        nextFundingTime: this.bybit.nextFundingTime,
        intervalHours: this.bybit.fundingIntervalHour,
      };
    }
    const bm = this.binanceMark;
    if (bm && this.health.isFresh("binance", now) && bm.mark.fundingRate !== null && now - bm.receivedAt <= FRESH.perpMs) {
      return {
        source: "Binance BTCUSDT (failover)",
        healthSource: "binance",
        ts: bm.receivedAt,
        ratePct: bm.mark.fundingRate * 100,
        nextFundingTime: bm.mark.nextFundingTime,
        intervalHours: null,
      };
    }
    return null;
  }

  private buildOi(now: number): OiState | null {
    if (!this.health.isFresh("bybit", now)) return null;
    const latest = this.oiTracker.latest();
    if (!latest || now - latest.ts > FRESH.oiSampleMs || latest.ts > now + 5_000) return null;
    const price = this.bybit.markPrice ?? this.bybit.lastPrice;
    const oiUsd = this.bybit.openInterestValue ?? (price !== null ? latest.oiBtc * price : null);
    return {
      source: "Bybit BTCUSDT open interest",
      healthSource: "bybit",
      ts: latest.ts,
      openInterestBtc: latest.oiBtc,
      openInterestUsd: oiUsd,
      price,
      windows: this.oiTracker.windows(now),
    };
  }

  private buildDvol(now: number): DvolState | null {
    if (!this.health.isFresh("deribit", now) || !this.dvol) return null;
    // Deribit health is shared with the expiry channel; require the DVOL
    // sample itself to be recent so expiry updates cannot keep a stale DVOL alive.
    if (now - this.dvol.ts > FRESH.dvolMs || this.dvol.ts > now + 5_000) return null;
    const expFresh = this.expiry !== null && now - this.expiry.ts <= 60_000 && this.expiry.ts <= now + 5_000;
    return {
      source: "Deribit DVOL (BTC, USD)",
      healthSource: "deribit",
      ts: this.dvol.ts,
      dvol: this.dvol.value,
      estimatedExpirationPrice: expFresh ? (this.expiry as { price: number; ts: number }).price : null,
    };
  }

  /* ------------------------------------------------------------------ */
  /* CoinGlass-style derivatives analytics                               */
  /* ------------------------------------------------------------------ */

  private buildAggregateOi(now: number): AggregateOiState {
    const price = this.buildPerp(now)?.mark ?? null;
    const binanceFresh =
      this.health.isFresh("binance_oi", now) &&
      this.binanceOi !== null &&
      now - this.binanceOi.ts <= ANALYTICS_FRESH.binanceOiMs &&
      this.binanceOi.ts <= now + 5_000;
    const bybitFresh =
      this.health.isFresh("bybit", now) &&
      this.bybit.openInterest !== null &&
      now - this.bybitUpdatedAt <= FRESH.oiSampleMs &&
      this.bybitUpdatedAt <= now + 5_000;
    const okxFresh =
      this.health.isFresh("okx", now) &&
      this.okx !== null &&
      now - this.okx.ts <= ANALYTICS_FRESH.okxMs &&
      this.okx.ts <= now + 5_000;

    const binanceBtc = binanceFresh && this.binanceOi ? this.binanceOi.oiBtc : null;
    const binanceUsd = binanceBtc !== null && price !== null ? binanceBtc * price : null;
    const bybitBtc = bybitFresh ? this.bybit.openInterest : null;
    const bybitUsd = bybitFresh
      ? (this.bybit.openInterestValue ?? (bybitBtc !== null && price !== null ? bybitBtc * price : null))
      : null;
    const okxBtc = okxFresh && this.okx ? this.okx.oiBtc : null;
    const okxUsd = okxFresh && this.okx ? this.okx.oiUsd : null;

    const venues: OiVenueState[] = [
      {
        venue: "Binance",
        openInterestBtc: binanceBtc,
        openInterestUsd: binanceUsd,
        ts: binanceFresh && this.binanceOi ? this.binanceOi.ts : null,
        fresh: binanceFresh,
      },
      {
        venue: "Bybit",
        openInterestBtc: bybitBtc,
        openInterestUsd: bybitUsd,
        ts: bybitFresh ? this.bybitUpdatedAt : null,
        fresh: bybitFresh,
      },
      {
        venue: "OKX",
        openInterestBtc: okxBtc,
        openInterestUsd: okxUsd,
        ts: okxFresh && this.okx ? this.okx.ts : null,
        fresh: okxFresh,
      },
    ];

    // Totals are only emitted when every venue is fresh; never a partial sum.
    const totalBtc = binanceBtc !== null && bybitBtc !== null && okxBtc !== null ? binanceBtc + bybitBtc + okxBtc : null;
    const totalUsd =
      totalBtc !== null && binanceUsd !== null && bybitUsd !== null && okxUsd !== null
        ? binanceUsd + bybitUsd + okxUsd
        : null;
    const complete = totalBtc !== null;
    return {
      source: "Binance + Bybit + OKX perpetual OI",
      ts: now,
      complete,
      totalBtc,
      totalUsd,
      venues,
      windows: complete ? this.aggregateOiTracker.windows(now) : emptyOiWindows(),
    };
  }

  private buildFundingOverview(now: number): FundingOverviewState {
    const bm = this.binanceMark;
    const binanceFresh =
      this.health.isFresh("binance", now) &&
      bm !== null &&
      bm.mark.fundingRate !== null &&
      now - bm.receivedAt <= FRESH.perpMs &&
      bm.receivedAt <= now + 5_000;
    const binanceRate = binanceFresh && bm && bm.mark.fundingRate !== null ? bm.mark.fundingRate * 100 : null;

    const bybitFresh =
      this.health.isFresh("bybit", now) &&
      this.bybit.fundingRate !== null &&
      now - this.bybitUpdatedAt <= 30_000 &&
      this.bybitUpdatedAt <= now + 5_000;
    const bybitRate = bybitFresh && this.bybit.fundingRate !== null ? this.bybit.fundingRate * 100 : null;

    const okxFresh =
      this.health.isFresh("okx", now) &&
      this.okx !== null &&
      now - this.okx.ts <= ANALYTICS_FRESH.okxMs &&
      this.okx.ts <= now + 5_000;
    const okxRate = okxFresh && this.okx ? this.okx.fundingPct : null;

    const venues: FundingVenueState[] = [
      {
        venue: "Binance",
        ratePct: binanceRate,
        nextFundingTime: binanceFresh && bm ? bm.mark.nextFundingTime : null,
        intervalHours: null,
        ts: binanceFresh && bm ? bm.receivedAt : null,
        fresh: binanceFresh,
      },
      {
        venue: "Bybit",
        ratePct: bybitRate,
        nextFundingTime: bybitFresh ? this.bybit.nextFundingTime : null,
        intervalHours: bybitFresh ? this.bybit.fundingIntervalHour : null,
        ts: bybitFresh ? this.bybitUpdatedAt : null,
        fresh: bybitFresh,
      },
      {
        venue: "OKX",
        ratePct: okxRate,
        nextFundingTime: okxFresh && this.okx ? this.okx.nextFundingTime : null,
        intervalHours: null,
        ts: okxFresh && this.okx ? this.okx.ts : null,
        fresh: okxFresh,
      },
    ];

    const meanPct = binanceRate !== null && bybitRate !== null && okxRate !== null ? (binanceRate + bybitRate + okxRate) / 3 : null;
    return {
      ts: now,
      complete: meanPct !== null,
      meanPct,
      venues,
    };
  }

  private buildRatioRow(
    key: LongShortRow["key"],
    label: string,
    venue: LongShortRow["venue"],
    points: RatioPoint[] | null,
    sourceFresh: boolean,
    now: number,
  ): LongShortRow {
    const withheld: LongShortRow = {
      key,
      label,
      venue,
      longPct: null,
      shortPct: null,
      ratio: null,
      ts: null,
      fresh: false,
      series: [],
    };
    if (!sourceFresh || !points || points.length === 0) return withheld;
    const latest = points[points.length - 1];
    if (!latest) return withheld;
    // 5m bar timestamps can lag up to one bar plus clock skew; anything older
    // than 30 minutes is withheld even if the HTTP poll itself succeeded.
    if (now - latest.ts > ANALYTICS_FRESH.ratioBarMaxAgeMs || latest.ts > now + 5 * 60_000) return withheld;
    return {
      key,
      label,
      venue,
      longPct: latest.primaryPct,
      shortPct: latest.secondaryPct,
      ratio: latest.ratio,
      ts: latest.ts,
      fresh: true,
      series: points.slice(-24).map((p) => p.ratio),
    };
  }

  private buildLongShort(now: number): LongShortState {
    const bFresh =
      this.health.isFresh("binance_stats", now) &&
      this.binanceStats !== null &&
      now - this.binanceStats.ts <= ANALYTICS_FRESH.binanceStatsMs &&
      this.binanceStats.ts <= now + 5_000;
    const b = bFresh && this.binanceStats ? this.binanceStats.snap : null;
    const byFresh =
      this.health.isFresh("bybit_ratio", now) &&
      this.bybitAccounts !== null &&
      now - this.bybitAccounts.ts <= ANALYTICS_FRESH.bybitRatioMs &&
      this.bybitAccounts.ts <= now + 5_000;
    const by = byFresh && this.bybitAccounts ? this.bybitAccounts.points : null;

    return {
      ts: now,
      rows: [
        this.buildRatioRow("binance_global_accounts", "Global accounts", "Binance", b?.globalAccounts ?? null, bFresh, now),
        this.buildRatioRow("binance_top_accounts", "Top accounts", "Binance", b?.topAccounts ?? null, bFresh, now),
        this.buildRatioRow("binance_top_positions", "Top positions", "Binance", b?.topPositions ?? null, bFresh, now),
        this.buildRatioRow("binance_taker", "Taker buy / sell", "Binance", b?.taker ?? null, bFresh, now),
        this.buildRatioRow("bybit_accounts", "Accounts", "Bybit", by, byFresh, now),
      ],
    };
  }

  private buildOptions(now: number): OptionsState | null {
    if (!this.health.isFresh("deribit_options", now)) return null;
    const o = this.options;
    if (!o) return null;
    if (now - o.ts > ANALYTICS_FRESH.optionsMs || o.ts > now + 5_000) return null;
    return o;
  }

  private buildFearGreed(now: number): FearGreedState | null {
    if (!this.health.isFresh("fear_greed", now)) return null;
    const fg = this.fearGreed;
    if (!fg) return null;
    if (fg.ts > now + 86_400_000) return null;
    return fg;
  }

  private computeRegime(now: number): RegimeTag[] {
    const flow = this.buildFlow(now);
    const oi = this.buildOi(now);
    const funding = this.buildFunding(now);
    const basis = this.buildBasis(now);
    // Price change comes from Coinbase spot candles; gate it on feed freshness
    // so stale candles cannot produce regime tags.
    const priceChangePct15m = this.health.isFresh("coinbase_spot", now)
      ? priceChangePct(this.candles.getCandles("M1"), now, 15)
      : null;
    return computeRegimeTags({
      now,
      priceChangePct15m,
      oi,
      oiFresh: oi !== null,
      funding,
      fundingFresh: funding !== null,
      basis,
      basisFresh: basis.abs !== null && basis.pct !== null,
      flow,
      flowFresh: this.isFlowFresh(now, flow),
      liquidations: this.liq.snapshot(now),
      liquidationsFresh: this.health.isFresh("binance_liq", now) || this.health.isFresh("bybit_liq", now),
      mt5Spread: this.settings.mt5Offset.spread,
    });
  }

  private tick(): void {
    if (this.stopped) return;
    const now = Date.now();
    try {
      this.refreshLevels(now);
      this.regimeTags = this.computeRegime(now);
      const mid=this.spot && this.spot.bid!=null && this.spot.ask!=null && this.spot.bid>0 &&
        this.spot.ask>=this.spot.bid && this.health.isFresh("coinbase_spot",now) &&
        now-this.spot.ts>=0 && now-this.spot.ts<5000 ? this.spot.mid : null;
      this.research.tick(now,mid,()=>this.depth.samples("All",now-120000),()=>{
        const tape=this.tape.snapshot(now),flow=this.buildFlow(now);
        const ok=this.health.isFresh("coinbase_book",now)&&!tape.partial&&tape.recent[0]&&now-tape.recent[0].ts<5000;
        const ready=this.isFlowFresh(now,flow)&&flow.windows["1m"].ready;
        return {spot:ok?tape.buys-tape.sells:null,move:ok?tape.move??null:null,
          perp:ready?flow.windows["1m"].deltaBtc:null,source:ready?flow.source:null};
      });
      const agg = this.buildAggregateOi(now);
      if (agg.complete && agg.totalBtc !== null && now - this.lastAggregateOiSampleAt >= 8_000) {
        this.aggregateOiTracker.record(now, agg.totalBtc);
        this.lastAggregateOiSampleAt = now;
      }
    } catch (err) {
      this.logger.warn(`tick error: ${errorMessage(err)}`);
    }
    this.markDirty();
  }

  private persist(): void {
    if (this.stopped) return;
    const now = Date.now();
    try {
      const dvol = this.buildDvol(now);
      if (dvol) this.db.insertSample("dvol", now, dvol.dvol);
      const oi = this.buildOi(now);
      if (oi) this.db.insertSample("oi", now, oi.openInterestBtc);
      const funding = this.buildFunding(now);
      if (funding) this.db.insertSample("funding", now, funding.ratePct);
      const agg = this.buildAggregateOi(now);
      if (agg.complete && agg.totalBtc !== null) this.db.insertSample("oi_total", now, agg.totalBtc);
      for (const m of METRICS) this.db.pruneSamples(m, now - HISTORY_RETENTION_MS);
    } catch (err) {
      this.logger.warn(`persist error: ${errorMessage(err)}`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Snapshots & patches                                                 */
  /* ------------------------------------------------------------------ */

  private getBook(now: number): BookState | null {
    if (!this.health.isFresh("coinbase_book", now)) return null;
    const book = this.book.getState(now);
    if (!book || now - book.ts >= 5_000 || book.ts > now + 2000) return null;
    return book;
  }

  /** Process liveness and fresh market observations are separate checks. */
  coverage(now: number) {
    const grid = this.depth.state(now, this.getBook(now));
    const books = activeBooks(grid, "All", now);
    const flow = this.buildFlow(now);
    const ref = this.buildReference(now);
    const tape = this.tape.snapshot(now);
    return {
      spot: ref?.kind === "spot" ? { ageMs: now-ref.ts, fresh: now-ref.ts < 5000 } : null,
      broker: {
        available: this.mt5.available, quoteFresh: tickSpread(this.mt5, now) !== null,
        status: brokerStatus(this.mt5, now),
        maintenanceUntil: brokerStatus(this.mt5, now) === "maintenance" ? this.mt5.maintenanceUntil : undefined,
        tickAgeMs: this.mt5.tick ? now-this.mt5.tick.ts : null
      },
      depth: { active: books.length, configured: VENUES.length, excluded: grid?.excluded,
        agesMs: Object.fromEntries(books.map(b=>[b.source,now-b.ts])) },
      spotMinute: this.health.isFresh("coinbase_book",now) && !tape.partial && now-(tape.recent[0]?.ts??0)<5000,
      perpMinute: this.isFlowFresh(now,flow) && flow.windows["1m"].ready,
      candles: Object.fromEntries(TIMEFRAMES.map(tf=>{
        const closedAt = this.confirmedClose.get(tf) ?? null;
        const expected = floorToTimeframe(now-15000,tf);
        return [tf, { closedAt, current: closedAt !== null && closedAt >= expected }];
      })),
    };
  }

  buildSnapshot(now = Date.now()): DashboardState {
    const ref = this.buildReference(now);
    const candles = {} as Record<Timeframe, Candle[]>;
    const vwap = {} as Record<Timeframe, (number | null)[]>;
    for (const tf of TIMEFRAMES) {
      const arr = this.candles.getCandles(tf);
      candles[tf] = arr.map((c) => ({ ...c }));
      vwap[tf] = this.candles.getVwap(tf);
    }
    return {
      serverTime: now,
      symbol: "BTCUSD",
      kraken: this.kraken.fresh(now),
      reference: ref,
      mt5Equivalent: this.buildMt5Equivalent(ref),
      perp: this.buildPerp(now),
      basis: this.buildBasis(now),
      candles,
      vwap,
      levels: this.levels,
      flow: this.buildFlow(now),
      oi: this.buildOi(now),
      oiAggregate: this.buildAggregateOi(now),
      funding: this.buildFunding(now),
      fundingOverview: this.buildFundingOverview(now),
      longShort: this.buildLongShort(now),
      dvol: this.buildDvol(now),
      options: this.buildOptions(now),
      fearGreed: this.buildFearGreed(now),
      liquidations: this.liq.snapshot(now),
      book: this.getBook(now),
      liquidity: this.depth.state(now,this.getBook(now)),
      depthHistory: this.book.history.slice(),
      tape: this.tape.snapshot(now),
      regimeTags: this.regimeTags,
      health: this.health.snapshot(now),
      settings: this.settings,
      mt5: this.mt5,
    };
  }

  buildPatch(now = Date.now()): StatePatch {
    const ref = this.buildReference(now);
    const lastCandles: StatePatch["lastCandles"] = {};
    const lastVwap: StatePatch["lastVwap"] = {};
    for (const tf of TIMEFRAMES) {
      const last = this.candles.last(tf);
      if (last) lastCandles[tf] = { ...last };
      // Never carry yesterday's value forward over a gap in today's session.
      lastVwap[tf] = this.candles.getVwap(tf).at(-1) ?? null;
    }
    const patch: StatePatch = {
      serverTime: now,
      kraken: this.kraken.fresh(now),
      reference: ref,
      mt5Equivalent: this.buildMt5Equivalent(ref),
      perp: this.buildPerp(now),
      basis: this.buildBasis(now),
      levels: this.levels,
      flow: this.buildFlow(now),
      oi: this.buildOi(now),
      oiAggregate: this.buildAggregateOi(now),
      funding: this.buildFunding(now),
      fundingOverview: this.buildFundingOverview(now),
      longShort: this.buildLongShort(now),
      dvol: this.buildDvol(now),
      options: this.buildOptions(now),
      fearGreed: this.buildFearGreed(now),
      liquidations: this.liq.snapshot(now),
      book: this.getBook(now),
      liquidity: this.depth.state(now,this.getBook(now),true),
      depthSample: this.book.history.at(-1),
      tape: this.tape.snapshot(now),
      regimeTags: this.regimeTags,
      health: this.health.snapshot(now),
      mt5: this.mt5,
      lastCandles,
      lastVwap,
      settingsVersion: this.settingsVersion,
    };
    if (this.settingsVersion !== this.lastPatchSettingsVersion) {
      patch.settings = this.settings;
      this.lastPatchSettingsVersion = this.settingsVersion;
    }
    return patch;
  }

  getCandlesMsg(tf: Timeframe): { tf: Timeframe; candles: Candle[]; vwap: (number | null)[] } {
    return { tf, candles: this.candles.getCandles(tf).map((c) => ({ ...c })), vwap: this.candles.getVwap(tf) };
  }

  getBackfilled(): Record<Timeframe, boolean> {
    return this.candles.isBackfilled;
  }

  markDirty(): void {
    this.dirty = true;
    this.scheduleBroadcast();
  }

  private scheduleBroadcast(): void {
    if (this.stopped || this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (this.stopped || !this.dirty) return;
      this.dirty = false;
      try {
        this.hooks.onPatch?.(this.buildPatch(Date.now()));
      } catch (err) {
        this.logger.warn(`patch hook error: ${errorMessage(err)}`);
      }
    }, BROADCAST_COALESCE_MS);
  }

  /* ------------------------------------------------------------------ */
  /* Settings & history API                                              */
  /* ------------------------------------------------------------------ */

  updateSettings(body: unknown, now = Date.now()): { ok: true; value: Settings } | { ok: false; error: string } {
    const res = applySettingsPatch(body, this.settings, now);
    if (!res.ok) return res;
    this.settings = res.value;
    this.settingsVersion++;
    try {
      this.db.saveSettings(this.settings);
    } catch (err) {
      this.logger.warn(`settings save failed: ${errorMessage(err)}`);
    }
    try {
      this.regimeTags = this.computeRegime(now);
    } catch {
      // regime recompute is best-effort; next tick retries
    }
    this.markDirty();
    return { ok: true, value: this.settings };
  }

  getSettings(): Settings {
    return this.settings;
  }

  getHistory(metric: string, hoursRaw: number): { ok: true; data: { metric: HistoryMetric; hours: number; points: { ts: number; value: number }[] } } | { ok: false; error: string } {
    if (!HISTORY_METRICS.includes(metric as HistoryMetric)) {
      return { ok: false, error: `metric must be one of ${HISTORY_METRICS.join(", ")}` };
    }
    if (!Number.isFinite(hoursRaw)) {
      return { ok: false, error: "hours must be a finite number" };
    }
    const hours = Math.min(336, Math.max(1, hoursRaw));
    const now = Date.now();
    const points = this.db.loadSamples(metric, now - hours * 3_600_000, 5000);
    return { ok: true, data: { metric: metric as HistoryMetric, hours, points } };
  }
}
