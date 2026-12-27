import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarketContext } from "../../shared/context";
import { createContext } from "../src/context";
import { eventSources } from "../src/context-events";
import { instruments } from "../src/context-quotes";
import { createHubServer } from "../src/server";

const now = Date.parse("2026-07-14T12:00:00Z");
const sec = now / 1000;
const day = 86_400;
const getInstrument = (id: string) => instruments.find((i) => i.meta.id === id)!;
const sources = eventSources(now, now);
const getSource = (name: string) => sources.find((s) => s.source === name)!;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function candle(t: number, close: number) {
  return [t, close - 1, close + 1, close, close, 100];
}

function marketData(symbol: string, time = sec) {
  return {
    chart: { result: [{
      meta: { symbol, regularMarketPrice: 110, regularMarketTime: time, previousClose: 100, chartPreviousClose: 90 },
      timestamp: [time - 3600, time - 2700, time - 1800, time - 900, time],
      indicators: { quote: [{ close: [106, null, 108, 109, 111] }] },
    }] },
  };
}

function item(title: string, url: string, date = now - 1000) {
  return `<item><title>${title}</title><link><![CDATA[${url}]]></link><pubDate>${new Date(date).toUTCString()}</pubDate></item>`;
}

function ics(time: string, title: string) {
  return `BEGIN:VEVENT\r\nDTSTART${time}\r\nSUMMARY:${title}\r\nEND:VEVENT\r\n`;
}

const fedItem = { type: "FOMC", title: "FOMC Minutes", month: "2026-07", days: "17", time: "2:00 p.m." };
function release(date: string, title: string, time = "08:30 AM") {
  return '<tr class="release-list-even-row"><td class="date-cell"><p>' + date
    + '</p></td><td class="time-cell"><p>' + time + '</p></td><td class="desc-cell"><p><strong>'
    + title + '</strong></p></td></tr>';
}
const bls = release("Tuesday, July 14, 2026", "Consumer Price Index");
const bea = ics(":20260710T123000Z", "Personal Income and Outlays");

describe("Cross-market quotes", () => {
  it("measures closed ETH/USD bars exactly 24h apart and ignores partial bars", () => {
    const eth = getInstrument("ETH");
    const data = [candle(sec, 501), candle(sec - 300, 30), candle(sec - day - 300, 20)];
    const quote = eth.parse(data, now);
    expect(quote).toMatchObject({ value: 30, changePct: 50, ts: now });
    expect(quote?.points).toEqual([{ ts: now - day * 1000, value: 20 }, { ts: now, value: 30 }]);
    expect(eth.parse(data.slice(0, 2), now)?.changePct).toBeNull();
    expect(eth.parse([data[0]], now)).toBeNull();
  });

  it("uses the provider's session change or previous close, excludes nulls and avoids shifting future values into earlier bars", () => {
    const ndx = getInstrument("NDX");
    const raw = marketData("^NDX");
    const quote = ndx.parse(raw, now);
    expect(quote?.changePct).toBeCloseTo(10);
    expect(quote?.points).toEqual([
      { ts: now - 2_700_000, value: 106 }, { ts: now - 900_000, value: 108 }, { ts: now, value: 110 },
    ]);
    Object.assign(raw.chart.result[0]!.meta, { regularMarketChangePercent: 0 });
    expect(ndx.parse(raw, now)?.changePct).toBe(0);
    expect(ndx.parse(marketData("^GSPC"), now)).toBeNull();
    expect(ndx.parse(marketData("^NDX", sec + 60), now)).toBeNull();
    expect(ndx.parse({}, now)).toBeNull();
  });

  it("preserves sentiment publication times, accepts zero scores and rejects invalid points", () => {
    const fng = getInstrument("FNG");
    const row = { timestamp: String(sec), value: "0", value_classification: "Extreme Fear" };
    const quote = fng.parse({ data: [row, { ...row, value: "101" }, { ...row, timestamp: String(sec - day), value: "5" }] }, now);
    expect(quote).toMatchObject({ value: 0, classification: "Extreme Fear", changePct: null });
    expect(quote?.points.map((p) => p.value)).toEqual([5, 0]);
    expect(fng.parse({ data: [row] }, now - 1)).toBeNull();
  });
});

