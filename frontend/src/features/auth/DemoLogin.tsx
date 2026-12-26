import { useNavigate } from 'react-router';
import { errorMessage } from '../../services/apiClient';
import type { Role } from '../../types/api';
import { useStore } from '../store/StoreContext';
import { useDemoEnabled, useDemoLogin } from './useAuth';

const ROLES: { role: Role; label: string; start: string }[] = [
  { role: 'customer', label: 'Customer login', start: '/' },
  { role: 'admin', label: 'Admin login', start: '/admin' },
  { role: 'rider', label: 'Rider login', start: '/rider' },
];

/**
 * Instant login: one tap as a sample customer, admin or rider of the store being shopped.
 * Shown only if the server has demo mode on (DEMO_LOGIN=true).
 */
export function DemoLogin({ returnTo }: { returnTo: string }) {
  const enabled = useDemoEnabled();
  const login = useDemoLogin();
  const navigate = useNavigate();
  const { storeId } = useStore();

  if (!enabled) return null;

  const go = (role: Role, start: string) => {
    // A customer sent here from checkout goes back to it; staff start in their own area
    const staffPage = returnTo.startsWith('/admin') || returnTo.startsWith('/rider');
    const to = role === 'customer' && !staffPage ? returnTo : start;
    login.mutate({ role, storeId }, { onSuccess: () => navigate(to, { replace: true }) });
  };

  return (
    <>
      <div className="demo-login" role="group" aria-label="Instant login">
        {ROLES.map((r) => (
          <button key={r.role} type="button" className="btn btn-ghost btn-sm" disabled={login.isPending}
            onClick={() => go(r.role, r.start)}>
            {r.label}
          </button>
        ))}
      </div>
      {login.isError && <div className="notice error" role="alert">{errorMessage(login.error)}</div>}
    </>
  );
}
