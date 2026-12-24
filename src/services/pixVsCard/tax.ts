/**
 * Regras tributárias oficiais brasileiras para renda fixa (IR regressivo e IOF regressivo).
 *
 * Fontes legais:
 * - IR Regressivo: Lei nº 11.033/2004, Art. 1º (22,5% até 180d; 20% 181-360d; 17,5% 361-720d; 15% > 720d).
 * - IOF Regressivo: Decreto nº 6.306/2007 (RIOF), Anexo — tabela regressiva de 1 a 29 dias (0% a partir do 30º dia).
 *
 * Princípios obrigatórios:
 * 1. IOF incide APENAS sobre o rendimento bruto em resgates com menos de 30 dias corridos.
 * 2. IR incide APENAS sobre o rendimento líquido de IOF (rendimento bruto - IOF).
 * 3. Jamais tributar o valor principal aplicado.
 */

import type {
  CustomTaxRegime,
  InvestmentProductType,
  RedemptionTaxBreakdown,
  TaxPolicy,
} from './types';

export const TAX_TABLE_METADATA = {
  irSource: 'Lei nº 11.033/2004, Art. 1º (Tabela Regressiva de Renda Fixa)',
  iofSource: 'Decreto nº 6.306/2007 — Anexo (Tabela Regressiva de IOF, dias 1 a 29)',
  referenceDate: 'Vigente (legislação federal brasileira consolidada)',
} as const;

/**
 * Alíquotas oficiais de IOF regressivo sobre o rendimento bruto para dias corridos 1..29.
 * Índice 0 corresponde ao dia 1 (96%); índice 28 corresponde ao dia 29 (3%).
 * A partir do dia 30 (inclusive), a alíquota é 0%.
 */
export const OFFICIAL_IOF_TABLE_PERCENT: readonly number[] = [
  96, // dia 1
  93, // dia 2
  90, // dia 3
  86, // dia 4
  83, // dia 5
  80, // dia 6
  76, // dia 7
  73, // dia 8
  70, // dia 9
  66, // dia 10
  63, // dia 11
  60, // dia 12
  56, // dia 13
  53, // dia 14
  50, // dia 15
  46, // dia 16
  43, // dia 17
  40, // dia 18
  36, // dia 19
  33, // dia 20
  30, // dia 21
  26, // dia 22
  23, // dia 23
  20, // dia 24
  16, // dia 25
  13, // dia 26
  10, // dia 27
  6, // dia 28
  3, // dia 29
] as const;

export const REGRESSIVE_IR_BRACKETS = [
  { maxDays: 180, rate: 0.225, label: 'Até 180 dias (22,5%)' },
  { maxDays: 360, rate: 0.2, label: 'De 181 a 360 dias (20,0%)' },
  { maxDays: 720, rate: 0.175, label: 'De 361 a 720 dias (17,5%)' },
  { maxDays: Infinity, rate: 0.15, label: 'Acima de 720 dias (15,0%)' },
] as const;

/**
 * Retorna a alíquota decimal de IOF (0 a 0.96) conforme dias corridos de aplicação.
 */
export function getOfficialIofRate(holdingDays: number): number {
  if (!Number.isFinite(holdingDays)) return 0;
  const days = Math.floor(holdingDays);
  if (days <= 0 || days >= 30) return 0;
  const pct = OFFICIAL_IOF_TABLE_PERCENT[days - 1];
  return typeof pct === 'number' ? pct / 100 : 0;
}

/**
 * Retorna a alíquota decimal de IR regressivo (0.15 a 0.225) conforme dias corridos.
 */
export function getRegressiveIrRate(holdingDays: number): number {
  if (!Number.isFinite(holdingDays) || holdingDays <= 180) return 0.225;
  if (holdingDays <= 360) return 0.2;
  if (holdingDays <= 720) return 0.175;
  return 0.15;
}

/**
 * Resolve a política tributária e características de liquidez/aniversário de cada produto.
 */
