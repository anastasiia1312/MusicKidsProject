import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mic, MicOff, AlertCircle } from 'lucide-react';
import {
  detectPitchAdaptive,
  getNoteFromFrequency,
  TUNER_IN_TUNE_TOLERANCE_CENTS,
  YIN_DEFAULT_MIN_RMS,
  type PitchDetectionResult,
} from './tunerPitch';

// Calibración geométrica y angular del dial semicircular de 180° (Etapa 3)
export const TUNER_MAX_CENTS_DISPLAY = 50;
export const TUNER_MAX_NEEDLE_ANGLE_DEG = 90;
export const TUNER_DEGREES_PER_CENT =
  TUNER_MAX_NEEDLE_ANGLE_DEG / TUNER_MAX_CENTS_DISPLAY; // 1.8° por cent

export const TUNER_DIAL_GEOMETRY = {
  viewBox: '0 0 200 122',
  cx: 100,
  cy: 105,
  radius: 75,
  needleLength: 67, // Punta a radio 67 (y = 38 en 0°), dentro del arco base de radio 75
  pivotRadius: 6,
} as const;

export function centsToNeedleAngle(cents: number): number {
  if (!Number.isFinite(cents)) {
    return 0;
  }
  const clamped = Math.max(
    -TUNER_MAX_CENTS_DISPLAY,
    Math.min(TUNER_MAX_CENTS_DISPLAY, cents)
  );
  const angle = clamped * TUNER_DEGREES_PER_CENT;
  return Math.round(angle * 1000) / 1000 || 0;
}

export function polarToDialPoint(
  radius: number,
  angleDeg: number,
  cx: number = TUNER_DIAL_GEOMETRY.cx,
  cy: number = TUNER_DIAL_GEOMETRY.cy
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: Math.round((cx + radius * Math.sin(rad)) * 100) / 100,
    y: Math.round((cy - radius * Math.cos(rad)) * 100) / 100,
  };
}

