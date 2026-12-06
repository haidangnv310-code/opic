/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type QuestionTypeCategory =
  | 'Description'
  | 'Routine'
  | 'Preference'
  | 'Comparison'
  | 'Past Experience'
  | 'Problem Solving'
  | 'Opinion & Explanation'
  | 'RP - Asking Questions'
  | 'RP - Giving Solutions'
  | 'RP - Related Experience'
  | 'Other';

export type TemporalFocus = 'present' | 'past' | 'comparison' | 'future_mixed';
export type DifficultyLevel = 1 | 2 | 3 | 4 | 5 | 6;
export type QuestionSourceTag = 'bank_original' | 'internal_opic_lab_supplement';

export type WorkFieldOption =
  | 'business_company'
  | 'home_business'
  | 'teacher_educator'
  | 'no_work_experience';

export type TeacherLevelOption = 'higher_ed' | 'k12' | 'continuing_ed';

export type WorkExperienceLevelOption =
  | 'first_under_2m'
  | 'first_over_2m'
  | 'experienced';

export type EducationClassOption =
  | 'college_degree'
  | 'continuing_skill'
  | 'language_class';

export type RecentEducationOption =
  | EducationClassOption
  | 'over_5_years_ago';

export type LivingHousingV2Option =
  | 'alone_house_apt'
  | 'non_family_house_apt'
  | 'family_house_apt'
  | 'school_dorm'
  | 'military_barracks';

export type Part5ConcernId =
  | 'environment'
  | 'human_rights'
  | 'global_workplace'
  | 'society_culture'
  | 'communication';

export interface Part1WorkAnswer {
  field: WorkFieldOption;
  teacherLevel?: TeacherLevelOption;
  currentlyWorking?: boolean;
  workExperience?: WorkExperienceLevelOption;
  isManager?: boolean;
}

export interface Part2EducationAnswer {
  isStudent: boolean;
  currentClassType?: EducationClassOption;
  recentEducationLevel?: RecentEducationOption;
}

export interface Part4SelectionsAnswer {
  activities: string[];
  hobbies: string[];
  sports: string[];
  travel: string[];
}

// Legacy v1 option types preserved for older saved IndexedDB exams/recovery
export type WorkStatusOption =
  | 'office_worker'
  | 'business_owner'
  | 'freelancer'
  | 'no_work';

export type LivingSituationOption =
  | 'alone'
  | 'with_family'
  | 'with_roommates'
  | 'dormitory';

export interface SurveyProfile {
  surveyVersion?: 1 | 2;
  // V2 exact 5-part reference survey
  part1Work?: Part1WorkAnswer;
  part2Education?: Part2EducationAnswer;
  part3Living?: LivingHousingV2Option;
  part4Selections?: Part4SelectionsAnswer;
  part5Topics?: Part5ConcernId[];
  // Legacy v1 fields (kept optional for backward compatibility with existing IDB/history)
  workStatus?: WorkStatusOption;
  isStudent?: boolean;
  livingSituation?: LivingSituationOption;
  hobbies?: string[];
  difficulty: DifficultyLevel; // 1 to 6
  timerSeconds?: 60 | 90 | 'slot_60_90_120';
  recentQuestionIds?: string[];
}

export type SlotRoleHint =
  | 'COMBO_1'
  | 'COMBO_2'
  | 'COMBO_3'
  | 'EXTRA_Q14'
  | 'EXTRA_Q15'
  | 'RP_INFO'
  | 'RP_SOLUTION'
  | 'RP_EXP';

export interface QuestionRecord {
  id: string; // e.g. q_sheet1_row12 or q_Lab_Practice_Bank_r...
  sheet: string;
  row: number; // 1-based original row in Excel (or supplementary index)
  type: string; // e.g. 'Combo', 'Role Play'
  topic: string;
  questionTypes: string; // Original text in "Question types" column
  question: string; // Original text preserved EXACTLY including punctuation & notes
  timingRaw: string; // Raw duration note extracted if any, e.g. "1m30s", "1 phút"
  parsedDurationSeconds: number; // 60, 90, 120 (defaults to 90s if omitted)
  hasExplicitTiming: boolean;
  temporalFocus: TemporalFocus;
  isComparisonCandidate: boolean;
  isPastExperienceCandidate: boolean;
  rpRole: 'info_request' | 'giving_solution' | 'experience' | 'none';
  scenarioTag?: string; // Derived scenario context for RP coherence
  slotRole?: SlotRoleHint;
  concernTag?: Part5ConcernId;
  difficultyMin: DifficultyLevel;
  difficultyMax: DifficultyLevel;
  sourceTag: QuestionSourceTag;
  fileHash: string;
  fileName: string;
}

