/**
 * Test Suite — Gestión administrativa de usuarios (Crear y Editar datos básicos)
 *
 * IMPORTANTE:
 * Todas las pruebas se ejecutan contra mocks en memoria de Firebase Admin Auth,
 * Firestore Admin y las funciones callables (NO modifican datos reales ni invocan Firebase en vivo).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const functionsRequire = createRequire(new URL('../functions/package.json', import.meta.url));
const { HttpsError } = functionsRequire('firebase-functions/v2/https');

import {
  adminCreateUserService,
  adminUpdateUserService,
  type AdminAuthAdapter,
} from '../functions/src/adminUserService';
import {
  adminCreateUser,
  adminUpdateUser,
  parseAdminUserError,
  validateAdminCreateUserInput,
  validateAdminUpdateUserInput,
} from '../src/services/adminService';
import { CreateUserModal } from '../src/components/admin/CreateUserModal';
import { EditUserModal } from '../src/components/admin/EditUserModal';
import type { UserProfile } from '../src/types/auth';

let passed = 0;

function assert(condition: boolean, msg: string): void {
  if (!condition) {
    console.error(`❌ FALLÓ: ${msg}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`✅ APROBÓ: ${msg}`);
}

async function assertRejectsWithCode(
  fn: () => Promise<any>,
  expectedCode: string,
  msg: string
): Promise<void> {
  try {
    await fn();
    console.error(`❌ FALLÓ (no lanzó error esperado ${expectedCode}): ${msg}`);
    process.exit(1);
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code !== expectedCode) {
      console.error(
        `❌ FALLÓ (${msg}): esperaba código "${expectedCode}", recibió "${code}" (${err?.message})`
      );
      process.exit(1);
    }
    passed += 1;
    console.log(`✅ APROBÓ: ${msg}`);
  }
}

interface MockAuthUser {
  uid: string;
  email: string;
  password?: string;
  displayName?: string;
  disabled: boolean;
  emailVerified: boolean;
}

class InMemoryAdminAuth implements AdminAuthAdapter {
  users = new Map<string, MockAuthUser>();
  private seq = 1;

  seed(user: MockAuthUser): void {
    this.users.set(user.uid, { ...user });
  }

  async getUser(uid: string): Promise<any> {
    const u = this.users.get(uid);
    if (!u) {
      const err: any = new Error('User not found');
      err.code = 'auth/user-not-found';
      throw err;
    }
    return { ...u };
  }

  async getUserByEmail(email: string): Promise<any> {
    const lower = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === lower) {
        return { ...u };
      }
    }
    const err: any = new Error('User not found');
    err.code = 'auth/user-not-found';
    throw err;
  }

  async createUser(props: {
    email: string;
    password: string;
    displayName: string;
    disabled?: boolean;
  }): Promise<any> {
    const lower = props.email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === lower) {
        const err: any = new Error('Email already exists');
        err.code = 'auth/email-already-exists';
        throw err;
      }
    }
    const uid = `uid_created_${this.seq++}`;
    const record: MockAuthUser = {
      uid,
      email: lower,
      password: props.password,
      displayName: props.displayName,
      disabled: Boolean(props.disabled),
      emailVerified: false,
    };
    this.users.set(uid, record);
    return { ...record };
  }

  async updateUser(
    uid: string,
    props: { displayName?: string | null; email?: string; emailVerified?: boolean }
  ): Promise<any> {
    const existing = this.users.get(uid);
    if (!existing) {
      const err: any = new Error('User not found');
      err.code = 'auth/user-not-found';
      throw err;
    }
    if (props.email) {
      const lower = props.email.toLowerCase();
      for (const other of this.users.values()) {
        if (other.uid !== uid && other.email.toLowerCase() === lower) {
          const err: any = new Error('Email already exists');
          err.code = 'auth/email-already-exists';
          throw err;
        }
      }
      existing.email = lower;
    }
    if (props.displayName !== undefined) {
      existing.displayName = props.displayName ?? undefined;
    }
    if (props.emailVerified !== undefined) {
      existing.emailVerified = props.emailVerified;
    }
    return { ...existing };
  }

  async deleteUser(uid: string): Promise<void> {
    this.users.delete(uid);
  }
}

class InMemoryFirestore {
  docs = new Map<string, Record<string, any>>();
  failNextCreate = false;
  failNextUpdate = false;

  seed(col: string, id: string, data: Record<string, any>): void {
    this.docs.set(`${col}/${id}`, { ...data });
  }

  getRaw(col: string, id: string): Record<string, any> | undefined {
    return this.docs.get(`${col}/${id}`);
  }

  collection(colName: string) {
    return {
      doc: (id: string) => ({
        id,
        get: async () => {
          const data = this.docs.get(`${colName}/${id}`);
          return {
            id,
            exists: Boolean(data),
            data: () => (data ? { ...data } : undefined),
          };
        },
        create: async (data: Record<string, any>) => {
          if (this.failNextCreate) {
            this.failNextCreate = false;
            throw new Error('Simulated Firestore write failure on create');
          }
          if (this.docs.has(`${colName}/${id}`)) {
            throw new Error('Document already exists');
          }
          this.docs.set(`${colName}/${id}`, { ...data });
        },
        update: async (patch: Record<string, any>) => {
          if (this.failNextUpdate) {
            this.failNextUpdate = false;
            throw new Error('Simulated Firestore write failure on update');
          }
          const existing = this.docs.get(`${colName}/${id}`);
          if (!existing) throw new Error('Document not found');
          this.docs.set(`${colName}/${id}`, { ...existing, ...patch });
        },
      }),
      where: (field: string, op: string, value: any) => ({
        limit: (n: number) => ({
          get: async () => {
            const matched: Array<{ id: string; data: () => Record<string, any> }> = [];
            for (const [key, docData] of this.docs.entries()) {
              if (!key.startsWith(`${colName}/`)) continue;
              if (op === '==' && docData[field] === value) {
                const id = key.slice(colName.length + 1);
                matched.push({ id, data: () => ({ ...docData }) });
                if (matched.length >= n) break;
              }
            }
            return { docs: matched };
          },
        }),
      }),
    };
  }
}

async function runTests(): Promise<void> {
  console.log('=== INICIANDO PRUEBAS DE GESTIÓN ADMINISTRATIVA DE USUARIOS ===');

  const fixedNow = new Date('2026-12-04T15:00:00.000Z');
  const db = new InMemoryFirestore();
  const auth = new InMemoryAdminAuth();

  // Sembrar cuentas de prueba en memoria
  db.seed('users', 'admin_active', {
    uid: 'admin_active',
    name: 'Admin Principal',
    email: 'admin@musickids.test',
    role: 'admin',
    status: 'active',
  });
  db.seed('users', 'admin_disabled', {
    uid: 'admin_disabled',
    name: 'Admin Desactivado',
    email: 'admin-off@musickids.test',
    role: 'admin',
    status: 'disabled',
  });
  db.seed('users', 'teacher_1', {
    uid: 'teacher_1',
    name: 'Profe Original',
    email: 'profe1@musickids.test',
    role: 'teacher',
    status: 'active',
    photoURL: 'https://example.com/photo.jpg',
    authProvider: 'email',
    birthDate: '1990-05-12',
    instruments: ['guitar', 'vocal'],
    education: 'Conservatorio Nacional',
    bio: 'Docente de guitarra',
    singleLessonPrice: 15000,
  });
  auth.seed({
    uid: 'teacher_1',
    email: 'profe1@musickids.test',
    password: 'originalSecretPassword',
    displayName: 'Profe Original',
    disabled: false,
    emailVerified: true,
  });
  db.seed('users', 'student_1', {
    uid: 'student_1',
    name: 'Alumno Uno',
    email: 'alumno1@musickids.test',
    role: 'student',
    status: 'active',
    photoURL: null,
    authProvider: 'email',
    bio: 'Me gusta el piano',
  });
  auth.seed({
    uid: 'student_1',
    email: 'alumno1@musickids.test',
    password: 'studentPassword123',
    displayName: 'Alumno Uno',
    disabled: false,
    emailVerified: true,
  });

  // ---------------------------------------------------------------------------
  // 1. Protección de seguridad en servidor (solo admin autenticado y activo)
  // ---------------------------------------------------------------------------
  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        '',
        {
          name: 'Test',
          email: 't@test.com',
          password: 'password123',
          birthDate: '2000-01-01',
          role: 'student',
        },
        fixedNow
      ),
    'unauthenticated',
    '1a. adminCreateUser rechaza invocaciones sin UID autenticado'
  );

  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'teacher_1',
        {
          name: 'Test',
          email: 't@test.com',
          password: 'password123',
          birthDate: '2000-01-01',
          role: 'student',
        },
        fixedNow
      ),
    'permission-denied',
    '1b. adminCreateUser rechaza a usuarios con rol Profesor'
  );

  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'admin_disabled',
        {
          name: 'Test',
          email: 't@test.com',
          password: 'password123',
          birthDate: '2000-01-01',
          role: 'student',
        },
        fixedNow
      ),
    'permission-denied',
    '1c. adminCreateUser rechaza a un administrador desactivado'
  );

  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'admin_active',
        {
          name: 'Intento Admin',
          email: 'nuevo-admin@test.com',
          password: 'password123',
          birthDate: '1990-01-01',
          role: 'admin' as any,
        },
        fixedNow
      ),
    'permission-denied',
    '1d. adminCreateUser prohíbe crear usuarios con rol Admin'
  );

  // ---------------------------------------------------------------------------
  // 2. Creación de Profesor y Alumno (sincronía Auth/Firestore, sin guardar contraseña)
  // ---------------------------------------------------------------------------
  const createdTeacher = await adminCreateUserService(
    db as any,
    auth,
    'admin_active',
    {
      name: '  Lucía   Peralta  ',
      email: 'Lucia.Peralta@MusicKids.Test ',
      password: 'ClaveInicial2026!',
      birthDate: '1992-08-15',
      role: 'teacher',
    },
    fixedNow
  );
  const teacherDoc = db.getRaw('users', createdTeacher.uid);
  const teacherAuth = auth.users.get(createdTeacher.uid);

  assert(
    createdTeacher.success === true &&
      createdTeacher.role === 'teacher' &&
      createdTeacher.status === 'active' &&
      createdTeacher.email === 'lucia.peralta@musickids.test' &&
      Boolean(teacherDoc) &&
      Boolean(teacherAuth) &&
      teacherDoc!.uid === createdTeacher.uid &&
      teacherAuth!.uid === createdTeacher.uid &&
      teacherDoc!.name === 'Lucía Peralta' &&
      teacherAuth!.displayName === 'Lucía Peralta' &&
      teacherDoc!.birthDate === '1992-08-15' &&
      teacherDoc!.authProvider === 'email' &&
      teacherDoc!.photoURL === null &&
      Array.isArray(teacherDoc!.instruments) &&
      teacherDoc!.education === '' &&
      teacherDoc!.bio === '' &&
      !('password' in teacherDoc!),
    '2a. Creación de Profesor sincroniza mismo UID en Auth y Firestore, inicializa campos de rol y nunca almacena contraseña en Firestore'
  );

  const createdStudent = await adminCreateUserService(
    db as any,
    auth,
    'admin_active',
    {
      name: 'Mateo Díaz',
      email: 'mateo@musickids.test',
      password: 'ClaveAlumno2026!',
      birthDate: '2014-03-20',
      role: 'student',
    },
    fixedNow
  );
  const studentDoc = db.getRaw('users', createdStudent.uid);
  assert(
    createdStudent.success === true &&
      createdStudent.role === 'student' &&
      studentDoc?.uid === createdStudent.uid &&
      studentDoc?.bio === '' &&
      studentDoc?.birthDate === '2014-03-20' &&
      !('password' in studentDoc!),
    '2b. Creación de Alumno sincroniza mismo UID, inicializa campos obligatorios y no almacena contraseña'
  );

  // Duplicado de correo
  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'admin_active',
        {
          name: 'Duplicado',
          email: 'MATEO@musickids.test',
          password: 'password123',
          birthDate: '2010-01-01',
          role: 'student',
        },
        fixedNow
      ),
    'already-exists',
    '2c. adminCreateUser rechaza correos electrónicos ya existentes'
  );

  // Rollback anti-huérfanos si falla Firestore
  const authCountBeforeFail = auth.users.size;
  db.failNextCreate = true;
  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'admin_active',
        {
          name: 'Fallo Parcial',
          email: 'fallo@musickids.test',
          password: 'password123',
          birthDate: '2001-05-05',
          role: 'student',
        },
        fixedNow
      ),
    'internal',
    '2d. Si falla la escritura en Firestore durante la creación, devuelve error interno'
  );
  assert(
    auth.users.size === authCountBeforeFail,
    '2e. Rollback anti-huérfanos elimina el usuario de Authentication si falla Firestore'
  );

  // Validación de fecha futura y contraseña corta
  await assertRejectsWithCode(
    () =>
      adminCreateUserService(
        db as any,
        auth,
        'admin_active',
        {
          name: 'Futuro',
          email: 'futuro@musickids.test',
          password: 'password123',
          birthDate: '2027-01-01',
          role: 'student',
        },
        fixedNow
      ),
    'invalid-argument',
    '2f. adminCreateUser rechaza fecha de nacimiento futura'
  );

  // ---------------------------------------------------------------------------
  // 3. Edición de usuarios existentes (sin cambio de rol, sync Auth + Firestore)
  // ---------------------------------------------------------------------------
  await assertRejectsWithCode(
    () =>
      adminUpdateUserService(
        db as any,
        auth,
        'admin_active',
        {
          targetUid: 'teacher_1',
          name: 'Profe Editado',
          email: 'profe1@musickids.test',
          birthDate: '1990-05-12',
          role: 'admin',
        } as any,
        fixedNow
      ),
    'permission-denied',
    '3a. adminUpdateUser rechaza explícitamente cualquier intento de modificar el rol'
  );

  await assertRejectsWithCode(
    () =>
      adminUpdateUserService(
        db as any,
        auth,
        'admin_active',
        {
          targetUid: 'admin_active',
          name: 'Intento Editar Admin',
          email: 'admin@musickids.test',
          birthDate: '1985-01-01',
        },
        fixedNow
      ),
    'permission-denied',
    '3b. adminUpdateUser prohíbe editar cuentas con rol Admin'
  );

  await assertRejectsWithCode(
    () =>
      adminUpdateUserService(
        db as any,
        auth,
        'admin_active',
        {
          targetUid: 'teacher_1',
          name: 'Profe Colisión',
          email: 'alumno1@musickids.test',
          birthDate: '1990-05-12',
        },
        fixedNow
      ),
    'already-exists',
    '3c. adminUpdateUser impide asignar un correo ya utilizado por otra cuenta'
  );

  // Edición sin cambiar correo -> mantiene emailVerified=true y preserva resto del perfil
  const sameEmailUpdate = await adminUpdateUserService(
    db as any,
    auth,
    'admin_active',
    {
      targetUid: 'teacher_1',
      name: 'Profe Actualizado',
      email: 'profe1@musickids.test',
      birthDate: '1991-06-15',
    },
    fixedNow
  );
  const teacherAfterSameEmailDoc = db.getRaw('users', 'teacher_1')!;
  const teacherAfterSameEmailAuth = auth.users.get('teacher_1')!;
  assert(
    sameEmailUpdate.success === true &&
      sameEmailUpdate.emailChanged === false &&
      sameEmailUpdate.emailVerified === true &&
      teacherAfterSameEmailAuth.emailVerified === true &&
      teacherAfterSameEmailAuth.displayName === 'Profe Actualizado' &&
      teacherAfterSameEmailAuth.password === 'originalSecretPassword' &&
      teacherAfterSameEmailDoc.name === 'Profe Actualizado' &&
      teacherAfterSameEmailDoc.birthDate === '1991-06-15' &&
      teacherAfterSameEmailDoc.role === 'teacher' &&
      teacherAfterSameEmailDoc.status === 'active' &&
      teacherAfterSameEmailDoc.education === 'Conservatorio Nacional' &&
      teacherAfterSameEmailDoc.singleLessonPrice === 15000 &&
      teacherAfterSameEmailDoc.instruments.length === 2,
    '3d. Editar sin cambiar correo conserva emailVerified=true, rol, contraseña, estado y datos del perfil'
  );

  // Edición cambiando correo -> sincroniza Auth + Firestore y reinicia emailVerified=false
  const changedEmailUpdate = await adminUpdateUserService(
    db as any,
    auth,
    'admin_active',
    {
      targetUid: 'teacher_1',
      name: 'Profe Nuevo Mail',
      email: 'nuevo.profe@musickids.test',
      birthDate: '1991-06-15',
    },
    fixedNow
  );
  const teacherAfterEmailChangeDoc = db.getRaw('users', 'teacher_1')!;
  const teacherAfterEmailChangeAuth = auth.users.get('teacher_1')!;
  assert(
    changedEmailUpdate.success === true &&
      changedEmailUpdate.emailChanged === true &&
      changedEmailUpdate.emailVerified === false &&
      teacherAfterEmailChangeAuth.email === 'nuevo.profe@musickids.test' &&
      teacherAfterEmailChangeAuth.emailVerified === false &&
      teacherAfterEmailChangeDoc.email === 'nuevo.profe@musickids.test' &&
      teacherAfterEmailChangeDoc.role === 'teacher' &&
      teacherAfterEmailChangeAuth.password === 'originalSecretPassword',
    '3e. Cambiar correo sincroniza Auth y Firestore, reinicia emailVerified=false y conserva UID, rol y contraseña'
  );

  // Rollback en edición si falla Firestore
  db.failNextUpdate = true;
  await assertRejectsWithCode(
    () =>
      adminUpdateUserService(
        db as any,
        auth,
        'admin_active',
        {
          targetUid: 'student_1',
          name: 'Alumno Fallo',
          email: 'alumno.fallo@musickids.test',
          birthDate: '2012-09-10',
        },
        fixedNow
      ),
    'internal',
    '3f. Si falla Firestore durante la edición, devuelve error interno'
  );
  const studentAuthAfterRollback = auth.users.get('student_1')!;
  assert(
    studentAuthAfterRollback.email === 'alumno1@musickids.test' &&
      studentAuthAfterRollback.displayName === 'Alumno Uno' &&
      studentAuthAfterRollback.emailVerified === true,
    '3g. Rollback en edición restaura correo, nombre y emailVerified originales en Authentication'
  );

  // ---------------------------------------------------------------------------
  // 4. Frontend: validaciones, payload sin rol, preservación de sesión y modales
  // ---------------------------------------------------------------------------
  assert(
    validateAdminCreateUserInput({
      name: 'Ana',
      email: 'ana@test.com',
      password: '123',
      birthDate: '2000-01-01',
      role: 'student',
    }) !== null &&
      validateAdminCreateUserInput({
        name: 'Ana',
        email: 'ana@test.com',
        password: 'password123',
        birthDate: '2000-01-01',
        role: 'admin',
      }) !== null &&
      validateAdminCreateUserInput({
        name: 'Ana Pérez',
        email: 'ana@test.com',
        password: 'password123',
        birthDate: '2000-01-01',
        role: 'teacher',
      }) === null &&
      validateAdminUpdateUserInput(
        { name: 'Ana Pérez', email: 'ana@test.com', birthDate: '' },
        true
      ) === null,
    '4a. Validaciones de frontend coinciden con las reglas de creación y edición (rechazan Admin y contraseñas débiles)'
  );

  let capturedUpdateKeys: string[] = [];
  await adminUpdateUser(
    {
      targetUid: 'student_1',
      name: 'Alumno Uno Editado',
      email: 'ALUMNO1@musickids.test',
      birthDate: '2012-01-01',
    },
    async (cleanPayload) => {
      capturedUpdateKeys = Object.keys(cleanPayload).sort();
      return {
        success: true,
        uid: cleanPayload.targetUid,
        name: cleanPayload.name,
        email: cleanPayload.email,
        birthDate: cleanPayload.birthDate,
        role: 'student',
        emailChanged: false,
        emailVerified: true,
        message: 'ok',
      };
    }
  );
  assert(
    JSON.stringify(capturedUpdateKeys) ===
      JSON.stringify(['birthDate', 'email', 'name', 'targetUid']),
    '4b. El servicio frontend adminUpdateUser envía únicamente targetUid, name, email y birthDate (nunca role)'
  );

  let capturedCreateKeys: string[] = [];
  await adminCreateUser(
    {
      name: 'Nuevo Alumno',
      email: 'nuevo@musickids.test',
      password: 'Password123',
      birthDate: '2013-02-02',
      role: 'student',
    },
    async (cleanPayload) => {
      capturedCreateKeys = Object.keys(cleanPayload).sort();
      return {
        success: true,
        uid: 'uid_mock',
        name: cleanPayload.name,
        email: cleanPayload.email,
        birthDate: cleanPayload.birthDate,
        role: cleanPayload.role,
        status: 'active',
        message: 'ok',
      };
    }
  );
  assert(
    JSON.stringify(capturedCreateKeys) ===
      JSON.stringify(['birthDate', 'email', 'name', 'password', 'role']) &&
      parseAdminUserError({ code: 'functions/already-exists', message: '' }, 'fallback').includes(
        'correo'
      ),
    '4c. El servicio frontend adminCreateUser envía los 5 campos exactos y traduce errores al español'
  );

  // Verificar SSR de ambos modales y estructura de seguridad del código fuente
  const createModalHtml = renderToStaticMarkup(
    React.createElement(CreateUserModal, {
      isOpen: true,
      onClose: () => {},
      onCreated: () => {},
    })
  );
  const sampleTeacher: UserProfile = {
    uid: 'teacher_1',
    name: 'Profe Actualizado',
    email: 'profe1@musickids.test',
    role: 'teacher',
    status: 'active',
    photoURL: null,
    authProvider: 'email',
    birthDate: '1991-06-15',
    createdAt: null,
  };
  const editModalHtml = renderToStaticMarkup(
    React.createElement(EditUserModal, {
      user: sampleTeacher,
      isOpen: true,
      onClose: () => {},
      onUpdated: () => {},
    })
  );
  const editAdminModalHtml = renderToStaticMarkup(
    React.createElement(EditUserModal, {
      user: { ...sampleTeacher, uid: 'admin_active', role: 'admin' },
      isOpen: true,
      onClose: () => {},
      onUpdated: () => {},
    })
  );

  assert(
    createModalHtml.includes('Nuevo usuario') &&
      createModalHtml.includes('Nombre y apellido') &&
      createModalHtml.includes('Correo electrónico') &&
      createModalHtml.includes('Contraseña inicial') &&
      createModalHtml.includes('Fecha de nacimiento') &&
      createModalHtml.includes('Profesor') &&
      createModalHtml.includes('Alumno') &&
      !createModalHtml.includes('Administrador'),
    '4d. CreateUserModal renderiza exactamente los 5 campos y solo permite Profesor o Alumno'
  );

  assert(
    editModalHtml.includes('Editar usuario') &&
      editModalHtml.includes('Rol actual (solo lectura)') &&
      editModalHtml.includes('El rol de un usuario existente no puede modificarse.') &&
      editModalHtml.includes('Nombre y apellido') &&
      editModalHtml.includes('Correo electrónico') &&
      editModalHtml.includes('Fecha de nacimiento') &&
      editAdminModalHtml === '',
    '4e. EditUserModal muestra el rol como solo lectura y no renderiza para usuarios con rol Admin'
  );

  const adminServiceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/adminService.ts'),
    'utf8'
  );
  const adminDashboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/admin/AdminDashboard.tsx'),
    'utf8'
  );
  assert(
    !adminServiceSrc.includes('createUserWithEmailAndPassword') &&
      !/from\s+['"]firebase\/auth['"]/.test(adminServiceSrc) &&
      adminServiceSrc.includes("'adminCreateUser'") &&
      adminServiceSrc.includes("'adminUpdateUser'") &&
      adminDashboardSrc.includes('btn-new-user') &&
      adminDashboardSrc.includes('btn-edit-user-') &&
      adminDashboardSrc.includes('CreateUserModal') &&
      adminDashboardSrc.includes('EditUserModal'),
    '4f. El frontend usa exclusivamente callables (no importa firebase/auth ni cierra la sesión del admin) e integra ambos botones y modales en AdminDashboard'
  );

  // Verificar que HttpsError sigue cargado correctamente desde functions
  assert(typeof HttpsError === 'function', '4g. HttpsError de functions cargado correctamente');

  console.log(`\n🎉 TODAS LAS PRUEBAS DE ADMINISTRACIÓN DE USUARIOS APROBARON (${passed} aserciones)`);
}

runTests().catch((err) => {
  console.error('❌ Error inesperado:', err);
  process.exit(1);
});
