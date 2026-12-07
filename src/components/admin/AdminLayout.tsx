import React, { useEffect, useState } from 'react';
import { ShieldCheck, Headphones, LogOut, Users, ChevronDown } from 'lucide-react';

export type AdminActiveSection = 'users' | 'support';

interface AdminLayoutProps {
  activeSection: AdminActiveSection;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  adminName?: string | null;
  adminEmail?: string | null;
  pendingSupportCount?: number;
  containerId?: string;
  headerId?: string;
  children: React.ReactNode;
}

function getAdminInitial(name: string | null | undefined, fallback: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return fallback;
  const firstChar = Array.from(trimmed)[0];
  return firstChar ? firstChar.toLocaleUpperCase('es-AR') : fallback;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({
  activeSection,
  onNavigate,
  onLogout,
  adminName,
  adminEmail,
  pendingSupportCount = 0,
  containerId = 'admin-dashboard-container',
  headerId = 'admin-dashboard-header',
  children,
}) => {
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);

  const isUsersActive = activeSection === 'users';
  const isSupportActive = activeSection === 'support';
  const adminInitial = getAdminInitial(adminName, 'A');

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

  const mobileNavItems = [
    {
      id: 'admin-mobile-nav-users',
      label: 'Usuarios',
      path: '/admin/dashboard',
      isActive: isUsersActive,
      icon: Users,
      badgeCount: 0,
    },
    {
      id: 'admin-mobile-nav-support',
      label: 'Soporte',
      path: '/admin/support',
      isActive: isSupportActive,
      icon: Headphones,
      badgeCount: pendingSupportCount,
    },
  ];

  return (
    <div
      id={containerId}
      className="mk-panel-scope min-h-screen bg-[#F0F4F8] flex flex-col justify-between relative overflow-x-hidden selection:bg-[#FFB800]/30 selection:text-[#00537A]"
    >
      {/* Elementos decorativos de fondo acordes a MusicKids */}
      <div className="absolute inset-0 pointer-events-none select-none overflow-hidden z-0">
        <div className="absolute -top-24 -right-24 w-96 h-96 bg-[#D7E6F1]/50 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 -left-24 w-80 h-80 sm:w-96 sm:h-96 bg-[#FFE29A]/30 rounded-full blur-3xl" />
      </div>

      {/* HEADER SUPERIOR UNIFICADO DEL ADMINISTRADOR */}
      <header
        id={headerId}
        className="mk-admin-container mk-panel-header px-3.5 sm:px-5 lg:px-6 pt-[calc(0.875rem+env(safe-area-inset-top))] lg:pt-[14px] flex items-center justify-between gap-2 sm:gap-3 lg:gap-4 relative z-40"
      >
        {/* Bloque Izquierdo: Logotipo MusicKids (+ Badge Admin en escritorio) */}
        <div className="flex items-center gap-3 sm:gap-4 shrink-0">
          <div
            id="navbar-brand-admin"
            className="flex items-center gap-1 cursor-pointer group select-none"
            onClick={() => onNavigate('/admin/dashboard')}
            title="Panel de Administración"
          >
            <span
              className="font-abril text-[24px] sm:text-[28px] lg:text-[30px] text-[#00537A] tracking-normal leading-none"
              style={{ fontFamily: "'Abril Fatface', cursive, serif" }}
            >
              Music
            </span>
            <img
              src="/images/logo-clef.png"
              alt="Clave de Sol MusicKids"
              className="h-7 sm:h-9 lg:h-10 w-auto object-contain -mx-0.5 -mt-1 select-none pointer-events-none transition-transform duration-200 group-hover:scale-105"
              referrerPolicy="no-referrer"
            />
            <span
              className="font-abril text-[24px] sm:text-[28px] lg:text-[30px] text-[#00537A] tracking-normal leading-none"
              style={{ fontFamily: "'Abril Fatface', cursive, serif" }}
            >
              Kids
            </span>
          </div>

          {/* Badge de Rol Administrador (visible en escritorio >= 1024px) */}
          <div className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-bold bg-[#00537A] text-white shadow-2xs">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Administrador</span>
          </div>
        </div>

        {/* Navegación de secciones del Administrador (escritorio >= 1024px) */}
        <nav
          aria-label="Secciones de administración"
          className="hidden lg:flex items-center justify-center gap-2 shrink-0"
        >
          <button
            type="button"
            onClick={() => onNavigate('/admin/dashboard')}
            aria-current={isUsersActive ? 'page' : undefined}
            className={`mk-btn rounded-full font-bold transition-colors cursor-pointer inline-flex items-center justify-center ${
              isUsersActive
                ? 'bg-[#00537A] text-white shadow-2xs'
                : 'text-slate-700 hover:bg-white hover:text-[#00537A]'
            }`}
          >
            Usuarios
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/admin/support')}
            aria-current={isSupportActive ? 'page' : undefined}
            className={`mk-btn rounded-full font-bold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              isSupportActive
                ? 'bg-[#00537A] text-white shadow-2xs'
                : 'text-slate-700 hover:bg-white hover:text-[#00537A]'
            }`}
          >
            <Headphones className="w-4 h-4" />
            <span>Soporte</span>
            {pendingSupportCount > 0 && (
              <span className="bg-[#FFB800] text-[#7A5A00] text-[10px] font-extrabold px-1.5 py-0.5 rounded-full leading-none">
                {pendingSupportCount}
              </span>
            )}
          </button>
        </nav>

        {/* Bloque Derecho: Menú desplegable de perfil en móvil (< 1024px) + Info y Salir en escritorio (>= 1024px) */}
        <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
          {/* Avatar circular + flecha desplegable en móvil (< 1024px) */}
          <div className="relative lg:hidden">
            <button
              type="button"
              id="admin-profile-capsule"
              onClick={() => setProfileDropdownOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={profileDropdownOpen}
              aria-label={`Menú de administrador (${adminName || 'Administrador'})`}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center gap-1.5 bg-white border border-slate-200/90 rounded-full pl-1.5 pr-2 py-1 shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00537A]/40"
            >
              <span
                aria-hidden="true"
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#00537A] text-white text-sm font-bold flex items-center justify-center shrink-0 tracking-tight"
              >
                {adminInitial}
              </span>
              <ChevronDown
                className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-150 ${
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
                  id="admin-profile-dropdown"
                  role="menu"
                  aria-label="Opciones de administrador"
                  className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-lg border border-slate-100 py-1.5 z-50 animate-in fade-in slide-in-from-top-2 duration-150"
                >
                  <div className="px-3.5 py-2 border-b border-slate-100">
                    <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#00537A] text-white mb-1">
                      <ShieldCheck className="w-3 h-3" />
                      <span>Administrador</span>
                    </div>
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {adminName || 'Administrador'}
                    </p>
                    {adminEmail && (
                      <p className="text-[12px] text-slate-500 truncate">{adminEmail}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    id="btn-admin-logout-mobile"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      onLogout();
                    }}
                    className="w-full min-h-[44px] px-3.5 py-2 text-left text-[13px] font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>Cerrar sesión</span>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Info del Admin + Botón Cerrar Sesión en escritorio (>= 1024px) */}
          <div className="hidden lg:flex flex-col items-end text-right">
            <span className="text-[13px] font-bold text-slate-800 leading-tight">
              {adminName || 'Administrador'}
            </span>
            <span className="text-[12px] text-slate-500 font-medium leading-tight">
              {adminEmail}
            </span>
          </div>

          <button
            type="button"
            id="btn-admin-logout"
            onClick={onLogout}
            className="hidden lg:inline-flex mk-btn items-center justify-center gap-1.5 rounded-full font-semibold text-rose-700 bg-white hover:bg-rose-50 border border-slate-200 shadow-2xs transition-colors cursor-pointer"
            title="Cerrar sesión"
          >
            <LogOut className="w-4 h-4 text-rose-500" />
            <span>Salir</span>
          </button>
        </div>
      </header>

      {/* CONTENIDO PRINCIPAL */}
      <main className="flex-1 mk-admin-container mk-panel-main px-3.5 sm:px-5 lg:px-6 py-2.5 sm:py-4 lg:py-5 relative z-10 flex flex-col">
        {children}
      </main>

      {/* Espaciado inferior de balance (incluye espacio para la barra inferior fija en móvil) */}
      <footer className="w-full pt-3 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:py-3.5 shrink-0" />

      {/* BARRA DE NAVEGACIÓN INFERIOR FIJA EN MÓVIL (< 1024px) */}
      <nav
        id="admin-mobile-bottom-nav"
        aria-label="Navegación principal del administrador"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/90 shadow-[0_-4px_20px_rgba(0,83,122,0.06)] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="max-w-lg mx-auto px-4 py-1.5 grid grid-cols-2 items-center gap-2">
          {mobileNavItems.map((item) => {
            const Icon = item.icon;
            const accessibleLabel =
              item.badgeCount > 0
                ? `${item.label} (${item.badgeCount} pendientes)`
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
                      className="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FFB800] text-[#00537A] text-[10px] font-extrabold leading-none flex items-center justify-center ring-2 ring-white"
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
