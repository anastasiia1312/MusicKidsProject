/**
 * Contexto centralizado de notificaciones de MusicKids (Fase 2).
 *
 * Arquitectura híbrida:
 * - Reutiliza las colecciones fuente existentes (`monthlyBookings`, `tasks`) a través de los
 *   servicios vigentes sin alterar su funcionamiento.
 * - Integra la suscripción en tiempo real a `users/{userId}/notificationStates/{notificationId}`
 *   implementada en la Fase 1.
 * - Deriva en memoria de forma determinística y deduplicada:
 *   * Historial completo ordenado cronológicamente con fechas reales de los documentos fuente.
 *   * Lista del dashboard (accionables activas + informativas no leídas).
 *   * Lista de informativas no leídas.
 *   * Lista de accionables activas.
 *   * Contador de notificaciones que requieren atención.
 * - Mantiene las notificaciones de soporte técnico completamente separadas.
 * - Nunca almacena datos bancarios, importes ni información sensible en `notificationStates`.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuth } from './AuthContext';
import {
  getStudentMonthlyBookings,
  getTeacherMonthlyBookings,
} from '../services/monthlyBookingConfirmationService';
import { getStudentTasks } from '../services/taskService';
import {
  markAllInformationalAsRead,
  markNotificationAsRead,
  subscribeToNotificationReadStates,
} from '../services/notificationStateService';
import {
  buildNotificationId,
  isValidNotificationSourceId,
  type AppNotification,
  type BatchNotificationStateWriteResult,
  type InformationalNotificationType,
  type MarkNotificationReadInput,
  type NotificationReadStateMap,
  type NotificationRole,
  type NotificationStateWriteResult,
} from '../types/notification';
import type { MonthlyBooking, MonthlyBookingStatus } from '../types/monthlyBooking';
import type { Task } from '../types/task';
import type { Lesson } from '../types/lesson';

/**
 * Notificación enriquecida en memoria con referencia de solo lectura a su documento fuente.
 * Extiende `AppNotification` de Fase 1 sin modificar los tipos existentes.
 */
export interface ContextualNotification extends AppNotification {
  /** Referencia al abono mensual fuente (solo en memoria, nunca persistida en notificationStates) */
  booking?: MonthlyBooking;
  /** Referencia a la tarea fuente (solo en memoria) */
  task?: Task;
  /** Marca temporal real de vencimiento para reservas pendientes (null si no aplica) */
  expiresAtMs: number | null;
  /** Estado efectivo calculado del abono mensual (cuando la fuente es `monthlyBookings`) */
  effectiveBookingStatus?: MonthlyBookingStatus;
}

export type NotificationSourceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SyncNotificationSourcesInput {
  bookings?: MonthlyBooking[];
  tasks?: Task[];
}

export interface RefreshNotificationsOptions {
  /** Fuerza una nueva consulta incluso si los datos fueron sincronizados recientemente */
  force?: boolean;
  /** Clases precargadas opcionales para respaldo en `getTeacherMonthlyBookings` / `getStudentMonthlyBookings` */
  preloadedLessons?: Lesson[];
}

export interface DerivedNotificationsResult {
  allNotifications: ContextualNotification[];
  dashboardNotifications: ContextualNotification[];
  unreadInformationalNotifications: ContextualNotification[];
  activeActionableNotifications: ContextualNotification[];
  attentionCount: number;
}

