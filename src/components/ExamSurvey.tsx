/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Mic,
  Play,
  RotateCcw,
  Sliders,
  Square,
  Volume2,
} from 'lucide-react';
import {
  DifficultyLevel,
  EducationClassOption,
  ExamPlan,
  LivingHousingV2Option,
  Part1WorkAnswer,
  Part2EducationAnswer,
  Part4SelectionsAnswer,
  Part5ConcernId,
  RecentEducationOption,
  SurveyProfile,
  TeacherLevelOption,
  WorkExperienceLevelOption,
  WorkFieldOption,
} from '../types/opic';
import {
  DIFFICULTY_LEVELS,
  PART1_CURRENTLY_WORKING_OPTIONS,
  PART1_CURRENTLY_WORKING_QUESTION,
  PART1_MAIN_QUESTION,
  PART1_MANAGER_OPTIONS,
  PART1_MANAGER_QUESTION,
  PART1_TEACHER_LEVEL_OPTIONS,
  PART1_TEACHER_LEVEL_QUESTION,
  PART1_WORK_EXPERIENCE_OPTIONS,
  PART1_WORK_EXPERIENCE_QUESTION,
  PART1_WORK_FIELD_OPTIONS,
  PART2_CURRENT_CLASS_OPTIONS,
  PART2_CURRENT_CLASS_QUESTION,
  PART2_MAIN_QUESTION,
  PART2_RECENT_EDU_OPTIONS,
  PART2_RECENT_EDU_QUESTION,
  PART2_STUDENT_OPTIONS,
  PART3_LIVING_OPTIONS,
  PART3_MAIN_QUESTION,
  PART4_GROUPS,
  PART4_INSTRUCTION,
  PART4_MIN_TOTAL,
  PART4_NONE_SPORT_ID,
  PART5_CONCERN_OPTIONS,
  PART5_MAIN_QUESTION,
  SURVEY_DESCRIPTION,
  SURVEY_HEADING,
} from '../utils/surveyOptions';
import {
  getRecentQuestionIdsFromIDB,
  getSavedSurveyFromIDB,
  getSavedSurveySync,
  SavedSurveySelection,
  saveSavedSurveyToIDB,
} from '../utils/idbStorage';
import { AudioRecorder } from '../utils/audioRecorder';
import { speechSpeaker } from '../utils/speechSpeaker';
import { useAuth } from '../contexts/AuthContext';
import { WaveformDisplay } from './WaveformDisplay';

