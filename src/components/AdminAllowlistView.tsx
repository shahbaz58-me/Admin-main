import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  UserPlus,
  Trash2,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Key,
  Database,
} from 'lucide-react';
import { requireSupabase, supabase } from '../lib/supabase';
import { validateAdminInviteInput } from '../lib/validation';
import { useAuth } from '../context/AuthContext';
import { AdminUser } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface SupabaseAdminEntry extends AdminUser {
  username?: string;
  isActive: boolean;
}

function buildAdminUsername(email: string): string {
  const localPart = email.split('@')[0] || 'admin';
  const sanitized = localPart.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  return sanitized.length >= 3 ? sanitized : `adm_${sanitized}`.slice(0, 64);
}

export const AdminAllowlistView: React.FC = () => {
  const { user, adminEmail, adminRole } = useAuth();
  const isSuperAdmin = adminRole === 'superadmin';
  const [admins, setAdmins] = useState<SupabaseAdminEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const [newEmail, setNewEmail] = useState('');
  const [newRole] = useState<'admin'>('admin');
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<{
    id: string;
    email: string;
  } | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadDirectory = useCallback(async () => {
    if (!supabase) {
      setAdmins([]);
      setLoading(false);
      return;
    }

    try {
      const [{ data: adminRows, error: adminErr }, { data: profileRows, error: profileErr }] =
        await Promise.all([
          supabase.from('admins').select('*').order('created_at', { ascending: true }),
          supabase
            .from('profiles')
            .select('id, email, role, created_at')
            .eq('role', 'admin')
            .order('created_at', { ascending: true }),
        ]);

      if (adminErr) throw adminErr;
      if (profileErr) throw profileErr;

      const profileById = new Map<string, { email: string; role: string; created_at: string }>();
      (profileRows ?? []).forEach((p) => {
        profileById.set(p.id, { email: p.email, role: p.role, created_at: p.created_at });
      });

      const merged = new Map<string, SupabaseAdminEntry>();

      (adminRows ?? []).forEach((row) => {
        const uid = row.user_id || '';
        if (!uid) return;
        const linkedProfile = profileById.get(uid);
        const resolvedRole: AdminUser['role'] =
          row.role === 'superadmin' ? 'superadmin' : 'admin';
        const rowEmail = typeof row.email === 'string' && row.email.trim() ? row.email.trim() : '';
        const resolvedEmail = linkedProfile?.email || rowEmail || row.username || uid;

        merged.set(uid, {
          id: uid,
          email: resolvedEmail,
          username: row.username || undefined,
          role: resolvedRole,
          addedAt: row.created_at || '',
          addedBy: 'Supabase Admin Directory',
          isActive: row.is_active !== false && Boolean(linkedProfile),
        });
      });

      (profileRows ?? []).forEach((p) => {
        if (!merged.has(p.id)) {
          merged.set(p.id, {
            id: p.id,
            email: p.email,
            role: 'admin',
            addedAt: p.created_at,
            addedBy: 'Supabase Profiles (Pending admins row)',
            isActive: false,
          });
        }
      });

      setAdmins(Array.from(merged.values()));
    } catch (err) {
      console.warn('Could not load Supabase admin directory:', err);
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not load Supabase admin directory.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!isSuperAdmin) {
      setErrorMsg('Only active superadmins can grant administrator access.');
      return;
    }

    const validation = validateAdminInviteInput({
      email: newEmail,
      role: newRole,
      addedBy: adminEmail || 'Super Admin',
    });

    if (validation.valid === false) {
      setErrorMsg(validation.error);
      return;
    }

    setAdding(true);
    try {
      const client = requireSupabase();
      const targetEmail = validation.docId;

      const { data: profile, error: lookupError } = await client
        .from('profiles')
        .select('id, email, role')
        .eq('email', targetEmail)
        .maybeSingle();

      if (lookupError) {
        throw lookupError;
      }

      if (!profile) {
        setErrorMsg(
          `No registered account found for ${targetEmail}. Provision the Supabase Auth user first, then assign admin access.`
        );
        return;
      }

      if (profile.id === user?.uid) {
        setErrorMsg('Cannot modify your own active administrator role from this form.');
        return;
      }

      const previousProfileRole = profile.role;
      const { error: updateProfileErr } = await client
        .from('profiles')
        .update({ role: 'admin', updated_at: new Date().toISOString() })
        .eq('id', profile.id);

      if (updateProfileErr) {
        throw updateProfileErr;
      }

      const { error: upsertAdminErr } = await client.from('admins').upsert(
        {
          user_id: profile.id,
          email: targetEmail,
          username: buildAdminUsername(targetEmail),
          role: 'admin',
          is_active: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );

      if (upsertAdminErr) {
        if (previousProfileRole !== 'admin') {
          try {
            await client
              .from('profiles')
              .update({ role: previousProfileRole, updated_at: new Date().toISOString() })
              .eq('id', profile.id);
          } catch {
            // Best-effort rollback of profile role on failure
          }
        }
        throw upsertAdminErr;
      }

      setSuccessMsg(
        `Granted admin access for ${targetEmail} in Supabase.`
      );
      setNewEmail('');
      await loadDirectory();
    } catch (err) {
      console.error(err);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to grant admin access.');
    } finally {
      setAdding(false);
    }
  };

  const confirmRevokeAdmin = async () => {
    if (!revokeTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!isSuperAdmin) {
      setErrorMsg('Only active superadmins can revoke administrator access.');
      setRevokeTarget(null);
      return;
    }

    const targetEntry = admins.find((a) => a.id === revokeTarget.id);
    if (revokeTarget.id === user?.uid || targetEntry?.role === 'superadmin') {
      setErrorMsg('Cannot revoke a superadmin or your own active session.');
      setRevokeTarget(null);
      return;
    }

    setRevoking(true);
    try {
      const client = requireSupabase();

      const { error: adminErr } = await client
        .from('admins')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('user_id', revokeTarget.id);

      if (adminErr) throw adminErr;

      const { error: profileErr } = await client
        .from('profiles')
        .update({ role: 'client', updated_at: new Date().toISOString() })
        .eq('id', revokeTarget.id);

      if (profileErr) {
        try {
          await client
            .from('admins')
            .update({ is_active: true, updated_at: new Date().toISOString() })
            .eq('user_id', revokeTarget.id);
        } catch {
          // Best-effort rollback of admins.is_active on profile update failure
        }
        throw profileErr;
      }

      setSuccessMsg(`Revoked admin access for ${revokeTarget.email}.`);
      setRevokeTarget(null);
      await loadDirectory();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to revoke access.');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-black/[0.03] border border-black/[0.06] flex items-center justify-center text-emerald-600 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2.5">
                <span>Server Security &amp; Admin Allowlist</span>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Zero-Trust RLS Active
                </span>
              </h2>
              <p className="text-xs text-[#86868B] mt-0.5">
                Admin privileges and payment controls are enforced inside Supabase Row Level Security (RLS), Edge Functions, and private Storage policies.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-4 border-t border-black/[0.04] text-xs">
          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Key className="w-3.5 h-3.5 text-emerald-600" />
              <span>Protected Edge Auth</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Sign-ins verify via <code className="text-emerald-800 font-mono font-medium">admin-login</code>, <code className="text-emerald-800 font-mono font-medium">is_admin()</code>, and <code className="text-emerald-800 font-mono font-medium">profiles.role</code>.
            </p>
          </div>

          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Database className="w-3.5 h-3.5 text-sky-600" />
              <span>Payment &amp; Status Locks</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Clients can never modify <code className="text-[#1D1D1F] font-mono font-medium">payment_status</code>, fees, or payment links.
            </p>
          </div>

          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Lock className="w-3.5 h-3.5 text-emerald-600" />
              <span>Client &amp; Bucket Isolation</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Clients only access their own briefs; <code className="font-mono">deliverables</code> writes are restricted to admins.
            </p>
          </div>
        </div>
      </div>

      {/* Authenticated Session Summary Card */}
      <div className="p-5 bg-white border border-black/[0.06] rounded-2xl flex items-center justify-between gap-4 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-xl bg-black/[0.04] border border-black/[0.06] flex items-center justify-center text-[#1D1D1F] font-bold text-xs shrink-0 font-mono">
            SA
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-semibold text-[#1D1D1F] font-mono">
                {adminEmail || user?.email || 'Verified Session'}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-[#1D1D1F] text-white">
                Current Verified Admin
              </span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-0.5">
              Authorization verified against <code className="text-[#1D1D1F] font-mono font-medium">public.admins</code>, <code className="text-[#1D1D1F] font-mono font-medium">public.profiles</code>, confirmed email, and Supabase RLS.
            </p>
          </div>
        </div>

        <div className="text-xs font-medium text-emerald-700 flex items-center gap-1.5 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          <span>Active</span>
        </div>
      </div>

      {/* Add New Administrator Form */}
      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div>
          <h3 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-emerald-600" />
            <span>Assign Administrator Role</span>
          </h3>
          <p className="text-xs text-[#86868B] mt-0.5">
            {isSuperAdmin
              ? <>Promotes an existing Supabase Auth profile and records an active entry in <code className="font-mono">public.admins</code>.</>
              : 'Read-only directory view. Only superadmins can grant or revoke administrator privileges.'}
          </p>
        </div>

        <form onSubmit={handleAddAdmin} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="email"
            required
            disabled={!isSuperAdmin || adding}
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="admin@pressreadyart.com"
            className="flex-1 px-4 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F] placeholder-[#86868B] focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 font-mono transition-all disabled:opacity-60"
          />

          <select
            value={newRole}
            disabled
            aria-label="Administrator Role"
            className="px-3.5 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F] font-medium focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 transition-all disabled:opacity-75"
          >
            <option value="admin">Admin (Full Access)</option>
          </select>

          <button
            type="submit"
            disabled={!isSuperAdmin || adding}
            className="px-5 py-2 text-xs font-semibold text-white bg-[#1D1D1F] hover:bg-black rounded-xl transition-all shadow-xs disabled:opacity-50 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            {adding ? 'Saving...' : 'Grant Access'}
          </button>
        </form>

        {successMsg && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Active UID Admins Directory */}
      <div className="bg-white border border-black/[0.06] rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="px-5 py-3 border-b border-black/[0.04] flex items-center justify-between bg-black/[0.02]">
          <span className="text-xs font-semibold text-[#1D1D1F]">
            Active Authenticated Admins ({loading ? '...' : admins.filter((a) => a.isActive).length})
          </span>
          <span className="text-[11px] text-[#86868B] font-mono">Tables: public.admins &amp; profiles</span>
        </div>

        {admins.length === 0 && !loading ? (
          <div className="p-6 text-center text-xs text-[#86868B]">
            No admin directory entries returned.
          </div>
        ) : (
          <div className="divide-y divide-black/[0.04]">
            {admins.map((admin) => {
              const isProtectedSuperAdmin = admin.role === 'superadmin';
              const isSelf = user?.uid === admin.id;
              return (
                <div key={admin.id} className="p-4 flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[#1D1D1F] font-mono">
                        {admin.email}
                      </span>
                      {admin.username && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full font-mono bg-slate-100 text-slate-700">
                          @{admin.username}
                        </span>
                      )}
                      {!admin.isActive && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-rose-50 text-rose-700 border border-rose-200">
                          Disabled
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#86868B] mt-0.5">
                      UID: <span className="font-mono">{admin.id}</span> · Added{' '}
                      {admin.addedAt ? new Date(admin.addedAt).toLocaleDateString() : 'Recently'}
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono font-medium bg-black/[0.04] text-[#1D1D1F] border border-black/[0.06]">
                      {admin.role}
                    </span>
                    {isSuperAdmin && !isProtectedSuperAdmin && !isSelf && admin.isActive && (
                      <button
                        onClick={() =>
                          setRevokeTarget({ id: admin.id, email: admin.email })
                        }
                        className="p-1.5 text-[#86868B] hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                        title="Revoke Admin Access"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Administrator Access?"
        description={`Are you sure you want to remove admin authorization for ${revokeTarget?.email || ''}? They will immediately lose Supabase admin permissions.`}
        confirmLabel="Revoke Access"
        variant="danger"
        busy={revoking}
        onConfirm={confirmRevokeAdmin}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
};
