/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import {
  DifficultyLevel,
  ExamItem,
  ExamPlan,
  QuestionBankData,
  QuestionRecord,
} from '../src/types/opic';
import { getDefaultQuestionBank } from './defaultBank';
import { getLegacySyntheticQuestionLookup } from './legacyBankLookup';
import { resolveSlotTimerSeconds } from '../src/utils/opicLogic';

let cachedDefaultBank: QuestionBankData | null = null;

function getCanonicalDefaultBank(): QuestionBankData {
  if (!cachedDefaultBank) {
    cachedDefaultBank = getDefaultQuestionBank();
  }
  return cachedDefaultBank;
}

export function normalizeIntroPromptForFingerprint(text: string): string {
  return (text || '')
    .trim()
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function computePromptSha256(text: string): string {
  return crypto
    .createHash('sha256')
    .update(normalizeIntroPromptForFingerprint(text), 'utf8')
    .digest('hex');
}

function makeKnownIntroRecord(
  id: string,
  difficultyMin: DifficultyLevel,
  difficultyMax: DifficultyLevel,
  questionText: string,
  questionTypes: string,
  bankHash: string,
  bankFileName: string,
  sourceTag: QuestionRecord['sourceTag'] = 'bank_original'
): QuestionRecord {
  return {
    id,
    sheet: 'Standard',
    row: 0,
    type: 'Introduction',
    topic: 'Self Introduction',
    questionTypes,
    question: questionText,
    timingRaw: '1 phút',
    parsedDurationSeconds: 60,
    hasExplicitTiming: true,
    temporalFocus: 'present',
    isComparisonCandidate: false,
    isPastExperienceCandidate: false,
    rpRole: 'none',
    difficultyMin,
    difficultyMax,
    sourceTag,
    fileHash: bankHash,
    fileName: bankFileName,
  };
}

interface IntroRegistryEntry {
  defaultRecord: QuestionRecord;
  variantByFingerprint: Map<string, QuestionRecord>;
}

const LEGACY_INTRO_SHORTHAND_TEXT =
  'Let’s start the interview now. Tell me something about yourself.';
const LEGACY_INTRO_SHORTHAND_SIMPLE =
  'Let’s start the interview. Tell me something about yourself.';
const LEGACY_INTRO_SHORT_ONLY = 'Tell me something about yourself.';

function buildKnownIntroRegistry(
  bankHash: string,
  bankFileName: string
): Map<string, IntroRegistryEntry> {
  const lvl1Text = 'Hello. Let’s start. What is your name, and where do you live?';
  const lvl2Text =
    'Let’s start the interview. Tell me your name, where you live, and two things you like doing in your free time.';
  const lvl3Text =
    'Let’s start the interview now. Tell me something about yourself, your daily life or studies, and what you enjoy doing.';
  const lvl4Text =
    'Let’s begin the interview. Please introduce yourself, tell me about your background or daily routine, and share an interest you spend time on.';
  const lvl5Text =
    'Let’s start the interview now. Give me a well-organized introduction about yourself, your current responsibilities, and how your interests have evolved recently.';
  const lvl6Text =
    'Welcome to the interview. Please introduce yourself in detail, outlining your background, long-term priorities, and how your perspectives on work or community life have developed.';

  const oldLowText =
    'Let’s start the interview. Please tell me your name, where you live, and one thing you like doing in your free time.';
  const oldStandardText =
    'Let’s start the interview now. Tell me something about yourself, your work or study, and what you enjoy doing.';
  const oldHighText =
    'Let’s start the interview now. Give me a detailed introduction about yourself, your current responsibilities, and how your interests have evolved recently.';

  const map = new Map<string, IntroRegistryEntry>();

  const register = (
    id: string,
    defaultRecord: QuestionRecord,
    knownHistoricalTexts: Array<{
      text: string;
      min?: DifficultyLevel;
      max?: DifficultyLevel;
      qType?: string;
    }>
  ) => {
    const variantByFingerprint = new Map<string, QuestionRecord>();
    variantByFingerprint.set(computePromptSha256(defaultRecord.question), defaultRecord);
    for (const v of knownHistoricalTexts) {
      const rec = makeKnownIntroRecord(
        id,
        v.min ?? defaultRecord.difficultyMin,
        v.max ?? defaultRecord.difficultyMax,
        v.text,
        v.qType ?? defaultRecord.questionTypes,
        bankHash,
        bankFileName,
        defaultRecord.sourceTag
      );
      variantByFingerprint.set(computePromptSha256(v.text), rec);
    }
    map.set(id, { defaultRecord, variantByFingerprint });
  };

  // V2 Level 1..6 intros
  register(
    'q_intro_lvl1',
    makeKnownIntroRecord('q_intro_lvl1', 1, 1, lvl1Text, 'Warm-up', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldLowText }]
  );
  register(
    'q_intro_lvl2',
    makeKnownIntroRecord('q_intro_lvl2', 2, 2, lvl2Text, 'Warm-up', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldLowText }]
  );
  register(
    'q_intro_lvl3',
    makeKnownIntroRecord('q_intro_lvl3', 3, 3, lvl3Text, 'Warm-up', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldStandardText }, { text: LEGACY_INTRO_SHORTHAND_TEXT }]
  );
  register(
    'q_intro_lvl4',
    makeKnownIntroRecord('q_intro_lvl4', 4, 4, lvl4Text, 'Warm-up', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldStandardText }, { text: LEGACY_INTRO_SHORTHAND_TEXT }]
  );
  register(
    'q_intro_lvl5',
    makeKnownIntroRecord('q_intro_lvl5', 5, 5, lvl5Text, 'Warm-up & Overview', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldHighText }]
  );
  register(
    'q_intro_lvl6',
    makeKnownIntroRecord('q_intro_lvl6', 6, 6, lvl6Text, 'Warm-up & Overview', bankHash, bankFileName, 'internal_opic_lab_supplement'),
    [{ text: oldHighText }]
  );

  // V1 canonical intros + strictly allowlisted historical variants
  register(
    'q_intro_low',
    makeKnownIntroRecord('q_intro_low', 1, 2, oldLowText, 'Warm-up', bankHash, bankFileName),
    [{ text: LEGACY_INTRO_SHORTHAND_SIMPLE }, { text: LEGACY_INTRO_SHORTHAND_TEXT }]
  );
  register(
    'q_intro_standard',
    makeKnownIntroRecord('q_intro_standard', 3, 4, oldStandardText, 'Warm-up', bankHash, bankFileName),
    [
      { text: LEGACY_INTRO_SHORTHAND_TEXT },
      { text: LEGACY_INTRO_SHORTHAND_SIMPLE },
      { text: LEGACY_INTRO_SHORT_ONLY },
    ]
  );
  register(
    'q_intro_high',
    makeKnownIntroRecord('q_intro_high', 5, 6, oldHighText, 'Warm-up & Overview', bankHash, bankFileName),
    [{ text: LEGACY_INTRO_SHORTHAND_TEXT }]
  );

  for (const legacyId of ['q_intro', 'q_intro_1', 'q_self_intro', 'q1_intro']) {
    register(
      legacyId,
      makeKnownIntroRecord(legacyId, 3, 4, LEGACY_INTRO_SHORTHAND_TEXT, 'Warm-up', bankHash, bankFileName),
      [
        { text: oldStandardText },
        { text: LEGACY_INTRO_SHORTHAND_SIMPLE },
        { text: LEGACY_INTRO_SHORT_ONLY },
      ]
    );
  }

  return map;
}

