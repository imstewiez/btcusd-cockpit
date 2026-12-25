import { computeSessionLevels, lastDefined, priceChangePct } from "../../shared/indicators";
import { computeRegimeTags } from "../../shared/regime";
import { CANDLE_LIMITS, COINBASE_GRANULARITY, TIMEFRAMES } from "../../shared/timeframes";
import type {
  BasisState,
  BookState,
  Candle,
  DashboardState,
  DvolState,
  FlowState,
  FundingState,
  LevelSet,
  LiquidationState,
  Mt5SidecarInfo,
  Mt5Equivalent,
  OiState,
  PerpState,
  ReferenceState,
  RegimeTag,
  Settings,
  StatePatch,
  Timeframe,
} from "../../shared/types";
import { config, FRESH } from "./config";
import { BinanceFeed } from "./feeds/binance";
import { BybitFeed, BybitRestPoller } from "./feeds/bybit";
import { CoinbaseBookFeed, CoinbaseSpotFeed, fetchCoinbaseCandles } from "./feeds/coinbase";
import { DeribitFeed } from "./feeds/deribit";
import { createLogger, errorMessage } from "./logger";
import type { Logger } from "./logger";
import { Mt5Runner } from "./mt5";
import { parseCoinbaseRestCandles } from "./normalize/parsers";
import type {
  BinanceAggTrade,
  BinanceMarkPrice,
  BybitTickerFields,
  CoinbaseTicker,
  CoinbaseTrade,
  DeribitMsg,
  RestCandle,
} from "./normalize/parsers";
import { OrderBookTracker } from "./state/book";
import { CandleStore } from "./state/candles";
import { CockpitDb } from "./state/db";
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

