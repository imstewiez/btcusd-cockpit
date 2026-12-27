import { describe, expect, it } from "vitest";
import {
  parseBinanceOpenInterest,
  parseBinanceRatioSeries,
  parseBinanceTakerSeries,
  parseBybitAccountRatio,
  parseFearGreed,
  parseOkxFunding,
  parseOkxOpenInterest,
} from "../src/normalize/parsers";

const T = 1_800_000_000_000;

describe("Binance derivatives REST parsers", () => {
  it("parses long/short account series sorted ascending, skipping malformed or inconsistent rows", () => {
    const raw = [
      { timestamp: T, longAccount: "0.6", shortAccount: "0.4", longShortRatio: "1.5" },
      { timestamp: T - 300_000, longAccount: 0.55, shortAccount: 0.45, longShortRatio: 1.2222 },
      { timestamp: T + 300_000, longAccount: 0.9, shortAccount: 0.2, longShortRatio: 4.5 }, // sums > 1
      { timestamp: T + 600_000, longAccount: 1, shortAccount: 0, longShortRatio: 10 }, // zero short
      { timestamp: T + 900_000, longAccount: 0.5, shortAccount: 0.5, longShortRatio: 0 }, // zero ratio
      { timestamp: "bad", longAccount: 0.5, shortAccount: 0.5, longShortRatio: 1 },
      null,
    ];
    const out = parseBinanceRatioSeries(raw);
    expect(out).toHaveLength(2);
    expect(out?.[0]).toMatchObject({ ts: T - 300_000, ratio: 1.2222 });
    expect(out?.[0]?.primaryPct).toBeCloseTo(55, 6);
    expect(out?.[0]?.secondaryPct).toBeCloseTo(45, 6);
    expect(out?.[1]).toMatchObject({ ts: T, ratio: 1.5 });
    expect(out?.[1]?.primaryPct).toBeCloseTo(60, 6);
    expect(parseBinanceRatioSeries({})).toBeNull();
    expect(parseBinanceRatioSeries([])).toBeNull();
  });

  it("derives taker buy/sell percentage shares from buySellRatio", () => {
    const out = parseBinanceTakerSeries([
      { timestamp: T, buySellRatio: 3, buyVol: 30, sellVol: 10 },
      { timestamp: T - 300_000, buySellRatio: "1", buyVol: 1, sellVol: 1 },
      { timestamp: T + 300_000, buySellRatio: "bad" },
    ]);
    expect(out).toHaveLength(2);
    expect(out?.[0]).toMatchObject({ ts: T - 300_000, ratio: 1, primaryPct: 50, secondaryPct: 50 });
    expect(out?.[1]).toMatchObject({ ts: T, ratio: 3 });
    expect(out?.[1]?.primaryPct).toBeCloseTo(75, 6);
    expect(out?.[1]?.secondaryPct).toBeCloseTo(25, 6);
    expect(parseBinanceTakerSeries(null)).toBeNull();
  });

  it("parses Binance open interest only for the requested symbol and positive BTC quantity", () => {
    expect(parseBinanceOpenInterest({ symbol: "BTCUSDT", openInterest: "12345.6", time: T }, "BTCUSDT")).toEqual({
      oiBtc: 12345.6,
      exchangeTs: T,
    });
    expect(parseBinanceOpenInterest({ symbol: "ETHUSDT", openInterest: 1, time: T }, "BTCUSDT")).toBeNull();
    expect(parseBinanceOpenInterest({ symbol: "BTCUSDT", openInterest: 0, time: T }, "BTCUSDT")).toBeNull();
    expect(parseBinanceOpenInterest({ symbol: "BTCUSDT", openInterest: 1, time: 0 }, "BTCUSDT")).toBeNull();
    expect(parseBinanceOpenInterest(null, "BTCUSDT")).toBeNull();
  });
});

