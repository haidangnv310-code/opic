/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { parseExcelWorkbookBuffer } from './server/excelEngine';
import { getDefaultQuestionBank, createDefaultWorkbookBuffer } from './server/defaultBank';
import { generateAuthoritativeExamPlan } from './src/utils/opicLogic';
import {
  adaptLegacySurveyProfile,
  validateSurveyV2Payload,
} from './src/utils/surveyOptions';
import {
  saveQuestionBank,
  getCurrentQuestionBank,
  saveSession,
  getSession,
  getRecoveryMapping,
  saveRecoveryMapping,
} from './server/sessionStore';
import { reconstructAuthoritativePlanFromIds } from './server/questionRegistry';
import {
  testGeminiReadiness,
  evaluateSingleQuestionAudio,
  synthesizeEvaSpeechWav,
  buildAggregateReportV2,
  validateAudioPayloadLimits,
  sanitizeErrorMessage,
  AUDIO_GRADING_MODEL,
  GEMINI_CALL_TIMEOUT_MS,
  QuotaExhaustedError,
  GeminiGradingError,
  AudioValidationError,
  GenerateContentFn,
  TtsGenerateFn,
} from './server/geminiService';
import {
  defaultQuotaManager,
  DurableQuotaManager,
  QuotaActor,
  verifyBearerToken,
} from './server/quotaStore';
import {
  resolveFirebaseUserFromAuthHeader,
  VerifiedFirebaseUser,
  VerifyIdTokenFn,
} from './server/firebaseAuth';
import {
  AvailabilityCode,
  DifficultyLevel,
  ExamMode,
  ExamSession,
  QuestionAudioEvaluation,
  SurveyProfile,
} from './src/types/opic';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isDev = process.env.NODE_ENV !== 'production';
const PORT = Number(process.env.PORT) || 3000;
const MAX_EXCEL_BYTES = 10 * 1024 * 1024; // 10 MB

function getOrInitCapabilitySecret(dataDir: string): string {
  const envSecret = (process.env.OPIC_CAPABILITY_SECRET || '').trim();
  if (envSecret) return envSecret;
  const secretFile = path.join(dataDir, 'owner_secret.json');
  try {
    if (fs.existsSync(secretFile)) {
      const parsed = JSON.parse(fs.readFileSync(secretFile, 'utf-8'));
      if (parsed && typeof parsed.secret === 'string' && parsed.secret.length >= 32) {
        return parsed.secret;
      }
    }
  } catch {}
  const newSecret = crypto.randomBytes(32).toString('hex');
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const tmp = `${secretFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ secret: newSecret }), 'utf-8');
    fs.renameSync(tmp, secretFile);
  } catch {}
  return newSecret;
}

const OWNER_CAP_COOKIE_NAME = 'opic_owner_cap';
const LEGACY_EXAM_CAP_COOKIE_NAME = 'opic_exam_cap';
const DEFAULT_GRADE_REQUEST_BUDGET_MS = 30 * 60_000;
const HARD_PER_CALL_CEILING_MS = 30 * 60_000;
const GRADING_CONCURRENCY = 1;

export interface CreateAppOptions {
  dataDir?: string;
  quotaManager?: DurableQuotaManager;
  generateContentFn?: GenerateContentFn;
  ttsGenerateFn?: TtsGenerateFn;
  verifyIdTokenFn?: VerifyIdTokenFn;
  gradeBudgetMs?: number;
  callTimeoutMs?: number;
  capabilitySecret?: string;
}

function makeEmptyEvaluation(
  qNumber: number,
  questionId: string,
  topic: string,
  questionType: string,
  questionText: string,
  status: QuestionAudioEvaluation['status'],
  statusReason: string,
  audioHash?: string
): QuestionAudioEvaluation {
  const isSystemOrInputError = status === 'error' || status === 'quota_blocked';
  return {
    qNumber,
    questionId,
    topic,
    questionType,
    questionText,
    audioHash,
    status,
    statusReason,
    transcript: '',
    score: null,
    dimensions: {
      content: null,
      grammar: null,
      vocabulary: null,
      fluency: null,
      pronunciation: null,
    },
    confidenceNote: isSystemOrInputError
      ? 'Chưa thể hoàn tất đánh giá câu này do lỗi hệ thống hoặc dữ liệu đầu vào.'
      : 'Không đủ dữ liệu âm thanh để đánh giá.',
    criteriaFeedback: {
      content: statusReason,
      grammar: statusReason,
      vocabulary: statusReason,
      fluency: statusReason,
      pronunciation: statusReason,
    },
    grammarCorrections: [],
    suggestedAnswer: '',
    practicalImprovement: isSystemOrInputError
      ? 'Bản ghi của bạn vẫn được giữ lại. Hãy bấm Thử chấm lại để chấm tiếp câu này.'
      : 'Hãy kiểm tra micro và thu âm đầy đủ câu trả lời để AI chấm điểm.',
    priority: 'HIGH',
    evaluatedAt: new Date().toISOString(),
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function sanitizeSessionForClient(session: ExamSession): ExamSession {
  const { capabilityHash: _stripCap, ownerIdHash: _stripOwner, ownerUid: _stripUid, ...safe } = session;
  return safe;
}

function isHttpsRequest(req: express.Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || xfProto === 'https');
}

function setOwnerCapabilityCookie(
  req: express.Request,
  res: express.Response,
  cookieValue: string
): void {
  const parts = [
    `${OWNER_CAP_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
    'Max-Age=2592000',
    'Path=/',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    // Required for HTTPS third-party embedded previews (e.g. AI Studio iframe)
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifySameOriginForMutation(req: express.Request): {
  ok: boolean;
  errorCode?: string;
  error?: string;
} {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      errorCode: 'CSRF_CROSS_SITE_BLOCKED',
      error: 'Yêu cầu từ nguồn chéo không hợp lệ đã bị chặn.',
    };
  }

  const allowedHosts = new Set<string>();
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (rawHost) allowedHosts.add(rawHost);

  const serverAppUrl = (process.env.APP_URL || '').trim();
  if (serverAppUrl) {
    try {
      allowedHosts.add(new URL(serverAppUrl).host.toLowerCase());
    } catch {
      // ignore invalid APP_URL
    }
  }

  const originHeader = String(req.headers.origin || '').trim();
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
        return {
          ok: false,
          errorCode: 'CSRF_ORIGIN_MISMATCH',
          error: 'Origin của yêu cầu không khớp với máy chủ OPIc Lab.',
        };
      }
    } catch {
      return {
        ok: false,
        errorCode: 'CSRF_ORIGIN_INVALID',
        error: 'Origin header không hợp lệ.',
      };
    }
  }

  return { ok: true };
}

