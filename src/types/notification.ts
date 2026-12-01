/**
 * Tipos y convención única de identificadores para el sistema de notificaciones de MusicKids.
 *
 * Arquitectura híbrida:
 * - Las colecciones fuente (`tasks`, `monthlyBookings`) siguen siendo la única fuente de verdad.
 * - En Firestore (`users/{userId}/notificationStates/{notificationId}`) se persiste únicamente
 *   el estado de lectura de notificaciones informativas, sin duplicar importes ni datos bancarios.
 * - Las notificaciones accionables activas (`teacher_pending_payment`, `student_pending_payment`)
 *   NO se persisten como leídas; permanecen visibles hasta su confirmación o vencimiento.
 */

import type { Timestamp } from 'firebase/firestore';

/**
 * Separador canónico para los identificadores determinísticos de notificación.
 * Formato único para todas las fases: `${type}:${sourceId}`
 */
export const NOTIFICATION_ID_SEPARATOR = ':' as const;

/**
 * Expresión regular estricta para validar el `sourceId` que integra el identificador determinístico.
 * Coincide exactamente con la validación aplicada en `firestore.rules`.
 */
export const NOTIFICATION_SOURCE_ID_REGEX = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Tipos de notificaciones informativas cuyo estado de lectura puede persistirse en Firestore.
 */
export const INFORMATIONAL_NOTIFICATION_TYPES = [
  'student_task',
  'teacher_booking_history',
  'student_booking_history',
] as const;

/**
 * Tipos de notificaciones accionables activas que permanecen visibles hasta resolverse o vencer.
 */
export const ACTIONABLE_NOTIFICATION_TYPES = [
  'teacher_pending_payment',
  'student_pending_payment',
] as const;

export type InformationalNotificationType =
  (typeof INFORMATIONAL_NOTIFICATION_TYPES)[number];

export type ActionableNotificationType =
  (typeof ACTIONABLE_NOTIFICATION_TYPES)[number];

export type NotificationType =
  | InformationalNotificationType
  | ActionableNotificationType;

export type NotificationCategory = 'actionable' | 'informational';

export type NotificationSourceCollection = 'tasks' | 'monthlyBookings';

export type NotificationRole = 'teacher' | 'student';

/**
 * Estructura exacta almacenada en `users/{userId}/notificationStates/{notificationId}`.
 * Esquema cerrado sin información financiera ni datos bancarios.
 */
export interface NotificationReadStateDoc {
  read: true;
  readAt: Timestamp | null;
  type: InformationalNotificationType;
  sourceId: string;
}

/**
 * Representación normalizada en cliente de un estado de lectura persistido.
 */
export interface NotificationReadState {
  /** Identificador determinístico único: `${type}:${sourceId}` */
  id: string;
  read: boolean;
  /** Milisegundos epoch del momento de lectura (null mientras serverTimestamp resuelve localmente) */
  readAtMs: number | null;
  type: InformationalNotificationType;
  sourceId: string;
}

/**
 * Mapa indexado por `notificationId` (`${type}:${sourceId}`) para consultas O(1).
 */
export type NotificationReadStateMap = Record<string, NotificationReadState>;

/**
 * Entrada mínima requerida para marcar una notificación informativa como leída.
 */
export interface MarkNotificationReadInput {
  type: InformationalNotificationType;
  sourceId: string;
}

/**
 * Resultado estructurado de escritura individual sin interrumpir flujos de la app.
 */
export interface NotificationStateWriteResult {
  ok: boolean;
  notificationId?: string;
  skipped?: boolean;
  error?: string;
}

/**
 * Resultado estructurado de escritura masiva (`markAllInformationalAsRead`).
 */
export interface BatchNotificationStateWriteResult {
  ok: boolean;
  markedCount: number;
  skippedCount: number;
  failedCount: number;
  error?: string;
}

/**
 * Modelo unificado de notificación en cliente (preparado para Fase 2 en adelante).
 */
export interface AppNotification {
  /** Identificador determinístico único: `${type}:${sourceId}` */
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  role: NotificationRole;
  sourceCollection: NotificationSourceCollection;
  sourceId: string;
  isRead: boolean;
  readAtMs: number | null;
  canMarkAsRead: boolean;
  createdAtMs: number;
  sortTimestampMs: number;
}

/**
 * Verifica si un tipo corresponde a una notificación informativa persistible como leída.
 */
export function isInformationalNotificationType(
  value: string
): value is InformationalNotificationType {
  return (INFORMATIONAL_NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/**
 * Verifica si un tipo corresponde a una notificación accionable activa.
 */
export function isActionableNotificationType(
  value: string
): value is ActionableNotificationType {
  return (ACTIONABLE_NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/**
 * Verifica si un tipo pertenece al conjunto oficial de tipos de notificación.
 */
export function isNotificationType(value: string): value is NotificationType {
  return isInformationalNotificationType(value) || isActionableNotificationType(value);
}

/**
 * Valida que el `sourceId` sea seguro y compatible con la regla de Firestore.
 */
export function isValidNotificationSourceId(sourceId: string): boolean {
  if (typeof sourceId !== 'string') return false;
  return NOTIFICATION_SOURCE_ID_REGEX.test(sourceId.trim());
}

/**
 * Construye el identificador determinístico, único y estable de una notificación.
 * Formato único: `${type}:${sourceId}`
 */
export function buildNotificationId(
  type: NotificationType,
  sourceId: string
): string {
  const normalizedSourceId = typeof sourceId === 'string' ? sourceId.trim() : '';

  if (!isNotificationType(type)) {
    throw new Error(`Tipo de notificación inválido: "${String(type)}".`);
  }

  if (!isValidNotificationSourceId(normalizedSourceId)) {
    throw new Error(
      `Identificador de origen inválido para notificación (${type}): "${String(sourceId)}".`
    );
  }

  return `${type}${NOTIFICATION_ID_SEPARATOR}${normalizedSourceId}`;
}

/**
 * Descompone un identificador determinístico de notificación validando su estructura.
 * Retorna `null` si el formato no cumple la convención oficial.
 */
export function parseNotificationId(
  notificationId: string
): { type: NotificationType; sourceId: string } | null {
  if (typeof notificationId !== 'string') return null;

  const sepIdx = notificationId.indexOf(NOTIFICATION_ID_SEPARATOR);
  if (sepIdx <= 0) return null;

  // No debe contener separadores adicionales
  if (notificationId.indexOf(NOTIFICATION_ID_SEPARATOR, sepIdx + 1) !== -1) {
    return null;
  }

  const rawType = notificationId.slice(0, sepIdx);
  const rawSourceId = notificationId.slice(sepIdx + 1);

  if (!isNotificationType(rawType) || !isValidNotificationSourceId(rawSourceId)) {
    return null;
  }

  return {
    type: rawType,
    sourceId: rawSourceId,
  };
}
