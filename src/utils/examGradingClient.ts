/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ActorQuotaStatus,
  ExamPlan,
  GradingReportV2,
  QuestionAudioEvaluation,
  isV2Report,
} from '../types/opic';

export interface GradingAnswerPayload {
  qNumber: number;
  questionId: string;
  recordingId: string;
  audioBase64: string;
  mimeType: string;
  durationMs: number;
  byteSize: number;
  isLikelySilent: boolean;
  waveformPeaks: number[];
  audioContentHash?: string;
  alreadyEvaluated?: boolean;
}

export interface PartialProgressPayload {
  completedCount: number;
  gradedOrEvaluatedCount: number;
  remainingCount: number;
  completedItems: QuestionAudioEvaluation[];
}

export interface GradingProgressEvent {
  statusMsg: string;
  round: number;
  maxRounds: number;
  targetSessionId: string;
  completedItems?: QuestionAudioEvaluation[];
  completedCount?: number;
  remainingCount?: number;
}

export interface FailedQuestionInfo {
  qNumber: number;
  questionId: string;
  status: number;
  errorCode: string;
  statusReason: string;
}

export type GradingFlowResult =
  | {
      ok: true;
      report: GradingReportV2;
      gradingSessionId: string;
      roundsUsed: number;
      recoveredUsed: boolean;
      quota?: ActorQuotaStatus;
    }
  | {
      ok: false;
      httpStatus: number;
      errorCode: string;
      error: string;
      stopAutoRetry: boolean;
      blockManualRetry?: boolean;
      gradingSessionId: string;
      partialProgress?: PartialProgressPayload;
      failedQuestions?: FailedQuestionInfo[];
      missingQuestionIds?: string[];
      quota?: ActorQuotaStatus;
    };

export interface RunGradingOptions {
  plan: ExamPlan;
  payloadAnswers: GradingAnswerPayload[];
  rebuildFullPayloadAnswers?: () => Promise<GradingAnswerPayload[]>;
  practiceCapPreference?: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s';
  initialAudioProgressCount?: number;
  getMappedGradingSessionId: (localExamId: string) => Promise<string | null>;
  saveMappedGradingSessionId: (localExamId: string, gradingSessionId: string) => Promise<void>;
  onProgress?: (ev: GradingProgressEvent) => void | Promise<void>;
  onQuotaUpdated?: (quota: ActorQuotaStatus) => void;
  fetchFn?: typeof fetch;
  baseUrl?: string;
  extraHeaders?: Record<string, string>;
  getExtraHeaders?: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  perRequestTimeoutMs?: number;
  maxRounds?: number;
  maxTotalMs?: number;
  retryDelayMs?: number;
  waitUntilDoneOnTransientErrors?: boolean;
}

const DEFAULT_PER_REQUEST_TIMEOUT_MS = 75_000;
const DEFAULT_MAX_ROUNDS = 6;
const DEFAULT_MAX_TOTAL_MS = 240_000;
const DEFAULT_RETRY_DELAY_MS = 350;
const MAX_TRANSIENT_PATIENT_RETRIES = 24;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ALWAYS_HARD_BLOCK_CODES = new Set([
  'QUOTA_EXHAUSTED',
  'APP_EXAM_QUOTA_EXHAUSTED',
  'APP_AUDIO_QUOTA_EXHAUSTED',
  'LOGIN_REQUIRED_TRIAL_USED',
  'ACCOUNT_EXAM_QUOTA_EXHAUSTED',
  'ACCOUNT_GRADING_QUOTA_EXHAUSTED',
  'MISSING_API_KEY',
  'AI_API_KEY_INVALID',
  'AI_MODEL_NOT_SUPPORTED',
  'DURABLE_STORAGE_REQUIRED',
  'QUOTA_STATE_CORRUPTED',
  'QUESTION_NOT_FOUND_IN_BANK',
  'INVALID_QUESTION_IDS',
  'CONSENT_REQUIRED',
  'AUDIO_INVALID',
]);

