import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/apiClient';
import type { Slot } from '../../types/api';
import { useCart } from './CartContext';
import { canCheckout, cartCount, cartTotal } from './cartReducer';
import { CartLineStatus } from './CartLineStatus';
import { useStore } from '../store/StoreContext';
import { useLive } from '../live/LiveProvider';
import { QtyStepper } from '../../components/QtyStepper';
import { formatDay, formatPaise, formatTime, productNoun } from '../../utils/format';

export function CartDrawer() {
  const { cart, dispatch, isOpen, close, saved, syncing, syncError, notice, dismissNotice, acknowledgePrices } = useCart();
  const { stores, storeId } = useStore();
  const live = useLive();
  const navigate = useNavigate();
  const closeRef = useRef<HTMLButtonElement>(null);
  // Same query (and cache) as the delivery ticket: when this cart would arrive
  const slots = useQuery({
    queryKey: ['slots', cart.storeId],
    queryFn: () => api<Slot[]>(`/stores/${cart.storeId}/slots`),
    enabled: isOpen && cart.storeId !== null,
  });
  const nextSlot = slots.data?.[0];

  // Escape closes the drawer; focus moves into it when it opens
  useEffect(() => {
    if (!isOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, close]);

  if (!isOpen) return null;

  const cartStore = stores.find((s) => Number(s.id) === cart.storeId);
  const count = cartCount(cart);
  const priceChanges = cart.items.some((i) => i.priceChanged);

  return (
    <>
      <div className="overlay" onClick={close} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="cart-title">
        <div className="drawer-head">
          <div>
            <h2 id="cart-title">Your cart</h2>
            {cartStore && <span className="muted small">From {cartStore.name}</span>}
            {saved && <span className="muted small"> · Saved to your account{syncing ? ' · saving…' : ''}</span>}
          </div>
          <button ref={closeRef} className="icon-btn" onClick={close} aria-label="Close cart">
            ×
          </button>
        </div>

        {count > 0 && nextSlot && (
          <div className="drawer-eta">
            <span className="drawer-eta-dot" aria-hidden="true" />
            <span>
              Arrives from <strong>{formatTime(nextSlot.starts_at)} {formatDay(nextSlot.starts_at)}</strong>
            </span>
            <span className="drawer-eta-left">
              {nextSlot.free} {nextSlot.free === 1 ? 'place' : 'places'} left
            </span>
          </div>
        )}

        <div className="drawer-body">
          {notice && (
            <div className="notice" role="status">
              {notice}{' '}
              <button className="link-btn" onClick={dismissNotice}>OK</button>
            </div>
          )}
          {syncError && (
            <div className="notice error" role="alert">
              {syncError} Your cart now shows the latest saved version.
            </div>
          )}
          {count === 0 ? (
            <div className="empty" style={{ marginTop: 16 }}>
              <h2>Your cart is empty</h2>
              <p>Add something from the shop and it will show up here.</p>
              <button className="btn btn-dark" onClick={close}>
                Browse the shop
              </button>
            </div>
          ) : (
            cart.items.map((item, i) => (
              <div className="cart-line" key={item.productId} style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}>
                <span className={`cart-thumb sw-${item.category}`} aria-hidden="true">
                  {productNoun(item.name).slice(0, 2)}
                </span>
                <div>
                  <div className="name">{item.name}</div>
                  <div className="meta">
                    {item.unit}, {formatPaise(item.pricePaise)} each
                  </div>
                  {saved
                    ? <CartLineStatus item={item} />
                    : (() => {
                        // Guests: live stock for this item (only if the cart is for the store we're watching)
                        const s = cart.storeId === storeId ? live.stock.get(item.productId) : undefined;
                        if (s && !s.in_stock) {
                          return (
                            <div className="line-warning" role="status">
                              Just sold out.{' '}
                              <button className="link-btn" onClick={() => dispatch({ type: 'remove', productId: item.productId })}>
                                Remove
                              </button>
                            </div>
                          );
                        }
                        if (s?.low_stock != null && item.quantity > s.low_stock) {
                          return (
                            <div className="line-warning" role="status">
                              Only {s.low_stock} left.{' '}
                              <button className="link-btn" onClick={() => dispatch({ type: 'setQty', productId: item.productId, quantity: s.low_stock! })}>
                                Change to {s.low_stock}
                              </button>
                            </div>
                          );
                        }
                        return null;
                      })()}
                </div>
                <div className="line-total">{formatPaise(item.pricePaise * item.quantity)}</div>
                <QtyStepper
                  name={item.name}
                  quantity={item.quantity}
                  onChange={(q) => dispatch({ type: 'setQty', productId: item.productId, quantity: q })}
                />
              </div>
            ))
          )}
          {saved && priceChanges && count > 0 && (
            <button className="btn btn-ghost btn-sm" onClick={acknowledgePrices}>
              Accept the new prices
            </button>
          )}
        </div>

        {count > 0 && (
          <div className="drawer-foot">
            <div className="total-row">
              <span>
                Total <span className="muted small">· {count} {count === 1 ? 'item' : 'items'}</span>
              </span>
              <span>{formatPaise(cartTotal(cart))}</span>
            </div>
            <button
              className="btn btn-primary btn-block"
              onClick={() => {
                close();
                navigate('/checkout');
              }}
            >
              {saved && !canCheckout(cart) ? 'Review items at checkout' : 'Choose a slot and pay'}
              <span className="btn-arrow" aria-hidden="true">→</span>
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
