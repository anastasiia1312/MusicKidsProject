import React, { useState, useEffect, useMemo } from 'react';
import {
  Users,
  GraduationCap,
  Music,
  Search,
  Eye,
  RotateCw,
  AlertCircle,
  Filter,
  X,
  Calendar,
  Mail,
  Shield,
  Lock,
  Unlock,
  CheckCircle2,
  UserPlus,
  Pencil,
  MoreVertical,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { subscribeToAdminSupportCounts } from '../../services/supportService';
import type { UserProfile, UserStatus } from '../../types/auth';
import {
  fetchAllUsers,
  updateUserStatus,
  calculateUserStats,
  formatRegistrationDate,
  type AdminUserStats,
  type AdminCreateUserResponse,
  type AdminUpdateUserResponse,
} from '../../services/adminService';
import { AdminLayout } from '../../components/admin/AdminLayout';
import { AdminStatCard } from '../../components/admin/AdminStatCard';
import { UserDetailModal } from '../../components/admin/UserDetailModal';
import { StatusConfirmationModal } from '../../components/admin/StatusConfirmationModal';
import { CreateUserModal } from '../../components/admin/CreateUserModal';
import { EditUserModal } from '../../components/admin/EditUserModal';

interface AdminDashboardProps {
  onNavigate: (path: string) => void;
}

type RoleFilter = 'all' | 'teacher' | 'student';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onNavigate }) => {
  const { userProfile, user, logout } = useAuth();

  // Estados de datos
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Estados de filtrado y búsqueda
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');

  // Estado del modal de detalle de usuario (solo lectura)
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState<boolean>(false);

  // Estado del modal de activación / desactivación
  const [targetUserForStatus, setTargetUserForStatus] = useState<UserProfile | null>(null);
  const [statusActionType, setStatusActionType] = useState<'activate' | 'deactivate'>('deactivate');
  const [isStatusModalOpen, setIsStatusModalOpen] = useState<boolean>(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState<boolean>(false);

  // Estados de los modales de creación y edición de usuarios
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [targetUserForEdit, setTargetUserForEdit] = useState<UserProfile | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState<boolean>(false);

  // Notificación de éxito o error tras una acción
  const [statusFeedback, setStatusFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [adminSupportCounts, setAdminSupportCounts] = useState({ pending: 0, unread: 0, total: 0 });
  const [openActionMenuUid, setOpenActionMenuUid] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeToAdminSupportCounts(setAdminSupportCounts);
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!openActionMenuUid) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenActionMenuUid(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [openActionMenuUid]);

  // Cargar usuarios desde Firestore
  const loadUsers = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchAllUsers();
      setUsers(data);
    } catch (err: any) {
      console.error('Error al cargar la lista de usuarios:', err);
      setError(
        'No se pudo obtener la lista de usuarios desde la base de datos. Verifique los permisos de Firestore.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  // Calcular estadísticas para las tarjetas superiores
  const stats: AdminUserStats = useMemo(() => {
    return calculateUserStats(users);
  }, [users]);

  // Filtrado conjunto por texto (nombre/email) y rol seleccionado
  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();

    return users.filter((u) => {
      // 1. Filtro por rol
      if (roleFilter !== 'all' && u.role !== roleFilter) {
        return false;
      }

      // 2. Filtro por término de búsqueda (insensible a mayúsculas/minúsculas)
      if (term) {
        const matchesName = (u.name || '').toLowerCase().includes(term);
        const matchesEmail = (u.email || '').toLowerCase().includes(term);
        return matchesName || matchesEmail;
      }

      return true;
    });
  }, [users, searchTerm, roleFilter]);

  const handleLogout = async () => {
    try {
      await logout();
      onNavigate('/login');
    } catch (err) {
      console.error('Error al cerrar sesión:', err);
    }
  };

  const handleOpenDetail = (targetUser: UserProfile) => {
    setSelectedUser(targetUser);
    setIsDetailModalOpen(true);
  };

  const handleCloseDetail = () => {
    setIsDetailModalOpen(false);
    setSelectedUser(null);
  };

  const clearSearch = () => {
    setSearchTerm('');
  };

  // Abrir / cerrar modal de creación de usuario
  const handleUserCreated = async (response: AdminCreateUserResponse) => {
    setIsCreateModalOpen(false);
    setStatusFeedback({
      type: 'success',
      message: response.message || `Usuario ${response.name} creado correctamente.`,
    });
    await loadUsers();
  };

  // Abrir / cerrar modal de edición de usuario (solo Profesor o Alumno)
  const handleOpenEdit = (targetUser: UserProfile) => {
    if (targetUser.role !== 'teacher' && targetUser.role !== 'student') {
      return;
    }
    setTargetUserForEdit(targetUser);
    setIsEditModalOpen(true);
  };

  const handleCloseEdit = () => {
    setIsEditModalOpen(false);
    setTargetUserForEdit(null);
  };

  const handleUserUpdated = async (response: AdminUpdateUserResponse) => {
    setIsEditModalOpen(false);
    setTargetUserForEdit(null);
    setStatusFeedback({
      type: 'success',
      message: response.message || `Los datos de ${response.name} se actualizaron correctamente.`,
    });
    await loadUsers();
  };

  // Abrir modal de confirmación de activación / desactivación
  const handleOpenStatusModal = (
    targetUser: UserProfile,
    action: 'activate' | 'deactivate'
  ) => {
    // Protección contra auto-desactivación en el frontend
    if (targetUser.uid === user?.uid) {
      setStatusFeedback({
        type: 'error',
        message: 'No puedes modificar el estado de tu propia cuenta de administrador.',
      });
      return;
    }

    setTargetUserForStatus(targetUser);
    setStatusActionType(action);
    setIsStatusModalOpen(true);
  };

  const handleCloseStatusModal = () => {
    if (isUpdatingStatus) return;
    setIsStatusModalOpen(false);
    setTargetUserForStatus(null);
  };

  // Confirmar cambio de estado en Firestore
  const handleConfirmStatusChange = async () => {
    if (!targetUserForStatus || !user) return;

    setIsUpdatingStatus(true);
    setStatusFeedback(null);

    const newStatus: UserStatus = statusActionType === 'activate' ? 'active' : 'disabled';

    try {
      await updateUserStatus(user.uid, targetUserForStatus.uid, newStatus);

      // Actualizar inmediatamente la tabla en el frontend
      setUsers((prev) =>
        prev.map((u) => (u.uid === targetUserForStatus.uid ? { ...u, status: newStatus } : u))
      );

      setStatusFeedback({
        type: 'success',
        message:
          statusActionType === 'activate'
            ? `La cuenta de ${targetUserForStatus.name} ha sido reactivada exitosamente.`
            : `La cuenta de ${targetUserForStatus.name} ha sido desactivada temporalmente.`,
      });

      setIsStatusModalOpen(false);
      setTargetUserForStatus(null);
    } catch (err: any) {
      console.error('Error al actualizar estado:', err);
      setStatusFeedback({
        type: 'error',
        message:
          err.message ||
          'Ocurrió un error al actualizar el estado del usuario en la base de datos.',
      });
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  return (
    <AdminLayout
      activeSection="users"
      onNavigate={onNavigate}
      onLogout={handleLogout}
      adminName={userProfile?.name}
      adminEmail={user?.email}
      pendingSupportCount={adminSupportCounts.pending}
      containerId="admin-dashboard-container"
      headerId="admin-dashboard-header"
    >
      {/* Cabecera del Panel */}
        <div className="mk-panel-card bg-white shadow-xs border border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
              <Users className="w-3.5 h-3.5 text-amber-600" />
              <span>Gestión de Usuarios y Acceso</span>
            </div>
            <h1
              id="admin-dashboard-title"
              className="font-parkinsans mk-title-main font-bold text-[#00537A] tracking-tight"
              style={{ fontFamily: "'Parkinsans', sans-serif" }}
            >
              Panel de Administración
            </h1>
          </div>

          {/* Acciones de Cabecera: Nuevo usuario + Actualizar */}
          <div className="w-full sm:w-auto grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              id="btn-new-user"
              onClick={() => {
                setStatusFeedback(null);
                setIsCreateModalOpen(true);
              }}
              className="mk-btn !px-3 sm:!px-[18px] inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-full font-bold text-white bg-[#00537A] hover:bg-[#004262] transition-all cursor-pointer shadow-2xs whitespace-nowrap text-[13px] sm:text-sm"
            >
              <UserPlus className="w-4 h-4 shrink-0" />
              <span>Nuevo usuario</span>
            </button>

            <button
              type="button"
              id="btn-refresh-users"
              onClick={loadUsers}
              disabled={isLoading}
              className="mk-btn !px-3 sm:!px-[18px] inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-full font-bold text-[#00537A] bg-[#E8F3F8] hover:bg-[#DDF1F8] border border-[#00537A]/20 transition-all cursor-pointer disabled:opacity-50 shrink-0 shadow-2xs whitespace-nowrap text-[13px] sm:text-sm"
              title="Recargar datos de Firestore"
            >
              <RotateCw className={`w-4 h-4 shrink-0 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>
        </div>

        {/* 1. RESUMEN DE USUARIOS (GRILLA 2 COLUMNAS EN MÓVIL, 3 EN ESCRITORIO >= 1024px) */}
        <section
          id="admin-stats-section"
          aria-label="Resumen de usuarios"
          className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3.5 lg:gap-4"
        >
          <AdminStatCard
            label="Total Usuarios"
            value={stats.total}
            valueId="stat-total-users"
            isLoading={isLoading}
            valueColorClass="text-[#00537A]"
            iconBgClass="bg-[#DDF1F8]"
            iconColorClass="text-[#00537A]"
            icon={<Users className="w-5 h-5 stroke-[2]" />}
            className="col-span-2 lg:col-span-1"
          />
          <AdminStatCard
            label="Total Profesores"
            value={stats.teachers}
            valueId="stat-total-teachers"
            isLoading={isLoading}
            valueColorClass="text-indigo-700"
            iconBgClass="bg-indigo-50"
            iconColorClass="text-indigo-700"
            icon={<GraduationCap className="w-5 h-5 stroke-[2]" />}
          />
          <AdminStatCard
            label="Total Alumnos"
            value={stats.students}
            valueId="stat-total-students"
            isLoading={isLoading}
            valueColorClass="text-emerald-700"
            iconBgClass="bg-emerald-50"
            iconColorClass="text-emerald-700"
            icon={<Music className="w-5 h-5 stroke-[2]" />}
          />
        </section>

        {/* NOTIFICACIÓN TRAS ACCIÓN (FEEDBACK BANNER) */}
        {statusFeedback && (
          <div
            className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 animate-in fade-in duration-200 ${
              statusFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div className="flex items-center gap-2 font-siemreap mk-text-secondary">
              {statusFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span className="font-medium">{statusFeedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusFeedback(null)}
              className="p-1 rounded-full hover:bg-black/5 transition-colors cursor-pointer text-slate-500"
              aria-label="Cerrar notificación"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* CONTENEDOR DE TABLA DE USUARIOS CON BÚSQUEDA Y FILTROS */}
        <section
          id="admin-users-table-section"
          className="mk-panel-card bg-white shadow-xs border border-slate-100 flex flex-col gap-4"
        >
          {/* BARRA DE HERRAMIENTAS: BÚSQUEDA Y FILTROS */}
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            {/* Campo de Búsqueda (Nombre o Correo) */}
            <div className="relative flex-1 w-full lg:max-w-md">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Search className="w-4 h-4" />
              </div>
              <input
                type="text"
                id="input-admin-search-users"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por nombre o correo electrónico..."
                className="mk-input w-full pl-9 pr-9 bg-slate-50 border border-slate-200 text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] transition-all font-siemreap text-base sm:text-sm"
              />
              {searchTerm && (
                <button
                  type="button"
                  id="btn-clear-search"
                  onClick={clearSearch}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                  title="Limpiar búsqueda"
                  aria-label="Limpiar búsqueda"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Grupo de Filtros por Rol */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 font-parkinsans mr-0.5 sm:mr-1">
                <Filter className="w-3.5 h-3.5 text-slate-400" />
                Rol:
              </span>

              {/* Botón Filtro Todos */}
              <button
                type="button"
                id="filter-role-all"
                onClick={() => setRoleFilter('all')}
                className={`mk-filter-pill !min-h-[40px] sm:!min-h-[32px] rounded-full font-bold transition-all cursor-pointer inline-flex items-center whitespace-nowrap ${
                  roleFilter === 'all'
                    ? 'bg-[#00537A] text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Todos ({users.length})
              </button>

              {/* Botón Filtro Profesores */}
              <button
                type="button"
                id="filter-role-teachers"
                onClick={() => setRoleFilter('teacher')}
                className={`mk-filter-pill !min-h-[40px] sm:!min-h-[32px] rounded-full font-bold transition-all cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                  roleFilter === 'teacher'
                    ? 'bg-indigo-700 text-white shadow-xs'
                    : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200/60'
                }`}
              >
                <GraduationCap className="w-3.5 h-3.5 shrink-0" />
                Profesores ({stats.teachers})
              </button>

              {/* Botón Filtro Alumnos */}
              <button
                type="button"
                id="filter-role-students"
                onClick={() => setRoleFilter('student')}
                className={`mk-filter-pill !min-h-[40px] sm:!min-h-[32px] rounded-full font-bold transition-all cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                  roleFilter === 'student'
                    ? 'bg-emerald-700 text-white shadow-xs'
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200/60'
                }`}
              >
                <Music className="w-3.5 h-3.5 shrink-0" />
                Alumnos ({stats.students})
              </button>
            </div>
          </div>

          {/* MENSAJE DE ERROR SI FALLA FIRESTORE */}
          {error && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 mk-text-secondary text-rose-800 font-siemreap">
                <p className="font-bold">Error de consulta</p>
                <p>{error}</p>
                <button
                  type="button"
                  onClick={loadUsers}
                  className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-bold underline text-rose-900 hover:text-rose-950 cursor-pointer"
                >
                  <RotateCw className="w-3 h-3" /> Reintentar ahora
                </button>
              </div>
            </div>
          )}

          {/* LISTA MÓVIL DE TARJETAS DE USUARIOS (< 1024px) */}
          <div id="admin-users-mobile-list" className="lg:hidden space-y-2.5">
            {isLoading ? (
              Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={`mobile-loading-card-${index}`}
                  className="p-3.5 rounded-2xl bg-slate-50/70 border border-slate-200/70 animate-pulse space-y-3"
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-xl bg-slate-200 shrink-0" />
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="w-32 h-4 bg-slate-200 rounded" />
                        <div className="w-44 max-w-full h-3 bg-slate-200 rounded" />
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-slate-200 shrink-0" />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/60">
                    <div className="flex items-center gap-1.5">
                      <div className="w-20 h-5 bg-slate-200 rounded-full" />
                      <div className="w-16 h-5 bg-slate-200 rounded-full" />
                    </div>
                    <div className="w-24 h-8 bg-slate-200 rounded-full" />
                  </div>
                </div>
              ))
            ) : filteredUsers.length > 0 ? (
              filteredUsers.map((item, index) => {
                const status = item.status || 'active';
                const isActive = status === 'active';
                const isSelfAdmin = item.uid === user?.uid;
                const canEdit = item.role === 'teacher' || item.role === 'student';
                const isMenuOpen = openActionMenuUid === item.uid;
                const openUpwards = index === filteredUsers.length - 1 && filteredUsers.length > 1;

                return (
                  <article
                    key={`mobile-card-${item.uid}`}
                    className={`p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-2xs space-y-3 relative ${
                      isMenuOpen ? 'z-30' : 'z-0'
                    }`}
                  >
                    {/* Fila superior: Avatar + Nombre/Email + Botón de tres puntos */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {item.photoURL ? (
                          <img
                            src={item.photoURL}
                            alt={item.name}
                            className="w-10 h-10 rounded-xl object-cover border border-slate-200 shadow-2xs shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-xl bg-[#00537A] text-white flex items-center justify-center font-bold text-sm shadow-2xs shrink-0">
                            {item.name ? item.name.charAt(0).toUpperCase() : 'U'}
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <h3 className="text-[15px] font-bold text-slate-900 leading-snug break-words font-siemreap">
                            {item.name}
                          </h3>
                          <p className="mt-0.5 text-[12px] text-slate-600 flex items-start gap-1.5 font-siemreap min-w-0">
                            <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                            <span className="break-all leading-snug">{item.email}</span>
                          </p>
                        </div>
                      </div>

                      {/* Menú de acciones administrativas (botón de tres puntos) */}
                      <div className="relative shrink-0">
                        <button
                          type="button"
                          id={`btn-user-actions-mobile-${item.uid}`}
                          onClick={() =>
                            setOpenActionMenuUid((prev) => (prev === item.uid ? null : item.uid))
                          }
                          aria-haspopup="menu"
                          aria-expanded={isMenuOpen}
                          aria-label={`Acciones administrativas para ${item.name}`}
                          title="Acciones"
                          className={`min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                            isMenuOpen
                              ? 'bg-[#E8F3F8] text-[#00537A] border-[#00537A]/30'
                              : 'bg-slate-50/80 text-slate-600 border-slate-200/80 hover:bg-slate-100 hover:text-slate-900'
                          }`}
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>

                        {isMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setOpenActionMenuUid(null)}
                              aria-hidden="true"
                            />
                            <div
                              id={`user-actions-menu-mobile-${item.uid}`}
                              role="menu"
                              aria-label={`Acciones para ${item.name}`}
                              className={`absolute right-0 ${
                                openUpwards ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
                              } w-52 max-w-[calc(100vw-2.5rem)] bg-white rounded-2xl shadow-xl border border-slate-200/90 py-1.5 z-50 animate-in fade-in duration-150`}
                            >
                              {/* Consultar detalles */}
                              <button
                                type="button"
                                role="menuitem"
                                id={`menu-view-profile-mobile-${item.uid}`}
                                onClick={() => {
                                  setOpenActionMenuUid(null);
                                  handleOpenDetail(item);
                                }}
                                className="w-full min-h-[44px] px-3.5 py-2 text-left text-[13px] font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                              >
                                <Eye className="w-4 h-4 text-[#00537A] shrink-0" />
                                <span>Ver perfil</span>
                              </button>

                              {/* Editar usuario (exclusivamente Profesor o Alumno) */}
                              {canEdit && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  id={`menu-edit-user-mobile-${item.uid}`}
                                  onClick={() => {
                                    setOpenActionMenuUid(null);
                                    handleOpenEdit(item);
                                  }}
                                  className="w-full min-h-[44px] px-3.5 py-2 text-left text-[13px] font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Pencil className="w-4 h-4 text-slate-500 shrink-0" />
                                  <span>Editar usuario</span>
                                </button>
                              )}

                              <div className="my-1 border-t border-slate-100" />

                              {/* Cambio de estado (respetando protección contra auto-desactivación) */}
                              {isSelfAdmin ? (
                                <div
                                  className="px-3.5 py-2 text-[12px] font-semibold text-slate-400 flex items-center gap-2 select-none"
                                  title="No puedes desactivar tu propia cuenta"
                                >
                                  <Shield className="w-3.5 h-3.5 shrink-0" />
                                  <span>(Tu cuenta)</span>
                                </div>
                              ) : isActive ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  id={`menu-deactivate-user-mobile-${item.uid}`}
                                  onClick={() => {
                                    setOpenActionMenuUid(null);
                                    handleOpenStatusModal(item, 'deactivate');
                                  }}
                                  className="w-full min-h-[44px] px-3.5 py-2 text-left text-[13px] font-semibold text-rose-700 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Lock className="w-4 h-4 text-rose-600 shrink-0" />
                                  <span>Desactivar usuario</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  role="menuitem"
                                  id={`menu-activate-user-mobile-${item.uid}`}
                                  onClick={() => {
                                    setOpenActionMenuUid(null);
                                    handleOpenStatusModal(item, 'activate');
                                  }}
                                  className="w-full min-h-[44px] px-3.5 py-2 text-left text-[13px] font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Unlock className="w-4 h-4 text-emerald-600 shrink-0" />
                                  <span>Activar usuario</span>
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Fila inferior: Rol, Estado y acceso directo a detalles */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {/* Rol */}
                        {item.role === 'teacher' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                            <GraduationCap className="w-3.5 h-3.5" />
                            Profesor
                          </span>
                        )}
                        {item.role === 'student' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                            <Music className="w-3.5 h-3.5" />
                            Alumno
                          </span>
                        )}
                        {item.role === 'admin' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-[#00537A] text-white shadow-2xs">
                            <Shield className="w-3.5 h-3.5" />
                            Admin
                          </span>
                        )}

                        {/* Estado */}
                        {isActive ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Activo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            Desactivado
                          </span>
                        )}

                        {isSelfAdmin && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200 select-none">
                            Tu cuenta
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        id={`btn-view-profile-mobile-${item.uid}`}
                        onClick={() => handleOpenDetail(item)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-bold text-[#00537A] bg-[#E8F3F8] hover:bg-[#DDF1F8] border border-[#00537A]/20 transition-colors cursor-pointer shrink-0"
                        title="Ver información del perfil"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#00537A]" />
                        <span>Ver perfil</span>
                      </button>
                    </div>
                  </article>
                );
              })
            ) : (
              /* ESTADO VACÍO MÓVIL */
              <div className="py-10 px-4 text-center rounded-2xl border border-slate-200/70 bg-slate-50/40">
                <div className="max-w-sm mx-auto flex flex-col items-center gap-2.5">
                  <div className="mk-lesson-icon-box bg-slate-100 text-slate-400 flex items-center justify-center">
                    <Search className="mk-lesson-icon" />
                  </div>
                  <p className="font-bold text-slate-700 mk-title-card font-parkinsans">
                    No se encontraron usuarios
                  </p>
                  <p className="mk-text-secondary text-slate-500 font-siemreap">
                    {searchTerm || roleFilter !== 'all'
                      ? 'No hay registros que coincidan con los filtros aplicados o término de búsqueda.'
                      : 'Actualmente no hay usuarios registrados en la base de datos.'}
                  </p>
                  {(searchTerm || roleFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchTerm('');
                        setRoleFilter('all');
                      }}
                      className="mk-btn-compact mt-1 rounded-full font-bold text-[#00537A] bg-white border border-[#00537A]/20 hover:bg-[#F0F4F8] transition-colors cursor-pointer shadow-2xs"
                    >
                      Restablecer búsqueda y filtros
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* TABLA DE USUARIOS (ESCRITORIO >= 1024px — 100% intacta) */}
          <div className="hidden lg:block w-full overflow-x-auto rounded-2xl border border-slate-200/70">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 text-[12px] uppercase tracking-wider font-parkinsans">
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold">
                    Usuario
                  </th>
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold">
                    Email
                  </th>
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold">
                    Rol
                  </th>
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold">
                    Fecha de Registro
                  </th>
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold">
                    Estado
                  </th>
                  <th scope="col" className="py-2.5 px-3.5 sm:px-4 font-bold text-right">
                    Acciones
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px] font-siemreap text-slate-700">
                {/* ESTADO DE CARGA */}
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, index) => (
                    <tr key={`loading-row-${index}`} className="animate-pulse">
                      <td className="py-3 px-3.5 sm:px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-xl bg-slate-200" />
                          <div className="space-y-1.5">
                            <div className="w-28 h-3.5 bg-slate-200 rounded" />
                            <div className="w-16 h-2.5 bg-slate-100 rounded" />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3.5 sm:px-4">
                        <div className="w-36 h-3.5 bg-slate-200 rounded" />
                      </td>
                      <td className="py-3 px-3.5 sm:px-4">
                        <div className="w-20 h-5 bg-slate-200 rounded-full" />
                      </td>
                      <td className="py-3 px-3.5 sm:px-4">
                        <div className="w-24 h-3.5 bg-slate-200 rounded" />
                      </td>
                      <td className="py-3 px-3.5 sm:px-4">
                        <div className="w-16 h-5 bg-slate-200 rounded-full" />
                      </td>
                      <td className="py-3 px-3.5 sm:px-4 text-right">
                        <div className="w-28 h-7 bg-slate-200 rounded-full ml-auto" />
                      </td>
                    </tr>
                  ))
                ) : filteredUsers.length > 0 ? (
                  /* FILAS DE USUARIOS */
                  filteredUsers.map((item) => {
                    const status = item.status || 'active';
                    const isActive = status === 'active';
                    const isSelfAdmin = item.uid === user?.uid;

                    return (
                      <tr
                        key={item.uid}
                        className="hover:bg-slate-50/70 transition-colors group"
                      >
                        {/* Nombre completo y avatar */}
                        <td className="py-3 px-3.5 sm:px-4">
                          <div className="flex items-center gap-2.5">
                            {item.photoURL ? (
                              <img
                                src={item.photoURL}
                                alt={item.name}
                                className="w-9 h-9 rounded-xl object-cover border border-slate-200 shadow-2xs shrink-0"
                              />
                            ) : (
                              <div className="w-9 h-9 rounded-xl bg-[#00537A] text-white flex items-center justify-center font-bold text-[13px] shadow-2xs shrink-0">
                                {item.name ? item.name.charAt(0).toUpperCase() : 'U'}
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="text-[14px] font-bold text-slate-900 truncate leading-snug">
                                {item.name}
                              </p>
                              <p className="text-[11px] text-slate-400 font-mono truncate max-w-[140px] sm:max-w-[190px]">
                                {item.uid}
                              </p>
                            </div>
                          </div>
                        </td>

                        {/* Email */}
                        <td className="py-3 px-3.5 sm:px-4 text-slate-600">
                          <span className="flex items-center gap-1.5 truncate max-w-[210px]">
                            <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{item.email}</span>
                          </span>
                        </td>

                        {/* Rol */}
                        <td className="py-3 px-3.5 sm:px-4">
                          {item.role === 'teacher' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                              <GraduationCap className="w-3.5 h-3.5" />
                              Profesor
                            </span>
                          )}
                          {item.role === 'student' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                              <Music className="w-3.5 h-3.5" />
                              Alumno
                            </span>
                          )}
                          {item.role === 'admin' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-[#00537A] text-white shadow-2xs">
                              <Shield className="w-3.5 h-3.5" />
                              Admin
                            </span>
                          )}
                        </td>

                        {/* Fecha de Registro */}
                        <td className="py-3 px-3.5 sm:px-4 text-slate-600 whitespace-nowrap">
                          <span className="flex items-center gap-1.5 text-[12px] font-medium">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            {formatRegistrationDate(item.createdAt)}
                          </span>
                        </td>

                        {/* Estado: Activo / Desactivado (compatibilidad por defecto activo) */}
                        <td className="py-3 px-3.5 sm:px-4 whitespace-nowrap">
                          {isActive ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                              Activo
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                              Desactivado
                            </span>
                          )}
                        </td>

                        {/* Acciones: Ver Perfil + Activar / Desactivar */}
                        <td className="py-3 px-3.5 sm:px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            {/* Ver Perfil (Solo Lectura) */}
                            <button
                              type="button"
                              id={`btn-view-profile-${item.uid}`}
                              onClick={() => handleOpenDetail(item)}
                              className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] sm:text-[13px] font-bold text-[#00537A] bg-[#E8F3F8] hover:bg-[#DDF1F8] border border-[#00537A]/20 transition-all cursor-pointer shadow-2xs"
                              title="Ver información del perfil"
                            >
                              <Eye className="w-3.5 h-3.5 text-[#00537A]" />
                              <span>Ver perfil</span>
                            </button>

                            {/* Editar datos básicos (exclusivamente Profesor o Alumno) */}
                            {(item.role === 'teacher' || item.role === 'student') && (
                              <button
                                type="button"
                                id={`btn-edit-user-${item.uid}`}
                                onClick={() => handleOpenEdit(item)}
                                className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] sm:text-[13px] font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 transition-all cursor-pointer shadow-2xs"
                                title="Editar datos básicos del usuario"
                              >
                                <Pencil className="w-3.5 h-3.5 text-slate-600" />
                                <span>Editar</span>
                              </button>
                            )}

                            {/* Acción de Cambio de Estado */}
                            {isSelfAdmin ? (
                              <span
                                className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-400 border border-slate-200 select-none"
                                title="No puedes desactivar tu propia cuenta"
                              >
                                (Tu cuenta)
                              </span>
                            ) : isActive ? (
                              <button
                                type="button"
                                id={`btn-deactivate-user-${item.uid}`}
                                onClick={() => handleOpenStatusModal(item, 'deactivate')}
                                className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] sm:text-[13px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-all cursor-pointer shadow-2xs"
                                title="Desactivar acceso a este usuario"
                              >
                                <Lock className="w-3.5 h-3.5 text-rose-600" />
                                <span>Desactivar</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                id={`btn-activate-user-${item.uid}`}
                                onClick={() => handleOpenStatusModal(item, 'activate')}
                                className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] sm:text-[13px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-all cursor-pointer shadow-2xs"
                                title="Reactivar acceso a este usuario"
                              >
                                <Unlock className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Activar</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  /* ESTADO VACÍO (SIN RESULTADOS) */
                  <tr>
                    <td colSpan={6} className="py-10 px-4 text-center">
                      <div className="max-w-sm mx-auto flex flex-col items-center gap-2.5">
                        <div className="mk-lesson-icon-box bg-slate-100 text-slate-400 flex items-center justify-center">
                          <Search className="mk-lesson-icon" />
                        </div>
                        <p className="font-bold text-slate-700 mk-title-card font-parkinsans">
                          No se encontraron usuarios
                        </p>
                        <p className="mk-text-secondary text-slate-500 font-siemreap">
                          {searchTerm || roleFilter !== 'all'
                            ? 'No hay registros que coincidan con los filtros aplicados o término de búsqueda.'
                            : 'Actualmente no hay usuarios registrados en la base de datos.'}
                        </p>
                        {(searchTerm || roleFilter !== 'all') && (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchTerm('');
                              setRoleFilter('all');
                            }}
                            className="mk-btn-compact mt-1 rounded-full font-bold text-[#00537A] bg-white border border-[#00537A]/20 hover:bg-[#F0F4F8] transition-colors cursor-pointer shadow-2xs"
                          >
                            Restablecer búsqueda y filtros
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* PIE DE TABLA: RESUMEN DE ELEMENTOS MOSTRADOS */}
          <div className="flex flex-col sm:flex-row items-center justify-between text-[12px] text-slate-500 font-siemreap gap-2 pt-1">
            <span>
              Mostrando{' '}
              <strong className="text-slate-700 font-bold">
                {filteredUsers.length}
              </strong>{' '}
              de <strong className="text-slate-700 font-bold">{users.length}</strong>{' '}
              usuarios registrados
            </span>

            {/* Aviso de gestión de acceso */}
            <span className="text-slate-400 italic text-[12px]">
              La desactivación suspende el acceso sin eliminar datos ni historiales.
            </span>
          </div>
        </section>
      {/* MODAL DE DETALLE DE USUARIO (SOLO LECTURA) */}
      <UserDetailModal
        user={selectedUser}
        isOpen={isDetailModalOpen}
        onClose={handleCloseDetail}
      />

      {/* MODAL DE CONFIRMACIÓN DE ACTIVACIÓN / DESACTIVACIÓN */}
      <StatusConfirmationModal
        isOpen={isStatusModalOpen}
        onClose={handleCloseStatusModal}
        onConfirm={handleConfirmStatusChange}
        targetUser={targetUserForStatus}
        actionType={statusActionType}
        isLoading={isUpdatingStatus}
      />

      {/* MODAL DE CREACIÓN DE USUARIO */}
      <CreateUserModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onCreated={handleUserCreated}
      />

      {/* MODAL DE EDICIÓN DE DATOS BÁSICOS DE USUARIO */}
      <EditUserModal
        user={targetUserForEdit}
        isOpen={isEditModalOpen}
        onClose={handleCloseEdit}
        onUpdated={handleUserUpdated}
      />
    </AdminLayout>
  );
};
