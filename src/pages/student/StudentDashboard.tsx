import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Calendar,
  CalendarClock,
  Music,
  User,
  ChevronDown,
  Loader2,
  AlertCircle,
  RefreshCw,
  Clock,
  Video,
  ArrowRight,
  Compass,
  Sparkles,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationsContext';
import { getStudentLessons } from '../../services/lessonService';
import {
  getStudentMonthlyBookings,
  getPendingBookingBankDetails,
} from '../../services/monthlyBookingConfirmationService';
import { getStudentTasks } from '../../services/taskService';
import { fetchPublicTeachersByIds } from '../../services/userDirectoryService';
import { formatLessonDateTime } from '../../utils/dateUtils';
import {
  evaluateLessonMeetAccess,
  getLessonTemporalState,
  organizeLessonsChronologically,
  resolveLessonDurationMinutes,
} from '../../utils/meetValidation';
import { useLessonTimeTick } from '../../hooks/useLessonTimeTick';
import {
  evaluateLessonRescheduleEligibility,
  formatPreviousLessonDateTime,
  isLessonRescheduled,
  RESCHEDULE_SUCCESS_MESSAGE,
} from '../../services/rescheduleLessonService';
import { StudentLayout } from '../../components/student/StudentLayout';
import { NotificationCenter } from '../../components/shared/NotificationCenter';
import { RescheduleLessonModal } from '../../components/shared/RescheduleLessonModal';
import type { Lesson } from '../../types/lesson';
import type {
  MonthlyBooking,
  PendingBookingBankDetailsResult,
} from '../../types/monthlyBooking';
import type { Task } from '../../types/task';

interface StudentDashboardProps {
  onNavigate: (path: string) => void;
}

