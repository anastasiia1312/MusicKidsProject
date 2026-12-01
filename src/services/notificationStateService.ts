/**
 * Servicio de persistencia del estado de lectura de notificaciones (Fase 1).
 *
 * Colección Firestore: `users/{userId}/notificationStates/{notificationId}`
 *
 * Principios de diseño y seguridad:
 * 1. Aislamiento estricto por usuario: solo opera sobre el subárbol del usuario autenticado titular.
 * 2. Identificadores determinísticos (`${type}:${sourceId}`): garantiza idempotencia sin duplicados.
 * 3. Esquema cerrado y mínimo: solo persiste `{ read: true, readAt: serverTimestamp(), type, sourceId }`.
 *    Nunca almacena importes, alias, CBU/CVU ni otros datos sensibles de reservas.
 * 4. Solo admite notificaciones informativas; las notificaciones accionables activas nunca se
 *    marcan como leídas en esta subcolección.
 * 5. Tolerancia a fallos: los errores de lectura/escritura se gestionan de forma controlada para
 *    no interrumpir dashboards, reservas, pagos, clases ni otras funcionalidades de MusicKids.
 */

import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  serverTimestamp,
  writeBatch,
  type CollectionReference,
  type DocumentReference,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, auth } from './firebase';
import {
  buildNotificationId,
  isInformationalNotificationType,
  isValidNotificationSourceId,
  type BatchNotificationStateWriteResult,
  type InformationalNotificationType,
  type MarkNotificationReadInput,
  type NotificationReadState,
  type NotificationReadStateMap,
  type NotificationStateWriteResult,
} from '../types/notification';

const USERS_COLLECTION = 'users';
const NOTIFICATION_STATES_SUBCOLLECTION = 'notificationStates';

/**
 * Límite conservador por lote de `writeBatch` (Firestore permite hasta 500 operaciones por batch).
 */
const MAX_BATCH_WRITES = 450;

function getNotificationStatesCollectionRef(
  userId: string
): CollectionReference<DocumentData> {
  return collection(db, USERS_COLLECTION, userId, NOTIFICATION_STATES_SUBCOLLECTION);
}

function getNotificationStateDocRef(
  userId: string,
  notificationId: string
): DocumentReference<DocumentData> {
  return doc(
    db,
    USERS_COLLECTION,
    userId,
    NOTIFICATION_STATES_SUBCOLLECTION,
    notificationId
  );
}

function extractTimestampMillis(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;

  const maybeTimestamp = value as {
    toMillis?: () => number;
    toDate?: () => Date;
  };

  if (typeof maybeTimestamp.toMillis === 'function') {
    const ms = maybeTimestamp.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }

  if (typeof maybeTimestamp.toDate === 'function') {
    const ms = maybeTimestamp.toDate().getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  return null;
}

function parseSnapshotDoc(
  docId: string,
  data: DocumentData | undefined
): NotificationReadState | null {
  if (!data || data.read !== true) return null;

  const rawType = typeof data.type === 'string' ? data.type : '';
  const rawSourceId = typeof data.sourceId === 'string' ? data.sourceId.trim() : '';

  if (!isInformationalNotificationType(rawType) || !isValidNotificationSourceId(rawSourceId)) {
    return null;
  }

  const expectedId = buildNotificationId(rawType, rawSourceId);
  if (docId !== expectedId) {
    return null;
  }

  return {
    id: docId,
    read: true,
    readAtMs: extractTimestampMillis(data.readAt),
    type: rawType,
    sourceId: rawSourceId,
  };
}

function normalizeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error ?? 'Error desconocido al acceder al estado de notificaciones.');
}

function isAuthorizedUserForWrite(userId: string): boolean {
  const trimmedUid = typeof userId === 'string' ? userId.trim() : '';
  if (!trimmedUid) return false;

  const currentUid = auth.currentUser?.uid;
  return Boolean(currentUid && currentUid === trimmedUid);
}

