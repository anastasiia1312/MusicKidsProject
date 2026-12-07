/**
 * Simulador JavaScript local de la lógica de las reglas de seguridad de Firestore (firestore.rules).
 *
 * IMPORTANTE: Este script es un simulador autocontenido en memoria para validación lógica rápida.
 * NO ejecuta el motor real de evaluación de Firestore Security Rules ni sustituye a Firebase Emulator Suite.
 *
 * Actualizado en Etapa 3.3.3 (SEC-01):
 * - En `users/{userId}`: lectura restringida exclusivamente al propio usuario o administrador activo
 *   (`allow read: if isSignedIn() && (request.auth.uid == userId || isActiveAdmin());`), impidiendo
 *   lecturas cruzadas y consultas globales `list` desde profesores y alumnos.
 * - En `tasks/{taskId}`: creación directa desde cliente prohibida (`allow create: if false;`),
 *   conservando lectura, actualización (con inmutabilidad de `teacherId`, `studentId`, `createdAt`)
 *   y eliminación por el profesor titular activo.
 * - Preservación intacta de `privateSettings`, `notificationStates`, `lessons` (SEC-02) y `whiteboard`.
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
  tasks: Record<string, any>;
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

  // Helpers de firestore.rules (reflejando semántica CEL map.get('status', 'active'))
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
    const status = user.status === undefined ? 'active' : user.status;
    return status === 'active';
  }

  private isActiveAdmin(auth: RequestAuth | null): boolean {
    if (!this.isActiveUser(auth)) return false;
    const user = this.currentUserData(auth);
    return (user.role === undefined ? '' : user.role) === 'admin';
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
      if (!this.hasAnyMatchingRuleInFile(collectionName)) {
        return false;
      }
      return true;
    }
    throw new Error(`Utilice los métodos específicos de la colección activa "${collectionName}".`);
  }

  // Reglas de users/{userId} (SEC-01)
  public canReadUser(auth: RequestAuth | null, targetUserId: string): boolean {
    if (!this.isSignedIn(auth)) return false;
    return auth!.uid === targetUserId || this.isActiveAdmin(auth);
  }

  // Consulta global `list` sobre la colección `users` (sin filtro `documentId == request.auth.uid`):
  // Firestore solo autoriza `list` si la regla se satisface para todo documento potencial del query.
  public canListAllUsers(auth: RequestAuth | null): boolean {
    if (!this.isSignedIn(auth)) return false;
    return this.isActiveAdmin(auth);
  }

  public canCreateUser(auth: RequestAuth | null, targetUserId: string, incomingData: any): boolean {
    if (!this.isSignedIn(auth)) return false;
    if (auth!.uid !== targetUserId) return false;
    if (incomingData.uid !== targetUserId) return false;
    if (!['student', 'teacher'].includes(incomingData.role)) return false;
    const status = incomingData.status === undefined ? 'active' : incomingData.status;
    if (status !== 'active') return false;
    return true;
  }

  public canUpdateUser(auth: RequestAuth | null, targetUserId: string, incomingData: any): boolean {
    if (!this.isSignedIn(auth)) return false;
    const existingData = this.state.users[targetUserId];
    if (!existingData) return false;

    const incomingStatus = incomingData.status === undefined ? 'active' : incomingData.status;
    const existingStatus = existingData.status === undefined ? 'active' : existingData.status;

    // Vía 1: Actualización propia por usuario activo
    const via1 =
      this.isActiveUser(auth) &&
      auth!.uid === targetUserId &&
      incomingData.uid === targetUserId &&
      (incomingData.role ?? '') === (existingData.role ?? '') &&
      incomingStatus === existingStatus;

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

  // Reglas de subcolecciones de users/{userId}
  public canReadPrivateSettings(auth: RequestAuth | null, ownerUserId: string): boolean {
    if (!this.isSignedIn(auth)) return false;
    if (auth!.uid !== ownerUserId) return false;
    if (!this.isActiveUser(auth)) return false;
    return (this.currentUserData(auth)?.role ?? '') === 'teacher';
  }

  public canReadNotificationStates(auth: RequestAuth | null, ownerUserId: string): boolean {
    if (!this.isSignedIn(auth)) return false;
    if (auth!.uid !== ownerUserId) return false;
    return this.isActiveUser(auth);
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

  // Reglas de tasks/{taskId} (SEC-01)
  public canReadTask(auth: RequestAuth | null, taskData: any): boolean {
    if (this.isActiveAdmin(auth)) return true;
    if (!this.isActiveUser(auth)) return false;
    return taskData.teacherId === auth!.uid || taskData.studentId === auth!.uid;
  }

  public canCreateTask(_auth: RequestAuth | null, _incomingData: any): boolean {
    return false; // allow create: if false; (SEC-01 - solo vía Cloud Function createTask)
  }

  public canUpdateTask(auth: RequestAuth | null, existingData: any, incomingData: any): boolean {
    if (!this.isActiveUser(auth)) return false;
    if ((this.currentUserData(auth)?.role ?? '') !== 'teacher') return false;
    if (existingData.teacherId !== auth!.uid) return false;
    if (incomingData.teacherId !== existingData.teacherId) return false;
    if (incomingData.studentId !== existingData.studentId) return false;
    if (incomingData.createdAt !== existingData.createdAt) return false;
    if (typeof incomingData.title !== 'string' || incomingData.title.length < 3 || incomingData.title.length > 150) {
      return false;
    }
    if (
      typeof incomingData.description !== 'string' ||
      incomingData.description.length < 5 ||
      incomingData.description.length > 10000
    ) {
      return false;
    }
    return true;
  }

  public canDeleteTask(auth: RequestAuth | null, existingData: any): boolean {
    if (!this.isActiveUser(auth)) return false;
    if ((this.currentUserData(auth)?.role ?? '') !== 'teacher') return false;
    return existingData.teacherId === auth!.uid;
  }

  // Verificación estática de firestore.rules para users, lessons y tasks
  public inspectUsersRuleBlock(): {
    found: boolean;
    hasClosedReadRule: boolean;
    hasPermissiveReadRule: boolean;
    hasPrivateSettingsBlock: boolean;
    hasNotificationStatesBlock: boolean;
    hasRecursiveWildcard: boolean;
  } {
    const startIdx = this.rulesSource.indexOf('match /users/{userId}');
    const lessonsIdx = this.rulesSource.indexOf('match /lessons/{lessonId}');
    if (startIdx === -1) {
      return {
        found: false,
        hasClosedReadRule: false,
        hasPermissiveReadRule: false,
        hasPrivateSettingsBlock: false,
        hasNotificationStatesBlock: false,
        hasRecursiveWildcard: false,
      };
    }

    const usersBlock =
      lessonsIdx !== -1 ? this.rulesSource.slice(startIdx, lessonsIdx) : this.rulesSource.slice(startIdx);
    const privateIdx = usersBlock.indexOf('match /privateSettings/{docId}');
    const userDocOnly = privateIdx !== -1 ? usersBlock.slice(0, privateIdx) : usersBlock;

    const hasClosedReadRule =
      /allow\s+read:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid\s*==\s*userId\s*\|\|\s*isActiveAdmin\(\)\);/.test(
        userDocOnly
      );
    const hasPermissiveReadRule = /allow\s+read:.*isActiveUser\(\)/.test(userDocOnly);
    const hasPrivateSettingsBlock =
      /match\s+\/privateSettings\/\{docId\}/.test(usersBlock) &&
      /allow\s+read:\s*if\s+isSignedIn\(\)/.test(usersBlock.slice(privateIdx));
    const hasNotificationStatesBlock =
      /match\s+\/notificationStates\/\{notificationId\}/.test(usersBlock);
    const hasRecursiveWildcard = /match\s+\/\{[^}]*=\*\*\}/.test(this.rulesSource);

    return {
      found: true,
      hasClosedReadRule,
      hasPermissiveReadRule,
      hasPrivateSettingsBlock,
      hasNotificationStatesBlock,
      hasRecursiveWildcard,
    };
  }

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

  public inspectTasksRuleBlock(): {
    found: boolean;
    hasReadRule: boolean;
    hasDenyCreateRule: boolean;
    hasPermissiveCreateRule: boolean;
    hasUpdateWithImmutability: boolean;
    hasDeleteRule: boolean;
  } {
    const startIdx = this.rulesSource.indexOf('match /tasks/{taskId}');
    if (startIdx === -1) {
      return {
        found: false,
        hasReadRule: false,
        hasDenyCreateRule: false,
        hasPermissiveCreateRule: false,
        hasUpdateWithImmutability: false,
        hasDeleteRule: false,
      };
    }

    const tasksBlock = this.rulesSource.slice(startIdx);
    const hasReadRule = /allow\s+read:\s*if\s+isActiveAdmin\(\)\s*\|\|/.test(tasksBlock);
    const hasDenyCreateRule = /allow\s+create:\s*if\s+false;/.test(tasksBlock);
    const hasPermissiveCreateRule = /allow\s+create:\s*if\s+(?!false\s*;)/.test(tasksBlock);
    const hasUpdateWithImmutability =
      /allow\s+update:\s*if\s+isActiveUser\(\)/.test(tasksBlock) &&
      /request\.resource\.data\.teacherId\s*==\s*resource\.data\.teacherId/.test(tasksBlock) &&
      /request\.resource\.data\.studentId\s*==\s*resource\.data\.studentId/.test(tasksBlock) &&
      /request\.resource\.data\.createdAt\s*==\s*resource\.data\.createdAt/.test(tasksBlock);
    const hasDeleteRule =
      /allow\s+delete:\s*if\s+isActiveUser\(\)/.test(tasksBlock) &&
      /resource\.data\.teacherId\s*==\s*request\.auth\.uid/.test(tasksBlock);

    return {
      found: true,
      hasReadRule,
      hasDenyCreateRule,
      hasPermissiveCreateRule,
      hasUpdateWithImmutability,
      hasDeleteRule,
    };
  }
}

// ======================= EJECUCIÓN DE LAS PRUEBAS =======================
const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const rulesSource = fs.readFileSync(rulesPath, 'utf8');

const mockState: FirestoreState = {
  users: {
    'admin-1': { uid: 'admin-1', name: 'Admin Principal', role: 'admin', status: 'active' },
    'disabled-admin': { uid: 'disabled-admin', name: 'Admin Desactivado', role: 'admin', status: 'disabled' },
    'teacher-1': { uid: 'teacher-1', name: 'Profesor Propietario', role: 'teacher', status: 'active' },
    'teacher-2': { uid: 'teacher-2', name: 'Profesor No Propietario', role: 'teacher', status: 'active' },
    'student-1': { uid: 'student-1', name: 'Alumno Activo', role: 'student', status: 'active' },
    'student-2': { uid: 'student-2', name: 'Otro Alumno', role: 'student', status: 'active' },
    'disabled-student': { uid: 'disabled-student', name: 'Alumno Desactivado', role: 'student', status: 'disabled' },
    'null-status-user': { uid: 'null-status-user', name: 'Status Null', role: 'teacher', status: null },
    'legacy-teacher': { uid: 'legacy-teacher', name: 'Profesor Sin Status', role: 'teacher' }, // Sin campo status -> activo
  },
  lessons: {
    'lesson-1': { id: 'lesson-1', teacherId: 'teacher-1', studentId: 'student-1', status: 'scheduled' },
    'lesson-legacy': { id: 'lesson-legacy', teacherId: 'legacy-teacher', studentId: 'student-1', status: 'scheduled' },
  },
  tasks: {
    'task-1': {
      id: 'task-1',
      teacherId: 'teacher-1',
      studentId: 'student-1',
      title: 'Escalas mayores',
      description: 'Practicar escalas en Do y Sol mayor con metrónomo.',
      createdAt: '2026-10-01T12:00:00Z',
    },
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

// 8. Compatibilidad hacia atrás: usuario sin status se considera activo, pero no puede leer perfiles ajenos en users (SEC-01)
const canLegacyTeacherReadOwnLesson = simulator.canReadLesson(
  { uid: 'legacy-teacher' },
  mockState.lessons['lesson-legacy']
);
const canLegacyTeacherReadOwnProfile = simulator.canReadUser({ uid: 'legacy-teacher' }, 'legacy-teacher');
const canLegacyTeacherReadStudentProfile = simulator.canReadUser({ uid: 'legacy-teacher' }, 'student-1');
const canNullStatusTeacherReadPrivate = simulator.canReadPrivateSettings({ uid: 'null-status-user' }, 'null-status-user');
assertTest(
  '8. Usuario existente sin status sigue activo pero sin lectura cruzada de users (SEC-01)',
  canLegacyTeacherReadOwnLesson === true &&
    canLegacyTeacherReadOwnProfile === true &&
    canLegacyTeacherReadStudentProfile === false &&
    canNullStatusTeacherReadPrivate === false,
  'status ausente -> activo para operaciones propias; status null -> denegado; lectura cruzada de users bloqueada'
);

// --- PRUEBAS VIGENTES (ETAPA 5): DENEGACIÓN TOTAL DE teacherAvailability EN CLIENT SDK ---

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

// --- PRUEBAS (ETAPA 3.1 / SEC-02): PROTECCIÓN DE lessons/{lessonId} Y PRESERVACIÓN DE whiteboard ---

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

// --- PRUEBAS NUEVAS (ETAPA 3.3.3 / SEC-01): CIERRE DE users Y tasks.create ---

const usersRuleInspection = simulator.inspectUsersRuleBlock();
assertTest(
  '25. [Inspección estática firestore.rules] users/{userId} restringe lectura a titular o isActiveAdmin()',
  usersRuleInspection.found &&
    usersRuleInspection.hasClosedReadRule &&
    !usersRuleInspection.hasPermissiveReadRule &&
    usersRuleInspection.hasPrivateSettingsBlock &&
    usersRuleInspection.hasNotificationStatesBlock &&
    !usersRuleInspection.hasRecursiveWildcard,
  'allow read usa request.auth.uid == userId || isActiveAdmin(); subcolecciones intactas y sin wildcards recursivos'
);

const ownReadsAllowed =
  simulator.canReadUser({ uid: 'teacher-1' }, 'teacher-1') &&
  simulator.canReadUser({ uid: 'student-1' }, 'student-1') &&
  simulator.canReadUser({ uid: 'disabled-student' }, 'disabled-student') &&
  simulator.canReadUser({ uid: 'admin-1' }, 'admin-1');
const adminReadsAllowed =
  simulator.canReadUser({ uid: 'admin-1' }, 'student-1') &&
  simulator.canReadUser({ uid: 'admin-1' }, 'teacher-1') &&
  simulator.canListAllUsers({ uid: 'admin-1' });
const disabledAdminDeniedOthers =
  !simulator.canReadUser({ uid: 'disabled-admin' }, 'student-1') &&
  !simulator.canListAllUsers({ uid: 'disabled-admin' });
assertTest(
  '26. [Mock] Lectura propia y administrativa autorizada permitidas; admin desactivado denegado',
  ownReadsAllowed && adminReadsAllowed && disabledAdminDeniedOthers,
  'Titular lee su perfil (incluso desactivado), admin activo lee/lista users; admin desactivado denegado'
);

const thirdPartyReadsDenied =
  !simulator.canReadUser({ uid: 'teacher-1' }, 'student-1') &&
  !simulator.canReadUser({ uid: 'teacher-1' }, 'teacher-2') &&
  !simulator.canReadUser({ uid: 'student-1' }, 'teacher-1') &&
  !simulator.canReadUser({ uid: 'student-1' }, 'student-2') &&
  !simulator.canReadUser(null, 'student-1') &&
  !simulator.canListAllUsers({ uid: 'teacher-1' }) &&
  !simulator.canListAllUsers({ uid: 'student-1' }) &&
  !simulator.canListAllUsers(null);
assertTest(
  '27. [Mock] Lectura de terceros y consulta global list de users denegadas para profesores, alumnos y anónimos',
  thirdPartyReadsDenied,
  'Ningún profesor, alumno ni usuario anónimo puede leer perfiles ajenos ni listar globalmente users'
);

const privateSubcollectionsPreserved =
  simulator.canReadPrivateSettings({ uid: 'teacher-1' }, 'teacher-1') &&
  !simulator.canReadPrivateSettings({ uid: 'teacher-2' }, 'teacher-1') &&
  !simulator.canReadPrivateSettings({ uid: 'admin-1' }, 'teacher-1') &&
  !simulator.canReadPrivateSettings({ uid: 'student-1' }, 'student-1') &&
  simulator.canReadNotificationStates({ uid: 'teacher-1' }, 'teacher-1') &&
  simulator.canReadNotificationStates({ uid: 'student-1' }, 'student-1') &&
  !simulator.canReadNotificationStates({ uid: 'student-2' }, 'student-1') &&
  !simulator.canReadNotificationStates({ uid: 'disabled-student' }, 'disabled-student');
assertTest(
  '28. [Mock] Subcolecciones privateSettings y notificationStates conservan acceso autorizado exclusivo del titular',
  privateSubcollectionsPreserved,
  'Reglas independientes de privateSettings y notificationStates intactas tras cerrar users/{userId}'
);

const tasksRuleInspection = simulator.inspectTasksRuleBlock();
assertTest(
  '29. [Inspección estática firestore.rules] tasks/{taskId} prohíbe create directo y conserva read/update/delete',
  tasksRuleInspection.found &&
    tasksRuleInspection.hasDenyCreateRule &&
    !tasksRuleInspection.hasPermissiveCreateRule &&
    tasksRuleInspection.hasReadRule &&
    tasksRuleInspection.hasUpdateWithImmutability &&
    tasksRuleInspection.hasDeleteRule,
  'allow create: if false; read, update (con inmutabilidad de studentId/teacherId/createdAt) y delete intactos'
);

const existingTask = mockState.tasks['task-1'];
const directTaskCreateDeniedForAll =
  !simulator.canCreateTask({ uid: 'teacher-1' }, existingTask) &&
  !simulator.canCreateTask({ uid: 'student-1' }, existingTask) &&
  !simulator.canCreateTask({ uid: 'admin-1' }, existingTask) &&
  !simulator.canCreateTask(null, existingTask);
const taskReadUpdateDeletePreserved =
  simulator.canReadTask({ uid: 'teacher-1' }, existingTask) &&
  simulator.canReadTask({ uid: 'student-1' }, existingTask) &&
  simulator.canReadTask({ uid: 'admin-1' }, existingTask) &&
  !simulator.canReadTask({ uid: 'teacher-2' }, existingTask) &&
  !simulator.canReadTask({ uid: 'student-2' }, existingTask) &&
  simulator.canUpdateTask({ uid: 'teacher-1' }, existingTask, {
    ...existingTask,
    title: 'Escalas mayores y menores',
  }) &&
  !simulator.canUpdateTask({ uid: 'teacher-1' }, existingTask, {
    ...existingTask,
    studentId: 'student-2', // Intento de reasignar alumno -> bloqueado
  }) &&
  !simulator.canUpdateTask({ uid: 'teacher-1' }, existingTask, {
    ...existingTask,
    teacherId: 'teacher-2', // Intento de cambiar profesor -> bloqueado
  }) &&
  !simulator.canUpdateTask({ uid: 'teacher-2' }, existingTask, existingTask) &&
  simulator.canDeleteTask({ uid: 'teacher-1' }, existingTask) &&
  !simulator.canDeleteTask({ uid: 'teacher-2' }, existingTask) &&
  !simulator.canDeleteTask({ uid: 'student-1' }, existingTask);
assertTest(
  '30. [Mock] tasks/{taskId}: creación directa denegada a todo cliente; read, update (inmutable) y delete intactos',
  directTaskCreateDeniedForAll && taskReadUpdateDeletePreserved,
  'create denegado para profesor/alumno/admin/anónimo; inmutabilidad de studentId y teacherId verificada en update'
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
