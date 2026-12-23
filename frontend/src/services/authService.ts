import {
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type User as FirebaseUser,
} from 'firebase/auth'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import {
  buildAuditLogRecord,
  buildSyncOutboxRecord,
  createLocalId,
  createOutboxIdempotencyKey,
  db,
  nextIsoTimestamp,
} from '../data/local'
import type { UserProfileRecord, UserRole } from '../data/local/types'
import { getFirebaseAuthInstance, getFirestoreInstance, isFirebaseConfigured } from './firebase'
import { assertPermission, DEFAULT_ROLE_DISCOUNT_LIMITS } from './permissions'

export interface AuthSessionState {
  mode: 'CLOUD_SYNC' | 'SINGLE_DEVICE_LOCAL'
  authenticated: boolean
  user: UserProfileRecord | null
  firebaseConfigured: boolean
  loading: boolean
  error?: string
}

export const LOCAL_DEFAULT_OWNER_ID = 'LOCAL_OWNER_SETUP'

export async function hashLocalPin(pin: string): Promise<string> {
  const normalized = pin.trim()
  const encoder = new TextEncoder()
  const data = encoder.encode(`the-boys-mobile-pin:${normalized}`)
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  // Fallback deterministic hash for non-WebCrypto test environments
  let hash = 2166136261
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i]!
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export async function ensureLocalDefaultOwner(): Promise<UserProfileRecord> {
  const existing = await db.users.get(LOCAL_DEFAULT_OWNER_ID)
  if (existing) return existing

  const now = new Date().toISOString()
  const owner: UserProfileRecord = {
    id: LOCAL_DEFAULT_OWNER_ID,
    username: 'owner',
    fullName: 'Shop Owner (Local)',
    role: 'OWNER',
    canApproveTradeIn: true,
    canInspectReturn: true,
    canApproveTransfer: true,
    maxDiscountPercent: 100,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }
  await db.users.put(owner)
  return owner
}

export async function listUsers(): Promise<UserProfileRecord[]> {
  await ensureLocalDefaultOwner()
  const users = await db.users.toArray()
  return users.sort((a, b) => a.fullName.localeCompare(b.fullName))
}

export interface CreateStaffProfileInput {
  username: string
  fullName: string
  email?: string
  role: UserRole
  branchId?: string
  canApproveTradeIn?: boolean
  canInspectReturn?: boolean
  canApproveTransfer?: boolean
  maxDiscountPercent?: number
  localPin?: string
  /** Optional Firebase Auth UID if Owner already created the account in Firebase Console */
  firebaseUid?: string
}

/** Owner-only staff profile creation (no public self-registration). */
export async function createStaffProfile(
  input: CreateStaffProfileInput,
  actor: UserProfileRecord,
): Promise<UserProfileRecord> {
  assertPermission(actor, 'TEAM_MANAGE')

  const username = input.username.trim().toLowerCase()
  const fullName = input.fullName.trim()
  if (!username || !fullName) {
    throw new Error('Username and full name are required.')
  }

  const maxDiscount =
    input.maxDiscountPercent !== undefined
      ? Math.max(0, Math.min(100, Math.round(input.maxDiscountPercent)))
      : DEFAULT_ROLE_DISCOUNT_LIMITS[input.role]

  const localPinHash = input.localPin?.trim() ? await hashLocalPin(input.localPin) : undefined
  const now = new Date().toISOString()
  const profile: UserProfileRecord = {
    id: input.firebaseUid?.trim() || createLocalId('user'),
    username,
    fullName,
    ...(input.email?.trim() ? { email: input.email.trim().toLowerCase() } : {}),
    role: input.role,
    ...(input.branchId ? { branchId: input.branchId } : {}),
    canApproveTradeIn: Boolean(input.canApproveTradeIn || input.role === 'OWNER'),
    canInspectReturn: Boolean(input.canInspectReturn || input.role === 'OWNER'),
    canApproveTransfer: Boolean(input.canApproveTransfer || input.role === 'OWNER'),
    maxDiscountPercent: maxDiscount,
    ...(localPinHash ? { localPinHash } : {}),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }

  await db.transaction('rw', db.users, db.auditLogs, db.syncOutbox, async () => {
    const dup = await db.users.where('username').equals(username).first()
    if (dup) throw new Error(`Username "${username}" already exists.`)

    await db.users.add(profile)
    const { localPinHash: _omitPin, ...safeProfile } = profile
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'USER_PROFILE',
        entityId: profile.id,
        action: 'CREATE',
        actorId: actor.id,
        occurredAt: now,
        after: safeProfile,
        reason: 'Owner created staff profile',
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('team', 'USER_PROFILE', profile.id, 'CREATE'),
        entityType: 'USER_PROFILE',
        entityId: profile.id,
        operation: 'CREATE',
        payload: { user: safeProfile },
        createdAt: now,
      }),
    )
  })

  // If Firebase is configured, also sync the user profile document to Firestore (requires Owner rule)
  const firestore = getFirestoreInstance()
  if (firestore && isFirebaseConfigured()) {
    try {
      const { localPinHash: _omitPin, ...safeProfile } = profile
      await setDoc(doc(firestore, 'users', profile.id), safeProfile, { merge: true })
    } catch {
      // Queued in syncOutbox for retry if offline or rules reject
    }
  }

  return profile
}

