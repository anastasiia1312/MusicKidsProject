import React, { useState, useEffect } from 'react';
import {
  Home,
  Calendar,
  FileText,
  Folder,
  BarChart2,
  Headphones,
  BookOpen,
  LogOut,
  User,
  Menu,
  ChevronDown,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { subscribeToUserSupportCount } from '../../services/supportService';
import { NotificationBellMenu } from '../shared/NotificationBellMenu';

export interface TeacherLayoutProps {
  children: React.ReactNode;
  activeSection: 'dashboard' | 'classes' | 'tasks' | 'materials' | 'stats' | 'support';
  onNavigate: (path: string) => void;
  onRefreshData?: () => void;
}

function getUserInitial(name: string | null | undefined, fallback: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return fallback;
  const firstChar = Array.from(trimmed)[0];
  return firstChar ? firstChar.toLocaleUpperCase('es-AR') : fallback;
}

export const TeacherLayout: React.FC<TeacherLayoutProps> = ({
  children,
  activeSection,
  onNavigate,
}) => {
  const { userProfile, user, logout } = useAuth();
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [unreadSupportCount, setUnreadSupportCount] = useState<number>(0);

  const userInitial = getUserInitial(userProfile?.name, 'P');

  useEffect(() => {
    if (!user?.uid) return;
    const unsubscribe = subscribeToUserSupportCount(user.uid, (count) => {
      setUnreadSupportCount(count);
    });
    return () => unsubscribe();
  }, [user?.uid]);

  useEffect(() => {
    if (!profileDropdownOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProfileDropdownOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [profileDropdownOpen]);

  const handleLogout = async () => {
    try {
      await logout();
      onNavigate('/login');
    } catch (error) {
      console.error('Error al cerrar sesión:', error);
    }
  };

  const mobileNavItems = [
    {
      id: 'mobile-nav-panel',
      label: 'Panel',
      path: '/teacher/dashboard',
      isActive: activeSection === 'dashboard',
      icon: Home,
      badgeCount: 0,
    },
    {
      id: 'mobile-nav-clases',
      label: 'Clases',
      path: '/teacher/availability',
      isActive: activeSection === 'classes',
      icon: Calendar,
      badgeCount: 0,
    },
    {
      id: 'mobile-nav-tareas-materiales',
      label: 'Tareas y Materiales',
      path: '/teacher/tasks',
      isActive: activeSection === 'tasks' || activeSection === 'materials',
      icon: BookOpen,
      badgeCount: 0,
    },
    {
      id: 'mobile-nav-estadisticas',
      label: 'Estadísticas',
      path: '/teacher/stats',
      isActive: activeSection === 'stats',
      icon: BarChart2,
      badgeCount: 0,
    },
    {
      id: 'mobile-nav-soporte',
      label: 'Soporte técnico',
      path: '/teacher/support',
      isActive: activeSection === 'support',
      icon: Headphones,
      badgeCount: unreadSupportCount,
    },
  ];

  return (
    <div
      id="teacher-dashboard-container"
      className="mk-panel-scope min-h-screen bg-[#F0F4F8] flex flex-col justify-between relative overflow-x-hidden selection:bg-[#FFB800]/30 selection:text-[#00537A]"
    >
      {/* Elementos ambientales decorativos de fondo (identidad MusicKids) */}
      <div className="absolute inset-0 pointer-events-none select-none overflow-hidden z-0">
        {/* Mancha azulada suave arriba a la derecha */}
        <div className="absolute -top-24 -right-24 w-96 h-96 bg-[#D7E6F1]/50 rounded-full blur-3xl pointer-events-none" />

        {/* Mancha amarilla suave abajo a la izquierda */}
        <div className="absolute -bottom-24 -left-24 w-80 h-80 sm:w-96 sm:h-96 bg-[#FFE29A]/30 rounded-full blur-3xl pointer-events-none" />

        {/* Curvas decorativas amarillas en el fondo inferior izquierdo */}
        <svg
          className="absolute bottom-0 left-0 w-80 h-80 sm:w-96 sm:h-96 opacity-75 pointer-events-none"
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

        <svg
          className="absolute top-1/4 right-0 w-64 h-80 opacity-60 pointer-events-none"
          viewBox="0 0 300 400"
          fill="none"
        >
          <path
            d="M 280 50 C 220 80, 180 150, 190 220 C 200 290, 270 320, 240 380"
            stroke="#FAB816"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* HEADER SUPERIOR */}
      <header
        id="teacher-dashboard-header"
        className="mk-panel-container mk-panel-header px-3.5 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-3 relative z-40"
      >
        {/* Bloque Izquierdo: Logotipo MusicKids (+ Menú y Saludo en escritorio) */}
        <div className="flex items-center gap-2.5 sm:gap-4 min-w-0">
          {/* Logotipo oficial MusicKids */}
          <div
            id="navbar-brand"
            className="flex items-center gap-1 cursor-pointer group select-none shrink-0"
            onClick={() => onNavigate('/')}
            title="Ir al inicio"
          >
            <span
              className="font-abril text-[26px] sm:text-[30px] text-[#00537A] tracking-normal leading-none"
              style={{ fontFamily: "'Abril Fatface', cursive, serif" }}
            >
              Music
            </span>
            <img
              src="/images/logo-clef.png"
              alt="Clave de Sol MusicKids"
              className="h-8 sm:h-10 w-auto object-contain -mx-0.5 -mt-1 select-none pointer-events-none transition-transform duration-200 group-hover:scale-105"
              referrerPolicy="no-referrer"
            />
            <span
              className="font-abril text-[26px] sm:text-[30px] text-[#00537A] tracking-normal leading-none"
              style={{ fontFamily: "'Abril Fatface', cursive, serif" }}
            >
              Kids
            </span>
          </div>

          {/* Botón Menú Hamburguesa (solo escritorio >= lg) */}
          <button
            type="button"
            id="toggle-sidebar-btn"
            onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            className="mk-icon-btn hidden lg:inline-flex items-center justify-center rounded-xl text-slate-700 hover:bg-white/80 hover:text-[#00537A] transition-colors cursor-pointer shrink-0"
            aria-label={isSidebarCollapsed ? "Expandir menú lateral" : "Colapsar menú lateral"}
            title={isSidebarCollapsed ? "Expandir menú lateral" : "Colapsar menú lateral"}
          >
            <Menu className="w-5 h-5 stroke-[2]" />
          </button>

          {/* Saludo '¡Hola, Profe!' */}
          <h1
            id="teacher-greeting-heading"
            className="font-parkinsans text-base sm:text-lg font-bold text-slate-900 tracking-tight select-none hidden xs:block truncate"
            style={{ fontFamily: "'Parkinsans', sans-serif" }}
          >
            ¡Hola, Profe!
          </h1>
        </div>

        {/* Bloque Derecho: Notificaciones + Perfil del Profesor */}
        <div className="flex items-center gap-1.5 sm:gap-3 relative shrink-0">
          {/* Icono Notificaciones */}
          <NotificationBellMenu
            role="teacher"
            buttonId="teacher-notifications-btn"
            isOnDashboard={activeSection === 'dashboard'}
            onNavigate={onNavigate}
          />

          {/* Área de Perfil del Profesor */}
          <div className="relative">
            <button
              type="button"
              id="teacher-profile-capsule"
              onClick={() => setProfileDropdownOpen(!profileDropdownOpen)}
              aria-haspopup="menu"
              aria-expanded={profileDropdownOpen}
              aria-label={`Menú de usuario (${userProfile?.name || 'Profesor'})`}
              className="min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-0 flex items-center justify-center gap-1.5 lg:gap-2 bg-white border border-slate-200/90 rounded-full pl-1.5 pr-2 lg:px-3.5 py-1 shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00537A]/40"
            >
              {/* Avatar circular con inicial en móvil (< lg) */}
              <span
                aria-hidden="true"
                className="lg:hidden w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#00537A] text-white text-sm font-bold flex items-center justify-center shrink-0 tracking-tight"
              >
                {userInitial}
              </span>

              {/* Cápsula original en escritorio (>= lg) */}
              <div className="hidden lg:flex w-5 h-5 rounded-full bg-slate-100 text-slate-700 items-center justify-center shrink-0 overflow-hidden">
                <User className="w-3.5 h-3.5" />
              </div>
              <span className="hidden lg:inline text-sm font-semibold text-slate-800 max-w-[170px] truncate">
                {userProfile?.name || 'Tu Nombre'}
              </span>
              <ChevronDown
                className={`w-4 h-4 lg:w-3.5 lg:h-3.5 text-slate-500 lg:text-slate-400 shrink-0 transition-transform duration-150 ${
                  profileDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {/* Dropdown flotante de perfil */}
            {profileDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setProfileDropdownOpen(false)}
                />
                <div
                  id="teacher-profile-dropdown"
                  role="menu"
                  aria-label="Opciones de cuenta"
                  className="absolute right-0 mt-2 w-56 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-lg border border-slate-100 py-1.5 z-50 animate-in fade-in slide-in-from-top-2 duration-150"
                >
                  <div className="px-3.5 py-2 border-b border-slate-100">
                    <p className="text-[12px] text-slate-500 font-medium">Conectado como</p>
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {userProfile?.name || 'Profesor'}
                    </p>
                    <p className="text-[12px] text-slate-500 truncate">{user?.email}</p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    id="dropdown-teacher-profile-link"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      onNavigate('/teacher/profile');
                    }}
                    className="w-full min-h-[44px] sm:min-h-[34px] px-3.5 py-2 text-left text-[13px] font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    Mi perfil
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      handleLogout();
                    }}
                    className="w-full min-h-[44px] sm:min-h-[34px] px-3.5 py-2 text-left text-[13px] font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 text-rose-500" />
                    Cerrar sesión
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* CONTENIDO PRINCIPAL (SIDEBAR EN ESCRITORIO + CONTENIDO DE PÁGINA) */}
      <div className="flex-1 mk-panel-container mk-panel-body px-4 sm:px-5 lg:px-6 relative flex flex-col lg:flex-row items-start">
        {/* SIDEBAR (Solo escritorio >= lg; Expanded 228px vs Collapsed 64px) */}
        <aside
          id="teacher-sidebar"
          aria-expanded={!isSidebarCollapsed}
          className={`hidden lg:flex flex-col justify-between ${
            isSidebarCollapsed ? 'mk-sidebar-collapsed' : 'mk-sidebar w-full lg:w-[var(--mk-sidebar-w)]'
          } bg-white shadow-sm border border-slate-100/90 shrink-0 self-stretch transition-all duration-200 ease-in-out`}
        >
          {/* Navegación Superior */}
          <nav className="space-y-1 select-none">
            {/* 1. Panel */}
            <button
              type="button"
              id="sidebar-item-panel"
              title="Panel"
              aria-label="Panel"
              onClick={() => onNavigate('/teacher/dashboard')}
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item'
              } ${
                activeSection === 'dashboard'
                  ? 'bg-[#E8F3F8] text-[#00537A] font-bold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-[#00537A] font-semibold'
              } cursor-pointer transition-colors text-left`}
            >
              <Home
                className={`mk-sidebar-icon ${
                  activeSection === 'dashboard' ? 'text-[#00537A]' : 'text-slate-500'
                }`}
              />
              {!isSidebarCollapsed && <span className="truncate">Panel</span>}
            </button>

            {/* 2. Clases */}
            <button
              type="button"
              id="sidebar-item-clases"
              title="Clases"
              aria-label="Clases"
              onClick={() => onNavigate('/teacher/availability')}
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item'
              } ${
                activeSection === 'classes'
                  ? 'bg-[#E8F3F8] text-[#00537A] font-bold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-[#00537A] font-semibold'
              } cursor-pointer transition-colors text-left`}
            >
              <Calendar
                className={`mk-sidebar-icon ${
                  activeSection === 'classes' ? 'text-[#00537A]' : 'text-slate-500'
                }`}
              />
              {!isSidebarCollapsed && <span className="truncate">Clases</span>}
            </button>

            {/* 3. Tareas y Materiales */}
            <button
              type="button"
              id="sidebar-item-tareas-materiales"
              title="Tareas y Materiales"
              aria-label="Tareas y Materiales"
              onClick={() => onNavigate('/teacher/tasks')}
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item'
              } ${
                activeSection === 'tasks' || activeSection === 'materials'
                  ? 'bg-[#E8F3F8] text-[#00537A] font-bold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-[#00537A] font-semibold'
              } cursor-pointer transition-colors text-left`}
            >
              <BookOpen
                className={`mk-sidebar-icon ${
                  activeSection === 'tasks' || activeSection === 'materials' ? 'text-[#00537A]' : 'text-slate-500'
                }`}
              />
              {!isSidebarCollapsed && <span className="truncate">Tareas y Materiales</span>}
            </button>

            {/* 5. Estadísticas */}
            <button
              type="button"
              id="sidebar-item-estadisticas"
              title="Estadísticas"
              aria-label="Estadísticas"
              onClick={() => onNavigate('/teacher/stats')}
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item'
              } ${
                activeSection === 'stats'
                  ? 'bg-[#E8F3F8] text-[#00537A] font-bold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-[#00537A] font-semibold'
              } cursor-pointer transition-colors text-left`}
            >
              <BarChart2
                className={`mk-sidebar-icon ${
                  activeSection === 'stats' ? 'text-[#00537A]' : 'text-slate-500'
                }`}
              />
              {!isSidebarCollapsed && <span className="truncate">Estadísticas</span>}
            </button>

            {/* 6. Soporte Técnico */}
            <button
              type="button"
              id="sidebar-item-soporte"
              title="Soporte técnico"
              aria-label="Soporte técnico"
              onClick={() => onNavigate('/teacher/support')}
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item justify-between'
              } ${
                activeSection === 'support'
                  ? 'bg-[#E8F3F8] text-[#00537A] font-bold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-[#00537A] font-semibold'
              } cursor-pointer transition-colors text-left`}
            >
              <div className={`flex items-center min-w-0 ${isSidebarCollapsed ? 'justify-center' : 'gap-2.5'}`}>
                <Headphones
                  className={`mk-sidebar-icon ${
                    activeSection === 'support' ? 'text-[#00537A]' : 'text-slate-500'
                  }`}
                />
                {!isSidebarCollapsed && <span className="truncate">Soporte técnico</span>}
              </div>
              {unreadSupportCount > 0 && !isSidebarCollapsed && (
                <span className="bg-[#FFB800] text-[#7A5A00] text-[10px] font-extrabold px-2 py-0.5 rounded-full shadow-2xs shrink-0">
                  {unreadSupportCount}
                </span>
              )}
            </button>
          </nav>

          {/* Navegación Inferior: Cerrar sesión */}
          <div className="pt-3.5 border-t border-slate-100 mt-4 lg:mt-auto">
            <button
              type="button"
              id="sidebar-logout-btn"
              onClick={handleLogout}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className={`w-full flex items-center ${
                isSidebarCollapsed ? 'mk-sidebar-item-collapsed' : 'mk-sidebar-item'
              } text-slate-700 hover:text-rose-600 hover:bg-rose-50/60 font-semibold transition-colors cursor-pointer`}
            >
              <LogOut className="mk-sidebar-icon text-slate-500 hover:text-rose-600" />
              {!isSidebarCollapsed && <span className="truncate">Cerrar sesión</span>}
            </button>
          </div>
        </aside>

        {/* ÁREA DE CONTENIDO ESPECÍFICO DE LA PÁGINA */}
        <main className="flex-1 min-w-0 w-full flex flex-col mk-panel-main transition-all duration-200 ease-in-out">
          {children}
        </main>
      </div>

      {/* Espaciado inferior de balance (incluye margen para la barra de navegación fija en móvil) */}
      <footer className="w-full pt-3 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-3 shrink-0" />

      {/* BARRA DE NAVEGACIÓN INFERIOR FIJA EN MÓVIL (< lg) */}
      <nav
        id="teacher-mobile-bottom-nav"
        aria-label="Navegación principal del profesor"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/90 shadow-[0_-4px_20px_rgba(0,83,122,0.06)] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="max-w-lg mx-auto px-2 py-1.5 grid grid-cols-5 items-center gap-1">
          {mobileNavItems.map((item) => {
            const Icon = item.icon;
            const accessibleLabel =
              item.badgeCount > 0
                ? `${item.label} (${item.badgeCount} sin leer)`
                : item.label;

            return (
              <button
                key={item.id}
                type="button"
                id={item.id}
                onClick={() => onNavigate(item.path)}
                aria-label={accessibleLabel}
                aria-current={item.isActive ? 'page' : undefined}
                title={item.label}
                className={`w-full min-h-[46px] min-w-[44px] flex items-center justify-center rounded-2xl transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00537A]/50 ${
                  item.isActive
                    ? 'bg-[#E8F3F8] text-[#00537A]'
                    : 'text-slate-500 hover:text-[#00537A] hover:bg-slate-100/80 active:bg-slate-100'
                }`}
              >
                <span className="relative inline-flex items-center justify-center">
                  <Icon
                    className="w-[22px] h-[22px]"
                    strokeWidth={item.isActive ? 2.25 : 2}
                    aria-hidden="true"
                  />
                  {item.badgeCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FFB800] text-[#00537A] text-[10px] font-extrabold leading-none flex items-center justify-center ring-2 ring-white"
                    >
                      {item.badgeCount > 99 ? '99+' : item.badgeCount}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