describe("Market event parsers", () => {
  it("filters news by subject, handles XML entities and accepts only HTTPS links from the publisher", () => {
    const feed = getSource("The Block");
    const url = "https://www.theblock.co/post/1";
    const text = [
      item("<![CDATA[BTC &amp; ETH&#8217;s rally]]>", url + "?utm_source=test"),
      item("BTC", "https://www.theblock.co.evil.example/post"),
      item("BTC", "javascript:alert(1)"),
      item("BTC", "http://www.theblock.co/post/1"),
      item("Movie review", url),
    ].join("");
    expect(feed.parse("<rss>" + text + "</rss>")).toEqual([
      { title: "BTC & ETH’s rally", ts: now - 1000, kind: "news", source: "The Block", url },
    ]);
    expect(() => feed.parse("<html></html>")).toThrow();
  });

  it("reads official US calendars in UTC and Eastern, accounting for seasonal offsets and ignoring all-day/cancelled events", () => {
    const summer = getSource("US BLS 2026").parse(bls
      + release("Wednesday, January 14, 2026", "Employment Situation")
      + release("Friday, January 16, 2026", "Consumer Price Index", "&nbsp;")
      + release("Monday, July 6, 2026", "Unrelated"));
    expect(summer.map((a) => new Date(a.ts).toISOString())).toEqual(["2026-07-14T12:30:00.000Z", "2026-01-14T13:30:00.000Z"]);
    const utc = getSource("US BEA").parse(bea + ics(":20260715T123000Z", "GDP (Advance Esti\r\n mate)\\, Q1")
      + ics(":20260701T123000Z", "Personal Income and Outlays\r\nSTATUS:CANCELLED"));
    expect(utc).toHaveLength(2);
    expect(utc[1]).toMatchObject({ title: "GDP (Advance Estimate), Q1", ts: Date.parse("2026-07-15T12:30Z") });
  });

  it("includes the following year's US BLS schedule at a year boundary", () => {
    const both = eventSources(Date.parse("2026-12-20"), Date.parse("2027-01-20"));
    const jan = both.find((s) => s.source === "US BLS 2027")!;
    expect(jan.parse(release("Tuesday, January 05, 2027", "Job Openings and Labor Turnover Survey", "10:00 AM"))[0]?.ts)
      .toBe(Date.parse("2027-01-05T15:00Z"));
    expect(both.length).toBe(sources.length + 1);
  });

  it("uses explicit FOMC times and skips untimed or invalid events", () => {
    const fed = getSource("Federal Reserve").parse(JSON.stringify({ events: [
      fedItem, { ...fedItem, time: "" }, { ...fedItem, type: "Stat" }, { ...fedItem, days: "32" },
    ] }));
    expect(fed.map((e) => e.ts)).toEqual([Date.parse("2026-07-17T18:00Z")]);
  });
});

function fixture(endpoint: string): string {
  const url = new URL(endpoint);
  if (url.hostname === "api.exchange.coinbase.com") return JSON.stringify([candle(sec - 300, 1500)]);
  if (url.hostname === "api.alternative.me") return JSON.stringify({
    data: [{ timestamp: sec, value: "75", value_classification: "Greed" }],
  });
  if (url.hostname === "query1.finance.yahoo.com") return JSON.stringify(marketData(decodeURIComponent(url.pathname.split("/").at(-1)!)));
  if (url.hostname === "www.federalreserve.gov") return JSON.stringify({ events: [fedItem] });
  if (url.hostname === "www.bls.gov") return bls;
  if (url.hostname === "www.bea.gov") return bea;
  const article = item("BTC", url.origin + "/one");
  return "<rss>" + article + article + item("BTC", url.origin + "/old", now - 4 * day * 1000)
    + item("BTC", url.origin + "/future", now + 60_000) + "</rss>";
}

