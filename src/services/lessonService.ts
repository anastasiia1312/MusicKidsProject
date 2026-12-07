import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  Timestamp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions, auth } from './firebase';
import { handleFirestoreError, OperationType, fetchUserProfile } from './authService';
import {
  fetchPublicTeachersByIds,
  fetchTeacherStudentsDirectory,
} from './userDirectoryService';
import type { Lesson, CreateLessonPayload } from '../types/lesson';

interface CreateManualLessonCallablePayload {
  studentId: string;
  title: string;
  date: string;
  startTime: string;
  duration?: number;
  idempotencyKey?: string;
}

interface CreateManualLessonCallableResponse {
  success: boolean;
  lessonId: string;
  title: string;
  teacherId: string;
  studentId: string;
  date: string;
  startTime: string;
  endTime: string;
  duration: 45;
  status: 'scheduled';
  meetUrl: string;
  meetSpaceName: string | null;
  message: string;
}

/**
 * Adapta errores de Firebase Functions a mensajes amigables y comprensibles para el usuario
 */
export function formatManualLessonError(error: any): string {
  if (!error) return 'Ocurrió un error inesperado al procesar la solicitud.';

  const code = (error.code || '').replace('functions/', '').toLowerCase();
  const rawMsg = (error.message || '').toString();

  switch (code) {
    case 'already-exists':
      return 'El horario seleccionado ya se encuentra ocupado por otra clase o abono mensual.';

    case 'unauthenticated':
      return 'Debés iniciar sesión en MusicKids para crear una clase.';

    case 'permission-denied': {
      const lowerPerm = rawMsg.toLowerCase();
      if (
        lowerPerm.includes('abono') ||
        lowerPerm.includes('vincul') ||
        lowerPerm.includes('víncul')
      ) {
        return rawMsg;
      }
      return 'No tenés permisos para realizar esta acción. Solo profesores activos pueden programar clases.';
    }

    case 'failed-precondition': {
      const lower = rawMsg.toLowerCase();
      if (lower.includes('meet') || lower.includes('sala')) {
        return 'Debés configurar tu sala permanente de Google Meet en tu perfil antes de programar una clase.';
      }
      if (lower.includes('bloquead') || lower.includes('vacation') || lower.includes('calendario')) {
        return 'La fecha u horario seleccionado se encuentra bloqueado en tu calendario de disponibilidad.';
      }
      if (lower.includes('transcurrido') || lower.includes('comenzado') || lower.includes('pasado')) {
        return 'No podés programar clases en fechas u horarios que ya han transcurrido.';
      }
      if (lower.includes('alumno')) {
        return 'El alumno seleccionado no se encuentra disponible o no existe.';
      }
      return rawMsg && !rawMsg.includes('INTERNAL')
        ? rawMsg
        : 'No se cumplen las condiciones necesarias para programar la clase en este horario.';
    }

    case 'unavailable':
      return 'No se pudo conectar con el servidor de MusicKids. Verificá tu conexión a internet e intentá nuevamente.';

    case 'deadline-exceeded':
      return 'El servidor tardó demasiado en responder. Por favor, verificá en tu panel si la clase fue creada o intentá nuevamente.';

    case 'invalid-argument':
      return 'Los datos de la clase son inválidos. Por favor, revisá los campos del formulario.';

    case 'not-found':
      return 'El servicio de creación de clases no se encuentra disponible en este momento. Por favor, intentá más tarde.';

    default:
      if (rawMsg && !rawMsg.includes('INTERNAL') && !rawMsg.includes('FirebaseError')) {
        return rawMsg;
      }
      return 'Ocurrió un error al registrar la clase. Por favor, intentá nuevamente.';
  }
}

/**
 * Crea una nueva clase en la plataforma mediante la Cloud Function v2 'createManualLesson'
 * Garantiza la serialización atómica de horarios con teacherDailySchedule y evita solapamientos.
 */
