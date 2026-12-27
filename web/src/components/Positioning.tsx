import type { DashboardState, DepthBand } from "../../../shared/types";
import { sourceLive } from "../lib/fresh";
import { fmtBtc, fmtPctSigned, fmtPrice, fmtUsd, toneClass } from "../lib/format";

function BandRow({ band }: { band: DepthBand }) {
  const total = band.bidUsd + band.askUsd;
  const bidPct = total > 0 ? (band.bidUsd / total) * 100 : 0;
  const askPct = total > 0 ? 100 - bidPct : 0;
  const imb = band.imbalance;
  return (
    <div className="band-row">
      <span className="band-label">{band.label}</span>
      <div
        className="split-bar band-bar"
        title={`Bids ${fmtUsd(band.bidUsd, 0)} vs asks ${fmtUsd(band.askUsd, 0)} in ${band.label} from mid`}
      >
        {total > 0 && bidPct > 0 && <div className="split-bid" style={{ width: `${bidPct.toFixed(1)}%` }} />}
        {total > 0 && askPct > 0 && <div className="split-ask" style={{ width: `${askPct.toFixed(1)}%` }} />}
      </div>
      <span
        className={`band-imb ${imb === null ? "tone-neutral" : toneClass(imb, 0.05)}`}
        title="(bid − ask) / (bid + ask) within band"
      >
        {imb === null ? "—" : fmtPctSigned(imb * 100, 1)}
      </span>
    </div>
  );
}

export function BookDepthCard({ state }: { state: DashboardState }) {
  const book = state.book;
  const live = book !== null && sourceLive(state, "coinbase_book");
  const bids = book ? book.bids.slice(0, 4) : [];
  const asks = book ? book.asks.slice(0, 4) : [];
  let maxQty = 0;
  for (const l of [...bids, ...asks]) {
    if (Number.isFinite(l.qty) && l.qty > 0) maxQty = Math.max(maxQty, l.qty);
  }
  const qtyPct = (qty: number): number => (maxQty > 0 && Number.isFinite(qty) ? Math.min(100, (qty / maxQty) * 100) : 0);
  const bps = book && book.spread !== null && book.mid > 0 ? ((book.spread / book.mid) * 10_000).toFixed(2) : null;

  return (
    <section
      className={`panel book-card ${book ? "" : "panel-stale"}`}
      aria-label="Coinbase spot order book depth"
      title="Coinbase Exchange BTC-USD spot level2 book; raw spot prices, venue-specific."
    >
      <header className="panel-head">
        <h3 className="panel-title">
          BOOK DEPTH <span className="panel-title-sub">Coinbase spot</span>
        </h3>
        <span className={`mini-badge ${live ? "" : "badge-stale"}`}>
          {book ? `${book.levelCount.toLocaleString("en-US")} levels${live ? "" : " · stale"}` : "STALE"}
        </span>
      </header>

      {!book ? (
        <div className="stale-banner" role="status">
          STALE — book unavailable
        </div>
      ) : (
        <>
          <div className="book-top">
            <div className="book-quote">
              <span className="k">Mid</span>
              <span className="book-mid">{fmtPrice(book.mid)}</span>
            </div>
            <div className="book-spread">
              <span className="k">Spread</span>
              <span className="book-spread-v">{book.spread !== null ? fmtPrice(book.spread) : "—"}</span>
              {bps !== null && <span className="book-bps">{bps} bps</span>}
            </div>
            <div className="book-legend">
              <span className="tone-up">● Bids</span>
              <span className="tone-down">● Asks</span>
            </div>
          </div>

          <div className="band-list">
            <div className="band-head">
              <span>Distance</span>
              <span>Bid / ask share</span>
              <span>Imbal.</span>
            </div>
            {book.bands.map((b) => (
              <BandRow key={b.label} band={b} />
            ))}
          </div>

          <div className="book-ladder">
            <div className="ladder-side">
              <div className="ladder-caption">
                <span className="tone-up">TOP BIDS</span>
                <span className="k">price · BTC</span>
              </div>
              {bids.map((l) => (
                <div
                  className="ladder-row"
                  key={`b-${l.price}`}
                  title={`Bid ${fmtPrice(l.price)} · ${fmtBtc(l.qty, 4)} BTC · ${fmtUsd(l.usd, 0)}`}
                >
                  <span className="ladder-px tone-up">{fmtPrice(l.price)}</span>
                  <span className="ladder-bar-wrap">
                    <span className="ladder-bar bid" style={{ width: `${qtyPct(l.qty).toFixed(1)}%` }} />
                  </span>
                  <span className="ladder-qty">{fmtBtc(l.qty, 4)}</span>
                </div>
              ))}
            </div>
            <div className="ladder-side">
              <div className="ladder-caption">
                <span className="tone-down">TOP ASKS</span>
                <span className="k">price · BTC</span>
              </div>
              {asks.map((l) => (
                <div
                  className="ladder-row"
                  key={`a-${l.price}`}
                  title={`Ask ${fmtPrice(l.price)} · ${fmtBtc(l.qty, 4)} BTC · ${fmtUsd(l.usd, 0)}`}
                >
                  <span className="ladder-px tone-down">{fmtPrice(l.price)}</span>
                  <span className="ladder-bar-wrap">
                    <span className="ladder-bar ask" style={{ width: `${qtyPct(l.qty).toFixed(1)}%` }} />
                  </span>
                  <span className="ladder-qty">{fmtBtc(l.qty, 4)}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
