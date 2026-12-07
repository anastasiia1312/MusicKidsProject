import React from 'react';
import { ChevronRight, Clock, Repeat } from 'lucide-react';
import type { DisplayCalendarSlot } from '../../pages/teacher/TeacherAvailability';
import { calculateEndTime } from '../../services/recurringScheduleService';

interface AvailabilitySlotCardProps {
  slot: DisplayCalendarSlot;
  onClick: () => void;
  variant?: 'compact' | 'mobile-row';
}

/**
 * Tarjeta del calendario semanal para el profesor.
 * - variant="compact" (por defecto, escritorio >= lg): muestra únicamente hora de inicio y estado.
 * - variant="mobile-row" (móvil < lg): fila horizontal compacta con rango horario inicio-fin,
 *   estado con los mismos colores existentes, información relevante y acceso directo al modal de detalles.
 */
export const AvailabilitySlotCard: React.FC<AvailabilitySlotCardProps> = ({
  slot,
  onClick,
  variant = 'compact',
}) => {
  const isBooked = slot.status === 'booked';
  const isBlocked = slot.status === 'blocked';

  let containerClasses =
    'w-full flex flex-col items-center justify-center text-center rounded-xl py-2 px-1.5 sm:px-2 transition-all cursor-pointer border select-none focus:outline-none focus:ring-2 focus:ring-[#00537A]/30 ';
  let mobileRowClasses =
    'w-full min-h-[60px] flex items-center justify-between gap-3 text-left rounded-2xl px-3.5 py-3 transition-all cursor-pointer border select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00537A]/40 active:scale-[0.99] ';
  let statusBadgeClasses = 'text-[10px] font-bold px-2 py-0.5 rounded-md inline-block text-center leading-tight ';
  let statusLabel = 'Disponible';

  if (isBooked) {
    statusLabel = 'Reservado';
    containerClasses +=
      'bg-indigo-50/50 border-indigo-200/80 hover:bg-indigo-50 hover:border-indigo-300 shadow-2xs';
    mobileRowClasses +=
      'bg-indigo-50/50 border-indigo-200/80 hover:bg-indigo-50 hover:border-indigo-300 shadow-2xs';
    statusBadgeClasses += 'bg-indigo-100 text-indigo-800 border border-indigo-200/90';
  } else if (isBlocked) {
    statusLabel = 'Bloqueado';
    containerClasses +=
      'bg-amber-50/50 border-dashed border-amber-300 hover:bg-amber-50 hover:border-amber-400 shadow-2xs';
    mobileRowClasses +=
      'bg-amber-50/50 border-dashed border-amber-300 hover:bg-amber-50 hover:border-amber-400 shadow-2xs';
    statusBadgeClasses += 'bg-amber-100 text-amber-900 border border-amber-200/90';
  } else {
    // Disponible
    statusLabel = 'Disponible';
    containerClasses +=
      'bg-white border-slate-200/90 hover:bg-[#F0F7FA]/40 hover:border-[#00537A]/40 hover:shadow-2xs';
    mobileRowClasses +=
      'bg-white border-slate-200/90 hover:bg-[#F0F7FA]/40 hover:border-[#00537A]/40 shadow-2xs';
    statusBadgeClasses += 'bg-emerald-50 text-emerald-700 border border-emerald-200/80';
  }

  if (variant === 'mobile-row') {
    let endTime = '';
    try {
      endTime = calculateEndTime(slot.startTime, slot.duration);
    } catch {
      endTime = '';
    }

    const timeRangeLabel = endTime ? `${slot.startTime} – ${endTime}` : slot.startTime;
    const scheduleKindLabel = slot.sourceType === 'recurring' ? 'Semanal' : 'Extraordinario';

    let detailText = `${scheduleKindLabel} · ${slot.duration} min`;
    if (isBooked) {
      const studentLabel =
        slot.bookedStudentName || slot.bookedLesson?.studentName || 'Clase reservada';
      detailText = slot.bookedLessonTitle
        ? `${studentLabel} · ${slot.bookedLessonTitle}`
        : `${studentLabel} · ${scheduleKindLabel}`;
    } else if (isBlocked) {
      detailText = slot.blockedReason || 'Bloqueado solo esta fecha';
    }

    return (
      <button
        type="button"
        onClick={onClick}
        className={mobileRowClasses}
        title="Tocar para ver detalles y acciones del horario"
        aria-label={`Horario ${timeRangeLabel}, ${statusLabel}, ${detailText}`}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900 tracking-tight leading-snug">
            <Clock className="w-3.5 h-3.5 text-[#00537A] shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">{timeRangeLabel} hs</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-600 min-w-0">
            <Repeat className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
            <span className="truncate">{detailText}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-[11px] px-2.5 py-1 rounded-full ${statusBadgeClasses}`}>
            {statusLabel}
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={containerClasses}
      title="Clic para ver detalles del horario"
      aria-label={`Horario ${slot.startTime}, ${statusLabel}`}
    >
      <span className="text-xs sm:text-sm font-extrabold text-slate-900 tracking-tight leading-snug">
        {slot.startTime}
      </span>

      <span className={`mt-1.5 ${statusBadgeClasses}`}>
        {statusLabel}
      </span>
    </button>
  );
};
