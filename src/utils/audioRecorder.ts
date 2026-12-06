/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface RecordedAudioResult {
  blob: Blob;
  base64: string;
  mimeType: string;
  durationMs: number;
  byteSize: number;
  isLikelySilent: boolean;
  maxPeak: number;
  hash: string;
  peaks: number[]; // ~64 peak points between 0 and 1
}

export type MicInitErrorCode =
  | 'unsupported'
  | 'denied'
  | 'not_found'
  | 'in_use'
  | 'unknown';

export interface MicInitResult {
  ok: boolean;
  errorCode?: MicInitErrorCode;
  errorMessage?: string;
}

export class AudioRecorder {
  private mediaStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private animFrameId: number | null = null;
  private startTime = 0;
  private collectedPeaks: number[] = [];
  private maxObservedPeak = 0;
  private stopPromise: Promise<RecordedAudioResult> | null = null;

  public isRecording = false;

  async initMic(): Promise<MicInitResult> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      return {
        ok: false,
        errorCode: 'unsupported',
        errorMessage:
          'Trình duyệt hoặc ngữ cảnh hiện tại không hỗ trợ thu âm Microphone (cần HTTPS hoặc localhost).',
      };
    }

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      return { ok: true };
    } catch (err: any) {
      console.error('Error accessing microphone:', err);
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return {
          ok: false,
          errorCode: 'denied',
          errorMessage:
            'Quyền truy cập Microphone bị từ chối. Vui lòng cấp quyền micro trên thanh địa chỉ trình duyệt rồi thử lại.',
        };
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return {
          ok: false,
          errorCode: 'not_found',
          errorMessage: 'Không tìm thấy thiết bị Microphone nào trên máy.',
        };
      }
      if (name === 'NotReadableError' || name === 'TrackStartError') {
        return {
          ok: false,
          errorCode: 'in_use',
          errorMessage:
            'Microphone đang được sử dụng bởi ứng dụng khác hoặc gặp lỗi phần cứng.',
        };
      }
      return {
        ok: false,
        errorCode: 'unknown',
        errorMessage: `Không thể khởi tạo Microphone: ${err?.message || name || 'Lỗi không xác định'}.`,
      };
    }
  }

  start(onLevelUpdate?: (level: number) => void): boolean {
    if (!this.mediaStream) {
      console.error('Microphone stream not initialized');
      return false;
    }

    this.audioChunks = [];
    this.collectedPeaks = [];
    this.maxObservedPeak = 0;
    this.stopPromise = null;
    this.startTime = Date.now();
    this.isRecording = true;

    const mimeTypes = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg',
      'audio/wav',
    ];

    let chosenMime = '';
    if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
      for (const m of mimeTypes) {
        if (MediaRecorder.isTypeSupported(m)) {
          chosenMime = m;
          break;
        }
      }
    }

    try {
      this.mediaRecorder = chosenMime
        ? new MediaRecorder(this.mediaStream, { mimeType: chosenMime })
        : new MediaRecorder(this.mediaStream);
    } catch {
      this.mediaRecorder = new MediaRecorder(this.mediaStream);
    }

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.audioChunks.push(event.data);
      }
    };

    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioCtx();
      if (this.audioContext.state === 'suspended' && typeof this.audioContext.resume === 'function') {
        this.audioContext.resume().catch(() => {});
      }
      const source = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);

      const freqData = new Uint8Array(this.analyser.frequencyBinCount);
      const timeData = new Uint8Array(this.analyser.fftSize);

      const sampleLevels = () => {
        if (!this.isRecording || !this.analyser) return;

        if (this.audioContext && this.audioContext.state === 'suspended') {
          this.audioContext.resume().catch(() => {});
        }

        this.analyser.getByteFrequencyData(freqData);
        let freqSum = 0;
        for (let i = 0; i < freqData.length; i++) {
          freqSum += freqData[i];
        }
        const freqNorm = Math.min(1, freqSum / freqData.length / 96);

        this.analyser.getByteTimeDomainData(timeData);
        let sqSum = 0;
        for (let i = 0; i < timeData.length; i++) {
          const centered = (timeData[i] - 128) / 128;
          sqSum += centered * centered;
        }
        const rmsNorm = Math.min(1, Math.sqrt(sqSum / timeData.length) * 3.5);
        const normalized = Math.max(freqNorm, rmsNorm);

        if (normalized > this.maxObservedPeak) {
          this.maxObservedPeak = normalized;
        }
        this.collectedPeaks.push(normalized);
        if (onLevelUpdate) {
          onLevelUpdate(normalized);
        }

        this.animFrameId = requestAnimationFrame(sampleLevels);
      };

      sampleLevels();
    } catch (err) {
      console.warn('AudioContext visualization setup failed:', err);
    }

    this.mediaRecorder.start(250);
    return true;
  }

  /**
   * Idempotent stop: guaranteed to finalize once and always release microphone tracks.
   */
  async stop(): Promise<RecordedAudioResult> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.isRecording = false;

    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    if (this.audioContext && this.audioContext.state !== 'closed') {
      try {
        await this.audioContext.close();
      } catch {}
      this.audioContext = null;
    }

    this.stopPromise = new Promise<RecordedAudioResult>((resolve, reject) => {
      const recorder = this.mediaRecorder;
      if (!recorder || recorder.state === 'inactive') {
        this.releaseTracks();
        return reject(new Error('Bộ thu âm chưa chạy hoặc đã dừng.'));
      }

      recorder.onstop = async () => {
        try {
          const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0].trim();
          const blob = new Blob(this.audioChunks, { type: mimeType });
          const durationMs = Math.max(0, Date.now() - this.startTime);
          const byteSize = blob.size;

          const buffer = await blob.arrayBuffer();
          const base64 = arrayBufferToBase64(buffer);

          const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
          const hashArray = Array.from(new Uint8Array(hashBuffer));
          const hash = hashArray
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('')
            .substring(0, 16);

          const peaks = downsamplePeaks(this.collectedPeaks, 64);

          // Local UI waveform hint only (server NEVER skips Gemini based on this flag)
          const isLikelySilent =
            this.collectedPeaks.length === 0
              ? false
              : byteSize < 400 ||
                durationMs < 400 ||
                (this.collectedPeaks.length > 10 && this.maxObservedPeak < 0.002);

          resolve({
            blob,
            base64,
            mimeType,
            durationMs,
            byteSize,
            isLikelySilent,
            maxPeak: this.maxObservedPeak,
            hash,
            peaks,
          });
        } catch (err) {
          reject(err);
        } finally {
          this.releaseTracks();
        }
      };

      try {
        recorder.stop();
      } catch (err) {
        this.releaseTracks();
        reject(err);
      }
    });

    return this.stopPromise;
  }

  private releaseTracks() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
      this.mediaStream = null;
    }
    this.mediaRecorder = null;
    this.analyser = null;
  }

  cleanup() {
    this.isRecording = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {}
    }
    this.releaseTracks();
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return window.btoa(binary);
}

function downsamplePeaks(peaks: number[], targetCount: number): number[] {
  if (peaks.length === 0) {
    return new Array(targetCount).fill(0.06);
  }
  if (peaks.length <= targetCount) {
    return peaks.map((p) => Math.max(0.04, p));
  }

  const step = peaks.length / targetCount;
  const result: number[] = [];

  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * step);
    const end = Math.floor((i + 1) * step);
    let max = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > max) max = peaks[j];
    }
    result.push(Math.max(0.05, Math.min(1, max)));
  }

  return result;
}
