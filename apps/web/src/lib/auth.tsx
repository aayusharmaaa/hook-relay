import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setUnauthorizedHandler, tokenStore } from './api';

interface User {
  id: string;
  name: string;
  email: string;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(() => Boolean(tokenStore.get()));
  const queryClient = useQueryClient();

  const signOut = useCallback(() => {
    tokenStore.set(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(signOut);
    if (!tokenStore.get()) return;
    api
      .get<{ data: User }>('/v1/auth/me')
      .then((r) => setUser(r.data))
      .catch(() => signOut())
      .finally(() => setLoading(false));
  }, [signOut]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      signOut,
      async signIn(email, password) {
        const r = await api.post<{ data: { token: string; user: User } }>('/v1/auth/login', { email, password });
        tokenStore.set(r.data.token);
        setUser(r.data.user);
      },
      async signUp(name, email, password) {
        const r = await api.post<{ data: { token: string; user: User } }>('/v1/auth/register', { name, email, password });
        tokenStore.set(r.data.token);
        setUser(r.data.user);
      },
    }),
    [user, loading, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
