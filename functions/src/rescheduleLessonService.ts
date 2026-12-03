/**
 * Lógica transaccional y de validación en servidor para reprogramación mínima de clases
 *
 * Principios de seguridad y consistencia:
 * 1. El servidor es la única fuente de verdad (no confía en teacherId, studentId, precio, duración ni estado de pago del cliente).
 * 2. Conversión horaria determinista en America/Argentina/Buenos_Aires sin usar métodos locales del runtime.
 * 3. Todas las lecturas se ejecutan antes de cualquier escritura dentro de una única transacción atómica de Firestore.
 * 4. Control de concurrencia optimista obligatorio mediante expectedOldDateMs + serialización sobre teacherDailySchedule y teacherSlotLocks.
 * 5. Identificación inequívoca (exactamente 1 coincidencia) para occurrences en monthlyBookings e intervalos en teacherDailySchedule; jamás usa índices de lessonIds.
 * 6. No modifica teacherRecurringSlots, teacherScheduleExceptions, precio, estado de pago ni enlaces de Google Meet.
 */

import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import type {
  DailyIntervalSlot,
  ProjectedClassOccurrence,
  RescheduleLessonPayload,
  RescheduleLessonResponse,
} from './types';
import {
  timeToMinutes,
  calculateEndTime,
  generateSlotLockKey,
} from './monthlyBookingService';

export const RESCHEDULE_MIN_NOTICE_MS = 24 * 60 * 60 * 1000;
export const FIXED_LESSON_DURATION_MINUTES = 45;
const BUENOS_AIRES_TIMEZONE = 'America/Argentina/Buenos_Aires';
const BUENOS_AIRES_UTC_OFFSET_HOURS = 3; // UTC-03:00 permanente en Argentina

const MONTH_NAMES_SPANISH = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const DAY_NAMES_SPANISH = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

export interface ParsedCalendarDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  dayOfWeek: number; // 0 (Domingo) .. 6 (Sábado)
  dateStr: string; // YYYY-MM-DD
  monthStr: string; // YYYY-MM
}

export interface ParsedTime {
  hours: number;
  minutes: number;
  totalMinutes: number;
  timeStr: string; // HH:mm
}

export interface BuenosAiresDateTimeParts {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  dayOfWeek: number;
  dateStr: string; // YYYY-MM-DD
  monthStr: string; // YYYY-MM
  startTime: string; // HH:mm
}

export interface RescheduleLessonDeps {
  nowMsFn?: () => number;
}

/**
 * Valida estrictamente que una fecha string tenga formato YYYY-MM-DD y exista en el calendario real,
 * utilizando exclusivamente aritmética UTC (independiente de la zona horaria del runtime).
 */
export function parseCalendarDateStrict(rawDate: string): ParsedCalendarDate | null {
  if (typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim();
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(trimmed);
  if (!match) return null;

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (year < 2000 || year > 2100) return null;

  const utcMidday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    utcMidday.getUTCFullYear() !== year ||
    utcMidday.getUTCMonth() !== month - 1 ||
    utcMidday.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    dayOfWeek: utcMidday.getUTCDay(),
    dateStr: trimmed,
    monthStr: `${match[1]}-${match[2]}`,
  };
}

/**
 * Valida estrictamente un horario HH:mm (00:00 a 23:59) verificando además que
 * una clase de 45 minutos no exceda el límite del día (24:00).
 */
export function parseTimeStrict(
  rawTime: string,
  durationMinutes: number = FIXED_LESSON_DURATION_MINUTES
): ParsedTime | null {
  if (typeof rawTime !== 'string') return null;
  const trimmed = rawTime.trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!match) return null;

  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const totalMinutes = hours * 60 + minutes;

  if (totalMinutes + durationMinutes > 24 * 60) {
    return null;
  }

  return {
    hours,
    minutes,
    totalMinutes,
    timeStr: trimmed,
  };
}

/**
 * Formatea una fecha en español usando únicamente UTC (sin dependencia de la zona horaria del runtime).
 */
export function formatSpanishDateUtc(year: number, month1Indexed: number, day: number): string {
  const utcMidday = new Date(Date.UTC(year, month1Indexed - 1, day, 12, 0, 0));
  const dayName = DAY_NAMES_SPANISH[utcMidday.getUTCDay()];
  const monthName = MONTH_NAMES_SPANISH[month1Indexed - 1].toLowerCase();
  return `${dayName} ${day} de ${monthName} de ${year}`;
}

/**
 * Convierte una fecha y hora de America/Argentina/Buenos_Aires (UTC-03:00) a epoch ms UTC.
 */
