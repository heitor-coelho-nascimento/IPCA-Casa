import React, { useMemo, useState } from 'react';
import {
  calculatePixVsCard,
  createDefaultPixVsCardInput,
  parseLocaleNumber,
  REGRESSIVE_IR_BRACKETS,
  roundCents,
  TAX_TABLE_METADATA,
  type CashbackBaseType,
  type CashbackMode,
  type CustomTaxRegime,
  type InvestmentProductType,
  type PixInputMode,
  type PixVsCardInput,
  type RatePeriodicity,
  type RateReferenceType,
} from '../services/pixVsCard';
import { formatCurrencyBR, formatPercentBR } from '../utils/formatters';
import { DEMO_LOCKED_TOOLTIP, canEditData } from '../services/demoPermissions';

interface PixVsCardViewProps {
  isDemo?: boolean;
}

interface FormStrings {
  originalPrice: string;
  pixPrice: string;
  pixDiscountPercent: string;
  installmentsCount: string;
  installmentAmount: string;
  firstDueDays: string;
  annualReferenceRatePercent: string;
  cdiPercentage: string;
  customRatePercent: string;
  customIrRatePercent: string;
  cashbackValue: string;
  cashbackEligibleAmount: string;
  cashbackReceiptDays: string;
  cashbackCapReais: string;
  pointsQuantity: string;
  pointsValuePerThousand: string;
  pointsConversionFee: string;
  pointsReceiptDays: string;
}

function formatInputDecimal(val: number, decimals = 2): string {
  if (!Number.isFinite(val)) return '';
  return val.toFixed(decimals).replace('.', ',');
}

function buildInitialStrings(defaults: PixVsCardInput): FormStrings {
  const discountPct =
    defaults.originalPrice > 0
      ? ((defaults.originalPrice - defaults.pixPrice) / defaults.originalPrice) * 100
      : 0;
  return {
    originalPrice: formatInputDecimal(defaults.originalPrice),
    pixPrice: formatInputDecimal(defaults.pixPrice),
    pixDiscountPercent: formatInputDecimal(discountPct),
    installmentsCount: String(defaults.installmentsCount),
    installmentAmount: formatInputDecimal(defaults.installmentAmount),
    firstDueDays: String(defaults.firstDueDays),
    annualReferenceRatePercent: formatInputDecimal(defaults.annualReferenceRatePercent),
    cdiPercentage: String(defaults.cdiPercentage),
    customRatePercent: formatInputDecimal(defaults.customRatePercent),
    customIrRatePercent: formatInputDecimal(defaults.customIrRatePercent, 1),
    cashbackValue: formatInputDecimal(defaults.cashback.value),
    cashbackEligibleAmount: formatInputDecimal(defaults.cashback.eligibleAmount ?? defaults.originalPrice),
    cashbackReceiptDays: String(defaults.cashback.receiptDays),
    cashbackCapReais: defaults.cashback.capReais !== null ? formatInputDecimal(defaults.cashback.capReais) : '',
    pointsQuantity: defaults.points.quantity > 0 ? String(defaults.points.quantity) : '',
    pointsValuePerThousand:
      defaults.points.valuePerThousandReais !== null
        ? formatInputDecimal(defaults.points.valuePerThousandReais)
        : '',
    pointsConversionFee:
      defaults.points.conversionFeeReais > 0
        ? formatInputDecimal(defaults.points.conversionFeeReais)
        : '0,00',
    pointsReceiptDays: String(defaults.points.receiptDays),
  };
}

const INVESTMENT_PRODUCT_OPTIONS: Array<{
  id: InvestmentProductType;
  label: string;
  shortTax: string;
}> = [
  { id: 'cdb', label: 'CDB (liquidez diária)', shortTax: 'IR regressivo + IOF (< 30d)' },
  { id: 'tesouro_selic', label: 'Tesouro Selic', shortTax: 'IR regressivo + IOF (< 30d)' },
  { id: 'lci', label: 'LCI', shortTax: 'Isento de IR e IOF' },
  { id: 'lca', label: 'LCA', shortTax: 'Isento de IR e IOF' },
  { id: 'poupanca', label: 'Poupança', shortTax: 'Isento · aniversário mensal' },
  { id: 'fundo_renda_fixa', label: 'Fundos de investimento', shortTax: 'IR regressivo + IOF (< 30d)' },
  { id: 'conta_remunerada', label: 'Contas remuneradas', shortTax: 'IR regressivo + IOF (< 30d)' },
  { id: 'outro', label: 'Outros produtos personalizados', shortTax: 'Regime configurável' },
];

const QUICK_INSTALLMENTS = [1, 3, 6, 10, 12];
const QUICK_FIRST_DUE_DAYS = [0, 15, 30, 40];

