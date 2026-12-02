import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  UserPlus,
  Trash2,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Key,
  Database,
  Mail,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { AdminUser } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminRow {
  user_id: string;
  email: string;
  role: string;
  created_at: string;
  username: string | null;
  is_active: boolean;
}

interface InviteRow {
  id: string;
  email: string;
  role: string;
  invited_by: string | null;
  created_at: string;
}

export const AdminAllowlistView: React.FC = () => {
  const { adminEmail } = useAuth();
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'designer'>('admin');
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<{
    kind: 'admin' | 'invite';
    id: string;
    email: string;
  } | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadData = useCallback(async () => {
    if (!supabase) throw new Error('Supabase is not configured.');
    const [adminsResult, invitesResult] = await Promise.all([
      supabase
        .from('admins')
        .select('user_id,email,role,created_at,username,is_active')
        .eq('is_active', true)
        .order('created_at', { ascending: true }),
      supabase.from('admin_invites').select('*').order('created_at', { ascending: false }),
    ]);
    if (adminsResult.error) throw adminsResult.error;
    if (invitesResult.error) throw invitesResult.error;

    const activeAdmins = (adminsResult.data || []) as AdminRow[];
    const pendingInvites = (invitesResult.data || []) as InviteRow[];
    setAdmins(activeAdmins.map((row) => ({
      id: row.user_id,
      email: row.email,
      role: row.role === 'designer' ? 'designer' : row.role === 'superadmin' ? 'superadmin' : 'admin',
      addedAt: row.created_at,
      addedBy: row.username || 'Supabase Auth',
    })));
    setInvites(pendingInvites.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role === 'designer' ? 'designer' : 'admin',
      addedAt: row.created_at,
      addedBy: row.invited_by || adminEmail || 'Administrator',
    })));
  }, [adminEmail]);

  useEffect(() => {
    let active = true;
    if (!supabase) {
      setLoading(false);
      setErrorMsg('Supabase is not configured.');
      return;
    }

    setLoading(true);
    void loadData()
      .catch((error: unknown) => {
        if (active) setErrorMsg(error instanceof Error ? error.message : 'Could not load Supabase admin records.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const channel = supabase
      .channel('admin-allowlist')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admins' }, () => {
        if (active) void loadData().catch((error: unknown) => setErrorMsg(String(error)));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_invites' }, () => {
        if (active) void loadData().catch((error: unknown) => setErrorMsg(String(error)));
      })
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [loadData]);

  const handleAddAdmin = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    const email = newEmail.trim().toLowerCase();
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    if (email === 'txrespect6@gmail.com') {
      setErrorMsg('The primary Super Admin is already active.');
      return;
    }

    setAdding(true);
    try {
      if (!supabase) throw new Error('Supabase is not configured.');
      const { error } = await supabase.rpc('admin_create_invite', {
        p_email: email,
        p_role: newRole,
      });
      if (error) throw error;
      setSuccessMsg(
        `Pending invitation saved for ${email}. The account must be provisioned and assigned its Supabase administrator role before it can sign in.`
      );
      setNewEmail('');
      await loadData();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Failed to save administrator invitation.');
    } finally {
      setAdding(false);
    }
  };

  const confirmRevokeAdmin = async () => {
    if (!revokeTarget || !supabase) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    if (revokeTarget.email.trim().toLowerCase() === 'txrespect6@gmail.com') {
      setErrorMsg('Cannot remove the primary Super Admin.');
      setRevokeTarget(null);
      return;
    }

    setRevoking(true);
    try {
      if (revokeTarget.kind === 'invite') {
        const { error } = await supabase
          .from('admin_invites')
          .delete()
          .eq('id', revokeTarget.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.rpc('admin_revoke_admin', {
          p_user_id: revokeTarget.id,
        });
        if (error) throw error;
      }
      setSuccessMsg(`Administrator access removed for ${revokeTarget.email}.`);
      setRevokeTarget(null);
      await loadData();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Failed to remove administrator access.');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl shadow-sm space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-black/[0.03] border border-black/[0.06] flex items-center justify-center text-emerald-600">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2">
              <span>Administrator Access</span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">Supabase RLS Active</span>
            </h2>
            <p className="text-xs text-[#86868B] mt-1">
              Administrator records and pending invitations are stored in Supabase. Database policies and secured RPCs enforce administrator permissions.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-black/[0.05] text-xs">
          <div className="p-3 bg-[#F5F5F7]/60 rounded-xl">
            <div className="font-semibold flex items-center gap-2"><Key className="w-3.5 h-3.5 text-emerald-600"/> Verified accounts</div>
            <p className="text-[11px] text-[#86868B] mt-1">Supabase Auth identities with an active admin record.</p>
          </div>
          <div className="p-3 bg-[#F5F5F7]/60 rounded-xl">
            <div className="font-semibold flex items-center gap-2"><Database className="w-3.5 h-3.5 text-sky-600"/> Protected workflows</div>
            <p className="text-[11px] text-[#86868B] mt-1">Payment and order transitions use secured Supabase RPCs.</p>
          </div>
          <div className="p-3 bg-[#F5F5F7]/60 rounded-xl">
            <div className="font-semibold flex items-center gap-2"><Lock className="w-3.5 h-3.5 text-emerald-600"/> Private storage</div>
            <p className="text-[11px] text-[#86868B] mt-1">Client files are held in private Supabase Storage buckets.</p>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5"/><span>{errorMsg}</span>
        </div>
      )}
      {successMsg && (
        <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5"/><span>{successMsg}</span>
        </div>
      )}

      <div className="p-5 bg-white border border-black/[0.06] rounded-2xl flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-xl bg-black/[0.04] flex items-center justify-center text-xs font-bold">SA</div>
          <div>
            <div className="text-xs font-semibold text-[#1D1D1F] font-mono">{'txrespect6@gmail.com'}</div>
            <p className="text-[11px] text-[#86868B] mt-0.5">Primary Super Admin · protected from removal</p>
          </div>
        </div>
        <span className="text-xs font-medium text-emerald-700 flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5"/>Active</span>
      </div>

      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2"><UserPlus className="w-4 h-4 text-emerald-600"/>Invite Admin or Designer</h3>
          <p className="text-xs text-[#86868B] mt-1">Creates a pending invitation record in Supabase. It does not create an Auth user or grant login access on its own.</p>
        </div>
        <form onSubmit={handleAddAdmin} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="email"
            required
            value={newEmail}
            onChange={(event) => setNewEmail(event.target.value)}
            placeholder="designer@pressreadyart.com"
            className="flex-1 px-4 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F] font-mono"
          />
          <select
            value={newRole}
            onChange={(event) => setNewRole(event.target.value as 'admin' | 'designer')}
            className="px-3.5 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F]"
          >
            <option value="admin">Admin</option>
            <option value="designer">Pre-Press Designer</option>
          </select>
          <button type="submit" disabled={adding} className="px-5 py-2 text-xs font-semibold text-white bg-[#1D1D1F] hover:bg-black rounded-xl disabled:opacity-50">
            {adding ? 'Saving...' : 'Save Invitation'}
          </button>
        </form>
      </div>

      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#1D1D1F]">Active Administrators</h3>
          <span className="text-[11px] text-[#86868B]">{admins.length} account(s)</span>
        </div>
        {loading ? <p className="text-xs text-[#86868B]">Loading Supabase records...</p> : admins.length === 0 ? (
          <p className="text-xs text-[#86868B]">No additional administrator accounts are active.</p>
        ) : admins.map((admin) => (
          <div key={admin.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#F5F5F7]/60">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#1D1D1F] truncate">{admin.email}</div>
              <div className="text-[11px] text-[#86868B] mt-0.5">{admin.role} · {new Date(admin.addedAt).toLocaleDateString()}</div>
            </div>
            {admin.email.toLowerCase() !== 'txrespect6@gmail.com' && (
              <button type="button" onClick={() => setRevokeTarget({ kind: 'admin', id: admin.id, email: admin.email })} className="p-2 text-rose-600 hover:bg-rose-50 rounded-lg" aria-label="Remove administrator">
                <Trash2 className="w-4 h-4"/>
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="p-6 bg-white border border-black/[0.06] rounded-2xl space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2"><Mail className="w-4 h-4"/>Pending Invitations</h3>
          <span className="text-[11px] text-[#86868B]">{invites.length} pending</span>
        </div>
        {loading ? <p className="text-xs text-[#86868B]">Loading invitations...</p> : invites.length === 0 ? (
          <p className="text-xs text-[#86868B]">No pending invitations.</p>
        ) : invites.map((invite) => (
          <div key={invite.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#F5F5F7]/60">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#1D1D1F] truncate">{invite.email}</div>
              <div className="text-[11px] text-[#86868B] mt-0.5">{invite.role} · saved {new Date(invite.addedAt).toLocaleDateString()}</div>
            </div>
            <button type="button" onClick={() => setRevokeTarget({ kind: 'invite', id: invite.id, email: invite.email })} className="p-2 text-rose-600 hover:bg-rose-50 rounded-lg" aria-label="Remove invitation">
              <Trash2 className="w-4 h-4"/>
            </button>
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title={revokeTarget?.kind === 'invite' ? 'Remove Pending Invitation?' : 'Revoke Administrator Access?'}
        description={`Remove access record for ${revokeTarget?.email || ''}?`}
        confirmLabel="Remove"
        variant="danger"
        busy={revoking}
        onConfirm={confirmRevokeAdmin}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
};
