import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import {
  getStorage,
  ref,
  uploadBytesResumable,
  getDownloadURL,
  getBlob,
  deleteObject,
} from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';
import { isValidOrderStoragePath, redactUrlTokens, sanitizeFileName } from './validation';

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const PRIMARY_ADMIN_EMAIL = 'txrespect6@gmail.com';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: redactUrlTokens(rawMessage),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Connection test on application boot
export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

testConnection();

export interface StorageUploadResult {
  url: string;
  storagePath: string;
  sizeBytes: number;
  contentType: string;
}

/**
 * Uploads a File to Firebase Storage under orders/{orderId}/{folder}/...
 * with real progress callbacks and verified getDownloadURL.
 */
export function uploadOrderFile(
  orderId: string,
  folder: 'deliverables' | 'proofs' | 'references' | 'attachments',
  file: File,
  onProgress?: (percent: number) => void,
  targetNamespace: 'briefs' | 'orders' = 'briefs'
): Promise<StorageUploadResult> {
  const safeName = sanitizeFileName(file.name);
  const uniquePrefix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const storagePath = `${targetNamespace}/${orderId}/${folder}/${uniquePrefix}_${safeName}`;
  const storageRef = ref(storage, storagePath);

  return new Promise((resolve, reject) => {
    const uploadTask = uploadBytesResumable(storageRef, file, {
      contentType: file.type || 'application/octet-stream',
    });

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.totalBytes > 0 && onProgress) {
          const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
          onProgress(pct);
        }
      },
      (error) => {
        reject(error);
      },
      async () => {
        try {
          const url = await getDownloadURL(uploadTask.snapshot.ref);
          resolve({
            url,
            storagePath,
            sizeBytes: file.size,
            contentType: file.type || 'application/octet-stream',
          });
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}

/**
 * Fetches a file via the authenticated Firebase Storage SDK (enforcing storage.rules
 * on every read) and returns an ephemeral object URL for preview/download.
 */
export async function getAuthorizedOrderFileBlobUrl(storagePath: string): Promise<string> {
  if (!isValidOrderStoragePath(storagePath)) {
    throw new Error('Invalid Firebase Storage path.');
  }
  const fileRef = ref(storage, storagePath.trim());
  const blob = await getBlob(fileRef);
  return URL.createObjectURL(blob);
}

export async function deleteOrderStorageFile(storagePath?: string): Promise<void> {
  if (!storagePath) return;
  if (!isValidOrderStoragePath(storagePath)) {
    throw new Error('Refusing to delete invalid storage path.');
  }
  try {
    const fileRef = ref(storage, storagePath.trim());
    await deleteObject(fileRef);
  } catch (err: unknown) {
    // Ignore already-deleted objects so Firestore metadata can still be cleaned up
    const code = (err as { code?: string })?.code;
    if (code !== 'storage/object-not-found') {
      console.error('Storage delete error');
      throw err;
    }
  }
}

export async function loginWithGoogle() {
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (err) {
    console.error('Google Sign In failed:', err);
    throw err;
  }
}

export async function logoutUser() {
  try {
    await signOut(auth);
  } catch (err) {
    console.error('Sign out error:', err);
    throw err;
  }
}
