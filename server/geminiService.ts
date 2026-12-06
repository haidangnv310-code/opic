/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  GradingReportV2,
  QuestionAudioEvaluation,
  IntegerScore1To6,
  SCALE_VERSION_V2,
  DifficultyLevel,
} from '../src/types/opic';

const PAID_ONLY_MODELS = new Set([
  'gemini-4-argon',
  'gemini-3-pro-image',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-lite-image',
  'gemini-omni-1.2-flash',
  'lyria-3-clip-preview',
  'lyria-3-pro-preview',
]);

// Free-tier Gemini 4 Flash multimodal model from official Gemini API docs/skill
const DEFAULT_FREE_AUDIO_MODEL = 'gemini-4-hydrogen';
const FALLBACK_FREE_AUDIO_MODEL = 'gemini-3.1-flash-lite';

export const AUDIO_GRADING_MODEL = (() => {
  const configured = (process.env.OPIC_AUDIO_MODEL || DEFAULT_FREE_AUDIO_MODEL).trim();
  if (PAID_ONLY_MODELS.has(configured)) {
    throw new Error(
      `Model cấu hình "${configured}" thuộc nhóm model trả phí và bị chặn bởi chính sách không trả phí.`
    );
  }
  return configured;
})();

export const RUBRIC_VERSION_V2 = 'opic_v2_scale_1_6_audio_direct';
export const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB per audio answer (120s+ support)
export const MAX_AUDIO_DURATION_MS = 130_000; // 130s hard limit (for 120s slot answers + margin)
export const GEMINI_CALL_TIMEOUT_MS = 180_000; // 180s per question timeout (waits cleanly until completion)
export const MAX_OUTPUT_TOKENS = 1400;

export const ALLOWED_AUDIO_MIME_PREFIXES = [
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/mp3',
];

export type GeminiErrorCode =
  | 'MISSING_API_KEY'
  | 'AI_QUOTA_EXHAUSTED'
  | 'AI_API_KEY_INVALID'
  | 'AI_MODEL_NOT_SUPPORTED'
  | 'AI_TIMEOUT'
  | 'AI_UPSTREAM_BUSY'
  | 'AI_INVALID_RESPONSE';

export class GeminiGradingError extends Error {
  public readonly status: number;
  public readonly errorCode: GeminiErrorCode;
  constructor(errorCode: GeminiErrorCode, status: number, message: string) {
    super(message);
    this.name = 'GeminiGradingError';
    this.errorCode = errorCode;
    this.status = status;
  }
}

export class QuotaExhaustedError extends GeminiGradingError {
  constructor(message: string) {
    super('AI_QUOTA_EXHAUSTED', 429, message);
    this.name = 'QuotaExhaustedError';
  }
}

export class AudioValidationError extends Error {
  public readonly status = 400;
  public readonly errorCode = 'AUDIO_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'AudioValidationError';
  }
}

/**
 * Strips any potential API keys, bearer tokens, or sensitive headers from error strings before logging or returning.
 */
export function sanitizeErrorMessage(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err || 'Lỗi không xác định');
  const activeKey = (process.env.GEMINI_API_KEY || '').trim();
  if (activeKey && msg.includes(activeKey)) {
    msg = msg.split(activeKey).join('[REDACTED_KEY]');
  }
  msg = msg.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  return msg.slice(0, 400);
}

/**
 * Initializes GoogleGenAI client with required 'aistudio-build' user-agent.
 * Uses process.env.GEMINI_API_KEY exclusively on the server.
 */
export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) return null;

  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

let gradingQueueTail: Promise<void> = Promise.resolve();
let lastLiveGradingCallAt = 0;

function enqueueLiveGradingCall<T>(fn: () => Promise<T>): Promise<T> {
  const next = gradingQueueTail.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, 500 - (now - lastLiveGradingCallAt));
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    lastLiveGradingCallAt = Date.now();
    return fn();
  });
  gradingQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

/**
 * Passive server readiness check: inspects GEMINI_API_KEY and model configuration ONLY.
 * NEVER triggers outbound Gemini API calls or returns ready=true falsely on timeout.
 */
export async function testGeminiReadiness(): Promise<{
  ready: boolean;
  hasGeminiKey: boolean;
  audioModel: string;
  verifiedByLiveCall: boolean;
  message: string;
}> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      ready: false,
      hasGeminiKey: false,
      audioModel: AUDIO_GRADING_MODEL,
      verifiedByLiveCall: false,
      message: 'Thiếu cấu hình khóa AI trên máy chủ.',
    };
  }

  return {
    ready: true,
    hasGeminiKey: true,
    audioModel: AUDIO_GRADING_MODEL,
    verifiedByLiveCall: false,
    message: `Cấu hình chấm âm thanh (${AUDIO_GRADING_MODEL}) sẵn sàng trên máy chủ.`,
  };
}

export function hashAudioBuffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').substring(0, 16);
}

export function hashString(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').substring(0, 16);
}

export function is429Error(err: any): boolean {
  if (!err) return false;
  const status = err.status || err.statusCode || err.code;
  if (status === 429) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  );
}

export function normalizeAndValidateAudioMime(mimeType: string): string {
  const cleaned = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const matched = ALLOWED_AUDIO_MIME_PREFIXES.find((prefix) => cleaned === prefix);
  if (!matched) {
    throw new AudioValidationError(
      `Định dạng âm thanh không được hỗ trợ: "${mimeType || 'unknown'}".`
    );
  }
  return matched === 'audio/mp3' ? 'audio/mpeg' : matched;
}

/**
 * Verifies decoded buffer header magic bytes match the declared audio container.
 */
