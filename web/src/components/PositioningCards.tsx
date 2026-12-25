import type { DashboardState, DepthBand, LiquidationState } from "../../../shared/types";
import { sourceLive } from "../lib/fresh";
import {
  fmtBtc,
  fmtPctSigned,
  fmtPrice,
  fmtSigned,
  fmtUsd,
  fmtUsdCompact,
  fmtUtcTime,
  toneClass,
} from "../lib/format";

function splitPct(longUsd: number, shortUsd: number): number {
  const total = longUsd + shortUsd;
  if (total <= 0) return 50;
  return (longUsd / total) * 100;
}

function RecentRow({ e }: { e: LiquidationState["recent"][number] }) {
  const isLong = e.side === "long";
  return (
    <li className="liq-row">
      <span className="liq-time">{fmtUtcTime(e.ts).slice(0, 8)}</span>
      <span className="liq-exch">{e.exchange}</span>
      <span className={`liq-side ${isLong ? "liq-long" : "liq-short"}`} title={isLong ? "Long position liquidated (forced sell)" : "Short position liquidated (forced buy)"}>
        {isLong ? "LONG liq" : "SHORT liq"}
      </span>
      <span className="liq-notional">{fmtUsdCompact(e.notionalUsd)}</span>
      <span className="liq-qty">{fmtBtc(e.qty, 3)} BTC @ {fmtPrice(e.price)}</span>
    </li>
  );
}

export function LiquidationsCard({ state }: { state: DashboardState }) {
  const liq = state.liquidations;
  const streamLive = sourceLive(state, "binance_liq") || sourceLive(state, "bybit_liq");
  const bothDown = !sourceLive(state, "binance_liq") && !sourceLive(state, "bybit_liq");
  const long5Pct = splitPct(liq.longUsd5m, liq.shortUsd5m);
  const long1hPct = splitPct(liq.longUsd1h, liq.shortUsd1h);

  return (
    <article className={`card liq-card ${bothDown ? "card-stale" : ""}`}>
      <header className="card-head">
        <h3 className="card-title">
          LIQUIDATIONS <span className="observed-tag" title={liq.coverageNote}>OBSERVED · PARTIAL</span>
        </h3>
        <span className={`src-tag ${streamLive ? "" : "src-tag-stale"}`} title={liq.coverageNote}>
          {streamLive ? "Binance + Bybit WS" : "STREAMS OFFLINE"}
        </span>
      </header>

      {bothDown && (
        <div className="stale-banner" role="status">
          STALE — both liquidation streams offline; totals below are last valid observations only
        </div>
      )}

      <div className="liq-block">
        <div className="liq-window">
          <div className="liq-head">
            <span className="k">Last 5m</span>
            <span className="liq-total">
              <span className="tone-down">{fmtUsdCompact(liq.longUsd5m)} long</span>
              <span className="muted"> / </span>
              <span className="tone-up">{fmtUsdCompact(liq.shortUsd5m)} short</span>
            </span>
          </div>
          <div className="split-bar split-bar-lg" title="Share of observed 5m liquidations by side">
            <div className="split-longliq" style={{ width: `${long5Pct.toFixed(1)}%` }} />
            <div className="split-shortliq" style={{ width: `${(100 - long5Pct).toFixed(1)}%` }} />
          </div>
          <div className="liq-legend">
            <span className="tone-down">■ Long liquidated (forced sell)</span>
            <span className="tone-up">■ Short liquidated (forced buy)</span>
          </div>
        </div>

        <div className="liq-window">
          <div className="liq-head">
            <span className="k">Last 1h</span>
            <span className="liq-total">
              <span className="tone-down">{fmtUsdCompact(liq.longUsd1h)} long</span>
              <span className="muted"> / </span>
              <span className="tone-up">{fmtUsdCompact(liq.shortUsd1h)} short</span>
            </span>
          </div>
          <div className="split-bar split-bar-lg">
            <div className="split-longliq" style={{ width: `${long1hPct.toFixed(1)}%` }} />
            <div className="split-shortliq" style={{ width: `${(100 - long1hPct).toFixed(1)}%` }} />
          </div>
          <div className="liq-legend">
            <span>{liq.longCount1h} long events</span>
            <span>{liq.shortCount1h} short events</span>
          </div>
        </div>
      </div>

      <div className="liq-recent">
        <div className="k">Recent observed events (latest 8, last 1h)</div>
        {liq.recent.length === 0 ? (
          <div className="muted-small liq-empty">No observed liquidations in the last hour. Both streams are event-driven, so quiet periods are normal.</div>
        ) : (
          <ul className="liq-list">
            {liq.recent.map((e, i) => (
              <RecentRow key={`${e.ts}-${e.exchange}-${e.side}-${i}`} e={e} />
            ))}
          </ul>
        )}
      </div>
      <p className="card-note">{liq.coverageNote}</p>
    </article>
  );
}

