import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Shield,
  User as UserIcon,
  AlertTriangle,
  Loader2,
  ArrowRight,
  ArrowLeft,
  Mail,
  KeyRound,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  fetchAdminAuthChallenge,
  validateAdminUsernameInput,
  validateOtpInput,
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

export const LoginScreen: React.FC = () => {
  const { user, isAdmin, loading, authError, requestOtp, verifyOtp, signOut, dismissError } = useAuth();

  // Authentication step state: 'username' -> 'otp'
  const [step, setStep] = useState<'username' | 'otp'>('username');
  const [username, setUsername] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');

  // 6-digit OTP state
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Timers: expiration countdown & resend cooldown
  const [countdown, setCountdown] = useState<number>(300);
  const [cooldown, setCooldown] = useState<number>(60);

  // Loading and feedback states
  const [requestingCode, setRequestingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  // Anti-abuse (Turnstile / PoW challenge)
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

  // Fetch anti-abuse challenge configuration from backend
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

  // Handle Turnstile widget mounting
  useEffect(() => {
    if (step !== 'username') return;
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
  }, [step, challengeMode, turnstileSiteKey]);

  // Countdown timers for OTP expiration and resend cooldown
  useEffect(() => {
    if (step !== 'otp') return;

    const timer = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);

    return () => clearInterval(timer);
  }, [step]);

  // Focus the first OTP box when entering OTP step
  useEffect(() => {
    if (step === 'otp') {
      setTimeout(() => {
        otpInputRefs.current[0]?.focus();
      }, 100);
    }
  }, [step]);

  // SECTION 1: Handle Send OTP / Continue
  const handleRequestOtpSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (requestingCode || loading || challengeMode === 'loading') return;

    setLocalError(null);
    setSuccessNotice(null);
    dismissError();

    const checked = validateAdminUsernameInput(username);
    if (!checked.valid) {
      setLocalError(checked.error);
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
      setLocalError('Please complete the security verification check before requesting code.');
      return;
    }

    setRequestingCode(true);
    try {
      const res = await requestOtp(
        checked.username,
        activeChallengeMode === 'turnstile' && captchaToken ? captchaToken : undefined
      );

      // Transition to Section 2 — OTP Verification
      setMaskedEmail(res.maskedEmail);
      setCountdown(res.expiresIn || 300);
      setCooldown(res.resendCooldown || 60);
      setOtpDigits(['', '', '', '', '', '']);
      setStep('otp');
      setSuccessNotice('Verification code sent to your registered administrator email.');
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to send verification code. Please check your username and retry.';
      setLocalError(msg);
    } finally {
      setRequestingCode(false);
      if (activeChallengeMode === 'turnstile' && turnstileWidgetIdRef.current && window.turnstile) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setCaptchaToken('');
      }
    }
  };

  // SECTION 2: Handle Resend OTP
  const handleResendOtp = async () => {
    if (cooldown > 0 || requestingCode || verifyingCode) return;

    setLocalError(null);
    setSuccessNotice(null);
    dismissError();

    setRequestingCode(true);
    try {
      const res = await requestOtp(username.trim());
      setMaskedEmail(res.maskedEmail);
      setCountdown(res.expiresIn || 300);
      setCooldown(res.resendCooldown || 60);
      setOtpDigits(['', '', '', '', '', '']);
      setSuccessNotice('A fresh verification code has been dispatched to your email.');
      otpInputRefs.current[0]?.focus();
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to resend verification code. Please wait before retrying.';
      setLocalError(msg);
    } finally {
      setRequestingCode(false);
    }
  };

  // SECTION 2: Handle OTP Verification
  const handleVerifyOtpSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (verifyingCode || loading) return;

    setLocalError(null);
    dismissError();

    const fullOtp = otpDigits.join('');
    const checked = validateOtpInput(fullOtp);
    if (!checked.valid) {
      setLocalError(checked.error);
      return;
    }

    if (countdown <= 0) {
      setLocalError('Verification code has expired. Please click "Resend Code" to request a new one.');
      return;
    }

    setVerifyingCode(true);
    try {
      await verifyOtp(username.trim(), checked.otp);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Invalid or expired verification code.';
      setLocalError(msg);
    } finally {
      if (mountedRef.current) {
        setVerifyingCode(false);
      }
    }
  };

  // OTP Input Key & Paste Handling
  const handleDigitChange = (index: number, value: string) => {
    setLocalError(null);
    dismissError();

    // Check if user pasted multi-digit text
    const cleanDigits = value.replace(/\D/g, '');
    if (cleanDigits.length > 1) {
      const newDigits = [...otpDigits];
      for (let i = 0; i < 6; i++) {
        newDigits[i] = cleanDigits[i] || '';
      }
      setOtpDigits(newDigits);
      const nextIdx = Math.min(5, cleanDigits.length);
      otpInputRefs.current[nextIdx]?.focus();

      // If full 6 digits were pasted, optionally trigger auto-submit
      if (cleanDigits.length >= 6) {
        setTimeout(() => {
          void handleVerifyOtpSubmit();
        }, 50);
      }
      return;
    }

    const singleDigit = cleanDigits.slice(-1);
    const newDigits = [...otpDigits];
    newDigits[index] = singleDigit;
    setOtpDigits(newDigits);

    if (singleDigit && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!otpDigits[index] && index > 0) {
        otpInputRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleChangeUsername = () => {
    setStep('username');
    setOtpDigits(['', '', '', '', '', '']);
    setLocalError(null);
    setSuccessNotice(null);
    dismissError();
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const displayedError = localError || authError;
  const isBusy = requestingCode || verifyingCode || loading;
  const isOtpComplete = otpDigits.every((d) => d.length === 1);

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
        ) : step === 'username' ? (
          /* SECTION 1 — USERNAME */
          <form onSubmit={handleRequestOtpSubmit} className="space-y-4" noValidate>
            <div className="p-4 bg-emerald-50/60 border border-emerald-200/80 rounded-2xl text-xs space-y-1.5">
              <div className="flex items-center gap-2 text-emerald-800 font-bold text-sm">
                <Shield className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Zero-Trust Admin Protection</span>
              </div>
              <p className="text-slate-600 leading-relaxed text-xs">
                Two-step administrator verification. Enter your username to receive a secure one-time code on your registered administrator email.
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
              {requestingCode ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Sending Verification Code...</span>
                </>
              ) : (
                <>
                  <span>Send Verification Code</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>
        ) : (
          /* SECTION 2 — OTP VERIFICATION */
          <form onSubmit={handleVerifyOtpSubmit} className="space-y-4" noValidate>
            <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl text-xs space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                  <KeyRound className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Enter Verification Code</span>
                </div>
                <button
                  type="button"
                  onClick={handleChangeUsername}
                  disabled={isBusy}
                  className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:text-emerald-900 font-semibold cursor-pointer underline disabled:opacity-50"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>Change Username</span>
                </button>
              </div>

              <p className="text-slate-600 text-xs leading-relaxed">
                A 6-digit one-time code was sent for administrator{' '}
                <span className="font-bold text-slate-800">{username}</span> to:
              </p>

              <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-white border border-emerald-200 text-emerald-900 rounded-lg text-xs font-mono font-bold shadow-2xs">
                <Mail className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>{maskedEmail || 'registered administrator email'}</span>
              </div>

              <p className="text-[11px] text-slate-500 leading-normal">
                Destination is resolved server-side from authorized admin database records.
              </p>
            </div>

            {successNotice && (
              <div
                role="status"
                className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2 font-medium"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{successNotice}</span>
              </div>
            )}

            {displayedError && (
              <div
                role="alert"
                className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2 font-medium"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{displayedError}</span>
              </div>
            )}

            {/* 6-Digit OTP Input Boxes */}
            <div className="space-y-2">
              <label className="block text-center text-xs font-semibold text-slate-700">
                6-Digit Security Code
              </label>

              <div className="flex justify-center gap-2 sm:gap-2.5">
                {otpDigits.map((digit, idx) => (
                  <input
                    key={idx}
                    ref={(el) => {
                      otpInputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                    maxLength={1}
                    disabled={isBusy}
                    value={digit}
                    onChange={(e) => handleDigitChange(idx, e.target.value)}
                    onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                    className="w-11 h-13 sm:w-12 sm:h-14 text-center text-xl font-mono font-bold text-slate-900 bg-slate-50/70 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 disabled:opacity-50 transition-all shadow-2xs"
                  />
                ))}
              </div>
            </div>

            {/* Expiration Countdown & Resend Option */}
            <div className="flex items-center justify-between text-xs pt-1 px-1">
              <div>
                {countdown > 0 ? (
                  <span className="text-slate-500">
                    Expires in <span className="font-semibold text-slate-700 font-mono">{formatTimer(countdown)}</span>
                  </span>
                ) : (
                  <span className="text-rose-600 font-semibold">Code has expired</span>
                )}
              </div>

              <div>
                {cooldown > 0 ? (
                  <span className="text-slate-400">Resend in {cooldown}s</span>
                ) : (
                  <button
                    type="button"
                    onClick={handleResendOtp}
                    disabled={requestingCode || verifyingCode}
                    className="inline-flex items-center gap-1.5 font-bold text-emerald-700 hover:text-emerald-800 transition-colors cursor-pointer underline disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${requestingCode ? 'animate-spin' : ''}`} />
                    <span>{requestingCode ? 'Sending...' : 'Resend Code'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Verify Button */}
            <button
              type="submit"
              disabled={isBusy || !isOtpComplete}
              className="w-full flex items-center justify-center gap-2.5 py-3 px-5 rounded-2xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 border border-emerald-700/20 transition-all shadow-sm hover:shadow disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {verifyingCode ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verifying Code &amp; Loading Studio...</span>
                </>
              ) : (
                <>
                  <span>Verify &amp; Enter Dashboard</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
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
