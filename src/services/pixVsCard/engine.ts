/**
 * Motor financeiro principal "PIX OU CARTÃO?" — IPCA-Casa.
 *
 * Metodologia central (100% reconciliada entre Valor Presente, Tributação e Fluxo de Caixa):
 * - Um capital inicial C_0 aplicado em t = 0 cresce pelo fator bruto G(d) até o dia d.
 * - No resgate parcial no dia d_k, o ganho tributável é proporcional ao principal resgatado:
 *     W_k = p_k * G(d_k), ganho_k = p_k * (G(d_k) - 1)
 *     IOF_k = ganho_k * iofRate(d_k)   (somente se d_k < 30 e produto sujeito a IOF)
 *     IR_k  = (ganho_k - IOF_k) * irRate(d_k)  (somente sobre ganho líquido de IOF)
 *     Líquido_k = p_k * [1 + (G(d_k) - 1) * (1 - iofRate(d_k)) * (1 - irRate(d_k))] = p_k * N(d_k)
 * - Logo, o Valor Presente exato da parcela P_k é:
 *     PV_k = P_k / N(d_k)
 * - Consequência auditável: se o capital inicial investido for exatamente sum(PV_k),
 *   a simulação de fluxo de caixa encerra com saldo final exatamente igual a R$ 0,00
 *   após o pagamento da última parcela, sem dupla tributação nem divergência metodológica.
 */

import { calculateCardBenefits, getNetGrowthFactorForDays } from './benefits';
import {
  annualToMonthlyRate,
  BILLING_CYCLE_DAYS,
  getGrossGrowthFactor,
  resolveGrossRates,
} from './rates';
import {
  calculateRedemptionTax,
  getOfficialIofRate,
  getRegressiveIrRate,
  resolveTaxPolicy,
} from './tax';
import type {
  BreakEvenPixResult,
  CashFlowRow,
  CashFlowSummary,
  InstallmentPVRow,
  PixVsCardInput,
  PixVsCardResult,
  RecommendationChoice,
  RequiredYieldResult,
  TaxPolicy,
  ValidationIssue,
} from './types';
import { validatePixVsCardInput } from './validation';

const REQUIRED_YIELD_MAX_ANNUAL = 10.0; // 1.000% a.a. teto numérico do solver

function formatBRLInline(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `R$ ${Math.abs(safe).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPctInline(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toFixed(2).replace('.', ',')}%`;
}

/**
 * Calcula a tabela de Valor Presente das parcelas para uma taxa bruta anual e política tributária.
 */
export function calculateInstallmentsPV(params: {
  installmentsCount: number;
  installmentAmount: number;
  firstDueDays: number;
  grossAnnualRate: number;
  taxPolicy: TaxPolicy;
}): { rows: InstallmentPVRow[]; totalPV: number; lastDueDay: number } {
  const { installmentsCount, installmentAmount, firstDueDays, grossAnnualRate, taxPolicy } = params;
  const rows: InstallmentPVRow[] = [];
  let totalPV = 0;

  for (let k = 1; k <= installmentsCount; k++) {
    const dueDay = firstDueDays + BILLING_CYCLE_DAYS * (k - 1);
    const grossGrowthFactor = getGrossGrowthFactor(dueDay, grossAnnualRate, taxPolicy);
    const netGrowthFactor = getNetGrowthFactorForDays(dueDay, grossAnnualRate, taxPolicy);
    const iofRate = taxPolicy.appliesIof && dueDay > 0 ? getOfficialIofRate(dueDay) : 0;
    const irRate =
      dueDay === 0
        ? 0
        : taxPolicy.appliesRegressiveIr
          ? getRegressiveIrRate(dueDay)
          : taxPolicy.isExempt
            ? 0
            : taxPolicy.fixedIrRate;

    const presentValue = installmentAmount / netGrowthFactor;
    const impliedGrossWithdrawal = presentValue * grossGrowthFactor;
    const impliedGrossGain = Math.max(0, impliedGrossWithdrawal - presentValue);
    const taxBreakdown = calculateRedemptionTax(impliedGrossGain, dueDay, taxPolicy);

    totalPV += presentValue;
    rows.push({
      installmentNumber: k,
      dueDay,
      installmentAmount,
      grossGrowthFactor,
      netGrowthFactor,
      iofRate,
      irRate,
      presentValue,
      impliedGrossWithdrawal,
      impliedGrossGain,
      impliedIof: taxBreakdown.iofAmount,
      impliedIr: taxBreakdown.irAmount,
    });
  }

  const lastDueDay =
    installmentsCount > 0 ? firstDueDays + BILLING_CYCLE_DAYS * (installmentsCount - 1) : 0;

  return { rows, totalPV, lastDueDay };
}

