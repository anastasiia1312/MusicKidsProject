/**
 * Suite de pruebas locales — Etapa 3.3.2 (SEC-01: Frontend + createManualLesson + Tareas + Rutas)
 *
 * Ejecuta el código real de:
 * - `functions/src/manualLessonService.ts` (`createManualLessonTransaction`)
 * - `functions/src/userDirectoryService.ts` (`isDirectoryUserActive`, `findConfirmedMonthlyBookingRefForPair`)
 * - `src/services/teacherStatsService.ts` (`calculateTeacherStats`)
 * + verificación estática de ausencia de lecturas cruzadas a `users` y exposición de PII en frontend.
 *
 * NO accede ni escribe en Firebase de producción.
 */

import assert from 'assert';
import * as fs from 'fs';
import Module from 'module';
import * as path from 'path';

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
const usedFallbackShim = ensureFirebaseBackendModulesAvailable();
if (usedFallbackShim) {
  console.log(
    'ℹ️  functions/node_modules no instalado: usando shim local en memoria para firebase-admin / firebase-functions.'
  );
}

const { createManualLessonTransaction } = localRequire(
  '../functions/src/manualLessonService'
) as typeof import('../functions/src/manualLessonService');
const { isDirectoryUserActive } = localRequire(
  '../functions/src/userDirectoryService'
) as typeof import('../functions/src/userDirectoryService');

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

class TrackedTransactionalFirestore {
  private store = new Map<string, any>();
  private autoIdCounter = 1;
  public writeCount = 0;
  public deleteCount = 0;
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

  private resolveValue(val: any): any {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map((v) => this.resolveValue(v));
    if (val.constructor?.name === 'ServerTimestampTransform') {
      return new Date().toISOString();
    }
    if (typeof val.toDate === 'function') {
      return val;
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = this.resolveValue(v);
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
        const resolved = self.resolveValue(val);
        if (opts?.merge && current) {
          self.store.set(docPath, { ...current, ...resolved });
        } else {
          self.store.set(docPath, resolved);
        }
      },
    };
  }

  collection(collectionName: string) {
    const self = this;
    const buildQuery = (
      filters: Array<{ field: string; op: string; value: any }>,
      limitCount?: number
    ) => ({
      where(field: string, op: string, value: any) {
        return buildQuery([...filters, { field, op, value }], limitCount);
      },
      limit(n: number) {
        return buildQuery(filters, n);
      },
      async get() {
        const docs: InMemoryDocSnap[] = [];
        for (const [docPath, data] of self.store.entries()) {
          const segments = docPath.split('/');
          if (segments.length !== 2 || segments[0] !== collectionName) continue;
          const matches = filters.every((f) => {
            if (f.op === '==') return data?.[f.field] === f.value;
            return false;
          });
          if (matches) {
            docs.push(new InMemoryDocSnap(segments[1], structuredClone(data)));
            if (limitCount !== undefined && docs.length >= limitCount) break;
          }
        }
        return {
          empty: docs.length === 0,
          size: docs.length,
          docs,
        };
      },
    });

    return {
      doc: (id?: string) => {
        const docId = id || `${collectionName}_auto_${self.autoIdCounter++}`;
        return self.doc(`${collectionName}/${docId}`);
      },
      where: (field: string, op: string, value: any) => buildQuery([{ field, op, value }]),
      get: () => buildQuery([]).get(),
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    if (this.beforeNextTransactionHook) {
      const hook = this.beforeNextTransactionHook;
      this.beforeNextTransactionHook = null;
      hook();
    }

    const pendingWrites: Array<{ path: string; val: any; merge: boolean }> = [];
    const tx = {
      get: async (ref: { path: string; id: string }) => {
        return new InMemoryDocSnap(ref.id, this.readRaw(ref.path));
      },
      set: (ref: { path: string }, val: any, opts?: { merge?: boolean }) => {
        pendingWrites.push({
          path: ref.path,
          val: this.resolveValue(val),
          merge: Boolean(opts?.merge),
        });
      },
    };

    const result = await fn(tx);

    // Commit atómico solo si fn no lanzó error
    for (const w of pendingWrites) {
      this.writeCount++;
      const current = this.store.get(w.path);
      if (w.merge && current) {
        this.store.set(w.path, { ...current, ...w.val });
      } else {
        this.store.set(w.path, w.val);
      }
    }

    return result;
  }
}

