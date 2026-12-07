import React from 'react';

interface AdminStatCardProps {
  label: string;
  value: number;
  valueId?: string;
  isLoading?: boolean;
  valueColorClass: string;
  iconBgClass: string;
  iconColorClass: string;
  icon: React.ReactNode;
  className?: string;
}

export const AdminStatCard: React.FC<AdminStatCardProps> = ({
  label,
  value,
  valueId,
  isLoading = false,
  valueColorClass,
  iconBgClass,
  iconColorClass,
  icon,
  className = '',
}) => {
  return (
    <div
      className={`mk-stat-card !p-3 sm:!p-4 lg:!p-5 bg-white shadow-xs border border-slate-100 flex items-center justify-between gap-2 sm:gap-3 hover:shadow-sm transition-shadow min-w-0 ${className}`}
    >
      <div className="space-y-0.5 min-w-0">
        <p className="text-[11px] sm:text-[12px] leading-snug font-semibold text-slate-500 uppercase tracking-wide lg:tracking-wider font-parkinsans break-words lg:truncate">
          {label}
        </p>
        <h3
          id={valueId}
          className={`text-xl sm:text-2xl lg:text-[28px] leading-tight font-extrabold font-parkinsans tabular-nums ${valueColorClass}`}
          style={{ fontFamily: "'Parkinsans', sans-serif" }}
        >
          {isLoading ? (
            <span className="inline-block w-10 h-6 sm:h-7 bg-slate-100 rounded-lg animate-pulse" />
          ) : (
            value
          )}
        </h3>
      </div>
      <div
        className={`w-9 h-9 sm:w-10 sm:h-10 lg:w-11 lg:h-11 rounded-xl flex items-center justify-center shrink-0 ${iconBgClass} ${iconColorClass}`}
      >
        {icon}
      </div>
    </div>
  );
};
