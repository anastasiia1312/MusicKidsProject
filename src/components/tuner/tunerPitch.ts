/**
 * Algoritmos y cálculos musicales para el afinador digital cromático
 * - Algoritmo YIN (CMNDF: Cumulative Mean Normalized Difference Function) con aceleración FFT exacta
 * - Eliminación de componente DC, interpolación parabólica y protección contra errores de octava
 * - Rango unificado: 48 Hz – 2000 Hz (cubre A1 = 55 Hz hasta A6 = 1760 Hz con margen de desafinación)
 * - Conversión de frecuencia a nota cromática (A4 = 440 Hz) y desviación en cents (-50 a +50 cents)
 */

export interface PitchDetectionResult {
  frequency: number; // en Hz
  note: string; // ej. "C", "C#", "D", "G"
  cents: number; // Desviación en cents (-50 a +50, precisión a 0.1 cents)
  inTune: boolean; // ±5 cents de tolerancia
  tuningStatus: 'very_low' | 'low' | 'in_tune' | 'high' | 'very_high';
}

export const TUNER_MIN_FREQ = 48; // Hz (margen inferior para A1 = 55 Hz desafinado)
export const TUNER_MAX_FREQ = 2000; // Hz (margen superior para A6 = 1760 Hz desafinado)
export const TUNER_IN_TUNE_TOLERANCE_CENTS = 5; // Tolerancia única de afinación (±5 cents)
export const YIN_DEFAULT_THRESHOLD = 0.20;
export const YIN_DEFAULT_MIN_RMS = 0.0008;
export const YIN_HIGH_PASS_CUTOFF_HZ = 35; // Elimina DC y rumble < 35 Hz conservando A1 = 55 Hz

export interface AdaptivePitchResult {
  frequency: number; // Frecuencia fundamental en Hz, o -1 si no hay señal periódica fiable
  cmndf: number; // Mínimo CMNDF del período elegido (0 = periodicidad perfecta, 1 = sin periodicidad)
  rms: number; // Nivel RMS post-HPF de la ventana analizada más reciente
  windowSize: number; // Tamaño efectivo de la ventana utilizada (1024, 2048 o 4096)
}

export interface AdaptivePitchOptions {
  minRmsThreshold?: number;
  yinThreshold?: number;
  useHighPassFilter?: boolean;
}

const NOTE_STRINGS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// Buffers reutilizables para evitar asignaciones de memoria por frame (~0 bytes/frame en régimen)
interface FftScratch {
  aRe: Float64Array;
  aIm: Float64Array;
  bRe: Float64Array;
  bIm: Float64Array;
}

const fftScratchCache = new Map<number, FftScratch>();
let filteredScratch = new Float64Array(4096);
let diffScratch = new Float64Array(2048);
let cmndfScratch = new Float64Array(2048);

function getFftScratch(nFft: number): FftScratch {
  let scratch = fftScratchCache.get(nFft);
  if (!scratch) {
    scratch = {
      aRe: new Float64Array(nFft),
      aIm: new Float64Array(nFft),
      bRe: new Float64Array(nFft),
      bIm: new Float64Array(nFft),
    };
    fftScratchCache.set(nFft, scratch);
  }
  return scratch;
}

function ensureWorkBuffers(size: number, maxTau: number): void {
  if (filteredScratch.length < size) {
    filteredScratch = new Float64Array(size);
  }
  if (diffScratch.length <= maxTau) {
    diffScratch = new Float64Array(maxTau + 1);
    cmndfScratch = new Float64Array(maxTau + 1);
  }
}

/**
 * FFT Radix-2 Cooley-Tukey in-place en precisión Float64 para calcular exactamente
 * la correlación cruzada de la función de diferencia YIN en O(N log N).
 */
function radix2Fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;

  // Permutación bit-reversal
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;

      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;

        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Convierte una frecuencia en Hz a la nota musical más cercana y calcula la desviación en cents.
 * Basado en la afinación estándar A4 = 440 Hz (MIDI 69).
 */
