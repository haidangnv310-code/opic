/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Download,
  AlertCircle,
  RefreshCw,
  HardDrive,
  History,
  BarChart3,
  BookOpen,
  Lightbulb,
  Play,
  CheckCircle2,
  Wrench,
} from 'lucide-react';
import {
  ExamPlan,
  AnswerRecord,
  AnyGradingReport,
  GradingReportV2,
  LegacyGradingReportV1,
  QuestionAudioEvaluation,
  isV2Report,
  isLegacyV1Report,
} from '../types/opic';
import { WaveformDisplay } from './WaveformDisplay';
import {
  getAllSessionAudios,
  getSessionFromIDB,
  saveSessionToIDB,
  getRecoveredGradingSessionId,
  saveRecoveredGradingSessionId,
  blobToBase64,
} from '../utils/idbStorage';
import {
  FailedQuestionInfo,
  GradingAnswerPayload,
  runGradingWithRecoveryAndAutoContinue,
} from '../utils/examGradingClient';
import { backgroundGrader } from '../utils/backgroundGrader';
import { useAuth } from '../contexts/AuthContext';
import { GoogleLogoIcon } from './LoginPromptModal';

interface ExamReportViewProps {
  plan: ExamPlan;
  answers: Record<number, AnswerRecord>;
  existingReport?: AnyGradingReport;
  initialPartialEvaluations?: Record<number, QuestionAudioEvaluation>;
  autoGradeOnMount?: boolean;
  onPartialProgress?: (
    partialMap: Record<number, QuestionAudioEvaluation>,
    updatedAnswers: Record<number, AnswerRecord>
  ) => void;
  onReportGenerated: (
    report: GradingReportV2,
    updatedAnswers: Record<number, AnswerRecord>
  ) => void;
  onStartNewExam: () => void;
}

function getEvalStatusLabel(status: QuestionAudioEvaluation['status']) {
  switch (status) {
    case 'graded':
      return { label: 'Đã chấm âm thanh', cls: 'bg-emerald-100 text-emerald-800' };
    case 'no_audio':
      return { label: 'Bỏ trống', cls: 'bg-slate-200 text-slate-700' };
    case 'silent':
      return { label: 'Im lặng', cls: 'bg-amber-100 text-amber-800' };
    case 'unclear':
      return { label: 'Không rõ lời', cls: 'bg-amber-100 text-amber-800' };
    case 'quota_blocked':
      return { label: 'Quá giới hạn hôm nay', cls: 'bg-rose-100 text-rose-800' };
    default:
      return { label: 'Chưa chấm được', cls: 'bg-rose-100 text-rose-800' };
  }
}

function mapEvalStatusToTranscriptionStatus(
  status: QuestionAudioEvaluation['status']
): AnswerRecord['transcription']['status'] {
  if (status === 'graded') return 'ready';
  if (status === 'silent') return 'silent';
  if (status === 'unclear') return 'unclear';
  if (status === 'no_audio') return 'no_audio';
  return 'error';
}

