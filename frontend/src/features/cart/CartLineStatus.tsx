import { useCart } from './CartContext';
import type { CartItem } from './cartReducer';
import { formatPaise } from '../../utils/format';

/**
 * What is wrong with one line of a saved cart, if anything: sold out, low stock,
 * no longer sold here, or a changed price. Shared by the cart drawer and the
 * checkout summary, so a problem reads the same on both.
 */
export function CartLineStatus({ item }: { item: CartItem }) {
  const { dispatch } = useCart();
  const remove = () => dispatch({ type: 'remove', productId: item.productId });

  return (
    <>
      {item.status === 'out_of_stock' && (
        <div className="line-warning line-warning-oos" role="alert">
          <span className="oos-badge">Out of stock</span> You can’t order this now.{' '}
          <button className="link-btn" onClick={remove}>Remove</button>
        </div>
      )}
      {item.status === 'unavailable' && (
        <div className="line-warning line-warning-oos" role="alert">
          <span className="oos-badge">Not sold here</span> This store no longer sells it.{' '}
          <button className="link-btn" onClick={remove}>Remove</button>
        </div>
      )}
      {item.status === 'limited' && item.availableQty != null && (
        <div className="line-warning" role="status">
          Only {item.availableQty} left.{' '}
          <button
            className="link-btn"
            onClick={() => dispatch({ type: 'setQty', productId: item.productId, quantity: item.availableQty! })}
          >
            Change to {item.availableQty}
          </button>
        </div>
      )}
      {item.priceChanged && item.pricePaiseSeen !== undefined && (
        <div className="line-notice" role="status">
          Price changed from {formatPaise(item.pricePaiseSeen)} to {formatPaise(item.pricePaise)}.
        </div>
      )}
    </>
  );
}