const METRICS = ["dvol", "oi", "funding"] as const;
export type HistoryMetric = (typeof METRICS)[number];
export const HISTORY_METRICS: readonly HistoryMetric[] = METRICS;
const HISTORY_RETENTION_MS = 14 * 86_400_000;
const BROADCAST_COALESCE_MS = 250;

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
  private readonly candles = new CandleStore();
  private readonly flow = new FlowTracker();
  private readonly oiTracker = new OiTracker();
  private readonly liq = new LiquidationTracker();
  private readonly book = new OrderBookTracker();

  private settings: Settings;
  private settingsVersion = 1;
  private hooks: HubHooks = {};

  private started = false;
  private stopped = false;
  private feeds: Array<{ start(): void; stop(): void }> = [];
  private timers: NodeJS.Timeout[] = [];
  private backfillTimers = new Set<NodeJS.Timeout>();
  private backfillAttempts: Record<Timeframe, number> = { M1: 0, M5: 0, M15: 0, H1: 0, D1: 0 };
  private dirty = false;
  private broadcastTimer: NodeJS.Timeout | null = null;

  private spot: SpotState | null = null;
  private bybit: BybitTickerFields = emptyBybit();
  private bybitUpdatedAt = 0;
  private binanceMark: { mark: BinanceMarkPrice; receivedAt: number } | null = null;
  private dvol: { value: number; ts: number } | null = null;
  private expiry: { price: number; ts: number } | null = null;
  private lastBybitOiSampleAt = 0;

  private levels: LevelSet;
  private regimeTags: RegimeTag[] = [];
  private mt5: Mt5SidecarInfo = { available: false, ts: null, detail: "MT5 sidecar not started" };
  private mt5Runner: Mt5Runner | null = null;

  constructor(opts: HubOptions = {}) {
    const now = opts.now ?? Date.now();
    this.logger = opts.logger ?? createLogger("hub");
    this.db = new CockpitDb(opts.dbPath ?? config.dbPath);
    this.settings = loadSettings(this.db.loadSettingsRaw(), now);
    this.levels = initialLevels(now);
    this.registerHealth();

    // Seed OI history so rolling OI windows resume after a restart.
    try {
      const seed = this.db.loadSamples("oi", now - 3_700_000, 600);
      this.oiTracker.seed(seed.map((r) => ({ ts: r.ts, oiBtc: r.value })));
      for (const m of METRICS) this.db.pruneSamples(m, now - HISTORY_RETENTION_MS);
    } catch (err) {
      this.logger.warn(`persistence init warning: ${errorMessage(err)}`);
    }
  }

  private registerHealth(): void {
    this.health.register("coinbase_spot", "Coinbase spot", 15_000);
    this.health.register("coinbase_book", "Coinbase book", 30_000);
    this.health.register("binance", "Binance futures", 10_000);
    this.health.register("binance_liq", "Binance liq", null);
    this.health.register("bybit", "Bybit linear", 10_000);
    this.health.register("bybit_liq", "Bybit liq", null);
    this.health.register("deribit", "Deribit DVOL", 20_000);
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
        this.applyBybitFields(fields, false, now);
        if (fields.openInterest !== null) {
          this.oiTracker.record(now, fields.openInterest);
          this.lastBybitOiSampleAt = now;
        }
        this.markDirty();
      },
    });

    const coinbaseSpot = new CoinbaseSpotFeed({
      url: config.coinbaseWsUrl,
      logger: createLogger("coinbase-spot"),
      health: this.health,
      onTicker: (t) => this.onCoinbaseTicker(t),
      onTrades: (trades) => this.onCoinbaseTrades(trades),
    });

    const coinbaseBook = new CoinbaseBookFeed({
      url: config.coinbaseBookUrl,
      logger: createLogger("coinbase-book"),
      health: this.health,
      onSnapshot: (snap, now) => {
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

    this.feeds = [binanceFeed, bybitFeed, bybitRest, coinbaseSpot, coinbaseBook, deribit];
    for (const f of this.feeds) f.start();

    this.timers.push(setInterval(() => this.tick(), 1_000));
    this.timers.push(setInterval(() => this.persist(), 15_000));

    // Candle backfill (never blocks feeds or HTTP).
    TIMEFRAMES.forEach((tf, i) => {
      const timer = setTimeout(() => {
        this.backfillTimers.delete(timer);
        void this.backfillTf(tf);
      }, 200 + i * 150);
      this.backfillTimers.add(timer);
    });

    this.mt5Runner = new Mt5Runner({
      enabled: config.mt5.enabled,
      python: config.mt5.python,
      script: config.mt5.script,
      symbol: config.symbol,
      terminalPath: config.mt5.terminalPath,
      logger: createLogger("mt5"),
      onUpdate: (info) => {
        this.mt5 = info;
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
    for (const t of this.backfillTimers) clearTimeout(t);
    this.backfillTimers.clear();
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
    for (const key of Object.keys(fields) as (keyof BybitTickerFields)[]) {
      const v = fields[key];
      if (v === undefined) continue;
      if (v === null && !replaceNulls) continue;
      next[key] = v;
    }
    this.bybit = next;
    this.bybitUpdatedAt = now;
    this.markDirty();
  }

  private flowSource(): "binance" | "bybit" | null {
    const now = Date.now();
    if (this.health.isFresh("binance", now)) return "binance";
    if (this.health.isFresh("bybit", now)) return "bybit";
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
    this.spot = { mid, bid: t.bid, ask: t.ask, price: t.price, ts: now };
    this.markDirty();
  }

  private onCoinbaseTrades(trades: CoinbaseTrade[]): void {
    const now = Date.now();
    let changed = false;
    for (const tr of trades) {
      const tfs = this.candles.applyLiveTrade({ ts: tr.ts, price: tr.price, qty: tr.qty }, now);
      if (tfs.length > 0) changed = true;
    }
    if (changed) this.markDirty();
  }

  private onDeribit(msg: DeribitMsg): void {
    const now = Date.now();
    if (msg.channel === "dvol") this.dvol = { value: msg.volatility, ts: now };
    else this.expiry = { price: msg.price, ts: now };
    this.markDirty();
  }

  /* ------------------------------------------------------------------ */
  /* Backfill                                                            */
  /* ------------------------------------------------------------------ */

  private async backfillTf(tf: Timeframe): Promise<void> {
    if (this.stopped) return;
    this.backfillAttempts[tf]++;
    const raw = await fetchCoinbaseCandles({
      baseUrl: config.coinbaseRestUrl,
      granularitySec: COINBASE_GRANULARITY[tf],
      bars: CANDLE_LIMITS[tf],
      nowMs: Date.now(),
      logger: this.logger,
    });
    if (this.stopped) return;
    const hist: RestCandle[] = raw ? parseCoinbaseRestCandles(raw) : [];
    if (hist.length === 0) {
      if (this.backfillAttempts[tf] < 3) {
        const timer = setTimeout(
          () => {
            this.backfillTimers.delete(timer);
            void this.backfillTf(tf);
          },
          10_000 * this.backfillAttempts[tf],
        );
        this.backfillTimers.add(timer);
      } else {
        this.logger.warn(`backfill ${tf}: giving up (live candles only, levels may stay incomplete)`);
      }
      return;
    }
    this.candles.applyBackfill(tf, hist, Date.now());
    this.logger.info(`backfill ${tf}: ${hist.length} bars merged`);
    try {
      this.hooks.onCandles?.({
        tf,
        candles: this.candles.getCandles(tf).slice(),
        vwap: this.candles.getVwap(tf),
      });
    } catch (err) {
      this.logger.warn(`candles hook error: ${errorMessage(err)}`);
    }
    this.levels = this.computeLevels(Date.now());
    this.markDirty();
  }

  /* ------------------------------------------------------------------ */
  /* Derived state                                                       */
  /* ------------------------------------------------------------------ */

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

  private buildFlow(now: number): FlowState {
    const src = this.flow.source;
    const healthSource = src === "bybit" ? "bybit" : "binance";
    const label = src !== null ? (FLOW_SOURCE_LABELS[src] ?? src) : "";
    return this.flow.snapshot(now, { sourceLabel: label, healthSource });
  }

  private isFlowFresh(now: number, flow: FlowState): boolean {
    if (flow.ts === null) return false;
    if (now - flow.ts > FRESH.flowStaleMs) return false;
    const src = this.flow.source;
    if (src === "binance") return this.health.isFresh("binance", now);
    if (src === "bybit") return this.health.isFresh("bybit", now);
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
    if (!latest || now - latest.ts > 60_000) return null;
    const price = this.bybit.markPrice ?? this.bybit.lastPrice;
    const oiUsd = this.bybit.openInterestValue ?? (price !== null ? latest.oiBtc * price : 0);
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
    const expFresh = this.expiry !== null && now - this.expiry.ts <= 60_000;
    return {
      source: "Deribit DVOL (BTC, USD)",
      healthSource: "deribit",
      ts: this.dvol.ts,
      dvol: this.dvol.value,
      estimatedExpirationPrice: expFresh ? (this.expiry as { price: number; ts: number }).price : null,
    };
  }

  private computeRegime(now: number): RegimeTag[] {
    const flow = this.buildFlow(now);
    const oi = this.buildOi(now);
    const funding = this.buildFunding(now);
    const basis = this.buildBasis(now);
    return computeRegimeTags({
      now,
      priceChangePct15m: priceChangePct(this.candles.getCandles("M1"), now, 15),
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
      this.levels = this.computeLevels(now);
      this.regimeTags = this.computeRegime(now);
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
    if (!book || now - book.ts > 30_000) return null;
    return book;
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
      reference: ref,
      mt5Equivalent: this.buildMt5Equivalent(ref),
      perp: this.buildPerp(now),
      basis: this.buildBasis(now),
      candles,
      vwap,
      levels: this.levels,
      flow: this.buildFlow(now),
      oi: this.buildOi(now),
      funding: this.buildFunding(now),
      dvol: this.buildDvol(now),
      liquidations: this.liq.snapshot(now),
      book: this.getBook(now),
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
      lastVwap[tf] = lastDefined(this.candles.getVwap(tf));
    }
    return {
      serverTime: now,
      reference: ref,
      mt5Equivalent: this.buildMt5Equivalent(ref),
      perp: this.buildPerp(now),
      basis: this.buildBasis(now),
      levels: this.levels,
      flow: this.buildFlow(now),
      oi: this.buildOi(now),
      funding: this.buildFunding(now),
      dvol: this.buildDvol(now),
      liquidations: this.liq.snapshot(now),
      book: this.getBook(now),
      regimeTags: this.regimeTags,
      health: this.health.snapshot(now),
      mt5: this.mt5,
      lastCandles,
      lastVwap,
      settings: this.settings,
      settingsVersion: this.settingsVersion,
    };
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