export const PixVsCardView: React.FC<PixVsCardViewProps> = ({ isDemo = false }) => {
  const initialDefaults = useMemo(() => createDefaultPixVsCardInput(), []);

  const [form, setForm] = useState<FormStrings>(() => buildInitialStrings(initialDefaults));
  const [pixInputMode, setPixInputMode] = useState<PixInputMode>('discount');
  const [installmentManuallyEdited, setInstallmentManuallyEdited] = useState(false);

  // Configurações avançadas (recolhidas por padrão)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showCashFlow, setShowCashFlow] = useState(false);
  const [showMethodology, setShowMethodology] = useState(false);

  const [keepMoneyInvested, setKeepMoneyInvested] = useState<boolean>(
    initialDefaults.keepMoneyInvested
  );
  const [investmentType, setInvestmentType] = useState<InvestmentProductType>(
    initialDefaults.investmentType
  );
  const [rateReference, setRateReference] = useState<RateReferenceType>(
    initialDefaults.rateReference
  );
  const [customRatePeriod, setCustomRatePeriod] = useState<RatePeriodicity>(
    initialDefaults.customRatePeriod
  );
  const [customTaxRegime, setCustomTaxRegime] = useState<CustomTaxRegime>(
    initialDefaults.customTaxRegime
  );

  const [cashbackEnabled, setCashbackEnabled] = useState<boolean>(initialDefaults.cashback.enabled);
  const [cashbackMode, setCashbackMode] = useState<CashbackMode>(initialDefaults.cashback.mode);
  const [cashbackBase, setCashbackBase] = useState<CashbackBaseType>(initialDefaults.cashback.base);

  const [pointsEnabled, setPointsEnabled] = useState<boolean>(initialDefaults.points.enabled);

  const handleOriginalPriceChange = (raw: string) => {
    if (isDemo || !canEditData()) return;
    const parsedOriginal = parseLocaleNumber(raw);
    setForm((prev) => {
      const next: FormStrings = { ...prev, originalPrice: raw };
      if (Number.isFinite(parsedOriginal) && parsedOriginal > 0) {
        if (pixInputMode === 'discount') {
          const disc = parseLocaleNumber(prev.pixDiscountPercent);
          if (Number.isFinite(disc)) {
            const syncedPix = Math.max(0, roundCents(parsedOriginal * (1 - disc / 100)));
            next.pixPrice = formatInputDecimal(syncedPix);
          }
        } else {
          const pixVal = parseLocaleNumber(prev.pixPrice);
          if (Number.isFinite(pixVal)) {
            const syncedDisc = ((parsedOriginal - pixVal) / parsedOriginal) * 100;
            next.pixDiscountPercent = formatInputDecimal(syncedDisc);
          }
        }

        if (!installmentManuallyEdited) {
          const count = Math.trunc(parseLocaleNumber(prev.installmentsCount));
          if (Number.isFinite(count) && count >= 1) {
            next.installmentAmount = formatInputDecimal(roundCents(parsedOriginal / count));
          }
        }
      }
      return next;
    });
  };

  const handlePixPriceChange = (raw: string) => {
    if (isDemo || !canEditData()) return;
    setPixInputMode('price');
    const parsedPix = parseLocaleNumber(raw);
    setForm((prev) => {
      const next: FormStrings = { ...prev, pixPrice: raw };
      const orig = parseLocaleNumber(prev.originalPrice);
      if (Number.isFinite(orig) && orig > 0 && Number.isFinite(parsedPix)) {
        const syncedDisc = ((orig - parsedPix) / orig) * 100;
        next.pixDiscountPercent = formatInputDecimal(syncedDisc);
      }
      return next;
    });
  };

  const handlePixDiscountChange = (raw: string) => {
    if (isDemo || !canEditData()) return;
    setPixInputMode('discount');
    const parsedDisc = parseLocaleNumber(raw);
    setForm((prev) => {
      const next: FormStrings = { ...prev, pixDiscountPercent: raw };
      const orig = parseLocaleNumber(prev.originalPrice);
      if (Number.isFinite(orig) && orig > 0 && Number.isFinite(parsedDisc)) {
        const syncedPix = Math.max(0, roundCents(orig * (1 - parsedDisc / 100)));
        next.pixPrice = formatInputDecimal(syncedPix);
      }
      return next;
    });
  };

  const handleInstallmentsCountChange = (raw: string) => {
    if (isDemo || !canEditData()) return;
    const parsedCount = parseLocaleNumber(raw);
    setForm((prev) => {
      const next: FormStrings = { ...prev, installmentsCount: raw };
      const orig = parseLocaleNumber(prev.originalPrice);
      if (
        !installmentManuallyEdited &&
        Number.isFinite(orig) &&
        orig > 0 &&
        Number.isFinite(parsedCount) &&
        Number.isInteger(parsedCount) &&
        parsedCount >= 1
      ) {
        next.installmentAmount = formatInputDecimal(roundCents(orig / parsedCount));
      }
      return next;
    });
  };

  const handleInstallmentAmountChange = (raw: string) => {
    if (isDemo || !canEditData()) return;
    setInstallmentManuallyEdited(true);
    setForm((prev) => ({ ...prev, installmentAmount: raw }));
  };

  const handleSplitWithoutInterest = () => {
    if (isDemo || !canEditData()) return;
    const orig = parseLocaleNumber(form.originalPrice);
    const count = Math.trunc(parseLocaleNumber(form.installmentsCount));
    if (Number.isFinite(orig) && orig > 0 && Number.isFinite(count) && count >= 1) {
      setInstallmentManuallyEdited(false);
      setForm((prev) => ({
        ...prev,
        installmentAmount: formatInputDecimal(roundCents(orig / count)),
      }));
    }
  };

  const handleInvestmentTypeChange = (nextType: InvestmentProductType) => {
    if (isDemo || !canEditData()) return;
    setInvestmentType(nextType);
    if (nextType === 'poupanca') {
      setRateReference('custom');
      setCustomRatePeriod('monthly');
      setForm((prev) => ({ ...prev, customRatePercent: '0,50' }));
    } else if (nextType === 'tesouro_selic') {
      setRateReference('selic');
    } else if (nextType === 'cdb' || nextType === 'lci' || nextType === 'lca' || nextType === 'conta_remunerada') {
      setRateReference('cdi');
    }
  };

  const handleReset = () => {
    if (isDemo || !canEditData()) return;
    const fresh = createDefaultPixVsCardInput();
    setForm(buildInitialStrings(fresh));
    setPixInputMode('discount');
    setInstallmentManuallyEdited(false);
    setKeepMoneyInvested(fresh.keepMoneyInvested);
    setInvestmentType(fresh.investmentType);
    setRateReference(fresh.rateReference);
    setCustomRatePeriod(fresh.customRatePeriod);
    setCustomTaxRegime(fresh.customTaxRegime);
    setCashbackEnabled(fresh.cashback.enabled);
    setCashbackMode(fresh.cashback.mode);
    setCashbackBase(fresh.cashback.base);
    setPointsEnabled(fresh.points.enabled);
  };

  const updateFormField = <K extends keyof FormStrings>(field: K, value: FormStrings[K]) => {
    if (isDemo || !canEditData()) return;
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const engineInput = useMemo<PixVsCardInput>(() => {
    const parseIntStrict = (raw: string): number => {
      const n = parseLocaleNumber(raw);
      return Number.isFinite(n) ? n : Number.NaN;
    };

    const parsedCap = form.cashbackCapReais.trim()
      ? parseLocaleNumber(form.cashbackCapReais)
      : null;

    const parsedPointsVal = form.pointsValuePerThousand.trim()
      ? parseLocaleNumber(form.pointsValuePerThousand)
      : null;

    const parsedPointsFee = form.pointsConversionFee.trim()
      ? parseLocaleNumber(form.pointsConversionFee)
      : 0;

    return {
      originalPrice: parseLocaleNumber(form.originalPrice),
      pixPrice: parseLocaleNumber(form.pixPrice),
      installmentsCount: parseIntStrict(form.installmentsCount),
      installmentAmount: parseLocaleNumber(form.installmentAmount),
      firstDueDays: parseIntStrict(form.firstDueDays),

      keepMoneyInvested,
      investmentType,
      rateReference,
      annualReferenceRatePercent: parseLocaleNumber(form.annualReferenceRatePercent),
      cdiPercentage: parseLocaleNumber(form.cdiPercentage),
      customRatePercent: parseLocaleNumber(form.customRatePercent),
      customRatePeriod,
      customTaxRegime,
      customIrRatePercent: parseLocaleNumber(form.customIrRatePercent),

      cashback: {
        enabled: cashbackEnabled,
        mode: cashbackMode,
        value: cashbackEnabled ? parseLocaleNumber(form.cashbackValue) : 0,
        base: cashbackBase,
        eligibleAmount:
          cashbackBase === 'eligible_amount'
            ? parseLocaleNumber(form.cashbackEligibleAmount)
            : undefined,
        receiptDays: cashbackEnabled ? parseIntStrict(form.cashbackReceiptDays) : 0,
        capReais: cashbackEnabled ? parsedCap : null,
      },
      points: {
        enabled: pointsEnabled,
        quantity: pointsEnabled ? parseLocaleNumber(form.pointsQuantity || '0') : 0,
        valuePerThousandReais: pointsEnabled ? parsedPointsVal : null,
        conversionFeeReais: pointsEnabled ? parsedPointsFee : 0,
        receiptDays: pointsEnabled ? parseIntStrict(form.pointsReceiptDays) : 0,
      },
    };
  }, [
    form,
    keepMoneyInvested,
    investmentType,
    rateReference,
    customRatePeriod,
    customTaxRegime,
    cashbackEnabled,
    cashbackMode,
    cashbackBase,
    pointsEnabled,
  ]);

  const result = useMemo(() => calculatePixVsCard(engineInput), [engineInput]);

  const fieldErrorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const err of result.errors) {
      if (!map[err.field]) {
        map[err.field] = err.message;
      }
    }
    return map;
  }, [result.errors]);

  const bannerTone = !result.isValid
    ? {
        bg: 'bg-[#131b2e]',
        border: 'border-[#213145]',
        accentText: 'text-[#ffb4ab]',
        kicker: 'Dados incompletos ou inválidos',
      }
    : result.recommendation === 'pix'
      ? {
          bg: 'bg-[#0b2926]',
          border: 'border-[#006a61]',
          accentText: 'text-[#86f2e4]',
          kicker: 'Resultado da análise financeira',
        }
      : result.recommendation === 'card'
        ? {
            bg: 'bg-[#131b2e]',
            border: 'border-[#497cff]/60',
            accentText: 'text-[#a9c4ff]',
            kicker: 'Resultado da análise financeira',
          }
        : {
            bg: 'bg-[#1b2438]',
            border: 'border-[#45464d]',
            accentText: 'text-[#dce9ff]',
            kicker: 'Resultado da análise financeira',
          };

  const activeAdvancedSummary = useMemo(() => {
    const parts: string[] = [];
    if (!keepMoneyInvested) {
      parts.push('Sem investimento (0%)');
    } else {
      parts.push(result.taxPolicy.label);
      parts.push(`${formatPercentBR(result.rates.grossAnnualRate * 100)} a.a.`);
    }
    if (cashbackEnabled && result.benefits.cashbackNominal > 0) {
      parts.push(`Cashback ${formatCurrencyBR(result.benefits.cashbackNominal)}`);
    }
    if (pointsEnabled && result.benefits.pointsNetNominal > 0) {
      parts.push(`Pontos ${formatCurrencyBR(result.benefits.pointsNetNominal)}`);
    }
    return parts.join(' · ');
  }, [keepMoneyInvested, result, cashbackEnabled, pointsEnabled]);

  return (
    <div className="flex flex-col w-full">
      <div className="px-4 sm:px-6 lg:px-12 py-5 sm:py-6 flex flex-col gap-6 max-w-[1440px] mx-auto w-full">
        {/* Cabeçalho da Ferramenta */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#e5eeff] pb-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-[#45464d] font-mono">
              <span>Decisão Financeira</span>
              <span aria-hidden="true">·</span>
              <span>Valor Presente &amp; Fluxo de Caixa</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0b1c30] tracking-tight mt-1">
              PIX OU CARTÃO?
            </h1>
            <p className="text-sm text-[#45464d] mt-1 max-w-2xl leading-relaxed">
              Descubra com precisão se compensa pagar à vista no PIX ou parcelar no cartão mantendo o dinheiro aplicado — já considerando IR regressivo, IOF abaixo de 30 dias, juros embutidos e benefícios.
            </p>
          </div>

          <button
            type="button"
            onClick={handleReset}
            disabled={isDemo}
            aria-disabled={isDemo}
            title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
            className={`min-h-[44px] sm:min-h-0 sm:h-10 px-4 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs sm:text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              isDemo
                ? 'text-[#76777d] opacity-60 cursor-not-allowed'
                : 'hover:border-[#0b1c30] text-[#0b1c30] cursor-pointer'
            }`}
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              {isDemo ? 'lock' : 'restart_alt'}
            </span>
            <span>Restaurar padrão</span>
          </button>
        </div>

        {/* Layout Principal: Formulário à esquerda (5 cols) e Resultado à direita (7 cols) em desktop */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* COLUNA DE ENTRADAS */}
          <div className="lg:col-span-5 flex flex-col gap-5 min-w-0">
            {/* Etapa 1: Comparação básica */}
            <section
              aria-labelledby="pix-card-basic-heading"
              className="bg-[#ffffff] rounded-xl p-5 sm:p-6 border border-[#e5eeff] flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
                <div>
                  <h2 id="pix-card-basic-heading" className="text-base font-bold text-[#0b1c30] flex items-center gap-1.5">
                    {isDemo && (
                      <span className="material-symbols-outlined text-[16px] text-[#76777d]" aria-hidden="true">
                        lock
                      </span>
                    )}
                    <span>Dados da compra</span>
                  </h2>
                  <p className="text-xs text-[#45464d] mt-0.5">
                    {isDemo
                      ? 'Simulação ilustrativa bloqueada para edição no modo demonstração.'
                      : 'Preencha os 5 campos principais — o resultado atualiza automaticamente.'}
                  </p>
                </div>
              </div>
              <fieldset
                disabled={isDemo}
                title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
                className={`flex flex-col gap-4 border-0 p-0 m-0 min-w-0 ${
                  isDemo ? 'opacity-70 [&_input]:cursor-not-allowed [&_button]:cursor-not-allowed' : ''
                }`}
              >

              {/* 1. Preço total da compra */}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="pvc-original-price"
                  className="text-xs font-semibold text-[#0b1c30]"
                >
                  Preço total da compra (R$)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[#45464d]">
                    R$
                  </span>
                  <input
                    id="pvc-original-price"
                    type="text"
                    inputMode="decimal"
                    value={form.originalPrice}
                    onChange={(e) => handleOriginalPriceChange(e.target.value)}
                    placeholder="1200,00"
                    className={`w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#f8f9ff] border text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61] ${
                      fieldErrorMap.originalPrice ? 'border-[#ba1a1a]' : 'border-[#d6e2f5]'
                    }`}
                  />
                </div>
                {fieldErrorMap.originalPrice && (
                  <p className="text-xs text-[#ba1a1a]" role="alert">
                    {fieldErrorMap.originalPrice}
                  </p>
                )}
              </div>

              {/* 2. Preço no PIX ou Desconto (%) sincronizados */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="pvc-pix-price"
                    className="text-xs font-semibold text-[#0b1c30]"
                  >
                    Preço no PIX (R$)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[#45464d]">
                      R$
                    </span>
                    <input
                      id="pvc-pix-price"
                      type="text"
                      inputMode="decimal"
                      value={form.pixPrice}
                      onChange={(e) => handlePixPriceChange(e.target.value)}
                      placeholder="1140,00"
                      className={`w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#f8f9ff] border text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61] ${
                        fieldErrorMap.pixPrice ? 'border-[#ba1a1a]' : 'border-[#d6e2f5]'
                      }`}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="pvc-pix-discount"
                    className="text-xs font-semibold text-[#0b1c30]"
                  >
                    Desconto no PIX (%)
                  </label>
                  <div className="relative">
                    <input
                      id="pvc-pix-discount"
                      type="text"
                      inputMode="decimal"
                      value={form.pixDiscountPercent}
                      onChange={(e) => handlePixDiscountChange(e.target.value)}
                      placeholder="5,00"
                      className="w-full min-h-[44px] pl-3 pr-8 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61]"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[#45464d]">
                      %
                    </span>
                  </div>
                </div>
              </div>
              {fieldErrorMap.pixPrice && (
                <p className="text-xs text-[#ba1a1a] -mt-2" role="alert">
                  {fieldErrorMap.pixPrice}
                </p>
              )}

              {/* 3. Parcelas + Valor de cada parcela */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="pvc-installments-count"
                    className="text-xs font-semibold text-[#0b1c30]"
                  >
                    Quantidade de parcelas
                  </label>
                  <input
                    id="pvc-installments-count"
                    type="text"
                    inputMode="numeric"
                    value={form.installmentsCount}
                    onChange={(e) => handleInstallmentsCountChange(e.target.value)}
                    placeholder="6"
                    className={`w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61] ${
                      fieldErrorMap.installmentsCount ? 'border-[#ba1a1a]' : 'border-[#d6e2f5]'
                    }`}
                  />
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {QUICK_INSTALLMENTS.map((qty) => (
                      <button
                        key={qty}
                        type="button"
                        onClick={() => handleInstallmentsCountChange(String(qty))}
                        className={`min-h-[30px] px-2 rounded text-[11px] font-mono font-medium transition-colors cursor-pointer ${
                          form.installmentsCount.trim() === String(qty)
                            ? 'bg-[#131b2e] text-[#ffffff]'
                            : 'bg-[#eff4ff] text-[#45464d] hover:text-[#0b1c30]'
                        }`}
                      >
                        {qty}x
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="pvc-installment-amount"
                      className="text-xs font-semibold text-[#0b1c30]"
                    >
                      Valor de cada parcela (R$)
                    </label>
                    {installmentManuallyEdited && (
                      <button
                        type="button"
                        onClick={handleSplitWithoutInterest}
                        className="text-[11px] text-[#497cff] hover:underline font-medium cursor-pointer whitespace-nowrap"
                      >
                        Dividir sem juros
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[#45464d]">
                      R$
                    </span>
                    <input
                      id="pvc-installment-amount"
                      type="text"
                      inputMode="decimal"
                      value={form.installmentAmount}
                      onChange={(e) => handleInstallmentAmountChange(e.target.value)}
                      placeholder="200,00"
                      className={`w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#f8f9ff] border text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61] ${
                        fieldErrorMap.installmentAmount ? 'border-[#ba1a1a]' : 'border-[#d6e2f5]'
                      }`}
                    />
                  </div>
                </div>
              </div>
              {(fieldErrorMap.installmentsCount || fieldErrorMap.installmentAmount) && (
                <p className="text-xs text-[#ba1a1a] -mt-2" role="alert">
                  {fieldErrorMap.installmentsCount || fieldErrorMap.installmentAmount}
                </p>
              )}

              {/* Resumo automático do total parcelado + detecção de juros */}
              {result.isValid && (
                <div className="px-3.5 py-2.5 rounded-lg bg-[#f8f9ff] border border-[#e5eeff] flex flex-col gap-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#45464d]">Total parcelado no cartão</span>
                    <strong className="font-mono tabular-nums text-[#0b1c30]">
                      {result.installmentsCount}x de {formatCurrencyBR(result.installmentAmount)} ={' '}
                      {formatCurrencyBR(result.cardTotalNominal)}
                    </strong>
                  </div>
                  {result.hasImplicitInterest ? (
                    <div className="text-[#ba1a1a] font-medium">
                      Juros embutidos detectados: +{formatCurrencyBR(result.cardSurchargeAmount)} (
                      +{formatPercentBR(result.cardSurchargePercent)} sobre o preço original
                      {result.impliedMonthlyCardInterestPercent !== null
                        ? ` · aprox. ${formatPercentBR(result.impliedMonthlyCardInterestPercent)} a.m.`
                        : ''}
                      )
                    </div>
                  ) : result.hasCardDiscountBelowOriginal ? (
                    <div className="text-[#006a61] font-medium">
                      Total parcelado abaixo do preço original em{' '}
                      {formatCurrencyBR(Math.abs(result.cardSurchargeAmount))}.
                    </div>
                  ) : (
                    <div className="text-[#45464d]">
                      Parcelamento sem juros nominais em relação ao preço original.
                    </div>
                  )}
                </div>
              )}

              {/* 5. Dias até o primeiro vencimento */}
              <div className="flex flex-col gap-1.5 pt-1">
                <label
                  htmlFor="pvc-first-due-days"
                  className="text-xs font-semibold text-[#0b1c30]"
                >
                  Dias até o primeiro vencimento da fatura
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      id="pvc-first-due-days"
                      type="text"
                      inputMode="numeric"
                      value={form.firstDueDays}
                      readOnly={isDemo}
                      onChange={(e) => updateFormField('firstDueDays', e.target.value)}
                      placeholder="30"
                      className={`w-full min-h-[44px] pl-3 pr-12 rounded-lg bg-[#f8f9ff] border text-sm font-mono tabular-nums text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61] ${
                        fieldErrorMap.firstDueDays ? 'border-[#ba1a1a]' : 'border-[#d6e2f5]'
                      }`}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[#45464d]">
                      dias
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_FIRST_DUE_DAYS.map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => updateFormField('firstDueDays', String(days))}
                        className={`min-h-[36px] px-2.5 rounded text-[11px] font-mono font-medium transition-colors cursor-pointer ${
                          form.firstDueDays.trim() === String(days)
                            ? 'bg-[#131b2e] text-[#ffffff]'
                            : 'bg-[#eff4ff] text-[#45464d] hover:text-[#0b1c30]'
                        }`}
                      >
                        {days === 0 ? 'Hoje (0d)' : `${days}d`}
                      </button>
                    ))}
                  </div>
                </div>
                {fieldErrorMap.firstDueDays ? (
                  <p className="text-xs text-[#ba1a1a]" role="alert">
                    {fieldErrorMap.firstDueDays}
                  </p>
                ) : (
                  <p className="text-[11px] text-[#76777d]">
                    Demais faturas vencem em ciclos de 30 dias após o primeiro vencimento.
                  </p>
                )}
              </div>
              </fieldset>
            </section>

            {/* Etapa 2: Personalizar cálculo (recolhida por padrão) */}
            <section className="bg-[#ffffff] rounded-xl border border-[#e5eeff] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAdvanced((prev) => !prev)}
                aria-expanded={showAdvanced}
                aria-controls="pvc-advanced-panel"
                className="w-full min-h-[56px] px-5 sm:px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-[#f8f9ff] transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[#0b1c30]">Personalizar cálculo</div>
                  <div className="text-xs text-[#45464d] truncate mt-0.5">
                    {activeAdvancedSummary}
                  </div>
                </div>
                <span
                  className="material-symbols-outlined text-[20px] text-[#45464d] shrink-0 transition-transform"
                  style={{ transform: showAdvanced ? 'rotate(180deg)' : 'rotate(0deg)' }}
                  aria-hidden="true"
                >
                  expand_more
                </span>
              </button>

              {showAdvanced && (
                <fieldset
                  id="pvc-advanced-panel"
                  disabled={isDemo}
                  title={isDemo ? DEMO_LOCKED_TOOLTIP : undefined}
                  className={`px-5 sm:px-6 pb-6 pt-4 border-t border-[#eff4ff] border-x-0 border-b-0 m-0 min-w-0 flex flex-col gap-5 ${
                    isDemo
                      ? 'opacity-70 [&_input]:cursor-not-allowed [&_select]:cursor-not-allowed [&_button]:cursor-not-allowed'
                      : ''
                  }`}
                >
                  {/* Disciplina de investimento */}
                  <label className={`flex items-start gap-3 p-3.5 rounded-lg bg-[#f8f9ff] border border-[#e5eeff] ${isDemo ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                    <input
                      type="checkbox"
                      checked={keepMoneyInvested}
                      disabled={isDemo}
                      onChange={(e) => {
                        if (isDemo || !canEditData()) return;
                        setKeepMoneyInvested(e.target.checked);
                      }}
                      className="mt-0.5 w-4 h-4 rounded border-[#c6c6cd] text-[#006a61] focus:ring-[#006a61]"
                    />
                    <div className="text-xs leading-relaxed">
                      <div className="font-semibold text-[#0b1c30]">
                        Vou manter o dinheiro investido até pagar cada parcela
                      </div>
                      <p className="text-[#45464d] mt-0.5">
                        Se desmarcado, o rendimento financeiro do parcelamento passa a ser 0%.
                      </p>
                    </div>
                  </label>

                  {/* Produto e Taxa */}
                  {keepMoneyInvested && (
                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="pvc-investment-type"
                          className="text-xs font-semibold text-[#0b1c30]"
                        >
                          Tipo de investimento
                        </label>
                        <select
                          id="pvc-investment-type"
                          value={investmentType}
                          onChange={(e) =>
                            handleInvestmentTypeChange(e.target.value as InvestmentProductType)
                          }
                          className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm text-[#0b1c30] focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61]"
                        >
                          {INVESTMENT_PRODUCT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label} — {opt.shortTax}
                            </option>
                          ))}
                        </select>
                        <p className="text-[11px] text-[#45464d] leading-relaxed">
                          {result.taxPolicy.description}
                        </p>
                      </div>

                      {investmentType === 'outro' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-lg bg-[#f8f9ff] border border-[#e5eeff]">
                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="pvc-custom-tax"
                              className="text-xs font-semibold text-[#0b1c30]"
                            >
                              Regime tributário
                            </label>
                            <select
                              id="pvc-custom-tax"
                              value={customTaxRegime}
                              onChange={(e) =>
                                setCustomTaxRegime(e.target.value as CustomTaxRegime)
                              }
                              className="w-full min-h-[44px] px-3 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs text-[#0b1c30] focus:outline-none focus:ring-2 focus:ring-[#006a61]"
                            >
                              <option value="regressive_ir_iof">IR regressivo + IOF (&lt; 30d)</option>
                              <option value="exempt">Isento de IR e IOF</option>
                              <option value="custom_ir">Alíquota fixa de IR sobre ganho</option>
                            </select>
                          </div>

                          {customTaxRegime === 'custom_ir' && (
                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="pvc-custom-ir-rate"
                                className="text-xs font-semibold text-[#0b1c30]"
                              >
                                Alíquota de IR (%)
                              </label>
                              <input
                                id="pvc-custom-ir-rate"
                                type="text"
                                inputMode="decimal"
                                value={form.customIrRatePercent}
                                onChange={(e) =>
                                  setForm((prev) => ({
                                    ...prev,
                                    customIrRatePercent: e.target.value,
                                  }))
                                }
                                className="w-full min-h-[44px] px-3 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30]"
                              />
                              {fieldErrorMap.customIrRatePercent && (
                                <p className="text-xs text-[#ba1a1a]">
                                  {fieldErrorMap.customIrRatePercent}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Referência de rentabilidade */}
                      <div className="flex flex-col gap-2">
                        <span className="text-xs font-semibold text-[#0b1c30]">
                          Referência de rentabilidade
                        </span>
                        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#eff4ff]">
                          {(
                            [
                              { id: 'cdi', label: 'CDI' },
                              { id: 'selic', label: 'Selic' },
                              { id: 'custom', label: 'Personalizada' },
                            ] as const
                          ).map((refOpt) => (
                            <button
                              key={refOpt.id}
                              type="button"
                              disabled={isDemo}
                              onClick={() => {
                                if (isDemo || !canEditData()) return;
                                setRateReference(refOpt.id);
                              }}
                              className={`min-h-[38px] px-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                                isDemo ? 'cursor-not-allowed' : 'cursor-pointer'
                              } ${
                                rateReference === refOpt.id
                                  ? 'bg-[#ffffff] text-[#0b1c30] shadow-xs'
                                  : 'text-[#45464d] hover:text-[#0b1c30]'
                              }`}
                            >
                              {refOpt.label}
                            </button>
                          ))}
                        </div>

                        {rateReference === 'cdi' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="pvc-cdi-pct"
                                className="text-xs font-medium text-[#45464d]"
                              >
                                Percentual do CDI (%)
                              </label>
                              <input
                                id="pvc-cdi-pct"
                                type="text"
                                inputMode="decimal"
                                value={form.cdiPercentage}
                                onChange={(e) =>
                                  setForm((prev) => ({ ...prev, cdiPercentage: e.target.value }))
                                }
                                className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30]"
                              />
                              {fieldErrorMap.cdiPercentage && (
                                <p className="text-xs text-[#ba1a1a]">
                                  {fieldErrorMap.cdiPercentage}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="pvc-ref-annual-rate"
                                className="text-xs font-medium text-[#45464d]"
                              >
                                Taxa CDI de referência (% a.a.)
                              </label>
                              <input
                                id="pvc-ref-annual-rate"
                                type="text"
                                inputMode="decimal"
                                value={form.annualReferenceRatePercent}
                                onChange={(e) =>
                                  setForm((prev) => ({
                                    ...prev,
                                    annualReferenceRatePercent: e.target.value,
                                  }))
                                }
                                className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30]"
                              />
                              {fieldErrorMap.annualReferenceRatePercent && (
                                <p className="text-xs text-[#ba1a1a]">
                                  {fieldErrorMap.annualReferenceRatePercent}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        {rateReference === 'selic' && (
                          <div className="flex flex-col gap-1.5 pt-1">
                            <label
                              htmlFor="pvc-selic-rate"
                              className="text-xs font-medium text-[#45464d]"
                            >
                              Taxa Selic de referência (% a.a.)
                            </label>
                            <input
                              id="pvc-selic-rate"
                              type="text"
                              inputMode="decimal"
                              value={form.annualReferenceRatePercent}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  annualReferenceRatePercent: e.target.value,
                                }))
                              }
                              className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30]"
                            />
                            {fieldErrorMap.annualReferenceRatePercent && (
                              <p className="text-xs text-[#ba1a1a]">
                                {fieldErrorMap.annualReferenceRatePercent}
                              </p>
                            )}
                          </div>
                        )}

                        {rateReference === 'custom' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="pvc-custom-rate"
                                className="text-xs font-medium text-[#45464d]"
                              >
                                Taxa bruta (%)
                              </label>
                              <input
                                id="pvc-custom-rate"
                                type="text"
                                inputMode="decimal"
                                value={form.customRatePercent}
                                onChange={(e) =>
                                  setForm((prev) => ({
                                    ...prev,
                                    customRatePercent: e.target.value,
                                  }))
                                }
                                className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm font-mono tabular-nums text-[#0b1c30]"
                              />
                              {fieldErrorMap.customRatePercent && (
                                <p className="text-xs text-[#ba1a1a]">
                                  {fieldErrorMap.customRatePercent}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="pvc-custom-period"
                                className="text-xs font-medium text-[#45464d]"
                              >
                                Periodicidade
                              </label>
                              <select
                                id="pvc-custom-period"
                                value={customRatePeriod}
                                onChange={(e) =>
                                  setCustomRatePeriod(e.target.value as RatePeriodicity)
                                }
                                className="w-full min-h-[44px] px-3 rounded-lg bg-[#f8f9ff] border border-[#d6e2f5] text-sm text-[#0b1c30]"
                              >
                                <option value="annual">Ao ano (% a.a.)</option>
                                <option value="monthly">Ao mês (% a.m.)</option>
                              </select>
                            </div>
                          </div>
                        )}

                        <p className="text-[11px] text-[#76777d] leading-relaxed">
                          Taxa de referência editável manualmente (não conectada a cotação em tempo real). Ajuste para a taxa atual da sua aplicação.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Cashback */}
                  <div className="pt-4 border-t border-[#eff4ff] flex flex-col gap-3">
                    <label className={`flex items-center justify-between gap-3 ${isDemo ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                      <span className="text-xs font-bold text-[#0b1c30]">
                        Incluir cashback no cartão
                      </span>
                      <input
                        type="checkbox"
                        checked={cashbackEnabled}
                        disabled={isDemo}
                        onChange={(e) => {
                          if (isDemo || !canEditData()) return;
                          setCashbackEnabled(e.target.checked);
                        }}
                        className="w-4 h-4 rounded border-[#c6c6cd] text-[#006a61] focus:ring-[#006a61]"
                      />
                    </label>

                    {cashbackEnabled && (
                      <div className="flex flex-col gap-3 p-3.5 rounded-lg bg-[#f8f9ff] border border-[#e5eeff]">
                        <div className="grid grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-mode"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Tipo
                            </label>
                            <select
                              id="pvc-cb-mode"
                              value={cashbackMode}
                              onChange={(e) => setCashbackMode(e.target.value as CashbackMode)}
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs text-[#0b1c30]"
                            >
                              <option value="percent">Percentual (%)</option>
                              <option value="fixed">Valor fixo (R$)</option>
                            </select>
                          </div>

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-value"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              {cashbackMode === 'percent' ? 'Percentual (%)' : 'Valor (R$)'}
                            </label>
                            <input
                              id="pvc-cb-value"
                              type="text"
                              inputMode="decimal"
                              value={form.cashbackValue}
                              onChange={(e) =>
                                setForm((prev) => ({ ...prev, cashbackValue: e.target.value }))
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>
                        </div>

                        {cashbackMode === 'percent' && (
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-base"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Base de cálculo do cashback
                            </label>
                            <select
                              id="pvc-cb-base"
                              value={cashbackBase}
                              onChange={(e) =>
                                setCashbackBase(e.target.value as CashbackBaseType)
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs text-[#0b1c30]"
                            >
                              <option value="card_total">Total parcelado no cartão</option>
                              <option value="original_price">Preço original da compra</option>
                              <option value="eligible_amount">Valor elegível personalizado</option>
                            </select>
                          </div>
                        )}

                        {cashbackMode === 'percent' && cashbackBase === 'eligible_amount' && (
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-eligible"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Valor elegível (R$)
                            </label>
                            <input
                              id="pvc-cb-eligible"
                              type="text"
                              inputMode="decimal"
                              value={form.cashbackEligibleAmount}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  cashbackEligibleAmount: e.target.value,
                                }))
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-days"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Recebimento (dias)
                            </label>
                            <input
                              id="pvc-cb-days"
                              type="text"
                              inputMode="numeric"
                              value={form.cashbackReceiptDays}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  cashbackReceiptDays: e.target.value,
                                }))
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-cb-cap"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Teto máximo (R$, opcional)
                            </label>
                            <input
                              id="pvc-cb-cap"
                              type="text"
                              inputMode="decimal"
                              value={form.cashbackCapReais}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  cashbackCapReais: e.target.value,
                                }))
                              }
                              placeholder="Sem limite"
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>
                        </div>

                        {(fieldErrorMap['cashback.value'] ||
                          fieldErrorMap['cashback.receiptDays'] ||
                          fieldErrorMap['cashback.capReais'] ||
                          fieldErrorMap['cashback.eligibleAmount']) && (
                          <p className="text-xs text-[#ba1a1a]">
                            {fieldErrorMap['cashback.value'] ||
                              fieldErrorMap['cashback.receiptDays'] ||
                              fieldErrorMap['cashback.capReais'] ||
                              fieldErrorMap['cashback.eligibleAmount']}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Pontos / Milhas */}
                  <div className="pt-4 border-t border-[#eff4ff] flex flex-col gap-3">
                    <label className={`flex items-center justify-between gap-3 ${isDemo ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                      <span className="text-xs font-bold text-[#0b1c30]">
                        Incluir pontos ou milhas
                      </span>
                      <input
                        type="checkbox"
                        checked={pointsEnabled}
                        disabled={isDemo}
                        onChange={(e) => {
                          if (isDemo || !canEditData()) return;
                          setPointsEnabled(e.target.checked);
                        }}
                        className="w-4 h-4 rounded border-[#c6c6cd] text-[#006a61] focus:ring-[#006a61]"
                      />
                    </label>

                    {pointsEnabled && (
                      <div className="flex flex-col gap-3 p-3.5 rounded-lg bg-[#f8f9ff] border border-[#e5eeff]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-pts-qty"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Quantidade de pontos/milhas
                            </label>
                            <input
                              id="pvc-pts-qty"
                              type="text"
                              inputMode="numeric"
                              value={form.pointsQuantity}
                              onChange={(e) =>
                                setForm((prev) => ({ ...prev, pointsQuantity: e.target.value }))
                              }
                              placeholder="Ex.: 2000"
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-pts-val"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Valor por 1.000 pts (R$)
                            </label>
                            <input
                              id="pvc-pts-val"
                              type="text"
                              inputMode="decimal"
                              value={form.pointsValuePerThousand}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  pointsValuePerThousand: e.target.value,
                                }))
                              }
                              placeholder="Ex.: 25,00 (obrigatório p/ contabilizar)"
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-pts-fee"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Taxa de conversão (R$)
                            </label>
                            <input
                              id="pvc-pts-fee"
                              type="text"
                              inputMode="decimal"
                              value={form.pointsConversionFee}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  pointsConversionFee: e.target.value,
                                }))
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="pvc-pts-days"
                              className="text-[11px] font-medium text-[#45464d]"
                            >
                              Crédito em (dias)
                            </label>
                            <input
                              id="pvc-pts-days"
                              type="text"
                              inputMode="numeric"
                              value={form.pointsReceiptDays}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  pointsReceiptDays: e.target.value,
                                }))
                              }
                              className="w-full min-h-[42px] px-2.5 rounded-lg bg-[#ffffff] border border-[#d6e2f5] text-xs font-mono tabular-nums text-[#0b1c30]"
                            />
                          </div>
                        </div>

                        <p className="text-[11px] text-[#76777d] leading-relaxed">
                          Se o valor por milheiro não for informado, os pontos são contabilizados como R$ 0,00 para evitar premissas arbitrárias.
                        </p>

                        {(fieldErrorMap['points.quantity'] ||
                          fieldErrorMap['points.valuePerThousandReais'] ||
                          fieldErrorMap['points.conversionFeeReais'] ||
                          fieldErrorMap['points.receiptDays']) && (
                          <p className="text-xs text-[#ba1a1a]">
                            {fieldErrorMap['points.quantity'] ||
                              fieldErrorMap['points.valuePerThousandReais'] ||
                              fieldErrorMap['points.conversionFeeReais'] ||
                              fieldErrorMap['points.receiptDays']}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </fieldset>
              )}
            </section>
          </div>

          {/* COLUNA DE RESULTADOS */}
          <div className="lg:col-span-7 flex flex-col gap-5 min-w-0">
            {/* Banner Principal de Recomendação */}
            <section
              aria-live="polite"
              className={`${bannerTone.bg} text-[#ffffff] rounded-xl p-5 sm:p-6 border ${bannerTone.border} flex flex-col gap-3`}
            >
              <div className={`text-xs font-mono font-semibold ${bannerTone.accentText}`}>
                {bannerTone.kicker}
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight leading-snug">
                {result.recommendationHeadline}
              </h2>
              <p className="text-sm text-[#dce9ff] leading-relaxed">
                {result.recommendationExplanation}
              </p>

              {result.isValid && (
                <div className="pt-2 border-t border-[#ffffff]/15 flex flex-col gap-1.5 text-xs text-[#bec6e0]">
                  <p>
                    {result.keepMoneyInvested
                      ? 'Consideramos que o dinheiro permanecerá investido e será utilizado para pagar cada parcela na data de vencimento.'
                      : 'Simulação sem rendimento financeiro: você indicou que o valor não ficará investido durante o parcelamento.'}
                  </p>
                  {result.benefits.totalPVBenefits > 0 && (
                    <p className="text-[#86f2e4] font-medium">
                      {result.benefitsChangedRecommendation
                        ? 'Os benefícios do cartão (cashback/pontos) foram decisivos e mudaram a recomendação.'
                        : 'Os benefícios do cartão (cashback/pontos) já estão descontados do custo econômico do cartão, sem alterar o vencedor final.'}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Comparação Lado a Lado: PIX vs CARTÃO */}
            {result.isValid && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Card PIX */}
                  <div
                    className={`bg-[#ffffff] rounded-xl p-5 border flex flex-col justify-between gap-4 ${
                      result.recommendation === 'pix'
                        ? 'border-[#006a61] ring-1 ring-[#006a61]/20'
                        : 'border-[#e5eeff]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
                      <div>
                        <span className="text-xs font-mono text-[#45464d]">Opção à vista</span>
                        <h3 className="text-base font-bold text-[#0b1c30]">PIX</h3>
                      </div>
                      {result.recommendation === 'pix' && (
                        <span className="text-xs font-semibold text-[#006a61]">
                          Mais vantajoso
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-[#45464d]">Custo econômico hoje (t = 0)</span>
                      <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#0b1c30]">
                        {formatCurrencyBR(result.economicCostPix)}
                      </div>
                    </div>

                    <dl className="flex flex-col gap-2 pt-3 border-t border-[#eff4ff] text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">Preço original</dt>
                        <dd className="font-mono tabular-nums text-[#0b1c30]">
                          {formatCurrencyBR(result.originalPrice)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">
                          {result.pixDiscountAmount >= 0 ? 'Desconto no PIX' : 'Acréscimo no PIX'}
                        </dt>
                        <dd
                          className={`font-mono tabular-nums font-semibold ${
                            result.pixDiscountAmount >= 0 ? 'text-[#006a61]' : 'text-[#ba1a1a]'
                          }`}
                        >
                          {result.pixDiscountAmount >= 0 ? '-' : '+'}
                          {formatCurrencyBR(Math.abs(result.pixDiscountAmount))} (
                          {formatPercentBR(Math.abs(result.pixDiscountPercent))})
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">Desembolso imediato</dt>
                        <dd className="font-mono tabular-nums text-[#0b1c30]">
                          {formatCurrencyBR(result.pixPrice)}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Card CARTÃO */}
                  <div
                    className={`bg-[#ffffff] rounded-xl p-5 border flex flex-col justify-between gap-4 ${
                      result.recommendation === 'card'
                        ? 'border-[#497cff] ring-1 ring-[#497cff]/20'
                        : 'border-[#e5eeff]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
                      <div>
                        <span className="text-xs font-mono text-[#45464d]">
                          {result.installmentsCount}x · 1º venc. em {result.firstDueDays}d
                        </span>
                        <h3 className="text-base font-bold text-[#0b1c30]">CARTÃO</h3>
                      </div>
                      {result.recommendation === 'card' && (
                        <span className="text-xs font-semibold text-[#497cff]">
                          Mais vantajoso
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-[#45464d]">
                        Custo econômico em valor presente (t = 0)
                      </span>
                      <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#0b1c30]">
                        {formatCurrencyBR(result.economicCostCard)}
                      </div>
                    </div>

                    <dl className="flex flex-col gap-2 pt-3 border-t border-[#eff4ff] text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">Total nominal parcelado</dt>
                        <dd className="font-mono tabular-nums text-[#0b1c30]">
                          {formatCurrencyBR(result.cardTotalNominal)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">Valor presente das parcelas</dt>
                        <dd className="font-mono tabular-nums text-[#0b1c30]">
                          {formatCurrencyBR(result.totalPVInstallments)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[#45464d]">Benefícios (valor presente)</dt>
                        <dd
                          className={`font-mono tabular-nums font-semibold ${
                            result.benefits.totalPVBenefits > 0
                              ? 'text-[#006a61]'
                              : 'text-[#76777d]'
                          }`}
                        >
                          {result.benefits.totalPVBenefits > 0
                            ? `-${formatCurrencyBR(result.benefits.totalPVBenefits)}`
                            : 'R$ 0,00'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>

                {/* Indicadores Decisórios (Desconto mínimo, Taxa necessária, Saldo final, Impostos) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Desconto mínimo no PIX */}
                  <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#e5eeff] flex flex-col justify-between gap-2">
                    <span className="text-xs font-medium text-[#45464d]">
                      Desconto mínimo no PIX para valer a pena
                    </span>
                    {result.breakEvenPix.pixAlreadyBetterAtZeroDiscount ? (
                      <>
                        <div className="text-lg font-bold font-mono tabular-nums text-[#006a61]">
                          0,00% (já vence sem desconto)
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          Mesmo pagando o preço cheio ({formatCurrencyBR(result.originalPrice)}), o PIX já supera o cartão devido ao custo do parcelamento.
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="text-xl font-bold font-mono tabular-nums text-[#0b1c30]">
                          {formatPercentBR(result.breakEvenPix.breakEvenDiscountPercent)}
                          <span className="text-xs font-normal text-[#45464d] ml-2">
                            ({formatCurrencyBR(result.breakEvenPix.breakEvenPixPrice)})
                          </span>
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          Acima desse desconto (ou abaixo de{' '}
                          {formatCurrencyBR(result.breakEvenPix.breakEvenPixPrice)}), o PIX se torna a opção mais vantajosa.
                        </p>
                      </>
                    )}
                  </div>

                  {/* Rendimento mínimo necessário */}
                  <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#e5eeff] flex flex-col justify-between gap-2">
                    <span className="text-xs font-medium text-[#45464d]">
                      Rendimento necessário para o cartão compensar
                    </span>
                    {result.requiredYield.status === 'found' &&
                    result.requiredYield.requiredAnnualGrossPercent !== null ? (
                      <>
                        <div className="text-xl font-bold font-mono tabular-nums text-[#0b1c30]">
                          {formatPercentBR(result.requiredYield.requiredAnnualGrossPercent)} a.a.
                          <span className="text-xs font-normal text-[#45464d] ml-2">
                            ({formatPercentBR(result.requiredYield.requiredMonthlyGrossPercent ?? 0)}{' '}
                            a.m.)
                          </span>
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          {result.requiredYield.explanation}
                        </p>
                      </>
                    ) : result.requiredYield.status === 'zero_needed' ? (
                      <>
                        <div className="text-lg font-bold font-mono tabular-nums text-[#497cff]">
                          0,00% a.a.
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          {result.requiredYield.explanation}
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="text-lg font-bold font-mono text-[#ba1a1a]">
                          {result.requiredYield.status === 'above_cap'
                            ? '> 1.000% a.a.'
                            : 'Não compensável'}
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          {result.requiredYield.explanation}
                        </p>
                      </>
                    )}
                  </div>

                  {/* Saldo restante ao final dos pagamentos */}
                  <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#e5eeff] flex flex-col justify-between gap-2">
                    <span className="text-xs font-medium text-[#45464d]">
                      Saldo final aplicando o valor do PIX ({formatCurrencyBR(result.pixPrice)})
                    </span>
                    {result.cashFlow.hasShortfall ? (
                      <>
                        <div className="text-xl font-bold font-mono tabular-nums text-[#ba1a1a]">
                          -{formatCurrencyBR(result.cashFlow.totalShortfall)}
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          O saldo aplicado se esgota antes da última fatura, exigindo aporte extra de{' '}
                          {formatCurrencyBR(result.cashFlow.totalShortfall)} do bolso.
                          {result.benefits.totalNominalBenefits > 0
                            ? ` Somando benefícios nominais (${formatCurrencyBR(result.benefits.totalNominalBenefits)}), resultado final: ${
                                result.cashFlow.finalNetBalanceIncludingBenefits >= 0 ? '+' : '-'
                              }${formatCurrencyBR(Math.abs(result.cashFlow.finalNetBalanceIncludingBenefits))}.`
                            : ''}
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="text-xl font-bold font-mono tabular-nums text-[#006a61]">
                          +{formatCurrencyBR(result.cashFlow.finalNetBalance)}
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          Sobra líquida na conta após pagar todas as {result.installmentsCount}{' '}
                          parcelas e impostos (em {result.lastDueDay} dias).
                          {result.benefits.totalNominalBenefits > 0
                            ? ` Com benefícios nominais: +${formatCurrencyBR(result.cashFlow.finalNetBalanceIncludingBenefits)}.`
                            : ''}
                        </p>
                      </>
                    )}
                  </div>

                  {/* Impostos e rendimento no fluxo */}
                  {(() => {
                    const totalIofAll =
                      result.cashFlow.totalIofPaid + result.cashFlow.finalResidualIof;
                    const totalIrAll =
                      result.cashFlow.totalIrPaid + result.cashFlow.finalResidualIr;
                    const totalTaxesAll = totalIofAll + totalIrAll;
                    return (
                      <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#e5eeff] flex flex-col justify-between gap-2">
                        <span className="text-xs font-medium text-[#45464d]">
                          Rendimento bruto e impostos estimados
                        </span>
                        <div className="flex items-baseline gap-3 flex-wrap">
                          <span className="text-xl font-bold font-mono tabular-nums text-[#0b1c30]">
                            {formatCurrencyBR(result.cashFlow.totalGrossYield)}
                          </span>
                          <span className="text-xs font-mono tabular-nums text-[#45464d]">
                            Impostos: {formatCurrencyBR(totalTaxesAll)}
                          </span>
                        </div>
                        <p className="text-xs text-[#45464d] leading-relaxed">
                          IOF total: {formatCurrencyBR(totalIofAll)} · IR total:{' '}
                          {formatCurrencyBR(totalIrAll)} ({result.taxPolicy.label}).
                        </p>
                      </div>
                    );
                  })()}
                </div>

                {/* Alertas Dinâmicos */}
                {result.warnings.length > 0 && (
                  <div className="bg-[#fff8ed] border border-[#f5d5a8] rounded-xl p-4 flex flex-col gap-2">
                    <div className="text-xs font-bold text-[#7c4300]">
                      Pontos de atenção neste cenário
                    </div>
                    <ul className="flex flex-col gap-1.5 text-xs text-[#693a00] leading-relaxed list-disc pl-4">
                      {result.warnings.map((w, idx) => (
                        <li key={`${w.field}-${idx}`}>{w.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Simulação do Fluxo de Caixa (expansível) */}
                <section className="bg-[#ffffff] rounded-xl border border-[#e5eeff] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowCashFlow((prev) => !prev)}
                    aria-expanded={showCashFlow}
                    aria-controls="pvc-cashflow-table"
                    className="w-full min-h-[56px] px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[#f8f9ff] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-[#0b1c30]">
                        Simulação do fluxo de caixa (período a período)
                      </h3>
                      <p className="text-xs text-[#45464d] mt-0.5">
                        Aporte inicial de {formatCurrencyBR(result.cashFlow.initialCapital)} com resgates em cada vencimento ({result.installmentsCount} {result.installmentsCount === 1 ? 'parcela' : 'parcelas'}).
                      </p>
                    </div>
                    <span
                      className="material-symbols-outlined text-[20px] text-[#45464d] shrink-0 transition-transform"
                      style={{ transform: showCashFlow ? 'rotate(180deg)' : 'rotate(0deg)' }}
                      aria-hidden="true"
                    >
                      expand_more
                    </span>
                  </button>

                  {showCashFlow && (
                    <div id="pvc-cashflow-table" className="border-t border-[#eff4ff]">
                      <div className="w-full overflow-x-auto scroll-touch-x">
                        <table className="w-full min-w-[640px] text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[#f8f9ff] text-[#45464d] border-b border-[#eff4ff]">
                              <th className="py-2.5 px-4 font-semibold">Período</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Dia</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Saldo inicial</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Rend. bruto</th>
                              <th className="py-2.5 px-3 font-semibold text-right">IOF + IR</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Parcela</th>
                              <th className="py-2.5 px-4 font-semibold text-right">Saldo final</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eff4ff] font-mono tabular-nums">
                            {result.cashFlow.rows.map((row) => (
                              <tr
                                key={row.period}
                                className={
                                  row.shortfall > 0.005
                                    ? 'bg-[#ffdad6]/25'
                                    : 'hover:bg-[#f8f9ff]/70'
                                }
                              >
                                <td className="py-2.5 px-4 font-sans font-medium text-[#0b1c30]">
                                  {row.label}
                                  {row.shortfall > 0.005 && (
                                    <span className="block text-[11px] font-mono text-[#ba1a1a]">
                                      Falta: {formatCurrencyBR(row.shortfall)}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[#45464d]">
                                  D+{row.day}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[#0b1c30]">
                                  {formatCurrencyBR(row.startingGrossBalance)}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[#006a61]">
                                  {row.periodGrossYield > 0
                                    ? `+${formatCurrencyBR(row.periodGrossYield)}`
                                    : 'R$ 0,00'}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[#45464d]">
                                  {row.totalTaxPaid > 0
                                    ? `-${formatCurrencyBR(row.totalTaxPaid)}`
                                    : 'R$ 0,00'}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[#0b1c30]">
                                  {row.installmentDue > 0
                                    ? formatCurrencyBR(row.installmentDue)
                                    : '—'}
                                </td>
                                <td className="py-2.5 px-4 text-right font-semibold text-[#0b1c30]">
                                  {formatCurrencyBR(row.endingGrossBalance)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="px-4 py-3 bg-[#f8f9ff] border-t border-[#eff4ff] text-[11px] text-[#45464d] flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Saldo bruto residual: <strong className="font-mono text-[#0b1c30]">{formatCurrencyBR(result.cashFlow.finalGrossBalance)}</strong>
                        </span>
                        <span>
                          Saldo líquido após impostos no resgate final:{' '}
                          <strong className="font-mono text-[#006a61]">
                            {formatCurrencyBR(result.cashFlow.finalNetBalance)}
                          </strong>
                        </span>
                      </div>
                    </div>
                  )}
                </section>

                {/* Metodologia, Premissas e Avisos */}
                <section className="bg-[#ffffff] rounded-xl border border-[#e5eeff] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowMethodology((prev) => !prev)}
                    aria-expanded={showMethodology}
                    aria-controls="pvc-methodology-panel"
                    className="w-full min-h-[52px] px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#f8f9ff] transition-colors cursor-pointer"
                  >
                    <span className="text-sm font-bold text-[#0b1c30]">
                      Metodologia, tributação e limitações do cálculo
                    </span>
                    <span
                      className="material-symbols-outlined text-[20px] text-[#45464d] shrink-0 transition-transform"
                      style={{ transform: showMethodology ? 'rotate(180deg)' : 'rotate(0deg)' }}
                      aria-hidden="true"
                    >
                      expand_more
                    </span>
                  </button>

                  {showMethodology && (
                    <div
                      id="pvc-methodology-panel"
                      className="px-5 pb-5 pt-4 border-t border-[#eff4ff] flex flex-col gap-4 text-xs text-[#45464d] leading-relaxed"
                    >
                      <div>
                        <h4 className="font-bold text-[#0b1c30] mb-1">
                          1. Valor presente compatível com o fluxo de caixa
                        </h4>
                        <p>
                          Cada parcela <span className="font-mono">P_k</span> com vencimento no dia{' '}
                          <span className="font-mono">d_k = primeiro_vencimento + 30 × (k − 1)</span> é descontada pelo fator líquido efetivo{' '}
                          <span className="font-mono">
                            N(d_k) = 1 + (G(d_k) − 1) × (1 − IOF(d_k)) × (1 − IR(d_k))
                          </span>
                          , onde <span className="font-mono">G(d) = (1 + i_anual)^(d / 365)</span> para liquidez diária e{' '}
                          <span className="font-mono">(1 + i_mensal)^floor(d / 30)</span> na poupança. Assim, o valor presente total das parcelas coincide exatamente com o capital inicial necessário para encerrar o fluxo de caixa em R$ 0,00.
                        </p>
                      </div>

                      <div>
                        <h4 className="font-bold text-[#0b1c30] mb-1">
                          2. Regras tributárias aplicadas
                        </h4>
                        <p>
                          IOF e IR incidem <strong>exclusivamente sobre o rendimento</strong>, nunca sobre o capital principal aplicado. O IOF ({TAX_TABLE_METADATA.iofSource}) incide em resgates de 1 a 29 dias (96% no dia 1 até 3% no dia 29; 0% a partir do 30º dia). O IR regressivo ({TAX_TABLE_METADATA.irSource}) incide sobre o rendimento já líquido de IOF:
                        </p>
                        <ul className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1 font-mono text-[11px] text-[#0b1c30]">
                          {REGRESSIVE_IR_BRACKETS.map((b) => (
                            <li key={b.label}>• {b.label}</li>
                          ))}
                        </ul>
                        {result.taxPolicy.methodologyNote && (
                          <p className="mt-2 text-[#0b1c30]">{result.taxPolicy.methodologyNote}</p>
                        )}
                      </div>

                      <div>
                        <h4 className="font-bold text-[#0b1c30] mb-1">
                          3. Premissas e limitações práticas
                        </h4>
                        <ul className="list-disc pl-4 flex flex-col gap-1">
                          <li>
                            Os resultados são estimativas financeiras baseadas nas taxas informadas e não representam garantia de rentabilidade futura.
                          </li>
                          <li>
                            Taxas pós-fixadas (CDI/Selic) podem variar ao longo do parcelamento, alterando o rendimento real obtido.
                          </li>
                          <li>
                            O ganho do parcelamento exige disciplina financeira para manter o dinheiro aplicado e liquidez compatível com a data de cada fatura.
                          </li>
                          <li>
                            Atraso na fatura (juros rotativos/multa), anuidade do cartão, taxa de custódia da B3 no Tesouro Selic acima de R$ 10 mil, come-cotas de fundos e eventual perda de limite no cartão não estão descontados automaticamente.
                          </li>
                        </ul>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {/* Estado de erro de validação */}
            {!result.isValid && result.errors.length > 0 && (
              <div className="bg-[#ffffff] rounded-xl p-5 border border-[#ffdad6] flex flex-col gap-2">
                <h3 className="text-sm font-bold text-[#ba1a1a]">
                  Corrija os campos abaixo para exibir o resultado
                </h3>
                <ul className="list-disc pl-4 text-xs text-[#45464d] flex flex-col gap-1">
                  {result.errors.map((err, idx) => (
                    <li key={`${err.field}-${idx}`}>{err.message}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