function buildReadStatePayload(
  type: InformationalNotificationType,
  sourceId: string
): {
  read: true;
  readAt: ReturnType<typeof serverTimestamp>;
  type: InformationalNotificationType;
  sourceId: string;
} {
  return {
    read: true,
    readAt: serverTimestamp(),
    type,
    sourceId: sourceId.trim(),
  };
}

/**
 * Suscripción en tiempo real al estado de lectura de notificaciones del usuario en Firestore.
 * Sincroniza cambios automáticamente entre pestañas, recargas y múltiples dispositivos.
 *
 * Ante errores de permisos o red, registra un aviso controlado sin propagar excepciones
 * que puedan afectar otras funcionalidades.
 */
export function subscribeToNotificationReadStates(
  userId: string,
  onUpdate: (states: NotificationReadStateMap) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const trimmedUid = typeof userId === 'string' ? userId.trim() : '';
  if (!trimmedUid) {
    onUpdate({});
    return () => {};
  }

  try {
    const statesCollectionRef = getNotificationStatesCollectionRef(trimmedUid);

    return onSnapshot(
      statesCollectionRef,
      (snapshot) => {
        const nextStates: NotificationReadStateMap = {};

        snapshot.forEach((docSnap) => {
          const parsed = parseSnapshotDoc(docSnap.id, docSnap.data());
          if (parsed) {
            nextStates[parsed.id] = parsed;
          }
        });

        onUpdate(nextStates);
      },
      (error) => {
        console.warn(
          'Aviso en suscripción en tiempo real a notificationStates:',
          normalizeErrorMessage(error)
        );
        if (onError) {
          onError(error instanceof Error ? error : new Error(normalizeErrorMessage(error)));
        }
      }
    );
  } catch (error) {
    const err = error instanceof Error ? error : new Error(normalizeErrorMessage(error));
    console.warn('No fue posible inicializar suscripción a notificationStates:', err.message);
    onUpdate({});
    if (onError) {
      onError(err);
    }
    return () => {};
  }
}

/**
 * Consulta puntual del estado de lectura de notificaciones del usuario.
 * Retorna un mapa vacío si ocurre un error de lectura para no interrumpir la UI.
 */
export async function getNotificationReadStates(
  userId: string
): Promise<NotificationReadStateMap> {
  const trimmedUid = typeof userId === 'string' ? userId.trim() : '';
  if (!trimmedUid) return {};

  try {
    const snapshot = await getDocs(getNotificationStatesCollectionRef(trimmedUid));
    const states: NotificationReadStateMap = {};

    snapshot.forEach((docSnap) => {
      const parsed = parseSnapshotDoc(docSnap.id, docSnap.data());
      if (parsed) {
        states[parsed.id] = parsed;
      }
    });

    return states;
  } catch (error) {
    console.warn(
      'Aviso al consultar estados de lectura de notificaciones:',
      normalizeErrorMessage(error)
    );
    return {};
  }
}

/**
 * Marca una notificación informativa como leída en Firestore de manera idempotente.
 *
 * - Usa `setDoc(..., { merge: true })` sobre el ID determinístico `${type}:${sourceId}`.
 * - Si `existingStates` indica que ya está marcada como leída, evita una escritura redundante.
 * - Rechaza de forma segura tipos no informativos o usuarios no autorizados.
 */
