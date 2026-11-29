import React, { useState, useEffect } from 'react';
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
import { collection, onSnapshot, doc, setDoc, deleteDoc } from 'firebase/firestore';
import { db, PRIMARY_ADMIN_EMAIL, handleFirestoreError, OperationType } from '../lib/firebase';
import { isMixedCaseEmailId, normalizeEmail, validateAdminInviteInput } from '../lib/validation';
import { useAuth } from '../context/AuthContext';
import { AdminUser } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

export const AdminAllowlistView: React.FC = () => {
  const { user, adminEmail } = useAuth();
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);

  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'designer'>('admin');
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<{
    collectionName: 'admins' | 'adminInvites';
    id: string;
    email: string;
  } | null>(null);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    const unsubAdmins = onSnapshot(
      collection(db, 'admins'),
      (snapshot) => {
        const list: AdminUser[] = [];
        snapshot.forEach((d) => {
          const data = d.data();
          list.push({
            id: d.id,
            email: data.email || '',
            role: data.role || 'admin',
            addedAt: data.addedAt || '',
            addedBy: data.addedBy || 'System',
          });
        });
        setAdmins(list);
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        try {
          handleFirestoreError(err, OperationType.LIST, 'admins');
        } catch {
          // Logged
        }
      }
    );

    const unsubInvites = onSnapshot(
      collection(db, 'adminInvites'),
      (snapshot) => {
        const list: AdminUser[] = [];
        snapshot.forEach((d) => {
          const data = d.data();
          list.push({
            id: d.id,
            email: data.email || d.id,
            role: data.role || 'admin',
            addedAt: data.addedAt || '',
            addedBy: data.addedBy || 'System',
          });
        });
        setInvites(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'adminInvites');
        } catch {
          // Logged
        }
      }
    );

    return () => {
      unsubAdmins();
      unsubInvites();
    };
  }, []);

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const validation = validateAdminInviteInput({
      email: newEmail,
      role: newRole,
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      addedBy: adminEmail || 'Super Admin',
    });

    if (validation.valid === false) {
      setErrorMsg(validation.error);
      return;
    }

    setAdding(true);
    try {
      await setDoc(doc(db, 'adminInvites', validation.docId), validation.record);

      setSuccessMsg(
        `Allowlist invitation saved for ${validation.docId}. When they sign in with Google, their account will automatically authenticate as ${validation.record.role}.`
      );
      setNewEmail('');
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

    if (normalizeEmail(revokeTarget.email) === normalizeEmail(PRIMARY_ADMIN_EMAIL)) {
      setErrorMsg('Cannot remove the primary Super Admin.');
      setRevokeTarget(null);
      return;
    }

    setRevoking(true);
    try {
      await deleteDoc(doc(db, revokeTarget.collectionName, revokeTarget.id));
      // Also clean up matching invite if removing active UID record
      if (revokeTarget.collectionName === 'admins' && revokeTarget.email) {
        try {
          await deleteDoc(doc(db, 'adminInvites', normalizeEmail(revokeTarget.email)));
        } catch {
          // Ignore if no invite doc exists
        }
      }
      setSuccessMsg(`Revoked admin access for ${revokeTarget.email}.`);
      setRevokeTarget(null);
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
                <span>Server Security & Admin Allowlist</span>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Zero-Trust Rules Active
                </span>
              </h2>
              <p className="text-xs text-[#86868B] mt-0.5">
                Admin privileges and payment controls are enforced inside Firestore and Storage security rules, never relying on client UI hiding.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-4 border-t border-black/[0.04] text-xs">
          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Key className="w-3.5 h-3.5 text-emerald-600" />
              <span>Verified Email Tokens</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Firestore and Storage rules require <code className="text-emerald-800 font-mono font-medium">email_verified == true</code>.
            </p>
          </div>

          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Database className="w-3.5 h-3.5 text-sky-600" />
              <span>Payment & Status Locks</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Clients can never modify <code className="text-[#1D1D1F] font-mono font-medium">paymentStatus</code>, fees, or payment links.
            </p>
          </div>

          <div className="p-4 bg-[#F5F5F7]/50 border border-black/[0.06] rounded-xl">
            <div className="flex items-center gap-2 font-semibold text-[#1D1D1F]">
              <Lock className="w-3.5 h-3.5 text-emerald-600" />
              <span>Client & File Isolation</span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-1 leading-relaxed">
              Clients only access their own orders and deliverables; Storage writes are admin-only.
            </p>
          </div>
        </div>
      </div>

      {/* Primary Super Admin Card */}
      <div className="p-5 bg-white border border-black/[0.06] rounded-2xl flex items-center justify-between gap-4 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-xl bg-black/[0.04] border border-black/[0.06] flex items-center justify-center text-[#1D1D1F] font-bold text-xs shrink-0 font-mono">
            SA
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-semibold text-[#1D1D1F] font-mono">{PRIMARY_ADMIN_EMAIL}</span>
              <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-[#1D1D1F] text-white">
                Primary Super Admin
              </span>
            </div>
            <p className="text-[11px] text-[#86868B] mt-0.5">
              Root administrator enforced in <code className="text-[#1D1D1F] font-mono font-medium">firestore.rules</code> and <code className="text-[#1D1D1F] font-mono font-medium">storage.rules</code>.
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
            <span>Invite Admin or Pre-Press Designer</span>
          </h3>
          <p className="text-xs text-[#86868B] mt-0.5">
            Invitations are stored in <code className="font-mono">/adminInvites/&#123;email&#125;</code> and checked directly by Firestore rules when that account signs in.
          </p>
        </div>

        <form onSubmit={handleAddAdmin} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="designer@pressreadyart.com"
            className="flex-1 px-4 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F] placeholder-[#86868B] focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 font-mono transition-all"
          />

          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as 'admin' | 'designer')}
            className="px-3.5 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-xl text-[#1D1D1F] font-medium focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 transition-all"
          >
            <option value="admin">Admin (Full Access)</option>
            <option value="designer">Pre-Press Designer (Art & Deliverables)</option>
          </select>

          <button
            type="submit"
            disabled={adding}
            className="px-5 py-2 text-xs font-semibold text-white bg-[#1D1D1F] hover:bg-black rounded-xl transition-all shadow-xs disabled:opacity-50 whitespace-nowrap cursor-pointer"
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

      {/* Invited Emails Directory */}
      <div className="bg-white border border-black/[0.06] rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="px-5 py-3 border-b border-black/[0.04] flex items-center justify-between bg-black/[0.02]">
          <span className="text-xs font-semibold text-[#1D1D1F] flex items-center gap-2">
            <Mail className="w-3.5 h-3.5 text-emerald-600" />
            <span>Email Allowlist Invitations ({invites.length})</span>
          </span>
          <span className="text-[11px] text-[#86868B] font-mono">Collection: /adminInvites</span>
        </div>

        {invites.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#86868B]">
            No additional team email invitations added yet.
          </div>
        ) : (
          <div className="divide-y divide-black/[0.04]">
            {invites.map((inv) => {
              const hasMixedCase = isMixedCaseEmailId(inv.id, inv.email);
              return (
                <div key={inv.id} className="p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[#1D1D1F] font-mono">{inv.email}</span>
                      {hasMixedCase && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-amber-50 text-amber-800 border border-amber-200">
                          Legacy mixed-case ID ({inv.id})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#86868B] mt-0.5">
                      Invited {inv.addedAt ? new Date(inv.addedAt).toLocaleDateString() : 'Recently'} by {inv.addedBy}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                      {inv.role}
                    </span>
                    <button
                      onClick={() =>
                        setRevokeTarget({ collectionName: 'adminInvites', id: inv.id, email: inv.email })
                      }
                      className="p-1.5 text-[#86868B] hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                      title="Revoke Invitation"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active UID Admins Directory */}
      <div className="bg-white border border-black/[0.06] rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="px-5 py-3 border-b border-black/[0.04] flex items-center justify-between bg-black/[0.02]">
          <span className="text-xs font-semibold text-[#1D1D1F]">
            Active Authenticated Admins ({loading ? '...' : admins.length})
          </span>
          <span className="text-[11px] text-[#86868B] font-mono">Collection: /admins</span>
        </div>

        <div className="divide-y divide-black/[0.04]">
          {admins.map((admin) => {
            const isPrimary = admin.email.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase();
            const isSelf = user?.uid === admin.id;
            return (
              <div key={admin.id} className="p-4 flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-[#1D1D1F] font-mono">{admin.email}</div>
                  <div className="text-[11px] text-[#86868B] mt-0.5">
                    UID: <span className="font-mono">{admin.id}</span> · Added{' '}
                    {admin.addedAt ? new Date(admin.addedAt).toLocaleDateString() : 'Recently'}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono font-medium bg-black/[0.04] text-[#1D1D1F] border border-black/[0.06]">
                    {admin.role}
                  </span>
                  {!isPrimary && !isSelf && (
                    <button
                      onClick={() =>
                        setRevokeTarget({ collectionName: 'admins', id: admin.id, email: admin.email })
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
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Administrator Access?"
        description={`Are you sure you want to remove admin authorization for ${revokeTarget?.email || ''}? They will immediately lose Firestore and Storage admin permissions.`}
        confirmLabel="Revoke Access"
        variant="danger"
        busy={revoking}
        onConfirm={confirmRevokeAdmin}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
};
