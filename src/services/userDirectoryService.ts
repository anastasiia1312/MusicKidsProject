/**
 * Servicio frontend tipado para consumir las Cloud Functions de solo lectura de SEC-01:
 * - `getPublicTeachers`: perfiles públicos de profesores activos (catálogo, individual o lote <= 30)
 * - `getTeacherStudentsDirectory`: directorio mínimo `{ uid, name }` de alumnos vinculados
 *   al profesor autenticado mediante abonos mensuales confirmados (`activeStudents` / `historicalStudents`).
 *
 * Elimina por completo las lecturas directas de documentos privados de terceros en `users`.
 */

import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import type { MonthlyPlan } from '../types/auth';

export const MAX_PUBLIC_TEACHER_IDS_BATCH = 30;

export interface PublicTeacherProfile {
  uid: string;
  name: string;
  photoURL: string | null;
  instruments: string[];
  education: string;
  bio: string;
  singleLessonPrice: number | null;
  monthlyPlans: MonthlyPlan[];
}

export interface GetPublicTeachersPayload {
  teacherId?: string;
  teacherIds?: string[];
}

export interface GetPublicTeachersResponse {
  mode: 'catalog' | 'single' | 'batch';
  teacher: PublicTeacherProfile | null;
  teachers: PublicTeacherProfile[];
}

export interface TeacherLinkedStudent {
  uid: string;
  name: string;
}

export interface GetTeacherStudentsDirectoryPayload {
  studentId?: string;
}

export interface TeacherStudentsDirectory {
  activeStudents: TeacherLinkedStudent[];
  historicalStudents: TeacherLinkedStudent[];
}

function isSafeClientDocId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 200 &&
    !trimmed.includes('/') &&
    trimmed !== '.' &&
    trimmed !== '..'
  );
}

/**
 * Consulta el catálogo de profesores activos mediante la Cloud Function `getPublicTeachers`.
 */
export async function fetchPublicTeachersCatalog(): Promise<PublicTeacherProfile[]> {
  const callable = httpsCallable<GetPublicTeachersPayload, GetPublicTeachersResponse>(
    functions,
    'getPublicTeachers'
  );
  const res = await callable({});
  return Array.isArray(res.data?.teachers) ? res.data.teachers : [];
}

/**
 * Consulta el perfil público de un profesor activo por su UID.
 * Devuelve `null` si no existe, está desactivado o no corresponde a un profesor.
 */
export async function fetchPublicTeacherById(
  teacherId: string
): Promise<PublicTeacherProfile | null> {
  if (!isSafeClientDocId(teacherId)) {
    return null;
  }

  const callable = httpsCallable<GetPublicTeachersPayload, GetPublicTeachersResponse>(
    functions,
    'getPublicTeachers'
  );
  const res = await callable({ teacherId: teacherId.trim() });
  return res.data?.teacher || null;
}

/**
 * Consulta perfiles públicos de múltiples profesores activos respetando estrictamente
 * el límite de 30 identificadores por lote establecido por el backend.
 */
export async function fetchPublicTeachersByIds(
  teacherIds: string[]
): Promise<PublicTeacherProfile[]> {
  if (!Array.isArray(teacherIds) || teacherIds.length === 0) {
    return [];
  }

  const uniqueValidIds = Array.from(
    new Set(
      teacherIds
        .filter((id) => isSafeClientDocId(id))
        .map((id) => id.trim())
    )
  );

  if (uniqueValidIds.length === 0) {
    return [];
  }

  const callable = httpsCallable<GetPublicTeachersPayload, GetPublicTeachersResponse>(
    functions,
    'getPublicTeachers'
  );

  const chunks: string[][] = [];
  for (let i = 0; i < uniqueValidIds.length; i += MAX_PUBLIC_TEACHER_IDS_BATCH) {
    chunks.push(uniqueValidIds.slice(i, i + MAX_PUBLIC_TEACHER_IDS_BATCH));
  }

  const responses = await Promise.all(
    chunks.map((batch) => callable({ teacherIds: batch }))
  );

  const mergedByUid = new Map<string, PublicTeacherProfile>();
  for (const res of responses) {
    const list = Array.isArray(res.data?.teachers) ? res.data.teachers : [];
    for (const teacher of list) {
      if (teacher?.uid) {
        mergedByUid.set(teacher.uid, teacher);
      }
    }
  }

  return Array.from(mergedByUid.values()).sort((a, b) =>
    a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })
  );
}

/**
 * Consulta el directorio de alumnos vinculados al profesor autenticado mediante
 * abonos mensuales confirmados (`getTeacherStudentsDirectory`).
 *
 * Devuelve `activeStudents` (elegibles para nuevas clases manuales y tareas)
 * y `historicalStudents` (solo lectura para nombres en historial).
 */
export async function fetchTeacherStudentsDirectory(
  studentId?: string
): Promise<TeacherStudentsDirectory> {
  const payload: GetTeacherStudentsDirectoryPayload = {};
  if (studentId !== undefined) {
    if (!isSafeClientDocId(studentId)) {
      return { activeStudents: [], historicalStudents: [] };
    }
    payload.studentId = studentId.trim();
  }

  const callable = httpsCallable<
    GetTeacherStudentsDirectoryPayload,
    TeacherStudentsDirectory
  >(functions, 'getTeacherStudentsDirectory');

  const res = await callable(payload);
  return {
    activeStudents: Array.isArray(res.data?.activeStudents) ? res.data.activeStudents : [],
    historicalStudents: Array.isArray(res.data?.historicalStudents)
      ? res.data.historicalStudents
      : [],
  };
}