/**
 * Simula o fluxo de caixa período a período aplicando `initialCapital` em t = 0
 * e realizando resgates parciais exatos em cada vencimento para quitar as parcelas.
 */
export function simulateCashFlow(params: {
  initialCapital: number;
  installmentRows: InstallmentPVRow[];
  grossAnnualRate: number;
  taxPolicy: TaxPolicy;
  totalNominalBenefits: number;
}): CashFlowSummary {
  const { initialCapital, installmentRows, grossAnnualRate, taxPolicy, totalNominalBenefits } =
    params;

  let remainingPrincipal = Math.max(0, initialCapital);
  let previousGrossBalance = remainingPrincipal;

  const rows: CashFlowRow[] = [];
  let totalGrossYield = 0;
  let totalIofPaid = 0;
  let totalIrPaid = 0;
  let totalInstallmentsDue = 0;
  let totalShortfall = 0;

  // Linha inicial t = 0 (aporte)
  rows.push({
    period: 0,
    label: 'Aporte inicial',
    day: 0,
    startingGrossBalance: remainingPrincipal,
    periodGrossYield: 0,
    iofPaid: 0,
    irPaid: 0,
    totalTaxPaid: 0,
    installmentDue: 0,
    installmentPaidFromInvestment: 0,
    shortfall: 0,
    endingGrossBalance: remainingPrincipal,
    remainingPrincipal,
  });

  for (const inst of installmentRows) {
    const grossFactor = inst.grossGrowthFactor;
    const grossBalanceBeforePayment = remainingPrincipal * grossFactor;
    const periodGrossYield = Math.max(0, grossBalanceBeforePayment - previousGrossBalance);
    const neededPrincipal = inst.presentValue;

    let principalRedeemed = 0;
    let iofPaid = 0;
    let irPaid = 0;
    let installmentPaidFromInvestment = 0;
    let shortfall = 0;

    if (remainingPrincipal + 1e-10 >= neededPrincipal) {
      principalRedeemed = Math.min(remainingPrincipal, neededPrincipal);
      const grossWithdrawn = principalRedeemed * grossFactor;
      const gainRealized = Math.max(0, grossWithdrawn - principalRedeemed);
      const tax = calculateRedemptionTax(gainRealized, inst.dueDay, taxPolicy);

      iofPaid = tax.iofAmount;
      irPaid = tax.irAmount;
      installmentPaidFromInvestment = inst.installmentAmount;
      shortfall = 0;
      remainingPrincipal = Math.max(0, remainingPrincipal - principalRedeemed);
    } else {
      principalRedeemed = Math.max(0, remainingPrincipal);
      const grossWithdrawn = principalRedeemed * grossFactor;
      const gainRealized = Math.max(0, grossWithdrawn - principalRedeemed);
      const tax = calculateRedemptionTax(gainRealized, inst.dueDay, taxPolicy);

      iofPaid = tax.iofAmount;
      irPaid = tax.irAmount;
      const netAvailable = Math.max(0, grossWithdrawn - tax.totalTax);
      installmentPaidFromInvestment = netAvailable;
      shortfall = Math.max(0, inst.installmentAmount - netAvailable);
      remainingPrincipal = 0;
    }

    const endingGrossBalance = remainingPrincipal * grossFactor;

    totalGrossYield += periodGrossYield;
    totalIofPaid += iofPaid;
    totalIrPaid += irPaid;
    totalInstallmentsDue += inst.installmentAmount;
    totalShortfall += shortfall;

    rows.push({
      period: inst.installmentNumber,
      label: `Parcela ${inst.installmentNumber}/${installmentRows.length}`,
      day: inst.dueDay,
      startingGrossBalance: previousGrossBalance,
      periodGrossYield,
      iofPaid,
      irPaid,
      totalTaxPaid: iofPaid + irPaid,
      installmentDue: inst.installmentAmount,
      installmentPaidFromInvestment,
      shortfall,
      endingGrossBalance,
      remainingPrincipal,
    });

    previousGrossBalance = endingGrossBalance;
  }

  const lastDueDay =
    installmentRows.length > 0 ? installmentRows[installmentRows.length - 1].dueDay : 0;
  const finalGrossFactor = getGrossGrowthFactor(lastDueDay, grossAnnualRate, taxPolicy);
  const finalGrossBalance = remainingPrincipal * finalGrossFactor;
  const finalResidualGain = Math.max(0, finalGrossBalance - remainingPrincipal);
  const finalResidualTax = calculateRedemptionTax(finalResidualGain, lastDueDay, taxPolicy);
  const finalNetBalance = Math.max(0, finalGrossBalance - finalResidualTax.totalTax);

  return {
    initialCapital: Math.max(0, initialCapital),
    rows,
    totalGrossYield,
    totalIofPaid,
    totalIrPaid,
    totalTaxesPaid: totalIofPaid + totalIrPaid,
    totalInstallmentsDue,
    totalShortfall,
    hasShortfall: totalShortfall > 0.005,
    finalGrossBalance,
    finalResidualIof: finalResidualTax.iofAmount,
    finalResidualIr: finalResidualTax.irAmount,
    finalNetBalance,
    finalNetBalanceIncludingBenefits: finalNetBalance - totalShortfall + totalNominalBenefits,
  };
}

