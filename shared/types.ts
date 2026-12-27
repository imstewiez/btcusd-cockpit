export type Timeframe = "M1" | "M5" | "M15" | "H1" | "D1";

export interface Candle {
  /** Bar open time, Unix seconds UTC. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

export type FeedStatus = "connecting" | "ok" | "stale" | "reconnecting" | "down";

export interface SourceHealth {
  source: string;
  label: string;
  status: FeedStatus;
  lastMessageAt: number | null;
  ageMs: number | null;
  latencyMs: number | null;
  /** null = event-driven feed (quiet periods are not stale; connection liveness applies). */
  staleAfterMs: number | null;
  detail?: string;
}

/* ------------------------------------------------------------------ */
/* Market data                                                         */
/* ------------------------------------------------------------------ */

export interface LiveQuote {
  symbol: "BTC/USD" | "ETH/USD" | "SOL/USD";
  bid: number;
  ask: number;
  changePct: number;
  ts: number;
}

export interface ReferenceState {
  /** Best available BTC/USD reference price. */
  price: number;
  /** Human-readable source, e.g. "Coinbase BTC-USD mid". */
  source: string;
  /** Health source key backing this value. */
  healthSource: string;
  kind: "spot" | "kraken_fallback" | "perp_mark_fallback";
  ts: number;
}

export interface Mt5Equivalent {
  /** Reference price shifted by the manual MT5 basis offset. */
  price: number;
  basisOffset: number;
  /** Manual MT5 spread offset, USD. */
  spread: number;
  fromSource: string;
  kind: ReferenceState["kind"];
  refTs: number;
}

export interface PerpState {
  mark: number;
  index: number | null;
  source: string;
  healthSource: string;
  ts: number;
}

export interface BasisState {
  spot: number | null;
  spotSource: string | null;
  perpMark: number | null;
  perpSource: string | null;
  /** perpMark - spot, USD. Null unless both spot and perp are fresh. */
  abs: number | null;
  /** (perpMark - spot) / spot * 100. */
  pct: number | null;
  ts: number | null;
}

export type FlowWindowKey = "1m" | "5m" | "15m";

export interface FlowWindow {
  /** True only when the full window was continuously observed. */
  ready: boolean;
  coverageSec: number;
  windowSec: number;
  buyBtc: number;
  sellBtc: number;
  deltaBtc: number;
  buyUsd: number;
  sellUsd: number;
  deltaUsd: number;
  /** (buy - sell) / (buy + sell) * 100, null if no volume. */
  deltaPct: number | null;
}

export interface FlowState {
  source: string;
  healthSource: string;
  ts: number | null;
  /** When continuous observation of the current flow window started. */
  observedSince: number | null;
  windows: Record<FlowWindowKey, FlowWindow>;
  /** Taker trades counted since the tracker reset. */
  tradeCount: number;
  /** Cumulative taker delta (BTC) since continuous observation started. */
  cvdBtc: number;
  /** Cumulative taker delta (USD) since continuous observation started. */
  cvdUsd: number;
}

export type OiWindowKey = "1m" | "5m" | "15m" | "1h";

export interface OiWindow {
  ready: boolean;
  windowSec: number;
  /** Actual span between the comparison sample and latest sample. */
  spanSec: number | null;
  deltaBtc: number | null;
  deltaPct: number | null;
}

export interface OiState {
  source: string;
  healthSource: string;
  ts: number;
  openInterestBtc: number;
  /** USD notional of open interest, null when neither venue value nor price is known. */
  openInterestUsd: number | null;
  /** Price used to value OI when the venue does not supply USD OI directly. */
  price: number | null;
  windows: Record<OiWindowKey, OiWindow>;
}

export interface AggregateOiState {
  source: string;
  ts: number;
  /** True only when all three venues are fresh; totals are never partial sums. */
  complete: boolean;
  totalBtc: number | null;
  totalUsd: number | null;
  venues: OiVenueState[];
  /** Rolling deltas of the complete aggregate; not ready while incomplete. */
  windows: Record<OiWindowKey, OiWindow>;
}

export interface OiVenueState {
  venue: "Binance" | "Bybit" | "OKX";
  openInterestBtc: number | null;
  openInterestUsd: number | null;
  ts: number | null;
  fresh: boolean;
}

export interface FundingState {
  source: string;
  healthSource: string;
  ts: number;
  /** Funding rate in percent (already multiplied by 100). */
  ratePct: number;
  nextFundingTime: number | null;
  intervalHours: number | null;
}

export interface FundingVenueState {
  venue: "Binance" | "Bybit" | "OKX";
  ratePct: number | null;
  nextFundingTime: number | null;
  intervalHours: number | null;
  ts: number | null;
  fresh: boolean;
}

export interface FundingOverviewState {
  ts: number;
  /** True only when all three venues are fresh; mean is never a partial average. */
  complete: boolean;
  meanPct: number | null;
  venues: FundingVenueState[];
}

