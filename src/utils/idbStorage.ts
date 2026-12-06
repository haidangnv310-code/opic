/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AnswerRecord,
  DifficultyLevel,
  ExamSession,
  QuestionAudioEvaluation,
  SurveyProfile,
} from '../types/opic';
import { arrayBufferToBase64 } from './audioRecorder';

export const DB_NAME = 'opic_lab_db';
export const DB_VERSION = 3;
export const STORE_AUDIO = 'audio_recordings';
export const STORE_SESSION = 'sessions';
export const STORE_META = 'app_meta';

function mapEvalStatusToTranscriptionStatus(
  status: QuestionAudioEvaluation['status']
): AnswerRecord['transcription']['status'] {
  if (status === 'graded') return 'ready';
  if (status === 'silent') return 'silent';
  if (status === 'unclear') return 'unclear';
  if (status === 'no_audio') return 'no_audio';
  return 'error';
}

function isLocalOnlyTranscriptionStatus(
  status: AnswerRecord['transcription']['status'] | undefined
): boolean {
  return (
    !status ||
    status === 'idle' ||
    status === 'recorded_local' ||
    status === 'silent_local' ||
    status === 'pending' ||
    status === 'processing'
  );
}

function isResolvedTranscriptionStatus(
  status: AnswerRecord['transcription']['status'] | undefined
): boolean {
  return status === 'ready' || status === 'silent' || status === 'unclear';
}

/**
 * Opens IndexedDB and migrates cleanly from v1 (sessions keyPath: 'id')
 * or v2 (sessions keyPath: 'sessionId') to v3 without losing sessions or audio_recordings.
 */