export async function updateStaffProfile(
  userId: string,
  updates: Partial<Omit<UserProfileRecord, 'id' | 'createdAt' | 'updatedAt'>> & { localPin?: string },
  actor: UserProfileRecord,
): Promise<UserProfileRecord> {
  assertPermission(actor, 'TEAM_MANAGE')

  const newPinHash = updates.localPin?.trim() ? await hashLocalPin(updates.localPin) : undefined

  return db.transaction('rw', db.users, db.auditLogs, db.syncOutbox, async () => {
    const current = await db.users.get(userId)
    if (!current) throw new Error('User profile not found.')

    const now = nextIsoTimestamp(current.updatedAt)
    const { localPin: _pin, ...rest } = updates
    const updated: UserProfileRecord = {
      ...current,
      ...rest,
      ...(newPinHash ? { localPinHash: newPinHash } : {}),
      updatedAt: now,
    }

    await db.users.put(updated)
    const { localPinHash: _omitBefore, ...safeBefore } = current
    const { localPinHash: _omitAfter, ...safeAfter } = updated
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'USER_PROFILE',
        entityId: updated.id,
        action: 'UPDATE',
        actorId: actor.id,
        occurredAt: now,
        before: safeBefore,
        after: safeAfter,
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('team', 'USER_PROFILE', updated.id, 'UPDATE', now),
        entityType: 'USER_PROFILE',
        entityId: updated.id,
        operation: 'UPDATE',
        payload: { user: safeAfter },
        createdAt: now,
      }),
    )
    return updated
  })
}

export async function signInWithFirebaseEmail(email: string, password: string): Promise<UserProfileRecord> {
  const auth = getFirebaseAuthInstance()
  const firestore = getFirestoreInstance()
  if (!auth || !firestore || !isFirebaseConfigured()) {
    throw new Error('Firebase is not configured. Cloud authentication is disabled in Single-Device Local Mode.')
  }

  const credential = await signInWithEmailAndPassword(auth, email.trim(), password)
  const uid = credential.user.uid
  const userDoc = await getDoc(doc(firestore, 'users', uid))

  if (!userDoc.exists()) {
    await firebaseSignOut(auth)
    throw new Error('No staff profile found in Firestore for this account. Contact the Owner.')
  }

  const data = userDoc.data() as UserProfileRecord
  if (data.status !== 'ACTIVE') {
    await firebaseSignOut(auth)
    throw new Error('This staff account is archived or disabled.')
  }

  const profile: UserProfileRecord = { ...data, id: uid }
  await db.users.put(profile)
  return profile
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuthInstance()
  if (auth) {
    await firebaseSignOut(auth)
  }
}

export function subscribeFirebaseAuth(
  onUser: (user: UserProfileRecord | null, fbUser: FirebaseUser | null, error?: string) => void,
): () => void {
  const auth = getFirebaseAuthInstance()
  const firestore = getFirestoreInstance()
  if (!auth || !firestore || !isFirebaseConfigured()) {
    return () => {}
  }

  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      onUser(null, null)
      return
    }
    try {
      const snap = await getDoc(doc(firestore, 'users', fbUser.uid))
      if (!snap.exists()) {
        onUser(null, fbUser, 'Account has no Firestore staff profile.')
        return
      }
      const profile = { ...(snap.data() as UserProfileRecord), id: fbUser.uid }
      if (profile.status !== 'ACTIVE') {
        onUser(null, fbUser, 'Staff account is inactive.')
        return
      }
      await db.users.put(profile)
      onUser(profile, fbUser)
    } catch (err) {
      // Offline fallback to cached local profile for this verified Firebase UID only
      const cached = await db.users.get(fbUser.uid)
      if (cached && cached.status === 'ACTIVE') {
        onUser(cached, fbUser)
      } else {
        onUser(null, fbUser, err instanceof Error ? err.message : 'Failed to load staff profile.')
      }
    }
  })
}

export async function verifyLocalOperatorSwitch(userId: string, pin?: string): Promise<UserProfileRecord> {
  const user = await db.users.get(userId)
  if (!user || user.status !== 'ACTIVE') {
    throw new Error('Operator profile not found or inactive.')
  }
  if (user.localPinHash) {
    if (!pin?.trim()) {
      throw new Error('PIN is required for this operator.')
    }
    const candidate = await hashLocalPin(pin)
    if (candidate !== user.localPinHash) {
      throw new Error('Incorrect PIN.')
    }
  }
  await db.appMeta.put({
    key: 'auth.activeLocalOperatorId',
    value: user.id,
    updatedAt: new Date().toISOString(),
  })
  return user
}

export async function getActiveLocalOperator(): Promise<UserProfileRecord> {
  const owner = await ensureLocalDefaultOwner()
  const meta = await db.appMeta.get('auth.activeLocalOperatorId')
  if (meta?.value) {
    const found = await db.users.get(meta.value)
    if (found && found.status === 'ACTIVE') return found
  }
  return owner
}
