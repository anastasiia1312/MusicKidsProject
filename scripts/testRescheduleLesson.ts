/**
 * Suite de pruebas exhaustiva — Etapa 1: Reprogramación mínima de clases (Backend)
 *
 * Alcance y modalidad:
 * - Invoca la implementación REAL de `rescheduleLessonTransaction`
 *   (functions/src/rescheduleLessonService.ts) y `createMonthlyBookingTransaction`
 *   (functions/src/monthlyBookingService.ts).
 * - Utiliza un doble transaccional en memoria de Firebase Admin Firestore
 *   (`TransactionalInMemoryFirestore`) que exige estrictamente lecturas-antes-de-escrituras,
 *   aplica commit atómico con rollback completo ante errores y serializa transacciones concurrentes.
 * - Limitación documentada: este entorno no dispone de Java/Firestore Emulator, por lo que no
 *   evalúa reglas de Firestore ni latencia de red real; esas limitaciones se reportan en el informe.
 */

import assert from 'assert';
import { createRequire } from 'module';

const functionsRequire = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = functionsRequire('firebase-admin') as typeof import('../functions/node_modules/firebase-admin');
const { HttpsError } = functionsRequire('firebase-functions/v2/https') as typeof import('../functions/node_modules/firebase-functions/v2/https');
import {
  rescheduleLessonTransaction,
  buenosAiresDateTimeToUtcMs,
  utcMsToBuenosAiresParts,
  parseCalendarDateStrict,
  parseTimeStrict,
  RESCHEDULE_MIN_NOTICE_MS,
} from '../functions/src/rescheduleLessonService';
import {
  createMonthlyBookingTransaction,
  generateSlotLockKey,
} from '../functions/src/monthlyBookingService';

// ============================================================================
// Doble transaccional fiel de Firebase Admin Firestore
// ============================================================================

function deepCloneFirestoreValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (val instanceof admin.firestore.Timestamp) {
    return admin.firestore.Timestamp.fromMillis(val.toMillis());
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (Array.isArray(val)) {
    return val.map((item) => deepCloneFirestoreValue(item));
  }
  if (typeof val === 'object') {
    // Detectar FieldValue.serverTimestamp() sentinel
    if (
      val.constructor &&
      val.constructor.name &&
      val.constructor.name.includes('ServerTimestamp')
    ) {
      return val;
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = deepCloneFirestoreValue(val[k]);
    }
    return out;
  }
  return val;
}

function resolveServerTimestamps(val: any, fixedNowMs: number): any {
  if (val === null || val === undefined) return val;
  if (val instanceof admin.firestore.Timestamp) {
    return admin.firestore.Timestamp.fromMillis(val.toMillis());
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (Array.isArray(val)) {
    return val.map((item) => resolveServerTimestamps(item, fixedNowMs));
  }
  if (typeof val === 'object') {
    const ctorName = val.constructor?.name || '';
    if (
      ctorName.includes('ServerTimestamp') ||
      val === admin.firestore.FieldValue.serverTimestamp() ||
      (typeof val.isEqual === 'function' &&
        val.isEqual(admin.firestore.FieldValue.serverTimestamp()))
    ) {
      return admin.firestore.Timestamp.fromMillis(fixedNowMs);
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = resolveServerTimestamps(val[k], fixedNowMs);
    }
    return out;
  }
  return val;
}

class MockDocSnapshot {
  constructor(
    public readonly id: string,
    public readonly ref: any,
    private readonly payload: any | undefined
  ) {}

  get exists(): boolean {
    return this.payload !== undefined;
  }

  data(): any {
    return this.payload !== undefined ? deepCloneFirestoreValue(this.payload) : undefined;
  }
}

interface WhereClause {
  field: string;
  op: string;
  value: any;
}

class TransactionalInMemoryFirestore {
  private store = new Map<string, any>();
  private txQueue: Promise<any> = Promise.resolve();
  private autoIdCounter = 1;
  public nowMsForServerTimestamps = Date.now();
  public writeLog: Array<{ op: 'set' | 'update' | 'delete'; path: string }> = [];
  public failOnCommitWritePath: ((path: string) => boolean) | null = null;

  seed(path: string, data: any) {
    this.store.set(path, deepCloneFirestoreValue(data));
  }

  readRaw(path: string): any | undefined {
    const val = this.store.get(path);
    return val !== undefined ? deepCloneFirestoreValue(val) : undefined;
  }

  snapshotStore(): Map<string, any> {
    const snap = new Map<string, any>();
    for (const [k, v] of this.store.entries()) {
      snap.set(k, deepCloneFirestoreValue(v));
    }
    return snap;
  }

  private evaluateQuery(colName: string, clauses: WhereClause[], limitCount?: number) {
    const docs: MockDocSnapshot[] = [];
    for (const [k, v] of this.store.entries()) {
      if (!k.startsWith(`${colName}/`)) continue;
      const remainder = k.slice(colName.length + 1);
      if (remainder.includes('/')) continue;

      let matches = true;
      for (const c of clauses) {
        const fieldVal = v?.[c.field];
        if (c.op === '==') {
          if (fieldVal !== c.value) {
            matches = false;
            break;
          }
        } else if (c.op === '>=') {
          if (!(fieldVal >= c.value)) {
            matches = false;
            break;
          }
        } else if (c.op === '<=') {
          if (!(fieldVal <= c.value)) {
            matches = false;
            break;
          }
        } else {
          throw new Error(`Operador mock no soportado: ${c.op}`);
        }
      }

      if (matches) {
        docs.push(new MockDocSnapshot(remainder, this.doc(k), v));
      }
    }

    const sliced = typeof limitCount === 'number' ? docs.slice(0, limitCount) : docs;
    return {
      empty: sliced.length === 0,
      size: sliced.length,
      docs: sliced,
      forEach: (cb: (d: MockDocSnapshot) => void) => sliced.forEach(cb),
    };
  }

  doc(path: string) {
    const self = this;
    const parts = path.split('/');
    const id = parts[parts.length - 1];
    return {
      __type: 'docRef' as const,
      path,
      id,
      async get() {
        return new MockDocSnapshot(id, this, self.readRaw(path));
      },
    };
  }

  collection(colName: string) {
    const self = this;
    const buildQuery = (clauses: WhereClause[], limitCount?: number) => ({
      __type: 'query' as const,
      colName,
      clauses,
      limitCount,
      where(field: string, op: string, value: any) {
        return buildQuery([...clauses, { field, op, value }], limitCount);
      },
      limit(n: number) {
        return buildQuery(clauses, n);
      },
      async get() {
        return self.evaluateQuery(colName, clauses, limitCount);
      },
    });

    return {
      doc(customId?: string) {
        const id = customId || `auto-${colName}-${self.autoIdCounter++}`;
        return self.doc(`${colName}/${id}`);
      },
      where(field: string, op: string, value: any) {
        return buildQuery([{ field, op, value }]);
      },
      async get() {
        return self.evaluateQuery(colName, []);
      },
    };
  }

  async runTransaction<T>(updateFunction: (tx: any) => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
      let hasStartedWriting = false;
      const stagedOps: Array<{
        op: 'set' | 'update' | 'delete';
        path: string;
        data?: any;
        merge?: boolean;
      }> = [];

      const tx = {
        async get(refOrQuery: any) {
          if (hasStartedWriting) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
          if (refOrQuery.__type === 'query') {
            return self.evaluateQuery(
              refOrQuery.colName,
              refOrQuery.clauses,
              refOrQuery.limitCount
            );
          }
          return new MockDocSnapshot(
            refOrQuery.id,
            refOrQuery,
            self.readRaw(refOrQuery.path)
          );
        },
        set(ref: any, data: any, opts?: { merge?: boolean }) {
          hasStartedWriting = true;
          stagedOps.push({
            op: 'set',
            path: ref.path,
            data: deepCloneFirestoreValue(data),
            merge: Boolean(opts?.merge),
          });
          return tx;
        },
        update(ref: any, data: any) {
          hasStartedWriting = true;
          stagedOps.push({
            op: 'update',
            path: ref.path,
            data: deepCloneFirestoreValue(data),
          });
          return tx;
        },
        delete(ref: any) {
          hasStartedWriting = true;
          stagedOps.push({
            op: 'delete',
            path: ref.path,
          });
          return tx;
        },
      };

      const result = await updateFunction(tx);

      // Commit atómico sobre copia temporal (rollback total si falla cualquier escritura)
      const nextStore = self.snapshotStore();
      const committedLogs: Array<{ op: 'set' | 'update' | 'delete'; path: string }> = [];

      for (const op of stagedOps) {
        if (self.failOnCommitWritePath && self.failOnCommitWritePath(op.path)) {
          throw new Error(`Simulated atomic commit failure on ${op.path}`);
        }
        if (op.op === 'delete') {
          nextStore.delete(op.path);
        } else if (op.op === 'update') {
          const current = nextStore.get(op.path);
          if (!current) {
            throw new Error(`NOT_FOUND: Cannot update non-existent doc ${op.path}`);
          }
          const resolved = resolveServerTimestamps(op.data, self.nowMsForServerTimestamps);
          nextStore.set(op.path, { ...current, ...resolved });
        } else if (op.op === 'set') {
          const resolved = resolveServerTimestamps(op.data, self.nowMsForServerTimestamps);
          const current = nextStore.get(op.path);
          if (op.merge && current) {
            nextStore.set(op.path, { ...current, ...resolved });
          } else {
            nextStore.set(op.path, resolved);
          }
        }
        committedLogs.push({ op: op.op, path: op.path });
      }

      self.store = nextStore;
      self.writeLog.push(...committedLogs);
      return result;
    };

    const self = this;
    const nextRun = this.txQueue.then(execute, execute);
    this.txQueue = nextRun.catch(() => {});
    return nextRun;
  }
}