export function getNoteFromFrequency(frequency: number): PitchDetectionResult | null {
  if (
    !Number.isFinite(frequency) ||
    frequency < TUNER_MIN_FREQ ||
    frequency > TUNER_MAX_FREQ
  ) {
    return null;
  }

  // Número de nota MIDI fraccionario: 69 + 12 * log2(f / 440)
  const midiFractional = 69 + 12 * Math.log2(frequency / 440);
  const midiNearest = Math.round(midiFractional);

  // Frecuencia de referencia exacta y desviación en cents con precisión decimal (0.1 cents)
  const referenceFrequency = 440 * Math.pow(2, (midiNearest - 69) / 12);
  const rawCents = 1200 * Math.log2(frequency / referenceFrequency);
  const clampedCents = Math.max(-50, Math.min(50, rawCents));
  const cents = Math.round(clampedCents * 10) / 10 || 0;

  // Nombre de la nota cromática (0 = C, 1 = C#, ..., 9 = A, etc.)
  const noteIndex = ((midiNearest % 12) + 12) % 12;
  const noteName = NOTE_STRINGS[noteIndex];

  const inTune = Math.abs(cents) <= TUNER_IN_TUNE_TOLERANCE_CENTS;

  let tuningStatus: PitchDetectionResult['tuningStatus'] = 'in_tune';
  if (cents < -20) {
    tuningStatus = 'very_low';
  } else if (cents < -TUNER_IN_TUNE_TOLERANCE_CENTS) {
    tuningStatus = 'low';
  } else if (cents > 20) {
    tuningStatus = 'very_high';
  } else if (cents > TUNER_IN_TUNE_TOLERANCE_CENTS) {
    tuningStatus = 'high';
  }

  return {
    frequency: Math.round(frequency * 10) / 10,
    note: noteName,
    cents,
    inTune,
    tuningStatus,
  };
}

/**
 * Calcula el RMS sobre la porción más reciente de `filteredScratch[0..totalSize-1]`,
 * tomando el máximo entre la ventana `sliceLen` y su mitad más reciente para reaccionar
 * rápido al ataque de una cuerda.
 */
function computeTailRms(totalSize: number, sliceLen: number): number {
  const start = totalSize - sliceLen;
  const recentHalfStart = totalSize - (sliceLen >> 1);
  let sumAll = 0;
  let sumRecent = 0;

  for (let i = start; i < totalSize; i++) {
    const val = filteredScratch[i];
    const sq = val * val;
    sumAll += sq;
    if (i >= recentHalfStart) {
      sumRecent += sq;
    }
  }

  const rmsAll = sumAll / sliceLen;
  const rmsRecent = sumRecent / (totalSize - recentHalfStart);
  return Math.sqrt(Math.max(rmsAll, rmsRecent));
}

/**
 * Ejecuta YIN-FFT alineado a la cola más reciente (`totalSize - sliceLen .. totalSize - 1`)
 * de `filteredScratch`, comparando siempre las muestras más nuevas hacia atrás en el tiempo
 * para eliminar el retraso de llenado hasta el inicio del buffer.
 */