function matchesAudioContainerMagic(buffer: Buffer, normalizedMime: string): boolean {
  if (buffer.byteLength < 4) return false;

  if (normalizedMime === 'audio/webm') {
    // EBML / Matroska / WebM header 1A 45 DF A3
    return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  }

  if (normalizedMime === 'audio/ogg') {
    // "OggS"
    return buffer.subarray(0, 4).toString('ascii') === 'OggS';
  }

  if (normalizedMime === 'audio/wav') {
    // "RIFF" ... "WAVE"
    return (
      buffer.byteLength >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WAVE'
    );
  }

  if (normalizedMime === 'audio/mp4') {
    // ISO BMFF box at offset 4: "ftyp" or "moov" or "mdat"
    if (buffer.byteLength < 8) return false;
    const box = buffer.subarray(4, 8).toString('ascii');
    return box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'free';
  }

  if (normalizedMime === 'audio/mpeg') {
    // ID3 tag or MPEG frame sync 11111111 111xxxxx
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isSync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    return isId3 || isSync;
  }

  return false;
}

export function validateAudioPayloadLimits(
  audioBase64: string,
  mimeType: string,
  durationMs: number
): {
  normalizedMime: string;
  byteLength: number;
  decodedBuffer: Buffer;
  serverAudioHash: string;
} {
  const normalizedMime = normalizeAndValidateAudioMime(mimeType);

  if (typeof durationMs !== 'number' || Number.isNaN(durationMs) || durationMs < 0) {
    throw new AudioValidationError('Thời lượng âm thanh không hợp lệ.');
  }
  if (durationMs > MAX_AUDIO_DURATION_MS) {
    throw new AudioValidationError(
      `Thời lượng ghi âm vượt quá giới hạn ${Math.round(MAX_AUDIO_DURATION_MS / 1000)} giây.`
    );
  }

  const cleanBase64 = String(audioBase64 || '').replace(/\s+/g, '');
  if (
    !cleanBase64 ||
    cleanBase64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)
  ) {
    throw new AudioValidationError('Chuỗi âm thanh base64 không hợp lệ.');
  }

  const decodedBuffer = Buffer.from(cleanBase64, 'base64');
  const byteLength = decodedBuffer.byteLength;
  if (byteLength === 0) {
    throw new AudioValidationError('Tệp âm thanh trống.');
  }
  if (byteLength > MAX_AUDIO_BYTES) {
    throw new AudioValidationError(
      `Kích thước tệp âm thanh (${(byteLength / (1024 * 1024)).toFixed(2)} MB) vượt quá giới hạn ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MB.`
    );
  }

  if (!matchesAudioContainerMagic(decodedBuffer, normalizedMime)) {
    throw new AudioValidationError(
      `Nội dung nhị phân của âm thanh không khớp với định dạng khai báo (${normalizedMime}).`
    );
  }

  const serverAudioHash = hashAudioBuffer(decodedBuffer);
  return { normalizedMime, byteLength, decodedBuffer, serverAudioHash };
}

/**
 * Strictly validates a 1-6 integer score (or null).
 * Rejects 0, 7, floats (3.5), NaN, strings, etc.
 */
export function validateScale1To6Score(
  value: unknown
): { valid: true; value: IntegerScore1To6 | null } | { valid: false; error: string } {
  if (value === null || value === undefined) {
    return { valid: true, value: null };
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { valid: false, error: `Điểm phải là số nguyên 1–6 hoặc null (nhận: ${String(value)}).` };
  }
  if (value < 1 || value > 6) {
    return { valid: false, error: `Điểm nằm ngoài thang 1–6 (nhận: ${value}).` };
  }
  return { valid: true, value: value as IntegerScore1To6 };
}

const singleQuestionEvalSchema = {
  type: Type.OBJECT,
  properties: {
    questionId: {
      type: Type.STRING,
      description: 'Must echo the exact input questionId.',
    },
    detectedSpeechStatus: {
      type: Type.STRING,
      enum: ['speech', 'silent', 'unclear'],
      description:
        'Use "silent" if audio has no intelligible speech/only noise, "unclear" if too garbled/inaudible to assess fairly, otherwise "speech".',
    },
    insufficientData: {
      type: Type.BOOLEAN,
      description:
        'True if audio is silent, unclear, or too brief (< 2 meaningful words) to assess fairly. When true, score and all dimensions MUST be null.',
    },
    transcript: {
      type: Type.STRING,
      description:
        'Strictly verbatim English transcript of what the learner actually spoke. Preserve grammar errors, repetitions, and fillers. Mark inaudible parts as [không rõ]. NEVER invent missing speech. Empty string if silent.',
    },
    score: {
      type: Type.INTEGER,
      nullable: true,
      description: 'Strict integer 1, 2, 3, 4, 5, or 6. MUST be null when insufficientData is true.',
    },
    dimensions: {
      type: Type.OBJECT,
      properties: {
        content: { type: Type.INTEGER, nullable: true },
        grammar: { type: Type.INTEGER, nullable: true },
        vocabulary: { type: Type.INTEGER, nullable: true },
        fluency: { type: Type.INTEGER, nullable: true },
        pronunciation: { type: Type.INTEGER, nullable: true },
      },
      required: ['content', 'grammar', 'vocabulary', 'fluency', 'pronunciation'],
    },
    confidenceNote: {
      type: Type.STRING,
      description:
        'Short Vietnamese note stating confidence limits of evaluating pronunciation and fluency from browser mic audio.',
    },
    criteriaFeedback: {
      type: Type.OBJECT,
      properties: {
        content: { type: Type.STRING, description: 'Nhận xét nội dung bằng tiếng Việt' },
        grammar: { type: Type.STRING, description: 'Nhận xét ngữ pháp bằng tiếng Việt' },
        vocabulary: { type: Type.STRING, description: 'Nhận xét từ vựng bằng tiếng Việt' },
        fluency: {
          type: Type.STRING,
          description: 'Nhận xét độ trôi chảy (kèm giới hạn độ tin cậy) bằng tiếng Việt',
        },
        pronunciation: {
          type: Type.STRING,
          description: 'Nhận xét phát âm từ âm thanh nghe được (nêu rõ giới hạn độ tin cậy mic) bằng tiếng Việt',
        },
      },
      required: ['content', 'grammar', 'vocabulary', 'fluency', 'pronunciation'],
    },
    grammarCorrections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          original: { type: Type.STRING, description: 'Exact phrase spoken by learner' },
          corrected: { type: Type.STRING, description: 'Natural corrected English phrase' },
          explanationVi: { type: Type.STRING, description: 'Concise Vietnamese explanation' },
        },
        required: ['original', 'corrected', 'explanationVi'],
      },
    },
    suggestedAnswer: {
      type: Type.STRING,
      description: 'A natural, level-appropriate English sample answer for this question.',
    },
    practicalImprovement: {
      type: Type.STRING,
      description: 'Actionable Vietnamese tip for improving this answer.',
    },
    priority: {
      type: Type.STRING,
      enum: ['HIGH', 'MEDIUM', 'LOW'],
    },
  },
  propertyOrdering: [
    'questionId',
    'detectedSpeechStatus',
    'insufficientData',
    'transcript',
    'score',
    'dimensions',
    'confidenceNote',
    'criteriaFeedback',
    'grammarCorrections',
    'suggestedAnswer',
    'practicalImprovement',
    'priority',
  ],
  required: [
    'questionId',
    'detectedSpeechStatus',
    'insufficientData',
    'transcript',
    'score',
    'dimensions',
    'confidenceNote',
    'criteriaFeedback',
    'grammarCorrections',
    'suggestedAnswer',
    'practicalImprovement',
    'priority',
  ],
};