export function openDB(
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idbFactory.open(dbName, DB_VERSION);

    request.onupgradeneeded = (event: any) => {
      const db = event.target.result as IDBDatabase;
      const tx = (event.target as IDBOpenDBRequest).transaction;

      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }

      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: 'sessionId' });
      } else if (tx) {
        const existingStore = tx.objectStore(STORE_SESSION);
        if (existingStore.keyPath !== 'sessionId') {
          const getAllReq = existingStore.getAll();
          getAllReq.onsuccess = () => {
            const legacyRecords = (getAllReq.result || []) as any[];
            db.deleteObjectStore(STORE_SESSION);
            const migratedStore = db.createObjectStore(STORE_SESSION, {
              keyPath: 'sessionId',
            });
            for (const rec of legacyRecords) {
              const normalizedSessionId = rec?.sessionId || rec?.id;
              if (!normalizedSessionId) continue;
              migratedStore.put({
                ...rec,
                sessionId: String(normalizedSessionId),
              });
            }
          };
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveAudioToIDB(
  sessionId: string,
  qNumber: number,
  blob: Blob,
  hash: string
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_AUDIO, 'readwrite');
    const store = tx.objectStore(STORE_AUDIO);
    const key = `${sessionId}_q${qNumber}`;
    store.put({
      id: key,
      sessionId,
      qNumber,
      blob,
      hash,
      byteSize: blob.size,
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAudioFromIDB(
  sessionId: string,
  qNumber: number
): Promise<Blob | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const store = tx.objectStore(STORE_AUDIO);
      const key = `${sessionId}_q${qNumber}`;
      const request = store.get(key);
      request.onsuccess = () => {
        resolve(request.result?.blob || null);
      };
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getAllSessionAudios(sessionId: string): Promise<Record<number, Blob>> {
  const result: Record<number, Blob> = {};
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const store = tx.objectStore(STORE_AUDIO);
      const request = store.openCursor();

      request.onsuccess = (event: any) => {
        const cursor = event.target.result;
        if (cursor) {
          if (cursor.value.sessionId === sessionId && cursor.value.blob) {
            result[cursor.value.qNumber] = cursor.value.blob;
          }
          cursor.continue();
        } else {
          resolve(result);
        }
      };
      request.onerror = () => resolve(result);
    });
  } catch {
    return result;
  }
}

function sanitizeSessionForIDB(session: ExamSession): ExamSession {
  const cleanedAnswers: Record<number, AnswerRecord> = {};
  for (const [k, ans] of Object.entries(session.answers || {})) {
    const qNum = Number(k);
    const { audioBlob: _drop, ...rest } = ans;
    cleanedAnswers[qNum] = rest;
  }

  const { capabilityHash: _dropCap, ownerIdHash: _dropOwner, ...restSess } = session;
  return {
    ...restSess,
    answers: cleanedAnswers,
    storageLocationNote: 'Lưu cục bộ trên thiết bị này (IndexedDB trình duyệt).',
  };
}

export async function saveSessionToIDB(
  session: ExamSession,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<void> {
  try {
    const db = await openDB(idbFactory, dbName);
    const cleaned = sanitizeSessionForIDB(session);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSION, 'readwrite');
      const store = tx.objectStore(STORE_SESSION);
      const getReq = store.get(cleaned.sessionId);
      getReq.onsuccess = () => {
        const existing = (getReq.result as ExamSession | undefined) || undefined;
        const mergedAnswers: Record<number, AnswerRecord> = {
          ...(existing?.answers || {}),
          ...cleaned.answers,
        };
        for (const [k, ans] of Object.entries(mergedAnswers)) {
          const qNum = Number(k);
          const prevAns = existing?.answers?.[qNum];
          if (
            prevAns &&
            isResolvedTranscriptionStatus(prevAns.transcription?.status) &&
            isLocalOnlyTranscriptionStatus(ans.transcription?.status) &&
            (!prevAns.audioContentHash ||
              !ans.audioContentHash ||
              prevAns.audioContentHash === ans.audioContentHash)
          ) {
            mergedAnswers[qNum] = {
              ...ans,
              transcription: prevAns.transcription,
            };
          }
        }
        const mergedPartials: Record<number, QuestionAudioEvaluation> = {
          ...(existing?.partialEvaluations || {}),
          ...(cleaned.partialEvaluations || {}),
        };
        store.put({
          ...cleaned,
          answers: mergedAnswers,
          partialEvaluations: mergedPartials,
        });
      };
      getReq.onerror = () => {
        store.put(cleaned);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.error('Error saving session to IndexedDB:', err);
  }
}

export async function mergePartialEvaluationToIDB(
  sessionId: string,
  evaluation: QuestionAudioEvaluation,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<void> {
  if (!sessionId || !evaluation || typeof evaluation.qNumber !== 'number') return;
  try {
    const db = await openDB(idbFactory, dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSION, 'readwrite');
      const store = tx.objectStore(STORE_SESSION);
      const req = store.get(sessionId);
      req.onsuccess = () => {
        const existing = req.result as ExamSession | undefined;
        if (!existing) return;

        const nextPartials: Record<number, QuestionAudioEvaluation> = {
          ...(existing.partialEvaluations || {}),
        };
        if (
          evaluation.status === 'graded' ||
          evaluation.status === 'silent' ||
          evaluation.status === 'unclear' ||
          evaluation.status === 'no_audio'
        ) {
          nextPartials[evaluation.qNumber] = evaluation;
        }

        const nextAnswers: Record<number, AnswerRecord> = {
          ...(existing.answers || {}),
        };
        const curAns = nextAnswers[evaluation.qNumber];
        if (curAns) {
          nextAnswers[evaluation.qNumber] = {
            ...curAns,
            questionId: evaluation.questionId,
            transcription: {
              status: mapEvalStatusToTranscriptionStatus(evaluation.status),
              text: evaluation.transcript,
              model: evaluation.modelUsed,
              error: evaluation.status === 'error' ? evaluation.statusReason : undefined,
              updatedAt: evaluation.evaluatedAt || new Date().toISOString(),
            },
          };
        }

        store.put({
          ...existing,
          answers: nextAnswers,
          partialEvaluations: nextPartials,
          updatedAt: new Date().toISOString(),
        });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.error('Error merging partial evaluation to IndexedDB:', err);
  }
}

export async function getSessionFromIDB(
  sessionId: string,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<ExamSession | null> {
  try {
    const db = await openDB(idbFactory, dbName);
    const session = await new Promise<ExamSession | null>((resolve) => {
      const tx = db.transaction(STORE_SESSION, 'readonly');
      const store = tx.objectStore(STORE_SESSION);
      const req = store.get(sessionId);
      req.onsuccess = () => resolve((req.result as ExamSession) || null);
      req.onerror = () => resolve(null);
    });
    if (!session) return null;
    if (idbFactory !== indexedDB || dbName !== DB_NAME) {
      return session;
    }
    return hydrateSessionAudiosFromIDB(session);
  } catch {
    return null;
  }
}

export async function listSessionsFromIDB(): Promise<ExamSession[]> {
  try {
    const db = await openDB();
    const list = await new Promise<ExamSession[]>((resolve) => {
      const tx = db.transaction(STORE_SESSION, 'readonly');
      const store = tx.objectStore(STORE_SESSION);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as ExamSession[]) || []);
      req.onerror = () => resolve([]);
    });

    return list.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  } catch {
    return [];
  }
}

export async function hydrateSessionAudiosFromIDB(
  session: ExamSession
): Promise<ExamSession> {
  const audios = await getAllSessionAudios(session.sessionId);
  const hydratedAnswers: Record<number, AnswerRecord> = { ...(session.answers || {}) };
  for (const [qStr, blob] of Object.entries(audios)) {
    const qNum = Number(qStr);
    if (hydratedAnswers[qNum]) {
      hydratedAnswers[qNum] = {
        ...hydratedAnswers[qNum],
        audioBlob: blob,
      };
    }
  }
  return {
    ...session,
    answers: hydratedAnswers,
  };
}

export async function setActiveSessionStateInIDB(
  state: {
    sessionId: string;
    examState: 'active_exam' | 'grading' | 'report';
    consentAccepted?: boolean;
  } | null
): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      if (state) {
        store.put({ key: 'active_exam_state', value: state });
      } else {
        store.delete('active_exam_state');
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.error('Error saving active session state:', err);
  }
}

export async function getActiveSessionStateFromIDB(): Promise<{
  sessionId: string;
  examState: 'active_exam' | 'grading' | 'report';
  consentAccepted?: boolean;
} | null> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const store = tx.objectStore(STORE_META);
      const req = store.get('active_exam_state');
      req.onsuccess = () => resolve(req.result?.value || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getRecentQuestionIdsFromIDB(): Promise<string[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const store = tx.objectStore(STORE_META);
      const req = store.get('recent_question_ids');
      req.onsuccess = () => resolve(Array.isArray(req.result?.value) ? req.result.value : []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function recordRecentQuestionIdsToIDB(newIds: string[]): Promise<void> {
  try {
    const existing = await getRecentQuestionIdsFromIDB();
    const merged = Array.from(new Set([...newIds, ...existing])).slice(0, 60);
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      store.put({ key: 'recent_question_ids', value: merged });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}

export async function getRecoveredGradingSessionId(
  localExamId: string,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<string | null> {
  if (!localExamId) return null;
  try {
    const db = await openDB(idbFactory, dbName);
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const store = tx.objectStore(STORE_META);
      const req = store.get(`recovery_map:${localExamId}`);
      req.onsuccess = () => {
        const val = req.result?.value;
        resolve(typeof val?.gradingSessionId === 'string' && val.gradingSessionId ? val.gradingSessionId : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveRecoveredGradingSessionId(
  localExamId: string,
  gradingSessionId: string,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<void> {
  if (!localExamId || !gradingSessionId) return;
  try {
    const db = await openDB(idbFactory, dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      store.put({
        key: `recovery_map:${localExamId}`,
        value: {
          localExamId,
          gradingSessionId,
          updatedAt: new Date().toISOString(),
        },
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.error('Error saving recovery mapping to IndexedDB:', err);
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  return arrayBufferToBase64(buffer);
}

export interface SavedSurveySelection {
  ownerKey: string;
  surveyProfile: SurveyProfile;
  difficulty: DifficultyLevel;
  savedAt: string;
}

function getLocalStorageSurveyKey(ownerKey: string): string {
  return `opic_saved_survey:${ownerKey || 'guest'}`;
}

export function getSavedSurveySync(ownerKey: string): SavedSurveySelection | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const keysToTry =
      ownerKey && ownerKey !== 'guest'
        ? [getLocalStorageSurveyKey(ownerKey), getLocalStorageSurveyKey('guest')]
        : [getLocalStorageSurveyKey('guest')];
    for (const k of keysToTry) {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as SavedSurveySelection;
      if (parsed?.surveyProfile?.part1Work && parsed?.surveyProfile?.part5Topics?.length === 3) {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveSavedSurveyToIDB(
  ownerKey: string,
  surveyProfile: SurveyProfile,
  difficulty: DifficultyLevel,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<void> {
  const normalizedKey = (ownerKey || 'guest').trim() || 'guest';
  const payload: SavedSurveySelection = {
    ownerKey: normalizedKey,
    surveyProfile,
    difficulty,
    savedAt: new Date().toISOString(),
  };

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getLocalStorageSurveyKey(normalizedKey), JSON.stringify(payload));
    }
  } catch {}

  try {
    const db = await openDB(idbFactory, dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      store.put({
        key: `saved_survey:${normalizedKey}`,
        value: payload,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.error('Error saving survey selection to IndexedDB:', err);
  }
}

export async function getSavedSurveyFromIDB(
  ownerKey: string,
  idbFactory: IDBFactory = indexedDB,
  dbName: string = DB_NAME
): Promise<SavedSurveySelection | null> {
  const normalizedKey = (ownerKey || 'guest').trim() || 'guest';
  const keysToTry =
    normalizedKey !== 'guest'
      ? [`saved_survey:${normalizedKey}`, 'saved_survey:guest']
      : ['saved_survey:guest'];

  try {
    const db = await openDB(idbFactory, dbName);
    for (const metaKey of keysToTry) {
      const found = await new Promise<SavedSurveySelection | null>((resolve) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const store = tx.objectStore(STORE_META);
        const req = store.get(metaKey);
        req.onsuccess = () => resolve((req.result?.value as SavedSurveySelection) || null);
        req.onerror = () => resolve(null);
      });
      if (
        found &&
        found.surveyProfile?.part1Work &&
        Array.isArray(found.surveyProfile?.part5Topics) &&
        found.surveyProfile.part5Topics.length === 3
      ) {
        return found;
      }
    }
  } catch {}

  return getSavedSurveySync(normalizedKey);
}