export type LongShortKey =
  | "binance_global_accounts"
  | "binance_top_accounts"
  | "binance_top_positions"
  | "binance_taker"
  | "bybit_accounts";

export interface LongShortRow {
  key: LongShortKey;
  label: string;
  venue: "Binance" | "Bybit";
  /** Primary side share in percent (long accounts/positions, or taker buy volume). */
  longPct: number | null;
  /** Secondary side share in percent (short accounts/positions, or taker sell volume). */
  shortPct: number | null;
  /** Primary / secondary ratio. */
  ratio: number | null;
  ts: number | null;
  fresh: boolean;
  /** Recent ratio observations, oldest to newest (5m bars). */
  series: number[];
}

export interface LongShortState {
  ts: number;
  rows: LongShortRow[];
}

export interface OptionsStrikeOi {
  strike: number;
  callOi: number;
  putOi: number;
}

export interface OptionsState {
  source: "Deribit";
  ts: number;
  expiryCount: number;
  putOiBtc: number;
  callOiBtc: number;
  totalOiBtc: number;
  putCallRatio: number | null;
  putVolumeBtc: number;
  callVolumeBtc: number;
  volumePutCallRatio: number | null;
  /** Nearest non-expired expiry with open interest (wire label like 26DEC26). */
  nearestExpiry: string | null;
  nearestExpiryTs: number | null;
  maxPainStrike: number | null;
  atmStrike: number | null;
  atmIvPct: number | null;
  /** Median underlying price across nearest-expiry quotes, when reported. */
  underlyingPrice: number | null;
  /** Nearest-expiry open interest by strike, ascending strike. */
  strikes: OptionsStrikeOi[];
}

export interface FearGreedState {
  value: number;
  label: string;
  /** Publish timestamp of the daily index reading (ms). */
  ts: number;
}

export interface DvolState {
  source: string;
  healthSource: string;
  ts: number;
  dvol: number;
  estimatedExpirationPrice: number | null;
}

export interface DepthLevel {
  price: number;
  qty: number;
  usd: number;
}

export interface DepthBand {
  label: string;
  fromPct: number;
  /** Upper distance from mid in percent; null = open-ended. */
  toPct: number | null;
  bidUsd: number;
  askUsd: number;
  /** (bid - ask) / (bid + ask), null when empty. */
  imbalance: number | null;
}

export type SpotDepth = Pick<BookState,"source"|"ts"|"mid"|"spread"|"bids"|"asks"|"levelCount"> & {profile:DepthProfile};
export interface LiquidityState {
  ts:number;
  fx:{rate:number;ts:number}|null;
  books:Record<string,SpotDepth>;
  excluded:Record<string,string>;
}
export interface DepthProfile {
  /** Bids round down, asks up. Each array starts at its first price and moves away from mid. */
  step: number;
  bid: number;
  ask: number;
  bids: number[];
  asks: number[];
}
export interface DepthSample {
  ts: number;
  venues?: string;
  /** Price bucket and signed BTC (positive for bids). */
  levels: [number, number][];
}
export interface Fill {
  id: number;
  ts: number;
  price: number;
  qty: number;
  buy: boolean;
}
export interface TradeTape {
  move?: number;
  recent: Fill[];
  large: Fill[];
  buys: number;
  sells: number;
  seconds: number;
  partial: boolean;
}
export interface BookState {
  profile?: DepthProfile;
  source: string;
  healthSource: string;
  ts: number;
  mid: number;
  spread: number | null;
  bids: DepthLevel[];
  asks: DepthLevel[];
  bands: DepthBand[];
  /** Number of book levels currently stored (full book sources). */
  levelCount: number;
}

export interface Liquidation {
  ts: number;
  exchange: string;
  /** Liquidated position side: long = longs were liquidated (sold), short = shorts were liquidated (bought). */
  side: "long" | "short";
  price: number;
  qty: number;
  notionalUsd: number;
}

export interface LiquidationState {
  /** Always true: these feeds are partial samples, never exchange totals. */
  observed: true;
  coverageNote: string;
  sources: string[];
  ts: number | null;
  recent: Liquidation[];
  longUsd5m: number;
  shortUsd5m: number;
  longUsd1h: number;
  shortUsd1h: number;
  longCount1h: number;
  shortCount1h: number;
}

export interface LevelSet {
  source: string;
  /** UTC date YYYY-MM-DD of the active session. */
  sessionDate: string;
  sessionStart: number;
  sessionHigh: number | null;
  sessionLow: number | null;
  previousDayHigh: number | null;
  previousDayLow: number | null;
  vwap: number | null;
  ts: number;
}

/* ------------------------------------------------------------------ */
/* Regime tags (factual, threshold-based)                              */
/* ------------------------------------------------------------------ */

