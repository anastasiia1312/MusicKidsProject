/**
 * Cloud Functions v2 - MusicKids Backend
 * Subbloque 6B.3.1: Infraestructura y verificación
 * Subbloque 6B.3.3: Creación atómica de reservas mensuales
 */

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type {
  CreateMonthlyBookingPayload,
  CreateMonthlyBookingResponse,
  CreateManualLessonPayload,
  CreateManualLessonResponse,
  ConfirmMonthlyBookingPaymentPayload,
  ConfirmMonthlyBookingPaymentResponse,
  GetTeacherPublicAvailabilityPayload,
  GetTeacherPublicAvailabilityResponse,
  ExpireMonthlyBookingsPayload,
  ExpireMonthlyBookingsResponse,
  ProvisionMonthlyBookingMeetPayload,
  ProvisionMonthlyBookingMeetResponse,
  GetPendingBookingBankDetailsPayload,
  GetPendingBookingBankDetailsResponse,
  RescheduleLessonPayload,
  RescheduleLessonResponse,
  AdminCreateUserPayload,
  AdminCreateUserResponse,
  AdminUpdateUserPayload,
  AdminUpdateUserResponse,
  GetPublicTeachersPayload,
  GetPublicTeachersResponse,
  GetTeacherStudentsDirectoryPayload,
  GetTeacherStudentsDirectoryResponse,
  CreateTaskCallablePayload,
  CreateTaskCallableResponse,
} from './types';
import {
  createMonthlyBookingTransaction,
  confirmMonthlyBookingPaymentTransaction,
  getTeacherPublicAvailabilityHelper,
  expireMonthlyBookingsBatch,
  expireSinglePendingMonthlyBookingForUser,
  provisionMonthlyBookingMeetService,
  getPendingBookingBankDetailsService,
} from './monthlyBookingService';
import { createManualLessonTransaction } from './manualLessonService';
import { rescheduleLessonTransaction } from './rescheduleLessonService';
import { adminCreateUserService, adminUpdateUserService } from './adminUserService';
import {
  getPublicTeachersService,
  getTeacherStudentsDirectoryService,
} from './userDirectoryService';
import { createTaskTransaction } from './taskService';

// Inicializar Firebase Admin SDK si no fue inicializado previamente
if (getApps().length === 0) {
  initializeApp();
}

const db = getFirestore();
const adminAuth = getAuth();

/**
 * Función Callable mínima de prueba para verificar conectividad y autenticación
 * en Firebase Cloud Functions v2 sin efectos secundarios ni acceso a datos sensibles.
 */
export const healthCheckMusicKids = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request) => {
    // 1. Verificación estricta de autenticación del llamador
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe estar autenticado en MusicKids para acceder a este servicio.'
      );
    }

    // 2. Respuesta segura sin datos bancarios ni operaciones de base de datos
    return {
      status: 'ok',
      service: 'MusicKids Cloud Functions v2',
      timestamp: new Date().toISOString(),
      authenticated: true,
      uid: request.auth.uid,
      message: 'Servicio operativo y listo para futuras transacciones de abonos mensuales.',
    };
  }
);

/**
 * Cloud Function v2: Creación atómica de reservas mensuales (SUBBLOQUE 6B.3.3)
 *
 * Características de seguridad y consistencia:
 * - Autenticación verificada en servidor (request.auth.uid).
 * - Protección contra suplantación (data.studentId !== request.auth.uid).
 * - Validación inmutable de tarifas y horarios en el servidor.
 * - Validación estricta "todo o nada" sobre todas las ocurrencias del mes.
 * - Concurrencia serializada mediante teacherDailySchedule y teacherSlotLocks.
 * - Creación simultánea del abono y de las lecciones vinculadas.
 * - Estado inicial: 'pending_payment_confirmation'.
 */
export const createMonthlyBooking = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<CreateMonthlyBookingResponse> => {
    // 1. Verificación obligatoria de autenticación
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como alumno para solicitar una reserva mensual.'
      );
    }

    const authenticatedStudentId = request.auth.uid;
    const data = request.data as CreateMonthlyBookingPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError('invalid-argument', 'Los datos de la reserva son requeridos.');
    }

    // 2. Comprobación de identidad: Un alumno no puede reservar a nombre de otro
    if (data.studentId && data.studentId.trim() !== authenticatedStudentId) {
      throw new HttpsError(
        'permission-denied',
        'No tiene autorización para crear reservas en nombre de otro usuario.'
      );
    }

    // 3. Ejecutar transacción atómica en Firestore con Admin SDK
    return await createMonthlyBookingTransaction(db, authenticatedStudentId, data);
  }
);