export const ExamReportView: React.FC<ExamReportViewProps> = ({
  plan,
  answers: initialAnswers,
  existingReport,
  initialPartialEvaluations,
  autoGradeOnMount = false,
  onPartialProgress,
  onReportGenerated,
  onStartNewExam,
}) => {
  const { getAuthHeaders, setQuotaFromServer, openLoginPrompt, signInWithGoogle, signingIn } =
    useAuth();
  const [answers, setAnswers] = useState<Record<number, AnswerRecord>>(initialAnswers);
  const [report, setReport] = useState<AnyGradingReport | null>(existingReport || null);
  const [partialEvaluations, setPartialEvaluations] = useState<
    Record<number, QuestionAudioEvaluation>
  >(initialPartialEvaluations || {});
  const [isGrading, setIsGrading] = useState<boolean>(autoGradeOnMount && !existingReport);
  const [gradingStatusMsg, setGradingStatusMsg] = useState<string>(
    'Đang chuẩn bị 15 bản ghi âm và gửi chấm tự động...'
  );
  const [gradingError, setGradingError] = useState<string>('');
  const [gradingErrorMeta, setGradingErrorMeta] = useState<{
    httpStatus?: number;
    errorCode?: string;
    completedCount?: number;
    remainingCount?: number;
    stopAutoRetry?: boolean;
    blockManualRetry?: boolean;
    failedQuestions?: FailedQuestionInfo[];
  } | null>(null);

  const isGradingLockRef = useRef(false);
  const autoTriggeredForSessionRef = useRef<string | null>(null);

  useEffect(() => {
    setAnswers(initialAnswers);
  }, [initialAnswers]);

  useEffect(() => {
    setPartialEvaluations(initialPartialEvaluations || {});
  }, [initialPartialEvaluations, plan.id]);

  useEffect(() => {
    if (existingReport) {
      setReport(existingReport);
      setIsGrading(false);
    } else {
      setReport(null);
    }
  }, [existingReport, plan.id]);

  // Hydrate audio blobs & any saved partial evaluations from IndexedDB for playback and retry safety
  useEffect(() => {
    let mounted = true;
    Promise.all([getAllSessionAudios(plan.id), getSessionFromIDB(plan.id)]).then(
      ([blobMap, stored]) => {
        if (!mounted) return;
        if (stored?.partialEvaluations && Object.keys(stored.partialEvaluations).length > 0) {
          setPartialEvaluations((prev) => ({
            ...stored.partialEvaluations,
            ...prev,
          }));
        }
        setAnswers((prev) => {
          const next = { ...prev };
          for (const [qStr, blob] of Object.entries(blobMap)) {
            const qNum = Number(qStr);
            if (next[qNum] && !next[qNum].audioBlob) {
              next[qNum] = {
                ...next[qNum],
                audioBlob: blob,
                byteSize: next[qNum].byteSize || blob.size,
              };
            }
          }
          return next;
        });
      }
    );
    return () => {
      mounted = false;
    };
  }, [plan.id]);

  // Reflect any live per-question background grading completions in real time
  useEffect(() => {
    if (report) return;
    const syncFromBg = () => {
      const bgMap = backgroundGrader.getCompletedEvaluations(plan.id);
      if (Object.keys(bgMap).length > 0) {
        setPartialEvaluations((prev) => ({
          ...prev,
          ...bgMap,
        }));
      }
    };
    syncFromBg();
    const unsubscribe = backgroundGrader.subscribe((status) => {
      if (status.localExamId !== plan.id) return;
      syncFromBg();
    });
    return unsubscribe;
  }, [plan.id, report]);

  const mapFriendlyErrorMessage = (
    status: number,
    errorCode?: string,
    serverMsg?: string
  ): string => {
    if (errorCode === 'LOGIN_REQUIRED_TRIAL_USED') {
      return (
        serverMsg ||
        'Thiết bị đã dùng hết 1 lượt chấm bài miễn phí. Vui lòng đăng nhập bằng Google để mở 10 lượt chấm bài và 15 lượt thi miễn phí.'
      );
    }
    if (errorCode === 'ACCOUNT_GRADING_QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Tài khoản Google của bạn đã sử dụng hết 10 lượt chấm bài miễn phí. Toàn bộ bản ghi âm vẫn được giữ nguyên trên thiết bị.'
      );
    }
    if (errorCode === 'ACCOUNT_EXAM_QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Tài khoản Google của bạn đã sử dụng hết 15 lượt thi thử miễn phí.'
      );
    }
    if (errorCode === 'MISSING_API_KEY' || errorCode === 'AI_API_KEY_INVALID') {
      return 'Chưa thể chấm lúc này do thiếu hoặc lỗi cấu hình khóa AI trên máy chủ. Bản ghi của bạn đã được giữ lại.';
    }
    if (errorCode === 'APP_EXAM_QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Đã đạt giới hạn 3 bài thi mới chấm AI trong ngày hôm nay trên hệ thống. Bản ghi của bạn đã được giữ lại trên thiết bị.'
      );
    }
    if (errorCode === 'APP_AUDIO_QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Đã đạt giới hạn 45 lượt gửi âm thanh chấm AI trong ngày hôm nay trên hệ thống. Bản ghi của bạn đã được giữ lại trên thiết bị.'
      );
    }
    if (errorCode === 'AI_QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Dịch vụ Gemini tạm vượt giới hạn lượt gọi (429). Đã dừng chấm để bảo toàn hạn mức, bản ghi của bạn đã được giữ lại.'
      );
    }
    if (status === 429 || errorCode === 'QUOTA_EXHAUSTED') {
      return (
        serverMsg ||
        'Đã hết lượt chấm AI hôm nay hoặc vượt giới hạn tốc độ. Bản ghi của bạn đã được giữ lại.'
      );
    }
    if (status === 409 || errorCode === 'AI_BUSY_LOCK') {
      return 'Hệ thống đang bận chấm một bài thi khác. Bạn có thể bấm Thử chấm lại sau vài giây.';
    }
    if (errorCode === 'QUESTION_NOT_FOUND_IN_BANK') {
      return (
        serverMsg ||
        'Không thể khôi phục bài thi vì một số câu hỏi cũ không còn trong ngân hàng chuẩn trên máy chủ. Dữ liệu bản thu vẫn được giữ nguyên.'
      );
    }
    if (status === 401 || errorCode === 'AUTH_CAPABILITY_INVALID' || status === 404 || errorCode === 'SESSION_NOT_FOUND') {
      return 'Phiên xác thực bài thi trên máy chủ chưa thể khôi phục lúc này. Bản ghi vẫn được lưu an toàn trên thiết bị.';
    }
    if (errorCode === 'PARTIAL_TIMEOUT' || errorCode === 'PARTIAL_NO_PROGRESS' || errorCode === 'AUTO_CONTINUE_BUDGET_REACHED' || status === 504 || errorCode === 'AI_TIMEOUT') {
      return (
        serverMsg ||
        'Quá trình chấm mất nhiều thời gian hơn dự kiến. Kết quả các câu đã xong được giữ lại, hãy bấm Thử chấm lại phần còn thiếu.'
      );
    }
    if (errorCode === 'QUOTA_STATE_CORRUPTED') {
      return 'Bộ đếm hạn mức trên máy chủ bị lỗi dữ liệu nên tạm khóa chấm AI (fail-closed). Bản ghi của bạn vẫn được giữ trên thiết bị.';
    }
    if (errorCode === 'DURABLE_STORAGE_REQUIRED') {
      return 'Dịch vụ chấm điểm đang khóa trên môi trường công khai do thiếu cấu hình lưu trữ bền vững ở máy chủ. Bản ghi đã được giữ lại.';
    }
    if (errorCode === 'AI_UPSTREAM_BUSY' || errorCode === 'AI_INVALID_RESPONSE' || errorCode === 'AI_MODEL_NOT_SUPPORTED') {
      return (
        serverMsg ||
        'Dịch vụ chấm AI tạm thời gặp lỗi phản hồi hoặc quá tải. Các câu đã xong được giữ lại, bạn có thể bấm Thử chấm lại.'
      );
    }
    return serverMsg || 'Dịch vụ chấm tạm thời gặp sự cố kết nối. Bản ghi của bạn đã được giữ lại.';
  };

  const submitAllRecordingsForGrading = async () => {
    if (isGradingLockRef.current) return;
    isGradingLockRef.current = true;
    setIsGrading(true);
    setGradingError('');
    setGradingErrorMeta(null);

    try {
      // Wait cleanly for any in-flight per-question background task before final submission (with live status updates)
      const bgStatus = backgroundGrader.getStatus(plan.id);
      if (bgStatus.inFlightQNumber !== null || bgStatus.queuedQNumbers.length > 0) {
        setGradingStatusMsg(
          bgStatus.inFlightQNumber !== null
            ? `Đang chấm ngầm câu Q${bgStatus.inFlightQNumber} (${bgStatus.completedQNumbers.length}/15 câu đã hoàn tất)...`
            : `Đang chờ hoàn tất ${bgStatus.queuedQNumbers.length} câu đang xử lý nền...`
        );
        const unsubWait = backgroundGrader.subscribe((st) => {
          if (st.localExamId !== plan.id) return;
          const bgCompleted = backgroundGrader.getCompletedEvaluations(plan.id);
          if (Object.keys(bgCompleted).length > 0) {
            setPartialEvaluations((prev) => ({ ...prev, ...bgCompleted }));
          }
          if (st.inFlightQNumber !== null) {
            setGradingStatusMsg(
              `Đang chấm ngầm câu Q${st.inFlightQNumber} (${st.completedQNumbers.length}/15 câu đã hoàn tất)...`
            );
          } else if (st.queuedQNumbers.length > 0) {
            setGradingStatusMsg(
              `Đã chấm ngầm ${st.completedQNumbers.length}/15 câu, đang xếp hàng câu còn lại...`
            );
          }
        });
        try {
          await backgroundGrader.waitForIdle(plan.id);
        } finally {
          unsubWait();
        }
      }

      setGradingStatusMsg('Đang đồng bộ tiến độ đã xử lý và lấy bản ghi âm từ thiết bị...');

      const [idbBlobs, storedSession, mappedId] = await Promise.all([
        getAllSessionAudios(plan.id),
        getSessionFromIDB(plan.id),
        getRecoveredGradingSessionId(plan.id),
      ]);

      // Best-effort read of server partial evaluations (never blocks or fails grading if 404/401)
      let serverPartialMap: Record<number, QuestionAudioEvaluation> = {};
      try {
        const targetCheckId = mappedId || plan.id;
        const authHeaders = await getAuthHeaders(false);
        const sessRes = await fetch(`/api/exam/session/${encodeURIComponent(targetCheckId)}`, {
          credentials: 'same-origin',
          headers: authHeaders,
        });
        if (sessRes.ok) {
          const serverSess = await sessRes.json().catch(() => null);
          if (serverSess?.partialEvaluations && typeof serverSess.partialEvaluations === 'object') {
            serverPartialMap = serverSess.partialEvaluations;
          }
        }
      } catch {}

      const baseAnswers: Record<number, AnswerRecord> = {
        ...(storedSession?.answers || {}),
        ...answers,
      };
      const basePartialMap: Record<number, QuestionAudioEvaluation> = {
        ...serverPartialMap,
        ...(storedSession?.partialEvaluations || {}),
        ...backgroundGrader.getCompletedEvaluations(plan.id),
        ...partialEvaluations,
      };

      setPartialEvaluations(basePartialMap);

      const isAlreadyEvaluated = (
        ev: QuestionAudioEvaluation | undefined,
        expectedQuestionId: string,
        ans?: AnswerRecord
      ): ev is QuestionAudioEvaluation => {
        if (!ev || ev.questionId !== expectedQuestionId) return false;
        const statusOk =
          ev.status === 'graded' ||
          ((ev.status === 'silent' || ev.status === 'unclear') && Boolean(ev.modelUsed));
        if (!statusOk) return false;
        if (ans?.audioContentHash && ev.audioHash && ans.audioContentHash !== ev.audioHash) {
          return false;
        }
        return true;
      };

      const buildPayloadAnswers = async (
        allowLightweightRef: boolean
      ): Promise<GradingAnswerPayload[]> => {
        const built: GradingAnswerPayload[] = [];
        for (const item of plan.items) {
          const ans = baseAnswers[item.qNumber];
          const blob = ans?.audioBlob || idbBlobs[item.qNumber];
          const effectiveDurationMs =
            ans?.durationMs && ans.durationMs >= 400
              ? ans.durationMs
              : blob && blob.size >= 400
              ? 5000
              : 0;

          if (
            ans?.transcription?.status === 'no_audio' ||
            !blob ||
            effectiveDurationMs < 400
          ) {
            built.push({
              qNumber: item.qNumber,
              questionId: item.question.id,
              recordingId: ans?.recordingId || `noaudio_q${item.qNumber}`,
              audioBase64: '',
              mimeType: '',
              durationMs: 0,
              byteSize: 0,
              isLikelySilent: true,
              waveformPeaks: [],
            });
            continue;
          }

          const existingEval = basePartialMap[item.qNumber];
          if (allowLightweightRef && isAlreadyEvaluated(existingEval, item.question.id, ans)) {
            built.push({
              qNumber: item.qNumber,
              questionId: item.question.id,
              recordingId: ans?.recordingId || `rec_q${item.qNumber}`,
              audioBase64: '',
              mimeType: ans?.audioMimeType || blob.type || 'audio/webm',
              durationMs: effectiveDurationMs,
              byteSize: ans?.byteSize || blob.size,
              isLikelySilent: Boolean(ans?.isLikelySilent),
              waveformPeaks: ans?.waveformPeaks || [],
              audioContentHash: ans?.audioContentHash || existingEval.audioHash,
              alreadyEvaluated: true,
            });
            continue;
          }

          const audioBase64 = await blobToBase64(blob);
          built.push({
            qNumber: item.qNumber,
            questionId: item.question.id,
            recordingId: ans?.recordingId || `rec_q${item.qNumber}`,
            audioBase64,
            mimeType: ans?.audioMimeType || blob.type || 'audio/webm',
            durationMs: effectiveDurationMs,
            byteSize: ans?.byteSize || blob.size,
            isLikelySilent: Boolean(ans?.isLikelySilent),
            waveformPeaks: ans?.waveformPeaks || [],
            ...(ans?.audioContentHash ? { audioContentHash: ans.audioContentHash } : {}),
          });
        }
        return built;
      };

      const payloadAnswers = await buildPayloadAnswers(true);

      const initialAudioProgressCount = Object.values(basePartialMap).filter(
        (e) => e.status === 'graded' || e.status === 'silent' || e.status === 'unclear'
      ).length;

      let liveAnswers = { ...baseAnswers };
      let livePartialMap = { ...basePartialMap };

      const timerMode = plan.surveyProfile?.timerSeconds;
      const fallbackCap =
        timerMode === 60 ? '60s' : timerMode === 90 ? '90s' : 'slot_60_90_120';

      const flowResult = await runGradingWithRecoveryAndAutoContinue({
        plan,
        payloadAnswers,
        rebuildFullPayloadAnswers: () => buildPayloadAnswers(false),
        practiceCapPreference: storedSession?.practiceCapPreference || fallbackCap,
        initialAudioProgressCount,
        perRequestTimeoutMs: 0,
        maxTotalMs: Number.POSITIVE_INFINITY,
        maxRounds: 40,
        waitUntilDoneOnTransientErrors: true,
        getExtraHeaders: (forceRefresh) => getAuthHeaders(forceRefresh),
        onQuotaUpdated: (q) => setQuotaFromServer(q),
        getMappedGradingSessionId: (localId) => getRecoveredGradingSessionId(localId),
        saveMappedGradingSessionId: (localId, gId) => saveRecoveredGradingSessionId(localId, gId),
        onProgress: async (ev) => {
          setGradingStatusMsg(ev.statusMsg);
          if (ev.completedItems && ev.completedItems.length > 0) {
            const nextAnswers = { ...liveAnswers };
            const nextPartial = { ...livePartialMap };
            for (const qr of ev.completedItems) {
              if (
                qr.status === 'graded' ||
                qr.status === 'silent' ||
                qr.status === 'unclear' ||
                qr.status === 'no_audio'
              ) {
                nextPartial[qr.qNumber] = qr;
              }
              const cur = nextAnswers[qr.qNumber];
              if (cur) {
                nextAnswers[qr.qNumber] = {
                  ...cur,
                  questionId: qr.questionId,
                  transcription: {
                    status: mapEvalStatusToTranscriptionStatus(qr.status),
                    text: qr.transcript,
                    model: qr.modelUsed,
                    error: qr.status === 'error' ? qr.statusReason : undefined,
                    updatedAt: qr.evaluatedAt,
                  },
                };
              }
            }
            liveAnswers = nextAnswers;
            livePartialMap = nextPartial;
            setAnswers(nextAnswers);
            setPartialEvaluations(nextPartial);
            if (onPartialProgress) {
              onPartialProgress(nextPartial, nextAnswers);
            } else if (storedSession) {
              await saveSessionToIDB({
                ...storedSession,
                answers: nextAnswers,
                partialEvaluations: nextPartial,
                updatedAt: new Date().toISOString(),
              });
            }
          }
        },
      });

      if (flowResult.ok === false) {
        if (flowResult.quota) {
          setQuotaFromServer(flowResult.quota);
        }
        const mergedCompletedCount = Math.max(
          typeof flowResult.partialProgress?.completedCount === 'number'
            ? flowResult.partialProgress.completedCount
            : 0,
          Object.keys(livePartialMap).length
        );
        setGradingErrorMeta({
          httpStatus: flowResult.httpStatus,
          errorCode: flowResult.errorCode,
          completedCount: mergedCompletedCount > 0 ? mergedCompletedCount : undefined,
          remainingCount: flowResult.partialProgress?.remainingCount,
          stopAutoRetry: flowResult.stopAutoRetry,
          blockManualRetry: flowResult.blockManualRetry,
          failedQuestions: flowResult.failedQuestions,
        });
        const friendlyErr = mapFriendlyErrorMessage(
          flowResult.httpStatus,
          flowResult.errorCode,
          flowResult.error
        );
        setGradingError(friendlyErr);
        if (flowResult.errorCode === 'LOGIN_REQUIRED_TRIAL_USED') {
          openLoginPrompt(friendlyErr);
        }
        return;
      }

      if (flowResult.quota) {
        setQuotaFromServer(flowResult.quota);
      }

      const newReport: GradingReportV2 = flowResult.report;
      setReport(newReport);

      const updatedAnswers = { ...liveAnswers };
      const finalPartial: Record<number, QuestionAudioEvaluation> = {};
      for (const qr of newReport.questionResults) {
        finalPartial[qr.qNumber] = qr;
        const cur = updatedAnswers[qr.qNumber];
        if (cur) {
          updatedAnswers[qr.qNumber] = {
            ...cur,
            questionId: qr.questionId,
            transcription: {
              status: mapEvalStatusToTranscriptionStatus(qr.status),
              text: qr.transcript,
              model: qr.modelUsed,
              error: qr.status === 'error' ? qr.statusReason : undefined,
              updatedAt: qr.evaluatedAt,
            },
          };
        }
      }
      setPartialEvaluations(finalPartial);
      setAnswers(updatedAnswers);
      onReportGenerated(newReport, updatedAnswers);
    } catch (err: any) {
      console.error('[AutoGrade Error]', err);
      setGradingErrorMeta({
        httpStatus: 0,
        errorCode: 'UNEXPECTED_CLIENT_ERROR',
      });
      setGradingError(
        'Không thể kết nối máy chủ để chấm điểm lúc này. Toàn bộ bản ghi âm vẫn được giữ an toàn trên thiết bị.'
      );
    } finally {
      isGradingLockRef.current = false;
      setIsGrading(false);
    }
  };

  // Automatically trigger grading ONCE upon entering from Q15 completion
  useEffect(() => {
    if (
      autoGradeOnMount &&
      !existingReport &&
      autoTriggeredForSessionRef.current !== plan.id
    ) {
      autoTriggeredForSessionRef.current = plan.id;
      submitAllRecordingsForGrading();
    }
  }, [autoGradeOnMount, existingReport, plan.id]);

  const handleDownloadJson = () => {
    const exportData = {
      exportedAt: new Date().toISOString(),
      storageNote: 'Báo cáo xuất từ dữ liệu lưu cục bộ trên thiết bị.',
      examSession: {
        id: plan.id,
        difficulty: plan.difficulty,
        createdAt: plan.createdAt,
        items: plan.items.map((it) => ({
          qNumber: it.qNumber,
          questionId: it.question.id,
          topic: it.topic,
          questionText: it.question.question,
          durationMs: answers[it.qNumber]?.durationMs || 0,
          transcript: answers[it.qNumber]?.transcription?.text || '',
        })),
      },
      report,
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `OPIC_Report_${plan.id}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const v2Report = isV2Report(report) ? report : null;
  const legacyV1Report = isLegacyV1Report(report) ? report : null;
  const partialCompletedCount = Object.values(partialEvaluations).filter(
    (e) => e.status === 'graded' || e.status === 'silent' || e.status === 'unclear'
  ).length;

  // Detect old reports marked 'silent' without Gemini modelUsed while valid local audio blobs exist
  const staleSilentWithAudioCount = v2Report
    ? v2Report.questionResults.filter((qr) => {
        if (qr.status !== 'silent' || Boolean(qr.modelUsed)) return false;
        const ans = answers[qr.qNumber];
        const hasAudioBlob = Boolean(ans?.audioBlob && ans.audioBlob.size >= 400);
        const hasAudioMeta = Boolean(ans && (ans.byteSize ?? 0) >= 400 && ans.durationMs >= 400);
        return hasAudioBlob || hasAudioMeta;
      }).length
    : 0;

  const erroredQuestionsInReport = v2Report
    ? v2Report.questionResults.filter((qr) => qr.status === 'error')
    : [];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            Báo cáo kết quả thi nói OPIc
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Độ khó đã chọn: Mức {plan.difficulty || 4}/6 · 15 câu hỏi · Dữ liệu lưu trên thiết bị
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {report && (
            <button
              type="button"
              onClick={handleDownloadJson}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Tải báo cáo JSON</span>
            </button>
          )}
          <button
            type="button"
            onClick={onStartNewExam}
            className="px-4 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-xl transition-colors"
          >
            Thi đề mới
          </button>
        </div>
      </div>

      {/* Automatic Grading In-Progress State */}
      {isGrading && (
        <div className="bg-white rounded-2xl border border-violet-200 p-8 sm:p-10 text-center space-y-3 shadow-xs">
          <RefreshCw className="w-9 h-9 text-violet-700 animate-spin mx-auto" />
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Đang tự động chấm bài nói 15 câu (chờ cho đến khi hoàn tất)...
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-md mx-auto">
            {gradingStatusMsg}
          </p>
          {partialCompletedCount > 0 && (
            <p className="text-xs font-semibold text-emerald-700">
              Đã hoàn tất {partialCompletedCount}/15 câu có dữ liệu và đang tự động chấm phần còn lại...
            </p>
          )}
        </div>
      )}

      {/* Action CTA for old/ungraded exam opened from history */}
      {!isGrading && !report && !gradingError && (
        <div className="bg-violet-50/80 rounded-2xl border border-violet-200 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-bold text-violet-950">
              Bài thi này đã lưu bản ghi trên thiết bị nhưng chưa chấm AI
            </h2>
            <p className="text-xs sm:text-sm text-violet-900">
              Bạn có thể gửi trực tiếp 15 bản ghi đã lưu để chấm điểm mà không cần thi lại.
            </p>
          </div>
          <button
            type="button"
            onClick={submitAllRecordingsForGrading}
            className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2 shrink-0"
          >
            <Play className="w-4 h-4 fill-white" />
            <span>Chấm bài này với AI</span>
          </button>
        </div>
      )}

      {/* Friendly Grading Deferred / Error Banner + Preserved Recordings */}
      {!isGrading && gradingError && (
        <div className="bg-amber-50 rounded-2xl border border-amber-200 p-5 sm:p-6 space-y-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h2 className="text-sm sm:text-base font-bold text-amber-950">
                {gradingError}
              </h2>
              <p className="text-xs sm:text-sm text-amber-900 leading-relaxed">
                Toàn bộ bản ghi âm của 15 câu hỏi đã được giữ nguyên trên thiết bị.{' '}
                {gradingErrorMeta?.blockManualRetry
                  ? 'Hệ thống đã dừng chấm để bảo vệ dữ liệu và hạn mức.'
                  : 'Bạn có thể nghe lại hoặc bấm thử chấm lại (chỉ chấm tiếp các câu chưa xong).'}
              </p>
              {gradingErrorMeta && typeof gradingErrorMeta.completedCount === 'number' && (
                <p className="text-xs font-medium text-amber-900">
                  Đã lưu kết quả tạm thời {gradingErrorMeta.completedCount}/15 câu.
                </p>
              )}
              {gradingErrorMeta?.failedQuestions && gradingErrorMeta.failedQuestions.length > 0 && (
                <ul className="text-xs text-amber-950 space-y-1 pt-1 list-disc pl-4">
                  {gradingErrorMeta.failedQuestions.slice(0, 5).map((fq) => (
                    <li key={`${fq.qNumber}_${fq.questionId}`}>
                      <strong>Q{fq.qNumber}:</strong> {fq.statusReason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="pl-8 flex flex-wrap gap-2.5">
            {gradingErrorMeta?.errorCode === 'LOGIN_REQUIRED_TRIAL_USED' && (
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  const ok = await signInWithGoogle();
                  if (ok) {
                    setGradingError('');
                    setGradingErrorMeta(null);
                    void submitAllRecordingsForGrading();
                  }
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-2 disabled:opacity-60"
              >
                <GoogleLogoIcon />
                <span>
                  {signingIn
                    ? 'Đang đăng nhập...'
                    : 'Đăng nhập Google & Chấm bài ngay (Mở 10 lượt chấm miễn phí)'}
                </span>
              </button>
            )}

            {!gradingErrorMeta?.blockManualRetry && (
              <button
                type="button"
                onClick={submitAllRecordingsForGrading}
                className="px-4 py-2 bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>
                  {gradingErrorMeta?.completedCount || partialCompletedCount > 0
                    ? 'Thử chấm lại phần còn thiếu'
                    : 'Thử chấm lại'}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Existing V2 Report Containing System Errors -> Allow Retry Without Re-taking */}
      {!isGrading && v2Report && erroredQuestionsInReport.length > 0 && (
        <div className="bg-amber-50 rounded-2xl border border-amber-200 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-bold text-amber-950">
              Có {erroredQuestionsInReport.length} câu gặp lỗi hệ thống khi chấm trước đó
            </h2>
            <p className="text-xs sm:text-sm text-amber-900 leading-relaxed">
              {erroredQuestionsInReport[0]?.statusReason ||
                'Bạn có thể bấm chấm lại các câu bị lỗi từ bản ghi đã lưu mà không cần thi lại.'}
            </p>
          </div>
          <button
            type="button"
            onClick={submitAllRecordingsForGrading}
            className="px-5 py-2.5 bg-violet-700 hover:bg-violet-800 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2 shrink-0"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Thử chấm lại câu bị lỗi</span>
          </button>
        </div>
      )}

      {/* Stale Client-Flag Silent Report Re-grade Banner */}
      {!isGrading && v2Report && staleSilentWithAudioCount > 0 && (
        <div className="bg-amber-50 rounded-2xl border border-amber-200 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-bold text-amber-950">
              Phát hiện {staleSilentWithAudioCount} câu có âm thanh đã lưu nhưng chưa được AI nghe trực tiếp
            </h2>
            <p className="text-xs sm:text-sm text-amber-900 leading-relaxed">
              Báo cáo cũ từng đánh dấu im lặng trước khi gửi tới AI. Bạn có thể chấm lại ngay từ các bản ghi âm đang giữ trên thiết bị mà không cần thi lại.
            </p>
          </div>
          <button
            type="button"
            onClick={submitAllRecordingsForGrading}
            className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2 shrink-0"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Chấm lại âm thanh thật với AI</span>
          </button>
        </div>
      )}

      {/* V2 Graded Report (Scale 1-6) */}
      {v2Report && (
        <div className="space-y-7">
          {/* Score Overview Card */}
          <div className="bg-gradient-to-br from-violet-900 via-violet-800 to-slate-900 text-white rounded-2xl p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-5 border-b border-white/15">
              <div>
                <span className="text-xs uppercase tracking-wider text-violet-200 font-semibold block mb-1">
                  KẾT QUẢ CHẤM ÂM THANH TRỰC TIẾP · THANG 1–6
                </span>
                <div className="flex flex-wrap items-baseline gap-2.5">
                  {v2Report.averageScore !== null ? (
                    <>
                      <span className="text-4xl sm:text-5xl font-black tracking-tight font-mono">
                        {v2Report.averageScore.toFixed(1)}
                      </span>
                      <span className="text-lg text-violet-200">/ 6.0</span>
                      <span className="text-base sm:text-lg font-bold text-emerald-300 ml-1">
                        — {v2Report.estimatedLevel} (Tham khảo)
                      </span>
                    </>
                  ) : (
                    <span className="text-2xl sm:text-3xl font-extrabold text-amber-200">
                      Chưa đủ dữ liệu đánh giá
                    </span>
                  )}
                </div>
                <p className="text-xs text-violet-200 mt-2">
                  Số câu đã chấm có dữ liệu: <strong>{v2Report.gradedCount}/15</strong> · Chưa đủ dữ liệu:{' '}
                  <strong>{v2Report.ungradedCount}</strong>
                </p>
              </div>

              <div className="text-xs text-violet-100 bg-white/10 p-3.5 rounded-xl border border-white/15 max-w-sm leading-relaxed">
                {v2Report.disclaimer}
              </div>
            </div>

            <p className="text-sm text-white/95 leading-relaxed">{v2Report.summaryFeedbackVi}</p>

            {/* Suggestions Strictly Grounded in This Exam */}
            <div className="bg-white/10 rounded-xl p-4 sm:p-5 border border-white/10 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-emerald-300">
                <Lightbulb className="w-4 h-4" />
                <span>Gợi ý cải thiện từ chính bài vừa thi</span>
              </div>
              <ul className="space-y-1.5 text-xs sm:text-sm text-white/90 list-disc pl-5">
                {(v2Report.improvementSuggestionsVi && v2Report.improvementSuggestionsVi.length > 0
                  ? v2Report.improvementSuggestionsVi
                  : [v2Report.mainWeaknessVi, v2Report.nextPracticeVi]
                ).map((tip, i) => (
                  <li key={i} className="leading-relaxed">
                    {tip}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Score Charts (Strict 1-6) */}
          <div className="grid lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-violet-700" />
                  <span>Điểm từng câu Q1–Q15 (Thang 1–6)</span>
                </h2>
                <span className="text-xs text-slate-400 font-mono">— = Chưa đủ dữ liệu</span>
              </div>

              <div>
                <div className="h-44 flex items-end gap-1.5 sm:gap-2 border-b border-slate-200 pb-2 px-1">
                  {v2Report.questionResults.map((qr) => {
                    const hasScore = qr.score !== null;
                    const heightPct = hasScore ? Math.round(((qr.score as number) / 6) * 100) : 14;
                    return (
                      <div
                        key={qr.questionId}
                        className="flex-1 flex flex-col items-center justify-end h-full gap-1"
                        title={`Q${qr.qNumber}: ${hasScore ? `${qr.score}/6` : 'Chưa đủ dữ liệu'}`}
                      >
                        <span className="text-[11px] font-mono font-bold text-slate-700">
                          {hasScore ? qr.score : '—'}
                        </span>
                        <div
                          style={{ height: `${heightPct}%` }}
                          className={`w-full rounded-t-md ${
                            hasScore
                              ? (qr.score as number) >= 5
                                ? 'bg-emerald-600'
                                : (qr.score as number) >= 3
                                ? 'bg-violet-600'
                                : 'bg-amber-500'
                              : 'bg-slate-200 border border-dashed border-slate-400'
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5 sm:gap-2 pt-1.5 px-1">
                  {v2Report.questionResults.map((qr) => (
                    <span
                      key={qr.questionId}
                      className="flex-1 text-center text-[10px] font-mono text-slate-500"
                    >
                      {qr.qNumber}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4">
              <h2 className="text-sm font-bold text-slate-900">
                Trung bình 5 tiêu chí (Thang 1–6)
              </h2>
              <div className="space-y-3 text-xs">
                {[
                  { label: 'Nội dung (Content)', val: v2Report.dimensionAverages.content },
                  { label: 'Ngữ pháp (Grammar)', val: v2Report.dimensionAverages.grammar },
                  { label: 'Từ vựng (Vocabulary)', val: v2Report.dimensionAverages.vocabulary },
                  { label: 'Độ trôi chảy (Fluency)*', val: v2Report.dimensionAverages.fluency },
                  { label: 'Phát âm (Pronunciation)*', val: v2Report.dimensionAverages.pronunciation },
                ].map((d) => {
                  const pct = d.val !== null ? (d.val / 6) * 100 : 0;
                  return (
                    <div key={d.label} className="space-y-1">
                      <div className="flex justify-between font-medium">
                        <span className="text-slate-700">{d.label}</span>
                        <span className="font-mono font-bold text-violet-700">
                          {d.val !== null ? `${d.val.toFixed(1)} / 6.0` : '—'}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                <p className="text-[11px] text-slate-500 pt-1 leading-relaxed">
                  *Độ trôi chảy & phát âm phụ thuộc chất lượng micro thiết bị, chỉ mang tính tham khảo.
                </p>
              </div>
            </div>
          </div>

          {/* Overall Grammar Errors & How to Fix Summary */}
          <GrammarSummarySection report={v2Report} />

          {/* 15 Question-by-Question Detailed Evaluation */}
          <div className="space-y-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-violet-700" />
              <span>Chi tiết 15 câu hỏi, transcript nguyên văn & sửa ngữ pháp</span>
            </h2>

            {v2Report.questionResults.map((qr) => (
              <QuestionResultCard
                key={qr.questionId}
                qr={qr}
                ans={answers[qr.qNumber]}
              />
            ))}
          </div>
        </div>
      )}

      {/* Legacy V1 Report (Explicit 0-5 Version Label) */}
      {legacyV1Report && <LegacyV1ReportView report={legacyV1Report} />}

      {/* Preserved Recordings + Partial Per-Question Results when full report is not yet complete */}
      {!report && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 text-sm font-bold text-slate-900">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-violet-700" />
              <span>
                Bản ghi âm đã lưu trên thiết bị (15 câu)
                {partialCompletedCount > 0
                  ? ` · Đã giữ ${partialCompletedCount} câu đã chấm`
                  : ''}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {plan.items.map((item) => {
              const ans = answers[item.qNumber];
              const partialEv = partialEvaluations[item.qNumber];
              if (
                partialEv &&
                (partialEv.status === 'graded' ||
                  partialEv.status === 'silent' ||
                  partialEv.status === 'unclear' ||
                  partialEv.status === 'no_audio')
              ) {
                return (
                  <QuestionResultCard
                    key={item.question.id}
                    qr={partialEv}
                    ans={ans}
                  />
                );
              }

              return (
                <div
                  key={item.question.id}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs sm:text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold text-xs">
                        Q{item.qNumber}
                      </span>
                      <span className="font-bold text-slate-900">{item.topic}</span>
                    </div>
                    <span className="text-xs font-mono text-slate-500">
                      {ans && ans.durationMs >= 400
                        ? `${(ans.durationMs / 1000).toFixed(1)}s · Chờ chấm (chưa có điểm)`
                        : 'Chưa có âm thanh'}
                    </span>
                  </div>
                  <p className="text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                    {item.question.question}
                  </p>
                  {ans?.audioBlob && (
                    <WaveformDisplay
                      peaks={ans.waveformPeaks}
                      audioBlob={ans.audioBlob}
                      durationMs={ans.durationMs}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

const GrammarSummarySection: React.FC<{ report: GradingReportV2 }> = ({ report }) => {
  const gradedQuestions = report.questionResults.filter((qr) => qr.status === 'graded');
  const questionsWithErrors = report.questionResults.filter(
    (qr) => Array.isArray(qr.grammarCorrections) && qr.grammarCorrections.length > 0
  );
  const allCorrectionRows = questionsWithErrors.flatMap((qr) =>
    qr.grammarCorrections.map((gc, idx) => ({
      key: `${qr.questionId}_${idx}`,
      qNumber: qr.qNumber,
      topic: qr.topic,
      original: gc.original,
      corrected: gc.corrected,
      explanationVi: gc.explanationVi,
    }))
  );

  const questionsWithFeedback = gradedQuestions.filter(
    (qr) => qr.criteriaFeedback?.grammar && qr.criteriaFeedback.grammar.trim().length > 0
  );

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Wrench className="w-5 h-5 text-violet-700" />
            <span>Nhận xét về ngữ pháp: Sai những câu nào & Cách sửa chi tiết</span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            {gradedQuestions.length === 0 ? (
              'Chưa có câu trả lời nào được chấm để phân tích ngữ pháp.'
            ) : questionsWithErrors.length > 0 ? (
              <>
                Phát hiện <strong>{allCorrectionRows.length} lỗi ngữ pháp cần sửa</strong> tại các câu:{' '}
                <strong className="text-rose-700">
                  {questionsWithErrors.map((q) => `Q${q.qNumber}`).join(', ')}
                </strong>
                .
              </>
            ) : (
              'Chưa phát hiện lỗi sai ngữ pháp cụ thể nào cần chỉnh sửa trong các câu đã chấm.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 bg-violet-50 border border-violet-200 px-3.5 py-2 rounded-xl">
          <span className="text-xs font-semibold text-violet-900">Điểm Ngữ pháp TB:</span>
          <span className="font-mono text-sm font-extrabold text-violet-800">
            {report.dimensionAverages.grammar !== null
              ? `${report.dimensionAverages.grammar.toFixed(1)} / 6.0`
              : '—'}
          </span>
        </div>
      </div>

      {allCorrectionRows.length > 0 ? (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead className="bg-slate-50 text-slate-700 text-xs">
              <tr>
                <th className="py-2.5 px-3 whitespace-nowrap">Câu hỏi</th>
                <th className="py-2.5 px-3">Câu bạn nói sai</th>
                <th className="py-2.5 px-3">Sửa lại đúng</th>
                <th className="py-2.5 px-3">Giải thích cách sửa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {allCorrectionRows.map((row) => (
                <tr key={row.key} className="align-top">
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-violet-100 text-violet-800 font-bold text-xs font-mono">
                      Q{row.qNumber}
                    </span>
                    <div className="text-[11px] text-slate-500 mt-1 max-w-[130px] truncate" title={row.topic}>
                      {row.topic}
                    </div>
                  </td>
                  <td className="py-3 px-3 font-mono text-xs text-rose-700 leading-relaxed">
                    &ldquo;{row.original}&rdquo;
                  </td>
                  <td className="py-3 px-3 font-semibold text-xs text-emerald-700 leading-relaxed">
                    &ldquo;{row.corrected}&rdquo;
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-700 leading-relaxed">
                    {row.explanationVi}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        gradedQuestions.length > 0 && (
          <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              Các câu đã trả lời giữ được cấu trúc ngữ pháp cơ bản rõ ràng, chưa ghi nhận lỗi sai cần sửa trực tiếp.
            </span>
          </div>
        )
      )}

      {questionsWithFeedback.length > 0 && (
        <div className="space-y-2.5 pt-1">
          <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
            Nhận xét ngữ pháp theo từng câu đã trả lời
          </h3>
          <div className="grid sm:grid-cols-2 gap-2.5">
            {questionsWithFeedback.map((qr) => (
              <div
                key={qr.questionId}
                className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    Q{qr.qNumber} · {qr.topic}
                  </span>
                  <span className="font-mono font-bold text-violet-700">
                    {qr.dimensions.grammar !== null ? `${qr.dimensions.grammar}/6` : '—'}
                  </span>
                </div>
                <p className="text-slate-700 leading-relaxed">{qr.criteriaFeedback.grammar}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

const QuestionResultCard: React.FC<{
  qr: QuestionAudioEvaluation;
  ans?: AnswerRecord;
}> = ({ qr, ans }) => {
  const badge = getEvalStatusLabel(qr.status);
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs sm:text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-1 rounded-lg bg-violet-700 text-white font-bold text-xs">
            Q{qr.qNumber}
          </span>
          <span className="font-bold text-slate-900">{qr.topic}</span>
          <span className={`px-2 py-0.5 rounded font-semibold text-xs ${badge.cls}`}>
            {badge.label}
          </span>
        </div>

        <div className="font-mono text-sm font-extrabold text-violet-800">
          {qr.score !== null ? `${qr.score} / 6` : 'Chưa đủ dữ liệu'}
        </div>
      </div>

      <div>
        <span className="text-xs font-semibold text-slate-500 block mb-1">
          Câu hỏi gốc (English):
        </span>
        <p className="text-slate-900 font-medium bg-slate-50 p-3 rounded-xl border border-slate-200">
          {qr.questionText}
        </p>
      </div>

      {ans?.audioBlob && (
        <div>
          <span className="text-xs font-semibold text-slate-500 block mb-1">
            Bản ghi âm của bạn:
          </span>
          <WaveformDisplay
            peaks={ans.waveformPeaks}
            audioBlob={ans.audioBlob}
            durationMs={ans.durationMs}
          />
        </div>
      )}

      <div>
        <span className="text-xs font-semibold text-slate-500 block mb-1">
          Transcript nguyên văn (giữ nguyên lỗi, không bịa phần không nghe rõ):
        </span>
        <p className="text-slate-800 bg-slate-50 p-3 rounded-xl italic border border-slate-200 leading-relaxed">
          {qr.transcript ? `"${qr.transcript}"` : qr.statusReason || '(Không có lời nói)'}
        </p>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
        {(
          [
            ['Nội dung', qr.dimensions.content, qr.criteriaFeedback.content],
            ['Ngữ pháp', qr.dimensions.grammar, qr.criteriaFeedback.grammar],
            ['Từ vựng', qr.dimensions.vocabulary, qr.criteriaFeedback.vocabulary],
            ['Trôi chảy', qr.dimensions.fluency, qr.criteriaFeedback.fluency],
            ['Phát âm', qr.dimensions.pronunciation, qr.criteriaFeedback.pronunciation],
          ] as const
        ).map(([label, dimScore, text]) => (
          <div
            key={label}
            className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1"
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">{label}</span>
              <span className="font-mono font-bold text-violet-700">
                {dimScore !== null ? `${dimScore}/6` : '—'}
              </span>
            </div>
            <p className="text-slate-600 leading-relaxed">{text}</p>
          </div>
        ))}
      </div>

      {qr.grammarCorrections.length > 0 && (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="py-2 px-3">Câu gốc</th>
                <th className="py-2 px-3">Câu sửa</th>
                <th className="py-2 px-3">Giải thích tiếng Việt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {qr.grammarCorrections.map((gc, i) => (
                <tr key={i}>
                  <td className="py-2 px-3 font-mono text-rose-700">
                    &ldquo;{gc.original}&rdquo;
                  </td>
                  <td className="py-2 px-3 font-medium text-emerald-700">
                    &ldquo;{gc.corrected}&rdquo;
                  </td>
                  <td className="py-2 px-3 text-slate-700">{gc.explanationVi}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid sm:grid-cols-2 gap-3 text-xs">
        {qr.suggestedAnswer && (
          <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200">
            <span className="font-bold text-emerald-900 block mb-1">
              Câu trả lời gợi ý (English):
            </span>
            <p className="text-slate-800 leading-relaxed">{qr.suggestedAnswer}</p>
          </div>
        )}
        <div className="p-3.5 rounded-xl bg-violet-50/60 border border-violet-200">
          <span className="font-bold text-violet-900 block mb-1">
            Gợi ý cải thiện cho câu này:
          </span>
          <p className="text-slate-800 leading-relaxed">{qr.practicalImprovement}</p>
        </div>
      </div>
    </div>
  );
};

const LegacyV1ReportView: React.FC<{ report: LegacyGradingReportV1 }> = ({ report }) => {
  return (
    <div className="space-y-5">
      <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-xs sm:text-sm text-amber-950">
        <History className="w-5 h-5 shrink-0 text-amber-700 mt-0.5" />
        <div>
          <strong className="block mb-0.5">Phiên bản cũ (thang 0–5)</strong>
          <p>
            Báo cáo này thuộc phiên bản chấm cũ theo thang điểm <strong>0.0 – 5.0</strong> và được giữ nguyên nhãn gốc (không quy đổi sang thang 1–6).
          </p>
        </div>
      </div>

      <div className="bg-slate-900 text-white rounded-2xl p-6 space-y-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="text-4xl font-black font-mono">{report.overall.toFixed(1)}</span>
          <span className="text-lg text-slate-300">/ 5.0 (Thang cũ)</span>
          <span className="text-lg font-bold text-amber-300">— {report.estimatedLevel}</span>
        </div>
        <p className="text-xs text-slate-300">{report.disclaimer}</p>
      </div>
    </div>
  );
};
