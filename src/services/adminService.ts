import { collection, getDocs, doc, updateDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from './firebase';
import type { UserProfile, UserRole, UserStatus } from '../types/auth';

export interface AdminUserStats {
  total: number;
  teachers: number;
  students: number;
  admins: number;
}

/**
 * Consulta la colección 'users' de Firestore y normaliza los documentos.
 * Los usuarios sin campo 'status' se consideran 'active' por compatibilidad.
 */
export async function fetchAllUsers(): Promise<UserProfile[]> {
  try {
    const usersCol = collection(db, 'users');
    const snapshot = await getDocs(usersCol);

    const users: UserProfile[] = [];

    snapshot.forEach((docSnap) => {
      const data = docSnap.data();

      // Normalizar datos asegurando campos básicos
      const userProfile: UserProfile = {
        uid: docSnap.id,
        name: data.name || 'Sin nombre',
        email: data.email || '',
        role: (data.role as UserRole) || 'student',
        // Si no tiene status definido, por defecto es 'active'
        status: (data.status as UserStatus) || 'active',
        photoURL: data.photoURL || null,
        authProvider: data.authProvider || 'email',
        createdAt: data.createdAt,
        birthDate: data.birthDate,
        instruments: Array.isArray(data.instruments) ? data.instruments : [],
        education: data.education,
        bio: data.bio,
        singleLessonPrice: typeof data.singleLessonPrice === 'number' ? data.singleLessonPrice : undefined,
        monthlyPlans: Array.isArray(data.monthlyPlans) ? data.monthlyPlans : undefined,
        updatedAt: data.updatedAt,
      };

      users.push(userProfile);
    });

    // Ordenar de más reciente a más antiguo si createdAt existe
    users.sort((a, b) => {
      const timeA = parseCreatedAtMillis(a.createdAt);
      const timeB = parseCreatedAtMillis(b.createdAt);
      return timeB - timeA;
    });

    return users;
  } catch (error) {
    console.error('Error al obtener la lista de usuarios en adminService:', error);
    throw error;
  }
}

/**
 * Convierte cualquier formato de createdAt (Firestore Timestamp, objeto {seconds}, string ISO o Date) a milisegundos.
 */
export function parseCreatedAtMillis(createdAt: any): number {
  if (!createdAt) return 0;
  if (typeof createdAt.toMillis === 'function') {
    return createdAt.toMillis();
  }
  if (typeof createdAt.toDate === 'function') {
    return createdAt.toDate().getTime();
  }
  if (typeof createdAt.seconds === 'number') {
    return createdAt.seconds * 1000;
  }
  if (typeof createdAt === 'string' || typeof createdAt === 'number') {
    const parsed = new Date(createdAt).getTime();
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/**
 * Formatea una fecha de registro amigable en español.
 */
export function formatRegistrationDate(createdAt: any): string {
  const millis = parseCreatedAtMillis(createdAt);
  if (!millis) return 'Fecha no disponible';

  try {
    const date = new Date(millis);
    return new Intl.DateTimeFormat('es-ES', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return 'Fecha inválida';
  }
}

/**
 * Calcula las estadísticas requeridas del panel de administración.
 */
export function calculateUserStats(users: UserProfile[]): AdminUserStats {
  let teachers = 0;
  let students = 0;
  let admins = 0;

  users.forEach((u) => {
    if (u.role === 'teacher') teachers++;
    else if (u.role === 'student') students++;
    else if (u.role === 'admin') admins++;
  });

  return {
    total: users.length,
    teachers,
    students,
    admins,
  };
}

/**
 * Actualiza el estado de un usuario a 'active' o 'disabled'.
 * - Protegido contra auto-desactivación: un administrador no puede modificar su propio estado.
 * - Modifica exclusivamente el campo 'status' para cumplir con las reglas estrictas de Firestore.
 */
export async function updateUserStatus(
  currentAdminUid: string,
  targetUserId: string,
  newStatus: UserStatus
): Promise<void> {
  if (!currentAdminUid) {
    throw new Error('Debe iniciar sesión como administrador para realizar esta acción.');
  }

  if (currentAdminUid === targetUserId) {
    throw new Error('Un administrador no puede modificar el estado de su propia cuenta.');
  }

  try {
    const userDocRef = doc(db, 'users', targetUserId);
    // Modificar exclusivamente el campo 'status'
    await updateDoc(userDocRef, {
      status: newStatus,
    });
  } catch (error: any) {
    console.error(`Error al actualizar estado del usuario ${targetUserId} a ${newStatus}:`, error);
    throw error;
  }
}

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
  birthDate: string;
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

const ADMIN_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADMIN_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function getTodayBuenosAiresDateStr(nowDate: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowDate);
}

export function validateBirthDateInput(
  birthDate: string,
  allowEmpty: boolean,
  nowDate: Date = new Date()
): string | null {
  const trimmed = birthDate.trim();
  if (!trimmed) {
    return allowEmpty ? null : 'Ingresá la fecha de nacimiento.';
  }

  const match = trimmed.match(ADMIN_DATE_REGEX);
  if (!match) {
    return 'La fecha de nacimiento no es válida.';
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
    return 'La fecha de nacimiento no es válida.';
  }

  const parsedUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    isNaN(parsedUtc.getTime()) ||
    parsedUtc.getUTCFullYear() !== year ||
    parsedUtc.getUTCMonth() !== month - 1 ||
    parsedUtc.getUTCDate() !== day
  ) {
    return 'La fecha de nacimiento no corresponde a un día válido.';
  }

  const maxDate = getTodayBuenosAiresDateStr(nowDate);
  if (trimmed > maxDate) {
    return 'La fecha de nacimiento no puede ser una fecha futura.';
  }

  return null;
}

export function validateAdminCreateUserInput(input: {
  name: string;
  email: string;
  password: string;
  birthDate: string;
  role: string;
}): string | null {
  const trimmedName = input.name.trim();
  if (!trimmedName) return 'Ingresá el nombre y apellido.';
  if (trimmedName.length < 2) return 'El nombre y apellido debe tener al menos 2 caracteres.';
  if (trimmedName.length > 120) return 'El nombre y apellido no puede superar los 120 caracteres.';

  const trimmedEmail = input.email.trim().toLowerCase();
  if (!trimmedEmail) return 'Ingresá el correo electrónico.';
  if (!ADMIN_EMAIL_REGEX.test(trimmedEmail)) return 'Ingresá un correo electrónico válido.';

  if (!input.password) return 'Ingresá la contraseña inicial.';
  if (input.password.length < 6) {
    return 'La contraseña es demasiado débil. Utilizá al menos 6 caracteres.';
  }
  if (input.password.length > 128) {
    return 'La contraseña no puede superar los 128 caracteres.';
  }

  const birthDateError = validateBirthDateInput(input.birthDate, false);
  if (birthDateError) return birthDateError;

  if (input.role !== 'teacher' && input.role !== 'student') {
    return 'Seleccioná si el usuario será Profesor o Alumno.';
  }

  return null;
}

export function validateAdminUpdateUserInput(
  input: {
    name: string;
    email: string;
    birthDate: string;
  },
  allowEmptyBirthDate: boolean
): string | null {
  const trimmedName = input.name.trim();
  if (!trimmedName) return 'Ingresá el nombre y apellido.';
  if (trimmedName.length < 2) return 'El nombre y apellido debe tener al menos 2 caracteres.';
  if (trimmedName.length > 120) return 'El nombre y apellido no puede superar los 120 caracteres.';

  const trimmedEmail = input.email.trim().toLowerCase();
  if (!trimmedEmail) return 'Ingresá el correo electrónico.';
  if (!ADMIN_EMAIL_REGEX.test(trimmedEmail)) return 'Ingresá un correo electrónico válido.';

  const birthDateError = validateBirthDateInput(input.birthDate, allowEmptyBirthDate);
  if (birthDateError) return birthDateError;

  return null;
}

export function parseAdminUserError(error: any, fallbackMessage: string): string {
  const rawCode = typeof error?.code === 'string' ? error.code : '';
  const code = rawCode.replace(/^functions\//i, '').toLowerCase();
  const rawMessage = typeof error?.message === 'string' ? error.message.trim() : '';
  const isSafeServerMessage =
    Boolean(rawMessage) &&
    !rawMessage.includes('INTERNAL') &&
    !rawMessage.includes('FirebaseError');

  switch (code) {
    case 'unauthenticated':
      return 'Tu sesión expiró. Iniciá sesión nuevamente como administrador.';
    case 'permission-denied':
      return isSafeServerMessage
        ? rawMessage
        : 'No tenés permisos de administrador activo para realizar esta operación.';
    case 'already-exists':
      return isSafeServerMessage
        ? rawMessage
        : 'Ya existe una cuenta registrada con este correo electrónico.';
    case 'invalid-argument':
      return isSafeServerMessage
        ? rawMessage
        : 'Revisá los datos ingresados e intentá nuevamente.';
    case 'not-found':
      return isSafeServerMessage
        ? rawMessage
        : 'No se encontró el usuario o el servicio solicitado no está disponible en este momento.';
    default:
      return isSafeServerMessage ? rawMessage : fallbackMessage;
  }
}

/**
 * Invoca la Cloud Function callable `adminCreateUser` (us-central1).
 * Nunca utiliza firebase/auth del cliente ni modifica la sesión del administrador.
 */
export async function adminCreateUser(
  payload: AdminCreateUserPayload,
  executor?: (cleanPayload: AdminCreateUserPayload) => Promise<AdminCreateUserResponse>
): Promise<AdminCreateUserResponse> {
  const cleanPayload: AdminCreateUserPayload = {
    name: payload.name.trim(),
    email: payload.email.trim().toLowerCase(),
    password: payload.password,
    birthDate: payload.birthDate.trim(),
    role: payload.role,
  };

  if (executor) {
    return await executor(cleanPayload);
  }

  const callable = httpsCallable<AdminCreateUserPayload, AdminCreateUserResponse>(
    functions,
    'adminCreateUser'
  );
  const result = await callable(cleanPayload);
  return result.data;
}

/**
 * Invoca la Cloud Function callable `adminUpdateUser` (us-central1).
 * Envía exclusivamente targetUid, name, email y birthDate (nunca role).
 */
export async function adminUpdateUser(
  payload: AdminUpdateUserPayload,
  executor?: (cleanPayload: AdminUpdateUserPayload) => Promise<AdminUpdateUserResponse>
): Promise<AdminUpdateUserResponse> {
  const cleanPayload: AdminUpdateUserPayload = {
    targetUid: payload.targetUid.trim(),
    name: payload.name.trim(),
    email: payload.email.trim().toLowerCase(),
    birthDate: payload.birthDate.trim(),
  };

  if (executor) {
    return await executor(cleanPayload);
  }

  const callable = httpsCallable<AdminUpdateUserPayload, AdminUpdateUserResponse>(
    functions,
    'adminUpdateUser'
  );
  const result = await callable(cleanPayload);
  return result.data;
}

