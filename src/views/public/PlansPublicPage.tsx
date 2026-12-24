import React from 'react';
import { PlansShowcaseSection } from '../../components/PlansShowcaseSection';
import { BillingPlanId } from '../../types';

interface PlansPublicPageProps {
  onSelectPlan: (planId: BillingPlanId) => void;
  onEnterDemo: () => void;
  onNavigate: (path: string) => void;
  activePlanId?: BillingPlanId | null;
}

export const PlansPublicPage: React.FC<PlansPublicPageProps> = ({
  onSelectPlan,
  onEnterDemo,
  onNavigate,
  activePlanId = null,
}) => {
  return (
    <main className="flex-1 px-4 sm:px-6 lg:px-16 py-8 sm:py-12 max-w-[1340px] mx-auto w-full flex flex-col gap-8 sm:gap-10">
      <div className="flex flex-col gap-3 max-w-3xl">
        <div className="inline-flex items-center gap-2 self-start text-[#006a61] font-mono text-xs font-bold uppercase tracking-wider">
          <span className="w-2 h-2 rounded-full bg-[#006a61]" aria-hidden="true" />
          <span>Assinaturas IPCA-Casa</span>
        </div>
        <h1 className="text-[clamp(1.75rem,5vw,2.5rem)] font-extrabold text-[#0b1c30] tracking-tight leading-tight">
          Planos e Condições Comerciais do IPCA-Casa
        </h1>
        <p className="text-sm sm:text-base text-[#45464d] leading-relaxed">
          Veja exatamente quanto você paga por mês, os meios de pagamento suportados, as regras de renovação e cancelamento e como o processamento seguro via gateway Asaas libera o acesso completo ao seu painel.
        </p>
      </div>

      <PlansShowcaseSection
        onSelectPlan={onSelectPlan}
        onEnterDemo={onEnterDemo}
        activePlanId={activePlanId}
      />

      <section className="bg-[#ffffff] rounded-2xl p-5 sm:p-6 border border-[#eff4ff] shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-bold text-[#0b1c30]">
            Quer entender como calculamos sua inflação antes de assinar?
          </h2>
          <p className="text-xs text-[#45464d] mt-1">
            Consulte nossa metodologia oficial ou teste a calculadora com dados demonstrativos em /demo.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row flex-wrap gap-3 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => onNavigate('/metodologia')}
            className="min-h-[44px] sm:min-h-0 px-4 py-2.5 sm:py-2 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-semibold cursor-pointer"
          >
            Ver Metodologia (Laspeyres)
          </button>
          <button
            type="button"
            onClick={onEnterDemo}
            className="min-h-[44px] sm:min-h-0 px-4 py-2.5 sm:py-2 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
          >
            Explorar Demonstração
          </button>
        </div>
      </section>
    </main>
  );
};
