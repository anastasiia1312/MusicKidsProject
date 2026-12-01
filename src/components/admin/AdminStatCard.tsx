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
}) => {
  return (
    <div className="mk-stat-card bg-white shadow-xs border border-slate-100 flex items-center justify-between gap-3 hover:shadow-sm transition-shadow">
      <div className="space-y-0.5 min-w-0">
        <p className="text-[12px] font-semibold text-slate-500 uppercase tracking-wider font-parkinsans truncate">
          {label}
        </p>
        <h3
          id={valueId}
          className={`text-2xl sm:text-[28px] leading-tight font-extrabold font-parkinsans ${valueColorClass}`}
          style={{ fontFamily: "'Parkinsans', sans-serif" }}
        >
          {isLoading ? (
            <span className="inline-block w-10 h-7 bg-slate-100 rounded-lg animate-pulse" />
          ) : (
            value
          )}
        </h3>
      </div>
      <div
        className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${iconBgClass} ${iconColorClass}`}
      >
        {icon}
      </div>
    </div>
  );
};