function runYinOnFilteredTail(
  totalSize: number,
  sliceLen: number,
  sampleRate: number,
  minFreq: number,
  maxFreq: number,
  yinThreshold: number
): { frequency: number; cmndf: number } {
  const minPeriod = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxPeriod = Math.min(
    Math.ceil(sampleRate / minFreq),
    Math.floor(sliceLen / 2) - 2
  );
  const maxTau = maxPeriod + 1;
  const integrationWindow = Math.min(Math.floor(sliceLen / 2), sliceLen - maxTau);

  if (
    integrationWindow < 32 ||
    maxPeriod <= minPeriod + 1 ||
    maxTau >= sliceLen
  ) {
    return { frequency: -1, cmndf: 1 };
  }

  ensureWorkBuffers(totalSize, maxTau);

  let nFft = 1;
  while (nFft < integrationWindow + maxTau) {
    nFft <<= 1;
  }

  const { aRe, aIm, bRe, bIm } = getFftScratch(nFft);
  aRe.fill(0);
  aIm.fill(0);
  bRe.fill(0);
  bIm.fill(0);

  // Lectura invertida desde la muestra más reciente (totalSize - 1) hacia atrás:
  // d(tau) = sum_{j=0}^{W-1} (x[N-1-j] - x[N-1-j-tau])^2
  let energy0 = 0;
  const tailIndex = totalSize - 1;
  for (let j = 0; j < integrationWindow; j++) {
    const val = filteredScratch[tailIndex - j];
    aRe[j] = val;
    energy0 += val * val;
  }

  if (!Number.isFinite(energy0) || energy0 <= 1e-12) {
    return { frequency: -1, cmndf: 1 };
  }

  const bLen = integrationWindow + maxTau;
  for (let j = 0; j < bLen; j++) {
    bRe[j] = filteredScratch[tailIndex - j];
  }

  radix2Fft(aRe, aIm, false);
  radix2Fft(bRe, bIm, false);

  for (let i = 0; i < nFft; i++) {
    const re = aRe[i] * bRe[i] + aIm[i] * bIm[i];
    const im = aRe[i] * bIm[i] - aIm[i] * bRe[i];
    aRe[i] = re;
    aIm[i] = im;
  }

  radix2Fft(aRe, aIm, true);

  cmndfScratch[0] = 1;
  let energyTau = energy0;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    const outgoing = filteredScratch[tailIndex - (tau - 1)];
    const incoming = filteredScratch[tailIndex - (tau - 1 + integrationWindow)];
    energyTau += incoming * incoming - outgoing * outgoing;

    let d = energy0 + energyTau - 2 * aRe[tau];
    if (d < 0) {
      d = 0;
    }

    diffScratch[tau] = d;
    runningSum += d;
    cmndfScratch[tau] = runningSum > 0 ? (d * tau) / runningSum : 1;
  }

  // Primer mínimo local estricto por debajo del umbral YIN
  let bestTau = -1;
  for (let tau = 2; tau <= maxPeriod; tau++) {
    if (cmndfScratch[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmndfScratch[tau + 1] < cmndfScratch[tau]) {
        tau++;
      }
      if (
        tau <= maxPeriod &&
        cmndfScratch[tau] <= cmndfScratch[tau - 1] &&
        cmndfScratch[tau] <= cmndfScratch[tau + 1]
      ) {
        bestTau = tau;
      }
      break;
    }
  }

  if (bestTau === -1) {
    return { frequency: -1, cmndf: 1 };
  }

  // Desambiguación de armónicos dominantes (2x y 3x período) dentro de la ventana actual
  if (cmndfScratch[bestTau] > 0.005) {
    let chosenTau = bestTau;
    let chosenVal = cmndfScratch[bestTau];

    for (const mult of [2, 3]) {
      const approxTau = bestTau * mult;
      if (approxTau > maxPeriod) {
        continue;
      }

      const searchRadius = Math.max(2, Math.round(bestTau * 0.08));
      const lo = Math.max(minPeriod, approxTau - searchRadius);
      const hi = Math.min(maxPeriod, approxTau + searchRadius);

      let localTau = -1;
      let localMin = chosenVal;
      for (let t = lo; t <= hi; t++) {
        if (
          cmndfScratch[t] < localMin &&
          cmndfScratch[t] <= cmndfScratch[t - 1] &&
          cmndfScratch[t] <= cmndfScratch[t + 1]
        ) {
          localMin = cmndfScratch[t];
          localTau = t;
        }
      }

      if (
        localTau !== -1 &&
        localMin < chosenVal * 0.72 &&
        chosenVal - localMin >= 0.004 &&
        localMin < yinThreshold
      ) {
        chosenTau = localTau;
        chosenVal = localMin;
      }
    }

    bestTau = chosenTau;
  }

  const bestCmndf = cmndfScratch[bestTau];

  // Interpolación parabólica sobre diff para precisión submuestra
  let refinedPeriod = bestTau;
  const y1 = diffScratch[bestTau - 1];
  const y2 = diffScratch[bestTau];
  const y3 = diffScratch[bestTau + 1];
  const denominator = y1 - 2 * y2 + y3;

  if (Number.isFinite(denominator) && Math.abs(denominator) > 1e-12) {
    const delta = (y1 - y3) / (2 * denominator);
    if (Number.isFinite(delta) && Math.abs(delta) <= 1) {
      refinedPeriod = bestTau + delta;
    }
  }

  if (!Number.isFinite(refinedPeriod) || refinedPeriod <= 0) {
    return { frequency: -1, cmndf: 1 };
  }

  const fundamentalFreq = sampleRate / refinedPeriod;
  if (
    !Number.isFinite(fundamentalFreq) ||
    fundamentalFreq < minFreq ||
    fundamentalFreq > maxFreq
  ) {
    return { frequency: -1, cmndf: 1 };
  }

  return { frequency: fundamentalFreq, cmndf: bestCmndf };
}

/**
 * Verificación directa O(W) sobre el buffer completo ya filtrado para confirmar si una
 * detección en ventana corta (1024/2048) corresponde en realidad al 2.º o 3.er armónico
 * de una cuerda grave cuya fundamental cabe en el buffer de 4096 muestras.
 */
