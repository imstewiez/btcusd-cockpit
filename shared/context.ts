/** Public context. All timestamps are Unix milliseconds. */
export interface ContextQuote {
  id: string;
  label: string;
  source: string;
  url: string;
  unit: "usd" | "index" | "percent" | "score";
  period: "24h" | "session" | "daily";
  status: "recent" | "delayed" | "stale" | "unavailable";
  ts: number | null;
  value: number | null;
  /** Relative change in percent. Null for sentiment (use classification). */
  changePct: number | null;
  classification?: string;
  /** Chronological. ETH uses 5m bar ends, session markets 15m bar ends plus the latest timed quote, FNG daily publications. */
  points: { ts: number; value: number }[];
}

export interface ContextEvent {
  ts: number;
  title: string;
  source: string;
  url: string;
  kind: "news" | "macro";
}

export interface MarketContext {
  refreshing?: boolean;
  serverTime: number;
  quotes: ContextQuote[];
  /** Most recent first. Publication timestamps only. */
  news: ContextEvent[];
  /** Past and future economic releases ordered by scheduled time. */
  events: ContextEvent[];
  feeds: { source: string; status: "ok" | "stale" | "unavailable"; fetchedAt: number | null }[];
}
