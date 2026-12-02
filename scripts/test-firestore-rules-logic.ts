/**
 * Simulador JavaScript local de la lógica de las reglas de seguridad de Firestore (firestore.rules).
 *
 * IMPORTANTE: Este script es un simulador autocontenido en memoria para validación lógica rápida.
 * NO ejecuta el motor real de evaluación de Firestore Security Rules ni sustituye a Firebase Emulator Suite.
 *
 * Actualizado en Etapa 5:
 * - Se eliminaron las estructuras y métodos obsoletos de `teacherAvailability`.
 * - Se conservan las pruebas vigentes de usuarios, roles, escalada de privilegios, Google Auth y `lessons`.
 * - Se agregan pruebas de denegación por defecto (Client SDK) sobre la colección retirada `teacherAvailability`
 *   para todos los perfiles y operaciones (get, list, create, update, delete).
 */

import * as fs from 'fs';
import * as path from 'path';

type ClientOperation = 'get' | 'list' | 'create' | 'update' | 'delete';

interface RequestAuth {
  uid: string;
  token?: Record<string, any>;
}

interface FirestoreState {
  users: Record<string, any>;
  lessons: Record<string, any>;
}

const ACTIVE_TOP_LEVEL_COLLECTIONS = new Set<string>([
  'users',
  'lessons',
  'teacherRecurringSlots',
  'teacherScheduleExceptions',
  'monthlyBookings',
  'teacherSlotLocks',
  'teacherDailySchedule',
  'supportTickets',
  'tasks',
]);

class FirestoreRulesSimulator {
  private state: FirestoreState;
  private rulesSource: string;

  constructor(initialState: FirestoreState, rulesSource: string) {
    this.state = JSON.parse(JSON.stringify(initialState));
    this.rulesSource = rulesSource;
  }

  // Helpers de firestore.rules
  private isSignedIn(auth: RequestAuth | null): boolean {
    return auth !== null;
  }

  private hasUserData(auth: RequestAuth | null): boolean {
    if (!this.isSignedIn(auth)) return false;
    return !!this.state.users[auth!.uid];
  }

  private currentUserData(auth: RequestAuth | null): any {
    if (!this.hasUserData(auth)) return null;
    return this.state.users[auth!.uid];
  }

  private isActiveUser(auth: RequestAuth | null): boolean {
    if (!this.hasUserData(auth)) return false;
    const user = this.currentUserData(auth);
    const status = user.status ?? 'active';
    return status === 'active';
  }

  private isActiveAdmin(auth: RequestAuth | null): boolean {
    if (!this.isActiveUser(auth)) return false;
    const user = this.currentUserData(auth);
    return (user.role ?? '') === 'admin';
  }

  // Helper para diff().affectedKeys()
  private getAffectedKeys(existingData: Record<string, any>, incomingData: Record<string, any>): string[] {
    const keys = new Set([...Object.keys(existingData), ...Object.keys(incomingData)]);
    const affected: string[] = [];
    for (const key of keys) {
      if (JSON.stringify(existingData[key]) !== JSON.stringify(incomingData[key])) {
        affected.push(key);
      }
    }
    return affected;
  }