export function resolveTaxPolicy(
  product: InvestmentProductType,
  customTaxRegime: CustomTaxRegime = 'regressive_ir_iof',
  customIrRatePercent = 15
): TaxPolicy {
  switch (product) {
    case 'cdb':
      return {
        product,
        label: 'CDB (liquidez diária)',
        appliesRegressiveIr: true,
        appliesIof: true,
        fixedIrRate: 0,
        isExempt: false,
        usesMonthlyAnniversary: false,
        description: 'Tributado por IR regressivo (22,5% a 15%) e IOF regressivo em resgates abaixo de 30 dias.',
        methodologyNote:
          'Pressupõe CDB com liquidez diária permitindo resgates parciais na data de cada fatura.',
      };
    case 'tesouro_selic':
      return {
        product,
        label: 'Tesouro Selic',
        appliesRegressiveIr: true,
        appliesIof: true,
        fixedIrRate: 0,
        isExempt: false,
        usesMonthlyAnniversary: false,
        description: 'Tributado por IR regressivo (22,5% a 15%) e IOF regressivo em resgates abaixo de 30 dias.',
        methodologyNote:
          'No Tesouro Selic, aplicações acima de R$ 10.000 por CPF estão sujeitas à taxa de custódia da B3 (0,20% a.a. sobre o excedente), não descontada automaticamente neste cálculo.',
      };
    case 'lci':
      return {
        product,
        label: 'LCI',
        appliesRegressiveIr: false,
        appliesIof: false,
        fixedIrRate: 0,
        isExempt: true,
        usesMonthlyAnniversary: false,
        description: 'Isenta de IR e IOF para pessoa física.',
        liquidityWarning:
          'Atenção à liquidez: LCIs possuem prazo mínimo de carência regulatório (atualmente 9 meses em emissões padrão) e podem não permitir resgates mensais para pagar parcelas.',
      };
    case 'lca':
      return {
        product,
        label: 'LCA',
        appliesRegressiveIr: false,
        appliesIof: false,
        fixedIrRate: 0,
        isExempt: true,
        usesMonthlyAnniversary: false,
        description: 'Isenta de IR e IOF para pessoa física.',
        liquidityWarning:
          'Atenção à liquidez: LCAs possuem prazo mínimo de carência regulatório (atualmente 9 meses em emissões padrão) e podem não permitir resgates mensais para pagar parcelas.',
      };
    case 'poupanca':
      return {
        product,
        label: 'Poupança',
        appliesRegressiveIr: false,
        appliesIof: false,
        fixedIrRate: 0,
        isExempt: true,
        usesMonthlyAnniversary: true,
        description: 'Isenta de IR e IOF para pessoa física, com crédito apenas no aniversário mensal (a cada 30 dias).',
        methodologyNote:
          'A poupança credita rendimentos apenas em aniversários mensais completos (múltiplos de 30 dias). Resgates antes de completar o mês perdem o rendimento do período incompleto.',
      };
    case 'fundo_renda_fixa':
      return {
        product,
        label: 'Fundos de investimento',
        appliesRegressiveIr: true,
        appliesIof: true,
        fixedIrRate: 0,
        isExempt: false,
        usesMonthlyAnniversary: false,
        description: 'Tributado por IR regressivo (longo prazo: 22,5% a 15%) e IOF em resgates abaixo de 30 dias.',
        methodologyNote:
          'Não contempla antecipação semestral de IR (come-cotas em maio e novembro), taxa de administração/performance ou fundos classificados como curto prazo (mínimo 20% de IR).',
      };
    case 'conta_remunerada':
      return {
        product,
        label: 'Conta remunerada',
        appliesRegressiveIr: true,
        appliesIof: true,
        fixedIrRate: 0,
        isExempt: false,
        usesMonthlyAnniversary: false,
        description: 'Tributada por IR regressivo (22,5% a 15%) e IOF em resgates com menos de 30 dias.',
        methodologyNote:
          'Algumas contas digitais isentam ou absorvem o IOF apenas como benefício promocional; por prudência, o cálculo segue a regra fiscal padrão.',
      };
    case 'outro': {
      if (customTaxRegime === 'exempt') {
        return {
          product,
          label: 'Outro produto (isento)',
          appliesRegressiveIr: false,
          appliesIof: false,
          fixedIrRate: 0,
          isExempt: true,
          usesMonthlyAnniversary: false,
          description: 'Produto personalizado configurado como isento de IR e IOF.',
        };
      }
      if (customTaxRegime === 'custom_ir') {
        const clampedIr = Math.max(0, Math.min(100, Number.isFinite(customIrRatePercent) ? customIrRatePercent : 0));
        return {
          product,
          label: `Outro produto (IR fixo ${clampedIr.toFixed(1).replace('.', ',')}%)`,
          appliesRegressiveIr: false,
          appliesIof: false,
          fixedIrRate: clampedIr / 100,
          isExempt: clampedIr === 0,
          usesMonthlyAnniversary: false,
          description: `Produto personalizado com alíquota fixa de ${clampedIr.toFixed(2).replace('.', ',')}% de IR sobre o rendimento (sem IOF).`,
        };
      }
      return {
        product,
        label: 'Outro produto (IR regressivo + IOF)',
        appliesRegressiveIr: true,
        appliesIof: true,
        fixedIrRate: 0,
        isExempt: false,
        usesMonthlyAnniversary: false,
        description: 'Produto personalizado com tabela regressiva de IR (22,5% a 15%) e IOF abaixo de 30 dias.',
      };
    }
  }
}

