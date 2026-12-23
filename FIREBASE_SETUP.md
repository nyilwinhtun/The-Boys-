# Firebase Spark Setup Guide (The Boys Mobile POS)

This app runs on **Firebase Spark (Free Tier)** using **Firebase Authentication** and **Cloud Firestore** (no Cloud Functions, no paid hosting).

If Firebase environment variables are not configured, the app runs safely in **Single-Device Local Mode** using IndexedDB.

## 1. Create a Firebase Project
1. Go to the Firebase Console and create a project (Spark plan).
2. Enable **Authentication → Sign-in method → Email/Password**.
   - Keep **public self-registration disabled** (create staff accounts in Firebase Auth Console or via Owner-only provisioning).
3. Enable **Cloud Firestore** in Production Mode.

## 2. Deploy Security Rules
Deploy `firestore.rules` from the repository root:
```bash
firebase deploy --only firestore:rules
```

## 3. Create the Initial Owner Profile
1. In Firebase Authentication, create the Owner's email/password user and copy its `UID`.
2. In Cloud Firestore, create document `/users/{UID}` with:
```json
{
  "id": "<UID>",
  "username": "owner",
  "fullName": "Owner Name",
  "email": "owner@example.com",
  "role": "OWNER",
  "canApproveTradeIn": true,
  "canInspectReturn": true,
  "canApproveTransfer": true,
  "maxDiscountPercent": 100,
  "status": "ACTIVE"
}
```

## 4. Configure Frontend Environment Variables
Create `frontend/.env.local` (never commit `.env*` files):
```env
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_STORAGE_BUCKET=...
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
```
For GitHub Pages deployment, add these as GitHub Actions Repository Variables/Secrets and pass them to the build step.
