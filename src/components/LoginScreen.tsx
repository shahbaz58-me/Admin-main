import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Shield,
  User as UserIcon,
  Lock,
  Eye,
  EyeOff,
  AlertTriangle,
  Loader2,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  fetchAdminAuthChallenge,
  validateAdminUsernameInput,
} from '../lib/adminAuth';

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

const EMAIL_CHAR_BLOCKED_MESSAGE =
  "Email addresses and '@' characters are not allowed. Use your assigned administrator username (e.g., pressadmin).";

export const LoginScreen: React.FC = () => {
  const { user, isAdmin, loading, authError, signIn, signOut, dismissError } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [emailCharHelper, setEmailCharHelper] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Dynamic challenge check: PoW runs silently in the background; Turnstile renders only if configured on server
  const [captchaToken, setCaptchaToken] = useState<string>('');
  const [challengeMode, setChallengeMode] = useState<'pow' | 'turnstile'>('pow');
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

  const checkChallengeMode = useCallback(async () => {
    try {
      const challenge = await fetchAdminAuthChallenge();
      if (!mountedRef.current) return;

      if (challenge.mode === 'turnstile' && challenge.siteKey?.trim()) {
        setTurnstileSiteKey(challenge.siteKey.trim());
        setChallengeMode('turnstile');
      } else {
        setTurnstileSiteKey('');
        setCaptchaToken('');
        setChallengeMode('pow');
      }
    } catch {
      // Keep default silent PoW mode; loginAdminWithCredentials fetches fresh challenge on submit
    }
  }, []);

  useEffect(() => {
    if (user && !isAdmin) return;
    void checkChallengeMode();
  }, [user, isAdmin, checkChallengeMode]);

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

  const handleUsernameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === '@') {
      e.preventDefault();
      setEmailCharHelper(EMAIL_CHAR_BLOCKED_MESSAGE);
    }
  };

  const handleUsernamePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pastedText = e.clipboardData.getData('text');
    if (pastedText.includes('@')) {
      e.preventDefault();
      const sanitizedPaste = pastedText.replace(/@+/g, '');
      const input = e.currentTarget;
      const start = input.selectionStart ?? username.length;
      const end = input.selectionEnd ?? username.length;
      const nextValue = (username.slice(0, start) + sanitizedPaste + username.slice(end)).replace(
        /@+/g,
        ''
      );
      setUsername(nextValue);
      setEmailCharHelper(EMAIL_CHAR_BLOCKED_MESSAGE);
      if (localError || authError) {
        setLocalError(null);
        dismissError();
      }
    }
  };

  const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawValue = e.target.value;
    if (rawValue.includes('@')) {
      setUsername(rawValue.replace(/@+/g, ''));
      setEmailCharHelper(EMAIL_CHAR_BLOCKED_MESSAGE);
    } else {
      setUsername(rawValue);
      if (emailCharHelper) {
        setEmailCharHelper(null);
      }
    }
    if (localError || authError) {
      setLocalError(null);
      dismissError();
    }
  };

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPassword(e.target.value);
    if (localError || authError) {
      setLocalError(null);
      dismissError();
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || loading) return;

    setLocalError(null);
    dismissError();

    const checkedUser = validateAdminUsernameInput(username);
    if (!checkedUser.valid) {
      setLocalError(checkedUser.error);
      return;
    }

    if (!password) {
      setLocalError('Please enter your administrator password.');
      return;
    }

    if (challengeMode === 'turnstile' && !captchaToken) {
      setLocalError('Please complete the security verification check before signing in.');
      return;
    }

    setSubmitting(true);
    try {
      await signIn({
        username: checkedUser.username,
        password,
        captchaToken: challengeMode === 'turnstile' && captchaToken ? captchaToken : undefined,
      });
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
        if (challengeMode === 'turnstile' && turnstileWidgetIdRef.current && window.turnstile) {
          window.turnstile.reset(turnstileWidgetIdRef.current);
          setCaptchaToken('');
        }
      }
    }
  };

  const displayedError = localError || authError;
  const isBusy = submitting || loading;

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-slate-900 flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-4xl bg-white border border-black/[0.08] rounded-2xl shadow-xs grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
        {/* Left Studio Context Column */}
        <div className="lg:col-span-5 bg-slate-50/70 border-b lg:border-b-0 lg:border-r border-black/[0.06] p-7 sm:p-9 flex flex-col justify-between gap-8">
          <div className="space-y-6">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-emerald-600 flex items-center justify-center text-white font-bold text-lg shrink-0">
                PR
              </div>
              <div>
                <h1 className="text-lg font-bold tracking-tight text-slate-900 leading-tight">
                  Press Ready Art
                </h1>
                <p className="text-xs font-medium text-slate-500">
                  Pre-Press Studio Administration
                </p>
              </div>
            </div>

            <div className="border-t border-black/[0.06] pt-6 space-y-4">
              <p className="text-sm font-semibold text-slate-800 leading-snug">
                Studio operations console
              </p>
              <p className="text-xs text-slate-500 leading-relaxed">
                Manage pre-press artwork briefs, send client quotes, verify payments, and deliver print-ready files in real time.
              </p>

              <div className="border-t border-black/[0.06] pt-4 space-y-2 text-xs text-slate-600">
                <p>Orders &amp; Artwork Briefs</p>
                <p>Quoting &amp; Payment Verification</p>
                <p>Deliverables &amp; Client Messaging</p>
              </div>
            </div>
          </div>

          <div className="border-t border-black/[0.06] pt-5 flex items-start gap-2.5 text-xs text-slate-500">
            <Shield className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Protected by server-side credential verification, rate limiting, and database Row Level Security.
            </p>
          </div>
        </div>

        {/* Right Login Form Column */}
        <div className="lg:col-span-7 p-7 sm:p-10 flex flex-col justify-between gap-6">
          {user && !isAdmin ? (
            <div className="space-y-5 my-auto">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-rose-700">Access Restricted</p>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Unauthorized Account
                </h2>
              </div>

              <div
                role="alert"
                className="p-4 bg-rose-50 border border-rose-200 rounded-xl space-y-2"
              >
                <div className="flex items-center gap-2 text-rose-800 font-semibold text-sm">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>Administrator Privileges Required</span>
                </div>
                <p className="text-xs text-slate-700 leading-relaxed">
                  This session is not authorized for Press Ready Art administrator access. Only active administrators verified by database security policies can access the dashboard.
                </p>
              </div>

              <button
                type="button"
                onClick={signOut}
                className="w-full min-h-[44px] py-2.5 px-5 text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              >
                Return to Admin Login
              </button>
            </div>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-5 my-auto" noValidate>
              <div className="space-y-1.5 border-b border-slate-100 pb-4">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Administrator Sign-In
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Sign in using your assigned administrator username and password.
                </p>
              </div>

              {displayedError && (
                <div
                  role="alert"
                  className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-start gap-2.5 font-medium"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                  <span>{displayedError}</span>
                </div>
              )}

              <div className="space-y-2">
                <label
                  htmlFor="admin-username"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Administrator Username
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
                    onKeyDown={handleUsernameKeyDown}
                    onPaste={handleUsernamePaste}
                    onChange={handleUsernameChange}
                    aria-describedby="admin-username-helper"
                    placeholder="pressadmin"
                    className={`w-full min-h-[44px] pl-10 pr-4 py-2.5 text-sm text-slate-900 bg-slate-50/70 border rounded-xl focus:outline-none focus:bg-white focus-visible:ring-2 transition-all disabled:opacity-60 ${
                      emailCharHelper
                        ? 'border-amber-500 focus:border-amber-600 focus-visible:ring-amber-500/20'
                        : 'border-slate-300 focus:border-emerald-600 focus-visible:ring-emerald-600/20'
                    }`}
                  />
                </div>

                {emailCharHelper ? (
                  <p
                    id="admin-username-helper"
                    role="status"
                    className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex items-start gap-2 font-medium leading-relaxed"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 mt-0.5" />
                    <span>{emailCharHelper}</span>
                  </p>
                ) : (
                  <p id="admin-username-helper" className="text-xs text-slate-500 leading-relaxed">
                    Use your assigned administrator username (e.g., pressadmin).
                  </p>
                )}
              </div>

              <div className="space-y-2">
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
                    onChange={handlePasswordChange}
                    placeholder="Enter your password"
                    className="w-full min-h-[44px] pl-10 pr-12 py-2.5 text-sm text-slate-900 bg-slate-50/70 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-emerald-600 focus-visible:ring-2 focus-visible:ring-emerald-600/20 transition-all disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    disabled={isBusy}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {challengeMode === 'turnstile' && turnstileSiteKey && (
                <div className="pt-1 flex justify-start">
                  <div ref={turnstileContainerRef} />
                </div>
              )}

              <button
                type="submit"
                disabled={isBusy}
                className="w-full min-h-[46px] flex items-center justify-center gap-2.5 py-3 px-6 rounded-xl text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Signing In...</span>
                  </>
                ) : (
                  <>
                    <span>Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {/* Footer Notice */}
          <div className="pt-4 border-t border-slate-100 text-xs text-slate-400 flex items-center justify-between gap-4">
            <span>Press Ready Art Pre-Press System</span>
            <span>Supabase Auth &amp; RLS</span>
          </div>
        </div>
      </div>
    </div>
  );
};
