import React, { useEffect } from 'react';

export interface DemoReadOnlyModalProps {
  isOpen: boolean;
  attemptedAction?: string | null;
  onClose: () => void;
  onExplorePlans: () => void;
}

export const DemoReadOnlyModal: React.FC<DemoReadOnlyModalProps> = ({
  isOpen,
  attemptedAction,
  onClose,
  onExplorePlans,
}) => {
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-readonly-modal-title"
      className="fixed inset-0 z-50 bg-[#0b1c30]/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#ffffff] rounded-2xl border border-[#dce9ff] shadow-2xl p-5 sm:p-6 flex flex-col gap-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-[#eff4ff] border border-[#dce9ff] text-[#006a61] flex items-center justify-center text-xl shrink-0">
              🔒
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-mono uppercase tracking-wider font-bold text-[#006a61]">
                Ambiente de Demonstração
              </div>
              <h2
                id="demo-readonly-modal-title"
                className="text-base sm:text-lg font-bold text-[#0b1c30] leading-snug"
              >
                Alterações bloqueadas no modo demo
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar aviso"
            className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <div className="bg-[#f8f9ff] border border-[#eff4ff] rounded-xl p-4 flex flex-col gap-2">
          <p className="text-sm text-[#0b1c30] leading-relaxed font-medium">
            Este é um ambiente de demonstração. Para gerenciar suas próprias finanças, conheça nossos planos.
          </p>
          {attemptedAction && (
            <p className="text-xs text-[#45464d] leading-relaxed">
              Ação solicitada: <span className="font-semibold text-[#0b1c30]">{attemptedAction}</span>. Na demonstração, todos os dados são fixos e protegidos contra edição ou exclusão.
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] sm:h-10 px-4 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-sm font-semibold transition-colors cursor-pointer"
          >
            Continuar explorando
          </button>
          <button
            type="button"
            onClick={onExplorePlans}
            className="min-h-[44px] sm:h-10 px-5 rounded-xl bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-sm font-semibold transition-colors shadow-xs cursor-pointer"
          >
            Conhecer planos
          </button>
        </div>
      </div>
    </div>
  );
};
