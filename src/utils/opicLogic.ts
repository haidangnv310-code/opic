/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  QuestionRecord,
  TemporalFocus,
  ExamMode,
  ExamPlan,
  ExamItem,
  QuestionBankData,
  DifficultyLevel,
  SurveyProfile,
  SlotRoleHint,
  Part5ConcernId,
} from '../types/opic';
import {
  PART5_CONCERN_OPTIONS,
  SurveyTopicMapping,
  mapSurveyToTopicPlan,
} from './surveyOptions';

const NEUTRAL_OUTSIDE_TOPICS = [
  'WEATHER',
  'TRANSPORTATION',
  'RESTAURANTS',
  'COFFEE SHOPS',
  'TECHNOLOGY',
  'HEALTH',
  'RECYCLING',
  'GEOGRAPHY',
  'Weather & Seasons',
  'Public Transportation',
  'Restaurants & Dining Out',
  'Coffee Shops & Cafes',
  'Technology & Smartphones',
  'Free Time & Weekends',
  'Health & Medical Care',
  'Recycling & Environment',
];

const PART5_CONCERN_OUTSIDE_TOPICS: Record<Part5ConcernId, string[]> = {
  environment: ['Environtment', 'RECYCLING', 'WEATHER', 'Recycling & Environment', 'Weather & Seasons'],
  human_rights: ['Policeman', 'ID Card', 'Doctor', 'Health & Medical Care'],
  global_workplace: ['TECHNOLOGY', 'WORK', 'BANKS', 'Technology & Smartphones', 'Workplace & Office', 'Banking & Financial Habits'],
  society_culture: ['GATHERINGS', 'HOLIDAY', 'CELEBRITIES/FAMOUS PEOPLE', 'GEOGRAPHY', 'Holidays & Celebrations'],
  communication: ['PHONES', 'INTERNET', 'MOVIES', 'Internet & Social Media', 'Movies & Cinema'],
};

