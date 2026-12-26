import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../services/apiClient';
import type { Role, User } from '../../types/api';
import { readStorage, writeStorage } from '../../utils/storage';

/**
 * Who is logged in? This is SERVER state (the session lives in an httpOnly cookie
 * the page can't read), so we ask the API: GET /auth/me. A 401 just means "logged out".
 */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<User>('/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
}

type Credentials = { email: string; password: string };

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (c: Credentials) =>
      api<User>('/auth/login', { method: 'POST', body: JSON.stringify(c) }),
    onSuccess: (user) => qc.setQueryData(['me'], user),
  });
}

/** Does this server offer instant login (demo mode)? */
export function useDemoEnabled() {
  const q = useQuery({
    queryKey: ['demo'],
    queryFn: () => api<{ enabled: boolean }>('/auth/demo'),
    staleTime: Infinity,
  });
  return q.data?.enabled ?? false;
}

const DEMO_KEY = 'qk.demo'; // which demo person this browser was, per role and store

/**
 * One-tap login as a sample customer, admin or rider. Asks for the same person as last
 * time, so after a turn as the admin you come back as the customer who placed the order.
 */
export function useDemoLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ role, storeId }: { role: Role; storeId: number | null }) => {
      const before = readStorage<Record<string, string>>(DEMO_KEY, {});
      return api<User>('/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ role, storeId: storeId ?? undefined, userId: before[`${role}:${storeId}`] }),
      });
    },
    onSuccess: (user) => {
      const people = readStorage<Record<string, string>>(DEMO_KEY, {});
      writeStorage(DEMO_KEY, { ...people, [`${user.role}:${user.store_id}`]: user.id });
      // Nothing the previous person saw may show up for this one
      for (const key of ['orders', 'admin', 'rider', 'addresses']) qc.removeQueries({ queryKey: [key] });
      qc.setQueryData(['me'], user);
    },
  });
}

export function useRegister() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (c: Credentials & { name: string }) =>
      api<User>('/auth/register', { method: 'POST', body: JSON.stringify(c) }),
    onSuccess: (user) => qc.setQueryData(['me'], user),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      qc.removeQueries({ queryKey: ['orders'] });
      qc.removeQueries({ queryKey: ['admin'] });
      qc.removeQueries({ queryKey: ['rider'] });
      qc.removeQueries({ queryKey: ['addresses'] });
      qc.setQueryData(['me'], null);
    },
  });
}