export function buenosAiresDateTimeToUtcMs(dateStr: string, timeStr: string): number {
  const parsedDate = parseCalendarDateStrict(dateStr);
  const parsedTime = parseTimeStrict(timeStr, 0);
  if (!parsedDate || !parsedTime) {
    throw new HttpsError(
      'invalid-argument',
      'La fecha u horario proporcionados no tienen un formato válido.'
    );
  }
  return Date.UTC(
    parsedDate.year,
    parsedDate.month - 1,
    parsedDate.day,
    parsedTime.hours + BUENOS_AIRES_UTC_OFFSET_HOURS,
    parsedTime.minutes,
    0,
    0
  );
}

/**
 * Convierte un instante epoch ms UTC a sus componentes reales en America/Argentina/Buenos_Aires
 * mediante Intl.DateTimeFormat (sin usar Date.getHours(), Date.getDate(), etc.).
 */
export function utcMsToBuenosAiresParts(epochMs: number): BuenosAiresDateTimeParts {
  if (!Number.isFinite(epochMs)) {
    throw new HttpsError('failed-precondition', 'La fecha almacenada de la clase es inválida.');
  }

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

  // Algunos motores Intl emiten "24" para las 00:xx en formato 24h
  if (h === '24') {
    h = '00';
  }

  const year = parseInt(y, 10);
  const month = parseInt(m, 10);
  const day = parseInt(d, 10);
  const hours = parseInt(h, 10);
  const minutes = parseInt(min, 10);
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();

  return {
    year,
    month,
    day,
    hours,
    minutes,
    dayOfWeek,
    dateStr: `${y}-${m}-${d}`,
    monthStr: `${y}-${m}`,
    startTime: `${h}:${min}`,
  };
}

/**
 * Extrae epoch ms de un Firestore Timestamp, Date, ISO string o número.
 */
export function toEpochMs(value: any): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value?.toMillis === 'function') {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value?.toDate === 'function') {
    const d = value.toDate();
    return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isSafeDocumentId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !value.includes('/') &&
    value.trim().length <= 200
  );
}

function isRecurringRuleActive(rule: any): boolean {
  if (!rule || rule.isActive !== true) return false;
  if (rule.status === 'inactive' || rule.status === 'cancelled' || rule.status === 'disabled') {
    return false;
  }
  return true;
}

function getRuleValidityEndDate(rule: any): string | null {
  const raw =
    (typeof rule?.endDate === 'string' && rule.endDate.trim()) ||
    (typeof rule?.validUntil === 'string' && rule.validUntil.trim()) ||
    '';
  return raw || null;
}

function isDailyIntervalExpired(slot: DailyIntervalSlot, nowMs: number): boolean {
  if (slot.status === 'cancelled' || slot.status === 'expired') return true;
  if (
    (slot.status === 'pending_payment_confirmation' || (slot.status as string) === 'pending_payment') &&
    slot.expiresAt
  ) {
    const expMs = toEpochMs(slot.expiresAt);
    if (expMs !== null && expMs <= nowMs) {
      return true;
    }
  }
  return false;
}

function isLessonDocBlocking(lessonData: any, nowMs: number): boolean {
  if (!lessonData) return false;
  const status = lessonData.status;
  if (status === 'cancelled' || status === 'expired') return false;
  if (lessonData.paymentStatus === 'expired') return false;

  if (lessonData.paymentStatus === 'pending_confirmation' && lessonData.expiresAt) {
    const expMs = toEpochMs(lessonData.expiresAt);
    if (expMs !== null && expMs <= nowMs) {
      return false;
    }
  }

  return true;
}

function isExceptionBlockingTarget(
  ex: any,
  targetDateStr: string,
  targetRecurringSlotId: string,
  targetStartTime: string
): boolean {
  if (!ex || typeof ex.startDate !== 'string') return false;
  const endDate = typeof ex.endDate === 'string' && ex.endDate.trim() ? ex.endDate.trim() : ex.startDate.trim();
  const startDate = ex.startDate.trim();

  if (targetDateStr < startDate || targetDateStr > endDate) {
    return false;
  }

  if (ex.type === 'vacation' || ex.type === 'blocked_date') {
    return true;
  }

  if (ex.type === 'blocked_slot') {
    const matchesRule =
      typeof ex.recurringSlotId === 'string' &&
      ex.recurringSlotId.trim() === targetRecurringSlotId;
    const matchesTime =
      typeof ex.targetTime === 'string' && ex.targetTime.trim() === targetStartTime;
    return matchesRule || matchesTime;
  }

  return false;
}

/**
 * Ejecuta la reprogramación atómica de una clase individual (abono mensual confirmado o clase manual válida).
 */
