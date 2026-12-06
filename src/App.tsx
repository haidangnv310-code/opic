/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { Navbar, ActiveTab } from './components/Navbar';
import { ExamSurvey } from './components/ExamSurvey';
import { ExamRoom } from './components/ExamRoom';
import { ExamReportView } from './components/ExamReportView';
import { SessionHistoryView } from './components/SessionHistoryView';
import { LoginPromptModal } from './components/LoginPromptModal';
import { WelcomeLoginGate } from './components/WelcomeLoginGate';
import { useAuth } from './contexts/AuthContext';
import {
  ExamPlan,
  AnswerRecord,
  AnyGradingReport,
  ExamSession,
  GradingReportV2,
  SurveyProfile,
} from './types/opic';
import {
  saveSessionToIDB,
  getSessionFromIDB,
  setActiveSessionStateInIDB,
  getActiveSessionStateFromIDB,
  recordRecentQuestionIdsToIDB,
} from './utils/idbStorage';

export default function App() {
  const { user, authLoading } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>('exam');
  const [guestTrialEntered, setGuestTrialEntered] = useState(false);

  // Single learner flow: survey -> active_exam -> report (with automatic grading on completion)
  const [examState, setExamState] = useState<'survey' | 'active_exam' | 'report'>('survey');
  const [autoGradeTriggered, setAutoGradeTriggered] = useState(false);
  const [currentPlan, setCurrentPlan] = useState<ExamPlan | null>(null);
  const [sessionAnswers, setSessionAnswers] = useState<Record<number, AnswerRecord>>({});
  const [currentReport, setCurrentReport] = useState<AnyGradingReport | null>(null);
  const [sessionPartialEvaluations, setSessionPartialEvaluations] = useState<
    Record<number, import('./types/opic').QuestionAudioEvaluation>
  >({});
  const [sessionMeta, setSessionMeta] = useState<{
    surveyProfile?: SurveyProfile;
    practiceCapPreference: ExamSession['practiceCapPreference'];
    createdAt: string;
  } | null>(null);

  useEffect(() => {
    if (user) {
      setGuestTrialEntered(false);
    }
  }, [user]);

  // Restore active exam / report + 15 recordings from device IndexedDB after reload
  useEffect(() => {
    (async () => {
      const activePtr = await getActiveSessionStateFromIDB();
      if (!activePtr) return;
      const recovered = await getSessionFromIDB(activePtr.sessionId);
      if (recovered && recovered.plan) {
        setCurrentPlan(recovered.plan);
        setSessionAnswers(recovered.answers || {});
        setCurrentReport(recovered.gradingReport || null);
        setSessionPartialEvaluations(recovered.partialEvaluations || {});
        setSessionMeta({
          surveyProfile: recovered.surveyProfile,
          practiceCapPreference: recovered.practiceCapPreference || 'slot_60_90_120',
          createdAt: recovered.createdAt,
        });
        const nextView =
          activePtr.examState === 'active_exam' ? 'active_exam' : 'report';
        setExamState(nextView);
        setAutoGradeTriggered(
          activePtr.examState === 'grading' && !recovered.gradingReport
        );
      }
    })();
  }, []);

  const persistToIDB = async (
    plan: ExamPlan,
    answers: Record<number, AnswerRecord>,
    report: AnyGradingReport | null,
    nextState: 'active_exam' | 'grading' | 'report',
    meta?: {
      surveyProfile?: SurveyProfile;
      practiceCapPreference: ExamSession['practiceCapPreference'];
      createdAt: string;
    } | null,
    partialEvaluations?: Record<number, import('./types/opic').QuestionAudioEvaluation>
  ) => {
    const sess: ExamSession = {
      sessionId: plan.id,
      plan,
      surveyProfile: meta?.surveyProfile,
      practiceCapPreference: meta?.practiceCapPreference || 'slot_60_90_120',
      currentQIndex: Object.keys(answers).length,
      answers,
      partialEvaluations: partialEvaluations ?? sessionPartialEvaluations,
      gradingReport: report || undefined,
      status: report ? 'graded' : nextState === 'active_exam' ? 'in_progress' : 'completed',
      createdAt: meta?.createdAt || plan.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await saveSessionToIDB(sess);
    await setActiveSessionStateInIDB({ sessionId: plan.id, examState: nextState });
  };

  const handleStartNewExam = () => {
    setActiveTab('exam');
    if (examState === 'active_exam' && currentPlan) {
      return;
    }
    setExamState('survey');
    setAutoGradeTriggered(false);
    setCurrentPlan(null);
    setSessionAnswers({});
    setCurrentReport(null);
    setSessionPartialEvaluations({});
    setSessionMeta(null);
    setActiveSessionStateInIDB(null);
  };

  const handlePlanStarted = (
    plan: ExamPlan,
    surveyProfile: SurveyProfile,
    timerSeconds: 60 | 90 | 'slot_60_90_120'
  ) => {
    const cap: ExamSession['practiceCapPreference'] =
      timerSeconds === 60 ? '60s' : timerSeconds === 90 ? '90s' : 'slot_60_90_120';
    const meta = {
      surveyProfile,
      practiceCapPreference: cap,
      createdAt: plan.createdAt,
    };
    setCurrentPlan(plan);
    setSessionAnswers({});
    setCurrentReport(null);
    setSessionPartialEvaluations({});
    setAutoGradeTriggered(false);
    setSessionMeta(meta);
    setExamState('active_exam');
    setActiveTab('exam');
    persistToIDB(plan, {}, null, 'active_exam', meta, {});
    recordRecentQuestionIdsToIDB(plan.items.map((it) => it.question.id));
  };

  const handleAnswersChange = (nextAnswers: Record<number, AnswerRecord>) => {
    setSessionAnswers(nextAnswers);
    if (currentPlan) {
      persistToIDB(currentPlan, nextAnswers, currentReport, 'active_exam', sessionMeta);
    }
  };

  const handleFinishExam = (finalAnswers: Record<number, AnswerRecord>) => {
    setSessionAnswers(finalAnswers);
    setAutoGradeTriggered(true);
    setExamState('report');
    if (currentPlan) {
      persistToIDB(currentPlan, finalAnswers, currentReport, 'grading', sessionMeta);
    }
  };

  const handlePartialProgress = (
    partialMap: Record<number, import('./types/opic').QuestionAudioEvaluation>,
    updatedAnswers: Record<number, AnswerRecord>
  ) => {
    setSessionPartialEvaluations(partialMap);
    setSessionAnswers(updatedAnswers);
    if (currentPlan) {
      persistToIDB(currentPlan, updatedAnswers, currentReport, 'grading', sessionMeta, partialMap);
    }
  };

  const handleReportGenerated = (
    rep: GradingReportV2,
    updatedAnswers: Record<number, AnswerRecord>
  ) => {
    setCurrentReport(rep);
    setSessionAnswers(updatedAnswers);
    setAutoGradeTriggered(false);
    if (currentPlan) {
      persistToIDB(currentPlan, updatedAnswers, rep, 'report', sessionMeta);
    }
  };

  const handleSelectHistorySession = (session: ExamSession) => {
    const meta = {
      surveyProfile: session.surveyProfile,
      practiceCapPreference: session.practiceCapPreference || ('slot_60_90_120' as const),
      createdAt: session.createdAt,
    };
    setCurrentPlan(session.plan);
    setSessionAnswers(session.answers || {});
    setCurrentReport(session.gradingReport || null);
    setSessionPartialEvaluations(session.partialEvaluations || {});
    setAutoGradeTriggered(false);
    setSessionMeta(meta);
    setExamState('report');
    setActiveTab('exam');
    setActiveSessionStateInIDB({ sessionId: session.sessionId, examState: 'report' });
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-violet-700 selection:text-white">
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        examInProgress={examState === 'active_exam'}
        showNewExamAction={examState !== 'survey' || activeTab === 'history'}
        onStartNewExamClick={handleStartNewExam}
      />

      <main className="flex-1">
        {activeTab === 'exam' && (
          <>
            {examState === 'survey' &&
              (!authLoading && !user && !guestTrialEntered ? (
                <WelcomeLoginGate
                  onContinueAsGuest={() => setGuestTrialEntered(true)}
                  onOpenHistory={() => setActiveTab('history')}
                />
              ) : (
                <ExamSurvey onPlanStarted={handlePlanStarted} />
              ))}

            {examState === 'active_exam' && currentPlan && (
              <ExamRoom
                plan={currentPlan}
                initialAnswers={sessionAnswers}
                onAnswersChange={handleAnswersChange}
                onFinishExam={handleFinishExam}
              />
            )}

            {examState === 'report' && currentPlan && (
              <ExamReportView
                plan={currentPlan}
                answers={sessionAnswers}
                existingReport={currentReport || undefined}
                initialPartialEvaluations={sessionPartialEvaluations}
                autoGradeOnMount={autoGradeTriggered}
                onPartialProgress={handlePartialProgress}
                onReportGenerated={handleReportGenerated}
                onStartNewExam={handleStartNewExam}
              />
            )}
          </>
        )}

        {activeTab === 'history' && (
          <SessionHistoryView
            onSelectSession={handleSelectHistorySession}
            onStartNewExam={handleStartNewExam}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 text-center text-xs text-slate-500">
        <div className="max-w-5xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>OPIc Lab · Thi thử nói tiếng Anh 15 câu · Thang tham khảo 1–6</span>
          <span>Bản ghi âm & lịch sử lưu cục bộ trên thiết bị</span>
        </div>
      </footer>

      <LoginPromptModal />
    </div>
  );
}