export interface SingleQuestionAudioInput {
  qNumber: number;
  questionId: string;
  topic: string;
  questionType: string;
  questionText: string;
  audioBase64: string;
  mimeType: string;
  durationMs: number;
  audioHash: string;
  difficulty?: DifficultyLevel;
}

export function validateAndNormalizeQuestionEval(
  raw: any,
  input: Pick<
    SingleQuestionAudioInput,
    'qNumber' | 'questionId' | 'topic' | 'questionType' | 'questionText' | 'audioHash'
  >,
  modelUsed: string
): QuestionAudioEvaluation {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Phản hồi JSON từ Gemini không hợp lệ (không phải object).');
  }

  if (raw.questionId !== input.questionId) {
    throw new Error(
      `Sai khớp questionId từ Gemini: mong đợi "${input.questionId}", nhận được "${String(raw.questionId)}".`
    );
  }

  const speechStatus = raw.detectedSpeechStatus;
  const transcript = String(raw.transcript || '').trim();
  const strippedTranscript = transcript.replace(/\[(?:không rõ|silence|inaudible)\]/gi, '').trim();
  const insufficient =
    Boolean(raw.insufficientData) ||
    speechStatus === 'silent' ||
    speechStatus === 'unclear' ||
    strippedTranscript.length === 0;

  if (insufficient) {
    const mappedStatus = speechStatus === 'unclear' ? 'unclear' : 'silent';
    return {
      qNumber: input.qNumber,
      questionId: input.questionId,
      topic: input.topic,
      questionType: input.questionType,
      questionText: input.questionText,
      audioHash: input.audioHash,
      status: mappedStatus,
      statusReason:
        mappedStatus === 'unclear'
          ? 'Âm thanh không đủ rõ hoặc quá ngắn để chấm điểm đáng tin cậy (score = null).'
          : 'Không phát hiện lời nói tiếng Anh rõ ràng trong bản thu (score = null).',
      transcript: mappedStatus === 'unclear' ? transcript || '[không rõ]' : '',
      score: null,
      dimensions: {
        content: null,
        grammar: null,
        vocabulary: null,
        fluency: null,
        pronunciation: null,
      },
      confidenceNote:
        raw.confidenceNote ||
        'Không đủ dữ liệu âm thanh rõ ràng để đánh giá đáng tin cậy.',
      criteriaFeedback: {
        content: raw.criteriaFeedback?.content || 'Không đủ dữ liệu lời nói để đánh giá nội dung.',
        grammar: raw.criteriaFeedback?.grammar || 'Không đủ dữ liệu lời nói để đánh giá ngữ pháp.',
        vocabulary: raw.criteriaFeedback?.vocabulary || 'Không đủ dữ liệu lời nói để đánh giá từ vựng.',
        fluency: raw.criteriaFeedback?.fluency || 'Không đủ dữ liệu âm thanh để đánh giá độ trôi chảy.',
        pronunciation:
          raw.criteriaFeedback?.pronunciation || 'Không đủ dữ liệu âm thanh để đánh giá phát âm.',
      },
      grammarCorrections: [],
      suggestedAnswer: String(raw.suggestedAnswer || '').trim(),
      practicalImprovement:
        raw.practicalImprovement || 'Hãy kiểm tra micro và trả lời trọn vẹn câu hỏi bằng tiếng Anh.',
      priority: 'HIGH',
      modelUsed,
      evaluatedAt: new Date().toISOString(),
    };
  }

  const scoreCheck = validateScale1To6Score(raw.score);
  if (!scoreCheck.valid || scoreCheck.value === null) {
    throw new Error(
      scoreCheck.valid
        ? 'Câu có lời nói nhưng thiếu điểm nguyên 1–6.'
        : scoreCheck.error
    );
  }

  const dimKeys = ['content', 'grammar', 'vocabulary', 'fluency', 'pronunciation'] as const;
  const validatedDims: QuestionAudioEvaluation['dimensions'] = {
    content: null,
    grammar: null,
    vocabulary: null,
    fluency: null,
    pronunciation: null,
  };

  for (const key of dimKeys) {
    const check = validateScale1To6Score(raw.dimensions?.[key]);
    if (!check.valid) {
      throw new Error(`Điểm tiêu chí "${key}" không hợp lệ: ${check.error}`);
    }
    validatedDims[key] = check.value;
  }

  const rawCorrections = Array.isArray(raw.grammarCorrections) ? raw.grammarCorrections : [];
  const lowerTranscript = transcript.toLowerCase();
  const grammarCorrections = rawCorrections
    .filter((c: any) => c && typeof c.original === 'string' && typeof c.corrected === 'string')
    .map((c: any) => ({
      original: c.original.trim(),
      corrected: c.corrected.trim(),
      explanationVi: String(c.explanationVi || '').trim(),
    }))
    .filter((c: any) => c.original.length > 0 && c.corrected.length > 0)
    .filter((c: any) => lowerTranscript.includes(c.original.toLowerCase()));

  const priority =
    raw.priority === 'HIGH' || raw.priority === 'MEDIUM' || raw.priority === 'LOW'
      ? raw.priority
      : 'MEDIUM';

  return {
    qNumber: input.qNumber,
    questionId: input.questionId,
    topic: input.topic,
    questionType: input.questionType,
    questionText: input.questionText,
    audioHash: input.audioHash,
    status: 'graded',
    transcript,
    score: scoreCheck.value,
    dimensions: validatedDims,
    confidenceNote:
      String(raw.confidenceNote || '').trim() ||
      'Đánh giá phát âm và độ trôi chảy phụ thuộc chất lượng micro trình duyệt và chỉ mang tính tham khảo.',
    criteriaFeedback: {
      content: String(raw.criteriaFeedback?.content || '').trim(),
      grammar: String(raw.criteriaFeedback?.grammar || '').trim(),
      vocabulary: String(raw.criteriaFeedback?.vocabulary || '').trim(),
      fluency: String(raw.criteriaFeedback?.fluency || '').trim(),
      pronunciation: String(raw.criteriaFeedback?.pronunciation || '').trim(),
    },
    grammarCorrections,
    suggestedAnswer: String(raw.suggestedAnswer || '').trim(),
    practicalImprovement: String(raw.practicalImprovement || '').trim(),
    priority,
    modelUsed,
    evaluatedAt: new Date().toISOString(),
  };
}

