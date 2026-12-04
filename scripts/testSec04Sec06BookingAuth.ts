/**
 * Suite de pruebas locales con mocks — Etapa 3.2 (SEC-04 y SEC-06)
 *
 * Ejecuta las funciones reales del backend (`functions/src/monthlyBookingService.ts`):
 * - `expireSinglePendingMonthlyBookingForUser` (SEC-04)
 * - `confirmMonthlyBookingPaymentTransaction` (SEC-06)
 * - `expireMonthlyBookingsBatch` (compatibilidad del scheduler)
 *
 * Utiliza un doble transaccional en memoria (`TrackedInMemoryFirestore`) con conteo
 * estricto de escrituras, eliminaciones y escaneos de colección.
 * NO realiza llamadas ni escrituras contra Firebase de producción.
 */

import assert from 'assert';
import * as fs from 'fs';
import Module from 'module';
import * as path from 'path';

/**
 * Si `functions/node_modules` no está instalado en el entorno local (sin instalar dependencias),
 * registra un doble mínimo en memoria para `firebase-admin` y `firebase-functions/v2/https`
 * de modo que la suite igualmente ejecute el código real de `functions/src/monthlyBookingService.ts`.
 */
function ensureFirebaseBackendModulesAvailable(): boolean {
  const functionsNodeModules = path.resolve(process.cwd(), 'functions/node_modules');
  if (fs.existsSync(path.join(functionsNodeModules, 'firebase-admin'))) {
    return false;
  }

  class ServerTimestampTransform {}
  class ShimTimestamp {
    constructor(private readonly date: Date) {}
    toDate() {
      return new Date(this.date.getTime());
    }
    toMillis() {
      return this.date.getTime();
    }
    static fromDate(d: Date) {
      return new ShimTimestamp(d);
    }
  }
  class ShimHttpsError extends Error {
    public readonly code: string;
    public readonly details?: unknown;
    constructor(code: string, message: string, details?: unknown) {
      super(message);
      this.name = 'HttpsError';
      this.code = code;
      this.details = details;
    }
  }

  const firebaseAdminShim = {
    firestore: {
      FieldValue: {
        serverTimestamp: () => new ServerTimestampTransform(),
      },
      Timestamp: ShimTimestamp,
    },
  };
  const firebaseFunctionsHttpsShim = {
    HttpsError: ShimHttpsError,
  };

  const modAny = Module as any;
  const originalLoad = modAny._load;
  modAny._load = function patchedLoad(request: string, parent: any, isMain: boolean) {
    if (request === 'firebase-admin') return firebaseAdminShim;
    if (request === 'firebase-functions/v2/https') return firebaseFunctionsHttpsShim;
    return originalLoad.call(this, request, parent, isMain);
  };
  return true;
}

const localRequire = Module.createRequire(import.meta.url);
const usedFallbackModuleShim = ensureFirebaseBackendModulesAvailable();
if (usedFallbackModuleShim) {
  console.log('ℹ️  functions/node_modules no instalado: usando shim local en memoria para firebase-admin / firebase-functions.');
}
const {
  confirmMonthlyBookingPaymentTransaction,
  expireMonthlyBookingsBatch,
  expireSinglePendingMonthlyBookingForUser,
} = localRequire('../functions/src/monthlyBookingService') as typeof import('../functions/src/monthlyBookingService');

class InMemoryDocSnap {
  constructor(
    public readonly id: string,
    private readonly payload: any | undefined
  ) {}
  get exists(): boolean {
    return this.payload !== undefined;
  }
  data(): any {
    return this.payload ? structuredClone(this.payload) : undefined;
  }
}

class TrackedInMemoryFirestore {
  private store = new Map<string, any>();
  private txChain: Promise<any> = Promise.resolve();
  public writeCount = 0;
  public deleteCount = 0;
  public collectionScans: Array<{ collection: string; field: string; op: string; value: any }> = [];
  public beforeNextTransactionHook: (() => void) | null = null;

  seed(docPath: string, data: any) {
    this.store.set(docPath, structuredClone(data));
  }

