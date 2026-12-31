import React, { useEffect, useMemo, useState } from 'react';
import {
  EconomicCalculationSummary,
  FamilyProfile,
  MonthlyClosure,
  PriceHistory,
  ProfileMode,
} from '../types';
import { NavTab } from '../components/Sidebar';
import { IBGESeriesMetadata } from '../services/ibge';
import {
  calculateObservedBasketDifference,
  detectComparablePriceAlerts,
  generateStructuredRecommendations,
} from '../services/economics';
import { formatDateRangeLabel, formatIsoDateBR, parseIsoDateToLocalTimestamp } from '../utils/dates';
import { getProfileModeCopy } from '../utils/profileMode';
import type { DemoEnvironmentDataset } from '../config/demoEnvironments';
import { DemoFinancialOverviewSection } from '../components/DemoFinancialOverviewSection';
import { DEMO_LOCKED_TOOLTIP, canEditData } from '../services/demoPermissions';

interface OverviewViewProps {
  summary: EconomicCalculationSummary;
  ibgeData?: IBGESeriesMetadata | null;
  onNavigateTab: (tab: NavTab) => void;
  onOpenNewItem: () => void;
  onOpenQuickPrice: () => void;
  isDemo: boolean;
  demoEnvironment?: DemoEnvironmentDataset | null;
  onChangeDemoProfile?: () => void;
  onGoToPlans?: () => void;
  onDemoWriteBlocked?: (actionLabel: string) => void;
  profileMode?: ProfileMode;
  activeProfile?: FamilyProfile | null;
  priceRecords?: PriceHistory[];
  monthlyClosures?: MonthlyClosure[];
  alertThresholdPercent?: number;
  onUpdateAlertThreshold?: (threshold: number) => void | Promise<void>;
}

function formatSignedPercent(val: number, digits = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `${safe >= 0 ? '+' : ''}${safe.toFixed(digits).replace('.', ',')}%`;
}

