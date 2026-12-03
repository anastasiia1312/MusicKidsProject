/**
 * Servicio frontend para reprogramación mínima de clases en MusicKids (Etapa 2)
 *
 * - Invoca exclusivamente la Cloud Function callable `rescheduleLesson` (us-central1).
 * - No realiza escrituras directas sobre lessons, monthlyBookings, teacherDailySchedule ni teacherSlotLocks.
 * - Reutiliza el mecanismo existente de disponibilidad del profesor:
 *   getTeacherRecurringSlots + getTeacherScheduleExceptions + getTeacherPublicAvailability + calculateMonthlyOccurrences.
 * - Interpreta todas las fechas y horarios explícitamente en America/Argentina/Buenos_Aires.
 */

import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import {
  getTeacherRecurringSlots,
  hasIntervalOverlap,
  timeToMinutes,
} from './recurringScheduleService';
import { getTeacherScheduleExceptions } from './teacherScheduleExceptionService';
import { getTeacherPublicAvailability } from './monthlyBookingConfirmationService';
import { calculateMonthlyOccurrences } from './monthlyBookingService';
import {
  parseLessonTimestampMs,
  isLessonExpiredReservation,
  formatDateInBuenosAires,
  formatTimeInBuenosAires,
  getLessonTemporalState,
} from '../utils/meetValidation';
import type { Lesson } from '../types/lesson';
import type { MonthlyBooking, TeacherSlotLock } from '../types/monthlyBooking';
import type { TeacherRecurringSlot } from '../types/recurringSchedule';
import type { TeacherScheduleException } from '../types/scheduleException';

export const RESCHEDULE_MIN_NOTICE_MS = 24 * 60 * 60 * 1000;
export const RESCHEDULE_FIXED_DURATION_MINUTES = 45;
export const RESCHEDULE_LESS_THAN_24H_MESSAGE =
  'La clase solo puede reprogramarse con al menos 24 horas de anticipación.';
export const RESCHEDULE_NO_SLOTS_MESSAGE =
  'No hay horarios disponibles para reprogramar esta clase dentro del mes correspondiente.';
export const RESCHEDULE_INFO_MESSAGE =
  'La reprogramación no modifica el precio, el abono ni el enlace de Google Meet.';
export const RESCHEDULE_SUCCESS_MESSAGE = 'Clase reprogramada correctamente';

const BUENOS_AIRES_TIMEZONE = 'America/Argentina/Buenos_Aires';
const BUENOS_AIRES_UTC_OFFSET_HOURS = 3;

/**
 * Contrato exacto esperado por la Cloud Function callable `rescheduleLesson` (us-central1).
 */
export interface RescheduleLessonPayload {
  lessonId: string;
  newDate: string; // YYYY-MM-DD (America/Argentina/Buenos_Aires)
  newStartTime: string; // HH:mm (America/Argentina/Buenos_Aires)
  targetRecurringSlotId: string;
  expectedOldDateMs: number;
}

export interface RescheduleLessonResponse {
  success: boolean;
  lessonId: string;
  monthlyBookingId: string | null;
  bookingType: 'monthly' | 'manual';
  oldDate: string;
  oldStartTime: string;
  newDate: string;
  newStartTime: string;
  newEndTime: string;
  newDateMs: number;
  duration: 45;
  targetRecurringSlotId: string;
  rescheduledByRole: 'teacher' | 'student';
  rescheduleCount: number;
  message: string;
}

export interface BuenosAiresDateTimeParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  dateStr: string; // YYYY-MM-DD
  monthStr: string; // YYYY-MM
  startTime: string; // HH:mm
  minutesFromMidnight: number;
}

export interface LessonRescheduleEligibility {
  showButton: boolean;
  canReschedule: boolean;
  disabledReason: string | null;
  startMs: number | null;
}

export interface AvailableRescheduleSlotOption {
  key: string;
  date: string; // YYYY-MM-DD
  formattedDate: string;
  dayName: string;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  duration: 45;
  targetRecurringSlotId: string;
  startMs: number;
}

export interface RescheduleDateGroup {
  date: string;
  formattedDate: string;
  dayName: string;
  slots: AvailableRescheduleSlotOption[];
}