/**
 * Calcula IOF e IR exatamente sobre o rendimento bruto de um resgate após `holdingDays` dias.
 * Garante:
 * - principal nunca tributado;
 * - IOF apenas < 30 dias;
 * - IR apenas sobre (grossGain - iofAmount).
 */
export function calculateRedemptionTax(
  grossGain: number,
  holdingDays: number,
  policy: TaxPolicy
): RedemptionTaxBreakdown {
  const safeDays = Math.max(0, Math.floor(Number.isFinite(holdingDays) ? holdingDays : 0));
  const safeGain = Number.isFinite(grossGain) && grossGain > 0 ? grossGain : 0;

  const iofRate = policy.appliesIof ? getOfficialIofRate(safeDays) : 0;
  const irRate = policy.appliesRegressiveIr
    ? getRegressiveIrRate(safeDays)
    : policy.isExempt
      ? 0
      : policy.fixedIrRate;

  if (safeGain === 0 || safeDays === 0) {
    return {
      holdingDays: safeDays,
      grossGain: 0,
      iofRate: safeDays === 0 ? 0 : iofRate,
      iofAmount: 0,
      taxableGainForIr: 0,
      irRate: safeDays === 0 ? 0 : irRate,
      irAmount: 0,
      totalTax: 0,
      netGain: 0,
    };
  }

  const iofAmount = safeGain * iofRate;
  const taxableGainForIr = Math.max(0, safeGain - iofAmount);
  const irAmount = taxableGainForIr * irRate;
  const totalTax = iofAmount + irAmount;
  const netGain = safeGain - totalTax;

  return {
    holdingDays: safeDays,
    grossGain: safeGain,
    iofRate,
    iofAmount,
    taxableGainForIr,
    irRate,
    irAmount,
    totalTax,
    netGain,
  };
}

/**
 * Retorna a fração líquida retida do rendimento bruto para um resgate no dia `holdingDays`:
 * (1 - iofRate) * (1 - irRate).
 */
export function getNetGainRetentionFactor(holdingDays: number, policy: TaxPolicy): number {
  const safeDays = Math.max(0, Math.floor(Number.isFinite(holdingDays) ? holdingDays : 0));
  if (safeDays === 0 || policy.isExempt) return 1;
  const iofRate = policy.appliesIof ? getOfficialIofRate(safeDays) : 0;
  const irRate = policy.appliesRegressiveIr ? getRegressiveIrRate(safeDays) : policy.fixedIrRate;
  return (1 - iofRate) * (1 - irRate);
}
