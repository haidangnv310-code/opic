/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { AlertCircle, CheckCircle2, Lock, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export const LoginPromptModal: React.FC = () => {
  const {
    isLoginModalOpen,
    loginPromptReason,
    signingIn,
    authError,
    signInWithGoogle,
    closeLoginPrompt,
  } = useAuth();

  if (!isLoginModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-login-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 id="google-login-modal-title" className="text-base sm:text-lg font-extrabold text-slate-900">
                Đăng nhập bằng Google
              </h2>
              <p className="text-xs text-slate-500">Mở khóa miễn phí theo tài khoản cá nhân</p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeLoginPrompt}
            aria-label="Đóng hộp thoại đăng nhập"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loginPromptReason && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-950 leading-relaxed">
            {loginPromptReason}
          </div>
        )}

        <div className="bg-violet-50/70 rounded-xl border border-violet-200 p-4 space-y-2 text-xs sm:text-sm text-slate-800">
          <p className="font-bold text-violet-950">Quyền lợi khi đăng nhập Google (Miễn phí):</p>
          <ul className="space-y-1.5">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>15 lượt tạo đề thi thử</strong> 15 câu với Eva
              </span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>10 lượt chấm điểm AI trực tiếp</strong> kèm chép lời & sửa lỗi ngữ pháp
              </span>
            </li>
          </ul>
          <p className="text-[11px] text-slate-500 pt-1">
            Khi chưa đăng nhập, mỗi thiết bị chỉ được dùng thử miễn phí 1 lần.
          </p>
        </div>

        {authError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-800"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{authError}</span>
          </div>
        )}

        <div className="flex flex-col gap-2.5 pt-1">
          <button
            type="button"
            disabled={signingIn}
            onClick={signInWithGoogle}
            className="w-full px-4 py-3 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-sm font-bold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60 shadow-xs"
          >
            <GoogleLogoIcon />
            <span>{signingIn ? 'Đang kết nối Google...' : 'Tiếp tục với tài khoản Google'}</span>
          </button>

          <button
            type="button"
            onClick={closeLoginPrompt}
            className="w-full px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-semibold transition-colors"
          >
            Để sau
          </button>
        </div>
      </div>
    </div>
  );
};

export const GoogleLogoIcon: React.FC = () => (
  <svg className="w-4 h-4 shrink-0 bg-white rounded-full p-0.5" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
    />
  </svg>
);
