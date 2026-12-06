/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import * as XLSX from 'xlsx';
import {
  QuestionRecord,
  QuestionBankData,
  ComboTopicSummary,
  QuestionSourceTag,
  SlotRoleHint,
  Part5ConcernId,
} from '../src/types/opic';
import {
  parseDurationNote,
  classifyTemporalFocus,
  isComparisonCandidate,
  isPastExperienceCandidate,
  classifyRolePlayRole,
  extractScenarioKey,
  inferDifficultyBounds,
} from '../src/utils/opicLogic';

interface HeaderMapping {
  typeCol: number;
  topicCol: number;
  qTypesCol: number;
  questionCol: number;
  diffMinCol: number;
  diffMaxCol: number;
  sourceTagCol: number;
  slotRoleCol: number;
  concernTagCol: number;
  headerRowIndex: number;
}

const VALID_SLOT_ROLES = new Set<SlotRoleHint>([
  'COMBO_1',
  'COMBO_2',
  'COMBO_3',
  'EXTRA_Q14',
  'EXTRA_Q15',
  'RP_INFO',
  'RP_SOLUTION',
  'RP_EXP',
]);

const VALID_CONCERN_TAGS = new Set<Part5ConcernId>([
  'environment',
  'human_rights',
  'global_workplace',
  'society_culture',
  'communication',
]);

/**
 * Searches a sheet for standard OPIc columns:
 * Type | Topic | Question types | Question (+ optional DifficultyMin, DifficultyMax, SourceTag, SlotRole, ConcernTag)
 */
function findHeaderMapping(rows: any[][]): HeaderMapping | null {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const row = rows[r];
    if (!row || !Array.isArray(row)) continue;

    let typeCol = -1;
    let topicCol = -1;
    let qTypesCol = -1;
    let questionCol = -1;
    let diffMinCol = -1;
    let diffMaxCol = -1;
    let sourceTagCol = -1;
    let slotRoleCol = -1;
    let concernTagCol = -1;

    for (let c = 0; c < row.length; c++) {
      const cellVal = String(row[c] || '').trim().toLowerCase();
      if (!cellVal) continue;

      if (cellVal === 'type' || cellVal === 'loại' || cellVal === 'phân loại') {
        typeCol = c;
      } else if (cellVal === 'topic' || cellVal === 'chủ đề') {
        topicCol = c;
      } else if (
        cellVal === 'question types' ||
        cellVal === 'question type' ||
        cellVal === 'dạng câu hỏi' ||
        cellVal === 'loại câu hỏi'
      ) {
        qTypesCol = c;
      } else if (
        cellVal === 'question' ||
        cellVal === 'questions' ||
        cellVal === 'câu hỏi' ||
        cellVal === 'nội dung câu hỏi'
      ) {
        questionCol = c;
      } else if (cellVal === 'difficultymin') {
        diffMinCol = c;
      } else if (cellVal === 'difficultymax') {
        diffMaxCol = c;
      } else if (cellVal === 'sourcetag') {
        sourceTagCol = c;
      } else if (cellVal === 'slotrole') {
        slotRoleCol = c;
      } else if (cellVal === 'concerntag') {
        concernTagCol = c;
      }
    }

    if (questionCol !== -1 && topicCol !== -1) {
      return {
        typeCol: typeCol !== -1 ? typeCol : 0,
        topicCol,
        qTypesCol: qTypesCol !== -1 ? qTypesCol : 2,
        questionCol,
        diffMinCol,
        diffMaxCol,
        sourceTagCol,
        slotRoleCol,
        concernTagCol,
        headerRowIndex: r,
      };
    }
  }

  return null;
}

/**
 * Parses real Excel workbook bytes and builds authoritative QuestionBankData.
 */
export function parseExcelWorkbookBuffer(
  buffer: Buffer,
  fileName: string = 'Full_Question_list.xlsx'
): QuestionBankData {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').substring(0, 16);
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });

  const allQuestions: QuestionRecord[] = [];
  const sheetNames = workbook.SheetNames;

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
    if (!rows || rows.length === 0) continue;

    const mapping = findHeaderMapping(rows);
    if (!mapping) continue;

    for (let r = mapping.headerRowIndex + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.length === 0) continue;

      const rawQuestion = row[mapping.questionCol];
      const questionText = rawQuestion != null ? String(rawQuestion) : '';
      if (!questionText.trim()) continue;

      const typeRaw = String(row[mapping.typeCol] || '').trim();
      const topicRaw = String(row[mapping.topicCol] || '').trim();
      const qTypesRaw = String(row[mapping.qTypesCol] || '').trim();

      const explicitMin =
        mapping.diffMinCol !== -1 ? Number(row[mapping.diffMinCol]) || undefined : undefined;
      const explicitMax =
        mapping.diffMaxCol !== -1 ? Number(row[mapping.diffMaxCol]) || undefined : undefined;
      const rawSource =
        mapping.sourceTagCol !== -1 ? String(row[mapping.sourceTagCol] || '').trim() : '';
      const sourceTag: QuestionSourceTag =
        rawSource === 'internal_opic_lab_supplement'
          ? 'internal_opic_lab_supplement'
          : 'bank_original';

      const rawSlotRole =
        mapping.slotRoleCol !== -1 ? String(row[mapping.slotRoleCol] || '').trim() : '';
      const slotRole = VALID_SLOT_ROLES.has(rawSlotRole as SlotRoleHint)
        ? (rawSlotRole as SlotRoleHint)
        : undefined;

      const rawConcernTag =
        mapping.concernTagCol !== -1 ? String(row[mapping.concernTagCol] || '').trim() : '';
      const concernTag = VALID_CONCERN_TAGS.has(rawConcernTag as Part5ConcernId)
        ? (rawConcernTag as Part5ConcernId)
        : undefined;

      const durationInfo = parseDurationNote(`${qTypesRaw} ${questionText}`);
      const temporalFocus = classifyTemporalFocus(qTypesRaw, questionText);
      const isComp = isComparisonCandidate(qTypesRaw, questionText);
      const isPast = isPastExperienceCandidate(qTypesRaw, questionText);
      const rpRole = classifyRolePlayRole(qTypesRaw, questionText);
      const scenarioTag = extractScenarioKey(`${topicRaw} ${qTypesRaw} ${questionText}`);
      const diffBounds = inferDifficultyBounds(qTypesRaw, questionText, explicitMin, explicitMax);

      const record: QuestionRecord = {
        id: `q_${sheetName.replace(/[^a-zA-Z0-9]/g, '_')}_r${r + 1}`,
        sheet: sheetName,
        row: r + 1,
        type: typeRaw || 'Combo',
        topic: topicRaw || 'General',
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
        ...(slotRole ? { slotRole } : {}),
        ...(concernTag ? { concernTag } : {}),
        difficultyMin: diffBounds.min,
        difficultyMax: diffBounds.max,
        sourceTag,
        fileHash: hash,
        fileName,
      };

      allQuestions.push(record);
    }
  }

  if (allQuestions.length === 0) {
    throw new Error(
      'Không tìm thấy câu hỏi hợp lệ trong tệp Excel. Tệp cần có các cột: Type, Topic, Question types, Question.'
    );
  }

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

  return {
    fileName,
    fileHash: hash,
    uploadedAt: new Date().toISOString(),
    totalQuestions: allQuestions.length,
    sheetNames,
    comboTopics,
    rolePlayQuestions,
    allQuestions,
  };
}