export async function createLesson(payload: CreateLessonPayload): Promise<string> {
  // 1. Verificación de autenticación del profesor
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Debés iniciar sesión en MusicKids para crear una clase.');
  }

  // 2. Extraer fecha (YYYY-MM-DD) y hora (HH:mm)
  let dateStr = payload.dateStr?.trim();
  let startTimeStr = payload.startTime?.trim();

  if (!dateStr || !startTimeStr) {
    if (!payload.date) {
      throw new Error('Debés indicar la fecha y hora de la clase.');
    }
    const dateObj =
      payload.date instanceof Timestamp
        ? payload.date.toDate()
        : payload.date instanceof Date
        ? payload.date
        : new Date(payload.date);

    if (isNaN(dateObj.getTime())) {
      throw new Error('La fecha de la clase no es válida.');
    }

    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    if (!dateStr) dateStr = `${y}-${m}-${d}`;

    const h = String(dateObj.getHours()).padStart(2, '0');
    const min = String(dateObj.getMinutes()).padStart(2, '0');
    if (!startTimeStr) startTimeStr = `${h}:${min}`;
  }

  // 3. Generar idempotencyKey estable por intento de creación
  const stableIdempotencyKey =
    payload.idempotencyKey?.trim() ||
    `man_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  // 4. Adaptar payload al contrato estricto de la Cloud Function
  // NOTA DE SEGURIDAD: NO se envían teacherId, meetUrl ni meetSpaceName como autoridad desde el cliente.
  const functionPayload: CreateManualLessonCallablePayload = {
    studentId: payload.studentId.trim(),
    title: payload.title.trim(),
    date: dateStr,
    startTime: startTimeStr,
    duration: 45,
    idempotencyKey: stableIdempotencyKey,
  };

  const createManualLessonFn = httpsCallable<
    CreateManualLessonCallablePayload,
    CreateManualLessonCallableResponse
  >(functions, 'createManualLesson');

  // 5. Invocación con reintento automático seguro en fallos transitorios de red
  // utilizando exactamente la misma idempotencyKey
  let lastError: any = null;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await createManualLessonFn(functionPayload);
      if (response.data && response.data.lessonId) {
        return response.data.lessonId;
      }
      throw new Error('Respuesta del servidor incompleta sin identificador de clase.');
    } catch (err: any) {
      lastError = err;
      const code = (err?.code || '').replace('functions/', '').toLowerCase();

      // Solo reintentar automáticamente si es un fallo de conectividad transitorio ('unavailable')
      if (attempt < maxAttempts && code === 'unavailable') {
        await new Promise((resolve) => setTimeout(resolve, 800));
        continue;
      }

      break;
    }
  }

  // 6. Manejo y formateo de errores comprensibles para el usuario
  const userFriendlyMessage = formatManualLessonError(lastError);
  throw new Error(userFriendlyMessage);
}

/**
 * Helper para resolver y poblar los nombres de profesor y alumno en una lista de clases
 * sin realizar lecturas cruzadas de documentos privados de terceros en `users`.
 *
 * Prioridad:
 * 1. `teacherName` / `studentName` ya almacenados en el documento de la clase.
 * 2. Perfil propio del usuario autenticado (cuando coincide con `teacherId` o `studentId`).
 * 3. Cloud Functions autorizadas (`getPublicTeachers` en lotes <= 30 y `getTeacherStudentsDirectory`).
 * 4. Respaldo seguro `'Profesor'` / `'Alumno'` sin exponer `email` ni `birthDate`.
 */
export async function populateLessonUsers(lessons: Lesson[]): Promise<Lesson[]> {
  if (lessons.length === 0) return [];

  const currentUser = auth.currentUser;
  const currentUid = currentUser?.uid || null;

  const teacherNameById = new Map<string, string>();
  const studentNameById = new Map<string, string>();

  // 1. Aprovechar nombres ya almacenados en las clases
  for (const lesson of lessons) {
    if (lesson.teacherId && typeof lesson.teacherName === 'string' && lesson.teacherName.trim()) {
      teacherNameById.set(lesson.teacherId, lesson.teacherName.trim());
    }
    if (lesson.studentId && typeof lesson.studentName === 'string' && lesson.studentName.trim()) {
      studentNameById.set(lesson.studentId, lesson.studentName.trim());
    }
  }

  // 2. Resolver nombre propio (solo documento del usuario autenticado, nunca terceros)
  if (currentUid) {
    const needsOwnTeacherName = lessons.some(
      (l) => l.teacherId === currentUid && !teacherNameById.has(currentUid)
    );
    const needsOwnStudentName = lessons.some(
      (l) => l.studentId === currentUid && !studentNameById.has(currentUid)
    );

    if (needsOwnTeacherName || needsOwnStudentName) {
      let ownName = currentUser?.displayName?.trim() || '';
      if (!ownName) {
        try {
          const ownProfile = await fetchUserProfile(currentUid);
          ownName = ownProfile?.name?.trim() || '';
        } catch {
          // Respaldo seguro si falla la lectura propia
        }
      }
      if (ownName) {
        if (needsOwnTeacherName) teacherNameById.set(currentUid, ownName);
        if (needsOwnStudentName) studentNameById.set(currentUid, ownName);
      }
    }
  }

  // 3. Identificar profesores y alumnos de terceros sin nombre almacenado
  const missingTeacherIds = Array.from(
    new Set(
      lessons
        .map((l) => l.teacherId)
        .filter((tid): tid is string => Boolean(tid) && tid !== currentUid && !teacherNameById.has(tid))
    )
  );

  const missingStudentIdsForTeacher =
    currentUid &&
    lessons.some(
      (l) =>
        l.teacherId === currentUid &&
        Boolean(l.studentId) &&
        l.studentId !== currentUid &&
        !studentNameById.has(l.studentId)
    );

  try {
    const [publicTeachers, teacherStudentsDir] = await Promise.all([
      missingTeacherIds.length > 0
        ? fetchPublicTeachersByIds(missingTeacherIds).catch((err) => {
            console.warn('Aviso al resolver nombres de profesores en clases:', err);
            return [];
          })
        : Promise.resolve([]),
      missingStudentIdsForTeacher
        ? fetchTeacherStudentsDirectory().catch((err) => {
            console.warn('Aviso al resolver nombres de alumnos vinculados en clases:', err);
            return { activeStudents: [], historicalStudents: [] };
          })
        : Promise.resolve(null),
    ]);

    for (const teacher of publicTeachers) {
      if (teacher?.uid && teacher?.name?.trim()) {
        teacherNameById.set(teacher.uid, teacher.name.trim());
      }
    }

    if (teacherStudentsDir) {
      for (const st of [
        ...teacherStudentsDir.activeStudents,
        ...teacherStudentsDir.historicalStudents,
      ]) {
        if (st?.uid && st?.name?.trim()) {
          studentNameById.set(st.uid, st.name.trim());
        }
      }
    }

    return lessons.map((lesson) => {
      const resolvedTeacherName =
        (typeof lesson.teacherName === 'string' && lesson.teacherName.trim()) ||
        teacherNameById.get(lesson.teacherId) ||
        'Profesor';
      const resolvedStudentName =
        (typeof lesson.studentName === 'string' && lesson.studentName.trim()) ||
        studentNameById.get(lesson.studentId) ||
        'Alumno';

      return {
        ...lesson,
        meetUrl: lesson.meetUrl,
        teacherName: resolvedTeacherName,
        teacherEmail: '',
        studentName: resolvedStudentName,
        studentEmail: '',
      };
    });
  } catch (error) {
    console.error('Error al resolver nombres de usuarios en clases:', error);
    return lessons.map((lesson) => ({
      ...lesson,
      teacherName:
        (typeof lesson.teacherName === 'string' && lesson.teacherName.trim()) || 'Profesor',
      teacherEmail: '',
      studentName:
        (typeof lesson.studentName === 'string' && lesson.studentName.trim()) || 'Alumno',
      studentEmail: '',
    }));
  }
}

/**
 * Obtiene todas las clases creadas por un profesor específico, ordenadas por fecha
 */
export async function getTeacherLessons(teacherId: string): Promise<Lesson[]> {
  const path = 'lessons';
  try {
    const q = query(collection(db, path), where('teacherId', '==', teacherId));
    const querySnapshot = await getDocs(q);
    const rawLessons: Lesson[] = [];

    querySnapshot.forEach((docSnap) => {
      rawLessons.push({
        id: docSnap.id,
        ...(docSnap.data() as Omit<Lesson, 'id'>),
      });
    });

    // Ordenar cronológicamente en memoria por fecha (ascendente)
    rawLessons.sort((a, b) => {
      const timeA = a.date?.toMillis ? a.date.toMillis() : 0;
      const timeB = b.date?.toMillis ? b.date.toMillis() : 0;
      return timeA - timeB;
    });

    return await populateLessonUsers(rawLessons);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Obtiene todas las clases asignadas a un alumno específico, ordenadas por fecha
 */
export async function getStudentLessons(studentId: string): Promise<Lesson[]> {
  const path = 'lessons';
  try {
    const q = query(collection(db, path), where('studentId', '==', studentId));
    const querySnapshot = await getDocs(q);
    const rawLessons: Lesson[] = [];

    querySnapshot.forEach((docSnap) => {
      rawLessons.push({
        id: docSnap.id,
        ...(docSnap.data() as Omit<Lesson, 'id'>),
      });
    });

    // Ordenar cronológicamente en memoria por fecha (ascendente)
    rawLessons.sort((a, b) => {
      const timeA = a.date?.toMillis ? a.date.toMillis() : 0;
      const timeB = b.date?.toMillis ? b.date.toMillis() : 0;
      return timeA - timeB;
    });

    return await populateLessonUsers(rawLessons);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Obtiene una clase individual por su ID, resolviendo los nombres de profesor y alumno
 */
export async function getLessonById(lessonId: string): Promise<Lesson | null> {
  const path = `lessons/${lessonId}`;
  try {
    const docRef = doc(db, 'lessons', lessonId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      return null;
    }

    const rawLesson: Lesson = {
      id: docSnap.id,
      ...(docSnap.data() as Omit<Lesson, 'id'>),
    };

    const populated = await populateLessonUsers([rawLesson]);
    return populated[0] || rawLesson;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}