export function createApp(options?: CreateAppOptions): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  const customDataDir = options?.dataDir ? path.resolve(options.dataDir) : undefined;
  const actualDataDir = customDataDir || path.resolve(process.cwd(), 'data');
  const quotaManager = options?.quotaManager || defaultQuotaManager;
  const generateContentFn = options?.generateContentFn;
  const gradeBudgetMs = options?.gradeBudgetMs ?? DEFAULT_GRADE_REQUEST_BUDGET_MS;
  const capSecret = options?.capabilitySecret || getOrInitCapabilitySecret(actualDataDir);

  const sessionMutexes = new Map<string, Promise<void>>();
  async function withSessionMutex<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = sessionMutexes.get(sessionId) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const chained = prev.then(
      () => next,
      () => next
    );
    sessionMutexes.set(sessionId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sessionMutexes.get(sessionId) === chained) {
        sessionMutexes.delete(sessionId);
      }
    }
  }

  const inFlightQuestionJobs = new Map<
    string,
    Promise<{
      cached: boolean;
      evaluation: QuestionAudioEvaluation;
    }>
  >();

  // Middleware: bounded JSON limit for 15-question audio grading batches
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  const publicDir = path.resolve(__dirname, 'public');
  app.use(express.static(publicDir));

  // Block any direct access to data files, owner_secret.json, or backend storage files
  app.use((req, res, next) => {
    const rawUrl = req.path || '';
    const lower = rawUrl.toLowerCase();
    if (
      lower.includes('owner_secret') ||
      lower.includes('/data/') ||
      lower.startsWith('/data') ||
      lower.includes('quota_state') ||
      (lower.endsWith('.json') && !lower.startsWith('/api/'))
    ) {
      return res.status(403).json({ error: 'Truy cập bị từ chối.' });
    }
    next();
  });

  // Ensure default question bank is loaded and updated when schema evolves
  {
    const defaultBank = getDefaultQuestionBank();
    const existing = getCurrentQuestionBank(customDataDir);
    if (
      !existing ||
      (existing.fileName === 'Full_Question_list.xlsx' &&
        (existing.fileHash !== defaultBank.fileHash ||
          existing.totalQuestions !== defaultBank.totalQuestions))
    ) {
      try {
        saveQuestionBank(defaultBank, customDataDir);
        if (!customDataDir) {
          console.log(
            `[Init] Loaded default question bank: ${defaultBank.totalQuestions} questions, ${defaultBank.comboTopics.length} Combo topics.`
          );
        }
      } catch (err) {
        console.error('[Init] Error creating default question bank:', sanitizeErrorMessage(err));
      }
    }
  }

  function makeOwnerToken(ownerId: string): string {
    const sig = crypto.createHmac('sha256', capSecret).update(ownerId).digest('hex');
    return `${ownerId}.${sig}`;
  }

  function verifyOwnerToken(rawToken: string | undefined): { valid: true; ownerId: string } | { valid: false } {
    if (!rawToken) return { valid: false };
    const dotIdx = rawToken.indexOf('.');
    if (dotIdx <= 0) return { valid: false };
    const ownerId = rawToken.slice(0, dotIdx);
    const sigHex = rawToken.slice(dotIdx + 1);
    if (!/^[a-f0-9]{32}$/.test(ownerId) || !/^[a-f0-9]{64}$/.test(sigHex)) {
      return { valid: false };
    }
    const expectedHex = crypto.createHmac('sha256', capSecret).update(ownerId).digest('hex');
    const a = Buffer.from(sigHex, 'utf-8');
    const b = Buffer.from(expectedHex, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false };
    }
    return { valid: true, ownerId };
  }

  function ensureOwnerCapability(
    req: express.Request,
    res: express.Response
  ): { ownerId: string; ownerIdHash: string; token: string } {
    const cookies = parseCookies(req.headers.cookie);
    const verified = verifyOwnerToken(cookies[OWNER_CAP_COOKIE_NAME]);
    if (verified.valid) {
      return {
        ownerId: verified.ownerId,
        ownerIdHash: sha256Hex(verified.ownerId),
        token: cookies[OWNER_CAP_COOKIE_NAME],
      };
    }

    const ownerId = crypto.randomBytes(16).toString('hex');
    const token = makeOwnerToken(ownerId);
    setOwnerCapabilityCookie(req, res, token);
    return {
      ownerId,
      ownerIdHash: sha256Hex(ownerId),
      token,
    };
  }

  async function resolveRequestActor(
    req: express.Request,
    res: express.Response,
    mintCookieIfMissing = true
  ): Promise<
    | {
        ok: true;
        actor: QuotaActor;
        ownerIdHash: string;
        user?: VerifiedFirebaseUser;
      }
    | { ok: false; status: number; errorCode: string; error: string }
  > {
    const authRes = await resolveFirebaseUserFromAuthHeader(
      req.headers.authorization,
      options?.verifyIdTokenFn
    );

    if (authRes.status === 'invalid') {
      return {
        ok: false,
        status: 401,
        errorCode: 'FIREBASE_AUTH_INVALID',
        error: authRes.error,
      };
    }

    const cookies = parseCookies(req.headers.cookie);
    const verifiedCookie = verifyOwnerToken(cookies[OWNER_CAP_COOKIE_NAME]);
    let ownerIdHash = '';
    if (verifiedCookie.valid) {
      ownerIdHash = sha256Hex(verifiedCookie.ownerId);
    } else if (mintCookieIfMissing) {
      ownerIdHash = ensureOwnerCapability(req, res).ownerIdHash;
    }

    if (authRes.status === 'admin_bearer') {
      return {
        ok: true,
        actor: { mode: 'admin_bearer' },
        ownerIdHash,
      };
    }

    if (authRes.status === 'authenticated') {
      return {
        ok: true,
        actor: {
          mode: 'google_user',
          uid: authRes.user.uid,
          email: authRes.user.email,
          displayName: authRes.user.displayName,
        },
        ownerIdHash,
        user: authRes.user,
      };
    }

    if (!ownerIdHash) {
      ownerIdHash = ensureOwnerCapability(req, res).ownerIdHash;
    }

    return {
      ok: true,
      actor: { mode: 'guest_device', ownerIdHash },
      ownerIdHash,
    };
  }

  function verifyExamCapability(
    req: express.Request,
    session: ExamSession,
    verifiedUser?: VerifiedFirebaseUser
  ): boolean {
    // 1. Optional server Bearer token (headless / automated admin runs)
    if (verifyBearerToken(req.headers.authorization)) {
      return true;
    }

    // 2. Verified Google account UID matches session ownerUid
    if (verifiedUser?.uid && session.ownerUid && verifiedUser.uid === session.ownerUid) {
      return true;
    }

    const cookies = parseCookies(req.headers.cookie);

    // 3. Multi-exam anonymous device owner capability cookie (never overwritten across exams)
    const ownerAuth = verifyOwnerToken(cookies[OWNER_CAP_COOKIE_NAME]);
    if (ownerAuth.valid && session.ownerIdHash) {
      const providedOwnerHash = sha256Hex(ownerAuth.ownerId);
      const a = Buffer.from(providedOwnerHash, 'utf-8');
      const b = Buffer.from(session.ownerIdHash, 'utf-8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }

    // 4. Backward-compatible check for sessions that still hold legacy single-exam capabilityHash
    if (session.capabilityHash) {
      const rawCookie = cookies[LEGACY_EXAM_CAP_COOKIE_NAME];
      if (!rawCookie) return false;
      const dotIdx = rawCookie.indexOf('.');
      if (dotIdx <= 0) return false;
      const cookieSessionId = rawCookie.slice(0, dotIdx);
      const cookieSecret = rawCookie.slice(dotIdx + 1);
      if (cookieSessionId !== session.sessionId || !cookieSecret) {
        return false;
      }
      const providedHash = sha256Hex(cookieSecret);
      const a = Buffer.from(providedHash, 'utf-8');
      const b = Buffer.from(session.capabilityHash, 'utf-8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }

    return false;
  }

  // -------------------------------------------------------------------------
  // API ROUTES
  // -------------------------------------------------------------------------

  // 1. Passive Health & Config Status (ZERO outbound Gemini API calls)
  app.get('/api/health', async (_req, res) => {
    const [readiness, quotaStatus] = await Promise.all([
      testGeminiReadiness(),
      quotaManager.getQuotaStatus(),
    ]);
    const bank = getCurrentQuestionBank(customDataDir);
    const bankLoaded = Boolean(bank && bank.totalQuestions > 0);
    const isCorrupted = quotaStatus.storageMode === 'corrupted_locked_fail_closed';
    const isUnlimited = Boolean(quotaStatus.unlimited);
    const examQuotaExhausted = !isUnlimited && quotaStatus.examsUsedToday >= quotaStatus.maxExamsPerDay;
    const audioQuotaExhausted = !isUnlimited && quotaStatus.audioUsedToday >= quotaStatus.maxAudioPerDay;

    let availabilityCode: AvailabilityCode = 'READY';
    let effectiveMessage = readiness.message;

    if (!quotaStatus.aiGradingAllowed) {
      availabilityCode = isCorrupted ? 'QUOTA_STATE_CORRUPTED' : 'DURABLE_STORAGE_REQUIRED';
      effectiveMessage =
        quotaStatus.aiLockReason ||
        (isCorrupted
          ? 'Bộ đếm hạn mức trên máy chủ bị lỗi dữ liệu nên tạm khóa chấm AI.'
          : 'Chấm điểm AI hiện bị khóa trên môi trường công khai do thiếu bộ lưu trữ bền vững ở máy chủ.');
    } else if (!readiness.hasGeminiKey) {
      availabilityCode = 'MISSING_API_KEY';
      effectiveMessage = readiness.message;
    } else if (!bankLoaded) {
      availabilityCode = 'BANK_UNAVAILABLE';
      effectiveMessage = 'Ngân hàng câu hỏi hiện chưa sẵn sàng trên máy chủ.';
    } else if (audioQuotaExhausted) {
      availabilityCode = 'APP_AUDIO_QUOTA_EXHAUSTED';
      effectiveMessage = `Đã đạt hạn mức tối đa ${quotaStatus.maxAudioPerDay} lượt âm thanh chấm AI trong ngày hôm nay.`;
    } else if (examQuotaExhausted) {
      availabilityCode = 'APP_EXAM_QUOTA_EXHAUSTED';
      effectiveMessage = `Đã đạt hạn mức tối đa ${quotaStatus.maxExamsPerDay} bài thi mới chấm AI trong ngày hôm nay (các bài đã tính lượt trong ngày vẫn có thể chấm tiếp phần còn thiếu nếu còn lượt âm thanh).`;
    }

    const effectiveReady =
      readiness.ready &&
      readiness.hasGeminiKey &&
      quotaStatus.aiGradingAllowed &&
      bankLoaded &&
      !audioQuotaExhausted &&
      !examQuotaExhausted;

    res.json({
      ...readiness,
      ready: effectiveReady,
      availabilityCode,
      unlimited: isUnlimited,
      message: effectiveMessage,
      bankLoaded,
      quotaStatus,
      currentBankSummary: bank
        ? {
            fileName: bank.fileName,
            totalQuestions: bank.totalQuestions,
            comboTopicCount: bank.comboTopics.length,
            hash: bank.fileHash,
          }
        : undefined,
    });
  });

  // 1b. Actor Quota Status (Authoritative per-device 1-trial or per-Google-account 15-exam/10-grade quota)
  app.get('/api/auth/quota', async (req, res) => {
    const resolved = await resolveRequestActor(req, res, true);
    if (resolved.ok === false) {
      return res.status(resolved.status).json({
        error: resolved.error,
        errorCode: resolved.errorCode,
        httpStatus: resolved.status,
      });
    }
    const quota = await quotaManager.getActorQuotaStatus(resolved.actor);
    return res.json({
      success: true,
      quota,
    });
  });

  // 2. Question Bank: Get Current (read-only metadata)
  app.get('/api/question-bank/current', (_req, res) => {
    const bank = getCurrentQuestionBank(customDataDir);
    if (!bank) {
      return res.status(404).json({ error: 'Chưa có ngân hàng câu hỏi nào được tải.' });
    }
    res.json(bank);
  });

  // 3. Question Bank: Upload Excel File (protected if in production unless admin Bearer provided)
  app.post('/api/question-bank/upload', async (req, res) => {
    const posture = await quotaManager.getQuotaStatus();
    if (posture.isProduction && !verifyBearerToken(req.headers.authorization)) {
      return res.status(403).json({
        error: 'Thao tác tải lên ngân hàng câu hỏi không khả dụng trên phiên thí sinh công khai.',
      });
    }

    try {
      const { fileBase64, fileName } = req.body;
      if (!fileBase64 || typeof fileBase64 !== 'string') {
        return res.status(400).json({ error: 'Thiếu dữ liệu tệp (fileBase64).' });
      }

      const safeFileName = String(fileName || 'Full_Question_list.xlsx').trim();
      if (!/\.(xlsx|xls)$/i.test(safeFileName)) {
        return res.status(400).json({
          error: 'Sai loại tệp. Chỉ chấp nhận tệp bảng tính Excel (.xlsx hoặc .xls).',
        });
      }

      const buffer = Buffer.from(fileBase64, 'base64');
      if (buffer.byteLength === 0) {
        return res.status(400).json({ error: 'Tệp Excel trống.' });
      }
      if (buffer.byteLength > MAX_EXCEL_BYTES) {
        return res.status(413).json({
          error: `Tệp Excel vượt quá kích thước cho phép (${(buffer.byteLength / (1024 * 1024)).toFixed(2)} MB > 10 MB).`,
        });
      }

      const parsedBank = parseExcelWorkbookBuffer(buffer, safeFileName);
      saveQuestionBank(parsedBank, customDataDir);

      res.json({
        success: true,
        message: `Đã nhập thành công ${parsedBank.totalQuestions} câu hỏi từ ${parsedBank.fileName}!`,
        bank: parsedBank,
      });
    } catch (err: any) {
      console.error('[Upload Error]', sanitizeErrorMessage(err));
      res.status(400).json({ error: sanitizeErrorMessage(err) || 'Lỗi xử lý tệp Excel.' });
    }
  });

  // 4. Download Sample / Default Excel file
  app.get('/api/question-bank/sample', (_req, res) => {
    try {
      const buffer = createDefaultWorkbookBuffer();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', 'attachment; filename="Full_Question_list.xlsx"');
      res.send(buffer);
    } catch {
      res.status(500).json({ error: 'Lỗi tạo tệp mẫu.' });
    }
  });

  // 5. Exam: Generate 15-Question Plan & Enforce Guest (1) / Google Account (15) Creation Quota
  app.post('/api/exam/generate-plan', async (req, res) => {
    const csrfCheck = verifySameOriginForMutation(req);
    if (!csrfCheck.ok) {
      return res.status(403).json({
        error: csrfCheck.error,
        errorCode: csrfCheck.errorCode,
        httpStatus: 403,
      });
    }

    try {
      const body = req.body || {};
      const bank = getCurrentQuestionBank(customDataDir);

      if (!bank) {
        return res.status(500).json({
          error: 'Ngân hàng câu hỏi hiện chưa sẵn sàng trên máy chủ.',
          errorCode: 'BANK_UNAVAILABLE',
          httpStatus: 500,
        });
      }

      let effectiveSurveyProfile: SurveyProfile | undefined = body.surveyProfile;
      if (effectiveSurveyProfile) {
        const rawAny = effectiveSurveyProfile as any;
        const isV2Shape =
          rawAny.surveyVersion === 2 ||
          'part1Work' in rawAny ||
          'part2Education' in rawAny ||
          'part3Living' in rawAny ||
          'part4Selections' in rawAny ||
          'part5Topics' in rawAny ||
          (!rawAny.workStatus && !Array.isArray(rawAny.hobbies));

        if (isV2Shape) {
          const mergedCandidate = {
            ...rawAny,
            difficulty: rawAny.difficulty ?? body.difficulty,
            timerSeconds: rawAny.timerSeconds ?? body.timerSeconds,
            recentQuestionIds: rawAny.recentQuestionIds ?? body.recentQuestionIds,
          };
          const v2Res = validateSurveyV2Payload(mergedCandidate);
          if (v2Res.ok === false) {
            return res.status(400).json({
              error: v2Res.error,
              errorCode: v2Res.errorCode,
              httpStatus: 400,
            });
          }
          effectiveSurveyProfile = v2Res.normalized;
        } else {
          effectiveSurveyProfile = adaptLegacySurveyProfile(effectiveSurveyProfile);
        }
      }

      const rawDifficulty = Number(body.difficulty ?? effectiveSurveyProfile?.difficulty ?? 4);
      const difficulty = (
        rawDifficulty >= 1 && rawDifficulty <= 6 ? Math.round(rawDifficulty) : 4
      ) as DifficultyLevel;

      let normalizedCap: 'slot_60_90_120' | '60s' | '90s' | '120s' = 'slot_60_90_120';
      let timerVal: 60 | 90 | 'slot_60_90_120' = 'slot_60_90_120';
      if (
        body.practiceCapPreference === '60s' ||
        body.timerSeconds === 60 ||
        effectiveSurveyProfile?.timerSeconds === 60
      ) {
        normalizedCap = '60s';
        timerVal = 60;
      } else if (
        body.practiceCapPreference === '90s' ||
        body.timerSeconds === 90 ||
        effectiveSurveyProfile?.timerSeconds === 90
      ) {
        normalizedCap = '90s';
        timerVal = 90;
      }

      if (effectiveSurveyProfile) {
        effectiveSurveyProfile = {
          ...effectiveSurveyProfile,
          difficulty,
          timerSeconds: timerVal,
        };
      }

      const mode: ExamMode = effectiveSurveyProfile
        ? 'SURVEY'
        : body.mode === 'TOPIC_SELECTION'
        ? 'TOPIC_SELECTION'
        : 'RANDOM';

      const selectedTopics: string[] = Array.isArray(body.selectedTopics) ? body.selectedTopics : [];
      const recentQuestionIds: string[] = Array.isArray(body.recentQuestionIds)
        ? body.recentQuestionIds.map(String).slice(0, 120)
        : Array.isArray(effectiveSurveyProfile?.recentQuestionIds)
        ? effectiveSurveyProfile!.recentQuestionIds.map(String).slice(0, 120)
        : [];

      const seed = body.seed ?? crypto.randomBytes(8).toString('hex');

      const resolvedActor = await resolveRequestActor(req, res, true);
      if (resolvedActor.ok === false) {
        return res.status(resolvedActor.status).json({
          error: resolvedActor.error,
          errorCode: resolvedActor.errorCode,
          httpStatus: resolvedActor.status,
        });
      }

      const plan = generateAuthoritativeExamPlan(bank, mode, selectedTopics, normalizedCap, {
        difficulty,
        surveyProfile: effectiveSurveyProfile,
        recentQuestionIds,
        seed,
      });

      const examQuotaRes = await quotaManager.reserveExamCreation(resolvedActor.actor, plan.id);
      if (!examQuotaRes.ok) {
        return res.status(examQuotaRes.status || 403).json({
          error: examQuotaRes.error || 'Đã hết lượt tạo đề thi miễn phí.',
          errorCode: examQuotaRes.errorCode || 'LOGIN_REQUIRED_TRIAL_USED',
          httpStatus: examQuotaRes.status || 403,
          quota: examQuotaRes.quota,
        });
      }

      const session: ExamSession = {
        sessionId: plan.id,
        plan,
        surveyProfile: effectiveSurveyProfile,
        practiceCapPreference: normalizedCap,
        currentQIndex: 0,
        answers: {},
        status: 'in_progress',
        ownerIdHash: resolvedActor.ownerIdHash,
        ...(resolvedActor.user?.uid ? { ownerUid: resolvedActor.user.uid } : {}),
        consentAcceptedAt: body.consentAccepted === true ? new Date().toISOString() : undefined,
        storageLocationNote: 'Dữ liệu bài thi và bản ghi âm được lưu trên thiết bị qua IndexedDB.',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      saveSession(session, customDataDir);

      res.json({
        success: true,
        session: sanitizeSessionForClient(session),
        quota: examQuotaRes.quota,
      });
    } catch (err: any) {
      console.error('[Exam Plan Error]', sanitizeErrorMessage(err));
      res.status(400).json({
        error: sanitizeErrorMessage(err) || 'Lỗi tạo đề thi.',
        errorCode: 'PLAN_GENERATION_FAILED',
        httpStatus: 400,
      });
    }
  });

  // 5b. Exam: Authoritative Device-Backed Session Recovery (CSRF-Protected, No Quota Cost, Idempotent Reuse)
  app.post('/api/exam/recover-session', async (req, res) => {
    const csrfCheck = verifySameOriginForMutation(req);
    if (!csrfCheck.ok) {
      return res.status(403).json({
        error: csrfCheck.error,
        errorCode: csrfCheck.errorCode,
        httpStatus: 403,
      });
    }

    const body = req.body || {};
    const rawLocalExamId = typeof body.localExamId === 'string' ? body.localExamId.trim() : '';
    if (!rawLocalExamId || !/^[a-zA-Z0-9_-]{3,100}$/.test(rawLocalExamId)) {
      return res.status(400).json({
        error: 'Thiếu hoặc sai định dạng mã bài thi trên thiết bị (localExamId).',
        errorCode: 'INVALID_LOCAL_EXAM_ID',
        httpStatus: 400,
      });
    }

    const rawExistingMapping =
      typeof body.existingGradingSessionId === 'string' ? body.existingGradingSessionId.trim() : '';
    const existingMapping = /^[a-zA-Z0-9_-]{3,100}$/.test(rawExistingMapping)
      ? rawExistingMapping
      : '';

    // Always verify 15 unique questionIds strictly against server banks BEFORE creating or reusing a session
    const activeBank = getCurrentQuestionBank(customDataDir);
    const provisionalId = `rec_${crypto.randomBytes(6).toString('hex')}_${Date.now().toString(36)}`;
    const reconstructed = reconstructAuthoritativePlanFromIds({
      gradingSessionId: provisionalId,
      questionIds: body.questionIds,
      q1PromptFingerprint: body.q1PromptFingerprint,
      practiceCapPreference: body.practiceCapPreference,
      timerSeconds: body.timerSeconds,
      activeBank,
    });

    if (reconstructed.ok === false) {
      return res.status(reconstructed.status).json({
        error: reconstructed.error,
        errorCode: reconstructed.errorCode,
        httpStatus: reconstructed.status,
        missingQuestionIds: reconstructed.missingQuestionIds,
      });
    }

    const resolvedActor = await resolveRequestActor(req, res, true);
    if (resolvedActor.ok === false) {
      return res.status(resolvedActor.status).json({
        error: resolvedActor.error,
        errorCode: resolvedActor.errorCode,
        httpStatus: resolvedActor.status,
      });
    }

    const ownerIdHash = resolvedActor.ownerIdHash;
    const ownerUid = resolvedActor.user?.uid;
    const expectedIds = body.questionIds as string[];

    const matchesOwnedSession = (sess: ExamSession | null): sess is ExamSession => {
      if (!sess || !sess.plan || !Array.isArray(sess.plan.items)) return false;
      let ownerMatch = false;
      if (ownerUid && sess.ownerUid && sess.ownerUid === ownerUid) {
        ownerMatch = true;
      } else if (sess.ownerIdHash && ownerIdHash) {
        const a = Buffer.from(sess.ownerIdHash, 'utf-8');
        const b = Buffer.from(ownerIdHash, 'utf-8');
        ownerMatch = a.length === b.length && crypto.timingSafeEqual(a, b);
      }
      if (!ownerMatch) return false;
      if (sess.plan.items.length !== 15) return false;
      return sess.plan.items.every((it, idx) => it.question.id === expectedIds[idx]);
    };

    // Idempotent reuse priority:
    // 1) Caller's previously mapped gradingSessionId
    // 2) Original localExamId if already owned by this device/account
    // 3) Server recovery index for (ownerIdHash, localExamId)
    let candidateSession: ExamSession | null = null;
    if (existingMapping) {
      const s = getSession(existingMapping, customDataDir);
      if (matchesOwnedSession(s)) candidateSession = s;
    }
    if (!candidateSession) {
      const sLocal = getSession(rawLocalExamId, customDataDir);
      if (matchesOwnedSession(sLocal)) candidateSession = sLocal;
    }
    if (!candidateSession && ownerIdHash) {
      const indexedId = getRecoveryMapping(ownerIdHash, rawLocalExamId, customDataDir);
      if (indexedId) {
        const sIdx = getSession(indexedId, customDataDir);
        if (matchesOwnedSession(sIdx)) candidateSession = sIdx;
      }
    }

    if (candidateSession) {
      if (ownerIdHash) {
        saveRecoveryMapping(ownerIdHash, rawLocalExamId, candidateSession.sessionId, customDataDir);
      }
      return res.json({
        success: true,
        reused: true,
        httpStatus: 200,
        localExamId: rawLocalExamId,
        gradingSessionId: candidateSession.sessionId,
        session: sanitizeSessionForClient(candidateSession),
      });
    }

    const nowIso = new Date().toISOString();
    const recoveredSession: ExamSession = {
      sessionId: provisionalId,
      plan: reconstructed.plan,
      practiceCapPreference: reconstructed.practiceCapPreference,
      currentQIndex: 0,
      answers: {},
      status: 'completed',
      ownerIdHash,
      ...(ownerUid ? { ownerUid } : {}),
      recoveredFromLocalExamId: rawLocalExamId,
      consentAcceptedAt: body.consentAccepted === true ? nowIso : undefined,
      storageLocationNote: 'Phiên chấm khôi phục từ câu hỏi chuẩn trên máy chủ và bản thu trên thiết bị.',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    saveSession(recoveredSession, customDataDir);
    if (ownerIdHash) {
      saveRecoveryMapping(ownerIdHash, rawLocalExamId, recoveredSession.sessionId, customDataDir);
    }

    return res.json({
      success: true,
      reused: false,
      httpStatus: 200,
      localExamId: rawLocalExamId,
      gradingSessionId: recoveredSession.sessionId,
      session: sanitizeSessionForClient(recoveredSession),
    });
  });

  // 6. Server-side Female English TTS Fallback for Mobile/Android Browsers
  app.post('/api/exam/tts', async (req, res) => {
    const csrfCheck = verifySameOriginForMutation(req);
    if (!csrfCheck.ok) {
      return res.status(403).json({
        error: csrfCheck.error,
        errorCode: csrfCheck.errorCode,
        httpStatus: 403,
      });
    }

    const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
    try {
      const ttsResult = await synthesizeEvaSpeechWav(rawText, {
        dataDir: actualDataDir,
        ttsGenerateFn: options?.ttsGenerateFn,
      });
      return res.json({
        success: true,
        ...ttsResult,
      });
    } catch (err: any) {
      if (err instanceof AudioValidationError) {
        return res.status(400).json({ error: err.message, errorCode: err.errorCode, httpStatus: 400 });
      }
      if (err instanceof GeminiGradingError) {
        return res.status(err.status).json({ error: err.message, errorCode: err.errorCode, httpStatus: err.status });
      }
      return res.status(503).json({
        error: sanitizeErrorMessage(err) || 'Không thể tạo giọng đọc Eva lúc này.',
        errorCode: 'AI_UPSTREAM_BUSY',
        httpStatus: 503,
      });
    }
  });

  // Legacy disabled background transcription endpoint
  app.post('/api/exam/transcribe', (_req, res) => {
    return res.status(410).json({
      error: 'Tính năng chuyển chữ từng câu không sử dụng.',
    });
  });

  // 7a. Exam: Background Per-Question Direct Audio Evaluation (Single-call transcript + score, Idempotent & Coalesced)
  app.post('/api/exam/grade-question', async (req, res) => {
    const csrfCheck = verifySameOriginForMutation(req);
    if (!csrfCheck.ok) {
      return res.status(403).json({
        error: csrfCheck.error,
        errorCode: csrfCheck.errorCode,
        httpStatus: 403,
      });
    }

    const {
      sessionId,
      qNumber,
      questionId,
      recordingId,
      audioBase64,
      mimeType,
      durationMs,
      byteSize,
      waveformPeaks,
      consentAccepted,
    } = req.body || {};

    const quotaStatusBefore = await quotaManager.getQuotaStatus();
    if (!quotaStatusBefore.aiGradingAllowed) {
      const isCorrupted = quotaStatusBefore.storageMode === 'corrupted_locked_fail_closed';
      return res.status(503).json({
        error: isCorrupted
          ? 'Bộ đếm hạn mức trên máy chủ bị lỗi dữ liệu nên tạm khóa chấm AI.'
          : 'Môi trường công khai yêu cầu cấu hình lưu trữ bền vững trước khi chấm AI.',
        errorCode: isCorrupted ? 'QUOTA_STATE_CORRUPTED' : 'DURABLE_STORAGE_REQUIRED',
        httpStatus: 503,
      });
    }

    if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
      return res.status(503).json({
        error: 'Thiếu cấu hình khóa AI (GEMINI_API_KEY) trên máy chủ. Bản ghi của bạn đã được giữ lại.',
        errorCode: 'MISSING_API_KEY',
        httpStatus: 503,
      });
    }

    if (consentAccepted !== true) {
      return res.status(400).json({
        error: 'Cần xác nhận đồng ý gửi âm thanh để chấm điểm.',
        errorCode: 'CONSENT_REQUIRED',
        httpStatus: 400,
      });
    }

    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({
        error: 'Thiếu mã phiên bài thi (sessionId).',
        errorCode: 'INVALID_SESSION_ID',
        httpStatus: 400,
      });
    }

    if (typeof qNumber !== 'number' || !Number.isInteger(qNumber) || qNumber < 1 || qNumber > 15) {
      return res.status(400).json({
        error: 'Số thứ tự câu hỏi (qNumber) không hợp lệ.',
        errorCode: 'INVALID_QNUMBER',
        httpStatus: 400,
      });
    }

    const resolvedActor = await resolveRequestActor(req, res, false);
    if (resolvedActor.ok === false) {
      return res.status(resolvedActor.status).json({
        error: resolvedActor.error,
        errorCode: resolvedActor.errorCode,
        httpStatus: resolvedActor.status,
      });
    }

    const initialSession = getSession(sessionId, customDataDir);
    if (
      !initialSession ||
      !initialSession.plan ||
      !Array.isArray(initialSession.plan.items) ||
      initialSession.plan.items.length !== 15
    ) {
      return res.status(404).json({
        error: 'Không tìm thấy phiên bài thi trên máy chủ. Bản ghi trên thiết bị vẫn được giữ nguyên.',
        errorCode: 'SESSION_NOT_FOUND',
        httpStatus: 404,
      });
    }

    if (!verifyExamCapability(req, initialSession, resolvedActor.user)) {
      return res.status(401).json({
        error: 'Phiên xác thực bài thi chưa hợp lệ hoặc đã hết hạn. Bản ghi trên thiết bị vẫn được giữ nguyên.',
        errorCode: 'AUTH_CAPABILITY_INVALID',
        httpStatus: 401,
      });
    }

    const canonicalExamId = initialSession.recoveredFromLocalExamId || initialSession.sessionId;
    const canGradeRes = await quotaManager.canActorGradeExam(resolvedActor.actor, canonicalExamId);
    if (!canGradeRes.ok) {
      return res.status(canGradeRes.status || 403).json({
        error: canGradeRes.error || 'Đã hết lượt chấm bài miễn phí.',
        errorCode: canGradeRes.errorCode || 'LOGIN_REQUIRED_TRIAL_USED',
        httpStatus: canGradeRes.status || 403,
        quota: canGradeRes.quota,
      });
    }

    const planItem = initialSession.plan.items.find((it) => it.qNumber === qNumber);
    if (!planItem || !planItem.question?.id) {
      return res.status(400).json({
        error: `Không tìm thấy câu Q${qNumber} trong kế hoạch đề thi.`,
        errorCode: 'INVALID_PLAN',
        httpStatus: 400,
      });
    }

    const expectedQuestionId = planItem.question.id;
    if (typeof questionId === 'string' && questionId && questionId !== expectedQuestionId) {
      return res.status(400).json({
        error: `Sai khớp mã câu hỏi tại Q${qNumber}.`,
        errorCode: 'QUESTION_ID_MISMATCH',
        httpStatus: 400,
      });
    }

    const rawBase64 = typeof audioBase64 === 'string' ? audioBase64.trim() : '';
    const numDurationMs = typeof durationMs === 'number' ? durationMs : 0;
    const rawMime = typeof mimeType === 'string' ? mimeType : '';

    if (!rawBase64 || numDurationMs < 400) {
      const noAudioEval = makeEmptyEvaluation(
        qNumber,
        expectedQuestionId,
        planItem.topic,
        planItem.question.questionTypes || planItem.roleLabel,
        planItem.question.question,
        'no_audio',
        'Không có bản ghi âm hợp lệ.'
      );
      await withSessionMutex(sessionId, async () => {
        const latest = getSession(sessionId, customDataDir);
        if (latest) {
          if (!latest.partialEvaluations) latest.partialEvaluations = {};
          latest.partialEvaluations[qNumber] = noAudioEval;
          latest.updatedAt = new Date().toISOString();
          saveSession(latest, customDataDir);
        }
      });
      return res.json({
        success: true,
        httpStatus: 200,
        cached: true,
        evaluation: noAudioEval,
      });
    }

    let validated: ReturnType<typeof validateAudioPayloadLimits>;
    try {
      validated = validateAudioPayloadLimits(rawBase64, rawMime, numDurationMs);
    } catch (valErr: any) {
      const reason =
        valErr instanceof AudioValidationError
          ? valErr.message
          : 'Dữ liệu âm thanh không hợp lệ.';
      return res.status(400).json({
        error: reason,
        errorCode: 'AUDIO_INVALID',
        httpStatus: 400,
      });
    }

    const serverAudioHash = validated.serverAudioHash;
    const coalesceKey = `${sessionId}::q${qNumber}::${serverAudioHash}`;

    const mergeEvalToLatestSession = (evalResult: QuestionAudioEvaluation) => {
      const latest = getSession(sessionId, customDataDir);
      if (!latest) return;
      if (!latest.partialEvaluations) latest.partialEvaluations = {};
      if (
        evalResult.status === 'graded' ||
        evalResult.status === 'silent' ||
        evalResult.status === 'unclear' ||
        evalResult.status === 'no_audio'
      ) {
        latest.partialEvaluations[qNumber] = evalResult;
      }
      const existingAns = latest.answers[qNumber];
      latest.answers[qNumber] = {
        qNumber,
        questionId: expectedQuestionId,
        recordingId: existingAns?.recordingId || (typeof recordingId === 'string' ? recordingId : '') || `rec_q${qNumber}`,
        audioContentHash: evalResult.audioHash || existingAns?.audioContentHash || serverAudioHash,
        audioMimeType: validated.normalizedMime || existingAns?.audioMimeType || 'audio/webm',
        durationMs: numDurationMs || existingAns?.durationMs || 0,
        byteSize: typeof byteSize === 'number' ? byteSize : validated.byteLength || existingAns?.byteSize,
        recordedAt: existingAns?.recordedAt || new Date().toISOString(),
        waveformPeaks: Array.isArray(waveformPeaks) ? waveformPeaks : existingAns?.waveformPeaks || [],
        transcription: {
          status:
            evalResult.status === 'graded'
              ? 'ready'
              : evalResult.status === 'silent'
              ? 'silent'
              : evalResult.status === 'unclear'
              ? 'unclear'
              : evalResult.status === 'no_audio'
              ? 'no_audio'
              : 'error',
          text: evalResult.transcript,
          model: evalResult.modelUsed,
          error: evalResult.status === 'error' ? evalResult.statusReason : undefined,
          updatedAt: evalResult.evaluatedAt,
        },
      };
      latest.updatedAt = new Date().toISOString();
      saveSession(latest, customDataDir);
    };

    const existingPromise = inFlightQuestionJobs.get(coalesceKey);
    if (existingPromise) {
      try {
        const result = await existingPromise;
        return res.json({
          success: true,
          httpStatus: 200,
          cached: true,
          evaluation: result.evaluation,
        });
      } catch (err: any) {
        const status = Number(err?.status || 503);
        return res.status(status).json({
          error: err?.message || 'Chưa thể chấm câu hỏi này lúc này.',
          errorCode: err?.errorCode || 'AI_UPSTREAM_BUSY',
          httpStatus: status,
        });
      }
    }

    const jobPromise = withSessionMutex(sessionId, async () => {
      // 1. Check durable cache FIRST inside session mutex (0 quota)
      const cachedEval = quotaManager.getCachedQuestionEvaluation(
        sessionId,
        expectedQuestionId,
        qNumber,
        serverAudioHash
      );
      if (cachedEval) {
        mergeEvalToLatestSession(cachedEval);
        return { cached: true, evaluation: cachedEval };
      }

      // 2. Also check latest session partialEvaluations for matching questionId + audioHash
      const latestBefore = getSession(sessionId, customDataDir);
      const existingPartial = latestBefore?.partialEvaluations?.[qNumber];
      if (
        existingPartial &&
        existingPartial.questionId === expectedQuestionId &&
        existingPartial.audioHash === serverAudioHash &&
        (existingPartial.status === 'graded' ||
          ((existingPartial.status === 'silent' || existingPartial.status === 'unclear') &&
            Boolean(existingPartial.modelUsed)))
      ) {
        await quotaManager.saveCachedQuestionEvaluation(sessionId, existingPartial);
        return { cached: true, evaluation: { ...existingPartial, fromCache: true } };
      }

      // 3. Acquire lock & reserve quota atomically
      const lockRes = await quotaManager.acquireGradingLock(sessionId);
      if (!lockRes.ok) {
        const lockErr: any = new Error(
          lockRes.error || 'Hệ thống đang bận chấm một bài thi khác. Vui lòng thử lại sau giây lát.'
        );
        lockErr.status = lockRes.status || 409;
        lockErr.errorCode =
          lockRes.errorCode || (lockRes.status === 503 ? 'DURABLE_STORAGE_REQUIRED' : 'AI_BUSY_LOCK');
        throw lockErr;
      }

      try {
        const slotRes = await quotaManager.reserveActorAudioCallSlot(
          resolvedActor.actor,
          canonicalExamId
        );
        if (!slotRes.ok) {
          const qErr: any = new Error(
            slotRes.error ||
              'Đã hết lượt chấm AI miễn phí. Bản ghi của bạn đã được giữ lại.'
          );
          qErr.status = slotRes.status || 429;
          qErr.errorCode = slotRes.errorCode || 'APP_AUDIO_QUOTA_EXHAUSTED';
          throw qErr;
        }

        const evalResult = await evaluateSingleQuestionAudio(
          {
            qNumber,
            questionId: expectedQuestionId,
            topic: planItem.topic,
            questionType: planItem.question.questionTypes || planItem.roleLabel,
            questionText: planItem.question.question,
            audioBase64: rawBase64,
            mimeType: validated.normalizedMime,
            durationMs: numDurationMs,
            audioHash: serverAudioHash,
            difficulty: initialSession.plan.difficulty,
          },
          {
            timeoutMs: options?.callTimeoutMs ?? GEMINI_CALL_TIMEOUT_MS,
            generateContentFn,
          }
        );

        await quotaManager.saveCachedQuestionEvaluation(sessionId, evalResult);
        mergeEvalToLatestSession(evalResult);
        return { cached: false, evaluation: evalResult };
      } finally {
        await quotaManager.releaseGradingLock(sessionId);
      }
    });

    inFlightQuestionJobs.set(coalesceKey, jobPromise);

    try {
      const outcome = await jobPromise;
      const latestQuota = await quotaManager.getActorQuotaStatus(resolvedActor.actor);
      return res.json({
        success: true,
        httpStatus: 200,
        cached: outcome.cached,
        evaluation: outcome.evaluation,
        quota: latestQuota,
      });
    } catch (err: any) {
      if (err instanceof QuotaExhaustedError) {
        return res.status(429).json({
          error: err.message,
          errorCode: 'AI_QUOTA_EXHAUSTED',
          httpStatus: 429,
        });
      }
      if (err instanceof GeminiGradingError) {
        return res.status(err.status).json({
          error: err.message,
          errorCode: err.errorCode,
          httpStatus: err.status,
        });
      }
      const status = Number(err?.status || 503);
      const errorCode = String(err?.errorCode || 'AI_UPSTREAM_BUSY');
      const cleanMsg = sanitizeErrorMessage(err);
      return res.status(status).json({
        error: cleanMsg || 'Không thể chấm câu hỏi này lúc này.',
        errorCode,
        httpStatus: status,
      });
    } finally {
      if (inFlightQuestionJobs.get(coalesceKey) === jobPromise) {
        inFlightQuestionJobs.delete(coalesceKey);
      }
    }
  });

  // 7. Exam: Direct Audio Grading (CSRF + Capability Protected, Bounded Concurrency, Idempotent Cache & Partial Recovery)
  app.post('/api/exam/grade-audio', async (req, res) => {
    const csrfCheck = verifySameOriginForMutation(req);
    if (!csrfCheck.ok) {
      return res.status(403).json({
        error: csrfCheck.error,
        errorCode: csrfCheck.errorCode,
        httpStatus: 403,
      });
    }

    const { sessionId, consentAccepted, answers: rawAnswers } = req.body || {};

    // 1. Check deployment fail-closed guard FIRST
    const quotaStatusBefore = await quotaManager.getQuotaStatus();
    if (!quotaStatusBefore.aiGradingAllowed) {
      const isCorrupted = quotaStatusBefore.storageMode === 'corrupted_locked_fail_closed';
      return res.status(503).json({
        error: isCorrupted
          ? 'Bộ đếm hạn mức trên máy chủ bị lỗi dữ liệu nên tạm khóa chấm AI.'
          : 'Môi trường công khai yêu cầu cấu hình lưu trữ bền vững trước khi chấm AI.',
        errorCode: isCorrupted ? 'QUOTA_STATE_CORRUPTED' : 'DURABLE_STORAGE_REQUIRED',
        httpStatus: 503,
      });
    }

    // 2. Check GEMINI_API_KEY honestly — NEVER mock scores
    if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
      return res.status(503).json({
        error: 'Thiếu cấu hình khóa AI (GEMINI_API_KEY) trên máy chủ. Bản ghi của bạn đã được giữ lại.',
        errorCode: 'MISSING_API_KEY',
        httpStatus: 503,
      });
    }

    if (consentAccepted !== true) {
      return res.status(400).json({
        error: 'Cần xác nhận đồng ý gửi âm thanh để chấm điểm.',
        errorCode: 'CONSENT_REQUIRED',
        httpStatus: 400,
      });
    }

    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({
        error: 'Thiếu mã phiên bài thi (sessionId).',
        errorCode: 'INVALID_SESSION_ID',
        httpStatus: 400,
      });
    }

    const resolvedActor = await resolveRequestActor(req, res, false);
    if (resolvedActor.ok === false) {
      return res.status(resolvedActor.status).json({
        error: resolvedActor.error,
        errorCode: resolvedActor.errorCode,
        httpStatus: resolvedActor.status,
      });
    }

    // 3. Resolve AUTHORITATIVE server session (NEVER trust clientPlan)
    const preCheckSession = getSession(sessionId, customDataDir);
    if (
      !preCheckSession ||
      !preCheckSession.plan ||
      !Array.isArray(preCheckSession.plan.items) ||
      preCheckSession.plan.items.length !== 15
    ) {
      return res.status(404).json({
        error: 'Không tìm thấy phiên bài thi trên máy chủ. Bản ghi trên thiết bị vẫn được giữ nguyên.',
        errorCode: 'SESSION_NOT_FOUND',
        httpStatus: 404,
      });
    }

    // 4. Verify HttpOnly device owner capability or verified Google account UID
    if (!verifyExamCapability(req, preCheckSession, resolvedActor.user)) {
      return res.status(401).json({
        error: 'Phiên xác thực bài thi chưa hợp lệ hoặc đã hết hạn. Bản ghi trên thiết bị vẫn được giữ nguyên.',
        errorCode: 'AUTH_CAPABILITY_INVALID',
        httpStatus: 401,
      });
    }

    const canonicalExamId = preCheckSession.recoveredFromLocalExamId || preCheckSession.sessionId;
    const preGradeQuota = await quotaManager.canActorGradeExam(resolvedActor.actor, canonicalExamId);
    if (!preGradeQuota.ok) {
      return res.status(preGradeQuota.status || 403).json({
        error: preGradeQuota.error || 'Đã hết lượt chấm bài miễn phí.',
        errorCode: preGradeQuota.errorCode || 'LOGIN_REQUIRED_TRIAL_USED',
        httpStatus: preGradeQuota.status || 403,
        quota: preGradeQuota.quota,
      });
    }

    // Verify 15 unique questionIds in authoritative plan
    const planQuestionIds = new Set<string>();
    for (const it of preCheckSession.plan.items) {
      if (!it.question?.id || planQuestionIds.has(it.question.id)) {
        return res.status(400).json({
          error: 'Kế hoạch bài thi không hợp lệ (thiếu hoặc trùng lặp questionId).',
          errorCode: 'INVALID_PLAN',
          httpStatus: 400,
        });
      }
      planQuestionIds.add(it.question.id);
    }

    if (!Array.isArray(rawAnswers)) {
      return res.status(400).json({
        error: 'Thiếu danh sách câu trả lời âm thanh.',
        errorCode: 'MISSING_ANSWERS',
        httpStatus: 400,
      });
    }

    // 5. Reject duplicate qNumber or duplicate questionId BEFORE locking/quota
    const submittedByQNum = new Map<number, any>();
    const seenSubmittedQIds = new Set<string>();
    for (const ans of rawAnswers) {
      if (!ans || typeof ans.qNumber !== 'number' || ans.qNumber < 1 || ans.qNumber > 15) {
        return res.status(400).json({
          error: 'Danh sách câu trả lời chứa số thứ tự câu không hợp lệ.',
          errorCode: 'INVALID_QNUMBER',
          httpStatus: 400,
        });
      }
      if (submittedByQNum.has(ans.qNumber)) {
        return res.status(400).json({
          error: `Trùng lặp dữ liệu gửi lên tại câu Q${ans.qNumber}.`,
          errorCode: 'DUPLICATE_QNUMBER',
          httpStatus: 400,
        });
      }
      if (typeof ans.questionId === 'string' && ans.questionId) {
        if (seenSubmittedQIds.has(ans.questionId)) {
          return res.status(400).json({
            error: `Trùng lặp questionId "${ans.questionId}" trong dữ liệu gửi lên.`,
            errorCode: 'DUPLICATE_QUESTION_ID',
            httpStatus: 400,
          });
        }
        seenSubmittedQIds.add(ans.questionId);
      }
      submittedByQNum.set(ans.qNumber, ans);
    }

    // Serialize with any active per-question background grading for this sessionId
    const outcome = await withSessionMutex(sessionId, async () => {
      const session = getSession(sessionId, customDataDir) || preCheckSession;

      // 6. Acquire atomic single-job lock (max 1 exam actively grading at a time)
      const lockRes = await quotaManager.acquireGradingLock(sessionId);
      if (!lockRes.ok) {
        return {
          status: lockRes.status || 409,
          body: {
            error:
              lockRes.error ||
              'Hệ thống đang bận chấm một bài thi khác. Vui lòng thử lại sau giây lát.',
            errorCode:
              lockRes.errorCode ||
              (lockRes.status === 503 ? 'DURABLE_STORAGE_REQUIRED' : 'AI_BUSY_LOCK'),
            httpStatus: lockRes.status || 409,
          },
        };
      }

      const reqStartMs = Date.now();
      const evalByQNum = new Map<number, QuestionAudioEvaluation>();

      interface FailedQuestionEntry {
        qNumber: number;
        questionId: string;
        status: number;
        errorCode: string;
        statusReason: string;
      }
      const systemErrors: FailedQuestionEntry[] = [];

      interface PendingAudioTask {
        item: (typeof session.plan.items)[number];
        audioBase64: string;
        normalizedMime: string;
        durationMs: number;
        serverAudioHash: string;
      }
      const pendingTasks: PendingAudioTask[] = [];
      const cacheMissQNumbers: number[] = [];

      try {
        // Pass 1: Resolve empty, alreadyEvaluated (lightweight), invalid, or cached answers with 0 Gemini calls
        for (const item of session.plan.items) {
          const qNum = item.qNumber;
          const questionId = item.question.id;
          const submitted = submittedByQNum.get(qNum);

          if (submitted?.questionId && submitted.questionId !== questionId) {
            const reason = `Sai khớp câu hỏi tại Q${qNum}.`;
            systemErrors.push({
              qNumber: qNum,
              questionId,
              status: 400,
              errorCode: 'QUESTION_ID_MISMATCH',
              statusReason: reason,
            });
            evalByQNum.set(
              qNum,
              makeEmptyEvaluation(
                qNum,
                questionId,
                item.topic,
                item.question.questionTypes || item.roleLabel,
                item.question.question,
                'error',
                reason
              )
            );
            continue;
          }

          const audioBase64 =
            typeof submitted?.audioBase64 === 'string' ? submitted.audioBase64.trim() : '';
          const durationMs = typeof submitted?.durationMs === 'number' ? submitted.durationMs : 0;
          const mimeType = typeof submitted?.mimeType === 'string' ? submitted.mimeType : '';

          // Lightweight pre-evaluated reference (background grader already processed on server)
          if (submitted?.alreadyEvaluated === true && !audioBase64) {
            const clientHash =
              typeof submitted.audioContentHash === 'string'
                ? submitted.audioContentHash.trim()
                : '';
            const cachedByHash = clientHash
              ? quotaManager.getCachedQuestionEvaluation(sessionId, questionId, qNum, clientHash)
              : null;
            const sessionPartial = session.partialEvaluations?.[qNum];
            const partialMatches =
              sessionPartial &&
              sessionPartial.questionId === questionId &&
              (!clientHash || !sessionPartial.audioHash || sessionPartial.audioHash === clientHash) &&
              (sessionPartial.status === 'graded' ||
                sessionPartial.status === 'no_audio' ||
                ((sessionPartial.status === 'silent' || sessionPartial.status === 'unclear') &&
                  Boolean(sessionPartial.modelUsed)));

            const resolvedEval = cachedByHash || (partialMatches ? { ...sessionPartial!, fromCache: true } : null);
            if (resolvedEval) {
              evalByQNum.set(qNum, resolvedEval);
              continue;
            }
            cacheMissQNumbers.push(qNum);
            continue;
          }

          // Missing/empty audio -> score = null, NO Gemini call
          if (!audioBase64 || durationMs < 400) {
            evalByQNum.set(
              qNum,
              makeEmptyEvaluation(
                qNum,
                questionId,
                item.topic,
                item.question.questionTypes || item.roleLabel,
                item.question.question,
                'no_audio',
                'Không có bản ghi âm hợp lệ.'
              )
            );
            continue;
          }

          // Validate base64, MIME container magic bytes, size <= 12MB, duration <= 130s, server SHA-256
          let validated: ReturnType<typeof validateAudioPayloadLimits>;
          try {
            validated = validateAudioPayloadLimits(audioBase64, mimeType, durationMs);
          } catch (valErr: any) {
            const reason =
              valErr instanceof AudioValidationError
                ? valErr.message
                : 'Dữ liệu âm thanh không hợp lệ.';
            systemErrors.push({
              qNumber: qNum,
              questionId,
              status: 400,
              errorCode: 'AUDIO_INVALID',
              statusReason: reason,
            });
            evalByQNum.set(
              qNum,
              makeEmptyEvaluation(
                qNum,
                questionId,
                item.topic,
                item.question.questionTypes || item.roleLabel,
                item.question.question,
                'error',
                reason
              )
            );
            continue;
          }

          const serverAudioHash = validated.serverAudioHash;

          // Durable idempotency check using server-computed SHA-256
          const cachedEval = quotaManager.getCachedQuestionEvaluation(
            sessionId,
            questionId,
            qNum,
            serverAudioHash
          );
          if (cachedEval) {
            evalByQNum.set(qNum, cachedEval);
            continue;
          }

          pendingTasks.push({
            item,
            audioBase64,
            normalizedMime: validated.normalizedMime,
            durationMs,
            serverAudioHash,
          });
        }

        if (cacheMissQNumbers.length > 0) {
          return {
            status: 409,
            body: {
              error: `Chưa tìm thấy kết quả nền cho câu ${cacheMissQNumbers.map((n) => `Q${n}`).join(', ')}. Đang tải lại âm thanh gốc để chấm...`,
              errorCode: 'CACHE_MISS_AUDIO_REQUIRED',
              httpStatus: 409,
              missingCacheQNumbers: cacheMissQNumbers,
            },
          };
        }

        // Pass 2: Execute pending Gemini calls in bounded concurrent batches within request wall-clock budget
        interface GradingLoopErr {
          status: number;
          errorCode: string;
          message: string;
        }
        const loopState: {
          quotaBlockError: GradingLoopErr | null;
          fatalError: GradingLoopErr | null;
          timedOutPartial: boolean;
        } = {
          quotaBlockError: null,
          fatalError: null,
          timedOutPartial: false,
        };

        const effectiveConcurrency = generateContentFn ? 3 : GRADING_CONCURRENCY;
        for (let i = 0; i < pendingTasks.length; i += effectiveConcurrency) {
          if (loopState.quotaBlockError || loopState.fatalError) break;

          const elapsedMs = Date.now() - reqStartMs;
          if (elapsedMs >= gradeBudgetMs) {
            loopState.timedOutPartial = true;
            break;
          }

          const remainingCallTimeoutMs = options?.callTimeoutMs
            ? options.callTimeoutMs
            : Math.max(30_000, Math.min(180_000, HARD_PER_CALL_CEILING_MS - elapsedMs));

          const batch = pendingTasks.slice(i, i + effectiveConcurrency);

          await Promise.all(
            batch.map(async (task) => {
              if (loopState.quotaBlockError || loopState.fatalError) return;

              const { item, audioBase64, normalizedMime, durationMs, serverAudioHash } = task;
              const qNum = item.qNumber;
              const questionId = item.question.id;

              const slotRes = await quotaManager.reserveActorAudioCallSlot(
                resolvedActor.actor,
                canonicalExamId
              );
              if (!slotRes.ok) {
                loopState.quotaBlockError = {
                  status: slotRes.status || 429,
                  errorCode: slotRes.errorCode || 'APP_AUDIO_QUOTA_EXHAUSTED',
                  message:
                    slotRes.error ||
                    'Đã hết lượt chấm AI miễn phí. Bản ghi của bạn đã được giữ lại.',
                };
                return;
              }

              try {
                const evalResult = await evaluateSingleQuestionAudio(
                  {
                    qNumber: qNum,
                    questionId,
                    topic: item.topic,
                    questionType: item.question.questionTypes || item.roleLabel,
                    questionText: item.question.question,
                    audioBase64,
                    mimeType: normalizedMime,
                    durationMs,
                    audioHash: serverAudioHash,
                    difficulty: session.plan.difficulty,
                  },
                  {
                    timeoutMs: remainingCallTimeoutMs,
                    generateContentFn,
                  }
                );

                await quotaManager.saveCachedQuestionEvaluation(sessionId, evalResult);
                evalByQNum.set(qNum, evalResult);
              } catch (err: any) {
                if (err instanceof QuotaExhaustedError) {
                  loopState.quotaBlockError = {
                    status: 429,
                    errorCode: 'AI_QUOTA_EXHAUSTED',
                    message: err.message,
                  };
                  return;
                }
                if (
                  err instanceof GeminiGradingError &&
                  (err.errorCode === 'AI_API_KEY_INVALID' ||
                    err.errorCode === 'AI_MODEL_NOT_SUPPORTED')
                ) {
                  loopState.fatalError = {
                    status: err.status,
                    errorCode: err.errorCode,
                    message: err.message,
                  };
                  return;
                }

                const errStatus = err instanceof GeminiGradingError ? err.status : 503;
                const errCode = err instanceof GeminiGradingError ? err.errorCode : 'AI_UPSTREAM_BUSY';
                const cleanErr = sanitizeErrorMessage(err);
                const reason = `Không thể chấm câu Q${qNum} (${errCode}): ${cleanErr}`;
                console.error(`[GradeAudio Q${qNum} Error]`, cleanErr);
                systemErrors.push({
                  qNumber: qNum,
                  questionId,
                  status: errStatus,
                  errorCode: errCode,
                  statusReason: reason,
                });
                evalByQNum.set(
                  qNum,
                  makeEmptyEvaluation(
                    qNum,
                    questionId,
                    item.topic,
                    item.question.questionTypes || item.roleLabel,
                    item.question.question,
                    'error',
                    reason,
                    serverAudioHash
                  )
                );
              }
            })
          );
        }

        // Persist whatever has finished so far onto the session for safe inspection/retry
        const syncEvaluatedToSession = (list: QuestionAudioEvaluation[]) => {
          if (!session.partialEvaluations) session.partialEvaluations = {};
          for (const ev of list) {
            if (
              ev.status === 'graded' ||
              ev.status === 'silent' ||
              ev.status === 'unclear' ||
              ev.status === 'no_audio'
            ) {
              session.partialEvaluations[ev.qNumber] = ev;
            }
            const existingAns = session.answers[ev.qNumber];
            const submitted = submittedByQNum.get(ev.qNumber);
            session.answers[ev.qNumber] = {
              qNumber: ev.qNumber,
              questionId: ev.questionId,
              recordingId: existingAns?.recordingId || submitted?.recordingId || `rec_q${ev.qNumber}`,
              audioContentHash: ev.audioHash || existingAns?.audioContentHash || '',
              audioMimeType: submitted?.mimeType || existingAns?.audioMimeType || 'audio/webm',
              durationMs: submitted?.durationMs || existingAns?.durationMs || 0,
              byteSize: submitted?.byteSize || existingAns?.byteSize,
              recordedAt: existingAns?.recordedAt || new Date().toISOString(),
              waveformPeaks: submitted?.waveformPeaks || existingAns?.waveformPeaks || [],
              transcription: {
                status:
                  ev.status === 'graded'
                    ? 'ready'
                    : ev.status === 'silent'
                    ? 'silent'
                    : ev.status === 'unclear'
                    ? 'unclear'
                    : ev.status === 'no_audio'
                    ? 'no_audio'
                    : 'error',
                text: ev.transcript,
                model: ev.modelUsed,
                error: ev.status === 'error' ? ev.statusReason : undefined,
                updatedAt: ev.evaluatedAt,
              },
            };
          }
        };

        const completedList = Array.from(evalByQNum.values());
        const nonErrorCompletedList = completedList.filter((e) => e.status !== 'error');
        syncEvaluatedToSession(completedList);

        const remainingPending = pendingTasks.filter((t) => {
          const ev = evalByQNum.get(t.item.qNumber);
          return !ev || ev.status === 'error';
        });

        if (
          loopState.quotaBlockError ||
          loopState.fatalError ||
          loopState.timedOutPartial ||
          remainingPending.length > 0 ||
          systemErrors.length > 0
        ) {
          session.updatedAt = new Date().toISOString();
          if (session.status !== 'graded') {
            session.status = 'completed';
          }
          saveSession(session, customDataDir);

          const gradedSoFar = nonErrorCompletedList.filter(
            (e) => e.status === 'graded' || e.status === 'silent' || e.status === 'unclear'
          ).length;

          const partialProgressPayload = {
            completedCount: nonErrorCompletedList.length,
            gradedOrEvaluatedCount: gradedSoFar,
            remainingCount: remainingPending.length,
            completedItems: nonErrorCompletedList,
          };

          if (loopState.quotaBlockError) {
            return {
              status: loopState.quotaBlockError.status,
              body: {
                error: loopState.quotaBlockError.message,
                errorCode: loopState.quotaBlockError.errorCode,
                httpStatus: loopState.quotaBlockError.status,
                failedQuestions: systemErrors,
                partialProgress: partialProgressPayload,
              },
            };
          }

          if (loopState.fatalError) {
            return {
              status: loopState.fatalError.status,
              body: {
                error: loopState.fatalError.message,
                errorCode: loopState.fatalError.errorCode,
                httpStatus: loopState.fatalError.status,
                failedQuestions: systemErrors,
                partialProgress: partialProgressPayload,
              },
            };
          }

          if (systemErrors.length > 0 && !loopState.timedOutPartial) {
            const sortedErrors = [...systemErrors].sort((a, b) => a.qNumber - b.qNumber);
            const primaryErr = sortedErrors[0];
            const errorSummary =
              sortedErrors.length === 1
                ? primaryErr.statusReason
                : `Có ${sortedErrors.length} câu chưa chấm được do lỗi hệ thống (${primaryErr.errorCode}): ${primaryErr.statusReason}`;
            return {
              status: primaryErr.status,
              body: {
                error: errorSummary,
                errorCode: primaryErr.errorCode,
                httpStatus: primaryErr.status,
                failedQuestions: sortedErrors,
                partialProgress: partialProgressPayload,
              },
            };
          }

          return {
            status: 504,
            body: {
              error: `Đã chấm xong ${nonErrorCompletedList.length}/15 câu trước giới hạn thời gian yêu cầu. Hệ thống sẽ tự động tiếp tục hoặc bạn có thể bấm Thử chấm lại phần còn thiếu.`,
              errorCode: 'PARTIAL_TIMEOUT',
              httpStatus: 504,
              failedQuestions: systemErrors,
              partialProgress: partialProgressPayload,
            },
          };
        }

        const evaluations = session.plan.items.map((item) => evalByQNum.get(item.qNumber)!);
        const updatedQuotaStatus = await quotaManager.getQuotaStatus();
        const report = buildAggregateReportV2(
          sessionId,
          session.plan.bankHash,
          AUDIO_GRADING_MODEL,
          evaluations,
          true,
          updatedQuotaStatus.storageMode,
          session.plan.difficulty
        );

        syncEvaluatedToSession(report.questionResults);
        session.gradingReport = report;
        session.status = 'graded';
        session.updatedAt = new Date().toISOString();
        saveSession(session, customDataDir);

        const latestActorQuota = await quotaManager.getActorQuotaStatus(resolvedActor.actor);
        return {
          status: 200,
          body: {
            success: true,
            httpStatus: 200,
            report,
            quota: latestActorQuota,
          },
        };
      } catch (err: any) {
        const cleanErr = sanitizeErrorMessage(err);
        console.error('[GradeAudio Fatal Error]', cleanErr);
        return {
          status: 500,
          body: {
            error: 'Chưa thể chấm lúc này do lỗi xử lý trên máy chủ, bản ghi đã được giữ lại.',
            errorCode: 'SERVER_INTERNAL_ERROR',
            httpStatus: 500,
          },
        };
      } finally {
        await quotaManager.releaseGradingLock(sessionId);
      }
    });

    return res.status(outcome.status).json(outcome.body);
  });

  // Deprecated old transcript-only grade route
  app.post('/api/exam/grade', (_req, res) => {
    return res.status(410).json({
      error: 'Endpoint chấm theo transcript đã ngưng sử dụng.',
    });
  });

  // 8. Exam: Get Single Session (strictly capability-gated to owner cookie or verified Google UID)
  app.get('/api/exam/session/:id', async (req, res) => {
    const resolvedActor = await resolveRequestActor(req, res, false);
    const verifiedUser = resolvedActor.ok ? resolvedActor.user : undefined;
    const session = getSession(req.params.id, customDataDir);
    if (!session) {
      return res.status(404).json({ error: 'Không tìm thấy phiên làm việc thi.' });
    }
    if (!verifyExamCapability(req, session, verifiedUser)) {
      return res.status(401).json({ error: 'Không có quyền truy cập phiên thi này.' });
    }
    res.json(sanitizeSessionForClient(session));
  });

  // 9. Disabled cross-user session listing endpoint (history lives purely on device IndexedDB)
  app.get('/api/exam/sessions', (_req, res) => {
    return res.status(404).json({
      error: 'Lịch sử thi chỉ được lưu cục bộ trên thiết bị người dùng (IndexedDB).',
    });
  });

  return app;
}

export const app = createApp();

async function startServer() {
  if (isDev) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[OPIc Lab] Server running on port ${PORT} (${isDev ? 'Development' : 'Production'})`
    );
  });
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;
}

// Start HTTP server unless imported purely for unit testing
if (process.env.OPIC_SKIP_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error('[Startup Error]', sanitizeErrorMessage(err));
    process.exit(1);
  });
}