describe("GET /api/context", () => {
  it("makes quotes available while the calendar is still in flight", async () => {
    vi.useFakeTimers().setSystemTime(now);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const load = vi.fn(async (endpoint:string) => {
      if (endpoint.includes("federalreserve.gov")) await held;
      return fixture(endpoint);
    });
    const api = createContext(true, load);
    const first = await api.get(true);
    expect(first.refreshing).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const partial = await api.get(true);
    expect(partial.quotes.find(q=>q.id==="ETH")?.status).toBe("recent");
    expect(partial.refreshing).toBe(true);
    release();
    expect((await api.get()).feeds.every(f=>f.status==="ok")).toBe(true);
    expect(load).toHaveBeenCalledTimes(instruments.length+sources.length);
    api.close();
  });
  it("is network-free when feeds are disabled and returns no invented market values", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const server = await createHubServer({ dbPath: ":memory:", startFeeds: false, serveStatic: false });
    try {
      const res = await server.app.inject({ method: "GET", url: "/api/context" });
      expect(res.statusCode).toBe(200);
      const data = res.json<MarketContext>();
      expect(data.quotes).toHaveLength(instruments.length);
      expect(data.quotes.every((q) => q.status === "unavailable" && q.value === null && q.ts === null)).toBe(true);
      expect([...data.events, ...data.news]).toEqual([]);
      expect(network).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("coalesces reads, caches per source, withholds old or failed readings and isolates errors", async () => {
    vi.useFakeTimers().setSystemTime(now);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const loader = vi.fn(async (endpoint: string) => fixture(endpoint));
    const api = createContext(true, loader);
    const [data] = await Promise.all([api.get(), api.get()]);
    await api.get();
    expect(loader).toHaveBeenCalledTimes(instruments.length + sources.length);
    expect(data.news).toHaveLength(3);
    expect(data.events.map((e) => e.source)).toEqual(["US BEA", "US BLS", "Federal Reserve"]);
    expect(data.quotes.find((q) => q.id === "NDX")?.status).toBe("delayed");
    expect(data.quotes.find((q) => q.id === "ETH")?.status).toBe("recent");
    vi.setSystemTime(now + 61_000);
    loader.mockRejectedValueOnce(new Error("source unavailable"));
    const failed = await api.get();
    expect(failed.quotes.find((q) => q.id === "ETH")).toMatchObject({ status: "stale", value: null, ts: now, points: [] });
    expect(failed.quotes.find((q) => q.id === "IBIT")?.value).toBe(110);
    expect(loader).toHaveBeenCalledTimes(instruments.length + sources.length + 1);
    vi.setSystemTime(now + 122_000);
    expect((await api.get()).quotes.find((q) => q.id === "ETH")?.status).toBe("recent");
    vi.setSystemTime(now + 5 * day * 1000);
    expect((await api.get()).quotes.every((q) => q.status === "stale" && q.value === null)).toBe(true);
    api.close();
  });

  it("accepts a calendar BOM, bounds response sizes and expires event feeds after an error", async () => {
    vi.useFakeTimers().setSystemTime(now);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let oversized = false;
    vi.stubGlobal("fetch", async (url: string) => new Response(
      oversized && url.includes("federalreserve.gov") ? "x".repeat(1_500_001) : "\uFEFF" + fixture(url),
    ));
    const api = createContext();
    const before = await api.get();
    expect(before.feeds.every((f) => f.status === "ok")).toBe(true);
    oversized = true;
    vi.setSystemTime(now + 31 * 60_000);
    const after = await api.get();
    expect(after.feeds.find((f) => f.source === "Federal Reserve")).toMatchObject({ status: "stale", fetchedAt: now });
    expect(after.events.map((e) => e.source)).toEqual(["US BEA", "US BLS"]);
    api.close();
  });
});