export interface NotificationsContextValue extends DerivedNotificationsResult {
  /** Rol activo del usuario soportado por el centro de notificaciones (`teacher` | `student` | null) */
  role: NotificationRole | null;
  /** Mapa sincronizado en tiempo real de estados de lectura persistidos en Firestore */
  readStates: NotificationReadStateMap;
  /** Abonos fuente cacheados en memoria para reutilización entre campana y dashboard */
  bookings: MonthlyBooking[];
  /** Tareas fuente cacheadas en memoria (solo para rol `student`) */
  tasks: Task[];
  /** True mientras los datos fuente o el estado inicial de lectura siguen cargando */
  loading: boolean;
  loadingSources: boolean;
  loadingReadStates: boolean;
  /** True durante una actualización manual/programada de fuentes sin ocultar datos ya cargados */
  isRefreshing: boolean;
  /** True mientras se persiste una acción explícita de lectura */
  isUpdatingReadState: boolean;
  sourcesStatus: NotificationSourceStatus;
  readStatesStatus: NotificationSourceStatus;
  /** True únicamente cuando Firestore entregó al menos un snapshot válido de `notificationStates` */
  hasReadStatesConfirmed: boolean;
  /** Primer error activo (fuentes o estado de lectura), o null si no hay errores */
  error: string | null;
  sourcesError: string | null;
  readStatesError: string | null;
  writeError: string | null;
  /** Marca temporal local de la última sincronización exitosa de fuentes (null si aún no ocurrió) */
  lastSyncedAtMs: number | null;
  /** Marca una notificación informativa como leída en Firestore de forma idempotente */
  markAsRead: (input: MarkNotificationReadInput) => Promise<NotificationStateWriteResult>;
  /** Marca todas las notificaciones informativas no leídas como leídas en Firestore */
  markAllAsRead: () => Promise<BatchNotificationStateWriteResult>;
  /** Actualiza los datos de reservas y tareas desde los servicios existentes */
  refreshNotifications: (options?: RefreshNotificationsOptions) => Promise<void>;
  /**
   * Permite inyectar datos fuente recién obtenidos por un dashboard (en fases posteriores)
   * para mantener sincronizados campana y panel principal sin ejecutar consultas duplicadas.
   */
  syncSourceData: (input: SyncNotificationSourcesInput) => void;
}

/** Ventana breve para evitar refetch redundante cuando un dashboard acaba de sincronizar fuentes */
const SOFT_FRESHNESS_WINDOW_MS = 10_000;

/** Intervalo liviano para reflejar vencimientos de reservas activas sin recargar la página */
const ACTIVE_BOOKING_TICK_MS = 30_000;

const RESOLVED_HISTORICAL_BOOKING_STATUSES = new Set<MonthlyBookingStatus>([
  'confirmed',
  'expired',
  'cancelled',
  'refunded',
]);

/**
 * Convierte una fecha real proveniente de Firestore/JS en milisegundos epoch.
 * Nunca inventa fechas (retorna `null` si el campo está ausente o es inválido).
 */
export function extractRealTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = new Date(trimmed).getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  if (typeof value === 'object') {
    const maybeTimestamp = value as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
      nanoseconds?: number;
    };

    if (typeof maybeTimestamp.toMillis === 'function') {
      const ms = maybeTimestamp.toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }

    if (typeof maybeTimestamp.toDate === 'function') {
      const ms = maybeTimestamp.toDate().getTime();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }

    if (typeof maybeTimestamp.seconds === 'number' && Number.isFinite(maybeTimestamp.seconds)) {
      const nanos =
        typeof maybeTimestamp.nanoseconds === 'number' &&
        Number.isFinite(maybeTimestamp.nanoseconds)
          ? maybeTimestamp.nanoseconds
          : 0;
      const ms = maybeTimestamp.seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
  }

  return null;
}

/**
 * Determina si una reserva mensual se encuentra pendiente de pago y vigente (aún no vencida).
 * Coincide exactamente con el criterio vigente de `NotificationCenter`.
 */
export function isBookingPendingAndActive(
  booking: MonthlyBooking,
  nowMs: number
): boolean {
  if (!booking) return false;

  const bookingId = typeof booking.id === 'string' ? booking.id.trim() : '';
  if (!isValidNotificationSourceId(bookingId)) {
    return false;
  }

  if (
    booking.status !== 'pending_payment_confirmation' &&
    booking.status !== 'pending_payment'
  ) {
    return false;
  }

  const expiresAtMs = extractRealTimestampMs(booking.expiresAt);
  if (expiresAtMs === null) {
    return false;
  }

  return expiresAtMs > nowMs;
}

function resolveEffectiveBookingStatus(
  booking: MonthlyBooking,
  nowMs: number
): MonthlyBookingStatus | null {
  if (
    booking.status === 'pending_payment_confirmation' ||
    booking.status === 'pending_payment'
  ) {
    const expiresAtMs = extractRealTimestampMs(booking.expiresAt);
    if (expiresAtMs === null) {
      // Reserva pendiente sin marca temporal real de vencimiento: no inventamos evento histórico
      return null;
    }
    return expiresAtMs > nowMs ? booking.status : 'expired';
  }

  if (RESOLVED_HISTORICAL_BOOKING_STATUSES.has(booking.status)) {
    return booking.status;
  }

  return null;
}

