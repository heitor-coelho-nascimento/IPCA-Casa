import React, { useEffect, useState, useMemo } from 'react';
import {
  EconomicCalculationSummary,
  FamilyProfile,
  PocketImpactPerspective,
  ProfileMode,
} from '../types';
import {
  calculateEstimatedMonthlyImpact,
  calculateEstimatedAnnualImpact,
  calculateRealIncomeDifference,
  calculateObservedBasketDifference,
} from '../services/economics';
import { trackCalculateImpact } from '../services/analytics';
import {
  formatDateRangeLabel,
  getMonthsAgoIsoDate,
  getTodayIsoDate,
  isValidIsoDate,
} from '../utils/dates';
import { getProfileModeCopy } from '../utils/profileMode';
import { DEMO_LOCKED_TOOLTIP, canEditData } from '../services/demoPermissions';

interface PocketImpactViewProps {
  summary: EconomicCalculationSummary;
  activeProfile?: FamilyProfile | null;
  onUpdateIncome?: (
    initial: number,
    current: number,
    dates?: { initialDate?: string; finalDate?: string }
  ) => void | Promise<void>;
  isDemo?: boolean;
  profileMode?: ProfileMode;
}

function formatMoneyBR(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSignedPercent(value: number, digits = 2): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe > 0 ? '+' : safe < 0 ? '-' : ''}${Math.abs(safe).toFixed(digits).replace('.', ',')}%`;
}

function formatSignedPP(value: number, digits = 2): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe > 0 ? '+' : safe < 0 ? '-' : ''}${Math.abs(safe).toFixed(digits).replace('.', ',')} p.p.`;
}

function formatSignedCurrencyBR(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const prefix = safe > 0 ? '+R$ ' : safe < 0 ? '-R$ ' : 'R$ ';
  return `${prefix}${formatMoneyBR(Math.abs(safe))}`;
}

