import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { apiGet, apiPost, type MeResponse } from '../../lib/api';

interface AuthState {
  me: MeResponse | undefined;
  isLoading: boolean;
  selectedBranchId: string; // 'all' = consolidated (super admin)
  setSelectedBranchId: (id: string) => void;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [selectedBranchId, setSelectedBranchIdState] = useState<string>(
    () => localStorage.getItem('pos.branchId') ?? 'all',
  );

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => apiGet<MeResponse>('/api/v1/auth/me'),
    retry: false,
    staleTime: 60_000,
  });

  // Keep the selected branch valid for this user.
  useEffect(() => {
    const me = meQuery.data;
    if (!me) return;
    if (selectedBranchId === 'all') {
      if (!me.user.isSuperAdmin && me.branches.length > 0) {
        setSelectedBranchIdState(me.branches[0].id);
      }
    } else if (!me.branches.some((b) => b.id === selectedBranchId)) {
      setSelectedBranchIdState(me.user.isSuperAdmin ? 'all' : (me.branches[0]?.id ?? 'all'));
    }
  }, [meQuery.data, selectedBranchId]);

  const setSelectedBranchId = (id: string) => {
    localStorage.setItem('pos.branchId', id);
    setSelectedBranchIdState(id);
  };

  const login = async (username: string, password: string) => {
    await apiPost('/api/v1/auth/login', { username, password });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };

  const logout = async () => {
    await apiPost('/api/v1/auth/logout').catch(() => undefined);
    queryClient.clear();
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };

  return (
    <AuthContext.Provider
      value={{
        me: meQuery.data,
        isLoading: meQuery.isLoading,
        selectedBranchId,
        setSelectedBranchId,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
