/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import {
  parseDurationNote,
  classifyTemporalFocus,
  orderSampledQuestions,
  generateAuthoritativeExamPlan,
  validateGeneratedExamPlan,
} from '../src/utils/opicLogic';
import { formatQuestionTextForSpeech } from '../src/utils/speechSpeaker';
import { BackgroundGraderQueue } from '../src/utils/backgroundGrader';
import { getBlindExamSlotLabel } from '../src/utils/examDisplay';
import { VerifyIdTokenFn } from './firebaseAuth';
import {
  DIFFICULTY_LEVELS,
  PART1_WORK_FIELD_OPTIONS,
  PART1_TEACHER_LEVEL_OPTIONS,
  PART1_WORK_EXPERIENCE_OPTIONS,
  PART2_CURRENT_CLASS_OPTIONS,
  PART2_RECENT_EDU_OPTIONS,
  PART3_LIVING_OPTIONS,
  PART4_ACTIVITIES_OPTIONS,
  PART4_HOBBIES_OPTIONS,
  PART4_SPORTS_OPTIONS,
  PART4_TRAVEL_OPTIONS,
  PART5_CONCERN_OPTIONS,
  PART4_NONE_SPORT_ID,
  validateSurveyV2Payload,
  mapSurveyToTopicPlan,
} from '../src/utils/surveyOptions';
import { reconstructAuthoritativePlanFromIds } from './questionRegistry';
import { parseExcelWorkbookBuffer } from './excelEngine';
import { createDefaultWorkbookBuffer } from './defaultBank';
import {
  QuestionRecord,
  QuestionAudioEvaluation,
  LegacyGradingReportV1,
  SurveyProfile,
  DifficultyLevel,
  isV2Report,
  isLegacyV1Report,
  SCALE_VERSION_V2,
} from '../src/types/opic';
import {
  validateScale1To6Score,
  validateAndNormalizeQuestionEval,
  validateAudioPayloadLimits,
  buildAggregateReportV2,
  evaluateSingleQuestionAudio,
  sanitizeErrorMessage,
  is429Error,
  testGeminiReadiness,
  cleanQuestionTextForEvaTts,
  AUDIO_GRADING_MODEL,
} from './geminiService';
import {
  DurableQuotaManager,
  QuotaCorruptionError,
  isPersonalAiStudioDevPreviewEnv,
  verifyBearerToken,
} from './quotaStore';
import { deleteSessionForTest } from './sessionStore';
import {
  runGradingWithRecoveryAndAutoContinue,
  computeNormalizedPromptFingerprint,
} from '../src/utils/examGradingClient';
import {
  openDB,
  DB_VERSION,
  STORE_AUDIO,
  STORE_SESSION,
  saveSavedSurveyToIDB,
  getSavedSurveyFromIDB,
} from '../src/utils/idbStorage';
import {
  SpeechSpeaker,
  selectFemaleEnglishVoice,
  EVA_VOICE_UNAVAILABLE_MSG,
  SpeechSynthesisLike,
  UtteranceLike,
  VoiceLike,
} from '../src/utils/speechSpeaker';

export interface TestResultItem {
  name: string;
  category: string;
  passed: boolean;
  message: string;
  details?: any;
}

/**
 * Minimal in-memory IDBFactory specifically supporting v1 creation and v1->v3
 * openDB() onupgradeneeded verification in Node.
 */
