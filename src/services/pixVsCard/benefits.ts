/**
 * Cálculo de benefícios do cartão (cashback e pontos/milhas) trazidos a valor presente.
 *
 * Regras de integridade:
 * - Nunca inventar valor monetário para pontos/milhas quando o usuário não informar.
 * - Descontar taxas de conversão/resgate informadas pelo usuário.
 * - Trazer benefícios futuros a valor presente usando o mesmo fator líquido N(d) do investimento.
 * - Nunca contabilizar o mesmo benefício em duplicidade.
 */

import { getGrossGrowthFactor } from './rates';
import { getNetGainRetentionFactor } from './tax';
import type {
  BenefitsResult,
  CashbackConfig,
  PointsConfig,
  TaxPolicy,
} from './types';

/**
 * Fator líquido de capitalização N(d) = 1 + (G(d) - 1) * retençãoLíquida(d).
 */
export function getNetGrowthFactorForDays(
  days: number,
  grossAnnualRate: number,
  policy: TaxPolicy
): number {
  const safeDays = Math.max(0, Math.floor(Number.isFinite(days) ? days : 0));
  const grossFactor = getGrossGrowthFactor(safeDays, grossAnnualRate, policy);
  if (grossFactor <= 1) return 1;
  const retention = getNetGainRetentionFactor(safeDays, policy);
  return 1 + (grossFactor - 1) * retention;
}

export function calculateCardBenefits(params: {
  originalPrice: number;
  cardTotalNominal: number;
  cashback: CashbackConfig;
  points: PointsConfig;
  grossAnnualRate: number;
  taxPolicy: TaxPolicy;
}): BenefitsResult {
  const { originalPrice, cardTotalNominal, cashback, points, grossAnnualRate, taxPolicy } = params;

  // 1. Cashback
  let cashbackBaseAmount = 0;
  let cashbackNominal = 0;
  let cashbackCapped = false;
  const cashbackReceiptDays = Math.max(0, Math.floor(cashback.receiptDays || 0));

  if (cashback.enabled && cashback.value > 0) {
    if (cashback.base === 'original_price') {
      cashbackBaseAmount = Math.max(0, originalPrice);
    } else if (cashback.base === 'eligible_amount') {
      cashbackBaseAmount = Math.max(0, cashback.eligibleAmount ?? 0);
    } else {
      cashbackBaseAmount = Math.max(0, cardTotalNominal);
    }

    const rawCashback =
      cashback.mode === 'percent'
        ? cashbackBaseAmount * (cashback.value / 100)
        : cashback.value;

    if (cashback.capReais !== null && Number.isFinite(cashback.capReais) && rawCashback > cashback.capReais) {
      cashbackNominal = Math.max(0, cashback.capReais);
      cashbackCapped = true;
    } else {
      cashbackNominal = Math.max(0, rawCashback);
    }
  }

  const cashbackDiscountFactor = getNetGrowthFactorForDays(
    cashbackReceiptDays,
    grossAnnualRate,
    taxPolicy
  );
  const cashbackPV = cashbackNominal > 0 ? cashbackNominal / cashbackDiscountFactor : 0;

  // 2. Pontos ou milhas
  let pointsGrossNominal = 0;
  let pointsFeeReais = 0;
  let pointsNetNominal = 0;
  let pointsMissingValuation = false;
  const pointsReceiptDays = Math.max(0, Math.floor(points.receiptDays || 0));

  if (points.enabled && points.quantity > 0) {
    const valPerThousand = points.valuePerThousandReais;
    if (valPerThousand === null || !Number.isFinite(valPerThousand) || valPerThousand <= 0) {
      pointsMissingValuation = true;
      pointsGrossNominal = 0;
      pointsFeeReais = Math.max(0, points.conversionFeeReais || 0);
      pointsNetNominal = 0;
    } else {
      pointsGrossNominal = (points.quantity / 1000) * valPerThousand;
      pointsFeeReais = Math.max(0, points.conversionFeeReais || 0);
      pointsNetNominal = Math.max(0, pointsGrossNominal - pointsFeeReais);
    }
  }

  const pointsDiscountFactor = getNetGrowthFactorForDays(
    pointsReceiptDays,
    grossAnnualRate,
    taxPolicy
  );
  const pointsPV = pointsNetNominal > 0 ? pointsNetNominal / pointsDiscountFactor : 0;

  return {
    cashbackBaseAmount,
    cashbackNominal,
    cashbackCapped,
    cashbackPV,
    cashbackReceiptDays,

    pointsGrossNominal,
    pointsFeeReais,
    pointsNetNominal,
    pointsPV,
    pointsReceiptDays,
    pointsMissingValuation,

    totalNominalBenefits: cashbackNominal + pointsNetNominal,
    totalPVBenefits: cashbackPV + pointsPV,
  };
}
