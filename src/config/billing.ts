import type { BillingPaymentMethod, BillingPlanId } from '../types/index.js';

export interface CommercialPlanDefinition {
  id: BillingPlanId;
  name: string;
  shortLabel: string;
  tagline: string;
  monthlyPrice: number;
  cycle: 'MONTHLY';
  cycleLabel: string;
  maxPayments: number | null;
  contractDurationLabel: string;
  totalCommitment: number | null;
  annualEquivalentCost: number;
  annualSavingsVsMonthly: number;
  allowedBillingTypes: BillingPaymentMethod[];
  debitCardSupportedNote?: string;
  renewalPolicy: string;
  cancellationPolicy: string;
  gracePeriodDays: number;
}

export const OVERDUE_GRACE_PERIOD_DAYS = 5;

export const COMMERCIAL_PLANS: Record<BillingPlanId, CommercialPlanDefinition> = {
  monthly: {
    id: 'monthly',
    name: 'Plano Mensal',
    shortLabel: 'Mensal',
    tagline: 'Flexibilidade mensal sem fidelidade de 12 meses.',
    monthlyPrice: 39.9,
    cycle: 'MONTHLY',
    cycleLabel: 'Cobrança mensal recorrente',
    maxPayments: null,
    contractDurationLabel: 'Sem compromisso mínimo de 12 meses',
    totalCommitment: null,
    annualEquivalentCost: 478.8,
    annualSavingsVsMonthly: 0,
    allowedBillingTypes: ['PIX', 'CREDIT_CARD', 'BOLETO'],
    renewalPolicy:
      'Renovação automática mês a mês enquanto a assinatura permanecer ativa. Você pode cancelar futuras renovações a qualquer momento.',
    cancellationPolicy:
      'Sem fidelidade e sem multa. Ao cancelar, as próximas cobranças recorrentes são interrompidas e o acesso permanece válido até o fim do ciclo já pago.',
    gracePeriodDays: OVERDUE_GRACE_PERIOD_DAYS,
  },
  annual: {
    id: 'annual',
    name: 'Plano Anual',
    shortLabel: 'Anual (12 meses)',
    tagline: 'Economia de R$ 120,00 no ano com mensalidade fixa de R$ 29,90.',
    monthlyPrice: 29.9,
    cycle: 'MONTHLY',
    cycleLabel: '12 mensalidades recorrentes de R$ 29,90/mês',
    maxPayments: 12,
    contractDurationLabel: 'Compromisso contratual de 12 meses (R$ 358,80 no total)',
    totalCommitment: 358.8,
    annualEquivalentCost: 358.8,
    annualSavingsVsMonthly: 120.0,
    allowedBillingTypes: ['CREDIT_CARD', 'PIX'],
    debitCardSupportedNote:
      'Cartão de débito não está habilitado porque a API de assinaturas recorrentes automatizadas do Asaas opera com Cartão de Crédito ou Pix por ciclo.',
    renewalPolicy:
      'Assinatura limitada a 12 ciclos mensais (R$ 29,90 cada). Ao concluir o 12º mês, o plano não renova automaticamente por um novo período de 12 meses sem sua nova confirmação.',
    cancellationPolicy:
      'Possui compromisso contratual de 12 meses com multa contratual prevista em caso de rescisão antecipada. A desativação da renovação após o 12º ciclo pode ser solicitada sem multa.',
    gracePeriodDays: OVERDUE_GRACE_PERIOD_DAYS,
  },
};

export const ANNUAL_VS_MONTHLY_COMPARISON = [
  {
    description: 'Mensal durante 12 meses (12 × R$ 39,90)',
    amount: 478.8,
    prefix: '' as '' | '-' | '=',
    highlight: false,
    isTotal: false,
  },
  {
    description: 'Economia total no Plano Anual',
    amount: 120.0,
    prefix: '-' as '' | '-' | '=',
    highlight: true,
    isTotal: false,
  },
  {
    description: 'Anual: 12 mensalidades de R$ 29,90',
    amount: 358.8,
    prefix: '=' as '' | '-' | '=',
    highlight: false,
    isTotal: true,
  },
];

export const PAYMENT_METHOD_LABELS: Record<BillingPaymentMethod, string> = {
  PIX: 'Pix',
  CREDIT_CARD: 'Cartão de Crédito',
  BOLETO: 'Boleto Bancário',
};

export const PLAN_INCLUDED_FEATURES: string[] = [
  'Cálculo da sua inflação personalizada (Índice de Laspeyres) para Família, Negócio ou Estudante',
  'Comparação contínua com o IPCA oficial do IBGE (SIDRA Tabelas 1737 e 7060)',
  'Impacto mensal em Reais (R$) no bolso e análise de poder de compra da renda',
  'Histórico temporal de preços, alertas de variação e relatórios com fechamentos mensais',
  'Estratégias de economia (substituições, eficiência de recursos e custo de oportunidade)',
  'Isolamento seguro dos seus dados no Cloud Firestore conforme a LGPD',
];

export function isValidBillingPlanId(value: unknown): value is BillingPlanId {
  return value === 'monthly' || value === 'annual';
}

export function isPaymentMethodAllowedForPlan(
  planId: BillingPlanId,
  method: unknown
): method is BillingPaymentMethod {
  if (method !== 'PIX' && method !== 'CREDIT_CARD' && method !== 'BOLETO') {
    return false;
  }
  return COMMERCIAL_PLANS[planId].allowedBillingTypes.includes(method);
}

export function formatBRL(value: number): string {
  return `R$ ${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