export interface ParsedRescheduleError {
  code: string;
  message: string;
  shouldReloadAvailability: boolean;
  shouldRefreshLessons: boolean;
  requiresReopen: boolean;
}

export type RescheduleCallableExecutor = (
  payload: RescheduleLessonPayload
) => Promise<RescheduleLessonResponse>;

/**
 * Descompone un epoch ms UTC a sus componentes reales en America/Argentina/Buenos_Aires,
 * independientemente de la zona horaria configurada en el navegador.
 */
export function getBuenosAiresDateTimeParts(epochMs: number): BuenosAiresDateTimeParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUENOS_AIRES_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date(epochMs));
  let y = '';
  let m = '';
  let d = '';
  let h = '00';
  let min = '00';

  for (const p of parts) {
    if (p.type === 'year') y = p.value;
    if (p.type === 'month') m = p.value;
    if (p.type === 'day') d = p.value;
    if (p.type === 'hour') h = p.value;
    if (p.type === 'minute') min = p.value;
  }

  if (h === '24') {
    h = '00';
  }

  const year = parseInt(y, 10);
  const month = parseInt(m, 10);
  const day = parseInt(d, 10);
  const hours = parseInt(h, 10);
  const minutes = parseInt(min, 10);

  return {
    year,
    month,
    day,
    dateStr: `${y}-${m}-${d}`,
    monthStr: `${y}-${m}`,
    startTime: `${h}:${min}`,
    minutesFromMidnight: hours * 60 + minutes,
  };
}

/**
 * Convierte fecha YYYY-MM-DD y hora HH:mm de Buenos Aires (UTC-03:00) a epoch ms UTC.
 */
export function buenosAiresDateTimeToUtcMs(dateStr: string, timeStr: string): number {
  const [y, m, d] = dateStr.split('-').map((v) => parseInt(v, 10));
  const [h, min] = timeStr.split(':').map((v) => parseInt(v, 10));
  return Date.UTC(y, m - 1, d, h + BUENOS_AIRES_UTC_OFFSET_HOURS, min, 0, 0);
}

/**
 * Determina si una clase posee metadatos de haber sido reprogramada.
 * Compatible con clases antiguas que no poseen estos campos.
 */
export function isLessonRescheduled(lesson: Lesson | null | undefined): boolean {
  if (!lesson) return false;
  if (typeof lesson.rescheduleCount === 'number' && lesson.rescheduleCount > 0) {
    return true;
  }
  return Boolean(lesson.rescheduledAt);
}

/**
 * Formatea `previousDate` en America/Argentina/Buenos_Aires para visualización secundaria tachada.
 * Devuelve null si la clase no tiene `previousDate` válido.
 */
export function formatPreviousLessonDateTime(lesson: Lesson | null | undefined): string | null {
  if (!lesson || !lesson.previousDate) return null;
  const prevMs = parseLessonTimestampMs(lesson.previousDate);
  if (prevMs === null) return null;
  return `${formatDateInBuenosAires(prevMs)} - ${formatTimeInBuenosAires(prevMs)}`;
}

/**
 * Evalúa si debe mostrarse el botón "Reprogramar clase" y si debe estar habilitado o deshabilitado.
 *
 * Reglas:
 * - NO mostrar para clases pasadas, en curso, completadas, canceladas, expiradas ni pendientes de pago.
 * - Mostrar habilitado para clases válidas futuras (mensual confirmada o manual válida) con >= 24h.
 * - Mostrar deshabilitado con explicación para clases válidas futuras con < 24h.
 */
