import { TIMEFRAMES } from "../../../shared/timeframes";
import type { Mt5Offset, RiskInputs, SavedLevel, Settings, Timeframe } from "../../../shared/types";

export const DEFAULT_RISK: RiskInputs = {
  balance: 10_000,
  riskPct: 1,
  entry: 0,
  stop: 0,
  takeProfit: 0,
  tickSize: 0.01,
  tickValue: 0.01,
  volumeMin: 0.01,
  volumeMax: 100,
  volumeStep: 0.01,
  digits: 2,
  leverage: 100,
};

export function defaultSettings(nowMs: number): Settings {
  return {
    mt5Offset: { basis: 0, spread: 0 },
    chartTf: "M5",
    savedLevels: [],
    risk: { ...DEFAULT_RISK },
    updatedAt: nowMs,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteInRange(v: unknown, min: number, max: number, label: string, integer = false): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${label} must be a finite number.`);
  if (integer && !Number.isInteger(v)) throw new Error(`${label} must be an integer.`);
  if (v < min || v > max) throw new Error(`${label} must be between ${min} and ${max}.`);
  return v;
}

const MAX_SAVED_LEVELS = 60;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function sanitizeLevels(v: unknown): SavedLevel[] {
  if (!Array.isArray(v)) throw new Error("savedLevels must be an array.");
  if (v.length > MAX_SAVED_LEVELS) throw new Error(`savedLevels supports at most ${MAX_SAVED_LEVELS} entries.`);
  const out: SavedLevel[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (!isRecord(item)) throw new Error("Each saved level must be an object.");
    if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 64) throw new Error("Saved level id is invalid.");
    if (seen.has(item.id)) throw new Error("Saved level ids must be unique.");
    seen.add(item.id);
    if (typeof item.label !== "string" || item.label.length > 60) throw new Error("Saved level label is invalid.");
    const label = item.label.trim() || "Level";
    const price = finiteInRange(item.price, 0.00000001, 1e12, "Saved level price");
    if (typeof item.color !== "string" || !COLOR_RE.test(item.color)) throw new Error("Saved level color must be #rrggbb.");
    const createdAt = finiteInRange(item.createdAt ?? 0, 0, 1e15, "Saved level createdAt");
    out.push({ id: item.id, label, price, color: item.color.toLowerCase(), createdAt });
  }
  return out;
}

function sanitizeOffset(v: unknown, current: Mt5Offset): Mt5Offset {
  if (!isRecord(v)) throw new Error("mt5Offset must be an object.");
  const basis = v.basis === undefined ? current.basis : finiteInRange(v.basis, -100_000, 100_000, "MT5 basis offset");
  const spread = v.spread === undefined ? current.spread : finiteInRange(v.spread, 0, 100_000, "MT5 spread");
  return { basis, spread };
}

function sanitizeRisk(v: unknown, current: RiskInputs): RiskInputs {
  if (!isRecord(v)) throw new Error("risk must be an object.");
  const pick = (key: keyof RiskInputs, min: number, max: number, integer = false): number => {
    const raw = v[key];
    if (raw === undefined) return current[key];
    return finiteInRange(raw, min, max, `risk.${key}`, integer);
  };
  const next: RiskInputs = {
    balance: pick("balance", 0, 1e12),
    riskPct: pick("riskPct", 0, 100),
    entry: pick("entry", 0, 1e12),
    stop: pick("stop", 0, 1e12),
    takeProfit: pick("takeProfit", 0, 1e12),
    tickSize: pick("tickSize", 1e-9, 1e9),
    tickValue: pick("tickValue", 1e-9, 1e9),
    volumeMin: pick("volumeMin", 1e-9, 1e9),
    volumeMax: pick("volumeMax", 1e-9, 1e9),
    volumeStep: pick("volumeStep", 1e-9, 1e9),
    digits: pick("digits", 0, 8, true),
    leverage: pick("leverage", 1, 10_000),
  };
  return next;
}

export type SettingsPatchResult = { ok: true; value: Settings } | { ok: false; error: string };

/**
 * Validate and merge a partial settings update. Rejects invalid input with an
 * explicit error; never persists partially-valid data.
 */
export function applySettingsPatch(body: unknown, current: Settings, nowMs: number): SettingsPatchResult {
  if (!isRecord(body)) return { ok: false, error: "Request body must be a JSON object." };
  try {
    let mt5Offset = current.mt5Offset;
    let chartTf: Timeframe = current.chartTf;
    let savedLevels = current.savedLevels;
    let risk = current.risk;

    if (body.mt5Offset !== undefined) mt5Offset = sanitizeOffset(body.mt5Offset, current.mt5Offset);
    if (body.chartTf !== undefined) {
      if (typeof body.chartTf !== "string" || !TIMEFRAMES.includes(body.chartTf as Timeframe)) {
        throw new Error(`chartTf must be one of ${TIMEFRAMES.join(", ")}.`);
      }
      chartTf = body.chartTf as Timeframe;
    }
    if (body.savedLevels !== undefined) savedLevels = sanitizeLevels(body.savedLevels);
    if (body.risk !== undefined) risk = sanitizeRisk(body.risk, current.risk);

    const next: Settings = {
      mt5Offset,
      chartTf,
      savedLevels,
      risk,
      updatedAt: nowMs,
    };
    return { ok: true, value: next };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Validate a settings record loaded from SQLite; fall back to defaults on corruption. */
export function loadSettings(raw: string | null, nowMs: number): Settings {
  if (!raw) return defaultSettings(nowMs);
  try {
    const parsed: unknown = JSON.parse(raw);
    const base = defaultSettings(nowMs);
    const res = applySettingsPatch(parsed, base, nowMs);
    if (!res.ok) return base;
    // updatedAt records when the operator last changed settings, not when the
    // process restarted. Preserve the persisted stamp when valid.
    const storedAt = (parsed as Record<string, unknown>).updatedAt;
    const updatedAt =
      typeof storedAt === "number" && Number.isFinite(storedAt) && storedAt >= 0 && storedAt <= 1e15
        ? storedAt
        : nowMs;
    return { ...res.value, updatedAt };
  } catch {
    return defaultSettings(nowMs);
  }
}
