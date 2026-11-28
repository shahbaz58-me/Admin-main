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
      <div className="p-6 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0 shadow-2xs">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2.5">
                <span>Server-Side Security & Admin Allowlist</span>
                <span className="text-xs px-2.5 py-0.5 rounded-full font-mono font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Zero-Trust Rules Active
                </span>
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Admin privileges and payment controls are enforced inside Firestore and Storage security rules, never relying on client UI hiding.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-4 border-t border-slate-100 text-sm">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Key className="w-4 h-4 text-emerald-600" />
              <span>Verified Email Tokens</span>
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Firestore and Storage rules require <code className="text-emerald-800 font-mono font-semibold">email_verified == true</code>.
            </p>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Database className="w-4 h-4 text-sky-600" />
              <span>Payment & Status Locks</span>
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Clients can never modify <code className="text-slate-800 font-mono font-semibold">paymentStatus</code>, fees, or payment links.
            </p>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Lock className="w-4 h-4 text-emerald-600" />
              <span>Client & File Isolation</span>
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Clients only access their own orders and deliverables; Storage writes for deliverables are admin-only.
            </p>
          </div>
        </div>
      </div>

      {/* Primary Super Admin Card */}
      <div className="p-5 bg-white border border-slate-200 rounded-2xl flex items-center justify-between gap-4 shadow-2xs">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-800 font-extrabold text-sm shrink-0 font-mono">
            SA
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-sm font-bold text-slate-900 font-mono">{PRIMARY_ADMIN_EMAIL}</span>
              <span className="text-xs px-2 py-0.5 rounded-full font-bold bg-emerald-600 text-white shadow-2xs">
                Primary Super Admin
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Root administrator enforced in <code className="text-slate-800 font-mono font-semibold">firestore.rules</code> and <code className="text-slate-800 font-mono font-semibold">storage.rules</code>.
            </p>
          </div>
        </div>

        <div className="text-sm font-semibold text-emerald-700 flex items-center gap-1.5 bg-emerald-50 px-3 py-1 rounded-lg border border-emerald-200/80">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>Active</span>
        </div>
      </div>

      {/* Add New Administrator Form */}
      <div className="p-6 bg-white border border-slate-200 rounded-2xl space-y-4 shadow-2xs">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <UserPlus className="w-4.5 h-4.5 text-emerald-600" />
            <span>Invite Admin or Pre-Press Designer</span>
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Invitations are stored in <code className="font-mono">/adminInvites/&#123;email&#125;</code> and checked directly by Firestore rules when that Google account signs in.
          </p>
        </div>

        <form onSubmit={handleAddAdmin} className="flex flex-col sm:flex-row gap-3">
          <input
            type="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="designer@pressreadyart.com"
            className="flex-1 px-4 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 font-mono"
          />

          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as 'admin' | 'designer')}
            className="px-4 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl text-slate-800 font-medium focus:outline-none focus:border-emerald-600"
          >
            <option value="admin">Admin (Full Access)</option>
            <option value="designer">Pre-Press Designer (Art & Deliverables)</option>
          </select>

          <button
            type="submit"
            disabled={adding}
            className="px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-xs disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            {adding ? 'Saving Invite...' : 'Grant Access'}
          </button>
        </form>

        {successMsg && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-800 flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-sm text-rose-800 flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Invited Emails Directory */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <span className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Mail className="w-4 h-4 text-emerald-600" />
            <span>Email Allowlist Invitations ({invites.length})</span>
          </span>
          <span className="text-xs text-slate-500 font-mono">Collection: /adminInvites</span>
        </div>

        {invites.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            No additional team email invitations added yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {invites.map((inv) => {
              const hasMixedCase = isMixedCaseEmailId(inv.id, inv.email);
              return (
                <div key={inv.id} className="p-4 sm:p-5 flex items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-800 font-mono">{inv.email}</span>
                      {hasMixedCase && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          Legacy mixed-case ID ({inv.id})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Invited {inv.addedAt ? new Date(inv.addedAt).toLocaleDateString() : 'Recently'} by {inv.addedBy}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs px-2.5 py-1 rounded-full font-mono font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                      {inv.role}
                    </span>
                    <button
                      onClick={() =>
                        setRevokeTarget({ collectionName: 'adminInvites', id: inv.id, email: inv.email })
                      }
                      className="p-2 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                      title="Revoke Invitation"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active UID Admins Directory */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <span className="text-sm font-bold text-slate-900">
            Active Authenticated Admins ({loading ? '...' : admins.length})
          </span>
          <span className="text-xs text-slate-500 font-mono">Collection: /admins</span>
        </div>

        <div className="divide-y divide-slate-100">
          {admins.map((admin) => {
            const isPrimary = admin.email.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase();
            const isSelf = user?.uid === admin.id;
            return (
              <div key={admin.id} className="p-4 sm:p-5 flex items-center justify-between">
                <div>
                  <div className="text-sm font-bold text-slate-800 font-mono">{admin.email}</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    UID: <span className="font-mono">{admin.id}</span> · Added{' '}
                    {admin.addedAt ? new Date(admin.addedAt).toLocaleDateString() : 'Recently'}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs px-2.5 py-1 rounded-full font-mono font-medium bg-slate-100 text-slate-700 border border-slate-200">
                    {admin.role}
                  </span>
                  {!isPrimary && !isSelf && (
                    <button
                      onClick={() =>
                        setRevokeTarget({ collectionName: 'admins', id: admin.id, email: admin.email })
                      }
                      className="p-2 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                      title="Revoke Admin Access"
                    >
                      <Trash2 className="w-4 h-4" />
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
