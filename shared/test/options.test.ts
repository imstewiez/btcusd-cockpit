import { describe, expect, it } from "vitest";
import {
  buildDeribitOptionsState,
  computeOptionsState,
  parseDeribitInstrument,
  parseDeribitOptionQuotes,
} from "../../shared/options";
import type { OptionQuote } from "../../shared/options";

const NOW = Date.UTC(2026, 11, 26, 0, 0, 0);
const NEAR = Date.UTC(2026, 11, 26, 8, 0, 0);
const LATER = Date.UTC(2027, 0, 29, 8, 0, 0);

function quote(over: Partial<OptionQuote> & Pick<OptionQuote, "strike" | "type">): OptionQuote {
  return {
    expiry: "26DEC26",
    expiryTs: NEAR,
    openInterest: 1,
    volume: 1,
    markIv: 55,
    underlyingPrice: 90_000,
    ...over,
  };
}

describe("parseDeribitInstrument", () => {
  it("parses standard BTC option names and 08:00 UTC expiry", () => {
    expect(parseDeribitInstrument("BTC-26DEC26-90000-C")).toEqual({
      expiry: "26DEC26",
      expiryTs: NEAR,
      strike: 90_000,
      type: "call",
    });
    expect(parseDeribitInstrument("BTC-26DEC26-90000.5-P")).toEqual({
      expiry: "26DEC26",
      expiryTs: NEAR,
      strike: 90_000.5,
      type: "put",
    });
  });

  it("rejects malformed names, impossible dates, bad months and non-positive strikes", () => {
    expect(parseDeribitInstrument("BTC-31FEB26-90000-C")).toBeNull();
    expect(parseDeribitInstrument("BTC-26ABC26-90000-C")).toBeNull();
    expect(parseDeribitInstrument("BTC-26DEC26-0-C")).toBeNull();
    expect(parseDeribitInstrument("BTC-26DEC26-90000-X")).toBeNull();
    expect(parseDeribitInstrument("ETH-26DEC26-90000-C")).toBeNull();
    expect(parseDeribitInstrument("nonsense")).toBeNull();
  });
});

describe("Deribit option book parsing", () => {
  it("parses valid quotes, skips malformed rows and requires at least two usable quotes", () => {
    const raw = {
      jsonrpc: "2.0",
      result: [
        { instrument_name: "BTC-26DEC26-90000-C", open_interest: 10, volume: 2, mark_iv: 61, underlying_price: 90_000 },
        { instrument_name: "BTC-26DEC26-90000-P", open_interest: "5", volume: "1", mark_iv: "59", underlying_price: "90000" },
        { instrument_name: "BTC-26DEC26-100000-C", open_interest: -1, volume: 1 },
        { instrument_name: "BTC-26DEC26-100000-P", open_interest: 3, volume: null },
        { instrument_name: "junk", open_interest: 3, volume: 1 },
      ],
    };
    const parsed = parseDeribitOptionQuotes(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed?.[0]).toMatchObject({ strike: 90_000, type: "call", openInterest: 10, volume: 2, markIv: 61 });
    expect(parsed?.[1]).toMatchObject({ strike: 90_000, type: "put", openInterest: 5, volume: 1, markIv: 59 });
    expect(parseDeribitOptionQuotes({ result: [] })).toBeNull();
    expect(parseDeribitOptionQuotes({ result: [{ instrument_name: "BTC-26DEC26-90000-C", open_interest: 1, volume: 1 }] })).toBeNull();
    expect(parseDeribitOptionQuotes(null)).toBeNull();
  });

  it("returns null when mark IV is absent/non-positive instead of inventing a value", () => {
    const parsed = parseDeribitOptionQuotes({
      result: [
        { instrument_name: "BTC-26DEC26-90000-C", open_interest: 1, volume: 0, mark_iv: 0 },
        { instrument_name: "BTC-26DEC26-90000-P", open_interest: 1, volume: 0 },
      ],
    });
    expect(parsed?.[0]?.markIv).toBeNull();
    expect(parsed?.[1]?.markIv).toBeNull();
  });
});

