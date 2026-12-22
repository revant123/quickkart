import { api } from '../../services/apiClient';
import type { CartItem, CartState, ItemStatus } from './cartReducer';

// The shapes the cart API returns (backend/src/services/cart.service.ts).
// Ids are numbers here: the server converts PostgreSQL BIGINTs before sending.

export type ServerCartItem = {
  itemId: number;
  productId: number;
  name: string;
  unit: string;
  category: string;
  imageUrl: string | null;
  quantity: number;
  pricePaise: number;
  pricePaiseSeen: number;
  priceChanged: boolean;
  lineTotalPaise: number;
  availableQty: number | null;
  status: ItemStatus;
};

export type ServerCart = {
  storeId: number | null;
  items: ServerCartItem[];
  summary: { itemCount: number; subtotalPaise: number; canCheckout: boolean; issueCount: number };
};

export type SkippedItem = { productId: number; name: string | null; reason: 'not_available' | 'other_store' };
export type MergeResult = { cart: ServerCart; skipped: SkippedItem[]; replayed: boolean };

/** Turns the server's cart into the shape the app's cart state uses. */
export function toCartState(view: ServerCart): CartState {
  return {
    storeId: view.storeId,
    items: view.items.map(
      (i): CartItem => ({
        productId: i.productId,
        name: i.name,
        unit: i.unit,
        category: i.category,
        pricePaise: i.pricePaise, // the CURRENT price, which the order will be charged
        quantity: i.quantity,
        itemId: i.itemId,
        imageUrl: i.imageUrl,
        pricePaiseSeen: i.pricePaiseSeen,
        priceChanged: i.priceChanged,
        availableQty: i.availableQty,
        status: i.status,
      }),
    ),
  };
}

export const fetchServerCart = () => api<ServerCart>('/cart');

export const addServerItem = (storeId: number, productId: number, quantity = 1) =>
  api<ServerCart>('/cart/items', { method: 'POST', body: JSON.stringify({ storeId, productId, quantity }) });

export const setServerQuantity = (itemId: number, quantity: number) =>
  api<ServerCart>(`/cart/items/${itemId}`, { method: 'PATCH', body: JSON.stringify({ quantity }) });

export const removeServerItem = (itemId: number) => api<ServerCart>(`/cart/items/${itemId}`, { method: 'DELETE' });

export const clearServerCart = () => api<ServerCart>('/cart', { method: 'DELETE' });

export const mergeServerCart = (body: { mergeId: string; storeId: number; items: { productId: number; quantity: number }[] }) =>
  api<MergeResult>('/cart/merge', { method: 'POST', body: JSON.stringify(body) });

export const validateServerCart = (acknowledgePrices: boolean) =>
  api<ServerCart>('/cart/validate', { method: 'POST', body: JSON.stringify({ acknowledgePrices }) });
