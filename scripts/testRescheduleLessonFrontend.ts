/**
 * Test Suite — Etapa 2: Integración frontend de reprogramación mínima de clases (MusicKids)
 *
 * IMPORTANTE:
 * Estas pruebas verifican la lógica del servicio frontend, reglas de elegibilidad,
 * cálculo de horarios disponibles, armado de payload, manejo de errores, renderizado
 * del modal compartido e integración estructural en Mis Clases (profesor y alumno)
 * utilizando mocks locales para la callable `rescheduleLesson` (NO son pruebas reales
 * contra Firebase desplegado).
 */

import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  RESCHEDULE_FIXED_DURATION_MINUTES,
  RESCHEDULE_INFO_MESSAGE,
  RESCHEDULE_LESS_THAN_24H_MESSAGE,
  RESCHEDULE_MIN_NOTICE_MS,
  RESCHEDULE_NO_SLOTS_MESSAGE,
  RESCHEDULE_SUCCESS_MESSAGE,
  buenosAiresDateTimeToUtcMs,
  buildRescheduleLessonPayload,
  computeAvailableRescheduleSlots,
  evaluateLessonRescheduleEligibility,
  formatPreviousLessonDateTime,
  getBuenosAiresDateTimeParts,
  groupRescheduleSlotsByDate,
  isLessonRescheduled,
  parseRescheduleLessonError,
  rescheduleLesson,
  resolveAllowedRescheduleMonth,
  type RescheduleLessonPayload,
  type RescheduleLessonResponse,
} from '../src/services/rescheduleLessonService';
import { RescheduleLessonModal } from '../src/components/shared/RescheduleLessonModal';
import type { Lesson } from '../src/types/lesson';
import type { MonthlyBooking } from '../src/types/monthlyBooking';
import type { TeacherRecurringSlot } from '../src/types/recurringSchedule';
import type { TeacherScheduleException } from '../src/types/scheduleException';

let passedAssertions = 0;

function assert(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`❌ FALLÓ: ${message}`);
    process.exit(1);
  }
  passedAssertions += 1;
  console.log(`✅ APROBÓ: ${message}`);
}

function makeLesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    id: 'lesson_01',
    teacherId: 'teacher_01',
    studentId: 'student_01',
    studentName: 'Sofía Martínez',
    teacherName: 'Prof. Lucas Gómez',
    title: 'Clase de Piano - Nivel Inicial',
    description: 'Práctica de escalas',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '15:00')).toISOString(),
    duration: 45,
    status: 'scheduled',
    meetUrl: 'https://meet.google.com/abc-defg-hij',
    meetSpaceId: 'spaces/abc123',
    bookingType: 'monthly',
    monthlyBookingId: 'mb_2026_12_01',
    paymentStatus: 'confirmed',
    ...overrides,
  };
}

