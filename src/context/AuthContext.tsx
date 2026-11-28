import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, loginWithGoogle, logoutUser, PRIMARY_ADMIN_EMAIL } from '../lib/firebase';
import {
  getAdminInviteLookupId,
  normalizeEmail,
  resolveAdminInviteClaim,
} from '../lib/validation';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  adminRole: 'superadmin' | 'admin' | 'designer' | null;
  adminEmail: string | null;
  authError: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  dismissError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminRole, setAdminRole] = useState<'superadmin' | 'admin' | 'designer' | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthError(null);

      if (!currentUser) {
        setIsAdmin(false);
        setAdminRole(null);
        setLoading(false);
        return;
      }

      // Security rules enforce email_verified == true
      if (!currentUser.emailVerified || !currentUser.email) {
        setIsAdmin(false);
        setAdminRole(null);
        setAuthError('A verified Google email address is required to access the admin portal.');
        setLoading(false);
        return;
      }

      try {
        const userEmail = getAdminInviteLookupId(currentUser.email);
        if (!userEmail) {
          setIsAdmin(false);
          setAdminRole(null);
          setAuthError('A valid email address is required to access the admin portal.');
          setLoading(false);
          return;
        }
        const isPrimary = userEmail === normalizeEmail(PRIMARY_ADMIN_EMAIL);

        const adminDocRef = doc(db, 'admins', currentUser.uid);
        let adminSnap;
        try {
          adminSnap = await getDoc(adminDocRef);
        } catch {
          // Proceed to check primary or invite record
        }

        if (isPrimary) {
          setIsAdmin(true);
          setAdminRole('superadmin');
          try {
            await setDoc(
              adminDocRef,
              {
                email: userEmail,
                role: 'superadmin',
                addedAt: new Date().toISOString(),
                addedBy: 'System Bootstrap',
              },
              { merge: true }
            );
          } catch {
            // Rules already authorize primary superadmin email directly
          }
        } else if (adminSnap && adminSnap.exists()) {
          const data = adminSnap.data();
          setIsAdmin(true);
          setAdminRole(data?.role || 'admin');
        } else {
          // Check normalized lowercase email-keyed invitation in /adminInvites/{email}
          const inviteRef = doc(db, 'adminInvites', userEmail);
          let inviteSnap;
          try {
            inviteSnap = await getDoc(inviteRef);
          } catch {
            // Not authorized or offline
          }

          const claim = inviteSnap && inviteSnap.exists()
            ? resolveAdminInviteClaim(userEmail, inviteSnap.id, inviteSnap.data())
            : { authorized: false as const, reason: 'No matching invitation.' };

          if (claim.authorized) {
            setIsAdmin(true);
            setAdminRole(claim.role);

            // Claim /admins/{uid} using the exact normalized record from /adminInvites/{email}
            try {
              await setDoc(adminDocRef, claim.adminRecord, { merge: true });
            } catch (claimErr) {
              console.warn('Could not materialize /admins/{uid} doc:', claimErr);
            }
          } else {
            setIsAdmin(false);
            setAdminRole(null);
          }
        }
      } catch (err: unknown) {
        console.error('Error verifying admin authorization:', err);
        setAuthError(err instanceof Error ? err.message : 'Failed to verify admin status.');
        setIsAdmin(false);
        setAdminRole(null);
      } finally {
        setLoading(false);
      }
    });

    return () => unsubscribe();
  }, []);

  const handleSignIn = async () => {
    setLoading(true);
    setAuthError(null);
    try {
      await loginWithGoogle();
    } catch (err: unknown) {
      console.error('Sign-in error:', err);
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await logoutUser();
      setIsAdmin(false);
      setAdminRole(null);
    } catch (err: unknown) {
      console.error('Sign out failed:', err);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        adminRole,
        adminEmail: user?.email ? normalizeEmail(user.email) : null,
        authError,
        signIn: handleSignIn,
        signOut: handleSignOut,
        dismissError: () => setAuthError(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
