/**
 * Suite de pruebas locales — ETAPA 3.3.3 (Finalización de SEC-01):
 * - Creación segura de tareas vía `createTaskTransaction` (`functions/src/taskService.ts`).
 * - Idempotencia ante reintentos / doble envío y protección contra colisión de `taskId`.
 * - Protección TOCTOU dentro de `db.runTransaction`.
 * - Rechazo de usuarios no autenticados, alumnos, administradores, cuentas desactivadas,
 *   alumnos no vinculados, vínculos inválidos y payloads manipulados.
 * - Resolución de nombres exclusivamente en servidor y ausencia de `studentEmail`/`teacherEmail`.
 * - Compatibilidad de formato de `taskId` con `storage.rules` y `notificationStates`.
 * - Auditoría estática final de SEC-01 en `src/`, `functions/src/`, `firestore.rules` y `storage.rules`.
 *
 * IMPORTANTE: Ejecuta contra un mock en memoria de Firestore + inspección estática de código.
 * NO sustituye Firebase Emulator Suite ni pruebas manuales post-despliegue.
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Module from 'node:module';

// ==================== SHIM LOCAL DE FIREBASE-ADMIN / FIREBASE-FUNCTIONS ====================
class LocalHttpsError extends Error {
  public readonly code: string;
  public readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpsError';
    this.code = code;
    this.details = details;
  }
}

class LocalTimestamp {
  private readonly date: Date;

  constructor(date: Date) {
    this.date = new Date(date.getTime());
  }

  toDate(): Date {
    return new Date(this.date.getTime());
  }

  toMillis(): number {
    return this.date.getTime();
  }

  static fromDate(d: Date): LocalTimestamp {
    return new LocalTimestamp(d);
  }

  static fromMillis(ms: number): LocalTimestamp {
    return new LocalTimestamp(new Date(ms));
  }

  static now(): LocalTimestamp {
    return new LocalTimestamp(new Date());
  }
}

const SERVER_TIMESTAMP_SENTINEL = { _sentinel: 'FieldValue.serverTimestamp' };

const originalModuleLoad = (Module as any)._load;
let usingLocalFirebaseShim = false;

(Module as any)._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'firebase-functions/v2/https') {
    usingLocalFirebaseShim = true;
    return {
      HttpsError: LocalHttpsError,
      onCall: (_opts: unknown, handler: unknown) => handler,
    };
  }
  if (request === 'firebase-admin') {
    usingLocalFirebaseShim = true;
    const firestoreFn = Object.assign(() => ({}), {
      Timestamp: LocalTimestamp,
      FieldValue: {
        serverTimestamp: () => SERVER_TIMESTAMP_SENTINEL,
      },
    });
    return {
      firestore: firestoreFn,
      apps: [{}],
      initializeApp: () => ({}),
    };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

// ==================== MOCK TRANSACCIONAL DE FIRESTORE EN MEMORIA ====================
type StoredDoc = Record<string, any>;

class InMemoryFirestore {
  private store = new Map<string, StoredDoc>();
  private autoIdCounter = 1;
  public writeCount = 0;
  public beforeTransactionHook: (() => void) | null = null;

  seed(docPath: string, data: StoredDoc) {
    this.store.set(docPath, this.clone(data));
  }

  getRaw(docPath: string): StoredDoc | undefined {
    const val = this.store.get(docPath);
    return val ? this.clone(val) : undefined;
  }

  deleteRaw(docPath: string) {
    this.store.delete(docPath);
  }

  listCollection(collectionPath: string): Array<{ id: string; data: StoredDoc }> {
    const prefix = `${collectionPath}/`;
    const result: Array<{ id: string; data: StoredDoc }> = [];
    for (const [k, v] of this.store.entries()) {
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
        result.push({ id: k.slice(prefix.length), data: this.clone(v) });
      }
    }
    return result;
  }

  private clone<T>(value: T): T {
    if (value === null || value === undefined || typeof value !== 'object') return value;
    if (value === SERVER_TIMESTAMP_SENTINEL) return value;
    if (value instanceof LocalTimestamp) return LocalTimestamp.fromDate(value.toDate()) as unknown as T;
    if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
    if (Array.isArray(value)) return value.map((item) => this.clone(item)) as unknown as T;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      out[k] = this.clone(v);
    }
    return out as T;
  }

  private makeDocRef(docPath: string) {
    const segments = docPath.split('/');
    const id = segments[segments.length - 1];
    return {
      id,
      path: docPath,
      get: async () => {
        const data = this.store.get(docPath);
        return {
          id,
          exists: data !== undefined,
          data: () => (data !== undefined ? this.clone(data) : undefined),
        };
      },
    };
  }

  doc(docPath: string) {
    return this.makeDocRef(docPath);
  }

  collection(collectionPath: string) {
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
        const prefix = `${collectionPath}/`;
        let docs: Array<{ id: string; exists: boolean; data: () => StoredDoc }> = [];
        for (const [docPath, docData] of self.store.entries()) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/')) continue;

          const matches = filters.every((f) => {
            if (f.op === '==') return docData[f.field] === f.value;
            return false;
          });
          if (matches) {
            docs.push({
              id: rest,
              exists: true,
              data: () => self.clone(docData),
            });
          }
        }
        if (typeof limitCount === 'number') {
          docs = docs.slice(0, limitCount);
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    });

    return {
      doc: (explicitId?: string) => {
        const id = explicitId || `AutoTaskId${String(this.autoIdCounter++).padStart(10, '0')}`;
        return this.makeDocRef(`${collectionPath}/${id}`);
      },
      where: (field: string, op: string, value: any) => buildQuery([{ field, op, value }]),
      get: () => buildQuery([]).get(),
    };
  }

  async runTransaction<T>(updateFn: (tx: any) => Promise<T>): Promise<T> {
    if (this.beforeTransactionHook) {
      const hook = this.beforeTransactionHook;
      this.beforeTransactionHook = null;
      hook();
    }

    const pendingWrites: Array<{ path: string; data: StoredDoc }> = [];
    const tx = {
      get: async (docRef: { path: string; id: string }) => {
        const data = this.store.get(docRef.path);
        return {
          id: docRef.id,
          exists: data !== undefined,
          data: () => (data !== undefined ? this.clone(data) : undefined),
        };
      },
      set: (docRef: { path: string }, data: StoredDoc) => {
        pendingWrites.push({ path: docRef.path, data: this.clone(data) });
      },
    };

    const result = await updateFn(tx);
    for (const w of pendingWrites) {
      this.store.set(w.path, w.data);
      this.writeCount++;
    }
    return result;
  }
}

function createBaseFixture(): InMemoryFirestore {
  const db = new InMemoryFirestore();

  // Usuarios
  db.seed('users/teacher_1', {
    uid: 'teacher_1',
    name: 'Prof. Clara Música',
    email: 'clara@privado.com',
    role: 'teacher',
    status: 'active',
  });
  db.seed('users/teacher_2', {
    uid: 'teacher_2',
    name: 'Prof. Mateo',
    email: 'mateo@privado.com',
    role: 'teacher',
    status: 'active',
  });
  db.seed('users/teacher_disabled', {
    uid: 'teacher_disabled',
    name: 'Prof. Inactivo',
    role: 'teacher',
    status: 'disabled',
  });
  db.seed('users/teacher_null_status', {
    uid: 'teacher_null_status',
    name: 'Prof. Status Null',
    role: 'teacher',
    status: null,
  });
  db.seed('users/teacher_isactive_false', {
    uid: 'teacher_isactive_false',
    name: 'Prof. Flag False',
    role: 'teacher',
    status: 'active',
    isActive: false,
  });
  db.seed('users/admin_1', {
    uid: 'admin_1',
    name: 'Admin Sistema',
    role: 'admin',
    status: 'active',
  });

  // Alumnos
  db.seed('users/student_linked_active', {
    uid: 'student_linked_active',
    name: 'Sofía Activa',
    email: 'sofia.menor@privado.com',
    birthDate: '2015-04-12',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_linked_historical_booking', {
    uid: 'student_linked_historical_booking',
    name: 'Lucas Histórico',
    email: 'lucas.menor@privado.com',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_linked_disabled', {
    uid: 'student_linked_disabled',
    name: 'Alumno Desactivado',
    email: 'desactivado@privado.com',
    role: 'student',
    status: 'disabled',
  });
  db.seed('users/student_linked_null_status', {
    uid: 'student_linked_null_status',
    name: 'Alumno Status Null',
    role: 'student',
    status: null,
  });
  db.seed('users/student_unlinked', {
    uid: 'student_unlinked',
    name: 'Alumno Sin Vínculo',
    email: 'sinvinculo@privado.com',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_other_teacher', {
    uid: 'student_other_teacher',
    name: 'Alumno de Otro Profesor',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_pending_only', {
    uid: 'student_pending_only',
    name: 'Alumno Solo Pendiente',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_expired_only', {
    uid: 'student_expired_only',
    name: 'Alumno Solo Expirado',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_cancelled_only', {
    uid: 'student_cancelled_only',
    name: 'Alumno Solo Cancelado',
    role: 'student',
    status: 'active',
  });
  db.seed('users/student_manual_lesson_only', {
    uid: 'student_manual_lesson_only',
    name: 'Alumno Solo Clase Manual',
    role: 'student',
    status: 'active',
  });

  // Abonos mensuales
  db.seed('monthlyBookings/mb_confirmed_active', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_active',
    studentName: 'Nombre Antiguo Booking',
    status: 'confirmed',
    month: '2026-12',
  });
  db.seed('monthlyBookings/mb_confirmed_historical', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_historical_booking',
    status: 'confirmed',
    month: '2025-02',
  });
  db.seed('monthlyBookings/mb_confirmed_disabled_student', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_disabled',
    status: 'confirmed',
    month: '2026-11',
  });
  db.seed('monthlyBookings/mb_confirmed_null_status_student', {
    teacherId: 'teacher_1',
    studentId: 'student_linked_null_status',
    status: 'confirmed',
    month: '2026-11',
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
    month: '2026-11',
  });

  // Clase manual sin abono confirmado (NO es vínculo válido)
  db.seed('lessons/manual_only_1', {
    teacherId: 'teacher_1',
    studentId: 'student_manual_lesson_only',
    bookingType: 'manual',
    status: 'scheduled',
  });

  // Tarea preexistente de teacher_2 (para probar protección contra colisión de taskId)
  db.seed('tasks/task_owned_by_teacher_2', {
    title: 'Tarea de Mateo',
    description: 'Contenido privado de Mateo',
    teacherId: 'teacher_2',
    teacherName: 'Prof. Mateo',
    studentId: 'student_other_teacher',
    studentName: 'Alumno de Otro Profesor',
    attachments: [],
  });

  return db;
}

async function expectHttpsError(
  fn: () => Promise<unknown>,
  expectedCodes: string[],
  contextLabel: string
) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `[${contextLabel}] Se esperaba error HttpsError pero la operación tuvo éxito.`);
  assert.ok(
    expectedCodes.includes(caught.code),
    `[${contextLabel}] Código esperado ${expectedCodes.join('|')}, recibido: ${caught.code} (${caught.message})`
  );
}

async function main() {
  const { createTaskTransaction, isValidTaskDocumentId } = await import(
    '../functions/src/taskService'
  );

  if (usingLocalFirebaseShim) {
    console.log(
      'ℹ️  functions/node_modules no instalado: usando shim local en memoria para firebase-admin / firebase-functions.'
    );
  }

  let passed = 0;

  // -------------------------------------------------------------------------
  // CASO 1: Creación exitosa (auto-ID + taskId personalizado + abono histórico)
  //         Resolución server-side de nombres, ausencia de studentEmail/teacherEmail
  // -------------------------------------------------------------------------
  {
    const db = createBaseFixture();

    // 1a. Auto-ID generado en servidor
    const res1 = await createTaskTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_active',
      title: '  Estudio de escalas en Do Mayor  ',
      description: '  Practicar 15 minutos diarios a 70 BPM.\nUsar metrónomo.  ',
    });

    assert.equal(typeof res1.taskId, 'string');
    assert.ok(/^[A-Za-z0-9._-]{1,128}$/.test(res1.taskId), 'taskId auto-generado compatible con Storage y notificaciones');
    assert.deepEqual(Object.keys(res1), ['taskId'], 'Respuesta debe devolver exclusivamente { taskId }');

    const stored1 = db.getRaw(`tasks/${res1.taskId}`);
    assert.ok(stored1, 'Documento tasks/{taskId} debe persistirse');
    assert.equal(stored1.title, 'Estudio de escalas en Do Mayor');
    assert.equal(stored1.description, 'Practicar 15 minutos diarios a 70 BPM.\nUsar metrónomo.');
    assert.equal(stored1.teacherId, 'teacher_1');
    assert.equal(stored1.teacherName, 'Prof. Clara Música');
    assert.equal(stored1.studentId, 'student_linked_active');
    assert.equal(stored1.studentName, 'Sofía Activa');
    assert.deepEqual(stored1.attachments, []);
    assert.equal(stored1.createdAt, SERVER_TIMESTAMP_SENTINEL);
    assert.equal(stored1.updatedAt, SERVER_TIMESTAMP_SENTINEL);
    assert.equal('studentEmail' in stored1, false, 'NO debe existir studentEmail en tareas nuevas');
    assert.equal('teacherEmail' in stored1, false, 'NO debe existir teacherEmail en tareas nuevas');
    assert.deepEqual(
      Object.keys(stored1).sort(),
      [
        'attachments',
        'createdAt',
        'description',
        'studentId',
        'studentName',
        'teacherId',
        'teacherName',
        'title',
        'updatedAt',
      ],
      'El documento debe contener exactamente la lista blanca de campos del modelo vigente'
    );

    // 1b. taskId personalizado (flujo real de TeacherTasksPage.tsx para adjuntos en Storage)
    //     + alumno vinculado por abono mensual confirmado histórico
    const customId = 'AbC123XyZ9876543210q';
    const res2 = await createTaskTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_historical_booking',
      title: 'Arpegios básicos',
      description: 'Practicar arpegios en Sol Mayor mano izquierda y derecha.',
      taskId: customId,
    });
    assert.equal(res2.taskId, customId);
    const stored2 = db.getRaw(`tasks/${customId}`);
    assert.ok(stored2);
    assert.equal(stored2.studentName, 'Lucas Histórico');
    assert.equal('studentEmail' in stored2, false);

    // 1c. Idempotencia ante reintento / doble envío con el mismo taskId y payload idéntico
    const writesBeforeRetry = db.writeCount;
    const retryRes = await createTaskTransaction(db as any, 'teacher_1', {
      studentId: 'student_linked_historical_booking',
      title: 'Arpegios básicos',
      description: 'Practicar arpegios en Sol Mayor mano izquierda y derecha.',
      taskId: customId,
    });
    assert.equal(retryRes.taskId, customId);
    assert.equal(db.writeCount, writesBeforeRetry, 'Reintento idéntico no debe duplicar ni reescribir');

    // 1d. Colisión de taskId ajeno o con payload distinto -> already-exists y 0 escrituras
    await expectHttpsError(
      () =>
        createTaskTransaction(db as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'Intento sobrescribir tarea ajena',
          description: 'No debe sobrescribir la tarea de teacher_2.',
          taskId: 'task_owned_by_teacher_2',
        }),
      ['already-exists'],
      'Colisión con taskId de otro profesor'
    );
    await expectHttpsError(
      () =>
        createTaskTransaction(db as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'Reutilizar taskId propio con otro alumno',
          description: 'No debe permitir reasignar ni sobrescribir.',
          taskId: customId,
        }),
      ['already-exists'],
      'Reutilización de taskId propio con datos distintos'
    );
    assert.equal(db.writeCount, writesBeforeRetry, 'Rechazos por colisión no deben escribir');
    assert.equal(
      db.getRaw('tasks/task_owned_by_teacher_2')?.teacherId,
      'teacher_2',
      'La tarea ajena debe permanecer intacta'
    );

    passed++;
    console.log('✅ [1] Creación válida, nombres server-side, sin studentEmail, idempotencia y protección de colisión');
  }

  // -------------------------------------------------------------------------
  // CASO 2: Rechazo de usuarios no autenticados, alumnos, admins y profesores desactivados
  // -------------------------------------------------------------------------
  {
    const db = createBaseFixture();
    const validPayload = {
      studentId: 'student_linked_active',
      title: 'Ejercicio rítmico',
      description: 'Practicar negras y corcheas con palmas.',
    };

    await expectHttpsError(
      () => createTaskTransaction(db as any, '', validPayload),
      ['unauthenticated'],
      'Usuario no autenticado (UID vacío)'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, '   ', validPayload),
      ['unauthenticated'],
      'Usuario no autenticado (espacios)'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'student_linked_active', validPayload),
      ['permission-denied'],
      'Alumno intentando crear tarea'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'admin_1', validPayload),
      ['permission-denied'],
      'Administrador intentando crear tarea'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'teacher_disabled', validPayload),
      ['permission-denied'],
      'Profesor desactivado (status: disabled)'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'teacher_null_status', validPayload),
      ['permission-denied'],
      'Profesor con status: null'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'teacher_isactive_false', validPayload),
      ['permission-denied'],
      'Profesor con isActive: false'
    );
    await expectHttpsError(
      () => createTaskTransaction(db as any, 'nonexistent_teacher', validPayload),
      ['permission-denied'],
      'Profesor inexistente'
    );

    assert.equal(db.writeCount, 0, 'Ningún rechazo de autorización debe producir escrituras');
    passed++;
    console.log('✅ [2] Rechazo de no autenticados, alumnos, admins y profesores desactivados/inválidos (0 escrituras)');
  }

  // -------------------------------------------------------------------------
  // CASO 3: Rechazo de alumnos desactivados, no vinculados o con vínculos no confirmados
  // -------------------------------------------------------------------------
  {
    const db = createBaseFixture();

    // Alumnos desactivados o status null con abono confirmado
    await expectHttpsError(
      () =>
        createTaskTransaction(db as any, 'teacher_1', {
          studentId: 'student_linked_disabled',
          title: 'Tarea para desactivado',
          description: 'No debe permitirse asignar a cuenta desactivada.',
        }),
      ['failed-precondition'],
      'Alumno desactivado con abono confirmado'
    );
    await expectHttpsError(
      () =>
        createTaskTransaction(db as any, 'teacher_1', {
          studentId: 'student_linked_null_status',
          title: 'Tarea para status null',
          description: 'No debe permitirse asignar a alumno con status null.',
        }),
      ['failed-precondition'],
      'Alumno con status null y abono confirmado'
    );

    // Alumnos no vinculados o de otro profesor o con reservas no confirmadas
    const invalidLinkStudents = [
      'student_unlinked',
      'student_other_teacher',
      'student_pending_only',
      'student_expired_only',
      'student_cancelled_only',
      'student_manual_lesson_only',
      'uid_totalmente_inexistente',
    ];

    for (const sid of invalidLinkStudents) {
      await expectHttpsError(
        () =>
          createTaskTransaction(db as any, 'teacher_1', {
            studentId: sid,
            title: 'Tarea inválida',
            description: 'No existe abono mensual confirmado con este alumno.',
          }),
        ['permission-denied'],
        `Alumno sin vínculo confirmado (${sid})`
      );
    }

    assert.equal(db.writeCount, 0, '0 escrituras ante vínculos inválidos o alumnos desactivados');
    passed++;
    console.log('✅ [3] Rechazo de alumnos desactivados, no vinculados, de otro profesor y reservas pendientes/expiradas/canceladas/manuales');
  }

  // -------------------------------------------------------------------------
  // CASO 4: Rechazo de identificadores y payloads manipulados (allowlist estricta)
  // -------------------------------------------------------------------------
  {
    const db = createBaseFixture();

    const manipulatedPayloads: Array<{ label: string; payload: any }> = [
      { label: 'Payload null', payload: null },
      { label: 'Payload arreglo', payload: [] },
      {
        label: 'Inyección de teacherId',
        payload: {
          studentId: 'student_linked_active',
          teacherId: 'teacher_2',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Inyección de teacherName',
        payload: {
          studentId: 'student_linked_active',
          teacherName: 'Nombre Falso',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Inyección de studentName',
        payload: {
          studentId: 'student_linked_active',
          studentName: 'Alumno Falso',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Inyección de studentEmail',
        payload: {
          studentId: 'student_linked_active',
          studentEmail: 'leak@test.com',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Inyección de attachments / campos extra',
        payload: {
          studentId: 'student_linked_active',
          attachments: [{ id: 'fake', url: 'https://evil.test' }],
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Inyección de createdAt / status no existente',
        payload: {
          studentId: 'student_linked_active',
          status: 'completed',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Path traversal en studentId',
        payload: {
          studentId: '../admin_1',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Autoasignación (studentId === teacherId)',
        payload: {
          studentId: 'teacher_1',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Path traversal en taskId',
        payload: {
          studentId: 'student_linked_active',
          taskId: '../other_collection/doc1',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'taskId con caracteres incompatibles con Storage/notificaciones',
        payload: {
          studentId: 'student_linked_active',
          taskId: 'task con espacios:invalido',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'taskId vacío',
        payload: {
          studentId: 'student_linked_active',
          taskId: '   ',
          title: 'Título válido',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Título demasiado corto (< 3)',
        payload: {
          studentId: 'student_linked_active',
          title: 'AB',
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Título demasiado largo (> 150)',
        payload: {
          studentId: 'student_linked_active',
          title: 'A'.repeat(151),
          description: 'Descripción suficientemente larga.',
        },
      },
      {
        label: 'Descripción demasiado corta (< 5)',
        payload: {
          studentId: 'student_linked_active',
          title: 'Título válido',
          description: '1234',
        },
      },
      {
        label: 'Descripción demasiado larga (> 10000)',
        payload: {
          studentId: 'student_linked_active',
          title: 'Título válido',
          description: 'D'.repeat(10001),
        },
      },
      {
        label: 'Operador NoSQL en title',
        payload: {
          studentId: 'student_linked_active',
          title: { $gt: '' },
          description: 'Descripción suficientemente larga.',
        },
      },
    ];

    for (const tc of manipulatedPayloads) {
      await expectHttpsError(
        () => createTaskTransaction(db as any, 'teacher_1', tc.payload),
        ['invalid-argument'],
        tc.label
      );
    }

    assert.equal(isValidTaskDocumentId('Abc_123-xyz.45'), true);
    assert.equal(isValidTaskDocumentId('..'), false);
    assert.equal(isValidTaskDocumentId('a/b'), false);
    assert.equal(isValidTaskDocumentId('a'.repeat(129)), false);
    assert.equal(db.writeCount, 0, 'Payloads manipulados no deben generar escrituras');

    passed++;
    console.log('✅ [4] Rechazo estricto de identificadores y payloads manipulados (18 casos, 0 escrituras)');
  }

  // -------------------------------------------------------------------------
  // CASO 5: Revalidación TOCTOU dentro de db.runTransaction (sin escrituras)
  // -------------------------------------------------------------------------
  {
    // 5a. Abono confirmado pasa a cancelled justo antes del commit transaccional
    const db1 = createBaseFixture();
    db1.beforeTransactionHook = () => {
      db1.seed('monthlyBookings/mb_confirmed_active', {
        teacherId: 'teacher_1',
        studentId: 'student_linked_active',
        status: 'cancelled',
        month: '2026-12',
      });
    };
    await expectHttpsError(
      () =>
        createTaskTransaction(db1 as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'TOCTOU vínculo revocado',
          description: 'Debe abortar sin escribir.',
        }),
      ['permission-denied'],
      'TOCTOU vínculo revocado'
    );
    assert.equal(db1.writeCount, 0);

    // 5b. Alumno desactivado justo antes del commit transaccional
    const db2 = createBaseFixture();
    db2.beforeTransactionHook = () => {
      db2.seed('users/student_linked_active', {
        uid: 'student_linked_active',
        name: 'Sofía Activa',
        role: 'student',
        status: 'disabled',
      });
    };
    await expectHttpsError(
      () =>
        createTaskTransaction(db2 as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'TOCTOU alumno desactivado',
          description: 'Debe abortar sin escribir.',
        }),
      ['failed-precondition'],
      'TOCTOU alumno desactivado'
    );
    assert.equal(db2.writeCount, 0);

    // 5c. Profesor desactivado justo antes del commit transaccional
    const db3 = createBaseFixture();
    db3.beforeTransactionHook = () => {
      db3.seed('users/teacher_1', {
        uid: 'teacher_1',
        name: 'Prof. Clara Música',
        role: 'teacher',
        status: 'disabled',
      });
    };
    await expectHttpsError(
      () =>
        createTaskTransaction(db3 as any, 'teacher_1', {
          studentId: 'student_linked_active',
          title: 'TOCTOU profesor desactivado',
          description: 'Debe abortar sin escribir.',
        }),
      ['permission-denied'],
      'TOCTOU profesor desactivado'
    );
    assert.equal(db3.writeCount, 0);

    passed++;
    console.log('✅ [5] Protección TOCTOU en db.runTransaction (vínculo revocado, alumno/profesor desactivados -> 0 escrituras)');
  }

  // -------------------------------------------------------------------------
  // CASO 6: Auditoría estática final de SEC-01 (frontend, backend, rules, storage)
  // -------------------------------------------------------------------------
  {
    const root = process.cwd();
    const readRel = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

    // 6a. src/services/taskService.ts: solo callable createTask, sin addDoc/setDoc ni fallbacks
    const taskServiceSrc = readRel('src/services/taskService.ts');
    assert.ok(
      taskServiceSrc.includes("httpsCallable") && taskServiceSrc.includes("'createTask'"),
      'taskService.ts debe invocar la callable createTask'
    );
    assert.equal(
      /\b(addDoc|setDoc)\b/.test(taskServiceSrc),
      false,
      'taskService.ts no debe contener addDoc ni setDoc directos sobre tasks'
    );
    assert.ok(
      taskServiceSrc.includes('export async function updateTask(') &&
        taskServiceSrc.includes('export async function updateTaskAttachments(') &&
        taskServiceSrc.includes('export async function deleteTask(') &&
        taskServiceSrc.includes('export async function uploadTaskAttachment('),
      'taskService.ts debe conservar updateTask, updateTaskAttachments, deleteTask y adjuntos'
    );

    // 6b. TeacherTasksPage.tsx conserva orden: createTask -> uploadTaskAttachment -> updateTaskAttachments
    const teacherTasksSrc = readRel('src/pages/teacher/TeacherTasksPage.tsx');
    const idxCreate = teacherTasksSrc.indexOf('await createTask(');
    const idxUpload = teacherTasksSrc.indexOf('await uploadTaskAttachment(');
    const idxUpdateAtt = teacherTasksSrc.indexOf('await updateTaskAttachments(');
    assert.ok(idxCreate > 0 && idxUpload > idxCreate && idxUpdateAtt > idxUpload, 'Orden de adjuntos preservado');

    // 6c. functions/src/index.ts exporta createTask en us-central1 junto a las demás callables de SEC-01
    const functionsIndexSrc = readRel('functions/src/index.ts');
    assert.ok(
      functionsIndexSrc.includes('export const createTask = onCall(') &&
        functionsIndexSrc.includes('export const getPublicTeachers = onCall(') &&
        functionsIndexSrc.includes('export const getTeacherStudentsDirectory = onCall(') &&
        functionsIndexSrc.includes('export const createManualLesson = onCall('),
      'functions/src/index.ts debe exportar todas las callables de SEC-01'
    );

    // 6d. firestore.rules: users cerrado, tasks.create cerrado, sin wildcards recursivos
    const rulesSrc = readRel('firestore.rules');
    assert.ok(
      rulesSrc.includes('allow read: if isSignedIn() && (request.auth.uid == userId || isActiveAdmin());'),
      'firestore.rules debe restringir lectura de users a titular o isActiveAdmin()'
    );
    assert.ok(
      /match\s+\/tasks\/\{taskId\}[\s\S]*?allow\s+create:\s*if\s+false;/.test(rulesSrc),
      'firestore.rules debe prohibir creación directa de tasks'
    );
    assert.equal(
      /match\s+\/\{[^}]*=\*\*\}/.test(rulesSrc),
      false,
      'firestore.rules no debe contener wildcards recursivos'
    );

    // 6e. storage.rules intacto para ruta tasks/{teacherId}/{taskId}/{fileName}
    const storageRulesSrc = readRel('storage.rules');
    assert.ok(
      storageRulesSrc.includes('match /tasks/{teacherId}/{taskId}/{fileName}') &&
        storageRulesSrc.includes('getTaskData(taskId).teacherId == teacherId'),
      'storage.rules debe permanecer intacto y compatible con tasks/{taskId}'
    );

    passed++;
    console.log('✅ [6] Auditoría estática final de SEC-01 aprobada (taskService, TeacherTasksPage, index.ts, firestore.rules, storage.rules)');
  }

  console.log(`\n🎉 Suite Etapa 3.3.3 (SEC-01 Final) completada: ${passed}/6 bloques aprobados.`);
}

main().catch((err) => {
  console.error('❌ FALLÓ la suite Etapa 3.3.3:', err);
  process.exit(1);
});
