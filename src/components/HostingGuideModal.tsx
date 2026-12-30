import React, { useState } from 'react';
import {
  Cloud,
  Copy,
  Check,
  Server,
  Zap,
} from 'lucide-react';

export const HostingGuideModal: React.FC = () => {
  const [copiedIndex, setCopiedIndex] = useState<string | null>(null);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(id);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const envTemplate = `VITE_SUPABASE_URL=https://gjafmjbsnkkoofxhybky.supabase.co
VITE_SUPABASE_ANON_KEY=<your-supabase-legacy-anon-jwt>`;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Overview Banner */}
      <div className="p-6 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-3">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0 shadow-2xs">
            <Cloud className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2.5">
              <span>Hosting &amp; Production Deployment Guide</span>
              <span className="text-xs px-2.5 py-0.5 rounded-full font-mono font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                Supabase Backend Ready
              </span>
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              Deploy the Press Ready Art Admin portal with your live Supabase Auth, PostgreSQL, Edge Functions, and Storage buckets.
            </p>
          </div>
        </div>
      </div>

      {/* Option 1: Full-Stack Node.js + Vite Production Build */}
      <div className="p-6 bg-white border border-emerald-300 rounded-2xl space-y-4 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200">
              Option 1 (Recommended)
            </span>
            <span className="text-slate-300">·</span>
            <h3 className="text-base font-bold text-slate-900">Full-Stack Node.js Server (Render / Railway / Fly.io)</h3>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-md font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
            Includes /api Routes
          </span>
        </div>

        <p className="text-sm text-slate-700 leading-relaxed">
          Runs both the built Vite admin SPA and Express <code className="text-emerald-800 font-mono font-semibold">/api/*</code> routes for privileged order actions and transactional status emails.
        </p>

        <div className="space-y-3 text-sm">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 1: Configure Supabase Environment Variables</span>
              <button
                onClick={() => copyToClipboard(envTemplate, 'step1')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step1' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-slate-800 bg-white p-3 rounded-lg border border-slate-200 overflow-x-auto">
              {envTemplate}
            </pre>
            <p className="text-xs text-slate-600">
              Use the Supabase <strong>Legacy anon JWT</strong> (starts with <code className="font-mono">eyJ...</code>). Do not use <code className="font-mono">sb_publishable_*</code> keys.
            </p>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 2: Build &amp; Start Production Server</span>
              <button
                onClick={() => copyToClipboard('npm run build\nnpm start', 'step2')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step2' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-emerald-800 font-bold bg-white p-3 rounded-lg border border-slate-200">
              npm run build{'\n'}npm start
            </pre>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 3: Deploy Protected Supabase Edge Function</span>
              <button
                onClick={() => copyToClipboard('supabase functions deploy admin-login', 'step3')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step3' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-emerald-900 bg-white p-3 rounded-lg border border-slate-200">
              supabase functions deploy admin-login
            </pre>
          </div>
        </div>
      </div>

      {/* Option 2 & 3: Vercel & Netlify */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
        {/* Vercel */}
        <div className="p-5 bg-white border border-slate-200 rounded-2xl space-y-3 shadow-2xs">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-slate-900 flex items-center gap-2">
              <Zap className="w-5 h-5 text-sky-600" />
              <span>Option 2: Cloudflare Pages / Vercel (Static SPA)</span>
            </h4>
            <span className="text-xs text-emerald-700 font-mono font-semibold">Instant Deploy</span>
          </div>
          <p className="text-slate-600 leading-relaxed text-xs">
            Deploy <code className="font-mono">dist</code> with the included <code className="font-mono">functions/_supabase/[[path]].js</code> proxy, set <code className="font-mono">VITE_SUPABASE_*</code>, and set <code className="font-mono">VITE_EMAILJS_*</code> for client-side email notifications.
          </p>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 font-mono text-xs text-slate-800 space-y-1">
            <div>Build Command: <span className="text-emerald-700 font-bold">npm run build</span></div>
            <div>Output Directory: <span className="text-emerald-700 font-bold">dist</span></div>
          </div>
        </div>

        {/* Netlify */}
        <div className="p-5 bg-white border border-slate-200 rounded-2xl space-y-3 shadow-2xs">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-slate-900 flex items-center gap-2">
              <Server className="w-5 h-5 text-teal-600" />
              <span>Option 3: Netlify (Static SPA)</span>
            </h4>
            <span className="text-xs text-emerald-700 font-mono font-semibold">Zero Config</span>
          </div>
          <p className="text-slate-600 leading-relaxed text-xs">
            Deploy with Netlify CLI using the generated <code className="text-emerald-800 font-mono font-semibold">dist</code> folder for instant live hosting.
          </p>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 font-mono text-xs text-slate-800 space-y-1">
            <div>npx netlify-cli deploy --prod --dir=dist</div>
          </div>
        </div>
      </div>
    </div>
  );
};
