/**
 * Tipos de datos para Cloud Functions v2 de MusicKids
 * SUBBLOQUE 6B.3.3: Creación atómica de reservas mensuales
 */

export interface CreateMonthlyBookingPayload {
  teacherId: string;
  month: string; // Formato "YYYY-MM" (ej: "2026-03")
  recurringSlotIds: string[]; // 1 a 3 IDs de teacherRecurringSlots
  weeklyFrequency: 1 | 2 | 3;
  idempotencyKey?: string;
  studentId?: string; // Opcional en el payload, si viene debe ser idéntico a request.auth.uid
}

export interface ProjectedClassOccurrence {
  date: string; // "YYYY-MM-DD"
  startTime: string; // "HH:mm"
  endTime: string; // "HH:mm"
  duration: 45;
  formattedDate: string;
  recurringSlotId: string;
}

export interface CreateMonthlyBookingResponse {
  success: boolean;
  bookingId: string;
  status: 'pending_payment_confirmation';
  totalPrice: number;
  currency: 'ARS';
  totalLessons: number;
  occurrences: ProjectedClassOccurrence[];
  lessonIds: string[];
  expiresAt: string; // ISO 8601 string
  message: string;
  bankDetails?: {
    alias: string;
    cbuCvu: string;
    accountHolder: string;
    bankName?: string;
  } | null;
}

export interface DailyIntervalSlot {
  startTime: string;
  endTime: string;
  startMinutes: number;
  endMinutes: number;
  bookingId: string;
  lessonId?: string;
  studentId: string;
  status: 'pending_payment_confirmation' | 'scheduled' | 'confirmed' | 'cancelled' | 'expired';
  expiresAt?: string | null;
}

export interface TeacherDailyScheduleDoc {
  teacherId: string;
  date: string;
  intervals: DailyIntervalSlot[];
  updatedAt: any;
}

export interface ConfirmMonthlyBookingPaymentPayload {
  bookingId: string;
}

export interface ConfirmMonthlyBookingPaymentResponse {
  success: boolean;
  bookingId: string;
  status: 'confirmed';
  totalLessons: number;
  confirmedLessonsCount: number;
  message: string;
}

export interface GetTeacherPublicAvailabilityPayload {
  teacherId: string;
  month: string; // "YYYY-MM"
}

export interface SanitizedOccupiedInterval {
  date: string; // "YYYY-MM-DD"
  startTime: string; // "HH:mm"
  endTime: string; // "HH:mm"
}

export interface GetTeacherPublicAvailabilityResponse {
  teacherId: string;
  month: string;
  occupiedIntervals: SanitizedOccupiedInterval[];
  blockedDates: string[];
}

/**
 * Tipos de datos para el SUBBLOQUE 6B.3.3.4.A:
 * Creación manual transaccional de clases individuales
 */
export interface CreateManualLessonPayload {
  studentId: string;
  title: string;
  date: string; // Formato "YYYY-MM-DD"
  startTime: string; // Formato "HH:mm"
  duration?: number; // 45 minutos obligatorio para nuevas clases
  idempotencyKey?: string;
}

export interface CreateManualLessonResponse {
  success: boolean;
  lessonId: string;
  title: string;
  teacherId: string;
  studentId: string;
  date: string; // "YYYY-MM-DD"
  startTime: string; // "HH:mm"
  endTime: string; // "HH:mm"
  duration: 45;
  status: 'scheduled';
  meetUrl: string; // Enlace oficial verificado de Google Meet
  meetSpaceName: string | null;
  message: string;
}

export interface ExpireMonthlyBookingsPayload {
  bookingId?: string;
}

export interface ExpireMonthlyBookingsResponse {
  success: boolean;
  totalChecked: number;
  expiredCount: number;
  expiredBookingIds: string[];
  message: string;
}

export interface ProvisionMonthlyBookingMeetPayload {
  bookingId: string;
  meetAccessToken?: string;
}