describe("Bybit account ratio parser", () => {
  it("parses and sorts oldest to newest, rejecting bad retCode or inconsistent shares", () => {
    const raw = {
      retCode: 0,
      result: {
        list: [
          { buyRatio: "0.6", sellRatio: "0.4", timestamp: T },
          { buyRatio: 0.4, sellRatio: 0.6, timestamp: T - 300_000 },
          { buyRatio: 0.8, sellRatio: 0.5, timestamp: T + 300_000 },
          { buyRatio: 0, sellRatio: 1, timestamp: T + 600_000 },
        ],
      },
    };
    const out = parseBybitAccountRatio(raw);
    expect(out).toHaveLength(2);
    expect(out?.[0]).toMatchObject({ ts: T - 300_000, ratio: 0.4 / 0.6 });
    expect(out?.[0]?.primaryPct).toBeCloseTo(40, 6);
    expect(out?.[1]?.ts).toBe(T);
    expect(out?.[1]?.ratio).toBeCloseTo(1.5, 10);
    expect(out?.[1]?.primaryPct).toBeCloseTo(60, 6);
    expect(parseBybitAccountRatio({ retCode: 10001, result: { list: [] } })).toBeNull();
    expect(parseBybitAccountRatio({ retCode: 0, result: { list: [] } })).toBeNull();
  });
});

describe("OKX perpetual and Fear & Greed parsers", () => {
  it("parses OKX open interest for the requested instrument", () => {
    const raw = {
      code: "0",
      data: [
        { instId: "ETH-USDT-SWAP", oiCcy: "100", oiUsd: "300000", ts: String(T) },
        { instId: "BTC-USDT-SWAP", oiCcy: "34596.9", oiUsd: "1720000000", ts: String(T) },
      ],
    };
    expect(parseOkxOpenInterest(raw, "BTC-USDT-SWAP")).toEqual({
      oiBtc: 34596.9,
      oiUsd: 1_720_000_000,
      exchangeTs: T,
    });
    expect(parseOkxOpenInterest({ code: "0", data: [{ instId: "BTC-USDT-SWAP", oiCcy: 0, oiUsd: 1, ts: T }] }, "BTC-USDT-SWAP")).toBeNull();
    expect(parseOkxOpenInterest({ code: "50000", data: [] }, "BTC-USDT-SWAP")).toBeNull();
  });

  it("converts OKX funding to percent and rejects out-of-range rates", () => {
    expect(
      parseOkxFunding(
        { code: "0", data: [{ instId: "BTC-USDT-SWAP", fundingRate: "0.0001", fundingTime: String(T), ts: String(T - 1000) }] },
        "BTC-USDT-SWAP",
      ),
    ).toEqual({ ratePct: 0.01, nextFundingTime: T, exchangeTs: T - 1000 });
    expect(
      parseOkxFunding({ code: "0", data: [{ instId: "BTC-USDT-SWAP", fundingRate: "0.5", fundingTime: String(T) }] }, "BTC-USDT-SWAP"),
    ).toBeNull();
    expect(parseOkxFunding({ code: "0", data: [{ instId: "BTC-USDT-SWAP", fundingRate: "0.0001" }] }, "BTC-USDT-SWAP")).toBeNull();
  });

  it("parses Fear & Greed with second/millisecond timestamps and validates range/label", () => {
    expect(
      parseFearGreed({ data: [{ value: "15", value_classification: "Extreme Fear", timestamp: "1798243200" }] }),
    ).toEqual({ value: 15, label: "Extreme Fear", publishedAt: 1_798_243_200_000 });
    expect(
      parseFearGreed({ data: [{ value: 50, value_classification: "Neutral", timestamp: T }] }),
    ).toEqual({ value: 50, label: "Neutral", publishedAt: T });
    expect(parseFearGreed({ data: [{ value: "101", value_classification: "Greed", timestamp: T }] })).toBeNull();
    expect(parseFearGreed({ data: [{ value: "-1", value_classification: "Fear", timestamp: T }] })).toBeNull();
    expect(parseFearGreed({ data: [{ value: 50, value_classification: "  ", timestamp: T }] })).toBeNull();
    expect(parseFearGreed({ data: [] })).toBeNull();
    expect(parseFearGreed(null)).toBeNull();
  });
});
