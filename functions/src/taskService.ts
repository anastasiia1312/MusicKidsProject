/**
 * Servicio backend transaccional para creación segura de tareas (SEC-01).
 *
 * Principios de seguridad:
 * - Solo profesores autenticados con perfil existente y cuenta activa (`role === 'teacher'`,
 *   `isDirectoryUserActive`) pueden crear tareas.
 * - Solo pueden asignar tareas a alumnos activos (`role === 'student'`, `isDirectoryUserActive`)
 *   con vínculo verificado mediante un abono mensual confirmado (`monthlyBookings` con
 *   `teacherId === callerUid`, `studentId === targetStudentId` y `status === 'confirmed'`).
 * - Revalidación atómica dentro de `db.runTransaction` (protección contra TOCTOU).
 * - Rechaza campos de identidad o inesperados enviados por el cliente y construye el documento
 *   con una lista explícita de campos permitidos (sin spread del payload ni `studentEmail`).
 * - Resuelve `teacherName` y `studentName` exclusivamente desde el servidor.
 * - Soporta `taskId` opcional validado para preservar el flujo de adjuntos en Storage y
 *   garantizar idempotencia ante reintentos o doble envío sin sobrescribir tareas ajenas ni distintas.
 */

import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import type {
  CreateTaskCallablePayload,
  CreateTaskCallableResponse,
} from './types';
import {
  isSafeDirectoryDocumentId,
  isDirectoryUserActive,
  findConfirmedMonthlyBookingRefForPair,
} from './userDirectoryService';

const ALLOWED_CREATE_TASK_PAYLOAD_KEYS = new Set([
  'studentId',
  'title',
  'description',
  'taskId',
]);

/**
 * Formato compatible simultáneamente con Firestore Document ID,
 * Firebase Storage (`tasks/{teacherId}/{taskId}/{fileName}`) y
 * `notificationStates` (`sourceId.matches('^[A-Za-z0-9._-]{1,128}$')`).
 */
const SAFE_TASK_ID_REGEX = /^[A-Za-z0-9._-]{1,128}$/;

const MIN_TASK_TITLE_LENGTH = 3;
const MAX_TASK_TITLE_LENGTH = 150;
const MIN_TASK_DESCRIPTION_LENGTH = 5;
const MAX_TASK_DESCRIPTION_LENGTH = 10000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidTaskDocumentId(value: unknown): value is string {
  if (!isSafeDirectoryDocumentId(value)) return false;
  const trimmed = value.trim();
  return SAFE_TASK_ID_REGEX.test(trimmed);
}

/**
 * Ejecuta la creación atómica y autorizada de una tarea en `tasks/{taskId}`.
 */
