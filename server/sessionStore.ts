/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import {
  ExamSession,
  QuestionBankData,
  AnyGradingReport,
  AnswerRecord,
} from '../src/types/opic';
import { getQuotaEnvironmentConfig } from './quotaStore';

function getDataDir(customDataDir?: string): string {
  return customDataDir ? path.resolve(customDataDir) : getQuotaEnvironmentConfig().dataDir;
}

function ensureDirs(customDataDir?: string) {
  const dataDir = getDataDir(customDataDir);
  const sessionsDir = path.join(dataDir, 'sessions');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true });
  }
  return {
    dataDir,
    sessionsDir,
    bankFile: path.join(dataDir, 'question_bank.json'),
    cacheFile: path.join(dataDir, 'grading_cache.json'),
    recoveryIndexFile: path.join(dataDir, 'recovery_index.json'),
  };
}

const bankByDir = new Map<string, QuestionBankData>();
const sessionsByDir = new Map<string, Map<string, ExamSession>>();
let gradingCache: Record<string, AnyGradingReport> = {};

function getDirSessionMap(dataDir: string): Map<string, ExamSession> {
  let map = sessionsByDir.get(dataDir);
  if (!map) {
    map = new Map<string, ExamSession>();
    sessionsByDir.set(dataDir, map);
  }
  return map;
}

// Load persisted default bank and cache on startup
try {
  const dirs = ensureDirs();
  if (fs.existsSync(dirs.bankFile)) {
    const raw = fs.readFileSync(dirs.bankFile, 'utf-8');
    const parsedBank = JSON.parse(raw) as QuestionBankData;
    bankByDir.set(dirs.dataDir, parsedBank);
    console.log(
      `[Storage] Loaded persisted Question Bank: ${parsedBank?.fileName} (${parsedBank?.totalQuestions} questions)`
    );
  }
  if (fs.existsSync(dirs.cacheFile)) {
    const raw = fs.readFileSync(dirs.cacheFile, 'utf-8');
    gradingCache = JSON.parse(raw);
  }
} catch (err) {
  console.error('[Storage] Startup load warning:', err);
}

function resolveSessionPath(sessionId: string, customDataDir?: string): string {
  const { sessionsDir } = ensureDirs(customDataDir);
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const resolved = path.resolve(sessionsDir, `${safeId}.json`);
  if (!resolved.startsWith(sessionsDir + path.sep)) {
    throw new Error('Invalid session path');
  }
  return resolved;
}

export function saveQuestionBank(bank: QuestionBankData, customDataDir?: string): void {
  const dirs = ensureDirs(customDataDir);
  bankByDir.set(dirs.dataDir, bank);
  try {
    const tmp = `${dirs.bankFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bank, null, 2), 'utf-8');
    fs.renameSync(tmp, dirs.bankFile);
  } catch (err) {
    console.error('[Storage] Error saving question bank:', err);
  }
}

export function getCurrentQuestionBank(customDataDir?: string): QuestionBankData | null {
  const dirs = ensureDirs(customDataDir);
  const cached = bankByDir.get(dirs.dataDir);
  if (cached) return cached;

  try {
    if (fs.existsSync(dirs.bankFile)) {
      const parsed = JSON.parse(fs.readFileSync(dirs.bankFile, 'utf-8')) as QuestionBankData;
      bankByDir.set(dirs.dataDir, parsed);
      return parsed;
    }
  } catch (err) {
    console.error('[Storage] Error reading question bank:', err);
  }
  return null;
}

export function saveSession(session: ExamSession, customDataDir?: string): void {
  const dirs = ensureDirs(customDataDir);
  getDirSessionMap(dirs.dataDir).set(session.sessionId, session);
  try {
    const filePath = resolveSessionPath(session.sessionId, customDataDir);
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.error(`[Storage] Error saving session ${session.sessionId}:`, err);
  }
}

export function getSession(sessionId: string, customDataDir?: string): ExamSession | null {
  const dirs = ensureDirs(customDataDir);
  const sessionMap = getDirSessionMap(dirs.dataDir);
  if (sessionMap.has(sessionId)) {
    return sessionMap.get(sessionId)!;
  }

  try {
    const filePath = resolveSessionPath(sessionId, customDataDir);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const session = JSON.parse(raw) as ExamSession;
      sessionMap.set(sessionId, session);
      return session;
    }
  } catch (err) {
    console.error(`[Storage] Error reading session ${sessionId}:`, err);
  }

  return null;
}

export function deleteSessionForTest(sessionId: string, customDataDir?: string): void {
  const dirs = ensureDirs(customDataDir);
  getDirSessionMap(dirs.dataDir).delete(sessionId);
  try {
    const filePath = resolveSessionPath(sessionId, customDataDir);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {}
}

export function listSessions(customDataDir?: string): ExamSession[] {
  const result: ExamSession[] = [];
  try {
    const { sessionsDir } = ensureDirs(customDataDir);
    const files = fs.readdirSync(sessionsDir);
    for (const file of files) {
      if (file.endsWith('.json')) {
        const raw = fs.readFileSync(path.join(sessionsDir, file), 'utf-8');
        try {
          result.push(JSON.parse(raw));
        } catch {}
      }
    }
  } catch (err) {
    console.error('[Storage] Error listing sessions:', err);
  }

  return result.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function updateSessionAnswer(
  sessionId: string,
  answer: AnswerRecord,
  customDataDir?: string
): ExamSession | null {
  const session = getSession(sessionId, customDataDir);
  if (!session) return null;

  session.answers[answer.qNumber] = answer;
  session.updatedAt = new Date().toISOString();
  saveSession(session, customDataDir);
  return session;
}

export function getRecoveryMapping(
  ownerIdHash: string,
  localExamId: string,
  customDataDir?: string
): string | null {
  try {
    const { recoveryIndexFile } = ensureDirs(customDataDir);
    if (!fs.existsSync(recoveryIndexFile)) return null;
    const raw = fs.readFileSync(recoveryIndexFile, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, string>;
    const key = `${ownerIdHash}::${localExamId}`;
    return typeof parsed[key] === 'string' && parsed[key] ? parsed[key] : null;
  } catch {
    return null;
  }
}

export function saveRecoveryMapping(
  ownerIdHash: string,
  localExamId: string,
  gradingSessionId: string,
  customDataDir?: string
): void {
  try {
    const { recoveryIndexFile } = ensureDirs(customDataDir);
    let map: Record<string, string> = {};
    if (fs.existsSync(recoveryIndexFile)) {
      try {
        map = JSON.parse(fs.readFileSync(recoveryIndexFile, 'utf-8'));
      } catch {}
    }
    const key = `${ownerIdHash}::${localExamId}`;
    map[key] = gradingSessionId;
    const tmp = `${recoveryIndexFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf-8');
    fs.renameSync(tmp, recoveryIndexFile);
  } catch (err) {
    console.error('[Storage] Error saving recovery mapping:', err);
  }
}

export function getCachedReport(cacheKey: string): AnyGradingReport | null {
  return gradingCache[cacheKey] || null;
}

export function saveCachedReport(cacheKey: string, report: AnyGradingReport): void {
  gradingCache[cacheKey] = report;
  try {
    const { cacheFile } = ensureDirs();
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(gradingCache, null, 2), 'utf-8');
    fs.renameSync(tmp, cacheFile);
  } catch (err) {
    console.error('[Storage] Error saving grading cache:', err);
  }
}