export function evaluateLessonRescheduleEligibility(
  lesson: Lesson | null | undefined,
  nowMs: number
): LessonRescheduleEligibility {
  if (!lesson || !Number.isFinite(nowMs)) {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
  }

  // Solo clases en estado 'scheduled'
  if (lesson.status !== 'scheduled') {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
  }

  // Duración fija obligatoria de 45 minutos
  if (lesson.duration !== RESCHEDULE_FIXED_DURATION_MINUTES) {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
  }

  // Excluir expiradas o pendientes de pago
  if (
    lesson.paymentStatus === 'pending_confirmation' ||
    lesson.paymentStatus === 'expired' ||
    isLessonExpiredReservation(lesson, nowMs)
  ) {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
  }

  const hasMonthlyBooking =
    typeof lesson.monthlyBookingId === 'string' && lesson.monthlyBookingId.trim().length > 0;

  if (hasMonthlyBooking) {
    if (lesson.paymentStatus !== 'confirmed') {
      return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
    }
  } else {
    if (lesson.bookingType && lesson.bookingType !== 'manual') {
      return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
    }
  }

  const startMs = parseLessonTimestampMs(lesson.date);
  if (startMs === null) {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs: null };
  }

  // Excluir clases pasadas o ya iniciadas / en curso
  const temporalState = getLessonTemporalState(lesson, nowMs);
  if (temporalState.phase !== 'upcoming' || startMs <= nowMs) {
    return { showButton: false, canReschedule: false, disabledReason: null, startMs };
  }

  // Clase futura válida: evaluar regla de 24 horas
  if (startMs - nowMs < RESCHEDULE_MIN_NOTICE_MS) {
    return {
      showButton: true,
      canReschedule: false,
      disabledReason: RESCHEDULE_LESS_THAN_24H_MESSAGE,
      startMs,
    };
  }

  return {
    showButton: true,
    canReschedule: true,
    disabledReason: null,
    startMs,
  };
}

/**
 * Resuelve el mes permitido (YYYY-MM) para reprogramar la clase:
 * - Clase de abono mensual: mes del abono confirmado (booking.month) o mes BA de la clase como respaldo.
 * - Clase manual: mes calendario original de la clase en America/Argentina/Buenos_Aires.
 */
export function resolveAllowedRescheduleMonth(
  lesson: Lesson,
  expectedOldDateMs: number,
  linkedBooking?: MonthlyBooking | null
): { monthStr: string; year: number; month: number } {
  const hasMonthlyBooking =
    typeof lesson.monthlyBookingId === 'string' && lesson.monthlyBookingId.trim().length > 0;

  const bookingMonth =
    hasMonthlyBooking &&
    linkedBooking &&
    typeof linkedBooking.month === 'string' &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(linkedBooking.month.trim())
      ? linkedBooking.month.trim()
      : null;

  const monthStr = bookingMonth || getBuenosAiresDateTimeParts(expectedOldDateMs).monthStr;
  const [yStr, mStr] = monthStr.split('-');
  return {
    monthStr,
    year: parseInt(yStr, 10),
    month: parseInt(mStr, 10),
  };
}

function isLocalLessonBlocking(other: Lesson, excludeLessonId: string, nowMs: number): boolean {
  if (!other || other.id === excludeLessonId) return false;
  if (other.status === 'cancelled' || other.status === 'expired') return false;
  if (other.paymentStatus === 'expired') return false;
  if (isLessonExpiredReservation(other, nowMs)) return false;
  return true;
}

export interface ComputeAvailableRescheduleSlotsParams {
  lesson: Lesson;
  expectedOldDateMs: number;
  allowedMonthStr: string;
  recurringSlots: TeacherRecurringSlot[];
  exceptions: TeacherScheduleException[];
  occupiedIntervals: Array<{ date: string; startTime: string; endTime?: string }>;
  blockedDates: string[];
  knownOtherLessons?: Lesson[];
  nowMs: number;
}

/**
 * Función pura que reutiliza `calculateMonthlyOccurrences` para obtener las opciones exactas
 * de horarios libres dentro del mes permitido, respetando:
 * - Mismo profesor y reglas recurrentes activas/vigentes de 45 minutos con ID real.
 * - Excepciones, fechas bloqueadas y franjas ocupadas del profesor.
 * - Anticipación mínima de 24 horas en America/Argentina/Buenos_Aires.
 * - Exclusión del horario actual de la clase.
 * - Filtrado adicional contra clases conocidas del usuario en memoria (si están disponibles).
 */