function formatCurrencyBR(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  summary,
  ibgeData = null,
  onNavigateTab,
  onOpenNewItem,
  onOpenQuickPrice,
  isDemo,
  demoEnvironment = null,
  onChangeDemoProfile,
  onGoToPlans,
  onDemoWriteBlocked,
  profileMode = 'pessoal',
  activeProfile = null,
  priceRecords = [],
  monthlyClosures = [],
  alertThresholdPercent = 10,
  onUpdateAlertThreshold,
}) => {
  const [localThreshold, setLocalThreshold] = useState<number>(alertThresholdPercent);

  useEffect(() => {
    setLocalThreshold(alertThresholdPercent);
  }, [alertThresholdPercent]);

  const modeCopy = getProfileModeCopy(profileMode || activeProfile?.profileMode);
  const isBiz = modeCopy.mode === 'negocio';
  const isStudent = modeCopy.mode === 'estudante';
  const hasNoOwnIncome = Boolean(summary.hasNoOwnIncome || activeProfile?.hasNoOwnIncome);

  const ibgeOriginBadge =
    ibgeData?.sourceMode === 'live' && !ibgeData.isContingencyData
      ? 'SIDRA Ao Vivo'
      : ibgeData?.sourceMode === 'cached_live'
      ? 'Cache SIDRA'
      : 'Contingência Offline';

  const {
    totalMonthlySpend,
    totalItemsCount,
    eligibleItemsCount,
    ipcaCasa12M,
    ipcaIBGE12M,
    spreadPP,
    groupContributions,
    topVillains,
    topIncreases,
    calculatedItems,
    purchasingPower,
    timeframeLabel,
    detailCoverage,
  } = summary;

  const [intPart, decPart] = formatCurrencyBR(totalMonthlySpend).split(',');
  const recentItems = calculatedItems.slice(0, 5);

  const monthlyPocketEffect = (totalMonthlySpend * ipcaCasa12M) / 100;
  const annualPocketEffect = monthlyPocketEffect * 12;
  const observedBasketDiffReais = useMemo(
    () => calculateObservedBasketDifference(calculatedItems),
    [calculatedItems]
  );

  // Última data real de atualização registrada nos itens da cesta
  const latestItemDate = useMemo(() => {
    let bestTs = 0;
    let bestIso: string | null = null;
    for (const item of calculatedItems) {
      const candidate = item.currentPriceDate || item.updatedAt || null;
      if (candidate) {
        const ts = parseIsoDateToLocalTimestamp(candidate);
        if (ts > bestTs) {
          bestTs = ts;
          bestIso = candidate;
        }
      }
    }
    return bestIso;
  }, [calculatedItems]);

  // Dados reais do Gráfico 1 (Série oficial IBGE + apenas pontos reais pessoais quando existirem)
  const historyPoints = useMemo(() => {
    const raw = ibgeData?.history?.slice(-12) || [];
    if (raw.length === 0) return [];
    const chainedByLabel = new Map(
      (summary.chainedSeries || []).map((pt) => [pt.label, pt.accumulatedPercent])
    );
    const chainedByCode = new Map(
      (summary.chainedSeries || []).map((pt) => [pt.monthCode, pt.accumulatedPercent])
    );
    const closureByLabel = new Map(
      (monthlyClosures || []).map((c) => [c.monthLabel, c.ipcaCasaPercent])
    );
    const closureByCode = new Map(
      (monthlyClosures || []).map((c) => [c.monthKey.replace('-', ''), c.ipcaCasaPercent])
    );

    return raw.map((pt) => {
      const code = pt.monthCode || (pt.date ? pt.date.slice(0, 7).replace('-', '') : '');
      const realPersonal =
        chainedByCode.get(code) ??
        chainedByLabel.get(pt.label) ??
        closureByCode.get(code) ??
        closureByLabel.get(pt.label) ??
        null;
      return {
        label: pt.label,
        official12M: Number.isFinite(pt.accumulated12M) ? pt.accumulated12M : 0,
        personal12M: realPersonal !== null && Number.isFinite(realPersonal) ? realPersonal : null,
      };
    });
  }, [ibgeData?.history, summary.chainedSeries, monthlyClosures]);

  const realPersonalPoints = useMemo(
    () =>
      historyPoints
        .map((pt, idx) => ({ idx, val: pt.personal12M }))
        .filter((p): p is { idx: number; val: number } => p.val !== null),
    [historyPoints]
  );

  const chartBounds = useMemo(() => {
    const allVals = [
      ...historyPoints.map((p) => p.official12M),
      ...realPersonalPoints.map((p) => p.val),
      ipcaCasa12M,
    ];
    const minVal = Math.min(0, ...allVals);
    const maxVal = Math.max(4, ...allVals);
    const pad = Math.max(0.5, (maxVal - minVal) * 0.15);
    const yMin = Math.floor(minVal);
    const yMax = Math.ceil(maxVal + pad);
    const mapY = (val: number) => {
      const ratio = (val - yMin) / Math.max(1, yMax - yMin);
      return 230 - ratio * 210;
    };
    const count = historyPoints.length;
    const mapX = (idx: number) => (count <= 1 ? 390 : 60 + (idx / (count - 1)) * 660);
    return { yMin, yMax, mapY, mapX };
  }, [historyPoints, realPersonalPoints, ipcaCasa12M]);

  // Donut dinâmico por ponderação orçamentária real
  const donutSegments = useMemo(() => {
    const circumference = 2 * Math.PI * 70; // ~439.82
    let accumulatedOffset = 0;
    const topGroups = groupContributions.slice(0, 6);
    const topSum = topGroups.reduce((acc, g) => acc + g.weightPercent, 0);
    const remainingWeight = Math.max(0, 100 - topSum);
    const list =
      remainingWeight > 0.5
        ? [
            ...topGroups,
            {
              group: 'Outros grupos',
              weightPercent: remainingWeight,
              color: '#d3e4fe',
            },
          ]
        : topGroups;

    return list.map((grp) => {
      const length = (Math.max(0, grp.weightPercent) / 100) * circumference;
      const seg = {
        group: grp.group,
        color: grp.color || '#497cff',
        dasharray: `${length.toFixed(2)} ${(circumference - length).toFixed(2)}`,
        dashoffset: -accumulatedOffset,
      };
      accumulatedOffset += length;
      return seg;
    });
  }, [groupContributions]);

  // Concentração dos top 4 vilões
  const top4Villains = topVillains.slice(0, 4);
  const top4ContributionSum = top4Villains.reduce((acc, it) => acc + it.weightedContribution, 0);
  const top4SharePercent =
    ipcaCasa12M > 0 && top4ContributionSum > 0
      ? Math.min(100, (top4ContributionSum / ipcaCasa12M) * 100)
      : 0;

  // Alertas dinâmicos gerados exclusivamente a partir de summary + ibgeData
  const smartAlerts = useMemo(() => {
    const alerts: Array<{
      id: string;
      icon: string;
      iconColor: string;
      title: string;
      body: string;
      badge: string;
      badgeColor: string;
    }> = [];

    if (totalItemsCount === 0) {
      alerts.push({
        id: 'empty-basket',
        icon: 'playlist_add',
        iconColor: 'text-[#497cff]',
        title: isBiz
          ? 'Cesta de Custos Aguardando Itens'
          : isStudent
          ? 'Cesta Estudantil Aguardando Itens'
          : 'Cesta Familiar Aguardando Itens',
        body: isBiz
          ? 'Cadastre seus insumos, matérias-primas e despesas operacionais para calcular a variação real dos custos.'
          : isStudent
          ? 'Cadastre seus gastos com lanches, transporte, materiais e cursos para medir seu custo estudantil.'
          : 'Cadastre seus gastos mensais com preço anterior e atual para calcular seu IPCA-Casa ponderado.',
        badge: 'Próximo passo: Cadastrar Item',
        badgeColor: 'text-[#497cff]',
      });
    } else {
      const topDriver = topVillains[0] || topIncreases[0];
      if (topDriver && topDriver.priceChangePercent !== null) {
        const delta = topDriver.priceChangePercent;
        alerts.push({
          id: 'top-driver',
          icon: delta > 0 ? 'warning' : 'check_circle',
          iconColor: delta > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
          title:
            delta > 0
              ? `Maior Pressão: ${topDriver.name}`
              : `Maior Alívio: ${topDriver.name}`,
          body: `Peso de ${topDriver.weightPercent.toFixed(1).replace('.', ',')}% na cesta e variação de ${formatSignedPercent(delta, 1)}.`,
          badge: `Impacto ponderado: ${topDriver.weightedContribution >= 0 ? '+' : ''}${topDriver.weightedContribution.toFixed(2).replace('.', ',')} p.p.`,
          badgeColor: delta > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
        });
      }

      alerts.push({
        id: 'spread-ibge',
        icon: spreadPP > 0.2 ? 'trending_up' : 'analytics',
        iconColor: spreadPP > 0.2 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
        title:
          spreadPP > 0.2
            ? isBiz
              ? 'Custos Acima do IPCA Oficial'
              : isStudent
              ? 'Gastos Estudantis Acima do IBGE'
              : 'Inflação Pessoal Acima do IBGE'
            : spreadPP < -0.2
            ? isBiz
              ? 'Custos Abaixo do IPCA Oficial'
              : 'Inflação Pessoal Abaixo do IBGE'
            : 'Variação Alinhada ao País',
        body: `Seu índice (${formatSignedPercent(ipcaCasa12M)}) vs. IPCA IBGE (${formatSignedPercent(ipcaIBGE12M)} — ${ibgeOriginBadge}).`,
        badge: `Diferencial: ${spreadPP >= 0 ? '+' : ''}${spreadPP.toFixed(2).replace('.', ',')} p.p.`,
        badgeColor: spreadPP > 0.2 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
      });
    }

    if (purchasingPower.hasIncomeData && purchasingPower.monthlyPurchasingDeficitOrGain !== null) {
      const gap = purchasingPower.monthlyPurchasingDeficitOrGain;
      alerts.push({
        id: 'income-gap',
        icon: gap < 0 ? 'account_balance_wallet' : 'verified',
        iconColor: gap < 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
        title: gap < 0 ? 'Defasagem no Poder de Compra' : 'Ganho Real Preservado',
        body:
          gap < 0
            ? `A entrada atual está R$ ${formatCurrencyBR(Math.abs(gap))}/mês abaixo do necessário para empatar com sua cesta.`
            : `Sua entrada atual supera em R$ ${formatCurrencyBR(gap)}/mês o necessário para acompanhar a inflação.`,
        badge: `Poder de compra: ${formatSignedPercent(purchasingPower.realPurchasingPowerChangePercent ?? 0)}`,
        badgeColor: gap < 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]',
      });
    } else if (hasNoOwnIncome) {
      alerts.push({
        id: 'student-no-income',
        icon: 'school',
        iconColor: 'text-[#497cff]',
        title: 'Perfil Sem Renda Própria',
        body: 'Você indicou não possuir renda própria no momento. O sistema acompanha seus gastos e variações de preço sem exigir cadastro de salário.',
        badge: 'Acompanhamento de despesas',
        badgeColor: 'text-[#497cff]',
      });
    } else {
      alerts.push({
        id: 'income-missing',
        icon: 'payments',
        iconColor: 'text-[#497cff]',
        title: `${modeCopy.incomeNavLabel} Não Apurado`,
        body: `Informe sua entrada inicial e atual na aba ${modeCopy.incomeNavLabel} para calcular ganho ou perda real.`,
        badge: 'Configurar valores mensais',
        badgeColor: 'text-[#497cff]',
      });
    }

    return alerts;
  }, [
    totalItemsCount,
    topVillains,
    topIncreases,
    spreadPP,
    ipcaCasa12M,
    ipcaIBGE12M,
    ibgeOriginBadge,
    purchasingPower,
    modeCopy.incomeNavLabel,
    isBiz,
    isStudent,
    hasNoOwnIncome,
  ]);

  const comparableAlerts = useMemo(
    () => detectComparablePriceAlerts(calculatedItems, priceRecords, localThreshold),
    [calculatedItems, priceRecords, localThreshold]
  );

  const structuredRecs = useMemo(
    () =>
      generateStructuredRecommendations({
        summary,
        closures: monthlyClosures,
        profileMode: modeCopy.mode,
      }),
    [summary, monthlyClosures, modeCopy.mode]
  );

  const handleThresholdSelect = async (nextThreshold: number) => {
    if (isDemo || !canEditData()) {
      onDemoWriteBlocked?.('Alterar limite de alerta de variação de preço');
      return;
    }
    const clean = Math.max(1, Math.min(100, Number.isFinite(nextThreshold) ? nextThreshold : 10));
    setLocalThreshold(clean);
    if (onUpdateAlertThreshold) {
      await onUpdateAlertThreshold(clean);
    }
  };

  const topGroupName = groupContributions[0]?.group;
  const maxGroupSpend = Math.max(1, ...groupContributions.slice(0, 4).map((g) => g.totalSpend));

  return (
    <div className="flex flex-col w-full">
      <div className="px-4 sm:px-6 lg:px-12 py-5 sm:py-6 flex flex-col gap-5 sm:gap-6 max-w-[1440px] mx-auto w-full">
        {/* Painel Financeiro Completo do Perfil Demonstrativo Selecionado */}
        {isDemo && demoEnvironment && (
          <DemoFinancialOverviewSection
            demoEnvironment={demoEnvironment}
            onChangeDemoProfile={() => onChangeDemoProfile?.()}
            onGoToPlans={() => onGoToPlans?.()}
            onBlockedWrite={(action) => onDemoWriteBlocked?.(action)}
          />
        )}

        {/* Cabeçalho de Contexto & Quick Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-xs uppercase tracking-wider text-[#45464d] font-medium">
                {modeCopy.badgeLabel}
              </span>
              <span className="w-1 h-1 rounded-full bg-[#c6c6cd]" />
              <span className="font-mono text-xs text-[#006a61] font-semibold">
                {ibgeData?.latestMonthLabel
                  ? `Ref. IBGE: ${ibgeData.latestMonthLabel} (${ibgeOriginBadge})`
                  : `Janela: ${timeframeLabel}`}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-[#0b1c30] tracking-tight mt-0.5">
              {isBiz
                ? 'Painel de Custos e Alta nos Insumos'
                : isStudent
                ? 'Painel de Gastos e Preços do Estudante'
                : 'Termômetro do Seu Custo de Vida'}
            </h1>
          </div>

          {/* Ações Rápidas */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => {
                if (isDemo || !canEditData()) return;
                onOpenNewItem();
              }}
              disabled={isDemo}
              aria-disabled={isDemo}
              title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
              className={`min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm ${
                isDemo
                  ? 'bg-[#eff4ff] text-[#76777d] opacity-60 cursor-not-allowed'
                  : 'bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] cursor-pointer'
              }`}
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                {isDemo ? 'lock' : 'receipt_long'}
              </span>
              <span>Cadastrar Item</span>
            </button>
            <button
              onClick={() => {
                if (isDemo || !canEditData()) return;
                onOpenQuickPrice();
              }}
              disabled={isDemo}
              aria-disabled={isDemo}
              title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
              className={`min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm ${
                isDemo
                  ? 'bg-[#eff4ff] text-[#76777d] opacity-60 cursor-not-allowed'
                  : 'bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] cursor-pointer'
              }`}
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                {isDemo ? 'lock' : 'edit_calendar'}
              </span>
              <span>Atualizar Preço</span>
            </button>
            <button
              onClick={() => onNavigateTab('relatorios')}
              className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm cursor-pointer"
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                {isDemo ? 'description' : 'download'}
              </span>
              <span>{isDemo ? 'Ver Relatórios' : 'Exportar Resumo'}</span>
            </button>
            <button
              onClick={() => onNavigateTab('impacto-no-bolso')}
              className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg bg-[#006a61] text-[#ffffff] hover:bg-[#004e47] text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm cursor-pointer"
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">payments</span>
              <span>Impacto no Bolso (R$)</span>
            </button>
            <button
              onClick={() => onNavigateTab('pix-ou-cartao')}
              className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg bg-[#131b2e] text-[#ffffff] hover:bg-[#213145] text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm cursor-pointer"
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">compare_arrows</span>
              <span>PIX OU CARTÃO?</span>
            </button>
            <button
              onClick={() => onNavigateTab('analise-da-inflacao')}
              className="min-h-[44px] sm:min-h-0 sm:h-10 px-3.5 sm:px-4 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shadow-sm cursor-pointer"
              type="button"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">insights</span>
              <span>Ver Análise Detalhada</span>
            </button>
          </div>
        </div>

        {/* ÁREA CENTRAL EM DESTAQUE: IMPACTO NO SEU BOLSO */}
        <div className="bg-[#131b2e] text-[#ffffff] rounded-2xl p-5 sm:p-6 lg:p-7 shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-5 sm:gap-6 border border-[#213145]">
          {totalItemsCount === 0 || totalMonthlySpend <= 0 ? (
            <>
              <div className="flex flex-col gap-2 max-w-2xl">
                <div className="flex items-center gap-2 text-[#86f2e4] font-mono text-xs uppercase tracking-wider font-bold">
                  <span className="material-symbols-outlined text-[18px]">account_balance_wallet</span>
                  <span>Comece a Medir Sua Inflação Real</span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                  {isBiz
                    ? 'Sua cesta de custos e insumos está pronta para o primeiro registro.'
                    : isStudent
                    ? 'Sua cesta estudantil está pronta para o primeiro registro.'
                    : 'Sua cesta pessoal está pronta para o primeiro registro.'}
                </h2>
                <p className="text-xs text-[#bec6e0] leading-relaxed">
                  {isBiz
                    ? 'Adicione insumos, embalagens e contas da operação com preço anterior e atual para apurar automaticamente o impacto no custo mensal.'
                    : isStudent
                    ? 'Adicione lanches, transporte, materiais e cursos com preço anterior e atual para acompanhar quanto os preços subiram no seu dia a dia.'
                    : 'Adicione itens do seu orçamento mensal com os respectivos preços anterior e atual para apurar automaticamente quanto a inflação custa no seu bolso em Reais (R$).'}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row lg:flex-col gap-3 shrink-0">
                <button
                  type="button"
                  disabled={isDemo}
                  aria-disabled={isDemo}
                  title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
                  onClick={() => {
                    if (isDemo || !canEditData()) return;
                    onOpenNewItem();
                  }}
                  className={`h-11 px-6 rounded-xl text-xs font-mono font-bold transition-all shadow-md flex items-center justify-center gap-2 ${
                    isDemo
                      ? 'bg-[#ffffff]/70 text-[#76777d] opacity-60 cursor-not-allowed'
                      : 'bg-[#ffffff] text-[#0b1c30] hover:bg-[#eff4ff] cursor-pointer'
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px]">
                    {isDemo ? 'lock' : 'add'}
                  </span>
                  <span>Cadastrar Primeiro Item</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('ipca-oficial')}
                  className="h-10 px-5 rounded-xl bg-[#213145] text-[#dae2fd] hover:text-[#ffffff] text-xs font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">public</span>
                  <span>Consultar IPCA Oficial ({formatSignedPercent(ipcaIBGE12M)})</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-2 max-w-2xl">
                <div className="flex items-center gap-2 text-[#86f2e4] font-mono text-xs uppercase tracking-wider font-bold">
                  <span className="material-symbols-outlined text-[18px]">account_balance_wallet</span>
                  <span>O Verdadeiro Impacto da Inflação no seu Bolso</span>
                </div>
                {monthlyPocketEffect >= 0 ? (
                  <>
                    <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                      A alta de preços consome{' '}
                      <span className="text-[#ffb4ab]">-R$ {formatCurrencyBR(monthlyPocketEffect)}</span>{' '}
                      do seu orçamento todo mês.
                    </h2>
                    <p className="text-xs text-[#bec6e0] leading-relaxed">
                      Em 12 meses, mantendo o gasto mensal base de R$ {formatCurrencyBR(totalMonthlySpend)}, a pressão acumulada chega a{' '}
                      <strong className="text-[#ffffff]">-R$ {formatCurrencyBR(annualPocketEffect)}</strong>.
                      Compare com sua renda e avalie estratégias de substituição para neutralizar essa perda.
                    </p>
                  </>
                ) : (
                  <>
                    <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                      Sua cesta registra alívio de{' '}
                      <span className="text-[#86f2e4]">+R$ {formatCurrencyBR(Math.abs(monthlyPocketEffect))}</span>{' '}
                      por mês nos preços atuais.
                    </h2>
                    <p className="text-xs text-[#bec6e0] leading-relaxed">
                      Sob a taxa ponderada de {formatSignedPercent(ipcaCasa12M)} aplicada ao gasto base de R$ {formatCurrencyBR(totalMonthlySpend)}, a economia estimada em 12 meses é de{' '}
                      <strong className="text-[#86f2e4]">+R$ {formatCurrencyBR(Math.abs(annualPocketEffect))}</strong>.
                    </p>
                  </>
                )}
              </div>

              <div className="flex flex-col sm:flex-row lg:flex-col gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigateTab('impacto-no-bolso')}
                  className="h-11 px-6 rounded-xl bg-[#ffffff] text-[#0b1c30] hover:bg-[#eff4ff] text-xs font-mono font-bold transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Abrir Diagnóstico do Bolso</span>
                  <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('ipca-oficial')}
                  className="h-10 px-5 rounded-xl bg-[#213145] text-[#dae2fd] hover:text-[#ffffff] text-xs font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">public</span>
                  <span>Comparar com IPCA Oficial</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* 0. Resumo Mensal em Linguagem Simples (para qualquer usuário entender de primeira) */}
        {(() => {
          const monthlyIncome = summary.householdIndicators.netIncome;
          const monthlyBalance = summary.householdIndicators.monthlyBalance;
          const biggestRise = topIncreases[0] || topVillains[0];
          return (
            <div className="bg-[#ffffff] rounded-2xl p-5 shadow-sm border border-[#e5eeff] flex flex-col gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[20px] text-[#006a61]">summarize</span>
                  <div>
                    <h2 className="text-base font-bold text-[#0b1c30]">Resumo Mensal</h2>
                    <p className="text-xs text-[#45464d]">
                      Visão direta em linguagem simples do seu {modeCopy.recommendationContextLabel} ({timeframeLabel})
                    </p>
                  </div>
                </div>
                <span className="font-mono text-[11px] bg-[#eff4ff] text-[#45464d] px-2.5 py-1 rounded-md font-semibold">
                  {isDemo ? 'Dados de Exemplo' : modeCopy.modeTitle}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-[#eff4ff] flex flex-col justify-between gap-1">
                  <span className="text-[#45464d] font-medium">
                    {isBiz
                      ? 'Quanto entrou no mês'
                      : isStudent
                      ? 'Renda / Auxílio no mês'
                      : 'Quanto entrou de renda'}
                  </span>
                  <strong className="text-lg font-mono text-[#0b1c30]">
                    {hasNoOwnIncome && (!monthlyIncome || monthlyIncome <= 0)
                      ? 'Sem renda própria'
                      : monthlyIncome !== null && monthlyIncome > 0
                      ? `R$ ${formatCurrencyBR(monthlyIncome)}`
                      : 'Não informado'}
                  </strong>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('renda-e-poder-de-compra')}
                    className="text-[11px] text-[#497cff] font-semibold text-left hover:underline cursor-pointer"
                  >
                    {monthlyIncome
                      ? 'Atualizar entrada →'
                      : hasNoOwnIncome
                      ? 'Informar se passar a receber →'
                      : 'Informar entrada →'}
                  </button>
                </div>

                <div className="p-3.5 rounded-xl bg-[#eff4ff] flex flex-col justify-between gap-1">
                  <span className="text-[#45464d] font-medium">
                    {isBiz ? 'Quanto saiu em custos' : 'Quanto saiu em gastos'}
                  </span>
                  <strong className="text-lg font-mono text-[#0b1c30]">
                    R$ {formatCurrencyBR(totalMonthlySpend)}
                  </strong>
                  <span className="text-[11px] text-[#76777d]">
                    {totalItemsCount} {totalItemsCount === 1 ? 'item ativo' : 'itens ativos'}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#eff4ff] flex flex-col justify-between gap-1">
                  <span className="text-[#45464d] font-medium">
                    {isBiz ? 'Resultado estimado' : 'Quanto sobrou ou faltou'}
                  </span>
                  <strong
                    className={`text-lg font-mono ${
                      monthlyBalance === null
                        ? 'text-[#76777d]'
                        : monthlyBalance >= 0
                        ? 'text-[#006a61]'
                        : 'text-[#ba1a1a]'
                    }`}
                  >
                    {monthlyBalance === null
                      ? hasNoOwnIncome
                        ? 'Sem renda própria'
                        : 'Aguardando entrada'
                      : `${monthlyBalance >= 0 ? '+R$ ' : '-R$ '}${formatCurrencyBR(Math.abs(monthlyBalance))}`}
                  </strong>
                  <span className="text-[11px] text-[#76777d]">
                    {monthlyBalance === null
                      ? hasNoOwnIncome
                        ? 'Acompanhando apenas despesas'
                        : 'Preencha quanto entra'
                      : isBiz
                      ? modeCopy.surplusNotice
                      : monthlyBalance >= 0
                      ? 'Saldo efetivo calculado positivo'
                      : 'Saídas maiores que entradas'}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#eff4ff] flex flex-col justify-between gap-1">
                  <span className="text-[#45464d] font-medium">O que mais subiu</span>
                  <strong className="text-sm font-bold text-[#0b1c30] truncate" title={biggestRise?.name}>
                    {biggestRise ? biggestRise.name : 'Sem comparação ainda'}
                  </strong>
                  <span
                    className={`text-[11px] font-mono font-bold ${
                      (biggestRise?.priceChangePercent ?? 0) > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'
                    }`}
                  >
                    {biggestRise && biggestRise.priceChangePercent !== null
                      ? `${formatSignedPercent(biggestRise.priceChangePercent, 1)} (${biggestRise.group.split(' ')[0]})`
                      : 'Adicione preço anterior'}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#eff4ff] flex flex-col justify-between gap-1">
                  <span className="text-[#45464d] font-medium">Impacto real no mês</span>
                  <strong
                    className={`text-lg font-mono ${
                      summary.budgetDecomposition.priceEffectReais > 0
                        ? 'text-[#ba1a1a]'
                        : 'text-[#006a61]'
                    }`}
                  >
                    {eligibleItemsCount > 0
                      ? `${summary.budgetDecomposition.priceEffectReais >= 0 ? '+R$ ' : '-R$ '}${formatCurrencyBR(
                          Math.abs(summary.budgetDecomposition.priceEffectReais)
                        )}`
                      : 'R$ 0,00'}
                  </strong>
                  <span className="text-[11px] text-[#76777d]">
                    {eligibleItemsCount > 0
                      ? 'Diferença pelos preços atuais'
                      : 'Sem itens comparáveis'}
                  </span>
                </div>
              </div>

              {summary.surplusBreakdown &&
                (summary.surplusBreakdown.reportedMonthlySurplus !== null ||
                  summary.surplusBreakdown.estimatedMonthlySurplus !== null ||
                  isBiz) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#f8faff] border border-[#e5eeff] text-[11px] font-mono text-[#45464d]">
                    <div className="flex flex-wrap items-center gap-3">
                      {summary.surplusBreakdown.reportedMonthlySurplus !== null && (
                        <span>
                          Sobra informada no questionário:{' '}
                          <strong className="text-[#0b1c30]">
                            R$ {formatCurrencyBR(summary.surplusBreakdown.reportedMonthlySurplus)}
                          </strong>
                        </span>
                      )}
                      {summary.surplusBreakdown.estimatedMonthlySurplus !== null && (
                        <span>
                          Sobra estimada (entrada − gasto estimado):{' '}
                          <strong className="text-[#0b1c30]">
                            R$ {formatCurrencyBR(summary.surplusBreakdown.estimatedMonthlySurplus)}
                          </strong>
                        </span>
                      )}
                      {summary.surplusBreakdown.effectiveCalculatedBalance !== null && (
                        <span>
                          Saldo efetivo calculado:{' '}
                          <strong className="text-[#006a61]">
                            R$ {formatCurrencyBR(summary.surplusBreakdown.effectiveCalculatedBalance)}
                          </strong>
                        </span>
                      )}
                    </div>
                    {isBiz && (
                      <span className="text-[#b45309] font-semibold">
                        {modeCopy.surplusNotice}
                      </span>
                    )}
                  </div>
                )}
            </div>
          );
        })()}

        {/* 1. Grid de Indicadores Principais (KPIs) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          {/* KPI 1: Gasto Mensal Total */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff] min-w-0">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">{modeCopy.spendLabel}</span>
              <span className="material-symbols-outlined text-[18px]">payments</span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">{modeCopy.spendLabel}</span>
              <div className="text-2xl font-bold text-[#0b1c30] tracking-tight tabular-nums">
                R$ {intPart}
                <span className="text-[#45464d] font-normal text-lg">,{decPart}</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 bg-[#eff4ff] text-[#45464d] px-2 py-0.5 rounded-md w-fit font-mono text-[11px] font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-[#497cff]" />
              <span>{totalItemsCount} {totalItemsCount === 1 ? 'item cadastrado' : 'itens cadastrados'}</span>
            </div>
          </div>

          {/* KPI 2: Aumento dos Seus Gastos (IPCA-Casa) */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">{modeCopy.inflationLabel}</span>
              <span
                className={`material-symbols-outlined text-[18px] ${
                  ipcaCasa12M > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'
                }`}
              >
                local_fire_department
              </span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">Aumento nos seus preços</span>
              <div
                className={`text-2xl font-bold tracking-tight tabular-nums font-mono ${
                  ipcaCasa12M > 0 ? 'text-[#ba1a1a]' : ipcaCasa12M < 0 ? 'text-[#006a61]' : 'text-[#0b1c30]'
                }`}
              >
                {eligibleItemsCount > 0 ? formatSignedPercent(ipcaCasa12M) : '0,00%'}
              </div>
            </div>
            <div className="flex items-center gap-1 text-[#45464d] text-xs">
              <span className="material-symbols-outlined text-[14px]">history</span>
              <span className="truncate">{timeframeLabel}</span>
            </div>
          </div>

          {/* KPI 3: Inflação Oficial do País (IBGE) */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">Média do País</span>
              <span className="material-symbols-outlined text-[18px] text-[#497cff]">account_balance</span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">IPCA Oficial (IBGE)</span>
              <div className="text-2xl font-bold text-[#0b1c30] tracking-tight tabular-nums font-mono">
                {formatSignedPercent(ipcaIBGE12M)}
              </div>
            </div>
            <div className="flex items-center gap-1 text-[#497cff] font-mono text-[11px] font-medium truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-[#497cff] shrink-0" />
              <span className="truncate">
                {ibgeData?.latestMonthLabel || 'Último dado IBGE'}
              </span>
            </div>
          </div>

          {/* KPI 4: Diferença vs. Média Nacional */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">Diferença</span>
              <span
                className={`material-symbols-outlined text-[18px] ${
                  spreadPP > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'
                }`}
              >
                difference
              </span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">Comparado ao País</span>
              <div
                className={`text-2xl font-bold tracking-tight tabular-nums font-mono ${
                  spreadPP > 0.05 ? 'text-[#ba1a1a]' : spreadPP < -0.05 ? 'text-[#006a61]' : 'text-[#0b1c30]'
                }`}
              >
                {spreadPP >= 0 ? '+' : ''}
                {spreadPP.toFixed(2).replace('.', ',')}{' '}
                <span className="text-xs font-normal">p.p.</span>
              </div>
            </div>
            <div
              className={`px-2 py-0.5 rounded text-left text-[11px] font-medium ${
                spreadPP > 0.05
                  ? 'bg-[#ffdad6]/40 text-[#93000a]'
                  : spreadPP < -0.05
                  ? 'bg-[#86f2e4]/40 text-[#005049]'
                  : 'bg-[#eff4ff] text-[#45464d]'
              }`}
            >
              {spreadPP > 0.05
                ? 'Seus gastos subiram mais'
                : spreadPP < -0.05
                ? 'Seus gastos subiram menos'
                : 'Alinhado à média'}
            </div>
          </div>

          {/* KPI 5: Variação da Renda */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">
                {modeCopy.incomeTermSingular}
              </span>
              <span className="material-symbols-outlined text-[18px] text-[#006a61]">trending_up</span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">
                {isBiz ? 'Mudança no Faturamento' : isStudent ? 'Mudança na Entrada' : 'Mudança no Salário'}
              </span>
              <div className="text-2xl font-bold text-[#0b1c30] tracking-tight tabular-nums font-mono">
                {purchasingPower.nominalIncomeGrowthPercent !== null
                  ? formatSignedPercent(purchasingPower.nominalIncomeGrowthPercent)
                  : '—'}
              </div>
            </div>
            <div className="text-[#45464d] font-mono text-[11px] tabular-nums truncate">
              {purchasingPower.hasIncomeData && purchasingPower.initialIncome !== null && purchasingPower.finalIncome !== null
                ? `R$ ${purchasingPower.initialIncome.toLocaleString('pt-BR')} → R$ ${purchasingPower.finalIncome.toLocaleString('pt-BR')}`
                : hasNoOwnIncome
                ? 'Sem renda própria'
                : 'Não informado'}
            </div>
          </div>

          {/* KPI 6: Poder de Compra Real */}
          <div className="bg-[#ffffff] rounded-xl p-4 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div className="flex items-center justify-between text-[#45464d]">
              <span className="font-mono text-xs uppercase tracking-wider font-semibold">Poder de Compra</span>
              <span
                className={`material-symbols-outlined text-[18px] ${
                  purchasingPower.realPurchasingPowerChangePercent === null
                    ? 'text-[#76777d]'
                    : purchasingPower.realPurchasingPowerChangePercent < 0
                    ? 'text-[#ba1a1a]'
                    : 'text-[#006a61]'
                }`}
              >
                shopping_cart_checkout
              </span>
            </div>
            <div className="my-2">
              <span className="text-[11px] text-[#45464d] font-medium">
                {isBiz ? 'Faturamento vs. Custos' : 'O que seu dinheiro compra'}
              </span>
              <div
                className={`text-2xl font-bold tracking-tight tabular-nums font-mono ${
                  purchasingPower.realPurchasingPowerChangePercent === null
                    ? 'text-[#76777d]'
                    : purchasingPower.realPurchasingPowerChangePercent < 0
                    ? 'text-[#ba1a1a]'
                    : 'text-[#006a61]'
                }`}
              >
                {purchasingPower.realPurchasingPowerChangePercent !== null
                  ? formatSignedPercent(purchasingPower.realPurchasingPowerChangePercent)
                  : '—'}
              </div>
            </div>
            <div className="flex items-center gap-1 text-[#45464d] font-mono text-[11px]">
              {purchasingPower.realPurchasingPowerChangePercent === null ? (
                <span>{hasNoOwnIncome ? 'Acompanhamento de gastos' : 'Informe sua entrada'}</span>
              ) : purchasingPower.realPurchasingPowerChangePercent < 0 ? (
                <>
                  <span className="material-symbols-outlined text-[14px] text-[#ba1a1a]">arrow_downward</span>
                  <span>{isBiz ? 'Custos subindo mais' : 'Dinheiro comprando menos'}</span>
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-[14px] text-[#006a61]">arrow_upward</span>
                  <span>{isBiz ? 'Margem preservada' : 'Dinheiro comprando mais'}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 2. Grid Gráfica Principal (Histórico 12M e Cesta Donut) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Gráfico 1: Comparativo IPCA-Casa vs IPCA IBGE (8 colunas) */}
          <div className="lg:col-span-8 bg-[#ffffff] rounded-xl p-4 sm:p-6 shadow-sm flex flex-col justify-between border border-[#eff4ff] min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 gap-2 border-b border-[#eff4ff]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base sm:text-lg font-semibold text-[#0b1c30]">Histórico Acumulado 12 Meses</h2>
                  <span className="font-mono text-xs bg-[#eff4ff] px-2 py-0.5 rounded text-[#45464d]">
                    {ibgeOriginBadge}
                  </span>
                </div>
                <p className="text-xs text-[#45464d] mt-0.5">
                  {realPersonalPoints.length >= 2
                    ? 'Série oficial IBGE (12M) comparada aos seus pontos históricos reais apurados.'
                    : 'Série oficial IBGE (12M) + ponto atual medido da sua cesta (sem curva sintética interpolada).'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:gap-4 font-mono text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-1 rounded-full bg-[#000000]" />
                  <span className="text-[#0b1c30] font-semibold">
                    IPCA-Casa ({formatSignedPercent(ipcaCasa12M)})
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-1 rounded-full bg-[#497cff]" />
                  <span className="text-[#45464d]">
                    IPCA IBGE ({formatSignedPercent(ipcaIBGE12M)})
                  </span>
                </div>
              </div>
            </div>

            {historyPoints.length > 0 ? (
              <div className="w-full overflow-x-auto scroll-touch-x mt-4">
                <div className="min-w-[540px] h-64">
                  <svg className="w-full h-full" preserveAspectRatio="xMidYMid meet" viewBox="0 0 760 260">
                  <defs>
                    <linearGradient id="ipcaCasaGrad" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="#000000" stopOpacity="0.12" />
                      <stop offset="100%" stopColor="#000000" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  {[0, 0.25, 0.5, 0.75, 1].map((step) => {
                    const val = chartBounds.yMin + (chartBounds.yMax - chartBounds.yMin) * step;
                    const y = chartBounds.mapY(val);
                    return (
                      <g key={step}>
                        <line
                          stroke={step === 0 ? '#c6c6cd' : '#eff4ff'}
                          strokeWidth="1"
                          x1="40"
                          x2="740"
                          y1={y}
                          y2={y}
                        />
                        <text className="font-mono text-[10px] fill-[#76777d]" textAnchor="end" x="34" y={y + 3}>
                          {val.toFixed(1).replace('.', ',')}%
                        </text>
                      </g>
                    );
                  })}

                  <polyline
                    fill="none"
                    stroke="#497cff"
                    strokeDasharray="4 4"
                    strokeWidth="2.5"
                    points={historyPoints
                      .map((p, idx) => `${chartBounds.mapX(idx)},${chartBounds.mapY(p.official12M)}`)
                      .join(' ')}
                  />

                  {realPersonalPoints.length >= 2 && (
                    <>
                      <polygon
                        fill="url(#ipcaCasaGrad)"
                        points={`${realPersonalPoints
                          .map((p) => `${chartBounds.mapX(p.idx)},${chartBounds.mapY(p.val)}`)
                          .join(' ')} ${chartBounds.mapX(realPersonalPoints[realPersonalPoints.length - 1].idx)},230 ${chartBounds.mapX(realPersonalPoints[0].idx)},230`}
                      />
                      <polyline
                        fill="none"
                        stroke="#000000"
                        strokeWidth="3"
                        points={realPersonalPoints
                          .map((p) => `${chartBounds.mapX(p.idx)},${chartBounds.mapY(p.val)}`)
                          .join(' ')}
                      />
                    </>
                  )}

                  {(() => {
                    const lastIdx = historyPoints.length - 1;
                    const lastX = chartBounds.mapX(lastIdx);
                    const lastPersonalY = chartBounds.mapY(ipcaCasa12M);
                    const lastOfficialY = chartBounds.mapY(historyPoints[lastIdx].official12M);
                    return (
                      <>
                        <circle cx={lastX} cy={lastPersonalY} fill="#000000" r="5" />
                        <circle cx={lastX} cy={lastPersonalY} fill="#000000" fillOpacity="0.2" r="9" />
                        <circle cx={lastX} cy={lastOfficialY} fill="#497cff" r="4" />
                      </>
                    );
                  })()}

                  {historyPoints.map((pt, idx) => {
                    const isEdgeOrEven = idx === historyPoints.length - 1 || idx % 2 === 0;
                    if (!isEdgeOrEven) return null;
                    return (
                      <text
                        key={pt.label}
                        className={`font-mono text-[10px] ${
                          idx === historyPoints.length - 1 ? 'fill-[#0b1c30] font-semibold' : 'fill-[#76777d]'
                        }`}
                        textAnchor="middle"
                        x={chartBounds.mapX(idx)}
                        y="250"
                      >
                        {pt.label}
                      </text>
                    );
                  })}
                </svg>
                </div>
              </div>
            ) : (
              <div className="h-64 flex items-center justify-center text-xs font-mono text-[#76777d]">
                Carregando série histórica oficial do IBGE...
              </div>
            )}

            <div className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 font-mono text-xs text-[#45464d] border-t border-[#eff4ff]">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${spreadPP > 0 ? 'bg-[#ba1a1a]' : 'bg-[#006a61]'}`} />
                <span>
                  {realPersonalPoints.length < 2
                    ? 'A curva pessoal histórica é construída automaticamente conforme você registra cotações ou fechamentos mensais.'
                    : topGroupName
                    ? `Maior concentração atual no grupo "${topGroupName}".`
                    : 'Base calculada sobre os itens cadastrados na sua cesta.'}
                </span>
              </div>
              <span className="font-semibold text-[#0b1c30]">
                {ibgeData?.referencePeriod
                  ? formatDateRangeLabel(ibgeData.referencePeriod.split(' a ')[0], ibgeData.referencePeriod.split(' a ')[1])
                  : 'SIDRA Tabela 1737'}
              </span>
            </div>
          </div>

          {/* Gráfico 2: Distribuição do Orçamento (4 colunas) */}
          <div className="lg:col-span-4 bg-[#ffffff] rounded-xl p-6 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-[#0b1c30]">Cesta de Consumo</h2>
                <span className="material-symbols-outlined text-[#76777d] text-[18px]">pie_chart</span>
              </div>
              <p className="text-xs text-[#45464d] mt-0.5">Ponderação orçamentária real por grupo</p>
            </div>

            {/* Donut SVG Dinâmico */}
            <div className="relative flex items-center justify-center my-4">
              <svg className="w-44 h-44 -rotate-90" viewBox="0 0 200 200">
                {donutSegments.length > 0 ? (
                  donutSegments.map((seg) => (
                    <circle
                      key={seg.group}
                      cx="100"
                      cy="100"
                      fill="transparent"
                      r="70"
                      stroke={seg.color}
                      strokeDasharray={seg.dasharray}
                      strokeDashoffset={seg.dashoffset}
                      strokeWidth="24"
                    />
                  ))
                ) : (
                  <circle cx="100" cy="100" fill="transparent" r="70" stroke="#eff4ff" strokeWidth="24" />
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-4">
                <span className="font-mono text-[10px] text-[#76777d] uppercase tracking-wider">Maior Peso</span>
                <span className="text-2xl font-bold text-[#0b1c30]">
                  {groupContributions[0] ? `${groupContributions[0].weightPercent.toFixed(0)}%` : '0%'}
                </span>
                <span className="text-xs font-medium text-[#0b1c30] truncate max-w-[110px]">
                  {groupContributions[0]?.group || 'Sem itens'}
                </span>
              </div>
            </div>

            {/* Legenda de Grupos */}
            {groupContributions.length > 0 ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-xs">
                {groupContributions.slice(0, 6).map((gc) => (
                  <div key={gc.group} className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 truncate text-[#45464d]" title={gc.group}>
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: gc.color }} />
                      <span className="truncate">{gc.group.split(' ')[0]}</span>
                    </span>
                    <span className="font-semibold text-[#0b1c30]">{gc.weightPercent.toFixed(0)}%</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center font-mono text-xs text-[#76777d]">
                Nenhum grupo ativo cadastrado.
              </div>
            )}
          </div>
        </div>

        {/* 2.5 Gastos por Divisão de Consumo & Transparência de Detalhamento */}
        {detailCoverage && detailCoverage.totalConsumptionSpend > 0 && (
          <div className="bg-[#ffffff] rounded-xl p-5 sm:p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base sm:text-lg font-semibold text-[#0b1c30]">
                  Gastos por Divisão de Consumo e Cobertura de Detalhamento
                </h2>
                <p className="text-xs text-[#45464d] mt-0.5">
                  Separação transparente entre produtos identificados (entram na inflação) e compras gerais de extrato (entram apenas nos gastos).
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono shrink-0">
                <span className="text-[#006a61] font-semibold tabular-nums">
                  {detailCoverage.detailedSpendPercent.toFixed(1).replace('.', ',')}% detalhado
                </span>
                <span className="text-[#c6c6cd]">·</span>
                <span className="text-[#45464d] tabular-nums">
                  {detailCoverage.generalSpendPercent.toFixed(1).replace('.', ',')}% compras gerais
                </span>
              </div>
            </div>

            {(detailCoverage.generalPurchasesCount > 0 || detailCoverage.hasInsufficientDetailCoverage) && (
              <div
                className={`rounded-lg px-4 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 border ${
                  detailCoverage.hasInsufficientDetailCoverage
                    ? 'bg-[#fffbeb] border-[#f5d08a] text-[#92400e]'
                    : 'bg-[#eff4ff] border-[#dce9ff] text-[#0b1c30]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">
                    {detailCoverage.hasInsufficientDetailCoverage ? 'info' : 'verified'}
                  </span>
                  <span>{detailCoverage.coverageNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateTab('minha-cesta-familiar')}
                  className="text-xs font-mono font-semibold text-[#006a61] hover:underline shrink-0 cursor-pointer self-start sm:self-center"
                >
                  Ver Cesta por Divisões →
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {detailCoverage.divisions
                .filter((d) => d.totalSpend > 0)
                .sort((a, b) => b.totalSpend - a.totalSpend)
                .slice(0, 8)
                .map((div) => {
                  const shareOfTotal =
                    detailCoverage.totalConsumptionSpend > 0
                      ? (div.totalSpend / detailCoverage.totalConsumptionSpend) * 100
                      : 0;
                  return (
                    <div
                      key={div.divisionId}
                      className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-3.5 flex flex-col justify-between gap-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0b1c30] leading-snug">
                          {div.label}
                        </span>
                        <span className="font-mono text-[11px] text-[#76777d] tabular-nums shrink-0">
                          {shareOfTotal.toFixed(1).replace('.', ',')}%
                        </span>
                      </div>
                      <div className="font-mono text-base font-bold text-[#0b1c30] tabular-nums">
                        R$ {formatCurrencyBR(div.totalSpend)}
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-[#dce9ff] overflow-hidden flex">
                        <div
                          className="h-full bg-[#006a61]"
                          style={{ width: `${Math.min(100, div.detailedPercent)}%` }}
                          title={`Produtos detalhados: R$ ${formatCurrencyBR(div.detailedSpend)}`}
                        />
                        {div.generalSpend > 0 && (
                          <div
                            className="h-full bg-[#b45309]/70"
                            style={{ width: `${Math.min(100, div.generalPercent)}%` }}
                            title={`Compras gerais não detalhadas: R$ ${formatCurrencyBR(div.generalSpend)}`}
                          />
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[#5a5c64] truncate">
                        {div.detailedItemsCount} produto(s)
                        {div.generalPurchasesCount > 0
                          ? ` · ${div.generalPurchasesCount} geral(is)`
                          : ''}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* 3. Concentração do Orçamento por Grupo & Vilões do Orçamento */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Concentração de Gastos por Grupo (5 colunas) */}
          <div className="lg:col-span-5 bg-[#ffffff] rounded-xl p-6 shadow-sm flex flex-col justify-between border border-[#eff4ff]">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-[#0b1c30]">Distribuição por Principais Grupos</h2>
                <span className="font-mono text-xs text-[#76777d]">Gasto Mensal (R$)</span>
              </div>
              <p className="text-xs text-[#45464d] mt-0.5">Participação das categorias com maior desembolso na cesta</p>
            </div>

            {groupContributions.length > 0 ? (
              <div className="grid grid-cols-4 items-end gap-3 h-48 my-4 px-2">
                {groupContributions.slice(0, 4).map((grp, idx) => {
                  const barPct = Math.min(100, Math.max(12, (grp.totalSpend / maxGroupSpend) * 90));
                  return (
                    <div key={grp.group} className="flex flex-col items-center gap-2 h-full justify-end">
                      <span className="font-mono text-[11px] text-[#0b1c30] font-semibold">
                        {Math.round(grp.totalSpend).toLocaleString('pt-BR')}
                      </span>
                      <div
                        className={`w-full rounded-t-lg transition-all duration-300 ${
                          idx === 0 ? 'bg-[#000000] shadow-sm' : 'bg-[#dce9ff]'
                        }`}
                        style={{ height: `${barPct}%` }}
                        title={`${grp.group}: R$ ${formatCurrencyBR(grp.totalSpend)} (${grp.weightPercent.toFixed(1)}%)`}
                      />
                      <span className="font-mono text-[11px] text-[#45464d] truncate max-w-full" title={grp.group}>
                        {grp.group.split(' ')[0]}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="h-48 flex items-center justify-center text-xs font-mono text-[#76777d]">
                Cadastre despesas para visualizar a distribuição por categoria.
              </div>
            )}

            <div className="p-3 bg-[#eff4ff] rounded-lg flex items-center justify-between text-xs font-mono">
              <span className="text-[#45464d]">Variação direta na cesta (R$):</span>
              <span className={`font-bold ${observedBasketDiffReais > 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'}`}>
                {observedBasketDiffReais >= 0 ? '+R$ ' : '-R$ '}
                {formatCurrencyBR(Math.abs(observedBasketDiffReais))}/mês
              </span>
            </div>
          </div>

          {/* Vilões do Orçamento Familiar (7 colunas) */}
          <div className="lg:col-span-7 bg-[#ffffff] rounded-xl p-4 sm:p-6 shadow-sm flex flex-col justify-between border border-[#eff4ff] min-w-0">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base sm:text-lg font-semibold text-[#0b1c30]">
                  {isBiz
                    ? 'Principais Ofensores de Custo'
                    : isStudent
                    ? 'Principais Ofensores do Orçamento Estudantil'
                    : 'Vilões do Orçamento Familiar'}
                </h2>
                <span className="font-mono text-xs bg-[#ffdad6]/40 text-[#ba1a1a] px-2 py-0.5 rounded font-semibold shrink-0">
                  Impacto no Índice
                </span>
              </div>
              <p className="text-xs text-[#45464d] mt-0.5">
                Contribuição em pontos percentuais (p.p.) na taxa total apurada ({formatSignedPercent(ipcaCasa12M)})
              </p>
            </div>

            {top4Villains.length > 0 ? (
              <div className="flex flex-col gap-3 my-3">
                {top4Villains.map((item) => {
                  const denom = Math.max(0.5, Math.abs(ipcaCasa12M));
                  const widthPercent = Math.min(100, Math.max(10, (Math.abs(item.weightedContribution) / denom) * 100));
                  return (
                    <div key={item.id} className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-semibold text-[#0b1c30] flex items-center gap-1.5 min-w-0 flex-1">
                          <span
                            className={`material-symbols-outlined text-[16px] shrink-0 ${
                              item.weightedContribution >= 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'
                            }`}
                            aria-hidden="true"
                          >
                            {item.weightedContribution >= 0 ? 'warning' : 'check_circle'}
                          </span>
                          <span className="truncate">{item.name}</span>
                        </span>
                        <span className="font-mono font-bold text-[#0b1c30] whitespace-nowrap shrink-0">
                          {item.weightedContribution >= 0 ? '+' : ''}
                          {item.weightedContribution.toFixed(2).replace('.', ',')} p.p.{' '}
                          <span className="text-[#76777d] font-normal">
                            ({formatSignedPercent(item.priceChangePercent ?? 0, 1)})
                          </span>
                        </span>
                      </div>
                      <div className="w-full bg-[#eff4ff] h-2 rounded-full overflow-hidden">
                        <div
                          className={`${item.weightedContribution >= 0 ? 'bg-[#000000]' : 'bg-[#006a61]'} h-full rounded-full transition-all duration-500`}
                          style={{ width: `${widthPercent}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-10 text-center text-xs font-mono text-[#76777d]">
                Cadastre itens com preço anterior e preço atual válidos para ranquear os principais vilões da cesta.
              </div>
            )}

            <div className="text-xs font-mono text-[#45464d] flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#eff4ff]">
              <span>
                {top4Villains.length > 0 && ipcaCasa12M > 0
                  ? `Estes ${top4Villains.length} itens representam ${top4SharePercent.toFixed(1).replace('.', ',')}% da inflação da cesta`
                  : 'Acompanhe os impactos ponderados por item'}
              </span>
              <button
                onClick={() => onNavigateTab('analise-da-inflacao')}
                className="text-[#0b1c30] font-semibold hover:underline flex items-center gap-0.5 cursor-pointer py-1"
                type="button"
              >
                Explorar todos os itens <span className="material-symbols-outlined text-[14px]" aria-hidden="true">arrow_forward</span>
              </button>
            </div>
          </div>
        </div>

        {/* 4. Tabela de Variação Recente, Alertas Inteligentes e Diagnóstico */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Tabela de Variação Recente (8 colunas) */}
          <div className="lg:col-span-8 bg-[#ffffff] rounded-xl p-4 sm:p-6 shadow-sm border border-[#eff4ff] min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 gap-2 border-b border-[#eff4ff]">
              <div>
                <h2 className="text-base sm:text-lg font-semibold text-[#0b1c30]">Variação Recente por Produto</h2>
                <p className="text-xs text-[#45464d]">Movimentação apurada entre o preço base e o preço atual</p>
              </div>
              <span className="font-mono text-xs text-[#76777d]">
                Mostrando {recentItems.length} de {calculatedItems.length} itens monitorados
              </span>
            </div>

            {recentItems.length === 0 ? (
              <div className="py-10 text-center flex flex-col items-center gap-3">
                <p className="text-xs text-[#45464d] font-mono">Nenhum produto ou serviço cadastrado nesta cesta ainda.</p>
                <button
                  type="button"
                  onClick={onOpenNewItem}
                  className="min-h-[44px] sm:min-h-0 sm:h-9 px-4 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold cursor-pointer"
                >
                  + Cadastrar Item
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto scroll-touch-x mt-2">
                <table className="w-full min-w-[600px] text-left">
                  <thead>
                    <tr className="bg-[#eff4ff] text-[#45464d] font-mono text-xs uppercase tracking-wider">
                      <th className="py-2.5 px-3 rounded-l-lg">Produto / Serviço</th>
                      <th className="py-2.5 px-3">Grupo</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Preço Ant.</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Preço Atual</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Variação %</th>
                      <th className="py-2.5 px-3 text-center rounded-r-lg">Impacto</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs text-[#0b1c30] divide-y divide-[#eff4ff]">
                    {recentItems.map((item) => (
                      <tr key={item.id} className="hover:bg-[#eff4ff]/60 transition-colors">
                        <td className="py-3 px-3 font-semibold flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              (item.priceChangePercent ?? 0) < 0
                                ? 'bg-[#006a61]'
                                : item.weightedContribution >= 0.8
                                ? 'bg-[#ba1a1a]'
                                : 'bg-[#76777d]'
                            }`}
                          />
                          <span className="truncate max-w-[200px]">{item.name}</span>
                        </td>
                        <td className="py-3 px-3 text-[#45464d] whitespace-nowrap">{item.group.split(' ')[0]}</td>
                        <td className="py-3 px-3 text-right font-mono text-[#76777d] whitespace-nowrap">
                          {item.oldPrice > 0 ? `R$ ${item.oldPrice.toFixed(2).replace('.', ',')}` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold whitespace-nowrap">
                          {item.currentPrice > 0 ? `R$ ${item.currentPrice.toFixed(2).replace('.', ',')}` : '—'}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono font-bold whitespace-nowrap ${
                            (item.priceChangePercent ?? 0) > 0
                              ? 'text-[#ba1a1a]'
                              : (item.priceChangePercent ?? 0) < 0
                              ? 'text-[#006a61]'
                              : 'text-[#0b1c30]'
                          }`}
                        >
                          {item.priceChangePercent !== null
                            ? formatSignedPercent(item.priceChangePercent, 1)
                            : 'Pendente'}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span
                            className={`font-mono text-[11px] px-2 py-0.5 rounded font-semibold ${
                              item.impactLevel === 'Crítico' || item.impactLevel === 'Alto'
                                ? 'bg-[#ffdad6]/40 text-[#ba1a1a]'
                                : item.impactLevel === 'Alívio'
                                ? 'bg-[#86f2e4]/40 text-[#006a61]'
                                : 'bg-[#eff4ff] text-[#45464d]'
                            }`}
                          >
                            {item.impactLevel}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="mt-4 pt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#eff4ff] text-xs">
              <span className="font-mono text-[#76777d]">
                {latestItemDate
                  ? `Última atualização de preço registrada: ${formatIsoDateBR(latestItemDate)}`
                  : 'Sem registros recentes de preço'}
              </span>
              <button
                onClick={() => onNavigateTab('minha-cesta-familiar')}
                className="font-semibold text-[#0b1c30] hover:text-[#497cff] flex items-center gap-1 cursor-pointer py-1"
                type="button"
              >
                Ver Tabela Completa ({calculatedItems.length} itens)
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">chevron_right</span>
              </button>
            </div>
          </div>

          {/* Alertas & Notificações Orçamentárias (4 colunas) */}
          <div className="lg:col-span-4 flex flex-col gap-4">
            <div className="bg-[#ffffff] rounded-xl p-5 shadow-sm border border-[#eff4ff]">
              <div className="flex items-center justify-between pb-2 border-b border-[#eff4ff]">
                <h2 className="text-base font-semibold text-[#0b1c30]">Alertas de Aumento de Preço</h2>
                <span className="material-symbols-outlined text-[#ba1a1a] text-[20px]">notifications_active</span>
              </div>

              {/* Limite configurável para alertas comparáveis */}
              <div className="mt-3 p-2.5 rounded-lg bg-[#eff4ff] flex flex-col gap-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#45464d] font-medium flex items-center gap-1">
                    {isDemo && (
                      <span className="material-symbols-outlined text-[14px] text-[#76777d]" aria-hidden="true">
                        lock
                      </span>
                    )}
                    <span>Avisar quando subir acima de:</span>
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={localThreshold}
                      disabled={isDemo}
                      readOnly={isDemo}
                      title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
                      onChange={(e) => {
                        if (isDemo || !canEditData()) return;
                        handleThresholdSelect(parseFloat(e.target.value) || 10);
                      }}
                      className={`w-14 h-7 px-2 rounded border border-[#c6c6cd] font-mono text-xs text-right focus:outline-none focus:border-[#000000] ${
                        isDemo
                          ? 'bg-[#e5eeff] text-[#76777d] opacity-60 cursor-not-allowed'
                          : 'bg-[#ffffff]'
                      }`}
                    />
                    <span className="font-mono text-[#45464d]">%</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[5, 10, 15, 20].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isDemo}
                      aria-disabled={isDemo}
                      title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
                      onClick={() => {
                        if (isDemo || !canEditData()) return;
                        handleThresholdSelect(preset);
                      }}
                      className={`px-2 py-0.5 rounded font-mono text-[11px] font-semibold transition-colors ${
                        isDemo
                          ? 'opacity-60 cursor-not-allowed bg-[#ffffff] text-[#76777d]'
                          : localThreshold === preset
                          ? 'bg-[#000000] text-[#ffffff] cursor-pointer'
                          : 'bg-[#ffffff] text-[#45464d] hover:bg-[#dce9ff] cursor-pointer'
                      }`}
                    >
                      +{preset}%
                    </button>
                  ))}
                </div>
              </div>

              {comparableAlerts.length > 0 ? (
                <div className="flex flex-col gap-2 mt-3 text-xs">
                  {comparableAlerts.slice(0, 4).map((al) => (
                    <div
                      key={al.itemId}
                      className="p-3 rounded-lg bg-[#ffdad6]/35 border border-[#ba1a1a]/20 flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#0b1c30] truncate">{al.itemName}</span>
                        <span className="font-mono font-bold text-[#ba1a1a] shrink-0">
                          +{al.percentChange.toFixed(1).replace('.', ',')}%
                        </span>
                      </div>
                      <span className="text-[#45464d]">
                        Subiu R$ {formatCurrencyBR(al.absoluteChangeReais)}/{al.unit} (impacto de +R${' '}
                        {formatCurrencyBR(al.monthlyImpactReais)}/mês)
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3 p-3 rounded-lg bg-[#86f2e4]/20 text-xs text-[#006a61] font-medium">
                  Nenhum item comparável subiu {localThreshold}% ou mais no período.
                </div>
              )}

              <div className="flex flex-col gap-2.5 mt-3 text-xs">
                {smartAlerts.map((alertItem) => (
                  <div key={alertItem.id} className="p-3 rounded-lg bg-[#eff4ff] flex items-start gap-2.5">
                    <span className={`material-symbols-outlined text-[20px] ${alertItem.iconColor} shrink-0 mt-0.5`}>
                      {alertItem.icon}
                    </span>
                    <div className="flex flex-col">
                      <span className="font-semibold text-[#0b1c30]">{alertItem.title}</span>
                      <p className="text-[#45464d] mt-0.5">{alertItem.body}</p>
                      <span className={`font-mono font-semibold mt-1 ${alertItem.badgeColor}`}>
                        {alertItem.badge}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Diagnóstico da Família / Negócio Card */}
            <div className="bg-[#131b2e] text-[#ffffff] rounded-xl p-5 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#dae2fd] font-semibold">
                  {isBiz ? 'Saúde da Margem' : isStudent ? 'Diagnóstico Estudantil' : 'Diagnóstico do Bolso'}
                </span>
                <span className="material-symbols-outlined text-[#86f2e4] text-[20px]">shield</span>
              </div>
              <div className="my-3">
                <h3 className="text-lg font-bold">
                  {purchasingPower.monthlyPurchasingDeficitOrGain !== null
                    ? purchasingPower.monthlyPurchasingDeficitOrGain < 0
                      ? `Déficit Real de R$ ${formatCurrencyBR(Math.abs(purchasingPower.monthlyPurchasingDeficitOrGain))}/mês`
                      : `Ganho Real de +R$ ${formatCurrencyBR(purchasingPower.monthlyPurchasingDeficitOrGain)}/mês`
                    : hasNoOwnIncome
                    ? 'Acompanhamento Sem Renda Própria'
                    : `${modeCopy.incomeNavLabel} Aguardando Dados`}
                </h3>
                <p className="text-xs text-[#bec6e0] mt-1 leading-relaxed">
                  {purchasingPower.monthlyPurchasingDeficitOrGain === null
                    ? hasNoOwnIncome
                      ? 'Acompanhe o peso de cada despesa na sua cesta e identifique substituições econômicas sem precisar informar salário.'
                      : `Informe suas entradas na aba ${modeCopy.incomeNavLabel} para calcular quanto falta ou sobra frente à variação de preços.`
                    : purchasingPower.monthlyPurchasingDeficitOrGain < 0
                    ? 'Para recompor sua margem mantendo a mesma cesta, avalie ajustes de preço ou substituições táticas de itens.'
                    : 'Suas entradas superaram a variação da cesta. Você pode simular economias e reservas na aba Estratégias.'}
                </p>
              </div>
              <button
                onClick={() =>
                  onNavigateTab(
                    purchasingPower.monthlyPurchasingDeficitOrGain === null && !hasNoOwnIncome
                      ? 'renda-e-poder-de-compra'
                      : 'estrategias-de-economia'
                  )
                }
                className="w-full h-9 rounded-lg bg-[#ffffff] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] transition-colors flex items-center justify-center gap-1 cursor-pointer"
                type="button"
              >
                <span>
                  {purchasingPower.monthlyPurchasingDeficitOrGain === null && !hasNoOwnIncome
                    ? `Ir para ${modeCopy.incomeNavLabel}`
                    : 'Simular Estratégias de Economia'}
                </span>
                <span className="material-symbols-outlined text-[16px]">tune</span>
              </button>
            </div>
          </div>
        </div>

        {/* 4.5. Recomendações Explicadas (Preço vs Quantidade vs Composição vs Equilíbrio) */}
        <div className="bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-[#497cff]">tips_and_updates</span>
              <div>
                <h2 className="text-base font-bold text-[#0b1c30]">Recomendações Explicadas</h2>
                <p className="text-xs text-[#45464d]">
                  Conclusões práticas baseadas apenas nos seus números, separando aumento de preço, quantidade, categoria e equilíbrio.
                </p>
              </div>
            </div>
          </div>

          {!structuredRecs.hasSufficientData && structuredRecs.insufficientReason && (
            <p className="text-xs text-[#45464d] bg-[#eff4ff] p-3 rounded-lg">
              {structuredRecs.insufficientReason}
            </p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {structuredRecs.recommendations.map((rec) => {
              const badgeMap: Record<string, string> = {
                preco: 'Efeito Preço',
                quantidade: 'Efeito Quantidade',
                composicao: 'Composição',
                equilibrio: 'Equilíbrio',
                insuficiente: 'Dados Pendentes',
              };
              const colorMap: Record<string, string> = {
                preco: 'bg-[#ffdad6]/40 text-[#ba1a1a]',
                quantidade: 'bg-[#e5eeff] text-[#0b1c30]',
                composicao: 'bg-[#eff4ff] text-[#497cff]',
                equilibrio: 'bg-[#86f2e4]/35 text-[#006a61]',
                insuficiente: 'bg-[#eff4ff] text-[#45464d]',
              };
              return (
                <div
                  key={rec.id}
                  className="p-4 rounded-xl bg-[#eff4ff]/70 border border-[#e5eeff] flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <span
                      className={`w-fit px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase ${
                        colorMap[rec.driverType] || 'bg-[#eff4ff] text-[#45464d]'
                      }`}
                    >
                      {badgeMap[rec.driverType] || rec.driverType}
                    </span>
                    <h3 className="text-sm font-bold text-[#0b1c30]">{rec.title}</h3>
                    <p className="text-xs text-[#45464d] leading-relaxed">{rec.summary}</p>
                    <span className="text-[11px] font-mono text-[#76777d]">{rec.effectDetail}</span>
                  </div>
                  {rec.actionLabel && rec.targetTab && (
                    <button
                      type="button"
                      onClick={() => onNavigateTab(rec.targetTab as NavTab)}
                      className="self-start text-xs font-semibold text-[#0b1c30] hover:text-[#497cff] flex items-center gap-1 cursor-pointer"
                    >
                      <span>{rec.actionLabel}</span>
                      <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 5. Transparência Metodológica & Indicadores Avançados (Colapsável) */}
        <details className="bg-[#ffffff] rounded-xl border border-[#eff4ff] p-5 shadow-sm group">
          <summary className="font-semibold text-xs text-[#45464d] hover:text-[#0b1c30] cursor-pointer flex items-center justify-between list-none">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-[#006a61]">menu_book</span>
              <span className="font-mono uppercase tracking-wider">Como calculamos seus números (Metodologia e Fórmulas)</span>
            </div>
            <span className="material-symbols-outlined text-[18px] group-open:rotate-180 transition-transform">
              expand_more
            </span>
          </summary>
          <div className="pt-4 mt-3 border-t border-[#eff4ff] text-xs text-[#45464d] flex flex-col gap-3 leading-relaxed">
            <p>
              O <strong>IPCA-Casa</strong> adota o modelo matemático de índice de preços ponderado por gastos familiares (estrutura análoga ao <em>Índice de Laspeyres</em> utilizado pelo IBGE), medindo a variação no custo de uma cesta fixa de bens e serviços ao longo do tempo:
            </p>
            <div className="p-3 bg-[#eff4ff] rounded-lg font-mono text-[11px] text-[#0b1c30] flex flex-col gap-1 overflow-x-auto">
              <div>Fórmula: <strong>I_L = [ ∑ ( P_atual,i × Q_base,i ) / ∑ ( P_base,i × Q_base,i ) - 1 ] × 100%</strong></div>
              <div>Peso de cada item: <strong>w_i = Gasto_mensal,i / Gasto_total_da_cesta</strong></div>
              <div>Cobertura de comparabilidade dos dados: <strong>{summary.comparableCoveragePercent.toFixed(1).replace('.', ',')}%</strong> dos itens possuem preços anterior e atual válidos.</div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-[11px] mt-1">
              <div className="p-2.5 bg-[#eff4ff] rounded-lg">
                <span className="text-[#76777d] block">Custo Base da Cesta:</span>
                <span className="font-bold text-[#0b1c30]">R$ {formatCurrencyBR(summary.methodology.baseBasketCost)}</span>
              </div>
              <div className="p-2.5 bg-[#eff4ff] rounded-lg">
                <span className="text-[#76777d] block">Custo Atual da Mesma Cesta:</span>
                <span className="font-bold text-[#0b1c30]">R$ {formatCurrencyBR(summary.methodology.currentCostOfBaseBasket)}</span>
              </div>
              <div className="p-2.5 bg-[#eff4ff] rounded-lg">
                <span className="text-[#76777d] block">Efeito Puro dos Preços:</span>
                <span className={`font-bold ${summary.budgetDecomposition.priceEffectReais >= 0 ? 'text-[#ba1a1a]' : 'text-[#006a61]'}`}>
                  {summary.budgetDecomposition.priceEffectReais >= 0 ? '+R$ ' : '-R$ '}
                  {formatCurrencyBR(Math.abs(summary.budgetDecomposition.priceEffectReais))}/mês
                </span>
              </div>
            </div>
          </div>
        </details>
      </div>
    </div>
  );
};