export interface ComboTopicSummary {
  topic: string;
  count: number;
  hasComparison: boolean;
  hasPastExperience: boolean;
  questions: QuestionRecord[];
}

export interface QuestionBankData {
  fileName: string;
  fileHash: string;
  uploadedAt: string;
  totalQuestions: number;
  sheetNames: string[];
  comboTopics: ComboTopicSummary[];
  rolePlayQuestions: QuestionRecord[];
  allQuestions: QuestionRecord[];
}

export type ExamMode = 'RANDOM' | 'TOPIC_SELECTION' | 'SURVEY';

export interface ExamItem {
  qNumber: number; // 1 to 15
  role:
    | 'Q1_INTRO'
    | 'MAIN_A'
    | 'MAIN_B'
    | 'MAIN_C'
    | 'RP_INFO'
    | 'RP_SOLUTION'
    | 'RP_EXP'
    | 'EXTRA_COMPARISON'
    | 'EXTRA_PAST'
    | 'EXTERNAL_COMBO';
  roleLabel: string;
  topic: string;
  question: QuestionRecord;
  bankDurationSeconds: number;
  temporalFocus: TemporalFocus;
  practiceCapSeconds: number; // 60, 90, or 120 depending on slot / legacy session preference
  auditNote: string;
}

export interface ExamPlan {
  id: string;
  mode: ExamMode;
  difficulty: DifficultyLevel;
  selectedTopics: string[];
  surveyProfile?: SurveyProfile;
  mainTopicA: string;
  mainTopicB: string;
  mainTopicC: string;
  extraTopic1: string; // Outside survey
  extraTopic2: string; // Outside survey
  rpTopic: string;
  rpRationale: string;
  bankHash: string;
  bankFileName: string;
  createdAt: string;
  items: ExamItem[]; // Exactly 15 items
}

export type TranscriptionStatus =
  | 'idle'
  | 'recorded_local'
  | 'no_audio'
  | 'silent_local'
  | 'pending'
  | 'processing'
  | 'ready'
  | 'silent'
  | 'unclear'
  | 'error';

export interface TranscriptionRecord {
  status: TranscriptionStatus;
  text: string;
  model?: string;
  error?: string;
  isManualEdited?: boolean;
  updatedAt?: string;
}

export interface AnswerRecord {
  qNumber: number;
  questionId?: string;
  recordingId: string;
  audioBlob?: Blob; // client-only in-memory or retrieved from IDB
  audioContentHash: string;
  audioMimeType: string;
  durationMs: number;
  byteSize?: number;
  isLikelySilent?: boolean;
  recordedAt: string;
  waveformPeaks?: number[]; // Real audio waveform peak points (0 to 1)
  transcription: TranscriptionRecord;
}

// ---------------------------------------------------------------------------
// V2 GRADING SCALE (STRICT 1–6) & DIRECT AUDIO EVALUATION
// ---------------------------------------------------------------------------

export const SCALE_VERSION_V2 = 'v2_1_6' as const;
export type IntegerScore1To6 = 1 | 2 | 3 | 4 | 5 | 6;

export type QuestionEvaluationStatus =
  | 'graded'
  | 'no_audio'
  | 'silent'
  | 'unclear'
  | 'error'
  | 'quota_blocked';

export interface GrammarCorrectionItem {
  original: string;
  corrected: string;
  explanationVi: string;
}

