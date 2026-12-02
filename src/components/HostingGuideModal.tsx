import React from 'react';
import { Cloud, ExternalLink, Server, ShieldCheck, Database } from 'lucide-react';

export const HostingGuideModal: React.FC = () => (
  <div className="max-w-4xl mx-auto space-y-6">
    <div className="p-6 bg-white border border-slate-200 rounded-2xl space-y-3">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
          <Cloud className="w-6 h-6"/>
        </div>
        <div>
          <h2 className="text-base font-bold text-slate-900">Production Hosting</h2>
          <p className="text-xs text-slate-500">Supabase database · React/Vite frontend · Node/Express server</p>
        </div>
      </div>
      <p className="text-sm text-slate-600 leading-relaxed">
        This application uses a Node/Express server as well as a React/Vite frontend. Deploy the built application as one Node service so both the frontend and server routes run together.
      </p>
    </div>

    <div className="p-6 bg-white border border-slate-200 rounded-2xl space-y-4">
      <div className="flex items-center gap-3">
        <Server className="w-5 h-5 text-emerald-700"/>
        <h3 className="text-sm font-bold text-slate-900">Recommended: Google Cloud Run</h3>
      </div>
      <p className="text-xs text-slate-600">
        Supports the current Express server, scales to zero when idle, and has a usage-based free allowance. Configure the service environment variables and PORT setting before production deployment.
      </p>
      <a className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline" href="https://cloud.google.com/run" target="_blank" rel="noreferrer">
        Cloud Run documentation <ExternalLink className="w-3 h-3"/>
      </a>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="p-5 bg-white border border-slate-200 rounded-2xl space-y-2">
        <h3 className="text-sm font-bold text-slate-900">Netlify</h3>
        <p className="text-xs text-slate-600">Works well for static Vite sites. This app's Express endpoints would need to be moved to Netlify Functions first.</p>
        <a className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline" href="https://docs.netlify.com/" target="_blank" rel="noreferrer">Netlify docs <ExternalLink className="w-3 h-3"/></a>
      </div>
      <div className="p-5 bg-white border border-slate-200 rounded-2xl space-y-2">
        <h3 className="text-sm font-bold text-slate-900">Vercel</h3>
        <p className="text-xs text-slate-600">Can host Vite and serverless functions, but the current Express server needs a deployment-specific adaptation. Hobby use is for non-commercial projects.</p>
        <a className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline" href="https://vercel.com/docs" target="_blank" rel="noreferrer">Vercel docs <ExternalLink className="w-3 h-3"/></a>
      </div>
    </div>

    <div className="p-5 bg-emerald-50 border border-emerald-100 rounded-2xl space-y-2">
      <div className="flex items-center gap-2 text-emerald-900 text-sm font-bold"><Database className="w-4 h-4"/>Database and security</div>
      <p className="text-xs text-emerald-900/80">
        The application uses Supabase Auth, Postgres, Realtime and private Storage. Keep the Supabase publishable key in the frontend environment, enable Row Level Security on application tables, and never expose a service-role key in browser code.
      </p>
      <div className="flex items-center gap-2 text-xs text-emerald-900"><ShieldCheck className="w-4 h-4"/>Firestore and Firebase Storage are not part of this deployment.</div>
    </div>
  </div>
);
