/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Volume2,
  Mic,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Clock,
  SkipForward,
} from 'lucide-react';
import { ExamPlan, ExamItem, AnswerRecord } from '../types/opic';
import { EVA_VOICE_UNAVAILABLE_MSG, speechSpeaker } from '../utils/speechSpeaker';
import { AudioRecorder, RecordedAudioResult } from '../utils/audioRecorder';
import { saveAudioToIDB } from '../utils/idbStorage';
import { backgroundGrader } from '../utils/backgroundGrader';
import { getBlindExamSlotLabel } from '../utils/examDisplay';
import { useAuth } from '../contexts/AuthContext';
import { WaveformDisplay } from './WaveformDisplay';

interface ExamRoomProps {
  plan: ExamPlan;
  initialAnswers: Record<number, AnswerRecord>;
  onAnswersChange?: (answers: Record<number, AnswerRecord>) => void;
  onFinishExam: (answers: Record<number, AnswerRecord>) => void;
}

function getStartingQuestionIndex(
  plan: ExamPlan,
  initialAnswers: Record<number, AnswerRecord>
): number {
  const idx = plan.items.findIndex((it) => !initialAnswers[it.qNumber]);
  if (idx === -1) return Math.max(0, plan.items.length - 1);
  return idx;
}

export const ExamRoom: React.FC<ExamRoomProps> = ({
  plan,
  initialAnswers,
  onAnswersChange,
  onFinishExam,
}) => {
  const { getAuthHeaders } = useAuth();
  const [currentIndex, setCurrentIndex] = useState<number>(() =>
    getStartingQuestionIndex(plan, initialAnswers)
  );
  const currentItem: ExamItem = plan.items[currentIndex];

  // Question audio playback (max 2 plays, locked female voice for entire session)
  const [isPreparingSpeech, setIsPreparingSpeech] = useState(false);
  const [isPlayingSpeech, setIsPlayingSpeech] = useState(false);
  const [playsCount, setPlaysCount] = useState(0);
  const [evaVoiceUnavailable, setEvaVoiceUnavailable] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [showReplayCountdown, setShowReplayCountdown] = useState(false);
  const [replayCountdownSeconds, setReplayCountdownSeconds] = useState(3);

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [isFinalizingAudio, setIsFinalizingAudio] = useState(false);
  const [recordingSecondsLeft, setRecordingSecondsLeft] = useState(
    currentItem.practiceCapSeconds
  );
  const [liveAudioLevel, setLiveAudioLevel] = useState(0);

  // Answers
  const [answers, setAnswers] = useState<Record<number, AnswerRecord>>(initialAnswers);
  const answersRef = useRef<Record<number, AnswerRecord>>(initialAnswers);
  const currentAnswer = answers[currentItem.qNumber];

  const [errorMessage, setErrorMessage] = useState('');
  const [micDeniedState, setMicDeniedState] = useState(false);

  // Refs for race-safe cleanup & wall-clock deadlines
  const recorderRef = useRef<AudioRecorder | null>(null);
  const replayIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const replayDeadlineRef = useRef<number>(0);
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingDeadlineRef = useRef<number>(0);
  const isCancelledRef = useRef(false);
  const recordingStartedRef = useRef(false);
  const stopLockRef = useRef(false);
  const finishTriggeredRef = useRef(false);

  const commitAnswers = (next: Record<number, AnswerRecord>) => {
    answersRef.current = next;
    setAnswers(next);
    if (onAnswersChange) {
      onAnswersChange(next);
    }
  };

  const cleanupCurrentQuestionMedia = () => {
    speechSpeaker.stop();
    if (replayIntervalRef.current) {
      clearInterval(replayIntervalRef.current);
      replayIntervalRef.current = null;
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    if (recorderRef.current) {
      recorderRef.current.cleanup();
      recorderRef.current = null;
    }
  };

  // Lock/reset Eva's female English voice once per exam session
  useEffect(() => {
    speechSpeaker.resetSessionVoice(plan.id);
    setEvaVoiceUnavailable(false);
  }, [plan.id]);

  // Silently prefetch next question's Eva audio while learner is recording current question
  useEffect(() => {
    if (!isRecording) return;
    const nextItem = plan.items[currentIndex + 1];
    if (!nextItem) return;
    if (speechSpeaker.getLockedPlaybackMode() === 'web_speech') return;
    if (speechSpeaker.hasCachedServerTts(nextItem.question.question)) return;

    const timer = setTimeout(() => {
      if (!isCancelledRef.current) {
        void speechSpeaker.prefetchServerTts(nextItem.question.question);
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [isRecording, currentIndex, plan]);

  useEffect(() => {
    return () => {
      isCancelledRef.current = true;
      cleanupCurrentQuestionMedia();
    };
  }, []);

  // Re-sync wall-clock timers if browser tab returns from background
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (isRecording && recordingDeadlineRef.current > 0) {
          const rem = Math.max(
            0,
            Math.ceil((recordingDeadlineRef.current - Date.now()) / 1000)
          );
          setRecordingSecondsLeft(rem);
          if (rem <= 0) {
            stopSaveAndAdvance();
          }
        }
        if (showReplayCountdown && replayDeadlineRef.current > 0) {
          const rem = Math.max(
            0,
            Math.ceil((replayDeadlineRef.current - Date.now()) / 1000)
          );
          setReplayCountdownSeconds(rem);
          if (rem <= 0) {
            if (replayIntervalRef.current) {
              clearInterval(replayIntervalRef.current);
              replayIntervalRef.current = null;
            }
            setShowReplayCountdown(false);
            startRecordingFlow();
          }
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isRecording, showReplayCountdown]);

  const advanceAfterSaved = (updatedAnswers: Record<number, AnswerRecord>) => {
    if (isCancelledRef.current) return;
    cleanupCurrentQuestionMedia();
    if (currentIndex < 14) {
      setCurrentIndex(currentIndex + 1);
    } else {
      if (finishTriggeredRef.current) return;
      finishTriggeredRef.current = true;
      onFinishExam(updatedAnswers);
    }
  };

  // Initialize each question automatically
  useEffect(() => {
    isCancelledRef.current = false;
    recordingStartedRef.current = false;
    stopLockRef.current = false;
    setErrorMessage('');
    setMicDeniedState(false);
    setShowReplayCountdown(false);
    setReplayCountdownSeconds(3);
    setPlaysCount(0);
    setIsPreparingSpeech(false);
    setIsPlayingSpeech(false);
    setAutoplayBlocked(false);
    setIsRecording(false);
    setIsFinalizingAudio(false);
    setLiveAudioLevel(0);
    setRecordingSecondsLeft(currentItem.practiceCapSeconds);

    cleanupCurrentQuestionMedia();

    if (answersRef.current[currentItem.qNumber]) {
      const nextTimer = setTimeout(() => {
        if (!isCancelledRef.current) advanceAfterSaved(answersRef.current);
      }, 300);
      return () => {
        clearTimeout(nextTimer);
      };
    }

    const playTimer = setTimeout(() => {
      if (!isCancelledRef.current) {
        playQuestionSpeech(1);
      }
    }, 350);

    return () => {
      isCancelledRef.current = true;
      clearTimeout(playTimer);
      cleanupCurrentQuestionMedia();
    };
  }, [currentIndex]);

  const playQuestionSpeech = (attemptNumber: 1 | 2) => {
    if (isCancelledRef.current || attemptNumber > 2) return;

    setPlaysCount(attemptNumber);
    setIsPreparingSpeech(true);
    setIsPlayingSpeech(false);
    setAutoplayBlocked(false);
    setEvaVoiceUnavailable(false);
    setShowReplayCountdown(false);
    if (replayIntervalRef.current) {
      clearInterval(replayIntervalRef.current);
      replayIntervalRef.current = null;
    }

    const questionText = currentItem.question.question;

    const ok = speechSpeaker.speak(
      questionText,
      () => {
        if (!isCancelledRef.current) {
          setIsPreparingSpeech(false);
          setIsPlayingSpeech(true);
          setAutoplayBlocked(false);
          setEvaVoiceUnavailable(false);
        }
      },
      () => {
        if (isCancelledRef.current) return;
        setIsPreparingSpeech(false);
        setIsPlayingSpeech(false);
        setAutoplayBlocked(false);
        if (attemptNumber === 1) {
          startReplayCountdown();
        } else {
          startRecordingFlow();
        }
      },
      () => {
        if (isCancelledRef.current) return;
        setIsPreparingSpeech(false);
        setIsPlayingSpeech(false);
        setEvaVoiceUnavailable(true);
        // Never use male/default fallback voice; keep exam moving into recording cleanly
        startRecordingFlow();
      },
      {
        sessionKey: plan.id,
        useServerTtsFallback: true,
        onAutoplayBlocked: () => {
          if (isCancelledRef.current) return;
          setIsPreparingSpeech(false);
          setIsPlayingSpeech(false);
          setAutoplayBlocked(true);
        },
      }
    );

    if (!ok && !isCancelledRef.current) {
      setIsPreparingSpeech(false);
      setIsPlayingSpeech(false);
      setEvaVoiceUnavailable(true);
      startRecordingFlow();
    }
  };

  const startReplayCountdown = () => {
    if (isCancelledRef.current) return;
    setShowReplayCountdown(true);
    setReplayCountdownSeconds(3);
    replayDeadlineRef.current = Date.now() + 3000;

    if (replayIntervalRef.current) clearInterval(replayIntervalRef.current);

    replayIntervalRef.current = setInterval(() => {
      if (isCancelledRef.current) {
        if (replayIntervalRef.current) clearInterval(replayIntervalRef.current);
        return;
      }

      const rem = Math.max(
        0,
        Math.ceil((replayDeadlineRef.current - Date.now()) / 1000)
      );
      setReplayCountdownSeconds(rem);

      if (rem <= 0) {
        if (replayIntervalRef.current) {
          clearInterval(replayIntervalRef.current);
          replayIntervalRef.current = null;
        }
        setShowReplayCountdown(false);
        startRecordingFlow();
      }
    }, 200);
  };

  const handleRequestReplay = () => {
    if (playsCount >= 2 || isRecording || isFinalizingAudio || evaVoiceUnavailable) return;

    speechSpeaker.unlockAudio();
    if (replayIntervalRef.current) {
      clearInterval(replayIntervalRef.current);
      replayIntervalRef.current = null;
    }
    setShowReplayCountdown(false);
    playQuestionSpeech(2);
  };

  const handleManualPlayAfterAutoplayBlock = () => {
    speechSpeaker.unlockAudio();
    setAutoplayBlocked(false);
    playQuestionSpeech(playsCount >= 2 ? 2 : 1);
  };

  const startRecordingFlow = async () => {
    if (isCancelledRef.current || recordingStartedRef.current) return;
    if (answersRef.current[currentItem.qNumber]) return;
    recordingStartedRef.current = true;
    stopLockRef.current = false;
    setAutoplayBlocked(false);

    setErrorMessage('');
    setMicDeniedState(false);
    setShowReplayCountdown(false);
    setIsPreparingSpeech(false);
    setIsPlayingSpeech(false);
    speechSpeaker.stop();

    const recorder = new AudioRecorder();
    const micRes = await recorder.initMic();
    if (!micRes.ok) {
      recorder.cleanup();
      setErrorMessage(
        micRes.errorMessage ||
          'Trình duyệt chưa được cấp quyền Microphone. Vui lòng bật quyền Micro rồi nhấn thử lại.'
      );
      setMicDeniedState(true);
      recordingStartedRef.current = false;
      return;
    }

    if (isCancelledRef.current) {
      recorder.cleanup();
      return;
    }

    const capSeconds = currentItem.practiceCapSeconds || 90;
    recorderRef.current = recorder;
    setIsRecording(true);
    setRecordingSecondsLeft(capSeconds);
    recordingDeadlineRef.current = Date.now() + capSeconds * 1000;

    recorder.start((level) => {
      setLiveAudioLevel(level);
    });

    if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
    recordingIntervalRef.current = setInterval(() => {
      if (isCancelledRef.current) {
        if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
        return;
      }

      const rem = Math.max(
        0,
        Math.ceil((recordingDeadlineRef.current - Date.now()) / 1000)
      );
      setRecordingSecondsLeft(rem);

      if (rem <= 0) {
        if (recordingIntervalRef.current) {
          clearInterval(recordingIntervalRef.current);
          recordingIntervalRef.current = null;
        }
        stopSaveAndAdvance();
      }
    }, 200);
  };

  // Stop recording ONCE, persist blob + record in IndexedDB, and advance automatically
  const stopSaveAndAdvance = async () => {
    if (stopLockRef.current || !recorderRef.current) return;
    stopLockRef.current = true;
    speechSpeaker.unlockAudio();

    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }

    setIsRecording(false);
    setIsFinalizingAudio(true);
    const recorder = recorderRef.current;
    recorderRef.current = null;

    try {
      const result: RecordedAudioResult = await recorder.stop();
      await saveAudioToIDB(plan.id, currentItem.qNumber, result.blob, result.hash);

      const recordingId = `rec_q${currentItem.qNumber}_${Date.now()}`;
      const localStatus = result.isLikelySilent ? 'silent_local' : 'recorded_local';

      const answerRecord: AnswerRecord = {
        qNumber: currentItem.qNumber,
        questionId: currentItem.question.id,
        recordingId,
        audioBlob: result.blob,
        audioContentHash: result.hash,
        audioMimeType: result.mimeType,
        durationMs: result.durationMs,
        byteSize: result.byteSize,
        isLikelySilent: result.isLikelySilent,
        recordedAt: new Date().toISOString(),
        waveformPeaks: result.peaks,
        transcription: {
          status: localStatus,
          text: '',
        },
      };

      const nextAnswers = {
        ...answersRef.current,
        [currentItem.qNumber]: answerRecord,
      };
      commitAnswers(nextAnswers);

      // Enqueue single-worker background processing AFTER IDB persistence, never blocking next question
      const timerMode = plan.surveyProfile?.timerSeconds;
      const capPref =
        timerMode === 60 ? '60s' : timerMode === 90 ? '90s' : 'slot_60_90_120';
      backgroundGrader.enqueueQuestion({
        localExamId: plan.id,
        plan,
        qNumber: currentItem.qNumber,
        questionId: currentItem.question.id,
        recordingId,
        blob: result.blob,
        mimeType: result.mimeType,
        durationMs: result.durationMs,
        byteSize: result.byteSize,
        isLikelySilent: result.isLikelySilent,
        waveformPeaks: result.peaks,
        audioContentHash: result.hash,
        practiceCapPreference: capPref,
        getExtraHeaders: () => getAuthHeaders(false),
      });

      setIsFinalizingAudio(false);
      advanceAfterSaved(nextAnswers);
    } catch (err: any) {
      console.error('Error stopping recording:', err);
      setIsFinalizingAudio(false);
      stopLockRef.current = false;
      setErrorMessage(
        'Không thể lưu bản thu vừa rồi trên thiết bị. Bạn có thể thử ghi lại hoặc bỏ qua câu này.'
      );
      setMicDeniedState(true);
    }
  };

  // Save explicit no_audio status and advance when learner skips due to mic issue
  const handleSkipWithoutAudio = () => {
    if (answersRef.current[currentItem.qNumber]) return;
    cleanupCurrentQuestionMedia();
    setIsRecording(false);

    const skippedRecord: AnswerRecord = {
      qNumber: currentItem.qNumber,
      questionId: currentItem.question.id,
      recordingId: `noaudio_q${currentItem.qNumber}_${Date.now()}`,
      audioContentHash: '',
      audioMimeType: '',
      durationMs: 0,
      byteSize: 0,
      isLikelySilent: true,
      recordedAt: new Date().toISOString(),
      waveformPeaks: [],
      transcription: {
        status: 'no_audio',
        text: '',
      },
    };

    const nextAnswers = {
      ...answersRef.current,
      [currentItem.qNumber]: skippedRecord,
    };
    commitAnswers(nextAnswers);
    setErrorMessage('');
    setMicDeniedState(false);
    advanceAfterSaved(nextAnswers);
  };

  const progressPct = Math.round(((currentIndex + 1) / 15) * 100);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      {/* Main Interviewer & Recording Card (Light background, purple accent, green CTA) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-8 shadow-xs">
        <div className="flex flex-col md:flex-row items-center md:items-start gap-6 md:gap-8">
          {/* Left on desktop / Top on mobile: Eva's real square 1:1 portrait */}
          <div className="flex flex-col items-center shrink-0">
            <div
              className={`w-[168px] h-[168px] md:w-[240px] md:h-[240px] aspect-square rounded-2xl overflow-hidden bg-slate-100 border-2 transition-all duration-200 ${
                isPlayingSpeech
                  ? 'border-violet-600 ring-4 ring-violet-400/35'
                  : isRecording
                  ? 'border-emerald-600 ring-4 ring-emerald-500/30'
                  : 'border-slate-200'
              }`}
            >
              <img
                src="/assets/eva.png"
                alt="Eva – người phỏng vấn"
                referrerPolicy="no-referrer"
                loading="eager"
                decoding="async"
                className="w-full h-full object-cover object-top"
              />
            </div>

            <div className="mt-2.5 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              {isPlayingSpeech && <Volume2 className="w-3.5 h-3.5 text-violet-700" />}
              {isRecording && <Mic className="w-3.5 h-3.5 text-emerald-600" />}
              <span>Eva · Người phỏng vấn</span>
            </div>
          </div>

          {/* Right on desktop / Bottom on mobile: Progress 1-15, Timer, Controls */}
          <div className="flex-1 w-full space-y-5">
            {/* Progress 1-15 & Wall-clock Timer */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-extrabold text-violet-800 text-base sm:text-lg tabular-nums">
                    Câu {currentItem.qNumber}/15
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-600 text-xs sm:text-sm font-medium">
                    {getBlindExamSlotLabel(currentItem)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 font-mono text-sm font-bold text-slate-800 tabular-nums">
                  <Clock className="w-4 h-4 text-violet-700" />
                  <span>
                    {isRecording
                      ? `${recordingSecondsLeft}s`
                      : `${currentItem.practiceCapSeconds}s`}
                  </span>
                </div>
              </div>

              <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-violet-700 transition-all duration-300 rounded-full"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Mobile autoplay prompt: single tap unlocks Eva audio immediately */}
            {autoplayBlocked && !isRecording && !isFinalizingAudio && (
              <div
                role="status"
                className="p-4 rounded-xl bg-violet-50 border border-violet-200 space-y-3"
              >
                <p className="text-xs sm:text-sm font-semibold text-violet-950">
                  Trình duyệt trên điện thoại yêu cầu một chạm để bật âm thanh câu hỏi của Eva.
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleManualPlayAfterAutoplayBlock}
                    className="px-4 py-2.5 bg-violet-700 hover:bg-violet-800 text-white rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-colors"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span>Nghe Eva đọc câu hỏi</span>
                  </button>
                  <button
                    type="button"
                    onClick={startRecordingFlow}
                    className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors"
                  >
                    Bắt đầu trả lời ngay
                  </button>
                </div>
              </div>
            )}

            {/* Concise Eva voice unavailable notice (never uses male fallback, keeps exam active) */}
            {evaVoiceUnavailable && (
              <div
                role="status"
                className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs font-medium text-amber-900"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
                  <span>{EVA_VOICE_UNAVAILABLE_MSG}</span>
                </div>
                {!isRecording && !isFinalizingAudio && (
                  <button
                    type="button"
                    onClick={handleManualPlayAfterAutoplayBlock}
                    className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 font-semibold whitespace-nowrap transition-colors"
                  >
                    Thử phát lại
                  </button>
                )}
              </div>
            )}

            {/* Friendly Mic Error Banner */}
            {errorMessage && (
              <div
                role="alert"
                className="p-4 rounded-xl bg-rose-50 border border-rose-200 space-y-3 text-xs sm:text-sm text-rose-800"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span className="leading-relaxed">{errorMessage}</span>
                </div>
                {micDeniedState && !currentAnswer && (
                  <div className="flex flex-wrap items-center gap-2.5 pl-6">
                    <button
                      type="button"
                      onClick={startRecordingFlow}
                      className="px-4 py-2 bg-violet-700 hover:bg-violet-800 text-white rounded-lg font-semibold text-xs transition-colors"
                    >
                      Thử cấp quyền Micro lại
                    </button>
                    <button
                      type="button"
                      onClick={handleSkipWithoutAudio}
                      className="px-4 py-2 bg-white border border-slate-300 text-slate-700 rounded-lg font-semibold text-xs flex items-center gap-1.5 hover:bg-slate-50 transition-colors"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                      <span>Bỏ qua câu này & sang câu tiếp theo</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Status Description */}
            <div className="space-y-1.5 pt-1">
              <h2 className="text-lg font-bold text-slate-900">
                {isPlayingSpeech
                  ? `Eva đang đọc câu hỏi tiếng Anh (Lần ${playsCount}/2)...`
                  : isPreparingSpeech
                  ? 'Eva đang chuẩn bị đọc câu hỏi...'
                  : autoplayBlocked
                  ? 'Chạm để nghe Eva đọc câu hỏi'
                  : showReplayCountdown
                  ? 'Chuẩn bị ghi âm câu trả lời'
                  : isRecording
                  ? 'Đang thu âm câu trả lời của bạn'
                  : isFinalizingAudio
                  ? 'Đang lưu câu trả lời...'
                  : evaVoiceUnavailable
                  ? 'Hãy bắt đầu trả lời câu hỏi'
                  : 'Đang chuẩn bị câu hỏi...'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {isPlayingSpeech || isPreparingSpeech
                  ? 'Lắng nghe câu hỏi tiếng Anh từ Eva. Bạn có thể nghe lại tối đa 2 lần.'
                  : autoplayBlocked
                  ? 'Nhấn nút "Nghe Eva đọc câu hỏi" ở trên để phát giọng Eva.'
                  : showReplayCountdown
                  ? `Tự động bật micro sau ${replayCountdownSeconds} giây nếu bạn không nghe lại.`
                  : isRecording
                  ? 'Hãy trả lời bằng tiếng Anh. Khi hết giờ máy tự lưu và chuyển sang câu tiếp theo.'
                  : evaVoiceUnavailable
                  ? 'Bài thi vẫn tiếp tục bình thường, bạn có thể trả lời vào micro bên dưới.'
                  : 'Vui lòng chờ giây lát...'}
              </p>
            </div>

            {/* Replay button (strictly max 2 plays total, purple accent + green immediate answer CTA) */}
            {(isPlayingSpeech || showReplayCountdown) &&
              !evaVoiceUnavailable &&
              playsCount < 2 && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleRequestReplay}
                    className="px-4 py-2.5 bg-violet-50 hover:bg-violet-100 text-violet-800 border border-violet-200 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Nghe lại lần 2 ({2 - playsCount} lượt còn lại)</span>
                  </button>

                  {showReplayCountdown && (
                    <button
                      type="button"
                      onClick={startRecordingFlow}
                      className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors"
                    >
                      Bắt đầu trả lời ngay ({replayCountdownSeconds}s)
                    </button>
                  )}
                </div>
              )}

            {/* Active Recording Area */}
            {isRecording && (
              <div className="space-y-4 pt-1">
                <div className="flex items-center justify-between text-xs font-mono font-bold">
                  <span className="text-emerald-700 flex items-center gap-1.5">
                    <Mic className="w-3.5 h-3.5 text-emerald-600" />
                    <span>ĐANG THU ÂM</span>
                  </span>
                  <span className="text-slate-700 tabular-nums text-sm">
                    Còn {recordingSecondsLeft}s
                  </span>
                </div>

                <WaveformDisplay liveLevel={liveAudioLevel} isRecording={true} />

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={stopSaveAndAdvance}
                    disabled={stopLockRef.current}
                    className="px-7 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-xs transition-colors inline-flex items-center gap-2 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {currentIndex < 14
                        ? 'Trả lời xong · Sang câu tiếp'
                        : 'Trả lời xong · Nộp bài & Chấm điểm'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* Fallback manual start button if waiting idle without error */}
            {!isPreparingSpeech &&
              !isPlayingSpeech &&
              !showReplayCountdown &&
              !isRecording &&
              !isFinalizingAudio &&
              !micDeniedState &&
              !currentAnswer && (
                <div>
                  <button
                    type="button"
                    onClick={startRecordingFlow}
                    className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors"
                  >
                    Bắt đầu thu âm ngay
                  </button>
                </div>
              )}
          </div>
        </div>
      </div>
    </div>
  );
};