/**
 * Cloud Function v2: Creación transaccional de clases individuales manuales por el profesor
 * SUBBLOQUE 6B.3.3.4.A: Unificación de reservas manuales y mensuales
 *
 * Características de seguridad y consistencia:
 * - Autenticación verificada en servidor (request.auth.uid).
 * - Verificación de rol docente activo (role === 'teacher' && status !== 'disabled').
 * - Utilización obligatoria de request.auth.uid como teacherId (imposible suplantar).
 * - Verificación de alumno existente y activo (role === 'student' && status !== 'disabled').
 * - Validación estricta de fecha, hora y duración (45 minutos para clases nuevas).
 * - Control de excepciones de calendario del profesor (asueto, vacaciones, bloqueos).
 * - Detección transaccional de colisiones contra el coordinador 'teacherDailySchedule'.
 * - Serialización atómica con reservas mensuales y otras clases manuales.
 * - Soporte de idempotencia (idempotencyKey).
 */
export const createManualLesson = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<CreateManualLessonResponse> => {
    // 1. Verificación obligatoria de autenticación
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como profesor para crear una clase.'
      );
    }

    const authenticatedTeacherId = request.auth.uid;
    const data = request.data as CreateManualLessonPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError('invalid-argument', 'Los datos de la clase son requeridos.');
    }

    // 2. Ejecutar transacción atómica en Firestore con Admin SDK
    return await createManualLessonTransaction(db, authenticatedTeacherId, data);
  }
);

/**
 * Cloud Function v2: Confirmación de pago de abono mensual por el profesor (SUBBLOQUE 6B.5)
 *
 * Características:
 * - Autenticación estricta: solo el profesor titular puede confirmar el pago.
 * - Validación de plazo de 24 horas: rechaza abonos expirados.
 * - Transición atómica de estados a 'confirmed'.
 * - Vincula Google Meet oficial de forma permanente para el alumno.
 */
export const confirmMonthlyBookingPayment = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<ConfirmMonthlyBookingPaymentResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como profesor para confirmar pagos de abonos.'
      );
    }

    const authenticatedTeacherId = request.auth.uid;
    const data = request.data as ConfirmMonthlyBookingPaymentPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError('invalid-argument', 'Los datos de la confirmación son requeridos.');
    }

    try {
      return await confirmMonthlyBookingPaymentTransaction(db, authenticatedTeacherId, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar confirmMonthlyBookingPayment:', err);
      throw new HttpsError(
        'internal',
        'No se pudo confirmar el pago del abono en este momento.'
      );
    }
  }
);

/**
 * Cloud Function v2: Consulta pública sanitizada de disponibilidad (SUBBLOQUE 6B.5)
 *
 * Características:
 * - Devuelve franjas ocupadas y fechas bloqueadas para el calendario de selección del alumno.
 * - Cero datos privados expuestos (NO expone studentId, bookingId ni nombres).
 * - Excluye automáticamente reservas de 24 horas que ya hayan expirado.
 * - Resuelve el warning de permisos de teacherSlotLocks.
 */
export const getTeacherPublicAvailability = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<GetTeacherPublicAvailabilityResponse> => {
    const data = request.data as GetTeacherPublicAvailabilityPayload;

    if (!data || !data.teacherId || !data.month) {
      throw new HttpsError(
        'invalid-argument',
        'El identificador del profesor y el mes (YYYY-MM) son obligatorios.'
      );
    }

    return await getTeacherPublicAvailabilityHelper(db, data.teacherId, data.month);
  }
);

/**
 * Cloud Function v2 Programada (Scheduler): Expiración automática de abonos mensuales
 * Ejecución cada 5 minutos en zona horaria America/Argentina/Buenos_Aires.
 *
 * Características:
 * - Detecta abonos en 'pending_payment_confirmation' o 'pending_payment' con expiresAt <= now.
 * - Idempotente: libera los horarios y pasa el abono y sus lecciones a 'expired'.
 * - No afecta abonos confirmados ni reservas canceladas.
 * - Concurrencia segura: serialización atómica en Firestore.
 */