interface ExamSurveyProps {
  onPlanStarted: (
    plan: ExamPlan,
    surveyProfile: SurveyProfile,
    timerSeconds: 60 | 90 | 'slot_60_90_120'
  ) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const STEP_LABELS: Array<{ step: WizardStep; shortTitle: string }> = [
  { step: 1, shortTitle: '1. Công việc' },
  { step: 2, shortTitle: '2. Học vấn' },
  { step: 3, shortTitle: '3. Nơi ở' },
  { step: 4, shortTitle: '4. Sở thích' },
  { step: 5, shortTitle: '5. Quan tâm' },
  { step: 6, shortTitle: '6. Độ khó' },
  { step: 7, shortTitle: '7. Thử Micro' },
];

export const ExamSurvey: React.FC<ExamSurveyProps> = ({ onPlanStarted }) => {
  const { user, getAuthHeaders, setQuotaFromServer, openLoginPrompt } = useAuth();
  const ownerKey = user?.uid || 'guest';

  // Fast synchronous hydration if survey already saved
  const initialSyncSaved = useMemo(() => getSavedSurveySync(ownerKey), [ownerKey]);

  const [step, setStep] = useState<WizardStep>(() => (initialSyncSaved ? 7 : 1));
  const [hasSavedSurvey, setHasSavedSurvey] = useState<boolean>(() => Boolean(initialSyncSaved));
  const [highestCompletedStep, setHighestCompletedStep] = useState<number>(() =>
    initialSyncSaved ? 6 : 0
  );

  // Part 1/5 state
  const [part1Work, setPart1Work] = useState<Partial<Part1WorkAnswer>>(
    () => initialSyncSaved?.surveyProfile.part1Work || {}
  );
  // Part 2/5 state
  const [part2Education, setPart2Education] = useState<Partial<Part2EducationAnswer>>(
    () => initialSyncSaved?.surveyProfile.part2Education || {}
  );
  // Part 3/5 state
  const [part3Living, setPart3Living] = useState<LivingHousingV2Option | undefined>(
    () => initialSyncSaved?.surveyProfile.part3Living
  );
  // Part 4/5 state (71 choices across 4 groups, min 6 total)
  const [part4Selections, setPart4Selections] = useState<Part4SelectionsAnswer>(
    () =>
      initialSyncSaved?.surveyProfile.part4Selections || {
        activities: [],
        hobbies: [],
        sports: [],
        travel: [],
      }
  );
  // Part 5/5 state (exact 3)
  const [part5Topics, setPart5Topics] = useState<Part5ConcernId[]>(
    () => initialSyncSaved?.surveyProfile.part5Topics || []
  );

  // Step 6: Difficulty 1-6 (slot-ordered 60 -> 90 -> 120s timers enforced by server plan)
  const [difficulty, setDifficulty] = useState<DifficultyLevel>(
    () => initialSyncSaved?.difficulty || initialSyncSaved?.surveyProfile.difficulty || 4
  );
  const timerSeconds = 'slot_60_90_120' as const;

  const [isStarting, setIsStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Step 7: Mic & Eva Voice Test state
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micPeakObserved, setMicPeakObserved] = useState(0);
  const [micTestError, setMicTestError] = useState('');
  const [micTestAudioUrl, setMicTestAudioUrl] = useState<string | null>(null);
  const [micTestSuccess, setMicTestSuccess] = useState(false);

  const [isTestingEva, setIsTestingEva] = useState(false);
  const [evaTestStatus, setEvaTestStatus] = useState<'idle' | 'playing' | 'ok' | 'error'>('idle');
  const [evaTestMsg, setEvaTestMsg] = useState('');

  const testRecorderRef = useRef<AudioRecorder | null>(null);
  const testStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepNavRef = useRef<Record<number, HTMLButtonElement | null>>({});
  const userEditedSurveyRef = useRef(false);

  const applySavedSelection = (saved: SavedSurveySelection) => {
    const prof = saved.surveyProfile;
    if (prof.part1Work) setPart1Work(prof.part1Work);
    if (prof.part2Education) setPart2Education(prof.part2Education);
    if (prof.part3Living) setPart3Living(prof.part3Living);
    if (prof.part4Selections) setPart4Selections(prof.part4Selections);
    if (Array.isArray(prof.part5Topics)) setPart5Topics(prof.part5Topics);
    setDifficulty(saved.difficulty || prof.difficulty || 4);
    setHasSavedSurvey(true);
    setHighestCompletedStep(6);
    setStep(7);
  };

  // Load saved survey from IndexedDB (especially when Firebase auth finishes resolving user.uid)
  useEffect(() => {
    let active = true;
    getSavedSurveyFromIDB(ownerKey).then((saved) => {
      if (!active || !saved || userEditedSurveyRef.current) return;
      applySavedSelection(saved);
    });
    return () => {
      active = false;
    };
  }, [ownerKey]);

  // Keep active step visible inside horizontal mobile stepper
  useEffect(() => {
    const btn = stepNavRef.current[step];
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [step]);

  const cleanupMicTest = () => {
    if (testStopTimerRef.current) {
      clearTimeout(testStopTimerRef.current);
      testStopTimerRef.current = null;
    }
    if (testRecorderRef.current) {
      testRecorderRef.current.cleanup();
      testRecorderRef.current = null;
    }
    setIsTestingMic(false);
  };

  useEffect(() => {
    return () => {
      cleanupMicTest();
      speechSpeaker.stop();
      if (micTestAudioUrl) {
        URL.revokeObjectURL(micTestAudioUrl);
      }
    };
  }, [micTestAudioUrl]);

  // Parent-change child reset handlers (Part 1)
  const handleSelectWorkField = (field: WorkFieldOption) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    if (field === 'no_work_experience') {
      setPart1Work({ field });
      return;
    }
    setPart1Work((prev) => ({
      field,
      teacherLevel: field === 'teacher_educator' ? prev.teacherLevel : undefined,
      currentlyWorking: undefined,
      workExperience: undefined,
      isManager: undefined,
    }));
  };

  const handleSelectTeacherLevel = (teacherLevel: TeacherLevelOption) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart1Work((prev) => ({
      ...prev,
      field: 'teacher_educator',
      teacherLevel,
      currentlyWorking: undefined,
      workExperience: undefined,
      isManager: undefined,
    }));
  };