// ============================================================================
// Helpers de fixtures para escenarios consistentes en julio 2026
// (Calendario julio 2026:
//   Miércoles: 1, 8, 15, 22, 29 (dayOfWeek = 3)
//   Jueves:    2, 9, 16, 23, 30 (dayOfWeek = 4)
//   Viernes:   3, 10, 17, 24, 31 (dayOfWeek = 5)
//   Sábado:    4, 11, 18, 25 (dayOfWeek = 6))
// ============================================================================

const TEACHER_ID = 'teacher-1';
const OTHER_TEACHER_ID = 'teacher-2';
const STUDENT_ID = 'student-1';
const OTHER_STUDENT_ID = 'student-2';
const BOOKING_ID = 'booking-2026-07-1';
const LESSON_1_ID = 'lesson-m-1'; // 2026-07-08 15:00
const LESSON_2_ID = 'lesson-m-2'; // 2026-07-15 15:00
const LESSON_3_ID = 'lesson-m-3'; // 2026-07-22 15:00
const MANUAL_LESSON_ID = 'lesson-manual-1'; // 2026-07-10 18:00

// "Ahora" base de referencia: 2026-07-05 10:00 BA (faltan > 3 días para las clases del 8, 10, 15, 22)
const BASE_NOW_MS = buenosAiresDateTimeToUtcMs('2026-07-05', '10:00');

