import React from 'react';
import {
  Shield,
  Lock,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Layers,
  Sparkles
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { PRIMARY_ADMIN_EMAIL } from '../lib/firebase';

export const LoginScreen: React.FC = () => {
  const { user, isAdmin, loading, authError, signIn, signOut } = useAuth();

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
            Pre-Press Studio Administration & Client Brief Portal
          </p>
        </div>

        {/* Access Denied State (User signed in with unauthorized email) */}
        {user && !isAdmin ? (
          <div className="p-5 bg-rose-50 border border-rose-200 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-rose-800 font-bold text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600" />
              <span>Unauthorized Account</span>
            </div>
            <p className="text-sm text-slate-700 leading-relaxed">
              You are signed in as <span className="font-mono text-slate-900 font-semibold">{user.email}</span>, which is not registered on the Press Ready Art admin allowlist.
            </p>
            <p className="text-xs text-slate-600">
              Only authorized studio administrators (such as <code className="text-emerald-800 font-mono font-bold">{PRIMARY_ADMIN_EMAIL}</code> or administrators in the database allowlist) have permission to review briefs, set quotes, and manage production.
            </p>

            <div className="pt-2 flex flex-col gap-2">
              <button
                onClick={signOut}
                className="w-full py-2.5 px-4 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition-colors cursor-pointer shadow-2xs"
              >
                Sign In with Authorized Google Account
              </button>
            </div>
          </div>
        ) : (
          /* Standard Login State */
          <div className="space-y-5">
            <div className="p-4 bg-emerald-50/60 border border-emerald-200/80 rounded-2xl text-xs space-y-2">
              <div className="flex items-center gap-2 text-emerald-800 font-bold text-sm">
                <Shield className="w-4.5 h-4.5 text-emerald-600" />
                <span>Zero-Trust Admin Protection</span>
              </div>
              <p className="text-slate-600 leading-relaxed text-xs">
                This portal is secured via Firebase Authentication and server-enforced Firestore security rules. Database mutations require allowlisted administrator privileges.
              </p>
              <div className="text-xs text-emerald-800 font-mono font-semibold pt-1">
                Primary Admin: {PRIMARY_ADMIN_EMAIL}
              </div>
            </div>

            {authError && (
              <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{authError}</span>
              </div>
            )}

            <button
              onClick={signIn}
              disabled={loading}
              className="w-full flex items-center justify-center gap-3 py-3 px-5 rounded-2xl text-sm font-bold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 transition-all shadow-2xs hover:shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {/* Google SVG Icon */}
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
              <span>{loading ? 'Authenticating...' : 'Sign in with Google'}</span>
            </button>
          </div>
        )}

        {/* Footer Notice */}
        <div className="pt-4 border-t border-slate-100 text-center text-xs text-slate-500">
          Press Ready Art Pre-Press System · Real-Time Firestore Sync
        </div>
      </div>
    </div>
  );
};