export const expirePendingMonthlyBookingsScheduled = onSchedule(
  {
    schedule: 'every 5 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    region: 'us-central1',
  },
  async () => {
    try {
      const result = await expireMonthlyBookingsBatch(db);
      if (result.expiredCount > 0) {
        console.log(`[Scheduler] Expiración automática: ${result.expiredCount} abono(s) expirado(s).`);
      }
    } catch (err) {
      console.error('[Scheduler] Error en expiración automática de abonos:', err);
    }
  }
);

/**
 * Cloud Function v2 Callable: Expiración individual bajo demanda de un abono mensual vencido (SEC-04)
 * Requiere usuario activo titular (profesor o alumno) y bookingId obligatorio.
 */
export const expirePendingMonthlyBookingsCallable = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<ExpireMonthlyBookingsResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión en MusicKids para ejecutar esta operación.'
      );
    }

    const data = request.data as ExpireMonthlyBookingsPayload;
    if (!data || typeof data !== 'object') {
      throw new HttpsError(
        'invalid-argument',
        'El identificador de la reserva mensual es obligatorio.'
      );
    }

    try {
      return await expireSinglePendingMonthlyBookingForUser(db, request.auth.uid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al ejecutar expirePendingMonthlyBookingsCallable:', err);
      throw new HttpsError(
        'internal',
        'No se pudo procesar la expiración de la reserva en este momento.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable: Provisión idempotente de sala única de Google Meet
 * por abono mensual confirmado (Etapa 2 Google Meet).
 *
 * - Verifica autenticación (request.auth.uid), pertenencia del profesor,
 *   estado 'confirmed' e idempotencia por bookingId.
 * - Utiliza bloqueo persistente en Firestore (sin llamadas externas dentro de transacciones).
 * - Crea la sala vía Google Meet REST API v2 usando el token OAuth del profesor
 *   y propaga meetUrl + meetSpaceName al abono y todas sus lessons.
 */
export const provisionMonthlyBookingMeet = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<ProvisionMonthlyBookingMeetResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como profesor para generar la sala de Google Meet del abono.'
      );
    }

    const authenticatedTeacherId = request.auth.uid;
    const data = request.data as ProvisionMonthlyBookingMeetPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError(
        'invalid-argument',
        'Los datos para provisionar la sala de Google Meet son obligatorios.'
      );
    }

    try {
      return await provisionMonthlyBookingMeetService(db, authenticatedTeacherId, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error al procesar provisionMonthlyBookingMeet:', err);
      throw new HttpsError(
        'internal',
        err?.message || 'Error interno al provisionar la sala de Google Meet.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable (solo lectura):
 * Devuelve los datos bancarios del profesor únicamente al alumno autenticado
 * que posee una reserva mensual pendiente de confirmación y vigente (<= 24h).
 */
export const getPendingBookingBankDetails = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<GetPendingBookingBankDetailsResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como alumno para consultar los datos bancarios de su reserva.'
      );
    }

    const authenticatedStudentId = request.auth.uid;
    const data = request.data as GetPendingBookingBankDetailsPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError(
        'invalid-argument',
        'El identificador de la reserva mensual es obligatorio.'
      );
    }

    try {
      return await getPendingBookingBankDetailsService(db, authenticatedStudentId, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error al procesar getPendingBookingBankDetails (sin datos sensibles).');
      throw new HttpsError(
        'internal',
        'No se pudieron consultar los datos bancarios en este momento.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable: Reprogramación atómica de una clase individual
 * (clases de abonos mensuales confirmados o clases manuales válidas).
 *
 * - Permitida únicamente para el profesor o alumno titular autenticado y activo.
 * - Anticipación mínima de 24 horas respecto al horario original y al horario destino.
 * - Control optimista obligatorio vía expectedOldDateMs.
 * - Actualización atómica de lessons, monthlyBookings (cuando corresponde),
 *   teacherDailySchedule y teacherSlotLocks.
 */
export const rescheduleLesson = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<RescheduleLessonResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión para reprogramar una clase.'
      );
    }

    const authenticatedUid = request.auth.uid;
    const data = request.data as RescheduleLessonPayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError(
        'invalid-argument',
        'Los datos para reprogramar la clase son obligatorios.'
      );
    }

    try {
      return await rescheduleLessonTransaction(db, authenticatedUid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error al procesar rescheduleLesson:', err);
      throw new HttpsError(
        'internal',
        err?.message || 'Error interno al reprogramar la clase.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable: Creación de usuarios (Profesor o Alumno) desde el Panel de Administración.
 * - Protegida por autenticación y verificación de administrador activo en servidor.
 * - Crea la cuenta en Firebase Authentication y Firestore con el mismo UID sin alterar la sesión del admin.
 * - Revierte la cuenta en Authentication si falla Firestore para evitar usuarios huérfanos.
 */
export const adminCreateUser = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<AdminCreateUserResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como administrador para crear usuarios.'
      );
    }

    const callerUid = request.auth.uid;
    const data = request.data as AdminCreateUserPayload;

    try {
      return await adminCreateUserService(db, adminAuth, callerUid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar adminCreateUser (sin credenciales).');
      throw new HttpsError('internal', 'No se pudo crear el usuario en este momento.');
    }
  }
);

