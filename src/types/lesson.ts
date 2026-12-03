import { Timestamp } from 'firebase/firestore';

/**
 * Duración fija y obligatoria para todas las clases y disponibilidades nuevas de MusicKids.
 */
export const LESSON_DURATION_MINUTES = 45;

export type LessonStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'expired';

export interface Lesson {
  id: string;
  title: string;
  teacherId: string;
  studentId: string;
  date: Timestamp;
  duration: number; // Duración en minutos (30, 45, 60, 90)
  status: LessonStatus;
  availabilityId?: string;
  monthlyBookingId?: string;
  bookingType?: 'monthly' | 'manual' | string;
  paymentStatus?: 'pending_confirmation' | 'confirmed' | 'expired' | string;
  expiresAt?: any;
  meetUrl?: string;
  meetSpaceName?: string;
  // Metadatos opcionales de reprogramación gestionados por el backend
  previousDate?: Timestamp | any;
  rescheduledAt?: Timestamp | any;
  rescheduledBy?: string;
  rescheduledByRole?: 'teacher' | 'student';
  rescheduleCount?: number;
  createdAt?: any;
  updatedAt?: any;
  // Campos complementarios resueltos para la UI
  teacherName?: string;
  studentName?: string;
  teacherEmail?: string;
  studentEmail?: string;
}

export interface CreateLessonPayload {
  title: string;
  teacherId?: string;
  studentId: string;
  date: Timestamp | Date | any;
  duration?: number;
  monthlyBookingId?: string;
  meetUrl?: string;
  meetSpaceName?: string;
  dateStr?: string;
  startTime?: string;
  idempotencyKey?: string;
}

