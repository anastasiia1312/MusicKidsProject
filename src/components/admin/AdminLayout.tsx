import React from 'react';
import { ShieldCheck, Headphones, LogOut } from 'lucide-react';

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
  const isUsersActive = activeSection === 'users';
  const isSupportActive = activeSection === 'support';

  return (
    <div
      id={containerId}
      className="min-h-screen bg-[#F0F4F8] flex flex-col justify-between relative overflow-x-hidden selection:bg-[#FFB800]/30 selection:text-[#00537A]"
    >
      {/* Elementos decorativos de fondo acordes a MusicKids */}
      <div className="absolute inset-0 pointer-events-none select-none overflow-hidden z-0">
        <div className="absolute -top-24 -right-24 w-96 h-96 bg-[#D7E6F1]/50 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 -left-24 w-80 h-80 sm:w-96 sm:h-96 bg-[#FFE29A]/30 rounded-full blur-3xl" />
      </div>

      {/* HEADER SUPERIOR UNIFICADO DEL ADMINISTRADOR */}
      <header
        id={headerId}
        className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-4 flex flex-wrap md:flex-nowrap items-center justify-between gap-y-3 gap-x-4 relative z-20"
      >
        {/* Bloque Izquierdo: Logotipo MusicKids + Badge Admin */}
        <div className="flex items-center gap-4 sm:gap-6 shrink-0">
          <div
            id="navbar-brand-admin"
            className="flex items-center gap-1 cursor-pointer group select-none"
            onClick={() => onNavigate('/admin/dashboard')}
            title="Panel de Administración"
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

          {/* Badge de Rol Administrador */}
          <div className="hidden xs:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#00537A] text-white shadow-2xs">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Administrador</span>
          </div>
        </div>

        {/* Navegación de secciones del Administrador */}
        <nav
          aria-label="Secciones de administración"
          className="order-3 md:order-2 w-full md:w-auto flex items-center justify-center gap-2 shrink-0"
        >
          <button
            type="button"
            onClick={() => onNavigate('/admin/dashboard')}
            aria-current={isUsersActive ? 'page' : undefined}
            className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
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
            className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
              isSupportActive
                ? 'bg-[#00537A] text-white shadow-2xs'
                : 'text-slate-700 hover:bg-white hover:text-[#00537A]'
            }`}
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>Soporte</span>
            {pendingSupportCount > 0 && (
              <span className="bg-[#FFB800] text-[#7A5A00] text-[10px] font-extrabold px-1.5 py-0.2 rounded-full">
                {pendingSupportCount}
              </span>
            )}
          </button>
        </nav>

        {/* Bloque Derecho: Info del Admin + Botón Cerrar Sesión */}
        <div className="order-2 md:order-3 flex items-center gap-3 sm:gap-4 shrink-0">
          <div className="hidden sm:flex flex-col items-end text-right">
            <span className="text-xs sm:text-sm font-bold text-slate-800">
              {adminName || 'Administrador'}
            </span>
            <span className="text-xs text-slate-500 font-medium">
              {adminEmail}
            </span>
          </div>

          <button
            type="button"
            id="btn-admin-logout"
            onClick={onLogout}
            className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-full text-xs sm:text-sm font-semibold text-rose-700 bg-white hover:bg-rose-50 border border-slate-200 shadow-2xs transition-colors cursor-pointer"
            title="Cerrar sesión"
          >
            <LogOut className="w-4 h-4 text-rose-500" />
            <span>Salir</span>
          </button>
        </div>
      </header>

      {/* CONTENIDO PRINCIPAL */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-8 relative z-10 flex flex-col gap-6">
        {children}
      </main>

      {/* Espaciado inferior de balance */}
      <footer className="w-full py-6 shrink-0" />
    </div>
  );
};
