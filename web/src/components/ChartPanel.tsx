import { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  TickMarkType,
  createChart,
} from "lightweight-charts";
import type {
  IChartApi,
  IPriceLine,
  ISeriesApi,
  LineData,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import { TF_LABEL, TIMEFRAMES } from "../../../shared/timeframes";
import type { Candle, DashboardState, SavedLevel, Timeframe } from "../../../shared/types";
import { patchSettings } from "../lib/api";
import { sourceLive } from "../lib/fresh";
import { fmtPrice, fmtSigned, fmtUtcTime } from "../lib/format";

interface ChartPanelProps {
  state: DashboardState;
  candles: Record<Timeframe, Candle[]>;
  vwap: Record<Timeframe, (number | null)[]>;
  dataVersion: number;
}

interface ChartRefs {
  chart: IChartApi;
  candleSeries: ISeriesApi<"Candlestick">;
  vwapSeries: ISeriesApi<"Line">;
  priceLines: IPriceLine[];
}

const LEVEL_COLORS = ["#f0b90b", "#4da3ff", "#c084fc", "#ff8a5c", "#2dd4bf", "#16c784", "#f6465d"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function tickFormatter(time: Time, type: TickMarkType): string {
  const iso = new Date((time as number) * 1000).toISOString();
  switch (type) {
    case TickMarkType.Year:
      return iso.slice(0, 4);
    case TickMarkType.Month:
      return MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
    case TickMarkType.DayOfMonth:
      return `${iso.slice(8, 10)} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""}`;
    case TickMarkType.Time:
      return iso.slice(11, 16);
    case TickMarkType.TimeWithSeconds:
      return iso.slice(11, 19);
    default:
      return iso.slice(11, 16);
  }
}

function crosshairTime(time: Time): string {
  return `${fmtUtcTime((time as number) * 1000, false)}`;
}

function lastDefined(arr: (number | null)[]): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) return v;
  }
  return null;
}

function toLineData(candles: Candle[], vwap: (number | null)[], offset: number): LineData[] {
  const out: LineData[] = [];
  for (let i = 0; i < candles.length; i++) {
    const v = vwap[i];
    const c = candles[i];
    if (v === null || v === undefined || !Number.isFinite(v) || !c) continue;
    out.push({ time: c.time as UTCTimestamp, value: v + offset });
  }
  return out;
}

