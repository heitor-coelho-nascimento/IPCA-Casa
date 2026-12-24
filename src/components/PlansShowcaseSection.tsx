import React from 'react';
import {
  ANNUAL_VS_MONTHLY_COMPARISON,
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
  PAYMENT_METHOD_LABELS,
  PLAN_INCLUDED_FEATURES,
  formatBRL,
} from '../config/billing';
import type { BillingPlanId } from '../types';

interface PlansShowcaseSectionProps {
  onSelectPlan: (planId: BillingPlanId) => void;
  onEnterDemo?: () => void;
  activePlanId?: BillingPlanId | null;
}

export const PlansShowcaseSection: React.FC<PlansShowcaseSectionProps> = ({
  onSelectPlan,
  onEnterDemo,
  activePlanId = null,
}) => {
  const monthly = COMMERCIAL_PLANS.monthly;
  const annual = COMMERCIAL_PLANS.annual;

  return (
    <section
      id="planos"
      aria-labelledby="planos-titulo"
      className="w-full flex flex-col gap-8 pt-8 border-t border-[#eff4ff]"
    >
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="max-w-2xl">
          <span className="font-mono text-xs font-bold uppercase tracking-wider text-[#006a61]">
            Planos e Contratação Transparente
          </span>
          <h2 id="planos-titulo" className="text-2xl sm:text-3xl font-bold text-[#0b1c30] mt-1">
            Escolha como acompanhar o custo de vida real da sua casa ou negócio
          </h2>
          <p className="text-sm text-[#45464d] mt-2 leading-relaxed">
            Ambos os planos liberam o painel completo com cálculo personalizado de inflação (Laspeyres), comparação ao vivo com o IBGE/SIDRA, impacto salarial em Reais e governança LGPD. A diferença está apenas na duração do compromisso e no valor da mensalidade.
          </p>
        </div>

        {onEnterDemo && (
          <button
            type="button"
            onClick={onEnterDemo}
            className="self-start lg:self-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-semibold transition-colors flex items-center gap-2 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px] text-[#006a61]" aria-hidden="true">
              science
            </span>
            <span>Explorar Demonstração Antes (/demo)</span>
          </button>
        )}
      </div>

      {/* Cards Comparativos de Planos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 items-stretch">
        {/* Plano Mensal */}
        <article
          className={`bg-[#ffffff] rounded-3xl p-5 sm:p-8 border shadow-sm flex flex-col justify-between gap-6 ${
            activePlanId === 'monthly' ? 'border-2 border-[#497cff]' : 'border-[#dce9ff]'
          }`}
        >
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#eff4ff]">
              <div className="min-w-0">
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#45464d]">
                  Flexibilidade Total
                </span>
                <h3 className="text-xl font-bold text-[#0b1c30] mt-0.5">{monthly.name}</h3>
                <p className="text-xs text-[#45464d] mt-1">{monthly.tagline}</p>
              </div>
              {activePlanId === 'monthly' && (
                <span className="px-2.5 py-1 rounded bg-[#dce9ff] text-[#0b1c30] font-mono text-[10px] font-bold uppercase shrink-0">
                  Plano Atual
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-3xl sm:text-4xl font-extrabold font-mono text-[#0b1c30] tabular-nums">
                {formatBRL(monthly.monthlyPrice)}
              </span>
              <span className="text-sm font-mono text-[#45464d]">/mês</span>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-2 text-xs text-[#45464d]">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="text-[#76777d]">Cobrança:</span>
                <span className="font-semibold text-[#0b1c30]">Mensal recorrente</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="text-[#76777d]">Fidelidade:</span>
                <span className="font-semibold text-[#006a61]">Sem permanência mínima</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="text-[#76777d]">Custo em 12 meses:</span>
                <span className="font-mono font-semibold text-[#0b1c30] tabular-nums">
                  12 × {formatBRL(monthly.monthlyPrice)} = {formatBRL(monthly.annualEquivalentCost)}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#76777d]">
                Meios de Pagamento Aceitos
              </span>
              <div className="flex flex-wrap gap-2">
                {monthly.allowedBillingTypes.map((method) => (
                  <span
                    key={method}
                    className="px-2.5 py-1 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-medium"
                  >
                    {PAYMENT_METHOD_LABELS[method]}
                  </span>
                ))}
              </div>
            </div>

            <div className="text-xs text-[#45464d] leading-relaxed space-y-1.5 border-t border-[#eff4ff] pt-4">
              <p>
                <strong className="text-[#0b1c30]">Renovação e cancelamento:</strong>{' '}
                {monthly.cancellationPolicy}
              </p>
              <p className="text-[11px] text-[#76777d]">
                Tolerância em caso de vencimento: {OVERDUE_GRACE_PERIOD_DAYS} dias corridos após a data de vencimento antes da suspensão do acesso.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onSelectPlan('monthly')}
            className="w-full h-12 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] border border-[#c6c6cd] text-sm font-mono font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Assinar Plano Mensal</span>
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              arrow_forward
            </span>
          </button>
        </article>

        {/* Plano Anual */}
        <article
          className={`bg-[#ffffff] rounded-3xl p-5 sm:p-8 border-2 shadow-lg flex flex-col justify-between gap-6 ${
            activePlanId === 'annual' ? 'border-[#006a61]' : 'border-[#0b1c30]'
          }`}
        >
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#eff4ff]">
              <div className="min-w-0">
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#006a61]">
                  Melhor Custo-Benefício • Economia de R$ 120,00/ano
                </span>
                <h3 className="text-xl font-bold text-[#0b1c30] mt-0.5">{annual.name}</h3>
                <p className="text-xs text-[#45464d] mt-1">{annual.tagline}</p>
              </div>
              <span className="px-2.5 py-1 rounded bg-[#0b1c30] text-[#ffffff] font-mono text-[10px] font-bold uppercase shrink-0">
                12 Meses
              </span>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-3xl sm:text-4xl font-extrabold font-mono text-[#006a61] tabular-nums">
                  {formatBRL(annual.monthlyPrice)}
                </span>
                <span className="text-sm font-mono text-[#45464d]">/mês por 12 meses</span>
              </div>
              <p className="text-xs font-mono text-[#0b1c30] font-semibold">
                Compromisso total de {formatBRL(annual.totalCommitment || 358.8)} em 12 cobranças mensais recorrentes
              </p>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#86f2e4]/15 border border-[#006a61]/25 flex flex-col gap-2 text-xs text-[#0b1c30]">
              <p className="leading-relaxed">
                <strong>Transparência sobre a cobrança:</strong> o valor de{' '}
                <strong>{formatBRL(annual.monthlyPrice)}</strong> corresponde a cada mensalidade paga mês a mês durante o compromisso de 12 meses (não é pagamento único à vista e não renova automaticamente por outros 12 meses sem sua nova aprovação).
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#76777d]">
                Meios de Pagamento no Plano Anual
              </span>
              <div className="flex flex-wrap gap-2">
                {annual.allowedBillingTypes.map((method) => (
                  <span
                    key={method}
                    className="px-2.5 py-1 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-medium"
                  >
                    {PAYMENT_METHOD_LABELS[method]}
                  </span>
                ))}
              </div>
              {annual.debitCardSupportedNote && (
                <p className="text-[11px] text-[#76777d] leading-relaxed">
                  {annual.debitCardSupportedNote}
                </p>
              )}
            </div>

            <div className="text-xs text-[#45464d] leading-relaxed space-y-1.5 border-t border-[#eff4ff] pt-4">
              <p>
                <strong className="text-[#0b1c30]">Renovação:</strong> {annual.renewalPolicy}
              </p>
              <p>
                <strong className="text-[#0b1c30]">Rescisão e multa:</strong>{' '}
                {annual.cancellationPolicy}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onSelectPlan('annual')}
            className="w-full h-12 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-sm font-mono font-bold transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Assinar Plano Anual</span>
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              arrow_forward
            </span>
          </button>
        </article>
      </div>

      {/* Comparativo Objetivo + O que está incluído */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-stretch">
        <div className="lg:col-span-5 bg-[#ffffff] rounded-2xl p-5 sm:p-6 border border-[#eff4ff] shadow-sm flex flex-col justify-between gap-4">
          <div>
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#497cff]">
              Comparativo Financeiro em 12 Meses
            </span>
            <h3 className="text-base font-bold text-[#0b1c30] mt-1">
              Quanto você economiza no Plano Anual
            </h3>
          </div>

          <div className="flex flex-col divide-y divide-[#eff4ff] text-xs">
            {ANNUAL_VS_MONTHLY_COMPARISON.map((row) => (
              <div
                key={row.description}
                className={`py-3 flex items-center justify-between gap-3 ${
                  row.highlight
                    ? 'font-bold text-[#006a61]'
                    : row.isTotal
                      ? 'font-bold text-[#0b1c30]'
                      : 'text-[#45464d]'
                }`}
              >
                <span className="min-w-0">{row.description}</span>
                <span
                  className={`font-mono text-sm tabular-nums shrink-0 ${
                    row.highlight ? 'text-[#006a61]' : 'text-[#0b1c30]'
                  }`}
                >
                  {row.prefix ? `${row.prefix} ${formatBRL(row.amount)}` : formatBRL(row.amount)}
                </span>
              </div>
            ))}
          </div>

          <p className="text-[11px] text-[#76777d] leading-relaxed">
            Sem período gratuito de teste ou promoções fictícias. Para conhecer a interface sem custo antes de assinar, acesse o ambiente didático em <strong className="text-[#0b1c30]">/demo</strong>.
          </p>
        </div>

        <div className="lg:col-span-7 bg-[#ffffff] rounded-2xl p-5 sm:p-6 border border-[#eff4ff] shadow-sm flex flex-col gap-4">
          <div>
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#006a61]">
              Acesso Integral em Qualquer Plano
            </span>
            <h3 className="text-base font-bold text-[#0b1c30] mt-1">
              Recursos inclusos na sua assinatura
            </h3>
          </div>

          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[#45464d]">
            {PLAN_INCLUDED_FEATURES.map((feat) => (
              <li key={feat} className="flex items-start gap-2">
                <span
                  className="material-symbols-outlined text-[16px] text-[#006a61] shrink-0 mt-0.5"
                  aria-hidden="true"
                >
                  check_circle
                </span>
                <span className="leading-relaxed">{feat}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
};
