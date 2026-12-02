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
export const YIN_DEFAULT_THRESHOLD = 0.15;
export const YIN_DEFAULT_MIN_RMS = 0.0015;

const NOTE_STRINGS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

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
 * Algoritmo YIN (Cumulative Mean Normalized Difference Function) para detección
 * de frecuencia fundamental (pitch) a partir del buffer PCM.
 *
 * - Elimina el componente DC antes del análisis.
 * - Utiliza una ventana de comparación fija W para todos los retardos (sin sesgo por lag).
 * - Calcula la función de diferencia exacta d(tau) = E0 + E(tau) - 2*r(tau) vía FFT Radix-2.
 * - Busca el primer mínimo local estricto por debajo del umbral YIN (0.15 por defecto).
 * - Aplica desambiguación de armónicos dominantes (2x/3x) e interpolación parabólica sobre d(tau).
 * - Retorna -1 si la señal es silencio, ruido no periódico, baja confianza o fuera de 48–2000 Hz.
 */
export function autoCorrelate(
  buffer: Float32Array,
  sampleRate: number,
  minRmsThreshold = YIN_DEFAULT_MIN_RMS,
  yinThreshold = YIN_DEFAULT_THRESHOLD
): number {
  const size = buffer.length;
  if (
    size < 64 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(minRmsThreshold) ||
    !Number.isFinite(yinThreshold)
  ) {
    return -1;
  }

  // 1. Eliminación del componente DC y cálculo de energía RMS
  let mean = 0;
  for (let i = 0; i < size; i++) {
    const val = buffer[i];
    if (!Number.isFinite(val)) {
      return -1;
    }
    mean += val;
  }
  mean /= size;

  const centered = new Float64Array(size);
  let sumSquares = 0;
  for (let i = 0; i < size; i++) {
    const val = buffer[i] - mean;
    centered[i] = val;
    sumSquares += val * val;
  }

  const rms = Math.sqrt(sumSquares / size);
  if (!Number.isFinite(rms) || rms < minRmsThreshold) {
    return -1; // Silencio o señal por debajo del umbral RMS
  }

  // 2. Límites de período a partir del sampleRate real y ventana de integración fija W
  const minPeriod = Math.max(2, Math.floor(sampleRate / TUNER_MAX_FREQ));
  const maxPeriod = Math.ceil(sampleRate / TUNER_MIN_FREQ);
  const maxTau = maxPeriod + 1;
  const integrationWindow = Math.min(Math.floor(size / 2), size - maxTau);

  if (
    integrationWindow < 32 ||
    maxPeriod <= minPeriod + 1 ||
    maxTau >= size
  ) {
    return -1;
  }

  // 3. Función de diferencia exacta YIN: d(tau) = sum_{j=0}^{W-1} (x[j] - x[j + tau])^2
  //    Expandida como E0 + E(tau) - 2 * r(tau), con r(tau) calculado sin aliasing vía FFT
  let nFft = 1;
  while (nFft < integrationWindow + maxTau) {
    nFft <<= 1;
  }

  const aRe = new Float64Array(nFft);
  const aIm = new Float64Array(nFft);
  const bRe = new Float64Array(nFft);
  const bIm = new Float64Array(nFft);

  let energy0 = 0;
  for (let j = 0; j < integrationWindow; j++) {
    const val = centered[j];
    aRe[j] = val;
    energy0 += val * val;
  }

  if (!Number.isFinite(energy0) || energy0 <= 0) {
    return -1;
  }

  const bLen = integrationWindow + maxTau;
  for (let j = 0; j < bLen; j++) {
    bRe[j] = centered[j];
  }

  radix2Fft(aRe, aIm, false);
  radix2Fft(bRe, bIm, false);

  // Correlación cruzada en frecuencia: conj(FFT(A)) * FFT(B)
  for (let i = 0; i < nFft; i++) {
    const re = aRe[i] * bRe[i] + aIm[i] * bIm[i];
    const im = aRe[i] * bIm[i] - aIm[i] * bRe[i];
    aRe[i] = re;
    aIm[i] = im;
  }

  radix2Fft(aRe, aIm, true);

  // 4. Función de diferencia normalizada por media acumulativa (CMNDF) desde tau = 1..maxTau
  const diff = new Float64Array(maxTau + 1);
  const cmndf = new Float64Array(maxTau + 1);
  cmndf[0] = 1;

  let energyTau = energy0;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    const outgoing = centered[tau - 1];
    const incoming = centered[tau - 1 + integrationWindow];
    energyTau += incoming * incoming - outgoing * outgoing;

    let d = energy0 + energyTau - 2 * aRe[tau];
    if (d < 0) {
      d = 0; // Corrige residuos negativos infinitesimales de punto flotante
    }

    diff[tau] = d;
    runningSum += d;
    cmndf[tau] = runningSum > 0 ? (d * tau) / runningSum : 1;
  }

  // 5. Búsqueda del primer mínimo local estricto por debajo del umbral YIN.
  //    Se inicia desde tau = 2 para detectar frecuencias > TUNER_MAX_FREQ en su período real
  //    y rechazarlas limpiamente al final, evitando que enganchen un subarmónico de 2x período.
  let bestTau = -1;
  for (let tau = 2; tau <= maxPeriod; tau++) {
    if (cmndf[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      // Verificar que sea un mínimo local estricto dentro de [2, maxPeriod]
      // (evita aceptar señales < 48 Hz cuya curva todavía desciende en maxPeriod)
      if (tau <= maxPeriod && cmndf[tau] <= cmndf[tau - 1] && cmndf[tau] <= cmndf[tau + 1]) {
        bestTau = tau;
      }
      break;
    }
  }

  if (bestTau === -1) {
    return -1; // Sin mínimo local suficientemente fiable bajo el umbral
  }

  // 6. Desambiguación de armónicos dominantes (2.º y 3.er armónico):
  //    Si el primer valle es superficial (cmndf > 0.02) y un múltiplo entero (2x o 3x)
  //    dentro del rango presenta un mínimo mucho más profundo (< 45%), seleccionar la fundamental.
  if (cmndf[bestTau] > 0.02) {
    let chosenTau = bestTau;
    let chosenVal = cmndf[bestTau];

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
        if (cmndf[t] < localMin && cmndf[t] <= cmndf[t - 1] && cmndf[t] <= cmndf[t + 1]) {
          localMin = cmndf[t];
          localTau = t;
        }
      }

      if (localTau !== -1 && localMin < chosenVal * 0.45 && localMin < yinThreshold) {
        chosenTau = localTau;
        chosenVal = localMin;
      }
    }

    bestTau = chosenTau;
  }

  // 7. Interpolación parabólica sobre diff (YIN paso 5) para precisión submuestra
  let refinedPeriod = bestTau;
  const y1 = diff[bestTau - 1];
  const y2 = diff[bestTau];
  const y3 = diff[bestTau + 1];
  const denominator = y1 - 2 * y2 + y3;

  if (Number.isFinite(denominator) && Math.abs(denominator) > 1e-12) {
    const delta = (y1 - y3) / (2 * denominator);
    if (Number.isFinite(delta) && Math.abs(delta) <= 1) {
      refinedPeriod = bestTau + delta;
    }
  }

  if (!Number.isFinite(refinedPeriod) || refinedPeriod <= 0) {
    return -1;
  }

  const fundamentalFreq = sampleRate / refinedPeriod;

  // 8. Validar rango unificado admisible (48 Hz – 2000 Hz)
  if (
    !Number.isFinite(fundamentalFreq) ||
    fundamentalFreq < TUNER_MIN_FREQ ||
    fundamentalFreq > TUNER_MAX_FREQ
  ) {
    return -1;
  }

  return fundamentalFreq;
}