function createInMemoryV1ToV3IDBShim(initialV1Sessions: any[], initialV1Audios: any[]) {
  const stores = new Map<
    string,
    { keyPath: string; records: Map<string, any> }
  >();

  // Pre-seed v1 schema: sessions uses keyPath 'id', audio_recordings uses keyPath 'id'
  const v1SessMap = new Map<string, any>();
  for (const s of initialV1Sessions) v1SessMap.set(s.id, s);
  stores.set(STORE_SESSION, { keyPath: 'id', records: v1SessMap });

  const v1AudioMap = new Map<string, any>();
  for (const a of initialV1Audios) v1AudioMap.set(a.id, a);
  stores.set(STORE_AUDIO, { keyPath: 'id', records: v1AudioMap });

  function makeStoreProxy(name: string) {
    const entry = stores.get(name)!;
    return {
      get keyPath() {
        return entry.keyPath;
      },
      getAll() {
        const req: any = { result: Array.from(entry.records.values()), onsuccess: null };
        queueMicrotask(() => req.onsuccess?.({ target: req }));
        return req;
      },
      put(val: any) {
        const key = String(val[entry.keyPath]);
        entry.records.set(key, val);
        return { onsuccess: null };
      },
      get(key: string) {
        const req: any = { result: entry.records.get(String(key)), onsuccess: null };
        queueMicrotask(() => req.onsuccess?.({ target: req }));
        return req;
      },
    };
  }

  const dbProxy: any = {
    get objectStoreNames() {
      const names = Array.from(stores.keys());
      return {
        contains: (n: string) => stores.has(n),
        length: names.length,
      };
    },
    createObjectStore(name: string, opts: { keyPath: string }) {
      stores.set(name, { keyPath: opts.keyPath, records: new Map() });
      return makeStoreProxy(name);
    },
    deleteObjectStore(name: string) {
      stores.delete(name);
    },
    transaction(storeName: string) {
      const tx: any = {
        objectStore: (n: string) => makeStoreProxy(n || storeName),
        oncomplete: null,
        onerror: null,
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };

  const factory: any = {
    open(_name: string, version: number) {
      const upgradeTx: any = {
        objectStore: (n: string) => makeStoreProxy(n),
      };
      const req: any = {
        result: dbProxy,
        transaction: upgradeTx,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (version >= DB_VERSION) {
          req.onupgradeneeded?.({ target: req });
        }
        // Allow microtasks queued inside onupgradeneeded (getAll -> recreate -> put) to settle
        setTimeout(() => {
          req.onsuccess?.({ target: req });
        }, 15);
      });
      return req;
    },
  };

  return { factory: factory as IDBFactory, stores };
}

export async function runFullAcceptanceTestSuite(): Promise<{
  allPassed: boolean;
  total: number;
  passedCount: number;
  failedCount: number;
  results: TestResultItem[];
}> {
  const results: TestResultItem[] = [];

  function assert(
    name: string,
    category: string,
    condition: boolean,
    message: string,
    details?: any
  ) {
    results.push({
      name,
      category,
      passed: condition,
      message: condition ? `ĐẠT: ${message}` : `THẤT BẠI: ${message}`,
      details,
    });
  }

  // -------------------------------------------------------------------------
  // 1. DURATION PARSING & TEMPORAL FOCUS & QUESTION ORDERING
  // -------------------------------------------------------------------------
  const dur60 = parseDurationNote('Hãy mô tả thói quen của bạn (1 phút)');
  assert('Phân tích 1 phút / 1m thành 60s', 'Duration Parsing', dur60.duration === 60, `${dur60.duration}s`);

  const dur90 = parseDurationNote('Tell me about your favorite cafe (1m30s)');
  assert('Phân tích 1m30s / 1 phút 30s thành 90s', 'Duration Parsing', dur90.duration === 90, `${dur90.duration}s`);

  const dur120 = parseDurationNote('Describe a memorable trip you took (2 phút)');
  assert('Phân tích 2 phút / 2m thành 120s', 'Duration Parsing', dur120.duration === 120, `${dur120.duration}s`);

  const durRange = parseDurationNote('Compare two places you visited (1 phút 30s - 2 phút)');
  assert('Dải thời lượng 1m30s - 2 phút lấy cận trên 120s', 'Duration Parsing', durRange.duration === 120, `${durRange.duration}s`);

  const durDefault = parseDurationNote('No timing note provided in this question cell');
  assert('Mặc định thực hành 90s khi không có ghi chú', 'Duration Parsing', durDefault.duration === 90 && !durDefault.explicit, `${durDefault.duration}s`);

  const tempPresentDesc = classifyTemporalFocus('Description', 'Describe your current house.');
  const tempPastDesc = classifyTemporalFocus('Description', 'Describe the home you lived in during childhood.');
  const tempComp = classifyTemporalFocus('Comparison', 'Compare transport in the past and today.');
  assert(
    'Phân loại trọng tâm thì chính xác (present / past / comparison)',
    'Temporal Focus',
    tempPresentDesc === 'present' && tempPastDesc === 'past' && tempComp === 'comparison',
    `${tempPresentDesc}, ${tempPastDesc}, ${tempComp}`
  );

  const q60Past: QuestionRecord = {
    id: 'test_60_past',
    sheet: 'Test',
    row: 1,
    type: 'Combo',
    topic: 'TestTopic',
    questionTypes: 'Past Experience',
    question: 'Tell me what happened (60s)',
    timingRaw: '60s',
    parsedDurationSeconds: 60,
    hasExplicitTiming: true,
    temporalFocus: 'past',
    isComparisonCandidate: false,
    isPastExperienceCandidate: true,
    rpRole: 'none',
    difficultyMin: 3,
    difficultyMax: 6,
    sourceTag: 'bank_original',
    fileHash: 'test',
    fileName: 'test.xlsx',
  };
  const q90Present: QuestionRecord = {
    ...q60Past,
    id: 'test_90_present',
    row: 2,
    questionTypes: 'Routine',
    question: 'What do you usually do now? (90s)',
    parsedDurationSeconds: 90,
    temporalFocus: 'present',
    isPastExperienceCandidate: false,
    difficultyMin: 1,
    difficultyMax: 4,
  };
  const q90Past: QuestionRecord = { ...q60Past, id: 'test_90_past', row: 3, parsedDurationSeconds: 90 };

  const sorted1 = orderSampledQuestions([q90Present, q60Past]);
  const sorted2 = orderSampledQuestions([q90Past, q90Present]);
  assert(
    'Sắp xếp ưu tiên thời lượng ngắn trước rồi đến hiện tại trước quá khứ',
    'Question Ordering',
    sorted1[0].id === 'test_60_past' && sorted2[0].id === 'test_90_present',
    'Thứ tự 60s < 90s và present < past đạt chuẩn'
  );

  // -------------------------------------------------------------------------
  // 2. EXCEL PARSING & DIFFICULTY LEVELS 1..6 GENERATION (MULTI-SEED)
  // -------------------------------------------------------------------------
  const buffer = createDefaultWorkbookBuffer();
  const bank = parseExcelWorkbookBuffer(buffer, 'Full_Question_list.xlsx');
  const origCount = bank.allQuestions.filter((q) => q.sourceTag === 'bank_original').length;
  const suppCount = bank.allQuestions.filter((q) => q.sourceTag === 'internal_opic_lab_supplement').length;
  assert(
    'Ngân hàng câu hỏi chuẩn nạp đúng 275 câu gốc (0 câu tự chế) và đủ >= 33 chủ đề Combo',
    'Excel Engine',
    origCount === 275 && suppCount === 0 && bank.comboTopics.length >= 33,
    `Gốc=${origCount}, Tự chế=${suppCount}, Combo topics=${bank.comboTopics.length}`
  );

  const baseSurvey: SurveyProfile = {
    workStatus: 'office_worker',
    isStudent: false,
    livingSituation: 'with_family',
    hobbies: [
      'Music & Listening Habits',
      'Movies & Cinema',
      'Coffee Shops & Cafes',
      'Travel & Vacations',
      'Free Time & Weekends',
    ],
    difficulty: 4,
    timerSeconds: 90,
  };

  let all6LevelsValid = true;
  const levelSummaries: string[] = [];
  for (const lvl of [1, 2, 3, 4, 5, 6] as DifficultyLevel[]) {
    const planA = generateAuthoritativeExamPlan(bank, 'SURVEY', [], '90s', {
      difficulty: lvl,
      surveyProfile: { ...baseSurvey, difficulty: lvl },
      seed: `seed_lvl_${lvl}_a`,
    });
    const planB = generateAuthoritativeExamPlan(bank, 'SURVEY', [], '90s', {
      difficulty: lvl,
      surveyProfile: { ...baseSurvey, difficulty: lvl },
      seed: `seed_lvl_${lvl}_b`,
    });
    const idsA = new Set(planA.items.map((it) => it.question.id));
    const hasOutsideCombo =
      !planA.selectedTopics.includes(planA.extraTopic1) &&
      !planA.selectedTopics.includes(planA.extraTopic2);
    const hasSurveyTopics =
      planA.selectedTopics.includes(planA.mainTopicA) &&
      planA.selectedTopics.includes(planA.mainTopicB);

    const lowClean =
      lvl > 2 ||
      planA.items.every(
        (it) =>
          !it.question.questionTypes.toLowerCase().includes('problem solving') &&
          !it.question.questionTypes.toLowerCase().includes('role play')
      );
    const midHasRP =
      lvl < 3 ||
      (planA.items[10].topic === planA.items[11].topic &&
        planA.items[11].topic === planA.items[12].topic &&
        planA.items[10].question.type.toLowerCase().includes('role play'));
    const highHasAdvanced =
      lvl < 5 ||
      planA.items.some((it) => {
        const qt = it.question.questionTypes.toLowerCase();
        return qt.includes('problem solving') || qt.includes('opinion') || it.question.difficultyMax >= 5;
      });

    if (
      planA.items.length !== 15 ||
      idsA.size !== 15 ||
      planB.items.length !== 15 ||
      !hasOutsideCombo ||
      !hasSurveyTopics ||
      !lowClean ||
      !midHasRP ||
      !highHasAdvanced
    ) {
      all6LevelsValid = false;
    }
    levelSummaries.push(`Mức ${lvl}: ${planA.items[0].question.id}, Q11=${planA.items[10].question.questionTypes}`);
  }

  assert(
    'Sinh đề 15 câu duy nhất cho cả 6 độ khó (1–6) với nhiệm vụ phân hóa rõ & ngoài khảo sát',
    'Exam Generation 1-6',
    all6LevelsValid,
    levelSummaries.join(' | ')
  );

  // Recent question avoidance test
  const firstPlan = generateAuthoritativeExamPlan(bank, 'SURVEY', [], '60s', {
    difficulty: 3,
    surveyProfile: baseSurvey,
    seed: 'repeat_test',
  });
  const secondPlanWithRecent = generateAuthoritativeExamPlan(bank, 'SURVEY', [], '60s', {
    difficulty: 3,
    surveyProfile: baseSurvey,
    recentQuestionIds: firstPlan.items.map((it) => it.question.id),
    seed: 'repeat_test_2',
  });
  const firstIds = new Set(firstPlan.items.map((it) => it.question.id));
  const overlapCount = secondPlanWithRecent.items.filter((it) => firstIds.has(it.question.id)).length;
  assert(
    'Hạn chế lặp lại câu hỏi gần đây qua recentQuestionIds',
    'Exam Generation 1-6',
    overlapCount < 10,
    `Trùng lặp ${overlapCount}/15 câu với đề trước đó`
  );

  // -------------------------------------------------------------------------
  // 3. STRICT 1–6 SCALE, NULL HANDLING & LEGACY 0–5 ISOLATION
  // -------------------------------------------------------------------------
  assert(
    'Thang 1–6 hợp lệ (chấp nhận 1..6 và null, từ chối 0/7/3.5/NaN)',
    'Scale 1-6 Validation',
    validateScale1To6Score(1).valid &&
      validateScale1To6Score(6).valid &&
      validateScale1To6Score(null).valid &&
      !validateScale1To6Score(0).valid &&
      !validateScale1To6Score(7).valid &&
      !validateScale1To6Score(3.5).valid &&
      !validateScale1To6Score(Number.NaN).valid,
    'Validate thang nguyên 1–6 chính xác'
  );

  const silentNormalized = validateAndNormalizeQuestionEval(
    {
      questionId: 'q_test_silent',
      detectedSpeechStatus: 'silent',
      insufficientData: true,
      transcript: '',
      score: 1,
      dimensions: { content: 1, grammar: 1, vocabulary: 1, fluency: 1, pronunciation: 1 },
      confidenceNote: 'Không nghe thấy lời nói',
      criteriaFeedback: { content: 'Im lặng', grammar: 'Im lặng', vocabulary: 'Im lặng', fluency: 'Im lặng', pronunciation: 'Im lặng' },
      grammarCorrections: [],
      suggestedAnswer: 'Sample',
      practicalImprovement: 'Kiểm tra micro',
      priority: 'HIGH',
    },
    { qNumber: 1, questionId: 'q_test_silent', topic: 'Intro', questionType: 'Warm-up', questionText: 'Intro', audioHash: 'abc123' },
    AUDIO_GRADING_MODEL
  );
  assert(
    'Audio im lặng ép score=null (không gán 1 giả)',
    'Scale 1-6 Validation',
    silentNormalized.status === 'silent' && silentNormalized.score === null,
    `Status=${silentNormalized.status}, Score=${String(silentNormalized.score)}`
  );

  // Aggregate report calculation & legacy V1 check
  const mock15Results: QuestionAudioEvaluation[] = firstPlan.items.map((it, idx) => {
    const sc = idx < 5 ? (([3, 4, 5, 4, 4] as const)[idx]) : null;
    return {
      qNumber: it.qNumber,
      questionId: it.question.id,
      topic: it.topic,
      questionType: 'Combo',
      questionText: it.question.question,
      status: sc !== null ? 'graded' : 'no_audio',
      transcript: sc !== null ? 'I usually go to work by bus.' : '',
      score: sc,
      dimensions: { content: sc, grammar: sc, vocabulary: sc, fluency: sc, pronunciation: sc },
      confidenceNote: 'Tham khảo',
      criteriaFeedback: { content: 'OK', grammar: 'OK', vocabulary: 'OK', fluency: 'OK', pronunciation: 'OK' },
      grammarCorrections: [],
      suggestedAnswer: 'Sample',
      practicalImprovement: 'Mở rộng ví dụ',
      priority: 'MEDIUM',
    };
  });
  const aggReport = buildAggregateReportV2(
    firstPlan.id,
    firstPlan.bankHash,
    AUDIO_GRADING_MODEL,
    mock15Results,
    true,
    'test',
    3
  );
  const legacyMock = { overall: 3.5, estimatedLevel: 'Intermediate Mid' } as LegacyGradingReportV1;
  assert(
    'Báo cáo V2 tính trung bình trên 5 câu đã chấm (4.0/6) & tách biệt V1 0–5',
    'Scale 1-6 Validation',
    aggReport.scaleVersion === SCALE_VERSION_V2 &&
      aggReport.averageScore === 4.0 &&
      isV2Report(aggReport) &&
      isLegacyV1Report(legacyMock),
    `Avg=${aggReport.averageScore}/6.0, Suggestions=${aggReport.improvementSuggestionsVi?.length}`
  );

  // -------------------------------------------------------------------------
  // 4. READINESS, AUDIO VALIDATION, ABORT SIGNAL, SANITIZATION & CORRUPT QUOTA
  // -------------------------------------------------------------------------
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const missingKeyReadiness = await testGeminiReadiness();
  if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  assert(
    'testGeminiReadiness kiểm tra thụ động (0 API call, không giả ready khi thiếu key)',
    'AI & Audio Security',
    missingKeyReadiness.ready === false &&
      missingKeyReadiness.hasGeminiKey === false &&
      missingKeyReadiness.verifiedByLiveCall === false,
    missingKeyReadiness.message
  );

  // Valid WAV header vs invalid base64 vs spoofed MIME magic bytes
  const validWav = Buffer.from('524946462400000057415645666d7420', 'hex').toString('base64');
  const wavCheck = validateAudioPayloadLimits(validWav, 'audio/wav', 2500);
  let invalidBase64Caught = false;
  try {
    validateAudioPayloadLimits('!not_base64!', 'audio/wav', 2500);
  } catch {
    invalidBase64Caught = true;
  }
  const fakePngAsWebm = Buffer.from('89504e470d0a1a0a0000000d', 'hex').toString('base64');
  let badMagicCaught = false;
  try {
    validateAudioPayloadLimits(fakePngAsWebm, 'audio/webm', 2500);
  } catch {
    badMagicCaught = true;
  }
  assert(
    'Kiểm tra base64 chặt chẽ, magic byte âm thanh & hash SHA-256 trên máy chủ',
    'AI & Audio Security',
    wavCheck.serverAudioHash.length === 16 && invalidBase64Caught && badMagicCaught,
    'Chấp nhận WAV hợp lệ; chặn base64 hỏng & tệp giả mạo MIME WebM'
  );

  // SDK AbortController abort test & error key sanitization
  let abortSignalFired = false;
  let timeoutErrorThrown = false;
  try {
    await evaluateSingleQuestionAudio(
      {
        qNumber: 1,
        questionId: 'q_abort_test',
        topic: 'Test',
        questionType: 'Combo',
        questionText: 'Test',
        audioBase64: Buffer.alloc(600, 0).fill(Buffer.from('1a45dfa3', 'hex'), 0, 4).toString('base64'),
        mimeType: 'audio/webm',
        durationMs: 3000,
        audioHash: 'ignored_client_hash',
      },
      {
        timeoutMs: 40,
        generateContentFn: (params) =>
          new Promise((_resolve, reject) => {
            params.config.abortSignal?.addEventListener('abort', () => {
              abortSignalFired = true;
              reject(new Error('Aborted by SDK AbortController'));
            });
          }),
      }
    );
  } catch {
    timeoutErrorThrown = true;
  }

  const scrubbed = sanitizeErrorMessage(new Error('Upstream error with key AIzaSyDummmySecretKey1234567890abcd'));
  assert(
    'AbortController hủy gọi Gemini khi timeout & lọc bỏ API key khỏi thông báo lỗi',
    'AI & Audio Security',
    abortSignalFired && timeoutErrorThrown && !scrubbed.includes('AIzaSyDummmy'),
    `AbortFired=${abortSignalFired}, Scrubbed="${scrubbed}"`
  );

  // Corrupt quota_state.json fail-closed test (NEVER reset counters to 0)
  const tmpQuotaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_quota_test_'));
  try {
    const corruptFile = path.join(tmpQuotaDir, 'quota_state.json');
    fs.writeFileSync(corruptFile, '{corrupt_json_payload', 'utf-8');

    const corruptMgr = new DurableQuotaManager({
      dataDir: tmpQuotaDir,
      isProduction: false,
      hasDurableStorageConfig: true,
    });

    let reserveThrewCorrupt = false;
    try {
      await corruptMgr.reserveAudioCallSlot('exam_x');
    } catch (err) {
      reserveThrewCorrupt = err instanceof QuotaCorruptionError;
    }
    const corruptStatus = await corruptMgr.getQuotaStatus();
    const stillCorruptText = fs.readFileSync(corruptFile, 'utf-8');
    assert(
      'Fail-closed khi quota_state.json bị hỏng (ném QuotaCorruptionError, KHÔNG đặt lại về 0)',
      'Quota & Fail-Closed',
      reserveThrewCorrupt &&
        !corruptStatus.aiGradingAllowed &&
        stillCorruptText === '{corrupt_json_payload',
      corruptStatus.aiLockReason || 'Đã khóa an toàn'
    );

    // Reset clean file for standard quota limits tests
    fs.unlinkSync(corruptFile);

    const fcMgr = new DurableQuotaManager({
      dataDir: tmpQuotaDir,
      isProduction: true,
      hasDurableStorageConfig: false,
      enforceQuota: true,
      requireDurableStorage: true,
    });
    const fcStatus = await fcMgr.getQuotaStatus();
    const fcLock = await fcMgr.acquireGradingLock('exam_fc');
    assert(
      'Chế độ strict Production thiếu OPIC_DURABLE_STORAGE_DIR vẫn hỗ trợ khóa fail-closed (HTTP 503)',
      'Quota & Fail-Closed',
      !fcStatus.aiGradingAllowed && !fcLock.ok && fcLock.status === 503,
      'Đã khóa 503 khi bật requireDurableStorage'
    );

    const qMgr = new DurableQuotaManager({
      dataDir: tmpQuotaDir,
      isProduction: false,
      hasDurableStorageConfig: true,
      enforceQuota: true,
      requireDurableStorage: true,
    });
    const lockA = await qMgr.acquireGradingLock('exam_1');
    const lockB = await qMgr.acquireGradingLock('exam_2');
    await qMgr.releaseGradingLock('exam_1');
    const e1 = await qMgr.reserveAudioCallSlot('exam_d1');
    const e2 = await qMgr.reserveAudioCallSlot('exam_d2');
    const e3 = await qMgr.reserveAudioCallSlot('exam_d3');
    const e4Blocked = await qMgr.reserveAudioCallSlot('exam_d4');
    let all45Ok = true;
    for (let i = 4; i <= 45; i++) {
      if (!(await qMgr.reserveAudioCallSlot('exam_d1')).ok) all45Ok = false;
    }
    const call46Blocked = await qMgr.reserveAudioCallSlot('exam_d1');
    assert(
      'Thực thi atomic 1 bài đang chấm (409), 3 bài/ngày (429) và 45 audio/ngày (429)',
      'Quota & Fail-Closed',
      lockA.ok && !lockB.ok && lockB.status === 409 && e1.ok && e2.ok && e3.ok && !e4Blocked.ok && all45Ok && !call46Blocked.ok,
      'Đủ 3 chốt hạn mức atomic'
    );

    assert(
      'verifyBearerToken timingSafeEqual hoạt động chính xác',
      'Quota & Fail-Closed',
      (() => {
        const prevT = process.env.OPIC_ACCESS_TOKEN;
        process.env.OPIC_ACCESS_TOKEN = 'test_secret_token_999';
        const ok = verifyBearerToken('Bearer test_secret_token_999');
        const bad = verifyBearerToken('Bearer wrong_token');
        if (prevT === undefined) delete process.env.OPIC_ACCESS_TOKEN;
        else process.env.OPIC_ACCESS_TOKEN = prevT;
        return ok && !bad;
      })(),
      'Xác thực Bearer token an toàn'
    );
    assert(
      'Phân tách personal AI Studio dev preview (ais-dev-* + APP_URL khớp) khỏi shared/production',
      'Quota & Fail-Closed',
      (() => {
        const allowDev = isPersonalAiStudioDevPreviewEnv({
          NODE_ENV: 'development',
          K_SERVICE: 'ais-dev-abc123',
          APP_URL: 'https://ais-dev-abc123-1424.asia-southeast1.run.app',
        } as NodeJS.ProcessEnv);
        const blockShared = isPersonalAiStudioDevPreviewEnv({
          NODE_ENV: 'development',
          K_SERVICE: 'ais-pre-abc123',
          APP_URL: 'https://ais-pre-abc123-1424.asia-southeast1.run.app',
        } as NodeJS.ProcessEnv);
        const blockProdNode = isPersonalAiStudioDevPreviewEnv({
          NODE_ENV: 'production',
          K_SERVICE: 'ais-dev-abc123',
          APP_URL: 'https://ais-dev-abc123-1424.asia-southeast1.run.app',
        } as NodeJS.ProcessEnv);
        const blockPublicFlag = isPersonalAiStudioDevPreviewEnv({
          NODE_ENV: 'development',
          OPIC_PUBLIC_DEPLOYMENT: 'true',
          K_SERVICE: 'ais-dev-abc123',
          APP_URL: 'https://ais-dev-abc123-1424.asia-southeast1.run.app',
        } as NodeJS.ProcessEnv);
        const blockMismatchHost = isPersonalAiStudioDevPreviewEnv({
          NODE_ENV: 'development',
          K_SERVICE: 'ais-dev-abc123',
          APP_URL: 'https://ais-dev-other999-1424.asia-southeast1.run.app',
        } as NodeJS.ProcessEnv);
        return allowDev && !blockShared && !blockProdNode && !blockPublicFlag && !blockMismatchHost;
      })(),
      'Khớp ais-dev-* + APP_URL trong dev; chặn ais-pre-*, NODE_ENV=production, public flag & lệch host'
    );
  } finally {
    fs.rmSync(tmpQuotaDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 5. INDEXEDDB V1 -> V3 SCHEMA MIGRATION TEST
  // -------------------------------------------------------------------------
  const legacyV1Sessions = [
    {
      id: 'legacy_sess_1',
      createdAt: '2025-11-01T10:00:00.000Z',
      updatedAt: '2025-11-01T10:25:00.000Z',
      answers: { 1: { qNumber: 1, recordingId: 'r1' } },
      gradingReport: { overall: 3.5, estimatedLevel: 'Intermediate Mid' },
    },
  ];
  const legacyV1Audios = [
    { id: 'legacy_sess_1_q1', sessionId: 'legacy_sess_1', qNumber: 1, blob: { size: 1024 } },
  ];
  const { factory: idbShim, stores: idbStores } = createInMemoryV1ToV3IDBShim(
    legacyV1Sessions,
    legacyV1Audios
  );
  await openDB(idbShim, 'opic_lab_db');
  const migratedSessionsStore = idbStores.get(STORE_SESSION)!;
  const migratedAudiosStore = idbStores.get(STORE_AUDIO)!;
  const migratedRec = migratedSessionsStore.records.get('legacy_sess_1');
  assert(
    'Nâng cấp IndexedDB v1 (keyPath: id) -> v3 (keyPath: sessionId) không làm mất lịch sử hay bản ghi âm',
    'IndexedDB Migration',
    migratedSessionsStore.keyPath === 'sessionId' &&
      Boolean(migratedRec && migratedRec.sessionId === 'legacy_sess_1') &&
      migratedAudiosStore.records.has('legacy_sess_1_q1'),
    `Sessions keyPath=${migratedSessionsStore.keyPath}, preserved=${migratedSessionsStore.records.size}, audios=${migratedAudiosStore.records.size}`
  );

  // -------------------------------------------------------------------------
  // 6. REAL HTTP ENDPOINT & CAPABILITY AUTH TESTS AGAINST ISOLATED EXPRESS APP
  // -------------------------------------------------------------------------
  process.env.OPIC_SKIP_LISTEN = '1';
  const { createApp } = await import('../server');
  const tmpHttpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_http_test_'));
  const httpQuotaMgr = new DurableQuotaManager({
    dataDir: tmpHttpDir,
    isProduction: false,
    hasDurableStorageConfig: true,
  });
  const httpApp = createApp({
    dataDir: tmpHttpDir,
    quotaManager: httpQuotaMgr,
  });
  const server = http.createServer(httpApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const sessListRes = await fetch(`${baseUrl}/api/exam/sessions`);
    const genRes = await fetch(`${baseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        surveyProfile: baseSurvey,
        difficulty: 5,
        timerSeconds: 60,
        consentAccepted: true,
      }),
    });
    const setCookieHeader = genRes.headers.get('set-cookie') || '';
    const genData: any = await genRes.json();
    const sessionId = genData?.session?.sessionId;
    const capabilityStripped =
      !('capabilityHash' in (genData?.session || {})) &&
      !('ownerIdHash' in (genData?.session || {}));
    const hasPartitionedCookie =
      setCookieHeader.includes('opic_owner_cap=') &&
      setCookieHeader.toLowerCase().includes('httponly') &&
      setCookieHeader.toLowerCase().includes('samesite=none') &&
      setCookieHeader.toLowerCase().includes('secure') &&
      setCookieHeader.toLowerCase().includes('partitioned');

    const getUnauthRes = await fetch(`${baseUrl}/api/exam/session/${sessionId}`);
    const cookiePair = setCookieHeader.split(';')[0];
    const getAuthRes = await fetch(`${baseUrl}/api/exam/session/${sessionId}`, {
      headers: { Cookie: cookiePair },
    });

    // Cross-origin CSRF attempt MUST be blocked with 403
    const csrfRes = await fetch(`${baseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({ sessionId, consentAccepted: true, answers: [] }),
    });

    // Temporarily set non-secret dummy string only to exercise capability 401, dup 400, and empty no_audio 200 (0 Gemini calls)
    const prevKeyForRouteTest = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test_non_secret_route_validation_only';
    let unauthGradeStatus = 0;
    let dupGradeStatus = 0;
    let noAudioGradeStatus = 0;
    let noAudioAllNull = false;

    try {
      const unauthGradeRes = await fetch(`${baseUrl}/api/exam/grade-audio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ sessionId, consentAccepted: true, answers: [] }),
      });
      unauthGradeStatus = unauthGradeRes.status;

      const dupGradeRes = await fetch(`${baseUrl}/api/exam/grade-audio`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: baseUrl,
        },
        body: JSON.stringify({
          sessionId,
          consentAccepted: true,
          answers: [{ qNumber: 1 }, { qNumber: 1 }],
        }),
      });
      dupGradeStatus = dupGradeRes.status;

      const emptyAnswers = genData.session.plan.items.map((it: any) => ({
        qNumber: it.qNumber,
        questionId: it.question.id,
        audioBase64: '',
        mimeType: '',
        durationMs: 0,
      }));
      const noAudioRes = await fetch(`${baseUrl}/api/exam/grade-audio`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: baseUrl,
        },
        body: JSON.stringify({
          sessionId,
          consentAccepted: true,
          answers: emptyAnswers,
        }),
      });
      noAudioGradeStatus = noAudioRes.status;
      const noAudioData: any = await noAudioRes.json();
      noAudioAllNull =
        noAudioData?.report?.gradedCount === 0 &&
        noAudioData?.report?.averageScore === null &&
        Array.isArray(noAudioData?.report?.questionResults) &&
        noAudioData.report.questionResults.length === 15 &&
        noAudioData.report.questionResults.every(
          (r: any) => r.status === 'no_audio' && r.score === null
        );
    } finally {
      if (prevKeyForRouteTest === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKeyForRouteTest;
    }

    assert(
      'HTTP Security & Route Pipeline: 404 listing, Cookie HttpOnly+SameSite=None+Secure+Partitioned, 403 CSRF, 401 thiếu cookie, 400 trùng lặp, 200 câu trống score=null',
      'HTTP Security',
      sessListRes.status === 404 &&
        genRes.status === 200 &&
        hasPartitionedCookie &&
        capabilityStripped &&
        getUnauthRes.status === 401 &&
        getAuthRes.status === 200 &&
        csrfRes.status === 403 &&
        unauthGradeStatus === 401 &&
        dupGradeStatus === 400 &&
        noAudioGradeStatus === 200 &&
        noAudioAllNull,
      `cookiePartitioned=${hasPartitionedCookie}, csrf=${csrfRes.status}, unauthGrade=${unauthGradeStatus}, dup=${dupGradeStatus}, noAudio=${noAudioGradeStatus}(null=${noAudioAllNull})`
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpHttpDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 7. EVA IMAGE ASSET & STRICT FEMALE ENGLISH VOICE SELECTION TESTS
  // -------------------------------------------------------------------------
  const evaAssetPath = path.resolve(process.cwd(), 'public/assets/eva.png');
  const evaExists = fs.existsSync(evaAssetPath);
  const evaHeaderHex = evaExists
    ? fs.readFileSync(evaAssetPath).subarray(0, 4).toString('hex')
    : '';
  assert(
    'Asset ảnh Eva tồn tại tĩnh tại public/assets/eva.png với định dạng PNG hợp lệ',
    'Eva Asset & Voice',
    evaExists && evaHeaderHex === '89504e47',
    `Exists=${evaExists}, PNG header=${evaHeaderHex}`
  );

  // Test 7a: David + Zira -> MUST pick Zira
  const davidVoice: VoiceLike = { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US', default: true };
  const ziraVoice: VoiceLike = { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US', default: false };
  const markVoice: VoiceLike = { name: 'Microsoft Mark - English (United States)', lang: 'en-US' };
  const pickedDavidVsZira = selectFemaleEnglishVoice([davidVoice, markVoice, ziraVoice]);
  assert(
    'Danh sách có David + Mark + Zira phải chọn đúng giọng nữ Zira (bỏ qua David/default)',
    'Eva Asset & Voice',
    pickedDavidVsZira?.name === ziraVoice.name,
    `Selected=${pickedDavidVsZira?.name || 'null'}`
  );

  function createMockSynth(initialVoices: VoiceLike[]) {
    let voices = [...initialVoices];
    const spoken: UtteranceLike[] = [];
    const listeners = new Set<() => void>();
    const synth: SpeechSynthesisLike = {
      speaking: false,
      getVoices: () => voices,
      speak: (u: UtteranceLike) => {
        spoken.push(u);
        u.onstart?.();
        setTimeout(() => u.onend?.(), 5);
      },
      cancel: () => {},
      addEventListener: (_t, cb) => listeners.add(cb),
      removeEventListener: (_t, cb) => listeners.delete(cb),
    };
    const makeUtterance = (text: string): UtteranceLike => ({
      text,
      voice: null,
      lang: '',
      rate: 1,
      pitch: 1,
      onstart: null,
      onend: null,
      onerror: null,
    });
    return {
      synth,
      spoken,
      makeUtterance,
      emitVoicesChanged: (nextVoices: VoiceLike[]) => {
        voices = [...nextVoices];
        for (const cb of listeners) cb();
      },
    };
  }

  // Test 7b: Empty initial getVoices(), delayed voiceschanged -> still picks female English voice
  const delayedMock = createMockSynth([]);
  const delayedSpeaker = new SpeechSpeaker(delayedMock.synth, delayedMock.makeUtterance);
  const delayedResult = await new Promise<{ voiceName: string | null; lang: string; pitch: number; rate: number }>((resolve) => {
    delayedSpeaker.speak(
      'Tell me about your favorite music.',
      undefined,
      () => {
        const u = delayedMock.spoken[0];
        resolve({
          voiceName: u?.voice?.name || null,
          lang: u?.lang || '',
          pitch: u?.pitch || 0,
          rate: u?.rate || 0,
        });
      },
      () => resolve({ voiceName: null, lang: '', pitch: 0, rate: 0 }),
      { sessionKey: 'sess_delayed', voiceWaitTimeoutMs: 500 }
    );
    setTimeout(() => {
      delayedMock.emitVoicesChanged([
        { name: 'Google UK English Male', lang: 'en-GB' },
        { name: 'Microsoft Sonia Online (Natural) - English (United Kingdom)', lang: 'en-GB' },
      ]);
    }, 35);
  });
  assert(
    'getVoices() ban đầu rỗng + voiceschanged đến trễ vẫn chọn đúng giọng nữ en-GB, pitch=1.0, rate=0.95',
    'Eva Asset & Voice',
    delayedResult.voiceName?.includes('Sonia') === true &&
      delayedResult.lang === 'en-GB' &&
      delayedResult.pitch === 1.0 &&
      delayedResult.rate === 0.95,
    `Voice=${delayedResult.voiceName}, lang=${delayedResult.lang}, pitch=${delayedResult.pitch}, rate=${delayedResult.rate}`
  );

  // Test 7c: Male-only voices -> MUST NOT play male voice and MUST report EVA_VOICE_UNAVAILABLE_MSG
  const maleOnlyMock = createMockSynth([
    davidVoice,
    markVoice,
    { name: 'Google UK English Male', lang: 'en-GB' },
    { name: 'Daniel', lang: 'en-GB' },
  ]);
  const maleOnlySpeaker = new SpeechSpeaker(maleOnlyMock.synth, maleOnlyMock.makeUtterance);
  const maleOnlyMsg = await new Promise<string>((resolve) => {
    maleOnlySpeaker.speak(
      'Describe your hometown.',
      undefined,
      () => resolve('UNEXPECTED_PLAY'),
      (err) => resolve(err.message),
      { sessionKey: 'sess_male_only', voiceWaitTimeoutMs: 200 }
    );
  });
  assert(
    'Chỉ có giọng nam -> không phát giọng nam và báo ngắn "Giọng Eva chưa sẵn sàng"',
    'Eva Asset & Voice',
    maleOnlyMock.spoken.length === 0 && maleOnlyMsg === EVA_VOICE_UNAVAILABLE_MSG,
    `SpokenCount=${maleOnlyMock.spoken.length}, Message="${maleOnlyMsg}"`
  );

  // Test 7d: Play 1 and Play 2 (replay) use the EXACT SAME locked session female voice even if new female voices appear later
  const replayMock = createMockSynth([
    davidVoice,
    ziraVoice,
    { name: 'Microsoft Jenny Online (Natural)', lang: 'en-US' },
  ]);
  const replaySpeaker = new SpeechSpeaker(replayMock.synth, replayMock.makeUtterance);
  await new Promise<void>((resolve) => {
    replaySpeaker.speak('Question first play', undefined, () => resolve(), () => resolve(), {
      sessionKey: 'sess_replay',
    });
  });
  // Mutate available voices order between play 1 and play 2 to verify lock
  replayMock.emitVoicesChanged([
    { name: 'Samantha', lang: 'en-US' },
    { name: 'Microsoft Aria Online', lang: 'en-US' },
    ziraVoice,
  ]);
  await new Promise<void>((resolve) => {
    replaySpeaker.speak('Question second play', undefined, () => resolve(), () => resolve(), {
      sessionKey: 'sess_replay',
    });
  });
  const firstVoiceName = replayMock.spoken[0]?.voice?.name;
  const secondVoiceName = replayMock.spoken[1]?.voice?.name;
  assert(
    'Lượt đọc đầu và lượt nghe lại dùng cùng một giọng nữ cố định trong suốt phiên thi',
    'Eva Asset & Voice',
    replayMock.spoken.length === 2 &&
      Boolean(firstVoiceName) &&
      firstVoiceName === secondVoiceName,
    `Play1="${firstVoiceName}", Play2="${secondVoiceName}"`
  );

  // -------------------------------------------------------------------------
  // 8. SESSION RECOVERY, MULTI-EXAM OWNER COOKIE, IDEMPOTENCY & AUTO-CONTINUE (0 GEMINI CALLS)
  // -------------------------------------------------------------------------
  const tmpRecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_rec_test_'));
  const recQuotaMgr = new DurableQuotaManager({
    dataDir: tmpRecDir,
    isProduction: false,
    hasDurableStorageConfig: true,
  });

  let fakeTransportCalls = 0;
  let fakeDelayMs = 0;
  const makeFakeWavBase64 = (seedByte: number) => {
    const buf = Buffer.alloc(600, seedByte);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(592, 4);
    buf.write('WAVEfmt ', 8);
    return buf.toString('base64');
  };

  const fakeTransport = async (params: { contents: any; config: any }) => {
    fakeTransportCalls += 1;
    if (fakeDelayMs > 0) {
      await new Promise((r) => setTimeout(r, fakeDelayMs));
    }
    const textPart = params.contents?.parts?.[1]?.text || '';
    const match = textPart.match(/questionId:\s*([^\s\n]+)/);
    const qId = match ? match[1] : 'unknown';
    return {
      text: JSON.stringify({
        questionId: qId,
        detectedSpeechStatus: 'speech',
        insufficientData: false,
        transcript: 'I work at a tech company in Hanoi and I go there by motorbike.',
        score: 4,
        dimensions: { content: 4, grammar: 4, vocabulary: 4, fluency: 4, pronunciation: 4 },
        confidenceNote: 'Mic trình duyệt giới hạn độ chính xác phát âm.',
        criteriaFeedback: {
          content: 'Trả lời đúng trọng tâm.',
          grammar: 'Câu đơn rõ ràng.',
          vocabulary: 'Từ vựng phù hợp.',
          fluency: 'Tạm ổn.',
          pronunciation: 'Nghe rõ.',
        },
        grammarCorrections: [],
        suggestedAnswer: 'I currently work as a software engineer in Hanoi.',
        practicalImprovement: 'Thêm chi tiết lý do và ví dụ cụ thể.',
        priority: 'MEDIUM',
      }),
    };
  };

  const mockRecVerifyToken: VerifyIdTokenFn = async (idToken: string) => {
    if (idToken === 'test_google_user_rec') {
      return {
        uid: 'uid_rec_user_1',
        email: 'rec1@example.com',
        emailVerified: true,
        displayName: 'Rec Test User',
      };
    }
    return null;
  };

  const recApp = createApp({
    dataDir: tmpRecDir,
    quotaManager: recQuotaMgr,
    generateContentFn: fakeTransport,
    gradeBudgetMs: 45, // Tight budget triggers 504 partial timeout after 1st batch when fakeDelayMs=30
    verifyIdTokenFn: mockRecVerifyToken,
  });
  const recServer = http.createServer(recApp);
  await new Promise<void>((resolve) => recServer.listen(0, '127.0.0.1', resolve));
  const recAddr = recServer.address() as { port: number };
  const recBaseUrl = `http://127.0.0.1:${recAddr.port}`;

  // Simple in-memory browser cookie jar + IDB map simulator
  function makeCookieFetch(origin: string, bearerToken?: string) {
    const cookies = new Map<string, string>();
    const wrappedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const cookieStr = Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', origin);
      if (cookieStr) headers.set('Cookie', cookieStr);
      if (bearerToken && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${bearerToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      const sc = res.headers.get('set-cookie');
      if (sc) {
        const firstPair = sc.split(';')[0];
        const eqIdx = firstPair.indexOf('=');
        if (eqIdx > 0) {
          cookies.set(firstPair.slice(0, eqIdx).trim(), firstPair.slice(eqIdx + 1).trim());
        }
      }
      return res;
    };
    return { cookies, fetchFn: wrappedFetch as typeof fetch };
  }

  const prevKeyRec = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test_non_secret_fake_transport_only';

  try {
    // 8a. Create Exam A -> lose server session -> auto-recover from IDB 15 IDs -> grade via fake transport
    const browserJar = makeCookieFetch(recBaseUrl, 'test_google_user_rec');
    const idbRecoveryMap = new Map<string, string>();

    const planARes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({
        surveyProfile: baseSurvey,
        difficulty: 4,
        timerSeconds: 90,
        consentAccepted: true,
        seed: 'rec_exam_a',
      }),
    });
    const planAData: any = await planARes.json();
    const planA = planAData.session.plan;

    // Create Exam B right after Exam A on the same browser cookie jar
    const planBRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({
        surveyProfile: baseSurvey,
        difficulty: 3,
        timerSeconds: 60,
        consentAccepted: true,
        seed: 'rec_exam_b',
      }),
    });
    const planBData: any = await planBRes.json();
    const planB = planBData.session.plan;

    // 8b assertion: Exam A MUST STILL BE READABLE & GRADABLE by the same owner after creating Exam B; another browser gets 401
    const readAAfterBRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/session/${planA.id}`);
    const emptyAnswersA = planA.items.map((it: any) => ({
      qNumber: it.qNumber,
      questionId: it.question.id,
      audioBase64: '',
      mimeType: '',
      durationMs: 0,
    }));
    const gradeAAfterBRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: planA.id, consentAccepted: true, answers: emptyAnswersA }),
    });
    const otherBrowserGetARes = await fetch(`${recBaseUrl}/api/exam/session/${planA.id}`);

    assert(
      'Làm bài B rồi quay lại bài A vẫn đọc & chấm được A (cùng owner cookie), thiết bị khác vẫn bị chặn 401',
      'Session Recovery & Multi-Exam',
      readAAfterBRes.status === 200 &&
        gradeAAfterBRes.status === 200 &&
        otherBrowserGetARes.status === 401,
      `OwnerGetA=${readAAfterBRes.status}, OwnerGradeA=${gradeAAfterBRes.status}, OtherGetA=${otherBrowserGetARes.status}`
    );

    // Now simulate server restart losing Exam A session AND wipe browser cookie (pre-cookie/lost-session case)
    deleteSessionForTest(planA.id, tmpRecDir);
    browserJar.cookies.clear();

    const payload2Audio13Empty = planA.items.map((it: any, idx: number) => ({
      qNumber: it.qNumber,
      questionId: it.question.id,
      recordingId: `rec_${idx + 1}`,
      audioBase64: idx < 2 ? makeFakeWavBase64(idx + 10) : '',
      mimeType: idx < 2 ? 'audio/wav' : '',
      durationMs: idx < 2 ? 4000 : 0,
      byteSize: idx < 2 ? 600 : 0,
      isLikelySilent: idx >= 2,
      waveformPeaks: [],
    }));

    const callsBefore8a = fakeTransportCalls;
    const rec8aRes = await runGradingWithRecoveryAndAutoContinue({
      plan: planA,
      payloadAnswers: payload2Audio13Empty,
      practiceCapPreference: '90s',
      getMappedGradingSessionId: async (id) => idbRecoveryMap.get(id) || null,
      saveMappedGradingSessionId: async (id, gId) => {
        idbRecoveryMap.set(id, gId);
      },
      fetchFn: browserJar.fetchFn,
      baseUrl: recBaseUrl,
      retryDelayMs: 10,
    });

    const mappedGId = idbRecoveryMap.get(planA.id) || '';
    const readRecSessionRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/session/${mappedGId}`);
    const readRecSessionData: any = await readRecSessionRes.json();

    assert(
      'IDB còn bài nhưng server mất session (404) -> tự động recover -> chấm thành công bằng fake transport (0 call Gemini)',
      'Session Recovery & Multi-Exam',
      rec8aRes.ok === true &&
        rec8aRes.recoveredUsed === true &&
        mappedGId.startsWith('rec_') &&
        rec8aRes.report.gradedCount === 2 &&
        rec8aRes.report.averageScore === 4.0 &&
        fakeTransportCalls - callsBefore8a === 2 &&
        readRecSessionData?.plan?.items?.[0]?.question?.question === planA.items[0].question.question,
      `recovered=${rec8aRes.ok ? rec8aRes.recoveredUsed : false}, graded=${rec8aRes.ok ? rec8aRes.report.gradedCount : 0}, fakeCalls=${fakeTransportCalls - callsBefore8a}`
    );

    // Still can read Exam B OR wait: when browserJar wiped cookie for Exam A test, Exam A got a fresh owner cookie.
    // Let's also verify within the SAME cookie jar: duplicate recover-session reuses gradingSessionId and re-grading hits cache!
    const dupRecRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/recover-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localExamId: planA.id,
        questionIds: planA.items.map((it: any) => it.question.id),
        timerSeconds: 90,
      }),
    });
    const dupRecData: any = await dupRecRes.json();

    // Retry grading via runGradingWithRecoveryAndAutoContinue -> reuses mapped id + cache -> 0 new fake calls & quota unchanged
    const quotaBeforeRetry = await recQuotaMgr.getQuotaStatus();
    const callsBeforeDupRetry = fakeTransportCalls;
    const retry8aRes = await runGradingWithRecoveryAndAutoContinue({
      plan: planA,
      payloadAnswers: payload2Audio13Empty,
      practiceCapPreference: '90s',
      getMappedGradingSessionId: async (id) => idbRecoveryMap.get(id) || null,
      saveMappedGradingSessionId: async (id, gId) => {
        idbRecoveryMap.set(id, gId);
      },
      fetchFn: browserJar.fetchFn,
      baseUrl: recBaseUrl,
      retryDelayMs: 10,
    });
    const quotaAfterRetry = await recQuotaMgr.getQuotaStatus();

    assert(
      'Duplicate recovery/retry tái sử dụng đúng gradingSessionId & cache (không tạo thêm bài/quota/call)',
      'Session Recovery & Multi-Exam',
      dupRecRes.status === 200 &&
        dupRecData.reused === true &&
        dupRecData.gradingSessionId === mappedGId &&
        retry8aRes.ok === true &&
        fakeTransportCalls === callsBeforeDupRetry &&
        quotaAfterRetry.examsUsedToday === quotaBeforeRetry.examsUsedToday &&
        quotaAfterRetry.audioUsedToday === quotaBeforeRetry.audioUsedToday,
      `reused=${dupRecData.reused}, newCalls=${fakeTransportCalls - callsBeforeDupRetry}, examsUsed=${quotaAfterRetry.examsUsedToday}`
    );

    // 8c. Partial 504 auto-continue completes 6-audio batch across 2 automatic rounds WITHOUT extra user click
    fakeDelayMs = 60; // 1st batch (3 calls) takes ~60ms > 45ms budget -> returns 504 partialProgress(3), then Round 2 completes remaining 3!
    const freshJar = makeCookieFetch(recBaseUrl);
    const planCRes = await freshJar.fetchFn(`${recBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({
        surveyProfile: baseSurvey,
        difficulty: 4,
        timerSeconds: 90,
        consentAccepted: true,
        seed: 'rec_exam_c_partial',
      }),
    });
    const planCData: any = await planCRes.json();
    const planC = planCData.session.plan;
    const payload6Audio9Empty = planC.items.map((it: any, idx: number) => ({
      qNumber: it.qNumber,
      questionId: it.question.id,
      recordingId: `rec_c_${idx + 1}`,
      audioBase64: idx < 6 ? makeFakeWavBase64(idx + 30) : '',
      mimeType: idx < 6 ? 'audio/wav' : '',
      durationMs: idx < 6 ? 4000 : 0,
      byteSize: idx < 6 ? 600 : 0,
      isLikelySilent: idx >= 6,
      waveformPeaks: [],
    }));
    const idbMapC = new Map<string, string>();
    const callsBeforeAuto = fakeTransportCalls;
    const partialAutoRes = await runGradingWithRecoveryAndAutoContinue({
      plan: planC,
      payloadAnswers: payload6Audio9Empty,
      practiceCapPreference: '90s',
      getMappedGradingSessionId: async (id) => idbMapC.get(id) || null,
      saveMappedGradingSessionId: async (id, gId) => {
        idbMapC.set(id, gId);
      },
      fetchFn: freshJar.fetchFn,
      baseUrl: recBaseUrl,
      maxRounds: 5,
      retryDelayMs: 5,
    });
    fakeDelayMs = 0;

    // Also test that 429 AND 504 with zero progress both stop immediately without looping
    const mock429Fetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: 'Đã đạt hạn mức tối đa 3 bài/ngày.',
          errorCode: 'QUOTA_EXHAUSTED',
          httpStatus: 429,
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    let calls429 = 0;
    const res429 = await runGradingWithRecoveryAndAutoContinue({
      plan: planB,
      payloadAnswers: payload6Audio9Empty,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: (async (u: any, i: any) => {
        calls429 += 1;
        return mock429Fetch(u, i);
      }) as typeof fetch,
      maxRounds: 5,
      retryDelayMs: 5,
    });

    let callsNoProg = 0;
    const resNoProg = await runGradingWithRecoveryAndAutoContinue({
      plan: planB,
      payloadAnswers: payload6Audio9Empty,
      initialAudioProgressCount: 2,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: (async () => {
        callsNoProg += 1;
        return new Response(
          JSON.stringify({
            error: 'Không có tiến độ mới.',
            errorCode: 'PARTIAL_TIMEOUT',
            httpStatus: 504,
            partialProgress: {
              completedCount: 2,
              gradedOrEvaluatedCount: 2,
              remainingCount: 13,
              completedItems: [],
            },
          }),
          { status: 504, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch,
      maxRounds: 5,
      retryDelayMs: 5,
    });

    assert(
      'Auto-continue tự hoàn tất khi 504 có tiến độ (6 câu qua 2 lượt) và dừng ngay khi 429 hoặc không có tiến độ',
      'Session Recovery & Multi-Exam',
      partialAutoRes.ok === true &&
        partialAutoRes.roundsUsed >= 2 &&
        partialAutoRes.report.gradedCount === 6 &&
        fakeTransportCalls - callsBeforeAuto === 6 &&
        res429.ok === false &&
        res429.stopAutoRetry === true &&
        calls429 === 1 &&
        resNoProg.ok === false &&
        resNoProg.errorCode === 'PARTIAL_NO_PROGRESS' &&
        callsNoProg === 1,
      `rounds=${partialAutoRes.ok ? partialAutoRes.roundsUsed : 0}, graded=${partialAutoRes.ok ? partialAutoRes.report.gradedCount : 0}, stop429Calls=${calls429}, noProgCalls=${callsNoProg}`
    );

    // 8d. Reject fake client plan / non-bank questionId + never trust spoofed question text
    const validIds = planA.items.map((it: any) => it.question.id);
    const nonBankIds = [...validIds.slice(0, 14), 'q_fake_injected_outside_bank'];
    const nonBankRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/recover-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localExamId: 'fake_local_exam_1',
        questionIds: nonBankIds,
      }),
    });
    const nonBankData: any = await nonBankRes.json();

    const dupIds = [...validIds.slice(0, 14), validIds[1]];
    const dupIdsRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/recover-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localExamId: 'fake_local_exam_2',
        questionIds: dupIds,
      }),
    });

    // Send valid IDs along with a spoofed clientPlan -> server MUST ignore spoofed question text and keep authoritative bank text
    const spoofedPlanRes = await browserJar.fetchFn(`${recBaseUrl}/api/exam/recover-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localExamId: 'spoofed_text_exam_3',
        questionIds: validIds,
        clientPlan: {
          bankHash: 'spoofed_hash',
          items: planA.items.map((it: any) => ({
            ...it,
            question: { ...it.question, question: 'SPOOFED FAKE QUESTION TEXT' },
          })),
        },
      }),
    });
    const spoofedData: any = await spoofedPlanRes.json();

    assert(
      'Từ chối câu hỏi ngoài bank (422) / trùng ID (400) & không tin text/hash giả từ client',
      'Session Recovery & Multi-Exam',
      nonBankRes.status === 422 &&
        nonBankData?.errorCode === 'QUESTION_NOT_FOUND_IN_BANK' &&
        Array.isArray(nonBankData?.missingQuestionIds) &&
        nonBankData.missingQuestionIds.includes('q_fake_injected_outside_bank') &&
        dupIdsRes.status === 400 &&
        dupIdsRes.status === 400 &&
        spoofedPlanRes.status === 200 &&
        spoofedData?.session?.plan?.items?.[1]?.question?.question === planA.items[1].question.question &&
        spoofedData?.session?.plan?.bankHash === planA.bankHash,
      `nonBank=${nonBankRes.status}(${nonBankData?.errorCode}), dup=${dupIdsRes.status}, bankHashAuth=${spoofedData?.session?.plan?.bankHash === planA.bankHash}`
    );
  } finally {
    if (prevKeyRec === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeyRec;
    await new Promise<void>((resolve) => recServer.close(() => resolve()));
    fs.rmSync(tmpRecDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 9. EXACT 5-PART 71-OPTION REFERENCE SURVEY VERIFICATION
  // -------------------------------------------------------------------------
  const part4AllIds = new Set([
    ...PART4_ACTIVITIES_OPTIONS.map((o) => o.id),
    ...PART4_HOBBIES_OPTIONS.map((o) => o.id),
    ...PART4_SPORTS_OPTIONS.map((o) => o.id),
    ...PART4_TRAVEL_OPTIONS.map((o) => o.id),
  ]);
  const horsebackIdx = PART4_SPORTS_OPTIONS.findIndex((o) => o.label === 'Cưỡi ngựa');
  const joggingIdx = PART4_SPORTS_OPTIONS.findIndex((o) => o.label === 'Chạy bộ nhẹ');
  const hasStandaloneRunning = PART4_SPORTS_OPTIONS.some((o) => o.label === 'Chạy bộ');
  const diffExactOk =
    DIFFICULTY_LEVELS.length === 6 &&
    DIFFICULTY_LEVELS[0].label === 'NM' &&
    DIFFICULTY_LEVELS[0].description === 'Tôi nói được trong 10 từ trở xuống.' &&
    DIFFICULTY_LEVELS[5].label === 'AL' &&
    DIFFICULTY_LEVELS[5].description.startsWith(
      'Tôi thảo luận được mọi vấn đề trang trọng và thân mật'
    );

  assert(
    'Khảo sát tham chiếu đúng 5 phần, 71 mục Phần 4 (19+15+32+5), không có "Chạy bộ" riêng, đúng 6 mô tả NM..AL',
    'Survey V2 Reference',
    PART1_WORK_FIELD_OPTIONS.length === 4 &&
      PART1_TEACHER_LEVEL_OPTIONS.length === 3 &&
      PART1_WORK_EXPERIENCE_OPTIONS.length === 3 &&
      PART2_CURRENT_CLASS_OPTIONS.length === 3 &&
      PART2_RECENT_EDU_OPTIONS.length === 4 &&
      PART3_LIVING_OPTIONS.length === 5 &&
      PART4_ACTIVITIES_OPTIONS.length === 19 &&
      PART4_HOBBIES_OPTIONS.length === 15 &&
      PART4_SPORTS_OPTIONS.length === 32 &&
      PART4_TRAVEL_OPTIONS.length === 5 &&
      part4AllIds.size === 71 &&
      PART5_CONCERN_OPTIONS.length === 5 &&
      horsebackIdx >= 0 &&
      joggingIdx === horsebackIdx + 1 &&
      !hasStandaloneRunning &&
      diffExactOk,
    `P4=${PART4_ACTIVITIES_OPTIONS.length}+${PART4_HOBBIES_OPTIONS.length}+${PART4_SPORTS_OPTIONS.length}+${PART4_TRAVEL_OPTIONS.length}=${part4AllIds.size}, CuoiNgua->ChayBoNhe=${horsebackIdx}->${joggingIdx}`
  );

  // -------------------------------------------------------------------------
  // 10. STRICT V2 SURVEY SERVER VALIDATION (HTTP 400 vs HTTP 200)
  // -------------------------------------------------------------------------
  const validTeacherV2: SurveyProfile = {
    surveyVersion: 2,
    part1Work: {
      field: 'teacher_educator',
      teacherLevel: 'higher_ed',
      currentlyWorking: true,
      workExperience: 'experienced',
      isManager: true,
    },
    part2Education: {
      isStudent: true,
      currentClassType: 'language_class',
    },
    part3Living: 'non_family_house_apt',
    part4Selections: {
      activities: ['act_movies', 'act_park'],
      hobbies: ['hob_listen_music', 'hob_cooking'],
      sports: ['sport_jogging'],
      travel: ['travel_dom_leisure'],
    },
    part5Topics: ['environment', 'global_workplace', 'communication'],
    difficulty: 5,
    timerSeconds: 90,
  };

  const validStudentV2: SurveyProfile = {
    surveyVersion: 2,
    part1Work: { field: 'no_work_experience' },
    part2Education: { isStudent: true, currentClassType: 'college_degree' },
    part3Living: 'school_dorm',
    part4Selections: {
      activities: ['act_movies', 'act_concert', 'act_museum'],
      hobbies: ['hob_listen_music', 'hob_pets'],
      sports: [PART4_NONE_SPORT_ID],
      travel: ['travel_stay_home'],
    },
    part5Topics: ['human_rights', 'society_culture', 'communication'],
    difficulty: 2,
    timerSeconds: 60,
  };

  const tmpValDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_v2val_test_'));
  const valApp = createApp({
    dataDir: tmpValDir,
    quotaManager: new DurableQuotaManager({
      dataDir: tmpValDir,
      isProduction: false,
      hasDurableStorageConfig: true,
    }),
  });
  const valServer = http.createServer(valApp);
  await new Promise<void>((resolve) => valServer.listen(0, '127.0.0.1', resolve));
  const valAddr = valServer.address() as { port: number };
  const valBaseUrl = `http://127.0.0.1:${valAddr.port}`;

  try {
    const postPlan = (surveyPayload: any) =>
      fetch(`${valBaseUrl}/api/exam/generate-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: valBaseUrl },
        body: JSON.stringify({
          surveyProfile: surveyPayload,
          difficulty: surveyPayload.difficulty ?? 4,
          timerSeconds: surveyPayload.timerSeconds ?? 90,
          consentAccepted: true,
        }),
      });

    const invalidCases = [
      // < 6 Part 4 choices
      {
        ...validStudentV2,
        part4Selections: { activities: ['act_movies'], hobbies: ['hob_pets'], sports: [], travel: [] },
      },
      // sport_none combined with sport_jogging
      {
        ...validStudentV2,
        part4Selections: {
          ...validStudentV2.part4Selections!,
          sports: [PART4_NONE_SPORT_ID, 'sport_jogging'],
        },
      },
      // part5Topics !== 3
      { ...validTeacherV2, part5Topics: ['environment', 'communication'] },
      // teacher missing teacherLevel
      {
        ...validTeacherV2,
        part1Work: { field: 'teacher_educator', currentlyWorking: true, workExperience: 'experienced' },
      },
      // currentlyWorking=false with workExperience
      {
        ...validTeacherV2,
        part1Work: {
          field: 'teacher_educator',
          teacherLevel: 'k12',
          currentlyWorking: false,
          workExperience: 'experienced',
        },
      },
      // !isStudent with currentClassType
      {
        ...validStudentV2,
        part2Education: {
          isStudent: false,
          currentClassType: 'college_degree',
          recentEducationLevel: 'over_5_years_ago',
        },
      },
    ];

    const invalidStatuses = await Promise.all(invalidCases.map((c) => postPlan(c).then((r) => r.status)));
    const teacherOkRes = await postPlan(validTeacherV2);
    const teacherOkData: any = await teacherOkRes.json();
    const studentOkRes = await postPlan(validStudentV2);
    const studentOkData: any = await studentOkRes.json();

    assert(
      'Backend /api/exam/generate-plan kiểm tra nghiêm ngặt V2 (400 cho nhánh/ràng buộc sai, 200 cho giáo viên & sinh viên hợp lệ)',
      'Survey V2 Validation',
      invalidStatuses.every((st) => st === 400) &&
        teacherOkRes.status === 200 &&
        teacherOkData?.session?.plan?.items?.length === 15 &&
        teacherOkData.session.plan.items.every((it: any) => it.practiceCapSeconds === 90) &&
        studentOkRes.status === 200 &&
        studentOkData?.session?.plan?.items?.length === 15 &&
        studentOkData.session.plan.items.every((it: any) => it.practiceCapSeconds === 60),
      `InvalidStatuses=[${invalidStatuses.join(',')}], Teacher=${teacherOkRes.status}, Student=${studentOkRes.status}`
    );
  } finally {
    await new Promise<void>((resolve) => valServer.close(() => resolve()));
    fs.rmSync(tmpValDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 11. 100-SEED x 6-LEVEL STRESS MATRIX (600 EXAMS, 9,000 QUESTION SLOTS)
  // -------------------------------------------------------------------------
  const matrixProfiles: SurveyProfile[] = [
    validTeacherV2,
    validStudentV2,
    {
      surveyVersion: 2,
      part1Work: { field: 'home_business', currentlyWorking: true, workExperience: 'first_over_2m' },
      part2Education: { isStudent: false, recentEducationLevel: 'continuing_skill' },
      part3Living: 'alone_house_apt',
      part4Selections: {
        activities: ['act_shopping', 'act_car_care', 'act_home_repair'],
        hobbies: ['hob_cooking', 'hob_news'],
        sports: ['sport_swimming'],
        travel: ['travel_intl_biz'],
      },
      part5Topics: ['environment', 'human_rights', 'society_culture'],
      difficulty: 4,
      timerSeconds: 90,
    },
  ];

  const allBankTopics = bank.comboTopics.map((t) => t.topic);
  let matrixFailure = '';
  let stressExamCount = 0;

  for (let seedIdx = 0; seedIdx < 100; seedIdx++) {
    const profileTemplate = matrixProfiles[seedIdx % matrixProfiles.length];
    const seedKey = `stress_seed_${seedIdx}`;
    const levelPlans = new Map<DifficultyLevel, ReturnType<typeof generateAuthoritativeExamPlan>>();

    for (const lvl of [1, 2, 3, 4, 5, 6] as DifficultyLevel[]) {
      const sProfile: SurveyProfile = {
        ...profileTemplate,
        difficulty: lvl,
        timerSeconds: seedIdx % 2 === 0 ? 90 : 60,
      };
      const mapping = mapSurveyToTopicPlan(sProfile, allBankTopics);
      try {
        const plan = generateAuthoritativeExamPlan(
          bank,
          'SURVEY',
          [],
          sProfile.timerSeconds === 60 ? '60s' : '90s',
          {
            difficulty: lvl,
            surveyProfile: sProfile,
            seed: seedKey,
          }
        );
        validateGeneratedExamPlan(plan, mapping);
        levelPlans.set(lvl, plan);
        stressExamCount += 1;
      } catch (err: any) {
        matrixFailure = `Seed=${seedIdx}, Lvl=${lvl}: ${err?.message || err}`;
        break;
      }
    }
    if (matrixFailure) break;

    const sig = (lvl: DifficultyLevel) =>
      levelPlans
        .get(lvl)!
        .items.map((it) => it.question.id)
        .join(',');
    if (sig(1) === sig(2) || sig(3) === sig(4) || sig(5) === sig(6)) {
      matrixFailure = `Seed=${seedIdx} không tách biệt được đề giữa các mức liền kề (1vs2, 3vs4 hoặc 5vs6).`;
      break;
    }
  }

  assert(
    'Ma trận kiểm thử 100 seed x 6 mức (600 đề, 9.000 câu): 0 lỗi biên độ khó/trùng lặp/cấm chéo & phân tách rõ 1vs2, 3vs4, 5vs6',
    'Stress Calibration 1-6',
    matrixFailure === '' && stressExamCount === 600,
    matrixFailure || `Đã kiểm định thành công ${stressExamCount}/600 đề (9.000 slot)`
  );

  // -------------------------------------------------------------------------
  // 12. ZERO CONTRADICTION EDGE CASE: NO WORK + NO STUDENT + NO SPORT + PRO SPECTATOR
  // -------------------------------------------------------------------------
  const strictNoWorkNoSportSurvey: SurveyProfile = {
    surveyVersion: 2,
    part1Work: { field: 'no_work_experience' },
    part2Education: { isStudent: false, recentEducationLevel: 'over_5_years_ago' },
    part3Living: 'alone_house_apt',
    part4Selections: {
      activities: ['act_movies', 'act_park', 'act_watch_pro_sports', 'act_shopping'],
      hobbies: ['hob_listen_music', 'hob_news'],
      sports: [PART4_NONE_SPORT_ID],
      travel: ['travel_stay_home'],
    },
    part5Topics: ['environment', 'society_culture', 'communication'],
    difficulty: 4,
    timerSeconds: 90,
  };
  const edgeMapping = mapSurveyToTopicPlan(strictNoWorkNoSportSurvey, allBankTopics);
  const v2CheckEdge = validateSurveyV2Payload(strictNoWorkNoSportSurvey);
  let edgeViolations = 0;
  for (const lvl of [1, 2, 3, 4, 5, 6] as DifficultyLevel[]) {
    for (let s = 0; s < 5; s++) {
      const p = generateAuthoritativeExamPlan(bank, 'SURVEY', [], '90s', {
        difficulty: lvl,
        surveyProfile: { ...strictNoWorkNoSportSurvey, difficulty: lvl },
        seed: `edge_${lvl}_${s}`,
      });
      validateGeneratedExamPlan(p, edgeMapping);
      for (const it of p.items) {
        if (edgeMapping.forbiddenTopics.includes(it.topic)) edgeViolations += 1;
      }
    }
  }
  assert(
    'Ràng buộc chống mâu thuẫn: Chưa đi làm + Không đi học + Không chơi thể thao + Xem thể thao chuyên nghiệp -> 0 câu công việc/trường học/tập thể thao/trẻ em',
    'Survey Grounding',
    v2CheckEdge.ok === true &&
      edgeMapping.topics.includes('CELEBRITIES/FAMOUS PEOPLE') &&
      edgeMapping.constraints.participatesSports === false &&
      edgeMapping.constraints.isWorkingNow === false &&
      edgeMapping.constraints.isStudentNow === false &&
      edgeMapping.constraints.hasKidsContext === false &&
      edgeViolations === 0,
    `SpectatorMapped=${edgeMapping.topics.includes('CELEBRITIES/FAMOUS PEOPLE')}, ForbiddenCount=${edgeMapping.forbiddenTopics.length}, Violations=${edgeViolations}`
  );

  // -------------------------------------------------------------------------
  // 13. LEGACY Q1 INTRO VARIANT FINGERPRINT RECOVERY
  // -------------------------------------------------------------------------
  const historicalQ1Text = 'Let’s start the interview now. Tell me something about yourself.';
  const validFp = await computeNormalizedPromptFingerprint(historicalQ1Text);
  const sampleValid15Ids = [
    'q_intro_standard',
    ...bank.comboTopics[0].questions.slice(0, 3).map((q) => q.id),
    ...bank.comboTopics[1].questions.slice(0, 3).map((q) => q.id),
    ...bank.comboTopics[2].questions.slice(0, 3).map((q) => q.id),
    ...bank.comboTopics[3].questions.slice(0, 3).map((q) => q.id),
    bank.comboTopics[4].questions[0].id,
    bank.comboTopics[5].questions[0].id,
  ];
  const recVariantOk = reconstructAuthoritativePlanFromIds({
    gradingSessionId: 'rec_hist_q1',
    questionIds: sampleValid15Ids,
    q1PromptFingerprint: validFp,
    timerSeconds: 90,
    activeBank: bank,
  });
  const recSpoofFallback = reconstructAuthoritativePlanFromIds({
    gradingSessionId: 'rec_spoof_q1',
    questionIds: sampleValid15Ids,
    q1PromptFingerprint: '0'.repeat(64),
    timerSeconds: 90,
    activeBank: bank,
  });
  const recLvl5Ok = reconstructAuthoritativePlanFromIds({
    gradingSessionId: 'rec_lvl5_q1',
    questionIds: ['q_intro_lvl5', ...sampleValid15Ids.slice(1)],
    timerSeconds: 90,
    activeBank: bank,
  });

  assert(
    'Khôi phục biến thể câu mở đầu lịch sử (q_intro_standard) qua SHA-256 allowlist & từ chối fingerprint giả',
    'Q1 Variant Recovery',
    recVariantOk.ok === true &&
      recVariantOk.plan.items[0].question.question === historicalQ1Text &&
      recSpoofFallback.ok === true &&
      recSpoofFallback.plan.items[0].question.question !== historicalQ1Text &&
      recSpoofFallback.plan.items[0].question.id === 'q_intro_standard' &&
      recLvl5Ok.ok === true &&
      recLvl5Ok.plan.difficulty === 5,
    `HistMatched=${recVariantOk.ok ? recVariantOk.plan.items[0].question.question === historicalQ1Text : false}, Lvl5=${recLvl5Ok.ok ? recLvl5Ok.plan.difficulty : 0}`
  );

  // -------------------------------------------------------------------------
  // 14. NEVER TRUST isLikelySilent TO SKIP GEMINI & REJECT UNVERIFIED SILENT CACHE
  // -------------------------------------------------------------------------
  const tmpSilentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_silent_fix_'));
  const silentQuotaMgr = new DurableQuotaManager({
    dataDir: tmpSilentDir,
    isProduction: false,
    hasDurableStorageConfig: true,
  });
  let silentFakeCalls = 0;
  const silentFakeTransport = async (params: { contents: any; config: any }) => {
    silentFakeCalls += 1;
    const textPart = params.contents?.parts?.[1]?.text || '';
    const match = textPart.match(/questionId:\s*([^\s\n]+)/);
    const qId = match ? match[1] : 'unknown';
    return {
      text: JSON.stringify({
        questionId: qId,
        detectedSpeechStatus: 'speech',
        insufficientData: false,
        transcript: 'I enjoy listening to music every evening after finishing work.',
        score: 4,
        dimensions: { content: 4, grammar: 4, vocabulary: 4, fluency: 4, pronunciation: 4 },
        confidenceNote: 'Mic trình duyệt giới hạn độ chính xác phát âm.',
        criteriaFeedback: {
          content: 'Trả lời rõ.',
          grammar: 'Đúng thì hiện tại.',
          vocabulary: 'Phù hợp.',
          fluency: 'Tự nhiên.',
          pronunciation: 'Rõ tiếng.',
        },
        grammarCorrections: [],
        suggestedAnswer: 'I love listening to pop music after work.',
        practicalImprovement: 'Thêm ví dụ ca sĩ yêu thích.',
        priority: 'LOW',
      }),
    };
  };

  const silentApp = createApp({
    dataDir: tmpSilentDir,
    quotaManager: silentQuotaMgr,
    generateContentFn: silentFakeTransport,
  });
  const silentServer = http.createServer(silentApp);
  await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
  const silentAddr = silentServer.address() as { port: number };
  const silentBaseUrl = `http://127.0.0.1:${silentAddr.port}`;
  const prevKeySilent = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test_non_secret_silent_check_only';

  try {
    // 14a. Legacy stale cache entry with status='silent' & NO modelUsed MUST be ignored
    await silentQuotaMgr.saveCachedQuestionEvaluation('cache_test_exam', {
      qNumber: 1,
      questionId: 'q_test_cache',
      topic: 'Self Introduction',
      questionType: 'Warm-up',
      questionText: 'Intro',
      status: 'silent',
      transcript: '',
      score: null,
      dimensions: { content: null, grammar: null, vocabulary: null, fluency: null, pronunciation: null },
      confidenceNote: 'Old client skip',
      criteriaFeedback: { content: '', grammar: '', vocabulary: '', fluency: '', pronunciation: '' },
      grammarCorrections: [],
      suggestedAnswer: '',
      practicalImprovement: '',
      priority: 'LOW',
      audioHash: 'hash_legacy_silent_1',
      modelUsed: '',
    });
    const staleCacheHit = silentQuotaMgr.getCachedQuestionEvaluation(
      'cache_test_exam',
      'q_test_cache',
      1,
      'hash_legacy_silent_1'
    );

    await silentQuotaMgr.saveCachedQuestionEvaluation('cache_test_exam', {
      qNumber: 2,
      questionId: 'q_test_cache_real',
      topic: 'Music',
      questionType: 'Combo',
      questionText: 'Music',
      status: 'silent',
      transcript: '',
      score: null,
      dimensions: { content: null, grammar: null, vocabulary: null, fluency: null, pronunciation: null },
      confidenceNote: 'Verified silent by Gemini',
      criteriaFeedback: { content: '', grammar: '', vocabulary: '', fluency: '', pronunciation: '' },
      grammarCorrections: [],
      suggestedAnswer: '',
      practicalImprovement: '',
      priority: 'LOW',
      audioHash: 'hash_real_silent_2',
      modelUsed: AUDIO_GRADING_MODEL,
    });
    const verifiedCacheHit = silentQuotaMgr.getCachedQuestionEvaluation(
      'cache_test_exam',
      'q_test_cache_real',
      2,
      'hash_real_silent_2'
    );

    // 14b. HTTP /api/exam/grade-audio MUST forward audio to Gemini even if client sends isLikelySilent=true
    const genRes = await fetch(`${silentBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', Origin: silentBaseUrl },
      body: JSON.stringify({
        surveyProfile: validStudentV2,
        difficulty: 2,
        timerSeconds: 60,
        consentAccepted: true,
        seed: 'silent_bypass_test',
      }),
    });
    const cookieHeader = (genRes.headers.get('set-cookie') || '').split(';')[0];
    const genJson: any = await genRes.json();
    const sPlan = genJson.session.plan;
    const silentAnswers = sPlan.items.map((it: any, idx: number) => ({
      qNumber: it.qNumber,
      questionId: it.question.id,
      recordingId: `rec_s_${idx + 1}`,
      audioBase64: idx === 0 ? makeFakeWavBase64(77) : '',
      mimeType: idx === 0 ? 'audio/wav' : '',
      durationMs: idx === 0 ? 4500 : 0,
      byteSize: idx === 0 ? 600 : 0,
      isLikelySilent: true, // Spoofed / faulty client hint MUST NOT skip Gemini!
      waveformPeaks: [],
    }));
    const gradeRes = await fetch(`${silentBaseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: silentBaseUrl,
        Cookie: cookieHeader,
      },
      body: JSON.stringify({
        sessionId: sPlan.id,
        consentAccepted: true,
        answers: silentAnswers,
      }),
    });
    const gradeJson: any = await gradeRes.json();
    const q1Eval = gradeJson?.report?.questionResults?.[0];

    assert(
      'Không bỏ qua chấm Gemini khi client gửi isLikelySilent=true & bỏ qua cache silent chưa từng qua model AI',
      'Audio Grading Fix',
      staleCacheHit === null &&
        verifiedCacheHit !== null &&
        gradeRes.status === 200 &&
        silentFakeCalls === 1 &&
        q1Eval?.status === 'graded' &&
        q1Eval?.score === 4,
      `staleHit=${String(staleCacheHit)}, verifiedHit=${Boolean(verifiedCacheHit)}, calls=${silentFakeCalls}, q1Status=${q1Eval?.status}, q1Score=${q1Eval?.score}`
    );
  } finally {
    if (prevKeySilent === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeySilent;
    await new Promise<void>((resolve) => silentServer.close(() => resolve()));
    fs.rmSync(tmpSilentDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 15. NO_WORK + ISMANAGER REJECTION & STATIC FILE DENY PROTECTION
  // -------------------------------------------------------------------------
  const invalidNoWorkManagerSurvey: SurveyProfile = {
    surveyVersion: 2,
    part1Work: {
      field: 'no_work_experience',
      isManager: true,
    },
    part2Education: { isStudent: false, recentEducationLevel: 'over_5_years_ago' },
    part3Living: 'alone_house_apt',
    part4Selections: {
      activities: ['act_movies', 'act_park'],
      hobbies: ['hob_listen_music', 'hob_cooking'],
      sports: ['sport_jogging'],
      travel: ['travel_dom_leisure'],
    },
    part5Topics: ['environment', 'global_workplace', 'communication'],
    difficulty: 4,
    timerSeconds: 90,
  };
  const noWorkManagerVal = validateSurveyV2Payload(invalidNoWorkManagerSurvey);
  assert(
    'Từ chối khảo sát no_work_experience kèm isManager: true',
    'Survey V2 Validation',
    noWorkManagerVal.ok === false && noWorkManagerVal.errorCode === 'INVALID_SURVEY_PART1_BRANCH',
    noWorkManagerVal.ok ? 'Unexpected OK' : noWorkManagerVal.error
  );

  const tmpSecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_sec_test_'));
  const secApp = createApp({
    dataDir: tmpSecDir,
    quotaManager: new DurableQuotaManager({
      dataDir: tmpSecDir,
      isProduction: false,
      hasDurableStorageConfig: true,
    }),
  });
  const secServer = http.createServer(secApp);
  await new Promise<void>((resolve) => secServer.listen(0, '127.0.0.1', resolve));
  const secAddr = secServer.address() as { port: number };
  const secBaseUrl = `http://127.0.0.1:${secAddr.port}`;
  try {
    const secSecretRes = await fetch(`${secBaseUrl}/data/owner_secret.json`);
    const secEvaRes = await fetch(`${secBaseUrl}/assets/eva.png`);
    assert(
      'Chặn truy cập trực tiếp /data/owner_secret.json (403) và cho phép /assets/eva.png (200)',
      'HTTP Security',
      secSecretRes.status === 403 && secEvaRes.status === 200,
      `SecretStatus=${secSecretRes.status}, EvaStatus=${secEvaRes.status}`
    );
  } finally {
    await new Promise<void>((resolve) => secServer.close(() => resolve()));
    fs.rmSync(tmpSecDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 16. HEALTH AVAILABILITY CODES & NON-200 ERROR PROPAGATION + PARTIAL RETRY
  // -------------------------------------------------------------------------
  const tmpErrHealthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_err_health_'));
  const lockedProdMgr = new DurableQuotaManager({
    dataDir: tmpErrHealthDir,
    isProduction: true,
    hasDurableStorageConfig: false,
    enforceQuota: true,
    requireDurableStorage: true,
  });
  const devErrMgr = new DurableQuotaManager({
    dataDir: tmpErrHealthDir,
    isProduction: false,
    hasDurableStorageConfig: true,
    enforceQuota: true,
    requireDurableStorage: true,
  });

  let errTestCallCount = 0;
  let failQ1Upstream = true;
  const errTestTransport = async (params: { contents: any; config: any }) => {
    errTestCallCount += 1;
    const textPart = params.contents?.parts?.[1]?.text || '';
    const match = textPart.match(/questionId:\s*([^\s\n]+)/);
    const qId = match ? match[1] : 'unknown';
    const isQ1 = textPart.includes('Question Number: Q1\n');
    if (isQ1 && failQ1Upstream) {
      throw new Error('Upstream Gemini 503 temporary overload');
    }
    return {
      text: JSON.stringify({
        questionId: qId,
        detectedSpeechStatus: 'speech',
        insufficientData: false,
        transcript: 'I enjoy relaxing with music on weekends.',
        score: 4,
        dimensions: { content: 4, grammar: 4, vocabulary: 4, fluency: 4, pronunciation: 4 },
        confidenceNote: 'Mic trình duyệt giới hạn độ chính xác phát âm.',
        criteriaFeedback: {
          content: 'Trả lời đúng ý.',
          grammar: 'Câu đơn ổn.',
          vocabulary: 'Phù hợp.',
          fluency: 'Tự nhiên.',
          pronunciation: 'Rõ tiếng.',
        },
        grammarCorrections: [],
        suggestedAnswer: 'I love listening to music on weekends.',
        practicalImprovement: 'Thêm ví dụ cụ thể.',
        priority: 'LOW',
      }),
    };
  };

  const lockedApp = createApp({ dataDir: tmpErrHealthDir, quotaManager: lockedProdMgr });
  const lockedServer = http.createServer(lockedApp);
  await new Promise<void>((resolve) => lockedServer.listen(0, '127.0.0.1', resolve));
  const lockedBase = `http://127.0.0.1:${(lockedServer.address() as { port: number }).port}`;

  const errApp = createApp({
    dataDir: tmpErrHealthDir,
    quotaManager: devErrMgr,
    generateContentFn: errTestTransport,
  });
  const errServer = http.createServer(errApp);
  await new Promise<void>((resolve) => errServer.listen(0, '127.0.0.1', resolve));
  const errBase = `http://127.0.0.1:${(errServer.address() as { port: number }).port}`;

  const prevKeyHealth = process.env.GEMINI_API_KEY;
  try {
    process.env.GEMINI_API_KEY = 'test_non_secret_key_for_health_check';
    const lockedHealthRes = await fetch(`${lockedBase}/api/health`);
    const lockedHealthJson: any = await lockedHealthRes.json();

    delete process.env.GEMINI_API_KEY;
    const missingKeyHealthRes = await fetch(`${errBase}/api/health`);
    const missingKeyHealthJson: any = await missingKeyHealthRes.json();

    process.env.GEMINI_API_KEY = 'test_non_secret_key_for_error_prop';
    const readyHealthRes = await fetch(`${errBase}/api/health`);
    const readyHealthJson: any = await readyHealthRes.json();

    // Generate exam and trigger Q1 503 failure while Q2 succeeds
    const genErrRes = await fetch(`${errBase}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', Origin: errBase },
      body: JSON.stringify({
        surveyProfile: validStudentV2,
        difficulty: 3,
        timerSeconds: 90,
        consentAccepted: true,
        seed: 'err_prop_seed',
      }),
    });
    const errCookie = (genErrRes.headers.get('set-cookie') || '').split(';')[0];
    const genErrJson: any = await genErrRes.json();
    const errPlan = genErrJson.session.plan;

    const makeWav = (b: number) => {
      const buf = Buffer.alloc(600, b);
      buf.write('RIFF', 0);
      buf.writeUInt32LE(592, 4);
      buf.write('WAVEfmt ', 8);
      return buf.toString('base64');
    };
    const twoAudioPayload = errPlan.items.map((it: any, idx: number) => ({
      qNumber: it.qNumber,
      questionId: it.question.id,
      recordingId: `rec_ep_${idx + 1}`,
      audioBase64: idx < 2 ? makeWav(idx + 50) : '',
      mimeType: idx < 2 ? 'audio/wav' : '',
      durationMs: idx < 2 ? 3500 : 0,
      byteSize: idx < 2 ? 600 : 0,
      isLikelySilent: false,
      waveformPeaks: [],
    }));

    const firstAttemptFlow = await runGradingWithRecoveryAndAutoContinue({
      plan: errPlan,
      payloadAnswers: twoAudioPayload,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: ((u: any, init: any) => {
        const h = new Headers(init?.headers || {});
        h.set('Origin', errBase);
        h.set('Cookie', errCookie);
        return fetch(u, { ...init, headers: h });
      }) as typeof fetch,
      baseUrl: errBase,
      retryDelayMs: 5,
    });

    const sessAfterFailRes = await fetch(`${errBase}/api/exam/session/${errPlan.id}`, {
      headers: { Cookie: errCookie },
    });
    const sessAfterFailJson: any = await sessAfterFailRes.json();

    // Now upstream recovers -> retry grades ONLY Q1 (1 extra call; Q2 hits cache!)
    failQ1Upstream = false;
    const callsBeforeManualRetry = errTestCallCount;
    const retryFlow = await runGradingWithRecoveryAndAutoContinue({
      plan: errPlan,
      payloadAnswers: twoAudioPayload,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: ((u: any, init: any) => {
        const h = new Headers(init?.headers || {});
        h.set('Origin', errBase);
        h.set('Cookie', errCookie);
        return fetch(u, { ...init, headers: h });
      }) as typeof fetch,
      baseUrl: errBase,
      retryDelayMs: 5,
    });

    // Exhaust 3 exams/day and verify /api/health reports ready=false + APP_EXAM_QUOTA_EXHAUSTED
    await devErrMgr.reserveAudioCallSlot('extra_exam_2');
    await devErrMgr.reserveAudioCallSlot('extra_exam_3');
    const examQuotaHealthRes = await fetch(`${errBase}/api/health`);
    const examQuotaHealthJson: any = await examQuotaHealthRes.json();

    assert(
      '/api/health phân tách đúng readiness/availabilityCode (DURABLE_STORAGE_REQUIRED, MISSING_API_KEY, APP_EXAM_QUOTA_EXHAUSTED, READY)',
      'Health & Error Propagation',
      lockedHealthJson.ready === false &&
        lockedHealthJson.availabilityCode === 'DURABLE_STORAGE_REQUIRED' &&
        missingKeyHealthJson.ready === false &&
        missingKeyHealthJson.availabilityCode === 'MISSING_API_KEY' &&
        readyHealthJson.ready === true &&
        readyHealthJson.availabilityCode === 'READY' &&
        examQuotaHealthJson.ready === false &&
        examQuotaHealthJson.availabilityCode === 'APP_EXAM_QUOTA_EXHAUSTED',
      `locked=${lockedHealthJson.availabilityCode}(${lockedHealthJson.ready}), missingKey=${missingKeyHealthJson.availabilityCode}(${missingKeyHealthJson.ready}), ready=${readyHealthJson.availabilityCode}(${readyHealthJson.ready}), examQuota=${examQuotaHealthJson.availabilityCode}(${examQuotaHealthJson.ready})`
    );

    assert(
      'Lỗi upstream Gemini (503) KHÔNG trả HTTP 200 giả: trả 503 + giữ Q2 trong partialEvaluations + cho phép bấm thử chấm lại chỉ gọi Q1',
      'Health & Error Propagation',
      firstAttemptFlow.ok === false &&
        firstAttemptFlow.httpStatus === 503 &&
        firstAttemptFlow.errorCode === 'AI_UPSTREAM_BUSY' &&
        firstAttemptFlow.stopAutoRetry === true &&
        firstAttemptFlow.blockManualRetry === false &&
        firstAttemptFlow.failedQuestions?.length === 1 &&
        firstAttemptFlow.failedQuestions[0].qNumber === 1 &&
        sessAfterFailJson.status !== 'graded' &&
        sessAfterFailJson.partialEvaluations?.['2']?.status === 'graded' &&
        retryFlow.ok === true &&
        retryFlow.report.gradedCount === 2 &&
        errTestCallCount - callsBeforeManualRetry === 1,
      `failStatus=${!firstAttemptFlow.ok ? firstAttemptFlow.httpStatus : 200}, blockManual=${!firstAttemptFlow.ok ? firstAttemptFlow.blockManualRetry : true}, q2Cached=${sessAfterFailJson.partialEvaluations?.['2']?.status}, retryNewCalls=${errTestCallCount - callsBeforeManualRetry}`
    );
  } finally {
    if (prevKeyHealth === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeyHealth;
    await new Promise<void>((resolve) => lockedServer.close(() => resolve()));
    await new Promise<void>((resolve) => errServer.close(() => resolve()));
    fs.rmSync(tmpErrHealthDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 17. AUTHENTIC 275 BANK, SLOT TIMERS (60/90/120), CLEAN TTS & BACKGROUND GRADER
  // -------------------------------------------------------------------------
  const bankR269 = bank.allQuestions.find((q) => q.id === 'q_Question_list_r269');
  const authenticIdsCount = bank.allQuestions.filter((q) => q.sourceTag === 'bank_original').length;
  const legacyMixedIds = [
    'q_intro_standard',
    'q_Lab_Practice_Bank_r11',
    'q_Lab_Practice_Bank_r12',
    'q_Lab_Practice_Bank_r13',
    ...bank.comboTopics[1].questions.slice(0, 3).map((q) => q.id),
    ...bank.comboTopics[2].questions.slice(0, 3).map((q) => q.id),
    ...bank.comboTopics[3].questions.slice(0, 3).map((q) => q.id),
    bank.comboTopics[4].questions[0].id,
    bank.comboTopics[5].questions[0].id,
  ];
  const recLegacyMixed = reconstructAuthoritativePlanFromIds({
    gradingSessionId: 'rec_legacy_mixed',
    questionIds: legacyMixedIds,
    timerSeconds: 90,
    activeBank: bank,
  });

  assert(
    'Ngân hàng chuẩn 275 câu (r269 là RP_EXP), khôi phục được phiên IDB cũ chứa q_Lab_Practice_Bank_* qua bảng tra cứu riêng',
    'Authentic Bank & Recovery',
    authenticIdsCount === 275 &&
      bank.comboTopics.length === 33 &&
      bank.rolePlayQuestions.length === 123 &&
      bankR269?.rpRole === 'experience' &&
      recLegacyMixed.ok === true &&
      recLegacyMixed.plan.items.length === 15,
    `Total=${authenticIdsCount}, Combos=${bank.comboTopics.length}, RP=${bank.rolePlayQuestions.length}, r269Role=${bankR269?.rpRole}, LegacyRec=${recLegacyMixed.ok}`
  );

  // 17b. Slot timers (60->90->120), 120s+ audio validation, clean Eva TTS
  const slotPlanL5 = generateAuthoritativeExamPlan(bank, 'SURVEY', [], 'slot_60_90_120', {
    difficulty: 5,
    surveyProfile: { ...validTeacherV2, difficulty: 5, timerSeconds: 'slot_60_90_120' },
    seed: 'slot_l5_check',
  });
  validateGeneratedExamPlan(slotPlanL5);
  const slotPlanL2 = generateAuthoritativeExamPlan(bank, 'SURVEY', [], 'slot_60_90_120', {
    difficulty: 2,
    surveyProfile: { ...validStudentV2, difficulty: 2, timerSeconds: 'slot_60_90_120' },
    seed: 'slot_l2_check',
  });
  validateGeneratedExamPlan(slotPlanL2);

  const l5Timers = slotPlanL5.items.map((it) => it.practiceCapSeconds);
  const l5ComboOk =
    l5Timers[0] === 60 &&
    l5Timers[1] === 60 &&
    l5Timers[2] === 90 &&
    l5Timers[3] === 120 &&
    l5Timers[4] === 60 &&
    l5Timers[5] === 90 &&
    l5Timers[6] === 120 &&
    l5Timers[7] === 60 &&
    l5Timers[8] === 90 &&
    l5Timers[9] === 120 &&
    l5Timers[10] === 60 &&
    l5Timers[11] === 90 &&
    l5Timers[12] === 120;
  const l2ExternalComboOk =
    l2TimersCheck(slotPlanL2) &&
    slotPlanL2.items[10].practiceCapSeconds === 60 &&
    slotPlanL2.items[11].practiceCapSeconds === 90 &&
    slotPlanL2.items[12].practiceCapSeconds === 120;

  function l2TimersCheck(p: typeof slotPlanL2) {
    return (
      p.items[0].practiceCapSeconds === 60 &&
      p.items[1].practiceCapSeconds === 60 &&
      p.items[2].practiceCapSeconds === 90 &&
      p.items[3].practiceCapSeconds === 120
    );
  }

  let accept125s = false;
  let reject135s = false;
  try {
    validateAudioPayloadLimits(makeFakeWavBase64(3), 'audio/wav', 125_000);
    accept125s = true;
  } catch {
    accept125s = false;
  }
  try {
    validateAudioPayloadLimits(makeFakeWavBase64(4), 'audio/wav', 135_000);
  } catch {
    reject135s = true;
  }

  const ttsCleanNote = formatQuestionTextForSpeech(
    'Tell me about your favorite park. (1 phút 30s - 2 phút) (Tương tự câu 2 Park)'
  );
  const ttsKeepWord = formatQuestionTextForSpeech(
    'Have you ever (accidently) missed a flight? (Gộp câu 1 và câu 2 Beach)'
  );

  assert(
    'Timer theo slot 60->90->120s (cả 3 combo + RP + Q14/Q15), hỗ trợ audio 125s và lọc note thời lượng khỏi TTS (giữ accidently)',
    'Slot Timers & TTS',
    l5ComboOk &&
      l2ExternalComboOk &&
      accept125s &&
      reject135s &&
      ttsCleanNote === 'Tell me about your favorite park.' &&
      ttsKeepWord === 'Have you ever (accidently) missed a flight?',
    `L5=[${l5Timers.join(',')}], accept125s=${accept125s}, reject135s=${reject135s}, clean="${ttsCleanNote}"`
  );

  // 17c. Single-worker BackgroundGraderQueue + zero duplicate Gemini call + 404 recovery + 429 halt + 409 fallback
  const tmpBgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_bg_test_'));
  const bgQuotaMgr = new DurableQuotaManager({
    dataDir: tmpBgDir,
    isProduction: false,
    hasDurableStorageConfig: true,
  });

  let bgActiveCalls = 0;
  let bgMaxConcurrency = 0;
  let bgTotalCalls = 0;
  const bgCalledQuestions: number[] = [];

  const bgFakeTransport = async (params: { contents: any; config: any }) => {
    bgActiveCalls += 1;
    bgMaxConcurrency = Math.max(bgMaxConcurrency, bgActiveCalls);
    bgTotalCalls += 1;
    const textPart = params.contents?.parts?.[1]?.text || '';
    const matchId = textPart.match(/questionId:\s*([^\s\n]+)/);
    const matchQ = textPart.match(/Question Number:\s*Q(\d+)/);
    const qId = matchId ? matchId[1] : 'unknown';
    if (matchQ) bgCalledQuestions.push(Number(matchQ[1]));
    await new Promise((r) => setTimeout(r, 15));
    bgActiveCalls -= 1;
    return {
      text: JSON.stringify({
        questionId: qId,
        detectedSpeechStatus: 'speech',
        insufficientData: false,
        transcript: `Sample answer recorded for ${qId}.`,
        score: 5,
        dimensions: { content: 5, grammar: 5, vocabulary: 5, fluency: 5, pronunciation: 5 },
        confidenceNote: 'Mic trình duyệt giới hạn độ chính xác phát âm.',
        criteriaFeedback: {
          content: 'Đủ ý và rõ ràng.',
          grammar: 'Cấu trúc chính xác.',
          vocabulary: 'Từ vựng tốt.',
          fluency: 'Trôi chảy.',
          pronunciation: 'Dễ nghe.',
        },
        grammarCorrections: [],
        suggestedAnswer: 'Here is a slightly richer sample response.',
        practicalImprovement: 'Thêm chi tiết thời gian cụ thể.',
        priority: 'LOW',
      }),
    };
  };

  const bgApp = createApp({
    dataDir: tmpBgDir,
    quotaManager: bgQuotaMgr,
    generateContentFn: bgFakeTransport,
  });
  const bgServer = http.createServer(bgApp);
  await new Promise<void>((resolve) => bgServer.listen(0, '127.0.0.1', resolve));
  const bgBaseUrl = `http://127.0.0.1:${(bgServer.address() as { port: number }).port}`;
  const prevKeyBg = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test_non_secret_bg_key';

  try {
    // Exam 1: default slot_60_90_120 without passing timerSeconds
    const v2WithoutTimer = { ...validTeacherV2 };
    delete (v2WithoutTimer as any).timerSeconds;
    const genBgRes = await fetch(`${bgBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: bgBaseUrl },
      body: JSON.stringify({
        surveyProfile: v2WithoutTimer,
        difficulty: 5,
        consentAccepted: true,
        seed: 'bg_worker_seed_1',
      }),
    });
    const bgCookie = (genBgRes.headers.get('set-cookie') || '').split(';')[0];
    const genBgJson: any = await genBgRes.json();
    const bgPlan = genBgJson.session.plan;

    const authedFetch: typeof fetch = (url, init) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', bgBaseUrl);
      headers.set('Cookie', bgCookie);
      return fetch(url, { ...init, headers });
    };

    const queue = new BackgroundGraderQueue();
    const idbMerged: Record<number, QuestionAudioEvaluation> = {};
    const wavBytes = [makeFakeWavBase64(11), makeFakeWavBase64(12), makeFakeWavBase64(13)];
    const wavHashes = await Promise.all(
      wavBytes.map((b64) => computeNormalizedPromptFingerprint(b64) as Promise<string>)
    );

    // Enqueue Q1, duplicate Q1, Q2, Q3 at the same time
    queue.enqueueQuestion({
      localExamId: bgPlan.id,
      plan: bgPlan,
      qNumber: 1,
      questionId: bgPlan.items[0].question.id,
      recordingId: 'rec_bg_1',
      audioBase64: wavBytes[0],
      mimeType: 'audio/wav',
      durationMs: 4500,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [0.3],
      audioContentHash: wavHashes[0],
      baseUrl: bgBaseUrl,
      fetchFn: authedFetch,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async (_sid, ev) => {
        idbMerged[ev.qNumber] = ev;
      },
    });
    const dupAccepted = queue.enqueueQuestion({
      localExamId: bgPlan.id,
      plan: bgPlan,
      qNumber: 1,
      questionId: bgPlan.items[0].question.id,
      recordingId: 'rec_bg_1_dup',
      audioBase64: wavBytes[0],
      mimeType: 'audio/wav',
      durationMs: 4500,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [0.3],
      audioContentHash: wavHashes[0],
      baseUrl: bgBaseUrl,
      fetchFn: authedFetch,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async () => {},
    });
    queue.enqueueQuestion({
      localExamId: bgPlan.id,
      plan: bgPlan,
      qNumber: 2,
      questionId: bgPlan.items[1].question.id,
      recordingId: 'rec_bg_2',
      audioBase64: wavBytes[1],
      mimeType: 'audio/wav',
      durationMs: 5500,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [0.4],
      audioContentHash: wavHashes[1],
      baseUrl: bgBaseUrl,
      fetchFn: authedFetch,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async (_sid, ev) => {
        idbMerged[ev.qNumber] = ev;
      },
    });
    queue.enqueueQuestion({
      localExamId: bgPlan.id,
      plan: bgPlan,
      qNumber: 3,
      questionId: bgPlan.items[2].question.id,
      recordingId: 'rec_bg_3',
      audioBase64: wavBytes[2],
      mimeType: 'audio/wav',
      durationMs: 6500,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [0.5],
      audioContentHash: wavHashes[2],
      baseUrl: bgBaseUrl,
      fetchFn: authedFetch,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async (_sid, ev) => {
        idbMerged[ev.qNumber] = ev;
      },
    });

    await queue.waitForIdle(bgPlan.id);

    // Final report submission uses lightweight alreadyEvaluated for Q1..Q3 -> ZERO duplicate Gemini calls
    const callsBeforeFinalSubmit = bgTotalCalls;
    const lightweightPayload = bgPlan.items.map((it: any, idx: number) =>
      idx < 3
        ? {
            qNumber: it.qNumber,
            questionId: it.question.id,
            recordingId: `rec_bg_${idx + 1}`,
            audioBase64: '',
            mimeType: 'audio/wav',
            durationMs: 4500 + idx * 1000,
            byteSize: 600,
            isLikelySilent: false,
            waveformPeaks: [],
            audioContentHash: idbMerged[it.qNumber]?.audioHash,
            alreadyEvaluated: true,
          }
        : {
            qNumber: it.qNumber,
            questionId: it.question.id,
            recordingId: `noaudio_${it.qNumber}`,
            audioBase64: '',
            mimeType: '',
            durationMs: 0,
            byteSize: 0,
            isLikelySilent: true,
            waveformPeaks: [],
          }
    );

    const finalBgFlow = await runGradingWithRecoveryAndAutoContinue({
      plan: bgPlan,
      payloadAnswers: lightweightPayload,
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: authedFetch,
      baseUrl: bgBaseUrl,
      retryDelayMs: 5,
    });
    const callsAfterFinalSubmit = bgTotalCalls;

    // Test 409 CACHE_MISS_AUDIO_REQUIRED transparent fallback to full audio upload
    const genMissRes = await fetch(`${bgBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: bgBaseUrl },
      body: JSON.stringify({
        surveyProfile: v2WithoutTimer,
        difficulty: 3,
        consentAccepted: true,
        seed: 'cache_miss_seed',
      }),
    });
    const missCookie = (genMissRes.headers.get('set-cookie') || '').split(';')[0];
    const missPlan = ((await genMissRes.json()) as any).session.plan;
    const missFetch: typeof fetch = (url, init) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', bgBaseUrl);
      headers.set('Cookie', missCookie);
      return fetch(url, { ...init, headers });
    };
    let rebuildCount = 0;
    const missFlow = await runGradingWithRecoveryAndAutoContinue({
      plan: missPlan,
      payloadAnswers: missPlan.items.map((it: any, idx: number) =>
        idx === 0
          ? {
              qNumber: it.qNumber,
              questionId: it.question.id,
              recordingId: 'rec_miss_1',
              audioBase64: '',
              mimeType: 'audio/wav',
              durationMs: 3200,
              byteSize: 600,
              isLikelySilent: false,
              waveformPeaks: [],
              audioContentHash: 'missing_cache_hash',
              alreadyEvaluated: true,
            }
          : {
              qNumber: it.qNumber,
              questionId: it.question.id,
              recordingId: `no_${it.qNumber}`,
              audioBase64: '',
              mimeType: '',
              durationMs: 0,
              byteSize: 0,
              isLikelySilent: true,
              waveformPeaks: [],
            }
      ),
      rebuildFullPayloadAnswers: async () => {
        rebuildCount += 1;
        return missPlan.items.map((it: any, idx: number) =>
          idx === 0
            ? {
                qNumber: it.qNumber,
                questionId: it.question.id,
                recordingId: 'rec_miss_1',
                audioBase64: makeFakeWavBase64(21),
                mimeType: 'audio/wav',
                durationMs: 3200,
                byteSize: 600,
                isLikelySilent: false,
                waveformPeaks: [],
              }
            : {
                qNumber: it.qNumber,
                questionId: it.question.id,
                recordingId: `no_${it.qNumber}`,
                audioBase64: '',
                mimeType: '',
                durationMs: 0,
                byteSize: 0,
                isLikelySilent: true,
                waveformPeaks: [],
              }
        );
      },
      getMappedGradingSessionId: async () => null,
      saveMappedGradingSessionId: async () => {},
      fetchFn: missFetch,
      baseUrl: bgBaseUrl,
      retryDelayMs: 5,
    });

    // Test 404 automatic recover-session inside BackgroundGraderQueue (fresh guest device cookie jar)
    const lostExamLocalId = `lost_bg_${Date.now()}`;
    let mappedRecId: string | null = 'nonexistent_session_before_restart';
    const recBgMerged: Record<number, QuestionAudioEvaluation> = {};
    const rec404Cookies = new Map<string, string>();
    const rec404Fetch: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', bgBaseUrl);
      const cookieStr = Array.from(rec404Cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      if (cookieStr) headers.set('Cookie', cookieStr);
      const res = await fetch(url, { ...init, headers });
      const sc = res.headers.get('set-cookie');
      if (sc) {
        const firstPair = sc.split(';')[0];
        const eqIdx = firstPair.indexOf('=');
        if (eqIdx > 0) {
          rec404Cookies.set(firstPair.slice(0, eqIdx).trim(), firstPair.slice(eqIdx + 1).trim());
        }
      }
      return res;
    };
    queue.enqueueQuestion({
      localExamId: lostExamLocalId,
      plan: { ...bgPlan, id: lostExamLocalId },
      qNumber: 1,
      questionId: bgPlan.items[0].question.id,
      recordingId: 'rec_404_bg_1',
      audioBase64: makeFakeWavBase64(31),
      mimeType: 'audio/wav',
      durationMs: 4100,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [],
      audioContentHash: 'hash_404_bg_1',
      baseUrl: bgBaseUrl,
      fetchFn: rec404Fetch,
      getMappedGradingSessionId: async () => mappedRecId,
      saveMappedGradingSessionId: async (_id, gid) => {
        mappedRecId = gid;
      },
      saveIdb: async (_id, ev) => {
        recBgMerged[ev.qNumber] = ev;
      },
    });
    await queue.waitForIdle(lostExamLocalId);

    // Test 429 halts subsequent queued tasks cleanly
    const haltExamId = `halt_bg_${Date.now()}`;
    const haltFetchUrls: number[] = [];
    const haltQueue = new BackgroundGraderQueue();
    const mock429Fetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      haltFetchUrls.push(body.qNumber);
      return new Response(
        JSON.stringify({ error: 'Hết lượt chấm', errorCode: 'APP_AUDIO_QUOTA_EXHAUSTED' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    };
    haltQueue.enqueueQuestion({
      localExamId: haltExamId,
      plan: bgPlan,
      qNumber: 1,
      questionId: bgPlan.items[0].question.id,
      recordingId: 'h1',
      audioBase64: makeFakeWavBase64(41),
      mimeType: 'audio/wav',
      durationMs: 3000,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [],
      audioContentHash: 'h1_hash',
      fetchFn: mock429Fetch,
      getMappedGradingSessionId: async () => bgPlan.id,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async () => {},
    });
    haltQueue.enqueueQuestion({
      localExamId: haltExamId,
      plan: bgPlan,
      qNumber: 2,
      questionId: bgPlan.items[1].question.id,
      recordingId: 'h2',
      audioBase64: makeFakeWavBase64(42),
      mimeType: 'audio/wav',
      durationMs: 3000,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [],
      audioContentHash: 'h2_hash',
      fetchFn: mock429Fetch,
      getMappedGradingSessionId: async () => bgPlan.id,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async () => {},
    });
    await haltQueue.waitForIdle(haltExamId);
    const haltStatus = haltQueue.getStatus(haltExamId);

    assert(
      'BackgroundGraderQueue concurrency=1 FIFO, dedup, nộp bài không nhân đôi call, 409 fallback, 404 auto-recover và 429 dừng hàng đợi',
      'Background Worker & Final Grade',
      genBgRes.status === 200 &&
        bgPlan.items[1].practiceCapSeconds === 60 &&
        bgPlan.items[2].practiceCapSeconds === 90 &&
        bgPlan.items[3].practiceCapSeconds === 120 &&
        dupAccepted === false &&
        bgMaxConcurrency === 1 &&
        bgCalledQuestions.slice(0, 3).join(',') === '1,2,3' &&
        callsBeforeFinalSubmit === 3 &&
        finalBgFlow.ok === true &&
        finalBgFlow.report.gradedCount === 3 &&
        callsAfterFinalSubmit === 3 &&
        rebuildCount === 1 &&
        missFlow.ok === true &&
        missFlow.report.gradedCount === 1 &&
        recBgMerged[1]?.status === 'graded' &&
        Boolean(mappedRecId && mappedRecId.startsWith('rec_')) &&
        haltStatus.halted === true &&
        haltStatus.haltedErrorCode === 'APP_AUDIO_QUOTA_EXHAUSTED' &&
        haltFetchUrls.length === 1,
      `maxConc=${bgMaxConcurrency}, seq=${bgCalledQuestions.slice(0, 3).join(',')}, preCalls=${callsBeforeFinalSubmit}, afterFinal=${callsAfterFinalSubmit}, rebuildCount=${rebuildCount}, rec404=${recBgMerged[1]?.status}, halt429Calls=${haltFetchUrls.length}`
    );
  } finally {
    if (prevKeyBg === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeyBg;
    await new Promise<void>((resolve) => bgServer.close(() => resolve()));
    fs.rmSync(tmpBgDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 17. TIERED GUEST/GOOGLE QUOTAS, AUTH ENDPOINT & TOPIC-BLIND EXAM DISPLAY
  // -------------------------------------------------------------------------
  const rolesToCheck: Array<import('../src/types/opic').ExamItem['role']> = [
    'Q1_INTRO',
    'MAIN_A',
    'MAIN_B',
    'MAIN_C',
    'RP_INFO',
    'RP_SOLUTION',
    'RP_EXP',
    'EXTRA_COMPARISON',
    'EXTRA_PAST',
    'EXTERNAL_COMBO',
  ];
  const blindLabels = rolesToCheck.map((role) => getBlindExamSlotLabel({ role }));
  const samplePlanBlind = generateAuthoritativeExamPlan(bank, 'SURVEY', [], 'slot_60_90_120', {
    difficulty: 4,
    surveyProfile: validTeacherV2,
    seed: 'blind_display_seed',
  });
  const noTopicLeaked = samplePlanBlind.items.every((it) => {
    const label = getBlindExamSlotLabel(it).toLowerCase();
    const topicLower = it.topic.trim().toLowerCase();
    return Boolean(label) && (!topicLower || !label.includes(topicLower));
  });

  assert(
    'Nhãn câu hỏi khi đang thi hoàn toàn ẩn chủ đề/roleLabel gốc (topic-blind display)',
    'Blind Exam UI',
    blindLabels.every((l) => l.length > 0) && noTopicLeaked,
    `labels=${blindLabels.join('|')}, noTopicLeaked=${noTopicLeaked}`
  );

  const tmpAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_auth_quota_test_'));
  const authQuotaMgr = new DurableQuotaManager({
    dataDir: tmpAuthDir,
    isProduction: false,
    hasDurableStorageConfig: true,
    enforceQuota: true,
  });
  const mockAuthVerifyFn: VerifyIdTokenFn = async (idToken: string) => {
    if (idToken === 'token_google_a') {
      return {
        uid: 'uid_google_user_a',
        email: 'user_a@gmail.com',
        emailVerified: true,
        displayName: 'User A',
      };
    }
    if (idToken === 'token_google_b') {
      return {
        uid: 'uid_google_user_b',
        email: 'user_b@gmail.com',
        emailVerified: true,
        displayName: 'User B',
      };
    }
    return null;
  };
  const authFakeTransport = async (params: { contents: any; config: any }) => {
    const textPart = params.contents?.parts?.[1]?.text || '';
    const match = textPart.match(/questionId:\s*([^\s\n]+)/);
    const qId = match ? match[1] : 'unknown';
    return {
      text: JSON.stringify({
        questionId: qId,
        detectedSpeechStatus: 'speech',
        insufficientData: false,
        transcript: 'I work at a school and teach English. Yesterday I go to work early.',
        score: 4,
        dimensions: {
          content: 4,
          grammar: 4,
          vocabulary: 4,
          fluency: 4,
          pronunciation: 4,
        },
        confidenceNote: 'Mic trình duyệt giới hạn độ chính xác phát âm.',
        criteriaFeedback: {
          content: 'Trả lời đủ ý.',
          grammar: 'Cần chú ý chia thì quá khứ đơn chính xác hơn.',
          vocabulary: 'Từ vựng tự nhiên.',
          fluency: 'Trôi chảy.',
          pronunciation: 'Phát âm rõ ràng.',
        },
        grammarCorrections: [
          {
            original: 'Yesterday I go to work early.',
            corrected: 'Yesterday I went to work early.',
            explanationVi: 'Dùng động từ quá khứ "went" vì có trạng từ "Yesterday".',
          },
        ],
        suggestedAnswer: 'Yesterday I went to work early to prepare for class.',
        practicalImprovement: 'Chú ý chia thì quá khứ khi kể chuyện đã qua.',
        priority: 'MEDIUM',
      }),
    };
  };

  const authApp = createApp({
    dataDir: tmpAuthDir,
    quotaManager: authQuotaMgr,
    generateContentFn: authFakeTransport,
    verifyIdTokenFn: mockAuthVerifyFn,
  });
  const authServer = http.createServer(authApp);
  await new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve));
  const authAddr = authServer.address() as { port: number };
  const authBaseUrl = `http://127.0.0.1:${authAddr.port}`;
  const prevKeyAuth = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test_non_secret_auth_quota_key';

  function makeActorFetch(bearerToken?: string) {
    const cookies = new Map<string, string>();
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const cookieStr = Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', authBaseUrl);
      if (cookieStr) headers.set('Cookie', cookieStr);
      if (bearerToken && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${bearerToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      const sc = res.headers.get('set-cookie');
      if (sc) {
        const firstPair = sc.split(';')[0];
        const eqIdx = firstPair.indexOf('=');
        if (eqIdx > 0) {
          cookies.set(firstPair.slice(0, eqIdx).trim(), firstPair.slice(eqIdx + 1).trim());
        }
      }
      return res;
    };
  }

  try {
    // 17a. Invalid Bearer token rejected with 401 FIREBASE_AUTH_INVALID
    const invalidAuthRes = await fetch(`${authBaseUrl}/api/auth/quota`, {
      headers: { Authorization: 'Bearer bad_expired_token' },
    });
    const invalidAuthJson: any = await invalidAuthRes.json();

    // 17b. Guest device: 1 free exam creation + 1 free exam grading, then blocked 403 LOGIN_REQUIRED_TRIAL_USED
    const guestFetch = makeActorFetch();
    const guestQuotaBefore: any = await (await guestFetch(`${authBaseUrl}/api/auth/quota`)).json();

    const gExam1Res = await guestFetch(`${authBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        surveyProfile: validTeacherV2,
        difficulty: 4,
        consentAccepted: true,
        seed: 'guest_trial_1',
      }),
    });
    const gExam1Json: any = await gExam1Res.json();
    const gPlan1 = gExam1Json.session.plan;

    // 2nd exam creation on same guest device -> 403 LOGIN_REQUIRED_TRIAL_USED
    const gExam2Res = await guestFetch(`${authBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        surveyProfile: validTeacherV2,
        difficulty: 4,
        consentAccepted: true,
        seed: 'guest_trial_2',
      }),
    });
    const gExam2Json: any = await gExam2Res.json();

    // Grade 1st exam on guest device (Q1 audio) -> 200
    const gGrade1Res = await guestFetch(`${authBaseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: gPlan1.id,
        consentAccepted: true,
        answers: gPlan1.items.map((it: any, idx: number) =>
          idx === 0
            ? {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: makeFakeWavBase64(51),
                mimeType: 'audio/wav',
                durationMs: 3500,
              }
            : {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: '',
                mimeType: '',
                durationMs: 0,
              }
        ),
      }),
    });
    const gGrade1Json: any = await gGrade1Res.json();

    // Recover a 2nd local exam ID on same guest device and try to grade it -> 403 LOGIN_REQUIRED_TRIAL_USED
    const gRecRes = await guestFetch(`${authBaseUrl}/api/exam/recover-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localExamId: 'guest_second_local_exam',
        questionIds: gPlan1.items.map((it: any) => it.question.id),
      }),
    });
    const gRecJson: any = await gRecRes.json();
    const gGrade2Res = await guestFetch(`${authBaseUrl}/api/exam/grade-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: gRecJson.gradingSessionId,
        qNumber: 1,
        questionId: gPlan1.items[0].question.id,
        audioBase64: makeFakeWavBase64(52),
        mimeType: 'audio/wav',
        durationMs: 3500,
        consentAccepted: true,
      }),
    });
    const gGrade2Json: any = await gGrade2Res.json();

    assert(
      'Thiết bị chưa đăng nhập chỉ được thử 1 bài (tạo 1 & chấm 1), lần 2 bị chặn 403 LOGIN_REQUIRED_TRIAL_USED và token lỗi bị chặn 401',
      'Auth & Tiered Quota',
      invalidAuthRes.status === 401 &&
        invalidAuthJson?.errorCode === 'FIREBASE_AUTH_INVALID' &&
        guestQuotaBefore?.quota?.mode === 'guest_device' &&
        guestQuotaBefore?.quota?.maxExamsCreated === 1 &&
        guestQuotaBefore?.quota?.maxExamsGraded === 1 &&
        gExam1Res.status === 200 &&
        gExam2Res.status === 403 &&
        gExam2Json?.errorCode === 'LOGIN_REQUIRED_TRIAL_USED' &&
        gGrade1Res.status === 200 &&
        gGrade1Json?.report?.questionResults?.[0]?.grammarCorrections?.length === 1 &&
        gGrade2Res.status === 403 &&
        gGrade2Json?.errorCode === 'LOGIN_REQUIRED_TRIAL_USED',
      `invalid=${invalidAuthRes.status}, g1=${gExam1Res.status}, g2=${gExam2Res.status}(${gExam2Json?.errorCode}), grade1=${gGrade1Res.status}, grade2=${gGrade2Res.status}(${gGrade2Json?.errorCode})`
    );

    // 17c. Google User A: 15 exam creations (16th -> 429 ACCOUNT_EXAM_QUOTA_EXHAUSTED) + 10 exam gradings (11th -> 429 ACCOUNT_GRADING_QUOTA_EXHAUSTED)
    const userAFetch = makeActorFetch('token_google_a');
    const userAPlans: any[] = [];
    let userA15StatusOk = true;
    for (let i = 0; i < 15; i += 1) {
      const r = await userAFetch(`${authBaseUrl}/api/exam/generate-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          surveyProfile: validTeacherV2,
          difficulty: 4,
          consentAccepted: true,
          seed: `google_a_exam_${i + 1}`,
        }),
      });
      if (r.status !== 200) userA15StatusOk = false;
      const d: any = await r.json();
      if (d?.session?.plan) userAPlans.push(d.session.plan);
    }

    const userA16Res = await userAFetch(`${authBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        surveyProfile: validTeacherV2,
        difficulty: 4,
        consentAccepted: true,
        seed: 'google_a_exam_16',
      }),
    });
    const userA16Json: any = await userA16Res.json();

    // Grade Exam 1 via multiple per-question calls + final grade-audio -> MUST count as only 1 graded exam!
    const p0 = userAPlans[0];
    const p0q1 = await userAFetch(`${authBaseUrl}/api/exam/grade-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: p0.id,
        qNumber: 1,
        questionId: p0.items[0].question.id,
        audioBase64: makeFakeWavBase64(61),
        mimeType: 'audio/wav',
        durationMs: 3200,
        consentAccepted: true,
      }),
    });
    const p0q2 = await userAFetch(`${authBaseUrl}/api/exam/grade-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: p0.id,
        qNumber: 2,
        questionId: p0.items[1].question.id,
        audioBase64: makeFakeWavBase64(62),
        mimeType: 'audio/wav',
        durationMs: 3200,
        consentAccepted: true,
      }),
    });
    const p0Final = await userAFetch(`${authBaseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: p0.id,
        consentAccepted: true,
        answers: p0.items.map((it: any, idx: number) =>
          idx < 2
            ? {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: makeFakeWavBase64(61 + idx),
                mimeType: 'audio/wav',
                durationMs: 3200,
              }
            : {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: '',
                mimeType: '',
                durationMs: 0,
              }
        ),
      }),
    });
    const quotaAfterExam1: any = await (await userAFetch(`${authBaseUrl}/api/auth/quota`)).json();

    // Grade Exams 2..10 (9 more exams -> total 10 graded exams)
    let exams2To10Ok = true;
    for (let i = 1; i < 10; i += 1) {
      const pi = userAPlans[i];
      const gr = await userAFetch(`${authBaseUrl}/api/exam/grade-audio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: pi.id,
          consentAccepted: true,
          answers: pi.items.map((it: any, idx: number) =>
            idx === 0
              ? {
                  qNumber: it.qNumber,
                  questionId: it.question.id,
                  audioBase64: makeFakeWavBase64(70 + i),
                  mimeType: 'audio/wav',
                  durationMs: 3200,
                }
              : {
                  qNumber: it.qNumber,
                  questionId: it.question.id,
                  audioBase64: '',
                  mimeType: '',
                  durationMs: 0,
                }
          ),
        }),
      });
      if (gr.status !== 200) exams2To10Ok = false;
    }

    // 11th exam grading -> MUST be blocked 429 ACCOUNT_GRADING_QUOTA_EXHAUSTED
    const p11 = userAPlans[10];
    const userAGrade11Res = await userAFetch(`${authBaseUrl}/api/exam/grade-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: p11.id,
        consentAccepted: true,
        answers: p11.items.map((it: any, idx: number) =>
          idx === 0
            ? {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: makeFakeWavBase64(85),
                mimeType: 'audio/wav',
                durationMs: 3200,
              }
            : {
                qNumber: it.qNumber,
                questionId: it.question.id,
                audioBase64: '',
                mimeType: '',
                durationMs: 0,
              }
        ),
      }),
    });
    const userAGrade11Json: any = await userAGrade11Res.json();

    // Independent Google User B still has full 15/10 quota
    const userBFetch = makeActorFetch('token_google_b');
    const userBQuota: any = await (await userBFetch(`${authBaseUrl}/api/auth/quota`)).json();
    const userBCreate1 = await userBFetch(`${authBaseUrl}/api/exam/generate-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        surveyProfile: validTeacherV2,
        difficulty: 4,
        consentAccepted: true,
        seed: 'google_b_exam_1',
      }),
    });

    assert(
      'Tài khoản Google được mở đúng 15 lượt tạo đề & 10 lượt chấm bài (idempotent nhiều câu/1 bài), tài khoản khác độc lập',
      'Auth & Tiered Quota',
      userA15StatusOk &&
        userAPlans.length === 15 &&
        userA16Res.status === 429 &&
        userA16Json?.errorCode === 'ACCOUNT_EXAM_QUOTA_EXHAUSTED' &&
        p0q1.status === 200 &&
        p0q2.status === 200 &&
        p0Final.status === 200 &&
        quotaAfterExam1?.quota?.mode === 'google_user' &&
        quotaAfterExam1?.quota?.examsGradedUsed === 1 &&
        quotaAfterExam1?.quota?.maxExamsCreated === 15 &&
        quotaAfterExam1?.quota?.maxExamsGraded === 10 &&
        exams2To10Ok &&
        userAGrade11Res.status === 429 &&
        userAGrade11Json?.errorCode === 'ACCOUNT_GRADING_QUOTA_EXHAUSTED' &&
        userBQuota?.quota?.examsCreatedRemaining === 15 &&
        userBQuota?.quota?.examsGradedRemaining === 10 &&
        userBCreate1.status === 200,
      `a15=${userA15StatusOk}, a16=${userA16Res.status}(${userA16Json?.errorCode}), afterE1Graded=${quotaAfterExam1?.quota?.examsGradedUsed}, e2_10=${exams2To10Ok}, aGrade11=${userAGrade11Res.status}(${userAGrade11Json?.errorCode}), bCreate=${userBCreate1.status}`
    );
  } finally {
    if (prevKeyAuth === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeyAuth;
    await new Promise<void>((resolve) => authServer.close(() => resolve()));
    fs.rmSync(tmpAuthDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 18. UNLIMITED DEFAULT MODE ON PUBLIC DEPLOYMENT & SERVER EVA TTS FALLBACK
  // -------------------------------------------------------------------------
  const tmpUnlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opic_unl_tts_'));
  const defaultProdUnlMgr = new DurableQuotaManager({
    dataDir: tmpUnlDir,
    isProduction: true,
    hasDurableStorageConfig: false,
  });
  let ttsGenCalls = 0;
  const fakeWavBytes = (() => {
    const buf = Buffer.alloc(640, 21);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(632, 4);
    buf.write('WAVEfmt ', 8);
    return buf.toString('base64');
  })();
  const unlApp = createApp({
    dataDir: tmpUnlDir,
    quotaManager: defaultProdUnlMgr,
    ttsGenerateFn: async () => {
      ttsGenCalls += 1;
      return fakeWavBytes;
    },
  });
  const unlServer = http.createServer(unlApp);
  await new Promise<void>((resolve) => unlServer.listen(0, '127.0.0.1', resolve));
  const unlBase = `http://127.0.0.1:${(unlServer.address() as { port: number }).port}`;
  const prevKeyUnl = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test_non_secret_unl_key';

  try {
    const healthUnl: any = await (await fetch(`${unlBase}/api/health`)).json();
    const quotaUnl: any = await (await fetch(`${unlBase}/api/auth/quota`)).json();

    let createdCount = 0;
    for (let i = 0; i < 4; i += 1) {
      const r = await fetch(`${unlBase}/api/exam/generate-plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          Origin: unlBase,
        },
        body: JSON.stringify({
          surveyProfile: validTeacherV2,
          difficulty: 4,
          consentAccepted: true,
          seed: `unl_exam_${i}`,
        }),
      });
      if (r.status === 200) createdCount += 1;
    }

    const cleanedTts = cleanQuestionTextForEvaTts('Describe your favorite park. (1 phút 30s)');
    const tts1Res = await fetch(`${unlBase}/api/exam/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: unlBase,
      },
      body: JSON.stringify({ text: 'Describe your favorite park. (1 phút 30s)' }),
    });
    const tts1Json: any = await tts1Res.json();

    const tts2Res = await fetch(`${unlBase}/api/exam/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: unlBase,
      },
      body: JSON.stringify({ text: 'Describe your favorite park.' }),
    });
    const tts2Json: any = await tts2Res.json();

    const ttsCsrfRes = await fetch(`${unlBase}/api/exam/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ text: 'Hello' }),
    });

    assert(
      'Mặc định trên production công khai MỞ chấm AI & không giới hạn lượt thi cho đến khi bật lại hạn mức',
      'Unlimited Mode & Server TTS',
      healthUnl?.ready === true &&
        healthUnl?.availabilityCode === 'READY' &&
        healthUnl?.unlimited === true &&
        quotaUnl?.quota?.unlimited === true &&
        quotaUnl?.quota?.canCreateExam === true &&
        quotaUnl?.quota?.canGradeExam === true &&
        createdCount === 4,
      `ready=${healthUnl?.ready}, code=${healthUnl?.availabilityCode}, unl=${healthUnl?.unlimited}, created=${createdCount}`
    );

    assert(
      'POST /api/exam/tts loại bỏ ghi chú phút, tạo giọng Eva WAV, cache ổ đĩa ở lần gọi 2 và chặn CSRF 403',
      'Unlimited Mode & Server TTS',
      cleanedTts === 'Describe your favorite park.' &&
        tts1Res.status === 200 &&
        tts1Json?.cached === false &&
        tts1Json?.mimeType === 'audio/wav' &&
        tts2Res.status === 200 &&
        tts2Json?.cached === true &&
        ttsGenCalls === 1 &&
        ttsCsrfRes.status === 403,
      `cleaned="${cleanedTts}", tts1=${tts1Res.status}(cached=${tts1Json?.cached}), tts2=${tts2Res.status}(cached=${tts2Json?.cached}), genCalls=${ttsGenCalls}, csrf=${ttsCsrfRes.status}`
    );
  } finally {
    if (prevKeyUnl === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKeyUnl;
    await new Promise<void>((resolve) => unlServer.close(() => resolve()));
    fs.rmSync(tmpUnlDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 19. PERSISTENT SAVED SURVEY SELECTION PER USER/GUEST IN IDB
  // -------------------------------------------------------------------------
  const { factory: surveyIdbShim } = createInMemoryV1ToV3IDBShim([], []);
  await openDB(surveyIdbShim, 'opic_lab_db');
  await saveSavedSurveyToIDB('uid_saved_user_1', validTeacherV2, 5, surveyIdbShim, 'opic_lab_db');
  const loadedUserSurvey = await getSavedSurveyFromIDB(
    'uid_saved_user_1',
    surveyIdbShim,
    'opic_lab_db'
  );
  const missingUserSurvey = await getSavedSurveyFromIDB(
    'uid_other_user_without_guest',
    surveyIdbShim,
    'opic_lab_db'
  );
  assert(
    'Lưu & khôi phục cấu hình Survey + độ khó theo tài khoản trong IndexedDB (không mất khi vào thi mới)',
    'Saved Survey Persistence',
    Boolean(loadedUserSurvey) &&
      loadedUserSurvey?.difficulty === 5 &&
      loadedUserSurvey?.surveyProfile?.part1Work?.teacherLevel ===
        validTeacherV2.part1Work?.teacherLevel &&
      loadedUserSurvey?.surveyProfile?.part5Topics?.length === 3 &&
      missingUserSurvey === null,
    `loadedDiff=${loadedUserSurvey?.difficulty}, missing=${missingUserSurvey}`
  );

  // -------------------------------------------------------------------------
  // 20. Q11-Q15 EVA VOICE & BACKGROUND 503 RESILIENCE
  // -------------------------------------------------------------------------
  const androidGenericEn: VoiceLike = {
    name: 'English United States',
    lang: 'en-US',
    voiceURI: 'English United States',
  };
  const pickedAndroidEn = selectFemaleEnglishVoice([davidVoice, androidGenericEn]);

  // Simulate SpeechSpeaker locked to server_tts in headless Node (no Audio/fetch) -> falls back to Web Speech female voice
  const crossFallbackMock = createMockSynth([androidGenericEn]);
  const crossFallbackSpeaker = new SpeechSpeaker(
    crossFallbackMock.synth,
    crossFallbackMock.makeUtterance
  );
  // First trigger server_tts mode with empty synth? Use a male-only->then voiceschanged or test cross-engine fallback:
  // Force lockedPlaybackMode = 'server_tts' by calling speak with empty voices first and useServerTtsFallback: true, then emit androidGenericEn!
  const emptyThenAndroidMock = createMockSynth([]);
  const resilientSpeaker = new SpeechSpeaker(
    emptyThenAndroidMock.synth,
    emptyThenAndroidMock.makeUtterance
  );
  await new Promise<void>((resolve) => {
    resilientSpeaker.speak(
      'Question 1 test',
      undefined,
      () => resolve(),
      () => resolve(),
      { sessionKey: 'sess_q11_resilient', voiceWaitTimeoutMs: 40, useServerTtsFallback: true }
    );
  });
  const modeAfterQ1 = resilientSpeaker.getLockedPlaybackMode();
  emptyThenAndroidMock.emitVoicesChanged([androidGenericEn]);
  const q11PlayedViaFallback = await new Promise<boolean>((resolve) => {
    resilientSpeaker.speak(
      'Question 11 roleplay situation.',
      undefined,
      () => resolve(true),
      () => resolve(false),
      { sessionKey: 'sess_q11_resilient', voiceWaitTimeoutMs: 100, useServerTtsFallback: true }
    );
  });

  // Verify BackgroundGraderQueue does NOT halt on transient 503 and continues to Q2
  const transient503ExamId = `bg_503_${Date.now()}`;
  const transientCalls: number[] = [];
  const transientQueue = new BackgroundGraderQueue();
  const mock503Then200Fetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}'));
    transientCalls.push(body.qNumber);
    if (body.qNumber === 1) {
      return new Response(
        JSON.stringify({ error: 'Upstream busy', errorCode: 'AI_UPSTREAM_BUSY' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        evaluation: {
          qNumber: body.qNumber,
          questionId: body.questionId,
          topic: 'Travel',
          questionType: 'Description',
          questionText: 'Prompt',
          status: 'graded',
          statusReason: 'OK',
          transcript: 'Test response.',
          score: 4,
          dimensions: { content: 4, grammar: 4, vocabulary: 4, fluency: 4, pronunciation: 4 },
          confidenceNote: 'OK',
          criteriaFeedback: { content: 'OK', grammar: 'OK', vocabulary: 'OK', fluency: 'OK', pronunciation: 'OK' },
          grammarCorrections: [],
          suggestedAnswer: 'Sample',
          practicalImprovement: 'None',
          priority: 'LOW',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  transientQueue.enqueueQuestion({
    localExamId: transient503ExamId,
    plan: { ...validTeacherV2 as any, id: transient503ExamId, items: bank.allQuestions.slice(0, 2).map((q, i) => ({ qNumber: i + 1, slotIndex: i + 1, slotType: 'combo_1_part1', topic: q.topic, practiceCapSeconds: 60, question: q })) },
    qNumber: 1,
    questionId: bank.allQuestions[0].id,
    recordingId: 't1',
    audioBase64: Buffer.alloc(600, 1).toString('base64'),
    mimeType: 'audio/wav',
    durationMs: 3000,
    byteSize: 600,
    isLikelySilent: false,
    waveformPeaks: [],
    audioContentHash: 't1_hash',
    retryDelayMs: 5,
    maxTransientRetries: 1,
    fetchFn: mock503Then200Fetch,
    getMappedGradingSessionId: async () => transient503ExamId,
    saveMappedGradingSessionId: async () => {},
    saveIdb: async () => {},
  });
  transientQueue.enqueueQuestion({
    localExamId: transient503ExamId,
    plan: { ...validTeacherV2 as any, id: transient503ExamId, items: bank.allQuestions.slice(0, 2).map((q, i) => ({ qNumber: i + 1, slotIndex: i + 1, slotType: 'combo_1_part1', topic: q.topic, practiceCapSeconds: 60, question: q })) },
    qNumber: 2,
    questionId: bank.allQuestions[1].id,
    recordingId: 't2',
    audioBase64: Buffer.alloc(600, 2).toString('base64'),
    mimeType: 'audio/wav',
    durationMs: 3000,
    byteSize: 600,
    isLikelySilent: false,
    waveformPeaks: [],
    audioContentHash: 't2_hash',
    retryDelayMs: 5,
    maxTransientRetries: 1,
    fetchFn: mock503Then200Fetch,
    getMappedGradingSessionId: async () => transient503ExamId,
    saveMappedGradingSessionId: async () => {},
    saveIdb: async () => {},
  });
  await transientQueue.waitForIdle(transient503ExamId);
  const transientStatus = transientQueue.getStatus(transient503ExamId);

  assert(
    'Nhận diện giọng Android không phải nam, phục hồi chéo Web Speech khi server TTS bận & hàng đợi nền không dừng khi gặp lỗi 503 tạm thời',
    'Q11-Q15 Resilience',
    pickedAndroidEn?.name === 'English United States' &&
      crossFallbackSpeaker !== null &&
      modeAfterQ1 === 'server_tts' &&
      q11PlayedViaFallback === true &&
      emptyThenAndroidMock.spoken.length === 1 &&
      transientStatus.halted === false &&
      transientCalls[0] === 1 &&
      transientCalls.includes(2) &&
      transientStatus.completedQNumbers.includes(2),
    `androidVoice=${pickedAndroidEn?.name}, mode=${modeAfterQ1}, q11Fallback=${q11PlayedViaFallback}, bgCalls=${transientCalls.join(',')}, completed=${transientStatus.completedQNumbers.join(',')}`
  );

  // -------------------------------------------------------------------------
  // 21. BACKGROUND TRANSIENT 429 RECOVERY & UNLIMITED WAIT-UNTIL-DONE GRADING
  // -------------------------------------------------------------------------
  const bg429ExamId = `bg_429_recover_${Date.now()}`;
  const bg429Plan = {
    ...(validTeacherV2 as any),
    id: bg429ExamId,
    bankHash: 'test_bank_hash',
    difficulty: 4,
    createdAt: new Date().toISOString(),
    items: bank.allQuestions.slice(0, 15).map((q, i) => ({
      qNumber: i + 1,
      slotIndex: i + 1,
      slotType: 'combo_1_part1',
      topic: q.topic,
      practiceCapSeconds: 60,
      question: q,
    })),
  };
  let bg429Q1Attempts = 0;
  const bg429Queue = new BackgroundGraderQueue();
  const mockTransient429BgFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}'));
    if (body.qNumber === 1) {
      bg429Q1Attempts += 1;
      if (bg429Q1Attempts === 1) {
        return new Response(
          JSON.stringify({ error: 'Rate limit tạm thời', errorCode: 'AI_QUOTA_EXHAUSTED' }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return new Response(
      JSON.stringify({
        evaluation: {
          qNumber: body.qNumber,
          questionId: body.questionId,
          topic: 'Travel',
          questionType: 'Description',
          questionText: 'Prompt',
          status: 'graded',
          statusReason: 'OK',
          transcript: `Recovered Q${body.qNumber}`,
          score: 4,
          dimensions: { content: 4, grammar: 4, vocabulary: 4, fluency: 4, pronunciation: 4 },
          confidenceNote: 'OK',
          criteriaFeedback: { content: 'OK', grammar: 'OK', vocabulary: 'OK', fluency: 'OK', pronunciation: 'OK' },
          grammarCorrections: [],
          suggestedAnswer: 'Sample',
          practicalImprovement: 'None',
          priority: 'LOW',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  for (const idx of [0, 1]) {
    bg429Queue.enqueueQuestion({
      localExamId: bg429ExamId,
      plan: bg429Plan,
      qNumber: idx + 1,
      questionId: bg429Plan.items[idx].question.id,
      recordingId: `bg429_${idx + 1}`,
      audioBase64: Buffer.alloc(600, idx + 3).toString('base64'),
      mimeType: 'audio/wav',
      durationMs: 3000,
      byteSize: 600,
      isLikelySilent: false,
      waveformPeaks: [],
      audioContentHash: `bg429_hash_${idx + 1}`,
      retryDelayMs: 5,
      fetchFn: mockTransient429BgFetch,
      getMappedGradingSessionId: async () => bg429ExamId,
      saveMappedGradingSessionId: async () => {},
      saveIdb: async () => {},
    });
  }
  await bg429Queue.waitForIdle(bg429ExamId);
  const bg429Status = bg429Queue.getStatus(bg429ExamId);

  let patientCallCount = 0;
  const mockPatientFetch: typeof fetch = async () => {
    patientCallCount += 1;
    if (patientCallCount === 1) {
      return new Response(
        JSON.stringify({
          error: 'Tạm vượt giới hạn tốc độ Gemini',
          errorCode: 'AI_QUOTA_EXHAUSTED',
          partialProgress: {
            completedCount: 6,
            gradedOrEvaluatedCount: 6,
            remainingCount: 9,
            completedItems: [],
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (patientCallCount === 2) {
      return new Response(
        JSON.stringify({
          error: 'Upstream busy',
          errorCode: 'AI_UPSTREAM_BUSY',
          partialProgress: {
            completedCount: 12,
            gradedOrEvaluatedCount: 12,
            remainingCount: 3,
            completedItems: [],
          },
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (patientCallCount === 3) {
      return new Response(
        JSON.stringify({
          error: 'Timeout without delta',
          errorCode: 'PARTIAL_TIMEOUT',
          partialProgress: {
            completedCount: 12,
            gradedOrEvaluatedCount: 12,
            remainingCount: 3,
            completedItems: [],
          },
        }),
        { status: 504, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        success: true,
        httpStatus: 200,
        report: {
          version: 2,
          sessionId: bg429ExamId,
          bankHash: 'test_bank_hash',
          model: 'gemini-4-hydrogen',
          gradedAt: new Date().toISOString(),
          storageMode: 'local_file_with_fallback',
          difficulty: 4,
          averageScore: 4.5,
          estimatedLevel: 'Intermediate High',
          gradedCount: 15,
          ungradedCount: 0,
          disclaimer: 'OK',
          summaryFeedbackVi: 'Hoàn tất 15/15 câu',
          mainWeaknessVi: 'None',
          nextPracticeVi: 'Keep going',
          improvementSuggestionsVi: ['Keep going'],
          dimensionAverages: { content: 4.5, grammar: 4.5, vocabulary: 4.5, fluency: 4.5, pronunciation: 4.5 },
          questionResults: [],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  const patientFlowResult = await runGradingWithRecoveryAndAutoContinue({
    plan: bg429Plan,
    payloadAnswers: [],
    getMappedGradingSessionId: async () => bg429ExamId,
    saveMappedGradingSessionId: async () => {},
    fetchFn: mockPatientFetch,
    retryDelayMs: 5,
    perRequestTimeoutMs: 0,
    maxTotalMs: Number.POSITIVE_INFINITY,
    maxRounds: 40,
    waitUntilDoneOnTransientErrors: true,
  });

  assert(
    'Chấm ngầm tự thử lại khi gặp 429 AI_QUOTA_EXHAUSTED & luồng chấm cuối bài kiên nhẫn chờ qua 429/503/504 đến khi xong đủ 15 câu',
    'Patient Background & Final Grading',
    bg429Status.halted === false &&
      bg429Q1Attempts === 2 &&
      bg429Status.completedQNumbers.join(',') === '1,2' &&
      patientFlowResult.ok === true &&
      patientCallCount === 4,
    `bgHalted=${bg429Status.halted}, bgQ1Attempts=${bg429Q1Attempts}, bgCompleted=${bg429Status.completedQNumbers.join(',')}, patientOk=${patientFlowResult.ok}, patientCalls=${patientCallCount}`
  );

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;

  return {
    allPassed: failedCount === 0,
    total: results.length,
    passedCount,
    failedCount,
    results,
  };
}
