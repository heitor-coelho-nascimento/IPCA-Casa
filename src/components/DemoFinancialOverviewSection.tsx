import React, { useMemo, useState } from 'react';
import type { DemoEnvironmentDataset, DemoFinancialMovement } from '../config/demoEnvironments';
import { formatIsoDateBR } from '../utils/dates';
import { DEMO_LOCKED_TOOLTIP } from '../services/demoPermissions';

export interface DemoFinancialOverviewSectionProps {
  demoEnvironment: DemoEnvironmentDataset;
  onChangeDemoProfile: () => void;
  onGoToPlans: () => void;
  onBlockedWrite: (actionLabel: string) => void;
}

function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatSignedBRL(value: number): string {
  const abs = Math.abs(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  if (value > 0) return `+ ${abs}`;
  if (value < 0) return `- ${abs}`;
  return abs;
}

export const DemoFinancialOverviewSection: React.FC<DemoFinancialOverviewSectionProps> = ({
  demoEnvironment,
  onChangeDemoProfile,
  onGoToPlans,
  onBlockedWrite,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'settled' | 'pending'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'receita' | 'despesa'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMovement, setSelectedMovement] = useState<DemoFinancialMovement | null>(null);

  const { meta, financialSummary: fs } = demoEnvironment;

  const filterMovement = (item: DemoFinancialMovement): boolean => {
    if (statusFilter === 'settled' && item.status === 'Pendente') return false;
    if (statusFilter === 'pending' && item.status !== 'Pendente') return false;
    if (typeFilter !== 'all' && item.type !== typeFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.description.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      (item.counterparty || '').toLowerCase().includes(q)
    );
  };

  const filteredRevenues = useMemo(
    () => demoEnvironment.revenues.filter(filterMovement),
    [demoEnvironment.revenues, statusFilter, typeFilter, searchQuery]
  );

  const filteredExpenses = useMemo(
    () => demoEnvironment.expenses.filter(filterMovement),
    [demoEnvironment.expenses, statusFilter, typeFilter, searchQuery]
  );

  const maxEvolutionValue = useMemo(() => {
    let max = 1;
    for (const pt of demoEnvironment.cashFlowEvolution) {
      max = Math.max(max, pt.revenues, pt.expenses, pt.closingBalance);
    }
    return max;
  }, [demoEnvironment.cashFlowEvolution]);

  const profileEmoji =
    demoEnvironment.key === 'pessoal' ? '🏡' : demoEnvironment.key === 'negocios' ? '🏢' : '🎓';

  return (
    <section
      aria-label={`Painel financeiro demonstrativo — ${meta.cardTitle}`}
      className="flex flex-col gap-6"
    >
      {/* Identity & Actions Card */}
      <div className="bg-[#ffffff] rounded-2xl border border-[#dce9ff] p-4 sm:p-6 shadow-[0_6px_24px_-16px_rgba(11,28,48,0.16)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-[#eff4ff] border border-[#dce9ff] flex items-center justify-center text-2xl shrink-0">
            {profileEmoji}
          </div>
          <div className="flex flex-col gap-1 min-w-0">
            <div className="text-[11px] font-mono uppercase tracking-wider font-bold text-[#006a61] break-words">
              {meta.environmentHeaderLabel} · {meta.referencePeriod}
            </div>
            <h2 className="text-lg sm:text-2xl font-extrabold text-[#0b1c30] tracking-tight leading-tight break-words">
              {meta.entityName}
            </h2>
            <p className="text-xs sm:text-sm text-[#45464d] break-words">
              {meta.activitySubtitle} · {meta.salaryLabel}:{' '}
              <strong className="font-mono text-[#0b1c30]">{formatBRL(meta.salaryAmount)}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            disabled
            aria-disabled="true"
            title={DEMO_LOCKED_TOOLTIP}
            className="min-h-[40px] sm:h-9 px-3.5 rounded-lg bg-[#eff4ff] text-[#76777d] opacity-60 text-xs font-semibold flex items-center gap-1.5 cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">lock</span>
            <span>Nova movimentação</span>
          </button>
          <button
            type="button"
            onClick={onChangeDemoProfile}
            className="min-h-[40px] sm:h-9 px-3.5 rounded-lg bg-[#ffffff] border border-[#c6c6cd] hover:border-[#0b1c30] text-[#0b1c30] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">swap_horiz</span>
            <span>Trocar perfil demonstrativo</span>
          </button>
          <button
            type="button"
            onClick={onGoToPlans}
            className="min-h-[40px] sm:h-9 px-4 rounded-lg bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-xs font-semibold transition-colors cursor-pointer"
          >
            Conhecer planos
          </button>
        </div>
      </div>

      {/* Primary KPI Grid — Exact Balances & Cash Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5 sm:gap-4">
        <div className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-4 flex flex-col justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#76777d]">
            Saldo inicial
          </span>
          <span className="text-xl font-mono font-bold text-[#0b1c30]">
            {formatBRL(fs.initialBalance)}
          </span>
          <span className="text-[11px] text-[#45464d]">Início de {meta.referencePeriod}</span>
        </div>

        <div className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-4 flex flex-col justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#006a61]">
            Receitas recebidas
          </span>
          <span className="text-xl font-mono font-bold text-[#006a61]">
            {formatBRL(fs.receivedRevenue)}
          </span>
          <span className="text-[11px] text-[#45464d]">
            Previsto: <strong className="font-mono">{formatBRL(fs.expectedRevenue)}</strong> · Pendente:{' '}
            <strong className="font-mono">{formatBRL(fs.pendingRevenue)}</strong>
          </span>
        </div>

        <div className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-4 flex flex-col justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#ba1a1a]">
            Despesas pagas
          </span>
          <span className="text-xl font-mono font-bold text-[#ba1a1a]">
            {formatBRL(fs.paidExpenses)}
          </span>
          <span className="text-[11px] text-[#45464d]">
            Previsto: <strong className="font-mono">{formatBRL(fs.expectedExpenses)}</strong> · Pendente:{' '}
            <strong className="font-mono">{formatBRL(fs.pendingExpenses)}</strong>
          </span>
        </div>

        <div className="bg-[#0b1c30] text-[#ffffff] rounded-xl p-4 flex flex-col justify-between gap-2 shadow-sm">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#86f2e4]">
            Saldo atual
          </span>
          <span className="text-xl font-mono font-extrabold text-[#ffffff]">
            {formatBRL(fs.currentBalance)}
          </span>
          <span className="text-[11px] text-[#dce9ff]">
            Inicial + Recebido − Pago
          </span>
        </div>

        <div className="bg-[#ffffff] rounded-xl border-2 border-[#006a61]/30 p-4 flex flex-col justify-between gap-2 w-[157.672px]">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#006a61] font-bold">
            Saldo projetado
          </span>
          <span className="text-xl font-mono font-extrabold text-[#006a61]">
            {formatBRL(fs.projectedBalance)}
          </span>
          <span className="text-[11px] text-[#45464d]">
            Considerando +{formatBRL(fs.pendingRevenue)} e −{formatBRL(fs.pendingExpenses)}
          </span>
        </div>

        <div className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-4 flex flex-col justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#497cff]">
            {demoEnvironment.key === 'negocios'
              ? 'Resultado DRE (Competência)'
              : demoEnvironment.key === 'estudante'
                ? 'Economia no mês'
                : 'Sobra mensal realizada'}
          </span>
          <span className="text-xl font-mono font-bold text-[#0b1c30]">
            {demoEnvironment.key === 'negocios' && demoEnvironment.dre
              ? formatBRL(demoEnvironment.dre.operatingResultAccrual)
              : formatBRL(fs.monthlyCashResult)}
          </span>
          <span className="text-[11px] text-[#45464d]">
            {demoEnvironment.key === 'negocios' && demoEnvironment.dre
              ? `Margem operacional: ${demoEnvironment.dre.operatingMarginPercent.toFixed(2).replace('.', ',')}%`
              : `${fs.savingsRateOnReceivedPercent.toFixed(1).replace('.', ',')}% da receita recebida`}
          </span>
        </div>
      </div>

      {/* Read-Only Interactive Filter Bar */}
      <div className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-mono font-semibold text-[#45464d] mr-1">Filtrar:</span>
          {(
            [
              { id: 'all', label: 'Todos os status' },
              { id: 'settled', label: 'Recebidos / Pagos' },
              { id: 'pending', label: 'Pendentes' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setStatusFilter(opt.id)}
              className={`min-h-[38px] sm:h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                statusFilter === opt.id
                  ? 'bg-[#0b1c30] text-[#ffffff]'
                  : 'bg-[#eff4ff] text-[#45464d] hover:text-[#0b1c30]'
              }`}
            >
              {opt.label}
            </button>
          ))}

          <span className="hidden sm:inline text-[#dce9ff] mx-1">|</span>

          {(
            [
              { id: 'all', label: 'Receitas e Despesas' },
              { id: 'receita', label: 'Somente Receitas' },
              { id: 'despesa', label: 'Somente Despesas' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTypeFilter(opt.id)}
              className={`min-h-[38px] sm:h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                typeFilter === opt.id
                  ? 'bg-[#006a61] text-[#ffffff]'
                  : 'bg-[#f8f9ff] border border-[#eff4ff] text-[#45464d] hover:text-[#0b1c30]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-64">
          <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px] text-[#76777d]">
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar movimentação ou categoria..."
            aria-label="Buscar movimentação demonstrativa"
            className="w-full h-10 sm:h-8 pl-8 pr-8 rounded-lg bg-[#f8f9ff] border border-[#dce9ff] text-xs text-[#0b1c30] placeholder:text-[#76777d] focus:outline-none focus:border-[#006a61]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Limpar busca demonstrativa"
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-[#76777d] hover:text-[#0b1c30] cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          )}
        </div>
      </div>

      {/* Revenues & Expenses Tables */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Revenues Table */}
        {(typeFilter === 'all' || typeFilter === 'receita') && (
          <div className="bg-[#ffffff] rounded-2xl border border-[#eff4ff] overflow-hidden flex flex-col">
            <div className="px-4 sm:px-5 py-4 border-b border-[#eff4ff] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0b1c30]">
                  {demoEnvironment.key === 'negocios'
                    ? 'Receitas e Contas a Receber'
                    : 'Receitas do Mês'}
                </h3>
                <p className="text-xs text-[#45464d]">
                  Previsto: <strong className="font-mono">{formatBRL(fs.expectedRevenue)}</strong> · Recebido:{' '}
                  <strong className="font-mono text-[#006a61]">{formatBRL(fs.receivedRevenue)}</strong> · Pendente:{' '}
                  <strong className="font-mono text-[#b45309]">{formatBRL(fs.pendingRevenue)}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                title={DEMO_LOCKED_TOOLTIP}
                className="min-h-[38px] sm:h-8 px-3 rounded-lg bg-[#eff4ff] text-[#76777d] opacity-60 text-[11px] font-semibold inline-flex items-center gap-1 cursor-not-allowed shrink-0"
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">lock</span>
                <span>+ Receita</span>
              </button>
            </div>

            <div className="overflow-x-auto scroll-touch-x">
              <table className="w-full min-w-[540px] text-left border-collapse">
                <thead>
                  <tr className="bg-[#f8f9ff] text-[11px] font-mono uppercase tracking-wider text-[#76777d] border-b border-[#eff4ff]">
                    <th className="py-2.5 px-4">Descrição</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Valor</th>
                    <th className="py-2.5 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eff4ff] text-sm">
                  {filteredRevenues.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 px-4 text-center text-xs text-[#76777d]">
                        Nenhuma receita encontrada para o filtro atual.
                      </td>
                    </tr>
                  ) : (
                    filteredRevenues.map((rev) => (
                      <tr
                        key={rev.id}
                        onClick={() => setSelectedMovement(rev)}
                        className="hover:bg-[#f8f9ff] transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#0b1c30]">{rev.description}</div>
                          <div className="text-[11px] text-[#76777d]">
                            {rev.category} · {formatIsoDateBR(rev.dueDate)}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`text-xs font-mono font-semibold ${
                              rev.status === 'Recebido' ? 'text-[#006a61]' : 'text-[#b45309]'
                            }`}
                          >
                            {rev.status === 'Recebido' ? '● Recebido' : '○ Pendente'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-[#006a61] whitespace-nowrap">
                          {formatBRL(rev.amount)}
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedMovement(rev)}
                              title="Consultar detalhes"
                              aria-label={`Consultar detalhes de ${rev.description}`}
                              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-md flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[16px]">visibility</span>
                            </button>
                            <button
                              type="button"
                              disabled
                              aria-disabled="true"
                              title={DEMO_LOCKED_TOOLTIP}
                              aria-label={`Edição bloqueada: ${rev.description}`}
                              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-md flex items-center justify-center text-[#76777d] opacity-50 cursor-not-allowed"
                            >
                              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">lock</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Expenses Table */}
        {(typeFilter === 'all' || typeFilter === 'despesa') && (
          <div className="bg-[#ffffff] rounded-2xl border border-[#eff4ff] overflow-hidden flex flex-col">
            <div className="px-4 sm:px-5 py-4 border-b border-[#eff4ff] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0b1c30]">
                  {demoEnvironment.key === 'negocios'
                    ? 'Despesas e Contas a Pagar'
                    : 'Despesas do Mês'}
                </h3>
                <p className="text-xs text-[#45464d]">
                  Previsto: <strong className="font-mono">{formatBRL(fs.expectedExpenses)}</strong> · Pago:{' '}
                  <strong className="font-mono text-[#0b1c30]">{formatBRL(fs.paidExpenses)}</strong> · Pendente:{' '}
                  <strong className="font-mono text-[#b45309]">{formatBRL(fs.pendingExpenses)}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                title={DEMO_LOCKED_TOOLTIP}
                className="min-h-[38px] sm:h-8 px-3 rounded-lg bg-[#eff4ff] text-[#76777d] opacity-60 text-[11px] font-semibold inline-flex items-center gap-1 cursor-not-allowed shrink-0"
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">lock</span>
                <span>+ Despesa</span>
              </button>
            </div>

            <div className="overflow-x-auto scroll-touch-x">
              <table className="w-full min-w-[540px] text-left border-collapse">
                <thead>
                  <tr className="bg-[#f8f9ff] text-[11px] font-mono uppercase tracking-wider text-[#76777d] border-b border-[#eff4ff]">
                    <th className="py-2.5 px-4">Descrição</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Valor</th>
                    <th className="py-2.5 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eff4ff] text-sm">
                  {filteredExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 px-4 text-center text-xs text-[#76777d]">
                        Nenhuma despesa encontrada para o filtro atual.
                      </td>
                    </tr>
                  ) : (
                    filteredExpenses.map((exp) => (
                      <tr
                        key={exp.id}
                        onClick={() => setSelectedMovement(exp)}
                        className="hover:bg-[#f8f9ff] transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#0b1c30]">{exp.description}</div>
                          <div className="text-[11px] text-[#76777d]">
                            {exp.category} · {formatIsoDateBR(exp.dueDate)}
                          </div>
                          {exp.classificationNote && (
                            <div className="text-[11px] text-[#006a61] mt-0.5">
                              {exp.classificationNote}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`text-xs font-mono font-semibold ${
                              exp.status === 'Pago' ? 'text-[#0b1c30]' : 'text-[#b45309]'
                            }`}
                          >
                            {exp.status === 'Pago' ? '● Pago' : '○ Pendente'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-[#ba1a1a] whitespace-nowrap">
                          {formatBRL(exp.amount)}
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedMovement(exp)}
                              title="Consultar detalhes"
                              aria-label={`Consultar detalhes de ${exp.description}`}
                              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-md flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[16px]">visibility</span>
                            </button>
                            <button
                              type="button"
                              disabled
                              aria-disabled="true"
                              title={DEMO_LOCKED_TOOLTIP}
                              aria-label={`Exclusão bloqueada: ${exp.description}`}
                              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-md flex items-center justify-center text-[#76777d] opacity-50 cursor-not-allowed"
                            >
                              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">lock</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Selected Movement Detail Drawer/Panel (Read-only consultation) */}
      {selectedMovement && (
        <div className="bg-[#f8f9ff] border border-[#dce9ff] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <div className="text-[11px] font-mono uppercase tracking-wider text-[#006a61] font-bold">
              Detalhes da movimentação (somente leitura)
            </div>
            <div className="text-sm font-bold text-[#0b1c30]">
              {selectedMovement.description} — {formatBRL(selectedMovement.amount)} ({selectedMovement.status})
            </div>
            <div className="text-xs text-[#45464d]">
              Categoria: {selectedMovement.category} · Vencimento/Data:{' '}
              {formatIsoDateBR(selectedMovement.dueDate)}
              {selectedMovement.counterparty ? ` · Origem/Destino: ${selectedMovement.counterparty}` : ''}
            </div>
            {selectedMovement.classificationNote && (
              <div className="text-xs text-[#006a61] font-medium">
                {selectedMovement.classificationNote}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled
              aria-disabled="true"
              title={DEMO_LOCKED_TOOLTIP}
              className="h-8 px-3 rounded-lg bg-[#ffffff] border border-[#dce9ff] text-xs font-semibold text-[#76777d] opacity-60 inline-flex items-center gap-1 cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">lock</span>
              <span>Editar lançamento</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedMovement(null)}
              className="h-8 px-3 rounded-lg bg-[#0b1c30] text-[#ffffff] text-xs font-semibold cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* Charts Section: Cash Flow Evolution + Category Expense Distribution */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Chart 1: Financial Evolution / Cash Flow */}
        <div className="bg-[#ffffff] rounded-2xl border border-[#eff4ff] p-4 sm:p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-[#0b1c30]">
                {demoEnvironment.key === 'negocios'
                  ? 'Evolução do Fluxo de Caixa'
                  : 'Evolução Financeira Mensal'}
              </h3>
              <p className="text-xs text-[#45464d]">
                Receitas, despesas e saldo final até {meta.referencePeriod} (realizado e projetado)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-[#45464d]">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#006a61] inline-block" /> Receitas
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#ba1a1a]/80 inline-block" /> Despesas
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#497cff] inline-block" /> Saldo
              </span>
            </div>
          </div>

          <div className="overflow-x-auto scroll-touch-x pb-1">
            <div className="grid grid-cols-5 gap-3 sm:gap-4 items-end h-52 min-w-[420px] pt-4 pb-2 border-b border-[#eff4ff]">
              {demoEnvironment.cashFlowEvolution.map((pt) => {
                const revH = Math.max(8, Math.round((pt.revenues / maxEvolutionValue) * 140));
                const expH = Math.max(8, Math.round((pt.expenses / maxEvolutionValue) * 140));
                const balH = Math.max(8, Math.round((Math.max(0, pt.closingBalance) / maxEvolutionValue) * 140));

                return (
                  <div key={pt.monthCode} className="flex flex-col items-center gap-2 h-full justify-end">
                    <div className="flex items-end gap-1.5 h-[148px]">
                      <div
                        title={`Receitas (${pt.label}): ${formatBRL(pt.revenues)}`}
                        style={{ height: `${revH}px` }}
                        className="w-3 sm:w-4 rounded-t-md bg-[#006a61]"
                      />
                      <div
                        title={`Despesas (${pt.label}): ${formatBRL(pt.expenses)}`}
                        style={{ height: `${expH}px` }}
                        className="w-3 sm:w-4 rounded-t-md bg-[#ba1a1a]/80"
                      />
                      <div
                        title={`Saldo (${pt.label}): ${formatBRL(pt.closingBalance)}`}
                        style={{ height: `${balH}px` }}
                        className="w-3 sm:w-4 rounded-t-md bg-[#497cff]"
                      />
                    </div>
                    <div className="text-center">
                      <div className="text-[11px] font-mono font-semibold text-[#0b1c30] leading-tight whitespace-nowrap">
                        {pt.label}
                      </div>
                      <div className="text-[10px] font-mono text-[#006a61] whitespace-nowrap">
                        {formatBRL(pt.closingBalance)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Chart 2: Category Expense Distribution */}
        <div className="bg-[#ffffff] rounded-2xl border border-[#eff4ff] p-4 sm:p-6 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-[#0b1c30]">
                Distribuição de Despesas por Categoria
              </h3>
              <p className="text-xs text-[#45464d]">
                Total previsto no mês: <strong className="font-mono">{formatBRL(fs.expectedExpenses)}</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {demoEnvironment.categoryDistribution.map((cat) => (
              <div key={cat.category} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-semibold text-[#0b1c30] truncate">{cat.category}</span>
                  <span className="font-mono text-[#45464d] shrink-0">
                    <strong className="text-[#0b1c30]">{formatBRL(cat.amount)}</strong> (
                    {cat.sharePercent.toFixed(1).replace('.', ',')}%)
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-[#eff4ff] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.max(3, cat.sharePercent)}%`,
                      backgroundColor: cat.color,
                    }}
                  />
                </div>
                {cat.pendingAmount > 0 && (
                  <div className="text-[10px] font-mono text-[#b45309]">
                    Inclui {formatBRL(cat.pendingAmount)} pendente no mês
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Business-Specific Modules: Clients + Accrual DRE */}
      {demoEnvironment.key === 'negocios' && demoEnvironment.clients && demoEnvironment.dre && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Clients Card */}
          <div className="xl:col-span-5 bg-[#ffffff] rounded-2xl border border-[#eff4ff] p-4 sm:p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#0b1c30]">Carteira de Clientes</h3>
                <p className="text-xs text-[#45464d]">
                  Faturamento da competência: {formatBRL(demoEnvironment.dre.grossRevenueAccrual)}
                </p>
              </div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                title={DEMO_LOCKED_TOOLTIP}
                className="min-h-[38px] sm:h-8 px-3 rounded-lg bg-[#eff4ff] text-xs font-semibold text-[#76777d] opacity-60 inline-flex items-center gap-1 cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">lock</span>
                <span>+ Cliente</span>
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {demoEnvironment.clients.map((client) => (
                <div
                  key={client.id}
                  className="p-3.5 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#0b1c30] break-words">{client.name}</div>
                    <div className="text-xs text-[#45464d]">{client.serviceType}</div>
                    <div className="text-[11px] font-mono text-[#76777d] mt-0.5">
                      Vencimento: {formatIsoDateBR(client.dueDate)}
                    </div>
                  </div>
                  <div className="sm:text-right shrink-0">
                    <div className="font-mono font-bold text-sm text-[#0b1c30]">
                      {formatBRL(client.contractedAmount)}
                    </div>
                    <div
                      className={`text-[11px] font-mono font-semibold ${
                        client.status === 'Recebido' ? 'text-[#006a61]' : 'text-[#b45309]'
                      }`}
                    >
                      {client.status === 'Recebido' ? '● Recebido' : '○ A Receber'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Accrual DRE Card */}
          <div className="xl:col-span-7 bg-[#ffffff] rounded-2xl border border-[#dce9ff] p-4 sm:p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#eff4ff] pb-3">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-wider font-bold text-[#006a61]">
                  {demoEnvironment.dre.regimeLabel}
                </div>
                <h3 className="text-base font-bold text-[#0b1c30] mt-0.5">
                  DRE Simplificada — {demoEnvironment.dre.periodLabel}
                </h3>
              </div>
              <div className="text-right">
                <div className="text-[11px] font-mono text-[#76777d]">Resultado Operacional</div>
                <div className="text-lg font-mono font-extrabold text-[#006a61]">
                  {formatBRL(demoEnvironment.dre.operatingResultAccrual)}
                </div>
              </div>
            </div>

            <div className="divide-y divide-[#eff4ff] text-xs sm:text-sm">
              {demoEnvironment.dre.lines.map((line) => (
                <div
                  key={line.label}
                  className={`py-2.5 flex items-start justify-between gap-4 ${
                    line.kind === 'subtotal' ? 'bg-[#f8f9ff] px-3 rounded-lg font-bold' : ''
                  }`}
                >
                  <div>
                    <div className="text-[#0b1c30]">{line.label}</div>
                    {line.note && <div className="text-[11px] text-[#45464d]">{line.note}</div>}
                  </div>
                  <div
                    className={`font-mono shrink-0 ${
                      line.kind === 'revenue' || line.kind === 'subtotal'
                        ? 'text-[#006a61] font-bold'
                        : 'text-[#ba1a1a] font-semibold'
                    }`}
                  >
                    {formatSignedBRL(line.amount)}
                  </div>
                </div>
              ))}
            </div>

            {/* Conciliation: DRE vs Bank Cash */}
            <div className="rounded-xl bg-[#f8f9ff] border border-[#eff4ff] p-4 flex flex-col gap-2">
              <div className="text-xs font-bold text-[#0b1c30]">
                Conciliação: Resultado da DRE vs. Saldo em Caixa
              </div>
              <p className="text-xs text-[#45464d] leading-relaxed">
                {demoEnvironment.dre.cashBalanceComparisonNote}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 pt-2 border-t border-[#eff4ff] text-[11px] font-mono">
                {demoEnvironment.dre.reconciliation.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-2">
                    <span className="text-[#45464d]">{row.label}</span>
                    <span className="font-bold text-[#0b1c30]">{formatSignedBRL(row.amount)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Goals Module (Pessoal / Familiar & Estudante) */}
      {demoEnvironment.key !== 'negocios' && demoEnvironment.goals.length > 0 && (
        <div className="bg-[#ffffff] rounded-2xl border border-[#eff4ff] p-5 sm:p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-[#0b1c30]">
                {demoEnvironment.key === 'estudante'
                  ? 'Economias e Metas Financeiras Estudantis'
                  : 'Economias e Planejamento Familiar'}
              </h3>
              <p className="text-xs text-[#45464d]">
                Metas exibidas apenas como referência demonstrativa — não alteram os totais fixos do mês.
              </p>
            </div>
            <button
              type="button"
              disabled
              aria-disabled="true"
              title={DEMO_LOCKED_TOOLTIP}
              className="h-8 px-3 rounded-lg bg-[#eff4ff] text-xs font-semibold text-[#76777d] opacity-60 inline-flex items-center gap-1 cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">lock</span>
              <span>+ Nova meta</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {demoEnvironment.goals.map((goal) => {
              const pct = Math.min(
                100,
                Math.round((goal.currentReferenceAmount / Math.max(1, goal.targetAmount)) * 100)
              );
              return (
                <div
                  key={goal.id}
                  className="p-4 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="text-[11px] font-mono text-[#006a61] font-semibold">
                      {goal.targetDateLabel}
                    </div>
                    <div className="text-sm font-bold text-[#0b1c30] mt-0.5">{goal.title}</div>
                    <p className="text-xs text-[#45464d] mt-1 leading-relaxed">{goal.note}</p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-[#45464d]">Meta: {formatBRL(goal.targetAmount)}</span>
                      <span className="font-bold text-[#006a61]">{pct}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[#dce9ff] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#006a61]"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Discrete Conversion Banner */}
      <div className="rounded-2xl bg-[#131b2e] text-[#ffffff] p-4 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="text-sm sm:text-base font-bold text-[#ffffff]">
            Agora imagine ter esse controle sobre suas próprias finanças.
          </div>
          <p className="text-xs sm:text-sm text-[#dce9ff]">
            Tenha acesso completo ao IPCA Minha Casa e organize sua vida financeira com segurança na nuvem.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToPlans}
          className="min-h-[44px] w-full md:w-auto px-5 rounded-xl bg-[#86f2e4] hover:bg-[#ffffff] text-[#0b1c30] text-xs sm:text-sm font-bold shrink-0 transition-colors cursor-pointer"
        >
          Conhecer planos
        </button>
      </div>
    </section>
  );
};
