import { REGIME_THRESHOLDS } from "../../../shared/thresholds";
import { brokerView } from "../lib/broker";
import { fmtAgeMs } from "../lib/format";
import type { Mt5SidecarInfo, RegimeTag } from "../../../shared/types";
import { fmtNum, fmtPrice } from "../lib/format";

/* ------------------------------ MT5 account ------------------------------ */

export function Mt5Card({ mt5 }: { mt5: Mt5SidecarInfo }) {
  const {status,detail} = brokerView(mt5,Date.now());
  const online = status !== "bridge_offline";
  const account = mt5.account ?? null;
  const symbol = mt5.symbol ?? null;
  const tick = status==="live"?mt5.tick:null;

  return (
    <section className={`panel mt5-card ${online ? "" : "panel-stale"}`} aria-label="MT5 read-only account">
      <header className="panel-head">
        <h3 className="panel-title">MT5 ACCOUNT</h3>
        {account && (
          <span className="mini-badge" title={mt5.detail ?? "Read-only MT5 sidecar account"}>
            {account.marginMode ?? "MT5"}
          </span>
        )}
      </header>

      {!tick && <p className="lab-warn">{detail} {mt5.tick?"Last tick "+fmtAgeMs(Date.now()-mt5.tick.ts)+" ago. ":""}Broker spread excluded from planning. Account values may be cached.</p>}
      {online && account ? (
        <>
          <div className="mt5-server">
            <strong>{account.server}</strong>
            <span className="muted">login {account.login}</span>
            <span className="mt5-mode">{account.marginMode ?? "MT5"}</span>
          </div>

          <div className="mt5-metrics">
            <div className="mt5-metric">
              <span className="k">Balance</span>
              <span className="v">{account.currency} {fmtNum(account.balance, 2)}</span>
            </div>
            <div className="mt5-metric">
              <span className="k">Equity</span>
              <span className="v">{account.currency} {fmtNum(account.equity, 2)}</span>
            </div>
            <div className="mt5-metric">
              <span className="k">Leverage</span>
              <span className="v">1:{account.leverage}</span>
            </div>
            <div className="mt5-metric">
              <span className="k">Open positions</span>
              <span className="v">{typeof mt5.positionsCount === "number" ? mt5.positionsCount : "—"}</span>
            </div>
          </div>

          {tick && (
            <div className="mt5-tick">
              <div>
                <span className="k">Bid</span>
                <b className="tone-up">{fmtPrice(tick.bid)}</b>
              </div>
              <div>
                <span className="k">Ask</span>
                <b className="tone-down">{fmtPrice(tick.ask)}</b>
              </div>
              <div>
                <span className="k">Spread</span>
                <b>{fmtPrice(tick.spread)}</b>
              </div>
            </div>
          )}

          {symbol && (
            <details className="mini-details">
              <summary>Contract specs · {symbol.name}</summary>
              <div className="specs-grid">
                <div><span className="k">Tick size</span><span>{symbol.tickSize}</span></div>
                <div><span className="k">Tick value</span><span>{symbol.tickValue}</span></div>
                <div><span className="k">Volume</span><span>{symbol.volumeMin}–{symbol.volumeMax}</span></div>
                <div><span className="k">Volume step</span><span>{symbol.volumeStep}</span></div>
                <div><span className="k">Digits</span><span>{symbol.digits}</span></div>
                <div><span className="k">Contract size</span><span>{fmtNum(symbol.contractSize, 0)}</span></div>
              </div>
            </details>
          )}
        </>
      ) : online ? (
        <div className="empty-state">Account details unavailable.</div>
      ) : (
        <div className="stale-banner" role="status">
          Broker data unavailable
        </div>
      )}
    </section>
  );
}

/* ------------------------------ Regime tags ------------------------------ */

function RegimeTagItem({ tag }: { tag: RegimeTag }) {
  const inputs = Object.entries(tag.inputs)
    .map(([k, v]) => `${k}=${v === null ? "n/a" : String(v)}`)
    .join(" · ");
  return (
    <li className={`regime-item rt-${tag.tone}`}>
      <div className="regime-top">
        <span className={`tone-dot tone-bg-${tag.tone}`} />
        <span className="regime-label">{tag.label}</span>
        <span className={`tone-badge tone-badge-${tag.tone}`}>{tag.tone}</span>
      </div>
      <div className="regime-detail">{tag.detail}</div>
      <details className="mini-details">
        <summary>rule &amp; inputs</summary>
        <div className="rt-rule">{tag.rule}</div>
        <div className="rt-inputs">{inputs}</div>
      </details>
    </li>
  );
}

export function RegimeCard({ tags }: { tags: RegimeTag[] }) {
  return (
    <section
      className="panel regime-card"
      aria-label="Factual regime tags"
      title="Factual threshold descriptions of raw data; not direction calls or predictions."
    >
      <header className="panel-head">
        <h3 className="panel-title">Market conditions</h3>
        <span className="panel-meta">{tags.length > 0 ? tags.length : "none"}</span>
      </header>

      {tags.length === 0 ? (
        <div className="empty-state">No unusual readings in the available data. Expand the rules to see what Nexus checks.</div>
      ) : (
        <ul className="regime-list">
          {tags.map((t) => (
            <RegimeTagItem key={t.key} tag={t} />
          ))}
        </ul>
      )}

      <details className="mini-details thresholds-details">
        <summary>Thresholds used</summary>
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
    </section>
  );
}
