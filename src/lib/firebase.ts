import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
function createFirestoreInstance() {
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        ignoreUndefinedProperties: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}
export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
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

export async function testConnection(): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await getDocFromServer(doc(db, 'users', auth.currentUser.uid));
  } catch {
    // Transient offline/extension network errors should not block gameplay or falsely claim misconfiguration.
  }
}

export async function signInWithGooglePopup() {
  const result = await signInWithPopup(auth, googleProvider);
  const idToken = await result.user.getIdToken();
  return { user: result.user, idToken };
}

export async function signOutFirebase() {
  await firebaseSignOut(auth);
}

export async function syncUserProfileToFirestore(params: {
  uid: string;
  displayName: string;
  email: string;
  avatarUrl?: string;
  soundEnabled?: boolean;
  soundVolume?: number;
}) {
  if (!auth.currentUser || auth.currentUser.uid !== params.uid) return;
  const userRef = doc(db, 'users', params.uid);
  const safeDisplayName = params.displayName.trim().slice(0, 40) || 'Royal Player';
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: params.uid,
        displayName: safeDisplayName,
        email: params.email.slice(0, 160),
        avatarUrl: (params.avatarUrl || '').slice(0, 500),
        soundEnabled: params.soundEnabled ?? true,
        soundVolume: Math.min(1, Math.max(0, params.soundVolume ?? 0.65)),
        totalGames: 0,
        totalWins: 0,
        firstPlaceFinishes: 0,
        totalPoints: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (
      params.soundEnabled !== undefined &&
      params.soundVolume !== undefined
    ) {
      await updateDoc(userRef, {
        soundEnabled: params.soundEnabled,
        soundVolume: Math.min(1, Math.max(0, params.soundVolume)),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${params.uid}`);
  }
}

export async function saveSoundPreferencesToFirestore(
  uid: string,
  soundEnabled: boolean,
  soundVolume: number
) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const userRef = doc(db, 'users', uid);
  try {
    await updateDoc(userRef, {
      soundEnabled,
      soundVolume: Math.min(1, Math.max(0, soundVolume)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function saveMatchSummaryToFirestore(params: {
  matchId: string;
  userId: string;
  roomCode: string;
  displayName: string;
  playerCount: number;
  totalRounds: number;
  finalScore: number;
  finalRank: number;
  winnerName: string;
  durationSec: number;
}) {
  if (!auth.currentUser || auth.currentUser.uid !== params.userId) return;
  const path = `users/${params.userId}/matchHistory/${params.matchId}`;
  try {
    await setDoc(doc(db, 'users', params.userId, 'matchHistory', params.matchId), {
      matchId: params.matchId,
      userId: params.userId,
      roomCode: params.roomCode.toUpperCase().slice(0, 16),
      displayName: params.displayName.trim().slice(0, 40) || 'Royal Player',
      playerCount: Math.min(6, Math.max(4, params.playerCount)),
      totalRounds: Math.min(500, Math.max(1, params.totalRounds)),
      finalScore: Math.max(0, params.finalScore),
      finalRank: Math.min(6, Math.max(1, params.finalRank)),
      winnerName: params.winnerName.trim().slice(0, 40) || 'Winner',
      durationSec: Math.max(0, Math.round(params.durationSec)),
      completedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchUserFirestoreMatchHistory(uid: string) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return [];
  const path = `users/${uid}/matchHistory`;
  try {
    const q = query(
      collection(db, 'users', uid, 'matchHistory'),
      where('userId', '==', uid),
      orderBy('completedAt', 'desc'),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