function verifySubharmonicOnFilteredTail(
  totalSize: number,
  sampleRate: number,
  candidateFreq: number,
  yinThreshold: number
): { frequency: number; cmndf: number } | null {
  const baseTau = sampleRate / candidateFreq;
  const maxPeriod = Math.ceil(sampleRate / TUNER_MIN_FREQ);
  if (Math.round(baseTau * 2) > maxPeriod) {
    return null;
  }

  const integrationWindow = Math.min(
    Math.floor(totalSize / 2),
    Math.max(512, Math.round(baseTau * 2))
  );
  if (integrationWindow < 64 || Math.round(baseTau * 2) + integrationWindow + 2 >= totalSize) {
    return null;
  }

  const tailIndex = totalSize - 1;
  const evalNormalizedDiff = (tau: number): number => {
    let diffSum = 0;
    let e0 = 0;
    let eTau = 0;
    for (let j = 0; j < integrationWindow; j++) {
      const a = filteredScratch[tailIndex - j];
      const b = filteredScratch[tailIndex - j - tau];
      const d = a - b;
      diffSum += d * d;
      e0 += a * a;
      eTau += b * b;
    }
    const denom = e0 + eTau;
    return denom > 1e-12 ? diffSum / denom : 1;
  };

  const t1 = Math.round(baseTau);
  const nd1 = evalNormalizedDiff(t1);
  if (nd1 <= 0.005) {
    // Periodicidad prácticamente exacta en el período candidato: no degradar a subarmónico
    return null;
  }

  let bestTau = t1;
  let bestNd = nd1;

  for (const mult of [2, 3]) {
    const approxTau = Math.round(baseTau * mult);
    if (approxTau > maxPeriod || approxTau + integrationWindow + 1 >= totalSize) {
      continue;
    }

    const searchRadius = Math.max(2, Math.round(baseTau * 0.06));
    const lo = Math.max(2, approxTau - searchRadius);
    const hi = Math.min(maxPeriod, approxTau + searchRadius);

    let localTau = -1;
    let localNd = bestNd;
    for (let t = lo; t <= hi; t++) {
      if (t + integrationWindow + 1 >= totalSize) {
        break;
      }
      const nd = evalNormalizedDiff(t);
      if (nd < localNd) {
        localNd = nd;
        localTau = t;
      }
    }

    if (
      localTau !== -1 &&
      localNd < bestNd * 0.65 &&
      bestNd - localNd >= 0.006 &&
      localNd < yinThreshold
    ) {
      bestTau = localTau;
      bestNd = localNd;
    }
  }

  if (bestTau === t1) {
    return null;
  }

  // Refinamiento parabólico sobre nd alrededor del período fundamental hallado
  let refinedTau = bestTau;
  if (bestTau > 2 && bestTau + integrationWindow + 2 < totalSize) {
    const y1 = evalNormalizedDiff(bestTau - 1);
    const y2 = bestNd;
    const y3 = evalNormalizedDiff(bestTau + 1);
    const denom = y1 - 2 * y2 + y3;
    if (Number.isFinite(denom) && Math.abs(denom) > 1e-12) {
      const delta = (y1 - y3) / (2 * denom);
      if (Number.isFinite(delta) && Math.abs(delta) <= 1) {
        refinedTau = bestTau + delta;
      }
    }
  }

  const freq = sampleRate / refinedTau;
  if (!Number.isFinite(freq) || freq < TUNER_MIN_FREQ || freq > TUNER_MAX_FREQ) {
    return null;
  }

  return { frequency: freq, cmndf: bestNd };
}

/**
 * Detector adaptativo YIN-FFT alineado a las muestras más recientes del buffer PCM.
 *
 * Estrategia multiescala sobre un único buffer (4096 muestras recomendadas):
 * 1. Preprocesa el buffer una sola vez (eliminación de DC + filtro pasa-altos de 1.er orden a 35 Hz)
 *    para eliminar rumble ambiental sin introducir transitorios en las subventanas finales.
 * 2. Ventana rápida de 1024 muestras (~21 ms @ 48 kHz) para frecuencias medias y altas (>= 135 Hz),
 *    con verificación subarmónica O(W) para evitar enganches en 2.º/3.er armónico de cuerdas graves.
 * 3. Fallback a 2048 muestras (~42 ms) para notas graves/medias (>= 72 Hz) y señales con ruido.
 * 4. Fallback a 4096 muestras (~85 ms) para notas muy graves (48–72 Hz, ej. A1 = 55 Hz) o ambiguas.
 */
