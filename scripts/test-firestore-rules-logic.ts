/**
 * Simulador JavaScript local de la lógica de las reglas de seguridad de Firestore (firestore.rules).
 *
 * IMPORTANTE: Este script es un simulador autocontenido en memoria para validación lógica rápida.
 * NO ejecuta el motor real de evaluación de Firestore Security Rules ni sustituye a Firebase Emulator Suite.
 *
 * Actualizado en Etapa 3.1 (SEC-02):
 * - Se prohíben todas las escrituras directas desde cliente en `lessons/{lessonId}` (`allow create, update, delete: if false;`).
 * - Se agregan verificaciones (simulador local + inspección estática de `firestore.rules`) para confirmar:
 *   * Bloqueo de create/update/delete en `lessons` para profesor titular, profesor ajeno, alumno, admin y desactivado.
 *   * Preservación de lectura en `lessons/{lessonId}` para profesor y alumno asignados activos.
 *   * Preservación de lectura/escritura en `lessons/{lessonId}/whiteboard/{docId}` para profesor y alumno asignados activos.
 * - Se conservan las pruebas vigentes de usuarios, roles, escalada de privilegios, Google Auth y denegación de `teacherAvailability`.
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

  public canCreateLesson(_auth: RequestAuth | null, _incomingData: any): boolean {
    return false; // allow create, update, delete: if false; (SEC-02)
  }

  public canUpdateLesson(_auth: RequestAuth | null, _existingData: any, _incomingData: any): boolean {
    return false; // allow create, update, delete: if false; (SEC-02)
  }

  public canDeleteLesson(_auth: RequestAuth | null, _existingData: any): boolean {
    return false; // allow create, update, delete: if false; (SEC-02)
  }

  // Reglas de lessons/{lessonId}/whiteboard/{docId}
  public canReadWhiteboard(auth: RequestAuth | null, lessonId: string): boolean {
    if (!this.isActiveUser(auth)) return false;
    const lesson = this.state.lessons[lessonId];
    if (!lesson) return false;
    return lesson.teacherId === auth!.uid || lesson.studentId === auth!.uid;
  }

  public canWriteWhiteboard(auth: RequestAuth | null, lessonId: string): boolean {
    return this.canReadWhiteboard(auth, lessonId);
  }

  // Verificación estática del bloque match /lessons/{lessonId} en firestore.rules
  public inspectLessonsRuleBlock(): {
    found: boolean;
    hasReadRule: boolean;
    hasDenyAllWritesRule: boolean;
    hasPermissiveLessonWriteRule: boolean;
    hasWhiteboardSubcollectionRule: boolean;
  } {
    const startIdx = this.rulesSource.indexOf('match /lessons/{lessonId}');
    if (startIdx === -1) {
      return {
        found: false,
        hasReadRule: false,
        hasDenyAllWritesRule: false,
        hasPermissiveLessonWriteRule: false,
        hasWhiteboardSubcollectionRule: false,
      };
    }

    const nextTopMatchIdx = this.rulesSource.indexOf('match /teacherRecurringSlots/{slotId}', startIdx);
    const lessonsBlock =
      nextTopMatchIdx !== -1
        ? this.rulesSource.slice(startIdx, nextTopMatchIdx)
        : this.rulesSource.slice(startIdx);

    const whiteboardIdx = lessonsBlock.indexOf('match /whiteboard/{docId}');
    const lessonDocRulesOnly =
      whiteboardIdx !== -1 ? lessonsBlock.slice(0, whiteboardIdx) : lessonsBlock;
    const whiteboardBlock = whiteboardIdx !== -1 ? lessonsBlock.slice(whiteboardIdx) : '';

    const hasReadRule = /allow\s+read:\s+if\s+isActiveUser\(\)\s*&&/.test(lessonDocRulesOnly);
    const hasDenyAllWritesRule = /allow\s+create,\s*update,\s*delete:\s*if\s+false;/.test(lessonDocRulesOnly);
    const hasPermissiveLessonWriteRule =
      /allow\s+(?:write|create|update|delete)(?:\s*,\s*(?:write|create|update|delete))*:\s*if\s+(?!false\s*;)/.test(
        lessonDocRulesOnly
      );
    const hasWhiteboardSubcollectionRule =
      /match\s+\/whiteboard\/\{docId\}/.test(whiteboardBlock) &&
      /allow\s+read,\s*write:\s*if\s+isActiveUser\(\)\s*&&/.test(whiteboardBlock) &&
      /get\(\/databases\/\$\(database\)\/documents\/lessons\/\$\(lessonId\)\)\.data\.teacherId\s*==\s*request\.auth\.uid/.test(
        whiteboardBlock
      ) &&
      /get\(\/databases\/\$\(database\)\/documents\/lessons\/\$\(lessonId\)\)\.data\.studentId\s*==\s*request\.auth\.uid/.test(
        whiteboardBlock
      );

    return {
      found: true,
      hasReadRule,
      hasDenyAllWritesRule,
      hasPermissiveLessonWriteRule,
      hasWhiteboardSubcollectionRule,
    };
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

// --- PRUEBAS NUEVAS (ETAPA 3.1 / SEC-02): PROTECCIÓN DE lessons/{lessonId} Y PRESERVACIÓN DE whiteboard ---

const lessonsRuleInspection = simulator.inspectLessonsRuleBlock();
assertTest(
  '16. [Inspección estática firestore.rules] lessons/{lessonId} prohíbe create, update y delete',
  lessonsRuleInspection.found &&
    lessonsRuleInspection.hasDenyAllWritesRule &&
    !lessonsRuleInspection.hasPermissiveLessonWriteRule,
  'Bloque match /lessons/{lessonId} declara allow create, update, delete: if false; sin reglas permisivas de escritura'
);

assertTest(
  '17. [Inspección estática firestore.rules] lessons/{lessonId} conserva lectura y subcolección whiteboard',
  lessonsRuleInspection.hasReadRule && lessonsRuleInspection.hasWhiteboardSubcollectionRule,
  'Se mantienen intactos allow read en lessons/{lessonId} y allow read, write en match /whiteboard/{docId}'
);

const sampleNewLessonPayload = {
  id: 'lesson-new',
  teacherId: 'teacher-1',
  studentId: 'student-1',
  status: 'scheduled',
  duration: 45,
};
const existingLesson = mockState.lessons['lesson-1'];

const lessonWriteActors: { label: string; auth: RequestAuth | null; payloadTeacherId: string }[] = [
  {
    label: '18. [Mock] Profesor titular no puede crear, modificar ni eliminar lessons directamente',
    auth: { uid: 'teacher-1' },
    payloadTeacherId: 'teacher-1',
  },
  {
    label: '19. [Mock] Profesor no titular no puede crear, modificar ni eliminar lessons directamente',
    auth: { uid: 'teacher-2' },
    payloadTeacherId: 'teacher-2',
  },
  {
    label: '20. [Mock] Alumno asignado no puede crear, modificar ni eliminar lessons directamente',
    auth: { uid: 'student-1' },
    payloadTeacherId: 'teacher-1',
  },
  {
    label: '21. [Mock] Administrador (Client SDK) no puede crear, modificar ni eliminar lessons directamente',
    auth: { uid: 'admin-1' },
    payloadTeacherId: 'teacher-1',
  },
  {
    label: '22. [Mock] Usuario desactivado y anónimo no pueden escribir en lessons',
    auth: { uid: 'disabled-student' },
    payloadTeacherId: 'teacher-1',
  },
];

for (const actor of lessonWriteActors) {
  const canCreate = simulator.canCreateLesson(actor.auth, {
    ...sampleNewLessonPayload,
    teacherId: actor.payloadTeacherId,
  });
  const canUpdate = simulator.canUpdateLesson(actor.auth, existingLesson, {
    ...existingLesson,
    status: 'completed',
  });
  const canDelete = simulator.canDeleteLesson(actor.auth, existingLesson);

  const anonBlocked =
    actor.auth?.uid === 'disabled-student'
      ? !simulator.canCreateLesson(null, sampleNewLessonPayload) &&
        !simulator.canUpdateLesson(null, existingLesson, { ...existingLesson, status: 'cancelled' }) &&
        !simulator.canDeleteLesson(null, existingLesson)
      : true;

  assertTest(
    actor.label,
    canCreate === false && canUpdate === false && canDelete === false && anonBlocked,
    `create:${canCreate ? 'ALLOW' : 'DENY'}, update:${canUpdate ? 'ALLOW' : 'DENY'}, delete:${canDelete ? 'ALLOW' : 'DENY'}`
  );
}

// Verificación de permisos de lectura existentes en lessons/{lessonId}
const teacherCanReadOwnLesson = simulator.canReadLesson({ uid: 'teacher-1' }, existingLesson);
const studentCanReadAssignedLesson = simulator.canReadLesson({ uid: 'student-1' }, existingLesson);
const otherTeacherCannotReadLesson = !simulator.canReadLesson({ uid: 'teacher-2' }, existingLesson);
const adminCannotReadLessonDirectly = !simulator.canReadLesson({ uid: 'admin-1' }, existingLesson);
const anonCannotReadLesson = !simulator.canReadLesson(null, existingLesson);
assertTest(
  '23. [Mock] Permisos de lectura existentes en lessons/{lessonId} se mantienen intactos',
  teacherCanReadOwnLesson &&
    studentCanReadAssignedLesson &&
    otherTeacherCannotReadLesson &&
    adminCannotReadLessonDirectly &&
    anonCannotReadLesson,
  'Profesor y alumno asignados activos leen; profesor ajeno, admin y anónimo siguen denegados'
);

// Verificación de permisos de la subcolección lessons/{lessonId}/whiteboard/{docId}
const teacherCanUseWhiteboard =
  simulator.canReadWhiteboard({ uid: 'teacher-1' }, 'lesson-1') &&
  simulator.canWriteWhiteboard({ uid: 'teacher-1' }, 'lesson-1');
const studentCanUseWhiteboard =
  simulator.canReadWhiteboard({ uid: 'student-1' }, 'lesson-1') &&
  simulator.canWriteWhiteboard({ uid: 'student-1' }, 'lesson-1');
const thirdPartyCannotUseWhiteboard =
  !simulator.canReadWhiteboard({ uid: 'teacher-2' }, 'lesson-1') &&
  !simulator.canWriteWhiteboard({ uid: 'teacher-2' }, 'lesson-1') &&
  !simulator.canWriteWhiteboard({ uid: 'admin-1' }, 'lesson-1') &&
  !simulator.canWriteWhiteboard({ uid: 'disabled-student' }, 'lesson-1') &&
  !simulator.canWriteWhiteboard(null, 'lesson-1') &&
  !simulator.canWriteWhiteboard({ uid: 'teacher-1' }, 'lesson-inexistente');

assertTest(
  '24. [Mock] Permisos de la subcolección whiteboard permanecen intactos',
  teacherCanUseWhiteboard && studentCanUseWhiteboard && thirdPartyCannotUseWhiteboard,
  'Profesor y alumno asignados activos mantienen read/write en whiteboard; terceros y clases inexistentes denegados'
);

// Imprimir reporte de resultados
console.log('\n================ RESULTADOS DE SIMULACIÓN LOCAL DE REGLAS ================');
console.log('(Nota: pruebas con mocks en memoria + inspección estática de firestore.rules;');
console.log(' NO ejecutan el motor real de Security Rules ni sustituyen a Firebase Emulator Suite)\n');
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