function deriveRoleForSlot(
  qNumber: number,
  q: QuestionRecord,
  difficulty: DifficultyLevel
): { role: ExamItem['role']; roleLabel: string } {
  if (qNumber === 1) {
    return {
      role: 'Q1_INTRO',
      roleLabel: 'Câu mở đầu — Giới thiệu bản thân',
    };
  }
  if (qNumber >= 2 && qNumber <= 4) {
    return {
      role: 'MAIN_A',
      roleLabel: `Chủ đề 1: ${q.topic} (Câu ${qNumber - 1}/3)`,
    };
  }
  if (qNumber >= 5 && qNumber <= 7) {
    return {
      role: 'MAIN_B',
      roleLabel: `Chủ đề 2: ${q.topic} (Câu ${qNumber - 4}/3)`,
    };
  }
  if (qNumber >= 8 && qNumber <= 10) {
    return {
      role: 'MAIN_C',
      roleLabel: `Chủ đề 3: ${q.topic} (Câu ${qNumber - 7}/3)`,
    };
  }
  if (qNumber === 11) {
    return difficulty <= 2
      ? { role: 'EXTERNAL_COMBO', roleLabel: `Chủ đề mở rộng (Cơ bản): ${q.topic} (1/3)` }
      : { role: 'RP_INFO', roleLabel: `Role Play 1/3: Hỏi thông tin (${q.topic})` };
  }
  if (qNumber === 12) {
    return difficulty <= 2
      ? { role: 'EXTERNAL_COMBO', roleLabel: `Chủ đề mở rộng (Cơ bản): ${q.topic} (2/3)` }
      : { role: 'RP_SOLUTION', roleLabel: `Role Play 2/3: Xử lý tình huống (${q.topic})` };
  }
  if (qNumber === 13) {
    return difficulty <= 2
      ? { role: 'EXTERNAL_COMBO', roleLabel: `Chủ đề mở rộng (Cơ bản): ${q.topic} (3/3)` }
      : { role: 'RP_EXP', roleLabel: `Role Play 3/3: Trải nghiệm liên quan (${q.topic})` };
  }
  if (qNumber === 14) {
    return {
      role: 'EXTRA_COMPARISON',
      roleLabel:
        difficulty <= 2
          ? `Chủ đề ngoài khảo sát 1: ${q.topic}`
          : `So sánh ngoài khảo sát: ${q.topic}`,
    };
  }
  return {
    role: 'EXTRA_PAST',
    roleLabel:
      difficulty <= 2
        ? `Chủ đề ngoài khảo sát 2: ${q.topic}`
        : difficulty >= 5
        ? `Phân tích / Quan điểm ngoài khảo sát: ${q.topic}`
        : `Trải nghiệm ngoài khảo sát: ${q.topic}`,
  };
}

