/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  History,
  Mic,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { GoogleLogoIcon } from './LoginPromptModal';
import studioHeroImg from '../assets/images/opic_studio_hero_1796546792969.jpg';

interface WelcomeLoginGateProps {
  onContinueAsGuest: () => void;
  onOpenHistory: () => void;
}

type FeaturePreviewTab = 'transcription' | 'grammar' | 'exam';

const PREVIEW_TABS: Array<{
  id: FeaturePreviewTab;
  label: string;
  title: string;
}> = [
  { id: 'transcription', label: '01. Phiên âm AI', title: 'Chép lời nguyên văn từ giọng nói thật' },
  { id: 'grammar', label: '02. Sửa lỗi ngữ pháp', title: 'Chỉ rõ câu sai & cách sửa chi tiết' },
  { id: 'exam', label: '03. Phòng thi Eva', title: '15 câu chuẩn OPIc · Đếm giờ 60–90–120s' },
];

export const WelcomeLoginGate: React.FC<WelcomeLoginGateProps> = ({
  onContinueAsGuest,
  onOpenHistory,
}) => {
  const { quota, quotaLoading, signingIn, authError, signInWithGoogle } = useAuth();
  const [activePreview, setActivePreview] = useState<FeaturePreviewTab>('transcription');
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const isUnlimited = quota ? Boolean(quota.unlimited) : true;
  const guestTrialExhausted =
    !isUnlimited &&
    Boolean(quota) &&
    quota?.mode === 'guest_device' &&
    !quota.canCreateExam;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-10">
      <div className="grid lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Column: Value Proposition, Interactive AI Transcription/Grading Preview & Tier Comparison */}
        <section className="lg:col-span-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <p className="text-xs font-semibold tracking-wide text-violet-700">
              Luyện thi nói tiếng Anh OPIc · 15 câu chuẩn phỏng vấn
            </p>

            <h1
              className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 leading-[1.15]"
              style={{ textWrap: 'balance' } as React.CSSProperties}
            >
              Luyện thi nói OPIc với{' '}
              <span className="text-violet-700">Transcription &amp; Chấm điểm bằng AI</span>
            </h1>

            <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
              Thực hành trọn vẹn bài thi nói 15 câu cùng giám khảo ảo Eva, tự động phiên âm nguyên văn câu trả lời, chấm 5 tiêu chí thang 1–6 và chỉ rõ từng câu sai ngữ pháp cần sửa.
            </p>
          </div>

          {/* Interactive 3-Tab Feature Showcase */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div
              className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl"
              role="tablist"
              aria-label="Tính năng nổi bật của OPIc Lab"
            >
              {PREVIEW_TABS.map((tab) => {
                const selected = activePreview === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActivePreview(tab.id)}
                    className={`flex-1 min-w-[120px] px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      selected
                        ? 'bg-white text-violet-800 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activePreview === 'transcription' && (
              <div className="space-y-3 text-xs sm:text-sm">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Mic className="w-3.5 h-3.5 text-violet-700" />
                    <span>Phiên âm nguyên văn theo từng câu (Q1–Q15)</span>
                  </span>
                  <span className="font-mono tabular-nums">Audio → Text</span>
                </div>
                <p className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 text-slate-800 italic leading-relaxed">
                  &ldquo;I work as a teacher at a high school. Yesterday I go to class early to prepare slides for my students.&rdquo;
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Ghi âm xong mỗi câu sẽ tự động gửi xử lý nền ngay khi bạn chuyển sang câu tiếp theo, giữ nguyên lỗi thật để bạn đối chiếu chính xác.
                </p>
              </div>
            )}

            {activePreview === 'grammar' && (
              <div className="space-y-3 text-xs sm:text-sm">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-violet-700" />
                    <span>Phát hiện lỗi sai &amp; giải thích tiếng Việt</span>
                  </span>
                  <span className="font-mono tabular-nums">Thang 1–6</span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                    <span className="font-semibold text-rose-700 shrink-0">Nói sai:</span>
                    <span className="font-mono text-rose-800">&ldquo;Yesterday I go to class early.&rdquo;</span>
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                    <span className="font-semibold text-emerald-700 shrink-0">Sửa đúng:</span>
                    <span className="font-semibold text-emerald-800">&ldquo;Yesterday I went to class early.&rdquo;</span>
                  </div>
                  <p className="text-slate-600 pt-0.5">
                    Dùng động từ quá khứ đơn &ldquo;went&rdquo; vì ngữ cảnh kể việc đã xảy ra ngày hôm qua.
                  </p>
                </div>
              </div>
            )}

            {activePreview === 'exam' && (
              <div className="space-y-3 text-xs sm:text-sm">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-violet-700" />
                    <span>Trải nghiệm thi thật · Ẩn chủ đề khi nói</span>
                  </span>
                  <span className="font-mono tabular-nums">60s → 90s → 120s</span>
                </div>
                <div className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="font-mono font-bold text-violet-800 tabular-nums">5 phần</div>
                    <div className="text-slate-600 mt-0.5">Khảo sát nền tảng chuẩn</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="font-mono font-bold text-violet-800 tabular-nums">15 câu</div>
                    <div className="text-slate-600 mt-0.5">Theo trình tự Combo &amp; RP</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="font-mono font-bold text-violet-800 tabular-nums">5 tiêu chí</div>
                    <div className="text-slate-600 mt-0.5">Chấm trực tiếp từ âm thanh</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Transparent Quota Comparison Row */}
          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            <div className="p-4 rounded-xl bg-white border border-violet-200 space-y-1.5">
              <div className="font-bold text-violet-900">Đăng nhập Google (Miễn phí)</div>
              <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                {isUnlimited
                  ? 'Không giới hạn đề & chấm AI'
                  : '15 đề thi · 10 lượt chấm AI'}
              </div>
              <p className="text-slate-500 leading-relaxed">
                {isUnlimited
                  ? 'Lưu sẵn cấu hình Survey theo tài khoản để các lần sau vào thẳng bước Thử Micro.'
                  : 'Phù hợp luyện thi nhiều vòng và theo dõi chi tiết ngữ pháp từng bài.'}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1.5">
              <div className="font-bold text-slate-800">Không cần đăng nhập</div>
              <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                {isUnlimited ? 'Mở thử tự do ngay lập tức' : '1 đề thi · 1 lượt chấm AI'}
              </div>
              <p className="text-slate-500 leading-relaxed">
                {isUnlimited
                  ? 'Trải nghiệm trọn vẹn phòng thi, phiên âm & chấm điểm AI ngay trên thiết bị.'
                  : 'Thử ngay 1 bài trọn vẹn trên thiết bị trước khi kết nối tài khoản Google.'}
              </p>
            </div>
          </div>
        </section>

        {/* Right Column: Studio Visual + Unified Google Login & Flexible Guest Entry */}
        <section className="lg:col-span-6 flex flex-col bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="relative aspect-[16/9] w-full bg-slate-900 overflow-hidden shrink-0">
            {!heroImgFailed ? (
              <img
                src={studioHeroImg}
                alt="Không gian phòng thu luyện thi nói tiếng Anh OPIc Lab"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-violet-950 via-slate-900 to-slate-800 flex flex-col items-center justify-center p-6 text-center text-white">
                <Mic className="w-10 h-10 text-violet-300 mb-2" />
                <p className="text-sm font-semibold">Phòng thi nói OPIc Lab Studio</p>
              </div>
            )}
            <div
              className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/20 to-transparent"
              aria-hidden="true"
            />
            <div className="absolute bottom-4 left-5 right-5 text-white flex items-end justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-violet-200">
                  Giám khảo ảo Eva · Chấm điểm Gemini AI
                </p>
                <p className="text-base sm:text-lg font-bold leading-snug">
                  Sẵn sàng cho phiên thi nói 15 câu
                </p>
              </div>
            </div>
          </div>

          <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900">
                  Đăng nhập để bắt đầu luyện thi
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                  {isUnlimited ? (
                    <>
                      Kết nối tài khoản Google trong một bước để{' '}
                      <strong className="text-slate-900">lưu sẵn cấu hình Survey</strong> và luyện thi{' '}
                      <strong className="text-slate-900">không giới hạn lượt chấm AI</strong>.
                    </>
                  ) : (
                    <>
                      Kết nối tài khoản Google trong một bước để mở ngay{' '}
                      <strong className="text-slate-900">15 lượt tạo đề</strong> và{' '}
                      <strong className="text-slate-900">10 lượt chấm điểm &amp; phiên âm AI</strong> miễn phí.
                    </>
                  )}
                </p>
              </div>

              <ul className="space-y-2 text-xs sm:text-sm text-slate-700">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Phiên âm nguyên văn &amp; chấm điểm âm thanh trực tiếp 15 câu</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Bảng tổng hợp lỗi sai ngữ pháp và câu sửa gợi ý chi tiết</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Bản ghi âm giữ an toàn trên thiết bị, không mất dữ liệu khi tải lại</span>
                </li>
              </ul>

              {authError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-800"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{authError}</span>
                </div>
              )}

              {guestTrialExhausted && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-950 leading-relaxed">
                  Thiết bị này đã sử dụng hết <strong>1 lượt thi thử miễn phí</strong>. Đăng nhập Google ở nút bên dưới để tiếp tục với 15 lượt đề và 10 lượt chấm AI.
                </div>
              )}
            </div>

            <div className="space-y-3 pt-2">
              <button
                type="button"
                disabled={signingIn}
                onClick={signInWithGoogle}
                className="w-full px-5 py-3.5 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-sm font-bold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60 shadow-xs whitespace-nowrap"
              >
                <GoogleLogoIcon />
                <span>{signingIn ? 'Đang kết nối Google...' : 'Đăng nhập bằng Google'}</span>
              </button>

              {!guestTrialExhausted && (
                <button
                  type="button"
                  disabled={quotaLoading}
                  onClick={onContinueAsGuest}
                  className="w-full px-5 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  <span>
                    {isUnlimited
                      ? 'Vào thi thử ngay (không cần đăng nhập)'
                      : 'Thử ngay 1 bài miễn phí (không cần đăng nhập)'}
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-500" />
                </button>
              )}

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                <button
                  type="button"
                  onClick={onOpenHistory}
                  className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-violet-700 transition-colors whitespace-nowrap"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Xem lịch sử bài thi đã lưu trên máy</span>
                </button>
                {quota && (
                  <span className="font-mono tabular-nums text-[11px] text-slate-500">
                    {isUnlimited
                      ? 'Không giới hạn lượt thi & chấm AI'
                      : `Còn ${quota.examsCreatedRemaining}/${quota.maxExamsCreated} đề · ${quota.examsGradedRemaining}/${quota.maxExamsGraded} chấm`}
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
