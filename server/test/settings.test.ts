import { describe, expect, it } from "vitest";
import {
  applySettingsPatch,
  DEFAULT_RISK,
  defaultSettings,
  loadSettings,
} from "../src/state/settings";
import type { SavedLevel, Settings } from "../../shared/types";

const T0 = 1_798_232_400_000;

function base(): Settings {
  return defaultSettings(T0);
}

describe("defaultSettings", () => {
  it("returns independent default risk objects", () => {
    const a = defaultSettings(T0);
    const b = defaultSettings(T0 + 1);
    expect(a).toEqual({
      mt5Offset: { basis: 0, spread: 0 },
      chartTf: "M5",
      savedLevels: [],
      risk: { ...DEFAULT_RISK },
      updatedAt: T0,
    });
    a.risk.balance = 1;
    a.savedLevels.push({ id: "x", label: "x", price: 1, color: "#ffffff", createdAt: 1 });
    expect(b.risk.balance).toBe(DEFAULT_RISK.balance);
    expect(b.savedLevels).toEqual([]);
  });
});

describe("applySettingsPatch — valid merges", () => {
  it("applies a partial patch without clobbering untouched fields", () => {
    const cur = base();
    cur.mt5Offset = { basis: 12, spread: 4 };

    const res = applySettingsPatch({ chartTf: "H1" }, cur, T0 + 5_000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.chartTf).toBe("H1");
    expect(res.value.mt5Offset).toEqual({ basis: 12, spread: 4 });
    expect(res.value.risk).toEqual(cur.risk);
    expect(res.value.updatedAt).toBe(T0 + 5_000);
  });

  it("merges mt5Offset fields independently and accepts signed basis", () => {
    const cur = base();
    let res = applySettingsPatch({ mt5Offset: { basis: -15.5 } }, cur, T0);
    expect(res.ok && res.value.mt5Offset).toEqual({ basis: -15.5, spread: 0 });

    res = applySettingsPatch({ mt5Offset: { spread: 7 } }, cur, T0);
    expect(res.ok && res.value.mt5Offset).toEqual({ basis: 0, spread: 7 });

    res = applySettingsPatch({ mt5Offset: { basis: 100_000, spread: 100_000 } }, cur, T0);
    expect(res.ok).toBe(true);
    res = applySettingsPatch({ mt5Offset: { basis: -100_000 } }, cur, T0);
    expect(res.ok).toBe(true);
  });

  it("accepts all chart timeframes", () => {
    for (const tf of ["M1", "M5", "M15", "H1", "D1"]) {
      const res = applySettingsPatch({ chartTf: tf }, base(), T0);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value.chartTf).toBe(tf);
    }
  });

  it("sanitizes saved levels: trims label, defaults blank label, lowercases color", () => {
    const levels = [
      { id: "a", label: "  Range high  ", price: 50_000, color: "#AABBCC", createdAt: 123 },
      { id: "b", label: "   ", price: 0.00000001, color: "#000000" },
    ];
    const res = applySettingsPatch({ savedLevels: levels }, base(), T0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.savedLevels).toEqual<SavedLevel[]>([
      { id: "a", label: "Range high", price: 50_000, color: "#aabbcc", createdAt: 123 },
      { id: "b", label: "Level", price: 0.00000001, color: "#000000", createdAt: 0 },
    ]);
  });

  it("replaces the saved levels array (including clearing it)", () => {
    const cur = base();
    cur.savedLevels = [{ id: "a", label: "A", price: 10, color: "#ffffff", createdAt: 1 }];
    const cleared = applySettingsPatch({ savedLevels: [] }, cur, T0);
    expect(cleared.ok && cleared.value.savedLevels).toEqual([]);
    const next = applySettingsPatch(
      { savedLevels: [{ id: "b", label: "B", price: 20, color: "#ff0000", createdAt: 2 }] },
      cur,
      T0,
    );
    expect(next.ok && next.value.savedLevels.map((l) => l.id)).toEqual(["b"]);
  });

  it("merges partial risk inputs and accepts boundary values", () => {
    const cur = base();
    const res = applySettingsPatch(
      {
        risk: {
          balance: 25_000,
          riskPct: 0.5,
          entry: 49_000,
          stop: 48_500,
          takeProfit: 50_000,
          digits: 1,
          leverage: 1,
          volumeMin: 0.001,
          volumeMax: 1e9,
          volumeStep: 0.001,
        },
      },
      cur,
      T0,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.risk).toEqual({
      ...cur.risk,
      balance: 25_000,
      riskPct: 0.5,
      entry: 49_000,
      stop: 48_500,
      takeProfit: 50_000,
      digits: 1,
      leverage: 1,
      volumeMin: 0.001,
      volumeMax: 1e9,
      volumeStep: 0.001,
    });

    const bounds = applySettingsPatch(
      { risk: { balance: 0, riskPct: 0, digits: 8, leverage: 10_000, tickSize: 1e-9, tickValue: 1e-9 } },
      cur,
      T0,
    );
    expect(bounds.ok).toBe(true);
  });

  it("ignores unknown keys and accepts an empty patch", () => {
    const cur = base();
    const res = applySettingsPatch({ unknownKey: "ignored" }, cur, T0 + 1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toEqual({ ...cur, updatedAt: T0 + 1 });
  });
});

