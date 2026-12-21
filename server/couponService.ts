import { COMMERCIAL_PLANS, isValidBillingPlanId } from '../src/config/billing.js';
import type {
  BillingPaymentRecord,
  BillingPlanId,
  CouponBillingCycle,
  CouponDurationType,
  CouponRecord,
  CouponValidationResponse,
  SubscriptionRecord,
} from '../src/types/index.js';

export const COUPON_CODE_REGEX = /^[A-Z0-9_-]{3,40}$/;

/**
 * Tempo padrão de reserva temporária durante a criação do checkout (30 min).
 * Após a geração da cobrança no Asaas, a reserva é estendida para cobrir a janela de pagamento.
 */
export const DEFAULT_CHECKOUT_RESERVATION_TTL_MS = 30 * 60 * 1000;
export const PENDING_PAYMENT_RESERVATION_TTL_MS = 72 * 60 * 60 * 1000;

export const SHARKCOELHO_COUPON: CouponRecord = Object.freeze<CouponRecord>({
  id: 'SHARKCOELHO',
  code: 'SHARKCOELHO',
  description: 'Cupom de 100% de desconto (acesso integral sem cobrança)',
  discountType: 'PERCENTAGE',
  discountValue: 100,
  startsAt: null,
  expiresAt: null,
  active: true,
  maxTotalUses: null,
  maxUsesPerUser: 1,
  applicablePlanIds: ['monthly', 'annual'],
  eligibleCycles: ['MONTHLY', 'ANNUAL'],
  customerEligibility: 'ALL',
  combinableWithPromotions: true,
  durationType: 'FOREVER',
  durationCycles: null,
  totalConfirmedUses: 0,
  createdAt: '2026-12-21T00:00:00.000Z',
  updatedAt: '2026-12-21T00:00:00.000Z',
});

export const CONFIGURED_COUPONS: readonly CouponRecord[] = [SHARKCOELHO_COUPON];

export function isZeroAmountCouponPricing(pricing: CouponPricingResult): boolean {
  return pricing.finalAmount === 0;
}

export function isFullCourtesyCouponPricing(
  _coupon: CouponRecord,
  pricing: CouponPricingResult
): boolean {
  return isZeroAmountCouponPricing(pricing);
}

/**
 * Garante a existência dos cupons configurados no armazenamento (Firestore ou memória local)
 * sem sobrescrever edições administrativas posteriores (como desativação ou limites).
 */
export async function ensureConfiguredCoupons(store: {
  getCouponByCode(code: string): Promise<CouponRecord | null>;
  saveCoupon(coupon: CouponRecord): Promise<void>;
}): Promise<void> {
  for (const coupon of CONFIGURED_COUPONS) {
    const existing = await store.getCouponByCode(coupon.code);
    if (!existing) {
      await store.saveCoupon({ ...coupon });
    }
  }
}

export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function normalizeCouponCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

export function isValidCouponCodeFormat(code: string): boolean {
  return COUPON_CODE_REGEX.test(code);
}

export function resolvePlanBillingCycle(planId: BillingPlanId): CouponBillingCycle {
  return planId === 'annual' ? 'ANNUAL' : 'MONTHLY';
}

export function isPlanWithBuiltInPromotion(planId: BillingPlanId): boolean {
  const plan = COMMERCIAL_PLANS[planId];
  return Boolean(plan && plan.annualSavingsVsMonthly > 0);
}

export function formatCouponDurationLabel(
  durationType: CouponDurationType,
  durationCycles: number | null | undefined,
  planMaxPayments: number | null
): string {
  if (durationType === 'FIRST_CYCLE') {
    return 'Válido somente na 1ª cobrança; demais ciclos no preço normal do plano.';
  }
  if (durationType === 'FOREVER') {
    return planMaxPayments
      ? `Válido em todas as ${planMaxPayments} cobranças da assinatura.`
      : 'Válido em todas as cobranças enquanto a assinatura permanecer ativa.';
  }
  const cycles =
    typeof durationCycles === 'number' && Number.isInteger(durationCycles) && durationCycles > 0
      ? durationCycles
      : 1;
  const effectiveCycles = planMaxPayments ? Math.min(cycles, planMaxPayments) : cycles;
  if (effectiveCycles === 1) {
    return 'Válido somente na 1ª cobrança; demais ciclos no preço normal do plano.';
  }
  return `Válido nas primeiras ${effectiveCycles} cobranças; após isso, volta ao preço normal do plano.`;
}

export function resolveEffectiveDurationCycles(
  durationType: CouponDurationType,
  durationCycles: number | null | undefined
): number | null {
  if (durationType === 'FIRST_CYCLE') return 1;
  if (durationType === 'FOREVER') return null;
  if (typeof durationCycles === 'number' && Number.isInteger(durationCycles) && durationCycles >= 1) {
    return durationCycles;
  }
  return 1;
}

