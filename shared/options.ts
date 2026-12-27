import type { OptionsState, OptionsStrikeOi } from "./types";

/* ------------------------------------------------------------------ */
/* Deribit BTC options snapshot (public REST book summary)             */
/* ------------------------------------------------------------------ */

export interface OptionQuote {
  /** Wire expiry label, e.g. "26DEC26". */
  expiry: string;
  /** Expiry timestamp: 08:00 UTC on the expiry day. */
  expiryTs: number;
  strike: number;
  type: "call" | "put";
  openInterest: number;
  volume: number;
  /** Mark implied volatility in percent as reported by Deribit. */
  markIv: number | null;
  underlyingPrice: number | null;
}

const MONTH_INDEX: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

const INSTRUMENT_RE = /^BTC-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:\.\d+)?)-([CP])$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface ParsedInstrument {
  expiry: string;
  expiryTs: number;
  strike: number;
  type: "call" | "put";
}

/** Parse a Deribit BTC option instrument name (e.g. BTC-26DEC26-90000-C). */
export function parseDeribitInstrument(name: string): ParsedInstrument | null {
  const m = INSTRUMENT_RE.exec(name);
  if (!m) return null;
  const day = Number(m[1]);
  const monRaw = m[2] as string;
  const mon = MONTH_INDEX[monRaw];
  if (mon === undefined) return null;
  const year = 2000 + Number(m[3]);
  const strike = num(m[4]);
  if (strike === null || strike <= 0) return null;
  // Deribit options expire at 08:00 UTC.
  const expiryTs = Date.UTC(year, mon, day, 8, 0, 0);
  const check = new Date(expiryTs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== mon || check.getUTCDate() !== day) return null;
  return { expiry: `${m[1]}${monRaw}${m[3]}`, expiryTs, strike, type: m[5] === "C" ? "call" : "put" };
}

/**
 * Validate Deribit `get_book_summary_by_currency` (kind=option) quotes.
 * Returns null when the payload is malformed or carries no usable options;
 * individual malformed rows are skipped, never fabricated.
 */
export function parseDeribitOptionQuotes(raw: unknown): OptionQuote[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.result)) return null;
  const out: OptionQuote[] = [];
  for (const item of raw.result) {
    if (!isRecord(item) || typeof item.instrument_name !== "string") continue;
    const inst = parseDeribitInstrument(item.instrument_name);
    if (!inst) continue;
    const openInterest = num(item.open_interest);
    const volume = num(item.volume);
    if (openInterest === null || openInterest < 0 || volume === null || volume < 0) continue;
    const ivRaw = num(item.mark_iv);
    const markIv = ivRaw !== null && ivRaw > 0 ? ivRaw : null;
    const undRaw = num(item.underlying_price);
    const underlyingPrice = undRaw !== null && undRaw > 0 ? undRaw : null;
    out.push({ ...inst, openInterest, volume, markIv, underlyingPrice });
  }
  return out.length >= 2 ? out : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return a !== undefined && b !== undefined ? (a + b) / 2 : null;
}

/**
 * Aggregate validated option quotes into a compact dashboard state.
 *
 * - Totals cover all non-expired expiries in the snapshot.
 * - Max pain, ATM IV and the strike OI ladder use the nearest non-expired
 *   expiry that still has open interest. Max pain is the strike minimizing
 *   total option holder payout (OI-weighted intrinsic value at expiry), the
 *   standard expiry-pain definition.
 * - Values are null when the snapshot cannot support them (no call OI, no
 *   two-sided ATM quote, no underlying price, etc.).
 */