function makeLevelId(): string {
  return `lvl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function ChartPanel({ state, candles, vwap, dataVersion }: ChartPanelProps) {
  const tf = state.settings.chartTf;
  const offset = state.settings.mt5Offset.basis;
  const spotLive = sourceLive(state, "coinbase_spot");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const refs = useRef<ChartRefs | null>(null);
  const loadedRef = useRef<{ tf: Timeframe | null; version: number }>({ tf: null, version: -1 });
  const latestRef = useRef({ candles, vwap });
  latestRef.current = { candles, vwap };
  const [chartErr, setChartErr] = useState<string | null>(null);

  const [tfPending, setTfPending] = useState<string | null>(null);
  const [tfErr, setTfErr] = useState<string | null>(null);

  // Saved-level form state
  const [lvlLabel, setLvlLabel] = useState("");
  const [lvlPrice, setLvlPrice] = useState("");
  const [lvlColor, setLvlColor] = useState(LEVEL_COLORS[0] as string);
  const [lvlErr, setLvlErr] = useState<string | null>(null);
  const [lvlPending, setLvlPending] = useState(false);

  /* ----------------------- create chart once ----------------------- */

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let chart: IChartApi;
    try {
      chart = createChart(el, {
        autoSize: true,
        layout: {
          background: { type: ColorType.Solid, color: "#0b1017" },
          textColor: "#8b9ab0",
          fontSize: 11,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        },
        grid: {
          vertLines: { color: "rgba(38, 52, 72, 0.45)" },
          horzLines: { color: "rgba(38, 52, 72, 0.45)" },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: "#455a75", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#243246" },
          horzLine: { color: "#455a75", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#243246" },
        },
        rightPriceScale: {
          borderColor: "#1d2a3a",
          scaleMargins: { top: 0.07, bottom: 0.07 },
        },
        timeScale: {
          borderColor: "#1d2a3a",
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 3,
          barSpacing: 7,
          minBarSpacing: 1.5,
          fixLeftEdge: false,
          lockVisibleTimeRangeOnResize: true,
        },
        localization: {
          timeFormatter: crosshairTime,
          locale: "en-US",
        },
      });
    } catch (err) {
      setChartErr(err instanceof Error ? err.message : "Chart failed to initialise");
      return;
    }

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#16c784",
      downColor: "#f6465d",
      wickUpColor: "#16c784",
      wickDownColor: "#f6465d",
      borderVisible: false,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      priceLineColor: "#8b9ab0",
      priceLineStyle: LineStyle.Dotted,
      lastValueVisible: true,
    });
    const vwapSeries = chart.addLineSeries({
      color: "#f0b90b",
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });
    chart.applyOptions({
      timeScale: {
        tickMarkFormatter: tickFormatter,
      },
    });
    refs.current = { chart, candleSeries, vwapSeries, priceLines: [] };
    setChartErr(null);

    return () => {
      refs.current = null;
      loadedRef.current = { tf: null, version: -1 };
      try {
        chart.remove();
      } catch {
        // ignore
      }
    };
  }, []);

  /* -------------------- full reload on tf/version/offset ------------ */

  useEffect(() => {
    const r = refs.current;
    if (!r) return;
    const { candles: cMap, vwap: vMap } = latestRef.current;
    const rows = cMap[tf] ?? [];
    const vw = vMap[tf] ?? [];
    try {
      r.candleSeries.setData(
        rows.map((c) => ({
          time: c.time as UTCTimestamp,
          open: c.open + offset,
          high: c.high + offset,
          low: c.low + offset,
          close: c.close + offset,
        })),
      );
      r.vwapSeries.setData(toLineData(rows, vw, offset));
      const prev = loadedRef.current;
      r.chart.applyOptions({
        timeScale: { timeVisible: tf !== "D1", secondsVisible: false },
      });
      if (prev.tf !== tf || prev.version !== dataVersion) {
        r.chart.timeScale().fitContent();
      }
      loadedRef.current = { tf, version: dataVersion };
    } catch {
      // chart disposed mid-update
    }
  }, [tf, dataVersion, offset]);

  /* -------------------- incremental update of last bar ------------- */

  useEffect(() => {
    const r = refs.current;
    if (!r) return;
    if (loadedRef.current.tf !== tf) return;
    const rows = candles[tf] ?? [];
    const last = rows[rows.length - 1];
    if (!last) return;
    try {
      r.candleSeries.update({
        time: last.time as UTCTimestamp,
        open: last.open + offset,
        high: last.high + offset,
        low: last.low + offset,
        close: last.close + offset,
      });
      const vw = vwap[tf] ?? [];
      const idx = rows.length - 1;
      const v = vw[idx];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        r.vwapSeries.update({ time: last.time as UTCTimestamp, value: v + offset });
      }
    } catch {
      // ignore incremental update errors
    }
  }, [candles, vwap, tf, offset]);

  /* ----------------------------- price lines ----------------------- */

  const levelLines = useMemo(() => {
    const lv = state.levels;
    const lines: { price: number; color: string; title: string; style: LineStyle; width: 1 | 2; axis: boolean }[] = [];
    const add = (p: number | null, off: number, color: string, title: string, style: LineStyle, axis = false) => {
      if (p === null || !Number.isFinite(p)) return;
      lines.push({ price: p + off, color, title, style, width: 1, axis });
    };
    add(lv.sessionHigh, offset, "#16c784", "S.High", LineStyle.Solid);
    add(lv.sessionLow, offset, "#16c784", "S.Low", LineStyle.Solid);
    add(lv.previousDayHigh, offset, "#4da3ff", "PDH", LineStyle.Dashed);
    add(lv.previousDayLow, offset, "#4da3ff", "PDL", LineStyle.Dashed);
    add(lastDefined(vwap[tf] ?? []), offset, "#f0b90b", "VWAP", LineStyle.Dotted, true);
    for (const l of state.settings.savedLevels) {
      const title = l.label.length > 16 ? `${l.label.slice(0, 15)}…` : l.label || "Level";
      lines.push({ price: l.price, color: l.color, title, style: LineStyle.LargeDashed, width: 1, axis: false });
    }
    return lines;
  }, [state.levels, state.settings.savedLevels, vwap, tf, offset]);

  const levelLinesKey = useMemo(
    () => levelLines.map((l) => `${l.price.toFixed(4)}|${l.color}|${l.title}|${l.style}`).join(";"),
    [levelLines],
  );

  useEffect(() => {
    const r = refs.current;
    if (!r) return;
    for (const pl of r.priceLines) {
      try {
        r.candleSeries.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    r.priceLines = [];
    for (const spec of levelLines) {
      try {
        r.priceLines.push(
          r.candleSeries.createPriceLine({
            price: spec.price,
            color: spec.color,
            lineWidth: spec.width,
            lineStyle: spec.style,
            axisLabelVisible: spec.axis,
            title: spec.title,
          }),
        );
      } catch {
        // ignore
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelLinesKey]);

  /* ------------------------------ handlers -------------------------- */

  const switchTf = async (next: Timeframe) => {
    if (next === tf || tfPending) return;
    setTfPending(next);
    setTfErr(null);
    const res = await patchSettings({ chartTf: next });
    setTfPending(null);
    if (!res.ok) setTfErr(res.error);
  };

  const addLevel = async () => {
    if (lvlPending) return;
    const price = Number(lvlPrice);
    if (lvlPrice.trim() === "" || !Number.isFinite(price) || price <= 0) {
      setLvlErr("Enter a positive price.");
      return;
    }
    const label = lvlLabel.trim().slice(0, 60) || `Level ${state.settings.savedLevels.length + 1}`;
    const next: SavedLevel[] = [
      ...state.settings.savedLevels,
      { id: makeLevelId(), label, price, color: lvlColor, createdAt: Date.now() },
    ];
    setLvlPending(true);
    const res = await patchSettings({ savedLevels: next });
    setLvlPending(false);
    if (!res.ok) {
      setLvlErr(res.error);
      return;
    }
    setLvlErr(null);
    setLvlLabel("");
    setLvlPrice("");
  };

  const removeLevel = async (id: string) => {
    if (lvlPending) return;
    const next = state.settings.savedLevels.filter((l) => l.id !== id);
    setLvlPending(true);
    const res = await patchSettings({ savedLevels: next });
    setLvlPending(false);
    if (!res.ok) setLvlErr(res.error);
    else setLvlErr(null);
  };

  /* ------------------------------- render --------------------------- */

  const rows = candles[tf] ?? [];
  const last = rows[rows.length - 1];
  const vwapVal = lastDefined(vwap[tf] ?? []);
  const lv = state.levels;
  const show = (p: number | null, baseOffset = offset): string =>
    p === null || !Number.isFinite(p) ? "—" : fmtPrice(p + baseOffset);

  const levelChips: { key: string; label: string; value: string; cls: string; title: string }[] = [
    {
      key: "sh",
      label: "S.High",
      value: show(lv.sessionHigh),
      cls: "chip-green",
      title: "Active UTC session high from Coinbase BTC-USD spot M5 bars (coverage-checked; null if incomplete).",
    },
    {
      key: "sl",
      label: "S.Low",
      value: show(lv.sessionLow),
      cls: "chip-green",
      title: "Active UTC session low from Coinbase BTC-USD spot M5 bars.",
    },
    {
      key: "pdh",
      label: "PDH",
      value: show(lv.previousDayHigh),
      cls: "chip-blue",
      title: "Previous UTC day high from Coinbase BTC-USD spot D1 bars.",
    },
    {
      key: "pdl",
      label: "PDL",
      value: show(lv.previousDayLow),
      cls: "chip-blue",
      title: "Previous UTC day low from Coinbase BTC-USD spot D1 bars.",
    },
    {
      key: "vwap",
      label: "VWAP",
      value: vwapVal === null ? "—" : fmtPrice(vwapVal + offset),
      cls: "chip-amber",
      title: `${TF_LABEL[tf]} session VWAP from Coinbase spot bars (resets 00:00 UTC), shifted by the MT5 basis offset.`,
    },
  ];

  return (
    <section className="panel chart-panel" aria-label="Price chart">
      <div className="panel-head chart-head">
        <div className="panel-title-group">
          <h2 className="panel-title">PRICE · COINBASE BTC-USD SPOT</h2>
          <span className="panel-sub">
            {state.symbol} · session {lv.sessionDate} UTC
            {offset !== 0 && (
              <span className="chip chip-blue" title="All spot-derived chart prices and levels are shifted by the manual MT5 basis offset. Saved levels are drawn at the price entered.">
                MT5 offset {fmtSigned(offset, 2)}
              </span>
            )}
            {!spotLive && (
              <span className="chip chip-red" title="Coinbase spot feed is not streaming. Chart shows the last valid bars only; levels are stale.">
                SPOT STALE · last valid bars
              </span>
            )}
          </span>
        </div>

        <div className="tf-tabs" role="tablist" aria-label="Chart timeframe">
          {TIMEFRAMES.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={t === tf}
              className={`tf-btn ${t === tf ? "tf-active" : ""}`}
              disabled={tfPending !== null || !state}
              onClick={() => void switchTf(t)}
              title={`Show ${TF_LABEL[t]} Coinbase spot candles`}
            >
              {tfPending === t ? "…" : TF_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      <div className="legend-row">
        {levelChips.map((c) => (
          <span className={`legend-chip ${c.cls} ${!spotLive ? "is-stale" : ""}`} key={c.key} title={c.title}>
            <span className="legend-k">{c.label}</span>
            <span className="legend-v">{spotLive || c.key === "vwap" ? c.value : `${c.value} (stale)`}</span>
          </span>
        ))}
        <span className="legend-note" title="Levels are computed from Coinbase spot candles and shifted by the manual MT5 basis offset. Saved levels are drawn at the exact price you enter (treat them as MT5 prices).">
          levels = spot + offset · saved levels @ entered price
        </span>
      </div>

      <div className="chart-wrap">
        <div className="chart-canvas" ref={containerRef} />
        {rows.length === 0 && !chartErr && (
          <div className="chart-overlay">Waiting for Coinbase spot candles…</div>
        )}
        {chartErr && <div className="chart-overlay chart-overlay-err">Chart error: {chartErr}</div>}
      </div>

      <div className="chart-foot">
        <div className="saved-levels">
          <span className="foot-label">SAVED LEVELS</span>
          {state.settings.savedLevels.length === 0 && (
            <span className="muted-small">none — add one at the price you see in MT5</span>
          )}
          {state.settings.savedLevels.map((l) => (
            <span className="saved-chip" key={l.id} title={`${l.label} @ ${fmtPrice(l.price)} (drawn as entered)`}>
              <span className="saved-dot" style={{ background: l.color }} />
              <span className="saved-label">{l.label}</span>
              <span className="saved-price">{fmtPrice(l.price)}</span>
              <button
                className="saved-del"
                disabled={lvlPending}
                onClick={() => void removeLevel(l.id)}
                aria-label={`Remove ${l.label}`}
                title="Remove level"
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <div className="level-form">
          <input
            className="text-input"
            type="text"
            placeholder="label (e.g. daily open)"
            maxLength={60}
            value={lvlLabel}
            disabled={lvlPending}
            onChange={(e) => setLvlLabel(e.target.value)}
            aria-label="Saved level label"
          />
          <input
            className="num-input"
            type="number"
            step="0.01"
            placeholder="price (MT5)"
            value={lvlPrice}
            disabled={lvlPending}
            onChange={(e) => setLvlPrice(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addLevel();
            }}
            aria-label="Saved level price"
          />
          <div className="swatches" role="radiogroup" aria-label="Level color">
            {LEVEL_COLORS.map((c) => (
              <button
                key={c}
                className={`swatch ${c === lvlColor ? "swatch-on" : ""}`}
                style={{ background: c }}
                disabled={lvlPending}
                onClick={() => setLvlColor(c)}
                aria-label={`Color ${c}`}
                aria-checked={c === lvlColor}
                role="radio"
              />
            ))}
          </div>
          <button className="btn" disabled={lvlPending || state.settings.savedLevels.length >= 60} onClick={() => void addLevel()}>
            {lvlPending ? "Saving…" : "Add"}
          </button>
        </div>
        {(tfErr || lvlErr) && (
          <div className="inline-err" role="alert">
            {tfErr ?? lvlErr}
          </div>
        )}
      </div>
    </section>
  );
}
