/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import { getApps, initializeApp, App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { verifyBearerToken } from './quotaStore';

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  photoURL?: string;
}

export type VerifyIdTokenFn = (idToken: string) => Promise<VerifiedFirebaseUser | null>;

export type RequestAuthResult =
  | { status: 'none' }
  | { status: 'admin_bearer' }
  | { status: 'authenticated'; user: VerifiedFirebaseUser }
  | { status: 'invalid'; error: string };

let cachedFirebaseApp: App | null = null;
let cachedProjectId: string | null = null;

function readConfiguredProjectId(): string | null {
  if (cachedProjectId) return cachedProjectId;

  const envProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    ''
  ).trim();

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      const cfgProjectId = typeof parsed?.projectId === 'string' ? parsed.projectId.trim() : '';
      if (cfgProjectId && cfgProjectId !== 'remixed-project-id') {
        cachedProjectId = cfgProjectId;
        return cachedProjectId;
      }
    }
  } catch {
    // ignore malformed config
  }

  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }

  return null;
}

function getFirebaseAdminApp(): App | null {
  if (cachedFirebaseApp) return cachedFirebaseApp;
  const existing = getApps();
  if (existing.length > 0) {
    cachedFirebaseApp = existing[0];
    return cachedFirebaseApp;
  }

  const projectId = readConfiguredProjectId();
  if (!projectId) return null;

  // Initializes projectId ONLY — verifyIdToken() works without GCP IAM on all tiers
  cachedFirebaseApp = initializeApp({ projectId });
  return cachedFirebaseApp;
}

async function verifyIdTokenWithAdminSdk(idToken: string): Promise<VerifiedFirebaseUser | null> {
  const adminApp = getFirebaseAdminApp();
  if (!adminApp) {
    throw new Error('Firebase projectId is not configured on the server.');
  }

  const decoded = await getAuth(adminApp).verifyIdToken(idToken);
  if (!decoded || !decoded.uid) return null;

  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : undefined,
    emailVerified: Boolean(decoded.email_verified),
    displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
    photoURL: typeof decoded.picture === 'string' ? decoded.picture : undefined,
  };
}

/**
 * Verifies Authorization Bearer header strictly on the server.
 * Never trusts client-provided UID headers or unverified claims.
 */
export async function resolveFirebaseUserFromAuthHeader(
  authHeader: string | undefined,
  customVerifier?: VerifyIdTokenFn
): Promise<RequestAuthResult> {
  if (!authHeader || typeof authHeader !== 'string') {
    return { status: 'none' };
  }

  const trimmed = authHeader.trim();
  if (!trimmed) return { status: 'none' };

  if (verifyBearerToken(trimmed)) {
    return { status: 'admin_bearer' };
  }

  if (!trimmed.startsWith('Bearer ')) {
    return {
      status: 'invalid',
      error: 'Định dạng mã xác thực không hợp lệ.',
    };
  }

  const token = trimmed.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    return {
      status: 'invalid',
      error: 'Mã xác thực Google không hợp lệ.',
    };
  }

  try {
    const verifier = customVerifier || verifyIdTokenWithAdminSdk;
    const verified = await verifier(token);
    if (!verified || !verified.uid) {
      return {
        status: 'invalid',
        error: 'Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn.',
      };
    }
    if (!verified.emailVerified) {
      return {
        status: 'invalid',
        error: 'Tài khoản Google chưa xác minh email.',
      };
    }
    return {
      status: 'authenticated',
      user: verified,
    };
  } catch {
    return {
      status: 'invalid',
      error: 'Phiên đăng nhập Google đã hết hạn hoặc không thể xác thực.',
    };
  }
}
