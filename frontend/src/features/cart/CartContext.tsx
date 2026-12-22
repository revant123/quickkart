import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { cartReducer, emptyCart, type CartAction, type CartState } from './cartReducer';
import { readStorage, writeStorage } from '../../utils/storage';
import { errorMessage } from '../../services/apiClient';
import { useMe } from '../auth/useAuth';
import {
  addServerItem, clearServerCart, fetchServerCart, mergeServerCart, removeServerItem, setServerQuantity,
  toCartState, validateServerCart, type ServerCart, type SkippedItem,
} from './serverCart';

// ---------------------------------------------------------------------------
// One cart state for the whole app, in two modes:
//
//  - GUEST (not logged in): the cart lives in this browser (localStorage 'qk.cart').
//  - SAVED (logged in): PostgreSQL is the source of truth. The screens show the
//    server's cart. Changes show at once (optimistic) and are sent to the server
//    through one queue, in order. Stock and prices are re-checked when the page
//    is shown again, when the cart opens, and before checkout.
//
// When a guest logs in, their browser cart is merged into the saved cart. The
// browser copy is cleared only after the server has accepted it.
// ---------------------------------------------------------------------------

const GUEST_KEY = 'qk.cart'; // this browser's cart, for a guest
const MERGE_KEY = 'qk.cartMergeId'; // id of the guest-cart merge in progress (a retry reuses it)

type CartCtx = {
  cart: CartState;
  dispatch: (a: CartAction) => void;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  quantityOf: (productId: number) => number;
  /** True when logged in: the cart is the one saved on the server. */
  saved: boolean;
  /** A change or a check is being sent to the server. */
  syncing: boolean;
  /** The last server request failed. The cart now shows the server's version. */
  syncError: string | null;
  /** A one-time message, for example items from a browser cart that were not added. */
  notice: string | null;
  dismissNotice: () => void;
  /** Check the saved cart against today's stock and prices now. */
  refresh: () => void;
  /** Accept the current prices, so the "price changed" notices go away. */
  acknowledgePrices: () => void;
};

const Ctx = createContext<CartCtx | null>(null);

function describeSkipped(skipped: SkippedItem[]): string {
  const names = skipped.map((s) => s.name ?? 'An item').join(', ');
  const why = skipped.some((s) => s.reason === 'other_store')
    ? 'Your saved cart is from another store, so they were not added.'
    : 'This store no longer sells them.';
  return `Not added from your earlier cart: ${names}. ${why}`;
}

