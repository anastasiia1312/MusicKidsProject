/**
 * Servicio backend de gestión administrativa de usuarios (MusicKids)
 *
 * Operaciones autorizadas:
 * - adminCreateUserService: crea un usuario (profesor o alumno) en Firebase Authentication
 *   y su documento en Firestore con el mismo UID, sin afectar la sesión del administrador.
 * - adminUpdateUserService: modifica exclusivamente nombre y apellido, correo electrónico
 *   y fecha de nacimiento de un usuario existente (profesor o alumno), sincronizando
 *   Firebase Authentication y Firestore sin permitir el cambio de rol.
 */

import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Auth, UserRecord } from 'firebase-admin/auth';
import type {
  AdminCreateUserPayload,
  AdminCreateUserResponse,
  AdminManagedUserRole,
  AdminUpdateUserPayload,
  AdminUpdateUserResponse,
} from './types';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_YYYY_MM_DD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 128;
const MAX_NAME_LENGTH = 120;
const MIN_BIRTH_YEAR = 1900;

export interface AdminAuthAdapter {
  getUser(uid: string): Promise<UserRecord>;
  getUserByEmail(email: string): Promise<UserRecord>;
  createUser(properties: {
    email: string;
    password: string;
    displayName: string;
    disabled?: boolean;
  }): Promise<UserRecord>;
  updateUser(
    uid: string,
    properties: {
      displayName?: string | null;
      email?: string;
      emailVerified?: boolean;
    }
  ): Promise<UserRecord>;
  deleteUser(uid: string): Promise<void>;
}

/**
 * Obtiene la fecha de hoy en formato YYYY-MM-DD en zona horaria de Buenos Aires
 * para validar fechas de nacimiento sin depender de la zona horaria del servidor.
 */
function getTodayBuenosAiresYmd(nowDate: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowDate);
}

function validateAndNormalizeName(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    throw new HttpsError('invalid-argument', 'El nombre y apellido es obligatorio.');
  }
  const trimmed = rawName.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2) {
    throw new HttpsError(
      'invalid-argument',
      'Ingresá un nombre y apellido válido (al menos 2 caracteres).'
    );
  }
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new HttpsError(
      'invalid-argument',
      `El nombre y apellido no puede superar los ${MAX_NAME_LENGTH} caracteres.`
    );
  }
  return trimmed;
}

function validateAndNormalizeEmail(rawEmail: unknown): string {
  if (typeof rawEmail !== 'string') {
    throw new HttpsError('invalid-argument', 'El correo electrónico es obligatorio.');
  }
  const normalized = rawEmail.trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
    throw new HttpsError('invalid-argument', 'Ingresá un correo electrónico válido.');
  }
  return normalized;
}

function validateInitialPassword(rawPassword: unknown): string {
  if (typeof rawPassword !== 'string' || !rawPassword) {
    throw new HttpsError('invalid-argument', 'La contraseña inicial es obligatoria.');
  }
  if (rawPassword.length < MIN_PASSWORD_LENGTH) {
    throw new HttpsError(
      'invalid-argument',
      'La contraseña es demasiado débil. Utilizá al menos 6 caracteres.'
    );
  }
  if (rawPassword.length > MAX_PASSWORD_LENGTH) {
    throw new HttpsError(
      'invalid-argument',
      `La contraseña no puede superar los ${MAX_PASSWORD_LENGTH} caracteres.`
    );
  }
  return rawPassword;
}

function validateBirthDate(rawBirthDate: unknown, allowEmpty: boolean, nowDate?: Date): string {
  if (rawBirthDate === undefined || rawBirthDate === null) {
    if (allowEmpty) return '';
    throw new HttpsError('invalid-argument', 'La fecha de nacimiento es obligatoria.');
  }
  if (typeof rawBirthDate !== 'string') {
    throw new HttpsError('invalid-argument', 'La fecha de nacimiento no es válida.');
  }
  const trimmed = rawBirthDate.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw new HttpsError('invalid-argument', 'La fecha de nacimiento es obligatoria.');
  }

  const match = trimmed.match(DATE_YYYY_MM_DD_REGEX);
  if (!match) {
    throw new HttpsError(
      'invalid-argument',
      'La fecha de nacimiento debe tener formato válido (AAAA-MM-DD).'
    );
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (year < MIN_BIRTH_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new HttpsError('invalid-argument', 'La fecha de nacimiento no es válida.');
  }

  const parsedUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    isNaN(parsedUtc.getTime()) ||
    parsedUtc.getUTCFullYear() !== year ||
    parsedUtc.getUTCMonth() !== month - 1 ||
    parsedUtc.getUTCDate() !== day
  ) {
    throw new HttpsError('invalid-argument', 'La fecha de nacimiento no corresponde a un día válido.');
  }

  const todayYmd = getTodayBuenosAiresYmd(nowDate);
  if (trimmed > todayYmd) {
    throw new HttpsError(
      'invalid-argument',
      'La fecha de nacimiento no puede ser una fecha futura.'
    );
  }

  return trimmed;
}