export type PlanReconstructionResult =
  | {
      ok: true;
      plan: ExamPlan;
      practiceCapPreference: 'bank_original' | '60s' | '90s' | '120s' | 'slot_60_90_120';
    }
  | {
      ok: false;
      status: number;
      errorCode: string;
      error: string;
      missingQuestionIds?: string[];
    };

/**
 * Reconstructs a server-authoritative 15-question ExamPlan strictly from 15 unique questionIds
 * verified against canonical server banks (and private legacy lookup for pre-update IDB recovery)
 * and strictly allowlisted (questionId, sha256) intro variants.
 * NEVER trusts arbitrary client-provided question text, topic, bankHash, or arbitrary difficulty claims.
 */
export function reconstructAuthoritativePlanFromIds(params: {
  gradingSessionId: string;
  questionIds: unknown;
  q1PromptFingerprint?: unknown;
  practiceCapPreference?: unknown;
  timerSeconds?: unknown;
  activeBank: QuestionBankData | null;
}): PlanReconstructionResult {
  const rawIds = params.questionIds;
  if (!Array.isArray(rawIds) || rawIds.length !== 15) {
    return {
      ok: false,
      status: 400,
      errorCode: 'INVALID_QUESTION_IDS',
      error: 'Cần cung cấp đúng 15 mã câu hỏi (questionIds) để khôi phục bài thi.',
    };
  }

  const normalizedIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawIds) {
    if (typeof raw !== 'string') {
      return {
        ok: false,
        status: 400,
        errorCode: 'INVALID_QUESTION_IDS',
        error: 'Danh sách questionId khôi phục chứa giá trị không hợp lệ.',
      };
    }
    const id = raw.trim();
    if (!id || id.length > 100 || seen.has(id)) {
      return {
        ok: false,
        status: 400,
        errorCode: 'INVALID_QUESTION_IDS',
        error: id
          ? `Mã câu hỏi bị trùng lặp khi khôi phục: "${id}".`
          : 'Danh sách questionId khôi phục có mã rỗng.',
      };
    }
    seen.add(id);
    normalizedIds.push(id);
  }

  const defaultBank = getCanonicalDefaultBank();
  const authoritativeBank = params.activeBank || defaultBank;

  const introRegistry = buildKnownIntroRegistry(
    authoritativeBank.fileHash,
    authoritativeBank.fileName
  );
  const bankLookup = new Map<string, QuestionRecord>();
  for (const q of defaultBank.allQuestions) {
    bankLookup.set(q.id, q);
  }
  if (params.activeBank) {
    for (const q of params.activeBank.allQuestions) {
      bankLookup.set(q.id, q);
    }
  }
  // Private legacy synthetic lookup ONLY for historical IDB exam recovery (never active bank)
  const legacyLookup = getLegacySyntheticQuestionLookup();

  const rawFingerprint =
    typeof params.q1PromptFingerprint === 'string'
      ? params.q1PromptFingerprint.trim().toLowerCase()
      : '';
  const validShaHex = /^[a-f0-9]{64}$/.test(rawFingerprint) ? rawFingerprint : '';

  const resolvedRecords: QuestionRecord[] = [];
  const missingQuestionIds: string[] = [];

  for (let idx = 0; idx < normalizedIds.length; idx++) {
    const id = normalizedIds[idx];
    if (idx === 0 && introRegistry.has(id)) {
      const entry = introRegistry.get(id)!;
      const matchedVariant = validShaHex
        ? entry.variantByFingerprint.get(validShaHex)
        : undefined;
      resolvedRecords.push(matchedVariant || entry.defaultRecord);
      continue;
    }

    const introFallback = introRegistry.get(id)?.defaultRecord;
    const rec = introFallback || bankLookup.get(id) || legacyLookup.get(id);
    if (!rec) {
      missingQuestionIds.push(id);
    } else {
      resolvedRecords.push(rec);
    }
  }

  if (missingQuestionIds.length > 0) {
    return {
      ok: false,
      status: 422,
      errorCode: 'QUESTION_NOT_FOUND_IN_BANK',
      missingQuestionIds,
      error: `Không thể khôi phục bài thi vì thiếu câu hỏi (${missingQuestionIds.join(', ')}) trong ngân hàng chuẩn trên máy chủ. Dữ liệu bản thu trên thiết bị vẫn được giữ nguyên.`,
    };
  }

  // Derive authoritative difficulty purely from server intro record / question bounds
  const q1 = resolvedRecords[0];
  let derivedDifficulty: DifficultyLevel = 4;
  if (q1.id === 'q_intro_lvl1') derivedDifficulty = 1;
  else if (q1.id === 'q_intro_lvl2') derivedDifficulty = 2;
  else if (q1.id === 'q_intro_lvl3') derivedDifficulty = 3;
  else if (q1.id === 'q_intro_lvl4') derivedDifficulty = 4;
  else if (q1.id === 'q_intro_lvl5') derivedDifficulty = 5;
  else if (q1.id === 'q_intro_lvl6') derivedDifficulty = 6;
  else if (q1.id === 'q_intro_low') derivedDifficulty = 2;
  else if (q1.id === 'q_intro_standard') derivedDifficulty = 4;
  else if (q1.id === 'q_intro_high') derivedDifficulty = 5;
  else if (resolvedRecords.some((r) => r.difficultyMin >= 5)) derivedDifficulty = 5;
  else if (resolvedRecords.every((r) => r.difficultyMax <= 4)) derivedDifficulty = 2;

  let normalizedPref: 'bank_original' | '60s' | '90s' | '120s' | 'slot_60_90_120' = 'slot_60_90_120';
  if (params.practiceCapPreference === '60s' || params.timerSeconds === 60) {
    normalizedPref = '60s';
  } else if (params.practiceCapPreference === '90s' || params.timerSeconds === 90) {
    normalizedPref = '90s';
  } else if (params.practiceCapPreference === '120s' || params.timerSeconds === 120) {
    normalizedPref = '120s';
  } else if (params.practiceCapPreference === 'bank_original') {
    normalizedPref = 'bank_original';
  } else if (
    params.practiceCapPreference === 'slot_60_90_120' ||
    params.timerSeconds === 'slot_60_90_120'
  ) {
    normalizedPref = 'slot_60_90_120';
  }

  const items: ExamItem[] = resolvedRecords.map((q, idx) => {
    const qNumber = idx + 1;
    const { role, roleLabel } = deriveRoleForSlot(qNumber, q, derivedDifficulty);
    return {
      qNumber,
      role,
      roleLabel,
      topic: q.topic,
      question: q,
      bankDurationSeconds: q.parsedDurationSeconds || 90,
      temporalFocus: q.temporalFocus,
      practiceCapSeconds: resolveSlotTimerSeconds(qNumber, role, q, normalizedPref),
      auditNote: `Khôi phục phiên chấm từ ngân hàng máy chủ (${q.id}).`,
    };
  });

  const plan: ExamPlan = {
    id: params.gradingSessionId,
    mode: 'SURVEY',
    difficulty: derivedDifficulty,
    selectedTopics: [],
    mainTopicA: items[1]?.topic || '',
    mainTopicB: items[4]?.topic || '',
    mainTopicC: items[7]?.topic || '',
    extraTopic1: items[13]?.topic || '',
    extraTopic2: items[14]?.topic || '',
    rpTopic: items[10]?.topic || '',
    rpRationale: `Khôi phục đề 15 câu từ ngân hàng chuẩn trên máy chủ.`,
    bankHash: authoritativeBank.fileHash,
    bankFileName: authoritativeBank.fileName,
    createdAt: new Date().toISOString(),
    items,
  };

  return {
    ok: true,
    plan,
    practiceCapPreference: normalizedPref,
  };
}
