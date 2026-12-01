import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  CreditCard,
  AlertCircle,
  ArrowRight,
  Info,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  useNotifications,
  type ContextualNotification,
} from '../../context/NotificationsContext';
import type { InformationalNotificationType } from '../../types/notification';

export type NotificationHistoryFilter = 'all' | 'unread';

export interface NotificationBellMenuProps {
  role: 'teacher' | 'student';
  buttonId: string;
  isOnDashboard: boolean;
  onNavigate: (path: string) => void;
}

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

function formatRealDateTimeAR(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRealDateOnlyAR(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Filtra el historial cronológico de notificaciones respetando la regla de negocio:
 * - En "Todas": muestra leídas, no leídas y accionables activas.
 * - En "No leídas": muestra informativas no leídas y mantiene visibles las accionables activas.
 */
export function filterHistoryNotifications(
  allNotifications: ContextualNotification[],
  filter: NotificationHistoryFilter
): ContextualNotification[] {
  if (filter === 'all') {
    return allNotifications;
  }
  return allNotifications.filter(
    (item) => item.category === 'actionable' || !item.isRead
  );
}

function scrollToDashboardNotificationCard(
  role: 'teacher' | 'student',
  bookingId: string
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const targetCardId =
    role === 'teacher'
      ? `teacher-notification-booking-${bookingId}`
      : `student-notification-booking-${bookingId}`;
  const fallbackBannerId =
    role === 'teacher' ? 'teacher-news-banner' : 'student-news-banner';

  let attempts = 0;
  const tryScroll = () => {
    const el =
      document.getElementById(targetCardId) ||
      document.getElementById(fallbackBannerId);

    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    attempts++;
    if (attempts < 8) {
      window.setTimeout(tryScroll, 120);
    }
  };

  window.setTimeout(tryScroll, 60);
}

function getNotificationPresentation(item: ContextualNotification): {
  title: string;
  description: string;
  realDateLabel: string | null;
  expiresDateLabel: string | null;
  statusLabel: string;
  statusBadgeClass: string;
} {
  if (item.type === 'teacher_pending_payment') {
    const studentName = item.booking?.studentName?.trim() || 'Alumno/a';
    const monthLabel = formatBookingMonth(item.booking?.month);
    return {
      title: 'Pago pendiente de confirmación',
      description: `${studentName} · Abono ${monthLabel}`,
      realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
      expiresDateLabel: formatRealDateTimeAR(item.expiresAtMs),
      statusLabel: 'Pendiente de acción',
      statusBadgeClass: 'bg-amber-100 text-amber-900 border border-amber-200',
    };
  }

  if (item.type === 'student_pending_payment') {
    const monthLabel = formatBookingMonth(item.booking?.month);
    return {
      title: 'Pago pendiente de confirmación',
      description: `Abono ${monthLabel} · Transferencia pendiente`,
      realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
      expiresDateLabel: formatRealDateTimeAR(item.expiresAtMs),
      statusLabel: 'Pendiente de acción',
      statusBadgeClass: 'bg-amber-100 text-amber-900 border border-amber-200',
    };
  }

  if (item.type === 'student_task') {
    const taskTitle = item.task?.title?.trim() || 'Tarea o material asignado';
    const teacherName = item.task?.teacherName?.trim() || 'Profesor/a';
    return {
      title: taskTitle,
      description: `Tareas y Materiales · Prof. ${teacherName}`,
      realDateLabel: formatRealDateOnlyAR(item.sortTimestampMs),
      expiresDateLabel: null,
      statusLabel: item.isRead ? 'Leída' : 'No leída',
      statusBadgeClass: item.isRead
        ? 'bg-slate-200/80 text-slate-600 border border-slate-200'
        : 'bg-[#E8F3F8] text-[#00537A] border border-[#00537A]/20',
    };
  }

  // Historial informativo de abonos mensuales (confirmados, vencidos, cancelados, reembolsados)
  const monthLabel = formatBookingMonth(item.booking?.month);
  const studentPrefix =
    item.role === 'teacher' && item.booking?.studentName?.trim()
      ? `${item.booking.studentName.trim()} · `
      : '';

  const effectiveStatus = item.effectiveBookingStatus || item.booking?.status;

  if (effectiveStatus === 'confirmed') {
    return {
      title: 'Abono mensual confirmado',
      description: `${studentPrefix}Abono ${monthLabel}`,
      realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
      expiresDateLabel: null,
      statusLabel: item.isRead ? 'Confirmado · Leída' : 'Confirmado',
      statusBadgeClass: item.isRead
        ? 'bg-slate-200/80 text-slate-600 border border-slate-200'
        : 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    };
  }

  if (effectiveStatus === 'expired') {
    return {
      title: 'Reserva mensual vencida',
      description: `${studentPrefix}Abono ${monthLabel}`,
      realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
      expiresDateLabel: null,
      statusLabel: item.isRead ? 'Vencida · Leída' : 'Vencida',
      statusBadgeClass: item.isRead
        ? 'bg-slate-200/80 text-slate-600 border border-slate-200'
        : 'bg-rose-100 text-rose-800 border border-rose-200',
    };
  }

  if (effectiveStatus === 'refunded') {
    return {
      title: 'Abono mensual reembolsado',
      description: `${studentPrefix}Abono ${monthLabel}`,
      realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
      expiresDateLabel: null,
      statusLabel: item.isRead ? 'Reembolsado · Leída' : 'Reembolsado',
      statusBadgeClass: 'bg-slate-100 text-slate-700 border border-slate-200',
    };
  }

  return {
    title: 'Abono mensual cancelado',
    description: `${studentPrefix}Abono ${monthLabel}`,
    realDateLabel: formatRealDateTimeAR(item.sortTimestampMs),
    expiresDateLabel: null,
    statusLabel: item.isRead ? 'Cancelado · Leída' : 'Cancelado',
    statusBadgeClass: 'bg-slate-100 text-slate-700 border border-slate-200',
  };
}

export const NotificationBellMenu: React.FC<NotificationBellMenuProps> = ({
  role,
  buttonId,
  isOnDashboard,
  onNavigate,
}) => {
  const {
    allNotifications,
    unreadInformationalNotifications,
    attentionCount,
    loading,
    isRefreshing,
    isUpdatingReadState,
    hasReadStatesConfirmed,
    sourcesError,
    readStatesError,
    markAsRead,
    markAllAsRead,
    refreshNotifications,
  } = useNotifications();

  const [isOpen, setIsOpen] = useState(false);
  const [activeFilter, setActiveFilter] = useState<NotificationHistoryFilter>('all');
  const [markingById, setMarkingById] = useState<Record<string, boolean>>({});
  const [isMarkingAll, setIsMarkingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  // Solo habilitar escrituras de estado de lectura cuando Firestore confirmó acceso sin errores
  const canPersistReadActions = hasReadStatesConfirmed && !readStatesError;

  const filteredNotifications = useMemo(
    () => filterHistoryNotifications(allNotifications, activeFilter),
    [allNotifications, activeFilter]
  );

  // Cerrar el panel al hacer clic fuera o al pulsar Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [isOpen]);

  const handleMarkItemAsRead = async (item: ContextualNotification) => {
    if (
      item.category !== 'informational' ||
      item.isRead ||
      !canPersistReadActions ||
      markingById[item.id]
    ) {
      return;
    }

    setActionError(null);
    setMarkingById((prev) => ({ ...prev, [item.id]: true }));

    try {
      const result = await markAsRead({
        type: item.type as InformationalNotificationType,
        sourceId: item.sourceId,
      });

      if (!result.ok) {
        setActionError(
          'No pudimos guardar el estado de lectura en este momento. La notificación sigue visible.'
        );
      }
    } catch {
      setActionError(
        'No pudimos guardar el estado de lectura en este momento. La notificación sigue visible.'
      );
    } finally {
      setMarkingById((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleMarkAllInformational = async () => {
    if (
      !canPersistReadActions ||
      unreadInformationalNotifications.length === 0 ||
      isMarkingAll ||
      isUpdatingReadState
    ) {
      return;
    }

    setActionError(null);
    setIsMarkingAll(true);

    try {
      const result = await markAllAsRead();
      if (!result.ok) {
        setActionError(
          'No pudimos marcar todas las notificaciones informativas como leídas. Intentá nuevamente.'
        );
      }
    } catch {
      setActionError(
        'No pudimos marcar todas las notificaciones informativas como leídas. Intentá nuevamente.'
      );
    } finally {
      setIsMarkingAll(false);
    }
  };

  const handleOpenStudentTask = (item: ContextualNotification) => {
    if (item.type !== 'student_task') return;

    if (!item.isRead && canPersistReadActions) {
      void markAsRead({
        type: 'student_task',
        sourceId: item.sourceId,
      });
    }

    setIsOpen(false);
    onNavigate('/student/tasks');
  };

  const handleOpenActionableBooking = (item: ContextualNotification) => {
    const dashboardPath =
      role === 'teacher' ? '/teacher/dashboard' : '/student/dashboard';

    setIsOpen(false);

    if (!isOnDashboard) {
      onNavigate(dashboardPath);
    }

    scrollToDashboardNotificationCard(role, item.sourceId);
  };

  return (
    <div ref={containerRef} className="relative">
      {/* Botón Campana reutilizando posición, tamaño y estilo actual */}
      <button
        type="button"
        id={buttonId}
        onClick={() => {
          setActionError(null);
          setIsOpen((prev) => !prev);
        }}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={`${buttonId}-panel`}
        aria-label={
          attentionCount > 0
            ? `Notificaciones (${attentionCount} pendientes)`
            : 'Notificaciones'
        }
        title="Notificaciones"
        className="mk-icon-btn inline-flex items-center justify-center rounded-full text-slate-700 hover:text-[#00537A] hover:bg-white/80 transition-colors cursor-pointer relative"
      >
        <Bell className="w-[18px] h-[18px] stroke-[2]" />
        {attentionCount > 0 && (
          <span
            id={`${buttonId}-badge`}
            className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#FFB800] text-[#00537A] text-[10px] font-extrabold leading-none flex items-center justify-center ring-2 ring-white shadow-2xs"
          >
            {attentionCount > 99 ? '99+' : attentionCount}
          </span>
        )}
      </button>

      {/* Panel desplegable de historial de notificaciones */}
      {isOpen && (
        <div
          id={`${buttonId}-panel`}
          role="dialog"
          aria-label="Historial de notificaciones"
          className="fixed left-3 right-3 top-[68px] sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[400px] sm:max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-xl border border-slate-200/80 z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150 flex flex-col"
        >
          {/* Cabecera del panel */}
          <div className="px-4 py-3 border-b border-slate-100 bg-white space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h3
                  className="font-parkinsans text-sm font-bold text-[#00537A] truncate"
                  style={{ fontFamily: "'Parkinsans', sans-serif" }}
                >
                  Notificaciones
                </h3>
                {attentionCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-[#FFEAA7] text-[#7A5A00] border border-[#FFB800]/40 shrink-0">
                    {attentionCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void refreshNotifications({ force: true })}
                  disabled={loading || isRefreshing}
                  className="p-1.5 rounded-full text-slate-400 hover:text-[#00537A] hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                  title="Actualizar notificaciones"
                  aria-label="Actualizar notificaciones"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#00537A]' : ''}`}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  aria-label="Cerrar notificaciones"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filtros "Todas" / "No leídas" + acción masiva "Marcar todas como leídas" */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div
                role="tablist"
                aria-label="Filtrar notificaciones"
                className="inline-flex items-center gap-1 bg-slate-100/90 p-0.5 rounded-full"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeFilter === 'all'}
                  onClick={() => setActiveFilter('all')}
                  className={`px-3 py-1 rounded-full text-[12px] font-bold transition-colors cursor-pointer ${
                    activeFilter === 'all'
                      ? 'bg-white text-[#00537A] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todas ({allNotifications.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeFilter === 'unread'}
                  onClick={() => setActiveFilter('unread')}
                  className={`px-3 py-1 rounded-full text-[12px] font-bold transition-colors cursor-pointer ${
                    activeFilter === 'unread'
                      ? 'bg-white text-[#00537A] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  No leídas ({attentionCount})
                </button>
              </div>

              {canPersistReadActions && unreadInformationalNotifications.length > 0 && (
                <button
                  type="button"
                  disabled={isMarkingAll || isUpdatingReadState}
                  onClick={handleMarkAllInformational}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#00537A] hover:text-[#004262] hover:underline cursor-pointer disabled:opacity-50"
                >
                  {isMarkingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>Marcar todas como leídas</span>
                </button>
              )}
            </div>
          </div>

          {/* Avisos de error no bloqueantes */}
          {(sourcesError || readStatesError || actionError) && (
            <div className="px-3.5 py-2.5 border-b border-slate-100 space-y-1.5 bg-amber-50/60">
              {sourcesError && (
                <div className="flex items-start justify-between gap-2 text-[12px] text-rose-800">
                  <div className="flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span>{sourcesError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshNotifications({ force: true })}
                    className="text-[11px] font-bold text-[#00537A] hover:underline shrink-0 cursor-pointer"
                  >
                    Reintentar
                  </button>
                </div>
              )}

              {readStatesError && (
                <div className="flex items-start gap-1.5 text-[12px] text-amber-900">
                  <Info className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    La sincronización del estado de lectura no está disponible en este momento.
                    Todas tus notificaciones siguen visibles.
                  </span>
                </div>
              )}

              {actionError && (
                <div className="flex items-start gap-1.5 text-[12px] text-rose-800">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                  <span>{actionError}</span>
                </div>
              )}
            </div>
          )}

          {/* Lista scrollable de notificaciones */}
          <div className="max-h-[min(68vh,440px)] overflow-y-auto p-3 space-y-2">
            {loading && allNotifications.length === 0 ? (
              <div className="py-8 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
                <Loader2 className="w-5 h-5 animate-spin text-[#00537A]" />
                <span>Cargando notificaciones...</span>
              </div>
            ) : filteredNotifications.length === 0 && !sourcesError ? (
              <div className="py-8 px-4 text-center space-y-1.5">
                <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                  <Bell className="w-4 h-4" />
                </div>
                <p
                  className="font-parkinsans text-xs font-bold text-slate-700"
                  style={{ fontFamily: "'Parkinsans', sans-serif" }}
                >
                  {activeFilter === 'unread'
                    ? 'No tenés notificaciones sin leer'
                    : 'No tenés notificaciones en tu historial'}
                </p>
                <p
                  className="font-siemreap text-[12px] text-slate-500"
                  style={{ fontFamily: "'Siemreap', sans-serif" }}
                >
                  {activeFilter === 'unread'
                    ? 'Podés revisar avisos anteriores cambiando al filtro «Todas».'
                    : 'Cuando tengas reservas pendientes o novedades aparecerán aquí.'}
                </p>
              </div>
            ) : (
              filteredNotifications.map((item) => {
                const presentation = getNotificationPresentation(item);
                const isActionable = item.category === 'actionable';
                const isMarkingThis = Boolean(markingById[item.id]);

                const cardClass = isActionable
                  ? 'bg-amber-50/70 border-amber-200/90'
                  : item.isRead
                  ? 'bg-slate-50/70 border-slate-200/70'
                  : 'bg-[#F4FAFC] border-[#00537A]/20';

                return (
                  <article
                    key={item.id}
                    className={`rounded-xl border p-3 space-y-2 transition-colors ${cardClass}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        {!isActionable && !item.isRead && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#00537A] shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${presentation.statusBadgeClass}`}
                        >
                          {isActionable ? (
                            <CreditCard className="w-3 h-3 shrink-0" />
                          ) : item.type === 'student_task' ? (
                            <BookOpen className="w-3 h-3 shrink-0" />
                          ) : item.effectiveBookingStatus === 'confirmed' ? (
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                          ) : (
                            <Clock className="w-3 h-3 shrink-0" />
                          )}
                          <span>{presentation.statusLabel}</span>
                        </span>
                      </div>

                      {presentation.realDateLabel && (
                        <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {presentation.realDateLabel}
                        </span>
                      )}
                    </div>

                    <div className="space-y-0.5 min-w-0">
                      <p
                        className={`font-parkinsans text-[13px] leading-snug truncate ${
                          item.isRead && !isActionable
                            ? 'font-semibold text-slate-700'
                            : 'font-bold text-slate-900'
                        }`}
                        style={{ fontFamily: "'Parkinsans', sans-serif" }}
                      >
                        {presentation.title}
                      </p>
                      <p
                        className="font-siemreap text-[12px] text-slate-600 leading-snug"
                        style={{ fontFamily: "'Siemreap', sans-serif" }}
                      >
                        {presentation.description}
                      </p>
                      {presentation.expiresDateLabel && (
                        <p className="inline-flex items-center gap-1 text-[11px] text-amber-900 font-semibold pt-0.5">
                          <Calendar className="w-3 h-3 text-amber-700 shrink-0" />
                          <span>Vence el {presentation.expiresDateLabel}</span>
                        </p>
                      )}
                    </div>

                    {/* Acciones según tipo de notificación */}
                    <div className="flex items-center justify-end gap-2 pt-0.5 flex-wrap">
                      {isActionable && (
                        <button
                          type="button"
                          onClick={() => handleOpenActionableBooking(item)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#00537A] hover:bg-[#004262] active:scale-95 text-white text-[12px] font-bold transition-all cursor-pointer"
                        >
                          <span>
                            {role === 'teacher'
                              ? 'Ir a confirmar pago'
                              : 'Ver en mi panel'}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                        </button>
                      )}

                      {!isActionable && !item.isRead && canPersistReadActions && (
                        <button
                          type="button"
                          disabled={isMarkingThis}
                          onClick={() => void handleMarkItemAsRead(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isMarkingThis ? (
                            <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                          ) : (
                            <Check className="w-3 h-3 shrink-0" />
                          )}
                          <span>Marcar como leída</span>
                        </button>
                      )}

                      {item.type === 'student_task' && (
                        <button
                          type="button"
                          onClick={() => handleOpenStudentTask(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-[#E8F3F8] text-[#00537A] border border-[#00537A]/20 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <span>Ver tarea</span>
                          <ArrowRight className="w-3 h-3 shrink-0" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
