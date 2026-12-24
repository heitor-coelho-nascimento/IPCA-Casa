/**
 * Conversão rigorosa de taxas de juros compostas (anual, mensal e diária)
 * e fatores de capitalização por produto financeiro.
 *
 * Convenção de contagem de dias:
 * - Ano civil de 365 dias corridos para compatibilidade direta com os prazos
 *   em dias corridos da fatura, do IOF (1..29 dias) e da tabela regressiva de IR.
 * - Conversão mensal <-> anual via equivalência composta exata (12 meses/ano):
 *     i_mensal = (1 + i_anual)^(1/12) - 1
 *     i_anual  = (1 + i_mensal)^12 - 1
 */

import type { PixVsCardInput, RateSummary, TaxPolicy } from './types';

export const CALENDAR_DAYS_PER_YEAR = 365;
export const BILLING_CYCLE_DAYS = 30;

export function annualToMonthlyRate(annualRate: number): number {
  if (!Number.isFinite(annualRate) || annualRate <= -1) return 0;
  if (annualRate === 0) return 0;
  return Math.pow(1 + annualRate, 1 / 12) - 1;
}

export function monthlyToAnnualRate(monthlyRate: number): number {
  if (!Number.isFinite(monthlyRate) || monthlyRate <= -1) return 0;
  if (monthlyRate === 0) return 0;
  return Math.pow(1 + monthlyRate, 12) - 1;
}

export function annualToDailyRate(annualRate: number): number {
  if (!Number.isFinite(annualRate) || annualRate <= -1) return 0;
  if (annualRate === 0) return 0;
  return Math.pow(1 + annualRate, 1 / CALENDAR_DAYS_PER_YEAR) - 1;
}

/**
 * Resolve a taxa bruta efetiva anual, mensal e diária a partir das preferências do usuário.
 */
export function resolveGrossRates(input: Pick<
  PixVsCardInput,
  | 'keepMoneyInvested'
  | 'rateReference'
  | 'annualReferenceRatePercent'
  | 'cdiPercentage'
  | 'customRatePercent'
  | 'customRatePeriod'
>): RateSummary {
  if (!input.keepMoneyInvested) {
    return {
      grossAnnualRate: 0,
      grossMonthlyRate: 0,
      grossDailyRate: 0,
      description: '0,00% a.a. (dinheiro não ficará investido)',
    };
  }

  let grossAnnualRate = 0;
  let description = '';

  if (input.rateReference === 'cdi') {
    const refAnnual = Math.max(0, input.annualReferenceRatePercent) / 100;
    const cdiMult = Math.max(0, input.cdiPercentage) / 100;
    grossAnnualRate = refAnnual * cdiMult;
    description = `${input.cdiPercentage.toFixed(0)}% do CDI (${input.annualReferenceRatePercent
      .toFixed(2)
      .replace('.', ',')}% a.a. de referência) = ${(grossAnnualRate * 100)
      .toFixed(2)
      .replace('.', ',')}% a.a.`;
  } else if (input.rateReference === 'selic') {
    grossAnnualRate = Math.max(0, input.annualReferenceRatePercent) / 100;
    description = `100% Selic (${input.annualReferenceRatePercent
      .toFixed(2)
      .replace('.', ',')}% a.a. de referência)`;
  } else {
    const customDec = Math.max(0, input.customRatePercent) / 100;
    if (input.customRatePeriod === 'monthly') {
      grossAnnualRate = monthlyToAnnualRate(customDec);
      description = `Taxa personalizada: ${input.customRatePercent
        .toFixed(2)
        .replace('.', ',')}% a.m. (equiv. ${(grossAnnualRate * 100)
        .toFixed(2)
        .replace('.', ',')}% a.a.)`;
    } else {
      grossAnnualRate = customDec;
      description = `Taxa personalizada: ${input.customRatePercent
        .toFixed(2)
        .replace('.', ',')}% a.a.`;
    }
  }

  return {
    grossAnnualRate,
    grossMonthlyRate: annualToMonthlyRate(grossAnnualRate),
    grossDailyRate: annualToDailyRate(grossAnnualRate),
    description,
  };
}

/**
 * Calcula o fator bruto de capitalização G(d) de um capital aplicado em t = 0 até o dia `days`.
 * - Produtos com liquidez diária: G(d) = (1 + i_anual)^(d / 365)
 * - Poupança (aniversário mensal): G(d) = (1 + i_mensal)^floor(d / 30)
 */
export function getGrossGrowthFactor(
  days: number,
  grossAnnualRate: number,
  policy: Pick<TaxPolicy, 'usesMonthlyAnniversary'>
): number {
  const safeDays = Math.max(0, Math.floor(Number.isFinite(days) ? days : 0));
  if (safeDays === 0 || !Number.isFinite(grossAnnualRate) || grossAnnualRate <= 0) {
    return 1;
  }

  if (policy.usesMonthlyAnniversary) {
    const completedMonths = Math.floor(safeDays / BILLING_CYCLE_DAYS);
    if (completedMonths <= 0) return 1;
    const monthlyRate = annualToMonthlyRate(grossAnnualRate);
    return Math.pow(1 + monthlyRate, completedMonths);
  }

  return Math.pow(1 + grossAnnualRate, safeDays / CALENDAR_DAYS_PER_YEAR);
}
