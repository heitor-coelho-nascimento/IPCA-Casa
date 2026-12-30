import React, { useEffect, useState } from 'react';
import { BasketItem } from '../types';
import { getTodayIsoDate, isValidIsoDate } from '../utils/dates';
import { canWriteData } from '../services/demoPermissions';

interface QuickPriceModalProps {
  isOpen: boolean;
  onClose: () => void;
  items: BasketItem[];
  onUpdatePrice: (
    itemId: string,
    newPrice: number,
    referenceDate: string,
    note?: string
  ) => void | Promise<void>;
}

export const QuickPriceModal: React.FC<QuickPriceModalProps> = ({
  isOpen,
  onClose,
  items,
  onUpdatePrice,
}) => {
  const [selectedItemId, setSelectedItemId] = useState(items[0]?.id || '');
  const [newPrice, setNewPrice] = useState<number | ''>(items[0]?.currentPrice ?? '');
  const [referenceDate, setReferenceDate] = useState(() => getTodayIsoDate());
  const [note, setNote] = useState('Cupom fiscal recente / supermercado');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const target = items.find((i) => i.id === selectedItemId) || items[0];
    if (target) {
      setSelectedItemId(target.id);
      setNewPrice(target.currentPrice);
    } else {
      setSelectedItemId('');
      setNewPrice('');
    }
    setReferenceDate(getTodayIsoDate());
    setErrorMsg(null);
    setSaving(false);
  }, [isOpen, items]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, saving, onClose]);

  if (!isOpen || !canWriteData()) return null;

  const currentItem = items.find((i) => i.id === selectedItemId) || items[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWriteData() || saving) return;

    const numericPrice = newPrice === '' ? NaN : Number(newPrice);
    if (!currentItem || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      setErrorMsg('Informe um preço unitário válido maior que zero.');
      return;
    }
    if (!isValidIsoDate(referenceDate)) {
      setErrorMsg('Informe uma data de aferição válida.');
      return;
    }

    setErrorMsg(null);
    setSaving(true);
    try {
      await onUpdatePrice(currentItem.id, numericPrice, referenceDate, note.trim());
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível atualizar a cotação.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-price-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
      className="fixed inset-0 bg-[#213145]/40 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="bg-[#ffffff] rounded-2xl max-w-md w-full max-h-[90dvh] shadow-2xl flex flex-col overflow-hidden">
        <div className="p-4 sm:p-5 bg-[#eff4ff] flex items-center justify-between gap-2 border-b border-[#e5eeff]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-[22px] text-[#006a61] shrink-0">edit_calendar</span>
            <span id="quick-price-modal-title" className="font-bold text-base sm:text-lg text-[#0b1c30] truncate">
              Atualizar Preço Unitário
            </span>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Fechar atualização de preço"
            className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#dce9ff] cursor-pointer shrink-0 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 overflow-y-auto flex flex-col gap-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-[#ffdad6]/60 border border-[#ba1a1a]/30 text-xs font-mono text-[#ba1a1a]">
              {errorMsg}
            </div>
          )}

          {items.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#eff4ff] text-xs text-[#45464d] leading-relaxed">
              Cadastre ao menos um item em Minha Cesta Familiar antes de lançar uma atualização rápida de preço.
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <label className="font-mono text-xs font-semibold text-[#0b1c30] uppercase">
                  Produto ou Serviço
                </label>
                <select
                  value={selectedItemId}
                  onChange={(e) => {
                    setSelectedItemId(e.target.value);
                    const found = items.find((i) => i.id === e.target.value);
                    if (found) setNewPrice(found.currentPrice);
                  }}
                  className="h-10 px-3 bg-[#eff4ff] rounded-lg text-sm text-[#0b1c30] focus:outline-none"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} (Atual: R$ {it.currentPrice.toFixed(2).replace('.', ',')})
                    </option>
                  ))}
                </select>
              </div>

              {currentItem && (
                <div className="p-3 bg-[#eff4ff] rounded-xl text-xs flex flex-wrap justify-between gap-2">
                  <div>
                    <span className="text-[#45464d]">Preço Anterior:</span>
                    <span className="font-mono font-semibold text-[#0b1c30] ml-1">
                      R$ {currentItem.oldPrice.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#45464d]">Preço Cadastrado:</span>
                    <span className="font-mono font-semibold text-[#006a61] ml-1">
                      R$ {currentItem.currentPrice.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="font-mono text-xs font-semibold text-[#0b1c30] uppercase">
                  Novo Preço Registrado (R$) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={newPrice}
                  onChange={(e) => setNewPrice(e.target.value === '' ? '' : parseFloat(e.target.value))}
                  placeholder="0,00"
                  className="h-10 px-3 bg-[#eff4ff] rounded-lg text-sm font-mono font-semibold text-[#0b1c30] focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="font-mono text-xs font-semibold text-[#0b1c30] uppercase">
                  Data de Aferição
                </label>
                <input
                  type="date"
                  value={referenceDate}
                  onChange={(e) => setReferenceDate(e.target.value)}
                  className="h-10 px-3 bg-[#eff4ff] rounded-lg text-xs font-mono text-[#0b1c30] focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="font-mono text-xs font-semibold text-[#0b1c30] uppercase">
                  Origem da Leitura / Nota Fiscal
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Ex: Nota Fiscal Paulista, Cupom Supermercado..."
                  className="h-10 px-3 bg-[#eff4ff] rounded-lg text-xs text-[#0b1c30] focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg text-sm text-[#45464d] hover:bg-[#eff4ff] cursor-pointer"
            >
              Cancelar
            </button>
            {items.length > 0 && (
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] sm:min-h-0 px-5 py-2 rounded-lg bg-[#000000] text-[#ffffff] text-sm font-semibold hover:bg-[#213145] transition-colors cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Salvando...' : 'Salvar Cotação'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

