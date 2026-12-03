/**
 * Test Suite para BLOQUE 7: Estadísticas del Profesor
 * Verifica reglas críticas y coherencia con la clasificación temporal ("Clase pasada"):
 * 1. Un abono de $65.000 ARS con 4 clases genera exactamente $65.000 ARS de ingresos (no $260.000).
 * 2. Las transferencias pendientes no se suman a los ingresos confirmados.
 * 3. Las clases válidas finalizadas (nowMs >= endMs) o con status histórico 'completed' cuentan como realizadas.
 * 4. Canceladas, expiradas y pendientes de pago nunca cuentan como realizadas.
 * 5. La deduplicación de alumnos activos funciona correctamente.
 * 6. Tasa de ocupación basada en slots recurrentes activos.
 * 7. Tasa de asistencia indica explícitamente "Datos no disponibles".
 * 8. Regresión garantizada: ingresos, pagos, evolución de ingresos y alumnos activos permanecen intactos.
 */

import {
  calculateTeacherStats,
  classifyLessonForStats,
  type StatsPeriodKey,
  type TeacherStatsRawData,
} from '../src/services/teacherStatsService';
import { reconstructMonthlyBookingsFromLessons } from '../src/services/monthlyBookingConfirmationService';
import {
  computeNextLessonTickDelayMs,
  getLessonTemporalState,
} from '../src/utils/meetValidation';
import type { Lesson } from '../src/types/lesson';
import type { MonthlyBooking } from '../src/types/monthlyBooking';
import type { TeacherRecurringSlot } from '../src/types/recurringSchedule';

