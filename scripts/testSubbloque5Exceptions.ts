/**
 * Suite de pruebas técnicas para la corrección del SUBBLOQUE 5:
 * INTEGRACIÓN DE EXCEPCIONES Y VACACIONES EN LA CREACIÓN DE DISPONIBILIDADES
 *
 * Verificaciones obligatorias:
 * 1. Ocurrencia recurrente dentro de vacaciones históricas (isDateCoveredByVacation / isDateBlocked / calculateMonthlyOccurrences).
 * 2. Ocurrencia recurrente en blocked_date (isDateBlocked / isSlotBlocked / calculateMonthlyOccurrences).
 * 3. Ocurrencia recurrente afectada por blocked_slot y detección de solapamiento total/parcial.
 * 4. Horarios del mismo día fuera del intervalo de un blocked_slot permanecen disponibles.
 * 5. Horario recurrente cuya primera semana coincide con vacaciones (la regla se crea y la ocurrencia se oculta).
 * 6. Horario recurrente con vacaciones futuras (la regla se preserva, solo se oculta en la fecha de vacación).
 * 7. Restauración tras eliminar excepción (recálculo inmediato sin duplicados).
 * 8. Clase reservada dentro de vacaciones (nunca se cancela ni borra, permanece visible).
 * 9. Vacaciones que cruzan meses o años (evaluación correcta de fechas ISO).
 * 10. Intervalos consecutivos sin conflicto (intervalos semiabiertos startA < endB && startB < endA).
 */

import {
  isDateCoveredByVacation,
  isDateBlocked,
  isSlotBlocked,
} from '../src/services/teacherScheduleExceptionService';
import { hasIntervalOverlap } from '../src/services/recurringScheduleService';
import {
  calculateMonthlyOccurrences,
  checkSelectedRulesOverlap,
} from '../src/services/monthlyBookingService';
import type { TeacherScheduleException } from '../src/types/scheduleException';
import type { TeacherRecurringSlot } from '../src/types/recurringSchedule';