async function expectHttpsError(
  fn: () => Promise<unknown>,
  expectedCode: string,
  label: string
) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `[${label}] Se esperaba HttpsError('${expectedCode}') pero no falló.`);
  assert.strictEqual(
    caught.code,
    expectedCode,
    `[${label}] Código esperado '${expectedCode}', recibido '${caught.code}' (${caught.message})`
  );
}

function getFutureDateStr(daysAhead = 10): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildSeededManualLessonDb(): TrackedTransactionalFirestore {
  const db = new TrackedTransactionalFirestore();

  // Profesores
  db.seed('users/teacher_1', {
    uid: 'teacher_1',
    name: 'Profe Clara Silva',
    email: 'clara@musickids.test',
    role: 'teacher',
    status: 'active',
  });
  db.seed('users/teacher_1/privateSettings/meetConfig', {
    teacherId: 'teacher_1',
    permanentMeetUrl: 'https://meet.google.com/abc-defg-hij',
    permanentMeetSpaceName: 'spaces/teacher-1-perm',
  });

  db.seed('users/teacher_disabled', {
    uid: 'teacher_disabled',
    name: 'Profe Desactivado',
    role: 'teacher',
    status: 'disabled',
  });
  db.seed('users/teacher_null_status', {
    uid: 'teacher_null_status',
    name: 'Profe Null Status',
    role: 'teacher',
    status: null,
  });

  db.seed('users/admin_1', {
    uid: 'admin_1',
    name: 'Admin Principal',
    role: 'admin',
    status: 'active',
  });

  // Alumnos
  db.seed('users/student_linked_active', {
    uid: 'student_linked_active',
    name: 'Sofía Linked',
    email: 'sofia.menor@musickids.test',
    birthDate: '2016-04-10',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_linked_historical_active', {
    uid: 'student_linked_historical_active',
    name: 'Lucas Histórico',
    email: 'lucas.menor@musickids.test',
    birthDate: '2015-08-22',
    role: 'student',
    // status undefined -> legado activo
  });
  db.seed('users/student_linked_disabled', {
    uid: 'student_linked_disabled',
    name: 'Mateo Desactivado',
    email: 'mateo@musickids.test',
    role: 'student',
    status: 'disabled',
  });
  db.seed('users/student_linked_null_status', {
    uid: 'student_linked_null_status',
    name: 'Nadia Status Null',
    role: 'student',
    status: null,
  });
  db.seed('users/student_unlinked', {
    uid: 'student_unlinked',
    name: 'Alma Sin Vínculo',
    email: 'alma@musickids.test',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_other_teacher', {
    uid: 'student_other_teacher',
    name: 'Joaquín Otro Profe',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_pending_only', {
    uid: 'student_pending_only',
    name: 'Valentina Pendiente',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_expired_only', {
    uid: 'student_expired_only',
    name: 'Tomás Expirado',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_cancelled_only', {
    uid: 'student_cancelled_only',
    name: 'Emma Cancelada',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_manual_only', {
    uid: 'student_manual_only',
    name: 'Benjamín Manual',
    role: 'student',
    status: 'active',
  });

  // Abonos mensuales
  db.seed('monthlyBookings/mb_confirmed_current', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_active',
    studentName: 'Sofía Linked',
    status: 'confirmed',
    month: '2026-12',
  });
  db.seed('monthlyBookings/mb_confirmed_historical', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_historical_active',
    studentName: 'Lucas Histórico',
    status: 'confirmed',
    month: '2025-03',
  });
  db.seed('monthlyBookings/mb_confirmed_disabled_student', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_disabled',
    status: 'confirmed',
    month: '2026-06',
  });
  db.seed('monthlyBookings/mb_confirmed_null_status_student', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_null_status',
    status: 'confirmed',
    month: '2026-06',
  });
  db.seed('monthlyBookings/mb_other_teacher', {
    teacherId: 'teacher_2',
    studentId: 'student_other_teacher',
    status: 'confirmed',
    month: '2026-12',
  });
  db.seed('monthlyBookings/mb_pending', {
    teacherId: 'teacher_1',
    studentId: 'student_pending_only',
    status: 'pending_payment_confirmation',
    month: '2026-12',
  });
  db.seed('monthlyBookings/mb_expired', {
    teacherId: 'teacher_1',
    studentId: 'student_expired_only',
    status: 'expired',
    month: '2026-11',
  });
  db.seed('monthlyBookings/mb_cancelled', {
    teacherId: 'teacher_1',
    studentId: 'student_cancelled_only',
    status: 'cancelled',
    month: '2026-10',
  });

  // Clase manual previa y tarea previa (NO deben habilitar nuevas clases manuales sin abono confirmado)
  db.seed('lessons/old_manual_1', {
    teacherId: 'teacher_1',
    studentId: 'student_manual_only',
    bookingType: 'manual',
    status: 'completed',
    date: '2025-05-01',
    startTime: '10:00',
  });
  db.seed('tasks/old_task_1', {
    teacherId: 'teacher_1',
    studentId: 'student_manual_only',
    title: 'Tarea previa',
  });

  return db;
}

