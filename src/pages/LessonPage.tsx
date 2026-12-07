import React, { useState, useEffect, useMemo } from 'react';
import {
  Music,
  ArrowLeft,
  Loader2,
  Video,
  ShieldAlert,
  Bell,
  User,
  ChevronDown,
  Home,
  Calendar,
  FileText,
  Folder,
  Undo2,
  Redo2,
  LogOut,
  Info,
  X,
  ExternalLink,
  PenTool,
  Maximize2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Whiteboard } from '../components/whiteboard/Whiteboard';
import { VirtualPiano } from '../components/piano/VirtualPiano';
import { Metronome } from '../components/metronome/Metronome';
import { Tuner } from '../components/tuner/Tuner';
import { getLessonById } from '../services/lessonService';
import {
  formatLessonDate,
  formatLessonTime,
} from '../utils/dateUtils';
import {
  evaluateLessonMeetAccess,
  getLessonTemporalState,
  resolveLessonDurationMinutes,
} from '../utils/meetValidation';
import { useLessonTimeTick } from '../hooks/useLessonTimeTick';
import type { Lesson } from '../types/lesson';

interface LessonPageProps {
  lessonId: string;
  onNavigate: (path: string) => void;
}

function getUserInitial(name: string | null | undefined, fallback: string): string {
  const trimmed = name?.trim();
  if (!trimmed) return fallback;
  const firstChar = Array.from(trimmed)[0];
  return firstChar ? firstChar.toLocaleUpperCase('es-AR') : fallback;
}

