import type { ContextEvent } from "../../shared/context";

interface EventSource {
  source: string;
  endpoint: string;
  kind: ContextEvent["kind"];
  parse(text: string): ContextEvent[];
}

const eastern = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });

/** Convert weekday calendar times from US Eastern, independent of the computer's timezone. */
function calendarTime(date: string, time: string, utc = false): number {
  const ms = Date.parse(date + "T" + time + "Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return NaN;
  if (utc) return ms;
  const offset = eastern.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value;
  return offset ? Date.parse(date + "T" + time + offset.replace("GMT", "")) : NaN;
}

const fed: EventSource = {
  source: "Federal Reserve",
  endpoint: "https://www.federalreserve.gov/json/calendar.json",
  kind: "macro",
  parse(text) {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || !("events" in data) || !Array.isArray(data.events)) throw new Error("Missing calendar");
    const result: ContextEvent[] = [];
    for (const row of data.events) {
      if (!row || row.type !== "FOMC" || typeof row.title !== "string" || typeof row.time !== "string") continue;
      if (!/^\d{4}-\d\d$/.test(row.month) || !/^\d{1,2}$/.test(row.days)) continue;
      const match = /^(1[0-2]|[1-9]):([0-5]\d) ([ap])\.m\.$/.exec(row.time.trim());
      if (!match) continue;
      const hour = (Number(match[1]) % 12) + (match[3] === "p" ? 12 : 0);
      const ts = calendarTime(row.month + "-" + String(row.days).padStart(2, "0"), String(hour).padStart(2, "0") + ":" + match[2]);
      if (Number.isFinite(ts)) result.push({
        ts, source: this.source, kind: this.kind, title: row.title.slice(0, 140),
        url: "https://www.federalreserve.gov/newsevents/calendar.htm",
      });
    }
    if (!result.length) throw new Error("No timed FOMC events");
    return result;
  },
};

const bea: EventSource = {
  source: "US BEA", kind: "macro",
  endpoint: "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics",
  parse(text) {
    const out: ContextEvent[] = [];
    const events = text.replace(/\r?\n[ \t]/g, "").split("BEGIN:VEVENT").slice(1);
    for (const item of events) {
      if (/^STATUS:CANCELLED/m.test(item)) continue;
      const title = /^SUMMARY:(.+)$/m.exec(item)?.[1]?.replace(/\\,/g, ",").trim();
      if (!title || !/^(?:Personal Income and Outlays|(?:GDP|Gross Domestic Product) \()/i.test(title)) continue;
      const start = /^DTSTART:(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/m.exec(item);
      if (!start) continue;
      const [, year, month, day, h, m, s] = start;
      const ts = calendarTime([year, month, day].join("-"), [h, m, s].join(":"), true);
      if (Number.isFinite(ts)) out.push({
        ts, source: this.source, kind: this.kind, title: title.slice(0, 180), url: "https://www.bea.gov/news/schedule",
      });
    }
    if (!out.length) throw new Error("No timed releases");
    return out;
  },
};

// The general BLS .ics subscription stops at December, even after the next year's
// official schedule is posted. Fetch each annual list intersecting our time window.
function bls(year: number): EventSource {
  const months = "January February March April May June July August September October November December".split(" ");
  return {
    source: "US BLS " + year, endpoint: "https://www.bls.gov/schedule/" + year + "/home.htm", kind: "macro",
    parse(text) {
      const out: ContextEvent[] = [];
      for (const row of text.split(/<tr class="release-list-(?:even|odd)-row">/).slice(1)) {
        const title = /class="desc-cell"><p><strong>([^<]+)<\/strong>/.exec(row)?.[1]?.trim();
        if (!title || !/^(?:Consumer Price Index|Producer Price Index|(?:The )?Employment Situation|Job Openings and Labor Turnover|Employment Cost Index)/i.test(title)) continue;
        const date = /class="date-cell"><p>\w+, (\w+) (\d{1,2}), (\d{4})<\/p>/.exec(row);
        const time = /class="time-cell"><p>(0?[1-9]|1[0-2]):([0-5]\d) ([AP])M<\/p>/.exec(row);
        if (!date || !time || Number(date[3]) !== year) continue;
        const month = String(months.indexOf(date[1]!) + 1).padStart(2, "0");
        const hour = (Number(time[1]) % 12) + (time[3] === "P" ? 12 : 0);
        const ts = calendarTime([year, month, date[2]!.padStart(2, "0")].join("-"), String(hour).padStart(2, "0") + ":" + time[2]);
        if (Number.isFinite(ts)) out.push({ ts, source: "US BLS", kind: this.kind, title: title.slice(0, 180), url: this.endpoint });
      }
      if (!out.length) throw new Error("No timed releases");
      return out;
    },
  };
}

function plain(raw = ""): string {
  const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return raw.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1")
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, code: string) => {
      if (!code.startsWith("#")) return entities[code.toLowerCase()] ?? "";
      const value = Number(code.slice(1).replace(/^x/i, "0x"));
      return value <= 0x10ffff ? String.fromCodePoint(value) : "";
    }).replace(/\s+/g, " ").trim();
}

function rss(source: string, endpoint: string): EventSource {
  const origin = new URL(endpoint).origin;
  return {
    source, endpoint, kind: "news",
    parse(text) {
      const out: ContextEvent[] = [];
      const items = text.split("<item>").slice(1, 101);
      if (!items.length || !text.includes("</rss>")) throw new Error("Missing RSS entries");
      for (const item of items) {
        const title = plain(/<title>([\s\S]*?)<\/title>/.exec(item)?.[1]);
        if (!/\b(bitcoin|btc|ibit|coinbase|binance|tether|usdt|fomc|federal reserve)\b/i.test(title)) continue;
        const link = plain(/<link>([\s\S]*?)<\/link>/.exec(item)?.[1]);
        const date = plain(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(item)?.[1]);
        const ts = Date.parse(date);
        if (!Number.isFinite(ts) || !URL.canParse(link) || link.length > 1500) continue;
        const url = new URL(link);
        if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) continue;
        url.search = "";
        url.hash = "";
        out.push({ ts, source, kind: this.kind, title: title.slice(0, 220), url: url.href });
      }
      return out;
    },
  };
}

const core: EventSource[] = [
  rss("The Block", "https://www.theblock.co/rss.xml"),
  rss("Cointelegraph", "https://cointelegraph.com/rss/tag/bitcoin"),
  rss("Bitcoin.com", "https://news.bitcoin.com/feed/"),
  fed,
  bea,
];

export function eventSources(from: number, to: number): EventSource[] {
  const years = new Set([new Date(from).getUTCFullYear(), new Date(to).getUTCFullYear()]);
  return [...core, ...Array.from(years, bls)];
}
