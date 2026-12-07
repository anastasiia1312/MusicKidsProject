/**
 * Servicio backend de solo lectura para perfiles públicos de profesores
 * y directorio de alumnos vinculados por profesor (SEC-01).
 *
 * Principios de seguridad:
 * - Solo lectura en Firestore (sin escrituras ni efectos secundarios).
 * - Autenticación, existencia de perfil, rol y estado activo verificados en servidor.
 * - Proyección estricta por lista blanca (sin spread de documentos de `users`).
 * - Exclusión absoluta de datos personales privados (email, birthDate, datos bancarios,
 *   configuración de Meet, estado de cuenta, proveedor de autenticación, etc.).
 * - Los alumnos vinculados a un profesor se determinan exclusivamente desde `monthlyBookings`
 *   con `teacherId == callerUid` y `status === 'confirmed'`.
 * - Nunca realiza listados globales de alumnos ni permite descubrir la existencia de
 *   alumnos no vinculados.
 */

import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import type {
  GetPublicTeachersPayload,
  GetPublicTeachersResponse,
  GetTeacherStudentsDirectoryPayload,
  GetTeacherStudentsDirectoryResponse,
  PublicTeacherMonthlyPlan,
  PublicTeacherMonthlyPlanId,
  PublicTeacherProfile,
  TeacherLinkedStudentItem,
} from './types';

export const MAX_PUBLIC_TEACHER_IDS_BATCH = 30;
const MAX_DOCUMENT_ID_LENGTH = 200;
const MAX_INSTRUMENTS_COUNT = 20;
const MAX_INSTRUMENT_LENGTH = 60;

const VALID_CALLER_ROLES = new Set(['student', 'teacher', 'admin']);

const PLAN_ID_TO_FREQUENCY: Record<PublicTeacherMonthlyPlanId, 1 | 2 | 3> = {
  weekly_1: 1,
  weekly_2: 2,
  weekly_3: 3,
};

const FREQUENCY_TO_PLAN_ID: Record<1 | 2 | 3, PublicTeacherMonthlyPlanId> = {
  1: 'weekly_1',
  2: 'weekly_2',
  3: 'weekly_3',
};

/**
 * Valida que un identificador de documento de Firestore sea una cadena segura,
 * sin segmentos de ruta ni caracteres de control.
 */
export function isSafeDirectoryDocumentId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DOCUMENT_ID_LENGTH) return false;
  if (trimmed.includes('/') || trimmed === '.' || trimmed === '..') return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  return true;
}

/**
 * Verifica si una cuenta de usuario está activa siguiendo la convención vigente del proyecto
 * (`firestore.rules`, `monthlyBookingService.ts` y `adminUserService.ts`):
 * - Si `isActive === false` -> inactiva.
 * - Si `status` no está definido -> 'active' por compatibilidad con cuentas históricas.
 * - Cualquier otro valor distinto de 'active' (ej. 'disabled', null, '') -> inactiva.
 */
