/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import {
  ComboTopicSummary,
  QuestionBankData,
  QuestionRecord,
} from '../src/types/opic';
import {
  classifyRolePlayRole,
  classifyTemporalFocus,
  extractScenarioKey,
  inferDifficultyBounds,
  isComparisonCandidate,
  isPastExperienceCandidate,
  parseDurationNote,
} from '../src/utils/opicLogic';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface OriginalBankJsonItem {
  row: number;
  type: string;
  topic: string;
  questionTypes: string;
  question: string;
}

interface OriginalBankJsonFile {
  schemaVersion: number;
  sourceFileName: string;
  sourceFileSha256: string;
  sourceSheet: string;
  questionCount: number;
  questions: OriginalBankJsonItem[];
}

function loadOriginalBankJson(): OriginalBankJsonFile {
  const candidates = [
    path.resolve(process.cwd(), 'public/assets/aistudio/Full_Question_list-original_f9a5ec2d.json'),
    path.resolve(__dirname, '../public/assets/aistudio/Full_Question_list-original_f9a5ec2d.json'),
  ];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as OriginalBankJsonFile;
    }
  }

  throw new Error(
    'Không tìm thấy tệp ngân hàng câu hỏi gốc Full_Question_list-original_f9a5ec2d.json.'
  );
}

let cachedOriginalBank: QuestionBankData | null = null;

/**
 * Loads strictly the 275 authentic original questions from Full_Question_list-original_f9a5ec2d.json
 * preserving verbatim question prompts, original rows, original filename, and original SHA-256 hash.
 */
export function getDefaultQuestionBank(): QuestionBankData {
  if (cachedOriginalBank) {
    return cachedOriginalBank;
  }

  const raw = loadOriginalBankJson();
  const sheetName = raw.sourceSheet || 'Question list';
  const sheetIdPrefix = sheetName.replace(/[^a-zA-Z0-9]/g, '_');
  const fileHash = raw.sourceFileSha256;
  const fileName = raw.sourceFileName || 'Full_Question_list.xlsx';

  const allQuestions: QuestionRecord[] = raw.questions.map((item) => {
    const typeRaw = String(item.type || '').trim() || 'Combo';
    const topicRaw = String(item.topic || '').trim() || 'General';
    const qTypesRaw = String(item.questionTypes || '').trim();
    // Preserve original question text verbatim (punctuation, numbering, timing/editorial notes)
    const questionText = String(item.question ?? '');

    const durationInfo = parseDurationNote(`${qTypesRaw} ${questionText}`);
    const temporalFocus = classifyTemporalFocus(qTypesRaw, questionText);
    const isComp = isComparisonCandidate(qTypesRaw, questionText);
    const isPast = isPastExperienceCandidate(qTypesRaw, questionText);
    const rpRole = classifyRolePlayRole(qTypesRaw, questionText);
    const scenarioTag = extractScenarioKey(`${topicRaw} ${qTypesRaw} ${questionText}`);
    const diffBounds = inferDifficultyBounds(
      `${typeRaw} ${qTypesRaw}`,
      questionText
    );

    return {
      id: `q_${sheetIdPrefix}_r${item.row}`,
      sheet: sheetName,
      row: item.row,
      type: typeRaw,
      topic: topicRaw,
      questionTypes: qTypesRaw,
      question: questionText,
      timingRaw: durationInfo.raw,
      parsedDurationSeconds: durationInfo.duration,
      hasExplicitTiming: durationInfo.explicit,
      temporalFocus,
      isComparisonCandidate: isComp,
      isPastExperienceCandidate: isPast,
      rpRole,
      scenarioTag,
      difficultyMin: diffBounds.min,
      difficultyMax: diffBounds.max,
      sourceTag: 'bank_original',
      fileHash,
      fileName,
    };
  });

  const comboQuestions = allQuestions.filter((q) => {
    const t = q.type.toLowerCase();
    return t.includes('combo') || (!t.includes('role play') && !t.includes('rp'));
  });

  const rolePlayQuestions = allQuestions.filter((q) => {
    const t = q.type.toLowerCase();
    return t.includes('role play') || t.includes('rp');
  });

  const topicMap = new Map<string, QuestionRecord[]>();
  for (const q of comboQuestions) {
    const list = topicMap.get(q.topic) || [];
    list.push(q);
    topicMap.set(q.topic, list);
  }

  const comboTopics: ComboTopicSummary[] = Array.from(topicMap.entries())
    .map(([topic, questions]) => ({
      topic,
      count: questions.length,
      hasComparison: questions.some((q) => q.isComparisonCandidate),
      hasPastExperience: questions.some((q) => q.isPastExperienceCandidate),
      questions,
    }))
    .sort((a, b) => a.topic.localeCompare(b.topic));

  cachedOriginalBank = {
    fileName,
    fileHash,
    uploadedAt: new Date().toISOString(),
    totalQuestions: allQuestions.length,
    sheetNames: [sheetName],
    comboTopics,
    rolePlayQuestions,
    allQuestions,
  };

  return cachedOriginalBank;
}

/**
 * Builds an .xlsx workbook containing strictly the 275 authentic original questions
 * for download via /api/question-bank/sample.
 */
export function createDefaultWorkbookBuffer(): Buffer {
  const raw = loadOriginalBankJson();
  const rows: any[][] = [['Type', 'Topic', 'Question types', 'Question']];

  for (const q of raw.questions) {
    rows.push([
      String(q.type || '').trim(),
      String(q.topic || '').trim(),
      String(q.questionTypes || '').trim(),
      String(q.question ?? ''),
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, raw.sourceSheet || 'Question list');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
