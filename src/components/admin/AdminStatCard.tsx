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
    <div className="bg-white rounded-[24px] p-5 sm:p-6 shadow-xs border border-slate-100 flex items-center justify-between gap-3 hover:shadow-sm transition-shadow">
      <div className="space-y-1 min-w-0">
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider font-parkinsans">
          {label}
        </p>
        <h3
          id={valueId}
          className={`text-3xl sm:text-4xl font-extrabold font-parkinsans ${valueColorClass}`}
          style={{ fontFamily: "'Parkinsans', sans-serif" }}
        >
          {isLoading ? (
            <span className="inline-block w-12 h-9 bg-slate-100 rounded-lg animate-pulse" />
          ) : (
            value
          )}
        </h3>
      </div>
      <div
        className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 ${iconBgClass} ${iconColorClass}`}
      >
        {icon}
      </div>
    </div>
  );
};
