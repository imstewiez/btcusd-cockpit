export interface SizingInput {
  balance: number;
  riskPct: number;
  entry: number;
  stop: number;
  takeProfit: number;
  tickSize: number;
  tickValue: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  digits: number;
  leverage: number;
}

export interface SizingResult {
  valid: boolean;
  reason?: string;
  warning?: string;
  side: "long" | "short" | null;
  riskBudget: number;
  stopDistance: number;
  stopDistancePct: number;
  ticks: number;
  lossPerLot: number;
  rawLots: number;
  lots: number;
  actualRisk: number;
  actualRiskPct: number;
  rewardDistance: number | null;
  rewardRiskRatio: number | null;
  notionalUsd: number | null;
  marginUsd: number | null;
}

function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toString();
  if (s.includes("e-")) {
    const [base, exp] = s.split("e-");
    const baseDecimals = base?.includes(".") ? (base.split(".")[1]?.length ?? 0) : 0;
    return baseDecimals + Number(exp);
  }
  return s.includes(".") ? (s.split(".")[1]?.length ?? 0) : 0;
}

/** Round DOWN to a volume step (never increases risk). */
export function roundDownToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return value;
  const decimals = Math.max(0, Math.min(12, decimalsOf(step)));
  const units = Math.floor(value / step + 1e-9);
  return Number((units * step).toFixed(decimals));
}

/**
 * Risk-based lot sizing for USD-quoted CFD/FX symbols using MT5-style specs:
 *   lossPerLot = (|entry - stop| / tickSize) * tickValue
 *   rawLots    = (balance * riskPct / 100) / lossPerLot
 * Lots are rounded DOWN to volumeStep, then clamped to [volumeMin, volumeMax].
 * If even the minimum lot risks more than the budget the result is invalid with
 * an explicit reason (never silently oversizes risk).
 */
export function calculatePositionSize(input: SizingInput): SizingResult {
  const {
    balance,
    riskPct,
    entry,
    stop,
    takeProfit,
    tickSize,
    tickValue,
    volumeMin,
    volumeMax,
    volumeStep,
    leverage,
  } = input;

  const stopDistance = Math.abs(entry - stop);
  const base: SizingResult = {
    valid: false,
    side: null,
    riskBudget: balance > 0 && riskPct > 0 ? (balance * riskPct) / 100 : 0,
    stopDistance,
    stopDistancePct: entry > 0 ? (stopDistance / entry) * 100 : 0,
    ticks: 0,
    lossPerLot: 0,
    rawLots: 0,
    lots: 0,
    actualRisk: 0,
    actualRiskPct: 0,
    rewardDistance: null,
    rewardRiskRatio: null,
    notionalUsd: null,
    marginUsd: null,
  };
  const invalid = (reason: string, extra: Partial<SizingResult> = {}): SizingResult => ({
    ...base,
    ...extra,
    valid: false,
    reason,
  });

  if (!Number.isFinite(balance) || balance <= 0) return invalid("Balance must be greater than 0.");
  if (!Number.isFinite(riskPct) || riskPct <= 0) return invalid("Risk % must be greater than 0.");
  if (riskPct > 100) return invalid("Risk % cannot exceed 100.");
  if (!Number.isFinite(entry) || entry <= 0) return invalid("Entry price must be greater than 0.");
  if (!Number.isFinite(stop) || stop <= 0) return invalid("Stop price must be greater than 0.");
  if (stopDistance < 1e-9) return invalid("Stop must differ from entry.");
  if (!Number.isFinite(takeProfit) || takeProfit < 0) return invalid("Take profit cannot be negative.");
  if (!Number.isFinite(tickSize) || tickSize <= 0 || !Number.isFinite(tickValue) || tickValue <= 0) {
    return invalid("Tick size and tick value must be greater than 0.");
  }
  if (
    !Number.isFinite(volumeStep) ||
    volumeStep <= 0 ||
    !Number.isFinite(volumeMin) ||
    volumeMin <= 0 ||
    !Number.isFinite(volumeMax) ||
    volumeMax <= 0
  ) {
    return invalid("Volume limits must be greater than 0.");
  }
  if (volumeMin > volumeMax) return invalid("Volume min cannot exceed volume max.");
  if (!Number.isFinite(leverage) || leverage <= 0) return invalid("Leverage must be greater than 0.");

  const riskBudget = (balance * riskPct) / 100;
  const ticks = stopDistance / tickSize;
  const lossPerLot = ticks * tickValue;
  const rawLots = riskBudget / lossPerLot;

  const side: "long" | "short" = stop < entry ? "long" : "short";
  const minRisk = volumeMin * lossPerLot;
  base.side = side;
  base.ticks = ticks;
  base.lossPerLot = lossPerLot;
  base.rawLots = rawLots;

  if (rawLots < volumeMin) {
    return invalid(
      `Size ${rawLots.toFixed(decimalsOf(volumeStep))} lots is below the ${volumeMin} minimum. ` +
        `Min lot risks $${minRisk.toFixed(2)} (${((minRisk / balance) * 100).toFixed(2)}% of balance). ` +
        "Tighten the stop or raise the risk budget.",
      { rewardDistance: null, rewardRiskRatio: null, notionalUsd: null, marginUsd: null },
    );
  }

  let lots = roundDownToStep(Math.min(rawLots, volumeMax), volumeStep);
  if (lots > volumeMax) lots = roundDownToStep(volumeMax, volumeStep);
  if (lots < volumeMin) {
    return invalid(
      `Rounded size is below the ${volumeMin} minimum lot; min lot risks $${minRisk.toFixed(2)}.`,
    );
  }

  const actualRisk = lots * lossPerLot;
  const pnlPerPriceUnitPerLot = tickValue / tickSize;

  let rewardDistance: number | null = null;
  let rewardRiskRatio: number | null = null;
  let warning: string | undefined;
  if (takeProfit > 0) {
    const rd = side === "long" ? takeProfit - entry : entry - takeProfit;
    if (rd > 0) {
      rewardDistance = rd;
      rewardRiskRatio = rd / stopDistance;
    } else {
      warning = "Take profit is not beyond entry on the profit side for this stop direction.";
    }
  }

  const notionalUsd = lots * pnlPerPriceUnitPerLot * entry;
  const marginUsd = notionalUsd / leverage;

  return {
    valid: true,
    reason: undefined,
    warning,
    side,
    riskBudget,
    stopDistance,
    stopDistancePct: (stopDistance / entry) * 100,
    ticks,
    lossPerLot,
    rawLots,
    lots,
    actualRisk,
    actualRiskPct: (actualRisk / balance) * 100,
    rewardDistance,
    rewardRiskRatio,
    notionalUsd,
    marginUsd,
  };
}
