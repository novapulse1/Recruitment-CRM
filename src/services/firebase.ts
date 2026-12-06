/**
 * NovaPulse CRM - Firebase Client Configuration
 *
 * Initializes Firebase Authentication and Cloud Firestore using VITE_FIREBASE_* environment variables.
 * Supports connecting to local Firebase Emulator Suite when VITE_USE_EMULATOR=true.
 */

import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, type Auth } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, type Firestore } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export const firebaseConfig: FirebaseConfig = {
  apiKey: (import.meta.env.VITE_FIREBASE_API_KEY || '').trim(),
  authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
  projectId: (import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (import.meta.env.VITE_FIREBASE_APP_ID || '').trim(),
  measurementId: (import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || '').trim()
};

const useEmulator =
  String(import.meta.env.VITE_USE_EMULATOR || '').toLowerCase() === 'true' ||
  (typeof window !== 'undefined' && Boolean((window as any).__NOVAPULSE_USE_EMULATOR__));

export function isFirebaseConfigured(): boolean {
  if (useEmulator) return Boolean(firebaseConfig.projectId || 'novapulse-crm');
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.authDomain &&
      firebaseConfig.projectId &&
      firebaseConfig.appId &&
      !firebaseConfig.apiKey.includes('YOUR_') &&
      firebaseConfig.apiKey.length > 5
  );
}

export function getMissingFirebaseEnvVars(): string[] {
  const missing: string[] = [];
  if (!firebaseConfig.apiKey) missing.push('VITE_FIREBASE_API_KEY');
  if (!firebaseConfig.authDomain) missing.push('VITE_FIREBASE_AUTH_DOMAIN');
  if (!firebaseConfig.projectId) missing.push('VITE_FIREBASE_PROJECT_ID');
  if (!firebaseConfig.storageBucket) missing.push('VITE_FIREBASE_STORAGE_BUCKET');
  if (!firebaseConfig.messagingSenderId) missing.push('VITE_FIREBASE_MESSAGING_SENDER_ID');
  if (!firebaseConfig.appId) missing.push('VITE_FIREBASE_APP_ID');
  return missing;
}

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let storage: FirebaseStorage | null = null;
let emulatorsConnected = false;

const effectiveConfig: FirebaseConfig = useEmulator
  ? {
      apiKey: firebaseConfig.apiKey || 'demo-novapulse-key',
      authDomain: firebaseConfig.authDomain || '127.0.0.1',
      projectId: firebaseConfig.projectId || 'novapulse-crm',
      storageBucket: firebaseConfig.storageBucket || 'novapulse-crm.appspot.com',
      messagingSenderId: firebaseConfig.messagingSenderId || '000000000000',
      appId: firebaseConfig.appId || '1:000000000000:web:emulator'
    }
  : firebaseConfig;

if (isFirebaseConfigured()) {
  try {
    app = getApps().length > 0 ? getApp() : initializeApp(effectiveConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    if (useEmulator && !emulatorsConnected) {
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      connectFirestoreEmulator(db, '127.0.0.1', 8080);
      emulatorsConnected = true;
    }
    try {
      storage = getStorage(app);
    } catch {
      storage = null;
    }
  } catch (err) {
    console.error('Firebase initialization failed:', err);
  }
}

export { app, auth, db, storage, useEmulator };
