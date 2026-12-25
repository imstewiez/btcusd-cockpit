import type { DashboardState } from "../../../shared/types";
import { ZONES, readZoneClock } from "../lib/clocks";
import { fmtPctSigned, fmtPrice, fmtSigned } from "../lib/format";

interface TopBarProps {
  state: DashboardState | null;
  connected: boolean;
  hubStale: boolean;
  rttMs: number | null;
  nowMs: number;
}

export function TopBar({ state, connected, hubStale, rttMs, nowMs }: TopBarProps) {
  const ref = state?.reference ?? null;
  const mt5 = state?.mt5Equivalent ?? null;
  const basis = state?.basis ?? null;
  const clocks = ZONES.map((z) => readZoneClock(nowMs, z));

  let hubLabel = "HUB LIVE";
  let hubTone = "ok";
  if (!connected) {
    hubLabel = "HUB RECONNECTING";
    hubTone = "err";
  } else if (hubStale) {
    hubLabel = "HUB STALE";
    hubTone = "warn";
  }

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-symbol">BTCUSD</div>
        <div className="brand-sub">INTRADAY COCKPIT</div>
        <div className="brand-badges">
          <span className="badge badge-amber" title="Read-only market data cockpit. No orders can be placed from this app.">
            ADVISORY · READ-ONLY
          </span>
        </div>
      </div>

      <div className="price-block">
        <div className="label-row">
          <span className="label">MT5-EQUIV REFERENCE</span>
          {mt5 && Math.abs(mt5.basisOffset) > 0 && (
            <span className="chip chip-blue" title="Manual MT5 basis offset added to the spot reference">
              offset {fmtSigned(mt5.basisOffset, 2)}
            </span>
          )}
          {mt5 && mt5.spread > 0 && (
            <span className="chip chip-muted" title="Manual MT5 spread setting (used for basis/spread divergence tag)">
              spread {fmtPrice(mt5.spread)}
            </span>
          )}
          {ref?.kind === "perp_mark_fallback" && (
            <span className="chip chip-amber" title="Coinbase spot is not fresh; reference falls back to a perp mark price.">
              SPOT DOWN · PERP FALLBACK
            </span>
          )}
        </div>
        {mt5 && ref ? (
          <>
            <div className="price-big" aria-label="MT5-equivalent reference price">
              {fmtPrice(mt5.price)}
            </div>
            <div className="price-sub">
              Ref <strong>{fmtPrice(ref.price)}</strong> · {ref.source}
            </div>
          </>
        ) : (
          <>
            <div className="price-big price-missing">—</div>
            <div className="price-sub tone-warn-text">NO FRESH REFERENCE — waiting for Coinbase spot or perp mark</div>
          </>
        )}
      </div>

      <div className="basis-block">
        <div className="label">SPOT vs PERP BASIS</div>
        {basis && basis.abs !== null && basis.pct !== null ? (
          <>
            <div className={`basis-main ${basis.abs >= 0 ? "tone-up" : "tone-down"}`}>
              {fmtSigned(basis.abs, 2)} USD <span className="basis-pct">({fmtPctSigned(basis.pct, 3)})</span>
            </div>
            <div className="price-sub">
              Perp {fmtPrice(basis.perpMark)} · {basis.perpSource ?? "—"}
            </div>
          </>
        ) : (
          <>
            <div className="basis-main tone-neutral">—</div>
            <div className="price-sub">
              {basis?.perpMark !== null && basis?.perpMark !== undefined
                ? `Perp ${fmtPrice(basis.perpMark)} · spot not fresh`
                : "Coinbase spot or perp not fresh"}
            </div>
          </>
        )}
      </div>

      <div className="clocks" aria-label="Session clocks">
        {clocks.map((c) => (
          <div
            className="clock"
            key={c.spec.id}
            title={
              c.spec.session
                ? `${c.spec.label} (${c.spec.tz}) · ${c.spec.session.label} · cash-session badge Mon–Fri local time; holidays not tracked. BTC trades 24/7.`
                : `${c.spec.label} (${c.spec.tz})`
            }
          >
            <div className="clock-label">{c.spec.label}</div>
            <div className="clock-time">{c.time}</div>
            <div className="clock-meta">
              <span>
                {c.weekday} {c.date}
              </span>
              {c.spec.session && (
                <span className={`session-tag ${c.sessionOpen ? "session-open" : "session-closed"}`}>
                  {c.sessionOpen ? "OPEN" : "CLOSED"}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className={`hub-pill hub-${hubTone}`} title="Local hub WebSocket link and round-trip latency">
        <span className="dot" />
        <div>
          <div className="hub-label">{hubLabel}</div>
          <div className="hub-sub">{connected ? `RTT ${rttMs ?? "–"} ms` : "local hub unreachable"}</div>
        </div>
      </div>
    </header>
  );
}