export function isExistingBillingCustomer(
  subscription: SubscriptionRecord | null,
  payments: BillingPaymentRecord[],
  userConfirmedRedemptionsCount: number
): boolean {
  if (userConfirmedRedemptionsCount > 0) return true;
  if (
    payments.some(
      (p) => p.status === 'CONFIRMED' || p.status === 'RECEIVED' || p.status === 'REFUNDED'
    )
  ) {
    return true;
  }
  if (!subscription) return false;
  if (subscription.paidCyclesCount > 0) return true;
  return (
    subscription.status === 'active' ||
    subscription.status === 'past_due_grace' ||
    subscription.status === 'canceled' ||
    subscription.status === 'completed_annual' ||
    subscription.status === 'refunded'
  );
}

export interface CouponPricingResult {
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  regularRenewalAmount: number;
  totalCommitmentWithCoupon: number | null;
  effectiveDurationCycles: number | null;
  durationLabel: string;
}

/**
 * Calcula exclusivamente no backend o valor original, o desconto e o valor final do ciclo.
 * Regras aplicadas:
 * - Sem valor mínimo de contratação obrigatório.
 * - Sem teto fixo obrigatório em reais, porém o desconto nunca ultrapassa o valor da cobrança.
 * - Arredondamento monetário exato em 2 casas decimais.
 */
export function calculateCouponPricing(
  coupon: CouponRecord,
  planId: BillingPlanId
): CouponPricingResult {
  const plan = COMMERCIAL_PLANS[planId];
  const originalAmount = roundCurrency(plan.monthlyPrice);

  let rawDiscount = 0;
  if (coupon.discountType === 'PERCENTAGE') {
    const pct = Math.min(100, Math.max(0, Number(coupon.discountValue) || 0));
    rawDiscount = roundCurrency((originalAmount * pct) / 100);
  } else {
    rawDiscount = roundCurrency(Math.max(0, Number(coupon.discountValue) || 0));
  }

  // O desconto nunca pode ultrapassar o valor da cobrança
  const discountAmount = roundCurrency(Math.min(originalAmount, Math.max(0, rawDiscount)));
  const finalAmount = roundCurrency(Math.max(0, originalAmount - discountAmount));

  const effectiveDurationCycles = resolveEffectiveDurationCycles(
    coupon.durationType,
    coupon.durationCycles
  );

  let totalCommitmentWithCoupon: number | null = null;
  if (typeof plan.maxPayments === 'number' && plan.maxPayments > 0) {
    if (coupon.durationType === 'FOREVER' || effectiveDurationCycles === null) {
      totalCommitmentWithCoupon = roundCurrency(plan.maxPayments * finalAmount);
    } else {
      const discountedCycles = Math.min(effectiveDurationCycles, plan.maxPayments);
      const regularCycles = Math.max(0, plan.maxPayments - discountedCycles);
      totalCommitmentWithCoupon = roundCurrency(
        discountedCycles * finalAmount + regularCycles * originalAmount
      );
    }
  }

  const durationLabel = formatCouponDurationLabel(
    coupon.durationType,
    effectiveDurationCycles,
    plan.maxPayments
  );

  return {
    originalAmount,
    discountAmount,
    finalAmount,
    regularRenewalAmount: originalAmount,
    totalCommitmentWithCoupon,
    effectiveDurationCycles,
    durationLabel,
  };
}

export interface CouponEligibilityCheckInput {
  coupon: CouponRecord | null;
  normalizedCode: string;
  planId: BillingPlanId;
  requestedBillingCycle?: CouponBillingCycle | null;
  now?: Date;
  totalUsedOrReserved: number;
  userUsedOrReserved: number;
  isExistingCustomer: boolean;
  hasOtherActivePromotion?: boolean;
}

export type CouponEligibilityResult =
  | {
      ok: true;
      coupon: CouponRecord;
      pricing: CouponPricingResult;
      response: CouponValidationResponse;
    }
  | {
      ok: false;
      code: string;
      statusCode: number;
      message: string;
    };

/**
 * Avalia todas as regras de elegibilidade de um cupom de forma determinística no backend.
 */