function resolveHistoricalBookingSortTimestampMs(
  booking: MonthlyBooking,
  effectiveStatus: MonthlyBookingStatus
): number {
  const createdAtMs = extractRealTimestampMs(booking.createdAt);
  const updatedAtMs = extractRealTimestampMs(booking.updatedAt);

  if (effectiveStatus === 'confirmed') {
    return (
      extractRealTimestampMs(booking.confirmedAt) ??
      updatedAtMs ??
      createdAtMs ??
      0
    );
  }

  if (effectiveStatus === 'expired') {
    return (
      extractRealTimestampMs(booking.expiredAt) ??
      extractRealTimestampMs(booking.expiresAt) ??
      updatedAtMs ??
      createdAtMs ??
      0
    );
  }

  return updatedAtMs ?? createdAtMs ?? 0;
}

/**
 * Función pura de derivación, clasificación, deduplicación y ordenamiento de notificaciones.
 * Exportada para facilitar pruebas aisladas y garantizar consistencia determinística.
 */
export function deriveNotificationsState(params: {
  role: NotificationRole | null;
  bookings: MonthlyBooking[];
  tasks: Task[];
  readStates: NotificationReadStateMap;
  nowMs: number;
}): DerivedNotificationsResult {
  const { role, bookings, tasks, readStates, nowMs } = params;

  if (!role) {
    return {
      allNotifications: [],
      dashboardNotifications: [],
      unreadInformationalNotifications: [],
      activeActionableNotifications: [],
      attentionCount: 0,
    };
  }

  const byId = new Map<string, ContextualNotification>();
  const seenBookingIds = new Set<string>();
  const seenTaskIds = new Set<string>();

  // 1. Procesar abonos mensuales (deduplicados por booking.id y clasificados en accionable vs historial)
  if (Array.isArray(bookings)) {
    for (const booking of bookings) {
      if (!booking) continue;
      const bookingId = typeof booking.id === 'string' ? booking.id.trim() : '';
      if (!isValidNotificationSourceId(bookingId) || seenBookingIds.has(bookingId)) {
        continue;
      }

      const effectiveStatus = resolveEffectiveBookingStatus(booking, nowMs);
      if (!effectiveStatus) {
        continue;
      }

      seenBookingIds.add(bookingId);

      const createdAtMs = extractRealTimestampMs(booking.createdAt) ?? 0;
      const expiresAtMs = extractRealTimestampMs(booking.expiresAt);

      if (isBookingPendingAndActive(booking, nowMs)) {
        const type =
          role === 'teacher' ? 'teacher_pending_payment' : 'student_pending_payment';
        const id = buildNotificationId(type, bookingId);
        if (byId.has(id)) continue;

        const sortTimestampMs =
          createdAtMs || extractRealTimestampMs(booking.updatedAt) || 0;

        byId.set(id, {
          id,
          type,
          category: 'actionable',
          role,
          sourceCollection: 'monthlyBookings',
          sourceId: bookingId,
          // Las accionables activas permanecen vigentes e ignoran estados de lectura
          isRead: false,
          readAtMs: null,
          canMarkAsRead: false,
          createdAtMs,
          sortTimestampMs,
          expiresAtMs,
          effectiveBookingStatus: effectiveStatus,
          booking,
        });
      } else {
        // Reservas confirmadas, vencidas, canceladas o reembolsadas dejan de ser accionables
        const type: InformationalNotificationType =
          role === 'teacher' ? 'teacher_booking_history' : 'student_booking_history';
        const id = buildNotificationId(type, bookingId);
        if (byId.has(id)) continue;

        const persistedState = readStates[id];
        const isRead = persistedState?.read === true;
        const readAtMs = isRead ? (persistedState.readAtMs ?? null) : null;
        const sortTimestampMs = resolveHistoricalBookingSortTimestampMs(
          booking,
          effectiveStatus
        );

        byId.set(id, {
          id,
          type,
          category: 'informational',
          role,
          sourceCollection: 'monthlyBookings',
          sourceId: bookingId,
          isRead,
          readAtMs,
          canMarkAsRead: true,
          createdAtMs,
          sortTimestampMs,
          expiresAtMs,
          effectiveBookingStatus: effectiveStatus,
          booking,
        });
      }
    }
  }

  // 2. Procesar tareas y materiales asignados (exclusivo para el rol alumno)
  if (role === 'student' && Array.isArray(tasks)) {
    for (const task of tasks) {
      if (!task) continue;
      const taskId = typeof task.id === 'string' ? task.id.trim() : '';
      if (!isValidNotificationSourceId(taskId) || seenTaskIds.has(taskId)) {
        continue;
      }

      seenTaskIds.add(taskId);

      const id = buildNotificationId('student_task', taskId);
      if (byId.has(id)) continue;

      const persistedState = readStates[id];
      const isRead = persistedState?.read === true;
      const readAtMs = isRead ? (persistedState.readAtMs ?? null) : null;
      const createdAtMs = extractRealTimestampMs(task.createdAt) ?? 0;

      byId.set(id, {
        id,
        type: 'student_task',
        category: 'informational',
        role: 'student',
        sourceCollection: 'tasks',
        sourceId: taskId,
        isRead,
        readAtMs,
        canMarkAsRead: true,
        createdAtMs,
        sortTimestampMs: createdAtMs,
        expiresAtMs: null,
        task,
      });
    }
  }

  // 3. Historial completo ordenado cronológicamente por fecha real descendente (más reciente primero)
  const allNotifications = Array.from(byId.values()).sort((a, b) => {
    if (b.sortTimestampMs !== a.sortTimestampMs) {
      return b.sortTimestampMs - a.sortTimestampMs;
    }
    if (a.category !== b.category) {
      return a.category === 'actionable' ? -1 : 1;
    }
    return a.id.localeCompare(b.id);
  });

  // 4. Accionables activas (más próximas a vencer primero, coherente con NotificationCenter)
  const activeActionableNotifications = allNotifications
    .filter((item) => item.category === 'actionable')
    .sort((a, b) => {
      const expA = a.expiresAtMs ?? Number.MAX_SAFE_INTEGER;
      const expB = b.expiresAtMs ?? Number.MAX_SAFE_INTEGER;
      if (expA !== expB) return expA - expB;
      if (b.sortTimestampMs !== a.sortTimestampMs) {
        return b.sortTimestampMs - a.sortTimestampMs;
      }
      return a.id.localeCompare(b.id);
    });

  // 5. Informativas no leídas (orden cronológico descendente real)
  const unreadInformationalNotifications = allNotifications.filter(
    (item) => item.category === 'informational' && !item.isRead
  );

  // 6. Dashboard: únicamente accionables activas + informativas no leídas
  const dashboardNotifications = [
    ...activeActionableNotifications,
    ...unreadInformationalNotifications,
  ];

  // 7. Contador de atención: accionables vigentes + informativas sin leer
  const attentionCount =
    activeActionableNotifications.length + unreadInformationalNotifications.length;

  return {
    allNotifications,
    dashboardNotifications,
    unreadInformationalNotifications,
    activeActionableNotifications,
    attentionCount,
  };
}

function normalizeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return fallback;
}

const NotificationsContext = createContext<NotificationsContextValue | undefined>(
  undefined
);

export const NotificationsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { user, role: authRole, loading: authLoading, isAccountDisabled } = useAuth();

  // Solo profesor y alumno activos participan del centro de notificaciones (admin queda excluido)
  const activeUid = !authLoading && !isAccountDisabled && user?.uid ? user.uid : null;
  const activeRole: NotificationRole | null =
    activeUid && (authRole === 'teacher' || authRole === 'student') ? authRole : null;

  const [bookings, setBookings] = useState<MonthlyBooking[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [readStates, setReadStates] = useState<NotificationReadStateMap>({});

  const [sourcesStatus, setSourcesStatus] = useState<NotificationSourceStatus>('idle');
  const [readStatesStatus, setReadStatesStatus] =
    useState<NotificationSourceStatus>('idle');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isUpdatingReadState, setIsUpdatingReadState] = useState<boolean>(false);

  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [readStatesError, setReadStatesError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Contadores de sesión y peticiones para prevenir condiciones de carrera entre cuentas/recargas
  const sessionVersionRef = useRef<number>(0);
  const fetchRequestIdRef = useRef<number>(0);
  const inFlightRefreshRef = useRef<Promise<void> | null>(null);
  const lastSyncedAtRef = useRef<number | null>(null);
  const readStatesRef = useRef<NotificationReadStateMap>({});
  const activeUidRef = useRef<string | null>(null);
  const activeRoleRef = useRef<NotificationRole | null>(null);

  useEffect(() => {
    readStatesRef.current = readStates;
  }, [readStates]);

  useEffect(() => {
    activeUidRef.current = activeUid;
    activeRoleRef.current = activeRole;
  }, [activeUid, activeRole]);

  const resetAllState = useCallback(() => {
    setBookings([]);
    setTasks([]);
    setReadStates({});
    readStatesRef.current = {};
    setSourcesStatus('idle');
    setReadStatesStatus('idle');
    setIsRefreshing(false);
    setIsUpdatingReadState(false);
    setSourcesError(null);
    setReadStatesError(null);
    setWriteError(null);
    setLastSyncedAtMs(null);
    lastSyncedAtRef.current = null;
    inFlightRefreshRef.current = null;
  }, []);

  /**
   * Consulta las fuentes correspondientes al rol activo reutilizando los servicios existentes.
   * Deduplica llamadas simultáneas y descarta respuestas de sesiones anteriores.
   */
  const fetchSourcesForSession = useCallback(
    async (
      targetUid: string,
      targetRole: NotificationRole,
      sessionVersion: number,
      options?: RefreshNotificationsOptions
    ): Promise<void> => {
      const force = options?.force === true;
      const nowCheck = Date.now();

      if (
        !force &&
        lastSyncedAtRef.current !== null &&
        nowCheck - lastSyncedAtRef.current < SOFT_FRESHNESS_WINDOW_MS
      ) {
        return;
      }

      if (inFlightRefreshRef.current && !force) {
        return inFlightRefreshRef.current;
      }

      const requestId = ++fetchRequestIdRef.current;
      const isInitialLoad = lastSyncedAtRef.current === null;

      if (isInitialLoad) {
        setSourcesStatus('loading');
      } else {
        setIsRefreshing(true);
      }
      setSourcesError(null);

      const run = async () => {
        try {
          if (targetRole === 'teacher') {
            const teacherBookings = await getTeacherMonthlyBookings(
              targetUid,
              options?.preloadedLessons
            );

            if (
              sessionVersionRef.current !== sessionVersion ||
              fetchRequestIdRef.current !== requestId
            ) {
              return;
            }

            setBookings(Array.isArray(teacherBookings) ? teacherBookings : []);
            setTasks([]);
            setSourcesStatus('ready');
            setSourcesError(null);
            const syncedAt = Date.now();
            lastSyncedAtRef.current = syncedAt;
            setLastSyncedAtMs(syncedAt);
            setNowMs(syncedAt);
            return;
          }

          // Rol alumno: obtener reservas mensuales y tareas en paralelo
          const [bookingsRes, tasksRes] = await Promise.allSettled([
            getStudentMonthlyBookings(targetUid, options?.preloadedLessons),
            getStudentTasks(targetUid),
          ]);

          if (
            sessionVersionRef.current !== sessionVersion ||
            fetchRequestIdRef.current !== requestId
          ) {
            return;
          }

          const failures: string[] = [];

          if (bookingsRes.status === 'fulfilled') {
            setBookings(Array.isArray(bookingsRes.value) ? bookingsRes.value : []);
          } else {
            failures.push(
              normalizeErrorMessage(
                bookingsRes.reason,
                'No pudimos consultar las reservas mensuales.'
              )
            );
          }

          if (tasksRes.status === 'fulfilled') {
            setTasks(Array.isArray(tasksRes.value) ? tasksRes.value : []);
          } else {
            failures.push(
              normalizeErrorMessage(
                tasksRes.reason,
                'No pudimos consultar las tareas asignadas.'
              )
            );
          }

          if (failures.length > 0) {
            setSourcesStatus('error');
            setSourcesError(failures.join(' '));
          } else {
            setSourcesStatus('ready');
            setSourcesError(null);
            const syncedAt = Date.now();
            lastSyncedAtRef.current = syncedAt;
            setLastSyncedAtMs(syncedAt);
            setNowMs(syncedAt);
          }
        } catch (err) {
          if (
            sessionVersionRef.current !== sessionVersion ||
            fetchRequestIdRef.current !== requestId
          ) {
            return;
          }
          setSourcesStatus('error');
          setSourcesError(
            normalizeErrorMessage(
              err,
              'No pudimos actualizar las notificaciones en este momento.'
            )
          );
        } finally {
          if (
            sessionVersionRef.current === sessionVersion &&
            fetchRequestIdRef.current === requestId
          ) {
            setIsRefreshing(false);
          }
        }
      };

      const promise = run().finally(() => {
        if (inFlightRefreshRef.current === promise) {
          inFlightRefreshRef.current = null;
        }
      });

      inFlightRefreshRef.current = promise;
      return promise;
    },
    []
  );

  // Ciclo de vida principal: suscripción en tiempo real a `notificationStates` y carga inicial de fuentes
  useEffect(() => {
    const currentSessionVersion = ++sessionVersionRef.current;
    fetchRequestIdRef.current++;

    // Si no hay usuario activo de rol profesor o alumno, limpiar completamente la sesión anterior
    if (!activeUid || !activeRole) {
      resetAllState();
      return () => {
        sessionVersionRef.current++;
      };
    }

    // Limpiar datos del usuario anterior antes de iniciar la nueva sesión
    setBookings([]);
    setTasks([]);
    setReadStates({});
    readStatesRef.current = {};
    setSourcesError(null);
    setReadStatesError(null);
    setWriteError(null);
    setLastSyncedAtMs(null);
    lastSyncedAtRef.current = null;
    inFlightRefreshRef.current = null;
    setSourcesStatus('loading');
    setReadStatesStatus('loading');
    setNowMs(Date.now());

    // 1. Suscripción en tiempo real a los estados de lectura (solo lectura, nunca escribe al cargar)
    const unsubscribeReadStates = subscribeToNotificationReadStates(
      activeUid,
      (nextStates) => {
        if (sessionVersionRef.current !== currentSessionVersion) {
          return;
        }
        readStatesRef.current = nextStates;
        setReadStates(nextStates);
        setReadStatesStatus('ready');
        setReadStatesError(null);
      },
      (err) => {
        if (sessionVersionRef.current !== currentSessionVersion) {
          return;
        }
        // No interpretar un error de Firestore como un estado vacío confirmado:
        // marcamos estado explícito de error y preservamos cualquier estado previo en memoria.
        setReadStatesStatus('error');
        setReadStatesError(
          normalizeErrorMessage(
            err,
            'No pudimos sincronizar el estado de lectura de notificaciones.'
          )
        );
      }
    );

    // 2. Carga inicial de documentos fuente según rol
    void fetchSourcesForSession(activeUid, activeRole, currentSessionVersion, {
      force: true,
    });

    return () => {
      sessionVersionRef.current++;
      unsubscribeReadStates();
      inFlightRefreshRef.current = null;
    };
  }, [activeUid, activeRole, fetchSourcesForSession, resetAllState]);

  // Derivación pura y memorizada de historial, dashboard, informativas no leídas, accionables y contador
  const derived = useMemo(
    () =>
      deriveNotificationsState({
        role: activeRole,
        bookings,
        tasks,
        readStates,
        nowMs,
      }),
    [activeRole, bookings, tasks, readStates, nowMs]
  );

  // Actualizar `nowMs` periódicamente solo mientras existan reservas accionables activas,
  // para reflejar automáticamente su vencimiento sin recargar la página.
  const hasActivePendingBookings = derived.activeActionableNotifications.length > 0;
  useEffect(() => {
    if (!hasActivePendingBookings) return;

    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, ACTIVE_BOOKING_TICK_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [hasActivePendingBookings]);

  const refreshNotifications = useCallback(
    async (options?: RefreshNotificationsOptions): Promise<void> => {
      const uid = activeUidRef.current;
      const role = activeRoleRef.current;
      if (!uid || !role) return;

      await fetchSourcesForSession(uid, role, sessionVersionRef.current, {
        force: options?.force ?? true,
        preloadedLessons: options?.preloadedLessons,
      });
    },
    [fetchSourcesForSession]
  );

  const syncSourceData = useCallback((input: SyncNotificationSourcesInput): void => {
    if (!activeUidRef.current || !activeRoleRef.current) return;

    let didUpdate = false;
    if (Array.isArray(input.bookings)) {
      setBookings(input.bookings);
      didUpdate = true;
    }
    if (Array.isArray(input.tasks)) {
      setTasks(activeRoleRef.current === 'student' ? input.tasks : []);
      didUpdate = true;
    }

    if (didUpdate) {
      const syncedAt = Date.now();
      lastSyncedAtRef.current = syncedAt;
      setLastSyncedAtMs(syncedAt);
      setNowMs(syncedAt);
      setSourcesStatus('ready');
      setSourcesError(null);
    }
  }, []);

  const markAsRead = useCallback(
    async (input: MarkNotificationReadInput): Promise<NotificationStateWriteResult> => {
      const uid = activeUidRef.current;
      const sessionVersion = sessionVersionRef.current;

      if (!uid) {
        return {
          ok: false,
          error: 'No hay una sesión activa para actualizar el estado de lectura.',
        };
      }

      setWriteError(null);
      setIsUpdatingReadState(true);

      try {
        const result = await markNotificationAsRead(uid, input, readStatesRef.current);

        if (sessionVersionRef.current !== sessionVersion) {
          return result;
        }

        if (!result.ok) {
          setWriteError(
            result.error || 'No se pudo marcar la notificación como leída.'
          );
        }

        return result;
      } finally {
        if (sessionVersionRef.current === sessionVersion) {
          setIsUpdatingReadState(false);
        }
      }
    },
    []
  );

  const markAllAsRead = useCallback(async (): Promise<BatchNotificationStateWriteResult> => {
    const uid = activeUidRef.current;
    const sessionVersion = sessionVersionRef.current;

    if (!uid) {
      return {
        ok: false,
        markedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        error: 'No hay una sesión activa para actualizar estados de lectura.',
      };
    }

    const unreadItems: MarkNotificationReadInput[] =
      derived.unreadInformationalNotifications.map((item) => ({
        type: item.type as InformationalNotificationType,
        sourceId: item.sourceId,
      }));

    if (unreadItems.length === 0) {
      return {
        ok: true,
        markedCount: 0,
        skippedCount: 0,
        failedCount: 0,
      };
    }

    setWriteError(null);
    setIsUpdatingReadState(true);

    try {
      const result = await markAllInformationalAsRead(
        uid,
        unreadItems,
        readStatesRef.current
      );

      if (sessionVersionRef.current !== sessionVersion) {
        return result;
      }

      if (!result.ok) {
        setWriteError(
          result.error ||
            'No se pudieron marcar todas las notificaciones informativas como leídas.'
        );
      }

      return result;
    } finally {
      if (sessionVersionRef.current === sessionVersion) {
        setIsUpdatingReadState(false);
      }
    }
  }, [derived.unreadInformationalNotifications]);

  const loadingSources = sourcesStatus === 'loading';
  const loadingReadStates = readStatesStatus === 'loading';
  const loading = Boolean(activeUid && activeRole) && (loadingSources || loadingReadStates);
  const hasReadStatesConfirmed = readStatesStatus === 'ready';
  const error = sourcesError || readStatesError || null;

  const value = useMemo<NotificationsContextValue>(
    () => ({
      role: activeRole,
      allNotifications: derived.allNotifications,
      dashboardNotifications: derived.dashboardNotifications,
      unreadInformationalNotifications: derived.unreadInformationalNotifications,
      activeActionableNotifications: derived.activeActionableNotifications,
      attentionCount: derived.attentionCount,
      readStates,
      bookings,
      tasks,
      loading,
      loadingSources,
      loadingReadStates,
      isRefreshing,
      isUpdatingReadState,
      sourcesStatus,
      readStatesStatus,
      hasReadStatesConfirmed,
      error,
      sourcesError,
      readStatesError,
      writeError,
      lastSyncedAtMs,
      markAsRead,
      markAllAsRead,
      refreshNotifications,
      syncSourceData,
    }),
    [
      activeRole,
      derived.allNotifications,
      derived.dashboardNotifications,
      derived.unreadInformationalNotifications,
      derived.activeActionableNotifications,
      derived.attentionCount,
      readStates,
      bookings,
      tasks,
      loading,
      loadingSources,
      loadingReadStates,
      isRefreshing,
      isUpdatingReadState,
      sourcesStatus,
      readStatesStatus,
      hasReadStatesConfirmed,
      error,
      sourcesError,
      readStatesError,
      writeError,
      lastSyncedAtMs,
      markAsRead,
      markAllAsRead,
      refreshNotifications,
      syncSourceData,
    ]
  );

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  );
};

export const useNotifications = (): NotificationsContextValue => {
  const context = useContext(NotificationsContext);
  if (!context) {
    throw new Error(
      'useNotifications debe ser utilizado dentro de un NotificationsProvider'
    );
  }
  return context;
};
