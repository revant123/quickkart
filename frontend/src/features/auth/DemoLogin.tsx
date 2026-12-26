import { useState } from 'react';
import { useNavigate } from 'react-router';
import { errorMessage } from '../../services/apiClient';
import type { Role } from '../../types/api';
import { useStore } from '../store/StoreContext';
import { useDemoEnabled, useDemoLogin } from './useAuth';

const ROLES: { role: Role; title: string; does: string }[] = [
  { role: 'customer', title: 'Customer', does: 'Shop and order' },
  { role: 'admin', title: 'Admin', does: 'Pack orders, edit stock' },
  { role: 'rider', title: 'Rider', does: 'Pick up and deliver' },
];

/** Where each role starts. `from` is the page that asked for a login, if that role can open it. */
function startPage(role: Role, from: string) {
  const area = from.startsWith('/admin') ? 'admin' : from.startsWith('/rider') ? 'rider' : 'customer';
  if (area === role) return from;
  return role === 'admin' ? '/admin' : role === 'rider' ? '/rider' : '/';
}

/**
 * Instant login for visitors: one tap as a sample customer, admin or rider of a store.
 * Shown only if the server has demo mode on (DEMO_LOGIN=true); the server decides who you become.
 */
export function DemoLogin({ returnTo }: { returnTo: string }) {
  const enabled = useDemoEnabled();
  const login = useDemoLogin();
  const navigate = useNavigate();
  const { stores, storeId, setStoreId } = useStore();
  const [picked, setPicked] = useState<number | null>(null);
  const store = picked ?? storeId;

  if (!enabled) return null;

  const go = (role: Role) =>
    login.mutate({ role, storeId: store }, {
      onSuccess: (user) => {
        // Shop at the same store, so your order reaches the admin and riders you can log in as
        if (user.store_id) setStoreId(Number(user.store_id));
        navigate(startPage(role, returnTo), { replace: true });
      },
    });

  return (
    <section className="demo-login" aria-labelledby="demo-title">
      <h2 id="demo-title">Instant login</h2>
      <p className="muted small">
        No sign-up. To follow one order all the way, use the same store for all three.
      </p>
      <div className="field">
        <label htmlFor="demo-store">Store</label>
        <select id="demo-store" className="select" value={store ?? ''} onChange={(e) => setPicked(Number(e.target.value))}>
          {stores.map((s) => <option key={s.id} value={s.id}>{s.name}, {s.city}</option>)}
        </select>
      </div>
      <div className="demo-roles">
        {ROLES.map((r) => (
          <button key={r.role} type="button" className="demo-role" disabled={login.isPending} onClick={() => go(r.role)}>
            <strong>{login.isPending && login.variables.role === r.role ? 'Logging in…' : r.title}</strong>
            <span>{r.does}</span>
          </button>
        ))}
      </div>
      {login.isError && <div className="notice error" role="alert">{errorMessage(login.error)}</div>}
      <p className="muted small demo-note">
        These accounts are shared with other visitors, so don’t enter your real address or phone number.
      </p>
      <p className="demo-or"><span>or use your own account</span></p>
    </section>
  );
}
