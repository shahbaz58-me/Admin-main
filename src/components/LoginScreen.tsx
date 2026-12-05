import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Shield,
  Lock,
  User as UserIcon,
  Eye,
  EyeOff,
  AlertTriangle,
  Loader2,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GENERIC_LOGIN_ERROR, fetchAdminAuthChallenge } from '../lib/adminAuth';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

export const LoginScreen: React.FC = () => {
  const { user, isAdmin, loading, authError, signIn, signInWithGoogle, signOut, dismissError } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string>('');
  const [challengeMode, setChallengeMode] = useState<'loading' | 'turnstile' | 'pow' | 'error'>(
    'loading'
  );
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string>('');

  const mountedRef = useRef(true);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadChallenge = useCallback(async (): Promise<'turnstile' | 'pow' | 'error'> => {
    if (mountedRef.current) {
      setChallengeMode('loading');
    }

    try {
      const challenge = await fetchAdminAuthChallenge();
      if (!mountedRef.current) return 'error';

      if (challenge.mode === 'turnstile') {
        const resolvedSiteKey =
          challenge.siteKey ||
          ((import.meta.env?.VITE_TURNSTILE_SITE_KEY as string | undefined) || '').trim();
        if (!resolvedSiteKey) {
          setTurnstileSiteKey('');
          setCaptchaToken('');
          setChallengeMode('error');
          setLocalError(
            'Security verification is enabled on the server, but the Turnstile site key is not configured.'
          );
          return 'error';
        }
        setTurnstileSiteKey(resolvedSiteKey);
        setChallengeMode('turnstile');
        return 'turnstile';
      }

      setTurnstileSiteKey('');
      setCaptchaToken('');
      setChallengeMode('pow');
      return 'pow';
    } catch (err: unknown) {
      if (!mountedRef.current) return 'error';
      setTurnstileSiteKey('');
      setCaptchaToken('');
      setChallengeMode('error');
      setLocalError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to initialize security verification. Please try again.'
      );
      return 'error';
    }
  }, []);

  useEffect(() => {
    if (user && !isAdmin) return;
    void loadChallenge();
  }, [user, isAdmin, loadChallenge]);

  useEffect(() => {
    if (
      authError &&
      /security verification/i.test(authError) &&
      challengeMode !== 'loading'
    ) {
      void loadChallenge();
    }
  }, [authError, challengeMode, loadChallenge]);

  useEffect(() => {
    if (challengeMode !== 'turnstile' || !turnstileSiteKey || !turnstileContainerRef.current) {
      return;
    }

    let cancelled = false;
    const renderWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !window.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
      }
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: turnstileSiteKey,
        theme: 'light',
        callback: (token: string) => {
          setCaptchaToken(token);
          setLocalError(null);
        },
        'expired-callback': () => {
          setCaptchaToken('');
        },
        'error-callback': () => {
          setCaptchaToken('');
        },
      });
    };

    let existingScript: HTMLScriptElement | null = null;
    if (window.turnstile) {
      renderWidget();
    } else {
      existingScript = document.querySelector<HTMLScriptElement>(
        'script[data-turnstile-api="true"]'
      );
      if (existingScript) {
        existingScript.addEventListener('load', renderWidget);
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.setAttribute('data-turnstile-api', 'true');
        script.onload = renderWidget;
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (existingScript) {
        existingScript.removeEventListener('load', renderWidget);
      }
      if (turnstileWidgetIdRef.current && window.turnstile) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [challengeMode, turnstileSiteKey]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || loading || challengeMode === 'loading') return;

    setLocalError(null);
    dismissError();

    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setLocalError(GENERIC_LOGIN_ERROR);
      return;
    }

    if (trimmedUsername.includes('@')) {
      setLocalError('Sign in using your assigned admin username (e.g. PressAdmin), not your email address.');
      return;
    }

    let activeChallengeMode = challengeMode;
    if (activeChallengeMode === 'error') {
      activeChallengeMode = await loadChallenge();
      if (activeChallengeMode !== 'pow') {
        return;
      }
    }

    if (activeChallengeMode === 'turnstile' && !captchaToken) {
      setLocalError('Please complete the security verification check.');
      return;
    }

    setSubmitting(true);
    try {
      await signIn({
        username: trimmedUsername,
        password,
        ...(activeChallengeMode === 'turnstile' && captchaToken ? { captchaToken } : {}),
      });
      setPassword('');
    } finally {
      setSubmitting(false);
      if (
        activeChallengeMode === 'turnstile' &&
        turnstileWidgetIdRef.current &&
        window.turnstile
      ) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setCaptchaToken('');
      }
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || loading || googleSigningIn) return;

    setLocalError(null);
    dismissError();
    setGoogleSigningIn(true);

    try {
      await signInWithGoogle();
    } finally {
      if (mountedRef.current) {
        setGoogleSigningIn(false);
      }
    }
  };

  const displayedError = localError || authError;
  const isBusy = submitting || loading;

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      {/* Background subtle soft green glow */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-emerald-100/60 via-transparent to-transparent pointer-events-none" />

      <div className="relative w-full max-w-md bg-white border border-slate-200 rounded-3xl shadow-xl p-8 space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="w-14 h-14 rounded-2xl bg-emerald-600 flex items-center justify-center text-white font-extrabold text-2xl mx-auto shadow-md shadow-emerald-600/20">
            PR
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Press Ready Art</h1>
          <p className="text-sm text-slate-500">
            Pre-Press Studio Administration &amp; Client Brief Portal
          </p>
        </div>

        {/* Access Denied State (Session lacks active administrator privileges) */}
        {user && !isAdmin ? (
          <div className="p-5 bg-rose-50 border border-rose-200 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-rose-800 font-bold text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600" />
              <span>Unauthorized Account</span>
            </div>
            <p className="text-sm text-slate-700 leading-relaxed">
              This session is not authorized for Press Ready Art administrator access.
            </p>
            <p className="text-xs text-slate-600">
              Only authorized studio administrators verified by database security policies can access orders, quotes, payments, and deliverables.
            </p>

            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={signOut}
                className="w-full py-2.5 px-4 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition-colors cursor-pointer shadow-2xs"
              >
                Return to Admin Login
              </button>
            </div>
          </div>
        ) : (
          /* Username + Password Login Form */
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="p-4 bg-emerald-50/60 border border-emerald-200/80 rounded-2xl text-xs space-y-1.5">
              <div className="flex items-center gap-2 text-emerald-800 font-bold text-sm">
                <Shield className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Zero-Trust Admin Protection</span>
              </div>
              <p className="text-slate-600 leading-relaxed text-xs">
                Secured via Supabase Edge Function authentication, Turnstile/rate-limiting abuse prevention, strict admin profile verification, and Row Level Security.
              </p>
            </div>

            {displayedError && (
              <div
                role="alert"
                className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2 font-medium"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{displayedError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="admin-username"
                className="block text-xs font-semibold text-slate-700"
              >
                Username
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="admin-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  disabled={isBusy}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (displayedError) {
                      setLocalError(null);
                      dismissError();
                    }
                  }}
                  placeholder="Enter admin username (e.g. PressAdmin)"
                  className="w-full pl-10 pr-4 py-2.5 text-sm text-slate-900 bg-slate-50/70 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 disabled:opacity-60 transition-all"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-password"
                className="block text-xs font-semibold text-slate-700"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="admin-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  disabled={isBusy}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (displayedError) {
                      setLocalError(null);
                      dismissError();
                    }
                  }}
                  placeholder="Enter password"
                  className="w-full pl-10 pr-11 py-2.5 text-sm text-slate-900 bg-slate-50/70 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 disabled:opacity-60 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={isBusy}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {challengeMode === 'turnstile' && turnstileSiteKey && (
              <div className="pt-1 flex justify-center">
                <div ref={turnstileContainerRef} />
              </div>
            )}

            <button
              type="submit"
              disabled={isBusy || challengeMode === 'loading'}
              className="w-full flex items-center justify-center gap-2.5 py-3 px-5 rounded-2xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 border border-emerald-700/20 transition-all shadow-sm hover:shadow disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {isBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Authenticating...</span>
                </>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            <div className="flex items-center gap-3 py-1" aria-hidden="true">
              <div className="h-px flex-1 bg-slate-200" />
              <span className="text-[10px] font-semibold tracking-wider text-slate-400">OR</span>
              <div className="h-px flex-1 bg-slate-200" />
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isBusy || googleSigningIn}
              className="w-full flex items-center justify-center gap-3 py-3 px-5 rounded-2xl text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 transition-colors shadow-2xs disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {googleSigningIn ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <span className="w-5 h-5 flex items-center justify-center rounded-full border border-slate-200 text-sm font-extrabold text-[#4285F4]">
                  G
                </span>
              )}
              <span>{googleSigningIn ? 'Connecting to Google...' : 'Continue with Google'}</span>
            </button>

            <p className="text-[10px] leading-relaxed text-center text-slate-400">
              Google sign-in is restricted to pre-authorized, active studio administrators.
            </p>
          </form>
        )}

        {/* Footer Notice */}
        <div className="pt-4 border-t border-slate-100 text-center text-xs text-slate-500">
          Press Ready Art Pre-Press System · Protected by Supabase Auth &amp; RLS
        </div>
      </div>
    </div>
  );
};