export const StudentDashboard: React.FC<StudentDashboardProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const { syncSourceData } = useNotifications();

  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [loadingLessons, setLoadingLessons] = useState(true);
  const [lessonsError, setLessonsError] = useState<string | null>(null);
  const [showExpiredLessonsHistory, setShowExpiredLessonsHistory] = useState(false);

  // Estados del centro de notificaciones del alumno
  const [monthlyBookings, setMonthlyBookings] = useState<MonthlyBooking[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [teacherNameById, setTeacherNameById] = useState<Record<string, string>>({});
  const [bankDetailsByBookingId, setBankDetailsByBookingId] = useState<
    Record<string, PendingBookingBankDetailsResult>
  >({});
  const [loadingBankDetailsByBookingId, setLoadingBankDetailsByBookingId] = useState<
    Record<string, boolean>
  >({});
  const [loadingNotifications, setLoadingNotifications] = useState(true);
  const [selectedLessonForReschedule, setSelectedLessonForReschedule] = useState<Lesson | null>(
    null
  );
  const [rescheduleSuccessMessage, setRescheduleSuccessMessage] = useState<string | null>(null);
  const loadRequestIdRef = useRef(0);

  const bookingByIdMap = useMemo(() => {
    const map = new Map<string, MonthlyBooking>();
    for (const b of monthlyBookings) {
      if (b.id) map.set(b.id, b);
    }
    return map;
  }, [monthlyBookings]);

  // Actualización automática en transiciones de inicio/fin de clases sin recargar
  const nowMs = useLessonTimeTick(lessons);

  // Organización cronológica centralizada (idéntica a TeacherDashboard)
  const { upcomingLessons, pastLessons, cancelledLessons, expiredLessons } = useMemo(
    () => organizeLessonsChronologically(lessons, nowMs),
    [lessons, nowMs]
  );

  const hasAnyDisplayableLessons =
    upcomingLessons.length > 0 || pastLessons.length > 0 || cancelledLessons.length > 0;

  const loadStudentLessons = async () => {
    if (!user?.uid) return;

    const currentRequestId = ++loadRequestIdRef.current;
    setLoadingLessons(true);
    setLoadingNotifications(true);
    setLessonsError(null);

    let studentLessons: Lesson[] = [];
    let studentTasks: Task[] = [];

    const [lessonsResult, tasksResult] = await Promise.allSettled([
      getStudentLessons(user.uid),
      getStudentTasks(user.uid),
    ]);

    if (currentRequestId !== loadRequestIdRef.current) return;

    if (lessonsResult.status === 'fulfilled') {
      studentLessons = lessonsResult.value;
      setLessons(studentLessons);
    } else {
      console.error('Error al cargar clases del alumno:', lessonsResult.reason);
      setLessonsError('No pudimos cargar las clases. Intentá nuevamente.');
    }
    setLoadingLessons(false);

    let tasksLoadedSuccessfully = false;
    if (tasksResult.status === 'fulfilled') {
      studentTasks = tasksResult.value;
      setTasks(studentTasks);
      tasksLoadedSuccessfully = true;
    } else {
      setTasks([]);
    }

    // Consultar reservas mensuales del alumno (reutilizando clases ya cargadas como respaldo)
    let bookings: MonthlyBooking[] = [];
    let bookingsLoadedSuccessfully = false;
    try {
      bookings = await getStudentMonthlyBookings(user.uid, studentLessons);
      bookingsLoadedSuccessfully = true;
    } catch {
      bookings = [];
    }

    if (currentRequestId !== loadRequestIdRef.current) return;
    setMonthlyBookings(bookings);

    if (bookingsLoadedSuccessfully || tasksLoadedSuccessfully) {
      try {
        syncSourceData({
          ...(bookingsLoadedSuccessfully ? { bookings } : {}),
          ...(tasksLoadedSuccessfully ? { tasks: studentTasks } : {}),
        });
      } catch {
        // Sincronización defensiva: un aviso en el contexto no afecta la carga del dashboard
      }
    }

    // Resolver nombres de profesores desde clases ya cargadas + perfil puntual si faltara alguno
    const resolvedTeacherNames: Record<string, string> = {};
    for (const lesson of studentLessons) {
      if (lesson.teacherId && lesson.teacherName) {
        resolvedTeacherNames[lesson.teacherId] = lesson.teacherName;
      }
    }

    const nowCheckMs = Date.now();
    const activePendingBookings = bookings.filter((b) => {
      if (b.status !== 'pending_payment_confirmation' && b.status !== 'pending_payment') {
        return false;
      }
      const expMs = b.expiresAt?.toDate
        ? b.expiresAt.toDate().getTime()
        : b.expiresAt
        ? new Date(b.expiresAt).getTime()
        : 0;
      return Boolean(b.id) && expMs > nowCheckMs;
    });

    const missingTeacherIds = Array.from(
      new Set(
        bookings
          .map((b) => b.teacherId)
          .filter((tid) => Boolean(tid) && !resolvedTeacherNames[tid])
      )
    );

    if (missingTeacherIds.length > 0) {
      try {
        const publicTeachers = await fetchPublicTeachersByIds(missingTeacherIds);
        if (currentRequestId !== loadRequestIdRef.current) return;
        publicTeachers.forEach((teacher) => {
          if (teacher?.uid && teacher?.name) {
            resolvedTeacherNames[teacher.uid] = teacher.name;
          }
        });
      } catch (err) {
        console.warn('Aviso al resolver nombres públicos de profesores:', err);
      }
    }

    setTeacherNameById(resolvedTeacherNames);
    setLoadingNotifications(false);

    // Consultar datos bancarios autorizados solo para reservas pendientes vigentes
    if (activePendingBookings.length === 0) {
      setBankDetailsByBookingId({});
      setLoadingBankDetailsByBookingId({});
      return;
    }

    const loadingMap: Record<string, boolean> = {};
    activePendingBookings.forEach((b) => {
      if (b.id) loadingMap[b.id] = true;
    });
    setLoadingBankDetailsByBookingId(loadingMap);

    const bankResults = await Promise.all(
      activePendingBookings.map((b) => getPendingBookingBankDetails(b.id!))
    );

    if (currentRequestId !== loadRequestIdRef.current) return;

    const nextBankMap: Record<string, PendingBookingBankDetailsResult> = {};
    bankResults.forEach((res) => {
      if (res.bookingId) {
        nextBankMap[res.bookingId] = res;
      }
    });
    setBankDetailsByBookingId(nextBankMap);
    setLoadingBankDetailsByBookingId({});
  };

  useEffect(() => {
    loadStudentLessons();
  }, [user?.uid]);

  const renderLessonCard = (lesson: Lesson) => {
    const isPendingPayment = (lesson as any).paymentStatus === 'pending_confirmation';
    const isConfirmedPayment =
      (lesson as any).paymentStatus === 'confirmed' ||
      (!(lesson as any).paymentStatus && (lesson as any).bookingType === 'manual');
    const temporalState = getLessonTemporalState(lesson, nowMs);
    const meetAccess = evaluateLessonMeetAccess(lesson, nowMs);
    const durationMinutes = resolveLessonDurationMinutes(lesson);
    const isCancelled = temporalState.phase === 'cancelled';
    const rescheduleEligibility = evaluateLessonRescheduleEligibility(lesson, nowMs);
    const isRescheduled = isLessonRescheduled(lesson);
    const previousDateLabel = formatPreviousLessonDateTime(lesson);

    const temporalBadgeClass =
      temporalState.phase === 'in_progress'
        ? 'bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold'
        : temporalState.phase === 'past'
        ? 'bg-slate-100 text-slate-600 border border-slate-200 font-semibold'
        : temporalState.phase === 'cancelled'
        ? 'bg-rose-100 text-rose-800 border border-rose-200 font-bold'
        : 'bg-[#FFEAA7] text-[#7A5A00] font-semibold';

    return (
      <div
        key={lesson.id}
        id={`lesson-card-${lesson.id}`}
        className={`mk-lesson-card bg-white shadow-xs border hover:shadow-md transition-shadow flex flex-col sm:flex-row sm:items-center justify-between relative group ${
          temporalState.phase === 'in_progress'
            ? 'border-emerald-200'
            : isCancelled
            ? 'border-rose-200/80 bg-white/90'
            : 'border-slate-100'
        }`}
      >
        {/* Lado Izquierdo: Icono Musical + Información de la Clase */}
        <div className="flex items-center gap-3.5 min-w-0">
          {/* Icono musical */}
          <div
            className={`mk-lesson-icon-box flex items-center justify-center ${
              isCancelled
                ? 'bg-rose-50 text-rose-500'
                : temporalState.phase === 'past'
                ? 'bg-slate-100 text-slate-500'
                : 'bg-[#DDF1F8] text-[#00537A]'
            }`}
          >
            <Music className="mk-lesson-icon stroke-[2]" />
          </div>

          {/* Información */}
          <div className="min-w-0 flex-1">
            {/* Badges de estado visual temporal y pago */}
            <div className="flex flex-wrap items-center gap-1.5 mb-1.5 select-none">
              <div
                className={`inline-flex items-center gap-1.5 text-[12px] px-2.5 py-0.5 rounded-full ${temporalBadgeClass}`}
              >
                {temporalState.phase === 'in_progress' && (
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                )}
                <span>{temporalState.label}</span>
              </div>
              {!isCancelled && isPendingPayment && (
                <div className="inline-flex items-center bg-amber-100 text-amber-900 border border-amber-200 text-[12px] font-bold px-2.5 py-0.5 rounded-full">
                  <Clock className="w-3 h-3 mr-1 text-amber-700" />
                  <span>Transferencia por confirmar</span>
                </div>
              )}
              {!isCancelled && isConfirmedPayment && (
                <div className="inline-flex items-center bg-emerald-100 text-emerald-800 border border-emerald-200 text-[12px] font-bold px-2.5 py-0.5 rounded-full">
                  <CheckCircle2 className="w-3 h-3 mr-1 text-emerald-600" />
                  <span>Abono confirmado</span>
                </div>
              )}
              {!isCancelled && isRescheduled && (
                <div
                  className="inline-flex items-center gap-1 bg-sky-50 text-[#00537A] border border-sky-200 text-[12px] font-bold px-2.5 py-0.5 rounded-full"
                  title={
                    previousDateLabel
                      ? `Horario inmediatamente anterior: ${previousDateLabel}`
                      : 'Clase reprogramada'
                  }
                >
                  <CalendarClock className="w-3 h-3 text-[#00537A]" />
                  <span>Reprogramada</span>
                </div>
              )}
            </div>

            {/* Título de la clase */}
            <h3
              onClick={() => onNavigate(`/lesson/${lesson.id}`)}
              className="font-parkinsans mk-title-card font-bold text-slate-900 truncate hover:text-[#00537A] transition-colors cursor-pointer"
              style={{ fontFamily: "'Parkinsans', sans-serif" }}
              title="Entrar al aula de la clase"
            >
              {lesson.title}
            </h3>

            {/* Datos de la clase: Profesor, Fecha y Duración */}
            <div
              className="flex flex-wrap items-center gap-x-3.5 gap-y-1 mk-text-secondary text-slate-600 mt-1 font-siemreap"
              style={{ fontFamily: "'Siemreap', sans-serif" }}
            >
              <div className="flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Profesor/a:</span>
                <span className="font-semibold text-slate-800 truncate">
                  {lesson.teacherName || 'Profesor'}
                </span>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="font-semibold text-slate-800">
                  {formatLessonDateTime(lesson.date)}
                </span>
                {isRescheduled && previousDateLabel && (
                  <span
                    className="text-[12px] text-slate-400 line-through"
                    title="Horario inmediatamente anterior"
                  >
                    {previousDateLabel}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{durationMinutes} min</span>
              </div>
            </div>
          </div>
        </div>

        {/* Lado Derecho: Acceso a la clase (Google Meet y Aula virtual) */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 shrink-0 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-slate-100">
          {/* Botón Meet: Reglas idénticas para profesor y alumno */}
          {meetAccess.canJoin && meetAccess.meetUrl ? (
            <a
              id={`btn-meet-lesson-${lesson.id}`}
              href={meetAccess.meetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mk-btn bg-[#00537A] hover:bg-[#004262] active:scale-95 text-white font-semibold rounded-full shadow-2xs transition-all cursor-pointer whitespace-nowrap text-center flex items-center justify-center gap-1.5"
            >
              <Video className="w-4 h-4 shrink-0" />
              <span>Unirse a Meet</span>
            </a>
          ) : meetAccess.reason === 'before_start' ? (
            <div className="flex flex-col items-stretch sm:items-center gap-1">
              <button
                id={`btn-meet-lesson-${lesson.id}`}
                type="button"
                disabled
                aria-disabled="true"
                title={meetAccess.availabilityMessage || undefined}
                className="mk-btn bg-slate-200 text-slate-500 font-semibold rounded-full shadow-2xs cursor-not-allowed whitespace-nowrap text-center flex items-center justify-center gap-1.5"
              >
                <Video className="w-4 h-4 shrink-0" />
                <span>Unirse a Meet</span>
              </button>
              {meetAccess.availabilityMessage && (
                <span className="text-[11px] font-semibold text-slate-500 text-center">
                  {meetAccess.availabilityMessage}
                </span>
              )}
            </div>
          ) : meetAccess.reason === 'pending_payment' ? (
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Se habilitará Google Meet una vez que el profesor confirme la recepción del pago"
              className="mk-btn bg-slate-200 text-slate-500 font-semibold rounded-full shadow-2xs cursor-not-allowed whitespace-nowrap text-center"
            >
              Meet (Pendiente de pago)
            </button>
          ) : null}

          {/* Botón Reprogramar clase */}
          {rescheduleEligibility.showButton &&
            (rescheduleEligibility.canReschedule ? (
              <button
                id={`btn-reschedule-lesson-${lesson.id}`}
                type="button"
                onClick={() => setSelectedLessonForReschedule(lesson)}
                className="mk-btn bg-white hover:bg-[#E8F3F8] active:scale-95 text-[#00537A] border border-[#00537A]/25 font-semibold rounded-full shadow-2xs transition-all cursor-pointer whitespace-nowrap text-center flex items-center justify-center gap-1.5"
              >
                <CalendarClock className="w-4 h-4 shrink-0" />
                <span>Reprogramar clase</span>
              </button>
            ) : (
              <div className="flex flex-col items-stretch sm:items-center gap-1">
                <button
                  id={`btn-reschedule-lesson-${lesson.id}`}
                  type="button"
                  disabled
                  aria-disabled="true"
                  title={rescheduleEligibility.disabledReason || undefined}
                  className="mk-btn bg-slate-100 text-slate-400 border border-slate-200 font-semibold rounded-full shadow-2xs cursor-not-allowed whitespace-nowrap text-center flex items-center justify-center gap-1.5"
                >
                  <CalendarClock className="w-4 h-4 shrink-0" />
                  <span>Reprogramar clase</span>
                </button>
                {rescheduleEligibility.disabledReason && (
                  <span className="text-[11px] font-medium text-slate-500 text-center sm:max-w-[210px] leading-tight">
                    {rescheduleEligibility.disabledReason}
                  </span>
                )}
              </div>
            ))}

          {/* Botón Aula Virtual: Siempre disponible e independiente */}
          {!isCancelled && (
            <button
              id={`btn-view-lesson-${lesson.id}`}
              type="button"
              onClick={() => onNavigate(`/lesson/${lesson.id}`)}
              className={`mk-btn ${
                meetAccess.canJoin
                  ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                  : 'bg-[#00537A] hover:bg-[#004262] text-white'
              } active:scale-95 font-semibold rounded-full shadow-2xs transition-all cursor-pointer whitespace-nowrap text-center flex items-center justify-center gap-1.5`}
            >
              <span>Aula virtual</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <StudentLayout
      activeSection="dashboard"
      onNavigate={onNavigate}
      onRefreshData={loadStudentLessons}
    >
      {/* Alerta flotante de éxito al reprogramar una clase */}
      {rescheduleSuccessMessage && (
        <div
          id="student-reschedule-success-banner"
          className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl p-4 flex items-center justify-between gap-3 animate-in fade-in duration-200"
        >
          <div className="flex items-center gap-2.5 text-xs sm:text-sm font-bold">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{rescheduleSuccessMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setRescheduleSuccessMessage(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1 cursor-pointer"
            aria-label="Cerrar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* CENTRO DE NOTICIAS Y RECORDATORIOS IMPORTANTES */}
      <NotificationCenter
        id="student-news-banner"
        role="student"
        loading={loadingNotifications}
        bookings={monthlyBookings}
        teacherNameById={teacherNameById}
        bankDetailsByBookingId={bankDetailsByBookingId}
        loadingBankDetailsByBookingId={loadingBankDetailsByBookingId}
        tasks={tasks}
        onNavigate={onNavigate}
        enableReadActions
      />

      {/* BANNER DESTACADO: BUSCAR PROFESORES */}
          <div
            id="student-search-teachers-banner"
            className="mk-panel-card-compact bg-linear-to-r from-[#00537A] to-[#08638F] text-white shadow-xs border border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 relative overflow-hidden"
          >
            <div className="relative z-10 max-w-xl">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 text-[#FFEAA7] text-[12px] font-bold mb-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#FFB800]" />
                <span>Catálogo de Clases Particulares</span>
              </div>
              <h3
                className="font-parkinsans mk-title-section font-bold tracking-tight text-white"
                style={{ fontFamily: "'Parkinsans', sans-serif" }}
              >
                ¿Buscás un nuevo profesor de música?
              </h3>
              <p
                className="font-siemreap mk-text-secondary text-white/85 mt-0.5"
                style={{ fontFamily: "'Siemreap', sans-serif" }}
              >
                Conocé a los profesores de música disponibles en MusicKids.
              </p>
            </div>

            <button
              id="btn-search-teachers-main"
              type="button"
              onClick={() => onNavigate('/student/teachers')}
              className="mk-btn relative z-10 bg-[#FFB800] hover:bg-[#FAB816] active:scale-95 text-[#00537A] font-bold rounded-full shadow-md transition-all cursor-pointer whitespace-nowrap flex items-center justify-center gap-2 shrink-0"
            >
              <Compass className="w-4 h-4 text-[#00537A]" />
              <span>Buscar profesores</span>
            </button>
          </div>

          {/* Cabecera de la Sección Principal */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="main-section-title"
                  className="font-parkinsans mk-title-main font-bold text-[#00537A] tracking-tight"
                  style={{ fontFamily: "'Parkinsans', sans-serif" }}
                >
                  Próximas clases
                </h2>
                {upcomingLessons.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[12px] font-extrabold bg-[#E8F3F8] text-[#00537A]">
                    {upcomingLessons.length}
                  </span>
                )}
              </div>
              <p
                className="font-siemreap mk-text-primary text-slate-500 mt-0.5"
                style={{ fontFamily: "'Siemreap', sans-serif" }}
              >
                Aquí puedes ver y acceder a tus clases particulares programadas y en curso.
              </p>
            </div>

            {/* Botón de actualizar clases */}
            <button
              id="btn-refresh-student-lessons"
              type="button"
              onClick={loadStudentLessons}
              className="mk-btn bg-white hover:bg-slate-50 active:scale-95 text-slate-700 hover:text-[#00537A] font-semibold rounded-full border border-slate-200/90 shadow-2xs flex items-center justify-center gap-2 cursor-pointer transition-all self-start sm:self-auto shrink-0"
              title="Actualizar clases"
            >
              <RefreshCw className={`w-4 h-4 ${loadingLessons ? 'animate-spin text-[#00537A]' : 'text-slate-400'}`} />
              <span>Actualizar</span>
            </button>
          </div>

          {/* LISTADO DE TARJETAS DE CLASE (Organización cronológica real) */}
          {loadingLessons ? (
            <div className="mk-panel-card-compact bg-white py-10 border border-slate-100 flex flex-col items-center justify-center text-slate-400 gap-2.5 shadow-xs">
              <Loader2 className="w-7 h-7 animate-spin text-[#00537A]" />
              <span className="mk-text-primary font-medium">Cargando clases...</span>
            </div>
          ) : lessonsError ? (
            <div className="mk-panel-card-compact bg-rose-50 border border-rose-200 py-7 text-center flex flex-col items-center gap-3">
              <AlertCircle className="w-7 h-7 text-rose-500" />
              <p className="mk-text-primary font-medium text-rose-700">{lessonsError}</p>
              <button
                type="button"
                onClick={loadStudentLessons}
                className="mk-btn-compact bg-white rounded-xl font-bold text-rose-700 border border-rose-200 hover:bg-rose-100/50 transition cursor-pointer"
              >
                Reintentar
              </button>
            </div>
          ) : !hasAnyDisplayableLessons ? (
            <div className="mk-panel-card bg-white py-9 sm:py-11 border border-slate-100 text-center flex flex-col items-center justify-center shadow-xs">
              <div className="mk-lesson-icon-box bg-[#DDF1F8] text-[#00537A] flex items-center justify-center mb-3.5">
                <Music className="mk-lesson-icon" />
              </div>
              <h3
                className="font-parkinsans mk-title-section font-bold text-slate-800 mb-1"
                style={{ fontFamily: "'Parkinsans', sans-serif" }}
              >
                Todavía no tienes clases programadas
              </h3>
              <p
                className="font-siemreap mk-text-secondary text-slate-500 max-w-md"
                style={{ fontFamily: "'Siemreap', sans-serif" }}
              >
                Cuando tu profesor programe una nueva clase particular de música, aparecerá aquí para que puedas unirte.
              </p>
            </div>
          ) : (
            <div className="mk-section-stack">
              {/* 1. PRÓXIMAS CLASES (Futuras y en curso, orden ascendente) */}
              <section id="student-upcoming-lessons-section" className="space-y-3">
                {upcomingLessons.length === 0 ? (
                  <div className="mk-panel-card-compact bg-white border border-slate-100 text-center flex flex-col items-center justify-center shadow-xs">
                    <p className="font-parkinsans mk-title-card font-bold text-slate-700">
                      No tienes próximas clases programadas en este momento
                    </p>
                    <p className="font-siemreap mk-text-secondary text-slate-500 mt-1">
                      Podés revisar tus clases pasadas abajo o reservar un nuevo abono con un profesor.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {upcomingLessons.map((lesson) => renderLessonCard(lesson))}
                  </div>
                )}
              </section>

              {/* 2. CLASES PASADAS (Finalizadas, orden descendente: más reciente primero) */}
              {pastLessons.length > 0 && (
                <section
                  id="student-past-lessons-section"
                  className="space-y-3 pt-3.5 border-t border-slate-200/70"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3
                      className="font-parkinsans mk-title-section font-bold text-slate-800 tracking-tight"
                      style={{ fontFamily: "'Parkinsans', sans-serif" }}
                    >
                      Clases pasadas
                    </h3>
                    <span className="px-2 py-0.5 rounded-full text-[12px] font-extrabold bg-slate-200/80 text-slate-700">
                      {pastLessons.length}
                    </span>
                  </div>
                  <div className="space-y-3">
                    {pastLessons.map((lesson) => renderLessonCard(lesson))}
                  </div>
                </section>
              )}

              {/* 3. CLASES CANCELADAS (Conservando identificación explícita) */}
              {cancelledLessons.length > 0 && (
                <section
                  id="student-cancelled-lessons-section"
                  className="space-y-3 pt-3.5 border-t border-slate-200/70"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3
                      className="font-parkinsans mk-title-section font-bold text-slate-700 tracking-tight"
                      style={{ fontFamily: "'Parkinsans', sans-serif" }}
                    >
                      Clases canceladas
                    </h3>
                    <span className="px-2 py-0.5 rounded-full text-[12px] font-extrabold bg-rose-100 text-rose-800">
                      {cancelledLessons.length}
                    </span>
                  </div>
                  <div className="space-y-3">
                    {cancelledLessons.map((lesson) => renderLessonCard(lesson))}
                  </div>
                </section>
              )}
            </div>
          )}
      {/* MODAL COMPARTIDO DE REPROGRAMACIÓN DE CLASE */}
      <RescheduleLessonModal
        isOpen={Boolean(selectedLessonForReschedule)}
        lesson={selectedLessonForReschedule}
        linkedBooking={
          selectedLessonForReschedule?.monthlyBookingId
            ? bookingByIdMap.get(selectedLessonForReschedule.monthlyBookingId) || null
            : null
        }
        knownOtherLessons={lessons}
        onClose={() => setSelectedLessonForReschedule(null)}
        onRefreshData={loadStudentLessons}
        onRescheduled={async () => {
          setSelectedLessonForReschedule(null);
          setRescheduleSuccessMessage(RESCHEDULE_SUCCESS_MESSAGE);
          await loadStudentLessons();
        }}
      />
    </StudentLayout>
  );
};