export function describeDialArc(
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number,
  cx: number = TUNER_DIAL_GEOMETRY.cx,
  cy: number = TUNER_DIAL_GEOMETRY.cy
): string {
  const start = polarToDialPoint(radius, startAngleDeg, cx, cy);
  const end = polarToDialPoint(radius, endAngleDeg, cx, cy);
  const largeArcFlag = Math.abs(endAngleDeg - startAngleDeg) > 180 ? 1 : 0;
  const sweepFlag = endAngleDeg >= startAngleDeg ? 1 : 0;
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArcFlag} ${sweepFlag} ${end.x} ${end.y}`;
}

export function formatFrequencyAndCents(
  frequency: number,
  cents: number
): string {
  const safeFreq = Number.isFinite(frequency) ? frequency : 0;
  const safeCents = Number.isFinite(cents) ? cents : 0;
  const normalizedCents = Math.abs(safeCents) < 0.05 ? 0 : safeCents;
  const sign = normalizedCents > 0 ? '+' : '';
  return `${safeFreq.toFixed(1)} Hz · ${sign}${normalizedCents.toFixed(1)} cents`;
}

const DIAL_BASE_ARC_PATH = describeDialArc(
  TUNER_DIAL_GEOMETRY.radius,
  -TUNER_MAX_NEEDLE_ANGLE_DEG,
  TUNER_MAX_NEEDLE_ANGLE_DEG
);

const DIAL_GREEN_ZONE_PATH = describeDialArc(
  TUNER_DIAL_GEOMETRY.radius,
  centsToNeedleAngle(-TUNER_IN_TUNE_TOLERANCE_CENTS),
  centsToNeedleAngle(TUNER_IN_TUNE_TOLERANCE_CENTS)
);

const DIAL_TICKS = (
  [
    { cents: -50, outerR: 81, innerR: 69, stroke: '#94A3B8', strokeWidth: 2 },
    { cents: -25, outerR: 80, innerR: 70, stroke: '#CBD5E1', strokeWidth: 1.5 },
    { cents: 0, outerR: 81, innerR: 69, stroke: '#10B981', strokeWidth: 2.5 },
    { cents: 25, outerR: 80, innerR: 70, stroke: '#CBD5E1', strokeWidth: 1.5 },
    { cents: 50, outerR: 81, innerR: 69, stroke: '#94A3B8', strokeWidth: 2 },
  ] as const
).map((tick) => {
  const angle = centsToNeedleAngle(tick.cents);
  return {
    ...tick,
    angle,
    outer: polarToDialPoint(tick.outerR, angle),
    inner: polarToDialPoint(tick.innerR, angle),
  };
});

// Parámetros de estabilización y transición continua entre notas (Etapa 2 + optimización Etapa 4)
export const STABILIZATION_WINDOW_SIZE = 3; // Mediana de 3 muestras: estabiliza microfluctuaciones con menor latencia (~33 ms)
export const NOTE_JUMP_THRESHOLD_CENTS = 80; // Rango 70–100 cents: separa ajustes de afinación de cambios de nota
export const JUMP_CONFIRMATION_FRAMES = 2; // 2 frames coherentes para saltos ambiguos u octavas/armónicos
export const HIGH_CONFIDENCE_CMNDF_THRESHOLD = 0.045; // Aceptación en 1 frame para saltos no armónicos de muy alta periodicidad
export const SILENCE_CLEAR_FRAMES = 8; // ~133 ms @ 60 fps de frames inválidos consecutivos para pasar a silencio
export const INTERMITTENT_WINDOW_SIZE = 12; // Ventana deslizante para detectar señal débil con -1 intermitentes
export const INTERMITTENT_INVALID_CLEAR_COUNT = 9; // >= 75% de frames inválidos limpia el historial obsoleto

// Límites del umbral RMS adaptativo basado en ruido ambiental
export const ADAPTIVE_RMS_MIN = YIN_DEFAULT_MIN_RMS;
export const ADAPTIVE_RMS_MAX = 0.0045;
export const ADAPTIVE_NOISE_FLOOR_MULTIPLIER = 1.4;

// Control de reanudación del AudioContext suspendido sin spam por frame
export const MAX_AUDIO_CTX_RESUME_ATTEMPTS = 2;
export const AUDIO_CTX_RESUME_COOLDOWN_MS = 1500;

export interface PitchTrackerState {
  recentFreqs: number[];
  pendingJumpFreqs: number[];
  pendingJumpInvalidGap: number;
  consecutiveInvalidFrames: number;
  recentValidity: boolean[];
}

export type PitchFrameAction =
  | { kind: 'detected'; frequency: number; switchedNote: boolean }
  | { kind: 'hold' }
  | { kind: 'silence' };

/**
 * Distancia logarítmica absoluta en cents entre dos frecuencias positivas.
 */
export function getCentsDistance(freqA: number, freqB: number): number {
  if (
    !Number.isFinite(freqA) ||
    !Number.isFinite(freqB) ||
    freqA <= 0 ||
    freqB <= 0
  ) {
    return Infinity;
  }
  return Math.abs(1200 * Math.log2(freqA / freqB));
}

function computeMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export function createPitchTrackerState(): PitchTrackerState {
  return {
    recentFreqs: [],
    pendingJumpFreqs: [],
    pendingJumpInvalidGap: 0,
    consecutiveInvalidFrames: 0,
    recentValidity: [],
  };
}

export function resetPitchTrackerState(state: PitchTrackerState): void {
  state.recentFreqs = [];
  state.pendingJumpFreqs = [];
  state.pendingJumpInvalidGap = 0;
  state.consecutiveInvalidFrames = 0;
  state.recentValidity = [];
}

/**
 * Procesa una medición cruda de frecuencia (Hz o -1) aplicando:
 * - Estabilización por mediana de 3 muestras para ajustes finos dentro de la misma nota.
 * - Aceptación rápida en 1 frame para cambios claros no armónicos con alta confianza YIN (cmndf <= 0.045),
 *   y confirmación en 2 frames coherentes para saltos de menor confianza o múltiplos armónicos (2x/3x),
 *   evitando saltos falsos por armónicos transitorios de 1 frame.
 * - Gestión de silencio consecutivo e intermitente para limpiar el buffer obsoleto sin bloquear
 *   futuras detecciones ni borrar la última medición válida mostrada al usuario.
 */
export function processPitchFrame(
  state: PitchTrackerState,
  rawFreq: number,
  cmndf?: number
): PitchFrameAction {
  const isValid = Number.isFinite(rawFreq) && rawFreq > 0;

  state.recentValidity.push(isValid);
  if (state.recentValidity.length > INTERMITTENT_WINDOW_SIZE) {
    state.recentValidity.shift();
  }

  if (!isValid) {
    state.consecutiveInvalidFrames += 1;

    // Tras 2 frames inválidos consecutivos desde el candidato de salto se descarta la transición pendiente
    if (state.pendingJumpFreqs.length > 0) {
      state.pendingJumpInvalidGap += 1;
      if (state.pendingJumpInvalidGap >= 2) {
        state.pendingJumpFreqs = [];
        state.pendingJumpInvalidGap = 0;
      }
    }

    let invalidInWindow = 0;
    for (let i = 0; i < state.recentValidity.length; i++) {
      if (!state.recentValidity[i]) {
        invalidInWindow += 1;
      }
    }

    const reachedConsecutiveSilence =
      state.consecutiveInvalidFrames >= SILENCE_CLEAR_FRAMES;
    const reachedIntermittentSilence =
      state.recentValidity.length >= INTERMITTENT_WINDOW_SIZE &&
      invalidInWindow >= INTERMITTENT_INVALID_CLEAR_COUNT;

    if (reachedConsecutiveSilence || reachedIntermittentSilence) {
      state.recentFreqs = [];
      state.pendingJumpFreqs = [];
      state.pendingJumpInvalidGap = 0;
      return { kind: 'silence' };
    }

    return { kind: 'hold' };
  }

  // Arranque limpio o recuperación desde silencio: actualización inmediata
  if (state.recentFreqs.length === 0) {
    state.consecutiveInvalidFrames = 0;
    state.pendingJumpFreqs = [];
    state.pendingJumpInvalidGap = 0;
    state.recentFreqs = [rawFreq];
    return { kind: 'detected', frequency: rawFreq, switchedNote: true };
  }

  const currentMedian = computeMedian(state.recentFreqs);
  const diffCents = getCentsDistance(rawFreq, currentMedian);

  // Misma nota o ajuste fino de afinación: suavizado por mediana sin mezclar notas distintas
  if (diffCents < NOTE_JUMP_THRESHOLD_CENTS) {
    state.consecutiveInvalidFrames = 0;
    state.pendingJumpFreqs = [];
    state.pendingJumpInvalidGap = 0;
    state.recentFreqs.push(rawFreq);
    if (state.recentFreqs.length > STABILIZATION_WINDOW_SIZE) {
      state.recentFreqs.shift();
    }
    return {
      kind: 'detected',
      frequency: computeMedian(state.recentFreqs),
      switchedNote: false,
    };
  }

  // Salto significativo (>= 80 cents):
  // Saltos de octava o 3.er armónico siempre exigen 2 frames para rechazar transitorios de ataque;
  // saltos no armónicos con periodicidad extremadamente limpia (cmndf <= 0.045) actualizan de inmediato.
  const isHarmonicMultipleJump =
    Math.abs(diffCents - 1200) < 120 || Math.abs(diffCents - 1902) < 120;

  if (
    !isHarmonicMultipleJump &&
    cmndf !== undefined &&
    Number.isFinite(cmndf) &&
    cmndf <= HIGH_CONFIDENCE_CMNDF_THRESHOLD
  ) {
    state.recentFreqs = [rawFreq];
    state.pendingJumpFreqs = [];
    state.pendingJumpInvalidGap = 0;
    state.consecutiveInvalidFrames = 0;
    return {
      kind: 'detected',
      frequency: rawFreq,
      switchedNote: true,
    };
  }

  if (
    state.pendingJumpFreqs.length === 0 ||
    getCentsDistance(rawFreq, state.pendingJumpFreqs[0]) <
      NOTE_JUMP_THRESHOLD_CENTS
  ) {
    state.pendingJumpFreqs.push(rawFreq);
  } else {
    state.pendingJumpFreqs = [rawFreq];
  }
  state.pendingJumpInvalidGap = 0;

  if (state.pendingJumpFreqs.length >= JUMP_CONFIRMATION_FRAMES) {
    state.recentFreqs = [...state.pendingJumpFreqs];
    state.pendingJumpFreqs = [];
    state.pendingJumpInvalidGap = 0;
    state.consecutiveInvalidFrames = 0;
    return {
      kind: 'detected',
      frequency: computeMedian(state.recentFreqs),
      switchedNote: true,
    };
  }

  // Primer frame de salto sin confirmar: no contamina recentFreqs ni sobreescribe la nota actual
  return { kind: 'hold' };
}

export interface TunerEnvironment {
  hasGetUserMedia: () => boolean;
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createAudioContext: () => AudioContext | null;
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
  now: () => number;
}

export interface TunerControllerCallbacks {
  onActiveChange: (active: boolean) => void;
  onStartingChange: (starting: boolean) => void;
  onErrorChange: (error: string | null) => void;
  onMicMutedChange: (muted: boolean) => void;
  onDetection: (result: PitchDetectionResult) => void;
  onSilence: () => void;
  onResetDetections: () => void;
}

function createBrowserTunerEnvironment(): TunerEnvironment {
  return {
    hasGetUserMedia: () =>
      Boolean(
        typeof navigator !== 'undefined' &&
          navigator.mediaDevices &&
          navigator.mediaDevices.getUserMedia
      ),
    getUserMedia: (constraints) =>
      navigator.mediaDevices.getUserMedia(constraints),
    createAudioContext: () => {
      const AudioCtxClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      return AudioCtxClass ? new AudioCtxClass() : null;
    },
    requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
    now: () => Date.now(),
  };
}

/**
 * Controlador de ciclo de vida de audio para el afinador:
 * - Garantiza un único loop requestAnimationFrame activo por instancia.
 * - Previene activaciones concurrentes y fugas al desmontar durante getUserMedia / resume().
 * - Gestiona eventos de AudioContext (suspended/closed) y MediaStreamTrack (ended/mute/unmute).
 */
export class TunerAudioController {
  private readonly callbacks: TunerControllerCallbacks;
  private readonly env: TunerEnvironment;

  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private rafId: number | null = null;
  private audioBuffer: Float32Array<ArrayBuffer> | null = null;
  private cleanupListeners: (() => void) | null = null;

  private readonly tracker: PitchTrackerState = createPitchTrackerState();
  private sessionId = 0;
  private isStarting = false;
  private isActive = false;
  private isDisposed = false;
  private hasReportedSignal = false;
  private lastReportedResult: PitchDetectionResult | null = null;
  private noiseFloorRms = ADAPTIVE_RMS_MIN * 0.5;

  private isResumingCtx = false;
  private resumeAttempts = 0;
  private lastResumeAttemptAt = 0;
  private hasSuspensionNotice = false;

  constructor(
    callbacks: TunerControllerCallbacks,
    env: TunerEnvironment = createBrowserTunerEnvironment()
  ) {
    this.callbacks = callbacks;
    this.env = env;
  }

  public getIsActive(): boolean {
    return this.isActive;
  }

  public getIsStarting(): boolean {
    return this.isStarting;
  }

  public async start(): Promise<void> {
    if (this.isDisposed || this.isStarting || this.isActive) {
      return;
    }

    this.callbacks.onErrorChange(null);

    if (!this.env.hasGetUserMedia()) {
      this.callbacks.onErrorChange(
        'Tu navegador no permite utilizar el micrófono para el afinador.'
      );
      return;
    }

    this.isStarting = true;
    this.callbacks.onStartingChange(true);
    const sessionId = ++this.sessionId;

    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;

    try {
      stream = await this.env.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });

      if (this.isDisposed || this.sessionId !== sessionId) {
        this.stopStreamTracks(stream);
        return;
      }

      const audioTracks = stream.getAudioTracks();
      if (
        audioTracks.length === 0 ||
        audioTracks.every((track) => track.readyState === 'ended')
      ) {
        this.stopStreamTracks(stream);
        this.stop({
          errorMessage: 'No encontramos un micrófono disponible.',
        });
        return;
      }

      ctx = this.env.createAudioContext();
      if (!ctx) {
        this.stopStreamTracks(stream);
        this.stop({
          errorMessage: 'Tu navegador no es compatible con el sistema de audio.',
        });
        return;
      }

      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      if (this.isDisposed || this.sessionId !== sessionId) {
        this.closeAudioContext(ctx);
        this.stopStreamTracks(stream);
        return;
      }

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      this.mediaStream = stream;
      this.audioCtx = ctx;
      this.analyser = analyser;
      this.sourceNode = source;
      this.audioBuffer = new Float32Array(analyser.fftSize);
      resetPitchTrackerState(this.tracker);
      this.hasReportedSignal = false;
      this.lastReportedResult = null;
      this.noiseFloorRms = ADAPTIVE_RMS_MIN * 0.5;
      this.isResumingCtx = false;
      this.resumeAttempts = 0;
      this.lastResumeAttemptAt = 0;
      this.hasSuspensionNotice = false;

      this.attachSessionListeners(stream, ctx, sessionId);

      const initiallyMuted = audioTracks.every((track) => track.muted);
      this.isStarting = false;
      this.isActive = true;

      this.callbacks.onStartingChange(false);
      this.callbacks.onMicMutedChange(initiallyMuted);
      this.callbacks.onActiveChange(true);

      this.scheduleNextFrame(sessionId);
    } catch (err: unknown) {
      if (ctx && ctx !== this.audioCtx) {
        this.closeAudioContext(ctx);
      }
      if (stream && stream !== this.mediaStream) {
        this.stopStreamTracks(stream);
      }

      if (this.isDisposed || this.sessionId !== sessionId) {
        return;
      }

      console.warn('Error al acceder al micrófono:', err);
      const error = err as { name?: string };

      let errorMessage = 'No pudimos iniciar el afinador. Intentá nuevamente.';
      if (
        error?.name === 'NotAllowedError' ||
        error?.name === 'PermissionDeniedError'
      ) {
        errorMessage =
          'Necesitamos acceso al micrófono para utilizar el afinador.';
      } else if (
        error?.name === 'NotFoundError' ||
        error?.name === 'DevicesNotFoundError'
      ) {
        errorMessage = 'No encontramos un micrófono disponible.';
      }

      this.stop({ errorMessage });
    } finally {
      if (this.sessionId === sessionId && this.isStarting) {
        this.isStarting = false;
        if (!this.isDisposed) {
          this.callbacks.onStartingChange(false);
        }
      }
    }
  }

  public stop(options?: {
    errorMessage?: string | null;
    silent?: boolean;
  }): void {
    // Invalida cualquier arranque o reanudación asincrónica en curso
    this.sessionId += 1;

    // 1. Cancelar requestAnimationFrame
    if (this.rafId !== null) {
      this.env.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    // 2. Remover listeners antes de detener pistas o cerrar el contexto
    if (this.cleanupListeners) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }

    // 3. Detener y liberar todas las pistas del micrófono
    if (this.mediaStream) {
      this.stopStreamTracks(this.mediaStream);
      this.mediaStream = null;
    }

    // 4. Desconectar nodos de audio
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignorar
      }
      this.sourceNode = null;
    }

    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignorar
      }
      this.analyser = null;
    }

    // 5. Cerrar AudioContext si existe
    if (this.audioCtx) {
      this.closeAudioContext(this.audioCtx);
      this.audioCtx = null;
    }

    // 6. Reset completo de estados internos
    this.audioBuffer = null;
    resetPitchTrackerState(this.tracker);
    this.isStarting = false;
    this.isActive = false;
    this.hasReportedSignal = false;
    this.lastReportedResult = null;
    this.noiseFloorRms = ADAPTIVE_RMS_MIN * 0.5;
    this.isResumingCtx = false;
    this.resumeAttempts = 0;
    this.lastResumeAttemptAt = 0;
    this.hasSuspensionNotice = false;

    if (!options?.silent && !this.isDisposed) {
      this.callbacks.onStartingChange(false);
      this.callbacks.onActiveChange(false);
      this.callbacks.onMicMutedChange(false);
      this.callbacks.onResetDetections();

      if (options?.errorMessage !== undefined) {
        this.callbacks.onErrorChange(options.errorMessage);
      } else {
        this.callbacks.onErrorChange(null);
      }
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    this.stop({ silent: true });
  }

  private stopStreamTracks(stream: MediaStream): void {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignorar
      }
    });
  }

  private closeAudioContext(ctx: AudioContext): void {
    if (ctx.state !== 'closed') {
      try {
        const result = ctx.close();
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // Ignorar
          });
        }
      } catch {
        // Ignorar
      }
    }
  }

  private attachSessionListeners(
    stream: MediaStream,
    ctx: AudioContext,
    sessionId: number
  ): void {
    const cleanups: Array<() => void> = [];
    const audioTracks = stream.getAudioTracks();

    const handleTrackEnded = () => {
      if (this.isDisposed || this.sessionId !== sessionId) {
        return;
      }
      const tracks = stream.getAudioTracks();
      if (
        tracks.length <= 1 ||
        tracks.every((track) => track.readyState === 'ended')
      ) {
        this.stop({
          errorMessage:
            'El micrófono se desconectó o dejó de estar disponible. Volvé a activar el afinador.',
        });
      }
    };

    const handleTrackMute = () => {
      if (this.isDisposed || this.sessionId !== sessionId) {
        return;
      }
      resetPitchTrackerState(this.tracker);
      this.reportSilence();
      this.callbacks.onMicMutedChange(true);
    };

    const handleTrackUnmute = () => {
      if (this.isDisposed || this.sessionId !== sessionId) {
        return;
      }
      const allMuted = stream.getAudioTracks().every((track) => track.muted);
      this.callbacks.onMicMutedChange(allMuted);
    };

    audioTracks.forEach((track) => {
      if (typeof track.addEventListener === 'function') {
        track.addEventListener('ended', handleTrackEnded);
        track.addEventListener('mute', handleTrackMute);
        track.addEventListener('unmute', handleTrackUnmute);
        cleanups.push(() => {
          track.removeEventListener('ended', handleTrackEnded);
          track.removeEventListener('mute', handleTrackMute);
          track.removeEventListener('unmute', handleTrackUnmute);
        });
      }
    });

    const handleAudioCtxStateChange = () => {
      if (
        this.isDisposed ||
        this.sessionId !== sessionId ||
        this.audioCtx !== ctx
      ) {
        return;
      }

      if (ctx.state === 'closed') {
        this.stop({
          errorMessage:
            'La sesión de audio se cerró inesperadamente. Volvé a activar el afinador.',
        });
      } else if (ctx.state === 'running') {
        this.resumeAttempts = 0;
        this.isResumingCtx = false;
        if (this.hasSuspensionNotice) {
          this.hasSuspensionNotice = false;
          this.callbacks.onErrorChange(null);
        }
      } else if (ctx.state === 'suspended') {
        resetPitchTrackerState(this.tracker);
        this.reportSilence();
        this.tryResumeAudioContext(ctx, sessionId);
      }
    };

    if (typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', handleAudioCtxStateChange);
      cleanups.push(() => {
        ctx.removeEventListener('statechange', handleAudioCtxStateChange);
      });
    }

    this.cleanupListeners = () => {
      cleanups.forEach((fn) => {
        try {
          fn();
        } catch {
          // Ignorar
        }
      });
    };
  }

  private tryResumeAudioContext(ctx: AudioContext, sessionId: number): void {
    if (
      this.isDisposed ||
      this.sessionId !== sessionId ||
      this.isResumingCtx ||
      ctx.state !== 'suspended'
    ) {
      return;
    }

    if (this.resumeAttempts >= MAX_AUDIO_CTX_RESUME_ATTEMPTS) {
      if (!this.hasSuspensionNotice) {
        this.hasSuspensionNotice = true;
        this.callbacks.onErrorChange(
          'El audio fue pausado por el navegador. Tocá "Detener" y luego "Activar" para reanudar.'
        );
      }
      return;
    }

    const now = this.env.now();
    if (
      this.resumeAttempts > 0 &&
      now - this.lastResumeAttemptAt < AUDIO_CTX_RESUME_COOLDOWN_MS
    ) {
      return;
    }

    this.isResumingCtx = true;
    this.resumeAttempts += 1;
    this.lastResumeAttemptAt = now;

    Promise.resolve(ctx.resume())
      .then(() => {
        this.isResumingCtx = false;
        if (
          this.isDisposed ||
          this.sessionId !== sessionId ||
          this.audioCtx !== ctx
        ) {
          return;
        }

        if (ctx.state === 'running') {
          this.resumeAttempts = 0;
          if (this.hasSuspensionNotice) {
            this.hasSuspensionNotice = false;
            this.callbacks.onErrorChange(null);
          }
        } else if (
          this.resumeAttempts >= MAX_AUDIO_CTX_RESUME_ATTEMPTS &&
          !this.hasSuspensionNotice
        ) {
          this.hasSuspensionNotice = true;
          this.callbacks.onErrorChange(
            'El audio fue pausado por el navegador. Tocá "Detener" y luego "Activar" para reanudar.'
          );
        }
      })
      .catch(() => {
        this.isResumingCtx = false;
        if (
          this.isDisposed ||
          this.sessionId !== sessionId ||
          this.audioCtx !== ctx
        ) {
          return;
        }
        this.resumeAttempts = MAX_AUDIO_CTX_RESUME_ATTEMPTS;
        this.hasSuspensionNotice = true;
        this.callbacks.onErrorChange(
          'El audio fue pausado por el navegador. Tocá "Detener" y luego "Activar" para reanudar.'
        );
      });
  }

  private reportSilence(): void {
    if (this.hasReportedSignal) {
      this.hasReportedSignal = false;
      this.lastReportedResult = null;
      this.callbacks.onSilence();
    }
  }

  private scheduleNextFrame(sessionId: number): void {
    if (this.isDisposed || !this.isActive || this.sessionId !== sessionId) {
      return;
    }
    if (this.rafId !== null) {
      this.env.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.rafId = this.env.requestAnimationFrame(() =>
      this.processFrame(sessionId)
    );
  }

  private processFrame(sessionId: number): void {
    this.rafId = null;

    if (this.isDisposed || !this.isActive || this.sessionId !== sessionId) {
      return;
    }

    const analyser = this.analyser;
    const audioCtx = this.audioCtx;
    const stream = this.mediaStream;

    if (!analyser || !audioCtx || !stream) {
      return;
    }

    // Verificar salud de la pista de micrófono
    const audioTracks = stream.getAudioTracks();
    if (
      audioTracks.length === 0 ||
      audioTracks.every((track) => track.readyState === 'ended')
    ) {
      this.stop({
        errorMessage:
          'El micrófono se desconectó o dejó de estar disponible. Volvé a activar el afinador.',
      });
      return;
    }

    // Verificar estado del AudioContext
    if (audioCtx.state === 'closed') {
      this.stop({
        errorMessage:
          'La sesión de audio se cerró inesperadamente. Volvé a activar el afinador.',
      });
      return;
    }

    if (audioCtx.state === 'suspended') {
      resetPitchTrackerState(this.tracker);
      this.reportSilence();
      this.tryResumeAudioContext(audioCtx, sessionId);
      this.scheduleNextFrame(sessionId);
      return;
    }

    if (audioTracks.every((track) => track.muted)) {
      resetPitchTrackerState(this.tracker);
      this.reportSilence();
      this.scheduleNextFrame(sessionId);
      return;
    }

    let buffer = this.audioBuffer;
    if (!buffer || buffer.length !== analyser.fftSize) {
      buffer = new Float32Array(analyser.fftSize);
      this.audioBuffer = buffer;
    }
    analyser.getFloatTimeDomainData(buffer);

    const effectiveMinRms = Math.max(
      ADAPTIVE_RMS_MIN,
      Math.min(
        ADAPTIVE_RMS_MAX,
        this.noiseFloorRms * ADAPTIVE_NOISE_FLOOR_MULTIPLIER
      )
    );

    const detection = detectPitchAdaptive(buffer, audioCtx.sampleRate, {
      minRmsThreshold: effectiveMinRms,
    });

    // Estimación adaptativa del piso de ruido ambiental solo en frames sin periodicidad musical
    if (
      detection.frequency <= 0 &&
      Number.isFinite(detection.rms) &&
      detection.rms > 0
    ) {
      const clampedRms = Math.min(detection.rms, 0.006);
      this.noiseFloorRms = this.noiseFloorRms * 0.92 + clampedRms * 0.08;
    }

    const action = processPitchFrame(
      this.tracker,
      detection.frequency,
      detection.frequency > 0 ? detection.cmndf : undefined
    );

    if (action.kind === 'detected') {
      const pitchResult = getNoteFromFrequency(action.frequency);
      if (pitchResult) {
        const prev = this.lastReportedResult;
        const hasChanged =
          !this.hasReportedSignal ||
          !prev ||
          prev.note !== pitchResult.note ||
          prev.frequency !== pitchResult.frequency ||
          prev.cents !== pitchResult.cents ||
          prev.inTune !== pitchResult.inTune;
        if (hasChanged) {
          this.hasReportedSignal = true;
          this.lastReportedResult = pitchResult;
          this.callbacks.onDetection(pitchResult);
        }
      }
    } else if (action.kind === 'silence') {
      // NOTA: lastValidDetection se conserva en el componente sin bloquear nuevas detecciones
      this.reportSilence();
    }

    this.scheduleNextFrame(sessionId);
  }
}

export const Tuner: React.FC = () => {
  const [isActive, setIsActive] = useState<boolean>(false);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);

  // Detección activa en tiempo real (mientras hay señal válida)
  const [currentDetection, setCurrentDetection] =
    useState<PitchDetectionResult | null>(null);
  // Última detección válida que conserva note, frequency, cents, inTune y tuningStatus en silencio
  const [lastValidDetection, setLastValidDetection] =
    useState<PitchDetectionResult | null>(null);
  // Indicador de si el micrófono está recibiendo señal válida en este instante
  const [hasAudioSignal, setHasAudioSignal] = useState<boolean>(false);

  const controllerRef = useRef<TunerAudioController | null>(null);

  useEffect(() => {
    const controller = new TunerAudioController({
      onActiveChange: setIsActive,
      onStartingChange: setIsStarting,
      onErrorChange: setErrorMessage,
      onMicMutedChange: setIsMicMuted,
      onDetection: (pitchResult) => {
        setHasAudioSignal(true);
        setCurrentDetection(pitchResult);
        setLastValidDetection(pitchResult);
      },
      onSilence: () => {
        setHasAudioSignal(false);
        setCurrentDetection(null);
      },
      onResetDetections: () => {
        setHasAudioSignal(false);
        setCurrentDetection(null);
        setLastValidDetection(null);
      },
    });

    controllerRef.current = controller;

    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, []);

  const stopTuner = useCallback(() => {
    controllerRef.current?.stop();
  }, []);

  const startTuner = useCallback(() => {
    void controllerRef.current?.start();
  }, []);

  // Medición a renderizar: la detección activa en tiempo real o la última medición válida congelada
  const displayedResult = currentDetection || lastValidDetection;
  const isShowingLastReading =
    isActive && Boolean(displayedResult) && !hasAudioSignal;

  // Ángulo calibrado de la aguja sobre el semicírculo de 180°:
  // angle = clamp(cents, -50, 50) * 1.8 (-90° en -50 cents, 0° en 0 cents, +90° en +50 cents)
  const needleAngle =
    isActive && displayedResult
      ? centsToNeedleAngle(displayedResult.cents)
      : 0;

  const needleColor =
    !isActive || !displayedResult
      ? '#94A3B8'
      : displayedResult.inTune
      ? '#10B981'
      : '#F59E0B';

  return (
    <div
      id="lesson-tuner-section"
      className="bg-white rounded-[28px] border border-slate-200/90 shadow-2xs overflow-hidden select-none flex flex-col justify-between"
    >
      {/* Encabezado del Afinador */}
      <div className="p-4 sm:p-5 pb-3 flex items-center justify-between border-b border-slate-100">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#E8F3F8] text-[#00537A] flex items-center justify-center shrink-0">
            <Mic className="w-5 h-5" />
          </div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Tuner
          </h2>
        </div>

        {/* Estado y botón de activación rápida */}
        <div>
          {isActive ? (
            <button
              id="btn-tuner-deactivate-header"
              type="button"
              aria-label="Desactivar micrófono del afinador"
              onClick={stopTuner}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold transition cursor-pointer"
            >
              <MicOff className="w-3.5 h-3.5" />
              <span>Detener</span>
            </button>
          ) : (
            <button
              id="btn-tuner-activate-header"
              type="button"
              aria-label="Activar afinador"
              disabled={isStarting}
              onClick={startTuner}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E8F3F8] hover:bg-indigo-50 text-[#00537A] text-xs font-semibold transition cursor-pointer disabled:opacity-60 disabled:cursor-wait"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{isStarting ? 'Activando...' : 'Activar'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Contenido Principal: Medidor de Aguja Radial estilo Mockup */}
      <div className="p-5 sm:p-6 flex flex-col items-center justify-center flex-1">
        {errorMessage && (
          <div
            id="tuner-error-alert"
            className="w-full mb-3 p-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs font-semibold"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Dial de Aguja Semicircular */}
        <div className="relative w-full max-w-[240px] flex flex-col items-center">
          <svg
            id="tuner-dial-svg"
            viewBox={TUNER_DIAL_GEOMETRY.viewBox}
            className="w-full overflow-visible select-none"
          >
            {/* Arco base semicircular exacto: centro (100, 105), radio 75, -90° a +90° */}
            <path
              id="tuner-base-arc"
              d={DIAL_BASE_ARC_PATH}
              fill="none"
              stroke="#E2E8F0"
              strokeWidth="4"
              strokeLinecap="round"
            />

            {/* Zona afinada central verde: exactamente -5 a +5 cents (-9° a +9°) sobre el mismo arco */}
            <path
              id="tuner-green-zone"
              d={DIAL_GREEN_ZONE_PATH}
              fill="none"
              stroke="#10B981"
              strokeWidth="5"
              strokeLinecap="butt"
            />

            {/* Ticks radiales de calibración en el mismo sistema polar (-50, -25, 0, +25, +50 cents) */}
            {DIAL_TICKS.map((tick) => (
              <line
                key={tick.cents}
                data-tick-cents={tick.cents}
                x1={tick.outer.x}
                y1={tick.outer.y}
                x2={tick.inner.x}
                y2={tick.inner.y}
                stroke={tick.stroke}
                strokeWidth={tick.strokeWidth}
                strokeLinecap="round"
              />
            ))}

            {/* Etiquetas de valores alineadas con las marcas de -50, 0 y +50 cents */}
            <text x="25" y="119" fill="#94A3B8" fontSize="10" fontWeight="bold" textAnchor="middle">-50</text>
            <text x="100" y="17" fill="#10B981" fontSize="11" fontWeight="bold" textAnchor="middle">0</text>
            <text x="175" y="119" fill="#94A3B8" fontSize="10" fontWeight="bold" textAnchor="middle">+50</text>

            {/* Aguja dinámica: rotación exclusiva en espacio SVG con pivote explícito (100, 105) sin conflictos CSS */}
            <g
              id="tuner-needle-group"
              transform={`rotate(${needleAngle}, ${TUNER_DIAL_GEOMETRY.cx}, ${TUNER_DIAL_GEOMETRY.cy})`}
              opacity={isShowingLastReading ? 0.65 : 1}
            >
              <line
                id="tuner-needle-line"
                x1={TUNER_DIAL_GEOMETRY.cx}
                y1={TUNER_DIAL_GEOMETRY.cy}
                x2={TUNER_DIAL_GEOMETRY.cx}
                y2={TUNER_DIAL_GEOMETRY.cy - TUNER_DIAL_GEOMETRY.needleLength}
                stroke={needleColor}
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle
                id="tuner-needle-pivot"
                cx={TUNER_DIAL_GEOMETRY.cx}
                cy={TUNER_DIAL_GEOMETRY.cy}
                r={TUNER_DIAL_GEOMETRY.pivotRadius}
                fill={needleColor}
              />
            </g>
          </svg>

          {/* Nota Detectada, Frecuencia y Desviación en Cents en el centro inferior */}
          <div className="flex flex-col items-center justify-center -mt-1 min-h-[52px]">
            {isActive ? (
              displayedResult ? (
                <>
                  <span
                    id="tuner-detected-note"
                    className={`text-3xl sm:text-4xl font-black tracking-tight transition-opacity duration-150 ${
                      displayedResult.inTune
                        ? 'text-emerald-600'
                        : 'text-slate-900'
                    } ${isShowingLastReading ? 'opacity-65' : 'opacity-100'}`}
                  >
                    {displayedResult.note}
                  </span>
                  <span
                    id="tuner-detected-freq"
                    className={`text-xs font-semibold text-slate-400 font-mono transition-opacity duration-150 ${
                      isShowingLastReading ? 'opacity-70' : 'opacity-100'
                    }`}
                  >
                    {formatFrequencyAndCents(
                      displayedResult.frequency,
                      displayedResult.cents
                    )}
                  </span>
                  <span
                    id="tuner-signal-status"
                    className="text-[11px] font-medium text-slate-400 mt-0.5 min-h-[16px]"
                  >
                    {isMicMuted
                      ? 'Micrófono silenciado'
                      : isShowingLastReading
                      ? 'Última lectura'
                      : 'Señal activa'}
                  </span>
                </>
              ) : (
                <span className="text-xs font-semibold text-slate-400 animate-pulse">
                  {isMicMuted ? 'Micrófono silenciado' : 'Tocá una nota...'}
                </span>
              )
            ) : (
              <button
                type="button"
                disabled={isStarting}
                onClick={startTuner}
                className="text-xs font-bold text-[#4361EE] hover:underline cursor-pointer disabled:opacity-60 disabled:cursor-wait"
              >
                {isStarting ? 'Activando...' : 'Toca para activar'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

