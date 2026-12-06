/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ExamPlan, QuestionAudioEvaluation } from '../types/opic';
import { computeNormalizedPromptFingerprint } from './examGradingClient';
import {
  blobToBase64,
  getRecoveredGradingSessionId,
  mergePartialEvaluationToIDB,
  saveRecoveredGradingSessionId,
} from './idbStorage';

export interface BackgroundQuestionTask {
  localExamId: string;
  plan: ExamPlan;
  qNumber: number;
  questionId: string;
  recordingId: string;
  blob?: Blob;
  audioBase64?: string;
  mimeType: string;
  durationMs: number;
  byteSize: number;
  isLikelySilent: boolean;
  waveformPeaks: number[];
  audioContentHash: string;
  practiceCapPreference?: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s';
  retryDelayMs?: number;
  maxTransientRetries?: number;
  _retryAttempt?: number;
  saveIdb?: (sessionId: string, evaluation: QuestionAudioEvaluation) => Promise<void>;
  fetchFn?: typeof fetch;
  baseUrl?: string;
  extraHeaders?: Record<string, string>;
  getExtraHeaders?: () => Promise<Record<string, string>>;
  getMappedGradingSessionId?: (localExamId: string) => Promise<string | null>;
  saveMappedGradingSessionId?: (localExamId: string, gradingSessionId: string) => Promise<void>;
}

export interface BackgroundExamStatus {
  localExamId: string;
  queuedQNumbers: number[];
  inFlightQNumber: number | null;
  completedQNumbers: number[];
  failedQNumbers: number[];
  halted: boolean;
  haltedErrorCode?: string;
  lastError?: string;
}

const HARD_HALT_CODES = new Set([
  'QUOTA_EXHAUSTED',
  'APP_EXAM_QUOTA_EXHAUSTED',
  'APP_AUDIO_QUOTA_EXHAUSTED',
  'LOGIN_REQUIRED_TRIAL_USED',
  'ACCOUNT_EXAM_QUOTA_EXHAUSTED',
  'ACCOUNT_GRADING_QUOTA_EXHAUSTED',
  'DURABLE_STORAGE_REQUIRED',
  'MISSING_API_KEY',
  'AI_API_KEY_INVALID',
  'QUOTA_STATE_CORRUPTED',
  'AI_MODEL_NOT_SUPPORTED',
]);

function isTransientBackgroundError(status: number, errorCode: string): boolean {
  if (HARD_HALT_CODES.has(errorCode)) return false;
  return (
    errorCode === 'AI_QUOTA_EXHAUSTED' ||
    errorCode === 'AI_UPSTREAM_BUSY' ||
    errorCode === 'AI_TIMEOUT' ||
    errorCode === 'AI_INVALID_RESPONSE' ||
    errorCode === 'AI_BUSY_LOCK' ||
    errorCode === 'NETWORK_ERROR' ||
    status === 429 ||
    status === 409 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 0
  );
}

