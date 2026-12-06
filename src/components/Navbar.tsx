/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { LogOut } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { GoogleLogoIcon } from './LoginPromptModal';

export type ActiveTab = 'exam' | 'history';

interface NavbarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  examInProgress: boolean;
  showNewExamAction: boolean;
  onStartNewExamClick: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onSelectTab,
  examInProgress,
  showNewExamAction,
  onStartNewExamClick,
}) => {
  const { user, authLoading, signingIn, quota, signInWithGoogle, signOutUser } = useAuth();

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200">
      <div className="max-w-6xl mx-auto flex items-center justify-between gap-6 px-4 sm:px-6 py-3">
        <button
          type="button"
          onClick={() => onSelectTab('exam')}
          className="text-lg font-extrabold tracking-tight text-violet-800 whitespace-nowrap shrink-0 hover:opacity-85 transition-opacity"
        >
          OPIc Lab
        </button>

        <nav className="flex items-center gap-5 sm:gap-7 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => onSelectTab('exam')}
            className={`whitespace-nowrap shrink-0 transition-colors py-1 border-b-2 ${
              activeTab === 'exam'
                ? 'text-violet-700 font-semibold border-violet-700'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            {examInProgress ? 'Phòng thi (15 câu)' : 'Thi thử OPIc'}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('history')}
            className={`whitespace-nowrap shrink-0 transition-colors py-1 border-b-2 ${
              activeTab === 'history'
                ? 'text-violet-700 font-semibold border-violet-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            Lịch sử thi
          </button>
        </nav>

        <div className="flex items-center gap-4 shrink-0">
          {quota && !examInProgress && (
            <span className="hidden md:inline text-xs font-medium text-slate-500 tabular-nums whitespace-nowrap">
              {quota.unlimited
                ? 'Đang mở không giới hạn · Chấm AI sẵn sàng'
                : quota.mode === 'google_user'
                ? `${quota.examsCreatedRemaining}/${quota.maxExamsCreated} đề · ${quota.examsGradedRemaining}/${quota.maxExamsGraded} chấm`
                : quota.canCreateExam || quota.canGradeExam
                ? `Thử miễn phí: ${quota.examsCreatedRemaining}/${quota.maxExamsCreated} đề · ${quota.examsGradedRemaining}/${quota.maxExamsGraded} chấm`
                : 'Hết lượt thử miễn phí'}
            </span>
          )}

          {showNewExamAction && !examInProgress && (
            <button
              type="button"
              onClick={onStartNewExamClick}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Làm đề mới
            </button>
          )}

          {!authLoading &&
            (user ? (
              <div className="flex items-center gap-2 pl-2 border-l border-slate-200">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Google Avatar'}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-full border border-slate-200 object-cover"
                  />
                ) : (
                  <span className="w-7 h-7 rounded-full bg-violet-100 text-violet-800 text-xs font-bold flex items-center justify-center">
                    {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="hidden sm:inline text-xs font-semibold text-slate-700 max-w-[115px] truncate">
                  {user.displayName || user.email}
                </span>
                {!examInProgress && (
                  <button
                    type="button"
                    onClick={signOutUser}
                    title="Đăng xuất tài khoản Google"
                    aria-label="Đăng xuất"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ) : (
              !examInProgress && (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={signInWithGoogle}
                  className="px-3.5 py-1.5 text-xs font-bold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 disabled:opacity-60"
                >
                  <GoogleLogoIcon />
                  <span>{signingIn ? 'Đang kết nối...' : 'Đăng nhập Google'}</span>
                </button>
              )
            ))}
        </div>
      </div>
    </header>
  );
};
