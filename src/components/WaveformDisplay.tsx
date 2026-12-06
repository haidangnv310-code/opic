/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Volume2 } from 'lucide-react';

interface WaveformDisplayProps {
  peaks?: number[];
  audioBlob?: Blob;
  durationMs?: number;
  liveLevel?: number; // 0 to 1 for live recording mode
  isRecording?: boolean;
  className?: string;
}

export const WaveformDisplay: React.FC<WaveformDisplayProps> = ({
  peaks = [],
  audioBlob,
  durationMs = 0,
  liveLevel = 0,
  isRecording = false,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // 0 to 1
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioUrl, setAudioUrl] = useState<string>('');

  useEffect(() => {
    if (audioBlob) {
      const url = URL.createObjectURL(audioBlob);
      setAudioUrl(url);
      return () => URL.revokeObjectURL(url);
    } else {
      setAudioUrl('');
    }
  }, [audioBlob]);

  // Handle Audio element
  useEffect(() => {
    if (!audioUrl) return;

    const audio = new Audio(audioUrl);
    audioRef.current = audio;

    audio.ontimeupdate = () => {
      if (audio.duration) {
        setProgress(audio.currentTime / audio.duration);
      }
    };

    audio.onended = () => {
      setIsPlaying(false);
      setProgress(0);
    };

    return () => {
      audio.pause();
      audioRef.current = null;
    };
  }, [audioUrl]);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      audioRef.current.play().then(() => setIsPlaying(true)).catch(console.error);
    }
  };

  // Draw waveform on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, width, height);

    if (isRecording) {
      // Draw live pulsing visualizer
      const bars = 36;
      const barWidth = Math.max(3, (width - (bars - 1) * 3) / bars);
      const centerY = height / 2;

      for (let i = 0; i < bars; i++) {
        // Vary height around liveLevel
        const variance = Math.sin((i / bars) * Math.PI * 4 + Date.now() / 200) * 0.3;
        const barHeight = Math.max(4, (liveLevel + variance) * height * 0.8);
        const x = i * (barWidth + 3);

        ctx.fillStyle = '#059669'; // Emerald for live recording
        ctx.beginPath();
        ctx.roundRect(x, centerY - barHeight / 2, barWidth, barHeight, 2);
        ctx.fill();
      }
      return;
    }

    // Static waveform from peaks
    const displayPeaks = peaks.length > 0 ? peaks : new Array(48).fill(0.12);
    const barsCount = displayPeaks.length;
    const barWidth = Math.max(2, (width - (barsCount - 1) * 2.5) / barsCount);
    const centerY = height / 2;

    displayPeaks.forEach((peak, i) => {
      const x = i * (barWidth + 2.5);
      const barHeight = Math.max(4, peak * (height * 0.85));
      const isPast = i / barsCount <= progress;

      ctx.fillStyle = isPast ? '#6d28d9' : '#cbd5e1'; // Violet for played, Slate for remaining
      ctx.beginPath();
      ctx.roundRect(x, centerY - barHeight / 2, barWidth, barHeight, 2);
      ctx.fill();
    });
  }, [peaks, liveLevel, isRecording, progress]);

  const formatSeconds = (ms: number) => {
    const totalSec = Math.round(ms / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  return (
    <div className={`flex items-center gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 ${className}`}>
      {audioUrl && !isRecording && (
        <button
          type="button"
          onClick={togglePlay}
          className="flex items-center justify-center w-9 h-9 rounded-full bg-violet-700 hover:bg-violet-800 text-white transition-colors shrink-0 shadow-xs"
          title={isPlaying ? 'Tạm dừng' : 'Nghe lại'}
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
      )}

      {isRecording && (
        <div className="flex items-center gap-2 text-emerald-700 font-medium text-xs shrink-0">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 animate-pulse" />
          <span>Đang thu âm...</span>
        </div>
      )}

      <div className="flex-1 h-10 flex items-center">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>

      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
        {durationMs > 0 ? formatSeconds(durationMs) : '0:00'}
      </div>
    </div>
  );
};
