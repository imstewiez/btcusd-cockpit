export interface SessionSpec {
  startMin: number;
  endMin: number;
  label: string;
}

export interface ZoneSpec {
  id: string;
  label: string;
  tz: string;
  session?: SessionSpec;
}

/**
 * Session clocks: UTC + operator time (Lisbon) + Asia/London/New York cash
 * sessions. Session badges use local cash hours Mon–Fri; exchange holidays are
 * not tracked (BTC trades 24/7 regardless).
 */
export const ZONES: ZoneSpec[] = [
  { id: "utc", label: "UTC", tz: "UTC" },
  { id: "lisbon", label: "LISBON", tz: "Europe/Lisbon" },
  { id: "asia", label: "ASIA · TOKYO", tz: "Asia/Tokyo", session: { startMin: 9 * 60, endMin: 15 * 60, label: "Cash 09:00–15:00 JST" } },
  { id: "london", label: "LONDON", tz: "Europe/London", session: { startMin: 8 * 60, endMin: 16 * 60 + 30, label: "Cash 08:00–16:30 London" } },
  { id: "ny", label: "NEW YORK", tz: "America/New_York", session: { startMin: 9 * 60 + 30, endMin: 16 * 60, label: "Cash 09:30–16:00 NY" } },
];

const WEEKDAY_INDEX: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface ZoneClock {
  spec: ZoneSpec;
  time: string;
  weekday: string;
  date: string;
  sessionOpen: boolean;
}

function hourTo24(hour: string): number {
  const n = Number(hour);
  return n === 24 ? 0 : n;
}

const FMT_CACHE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let fmt = FMT_CACHE.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FMT_CACHE.set(tz, fmt);
  }
  return fmt;
}

export function readZoneClock(nowMs: number, spec: ZoneSpec): ZoneClock {
  const parts = formatterFor(spec.tz).formatToParts(new Date(nowMs));
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  const hour = hourTo24(get("hour"));
  const minute = Number(get("minute"));
  const second = Number(get("second"));
  const weekday = get("weekday");
  const weekdayIndex = WEEKDAY_INDEX[weekday] ?? 0;
  const minutes = hour * 60 + minute;
  const sessionOpen =
    spec.session !== undefined &&
    weekdayIndex >= 1 &&
    weekdayIndex <= 5 &&
    minutes >= spec.session.startMin &&
    minutes < spec.session.endMin;
  return {
    spec,
    time: `${String(hour).padStart(2, "0")}:${get("minute")}:${String(second).padStart(2, "0")}`,
    weekday: weekday.toUpperCase(),
    date: `${get("day")}/${get("month")}`,
    sessionOpen,
  };
}
