import { useEffect, useState } from "react";
import type { DashboardState, SourceHealth } from "../../../shared/types";
import { patchSettings } from "../lib/api";
import { fmtAgeMs, fmtUtcTime, shortSourceLabel } from "../lib/format";

interface HealthStripProps {
  state: DashboardState;
  connected: boolean;
}

function statusClass(h: SourceHealth): string {
  if (h.status === "ok") return "dot-ok";
  if (h.status === "stale") return "dot-stale";
  if (h.status === "connecting") return "dot-idle";
  return "dot-down";
}

function pillStat(h: SourceHealth): string {
  switch (h.status) {
    case "ok":
      if (h.staleAfterMs === null) {
        return h.lastMessageAt !== null ? `live · event ${fmtAgeMs(h.ageMs)} ago` : "live · no events yet";
      }
      if (h.latencyMs !== null) return `ok · ${h.latencyMs} ms`;
      return h.ageMs !== null ? `ok · age ${fmtAgeMs(h.ageMs)}` : "ok";
    case "stale":
      return `STALE ${fmtAgeMs(h.ageMs)}`;
    case "reconnecting":
      return "RECONNECTING";
    case "connecting":
      return "CONNECTING";
    case "down":
      return "DOWN";
  }
}

function pillTitle(h: SourceHealth): string {
  const lines = [
    `${h.label} (${h.source})`,
    `status: ${h.status}${h.detail ? ` — ${h.detail}` : ""}`,
    `last valid message: ${h.lastMessageAt !== null ? fmtUtcTime(h.lastMessageAt) : "none"}`,
    `age: ${fmtAgeMs(h.ageMs)} · latency: ${h.latencyMs !== null ? `${h.latencyMs} ms` : "n/a"}`,
    h.staleAfterMs === null ? "event-driven feed: quiet periods are not stale" : `stale after ${Math.round(h.staleAfterMs / 1000)}s without data`,
  ];
  return lines.join("\n");
}

export function HealthStrip({ state, connected }: HealthStripProps) {
  const { settings, mt5 } = state;
  const [basisDraft, setBasisDraft] = useState(() => String(settings.mt5Offset.basis));
  const [spreadDraft, setSpreadDraft] = useState(() => String(settings.mt5Offset.spread));
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setBasisDraft(String(settings.mt5Offset.basis));
    setSpreadDraft(String(settings.mt5Offset.spread));
  }, [settings.mt5Offset.basis, settings.mt5Offset.spread]);

  const locked = !connected || pending;

  const commit = async (basisStr: string, spreadStr: string) => {
    const basis = Number(basisStr);
    const spread = Number(spreadStr);
    if (basisStr.trim() === "" || spreadStr.trim() === "" || !Number.isFinite(basis) || !Number.isFinite(spread)) {
      setErr("Offset and spread must be numbers.");
      setBasisDraft(String(settings.mt5Offset.basis));
      setSpreadDraft(String(settings.mt5Offset.spread));
      return;
    }
    if (spread < 0) {
      setErr("Spread cannot be negative.");
      setSpreadDraft(String(settings.mt5Offset.spread));
      return;
    }
    if (basis === settings.mt5Offset.basis && spread === settings.mt5Offset.spread) {
      setErr(null);
      return;
    }
    setPending(true);
    const res = await patchSettings({ mt5Offset: { basis, spread } });
    setPending(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    setErr(null);
    setBasisDraft(String(res.settings.mt5Offset.basis));
    setSpreadDraft(String(res.settings.mt5Offset.spread));
  };

  const mt5Online = mt5.available;

  return (
    <div className="health-strip">
      <div className="health-pills">
        {state.health.map((h) => (
          <div className={`src-pill src-${h.status}`} key={h.source} title={pillTitle(h)}>
            <span className={`dot ${statusClass(h)}`} />
            <span className="src-name">{shortSourceLabel(h.source)}</span>
            <span className={`src-stat stat-${h.status}`}>{pillStat(h)}</span>
          </div>
        ))}
        <div
          className={`src-pill mt5-pill ${mt5Online ? "src-ok" : "src-down"}`}
          title={mt5.detail ?? (mt5Online ? "Read-only MT5 sidecar polled successfully" : "MT5 sidecar offline — manual specs active")}
        >
          <span className={`dot ${mt5Online ? "dot-ok" : "dot-idle"}`} />
          <span className="src-name">MT5</span>
          <span className={`src-stat ${mt5Online ? "stat-ok" : "stat-stale"}`}>{mt5Online ? "ONLINE" : "OFFLINE"}</span>
        </div>
      </div>

      <div className="offset-controls">
        <span className="offset-title" title="Manual MT5 basis offset is added to the displayed reference, chart and derived levels. Saved levels are stored at the price you enter.">
          MT5 BASIS
        </span>
        <label className="offset-field">
          <span>offset $</span>
          <input
            className="num-input"
            type="number"
            step="0.01"
            value={basisDraft}
            disabled={locked}
            onChange={(e) => setBasisDraft(e.target.value)}
            onBlur={(e) => void commit(e.target.value, spreadDraft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            aria-label="MT5 basis offset in USD"
          />
        </label>
        <label className="offset-field">
          <span>spread $</span>
          <input
            className="num-input"
            type="number"
            step="0.01"
            min="0"
            value={spreadDraft}
            disabled={locked}
            onChange={(e) => setSpreadDraft(e.target.value)}
            onBlur={(e) => void commit(basisDraft, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            aria-label="Manual MT5 spread in USD"
          />
        </label>
        {(settings.mt5Offset.basis !== 0 || settings.mt5Offset.spread !== 0) && (
          <button
            className="btn-ghost"
            disabled={locked}
            onClick={() => {
              setBasisDraft("0");
              setSpreadDraft("0");
              void commit("0", "0");
            }}
            title="Reset offset and spread to zero"
          >
            reset
          </button>
        )}
        {err && <span className="inline-err" title={err}>{err}</span>}
      </div>
    </div>
  );
}