export const LessonPage: React.FC<LessonPageProps> = ({ lessonId, onNavigate }) => {
  const { user, role, userProfile, logout } = useAuth();

  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [activeMainTool, setActiveMainTool] = useState<'whiteboard' | 'piano'>('whiteboard');

  const lessonTickList = useMemo(() => (lesson ? [lesson] : []), [lesson]);
  const nowMs = useLessonTimeTick(lessonTickList);
  const meetAccess = useMemo(
    () => evaluateLessonMeetAccess(lesson, nowMs),
    [lesson, nowMs]
  );
  const temporalState = useMemo(
    () => (lesson ? getLessonTemporalState(lesson, nowMs) : null),
    [lesson, nowMs]
  );

  const userInitial = getUserInitial(
    userProfile?.name,
    role === 'teacher' ? 'P' : role === 'student' ? 'A' : 'U'
  );

  const meetUnavailableLabel =
    meetAccess.reason === 'pending_payment'
      ? 'Meet pendiente de pago'
      : meetAccess.reason === 'cancelled'
      ? 'Clase cancelada'
      : 'Meet sin asignar';

  const mobileMeetStatusMessage = meetAccess.canJoin
    ? null
    : meetAccess.reason === 'before_start'
    ? meetAccess.availabilityMessage
    : lesson
    ? meetUnavailableLabel
    : null;

  useEffect(() => {
    if (!profileDropdownOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProfileDropdownOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [profileDropdownOpen]);

  useEffect(() => {
    let isMounted = true;

    async function loadLesson() {
      if (!lessonId || !user?.uid) return;

      setLoading(true);
      setAccessDenied(false);
      setNotFound(false);

      try {
        const fetchedLesson = await getLessonById(lessonId);

        if (!isMounted) return;

        if (!fetchedLesson) {
          setNotFound(true);
          return;
        }

        // Validación de Seguridad: Solo el profesor o el alumno asignado pueden acceder
        const isAuthorized =
          fetchedLesson.teacherId === user.uid ||
          fetchedLesson.studentId === user.uid;

        if (!isAuthorized) {
          setAccessDenied(true);
          return;
        }

        setLesson(fetchedLesson);
      } catch (err: any) {
        console.error('Error al cargar la clase:', err);
        if (isMounted) {
          if (
            err?.message?.includes('permission-denied') ||
            err?.code === 'permission-denied'
          ) {
            setAccessDenied(true);
          } else {
            setNotFound(true);
          }
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    loadLesson();

    return () => {
      isMounted = false;
    };
  }, [lessonId, user?.uid]);

  const handleBack = () => {
    if (role === 'teacher') {
      onNavigate('/teacher/dashboard');
    } else if (role === 'student') {
      onNavigate('/student/dashboard');
    } else {
      onNavigate('/login');
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      onNavigate('/login');
    } catch (err) {
      console.error('Error al cerrar sesión:', err);
    }
  };

  return (
    <div className="min-h-screen bg-[#F0F4F8] flex flex-col font-sans relative overflow-x-hidden selection:bg-amber-200">
      {/* Elementos ambientales decorativos de fondo */}
      <div className="fixed -top-24 -right-24 w-96 h-96 bg-[#FFE29A]/30 rounded-full blur-3xl pointer-events-none" />
      <div className="fixed top-1/3 -left-20 w-80 h-80 bg-[#E8F3F8] rounded-full blur-3xl pointer-events-none" />
      <div className="fixed -bottom-24 -right-24 w-96 h-96 bg-[#FFE29A]/20 rounded-full blur-3xl pointer-events-none" />

      {/* Curvas decorativas amarillas en el fondo inferior */}
      <svg
        className="fixed bottom-0 left-0 w-80 h-80 opacity-60 pointer-events-none"
        viewBox="0 0 400 400"
        fill="none"
      >
        <path
          d="M -50 350 C 50 380, 100 300, 120 280 C 160 240, 80 180, 110 140 C 130 110, 180 130, 210 90"
          stroke="#FAB816"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>

      {/* HEADER SUPERIOR (responsive en móvil, diseño original intacto en escritorio >= 1024px) */}
      <header
        id="lesson-page-header"
        className="w-full px-3 sm:px-6 lg:px-8 pt-[calc(0.75rem+env(safe-area-inset-top))] lg:pt-5 pb-2 lg:pb-3 flex items-center justify-between gap-2 lg:gap-4 relative z-40"
      >
        {/* Lado izquierdo: Logotipo MusicKids (+ Flecha Volver y Título en escritorio) */}
        <div className="flex items-center gap-3 lg:gap-5 min-w-0">
          {/* Logotipo oficial MusicKids */}
          <div
            id="navbar-brand"
            className="flex items-center gap-0.5 sm:gap-1 cursor-pointer select-none shrink-0 min-h-[44px] lg:min-h-0"
            onClick={handleBack}
            title="Ir al panel"
          >
            <span
              className="font-abril text-[19px] sm:text-[26px] lg:text-[28px] text-[#00537A] tracking-normal leading-none"
              style={{ fontFamily: "'Abril Fatface', cursive, serif" }}
            >
              Music
            </span>
            <img
              src="/images/logo-clef.png"
              alt="Clave de Sol MusicKids"
              className="w-4 h-6 sm:w-5 sm:h-7 lg:w-6 lg:h-8 object-contain -mt-0.5 sm:-mt-1 transform -rotate-12 drop-shadow-xs inline-block"
            />
            <span
              className="font-parkinsans font-extrabold text-[19px] sm:text-[26px] lg:text-[28px] text-[#FAB816] -ml-0.5 tracking-tight leading-none"
              style={{ fontFamily: "'Parkinsans', sans-serif" }}
            >
              Kids
            </span>
          </div>

          <div className="h-6 w-px bg-slate-300 hidden lg:block shrink-0" />

          {/* Flecha Volver y Título de la Clase (escritorio >= 1024px) */}
          <div className="hidden lg:flex items-center gap-2.5 min-w-0">
            <button
              id="btn-back-from-lesson"
              type="button"
              onClick={handleBack}
              className="w-9 h-9 rounded-full bg-white hover:bg-slate-100 border border-slate-200/90 flex items-center justify-center text-slate-700 transition cursor-pointer shadow-2xs shrink-0"
              title="Volver al panel"
              aria-label="Volver al panel"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            <h1 className="text-base sm:text-lg lg:text-xl font-bold text-slate-900 truncate">
              {lesson ? lesson.title : 'Clase en vivo'}
            </h1>

            {lesson && (
              <button
                type="button"
                onClick={() => setShowInfoModal(true)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition cursor-pointer shrink-0"
                title="Ver información de la clase"
                aria-label="Ver información de la clase"
              >
                <Info className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Lado derecho: Botón Google Meet + Notificaciones + Perfil */}
        <div className="flex items-center gap-1.5 sm:gap-3 lg:gap-4 shrink-0">
          {/* Botón Unirse a Meet (habilitado automáticamente al horario exacto de inicio) */}
          {meetAccess.canJoin && meetAccess.meetUrl ? (
            <a
              id="btn-open-lesson-meet"
              href={meetAccess.meetUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Unirse a Meet"
              title="Unirse a Meet"
              className="flex items-center justify-center lg:gap-2 w-11 h-11 lg:w-auto lg:h-auto lg:px-4 lg:py-2 rounded-full bg-[#00537A] hover:bg-[#004262] border border-[#00537A] text-xs sm:text-sm font-semibold text-white shadow-2xs transition cursor-pointer shrink-0"
            >
              <Video className="w-[18px] h-[18px] lg:w-4 lg:h-4 text-white" />
              <span className="hidden lg:inline">Unirse a Meet</span>
            </a>
          ) : meetAccess.reason === 'before_start' ? (
            <div className="flex flex-col items-end gap-0.5">
              <button
                id="btn-open-lesson-meet"
                type="button"
                disabled
                aria-disabled="true"
                aria-label={
                  meetAccess.availabilityMessage
                    ? `Unirse a Meet (${meetAccess.availabilityMessage})`
                    : 'Unirse a Meet'
                }
                title={meetAccess.availabilityMessage || 'Unirse a Meet'}
                className="flex items-center justify-center lg:gap-2 w-11 h-11 lg:w-auto lg:h-auto lg:px-4 lg:py-2 rounded-full bg-slate-200 border border-slate-300/80 text-xs sm:text-sm font-semibold text-slate-500 cursor-not-allowed shrink-0"
              >
                <Video className="w-[18px] h-[18px] lg:w-4 lg:h-4 text-slate-400" />
                <span className="hidden lg:inline">Unirse a Meet</span>
              </button>
              {meetAccess.availabilityMessage && (
                <span className="hidden lg:inline text-[11px] font-semibold text-slate-500">
                  {meetAccess.availabilityMessage}
                </span>
              )}
            </div>
          ) : (
            <>
              <button
                type="button"
                disabled
                aria-disabled="true"
                aria-label={meetUnavailableLabel}
                title={meetUnavailableLabel}
                className="lg:hidden flex items-center justify-center w-11 h-11 rounded-full bg-slate-100 border border-slate-200/90 text-slate-400 cursor-not-allowed shrink-0"
              >
                <Video className="w-[18px] h-[18px]" />
              </button>
              <div className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 text-slate-500 text-xs font-semibold">
                <Video className="w-3.5 h-3.5" />
                <span>{meetUnavailableLabel}</span>
              </div>
            </>
          )}

          {/* Notificaciones */}
          <button
            type="button"
            className="min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 p-2 lg:p-2.5 rounded-full text-slate-700 hover:text-[#00537A] hover:bg-white/80 transition-colors cursor-pointer relative flex items-center justify-center shrink-0"
            title="Notificaciones"
            aria-label="Notificaciones"
          >
            <Bell className="w-5 h-5 stroke-[2]" />
          </button>

          {/* Cápsula de Usuario con Dropdown */}
          <div className="relative">
            <button
              type="button"
              id="user-profile-capsule"
              onClick={() => setProfileDropdownOpen(!profileDropdownOpen)}
              aria-expanded={profileDropdownOpen}
              aria-haspopup="menu"
              aria-label={`Menú de usuario${userProfile?.name ? `: ${userProfile.name}` : ''}`}
              className="flex items-center gap-1 lg:gap-2 bg-white border border-slate-200/90 rounded-full min-h-[44px] min-w-[44px] lg:min-h-0 lg:min-w-0 pl-1.5 pr-2 py-1 lg:px-3.5 lg:py-1.5 shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer select-none"
            >
              {/* Avatar circular con inicial en móvil (< 1024px) */}
              <div
                aria-hidden="true"
                className="lg:hidden w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#00537A] text-white flex items-center justify-center font-bold text-sm leading-none shrink-0"
              >
                {userInitial}
              </div>

              {/* Icono y nombre completo en escritorio (>= 1024px) */}
              <div className="hidden lg:flex w-6 h-6 rounded-full bg-[#E8F3F8] text-[#00537A] items-center justify-center shrink-0">
                <User className="w-3.5 h-3.5" />
              </div>
              <span className="hidden lg:inline text-xs sm:text-sm font-semibold text-slate-800 max-w-[100px] truncate">
                {userProfile?.name || 'Usuario'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                  profileDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {profileDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setProfileDropdownOpen(false)}
                  aria-hidden="true"
                />
                <div
                  id="user-profile-dropdown"
                  role="menu"
                  className="absolute right-0 mt-2 w-56 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-lg border border-slate-100 py-2 z-50 animate-in fade-in slide-in-from-top-2 duration-150"
                >
                  <div className="px-4 py-2 border-b border-slate-100">
                    <p className="text-xs text-slate-500 font-medium">Conectado como</p>
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {userProfile?.name || 'Usuario'}
                    </p>
                    <p className="text-xs text-slate-400 truncate">{user?.email}</p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      handleBack();
                    }}
                    className="w-full px-4 py-2.5 lg:py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <Home className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    Ir al panel principal
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      handleLogout();
                    }}
                    className="w-full px-4 py-2.5 lg:py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                    Cerrar sesión
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* SUB-ENCABEZADO MÓVIL (< 1024px): Volver + Título + Info y estado independiente de Google Meet */}
      <div className="lg:hidden w-full px-3 sm:px-6 pb-2 space-y-1.5 relative z-20">
        {mobileMeetStatusMessage && (
          <div
            id="mobile-meet-availability-message"
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/85 border border-slate-200/80 text-xs font-semibold text-slate-600 shadow-2xs"
          >
            <Video className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="leading-snug">{mobileMeetStatusMessage}</span>
          </div>
        )}

        <div className="flex items-center gap-2 min-w-0">
          <button
            id="btn-back-from-lesson-mobile"
            type="button"
            onClick={handleBack}
            className="w-10 h-10 rounded-full bg-white hover:bg-slate-100 border border-slate-200/90 flex items-center justify-center text-slate-700 transition cursor-pointer shadow-2xs shrink-0"
            title="Volver al panel"
            aria-label="Volver al panel"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <p className="text-sm sm:text-base font-bold text-slate-900 truncate flex-1 min-w-0">
            {lesson ? lesson.title : 'Clase en vivo'}
          </p>

          {lesson && (
            <button
              type="button"
              onClick={() => setShowInfoModal(true)}
              className="w-10 h-10 rounded-full text-slate-500 hover:text-slate-700 hover:bg-white/80 flex items-center justify-center transition cursor-pointer shrink-0"
              title="Ver información de la clase"
              aria-label="Ver información de la clase"
            >
              <Info className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* ÁREA PRINCIPAL: BARRA LATERAL FLOTANTE + CONTENIDO DE LA CLASE */}
      <div className="flex-1 w-full px-2.5 sm:px-6 lg:px-8 py-1.5 sm:py-3 lg:py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] lg:pb-4 flex gap-4 sm:gap-6 relative z-10">
        {/* BARRA LATERAL FLOTANTE (solo escritorio >= 1024px) */}
        <aside
          id="lesson-floating-sidebar"
          className="hidden lg:flex flex-col justify-between items-center w-14 lg:w-16 bg-white rounded-[28px] py-6 px-2 shadow-2xs border border-slate-200/80 shrink-0 select-none h-[calc(100vh-100px)] sticky top-20"
        >
          {/* Grupo superior de navegación */}
          <div className="flex flex-col items-center gap-4 w-full">
            {/* Inicio / Panel */}
            <button
              type="button"
              onClick={handleBack}
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition cursor-pointer"
              title="Panel principal"
              aria-label="Panel principal"
            >
              <Home className="w-5 h-5 stroke-[2]" />
            </button>

            {/* Clases (Activo: cápsula azul suave) */}
            <button
              type="button"
              className="w-10 h-10 rounded-2xl bg-[#E8F3F8] text-[#00537A] flex items-center justify-center transition cursor-pointer shadow-2xs"
              title="Clase actual"
              aria-label="Clase actual"
            >
              <Calendar className="w-5 h-5 stroke-[2.5]" />
            </button>

            {/* Tareas */}
            <button
              type="button"
              onClick={() => onNavigate(role === 'teacher' ? '/teacher/dashboard' : '/student/dashboard')}
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition cursor-pointer"
              title="Tareas"
              aria-label="Tareas"
            >
              <FileText className="w-5 h-5 stroke-[2]" />
            </button>

            {/* Materiales */}
            <button
              type="button"
              onClick={() => onNavigate(role === 'teacher' ? '/teacher/dashboard' : '/student/dashboard')}
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition cursor-pointer"
              title="Materiales"
              aria-label="Materiales"
            >
              <Folder className="w-5 h-5 stroke-[2]" />
            </button>
          </div>

          {/* Grupo inferior: Deshacer / Rehacer / Salir */}
          <div className="flex flex-col items-center gap-3 w-full">
            <button
              type="button"
              className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-slate-50 hover:text-slate-700 transition cursor-pointer"
              title="Deshacer"
              aria-label="Deshacer"
            >
              <Undo2 className="w-4 h-4 stroke-[2]" />
            </button>

            <button
              type="button"
              className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-slate-50 hover:text-slate-700 transition cursor-pointer"
              title="Rehacer"
              aria-label="Rehacer"
            >
              <Redo2 className="w-4 h-4 stroke-[2]" />
            </button>

            <div className="w-6 h-px bg-slate-200 my-1" />

            <button
              type="button"
              onClick={handleLogout}
              className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
            >
              <LogOut className="w-4 h-4 stroke-[2]" />
            </button>
          </div>
        </aside>

        {/* CONTENIDO CENTRAL */}
        <main className="flex-1 min-w-0 flex flex-col gap-3.5 lg:gap-5">
          {loading ? (
            <div className="bg-white rounded-[28px] p-16 border border-slate-200/80 flex flex-col items-center justify-center text-slate-400 gap-3 min-h-[400px]">
              <Loader2 className="w-8 h-8 animate-spin text-[#00537A]" />
              <span className="text-sm font-medium">Cargando la clase...</span>
            </div>
          ) : accessDenied ? (
            <div
              id="lesson-access-denied"
              className="bg-white rounded-[28px] p-10 border border-rose-200 shadow-2xs text-center flex flex-col items-center justify-center"
            >
              <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mb-4">
                <ShieldAlert className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">
                Acceso Denegado
              </h2>
              <p className="text-sm text-slate-500 max-w-md mb-6">
                No tienes permisos para acceder a esta clase. Solo el profesor y el alumno asignados pueden ver sus detalles.
              </p>
              <button
                type="button"
                onClick={handleBack}
                className="px-6 py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm transition cursor-pointer"
              >
                Volver al panel
              </button>
            </div>
          ) : notFound || !lesson ? (
            <div className="bg-white rounded-[28px] p-10 border border-slate-200 text-center flex flex-col items-center justify-center">
              <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-4">
                <Music className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">
                Clase no encontrada
              </h2>
              <p className="text-sm text-slate-500 max-w-md mb-6">
                La clase solicitada no existe o ha sido eliminada.
              </p>
              <button
                type="button"
                onClick={handleBack}
                className="px-6 py-2.5 rounded-2xl bg-[#00537A] hover:bg-[#004261] text-white font-bold text-sm transition cursor-pointer"
              >
                Volver al panel
              </button>
            </div>
          ) : (
            <>
              {/* ÁREA PRINCIPAL: PIZARRA (O PIANO EXPANDIDO) */}
              <div className={activeMainTool === 'whiteboard' ? 'block' : 'hidden'}>
                <Whiteboard isVisible={activeMainTool === 'whiteboard'} lessonId={lessonId} />
              </div>

              {activeMainTool === 'piano' && (
                <VirtualPiano
                  isExpanded={true}
                  onToggleExpand={() => setActiveMainTool('whiteboard')}
                />
              )}

              {/* FILA INFERIOR: 3 COMPONENTES AUXILIARES (Metrónomo, Piano o Pizarra, Tuner) */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 lg:gap-5 min-w-0">
                {/* 1. Metrónomo */}
                <Metronome />

                {/* 2. Posición Central: Piano compacto o Pizarra compacta */}
                {activeMainTool === 'whiteboard' ? (
                  <VirtualPiano
                    isExpanded={false}
                    onToggleExpand={() => setActiveMainTool('piano')}
                  />
                ) : (
                  <div
                    id="lesson-whiteboard-compact-section"
                    onClick={() => setActiveMainTool('whiteboard')}
                    className="bg-white rounded-[28px] border border-slate-200/90 shadow-2xs overflow-hidden select-none flex flex-col justify-between cursor-pointer hover:border-[#00537A]/40 hover:shadow-md transition-all group"
                    title="Haz clic para volver a la Pizarra"
                  >
                    {/* Encabezado */}
                    <div className="p-4 sm:p-5 pb-3 flex items-center justify-between border-b border-slate-100 group-hover:bg-slate-50/50 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-[#E8F3F8] text-[#00537A] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                          <PenTool className="w-5 h-5" />
                        </div>
                        <h2 className="text-base sm:text-lg font-bold text-slate-900">
                          Pizarra
                        </h2>
                      </div>
                      <button
                        type="button"
                        aria-label="Expandir pizarra al área principal"
                        className="p-1.5 rounded-full hover:bg-slate-100 text-slate-600 group-hover:text-[#00537A] transition cursor-pointer"
                      >
                        <Maximize2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Representación visual compacta de la pizarra */}
                    <div className="p-4 sm:p-5 flex-1 flex flex-col items-center justify-center min-h-[170px]">
                      <div className="w-full max-w-[320px] h-28 rounded-xl bg-slate-50 border border-slate-200/80 p-3 flex flex-col justify-between shadow-inner relative overflow-hidden group-hover:bg-white transition-colors">
                        {/* Líneas simuladas de pentagrama */}
                        <div className="space-y-1.5 w-full opacity-60">
                          <div className="h-[1.5px] bg-slate-400 w-full" />
                          <div className="h-[1.5px] bg-slate-400 w-full" />
                          <div className="h-[1.5px] bg-slate-400 w-full" />
                          <div className="h-[1.5px] bg-slate-400 w-full" />
                          <div className="h-[1.5px] bg-slate-400 w-full" />
                        </div>

                        {/* Pie de tarjeta con acción para volver a la Pizarra */}
                        <div className="flex items-center justify-between w-full z-10">
                          <span className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                            <PenTool className="w-3.5 h-3.5 text-[#00537A]" />
                            <span>Contenido activo</span>
                          </span>
                          <span className="text-[11px] font-bold text-[#00537A] bg-[#E8F3F8] px-2.5 py-1 rounded-full group-hover:bg-[#00537A] group-hover:text-white transition-colors">
                            Abrir Pizarra
                          </span>
                        </div>
                      </div>
                      <span className="text-xs text-slate-400 font-medium mt-2">
                        Toca para volver a la Pizarra principal
                      </span>
                    </div>
                  </div>
                )}

                {/* 3. Tuner */}
                <Tuner />
              </div>
            </>
          )}
        </main>
      </div>

      {/* MODAL DE DETALLES DE LA CLASE (ACCESIBLE VÍA ICONO INFO) */}
      {showInfoModal && lesson && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-slate-100 animate-scaleUp">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#E8F3F8] text-[#00537A] flex items-center justify-center">
                  <Music className="w-4 h-4" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  Detalles de la clase
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowInfoModal(false)}
                className="p-1 rounded-full hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 py-4 text-xs sm:text-sm">
              <div>
                <span className="text-slate-400 font-medium block">Título</span>
                <p className="font-bold text-slate-800 text-base">{lesson.title}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-slate-400 font-medium block">Profesor</span>
                  <p className="font-semibold text-slate-800">{lesson.teacherName || 'Profesor'}</p>
                </div>
                <div>
                  <span className="text-slate-400 font-medium block">Alumno</span>
                  <p className="font-semibold text-slate-800">{lesson.studentName || 'Alumno'}</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-slate-400 font-medium block">Fecha</span>
                  <p className="font-semibold text-slate-800">{formatLessonDate(lesson.date)}</p>
                </div>
                <div>
                  <span className="text-slate-400 font-medium block">Hora</span>
                  <p className="font-semibold text-slate-800">{formatLessonTime(lesson.date)} hs</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-slate-400 font-medium block">Duración</span>
                  <p className="font-semibold text-slate-800">
                    {resolveLessonDurationMinutes(lesson)} minutos
                  </p>
                </div>
                <div>
                  <span className="text-slate-400 font-medium block">Estado</span>
                  <span
                    className={`font-bold px-2.5 py-0.5 rounded-full inline-block mt-0.5 ${
                      temporalState?.phase === 'in_progress'
                        ? 'text-emerald-800 bg-emerald-100'
                        : temporalState?.phase === 'past'
                        ? 'text-slate-600 bg-slate-100'
                        : temporalState?.phase === 'cancelled'
                        ? 'text-rose-800 bg-rose-100'
                        : 'text-[#7A5A00] bg-[#FFEAA7]'
                    }`}
                  >
                    {temporalState?.label || 'Próxima clase'}
                  </span>
                </div>
              </div>
              {meetAccess.canJoin && meetAccess.meetUrl ? (
                <div className="pt-2">
                  <a
                    href={meetAccess.meetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 w-full py-2.5 bg-[#00537A] hover:bg-[#004262] text-white font-bold rounded-2xl transition cursor-pointer"
                  >
                    <Video className="w-4 h-4" />
                    <span>Unirse a Meet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              ) : meetAccess.reason === 'before_start' ? (
                <div className="pt-2 space-y-1.5">
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="flex items-center justify-center gap-2 w-full py-2.5 bg-slate-200 text-slate-500 font-bold rounded-2xl cursor-not-allowed"
                  >
                    <Video className="w-4 h-4" />
                    <span>Unirse a Meet</span>
                  </button>
                  {meetAccess.availabilityMessage && (
                    <p className="text-xs font-semibold text-slate-500 text-center">
                      {meetAccess.availabilityMessage}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