function validateManagedRole(rawRole: unknown): AdminManagedUserRole {
  if (rawRole === 'admin') {
    throw new HttpsError(
      'permission-denied',
      'No está permitido crear usuarios con rol Administrador.'
    );
  }
  if (rawRole !== 'teacher' && rawRole !== 'student') {
    throw new HttpsError(
      'invalid-argument',
      'El rol debe ser Profesor o Alumno.'
    );
  }
  return rawRole;
}

function assertOnlyAllowedKeys(
  payload: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>
): void {
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      if (key === 'role') {
        throw new HttpsError(
          'permission-denied',
          'No está permitido modificar el rol de un usuario existente.'
        );
      }
      throw new HttpsError(
        'invalid-argument',
        `El campo "${key}" no está autorizado para esta operación.`
      );
    }
  }
}

function getAuthErrorCode(err: any): string {
  const code = typeof err?.code === 'string' ? err.code : '';
  return code.toLowerCase();
}

/**
 * Verifica en servidor que el solicitante exista en Firestore, tenga rol 'admin'
 * y su cuenta se encuentre activa (status !== 'disabled').
 */
async function assertActiveAdmin(db: Firestore, callerUid: string): Promise<void> {
  if (!callerUid || typeof callerUid !== 'string' || !callerUid.trim()) {
    throw new HttpsError(
      'unauthenticated',
      'Debe iniciar sesión como administrador para realizar esta operación.'
    );
  }

  const callerSnap = await db.collection('users').doc(callerUid).get();
  if (!callerSnap.exists) {
    throw new HttpsError(
      'permission-denied',
      'No tiene permisos de administrador para realizar esta operación.'
    );
  }

  const callerData = callerSnap.data() || {};
  const callerRole = callerData.role;
  const callerStatus = callerData.status || 'active';

  if (callerRole !== 'admin' || callerStatus !== 'active') {
    throw new HttpsError(
      'permission-denied',
      'Solo un administrador activo puede realizar esta operación.'
    );
  }
}

/**
 * Crea un usuario (Profesor o Alumno) en Firebase Authentication y Firestore con el mismo UID.
 * - No afecta la sesión del administrador.
 * - Nunca persiste ni registra la contraseña.
 * - Si falla la creación en Firestore, elimina el usuario recién creado en Auth para evitar huérfanos.
 */