/* --------------------------------- Book --------------------------------- */

function BandRow({ band }: { band: DepthBand }) {
  const total = band.bidUsd + band.askUsd;
  const bidPct = total > 0 ? (band.bidUsd / total) * 100 : 50;
  const imb = band.imbalance;
  return (
    <div className="band-row">
      <span className="band-label">{band.label}</span>
      <div className="band-bar" title={`Bids ${fmtUsd(band.bidUsd, 0)} vs asks ${fmtUsd(band.askUsd, 0)} in ${band.label} from mid`}>
        <div className="band-bid" style={{ width: `${bidPct.toFixed(1)}%` }} />
        <div className="band-ask" style={{ width: `${(100 - bidPct).toFixed(1)}%` }} />
      </div>
      <span className="band-num band-bid-num" title="Bid notional in band">{fmtUsdCompact(band.bidUsd)}</span>
      <span className="band-num band-ask-num" title="Ask notional in band">{fmtUsdCompact(band.askUsd)}</span>
      <span className={`band-imb ${imb === null ? "tone-neutral" : toneClass(imb, 0.05)}`} title="(bid − ask) / (bid + ask)">
        {imb === null ? "—" : fmtPctSigned(imb * 100, 1)}
      </span>
    </div>
  );
}

export function BookCard({ state }: { state: DashboardState }) {
  const book = state.book;
  const live = book !== null && sourceLive(state, "coinbase_book");
  return (
    <article className={`card book-card ${book ? "" : "card-stale"}`}>
      <header className="card-head">
        <h3 className="card-title">BOOK DEPTH · COINBASE BTC-USD (SPOT)</h3>
        <span className={`src-tag ${book ? "" : "src-tag-stale"}`}>
          {book ? `L2 · ${book.levelCount.toLocaleString("en-US")} levels` : "UNAVAILABLE"}
        </span>
      </header>

      {!book ? (
        <div className="stale-banner" role="status">
          STALE — Coinbase level2 book not fresh; imbalance and depth bands withheld
        </div>
      ) : (
        <>
          <div className="book-top">
            <div className="book-metric">
              <span className="k">Mid</span>
              <span className="book-v">{fmtPrice(book.mid)}</span>
            </div>
            <div className="book-metric">
              <span className="k">Spread</span>
              <span className="book-v">
                {book.spread !== null && book.mid > 0
                  ? `${fmtPrice(book.spread)} (${((book.spread / book.mid) * 10_000).toFixed(2)} bps)`
                  : "—"}
              </span>
            </div>
            <div className="book-legend">
              <span className="tone-up">■ Bids</span>
              <span className="tone-down">■ Asks</span>
              <span className="muted-small">raw spot prices (unshifted)</span>
            </div>
          </div>

          <div className="bands">
            <div className="band-row band-header">
              <span className="band-label">Dist. from mid</span>
              <span className="band-bar-head">Bid / ask share</span>
              <span className="band-num">Bids</span>
              <span className="band-num">Asks</span>
              <span className="band-imb">Imbal.</span>
            </div>
            {book.bands.map((b) => (
              <BandRow key={b.label} band={b} />
            ))}
          </div>

          <div className="book-levels">
            <div className="book-side">
              <div className="book-side-head">
                <span className="tone-up">TOP BIDS</span>
                <span className="muted-small">price · qty BTC · USD</span>
              </div>
              {book.bids.slice(0, 6).map((l) => (
                <div className="book-row" key={`b-${l.price}`}>
                  <span className="book-px tone-up">{fmtPrice(l.price)}</span>
                  <span className="book-qty">{fmtBtc(l.qty, 4)}</span>
                  <span className="book-usd">{fmtUsdCompact(l.usd)}</span>
                </div>
              ))}
            </div>
            <div className="book-side">
              <div className="book-side-head">
                <span className="tone-down">TOP ASKS</span>
                <span className="muted-small">price · qty BTC · USD</span>
              </div>
              {book.asks.slice(0, 6).map((l) => (
                <div className="book-row" key={`a-${l.price}`}>
                  <span className="book-px tone-down">{fmtPrice(l.price)}</span>
                  <span className="book-qty">{fmtBtc(l.qty, 4)}</span>
                  <span className="book-usd">{fmtUsdCompact(l.usd)}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <p className="card-note">
        Coinbase Exchange full level2 book, recomputed at most every 500ms. Bands are percent distance from mid; imbalance =
        (bid − ask) / (bid + ask). Top 6 of 12 stored levels per side shown. Feeds are venue-specific samples, not consolidated
        market depth. {live ? "" : "Feed currently not fresh."}
      </p>
    </article>
  );
}

/* ------------------------- Positioning container ------------------------ */

export function PositioningCards({ state }: { state: DashboardState }) {
  return (
    <>
      <LiquidationsCard state={state} />
      <BookCard state={state} />
    </>
  );
}