  readRaw(docPath: string): any | undefined {
    const val = this.store.get(docPath);
    return val !== undefined ? structuredClone(val) : undefined;
  }

  snapshotStore(): string {
    const entries = Array.from(this.store.entries()).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(entries);
  }

  resetMetrics() {
    this.writeCount = 0;
    this.deleteCount = 0;
    this.collectionScans = [];
  }

  private resolveSentinels(obj: any): any {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map((item) => this.resolveSentinels(item));
    if (obj.constructor && obj.constructor.name === 'ServerTimestampTransform') {
      return new Date().toISOString();
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object' && v.constructor?.name === 'ServerTimestampTransform') {
        out[k] = new Date().toISOString();
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  doc(docPath: string) {
    const self = this;
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      path: docPath,
      id,
      async get() {
        return new InMemoryDocSnap(id, self.readRaw(docPath));
      },
      async set(val: any, opts?: { merge?: boolean }) {
        self.writeCount++;
        const current = self.store.get(docPath);
        const resolved = self.resolveSentinels(val);
        if (opts?.merge && current) {
          self.store.set(docPath, { ...current, ...resolved });
        } else {
          self.store.set(docPath, { ...resolved });
        }
      },
      async delete() {
        self.deleteCount++;
        self.store.delete(docPath);
      },
    };
  }

  collection(colName: string) {
    const self = this;
    return {
      where(field: string, op: string, value: any) {
        return {
          async get() {
            self.collectionScans.push({ collection: colName, field, op, value });
            const matchedDocs: any[] = [];
            for (const [k, v] of self.store.entries()) {
              if (!k.startsWith(`${colName}/`)) continue;
              const remainder = k.slice(colName.length + 1);
              if (remainder.includes('/')) continue;

              const matches =
                (op === '==' && v?.[field] === value) ||
                (op === 'in' && Array.isArray(value) && value.includes(v?.[field]));

              if (matches) {
                matchedDocs.push({
                  id: remainder,
                  ref: self.doc(k),
                  data: () => structuredClone(v),
                });
              }
            }
            return {
              empty: matchedDocs.length === 0,
              size: matchedDocs.length,
              docs: matchedDocs,
            };
          },
        };
      },
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const run = this.txChain.then(async () => {
      if (this.beforeNextTransactionHook) {
        const hook = this.beforeNextTransactionHook;
        this.beforeNextTransactionHook = null;
        hook();
      }

      const stagedOps: Array<() => void> = [];
      let hasStartedWrites = false;

      const tx = {
        get: async (docRef: any) => {
          if (hasStartedWrites) {
            throw new Error('Firestore violation: read after write inside transaction');
          }
          return new InMemoryDocSnap(docRef.id, this.readRaw(docRef.path));
        },
        set: (docRef: any, val: any, opts?: { merge?: boolean }) => {
          hasStartedWrites = true;
          stagedOps.push(() => {
            this.writeCount++;
            const current = this.store.get(docRef.path);
            const resolved = this.resolveSentinels(val);
            if (opts?.merge && current) {
              this.store.set(docRef.path, { ...current, ...resolved });
            } else {
              this.store.set(docRef.path, { ...resolved });
            }
          });
        },
        delete: (docRef: any) => {
          hasStartedWrites = true;
          stagedOps.push(() => {
            this.deleteCount++;
            this.store.delete(docRef.path);
          });
        },
      };

      const result = await fn(tx);
      for (const op of stagedOps) {
        op();
      }
      return result;
    });

    this.txChain = run.catch(() => {});
    return run;
  }
}

function createFixtureDB(): TrackedInMemoryFirestore {
  const db = new TrackedInMemoryFirestore();
  const futureIso = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  const pastIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

  // Usuarios
  db.seed('users/teacher_owner', { uid: 'teacher_owner', role: 'teacher', status: 'active' });
  db.seed('users/teacher_other', { uid: 'teacher_other', role: 'teacher', status: 'active' });
  db.seed('users/teacher_disabled', { uid: 'teacher_disabled', role: 'teacher', status: 'disabled' });
  db.seed('users/student_owner', { uid: 'student_owner', role: 'student', status: 'active' });
  db.seed('users/student_other', { uid: 'student_other', role: 'student', status: 'active' });
  db.seed('users/student_disabled', { uid: 'student_disabled', role: 'student', status: 'disabled' });
  db.seed('users/admin_active', { uid: 'admin_active', role: 'admin', status: 'active' });

  // 1. Reserva pendiente VIGENTE (< 24h)
  db.seed('monthlyBookings/booking_pending_valid', {
    id: 'booking_pending_valid',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    month: '2099-06',
    status: 'pending_payment_confirmation',
    expiresAt: futureIso,
    totalLessons: 1,
    lessonIds: ['lesson_valid_1'],
    occurrences: [{ date: '2099-06-05', startTime: '15:00', endTime: '15:45', duration: 45 }],
  });
  db.seed('lessons/lesson_valid_1', {
    id: 'lesson_valid_1',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    monthlyBookingId: 'booking_pending_valid',
    date: '2099-06-05',
    startTime: '15:00',
    status: 'scheduled',
    paymentStatus: 'pending_confirmation',
  });
  db.seed('teacherDailySchedule/teacher_owner_2099-06-05', {
    teacherId: 'teacher_owner',
    date: '2099-06-05',
    intervals: [
      {
        startTime: '15:00',
        endTime: '15:45',
        startMinutes: 900,
        endMinutes: 945,
        bookingId: 'booking_pending_valid',
        studentId: 'student_owner',
        status: 'pending_payment_confirmation',
        expiresAt: futureIso,
      },
    ],
  });
  db.seed('teacherSlotLocks/teacher_owner_2099-06-05_1500', {
    bookingId: 'booking_pending_valid',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    expiresAt: futureIso,
  });

  // 2. Reserva pendiente VENCIDA (> 24h)
  db.seed('monthlyBookings/booking_pending_expired', {
    id: 'booking_pending_expired',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    month: '2099-06',
    status: 'pending_payment_confirmation',
    expiresAt: pastIso,
    totalLessons: 1,
    lessonIds: ['lesson_expired_1'],
    occurrences: [{ date: '2099-06-06', startTime: '16:00', endTime: '16:45', duration: 45 }],
  });
  db.seed('lessons/lesson_expired_1', {
    id: 'lesson_expired_1',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    monthlyBookingId: 'booking_pending_expired',
    date: '2099-06-06',
    startTime: '16:00',
    status: 'scheduled',
    paymentStatus: 'pending_confirmation',
  });
  db.seed('teacherDailySchedule/teacher_owner_2099-06-06', {
    teacherId: 'teacher_owner',
    date: '2099-06-06',
    intervals: [
      {
        startTime: '16:00',
        endTime: '16:45',
        startMinutes: 960,
        endMinutes: 1005,
        bookingId: 'booking_pending_expired',
        studentId: 'student_owner',
        status: 'pending_payment_confirmation',
        expiresAt: pastIso,
      },
    ],
  });
  db.seed('teacherSlotLocks/teacher_owner_2099-06-06_1600', {
    bookingId: 'booking_pending_expired',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    expiresAt: pastIso,
  });

  // 3. Reserva CONFIRMADA (incluso con expiresAt pasado)
  db.seed('monthlyBookings/booking_confirmed', {
    id: 'booking_confirmed',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    month: '2099-06',
    status: 'confirmed',
    expiresAt: pastIso,
    totalLessons: 1,
    lessonIds: ['lesson_confirmed_1'],
    occurrences: [{ date: '2099-06-07', startTime: '17:00', endTime: '17:45', duration: 45 }],
  });
  db.seed('lessons/lesson_confirmed_1', {
    id: 'lesson_confirmed_1',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    monthlyBookingId: 'booking_confirmed',
    date: '2099-06-07',
    startTime: '17:00',
    status: 'scheduled',
    paymentStatus: 'confirmed',
  });
  db.seed('teacherSlotLocks/teacher_owner_2099-06-07_1700', {
    bookingId: 'booking_confirmed',
    teacherId: 'teacher_owner',
    studentId: 'student_owner',
    expiresAt: null,
  });

  // 4. Reserva vencida de profesor desactivado (para probar rechazo por status='disabled')
  db.seed('monthlyBookings/booking_disabled_teacher_expired', {
    id: 'booking_disabled_teacher_expired',
    teacherId: 'teacher_disabled',
    studentId: 'student_disabled',
    month: '2099-06',
    status: 'pending_payment_confirmation',
    expiresAt: pastIso,
    totalLessons: 1,
    lessonIds: ['lesson_dis_1'],
    occurrences: [{ date: '2099-06-08', startTime: '18:00', endTime: '18:45', duration: 45 }],
  });
  db.seed('lessons/lesson_dis_1', {
    id: 'lesson_dis_1',
    teacherId: 'teacher_disabled',
    studentId: 'student_disabled',
    monthlyBookingId: 'booking_disabled_teacher_expired',
    date: '2099-06-08',
    startTime: '18:00',
    status: 'scheduled',
    paymentStatus: 'pending_confirmation',
  });
  db.seed('teacherSlotLocks/teacher_disabled_2099-06-08_1800', {
    bookingId: 'booking_disabled_teacher_expired',
    teacherId: 'teacher_disabled',
    studentId: 'student_disabled',
    expiresAt: pastIso,
  });

  db.resetMetrics();
  return db;
}

async function expectHttpsError(
  fn: () => Promise<any>,
  expectedCode: string
): Promise<{ code: string; message: string }> {
  try {
    await fn();
    assert.fail(`Se esperaba HttpsError('${expectedCode}'), pero la promesa se resolvió.`);
  } catch (err: any) {
    assert.strictEqual(
      err?.code,
      expectedCode,
      `Código esperado '${expectedCode}', recibido '${err?.code}' (${err?.message})`
    );
    return { code: err.code, message: err.message };
  }
}

let passedCount = 0;
function pass(label: string) {
  passedCount++;
  console.log(`✅ [${passedCount}] ${label}`);
}

async function runTests() {
  console.log('\n=== PRUEBAS ETAPA 3.2: SEC-04 (Expiración) y SEC-06 (Confirmación de pagos) ===\n');

  // =========================================================================
  // BLOQUE A — SEC-04: expireSinglePendingMonthlyBookingForUser
  // =========================================================================

  // A1. Usuario no autenticado: rechazado sin escrituras
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    await expectHttpsError(
      () => expireSinglePendingMonthlyBookingForUser(db as any, '', { bookingId: 'booking_pending_expired' }),
      'unauthenticated'
    );
    await expectHttpsError(
      () => expireSinglePendingMonthlyBookingForUser(db as any, '   ', { bookingId: 'booking_pending_expired' }),
      'unauthenticated'
    );
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Usuario no autenticado rechazado sin escrituras');
  }

  // A2. Usuario desactivado (profesor y alumno): rechazado sin escrituras
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_disabled', {
          bookingId: 'booking_disabled_teacher_expired',
        }),
      'permission-denied'
    );
    await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'student_disabled', {
          bookingId: 'booking_disabled_teacher_expired',
        }),
      'permission-denied'
    );
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Usuario desactivado (profesor y alumno) rechazado sin escrituras');
  }

  // A3. Perfil inexistente y rol admin: rechazados sin escrituras
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'ghost_uid', {
          bookingId: 'booking_pending_expired',
        }),
      'permission-denied'
    );
    await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'admin_active', {
          bookingId: 'booking_pending_expired',
        }),
      'permission-denied'
    );
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Perfil inexistente y rol admin rechazados sin escrituras');
  }

  // A4. bookingId ausente o inválido: rechazado y SIN escaneo masivo de monthlyBookings
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    const invalidPayloads: any[] = [
      {},
      { bookingId: undefined },
      { bookingId: '' },
      { bookingId: '   ' },
      { bookingId: 'monthlyBookings/booking_pending_expired' },
      { bookingId: '..' },
      { bookingId: '.' },
      { bookingId: 'x'.repeat(201) },
      null,
    ];
    for (const payload of invalidPayloads) {
      await expectHttpsError(
        () => expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_owner', payload),
        'invalid-argument'
      );
    }
    assert.strictEqual(db.collectionScans.length, 0, 'No debe ejecutar escaneo masivo de colecciones');
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | bookingId ausente o inválido rechazado sin escaneo masivo ni escrituras');
  }

  // A5. Usuario ajeno (otro profesor / otro alumno): rechazado sin escrituras y SIN oráculo de existencia/estado
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();

    const errForeignExpired = await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_other', {
          bookingId: 'booking_pending_expired',
        }),
      'permission-denied'
    );
    const errForeignValid = await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_other', {
          bookingId: 'booking_pending_valid',
        }),
      'permission-denied'
    );
    const errForeignConfirmed = await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'student_other', {
          bookingId: 'booking_confirmed',
        }),
      'permission-denied'
    );
    const errNonExistent = await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_other', {
          bookingId: 'booking_inexistente_xyz',
        }),
      'permission-denied'
    );

    assert.strictEqual(errForeignExpired.message, errNonExistent.message);
    assert.strictEqual(errForeignValid.message, errNonExistent.message);
    assert.strictEqual(errForeignConfirmed.message, errNonExistent.message);
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Usuario ajeno rechazado sin escrituras y con respuesta uniforme anti-oráculo');
  }

  // A6. Reserva confirmada: NO se expira (solicitada por titular)
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    const res = await expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_owner', {
      bookingId: 'booking_confirmed',
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.expiredCount, 0);
    assert.deepStrictEqual(res.expiredBookingIds, []);
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Reserva confirmada nunca se expira (0 escrituras)');
  }

  // A7. Reserva pendiente NO vencida: NO se expira (solicitada por profesor y alumno titulares)
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    const resTeacher = await expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_owner', {
      bookingId: 'booking_pending_valid',
    });
    const resStudent = await expireSinglePendingMonthlyBookingForUser(db as any, 'student_owner', {
      bookingId: 'booking_pending_valid',
    });
    assert.strictEqual(resTeacher.expiredCount, 0);
    assert.strictEqual(resStudent.expiredCount, 0);
    assert.deepStrictEqual(resTeacher.expiredBookingIds, []);
    assert.deepStrictEqual(resStudent.expiredBookingIds, []);
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-04 | Reserva pendiente no vencida no se expira (0 escrituras)');
  }

  // A8. Alumno titular activo con reserva vencida: se expira correctamente y libera horarios
  {
    const db = createFixtureDB();
    const res = await expireSinglePendingMonthlyBookingForUser(db as any, 'student_owner', {
      bookingId: 'booking_pending_expired',
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.expiredCount, 1);
    assert.deepStrictEqual(res.expiredBookingIds, ['booking_pending_expired']);
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_expired').status, 'expired');
    assert.strictEqual(db.readRaw('lessons/lesson_expired_1').status, 'expired');
    assert.strictEqual(db.readRaw('lessons/lesson_expired_1').paymentStatus, 'expired');
    assert.strictEqual(
      db.readRaw('teacherDailySchedule/teacher_owner_2099-06-06').intervals[0].status,
      'expired'
    );
    assert.strictEqual(db.readRaw('teacherSlotLocks/teacher_owner_2099-06-06_1600'), undefined);
    // Reserva ajena vencida NO debe haberse tocado
    assert.strictEqual(
      db.readRaw('monthlyBookings/booking_disabled_teacher_expired').status,
      'pending_payment_confirmation'
    );
    pass('SEC-04 | Alumno titular activo expira reserva vencida propia y libera horarios sin tocar otras');
  }

  // A9. Profesor titular activo con reserva vencida: se expira correctamente y libera horarios
  {
    const db = createFixtureDB();
    const res = await expireSinglePendingMonthlyBookingForUser(db as any, 'teacher_owner', {
      bookingId: 'booking_pending_expired',
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.expiredCount, 1);
    assert.deepStrictEqual(res.expiredBookingIds, ['booking_pending_expired']);
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_expired').status, 'expired');
    assert.strictEqual(db.readRaw('lessons/lesson_expired_1').paymentStatus, 'expired');
    assert.strictEqual(db.readRaw('teacherSlotLocks/teacher_owner_2099-06-06_1600'), undefined);
    pass('SEC-04 | Profesor titular activo expira reserva vencida propia y libera horarios');
  }

  // A10. Scheduler (expireMonthlyBookingsBatch): conserva su comportamiento automático de lote
  {
    const db = createFixtureDB();
    const res = await expireMonthlyBookingsBatch(db as any);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.expiredCount, 2);
    assert.ok(res.expiredBookingIds.includes('booking_pending_expired'));
    assert.ok(res.expiredBookingIds.includes('booking_disabled_teacher_expired'));
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_valid').status, 'pending_payment_confirmation');
    assert.strictEqual(db.readRaw('monthlyBookings/booking_confirmed').status, 'confirmed');
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_expired').status, 'expired');
    assert.strictEqual(db.readRaw('monthlyBookings/booking_disabled_teacher_expired').status, 'expired');
    pass('SEC-04 | Scheduler expireMonthlyBookingsBatch conserva intacto el procesamiento en lote');
  }

  // =========================================================================
  // BLOQUE B — SEC-06: confirmMonthlyBookingPaymentTransaction
  // =========================================================================

  // B1. Usuario no autenticado y bookingId inválido: rechazados sin escrituras
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    await expectHttpsError(
      () => confirmMonthlyBookingPaymentTransaction(db as any, '', { bookingId: 'booking_pending_valid' }),
      'unauthenticated'
    );
    await expectHttpsError(
      () => confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', { bookingId: '' }),
      'invalid-argument'
    );
    await expectHttpsError(
      () => confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', { bookingId: 'a/b' }),
      'invalid-argument'
    );
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-06 | Usuario no autenticado y bookingId inválido rechazados sin escrituras');
  }

  // B2. Profesor desactivado: rechazado sin escrituras ni expiración (aunque reserva esté vencida)
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_disabled', {
          bookingId: 'booking_disabled_teacher_expired',
        }),
      'permission-denied'
    );
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-06 | Profesor desactivado rechazado sin escrituras ni expiración');
  }

  // B3. Alumno, administrador o perfil inexistente: rechazados sin escrituras ni expiración
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    for (const uid of ['student_owner', 'admin_active', 'ghost_uid']) {
      await expectHttpsError(
        () =>
          confirmMonthlyBookingPaymentTransaction(db as any, uid, {
            bookingId: 'booking_pending_expired',
          }),
        'permission-denied'
      );
      await expectHttpsError(
        () =>
          confirmMonthlyBookingPaymentTransaction(db as any, uid, {
            bookingId: 'booking_pending_valid',
          }),
        'permission-denied'
      );
    }
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-06 | Alumno, administrador y perfil inexistente rechazados sin escrituras ni expiración');
  }

  // B4. Profesor ajeno con reserva vigente, vencida, confirmada o inexistente: rechazado SIN escrituras ni expiración ni oráculo
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();

    const errValid = await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_other', {
          bookingId: 'booking_pending_valid',
        }),
      'permission-denied'
    );
    const errExpired = await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_other', {
          bookingId: 'booking_pending_expired',
        }),
      'permission-denied'
    );
    const errConfirmed = await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_other', {
          bookingId: 'booking_confirmed',
        }),
      'permission-denied'
    );
    const errMissing = await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_other', {
          bookingId: 'booking_no_existe_999',
        }),
      'permission-denied'
    );

    assert.strictEqual(errValid.message, errMissing.message);
    assert.strictEqual(errExpired.message, errMissing.message);
    assert.strictEqual(errConfirmed.message, errMissing.message);
    assert.strictEqual(db.writeCount, 0, 'Profesor ajeno no debe causar ninguna escritura');
    assert.strictEqual(db.deleteCount, 0, 'Profesor ajeno no debe liberar ningún cerrojo');
    assert.strictEqual(
      db.readRaw('monthlyBookings/booking_pending_expired').status,
      'pending_payment_confirmation',
      'La reserva vencida ajena NO debe expirarse por solicitud de tercero'
    );
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-06 | Profesor ajeno (incluyendo reserva vencida) rechazado sin expiración, sin escrituras y sin oráculo');
  }

  // B5. Profesor titular con reserva pendiente vigente: confirmación correcta
  {
    const db = createFixtureDB();
    const res = await confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', {
      bookingId: 'booking_pending_valid',
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.bookingId, 'booking_pending_valid');
    assert.strictEqual(res.status, 'confirmed');
    assert.strictEqual(res.confirmedLessonsCount, 1);
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_valid').status, 'confirmed');
    assert.strictEqual(db.readRaw('lessons/lesson_valid_1').paymentStatus, 'confirmed');
    assert.strictEqual(db.readRaw('lessons/lesson_valid_1').status, 'scheduled');
    assert.strictEqual(
      db.readRaw('teacherDailySchedule/teacher_owner_2099-06-05').intervals[0].status,
      'confirmed'
    );
    assert.strictEqual(
      db.readRaw('teacherDailySchedule/teacher_owner_2099-06-05').intervals[0].expiresAt,
      null
    );
    assert.strictEqual(db.readRaw('teacherSlotLocks/teacher_owner_2099-06-05_1500').expiresAt, null);
    pass('SEC-06 | Profesor titular confirma reserva pendiente vigente y actualiza todas las colecciones');
  }

  // B6. Profesor titular con reserva vencida: ejecuta expiración existente y rechaza con failed-precondition
  {
    const db = createFixtureDB();
    await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', {
          bookingId: 'booking_pending_expired',
        }),
      'failed-precondition'
    );
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_expired').status, 'expired');
    assert.strictEqual(db.readRaw('lessons/lesson_expired_1').status, 'expired');
    assert.strictEqual(db.readRaw('lessons/lesson_expired_1').paymentStatus, 'expired');
    assert.strictEqual(db.readRaw('teacherSlotLocks/teacher_owner_2099-06-06_1600'), undefined);
    pass('SEC-06 | Profesor titular con reserva vencida dispara expiración existente y devuelve failed-precondition');
  }

  // B7. Reserva ya confirmada: comportamiento idempotente existente sin escrituras
  {
    const db = createFixtureDB();
    const before = db.snapshotStore();
    const res = await confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', {
      bookingId: 'booking_confirmed',
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.bookingId, 'booking_confirmed');
    assert.strictEqual(res.status, 'confirmed');
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
    pass('SEC-06 | Reserva ya confirmada mantiene comportamiento idempotente sin escrituras');
  }

  // B8. Solicitudes concurrentes y carrera de desactivación en transacción
  {
    // 8a. Dos confirmaciones concurrentes sobre la misma reserva pendiente vigente
    const db = createFixtureDB();
    const [r1, r2] = await Promise.all([
      confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', {
        bookingId: 'booking_pending_valid',
      }),
      confirmMonthlyBookingPaymentTransaction(db as any, 'teacher_owner', {
        bookingId: 'booking_pending_valid',
      }),
    ]);
    assert.strictEqual(r1.status, 'confirmed');
    assert.strictEqual(r2.status, 'confirmed');
    assert.strictEqual(db.readRaw('monthlyBookings/booking_pending_valid').status, 'confirmed');

    // 8b. Desactivación del profesor entre pre-lectura y transacción de confirmación (TOCTOU)
    const dbRace = createFixtureDB();
    dbRace.beforeNextTransactionHook = () => {
      dbRace.seed('users/teacher_owner', { uid: 'teacher_owner', role: 'teacher', status: 'disabled' });
    };
    await expectHttpsError(
      () =>
        confirmMonthlyBookingPaymentTransaction(dbRace as any, 'teacher_owner', {
          bookingId: 'booking_pending_valid',
        }),
      'permission-denied'
    );
    assert.strictEqual(dbRace.writeCount, 0);
    assert.strictEqual(
      dbRace.readRaw('monthlyBookings/booking_pending_valid').status,
      'pending_payment_confirmation'
    );

    // 8c. Desactivación del alumno entre pre-lectura y transacción de expiración (SEC-04 TOCTOU)
    const dbRaceExpire = createFixtureDB();
    dbRaceExpire.beforeNextTransactionHook = () => {
      dbRaceExpire.seed('users/student_owner', { uid: 'student_owner', role: 'student', status: 'disabled' });
    };
    await expectHttpsError(
      () =>
        expireSinglePendingMonthlyBookingForUser(dbRaceExpire as any, 'student_owner', {
          bookingId: 'booking_pending_expired',
        }),
      'permission-denied'
    );
    assert.strictEqual(dbRaceExpire.writeCount, 0);
    assert.strictEqual(dbRaceExpire.deleteCount, 0);
    assert.strictEqual(
      dbRaceExpire.readRaw('monthlyBookings/booking_pending_expired').status,
      'pending_payment_confirmation'
    );

    pass('SEC-04 & SEC-06 | Garantías transaccionales en concurrencia y protección TOCTOU verificadas');
  }

  // B9. Verificación estática de functions/src/index.ts (cableado seguro y sin filtración de err.message)
  {
    const indexSrc = fs.readFileSync(path.resolve(process.cwd(), 'functions/src/index.ts'), 'utf8');

    const confirmBlockStart = indexSrc.indexOf('export const confirmMonthlyBookingPayment = onCall');
    const confirmBlockEnd = indexSrc.indexOf('export const getTeacherPublicAvailability = onCall');
    const confirmBlock = indexSrc.slice(confirmBlockStart, confirmBlockEnd);
    assert.ok(confirmBlock.includes('if (err instanceof HttpsError)'), 'confirmMonthlyBookingPayment debe preservar HttpsError');
    assert.ok(!confirmBlock.includes('err?.message'), 'confirmMonthlyBookingPayment no debe devolver err?.message crudo');

    const expireBlockStart = indexSrc.indexOf('export const expirePendingMonthlyBookingsCallable = onCall');
    const expireBlockEnd = indexSrc.indexOf('export const provisionMonthlyBookingMeet = onCall');
    const expireBlock = indexSrc.slice(expireBlockStart, expireBlockEnd);
    assert.ok(
      expireBlock.includes('expireSinglePendingMonthlyBookingForUser(db, request.auth.uid, data)'),
      'expirePendingMonthlyBookingsCallable debe delegar en expireSinglePendingMonthlyBookingForUser'
    );
    assert.ok(
      !expireBlock.includes('expireMonthlyBookingsBatch'),
      'expirePendingMonthlyBookingsCallable no debe invocar expireMonthlyBookingsBatch'
    );
    assert.ok(expireBlock.includes('if (err instanceof HttpsError)'), 'expirePendingMonthlyBookingsCallable debe preservar HttpsError');
    assert.ok(!expireBlock.includes('err?.message'), 'expirePendingMonthlyBookingsCallable no debe devolver err?.message crudo');

    const schedStart = indexSrc.indexOf('export const expirePendingMonthlyBookingsScheduled = onSchedule');
    const schedEnd = expireBlockStart;
    const schedBlock = indexSrc.slice(schedStart, schedEnd);
    assert.ok(
      schedBlock.includes('expireMonthlyBookingsBatch(db)'),
      'expirePendingMonthlyBookingsScheduled debe mantener intacta la invocación a expireMonthlyBookingsBatch(db)'
    );

    pass('Inspección estática | functions/src/index.ts cablea SEC-04/SEC-06 y no filtra err.message');
  }

  console.log(`\n🎉 TODAS LAS PRUEBAS DE ETAPA 3.2 (SEC-04 y SEC-06) PASARON: ${passedCount}/${passedCount}\n`);
}

runTests().catch((err) => {
  console.error('❌ ERROR EN SUITE SEC-04 / SEC-06:', err);
  process.exit(1);
});
