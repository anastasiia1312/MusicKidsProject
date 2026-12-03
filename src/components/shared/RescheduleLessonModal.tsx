import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarClock,
  Clock,
  Info,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { Lesson } from '../../types/lesson';
import type { MonthlyBooking } from '../../types/monthlyBooking';
import {
  parseLessonTimestampMs,
  formatDateInBuenosAires,
  formatTimeInBuenosAires,
} from '../../utils/meetValidation';
import {
  RESCHEDULE_FIXED_DURATION_MINUTES,
  RESCHEDULE_INFO_MESSAGE,
  RESCHEDULE_NO_SLOTS_MESSAGE,
  buildRescheduleLessonPayload,
  loadAvailableRescheduleSlots,
  parseRescheduleLessonError,
  rescheduleLesson,
  type AvailableRescheduleSlotOption,
  type RescheduleDateGroup,
  type RescheduleLessonResponse,
} from '../../services/rescheduleLessonService';

const MONTH_NAMES_SPANISH = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function formatMonthLabel(monthStr: string): string {
  const parts = monthStr.split('-');
  if (parts.length !== 2) return monthStr;
  const year = parts[0];
  const monthIdx = parseInt(parts[1], 10) - 1;
  if (monthIdx >= 0 && monthIdx < 12) {
    return `${MONTH_NAMES_SPANISH[monthIdx]} ${year}`;
  }
  return monthStr;
}

export interface RescheduleLessonModalProps {
  isOpen: boolean;
  lesson: Lesson | null;
  linkedBooking?: MonthlyBooking | null;
  knownOtherLessons?: Lesson[];
  onClose: () => void;
  onRescheduled: (response: RescheduleLessonResponse) => Promise<void> | void;
  onRefreshData?: () => Promise<void> | void;
}