export function computeOptionsState(quotes: OptionQuote[], nowMs: number): OptionsState {
  const active = quotes.filter((q) => q.expiryTs > nowMs && q.openInterest >= 0 && q.volume >= 0);

  let callOiBtc = 0;
  let putOiBtc = 0;
  let callVolumeBtc = 0;
  let putVolumeBtc = 0;
  const expiries = new Set<number>();
  const oiByExpiry = new Map<number, number>();

  for (const q of active) {
    expiries.add(q.expiryTs);
    oiByExpiry.set(q.expiryTs, (oiByExpiry.get(q.expiryTs) ?? 0) + q.openInterest);
    if (q.type === "call") {
      callOiBtc += q.openInterest;
      callVolumeBtc += q.volume;
    } else {
      putOiBtc += q.openInterest;
      putVolumeBtc += q.volume;
    }
  }

  let nearestTs: number | null = null;
  let nearestLabel: string | null = null;
  for (const q of active) {
    if (q.openInterest <= 0) continue;
    if (nearestTs === null || q.expiryTs < nearestTs) {
      nearestTs = q.expiryTs;
      nearestLabel = q.expiry;
    }
  }

  let maxPainStrike: number | null = null;
  let atmStrike: number | null = null;
  let atmIvPct: number | null = null;
  let underlyingPrice: number | null = null;
  const strikes: OptionsStrikeOi[] = [];

  if (nearestTs !== null) {
    const near = active.filter((q) => q.expiryTs === nearestTs);
    underlyingPrice = median(
      near.map((q) => q.underlyingPrice).filter((v): v is number => v !== null && v > 0),
    );

    const byStrike = new Map<number, { callOi: number; putOi: number; callIv: number | null; putIv: number | null }>();
    for (const q of near) {
      let row = byStrike.get(q.strike);
      if (!row) {
        row = { callOi: 0, putOi: 0, callIv: null, putIv: null };
        byStrike.set(q.strike, row);
      }
      if (q.type === "call") {
        row.callOi += q.openInterest;
        row.callIv = q.markIv;
      } else {
        row.putOi += q.openInterest;
        row.putIv = q.markIv;
      }
    }

    const sorted = [...byStrike.entries()].sort((a, b) => a[0] - b[0]);
    for (const [strike, row] of sorted) {
      if (row.callOi + row.putOi > 0) strikes.push({ strike, callOi: row.callOi, putOi: row.putOi });
    }

    // Max pain over strikes that carry open interest.
    if (strikes.length > 0) {
      let bestPain = Infinity;
      let bestDist = Infinity;
      for (const candidate of strikes) {
        const k = candidate.strike;
        let pain = 0;
        for (const s of strikes) {
          if (s.callOi > 0 && k > s.strike) pain += (k - s.strike) * s.callOi;
          if (s.putOi > 0 && k < s.strike) pain += (s.strike - k) * s.putOi;
        }
        const dist = underlyingPrice !== null ? Math.abs(k - underlyingPrice) : 0;
        if (pain < bestPain || (pain === bestPain && dist < bestDist)) {
          bestPain = pain;
          bestDist = dist;
          maxPainStrike = k;
        }
      }
    }

    // Two-sided ATM IV at the strike closest to the underlying price.
    if (underlyingPrice !== null) {
      let bestDist = Infinity;
      for (const [strike, row] of sorted) {
        if (row.callIv === null || row.putIv === null) continue;
        const dist = Math.abs(strike - underlyingPrice);
        if (dist < bestDist) {
          bestDist = dist;
          atmStrike = strike;
          atmIvPct = (row.callIv + row.putIv) / 2;
        }
      }
    }
  }

  return {
    source: "Deribit",
    ts: nowMs,
    expiryCount: expiries.size,
    putOiBtc,
    callOiBtc,
    totalOiBtc: putOiBtc + callOiBtc,
    putCallRatio: callOiBtc > 0 ? putOiBtc / callOiBtc : null,
    putVolumeBtc,
    callVolumeBtc,
    volumePutCallRatio: callVolumeBtc > 0 ? putVolumeBtc / callVolumeBtc : null,
    nearestExpiry: nearestLabel,
    nearestExpiryTs: nearestTs,
    maxPainStrike,
    atmStrike,
    atmIvPct,
    underlyingPrice,
    strikes,
  };
}

/** Parse + aggregate a raw Deribit option book-summary payload. */
export function buildDeribitOptionsState(raw: unknown, nowMs: number): OptionsState | null {
  const quotes = parseDeribitOptionQuotes(raw);
  if (!quotes) return null;
  const state = computeOptionsState(quotes, nowMs);
  return state.totalOiBtc > 0 || state.expiryCount > 0 ? state : null;
}
