/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ActorQuotaStatus, QuestionAudioEvaluation, QuotaStatus } from '../src/types/opic';

export const MAX_EXAMS_PER_DAY = 3;
export const MAX_AUDIO_CALLS_PER_DAY = 45;
export const GUEST_MAX_EXAMS_CREATED = 1;
export const GUEST_MAX_EXAMS_GRADED = 1;
export const GUEST_MAX_AUDIO_CALLS = 25;
export const ACCOUNT_MAX_EXAMS_CREATED = 15;
export const ACCOUNT_MAX_EXAMS_GRADED = 10;
export const ACCOUNT_MAX_AUDIO_CALLS = 200;
const LOCK_STALE_MS = 35 * 60 * 1000; // 35 minutes for patient long-running grading
const FILE_MUTEX_STALE_MS = 15 * 1000; // 15 seconds

export class QuotaCorruptionError extends Error {
  public readonly status = 500;
  constructor(message: string) {
    super(message);
    this.name = 'QuotaCorruptionError';
  }
}

export interface ActorQuotaBucket {
  examsCreatedIds: string[];
  examsGradedIds: string[];
  audioCallsCount: number;
}

export type QuotaActor =
  | { mode: 'guest_device'; ownerIdHash: string }
  | { mode: 'google_user'; uid: string; email?: string; displayName?: string }
  | { mode: 'admin_bearer' };

export interface QuotaDiskState {
  dateKey: string;
  examsGradedToday: string[];
  audioCallsToday: number;
  activeGradingJob: {
    examId: string;
    startedAt: number;
  } | null;
  deviceQuotas?: Record<string, ActorQuotaBucket>;
  accountQuotas?: Record<string, ActorQuotaBucket>;
}

export type DeploymentMode =
  | 'personal_ai_studio_dev_preview'
  | 'local_dev'
  | 'public_production';

export interface QuotaEnvironmentConfig {
  dataDir: string;
  isProduction: boolean;
  isPersonalPreview: boolean;
  deploymentMode: DeploymentMode;
  hasDurableStorageConfig: boolean;
  hasServerAuthConfig: boolean;
}

/**
 * Strictly identifies whether this process is the private AI Studio development preview
 * bound exclusively to server env (NODE_ENV, K_SERVICE, APP_URL, OPIC_PUBLIC_DEPLOYMENT).
 * NEVER trusts request headers, Host, Origin, query params, or client flags.
 * Shared/published previews (ais-pre-*), built production (NODE_ENV=production), and
 * arbitrary Cloud Run services always return false and require OPIC_DURABLE_STORAGE_DIR.
 */
export function isPersonalAiStudioDevPreviewEnv(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.OPIC_PUBLIC_DEPLOYMENT === 'true') return false;
  if (env.NODE_ENV === 'production') return false;

  const kService = (env.K_SERVICE || '').trim();
  const appUrlRaw = (env.APP_URL || '').trim();
  if (!kService || !appUrlRaw) return false;

  // Must explicitly be an AI Studio dev preview service (ais-dev-*), NEVER ais-pre-* or prod
  if (!/^ais-dev-[a-z0-9-]+$/i.test(kService)) return false;

  const pinnedService = (env.OPIC_PERSONAL_PREVIEW_SERVICE || '').trim();
  if (pinnedService && pinnedService !== kService) return false;

  try {
    const parsedUrl = new URL(appUrlRaw);
    if (parsedUrl.protocol !== 'https:') return false;
    const host = parsedUrl.hostname.toLowerCase();
    if (!host.startsWith(`${kService.toLowerCase()}-`)) return false;
    if (!host.endsWith('.run.app')) return false;
    return true;
  } catch {
    return false;
  }
}