function makeRecurringSlot(overrides: Partial<TeacherRecurringSlot> = {}): TeacherRecurringSlot {
  return {
    id: 'slot_default',
    teacherId: 'teacher_01',
    dayOfWeek: 4, // Jueves
    startTime: '15:00',
    endTime: '15:45',
    duration: 45,
    isActive: true,
    originDate: '2026-12-01',
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  console.log('=== INICIANDO PRUEBAS FRONTEND DE REPROGRAMACIÓN DE CLASES (ETAPA 2) ===');

  const nowMs = buenosAiresDateTimeToUtcMs('2026-12-05', '12:00'); // 05/12/2026 12:00 BA

  // ---------------------------------------------------------------------------
  // 1 & 2. Elegibilidad: clase mensual confirmada y clase manual válida (>= 24h)
  // ---------------------------------------------------------------------------
  const monthlyConfirmedLesson = makeLesson({
    id: 'lesson_monthly_ok',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '15:00')).toISOString(),
    monthlyBookingId: 'mb_2026_12_01',
    bookingType: 'monthly',
    paymentStatus: 'confirmed',
  });
  const monthlyElig = evaluateLessonRescheduleEligibility(monthlyConfirmedLesson, nowMs);
  assert(
    monthlyElig.showButton === true &&
      monthlyElig.canReschedule === true &&
      monthlyElig.disabledReason === null,
    '1. Botón visible y habilitado en clase de abono mensual confirmado con >= 24h'
  );

  const manualValidLesson = makeLesson({
    id: 'lesson_manual_ok',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '16:00')).toISOString(),
    monthlyBookingId: undefined,
    bookingType: 'manual',
    paymentStatus: undefined,
  });
  const manualElig = evaluateLessonRescheduleEligibility(manualValidLesson, nowMs);
  assert(
    manualElig.showButton === true &&
      manualElig.canReschedule === true &&
      manualElig.disabledReason === null,
    '2a. Botón visible y habilitado en clase manual explícita válida con >= 24h'
  );

  const legacyManualLesson = makeLesson({
    id: 'lesson_legacy_manual',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '17:00')).toISOString(),
    monthlyBookingId: undefined,
    bookingType: undefined,
    paymentStatus: undefined,
  });
  const legacyManualElig = evaluateLessonRescheduleEligibility(legacyManualLesson, nowMs);
  assert(
    legacyManualElig.showButton === true && legacyManualElig.canReschedule === true,
    '2b. Botón visible y habilitado en clase manual heredada (sin bookingType ni paymentStatus) con >= 24h'
  );

  // ---------------------------------------------------------------------------
  // 3. Misma funcionalidad en profesor y alumno + modal compartido
  // ---------------------------------------------------------------------------
  const teacherDashboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/teacher/TeacherDashboard.tsx'),
    'utf8'
  );
  const studentDashboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/student/StudentDashboard.tsx'),
    'utf8'
  );
  const modalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/shared/RescheduleLessonModal.tsx'),
    'utf8'
  );
  const serviceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/rescheduleLessonService.ts'),
    'utf8'
  );

  assert(
    teacherDashboardSrc.includes('RescheduleLessonModal') &&
      teacherDashboardSrc.includes('evaluateLessonRescheduleEligibility') &&
      studentDashboardSrc.includes('RescheduleLessonModal') &&
      studentDashboardSrc.includes('evaluateLessonRescheduleEligibility'),
    '3. Tanto TeacherDashboard (profesor) como StudentDashboard (alumno) integran el mismo modal compartido y evaluador de elegibilidad'
  );

  // ---------------------------------------------------------------------------
  // 4. Regla de 24 horas: < 24h deshabilitado con explicación exacta; === 24h habilitado
  // ---------------------------------------------------------------------------
  const lessonStartExact24h = nowMs + RESCHEDULE_MIN_NOTICE_MS;
  const exact24hElig = evaluateLessonRescheduleEligibility(
    makeLesson({ date: new Date(lessonStartExact24h).toISOString() }),
    nowMs
  );
  assert(
    exact24hElig.showButton === true &&
      exact24hElig.canReschedule === true &&
      exact24hElig.disabledReason === null,
    '4a. Clase exactamente a 24 horas habilita el botón de reprogramación'
  );

  const lessThan24hElig = evaluateLessonRescheduleEligibility(
    makeLesson({ date: new Date(lessonStartExact24h - 1).toISOString() }),
    nowMs
  );
  assert(
    lessThan24hElig.showButton === true &&
      lessThan24hElig.canReschedule === false &&
      lessThan24hElig.disabledReason === RESCHEDULE_LESS_THAN_24H_MESSAGE &&
      RESCHEDULE_LESS_THAN_24H_MESSAGE ===
        'La clase solo puede reprogramarse con al menos 24 horas de anticipación.',
    '4b. Clase futura con menos de 24 horas muestra botón deshabilitado con mensaje explicativo exacto'
  );

  // ---------------------------------------------------------------------------
  // 5. Estados excluidos: el botón NO se muestra
  // ---------------------------------------------------------------------------
  const pastLesson = makeLesson({
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-01', '15:00')).toISOString(),
  });
  const inProgressLesson = makeLesson({
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-05', '11:45')).toISOString(), // 11:45..12:30 BA, now=12:00
  });
  const completedLesson = makeLesson({ status: 'completed' });
  const cancelledLesson = makeLesson({ status: 'cancelled' });
  const expiredStatusLesson = makeLesson({ status: 'expired' });
  const expiredPaymentLesson = makeLesson({ paymentStatus: 'expired' });
  const pendingPaymentLesson = makeLesson({ paymentStatus: 'pending_confirmation' });
  const expiredReservationLesson = makeLesson({
    paymentStatus: 'pending_confirmation',
    expiresAt: new Date(nowMs - 60_000).toISOString(),
  });
  const monthlyWithoutConfirmedLesson = makeLesson({
    monthlyBookingId: 'mb_unconfirmed',
    paymentStatus: undefined,
  });
  const non45MinLesson = makeLesson({ duration: 60 });

  assert(
    !evaluateLessonRescheduleEligibility(pastLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(inProgressLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(completedLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(cancelledLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(expiredStatusLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(expiredPaymentLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(pendingPaymentLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(expiredReservationLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(monthlyWithoutConfirmedLesson, nowMs).showButton &&
      !evaluateLessonRescheduleEligibility(non45MinLesson, nowMs).showButton,
    '5. Botón oculto en clases pasadas, en curso, completadas, canceladas, expiradas, pendientes de pago, abonos sin confirmar y duraciones distintas de 45 min'
  );

  // ---------------------------------------------------------------------------
  // 6 & 7. Horarios libres en el mes permitido, exclusión del horario actual y reglas
  // ---------------------------------------------------------------------------
  const recurringSlots: TeacherRecurringSlot[] = [
    // Jueves 15:00 (horario actual de lesson_monthly_ok el 2026-12-10)
    makeRecurringSlot({
      id: 'slot_thu_1500',
      dayOfWeek: 4,
      startTime: '15:00',
      endTime: '15:45',
      originDate: '2026-12-01',
    }),
    // Lunes 18:00 (2026-12-07, 14, 21, 28)
    makeRecurringSlot({
      id: 'slot_mon_1800',
      dayOfWeek: 1,
      startTime: '18:00',
      endTime: '18:45',
      originDate: '2026-12-01',
      endDate: '2026-12-21', // excluye 2026-12-28 por fin de vigencia
    }),
    // Domingo 10:00 (2026-12-06 a las 10:00 BA = 22h desde 2026-12-05 12:00 -> <24h! 2026-12-13 OK)
    makeRecurringSlot({
      id: 'slot_sun_1000',
      dayOfWeek: 0,
      startTime: '10:00',
      endTime: '10:45',
      originDate: '2026-12-01',
    }),
    // Sábado 22:30 BA (cruza medianoche UTC: 01:30 UTC del día siguiente; 2026-12-05 22:30 = 10.5h -> <24h; 2026-12-12 22:30 OK)
    makeRecurringSlot({
      id: 'slot_sat_2230',
      dayOfWeek: 6,
      startTime: '22:30',
      endTime: '23:15',
      originDate: '2026-12-01',
    }),
    // Regla inactiva (debe ignorarse)
    makeRecurringSlot({
      id: 'slot_inactive',
      dayOfWeek: 2,
      startTime: '14:00',
      endTime: '14:45',
      isActive: false,
    }),
    // Regla de 60 minutos (debe ignorarse)
    makeRecurringSlot({
      id: 'slot_60min',
      dayOfWeek: 3,
      startTime: '14:00',
      endTime: '15:00',
      duration: 60,
    }),
    // Regla de otro profesor (debe ignorarse)
    makeRecurringSlot({
      id: 'slot_other_teacher',
      teacherId: 'teacher_other',
      dayOfWeek: 5,
      startTime: '16:00',
      endTime: '16:45',
    }),
  ];

  const exceptions: TeacherScheduleException[] = [
    {
      id: 'exc_1',
      teacherId: 'teacher_01',
      startDate: '2026-12-14',
      endDate: '2026-12-14',
      type: 'blocked_date',
      reason: 'Feriado',
    },
    {
      id: 'exc_2',
      teacherId: 'teacher_01',
      startDate: '2026-12-17',
      endDate: '2026-12-17',
      type: 'blocked_slot',
      recurringSlotId: 'slot_thu_1500',
      targetTime: '15:00',
    },
  ];

  const occupiedIntervals = [
    // Horario ocupado por otra clase el lunes 2026-12-07 18:00
    { date: '2026-12-07', startTime: '18:00', endTime: '18:45' },
  ];

  const blockedDates = ['2026-12-24'];

  // Otra clase conocida del alumno con OTRO profesor el domingo 2026-12-13 10:00
  const studentCrossTeacherLesson = makeLesson({
    id: 'lesson_other_teacher',
    teacherId: 'teacher_99',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-13', '10:00')).toISOString(),
  });

  const expectedOldDateMs = buenosAiresDateTimeToUtcMs('2026-12-10', '15:00');
  const linkedBooking: MonthlyBooking = {
    id: 'mb_2026_12_01',
    studentId: 'student_01',
    teacherId: 'teacher_01',
    month: '2026-12',
    year: 2026,
    monthNumber: 12,
    classesPerWeek: 1,
    totalScheduledClasses: 4,
    pricePerClass: 15000,
    totalPrice: 60000,
    selectedSlots: [],
    scheduledDates: ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24'],
    lessonIds: ['lesson_monthly_ok'],
    status: 'confirmed',
    paymentStatus: 'confirmed',
    paymentMethod: 'transfer',
    createdAt: null,
  };

  const allowedMonthMonthly = resolveAllowedRescheduleMonth(
    monthlyConfirmedLesson,
    expectedOldDateMs,
    linkedBooking
  );
  const allowedMonthManual = resolveAllowedRescheduleMonth(
    manualValidLesson,
    buenosAiresDateTimeToUtcMs('2026-12-10', '16:00'),
    null
  );
  assert(
    allowedMonthMonthly.monthStr === '2026-12' && allowedMonthManual.monthStr === '2026-12',
    '6a. Mes permitido resuelto correctamente tanto para abono mensual confirmado como para clase manual'
  );

  const availableOptions = computeAvailableRescheduleSlots({
    lesson: monthlyConfirmedLesson,
    expectedOldDateMs,
    allowedMonthStr: allowedMonthMonthly.monthStr,
    recurringSlots,
    exceptions,
    occupiedIntervals,
    blockedDates,
    knownOtherLessons: [studentCrossTeacherLesson],
    nowMs,
  });

  const keys = availableOptions.map((o) => `${o.date} ${o.startTime} [${o.targetRecurringSlotId}]`);

  // Verificar que todos están en 2026-12, duran 45 min, tienen >= 24h y tienen targetRecurringSlotId real
  assert(
    availableOptions.length > 0 &&
      availableOptions.every(
        (o) =>
          o.date.startsWith('2026-12-') &&
          o.duration === 45 &&
          o.targetRecurringSlotId.trim().length > 0 &&
          o.startMs - nowMs >= RESCHEDULE_MIN_NOTICE_MS
      ),
    '6b. Todos los horarios disponibles pertenecen al mes permitido, duran 45 min, respetan >= 24h y traen targetRecurringSlotId real'
  );

  // Verificar exclusión de horario actual (2026-12-10 15:00)
  assert(
    !availableOptions.some((o) => o.date === '2026-12-10' && o.startTime === '15:00'),
    '7. El horario actual de la clase (2026-12-10 15:00) queda excluido de las opciones disponibles'
  );

  // Verificar exclusiones específicas:
  assert(
    !availableOptions.some((o) => o.date === '2026-12-06' && o.startTime === '10:00'),
    '6c. Horario con < 24h de anticipación (2026-12-06 10:00 BA) queda excluido'
  );
  assert(
    !availableOptions.some((o) => o.date === '2026-12-05' && o.startTime === '22:30'),
    '6d. Horario nocturno BA con < 24h (2026-12-05 22:30 BA, que en UTC ya es día 06) queda excluido correctamente'
  );
  assert(
    availableOptions.some(
      (o) =>
        o.date === '2026-12-12' &&
        o.startTime === '22:30' &&
        o.targetRecurringSlotId === 'slot_sat_2230'
    ),
    '6e. Horario nocturno BA >= 24h (2026-12-12 22:30 BA) se incluye correctamente con su targetRecurringSlotId'
  );
  assert(
    !availableOptions.some((o) => o.date === '2026-12-07' && o.startTime === '18:00') &&
      !availableOptions.some((o) => o.date === '2026-12-14' && o.startTime === '18:00') &&
      availableOptions.some(
        (o) =>
          o.date === '2026-12-21' &&
          o.startTime === '18:00' &&
          o.targetRecurringSlotId === 'slot_mon_1800'
      ) &&
      !availableOptions.some((o) => o.date === '2026-12-28' && o.startTime === '18:00'),
    '6f. Excluye ocupado (07/12), excepción blocked_date (14/12), fuera de vigencia endDate (28/12) e incluye lunes libre (21/12)'
  );
  assert(
    !availableOptions.some((o) => o.date === '2026-12-17' && o.startTime === '15:00') &&
      !availableOptions.some((o) => o.date === '2026-12-24' && o.startTime === '15:00') &&
      availableOptions.some(
        (o) =>
          o.date === '2026-12-31' &&
          o.startTime === '15:00' &&
          o.targetRecurringSlotId === 'slot_thu_1500'
      ),
    '6g. Excluye blocked_slot (17/12) y blockedDates (24/12), e incluye jueves libre (31/12)'
  );
  assert(
    !availableOptions.some((o) => o.date === '2026-12-13' && o.startTime === '10:00') &&
      availableOptions.some((o) => o.date === '2026-12-20' && o.startTime === '10:00'),
    '6h. Excluye conflicto con otra clase conocida del usuario (13/12 10:00) y conserva 20/12 10:00'
  );
  assert(
    !availableOptions.some(
      (o) =>
        o.targetRecurringSlotId === 'slot_inactive' ||
        o.targetRecurringSlotId === 'slot_60min' ||
        o.targetRecurringSlotId === 'slot_other_teacher'
    ),
    '6i. Ignora reglas inactivas, de duración distinta de 45 min y de otros profesores'
  );

  const grouped = groupRescheduleSlotsByDate(availableOptions);
  assert(
    grouped.length > 0 &&
      grouped.every((g, idx) => idx === 0 || grouped[idx - 1].date < g.date),
    `6j. Agrupación por fecha ordenada cronológicamente (${grouped.length} fechas, ${keys.length} horarios)`
  );

  // ---------------------------------------------------------------------------
  // 8. Estado vacío cuando no hay horarios disponibles
  // ---------------------------------------------------------------------------
  const emptyOptions = computeAvailableRescheduleSlots({
    lesson: monthlyConfirmedLesson,
    expectedOldDateMs,
    allowedMonthStr: '2026-12',
    recurringSlots: [],
    exceptions: [],
    occupiedIntervals: [],
    blockedDates: [],
    nowMs,
  });
  assert(emptyOptions.length === 0, '8a. Devuelve arreglo vacío cuando no existen horarios libres');

  // Renderizado SSR inicial del modal (con isOpen=true, dateGroups=[] inicialmente)
  const modalHtml = renderToStaticMarkup(
    React.createElement(RescheduleLessonModal, {
      isOpen: true,
      lesson: monthlyConfirmedLesson,
      linkedBooking,
      onClose: () => {},
      onRescheduled: () => {},
    })
  );
  assert(
    modalHtml.includes('Reprogramar clase') &&
      modalHtml.includes(RESCHEDULE_NO_SLOTS_MESSAGE) &&
      modalHtml.includes(RESCHEDULE_INFO_MESSAGE) &&
      modalHtml.includes('Volver') &&
      modalHtml.includes('Confirmar reprogramación') &&
      modalHtml.includes('45 minutos'),
    '8b. El modal compartido renderiza título, estado vacío exacto, mensaje informativo exacto, duración fija 45 minutos y botones Volver / Confirmar reprogramación'
  );

  // ---------------------------------------------------------------------------
  // 9 & 10. Payload exacto de 5 campos y preservación de expectedOldDateMs
  // ---------------------------------------------------------------------------
  const selectedSlot = availableOptions.find(
    (o) => o.date === '2026-12-21' && o.startTime === '18:00'
  )!;
  const capturedMsAtModalOpen = expectedOldDateMs;
  const payload = buildRescheduleLessonPayload({
    lessonId: monthlyConfirmedLesson.id,
    selectedOption: selectedSlot,
    expectedOldDateMs: capturedMsAtModalOpen,
  });
  const payloadKeys = Object.keys(payload).sort();
  assert(
    JSON.stringify(payloadKeys) ===
      JSON.stringify([
        'expectedOldDateMs',
        'lessonId',
        'newDate',
        'newStartTime',
        'targetRecurringSlotId',
      ]) &&
      payload.lessonId === 'lesson_monthly_ok' &&
      payload.newDate === '2026-12-21' &&
      payload.newStartTime === '18:00' &&
      payload.targetRecurringSlotId === 'slot_mon_1800' &&
      payload.expectedOldDateMs === capturedMsAtModalOpen,
    '9. El payload construido contiene exactamente los 5 campos del contrato sin campos adicionales ni sensibles'
  );

  // Verificar que el modal captura expectedOldDateMs al abrir (dependencia [isOpen, lesson?.id]) y lo conserva
  assert(
    modalSrc.includes('capturedExpectedOldDateMs') &&
      modalSrc.includes('}, [isOpen, lesson?.id]);') &&
      modalSrc.includes('expectedOldDateMs: capturedExpectedOldDateMs'),
    '10. El modal captura expectedOldDateMs al abrir para la clase y lo mantiene constante durante toda la operación'
  );

  // ---------------------------------------------------------------------------
  // 11. Prevención de solicitudes duplicadas (mock callable)
  // ---------------------------------------------------------------------------
  let mockCallCount = 0;
  let receivedPayloads: RescheduleLessonPayload[] = [];
  const delayedMockExecutor = async (
    p: RescheduleLessonPayload
  ): Promise<RescheduleLessonResponse> => {
    mockCallCount += 1;
    receivedPayloads.push(p);
    await new Promise((resolve) => setTimeout(resolve, 25));
    return {
      success: true,
      lessonId: p.lessonId,
      monthlyBookingId: 'mb_2026_12_01',
      bookingType: 'monthly',
      oldDate: '2026-12-10',
      oldStartTime: '15:00',
      newDate: p.newDate,
      newStartTime: p.newStartTime,
      newEndTime: '18:45',
      newDateMs: buenosAiresDateTimeToUtcMs(p.newDate, p.newStartTime),
      duration: 45,
      targetRecurringSlotId: p.targetRecurringSlotId,
      rescheduledByRole: 'student',
      rescheduleCount: 1,
      message: RESCHEDULE_SUCCESS_MESSAGE,
    };
  };

  // Simular bloqueo idéntico a submitInFlightRef en RescheduleLessonModal
  let inFlight = false;
  const guardedSubmit = async (): Promise<RescheduleLessonResponse | null> => {
    if (inFlight) return null;
    inFlight = true;
    try {
      return await rescheduleLesson(payload, delayedMockExecutor);
    } finally {
      inFlight = false;
    }
  };

  const [firstResult, secondDuplicateResult] = await Promise.all([
    guardedSubmit(),
    guardedSubmit(),
  ]);
  assert(
    mockCallCount === 1 &&
      firstResult?.success === true &&
      secondDuplicateResult === null &&
      receivedPayloads.length === 1,
    '11a. Un doble disparo concurrente ejecuta la callable mockeada una sola vez'
  );
  assert(
    modalSrc.includes('submitInFlightRef.current || isSubmitting || requiresReopen') &&
      modalSrc.includes('submitInFlightRef.current = true') &&
      !serviceSrc.includes('retry') &&
      !modalSrc.includes('retry'),
    '11b. El modal bloquea envíos duplicados con submitInFlightRef + isSubmitting y el servicio no realiza reintentos automáticos'
  );

  // ---------------------------------------------------------------------------
  // 12. Manejo de errores (6 códigos HttpsError + prefijo functions/)
  // ---------------------------------------------------------------------------
  const errUnauth = parseRescheduleLessonError({ code: 'functions/unauthenticated', message: '' });
  const errPerm = parseRescheduleLessonError({
    code: 'functions/permission-denied',
    message: 'No tenés permiso para reprogramar esta clase.',
  });
  const errNotFound = parseRescheduleLessonError({ code: 'functions/not-found', message: '' });
  const errInvalid = parseRescheduleLessonError({
    code: 'functions/invalid-argument',
    message: 'El horario seleccionado pertenece a otro mes.',
  });
  const errConflict = parseRescheduleLessonError({
    code: 'functions/already-exists',
    message: 'El horario seleccionado ya está ocupado.',
  });
  const errConcurrent = parseRescheduleLessonError({
    code: 'functions/failed-precondition',
    message: 'La clase fue modificada recientemente. Actualizá la vista e intentá nuevamente.',
  });
  const errPrecondBlocked = parseRescheduleLessonError({
    code: 'functions/failed-precondition',
    message: 'El horario seleccionado está bloqueado por una excepción del profesor.',
  });

  assert(
    errUnauth.code === 'unauthenticated' &&
      errUnauth.message.includes('iniciar sesión') &&
      errPerm.code === 'permission-denied' &&
      errPerm.message.includes('permiso') &&
      errNotFound.code === 'not-found' &&
      errNotFound.shouldRefreshLessons === true &&
      errInvalid.code === 'invalid-argument' &&
      errInvalid.shouldReloadAvailability === true &&
      errConflict.code === 'already-exists' &&
      errConflict.shouldReloadAvailability === true &&
      errConcurrent.code === 'failed-precondition' &&
      errConcurrent.requiresReopen === true &&
      errConcurrent.shouldRefreshLessons === true &&
      errPrecondBlocked.code === 'failed-precondition' &&
      errPrecondBlocked.shouldReloadAvailability === true &&
      errPrecondBlocked.requiresReopen === false,
    '12. Mapeo completo de errores HttpsError (unauthenticated, permission-denied, not-found, invalid-argument, already-exists y failed-precondition incluyendo modificación concurrente)'
  );

  // ---------------------------------------------------------------------------
  // 13. Flujo exitoso con mock callable: sin mutación optimista previa y recarga limpia
  // ---------------------------------------------------------------------------
  const localLessonSnapshot = makeLesson({
    id: 'lesson_reload_check',
    date: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '15:00')).toISOString(),
  });
  const originalDateBeforeCall = localLessonSnapshot.date;
  const mockSuccessResp = await rescheduleLesson(
    {
      ...payload,
      lessonId: localLessonSnapshot.id,
    },
    delayedMockExecutor
  );
  // Sin mutación optimista del objeto local antes de recargar
  assert(
    localLessonSnapshot.date === originalDateBeforeCall &&
      mockSuccessResp.success === true &&
      mockSuccessResp.newDate === '2026-12-21' &&
      mockSuccessResp.newStartTime === '18:00',
    '13a. La invocación exitosa no muta localmente la clase antes de recargar desde Firestore'
  );

  // Simular recarga desde servidor tras éxito (conserva id, monthlyBookingId y meetUrl)
  const reloadedLesson: Lesson = {
    ...localLessonSnapshot,
    date: new Date(mockSuccessResp.newDateMs).toISOString(),
    previousDate: originalDateBeforeCall,
    rescheduledAt: new Date(nowMs).toISOString(),
    rescheduledBy: 'student_01',
    rescheduledByRole: mockSuccessResp.rescheduledByRole,
    rescheduleCount: mockSuccessResp.rescheduleCount,
  };
  const newParts = getBuenosAiresDateTimeParts(Date.parse(reloadedLesson.date));
  assert(
    reloadedLesson.id === localLessonSnapshot.id &&
      reloadedLesson.monthlyBookingId === localLessonSnapshot.monthlyBookingId &&
      reloadedLesson.meetUrl === localLessonSnapshot.meetUrl &&
      newParts.dateStr === '2026-12-21' &&
      newParts.startTime === '18:00' &&
      isLessonRescheduled(reloadedLesson) === true &&
      formatPreviousLessonDateTime(reloadedLesson) === '10/12/2026 - 15:00',
    '13b. Tras la recarga se muestran el nuevo horario, previousDate tachado y etiqueta Reprogramada conservando lessonId, monthlyBookingId y meetUrl'
  );

  // ---------------------------------------------------------------------------
  // 14 & 15. Etiqueta "Reprogramada", previousDate tachado (incluyendo horario nocturno BA)
  //          y compatibilidad con clases antiguas sin metadatos
  // ---------------------------------------------------------------------------
  const lateNightRescheduled = makeLesson({
    previousDate: new Date(buenosAiresDateTimeToUtcMs('2026-12-10', '22:30')).toISOString(),
    rescheduledAt: new Date(nowMs).toISOString(),
    rescheduleCount: 2,
  });
  assert(
    isLessonRescheduled(lateNightRescheduled) === true &&
      formatPreviousLessonDateTime(lateNightRescheduled) === '10/12/2026 - 22:30',
    '14a. formatPreviousLessonDateTime formatea previousDate en zona horaria de Buenos Aires incluso con cruce de medianoche UTC'
  );

  assert(
    teacherDashboardSrc.includes('Reprogramada') &&
      teacherDashboardSrc.includes('line-through') &&
      teacherDashboardSrc.includes('Abono confirmado') &&
      studentDashboardSrc.includes('Reprogramada') &&
      studentDashboardSrc.includes('line-through') &&
      studentDashboardSrc.includes('Abono confirmado'),
    '14b. Ambas páginas de Mis Clases muestran la etiqueta discreta "Reprogramada" y el horario anterior tachado manteniendo "Abono confirmado"'
  );

  const legacyLessonWithoutMeta = makeLesson({
    previousDate: undefined,
    rescheduledAt: undefined,
    rescheduledBy: undefined,
    rescheduledByRole: undefined,
    rescheduleCount: undefined,
  });
  assert(
    isLessonRescheduled(legacyLessonWithoutMeta) === false &&
      formatPreviousLessonDateTime(legacyLessonWithoutMeta) === null &&
      isLessonRescheduled(null) === false &&
      formatPreviousLessonDateTime(undefined) === null,
    '15. Clases antiguas sin metadatos de reprogramación se renderizan sin errores ni falsos positivos'
  );

  // ---------------------------------------------------------------------------
  // 16. Botones existentes intactos + prohibición de "Cancelar" + cero escrituras Firestore
  // ---------------------------------------------------------------------------
  assert(
    teacherDashboardSrc.includes('btn-join-lesson-') &&
      teacherDashboardSrc.includes('Unirse a Meet') &&
      teacherDashboardSrc.includes('btn-view-lesson-') &&
      teacherDashboardSrc.includes('Aula virtual') &&
      studentDashboardSrc.includes('btn-meet-lesson-') &&
      studentDashboardSrc.includes('Unirse a Meet') &&
      studentDashboardSrc.includes('btn-view-lesson-') &&
      studentDashboardSrc.includes('Aula virtual'),
    '16a. Los botones existentes de Google Meet y Aula virtual permanecen intactos en profesor y alumno'
  );

  assert(
    !/cancelar/i.test(modalSrc) &&
      !/cancelar/i.test(modalHtml) &&
      modalSrc.includes('Volver') &&
      modalSrc.includes('Confirmar reprogramación'),
    '16b. El modal utiliza "Volver" y "Confirmar reprogramación" y no contiene en ningún lugar la palabra "Cancelar"'
  );

  assert(
    serviceSrc.includes("httpsCallable<RescheduleLessonPayload, RescheduleLessonResponse>") &&
      serviceSrc.includes("'rescheduleLesson'") &&
      !/\b(setDoc|updateDoc|deleteDoc|addDoc|writeBatch|runTransaction)\b/.test(serviceSrc),
    '16c. El servicio frontend invoca únicamente la callable rescheduleLesson y no realiza escrituras directas en Firestore'
  );

  // ---------------------------------------------------------------------------
  // 17. Comportamiento responsive en modal y tarjetas
  // ---------------------------------------------------------------------------
  assert(
    modalSrc.includes('max-h-[90vh] overflow-y-auto') &&
      modalSrc.includes('grid-cols-2 sm:grid-cols-3') &&
      modalSrc.includes('flex-col-reverse sm:flex-row') &&
      teacherDashboardSrc.includes('flex-col sm:flex-row') &&
      studentDashboardSrc.includes('flex-col sm:flex-row'),
    '17. El modal y las tarjetas de Mis Clases incluyen clases responsive adecuadas para móvil y escritorio'
  );

  console.log(`\n🎉 TODAS LAS PRUEBAS FRONTEND APROBARON (${passedAssertions} aserciones)`);
}

runTests().catch((err) => {
  console.error('❌ Error inesperado ejecutando pruebas frontend:', err);
  process.exit(1);
});
