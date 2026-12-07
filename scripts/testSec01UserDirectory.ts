/**
 * Suite de pruebas locales con mocks — Etapa 3.3.1 (SEC-01)
 *
 * Ejecuta el código real del servicio backend (`functions/src/userDirectoryService.ts`):
 * - `getPublicTeachersService`
 * - `getTeacherStudentsDirectoryService`
 *
 * Utiliza un doble en memoria (`TrackedReadOnlyFirestore`) con auditoría de:
 * - Cero escrituras y cero eliminaciones en Firestore.
 * - Cero lecturas globales de `users` ni escaneos de `lessons`/`tasks`.
 * - Cero lecturas de `users/{studentId}` para alumnos no vinculados.
 * - Verificación estática de `functions/src/index.ts`.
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
  console.log(
    'ℹ️  functions/node_modules no instalado: usando shim local en memoria para firebase-admin / firebase-functions.'
  );
}

const {
  MAX_PUBLIC_TEACHER_IDS_BATCH,
  getPublicTeachersService,
  getTeacherStudentsDirectoryService,
} = localRequire('../functions/src/userDirectoryService') as typeof import('../functions/src/userDirectoryService');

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

class TrackedReadOnlyFirestore {
  private store = new Map<string, any>();
  public writeCount = 0;
  public deleteCount = 0;
  public docReads: string[] = [];
  public collectionQueries: Array<{
    collection: string;
    filters: Array<{ field: string; op: string; value: any }>;
  }> = [];

  seed(docPath: string, data: any) {
    this.store.set(docPath, structuredClone(data));
  }

  snapshotStore(): string {
    const entries = Array.from(this.store.entries()).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(entries);
  }

  resetMetrics() {
    this.writeCount = 0;
    this.deleteCount = 0;
    this.docReads = [];
    this.collectionQueries = [];
  }

  doc(docPath: string) {
    const self = this;
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      path: docPath,
      id,
      async get() {
        self.docReads.push(docPath);
        const val = self.store.get(docPath);
        return new InMemoryDocSnap(id, val !== undefined ? structuredClone(val) : undefined);
      },
      async set() {
        self.writeCount++;
        throw new Error('Escritura inesperada en servicio de solo lectura.');
      },
      async update() {
        self.writeCount++;
        throw new Error('Actualización inesperada en servicio de solo lectura.');
      },
      async delete() {
        self.deleteCount++;
        throw new Error('Eliminación inesperada en servicio de solo lectura.');
      },
    };
  }

  collection(collectionName: string) {
    const self = this;
    const buildQuery = (filters: Array<{ field: string; op: string; value: any }>) => ({
      where(field: string, op: string, value: any) {
        return buildQuery([...filters, { field, op, value }]);
      },
      async get() {
        self.collectionQueries.push({ collection: collectionName, filters: [...filters] });
        const docs: InMemoryDocSnap[] = [];
        for (const [docPath, data] of self.store.entries()) {
          const segments = docPath.split('/');
          if (segments.length !== 2 || segments[0] !== collectionName) continue;
          const matches = filters.every((f) => {
            if (f.op === '==') return data?.[f.field] === f.value;
            if (f.op === 'in') return Array.isArray(f.value) && f.value.includes(data?.[f.field]);
            return false;
          });
          if (matches) {
            docs.push(new InMemoryDocSnap(segments[1], structuredClone(data)));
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
      doc: (id?: string) => self.doc(`${collectionName}/${id || 'auto_id'}`),
      where: (field: string, op: string, value: any) => buildQuery([{ field, op, value }]),
      get: () => buildQuery([]).get(),
    };
  }

  async runTransaction() {
    this.writeCount++;
    throw new Error('Transacción inesperada en servicio de solo lectura.');
  }
}

const FORBIDDEN_PRIVATE_KEYS = new Set([
  'email',
  'studentEmail',
  'teacherEmail',
  'birthDate',
  'authProvider',
  'status',
  'isActive',
  'role',
  'bankDetails',
  'cbuCvu',
  'alias',
  'accountHolder',
  'bankName',
  'permanentMeetUrl',
  'permanentMeetSpaceName',
  'googleRefreshToken',
  'meetConfig',
  'privateNotes',
  'age',
  'secret',
]);

function assertNoForbiddenKeysDeep(value: unknown, pathLabel: string) {
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoForbiddenKeysDeep(item, `${pathLabel}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assert.strictEqual(
      FORBIDDEN_PRIVATE_KEYS.has(k),
      false,
      `Campo privado filtrado indebidamente en ${pathLabel}.${k}`
    );
    assertNoForbiddenKeysDeep(v, `${pathLabel}.${k}`);
  }
}

async function expectHttpsError(
  fn: () => Promise<unknown>,
  expectedCode: string,
  contextLabel: string
) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `[${contextLabel}] Se esperaba HttpsError('${expectedCode}') pero no falló.`);
  assert.strictEqual(
    caught.code,
    expectedCode,
    `[${contextLabel}] Código esperado '${expectedCode}', recibido '${caught.code}' (${caught.message})`
  );
}

function buildSeededDb(): TrackedReadOnlyFirestore {
  const db = new TrackedReadOnlyFirestore();

  // Profesores
  db.seed('users/teacher_1', {
    uid: 'teacher_1',
    name: 'Carlos Méndez',
    email: 'carlos.privado@musickids.test',
    birthDate: '1988-04-12',
    role: 'teacher',
    status: 'active',
    authProvider: 'google',
    photoURL: 'https://cdn.example.com/carlos.jpg',
    instruments: ['guitar', 'ukulele', 'guitar', 42, { secret: 'nope' }, '   '],
    education: 'Conservatorio Nacional de Música',
    bio: 'Docente de guitarra infantil con 10 años de experiencia.',
    singleLessonPrice: 12000,
    monthlyPlans: [
      {
        id: 'weekly_2',
        lessonsPerWeek: 2,
        lessonsPerMonth: 8,
        price: 78000,
        active: true,
        email: 'nested-leak@musickids.test',
        birthDate: '1988-04-12',
        bankDetails: { cbuCvu: '0000003100099999999999' },
      },
      {
        classesPerWeek: 1,
        price: 42000,
        active: true,
        secret: 'nested-secret',
      },
      {
        id: 'weekly_3',
        lessonsPerWeek: 3,
        lessonsPerMonth: 12,
        price: null,
        active: false,
      },
      {
        id: 'weekly_99',
        lessonsPerWeek: 99,
        price: 1000,
        active: true,
      },
    ],
    bankDetails: {
      alias: 'carlos.musica.mp',
      cbuCvu: '0000003100012345678901',
      accountHolder: 'Carlos Méndez',
    },
    permanentMeetUrl: 'https://meet.google.com/abc-defg-hij',
    permanentMeetSpaceName: 'spaces/secret-space-1',
    googleRefreshToken: '1//refresh-secret-token',
    privateNotes: 'Nota interna confidencial',
  });

  // Profesor activo legado (sin campo `status`, siguiendo convención del proyecto)
  db.seed('users/teacher_legacy', {
    uid: 'teacher_legacy',
    name: 'Ana Beltrán',
    email: 'ana.privado@musickids.test',
    birthDate: '1991-09-20',
    role: 'teacher',
    authProvider: 'email',
    photoURL: null,
    instruments: ['vocal', 'solfege'],
    education: 'Licenciatura en Canto',
    bio: 'Clases de canto y audioperceptiva.',
    singleLessonPrice: 15000,
    monthlyPlans: [],
  });

  // Profesor sin alumnos vinculados
  db.seed('users/teacher_empty', {
    uid: 'teacher_empty',
    name: 'Diego Sin Alumnos',
    email: 'diego@musickids.test',
    birthDate: '1990-01-01',
    role: 'teacher',
    status: 'active',
  });

  // Profesor desactivado por status: 'disabled'
  db.seed('users/teacher_disabled', {
    uid: 'teacher_disabled',
    name: 'Profesor Desactivado',
    email: 'disabled.teacher@musickids.test',
    birthDate: '1980-05-05',
    role: 'teacher',
    status: 'disabled',
    bio: 'No debe aparecer en catálogo.',
  });

  // Profesor desactivado por isActive: false
  db.seed('users/teacher_inactive_flag', {
    uid: 'teacher_inactive_flag',
    name: 'Profesor Inactivo Flag',
    email: 'inactive.teacher@musickids.test',
    role: 'teacher',
    status: 'active',
    isActive: false,
  });

  // Administrador activo
  db.seed('users/admin_1', {
    uid: 'admin_1',
    name: 'Admin Principal',
    email: 'admin@musickids.test',
    birthDate: '1985-02-14',
    role: 'admin',
    status: 'active',
  });

  // Alumnos (menores de edad con PII sensible)
  db.seed('users/student_active_confirmed', {
    uid: 'student_active_confirmed',
    name: 'Sofía Gómez',
    email: 'sofia.menor@musickids.test',
    birthDate: '2016-06-15',
    bio: 'Me gusta el ukelele.',
    photoURL: 'https://cdn.example.com/sofia.jpg',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_historical_confirmed_active', {
    uid: 'student_historical_confirmed_active',
    name: 'Lucas Fernández',
    email: 'lucas.menor@musickids.test',
    birthDate: '2015-11-03',
    bio: 'Alumno histórico de 2025.',
    photoURL: 'https://cdn.example.com/lucas.jpg',
    role: 'student',
    // Sin status (legado activo)
  });

  db.seed('users/student_disabled_confirmed', {
    uid: 'student_disabled_confirmed',
    name: 'Mateo Desactivado',
    email: 'mateo.menor@musickids.test',
    birthDate: '2014-03-22',
    bio: 'Cuenta desactivada posteriormente.',
    photoURL: 'https://cdn.example.com/mateo.jpg',
    role: 'student',
    status: 'disabled',
  });

  db.seed('users/student_disabled_caller', {
    uid: 'student_disabled_caller',
    name: 'Alumno Bloqueado',
    email: 'bloqueado@musickids.test',
    birthDate: '2016-01-01',
    role: 'student',
    status: 'disabled',
  });

  db.seed('users/student_pending_only', {
    uid: 'student_pending_only',
    name: 'Valentina Pendiente',
    email: 'valentina@musickids.test',
    birthDate: '2017-01-10',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_expired_only', {
    uid: 'student_expired_only',
    name: 'Tomás Expirado',
    email: 'tomas@musickids.test',
    birthDate: '2016-08-09',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_cancelled_only', {
    uid: 'student_cancelled_only',
    name: 'Emma Cancelada',
    email: 'emma@musickids.test',
    birthDate: '2015-05-19',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_manual_lesson_only', {
    uid: 'student_manual_lesson_only',
    name: 'Benjamín Manual',
    email: 'benjamin@musickids.test',
    birthDate: '2016-02-28',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_task_only', {
    uid: 'student_task_only',
    name: 'Mía Tarea',
    email: 'mia@musickids.test',
    birthDate: '2017-07-07',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_other_teacher', {
    uid: 'student_other_teacher',
    name: 'Joaquín Otro Profe',
    email: 'joaquin@musickids.test',
    birthDate: '2015-12-12',
    role: 'student',
    status: 'active',
  });

  db.seed('users/student_unlinked_global', {
    uid: 'student_unlinked_global',
    name: 'Alma Sin Vínculo',
    email: 'alma@musickids.test',
    birthDate: '2018-03-03',
    role: 'student',
    status: 'active',
  });

  // Abonos mensuales (monthlyBookings)
  // 1) Abono actual confirmado para teacher_1 + student_active_confirmed (duplicado en 2 meses)
  db.seed('monthlyBookings/mb_t1_sofia_1', {
    teacherId: 'teacher_1',
    studentId: 'student_active_confirmed',
    studentName: 'Sofía Gómez',
    studentEmail: 'sofia.menor@musickids.test',
    month: '2026-11',
    status: 'confirmed',
    confirmedAt: '2026-11-01T12:00:00.000Z',
  });
  db.seed('monthlyBookings/mb_t1_sofia_2', {
    teacherId: 'teacher_1',
    studentId: 'student_active_confirmed',
    studentName: 'Sofía Gómez',
    month: '2026-12',
    status: 'confirmed',
    confirmedAt: '2026-12-01T12:00:00.000Z',
  });

  // 2) Abono histórico confirmado de 2025 para teacher_1 + student_historical_confirmed_active
  db.seed('monthlyBookings/mb_t1_lucas_hist', {
    teacherId: 'teacher_1',
    studentId: 'student_historical_confirmed_active',
    studentName: 'Lucas Histórico',
    month: '2025-04',
    status: 'confirmed',
    confirmedAt: '2025-04-02T10:00:00.000Z',
  });

  // 3) Abono histórico confirmado para alumno posteriormente desactivado
  db.seed('monthlyBookings/mb_t1_mateo_disabled', {
    teacherId: 'teacher_1',
    studentId: 'student_disabled_confirmed',
    studentName: 'Mateo Desactivado',
    month: '2026-03',
    status: 'confirmed',
    confirmedAt: '2026-03-01T10:00:00.000Z',
  });

  // 4) Abono histórico confirmado cuyo documento en `users` ya no existe
  db.seed('monthlyBookings/mb_t1_deleted_student', {
    teacherId: 'teacher_1',
    studentId: 'student_deleted_historical',
    studentName: 'Martina Histórica Eliminada',
    month: '2025-06',
    status: 'confirmed',
    confirmedAt: '2025-06-05T10:00:00.000Z',
  });

  // 5) Reservas NO confirmadas con teacher_1 (NO generan vínculo válido)
  db.seed('monthlyBookings/mb_t1_pending_1', {
    teacherId: 'teacher_1',
    studentId: 'student_pending_only',
    studentName: 'Valentina Pendiente',
    month: '2026-12',
    status: 'pending_payment_confirmation',
  });
  db.seed('monthlyBookings/mb_t1_pending_legacy', {
    teacherId: 'teacher_1',
    studentId: 'student_pending_only',
    studentName: 'Valentina Pendiente',
    month: '2026-11',
    status: 'pending_payment',
  });
  db.seed('monthlyBookings/mb_t1_expired', {
    teacherId: 'teacher_1',
    studentId: 'student_expired_only',
    studentName: 'Tomás Expirado',
    month: '2026-11',
    status: 'expired',
  });
  db.seed('monthlyBookings/mb_t1_cancelled', {
    teacherId: 'teacher_1',
    studentId: 'student_cancelled_only',
    studentName: 'Emma Cancelada',
    month: '2026-10',
    status: 'cancelled',
  });

  // 6) Abono confirmado de OTRO profesor (teacher_legacy)
  db.seed('monthlyBookings/mb_other_teacher', {
    teacherId: 'teacher_legacy',
    studentId: 'student_other_teacher',
    studentName: 'Joaquín Otro Profe',
    month: '2026-12',
    status: 'confirmed',
  });

  // 7) Clase manual unilateral en `lessons` (NO debe generar vínculo)
  db.seed('lessons/manual_lesson_1', {
    teacherId: 'teacher_1',
    studentId: 'student_manual_lesson_only',
    bookingType: 'manual',
    status: 'scheduled',
  });

  // 8) Tarea asignada unilateralmente en `tasks` (NO debe generar vínculo)
  db.seed('tasks/task_1', {
    teacherId: 'teacher_1',
    studentId: 'student_task_only',
    studentName: 'Mía Tarea',
    title: 'Escala de Do Mayor',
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

  // 1. Rechazo de usuarios no autenticados
  await runCase('Rechaza usuarios no autenticados en ambas funciones', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    await expectHttpsError(() => getPublicTeachersService(db as any, ''), 'unauthenticated', 'publicTeachers empty uid');
    await expectHttpsError(() => getPublicTeachersService(db as any, '   '), 'unauthenticated', 'publicTeachers blank uid');
    await expectHttpsError(
      () => getTeacherStudentsDirectoryService(db as any, ''),
      'unauthenticated',
      'studentsDir empty uid'
    );
    await expectHttpsError(
      () => getTeacherStudentsDirectoryService(db as any, '../etc'),
      'unauthenticated',
      'studentsDir traversal uid'
    );

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 2. Rechazo de perfiles inexistentes y cuentas desactivadas
  await runCase('Rechaza perfiles inexistentes y cuentas desactivadas en ambas funciones', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    for (const uid of ['nonexistent_uid', 'student_disabled_caller', 'teacher_disabled', 'teacher_inactive_flag']) {
      await expectHttpsError(
        () => getPublicTeachersService(db as any, uid, {}),
        'permission-denied',
        `getPublicTeachers(${uid})`
      );
      await expectHttpsError(
        () => getTeacherStudentsDirectoryService(db as any, uid, {}),
        'permission-denied',
        `getTeacherStudentsDirectory(${uid})`
      );
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 3. Acceso correcto al catálogo de profesores activos y exclusión de alumnos/admins/desactivados
  await runCase('Catálogo de profesores devuelve solo profesores activos ordenados y excluye alumnos, admins y desactivados', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    for (const callerUid of ['student_active_confirmed', 'student_historical_confirmed_active', 'teacher_1', 'admin_1']) {
      db.resetMetrics();
      const res = await getPublicTeachersService(db as any, callerUid);
      assert.strictEqual(res.mode, 'catalog');
      assert.strictEqual(res.teacher, null);
      assert.deepStrictEqual(
        res.teachers.map((t) => t.uid),
        ['teacher_legacy', 'teacher_1', 'teacher_empty'],
        `Orden alfabético esperado (Ana, Carlos, Diego) para caller ${callerUid}`
      );
      // Verificar que solo consultó users con role == 'teacher' (sin escanear alumnos/admins)
      assert.strictEqual(db.collectionQueries.length, 1);
      assert.strictEqual(db.collectionQueries[0].collection, 'users');
      assert.deepStrictEqual(db.collectionQueries[0].filters, [
        { field: 'role', op: '==', value: 'teacher' },
      ]);
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.deleteCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 4. Exclusión de alumnos, admins y profesores desactivados en consultas individuales y por lote
  await runCase('getPublicTeachers (single y batch) excluye alumnos, admins y profesores desactivados sin revelar existencia', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    for (const targetId of ['student_active_confirmed', 'admin_1', 'teacher_disabled', 'teacher_inactive_flag', 'does_not_exist']) {
      const singleRes = await getPublicTeachersService(db as any, 'student_active_confirmed', {
        teacherId: targetId,
      });
      assert.deepStrictEqual(singleRes, { mode: 'single', teacher: null, teachers: [] });
    }

    const validSingle = await getPublicTeachersService(db as any, 'student_active_confirmed', {
      teacherId: 'teacher_1',
    });
    assert.strictEqual(validSingle.mode, 'single');
    assert.ok(validSingle.teacher);
    assert.strictEqual(validSingle.teacher!.uid, 'teacher_1');
    assert.strictEqual(validSingle.teachers.length, 1);

    const batchRes = await getPublicTeachersService(db as any, 'student_active_confirmed', {
      teacherIds: [
        'teacher_1',
        'teacher_1', // duplicado
        'teacher_legacy',
        'student_active_confirmed',
        'admin_1',
        'teacher_disabled',
        'nonexistent_id',
      ],
    });
    assert.strictEqual(batchRes.mode, 'batch');
    assert.strictEqual(batchRes.teacher, null);
    assert.deepStrictEqual(
      batchRes.teachers.map((t) => t.uid),
      ['teacher_legacy', 'teacher_1']
    );

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 5. Proyección estricta por lista blanca y cero filtración de PII (incluso en estructuras anidadas)
  await runCase('Ausencia total de email, birthDate y campos privados en getPublicTeachers (incluyendo monthlyPlans e instruments)', async () => {
    const db = buildSeededDb();
    const res = await getPublicTeachersService(db as any, 'student_active_confirmed', {
      teacherId: 'teacher_1',
    });
    assert.ok(res.teacher);
    const teacher = res.teacher!;

    // Exactamente 8 claves permitidas
    assert.deepStrictEqual(Object.keys(teacher).sort(), [
      'bio',
      'education',
      'instruments',
      'monthlyPlans',
      'name',
      'photoURL',
      'singleLessonPrice',
      'uid',
    ]);

    // Sanitización de instruments (elimina duplicados, números, objetos y espacios vacíos)
    assert.deepStrictEqual(teacher.instruments, ['guitar', 'ukulele']);

    // Sanitización y ordenamiento de monthlyPlans (exactamente 5 claves por plan; filtra weekly_99)
    assert.strictEqual(teacher.monthlyPlans.length, 3);
    for (const plan of teacher.monthlyPlans) {
      assert.deepStrictEqual(Object.keys(plan).sort(), [
        'active',
        'id',
        'lessonsPerMonth',
        'lessonsPerWeek',
        'price',
      ]);
    }
    assert.deepStrictEqual(teacher.monthlyPlans, [
      { id: 'weekly_1', lessonsPerWeek: 1, lessonsPerMonth: 4, price: 42000, active: true },
      { id: 'weekly_2', lessonsPerWeek: 2, lessonsPerMonth: 8, price: 78000, active: true },
      { id: 'weekly_3', lessonsPerWeek: 3, lessonsPerMonth: 12, price: null, active: false },
    ]);

    // Revisión profunda de claves y valores sensibles en toda la respuesta
    assertNoForbiddenKeysDeep(res, 'getPublicTeachersResponse');
    const serialized = JSON.stringify(res);
    for (const secretValue of [
      'carlos.privado@musickids.test',
      'nested-leak@musickids.test',
      '1988-04-12',
      'carlos.musica.mp',
      '0000003100012345678901',
      '0000003100099999999999',
      'meet.google.com',
      'secret-space-1',
      'refresh-secret-token',
      'Nota interna confidencial',
      'nested-secret',
    ]) {
      assert.strictEqual(
        serialized.includes(secretValue),
        false,
        `Valor sensible filtrado en respuesta: ${secretValue}`
      );
    }
  });

  // 6. Rechazo de identificadores inválidos, tipos incorrectos y lotes excesivos
  await runCase('Rechaza identificadores inválidos, payloads malformados y lotes que exceden el límite', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    // Payloads malformados
    await expectHttpsError(
      () => getPublicTeachersService(db as any, 'student_active_confirmed', 'invalid' as any),
      'invalid-argument',
      'non-object payload'
    );
    await expectHttpsError(
      () => getPublicTeachersService(db as any, 'student_active_confirmed', [] as any),
      'invalid-argument',
      'array payload'
    );
    await expectHttpsError(
      () =>
        getPublicTeachersService(db as any, 'student_active_confirmed', {
          teacherId: 'teacher_1',
          teacherIds: ['teacher_1'],
        }),
      'invalid-argument',
      'both teacherId and teacherIds'
    );

    // Identificadores inválidos en teacherId
    for (const badId of ['', '   ', '../admin', 'users/teacher_1', '.', '..', 'a'.repeat(201), 'bad\nid', 123]) {
      await expectHttpsError(
        () => getPublicTeachersService(db as any, 'student_active_confirmed', { teacherId: badId as any }),
        'invalid-argument',
        `bad teacherId: ${String(badId)}`
      );
    }

    // teacherIds inválido o excedido (> MAX_PUBLIC_TEACHER_IDS_BATCH)
    await expectHttpsError(
      () => getPublicTeachersService(db as any, 'student_active_confirmed', { teacherIds: 'teacher_1' as any }),
      'invalid-argument',
      'teacherIds non-array'
    );
    await expectHttpsError(
      () =>
        getPublicTeachersService(db as any, 'student_active_confirmed', {
          teacherIds: ['teacher_1', '../evil'],
        }),
      'invalid-argument',
      'teacherIds invalid element'
    );
    const oversizedBatch = Array.from({ length: MAX_PUBLIC_TEACHER_IDS_BATCH + 1 }, (_, i) => `t_${i}`);
    await expectHttpsError(
      () => getPublicTeachersService(db as any, 'student_active_confirmed', { teacherIds: oversizedBatch }),
      'invalid-argument',
      'oversized teacherIds batch'
    );

    // Identificadores inválidos en getTeacherStudentsDirectory
    await expectHttpsError(
      () => getTeacherStudentsDirectoryService(db as any, 'teacher_1', 'bad' as any),
      'invalid-argument',
      'studentsDir non-object payload'
    );
    for (const badStudentId of ['', '   ', 'users/s1', '../s1', '..', 999]) {
      await expectHttpsError(
        () => getTeacherStudentsDirectoryService(db as any, 'teacher_1', { studentId: badStudentId as any }),
        'invalid-argument',
        `bad studentId: ${String(badStudentId)}`
      );
    }

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 7. Rechazo de alumnos y administradores en getTeacherStudentsDirectory
  await runCase('Rechaza alumnos y administradores en getTeacherStudentsDirectory', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    await expectHttpsError(
      () => getTeacherStudentsDirectoryService(db as any, 'student_active_confirmed'),
      'permission-denied',
      'student caller'
    );
    await expectHttpsError(
      () => getTeacherStudentsDirectoryService(db as any, 'admin_1'),
      'permission-denied',
      'admin caller'
    );

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 8. Profesor sin alumnos vinculados -> lista vacía y sin escaneo global de users
  await runCase('Profesor sin alumnos vinculados recibe listas vacías sin consultar directorio global de alumnos', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    const res = await getTeacherStudentsDirectoryService(db as any, 'teacher_empty');
    assert.deepStrictEqual(res, { activeStudents: [], historicalStudents: [] });

    // Solo leyó su propio perfil en `users` y consultó `monthlyBookings` filtrando por su teacherId
    assert.deepStrictEqual(db.docReads, ['users/teacher_empty']);
    assert.strictEqual(db.collectionQueries.length, 1);
    assert.strictEqual(db.collectionQueries[0].collection, 'monthlyBookings');
    assert.deepStrictEqual(db.collectionQueries[0].filters, [
      { field: 'teacherId', op: '==', value: 'teacher_empty' },
    ]);

    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 9. Profesor con abonos confirmados: únicamente sus alumnos vinculados (activos vs históricos) y cero PII
  await runCase('Profesor con abonos confirmados recibe solo sus alumnos vinculados, separa activos/históricos y no filtra PII', async () => {
    const db = buildSeededDb();
    const before = db.snapshotStore();

    const res = await getTeacherStudentsDirectoryService(db as any, 'teacher_1');

    // Activos elegibles para nuevas clases manuales y tareas (actual + histórico 2025, sin duplicados)
    assert.deepStrictEqual(res.activeStudents, [
      { uid: 'student_historical_confirmed_active', name: 'Lucas Fernández' },
      { uid: 'student_active_confirmed', name: 'Sofía Gómez' },
    ]);

    // Históricos (desactivado + perfil eliminado): solo nombre para historial, NO en activeStudents
    assert.deepStrictEqual(res.historicalStudents, [
      { uid: 'student_deleted_historical', name: 'Martina Histórica Eliminada' },
      { uid: 'student_disabled_confirmed', name: 'Mateo Desactivado' },
    ]);

    // Verificar proyección estricta de 2 claves { uid, name } y cero PII
    for (const st of [...res.activeStudents, ...res.historicalStudents]) {
      assert.deepStrictEqual(Object.keys(st).sort(), ['name', 'uid']);
    }
    assertNoForbiddenKeysDeep(res, 'getTeacherStudentsDirectoryResponse');

    const serialized = JSON.stringify(res);
    for (const forbidden of [
      'sofia.menor@musickids.test',
      'lucas.menor@musickids.test',
      'mateo.menor@musickids.test',
      '2016-06-15',
      '2015-11-03',
      '2014-03-22',
      'Me gusta el ukelele',
      'cdn.example.com',
      // Excluidos: otros profesores, pendientes, expirados, cancelados, manuales, tareas, globales
      'student_other_teacher',
      'student_pending_only',
      'student_expired_only',
      'student_cancelled_only',
      'student_manual_lesson_only',
      'student_task_only',
      'student_unlinked_global',
    ]) {
      assert.strictEqual(
        serialized.includes(forbidden),
        false,
        `Dato o alumno excluido apareció en respuesta: ${forbidden}`
      );
    }

    // Verificar que jamás se consultaron las colecciones `lessons`, `tasks` ni `users` (query global)
    assert.strictEqual(db.collectionQueries.length, 1);
    assert.strictEqual(db.collectionQueries[0].collection, 'monthlyBookings');
    assert.strictEqual(db.writeCount, 0);
    assert.strictEqual(db.snapshotStore(), before);
  });

  // 10. Ignora teacherId, studentIds o relaciones enviadas por el cliente (sin spoofing)
  await runCase('Ignora teacherId y listas de alumnos provistas por el cliente (usa exclusivamente request.auth.uid)', async () => {
    const db = buildSeededDb();

    const spoofedRes = await getTeacherStudentsDirectoryService(
      db as any,
      'teacher_empty',
      {
        teacherId: 'teacher_1',
        studentIds: ['student_active_confirmed', 'student_unlinked_global'],
        includeAll: true,
      } as any
    );

    assert.deepStrictEqual(spoofedRes, { activeStudents: [], historicalStudents: [] });
    // Jamás leyó `users/student_active_confirmed` ni `users/student_unlinked_global`
    assert.deepStrictEqual(db.docReads, ['users/teacher_empty']);
  });

  // 11. Consulta individual por studentId no permite descubrir existencia de alumnos no vinculados
  await runCase('Consulta individual por studentId no revela existencia de alumnos no vinculados ni lee sus perfiles', async () => {
    const db = buildSeededDb();

    const unlinkedCandidates = [
      'student_unlinked_global',
      'student_other_teacher',
      'student_pending_only',
      'student_expired_only',
      'student_cancelled_only',
      'student_manual_lesson_only',
      'student_task_only',
      'admin_1',
      'completely_nonexistent_uid',
    ];

    for (const candidateId of unlinkedCandidates) {
      db.resetMetrics();
      const res = await getTeacherStudentsDirectoryService(db as any, 'teacher_1', {
        studentId: candidateId,
      });
      assert.deepStrictEqual(res, { activeStudents: [], historicalStudents: [] });
      // Nunca debe intentar leer `users/${candidateId}`
      assert.strictEqual(
        db.docReads.includes(`users/${candidateId}`),
        false,
        `No debía leer users/${candidateId} para alumno no vinculado`
      );
    }

    // Consulta individual de alumno vinculado activo -> solo en activeStudents
    db.resetMetrics();
    const activeRes = await getTeacherStudentsDirectoryService(db as any, 'teacher_1', {
      studentId: 'student_active_confirmed',
    });
    assert.deepStrictEqual(activeRes, {
      activeStudents: [{ uid: 'student_active_confirmed', name: 'Sofía Gómez' }],
      historicalStudents: [],
    });

    // Consulta individual de alumno vinculado desactivado -> solo en historicalStudents
    db.resetMetrics();
    const disabledRes = await getTeacherStudentsDirectoryService(db as any, 'teacher_1', {
      studentId: 'student_disabled_confirmed',
    });
    assert.deepStrictEqual(disabledRes, {
      activeStudents: [],
      historicalStudents: [{ uid: 'student_disabled_confirmed', name: 'Mateo Desactivado' }],
    });
  });

  // 12. Verificación estática de exports y seguridad en functions/src/index.ts
  await runCase('Verificación estática de getPublicTeachers y getTeacherStudentsDirectory en functions/src/index.ts', async () => {
    const indexSrc = fs.readFileSync(path.resolve(process.cwd(), 'functions/src/index.ts'), 'utf8');

    const pubIdx = indexSrc.indexOf('export const getPublicTeachers = onCall(');
    const dirIdx = indexSrc.indexOf('export const getTeacherStudentsDirectory = onCall(');
    assert.ok(pubIdx > 0, 'getPublicTeachers debe estar exportada en functions/src/index.ts');
    assert.ok(dirIdx > 0, 'getTeacherStudentsDirectory debe estar exportada en functions/src/index.ts');

    const pubBlock = indexSrc.slice(pubIdx, dirIdx);
    const dirBlock = indexSrc.slice(dirIdx);

    for (const [label, block] of [
      ['getPublicTeachers', pubBlock],
      ['getTeacherStudentsDirectory', dirBlock],
    ]) {
      assert.ok(block.includes("region: 'us-central1'"), `${label} debe usar region us-central1`);
      assert.ok(block.includes('!request.auth || !request.auth.uid'), `${label} debe exigir autenticación`);
      assert.strictEqual(
        block.includes('err?.message') || block.includes('err.message'),
        false,
        `${label} no debe exponer mensajes internos de excepciones`
      );
    }
  });

  console.log(`\n🎉 Suite SEC-01 completada: ${passed}/${passed} pruebas aprobadas (0 escrituras en Firestore).`);
}

runTests().catch((err) => {
  console.error('❌ Falló la suite de pruebas SEC-01:', err);
  process.exit(1);
});
