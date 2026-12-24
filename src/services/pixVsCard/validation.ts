/**
 * Validação rigorosa de entradas, parsing brasileiro e arredondamento controlado.
 * Mantém precisão total nos cálculos internos e arredonda apenas na exibição/fechamento.
 */

import type { PixVsCardInput, ValidationIssue } from './types';

export const MAX_INSTALLMENTS = 360;
export const MAX_FIRST_DUE_DAYS = 365;
export const MAX_ANNUAL_RATE_PERCENT = 500;
export const MAX_MONTHLY_RATE_PERCENT = 50;

export const DEFAULT_REFERENCE_ANNUAL_RATE_PERCENT = 12.0;

export function createDefaultPixVsCardInput(): PixVsCardInput {
  return {
    originalPrice: 1200,
    pixPrice: 1140, // 5% de desconto no PIX
    installmentsCount: 6,
    installmentAmount: 200, // 6x R$ 200 = R$ 1.200
    firstDueDays: 30,

    keepMoneyInvested: true,
    investmentType: 'cdb',
    rateReference: 'cdi',
    annualReferenceRatePercent: DEFAULT_REFERENCE_ANNUAL_RATE_PERCENT,
    cdiPercentage: 100,
    customRatePercent: DEFAULT_REFERENCE_ANNUAL_RATE_PERCENT,
    customRatePeriod: 'annual',
    customTaxRegime: 'regressive_ir_iof',
    customIrRatePercent: 15,

    cashback: {
      enabled: false,
      mode: 'percent',
      value: 1,
      base: 'card_total',
      eligibleAmount: 1200,
      receiptDays: 30,
      capReais: null,
    },
    points: {
      enabled: false,
      quantity: 0,
      valuePerThousandReais: null,
      conversionFeeReais: 0,
      receiptDays: 30,
    },
  };
}

/**
 * Converte string numérica pt-BR (ex.: "1.250,50" ou "1250.50") para número finito ou NaN.
 */
export function parseLocaleNumber(raw: string): number {
  const trimmed = raw.trim().replace(/^R\$\s*/i, '').replace(/%$/, '').trim();
  if (!trimmed) return Number.NaN;

  // Se houver vírgula, assume separador decimal pt-BR e pontos como milhar
  if (trimmed.includes(',')) {
    const normalized = trimmed.replace(/\./g, '').replace(',', '.');
    return Number(normalized);
  }

  // Se houver múltiplos pontos (ex.: "1.200.000"), trata como milhar
  const dotCount = (trimmed.match(/\./g) || []).length;
  if (dotCount > 1) {
    return Number(trimmed.replace(/\./g, ''));
  }

  return Number(trimmed);
}

/**
 * Arredonda para centavos (2 casas decimais) evitando -0.
 */
export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

/**
 * Valida todas as entradas antes da execução do motor financeiro.
 * Separa erros bloqueantes de alertas informativos.
 */