  // Verificación estructural de ausencia de match o comodines permisivos sobre una colección retirada
  public hasAnyMatchingRuleInFile(collectionName: string): boolean {
    const directMatch = new RegExp(`match\\s+/${collectionName}\\b`);
    const recursiveWildcard = /match\s+\/\{[^}]*=\*\*\}/;
    return directMatch.test(this.rulesSource) || recursiveWildcard.test(this.rulesSource);
  }

  // Evaluación Client SDK para colecciones sin bloque match (denegación implícita de Firestore Rules v2)
  public canClientAccessCollection(
    collectionName: string,
    _operation: ClientOperation,
    _auth: RequestAuth | null,
    _docContext?: { ownerTeacherId?: string; incomingData?: Record<string, any> }
  ): boolean {
    if (!ACTIVE_TOP_LEVEL_COLLECTIONS.has(collectionName)) {
      // Si el archivo firestore.rules tampoco contiene un match específico ni wildcard recursivo,
      // Firestore Rules v2 deniega por defecto todas las operaciones de Client SDK (get/list/create/update/delete).
      if (!this.hasAnyMatchingRuleInFile(collectionName)) {
        return false;
      }
      // Si existiera algún match inesperado en firestore.rules, fallar de forma visible (no asumir denegación).
      return true;
    }
    throw new Error(`Utilice los métodos específicos de la colección activa "${collectionName}".`);
  }

  // Reglas de users/{userId}
  public canReadUser(auth: RequestAuth | null, targetUserId: string): boolean {
    if (!this.isSignedIn(auth)) return false;
    return auth!.uid === targetUserId || this.isActiveUser(auth);
  }

  public canCreateUser(auth: RequestAuth | null, targetUserId: string, incomingData: any): boolean {
    if (!this.isSignedIn(auth)) return false;
    if (auth!.uid !== targetUserId) return false;
    if (incomingData.uid !== targetUserId) return false;
    if (!['student', 'teacher'].includes(incomingData.role)) return false;
    const status = incomingData.status ?? 'active';
    if (status !== 'active') return false;
    return true;
  }

  public canUpdateUser(auth: RequestAuth | null, targetUserId: string, incomingData: any): boolean {
    if (!this.isSignedIn(auth)) return false;
    const existingData = this.state.users[targetUserId];
    if (!existingData) return false;

    // Vía 1: Actualización propia por usuario activo
    const via1 =
      this.isActiveUser(auth) &&
      auth!.uid === targetUserId &&
      incomingData.uid === targetUserId &&
      (incomingData.role ?? '') === (existingData.role ?? '') &&
      (incomingData.status ?? 'active') === (existingData.status ?? 'active');

    if (via1) return true;

    // Vía 2: Activación/Desactivación por un administrador activo
    const affectedKeys = this.getAffectedKeys(existingData, incomingData);
    const hasOnlyStatus = affectedKeys.every((k) => k === 'status');
    const validStatus = ['active', 'disabled'].includes(incomingData.status);

    const via2 =
      this.isActiveAdmin(auth) &&
      auth!.uid !== targetUserId &&
      hasOnlyStatus &&
      validStatus;

    return via2;
  }

  public canDeleteUser(): boolean {
    return false; // allow delete: if false;
  }

  // Reglas de lessons/{lessonId}
  public canReadLesson(auth: RequestAuth | null, lessonData: any): boolean {
    if (!this.isActiveUser(auth)) return false;
    return lessonData.teacherId === auth!.uid || lessonData.studentId === auth!.uid;
  }

  public canCreateLesson(auth: RequestAuth | null, incomingData: any): boolean {
    if (!this.isActiveUser(auth)) return false;
    if (incomingData.teacherId !== auth!.uid) return false;
    const current = this.currentUserData(auth);
    if ((current.role ?? '') !== 'teacher') return false;
    return ['scheduled', 'in_progress', 'completed', 'cancelled'].includes(incomingData.status);
  }
}

// ======================= EJECUCIÓN DE LAS PRUEBAS =======================
const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const rulesSource = fs.readFileSync(rulesPath, 'utf8');

const mockState: FirestoreState = {
  users: {
    'admin-1': { uid: 'admin-1', name: 'Admin Principal', role: 'admin', status: 'active' },
    'teacher-1': { uid: 'teacher-1', name: 'Profesor Propietario', role: 'teacher', status: 'active' },
    'teacher-2': { uid: 'teacher-2', name: 'Profesor No Propietario', role: 'teacher', status: 'active' },
    'student-1': { uid: 'student-1', name: 'Alumno Activo', role: 'student', status: 'active' },
    'disabled-student': { uid: 'disabled-student', name: 'Alumno Desactivado', role: 'student', status: 'disabled' },
    'legacy-teacher': { uid: 'legacy-teacher', name: 'Profesor Sin Status', role: 'teacher' }, // No status -> activo por compatibilidad
  },
  lessons: {
    'lesson-1': { id: 'lesson-1', teacherId: 'teacher-1', studentId: 'student-1', status: 'scheduled' },
  },
};

const simulator = new FirestoreRulesSimulator(mockState, rulesSource);
const results: { name: string; passed: boolean; details: string }[] = [];

function assertTest(name: string, condition: boolean, details: string) {
  results.push({ name, passed: condition, details });
}

// --- PRUEBAS VIGENTES CONSERVADAS (users y lessons) ---

// 1. Administrador activo desactiva a un alumno
const canAdminDeactivateStudent = simulator.canUpdateUser(
  { uid: 'admin-1' },
  'student-1',
  { ...mockState.users['student-1'], status: 'disabled' }
);
assertTest('1. Administrador activo desactiva a un alumno', canAdminDeactivateStudent === true, 'Admin puede actualizar status a disabled');

// 2. Administrador activo reactiva a un alumno
const canAdminReactivateStudent = simulator.canUpdateUser(
  { uid: 'admin-1' },
  'disabled-student',
  { ...mockState.users['disabled-student'], status: 'active' }
);
assertTest('2. Administrador activo reactiva a un alumno', canAdminReactivateStudent === true, 'Admin puede actualizar status a active');

// 3. Administrador intenta desactivarse a sí mismo
const canAdminDeactivateSelf = simulator.canUpdateUser(
  { uid: 'admin-1' },
  'admin-1',
  { ...mockState.users['admin-1'], status: 'disabled' }
);
assertTest('3. Administrador intenta desactivarse a sí mismo', canAdminDeactivateSelf === false, 'Auto-desactivación denegada estrictamente');

// 4. Profesor intenta modificar su propio status
const canTeacherChangeOwnStatus = simulator.canUpdateUser(
  { uid: 'teacher-1' },
  'teacher-1',
  { ...mockState.users['teacher-1'], status: 'disabled' }
);
assertTest('4. Profesor intenta modificar su propio status', canTeacherChangeOwnStatus === false, 'Modificación propia de status denegada');

