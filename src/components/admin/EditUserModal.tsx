import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Pencil,
  User,
  Mail,
  Calendar,
  GraduationCap,
  Music,
  AlertCircle,
  Loader2,
  Info,
} from 'lucide-react';
import type { UserProfile } from '../../types/auth';
import {
  adminUpdateUser,
  getTodayBuenosAiresDateStr,
  parseAdminUserError,
  validateAdminUpdateUserInput,
  type AdminUpdateUserResponse,
} from '../../services/adminService';

interface EditUserModalProps {
  user: UserProfile | null;
  isOpen: boolean;
  onClose: () => void;
  onUpdated: (response: AdminUpdateUserResponse) => Promise<void> | void;
}

export const EditUserModal: React.FC<EditUserModalProps> = ({
  user,
  isOpen,
  onClose,
  onUpdated,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submitInFlightRef = useRef(false);
  const maxDate = getTodayBuenosAiresDateStr();

  // Precargar los datos actuales únicamente al abrir el modal para el usuario seleccionado
  useEffect(() => {
    if (!isOpen || !user) {
      setErrorMessage(null);
      setIsSubmitting(false);
      submitInFlightRef.current = false;
      return;
    }

    setName(user.name || '');
    setEmail(user.email || '');
    setBirthDate(user.birthDate || '');
    setErrorMessage(null);
    setIsSubmitting(false);
    submitInFlightRef.current = false;
  }, [isOpen, user?.uid]);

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

  if (!isOpen || !user || (user.role !== 'teacher' && user.role !== 'student')) {
    return null;
  }

  const allowEmptyBirthDate = !user.birthDate?.trim();
  const normalizedCurrentEmail = (user.email || '').trim().toLowerCase();
  const isEmailModified = email.trim().toLowerCase() !== normalizedCurrentEmail;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitInFlightRef.current || isSubmitting) return;

    const validationError = validateAdminUpdateUserInput(
      { name, email, birthDate },
      allowEmptyBirthDate
    );
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await adminUpdateUser({
        targetUid: user.uid,
        name,
        email,
        birthDate,
      });
      submitInFlightRef.current = false;
      setIsSubmitting(false);
      await onUpdated(response);
    } catch (err: any) {
      setErrorMessage(
        parseAdminUserError(err, 'No se pudieron guardar los cambios. Intentá nuevamente.')
      );
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      id="edit-user-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-slate-900/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitInFlightRef.current) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-user-modal-title"
    >
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden relative animate-in zoom-in-95 duration-200">
        {/* Cabecera */}
        <div className="p-6 bg-gradient-to-r from-[#F0F4F8] via-[#E8F3F8] to-[#F0F4F8] border-b border-slate-200/80 relative">
          <button
            type="button"
            id="btn-close-edit-user-modal"
            onClick={() => {
              if (!submitInFlightRef.current) onClose();
            }}
            disabled={isSubmitting}
            className="absolute top-5 right-5 p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-white/80 transition-colors disabled:opacity-50 cursor-pointer"
            aria-label="Cerrar modal"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-start gap-3.5 pr-8">
            <div className="w-11 h-11 rounded-2xl bg-[#00537A] text-white flex items-center justify-center shadow-xs shrink-0">
              <Pencil className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="edit-user-modal-title"
                className="font-parkinsans text-xl font-bold text-slate-900"
                style={{ fontFamily: "'Parkinsans', sans-serif" }}
              >
                Editar usuario
              </h2>
              <p className="font-siemreap text-xs sm:text-sm text-slate-600 mt-0.5">
                Modificá los datos básicos de la cuenta.
              </p>
            </div>
          </div>
        </div>

        {/* Formulario */}
        <form
          id="admin-edit-user-form"
          onSubmit={handleSubmit}
          className="p-6 overflow-y-auto space-y-4 flex-1 font-siemreap"
        >
          {errorMessage && (
            <div
              id="edit-user-error-alert"
              role="alert"
              className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-800 text-xs sm:text-sm"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="font-medium leading-snug">{errorMessage}</span>
            </div>
          )}

          {/* Rol actual (solo lectura) */}
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-3">
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 font-parkinsans">
                Rol actual (solo lectura)
              </span>
              <span className="text-[11px] text-slate-500">
                El rol de un usuario existente no puede modificarse.
              </span>
            </div>
            {user.role === 'teacher' ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/80 shrink-0">
                <GraduationCap className="w-3.5 h-3.5" />
                Profesor
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80 shrink-0">
                <Music className="w-3.5 h-3.5" />
                Alumno
              </span>
            )}
          </div>

          {/* Nombre y apellido */}
          <div>
            <label
              htmlFor="admin-edit-name"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Nombre y apellido
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <User className="w-4 h-4" />
              </div>
              <input
                id="admin-edit-name"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Nombre y apellido"
                disabled={isSubmitting}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-sm placeholder:text-slate-400 disabled:opacity-60"
              />
            </div>
          </div>

          {/* Correo electrónico */}
          <div>
            <label
              htmlFor="admin-edit-email"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Correo electrónico
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Mail className="w-4 h-4" />
              </div>
              <input
                id="admin-edit-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="usuario@email.com"
                disabled={isSubmitting}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-sm placeholder:text-slate-400 disabled:opacity-60"
              />
            </div>
            {isEmailModified && (
              <p className="mt-1.5 text-[11px] text-[#00537A] flex items-start gap-1.5 leading-snug">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Al cambiar el correo electrónico se sincronizará la cuenta de acceso y el nuevo
                  correo quedará pendiente de verificación.
                </span>
              </p>
            )}
          </div>

          {/* Fecha de nacimiento */}
          <div>
            <label
              htmlFor="admin-edit-birthdate"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5 font-parkinsans"
            >
              Fecha de nacimiento
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Calendar className="w-4 h-4" />
              </div>
              <input
                id="admin-edit-birthdate"
                type="date"
                max={maxDate}
                value={birthDate}
                onChange={(e) => {
                  setBirthDate(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#00537A]/20 focus:border-[#00537A] outline-none transition-all text-slate-800 text-sm disabled:opacity-60"
              />
            </div>
          </div>

          {/* Botones de acción */}
          <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              id="btn-cancel-edit-user"
              onClick={() => {
                if (!submitInFlightRef.current) onClose();
              }}
              disabled={isSubmitting}
              className="w-full sm:w-auto px-5 py-2.5 rounded-full text-xs sm:text-sm font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 transition-colors disabled:opacity-50 cursor-pointer text-center"
            >
              Cancelar
            </button>

            <button
              type="submit"
              id="btn-submit-edit-user"
              disabled={isSubmitting}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full text-xs sm:text-sm font-bold text-white bg-[#00537A] hover:bg-[#004262] shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Guardando cambios...</span>
                </>
              ) : (
                <>
                  <Pencil className="w-4 h-4" />
                  <span>Guardar cambios</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
