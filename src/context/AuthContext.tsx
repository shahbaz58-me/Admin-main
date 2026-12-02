import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { isSecureTransport, supabase } from '../lib/supabase';
import {
  GENERIC_LOGIN_ERROR,
  SUPER_ADMIN_EMAIL,
  UNAUTHORIZED_ACCESS_ERROR,
  resolveAdminIdentifier,
} from '../lib/adminAuth';

export interface AuthUserSummary {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName?: string;
  photoURL?: string;
  username?: string;
}

export interface SignInCredentials {
  username?: string;
  email?: string;
  password: string;
  captchaToken?: string;
}

interface AuthContextType {
  user: AuthUserSummary | null;
  loading: boolean;
  isAdmin: boolean;
  adminRole: 'superadmin' | 'admin' | 'designer' | null;
  adminEmail: string | null;
  adminUsername: string | null;
  authError: string | null;
  signIn: (credentials?: SignInCredentials) => Promise<void>;
  signOut: () => Promise<void>;
  dismissError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminRole, setAdminRole] = useState<'superadmin' | 'admin' | 'designer' | null>(null);
  const [adminUsername, setAdminUsername] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const mountedRef = useRef<boolean>(true);
  const isLoggingInRef = useRef<boolean>(false);

  const clearAuthState = useCallback((errorMessage: string | null = null) => {
    if (!mountedRef.current) return;
    setUser(null);
    setIsAdmin(false);
    setAdminRole(null);
    setAdminUsername(null);
    setAuthError(errorMessage);
    setLoading(false);
  }, []);

  const verifyAdminSession = useCallback(
    async (
      sessionUser: User | null,
      options: { silentRefresh?: boolean; preferredUsername?: string } = {}
    ) => {
      if (!sessionUser || !supabase) {
        clearAuthState(null);
        return;
      }

      if (!isSecureTransport()) {
        await supabase.auth.signOut().catch(() => {});
        clearAuthState('Secure HTTPS connection is required for administrator access.');
        return;
      }

      if (!options.silentRefresh) {
        setAuthError(null);
      }

      try {
        // Strict Admin Access Check:
        // 1. Verify user email is exactly txrespect6@gmail.com
        const userEmail = (sessionUser.email || '').trim().toLowerCase();
        const isSuperAdminEmail = userEmail === SUPER_ADMIN_EMAIL.toLowerCase();

        // 2. Verify user's role in public.profiles is 'admin'
        const { data: profile, error: profileErr } = await supabase
          .from('profiles')
          .select('role, full_name')
          .eq('id', sessionUser.id)
          .maybeSingle();

        const isAdminRole = !profileErr && profile?.role === 'admin';

        // If any check fails, immediately sign out and report 'Unauthorized Access'
        if (!isSuperAdminEmail || !isAdminRole) {
          await supabase.auth.signOut().catch(() => {});
          clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
          return;
        }

        if (!mountedRef.current) return;

        const resolvedDisplay = profile?.full_name || options.preferredUsername || 'PressAdmin';
        setUser({
          uid: sessionUser.id,
          email: sessionUser.email || SUPER_ADMIN_EMAIL,
          emailVerified: !!sessionUser.email_confirmed_at,
          displayName: resolvedDisplay,
          username: options.preferredUsername || 'PressAdmin',
        });
        setAdminUsername(options.preferredUsername || 'PressAdmin');
        setAdminRole('admin');
        setIsAdmin(true);
        setAuthError(null);
      } catch {
        await supabase.auth.signOut().catch(() => {});
        clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [clearAuthState]
  );

  useEffect(() => {
    mountedRef.current = true;

    const client = supabase;
    if (!client) {
      setLoading(false);
      setAuthError('Authentication service is not configured.');
      return () => {
        mountedRef.current = false;
      };
    }

    const initializeSession = async () => {
      try {
        const {
          data: { session },
        } = await client.auth.getSession();

        if (!mountedRef.current) return;

        if (!session?.user) {
          clearAuthState(null);
          return;
        }

        // Enforce session expiry / refresh proactively
        const expiresAtMs = (session.expires_at ?? 0) * 1000;
        if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
          const { data: refreshed, error: refreshError } = await client.auth.refreshSession();
          if (refreshError || !refreshed.session?.user) {
            await client.auth.signOut({ scope: 'local' }).catch(() => {});
            clearAuthState('Your session has expired. Please sign in again.');
            return;
          }
          await verifyAdminSession(refreshed.session.user);
          return;
        }

        await verifyAdminSession(session.user);
      } catch {
        clearAuthState(null);
      }
    };

    void initializeSession();

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, session) => {
      if (!mountedRef.current) return;
      if (isLoggingInRef.current) return;

      if (event === 'SIGNED_OUT' || !session?.user) {
        clearAuthState(null);
        return;
      }

      if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        void verifyAdminSession(session.user, { silentRefresh: true });
        return;
      }

      if (event === 'SIGNED_IN') {
        setLoading(true);
        void verifyAdminSession(session.user);
      }
    });

    return () => {
      mountedRef.current = false;
      subscription.unsubscribe();
    };
  }, [clearAuthState, verifyAdminSession]);

  const handleSignIn = async (credentials?: SignInCredentials) => {
    if (!supabase) {
      setAuthError('Authentication service is not configured.');
      return;
    }

    const rawIdentifier = (credentials?.username || credentials?.email || '').trim();
    const rawPassword = credentials?.password || '';

    if (!rawIdentifier || !rawPassword) {
      setAuthError(GENERIC_LOGIN_ERROR);
      return;
    }

    isLoggingInRef.current = true;
    setLoading(true);
    setAuthError(null);

    try {
      const emailToUse = resolveAdminIdentifier(rawIdentifier);

      const { data: signInData, error: signInError } =
        await supabase.auth.signInWithPassword({
          email: emailToUse,
          password: rawPassword,
        });

      if (signInError || !signInData.user) {
        throw new Error(signInError?.message || GENERIC_LOGIN_ERROR);
      }

      const sessionUser = signInData.user;
      const userEmail = (sessionUser.email || '').trim().toLowerCase();
      const isSuperAdminEmail = userEmail === SUPER_ADMIN_EMAIL.toLowerCase();

      // Strict Admin Access Check: Verify user role in public.profiles is 'admin'
      const { data: profile, error: profileErr } = await supabase
        .from('profiles')
        .select('role, full_name')
        .eq('id', sessionUser.id)
        .maybeSingle();

      const isAdminRole = !profileErr && profile?.role === 'admin';

      if (!isSuperAdminEmail || !isAdminRole) {
        // Immediately sign out unauthorized account and display 'Unauthorized Access'
        await supabase.auth.signOut().catch(() => {});
        clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
        return;
      }

      if (!mountedRef.current) return;

      const resolvedDisplay =
        profile?.full_name || (rawIdentifier.includes('@') ? 'PressAdmin' : rawIdentifier);
      setUser({
        uid: sessionUser.id,
        email: sessionUser.email || SUPER_ADMIN_EMAIL,
        emailVerified: !!sessionUser.email_confirmed_at,
        displayName: resolvedDisplay,
        username: 'PressAdmin',
      });
      setAdminUsername('PressAdmin');
      setAdminRole('admin');
      setIsAdmin(true);
      setAuthError(null);
    } catch (err: unknown) {
      await supabase.auth.signOut().catch(() => {});
      const message =
        err instanceof Error && err.message
          ? err.message
          : GENERIC_LOGIN_ERROR;
      clearAuthState(message);
    } finally {
      isLoggingInRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  };

  const handleSignOut = async () => {
    if (!supabase) {
      clearAuthState(null);
      return;
    }

    try {
      await supabase.auth.signOut();
    } catch {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    } finally {
      clearAuthState(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        adminRole,
        adminEmail: user?.email || null,
        adminUsername,
        authError,
        signIn: handleSignIn,
        signOut: handleSignOut,
        dismissError: () => setAuthError(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
