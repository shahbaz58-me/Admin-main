import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { isSecureTransport, supabase } from '../lib/supabase';
import {
  GENERIC_LOGIN_ERROR,
  GENERIC_SERVICE_ERROR,
  UNAUTHORIZED_ACCESS_ERROR,
  isExplicitUnauthorizedError,
  isVerifiedAdminSessionClaims,
  loginAdminWithCredentials,
  normalizeAdminRole,
  requestAdminOtp,
  verifyAdminOtp,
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
  password?: string;
  otp?: string;
  captchaToken?: string;
}

interface AuthContextType {
  user: AuthUserSummary | null;
  loading: boolean;
  isAdmin: boolean;
  adminRole: 'superadmin' | 'admin' | null;
  adminEmail: string | null;
  adminUsername: string | null;
  authError: string | null;
  signIn: (credentials?: SignInCredentials) => Promise<void>;
  requestOtp: (
    username: string,
    captchaToken?: string
  ) => Promise<{ maskedEmail: string; expiresIn: number; resendCooldown: number }>;
  verifyOtp: (username: string, otp: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  dismissError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminRole, setAdminRole] = useState<'superadmin' | 'admin' | null>(null);
  const [adminUsername, setAdminUsername] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const mountedRef = useRef<boolean>(true);
  const isLoggingInRef = useRef<boolean>(false);
  const userRef = useRef<AuthUserSummary | null>(null);

  const clearAuthState = useCallback((errorMessage: string | null = null) => {
    if (!mountedRef.current) return;
    userRef.current = null;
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
        // Authoritative backend verification across auth confirmation, public.profiles,
        // active public.admins (admin_get_my_profile), and public.is_admin().
        const [
          { data: profile, error: profileErr },
          { data: isAdminRpc, error: isAdminErr },
          { data: adminProfileRows, error: adminProfileErr },
        ] = await Promise.all([
          supabase
            .from('profiles')
            .select('id, email, role, full_name')
            .eq('id', sessionUser.id)
            .maybeSingle(),
          supabase.rpc('is_admin'),
          supabase.rpc('admin_get_my_profile'),
        ]);

        let resolvedAdminRecord: {
          id?: string | null;
          email?: string | null;
          role?: string | null;
          username?: string | null;
          is_active?: boolean | null;
        } | null = Array.isArray(adminProfileRows)
          ? (adminProfileRows[0] ?? null)
          : (adminProfileRows ?? null);
        let resolvedAdminError: unknown = adminProfileErr;

        const isMissingProfileRpc =
          adminProfileErr !== null &&
          (adminProfileErr.code === 'PGRST202' ||
            /admin_get_my_profile|could not find the function|does not exist/i.test(
              adminProfileErr.message || ''
            ));

        if (isMissingProfileRpc) {
          console.warn(
            'Supabase RPC admin_get_my_profile is not yet deployed on this project (PGRST202). Apply migration 20261202200000_harden_admin_auth_rpc_workflow_and_isolation.sql.'
          );
          const { data: fallbackAdminRow, error: fallbackAdminErr } = await supabase
            .from('admins')
            .select('user_id, email, role, username, is_active')
            .eq('user_id', sessionUser.id)
            .maybeSingle();

          resolvedAdminError = fallbackAdminErr;
          resolvedAdminRecord = fallbackAdminRow
            ? {
                id: fallbackAdminRow.user_id,
                email: fallbackAdminRow.email,
                role: fallbackAdminRow.role,
                username: fallbackAdminRow.username,
                is_active: fallbackAdminRow.is_active === true,
              }
            : null;
        }

        const queryErrors = [profileErr, isAdminErr, resolvedAdminError].filter(Boolean);
        if (queryErrors.length > 0) {
          const hasExplicitUnauthorized = queryErrors.some((err) =>
            isExplicitUnauthorizedError(err)
          );
          if (hasExplicitUnauthorized) {
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
            return;
          }

          // Transient 5xx or network failure: preserve current session without signing out
          if (options.silentRefresh) {
            return;
          }

          if (isLoggingInRef.current) {
            throw new Error(GENERIC_SERVICE_ERROR);
          }

          if (mountedRef.current) {
            setAuthError(
              'Unable to reach authentication service. Please check your connection and retry.'
            );
          }
          return;
        }

        const userMeta = sessionUser as User & {
          confirmed_at?: string | null;
          banned_until?: string | null;
        };

        const authorized = isVerifiedAdminSessionClaims({
          uid: sessionUser.id,
          email: sessionUser.email,
          emailConfirmedAt: sessionUser.email_confirmed_at,
          confirmedAt: userMeta.confirmed_at,
          userRole: sessionUser.role,
          bannedUntil: userMeta.banned_until,
          profile,
          adminRecord: resolvedAdminRecord
            ? {
                id: resolvedAdminRecord.id,
                email: resolvedAdminRecord.email,
                role: resolvedAdminRecord.role,
                username: resolvedAdminRecord.username,
                is_active: resolvedAdminRecord.is_active !== false,
              }
            : null,
          isAdminRpcResult: isAdminRpc === true,
        });

        if (!authorized || !profile || !resolvedAdminRecord) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
          return;
        }

        if (!mountedRef.current) return;

        const resolvedUsername =
          resolvedAdminRecord.username?.trim() || options.preferredUsername?.trim() || undefined;
        const resolvedDisplay =
          profile.full_name?.trim() || resolvedUsername || sessionUser.email || 'Studio Admin';
        const resolvedRole = normalizeAdminRole(resolvedAdminRecord.role) || 'admin';

        const verifiedUser: AuthUserSummary = {
          uid: sessionUser.id,
          email: sessionUser.email || null,
          emailVerified: Boolean(sessionUser.email_confirmed_at || userMeta.confirmed_at),
          displayName: resolvedDisplay,
          username: resolvedUsername,
        };
        userRef.current = verifiedUser;
        setUser(verifiedUser);
        setAdminUsername(resolvedUsername || null);
        setAdminRole(resolvedRole);
        setIsAdmin(true);
        setAuthError(null);
      } catch (err: unknown) {
        if (isExplicitUnauthorizedError(err)) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
          return;
        }