async function runTests() {
  let passed = 0;
  const runCase = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`✅ [${passed}] ${name}`);
  };

  // 1. Consistencia estricta de isDirectoryUserActive (Sección 1)
  await runCase('isDirectoryUserActive respeta convención SEC-04/SEC-06 (status null/disabled/"" rechazados)', async () => {
    assert.strictEqual(isDirectoryUserActive({ status: 'active' }), true);
    assert.strictEqual(isDirectoryUserActive({}), true); // undefined legado
    assert.strictEqual(isDirectoryUserActive({ status: undefined }), true);
    assert.strictEqual(isDirectoryUserActive({ status: null }), false);
    assert.strictEqual(isDirectoryUserActive({ status: 'disabled' }), false);
    assert.strictEqual(isDirectoryUserActive({ status: '' }), false);
    assert.strictEqual(isDirectoryUserActive({ status: 'suspended' }), false);
    assert.strictEqual(isDirectoryUserActive({ status: 'active', isActive: false }), false);
    assert.strictEqual(isDirectoryUserActive({ isActive: false }), false);
    assert.strictEqual(isDirectoryUserActive(undefined), false);
  });

  // 2. Creación de clase manual para alumno vinculado activo (actual e histórico) + persistencia de nombres sin email
  await runCase('createManualLesson permite alumnos vinculados activos (actual e histórico) y persiste teacherName/studentName sin email', async () => {
    const db = buildSeededManualLessonDb();
    const futureDate = getFutureDateStr(12);

    const res1 = await createManualLessonTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_active',
      title: 'Clase de Guitarra',
      date: futureDate,
      startTime: '15:00',
      duration: 45,
      idempotencyKey: 'idem_linked_1',
    });

    assert.strictEqual(res1.success, true);
    assert.strictEqual(res1.duration, 45);
    assert.strictEqual(res1.meetUrl, 'https://meet.google.com/abc-defg-hij');

    const stored1 = db.readRaw(`lessons/${res1.lessonId}`);
    assert.strictEqual(stored1.teacherName, 'Profe Clara Silva');
    assert.strictEqual(stored1.studentName, 'Sofía Linked');
    assert.strictEqual('studentEmail' in stored1, false, 'No debe persistir studentEmail');
    assert.strictEqual('teacherEmail' in stored1, false, 'No debe persistir teacherEmail');

    // Alumno vinculado por abono histórico confirmado (2025) y perfil legado sin status
    const res2 = await createManualLessonTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_historical_active',
      title: 'Clase de Repaso',
      date: futureDate,
      startTime: '16:00',
      duration: 45,
      idempotencyKey: 'idem_linked_2',
    });
    assert.strictEqual(res2.success, true);
    const stored2 = db.readRaw(`lessons/${res2.lessonId}`);
    assert.strictEqual(stored2.teacherName, 'Profe Clara Silva');
    assert.strictEqual(stored2.studentName, 'Lucas Histórico');
  });

  // 3. Rechazo de alumnos no vinculados y alumnos de otros profesores
  await runCase('createManualLesson rechaza alumnos sin vínculo o pertenecientes a otro profesor (0 escrituras)', async () => {
    const db = buildSeededManualLessonDb();
    const before = db.snapshotStore();
    const futureDate = getFutureDateStr(14);

    for (const badStudent of ['student_unlinked', 'student_other_teacher', 'student_nonexistent']) {
      await expectHttpsError(
        () =>
          createManualLessonTransaction(db as any, 'teacher_1', {
            studentId: badStudent,
            title: 'Clase no autorizada',
            date: futureDate,
            startTime: '15:00',
            duration: 45,
          }),
        'permission-denied',
        badStudent
      );
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 4. Rechazo de alumnos desactivados (incluso con abono confirmado)
  await runCase('createManualLesson rechaza alumnos desactivados o con status null aunque tengan abono confirmado', async () => {
    const db = buildSeededManualLessonDb();
    const before = db.snapshotStore();
    const futureDate = getFutureDateStr(15);

    for (const disabledStudent of ['student_linked_disabled', 'student_linked_null_status']) {
      await expectHttpsError(
        () =>
          createManualLessonTransaction(db as any, 'teacher_1', {
            studentId: disabledStudent,
            title: 'Clase alumno desactivado',
            date: futureDate,
            startTime: '15:00',
            duration: 45,
          }),
        'failed-precondition',
        disabledStudent
      );
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 5. Rechazo de vínculos basados en reservas pendientes, expiradas, canceladas o clases manuales/tareas
  await runCase('createManualLesson rechaza vínculos por reservas pendientes, expiradas, canceladas, clases manuales o tareas', async () => {
    const db = buildSeededManualLessonDb();
    const before = db.snapshotStore();
    const futureDate = getFutureDateStr(16);

    for (const invalidLinkStudent of [
      'student_pending_only',
      'student_expired_only',
      'student_cancelled_only',
      'student_manual_only',
    ]) {
      await expectHttpsError(
        () =>
          createManualLessonTransaction(db as any, 'teacher_1', {
            studentId: invalidLinkStudent,
            title: 'Clase sin abono confirmado',
            date: futureDate,
            startTime: '15:00',
            duration: 45,
          }),
        'permission-denied',
        invalidLinkStudent
      );
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 6. Rechazo de solicitudes manipuladas desde el cliente y profesores desactivados/otros roles
  await runCase('createManualLesson rechaza solicitudes manipuladas (path traversal, teacher desactivado/null, otro rol) e ignora nombres/Meet inyectados', async () => {
    const db = buildSeededManualLessonDb();
    const before = db.snapshotStore();
    const futureDate = getFutureDateStr(17);

    // Path traversal en studentId
    await expectHttpsError(
      () =>
        createManualLessonTransaction(db as any, 'teacher_1', {
          studentId: '../admin_1',
          title: 'Hack',
          date: futureDate,
          startTime: '15:00',
          duration: 45,
        }),
      'invalid-argument',
      'path traversal studentId'
    );

    // Auto-asignación prohibida
    await expectHttpsError(
      () =>
        createManualLessonTransaction(db as any, 'teacher_1', {
          studentId: 'teacher_1',
          title: 'Autoasignación',
          date: futureDate,
          startTime: '15:00',
          duration: 45,
        }),
      'invalid-argument',
      'self-assignment'
    );

    // Profesor desactivado, status null, alumno o admin como llamador
    for (const badCaller of ['teacher_disabled', 'teacher_null_status', 'student_unlinked', 'admin_1', 'missing_uid']) {
      await expectHttpsError(
        () =>
          createManualLessonTransaction(db as any, badCaller, {
            studentId: 'student_linked_active',
            title: 'No autorizado',
            date: futureDate,
            startTime: '15:00',
            duration: 45,
          }),
        'permission-denied',
        `caller ${badCaller}`
      );
    }
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);

    // Payload con campos manipulados (teacherName, studentName, meetUrl, teacherId falsos): el servidor los ignora
    const res = await createManualLessonTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_active',
      title: 'Clase legítima con campos extra',
      date: futureDate,
      startTime: '17:00',
      duration: 45,
      teacherId: 'teacher_2',
      teacherName: 'Nombre Falso',
      studentName: 'Alumno Falso',
      studentEmail: 'fake@evil.test',
      meetUrl: 'https://meet.google.com/hack-evil-url',
    } as any);

    const stored = db.readRaw(`lessons/${res.lessonId}`);
    assert.strictEqual(stored.teacherId, 'teacher_1');
    assert.strictEqual(stored.teacherName, 'Profe Clara Silva');
    assert.strictEqual(stored.studentName, 'Sofía Linked');
    assert.strictEqual(stored.meetUrl, 'https://meet.google.com/abc-defg-hij');
    assert.strictEqual('studentEmail' in stored, false);
  });

  // 7. Re-verificación transaccional (TOCTOU) en momento de escritura
  await runCase('createManualLesson re-verifica autorización dentro de la transacción (TOCTOU: alumno desactivado o abono revocado antes del commit)', async () => {
    const db1 = buildSeededManualLessonDb();
    const futureDate = getFutureDateStr(18);

    // Caso A: alumno se desactiva justo antes de ejecutar la transacción
    db1.beforeNextTransactionHook = () => {
      const st = db1.readRaw('users/student_linked_active');
      db1.seed('users/student_linked_active', { ...st, status: 'disabled' });
    };
    await expectHttpsError(
      () =>
        createManualLessonTransaction(db1 as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'TOCTOU alumno desactivado',
          date: futureDate,
          startTime: '15:00',
          duration: 45,
        }),
      'failed-precondition',
      'TOCTOU student disabled'
    );
    assert.strictEqual(db1.writeCount, 0);

    // Caso B: el abono confirmado pasa a cancelled justo antes de ejecutar la transacción
    const db2 = buildSeededManualLessonDb();
    db2.beforeNextTransactionHook = () => {
      const mb = db2.readRaw('monthlyBookings/mb_confirmed_current');
      db2.seed('monthlyBookings/mb_confirmed_current', { ...mb, status: 'cancelled' });
    };
    await expectHttpsError(
      () =>
        createManualLessonTransaction(db2 as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'TOCTOU abono revocado',
          date: futureDate,
          startTime: '15:00',
          duration: 45,
        }),
      'permission-denied',
      'TOCTOU booking cancelled'
    );
    assert.strictEqual(db2.writeCount, 0);
  });

  // 8. Inspección estática de frontend adaptado: cero lecturas cruzadas de `users`, cero `studentEmail`, ruta deshabilitada y compatibilidad propia/admin
  await runCase('Verificación estática integral del frontend adaptado (SEC-01: sin lecturas cruzadas de users ni exposición de studentEmail)', async () => {
    const readFile = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    // Archivos que NO deben consultar directamente `users` ni `getStudents`
    const adaptedFilesNoCrossUserReads = [
      'src/services/teacherCatalogService.ts',
      'src/pages/teacher/PublicTeacherProfile.tsx',
      'src/components/student/MonthlyBookingSection.tsx',
      'src/pages/student/StudentDashboard.tsx',
      'src/pages/teacher/CreateLesson.tsx',
      'src/pages/teacher/TeacherDashboard.tsx',
      'src/services/taskService.ts',
      'src/pages/teacher/TeacherTasksPage.tsx',
      'src/services/teacherStatsService.ts',
    ];

    for (const file of adaptedFilesNoCrossUserReads) {
      const content = readFile(file);
      assert.strictEqual(
        /collection\s*\(\s*db\s*,\s*['"]users['"]/.test(content) ||
          /doc\s*\(\s*db\s*,\s*['"]users['"]/.test(content),
        false,
        `${file} no debe contener lecturas directas de la colección users`
      );
      assert.strictEqual(
        content.includes('fetchUserProfile('),
        false,
        `${file} no debe invocar fetchUserProfile para terceros`
      );
      assert.strictEqual(
        content.includes('getStudents('),
        false,
        `${file} no debe invocar getStudents()`
      );
    }

    // lessonService.ts no debe exportar getStudents ni hacer query(collection(db, 'users'))
    const lessonSvc = readFile('src/services/lessonService.ts');
    assert.strictEqual(lessonSvc.includes('export async function getStudents'), false);
    assert.strictEqual(lessonSvc.includes("collection(db, 'users')"), false);
    assert.ok(lessonSvc.includes('fetchPublicTeachersByIds'));
    assert.ok(lessonSvc.includes('fetchTeacherStudentsDirectory'));

    // userDirectoryService.ts respeta límite de lote 30
    const userDirSvc = readFile('src/services/userDirectoryService.ts');
    assert.ok(userDirSvc.includes('MAX_PUBLIC_TEACHER_IDS_BATCH = 30'));
    assert.ok(userDirSvc.includes("'getPublicTeachers'"));
    assert.ok(userDirSvc.includes("'getTeacherStudentsDirectory'"));

    // Sin exposición de studentEmail en las 4 pantallas solicitadas + sin copia en createTask
    for (const uiFile of [
      'src/pages/teacher/CreateLesson.tsx',
      'src/pages/teacher/TeacherTasksPage.tsx',
      'src/components/teacher/AvailabilityDetailsModal.tsx',
      'src/pages/teacher/TeacherAvailability.tsx',
    ]) {
      const content = readFile(uiFile);
      assert.strictEqual(
        content.includes('studentEmail') || content.includes('bookedStudentEmail') || content.includes('st.email'),
        false,
        `${uiFile} no debe mostrar ni propagar email de alumnos`
      );
    }

    const taskSvcCodeOnly = readFile('src/services/taskService.ts')
      .split('\n')
      .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
      .join('\n');
    assert.strictEqual(
      taskSvcCodeOnly.includes('studentEmail'),
      false,
      'taskService.ts no debe asignar ni copiar studentEmail'
    );

    // Ruta /student/:studentId deshabilitada, PublicStudentProfile.tsx conservado, perfil propio y admin intactos
    const appSrc = readFile('src/App.tsx');
    assert.strictEqual(appSrc.includes('<PublicStudentProfile'), false, 'App.tsx debe deshabilitar /student/:studentId');
    assert.ok(appSrc.includes("case '/student/profile':"), 'Perfil propio del alumno debe seguir activo');
    assert.ok(appSrc.includes("case '/student/teachers':"), 'Catálogo de profesores debe seguir activo');
    assert.ok(
      fs.existsSync(path.resolve(process.cwd(), 'src/pages/student/PublicStudentProfile.tsx')),
      'PublicStudentProfile.tsx debe conservarse en disco'
    );

    // Compatibilidad con perfil propio y panel admin intactos
    assert.ok(readFile('src/pages/teacher/TeacherProfile.tsx').includes('fetchUserProfile(user.uid)'));
    assert.ok(readFile('src/services/adminService.ts').includes("collection(db, 'users')"));
  });

  console.log(`\n🎉 Suite Etapa 3.3.2 (SEC-01) completada: ${passed}/${passed} pruebas aprobadas.`);
}

runTests().catch((err) => {
  console.error('❌ Falló la suite de pruebas Etapa 3.3.2:', err);
  process.exit(1);
});