export function detectPitchAdaptive(
  buffer: Float32Array,
  sampleRate: number,
  options?: AdaptivePitchOptions
): AdaptivePitchResult {
  const size = buffer.length;
  const minRmsThreshold = options?.minRmsThreshold ?? YIN_DEFAULT_MIN_RMS;
  const yinThreshold = options?.yinThreshold ?? YIN_DEFAULT_THRESHOLD;
  const useHighPassFilter = options?.useHighPassFilter ?? true;

  if (
    size < 64 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(minRmsThreshold) ||
    !Number.isFinite(yinThreshold)
  ) {
    return { frequency: -1, cmndf: 1, rms: 0, windowSize: size };
  }

  ensureWorkBuffers(size, Math.ceil(sampleRate / TUNER_MIN_FREQ) + 2);

  // 1. Validación finita, eliminación de componente DC y filtro pasa-altos 35 Hz en una sola pasada
  let mean = 0;
  for (let i = 0; i < size; i++) {
    const val = buffer[i];
    if (!Number.isFinite(val)) {
      return { frequency: -1, cmndf: 1, rms: 0, windowSize: size };
    }
    mean += val;
  }
  mean /= size;

  if (useHighPassFilter) {
    const rc = 1 / (2 * Math.PI * YIN_HIGH_PASS_CUTOFF_HZ);
    const dt = 1 / sampleRate;
    const alpha = rc / (rc + dt);
    let prevX = buffer[0] - mean;
    let prevY = 0;
    filteredScratch[0] = 0;
    for (let i = 1; i < size; i++) {
      const x = buffer[i] - mean;
      const y = alpha * (prevY + x - prevX);
      filteredScratch[i] = y;
      prevX = x;
      prevY = y;
    }
  } else {
    for (let i = 0; i < size; i++) {
      filteredScratch[i] = buffer[i] - mean;
    }
  }

  // 2. Plan de ventanas adaptativas según el tamaño disponible del buffer (sin prefijos de ceros)
  const windows: Array<{ len: number; minFreq: number; checkSubBelow: number }> = [];
  if (size >= 4096) {
    windows.push({ len: 1024, minFreq: 135, checkSubBelow: 460 });
    windows.push({ len: 2048, minFreq: 72, checkSubBelow: 220 });
    windows.push({ len: 4096, minFreq: TUNER_MIN_FREQ, checkSubBelow: 0 });
  } else if (size >= 2048) {
    windows.push({ len: 1024, minFreq: 135, checkSubBelow: 460 });
    windows.push({ len: size, minFreq: TUNER_MIN_FREQ, checkSubBelow: 0 });
  } else {
    windows.push({ len: size, minFreq: TUNER_MIN_FREQ, checkSubBelow: 0 });
  }

  let latestRms = 0;

  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    const rms = computeTailRms(size, w.len);
    if (i === 0) {
      latestRms = rms;
    }

    if (!Number.isFinite(rms) || rms < minRmsThreshold) {
      // Si incluso la ventana más reciente está claramente en silencio, evitar trabajo innecesario
      if (i === 0 && rms < minRmsThreshold * 0.7) {
        return { frequency: -1, cmndf: 1, rms, windowSize: w.len };
      }
      continue;
    }

    // Señales débiles próximas al piso RMS exigen periodicidad ligeramente más limpia
    const effectiveYinThreshold =
      rms < minRmsThreshold * 1.5
        ? Math.min(yinThreshold, 0.16)
        : yinThreshold;

    const hit = runYinOnFilteredTail(
      size,
      w.len,
      sampleRate,
      w.minFreq,
      TUNER_MAX_FREQ,
      effectiveYinThreshold
    );

    if (hit.frequency > 0) {
      if (w.checkSubBelow > 0 && hit.frequency < w.checkSubBelow) {
        const sub = verifySubharmonicOnFilteredTail(
          size,
          sampleRate,
          hit.frequency,
          yinThreshold
        );
        if (sub) {
          return {
            frequency: sub.frequency,
            cmndf: sub.cmndf,
            rms,
            windowSize: Math.min(size, w.len * 2),
          };
        }
      }

      return {
        frequency: hit.frequency,
        cmndf: hit.cmndf,
        rms,
        windowSize: w.len,
      };
    }
  }

  return {
    frequency: -1,
    cmndf: 1,
    rms: latestRms,
    windowSize: windows[windows.length - 1].len,
  };
}

/**
 * Wrapper retrocompatible del algoritmo YIN-FFT adaptativo para detección de frecuencia fundamental.
 * Retorna la frecuencia detectada en Hz (48–2000 Hz) o -1 si no hay señal periódica fiable.
 */
export function autoCorrelate(
  buffer: Float32Array,
  sampleRate: number,
  minRmsThreshold = YIN_DEFAULT_MIN_RMS,
  yinThreshold = YIN_DEFAULT_THRESHOLD
): number {
  return detectPitchAdaptive(buffer, sampleRate, {
    minRmsThreshold,
    yinThreshold,
  }).frequency;
}
