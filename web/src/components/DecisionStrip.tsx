import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { REGIME_THRESHOLDS } from "../../../shared/thresholds";
import { calculatePositionSize } from "../../../shared/sizing";
import type { Mt5SidecarInfo, RegimeTag, RiskInputs, Settings } from "../../../shared/types";
import { patchSettings } from "../lib/api";
import { fmtNum, fmtPrice, fmtSigned, fmtUsd } from "../lib/format";

/* ------------------------------ Regime tags ----------------------------- */

function RegimeTagItem({ tag }: { tag: RegimeTag }) {
  const inputs = Object.entries(tag.inputs)
    .map(([k, v]) => `${k}=${v === null ? "n/a" : String(v)}`)
    .join(" · ");
  return (
    <li className={`regime-tag rt-${tag.tone}`}>
      <div className="rt-top">
        <span className="rt-label">{tag.label}</span>
        <span className={`rt-tone rt-tone-${tag.tone}`}>{tag.tone}</span>
      </div>
      <div className="rt-detail">{tag.detail}</div>
      <details className="rt-why">
        <summary>why this tag</summary>
        <div className="rt-rule">{tag.rule}</div>
        <div className="rt-inputs">{inputs}</div>
      </details>
    </li>
  );
}

function RegimeSection({ tags, serverTime }: { tags: RegimeTag[]; serverTime: number }) {
  return (
    <div className="regime-section">
      <div className="section-head">
        <h3 className="card-title">FACTUAL REGIME TAGS</h3>
        <span className="muted-small" title="Recomputed every second from fresh inputs only. No direction calls.">
          rules · evaluated {new Date(serverTime).toISOString().slice(11, 19)} UTC
        </span>
      </div>
      {tags.length === 0 ? (
        <div className="regime-empty">
          No threshold tags active right now. That means the factual conditions below were not met (or their inputs were
          warming/stale) — it is not a signal or a neutral call.
        </div>
      ) : (
        <ul className="regime-list">
          {tags.map((t) => (
            <RegimeTagItem key={t.key} tag={t} />
          ))}
        </ul>
      )}
      <details className="thresholds-details">
        <summary>Thresholds used (shared/thresholds.ts)</summary>
        <div className="threshold-grid">
          <span>OI Δ15m</span><span>±{REGIME_THRESHOLDS.oiChangePct15m}%</span>
          <span>Price Δ15m</span><span>±{REGIME_THRESHOLDS.priceChangePct15m}%</span>
          <span>Funding elevated</span><span>≥ +{REGIME_THRESHOLDS.fundingHighPct}%</span>
          <span>Funding negative</span><span>≤ {REGIME_THRESHOLDS.fundingNegativePct}%</span>
          <span>Perp basis</span><span>±{REGIME_THRESHOLDS.basisPct}%</span>
          <span>Taker skew 15m</span><span>±{REGIME_THRESHOLDS.flowSkewPct15m}%</span>
          <span>Liquidation spike 5m</span><span>≥ ${(REGIME_THRESHOLDS.liquidationSpikeUsd5m / 1_000_000).toFixed(0)}M observed</span>
          <span>Basis &gt; spread</span><span>|basis| &gt; manual MT5 spread</span>
        </div>
      </details>
      <p className="card-note">
        Tags are factual descriptions of raw data at fixed thresholds. They are not financial advice, not predictive, and
        not a recommendation to buy or sell. Stale inputs never produce tags.
      </p>
    </div>
  );
}

/* --------------------------- Risk calculator ---------------------------- */

const RISK_KEYS = [
  "balance",
  "riskPct",
  "entry",
  "stop",
  "takeProfit",
  "tickSize",
  "tickValue",
  "volumeMin",
  "volumeMax",
  "volumeStep",
  "digits",
  "leverage",
] as const;
type RiskKey = (typeof RISK_KEYS)[number];

const FIELD_LABEL: Record<RiskKey, string> = {
  balance: "Balance",
  riskPct: "Risk %",
  entry: "Entry",
  stop: "Stop loss",
  takeProfit: "Take profit (opt.)",
  tickSize: "Tick size",
  tickValue: "Tick value",
  volumeMin: "Volume min",
  volumeMax: "Volume max",
  volumeStep: "Volume step",
  digits: "Digits",
  leverage: "Leverage (1:x)",
};

const FIELD_STEP: Partial<Record<RiskKey, string>> = {
  riskPct: "0.05",
  digits: "1",
  leverage: "1",
};

