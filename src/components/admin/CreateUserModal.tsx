import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  UserPlus,
  User,
  Mail,
  Lock,
  Calendar,
  GraduationCap,
  Music,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  adminCreateUser,
  getTodayBuenosAiresDateStr,
  parseAdminUserError,
  validateAdminCreateUserInput,
  type AdminCreateUserResponse,
  type AdminManagedUserRole,
} from '../../services/adminService';

interface CreateUserModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (response: AdminCreateUserResponse) => Promise<void> | void;
}

export const CreateUserModal: React.FC<CreateUserModalProps> = ({
  isOpen,
  onClose,
  onCreated,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [birthDate, setBirthDate] = useState('');
  const [role, setRole] = useState<AdminManagedUserRole | ''>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submitInFlightRef = useRef(false);
  const maxDate = getTodayBuenosAiresDateStr();

  // Reiniciar estado al abrir/cerrar para no conservar contraseñas en memoria
  useEffect(() => {
    if (!isOpen) {
      setName('');
      setEmail('');
      setPassword('');
      setShowPassword(false);
      setBirthDate('');
      setRole('');
      setErrorMessage(null);
      setIsSubmitting(false);
      submitInFlightRef.current = false;
    }
  }, [isOpen]);

  // Cerrar con tecla Escape si no está procesando
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !submitInFlightRef.current) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Bloquear scroll del body mientras el modal está abierto
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitInFlightRef.current || isSubmitting) return;

    const validationError = validateAdminCreateUserInput({
      name,
      email,
      password,
      birthDate,
      role,
    });
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await adminCreateUser({
        name,
        email,
        password,
        birthDate,
        role: role as AdminManagedUserRole,
      });
      setPassword('');
      submitInFlightRef.current = false;
      setIsSubmitting(false);
      await onCreated(response);
    } catch (err: any) {
      setErrorMessage(
        parseAdminUserError(err, 'No se pudo crear el usuario. Intentá nuevamente.')
      );
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      id="create-user-modal-backdrop"
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-slate-900/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitInFlightRef.current) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-user-modal-title"
    >
      <div className="bg-white rounded-2xl sm:rounded-3xl shadow-2xl border border-slate-100 max-w-lg w-full max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] sm:max-h-[90dvh] flex flex-col overflow-hidden relative animate-in zoom-in-95 duration-200">
        {/* Cabecera */}
        <div className="p-4 sm:p-6 bg-gradient-to-r from-[#F0F4F8] via-[#E8F3F8] to-[#F0F4F8] border-b border-slate-200/80 relative shrink-0">
          <button
            type="button"
            id="btn-close-create-user-modal"
            onClick={() => {
              if (!submitInFlightRef.current) onClose();
            }}
            disabled={isSubmitting}
            className="absolute top-3 right-3 sm:top-5 sm:right-5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-slate-400 hover:text-slate-700 hover:bg-white/80 transition-colors disabled:opacity-50 cursor-pointer"
            aria-label="Cerrar modal"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-start gap-3 sm:gap-3.5 pr-10 sm:pr-8">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-[#00537A] text-white flex items-center justify-center shadow-xs shrink-0">
              <UserPlus className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="create-user-modal-title"
                className="font-parkinsans text-lg sm:text-xl font-bold text-slate-900"
                style={{ fontFamily: "'Parkinsans', sans-serif" }}
              >
                Nuevo usuario
              </h2>
              <p className="font-siemreap text-xs sm:text-sm text-slate-600 mt-0.5">
                Creá una cuenta de Profesor o Alumno en MusicKids.
              </p>
            </div>
          </div>
        </div>

        {/* Formulario */}
        <form
          id="admin-create-user-form"
          onSubmit={handleSubmit}
          className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1 font-siemreap"
        >
          {errorMessage && (
            <div
              id="create-user-error-alert"
              role="alert"
              className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-800 text-xs sm:text-sm"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="font-medium leading-snug">{errorMessage}</span>
            </div>
          )}

          {/* Nombre y apellido */}
          <div>
            <label
              htmlFor="admin-create-name"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Nombre y apellido
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <User className="w-4 h-4" />
              </div>
              <input
                id="admin-create-name"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Ej. María López"
                disabled={isSubmitting}
                autoComplete="off"
                className="w-full min-h-[44px] pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-base sm:text-sm placeholder:text-slate-400 disabled:opacity-60"
              />
            </div>
          </div>

          {/* Correo electrónico */}
          <div>
            <label
              htmlFor="admin-create-email"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Correo electrónico
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Mail className="w-4 h-4" />
              </div>
              <input
                id="admin-create-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="usuario@email.com"
                disabled={isSubmitting}
                autoComplete="off"
                className="w-full min-h-[44px] pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-base sm:text-sm placeholder:text-slate-400 disabled:opacity-60"
              />
            </div>
          </div>

          {/* Contraseña inicial */}
          <div>
            <label
              htmlFor="admin-create-password"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Contraseña inicial
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                id="admin-create-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Mínimo 6 caracteres"
                disabled={isSubmitting}
                autoComplete="new-password"
                className="w-full min-h-[44px] pl-10 pr-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-base sm:text-sm placeholder:text-slate-400 disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                disabled={isSubmitting}
                className="absolute inset-y-0 right-0 min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Fecha de nacimiento */}
          <div>
            <label
              htmlFor="admin-create-birthdate"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Fecha de nacimiento
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Calendar className="w-4 h-4" />
              </div>
              <input
                id="admin-create-birthdate"
                type="date"
                max={maxDate}
                value={birthDate}
                onChange={(e) => {
                  setBirthDate(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                className="w-full min-h-[44px] pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-base sm:text-sm disabled:opacity-60"
              />
            </div>
          </div>

          {/* Rol: exclusivamente Profesor o Alumno */}
          <div>
            <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-2 font-parkinsans">
              Rol
            </span>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <button
                type="button"
                id="admin-create-role-teacher"
                onClick={() => {
                  setRole('teacher');
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                className={`min-h-[48px] p-2.5 sm:p-3 rounded-2xl border text-left flex items-center gap-2 sm:gap-2.5 transition-all cursor-pointer disabled:opacity-60 ${
                  role === 'teacher'
                    ? 'border-[#00537A] bg-[#E8F3F8]/70 ring-1 ring-[#00537A]/30 text-[#00537A]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100/70'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    role === 'teacher'
                      ? 'bg-[#00537A] text-white'
                      : 'bg-indigo-50 text-indigo-700'
                  }`}
                >
                  <GraduationCap className="w-4 h-4" />
                </div>
                <span className="font-bold text-sm text-slate-900 truncate">Profesor</span>
              </button>

              <button
                type="button"
                id="admin-create-role-student"
                onClick={() => {
                  setRole('student');
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                className={`min-h-[48px] p-2.5 sm:p-3 rounded-2xl border text-left flex items-center gap-2 sm:gap-2.5 transition-all cursor-pointer disabled:opacity-60 ${
                  role === 'student'
                    ? 'border-[#00537A] bg-[#E8F3F8]/70 ring-1 ring-[#00537A]/30 text-[#00537A]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100/70'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    role === 'student'
                      ? 'bg-[#00537A] text-white'
                      : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  <Music className="w-4 h-4" />
                </div>
                <span className="font-bold text-sm text-slate-900 truncate">Alumno</span>
              </button>
            </div>
          </div>

          {/* Botones de acción */}
          <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              id="btn-cancel-create-user"
              onClick={() => {
                if (!submitInFlightRef.current) onClose();
              }}
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-full text-sm font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 transition-colors disabled:opacity-50 cursor-pointer text-center"
            >
              Cancelar
            </button>

            <button
              type="submit"
              id="btn-submit-create-user"
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full text-sm font-bold text-white bg-[#00537A] hover:bg-[#004262] shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Creando usuario...</span>
                </>
              ) : (
                <>
                  <UserPlus className="w-4 h-4" />
                  <span>Crear usuario</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