export async function createTaskTransaction(
  db: admin.firestore.Firestore,
  authenticatedTeacherId: string,
  rawPayload: CreateTaskCallablePayload | unknown
): Promise<CreateTaskCallableResponse> {
  // 1. Verificar identidad autenticada del llamador
  if (!isSafeDirectoryDocumentId(authenticatedTeacherId)) {
    throw new HttpsError(
      'unauthenticated',
      'Debe iniciar sesión como profesor para crear una tarea.'
    );
  }
  const sanitizedTeacherId = authenticatedTeacherId.trim();

  // 2. Validar forma del payload y rechazar estrictamente campos no permitidos o manipulados
  if (!isPlainObject(rawPayload)) {
    throw new HttpsError(
      'invalid-argument',
      'Los datos de la tarea son obligatorios y deben tener un formato válido.'
    );
  }

  for (const key of Object.keys(rawPayload)) {
    if (!ALLOWED_CREATE_TASK_PAYLOAD_KEYS.has(key)) {
      throw new HttpsError(
        'invalid-argument',
        'La solicitud contiene campos no permitidos para crear una tarea.'
      );
    }
  }

  // 3. Verificación temprana del perfil del llamador (profesor activo)
  const teacherRef = db.doc(`users/${sanitizedTeacherId}`);
  const teacherSnap = await teacherRef.get();
  if (!teacherSnap.exists) {
    throw new HttpsError(
      'permission-denied',
      'No se encontró un perfil de profesor válido para esta cuenta.'
    );
  }
  const teacherData = teacherSnap.data() as Record<string, unknown> | undefined;
  if (!teacherData || teacherData.role !== 'teacher' || !isDirectoryUserActive(teacherData)) {
    throw new HttpsError(
      'permission-denied',
      'Solo profesores activos pueden crear tareas.'
    );
  }

  // 4. Validación estricta de identificadores y campos del contrato real de tasks
  if (!isSafeDirectoryDocumentId(rawPayload.studentId)) {
    throw new HttpsError(
      'invalid-argument',
      'Debés seleccionar un alumno válido para asignarle la tarea.'
    );
  }
  const sanitizedStudentId = rawPayload.studentId.trim();

  if (sanitizedStudentId === sanitizedTeacherId) {
    throw new HttpsError(
      'invalid-argument',
      'Un profesor no puede asignarse una tarea a sí mismo.'
    );
  }

  if (typeof rawPayload.title !== 'string') {
    throw new HttpsError(
      'invalid-argument',
      'El título de la tarea debe ser un texto válido.'
    );
  }
  const trimmedTitle = rawPayload.title.trim();
  if (
    trimmedTitle.length < MIN_TASK_TITLE_LENGTH ||
    trimmedTitle.length > MAX_TASK_TITLE_LENGTH
  ) {
    throw new HttpsError(
      'invalid-argument',
      'El título de la tarea debe tener entre 3 y 150 caracteres.'
    );
  }
  if (/[\x00-\x1f\x7f]/.test(trimmedTitle)) {
    throw new HttpsError(
      'invalid-argument',
      'El título de la tarea contiene caracteres de control no permitidos.'
    );
  }

  if (typeof rawPayload.description !== 'string') {
    throw new HttpsError(
      'invalid-argument',
      'La descripción de la tarea debe ser un texto válido.'
    );
  }
  const trimmedDescription = rawPayload.description.trim();
  if (
    trimmedDescription.length < MIN_TASK_DESCRIPTION_LENGTH ||
    trimmedDescription.length > MAX_TASK_DESCRIPTION_LENGTH
  ) {
    throw new HttpsError(
      'invalid-argument',
      'La descripción debe contener entre 5 y 10.000 caracteres.'
    );
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmedDescription)) {
    throw new HttpsError(
      'invalid-argument',
      'La descripción contiene caracteres de control no permitidos.'
    );
  }

  let sanitizedTaskId: string | null = null;
  if (rawPayload.taskId !== undefined) {
    if (!isValidTaskDocumentId(rawPayload.taskId)) {
      throw new HttpsError(
        'invalid-argument',
        'El identificador de tarea proporcionado no es válido.'
      );
    }
    sanitizedTaskId = rawPayload.taskId.trim();
  }

  // 5. Verificar vínculo por abono mensual confirmado ANTES de inspeccionar `users/{studentId}`
  //    (evita filtrar existencia o estado de cuentas no vinculadas al profesor)
  const confirmedBookingRef = await findConfirmedMonthlyBookingRefForPair(
    db,
    sanitizedTeacherId,
    sanitizedStudentId
  );
  if (!confirmedBookingRef) {
    throw new HttpsError(
      'permission-denied',
      'Solo podés asignar tareas a alumnos que hayan confirmado previamente un abono mensual con vos.'
    );
  }

  // 6. Verificar que el alumno exista, tenga rol 'student' y cuenta activa
  const studentRef = db.doc(`users/${sanitizedStudentId}`);
  const studentSnap = await studentRef.get();
  if (!studentSnap.exists) {
    throw new HttpsError(
      'failed-precondition',
      'El alumno seleccionado no tiene una cuenta activa disponible.'
    );
  }
  const studentData = studentSnap.data() as Record<string, unknown> | undefined;
  if (!studentData || studentData.role !== 'student' || !isDirectoryUserActive(studentData)) {
    throw new HttpsError(
      'failed-precondition',
      'El alumno seleccionado no está activo o disponible para recibir nuevas tareas.'
    );
  }

  // 7. Creación atómica con revalidación completa dentro de la transacción (protección TOCTOU)
  const taskRef = sanitizedTaskId
    ? db.doc(`tasks/${sanitizedTaskId}`)
    : db.collection('tasks').doc();

  return await db.runTransaction(async (transaction) => {
    const [txTeacherSnap, txStudentSnap, txBookingSnap, txTaskSnap] = await Promise.all([
      transaction.get(teacherRef),
      transaction.get(studentRef),
      transaction.get(confirmedBookingRef),
      transaction.get(taskRef),
    ]);

    // 7a. Revalidar profesor activo
    const txTeacherData = txTeacherSnap.exists
      ? (txTeacherSnap.data() as Record<string, unknown>)
      : undefined;
    if (
      !txTeacherData ||
      txTeacherData.role !== 'teacher' ||
      !isDirectoryUserActive(txTeacherData)
    ) {
      throw new HttpsError(
        'permission-denied',
        'Solo profesores activos pueden crear tareas.'
      );
    }

    // 7b. Revalidar vínculo de abono mensual confirmado
    const txBookingData = txBookingSnap.exists
      ? (txBookingSnap.data() as Record<string, unknown>)
      : undefined;
    if (
      !txBookingData ||
      txBookingData.teacherId !== sanitizedTeacherId ||
      txBookingData.studentId !== sanitizedStudentId ||
      txBookingData.status !== 'confirmed'
    ) {
      throw new HttpsError(
        'permission-denied',
        'Solo podés asignar tareas a alumnos que hayan confirmado previamente un abono mensual con vos.'
      );
    }

    // 7c. Revalidar alumno activo con rol 'student'
    const txStudentData = txStudentSnap.exists
      ? (txStudentSnap.data() as Record<string, unknown>)
      : undefined;
    if (
      !txStudentData ||
      txStudentData.role !== 'student' ||
      !isDirectoryUserActive(txStudentData)
    ) {
      throw new HttpsError(
        'failed-precondition',
        'El alumno seleccionado no está activo o disponible para recibir nuevas tareas.'
      );
    }

    // 7d. Protección de idempotencia ante reintentos / doble envío y contra colisión de IDs
    if (txTaskSnap.exists) {
      const existingTaskData = txTaskSnap.data() as Record<string, unknown> | undefined;
      const isSameOwnerAndPayload =
        existingTaskData &&
        existingTaskData.teacherId === sanitizedTeacherId &&
        existingTaskData.studentId === sanitizedStudentId &&
        existingTaskData.title === trimmedTitle &&
        existingTaskData.description === trimmedDescription;

      if (isSameOwnerAndPayload) {
        return { taskId: taskRef.id };
      }

      throw new HttpsError(
        'already-exists',
        'El identificador de tarea ya fue utilizado. Intentá crear la tarea nuevamente.'
      );
    }

    // 7e. Resolver nombres exclusivamente desde el servidor
    const resolvedTeacherName =
      typeof txTeacherData.name === 'string' && txTeacherData.name.trim().length > 0
        ? txTeacherData.name.trim()
        : 'Profesor MusicKids';

    const resolvedStudentName =
      typeof txStudentData.name === 'string' && txStudentData.name.trim().length > 0
        ? txStudentData.name.trim()
        : 'Alumno';

    // 7f. Construcción explícita por lista blanca (sin spread del payload ni studentEmail)
    const taskDocument = {
      title: trimmedTitle,
      description: trimmedDescription,
      teacherId: sanitizedTeacherId,
      teacherName: resolvedTeacherName,
      studentId: sanitizedStudentId,
      studentName: resolvedStudentName,
      attachments: [],
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    transaction.set(taskRef, taskDocument);

    return { taskId: taskRef.id };
  });
}
