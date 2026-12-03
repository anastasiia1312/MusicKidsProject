import React, { useEffect, useMemo, useState } from 'react';
import {
  Megaphone,
  Clock,
  CreditCard,
  BookOpen,
  ArrowRight,
  Copy,
  Check,
  CheckCircle2,
  Loader2,
  Info,
  Calendar,
  User,
} from 'lucide-react';
import type {
  MonthlyBooking,
  PendingBookingBankDetailsResult,
} from '../../types/monthlyBooking';
import type { Task } from '../../types/task';
import {
  buildNotificationId,
  isValidNotificationSourceId,
} from '../../types/notification';
import { useNotifications } from '../../context/NotificationsContext';

const MONTH_NAMES_SPANISH = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const DAY_NAMES_SPANISH = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

const WEEKDAY_SHORT_EN_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function normalizeTime24h(timeStr?: string): { formatted: string; totalMinutes: number } | null {
  if (typeof timeStr !== 'string') return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return {
    formatted: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
    totalMinutes: hours * 60 + minutes,
  };
}

function formatMinutesTo24h(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function resolveOccurrenceDayOfWeekBA(dateStr?: string): number | null {
  if (typeof dateStr !== 'string' || !dateStr.trim()) return null;
  const trimmed = dateStr.trim();
  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    const y = parseInt(ymdMatch[1], 10);
    const m = parseInt(ymdMatch[2], 10);
    const d = parseInt(ymdMatch[3], 10);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
    }
    return null;
  }

  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  const shortWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Buenos_Aires',
    weekday: 'short',
  }).format(parsed);
  return shortWeekday in WEEKDAY_SHORT_EN_TO_INDEX
    ? WEEKDAY_SHORT_EN_TO_INDEX[shortWeekday]
    : null;
}