function createBaseFixture(): TransactionalInMemoryFirestore {
  const db = new TransactionalInMemoryFirestore();
  db.nowMsForServerTimestamps = BASE_NOW_MS;

  // Usuarios
  db.seed(`users/${TEACHER_ID}`, {
    uid: TEACHER_ID,
    name: 'Profe Ana',
    role: 'teacher',
    status: 'active',
    isActive: true,
    monthlyPlans: [
      { id: 'weekly_1', lessonsPerWeek: 1, price: 24000, active: true },
      { id: 'weekly_2', lessonsPerWeek: 2, price: 42000, active: true },
    ],
  });
  db.seed(`users/${OTHER_TEACHER_ID}`, {
    uid: OTHER_TEACHER_ID,
    name: 'Profe Luis',
    role: 'teacher',
    status: 'active',
    isActive: true,
  });
  db.seed(`users/${STUDENT_ID}`, {
    uid: STUDENT_ID,
    name: 'Alumno Mateo',
    email: 'mateo@musickids.com',
    role: 'student',
    status: 'active',
    isActive: true,
  });
  db.seed(`users/${OTHER_STUDENT_ID}`, {
    uid: OTHER_STUDENT_ID,
    name: 'Alumna Sofía',
    email: 'sofia@musickids.com',
    role: 'student',
    status: 'active',
    isActive: true,
  });
  db.seed('users/disabled-student', {
    uid: 'disabled-student',
    role: 'student',
    status: 'disabled',
    isActive: false,
  });
  db.seed('users/admin-user', {
    uid: 'admin-user',
    role: 'admin',
    status: 'active',
    isActive: true,
  });

  // Reglas recurrentes activas de teacher-1
  db.seed('teacherRecurringSlots/slot-wed-1500', {
    id: 'slot-wed-1500',
    teacherId: TEACHER_ID,
    dayOfWeek: 3, // Miércoles
    startTime: '15:00',
    endTime: '15:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-wed-1530', {
    id: 'slot-wed-1530',
    teacherId: TEACHER_ID,
    dayOfWeek: 3, // Miércoles (solapamiento parcial con 15:00 para probar movimiento mismo día)
    startTime: '15:30',
    endTime: '16:15',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-wed-1700', {
    id: 'slot-wed-1700',
    teacherId: TEACHER_ID,
    dayOfWeek: 3, // Miércoles
    startTime: '17:00',
    endTime: '17:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-thu-1600', {
    id: 'slot-thu-1600',
    teacherId: TEACHER_ID,
    dayOfWeek: 4, // Jueves
    startTime: '16:00',
    endTime: '16:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-fri-1800', {
    id: 'slot-fri-1800',
    teacherId: TEACHER_ID,
    dayOfWeek: 5, // Viernes
    startTime: '18:00',
    endTime: '18:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-fri-2230', {
    id: 'slot-fri-2230',
    teacherId: TEACHER_ID,
    dayOfWeek: 5, // Viernes 22:30 BA -> 01:30Z del sábado UTC
    startTime: '22:30',
    endTime: '23:15',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-sat-1000', {
    id: 'slot-sat-1000',
    teacherId: TEACHER_ID,
    dayOfWeek: 6, // Sábado
    startTime: '10:00',
    endTime: '10:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });
  // Reglas inactivas / fuera de vigencia / otro profesor
  db.seed('teacherRecurringSlots/slot-inactive', {
    id: 'slot-inactive',
    teacherId: TEACHER_ID,
    dayOfWeek: 4,
    startTime: '11:00',
    endTime: '11:45',
    duration: 45,
    isActive: false,
    originDate: '2026-01-01',
  });
  db.seed('teacherRecurringSlots/slot-future-origin', {
    id: 'slot-future-origin',
    teacherId: TEACHER_ID,
    dayOfWeek: 4,
    startTime: '12:00',
    endTime: '12:45',
    duration: 45,
    isActive: true,
    originDate: '2026-07-20',
  });
  db.seed('teacherRecurringSlots/slot-expired-end', {
    id: 'slot-expired-end',
    teacherId: TEACHER_ID,
    dayOfWeek: 4,
    startTime: '13:00',
    endTime: '13:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
    endDate: '2026-07-10',
  });
  db.seed('teacherRecurringSlots/slot-other-teacher', {
    id: 'slot-other-teacher',
    teacherId: OTHER_TEACHER_ID,
    dayOfWeek: 4,
    startTime: '16:00',
    endTime: '16:45',
    duration: 45,
    isActive: true,
    originDate: '2026-01-01',
  });

  // Abono mensual confirmado (3 clases en julio 2026)
  const l1Ms = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
  const l2Ms = buenosAiresDateTimeToUtcMs('2026-07-15', '15:00');
  const l3Ms = buenosAiresDateTimeToUtcMs('2026-07-22', '15:00');

  db.seed(`monthlyBookings/${BOOKING_ID}`, {
    id: BOOKING_ID,
    teacherId: TEACHER_ID,
    studentId: STUDENT_ID,
    studentName: 'Alumno Mateo',
    studentEmail: 'mateo@musickids.com',
    month: '2026-07',
    year: 2026,
    monthNumber: 7,
    recurringSlotIds: ['slot-wed-1500'],
    weeklyFrequency: 1,
    lessonIds: [LESSON_1_ID, LESSON_2_ID, LESSON_3_ID],
    totalLessons: 3,
    occurrences: [
      {
        date: '2026-07-08',
        startTime: '15:00',
        endTime: '15:45',
        duration: 45,
        formattedDate: 'Miércoles 8 de julio de 2026',
        recurringSlotId: 'slot-wed-1500',
      },
      {
        date: '2026-07-15',
        startTime: '15:00',
        endTime: '15:45',
        duration: 45,
        formattedDate: 'Miércoles 15 de julio de 2026',
        recurringSlotId: 'slot-wed-1500',
      },
      {
        date: '2026-07-22',
        startTime: '15:00',
        endTime: '15:45',
        duration: 45,
        formattedDate: 'Miércoles 22 de julio de 2026',
        recurringSlotId: 'slot-wed-1500',
      },
    ],
    status: 'confirmed',
    totalPrice: 24000,
    price: 24000,
    currency: 'ARS',
    meetUrl: 'https://meet.google.com/abc-defg-hij',
    meetSpaceName: 'spaces/abc-defg-hij',
  });

  const monthlyLessons = [
    { id: LESSON_1_ID, date: '2026-07-08', ms: l1Ms },
    { id: LESSON_2_ID, date: '2026-07-15', ms: l2Ms },
    { id: LESSON_3_ID, date: '2026-07-22', ms: l3Ms },
  ];

  for (const item of monthlyLessons) {
    db.seed(`lessons/${item.id}`, {
      id: item.id,
      title: 'Clase de música - Abono Julio 2026',
      teacherId: TEACHER_ID,
      studentId: STUDENT_ID,
      studentName: 'Alumno Mateo',
      studentEmail: 'mateo@musickids.com',
      monthlyBookingId: BOOKING_ID,
      date: admin.firestore.Timestamp.fromMillis(item.ms),
      duration: 45,
      status: 'scheduled',
      meetUrl: 'https://meet.google.com/abc-defg-hij',
      meetSpaceName: 'spaces/abc-defg-hij',
      paymentStatus: 'confirmed',
      expiresAt: null,
    });

    // Notar: los intervalos creados por createMonthlyBookingTransaction NO traen lessonId
    db.seed(`teacherDailySchedule/${TEACHER_ID}_${item.date}`, {
      teacherId: TEACHER_ID,
      date: item.date,
      intervals: [
        {
          startTime: '15:00',
          endTime: '15:45',
          startMinutes: 900,
          endMinutes: 945,
          bookingId: BOOKING_ID,
          studentId: STUDENT_ID,
          status: 'confirmed',
          expiresAt: null,
        },
      ],
    });

    const lockKey = generateSlotLockKey(TEACHER_ID, item.date, '15:00');
    db.seed(`teacherSlotLocks/${lockKey}`, {
      id: lockKey,
      teacherId: TEACHER_ID,
      date: item.date,
      startTime: '15:00',
      endTime: '15:45',
      duration: 45,
      bookingType: 'monthly',
      bookingId: BOOKING_ID,
      studentId: STUDENT_ID,
      expiresAt: null,
    });
  }

  // Pizarra vinculada a LESSON_1_ID (debe permanecer intacta)
  db.seed(`lessons/${LESSON_1_ID}/whiteboard/state`, {
    strokes: [{ id: 'stroke-1', points: [0, 0, 10, 10] }],
    templates: ['treble_clef'],
  });

  // Clase manual válida (Viernes 2026-07-10 18:00)
  const manualMs = buenosAiresDateTimeToUtcMs('2026-07-10', '18:00');
  db.seed(`lessons/${MANUAL_LESSON_ID}`, {
    id: MANUAL_LESSON_ID,
    title: 'Clase manual de piano',
    teacherId: TEACHER_ID,
    studentId: STUDENT_ID,
    date: admin.firestore.Timestamp.fromMillis(manualMs),
    duration: 45,
    status: 'scheduled',
    bookingType: 'manual',
    meetUrl: 'https://meet.google.com/man-ualx-yz1',
    meetSpaceName: 'spaces/man-ualx-yz1',
  });
  db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-10`, {
    teacherId: TEACHER_ID,
    date: '2026-07-10',
    intervals: [
      {
        startTime: '18:00',
        endTime: '18:45',
        startMinutes: 1080,
        endMinutes: 1125,
        bookingId: MANUAL_LESSON_ID,
        lessonId: MANUAL_LESSON_ID,
        studentId: STUDENT_ID,
        status: 'scheduled',
        expiresAt: null,
      },
    ],
  });
  const manualLockKey = generateSlotLockKey(TEACHER_ID, '2026-07-10', '18:00');
  db.seed(`teacherSlotLocks/${manualLockKey}`, {
    id: manualLockKey,
    teacherId: TEACHER_ID,
    date: '2026-07-10',
    startTime: '18:00',
    endTime: '18:45',
    duration: 45,
    bookingType: 'manual',
    bookingId: MANUAL_LESSON_ID,
    studentId: STUDENT_ID,
    expiresAt: null,
  });

  return db;
}

async function expectHttpsError(
  fn: () => Promise<any>,
  expectedCode: string,
  description: string
) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert(caught !== null, `Se esperaba HttpsError(${expectedCode}) en: ${description}`);
  assert(
    caught instanceof HttpsError,
    `Error debía ser HttpsError en "${description}", recibido: ${caught?.message || caught}`
  );
  assert.strictEqual(
    caught.code,
    expectedCode,
    `Código de error esperado "${expectedCode}", recibido "${caught.code}" (${caught.message}) en: ${description}`
  );
}

let passedTests = 0;
async function runTest(name: string, fn: () => Promise<void>) {
  await fn();
  passedTests++;
  console.log(`✅ [${String(passedTests).padStart(2, '0')}] ${name}`);
}

// ============================================================================
// Ejecución de la suite completa
// ============================================================================

async function main() {
  console.log('========================================================================');
  console.log('   SUITE DE PRUEBAS: REPROGRAMACIÓN ATÓMICA DE CLASES (ETAPA 1 BACKEND)');
  console.log('========================================================================\n');

  // 1. Reprogramación válida de una clase mensual realizada por el alumno + conservación íntegra
  await runTest(
    '1. Reprogramación válida de clase mensual por alumno + conservación íntegra de pago, Meet y pizarra',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const beforeSlots = db.readRaw('teacherRecurringSlots/slot-wed-1500');
      const beforeTargetSlot = db.readRaw('teacherRecurringSlots/slot-thu-1600');

      const res = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-16',
          newStartTime: '16:00',
          targetRecurringSlotId: 'slot-thu-1600',
          expectedOldDateMs: oldMs,
        },
        { nowMsFn: () => BASE_NOW_MS }
      );

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.lessonId, LESSON_1_ID);
      assert.strictEqual(res.monthlyBookingId, BOOKING_ID);
      assert.strictEqual(res.bookingType, 'monthly');
      assert.strictEqual(res.oldDate, '2026-07-08');
      assert.strictEqual(res.oldStartTime, '15:00');
      assert.strictEqual(res.newDate, '2026-07-16');
      assert.strictEqual(res.newStartTime, '16:00');
      assert.strictEqual(res.newEndTime, '16:45');
      assert.strictEqual(res.duration, 45);
      assert.strictEqual(res.rescheduledByRole, 'student');
      assert.strictEqual(res.rescheduleCount, 1);

      // Verificar lesson
      const updatedLesson = db.readRaw(`lessons/${LESSON_1_ID}`);
      assert.strictEqual(updatedLesson.id, LESSON_1_ID);
      assert.strictEqual(updatedLesson.monthlyBookingId, BOOKING_ID);
      assert.strictEqual(updatedLesson.teacherId, TEACHER_ID);
      assert.strictEqual(updatedLesson.studentId, STUDENT_ID);
      assert.strictEqual(updatedLesson.duration, 45);
      assert.strictEqual(updatedLesson.status, 'scheduled');
      assert.strictEqual(updatedLesson.paymentStatus, 'confirmed');
      assert.strictEqual(updatedLesson.meetUrl, 'https://meet.google.com/abc-defg-hij');
      assert.strictEqual(updatedLesson.meetSpaceName, 'spaces/abc-defg-hij');
      assert.strictEqual(updatedLesson.date.toMillis(), buenosAiresDateTimeToUtcMs('2026-07-16', '16:00'));
      assert.strictEqual(updatedLesson.previousDate.toMillis(), oldMs);
      assert.strictEqual(updatedLesson.rescheduledBy, STUDENT_ID);
      assert.strictEqual(updatedLesson.rescheduledByRole, 'student');
      assert.strictEqual(updatedLesson.rescheduleCount, 1);
      assert(updatedLesson.rescheduledAt && updatedLesson.updatedAt);

      // Verificar monthlyBookings (ocurrencia actualizada y ordenada; resto intacto)
      const booking = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
      assert.strictEqual(booking.totalPrice, 24000);
      assert.strictEqual(booking.price, 24000);
      assert.strictEqual(booking.currency, 'ARS');
      assert.strictEqual(booking.totalLessons, 3);
      assert.strictEqual(booking.status, 'confirmed');
      assert.strictEqual(booking.meetUrl, 'https://meet.google.com/abc-defg-hij');
      assert.strictEqual(booking.meetSpaceName, 'spaces/abc-defg-hij');
      assert.deepStrictEqual(booking.lessonIds, [LESSON_1_ID, LESSON_2_ID, LESSON_3_ID]);
      assert.deepStrictEqual(booking.recurringSlotIds, ['slot-wed-1500']);
      assert.deepStrictEqual(
        booking.occurrences.map((o: any) => `${o.date}_${o.startTime}_${o.recurringSlotId}`),
        [
          '2026-07-15_15:00_slot-wed-1500',
          '2026-07-16_16:00_slot-thu-1600',
          '2026-07-22_15:00_slot-wed-1500',
        ]
      );

      // Verificar teacherDailySchedule viejo liberado y nuevo ocupado
      const oldSched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
      assert.strictEqual(oldSched.intervals.length, 0);
      const newSched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`);
      assert.strictEqual(newSched.intervals.length, 1);
      assert.strictEqual(newSched.intervals[0].startTime, '16:00');
      assert.strictEqual(newSched.intervals[0].endTime, '16:45');
      assert.strictEqual(newSched.intervals[0].lessonId, LESSON_1_ID);
      assert.strictEqual(newSched.intervals[0].bookingId, BOOKING_ID);
      assert.strictEqual(newSched.intervals[0].status, 'confirmed');

      // Verificar teacherSlotLocks
      const oldLock = db.readRaw(
        `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-08', '15:00')}`
      );
      assert.strictEqual(oldLock, undefined);
      const newLock = db.readRaw(
        `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-16', '16:00')}`
      );
      assert(newLock);
      assert.strictEqual(newLock.bookingType, 'monthly');
      assert.strictEqual(newLock.bookingId, BOOKING_ID);
      assert.strictEqual(newLock.duration, 45);
      assert.strictEqual(newLock.expiresAt, null);

      // Verificar que otras clases, pizarra y reglas recurrentes no cambiaron
      assert.strictEqual(
        db.readRaw(`lessons/${LESSON_2_ID}`).date.toMillis(),
        buenosAiresDateTimeToUtcMs('2026-07-15', '15:00')
      );
      assert.deepStrictEqual(db.readRaw(`lessons/${LESSON_1_ID}/whiteboard/state`), {
        strokes: [{ id: 'stroke-1', points: [0, 0, 10, 10] }],
        templates: ['treble_clef'],
      });
      assert.deepStrictEqual(db.readRaw('teacherRecurringSlots/slot-wed-1500'), beforeSlots);
      assert.deepStrictEqual(db.readRaw('teacherRecurringSlots/slot-thu-1600'), beforeTargetSlot);
      assert(
        !db.writeLog.some(
          (w) =>
            w.path.startsWith('teacherRecurringSlots/') ||
            w.path.startsWith('teacherScheduleExceptions/')
        ),
        'No debe escribirse nunca en teacherRecurringSlots ni teacherScheduleExceptions'
      );
    }
  );

  // 2. Reprogramación válida de clase manual realizada por el profesor
  await runTest(
    '2. Reprogramación válida de clase manual realizada por el profesor',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-10', '18:00');

      const res = await rescheduleLessonTransaction(
        db as any,
        TEACHER_ID,
        {
          lessonId: MANUAL_LESSON_ID,
          newDate: '2026-07-18',
          newStartTime: '10:00',
          targetRecurringSlotId: 'slot-sat-1000',
          expectedOldDateMs: oldMs,
        },
        { nowMsFn: () => BASE_NOW_MS }
      );

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.monthlyBookingId, null);
      assert.strictEqual(res.bookingType, 'manual');
      assert.strictEqual(res.rescheduledByRole, 'teacher');
      assert.strictEqual(res.rescheduleCount, 1);

      const updatedLesson = db.readRaw(`lessons/${MANUAL_LESSON_ID}`);
      assert.strictEqual(updatedLesson.bookingType, 'manual');
      assert.strictEqual(updatedLesson.status, 'scheduled');
      assert.strictEqual(updatedLesson.duration, 45);
      assert.strictEqual(updatedLesson.meetUrl, 'https://meet.google.com/man-ualx-yz1');
      assert.strictEqual(
        updatedLesson.date.toMillis(),
        buenosAiresDateTimeToUtcMs('2026-07-18', '10:00')
      );

      const newSched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-18`);
      assert.strictEqual(newSched.intervals.length, 1);
      assert.strictEqual(newSched.intervals[0].status, 'scheduled');
      assert.strictEqual(newSched.intervals[0].bookingId, MANUAL_LESSON_ID);
      assert.strictEqual(newSched.intervals[0].lessonId, MANUAL_LESSON_ID);

      const newLock = db.readRaw(
        `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-18', '10:00')}`
      );
      assert.strictEqual(newLock.bookingType, 'manual');
      assert.strictEqual(newLock.bookingId, MANUAL_LESSON_ID);
      assert.strictEqual(newLock.duration, 45);
    }
  );

  // 3. Reprogramación válida de clase mensual por el profesor y de clase manual por el alumno
  await runTest(
    '3. Reprogramación de clase mensual por profesor y de clase manual por alumno',
    async () => {
      const db = createBaseFixture();
      const resTeacher = await rescheduleLessonTransaction(
        db as any,
        TEACHER_ID,
        {
          lessonId: LESSON_2_ID,
          newDate: '2026-07-16',
          newStartTime: '16:00',
          targetRecurringSlotId: 'slot-thu-1600',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-15', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(resTeacher.rescheduledByRole, 'teacher');

      const resStudent = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: MANUAL_LESSON_ID,
          newDate: '2026-07-18',
          newStartTime: '10:00',
          targetRecurringSlotId: 'slot-sat-1000',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-10', '18:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(resStudent.rescheduledByRole, 'student');
    }
  );

  // 4. Rechazo de solicitudes sin autenticación
  await runTest('4. Rechazo de solicitud sin autenticación (unauthenticated)', async () => {
    const db = createBaseFixture();
    await expectHttpsError(
      () =>
        rescheduleLessonTransaction(
          db as any,
          '',
          {
            lessonId: LESSON_1_ID,
            newDate: '2026-07-16',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
          },
          { nowMsFn: () => BASE_NOW_MS }
        ),
      'unauthenticated',
      'sin autenticación'
    );
    assert.strictEqual(db.writeLog.length, 0);
  });

  // 5. Rechazo de usuarios no autorizados, inactivos o rol incorrecto
  await runTest(
    '5. Rechazo de usuarios no autorizados (otro profesor, otro alumno, admin) o inactivos',
    async () => {
      const db = createBaseFixture();
      const payload = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
      };

      await expectHttpsError(
        () => rescheduleLessonTransaction(db as any, OTHER_TEACHER_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
        'permission-denied',
        'otro profesor'
      );
      await expectHttpsError(
        () => rescheduleLessonTransaction(db as any, OTHER_STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
        'permission-denied',
        'otro alumno'
      );
      await expectHttpsError(
        () => rescheduleLessonTransaction(db as any, 'admin-user', payload, { nowMsFn: () => BASE_NOW_MS }),
        'permission-denied',
        'usuario con rol admin'
      );

      // Deshabilitar al alumno titular
      db.seed(`users/${STUDENT_ID}`, {
        uid: STUDENT_ID,
        role: 'student',
        status: 'disabled',
        isActive: false,
      });
      await expectHttpsError(
        () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
        'permission-denied',
        'alumno deshabilitado'
      );

      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 6. Límites exactos de 24 horas: 24h - 1ms (rechazo), 24h exactas (éxito), 24h + 1ms (éxito)
  await runTest(
    '6. Límites exactos de 24 horas (24h - 1ms rechazado; 24h exactas y 24h + 1ms permitidos)',
    async () => {
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const newMs = buenosAiresDateTimeToUtcMs('2026-07-16', '16:00');
      const basePayload = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: oldMs,
      };

      // 6a. Original a 24h - 1ms -> RECHAZADO
      {
        const db = createBaseFixture();
        await expectHttpsError(
          () =>
            rescheduleLessonTransaction(db as any, STUDENT_ID, basePayload, {
              nowMsFn: () => oldMs - (RESCHEDULE_MIN_NOTICE_MS - 1),
            }),
          'failed-precondition',
          'original 24h - 1ms'
        );
        assert.strictEqual(db.writeLog.length, 0);
      }

      // 6b. Original exactamente a 24h -> PERMITIDO
      {
        const db = createBaseFixture();
        const res = await rescheduleLessonTransaction(db as any, STUDENT_ID, basePayload, {
          nowMsFn: () => oldMs - RESCHEDULE_MIN_NOTICE_MS,
        });
        assert.strictEqual(res.success, true);
      }

      // 6c. Original a 24h + 1ms -> PERMITIDO
      {
        const db = createBaseFixture();
        const res = await rescheduleLessonTransaction(db as any, STUDENT_ID, basePayload, {
          nowMsFn: () => oldMs - (RESCHEDULE_MIN_NOTICE_MS + 1),
        });
        assert.strictEqual(res.success, true);
      }

      // 6d. Nuevo horario a 24h - 1ms (moviendo clase del 22 al 9 de julio) -> RECHAZADO
      {
        const db = createBaseFixture();
        const targetThuMs = buenosAiresDateTimeToUtcMs('2026-07-09', '16:00');
        await expectHttpsError(
          () =>
            rescheduleLessonTransaction(
              db as any,
              STUDENT_ID,
              {
                lessonId: LESSON_3_ID,
                newDate: '2026-07-09',
                newStartTime: '16:00',
                targetRecurringSlotId: 'slot-thu-1600',
                expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-22', '15:00'),
              },
              { nowMsFn: () => targetThuMs - (RESCHEDULE_MIN_NOTICE_MS - 1) }
            ),
          'failed-precondition',
          'nuevo horario 24h - 1ms'
        );
      }

      // 6e. Nuevo horario exactamente a 24h -> PERMITIDO
      {
        const db = createBaseFixture();
        const targetThuMs = buenosAiresDateTimeToUtcMs('2026-07-09', '16:00');
        const res = await rescheduleLessonTransaction(
          db as any,
          STUDENT_ID,
          {
            lessonId: LESSON_3_ID,
            newDate: '2026-07-09',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-22', '15:00'),
          },
          { nowMsFn: () => targetThuMs - RESCHEDULE_MIN_NOTICE_MS }
        );
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.newDateMs, targetThuMs);
      }

      // 6f. Nuevo horario a 24h + 1ms -> PERMITIDO
      {
        const db = createBaseFixture();
        const res = await rescheduleLessonTransaction(db as any, STUDENT_ID, basePayload, {
          nowMsFn: () => Math.min(oldMs, newMs) - (RESCHEDULE_MIN_NOTICE_MS + 1),
        });
        assert.strictEqual(res.success, true);
      }
    }
  );

  // 7. Fechas/horarios inválidos y mismo horario original
  await runTest(
    '7. Rechazo de fecha calendario inválida, horario inválido y destino idéntico al actual',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');

      assert.strictEqual(parseCalendarDateStrict('2026-02-30'), null);
      assert.strictEqual(parseCalendarDateStrict('2026-04-31'), null);
      assert.strictEqual(parseTimeStrict('23:30', 45), null); // excede 24:00
      assert.strictEqual(parseTimeStrict('25:00', 45), null);

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-02-30',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'invalid-argument',
        'fecha inexistente 2026-02-30'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '23:30',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'invalid-argument',
        'hora 23:30 que desborda medianoche con 45m'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-08',
              newStartTime: '15:00',
              targetRecurringSlotId: 'slot-wed-1500',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'invalid-argument',
        'mismo día y horario original'
      );
      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 8. Rechazo de cambio de mes (abono mensual y clase manual)
  await runTest(
    '8. Rechazo de cambio de mes tanto para clase mensual como para clase manual',
    async () => {
      const db = createBaseFixture();

      // Jueves 2026-08-06 (mes distinto a 2026-07)
      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-08-06',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'clase mensual a otro mes'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            TEACHER_ID,
            {
              lessonId: MANUAL_LESSON_ID,
              newDate: '2026-08-06',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-10', '18:00'),
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'clase manual a otro mes'
      );

      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 9. Horario bloqueado por excepciones (blocked_date, blocked_slot, vacation)
  await runTest(
    '9. Rechazo de horario bloqueado por blocked_date, blocked_slot y vacation',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');

      db.seed('teacherScheduleExceptions/ex-blocked-date', {
        teacherId: TEACHER_ID,
        type: 'blocked_date',
        startDate: '2026-07-16',
        endDate: '2026-07-16',
      });
      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'blocked_date'
      );

      db.seed('teacherScheduleExceptions/ex-blocked-slot', {
        teacherId: TEACHER_ID,
        type: 'blocked_slot',
        startDate: '2026-07-23',
        endDate: '2026-07-23',
        recurringSlotId: 'slot-thu-1600',
        targetTime: '16:00',
      });
      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-23',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'blocked_slot'
      );

      db.seed('teacherScheduleExceptions/ex-vacation', {
        teacherId: TEACHER_ID,
        type: 'vacation',
        startDate: '2026-07-28',
        endDate: '2026-07-31',
      });
      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-30',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'vacation'
      );

      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 10. Regla recurrente inactiva, fuera de vigencia (originDate/endDate) o de otro profesor
  await runTest(
    '10. Rechazo de regla recurrente inactiva, anterior a originDate, posterior a endDate o de otro profesor',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '11:00',
              targetRecurringSlotId: 'slot-inactive',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'regla inactiva'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '12:00',
              targetRecurringSlotId: 'slot-future-origin',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'anterior a originDate'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '13:00',
              targetRecurringSlotId: 'slot-expired-end',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'posterior a endDate'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-other-teacher',
              expectedOldDateMs: oldMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'regla de otro profesor'
      );

      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 11. Conflictos con otras clases del profesor (dailySchedule, lock activo, lesson de respaldo)
  await runTest(
    '11. Rechazo por conflictos con otras clases del profesor (dailySchedule, lock activo y lessons)',
    async () => {
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const payload = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: oldMs,
      };

      // 11a. Conflicto en teacherDailySchedule
      {
        const db = createBaseFixture();
        db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`, {
          teacherId: TEACHER_ID,
          date: '2026-07-16',
          intervals: [
            {
              startTime: '15:30',
              endTime: '16:15',
              startMinutes: 930,
              endMinutes: 975,
              bookingId: 'other-booking',
              studentId: OTHER_STUDENT_ID,
              status: 'confirmed',
              expiresAt: null,
            },
          ],
        });
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'already-exists',
          'conflicto en teacherDailySchedule'
        );
      }

      // 11b. Conflicto en teacherSlotLocks activo
      {
        const db = createBaseFixture();
        const lockKey = generateSlotLockKey(TEACHER_ID, '2026-07-16', '16:00');
        db.seed(`teacherSlotLocks/${lockKey}`, {
          id: lockKey,
          teacherId: TEACHER_ID,
          date: '2026-07-16',
          startTime: '16:00',
          endTime: '16:45',
          bookingId: 'other-booking',
          studentId: OTHER_STUDENT_ID,
          expiresAt: admin.firestore.Timestamp.fromMillis(BASE_NOW_MS + 3600_000),
        });
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'already-exists',
          'conflicto en teacherSlotLocks activo'
        );
      }

      // 11c. Conflicto en lessons del profesor (sin dailySchedule)
      {
        const db = createBaseFixture();
        db.seed('lessons/other-teacher-lesson', {
          id: 'other-teacher-lesson',
          teacherId: TEACHER_ID,
          studentId: OTHER_STUDENT_ID,
          date: admin.firestore.Timestamp.fromMillis(
            buenosAiresDateTimeToUtcMs('2026-07-16', '16:15')
          ),
          duration: 45,
          status: 'scheduled',
          paymentStatus: 'confirmed',
        });
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'already-exists',
          'conflicto en lessons del profesor'
        );
      }
    }
  );

  // 12. Conflictos con otras clases del alumno (incluso con OTRO profesor)
  await runTest(
    '12. Rechazo por conflicto con otra clase del alumno con OTRO profesor',
    async () => {
      const db = createBaseFixture();
      db.seed('lessons/student-other-teacher-lesson', {
        id: 'student-other-teacher-lesson',
        teacherId: OTHER_TEACHER_ID,
        studentId: STUDENT_ID,
        date: admin.firestore.Timestamp.fromMillis(
          buenosAiresDateTimeToUtcMs('2026-07-16', '16:00')
        ),
        duration: 45,
        status: 'scheduled',
        paymentStatus: 'confirmed',
      });

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            TEACHER_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'already-exists',
        'conflicto del alumno con otro profesor'
      );
      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 13. Horario con reserva temporal EXPIRADA -> permitido
  await runTest(
    '13. Horario con reserva temporal expirada (> 24h) se permite ocupar',
    async () => {
      const db = createBaseFixture();
      const expiredMs = BASE_NOW_MS - 60_000;

      db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`, {
        teacherId: TEACHER_ID,
        date: '2026-07-16',
        intervals: [
          {
            startTime: '16:00',
            endTime: '16:45',
            startMinutes: 960,
            endMinutes: 1005,
            bookingId: 'expired-booking-99',
            studentId: OTHER_STUDENT_ID,
            status: 'pending_payment_confirmation',
            expiresAt: new Date(expiredMs).toISOString(),
          },
        ],
      });
      const lockKey = generateSlotLockKey(TEACHER_ID, '2026-07-16', '16:00');
      db.seed(`teacherSlotLocks/${lockKey}`, {
        id: lockKey,
        teacherId: TEACHER_ID,
        date: '2026-07-16',
        startTime: '16:00',
        endTime: '16:45',
        bookingId: 'expired-booking-99',
        studentId: OTHER_STUDENT_ID,
        expiresAt: admin.firestore.Timestamp.fromMillis(expiredMs),
      });
      db.seed('lessons/expired-pending-lesson', {
        id: 'expired-pending-lesson',
        teacherId: TEACHER_ID,
        studentId: OTHER_STUDENT_ID,
        date: admin.firestore.Timestamp.fromMillis(
          buenosAiresDateTimeToUtcMs('2026-07-16', '16:00')
        ),
        duration: 45,
        status: 'scheduled',
        paymentStatus: 'pending_confirmation',
        expiresAt: admin.firestore.Timestamp.fromMillis(expiredMs),
      });

      const res = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-16',
          newStartTime: '16:00',
          targetRecurringSlotId: 'slot-thu-1600',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(res.success, true);

      const newSched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`);
      assert.strictEqual(newSched.intervals.length, 1);
      assert.strictEqual(newSched.intervals[0].bookingId, BOOKING_ID);
    }
  );

  // 14. Movimiento dentro del mismo día (incluyendo solapamiento parcial 15:00 -> 15:30 y preservación de terceros)
  await runTest(
    '14. Movimiento dentro del mismo día (15:00 -> 15:30) con una sola escritura coherente y sin alterar otros intervalos',
    async () => {
      const db = createBaseFixture();
      // Agregar otro intervalo confirmado de otro alumno el mismo día (17:00)
      const daySched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
      daySched.intervals.push({
        startTime: '17:00',
        endTime: '17:45',
        startMinutes: 1020,
        endMinutes: 1065,
        bookingId: 'other-booking-same-day',
        studentId: OTHER_STUDENT_ID,
        status: 'confirmed',
        expiresAt: null,
      });
      db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`, daySched);

      const res = await rescheduleLessonTransaction(
        db as any,
        TEACHER_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-08',
          newStartTime: '15:30',
          targetRecurringSlotId: 'slot-wed-1530',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.newDate, '2026-07-08');
      assert.strictEqual(res.newStartTime, '15:30');
      assert.strictEqual(res.newEndTime, '16:15');

      // Verificar exactamente 1 escritura en teacherDailySchedule
      const dailyWrites = db.writeLog.filter((w) =>
        w.path.startsWith('teacherDailySchedule/')
      );
      assert.strictEqual(dailyWrites.length, 1);

      const updatedSched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
      assert.strictEqual(updatedSched.intervals.length, 2);
      assert.strictEqual(updatedSched.intervals[0].startTime, '15:30');
      assert.strictEqual(updatedSched.intervals[0].lessonId, LESSON_1_ID);
      assert.strictEqual(updatedSched.intervals[1].startTime, '17:00');
      assert.strictEqual(updatedSched.intervals[1].bookingId, 'other-booking-same-day');
    }
  );

  // 15. Movimiento entre días distintos preservando intervalos y locks de terceros en ambos días
  await runTest(
    '15. Movimiento entre días distintos preserva intervalos y locks de terceros en ambos días',
    async () => {
      const db = createBaseFixture();
      // Otro alumno en día origen (17:00) y en día destino (10:00)
      const oldDay = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
      oldDay.intervals.push({
        startTime: '17:00',
        endTime: '17:45',
        startMinutes: 1020,
        endMinutes: 1065,
        bookingId: 'third-party-old-day',
        studentId: OTHER_STUDENT_ID,
        status: 'confirmed',
        expiresAt: null,
      });
      db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`, oldDay);

      db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`, {
        teacherId: TEACHER_ID,
        date: '2026-07-16',
        intervals: [
          {
            startTime: '10:00',
            endTime: '10:45',
            startMinutes: 600,
            endMinutes: 645,
            bookingId: 'third-party-new-day',
            studentId: OTHER_STUDENT_ID,
            status: 'confirmed',
            expiresAt: null,
          },
        ],
      });

      await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-16',
          newStartTime: '16:00',
          targetRecurringSlotId: 'slot-thu-1600',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );

      const afterOld = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
      assert.strictEqual(afterOld.intervals.length, 1);
      assert.strictEqual(afterOld.intervals[0].bookingId, 'third-party-old-day');

      const afterNew = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`);
      assert.strictEqual(afterNew.intervals.length, 2);
      assert.strictEqual(afterNew.intervals[0].bookingId, 'third-party-new-day');
      assert.strictEqual(afterNew.intervals[1].lessonId, LESSON_1_ID);
    }
  );

  // 16 & 17. Dos reprogramaciones sucesivas + identificación de occurrences cuando el orden difiere de lessonIds
  await runTest(
    '16. Dos reprogramaciones sucesivas + identificación exacta de occurrences desordenadas respecto a lessonIds',
    async () => {
      const db = createBaseFixture();
      // 1ra reprogramación: mover LESSON_1_ID (índice 0 en lessonIds, 08/07 15:00) -> 23/07 16:00
      // Esto deja occurrences ordenadas como: [15/07, 22/07, 23/07] mientras lessonIds sigue [L1, L2, L3]!
      const ms1 = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const r1 = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-23',
          newStartTime: '16:00',
          targetRecurringSlotId: 'slot-thu-1600',
          expectedOldDateMs: ms1,
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(r1.rescheduleCount, 1);

      const bookingAfter1 = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
      assert.deepStrictEqual(bookingAfter1.lessonIds, [LESSON_1_ID, LESSON_2_ID, LESSON_3_ID]);
      assert.deepStrictEqual(
        bookingAfter1.occurrences.map((o: any) => o.date),
        ['2026-07-15', '2026-07-22', '2026-07-23']
      );

      // 2da reprogramación de LESSON_1_ID (ahora en índice 2 de occurrences, índice 0 de lessonIds):
      // mover 23/07 16:00 -> 18/07 10:00
      const ms2 = r1.newDateMs;
      const r2 = await rescheduleLessonTransaction(
        db as any,
        TEACHER_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-18',
          newStartTime: '10:00',
          targetRecurringSlotId: 'slot-sat-1000',
          expectedOldDateMs: ms2,
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(r2.rescheduleCount, 2);
      assert.strictEqual(r2.oldDate, '2026-07-23');
      assert.strictEqual(r2.newDate, '2026-07-18');

      const lessonAfter2 = db.readRaw(`lessons/${LESSON_1_ID}`);
      assert.strictEqual(lessonAfter2.rescheduleCount, 2);
      assert.strictEqual(lessonAfter2.previousDate.toMillis(), ms2);
      assert.strictEqual(lessonAfter2.date.toMillis(), buenosAiresDateTimeToUtcMs('2026-07-18', '10:00'));

      const bookingAfter2 = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
      // Verificar que las ocurrencias de L2 (15/07) y L3 (22/07) NO fueron tocadas y L1 ahora está en 18/07
      assert.deepStrictEqual(
        bookingAfter2.occurrences.map((o: any) => `${o.date}_${o.startTime}`),
        ['2026-07-15_15:00', '2026-07-18_10:00', '2026-07-22_15:00']
      );
      // Y también podemos reprogramar LESSON_2_ID (15/07 -> 29/07 17:00) sin confusión de índices
      const r3 = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_2_ID,
          newDate: '2026-07-29',
          newStartTime: '17:00',
          targetRecurringSlotId: 'slot-wed-1700',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-15', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(r3.success, true);
      const bookingAfter3 = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
      assert.deepStrictEqual(
        bookingAfter3.occurrences.map((o: any) => `${o.date}_${o.startTime}`),
        ['2026-07-18_10:00', '2026-07-22_15:00', '2026-07-29_17:00']
      );
    }
  );

  // 18. Ocurrencia original ausente o ambigua en monthlyBookings (y en teacherDailySchedule)
  await runTest(
    '17. Aborta sin escrituras si la ocurrencia en monthlyBookings o el intervalo en dailySchedule falta o es ambiguo',
    async () => {
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const payload = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: oldMs,
      };

      // 17a. Ocurrencia ausente
      {
        const db = createBaseFixture();
        const b = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
        b.occurrences = b.occurrences.filter((o: any) => o.date !== '2026-07-08');
        db.seed(`monthlyBookings/${BOOKING_ID}`, b);

        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'failed-precondition',
          'ocurrencia ausente'
        );
        assert.strictEqual(db.writeLog.length, 0);
      }

      // 17b. Ocurrencia ambigua (duplicada en occurrences)
      {
        const db = createBaseFixture();
        const b = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
        b.occurrences.push({ ...b.occurrences[0] });
        db.seed(`monthlyBookings/${BOOKING_ID}`, b);

        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'failed-precondition',
          'ocurrencia ambigua'
        );
        assert.strictEqual(db.writeLog.length, 0);
      }

      // 17c. Intervalo ausente en teacherDailySchedule
      {
        const db = createBaseFixture();
        db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`, {
          teacherId: TEACHER_ID,
          date: '2026-07-08',
          intervals: [],
        });
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'failed-precondition',
          'intervalo original ausente'
        );
        assert.strictEqual(db.writeLog.length, 0);
      }

      // 17d. Intervalo ambiguo (duplicado) en teacherDailySchedule
      {
        const db = createBaseFixture();
        const sched = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`);
        sched.intervals.push({ ...sched.intervals[0] });
        db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`, sched);
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'failed-precondition',
          'intervalo original ambiguo'
        );
        assert.strictEqual(db.writeLog.length, 0);
      }
    }
  );

  // 19. expectedOldDateMs desactualizado o ausente
  await runTest(
    '18. Rechazo por expectedOldDateMs desactualizado o ausente sin escrituras',
    async () => {
      const db = createBaseFixture();
      const wrongMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00') + 60_000;

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: wrongMs,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'failed-precondition',
        'expectedOldDateMs desactualizado'
      );

      await expectHttpsError(
        () =>
          rescheduleLessonTransaction(
            db as any,
            STUDENT_ID,
            {
              lessonId: LESSON_1_ID,
              newDate: '2026-07-16',
              newStartTime: '16:00',
              targetRecurringSlotId: 'slot-thu-1600',
              expectedOldDateMs: NaN,
            },
            { nowMsFn: () => BASE_NOW_MS }
          ),
        'invalid-argument',
        'expectedOldDateMs inválido'
      );

      assert.strictEqual(db.writeLog.length, 0);
    }
  );

  // 20. Doble solicitud simultánea sobre la misma clase con expectedOldDateMs idéntico
  await runTest(
    '19. Doble solicitud simultánea sobre la misma clase con expectedOldDateMs idéntico: solo 1 triunfa',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');

      const [resA, resB] = await Promise.allSettled([
        rescheduleLessonTransaction(
          db as any,
          STUDENT_ID,
          {
            lessonId: LESSON_1_ID,
            newDate: '2026-07-16',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: oldMs,
          },
          { nowMsFn: () => BASE_NOW_MS }
        ),
        rescheduleLessonTransaction(
          db as any,
          TEACHER_ID,
          {
            lessonId: LESSON_1_ID,
            newDate: '2026-07-18',
            newStartTime: '10:00',
            targetRecurringSlotId: 'slot-sat-1000',
            expectedOldDateMs: oldMs,
          },
          { nowMsFn: () => BASE_NOW_MS }
        ),
      ]);

      const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled');
      const rejected = [resA, resB].filter((r) => r.status === 'rejected');
      assert.strictEqual(fulfilled.length, 1);
      assert.strictEqual(rejected.length, 1);
      assert.strictEqual((rejected[0] as PromiseRejectedResult).reason.code, 'failed-precondition');

      const lesson = db.readRaw(`lessons/${LESSON_1_ID}`);
      assert.strictEqual(lesson.rescheduleCount, 1);
      assert.strictEqual(
        lesson.date.toMillis(),
        buenosAiresDateTimeToUtcMs('2026-07-16', '16:00')
      );
      // Confirmar que el segundo destino (18/07 10:00) nunca fue escrito
      assert.strictEqual(
        db.readRaw(`teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-18', '10:00')}`),
        undefined
      );
    }
  );

  // 21. Dos usuarios distintos compitiendo simultáneamente por el mismo horario libre
  await runTest(
    '20. Dos usuarios compitiendo simultáneamente por el mismo horario destino: solo 1 lo ocupa',
    async () => {
      const db = createBaseFixture();
      // Clase manual de OTHER_STUDENT_ID con TEACHER_ID el 2026-07-11 10:00
      const otherLessonMs = buenosAiresDateTimeToUtcMs('2026-07-11', '10:00');
      db.seed('lessons/lesson-other-student', {
        id: 'lesson-other-student',
        title: 'Clase Sofía',
        teacherId: TEACHER_ID,
        studentId: OTHER_STUDENT_ID,
        date: admin.firestore.Timestamp.fromMillis(otherLessonMs),
        duration: 45,
        status: 'scheduled',
        bookingType: 'manual',
      });
      db.seed(`teacherDailySchedule/${TEACHER_ID}_2026-07-11`, {
        teacherId: TEACHER_ID,
        date: '2026-07-11',
        intervals: [
          {
            startTime: '10:00',
            endTime: '10:45',
            startMinutes: 600,
            endMinutes: 645,
            bookingId: 'lesson-other-student',
            lessonId: 'lesson-other-student',
            studentId: OTHER_STUDENT_ID,
            status: 'scheduled',
            expiresAt: null,
          },
        ],
      });
      db.seed(
        `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-11', '10:00')}`,
        {
          id: generateSlotLockKey(TEACHER_ID, '2026-07-11', '10:00'),
          teacherId: TEACHER_ID,
          date: '2026-07-11',
          startTime: '10:00',
          endTime: '10:45',
          bookingId: 'lesson-other-student',
          studentId: OTHER_STUDENT_ID,
          expiresAt: null,
        }
      );

      const [r1, r2] = await Promise.allSettled([
        rescheduleLessonTransaction(
          db as any,
          STUDENT_ID,
          {
            lessonId: LESSON_1_ID,
            newDate: '2026-07-16',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
          },
          { nowMsFn: () => BASE_NOW_MS }
        ),
        rescheduleLessonTransaction(
          db as any,
          OTHER_STUDENT_ID,
          {
            lessonId: 'lesson-other-student',
            newDate: '2026-07-16',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: otherLessonMs,
          },
          { nowMsFn: () => BASE_NOW_MS }
        ),
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      assert.strictEqual(fulfilled.length, 1);
      assert.strictEqual(rejected.length, 1);
      assert.strictEqual((rejected[0] as PromiseRejectedResult).reason.code, 'already-exists');

      // La clase que perdió conserva íntegro su horario y lock original
      const loserLesson = db.readRaw('lessons/lesson-other-student');
      assert.strictEqual(loserLesson.date.toMillis(), otherLessonMs);
      assert(
        db.readRaw(`teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-11', '10:00')}`)
      );
    }
  );

  // 22. Competencia simultánea con createMonthlyBookingTransaction real
  await runTest(
    '21. Competencia entre reprogramación y createMonthlyBookingTransaction real sobre el mismo horario',
    async () => {
      // Escenario A: reprogramación y nueva reserva compiten por los jueves 16:00 en un mes futuro real (2027-07)
      // para que createMonthlyBookingTransaction (que usa getBuenosAiresNow real) acepte todas las fechas.
      const db = createBaseFixture();
      const FUTURE_NOW_MS = buenosAiresDateTimeToUtcMs('2027-06-20', '10:00');
      const futureOldMs = buenosAiresDateTimeToUtcMs('2027-07-07', '15:00'); // Miércoles 2027-07-07

      db.seed('lessons/lesson-future-manual', {
        id: 'lesson-future-manual',
        title: 'Clase futura',
        teacherId: TEACHER_ID,
        studentId: STUDENT_ID,
        date: admin.firestore.Timestamp.fromMillis(futureOldMs),
        duration: 45,
        status: 'scheduled',
        bookingType: 'manual',
      });
      db.seed(`teacherDailySchedule/${TEACHER_ID}_2027-07-07`, {
        teacherId: TEACHER_ID,
        date: '2027-07-07',
        intervals: [
          {
            startTime: '15:00',
            endTime: '15:45',
            startMinutes: 900,
            endMinutes: 945,
            bookingId: 'lesson-future-manual',
            lessonId: 'lesson-future-manual',
            studentId: STUDENT_ID,
            status: 'scheduled',
            expiresAt: null,
          },
        ],
      });
      db.seed(
        `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2027-07-07', '15:00')}`,
        {
          id: generateSlotLockKey(TEACHER_ID, '2027-07-07', '15:00'),
          teacherId: TEACHER_ID,
          date: '2027-07-07',
          startTime: '15:00',
          endTime: '15:45',
          bookingId: 'lesson-future-manual',
          studentId: STUDENT_ID,
          expiresAt: null,
        }
      );

      // Jueves 2027-07-15 16:00 coincide con slot-thu-1600 en el mes 2027-07
      const [resReschedule, resBooking] = await Promise.allSettled([
        rescheduleLessonTransaction(
          db as any,
          STUDENT_ID,
          {
            lessonId: 'lesson-future-manual',
            newDate: '2027-07-15',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: futureOldMs,
          },
          { nowMsFn: () => FUTURE_NOW_MS }
        ),
        createMonthlyBookingTransaction(db as any, OTHER_STUDENT_ID, {
          teacherId: TEACHER_ID,
          month: '2027-07',
          recurringSlotIds: ['slot-thu-1600'],
          weeklyFrequency: 1,
        }),
      ]);

      const fulfilled = [resReschedule, resBooking].filter((r) => r.status === 'fulfilled');
      const rejected = [resReschedule, resBooking].filter((r) => r.status === 'rejected');
      assert.strictEqual(fulfilled.length, 1, 'Exactamente una operación debe ganar el slot');
      assert.strictEqual(rejected.length, 1, 'La operación competidora debe ser rechazada');

      const sched15 = db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2027-07-15`);
      assert.strictEqual(sched15.intervals.length, 1, 'No debe haber doble reserva en el día');
    }
  );

  // 23. Conversión horaria determinista de Buenos Aires cerca de medianoche UTC (22:30 BA = 01:30Z día siguiente)
  await runTest(
    '22. Conversión horaria determinista America/Argentina/Buenos_Aires cerca de medianoche UTC (22:30 BA)',
    async () => {
      // Viernes 2026-07-17 22:30 BA = Sábado 2026-07-18T01:30:00.000Z en UTC
      const lateNightMs = buenosAiresDateTimeToUtcMs('2026-07-17', '22:30');
      assert.strictEqual(new Date(lateNightMs).toISOString(), '2026-07-18T01:30:00.000Z');

      const parts = utcMsToBuenosAiresParts(lateNightMs);
      assert.strictEqual(parts.dateStr, '2026-07-17');
      assert.strictEqual(parts.startTime, '22:30');
      assert.strictEqual(parts.monthStr, '2026-07');
      assert.strictEqual(parts.dayOfWeek, 5); // Viernes

      // Probar reprogramación HACIA 22:30 BA y luego DESDE 22:30 BA (cruce de medianoche UTC en ambos sentidos)
      const db = createBaseFixture();
      const r1 = await rescheduleLessonTransaction(
        db as any,
        STUDENT_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-17',
          newStartTime: '22:30',
          targetRecurringSlotId: 'slot-fri-2230',
          expectedOldDateMs: buenosAiresDateTimeToUtcMs('2026-07-08', '15:00'),
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(r1.newDate, '2026-07-17');
      assert.strictEqual(r1.newStartTime, '22:30');
      assert.strictEqual(r1.newEndTime, '23:15');
      assert.strictEqual(new Date(r1.newDateMs).toISOString(), '2026-07-18T01:30:00.000Z');
      assert(db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-17`));
      assert.strictEqual(
        db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-18`),
        undefined,
        'No debe crearse schedule en el día siguiente UTC'
      );

      // Ahora mover DESDE 2026-07-17 22:30 BA -> 2026-07-24 18:00 BA (comprueba que identifica 2026-07-17 y NO 2026-07-18!)
      const r2 = await rescheduleLessonTransaction(
        db as any,
        TEACHER_ID,
        {
          lessonId: LESSON_1_ID,
          newDate: '2026-07-24',
          newStartTime: '18:00',
          targetRecurringSlotId: 'slot-fri-1800',
          expectedOldDateMs: r1.newDateMs,
        },
        { nowMsFn: () => BASE_NOW_MS }
      );
      assert.strictEqual(r2.oldDate, '2026-07-17');
      assert.strictEqual(r2.oldStartTime, '22:30');
      assert.strictEqual(
        db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-17`).intervals.length,
        0
      );
      assert.strictEqual(
        db.readRaw(`teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-17', '22:30')}`),
        undefined
      );
    }
  );

  // 24. Rechazo de clases canceladas, completadas, expiradas, pendientes de pago o duración != 45
  await runTest(
    '23. Rechazo de clases canceladas, completadas, expiradas, pendientes de pago y duración != 45',
    async () => {
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const payload = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: oldMs,
      };

      const invalidMutations: Array<{ label: string; patch: Record<string, any> }> = [
        { label: 'status cancelled', patch: { status: 'cancelled' } },
        { label: 'status completed', patch: { status: 'completed' } },
        { label: 'status expired', patch: { status: 'expired' } },
        { label: 'paymentStatus pending_confirmation', patch: { paymentStatus: 'pending_confirmation' } },
        { label: 'paymentStatus expired', patch: { paymentStatus: 'expired' } },
        { label: 'duration 60', patch: { duration: 60 } },
      ];

      for (const m of invalidMutations) {
        const db = createBaseFixture();
        const l = db.readRaw(`lessons/${LESSON_1_ID}`);
        db.seed(`lessons/${LESSON_1_ID}`, { ...l, ...m.patch });
        await expectHttpsError(
          () => rescheduleLessonTransaction(db as any, STUDENT_ID, payload, { nowMsFn: () => BASE_NOW_MS }),
          'failed-precondition',
          m.label
        );
        assert.strictEqual(db.writeLog.length, 0);
      }
    }
  );

  // 25. Ausencia de modificaciones parciales ante fallo intermedio durante el commit (rollback atómico)
  await runTest(
    '24. Rollback atómico: ausencia total de modificaciones parciales si falla una escritura intermedia',
    async () => {
      const db = createBaseFixture();
      const beforeSnapshot = db.snapshotStore();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');

      // Inyectar fallo al escribir el nuevo lock (última escritura de la transacción)
      db.failOnCommitWritePath = (p) =>
        p === `teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-16', '16:00')}`;

      let failed = false;
      try {
        await rescheduleLessonTransaction(
          db as any,
          STUDENT_ID,
          {
            lessonId: LESSON_1_ID,
            newDate: '2026-07-16',
            newStartTime: '16:00',
            targetRecurringSlotId: 'slot-thu-1600',
            expectedOldDateMs: oldMs,
          },
          { nowMsFn: () => BASE_NOW_MS }
        );
      } catch {
        failed = true;
      }

      assert.strictEqual(failed, true);
      assert.strictEqual(db.writeLog.length, 0);
      // Verificar que lessons, monthlyBookings, teacherDailySchedule y teacherSlotLocks están idénticos al estado previo
      assert.strictEqual(
        db.readRaw(`lessons/${LESSON_1_ID}`).date.toMillis(),
        beforeSnapshot.get(`lessons/${LESSON_1_ID}`).date.toMillis()
      );
      assert.deepStrictEqual(
        db.readRaw(`monthlyBookings/${BOOKING_ID}`).occurrences,
        beforeSnapshot.get(`monthlyBookings/${BOOKING_ID}`).occurrences
      );
      assert.deepStrictEqual(
        db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`),
        beforeSnapshot.get(`teacherDailySchedule/${TEACHER_ID}_2026-07-08`)
      );
      assert.strictEqual(db.readRaw(`teacherDailySchedule/${TEACHER_ID}_2026-07-16`), undefined);
      assert(
        db.readRaw(`teacherSlotLocks/${generateSlotLockKey(TEACHER_ID, '2026-07-08', '15:00')}`)
      );
    }
  );

  // 26. Cliente malicioso enviando campos forjados en payload (se ignoran)
  await runTest(
    '25. Campos forjados en el payload del cliente (teacherId, price, duration, paymentStatus) son ignorados',
    async () => {
      const db = createBaseFixture();
      const oldMs = buenosAiresDateTimeToUtcMs('2026-07-08', '15:00');
      const maliciousPayload: any = {
        lessonId: LESSON_1_ID,
        newDate: '2026-07-16',
        newStartTime: '16:00',
        targetRecurringSlotId: 'slot-thu-1600',
        expectedOldDateMs: oldMs,
        teacherId: OTHER_TEACHER_ID,
        studentId: OTHER_STUDENT_ID,
        duration: 90,
        price: 1,
        totalPrice: 1,
        paymentStatus: 'expired',
        meetUrl: 'https://evil.example/meet',
      };

      const res = await rescheduleLessonTransaction(db as any, STUDENT_ID, maliciousPayload, {
        nowMsFn: () => BASE_NOW_MS,
      });
      assert.strictEqual(res.success, true);

      const lesson = db.readRaw(`lessons/${LESSON_1_ID}`);
      assert.strictEqual(lesson.teacherId, TEACHER_ID);
      assert.strictEqual(lesson.studentId, STUDENT_ID);
      assert.strictEqual(lesson.duration, 45);
      assert.strictEqual(lesson.paymentStatus, 'confirmed');
      assert.strictEqual(lesson.meetUrl, 'https://meet.google.com/abc-defg-hij');
      const booking = db.readRaw(`monthlyBookings/${BOOKING_ID}`);
      assert.strictEqual(booking.totalPrice, 24000);
    }
  );

  console.log('\n========================================================================');
  console.log(`🎉 TODAS LAS PRUEBAS APROBADAS: ${passedTests}/${passedTests}`);
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('\n❌ FALLO EN SUITE DE PRUEBAS DE REPROGRAMACIÓN:', err);
  process.exit(1);
});
