import React from 'react';
import { ToastNotification } from '../types';

interface ToastProps {
  toasts: ToastNotification[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastProps> = ({ toasts, onDismiss }) => {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 right-4 sm:left-auto sm:right-5 sm:w-full sm:max-w-sm z-[60] flex flex-col gap-2 pointer-events-none"
    >
      {toasts.map((toast) => {
        const bgColors = {
          success: 'bg-[#006a61] text-[#ffffff] border-[#86f2e4]/40',
          error: 'bg-[#ba1a1a] text-[#ffffff] border-[#ffb4ab]/40',
          info: 'bg-[#0b1c30] text-[#ffffff] border-[#497cff]/40',
        };

        const icons = {
          success: 'check_circle',
          error: 'error',
          info: 'info',
        };

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-3 p-3.5 sm:p-4 rounded-xl shadow-xl border text-xs font-mono transition-all duration-300 animate-slide-up ${bgColors[toast.type]}`}
          >
            <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5" aria-hidden="true">
              {icons[toast.type]}
            </span>
            <div className="flex-1 min-w-0 leading-snug break-words">
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Fechar notificação"
              className="w-8 h-8 -mr-1.5 -mt-1 rounded-lg flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
            </button>
          </div>
        );
      })}
    </div>
  );
};