export function isDirectoryUserActive(userData: Record<string, unknown> | undefined): boolean {
  if (!userData || typeof userData !== 'object') return false;
  if (userData.isActive === false) return false;
  const effectiveStatus = userData.status === undefined ? 'active' : userData.status;
  return effectiveStatus === 'active';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Verifica en servidor que el llamador esté autenticado, posea documento en `users/{uid}`,
 * tenga un rol válido (y el rol requerido si aplica) y su cuenta se encuentre activa.
 */
async function assertActiveAuthenticatedCaller(
  db: admin.firestore.Firestore,
  callerUid: string,
  requiredRole?: 'teacher'
): Promise<{ uid: string; role: 'student' | 'teacher' | 'admin' }> {
  if (!isSafeDirectoryDocumentId(callerUid)) {
    throw new HttpsError(
      'unauthenticated',
      'Debe iniciar sesión en MusicKids para acceder a este servicio.'
    );
  }

  const sanitizedUid = callerUid.trim();
  const callerSnap = await db.doc(`users/${sanitizedUid}`).get();
  if (!callerSnap.exists) {
    throw new HttpsError(
      'permission-denied',
      'No tiene autorización para consultar esta información.'
    );
  }

  const callerData = callerSnap.data() as Record<string, unknown> | undefined;
  const callerRole = typeof callerData?.role === 'string' ? callerData.role : '';
  if (!VALID_CALLER_ROLES.has(callerRole) || !isDirectoryUserActive(callerData)) {
    throw new HttpsError(
      'permission-denied',
      'Su cuenta no se encuentra activa o no tiene permisos para acceder a este recurso.'
    );
  }

  if (requiredRole && callerRole !== requiredRole) {
    throw new HttpsError(
      'permission-denied',
      'Solo un profesor activo puede consultar su directorio de alumnos vinculados.'
    );
  }

  return {
    uid: sanitizedUid,
    role: callerRole as 'student' | 'teacher' | 'admin',
  };
}

/**
 * Proyecta y valida estrictamente el arreglo `monthlyPlans` de un profesor mediante lista blanca.
 * Nunca copia propiedades desconocidas ni realiza spread del objeto original.
 */
function projectMonthlyPlans(rawPlans: unknown): PublicTeacherMonthlyPlan[] {
  if (!Array.isArray(rawPlans)) return [];

  const seenPlanIds = new Set<PublicTeacherMonthlyPlanId>();
  const projected: PublicTeacherMonthlyPlan[] = [];

  for (const rawPlan of rawPlans) {
    if (!isPlainObject(rawPlan)) continue;

    // Determinar frecuencia semanal válida (1, 2 o 3) soportando clave histórica classesPerWeek
    let freq: 1 | 2 | 3 | null = null;
    const candidateFreq =
      rawPlan.lessonsPerWeek !== undefined ? rawPlan.lessonsPerWeek : rawPlan.classesPerWeek;
    if (candidateFreq === 1 || candidateFreq === 2 || candidateFreq === 3) {
      freq = candidateFreq;
    } else if (
      typeof rawPlan.id === 'string' &&
      Object.prototype.hasOwnProperty.call(PLAN_ID_TO_FREQUENCY, rawPlan.id)
    ) {
      freq = PLAN_ID_TO_FREQUENCY[rawPlan.id as PublicTeacherMonthlyPlanId];
    }

    if (freq === null) continue;

    const planId = FREQUENCY_TO_PLAN_ID[freq];
    if (seenPlanIds.has(planId)) continue;
    seenPlanIds.add(planId);

    const lessonsPerMonth =
      typeof rawPlan.lessonsPerMonth === 'number' &&
      Number.isFinite(rawPlan.lessonsPerMonth) &&
      rawPlan.lessonsPerMonth > 0 &&
      rawPlan.lessonsPerMonth <= 31
        ? Math.trunc(rawPlan.lessonsPerMonth)
        : freq * 4;

    const price =
      typeof rawPlan.price === 'number' && Number.isFinite(rawPlan.price) && rawPlan.price > 0
        ? rawPlan.price
        : null;

    const active = rawPlan.active === true;

    projected.push({
      id: planId,
      lessonsPerWeek: freq,
      lessonsPerMonth,
      price,
      active,
    });
  }

  projected.sort((a, b) => a.lessonsPerWeek - b.lessonsPerWeek);
  return projected;
}

/**
 * Proyecta estrictamente el arreglo `instruments` admitiendo solo cadenas válidas y seguras.
 */
function projectInstruments(rawInstruments: unknown): string[] {
  if (!Array.isArray(rawInstruments)) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawInstruments) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_INSTRUMENT_LENGTH) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_INSTRUMENTS_COUNT) break;
  }

  return result;
}

/**
 * Construye explícitamente el perfil público permitido de un profesor mediante lista blanca.
 * Nunca usa spread del documento `users/{uid}` ni expone campos privados.
 */
function projectPublicTeacherProfile(
  uid: string,
  data: Record<string, unknown>
): PublicTeacherProfile {
  const name =
    typeof data.name === 'string' && data.name.trim().length > 0
      ? data.name.trim()
      : 'Profesor de Música';

  const photoURL =
    typeof data.photoURL === 'string' && data.photoURL.trim().length > 0
      ? data.photoURL.trim()
      : null;

  const education = typeof data.education === 'string' ? data.education.trim() : '';
  const bio = typeof data.bio === 'string' ? data.bio.trim() : '';

  const singleLessonPrice =
    typeof data.singleLessonPrice === 'number' &&
    Number.isFinite(data.singleLessonPrice) &&
    data.singleLessonPrice > 0
      ? data.singleLessonPrice
      : null;

  return {
    uid,
    name,
    photoURL,
    instruments: projectInstruments(data.instruments),
    education,
    bio,
    singleLessonPrice,
    monthlyPlans: projectMonthlyPlans(data.monthlyPlans),
  };
}