export const PocketImpactView: React.FC<PocketImpactViewProps> = ({
  summary,
  activeProfile = null,
  onUpdateIncome,
  isDemo = false,
  profileMode = 'pessoal',
}) => {
  const modeCopy = getProfileModeCopy(profileMode);
  const isBiz = modeCopy.mode === 'negocio';
  const isStudent = modeCopy.mode === 'estudante';
  const hasNoOwnIncome = Boolean(summary.hasNoOwnIncome || activeProfile?.hasNoOwnIncome);
  const surplusBreakdown = summary.surplusBreakdown;
  const hasBasketItems = summary.calculatedItems.length > 0;
  const hasRegisteredIncome = summary.purchasingPower.hasIncomeData && !hasNoOwnIncome;

  const [initialIncomeInput, setInitialIncomeInput] = useState<number>(
    typeof summary.purchasingPower.initialIncome === 'number'
      ? summary.purchasingPower.initialIncome
      : 0
  );
  const [currentIncomeInput, setCurrentIncomeInput] = useState<number>(
    typeof summary.purchasingPower.finalIncome === 'number'
      ? summary.purchasingPower.finalIncome
      : 0
  );
  const [initialDateInput, setInitialDateInput] = useState<string>(
    isValidIsoDate(summary.purchasingPower.initialDate)
      ? summary.purchasingPower.initialDate
      : getMonthsAgoIsoDate(12)
  );
  const [finalDateInput, setFinalDateInput] = useState<string>(
    isValidIsoDate(summary.purchasingPower.finalDate)
      ? summary.purchasingPower.finalDate
      : getTodayIsoDate()
  );
  const [incomeSavedMsg, setIncomeSavedMsg] = useState<string | null>(null);
  const [incomeErrorMsg, setIncomeErrorMsg] = useState<string | null>(null);
  const [isSavingIncome, setIsSavingIncome] = useState(false);

  useEffect(() => {
    setInitialIncomeInput(
      typeof summary.purchasingPower.initialIncome === 'number'
        ? summary.purchasingPower.initialIncome
        : 0
    );
    setCurrentIncomeInput(
      typeof summary.purchasingPower.finalIncome === 'number'
        ? summary.purchasingPower.finalIncome
        : 0
    );
    if (isValidIsoDate(summary.purchasingPower.initialDate)) {
      setInitialDateInput(summary.purchasingPower.initialDate);
    }
    if (isValidIsoDate(summary.purchasingPower.finalDate)) {
      setFinalDateInput(summary.purchasingPower.finalDate);
    }
  }, [
    summary.purchasingPower.initialIncome,
    summary.purchasingPower.finalIncome,
    summary.purchasingPower.initialDate,
    summary.purchasingPower.finalDate,
  ]);

  const basketSpend = summary.totalMonthlySpend > 0 ? summary.totalMonthlySpend : 0;
  const [customSpend, setCustomSpend] = useState<number>(basketSpend);
  const [useCustomSpend, setUseCustomSpend] = useState<boolean>(false);

  useEffect(() => {
    if (!useCustomSpend) {
      setCustomSpend(basketSpend);
    }
  }, [basketSpend, useCustomSpend]);

  const [perspective, setPerspective] = useState<PocketImpactPerspective>('ipca-casa');

  const referenceSpend = useCustomSpend ? Math.max(0, customSpend) : basketSpend;

  const activeRatePercent = useMemo(() => {
    if (perspective === 'ipca-oficial') {
      return summary.ipcaIBGE12M;
    }
    return summary.ipcaCasa12M;
  }, [perspective, summary.ipcaIBGE12M, summary.ipcaCasa12M]);

  const observedBasketDiff = useMemo(() => {
    return calculateObservedBasketDifference(summary.calculatedItems);
  }, [summary.calculatedItems]);

  const monthlyImpact = useMemo(() => {
    if (perspective === 'variacao-cesta') {
      return observedBasketDiff;
    }
    return calculateEstimatedMonthlyImpact(referenceSpend, activeRatePercent);
  }, [perspective, observedBasketDiff, referenceSpend, activeRatePercent]);

  const annualImpact = useMemo(() => {
    if (perspective === 'variacao-cesta') {
      return observedBasketDiff * 12;
    }
    return calculateEstimatedAnnualImpact(referenceSpend, activeRatePercent);
  }, [perspective, observedBasketDiff, referenceSpend, activeRatePercent]);

  const hasValidSimIncome =
    !hasNoOwnIncome &&
    Number.isFinite(initialIncomeInput) &&
    initialIncomeInput > 0 &&
    Number.isFinite(currentIncomeInput) &&
    currentIncomeInput >= 0;

  const incomeCalc = useMemo(() => {
    return calculateRealIncomeDifference(initialIncomeInput, currentIncomeInput, activeRatePercent);
  }, [initialIncomeInput, currentIncomeInput, activeRatePercent]);

  const nominalIncomeChangeReais = currentIncomeInput - initialIncomeInput;
  const nominalIncomeChangePercent =
    initialIncomeInput > 0 ? (nominalIncomeChangeReais / initialIncomeInput) * 100 : null;

  const officialMonthlyImpact = calculateEstimatedMonthlyImpact(referenceSpend, summary.ipcaIBGE12M);
  const personalMonthlyImpact = calculateEstimatedMonthlyImpact(referenceSpend, summary.ipcaCasa12M);

  const handleSaveIncome = async () => {
    if (isDemo || !canEditData()) return;
    setIncomeErrorMsg(null);
    setIncomeSavedMsg(null);

    if (!Number.isFinite(initialIncomeInput) || initialIncomeInput <= 0) {
      setIncomeErrorMsg('Informe uma renda mensal inicial válida maior que R$ 0,00.');
      return;
    }
    if (!Number.isFinite(currentIncomeInput) || currentIncomeInput < 0) {
      setIncomeErrorMsg('Informe uma renda mensal atual válida (não negativa).');
      return;
    }
    if (!isValidIsoDate(initialDateInput) || !isValidIsoDate(finalDateInput)) {
      setIncomeErrorMsg('Informe datas válidas para o início e o fim do período analisado.');
      return;
    }
    if (initialDateInput > finalDateInput) {
      setIncomeErrorMsg('A data inicial não pode ser posterior à data final.');
      return;
    }

    if (onUpdateIncome) {
      setIsSavingIncome(true);
      try {
        await onUpdateIncome(initialIncomeInput, currentIncomeInput, {
          initialDate: initialDateInput,
          finalDate: finalDateInput,
        });
        trackCalculateImpact(perspective, 'pocket-impact');
        setIncomeSavedMsg('Parâmetros de renda e datas salvos e recalculados com sucesso!');
      } catch {
        setIncomeErrorMsg('Não foi possível salvar os parâmetros de renda no momento.');
      } finally {
        setIsSavingIncome(false);
      }
    }
  };

  const renderMonthlyInflationDelta = (costIncreaseReais: number, suffix = '') => {
    if (!Number.isFinite(costIncreaseReais) || costIncreaseReais === 0) {
      return `R$ 0,00${suffix}`;
    }
    if (costIncreaseReais > 0) {
      return `-R$ ${formatMoneyBR(costIncreaseReais)}${suffix}`;
    }
    return `+R$ ${formatMoneyBR(Math.abs(costIncreaseReais))}${suffix}`;
  };

  return (
    <div className="flex flex-col w-full px-4 sm:px-6 lg:px-12 py-6 sm:py-8 max-w-[1440px] mx-auto gap-6 sm:gap-8">
      {incomeSavedMsg && (
        <div className="p-3 bg-[#86f2e4]/20 border border-[#006a61]/30 rounded-xl text-xs font-mono text-[#005049] flex items-center justify-between">
          <span>{incomeSavedMsg}</span>
          <button type="button" onClick={() => setIncomeSavedMsg(null)} className="cursor-pointer">
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      )}
      {incomeErrorMsg && (
        <div className="p-3 bg-[#ffdad6]/40 border border-[#ba1a1a]/30 rounded-xl text-xs font-mono text-[#ba1a1a] flex items-center justify-between">
          <span>{incomeErrorMsg}</span>
          <button type="button" onClick={() => setIncomeErrorMsg(null)} className="cursor-pointer">
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      )}
      {/* Sub-Header Ribbon */}
      <div className="p-3 bg-[#eff4ff] rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 border border-[#e5eeff]">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#006a61] animate-pulse" />
          <span className="font-mono text-xs uppercase tracking-wider text-[#45464d] font-semibold">
            {isDemo ? 'Modo Demonstração — Valores Didáticos' : 'Cálculo Personalizado do Seu Orçamento'}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono text-[#45464d]">
          <span className="material-symbols-outlined text-[16px] text-[#006a61]">payments</span>
          <span>Diferencial Exclusivo: Inflação em Reais (R$)</span>
        </div>
      </div>

      {/* Main Title & Concept Explanation */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#006a61] font-mono text-xs uppercase tracking-wider font-semibold">
            <span className="material-symbols-outlined text-[18px]">account_balance_wallet</span>
            <span>{modeCopy.badgeLabel}</span>
          </div>
          <h1 className="text-3xl lg:text-4xl font-bold text-[#0b1c30] tracking-tight mt-1">
            {isBiz
              ? 'Impacto no Resultado em Reais'
              : isStudent
                ? 'Impacto no Bolso Estudantil'
                : 'Impacto no seu Bolso'}
          </h1>
          <p className="text-xs text-[#45464d] mt-1 max-w-3xl leading-relaxed">
            {isBiz
              ? 'Veja exatamente quantos Reais (R$) a alta de insumos e custos consome do seu resultado por mês e quanto seu faturamento ou receita precisa acompanhar.'
              : isStudent
                ? 'Veja de forma simples quantos Reais (R$) a alta de preços tira da sua renda, bolsa ou auxílio mensal e quanto seu orçamento estudantil precisa acompanhar.'
                : 'Veja de forma simples quantos Reais (R$) a alta de preços tira do seu orçamento por mês e quanto sua renda precisa acompanhar para manter seu padrão de vida.'}
          </p>
        </div>

        {/* Perspective Selector Tabs */}
        <div className="flex flex-col gap-1 items-stretch md:items-end w-full md:w-auto">
          <span className="text-[11px] font-mono text-[#76777d]">Selecione a Perspectiva de Cálculo:</span>
          <div className="grid grid-cols-1 sm:inline-flex items-center p-1 bg-[#eff4ff] rounded-xl border border-[#e5eeff] gap-1 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => {
                setPerspective('ipca-casa');
                trackCalculateImpact('ipca-casa', 'pocket-impact');
              }}
              className={`min-h-[44px] sm:min-h-0 px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer text-center ${
                perspective === 'ipca-casa'
                  ? 'bg-[#000000] text-[#ffffff] shadow-sm'
                  : 'text-[#45464d] hover:text-[#0b1c30]'
              }`}
            >
              IPCA-Casa ({formatSignedPercent(summary.ipcaCasa12M)})
            </button>
            <button
              type="button"
              onClick={() => {
                setPerspective('ipca-oficial');
                trackCalculateImpact('ipca-oficial', 'pocket-impact');
              }}
              className={`min-h-[44px] sm:min-h-0 px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer text-center ${
                perspective === 'ipca-oficial'
                  ? 'bg-[#000000] text-[#ffffff] shadow-sm'
                  : 'text-[#45464d] hover:text-[#0b1c30]'
              }`}
            >
              IPCA Oficial ({formatSignedPercent(summary.ipcaIBGE12M)})
            </button>
            <button
              type="button"
              onClick={() => {
                setPerspective('variacao-cesta');
                trackCalculateImpact('variacao-cesta', 'pocket-impact');
              }}
              className={`min-h-[44px] sm:min-h-0 px-3 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer text-center ${
                perspective === 'variacao-cesta'
                  ? 'bg-[#000000] text-[#ffffff] shadow-sm'
                  : 'text-[#45464d] hover:text-[#0b1c30]'
              }`}
            >
              Cesta Observada (R$)
            </button>
          </div>
        </div>
      </div>

      {/* Non-Summing Warning Banner */}
      <div className="p-3 bg-[#eff4ff] border border-[#e5eeff] rounded-xl flex items-center gap-3 text-xs text-[#45464d]">
        <span className="material-symbols-outlined text-[20px] text-[#497cff] shrink-0">
          tips_and_updates
        </span>
        <div className="leading-relaxed">
          <strong>Atenção Metodológica:</strong> Não some os resultados das três perspectivas! Elas representam abordagens analíticas alternativas: o <strong>IPCA Oficial</strong> reflete a média nacional do IBGE; o <strong>IPCA-Casa</strong> aplica os pesos da sua cesta pessoal; e a <strong>Cesta Observada</strong> afere a diferença direta em Reais entre os preços antigos e atuais que você registrou.
        </div>
      </div>

      {/* Hero Financial Impact Highlights */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Impacto Mensal em Reais */}
        <div className="bg-[#ffffff] rounded-2xl p-5 sm:p-6 shadow-sm border border-[#eff4ff] flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase text-[#45464d] font-semibold">
              {monthlyImpact < 0 ? 'Alívio Mensal Observado' : 'Custo Mensal da Inflação'}
            </span>
            <span
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                monthlyImpact > 0
                  ? 'bg-[#ffdad6]/40 text-[#ba1a1a]'
                  : monthlyImpact < 0
                  ? 'bg-[#86f2e4]/30 text-[#006a61]'
                  : 'bg-[#eff4ff] text-[#45464d]'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {monthlyImpact < 0 ? 'trending_up' : 'trending_down'}
              </span>
            </span>
          </div>
          <div className="my-3">
            <div
              className={`text-2xl sm:text-3xl font-bold font-mono tracking-tight break-words ${
                monthlyImpact > 0
                  ? 'text-[#ba1a1a]'
                  : monthlyImpact < 0
                  ? 'text-[#006a61]'
                  : 'text-[#0b1c30]'
              }`}
            >
              {renderMonthlyInflationDelta(monthlyImpact)}
              <span className="text-xs font-normal text-[#76777d]">/mês</span>
            </div>
            <p className="text-xs text-[#45464d] mt-1">
              {perspective === 'variacao-cesta'
                ? 'Diferença direta apurada nos preços registrados multiplicados pelas quantidades da cesta.'
                : referenceSpend > 0
                ? `Gasto mensal de R$ ${formatMoneyBR(referenceSpend)} sujeito a ${formatSignedPercent(activeRatePercent)} de inflação.`
                : 'Cadastre itens ou defina um gasto personalizado para calcular o efeito em R$.'}
            </p>
          </div>
          <div className="pt-2 border-t border-[#eff4ff] text-[11px] font-mono text-[#76777d]">
            {perspective === 'variacao-cesta'
              ? 'Fórmula: ∑ (Preço Atual - Base) × Qtd'
              : `Fórmula: Gasto × (${activeRatePercent.toFixed(2).replace('.', ',')} / 100)`}
          </div>
        </div>

        {/* Card 2: Impacto em 12 Meses (sem dupla contagem) */}
        <div className="bg-[#ffffff] rounded-2xl p-5 sm:p-6 shadow-sm border border-[#eff4ff] flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase text-[#45464d] font-semibold">
              {annualImpact < 0 ? 'Alívio em 12 Meses' : 'Corrosão em 12 Meses'}
            </span>
            <span className="w-8 h-8 rounded-lg bg-[#eff4ff] flex items-center justify-center text-[#0b1c30] shrink-0">
              <span className="material-symbols-outlined text-[18px]">date_range</span>
            </span>
          </div>
          <div className="my-3">
            <div
              className={`text-2xl sm:text-3xl font-bold font-mono tracking-tight break-words ${
                annualImpact < 0 ? 'text-[#006a61]' : 'text-[#0b1c30]'
              }`}
            >
              {renderMonthlyInflationDelta(annualImpact)}
              <span className="text-xs font-normal text-[#76777d]">/ano</span>
            </div>
            <p className="text-xs text-[#45464d] mt-1">
              Projeção sob a premissa de manutenção do gasto mensal, sem dupla contagem de taxas.
            </p>
          </div>
          <div className="pt-2 border-t border-[#eff4ff] text-[11px] font-mono text-[#76777d]">
            Fórmula: Impacto Mensal × 12
          </div>
        </div>

        {/* Card 3: Renda Necessária para Preservar Poder de Compra */}
        <div className="bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase text-[#45464d] font-semibold">
              {isBiz
                ? 'Faturamento de Equilíbrio'
                : isStudent
                  ? 'Renda / Auxílio de Equilíbrio'
                  : 'Salário de Equilíbrio'}
            </span>
            <span className="w-8 h-8 rounded-lg bg-[#eff4ff] flex items-center justify-center text-[#006a61]">
              <span className="material-symbols-outlined text-[18px]">balance</span>
            </span>
          </div>
          <div className="my-3">
            <div className="text-2xl xl:text-3xl font-bold font-mono tracking-tight text-[#006a61]">
              {hasNoOwnIncome
                ? 'Sem renda própria'
                : hasValidSimIncome
                  ? `R$ ${formatMoneyBR(incomeCalc.neededIncome)}`
                  : 'Não informada'}
            </div>
            <p className="text-xs text-[#45464d] mt-1">
              {hasNoOwnIncome
                ? 'Perfil configurado sem renda própria — acompanhamento focado exclusivamente nos gastos.'
                : hasValidSimIncome
                  ? 'Valor necessário para empatar com a variação de preços e preservar seu padrão.'
                  : 'Informe o valor inicial e atual abaixo para apurar o ponto de equilíbrio.'}
            </p>
          </div>
          <div className="pt-2 border-t border-[#eff4ff] text-[11px] font-mono text-[#76777d]">
            {hasNoOwnIncome
              ? 'Sem divisão ou déficit salarial'
              : `Fórmula: Base Inicial × (1 + ${activeRatePercent.toFixed(2).replace('.', ',')}%)`}
          </div>
        </div>

        {/* Card 4: Saldo Real da Família */}
        <div className="bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase text-[#45464d] font-semibold">
              {isBiz ? 'Saldo Estimado do Negócio' : 'Saldo Real no Bolso'}
            </span>
            <span
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                hasNoOwnIncome || !hasValidSimIncome
                  ? 'bg-[#eff4ff] text-[#45464d]'
                  : incomeCalc.hasLoss
                  ? 'bg-[#ffdad6]/40 text-[#ba1a1a]'
                  : 'bg-[#86f2e4]/30 text-[#006a61]'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {hasNoOwnIncome || !hasValidSimIncome
                  ? 'account_balance'
                  : incomeCalc.hasLoss
                    ? 'money_off'
                    : 'attach_money'}
              </span>
            </span>
          </div>
          <div className="my-3">
            <div
              className={`text-2xl xl:text-3xl font-bold font-mono tracking-tight ${
                hasNoOwnIncome || !hasValidSimIncome
                  ? 'text-[#0b1c30]'
                  : incomeCalc.hasLoss
                  ? 'text-[#ba1a1a]'
                  : 'text-[#006a61]'
              }`}
            >
              {hasNoOwnIncome
                ? 'Sem renda própria'
                : hasValidSimIncome
                  ? formatSignedCurrencyBR(incomeCalc.differenceReais)
                  : 'Aguardando'}
            </div>
            <p className="text-xs text-[#45464d] mt-1">
              {hasNoOwnIncome
                ? 'Sem renda própria informada; acompanhe a variação dos seus gastos e sobras abaixo.'
                : !hasValidSimIncome
                  ? hasRegisteredIncome
                    ? 'Preencha um valor inicial válido para calcular a diferença.'
                    : 'Cadastre os valores abaixo para detectar ganho ou perda real.'
                  : incomeCalc.hasLoss
                    ? `${modeCopy.incomeTermSingular} atual abaixo do necessário para acompanhar a inflação.`
                    : `${modeCopy.incomeTermSingular} acompanhou a inflação com ganho real.`}
            </p>
          </div>
          <div className="pt-2 border-t border-[#eff4ff] text-[11px] font-mono text-[#76777d]">
            {isBiz ? modeCopy.surplusNotice : 'Fórmula: Valor Atual - Valor de Equilíbrio'}
          </div>
        </div>
      </div>

      {/* Faixa de Transparência de Sobras (Informada x Estimada x Calculada) */}
      {surplusBreakdown && (
        <div className="bg-[#ffffff] rounded-2xl p-4 sm:p-5 border border-[#eff4ff] shadow-sm flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0b1c30]">
              Comparativo de Sobra Mensal (Transparência dos Dados)
            </span>
            {surplusBreakdown.isBusinessEstimateNotice && (
              <span className="px-2.5 py-0.5 rounded-full bg-[#fef3c7] text-[#92400e] font-mono text-[11px] font-semibold">
                {modeCopy.surplusNotice}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#eff4ff]/60 border border-[#e5eeff]">
              <span className="font-mono text-[11px] text-[#76777d] block">Sobra informada no questionário</span>
              <span className="font-mono text-sm font-bold text-[#0b1c30]">
                {surplusBreakdown.reportedMonthlySurplus !== null
                  ? `R$ ${formatMoneyBR(surplusBreakdown.reportedMonthlySurplus)}`
                  : 'Não informada'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#eff4ff]/60 border border-[#e5eeff]">
              <span className="font-mono text-[11px] text-[#76777d] block">Sobra estimada (renda − gasto total estimado)</span>
              <span className="font-mono text-sm font-bold text-[#0b1c30]">
                {surplusBreakdown.estimatedMonthlySurplus !== null
                  ? `R$ ${formatMoneyBR(surplusBreakdown.estimatedMonthlySurplus)}`
                  : 'Não apurada'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#eff4ff]/60 border border-[#e5eeff]">
              <span className="font-mono text-[11px] text-[#76777d] block">Saldo efetivo calculado (renda − cesta)</span>
              <span className="font-mono text-sm font-bold text-[#006a61]">
                {hasNoOwnIncome
                  ? 'Sem renda própria'
                  : surplusBreakdown.effectiveCalculatedBalance !== null
                    ? formatSignedCurrencyBR(surplusBreakdown.effectiveCalculatedBalance)
                    : 'Aguardando renda'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Seção Interativa: Parâmetros de Renda & Gastos Editáveis */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Painel de Edição da Renda e Gastos (6 colunas) */}
        <div className="lg:col-span-6 bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#eff4ff]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#eff4ff] flex items-center justify-center text-[#0b1c30]">
                <span className="material-symbols-outlined text-[20px]">
                  {isDemo ? 'lock' : 'tune'}
                </span>
              </div>
              <div>
                <h3 className="text-base font-bold text-[#0b1c30]">
                  {isBiz
                    ? 'Parâmetros de Faturamento e Custos'
                    : isStudent
                      ? 'Parâmetros Financeiros Estudantis'
                      : 'Parâmetros Financeiros da Casa'}
                </h3>
                <p className="text-xs text-[#45464d]">
                  {isDemo
                    ? 'Parâmetros ilustrativos bloqueados para edição no modo demonstração.'
                    : isBiz
                    ? 'Informe faturamento inicial e atual para medir a pressão nos custos.'
                    : isStudent
                      ? 'Se possuir renda, bolsa ou auxílio, informe os valores abaixo para acompanhar o poder de compra.'
                      : 'Altere a renda e os gastos para simular o impacto financeiro em tempo real.'}
                </p>
              </div>
            </div>
          </div>

          <fieldset
            disabled={isDemo}
            title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
            className={`flex flex-col gap-4 border-0 p-0 m-0 min-w-0 ${
              isDemo ? 'opacity-70 [&_input]:cursor-not-allowed [&_button]:cursor-not-allowed' : ''
            }`}
          >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-mono text-[#45464d] font-medium">
                {isBiz
                  ? 'Faturamento Inicial (R$):'
                  : isStudent
                    ? 'Renda / Auxílio no Início do Período (R$):'
                    : 'Renda Mensal no Início do Período (R$):'}
              </label>
              <input
                type="number"
                min="0"
                step="100"
                disabled={isDemo}
                readOnly={isDemo}
                value={initialIncomeInput}
                onChange={(e) => {
                  if (isDemo || !canEditData()) return;
                  setInitialIncomeInput(Math.max(0, parseFloat(e.target.value) || 0));
                }}
                placeholder="Ex: 5000"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono font-bold text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
              <label className="text-[11px] font-mono text-[#76777d] mt-1">
                Data de referência inicial:
              </label>
              <input
                type="date"
                disabled={isDemo}
                readOnly={isDemo}
                value={initialDateInput}
                onChange={(e) => {
                  if (isDemo || !canEditData()) return;
                  setInitialDateInput(e.target.value);
                }}
                className="h-9 px-3 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-mono text-[#45464d] font-medium">
                {modeCopy.incomeFieldLabel} (R$):
              </label>
              <input
                type="number"
                min="0"
                step="100"
                disabled={isDemo}
                readOnly={isDemo}
                value={currentIncomeInput}
                onChange={(e) => {
                  if (isDemo || !canEditData()) return;
                  setCurrentIncomeInput(Math.max(0, parseFloat(e.target.value) || 0));
                }}
                placeholder="Ex: 5500"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono font-bold text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
              <label className="text-[11px] font-mono text-[#76777d] mt-1">
                Data de referência atual:
              </label>
              <input
                type="date"
                disabled={isDemo}
                readOnly={isDemo}
                value={finalDateInput}
                onChange={(e) => {
                  if (isDemo || !canEditData()) return;
                  setFinalDateInput(e.target.value);
                }}
                className="h-9 px-3 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
              <span className="text-[11px] text-[#76777d]">
                {nominalIncomeChangePercent !== null
                  ? `Reajuste (${formatDateRangeLabel(initialDateInput, finalDateInput)}): ${formatSignedPercent(nominalIncomeChangePercent)} (${formatSignedCurrencyBR(nominalIncomeChangeReais)})`
                  : 'Informe a renda inicial (> R$ 0) para apurar o reajuste nominal.'}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-2 border-t border-[#eff4ff]">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="text-xs font-mono text-[#45464d] font-medium">
                Gasto Mensal de Referência:
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isDemo}
                  onClick={() => {
                    if (isDemo || !canEditData()) return;
                    setUseCustomSpend(false);
                  }}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                    isDemo ? 'cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    !useCustomSpend ? 'bg-[#131b2e] text-[#ffffff]' : 'bg-[#eff4ff] text-[#45464d]'
                  }`}
                >
                  Da Cesta (R$ {formatMoneyBR(basketSpend)})
                </button>
                <button
                  type="button"
                  disabled={isDemo}
                  onClick={() => {
                    if (isDemo || !canEditData()) return;
                    if (customSpend <= 0 && basketSpend > 0) {
                      setCustomSpend(basketSpend);
                    }
                    setUseCustomSpend(true);
                  }}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                    isDemo ? 'cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    useCustomSpend ? 'bg-[#131b2e] text-[#ffffff]' : 'bg-[#eff4ff] text-[#45464d]'
                  }`}
                >
                  Personalizado
                </button>
              </div>
            </div>

            {useCustomSpend && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 mt-1">
                <input
                  type="range"
                  min="0"
                  max="30000"
                  step="250"
                  disabled={isDemo}
                  value={Math.min(30000, Math.max(0, customSpend))}
                  onChange={(e) => {
                    if (isDemo || !canEditData()) return;
                    setCustomSpend(parseFloat(e.target.value) || 0);
                  }}
                  className="w-full sm:flex-1 accent-[#000000] cursor-pointer"
                />
                <input
                  type="number"
                  min="0"
                  step="100"
                  disabled={isDemo}
                  readOnly={isDemo}
                  value={customSpend}
                  onChange={(e) => {
                    if (isDemo || !canEditData()) return;
                    setCustomSpend(Math.max(0, parseFloat(e.target.value) || 0));
                  }}
                  className="w-full sm:w-32 h-10 sm:h-9 px-3 sm:px-2 rounded-lg border border-[#c6c6cd] text-xs font-mono text-right font-bold text-[#0b1c30]"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#eff4ff]">
            <span className="text-xs text-[#76777d]">
              {isDemo
                ? 'Modo demonstração (somente leitura)'
                : 'Cálculos reagem instantaneamente às alterações'}
            </span>
            <button
              type="button"
              onClick={handleSaveIncome}
              disabled={isDemo || isSavingIncome}
              aria-disabled={isDemo || isSavingIncome}
              title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
              className={`w-full sm:w-auto min-h-[44px] sm:min-h-0 sm:h-9 px-4 rounded-lg text-xs font-mono font-semibold transition-all shadow-sm inline-flex items-center justify-center gap-1.5 ${
                isDemo
                  ? 'bg-[#dce9ff] text-[#76777d] opacity-60 cursor-not-allowed'
                  : 'bg-[#000000] text-[#ffffff] hover:bg-[#213145] cursor-pointer disabled:opacity-60'
              }`}
            >
              {isDemo && (
                <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                  lock
                </span>
              )}
              <span>{isSavingIncome ? 'Salvando...' : 'Salvar Parâmetros'}</span>
            </button>
          </div>
          </fieldset>
        </div>

        {/* Comparação Lado a Lado das 3 Perspectivas (6 colunas) */}
        <div className="lg:col-span-6 bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#eff4ff]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#eff4ff] flex items-center justify-center text-[#497cff]">
                <span className="material-symbols-outlined text-[20px]">compare_arrows</span>
              </div>
              <div>
                <h3 className="text-base font-bold text-[#0b1c30]">
                  Comparativo entre Metodologias
                </h3>
                <p className="text-xs text-[#45464d]">
                  Veja como cada método enxerga o mesmo orçamento familiar.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {/* Perspectiva 1: IPCA Oficial IBGE */}
            <button
              type="button"
              onClick={() => setPerspective('ipca-oficial')}
              className={`w-full text-left p-4 rounded-xl border-2 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 ${
                perspective === 'ipca-oficial'
                  ? 'border-[#497cff] bg-[#eff4ff]/60'
                  : 'border-[#eff4ff] hover:border-[#c6c6cd] bg-[#ffffff]'
              }`}
            >
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-bold text-[#0b1c30]">
                  1. Pelo IPCA Oficial do IBGE ({formatSignedPercent(summary.ipcaIBGE12M)})
                </span>
                <span className="text-xs text-[#45464d] mt-0.5">
                  Média estatística do país para famílias de 1 a 40 salários mínimos.
                </span>
              </div>
              <div className="sm:text-right shrink-0">
                <span
                  className={`font-mono font-bold text-sm block ${
                    officialMonthlyImpact < 0 ? 'text-[#006a61]' : 'text-[#ba1a1a]'
                  }`}
                >
                  {renderMonthlyInflationDelta(officialMonthlyImpact)}
                  <span className="text-[10px] text-[#76777d]">/mês</span>
                </span>
                <span className="font-mono text-[11px] text-[#76777d]">
                  {renderMonthlyInflationDelta(officialMonthlyImpact * 12, '/ano')}
                </span>
              </div>
            </button>

            {/* Perspectiva 2: IPCA-Casa (Ponderado pela Cesta Pessoal) */}
            <button
              type="button"
              onClick={() => setPerspective('ipca-casa')}
              className={`w-full text-left p-4 rounded-xl border-2 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 ${
                perspective === 'ipca-casa'
                  ? 'border-[#000000] bg-[#eff4ff]/60'
                  : 'border-[#eff4ff] hover:border-[#c6c6cd] bg-[#ffffff]'
              }`}
            >
              <div className="flex flex-col min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-bold text-[#0b1c30]">
                    2. Pelo IPCA-Casa ({formatSignedPercent(summary.ipcaCasa12M)})
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-[#006a61] text-[#ffffff]">
                    Sua Cesta
                  </span>
                </div>
                <span className="text-xs text-[#45464d] mt-0.5">
                  Fórmula de Laspeyres aplicando a ponderação real dos seus hábitos.
                </span>
              </div>
              <div className="sm:text-right shrink-0">
                <span
                  className={`font-mono font-bold text-sm block ${
                    personalMonthlyImpact < 0 ? 'text-[#006a61]' : 'text-[#ba1a1a]'
                  }`}
                >
                  {renderMonthlyInflationDelta(personalMonthlyImpact)}
                  <span className="text-[10px] text-[#76777d]">/mês</span>
                </span>
                <span className="font-mono text-[11px] text-[#76777d]">
                  {renderMonthlyInflationDelta(personalMonthlyImpact * 12, '/ano')}
                </span>
              </div>
            </button>

            {/* Perspectiva 3: Variação Real Efetiva dos Itens */}
            <button
              type="button"
              onClick={() => setPerspective('variacao-cesta')}
              className={`w-full text-left p-4 rounded-xl border-2 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 ${
                perspective === 'variacao-cesta'
                  ? 'border-[#006a61] bg-[#86f2e4]/15'
                  : 'border-[#eff4ff] hover:border-[#c6c6cd] bg-[#ffffff]'
              }`}
            >
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-bold text-[#0b1c30]">
                  3. Diferença Direta nos Preços Registrados
                </span>
                <span className="text-xs text-[#45464d] mt-0.5">
                  Soma em reais da diferença direta entre o preço novo e antigo multiplicado pelas quantidades.
                </span>
              </div>
              <div className="sm:text-right shrink-0">
                <span
                  className={`font-mono font-bold text-sm block ${
                    observedBasketDiff < 0 ? 'text-[#006a61]' : 'text-[#0b1c30]'
                  }`}
                >
                  {renderMonthlyInflationDelta(observedBasketDiff)}
                  <span className="text-[10px] text-[#76777d]">/mês</span>
                </span>
                <span className="font-mono text-[11px] text-[#76777d]">
                  {observedBasketDiff === 0 ? 'Sem diferença direta' : 'Observado nos itens'}
                </span>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Decomposição do Impacto por Categorias e Maiores Vilões em R$ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Categorias que mais pesam (7 colunas) */}
        <div className="lg:col-span-7 bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#eff4ff]">
            <div>
              <h3 className="text-base font-bold text-[#0b1c30]">
                Categorias que Mais Pressionam o Orçamento
              </h3>
              <p className="text-xs text-[#45464d]">
                Distribuição do gasto mensal e contribuição na alta do custo de vida.
              </p>
            </div>
            <span className="text-xs font-mono text-[#76777d]">Em Reais e %</span>
          </div>

          {summary.groupContributions.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#eff4ff]/50 text-center text-xs text-[#76777d] font-mono">
              {hasBasketItems
                ? 'Nenhum grupo com gasto mensal ativo.'
                : 'Cadastre itens na sua cesta familiar para decompor os gastos por categoria.'}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {summary.groupContributions.map((grp) => (
                <div key={grp.group} className="flex flex-col gap-1.5 p-3 rounded-xl bg-[#eff4ff]/40">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs">
                    <span className="font-semibold text-[#0b1c30] flex items-center gap-2 min-w-0">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: grp.color }} />
                      <span className="truncate">{grp.group}</span>
                    </span>
                    <span className="font-mono font-bold text-[#0b1c30] whitespace-nowrap">
                      R$ {formatMoneyBR(grp.totalSpend)}{' '}
                      <span className="text-[#76777d] font-normal">({grp.weightPercent.toFixed(1).replace('.', ',')}%)</span>
                    </span>
                  </div>

                  <div className="w-full bg-[#eff4ff] h-2 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${Math.min(100, grp.weightPercent)}%`, backgroundColor: grp.color }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono text-[#76777d]">
                    <span>{grp.itemCount} {grp.itemCount === 1 ? 'item monitorado' : 'itens monitorados'}</span>
                    <span
                      className={`font-semibold ${
                        grp.weightedContribution < 0
                          ? 'text-[#006a61]'
                          : grp.weightedContribution > 0
                          ? 'text-[#ba1a1a]'
                          : 'text-[#45464d]'
                      }`}
                    >
                      Contribuição: {formatSignedPP(grp.weightedContribution)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Top Itens com Maior Impacto em Reais (5 colunas) */}
        <div className="lg:col-span-5 bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#eff4ff]">
            <div>
              <h3 className="text-base font-bold text-[#0b1c30]">
                Itens com Maior Peso no Bolso
              </h3>
              <p className="text-xs text-[#45464d]">
                Os produtos e serviços que mais encareceram seu orçamento.
              </p>
            </div>
            <span className="material-symbols-outlined text-[#ba1a1a] text-[20px]">warning</span>
          </div>

          {summary.topVillains.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#eff4ff]/50 text-center text-xs text-[#76777d] font-mono">
              {hasBasketItems
                ? 'Cadastre o preço anterior dos itens para identificar os vilões de preço em R$.'
                : 'Nenhum item monitorado ainda na cesta familiar.'}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 max-h-[480px] overflow-y-auto pr-1">
              {summary.topVillains.slice(0, 6).map((item, idx) => {
                const changePct = item.priceChangePercent ?? 0;
                const itemImpactReais = item.monthlySpend * (changePct / 100);
                const isRelief = item.weightedContribution < 0 || changePct < 0;
                return (
                  <div
                    key={item.id}
                    className="p-3 rounded-xl bg-[#eff4ff]/40 border border-[#e5eeff] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-5 h-5 rounded-full bg-[#0b1c30] text-[#ffffff] font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <div className="flex flex-col truncate">
                        <span className="text-xs font-semibold text-[#0b1c30] truncate">{item.name}</span>
                        <span className="text-[11px] text-[#76777d] font-mono">
                          Gasto: R$ {formatMoneyBR(item.monthlySpend)} • Var.: {formatSignedPercent(changePct, 1)}
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono">
                      <span
                        className={`text-xs font-bold block ${
                          isRelief ? 'text-[#006a61]' : 'text-[#ba1a1a]'
                        }`}
                      >
                        {formatSignedCurrencyBR(itemImpactReais)}
                      </span>
                      <span className="text-[10px] text-[#76777d]">
                        {formatSignedPP(item.weightedContribution)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