        if (options.silentRefresh) {
          return;
        }

        if (isLoggingInRef.current) {
          throw err instanceof Error ? err : new Error(GENERIC_SERVICE_ERROR);
        }

        if (mountedRef.current) {
          setAuthError(
            'Unable to reach authentication service. Please check your connection and retry.'
          );
        }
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
            const isExplicitExpired =
              !refreshError ||
              isExplicitUnauthorizedError(refreshError) ||
              /invalid.*grant|refresh_token_not_found|invalid refresh token/i.test(
                refreshError.message || ''
              );
            if (isExplicitExpired) {
              await client.auth.signOut({ scope: 'local' }).catch(() => {});
              clearAuthState('Your session has expired. Please sign in again.');
            } else if (mountedRef.current) {
              setAuthError(
                'Unable to reach authentication service. Please check your connection and retry.'
              );
              setLoading(false);
            }
            return;
          }
          await verifyAdminSession(refreshed.session.user);
          return;
        }

        await verifyAdminSession(session.user);
      } catch {
        if (mountedRef.current) {
          setLoading(false);
        }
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
        if (userRef.current) {
          void verifyAdminSession(session.user, { silentRefresh: true });
        } else {
          setLoading(true);
          void verifyAdminSession(session.user);
        }
      }
    });

    let lastRevalidatedAt = 0;
    const revalidateActiveAdmin = async () => {
      if (!mountedRef.current || isLoggingInRef.current) return;
      const now = Date.now();
      if (now - lastRevalidatedAt < 15_000) return;
      lastRevalidatedAt = now;

      let liveUser: User | null = null;
      let userErr: unknown = null;
      try {
        const res = await client.auth.getUser();
        liveUser = res.data.user;
        userErr = res.error;
      } catch (err: unknown) {
        userErr = err;
      }

      if (!mountedRef.current) return;

      if (userErr) {
        if (isExplicitUnauthorizedError(userErr)) {
          await client.auth.signOut({ scope: 'local' }).catch(() => {});
          clearAuthState(UNAUTHORIZED_ACCESS_ERROR);
        }
        return;
      }

      if (!liveUser) {
        const {
          data: { session },
        } = await client.auth.getSession().catch(() => ({ data: { session: null } }));
        if (!session?.user) {
          clearAuthState(null);
        }
        return;
      }

      await verifyAdminSession(liveUser, { silentRefresh: true });
    };

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void revalidateActiveAdmin();
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    const intervalId = window.setInterval(() => {
      void revalidateActiveAdmin();
    }, 60_000);

    return () => {
      mountedRef.current = false;
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(intervalId);
      subscription.unsubscribe();
    };
  }, [clearAuthState, verifyAdminSession]);

  const handleRequestOtp = async (
    username: string,
    captchaToken?: string
  ): Promise<{ maskedEmail: string; expiresIn: number; resendCooldown: number }> => {
    if (!supabase) {
      const err = 'Authentication service is not configured.';
      setAuthError(err);
      throw new Error(err);
    }

    const cleanUsername = username.trim();
    if (!cleanUsername) {
      const err = 'Please enter your administrator username.';
      setAuthError(err);
      throw new Error(err);
    }

    setAuthError(null);
    try {
      const result = await requestAdminOtp({
        username: cleanUsername,
        captchaToken,
      });
      return {
        maskedEmail: result.maskedEmail,
        expiresIn: result.expiresIn,
        resendCooldown: result.resendCooldown,
      };
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to send verification code. Please try again.';
      setAuthError(message);
      throw err;
    }
  };

  const handleVerifyOtp = async (username: string, otp: string): Promise<void> => {
    if (!supabase) {
      setAuthError('Authentication service is not configured.');
      return;
    }

    const cleanUsername = username.trim();
    const cleanOtp = otp.trim().replace(/\s+/g, '');

    if (!cleanUsername || !cleanOtp) {
      setAuthError('Please enter both your administrator username and the 6-digit verification code.');
      return;
    }

    isLoggingInRef.current = true;
    setLoading(true);
    setAuthError(null);

    try {
      // 1. Authenticate through the protected Supabase Edge Function (OTP verification + server rate limiting)
      const result = await verifyAdminOtp({
        username: cleanUsername,
        otp: cleanOtp,
      });

      // 2. Establish authenticated session in Supabase client
      const { data: sessionData, error: setSessionErr } = await supabase.auth.setSession({
        access_token: result.session.access_token,
        refresh_token: result.session.refresh_token,
      });

      if (setSessionErr || !sessionData.session?.user) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error('Failed to establish secure session. Please try again.');
      }

      // 3. Authoritative database-backed admin check (verified email, active admins row, profiles.role = 'admin', is_admin())
      await verifyAdminSession(sessionData.session.user, {
        preferredUsername: result.admin.username,
      });
    } catch (err: unknown) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Invalid or expired verification code.';
      clearAuthState(message);
      throw err;
    } finally {
      isLoggingInRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  };

  const handleSignIn = async (credentials?: SignInCredentials) => {
    if (!supabase) {
      setAuthError('Authentication service is not configured.');
      return;
    }

    const rawUsername = (credentials?.username || credentials?.email || '').trim();

    // If OTP is provided, perform OTP verification
    if (credentials?.otp) {
      await handleVerifyOtp(rawUsername, credentials.otp);
      return;
    }

    const rawPassword = credentials?.password || '';

    if (!rawUsername || !rawPassword) {
      setAuthError(GENERIC_LOGIN_ERROR);
      return;
    }

    isLoggingInRef.current = true;
    setLoading(true);
    setAuthError(null);

    try {
      // 1. Authenticate through the protected Supabase Edge Function (Turnstile/PoW + server-side rate limits)
      const result = await loginAdminWithCredentials({
        username: rawUsername,
        password: rawPassword,
        captchaToken: credentials?.captchaToken,
      });

      // 2. Establish authenticated session in Supabase client
      const { data: sessionData, error: setSessionErr } = await supabase.auth.setSession({
        access_token: result.session.access_token,
        refresh_token: result.session.refresh_token,
      });

      if (setSessionErr || !sessionData.session?.user) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error('Failed to establish secure session. Please try again.');
      }

      // 3. Authoritative database-backed admin check (verified email, active admins row, profiles.role = 'admin', is_admin())
      await verifyAdminSession(sessionData.session.user, {
        preferredUsername: result.admin.username,
      });
    } catch (err: unknown) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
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

  const handleSignInWithGoogle = async () => {
    if (!supabase) {
      setAuthError('Authentication service is not configured.');
      return;
    }

    if (!isSecureTransport()) {
      setAuthError('Secure HTTPS connection is required for administrator access.');
      return;
    }

    if (typeof window === 'undefined') {
      setAuthError('Google sign-in is only available in a browser.');
      return;
    }

    setLoading(true);
    setAuthError(null);

    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });

      if (error) {
        throw error;
      }
    } catch {
      setLoading(false);
      setAuthError(
        'Google sign-in could not start. Confirm that Google is enabled and this site URL is allowed in Supabase Auth redirect settings.'
      );
    }
  };

  const handleSignOut = async () => {
    if (!supabase) {
      clearAuthState(null);
      return;
    }

    try {
      // Server-side audit log for admin session termination
      await supabase.rpc('log_admin_audit_event', {
        p_event_type: 'logout',
        p_details: {},
      });
    } catch {
      // Best-effort audit logging before revoking session
    }

    try {
      await supabase.auth.signOut({ scope: 'global' });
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
        requestOtp: handleRequestOtp,
        verifyOtp: handleVerifyOtp,
        signInWithGoogle: handleSignInWithGoogle,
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