function sortBySpanishName<T extends { name: string }>(items: T[]): T[] {
  return items.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
}

/**
 * Servicio backend (solo lectura): `getPublicTeachers`
 *
 * Modos soportados:
 * 1. Catálogo de profesores activos (sin `teacherId` ni `teacherIds`).
 * 2. Consulta individual por `teacherId` (solo profesores activos).
 * 3. Consulta limitada por lote mediante `teacherIds` (máximo 30 identificadores).
 *
 * Excluye alumnos, administradores y profesores desactivados.
 */
export async function getPublicTeachersService(
  db: admin.firestore.Firestore,
  callerUid: string,
  rawPayload?: GetPublicTeachersPayload | null
): Promise<GetPublicTeachersResponse> {
  // 1. Verificar autenticación, perfil existente y cuenta activa
  await assertActiveAuthenticatedCaller(db, callerUid);

  // 2. Validar estrictamente la forma y tipos del payload
  if (rawPayload !== undefined && rawPayload !== null && !isPlainObject(rawPayload)) {
    throw new HttpsError(
      'invalid-argument',
      'Los parámetros de consulta de profesores no son válidos.'
    );
  }

  const payload = (rawPayload ?? {}) as Record<string, unknown>;
  const hasTeacherId = payload.teacherId !== undefined;
  const hasTeacherIds = payload.teacherIds !== undefined;

  if (hasTeacherId && hasTeacherIds) {
    throw new HttpsError(
      'invalid-argument',
      'Debe especificar solo teacherId o teacherIds en una misma consulta.'
    );
  }

  // 3A. Modo consulta individual por teacherId
  if (hasTeacherId) {
    if (!isSafeDirectoryDocumentId(payload.teacherId)) {
      throw new HttpsError('invalid-argument', 'El identificador del profesor no es válido.');
    }

    const sanitizedTeacherId = payload.teacherId.trim();
    const teacherSnap = await db.doc(`users/${sanitizedTeacherId}`).get();

    if (!teacherSnap.exists) {
      return { mode: 'single', teacher: null, teachers: [] };
    }

    const data = teacherSnap.data() as Record<string, unknown> | undefined;
    if (!data || data.role !== 'teacher' || !isDirectoryUserActive(data)) {
      return { mode: 'single', teacher: null, teachers: [] };
    }

    const projected = projectPublicTeacherProfile(teacherSnap.id, data);
    return { mode: 'single', teacher: projected, teachers: [projected] };
  }

  // 3B. Modo consulta limitada por lote teacherIds
  if (hasTeacherIds) {
    if (!Array.isArray(payload.teacherIds)) {
      throw new HttpsError(
        'invalid-argument',
        'El parámetro teacherIds debe ser una lista de identificadores válidos.'
      );
    }

    if (payload.teacherIds.length > MAX_PUBLIC_TEACHER_IDS_BATCH) {
      throw new HttpsError(
        'invalid-argument',
        `No se pueden consultar más de ${MAX_PUBLIC_TEACHER_IDS_BATCH} profesores por solicitud.`
      );
    }

    const uniqueIds: string[] = [];
    const seenIds = new Set<string>();

    for (const rawId of payload.teacherIds) {
      if (!isSafeDirectoryDocumentId(rawId)) {
        throw new HttpsError(
          'invalid-argument',
          'Todos los identificadores en teacherIds deben ser válidos.'
        );
      }
      const trimmed = rawId.trim();
      if (!seenIds.has(trimmed)) {
        seenIds.add(trimmed);
        uniqueIds.push(trimmed);
      }
    }

    if (uniqueIds.length === 0) {
      return { mode: 'batch', teacher: null, teachers: [] };
    }

    const snaps = await Promise.all(uniqueIds.map((id) => db.doc(`users/${id}`).get()));
    const teachers: PublicTeacherProfile[] = [];

    for (const snap of snaps) {
      if (!snap.exists) continue;
      const data = snap.data() as Record<string, unknown> | undefined;
      if (!data || data.role !== 'teacher' || !isDirectoryUserActive(data)) continue;
      teachers.push(projectPublicTeacherProfile(snap.id, data));
    }

    sortBySpanishName(teachers);
    return { mode: 'batch', teacher: null, teachers };
  }

  // 3C. Modo catálogo de profesores activos (sin consultar alumnos ni administradores)
  const teachersSnap = await db.collection('users').where('role', '==', 'teacher').get();
  const teachers: PublicTeacherProfile[] = [];

  for (const docSnap of teachersSnap.docs) {
    const data = docSnap.data() as Record<string, unknown> | undefined;
    if (!data || data.role !== 'teacher' || !isDirectoryUserActive(data)) continue;
    teachers.push(projectPublicTeacherProfile(docSnap.id, data));
  }

  sortBySpanishName(teachers);
  return { mode: 'catalog', teacher: null, teachers };
}