function sleepBg(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BackgroundGraderQueue {
  private queue: BackgroundQuestionTask[] = [];
  private seenTaskKeys = new Set<string>();
  private completedMap = new Map<string, Map<number, QuestionAudioEvaluation>>();
  private failedMap = new Map<string, Set<number>>();
  private haltedMap = new Map<string, { errorCode: string; message: string }>();
  private activeExamId: string | null = null;
  private activeQNumber: number | null = null;
  private isProcessing = false;
  private idleWaiters = new Map<string, Array<() => void>>();
  private allIdleWaiters: Array<() => void> = [];
  private listeners = new Set<(status: BackgroundExamStatus) => void>();

  private makeTaskKey(task: BackgroundQuestionTask): string {
    return `${task.localExamId}::q${task.qNumber}::${task.audioContentHash || task.recordingId}`;
  }

  public enqueueQuestion(task: BackgroundQuestionTask): boolean {
    if (!task.localExamId || !task.questionId || task.qNumber < 1 || task.qNumber > 15) {
      return false;
    }
    if (task.durationMs < 400 || (!task.blob && !task.audioBase64)) {
      return false;
    }
    if (this.haltedMap.has(task.localExamId)) {
      return false;
    }

    const key = this.makeTaskKey(task);
    if (this.seenTaskKeys.has(key)) {
      return false;
    }
    this.seenTaskKeys.add(key);

    this.queue.push(task);
    this.emitStatus(task.localExamId);

    if (!this.isProcessing) {
      void this.processingLoop();
    }
    return true;
  }

  public getStatus(localExamId: string): BackgroundExamStatus {
    const queuedQNumbers = this.queue
      .filter((t) => t.localExamId === localExamId)
      .map((t) => t.qNumber);
    const completed = Array.from(this.completedMap.get(localExamId)?.keys() || []).sort(
      (a, b) => a - b
    );
    const failed = Array.from(this.failedMap.get(localExamId) || []).sort((a, b) => a - b);
    const haltedInfo = this.haltedMap.get(localExamId);

    return {
      localExamId,
      queuedQNumbers,
      inFlightQNumber: this.activeExamId === localExamId ? this.activeQNumber : null,
      completedQNumbers: completed,
      failedQNumbers: failed,
      halted: Boolean(haltedInfo),
      haltedErrorCode: haltedInfo?.errorCode,
      lastError: haltedInfo?.message,
    };
  }

  public getCompletedEvaluations(localExamId: string): Record<number, QuestionAudioEvaluation> {
    const out: Record<number, QuestionAudioEvaluation> = {};
    const m = this.completedMap.get(localExamId);
    if (!m) return out;
    for (const [qNum, ev] of m.entries()) {
      out[qNum] = ev;
    }
    return out;
  }

  public subscribe(listener: (status: BackgroundExamStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public clearExam(localExamId: string): void {
    this.queue = this.queue.filter((t) => t.localExamId !== localExamId);
    for (const key of Array.from(this.seenTaskKeys)) {
      if (key.startsWith(`${localExamId}::`)) {
        this.seenTaskKeys.delete(key);
      }
    }
    this.completedMap.delete(localExamId);
    this.failedMap.delete(localExamId);
    this.haltedMap.delete(localExamId);
    this.resolveExamWaitersIfIdle(localExamId);
  }

  public async waitForIdle(localExamId?: string): Promise<void> {
    if (!localExamId) {
      if (!this.isProcessing && this.queue.length === 0) return;
      return new Promise((resolve) => {
        this.allIdleWaiters.push(resolve);
      });
    }

    const hasPendingForExam =
      this.activeExamId === localExamId ||
      this.queue.some((t) => t.localExamId === localExamId);
    if (!hasPendingForExam) return;

    return new Promise((resolve) => {
      const list = this.idleWaiters.get(localExamId) || [];
      list.push(resolve);
      this.idleWaiters.set(localExamId, list);
    });
  }

  private emitStatus(localExamId: string): void {
    if (this.listeners.size === 0) return;
    const status = this.getStatus(localExamId);
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch {}
    }
  }

  private resolveExamWaitersIfIdle(localExamId: string): void {
    const stillActive =
      this.activeExamId === localExamId ||
      this.queue.some((t) => t.localExamId === localExamId);
    if (stillActive) return;

    const waiters = this.idleWaiters.get(localExamId);
    if (waiters && waiters.length > 0) {
      this.idleWaiters.delete(localExamId);
      for (const resolve of waiters) resolve();
    }
  }

  private async processingLoop(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        const examId = task.localExamId;

        if (this.haltedMap.has(examId)) {
          this.resolveExamWaitersIfIdle(examId);
          continue;
        }

        this.activeExamId = examId;
        this.activeQNumber = task.qNumber;
        this.emitStatus(examId);

        try {
          await this.processSingleTask(task);
        } catch {
          const failedSet = this.failedMap.get(examId) || new Set<number>();
          failedSet.add(task.qNumber);
          this.failedMap.set(examId, failedSet);
        } finally {
          this.activeExamId = null;
          this.activeQNumber = null;
          this.emitStatus(examId);
          this.resolveExamWaitersIfIdle(examId);
        }
      }
    } finally {
      this.isProcessing = false;
      this.activeExamId = null;
      this.activeQNumber = null;
      const allWaiters = this.allIdleWaiters.splice(0, this.allIdleWaiters.length);
      for (const resolve of allWaiters) resolve();
    }
  }

  private async processSingleTask(task: BackgroundQuestionTask): Promise<void> {
    const fetchImpl = task.fetchFn || fetch;
    const baseUrl = task.baseUrl || '';
    const getMapped = task.getMappedGradingSessionId || ((id: string) => getRecoveredGradingSessionId(id));
    const saveMapped =
      task.saveMappedGradingSessionId || ((id: string, gid: string) => saveRecoveredGradingSessionId(id, gid));
    const saveIdb =
      task.saveIdb || ((sessionId: string, ev: QuestionAudioEvaluation) => mergePartialEvaluationToIDB(sessionId, ev));

    const audioBase64 =
      task.audioBase64 && task.audioBase64.length > 0
        ? task.audioBase64
        : task.blob
        ? await blobToBase64(task.blob)
        : '';

    if (!audioBase64) {
      return;
    }

    const mappedSessionId = await getMapped(task.localExamId);
    let targetSessionId = mappedSessionId || task.localExamId;

    const resolveDynamicHeaders = async (): Promise<Record<string, string>> => {
      const dynamicHeaders = task.getExtraHeaders ? await task.getExtraHeaders().catch(() => ({})) : {};
      return {
        ...(task.extraHeaders || {}),
        ...dynamicHeaders,
      };
    };

    const sendGradeQuestion = async (sid: string) => {
      const authHeaders = await resolveDynamicHeaders();
      try {
        const res = await fetchImpl(`${baseUrl}/api/exam/grade-question`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...authHeaders,
          },
          body: JSON.stringify({
            sessionId: sid,
            qNumber: task.qNumber,
            questionId: task.questionId,
            recordingId: task.recordingId,
            audioBase64,
            mimeType: task.mimeType || 'audio/webm',
            durationMs: task.durationMs,
            byteSize: task.byteSize,
            waveformPeaks: task.waveformPeaks || [],
            consentAccepted: true,
          }),
        });
        const data: any = await res.json().catch(() => ({}));
        return { res, data, networkError: false };
      } catch (err: any) {
        return {
          res: null as Response | null,
          data: { error: err?.message || 'Lỗi kết nối mạng tạm thời.', errorCode: 'NETWORK_ERROR' },
          networkError: true,
        };
      }
    };

    let { res, data, networkError } = await sendGradeQuestion(targetSessionId);
    let httpStatus = res ? res.status : 0;
    let errorCode = String(data?.errorCode || data?.code || `HTTP_${httpStatus}`);

    if (
      res &&
      !res.ok &&
      errorCode !== 'FIREBASE_AUTH_INVALID' &&
      (res.status === 404 ||
        errorCode === 'SESSION_NOT_FOUND' ||
        errorCode === 'AUTH_CAPABILITY_INVALID' ||
        res.status === 401)
    ) {
      const q1PromptFingerprint = await computeNormalizedPromptFingerprint(
        task.plan.items[0]?.question?.question || ''
      );
      const timerMode = task.plan.surveyProfile?.timerSeconds;
      const inferredCap =
        task.practiceCapPreference ||
        (timerMode === 60 ? '60s' : timerMode === 90 ? '90s' : 'slot_60_90_120');

      const authHeaders = await resolveDynamicHeaders();
      const recRes = await fetchImpl(`${baseUrl}/api/exam/recover-session`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...authHeaders,
        },
        body: JSON.stringify({
          localExamId: task.localExamId,
          existingGradingSessionId: mappedSessionId || undefined,
          questionIds: task.plan.items.map((it) => it.question.id),
          ...(q1PromptFingerprint ? { q1PromptFingerprint } : {}),
          practiceCapPreference: inferredCap,
          ...(timerMode === 60 || timerMode === 90 ? { timerSeconds: timerMode } : {}),
          consentAccepted: true,
        }),
      }).catch(() => null);
      const recData: any = recRes ? await recRes.json().catch(() => ({})) : {};
      if (recRes && recRes.ok && recData?.gradingSessionId) {
        targetSessionId = String(recData.gradingSessionId);
        await saveMapped(task.localExamId, targetSessionId);
        const retry = await sendGradeQuestion(targetSessionId);
        res = retry.res;
        data = retry.data;
        networkError = retry.networkError;
        httpStatus = res ? res.status : 0;
        errorCode = String(data?.errorCode || data?.code || `HTTP_${httpStatus}`);
      }
    }

    if (res && res.ok && data?.evaluation) {
      const evaluation = data.evaluation as QuestionAudioEvaluation;
      const completedForExam =
        this.completedMap.get(task.localExamId) || new Map<number, QuestionAudioEvaluation>();
      completedForExam.set(task.qNumber, evaluation);
      this.completedMap.set(task.localExamId, completedForExam);

      const failedForExam = this.failedMap.get(task.localExamId);
      if (failedForExam) failedForExam.delete(task.qNumber);

      await saveIdb(task.localExamId, evaluation);
      return;
    }

    if (HARD_HALT_CODES.has(errorCode)) {
      this.haltedMap.set(task.localExamId, {
        errorCode,
        message: String(data?.error || 'Tạm dừng xử lý nền do giới hạn hoặc cấu hình máy chủ.'),
      });
      // Drain remaining queued tasks for this halted exam cleanly
      this.queue = this.queue.filter((queued) => queued.localExamId !== task.localExamId);
      const failedSet = this.failedMap.get(task.localExamId) || new Set<number>();
      failedSet.add(task.qNumber);
      this.failedMap.set(task.localExamId, failedSet);
      return;
    }

    const attempt = task._retryAttempt ?? 0;
    const maxRetries = task.maxTransientRetries ?? 3;
    if ((networkError || isTransientBackgroundError(httpStatus, errorCode)) && attempt < maxRetries) {
      const baseDelay = task.retryDelayMs ?? 3000;
      const waitMs =
        task.retryDelayMs !== undefined && task.retryDelayMs < 100
          ? task.retryDelayMs
          : Math.min(12_000, baseDelay * (attempt + 1));
      await sleepBg(waitMs);
      this.queue.push({
        ...task,
        audioBase64,
        _retryAttempt: attempt + 1,
      });
      return;
    }

    const failedSet = this.failedMap.get(task.localExamId) || new Set<number>();
    failedSet.add(task.qNumber);
    this.failedMap.set(task.localExamId, failedSet);
  }
}

export const backgroundGrader = new BackgroundGraderQueue();