export async function adminCreateUserService(
  db: Firestore,
  auth: Auth | AdminAuthAdapter,
  callerUid: string,
  rawData: AdminCreateUserPayload,
  nowDate?: Date
): Promise<AdminCreateUserResponse> {
  // 1. Verificar administrador autenticado y activo
  await assertActiveAdmin(db, callerUid);

  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw new HttpsError('invalid-argument', 'Los datos del nuevo usuario son obligatorios.');
  }

  // 2. Aceptar exclusivamente campos autorizados
  assertOnlyAllowedKeys(
    rawData as unknown as Record<string, unknown>,
    new Set(['name', 'email', 'password', 'birthDate', 'role'])
  );

  // 3. Validar cada campo con las mismas reglas del registro y perfiles de MusicKids
  const name = validateAndNormalizeName(rawData.name);
  const email = validateAndNormalizeEmail(rawData.email);
  const password = validateInitialPassword(rawData.password);
  const birthDate = validateBirthDate(rawData.birthDate, false, nowDate);
  const role = validateManagedRole(rawData.role);

  // 4. Comprobar previamente si el correo ya existe en Authentication
  try {
    await auth.getUserByEmail(email);
    throw new HttpsError(
      'already-exists',
      'Ya existe una cuenta registrada con este correo electrónico.'
    );
  } catch (err: any) {
    if (err instanceof HttpsError) throw err;
    const code = getAuthErrorCode(err);
    if (code !== 'auth/user-not-found') {
      throw new HttpsError(
        'internal',
        'No se pudo validar la disponibilidad del correo electrónico.'
      );
    }
  }

  // 5. Crear usuario en Firebase Authentication (sin modificar la sesión del administrador)
  let createdAuthUser: UserRecord;
  try {
    createdAuthUser = await auth.createUser({
      email,
      password,
      displayName: name,
      disabled: false,
    });
  } catch (err: any) {
    const code = getAuthErrorCode(err);
    if (code === 'auth/email-already-exists') {
      throw new HttpsError(
        'already-exists',
        'Ya existe una cuenta registrada con este correo electrónico.'
      );
    }
    if (code === 'auth/invalid-email') {
      throw new HttpsError('invalid-argument', 'Ingresá un correo electrónico válido.');
    }
    if (code === 'auth/invalid-password' || code === 'auth/weak-password') {
      throw new HttpsError(
        'invalid-argument',
        'La contraseña es demasiado débil. Utilizá al menos 6 caracteres.'
      );
    }
    console.error('Error al crear usuario en Firebase Auth (sin credenciales):', code || 'unknown');
    throw new HttpsError('internal', 'No se pudo crear la cuenta en Firebase Authentication.');
  }

  const createdUid = createdAuthUser.uid;

  // 6. Construir documento en Firestore respetando exactamente el modelo existente por rol
  // (NUNCA se incluye la contraseña)
  const baseUserDoc: Record<string, unknown> = {
    uid: createdUid,
    name,
    email,
    role,
    status: 'active',
    photoURL: null,
    authProvider: 'email',
    birthDate,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (role === 'teacher') {
    baseUserDoc.instruments = [];
    baseUserDoc.education = '';
    baseUserDoc.bio = '';
  } else {
    baseUserDoc.bio = '';
  }

  // 7. Guardar documento en Firestore; si falla, revertir la cuenta en Auth para evitar huérfanos
  try {
    await db.collection('users').doc(createdUid).create(baseUserDoc);
  } catch (firestoreErr: any) {
    console.error(
      `Error al crear documento Firestore users/${createdUid}; revirtiendo cuenta en Auth.`
    );
    try {
      await auth.deleteUser(createdUid);
    } catch (rollbackErr: any) {
      console.error(
        `Error crítico al revertir cuenta Auth huérfana para uid=${createdUid}:`,
        getAuthErrorCode(rollbackErr) || 'unknown'
      );
    }
    throw new HttpsError(
      'internal',
      'No se pudo guardar el perfil del usuario en la base de datos. Se revirtió la creación en autenticación para evitar inconsistencias.'
    );
  }

  return {
    success: true,
    uid: createdUid,
    name,
    email,
    birthDate,
    role,
    status: 'active',
    message: `Usuario ${name} creado correctamente.`,
  };
}

/**
 * Modifica exclusivamente nombre y apellido, correo electrónico y fecha de nacimiento
 * de un usuario existente con rol Profesor o Alumno, sincronizando Authentication y Firestore.
 * - Impide cambiar el rol, el UID, la contraseña, el estado y otros datos del perfil.
 * - Verifica duplicados de correo y reinicia emailVerified=false cuando cambia el correo.
 * - Revierte cambios en Authentication si falla la escritura en Firestore.
 */
