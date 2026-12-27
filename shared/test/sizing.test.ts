import { describe, expect, it } from "vitest";
import { calculatePositionSize, roundDownToStep } from "../sizing";
import type { SizingInput } from "../sizing";

const BASE: SizingInput = {
  balance: 10_000,
  riskPct: 1,
  entry: 50_000,
  stop: 49_000,
  takeProfit: 52_000,
  tickSize: 0.01,
  tickValue: 0.01,
  volumeMin: 0.01,
  volumeMax: 100,
  volumeStep: 0.01,
  digits: 2,
  leverage: 100,
};

describe("roundDownToStep", () => {
  it("always rounds down to the step", () => {
    expect(roundDownToStep(0.129, 0.01)).toBe(0.12);
    expect(roundDownToStep(0.1234, 0.001)).toBe(0.123);
    expect(roundDownToStep(2.58, 0.01)).toBe(2.58);
    expect(roundDownToStep(0.03, 0.01)).toBe(0.03); // float 0.029999… must not drop a step
    expect(roundDownToStep(1.999999999, 0.01)).toBe(1.99);
  });

  it("handles non-positive or non-finite inputs", () => {
    expect(roundDownToStep(0, 0.01)).toBe(0);
    expect(roundDownToStep(-5, 0.01)).toBe(0);
    expect(roundDownToStep(Number.NaN, 0.01)).toBe(0);
    expect(roundDownToStep(3.14159, 0.001)).toBe(3.141);
    expect(roundDownToStep(3.14159, 0)).toBe(3.14159);
  });
});

describe("calculatePositionSize — valid cases", () => {
  it("sizes a long from risk budget and stop distance", () => {
    const r = calculatePositionSize(BASE);
    expect(r.valid).toBe(true);
    expect(r.side).toBe("long");
    expect(r.riskBudget).toBe(100);
    expect(r.stopDistance).toBe(1000);
    expect(r.stopDistancePct).toBe(2);
    expect(r.ticks).toBe(100_000);
    expect(r.lossPerLot).toBe(1000);
    expect(r.rawLots).toBe(0.1);
    expect(r.lots).toBe(0.1);
    expect(r.actualRisk).toBeCloseTo(100, 9);
    expect(r.actualRiskPct).toBeCloseTo(1, 9);
    expect(r.rewardDistance).toBe(2000);
    expect(r.rewardRiskRatio).toBeCloseTo(2, 9);
    expect(r.notionalUsd).toBeCloseTo(5000, 9);
    expect(r.marginUsd).toBeCloseTo(50, 9);
    expect(r.warning).toBeUndefined();
  });

  it("sizes a short when stop is above entry", () => {
    const r = calculatePositionSize({ ...BASE, stop: 51_000, takeProfit: 48_000 });
    expect(r.valid).toBe(true);
    expect(r.side).toBe("short");
    expect(r.lots).toBe(0.1);
    expect(r.rewardDistance).toBe(2000);
    expect(r.rewardRiskRatio).toBeCloseTo(2, 9);
    expect(r.notionalUsd).toBeCloseTo(5000, 9);
  });

  it("rounds lots DOWN so actual risk never exceeds the budget", () => {
    const r = calculatePositionSize({ ...BASE, riskPct: 1.29 });
    expect(r.valid).toBe(true);
    expect(r.riskBudget).toBe(129);
    expect(r.rawLots).toBeCloseTo(0.129, 12);
    expect(r.lots).toBe(0.12);
    expect(r.actualRisk).toBeCloseTo(120, 9);
    expect(r.actualRiskPct).toBeCloseTo(1.2, 9);
    expect(r.actualRisk).toBeLessThanOrEqual(r.riskBudget);
  });

  it("clamps to volumeMax with a normalised step", () => {
    const r = calculatePositionSize({ ...BASE, balance: 10_000_000, stop: 49_900, volumeMax: 5 });
    expect(r.valid).toBe(true);
    expect(r.rawLots).toBe(1000);
    expect(r.lots).toBe(5);
    expect(r.actualRisk).toBe(500);
  });

  it("omits reward fields when take profit is 0 and warns when TP is on the wrong side", () => {
    const noTp = calculatePositionSize({ ...BASE, takeProfit: 0 });
    expect(noTp.valid).toBe(true);
    expect(noTp.rewardDistance).toBeNull();
    expect(noTp.rewardRiskRatio).toBeNull();
    expect(noTp.warning).toBeUndefined();

    const wrongSide = calculatePositionSize({ ...BASE, takeProfit: 49_500 });
    expect(wrongSide.valid).toBe(true);
    expect(wrongSide.rewardDistance).toBeNull();
    expect(wrongSide.rewardRiskRatio).toBeNull();
    expect(wrongSide.warning).toMatch(/Take profit is not beyond entry/);
  });

  it("supports fractional crypto-style volume steps", () => {
    const r = calculatePositionSize({
      ...BASE,
      balance: 5000,
      riskPct: 2,
      entry: 60_000,
      stop: 59_400,
      takeProfit: 61_200,
      tickSize: 0.01,
      tickValue: 0.01,
      volumeMin: 0.001,
      volumeMax: 10,
      volumeStep: 0.001,
      leverage: 10,
    });
    // budget 100; distance 600 -> 60,000 ticks -> $600 loss per lot -> raw 0.16666… lots -> 0.166
    expect(r.valid).toBe(true);
    expect(r.rawLots).toBeCloseTo(0.1666667, 6);
    expect(r.lots).toBe(0.166);
    expect(r.actualRisk).toBeCloseTo(99.6, 9);
    expect(r.notionalUsd).toBeCloseTo(0.166 * 60_000, 9);
    expect(r.marginUsd).toBeCloseTo((0.166 * 60_000) / 10, 9);
  });
});

