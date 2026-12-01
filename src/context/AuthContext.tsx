import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { normalizeEmail } from '../lib/validation';

export interface SupabaseAdminUser {
  id: string;
  email: string;
  role: 'superadmin' | 'admin' | 'designer';
  addedAt: string;
  addedBy?: string;
}

interface AuthContextType {
  user: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    displayName?: string;
    photoURL?: string;
  } | null;
  loading: boolean;
  isAdmin: boolean;
  adminRole: 'superadmin' | 'admin' | 'designer' | null;
  adminEmail: string | null;
  authError: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  dismissError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<{
    uid: string;
    email: string | null;
    emailVerified: boolean;
    displayName?: string;
    photoURL?: string;
  } | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminRole, setAdminRole] = useState<'superadmin' | 'admin' | 'designer' | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const verifyAdminSession = async (sessionUser: any) => {
    if (!sessionUser || !sessionUser.email) {
      setUser(null);
      setIsAdmin(false);
      setAdminRole(null);
      setLoading(false);
      return;
    }

    const normalizedUserEmail = normalizeEmail(sessionUser.email);
    const meta = sessionUser.user_metadata || sessionUser.identities?.[0]?.identity_data || {};
    setUser({
      uid: sessionUser.id,
      email: sessionUser.email,
      emailVerified: true,
      displayName: meta.full_name || meta.name || sessionUser.email.split('@')[0],
      photoURL: meta.avatar_url || meta.picture || '',
    });
    setAuthError(null);

    if (!supabase) {
      setAuthError('Supabase client not initialized.');
      setLoading(false);
      return;
    }

    try {
      // 1. Check database-side is_admin() function
      const { data: isAdminRpc, error: rpcError } = await supabase.rpc('is_admin');
      if (!rpcError && isAdminRpc === true) {
        setIsAdmin(true);
        setAdminRole('superadmin');
        setLoading(false);
        return;
      }

      // 2. Check public.admins table directly by email or user id
      const { data: adminRecord, error: adminError } = await supabase
        .from('admins' as any)
        .select('*')
        .or(`id.eq.${sessionUser.id},email.eq.${normalizedUserEmail}`)
        .maybeSingle();

      if (!adminError && adminRecord) {
        setIsAdmin(true);
        setAdminRole((adminRecord as any).role || 'admin');
      } else {
        setIsAdmin(false);
        setAdminRole(null);
        setAuthError('Access denied: Your account is not authorized as an administrator.');
      }
    } catch (err: unknown) {
      console.error('Error verifying admin status via Supabase:', err);
      setIsAdmin(false);
      setAdminRole(null);
      setAuthError(err instanceof Error ? err.message : 'Failed to verify admin status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      setAuthError('Supabase connection is not configured.');
      return;
    }

    let mounted = true;

    // Get initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      if (session?.user) {
        void verifyAdminSession(session.user);
      } else {
        setUser(null);
        setIsAdmin(false);
        setAdminRole(null);
        setLoading(false);
      }
    });

    // Listen to auth state changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      if (session?.user) {
        setLoading(true);
        void verifyAdminSession(session.user);
      } else {
        setUser(null);
        setIsAdmin(false);
        setAdminRole(null);
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleSignIn = async () => {
    if (!supabase) {
      setAuthError('Supabase client not connected.');
      return;
    }
    setLoading(true);
    setAuthError(null);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      });
      if (error) throw error;
    } catch (err: unknown) {
      console.error('Sign-in error:', err);
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    if (!supabase) return;
    try {
      await supabase.auth.signOut();
      setUser(null);
      setIsAdmin(false);
      setAdminRole(null);
    } catch (err: unknown) {
      console.error('Sign out failed:', err);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        adminRole,
        adminEmail: user?.email ? normalizeEmail(user.email) : null,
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