  const handleSelectCurrentlyWorking = (currentlyWorking: boolean) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart1Work((prev) => ({
      ...prev,
      currentlyWorking,
      workExperience: currentlyWorking ? prev.workExperience : undefined,
      isManager: currentlyWorking ? prev.isManager : undefined,
    }));
  };

  const handleSelectWorkExperience = (workExperience: WorkExperienceLevelOption) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart1Work((prev) => ({
      ...prev,
      workExperience,
      isManager:
        workExperience === 'first_over_2m' || workExperience === 'experienced'
          ? prev.isManager
          : undefined,
    }));
  };

  // Parent-change child reset handlers (Part 2)
  const handleSelectIsStudent = (isStudent: boolean) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    if (isStudent) {
      setPart2Education((prev) => ({
        isStudent: true,
        currentClassType: prev.isStudent === true ? prev.currentClassType : undefined,
      }));
    } else {
      setPart2Education((prev) => ({
        isStudent: false,
        recentEducationLevel: prev.isStudent === false ? prev.recentEducationLevel : undefined,
      }));
    }
  };

  const handleSelectCurrentClass = (currentClassType: EducationClassOption) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart2Education({ isStudent: true, currentClassType });
  };

  const handleSelectRecentEdu = (recentEducationLevel: RecentEducationOption) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart2Education({ isStudent: false, recentEducationLevel });
  };

  // Part 4 toggling with sport_none mutual exclusivity
  const togglePart4Option = (group: keyof Part4SelectionsAnswer, optionId: string) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart4Selections((prev) => {
      const current = prev[group];
      const exists = current.includes(optionId);

      if (group === 'sports') {
        if (optionId === PART4_NONE_SPORT_ID) {
          return {
            ...prev,
            sports: exists ? [] : [PART4_NONE_SPORT_ID],
          };
        }
        const withoutNone = current.filter((id) => id !== PART4_NONE_SPORT_ID);
        return {
          ...prev,
          sports: exists
            ? withoutNone.filter((id) => id !== optionId)
            : [...withoutNone, optionId],
        };
      }

      return {
        ...prev,
        [group]: exists ? current.filter((id) => id !== optionId) : [...current, optionId],
      };
    });
  };

  const totalPart4Count = useMemo(
    () =>
      part4Selections.activities.length +
      part4Selections.hobbies.length +
      part4Selections.sports.length +
      part4Selections.travel.length,
    [part4Selections]
  );

  // Part 5 toggling (exact 3 max)
  const togglePart5Concern = (concernId: Part5ConcernId) => {
    userEditedSurveyRef.current = true;
    setErrorMessage('');
    setPart5Topics((prev) => {
      if (prev.includes(concernId)) {
        return prev.filter((id) => id !== concernId);
      }
      if (prev.length >= 3) {
        return prev;
      }
      return [...prev, concernId];
    });
  };

  // Step completion checks (Next button enabled ONLY when current visible step is complete)
  const isPart1Complete = useMemo(() => {
    if (!part1Work.field) return false;
    if (part1Work.field === 'no_work_experience') return true;
    if (part1Work.field === 'teacher_educator' && !part1Work.teacherLevel) return false;
    if (typeof part1Work.currentlyWorking !== 'boolean') return false;
    if (part1Work.currentlyWorking === true) {
      if (!part1Work.workExperience) return false;
      if (part1Work.workExperience === 'first_over_2m' || part1Work.workExperience === 'experienced') {
        if (typeof part1Work.isManager !== 'boolean') return false;
      }
    }
    return true;
  }, [part1Work]);

  const isPart2Complete = useMemo(() => {
    if (typeof part2Education.isStudent !== 'boolean') return false;
    if (part2Education.isStudent) return Boolean(part2Education.currentClassType);
    return Boolean(part2Education.recentEducationLevel);
  }, [part2Education]);

  const isPart3Complete = Boolean(part3Living);
  const isPart4Complete =
    totalPart4Count >= PART4_MIN_TOTAL &&
    part4Selections.activities.length >= 1 &&
    part4Selections.hobbies.length >= 1 &&
    part4Selections.sports.length >= 1 &&
    part4Selections.travel.length >= 1;
  const isPart5Complete = part5Topics.length === 3;
  const isAllSurveyPartsComplete =
    isPart1Complete && isPart2Complete && isPart3Complete && isPart4Complete && isPart5Complete;

  const isCurrentStepComplete = useMemo(() => {
    if (step === 1) return isPart1Complete;
    if (step === 2) return isPart2Complete;
    if (step === 3) return isPart3Complete;
    if (step === 4) return isPart4Complete;
    if (step === 5) return isPart5Complete;
    return true;
  }, [step, isPart1Complete, isPart2Complete, isPart3Complete, isPart4Complete, isPart5Complete]);

  const buildSurveyProfile = (recentQuestionIds: string[] = []): SurveyProfile => ({
    surveyVersion: 2,
    part1Work: {
      field: part1Work.field!,
      ...(part1Work.field === 'teacher_educator' && part1Work.teacherLevel
        ? { teacherLevel: part1Work.teacherLevel }
        : {}),
      ...(part1Work.field !== 'no_work_experience'
        ? { currentlyWorking: part1Work.currentlyWorking }
        : {}),
      ...(part1Work.field !== 'no_work_experience' &&
      part1Work.currentlyWorking === true &&
      part1Work.workExperience
        ? { workExperience: part1Work.workExperience }
        : {}),
      ...(part1Work.field !== 'no_work_experience' &&
      part1Work.currentlyWorking === true &&
      (part1Work.workExperience === 'first_over_2m' ||
        part1Work.workExperience === 'experienced') &&
      typeof part1Work.isManager === 'boolean'
        ? { isManager: part1Work.isManager }
        : {}),
    },
    part2Education: {
      isStudent: Boolean(part2Education.isStudent),
      ...(part2Education.isStudent && part2Education.currentClassType
        ? { currentClassType: part2Education.currentClassType }
        : {}),
      ...(!part2Education.isStudent && part2Education.recentEducationLevel
        ? { recentEducationLevel: part2Education.recentEducationLevel }
        : {}),
    },
    part3Living: part3Living!,
    part4Selections,
    part5Topics,
    difficulty,
    timerSeconds,
    recentQuestionIds,
  });

  const handleNextStep = async () => {
    if (!isCurrentStepComplete) return;
    setErrorMessage('');
    const nextStep = (step < 7 ? step + 1 : 7) as WizardStep;
    setHighestCompletedStep((prev) => Math.max(prev, step));

    // When advancing from Difficulty (Step 6) into Mic Check (Step 7), persist survey permanently!
    if (step === 6 && isAllSurveyPartsComplete) {
      const profile = buildSurveyProfile([]);
      await saveSavedSurveyToIDB(ownerKey, profile, difficulty);
      setHasSavedSurvey(true);
    }

    setStep(nextStep);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrevStep = () => {
    cleanupMicTest();
    speechSpeaker.stop();
    setErrorMessage('');
    setStep((s) => (s > 1 ? ((s - 1) as WizardStep) : s));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRedoSurvey = () => {
    userEditedSurveyRef.current = true;
    cleanupMicTest();
    speechSpeaker.stop();
    setErrorMessage('');
    setStep(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isStepCompleted = (itemStep: WizardStep): boolean => {
    if (itemStep === 7) return micTestSuccess || evaTestStatus === 'ok';
    if (hasSavedSurvey && isAllSurveyPartsComplete) return itemStep < step || itemStep <= 6;
    if (itemStep === 1) return isPart1Complete && step > 1;
    if (itemStep === 2) return isPart2Complete && step > 2;
    if (itemStep === 3) return isPart3Complete && step > 3;
    if (itemStep === 4) return isPart4Complete && step > 4;
    if (itemStep === 5) return isPart5Complete && step > 5;
    if (itemStep === 6) return highestCompletedStep >= 6 && step > 6;
    return false;
  };

  const canJumpToStep = (targetStep: WizardStep): boolean => {
    if (targetStep === step) return true;
    if (hasSavedSurvey && isAllSurveyPartsComplete) return true;
    return targetStep <= Math.max(step, highestCompletedStep + 1);
  };

  // Step 7 Mic check handlers
  const handleStartMicTest = async () => {
    if (isTestingMic) return;
    speechSpeaker.unlockAudio();
    setMicTestError('');
    setMicLevel(0);
    setMicPeakObserved(0);

    if (micTestAudioUrl) {
      URL.revokeObjectURL(micTestAudioUrl);
      setMicTestAudioUrl(null);
    }

    const recorder = new AudioRecorder();
    const init = await recorder.initMic();
    if (!init.ok) {
      recorder.cleanup();
      setMicTestError(
        init.errorMessage ||
          'Không thể mở Microphone. Vui lòng cấp quyền Micro trong cài đặt trình duyệt.'
      );
      return;
    }

    testRecorderRef.current = recorder;
    setIsTestingMic(true);

    let peakMax = 0;
    recorder.start((level) => {
      setMicLevel(level);
      if (level > peakMax) {
        peakMax = level;
        setMicPeakObserved(level);
      }
    });

    // Auto-stop after 8 seconds so user doesn't leave mic recording indefinitely
    testStopTimerRef.current = setTimeout(() => {
      void handleStopMicTest();
    }, 8000);
  };

  const handleStopMicTest = async () => {
    if (testStopTimerRef.current) {
      clearTimeout(testStopTimerRef.current);
      testStopTimerRef.current = null;
    }
    const recorder = testRecorderRef.current;
    if (!recorder) {
      setIsTestingMic(false);
      return;
    }
    testRecorderRef.current = null;
    setIsTestingMic(false);
    setMicLevel(0);

    try {
      const res = await recorder.stop();
      const url = URL.createObjectURL(res.blob);
      setMicTestAudioUrl(url);
      setMicTestSuccess(!res.isLikelySilent || res.maxPeak >= 0.01 || res.byteSize > 800);
      if (res.isLikelySilent && res.maxPeak < 0.01) {
        setMicTestError('Chưa nghe rõ âm thanh từ micro. Hãy nói thử gần micro hơn và kiểm tra lại.');
      } else {
        setMicTestError('');
      }
    } catch {
      recorder.cleanup();
    }
  };

  const handleTestEvaVoice = () => {
    speechSpeaker.unlockAudio();
    setIsTestingEva(true);
    setEvaTestStatus('playing');
    setEvaTestMsg('Đang phát giọng Eva...');

    speechSpeaker.speak(
      'Hello! I am Eva, your OPIc interviewer. Whenever you are ready, press start to begin your speaking test.',
      () => {
        setIsTestingEva(true);
        setEvaTestStatus('playing');
        setEvaTestMsg('Eva đang đọc tiếng Anh rõ ràng...');
      },
      () => {
        setIsTestingEva(false);
        setEvaTestStatus('ok');
        setEvaTestMsg('Giọng Eva hoạt động tốt trên thiết bị của bạn.');
      },
      (err) => {
        setIsTestingEva(false);
        setEvaTestStatus('error');
        setEvaTestMsg(err?.message || 'Chưa phát được giọng Eva. Hãy thử bấm lại.');
      },
      {
        sessionKey: 'eva_mic_preview',
        useServerTtsFallback: true,
        onAutoplayBlocked: () => {
          setIsTestingEva(false);
          setEvaTestStatus('error');
          setEvaTestMsg('Trình duyệt đang chặn tự động phát. Hãy bấm lại nút Nghe thử giọng Eva.');
        },
      }
    );
  };

  const handleStartExam = async () => {
    if (isStarting) return;
    if (!isAllSurveyPartsComplete) {
      setErrorMessage('Vui lòng hoàn thành đầy đủ cả 5 phần khảo sát trước khi bắt đầu.');
      setStep(1);
      return;
    }

    // Unlock audio/speech synchronously inside user gesture before navigating to Q1!
    speechSpeaker.unlockAudio();
    cleanupMicTest();
    speechSpeaker.stop();

    setIsStarting(true);
    setErrorMessage('');

    try {
      const recentQuestionIds = await getRecentQuestionIdsFromIDB();
      const surveyProfile = buildSurveyProfile(recentQuestionIds);

      // Always keep latest saved survey persisted
      await saveSavedSurveyToIDB(ownerKey, surveyProfile, difficulty);
      setHasSavedSurvey(true);

      const authHeaders = await getAuthHeaders(false);
      const res = await fetch('/api/exam/generate-plan', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...authHeaders,
        },
        body: JSON.stringify({
          surveyProfile,
          difficulty,
          timerSeconds,
          practiceCapPreference: 'slot_60_90_120',
          recentQuestionIds,
          consentAccepted: true,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data?.quota) {
        setQuotaFromServer(data.quota);
      }

      if (!res.ok) {
        if (data?.errorCode === 'LOGIN_REQUIRED_TRIAL_USED') {
          const msg =
            data?.error ||
            'Thiết bị đã hết lượt dùng thử. Vui lòng đăng nhập bằng Google để tiếp tục.';
          openLoginPrompt(msg);
          setErrorMessage(msg);
          return;
        }
        throw new Error(data.error || 'Không thể khởi tạo bài thi lúc này.');
      }

      onPlanStarted(data.session.plan, surveyProfile, timerSeconds);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Không thể kết nối máy chủ để bắt đầu bài thi.');
    } finally {
      setIsStarting(false);
    }
  };

  const workFieldLabel =
    PART1_WORK_FIELD_OPTIONS.find((o) => o.id === part1Work.field)?.label || 'Chưa chọn';
  const livingLabel =
    PART3_LIVING_OPTIONS.find((o) => o.id === part3Living)?.label || 'Chưa chọn';

  return (
    <div>
      {/* Sticky Fixed Top Arrow Stepper */}
      <div className="sticky top-[53px] z-30 bg-slate-50/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
          <nav
            aria-label="Tiến trình thiết lập bài thi"
            className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5 flex-1 min-w-0"
          >
            {STEP_LABELS.map((item, idx) => {
              const isActive = step === item.step;
              const isDone = !isActive && isStepCompleted(item.step);
              const allowed = canJumpToStep(item.step);

              return (
                <React.Fragment key={item.step}>
                  <button
                    ref={(el) => {
                      stepNavRef.current[item.step] = el;
                    }}
                    type="button"
                    disabled={!allowed}
                    onClick={() => {
                      if (!allowed) return;
                      cleanupMicTest();
                      speechSpeaker.stop();
                      setErrorMessage('');
                      setStep(item.step);
                    }}
                    className={`shrink-0 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                      isActive
                        ? 'bg-violet-700 border-violet-700 text-white shadow-xs'
                        : isDone
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                        : allowed
                        ? 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                        : 'bg-white/60 border-slate-200/70 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    {isDone && <Check className="w-3.5 h-3.5 text-emerald-700 stroke-[2.5]" />}
                    <span>{item.shortTitle}</span>
                  </button>

                  {idx < STEP_LABELS.length - 1 && (
                    <ChevronRight
                      className={`w-4 h-4 shrink-0 ${
                        isDone
                          ? 'text-emerald-600'
                          : isActive
                          ? 'text-violet-600'
                          : 'text-slate-300'
                      }`}
                      aria-hidden="true"
                    />
                  )}
                </React.Fragment>
              );
            })}
          </nav>

          {(hasSavedSurvey || step === 7) && (
            <button
              type="button"
              onClick={handleRedoSurvey}
              className="shrink-0 px-3 py-1.5 rounded-lg border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Chọn lại Survey</span>
            </button>
          )}
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-7 space-y-6">
        {/* Header Banner with Eva (compact when already on Step 7 Mic Test) */}
        {step !== 7 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row items-center sm:items-start gap-5 sm:gap-6">
            <div className="w-[152px] h-[152px] md:w-[200px] md:h-[200px] aspect-square shrink-0 rounded-2xl overflow-hidden border border-violet-200 bg-slate-100">
              <img
                src="/assets/eva.png"
                alt="Eva – người phỏng vấn"
                referrerPolicy="no-referrer"
                loading="eager"
                decoding="async"
                className="w-full h-full object-cover object-top"
              />
            </div>

            <div className="text-center sm:text-left">
              <p className="text-xs font-semibold text-violet-700">
                OPIc Lab · Phỏng vấn nói tiếng Anh cùng Eva
              </p>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 mt-1">
                {SURVEY_HEADING}
              </h1>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed max-w-xl">
                {SURVEY_DESCRIPTION} Khảo sát sẽ được lưu tự động cho những lần thi sau; bạn chỉ cần chọn lại khi bấm nút &ldquo;Chọn lại Survey&rdquo;.
              </p>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row items-center sm:items-start justify-between gap-5">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 sm:w-20 sm:h-20 aspect-square shrink-0 rounded-xl overflow-hidden border border-violet-200 bg-slate-100">
                <img
                  src="/assets/eva.png"
                  alt="Eva – người phỏng vấn"
                  referrerPolicy="no-referrer"
                  loading="eager"
                  decoding="async"
                  className="w-full h-full object-cover object-top"
                />
              </div>
              <div>
                <p className="text-xs font-semibold text-emerald-700">
                  Bước cuối trước khi vào phòng thi
                </p>
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 mt-0.5">
                  Thử Micro &amp; Giọng Eva
                </h1>
                <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                  Survey và độ khó của bạn đã được lưu sẵn. Kiểm tra micro và loa bên dưới rồi bấm Bắt đầu bài thi.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleRedoSurvey}
              className="shrink-0 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-bold flex items-center gap-2 transition-colors"
            >
              <RotateCcw className="w-4 h-4 text-violet-700" />
              <span>Chọn lại Survey</span>
            </button>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-sm text-rose-800"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* STEP 1: PART 1/5 — Lĩnh vực công việc */}
        {step === 1 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-6">
            <div>
              <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Phần 1/5</p>
              <h2 className="text-lg font-bold text-slate-900 mt-1">{PART1_MAIN_QUESTION}</h2>
            </div>

            <div className="space-y-2.5">
              {PART1_WORK_FIELD_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                    part1Work.field === opt.id
                      ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                      : 'border-slate-200 hover:border-slate-300 text-slate-800'
                  }`}
                >
                  <input
                    type="radio"
                    name="part1_field"
                    checked={part1Work.field === opt.id}
                    onChange={() => handleSelectWorkField(opt.id)}
                    className="text-violet-700 focus:ring-violet-600"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>

            {part1Work.field === 'teacher_educator' && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <h3 className="text-base font-bold text-slate-900">{PART1_TEACHER_LEVEL_QUESTION}</h3>
                <div className="space-y-2">
                  {PART1_TEACHER_LEVEL_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                        part1Work.teacherLevel === opt.id
                          ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                          : 'border-slate-200 hover:border-slate-300 text-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="part1_teacher_level"
                        checked={part1Work.teacherLevel === opt.id}
                        onChange={() => handleSelectTeacherLevel(opt.id)}
                        className="text-violet-700 focus:ring-violet-600"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {part1Work.field &&
              part1Work.field !== 'no_work_experience' &&
              (part1Work.field !== 'teacher_educator' || Boolean(part1Work.teacherLevel)) && (
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <h3 className="text-base font-bold text-slate-900">
                    {PART1_CURRENTLY_WORKING_QUESTION}
                  </h3>
                  <div className="grid sm:grid-cols-2 gap-2.5">
                    {PART1_CURRENTLY_WORKING_OPTIONS.map((opt) => (
                      <label
                        key={String(opt.value)}
                        className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                          part1Work.currentlyWorking === opt.value
                            ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                            : 'border-slate-200 hover:border-slate-300 text-slate-800'
                        }`}
                      >
                        <input
                          type="radio"
                          name="part1_currently_working"
                          checked={part1Work.currentlyWorking === opt.value}
                          onChange={() => handleSelectCurrentlyWorking(opt.value)}
                          className="text-violet-700 focus:ring-violet-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

            {part1Work.field &&
              part1Work.field !== 'no_work_experience' &&
              part1Work.currentlyWorking === true && (
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <h3 className="text-base font-bold text-slate-900">
                    {PART1_WORK_EXPERIENCE_QUESTION}
                  </h3>
                  <div className="space-y-2">
                    {PART1_WORK_EXPERIENCE_OPTIONS.map((opt) => (
                      <label
                        key={opt.id}
                        className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                          part1Work.workExperience === opt.id
                            ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                            : 'border-slate-200 hover:border-slate-300 text-slate-800'
                        }`}
                      >
                        <input
                          type="radio"
                          name="part1_work_experience"
                          checked={part1Work.workExperience === opt.id}
                          onChange={() => handleSelectWorkExperience(opt.id)}
                          className="text-violet-700 focus:ring-violet-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

            {part1Work.field &&
              part1Work.field !== 'no_work_experience' &&
              part1Work.currentlyWorking === true &&
              (part1Work.workExperience === 'first_over_2m' || part1Work.workExperience === 'experienced') && (
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <h3 className="text-base font-bold text-slate-900">
                    {PART1_MANAGER_QUESTION}
                  </h3>
                  <div className="grid sm:grid-cols-2 gap-2.5">
                    {PART1_MANAGER_OPTIONS.map((opt) => (
                      <label
                        key={String(opt.value)}
                        className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                          part1Work.isManager === opt.value
                            ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                            : 'border-slate-200 hover:border-slate-300 text-slate-800'
                        }`}
                      >
                        <input
                          type="radio"
                          name="part1_is_manager"
                          checked={part1Work.isManager === opt.value}
                          onChange={() => {
                            userEditedSurveyRef.current = true;
                            setErrorMessage('');
                            setPart1Work((prev) => ({ ...prev, isManager: opt.value }));
                          }}
                          className="text-violet-700 focus:ring-violet-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
          </section>
        )}

        {/* STEP 2: PART 2/5 — Học tập */}
        {step === 2 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-6">
            <div>
              <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Phần 2/5</p>
              <h2 className="text-lg font-bold text-slate-900 mt-1">{PART2_MAIN_QUESTION}</h2>
            </div>

            <div className="space-y-2.5">
              {PART2_STUDENT_OPTIONS.map((opt) => (
                <label
                  key={String(opt.value)}
                  className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                    part2Education.isStudent === opt.value
                      ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                      : 'border-slate-200 hover:border-slate-300 text-slate-800'
                  }`}
                >
                  <input
                    type="radio"
                    name="part2_is_student"
                    checked={part2Education.isStudent === opt.value}
                    onChange={() => handleSelectIsStudent(opt.value)}
                    className="text-violet-700 focus:ring-violet-600"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>

            {part2Education.isStudent === true && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <h3 className="text-base font-bold text-slate-900">
                  {PART2_CURRENT_CLASS_QUESTION}
                </h3>
                <div className="space-y-2">
                  {PART2_CURRENT_CLASS_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                        part2Education.currentClassType === opt.id
                          ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                          : 'border-slate-200 hover:border-slate-300 text-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="part2_current_class"
                        checked={part2Education.currentClassType === opt.id}
                        onChange={() => handleSelectCurrentClass(opt.id)}
                        className="text-violet-700 focus:ring-violet-600"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {part2Education.isStudent === false && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <h3 className="text-base font-bold text-slate-900">
                  {PART2_RECENT_EDU_QUESTION}
                </h3>
                <div className="space-y-2">
                  {PART2_RECENT_EDU_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                        part2Education.recentEducationLevel === opt.id
                          ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                          : 'border-slate-200 hover:border-slate-300 text-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="part2_recent_edu"
                        checked={part2Education.recentEducationLevel === opt.id}
                        onChange={() => handleSelectRecentEdu(opt.id)}
                        className="text-violet-700 focus:ring-violet-600"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* STEP 3: PART 3/5 — Nơi ở */}
        {step === 3 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
            <div>
              <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Phần 3/5</p>
              <h2 className="text-lg font-bold text-slate-900 mt-1">{PART3_MAIN_QUESTION}</h2>
            </div>

            <div className="space-y-2.5">
              {PART3_LIVING_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors text-sm ${
                    part3Living === opt.id
                      ? 'border-violet-700 bg-violet-50/70 text-violet-950 font-semibold'
                      : 'border-slate-200 hover:border-slate-300 text-slate-800'
                  }`}
                >
                  <input
                    type="radio"
                    name="part3_living"
                    checked={part3Living === opt.id}
                    onChange={() => {
                      userEditedSurveyRef.current = true;
                      setErrorMessage('');
                      setPart3Living(opt.id);
                    }}
                    className="text-violet-700 focus:ring-violet-600"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </section>
        )}

        {/* STEP 4: PART 4/5 — 71 lựa chọn theo 4 nhóm (tổng >= 6) */}
        {step === 4 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Phần 4/5</p>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 mt-1">
                  {PART4_INSTRUCTION}
                </h2>
              </div>
              <span
                className={`text-sm font-bold font-mono ${
                  isPart4Complete ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                Đã chọn {totalPart4Count} mục (tối thiểu {PART4_MIN_TOTAL})
              </span>
            </div>

            <div className="space-y-7">
              {PART4_GROUPS.map((group) => {
                const selectedInGroup = part4Selections[group.id];
                return (
                  <div key={group.id} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <h3 className="text-sm sm:text-base font-bold text-slate-900">
                        {group.question}
                      </h3>
                      {selectedInGroup.length === 0 && (
                        <span className="text-xs font-semibold text-rose-600">Vui lòng chọn ít nhất 1 mục.</span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                      {group.options.map((opt) => {
                        const active = selectedInGroup.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => togglePart4Option(group.id, opt.id)}
                            aria-pressed={active}
                            className={`p-3 rounded-xl border text-left text-xs sm:text-sm transition-colors flex items-start gap-2.5 ${
                              active
                                ? 'border-violet-700 bg-violet-50 text-violet-950 font-semibold'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded border mt-0.5 flex items-center justify-center shrink-0 ${
                                active
                                  ? 'bg-violet-700 border-violet-700 text-white'
                                  : 'border-slate-300'
                              }`}
                            >
                              {active && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <span className="leading-snug">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* STEP 5: PART 5/5 — Chọn đúng 3 chủ đề quan tâm */}
        {step === 5 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Phần 5/5</p>
                <h2 className="text-lg font-bold text-slate-900 mt-1">{PART5_MAIN_QUESTION}</h2>
              </div>
              <span
                className={`text-sm font-bold font-mono ${
                  isPart5Complete ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                Đã chọn {part5Topics.length}/3 mục
              </span>
            </div>

            <div className="space-y-2.5">
              {PART5_CONCERN_OPTIONS.map((opt) => {
                const active = part5Topics.includes(opt.id);
                const disabledAdd = !active && part5Topics.length >= 3;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabledAdd}
                    onClick={() => togglePart5Concern(opt.id)}
                    aria-pressed={active}
                    className={`w-full p-3.5 rounded-xl border text-left text-sm transition-colors flex items-center gap-3 ${
                      active
                        ? 'border-violet-700 bg-violet-50 text-violet-950 font-semibold'
                        : disabledAdd
                        ? 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                        : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        active
                          ? 'bg-violet-700 border-violet-700 text-white'
                          : 'border-slate-300'
                      }`}
                    >
                      {active && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* STEP 6: Difficulty 1-6 */}
        {step === 6 && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2 text-base font-bold text-slate-900">
              <Sliders className="w-4 h-4 text-violet-700" />
              <h2>Chọn độ khó bài thi (1–6)</h2>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {DIFFICULTY_LEVELS.map((d) => {
                const selected = difficulty === d.level;
                return (
                  <button
                    key={d.level}
                    type="button"
                    onClick={() => {
                      userEditedSurveyRef.current = true;
                      setDifficulty(d.level);
                    }}
                    aria-pressed={selected}
                    className={`p-4 rounded-xl border text-left transition-all flex flex-col justify-between ${
                      selected
                        ? 'border-violet-700 bg-violet-50/80 shadow-xs ring-1 ring-violet-700'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-bold text-violet-700 uppercase tracking-wide">
                          {d.label}
                        </span>
                        {selected && <Check className="w-4 h-4 text-violet-700" />}
                      </div>
                      <div className="text-sm font-bold text-slate-900 mb-1.5">{d.title}</div>
                      <p className="text-xs text-slate-600 leading-relaxed">{d.description}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* STEP 7: Mic & Eva Voice Check + Saved Survey Summary */}
        {step === 7 && (
          <div className="space-y-5">
            {/* Saved Survey Summary Card */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Cấu hình Survey &amp; Độ khó đã lưu</span>
                </h2>
                <span className="text-xs font-bold text-violet-800 bg-violet-50 border border-violet-200 px-2.5 py-1 rounded-lg">
                  Độ khó: Mức {difficulty}/6
                </span>
              </div>

              <div className="grid sm:grid-cols-3 gap-3 text-xs sm:text-sm">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <div className="text-xs text-slate-500 font-medium">Nghề nghiệp &amp; Học vấn</div>
                  <div className="font-semibold text-slate-800 mt-0.5 line-clamp-2">
                    {workFieldLabel} · {part2Education.isStudent ? 'Đang đi học' : 'Không đi học'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <div className="text-xs text-slate-500 font-medium">Nơi ở &amp; Sở thích</div>
                  <div className="font-semibold text-slate-800 mt-0.5 line-clamp-2">
                    {livingLabel} · {totalPart4Count} lựa chọn
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <div className="text-xs text-slate-500 font-medium">Chủ đề quan tâm</div>
                  <div className="font-semibold text-slate-800 mt-0.5 line-clamp-2">
                    Đã chọn {part5Topics.length}/3 nhóm câu hỏi
                  </div>
                </div>
              </div>
            </section>

            {/* Interactive Mic & Eva Speaker Verification */}
            <div className="grid md:grid-cols-2 gap-5">
              {/* Mic Check Card */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <Mic className="w-4 h-4 text-emerald-600" />
                    <span>Kiểm tra Microphone</span>
                  </h2>
                  {micTestSuccess && (
                    <span className="text-xs font-bold text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Micro ổn định</span>
                    </span>
                  )}
                </div>

                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  Nói thử một câu tiếng Anh bất kỳ (tối đa 8 giây) để kiểm tra âm lượng thu và nghe lại bản ghi.
                </p>

                {isTestingMic && (
                  <div className="space-y-2">
                    <WaveformDisplay liveLevel={micLevel} isRecording={true} />
                    <div className="flex items-center justify-between text-xs font-medium text-emerald-700">
                      <span>Đang thu thử... Hãy nói vào micro</span>
                      <span className="font-mono tabular-nums">
                        {micPeakObserved > 0.03 ? 'Tín hiệu rõ' : 'Đang lắng nghe...'}
                      </span>
                    </div>
                  </div>
                )}

                {micTestError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                    <span>{micTestError}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5">
                  {!isTestingMic ? (
                    <button
                      type="button"
                      onClick={handleStartMicTest}
                      className="px-4 py-2.5 bg-violet-700 hover:bg-violet-800 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors inline-flex items-center gap-2"
                    >
                      <Mic className="w-4 h-4" />
                      <span>{micTestAudioUrl ? 'Thử lại Micro' : 'Bắt đầu thử Micro'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStopMicTest}
                      className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors inline-flex items-center gap-2"
                    >
                      <Square className="w-3.5 h-3.5 fill-white" />
                      <span>Dừng &amp; Nghe lại</span>
                    </button>
                  )}
                </div>

                {micTestAudioUrl && !isTestingMic && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <p className="text-xs font-semibold text-slate-700">Nghe lại giọng thu của bạn:</p>
                    <audio controls src={micTestAudioUrl} className="w-full h-9" />
                  </div>
                )}
              </section>

              {/* Eva Voice Check Card */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <Volume2 className="w-4 h-4 text-violet-700" />
                      <span>Kiểm tra giọng đọc Eva</span>
                    </h2>
                    {evaTestStatus === 'ok' && (
                      <span className="text-xs font-bold text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Loa sẵn sàng</span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                    Bấm nghe thử để mở khóa âm thanh trên điện thoại/trình duyệt và đảm bảo bạn nghe rõ câu hỏi tiếng Anh từ Eva.
                  </p>

                  {evaTestMsg && (
                    <div
                      role="status"
                      className={`p-3 rounded-xl border text-xs font-medium ${
                        evaTestStatus === 'error'
                          ? 'bg-amber-50 border-amber-200 text-amber-900'
                          : evaTestStatus === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-violet-50 border-violet-200 text-violet-900'
                      }`}
                    >
                      {evaTestMsg}
                    </div>
                  )}
                </div>

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleTestEvaVoice}
                    disabled={isTestingEva}
                    className="px-4 py-2.5 bg-violet-50 hover:bg-violet-100 text-violet-800 border border-violet-200 text-xs sm:text-sm font-bold rounded-xl transition-colors inline-flex items-center gap-2 disabled:opacity-60"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span>{isTestingEva ? 'Eva đang nói...' : 'Nghe thử giọng Eva'}</span>
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* Wizard Navigation Bar */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {step > 1 && (
              <button
                type="button"
                onClick={handlePrevStep}
                disabled={isStarting}
                className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Quay lại</span>
              </button>
            )}
            {step === 7 && (
              <p className="text-xs text-slate-600 leading-relaxed max-w-md">
                Mỗi câu trả lời sẽ được phiên âm nguyên văn &amp; chấm điểm AI tự động ở nền ngay khi bạn chuyển câu.
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2.5">
            {step < 7 ? (
              <button
                type="button"
                onClick={handleNextStep}
                disabled={!isCurrentStepComplete}
                className="px-6 py-2.5 bg-violet-700 hover:bg-violet-800 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-sm font-bold rounded-xl transition-colors flex items-center gap-2"
              >
                <span>{step === 6 ? 'Tiếp theo: Thử Micro' : 'Tiếp theo'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartExam}
                disabled={isStarting}
                className="px-7 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 disabled:opacity-60"
              >
                <Play className="w-4 h-4 fill-white" />
                <span>{isStarting ? 'Đang tạo đề 15 câu...' : 'Bắt đầu bài thi (15 câu)'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