/**
 * Extrae el timestamp numérico en milisegundos de un campo temporal de Firestore
 * únicamente para ordenar nombres históricos de respaldo.
 */
function extractTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'object' && value !== null && typeof (value as any).toMillis === 'function') {
    const ms = (value as any).toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === 'object' && value !== null && typeof (value as any).toDate === 'function') {
    const dt = (value as any).toDate();
    const ms = dt instanceof Date ? dt.getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

/**
 * Servicio backend (solo lectura): `getTeacherStudentsDirectory`
 *
 * Restringido exclusivamente a profesores autenticados con cuenta activa.
 * Determina alumnos vinculados únicamente desde `monthlyBookings` donde:
 * - `teacherId === authenticatedTeacherUid` (derivado estrictamente de `request.auth.uid`)
 * - `status === 'confirmed'` (incluye abonos confirmados históricos; excluye pendientes,
 *   expirados, cancelados, reembolsados, clases manuales y tareas).
 *
 * Devuelve únicamente `{ uid, name }` separado en:
 * - `activeStudents`: alumnos vinculados con cuenta activa (elegibles para nuevas operaciones).
 * - `historicalStudents`: alumnos vinculados desactivados o sin perfil activo (solo para historial).
 */
export async function getTeacherStudentsDirectoryService(
  db: admin.firestore.Firestore,
  callerUid: string,
  rawPayload?: GetTeacherStudentsDirectoryPayload | null
): Promise<GetTeacherStudentsDirectoryResponse> {
  // 1. Verificar autenticación, perfil existente, rol 'teacher' y cuenta activa
  const caller = await assertActiveAuthenticatedCaller(db, callerUid, 'teacher');
  const authenticatedTeacherUid = caller.uid;

  // 2. Validar payload (nunca confiar en teacherId ni relaciones proporcionadas por el cliente)
  if (rawPayload !== undefined && rawPayload !== null && !isPlainObject(rawPayload)) {
    throw new HttpsError(
      'invalid-argument',
      'Los parámetros de consulta del directorio de alumnos no son válidos.'
    );
  }

  const payload = (rawPayload ?? {}) as Record<string, unknown>;
  let requestedStudentId: string | null = null;

  if (payload.studentId !== undefined) {
    if (!isSafeDirectoryDocumentId(payload.studentId)) {
      throw new HttpsError('invalid-argument', 'El identificador del alumno no es válido.');
    }
    requestedStudentId = payload.studentId.trim();
  }

  // 3. Consultar únicamente los abonos mensuales del profesor autenticado (índice simple teacherId)
  //    y filtrar estrictamente por status === 'confirmed'
  const bookingsSnap = await db
    .collection('monthlyBookings')
    .where('teacherId', '==', authenticatedTeacherUid)
    .get();

  const linkedBookingFallback = new Map<string, { name: string; updatedMs: number }>();

  for (const bookingDoc of bookingsSnap.docs) {
    const data = bookingDoc.data() as Record<string, unknown> | undefined;
    if (!data) continue;

    // Doble verificación de pertenencia y confirmación efectiva del abono
    if (data.teacherId !== authenticatedTeacherUid) continue;
    if (data.status !== 'confirmed') continue;
    if (!isSafeDirectoryDocumentId(data.studentId)) continue;

    const studentId = data.studentId.trim();
    if (studentId === authenticatedTeacherUid) continue;

    // Si se solicitó un alumno específico, ignorar el resto sin revelar existencia
    if (requestedStudentId !== null && studentId !== requestedStudentId) continue;

    const candidateName =
      typeof data.studentName === 'string' && data.studentName.trim().length > 0
        ? data.studentName.trim()
        : '';
    const candidateMs = Math.max(
      extractTimestampMs(data.confirmedAt),
      extractTimestampMs(data.updatedAt),
      extractTimestampMs(data.createdAt)
    );

    const existing = linkedBookingFallback.get(studentId);
    if (!existing) {
      linkedBookingFallback.set(studentId, { name: candidateName, updatedMs: candidateMs });
    } else if (candidateName && (!existing.name || candidateMs >= existing.updatedMs)) {
      linkedBookingFallback.set(studentId, { name: candidateName, updatedMs: candidateMs });
    }
  }

  // Sin alumnos vinculados confirmados (o alumno consultado no vinculado): respuesta vacía sin leer `users`
  if (linkedBookingFallback.size === 0) {
    return {
      activeStudents: [],
      historicalStudents: [],
    };
  }

  // 4. Leer exclusivamente los documentos `users/{studentId}` de los alumnos confirmados vinculados
  const linkedStudentIds = Array.from(linkedBookingFallback.keys());
  const studentSnaps = await Promise.all(
    linkedStudentIds.map((studentId) => db.doc(`users/${studentId}`).get())
  );

  const activeStudents: TeacherLinkedStudentItem[] = [];
  const historicalStudents: TeacherLinkedStudentItem[] = [];

  for (let i = 0; i < linkedStudentIds.length; i++) {
    const studentId = linkedStudentIds[i];
    const studentSnap = studentSnaps[i];
    const fallbackName = linkedBookingFallback.get(studentId)?.name || 'Alumno';

    if (!studentSnap.exists) {
      // Perfil histórico ausente en `users`: conservar solo nombre histórico del abono confirmado
      historicalStudents.push({
        uid: studentId,
        name: fallbackName,
      });
      continue;
    }

    const studentData = studentSnap.data() as Record<string, unknown> | undefined;
    if (!studentData || studentData.role !== 'student') {
      // No exponer perfiles de otros roles ni habilitar nuevas operaciones
      historicalStudents.push({
        uid: studentId,
        name: fallbackName,
      });
      continue;
    }

    const resolvedName =
      typeof studentData.name === 'string' && studentData.name.trim().length > 0
        ? studentData.name.trim()
        : fallbackName;

    // Proyección estricta: exclusivamente { uid, name }
    const projectedStudent: TeacherLinkedStudentItem = {
      uid: studentId,
      name: resolvedName,
    };

    if (isDirectoryUserActive(studentData)) {
      activeStudents.push(projectedStudent);
    } else {
      historicalStudents.push(projectedStudent);
    }
  }

  sortBySpanishName(activeStudents);
  sortBySpanishName(historicalStudents);

  return {
    activeStudents,
    historicalStudents,
  };
}

/**
 * Busca una referencia a un documento de `monthlyBookings` confirmado que acredite
 * un vínculo legítimo entre `teacherId` y `studentId`.
 *
 * Reutiliza exactamente el mismo criterio de `getTeacherStudentsDirectoryService`:
 * - Consulta acotada por índice simple `where('teacherId', '==', sanitizedTeacherId)`
 * - Verifica `data.teacherId === sanitizedTeacherId`
 * - Verifica `data.studentId === sanitizedStudentId`
 * - Verifica `data.status === 'confirmed'` (incluye abonos históricos confirmados;
 *   excluye pendientes, expirados, cancelados, reembolsados, clases manuales y tareas).
 *
 * Devuelve la `DocumentReference` del abono confirmado encontrado para permitir su
 * re-verificación atómica dentro de `db.runTransaction`, o `null` si no existe vínculo válido.
 */
export async function findConfirmedMonthlyBookingRefForPair(
  db: admin.firestore.Firestore,
  teacherId: string,
  studentId: string
): Promise<admin.firestore.DocumentReference | null> {
  if (!isSafeDirectoryDocumentId(teacherId) || !isSafeDirectoryDocumentId(studentId)) {
    return null;
  }

  const sanitizedTeacherId = teacherId.trim();
  const sanitizedStudentId = studentId.trim();
  if (sanitizedTeacherId === sanitizedStudentId) {
    return null;
  }

  const bookingsSnap = await db
    .collection('monthlyBookings')
    .where('teacherId', '==', sanitizedTeacherId)
    .get();

  for (const bookingDoc of bookingsSnap.docs) {
    const data = bookingDoc.data() as Record<string, unknown> | undefined;
    if (!data) continue;
    if (
      data.teacherId === sanitizedTeacherId &&
      data.studentId === sanitizedStudentId &&
      data.status === 'confirmed'
    ) {
      return db.doc(`monthlyBookings/${bookingDoc.id}`);
    }
  }

  return null;
}