export function computeAvailableRescheduleSlots(
  params: ComputeAvailableRescheduleSlotsParams
): AvailableRescheduleSlotOption[] {
  const {
    lesson,
    expectedOldDateMs,
    allowedMonthStr,
    recurringSlots,
    exceptions,
    occupiedIntervals,
    blockedDates,
    knownOtherLessons = [],
    nowMs,
  } = params;

  const [yStr, mStr] = allowedMonthStr.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return [];
  }

  const currentParts = getBuenosAiresDateTimeParts(expectedOldDateMs);
  const nowParts = getBuenosAiresDateTimeParts(nowMs);

  // Solo reglas recurrentes activas de 45 minutos del mismo profesor con ID real
  const eligibleRules = recurringSlots.filter(
    (rule) =>
      rule &&
      typeof rule.id === 'string' &&
      rule.id.trim().length > 0 &&
      rule.teacherId === lesson.teacherId &&
      rule.isActive === true &&
      rule.duration === RESCHEDULE_FIXED_DURATION_MINUTES
  );

  if (eligibleRules.length === 0) {
    return [];
  }

  // Convertir ocupación pública sanitizada al formato esperado por calculateMonthlyOccurrences
  const activeLocks: TeacherSlotLock[] = (occupiedIntervals || []).map((slot) => {
    const startMins = timeToMinutes(slot.startTime);
    const endMins = slot.endTime
      ? timeToMinutes(slot.endTime)
      : startMins + RESCHEDULE_FIXED_DURATION_MINUTES;
    const computedDuration =
      endMins > startMins ? endMins - startMins : RESCHEDULE_FIXED_DURATION_MINUTES;

    return {
      teacherId: lesson.teacherId,
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      duration: computedDuration,
      bookingType: 'monthly',
      bookingId: 'occupied',
      studentId: 'occupied',
      createdAt: null,
    };
  });

  const evaluation = calculateMonthlyOccurrences({
    year,
    month,
    selectedRules: eligibleRules,
    exceptions: exceptions || [],
    activeLocks,
    blockedDates: blockedDates || [],
    targetClassesPerWeek: eligibleRules.length,
    referenceNow: {
      dateStr: nowParts.dateStr,
      currentMinutes: nowParts.minutesFromMidnight,
      nowDate: new Date(nowMs),
    },
  });

  // Precalcular intervalos de otras clases conocidas en memoria (en zona horaria Buenos Aires)
  const knownBusyByDate = new Map<string, Array<{ startTime: string; duration: number }>>();
  for (const other of knownOtherLessons) {
    if (!isLocalLessonBlocking(other, lesson.id, nowMs)) continue;
    const otherMs = parseLessonTimestampMs(other.date);
    if (otherMs === null) continue;
    const otherParts = getBuenosAiresDateTimeParts(otherMs);
    if (otherParts.monthStr !== allowedMonthStr) continue;
    const list = knownBusyByDate.get(otherParts.dateStr) || [];
    list.push({
      startTime: otherParts.startTime,
      duration:
        typeof other.duration === 'number' && other.duration > 0
          ? other.duration
          : RESCHEDULE_FIXED_DURATION_MINUTES,
    });
    knownBusyByDate.set(otherParts.dateStr, list);
  }

  const seenDateTime = new Set<string>();
  const options: AvailableRescheduleSlotOption[] = [];

  for (const occ of evaluation.occurrences) {
    if (occ.status !== 'available') continue;
    if (occ.duration !== RESCHEDULE_FIXED_DURATION_MINUTES) continue;
    if (!occ.ruleId || !occ.ruleId.trim()) continue;
    if (!occ.date.startsWith(`${allowedMonthStr}-`)) continue;

    // Excluir el horario actual de la clase
    if (occ.date === currentParts.dateStr && occ.startTime === currentParts.startTime) {
      continue;
    }

    // Regla obligatoria de 24 horas en Buenos Aires
    const slotStartMs = buenosAiresDateTimeToUtcMs(occ.date, occ.startTime);
    if (slotStartMs - nowMs < RESCHEDULE_MIN_NOTICE_MS) {
      continue;
    }

    // Evitar conflictos conocidos en memoria (por ejemplo, otras clases del alumno con otros profesores)
    const busyList = knownBusyByDate.get(occ.date);
    if (
      busyList &&
      busyList.some((b) =>
        hasIntervalOverlap(
          occ.startTime,
          RESCHEDULE_FIXED_DURATION_MINUTES,
          b.startTime,
          b.duration
        )
      )
    ) {
      continue;
    }

    const dedupKey = `${occ.date}_${occ.startTime}`;
    if (seenDateTime.has(dedupKey)) continue;
    seenDateTime.add(dedupKey);

    options.push({
      key: `${occ.date}_${occ.startTime}_${occ.ruleId}`,
      date: occ.date,
      formattedDate: occ.formattedDate,
      dayName: occ.dayName,
      startTime: occ.startTime,
      endTime: occ.endTime,
      duration: RESCHEDULE_FIXED_DURATION_MINUTES,
      targetRecurringSlotId: occ.ruleId,
      startMs: slotStartMs,
    });
  }

  options.sort((a, b) => a.startMs - b.startMs);
  return options;
}