function getWeeklySchedulesFromBooking(
  booking: MonthlyBooking
): Array<{ key: string; label: string }> {
  if (!Array.isArray(booking.occurrences) || booking.occurrences.length === 0) {
    return [];
  }

  const uniqueMap = new Map<
    string,
    { key: string; dayOfWeek: number; startMinutes: number; label: string }
  >();

  for (const occ of booking.occurrences) {
    if (!occ) continue;
    const dayOfWeek = resolveOccurrenceDayOfWeekBA(occ.date);
    const parsedStart = normalizeTime24h(occ.startTime);
    if (dayOfWeek === null || !parsedStart) continue;

    const parsedEnd = normalizeTime24h(occ.endTime);
    const durationMinutes =
      typeof occ.duration === 'number' && Number.isFinite(occ.duration) && occ.duration > 0
        ? occ.duration
        : 45;
    const endTimeFormatted = parsedEnd
      ? parsedEnd.formatted
      : formatMinutesTo24h(parsedStart.totalMinutes + durationMinutes);

    const key = `${dayOfWeek}_${parsedStart.formatted}_${endTimeFormatted}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, {
        key,
        dayOfWeek,
        startMinutes: parsedStart.totalMinutes,
        label: `${DAY_NAMES_SPANISH[dayOfWeek]} · ${parsedStart.formatted} a ${endTimeFormatted} hs`,
      });
    }
  }

  return Array.from(uniqueMap.values())
    .sort((a, b) => {
      const orderA = (a.dayOfWeek + 6) % 7; // Lunes (0) ... Domingo (6)
      const orderB = (b.dayOfWeek + 6) % 7;
      if (orderA !== orderB) return orderA - orderB;
      return a.startMinutes - b.startMinutes;
    })
    .map(({ key, label }) => ({ key, label }));
}

function toTimestampMs(val: any): number | null {
  if (!val) return null;
  if (typeof val?.toMillis === 'function') {
    const ms = val.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof val?.toDate === 'function') {
    const d = val.toDate();
    return d instanceof Date && !isNaN(d.getTime()) ? d.getTime() : null;
  }
  const d = new Date(val);
  return !isNaN(d.getTime()) ? d.getTime() : null;
}

function formatBookingMonth(monthStr?: string): string {
  if (!monthStr) return 'Mes no especificado';
  const parts = monthStr.split('-');
  if (parts.length === 2) {
    const year = parts[0];
    const monthNum = parseInt(parts[1], 10);
    if (monthNum >= 1 && monthNum <= 12) {
      return `${MONTH_NAMES_SPANISH[monthNum - 1]} ${year}`;
    }
  }
  return monthStr;
}

function formatDateTimeAR(ms: number | null): string {
  if (ms === null) return '—';
  const d = new Date(ms);
  return d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateOnlyAR(ms: number | null): string | null {
  if (ms === null) return null;
  const d = new Date(ms);
  return d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatRemainingTime(expiresAtMs: number, nowMs: number): string {
  const diffMs = expiresAtMs - nowMs;
  if (diffMs <= 0) return 'Vencida';
  const totalMinutes = Math.floor(diffMs / 60000);
  if (totalMinutes < 1) return 'Vence en menos de 1 min';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `Vence en ${mins} min`;
  return `Vence en ${hours}h ${mins}m`;
}

function formatAmountARS(booking: MonthlyBooking): string {
  const raw = Number(booking.totalPrice ?? booking.price ?? 0);
  const safeAmount = Number.isFinite(raw) ? raw : 0;
  return `$ ${safeAmount.toLocaleString('es-AR')} ${booking.currency || 'ARS'}`;
}

function isBookingPendingAndActive(booking: MonthlyBooking, nowMs: number): boolean {
  if (
    booking.status !== 'pending_payment_confirmation' &&
    booking.status !== 'pending_payment'
  ) {
    return false;
  }
  const expiresAtMs = toTimestampMs(booking.expiresAt);
  if (expiresAtMs === null) return false;
  return expiresAtMs > nowMs;
}

interface TeacherNotificationCenterProps {
  role: 'teacher';
  id?: string;
  loading?: boolean;
  bookings: MonthlyBooking[];
  studentNameById: Record<string, string>;
  onConfirmPayment: (booking: MonthlyBooking) => void;
  /**
   * Reservado para Fase 4 (junto con la campana con historial).
   * En Fase 3 permanece desactivado por defecto (`false`) para evitar ocultar notificaciones
   * antes de contar con el historial accesible desde la campana.
   */
  enableReadActions?: boolean;
}

interface StudentNotificationCenterProps {
  role: 'student';
  id?: string;
  loading?: boolean;
  bookings: MonthlyBooking[];
  teacherNameById: Record<string, string>;
  bankDetailsByBookingId: Record<string, PendingBookingBankDetailsResult>;
  loadingBankDetailsByBookingId?: Record<string, boolean>;
  tasks: Task[];
  onNavigate: (path: string) => void;
  /**
   * Reservado para Fase 4 (junto con la campana con historial).
   * En Fase 3 permanece desactivado por defecto (`false`) para evitar ocultar notificaciones
   * antes de contar con el historial accesible desde la campana.
   */
  enableReadActions?: boolean;
}

export type NotificationCenterProps =
  | TeacherNotificationCenterProps
  | StudentNotificationCenterProps;

export const NotificationCenter: React.FC<NotificationCenterProps> = (props) => {
  const { role, id, loading = false, bookings, enableReadActions = false } = props;
  const {
    readStates,
    hasReadStatesConfirmed,
    readStatesError,
    markAsRead,
  } = useNotifications();

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedBookingId, setCopiedBookingId] = useState<string | null>(null);
  const [markingReadIds, setMarkingReadIds] = useState<Record<string, boolean>>({});
  const [readActionError, setReadActionError] = useState<string | null>(null);

  // Solo aplicar filtrado efectivo cuando Fase 4 habilite el historial y Firestore confirme
  // los estados de lectura sin errores (un error nunca oculta notificaciones existentes).
  const canFilterReadInformational =
    enableReadActions && hasReadStatesConfirmed && !readStatesError;

  // 1. NOTIFICACIONES ACCIONABLES ACTIVAS (reservas pendientes vigentes, más urgentes primero).
  // Permanecen visibles y accionables independientemente de los estados de lectura.
  const activePendingBookings = useMemo(() => {
    const uniqueMap = new Map<
      string,
      {
        booking: MonthlyBooking;
        expiresAtMs: number;
        notificationId: string | null;
        category: 'actionable';
      }
    >();

    for (const booking of bookings) {
      const bookingId = booking.id?.trim();
      if (!bookingId || uniqueMap.has(bookingId)) continue;
      if (!isBookingPendingAndActive(booking, nowMs)) continue;

      const expiresAtMs = toTimestampMs(booking.expiresAt);
      if (expiresAtMs === null) continue;

      const notificationId = isValidNotificationSourceId(bookingId)
        ? buildNotificationId(
            role === 'teacher' ? 'teacher_pending_payment' : 'student_pending_payment',
            bookingId
          )
        : null;

      uniqueMap.set(bookingId, {
        booking,
        expiresAtMs,
        notificationId,
        category: 'actionable',
      });
    }

    return Array.from(uniqueMap.values()).sort((a, b) => a.expiresAtMs - b.expiresAtMs);
  }, [bookings, nowMs, role]);

  // 2. NOTIFICACIONES INFORMATIVAS DEL ALUMNO (distinguiendo no leídas vs. leídas).
  const { visibleStudentTasks, readStudentTasks } = useMemo(() => {
    if (role !== 'student') {
      return {
        unreadStudentTasks: [] as Array<{
          task: Task;
          createdAtMs: number | null;
          notificationId: string | null;
          isRead: boolean;
          category: 'informational';
        }>,
        readStudentTasks: [] as Array<{
          task: Task;
          createdAtMs: number | null;
          notificationId: string | null;
          isRead: boolean;
          category: 'informational';
        }>,
        visibleStudentTasks: [] as Array<{
          task: Task;
          createdAtMs: number | null;
          notificationId: string | null;
          isRead: boolean;
          category: 'informational';
        }>,
      };
    }

    const seen = new Set<string>();
    const classified: Array<{
      task: Task;
      createdAtMs: number | null;
      notificationId: string | null;
      isRead: boolean;
      category: 'informational';
    }> = [];

    for (const task of props.tasks) {
      const taskId = task.id?.trim();
      if (!taskId || seen.has(taskId)) continue;
      seen.add(taskId);

      const notificationId = isValidNotificationSourceId(taskId)
        ? buildNotificationId('student_task', taskId)
        : null;

      // Solo considerar leída una tarea si Firestore confirmó los estados de lectura sin errores
      const isRead = Boolean(
        notificationId &&
          hasReadStatesConfirmed &&
          !readStatesError &&
          readStates[notificationId]?.read === true
      );

      classified.push({
        task,
        createdAtMs: toTimestampMs(task.createdAt),
        notificationId,
        isRead,
        category: 'informational',
      });
    }

    classified.sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

    const unreadStudentTasks = classified.filter((item) => !item.isRead);
    const readStudentTasks = classified.filter((item) => item.isRead);

    return {
      unreadStudentTasks,
      readStudentTasks,
      visibleStudentTasks: canFilterReadInformational ? unreadStudentTasks : classified,
    };
  }, [
    role,
    role === 'student' ? props.tasks : null,
    readStates,
    hasReadStatesConfirmed,
    readStatesError,
    canFilterReadInformational,
  ]);

  // Temporizador local liviano (sin consultas a Firestore) para actualizar tiempo restante
  // y retirar automáticamente reservas que alcanzan su vencimiento de 24h
  useEffect(() => {
    if (activePendingBookings.length === 0) return;

    const currentNow = Date.now();
    const soonestExpiry = activePendingBookings[0].expiresAtMs;
    const msUntilSoonestExpiry = Math.max(250, soonestExpiry - currentNow + 300);
    const delayMs = Math.min(30_000, msUntilSoonestExpiry);

    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delayMs);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [activePendingBookings, nowMs]);

  const handleCopyAlias = async (bookingId: string, alias: string) => {
    const cleanAlias = alias.trim();
    if (!cleanAlias) return;

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cleanAlias);
      } else if (typeof document !== 'undefined') {
        const tempInput = document.createElement('textarea');
        tempInput.value = cleanAlias;
        tempInput.setAttribute('readonly', '');
        tempInput.style.position = 'fixed';
        tempInput.style.opacity = '0';
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
      }
      setCopiedBookingId(bookingId);
      setTimeout(() => {
        setCopiedBookingId((prev) => (prev === bookingId ? null : prev));
      }, 2200);
    } catch {
      // Silencioso: no registrar datos bancarios ni bloquear la interfaz
    }
  };

  // Marcar una tarea informativa como leída únicamente si el historial está habilitado
  // y Firestore confirmó el acceso a notificationStates sin errores (evita escrituras fallidas).
  const handleMarkTaskAsRead = async (taskId: string) => {
    if (!canFilterReadInformational) return;
    const cleanId = taskId.trim();
    if (!isValidNotificationSourceId(cleanId) || markingReadIds[cleanId]) return;

    setReadActionError(null);
    setMarkingReadIds((prev) => ({ ...prev, [cleanId]: true }));
    try {
      const result = await markAsRead({
        type: 'student_task',
        sourceId: cleanId,
      });
      if (!result.ok) {
        setReadActionError(
          'No pudimos guardar el estado de lectura en este momento. La notificación sigue visible.'
        );
      }
    } catch {
      setReadActionError(
        'No pudimos guardar el estado de lectura en este momento. La notificación sigue visible.'
      );
    } finally {
      setMarkingReadIds((prev) => {
        const next = { ...prev };
        delete next[cleanId];
        return next;
      });
    }
  };

  // Al seleccionar "Ver tarea", marca como leída solo si la persistencia está confirmada sin errores
  const handleOpenStudentTask = (taskId: string) => {
    if (role !== 'student') return;
    if (canFilterReadInformational && isValidNotificationSourceId(taskId)) {
      void markAsRead({
        type: 'student_task',
        sourceId: taskId.trim(),
      });
    }
    props.onNavigate('/student/tasks');
  };

  const totalNotifications =
    activePendingBookings.length + (role === 'student' ? visibleStudentTasks.length : 0);

  return (
    <section
      id={id}
      aria-labelledby={`${id || 'notification-center'}-title`}
      className="mk-panel-card-compact bg-white shadow-xs border border-slate-100 space-y-3.5"
    >
      {/* Cabecera reutilizando identidad visual del bloque original */}
      <div className="flex items-center gap-3.5 sm:gap-4">
        <div className="w-11 h-11 rounded-xl bg-[#FFF5DB] text-[#FFB800] flex items-center justify-center shrink-0">
          <Megaphone className="w-5 h-5 text-[#00537A] stroke-[2]" />
        </div>

        <div className="hidden sm:block w-px h-8 bg-slate-200 shrink-0" />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4
              id={`${id || 'notification-center'}-title`}
              className="font-parkinsans mk-title-card font-bold text-[#00537A]"
              style={{ fontFamily: "'Parkinsans', sans-serif" }}
            >
              Noticias o recordatorios importantes
            </h4>
            {!loading && totalNotifications > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[12px] font-extrabold bg-[#FFEAA7] text-[#7A5A00] border border-[#FFB800]/40">
                {totalNotifications}
              </span>
            )}
          </div>
          <p
            className="font-siemreap mk-text-secondary text-slate-500 mt-0.5"
            style={{ fontFamily: "'Siemreap', sans-serif" }}
          >
            {role === 'teacher'
              ? 'Recordatorios de pagos pendientes de confirmación de tus alumnos.'
              : 'Recordatorios de pagos pendientes de confirmación y tareas asignadas.'}
          </p>
        </div>
      </div>

      {/* Aviso no bloqueante ante error puntual al persistir lectura */}
      {readActionError && (
        <div className="flex items-start gap-2 text-[12px] text-amber-900 bg-amber-50/80 border border-amber-200/80 rounded-xl px-3.5 py-2.5">
          <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>{readActionError}</span>
        </div>
      )}

      {/* Contenido dinámico */}
      {loading ? (
        <div className="flex items-center gap-2.5 text-slate-500 mk-text-secondary bg-slate-50/80 border border-slate-100 rounded-xl px-4 py-3">
          <Loader2 className="w-4 h-4 animate-spin text-[#00537A] shrink-0" />
          <span>Cargando recordatorios...</span>
        </div>
      ) : totalNotifications === 0 ? (
        <div className="bg-slate-50/70 border border-slate-100 rounded-xl px-4 py-3 text-center sm:text-left">
          <p
            className="font-siemreap mk-text-secondary text-slate-600"
            style={{ fontFamily: "'Siemreap', sans-serif" }}
          >
            {canFilterReadInformational && readStudentTasks.length > 0
              ? 'No tenés notificaciones pendientes. Podés consultar las leídas desde la campana.'
              : 'No tenés notificaciones pendientes'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* 1. AVISOS PRIORITARIOS: PAGOS PENDIENTES DE CONFIRMACIÓN */}
          {role === 'teacher' &&
            activePendingBookings.map(({ booking, expiresAtMs }) => {
              const bookingId = booking.id!;
              const studentName =
                booking.studentName ||
                props.studentNameById[booking.studentId] ||
                'Alumno/a';
              const weeklySchedules = getWeeklySchedulesFromBooking(booking);

              return (
                <article
                  key={`teacher-pending-${bookingId}`}
                  id={`teacher-notification-booking-${bookingId}`}
                  className="bg-amber-50/55 border border-amber-200/80 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                        <CreditCard className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>Pago pendiente de confirmación</span>
                      </span>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-white text-amber-900 border border-amber-200/80">
                        <Clock className="w-3 h-3 text-amber-700 shrink-0" />
                        <span>{formatRemainingTime(expiresAtMs, nowMs)}</span>
                      </span>
                    </div>

                    <p
                      className="font-parkinsans mk-title-card font-bold text-slate-900 truncate"
                      style={{ fontFamily: "'Parkinsans', sans-serif" }}
                    >
                      {studentName} · Abono {formatBookingMonth(booking.month)}
                    </p>

                    {weeklySchedules.length > 0 && (
                      <div
                        className="space-y-0.5 mk-text-secondary text-slate-700 font-siemreap"
                        style={{ fontFamily: "'Siemreap', sans-serif" }}
                      >
                        {weeklySchedules.map((schedule) => (
                          <p key={schedule.key} className="flex items-center gap-1.5 leading-snug">
                            <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                            <span className="font-medium text-slate-800">{schedule.label}</span>
                          </p>
                        ))}
                      </div>
                    )}

                    <div
                      className="flex flex-wrap items-center gap-x-3.5 gap-y-1 mk-text-secondary text-slate-600 font-siemreap"
                      style={{ fontFamily: "'Siemreap', sans-serif" }}
                    >
                      <span>
                        Importe:{' '}
                        <strong className="text-slate-900">{formatAmountARS(booking)}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>
                          Vence el{' '}
                          <strong className="text-slate-800">
                            {formatDateTimeAR(expiresAtMs)}
                          </strong>
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center sm:justify-end shrink-0">
                    <button
                      id={`btn-confirm-payment-${bookingId}`}
                      type="button"
                      disabled={expiresAtMs <= nowMs}
                      onClick={() => {
                        if (expiresAtMs <= Date.now()) {
                          setNowMs(Date.now());
                          return;
                        }
                        props.onConfirmPayment(booking);
                      }}
                      className="mk-btn w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-full bg-[#00537A] hover:bg-[#004262] active:scale-95 text-white font-bold shadow-2xs transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Confirmar pago</span>
                    </button>
                  </div>
                </article>
              );
            })}

          {role === 'student' &&
            activePendingBookings.map(({ booking, expiresAtMs }) => {
              const bookingId = booking.id!;
              const teacherName =
                props.teacherNameById[booking.teacherId] || 'Profesor/a';
              const bankResult = props.bankDetailsByBookingId[bookingId];
              const isBankLoading = Boolean(
                props.loadingBankDetailsByBookingId?.[bookingId]
              );
              const bankDetails = bankResult?.available ? bankResult.bankDetails : null;
              const validAlias = bankDetails?.alias?.trim() || '';
              const isCopied = copiedBookingId === bookingId;
              const weeklySchedules = getWeeklySchedulesFromBooking(booking);

              return (
                <article
                  key={`student-pending-${bookingId}`}
                  id={`student-notification-booking-${bookingId}`}
                  className="bg-amber-50/55 border border-amber-200/80 rounded-2xl p-3.5 sm:p-4 space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                          <CreditCard className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                          <span>Pago pendiente de confirmación</span>
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-white text-amber-900 border border-amber-200/80">
                          <Clock className="w-3 h-3 text-amber-700 shrink-0" />
                          <span>{formatRemainingTime(expiresAtMs, nowMs)}</span>
                        </span>
                      </div>

                      <p
                        className="font-parkinsans mk-title-card font-bold text-slate-900"
                        style={{ fontFamily: "'Parkinsans', sans-serif" }}
                      >
                        Abono {formatBookingMonth(booking.month)} · Prof. {teacherName}
                      </p>

                      {weeklySchedules.length > 0 && (
                        <div
                          className="space-y-0.5 mk-text-secondary text-slate-700 font-siemreap"
                          style={{ fontFamily: "'Siemreap', sans-serif" }}
                        >
                          {weeklySchedules.map((schedule) => (
                            <p key={schedule.key} className="flex items-center gap-1.5 leading-snug">
                              <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                              <span className="font-medium text-slate-800">{schedule.label}</span>
                            </p>
                          ))}
                        </div>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-x-3.5 gap-y-1 mk-text-secondary text-slate-600 font-siemreap"
                        style={{ fontFamily: "'Siemreap', sans-serif" }}
                      >
                        <span>
                          Importe:{' '}
                          <strong className="text-slate-900">
                            {formatAmountARS(booking)}
                          </strong>
                        </span>
                        <span>
                          Vence el{' '}
                          <strong className="text-slate-800">
                            {formatDateTimeAR(expiresAtMs)}
                          </strong>
                        </span>
                      </div>

                      <p className="text-[12px] text-amber-900/90 leading-snug">
                        Tu reserva tiene un pago pendiente de confirmación. Si ya realizaste la
                        transferencia, aguardá a que tu profesor/a confirme la acreditación.
                      </p>
                    </div>
                  </div>

                  {/* Datos bancarios del profesor (solo si están registrados y autorizados) */}
                  <div className="bg-white/90 border border-amber-200/70 rounded-xl p-3">
                    {isBankLoading ? (
                      <div className="flex items-center gap-2 text-[12px] text-slate-500">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00537A] shrink-0" />
                        <span>Consultando datos bancarios para la transferencia...</span>
                      </div>
                    ) : bankDetails ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3 text-[12px] sm:text-[13px] flex-1 min-w-0">
                          <div className="min-w-0">
                            <span className="block text-[11px] font-semibold text-slate-500">
                              Titular
                            </span>
                            <span className="font-bold text-slate-800 break-words">
                              {bankDetails.accountHolder || 'No informado'}
                            </span>
                          </div>
                          <div className="min-w-0">
                            <span className="block text-[11px] font-semibold text-slate-500">
                              Alias
                            </span>
                            <span className="font-bold text-[#00537A] break-all">
                              {validAlias || 'No informado'}
                            </span>
                          </div>
                          <div className="min-w-0">
                            <span className="block text-[11px] font-semibold text-slate-500">
                              CBU / CVU
                            </span>
                            <span className="font-mono text-[12px] font-semibold text-slate-800 break-all">
                              {bankDetails.cbuCvu || 'No informado'}
                            </span>
                          </div>
                        </div>

                        {validAlias && (
                          <button
                            type="button"
                            onClick={() => handleCopyAlias(bookingId, validAlias)}
                            className={`mk-btn w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-full font-bold transition-all cursor-pointer shrink-0 ${
                              isCopied
                                ? 'bg-emerald-600 text-white'
                                : 'bg-[#00537A] hover:bg-[#004262] active:scale-95 text-white'
                            }`}
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3.5 h-3.5 shrink-0" />
                                <span>Alias copiado</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5 shrink-0" />
                                <span>Copiar alias</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-start gap-2 text-[12px] sm:text-[13px] text-slate-600">
                        <Info className="w-4 h-4 text-[#00537A] shrink-0 mt-0.5" />
                        <span>
                          Los datos bancarios del profesor no están disponibles para consulta en
                          este momento. Si necesitás los datos para realizar la transferencia,
                          podés solicitarlos directamente a tu profesor/a.
                        </span>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}

          {/* 2. TAREAS Y MATERIALES ASIGNADOS AL ALUMNO */}
          {role === 'student' &&
            visibleStudentTasks.map(({ task, createdAtMs, isRead }) => {
              const publishedDate = formatDateOnlyAR(createdAtMs);
              const isMarkingThisTask = Boolean(markingReadIds[task.id]);

              return (
                <article
                  key={`student-task-${task.id}`}
                  className="bg-slate-50/75 border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-[#E8F3F8] text-[#00537A]">
                        <BookOpen className="w-3.5 h-3.5 shrink-0" />
                        <span>Tareas y Materiales</span>
                      </span>
                      {publishedDate && (
                        <span className="text-[12px] text-slate-500 font-medium">
                          Publicado el {publishedDate}
                        </span>
                      )}
                    </div>

                    <p
                      className="font-parkinsans mk-title-card font-bold text-slate-900 truncate"
                      style={{ fontFamily: "'Parkinsans', sans-serif" }}
                    >
                      {task.title}
                    </p>

                    <div
                      className="flex items-center gap-1.5 mk-text-secondary text-slate-600 font-siemreap"
                      style={{ fontFamily: "'Siemreap', sans-serif" }}
                    >
                      <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>Profesor/a:</span>
                      <span className="font-semibold text-slate-800 truncate">
                        {task.teacherName || 'Profesor/a'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center sm:justify-end gap-2 shrink-0">
                    {canFilterReadInformational && !isRead && (
                      <button
                        type="button"
                        disabled={isMarkingThisTask}
                        onClick={() => void handleMarkTaskAsRead(task.id)}
                        className="mk-btn w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-full bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 active:scale-95 font-semibold transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {isMarkingThisTask ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>Marcar como leída</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenStudentTask(task.id)}
                      className="mk-btn w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-full bg-white hover:bg-[#E8F3F8] text-[#00537A] border border-[#00537A]/20 active:scale-95 font-bold transition-all cursor-pointer whitespace-nowrap"
                    >
                      <span>Ver tarea</span>
                      <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                    </button>
                  </div>
                </article>
              );
            })}
        </div>
      )}
    </section>
  );
};