function validateField(k: RiskKey, v: number): string | null {
  if (!Number.isFinite(v)) return `${FIELD_LABEL[k]} must be a number.`;
  switch (k) {
    case "balance":
      if (v < 0 || v > 1e12) return "Balance must be between 0 and 1e12.";
      return null;
    case "riskPct":
      if (v < 0 || v > 100) return "Risk % must be between 0 and 100.";
      return null;
    case "entry":
    case "stop":
    case "takeProfit":
      if (v < 0 || v > 1e12) return `${FIELD_LABEL[k]} must be between 0 and 1e12.`;
      return null;
    case "tickSize":
    case "tickValue":
    case "volumeMin":
    case "volumeMax":
    case "volumeStep":
      if (v <= 0 || v > 1e9) return `${FIELD_LABEL[k]} must be greater than 0.`;
      return null;
    case "digits":
      if (!Number.isInteger(v) || v < 0 || v > 8) return "Digits must be an integer between 0 and 8.";
      return null;
    case "leverage":
      if (v < 1 || v > 10_000) return "Leverage must be between 1 and 10,000.";
      return null;
  }
}

function toDraft(r: RiskInputs): Record<RiskKey, string> {
  const out = {} as Record<RiskKey, string>;
  for (const k of RISK_KEYS) out[k] = String(r[k]);
  return out;
}

function parsedFromDraft(d: Record<RiskKey, string>): Record<RiskKey, number> {
  const out = {} as Record<RiskKey, number>;
  for (const k of RISK_KEYS) {
    const raw = d[k].trim();
    const v = raw === "" ? NaN : Number(raw);
    out[k] = Number.isFinite(v) ? v : NaN;
  }
  return out;
}

function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toString();
  if (s.includes("e-")) {
    const [base, exp] = s.split("e-");
    const baseDec = base?.includes(".") ? (base.split(".")[1]?.length ?? 0) : 0;
    return baseDec + Number(exp);
  }
  return s.includes(".") ? (s.split(".")[1]?.length ?? 0) : 0;
}

interface RiskFieldProps {
  k: RiskKey;
  draft: Record<RiskKey, string>;
  disabled: boolean;
  onFocus: (k: RiskKey) => void;
  onBlur: (k: RiskKey, value: string) => void;
  onChange: (k: RiskKey, value: string) => void;
  right?: ReactNode;
  title?: string;
}

