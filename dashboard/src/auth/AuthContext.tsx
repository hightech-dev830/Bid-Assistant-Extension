import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setUnauthorizedHandler, tokenStore } from '../api/client';
import { authApi } from '../api/jobLinks';

const USER_KEY = 'bid-dashboard.username';

interface AuthValue {
  token: string | null;
  username: string | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);

/** Logs in with the backend's users (the same account as the extension). */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [token, setToken] = useState(tokenStore.get);
  const [username, setUsername] = useState(() => localStorage.getItem(USER_KEY));

  const logout = useCallback(() => {
    tokenStore.clear();
    localStorage.removeItem(USER_KEY);
    setToken(null);
    setUsername(null);
    qc.clear();
  }, [qc]);

  useEffect(() => setUnauthorizedHandler(logout), [logout]);

  const login = useCallback(async (name: string, password: string) => {
    const res = await authApi.login(name, password);
    tokenStore.set(res.token);
    localStorage.setItem(USER_KEY, res.username);
    setToken(res.token);
    setUsername(res.username);
  }, []);

  const value = useMemo(() => ({ token, username, login, logout }), [token, username, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
