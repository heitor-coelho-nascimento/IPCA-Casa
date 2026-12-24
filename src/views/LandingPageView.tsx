import React, { useState } from 'react';
import { PlansShowcaseSection } from '../components/PlansShowcaseSection';
import { LANDING_FAQS } from '../config/seo';
import { trackCalculateImpact } from '../services/analytics';
import { BillingPlanId } from '../types';

interface LandingPageViewProps {
  onSelectPlan: (planId: BillingPlanId) => void;
  onOpenLogin: () => void;
  onEnterDemo: () => void;
  onNavigate: (path: string) => void;
  activePlanId?: BillingPlanId | null;
}

export const LandingPageView: React.FC<LandingPageViewProps> = ({
  onSelectPlan,
  onOpenLogin,
  onEnterDemo,
  onNavigate,
  activePlanId = null,
}) => {
  const [simSpend, setSimSpend] = useState<number>(4500);
  const [simInflation, setSimInflation] = useState<number>(5.8);

  const monthlyLoss = (simSpend * simInflation) / 100;
  const annualLoss = monthlyLoss * 12;

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  const scrollToPlans = () => {
    const el = document.getElementById('planos');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    } else {
      onNavigate('/planos');
    }
  };

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 lg:px-16 py-8 sm:py-12 max-w-[1340px] mx-auto w-full gap-10 sm:gap-14 lg:gap-16">
      {/* Hero Section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 sm:gap-12 items-center w-full">
        <div className="lg:col-span-7 flex flex-col gap-5 sm:gap-6 text-left min-w-0">
          <div className="inline-flex items-center gap-2 self-start text-[#006a61] font-mono text-xs font-bold uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-[#006a61] shrink-0" aria-hidden="true" />
            <span>Para Famílias, Pequenos Negócios e Estudantes</span>
          </div>

          <h1 className="text-[clamp(1.85rem,5.5vw,3.75rem)] font-extrabold text-[#0b1c30] tracking-tight leading-[1.1]">
            Descubra quanto a inflação pesa no seu orçamento em{' '}
            <span className="underline decoration-[#497cff] decoration-4 underline-offset-8">
              Reais (R$)
            </span>
            , no que você realmente compra.
          </h1>

          <p className="text-sm sm:text-base text-[#45464d] leading-relaxed max-w-xl">
            O índice divulgado nos jornais mede uma média nacional que raramente reflete suas contas. O{' '}
            <strong>IPCA-Casa</strong> registra os itens e insumos que você paga no dia a dia, compara a variação dos preços ao longo dos meses com o IPCA oficial do IBGE e traduz tudo em impacto real no seu bolso.
          </p>

          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 pt-2">
            <button
              type="button"
              onClick={scrollToPlans}
              className="h-12 px-7 rounded-xl bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-sm font-mono font-semibold transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Quero Assinar</span>
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                arrow_forward
              </span>
            </button>

            <button
              type="button"
              onClick={onEnterDemo}
              className="h-12 px-6 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-sm font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer border border-[#dce9ff]"
            >
              <span className="material-symbols-outlined text-[18px] text-[#006a61]" aria-hidden="true">
                science
              </span>
              <span>Explorar Demonstração</span>
            </button>

            <button
              type="button"
              onClick={onOpenLogin}
              className="h-12 px-5 rounded-xl bg-[#ffffff] hover:bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer border border-[#c6c6cd]"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                login
              </span>
              <span>Já sou Assinante</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs text-[#76777d] font-mono pt-4 border-t border-[#eff4ff]">
            <span className="flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-[#006a61]" aria-hidden="true">
                check_circle
              </span>
              Sem senha bancária ou open finance
            </span>
            <span className="flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-[#006a61]" aria-hidden="true">
                check_circle
              </span>
              Dados oficiais IBGE / SIDRA ao vivo
            </span>
            <span className="flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-[#006a61]" aria-hidden="true">
                check_circle
              </span>
              Checkout seguro via Asaas
            </span>
          </div>
        </div>

        {/* Right Column: Interactive Live Mini-Simulator */}
        <div className="lg:col-span-5 bg-[#ffffff] rounded-3xl p-4 sm:p-6 lg:p-7 shadow-xl border border-[#eff4ff] flex flex-col gap-5 sm:gap-6 relative min-w-0">
          <div className="flex items-center justify-between pb-3 border-b border-[#eff4ff]">
            <div>
              <span className="text-xs font-mono font-bold text-[#006a61] uppercase tracking-wider block">
                Simulação Rápida em Tempo Real
              </span>
              <h2 className="text-lg font-bold text-[#0b1c30] mt-0.5">
                Teste seu Impacto em Reais
              </h2>
            </div>
            <span className="material-symbols-outlined text-[#497cff] text-[24px]" aria-hidden="true">
              payments
            </span>
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="hero-sim-spend" className="font-semibold text-[#0b1c30]">
                  Seus Gastos Mensais:
                </label>
                <span className="font-mono font-bold text-sm text-[#0b1c30] tabular-nums">
                  R$ {simSpend.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <input
                id="hero-sim-spend"
                type="range"
                min="1500"
                max="20000"
                step="250"
                value={simSpend}
                onChange={(e) => {
                  setSimSpend(parseFloat(e.target.value));
                  trackCalculateImpact('hero-simulator', 'hero-simulator');
                }}
                className="accent-[#000000] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] font-mono text-[#76777d]">
                <span>R$ 1.500</span>
                <span>R$ 10.000</span>
                <span>R$ 20.000</span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="hero-sim-inflation" className="font-semibold text-[#0b1c30]">
                  Taxa de Inflação Simulada:
                </label>
                <span className="font-mono font-bold text-sm text-[#ba1a1a] tabular-nums">
                  +{simInflation.toFixed(1)}%
                </span>
              </div>
              <input
                id="hero-sim-inflation"
                type="range"
                min="2"
                max="15"
                step="0.2"
                value={simInflation}
                onChange={(e) => {
                  setSimInflation(parseFloat(e.target.value));
                  trackCalculateImpact('hero-simulator', 'hero-simulator');
                }}
                className="accent-[#ba1a1a] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] font-mono text-[#76777d]">
                <span>2.0%</span>
                <span>Cenário de teste</span>
                <span>15.0%</span>
              </div>
            </div>
          </div>

          <div className="p-4 bg-[#eff4ff] rounded-2xl flex flex-col gap-3 border border-[#e5eeff]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-xs text-[#45464d] font-medium">Impacto Mensal no Bolso:</span>
              <span className="text-xl sm:text-2xl font-bold font-mono text-[#ba1a1a] tabular-nums">
                -R$ {monthlyLoss.toFixed(2).replace('.', ',')}
                <span className="text-xs font-normal text-[#76777d]">/mês</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e5eeff] text-xs">
              <span className="text-[#45464d] font-medium">Corrosão em 12 Meses:</span>
              <span className="font-bold font-mono text-[#0b1c30] tabular-nums">
                -R$ {annualLoss.toFixed(2).replace('.', ',')}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onEnterDemo}
              className="h-11 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5"
            >
              <span>Ver Exemplo em /demo</span>
            </button>
            <button
              type="button"
              onClick={scrollToPlans}
              className="h-11 rounded-xl bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-all shadow-sm cursor-pointer flex items-center justify-center gap-1.5"
            >
              <span>Ver Planos</span>
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                arrow_downward
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* 3 Pillars Section */}
      <section aria-labelledby="pilares-titulo" className="w-full flex flex-col gap-6 pt-8 border-t border-[#eff4ff]">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 id="pilares-titulo" className="text-2xl font-bold text-[#0b1c30]">
              Como o IPCA-Casa organiza seus gastos e protege seu poder de compra
            </h2>
            <p className="text-sm text-[#45464d] mt-1">
              Perfis dedicados para famílias, pequenos negócios e estudantes com a mesma base matemática.
            </p>
          </div>
          <a
            href="/como-funciona"
            onClick={(e) => handleLinkClick(e, '/como-funciona')}
            className="text-xs font-mono font-semibold text-[#006a61] underline underline-offset-4 hover:text-[#0b1c30]"
          >
            Ver guia completo de uso →
          </a>
        </div>

        <div className="w-full grid grid-cols-1 md:grid-cols-3 gap-6">
          <article className="bg-[#ffffff] p-6 rounded-2xl border border-[#eff4ff] flex flex-col gap-3 shadow-sm">
            <div className="w-10 h-10 rounded-xl bg-[#ffdad6]/40 text-[#ba1a1a] flex items-center justify-center">
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                payments
              </span>
            </div>
            <h3 className="text-base font-bold text-[#0b1c30]">
              1. Impacto Real em Reais (R$)
            </h3>
            <p className="text-xs text-[#45464d] leading-relaxed">
              Mostra quantos Reais a mais sua rotina está custando por mês e quanto sua renda ou faturamento precisa crescer para não perder poder de compra.
            </p>
          </article>

          <article className="bg-[#ffffff] p-6 rounded-2xl border border-[#eff4ff] flex flex-col gap-3 shadow-sm">
            <div className="w-10 h-10 rounded-xl bg-[#eff4ff] text-[#006a61] flex items-center justify-center">
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                shopping_basket
              </span>
            </div>
            <h3 className="text-base font-bold text-[#0b1c30]">
              2. Sua Cesta e Histórico de Preços
            </h3>
            <p className="text-xs text-[#45464d] leading-relaxed">
              Registre mercados, insumos e contas recorrentes. O cálculo pondera exatamente o peso do que você compra, identificando os maiores vilões de aumento.
            </p>
          </article>

          <article className="bg-[#ffffff] p-6 rounded-2xl border border-[#eff4ff] flex flex-col gap-3 shadow-sm">
            <div className="w-10 h-10 rounded-xl bg-[#eff4ff] text-[#497cff] flex items-center justify-center">
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                public
              </span>
            </div>
            <h3 className="text-base font-bold text-[#0b1c30]">
              3. Comparação ao Vivo com o IBGE
            </h3>
            <p className="text-xs text-[#45464d] leading-relaxed">
              Integração direta com as séries oficiais do IBGE/SIDRA (Tabelas 1737 e 7060) para confrontar sua inflação real com a média nacional e regional.
            </p>
          </article>
        </div>
      </section>

      {/* Seção Comercial: Planos Mensal (R$ 39,90) e Anual (12 × R$ 29,90) */}
      <PlansShowcaseSection
        onSelectPlan={onSelectPlan}
        onEnterDemo={onEnterDemo}
        activePlanId={activePlanId}
      />

      {/* Comparative Visual + Internal Educational Cross-links */}
      <section
        aria-labelledby="comparativo-ibge-titulo"
        className="w-full bg-[#ffffff] rounded-3xl p-5 sm:p-6 lg:p-8 border border-[#eff4ff] shadow-sm grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-center"
      >
        <div className="lg:col-span-6 flex flex-col gap-4 min-w-0">
          <span className="font-mono text-xs font-bold uppercase tracking-wider text-[#497cff]">
            Transparência Metodológica
          </span>
          <h2 id="comparativo-ibge-titulo" className="text-xl sm:text-2xl font-bold text-[#0b1c30]">
            IPCA Oficial do IBGE vs. Inflação Percebida pela Família
          </h2>
          <p className="text-sm text-[#45464d] leading-relaxed">
            A média divulgada mensalmente pelo IBGE considera pesos fixos nacionais da Pesquisa de Orçamentos Familiares (POF). Já o IPCA-Casa pondera exatamente os itens que pesam no seu orçamento e mostra o reflexo direto no seu poder de compra.
          </p>
          <div className="flex flex-wrap gap-2.5 sm:gap-3 pt-1">
            <a
              href="/ipca-oficial"
              onClick={(e) => handleLinkClick(e, '/ipca-oficial')}
              className="min-h-[44px] inline-flex items-center px-4 py-2.5 rounded-xl bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-colors"
            >
              Ver IPCA Oficial do IBGE
            </a>
            <a
              href="/metodologia"
              onClick={(e) => handleLinkClick(e, '/metodologia')}
              className="min-h-[44px] inline-flex items-center px-4 py-2.5 rounded-xl bg-[#eff4ff] text-[#0b1c30] hover:bg-[#dce9ff] text-xs font-semibold transition-colors"
            >
              Conhecer Fórmulas (Laspeyres)
            </a>
            <a
              href="/privacidade"
              onClick={(e) => handleLinkClick(e, '/privacidade')}
              className="min-h-[44px] inline-flex items-center px-4 py-2.5 rounded-xl bg-[#f8f9ff] text-[#45464d] hover:bg-[#eff4ff] text-xs font-semibold transition-colors"
            >
              Privacidade & LGPD
            </a>
          </div>
        </div>

        <div className="lg:col-span-6">
          <picture>
            <img
              src="/assets/aistudio/image_7ff3e2de.png"
              alt="Metodologia comparativa: Por que a inflação da sua casa difere da média nacional — IPCA Oficial (IBGE) vs. IPCA da Família e impacto real no poder de compra"
              width={1024}
              height={559}
              loading="lazy"
              decoding="async"
              className="w-full h-auto rounded-2xl border border-[#eff4ff]"
            />
          </picture>
        </div>
      </section>

      {/* Public FAQ matching Schema.org FAQPage */}
      <section aria-labelledby="faq-titulo" className="w-full flex flex-col gap-6 pt-4">
        <div>
          <h2 id="faq-titulo" className="text-2xl font-bold text-[#0b1c30]">
            Perguntas Frequentes sobre Inflação Pessoal, Planos e IPCA-Casa
          </h2>
          <p className="text-sm text-[#45464d] mt-1">
            Esclarecimentos diretos sobre fontes oficiais do IBGE, cálculos, cobranças e proteção de dados.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {LANDING_FAQS.map((faq) => (
            <article
              key={faq.question}
              className="bg-[#ffffff] p-5 rounded-2xl border border-[#eff4ff] shadow-sm flex flex-col gap-2"
            >
              <h3 className="text-sm font-bold text-[#0b1c30]">{faq.question}</h3>
              <p className="text-xs text-[#45464d] leading-relaxed">{faq.answer}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
};