describe("calculatePositionSize — invalid cases", () => {
  it("refuses when even the minimum lot exceeds the risk budget", () => {
    const r = calculatePositionSize({ ...BASE, balance: 100, riskPct: 1 });
    expect(r.valid).toBe(false);
    expect(r.side).toBe("long");
    expect(r.riskBudget).toBe(1);
    expect(r.rawLots).toBeCloseTo(0.001, 12);
    expect(r.reason).toContain("below the 0.01 minimum");
    expect(r.reason).toContain("$10.00");
    expect(r.reason).toContain("10.00% of balance");
    expect(r.lots).toBe(0);
  });

  it("validates inputs explicitly", () => {
    expect(calculatePositionSize({ ...BASE, stop: 50_000 }).reason).toMatch(/differ/);
    expect(calculatePositionSize({ ...BASE, stop: 0 }).reason).toMatch(/Stop price/);
    expect(calculatePositionSize({ ...BASE, entry: 0 }).reason).toMatch(/Entry price/);
    expect(calculatePositionSize({ ...BASE, balance: 0 }).reason).toMatch(/Balance/);
    expect(calculatePositionSize({ ...BASE, riskPct: 0 }).reason).toMatch(/Risk %/);
    expect(calculatePositionSize({ ...BASE, riskPct: 101 }).reason).toMatch(/cannot exceed 100/);
    expect(calculatePositionSize({ ...BASE, takeProfit: -1 }).reason).toMatch(/cannot be negative/);
    expect(calculatePositionSize({ ...BASE, tickSize: 0 }).reason).toMatch(/Tick size/);
    expect(calculatePositionSize({ ...BASE, tickValue: 0 }).reason).toMatch(/Tick size/);
    expect(calculatePositionSize({ ...BASE, volumeMin: 2, volumeMax: 1 }).reason).toMatch(/Volume min cannot exceed volume max/);
    expect(calculatePositionSize({ ...BASE, volumeStep: 0 }).reason).toMatch(/Volume limits/);
    expect(calculatePositionSize({ ...BASE, leverage: 0 }).reason).toMatch(/Leverage/);
    expect(calculatePositionSize({ ...BASE, balance: Number.NaN }).reason).toMatch(/Balance/);
    expect(calculatePositionSize({ ...BASE, tickSize: Number.POSITIVE_INFINITY }).reason).toMatch(/Tick size/);
    expect(calculatePositionSize({ ...BASE, volumeStep: Number.POSITIVE_INFINITY }).reason).toMatch(/Volume limits/);
    expect(calculatePositionSize({ ...BASE, volumeMax: Number.POSITIVE_INFINITY }).reason).toMatch(/Volume limits/);
  });
});