export function CartProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  const userId: string | null = me.data?.id ?? null;

  const [cart, setCart] = useState<CartState>(() => readStorage<CartState>(GUEST_KEY, emptyCart));
  const cartRef = useRef(cart); // the latest state, readable straight away (for rapid clicks)
  const [saved, setSaved] = useState(false);
  const savedRef = useRef(false);
  const [isOpen, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const generation = useRef(0); // bumped on login, logout or a user change
  const syncedUser = useRef<string | null>(null);
  const itemIds = useRef(new Map<number, number>()); // productId -> cart item id, from the server
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);

  const apply = useCallback((next: CartState) => {
    cartRef.current = next;
    setCart(next);
  }, []);

  /** Records the server's item ids and returns the cart in the app's shape. */
  const remember = useCallback((view: ServerCart): CartState => {
    itemIds.current = new Map(view.items.map((i) => [i.productId, i.itemId]));
    return toCartState(view);
  }, []);

  /**
   * Runs server requests ONE AT A TIME, in the order they were made, so rapid clicks
   * can't overtake each other. The screen follows only the LAST answer, so an older
   * reply never undoes a newer change that is still on its way.
   */
  const enqueue = useCallback(
    (job: () => Promise<ServerCart | null>) => {
      const gen = generation.current;
      pending.current += 1;
      setSyncing(true);
      queue.current = queue.current.then(async () => {
        try {
          const view = await job();
          if (gen === generation.current) {
            setSyncError(null);
            if (view) {
              const next = remember(view);
              if (pending.current === 1) apply(next);
            }
          }
        } catch (e) {
          if (gen === generation.current) {
            setSyncError(errorMessage(e));
            // Show the server's version again, so the screen never disagrees with the database
            try {
              const next = remember(await fetchServerCart());
              if (pending.current === 1) apply(next);
            } catch {
              /* still offline: keep what is shown, the error message explains */
            }
          }
        } finally {
          pending.current -= 1;
          if (pending.current === 0) setSyncing(false);
        }
      });
    },
    [apply, remember],
  );

  /** Makes one saved line match `want` units. 0 removes it. */
  const changeLine = useCallback(
    async (productId: number, want: number, storeId: number | null): Promise<ServerCart | null> => {
      let itemId = itemIds.current.get(productId);
      let fetched: ServerCart | null = null;
      if (itemId === undefined) {
        // Not known yet: ask the server before deciding what to do
        fetched = await fetchServerCart();
        remember(fetched);
        itemId = itemIds.current.get(productId);
      }
      if (itemId === undefined) {
        // Not in the saved cart after all: add it, or there is nothing to change
        if (want === 0 || storeId === null) return fetched;
        return addServerItem(storeId, productId, want);
      }
      if (want === 0) return removeServerItem(itemId);
      return setServerQuantity(itemId, want);
    },
    [remember],
  );

  /** Merges this browser's guest cart into the saved cart (if there is one), then returns the saved cart. */
  const syncJob = useCallback(async (): Promise<ServerCart> => {
    const guest = readStorage<CartState>(GUEST_KEY, emptyCart);
    if (guest.storeId !== null && guest.items.length > 0) {
      // The same merge id on every try: if a reply is lost and we ask again, nothing is added twice
      const mergeId = readStorage<string | null>(MERGE_KEY, null) ?? crypto.randomUUID();
      writeStorage(MERGE_KEY, mergeId);
      const result = await mergeServerCart({
        mergeId,
        storeId: guest.storeId,
        items: guest.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      });
      // Only now that the server has the items does the browser copy go
      writeStorage(GUEST_KEY, emptyCart);
      writeStorage(MERGE_KEY, null);
      if (result.skipped.length) setNotice(describeSkipped(result.skipped));
      return result.cart;
    }
    return fetchServerCart();
  }, []);

  /** Re-checks the saved cart against stock and prices. Guests have no saved cart to check. */
  const refresh = useCallback(() => {
    if (savedRef.current) enqueue(syncJob);
  }, [enqueue, syncJob]);

  const acknowledgePrices = useCallback(() => {
    if (savedRef.current) enqueue(() => validateServerCart(true));
  }, [enqueue]);

  const dispatch = useCallback(
    (action: CartAction) => {
      if (!savedRef.current) {
        // A guest's cart stays in this browser. Build on what is stored NOW, not on this
        // tab's copy: another tab may have changed it since this tab last read it.
        const next = cartReducer(readStorage<CartState>(GUEST_KEY, emptyCart), action);
        apply(next);
        writeStorage(GUEST_KEY, next);
        return;
      }
      const next = cartReducer(cartRef.current, action);
      apply(next);
      if (action.type === 'add') {
        enqueue(() => addServerItem(action.storeId, action.item.productId));
      } else if (action.type === 'setQty') {
        const want = next.items.find((i) => i.productId === action.productId)?.quantity ?? 0;
        enqueue(() => changeLine(action.productId, want, next.storeId));
      } else if (action.type === 'remove') {
        enqueue(() => changeLine(action.productId, 0, next.storeId));
      } else if (action.type === 'clear') {
        enqueue(() => clearServerCart());
      }
    },
    [apply, enqueue, changeLine],
  );

  // Who is logged in decides which cart this is
  useEffect(() => {
    if (me.isPending) return;
    if (userId === syncedUser.current) return; // already handled for this user
    generation.current += 1; // answers to requests from the previous user are ignored from now on
    itemIds.current = new Map();
    setSyncError(null);
    if (userId === null) {
      // Logged out: this browser's own cart comes back. The saved cart stays on the server.
      syncedUser.current = null;
      savedRef.current = false;
      setSaved(false);
      apply(readStorage<CartState>(GUEST_KEY, emptyCart));
      return;
    }
    // Logged in: show this browser's cart until the merge is done, then the saved cart
    syncedUser.current = userId;
    savedRef.current = true;
    setSaved(true);
    apply(readStorage<CartState>(GUEST_KEY, emptyCart));
    enqueue(syncJob);
  }, [userId, me.isPending, apply, enqueue, syncJob]);

  // A guest's cart changed in another tab of this browser: show that change here too
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (savedRef.current) return; // a saved cart lives on the server, not in this browser
      if (e.key !== GUEST_KEY && e.key !== null) return; // null: the browser's storage was cleared
      apply(readStorage<CartState>(GUEST_KEY, emptyCart));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [apply]);

  // Coming back to the website (another tab, or the phone unlocked) re-checks stock and prices
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const open = useCallback(() => {
    setOpen(true);
    refresh(); // opening the cart re-checks it
  }, [refresh]);
  const close = useCallback(() => setOpen(false), []);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const quantityOf = (productId: number) => cart.items.find((i) => i.productId === productId)?.quantity ?? 0;

  return (
    <Ctx.Provider
      value={{
        cart, dispatch, isOpen, open, close, quantityOf,
        saved, syncing, syncError, notice, dismissNotice, refresh, acknowledgePrices,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useCart() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useCart must be used inside CartProvider');
  return ctx;
}