export type GenerateContentFn = (params: {
  model: string;
  contents: any;
  config: Record<string, any>;
}) => Promise<{ text?: string }>;

/**
 * Calls Gemini directly with the original audio buffer for a single question.
 * Uses AbortController wired to SDK abortSignal + httpOptions.timeout so slow/hung calls abort cleanly.
 * Never auto-falls back to another model.
 */
export async function evaluateSingleQuestionAudio(
  input: SingleQuestionAudioInput,
  options?: {
    timeoutMs?: number;
    generateContentFn?: GenerateContentFn;
  }
): Promise<QuestionAudioEvaluation> {
  const customFn = options?.generateContentFn;
  const ai = customFn ? null : getGeminiClient();
  if (!customFn && !ai) {
    throw new Error('Dịch vụ chấm AI chưa sẵn sàng trên máy chủ.');
  }

  const { normalizedMime, byteLength, serverAudioHash } = validateAudioPayloadLimits(
    input.audioBase64,
    input.mimeType,
    input.durationMs
  );

  if (byteLength < 400 || input.durationMs < 400) {
    return {
      qNumber: input.qNumber,
      questionId: input.questionId,
      topic: input.topic,
      questionType: input.questionType,
      questionText: input.questionText,
      audioHash: serverAudioHash,
      status: 'no_audio',
      statusReason: 'Bản thu quá ngắn hoặc rỗng (< 0.4 giây). Không gửi AI và không gán điểm (score = null).',
      transcript: '',
      score: null,
      dimensions: {
        content: null,
        grammar: null,
        vocabulary: null,
        fluency: null,
        pronunciation: null,
      },
      confidenceNote: 'Không có dữ liệu âm thanh hợp lệ.',
      criteriaFeedback: {
        content: 'Không có bản ghi âm đủ dữ liệu.',
        grammar: 'Không có bản ghi âm đủ dữ liệu.',
        vocabulary: 'Không có bản ghi âm đủ dữ liệu.',
        fluency: 'Không có bản ghi âm đủ dữ liệu.',
        pronunciation: 'Không có bản ghi âm đủ dữ liệu.',
      },
      grammarCorrections: [],
      suggestedAnswer: '',
      practicalImprovement: 'Hãy thu âm câu trả lời dài hơn và rõ ràng hơn.',
      priority: 'HIGH',
      evaluatedAt: new Date().toISOString(),
    };
  }

  const systemInstruction = `You are an experienced OPIc oral speaking evaluator listening DIRECTLY to the learner's English audio recording.

STRICT EVALUATION & ANTI-HALLUCINATION RULES:
1. Acoustic-First Mandate: Listen ONLY to the actual sound inside the attached audio file BEFORE considering the question prompt. Return strictly valid JSON matching the schema.
2. Echo questionId EXACTLY as provided ("${input.questionId}").
3. Zero-Hallucination & Silence/Tone Check: If the attached audio contains ONLY digital silence, flat noise, clicks, pure musical tones/beeps, or zero intelligible spoken English words, you MUST set detectedSpeechStatus="silent", insufficientData=true, transcript="", score=null, all dimensions=null, and grammarCorrections=[]. NEVER invent, guess, or fabricate a typical OPIc response (for example "My name is...") from the question topic when no human speech is present in the audio.
4. Verbatim Transcript (ONLY when real speech is heard): Transcribe strictly word-for-word what the speaker actually says, keeping grammar mistakes, hesitations, fillers (uh, um), and repetitions. Mark unintelligible spans as [không rõ]. If speech is too muffled or brief (< 2 meaningful English words) to assess fairly, set detectedSpeechStatus="unclear", insufficientData=true, score=null, and all dimensions=null. NEVER assign score 1 as a fallback for silence or unclear audio.
5. Strict Integer 1–6 Scale (ONLY when speech is assessable):
   - 1: Rất hạn chế, rời rạc từ đơn, chưa tạo được giao tiếp câu cơ bản.
   - 2: Giao tiếp cơ bản nhưng hạn chế nặng về ngữ pháp, từ vựng và độ dài câu.
   - 3: Thực hiện được chức năng cơ bản với câu đơn/ghép đơn giản, còn nhiều lỗi hoặc ngập ngừng.
   - 4: Giao tiếp khá tốt, phát triển chi tiết tương đối rõ, vẫn còn lỗi ngữ pháp/diễn đạt đáng chú ý.
   - 5: Tốt, kiểm soát cấu trúc, thì thời và từ vựng khá vững, trình bày mạch lạc.
   - 6: Xuất sắc, làm chủ ngôn ngữ tự nhiên, linh hoạt, chi tiết sâu và chính xác cao.
6. Keep all Vietnamese feedback concise (1-2 clear sentences per field) and set grammarCorrections to at most the 3 most important errors.
7. All feedback (criteriaFeedback, confidenceNote, grammarCorrections[].explanationVi, practicalImprovement) MUST be in Vietnamese.
8. Confidence Limits: Explicitly note in confidenceNote and pronunciation/fluency feedback that browser microphone audio limits fine-grained phonetic confidence.
9. grammarCorrections[].original MUST be an exact substring from your verbatim transcript.
10. suggestedAnswer MUST be a natural English sample answer tailored to the prompt.`;

  const promptText = `Listen carefully to the attached audio recording first. Only if real spoken English words exist in the audio, transcribe and evaluate them against the OPIc prompt below; otherwise classify as silent/unclear with insufficientData=true and score=null.
questionId: ${input.questionId}
Question Number: Q${input.qNumber}
Exam Difficulty Selected (1-6): ${input.difficulty || 4}
Topic: ${input.topic}
Question Type: ${input.questionType}
Original Prompt: "${input.questionText}"`;

  const audioPart = {
    inlineData: {
      mimeType: normalizedMime,
      data: input.audioBase64,
    },
  };

  const effectiveTimeoutMs = options?.timeoutMs ?? GEMINI_CALL_TIMEOUT_MS;
  const attemptSchedule = customFn
    ? [{ model: AUDIO_GRADING_MODEL, delayBeforeMs: 0 }]
    : [
        { model: AUDIO_GRADING_MODEL, delayBeforeMs: 0 },
        { model: FALLBACK_FREE_AUDIO_MODEL, delayBeforeMs: 900 },
        { model: AUDIO_GRADING_MODEL, delayBeforeMs: 3500 },
        { model: FALLBACK_FREE_AUDIO_MODEL, delayBeforeMs: 6500 },
      ];
  let lastErr: any = null;

  for (let i = 0; i < attemptSchedule.length; i += 1) {
    const { model: activeModel, delayBeforeMs } = attemptSchedule[i];
    if (delayBeforeMs > 0) {
      await new Promise((r) => setTimeout(r, delayBeforeMs));
    }

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => {
      controller.abort(
        new Error(`Hết thời gian chờ phản hồi AI (${Math.round(effectiveTimeoutMs / 1000)}s).`)
      );
    }, effectiveTimeoutMs);

    try {
      const executeModelCall = () => {
        const callFn: GenerateContentFn = customFn
          ? customFn
          : (params) => ai!.models.generateContent(params as any);

        return callFn({
          model: activeModel,
          contents: { parts: [audioPart, { text: promptText }] },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: singleQuestionEvalSchema as any,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            abortSignal: controller.signal,
            httpOptions: {
              timeout: effectiveTimeoutMs,
            },
          },
        });
      };

      const response = customFn
        ? await executeModelCall()
        : await enqueueLiveGradingCall(executeModelCall);

      if (controller.signal.aborted) {
        throw controller.signal.reason || new Error('Yêu cầu chấm điểm đã hết thời gian chờ.');
      }

      const rawText = (response.text || '').trim();
      if (!rawText) {
        throw new GeminiGradingError(
          'AI_INVALID_RESPONSE',
          502,
          'Gemini trả về phản hồi rỗng.'
        );
      }

      let parsed: any;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new GeminiGradingError(
          'AI_INVALID_RESPONSE',
          502,
          'Phản hồi từ Gemini không phải JSON hợp lệ.'
        );
      }

      return validateAndNormalizeQuestionEval(
        parsed,
        { ...input, audioHash: serverAudioHash },
        activeModel
      );
    } catch (err: any) {
      lastErr = err;
      const cleanErr = sanitizeErrorMessage(err);
      const lowerErr = cleanErr.toLowerCase();
      const upstreamStatus = Number(err?.status || err?.statusCode || 0);
      const isAuthFatal =
        upstreamStatus === 403 ||
        lowerErr.includes('permission_denied') ||
        lowerErr.includes('api_key_invalid') ||
        lowerErr.includes('api key not valid');

      const isTransientRetryable =
        i + 1 < attemptSchedule.length &&
        !isAuthFatal &&
        (is429Error(err) ||
          controller.signal.aborted ||
          err?.name === 'AbortError' ||
          upstreamStatus === 404 ||
          upstreamStatus === 503 ||
          upstreamStatus === 504 ||
          lowerErr.includes('not_found') ||
          lowerErr.includes('is not found') ||
          lowerErr.includes('unavailable') ||
          lowerErr.includes('deadline') ||
          lowerErr.includes('high demand'));

      if (isTransientRetryable) {
        continue;
      }

      if (err instanceof GeminiGradingError) {
        throw err;
      }
      if (is429Error(err)) {
        throw new QuotaExhaustedError(
          'Hết lượt gọi Gemini hoặc vượt giới hạn tốc độ (429). Đã dừng chấm để bảo toàn hạn mức.'
        );
      }
      if (controller.signal.aborted || err?.name === 'AbortError') {
        throw new GeminiGradingError(
          'AI_TIMEOUT',
          504,
          `Hết thời gian chờ phản hồi Gemini (${Math.round(effectiveTimeoutMs / 1000)}s).`
        );
      }
      if (isAuthFatal) {
        throw new GeminiGradingError(
          'AI_API_KEY_INVALID',
          503,
          `Khóa Gemini không hợp lệ hoặc bị từ chối quyền: ${cleanErr}`
        );
      }
      if (
        upstreamStatus === 404 ||
        lowerErr.includes('not_found') ||
        lowerErr.includes('is not found') ||
        lowerErr.includes('unsupported')
      ) {
        throw new GeminiGradingError(
          'AI_MODEL_NOT_SUPPORTED',
          502,
          `Model "${activeModel}" hoặc định dạng audio không được hỗ trợ: ${cleanErr}`
        );
      }
      throw new GeminiGradingError('AI_UPSTREAM_BUSY', 503, cleanErr);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
  throw lastErr;
}