export async function adminUpdateUserService(
  db: Firestore,
  auth: Auth | AdminAuthAdapter,
  callerUid: string,
  rawData: AdminUpdateUserPayload,
  nowDate?: Date
): Promise<AdminUpdateUserResponse> {
  // 1. Verificar administrador autenticado y activo
  await assertActiveAdmin(db, callerUid);

  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw new HttpsError('invalid-argument', 'Los datos para editar el usuario son obligatorios.');
  }

  // 2. Aceptar exclusivamente campos autorizados (rechaza explícitamente 'role' y cualquier otro)
  assertOnlyAllowedKeys(
    rawData as unknown as Record<string, unknown>,
    new Set(['targetUid', 'name', 'email', 'birthDate'])
  );

  const targetUid = typeof rawData.targetUid === 'string' ? rawData.targetUid.trim() : '';
  if (!targetUid) {
    throw new HttpsError('invalid-argument', 'El identificador del usuario es obligatorio.');
  }

  // 3. Cargar usuario destino en Firestore y validar que sea Profesor o Alumno
  const userDocRef = db.collection('users').doc(targetUid);
  const existingDocSnap = await userDocRef.get();
  if (!existingDocSnap.exists) {
    throw new HttpsError('not-found', 'No se encontró el usuario solicitado en la base de datos.');
  }

  const existingData = existingDocSnap.data() || {};
  const existingRole = existingData.role;
  if (existingRole !== 'teacher' && existingRole !== 'student') {
    throw new HttpsError(
      'permission-denied',
      'Solo se permite editar usuarios con rol Profesor o Alumno.'
    );
  }

  // 4. Validar campos editables
  const name = validateAndNormalizeName(rawData.name);
  const email = validateAndNormalizeEmail(rawData.email);
  const existingBirthDate =
    typeof existingData.birthDate === 'string' ? existingData.birthDate.trim() : '';
  // Permitir fecha vacía únicamente si el usuario heredado no tenía fecha previa y se dejó vacía
  const birthDate = validateBirthDate(rawData.birthDate, existingBirthDate === '', nowDate);

  // 5. Cargar usuario destino en Firebase Authentication
  let authUser: UserRecord;
  try {
    authUser = await auth.getUser(targetUid);
  } catch (err: any) {
    const code = getAuthErrorCode(err);
    if (code === 'auth/user-not-found') {
      throw new HttpsError(
        'not-found',
        'No se encontró la cuenta del usuario en Firebase Authentication.'
      );
    }
    throw new HttpsError(
      'internal',
      'No se pudo consultar la cuenta del usuario en Firebase Authentication.'
    );
  }

  const previousAuthEmail = (authUser.email || '').trim().toLowerCase();
  const previousAuthDisplayName = authUser.displayName;
  const previousEmailVerified = Boolean(authUser.emailVerified);
  const emailChanged = email !== previousAuthEmail;

  // 6. Si cambia el correo, verificar que no esté utilizado por otra cuenta en Auth ni Firestore
  if (emailChanged) {
    try {
      const otherAuthUser = await auth.getUserByEmail(email);
      if (otherAuthUser.uid !== targetUid) {
        throw new HttpsError(
          'already-exists',
          'Ya existe otra cuenta registrada con ese correo electrónico.'
        );
      }
    } catch (err: any) {
      if (err instanceof HttpsError) throw err;
      const code = getAuthErrorCode(err);
      if (code !== 'auth/user-not-found') {
        throw new HttpsError(
          'internal',
          'No se pudo verificar si el correo electrónico ya está en uso.'
        );
      }
    }

    const dupFirestoreSnap = await db
      .collection('users')
      .where('email', '==', email)
      .limit(2)
      .get();
    const hasOtherFirestoreUser = dupFirestoreSnap.docs.some((d) => d.id !== targetUid);
    if (hasOtherFirestoreUser) {
      throw new HttpsError(
        'already-exists',
        'Ya existe otra cuenta registrada con ese correo electrónico.'
      );
    }
  }

  // 7. Sincronizar Firebase Authentication primero
  const authUpdatePayload: {
    displayName: string;
    email?: string;
    emailVerified?: boolean;
  } = {
    displayName: name,
  };

  if (emailChanged) {
    authUpdatePayload.email = email;
    // Al cambiar el correo electrónico, se reinicia el estado de verificación
    authUpdatePayload.emailVerified = false;
  }

  let updatedAuthUser: UserRecord;
  try {
    updatedAuthUser = await auth.updateUser(targetUid, authUpdatePayload);
  } catch (err: any) {
    const code = getAuthErrorCode(err);
    if (code === 'auth/email-already-exists') {
      throw new HttpsError(
        'already-exists',
        'Ya existe otra cuenta registrada con ese correo electrónico.'
      );
    }
    if (code === 'auth/invalid-email') {
      throw new HttpsError('invalid-argument', 'Ingresá un correo electrónico válido.');
    }
    console.error(`Error al actualizar usuario ${targetUid} en Firebase Auth:`, code || 'unknown');
    throw new HttpsError(
      'internal',
      'No se pudieron actualizar los datos en Firebase Authentication.'
    );
  }

  // 8. Actualizar EXCLUSIVAMENTE los campos autorizados en Firestore (preserva rol, status, perfil y relaciones)
  try {
    await userDocRef.update({
      name,
      email,
      birthDate,
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (firestoreErr: any) {
    console.error(
      `Error al actualizar documento Firestore users/${targetUid}; revirtiendo cambios en Auth.`
    );
    try {
      const rollbackPayload: {
        displayName?: string | null;
        email?: string;
        emailVerified?: boolean;
      } = {
        displayName: previousAuthDisplayName ?? null,
      };
      if (emailChanged && authUser.email) {
        rollbackPayload.email = authUser.email;
        rollbackPayload.emailVerified = previousEmailVerified;
      }
      await auth.updateUser(targetUid, rollbackPayload);
    } catch (rollbackErr: any) {
      console.error(
        `Error crítico al revertir Firebase Auth para uid=${targetUid}:`,
        getAuthErrorCode(rollbackErr) || 'unknown'
      );
    }
    throw new HttpsError(
      'internal',
      'No se pudo actualizar el perfil en la base de datos. Se revirtieron los cambios en autenticación.'
    );
  }

  return {
    success: true,
    uid: targetUid,
    name,
    email,
    birthDate,
    role: existingRole,
    emailChanged,
    emailVerified: Boolean(updatedAuthUser.emailVerified),
    message: `Los datos de ${name} se actualizaron correctamente.`,
  };
}