/**
 * Cloud Function v2 Callable: Modificación de datos básicos de usuarios existentes
 * (nombre y apellido, correo electrónico y fecha de nacimiento) desde el Panel de Administración.
 * - Restringida a administradores activos y exclusivamente a usuarios con rol Profesor o Alumno.
 * - Prohíbe modificar el rol y mantiene sincronizados Authentication y Firestore con rollback seguro.
 */
export const adminUpdateUser = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<AdminUpdateUserResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como administrador para editar usuarios.'
      );
    }

    const callerUid = request.auth.uid;
    const data = request.data as AdminUpdateUserPayload;

    try {
      return await adminUpdateUserService(db, adminAuth, callerUid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar adminUpdateUser.');
      throw new HttpsError('internal', 'No se pudo actualizar el usuario en este momento.');
    }
  }
);

/**
 * Cloud Function v2 Callable (solo lectura - SEC-01):
 * Consulta segura de perfiles públicos de profesores activos con proyección estricta
 * por lista blanca (sin datos personales privados ni cuentas desactivadas).
 */
export const getPublicTeachers = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<GetPublicTeachersResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión en MusicKids para consultar el catálogo de profesores.'
      );
    }

    const callerUid = request.auth.uid;
    const data = request.data as GetPublicTeachersPayload | undefined;

    try {
      return await getPublicTeachersService(db, callerUid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar getPublicTeachers.');
      throw new HttpsError(
        'internal',
        'No se pudo consultar el catálogo de profesores en este momento.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable (solo lectura - SEC-01):
 * Devuelve exclusivamente { uid, name } de los alumnos vinculados al profesor autenticado
 * mediante abonos mensuales confirmados (`monthlyBookings` con `status === 'confirmed'`),
 * separando alumnos activos (elegibles para nuevas operaciones) e históricos (solo lectura).
 */
export const getTeacherStudentsDirectory = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<GetTeacherStudentsDirectoryResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como profesor para consultar sus alumnos vinculados.'
      );
    }

    const callerUid = request.auth.uid;
    const data = request.data as GetTeacherStudentsDirectoryPayload | undefined;

    try {
      return await getTeacherStudentsDirectoryService(db, callerUid, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar getTeacherStudentsDirectory.');
      throw new HttpsError(
        'internal',
        'No se pudo consultar el directorio de alumnos vinculados en este momento.'
      );
    }
  }
);

/**
 * Cloud Function v2 Callable (SEC-01):
 * Creación segura y transaccional de tareas por profesores activos exclusivamente para
 * alumnos activos vinculados mediante un abono mensual confirmado.
 */
export const createTask = onCall(
  {
    region: 'us-central1',
    cors: true,
  },
  async (request): Promise<CreateTaskCallableResponse> => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError(
        'unauthenticated',
        'Debe iniciar sesión como profesor para crear una tarea.'
      );
    }

    const authenticatedTeacherId = request.auth.uid;
    const data = request.data as CreateTaskCallablePayload;

    if (!data || typeof data !== 'object') {
      throw new HttpsError('invalid-argument', 'Los datos de la tarea son requeridos.');
    }

    try {
      return await createTaskTransaction(db, authenticatedTeacherId, data);
    } catch (err: any) {
      if (err instanceof HttpsError) {
        throw err;
      }
      console.error('Error interno al procesar createTask.');
      throw new HttpsError('internal', 'No se pudo crear la tarea en este momento.');
    }
  }
);