export async function markNotificationAsRead(
  userId: string,
  input: MarkNotificationReadInput,
  existingStates?: NotificationReadStateMap
): Promise<NotificationStateWriteResult> {
  const trimmedUid = typeof userId === 'string' ? userId.trim() : '';

  if (!isAuthorizedUserForWrite(trimmedUid)) {
    return {
      ok: false,
      error: 'Usuario no autenticado o no autorizado para actualizar este estado de lectura.',
    };
  }

  if (!input || !isInformationalNotificationType(input.type)) {
    return {
      ok: false,
      error: 'Solo las notificaciones informativas pueden marcarse como leídas.',
    };
  }

  const trimmedSourceId = typeof input.sourceId === 'string' ? input.sourceId.trim() : '';
  if (!isValidNotificationSourceId(trimmedSourceId)) {
    return {
      ok: false,
      error: 'El identificador de origen de la notificación no es válido.',
    };
  }

  const notificationId = buildNotificationId(input.type, trimmedSourceId);

  // Idempotencia local: si ya figura leída en el estado sincronizado, omitimos la escritura.
  if (existingStates?.[notificationId]?.read === true) {
    return {
      ok: true,
      notificationId,
      skipped: true,
    };
  }

  try {
    const docRef = getNotificationStateDocRef(trimmedUid, notificationId);
    const payload = buildReadStatePayload(input.type, trimmedSourceId);

    await setDoc(docRef, payload, { merge: true });

    return {
      ok: true,
      notificationId,
      skipped: false,
    };
  } catch (error) {
    const message = normalizeErrorMessage(error);
    console.warn(
      `Aviso al marcar notificación "${notificationId}" como leída:`,
      message
    );
    return {
      ok: false,
      notificationId,
      error: message,
    };
  }
}

/**
 * Marca en lote todas las notificaciones informativas pendientes como leídas de manera idempotente.
 *
 * - Deduplica entradas por identificador determinístico `${type}:${sourceId}`.
 * - Ignora entradas inválidas, tipos no informativos y notificaciones ya leídas.
 * - Divide automáticamente las escrituras en lotes seguros (`writeBatch`) menores al límite de Firestore.
 */
export async function markAllInformationalAsRead(
  userId: string,
  items: MarkNotificationReadInput[],
  existingStates?: NotificationReadStateMap
): Promise<BatchNotificationStateWriteResult> {
  const trimmedUid = typeof userId === 'string' ? userId.trim() : '';

  if (!isAuthorizedUserForWrite(trimmedUid)) {
    return {
      ok: false,
      markedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      error: 'Usuario no autenticado o no autorizado para actualizar estados de lectura.',
    };
  }

  if (!Array.isArray(items) || items.length === 0) {
    return {
      ok: true,
      markedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    };
  }

  // Deduplicar y filtrar únicamente notificaciones informativas válidas aún no leídas
  const pendingById = new Map<
    string,
    { type: InformationalNotificationType; sourceId: string }
  >();
  let skippedCount = 0;

  for (const item of items) {
    if (!item || !isInformationalNotificationType(item.type)) {
      skippedCount++;
      continue;
    }

    const trimmedSourceId = typeof item.sourceId === 'string' ? item.sourceId.trim() : '';
    if (!isValidNotificationSourceId(trimmedSourceId)) {
      skippedCount++;
      continue;
    }

    const notificationId = buildNotificationId(item.type, trimmedSourceId);

    if (existingStates?.[notificationId]?.read === true || pendingById.has(notificationId)) {
      skippedCount++;
      continue;
    }

    pendingById.set(notificationId, {
      type: item.type,
      sourceId: trimmedSourceId,
    });
  }

  const entries = Array.from(pendingById.entries());
  if (entries.length === 0) {
    return {
      ok: true,
      markedCount: 0,
      skippedCount,
      failedCount: 0,
    };
  }

  let markedCount = 0;
  let failedCount = 0;
  let lastError: string | undefined;

  for (let i = 0; i < entries.length; i += MAX_BATCH_WRITES) {
    const chunk = entries.slice(i, i + MAX_BATCH_WRITES);
    try {
      const batch = writeBatch(db);

      for (const [notificationId, item] of chunk) {
        const docRef = getNotificationStateDocRef(trimmedUid, notificationId);
        batch.set(docRef, buildReadStatePayload(item.type, item.sourceId), {
          merge: true,
        });
      }

      await batch.commit();
      markedCount += chunk.length;
    } catch (error) {
      failedCount += chunk.length;
      lastError = normalizeErrorMessage(error);
      console.warn(
        'Aviso al marcar notificaciones informativas en lote como leídas:',
        lastError
      );
    }
  }

  return {
    ok: failedCount === 0,
    markedCount,
    skippedCount,
    failedCount,
    ...(lastError ? { error: lastError } : {}),
  };
}