export interface QuestionAudioEvaluation {
  qNumber: number;
  questionId: string;
  topic: string;
  questionType: string;
  questionText: string;
  audioHash?: string;
  status: QuestionEvaluationStatus;
  statusReason?: string;
  transcript: string; // Verbatim transcript preserving learner mistakes
  score: IntegerScore1To6 | null; // Strict integer 1..6 or null if insufficient data
  dimensions: {
    content: IntegerScore1To6 | null;
    grammar: IntegerScore1To6 | null;
    vocabulary: IntegerScore1To6 | null;
    fluency: IntegerScore1To6 | null;
    pronunciation: IntegerScore1To6 | null;
  };
  confidenceNote: string; // Explicit note on confidence limits (e.g. pronunciation/fluency)
  criteriaFeedback: {
    content: string;
    grammar: string;
    vocabulary: string;
    fluency: string;
    pronunciation: string;
  };
  grammarCorrections: GrammarCorrectionItem[];
  suggestedAnswer: string;
  practicalImprovement: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  modelUsed?: string;
  evaluatedAt?: string;
  fromCache?: boolean;
}

export interface GradingReportV2 {
  scaleVersion: typeof SCALE_VERSION_V2;
  scaleMin: 1;
  scaleMax: 6;
  totalQuestions: 15;
  gradedCount: number; // Count of questions with non-null score
  ungradedCount: number; // 15 - gradedCount
  averageScore: number | null; // Arithmetic mean of graded questions only (1.0 - 6.0), or null if 0 graded
  estimatedLevel:
    | 'Chưa đủ dữ liệu'
    | 'Novice'
    | 'Intermediate Low'
    | 'Intermediate Mid'
    | 'Intermediate High'
    | 'Advanced Low'
    | 'Advanced Mid+';
  disclaimer: string;
  dimensionAverages: {
    content: number | null;
    grammar: number | null;
    vocabulary: number | null;
    fluency: number | null;
    pronunciation: number | null;
  };
  summaryFeedbackVi: string;
  mainWeaknessVi: string;
  nextPracticeVi: string;
  improvementSuggestionsVi?: string[]; // Tailored suggestions derived strictly from this graded exam
  questionResults: QuestionAudioEvaluation[]; // Exactly 15 unique questionIds Q1-Q15
  metadata: {
    examId: string;
    bankHash: string;
    rubricVersion: string;
    evaluatedAt: string;
    modelUsed: string;
    consentAccepted: boolean;
    storageMode: string;
    difficultySelected?: DifficultyLevel;
  };
}

// ---------------------------------------------------------------------------
// LEGACY V1 GRADING REPORT (0–5 SCALE) — PRESERVED FOR OLD HISTORY ONLY
// ---------------------------------------------------------------------------

export interface DimensionScore {
  score: number; // 0.0 - 5.0
  justification: string;
}

