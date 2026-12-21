import React from 'react';
import {
  DemoProfileCardMeta,
  DemoProfileKey,
  getDemoProfileCards,
} from '../config/demoEnvironments';

export interface DemoProfileSelectorViewProps {
  onSelectProfile: (profileKey: DemoProfileKey) => void;
  onBackToHome: () => void;
  onGoToPlans: () => void;
  isSignedInUser?: boolean;
  onBackToUserPanel?: () => void;
}

function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function getCardEmoji(key: DemoProfileKey): string {
  if (key === 'pessoal') return '🏡';
  if (key === 'negocios') return '🏢';
  return '🎓';
}

function getCardHighlights(key: DemoProfileKey): string[] {
  if (key === 'pessoal') {
    return [
      'Família Oliveira — Dezembro de 2026',
      'Receitas, despesas essenciais, saldo atual e projetado',
      'Cesta familiar e comparação com o IPCA oficial do IBGE',
    ];
  }
  if (key === 'negocios') {
    return [
      'Horizonte Serviços e Gestão ME — Dezembro de 2026',
      'Contas a pagar e receber, clientes e fluxo de caixa',
      'DRE por regime de competência separada do saldo bancário',
    ];
  }
  return [
    'Lucas Martins — Dezembro de 2026',
    'Salário de estágio, gastos do dia a dia e saldo projetado',
    'Economias acumuladas e metas estudantis demonstrativas',
  ];
}