function isAlwaysHardBlock(status: number, errorCode: string): boolean {
  if (status === 400 || status === 403 || status === 422) {
    return true;
  }
  return ALWAYS_HARD_BLOCK_CODES.has(errorCode);
}

function isHardBlockedError(status: number, errorCode: string): boolean {
  if (status === 429 || status === 400 || status === 403 || status === 422) {
    return true;
  }
  return (
    ALWAYS_HARD_BLOCK_CODES.has(errorCode) ||
    errorCode === 'AI_QUOTA_EXHAUSTED'
  );
}

function isNonRetryableStatusOrCode(status: number, errorCode: string): boolean {
  if (isHardBlockedError(status, errorCode)) {
    return true;
  }
  return (
    status === 503 ||
    status === 502 ||
    errorCode === 'AI_UPSTREAM_BUSY' ||
    errorCode === 'AI_INVALID_RESPONSE' ||
    errorCode === 'AI_TIMEOUT'
  );
}

function isTransientUpstreamStatusOrCode(status: number, errorCode: string): boolean {
  if (isAlwaysHardBlock(status, errorCode)) {
    return false;
  }
  return (
    errorCode === 'AI_QUOTA_EXHAUSTED' ||
    errorCode === 'AI_UPSTREAM_BUSY' ||
    errorCode === 'AI_INVALID_RESPONSE' ||
    errorCode === 'AI_TIMEOUT' ||
    errorCode === 'AI_BUSY_LOCK' ||
    errorCode === 'PARTIAL_TIMEOUT' ||
    status === 429 ||
    status === 409 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 0
  );
}