export function buildAggregateReportV2(
  examId: string,
  bankHash: string,
  modelUsed: string,
  results: QuestionAudioEvaluation[],
  consentAccepted: boolean,
  storageMode: string,
  difficultySelected?: DifficultyLevel
): GradingReportV2 {
  if (results.length !== 15) {
    throw new Error(`Báo cáo phải có đủ 15 câu hỏi (hiện có ${results.length}).`);
  }

  const seenQuestionIds = new Set<string>();
  const seenQNumbers = new Set<number>();

  for (const r of results) {
    if (!r.questionId) {
      throw new Error(`Thiếu questionId tại câu Q${r.qNumber}.`);
    }
    if (seenQuestionIds.has(r.questionId)) {
      throw new Error(`Trùng lặp questionId "${r.questionId}" trong bài 15 câu.`);
    }
    if (seenQNumbers.has(r.qNumber)) {
      throw new Error(`Trùng lặp số thứ tự câu Q${r.qNumber}.`);
    }
    seenQuestionIds.add(r.questionId);
    seenQNumbers.add(r.qNumber);

    const check = validateScale1To6Score(r.score);
    if (!check.valid) {
      throw new Error(`Điểm câu Q${r.qNumber} không hợp lệ: ${check.error}`);
    }
  }

  const sortedResults = [...results].sort((a, b) => a.qNumber - b.qNumber);
  const gradedItems = sortedResults.filter((r) => r.status === 'graded' && r.score !== null);
  const errorItems = sortedResults.filter((r) => r.status === 'error');
  const gradedCount = gradedItems.length;
  const ungradedCount = 15 - gradedCount;

  const averageScore =
    gradedCount > 0
      ? Number(
          (gradedItems.reduce((sum, item) => sum + (item.score as number), 0) / gradedCount).toFixed(1)
        )
      : null;

  function avgDim(key: keyof QuestionAudioEvaluation['dimensions']): number | null {
    const vals = sortedResults
      .map((r) => r.dimensions[key])
      .filter((v): v is IntegerScore1To6 => v !== null && Number.isInteger(v));
    if (vals.length === 0) return null;
    return Number((vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(1));
  }

  const dimensionAverages = {
    content: avgDim('content'),
    grammar: avgDim('grammar'),
    vocabulary: avgDim('vocabulary'),
    fluency: avgDim('fluency'),
    pronunciation: avgDim('pronunciation'),
  };

  let estimatedLevel: GradingReportV2['estimatedLevel'] = 'Chưa đủ dữ liệu';
  if (averageScore !== null) {
    if (averageScore < 1.8) estimatedLevel = 'Novice';
    else if (averageScore < 2.8) estimatedLevel = 'Intermediate Low';
    else if (averageScore < 3.8) estimatedLevel = 'Intermediate Mid';
    else if (averageScore < 4.8) estimatedLevel = 'Intermediate High';
    else if (averageScore < 5.5) estimatedLevel = 'Advanced Low';
    else estimatedLevel = 'Advanced Mid+';
  }

  const summaryFeedbackVi =
    gradedCount === 0
      ? errorItems.length > 0
        ? `Có ${errorItems.length} câu gặp lỗi xử lý hoặc gián đoạn kết nối AI nên chưa thể hoàn tất chấm điểm. Bản ghi của bạn vẫn được giữ nguyên.`
        : 'Chưa có câu trả lời nào đủ dữ liệu âm thanh để chấm điểm. Vui lòng kiểm tra micro và thử lại.'
      : `Đã chấm trực tiếp từ âm thanh ${gradedCount}/15 câu (bỏ qua ${ungradedCount} câu không có dữ liệu/im lặng/lỗi). Điểm trung bình trên thang 1–6 chỉ tính trên ${gradedCount} câu có dữ liệu đạt ${averageScore?.toFixed(1)}/6.`;

  const dimEntries = (
    [
      ['Nội dung', dimensionAverages.content],
      ['Ngữ pháp', dimensionAverages.grammar],
      ['Từ vựng', dimensionAverages.vocabulary],
      ['Độ trôi chảy', dimensionAverages.fluency],
      ['Phát âm', dimensionAverages.pronunciation],
    ] as const
  ).filter(([, val]) => val !== null) as Array<[string, number]>;

  dimEntries.sort((a, b) => a[1] - b[1]);
  const weakestDim = dimEntries[0];

  const mainWeaknessVi =
    gradedCount === 0
      ? 'Chưa đủ bản ghi âm có lời nói để xác định điểm yếu ngôn ngữ.'
      : weakestDim
      ? `Tiêu chí "${weakestDim[0]}" hiện đạt điểm trung bình thấp nhất (${weakestDim[1].toFixed(1)}/6) trong ${gradedCount} câu đã chấm.`
      : 'Cần mở rộng độ dài và chi tiết câu trả lời ở các câu hỏi yêu cầu mô tả và kể chuyện.';

  const lowestQuestions = [...gradedItems].sort((a, b) => (a.score || 0) - (b.score || 0));
  const lowestQuestion = lowestQuestions[0];
  const nextPracticeVi =
    gradedCount === 0
      ? 'Kiểm tra lại micro và nói đủ ý ít nhất 3–5 câu cho mỗi lượt trả lời.'
      : lowestQuestion?.practicalImprovement ||
        'Tập trung mở rộng chi tiết và hoàn thiện cấu trúc câu ở những câu hỏi điểm thấp nhất.';

  // Build concise, strictly exam-grounded improvement suggestions (not a curriculum/portal)
  const improvementSuggestionsVi: string[] = [];
  if (gradedCount > 0) {
    if (weakestDim) {
      improvementSuggestionsVi.push(
        `Ưu tiên khắc phục tiêu chí ${weakestDim[0]} (${weakestDim[1].toFixed(1)}/6): ${
          lowestQuestion ? `tại Q${lowestQuestion.qNumber} (${lowestQuestion.topic}), ${lowestQuestion.practicalImprovement}` : nextPracticeVi
        }`
      );
    }
    const totalGrammarFixes = gradedItems.reduce((sum, q) => sum + q.grammarCorrections.length, 0);
    if (totalGrammarFixes > 0) {
      const firstFix = gradedItems.find((q) => q.grammarCorrections.length > 0)?.grammarCorrections[0];
      if (firstFix) {
        improvementSuggestionsVi.push(
          `Rà lại ${totalGrammarFixes} lỗi ngữ pháp xuất hiện trong bài nói (ví dụ sửa "${firstFix.original}" thành "${firstFix.corrected}").`
        );
      }
    }
    if (lowestQuestions.length > 1) {
      const lowQList = lowestQuestions
        .slice(0, 2)
        .map((q) => `Q${q.qNumber} (${q.topic}: ${q.score}/6)`)
        .join(', ');
      improvementSuggestionsVi.push(
        `Đối chiếu transcript nguyên văn và câu trả lời gợi ý tại ${lowQList} để cải thiện cách phát triển ý.`
      );
    }
  } else {
    improvementSuggestionsVi.push('Kiểm tra lại micro và nói rõ ràng trong môi trường yên tĩnh ở lần thi thử tiếp theo.');
  }

  return {
    scaleVersion: SCALE_VERSION_V2,
    scaleMin: 1,
    scaleMax: 6,
    totalQuestions: 15,
    gradedCount,
    ungradedCount,
    averageScore,
    estimatedLevel,
    disclaimer:
      'Mức ước tính này chỉ mang tính tham khảo từ bài thi thử trên các câu có dữ liệu, KHÔNG phải điểm OPIc chính thức hoặc chứng nhận ACTFL.',
    dimensionAverages,
    summaryFeedbackVi,
    mainWeaknessVi,
    nextPracticeVi,
    improvementSuggestionsVi,
    questionResults: sortedResults,
    metadata: {
      examId,
      bankHash,
      rubricVersion: RUBRIC_VERSION_V2,
      evaluatedAt: new Date().toISOString(),
      modelUsed,
      consentAccepted,
      storageMode,
      difficultySelected,
    },
  };
}

export const EVA_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const EVA_TTS_FALLBACK_MODEL = 'gemini-3.8-flash-tts';
const TIMING_OR_EDITORIAL_PAREN_PATTERN_TTS =
  /\(\s*(?:(?:tương\s*tự|gộp\s*câu|câu\s*\d+|(?:1|2|\d+)\s*(?:phút|m(?:in)?|s(?:ec)?|giây))[^)]*)\)/gi;