describe("computeOptionsState", () => {
  const quotes: OptionQuote[] = [
    quote({ strike: 90_000, type: "call", openInterest: 5, volume: 1, markIv: 61 }),
    quote({ strike: 90_000, type: "put", openInterest: 15, volume: 6, markIv: 59 }),
    quote({ strike: 95_000, type: "call", openInterest: 10, volume: 3, markIv: 60 }),
    quote({ strike: 95_000, type: "put", openInterest: 5, volume: 4, markIv: 58 }),
    quote({ strike: 100_000, type: "call", openInterest: 20, volume: 1, markIv: 55 }),
    quote({ expiry: "29JAN27", expiryTs: LATER, strike: 100_000, type: "call", openInterest: 30, volume: 2, underlyingPrice: 95_000 }),
    quote({ expiry: "25DEC26", expiryTs: NEAR - 86_400_000, strike: 90_000, type: "call", openInterest: 100, volume: 100 }),
  ];

  it("aggregates non-expired totals, ratios and nearest-expiry stats", () => {
    const s = computeOptionsState(quotes, NOW);
    expect(s.expiryCount).toBe(2);
    expect(s.callOiBtc).toBe(65);
    expect(s.putOiBtc).toBe(20);
    expect(s.totalOiBtc).toBe(85);
    expect(s.putCallRatio).toBeCloseTo(20 / 65, 10);
    expect(s.callVolumeBtc).toBe(7);
    expect(s.putVolumeBtc).toBe(10);
    expect(s.volumePutCallRatio).toBeCloseTo(10 / 7, 10);
    expect(s.nearestExpiry).toBe("26DEC26");
    expect(s.nearestExpiryTs).toBe(NEAR);
    expect(s.underlyingPrice).toBe(90_000);
    expect(s.atmStrike).toBe(90_000);
    expect(s.atmIvPct).toBeCloseTo(60, 10);
    expect(s.strikes).toEqual([
      { strike: 90_000, callOi: 5, putOi: 15 },
      { strike: 95_000, callOi: 10, putOi: 5 },
      { strike: 100_000, callOi: 20, putOi: 0 },
    ]);
    // Both 90k and 95k minimize holder payout; tie resolves to strike nearest spot.
    expect(s.maxPainStrike).toBe(90_000);
  });

  it("withholds ratios and stats when the inputs cannot support them", () => {
    const onlyPuts: OptionQuote[] = [
      quote({ strike: 80_000, type: "put", openInterest: 5 }),
      quote({ strike: 85_000, type: "put", openInterest: 5 }),
    ];
    const s = computeOptionsState(onlyPuts, NOW);
    expect(s.callOiBtc).toBe(0);
    expect(s.putCallRatio).toBeNull();
    expect(s.atmStrike).toBeNull();
    expect(s.atmIvPct).toBeNull();
    expect(s.putVolumeBtc).toBe(2);
    expect(s.callVolumeBtc).toBe(0);
    expect(s.volumePutCallRatio).toBeNull();
    expect(s.underlyingPrice).toBe(90_000);
    expect(s.maxPainStrike).toBe(85_000);
  });

  it("returns an empty state when every quote is expired and build returns null", () => {
    const expired: OptionQuote[] = [
      quote({ strike: 90_000, expiryTs: NOW - 1, type: "call", openInterest: 10 }),
      quote({ strike: 90_000, expiryTs: NOW - 1, type: "put", openInterest: 10 }),
    ];
    const s = computeOptionsState(expired, NOW);
    expect(s.expiryCount).toBe(0);
    expect(s.totalOiBtc).toBe(0);
    expect(s.nearestExpiry).toBeNull();
    expect(s.strikes).toEqual([]);
    expect(buildDeribitOptionsState({ result: [] }, NOW)).toBeNull();
  });
});
