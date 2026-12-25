/** All thresholds used for factual regime tags. Shown in UI tooltips. */
export const REGIME_THRESHOLDS = {
  /** OI change over 15m (percent) required for an OI regime tag. */
  oiChangePct15m: 0.2,
  /** Absolute price change over 15m (percent) required alongside OI. */
  priceChangePct15m: 0.15,
  /** Funding rate (percent per interval) considered elevated positive. */
  fundingHighPct: 0.03,
  /** Funding rate (percent) considered negative. */
  fundingNegativePct: -0.01,
  /** |perp mark - Coinbase spot| / spot * 100 (percent) for basis tags. */
  basisPct: 0.1,
  /** Observed sampled liquidations in the last 5m (USD) for a spike tag. */
  liquidationSpikeUsd5m: 5_000_000,
  /** Aggressive taker delta as % of volume over 15m for a flow skew tag. */
  flowSkewPct15m: 15,
} as const;