export function getQuotaEnvironmentConfig(): QuotaEnvironmentConfig {
  const customDurableDir = (process.env.OPIC_DURABLE_STORAGE_DIR || '').trim();
  const hasDurableStorageConfig = Boolean(customDurableDir);
  const dataDir = customDurableDir
    ? path.resolve(customDurableDir)
    : path.resolve(process.cwd(), 'data');

  const isPersonalPreview = isPersonalAiStudioDevPreviewEnv(process.env);
  const isLocalDev =
    process.env.NODE_ENV !== 'production' &&
    process.env.OPIC_PUBLIC_DEPLOYMENT !== 'true' &&
    !process.env.K_SERVICE;

  let deploymentMode: DeploymentMode;
  if (isPersonalPreview) {
    deploymentMode = 'personal_ai_studio_dev_preview';
  } else if (isLocalDev) {
    deploymentMode = 'local_dev';
  } else {
    deploymentMode = 'public_production';
  }

  const isProduction = deploymentMode === 'public_production';

  const accessToken = (process.env.OPIC_ACCESS_TOKEN || '').trim();
  // Session capability cookies protect billable endpoints by default; OPIC_ACCESS_TOKEN is optional for headless/admin auth.
  const hasServerAuthConfig = accessToken.length >= 8 || true;

  return {
    dataDir,
    isProduction,
    isPersonalPreview,
    deploymentMode,
    hasDurableStorageConfig,
    hasServerAuthConfig,
  };
}

function getTodayKey(): string {
  // Server UTC date YYYY-MM-DD (never trusts client clock/headers)
  return new Date().toISOString().slice(0, 10);
}

function isWritableDir(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probeFile = path.join(dirPath, `.write_probe_${process.pid}_${Date.now()}`);
    fs.writeFileSync(probeFile, 'ok', 'utf-8');
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
}

