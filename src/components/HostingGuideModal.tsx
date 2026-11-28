import React, { useState } from 'react';
import {
  Cloud,
  Terminal,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Server,
  Zap,
  CheckCircle2
} from 'lucide-react';

export const HostingGuideModal: React.FC = () => {
  const [copiedIndex, setCopiedIndex] = useState<string | null>(null);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(id);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const firebaseJsonContent = `{
  "hosting": {
    "public": "dist",
    "ignore": [
      "firebase.json",
      "**/.*",
      "**/node_modules/**"
    ],
    "rewrites": [
      {
        "source": "**",
        "destination": "/index.html"
      }
    ]
  }
}`;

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
              <span>Free Hosting & Production Deployment Guide</span>
              <span className="text-xs px-2.5 py-0.5 rounded-full font-mono font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                100% Free Tier Options
              </span>
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              Deploy this Press Ready Art Admin portal on your existing Firebase project or standard free static hosts with zero monthly cost.
            </p>
          </div>
        </div>
      </div>

      {/* Option 1: Firebase Hosting (Recommended) */}
      <div className="p-6 bg-white border border-emerald-300 rounded-2xl space-y-4 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200">
              Option 1 (Recommended)
            </span>
            <span className="text-slate-300">·</span>
            <h3 className="text-base font-bold text-slate-900">Firebase Hosting (Native Project Sync)</h3>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-md font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
            Same Project as Firestore & Auth
          </span>
        </div>

        <p className="text-sm text-slate-700 leading-relaxed">
          Because this admin app connects to your existing Firebase project, Firebase Hosting provides the cleanest setup: automatic free SSL certificates, custom domain binding (e.g. <code className="text-emerald-800 font-mono font-semibold">admin.pressreadyart.com</code>), global SSD CDN, and zero configuration conflict.
        </p>

        {/* Step-by-step instructions */}
        <div className="space-y-3 text-sm">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 1: Install Firebase CLI & Login</span>
              <button
                onClick={() => copyToClipboard('npm install -g firebase-tools\nfirebase login', 'step1')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step1' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-emerald-900 bg-white p-3 rounded-lg border border-slate-200">
              npm install -g firebase-tools{'\n'}firebase login
            </pre>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 2: Add firebase.json to Root</span>
              <button
                onClick={() => copyToClipboard(firebaseJsonContent, 'step2')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step2' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-slate-800 bg-white p-3 rounded-lg border border-slate-200 overflow-x-auto">
              {firebaseJsonContent}
            </pre>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">Step 3: Build & Deploy to Firebase Hosting</span>
              <button
                onClick={() => copyToClipboard('npm run build\nfirebase deploy --only hosting', 'step3')}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                {copiedIndex === 'step3' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>Copy</span>
              </button>
            </div>
            <pre className="font-mono text-xs text-emerald-800 font-bold bg-white p-3 rounded-lg border border-slate-200">
              npm run build{'\n'}firebase deploy --only hosting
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
              <span>Option 2: Vercel (Free Tier)</span>
            </h4>
            <span className="text-xs text-emerald-700 font-mono font-semibold">Instant Deploy</span>
          </div>
          <p className="text-slate-600 leading-relaxed text-xs">
            Push this codebase to a private GitHub repository, connect Vercel, and click Deploy. Vercel automatically detects Vite.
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
              <span>Option 3: Netlify (Free Tier)</span>
            </h4>
            <span className="text-xs text-emerald-700 font-mono font-semibold">Zero Config</span>
          </div>
          <p className="text-slate-600 leading-relaxed text-xs">
            Deploy with Netlify CLI or drag-and-drop the generated <code className="text-emerald-800 font-mono font-semibold">dist</code> folder to Netlify Drop for instant live preview.
          </p>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 font-mono text-xs text-slate-800 space-y-1">
            <div>npx netlify-cli deploy --prod --dir=dist</div>
          </div>
        </div>
      </div>
    </div>
  );
};
