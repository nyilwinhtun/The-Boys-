import { initializeApp, getApps, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, type Firestore } from 'firebase/firestore'

export type AppConnectivityMode = 'CLOUD_SYNC' | 'SINGLE_DEVICE_LOCAL'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() ?? '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() ?? '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() ?? '',
}

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey
      && firebaseConfig.authDomain
      && firebaseConfig.projectId
      && firebaseConfig.appId,
  )
}

export function getAppConnectivityMode(): AppConnectivityMode {
  return isFirebaseConfigured() ? 'CLOUD_SYNC' : 'SINGLE_DEVICE_LOCAL'
}

export function getMissingFirebaseEnvVars(): string[] {
  const missing: string[] = []
  if (!firebaseConfig.apiKey) missing.push('VITE_FIREBASE_API_KEY')
  if (!firebaseConfig.authDomain) missing.push('VITE_FIREBASE_AUTH_DOMAIN')
  if (!firebaseConfig.projectId) missing.push('VITE_FIREBASE_PROJECT_ID')
  if (!firebaseConfig.appId) missing.push('VITE_FIREBASE_APP_ID')
  return missing
}

let cachedApp: FirebaseApp | null = null
let cachedAuth: Auth | null = null
let cachedDb: Firestore | null = null

export function getFirebaseAppInstance(): FirebaseApp | null {
  if (!isFirebaseConfigured()) return null
  if (!cachedApp) {
    cachedApp = getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig)
  }
  return cachedApp
}

export function getFirebaseAuthInstance(): Auth | null {
  const app = getFirebaseAppInstance()
  if (!app) return null
  if (!cachedAuth) {
    cachedAuth = getAuth(app)
  }
  return cachedAuth
}

export function getFirestoreInstance(): Firestore | null {
  const app = getFirebaseAppInstance()
  if (!app) return null
  if (!cachedDb) {
    try {
      cachedDb = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      })
    } catch {
      cachedDb = initializeFirestore(app, {})
    }
  }
  return cachedDb
}
