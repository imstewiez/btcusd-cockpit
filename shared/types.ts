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

export interface ReferenceState {
  /** Best available BTC/USD reference price. */
  price: number;
  /** Human-readable source, e.g. "Coinbase BTC-USD mid". */
  source: string;
  /** Health source key backing this value. */
  healthSource: string;
  kind: "spot" | "perp_mark_fallback";
  ts: number;
}

export interface Mt5Equivalent {
  /** Reference price shifted by the manual MT5 basis offset. */
  price: number;
  basisOffset: number;
  /** Manual MT5 spread offset, USD. */
  spread: number;
  fromSource: string;
  kind: "spot" | "perp_mark_fallback";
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
  openInterestUsd: number;
  /** Price used to value OI when the venue does not supply USD OI directly. */
  price: number | null;
  windows: Record<OiWindowKey, OiWindow>;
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

export interface BookState {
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
  funding: FundingState | null;
  dvol: DvolState | null;
  liquidations: LiquidationState;
  book: BookState | null;
  regimeTags: RegimeTag[];
  health: SourceHealth[];
  settings: Settings;
  mt5: Mt5SidecarInfo;
}

export interface StatePatch {
  serverTime: number;
  reference: ReferenceState | null;
  mt5Equivalent: Mt5Equivalent | null;
  perp: PerpState | null;
  basis: BasisState;
  levels: LevelSet;
  flow: FlowState;
  oi: OiState | null;
  funding: FundingState | null;
  dvol: DvolState | null;
  liquidations: LiquidationState;
  book: BookState | null;
  regimeTags: RegimeTag[];
  health: SourceHealth[];
  mt5: Mt5SidecarInfo;
  /** Latest bar per timeframe (raw spot candles, before manual MT5 offset). */
  lastCandles: Partial<Record<Timeframe, Candle>>;
  /** Latest VWAP value per timeframe. */
  lastVwap: Partial<Record<Timeframe, number | null>>;
  /** Present only when settings changed. */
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

export interface RiskSpecs {
  accountCurrency: string;
  tickSize: number;
  tickValue: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  digits: number;
  leverage: number;
}