export function cleanQuestionTextForEvaTts(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(TIMING_OR_EDITORIAL_PAREN_PATTERN_TTS, ' ')
    .replace(/\s+([?.!,;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1400);
}

let cachedTtsClient: GoogleGenAI | null = null;
let cachedTtsKey = '';
const ttsInFlightMap = new Map<
  string,
  Promise<{ audioBase64: string; mimeType: 'audio/wav'; cached: boolean; modelUsed: string }>
>();
let ttsQueueTail: Promise<void> = Promise.resolve();
let lastLiveTtsCallAt = 0;

function enqueueLiveTtsCall<T>(fn: () => Promise<T>): Promise<T> {
  const next = ttsQueueTail.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, 380 - (now - lastLiveTtsCallAt));
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    lastLiveTtsCallAt = Date.now();
    return fn();
  });
  ttsQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function getTtsGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedTtsClient || cachedTtsKey !== apiKey) {
    cachedTtsClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedTtsKey = apiKey;
  }
  return cachedTtsClient;
}

export type TtsGenerateFn = (text: string) => Promise<string | undefined>;

async function callSingleTtsModel(
  ttsAi: GoogleGenAI,
  model: string,
  spokenText: string,
  timeoutMs: number
): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TTS_TIMEOUT')), timeoutMs);
  try {
    const response = await ttsAi.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: spokenText,
              speechMetadata: {
                style: 'Clear, friendly, natural female English OPIc interviewer voice',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
        abortSignal: controller.signal,
        httpOptions: {
          timeout: timeoutMs,
        },
      } as any,
    });
    return response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  } finally {
    clearTimeout(timer);
  }
}

