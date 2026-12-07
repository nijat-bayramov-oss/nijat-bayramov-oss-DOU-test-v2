import { initializeApp, getApps } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const required = ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_AUTH_DOMAIN", "VITE_FIREBASE_PROJECT_ID", "VITE_FIREBASE_APP_ID"] as const;
const env = import.meta.env;
const missing = required.filter((key) => !env[key]);

export const firebaseReady = missing.length === 0 && Boolean(env.VITE_ORG_ID);
export const firebaseSetupMessage = missing.length
  ? `Не заданы параметры staging: ${missing.join(", ")}`
  : !env.VITE_ORG_ID ? "Не задан VITE_ORG_ID для учебного пространства." : "";

const app = firebaseReady
  ? (getApps()[0] ?? initializeApp({
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      appId: env.VITE_FIREBASE_APP_ID,
    }))
  : undefined;

export const auth = app ? getAuth(app) : undefined;
export const db = app ? getFirestore(app) : undefined;
export const orgId = String(env.VITE_ORG_ID ?? "");

export type OrgRole = "owner" | "admin" | "teacher" | "student";
export interface Membership {
  role: OrgRole;
  status: "active" | "invited" | "suspended";
  displayName?: string;
}