export const DemoProfileSelectorView: React.FC<DemoProfileSelectorViewProps> = ({
  onSelectProfile,
  onBackToHome,
  onGoToPlans,
  isSignedInUser = false,
  onBackToUserPanel,
}) => {
  const cards: readonly DemoProfileCardMeta[] = getDemoProfileCards();

  return (
    <div className="min-h-screen bg-[#f8f9ff] text-[#0b1c30] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-[#ffffff]/90 backdrop-blur-md border-b border-[#eff4ff]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBackToHome}
            className="flex items-center gap-3 text-left cursor-pointer group"
          >
            <div className="w-9 h-9 rounded-lg bg-[#0b1c30] text-[#ffffff] flex items-center justify-center shrink-0 shadow-xs">
              <span className="material-symbols-outlined text-[20px]">analytics</span>
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-base sm:text-lg text-[#0b1c30] leading-none tracking-tight group-hover:text-[#006a61] transition-colors">
                IPCA Minha Casa
              </span>
              <span className="text-[11px] font-mono uppercase tracking-wider text-[#45464d] mt-0.5">
                Ambiente de Demonstração
              </span>
            </div>
          </button>

          <div className="flex items-center gap-2 sm:gap-3">
            {isSignedInUser && onBackToUserPanel ? (
              <button
                type="button"
                onClick={onBackToUserPanel}
                className="h-9 px-3.5 rounded-lg bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                Voltar à Minha Conta
              </button>
            ) : (
              <button
                type="button"
                onClick={onBackToHome}
                className="h-9 px-3.5 rounded-lg bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                Voltar ao início
              </button>
            )}
            <button
              type="button"
              onClick={onGoToPlans}
              className="h-9 px-4 rounded-lg bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              Conhecer planos
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 flex flex-col gap-10">
        {/* Hero Intro */}
        <section className="max-w-3xl mx-auto text-center flex flex-col items-center gap-4">
          <div className="text-xs font-mono uppercase tracking-[0.14em] font-semibold text-[#006a61]">
            Demonstração interativa · Somente leitura
          </div>
          <h1 className="text-2xl sm:text-4xl font-extrabold text-[#0b1c30] tracking-tight leading-tight">
            QUAL EXPERIÊNCIA VOCÊ DESEJA CONHECER?
          </h1>
          <p className="text-sm sm:text-base text-[#45464d] leading-relaxed max-w-2xl">
            Escolha o perfil que mais se aproxima da sua realidade e explore como o IPCA Minha Casa pode ajudar você a organizar suas finanças.
          </p>
        </section>

        {/* 3 Profile Cards */}
        <section
          aria-label="Perfis demonstrativos disponíveis"
          className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch"
        >
          {cards.map((card) => {
            const isPrimary = card.isPrimaryHighlight;
            const highlights = getCardHighlights(card.key);

            return (
              <article
                key={card.key}
                className={`relative rounded-2xl bg-[#ffffff] flex flex-col justify-between transition-all duration-200 overflow-hidden ${
                  isPrimary
                    ? 'border-2 border-[#006a61] shadow-[0_14px_34px_-14px_rgba(0,106,97,0.28)]'
                    : 'border border-[#dce9ff] shadow-[0_8px_24px_-16px_rgba(11,28,48,0.16)] hover:border-[#497cff]/60'
                }`}
              >
                {/* Top Accent Strip */}
                <div
                  className={`h-1.5 w-full ${
                    isPrimary
                      ? 'bg-[#006a61]'
                      : card.key === 'negocios'
                        ? 'bg-[#0b1c30]'
                        : 'bg-[#497cff]'
                  }`}
                />

                <div className="p-6 sm:p-7 flex flex-col gap-5 flex-1">
                  {/* Header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-12 h-12 rounded-xl flex items-center justify-center text-2xl shrink-0 ${
                          isPrimary
                            ? 'bg-[#86f2e4]/30 border border-[#006a61]/20'
                            : 'bg-[#eff4ff] border border-[#dce9ff]'
                        }`}
                      >
                        {getCardEmoji(card.key)}
                      </div>
                      <div>
                        {isPrimary && (
                          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#006a61] mb-0.5">
                            Perfil mais procurado
                          </div>
                        )}
                        <h2 className="text-xl font-bold text-[#0b1c30] leading-tight">
                          {card.cardTitle}
                        </h2>
                      </div>
                    </div>
                  </div>

                  {/* Description */}
                  <p className="text-sm text-[#45464d] leading-relaxed">{card.description}</p>

                  {/* Reference Data Block */}
                  <div className="rounded-xl bg-[#f8f9ff] border border-[#eff4ff] p-4 flex flex-col gap-2.5 text-xs">
                    <div className="font-mono uppercase tracking-wider text-[10px] font-bold text-[#76777d]">
                      Informações de referência
                    </div>
                    <div className="flex items-center justify-between gap-3 border-b border-[#eff4ff] pb-2">
                      <span className="text-[#45464d]">Perfil</span>
                      <span className="font-semibold text-[#0b1c30] text-right">
                        {card.cardTitle}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-b border-[#eff4ff] pb-2">
                      <span className="text-[#45464d]">{card.salaryLabel}</span>
                      <span className="font-mono font-bold text-[#006a61] text-right">
                        {formatBRL(card.salaryAmount)}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-[#45464d] shrink-0">Ambiente</span>
                      <span className="font-medium text-[#0b1c30] text-right">
                        {card.environmentLabel}
                      </span>
                    </div>
                  </div>

                  {/* What you will see */}
                  <ul className="flex flex-col gap-2 text-xs text-[#45464d] mt-auto pt-1">
                    {highlights.map((item) => (
                      <li key={item} className="flex items-start gap-2">
                        <span className="text-[#006a61] font-bold leading-4">•</span>
                        <span className="leading-relaxed">{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Action Button */}
                <div className="px-6 sm:px-7 pb-6 sm:pb-7 pt-1">
                  <button
                    type="button"
                    onClick={() => onSelectProfile(card.key)}
                    className={`w-full h-11 rounded-xl text-sm font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer ${
                      isPrimary
                        ? 'bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] shadow-xs'
                        : 'bg-[#0b1c30] hover:bg-[#213145] text-[#ffffff]'
                    }`}
                  >
                    <span>{card.ctaLabel}</span>
                    <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                  </button>
                </div>
              </article>
            );
          })}
        </section>

        {/* Read-only Security Notice & Discrete Conversion Footer */}
        <section className="rounded-2xl bg-[#ffffff] border border-[#dce9ff] p-6 sm:p-7 flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
          <div className="flex flex-col gap-1.5 max-w-2xl">
            <div className="text-xs font-mono font-bold uppercase tracking-wider text-[#0b1c30]">
              🔒 Dados fictícios e protegidos contra alteração
            </div>
            <p className="text-sm text-[#45464d] leading-relaxed">
              Cada ambiente demonstrativo apresenta indicadores, movimentações, categorias e gráficos próprios em modo somente leitura. Agora imagine ter esse controle sobre suas próprias finanças.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToPlans}
            className="h-10 px-5 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-sm font-semibold shrink-0 transition-colors cursor-pointer"
          >
            Conhecer planos
          </button>
        </section>
      </main>
    </div>
  );
};