describe("applySettingsPatch — validation errors", () => {
  const bad: Array<[string, unknown, RegExp]> = [
    ["null body", null, /JSON object/],
    ["array body", [], /JSON object/],
    ["string body", "x", /JSON object/],
    ["number body", 1, /JSON object/],
    ["unknown timeframe", { chartTf: "H4" }, /chartTf must be one of/],
    ["non-string timeframe", { chartTf: 5 }, /chartTf must be one of/],
    ["null mt5Offset", { mt5Offset: null }, /mt5Offset must be an object/],
    ["NaN basis", { mt5Offset: { basis: Number.NaN } }, /MT5 basis offset must be a finite number/],
    ["string basis", { mt5Offset: { basis: "5" } }, /MT5 basis offset must be a finite number/],
    ["basis out of range", { mt5Offset: { basis: 100_001 } }, /MT5 basis offset must be between/],
    ["negative spread", { mt5Offset: { spread: -0.01 } }, /MT5 spread must be between/],
    ["spread out of range", { mt5Offset: { spread: 100_001 } }, /MT5 spread must be between/],
    ["levels not array", { savedLevels: {} }, /savedLevels must be an array/],
    ["too many levels", { savedLevels: Array.from({ length: 61 }, (_, i) => ({ id: `l${i}`, label: "x", price: 1, color: "#ffffff" })) }, /at most 60/],
    ["level not object", { savedLevels: ["x"] }, /must be an object/],
    ["empty level id", { savedLevels: [{ id: "", label: "x", price: 1, color: "#ffffff" }] }, /id is invalid/],
    ["long level id", { savedLevels: [{ id: "x".repeat(65), label: "x", price: 1, color: "#ffffff" }] }, /id is invalid/],
    ["duplicate level ids", { savedLevels: [{ id: "a", label: "x", price: 1, color: "#ffffff" }, { id: "a", label: "y", price: 2, color: "#ffffff" }] }, /unique/],
    ["long level label", { savedLevels: [{ id: "a", label: "x".repeat(61), price: 1, color: "#ffffff" }] }, /label is invalid/],
    ["non-string label", { savedLevels: [{ id: "a", label: 5, price: 1, color: "#ffffff" }] }, /label is invalid/],
    ["zero price", { savedLevels: [{ id: "a", label: "x", price: 0, color: "#ffffff" }] }, /price must be between/],
    ["bad color", { savedLevels: [{ id: "a", label: "x", price: 1, color: "red" }] }, /#rrggbb/],
    ["short color", { savedLevels: [{ id: "a", label: "x", price: 1, color: "#fff" }] }, /#rrggbb/],
    ["bad createdAt", { savedLevels: [{ id: "a", label: "x", price: 1, color: "#ffffff", createdAt: -1 }] }, /createdAt/],
    ["risk not object", { risk: [] }, /risk must be an object/],
    ["negative balance", { risk: { balance: -1 } }, /risk.balance must be between/],
    ["non-finite riskPct", { risk: { riskPct: Number.POSITIVE_INFINITY } }, /risk.riskPct must be a finite number/],
    ["riskPct over 100", { risk: { riskPct: 100.1 } }, /risk.riskPct must be between/],
    ["zero leverage", { risk: { leverage: 0 } }, /risk.leverage must be between/],
    ["fractional digits", { risk: { digits: 1.5 } }, /risk.digits must be an integer/],
    ["digits over 8", { risk: { digits: 9 } }, /risk.digits must be between/],
    ["zero tickSize", { risk: { tickSize: 0 } }, /risk.tickSize must be between/],
    ["negative volumeStep", { risk: { volumeStep: -0.01 } }, /risk.volumeStep must be between/],
    ["string risk value", { risk: { stop: "100" } }, /risk.stop must be a finite number/],
  ];

  for (const [name, body, pattern] of bad) {
    it(`rejects ${name}`, () => {
      const res = applySettingsPatch(body, base(), T0);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(pattern);
    });
  }

  it("does not mutate the current settings when rejecting", () => {
    const cur = base();
    const snapshot = JSON.parse(JSON.stringify(cur)) as Settings;
    const res = applySettingsPatch(
      { chartTf: "H1", risk: { balance: 50_000, leverage: 0 } },
      cur,
      T0 + 999,
    );
    expect(res.ok).toBe(false);
    expect(cur).toEqual(snapshot);
  });
});

describe("loadSettings", () => {
  it("falls back to defaults on missing or corrupt data", () => {
    expect(loadSettings(null, T0)).toEqual(defaultSettings(T0));
    expect(loadSettings("", T0)).toEqual(defaultSettings(T0));
    expect(loadSettings("{not json", T0)).toEqual(defaultSettings(T0));
    expect(loadSettings("[]", T0)).toEqual(defaultSettings(T0));
    expect(loadSettings('{"risk":{"riskPct":999}}', T0)).toEqual(defaultSettings(T0));
  });

  it("loads and sanitizes valid persisted settings over defaults", () => {
    const raw = JSON.stringify({
      chartTf: "M15",
      mt5Offset: { basis: 22.5, spread: 1.5 },
      savedLevels: [{ id: "lvl-1", label: " PDH ", price: 49_900, color: "#FFAA00", createdAt: 42 }],
      risk: { balance: 5_000, riskPct: 2 },
      updatedAt: 111,
    });
    const loaded = loadSettings(raw, T0);
    expect(loaded).toEqual({
      mt5Offset: { basis: 22.5, spread: 1.5 },
      chartTf: "M15",
      savedLevels: [{ id: "lvl-1", label: "PDH", price: 49_900, color: "#ffaa00", createdAt: 42 }],
      risk: { ...DEFAULT_RISK, balance: 5_000, riskPct: 2 },
      updatedAt: 111, // persisted last-change stamp is preserved across restarts
    });
    expect(loadSettings(JSON.stringify({ chartTf: "H1", updatedAt: "bad" }), T0)).toMatchObject({
      chartTf: "H1",
      updatedAt: T0,
    });
  });
});