export function validatePixVsCardInput(input: PixVsCardInput): {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
} {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!Number.isFinite(input.originalPrice) || input.originalPrice <= 0) {
    errors.push({
      field: 'originalPrice',
      message: 'Informe um preço total da compra maior que R$ 0,00.',
      severity: 'error',
    });
  }

  if (!Number.isFinite(input.pixPrice) || input.pixPrice < 0) {
    errors.push({
      field: 'pixPrice',
      message: 'O preço no PIX não pode ser negativo.',
      severity: 'error',
    });
  } else if (Number.isFinite(input.originalPrice) && input.originalPrice > 0 && input.pixPrice > input.originalPrice) {
    warnings.push({
      field: 'pixPrice',
      message:
        'O preço informado no PIX está acima do preço original da compra. Verifique se há acréscimo real no pagamento à vista.',
      severity: 'warning',
    });
  }

  if (
    !Number.isFinite(input.installmentsCount) ||
    !Number.isInteger(input.installmentsCount) ||
    input.installmentsCount < 1
  ) {
    errors.push({
      field: 'installmentsCount',
      message: 'A quantidade de parcelas deve ser um número inteiro igual ou maior que 1.',
      severity: 'error',
    });
  } else if (input.installmentsCount > MAX_INSTALLMENTS) {
    errors.push({
      field: 'installmentsCount',
      message: `A quantidade de parcelas não pode exceder ${MAX_INSTALLMENTS} vezes.`,
      severity: 'error',
    });
  }

  if (!Number.isFinite(input.installmentAmount) || input.installmentAmount <= 0) {
    errors.push({
      field: 'installmentAmount',
      message: 'Informe um valor de parcela maior que R$ 0,00.',
      severity: 'error',
    });
  }

  if (
    !Number.isFinite(input.firstDueDays) ||
    !Number.isInteger(input.firstDueDays) ||
    input.firstDueDays < 0
  ) {
    errors.push({
      field: 'firstDueDays',
      message: 'Os dias até o primeiro vencimento devem ser um número inteiro igual ou maior que 0.',
      severity: 'error',
    });
  } else if (input.firstDueDays > MAX_FIRST_DUE_DAYS) {
    errors.push({
      field: 'firstDueDays',
      message: `Os dias até o primeiro vencimento não podem exceder ${MAX_FIRST_DUE_DAYS} dias.`,
      severity: 'error',
    });
  }

  if (input.keepMoneyInvested) {
    if (input.rateReference === 'cdi' || input.rateReference === 'selic') {
      if (!Number.isFinite(input.annualReferenceRatePercent) || input.annualReferenceRatePercent < 0) {
        errors.push({
          field: 'annualReferenceRatePercent',
          message: 'A taxa anual de referência não pode ser negativa.',
          severity: 'error',
        });
      } else if (input.annualReferenceRatePercent > MAX_ANNUAL_RATE_PERCENT) {
        errors.push({
          field: 'annualReferenceRatePercent',
          message: `A taxa anual de referência não pode ultrapassar ${MAX_ANNUAL_RATE_PERCENT}% a.a.`,
          severity: 'error',
        });
      }

      if (input.rateReference === 'cdi') {
        if (!Number.isFinite(input.cdiPercentage) || input.cdiPercentage < 0) {
          errors.push({
            field: 'cdiPercentage',
            message: 'O percentual do CDI não pode ser negativo.',
            severity: 'error',
          });
        } else if (input.cdiPercentage > 500) {
          errors.push({
            field: 'cdiPercentage',
            message: 'O percentual do CDI não pode ultrapassar 500%.',
            severity: 'error',
          });
        }
      }
    } else {
      if (!Number.isFinite(input.customRatePercent) || input.customRatePercent < 0) {
        errors.push({
          field: 'customRatePercent',
          message: 'A taxa personalizada não pode ser negativa.',
          severity: 'error',
        });
      } else if (
        input.customRatePeriod === 'monthly' &&
        input.customRatePercent > MAX_MONTHLY_RATE_PERCENT
      ) {
        errors.push({
          field: 'customRatePercent',
          message: `A taxa mensal personalizada não pode ultrapassar ${MAX_MONTHLY_RATE_PERCENT}% a.m.`,
          severity: 'error',
        });
      } else if (
        input.customRatePeriod === 'annual' &&
        input.customRatePercent > MAX_ANNUAL_RATE_PERCENT
      ) {
        errors.push({
          field: 'customRatePercent',
          message: `A taxa anual personalizada não pode ultrapassar ${MAX_ANNUAL_RATE_PERCENT}% a.a.`,
          severity: 'error',
        });
      }
    }
  } else {
    warnings.push({
      field: 'keepMoneyInvested',
      message:
        'Você indicou que não manterá o dinheiro investido até pagar as parcelas. O rendimento financeiro foi considerado 0%.',
      severity: 'warning',
    });
  }

  if (input.investmentType === 'outro' && input.customTaxRegime === 'custom_ir') {
    if (
      !Number.isFinite(input.customIrRatePercent) ||
      input.customIrRatePercent < 0 ||
      input.customIrRatePercent > 100
    ) {
      errors.push({
        field: 'customIrRatePercent',
        message: 'A alíquota personalizada de IR deve estar entre 0% e 100%.',
        severity: 'error',
      });
    }
  }

  // Cashback
  if (input.cashback.enabled) {
    if (!Number.isFinite(input.cashback.value) || input.cashback.value < 0) {
      errors.push({
        field: 'cashback.value',
        message: 'O valor de cashback não pode ser negativo.',
        severity: 'error',
      });
    } else if (input.cashback.mode === 'percent' && input.cashback.value > 100) {
      errors.push({
        field: 'cashback.value',
        message: 'O percentual de cashback não pode ultrapassar 100%.',
        severity: 'error',
      });
    }

    if (
      !Number.isFinite(input.cashback.receiptDays) ||
      !Number.isInteger(input.cashback.receiptDays) ||
      input.cashback.receiptDays < 0
    ) {
      errors.push({
        field: 'cashback.receiptDays',
        message: 'O prazo de recebimento do cashback deve ser um número inteiro >= 0.',
        severity: 'error',
      });
    }

    if (
      input.cashback.capReais !== null &&
      (!Number.isFinite(input.cashback.capReais) || input.cashback.capReais < 0)
    ) {
      errors.push({
        field: 'cashback.capReais',
        message: 'O limite máximo de cashback não pode ser negativo.',
        severity: 'error',
      });
    }

    if (
      input.cashback.base === 'eligible_amount' &&
      (!Number.isFinite(input.cashback.eligibleAmount ?? Number.NaN) ||
        (input.cashback.eligibleAmount ?? -1) < 0)
    ) {
      errors.push({
        field: 'cashback.eligibleAmount',
        message: 'Informe um valor elegível de cashback válido (>= R$ 0,00).',
        severity: 'error',
      });
    }
  }

  // Pontos / milhas
  if (input.points.enabled) {
    if (!Number.isFinite(input.points.quantity) || input.points.quantity < 0) {
      errors.push({
        field: 'points.quantity',
        message: 'A quantidade de pontos/milhas não pode ser negativa.',
        severity: 'error',
      });
    }
    if (
      input.points.valuePerThousandReais !== null &&
      (!Number.isFinite(input.points.valuePerThousandReais) ||
        input.points.valuePerThousandReais < 0)
    ) {
      errors.push({
        field: 'points.valuePerThousandReais',
        message: 'O valor por milheiro de pontos/milhas não pode ser negativo.',
        severity: 'error',
      });
    }
    if (!Number.isFinite(input.points.conversionFeeReais) || input.points.conversionFeeReais < 0) {
      errors.push({
        field: 'points.conversionFeeReais',
        message: 'A taxa de conversão de pontos/milhas não pode ser negativa.',
        severity: 'error',
      });
    }
    if (
      !Number.isFinite(input.points.receiptDays) ||
      !Number.isInteger(input.points.receiptDays) ||
      input.points.receiptDays < 0
    ) {
      errors.push({
        field: 'points.receiptDays',
        message: 'O prazo de recebimento de pontos/milhas deve ser um número inteiro >= 0.',
        severity: 'error',
      });
    }
  }

  return { errors, warnings };
}