let passedAssertions = 0;

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ FALLÓ: ${msg}`);
    process.exit(1);
  }
  passedAssertions += 1;
  console.log(`✅ APROBÓ: ${msg}`);
}

console.log('--- INICIANDO PRUEBAS UNITARIAS DE BLOQUE 7: ESTADÍSTICAS ---');

const refDate = new Date(2026, 10, 15, 12, 0, 0); // 15 de Noviembre 2026

// Mock Data base (idéntico al baseline de Bloque 7 para pruebas de regresión)
const mockTeacherId = 'teacher_pro_1';

const mockRecurringSlots: TeacherRecurringSlot[] = [
  {
    id: 'slot_1',
    teacherId: mockTeacherId,
    dayOfWeek: 1, // Lunes
    startTime: '16:00',
    endTime: '16:45',
    duration: 45,
    isActive: true,
    originDate: '2026-11-01',
  },
  {
    id: 'slot_2',
    teacherId: mockTeacherId,
    dayOfWeek: 3, // Miércoles
    startTime: '17:00',
    endTime: '17:45',
    duration: 45,
    isActive: true,
    originDate: '2026-11-01',
  },
];

// Abono 1: Confirmado en Noviembre 2026, 4 clases, $65.000 ARS
const bookingConfirmedNov: MonthlyBooking = {
  id: 'mb_nov_1',
  teacherId: mockTeacherId,
  studentId: 'student_juan',
  studentName: 'Juan Pérez',
  month: '2026-11',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'confirmed',
  confirmedAt: new Date(2026, 10, 2, 10, 0, 0),
  createdAt: new Date(2026, 10, 1, 10, 0, 0),
  updatedAt: new Date(2026, 10, 2, 10, 0, 0),
  recurringSlotIds: ['slot_1'],
};

// Abono 2: PENDIENTE de pago en Noviembre 2026, 4 clases, $65.000 ARS (NO debe sumarse a ingresos)
const bookingPendingNov: MonthlyBooking = {
  id: 'mb_nov_2',
  teacherId: mockTeacherId,
  studentId: 'student_lucia',
  studentName: 'Lucía Gómez',
  month: '2026-11',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'pending_payment_confirmation',
  createdAt: new Date(2026, 10, 5, 10, 0, 0),
  updatedAt: new Date(2026, 10, 5, 10, 0, 0),
  recurringSlotIds: ['slot_2'],
};

// Abono 3: Confirmado en Octubre 2026 (mes anterior), $65.000 ARS
const bookingConfirmedOct: MonthlyBooking = {
  id: 'mb_oct_1',
  teacherId: mockTeacherId,
  studentId: 'student_juan',
  studentName: 'Juan Pérez',
  month: '2026-10',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'confirmed',
  confirmedAt: new Date(2026, 9, 2, 10, 0, 0),
  createdAt: new Date(2026, 9, 1, 10, 0, 0),
  updatedAt: new Date(2026, 9, 2, 10, 0, 0),
  recurringSlotIds: ['slot_1'],
};

// Clases asociadas base
const mockLessons: Lesson[] = [
  // 2 clases completadas para Juan en Noviembre (documentos históricos sin paymentStatus, con abono confirmado)
  {
    id: 'less_nov_1',
    title: 'Clase de Piano',
    teacherId: mockTeacherId,
    studentId: 'student_juan',
    date: new Date(2026, 10, 2, 16, 0, 0) as any,
    duration: 45,
    status: 'completed',
    monthlyBookingId: 'mb_nov_1',
  },
  {
    id: 'less_nov_2',
    title: 'Clase de Piano',
    teacherId: mockTeacherId,
    studentId: 'student_juan',
    date: new Date(2026, 10, 9, 16, 0, 0) as any,
    duration: 45,
    status: 'completed',
    monthlyBookingId: 'mb_nov_1',
  },
  // 1 clase programada futura para Juan en Noviembre
  {
    id: 'less_nov_3',
    title: 'Clase de Piano',
    teacherId: mockTeacherId,
    studentId: 'student_juan',
    date: new Date(2026, 10, 16, 16, 0, 0) as any,
    duration: 45,
    status: 'scheduled',
    monthlyBookingId: 'mb_nov_1',
  },
  // 1 clase programada para otro alumno (Mateo) manual
  {
    id: 'less_nov_4',
    title: 'Clase de Guitarra',
    teacherId: mockTeacherId,
    studentId: 'student_mateo',
    date: new Date(2026, 10, 18, 17, 0, 0) as any,
    duration: 45,
    status: 'scheduled',
  },
  // 1 clase cancelada para Sofía
  {
    id: 'less_nov_5',
    title: 'Clase de Canto',
    teacherId: mockTeacherId,
    studentId: 'student_sofia',
    date: new Date(2026, 10, 20, 15, 0, 0) as any,
    duration: 45,
    status: 'cancelled',
  },
  // 1 clase completada en Octubre (mes anterior)
  {
    id: 'less_oct_1',
    title: 'Clase de Piano',
    teacherId: mockTeacherId,
    studentId: 'student_juan',
    date: new Date(2026, 9, 15, 16, 0, 0) as any,
    duration: 45,
    status: 'completed',
    monthlyBookingId: 'mb_oct_1',
  },
];

const rawData: TeacherStatsRawData = {
  lessons: mockLessons,
  monthlyBookings: [bookingConfirmedNov, bookingPendingNov, bookingConfirmedOct],
  recurringSlots: mockRecurringSlots,
  students: [],
};

// =========================================================================
// BLOQUE A: PRUEBAS ORIGINALES CONSERVADAS + REGRESIÓN COMPARATIVA
// =========================================================================

// PRUEBA 1: Cálculo de período actual (este mes: Noviembre 2026)
const statsThisMonth = calculateTeacherStats(rawData, 'this_month', undefined, undefined, refDate);

assert(
  statsThisMonth.summary.confirmedIncomeARS === 65000,
  `Ingresos confirmados deben ser exactamente $65.000 ARS (obtenido: ${statsThisMonth.summary.confirmedIncomeARS})`
);

assert(
  statsThisMonth.summary.completedLessonsCount === 2,
  `Clases realizadas deben ser exactamente 2 (obtenido: ${statsThisMonth.summary.completedLessonsCount})`
);

assert(
  statsThisMonth.summary.scheduledLessonsCount === 2,
  `Clases programadas deben ser exactamente 2 (obtenido: ${statsThisMonth.summary.scheduledLessonsCount})`
);

assert(
  statsThisMonth.summary.activeStudentsCount === 2,
  `Alumnos activos únicos deben ser 2 (Juan y Mateo) sin duplicar ni incluir cancelados puros (obtenido: ${statsThisMonth.summary.activeStudentsCount})`
);

// PRUEBA 2: Distribución de clases
assert(
  statsThisMonth.classDistribution.total === 5,
  `Total de clases en el mes debe ser 5 (obtenido: ${statsThisMonth.classDistribution.total})`
);
assert(
  statsThisMonth.classDistribution.cancelled === 1,
  `Clases canceladas debe ser 1 (obtenido: ${statsThisMonth.classDistribution.cancelled})`
);
assert(
  statsThisMonth.classDistribution.completed === 2,
  `Clases completadas debe ser 2 (obtenido: ${statsThisMonth.classDistribution.completed})`
);

// PRUEBA 3: Indicadores de Desempeño
assert(
  statsThisMonth.performance.avgLessonsPerStudent === 2,
  `Promedio de clases por alumno debe ser 2.0 (obtenido: ${statsThisMonth.performance.avgLessonsPerStudent})`
);

assert(
  statsThisMonth.performance.occupancyRatePercent !== null && statsThisMonth.performance.occupancyRatePercent > 0,
  `Tasa de ocupación debe ser un porcentaje válido mayor a 0 (obtenido: ${statsThisMonth.performance.occupancyRatePercent}%)`
);

assert(
  statsThisMonth.performance.attendanceRateNote.includes('Datos no disponibles'),
  `Tasa de asistencia debe indicar que los datos no están disponibles sin inventar porcentajes falsos`
);

// PRUEBA 4: Comparación con período anterior (Octubre 2026 vs Noviembre 2026)
assert(
  statsThisMonth.summary.confirmedIncomeDeltaPercent === 0,
  `Variación de ingresos vs mes anterior debe ser 0% (obtenido: ${statsThisMonth.summary.confirmedIncomeDeltaPercent}%)`
);

// PRUEBA 5: Filtro "Últimos 3 meses"
const statsLast3Months = calculateTeacherStats(rawData, 'last_3_months', undefined, undefined, refDate);
assert(
  statsLast3Months.summary.confirmedIncomeARS === 130000,
  `Ingresos últimos 3 meses debe ser $130.000 ARS (obtenido: ${statsLast3Months.summary.confirmedIncomeARS})`
);

// PRUEBA 6: Regresión comparativa estricta contra baseline pre-cambio en los 6 filtros
const expectedRegressionBaseline: Record<
  StatsPeriodKey,
  {
    confirmedIncomeARS: number;
    confirmedIncomeDeltaPercent: number | null;
    activeStudentsCount: number;
    activeStudentsDeltaPercent: number | null;
    monthlyIncome: Array<[string, number]>;
    avgLessonsPerStudent: number;
    occupancyRatePercent: number | null;
    totalAvailableSlots: number;
    activeRecurringSlotsCount: number;
    incomeChangePercent: number | null;
    studentsChangePercent: number | null;
  }
> = {
  this_month: {
    confirmedIncomeARS: 65000,
    confirmedIncomeDeltaPercent: 0,
    activeStudentsCount: 2,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [['2026-08', 0], ['2026-09', 0], ['2026-10', 65000], ['2026-11', 65000]],
    avgLessonsPerStudent: 2,
    occupancyRatePercent: 50,
    totalAvailableSlots: 8,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 0,
    studentsChangePercent: 100,
  },
  last_month: {
    confirmedIncomeARS: 65000,
    confirmedIncomeDeltaPercent: 100,
    activeStudentsCount: 1,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [['2026-07', 0], ['2026-08', 0], ['2026-09', 0], ['2026-10', 65000]],
    avgLessonsPerStudent: 1,
    occupancyRatePercent: 13,
    totalAvailableSlots: 8,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 100,
    studentsChangePercent: 100,
  },
  last_3_months: {
    confirmedIncomeARS: 130000,
    confirmedIncomeDeltaPercent: 100,
    activeStudentsCount: 2,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [['2026-09', 0], ['2026-10', 65000], ['2026-11', 65000]],
    avgLessonsPerStudent: 2.5,
    occupancyRatePercent: 19,
    totalAvailableSlots: 26,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 100,
    studentsChangePercent: 100,
  },
  last_6_months: {
    confirmedIncomeARS: 130000,
    confirmedIncomeDeltaPercent: 100,
    activeStudentsCount: 2,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [
      ['2026-06', 0],
      ['2026-07', 0],
      ['2026-08', 0],
      ['2026-09', 0],
      ['2026-10', 65000],
      ['2026-11', 65000],
    ],
    avgLessonsPerStudent: 2.5,
    occupancyRatePercent: 10,
    totalAvailableSlots: 52,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 100,
    studentsChangePercent: 100,
  },
  this_year: {
    confirmedIncomeARS: 130000,
    confirmedIncomeDeltaPercent: 100,
    activeStudentsCount: 2,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [
      ['2026-01', 0], ['2026-02', 0], ['2026-03', 0], ['2026-04', 0],
      ['2026-05', 0], ['2026-06', 0], ['2026-07', 0], ['2026-08', 0],
      ['2026-09', 0], ['2026-10', 65000], ['2026-11', 65000], ['2026-12', 0],
    ],
    avgLessonsPerStudent: 2.5,
    occupancyRatePercent: 5,
    totalAvailableSlots: 104,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 100,
    studentsChangePercent: 100,
  },
  custom: {
    confirmedIncomeARS: 130000,
    confirmedIncomeDeltaPercent: 100,
    activeStudentsCount: 2,
    activeStudentsDeltaPercent: 100,
    monthlyIncome: [['2026-10', 65000], ['2026-11', 65000]],
    avgLessonsPerStudent: 2.5,
    occupancyRatePercent: 28,
    totalAvailableSlots: 18,
    activeRecurringSlotsCount: 2,
    incomeChangePercent: 100,
    studentsChangePercent: 100,
  },
};

for (const periodKey of Object.keys(expectedRegressionBaseline) as StatsPeriodKey[]) {
  const expected = expectedRegressionBaseline[periodKey];
  const actual = calculateTeacherStats(rawData, periodKey, '2026-10-01', '2026-11-30', refDate);
  const actualMonthlyIncome = actual.monthlyTrend.map((m) => [m.monthKey, m.incomeARS]);

  assert(
    actual.summary.confirmedIncomeARS === expected.confirmedIncomeARS &&
      actual.summary.confirmedIncomeDeltaPercent === expected.confirmedIncomeDeltaPercent &&
      actual.performance.previousPeriodComparison.incomeChangePercent === expected.incomeChangePercent,
    `Regresión [${periodKey}]: ingresos confirmados y delta porcentual de ingresos permanecen idénticos al baseline`
  );

  assert(
    JSON.stringify(actualMonthlyIncome) === JSON.stringify(expected.monthlyIncome),
    `Regresión [${periodKey}]: evolución mensual de ingresos permanece idéntica al baseline`
  );

  assert(
    actual.summary.activeStudentsCount === expected.activeStudentsCount &&
      actual.summary.activeStudentsDeltaPercent === expected.activeStudentsDeltaPercent &&
      actual.performance.previousPeriodComparison.studentsChangePercent === expected.studentsChangePercent,
    `Regresión [${periodKey}]: alumnos activos y delta porcentual permanecen idénticos al baseline`
  );

  assert(
    actual.performance.avgLessonsPerStudent === expected.avgLessonsPerStudent &&
      actual.performance.occupancyRatePercent === expected.occupancyRatePercent &&
      actual.performance.totalAvailableSlots === expected.totalAvailableSlots &&
      actual.performance.activeRecurringSlotsCount === expected.activeRecurringSlotsCount &&
      actual.performance.attendanceRateNote.includes('Datos no disponibles'),
    `Regresión [${periodKey}]: indicadores complementarios permanecen intactos`
  );
}

// =========================================================================
// BLOQUE B: CLASIFICADOR CENTRALIZADO (CASOS 1 A 18)
// =========================================================================
console.log('\n--- PRUEBAS DEL CLASIFICADOR CENTRALIZADO classifyLessonForStats ---');

// Helper de fecha en America/Argentina/Buenos_Aires (-03:00)
const baDate = (isoWithoutTz: string): Date => new Date(`${isoWithoutTz}-03:00`);
const dec3Ref = baDate('2026-12-03T12:00:00');
const dec3Ms = dec3Ref.getTime();

const historicalConfirmedBooking: MonthlyBooking = {
  id: 'mb_hist_confirmed',
  teacherId: mockTeacherId,
  studentId: 'st_hist',
  month: '2026-12',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'confirmed',
  confirmedAt: baDate('2026-12-01T09:00:00'),
  createdAt: baDate('2026-12-01T08:00:00'),
  updatedAt: baDate('2026-12-01T09:00:00'),
  recurringSlotIds: ['slot_1'],
};

const historicalPhase1ConfirmedBooking: MonthlyBooking = {
  id: 'mb_hist_phase1',
  teacherId: mockTeacherId,
  studentId: 'st_hist_p1',
  month: '2026-12',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'confirmed',
  occurrences: [
    { date: '2026-12-01', startTime: '10:00', endTime: '10:45', duration: 45 },
  ],
  createdAt: baDate('2026-12-01T08:00:00'),
  updatedAt: baDate('2026-12-01T08:00:00'),
  recurringSlotIds: ['slot_1'],
};

const pendingBooking: MonthlyBooking = {
  id: 'mb_pending_evidence',
  teacherId: mockTeacherId,
  studentId: 'st_pend',
  month: '2026-12',
  weeklyFrequency: 1,
  totalLessons: 4,
  totalPrice: 65000,
  price: 65000,
  currency: 'ARS',
  status: 'pending_payment_confirmation',
  createdAt: baDate('2026-12-01T08:00:00'),
  updatedAt: baDate('2026-12-01T08:00:00'),
  recurringSlotIds: ['slot_1'],
};

// Verificar explícitamente que reconstructMonthlyBookingsFromLessons infiere status: 'confirmed'
// cuando una clase mensual no tiene paymentStatus, y que classifyLessonForStats NO lo acepta como evidencia
const lessonWithoutPaymentStatusForFallback: Lesson = {
  id: 'less_fallback_unverified',
  title: 'Clase mensual sin paymentStatus',
  teacherId: mockTeacherId,
  studentId: 'st_unverified',
  date: baDate('2026-12-01T11:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_reconstructed_only',
};
const reconstructedBookings = reconstructMonthlyBookingsFromLessons(mockTeacherId, [
  lessonWithoutPaymentStatusForFallback,
]);
assert(
  reconstructedBookings.length === 1 &&
    reconstructedBookings[0].status === 'confirmed' &&
    !reconstructedBookings[0].confirmedAt &&
    reconstructedBookings[0].totalPrice === 0,
  'Verificación de fallback: reconstructMonthlyBookingsFromLessons infiere status="confirmed" sin evidencia real de pago'
);

const bookingsMap = new Map<string, MonthlyBooking>([
  [historicalConfirmedBooking.id, historicalConfirmedBooking],
  [historicalPhase1ConfirmedBooking.id, historicalPhase1ConfirmedBooking],
  [pendingBooking.id, pendingBooking],
  [reconstructedBookings[0].id, reconstructedBookings[0]],
]);

// Caso 1: Clase manual pasada con status: 'scheduled'
const manualPastLesson: Lesson = {
  id: 'c1_manual_past',
  title: 'Clase manual pasada',
  teacherId: mockTeacherId,
  studentId: 'st_1',
  date: baDate('2026-12-01T15:00:00') as any,
  duration: 45,
  status: 'scheduled',
  ...({ bookingType: 'manual' } as any),
};
assert(
  classifyLessonForStats(manualPastLesson, dec3Ms, bookingsMap) === 'completed' &&
    getLessonTemporalState(manualPastLesson, dec3Ms).label === 'Clase pasada',
  'Caso 1: Clase manual pasada con status="scheduled" se clasifica como completed'
);

// Caso 2: Clase de abono confirmado pasada con status: 'scheduled'
const confirmedPastLesson: Lesson = {
  id: 'c2_confirmed_past',
  title: 'Clase abono confirmada pasada',
  teacherId: mockTeacherId,
  studentId: 'st_2',
  date: baDate('2026-12-02T15:30:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_confirmed_2',
  ...({ paymentStatus: 'confirmed' } as any),
};
assert(
  classifyLessonForStats(confirmedPastLesson, dec3Ms, bookingsMap) === 'completed' &&
    getLessonTemporalState(confirmedPastLesson, dec3Ms).label === 'Clase pasada',
  'Caso 2: Clase de abono confirmado pasada con status="scheduled" se clasifica como completed'
);

// Caso 3: Clase futura confirmada
const confirmedFutureLesson: Lesson = {
  id: 'c3_confirmed_future',
  title: 'Clase futura confirmada',
  teacherId: mockTeacherId,
  studentId: 'st_2',
  date: baDate('2026-12-10T15:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_confirmed_2',
  ...({ paymentStatus: 'confirmed' } as any),
};
assert(
  classifyLessonForStats(confirmedFutureLesson, dec3Ms, bookingsMap) === 'scheduled',
  'Caso 3: Clase futura confirmada se clasifica como scheduled'
);

// Caso 4 y 5: Clase actualmente en curso y transición exacta al alcanzar endMs
const inProgressLesson: Lesson = {
  id: 'c4_in_progress',
  title: 'Clase en curso',
  teacherId: mockTeacherId,
  studentId: 'st_3',
  date: baDate('2026-12-03T11:30:00') as any, // 11:30 -> 12:15 BA
  duration: 45,
  status: 'scheduled',
  ...({ bookingType: 'manual' } as any),
};
const startInProgMs = baDate('2026-12-03T11:30:00').getTime();
const endInProgMs = baDate('2026-12-03T12:15:00').getTime();

assert(
  classifyLessonForStats(inProgressLesson, startInProgMs, bookingsMap) === 'scheduled' &&
    classifyLessonForStats(inProgressLesson, dec3Ms, bookingsMap) === 'scheduled' &&
    getLessonTemporalState(inProgressLesson, dec3Ms).phase === 'in_progress',
  'Caso 4: Clase actualmente en curso (startMs <= nowMs < endMs) se mantiene como scheduled'
);

assert(
  classifyLessonForStats(inProgressLesson, endInProgMs - 1, bookingsMap) === 'scheduled' &&
    classifyLessonForStats(inProgressLesson, endInProgMs, bookingsMap) === 'completed',
  'Caso 5: Transición exacta en endMs (endMs - 1 => scheduled, endMs => completed)'
);

// Caso 6: Clase cancelada cuya fecha ya pasó
const cancelledPastLesson: Lesson = {
  id: 'c6_cancelled_past',
  title: 'Clase cancelada pasada',
  teacherId: mockTeacherId,
  studentId: 'st_4',
  date: baDate('2026-12-01T10:00:00') as any,
  duration: 45,
  status: 'cancelled',
  ...({ paymentStatus: 'confirmed' } as any),
};
assert(
  classifyLessonForStats(cancelledPastLesson, dec3Ms, bookingsMap) === 'cancelled',
  'Caso 6: Clase cancelada cuya fecha ya pasó se clasifica como cancelled (nunca completed ni scheduled)'
);

// Caso 7: Reserva expirada (status: 'expired' y paymentStatus: 'expired')
const expiredStatusLesson: Lesson = {
  id: 'c7a_expired_status',
  title: 'Reserva expirada',
  teacherId: mockTeacherId,
  studentId: 'st_5',
  date: baDate('2026-12-01T09:00:00') as any,
  duration: 45,
  status: 'expired',
  monthlyBookingId: 'mb_exp',
  ...({ paymentStatus: 'expired' } as any),
};
const expiredPaymentOnlyLesson: Lesson = {
  id: 'c7b_expired_payment',
  title: 'Reserva paymentStatus expired',
  teacherId: mockTeacherId,
  studentId: 'st_5',
  date: baDate('2026-12-08T09:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_exp2',
  ...({ paymentStatus: 'expired' } as any),
};
assert(
  classifyLessonForStats(expiredStatusLesson, dec3Ms, bookingsMap) === 'excluded' &&
    classifyLessonForStats(expiredPaymentOnlyLesson, dec3Ms, bookingsMap) === 'excluded',
  'Caso 7: Reservas expiradas se excluyen de realizadas, programadas y total'
);

// Caso 8: Reserva pendiente de pago vigente (< 24h), tanto futura como pasada
const pendingPaymentFutureLesson: Lesson = {
  id: 'c8a_pending_future',
  title: 'Pendiente futura',
  teacherId: mockTeacherId,
  studentId: 'st_6',
  date: baDate('2026-12-05T16:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_pending_live',
  ...({
    paymentStatus: 'pending_confirmation',
    expiresAt: baDate('2026-12-04T10:00:00'),
  } as any),
};
const pendingPaymentPastLesson: Lesson = {
  id: 'c8b_pending_past',
  title: 'Pendiente pasada',
  teacherId: mockTeacherId,
  studentId: 'st_6',
  date: baDate('2026-12-02T10:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_pending_live',
  ...({
    paymentStatus: 'pending_confirmation',
    expiresAt: baDate('2026-12-04T10:00:00'),
  } as any),
};
assert(
  classifyLessonForStats(pendingPaymentFutureLesson, dec3Ms, bookingsMap) === 'excluded' &&
    classifyLessonForStats(pendingPaymentPastLesson, dec3Ms, bookingsMap) === 'excluded',
  'Caso 8: Reservas pendientes de confirmación de pago se excluyen incluso si su fecha ya pasó'
);

// Caso 9: Reserva vencida (> 24h) todavía no procesada por la Cloud Function
const staleExpiredLesson: Lesson = {
  id: 'c9_stale_expired',
  title: 'Pendiente vencida sin barrer',
  teacherId: mockTeacherId,
  studentId: 'st_7',
  date: baDate('2026-12-01T14:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_stale_exp',
  ...({
    paymentStatus: 'pending_confirmation',
    expiresAt: baDate('2026-12-02T12:00:00'), // ya venció respecto de dec3Ms
  } as any),
};
assert(
  classifyLessonForStats(staleExpiredLesson, dec3Ms, bookingsMap) === 'excluded',
  'Caso 9: Reserva vencida no procesada aún por Cloud Function se excluye'
);

// Caso 10: Documento histórico con status: 'completed'
const historicalExplicitCompletedLesson: Lesson = {
  id: 'c10_hist_completed',
  title: 'Histórica completed',
  teacherId: mockTeacherId,
  studentId: 'st_8',
  date: baDate('2026-12-01T12:00:00') as any,
  duration: 45,
  status: 'completed',
};
assert(
  classifyLessonForStats(historicalExplicitCompletedLesson, dec3Ms, bookingsMap) === 'completed',
  'Caso 10: Documento histórico válido con status="completed" se clasifica como completed'
);

// Caso 11: Abono histórico confirmado sin paymentStatus en la clase (con confirmedAt y Fase 1 con precio/occurrences)
const historicalNoPaymentStatusLessonA: Lesson = {
  id: 'c11a_hist_confirmed',
  title: 'Histórica mensual confirmada',
  teacherId: mockTeacherId,
  studentId: 'st_hist',
  date: baDate('2026-12-01T14:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_hist_confirmed',
};
const historicalNoPaymentStatusLessonB: Lesson = {
  id: 'c11b_hist_phase1',
  title: 'Histórica mensual Fase 1',
  teacherId: mockTeacherId,
  studentId: 'st_hist_p1',
  date: baDate('2026-12-01T10:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_hist_phase1',
};
assert(
  classifyLessonForStats(historicalNoPaymentStatusLessonA, dec3Ms, bookingsMap) === 'completed' &&
    classifyLessonForStats(historicalNoPaymentStatusLessonB, dec3Ms, bookingsMap) === 'completed',
  'Caso 11: Abono histórico confirmado sin paymentStatus en la clase es validado mediante rawData.monthlyBookings'
);

// Caso 12: Clase mensual sin evidencia suficiente de confirmación
const monthlyMissingBookingLesson: Lesson = {
  id: 'c12a_missing_booking',
  title: 'Mensual sin booking',
  teacherId: mockTeacherId,
  studentId: 'st_9',
  date: baDate('2026-12-01T13:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_inexistente',
};
const monthlyPendingBookingLesson: Lesson = {
  id: 'c12b_pending_booking',
  title: 'Mensual con booking pendiente',
  teacherId: mockTeacherId,
  studentId: 'st_pend',
  date: baDate('2026-12-01T13:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_pending_evidence',
};
assert(
  classifyLessonForStats(monthlyMissingBookingLesson, dec3Ms, bookingsMap) === 'excluded' &&
    classifyLessonForStats(monthlyPendingBookingLesson, dec3Ms, bookingsMap) === 'excluded' &&
    classifyLessonForStats(lessonWithoutPaymentStatusForFallback, dec3Ms, bookingsMap) === 'excluded',
  'Caso 12: Clase mensual sin evidencia real de confirmación (sin booking, booking pendiente o inferido por fallback) se excluye'
);

// Caso 18: Manejo seguro de fechas inválidas
const invalidDateLessons: Lesson[] = [
  { ...manualPastLesson, id: 'inv_1', date: null as any },
  { ...manualPastLesson, id: 'inv_2', date: undefined as any },
  { ...manualPastLesson, id: 'inv_3', date: 'fecha-invalida' as any },
  { ...manualPastLesson, id: 'inv_4', date: new Date('invalid') as any },
  { ...manualPastLesson, id: 'inv_5', date: {} as any },
];
assert(
  invalidDateLessons.every((l) => classifyLessonForStats(l, dec3Ms, bookingsMap) === 'excluded'),
  'Caso 18: Fechas inválidas o imposibles de interpretar se clasifican de forma segura como excluded sin excepciones'
);

// =========================================================================
// BLOQUE C: ESCENARIO REAL REPORTADO (NOV/DIC 2026) Y ESCENARIO +9 FUTURAS
// =========================================================================
console.log('\n--- PRUEBAS DEL ESCENARIO REAL REPORTADO (DIC/NOV 2026) ---');

const reportedNovLesson: Lesson = {
  id: 'rep_nov_19',
  title: 'Clase manual 19/11',
  teacherId: mockTeacherId,
  studentId: 'st_real_1',
  date: baDate('2026-11-19T13:10:00') as any,
  duration: 45,
  status: 'scheduled',
  ...({ bookingType: 'manual' } as any),
};
const reportedDecLesson1: Lesson = {
  id: 'rep_dec_01',
  title: 'Clase confirmada 01/12',
  teacherId: mockTeacherId,
  studentId: 'st_real_2',
  date: baDate('2026-12-01T15:00:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_real_dec',
  ...({ paymentStatus: 'confirmed' } as any),
};
const reportedDecLesson2: Lesson = {
  id: 'rep_dec_02',
  title: 'Clase confirmada 02/12',
  teacherId: mockTeacherId,
  studentId: 'st_real_2',
  date: baDate('2026-12-02T15:30:00') as any,
  duration: 45,
  status: 'scheduled',
  monthlyBookingId: 'mb_real_dec',
  ...({ paymentStatus: 'confirmed' } as any),
};

const reportedBookingDec: MonthlyBooking = {
  id: 'mb_real_dec',
  teacherId: mockTeacherId,
  studentId: 'st_real_2',
  month: '2026-12',
  weeklyFrequency: 2,
  totalLessons: 8,
  totalPrice: 120000,
  price: 120000,
  currency: 'ARS',
  status: 'confirmed',
  confirmedAt: baDate('2026-12-01T10:00:00'),
  createdAt: baDate('2026-12-01T09:00:00'),
  updatedAt: baDate('2026-12-01T10:00:00'),
  recurringSlotIds: ['slot_1', 'slot_2'],
};

const reportedRawData: TeacherStatsRawData = {
  lessons: [reportedNovLesson, reportedDecLesson1, reportedDecLesson2],
  monthlyBookings: [reportedBookingDec],
  recurringSlots: mockRecurringSlots,
  students: [],
};

const reportedStatsDec = calculateTeacherStats(
  reportedRawData,
  'this_month',
  undefined,
  undefined,
  dec3Ref
);

assert(
  reportedStatsDec.summary.completedLessonsCount === 2,
  `Escenario reportado (Dic 2026): Clases realizadas = 2 (obtenido: ${reportedStatsDec.summary.completedLessonsCount})`
);
assert(
  reportedStatsDec.summary.scheduledLessonsCount === 0,
  `Escenario reportado (Dic 2026): Clases programadas = 0, sin duplicación (obtenido: ${reportedStatsDec.summary.scheduledLessonsCount})`
);
assert(
  reportedStatsDec.summary.completedLessonsDeltaPercent === 100,
  `Escenario reportado (Dic vs Nov): Variación de realizadas = +100% (2 vs 1) (obtenido: ${reportedStatsDec.summary.completedLessonsDeltaPercent}%)`
);

const reportedStatsLastMonth = calculateTeacherStats(
  reportedRawData,
  'last_month',
  undefined,
  undefined,
  dec3Ref
);
assert(
  reportedStatsLastMonth.summary.completedLessonsCount === 1 &&
    reportedStatsLastMonth.summary.scheduledLessonsCount === 0,
  `Escenario reportado (Mes anterior - Nov 2026): 1 realizada, 0 programadas`
);

const trendNov = reportedStatsDec.monthlyTrend.find((m) => m.monthKey === '2026-11');
const trendDec = reportedStatsDec.monthlyTrend.find((m) => m.monthKey === '2026-12');
assert(
  trendNov?.completedClasses === 1 &&
    trendNov?.scheduledClasses === 0 &&
    trendDec?.completedClasses === 2 &&
    trendDec?.scheduledClasses === 0,
  'Escenario reportado: Evolución Mensual (Actividad de Clases) muestra Nov=1 realizada y Dic=2 realizadas'
);
assert(
  reportedStatsDec.classDistribution.completed === 2 &&
    reportedStatsDec.classDistribution.scheduled === 0 &&
    reportedStatsDec.classDistribution.cancelled === 0 &&
    reportedStatsDec.classDistribution.total === 2 &&
    reportedStatsDec.classDistribution.completedPercent === 100,
  'Escenario reportado: Distribución de Clases consistente (2 realizadas, 0 programadas, total 2, 100%)'
);

// Escenario adicional: 2 pasadas + 9 futuras válidas en diciembre (+ excluidas e inProgress verificadas)
const nineFutureDecLessons: Lesson[] = Array.from({ length: 9 }, (_, idx) => {
  const day = String(4 + idx * 2).padStart(2, '0'); // 04, 06, 08, ..., 20 de diciembre
  return {
    id: `rep_dec_future_${idx + 1}`,
    title: `Clase futura ${idx + 1}`,
    teacherId: mockTeacherId,
    studentId: 'st_real_2',
    date: baDate(`2026-12-${day}T15:00:00`) as any,
    duration: 45,
    status: 'scheduled',
    monthlyBookingId: 'mb_real_dec',
    ...({ paymentStatus: 'confirmed' } as any),
  };
});

const scenario11RawData: TeacherStatsRawData = {
  lessons: [
    reportedNovLesson,
    reportedDecLesson1,
    reportedDecLesson2,
    ...nineFutureDecLessons,
  ],
  monthlyBookings: [reportedBookingDec],
  recurringSlots: mockRecurringSlots,
  students: [],
};

const scenario11Stats = calculateTeacherStats(
  scenario11RawData,
  'this_month',
  undefined,
  undefined,
  dec3Ref
);

assert(
  scenario11Stats.summary.completedLessonsCount === 2 &&
    scenario11Stats.summary.scheduledLessonsCount === 9 &&
    scenario11Stats.classDistribution.total === 11 &&
    scenario11Stats.classDistribution.completed === 2 &&
    scenario11Stats.classDistribution.scheduled === 9 &&
    scenario11Stats.classDistribution.cancelled === 0,
  `Escenario 2 pasadas + 9 futuras en diciembre: realizadas=2, programadas=9, total=11 (obtenido: ${scenario11Stats.summary.completedLessonsCount}/${scenario11Stats.summary.scheduledLessonsCount}/${scenario11Stats.classDistribution.total})`
);
assert(
  scenario11Stats.classDistribution.completedPercent === 18 &&
    scenario11Stats.classDistribution.scheduledPercent === 82 &&
    scenario11Stats.classDistribution.cancelledPercent === 0,
  'Escenario 11 clases: porcentajes consistentes sobre total=11 (18% realizadas, 82% programadas, 0% canceladas)'
);

// =========================================================================
// BLOQUE D: NO DUPLICACIÓN, EXCLUIDAS, IN-PROGRESS, 6 FILTROS Y ACTUALIZACIÓN REACTIVA
// =========================================================================
console.log('\n--- PRUEBAS DE CONSISTENCIA GLOBAL, 6 FILTROS Y TRANSICIÓN REACTIVA ---');

const mixedRawData: TeacherStatsRawData = {
  lessons: [
    reportedNovLesson, // Nov: completed (1)
    reportedDecLesson1, // Dic: completed (1)
    reportedDecLesson2, // Dic: completed (2)
    inProgressLesson, // Dic: scheduled + inProgress (1)
    confirmedFutureLesson, // Dic: scheduled (2)
    cancelledPastLesson, // Dic: cancelled (1)
    expiredStatusLesson, // Dic: excluded
    pendingPaymentFutureLesson, // Dic: excluded
    pendingPaymentPastLesson, // Dic: excluded
    staleExpiredLesson, // Dic: excluded
    monthlyMissingBookingLesson, // Dic: excluded
    ...invalidDateLessons, // excluded
  ],
  monthlyBookings: [reportedBookingDec, pendingBooking, reconstructedBookings[0]],
  recurringSlots: mockRecurringSlots,
  students: [],
};

const mixedDecStats = calculateTeacherStats(
  mixedRawData,
  'this_month',
  undefined,
  undefined,
  dec3Ref
);

assert(
  mixedDecStats.summary.completedLessonsCount === 2 &&
    mixedDecStats.summary.scheduledLessonsCount === 2 &&
    mixedDecStats.classDistribution.cancelled === 1 &&
    mixedDecStats.classDistribution.inProgress === 1 &&
    mixedDecStats.classDistribution.total === 5,
  'Casos 13 y 14: excluidas no suman al total, inProgress es subconjunto de scheduled y total = completed + scheduled + cancelled (2 + 2 + 1 = 5)'
);
assert(
  mixedDecStats.classDistribution.completedPercent === 40 &&
    mixedDecStats.classDistribution.scheduledPercent === 40 &&
    mixedDecStats.classDistribution.cancelledPercent === 20,
  'Caso 14: porcentajes de Distribución de Clases calculados sobre el mismo total válido (40% / 40% / 20%)'
);
const mixedTrendDec = mixedDecStats.monthlyTrend.find((m) => m.monthKey === '2026-12');
assert(
  mixedTrendDec?.completedClasses === 2 &&
    mixedTrendDec?.scheduledClasses === 2 &&
    mixedTrendDec?.cancelledClasses === 1 &&
    mixedTrendDec?.totalClasses === 5,
  'Caso 14: Actividad de Clases en Evolución Mensual usa el mismo clasificador y total (2/2/1/5)'
);
assert(
  mixedDecStats.performance.previousPeriodComparison.lessonsChangePercent === 300,
  `Caso 16: Comparación general de actividad de clases vs mes anterior (4 válidas en Dic vs 1 en Nov => +300%, obtenido: ${mixedDecStats.performance.previousPeriodComparison.lessonsChangePercent}%)`
);

// Caso 15: Funcionamiento de los 6 filtros de período con datos mezclados
const statsLast3Mixed = calculateTeacherStats(mixedRawData, 'last_3_months', undefined, undefined, dec3Ref);
const statsLast6Mixed = calculateTeacherStats(mixedRawData, 'last_6_months', undefined, undefined, dec3Ref);
const statsYearMixed = calculateTeacherStats(mixedRawData, 'this_year', undefined, undefined, dec3Ref);
const statsCustomMixed = calculateTeacherStats(
  mixedRawData,
  'custom',
  '2026-11-15',
  '2026-12-02',
  dec3Ref
);

assert(
  statsLast3Mixed.summary.completedLessonsCount === 3 &&
    statsLast3Mixed.summary.scheduledLessonsCount === 2 &&
    statsLast3Mixed.classDistribution.total === 6,
  'Caso 15 [last_3_months]: 3 realizadas (1 Nov + 2 Dic), 2 programadas, 1 cancelada, total=6'
);
assert(
  statsLast6Mixed.summary.completedLessonsCount === 3 &&
    statsLast6Mixed.summary.scheduledLessonsCount === 2 &&
    statsLast6Mixed.classDistribution.total === 6,
  'Caso 15 [last_6_months]: 3 realizadas, 2 programadas, 1 cancelada, total=6'
);
assert(
  statsYearMixed.summary.completedLessonsCount === 3 &&
    statsYearMixed.summary.scheduledLessonsCount === 2 &&
    statsYearMixed.classDistribution.total === 6,
  'Caso 15 [this_year]: 3 realizadas, 2 programadas, 1 cancelada, total=6'
);
assert(
  statsCustomMixed.summary.completedLessonsCount === 3 &&
    statsCustomMixed.summary.scheduledLessonsCount === 0 &&
    statsCustomMixed.classDistribution.cancelled === 1 &&
    statsCustomMixed.classDistribution.total === 4,
  'Caso 15 [custom 15/11–02/12]: 3 realizadas, 0 programadas, 1 cancelada, total=4'
);

// Caso 17: Actualización temporal sin recargar la página (reutilizando computeNextLessonTickDelayMs del hook useLessonTimeTick)
const beforeEndRef = new Date(endInProgMs - 1000); // 1 segundo antes del fin de inProgressLesson
const scheduledDelayMs = computeNextLessonTickDelayMs(mixedRawData.lessons, beforeEndRef.getTime());
assert(
  scheduledDelayMs !== null && scheduledDelayMs >= 1000 && scheduledDelayMs <= 1100,
  `Caso 17: useLessonTimeTick/computeNextLessonTickDelayMs programa tick exacto al cierre de la clase en curso (${scheduledDelayMs} ms)`
);

const statsBeforeTick = calculateTeacherStats(
  mixedRawData,
  'this_month',
  undefined,
  undefined,
  beforeEndRef
);
const statsAfterTick = calculateTeacherStats(
  mixedRawData,
  'this_month',
  undefined,
  undefined,
  new Date(endInProgMs)
);
assert(
  statsBeforeTick.summary.completedLessonsCount === 2 &&
    statsBeforeTick.summary.scheduledLessonsCount === 2 &&
    statsBeforeTick.classDistribution.inProgress === 1 &&
    statsAfterTick.summary.completedLessonsCount === 3 &&
    statsAfterTick.summary.scheduledLessonsCount === 1 &&
    statsAfterTick.classDistribution.inProgress === 0 &&
    statsAfterTick.classDistribution.total === 5,
  'Caso 17: Al dispararse el tick en endMs sin recargar ni tocar Firestore, la clase pasa automáticamente de programada (en curso) a realizada manteniendo total=5'
);

console.log(`\n🎉 TODAS LAS PRUEBAS DE ESTADÍSTICAS DEL PROFESOR PASARON CON ÉXITO (${passedAssertions} aserciones).`);
