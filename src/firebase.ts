import { initializeApp } from 'firebase/app';
import {
  initializeAuth,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  GoogleAuthProvider,
  signInWithPopup,
  User,
} from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const GOOGLE_SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

// Keep Google Workspace access token strictly in memory (never in localStorage or sessionStorage)
let cachedGoogleAccessToken: string | null = null;

export function getCachedGoogleAccessToken(): string | null {
  return cachedGoogleAccessToken;
}

export function setCachedGoogleAccessToken(token: string | null): void {
  cachedGoogleAccessToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function clearCachedGoogleAccessToken(): void {
  cachedGoogleAccessToken = null;
}

/**
 * Purges any expired Firebase Auth session tokens before Auth/Firestore initialization
 * so that an expired cached token does not block Firestore when securetoken.googleapis.com
 * has not been enabled on the user's Google Cloud project.
 */
export function purgeExpiredFirebaseAuthTokens(): void {
  if (typeof window === 'undefined') return;

  try {
    if (typeof window.indexedDB !== 'undefined') {
      window.indexedDB.deleteDatabase('firebaseLocalStorageDb');
    }
  } catch {
    // Ignore IndexedDB cleanup errors
  }

  const now = Date.now();
  const storages: Storage[] = [];
  try {
    if (window.localStorage) storages.push(window.localStorage);
    if (window.sessionStorage) storages.push(window.sessionStorage);
  } catch {
    // Ignore storage access errors
  }

  for (const storage of storages) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || !key.startsWith('firebase:')) continue;
        const raw = storage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          const exp = Number(parsed?.stsTokenManager?.expirationTime ?? 0);
          if (!exp || exp <= now + 120_000) {
            keysToRemove.push(key);
          }
        } catch {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // Ignore storage cleanup errors
    }
  }
}

purgeExpiredFirebaseAuthTokens();

const app = initializeApp(firebaseConfig);
export const auth = initializeAuth(app, {
  persistence: browserLocalPersistence,
  popupRedirectResolver: browserPopupRedirectResolver,
});
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

/**
 * Signs in (or re-authorizes) with Google via popup and caches the Google Sheets
 * OAuth access token strictly in memory for the current session.
 */
export async function signInWithGoogleSheets(
  forceAccountSelect: boolean = false
): Promise<{ user: User; accessToken: string | null }> {
  const provider = new GoogleAuthProvider();
  provider.addScope(GOOGLE_SHEETS_SCOPE);
  if (forceAccountSelect) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;
  setCachedGoogleAccessToken(accessToken);
  return { user: result.user, accessToken };
}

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
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error) {
      if (
        error.message.includes('token-service-api') ||
        error.message.includes('Fetching auth token failed')
      ) {
        purgeExpiredFirebaseAuthTokens();
        return;
      }
      if (error.message.includes('the client is offline')) {
        console.error('Please check your Firebase configuration.');
      }
    }
  }
}

testConnection();