export type RegimeTone = "up" | "down" | "caution" | "neutral";

export interface RegimeTag {
  key: string;
  label: string;
  tone: RegimeTone;
  detail: string;
  rule: string;
  inputs: Record<string, string | number | null>;
  ts: number;
}

/* ------------------------------------------------------------------ */
/* Settings & MT5                                                      */
/* ------------------------------------------------------------------ */

export interface Mt5Offset {
  /** Signed USD offset added to the spot reference (MT5 - reference). */
  basis: number;
  /** Manual MT5 spread in USD (used for display and spread/basis divergence tag). */
  spread: number;
}

export interface SavedLevel {
  id: string;
  label: string;
  price: number;
  color: string;
  createdAt: number;
}

export interface RiskInputs {
  balance: number;
  riskPct: number;
  entry: number;
  stop: number;
  takeProfit: number;
  tickSize: number;
  tickValue: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  digits: number;
  leverage: number;
}

export interface Settings {
  mt5Offset: Mt5Offset;
  chartTf: Timeframe;
  savedLevels: SavedLevel[];
  risk: RiskInputs;
  updatedAt: number;
}

export interface Mt5AccountInfo {
  login: number;
  server: string;
  currency: string;
  balance: number;
  equity: number;
  leverage: number;
  marginMode?: string;
}

export interface Mt5SymbolInfo {
  name: string;
  description?: string;
  digits: number;
  tickSize: number;
  tickValue: number;
  contractSize: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  spreadPoints?: number | null;
}

export interface Mt5TickInfo {
  bid: number;
  ask: number;
  spread: number;
  ts: number;
}

export interface Mt5SidecarInfo {
  maintenanceUntil?: number;
  available: boolean;
  ts: number | null;
  detail?: string;
  account?: Mt5AccountInfo | null;
  symbol?: Mt5SymbolInfo | null;
  tick?: Mt5TickInfo | null;
  positionsCount?: number | null;
}

/* ------------------------------------------------------------------ */
/* Full state + realtime protocol                                      */
/* ------------------------------------------------------------------ */

export interface DashboardState {
  liquidity?: LiquidityState;
  kraken: LiveQuote[];
  serverTime: number;
  symbol: "BTCUSD";
  reference: ReferenceState | null;
  mt5Equivalent: Mt5Equivalent | null;
  perp: PerpState | null;
  basis: BasisState;
  candles: Record<Timeframe, Candle[]>;
  vwap: Record<Timeframe, (number | null)[]>;
  levels: LevelSet;
  flow: FlowState;
  oi: OiState | null;
  oiAggregate: AggregateOiState;
  funding: FundingState | null;
  fundingOverview: FundingOverviewState;
  longShort: LongShortState;
  dvol: DvolState | null;
  options: OptionsState | null;
  fearGreed: FearGreedState | null;
  liquidations: LiquidationState;
  book: BookState | null;
  depthHistory?: DepthSample[];
  tape?: TradeTape;
  regimeTags: RegimeTag[];
  health: SourceHealth[];
  settings: Settings;
  mt5: Mt5SidecarInfo;
}

export interface StatePatch {
  /** Omitted when unchanged. Explicit null clears unavailable depth. */
  book?: BookState | null;
  liquidity?: LiquidityState;
  kraken: LiveQuote[];
  serverTime: number;
  reference: ReferenceState | null;
  mt5Equivalent: Mt5Equivalent | null;
  perp: PerpState | null;
  basis: BasisState;
  levels: LevelSet;
  flow: FlowState;
  oi: OiState | null;
  oiAggregate: AggregateOiState;
  funding: FundingState | null;
  fundingOverview: FundingOverviewState;
  longShort: LongShortState;
  dvol: DvolState | null;
  options: OptionsState | null;
  fearGreed: FearGreedState | null;
  liquidations: LiquidationState;
  depthSample?: DepthSample;
  tape?: TradeTape;
  regimeTags: RegimeTag[];
  health: SourceHealth[];
  mt5: Mt5SidecarInfo;
  /** Latest bar per timeframe (raw spot candles, before manual MT5 offset). */
  lastCandles: Partial<Record<Timeframe, Candle>>;
  /** Latest VWAP value per timeframe. */
  lastVwap: Partial<Record<Timeframe, number | null>>;
  /** Current settings; included only when settingsVersion changed since the last patch. */
  settings?: Settings;
  settingsVersion: number;
}

export type ServerMessage =
  | { type: "snapshot"; data: DashboardState }
  | { type: "patch"; data: StatePatch }
  | {
      type: "candles";
      data: { tf: Timeframe; candles: Candle[]; vwap: (number | null)[] };
    }
  | { type: "pong"; ts: number; serverTime: number }
  | { type: "error"; message: string };

export type ClientMessage = { type: "ping"; ts: number } | { type: "refresh" };
