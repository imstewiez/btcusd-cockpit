import type { ContextEvent, ContextQuote, MarketContext } from "../../shared/context";
import { eventSources } from "./context-events";
import { instruments } from "./context-quotes";
import { createLogger, errorMessage } from "./logger";

const log = createLogger("context");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_BYTES = 1_500_000;

async function read(endpoint: string, shutdown: AbortSignal): Promise<string> {
  const res = await fetch(endpoint, {
    redirect: "error",
    signal: AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]),
    headers: { "User-Agent": "Nexus/1.0 (local market reader)" },
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("Oversized response");
    chunks.push(chunk);
  }
  // Some official calendars include a UTF-8 byte order mark.
  return new TextDecoder().decode(Buffer.concat(chunks));
}

interface CacheEntry<T> {
  fetchedAt: number | null;
  nextAttempt: number;
  failures: number;
  value: T | null;
}

function cache<T>(
  endpoint: string, interval: number, parse: (text: string) => T | null,
  load: typeof read, signal: AbortSignal,
) {
  const state: CacheEntry<T> = { fetchedAt: null, nextAttempt: 0, failures: 0, value: null };
  let pending: Promise<void> | null = null;
  async function refresh() {
    try {
      const value = parse(await load(endpoint, signal));
      if (!value) throw new Error("Bad response");
      state.fetchedAt = Date.now();
      state.nextAttempt = state.fetchedAt + interval;
      state.failures = 0;
      state.value = value;
    } catch (error) {
      if (!signal.aborted) log.warn(`${endpoint}: ${errorMessage(error)}`);
      state.nextAttempt = Date.now() + MINUTE * 2 ** Math.min(4, state.failures++);
    }
  }
  return (enabled: boolean) => {
    if (enabled && !pending && Date.now() >= state.nextAttempt) {
      pending = refresh().finally(() => { pending = null; });
    }
    return { state, pending };
  };
}

/** Independent, single-flight requests per source. A slow calendar cannot delay quotes. */
export function createContext(enabled = true, load = read) {
  const controller = new AbortController();
  const prices = instruments.map((i) => cache(i.endpoint, i.intervalMs,
    (text) => i.parse(JSON.parse(text), Date.now()), load, controller.signal));
  const feedsByUrl = new Map<string, ReturnType<typeof cache<ContextEvent[]>>>();

  async function snapshot(progressive = false): Promise<MarketContext> {
    const now = Date.now();
    const from = now - 14 * DAY;
    const to = now + 45 * DAY;
    const sources = eventSources(from, to);
    for (const endpoint of feedsByUrl.keys()) {
      if (!sources.some((s) => s.endpoint === endpoint)) feedsByUrl.delete(endpoint);
    }
    const reports = sources.map((s) => {
      const get = feedsByUrl.get(s.endpoint) ?? cache(s.endpoint, s.kind === "macro" ? 30 * MINUTE : 3 * MINUTE,
        (text) => s.parse(text), load, controller.signal);
      feedsByUrl.set(s.endpoint, get);
      return get(enabled);
    });
    const markets = prices.map((get) => get(enabled));
    const waiting = [...markets, ...reports].flatMap(x => x.pending ? [x.pending] : []);
    if (!progressive) await Promise.all(waiting);
    const values = markets.map(x => x.state);
    const lists = reports.map(x => x.state);
    const serverTime = Date.now();
    const quotes = values.map<ContextQuote>(({ value, failures }, index) => {
      const { meta, maxAgeMs } = instruments[index]!;
      if (!value || failures || serverTime - value.ts > maxAgeMs || value.ts > serverTime) {
        return {
          ...meta, status: value ? "stale" : "unavailable", ts: value?.ts ?? null,
          value: null, changePct: null, points: [],
        };
      }
      return { ...meta, ...value, status: meta.period === "session" ? "delayed" : "recent" };
    });
    const news: ContextEvent[] = [];
    const events: ContextEvent[] = [];
    const seen = new Set<string>();
    const feeds = lists.map<MarketContext["feeds"][number]>(({ value, failures, fetchedAt }, index) => {
      const { source } = sources[index]!;
      if (!value || failures) return { source, status: value ? "stale" : "unavailable", fetchedAt };
      for (const item of value) {
        if (item.kind === "news") {
          if (item.ts > serverTime || item.ts < serverTime - 3 * DAY || seen.has(item.url)) continue;
          seen.add(item.url);
          news.push(item);
        } else if (item.ts >= from && item.ts <= to) {
          events.push(item);
        }
      }
      return { source, status: "ok", fetchedAt };
    });
    news.sort((a, b) => b.ts - a.ts);
    events.sort((a, b) => a.ts - b.ts);
    return { quotes, news: news.slice(0, 30), events: events.slice(0, 60), serverTime, feeds,
      refreshing: progressive && waiting.length > 0 };
  }

  return {
    get: snapshot,
    close: () => controller.abort(),
  };
}