export async function computeNormalizedPromptFingerprint(text: string): Promise<string | undefined> {
  try {
    if (
      !text ||
      typeof crypto === 'undefined' ||
      !crypto.subtle ||
      typeof crypto.subtle.digest !== 'function'
    ) {
      return undefined;
    }
    const norm = text
      .trim()
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\s+/g, ' ')
      .toLowerCase();
    const bytes = new TextEncoder().encode(norm);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

/**
 * Runs direct audio grading with transparent 404/401 IDB-backed session recovery
 * and bounded or patient auto-continue across partial timeouts and transient upstream errors.
 */
export async function runGradingWithRecoveryAndAutoContinue(
  opts: RunGradingOptions
): Promise<GradingFlowResult> {
  const fetchImpl = opts.fetchFn || fetch;
  const baseUrl = opts.baseUrl || '';
  const perRequestTimeoutMs = opts.perRequestTimeoutMs ?? DEFAULT_PER_REQUEST_TIMEOUT_MS;
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const maxTotalMs = opts.maxTotalMs ?? DEFAULT_MAX_TOTAL_MS;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const waitUntilDone = opts.waitUntilDoneOnTransientErrors === true;
  const hasRequestTimeout = Number.isFinite(perRequestTimeoutMs) && perRequestTimeoutMs > 0;
  const hasTotalDeadline = Number.isFinite(maxTotalMs) && maxTotalMs > 0;

  const mappedId = await opts.getMappedGradingSessionId(opts.plan.id);
  let targetSessionId = mappedId || opts.plan.id;
  let recoveryAttempted = false;
  let fullAudioRebuilt = false;
  let currentPayloadAnswers = opts.payloadAnswers;
  let round = 0;
  let busyRetryCount = 0;
  let transientRetryCount = 0;
  let prevAudioProgressCount = opts.initialAudioProgressCount ?? 0;
  let lastPartialProgress: PartialProgressPayload | undefined;
  const startedAt = Date.now();

  let authRefreshedOnce = false;
  const resolveHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
    const dyn = opts.getExtraHeaders ? await opts.getExtraHeaders(forceRefresh).catch(() => ({})) : {};
    return {
      ...(opts.extraHeaders || {}),
      ...dyn,
    };
  };

  const computePatientWaitMs = (attempt: number): number => {
    if (retryDelayMs < 100) {
      return Math.max(1, retryDelayMs);
    }
    return Math.min(20_000, 3_500 * Math.min(attempt, 6));
  };

  while (round < maxRounds && (!hasTotalDeadline || Date.now() - startedAt < maxTotalMs)) {
    await opts.onProgress?.({
      statusMsg:
        round === 0 && transientRetryCount === 0
          ? 'Đang gửi phần còn lại tới Gemini để chép lời và chấm điểm (không giới hạn thời gian chờ)...'
          : `Đang tự động chấm nối tiếp (${Math.max(prevAudioProgressCount, lastPartialProgress?.completedCount ?? 0)}/15 câu đã lưu)...`,
      round,
      maxRounds,
      targetSessionId,
    });

    const controller = hasRequestTimeout ? new AbortController() : null;
    const timer =
      controller && hasRequestTimeout
        ? setTimeout(() => {
            controller.abort(new Error('CLIENT_FETCH_TIMEOUT'));
          }, perRequestTimeoutMs)
        : null;

    let res: Response;
    let data: any = {};

    try {
      const authHeaders = await resolveHeaders(false);
      res = await fetchImpl(`${baseUrl}/api/exam/grade-audio`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...authHeaders,
        },
        ...(controller ? { signal: controller.signal } : {}),
        body: JSON.stringify({
          sessionId: targetSessionId,
          consentAccepted: true,
          answers: currentPayloadAnswers,
        }),
      });
      data = await res.json().catch(() => ({}));
    } catch (err: any) {
      if (timer) clearTimeout(timer);
      const isAbortTimeout =
        Boolean(controller?.signal.aborted) ||
        err?.name === 'AbortError' ||
        err?.message === 'CLIENT_FETCH_TIMEOUT';

      if (waitUntilDone && transientRetryCount < MAX_TRANSIENT_PATIENT_RETRIES) {
        transientRetryCount += 1;
        const waitMs = computePatientWaitMs(transientRetryCount);
        await opts.onProgress?.({
          statusMsg: `Kết nối chấm điểm đang chờ phản hồi, hệ thống tự động thử lại sau ${Math.ceil(waitMs / 1000)}s (lần ${transientRetryCount})...`,
          round,
          maxRounds,
          targetSessionId,
        });
        await sleep(waitMs);
        continue;
      }

      return {
        ok: false,
        httpStatus: isAbortTimeout ? 504 : 0,
        errorCode: isAbortTimeout ? 'CLIENT_REQUEST_TIMEOUT' : 'NETWORK_ERROR',
        error: isAbortTimeout
          ? 'Yêu cầu chấm điểm vượt quá thời gian chờ phản hồi. Các câu đã chấm xong (nếu có) vẫn được giữ lại.'
          : 'Không thể kết nối máy chủ để chấm điểm lúc này. Toàn bộ bản ghi âm vẫn được giữ an toàn trên thiết bị.',
        stopAutoRetry: false,
        gradingSessionId: targetSessionId,
        partialProgress: lastPartialProgress,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (
      data?.partialProgress?.completedItems &&
      Array.isArray(data.partialProgress.completedItems)
    ) {
      lastPartialProgress = data.partialProgress as PartialProgressPayload;
      await opts.onProgress?.({
        statusMsg: `Đã lưu kết quả tạm thời ${lastPartialProgress.completedCount}/15 câu, đang tiếp tục chấm...`,
        round,
        maxRounds,
        targetSessionId,
        completedItems: lastPartialProgress.completedItems,
        completedCount: lastPartialProgress.completedCount,
        remainingCount: lastPartialProgress.remainingCount,
      });
    }

    if (data?.quota) {
      opts.onQuotaUpdated?.(data.quota as ActorQuotaStatus);
    }

    if (res.ok && data?.report) {
      return {
        ok: true,
        report: data.report as GradingReportV2,
        gradingSessionId: targetSessionId,
        roundsUsed: round + 1,
        recoveredUsed: recoveryAttempted,
        quota: data.quota as ActorQuotaStatus | undefined,
      };
    }

    const errorCode = String(data?.errorCode || data?.code || `HTTP_${res.status}`);

    if (errorCode === 'FIREBASE_AUTH_INVALID' && !authRefreshedOnce && opts.getExtraHeaders) {
      authRefreshedOnce = true;
      await resolveHeaders(true);
      continue;
    }

    // Automatic session recovery when server lost session (404) or capability rotated/legacy (401)
    if (
      errorCode !== 'FIREBASE_AUTH_INVALID' &&
      (res.status === 404 ||
        errorCode === 'SESSION_NOT_FOUND' ||
        res.status === 401 ||
        errorCode === 'AUTH_CAPABILITY_INVALID')
    ) {
      if (recoveryAttempted) {
        return {
          ok: false,
          httpStatus: res.status,
          errorCode,
          error:
            data?.error ||
            'Phiên xác thực bài thi chưa hợp lệ sau khi khôi phục. Bản ghi trên thiết bị vẫn được giữ nguyên.',
          stopAutoRetry: false,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
        };
      }

      recoveryAttempted = true;
      await opts.onProgress?.({
        statusMsg:
          'Phiên bài thi trên máy chủ đã mất hoặc hết hạn. Đang tự động khôi phục từ dữ liệu trên thiết bị...',
        round,
        maxRounds,
        targetSessionId,
      });

      const q1PromptFingerprint = await computeNormalizedPromptFingerprint(
        opts.plan.items[0]?.question?.question || ''
      );

      const timerMode = opts.plan.surveyProfile?.timerSeconds;
      const effectiveCap =
        opts.practiceCapPreference ||
        (timerMode === 60 ? '60s' : timerMode === 90 ? '90s' : 'slot_60_90_120');

      const authHeaders = await resolveHeaders(false);
      const recRes = await fetchImpl(`${baseUrl}/api/exam/recover-session`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...authHeaders,
        },
        body: JSON.stringify({
          localExamId: opts.plan.id,
          existingGradingSessionId: mappedId || undefined,
          questionIds: opts.plan.items.map((it) => it.question.id),
          ...(q1PromptFingerprint ? { q1PromptFingerprint } : {}),
          practiceCapPreference: effectiveCap,
          ...(timerMode === 60 || timerMode === 90 ? { timerSeconds: timerMode } : {}),
          consentAccepted: true,
        }),
      }).catch(() => null);

      if (!recRes) {
        return {
          ok: false,
          httpStatus: 0,
          errorCode: 'RECOVERY_NETWORK_ERROR',
          error: 'Không thể kết nối máy chủ để khôi phục phiên chấm bài cũ.',
          stopAutoRetry: false,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
        };
      }

      const recData: any = await recRes.json().catch(() => ({}));
      if (!recRes.ok || !recData?.gradingSessionId) {
        return {
          ok: false,
          httpStatus: recRes.status,
          errorCode: String(recData?.errorCode || `HTTP_${recRes.status}`),
          error:
            recData?.error ||
            'Không thể khôi phục phiên chấm từ ngân hàng câu hỏi trên máy chủ.',
          stopAutoRetry: true,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
          missingQuestionIds: Array.isArray(recData?.missingQuestionIds)
            ? recData.missingQuestionIds
            : undefined,
        };
      }

      targetSessionId = String(recData.gradingSessionId);
      await opts.saveMappedGradingSessionId(opts.plan.id, targetSessionId);

      // If this localExamId was already fully graded in an earlier recovered session, return immediately
      if (recData.session?.gradingReport && isV2Report(recData.session.gradingReport)) {
        return {
          ok: true,
          report: recData.session.gradingReport as GradingReportV2,
          gradingSessionId: targetSessionId,
          roundsUsed: round,
          recoveredUsed: true,
        };
      }

      if (recData.session?.partialEvaluations && typeof recData.session.partialEvaluations === 'object') {
        const prevItems = Object.values(recData.session.partialEvaluations) as QuestionAudioEvaluation[];
        const prevCount = prevItems.filter(
          (e) => e.status === 'graded' || e.status === 'silent' || e.status === 'unclear'
        ).length;
        if (prevCount > prevAudioProgressCount) {
          prevAudioProgressCount = prevCount;
        }
        if (prevItems.length > 0) {
          await opts.onProgress?.({
            statusMsg: `Đã khôi phục tiến độ ${prevItems.length}/15 câu. Đang tiếp tục chấm...`,
            round,
            maxRounds,
            targetSessionId,
            completedItems: prevItems,
            completedCount: prevItems.length,
          });
        }
      }

      // Immediately retry grade-audio with the recovered gradingSessionId
      continue;
    }

    // Cache miss on lightweight alreadyEvaluated payload -> fall back transparently to full audio upload once
    if (res.status === 409 && errorCode === 'CACHE_MISS_AUDIO_REQUIRED') {
      if (opts.rebuildFullPayloadAnswers && !fullAudioRebuilt) {
        fullAudioRebuilt = true;
        await opts.onProgress?.({
          statusMsg: 'Đang tải lại bản âm thanh gốc cho các câu chưa có cache trên máy chủ...',
          round,
          maxRounds,
          targetSessionId,
        });
        currentPayloadAnswers = await opts.rebuildFullPayloadAnswers();
        continue;
      }
      return {
        ok: false,
        httpStatus: 409,
        errorCode,
        error:
          data?.error ||
          'Một số câu chưa có bản ghi cache trên máy chủ. Hãy bấm thử chấm lại để tải âm thanh gốc.',
        stopAutoRetry: false,
        gradingSessionId: targetSessionId,
        partialProgress: lastPartialProgress,
      };
    }

    // Patient wait-until-done mode: keep waiting and retrying across transient 429/503/504/partial errors
    if (waitUntilDone) {
      if (isAlwaysHardBlock(res.status, errorCode)) {
        return {
          ok: false,
          httpStatus: res.status,
          errorCode,
          error: data?.error || 'Không thể tiếp tục chấm điểm lúc này.',
          stopAutoRetry: true,
          blockManualRetry: true,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
          failedQuestions: Array.isArray(data?.failedQuestions) ? data.failedQuestions : undefined,
          quota: data?.quota as ActorQuotaStatus | undefined,
        };
      }

      if (isTransientUpstreamStatusOrCode(res.status, errorCode)) {
        const newAudioProgress = Number(data?.partialProgress?.gradedOrEvaluatedCount ?? 0);
        if (newAudioProgress > prevAudioProgressCount) {
          prevAudioProgressCount = newAudioProgress;
          transientRetryCount = 0;
          round += 1;
          await sleep(retryDelayMs < 100 ? retryDelayMs : Math.max(retryDelayMs, 800));
          continue;
        }

        if (transientRetryCount < MAX_TRANSIENT_PATIENT_RETRIES) {
          transientRetryCount += 1;
          const waitMs = computePatientWaitMs(transientRetryCount);
          const savedSoFar = lastPartialProgress?.completedCount ?? prevAudioProgressCount;
          await opts.onProgress?.({
            statusMsg: `Gemini đang xử lý chậm hoặc tạm quá tải (${errorCode}). Đang giữ ${savedSoFar}/15 câu và chờ chấm tiếp sau ${Math.ceil(waitMs / 1000)}s...`,
            round,
            maxRounds,
            targetSessionId,
          });
          await sleep(waitMs);
          continue;
        }

        return {
          ok: false,
          httpStatus: res.status,
          errorCode,
          error: data?.error || 'Dịch vụ Gemini tạm thời quá tải lâu hơn dự kiến. Các câu đã chấm xong đã được giữ lại.',
          stopAutoRetry: false,
          blockManualRetry: false,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
          failedQuestions: Array.isArray(data?.failedQuestions) ? data.failedQuestions : undefined,
          quota: data?.quota as ActorQuotaStatus | undefined,
        };
      }
    }

    // Default bounded behavior: stop immediately on quota exhaustion (429), login-required blocks (403), or upstream AI failures
    if (isNonRetryableStatusOrCode(res.status, errorCode)) {
      const hardBlocked = isHardBlockedError(res.status, errorCode);
      return {
        ok: false,
        httpStatus: res.status,
        errorCode,
        error: data?.error || 'Không thể tiếp tục chấm điểm lúc này.',
        stopAutoRetry: true,
        blockManualRetry: hardBlocked,
        gradingSessionId: targetSessionId,
        partialProgress: lastPartialProgress,
        failedQuestions: Array.isArray(data?.failedQuestions) ? data.failedQuestions : undefined,
        quota: data?.quota as ActorQuotaStatus | undefined,
      };
    }

    // Auto-continue only if partial timeout made strictly positive audio grading progress
    if (res.status === 504 || errorCode === 'PARTIAL_TIMEOUT') {
      const newAudioProgress = Number(data?.partialProgress?.gradedOrEvaluatedCount ?? 0);
      if (newAudioProgress > prevAudioProgressCount) {
        prevAudioProgressCount = newAudioProgress;
        round += 1;
        if (round < maxRounds && (!hasTotalDeadline || Date.now() - startedAt < maxTotalMs)) {
          await sleep(retryDelayMs);
          continue;
        }
        return {
          ok: false,
          httpStatus: 504,
          errorCode: 'AUTO_CONTINUE_BUDGET_REACHED',
          error:
            data?.error ||
            `Đã chấm được một phần (${lastPartialProgress?.completedCount ?? newAudioProgress}/15 câu) và chạm giới hạn tự động thử lại. Hãy bấm Thử chấm lại phần còn thiếu.`,
          stopAutoRetry: false,
          gradingSessionId: targetSessionId,
          partialProgress: lastPartialProgress,
        };
      }

      return {
        ok: false,
        httpStatus: 504,
        errorCode: 'PARTIAL_NO_PROGRESS',
        error:
          data?.error ||
          'Yêu cầu chấm bị quá thời gian và chưa có tiến độ mới. Các câu đã hoàn tất vẫn được giữ lại.',
        stopAutoRetry: false,
        gradingSessionId: targetSessionId,
        partialProgress: lastPartialProgress,
      };
    }

    // Brief retry if lock was momentarily held (409 AI_BUSY_LOCK), max 2 waits
    if (res.status === 409 || errorCode === 'AI_BUSY_LOCK') {
      if (busyRetryCount < 2) {
        busyRetryCount += 1;
        round += 1;
        if (round < maxRounds && (!hasTotalDeadline || Date.now() - startedAt < maxTotalMs)) {
          await sleep(Math.max(retryDelayMs, 2000));
          continue;
        }
      }
      return {
        ok: false,
        httpStatus: 409,
        errorCode,
        error: data?.error || 'Hệ thống đang bận chấm bài thi khác.',
        stopAutoRetry: false,
        gradingSessionId: targetSessionId,
        partialProgress: lastPartialProgress,
      };
    }

    // Other unexpected server errors (500 / 502): stop and allow manual retry
    return {
      ok: false,
      httpStatus: res.status,
      errorCode,
      error: data?.error || 'Dịch vụ chấm tạm thời gặp sự cố kết nối.',
      stopAutoRetry: false,
      gradingSessionId: targetSessionId,
      partialProgress: lastPartialProgress,
    };
  }

  return {
    ok: false,
    httpStatus: 504,
    errorCode: 'AUTO_CONTINUE_BUDGET_REACHED',
    error: 'Đã chạm giới hạn lượt tự động chấm liên tiếp. Các câu đã chấm xong đã được giữ lại.',
    stopAutoRetry: false,
    gradingSessionId: targetSessionId,
    partialProgress: lastPartialProgress,
  };
}