// 5. Alumno intenta asignarse el rol admin
const canStudentEscalateToAdminOnUpdate = simulator.canUpdateUser(
  { uid: 'student-1' },
  'student-1',
  { ...mockState.users['student-1'], role: 'admin' }
);
const canStudentEscalateToAdminOnCreate = simulator.canCreateUser(
  { uid: 'attacker-uid' },
  'attacker-uid',
  { uid: 'attacker-uid', name: 'Atacante', email: 'a@a.com', role: 'admin', status: 'active' }
);
assertTest(
  '5. Alumno intenta asignarse el rol admin',
  canStudentEscalateToAdminOnUpdate === false && canStudentEscalateToAdminOnCreate === false,
  'Escalada de rol prohibida en create y update'
);

// 6. Usuario desactivado intenta consultar clases
const canDisabledUserReadLesson = simulator.canReadLesson(
  { uid: 'disabled-student' },
  mockState.lessons['lesson-1']
);
assertTest('6. Usuario desactivado intenta consultar clases', canDisabledUserReadLesson === false, 'isActiveUser() bloquea lectura de clases para desactivados');

// 7. Usuario nuevo crea su perfil después de autenticarse con Google
const canNewUserCreateProfile = simulator.canCreateUser(
  { uid: 'new-google-user' },
  'new-google-user',
  { uid: 'new-google-user', name: 'Nuevo Alumno', email: 'nuevo@gmail.com', role: 'student', status: 'active' }
);
assertTest('7. Usuario nuevo crea su perfil después de autenticarse con Google', canNewUserCreateProfile === true, 'Registro seguro de nuevo alumno permitido con role válido');

// 8. Compatibilidad hacia atrás: usuario existente sin campo status se considera activo
const canLegacyTeacherReadOtherUser = simulator.canReadUser({ uid: 'legacy-teacher' }, 'student-1');
assertTest(
  '8. Usuario existente sin status se considera activo',
  canLegacyTeacherReadOtherUser === true,
  'Compatibilidad hacia atrás con status default active preservada en colección vigente users'
);

// --- PRUEBAS NUEVAS (ETAPA 5): DENEGACIÓN TOTAL DE teacherAvailability EN CLIENT SDK ---

const hasObsoleteRuleOrWildcard = simulator.hasAnyMatchingRuleInFile('teacherAvailability');
assertTest(
  '9. firestore.rules no contiene match /teacherAvailability ni comodín recursivo',
  hasObsoleteRuleOrWildcard === false,
  'Sin reglas específicas ni recursive wildcards que otorguen acceso a teacherAvailability'
);

const ALL_OPERATIONS: ClientOperation[] = ['get', 'list', 'create', 'update', 'delete'];

const denialActors: { label: string; auth: RequestAuth | null }[] = [
  { label: '10. Denegación teacherAvailability — Usuario no autenticado', auth: null },
  { label: '11. Denegación teacherAvailability — Alumno activo', auth: { uid: 'student-1' } },
  { label: '12. Denegación teacherAvailability — Profesor propietario', auth: { uid: 'teacher-1' } },
  { label: '13. Denegación teacherAvailability — Profesor no propietario', auth: { uid: 'teacher-2' } },
  { label: '14. Denegación teacherAvailability — Administrador (Client SDK)', auth: { uid: 'admin-1' } },
  { label: '15. Denegación teacherAvailability — Usuario desactivado', auth: { uid: 'disabled-student' } },
];

for (const actor of denialActors) {
  const opResults = ALL_OPERATIONS.map((op) => ({
    op,
    allowed: simulator.canClientAccessCollection('teacherAvailability', op, actor.auth, {
      ownerTeacherId: 'teacher-1',
      incomingData: { teacherId: 'teacher-1', date: '2026-10-20', startTime: '10:00', duration: 45, status: 'available' },
    }),
  }));
  const allDenied = opResults.every((r) => r.allowed === false);
  const summary = opResults.map((r) => `${r.op}:${r.allowed ? 'ALLOW' : 'DENY'}`).join(', ');
  assertTest(actor.label, allDenied, `Operaciones Client SDK -> ${summary}`);
}

// Imprimir reporte de resultados
console.log('\n================ RESULTADOS DE SIMULACIÓN LOCAL DE REGLAS ================');
console.log('(Nota: simulador JavaScript local; no sustituye al motor real de Firebase Emulator Suite)\n');
let allPassed = true;
for (const r of results) {
  const symbol = r.passed ? '✓ PASÓ' : '✗ FALLÓ';
  console.log(`${symbol} | ${r.name} -> ${r.details}`);
  if (!r.passed) allPassed = false;
}
console.log('==========================================================================');
console.log(`Estado global: ${allPassed ? `${results.length}/${results.length} PRUEBAS SUPERADAS EXITOSAMENTE` : 'HAY PRUEBAS FALLIDAS'}\n`);

if (!allPassed) {
  process.exit(1);
}