/**
 * Calcula a taxa mensal implícita de juros embutida no parcelamento em relação ao preço original.
 * Resolve sum(P / (1 + r)^(d_k / 30)) = originalPrice via bisseção.
 */
function solveImpliedMonthlyCardInterest(
  originalPrice: number,
  installmentsCount: number,
  installmentAmount: number,
  firstDueDays: number
): number | null {
  const cardTotal = installmentsCount * installmentAmount;
  if (cardTotal <= originalPrice || originalPrice <= 0) return null;

  const lastDueDay = firstDueDays + BILLING_CYCLE_DAYS * (installmentsCount - 1);
  if (lastDueDay <= 0) return null;

  const pvAtMonthlyRate = (r: number): number => {
    let sum = 0;
    for (let k = 1; k <= installmentsCount; k++) {
      const months = (firstDueDays + BILLING_CYCLE_DAYS * (k - 1)) / BILLING_CYCLE_DAYS;
      sum += installmentAmount / Math.pow(1 + r, months);
    }
    return sum;
  };

  let low = 0;
  let high = 2.0; // 200% a.m.
  if (pvAtMonthlyRate(high) > originalPrice) {
    return null;
  }

  for (let i = 0; i < 80; i++) {
    const mid = (low + high) / 2;
    const pv = pvAtMonthlyRate(mid);
    if (pv > originalPrice) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return ((low + high) / 2) * 100;
}

/**
 * Calcula a taxa bruta anual (e mensal equivalente) mínima necessária no produto escolhido
 * para que o custo econômico do cartão iguale o preço do PIX.
 */
function solveRequiredYieldToMatchPix(params: {
  input: PixVsCardInput;
  cardTotalNominal: number;
  taxPolicy: TaxPolicy;
}): RequiredYieldResult {
  const { input, cardTotalNominal, taxPolicy } = params;

  const evalEconomicCostCard = (annualRate: number): number => {
    const pv = calculateInstallmentsPV({
      installmentsCount: input.installmentsCount,
      installmentAmount: input.installmentAmount,
      firstDueDays: input.firstDueDays,
      grossAnnualRate: annualRate,
      taxPolicy,
    });
    const benefits = calculateCardBenefits({
      originalPrice: input.originalPrice,
      cardTotalNominal,
      cashback: input.cashback,
      points: input.points,
      grossAnnualRate: annualRate,
      taxPolicy,
    });
    return pv.totalPV - benefits.totalPVBenefits;
  };

  const costAtZero = evalEconomicCostCard(0);
  if (costAtZero <= input.pixPrice + 1e-6) {
    return {
      status: 'zero_needed',
      requiredAnnualGrossPercent: 0,
      requiredMonthlyGrossPercent: 0,
      explanation:
        'Mesmo com rendimento de 0% a.a., o cartão já iguala ou supera o PIX nas condições informadas.',
    };
  }

  // Verifica se existe algum prazo que realmente capitaliza no produto escolhido
  const lastDueDay = input.firstDueDays + BILLING_CYCLE_DAYS * (input.installmentsCount - 1);
  const canCapitalize = taxPolicy.usesMonthlyAnniversary
    ? Math.floor(lastDueDay / BILLING_CYCLE_DAYS) >= 1
    : lastDueDay >= 1;

  if (!canCapitalize) {
    return {
      status: 'impossible',
      requiredAnnualGrossPercent: null,
      requiredMonthlyGrossPercent: null,
      explanation: taxPolicy.usesMonthlyAnniversary
        ? 'Na poupança, todas as parcelas vencem antes de completar o primeiro aniversário mensal (30 dias), impedindo rendimento.'
        : 'Como o pagamento ocorre em 0 dias, não há prazo para o dinheiro render e compensar o desconto no PIX.',
    };
  }

  const costAtMax = evalEconomicCostCard(REQUIRED_YIELD_MAX_ANNUAL);
  if (costAtMax > input.pixPrice) {
    return {
      status: 'above_cap',
      requiredAnnualGrossPercent: null,
      requiredMonthlyGrossPercent: null,
      explanation:
        'Seria necessário um rendimento superior a 1.000% ao ano para compensar o desconto no PIX — inviável em aplicações financeiras convencionais.',
    };
  }

  let low = 0;
  let high = REQUIRED_YIELD_MAX_ANNUAL;
  for (let i = 0; i < 90; i++) {
    const mid = (low + high) / 2;
    const cost = evalEconomicCostCard(mid);
    if (cost > input.pixPrice) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const annualDec = (low + high) / 2;
  const monthlyDec = annualToMonthlyRate(annualDec);
  const annualPct = annualDec * 100;
  const monthlyPct = monthlyDec * 100;

  return {
    status: 'found',
    requiredAnnualGrossPercent: annualPct,
    requiredMonthlyGrossPercent: monthlyPct,
    explanation: `O dinheiro precisaria render aproximadamente ${formatPctInline(
      annualPct
    )} ao ano (${formatPctInline(monthlyPct)} ao mês) brutos em ${
      taxPolicy.label
    } para empatar com o PIX.`,
  };
}

function classifyRecommendation(
  difference: number,
  tolerance: number
): RecommendationChoice {
  if (Math.abs(difference) <= tolerance) return 'equivalent';
  return difference > 0 ? 'card' : 'pix';
}

/**
 * Executa a análise completa PIX vs CARTÃO com validação, tributação, benefícios,
 * valor presente, fluxo de caixa, ponto de equilíbrio e taxa mínima necessária.
 */
export function calculatePixVsCard(input: PixVsCardInput): PixVsCardResult {
  const { errors, warnings: baseWarnings } = validatePixVsCardInput(input);
  const warnings: ValidationIssue[] = [...baseWarnings];

  const taxPolicy = resolveTaxPolicy(
    input.investmentType,
    input.customTaxRegime,
    input.customIrRatePercent
  );
  const rates = resolveGrossRates(input);

  if (errors.length > 0) {
    return {
      isValid: false,
      errors,
      warnings,
      originalPrice: Number.isFinite(input.originalPrice) ? input.originalPrice : 0,
      pixPrice: Number.isFinite(input.pixPrice) ? input.pixPrice : 0,
      pixDiscountAmount: 0,
      pixDiscountPercent: 0,
      pixMoreExpensiveThanOriginal: false,
      installmentsCount: Number.isFinite(input.installmentsCount) ? input.installmentsCount : 0,
      installmentAmount: Number.isFinite(input.installmentAmount) ? input.installmentAmount : 0,
      cardTotalNominal: 0,
      cardSurchargeAmount: 0,
      cardSurchargePercent: 0,
      hasImplicitInterest: false,
      hasCardDiscountBelowOriginal: false,
      impliedMonthlyCardInterestPercent: null,
      firstDueDays: Number.isFinite(input.firstDueDays) ? input.firstDueDays : 0,
      lastDueDay: 0,
      keepMoneyInvested: input.keepMoneyInvested,
      taxPolicy,
      rates,
      benefits: {
        cashbackBaseAmount: 0,
        cashbackNominal: 0,
        cashbackCapped: false,
        cashbackPV: 0,
        cashbackReceiptDays: 0,
        pointsGrossNominal: 0,
        pointsFeeReais: 0,
        pointsNetNominal: 0,
        pointsPV: 0,
        pointsReceiptDays: 0,
        pointsMissingValuation: false,
        totalNominalBenefits: 0,
        totalPVBenefits: 0,
      },
      installmentRows: [],
      totalPVInstallments: 0,
      economicCostPix: 0,
      economicCostCardWithoutBenefits: 0,
      economicCostCard: 0,
      presentValueDifference: 0,
      presentValueDifferenceWithoutBenefits: 0,
      equivalenceToleranceReais: 0.5,
      recommendation: 'equivalent',
      recommendationWithoutBenefits: 'equivalent',
      benefitsChangedRecommendation: false,
      recommendationHeadline: 'Revise os valores informados para calcular',
      recommendationExplanation: errors[0].message,
      cashFlow: {
        initialCapital: 0,
        rows: [],
        totalGrossYield: 0,
        totalIofPaid: 0,
        totalIrPaid: 0,
        totalTaxesPaid: 0,
        totalInstallmentsDue: 0,
        totalShortfall: 0,
        hasShortfall: false,
        finalGrossBalance: 0,
        finalResidualIof: 0,
        finalResidualIr: 0,
        finalNetBalance: 0,
        finalNetBalanceIncludingBenefits: 0,
      },
      breakEvenPix: {
        breakEvenPixPrice: 0,
        breakEvenDiscountPercent: 0,
        pixAlreadyBetterAtZeroDiscount: false,
      },
      requiredYield: {
        status: 'impossible',
        requiredAnnualGrossPercent: null,
        requiredMonthlyGrossPercent: null,
        explanation: 'Corrija os campos com erro para calcular o rendimento mínimo.',
      },
    };
  }

  // 1. Preços, descontos e detecção automática de juros no parcelamento
  const originalPrice = input.originalPrice;
  const pixPrice = input.pixPrice;
  const pixDiscountAmount = originalPrice - pixPrice;
  const pixDiscountPercent = (pixDiscountAmount / originalPrice) * 100;
  const pixMoreExpensiveThanOriginal = pixPrice > originalPrice + 0.005;

  const installmentsCount = input.installmentsCount;
  const installmentAmount = input.installmentAmount;
  const cardTotalNominal = installmentsCount * installmentAmount;
  const cardSurchargeAmount = cardTotalNominal - originalPrice;
  const cardSurchargePercent = (cardSurchargeAmount / originalPrice) * 100;

  // Tolerância para arredondamento natural de centavos nas parcelas (até R$ 0,01 por parcela, mín. R$ 0,02)
  const roundingTolerance = Math.max(0.02, installmentsCount * 0.01);
  const hasImplicitInterest = cardSurchargeAmount > roundingTolerance;
  const hasCardDiscountBelowOriginal = cardSurchargeAmount < -roundingTolerance;

  const impliedMonthlyCardInterestPercent = hasImplicitInterest
    ? solveImpliedMonthlyCardInterest(
        originalPrice,
        installmentsCount,
        installmentAmount,
        input.firstDueDays
      )
    : null;

  if (taxPolicy.liquidityWarning) {
    warnings.push({
      field: 'investmentType',
      message: taxPolicy.liquidityWarning,
      severity: 'warning',
    });
  }

  if (taxPolicy.usesMonthlyAnniversary && input.firstDueDays < BILLING_CYCLE_DAYS && input.keepMoneyInvested) {
    warnings.push({
      field: 'firstDueDays',
      message:
        'Na poupança, resgates antes do 30º dia não recebem rendimento do mês incompleto (regra de aniversário mensal).',
      severity: 'warning',
    });
  }

  if (taxPolicy.appliesIof && input.firstDueDays > 0 && input.firstDueDays < 30 && input.keepMoneyInvested && rates.grossAnnualRate > 0) {
    warnings.push({
      field: 'firstDueDays',
      message: `A primeira parcela vence em ${input.firstDueDays} dias (< 30 dias): incidirá IOF regressivo (${Math.round(
        getOfficialIofRate(input.firstDueDays) * 100
      )}%) sobre o rendimento resgatado nessa data.`,
      severity: 'warning',
    });
  }

  // 2. Valor presente das parcelas (com IOF + IR regressivos exatos por data de resgate)
  const pvCalc = calculateInstallmentsPV({
    installmentsCount,
    installmentAmount,
    firstDueDays: input.firstDueDays,
    grossAnnualRate: rates.grossAnnualRate,
    taxPolicy,
  });

  // 3. Benefícios (cashback + pontos/milhas) trazidos a valor presente
  const benefits = calculateCardBenefits({
    originalPrice,
    cardTotalNominal,
    cashback: input.cashback,
    points: input.points,
    grossAnnualRate: rates.grossAnnualRate,
    taxPolicy,
  });

  if (benefits.pointsMissingValuation) {
    warnings.push({
      field: 'points.valuePerThousandReais',
      message:
        'Você informou pontos/milhas sem definir o valor por milheiro (R$ / 1.000 pts). Por transparência, o valor monetário foi contabilizado como R$ 0,00.',
      severity: 'warning',
    });
  }

  if (
    input.points.enabled &&
    benefits.pointsGrossNominal > 0 &&
    benefits.pointsFeeReais >= benefits.pointsGrossNominal
  ) {
    warnings.push({
      field: 'points.conversionFeeReais',
      message:
        'A taxa de conversão/resgate dos pontos é igual ou superior ao valor bruto dos pontos; o benefício líquido foi considerado R$ 0,00.',
      severity: 'warning',
    });
  }

  // 4. Custos econômicos comparáveis em t = 0 e recomendação
  const economicCostPix = pixPrice;
  const economicCostCardWithoutBenefits = pvCalc.totalPV;
  const economicCostCard = pvCalc.totalPV - benefits.totalPVBenefits;

  const presentValueDifference = economicCostPix - economicCostCard;
  const presentValueDifferenceWithoutBenefits = economicCostPix - economicCostCardWithoutBenefits;

  // Faixa de equivalência prática: 0,15% do preço original, entre R$ 0,05 e R$ 2,00
  const equivalenceToleranceReais = Math.min(2.0, Math.max(0.05, originalPrice * 0.0015));

  const recommendation = classifyRecommendation(presentValueDifference, equivalenceToleranceReais);
  const recommendationWithoutBenefits = classifyRecommendation(
    presentValueDifferenceWithoutBenefits,
    equivalenceToleranceReais
  );
  const benefitsChangedRecommendation =
    benefits.totalPVBenefits > 0 && recommendation !== recommendationWithoutBenefits;

  let recommendationHeadline = '';
  let recommendationExplanation = '';

  if (recommendation === 'pix') {
    recommendationHeadline = 'Financeiramente, a melhor opção é: PIX';
    recommendationExplanation = `Pagar no PIX gera uma economia estimada de ${formatBRLInline(
      Math.abs(presentValueDifference)
    )} em valor presente frente ao parcelamento no cartão.`;
  } else if (recommendation === 'card') {
    recommendationHeadline = 'Financeiramente, a melhor opção é: CARTÃO';
    recommendationExplanation = `Parcelar no cartão e manter o valor aplicado gera um ganho estimado de ${formatBRLInline(
      presentValueDifference
    )} em valor presente frente ao pagamento à vista no PIX.`;
  } else {
    recommendationHeadline = 'As opções são praticamente equivalentes';
    recommendationExplanation = `A diferença estimada entre PIX e cartão é de apenas ${formatBRLInline(
      Math.abs(presentValueDifference)
    )} em valor presente — abaixo da margem prática de equivalência (${formatBRLInline(
      equivalenceToleranceReais
    )}).`;
  }

  // 5. Simulação de Fluxo de Caixa (com capital inicial = pixPrice)
  const cashFlow = simulateCashFlow({
    initialCapital: pixPrice,
    installmentRows: pvCalc.rows,
    grossAnnualRate: rates.grossAnnualRate,
    taxPolicy,
    totalNominalBenefits: benefits.totalNominalBenefits,
  });

  // 6. Desconto mínimo no PIX para empatar com o cartão
  const breakEvenPixPrice = Math.max(0, economicCostCard);
  const breakEvenDiscountPercent = ((originalPrice - breakEvenPixPrice) / originalPrice) * 100;
  const breakEvenPix: BreakEvenPixResult = {
    breakEvenPixPrice,
    breakEvenDiscountPercent,
    pixAlreadyBetterAtZeroDiscount: breakEvenPixPrice > originalPrice + 1e-6,
  };

  // 7. Rendimento mínimo necessário para o cartão compensar o PIX
  const requiredYield = solveRequiredYieldToMatchPix({
    input,
    cardTotalNominal,
    taxPolicy,
  });

  return {
    isValid: true,
    errors,
    warnings,
    originalPrice,
    pixPrice,
    pixDiscountAmount,
    pixDiscountPercent,
    pixMoreExpensiveThanOriginal,
    installmentsCount,
    installmentAmount,
    cardTotalNominal,
    cardSurchargeAmount,
    cardSurchargePercent,
    hasImplicitInterest,
    hasCardDiscountBelowOriginal,
    impliedMonthlyCardInterestPercent,
    firstDueDays: input.firstDueDays,
    lastDueDay: pvCalc.lastDueDay,
    keepMoneyInvested: input.keepMoneyInvested,
    taxPolicy,
    rates,
    benefits,
    installmentRows: pvCalc.rows,
    totalPVInstallments: pvCalc.totalPV,
    economicCostPix,
    economicCostCardWithoutBenefits,
    economicCostCard,
    presentValueDifference,
    presentValueDifferenceWithoutBenefits,
    equivalenceToleranceReais,
    recommendation,
    recommendationWithoutBenefits,
    benefitsChangedRecommendation,
    recommendationHeadline,
    recommendationExplanation,
    cashFlow,
    breakEvenPix,
    requiredYield,
  };
}
