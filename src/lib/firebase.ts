
import "dotenv/config";

import {
  applicationDefault,
  getApps,
  initializeApp,
} from "firebase-admin/app";

import { getFirestore } from "firebase-admin/firestore";

// - initializeApp() initializes your Firebase project.
// - applicationDefault() reads the service account credentials from the environment variable.
// - getFirestore() gives us access to the Firestore database.
// - getApps()[0] prevents duplicate initialization.

// Avoid initializing Firebase more than once
const firebaseApp =
  getApps()[0] ??
  initializeApp({
    credential: applicationDefault(),
  });

// Export Firestore database instance
export const firestore = getFirestore(firebaseApp);
