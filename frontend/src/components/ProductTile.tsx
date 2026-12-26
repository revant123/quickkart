import type { Product } from '../types/api';
import { formatPaise, productNoun } from '../utils/format';
import { useCart } from '../features/cart/CartContext';
import { QtyStepper } from './QtyStepper';
import { flyToCart } from '../utils/flyToCart';

export function ProductTile({ product, storeId }: { product: Product; storeId: number }) {
  const { dispatch, quantityOf, cart } = useCart();
  const id = Number(product.id);
  // Only count it as "in the cart" if the cart is for this store
  const qty = cart.storeId === storeId ? quantityOf(id) : 0;

  const add = () =>
    dispatch({
      type: 'add',
      storeId,
      item: {
        productId: id,
        name: product.name,
        unit: product.unit,
        category: product.category,
        pricePaise: product.price_paise,
      },
    });

  return (
    <article className={`tile${product.in_stock ? '' : ' sold-out'}`}>
      <div className={`tile-photo sw-${product.category}${imageClass(product.image_url)}`}>
        {product.image_url ? (
          <img src={product.image_url} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="noun" aria-hidden="true">{productNoun(product.name)}</span>
        )}
        {product.in_stock && product.low_stock !== null && (
          <span className="low-stock">Only {product.low_stock} left</span>
        )}
      </div>
      <div className="tile-body">
        <h3 className="tile-name">{product.name}</h3>
        <p className="tile-unit">{product.unit}</p>
        <div className="tile-foot">
          <span className="price">{formatPaise(product.price_paise)}</span>
          {!product.in_stock ? (
            <span className="sold-out-label">Sold out</span>
          ) : qty === 0 ? (
            <button
              className="add-btn"
              onClick={(e) => {
                flyToCart(e.currentTarget);
                add();
              }}
              aria-label={`Add ${product.name} to cart`}>
              Add
            </button>
          ) : (
            <QtyStepper
              name={product.name}
              quantity={qty}
              max={product.low_stock ?? undefined}
              onChange={(q) => dispatch({ type: 'setQty', productId: id, quantity: q })}
            />
          )}
        </div>
      </div>
    </article>
  );
}

/** Drawings (.svg) sit inside the coloured tile; photos fill it edge to edge. */
function imageClass(url: string | null): string {
  if (!url) return '';
  return url.endsWith('.svg') ? ' has-image' : ' has-image has-photo';
}