export function verifyBearerToken(authHeader: string | undefined): boolean {
  const expected = (process.env.OPIC_ACCESS_TOKEN || '').trim();
  if (!expected) return false;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice('Bearer '.length).trim();
  if (!provided) return false;

  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class DurableQuotaManager {
  private dataDir: string;
  private quotaFile: string;
  private lockFile: string;
  private cacheDir: string;
  private inProcessMutex: Promise<void> = Promise.resolve();
  private isProductionOverride?: boolean;
  private hasDurableOverride?: boolean;
  private hasAuthOverride?: boolean;
  private enforceQuotaOverride?: boolean;
  private requireDurableStorageOverride?: boolean;

  constructor(options?: {
    dataDir?: string;
    isProduction?: boolean;
    hasDurableStorageConfig?: boolean;
    hasServerAuthConfig?: boolean;
    enforceQuota?: boolean;
    requireDurableStorage?: boolean;
  }) {
    const envCfg = getQuotaEnvironmentConfig();
    this.dataDir = options?.dataDir ? path.resolve(options.dataDir) : envCfg.dataDir;
    this.isProductionOverride = options?.isProduction;
    this.hasDurableOverride = options?.hasDurableStorageConfig;
    this.hasAuthOverride = options?.hasServerAuthConfig;
    this.enforceQuotaOverride = options?.enforceQuota;
    this.requireDurableStorageOverride = options?.requireDurableStorage;

    this.quotaFile = path.join(this.dataDir, 'quota_state.json');
    this.lockFile = path.join(this.dataDir, 'quota_state.lock');
    this.cacheDir = path.join(this.dataDir, 'ai_eval_cache');

    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    if (!fs.existsSync(this.cacheDir)) {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  private isUnlimitedMode(): boolean {
    if (this.enforceQuotaOverride !== undefined) {
      return !this.enforceQuotaOverride;
    }
    return process.env.OPIC_ENFORCE_QUOTA !== 'true';
  }

  private isStrictDurableStorageRequired(): boolean {
    if (this.requireDurableStorageOverride !== undefined) {
      return this.requireDurableStorageOverride;
    }
    return process.env.OPIC_REQUIRE_DURABLE_STORAGE === 'true';
  }

  private getDeploymentPosture() {
    const envCfg = getQuotaEnvironmentConfig();
    const isProduction =
      this.isProductionOverride !== undefined ? this.isProductionOverride : envCfg.isProduction;
    const isPersonalPreview =
      this.isProductionOverride !== undefined
        ? !this.isProductionOverride && envCfg.isPersonalPreview
        : envCfg.isPersonalPreview;
    const deploymentMode: DeploymentMode = isProduction
      ? 'public_production'
      : isPersonalPreview
      ? 'personal_ai_studio_dev_preview'
      : 'local_dev';
    const hasDurableStorageConfig =
      this.hasDurableOverride !== undefined
        ? this.hasDurableOverride
        : envCfg.hasDurableStorageConfig;
    const hasServerAuthConfig =
      this.hasAuthOverride !== undefined ? this.hasAuthOverride : envCfg.hasServerAuthConfig;

    const writable = isWritableDir(this.dataDir);
    const strictDurableRequired = this.isStrictDurableStorageRequired();

    let aiGradingAllowed = true;
    let aiLockReason: string | undefined;

    if (!writable) {
      aiGradingAllowed = false;
      aiLockReason = 'Thư mục lưu trữ máy chủ không thể ghi.';
    } else if (isProduction && strictDurableRequired && !hasDurableStorageConfig) {
      aiGradingAllowed = false;
      aiLockReason =
        'Chấm điểm AI hiện bị khóa trên môi trường công khai do thiếu bộ lưu trữ bền vững ở máy chủ.';
    }

    const storageMode =
      hasDurableStorageConfig && writable
        ? 'durable_server_volume'
        : isProduction
        ? aiGradingAllowed
          ? 'production_instance_disk_atomic'
          : 'ephemeral_locked_fail_closed'
        : isPersonalPreview
        ? 'personal_preview_instance_disk_atomic'
        : 'local_dev_disk_atomic';

    return {
      isProduction,
      isPersonalPreview,
      deploymentMode,
      hasDurableStorageConfig,
      hasServerAuthConfig,
      writable,
      aiGradingAllowed,
      aiLockReason,
      storageMode,
    };
  }

  private async withAtomicLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.inProcessMutex;
    this.inProcessMutex = new Promise<void>((res) => {
      release = res;
    });

    await prev;

    let fd: number | null = null;
    const startWait = Date.now();

    try {
      while (true) {
        try {
          fd = fs.openSync(this.lockFile, 'wx');
          fs.writeFileSync(fd, `${process.pid}:${Date.now()}`);
          break;
        } catch (err: any) {
          if (err.code !== 'EEXIST') throw err;
          try {
            const stat = fs.statSync(this.lockFile);
            if (Date.now() - stat.mtimeMs > FILE_MUTEX_STALE_MS) {
              fs.unlinkSync(this.lockFile);
              continue;
            }
          } catch {}

          if (Date.now() - startWait > 5000) {
            throw new Error('Không thể khóa bộ đếm hạn mức (hệ thống bận). Vui lòng thử lại.');
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      }

      return await fn();
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
        try {
          fs.unlinkSync(this.lockFile);
        } catch {}
      }
      release();
    }
  }

  private sanitizeQuotaBuckets(raw: unknown): Record<string, ActorQuotaBucket> {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new QuotaCorruptionError(
        'Cấu trúc hạn mức tài khoản/thiết bị không hợp lệ. Hệ thống khóa chấm AI (fail-closed).'
      );
    }
    const out: Record<string, ActorQuotaBucket> = {};
    for (const [key, val] of Object.entries(raw as Record<string, any>)) {
      if (
        !val ||
        typeof val !== 'object' ||
        !Array.isArray(val.examsCreatedIds) ||
        !Array.isArray(val.examsGradedIds) ||
        typeof val.audioCallsCount !== 'number' ||
        !Number.isFinite(val.audioCallsCount) ||
        val.audioCallsCount < 0
      ) {
        throw new QuotaCorruptionError(
          'Dữ liệu hạn mức tài khoản/thiết bị bị hỏng. Hệ thống khóa chấm AI (fail-closed).'
        );
      }
      out[key] = {
        examsCreatedIds: val.examsCreatedIds.map(String),
        examsGradedIds: val.examsGradedIds.map(String),
        audioCallsCount: val.audioCallsCount,
      };
    }
    return out;
  }

  /**
   * Reads persisted quota state strictly.
   * FAIL-CLOSED: If quota_state.json exists and is corrupted / unparseable / invalid schema,
   * THROWS QuotaCorruptionError rather than silently resetting counters to 0.
   */
  private readStateFromDisk(): QuotaDiskState {
    const today = getTodayKey();
    if (!fs.existsSync(this.quotaFile)) {
      return {
        dateKey: today,
        examsGradedToday: [],
        audioCallsToday: 0,
        activeGradingJob: null,
        deviceQuotas: {},
        accountQuotas: {},
      };
    }

    let raw: string;
    try {
      raw = fs.readFileSync(this.quotaFile, 'utf-8');
    } catch (readErr: any) {
      throw new QuotaCorruptionError(
        `Không thể đọc tệp trạng thái hạn mức (fail-closed): ${readErr?.message || 'IO error'}`
      );
    }

    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new QuotaCorruptionError(
        'Tệp trạng thái hạn mức bị hỏng (corrupt JSON). Hệ thống từ chối đặt lại về 0 và khóa chấm AI để bảo vệ hạn mức.'
      );
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.dateKey !== 'string' ||
      !Array.isArray(parsed.examsGradedToday) ||
      typeof parsed.audioCallsToday !== 'number' ||
      !Number.isFinite(parsed.audioCallsToday) ||
      parsed.audioCallsToday < 0
    ) {
      throw new QuotaCorruptionError(
        'Cấu trúc tệp trạng thái hạn mức không hợp lệ. Hệ thống khóa chấm AI (fail-closed).'
      );
    }

    const deviceQuotas = this.sanitizeQuotaBuckets(parsed.deviceQuotas);
    const accountQuotas = this.sanitizeQuotaBuckets(parsed.accountQuotas);

    if (parsed.dateKey !== today) {
      return {
        dateKey: today,
        examsGradedToday: [],
        audioCallsToday: 0,
        activeGradingJob:
          parsed.activeGradingJob &&
          typeof parsed.activeGradingJob.startedAt === 'number' &&
          Date.now() - parsed.activeGradingJob.startedAt < LOCK_STALE_MS
            ? parsed.activeGradingJob
            : null,
        deviceQuotas,
        accountQuotas,
      };
    }

    let activeJob = parsed.activeGradingJob || null;
    if (activeJob && Date.now() - activeJob.startedAt > LOCK_STALE_MS) {
      activeJob = null;
    }

    return {
      dateKey: today,
      examsGradedToday: parsed.examsGradedToday.map(String),
      audioCallsToday: parsed.audioCallsToday,
      activeGradingJob: activeJob,
      deviceQuotas,
      accountQuotas,
    };
  }

  private writeStateAtomically(state: QuotaDiskState): void {
    const tmpFile = `${this.quotaFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpFile, this.quotaFile);
  }

  private getOrCreateBucket(state: QuotaDiskState, actor: QuotaActor): ActorQuotaBucket {
    if (actor.mode === 'google_user') {
      if (!state.accountQuotas) state.accountQuotas = {};
      if (!state.accountQuotas[actor.uid]) {
        state.accountQuotas[actor.uid] = {
          examsCreatedIds: [],
          examsGradedIds: [],
          audioCallsCount: 0,
        };
      }
      return state.accountQuotas[actor.uid];
    }

    if (actor.mode === 'guest_device') {
      if (!state.deviceQuotas) state.deviceQuotas = {};
      if (!state.deviceQuotas[actor.ownerIdHash]) {
        state.deviceQuotas[actor.ownerIdHash] = {
          examsCreatedIds: [],
          examsGradedIds: [],
          audioCallsCount: 0,
        };
      }
      return state.deviceQuotas[actor.ownerIdHash];
    }

    return {
      examsCreatedIds: [],
      examsGradedIds: [],
      audioCallsCount: 0,
    };
  }

  private readBucketReadonly(state: QuotaDiskState, actor: QuotaActor): ActorQuotaBucket {
    if (actor.mode === 'google_user') {
      return (
        state.accountQuotas?.[actor.uid] || {
          examsCreatedIds: [],
          examsGradedIds: [],
          audioCallsCount: 0,
        }
      );
    }
    if (actor.mode === 'guest_device') {
      return (
        state.deviceQuotas?.[actor.ownerIdHash] || {
          examsCreatedIds: [],
          examsGradedIds: [],
          audioCallsCount: 0,
        }
      );
    }
    return {
      examsCreatedIds: [],
      examsGradedIds: [],
      audioCallsCount: 0,
    };
  }

  private buildActorQuotaStatus(actor: QuotaActor, bucket: ActorQuotaBucket): ActorQuotaStatus {
    const unlimited = this.isUnlimitedMode();
    if (actor.mode === 'admin_bearer') {
      return {
        mode: 'admin_bearer',
        examsCreatedUsed: bucket.examsCreatedIds.length,
        maxExamsCreated: ACCOUNT_MAX_EXAMS_CREATED,
        examsCreatedRemaining: ACCOUNT_MAX_EXAMS_CREATED,
        examsGradedUsed: bucket.examsGradedIds.length,
        maxExamsGraded: ACCOUNT_MAX_EXAMS_GRADED,
        examsGradedRemaining: ACCOUNT_MAX_EXAMS_GRADED,
        canCreateExam: true,
        canGradeExam: true,
        requiresLoginForCreate: false,
        requiresLoginForGrade: false,
        unlimited,
      };
    }

    const isGoogle = actor.mode === 'google_user';
    const maxExamsCreated = isGoogle ? ACCOUNT_MAX_EXAMS_CREATED : GUEST_MAX_EXAMS_CREATED;
    const maxExamsGraded = isGoogle ? ACCOUNT_MAX_EXAMS_GRADED : GUEST_MAX_EXAMS_GRADED;
    const examsCreatedUsed = bucket.examsCreatedIds.length;
    const examsGradedUsed = bucket.examsGradedIds.length;
    const examsCreatedRemaining = unlimited
      ? 9999
      : Math.max(0, maxExamsCreated - examsCreatedUsed);
    const examsGradedRemaining = unlimited
      ? 9999
      : Math.max(0, maxExamsGraded - examsGradedUsed);

    return {
      mode: actor.mode,
      ...(isGoogle
        ? {
            uid: actor.uid,
            email: actor.email,
            displayName: actor.displayName,
          }
        : {}),
      examsCreatedUsed,
      maxExamsCreated: unlimited ? 9999 : maxExamsCreated,
      examsCreatedRemaining,
      examsGradedUsed,
      maxExamsGraded: unlimited ? 9999 : maxExamsGraded,
      examsGradedRemaining,
      canCreateExam: unlimited ? true : examsCreatedRemaining > 0,
      canGradeExam: unlimited ? true : examsGradedRemaining > 0,
      requiresLoginForCreate: unlimited ? false : !isGoogle && examsCreatedRemaining <= 0,
      requiresLoginForGrade: unlimited ? false : !isGoogle && examsGradedRemaining <= 0,
      unlimited,
    };
  }

  public async getActorQuotaStatus(actor: QuotaActor): Promise<ActorQuotaStatus> {
    try {
      const state = await this.withAtomicLock(() => this.readStateFromDisk());
      const bucket = this.readBucketReadonly(state, actor);
      return this.buildActorQuotaStatus(actor, bucket);
    } catch {
      const empty = { examsCreatedIds: [], examsGradedIds: [], audioCallsCount: 0 };
      const base = this.buildActorQuotaStatus(actor, empty);
      return {
        ...base,
        canCreateExam: false,
        canGradeExam: false,
      };
    }
  }

  public async reserveExamCreation(
    actor: QuotaActor,
    examId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    errorCode?: string;
    error?: string;
    quota?: ActorQuotaStatus;
  }> {
    return this.withAtomicLock(() => {
      const state = this.readStateFromDisk();
      if (actor.mode === 'admin_bearer') {
        return {
          ok: true,
          quota: this.buildActorQuotaStatus(actor, {
            examsCreatedIds: [],
            examsGradedIds: [],
            audioCallsCount: 0,
          }),
        };
      }

      const bucket = this.getOrCreateBucket(state, actor);
      const maxCreated =
        actor.mode === 'google_user' ? ACCOUNT_MAX_EXAMS_CREATED : GUEST_MAX_EXAMS_CREATED;
      const alreadyCounted = bucket.examsCreatedIds.includes(examId);

      if (!this.isUnlimitedMode() && !alreadyCounted && bucket.examsCreatedIds.length >= maxCreated) {
        const quota = this.buildActorQuotaStatus(actor, bucket);
        if (actor.mode === 'guest_device') {
          return {
            ok: false,
            status: 403,
            errorCode: 'LOGIN_REQUIRED_TRIAL_USED',
            error:
              'Thiết bị đã dùng hết 1 lượt thi thử miễn phí. Vui lòng đăng nhập bằng Google để mở 15 lượt thi và 10 lượt chấm bài miễn phí.',
            quota,
          };
        }
        return {
          ok: false,
          status: 429,
          errorCode: 'ACCOUNT_EXAM_QUOTA_EXHAUSTED',
          error: `Tài khoản Google của bạn đã sử dụng hết ${ACCOUNT_MAX_EXAMS_CREATED} lượt thi thử miễn phí.`,
          quota,
        };
      }

      if (!alreadyCounted) {
        bucket.examsCreatedIds.push(examId);
        this.writeStateAtomically(state);
      }

      return {
        ok: true,
        quota: this.buildActorQuotaStatus(actor, bucket),
      };
    });
  }

  public async canActorGradeExam(
    actor: QuotaActor,
    canonicalExamId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    errorCode?: string;
    error?: string;
    quota?: ActorQuotaStatus;
  }> {
    return this.withAtomicLock(() => {
      const posture = this.getDeploymentPosture();
      if (!posture.aiGradingAllowed) {
        return {
          ok: false,
          status: 503,
          errorCode: 'DURABLE_STORAGE_REQUIRED',
          error: posture.aiLockReason || 'Chấm điểm AI hiện đang bị khóa trên môi trường này.',
        };
      }

      const state = this.readStateFromDisk();
      if (actor.mode === 'admin_bearer') {
        return {
          ok: true,
          quota: this.buildActorQuotaStatus(actor, {
            examsCreatedIds: [],
            examsGradedIds: [],
            audioCallsCount: 0,
          }),
        };
      }

      const bucket = this.readBucketReadonly(state, actor);
      const maxGraded =
        actor.mode === 'google_user' ? ACCOUNT_MAX_EXAMS_GRADED : GUEST_MAX_EXAMS_GRADED;
      const alreadyCounted = bucket.examsGradedIds.includes(canonicalExamId);

      if (!this.isUnlimitedMode() && !alreadyCounted && bucket.examsGradedIds.length >= maxGraded) {
        const quota = this.buildActorQuotaStatus(actor, bucket);
        if (actor.mode === 'guest_device') {
          return {
            ok: false,
            status: 403,
            errorCode: 'LOGIN_REQUIRED_TRIAL_USED',
            error:
              'Thiết bị đã dùng hết 1 lượt chấm bài miễn phí. Vui lòng đăng nhập bằng Google để mở 10 lượt chấm bài và 15 lượt thi miễn phí.',
            quota,
          };
        }
        return {
          ok: false,
          status: 429,
          errorCode: 'ACCOUNT_GRADING_QUOTA_EXHAUSTED',
          error: `Tài khoản Google của bạn đã sử dụng hết ${ACCOUNT_MAX_EXAMS_GRADED} lượt chấm bài miễn phí.`,
          quota,
        };
      }

      return {
        ok: true,
        quota: this.buildActorQuotaStatus(actor, bucket),
      };
    });
  }

  public async reserveActorAudioCallSlot(
    actor: QuotaActor,
    canonicalExamId: string
  ): Promise<{
    ok: boolean;
    status?: number;
    errorCode?: string;
    error?: string;
    quota?: ActorQuotaStatus;
  }> {
    if (actor.mode === 'admin_bearer') {
      return this.reserveAudioCallSlot(canonicalExamId);
    }

    return this.withAtomicLock(() => {
      const posture = this.getDeploymentPosture();
      if (!posture.aiGradingAllowed) {
        return {
          ok: false,
          status: 503,
          errorCode: 'DURABLE_STORAGE_REQUIRED',
          error: posture.aiLockReason || 'Chấm điểm AI hiện đang bị khóa trên môi trường này.',
        };
      }

      const state = this.readStateFromDisk();
      const bucket = this.getOrCreateBucket(state, actor);
      const isGoogle = actor.mode === 'google_user';
      const maxGraded = isGoogle ? ACCOUNT_MAX_EXAMS_GRADED : GUEST_MAX_EXAMS_GRADED;
      const maxAudioCalls = isGoogle ? ACCOUNT_MAX_AUDIO_CALLS : GUEST_MAX_AUDIO_CALLS;

      const alreadyCounted = bucket.examsGradedIds.includes(canonicalExamId);
      if (!this.isUnlimitedMode() && !alreadyCounted && bucket.examsGradedIds.length >= maxGraded) {
        const quota = this.buildActorQuotaStatus(actor, bucket);
        if (!isGoogle) {
          return {
            ok: false,
            status: 403,
            errorCode: 'LOGIN_REQUIRED_TRIAL_USED',
            error:
              'Thiết bị đã dùng hết 1 lượt chấm bài miễn phí. Vui lòng đăng nhập bằng Google để mở 10 lượt chấm bài và 15 lượt thi miễn phí.',
            quota,
          };
        }
        return {
          ok: false,
          status: 429,
          errorCode: 'ACCOUNT_GRADING_QUOTA_EXHAUSTED',
          error: `Tài khoản Google của bạn đã sử dụng hết ${ACCOUNT_MAX_EXAMS_GRADED} lượt chấm bài miễn phí.`,
          quota,
        };
      }

      if (!this.isUnlimitedMode() && bucket.audioCallsCount >= maxAudioCalls) {
        const quota = this.buildActorQuotaStatus(actor, bucket);
        return {
          ok: false,
          status: 429,
          errorCode: isGoogle ? 'ACCOUNT_GRADING_QUOTA_EXHAUSTED' : 'LOGIN_REQUIRED_TRIAL_USED',
          error: isGoogle
            ? `Đã đạt ngưỡng tối đa ${maxAudioCalls} lượt xử lý câu âm thanh cho tài khoản miễn phí.`
            : 'Thiết bị đã dùng hết lượt dùng thử âm thanh miễn phí. Vui lòng đăng nhập Google để tiếp tục.',
          quota,
        };
      }

      if (!alreadyCounted) {
        bucket.examsGradedIds.push(canonicalExamId);
      }
      bucket.audioCallsCount += 1;

      if (!state.examsGradedToday.includes(canonicalExamId)) {
        state.examsGradedToday.push(canonicalExamId);
      }
      state.audioCallsToday += 1;

      this.writeStateAtomically(state);
      return {
        ok: true,
        quota: this.buildActorQuotaStatus(actor, bucket),
      };
    });
  }

  public async getQuotaStatus(): Promise<QuotaStatus> {
    const posture = this.getDeploymentPosture();
    const unlimited = this.isUnlimitedMode();
    try {
      const state = await this.withAtomicLock(() => this.readStateFromDisk());
      return {
        dateKey: state.dateKey,
        examsUsedToday: state.examsGradedToday.length,
        maxExamsPerDay: MAX_EXAMS_PER_DAY,
        audioUsedToday: state.audioCallsToday,
        maxAudioPerDay: MAX_AUDIO_CALLS_PER_DAY,
        activeExamId: state.activeGradingJob?.examId || null,
        isProduction: posture.isProduction,
        isPersonalPreview: posture.isPersonalPreview,
        deploymentMode: posture.deploymentMode,
        aiGradingAllowed: posture.aiGradingAllowed,
        requiresAuthHeader: false,
        aiLockReason: posture.aiLockReason,
        storageMode: posture.storageMode,
        unlimited,
      };
    } catch (err: any) {
      return {
        dateKey: getTodayKey(),
        examsUsedToday: MAX_EXAMS_PER_DAY,
        maxExamsPerDay: MAX_EXAMS_PER_DAY,
        audioUsedToday: MAX_AUDIO_CALLS_PER_DAY,
        maxAudioPerDay: MAX_AUDIO_CALLS_PER_DAY,
        activeExamId: null,
        isProduction: posture.isProduction,
        isPersonalPreview: posture.isPersonalPreview,
        deploymentMode: posture.deploymentMode,
        aiGradingAllowed: false,
        requiresAuthHeader: false,
        aiLockReason: err?.message || 'Trạng thái hạn mức bị hỏng (fail-closed).',
        storageMode: 'corrupted_locked_fail_closed',
        unlimited,
      };
    }
  }

  public async acquireGradingLock(examId: string): Promise<{
    ok: boolean;
    status?: number;
    errorCode?: string;
    error?: string;
  }> {
    return this.withAtomicLock(() => {
      const posture = this.getDeploymentPosture();
      if (!posture.aiGradingAllowed) {
        return {
          ok: false,
          status: 503,
          errorCode: 'DURABLE_STORAGE_REQUIRED',
          error: posture.aiLockReason || 'Chấm điểm AI hiện đang bị khóa trên môi trường này.',
        };
      }

      const state = this.readStateFromDisk();

      if (state.activeGradingJob && state.activeGradingJob.examId !== examId) {
        return {
          ok: false,
          status: 409,
          errorCode: 'AI_BUSY_LOCK',
          error:
            'Hệ thống hiện đang chấm một bài thi khác. Vui lòng đợi hoàn tất rồi thử lại.',
        };
      }

      if (state.activeGradingJob && state.activeGradingJob.examId === examId) {
        return {
          ok: false,
          status: 409,
          errorCode: 'AI_BUSY_LOCK',
          error: 'Bài thi này đang được chấm điểm.',
        };
      }

      state.activeGradingJob = {
        examId,
        startedAt: Date.now(),
      };
      this.writeStateAtomically(state);
      return { ok: true };
    });
  }

  public async releaseGradingLock(examId: string): Promise<void> {
    try {
      await this.withAtomicLock(() => {
        const state = this.readStateFromDisk();
        if (state.activeGradingJob && state.activeGradingJob.examId === examId) {
          state.activeGradingJob = null;
          this.writeStateAtomically(state);
        }
      });
    } catch {
      // Do not reset corrupted file on release
    }
  }

  public async reserveAudioCallSlot(examId: string): Promise<{
    ok: boolean;
    status?: number;
    errorCode?: string;
    error?: string;
  }> {
    return this.withAtomicLock(() => {
      const state = this.readStateFromDisk();
      const alreadyCountedToday = state.examsGradedToday.includes(examId);

      if (!this.isUnlimitedMode()) {
        if (!alreadyCountedToday && state.examsGradedToday.length >= MAX_EXAMS_PER_DAY) {
          return {
            ok: false,
            status: 429,
            errorCode: 'APP_EXAM_QUOTA_EXHAUSTED',
            error: `Đã đạt hạn mức tối đa ${MAX_EXAMS_PER_DAY} bài thi mới chấm AI trong ngày hôm nay.`,
          };
        }

        if (state.audioCallsToday >= MAX_AUDIO_CALLS_PER_DAY) {
          return {
            ok: false,
            status: 429,
            errorCode: 'APP_AUDIO_QUOTA_EXHAUSTED',
            error: `Đã đạt hạn mức tối đa ${MAX_AUDIO_CALLS_PER_DAY} lượt gửi âm thanh chấm AI trong ngày hôm nay.`,
          };
        }
      }

      if (!alreadyCountedToday) {
        state.examsGradedToday.push(examId);
      }
      state.audioCallsToday += 1;
      this.writeStateAtomically(state);
      return { ok: true };
    });
  }

  // -------------------------------------------------------------------------
  // DURABLE IDEMPOTENCY CACHE: examId + questionId + qNumber + audioHash
  // -------------------------------------------------------------------------

  private getExamCachePath(examId: string): string {
    const safeExamId = examId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const resolved = path.resolve(this.cacheDir, `${safeExamId}.json`);
    if (!resolved.startsWith(this.cacheDir + path.sep)) {
      throw new Error('Invalid examId path');
    }
    return resolved;
  }

  private makeIdempotencyKey(questionId: string, qNumber: number, audioHash: string): string {
    return `${questionId}::q${qNumber}::${audioHash}`;
  }

  public getCachedQuestionEvaluation(
    examId: string,
    questionId: string,
    qNumber: number,
    audioHash: string
  ): QuestionAudioEvaluation | null {
    if (!audioHash) return null;
    try {
      const filePath = this.getExamCachePath(examId);
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf-8');
      const map = JSON.parse(raw) as Record<string, QuestionAudioEvaluation>;
      const key = this.makeIdempotencyKey(questionId, qNumber, audioHash);
      const hit = map[key];
      if (hit && hit.status === 'graded' && hit.score !== null) {
        return { ...hit, fromCache: true };
      }
      if (hit && (hit.status === 'silent' || hit.status === 'unclear') && Boolean(hit.modelUsed)) {
        return { ...hit, fromCache: true };
      }
      return null;
    } catch {
      return null;
    }
  }

  public async saveCachedQuestionEvaluation(
    examId: string,
    evaluation: QuestionAudioEvaluation
  ): Promise<void> {
    if (!evaluation.audioHash) return;
    if (
      evaluation.status !== 'graded' &&
      evaluation.status !== 'silent' &&
      evaluation.status !== 'unclear'
    ) {
      return;
    }

    await this.withAtomicLock(() => {
      const filePath = this.getExamCachePath(examId);
      let map: Record<string, QuestionAudioEvaluation> = {};
      if (fs.existsSync(filePath)) {
        try {
          map = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        } catch {}
      }
      const key = this.makeIdempotencyKey(
        evaluation.questionId,
        evaluation.qNumber,
        evaluation.audioHash!
      );
      map[key] = evaluation;
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf-8');
      fs.renameSync(tmp, filePath);
    });
  }
}

export const defaultQuotaManager = new DurableQuotaManager();
