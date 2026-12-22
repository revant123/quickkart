import { useState } from 'react';
import { useCart } from './CartContext';
import { canCheckout } from './cartReducer';
import { CartLineStatus } from './CartLineStatus';
import { formatPaise, productNoun } from '../../utils/format';

const WIDE = '(min-width: 900px)';

/**
 * The cart on the checkout page: products, quantities, prices, and anything that
 * stops the order (sold out, low stock) or changed (price). Expanded by default on
 * desktop; on phones it folds to one line that shows the total and the problems.
 */
export function CheckoutCartSummary() {
  const { cart, dispatch, open, saved, syncing, syncError, notice, dismissNotice, acknowledgePrices } = useCart();
  const [expanded, setExpanded] = useState(() => window.matchMedia(WIDE).matches);

  const count = cart.items.reduce((n, i) => n + i.quantity, 0);
  // Lines that can still be bought: sold-out and unlisted lines are shown but not added up
  const subtotal = cart.items
    .filter((i) => i.status !== 'out_of_stock' && i.status !== 'unavailable')
    .reduce((n, i) => n + i.quantity * i.pricePaise, 0);
  const problems = cart.items.filter((i) => i.status && i.status !== 'ok').length;
  const priceChanges = cart.items.filter((i) => i.priceChanged).length;
  const listId = 'checkout-cart-lines';

  return (
    <section aria-labelledby="summary-title" className="cs">
      <div className="section-title">
        <h2 id="summary-title">Your order</h2>
        <button className="btn btn-ghost btn-sm" onClick={open}>Edit cart</button>
      </div>

      <button
        className="cs-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((e) => !e)}
      >
        <span>
          {count} {count === 1 ? 'item' : 'items'}
          {problems > 0 && <span className="cs-problems"> · {problems} need{problems === 1 ? 's' : ''} attention</span>}
        </span>
        <span className="cs-toggle-total">{formatPaise(subtotal)}</span>
        <span aria-hidden="true" className="cs-chevron">{expanded ? '▴' : '▾'}</span>
      </button>

      {notice && (
        <div className="notice" role="status">
          {notice}{' '}
          <button className="link-btn" onClick={dismissNotice}>OK</button>
        </div>
      )}
      {syncError && <div className="notice error" role="alert">{syncError}</div>}

      <ul id={listId} className="cs-list" hidden={!expanded}>
          {cart.items.map((item) => {
            const plain = !item.status || item.status === 'ok';
            return (
              <li key={item.productId} className={`cs-line${plain ? '' : ' problem'}`}>
                <div className={`cs-thumb${item.imageUrl ? ' has-photo' : ''}`}>
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span aria-hidden="true">{productNoun(item.name)}</span>
                  )}
                </div>
                <div className="cs-body">
                  <div className="cs-name">{item.name}</div>
                  <div className="muted small">
                    {item.unit} · {item.quantity} × {formatPaise(item.pricePaise)}
                  </div>
                  <CartLineStatus item={item} />
                  {plain && (
                    <button className="link-btn small" onClick={() => dispatch({ type: 'remove', productId: item.productId })}>
                      Remove
                    </button>
                  )}
                </div>
                <div className="cs-amount">
                  {item.status === 'out_of_stock' || item.status === 'unavailable'
                    ? '—'
                    : formatPaise(item.quantity * item.pricePaise)}
                </div>
              </li>
            );
          })}
      </ul>

      <div className="total-row cs-subtotal">
        <span>Subtotal</span>
        <span>{formatPaise(subtotal)}</span>
      </div>

      {saved && priceChanges > 0 && (
        <div className="notice" role="status">
          {priceChanges === 1 ? 'The price of one item has' : `The prices of ${priceChanges} items have`} changed since you added{' '}
          {priceChanges === 1 ? 'it' : 'them'}. The new price is shown above.{' '}
          <button className="link-btn" onClick={acknowledgePrices}>Accept new prices</button>
        </div>
      )}
      {problems > 0 && (
        <p className="error small" style={{ color: 'var(--chilli)' }}>
          {canCheckout(cart) ? '' : 'Fix the items marked above before you pay.'}
        </p>
      )}
      {saved && syncing && <p className="muted small">Updating your cart…</p>}
    </section>
  );
}