export function evaluateCouponEligibility(
  input: CouponEligibilityCheckInput
): CouponEligibilityResult {
  const { normalizedCode, coupon, planId } = input;
  const now = input.now ?? new Date();
  const nowMs = now.getTime();

  if (!normalizedCode || !isValidCouponCodeFormat(normalizedCode)) {
    return {
      ok: false,
      code: 'COUPON_INVALID_FORMAT',
      statusCode: 400,
      message: 'Código de cupom inválido. Verifique as letras e números informados.',
    };
  }

  if (!isValidBillingPlanId(planId)) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      statusCode: 400,
      message: 'Plano comercial selecionado inválido para validação do cupom.',
    };
  }

  if (!coupon) {
    return {
      ok: false,
      code: 'COUPON_NOT_FOUND',
      statusCode: 404,
      message: 'Cupom não encontrado. Confira o código digitado e tente novamente.',
    };
  }

  if (!coupon.active) {
    return {
      ok: false,
      code: 'COUPON_INACTIVE',
      statusCode: 400,
      message: 'Este cupom está inativo e não está disponível para uso no momento.',
    };
  }

  if (
    !Number.isFinite(coupon.discountValue) ||
    coupon.discountValue <= 0 ||
    (coupon.discountType === 'PERCENTAGE' && coupon.discountValue > 100)
  ) {
    return {
      ok: false,
      code: 'COUPON_MISCONFIGURED',
      statusCode: 400,
      message: 'Este cupom está temporariamente indisponível por configuração inválida.',
    };
  }

  if (coupon.startsAt) {
    const startsMs = Date.parse(coupon.startsAt);
    if (Number.isFinite(startsMs) && nowMs < startsMs) {
      return {
        ok: false,
        code: 'COUPON_NOT_STARTED',
        statusCode: 400,
        message: 'Este cupom ainda não iniciou seu período de vigência.',
      };
    }
  }

  if (coupon.expiresAt) {
    const expiresMs = Date.parse(coupon.expiresAt);
    if (Number.isFinite(expiresMs) && nowMs > expiresMs) {
      return {
        ok: false,
        code: 'COUPON_EXPIRED',
        statusCode: 400,
        message: 'Este cupom expirou e não pode mais ser utilizado.',
      };
    }
  }

  if (
    Array.isArray(coupon.applicablePlanIds) &&
    coupon.applicablePlanIds.length > 0 &&
    !coupon.applicablePlanIds.includes(planId)
  ) {
    const planLabel = COMMERCIAL_PLANS[planId].name;
    return {
      ok: false,
      code: 'COUPON_PLAN_INCOMPATIBLE',
      statusCode: 400,
      message: `Este cupom não é válido para o ${planLabel}.`,
    };
  }

  const effectiveCycle = resolvePlanBillingCycle(planId);
  if (input.requestedBillingCycle && input.requestedBillingCycle !== effectiveCycle) {
    return {
      ok: false,
      code: 'COUPON_CYCLE_MISMATCH',
      statusCode: 400,
      message: 'O ciclo de cobrança informado não corresponde ao plano selecionado.',
    };
  }

  if (
    Array.isArray(coupon.eligibleCycles) &&
    coupon.eligibleCycles.length > 0 &&
    !coupon.eligibleCycles.includes(effectiveCycle)
  ) {
    const cycleDesc = effectiveCycle === 'ANNUAL' ? 'ciclo anual' : 'ciclo mensal';
    return {
      ok: false,
      code: 'COUPON_CYCLE_INCOMPATIBLE',
      statusCode: 400,
      message: `Este cupom não é elegível para o ${cycleDesc} selecionado.`,
    };
  }

  if (coupon.customerEligibility === 'NEW_CUSTOMERS_ONLY' && input.isExistingCustomer) {
    return {
      ok: false,
      code: 'COUPON_NEW_CUSTOMERS_ONLY',
      statusCode: 400,
      message: 'Este cupom é exclusivo para novos clientes que ainda não contrataram um plano.',
    };
  }

  if (coupon.customerEligibility === 'EXISTING_CUSTOMERS_ONLY' && !input.isExistingCustomer) {
    return {
      ok: false,
      code: 'COUPON_EXISTING_CUSTOMERS_ONLY',
      statusCode: 400,
      message: 'Este cupom é exclusivo para clientes já existentes.',
    };
  }

  const planHasPromotion = isPlanWithBuiltInPromotion(planId);
  if (!coupon.combinableWithPromotions && (planHasPromotion || Boolean(input.hasOtherActivePromotion))) {
    return {
      ok: false,
      code: 'COUPON_NOT_COMBINABLE_WITH_PROMOTION',
      statusCode: 400,
      message:
        'Este cupom não pode ser combinado com outras condições promocionais (como o desconto já aplicado ao Plano Anual).',
    };
  }

  if (
    typeof coupon.maxTotalUses === 'number' &&
    coupon.maxTotalUses >= 0 &&
    input.totalUsedOrReserved >= coupon.maxTotalUses
  ) {
    return {
      ok: false,
      code: 'COUPON_TOTAL_LIMIT_REACHED',
      statusCode: 400,
      message: 'Este cupom atingiu o limite máximo de utilizações disponíveis.',
    };
  }

  if (
    typeof coupon.maxUsesPerUser === 'number' &&
    coupon.maxUsesPerUser >= 0 &&
    input.userUsedOrReserved >= coupon.maxUsesPerUser
  ) {
    return {
      ok: false,
      code: 'COUPON_USER_LIMIT_REACHED',
      statusCode: 400,
      message: 'Você já atingiu o limite de utilizações permitido para este cupom.',
    };
  }

  const pricing = calculateCouponPricing(coupon, planId);
  const response: CouponValidationResponse = {
    valid: true,
    code: coupon.code,
    planId,
    billingCycle: effectiveCycle,
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    durationType: coupon.durationType,
    durationCycles: pricing.effectiveDurationCycles,
    durationLabel: pricing.durationLabel,
    originalAmount: pricing.originalAmount,
    discountAmount: pricing.discountAmount,
    finalAmount: pricing.finalAmount,
    regularRenewalAmount: pricing.regularRenewalAmount,
    totalCommitmentWithCoupon: pricing.totalCommitmentWithCoupon,
    message: `Cupom ${coupon.code} aplicado com sucesso.`,
  };

  return {
    ok: true,
    coupon,
    pricing,
    response,
  };
}