export interface DiagnosticQuestionFeedback {
  qNumber: number;
  topic: string;
  questionType: string;
  taskAssessment: string;
  strengths: string[];
  weaknesses: string[];
  evidenceQuotes: Array<{
    quote: string;
    explanation: string;
    isEffective: boolean;
  }>;
  practicalImprovement: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface RecurringLanguageIssue {
  learnerExpression: string;
  problem: string;
  suggestedImprovement: string;
  explanation: string;
  affectedQuestionNumbers: number[];
}

export interface ResponseDevelopmentItem {
  type: string;
  strongestOrWeakest: 'strongest' | 'weakest' | 'moderate';
  currentPerformance: string;
  whatIsMissing: string;
  strongerPerformanceShows: string;
  nextPractice: string;
}

export interface PriorityImprovement {
  priority: number;
  action: string;
  rationale: string;
}

export interface LegacyGradingReportV1 {
  scaleVersion?: 'v1_0_5';
  overall: number; // 0.0 - 5.0
  estimatedLevel: 'Novice' | 'Intermediate Low' | 'Intermediate Mid' | 'Intermediate High' | 'Advanced Low';
  disclaimer: string;
  mainWeakness: string;
  nextPractice: string;
  scorecard: {
    content: DimensionScore;
    structure: DimensionScore;
    grammarVocabulary: DimensionScore;
    fluencyNaturalness: DimensionScore;
    responseDevelopment: DimensionScore;
    recovery: {
      score: number | null;
      justification: string;
    };
  };
  keyFeedback: string[];
  diagnosticQuestions: DiagnosticQuestionFeedback[];
  recurringLanguageIssues: RecurringLanguageIssue[];
  responseDevelopment: ResponseDevelopmentItem[];
  priorityImprovementPlan: PriorityImprovement[];
  metadata: {
    bankHash: string;
    rubricVersion: string;
    transcriptHash: string;
    gradedAt: string;
    modelUsed: string;
  };
}

export type AnyGradingReport = GradingReportV2 | LegacyGradingReportV1;

export function isV2Report(report: AnyGradingReport | null | undefined): report is GradingReportV2 {
  return Boolean(report && (report as GradingReportV2).scaleVersion === SCALE_VERSION_V2);
}

export function isLegacyV1Report(report: AnyGradingReport | null | undefined): report is LegacyGradingReportV1 {
  return Boolean(report && !isV2Report(report));
}

export interface ExamSession {
  sessionId: string;
  plan: ExamPlan;
  surveyProfile?: SurveyProfile;
  userSelfAssessment?: string;
  practiceCapPreference: 'slot_60_90_120' | 'bank_original' | '60s' | '90s' | '120s';
  currentQIndex: number; // 0 to 14
  answers: Record<number, AnswerRecord>;
  partialEvaluations?: Record<number, QuestionAudioEvaluation>;
  gradingReport?: AnyGradingReport;
  status: 'in_progress' | 'completed' | 'graded';
  capabilityHash?: string; // Server-only SHA-256 of legacy capability secret (stripped before sending to client)
  ownerIdHash?: string; // Server-only SHA-256 of anonymous device owner capability (stripped before sending to client)
  ownerUid?: string; // Server-only verified Firebase Google UID (stripped before sending to client)
  recoveredFromLocalExamId?: string;
  consentAcceptedAt?: string;
  storageLocationNote?: string;
  createdAt: string;
  updatedAt: string;
}

export type ActorQuotaMode = 'guest_device' | 'google_user' | 'admin_bearer';

export interface ActorQuotaStatus {
  mode: ActorQuotaMode;
  uid?: string;
  email?: string;
  displayName?: string;
  examsCreatedUsed: number;
  maxExamsCreated: number;
  examsCreatedRemaining: number;
  examsGradedUsed: number;
  maxExamsGraded: number;
  examsGradedRemaining: number;
  canCreateExam: boolean;
  canGradeExam: boolean;
  requiresLoginForCreate: boolean;
  requiresLoginForGrade: boolean;
  unlimited?: boolean;
}

export type AvailabilityCode =
  | 'READY'
  | 'MISSING_API_KEY'
  | 'DURABLE_STORAGE_REQUIRED'
  | 'QUOTA_STATE_CORRUPTED'
  | 'APP_EXAM_QUOTA_EXHAUSTED'
  | 'APP_AUDIO_QUOTA_EXHAUSTED'
  | 'LOGIN_REQUIRED_TRIAL_USED'
  | 'ACCOUNT_EXAM_QUOTA_EXHAUSTED'
  | 'ACCOUNT_GRADING_QUOTA_EXHAUSTED'
  | 'BANK_UNAVAILABLE';

export interface QuotaStatus {
  dateKey: string;
  examsUsedToday: number;
  maxExamsPerDay: number;
  audioUsedToday: number;
  maxAudioPerDay: number;
  activeExamId: string | null;
  isProduction: boolean;
  isPersonalPreview?: boolean;
  deploymentMode?: 'personal_ai_studio_dev_preview' | 'local_dev' | 'public_production';
  aiGradingAllowed: boolean;
  requiresAuthHeader: boolean;
  aiLockReason?: string;
  storageMode: string;
  unlimited?: boolean;
}

export interface SystemReadiness {
  ready: boolean;
  availabilityCode?: AvailabilityCode;
  hasGeminiKey: boolean;
  audioModel: string;
  verifiedByLiveCall?: boolean;
  message: string;
  bankLoaded: boolean;
  quotaStatus: QuotaStatus;
  currentBankSummary?: {
    fileName: string;
    totalQuestions: number;
    comboTopicCount: number;
    hash: string;
  };
}