export async function rescheduleLessonTransaction(
  db: admin.firestore.Firestore,
  authenticatedUid: string,
  payload: RescheduleLessonPayload,
  deps?: RescheduleLessonDeps
): Promise<RescheduleLessonResponse> {
  // 1. Verificación de autenticación y validación estricta del payload de entrada
  if (!isSafeDocumentId(authenticatedUid)) {
    throw new HttpsError(
      'unauthenticated',
      'Debe iniciar sesión para reprogramar una clase.'
    );
  }

  if (!payload || typeof payload !== 'object') {
    throw new HttpsError(
      'invalid-argument',
      'Los datos para reprogramar la clase son obligatorios.'
    );
  }

  if (!isSafeDocumentId(payload.lessonId)) {
    throw new HttpsError(
      'invalid-argument',
      'El identificador de la clase es obligatorio y debe ser válido.'
    );
  }

  if (!isSafeDocumentId(payload.targetRecurringSlotId)) {
    throw new HttpsError(
      'invalid-argument',
      'Debe seleccionar un horario recurrente destino válido.'
    );
  }

  if (
    typeof payload.expectedOldDateMs !== 'number' ||
    !Number.isFinite(payload.expectedOldDateMs) ||
    payload.expectedOldDateMs <= 0
  ) {
    throw new HttpsError(
      'invalid-argument',
      'Se requiere expectedOldDateMs válido para garantizar consistencia ante cambios concurrentes.'
    );
  }

  const parsedNewDate = parseCalendarDateStrict(payload.newDate);
  if (!parsedNewDate) {
    throw new HttpsError(
      'invalid-argument',
      'La nueva fecha debe ser una fecha real válida con formato YYYY-MM-DD.'
    );
  }

  const parsedNewTime = parseTimeStrict(payload.newStartTime, FIXED_LESSON_DURATION_MINUTES);
  if (!parsedNewTime) {
    throw new HttpsError(
      'invalid-argument',
      'El nuevo horario debe tener formato válido HH:mm y permitir una duración de 45 minutos dentro del mismo día.'
    );
  }

  const cleanLessonId = payload.lessonId.trim();
  const cleanTargetRecurringSlotId = payload.targetRecurringSlotId.trim();
  const cleanNewDate = parsedNewDate.dateStr;
  const cleanNewStartTime = parsedNewTime.timeStr;
  const expectedOldDateMs = payload.expectedOldDateMs;
  const newStartMinutes = parsedNewTime.totalMinutes;
  const newEndMinutes = newStartMinutes + FIXED_LESSON_DURATION_MINUTES;
  const newEndTime = calculateEndTime(cleanNewStartTime, FIXED_LESSON_DURATION_MINUTES);
  const newStartMs = buenosAiresDateTimeToUtcMs(cleanNewDate, cleanNewStartTime);
  const newStartTimestamp = admin.firestore.Timestamp.fromMillis(newStartMs);
  const newFormattedDate = formatSpanishDateUtc(
    parsedNewDate.year,
    parsedNewDate.month,
    parsedNewDate.day
  );

  const nowMsFn = deps?.nowMsFn ?? (() => Date.now());

  const callerUserRef = db.doc(`users/${authenticatedUid.trim()}`);
  const lessonRef = db.doc(`lessons/${cleanLessonId}`);
  const targetRuleRef = db.doc(`teacherRecurringSlots/${cleanTargetRecurringSlotId}`);

  // 2. Transacción atómica en Firestore (100% lecturas antes de cualquier escritura)
  return await db.runTransaction(async (transaction) => {
    const nowMs = nowMsFn();

    // 2.1 Lectura de usuario llamador, clase y regla recurrente destino
    const [callerUserSnap, lessonSnap, targetRuleSnap] = await Promise.all([
      transaction.get(callerUserRef),
      transaction.get(lessonRef),
      transaction.get(targetRuleRef),
    ]);

    // 2.2 Validación de usuario activo y rol
    if (!callerUserSnap.exists) {
      throw new HttpsError(
        'permission-denied',
        'No se encontró un perfil de usuario activo para ejecutar esta operación.'
      );
    }
    const callerData = callerUserSnap.data()!;
    if (callerData.status === 'disabled' || callerData.isActive === false) {
      throw new HttpsError(
        'permission-denied',
        'Su cuenta se encuentra deshabilitada y no puede reprogramar clases.'
      );
    }
    if (callerData.role !== 'teacher' && callerData.role !== 'student') {
      throw new HttpsError(
        'permission-denied',
        'Solo profesores o alumnos activos pueden reprogramar clases.'
      );
    }

    // 2.3 Validación de existencia y propiedad de la clase
    if (!lessonSnap.exists) {
      throw new HttpsError('not-found', 'La clase indicada no existe.');
    }
    const lessonData = lessonSnap.data()!;
    const teacherId =
      typeof lessonData.teacherId === 'string' ? lessonData.teacherId.trim() : '';
    const studentId =
      typeof lessonData.studentId === 'string' ? lessonData.studentId.trim() : '';

    if (!teacherId || !studentId) {
      throw new HttpsError(
        'failed-precondition',
        'La clase no tiene profesor y alumno asignados correctamente.'
      );
    }

    let callerRole: 'teacher' | 'student';
    if (authenticatedUid.trim() === teacherId && callerData.role === 'teacher') {
      callerRole = 'teacher';
    } else if (authenticatedUid.trim() === studentId && callerData.role === 'student') {
      callerRole = 'student';
    } else {
      throw new HttpsError(
        'permission-denied',
        'No tiene autorización para reprogramar esta clase.'
      );
    }

    // 2.4 Validación estricta del estado, duración y tipo de clase
    if (lessonData.status !== 'scheduled') {
      throw new HttpsError(
        'failed-precondition',
        'Solo se pueden reprogramar clases en estado programado (no canceladas, completadas, expiradas ni en curso).'
      );
    }

    if (lessonData.duration !== FIXED_LESSON_DURATION_MINUTES) {
      throw new HttpsError(
        'failed-precondition',
        'Solo se pueden reprogramar clases con duración fija de 45 minutos.'
      );
    }

    const monthlyBookingId =
      typeof lessonData.monthlyBookingId === 'string' && lessonData.monthlyBookingId.trim()
        ? lessonData.monthlyBookingId.trim()
        : null;
    const isMonthlyLesson = Boolean(monthlyBookingId);

    if (isMonthlyLesson) {
      if (lessonData.paymentStatus !== 'confirmed') {
        throw new HttpsError(
          'failed-precondition',
          'Solo se pueden reprogramar clases de abonos mensuales con pago confirmado.'
        );
      }
    } else {
      // Clase manual: rechazar cualquier estado pendiente o expirado
      if (
        lessonData.paymentStatus === 'pending_confirmation' ||
        lessonData.paymentStatus === 'expired'
      ) {
        throw new HttpsError(
          'failed-precondition',
          'No se puede reprogramar una clase pendiente de pago o expirada.'
        );
      }
      if (lessonData.bookingType && lessonData.bookingType !== 'manual') {
        throw new HttpsError(
          'failed-precondition',
          'Tipo de clase no habilitado para reprogramación.'
        );
      }
      if (lessonData.expiresAt) {
        const expMs = toEpochMs(lessonData.expiresAt);
        if (expMs !== null && expMs <= nowMs) {
          throw new HttpsError(
            'failed-precondition',
            'No se puede reprogramar una reserva expirada.'
          );
        }
      }
    }

    // 2.5 Validación de fecha original, concurrencia optimista y regla de 24 horas
    const oldDateMs = toEpochMs(lessonData.date);
    if (oldDateMs === null) {
      throw new HttpsError(
        'failed-precondition',
        'La clase no tiene una fecha programada válida.'
      );
    }

    if (oldDateMs !== expectedOldDateMs) {
      throw new HttpsError(
        'failed-precondition',
        'La clase ya fue modificada recientemente. Actualizá la vista antes de intentar reprogramar nuevamente.'
      );
    }

    const oldParts = utcMsToBuenosAiresParts(oldDateMs);
    const oldDateStr = oldParts.dateStr;
    const oldStartTime = oldParts.startTime;
    const oldMonthStr = oldParts.monthStr;
    const oldStartMinutes = timeToMinutes(oldStartTime);
    const oldEndMinutes = oldStartMinutes + FIXED_LESSON_DURATION_MINUTES;
    const oldEndTime = calculateEndTime(oldStartTime, FIXED_LESSON_DURATION_MINUTES);

    if (oldDateStr === cleanNewDate && oldStartTime === cleanNewStartTime) {
      throw new HttpsError(
        'invalid-argument',
        'El nuevo horario debe ser diferente al horario actual de la clase.'
      );
    }

    if (oldDateMs - nowMs < RESCHEDULE_MIN_NOTICE_MS) {
      throw new HttpsError(
        'failed-precondition',
        'Solo se puede reprogramar una clase con al menos 24 horas de anticipación respecto a su inicio original.'
      );
    }

    if (newStartMs - nowMs < RESCHEDULE_MIN_NOTICE_MS) {
      throw new HttpsError(
        'failed-precondition',
        'El nuevo horario elegido debe tener al menos 24 horas de anticipación.'
      );
    }

    // 2.6 Validación de la regla recurrente destino (sin modificarla)
    if (!targetRuleSnap.exists) {
      throw new HttpsError(
        'failed-precondition',
        'El horario recurrente seleccionado no existe.'
      );
    }
    const targetRuleData = targetRuleSnap.data()!;
    if (targetRuleData.teacherId !== teacherId) {
      throw new HttpsError(
        'failed-precondition',
        'El horario seleccionado no pertenece al profesor asignado a esta clase.'
      );
    }
    if (!isRecurringRuleActive(targetRuleData)) {
      throw new HttpsError(
        'failed-precondition',
        'El horario recurrente seleccionado no se encuentra activo.'
      );
    }
    if (targetRuleData.duration !== FIXED_LESSON_DURATION_MINUTES) {
      throw new HttpsError(
        'failed-precondition',
        'El horario recurrente destino debe tener una duración fija de 45 minutos.'
      );
    }
    if (targetRuleData.dayOfWeek !== parsedNewDate.dayOfWeek) {
      throw new HttpsError(
        'invalid-argument',
        'La fecha elegida no coincide con el día de la semana del horario recurrente seleccionado.'
      );
    }
    if (
      typeof targetRuleData.startTime !== 'string' ||
      targetRuleData.startTime.trim() !== cleanNewStartTime
    ) {
      throw new HttpsError(
        'invalid-argument',
        'La hora elegida no coincide con el horario recurrente seleccionado.'
      );
    }
    if (
      typeof targetRuleData.originDate === 'string' &&
      targetRuleData.originDate.trim() &&
      cleanNewDate < targetRuleData.originDate.trim()
    ) {
      throw new HttpsError(
        'failed-precondition',
        'El horario recurrente seleccionado todavía no se encuentra vigente para esa fecha.'
      );
    }
    const validityEndDate = getRuleValidityEndDate(targetRuleData);
    if (validityEndDate && cleanNewDate > validityEndDate) {
      throw new HttpsError(
        'failed-precondition',
        'El horario recurrente seleccionado ya finalizó su vigencia para esa fecha.'
      );
    }

    // 2.7 Resto de lecturas autoritativas ANTES de cualquier escritura
    const bookingRef = isMonthlyLesson ? db.doc(`monthlyBookings/${monthlyBookingId}`) : null;
    const isSameDay = oldDateStr === cleanNewDate;

    const oldDailySchedulePath = `teacherDailySchedule/${teacherId}_${oldDateStr}`;
    const newDailySchedulePath = `teacherDailySchedule/${teacherId}_${cleanNewDate}`;
    const oldDailyScheduleRef = db.doc(oldDailySchedulePath);
    const newDailyScheduleRef = isSameDay ? oldDailyScheduleRef : db.doc(newDailySchedulePath);

    const oldLockKey = generateSlotLockKey(teacherId, oldDateStr, oldStartTime);
    const newLockKey = generateSlotLockKey(teacherId, cleanNewDate, cleanNewStartTime);
    const oldLockPath = `teacherSlotLocks/${oldLockKey}`;
    const newLockPath = `teacherSlotLocks/${newLockKey}`;
    const oldLockRef = db.doc(oldLockPath);
    const newLockRef = db.doc(newLockPath);

    const exceptionsQuery = db
      .collection('teacherScheduleExceptions')
      .where('teacherId', '==', teacherId);
    const teacherLessonsQuery = db
      .collection('lessons')
      .where('teacherId', '==', teacherId);
    const studentLessonsQuery = db
      .collection('lessons')
      .where('studentId', '==', studentId);

    // Lectura en orden determinista de paths para dailySchedules y slotLocks
    const dailySchedulePathsOrdered = isSameDay
      ? [oldDailySchedulePath]
      : [oldDailySchedulePath, newDailySchedulePath].sort();
    const lockPathsOrdered = [oldLockPath, newLockPath].sort();

    const [
      bookingSnap,
      exceptionsSnap,
      teacherLessonsSnap,
      studentLessonsSnap,
      dailySnapsOrdered,
      lockSnapsOrdered,
    ] = await Promise.all([
      bookingRef ? transaction.get(bookingRef) : Promise.resolve(null),
      transaction.get(exceptionsQuery),
      transaction.get(teacherLessonsQuery),
      transaction.get(studentLessonsQuery),
      Promise.all(dailySchedulePathsOrdered.map((p) => transaction.get(db.doc(p)))),
      Promise.all(lockPathsOrdered.map((p) => transaction.get(db.doc(p)))),
    ]);

    const dailySnapMap = new Map<string, admin.firestore.DocumentSnapshot>();
    dailySchedulePathsOrdered.forEach((p, idx) => dailySnapMap.set(p, dailySnapsOrdered[idx]));
    const oldDailySnap = dailySnapMap.get(oldDailySchedulePath)!;
    const newDailySnap = dailySnapMap.get(newDailySchedulePath)!;

    const lockSnapMap = new Map<string, admin.firestore.DocumentSnapshot>();
    lockPathsOrdered.forEach((p, idx) => lockSnapMap.set(p, lockSnapsOrdered[idx]));
    const oldLockSnap = lockSnapMap.get(oldLockPath)!;
    const newLockSnap = lockSnapMap.get(newLockPath)!;

    // 2.8 Validación del abono mensual (cuando corresponde) y mismo mes
    let bookingData: Record<string, any> | null = null;
    let matchedOccurrenceIndex = -1;

    if (isMonthlyLesson) {
      if (!bookingSnap || !bookingSnap.exists) {
        throw new HttpsError(
          'failed-precondition',
          'No se encontró el abono mensual asociado a esta clase.'
        );
      }
      const currentBooking = bookingSnap.data() as Record<string, any> | undefined;
      if (!currentBooking) {
        throw new HttpsError(
          'failed-precondition',
          'Los datos del abono mensual asociado son inválidos.'
        );
      }
      bookingData = currentBooking;

      if (currentBooking.status !== 'confirmed') {
        throw new HttpsError(
          'failed-precondition',
          'Solo se pueden reprogramar clases pertenecientes a un abono mensual confirmado.'
        );
      }

      if (currentBooking.teacherId !== teacherId || currentBooking.studentId !== studentId) {
        throw new HttpsError(
          'failed-precondition',
          'Inconsistencia entre los titulares de la clase y el abono mensual asociado.'
        );
      }

      const bookingLessonIds: string[] = Array.isArray(currentBooking.lessonIds)
        ? currentBooking.lessonIds
        : [];
      if (!bookingLessonIds.includes(cleanLessonId)) {
        throw new HttpsError(
          'failed-precondition',
          'La clase no figura vinculada en el listado de clases del abono mensual.'
        );
      }

      const bookingMonth =
        typeof currentBooking.month === 'string' ? currentBooking.month.trim() : '';
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(bookingMonth)) {
        throw new HttpsError(
          'failed-precondition',
          'El abono mensual no posee un mes válido configurado.'
        );
      }

      if (parsedNewDate.monthStr !== bookingMonth) {
        throw new HttpsError(
          'failed-precondition',
          `El nuevo horario debe pertenecer al mismo mes del abono confirmado (${bookingMonth}).`
        );
      }

      // Identificación inequívoca de la ocurrencia original (NUNCA por índice de lessonIds)
      const occurrences: ProjectedClassOccurrence[] = Array.isArray(currentBooking.occurrences)
        ? currentBooking.occurrences
        : [];

      const matchingOccIndices: number[] = [];
      for (let i = 0; i < occurrences.length; i++) {
        const occ = occurrences[i];
        if (!occ || typeof occ !== 'object') continue;
        const dateMatches = occ.date === oldDateStr;
        const startMatches = occ.startTime === oldStartTime;
        const endMatches = !occ.endTime || occ.endTime === oldEndTime;
        const durationMatches =
          occ.duration === undefined || occ.duration === FIXED_LESSON_DURATION_MINUTES;

        if (dateMatches && startMatches && endMatches && durationMatches) {
          matchingOccIndices.push(i);
        }
      }

      if (matchingOccIndices.length === 0) {
        throw new HttpsError(
          'failed-precondition',
          'No se encontró la ocurrencia original exacta en el abono mensual. Operación abortada para preservar integridad.'
        );
      }
      if (matchingOccIndices.length > 1) {
        throw new HttpsError(
          'failed-precondition',
          'Se detectaron múltiples ocurrencias ambiguas para la fecha y hora originales en el abono mensual. Operación abortada.'
        );
      }

      matchedOccurrenceIndex = matchingOccIndices[0];
    } else {
      // Clase manual: mantener el mismo mes calendario original (Buenos Aires)
      if (parsedNewDate.monthStr !== oldMonthStr) {
        throw new HttpsError(
          'failed-precondition',
          `El nuevo horario debe pertenecer al mismo mes calendario de la clase original (${oldMonthStr}).`
        );
      }
    }

    // 2.9 Validación de excepciones y bloqueos del profesor
    for (const exDoc of exceptionsSnap.docs) {
      const exData = exDoc.data();
      if (
        isExceptionBlockingTarget(
          exData,
          cleanNewDate,
          cleanTargetRecurringSlotId,
          cleanNewStartTime
        )
      ) {
        throw new HttpsError(
          'failed-precondition',
          'La fecha u horario seleccionado se encuentra bloqueado en la agenda del profesor.'
        );
      }
    }

    // 2.10 Identificación inequívoca del intervalo original en teacherDailySchedule
    const effectiveBookingId = monthlyBookingId || cleanLessonId;
    const oldDailyIntervals: DailyIntervalSlot[] =
      oldDailySnap.exists && Array.isArray(oldDailySnap.data()?.intervals)
        ? oldDailySnap.data()!.intervals
        : [];

    const matchingIntervalIndices: number[] = [];
    for (let i = 0; i < oldDailyIntervals.length; i++) {
      const iv = oldDailyIntervals[i];
      if (!iv || isDailyIntervalExpired(iv, nowMs)) continue;

      const matchesByLessonId =
        typeof iv.lessonId === 'string' && iv.lessonId.trim() === cleanLessonId;
      const matchesByBookingAndTime =
        iv.bookingId === effectiveBookingId &&
        iv.studentId === studentId &&
        iv.startTime === oldStartTime &&
        iv.endTime === oldEndTime &&
        iv.startMinutes === oldStartMinutes &&
        iv.endMinutes === oldEndMinutes;

      if (matchesByLessonId) {
        // Si trae lessonId, exigir también coherencia de titular/horario para evitar corrupciones
        if (matchesByBookingAndTime) {
          matchingIntervalIndices.push(i);
        }
      } else if (!iv.lessonId && matchesByBookingAndTime) {
        // Abonos mensuales creados por createMonthlyBookingTransaction no incluyen lessonId en DailyIntervalSlot
        matchingIntervalIndices.push(i);
      }
    }

    if (matchingIntervalIndices.length === 0) {
      throw new HttpsError(
        'failed-precondition',
        'No se encontró el intervalo original exacto en la agenda diaria del profesor. Operación abortada.'
      );
    }
    if (matchingIntervalIndices.length > 1) {
      throw new HttpsError(
        'failed-precondition',
        'Se detectaron múltiples intervalos ambiguos en la agenda diaria del profesor para la clase original. Operación abortada.'
      );
    }

    const matchedOldIntervalIndex = matchingIntervalIndices[0];
    const remainingOldIntervals = oldDailyIntervals.filter(
      (_, idx) => idx !== matchedOldIntervalIndex
    );

    // 2.11 Validación de ausencia de conflictos en teacherDailySchedule destino
    const rawNewDailyIntervals: DailyIntervalSlot[] = isSameDay
      ? remainingOldIntervals
      : newDailySnap.exists && Array.isArray(newDailySnap.data()?.intervals)
      ? newDailySnap.data()!.intervals
      : [];

    const activeNewDailyIntervals = rawNewDailyIntervals.filter(
      (iv) => iv && !isDailyIntervalExpired(iv, nowMs)
    );

    for (const existing of activeNewDailyIntervals) {
      const existingStart =
        typeof existing.startMinutes === 'number'
          ? existing.startMinutes
          : timeToMinutes(existing.startTime);
      const existingEnd =
        typeof existing.endMinutes === 'number'
          ? existing.endMinutes
          : existingStart + FIXED_LESSON_DURATION_MINUTES;

      if (newStartMinutes < existingEnd && existingStart < newEndMinutes) {
        throw new HttpsError(
          'already-exists',
          `El horario del ${newFormattedDate} de ${cleanNewStartTime} a ${newEndTime} ya se encuentra ocupado en la agenda del profesor.`
        );
      }
    }

    // 2.12 Validación de ausencia de lock activo en teacherSlotLocks destino
    if (newLockSnap.exists) {
      const newLockData = newLockSnap.data()!;
      const lockExpMs = toEpochMs(newLockData.expiresAt);
      const isLockExpired = lockExpMs !== null && lockExpMs <= nowMs;
      if (!isLockExpired) {
        throw new HttpsError(
          'already-exists',
          'El horario seleccionado ya tiene una reserva o bloqueo activo.'
        );
      }
    }

    // 2.13 Validación de conflictos contra otras clases del profesor (respaldo autoritativo en BA)
    for (const docSnap of teacherLessonsSnap.docs) {
      if (docSnap.id === cleanLessonId) continue;
      const otherLesson = docSnap.data();
      if (!isLessonDocBlocking(otherLesson, nowMs)) continue;

      const otherDateMs = toEpochMs(otherLesson.date);
      if (otherDateMs === null) continue;

      const otherParts = utcMsToBuenosAiresParts(otherDateMs);
      if (otherParts.dateStr !== cleanNewDate) continue;

      const otherStart = timeToMinutes(otherParts.startTime);
      const otherDuration =
        typeof otherLesson.duration === 'number' && otherLesson.duration > 0
          ? otherLesson.duration
          : FIXED_LESSON_DURATION_MINUTES;
      const otherEnd = otherStart + otherDuration;

      if (newStartMinutes < otherEnd && otherStart < newEndMinutes) {
        throw new HttpsError(
          'already-exists',
          'El profesor ya tiene otra clase programada en el horario seleccionado.'
        );
      }
    }

    // 2.14 Validación de conflictos contra otras clases del alumno (incluidos otros profesores)
    for (const docSnap of studentLessonsSnap.docs) {
      if (docSnap.id === cleanLessonId) continue;
      const otherLesson = docSnap.data();
      if (!isLessonDocBlocking(otherLesson, nowMs)) continue;

      const otherDateMs = toEpochMs(otherLesson.date);
      if (otherDateMs === null) continue;

      const otherParts = utcMsToBuenosAiresParts(otherDateMs);
      if (otherParts.dateStr !== cleanNewDate) continue;

      const otherStart = timeToMinutes(otherParts.startTime);
      const otherDuration =
        typeof otherLesson.duration === 'number' && otherLesson.duration > 0
          ? otherLesson.duration
          : FIXED_LESSON_DURATION_MINUTES;
      const otherEnd = otherStart + otherDuration;

      if (newStartMinutes < otherEnd && otherStart < newEndMinutes) {
        throw new HttpsError(
          'already-exists',
          'El alumno ya tiene otra clase programada en el horario seleccionado.'
        );
      }
    }

    // =========================================================================
    // 3. ESCRITURAS ATÓMICAS (solo si el 100% de las validaciones anteriores aprobaron)
    // =========================================================================
    const currentRescheduleCount =
      typeof lessonData.rescheduleCount === 'number' &&
      Number.isInteger(lessonData.rescheduleCount) &&
      lessonData.rescheduleCount >= 0
        ? lessonData.rescheduleCount
        : 0;
    const nextRescheduleCount = currentRescheduleCount + 1;

    // 3.1 Actualizar documento en 'lessons' preservando todos los campos existentes
    transaction.update(lessonRef, {
      date: newStartTimestamp,
      previousDate: lessonData.date,
      rescheduledAt: admin.firestore.FieldValue.serverTimestamp(),
      rescheduledBy: authenticatedUid.trim(),
      rescheduledByRole: callerRole,
      rescheduleCount: nextRescheduleCount,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // 3.2 Actualizar únicamente la ocurrencia correspondiente en 'monthlyBookings' (si es abono)
    if (isMonthlyLesson && bookingRef && bookingData) {
      const updatedOccurrences: ProjectedClassOccurrence[] = (
        bookingData.occurrences as ProjectedClassOccurrence[]
      ).map((occ, idx) => {
        if (idx !== matchedOccurrenceIndex) {
          return occ;
        }
        return {
          date: cleanNewDate,
          startTime: cleanNewStartTime,
          endTime: newEndTime,
          duration: FIXED_LESSON_DURATION_MINUTES,
          formattedDate: newFormattedDate,
          recurringSlotId: cleanTargetRecurringSlotId,
        };
      });

      updatedOccurrences.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
      });

      transaction.update(bookingRef, {
        occurrences: updatedOccurrences,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    // 3.3 Actualizar 'teacherDailySchedule' (una sola escritura si es mismo día; dos si son días distintos)
    const newInterval: DailyIntervalSlot = {
      startTime: cleanNewStartTime,
      endTime: newEndTime,
      startMinutes: newStartMinutes,
      endMinutes: newEndMinutes,
      bookingId: effectiveBookingId,
      lessonId: cleanLessonId,
      studentId,
      status: isMonthlyLesson ? 'confirmed' : 'scheduled',
      expiresAt: null,
    };

    const nextNewDayIntervals = [...activeNewDailyIntervals, newInterval].sort(
      (a, b) => a.startMinutes - b.startMinutes
    );

    if (isSameDay) {
      transaction.set(
        oldDailyScheduleRef,
        {
          teacherId,
          date: cleanNewDate,
          intervals: nextNewDayIntervals,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      transaction.set(
        oldDailyScheduleRef,
        {
          teacherId,
          date: oldDateStr,
          intervals: remainingOldIntervals,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      transaction.set(
        newDailyScheduleRef,
        {
          teacherId,
          date: cleanNewDate,
          intervals: nextNewDayIntervals,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    // 3.4 Actualizar 'teacherSlotLocks' (liberar el anterior solo si pertenece inequívocamente a esta clase)
    if (oldLockSnap.exists) {
      const oldLockData = oldLockSnap.data()!;
      const oldLockBelongsToThisLesson =
        oldLockData.teacherId === teacherId &&
        oldLockData.bookingId === effectiveBookingId &&
        oldLockData.studentId === studentId;

      if (oldLockBelongsToThisLesson) {
        transaction.delete(oldLockRef);
      }
    }

    const newLockDoc: Record<string, any> = {
      id: newLockKey,
      teacherId,
      date: cleanNewDate,
      startTime: cleanNewStartTime,
      endTime: newEndTime,
      duration: FIXED_LESSON_DURATION_MINUTES,
      bookingType: isMonthlyLesson ? 'monthly' : 'manual',
      bookingId: effectiveBookingId,
      studentId,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: null,
    };

    if (isMonthlyLesson) {
      newLockDoc.confirmedAt = admin.firestore.FieldValue.serverTimestamp();
    }

    transaction.set(newLockRef, newLockDoc);

    return {
      success: true,
      lessonId: cleanLessonId,
      monthlyBookingId,
      bookingType: isMonthlyLesson ? 'monthly' : 'manual',
      oldDate: oldDateStr,
      oldStartTime,
      newDate: cleanNewDate,
      newStartTime: cleanNewStartTime,
      newEndTime,
      newDateMs: newStartMs,
      duration: FIXED_LESSON_DURATION_MINUTES,
      targetRecurringSlotId: cleanTargetRecurringSlotId,
      rescheduledByRole: callerRole,
      rescheduleCount: nextRescheduleCount,
      message: `Clase reprogramada exitosamente para el ${newFormattedDate} de ${cleanNewStartTime} a ${newEndTime} hs.`,
    };
  });
}