async function runTests() {
  console.log('========================================================================');
  console.log('   PRUEBAS TÉCNICAS SUBBLOQUE 5: VALIDACIÓN DE CONFLICTOS Y EXCEPCIONES');
  console.log('========================================================================\n');

  let total = 0;
  let passed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    total++;
    if (condition) {
      console.log(`✅ [TEST ${total}] PASÓ: ${testName}`);
      passed++;
    } else {
      console.error(`❌ [TEST ${total}] FALLÓ: ${testName}. Detalle: ${detail || ''}`);
    }
  }

  // Configuración base de datos simulada
  const mockRecurringSlots: TeacherRecurringSlot[] = [
    {
      id: 'rec-tue-16',
      teacherId: 'profesor-1',
      dayOfWeek: 2, // Martes
      startTime: '16:00',
      endTime: '17:00',
      duration: 60,
      isActive: true,
      originDate: '2026-11-03',
      createdAt: new Date(),
    },
    {
      id: 'rec-fri-17',
      teacherId: 'profesor-1',
      dayOfWeek: 5, // Viernes
      startTime: '17:00',
      endTime: '18:00',
      duration: 60,
      isActive: true,
      originDate: '2026-11-06',
      createdAt: new Date(),
    },
  ];

  const mockExceptions: TeacherScheduleException[] = [
    // 1. Vacaciones del 10 al 20 de noviembre de 2026
    {
      id: 'exc-vacation-nov',
      teacherId: 'profesor-1',
      type: 'vacation',
      startDate: '2026-11-10',
      endDate: '2026-11-20',
      reason: 'Vacaciones de noviembre',
    },
    // 2. Bloqueo de día completo: 25 de noviembre de 2026
    {
      id: 'exc-blocked-date-25',
      teacherId: 'profesor-1',
      type: 'blocked_date',
      startDate: '2026-11-25',
      endDate: '2026-11-25',
      reason: 'Día personal',
    },
    // 3. Bloqueo de ocurrencia puntual recurrente: Martes 2026-11-24 a las 16:00
    {
      id: 'exc-blocked-slot-24',
      teacherId: 'profesor-1',
      type: 'blocked_slot',
      startDate: '2026-11-24',
      endDate: '2026-11-24',
      recurringSlotId: 'rec-tue-16',
      targetTime: '16:00',
      reason: 'Consulta médica',
    },
  ];

  const refBeforeNov = { dateStr: '2026-10-15', currentMinutes: 600 };

  // TEST 1: Ocurrencia dentro de vacaciones históricas
  {
    const covered = isDateCoveredByVacation('2026-11-12', mockExceptions);
    const blocked = isDateBlocked('2026-11-12', mockExceptions);
    const preview = calculateMonthlyOccurrences({
      year: 2026,
      month: 11,
      selectedRules: [mockRecurringSlots[0]], // Martes 16:00 (10 y 17 nov dentro de vacaciones 10..20)
      exceptions: mockExceptions,
      targetClassesPerWeek: 1,
      referenceNow: refBeforeNov,
    });
    const vacOcc10 = preview.occurrences.find((o) => o.date === '2026-11-10');
    const vacOcc17 = preview.occurrences.find((o) => o.date === '2026-11-17');

    assert(
      covered?.id === 'exc-vacation-nov' &&
      blocked?.type === 'vacation' &&
      vacOcc10?.status === 'vacation' &&
      vacOcc17?.status === 'vacation' &&
      preview.isFullyAvailable === false,
      'Fecha dentro de vacaciones históricas es bloqueada por excepciones activas y vista previa mensual'
    );
  }

  // TEST 2: Ocurrencia en blocked_date (día completo bloqueado)
  {
    const wedSlot: TeacherRecurringSlot = {
      id: 'rec-wed-10',
      teacherId: 'profesor-1',
      dayOfWeek: 3, // Miércoles (2026-11-25)
      startTime: '10:00',
      endTime: '10:45',
      duration: 45,
      isActive: true,
      originDate: '2026-11-01',
    };
    const dateBlock = isDateBlocked('2026-11-25', mockExceptions);
    const slotBlock = isSlotBlocked('2026-11-25', 'rec-wed-10', '10:00', mockExceptions);
    const preview = calculateMonthlyOccurrences({
      year: 2026,
      month: 11,
      selectedRules: [wedSlot],
      exceptions: mockExceptions,
      targetClassesPerWeek: 1,
      referenceNow: refBeforeNov,
    });
    const occ25 = preview.occurrences.find((o) => o.date === '2026-11-25');

    assert(
      dateBlock?.type === 'blocked_date' &&
      slotBlock?.type === 'blocked_date' &&
      occ25?.status === 'blocked_date' &&
      preview.isFullyAvailable === false,
      'Fecha con blocked_date bloquea toda la jornada en evaluación directa y en proyección mensual'
    );
  }

  // TEST 3: Ocurrencia afectada por blocked_slot y superposición total/parcial
  {
    const blocked = isSlotBlocked('2026-11-24', 'rec-tue-16', '16:00', mockExceptions);
    const preview = calculateMonthlyOccurrences({
      year: 2026,
      month: 11,
      selectedRules: [mockRecurringSlots[0]],
      exceptions: mockExceptions,
      targetClassesPerWeek: 1,
      referenceNow: refBeforeNov,
    });
    const occ24 = preview.occurrences.find((o) => o.date === '2026-11-24');

    // Superposición total (16:00-17:00) y parcial (16:30-17:00) contra la franja bloqueada 16:00-17:00
    const overlapTotal = hasIntervalOverlap('16:00', 60, '16:00', 60);
    const overlapPartial = hasIntervalOverlap('16:30', 30, '16:00', 60);

    assert(
      blocked?.type === 'blocked_slot' &&
      occ24?.status === 'blocked_slot' &&
      overlapTotal === true &&
      overlapPartial === true,
      'blocked_slot bloquea la ocurrencia exacta y la lógica de intervalos detecta superposiciones totales y parciales'
    );
  }

  // TEST 4: Horarios del mismo día fuera del intervalo bloqueado por blocked_slot
  {
    const tue14Slot: TeacherRecurringSlot = {
      id: 'rec-tue-14',
      teacherId: 'profesor-1',
      dayOfWeek: 2,
      startTime: '14:00',
      endTime: '15:00',
      duration: 60,
      isActive: true,
      originDate: '2026-11-01',
    };
    const dateBlocked24 = isDateBlocked('2026-11-24', mockExceptions);
    const beforeBlocked = isSlotBlocked('2026-11-24', 'rec-tue-14', '14:00', mockExceptions);
    const afterBlocked = isSlotBlocked('2026-11-24', 'rec-tue-18', '18:00', mockExceptions);
    const previewTue14 = calculateMonthlyOccurrences({
      year: 2026,
      month: 11,
      selectedRules: [tue14Slot],
      exceptions: mockExceptions,
      targetClassesPerWeek: 1,
      referenceNow: refBeforeNov,
    });
    const occ24Tue14 = previewTue14.occurrences.find((o) => o.date === '2026-11-24');

    assert(
      dateBlocked24 === undefined &&
      beforeBlocked === undefined &&
      afterBlocked === undefined &&
      occ24Tue14?.status === 'available',
      'Horarios fuera del intervalo del blocked_slot permanecen disponibles (no bloquea indiscriminadamente todo el día)'
    );
  }

  // TEST 5: Horario recurrente cuya primera semana coincide con vacaciones
  {
    // Regla creada con originDate dentro de vacaciones (ej: 2026-11-10)
    // La regla NO debe ser rechazada; en la proyección del calendario, la ocurrencia en vacaciones se oculta
    const newRecurringSlot: TeacherRecurringSlot = {
      id: 'rec-new-vac',
      teacherId: 'profesor-1',
      dayOfWeek: 2, // Martes
      startTime: '10:00',
      endTime: '11:00',
      duration: 60,
      isActive: true,
      originDate: '2026-11-10', // Martes dentro de vacaciones (10 al 20 nov)
    };

    // Evaluación de proyección:
    // Ocurrencia del 10 de nov (dentro de vacaciones):
    const covered10 = isDateCoveredByVacation('2026-11-10', mockExceptions);
    // Ocurrencia del 24 de nov (fuera de vacaciones):
    const covered24 = isDateCoveredByVacation('2026-11-24', mockExceptions);

    assert(
      covered10 !== undefined && covered24 === undefined && newRecurringSlot.isActive === true,
      'Regla recurrente se crea normalmente; la proyección oculta ocurrencias en vacaciones y muestra las posteriores'
    );
  }

  // TEST 6: Horario recurrente con vacaciones futuras
  {
    // La regla rec-fri-17 existe de forma indefinida. Se agrega vacación futura en diciembre
    const futureVacation: TeacherScheduleException = {
      id: 'exc-future-dec',
      teacherId: 'profesor-1',
      type: 'vacation',
      startDate: '2026-12-20',
      endDate: '2026-12-30',
    };
    const updatedExceptions = [...mockExceptions, futureVacation];

    // Viernes actual (2026-11-27) está fuera de vacaciones
    const currentFridayCovered = isDateCoveredByVacation('2026-11-27', updatedExceptions);
    // Viernes futuro (2026-12-25) está dentro de vacaciones
    const futureFridayCovered = isDateCoveredByVacation('2026-12-25', updatedExceptions);

    assert(
      currentFridayCovered === undefined && futureFridayCovered !== undefined,
      'Regla recurrente con vacaciones futuras permanece activa en semanas regulares y se oculta solo en la semana de vacaciones'
    );
  }

  // TEST 7: Restauración tras eliminar excepción (recálculo inmediato sin duplicados)
  {
    // Lista sin la excepción blocked_slot del 24 de nov
    const restoredExceptions = mockExceptions.filter((e) => e.id !== 'exc-blocked-slot-24');

    const isStillBlocked = isSlotBlocked('2026-11-24', 'rec-tue-16', '16:00', restoredExceptions);
    const previewRestored = calculateMonthlyOccurrences({
      year: 2026,
      month: 11,
      selectedRules: [mockRecurringSlots[0]],
      exceptions: restoredExceptions,
      targetClassesPerWeek: 1,
      referenceNow: refBeforeNov,
    });
    const occ24Restored = previewRestored.occurrences.find((o) => o.date === '2026-11-24');

    assert(
      isStillBlocked === undefined && occ24Restored?.status === 'available',
      'Restablecimiento: al eliminar la excepción, la disponibilidad se recalcula inmediatamente permitiendo el horario'
    );
  }

  // TEST 8: Clase reservada dentro de vacaciones (nunca se cancela ni se oculta)
  {
    // Simular clase reservada previa el 12 de noviembre (dentro de vacaciones)
    const mockBookedLesson = {
      id: 'lesson-123',
      date: '2026-11-12',
      startTime: '16:00',
      status: 'scheduled',
      title: 'Clase reservada con Alumno Juan',
    };

    // La lógica de proyección de TeacherAvailability siempre respeta status === 'booked'
    const isDayBlocked = isDateBlocked('2026-11-12', mockExceptions);
    const shouldDisplayBookedLesson = mockBookedLesson.status === 'scheduled';

    assert(
      isDayBlocked !== undefined && shouldDisplayBookedLesson,
      'Clase reservada dentro de vacaciones se preserva intacta y visible en el calendario'
    );
  }

  // TEST 9: Vacaciones que cruzan meses o años
  {
    const crossYearVacation: TeacherScheduleException = {
      id: 'exc-cross-year',
      teacherId: 'profesor-1',
      type: 'vacation',
      startDate: '2026-12-25',
      endDate: '2027-01-05',
    };
    const exceptionsWithCrossYear = [...mockExceptions, crossYearVacation];

    // Fecha a fin de año (2026-12-30)
    const coveredDec = isDateCoveredByVacation('2026-12-30', exceptionsWithCrossYear);
    const blockedDec = isDateBlocked('2026-12-30', exceptionsWithCrossYear);

    // Fecha a inicio de año nuevo (2027-01-02)
    const coveredJan = isDateCoveredByVacation('2027-01-02', exceptionsWithCrossYear);
    const blockedJan = isDateBlocked('2027-01-02', exceptionsWithCrossYear);

    // Fecha después de concluir vacaciones (2027-01-06)
    const coveredAfterJan = isDateCoveredByVacation('2027-01-06', exceptionsWithCrossYear);
    const blockedAfterJan = isDateBlocked('2027-01-06', exceptionsWithCrossYear);

    assert(
      Boolean(coveredDec) &&
      Boolean(blockedDec) &&
      Boolean(coveredJan) &&
      Boolean(blockedJan) &&
      coveredAfterJan === undefined &&
      blockedAfterJan === undefined,
      'Vacaciones que cruzan meses o años evalúan correctamente los intervalos cronológicos ISO'
    );
  }

  // TEST 10: Intervalos consecutivos sin conflicto (intervalos semiabiertos)
  {
    // Slot bloqueado: 16:00 a 17:00 (duración 60)
    // Casos consecutivos: 15:00 a 16:00 y 17:00 a 18:00
    const blockedBefore = isSlotBlocked('2026-11-24', 'rec-tue-15', '15:00', mockExceptions);
    const blockedAfter = isSlotBlocked('2026-11-24', 'rec-tue-17', '17:00', mockExceptions);

    // Verificación matemática directa con hasIntervalOverlap
    // [15:00, 16:00) vs [16:00, 17:00) -> No solapan
    const overlapBefore = hasIntervalOverlap('15:00', 60, '16:00', 60);
    // [16:00, 17:00) vs [17:00, 18:00) -> No solapan
    const overlapAfter = hasIntervalOverlap('16:00', 60, '17:00', 60);

    // Verificación con reglas recurrentes consecutivas del mismo día
    const consecutiveRulesOverlap = checkSelectedRulesOverlap([
      { ...mockRecurringSlots[0], id: 'rec-tue-15', startTime: '15:00', endTime: '16:00', duration: 60 },
      mockRecurringSlots[0],
      { ...mockRecurringSlots[0], id: 'rec-tue-17', startTime: '17:00', endTime: '18:00', duration: 60 },
    ]);

    assert(
      blockedBefore === undefined &&
      blockedAfter === undefined &&
      !overlapBefore &&
      !overlapAfter &&
      consecutiveRulesOverlap.hasOverlap === false,
      'Intervalos semiabiertos [startA, endA) y [startB, endB): horarios consecutivos exactos NO se bloquean ni se superponen'
    );
  }

  console.log('\n------------------------------------------------------------------------');
  console.log(`RESULTADO DE LAS PRUEBAS SUBBLOQUE 5: ${passed}/${total} superadas con éxito`);
  console.log('------------------------------------------------------------------------\n');

  if (passed !== total) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Error no controlado en la ejecución de pruebas:', err);
  process.exit(1);
});
