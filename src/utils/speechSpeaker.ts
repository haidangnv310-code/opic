/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const EVA_VOICE_UNAVAILABLE_MSG = 'Giọng Eva chưa sẵn sàng';
export const EVA_AUTOPLAY_BLOCKED_MSG = 'AUTOPLAY_BLOCKED';

const TIMING_OR_EDITORIAL_PAREN_PATTERN =
  /\(\s*(?:(?:tương\s*tự|gộp\s*câu|câu\s*\d+|(?:1|2|\d+)\s*(?:phút|m(?:in)?|s(?:ec)?|giây))[^)]*)\)/gi;

/**
 * Removes bank timing notes (e.g. "(1 phút)", "(1m30s)", "(1 phút 30s - 2 phút)")
 * and editorial cross-reference notes (e.g. "(Tương tự câu 2 Park)", "(Gộp câu 1 và câu 2 Beach)")
 * solely for Eva's spoken TTS output, preserving verbatim text in DB/UI/reports
 * and preserving genuine English parentheticals such as "(accidently)".
 */
export function formatQuestionTextForSpeech(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(TIMING_OR_EDITORIAL_PAREN_PATTERN, ' ')
    .replace(/\s+([?.!,;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface VoiceLike {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
  voiceURI?: string;
}

export interface UtteranceLike {
  text: string;
  voice: VoiceLike | null;
  lang: string;
  rate: number;
  pitch: number;
  onstart: ((ev?: any) => void) | null;
  onend: ((ev?: any) => void) | null;
  onerror: ((ev?: any) => void) | null;
}

export interface SpeechSynthesisLike {
  speaking?: boolean;
  getVoices(): VoiceLike[];
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  onvoiceschanged?: (() => void) | null;
}

const EXCLUDED_MALE_VOICE_PATTERN =
  /\b(david|mark|george|daniel|james|guy|ryan|brian|eric|richard|andrew|christopher|steffan|roger|oliver|arthur|alex|fred|tom|aaron|albert|bruce|ralph|liam|sean|thomas|matthew|joey|justin|russell|nathan|peter|paul|john|michael|william|edward|henry|charles|male|man)\b/i;

const TIER1_FEMALE_PATTERNS: RegExp[] = [
  /\bmicrosoft\s+jenny\b/i,
  /\bmicrosoft\s+aria\b/i,
  /\bmicrosoft\s+zira\b/i,
  /\bmicrosoft\s+sonia\b/i,
  /\bmicrosoft\s+libby\b/i,
  /\bsamantha\b/i,
  /\bkaren\b/i,
  /\bmoira\b/i,
  /\btessa\b/i,
  /\bjenny\b/i,
  /\baria\b/i,
  /\bzira\b/i,
  /\bsonia\b/i,
  /\blibby\b/i,
];

const TIER2_FEMALE_PATTERNS: RegExp[] = [
  /^google\s+uk\s+english\s+female$/i,
  /\bgoogle\s+uk\s+english\s+female\b/i,
  /^google\s+us\s+english$/i,
  /\bgoogle\s+us\s+english\b/i,
  /\bmicrosoft\s+(hazel|susan|catherine|ava|emma|michelle|ana|natasha|clara|neerja|heera|linda|eva)\b/i,
  /\b(victoria|kate|serena|fiona|nicky|allison|ava|susan|veena|joanna|kimberly|kendra|ivy|salli|amy|emma|nicole|raveena|aditi|kathy|vicki|princess)\b/i,
];

const TIER3_ANDROID_NEUTRAL_EN_PATTERNS: RegExp[] = [
  /^english\s*\(?(united\s+states|united\s+kingdom|australia|canada)\)?$/i,
  /^android\s+speech.*en[-_]/i,
  /^(google|samsung)\s+.*english/i,
];

const EXPLICIT_FEMALE_TAG_PATTERN = /(#female|\bfemale\b|\bwoman\b|-f-|sfg|tpf|iol|iob)/i;

export function isEnglishLang(lang: string | undefined | null): boolean {
  if (!lang || typeof lang !== 'string') return false;
  return /^en([-_]|$)/i.test(lang.trim());
}

export function normalizeEnglishLangForVoice(lang: string | undefined | null): string {
  if (!lang || typeof lang !== 'string') return 'en-US';
  const clean = lang.trim().replace('_', '-');
  if (/^en-GB/i.test(clean)) return 'en-GB';
  if (/^en-US/i.test(clean)) return 'en-US';
  if (/^en-/i.test(clean)) return clean;
  return 'en-US';
}

export function isExcludedMaleVoice(voice: VoiceLike): boolean {
  const name = voice?.name || '';
  const uri = voice?.voiceURI || '';
  return (
    EXCLUDED_MALE_VOICE_PATTERN.test(name) ||
    /(#male|\bmale\b)/i.test(uri)
  );
}

/**
 * Selects a recognized female English voice strictly.
 * Returns null if no female English voice can be verified (never falls back to male or implicit default).
 */
export function selectFemaleEnglishVoice<T extends VoiceLike>(voices: T[]): T | null {
  const candidates = voices.filter(
    (v) => v && isEnglishLang(v.lang) && !isExcludedMaleVoice(v)
  );
  if (candidates.length === 0) return null;

  for (const pattern of TIER1_FEMALE_PATTERNS) {
    const match = candidates.find((v) => pattern.test(v.name));
    if (match) return match;
  }

  for (const pattern of TIER2_FEMALE_PATTERNS) {
    const match = candidates.find((v) => pattern.test(v.name));
    if (match) return match;
  }

  const taggedFemale = candidates.find(
    (v) =>
      EXPLICIT_FEMALE_TAG_PATTERN.test(v.name) ||
      EXPLICIT_FEMALE_TAG_PATTERN.test(v.voiceURI || '')
  );
  if (taggedFemale) return taggedFemale;

  for (const pattern of TIER3_ANDROID_NEUTRAL_EN_PATTERNS) {
    const match = candidates.find(
      (v) => pattern.test(v.name) || pattern.test(v.voiceURI || '')
    );
    if (match) return match;
  }

  return null;
}

export interface SpeakOptions {
  sessionKey?: string;
  voiceWaitTimeoutMs?: number;
  useServerTtsFallback?: boolean;
  onAutoplayBlocked?: () => void;
}

export class SpeechSpeaker {
  private currentUtterance: UtteranceLike | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private sharedAudioEl: HTMLAudioElement | null = null;
  private isSpeaking = false;
  private speakSeqId = 0;
  private lockedSessionKey: string | null = null;
  private lockedVoice: VoiceLike | null = null;
  private lockedPlaybackMode: 'web_speech' | 'server_tts' | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private startWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private unlockedAudioCtx: AudioContext | null = null;
  private ttsAudioUrlCache = new Map<string, string>();
  private ttsPrefetchInFlight = new Map<string, Promise<string | null>>();
  private readonly synthOverride?: SpeechSynthesisLike | null;
  private readonly utteranceFactory?: (text: string) => UtteranceLike;

  constructor(
    synthOverride?: SpeechSynthesisLike | null,
    utteranceFactory?: (text: string) => UtteranceLike
  ) {
    this.synthOverride = synthOverride;
    this.utteranceFactory = utteranceFactory;
  }

  private getSynth(): SpeechSynthesisLike | null {
    if (this.synthOverride !== undefined) return this.synthOverride;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      return window.speechSynthesis as unknown as SpeechSynthesisLike;
    }
    return null;
  }

  private createUtterance(text: string): UtteranceLike {
    if (this.utteranceFactory) return this.utteranceFactory(text);
    return new SpeechSynthesisUtterance(text) as unknown as UtteranceLike;
  }

  public getSpeakingState(): boolean {
    const synth = this.getSynth();
    const audioPlaying = Boolean(this.currentAudio && !this.currentAudio.paused);
    return this.isSpeaking || Boolean(synth?.speaking) || audioPlaying;
  }

  public getLockedVoice(): VoiceLike | null {
    return this.lockedVoice;
  }

  public getLockedPlaybackMode(): 'web_speech' | 'server_tts' | null {
    return this.lockedPlaybackMode;
  }

  public hasCachedServerTts(text: string): boolean {
    const spokenText = formatQuestionTextForSpeech(text) || text;
    return this.ttsAudioUrlCache.has(spokenText);
  }

  public resetSessionVoice(sessionKey?: string): void {
    if (!sessionKey || this.lockedSessionKey !== sessionKey) {
      this.lockedVoice = null;
      this.lockedPlaybackMode = null;
      this.lockedSessionKey = sessionKey ?? null;
    }
  }

  /**
   * Synchronously unlocks mobile browser AudioContext & SpeechSynthesis on user gesture.
   * Safe to call inside click handlers before entering ExamRoom or testing Eva voice.
   */
  public unlockAudio(): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!this.unlockedAudioCtx) {
          this.unlockedAudioCtx = new AudioCtx();
        }
        if (this.unlockedAudioCtx.state === 'suspended') {
          void this.unlockedAudioCtx.resume().catch(() => {});
        }
        const buffer = this.unlockedAudioCtx.createBuffer(1, 1, 22050);
        const source = this.unlockedAudioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.unlockedAudioCtx.destination);
        source.start(0);
      }
    } catch {
      // ignore AudioContext unlock failure
    }

    try {
      const synth = this.getSynth();
      if (synth) {
        synth.getVoices();
      }
    } catch {
      // ignore synth unlock failure
    }
  }

  public stop(): void {
    this.speakSeqId += 1;
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    if (this.startWatchdogTimer) {
      clearTimeout(this.startWatchdogTimer);
      this.startWatchdogTimer = null;
    }
    this.isSpeaking = false;
    this.currentUtterance = null;

    if (this.currentAudio) {
      try {
        this.currentAudio.onplay = null;
        this.currentAudio.onended = null;
        this.currentAudio.onerror = null;
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch {
        // ignore audio stop errors
      }
      this.currentAudio = null;
    }

    const synth = this.getSynth();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // ignore cancel errors
      }
    }
  }

  /**
   * Waits for browser voices to load when getVoices() initially returns empty,
   * using both voiceschanged event and short polling fallback.
   */
  public async waitForVoices(
    synth: SpeechSynthesisLike,
    timeoutMs = 2500,
    seqId?: number
  ): Promise<VoiceLike[]> {
    const initial = synth.getVoices() || [];
    if (initial.length > 0) return initial;

    return new Promise<VoiceLike[]>((resolve) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (maxTimer) {
          clearTimeout(maxTimer);
          maxTimer = null;
        }
        if (typeof synth.removeEventListener === 'function') {
          synth.removeEventListener('voiceschanged', onVoicesChanged);
        }
      };

      const finish = (voices: VoiceLike[]) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(voices);
      };

      const onVoicesChanged = () => {
        if (seqId !== undefined && seqId !== this.speakSeqId) {
          finish([]);
          return;
        }
        const loaded = synth.getVoices() || [];
        if (loaded.length > 0) {
          finish(loaded);
        }
      };

      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', onVoicesChanged);
      } else {
        const prevHandler = synth.onvoiceschanged;
        synth.onvoiceschanged = () => {
          if (typeof prevHandler === 'function') prevHandler();
          onVoicesChanged();
        };
      }

      pollTimer = setInterval(() => {
        if (seqId !== undefined && seqId !== this.speakSeqId) {
          finish([]);
          return;
        }
        const loaded = synth.getVoices() || [];
        if (loaded.length > 0) {
          finish(loaded);
        }
      }, 60);

      maxTimer = setTimeout(() => {
        finish(synth.getVoices() || []);
      }, timeoutMs);
    });
  }

  public async ensureSessionFemaleVoice(
    sessionKey = 'default',
    waitTimeoutMs = 2500,
    seqId?: number
  ): Promise<VoiceLike | null> {
    const synth = this.getSynth();
    if (!synth) return null;

    if (this.lockedSessionKey !== sessionKey) {
      this.lockedSessionKey = sessionKey;
      this.lockedVoice = null;
      this.lockedPlaybackMode = null;
    }

    if (this.lockedVoice) {
      return this.lockedVoice;
    }

    const voices = await this.waitForVoices(synth, waitTimeoutMs, seqId);
    if (seqId !== undefined && seqId !== this.speakSeqId) {
      return null;
    }

    const selected = selectFemaleEnglishVoice(voices);
    if (selected) {
      this.lockedVoice = selected;
    }
    return selected;
  }

  private async fetchServerTtsUrl(spokenText: string): Promise<string | null> {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;

    const cached = this.ttsAudioUrlCache.get(spokenText);
    if (cached) return cached;

    const inFlight = this.ttsPrefetchInFlight.get(spokenText);
    if (inFlight) return inFlight;

    const job = (async (): Promise<string | null> => {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const res = await fetch('/api/exam/tts', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ text: spokenText }),
          });

          const data: any = await res.json().catch(() => ({}));
          if (res.ok && data?.audioBase64) {
            const binary = atob(data.audioBase64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) {
              bytes[i] = binary.charCodeAt(i);
            }
            const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
            const url = URL.createObjectURL(blob);
            this.ttsAudioUrlCache.set(spokenText, url);
            return url;
          }

          const retryable = res.status === 429 || res.status === 503 || res.status === 504;
          if (!retryable || attempt === 2) {
            return null;
          }
        } catch {
          if (attempt === 2) return null;
        }
        await new Promise((r) => setTimeout(r, 900));
      }
      return null;
    })();

    this.ttsPrefetchInFlight.set(spokenText, job);
    try {
      return await job;
    } finally {
      this.ttsPrefetchInFlight.delete(spokenText);
    }
  }

  public async prefetchServerTts(text: string): Promise<boolean> {
    const spokenText = formatQuestionTextForSpeech(text) || text;
    if (!spokenText) return false;
    const url = await this.fetchServerTtsUrl(spokenText);
    return Boolean(url);
  }

  private async playServerTtsAudio(
    spokenText: string,
    mySeq: number,
    sessionKey: string,
    allowWebSpeechFallback: boolean,
    onStart?: () => void,
    onEnd?: () => void,
    onError?: (err: Error) => void,
    onAutoplayBlocked?: () => void
  ): Promise<void> {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') {
      if (allowWebSpeechFallback) {
        const played = await this.tryWebSpeechFallback(spokenText, mySeq, sessionKey, onStart, onEnd);
        if (played) return;
      }
      if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
      return;
    }

    try {
      const audioUrl = await this.fetchServerTtsUrl(spokenText);
      if (mySeq !== this.speakSeqId) return;

      if (!audioUrl) {
        if (allowWebSpeechFallback) {
          const played = await this.tryWebSpeechFallback(spokenText, mySeq, sessionKey, onStart, onEnd);
          if (played) return;
        }
        this.isSpeaking = false;
        this.currentAudio = null;
        if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
        return;
      }

      const audio = this.sharedAudioEl || new Audio();
      this.sharedAudioEl = audio;
      audio.onplay = null;
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {}
      audio.src = audioUrl;
      audio.preload = 'auto';
      this.currentAudio = audio;
      this.isSpeaking = true;

      let finished = false;
      const cleanupTimers = () => {
        if (this.safetyTimer) {
          clearTimeout(this.safetyTimer);
          this.safetyTimer = null;
        }
      };

      const finish = () => {
        if (finished) return;
        finished = true;
        cleanupTimers();
        if (this.currentAudio === audio) {
          this.currentAudio = null;
        }
        this.isSpeaking = false;
        if (mySeq === this.speakSeqId && onEnd) {
          onEnd();
        }
      };

      audio.onplay = () => {
        if (mySeq === this.speakSeqId && onStart) {
          onStart();
        }
      };
      audio.onended = () => {
        finish();
      };
      audio.onerror = () => {
        if (finished) return;
        finished = true;
        cleanupTimers();
        if (this.currentAudio === audio) {
          this.currentAudio = null;
        }
        this.isSpeaking = false;
        if (allowWebSpeechFallback) {
          void this.tryWebSpeechFallback(spokenText, mySeq, sessionKey, onStart, onEnd).then((played) => {
            if (!played && mySeq === this.speakSeqId && onError) {
              onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
            }
          });
          return;
        }
        if (mySeq === this.speakSeqId && onError) {
          onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
        }
      };

      const estimatedDurationMs = Math.max(4000, (spokenText.split(' ').length / 2) * 1000);
      this.safetyTimer = setTimeout(() => {
        if (this.isSpeaking && this.currentAudio === audio) {
          finish();
        }
      }, estimatedDurationMs + 10000);

      try {
        await audio.play();
      } catch (playErr: any) {
        if (mySeq !== this.speakSeqId) return;
        cleanupTimers();
        this.currentAudio = null;
        this.isSpeaking = false;
        const errName = String(playErr?.name || '');
        if (errName === 'NotAllowedError' && onAutoplayBlocked) {
          onAutoplayBlocked();
          return;
        }
        if (allowWebSpeechFallback) {
          const played = await this.tryWebSpeechFallback(spokenText, mySeq, sessionKey, onStart, onEnd);
          if (played) return;
        }
        if (onError) {
          onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
        }
      }
    } catch {
      if (mySeq !== this.speakSeqId) return;
      this.isSpeaking = false;
      this.currentAudio = null;
      if (allowWebSpeechFallback) {
        const played = await this.tryWebSpeechFallback(spokenText, mySeq, sessionKey, onStart, onEnd);
        if (played) return;
      }
      if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
    }
  }

  private async tryWebSpeechFallback(
    spokenText: string,
    mySeq: number,
    sessionKey: string,
    onStart?: () => void,
    onEnd?: () => void
  ): Promise<boolean> {
    const synth = this.getSynth();
    if (!synth || mySeq !== this.speakSeqId) return false;
    const femaleVoice = await this.ensureSessionFemaleVoice(sessionKey, 800, mySeq);
    if (!femaleVoice || mySeq !== this.speakSeqId) return false;

    return new Promise<boolean>((resolve) => {
      const utterance = this.createUtterance(spokenText);
      utterance.voice = femaleVoice;
      utterance.lang = normalizeEnglishLangForVoice(femaleVoice.lang);
      utterance.rate = 0.95;
      utterance.pitch = 1.0;

      this.currentUtterance = utterance;
      this.isSpeaking = true;

      let settled = false;
      let started = false;
      let startGuard: ReturnType<typeof setTimeout> | null = null;

      const clearAll = () => {
        if (startGuard) {
          clearTimeout(startGuard);
          startGuard = null;
        }
        if (this.safetyTimer) {
          clearTimeout(this.safetyTimer);
          this.safetyTimer = null;
        }
      };

      utterance.onstart = () => {
        started = true;
        if (startGuard) {
          clearTimeout(startGuard);
          startGuard = null;
        }
        if (mySeq === this.speakSeqId && onStart) {
          onStart();
        }
        if (!settled) {
          settled = true;
          resolve(true);
        }
      };

      utterance.onend = () => {
        clearAll();
        this.isSpeaking = false;
        this.currentUtterance = null;
        if (!settled) {
          settled = true;
          resolve(true);
        }
        if (mySeq === this.speakSeqId && onEnd) {
          onEnd();
        }
      };

      utterance.onerror = () => {
        clearAll();
        this.isSpeaking = false;
        this.currentUtterance = null;
        if (!settled) {
          settled = true;
          resolve(false);
        } else if (mySeq === this.speakSeqId && onEnd) {
          onEnd();
        }
      };

      startGuard = setTimeout(() => {
        if (!started && !settled) {
          settled = true;
          clearAll();
          this.isSpeaking = false;
          this.currentUtterance = null;
          try {
            synth.cancel();
          } catch {}
          resolve(false);
        }
      }, 1500);

      const estimatedDurationMs = Math.max(3000, (spokenText.split(' ').length / 2) * 1000);
      this.safetyTimer = setTimeout(() => {
        if (this.isSpeaking && utterance === this.currentUtterance) {
          clearAll();
          this.isSpeaking = false;
          this.currentUtterance = null;
          if (!settled) {
            settled = true;
            resolve(true);
          }
          if (mySeq === this.speakSeqId && onEnd) {
            onEnd();
          }
        }
      }, estimatedDurationMs + 8000);

      try {
        synth.speak(utterance);
      } catch {
        clearAll();
        this.isSpeaking = false;
        this.currentUtterance = null;
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }
    });
  }

  public speak(
    text: string,
    onStart?: () => void,
    onEnd?: () => void,
    onError?: (err: Error) => void,
    options?: SpeakOptions
  ): boolean {
    const synth = this.getSynth();
    const useServerFallback = Boolean(options?.useServerTtsFallback);

    if (!synth && !useServerFallback) {
      if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
      return false;
    }

    this.stop();
    const mySeq = this.speakSeqId;
    const sessionKey = options?.sessionKey || this.lockedSessionKey || 'default';
    const waitTimeoutMs = options?.voiceWaitTimeoutMs ?? (useServerFallback ? 1200 : 2500);
    const spokenText = formatQuestionTextForSpeech(text) || text;

    if (this.lockedSessionKey !== sessionKey) {
      this.lockedSessionKey = sessionKey;
      this.lockedVoice = null;
      this.lockedPlaybackMode = null;
    }

    void (async () => {
      if (useServerFallback && this.lockedPlaybackMode === 'server_tts') {
        await this.playServerTtsAudio(
          spokenText,
          mySeq,
          sessionKey,
          true,
          onStart,
          onEnd,
          onError,
          options?.onAutoplayBlocked
        );
        return;
      }

      const femaleVoice = synth
        ? await this.ensureSessionFemaleVoice(sessionKey, waitTimeoutMs, mySeq)
        : null;

      if (mySeq !== this.speakSeqId) {
        return;
      }

      if (!femaleVoice || !synth) {
        if (useServerFallback) {
          this.lockedPlaybackMode = 'server_tts';
          await this.playServerTtsAudio(
            spokenText,
            mySeq,
            sessionKey,
            false,
            onStart,
            onEnd,
            onError,
            options?.onAutoplayBlocked
          );
          return;
        }
        this.isSpeaking = false;
        this.currentUtterance = null;
        if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
        return;
      }

      const utterance = this.createUtterance(spokenText);
      utterance.voice = femaleVoice;
      utterance.lang = normalizeEnglishLangForVoice(femaleVoice.lang);
      utterance.rate = 0.95;
      utterance.pitch = 1.0;

      this.currentUtterance = utterance;
      this.isSpeaking = true;

      let started = false;
      let ended = false;

      const clearTimers = () => {
        if (this.safetyTimer) {
          clearTimeout(this.safetyTimer);
          this.safetyTimer = null;
        }
        if (this.startWatchdogTimer) {
          clearTimeout(this.startWatchdogTimer);
          this.startWatchdogTimer = null;
        }
      };

      const finish = () => {
        if (!ended) {
          ended = true;
          clearTimers();
          this.isSpeaking = false;
          this.currentUtterance = null;
          if (onEnd) onEnd();
        }
      };

      const triggerServerFallbackFromSpeechError = () => {
        if (ended || mySeq !== this.speakSeqId) return;
        ended = true;
        clearTimers();
        this.isSpeaking = false;
        this.currentUtterance = null;
        try {
          synth.cancel();
        } catch {}
        this.lockedPlaybackMode = 'server_tts';
        void this.playServerTtsAudio(
          spokenText,
          mySeq,
          sessionKey,
          false,
          onStart,
          onEnd,
          onError,
          options?.onAutoplayBlocked
        );
      };

      utterance.onstart = () => {
        started = true;
        if (this.startWatchdogTimer) {
          clearTimeout(this.startWatchdogTimer);
          this.startWatchdogTimer = null;
        }
        if (this.lockedSessionKey === sessionKey && !this.lockedPlaybackMode) {
          this.lockedPlaybackMode = 'web_speech';
        }
        if (mySeq === this.speakSeqId && onStart) {
          onStart();
        }
      };

      utterance.onend = () => {
        finish();
      };

      utterance.onerror = (e: any) => {
        if (!ended) {
          if (
            useServerFallback &&
            e?.error !== 'canceled' &&
            e?.error !== 'interrupted'
          ) {
            triggerServerFallbackFromSpeechError();
            return;
          }
          ended = true;
          clearTimers();
          this.isSpeaking = false;
          this.currentUtterance = null;
          if (e?.error !== 'canceled' && e?.error !== 'interrupted') {
            if (onError) onError(new Error(EVA_VOICE_UNAVAILABLE_MSG));
          } else {
            if (onEnd) onEnd();
          }
        }
      };

      if (useServerFallback) {
        // Mobile Chromium / Cốc Cốc / iOS Safari can silently drop speechSynthesis.speak() without firing onstart or onerror
        this.startWatchdogTimer = setTimeout(() => {
          if (!started && !ended && mySeq === this.speakSeqId) {
            triggerServerFallbackFromSpeechError();
          }
        }, 1600);
      }

      const estimatedDurationMs = Math.max(3000, (spokenText.split(' ').length / 2) * 1000);
      this.safetyTimer = setTimeout(() => {
        if (this.isSpeaking && utterance === this.currentUtterance) {
          finish();
        }
      }, estimatedDurationMs + 8000);

      synth.speak(utterance);
    })();

    return true;
  }
}

export const speechSpeaker = new SpeechSpeaker();