export const RescheduleLessonModal: React.FC<RescheduleLessonModalProps> = ({
  isOpen,
  lesson,
  linkedBooking = null,
  knownOtherLessons = [],
  onClose,
  onRescheduled,
  onRefreshData,
}) => {
  // Capturar expectedOldDateMs al abrir el modal y conservarlo durante toda la operación
  const [capturedExpectedOldDateMs, setCapturedExpectedOldDateMs] = useState<number | null>(null);
  const [allowedMonthStr, setAllowedMonthStr] = useState<string>('');
  const [dateGroups, setDateGroups] = useState<RescheduleDateGroup[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedOption, setSelectedOption] = useState<AvailableRescheduleSlotOption | null>(null);

  const [loadingAvailability, setLoadingAvailability] = useState<boolean>(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [requiresReopen, setRequiresReopen] = useState<boolean>(false);

  const loadRequestIdRef = useRef<number>(0);
  const submitInFlightRef = useRef<boolean>(false);

  const fetchAvailability = async (targetLesson: Lesson, expectedOldDateMs: number) => {
    const requestId = ++loadRequestIdRef.current;
    setLoadingAvailability(true);
    setAvailabilityError(null);

    try {
      const result = await loadAvailableRescheduleSlots({
        lesson: targetLesson,
        expectedOldDateMs,
        linkedBooking,
        knownOtherLessons,
      });

      if (requestId !== loadRequestIdRef.current) return;

      setAllowedMonthStr(result.allowedMonthStr);
      setDateGroups(result.dateGroups);

      if (result.dateGroups.length > 0) {
        setSelectedDate((prevDate) => {
          const stillExists = result.dateGroups.some((g) => g.date === prevDate);
          return stillExists ? prevDate : result.dateGroups[0].date;
        });
      } else {
        setSelectedDate('');
      }
      setSelectedOption(null);
    } catch (err: any) {
      if (requestId !== loadRequestIdRef.current) return;
      console.warn('Error al cargar horarios disponibles para reprogramación:', err);
      setDateGroups([]);
      setSelectedDate('');
      setSelectedOption(null);
      setAvailabilityError(
        'No pudimos consultar la disponibilidad del profesor en este momento. Intentá recargar los horarios.'
      );
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoadingAvailability(false);
      }
    }
  };

  // Inicializar estado y capturar expectedOldDateMs únicamente al abrir el modal para una clase
  useEffect(() => {
    if (!isOpen || !lesson) {
      setCapturedExpectedOldDateMs(null);
      setDateGroups([]);
      setSelectedDate('');
      setSelectedOption(null);
      setAvailabilityError(null);
      setSubmitError(null);
      setRequiresReopen(false);
      setIsSubmitting(false);
      submitInFlightRef.current = false;
      return;
    }

    const parsedMs = parseLessonTimestampMs(lesson.date);
    setCapturedExpectedOldDateMs(parsedMs);
    setSubmitError(null);
    setRequiresReopen(false);
    setSelectedOption(null);
    setIsSubmitting(false);
    submitInFlightRef.current = false;

    if (parsedMs !== null) {
      fetchAvailability(lesson, parsedMs);
    } else {
      setAvailabilityError('No se pudo determinar la fecha actual de la clase.');
    }
  }, [isOpen, lesson?.id]);

  // Cerrar con Escape si no está enviando
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitInFlightRef.current) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const activeDateGroup = useMemo(() => {
    if (!selectedDate) return null;
    return dateGroups.find((g) => g.date === selectedDate) || null;
  }, [dateGroups, selectedDate]);

  if (!isOpen || !lesson) return null;

  const displayDateMs = capturedExpectedOldDateMs ?? parseLessonTimestampMs(lesson.date);
  const currentFormattedDate =
    displayDateMs !== null ? formatDateInBuenosAires(displayDateMs) : '--/--/----';
  const currentStartTime =
    displayDateMs !== null ? formatTimeInBuenosAires(displayDateMs) : '--:--';
  const currentEndTime =
    displayDateMs !== null
      ? formatTimeInBuenosAires(displayDateMs + RESCHEDULE_FIXED_DURATION_MINUTES * 60 * 1000)
      : '--:--';

  const handleConfirmReschedule = async () => {
    if (submitInFlightRef.current || isSubmitting || requiresReopen) {
      return;
    }

    if (!selectedOption) {
      setSubmitError('Seleccioná una fecha y un horario disponible antes de confirmar.');
      return;
    }

    if (capturedExpectedOldDateMs === null) {
      setSubmitError('No se pudo validar el horario actual de la clase. Volvé e intentá nuevamente.');
      return;
    }

    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const payload = buildRescheduleLessonPayload({
        lessonId: lesson.id,
        selectedOption,
        expectedOldDateMs: capturedExpectedOldDateMs,
      });

      const response = await rescheduleLesson(payload);

      submitInFlightRef.current = false;
      setIsSubmitting(false);
      await onRescheduled(response);
    } catch (err: any) {
      const parsed = parseRescheduleLessonError(err);
      setSubmitError(parsed.message);
      setSelectedOption(null);

      if (parsed.requiresReopen) {
        setRequiresReopen(true);
      }

      if (parsed.shouldRefreshLessons && onRefreshData) {
        try {
          await onRefreshData();
        } catch {
          // Mantener el mensaje de error principal visible
        }
      }

      if (parsed.shouldReloadAvailability && !parsed.requiresReopen) {
        await fetchAvailability(lesson, capturedExpectedOldDateMs);
      }

      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const canConfirm =
    !loadingAvailability &&
    !isSubmitting &&
    !requiresReopen &&
    Boolean(selectedOption) &&
    capturedExpectedOldDateMs !== null;

  return (
    <div
      id="reschedule-lesson-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reschedule-lesson-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div className="mk-panel-card relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white shadow-2xl border border-slate-100 space-y-4">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={() => {
            if (!submitInFlightRef.current) {
              onClose();
            }
          }}
          className="mk-icon-btn absolute top-4 right-4 inline-flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50 cursor-pointer"
          aria-label="Cerrar ventana de reprogramación"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Encabezado */}
        <div className="space-y-1.5 pr-8">
          <div className="w-11 h-11 rounded-xl bg-[#DDF1F8] text-[#00537A] flex items-center justify-center">
            <CalendarClock className="w-5 h-5" />
          </div>
          <h3
            id="reschedule-lesson-modal-title"
            className="font-parkinsans mk-title-section font-bold text-slate-900"
            style={{ fontFamily: "'Parkinsans', sans-serif" }}
          >
            Reprogramar clase
          </h3>
          {allowedMonthStr && (
            <p
              className="font-siemreap mk-text-secondary text-slate-500"
              style={{ fontFamily: "'Siemreap', sans-serif" }}
            >
              Horarios libres dentro de {formatMonthLabel(allowedMonthStr)} (hora de Buenos Aires)
            </p>
          )}
        </div>

        {/* Información actual de la clase */}
        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Horario actual
          </div>
          <div className="flex justify-between gap-3 py-1 border-b border-slate-200">
            <span className="text-slate-500 font-semibold">Clase:</span>
            <strong className="text-slate-900 text-right">{lesson.title}</strong>
          </div>
          <div className="flex justify-between gap-3 py-1 border-b border-slate-200">
            <span className="text-slate-500 font-semibold">Fecha actual:</span>
            <strong className="text-slate-900">{currentFormattedDate}</strong>
          </div>
          <div className="flex justify-between gap-3 py-1 border-b border-slate-200">
            <span className="text-slate-500 font-semibold">Horario actual:</span>
            <strong className="text-slate-900">
              {currentStartTime} - {currentEndTime} hs
            </strong>
          </div>
          <div className="flex justify-between gap-3 pt-1">
            <span className="text-slate-500 font-semibold">Duración:</span>
            <strong className="text-slate-900">45 minutos</strong>
          </div>
        </div>

        {/* Selección de nuevo horario */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800">
              Seleccioná el nuevo horario disponible
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              Duración fija: 45 minutos
            </span>
          </div>

          {loadingAvailability ? (
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col items-center justify-center gap-2 text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-[#00537A]" />
              <span className="text-xs font-medium">
                Consultando horarios disponibles del profesor...
              </span>
            </div>
          ) : availabilityError ? (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-2.5">
              <div className="flex items-start gap-2 font-semibold">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{availabilityError}</span>
              </div>
              {capturedExpectedOldDateMs !== null && (
                <button
                  type="button"
                  onClick={() => fetchAvailability(lesson, capturedExpectedOldDateMs)}
                  className="mk-btn-compact bg-white text-rose-700 border border-rose-200 hover:bg-rose-100/60 rounded-xl font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Recargar horarios</span>
                </button>
              )}
            </div>
          ) : dateGroups.length === 0 ? (
            <div
              id="reschedule-empty-state"
              className="p-5 rounded-2xl bg-slate-50 border border-slate-200 text-center space-y-1.5"
            >
              <Calendar className="w-5 h-5 text-slate-400 mx-auto" />
              <p className="text-xs sm:text-sm font-semibold text-slate-700">
                {RESCHEDULE_NO_SLOTS_MESSAGE}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Fecha disponible */}
              <div className="space-y-1.5">
                <label
                  htmlFor="reschedule-date-select"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Fecha disponible
                </label>
                <select
                  id="reschedule-date-select"
                  value={selectedDate}
                  disabled={isSubmitting || requiresReopen}
                  onChange={(e) => {
                    setSelectedDate(e.target.value);
                    setSelectedOption(null);
                    setSubmitError(null);
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 focus:border-[#00537A] focus:outline-none focus:ring-2 focus:ring-[#00537A]/20 disabled:bg-slate-100 disabled:text-slate-400"
                >
                  {dateGroups.map((group) => (
                    <option key={group.date} value={group.date}>
                      {group.formattedDate} ({group.slots.length}{' '}
                      {group.slots.length === 1 ? 'horario' : 'horarios'})
                    </option>
                  ))}
                </select>
              </div>

              {/* Horario disponible del profesor */}
              {activeDateGroup && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-slate-700">
                    Horario disponible del profesor
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {activeDateGroup.slots.map((opt) => {
                      const isSelected = selectedOption?.key === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={isSubmitting || requiresReopen}
                          onClick={() => {
                            setSelectedOption(opt);
                            setSubmitError(null);
                          }}
                          className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex flex-col items-center justify-center gap-0.5 ${
                            isSelected
                              ? 'bg-[#00537A] text-white border-[#00537A] shadow-sm'
                              : 'bg-white text-slate-800 border-slate-200 hover:border-[#00537A]/50 hover:bg-[#E8F3F8]/60'
                          }`}
                        >
                          <span>
                            {opt.startTime} - {opt.endTime}
                          </span>
                          <span
                            className={`text-[10px] font-semibold ${
                              isSelected ? 'text-white/85' : 'text-slate-500'
                            }`}
                          >
                            45 min
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Mensaje informativo obligatorio */}
        <div className="p-3.5 rounded-2xl bg-[#E8F3F8]/70 border border-[#00537A]/15 text-xs text-[#00537A] flex items-start gap-2">
          <Info className="w-4 h-4 text-[#00537A] shrink-0 mt-0.5" />
          <span className="font-medium leading-relaxed">{RESCHEDULE_INFO_MESSAGE}</span>
        </div>

        {/* Error de confirmación */}
        {submitError && (
          <div
            id="reschedule-submit-error"
            role="alert"
            className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{submitError}</span>
          </div>
        )}

        {/* Acciones: Volver y Confirmar reprogramación */}
        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
          <button
            id="btn-reschedule-back"
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!submitInFlightRef.current) {
                onClose();
              }
            }}
            className="mk-btn rounded-full font-bold text-slate-600 hover:text-slate-800 hover:bg-slate-100 transition-colors disabled:opacity-50 cursor-pointer text-center"
          >
            Volver
          </button>

          <button
            id="btn-reschedule-confirm"
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirmReschedule}
            className="mk-btn rounded-full font-bold text-white bg-[#00537A] hover:bg-[#004262] active:scale-95 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Confirmando...</span>
              </>
            ) : (
              <>
                <CalendarClock className="w-4 h-4 shrink-0" />
                <span>Confirmar reprogramación</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