function stableFnv1aHash(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function isPreferenceQuestionType(question?: Pick<QuestionRecord, 'questionTypes'> | null): boolean {
  const qt = (question?.questionTypes || '').toLowerCase();
  return qt.includes('preference');
}

/**
 * Resolves the authoritative answer timer in seconds for a given question slot:
 * - 'slot_60_90_120' (official update):
 *   - Q1 intro: 60s
 *   - Combos (Q2-4, Q5-7, Q8-10, and Q11-13 EXTERNAL_COMBO): 60 -> 90 -> 120s
 *   - Role Play (Q11-13): RP_INFO = 60s, RP_SOLUTION = 90s, RP_EXP = 120s (any Preference = 60s)
 *   - Q14: 60s if Preference else 90s
 *   - Q15: 60s if Preference else 120s
 * - Legacy explicit '60s' | '90s' | '120s' | 'bank_original' remain preserved for backward-compatible recovery.
 */
export function resolveSlotTimerSeconds(
  qNumber: number,
  role: ExamItem['role'],
  question: Pick<QuestionRecord, 'questionTypes' | 'parsedDurationSeconds'> | null | undefined,
  practiceCapPreference: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s' = 'slot_60_90_120'
): number {
  if (practiceCapPreference === '60s') return 60;
  if (practiceCapPreference === '90s') return 90;
  if (practiceCapPreference === '120s') return 120;
  if (practiceCapPreference === 'bank_original') {
    if (qNumber === 1 || role === 'Q1_INTRO') return 60;
    return question?.parsedDurationSeconds || 90;
  }

  // Official slot-ordered timers ('slot_60_90_120')
  if (qNumber === 1 || role === 'Q1_INTRO') return 60;
  if (isPreferenceQuestionType(question)) return 60;

  // Combos: Q2-Q4, Q5-Q7, Q8-Q10, and Q11-Q13 (EXTERNAL_COMBO at Levels 1-2)
  if ((qNumber >= 2 && qNumber <= 10) || role === 'EXTERNAL_COMBO') {
    const mod = (qNumber - 2) % 3;
    if (mod === 0) return 60;
    if (mod === 1) return 90;
    return 120;
  }

  // Role Play Q11-Q13
  if (role === 'RP_INFO' || qNumber === 11) return 60;
  if (role === 'RP_SOLUTION' || qNumber === 12) return 90;
  if (role === 'RP_EXP' || qNumber === 13) return 120;

  if (qNumber === 14 || role === 'EXTRA_COMPARISON') return 90;
  return 120;
}

export function normalizePromptText(text: string): string {
  return (text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Normalizes and extracts timing notes from question metadata or question text.
 */
export function parseDurationNote(text: string): { duration: number; raw: string; explicit: boolean } {
  if (!text) {
    return { duration: 90, raw: '', explicit: false };
  }

  const normalized = text.toLowerCase().replace(/\s+/g, ' ');

  const rangeMatch = normalized.match(
    /(?:1\s*m\s*30|1\s*phút\s*30|90\s*s)[^0-9]*-[^0-9]*(?:2\s*m|2\s*phút|120\s*s)/i
  );
  if (rangeMatch) {
    return { duration: 120, raw: rangeMatch[0].trim(), explicit: true };
  }

  const twoMinMatch = normalized.match(/(?:2\s*phút|2\s*m(?:in)?(?!\d)|120\s*s)/i);
  if (twoMinMatch) {
    return { duration: 120, raw: twoMinMatch[0].trim(), explicit: true };
  }

  const oneThirtyMatch = normalized.match(
    /(?:1\s*phút\s*30(?:s)?|1\s*m\s*30(?:s)?|90\s*s)/i
  );
  if (oneThirtyMatch) {
    return { duration: 90, raw: oneThirtyMatch[0].trim(), explicit: true };
  }

  const oneMinMatch = normalized.match(/(?:1\s*phút(?!\s*30)|1\s*m(?:in)?(?!\d|30)|60\s*s)/i);
  if (oneMinMatch) {
    return { duration: 60, raw: oneMinMatch[0].trim(), explicit: true };
  }

  return { duration: 90, raw: '', explicit: false };
}

/**
 * Classifies temporal focus from the question task intention.
 */
export function classifyTemporalFocus(
  questionTypesText: string,
  questionText: string
): TemporalFocus {
  const qType = (questionTypesText || '').toLowerCase();
  const qText = (questionText || '').toLowerCase();

  if (
    qType.includes('comparison') ||
    qType.includes('so sánh') ||
    qText.includes('compare') ||
    qText.includes('difference between') ||
    qText.includes('differ') ||
    qText.includes('in the past and now') ||
    qText.includes('past and present') ||
    qText.includes('how has it changed') ||
    qText.includes('how have they changed')
  ) {
    return 'comparison';
  }

  const pastIndicators = [
    'past experience',
    'past',
    'childhood',
    'memorable',
    'unforgettable',
    'first time',
    'last time',
    'tell me about a time',
    'tell me what happened',
    'what happened',
    'did you have any memorable',
    'most memorable',
    'unusual experience',
    'unexpected experience',
    'have you ever experienced',
    'when you were young',
    'when you were a child',
    'last vacation',
    'recently visited',
  ];

  for (const indicator of pastIndicators) {
    if (qType.includes(indicator) || qText.includes(indicator)) {
      return 'past';
    }
  }

  if (
    /\b(did you|what was the|how did|when did|happened to you|took place)\b/.test(qText) &&
    !qText.includes('usually') &&
    !qText.includes('today')
  ) {
    return 'past';
  }

  return 'present';
}

export function isComparisonCandidate(questionTypesText: string, questionText: string): boolean {
  const qType = (questionTypesText || '').toLowerCase();
  const qText = (questionText || '').toLowerCase();

  return (
    qType.includes('comparison') ||
    qType.includes('so sánh') ||
    qText.includes('compare') ||
    qText.includes('differences between') ||
    qText.includes('difference between') ||
    qText.includes('how have') ||
    qText.includes('how has') ||
    (qText.includes('past') && (qText.includes('now') || qText.includes('today') || qText.includes('present')))
  );
}

export function isPastExperienceCandidate(questionTypesText: string, questionText: string): boolean {
  const qType = (questionTypesText || '').toLowerCase();
  const qText = (questionText || '').toLowerCase();

  return (
    qType.includes('past') ||
    qType.includes('experience') ||
    qType.includes('memorable') ||
    qType.includes('unusual') ||
    qType.includes('unexpected') ||
    qText.includes('memorable') ||
    qText.includes('unforgettable') ||
    qText.includes('tell me about a time') ||
    qText.includes('unexpected') ||
    qText.includes('unusual') ||
    qText.includes('what happened') ||
    qText.includes('first time') ||
    qText.includes('last time') ||
    qText.includes('childhood') ||
    qText.includes('incident') ||
    qText.includes('problem you had while')
  );
}

/**
 * Tightly infers difficulty range [1..6] for original Sheet 1 rows when explicit columns are absent.
 */
export function inferDifficultyBounds(
  questionTypesText: string,
  _questionText: string,
  explicitMin?: number,
  explicitMax?: number
): { min: DifficultyLevel; max: DifficultyLevel } {
  if (
    explicitMin &&
    explicitMax &&
    explicitMin >= 1 &&
    explicitMin <= 6 &&
    explicitMax >= explicitMin &&
    explicitMax <= 6
  ) {
    return {
      min: explicitMin as DifficultyLevel,
      max: explicitMax as DifficultyLevel,
    };
  }

  const qt = (questionTypesText || '').toLowerCase();

  // Role Play tasks belong strictly to Levels 3-6 (never 1-2)
  if (qt.includes('role play') || qt.includes('rp')) {
    return { min: 3, max: 6 };
  }

  // Authentic 275-question Combo rows remain eligible across Levels 1-6 (including 3-row topics like WALKING),
  // with strong pedagogical & slot calibration applied during selection.
  return { min: 1, max: 6 };
}

export function classifyRolePlayRole(
  questionTypesText: string,
  questionText: string
): 'info_request' | 'giving_solution' | 'experience' | 'none' {
  const qt = (questionTypesText || '').toLowerCase();

  // Check explicit Question Types metadata FIRST (prevents body words like "wrong" in r269 Memory from misclassifying)
  if (
    qt.includes('giving solution') ||
    qt.includes('alternatives') ||
    qt.includes('solution')
  ) {
    return 'giving_solution';
  }
  if (
    qt.includes('memory') ||
    qt.includes('related experience') ||
    qt.includes('similar experience') ||
    qt.includes('past')
  ) {
    return 'experience';
  }
  if (
    qt.includes('asking question') ||
    qt.includes('asking questions') ||
    qt.includes('information request')
  ) {
    return 'info_request';
  }

  const text = `${questionTypesText} ${questionText}`.toLowerCase();

  if (
    text.includes('giving solution') ||
    text.includes('alternatives') ||
    text.includes('compromise') ||
    text.includes('counterproposal') ||
    text.includes('problem') ||
    text.includes('broken') ||
    text.includes('cancel') ||
    text.includes('solution') ||
    text.includes('wrong') ||
    text.includes('two to three options') ||
    text.includes('2 to 3 alternatives') ||
    text.includes('2 or 3 alternatives') ||
    text.includes('three concrete') ||
    text.includes('two ways to fix') ||
    text.includes('two solutions')
  ) {
    return 'giving_solution';
  }

  if (
    text.includes('related experience') ||
    text.includes('similar experience') ||
    text.includes('have you ever') ||
    text.includes('similar situation') ||
    text.includes('tell me about an experience') ||
    text.includes('tell me about a time') ||
    text.includes('reflect on a high-stakes') ||
    text.includes('ever had a problem')
  ) {
    return 'experience';
  }

  if (
    text.includes('asking question') ||
    text.includes('asking questions') ||
    text.includes('information request') ||
    text.includes('ask 3') ||
    text.includes('ask three') ||
    text.includes('ask two') ||
    text.includes('pose strategic questions') ||
    text.includes('ask probing questions') ||
    text.includes('call') ||
    text.includes('inquire') ||
    text.includes('questions to find out')
  ) {
    return 'info_request';
  }

  return 'none';
}

export function extractScenarioKey(text: string): string {
  const lower = text.toLowerCase();
  const scenarios = [
    'hotel',
    'travel',
    'trip',
    'flight',
    'ticket',
    'reservation',
    'furniture',
    'apartment',
    'house',
    'rent',
    'car',
    'bicycle',
    'bike',
    'restaurant',
    'party',
    'friend',
    'doctor',
    'appointment',
    'store',
    'shopping',
    'item',
    'device',
    'phone',
    'gym',
    'membership',
    'movie',
    'theater',
    'concert',
    'bank',
    'vendor',
    'transit',
    'community',
  ];

  for (const s of scenarios) {
    if (lower.includes(s)) return s;
  }
  return 'general';
}

/**
 * Deterministic or standard seeded PRNG factory (Mulberry32).
 */
export function createSeededRng(seed?: string | number): () => number {
  if (seed === undefined || seed === null || seed === '') {
    return Math.random;
  }
  const str = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function next() {
    h += 0x6d2b79f5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleArray<T>(array: T[], rng: () => number = Math.random): T[] {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

/**
 * Orders sampled questions:
 * 1. Primary key: original bank answer duration ascending (60s, 90s, 120s).
 * 2. Within same duration: present-focused tasks before past/comparison/other.
 */
export function orderSampledQuestions(
  questions: QuestionRecord[],
  rng: () => number = Math.random
): QuestionRecord[] {
  if (questions.length <= 1) return [...questions];

  const durationBuckets: Record<number, QuestionRecord[]> = {};

  for (const q of questions) {
    const dur = q.parsedDurationSeconds || 90;
    if (!durationBuckets[dur]) durationBuckets[dur] = [];
    durationBuckets[dur].push(q);
  }

  const sortedDurations = Object.keys(durationBuckets)
    .map(Number)
    .sort((a, b) => a - b);

  const result: QuestionRecord[] = [];

  for (const dur of sortedDurations) {
    const bucket = durationBuckets[dur];
    const presentQuestions: QuestionRecord[] = [];
    const nonPresentQuestions: QuestionRecord[] = [];

    for (const q of bucket) {
      if (q.temporalFocus === 'present') {
        presentQuestions.push(q);
      } else {
        nonPresentQuestions.push(q);
      }
    }

    shuffleArray(presentQuestions, rng);
    shuffleArray(nonPresentQuestions, rng);
    result.push(...presentQuestions, ...nonPresentQuestions);
  }

  return result;
}

function inferSlotIntentMatch(q: QuestionRecord, targetSlot: SlotRoleHint): number {
  if (q.slotRole === targetSlot) return 180;
  const qt = (q.questionTypes || '').toLowerCase();

  if (targetSlot === 'COMBO_1') {
    if (qt.includes('description') || qt.includes('preference') || qt.includes('naming') || qt.includes('analytical')) {
      return 110;
    }
  } else if (targetSlot === 'COMBO_2') {
    if (qt.includes('routine') || qt.includes('frequency') || qt.includes('habit') || qt.includes('evolution') || qt.includes('trend')) {
      return 110;
    }
  } else if (targetSlot === 'COMBO_3') {
    if (
      qt.includes('past') ||
      qt.includes('memory') ||
      qt.includes('recall') ||
      qt.includes('problem') ||
      qt.includes('dilemma') ||
      q.isPastExperienceCandidate
    ) {
      return 110;
    }
  } else if (targetSlot === 'EXTRA_Q14') {
    if (q.isComparisonCandidate || qt.includes('comparison') || qt.includes('preference') || qt.includes('cause/effect')) {
      return 110;
    }
  } else if (targetSlot === 'EXTRA_Q15') {
    if (
      q.isPastExperienceCandidate ||
      qt.includes('past') ||
      qt.includes('memory') ||
      qt.includes('opinion') ||
      qt.includes('hypothetical')
    ) {
      return 110;
    }
  }

  return 0;
}

/**
 * Scores candidate suitability INSIDE the already hard-filtered difficulty pool.
 * Guarantees Level 1 vs 2, 3 vs 4, 5 vs 6 divergence even on identical seeds,
 * while preserving recent-question avoidance and Sheet 1 authentic question usage at mid tiers.
 */
function scoreWithinValidPool(
  q: QuestionRecord,
  difficulty: DifficultyLevel,
  targetSlot: SlotRoleHint | undefined,
  recentIds: Set<string>,
  keywordHints: string[],
  rng: () => number
): number {
  let score = 0;

  const qt = (q.questionTypes || '').toLowerCase();
  const wordCount = (q.question || '').trim().split(/\s+/).filter(Boolean).length;
  const dur = q.parsedDurationSeconds || 90;

  // Explicit level calibration if present (e.g. custom uploaded workbook with DifficultyMin/Max)
  if (q.difficultyMin === difficulty && q.difficultyMax === difficulty) {
    score += 220;
  } else if (difficulty <= 2) {
    if (qt.includes('description') || qt.includes('preference')) score += 75;
    if (dur <= 60) score += 65;
    if (wordCount <= 22) score += difficulty === 1 ? 55 : 25;
    if (qt.includes('khác') || qt.includes('comparison') || dur >= 120) score -= 70;
    if (difficulty === 2 && qt.includes('routine')) score += 45;
  } else if (difficulty === 3) {
    if (dur <= 60 || qt.includes('description') || qt.includes('routine')) score += 70;
    if (qt.includes('comparison')) score -= 25;
  } else if (difficulty === 4) {
    if (qt.includes('comparison') || qt.includes('past') || qt.includes('memory')) score += 70;
    if (dur >= 90) score += 30;
  } else {
    // Levels 5-6: prioritize Comparison, Past, Analytical/Khác, and fuller prompts
    if (qt.includes('comparison') || qt.includes('khác') || qt.includes('past') || qt.includes('memory')) {
      score += 80;
    }
    if (dur >= 120) score += difficulty === 6 ? 65 : 35;
    if (difficulty === 6 && wordCount >= 22) score += 45;
  }

  if (targetSlot) {
    score += inferSlotIntentMatch(q, targetSlot);
  }

  if (keywordHints.length > 0) {
    const qLower = q.question.toLowerCase();
    let matches = 0;
    for (const kw of keywordHints) {
      if (kw && qLower.includes(kw.toLowerCase())) {
        matches += 1;
      }
    }
    if (matches > 0) {
      score += Math.min(120, matches * 55);
    }
  }

  if (!recentIds.has(q.id)) {
    score += 95;
  }

  // Deterministic level-dependent salt ensures adjacent levels (1v2, 3v4, 5v6) select distinct items even on the same seed
  const levelSalt = stableFnv1aHash(`${q.id}:${difficulty}:${targetSlot || 'ANY'}`) % 28;
  score += levelSalt;

  // Deterministic tie-breaker per seed
  score += rng() * 12;
  return score;
}

function hardFilterValidPool(
  pool: QuestionRecord[],
  difficulty: DifficultyLevel,
  excludeIds: Set<string>,
  excludePrompts: Set<string>,
  allowCustomUploadFallback: boolean
): QuestionRecord[] {
  const strict = pool.filter(
    (q) =>
      difficulty >= q.difficultyMin &&
      difficulty <= q.difficultyMax &&
      !excludeIds.has(q.id) &&
      !excludePrompts.has(normalizePromptText(q.question))
  );
  if (strict.length > 0 || !allowCustomUploadFallback) {
    return strict;
  }
  // Only used when a user uploads a sparse custom Excel without Level 1/6 rows
  return pool.filter(
    (q) => !excludeIds.has(q.id) && !excludePrompts.has(normalizePromptText(q.question))
  );
}

function pickBestCandidate(
  pool: QuestionRecord[],
  difficulty: DifficultyLevel,
  targetSlot: SlotRoleHint | undefined,
  recentIds: Set<string>,
  excludeIds: Set<string>,
  excludePrompts: Set<string>,
  keywordHints: string[],
  rng: () => number,
  allowCustomUploadFallback: boolean
): QuestionRecord | null {
  const valid = hardFilterValidPool(
    pool,
    difficulty,
    excludeIds,
    excludePrompts,
    allowCustomUploadFallback
  );
  if (valid.length === 0) return null;

  const scored = valid
    .map((q) => ({
      q,
      s: scoreWithinValidPool(q, difficulty, targetSlot, recentIds, keywordHints, rng),
    }))
    .sort((a, b) => b.s - a.s);

  return scored[0]?.q || null;
}

export function findCoherentRolePlayTrio(
  rpQuestions: QuestionRecord[],
  excludeTopics: string[] = [],
  difficulty: DifficultyLevel = 4,
  recentIds: Set<string> = new Set(),
  excludeIds: Set<string> = new Set(),
  rng: () => number = Math.random,
  excludePrompts: Set<string> = new Set(),
  allowCustomUploadFallback = false
): {
  trio: [QuestionRecord, QuestionRecord, QuestionRecord];
  topic: string;
  rationale: string;
} | null {
  const validPool = hardFilterValidPool(
    rpQuestions,
    difficulty,
    excludeIds,
    excludePrompts,
    allowCustomUploadFallback
  );

  const nonExcluded = validPool.filter((q) => !excludeTopics.includes(q.topic));
  const pool = nonExcluded.length >= 3 ? nonExcluded : validPool;

  const byTopic: Record<string, QuestionRecord[]> = {};
  for (const q of pool) {
    if (!byTopic[q.topic]) byTopic[q.topic] = [];
    byTopic[q.topic].push(q);
  }

  interface ScoredTrio {
    trio: [QuestionRecord, QuestionRecord, QuestionRecord];
    topic: string;
    score: number;
  }

  const candidateTrios: ScoredTrio[] = [];

  for (const [topic, topicQuestions] of Object.entries(byTopic)) {
    const infos = topicQuestions.filter(
      (q) => q.slotRole === 'RP_INFO' || q.rpRole === 'info_request'
    );
    const sols = topicQuestions.filter(
      (q) => q.slotRole === 'RP_SOLUTION' || q.rpRole === 'giving_solution'
    );
    const exps = topicQuestions.filter(
      (q) => q.slotRole === 'RP_EXP' || q.rpRole === 'experience'
    );

    if (infos.length > 0 && sols.length > 0 && exps.length > 0) {
      for (const info of infos) {
        const infoScenario = info.scenarioTag || extractScenarioKey(info.question);
        const sol =
          sols.find(
            (s) =>
              s.id !== info.id &&
              normalizePromptText(s.question) !== normalizePromptText(info.question) &&
              (s.scenarioTag || extractScenarioKey(s.question)) === infoScenario
          ) ||
          sols.find(
            (s) =>
              s.id !== info.id &&
              normalizePromptText(s.question) !== normalizePromptText(info.question)
          );
        if (!sol) continue;

        const exp =
          exps.find(
            (e) =>
              e.id !== info.id &&
              e.id !== sol.id &&
              normalizePromptText(e.question) !== normalizePromptText(info.question) &&
              normalizePromptText(e.question) !== normalizePromptText(sol.question) &&
              (e.scenarioTag || extractScenarioKey(e.question)) === infoScenario
          ) ||
          exps.find(
            (e) =>
              e.id !== info.id &&
              e.id !== sol.id &&
              normalizePromptText(e.question) !== normalizePromptText(info.question) &&
              normalizePromptText(e.question) !== normalizePromptText(sol.question)
          );
        if (!exp) continue;

        const exactMatches = [info, sol, exp].filter(
          (item) => item.difficultyMin === difficulty && item.difficultyMax === difficulty
        ).length;
        const freshCount = [info, sol, exp].filter((item) => !recentIds.has(item.id)).length;
        const levelTopicSalt = stableFnv1aHash(`rp:${topic}:${info.id}:${difficulty}`) % 45;

        const score =
          exactMatches * 140 +
          freshCount * 75 +
          levelTopicSalt +
          rng() * 15;

        candidateTrios.push({
          trio: [info, sol, exp],
          topic,
          score,
        });
      }
    }
  }

  candidateTrios.sort((a, b) => b.score - a.score);
  if (candidateTrios.length > 0) {
    const chosen = candidateTrios[0];
    return {
      trio: chosen.trio,
      topic: chosen.topic,
      rationale: `Bộ Role Play chủ đề "${chosen.topic}" (mức ${difficulty}): Q11 hỏi thông tin, Q12 giải quyết tình huống, Q13 trải nghiệm liên quan.`,
    };
  }

  // Fallback for minimal custom Excel files if roles weren't explicitly tagged
  if (allowCustomUploadFallback) {
    for (const [topic, list] of Object.entries(byTopic)) {
      if (list.length >= 3) {
        return {
          trio: [list[0], list[1], list[2]],
          topic,
          rationale: `Bộ Role Play chủ đề "${topic}".`,
        };
      }
    }
  }

  return null;
}

function buildLevelQ1IntroRecord(
  difficulty: DifficultyLevel,
  bankHash: string,
  bankFileName: string
): QuestionRecord {
  const texts: Record<DifficultyLevel, string> = {
    1: 'Hello. Let’s start. What is your name, and where do you live?',
    2: 'Let’s start the interview. Tell me your name, where you live, and two things you like doing in your free time.',
    3: 'Let’s start the interview now. Tell me something about yourself, your daily life or studies, and what you enjoy doing.',
    4: 'Let’s begin the interview. Please introduce yourself, tell me about your background or daily routine, and share an interest you spend time on.',
    5: 'Let’s start the interview now. Give me a well-organized introduction about yourself, your current responsibilities, and how your interests have evolved recently.',
    6: 'Welcome to the interview. Please introduce yourself in detail, outlining your background, long-term priorities, and how your perspectives on work or community life have developed.',
  };

  return {
    id: `q_intro_lvl${difficulty}`,
    sheet: 'Standard',
    row: difficulty,
    type: 'Introduction',
    topic: 'Self Introduction',
    questionTypes: difficulty >= 5 ? 'Warm-up & Overview' : 'Warm-up',
    question: texts[difficulty],
    timingRaw: '1 phút',
    parsedDurationSeconds: 60,
    hasExplicitTiming: true,
    temporalFocus: 'present',
    isComparisonCandidate: false,
    isPastExperienceCandidate: false,
    rpRole: 'none',
    difficultyMin: difficulty,
    difficultyMax: difficulty,
    sourceTag: 'internal_opic_lab_supplement',
    fileHash: bankHash,
    fileName: bankFileName,
  };
}

/**
 * Validates all strict blueprint invariants on the generated 15-question ExamPlan.
 */
export function validateGeneratedExamPlan(
  plan: ExamPlan,
  topicMapping?: SurveyTopicMapping
): void {
  if (!plan || !Array.isArray(plan.items) || plan.items.length !== 15) {
    throw new Error(
      `Lỗi xác thực đề thi: phải có đúng 15 câu hỏi (hiện có ${plan?.items?.length || 0}).`
    );
  }

  const uniqueIds = new Set<string>();
  const uniquePrompts = new Set<string>();
  const forbiddenSet = new Set(topicMapping?.forbiddenTopics || []);
  const expectedTimer =
    plan.surveyProfile?.timerSeconds === 60 || plan.surveyProfile?.timerSeconds === 90
      ? plan.surveyProfile.timerSeconds
      : null;
  const expectSlotOrder = plan.surveyProfile?.timerSeconds === 'slot_60_90_120';

  for (let i = 0; i < 15; i++) {
    const item = plan.items[i];
    if (!item || item.qNumber !== i + 1) {
      throw new Error(`Lỗi xác thực đề thi: sai thứ tự câu tại vị trí ${i + 1}.`);
    }

    const q = item.question;
    if (!q || !q.id) {
      throw new Error(`Lỗi xác thực đề thi: thiếu questionId tại Q${item.qNumber}.`);
    }
    if (uniqueIds.has(q.id)) {
      throw new Error(`Lỗi xác thực đề thi: trùng questionId "${q.id}".`);
    }
    uniqueIds.add(q.id);

    const normPrompt = normalizePromptText(q.question);
    if (!normPrompt) {
      throw new Error(`Lỗi xác thực đề thi: nội dung câu hỏi rỗng tại Q${item.qNumber}.`);
    }
    if (uniquePrompts.has(normPrompt)) {
      throw new Error(`Lỗi xác thực đề thi: trùng nội dung câu hỏi tại Q${item.qNumber}.`);
    }
    uniquePrompts.add(normPrompt);

    if (plan.difficulty < q.difficultyMin || plan.difficulty > q.difficultyMax) {
      throw new Error(
        `Lỗi xác thực đề thi: Q${item.qNumber} (${q.id}) có ngưỡng độ khó [${q.difficultyMin}..${q.difficultyMax}] không khớp độ khó đề ${plan.difficulty}.`
      );
    }

    if (
      item.practiceCapSeconds !== 60 &&
      item.practiceCapSeconds !== 90 &&
      item.practiceCapSeconds !== 120
    ) {
      throw new Error(
        `Lỗi xác thực đề thi: Q${item.qNumber} có thời lượng ${item.practiceCapSeconds}s không hợp lệ (chỉ cho phép 60, 90 hoặc 120s).`
      );
    }
    if (expectedTimer !== null && item.practiceCapSeconds !== expectedTimer) {
      throw new Error(
        `Lỗi xác thực đề thi: Q${item.qNumber} lệch thời lượng khảo sát (${item.practiceCapSeconds}s != ${expectedTimer}s).`
      );
    }
    if (expectSlotOrder) {
      const slotCap = resolveSlotTimerSeconds(item.qNumber, item.role, q, 'slot_60_90_120');
      if (item.practiceCapSeconds !== slotCap) {
        throw new Error(
          `Lỗi xác thực đề thi: Q${item.qNumber} lệch thời lượng theo slot (${item.practiceCapSeconds}s != ${slotCap}s).`
        );
      }
    }

    if (forbiddenSet.has(item.topic) || forbiddenSet.has(q.topic)) {
      throw new Error(
        `Lỗi xác thực đề thi: Q${item.qNumber} vi phạm ràng buộc khảo sát với chủ đề cấm "${item.topic}".`
      );
    }
  }

  if (plan.difficulty >= 3) {
    const q11 = plan.items[10];
    const q12 = plan.items[11];
    const q13 = plan.items[12];
    if (
      q11.topic !== q12.topic ||
      q12.topic !== q13.topic ||
      !q11.question.type.toLowerCase().includes('role play')
    ) {
      throw new Error(
        `Lỗi xác thực đề thi: Q11–Q13 ở mức ${plan.difficulty} không phải bộ Role Play cùng kịch bản.`
      );
    }
  }

  if (
    plan.difficulty >= 5 &&
    topicMapping &&
    topicMapping.constraints.part5Concerns.length === 3
  ) {
    const chosenConcerns = new Set(topicMapping.constraints.part5Concerns);
    const c14 = plan.items[13].question.concernTag;
    const c15 = plan.items[14].question.concernTag;
    if ((c14 || c15) && (!c14 || !c15 || !chosenConcerns.has(c14) || !chosenConcerns.has(c15) || c14 === c15)) {
      throw new Error(
        `Lỗi xác thực đề thi: Q14–Q15 mức ${plan.difficulty} phải gắn với 2 chủ đề Phần 5 khác nhau đã chọn.`
      );
    }
  }
}

export interface ExamPlanOptions {
  difficulty?: DifficultyLevel;
  surveyProfile?: SurveyProfile;
  recentQuestionIds?: string[];
  seed?: string | number;
}

/**
 * Generates an authoritative 15-question Exam Plan with strict level calibration [1..6],
 * survey grounding without contradictory topics, Part-5 level 5-6 social prompts,
 * unique questionIds & prompts, and strict 60/90s timer enforcement.
 */
export function generateAuthoritativeExamPlan(
  bank: QuestionBankData,
  mode: ExamMode,
  selectedTopics: string[] = [],
  practiceCapPreference: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s' = 'slot_60_90_120',
  options: ExamPlanOptions = {}
): ExamPlan {
  if (!bank || !bank.comboTopics || bank.comboTopics.length === 0) {
    throw new Error('Ngân hàng câu hỏi chưa hợp lệ hoặc chưa được tải.');
  }

  const rng = createSeededRng(options.seed);
  const difficulty: DifficultyLevel = options.difficulty || options.surveyProfile?.difficulty || 4;
  const recentIds = new Set<string>(
    options.recentQuestionIds || options.surveyProfile?.recentQuestionIds || []
  );

  let effectiveCapPref: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s' = practiceCapPreference;
  if (options.surveyProfile?.timerSeconds === 60) {
    effectiveCapPref = '60s';
  } else if (options.surveyProfile?.timerSeconds === 90 && practiceCapPreference === '90s') {
    effectiveCapPref = '90s';
  } else if (options.surveyProfile?.timerSeconds === 'slot_60_90_120') {
    effectiveCapPref = 'slot_60_90_120';
  }
  const surveyTimerValue: 60 | 90 | 'slot_60_90_120' =
    effectiveCapPref === '60s' ? 60 : effectiveCapPref === '90s' ? 90 : 'slot_60_90_120';

  const hasExplicitBankCalibration = bank.allQuestions.some(
    (q) => q.difficultyMin === q.difficultyMax
  );
  const allowCustomUploadFallback = !hasExplicitBankCalibration;

  const comboTopics = [...bank.comboTopics];
  const allTopicNames = comboTopics.map((t) => t.topic);

  let topicMapping: SurveyTopicMapping | undefined;
  let effectiveSelectedTopics = [...selectedTopics];

  if (mode === 'SURVEY' && options.surveyProfile) {
    topicMapping = mapSurveyToTopicPlan(options.surveyProfile, allTopicNames);
    effectiveSelectedTopics = [...topicMapping.topics];
  }

  const forbiddenTopics = new Set<string>(topicMapping?.forbiddenTopics || []);
  const keywordHintsByTopic = topicMapping?.keywordHintsByTopic || {};

  let mainTopicAName = '';
  let mainTopicBName = '';
  let mainTopicCName = '';
  let extraTopic1Name = '';
  let extraTopic2Name = '';
  let extraLowBlockTopicName = '';

  const isTopicComboCapable = (topicName: string): boolean => {
    const td = comboTopics.find((t) => t.topic === topicName);
    if (!td) return false;
    if (td.questions.length < 3) return false;
    if (allowCustomUploadFallback) return true;
    // Must have >= 3 valid level-filtered items
    const valid = td.questions.filter(
      (q) => difficulty >= q.difficultyMin && difficulty <= q.difficultyMax
    );
    return valid.length >= 3;
  };

  if (mode === 'TOPIC_SELECTION') {
    if (effectiveSelectedTopics.length < 8) {
      throw new Error(
        `Chế độ chọn chủ đề yêu cầu chọn ít nhất 8 chủ đề Combo. Hiện tại mới chọn ${effectiveSelectedTopics.length} chủ đề.`
      );
    }
    const validSelected = effectiveSelectedTopics.filter(
      (t) => allTopicNames.includes(t) && isTopicComboCapable(t)
    );
    if (validSelected.length < 3) {
      throw new Error('Không đủ chủ đề hợp lệ trong ngân hàng câu hỏi hiện tại.');
    }
    const shuffled = shuffleArray([...validSelected], rng);
    mainTopicAName = shuffled[0];
    mainTopicBName = shuffled[1];
    mainTopicCName = shuffled[2];

    const unselected = comboTopics.filter(
      (t) => !validSelected.includes(t.topic) && !forbiddenTopics.has(t.topic)
    );
    const outsideShuffled = shuffleArray(unselected, rng);
    if (outsideShuffled.length < 2) {
      throw new Error('Không còn đủ chủ đề ngoài danh sách chọn cho Q14–Q15.');
    }
    extraLowBlockTopicName = (outsideShuffled.find((t) => isTopicComboCapable(t.topic)) || outsideShuffled[0]).topic;
    const rem = outsideShuffled.filter((t) => t.topic !== extraLowBlockTopicName);
    extraTopic1Name = (rem[0] || outsideShuffled[0]).topic;
    extraTopic2Name = (rem[1] || rem[0] || outsideShuffled[0]).topic;
  } else if (mode === 'SURVEY') {
    // Ground Q2-10 strictly in REAL mapped survey topics (NO random padding with sports/work/school!)
    const mappedValid = effectiveSelectedTopics.filter(
      (t) => !forbiddenTopics.has(t) && isTopicComboCapable(t)
    );

    if (mappedValid.length < 3) {
      // Defensive safe neutral padding ONLY if user somehow had <3 mappable topics on an external workbook
      const neutralCandidates = shuffleArray(
        NEUTRAL_OUTSIDE_TOPICS.filter(
          (t) => !forbiddenTopics.has(t) && !mappedValid.includes(t) && isTopicComboCapable(t)
        ),
        rng
      );
      for (const n of neutralCandidates) {
        if (mappedValid.length >= 3) break;
        mappedValid.push(n);
      }
    }

    if (mappedValid.length < 3) {
      throw new Error('Không đủ 3 chủ đề hợp lệ từ khảo sát để tạo đề thi 15 câu.');
    }

    const shuffledSurvey = shuffleArray([...mappedValid], rng);
    mainTopicAName = shuffledSurvey[0];
    mainTopicBName = shuffledSurvey[1];
    mainTopicCName = shuffledSurvey[2];

    // Pick outside-survey topics cleanly: NEVER in mapped survey topics, NEVER in forbiddenTopics
    const surveyTopicSet = new Set(effectiveSelectedTopics);
    const outsidePool = comboTopics.filter(
      (t) =>
        !surveyTopicSet.has(t.topic) &&
        !forbiddenTopics.has(t.topic) &&
        !t.questions.every((q) => Boolean(q.concernTag))
    );
    const neutralPreferred = shuffleArray(
      outsidePool.filter((t) => NEUTRAL_OUTSIDE_TOPICS.includes(t.topic)),
      rng
    );
    const otherOutside = shuffleArray(
      outsidePool.filter((t) => !NEUTRAL_OUTSIDE_TOPICS.includes(t.topic)),
      rng
    );
    const orderedOutside = [...neutralPreferred, ...otherOutside];

    if (difficulty <= 2) {
      const lowCapable = orderedOutside.filter((t) => isTopicComboCapable(t.topic));
      if (lowCapable.length === 0) {
        throw new Error('Không đủ chủ đề ngoài khảo sát cho phần mở rộng Q11–Q13 ở mức cơ bản.');
      }
      extraLowBlockTopicName = lowCapable[0].topic;
      const rem = orderedOutside.filter((t) => t.topic !== extraLowBlockTopicName);
      extraTopic1Name = (rem[0] || orderedOutside[0]).topic;
      extraTopic2Name = (rem[1] || rem[0] || orderedOutside[0]).topic;
    } else if (difficulty <= 4) {
      const cand1 = orderedOutside.filter((t) =>
        t.questions.some(
          (q) =>
            (q.slotRole === 'EXTRA_Q14' || q.isComparisonCandidate) &&
            (allowCustomUploadFallback || (difficulty >= q.difficultyMin && difficulty <= q.difficultyMax))
        )
      );
      const cand2 = orderedOutside.filter((t) =>
        t.questions.some(
          (q) =>
            (q.slotRole === 'EXTRA_Q15' || q.isPastExperienceCandidate) &&
            (allowCustomUploadFallback || (difficulty >= q.difficultyMin && difficulty <= q.difficultyMax))
        )
      );
      const t1 = cand1[0] || orderedOutside[0];
      const t2 = cand2.find((t) => t.topic !== t1?.topic) || orderedOutside.find((t) => t.topic !== t1?.topic);
      if (!t1 || !t2) {
        throw new Error('Không đủ 2 chủ đề ngoài khảo sát cho Q14 và Q15.');
      }
      extraTopic1Name = t1.topic;
      extraTopic2Name = t2.topic;
    } else {
      // Levels 5-6: Q14 & Q15 driven by Part 5 concerns (handled below); keep placeholder safe values if no Part 5
      extraTopic1Name = orderedOutside[0]?.topic || '';
      extraTopic2Name = orderedOutside[1]?.topic || '';
    }
  } else {
    // RANDOM MODE
    const eligibleTopics = comboTopics.filter(
      (t) => isTopicComboCapable(t.topic) && !t.questions.every((q) => Boolean(q.concernTag))
    );
    if (eligibleTopics.length < 5) {
      throw new Error(
        `Ngân hàng câu hỏi cần ít nhất 5 chủ đề Combo phù hợp mức ${difficulty} (hiện có ${eligibleTopics.length}).`
      );
    }
    const shuffledAll = shuffleArray([...eligibleTopics], rng);
    mainTopicAName = shuffledAll[0].topic;
    mainTopicBName = shuffledAll[1].topic;
    mainTopicCName = shuffledAll[2].topic;

    const rem = shuffledAll.slice(3);
    extraLowBlockTopicName = rem[0].topic;
    extraTopic1Name = (rem[1] || rem[0]).topic;
    extraTopic2Name = (rem[2] || rem[1] || rem[0]).topic;
  }

  const usedQuestionIds = new Set<string>();
  const usedPromptTexts = new Set<string>();

  function reserveQuestion(q: QuestionRecord): QuestionRecord {
    usedQuestionIds.add(q.id);
    usedPromptTexts.add(normalizePromptText(q.question));
    return q;
  }

  function getOrderedMainTopicBlock(
    topicName: string,
    targetDiff: DifficultyLevel
  ): QuestionRecord[] {
    const topicData = comboTopics.find((t) => t.topic === topicName);
    if (!topicData || topicData.questions.length < 3) {
      throw new Error(`Chủ đề "${topicName}" không có đủ 3 câu hỏi Combo.`);
    }

    const hints = keywordHintsByTopic[topicName] || [];
    const slotOrder: SlotRoleHint[] = ['COMBO_1', 'COMBO_2', 'COMBO_3'];
    const picked: QuestionRecord[] = [];

    for (const slotRole of slotOrder) {
      const choice = pickBestCandidate(
        topicData.questions,
        targetDiff,
        slotRole,
        recentIds,
        usedQuestionIds,
        usedPromptTexts,
        hints,
        rng,
        allowCustomUploadFallback
      );
      if (!choice) {
        throw new Error(
          `Chủ đề "${topicName}" không đủ câu hỏi phù hợp mức ${targetDiff} cho vị trí ${slotRole}.`
        );
      }
      picked.push(reserveQuestion(choice));
    }

    return picked;
  }

  const blockA = getOrderedMainTopicBlock(mainTopicAName, difficulty);
  const blockB = getOrderedMainTopicBlock(mainTopicBName, difficulty);
  const blockC = getOrderedMainTopicBlock(mainTopicCName, difficulty);

  const q1Record = reserveQuestion(
    buildLevelQ1IntroRecord(difficulty, bank.fileHash, bank.fileName)
  );

  let q11To13Items: ExamItem[] = [];
  let q14Question: QuestionRecord;
  let q15Question: QuestionRecord;
  let rpTopic = '';
  let rpRationale = '';

  if (difficulty <= 2) {
    const lowExtraData = comboTopics.find((t) => t.topic === extraLowBlockTopicName)!;
    const lowBlock = getOrderedMainTopicBlock(lowExtraData.topic, difficulty);
    rpTopic = `${lowExtraData.topic} (Cơ bản ngoài khảo sát)`;
    rpRationale = `Mức ${difficulty} (Cơ bản): Q11–Q13 tập trung câu hỏi đơn giản ngoài khảo sát thuộc chủ đề "${lowExtraData.topic}".`;

    q11To13Items = lowBlock.map((q, idx) => {
      const qNum = idx + 11;
      const role = 'EXTERNAL_COMBO' as const;
      return {
        qNumber: qNum,
        role,
        roleLabel: `Chủ đề mở rộng (Cơ bản): ${lowExtraData.topic} (${idx + 1}/3)`,
        topic: lowExtraData.topic,
        question: q,
        bankDurationSeconds: q.parsedDurationSeconds,
        temporalFocus: q.temporalFocus,
        practiceCapSeconds: resolveSlotTimerSeconds(qNum, role, q, effectiveCapPref),
        auditNote: `Mức ${difficulty}: Ngoài khảo sát (${q.questionTypes}).`,
      };
    });

    const e1Pool = comboTopics.find((t) => t.topic === extraTopic1Name)?.questions || [];
    const e2Pool = comboTopics.find((t) => t.topic === extraTopic2Name)?.questions || [];
    const picked14 = pickBestCandidate(
      e1Pool,
      difficulty,
      'EXTRA_Q14',
      recentIds,
      usedQuestionIds,
      usedPromptTexts,
      [],
      rng,
      allowCustomUploadFallback
    );
    if (!picked14) throw new Error(`Không đủ câu hỏi ngoài khảo sát mức ${difficulty} cho Q14.`);
    q14Question = reserveQuestion(picked14);

    const picked15 = pickBestCandidate(
      e2Pool,
      difficulty,
      'EXTRA_Q15',
      recentIds,
      usedQuestionIds,
      usedPromptTexts,
      [],
      rng,
      allowCustomUploadFallback
    );
    if (!picked15) throw new Error(`Không đủ câu hỏi ngoài khảo sát mức ${difficulty} cho Q15.`);
    q15Question = reserveQuestion(picked15);
  } else {
    // Levels 3-6: Coherent Role Play Trio Q11-Q13
    const excludeForRP = [
      mainTopicAName,
      mainTopicBName,
      mainTopicCName,
      extraTopic1Name,
      extraTopic2Name,
      ...Array.from(forbiddenTopics),
    ];
    const rpTrioResult = findCoherentRolePlayTrio(
      bank.rolePlayQuestions,
      excludeForRP,
      difficulty,
      recentIds,
      usedQuestionIds,
      rng,
      usedPromptTexts,
      allowCustomUploadFallback
    );

    if (!rpTrioResult) {
      throw new Error(
        `Không thể tạo bộ Role Play 3 câu (Q11-Q13) mức ${difficulty} từ ngân hàng câu hỏi.`
      );
    }

    rpTopic = rpTrioResult.topic;
    rpRationale = rpTrioResult.rationale;
    for (const q of rpTrioResult.trio) reserveQuestion(q);

    q11To13Items = [
      {
        qNumber: 11,
        role: 'RP_INFO',
        roleLabel: `Role Play 1/3: Hỏi thông tin (${rpTrioResult.topic})`,
        topic: rpTrioResult.topic,
        question: rpTrioResult.trio[0],
        bankDurationSeconds: rpTrioResult.trio[0].parsedDurationSeconds,
        temporalFocus: 'present',
        practiceCapSeconds: resolveSlotTimerSeconds(11, 'RP_INFO', rpTrioResult.trio[0], effectiveCapPref),
        auditNote: `Role Play Q11 (Hỏi thông tin) - Mức ${difficulty}.`,
      },
      {
        qNumber: 12,
        role: 'RP_SOLUTION',
        roleLabel: `Role Play 2/3: Xử lý tình huống (${rpTrioResult.topic})`,
        topic: rpTrioResult.topic,
        question: rpTrioResult.trio[1],
        bankDurationSeconds: rpTrioResult.trio[1].parsedDurationSeconds,
        temporalFocus: 'present',
        practiceCapSeconds: resolveSlotTimerSeconds(12, 'RP_SOLUTION', rpTrioResult.trio[1], effectiveCapPref),
        auditNote: `Role Play Q12 (Giải pháp/Phương án) - Mức ${difficulty}.`,
      },
      {
        qNumber: 13,
        role: 'RP_EXP',
        roleLabel: `Role Play 3/3: Trải nghiệm liên quan (${rpTrioResult.topic})`,
        topic: rpTrioResult.topic,
        question: rpTrioResult.trio[2],
        bankDurationSeconds: rpTrioResult.trio[2].parsedDurationSeconds,
        temporalFocus: 'past',
        practiceCapSeconds: resolveSlotTimerSeconds(13, 'RP_EXP', rpTrioResult.trio[2], effectiveCapPref),
        auditNote: `Role Play Q13 (Trải nghiệm liên quan) - Mức ${difficulty}.`,
      },
    ];

    const part5Concerns = topicMapping?.constraints.part5Concerns || [];
    if (difficulty >= 5 && part5Concerns.length >= 2) {
      const shuffledConcerns = shuffleArray([...part5Concerns], rng);
      const c14: Part5ConcernId = shuffledConcerns[0];
      const c15: Part5ConcernId = shuffledConcerns[1];

      const pool14Tagged = bank.allQuestions.filter(
        (q) =>
          q.concernTag === c14 &&
          q.slotRole === 'EXTRA_Q14' &&
          q.topic !== mainTopicAName &&
          q.topic !== mainTopicBName &&
          q.topic !== mainTopicCName &&
          !forbiddenTopics.has(q.topic)
      );
      const pool15Tagged = bank.allQuestions.filter(
        (q) =>
          q.concernTag === c15 &&
          q.slotRole === 'EXTRA_Q15' &&
          q.topic !== mainTopicAName &&
          q.topic !== mainTopicBName &&
          q.topic !== mainTopicCName &&
          !forbiddenTopics.has(q.topic)
      );

      const picked14 = pickBestCandidate(
        pool14Tagged,
        difficulty,
        'EXTRA_Q14',
        recentIds,
        usedQuestionIds,
        usedPromptTexts,
        [],
        rng,
        allowCustomUploadFallback
      );
      const picked15 = pickBestCandidate(
        pool15Tagged,
        difficulty,
        'EXTRA_Q15',
        recentIds,
        usedQuestionIds,
        usedPromptTexts,
        [],
        rng,
        allowCustomUploadFallback
      );

      if (picked14 && picked15) {
        q14Question = reserveQuestion(picked14);
        q15Question = reserveQuestion(picked15);
        extraTopic1Name = q14Question.topic;
        extraTopic2Name = q15Question.topic;
      } else {
        // Authentic 275-question bank has no .concernTag; map Part-5 concerns to authentic outside topics
        const surveyTopicSet = new Set(effectiveSelectedTopics);
        const pickOutsideConcernTopic = (concernId: Part5ConcernId, excludeTopic: string): string | undefined => {
          const candidates = (PART5_CONCERN_OUTSIDE_TOPICS[concernId] || []).filter(
            (t) =>
              t !== excludeTopic &&
              t !== mainTopicAName &&
              t !== mainTopicBName &&
              t !== mainTopicCName &&
              !surveyTopicSet.has(t) &&
              !forbiddenTopics.has(t) &&
              comboTopics.some((ct) => ct.topic === t && ct.questions.length > 0)
          );
          if (candidates.length === 0) return undefined;
          return candidates[stableFnv1aHash(`${concernId}:${difficulty}`) % candidates.length];
        };

        const mappedTopic14 = pickOutsideConcernTopic(c14, '');
        if (mappedTopic14) extraTopic1Name = mappedTopic14;
        const mappedTopic15 = pickOutsideConcernTopic(c15, extraTopic1Name);
        if (mappedTopic15) extraTopic2Name = mappedTopic15;

        const extra1Pool = comboTopics.find((t) => t.topic === extraTopic1Name)?.questions || [];
        const extra2Pool = comboTopics.find((t) => t.topic === extraTopic2Name)?.questions || [];
        const f14 = pickBestCandidate(
          extra1Pool,
          difficulty,
          'EXTRA_Q14',
          recentIds,
          usedQuestionIds,
          usedPromptTexts,
          [],
          rng,
          allowCustomUploadFallback
        );
        const f15 = pickBestCandidate(
          extra2Pool,
          difficulty,
          'EXTRA_Q15',
          recentIds,
          usedQuestionIds,
          usedPromptTexts,
          [],
          rng,
          allowCustomUploadFallback
        );
        if (!f14 || !f15) throw new Error(`Không đủ câu hỏi mức ${difficulty} cho Q14–Q15.`);
        q14Question = reserveQuestion(f14);
        q15Question = reserveQuestion(f15);
      }
    } else {
      // Levels 3-4 or non-survey 5-6
      const extra1Pool = comboTopics.find((t) => t.topic === extraTopic1Name)?.questions || [];
      const extra2Pool = comboTopics.find((t) => t.topic === extraTopic2Name)?.questions || [];

      const picked14 = pickBestCandidate(
        extra1Pool,
        difficulty,
        'EXTRA_Q14',
        recentIds,
        usedQuestionIds,
        usedPromptTexts,
        [],
        rng,
        allowCustomUploadFallback
      );
      if (!picked14) throw new Error(`Không đủ câu hỏi ngoài khảo sát mức ${difficulty} cho Q14.`);
      q14Question = reserveQuestion(picked14);

      const picked15 = pickBestCandidate(
        extra2Pool,
        difficulty,
        'EXTRA_Q15',
        recentIds,
        usedQuestionIds,
        usedPromptTexts,
        [],
        rng,
        allowCustomUploadFallback
      );
      if (!picked15) throw new Error(`Không đủ câu hỏi ngoài khảo sát mức ${difficulty} cho Q15.`);
      q15Question = reserveQuestion(picked15);
    }
  }

  const concernLabelVi = (tag?: Part5ConcernId): string =>
    PART5_CONCERN_OPTIONS.find((c) => c.id === tag)?.label || '';

  const items: ExamItem[] = [
    {
      qNumber: 1,
      role: 'Q1_INTRO',
      roleLabel: 'Câu mở đầu — Giới thiệu bản thân',
      topic: 'Self Introduction',
      question: q1Record,
      bankDurationSeconds: 60,
      temporalFocus: 'present',
      practiceCapSeconds: resolveSlotTimerSeconds(1, 'Q1_INTRO', q1Record, effectiveCapPref),
      auditNote: `Q1 mở đầu hiệu chỉnh cho mức ${difficulty}.`,
    },
    ...blockA.map((q, idx) => {
      const qNum = idx + 2;
      return {
        qNumber: qNum,
        role: 'MAIN_A' as const,
        roleLabel: `Chủ đề 1: ${mainTopicAName} (Câu ${idx + 1}/3)`,
        topic: mainTopicAName,
        question: q,
        bankDurationSeconds: q.parsedDurationSeconds,
        temporalFocus: q.temporalFocus,
        practiceCapSeconds: resolveSlotTimerSeconds(qNum, 'MAIN_A', q, effectiveCapPref),
        auditNote: `Chủ đề A (Mức ${difficulty}): ${q.questionTypes}, nguồn=${q.sourceTag}.`,
      };
    }),
    ...blockB.map((q, idx) => {
      const qNum = idx + 5;
      return {
        qNumber: qNum,
        role: 'MAIN_B' as const,
        roleLabel: `Chủ đề 2: ${mainTopicBName} (Câu ${idx + 1}/3)`,
        topic: mainTopicBName,
        question: q,
        bankDurationSeconds: q.parsedDurationSeconds,
        temporalFocus: q.temporalFocus,
        practiceCapSeconds: resolveSlotTimerSeconds(qNum, 'MAIN_B', q, effectiveCapPref),
        auditNote: `Chủ đề B (Mức ${difficulty}): ${q.questionTypes}, nguồn=${q.sourceTag}.`,
      };
    }),
    ...blockC.map((q, idx) => {
      const qNum = idx + 8;
      return {
        qNumber: qNum,
        role: 'MAIN_C' as const,
        roleLabel: `Chủ đề 3: ${mainTopicCName} (Câu ${idx + 1}/3)`,
        topic: mainTopicCName,
        question: q,
        bankDurationSeconds: q.parsedDurationSeconds,
        temporalFocus: q.temporalFocus,
        practiceCapSeconds: resolveSlotTimerSeconds(qNum, 'MAIN_C', q, effectiveCapPref),
        auditNote: `Chủ đề C (Mức ${difficulty}): ${q.questionTypes}, nguồn=${q.sourceTag}.`,
      };
    }),
    ...q11To13Items,
    {
      qNumber: 14,
      role: 'EXTRA_COMPARISON',
      roleLabel:
        q14Question.concernTag
          ? `Xã hội & Thay đổi (${concernLabelVi(q14Question.concernTag)})`
          : difficulty <= 2
          ? `Chủ đề ngoài khảo sát 1: ${extraTopic1Name}`
          : `So sánh ngoài khảo sát: ${extraTopic1Name}`,
      topic: extraTopic1Name,
      question: q14Question,
      bankDurationSeconds: q14Question.parsedDurationSeconds,
      temporalFocus: q14Question.temporalFocus,
      practiceCapSeconds: resolveSlotTimerSeconds(14, 'EXTRA_COMPARISON', q14Question, effectiveCapPref),
      auditNote: q14Question.concernTag
        ? `Q14 theo chủ đề Phần 5 (${concernLabelVi(q14Question.concernTag)}) - Mức ${difficulty}.`
        : `Q14 ngoài khảo sát "${extraTopic1Name}" (Mức ${difficulty}).`,
    },
    {
      qNumber: 15,
      role: 'EXTRA_PAST',
      roleLabel:
        q15Question.concernTag
          ? `Quan điểm & Đánh đổi (${concernLabelVi(q15Question.concernTag)})`
          : difficulty <= 2
          ? `Chủ đề ngoài khảo sát 2: ${extraTopic2Name}`
          : difficulty >= 5
          ? `Phân tích / Quan điểm ngoài khảo sát: ${extraTopic2Name}`
          : `Trải nghiệm ngoài khảo sát: ${extraTopic2Name}`,
      topic: extraTopic2Name,
      question: q15Question,
      bankDurationSeconds: q15Question.parsedDurationSeconds,
      temporalFocus: q15Question.temporalFocus,
      practiceCapSeconds: resolveSlotTimerSeconds(15, 'EXTRA_PAST', q15Question, effectiveCapPref),
      auditNote: q15Question.concernTag
        ? `Q15 theo chủ đề Phần 5 (${concernLabelVi(q15Question.concernTag)}) - Mức ${difficulty}.`
        : `Q15 ngoài khảo sát "${extraTopic2Name}" (Mức ${difficulty}).`,
    },
  ];

  const plan: ExamPlan = {
    id: `exam_${Date.now()}_${Math.floor(rng() * 1e9).toString(36)}`,
    mode,
    difficulty,
    selectedTopics: mode === 'RANDOM' ? [] : effectiveSelectedTopics,
    surveyProfile: options.surveyProfile
      ? {
          ...options.surveyProfile,
          difficulty,
          timerSeconds: surveyTimerValue,
        }
      : undefined,
    mainTopicA: mainTopicAName,
    mainTopicB: mainTopicBName,
    mainTopicC: mainTopicCName,
    extraTopic1: extraTopic1Name,
    extraTopic2: extraTopic2Name,
    rpTopic,
    rpRationale,
    bankHash: bank.fileHash,
    bankFileName: bank.fileName,
    createdAt: new Date().toISOString(),
    items,
  };

  validateGeneratedExamPlan(plan, topicMapping);
  return plan;
}
