/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  ChevronRight,
  FileText,
  Calendar,
  HardDrive,
  Download,
  History,
} from 'lucide-react';
import {
  ExamSession,
  isV2Report,
  isLegacyV1Report,
} from '../types/opic';
import {
  listSessionsFromIDB,
  hydrateSessionAudiosFromIDB,
} from '../utils/idbStorage';

interface SessionHistoryViewProps {
  onSelectSession: (session: ExamSession) => void;
  onStartNewExam: () => void;
}

export const SessionHistoryView: React.FC<SessionHistoryViewProps> = ({
  onSelectSession,
  onStartNewExam,
}) => {
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function loadDeviceHistory() {
      try {
        const idbSessions = await listSessionsFromIDB();
        if (mounted) {
          setSessions(idbSessions);
        }
      } catch (err) {
        console.error('Error loading IndexedDB history:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    loadDeviceHistory();
    return () => {
      mounted = false;
    };
  }, []);

  const handleOpenSession = async (sess: ExamSession) => {
    const hydrated = await hydrateSessionAudiosFromIDB(sess);
    onSelectSession(hydrated);
  };

  const handleDownloadJson = (
    e: React.MouseEvent,
    sess: ExamSession
  ) => {
    e.stopPropagation();
    const payload = {
      sessionId: sess.sessionId,
      difficulty: sess.plan?.difficulty,
      createdAt: sess.createdAt,
      storageNote: 'Bản lưu trên thiết bị (IndexedDB).',
      items: (sess.plan?.items || []).map((it) => ({
        qNumber: it.qNumber,
        questionId: it.question.id,
        topic: it.topic,
        questionText: it.question.question,
        transcript: sess.answers?.[it.qNumber]?.transcription?.text || '',
      })),
      gradingReport: sess.gradingReport || null,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `OPIC_History_${sess.sessionId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
            Lịch sử bài thi trên thiết bị
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Xem lại bản ghi âm, transcript và báo cáo kết quả đã lưu trong trình duyệt này.
          </p>
        </div>

        <button
          type="button"
          onClick={onStartNewExam}
          className="px-4 py-2 bg-violet-700 hover:bg-violet-800 text-white rounded-xl text-xs font-bold transition-colors"
        >
          Làm bài thi mới
        </button>
      </div>

      <div className="mt-4 p-3.5 rounded-xl bg-violet-50/70 border border-violet-200 flex items-start gap-2.5 text-xs text-violet-950">
        <HardDrive className="w-4 h-4 shrink-0 mt-0.5 text-violet-700" />
        <span>
          <strong>Lưu cục bộ trên thiết bị:</strong> Lịch sử chỉ đọc từ IndexedDB của trình duyệt hiện tại và có thể khôi phục sau khi tải lại trang.
        </span>
      </div>

      {loading ? (
        <div className="py-16 text-center text-xs text-slate-400">
          Đang tải lịch sử bài thi...
        </div>
      ) : sessions.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-500 space-y-3">
          <FileText className="w-8 h-8 mx-auto opacity-40" />
          <p>Chưa có bài thi nào được lưu trên thiết bị này.</p>
          <button
            type="button"
            onClick={onStartNewExam}
            className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold"
          >
            Bắt đầu bài thi đầu tiên
          </button>
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          {sessions.map((sess) => {
            const report = sess.gradingReport;
            const answeredCount = Object.keys(sess.answers || {}).length;
            const isV2 = isV2Report(report);
            const isLegacyV1 = isLegacyV1Report(report);

            return (
              <div
                key={sess.sessionId}
                onClick={() => handleOpenSession(sess)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') handleOpenSession(sess);
                }}
                className="w-full text-left p-4 rounded-xl border border-slate-200 bg-white hover:border-violet-400 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs cursor-pointer"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">
                      Bài thi Mức {sess.plan?.difficulty || 4}/6
                    </span>
                    <span className="text-xs text-slate-400">·</span>
                    <span className="text-xs text-slate-500 font-mono">
                      {answeredCount}/15 câu đã thu
                    </span>

                    {isLegacyV1 && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-semibold flex items-center gap-1">
                        <History className="w-3 h-3" />
                        Phiên bản cũ (thang 0–5)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{new Date(sess.createdAt).toLocaleString('vi-VN')}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  {isV2 ? (
                    <div className="text-right">
                      <span className="text-sm font-black font-mono text-violet-700 block">
                        {report.averageScore !== null
                          ? `${report.averageScore.toFixed(1)}/6.0`
                          : 'Chưa đủ dữ liệu'}
                      </span>
                      <span className="text-[11px] font-bold text-emerald-700">
                        {report.estimatedLevel}
                      </span>
                    </div>
                  ) : isLegacyV1 ? (
                    <div className="text-right">
                      <span className="text-sm font-black font-mono text-amber-700 block">
                        {report.overall.toFixed(1)}/5.0
                      </span>
                      <span className="text-[11px] font-bold text-slate-500">
                        Bản cũ 0–5
                      </span>
                    </div>
                  ) : (
                    <span className="text-xs text-amber-700 font-medium">Chưa chấm</span>
                  )}

                  <button
                    type="button"
                    onClick={(e) => handleDownloadJson(e, sess)}
                    title="Tải báo cáo JSON"
                    className="p-2 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>

                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