export interface ProvisionMonthlyBookingMeetResponse {
  success: boolean;
  bookingId: string;
  meetUrl: string;
  meetSpaceName: string | null;
  updatedLessonsCount: number;
  alreadyProvisioned: boolean;
  message: string;
}

export interface GetPendingBookingBankDetailsPayload {
  bookingId: string;
}

export interface GetPendingBookingBankDetailsResponse {
  bookingId: string;
  available: boolean;
  bankDetails: {
    accountHolder: string;
    alias: string;
    cbuCvu: string;
    bankName?: string;
  } | null;
}

/**
 * Tipos de datos para la reprogramación atómica de una clase individual
 */
export interface RescheduleLessonPayload {
  lessonId: string;
  newDate: string; // Formato "YYYY-MM-DD" en America/Argentina/Buenos_Aires
  newStartTime: string; // Formato "HH:mm" en America/Argentina/Buenos_Aires
  targetRecurringSlotId: string; // ID de teacherRecurringSlots del mismo profesor
  expectedOldDateMs: number; // Timestamp en ms de lesson.date actual (concurrencia optimista)
}

export interface RescheduleLessonResponse {
  success: boolean;
  lessonId: string;
  monthlyBookingId: string | null;
  bookingType: 'monthly' | 'manual';
  oldDate: string; // "YYYY-MM-DD"
  oldStartTime: string; // "HH:mm"
  newDate: string; // "YYYY-MM-DD"
  newStartTime: string; // "HH:mm"
  newEndTime: string; // "HH:mm"
  newDateMs: number;
  duration: 45;
  targetRecurringSlotId: string;
  rescheduledByRole: 'teacher' | 'student';
  rescheduleCount: number;
  message: string;
}

/**
 * Tipos de datos para la gestión administrativa de usuarios (crear y editar datos básicos)
 */
export type AdminManagedUserRole = 'teacher' | 'student';

export interface AdminCreateUserPayload {
  name: string;
  email: string;
  password: string;
  birthDate: string; // Formato "YYYY-MM-DD"
  role: AdminManagedUserRole;
}

export interface AdminCreateUserResponse {
  success: boolean;
  uid: string;
  name: string;
  email: string;
  birthDate: string;
  role: AdminManagedUserRole;
  status: 'active';
  message: string;
}

export interface AdminUpdateUserPayload {
  targetUid: string;
  name: string;
  email: string;
  birthDate: string; // Formato "YYYY-MM-DD" o "" si el usuario existente no tenía fecha cargada
}

export interface AdminUpdateUserResponse {
  success: boolean;
  uid: string;
  name: string;
  email: string;
  birthDate: string;
  role: AdminManagedUserRole;
  emailChanged: boolean;
  emailVerified: boolean;
  message: string;
}

/**
 * Tipos de datos para el directorio seguro de perfiles y alumnos vinculados (SEC-01)
 */
export type PublicTeacherMonthlyPlanId = 'weekly_1' | 'weekly_2' | 'weekly_3';

export interface PublicTeacherMonthlyPlan {
  id: PublicTeacherMonthlyPlanId;
  lessonsPerWeek: 1 | 2 | 3;
  lessonsPerMonth: number;
  price: number | null;
  active: boolean;
}

export interface PublicTeacherProfile {
  uid: string;
  name: string;
  photoURL: string | null;
  instruments: string[];
  education: string;
  bio: string;
  singleLessonPrice: number | null;
  monthlyPlans: PublicTeacherMonthlyPlan[];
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

export interface TeacherLinkedStudentItem {
  uid: string;
  name: string;
}

export interface GetTeacherStudentsDirectoryPayload {
  studentId?: string;
}

export interface GetTeacherStudentsDirectoryResponse {
  activeStudents: TeacherLinkedStudentItem[];
  historicalStudents: TeacherLinkedStudentItem[];
}

/**
 * Tipos de datos para la creación segura de tareas en servidor (SEC-01)
 */
export interface CreateTaskCallablePayload {
  studentId: string;
  title: string;
  description: string;
  taskId?: string;
}

export interface CreateTaskCallableResponse {
  taskId: string;
}

