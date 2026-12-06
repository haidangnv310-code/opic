/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { ActorQuotaStatus } from '../types/opic';
import {
  auth,
  signInWithGooglePopup,
  signOutGoogle,
  syncUserProfileToFirestore,
} from '../firebase';

interface AuthContextValue {
  user: User | null;
  authLoading: boolean;
  signingIn: boolean;
  authError: string;
  quota: ActorQuotaStatus | null;
  quotaLoading: boolean;
  isLoginModalOpen: boolean;
  loginPromptReason: string | null;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  refreshQuota: (overrideUser?: User | null) => Promise<ActorQuotaStatus | null>;
  setQuotaFromServer: (nextQuota?: ActorQuotaStatus | null) => void;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  openLoginPrompt: (reason?: string) => void;
  closeLoginPrompt: () => void;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [quota, setQuota] = useState<ActorQuotaStatus | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(true);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [loginPromptReason, setLoginPromptReason] = useState<string | null>(null);

  const userRef = useRef<User | null>(null);

  const getAuthHeadersForUser = useCallback(
    async (targetUser: User | null, forceRefresh = false): Promise<Record<string, string>> => {
      if (!targetUser) return {};
      try {
        const token = await targetUser.getIdToken(forceRefresh);
        return token ? { Authorization: `Bearer ${token}` } : {};
      } catch {
        return {};
      }
    },
    []
  );

  const getAuthHeaders = useCallback(
    async (forceRefresh = false): Promise<Record<string, string>> => {
      return getAuthHeadersForUser(userRef.current || auth.currentUser, forceRefresh);
    },
    [getAuthHeadersForUser]
  );

  const refreshQuota = useCallback(
    async (overrideUser?: User | null): Promise<ActorQuotaStatus | null> => {
      setQuotaLoading(true);
      try {
        const target = overrideUser !== undefined ? overrideUser : userRef.current || auth.currentUser;
        const headers = await getAuthHeadersForUser(target);
        const res = await fetch('/api/auth/quota', {
          method: 'GET',
          credentials: 'same-origin',
          headers,
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        if (data?.quota) {
          setQuota(data.quota as ActorQuotaStatus);
          return data.quota as ActorQuotaStatus;
        }
        return null;
      } catch {
        return null;
      } finally {
        setQuotaLoading(false);
      }
    },
    [getAuthHeadersForUser]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      userRef.current = nextUser;
      setUser(nextUser);
      setAuthLoading(false);

      if (nextUser) {
        try {
          await syncUserProfileToFirestore(nextUser);
        } catch (err) {
          console.error('[Firestore Profile Sync]', err);
        }
      }

      await refreshQuota(nextUser);
    });

    return () => unsubscribe();
  }, [refreshQuota]);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    if (signingIn) return false;
    setSigningIn(true);
    setAuthError('');
    try {
      const signedInUser = await signInWithGooglePopup();
      userRef.current = signedInUser;
      setUser(signedInUser);
      try {
        await syncUserProfileToFirestore(signedInUser);
      } catch {}
      await refreshQuota(signedInUser);
      setIsLoginModalOpen(false);
      setLoginPromptReason(null);
      return true;
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Bạn đã đóng cửa sổ đăng nhập Google.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Trình duyệt đang chặn cửa sổ bật lên (popup). Hãy cho phép popup rồi thử lại.');
      } else {
        setAuthError('Không thể đăng nhập Google lúc này. Vui lòng thử lại.');
      }
      return false;
    } finally {
      setSigningIn(false);
    }
  }, [signingIn, refreshQuota]);

  const signOutUser = useCallback(async (): Promise<void> => {
    setAuthError('');
    await signOutGoogle();
    userRef.current = null;
    setUser(null);
    await refreshQuota(null);
  }, [refreshQuota]);

  const openLoginPrompt = useCallback((reason?: string) => {
    setAuthError('');
    setLoginPromptReason(reason || null);
    setIsLoginModalOpen(true);
  }, []);

  const closeLoginPrompt = useCallback(() => {
    setIsLoginModalOpen(false);
    setAuthError('');
  }, []);

  const setQuotaFromServer = useCallback((nextQuota?: ActorQuotaStatus | null) => {
    if (nextQuota) {
      setQuota(nextQuota);
    }
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError('');
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authLoading,
        signingIn,
        authError,
        quota,
        quotaLoading,
        isLoginModalOpen,
        loginPromptReason,
        getAuthHeaders,
        refreshQuota,
        setQuotaFromServer,
        signInWithGoogle,
        signOutUser,
        openLoginPrompt,
        closeLoginPrompt,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