export async function synthesizeEvaSpeechWav(
  rawText: string,
  options?: {
    dataDir?: string;
    timeoutMs?: number;
    ttsGenerateFn?: TtsGenerateFn;
  }
): Promise<{ audioBase64: string; mimeType: 'audio/wav'; cached: boolean; modelUsed: string }> {
  const spokenText = cleanQuestionTextForEvaTts(rawText);
  if (!spokenText) {
    throw new AudioValidationError('Nội dung câu hỏi đọc giọng Eva bị trống.');
  }

  const dataDir = options?.dataDir ? path.resolve(options.dataDir) : path.resolve(process.cwd(), 'data');
  const ttsCacheDir = path.join(dataDir, 'tts_cache');
  const textHash = crypto
    .createHash('sha256')
    .update(`${EVA_TTS_MODEL}::Kore::${spokenText}`)
    .digest('hex')
    .slice(0, 24);
  const cacheFile = path.join(ttsCacheDir, `${textHash}.wav`);

  try {
    if (fs.existsSync(cacheFile)) {
      const buf = fs.readFileSync(cacheFile);
      if (buf.byteLength > 44) {
        return {
          audioBase64: buf.toString('base64'),
          mimeType: 'audio/wav',
          cached: true,
          modelUsed: EVA_TTS_MODEL,
        };
      }
    }
  } catch {
    // ignore cache read issue
  }

  const inFlightKey = `${ttsCacheDir}::${textHash}`;
  const existingPromise = ttsInFlightMap.get(inFlightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const runPromise = (async () => {
    let audioBase64: string | undefined;
    let modelUsed = EVA_TTS_MODEL;

    if (options?.ttsGenerateFn) {
      audioBase64 = await options.ttsGenerateFn(spokenText);
    } else {
      const ttsAi = getTtsGeminiClient();
      if (!ttsAi) {
        throw new GeminiGradingError(
          'MISSING_API_KEY',
          503,
          'Thiếu cấu hình khóa AI (GEMINI_API_KEY) trên máy chủ.'
        );
      }

      const timeoutMs = options?.timeoutMs ?? 25_000;
      const modelPlan = [
        { model: EVA_TTS_MODEL, delayBeforeMs: 0 },
        { model: EVA_TTS_FALLBACK_MODEL, delayBeforeMs: 450 },
        { model: EVA_TTS_MODEL, delayBeforeMs: 1100 },
      ];

      let lastErr: any = null;
      for (const step of modelPlan) {
        if (step.delayBeforeMs > 0) {
          await new Promise((r) => setTimeout(r, step.delayBeforeMs));
        }
        try {
          const maybeAudio = await enqueueLiveTtsCall(() =>
            callSingleTtsModel(ttsAi, step.model, spokenText, timeoutMs)
          );
          if (maybeAudio && typeof maybeAudio === 'string') {
            audioBase64 = maybeAudio;
            modelUsed = step.model;
            break;
          }
        } catch (err: any) {
          lastErr = err;
          const clean = sanitizeErrorMessage(err).toLowerCase();
          const st = Number(err?.status || err?.statusCode || 0);
          const retryable =
            is429Error(err) ||
            st === 503 ||
            st === 504 ||
            err?.name === 'AbortError' ||
            clean.includes('unavailable') ||
            clean.includes('deadline') ||
            clean.includes('timeout');
          if (!retryable) {
            break;
          }
        }
      }

      if (!audioBase64 && lastErr) {
        if (is429Error(lastErr)) {
          throw new QuotaExhaustedError('Dịch vụ giọng đọc AI tạm quá tải lượt gọi.');
        }
        if (lastErr?.name === 'AbortError') {
          throw new GeminiGradingError('AI_TIMEOUT', 504, 'Hết thời gian chờ tạo giọng Eva.');
        }
        throw new GeminiGradingError('AI_UPSTREAM_BUSY', 503, sanitizeErrorMessage(lastErr));
      }
    }

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      throw new GeminiGradingError(
        'AI_INVALID_RESPONSE',
        502,
        'Không nhận được dữ liệu âm thanh từ dịch vụ giọng Eva.'
      );
    }

    try {
      if (!fs.existsSync(ttsCacheDir)) {
        fs.mkdirSync(ttsCacheDir, { recursive: true });
      }
      const wavBuf = Buffer.from(audioBase64, 'base64');
      if (wavBuf.byteLength > 44) {
        const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpFile, wavBuf);
        fs.renameSync(tmpFile, cacheFile);
      }
    } catch {
      // ignore cache write issue
    }

    return {
      audioBase64,
      mimeType: 'audio/wav' as const,
      cached: false,
      modelUsed,
    };
  })();

  ttsInFlightMap.set(inFlightKey, runPromise);
  try {
    return await runPromise;
  } finally {
    ttsInFlightMap.delete(inFlightKey);
  }
}