/**
 * Agrupa las opciones disponibles por fecha para selección clara de Fecha + Horario.
 */
export function groupRescheduleSlotsByDate(
  options: AvailableRescheduleSlotOption[]
): RescheduleDateGroup[] {
  const byDate = new Map<string, RescheduleDateGroup>();

  for (const opt of options) {
    let group = byDate.get(opt.date);
    if (!group) {
      group = {
        date: opt.date,
        formattedDate: opt.formattedDate,
        dayName: opt.dayName,
        slots: [],
      };
      byDate.set(opt.date, group);
    }
    group.slots.push(opt);
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Carga la disponibilidad real del profesor para el mes permitido reutilizando los servicios existentes.
 */
export async function loadAvailableRescheduleSlots(params: {
  lesson: Lesson;
  expectedOldDateMs: number;
  linkedBooking?: MonthlyBooking | null;
  knownOtherLessons?: Lesson[];
  nowMs?: number;
}): Promise<{
  allowedMonthStr: string;
  options: AvailableRescheduleSlotOption[];
  dateGroups: RescheduleDateGroup[];
}> {
  const nowMs = params.nowMs ?? Date.now();
  const { monthStr } = resolveAllowedRescheduleMonth(
    params.lesson,
    params.expectedOldDateMs,
    params.linkedBooking
  );

  const [recurringSlots, exceptions, publicAvailability] = await Promise.all([
    getTeacherRecurringSlots(params.lesson.teacherId, true),
    getTeacherScheduleExceptions(params.lesson.teacherId).catch(
      () => [] as TeacherScheduleException[]
    ),
    getTeacherPublicAvailability(params.lesson.teacherId, monthStr),
  ]);

  const options = computeAvailableRescheduleSlots({
    lesson: params.lesson,
    expectedOldDateMs: params.expectedOldDateMs,
    allowedMonthStr: monthStr,
    recurringSlots,
    exceptions,
    occupiedIntervals: publicAvailability.occupiedIntervals || [],
    blockedDates: publicAvailability.blockedDates || [],
    knownOtherLessons: params.knownOtherLessons,
    nowMs,
  });

  return {
    allowedMonthStr: monthStr,
    options,
    dateGroups: groupRescheduleSlotsByDate(options),
  };
}

/**
 * Construye exactamente el payload autorizado por el contrato de `rescheduleLesson`,
 * sin incluir datos sensibles ni campos adicionales.
 */
export function buildRescheduleLessonPayload(params: {
  lessonId: string;
  selectedOption: Pick<AvailableRescheduleSlotOption, 'date' | 'startTime' | 'targetRecurringSlotId'>;
  expectedOldDateMs: number;
}): RescheduleLessonPayload {
  return {
    lessonId: params.lessonId.trim(),
    newDate: params.selectedOption.date,
    newStartTime: params.selectedOption.startTime,
    targetRecurringSlotId: params.selectedOption.targetRecurringSlotId,
    expectedOldDateMs: params.expectedOldDateMs,
  };
}

/**
 * Invoca la Cloud Function callable `rescheduleLesson` en la región `us-central1`
 * configurada en `src/services/firebase.ts`. No ejecuta reintentos automáticos.
 */
export async function rescheduleLesson(
  payload: RescheduleLessonPayload,
  executor?: RescheduleCallableExecutor
): Promise<RescheduleLessonResponse> {
  const cleanPayload: RescheduleLessonPayload = {
    lessonId: payload.lessonId.trim(),
    newDate: payload.newDate.trim(),
    newStartTime: payload.newStartTime.trim(),
    targetRecurringSlotId: payload.targetRecurringSlotId.trim(),
    expectedOldDateMs: payload.expectedOldDateMs,
  };

  if (executor) {
    return await executor(cleanPayload);
  }

  const callable = httpsCallable<RescheduleLessonPayload, RescheduleLessonResponse>(
    functions,
    'rescheduleLesson'
  );
  const result = await callable(cleanPayload);
  return result.data;
}

/**
 * Traduce los códigos HttpsError del backend a mensajes claros en español
 * e indica a la UI si debe recargar disponibilidad o refrescar la lista de clases.
 */
export function parseRescheduleLessonError(error: any): ParsedRescheduleError {
  const rawCode = typeof error?.code === 'string' ? error.code : '';
  const code = rawCode.replace(/^functions\//i, '').toLowerCase();
  const rawMessage = typeof error?.message === 'string' ? error.message.trim() : '';
  const lowerMsg = rawMessage.toLowerCase();
  const isSafeServerMessage =
    Boolean(rawMessage) &&
    !rawMessage.includes('INTERNAL') &&
    !rawMessage.includes('FirebaseError');

  switch (code) {
    case 'unauthenticated':
      return {
        code,
        message: 'Debés iniciar sesión nuevamente para reprogramar esta clase.',
        shouldReloadAvailability: false,
        shouldRefreshLessons: false,
        requiresReopen: false,
      };

    case 'permission-denied':
      return {
        code,
        message: isSafeServerMessage
          ? rawMessage
          : 'No tenés autorización para reprogramar esta clase.',
        shouldReloadAvailability: false,
        shouldRefreshLessons: false,
        requiresReopen: false,
      };

    case 'not-found':
      return {
        code,
        message:
          'No se encontró la clase o el servicio de reprogramación no está disponible en este momento.',
        shouldReloadAvailability: false,
        shouldRefreshLessons: true,
        requiresReopen: true,
      };

    case 'invalid-argument':
      return {
        code,
        message: isSafeServerMessage
          ? rawMessage
          : 'Los datos del horario seleccionado no son válidos. Elegí otra opción e intentá nuevamente.',
        shouldReloadAvailability: true,
        shouldRefreshLessons: false,
        requiresReopen: false,
      };

    case 'already-exists':
      return {
        code,
        message: isSafeServerMessage
          ? rawMessage
          : 'El horario seleccionado ya no está disponible. Elegí otro horario libre.',
        shouldReloadAvailability: true,
        shouldRefreshLessons: false,
        requiresReopen: false,
      };

    case 'failed-precondition': {
      const isConcurrentModification =
        lowerMsg.includes('modificada recientemente') ||
        lowerMsg.includes('actualizá la vista') ||
        lowerMsg.includes('expectedolddatems');

      if (isConcurrentModification) {
        return {
          code,
          message:
            'Esta clase fue modificada recientemente por otro usuario. Actualizamos tus clases; volvé a abrirla si deseás reprogramar el nuevo horario.',
          shouldReloadAvailability: false,
          shouldRefreshLessons: true,
          requiresReopen: true,
        };
      }

      const shouldReload =
        lowerMsg.includes('bloquead') ||
        lowerMsg.includes('vigencia') ||
        lowerMsg.includes('activo') ||
        lowerMsg.includes('recurrente');

      return {
        code,
        message: isSafeServerMessage
          ? rawMessage
          : 'No se cumplen las condiciones requeridas para reprogramar esta clase en el horario elegido.',
        shouldReloadAvailability: shouldReload,
        shouldRefreshLessons: lowerMsg.includes('confirmado') || lowerMsg.includes('programado'),
        requiresReopen: false,
      };
    }

    default:
      return {
        code: code || 'unknown',
        message: isSafeServerMessage
          ? rawMessage
          : 'No se pudo completar la reprogramación en este momento. Intentá nuevamente.',
        shouldReloadAvailability: false,
        shouldRefreshLessons: false,
        requiresReopen: false,
      };
  }
}