function RiskField({ k, draft, disabled, onFocus, onBlur, onChange, right, title }: RiskFieldProps) {
  const isPrice = k === "entry" || k === "stop" || k === "takeProfit" || k === "balance";
  return (
    <label className="risk-field" title={title}>
      <span className="rf-label">{FIELD_LABEL[k]}</span>
      <span className="rf-input-row">
        <input
          className="num-input"
          type="number"
          inputMode="decimal"
          step={FIELD_STEP[k] ?? (isPrice ? "0.01" : "any")}
          min={0}
          value={draft[k]}
          disabled={disabled}
          onFocus={() => onFocus(k)}
          onChange={(e) => onChange(k, e.target.value)}
          onBlur={(e) => onBlur(k, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          aria-label={FIELD_LABEL[k]}
        />
        {right}
      </span>
    </label>
  );
}

interface RiskSectionProps {
  settings: Settings;
  mt5: Mt5SidecarInfo;
  mt5Live: boolean;
  refPrice: number | null;
}

function RiskSection({ settings, mt5, mt5Live, refPrice }: RiskSectionProps) {
  const serverRisk = settings.risk;
  const [draft, setDraft] = useState<Record<RiskKey, string>>(() => toDraft(serverRisk));
  const [formErr, setFormErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const focusedRef = useRef<RiskKey | null>(null);
  const lastSyncedRef = useRef<number>(settings.updatedAt);

  // Sync server-authoritative values into fields that are not being edited.
  useEffect(() => {
    if (lastSyncedRef.current === settings.updatedAt) return;
    lastSyncedRef.current = settings.updatedAt;
    setDraft((prev) => {
      const next = { ...prev };
      for (const k of RISK_KEYS) {
        if (focusedRef.current === k) continue;
        next[k] = String(serverRisk[k]);
      }
      return next;
    });
  }, [settings.updatedAt, serverRisk]);

  const numbers = useMemo(() => parsedFromDraft(draft), [draft]);

  const commit = async (nextDraft: Record<RiskKey, string>, changed?: RiskKey) => {
    if (pending) return;
    let localErr: string | null = null;
    const parsed: Partial<Record<RiskKey, number>> = {};
    for (const k of RISK_KEYS) {
      const v = parsedFromDraft(nextDraft)[k];
      if (!Number.isFinite(v)) {
        if (k === changed) localErr = `${FIELD_LABEL[k]} must be a number.`;
        continue;
      }
      const err = validateField(k, v);
      if (err) {
        if (k === changed) localErr = err;
        continue;
      }
      parsed[k] = v;
    }
    if (localErr && changed) {
      setFormErr(localErr);
      setDraft((prev) => ({ ...prev, [changed]: String(serverRisk[changed]) }));
      return;
    }
    const nextRisk: RiskInputs = { ...serverRisk };
    for (const k of RISK_KEYS) {
      const v = parsed[k];
      if (v !== undefined) nextRisk[k] = v;
    }
    const changedAny = RISK_KEYS.some((k) => nextRisk[k] !== serverRisk[k]);
    if (!changedAny) {
      setFormErr(null);
      return;
    }
    setPending(true);
    const res = await patchSettings({ risk: nextRisk });
    setPending(false);
    if (!res.ok) {
      setFormErr(res.error);
      setDraft(toDraft(serverRisk));
      return;
    }
    setFormErr(null);
  };

  const onBlurField = (k: RiskKey, value: string) => {
    focusedRef.current = null;
    const next = { ...draft, [k]: value };
    setDraft(next);
    // An empty field on blur reverts to the persisted value instead of erroring.
    if (value.trim() === "") {
      setDraft({ ...next, [k]: String(serverRisk[k]) });
      setFormErr(null);
      return;
    }
    void commit(next, k);
  };

  const fillRef = (k: "entry" | "stop" | "takeProfit") => {
    if (refPrice === null) return;
    const val = Number(refPrice.toFixed(2)).toString();
    const next = { ...draft, [k]: val };
    focusedRef.current = null;
    setDraft(next);
    void commit(next, k);
  };

  const useMt5Specs = async () => {
    if (!mt5.available || pending) return;
    const next: Partial<RiskInputs> = {};
    if (mt5.account) {
      next.balance = mt5.account.balance;
      next.leverage = mt5.account.leverage;
    }
    if (mt5.symbol) {
      next.digits = mt5.symbol.digits;
      next.tickSize = mt5.symbol.tickSize;
      next.tickValue = mt5.symbol.tickValue;
      next.volumeMin = mt5.symbol.volumeMin;
      next.volumeMax = mt5.symbol.volumeMax;
      next.volumeStep = mt5.symbol.volumeStep;
    }
    if (Object.keys(next).length === 0) return;
    setPending(true);
    const res = await patchSettings({ risk: { ...serverRisk, ...next } });
    setPending(false);
    if (!res.ok) {
      setFormErr(res.error);
      return;
    }
    setFormErr(null);
  };

  /* ------------------------- live sizing result ------------------------ */

  const hasEntryStop = numbers.entry > 0 && numbers.stop > 0;
  const sizing = useMemo(
    () =>
      calculatePositionSize({
        balance: numbers.balance,
        riskPct: numbers.riskPct,
        entry: numbers.entry,
        stop: numbers.stop,
        takeProfit: Number.isFinite(numbers.takeProfit) ? numbers.takeProfit : 0,
        tickSize: numbers.tickSize,
        tickValue: numbers.tickValue,
        volumeMin: numbers.volumeMin,
        volumeMax: numbers.volumeMax,
        volumeStep: numbers.volumeStep,
        digits: numbers.digits,
        leverage: numbers.leverage,
      }),
    [numbers],
  );

  const step = Number.isFinite(numbers.volumeStep) && numbers.volumeStep > 0 ? numbers.volumeStep : serverRisk.volumeStep;
  const lotsDecimals = stepDecimals(step);
  const clampedByMax = sizing.valid && sizing.rawLots > (Number.isFinite(numbers.volumeMax) ? numbers.volumeMax : 0);

  return (
    <div className="risk-section">
      <div className="section-head">
        <h3 className="card-title">MT5 RISK CALCULATOR</h3>
        <span className={`src-tag ${mt5Live ? "" : "src-tag-stale"}`} title={mt5.detail}>
          {mt5Live ? "MT5 READ-ONLY ONLINE" : "MT5 OFFLINE · MANUAL SPECS"}
        </span>
      </div>

      <div className="mt5-box">
        {mt5Live && mt5.account ? (
          <>
            <div className="mt5-line">
              <strong>{mt5.account.server}</strong> · login {mt5.account.login} · {mt5.account.marginMode ?? "MT5"} ·{" "}
              {mt5.account.currency} {fmtNum(mt5.account.balance, 2)} balance · {fmtNum(mt5.account.equity, 2)} equity · 1:{mt5.account.leverage}
            </div>
            <div className="mt5-line">
              {mt5.symbol ? (
                <>
                  {mt5.symbol.name}
                  {mt5.symbol.description ? ` (${mt5.symbol.description})` : ""}: tick {mt5.symbol.tickSize} / value {mt5.symbol.tickValue} · vol {mt5.symbol.volumeMin}–{mt5.symbol.volumeMax} step {mt5.symbol.volumeStep} · digits {mt5.symbol.digits}
                </>
              ) : (
                "symbol info unavailable"
              )}
              {mt5.tick ? <> · tick bid {fmtPrice(mt5.tick.bid)} / ask {fmtPrice(mt5.tick.ask)} (spread {fmtPrice(mt5.tick.spread)})</> : null}
              {typeof mt5.positionsCount === "number" ? <> · open positions {mt5.positionsCount}</> : null}
            </div>
            <div className="mt5-actions">
              <button className="btn btn-small" disabled={pending} onClick={() => void useMt5Specs()}>
                Use MT5 balance + symbol specs
              </button>
              <span className="muted-small">read-only: this app never places or modifies orders</span>
            </div>
          </>
        ) : (
          <div className="mt5-offline" title={mt5.detail}>
            <strong>MT5 OFFLINE</strong> — manual contract specs active. {mt5.detail ?? "Optional read-only sidecar not connected."}
          </div>
        )}
      </div>

      <div className="risk-form">
        <div className="risk-grid">
          <RiskField
            k="balance"
            draft={draft}
            disabled={pending}
            onFocus={(k) => (focusedRef.current = k)}
            onBlur={onBlurField}
            onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
          />
          <RiskField
            k="riskPct"
            draft={draft}
            disabled={pending}
            onFocus={(k) => (focusedRef.current = k)}
            onBlur={onBlurField}
            onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
            title="Percent of account balance risked if the stop loss is hit."
          />
          <RiskField
            k="entry"
            draft={draft}
            disabled={pending}
            onFocus={(k) => (focusedRef.current = k)}
            onBlur={onBlurField}
            onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
            title="Planned MT5 entry price."
            right={
              <button
                className="btn-mini"
                type="button"
                disabled={pending || refPrice === null}
                title={refPrice !== null ? `Fill with current MT5-equivalent reference ${fmtPrice(refPrice)}` : "No fresh reference price"}
                onClick={(e) => {
                  e.preventDefault();
                  fillRef("entry");
                }}
              >
                ref
              </button>
            }
          />
          <RiskField
            k="stop"
            draft={draft}
            disabled={pending}
            onFocus={(k) => (focusedRef.current = k)}
            onBlur={onBlurField}
            onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
            title="Stop-loss price. Below entry = long; above entry = short."
            right={
              <button
                className="btn-mini"
                type="button"
                disabled={pending || refPrice === null}
                title="Fill with current MT5-equivalent reference"
                onClick={(e) => {
                  e.preventDefault();
                  fillRef("stop");
                }}
              >
                ref
              </button>
            }
          />
          <RiskField
            k="takeProfit"
            draft={draft}
            disabled={pending}
            onFocus={(k) => (focusedRef.current = k)}
            onBlur={onBlurField}
            onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
            title="Optional take-profit price (0 = not set)."
            right={
              <button
                className="btn-mini"
                type="button"
                disabled={pending || refPrice === null}
                title="Fill with current MT5-equivalent reference"
                onClick={(e) => {
                  e.preventDefault();
                  fillRef("takeProfit");
                }}
              >
                ref
              </button>
            }
          />
          <div className="ref-box" title="Current reference shown in the top bar, in MT5-equivalent terms (spot + manual basis offset).">
            <span className="rf-label">MT5-equiv ref</span>
            <span className="ref-value">{refPrice !== null ? fmtPrice(refPrice) : "—"}</span>
          </div>
        </div>

        <details className="specs-details">
          <summary>
            Contract specs <span className="muted-small">(persisted · {serverRisk.volumeMin}–{serverRisk.volumeMax}, step {serverRisk.volumeStep}, tick {serverRisk.tickSize}/{serverRisk.tickValue})</span>
          </summary>
          <div className="specs-grid">
            {(["tickSize", "tickValue", "volumeMin", "volumeMax", "volumeStep", "digits", "leverage"] as const).map((k) => (
              <RiskField
                key={k}
                k={k}
                draft={draft}
                disabled={pending}
                onFocus={(kk) => (focusedRef.current = kk)}
                onBlur={onBlurField}
                onChange={(kk, v) => setDraft((p) => ({ ...p, [kk]: v }))}
                title={
                  k === "tickSize" || k === "tickValue"
                    ? "Loss per lot = (stop distance / tick size) × tick value. Set these to your MT5 BTCUSD symbol specs."
                    : undefined
                }
              />
            ))}
          </div>
        </details>
      </div>

      <div className="risk-result" aria-live="polite">
        {!hasEntryStop ? (
          <div className="risk-hint">
            Enter an entry and stop-loss price (MT5 prices) to calculate lot size. {mt5Live ? "" : "Manual specs are used while MT5 is offline."}
          </div>
        ) : !sizing.valid ? (
          <div className="risk-invalid" role="alert">
            <div className="ri-title">NO VALID SIZE</div>
            <div className="ri-reason">{sizing.reason}</div>
          </div>
        ) : (
          <>
            <div className="risk-main-row">
              <div className={`risk-lots ${sizing.side === "long" ? "tone-up" : "tone-down"}`}>
                <div className="k">Position size · {sizing.side?.toUpperCase()}</div>
                <div className="lots-big">
                  {sizing.lots.toFixed(lotsDecimals)} <span className="unit">lots</span>
                </div>
              </div>
              <div className="risk-budget">
                <div className="k">Actual risk at stop</div>
                <div className="rb-value">
                  {fmtUsd(sizing.actualRisk, 2)} <span className="muted">({sizing.actualRiskPct.toFixed(2)}%)</span>
                </div>
                <div className="muted-small">
                  budget {fmtUsd(sizing.riskBudget, 2)} · raw {sizing.rawLots.toFixed(4)} lots → rounded DOWN to {sizing.lots.toFixed(lotsDecimals)}
                </div>
              </div>
            </div>
            <div className="risk-stats">
              <div><span className="k">Stop distance</span><span className="v">{fmtPrice(sizing.stopDistance)} ({sizing.stopDistancePct.toFixed(2)}%)</span></div>
              <div><span className="k">Ticks to stop</span><span className="v">{fmtNum(sizing.ticks, 1)}</span></div>
              <div><span className="k">Loss per lot</span><span className="v">{fmtUsd(sizing.lossPerLot, 2)}</span></div>
              {sizing.rewardRiskRatio !== null ? (
                <div><span className="k">Reward : risk</span><span className="v">{sizing.rewardRiskRatio.toFixed(2)} : 1 ({fmtPrice(sizing.rewardDistance ?? 0)})</span></div>
              ) : (
                <div><span className="k">Reward : risk</span><span className="v muted">set a TP beyond entry</span></div>
              )}
              <div><span className="k">Notional</span><span className="v">{fmtUsd(sizing.notionalUsd ?? 0, 0)}</span></div>
              <div><span className="k">Margin @ 1:{fmtNum(numbers.leverage, 0)}</span><span className="v">{fmtUsd(sizing.marginUsd ?? 0, 2)}</span></div>
            </div>
            {clampedByMax && (
              <div className="risk-warn">Raw size {sizing.rawLots.toFixed(4)} exceeds volume max; clamped to {sizing.lots.toFixed(lotsDecimals)} lots.</div>
            )}
            {sizing.warning && <div className="risk-warn">{sizing.warning}</div>}
          </>
        )}
      </div>
      {(formErr || pending) && (
        <div className={`form-status ${formErr ? "form-err" : ""}`} role={formErr ? "alert" : "status"}>
          {formErr ? `Settings error: ${formErr}` : "Saving…"}
        </div>
      )}
      <p className="card-note">
        Sizing math: risk budget = balance × risk %; loss per lot = (stop distance ÷ tick size) × tick value; lots = budget ÷
        loss per lot, rounded DOWN to the volume step, clamped to min/max. If the min lot risks more than the budget, no size
        is returned. Inputs and specs are saved locally on the hub. Informational only — verify in MT5 before trading.
      </p>
    </div>
  );
}

/* ------------------------------ Container ------------------------------- */

interface DecisionStripProps {
  serverTime: number;
  settings: Settings;
  tags: RegimeTag[];
  mt5: Mt5SidecarInfo;
  mt5Live: boolean;
  mt5RefPrice: number | null;
}

export function DecisionStrip({ serverTime, settings, tags, mt5, mt5Live, mt5RefPrice }: DecisionStripProps) {
  return (
    <aside className="right-col" aria-label="Decision context and risk calculator">
      <section className="panel decision-panel">
        <RegimeSection tags={tags} serverTime={serverTime} />
        <div className="panel-divider" />
        <RiskSection settings={settings} mt5={mt5} mt5Live={mt5Live} refPrice={mt5RefPrice} />
      </section>
    </aside>
  );
}
