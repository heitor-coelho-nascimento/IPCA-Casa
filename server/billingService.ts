import crypto from 'node:crypto';
import {
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
  isPaymentMethodAllowedForPlan,
  isValidBillingPlanId,
} from '../src/config/billing.js';
import type {
  AppliedCouponContract,
  BillingAccessEvaluation,
  BillingPaymentMethod,
  BillingPaymentRecord,
  BillingPaymentStatus,
  BillingPlanId,
  BillingSnapshot,
  CheckoutOrderHistoryEntry,
  CheckoutOrderRecord,
  CheckoutOrderStatus,
  CouponBillingCycle,
  CouponValidationResponse,
  SubscriptionHistoryEntry,
  SubscriptionRecord,
  SubscriptionStatus,
} from '../src/types/index.js';
import {
  isCardExpiryValid,
  isValidCep,
  isValidCpfCnpj,
  isValidCvv,
  isValidLuhnCardNumber,
  isValidPhone,
  parseCardExpiry,
} from '../src/utils/billingValidation.js';
import { sanitizeExternalHttpsUrl as sanitizeHttpsPaymentUrl } from '../src/utils/safeUrl.js';
import {
  AsaasApiError,
  AsaasClient,
  type AsaasCustomerResponse,
  type AsaasPaymentResponse,
  type AsaasSubscriptionResponse,
  resolveAsaasConfig,
} from './asaasClient.js';
import {
  type BillingIncidentRecord,
  type BillingStore,
  type PendingRecoveryPaymentRecord,
  normalizeBillingEmail,
} from './billingStore.js';
import {
  DEFAULT_CHECKOUT_RESERVATION_TTL_MS,
  PENDING_PAYMENT_RESERVATION_TTL_MS,
  evaluateCouponEligibility,
  isExistingBillingCustomer,
  isFullCourtesyCouponPricing,
  normalizeCouponCode,
  resolveEffectiveDurationCycles,
  resolvePlanBillingCycle,
} from './couponService.js';
import { TransactionalEmailService } from './emailService.js';

export interface ValidateCouponInput {
  code?: unknown;
  couponCodes?: unknown;
  planId?: unknown;
  billingCycle?: unknown;
  now?: Date;
}

export interface CreateCheckoutOrderInput {
  planId: BillingPlanId;
}

export interface SubscribeCheckoutInput {
  planId: BillingPlanId;
  billingType: BillingPaymentMethod;
  acceptedContractTerms: boolean;
  couponCode?: string;
  orderId?: string;
  idempotencyKey?: string;
  replacePending?: boolean;
  customer: {
    name: string;
    email: string;
    cpfCnpj: string;
    mobilePhone: string;
    postalCode?: string;
    addressNumber?: string;
  };
  card?: {
    holderName: string;
    number: string;
    expiry: string;
    ccv: string;
  };
}

export interface CancelSubscriptionInput {
  mode: 'end_of_term' | 'immediate_or_early';
  confirmEarlyPenalty?: boolean;
  reason?: string;
}

export class BillingDomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'BillingDomainError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const SAO_PAULO_END_OF_DAY_OFFSET = 'T23:59:59.999-03:00';

function extractValidDateOnly(isoDateOnly: string | null | undefined): string | null {
  if (typeof isoDateOnly !== 'string') return null;
  const clean = isoDateOnly.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const [y, m, d] = clean.split('-').map(Number);
  const test = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(test.getTime()) ||
    test.getUTCFullYear() !== y ||
    test.getUTCMonth() !== m - 1 ||
    test.getUTCDate() !== d
  ) {
    return null;
  }
  return clean;
}

export function endOfDaySaoPauloIso(isoDateOnly: string | null | undefined): string {
  const clean = extractValidDateOnly(isoDateOnly);
  if (!clean) {
    return new Date().toISOString();
  }
  return new Date(`${clean}${SAO_PAULO_END_OF_DAY_OFFSET}`).toISOString();
}

export function addMonthsDateOnly(isoDateOnly: string | null | undefined, months: number): string {
  const safeMonths = Number.isFinite(months) && months > 0 ? Math.floor(months) : 1;
  const clean = extractValidDateOnly(isoDateOnly) || getTodayDateOnlySaoPaulo();
  const [y, m, d] = clean.split('-').map(Number);
  const targetZeroMonth = m - 1 + safeMonths;
  const targetYear = y + Math.floor(targetZeroMonth / 12);
  const targetMonthIndex = ((targetZeroMonth % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  const mm = String(targetMonthIndex + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

export function laterDateOnly(
  a: string | null | undefined,
  b: string | null | undefined
): string | null {
  const cleanA = extractValidDateOnly(a);
  const cleanB = extractValidDateOnly(b);
  if (cleanA && cleanB) {
    return cleanA >= cleanB ? cleanA : cleanB;
  }
  return cleanA || cleanB || null;
}

export function addCalendarDaysIso(isoDateOnly: string | null | undefined, days: number): string {
  const cleanDate = extractValidDateOnly(isoDateOnly);
  if (!cleanDate) {
    const fallback = new Date(Date.now() + days * 86_400_000);
    return fallback.toISOString();
  }
  const [y, m, d] = cleanDate.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  const targetDateOnly = shifted.toISOString().slice(0, 10);
  return endOfDaySaoPauloIso(targetDateOnly);
}

export function addMonthsIso(isoDateOnly: string | null | undefined, months: number): string {
  const safeMonths = Number.isFinite(months) && months > 0 ? Math.floor(months) : 1;
  const cleanDate = extractValidDateOnly(isoDateOnly);
  if (!cleanDate) {
    return new Date(Date.now() + safeMonths * 30 * 86_400_000).toISOString();
  }
  return endOfDaySaoPauloIso(addMonthsDateOnly(cleanDate, safeMonths));
}

export function addOneMonthIso(isoDateOnly: string | null | undefined): string {
  return addMonthsIso(isoDateOnly, 1);
}

function maskOpaqueId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 6)}***${trimmed.slice(-2)}`;
}

function maskEmailForLog(raw: string | null | undefined): string | null {
  const normalized = normalizeBillingEmail(raw);
  if (!normalized || !normalized.includes('@')) return null;
  const [local, domain] = normalized.split('@');
  const safeLocal = local.length <= 2 ? `${local[0] || '*'}***` : `${local.slice(0, 2)}***`;
  return `${safeLocal}@${domain}`;
}

export function getTodayDateOnlySaoPaulo(now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function normalizeAsaasPaymentStatus(rawStatus: unknown): BillingPaymentStatus {
  const normalized = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
  switch (normalized) {
    case 'CONFIRMED':
      return 'CONFIRMED';
    case 'RECEIVED':
    case 'RECEIVED_IN_CASH':
    case 'DUNNING_RECEIVED':
    case 'PARTIALLY_REFUNDED':
      return 'RECEIVED';
    case 'OVERDUE':
    case 'DUNNING_REQUESTED':
      return 'OVERDUE';
    case 'REFUNDED':
    case 'REFUND_REQUESTED':
    case 'REFUND_IN_PROGRESS':
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'REFUNDED';
    case 'DELETED':
      return 'DELETED';
    case 'AWAITING_RISK_ANALYSIS':
      return 'AWAITING_RISK_ANALYSIS';
    case 'REPROVED_BY_RISK_ANALYSIS':
      return 'REPROVED';
    case 'CREDIT_CARD_CAPTURE_REFUSED':
      return 'REFUSED';
    default:
      return 'PENDING';
  }
}

export function isPaidPaymentStatus(status: BillingPaymentStatus): boolean {
  return status === 'CONFIRMED' || status === 'RECEIVED';
}

export function evaluatePremiumAccess(
  subscription: SubscriptionRecord | null,
  _payments: BillingPaymentRecord[],
  now: Date = new Date()
): BillingAccessEvaluation {
  if (!subscription) {
    return {
      hasPremiumAccess: false,
      status: 'none',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Nenhuma assinatura contratada até o momento.',
    };
  }

  const nowMs = now.getTime();

  if (subscription.status === 'active') {
    if (subscription.accessUntil) {
      const accessMs = Date.parse(subscription.accessUntil);
      const hardLimitMs = accessMs + OVERDUE_GRACE_PERIOD_DAYS * 86_400_000;
      if (Number.isFinite(accessMs) && nowMs > hardLimitMs) {
        return {
          hasPremiumAccess: false,
          status: 'suspended',
          inGracePeriod: false,
          daysRemainingInGrace: 0,
          graceUntil: new Date(hardLimitMs).toISOString(),
          reason:
            'Ciclo pago encerrado sem confirmação de renovação dentro do prazo de tolerância. Sincronize com o Asaas ou regularize a cobrança.',
        };
      }
    }
    return {
      hasPremiumAccess: true,
      status: 'active',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Assinatura ativa e confirmada.',
    };
  }

  if (subscription.status === 'past_due_grace') {
    const graceIso = subscription.graceUntil || null;
    if (graceIso) {
      const graceMs = Date.parse(graceIso);
      if (Number.isFinite(graceMs) && nowMs <= graceMs) {
        const daysRemaining = Math.max(1, Math.ceil((graceMs - nowMs) / 86_400_000));
        return {
          hasPremiumAccess: true,
          status: 'past_due_grace',
          inGracePeriod: true,
          daysRemainingInGrace: daysRemaining,
          graceUntil: graceIso,
          reason: `Fatura vencida em período de tolerância (${daysRemaining} dia(s) restante(s) dos ${OVERDUE_GRACE_PERIOD_DAYS} dias corridos).`,
        };
      }
    }
    return {
      hasPremiumAccess: false,
      status: 'suspended',
      inGracePeriod: false,
      daysRemainingInGrace: 0,
      graceUntil: graceIso,
      reason: `Prazo de tolerância de ${OVERDUE_GRACE_PERIOD_DAYS} dias corridos após o vencimento encerrado.`,
    };
  }

  if (subscription.status === 'completed_annual') {
    const endMs = subscription.accessUntil ? Date.parse(subscription.accessUntil) : 0;
    if (endMs && nowMs <= endMs) {
      return {
        hasPremiumAccess: true,
        status: 'completed_annual',
        inGracePeriod: false,
        daysRemainingInGrace: null,
        graceUntil: null,
        reason: 'Ciclo de 12 meses concluído; acesso vigente até o término do último período pago.',
      };
    }
    return {
      hasPremiumAccess: false,
      status: 'completed_annual',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Compromisso anual de 12 meses finalizado. Escolha um plano para continuar.',
    };
  }

  if (subscription.status === 'canceled') {
    const accessMs = subscription.accessUntil ? Date.parse(subscription.accessUntil) : 0;
    if (accessMs && nowMs <= accessMs) {
      return {
        hasPremiumAccess: true,
        status: 'canceled',
        inGracePeriod: false,
        daysRemainingInGrace: null,
        graceUntil: null,
        reason: 'Assinatura cancelada sem novas cobranças; acesso mantido até o fim do ciclo pago.',
      };
    }
    return {
      hasPremiumAccess: false,
      status: 'canceled',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Assinatura cancelada e período pago encerrado.',
    };
  }

  if (subscription.status === 'pending_payment') {
    return {
      hasPremiumAccess: false,
      status: 'pending_payment',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Aguardando confirmação oficial do pagamento pelo Asaas.',
    };
  }

  if (subscription.status === 'refunded') {
    return {
      hasPremiumAccess: false,
      status: 'refunded',
      inGracePeriod: false,
      daysRemainingInGrace: null,
      graceUntil: null,
      reason: 'Pagamento estornado; acesso suspenso.',
    };
  }

  return {
    hasPremiumAccess: false,
    status: 'suspended',
    inGracePeriod: false,
    daysRemainingInGrace: null,
    graceUntil: subscription.graceUntil || null,
    reason: 'Assinatura suspensa por inadimplência ou pagamento recusado.',
  };
}

export function resolveAnnualEarlyCancellationFeePercent(
  env: NodeJS.ProcessEnv = process.env
): number | null {
  const raw = env.ANNUAL_EARLY_CANCELLATION_FEE_PERCENT?.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return parsed;
}

export function verifyWebhookTokenTimingSafe(
  providedToken: string | undefined,
  expectedToken: string
): boolean {
  if (!providedToken || !expectedToken) return false;
  const providedBuf = Buffer.from(providedToken.trim(), 'utf8');
  const expectedBuf = Buffer.from(expectedToken.trim(), 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function buildAsaasSubscriptionExternalRef(
  uid: string,
  orderId: string,
  planId: BillingPlanId
): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const safeOrder = orderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return `ipcacasa_uid_${safeUid}__ord_${safeOrder}__plan_${planId}`;
}

export function parseAsaasExternalReference(rawRef: string | null | undefined): {
  uid: string | null;
  orderId: string | null;
  planId: BillingPlanId | null;
} {
  const ref = typeof rawRef === 'string' ? rawRef.trim() : '';
  if (!ref || !ref.startsWith('ipcacasa_uid_')) {
    return { uid: null, orderId: null, planId: null };
  }
  const rest = ref.slice('ipcacasa_uid_'.length);

  // Novo formato estruturado: ipcacasa_uid_<uid>__ord_<orderId>__plan_<planId>
  if (rest.includes('__ord_')) {
    const [rawUid, afterOrd = ''] = rest.split('__ord_');
    const [rawOrder, rawPlan = ''] = afterOrd.split('__plan_');
    const uid = rawUid && !rawUid.includes('/') ? rawUid.trim() : null;
    const orderId = rawOrder && !rawOrder.includes('/') ? rawOrder.trim() : null;
    const trimmedPlan = rawPlan.trim();
    const planId: BillingPlanId | null = isValidBillingPlanId(trimmedPlan) ? trimmedPlan : null;
    return { uid, orderId, planId };
  }

  // Formato legado: ipcacasa_uid_<uid>_plan_<planId> ou ipcacasa_uid_<uid>
  const [rawUid, rawPlan = ''] = rest.split('_plan_');
  const uid = rawUid && !rawUid.includes('/') ? rawUid.trim() : null;
  const trimmedPlan = rawPlan.trim();
  const planId: BillingPlanId | null = isValidBillingPlanId(trimmedPlan) ? trimmedPlan : null;
  return { uid, orderId: null, planId };
}

export function isPaymentPendingAndUnexpired(
  payment: BillingPaymentRecord | null | undefined,
  now: Date = new Date()
): boolean {
  if (!payment) return false;
  if (payment.status !== 'PENDING' && payment.status !== 'AWAITING_RISK_ANALYSIS') {
    return false;
  }
  if (payment.pixExpirationDate) {
    const expMs = Date.parse(payment.pixExpirationDate);
    if (Number.isFinite(expMs) && expMs <= now.getTime()) {
      return false;
    }
  }
  return true;
}

export class BillingService {
  private readonly store: BillingStore;
  private readonly asaas: AsaasClient;
  private readonly env: NodeJS.ProcessEnv;
  private readonly emailService: TransactionalEmailService;

  private readonly autoReconcileLastAttemptMs = new Map<string, number>();

  constructor(
    store: BillingStore,
    asaas: AsaasClient = new AsaasClient(),
    env: NodeJS.ProcessEnv = process.env,
    emailService?: TransactionalEmailService
  ) {
    this.store = store;
    this.asaas = asaas;
    this.env = env;
    this.emailService = emailService ?? new TransactionalEmailService(store, undefined, env);
  }

  public isEmailServiceConfigured(): boolean {
    return this.emailService.isConfigured();
  }

  private async emitMonitoringAlert(params: {
    type: BillingIncidentRecord['type'];
    severity: BillingIncidentRecord['severity'];
    uid?: string | null;
    paymentId?: string | null;
    subscriptionId?: string | null;
    message: string;
  }): Promise<void> {
    const incident: BillingIncidentRecord = {
      id: `inc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      type: params.type,
      severity: params.severity,
      maskedUid: maskOpaqueId(params.uid),
      maskedPaymentId: maskOpaqueId(params.paymentId),
      maskedSubscriptionId: maskOpaqueId(params.subscriptionId),
      message: params.message.slice(0, 320),
      createdAt: new Date().toISOString(),
    };
    const logLine = `[IPCA-Casa BillingMonitor] severity=${incident.severity} type=${incident.type} uid=${incident.maskedUid || 'none'} sub=${incident.maskedSubscriptionId || 'none'} pay=${incident.maskedPaymentId || 'none'} msg=${incident.message}`;
    if (incident.severity === 'critical') {
      console.error(logLine);
    } else if (incident.severity === 'warning') {
      console.warn(logLine);
    } else {
      console.info(logLine);
    }
    await this.store.recordBillingIncident(incident).catch(() => undefined);
  }

  private inferPlanIdFromBillingContext(params: {
    explicitPlanId?: BillingPlanId | null;
    orderPlanId?: BillingPlanId | null;
    maxPayments?: number | null;
    description?: string | null;
    value?: number | null;
  }): BillingPlanId {
    if (params.explicitPlanId && isValidBillingPlanId(params.explicitPlanId)) {
      return params.explicitPlanId;
    }
    if (params.orderPlanId && isValidBillingPlanId(params.orderPlanId)) {
      return params.orderPlanId;
    }
    if (params.maxPayments === 12) {
      return 'annual';
    }
    if (typeof params.description === 'string' && /anual/i.test(params.description)) {
      return 'annual';
    }
    if (
      typeof params.value === 'number' &&
      Math.abs(params.value - COMMERCIAL_PLANS.annual.monthlyPrice) < 0.05
    ) {
      return 'annual';
    }
    return 'monthly';
  }

  private buildReconstructedSubscription(params: {
    uid: string;
    userEmail: string;
    planId: BillingPlanId;
    asaasCustomerId: string;
    asaasSubscriptionId: string | null;
    billingType: BillingPaymentMethod;
    monthlyValue: number;
    nextDueDate: string | null;
    endDate?: string | null;
    activeOrderId?: string | null;
    reason: string;
  }): SubscriptionRecord {
    const plan = COMMERCIAL_PLANS[params.planId];
    const nowIso = new Date().toISOString();
    const safeMonthlyValue =
      Number.isFinite(params.monthlyValue) && params.monthlyValue >= 0
        ? params.monthlyValue
        : plan.monthlyPrice;
    const totalCommitment =
      plan.maxPayments && plan.maxPayments > 0
        ? Number((safeMonthlyValue * plan.maxPayments).toFixed(2))
        : safeMonthlyValue;

    return {
      id: 'subscription',
      userId: params.uid,
      userEmail: normalizeBillingEmail(params.userEmail),
      activeOrderId: params.activeOrderId || null,
      asaasCustomerId: params.asaasCustomerId,
      asaasSubscriptionId: params.asaasSubscriptionId,
      planId: plan.id,
      planName: plan.name,
      monthlyValue: safeMonthlyValue,
      originalMonthlyValue: plan.monthlyPrice,
      totalCommitment,
      billingType: params.billingType,
      cycle: 'MONTHLY',
      maxPayments: plan.maxPayments,
      paidCyclesCount: 0,
      status: 'pending_payment',
      contractedAt: nowIso,
      confirmedAt: null,
      nextDueDate: params.nextDueDate || getTodayDateOnlySaoPaulo(),
      accessUntil: null,
      graceUntil: null,
      endDate: params.endDate || null,
      canceledAt: null,
      cancelAtPeriodEnd: false,
      earlyCancellationRequestedAt: null,
      earlyCancellationFeePercentConfigured: resolveAnnualEarlyCancellationFeePercent(this.env),
      termsAcceptedAt: nowIso,
      cardBrand: null,
      cardLast4: null,
      couponContract: null,
      history: [
        {
          id: `hist_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          at: nowIso,
          event: 'SUBSCRIPTION_RECONSTRUCTED',
          statusAfter: 'pending_payment',
          detail: params.reason,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  private async auditSubscriptionConsistency(
    uid: string,
    subscription: SubscriptionRecord | null,
    payments: BillingPaymentRecord[],
    now: Date = new Date()
  ): Promise<void> {
    const access = evaluatePremiumAccess(subscription, payments, now);
    const scopedPaid = payments.filter(
      (p) =>
        isPaidPaymentStatus(p.status) &&
        (!subscription?.asaasSubscriptionId ||
          !p.asaasSubscriptionId ||
          p.asaasSubscriptionId === subscription.asaasSubscriptionId)
    );
    const isZeroCourtesy = Boolean(
      subscription &&
        !subscription.asaasSubscriptionId &&
        subscription.monthlyValue === 0 &&
        subscription.couponContract?.discountedMonthlyValue === 0 &&
        subscription.couponContract?.redemptionStatus === 'confirmed'
    );

    if (scopedPaid.length > 0 && !subscription) {
      await this.emitMonitoringAlert({
        type: 'paid_without_active_subscription',
        severity: 'critical',
        uid,
        paymentId: scopedPaid[0].id,
        message: 'Pagamento confirmado localizado para o usuário, mas sem registro de assinatura ativa.',
      });
    } else if (
      subscription &&
      subscription.status === 'active' &&
      !isZeroCourtesy &&
      scopedPaid.length === 0
    ) {
      await this.emitMonitoringAlert({
        type: 'active_without_paid_payment',
        severity: 'warning',
        uid,
        subscriptionId: subscription.asaasSubscriptionId,
        message: 'Assinatura marcada como ativa sem pagamento confirmado vinculado no histórico.',
      });
    }

    if (subscription?.accessUntil) {
      const parsedUntil = Date.parse(subscription.accessUntil);
      if (Number.isNaN(parsedUntil)) {
        await this.emitMonitoringAlert({
          type: 'date_inconsistency',
          severity: 'warning',
          uid,
          subscriptionId: subscription.asaasSubscriptionId,
          message: 'Campo accessUntil inválido na assinatura persistida.',
        });
      }
    }

    if (
      subscription &&
      subscription.status === 'active' &&
      scopedPaid.length > 0 &&
      !access.hasPremiumAccess &&
      subscription.accessUntil &&
      Date.parse(subscription.accessUntil) > now.getTime()
    ) {
      await this.emitMonitoringAlert({
        type: 'paid_without_active_subscription',
        severity: 'critical',
        uid,
        subscriptionId: subscription.asaasSubscriptionId,
        message: 'Assinatura ativa com pagamento confirmado e vigência válida retornou acesso negado.',
      });
    }
  }

  private pushHistory(
    sub: SubscriptionRecord,
    event: string,
    statusAfter: SubscriptionStatus,
    detail: string
  ): SubscriptionRecord {
    const entry: SubscriptionHistoryEntry = {
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      at: new Date().toISOString(),
      event,
      statusBefore: sub.status,
      statusAfter,
      detail,
    };
    const currentHistory = Array.isArray(sub.history) ? sub.history : [];
    return {
      ...sub,
      status: statusAfter,
      history: [entry, ...currentHistory].slice(0, 40),
      updatedAt: new Date().toISOString(),
    };
  }

  private pushOrderHistory(
    order: CheckoutOrderRecord,
    event: string,
    statusAfter: CheckoutOrderStatus,
    detail: string
  ): CheckoutOrderRecord {
    const nowIso = new Date().toISOString();
    const entry: CheckoutOrderHistoryEntry = {
      id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      at: nowIso,
      event,
      statusBefore: order.status,
      statusAfter,
      detail,
    };
    const currentHistory = Array.isArray(order.history) ? order.history : [];
    return {
      ...order,
      status: statusAfter,
      history: [entry, ...currentHistory].slice(0, 30),
      updatedAt: nowIso,
    };
  }

  private async resolveOrderForSubscription(
    uid: string,
    subscription: SubscriptionRecord | null,
    explicitOrderId?: string | null,
    asaasPaymentId?: string | null
  ): Promise<CheckoutOrderRecord | null> {
    if (explicitOrderId) {
      const byExplicit = await this.store.getCheckoutOrder(explicitOrderId);
      if (byExplicit && byExplicit.userId === uid) return byExplicit;
    }
    if (subscription?.activeOrderId) {
      const bySubActive = await this.store.getCheckoutOrder(subscription.activeOrderId);
      if (bySubActive && bySubActive.userId === uid) return bySubActive;
    }
    if (asaasPaymentId) {
      const byPay = await this.store.findCheckoutOrderByAsaasPayment(asaasPaymentId);
      if (byPay && byPay.userId === uid) return byPay;
    }
    if (subscription?.asaasSubscriptionId) {
      const bySubId = await this.store.findCheckoutOrderByAsaasSubscription(
        subscription.asaasSubscriptionId
      );
      if (bySubId && bySubId.userId === uid) return bySubId;
    }
    const orders = await this.store.listUserCheckoutOrders(uid);
    return orders[0] ?? null;
  }

  private async syncCheckoutOrderState(params: {
    uid: string;
    subscription: SubscriptionRecord;
    payments: BillingPaymentRecord[];
    explicitOrderId?: string | null;
    triggerPaymentId?: string | null;
    eventLabel: string;
  }): Promise<CheckoutOrderRecord | null> {
    const order = await this.resolveOrderForSubscription(
      params.uid,
      params.subscription,
      params.explicitOrderId,
      params.triggerPaymentId
    );
    if (!order) return null;

    const scopedPayments = params.subscription.asaasSubscriptionId
      ? params.payments.filter(
          (p) =>
            !p.asaasSubscriptionId ||
            p.asaasSubscriptionId === params.subscription.asaasSubscriptionId
        )
      : params.payments;

    const paidPayment = scopedPayments.find((p) => isPaidPaymentStatus(p.status));
    const pendingPayment = scopedPayments.find((p) => isPaymentPendingAndUnexpired(p));
    const refusedPayment = scopedPayments.find(
      (p) => p.status === 'REFUSED' || p.status === 'REPROVED'
    );
    const expiredPayment = scopedPayments.find(
      (p) =>
        p.status === 'OVERDUE' ||
        p.status === 'DELETED' ||
        ((p.status === 'PENDING' || p.status === 'AWAITING_RISK_ANALYSIS') &&
          !isPaymentPendingAndUnexpired(p))
    );

    let nextStatus: CheckoutOrderStatus = order.status;
    const nowIso = new Date().toISOString();
    let confirmedAt = order.confirmedAt ?? null;
    let expiredAt = order.expiredAt ?? null;
    let canceledAt = order.canceledAt ?? null;

    if (paidPayment || params.subscription.status === 'active' || params.subscription.status === 'completed_annual') {
      nextStatus = 'confirmed';
      confirmedAt = confirmedAt || paidPayment?.confirmedDate || nowIso;
    } else if (params.subscription.status === 'canceled') {
      nextStatus = 'canceled';
      canceledAt = canceledAt || params.subscription.canceledAt || nowIso;
    } else if (refusedPayment) {
      nextStatus = 'refused';
    } else if (expiredPayment && !pendingPayment) {
      nextStatus = 'expired';
      expiredAt = expiredAt || nowIso;
    } else if (pendingPayment) {
      nextStatus = 'pending_payment';
    }

    const latestRefPayment = paidPayment || pendingPayment || refusedPayment || expiredPayment || scopedPayments[0];
    let updatedOrder: CheckoutOrderRecord = {
      ...order,
      asaasCustomerId: params.subscription.asaasCustomerId || order.asaasCustomerId || null,
      asaasSubscriptionId:
        params.subscription.asaasSubscriptionId || order.asaasSubscriptionId || null,
      asaasPaymentId: latestRefPayment?.asaasPaymentId || order.asaasPaymentId || null,
      asaasPaymentStatus: latestRefPayment?.status || order.asaasPaymentStatus || null,
      dueDate: latestRefPayment?.dueDate || order.dueDate || null,
      invoiceUrl: latestRefPayment?.invoiceUrl || order.invoiceUrl || null,
      confirmedAt,
      expiredAt,
      canceledAt,
      updatedAt: nowIso,
    };

    if (nextStatus !== order.status) {
      updatedOrder = this.pushOrderHistory(
        updatedOrder,
        params.eventLabel,
        nextStatus,
        `Status do pedido atualizado de ${order.status} para ${nextStatus} (${params.eventLabel}).`
      );
    }

    await this.store.saveCheckoutOrder(updatedOrder);
    return updatedOrder;
  }

  private async dispatchChargeGeneratedEmailSafe(params: {
    uid: string;
    toEmail: string;
    toName: string;
    order: CheckoutOrderRecord;
    subscription: SubscriptionRecord;
    payment: BillingPaymentRecord;
  }): Promise<void> {
    if (!params.toEmail) return;
    try {
      await this.emailService.sendChargeGeneratedEmail({
        userId: params.uid,
        toEmail: params.toEmail,
        toName: params.toName,
        orderId: params.order.id,
        asaasSubscriptionId: params.subscription.asaasSubscriptionId ?? null,
        asaasPaymentId: params.payment.asaasPaymentId,
        planName: params.subscription.planName,
        amount: params.payment.value,
        originalAmount: params.payment.originalValue ?? params.order.originalAmount,
        discountAmount: params.payment.discountAmount ?? params.order.discountAmount,
        couponCode: params.payment.couponCode ?? params.order.couponCode ?? null,
        dueDate: params.payment.dueDate,
        billingType: params.payment.billingType,
        paymentUrl: params.payment.invoiceUrl || params.payment.bankSlipUrl || null,
      });
    } catch (err) {
      const safeMsg = err instanceof Error ? err.message.slice(0, 140) : 'erro desconhecido';
      console.error(`[IPCA-Casa Billing] Falha não bloqueante ao enviar e-mail de cobrança: ${safeMsg}`);
    }
  }

  private async dispatchPaymentConfirmedEmailSafe(params: {
    uid: string;
    subscription: SubscriptionRecord;
    order: CheckoutOrderRecord | null;
    paidPayment: BillingPaymentRecord;
  }): Promise<void> {
    const toEmail = (params.order?.userEmail || params.subscription.userEmail || '').trim().toLowerCase();
    const toName = (params.order?.userName || 'Cliente').trim();
    if (!toEmail) return;
    try {
      await this.emailService.sendPaymentConfirmedEmail({
        userId: params.uid,
        toEmail,
        toName,
        orderId: params.order?.id ?? params.subscription.activeOrderId ?? null,
        asaasSubscriptionId: params.subscription.asaasSubscriptionId ?? null,
        asaasPaymentId: params.paidPayment.asaasPaymentId,
        planName: params.subscription.planName,
        amount: params.paidPayment.value,
        confirmedAt: params.paidPayment.confirmedDate || params.subscription.confirmedAt || new Date().toISOString(),
      });
    } catch (err) {
      const safeMsg = err instanceof Error ? err.message.slice(0, 140) : 'erro desconhecido';
      console.error(`[IPCA-Casa Billing] Falha não bloqueante ao enviar e-mail de confirmação: ${safeMsg}`);
    }
  }

  private async enrichPaymentInstructions(
    payment: AsaasPaymentResponse,
    existing: BillingPaymentRecord | undefined,
    planId: BillingPlanId,
    uid: string,
    cycleNumber: number | null,
    options?: { skipRemoteEnrichment?: boolean }
  ): Promise<BillingPaymentRecord> {
    const nowIso = new Date().toISOString();
    const normalizedStatus = normalizeAsaasPaymentStatus(payment.status);

    let pixPayload = existing?.pixPayload ?? null;
    let pixEncodedImage = existing?.pixEncodedImage ?? null;
    let pixExpirationDate = existing?.pixExpirationDate ?? null;
    let boletoIdentificationField = existing?.boletoIdentificationField ?? null;
    let boletoBarCode = existing?.boletoBarCode ?? null;

    if (
      !options?.skipRemoteEnrichment &&
      payment.billingType === 'PIX' &&
      normalizedStatus === 'PENDING' &&
      (!pixPayload || !pixEncodedImage) &&
      this.asaas.isConfigured()
    ) {
      try {
        const qr = await this.asaas.getPaymentPixQrCode(payment.id);
        pixPayload = qr.payload || null;
        pixEncodedImage = qr.encodedImage || null;
        pixExpirationDate = qr.expirationDate || null;
      } catch {
        // Asaas pode ainda estar finalizando a geração; reconciliação buscará depois
      }
    }

    if (
      !options?.skipRemoteEnrichment &&
      payment.billingType === 'BOLETO' &&
      normalizedStatus === 'PENDING' &&
      !boletoIdentificationField &&
      this.asaas.isConfigured()
    ) {
      try {
        const boleto = await this.asaas.getPaymentBoletoIdentificationField(payment.id);
        boletoIdentificationField = boleto.identificationField || null;
        boletoBarCode = boleto.barCode || null;
      } catch {
        // fallback para bankSlipUrl se ainda não indexado
      }
    }

    const safePaymentId = String(payment.id).trim().replace(/\//g, '_');
    const numericValue = Number(payment.value);
    const safeValue = Number.isFinite(numericValue) ? numericValue : existing?.value ?? 0;
    const rawBillingType = typeof payment.billingType === 'string' ? payment.billingType.trim().toUpperCase() : '';
    const safeBillingType: BillingPaymentMethod =
      rawBillingType === 'PIX' || rawBillingType === 'CREDIT_CARD' || rawBillingType === 'BOLETO'
        ? rawBillingType
        : existing?.billingType || 'PIX';
    const safeDueDate =
      typeof payment.dueDate === 'string' && payment.dueDate.trim().length >= 8
        ? payment.dueDate.trim()
        : existing?.dueDate || getTodayDateOnlySaoPaulo();
    const safeSubId =
      typeof payment.subscription === 'string' && payment.subscription.trim()
        ? payment.subscription.trim()
        : existing?.asaasSubscriptionId ?? undefined;

    return {
      id: safePaymentId,
      userId: uid,
      asaasPaymentId: safePaymentId,
      asaasSubscriptionId: safeSubId,
      planId,
      cycleNumber,
      value: safeValue,
      originalValue: existing?.originalValue ?? null,
      discountAmount: existing?.discountAmount ?? null,
      couponCode: existing?.couponCode ?? null,
      billingType: safeBillingType,
      status: normalizedStatus,
      dueDate: safeDueDate,
      confirmedDate:
        (typeof payment.confirmedDate === 'string' && payment.confirmedDate) ||
        (typeof payment.paymentDate === 'string' && payment.paymentDate) ||
        existing?.confirmedDate ||
        null,
      invoiceUrl:
        sanitizeHttpsPaymentUrl(payment.invoiceUrl) ||
        sanitizeHttpsPaymentUrl(existing?.invoiceUrl) ||
        null,
      bankSlipUrl:
        sanitizeHttpsPaymentUrl(payment.bankSlipUrl) ||
        sanitizeHttpsPaymentUrl(existing?.bankSlipUrl) ||
        null,
      boletoIdentificationField,
      boletoBarCode,
      pixPayload,
      pixEncodedImage,
      pixExpirationDate,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };
  }

  private async syncCouponContractLifecycle(
    sub: SubscriptionRecord,
    payments: BillingPaymentRecord[],
    now: Date = new Date()
  ): Promise<SubscriptionRecord> {
    const contract = sub.couponContract;
    if (!contract) {
      return sub;
    }

    const scopedPayments = sub.asaasSubscriptionId
      ? payments.filter(
          (p) => !p.asaasSubscriptionId || p.asaasSubscriptionId === sub.asaasSubscriptionId
        )
      : payments;

    const sortedAsc = [...scopedPayments].sort((a, b) =>
      String(a.dueDate || '').localeCompare(String(b.dueDate || ''))
    );
    const paidPayments = sortedAsc.filter((p) => isPaidPaymentStatus(p.status));
    const pendingPayments = sortedAsc.filter(
      (p) => p.status === 'PENDING' || p.status === 'AWAITING_RISK_ANALYSIS'
    );
    const refusedOrDeletedPayments = sortedAsc.filter(
      (p) => p.status === 'REFUSED' || p.status === 'REPROVED' || p.status === 'DELETED'
    );

    const effectiveDurationCycles = resolveEffectiveDurationCycles(
      contract.durationType,
      contract.durationCycles
    );
    const nowIso = now.toISOString();

    let nextContract: AppliedCouponContract = { ...contract };
    let nextMonthlyValue = sub.monthlyValue;

    // 1) Pagamento legitimamente confirmado -> confirma utilização definitivamente (idempotente)
    if (paidPayments.length > 0 && sub.asaasSubscriptionId) {
      if (nextContract.redemptionStatus === 'reserved') {
        const confirmRes = await this.store.confirmCouponReservationAtomically({
          reservationId: nextContract.reservationId,
          asaasSubscriptionId: sub.asaasSubscriptionId,
          asaasPaymentId: paidPayments[0].asaasPaymentId,
          now,
        });
        if (confirmRes.confirmed) {
          nextContract = {
            ...nextContract,
            redemptionStatus: 'confirmed',
            redemptionId: confirmRes.redemption?.id ?? nextContract.redemptionId ?? null,
          };
        }
      }

      const appliedCount =
        effectiveDurationCycles !== null
          ? Math.min(paidPayments.length, effectiveDurationCycles)
          : paidPayments.length;
      nextContract = {
        ...nextContract,
        appliedCyclesCount: Math.max(nextContract.appliedCyclesCount || 0, appliedCount),
      };

      // Quando a duração determinada foi concluída, garante restauração do preço normal no Asaas para ciclos futuros
      if (effectiveDurationCycles !== null && paidPayments.length >= effectiveDurationCycles) {
        nextMonthlyValue = nextContract.originalMonthlyValue;
        const hasMoreFutureCycles =
          !sub.maxPayments || effectiveDurationCycles < sub.maxPayments;

        if (
          !nextContract.regularPriceRestoredInAsaas &&
          hasMoreFutureCycles &&
          this.asaas.isConfigured()
        ) {
          try {
            await this.asaas.updateSubscription(sub.asaasSubscriptionId, {
              value: nextContract.originalMonthlyValue,
              updatePendingPayments: false,
            });
            nextContract = {
              ...nextContract,
              regularPriceRestoredInAsaas: true,
              regularPriceRestoredAt: nowIso,
            };
          } catch {
            // Não interrompe webhook; próxima reconciliação ou evento tentará novamente
          }
        }
      }
    }

    // 2) Estorno / Chargeback preserva histórico sem reativar cupom já utilizado
    if (sub.status === 'refunded') {
      if (
        nextContract.redemptionStatus === 'confirmed' ||
        nextContract.redemptionStatus === 'canceled_retained'
      ) {
        await this.store.markCouponRedemptionRetained({
          redemptionId: nextContract.redemptionId,
          reservationId: nextContract.reservationId,
          asaasSubscriptionId: sub.asaasSubscriptionId,
          retentionStatus: 'refunded_retained',
          now,
        });
        nextContract = {
          ...nextContract,
          redemptionStatus: 'refunded_retained',
        };
      } else if (nextContract.redemptionStatus === 'reserved' && paidPayments.length === 0) {
        await this.store.releaseCouponReservationAtomically(
          nextContract.reservationId,
          'payment_refunded_before_confirmation',
          now
        );
        nextContract = {
          ...nextContract,
          redemptionStatus: 'released',
        };
      }
    } else if (sub.status === 'canceled') {
      // 3) Cancelamento após uso confirmado retém histórico; antes do pagamento libera reserva
      if (nextContract.redemptionStatus === 'confirmed') {
        await this.store.markCouponRedemptionRetained({
          redemptionId: nextContract.redemptionId,
          reservationId: nextContract.reservationId,
          asaasSubscriptionId: sub.asaasSubscriptionId,
          retentionStatus: 'canceled_retained',
          now,
        });
        nextContract = {
          ...nextContract,
          redemptionStatus: 'canceled_retained',
        };
      } else if (nextContract.redemptionStatus === 'reserved' && paidPayments.length === 0) {
        await this.store.releaseCouponReservationAtomically(
          nextContract.reservationId,
          'subscription_canceled_before_payment',
          now
        );
        nextContract = {
          ...nextContract,
          redemptionStatus: 'released',
        };
      }
    } else if (
      paidPayments.length === 0 &&
      pendingPayments.length === 0 &&
      refusedOrDeletedPayments.length > 0 &&
      nextContract.redemptionStatus === 'reserved'
    ) {
      // 4) Pagamento recusado / reprovado / excluído sem conclusão libera a reserva temporária
      await this.store.releaseCouponReservationAtomically(
        nextContract.reservationId,
        'payment_refused_or_deleted',
        now
      );
      nextContract = {
        ...nextContract,
        redemptionStatus: 'released',
      };
    }

    return {
      ...sub,
      monthlyValue: nextMonthlyValue,
      couponContract: nextContract,
    };
  }

  private recomputeSubscriptionFromPayments(
    sub: SubscriptionRecord,
    payments: BillingPaymentRecord[],
    now: Date = new Date()
  ): SubscriptionRecord {
    // Assinatura 100% gratuita (validada no servidor com valor final R$ 0,00)
    // não gera cobranças no Asaas e não deve ser rebaixada para pending_payment por ausência de faturas.
    const isZeroAmountCourtesySubscription =
      !sub.asaasSubscriptionId &&
      sub.monthlyValue === 0 &&
      sub.couponContract?.discountedMonthlyValue === 0 &&
      sub.couponContract?.redemptionStatus === 'confirmed';

    if (isZeroAmountCourtesySubscription) {
      return sub;
    }

    // Isola estritamente as cobranças pertencentes à assinatura atual para evitar contaminação por assinaturas antigas
    const scopedPayments = sub.asaasSubscriptionId
      ? payments.filter(
          (p) => !p.asaasSubscriptionId || p.asaasSubscriptionId === sub.asaasSubscriptionId
        )
      : payments;

    const sortedAsc = [...scopedPayments].sort((a, b) =>
      String(a.dueDate || '').localeCompare(String(b.dueDate || ''))
    );
    const paidPayments = sortedAsc.filter((p) => isPaidPaymentStatus(p.status));
    const overduePayments = sortedAsc.filter((p) => p.status === 'OVERDUE');
    const pendingPayments = sortedAsc.filter(
      (p) => p.status === 'PENDING' || p.status === 'AWAITING_RISK_ANALYSIS'
    );
    const refusedPayments = sortedAsc.filter((p) => p.status === 'REFUSED' || p.status === 'REPROVED');
    const refundedPayments = sortedAsc.filter((p) => p.status === 'REFUNDED');
    const settledPayments = sortedAsc.filter(
      (p) =>
        p.status !== 'PENDING' &&
        p.status !== 'AWAITING_RISK_ANALYSIS' &&
        p.status !== 'DELETED'
    );

    const paidCyclesCount = paidPayments.length;
    const latestPaid = paidPayments[paidPayments.length - 1];
    const nextPendingOrOverdue = overduePayments[0] || pendingPayments[0];

    let nextDueDate = sub.nextDueDate || null;
    if (nextPendingOrOverdue) {
      nextDueDate = nextPendingOrOverdue.dueDate;
    } else if (latestPaid) {
      nextDueDate = addMonthsDateOnly(latestPaid.dueDate, 1);
    }

    let accessUntil = sub.accessUntil || null;
    if (latestPaid) {
      const effectiveAnchorDate =
        laterDateOnly(latestPaid.dueDate, latestPaid.confirmedDate) || latestPaid.dueDate;
      accessUntil = addOneMonthIso(effectiveAnchorDate);
    }

    let nextStatus: SubscriptionStatus = sub.status;
    let graceUntil: string | null = sub.graceUntil || null;

    const latestSettled = settledPayments[settledPayments.length - 1];
    const isLatestRefunded =
      latestSettled?.status === 'REFUNDED' ||
      (refundedPayments.length > 0 && paidPayments.length === 0);

    if (isLatestRefunded) {
      // Estorno ou chargeback revoga imediatamente o acesso Premium, inclusive se havia cancelamento prévio
      nextStatus = 'refunded';
      graceUntil = null;
      accessUntil = null;
    } else if (sub.status === 'canceled') {
      nextStatus = 'canceled';
    } else if (sub.planId === 'annual' && paidCyclesCount >= 12) {
      nextStatus = 'completed_annual';
      graceUntil = null;
    } else if (overduePayments.length > 0) {
      const oldestOverdue = overduePayments[0];
      const computedGraceUntil = addCalendarDaysIso(oldestOverdue.dueDate, OVERDUE_GRACE_PERIOD_DAYS);
      graceUntil = computedGraceUntil;
      if (now.getTime() <= Date.parse(computedGraceUntil)) {
        nextStatus = 'past_due_grace';
      } else {
        nextStatus = 'suspended';
      }
    } else if (paidPayments.length > 0 && pendingPayments.length === 0 && refusedPayments.length > 0) {
      // Última cobrança efetivada foi recusada sem nova pendente
      if (latestSettled && (latestSettled.status === 'REFUSED' || latestSettled.status === 'REPROVED')) {
        const computedGraceUntil = addCalendarDaysIso(
          latestSettled.dueDate,
          OVERDUE_GRACE_PERIOD_DAYS
        );
        graceUntil = computedGraceUntil;
        nextStatus = now.getTime() <= Date.parse(computedGraceUntil) ? 'past_due_grace' : 'suspended';
      } else {
        nextStatus = 'active';
        graceUntil = null;
      }
    } else if (paidPayments.length > 0) {
      nextStatus = 'active';
      graceUntil = null;
    } else if (refusedPayments.length > 0 && pendingPayments.length === 0) {
      nextStatus = 'suspended';
      graceUntil = null;
    } else {
      nextStatus = 'pending_payment';
    }

    const updated: SubscriptionRecord = {
      ...sub,
      paidCyclesCount,
      nextDueDate,
      accessUntil,
      graceUntil,
      endDate:
        sub.planId === 'annual' && latestPaid && paidCyclesCount >= 12
          ? addOneMonthIso(latestPaid.dueDate)
          : sub.endDate || null,
      updatedAt: now.toISOString(),
    };

    if (nextStatus !== sub.status) {
      return this.pushHistory(
        updated,
        'STATUS_EVALUATION',
        nextStatus,
        `Status atualizado automaticamente para ${nextStatus} após avaliação das cobranças.`
      );
    }

    return updated;
  }

  public async recoverPendingPaymentsForUser(
    uid: string,
    authEmail?: string | null,
    resolvedBy = 'auto_recovery'
  ): Promise<{ recoveredCount: number }> {
    const normalizedEmail = normalizeBillingEmail(authEmail);
    if (normalizedEmail) {
      await this.store.mapEmailToUid(normalizedEmail, uid).catch(() => undefined);
    }

    const pendingItems = await this.store.listPendingRecoveryPayments({
      uid,
      email: normalizedEmail || undefined,
      status: 'pending',
    });

    if (pendingItems.length === 0) {
      return { recoveredCount: 0 };
    }

    let recoveredCount = 0;
    let subscription = await this.store.getUserSubscription(uid);
    const existingPayments = await this.store.listUserPayments(uid);
    const paymentsMap = new Map(existingPayments.map((p) => [p.id, p]));

    for (const item of pendingItems) {
      // Proteção estrita contra cross-account: nunca vincula pagamento já atribuído a outro UID
      if (item.resolvedUid && item.resolvedUid !== uid) {
        continue;
      }

      const planId = this.inferPlanIdFromBillingContext({
        explicitPlanId: item.planId,
        value: item.value,
      });

      if (!subscription) {
        subscription = this.buildReconstructedSubscription({
          uid,
          userEmail: normalizedEmail || item.buyerEmail || '',
          planId,
          asaasCustomerId: item.asaasCustomerId || '',
          asaasSubscriptionId: item.asaasSubscriptionId || null,
          billingType: item.billingType || 'PIX',
          monthlyValue: item.value,
          nextDueDate: item.dueDate,
          reason: `Assinatura reconstruída automaticamente pela fila de recuperação (${resolvedBy}).`,
        });
      } else {
        if (!subscription.asaasCustomerId && item.asaasCustomerId) {
          subscription.asaasCustomerId = item.asaasCustomerId;
        }
        if (!subscription.asaasSubscriptionId && item.asaasSubscriptionId) {
          subscription.asaasSubscriptionId = item.asaasSubscriptionId;
        }
        if (!subscription.userEmail && (normalizedEmail || item.buyerEmail)) {
          subscription.userEmail = normalizedEmail || item.buyerEmail || '';
        }
      }

      if (item.asaasCustomerId) {
        await this.store.mapCustomerToUid(item.asaasCustomerId, uid);
      }
      if (item.asaasSubscriptionId) {
        await this.store.mapSubscriptionToUid(item.asaasSubscriptionId, uid);
      }

      const existingPayment = paymentsMap.get(item.asaasPaymentId);
      const nowIso = new Date().toISOString();
      const paymentRecord: BillingPaymentRecord = {
        id: item.asaasPaymentId,
        userId: uid,
        asaasPaymentId: item.asaasPaymentId,
        asaasSubscriptionId: item.asaasSubscriptionId || subscription.asaasSubscriptionId || undefined,
        planId: subscription.planId,
        cycleNumber: existingPayment?.cycleNumber ?? paymentsMap.size + 1,
        value: item.value,
        originalValue: existingPayment?.originalValue ?? null,
        discountAmount: existingPayment?.discountAmount ?? null,
        couponCode: existingPayment?.couponCode ?? null,
        billingType: item.billingType || existingPayment?.billingType || subscription.billingType || 'PIX',
        status:
          existingPayment && isPaidPaymentStatus(existingPayment.status)
            ? existingPayment.status
            : item.paymentStatus,
        dueDate: item.dueDate || existingPayment?.dueDate || getTodayDateOnlySaoPaulo(),
        confirmedDate: item.confirmedDate || existingPayment?.confirmedDate || nowIso.slice(0, 10),
        invoiceUrl: sanitizeHttpsPaymentUrl(item.invoiceUrl) || existingPayment?.invoiceUrl || null,
        bankSlipUrl: sanitizeHttpsPaymentUrl(item.bankSlipUrl) || existingPayment?.bankSlipUrl || null,
        boletoIdentificationField: existingPayment?.boletoIdentificationField ?? null,
        boletoBarCode: existingPayment?.boletoBarCode ?? null,
        pixPayload: existingPayment?.pixPayload ?? null,
        pixEncodedImage: existingPayment?.pixEncodedImage ?? null,
        pixExpirationDate: existingPayment?.pixExpirationDate ?? null,
        createdAt: existingPayment?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      await this.store.upsertUserPayment(uid, paymentRecord);
      paymentsMap.set(paymentRecord.id, paymentRecord);

      await this.store.resolvePendingRecoveryPayment(item.id, uid, resolvedBy);
      recoveredCount += 1;

      await this.emitMonitoringAlert({
        type: 'recovery_succeeded',
        severity: 'info',
        uid,
        paymentId: item.asaasPaymentId,
        subscriptionId: item.asaasSubscriptionId,
        message: `Pagamento confirmado recuperado e vinculado automaticamente à conta (${resolvedBy}).`,
      });
    }

    if (recoveredCount > 0 && subscription) {
      const allPayments = Array.from(paymentsMap.values());
      let nextSub = this.recomputeSubscriptionFromPayments(subscription, allPayments);
      if (nextSub.status === 'active' && !nextSub.confirmedAt) {
        nextSub = { ...nextSub, confirmedAt: new Date().toISOString() };
      }
      nextSub = await this.syncCouponContractLifecycle(nextSub, allPayments);
      await this.store.saveUserSubscription(uid, nextSub);
      await this.syncCheckoutOrderState({
        uid,
        subscription: nextSub,
        payments: allPayments,
        eventLabel: 'AUTO_RECOVERY_LINKED',
      });
    }

    return { recoveredCount };
  }

  public async reprocessPendingRecoveryQueue(): Promise<{
    scanned: number;
    recovered: number;
    stillPending: number;
  }> {
    const pending = await this.store.listPendingRecoveryPayments({ status: 'pending' });
    let recovered = 0;

    for (const item of pending) {
      let targetUid = item.resolvedUid || null;
      if (!targetUid && item.asaasSubscriptionId) {
        targetUid = await this.store.resolveUidBySubscription(item.asaasSubscriptionId);
      }
      if (!targetUid && item.asaasCustomerId) {
        targetUid = await this.store.resolveUidByCustomer(item.asaasCustomerId);
      }
      if (!targetUid && item.buyerEmail) {
        targetUid = await this.store.resolveUidByEmail(item.buyerEmail);
      }
      if (targetUid) {
        const res = await this.recoverPendingPaymentsForUser(
          targetUid,
          item.buyerEmail,
          'batch_reprocess'
        );
        recovered += res.recoveredCount;
      }
    }

    const remaining = await this.store.listPendingRecoveryPayments({ status: 'pending' });
    return {
      scanned: pending.length,
      recovered,
      stillPending: remaining.length,
    };
  }

  public async getBillingSnapshot(
    uid: string,
    authEmail?: string | null,
    options?: {
      autoReconcileFromAsaas?: boolean;
      forceAutoReconcile?: boolean;
    }
  ): Promise<BillingSnapshot> {
    const config = resolveAsaasConfig(this.env);
    const normalizedEmail = normalizeBillingEmail(authEmail);

    // 1) Paraleliza mapeamento de e-mail e verificação da fila de recuperação de pagamentos
    await Promise.all([
      normalizedEmail
        ? this.store.mapEmailToUid(normalizedEmail, uid).catch(() => undefined)
        : Promise.resolve(),
      this.recoverPendingPaymentsForUser(uid, normalizedEmail, 'snapshot_auto_recovery').catch(
        () => undefined
      ),
    ]);

    let [subscription, payments, orders] = await Promise.all([
      this.store.getUserSubscription(uid),
      this.store.listUserPayments(uid),
      this.store.listUserCheckoutOrders(uid),
    ]);

    // 2) Auto-reconciliação transparente com o Asaas (ex: usuário pagou, fechou o navegador e voltou depois,
    // ou webhook atrasou/falhou/caiu em instância serverless sem estado em memória)
    const needsAsaasAutoDiscovery =
      Boolean(options?.autoReconcileFromAsaas) &&
      this.asaas.isConfigured() &&
      (!subscription ||
        subscription.status === 'pending_payment' ||
        subscription.status === 'past_due_grace');

    if (needsAsaasAutoDiscovery) {
      const nowMs = Date.now();
      const lastMs = this.autoReconcileLastAttemptMs.get(uid) || 0;
      const cooldownElapsed = Boolean(options?.forceAutoReconcile) || nowMs - lastMs >= 10_000;
      if (cooldownElapsed) {
        this.autoReconcileLastAttemptMs.set(uid, nowMs);
        try {
          await this.reconcileUserSubscriptionInternal(uid, normalizedEmail || subscription?.userEmail);
          [subscription, payments, orders] = await Promise.all([
            this.store.getUserSubscription(uid),
            this.store.listUserPayments(uid),
            this.store.listUserCheckoutOrders(uid),
          ]);
        } catch (err) {
          const safeMsg = err instanceof Error ? err.message.slice(0, 140) : 'erro desconhecido';
          console.warn(
            `[IPCA-Casa BillingMonitor] Auto-reconciliação com Asaas indisponível no momento (uid=${maskOpaqueId(uid)}): ${safeMsg}`
          );
        }
      }
    }

    if (subscription) {
      const evaluated = this.recomputeSubscriptionFromPayments(subscription, payments);
      if (
        evaluated.status !== subscription.status ||
        evaluated.paidCyclesCount !== subscription.paidCyclesCount ||
        evaluated.accessUntil !== subscription.accessUntil
      ) {
        await this.store.saveUserSubscription(uid, evaluated);
        subscription = evaluated;
      }
    }

    // Auditoria de consistência executa sem bloquear a resposta crítica de /api/billing/me
    void this.auditSubscriptionConsistency(uid, subscription, payments).catch(() => undefined);

    const activeOrder =
      orders.find(
        (o) =>
          o.status === 'pending_payment' ||
          o.status === 'awaiting_payment_method' ||
          o.status === 'confirmed'
      ) ||
      orders[0] ||
      null;

    const access = evaluatePremiumAccess(subscription, payments);
    return {
      subscription,
      payments,
      activeOrder,
      orders: orders.slice(0, 10),
      access,
      environment: config.environment,
      asaasConfigured: Boolean(config.apiKey),
    };
  }

  public async createOrResumeCheckoutOrder(
    uid: string,
    authEmail: string,
    authDisplayName: string,
    input: CreateCheckoutOrderInput
  ): Promise<{ order: CheckoutOrderRecord | null; snapshot: BillingSnapshot }> {
    if (!isValidBillingPlanId(input.planId)) {
      throw new BillingDomainError('INVALID_PLAN', 'Plano comercial selecionado inválido.', 400);
    }

    const normalizedEmail = authEmail.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      throw new BillingDomainError(
        'INVALID_ACCOUNT_EMAIL',
        'Conta sem endereço de e-mail autenticado válido.',
        400
      );
    }

    const [, existingSub] = await Promise.all([
      this.store.mapEmailToUid(normalizedEmail, uid).catch(() => undefined),
      this.store.getUserSubscription(uid),
    ]);
    if (
      existingSub &&
      (existingSub.status === 'active' || existingSub.status === 'past_due_grace')
    ) {
      const snapshot = await this.getBillingSnapshot(uid, normalizedEmail);
      return { order: snapshot.activeOrder ?? null, snapshot };
    }

    const plan = COMMERCIAL_PLANS[input.planId];
    const nowIso = new Date().toISOString();
    const [userOrders, payments] = await Promise.all([
      this.store.listUserCheckoutOrders(uid),
      this.store.listUserPayments(uid),
    ]);

    // 1) Se já existe cobrança pendente válida para o mesmo plano, retoma sem duplicar
    const openPending = userOrders.find(
      (o) =>
        o.status === 'pending_payment' &&
        o.planId === plan.id &&
        isPaymentPendingAndUnexpired(
          payments.find((p) => p.asaasPaymentId === o.asaasPaymentId)
        )
    );
    if (openPending) {
      const snapshot = await this.getBillingSnapshot(uid);
      return { order: openPending, snapshot };
    }

    // 2) Se já existe intenção em aberto aguardando escolha de pagamento, atualiza em vez de duplicar
    const existingDraft = userOrders.find((o) => o.status === 'awaiting_payment_method');
    if (existingDraft) {
      const updatedDraft: CheckoutOrderRecord = {
        ...existingDraft,
        userEmail: normalizedEmail,
        userName: authDisplayName.trim() || existingDraft.userName || normalizedEmail.split('@')[0],
        planId: plan.id,
        planName: plan.name,
        billingCycle: resolvePlanBillingCycle(plan.id),
        originalAmount: plan.monthlyPrice,
        discountAmount: 0,
        finalAmount: plan.monthlyPrice,
        updatedAt: nowIso,
        history:
          existingDraft.planId !== plan.id
            ? [
                {
                  id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  at: nowIso,
                  event: 'ORDER_PLAN_UPDATED',
                  statusBefore: existingDraft.status,
                  statusAfter: 'awaiting_payment_method' as const,
                  detail: `Plano selecionado atualizado para ${plan.name}.`,
                },
                ...(existingDraft.history || []),
              ].slice(0, 30)
            : existingDraft.history,
      };
      await this.store.saveCheckoutOrder(updatedDraft);
      const snapshot = await this.getBillingSnapshot(uid);
      return { order: updatedDraft, snapshot };
    }

    // 3) Cria novo pedido de contratação vinculado ao usuário autenticado (acesso Premium segue bloqueado)
    const orderId = `ord_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
    const newOrder: CheckoutOrderRecord = {
      id: orderId,
      userId: uid,
      userEmail: normalizedEmail,
      userName: authDisplayName.trim() || normalizedEmail.split('@')[0] || 'Cliente',
      planId: plan.id,
      planName: plan.name,
      billingCycle: resolvePlanBillingCycle(plan.id),
      billingType: null,
      originalAmount: plan.monthlyPrice,
      discountAmount: 0,
      finalAmount: plan.monthlyPrice,
      couponCode: null,
      status: 'awaiting_payment_method',
      asaasCustomerId: null,
      asaasSubscriptionId: null,
      asaasPaymentId: null,
      asaasPaymentStatus: null,
      dueDate: null,
      invoiceUrl: null,
      idempotencyKey: null,
      confirmedAt: null,
      expiredAt: null,
      canceledAt: null,
      history: [
        {
          id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          at: nowIso,
          event: 'ORDER_CREATED',
          statusAfter: 'awaiting_payment_method',
          detail: `Contratação iniciada para ${plan.name} vinculada à conta ${normalizedEmail}. Aguardando geração da cobrança no Asaas.`,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.store.saveCheckoutOrder(newOrder);
    const snapshot = await this.getBillingSnapshot(uid);
    return { order: newOrder, snapshot };
  }

  public async retryUserTransactionalEmails(uid: string): Promise<{
    attempted: number;
    sent: number;
    failed: number;
  }> {
    return this.emailService.retryFailedEmailsForUser(uid);
  }

  public async validateCouponForUser(
    uid: string,
    input: ValidateCouponInput
  ): Promise<CouponValidationResponse> {
    if (
      Array.isArray(input.code) ||
      (Array.isArray(input.couponCodes) && input.couponCodes.length > 1)
    ) {
      throw new BillingDomainError(
        'COUPON_SINGLE_ONLY',
        'Apenas um cupom de desconto pode ser aplicado por contratação.',
        400
      );
    }

    const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
    if (rawCode.includes(',') || rawCode.includes(';') || /\s+/.test(rawCode)) {
      throw new BillingDomainError(
        'COUPON_SINGLE_ONLY',
        'Informe apenas um código de cupom por contratação (não é permitido acumular cupons).',
        400
      );
    }

    if (!isValidBillingPlanId(input.planId)) {
      throw new BillingDomainError('INVALID_PLAN', 'Plano comercial selecionado inválido.', 400);
    }

    const rawCycle =
      typeof input.billingCycle === 'string' && input.billingCycle.trim()
        ? (input.billingCycle.trim().toUpperCase() as CouponBillingCycle)
        : null;
    if (rawCycle && rawCycle !== 'MONTHLY' && rawCycle !== 'ANNUAL') {
      throw new BillingDomainError(
        'INVALID_BILLING_CYCLE',
        'Ciclo de cobrança informado inválido.',
        400
      );
    }

    const existingSub = await this.store.getUserSubscription(uid);
    if (
      existingSub &&
      (existingSub.status === 'active' || existingSub.status === 'past_due_grace')
    ) {
      throw new BillingDomainError(
        'COUPON_RETROACTIVE_NOT_ALLOWED',
        'Cupons de desconto não podem ser aplicados retroativamente a uma assinatura já ativa.',
        409
      );
    }

    const normalizedCode = normalizeCouponCode(rawCode);
    const now = input.now ?? new Date();
    const [coupon, usageCounts, payments, userRedemptions] = await Promise.all([
      this.store.getCouponByCode(normalizedCode),
      this.store.getCouponUsageCounts(normalizedCode, uid, now),
      this.store.listUserPayments(uid),
      this.store.listUserCouponRedemptions(uid),
    ]);

    const hasReplaceableOwnReservation =
      Boolean(
        existingSub &&
          (existingSub.status === 'pending_payment' || existingSub.status === 'suspended') &&
          existingSub.couponContract?.redemptionStatus === 'reserved' &&
          existingSub.couponContract.code === normalizedCode
      );

    const adjustedTotalActiveReservations = Math.max(
      0,
      usageCounts.totalActiveReservations - (hasReplaceableOwnReservation ? 1 : 0)
    );
    const adjustedUserActiveReservations = Math.max(
      0,
      usageCounts.userActiveReservations - (hasReplaceableOwnReservation ? 1 : 0)
    );

    const existingCustomer = isExistingBillingCustomer(
      existingSub,
      payments,
      userRedemptions.length
    );

    const evaluation = evaluateCouponEligibility({
      coupon,
      normalizedCode,
      planId: input.planId,
      requestedBillingCycle: rawCycle,
      now,
      totalUsedOrReserved: usageCounts.totalConfirmed + adjustedTotalActiveReservations,
      userUsedOrReserved: usageCounts.userConfirmed + adjustedUserActiveReservations,
      isExistingCustomer: existingCustomer,
    });

    if (evaluation.ok === false) {
      throw new BillingDomainError(evaluation.code, evaluation.message, evaluation.statusCode);
    }

    return evaluation.response;
  }

  public async createSubscriptionCheckout(
    uid: string,
    authEmail: string,
    authDisplayName: string,
    input: SubscribeCheckoutInput,
    remoteIp: string
  ): Promise<BillingSnapshot> {
    if (!isValidBillingPlanId(input.planId)) {
      throw new BillingDomainError('INVALID_PLAN', 'Plano comercial selecionado inválido.', 400);
    }
    const plan = COMMERCIAL_PLANS[input.planId];
    const effectiveBillingType: BillingPaymentMethod = isPaymentMethodAllowedForPlan(
      plan.id,
      input.billingType
    )
      ? input.billingType
      : plan.allowedBillingTypes[0];

    if (input.acceptedContractTerms !== true) {
      throw new BillingDomainError(
        'TERMS_NOT_ACCEPTED',
        'É obrigatório aceitar as condições contratuais e de renovação antes de contratar.',
        400
      );
    }

    const customerName = (input.customer?.name || authDisplayName || '').trim();
    // E-mail oficial vem estritamente da conta autenticada no Firebase (impede divergência conta <-> Asaas)
    const customerEmail = authEmail.trim().toLowerCase();
    const cpfCnpj = (input.customer?.cpfCnpj || '').trim();
    const mobilePhone = (input.customer?.mobilePhone || '').trim();
    const postalCode = (input.customer?.postalCode || '').trim();
    const addressNumber = (input.customer?.addressNumber || '').trim();

    if (!customerEmail || !customerEmail.includes('@')) {
      throw new BillingDomainError(
        'INVALID_ACCOUNT_EMAIL',
        'Conta sem e-mail autenticado válido. Entre novamente antes de concluir a contratação.',
        400
      );
    }
    if (customerName.length < 2) {
      throw new BillingDomainError('INVALID_NAME', 'Informe o nome completo para faturamento.', 400);
    }

    await this.store.mapEmailToUid(customerEmail, uid).catch(() => undefined);

    // Bloqueia tentativa de acumular múltiplos cupons no payload
    const rawExtraCoupons = (input as unknown as { couponCodes?: unknown }).couponCodes;
    if (Array.isArray(rawExtraCoupons) && rawExtraCoupons.length > 1) {
      throw new BillingDomainError(
        'COUPON_SINGLE_ONLY',
        'Apenas um cupom de desconto pode ser aplicado por contratação.',
        400
      );
    }

    const rawCouponCode = typeof input.couponCode === 'string' ? input.couponCode.trim() : '';
    if (rawCouponCode && (rawCouponCode.includes(',') || rawCouponCode.includes(';') || /\s+/.test(rawCouponCode))) {
      throw new BillingDomainError(
        'COUPON_SINGLE_ONLY',
        'Informe apenas um código de cupom por contratação (não é permitido acumular cupons).',
        400
      );
    }

    const normalizedCouponCodeInput = rawCouponCode ? normalizeCouponCode(rawCouponCode) : '';
    const sanitizedIdempotencyKey =
      typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
        ? input.idempotencyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
        : null;

    // Impede duplicação de assinatura já ativa ou em cobrança em andamento
    const existingSub = await this.store.getUserSubscription(uid);
    if (
      existingSub &&
      (existingSub.status === 'active' || existingSub.status === 'past_due_grace')
    ) {
      throw new BillingDomainError(
        'ALREADY_SUBSCRIBED',
        'Sua conta já possui uma assinatura ativa ou em regularização. Gerencie-a na Área do Assinante.',
        409
      );
    }

    // 1) Proteção de idempotência explícita por chave (duplo clique, reload ou retry de rede)
    if (sanitizedIdempotencyKey) {
      const existingByKey = await this.store.findCheckoutOrderByIdempotencyKey(
        uid,
        sanitizedIdempotencyKey
      );
      if (
        existingByKey &&
        (existingByKey.status === 'pending_payment' || existingByKey.status === 'confirmed')
      ) {
        const currentPayments = await this.store.listUserPayments(uid);
        const linkedPayment = currentPayments.find(
          (p) => p.asaasPaymentId === existingByKey.asaasPaymentId
        );
        if (
          existingByKey.status === 'confirmed' ||
          isPaymentPendingAndUnexpired(linkedPayment)
        ) {
          return this.getBillingSnapshot(uid);
        }
      }
    }

    // 2) Reutilização segura de cobrança pendente válida com os mesmos parâmetros (evita cobrança duplicada no Asaas)
    if (existingSub?.status === 'pending_payment' && input.replacePending !== true) {
      const currentPayments = await this.store.listUserPayments(uid);
      const validPendingPayment = currentPayments.find(
        (p) =>
          (!existingSub.asaasSubscriptionId ||
            p.asaasSubscriptionId === existingSub.asaasSubscriptionId) &&
          isPaymentPendingAndUnexpired(p)
      );
      const existingCouponCode = existingSub.couponContract?.code || '';
      if (
        validPendingPayment &&
        existingSub.planId === plan.id &&
        existingSub.billingType === input.billingType &&
        existingCouponCode === normalizedCouponCodeInput
      ) {
        return this.getBillingSnapshot(uid);
      }
    }

    // Validação prévia do cupom para identificar se trata-se de cortesia 100% integral (FOREVER)
    let evaluatedCoupon: Extract<ReturnType<typeof evaluateCouponEligibility>, { ok: true }> | null =
      null;
    const evaluationNow = new Date();

    if (rawCouponCode) {
      // Libera reserva pendente anterior antes de reavaliar cota
      if (
        (existingSub?.status === 'pending_payment' || existingSub?.status === 'suspended') &&
        existingSub.couponContract?.redemptionStatus === 'reserved'
      ) {
        await this.store
          .releaseCouponReservationAtomically(
            existingSub.couponContract.reservationId,
            'superseded_by_new_attempt'
          )
          .catch(() => undefined);
      }

      const normalizedCode = normalizeCouponCode(rawCouponCode);
      const [coupon, usageCounts, existingPaymentsList, userRedemptions] = await Promise.all([
        this.store.getCouponByCode(normalizedCode),
        this.store.getCouponUsageCounts(normalizedCode, uid, evaluationNow),
        this.store.listUserPayments(uid),
        this.store.listUserCouponRedemptions(uid),
      ]);

      const existingCustomer = isExistingBillingCustomer(
        existingSub,
        existingPaymentsList,
        userRedemptions.length
      );

      const evaluation = evaluateCouponEligibility({
        coupon,
        normalizedCode,
        planId: plan.id,
        now: evaluationNow,
        totalUsedOrReserved: usageCounts.totalConfirmed + usageCounts.totalActiveReservations,
        userUsedOrReserved: usageCounts.userConfirmed + usageCounts.userActiveReservations,
        isExistingCustomer: existingCustomer,
      });

      if (evaluation.ok === false) {
        throw new BillingDomainError(evaluation.code, evaluation.message, evaluation.statusCode);
      }

      evaluatedCoupon = evaluation;

      // Fluxo oficial de cupom 100% (valor final R$ 0,00): ativa assinatura gratuitamente no servidor SEM criar nenhuma cobrança no Asaas
      if (isFullCourtesyCouponPricing(evaluation.coupon, evaluation.pricing)) {
        const reserveOutcome = await this.store.reserveCouponAtomically({
          couponCode: evaluation.coupon.code,
          userId: uid,
          planId: plan.id,
          billingCycle: resolvePlanBillingCycle(plan.id),
          originalAmount: evaluation.pricing.originalAmount,
          discountAmount: evaluation.pricing.discountAmount,
          finalAmount: 0,
          durationType: evaluation.coupon.durationType,
          durationCycles: evaluation.pricing.effectiveDurationCycles,
          ttlMs: DEFAULT_CHECKOUT_RESERVATION_TTL_MS,
          now: evaluationNow,
        });

        if (reserveOutcome.ok === false) {
          throw new BillingDomainError(reserveOutcome.code, reserveOutcome.message, 409);
        }

        // Encerra eventual assinatura pendente antiga no Asaas
        if (
          (existingSub?.status === 'pending_payment' || existingSub?.status === 'suspended') &&
          existingSub.asaasSubscriptionId &&
          this.asaas.isConfigured()
        ) {
          await this.asaas.cancelSubscription(existingSub.asaasSubscriptionId).catch(() => undefined);
        }

        const nowIso = evaluationNow.toISOString();
        const todayDateOnly = getTodayDateOnlySaoPaulo(evaluationNow);
        const freeCyclesCount =
          evaluation.coupon.durationType === 'FOREVER'
            ? null
            : Math.max(1, evaluation.pricing.effectiveDurationCycles ?? 1);
        const courtesyAccessUntil =
          freeCyclesCount !== null ? addMonthsIso(todayDateOnly, freeCyclesCount) : null;
        const courtesyNextDueDate = courtesyAccessUntil ? courtesyAccessUntil.slice(0, 10) : null;

        const courtesyRedemptionSubRef = `courtesy_sub_${evaluation.coupon.code.toLowerCase()}_${Date.now()}`;
        const courtesyRedemptionPayRef = `courtesy_pay_${evaluation.coupon.code.toLowerCase()}_${Date.now()}`;

        const confirmOutcome = await this.store.confirmCouponReservationAtomically({
          reservationId: reserveOutcome.reservation.id,
          asaasSubscriptionId: courtesyRedemptionSubRef,
          asaasPaymentId: courtesyRedemptionPayRef,
          now: evaluationNow,
        });

        // Resolve ou cria CheckoutOrderRecord confirmado (sem gerar cobrança no Asaas)
        let courtesyOrder: CheckoutOrderRecord | null = null;
        if (typeof input.orderId === 'string' && input.orderId.trim()) {
          const candidate = await this.store.getCheckoutOrder(input.orderId.trim());
          if (candidate && candidate.userId === uid && candidate.status !== 'confirmed') {
            courtesyOrder = candidate;
          }
        }
        if (!courtesyOrder) {
          const userOrders = await this.store.listUserCheckoutOrders(uid);
          courtesyOrder =
            userOrders.find(
              (o) =>
                o.status === 'awaiting_payment_method' ||
                o.status === 'pending_payment' ||
                o.status === 'expired' ||
                o.status === 'refused'
            ) || null;
        }

        const confirmedOrder: CheckoutOrderRecord = courtesyOrder
          ? {
              ...courtesyOrder,
              userEmail: customerEmail,
              userName: customerName,
              planId: plan.id,
              planName: plan.name,
              billingCycle: resolvePlanBillingCycle(plan.id),
              billingType: null,
              originalAmount: evaluation.pricing.originalAmount,
              discountAmount: evaluation.pricing.discountAmount,
              finalAmount: 0,
              couponCode: evaluation.coupon.code,
              status: 'confirmed',
              asaasCustomerId: null,
              asaasSubscriptionId: null,
              asaasPaymentId: null,
              asaasPaymentStatus: null,
              dueDate: null,
              invoiceUrl: null,
              confirmedAt: nowIso,
              idempotencyKey: sanitizedIdempotencyKey || courtesyOrder.idempotencyKey || null,
              history: [
                {
                  id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  at: nowIso,
                  event: 'COURTESY_COUPON_ACTIVATED',
                  statusBefore: courtesyOrder.status,
                  statusAfter: 'confirmed' as const,
                  detail: `Assinatura ativada sem cobrança (R$ 0,00) via cupom 100% ${evaluation.coupon.code}.`,
                },
                ...(courtesyOrder.history || []),
              ].slice(0, 30),
              updatedAt: nowIso,
            }
          : {
              id: `ord_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
              userId: uid,
              userEmail: customerEmail,
              userName: customerName,
              planId: plan.id,
              planName: plan.name,
              billingCycle: resolvePlanBillingCycle(plan.id),
              billingType: null,
              originalAmount: evaluation.pricing.originalAmount,
              discountAmount: evaluation.pricing.discountAmount,
              finalAmount: 0,
              couponCode: evaluation.coupon.code,
              status: 'confirmed',
              asaasCustomerId: null,
              asaasSubscriptionId: null,
              asaasPaymentId: null,
              asaasPaymentStatus: null,
              dueDate: null,
              invoiceUrl: null,
              idempotencyKey: sanitizedIdempotencyKey,
              confirmedAt: nowIso,
              expiredAt: null,
              canceledAt: null,
              history: [
                {
                  id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  at: nowIso,
                  event: 'COURTESY_COUPON_ACTIVATED',
                  statusAfter: 'confirmed',
                  detail: `Assinatura ativada sem cobrança (R$ 0,00) via cupom 100% ${evaluation.coupon.code}.`,
                },
              ],
              createdAt: nowIso,
              updatedAt: nowIso,
            };

        await this.store.saveCheckoutOrder(confirmedOrder);

        const courtesyCouponContract: AppliedCouponContract = {
          couponId: evaluation.coupon.id,
          code: evaluation.coupon.code,
          discountType: evaluation.coupon.discountType,
          discountValue: evaluation.coupon.discountValue,
          durationType: evaluation.coupon.durationType,
          durationCycles: freeCyclesCount,
          durationLabel: evaluation.pricing.durationLabel,
          originalMonthlyValue: evaluation.pricing.originalAmount,
          discountedMonthlyValue: 0,
          discountAmountPerCycle: evaluation.pricing.discountAmount,
          appliedCyclesCount: freeCyclesCount ?? 1,
          regularPriceRestoredInAsaas: false,
          regularPriceRestoredAt: null,
          reservationId: reserveOutcome.reservation.id,
          redemptionId: confirmOutcome.redemption?.id ?? `red_${reserveOutcome.reservation.id}`,
          redemptionStatus: 'confirmed',
          contractedAt: nowIso,
        };

        const courtesySubscription: SubscriptionRecord = {
          id: 'subscription',
          userId: uid,
          userEmail: customerEmail,
          activeOrderId: confirmedOrder.id,
          asaasCustomerId: '',
          asaasSubscriptionId: null,
          planId: plan.id,
          planName: plan.name,
          monthlyValue: 0,
          originalMonthlyValue: plan.monthlyPrice,
          totalCommitment: 0,
          billingType: effectiveBillingType,
          cycle: 'MONTHLY',
          maxPayments: plan.maxPayments,
          paidCyclesCount: freeCyclesCount ?? 1,
          status: 'active',
          contractedAt: nowIso,
          confirmedAt: nowIso,
          nextDueDate: courtesyNextDueDate,
          accessUntil: courtesyAccessUntil,
          graceUntil: null,
          endDate: courtesyAccessUntil,
          canceledAt: null,
          cancelAtPeriodEnd: false,
          earlyCancellationRequestedAt: null,
          earlyCancellationFeePercentConfigured: resolveAnnualEarlyCancellationFeePercent(this.env),
          termsAcceptedAt: nowIso,
          cardBrand: null,
          cardLast4: null,
          couponContract: courtesyCouponContract,
          history: [
            {
              id: `hist_${Date.now()}`,
              at: nowIso,
              event: 'COURTESY_COUPON_ACTIVATED',
              statusAfter: 'active',
              detail: `${plan.name} ativado sem cobrança com cupom ${evaluation.coupon.code} (100% de desconto • R$ 0,00). Pedido ${confirmedOrder.id}.`,
            },
          ],
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        await this.store.saveUserSubscription(uid, courtesySubscription);

        // E-mail transacional de confirmação de acesso (não bloqueante e idempotente)
        if (this.emailService) {
          await this.emailService
            .sendPaymentConfirmedEmail({
              userId: uid,
              toEmail: customerEmail,
              toName: customerName,
              orderId: confirmedOrder.id,
              asaasSubscriptionId: null,
              asaasPaymentId: courtesyRedemptionPayRef,
              planName: plan.name,
              amount: 0,
            })
            .catch(() => undefined);
        }

        return this.getBillingSnapshot(uid);
      }
    }

    // Fluxo pago via gateway Asaas (exige método válido, Asaas configurado e dados cadastrais completos)
    if (!isPaymentMethodAllowedForPlan(plan.id, input.billingType)) {
      throw new BillingDomainError(
        'PAYMENT_METHOD_NOT_ALLOWED',
        `O método ${input.billingType} não é compatível com o ${plan.name}.`,
        400
      );
    }

    if (!this.asaas.isConfigured()) {
      throw new BillingDomainError(
        'ASAAS_NOT_CONFIGURED',
        this.asaas.getConfigurationError() ||
          'Gateway Asaas não configurado neste servidor (ASAAS_API_KEY ausente). Nenhuma cobrança ou liberação foi realizada.',
        503
      );
    }

    if (!isValidCpfCnpj(cpfCnpj)) {
      throw new BillingDomainError('INVALID_CPF_CNPJ', 'CPF ou CNPJ inválido para emissão da cobrança.', 400);
    }
    if (!isValidPhone(mobilePhone)) {
      throw new BillingDomainError('INVALID_PHONE', 'Informe um celular válido com DDD.', 400);
    }

    if (input.billingType === 'CREDIT_CARD' || input.billingType === 'BOLETO') {
      if (!isValidCep(postalCode) || !addressNumber) {
        throw new BillingDomainError(
          'INVALID_ADDRESS',
          'Informe CEP válido e número do endereço para cobrança via cartão ou boleto.',
          400
        );
      }
    }

    let parsedCard:
      | {
          holderName: string;
          number: string;
          expiryMonth: string;
          expiryYear: string;
          ccv: string;
        }
      | undefined;

    if (input.billingType === 'CREDIT_CARD') {
      const card = input.card;
      if (!card || card.holderName.trim().length < 2) {
        throw new BillingDomainError('INVALID_CARD_HOLDER', 'Informe o nome impresso no cartão.', 400);
      }
      if (!isValidLuhnCardNumber(card.number)) {
        throw new BillingDomainError('INVALID_CARD_NUMBER', 'Número do cartão inválido.', 400);
      }
      if (!isCardExpiryValid(card.expiry)) {
        throw new BillingDomainError('INVALID_CARD_EXPIRY', 'Validade do cartão expirada ou inválida.', 400);
      }
      if (!isValidCvv(card.ccv)) {
        throw new BillingDomainError('INVALID_CARD_CVV', 'Código de segurança (CVV) inválido.', 400);
      }
      const exp = parseCardExpiry(card.expiry)!;
      parsedCard = {
        holderName: card.holderName.trim(),
        number: card.number.replace(/\D/g, ''),
        expiryMonth: exp.month,
        expiryYear: exp.year,
        ccv: card.ccv.replace(/\D/g, ''),
      };
    }

    // Se havia tentativa pendente ou suspensa anterior com reserva temporária de cupom e nenhum cupom novo foi enviado, libera a reserva antiga
    if (
      !rawCouponCode &&
      (existingSub?.status === 'pending_payment' || existingSub?.status === 'suspended') &&
      existingSub.couponContract?.redemptionStatus === 'reserved'
    ) {
      await this.store
        .releaseCouponReservationAtomically(
          existingSub.couponContract.reservationId,
          'superseded_by_new_attempt'
        )
        .catch(() => undefined);
    }

    // Reserva atômica do cupom pago exclusivamente no backend (ignora qualquer valor/desconto enviado pelo frontend)
    let reservedCouponContract: AppliedCouponContract | null = null;
    let initialChargeValue = plan.monthlyPrice;
    let effectiveTotalCommitment = plan.totalCommitment;

    if (evaluatedCoupon) {
      if (evaluatedCoupon.pricing.finalAmount <= 0) {
        throw new BillingDomainError(
          'COUPON_ZERO_FINAL_AMOUNT_UNSUPPORTED',
          'O desconto não pode resultar em cobrança zerada no gateway Asaas, pois a liberação do acesso exige confirmação de pagamento.',
          400
        );
      }

      const reserveOutcome = await this.store.reserveCouponAtomically({
        couponCode: evaluatedCoupon.coupon.code,
        userId: uid,
        planId: plan.id,
        billingCycle: resolvePlanBillingCycle(plan.id),
        originalAmount: evaluatedCoupon.pricing.originalAmount,
        discountAmount: evaluatedCoupon.pricing.discountAmount,
        finalAmount: evaluatedCoupon.pricing.finalAmount,
        durationType: evaluatedCoupon.coupon.durationType,
        durationCycles: evaluatedCoupon.pricing.effectiveDurationCycles,
        ttlMs: DEFAULT_CHECKOUT_RESERVATION_TTL_MS,
        now: evaluationNow,
      });

      if (reserveOutcome.ok === false) {
        throw new BillingDomainError(reserveOutcome.code, reserveOutcome.message, 409);
      }

      initialChargeValue = evaluatedCoupon.pricing.finalAmount;
      effectiveTotalCommitment =
        evaluatedCoupon.pricing.totalCommitmentWithCoupon ?? plan.totalCommitment;

      reservedCouponContract = {
        couponId: evaluatedCoupon.coupon.id,
        code: evaluatedCoupon.coupon.code,
        discountType: evaluatedCoupon.coupon.discountType,
        discountValue: evaluatedCoupon.coupon.discountValue,
        durationType: evaluatedCoupon.coupon.durationType,
        durationCycles: evaluatedCoupon.pricing.effectiveDurationCycles,
        durationLabel: evaluatedCoupon.pricing.durationLabel,
        originalMonthlyValue: evaluatedCoupon.pricing.originalAmount,
        discountedMonthlyValue: evaluatedCoupon.pricing.finalAmount,
        discountAmountPerCycle: evaluatedCoupon.pricing.discountAmount,
        appliedCyclesCount: 0,
        regularPriceRestoredInAsaas: false,
        regularPriceRestoredAt: null,
        reservationId: reserveOutcome.reservation.id,
        redemptionId: null,
        redemptionStatus: 'reserved',
        contractedAt: evaluationNow.toISOString(),
      };
    }

    // Se havia tentativa pendente ou suspensa anterior no Asaas, encerra a antiga antes de criar nova assinatura
    if (
      (existingSub?.status === 'pending_payment' || existingSub?.status === 'suspended') &&
      existingSub.asaasSubscriptionId &&
      this.asaas.isConfigured()
    ) {
      await this.asaas.cancelSubscription(existingSub.asaasSubscriptionId).catch(() => undefined);
    }

    // Resolve ou cria pedido permanente de contratação vinculado ao usuário autenticado ANTES de chamar o Asaas
    const orderCreatedNowIso = new Date().toISOString();
    let activeOrder: CheckoutOrderRecord | null = null;
    if (typeof input.orderId === 'string' && input.orderId.trim()) {
      const candidate = await this.store.getCheckoutOrder(input.orderId.trim());
      if (candidate && candidate.userId === uid && candidate.status !== 'confirmed') {
        activeOrder = candidate;
      }
    }
    if (!activeOrder) {
      const userOrders = await this.store.listUserCheckoutOrders(uid);
      activeOrder =
        userOrders.find(
          (o) =>
            o.status === 'awaiting_payment_method' ||
            o.status === 'expired' ||
            o.status === 'refused'
        ) || null;
    }

    const discountAmountApplied = reservedCouponContract
      ? reservedCouponContract.discountAmountPerCycle
      : 0;

    if (!activeOrder) {
      activeOrder = {
        id: `ord_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
        userId: uid,
        userEmail: customerEmail,
        userName: customerName,
        planId: plan.id,
        planName: plan.name,
        billingCycle: resolvePlanBillingCycle(plan.id),
        billingType: input.billingType,
        originalAmount: plan.monthlyPrice,
        discountAmount: discountAmountApplied,
        finalAmount: initialChargeValue,
        couponCode: reservedCouponContract?.code ?? null,
        status: 'awaiting_payment_method',
        asaasCustomerId: null,
        asaasSubscriptionId: null,
        asaasPaymentId: null,
        asaasPaymentStatus: null,
        dueDate: null,
        invoiceUrl: null,
        idempotencyKey: sanitizedIdempotencyKey,
        confirmedAt: null,
        expiredAt: null,
        canceledAt: null,
        history: [
          {
            id: `oh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            at: orderCreatedNowIso,
            event: 'ORDER_CREATED',
            statusAfter: 'awaiting_payment_method',
            detail: `Pedido registrado para ${plan.name} via ${input.billingType} vinculado a ${customerEmail}.`,
          },
        ],
        createdAt: orderCreatedNowIso,
        updatedAt: orderCreatedNowIso,
      };
    } else {
      activeOrder = {
        ...activeOrder,
        userEmail: customerEmail,
        userName: customerName,
        planId: plan.id,
        planName: plan.name,
        billingCycle: resolvePlanBillingCycle(plan.id),
        billingType: input.billingType,
        originalAmount: plan.monthlyPrice,
        discountAmount: discountAmountApplied,
        finalAmount: initialChargeValue,
        couponCode: reservedCouponContract?.code ?? null,
        idempotencyKey: sanitizedIdempotencyKey || activeOrder.idempotencyKey || null,
        updatedAt: orderCreatedNowIso,
      };
    }
    await this.store.saveCheckoutOrder(activeOrder);

    try {
      const customerExternalRef = `ipcacasa_uid_${uid}`;
      const subscriptionExternalRef = buildAsaasSubscriptionExternalRef(uid, activeOrder.id, plan.id);
      const asaasCustomer = await this.asaas.findOrCreateCustomer({
        name: customerName,
        email: customerEmail,
        cpfCnpj,
        mobilePhone,
        phone: mobilePhone,
        postalCode: postalCode || undefined,
        addressNumber: addressNumber || undefined,
        externalReference: customerExternalRef,
      });
      await this.store.mapCustomerToUid(asaasCustomer.id, uid);

      let creditCardToken: string | undefined;
      let cardBrand: string | null = null;
      let cardLast4: string | null = null;

      if (input.billingType === 'CREDIT_CARD' && parsedCard) {
        const tokenized = await this.asaas.tokenizeCreditCard({
          customer: asaasCustomer.id,
          creditCard: parsedCard,
          creditCardHolderInfo: {
            name: parsedCard.holderName,
            email: customerEmail,
            cpfCnpj,
            postalCode,
            addressNumber,
            phone: mobilePhone,
            mobilePhone,
          },
          remoteIp,
        });
        creditCardToken = tokenized.creditCardToken;
        cardBrand = tokenized.creditCardBrand || null;
        cardLast4 = tokenized.creditCardNumber?.slice(-4) || null;
        // Limpa dados sensíveis da referência em memória imediatamente após tokenização
        parsedCard.number = '';
        parsedCard.ccv = '';
      }

      const nextDueDate = getTodayDateOnlySaoPaulo();
      const couponSuffix = reservedCouponContract ? ` • Cupom ${reservedCouponContract.code}` : '';
      const subDescription =
        plan.id === 'annual'
          ? `IPCA-Casa — Plano Anual (12 mensalidades recorrentes de R$ ${initialChargeValue.toFixed(2).replace('.', ',')})${couponSuffix}`
          : `IPCA-Casa — Plano Mensal (R$ ${initialChargeValue.toFixed(2).replace('.', ',')}/mês)${couponSuffix}`;

      const asaasSub = await this.asaas.createSubscription({
        customer: asaasCustomer.id,
        billingType: input.billingType,
        value: initialChargeValue, // Valor imutável calculado exclusivamente no servidor
        nextDueDate,
        cycle: 'MONTHLY',
        maxPayments: plan.maxPayments, // null no mensal; 12 no anual
        description: subDescription,
        externalReference: subscriptionExternalRef,
        creditCardToken,
        creditCardHolderInfo:
          input.billingType === 'CREDIT_CARD'
            ? {
                name: input.card!.holderName.trim(),
                email: customerEmail,
                cpfCnpj,
                postalCode,
                addressNumber,
                phone: mobilePhone,
                mobilePhone,
              }
            : undefined,
        remoteIp,
      });
      await this.store.mapSubscriptionToUid(asaasSub.id, uid);

      const nowIso = new Date().toISOString();
      const existingPayments = await this.store.listUserPayments(uid);
      const existingById = new Map(existingPayments.map((p) => [p.id, p]));

      const subPaymentsResp = await this.asaas.listSubscriptionPayments(asaasSub.id);
      const syncedPayments: BillingPaymentRecord[] = [...existingPayments];
      let firstCreatedPayment: BillingPaymentRecord | null = null;

      for (let idx = 0; idx < (subPaymentsResp.data || []).length; idx++) {
        const p = subPaymentsResp.data[idx];
        const enriched = await this.enrichPaymentInstructions(
          p,
          existingById.get(p.id),
          plan.id,
          uid,
          idx + 1
        );
        if (reservedCouponContract && idx === 0) {
          enriched.originalValue = reservedCouponContract.originalMonthlyValue;
          enriched.discountAmount = reservedCouponContract.discountAmountPerCycle;
          enriched.couponCode = reservedCouponContract.code;
        }
        if (idx === 0) {
          firstCreatedPayment = enriched;
        }
        await this.store.upsertUserPayment(uid, enriched);
        const replaceIdx = syncedPayments.findIndex((item) => item.id === enriched.id);
        if (replaceIdx >= 0) {
          syncedPayments[replaceIdx] = enriched;
        } else {
          syncedPayments.unshift(enriched);
        }
      }

      // Vincula assinatura/cobrança do Asaas à reserva temporária e estende janela de compensação
      if (reservedCouponContract) {
        const firstPaymentId = subPaymentsResp.data?.[0]?.id ?? null;
        await this.store.attachAsaasToCouponReservation(reservedCouponContract.reservationId, {
          asaasSubscriptionId: asaasSub.id,
          asaasPaymentId: firstPaymentId,
          expiresAt: new Date(Date.now() + PENDING_PAYMENT_RESERVATION_TTL_MS).toISOString(),
        });

        // Se o desconto vale somente para a 1ª cobrança, agenda imediatamente o preço regular para os próximos ciclos
        const effectiveDurationCycles = resolveEffectiveDurationCycles(
          reservedCouponContract.durationType,
          reservedCouponContract.durationCycles
        );
        const hasSubsequentRegularCycles =
          effectiveDurationCycles === 1 && (!plan.maxPayments || plan.maxPayments > 1);
        if (hasSubsequentRegularCycles) {
          try {
            await this.asaas.updateSubscription(asaasSub.id, {
              value: plan.monthlyPrice,
              updatePendingPayments: false,
            });
            reservedCouponContract = {
              ...reservedCouponContract,
              regularPriceRestoredInAsaas: true,
              regularPriceRestoredAt: new Date().toISOString(),
            };
          } catch {
            // Reconciliação/webhook concluirá a restauração antes do 2º ciclo se necessário
          }
        }
      }

      let subscriptionRecord: SubscriptionRecord = {
        id: 'subscription',
        userId: uid,
        userEmail: customerEmail,
        activeOrderId: activeOrder.id,
        asaasCustomerId: asaasCustomer.id,
        asaasSubscriptionId: asaasSub.id,
        planId: plan.id,
        planName: plan.name,
        monthlyValue: initialChargeValue,
        originalMonthlyValue: plan.monthlyPrice,
        totalCommitment: effectiveTotalCommitment,
        billingType: input.billingType,
        cycle: 'MONTHLY',
        maxPayments: plan.maxPayments,
        paidCyclesCount: 0,
        status: 'pending_payment',
        contractedAt: nowIso,
        confirmedAt: null,
        nextDueDate: asaasSub.nextDueDate || nextDueDate,
        accessUntil: null,
        graceUntil: null,
        endDate: asaasSub.endDate || null,
        canceledAt: null,
        cancelAtPeriodEnd: false,
        earlyCancellationRequestedAt: null,
        earlyCancellationFeePercentConfigured: resolveAnnualEarlyCancellationFeePercent(this.env),
        termsAcceptedAt: nowIso,
        cardBrand,
        cardLast4,
        couponContract: reservedCouponContract,
        history: [
          {
            id: `hist_${Date.now()}`,
            at: nowIso,
            event: 'SUBSCRIPTION_CREATED',
            statusAfter: 'pending_payment',
            detail: reservedCouponContract
              ? `${plan.name} contratado via ${input.billingType} com cupom ${reservedCouponContract.code} (desconto de R$ ${reservedCouponContract.discountAmountPerCycle.toFixed(2).replace('.', ',')}). Pedido ${activeOrder.id}. Aguardando confirmação do Asaas.`
              : `${plan.name} contratado via ${input.billingType}. Pedido ${activeOrder.id}. Aguardando confirmação do Asaas.`,
          },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      subscriptionRecord = this.recomputeSubscriptionFromPayments(subscriptionRecord, syncedPayments);
      if (subscriptionRecord.status === 'active' && !subscriptionRecord.confirmedAt) {
        subscriptionRecord = { ...subscriptionRecord, confirmedAt: nowIso };
      }
      subscriptionRecord = await this.syncCouponContractLifecycle(subscriptionRecord, syncedPayments);
      await this.store.saveUserSubscription(uid, subscriptionRecord);

      // Atualiza o pedido de contratação com todos os identificadores do Asaas
      const syncedOrder =
        (await this.syncCheckoutOrderState({
          uid,
          subscription: subscriptionRecord,
          payments: syncedPayments,
          explicitOrderId: activeOrder.id,
          triggerPaymentId: firstCreatedPayment?.asaasPaymentId ?? null,
          eventLabel: 'CHARGE_GENERATED',
        })) || activeOrder;

      // E-mail transacional 1 (Cobrança Gerada) — não bloqueante e idempotente
      if (firstCreatedPayment) {
        await this.dispatchChargeGeneratedEmailSafe({
          uid,
          toEmail: customerEmail,
          toName: customerName,
          order: syncedOrder,
          subscription: subscriptionRecord,
          payment: firstCreatedPayment,
        });

        // Se o pagamento (ex.: cartão de crédito) já veio confirmado no próprio retorno oficial do Asaas,
        // dispara também o E-mail transacional 2 (Pagamento Confirmado) de forma idempotente e não bloqueante
        if (
          isPaidPaymentStatus(firstCreatedPayment.status) &&
          evaluatePremiumAccess(subscriptionRecord, syncedPayments).hasPremiumAccess
        ) {
          await this.dispatchPaymentConfirmedEmailSafe({
            uid,
            subscription: subscriptionRecord,
            order: syncedOrder,
            paidPayment: firstCreatedPayment,
          });
        }
      }

      return this.getBillingSnapshot(uid);
    } catch (err) {
      if (reservedCouponContract) {
        await this.store
          .releaseCouponReservationAtomically(
            reservedCouponContract.reservationId,
            'checkout_creation_failed'
          )
          .catch(() => undefined);
      }
      throw err;
    }
  }

  private async discoverAndReconstructFromAsaas(
    uid: string,
    authEmail?: string | null
  ): Promise<boolean> {
    if (!this.asaas.isConfigured()) {
      return false;
    }

    const normalizedEmail = normalizeBillingEmail(authEmail);
    const candidateCustomers = new Map<string, AsaasCustomerResponse>();

    // 1) Busca autoritativa pelo externalReference do UID
    try {
      const byRef = await this.asaas.findCustomersByExternalReference(`ipcacasa_uid_${uid}`);
      for (const c of byRef) {
        if (c?.id) candidateCustomers.set(c.id, c);
      }
    } catch {
      // Continua para tentativa por e-mail verificado
    }

    // 2) Busca pelo e-mail verificado do Firebase Auth (com guarda anti cross-account)
    if (normalizedEmail) {
      try {
        const byEmail = await this.asaas.findCustomersByEmail(normalizedEmail);
        for (const c of byEmail) {
          if (!c?.id) continue;
          const customerEmail = normalizeBillingEmail(c.email);
          if (customerEmail !== normalizedEmail) continue;
          const parsedCustRef = parseAsaasExternalReference(c.externalReference);
          if (parsedCustRef.uid && parsedCustRef.uid !== uid) continue;
          const existingOwner = await this.store.resolveUidByCustomer(c.id);
          if (existingOwner && existingOwner !== uid) continue;
          candidateCustomers.set(c.id, c);
        }
      } catch {
        // Segue com candidatos já descobertos
      }
    }

    if (candidateCustomers.size === 0) {
      return false;
    }

    type DiscoveredCandidate = {
      customer: AsaasCustomerResponse;
      asaasSub: AsaasSubscriptionResponse;
      payments: AsaasPaymentResponse[];
      paidCount: number;
      score: number;
    };

    const candidates: DiscoveredCandidate[] = [];

    for (const customer of candidateCustomers.values()) {
      let subs: AsaasSubscriptionResponse[] = [];
      try {
        const subResp = await this.asaas.listSubscriptionsByCustomer(customer.id);
        subs = subResp.data || [];
      } catch {
        subs = [];
      }

      for (const asaasSub of subs) {
        if (!asaasSub?.id) continue;
        const parsedSubRef = parseAsaasExternalReference(asaasSub.externalReference);
        if (parsedSubRef.uid && parsedSubRef.uid !== uid) continue;
        const existingSubOwner = await this.store.resolveUidBySubscription(asaasSub.id);
        if (existingSubOwner && existingSubOwner !== uid) continue;

        let subPayments: AsaasPaymentResponse[] = [];
        try {
          const payResp = await this.asaas.listSubscriptionPayments(asaasSub.id);
          subPayments = payResp.data || [];
        } catch {
          subPayments = [];
        }

        const paidCount = subPayments.filter((p) =>
          isPaidPaymentStatus(normalizeAsaasPaymentStatus(p.status))
        ).length;
        const isActive = String(asaasSub.status || '').toUpperCase() === 'ACTIVE';
        const score = (paidCount > 0 ? 1000 : 0) + paidCount * 10 + (isActive ? 100 : 0);

        candidates.push({
          customer,
          asaasSub,
          payments: subPayments,
          paidCount,
          score,
        });
      }
    }

    if (candidates.length === 0) {
      // Fallback: verifica cobranças avulsas pagas vinculadas ao cliente no Asaas
      for (const customer of candidateCustomers.values()) {
        try {
          const payResp = await this.asaas.listPaymentsByCustomer(customer.id);
          const paidStandalone = (payResp.data || []).filter((p) =>
            isPaidPaymentStatus(normalizeAsaasPaymentStatus(p.status))
          );
          if (paidStandalone.length === 0) continue;

          const latest = paidStandalone[0];
          const parsedRef = parseAsaasExternalReference(latest.externalReference);
          if (parsedRef.uid && parsedRef.uid !== uid) continue;

          await this.store.mapCustomerToUid(customer.id, uid);
          if (latest.subscription) {
            await this.store.mapSubscriptionToUid(latest.subscription, uid);
          }

          const planId = this.inferPlanIdFromBillingContext({
            explicitPlanId: parsedRef.planId,
            value: latest.value,
          });
          let subscription =
            (await this.store.getUserSubscription(uid)) ||
            this.buildReconstructedSubscription({
              uid,
              userEmail: normalizedEmail || customer.email || '',
              planId,
              asaasCustomerId: customer.id,
              asaasSubscriptionId: latest.subscription || null,
              billingType: latest.billingType || 'PIX',
              monthlyValue: latest.value,
              nextDueDate: latest.dueDate,
              reason: 'Assinatura recuperada automaticamente a partir de pagamento confirmado no Asaas.',
            });

          const existingPayments = await this.store.listUserPayments(uid);
          const existingById = new Map(existingPayments.map((p) => [p.id, p]));
          const updatedMap = new Map(existingById);

          for (let idx = 0; idx < paidStandalone.length; idx++) {
            const p = paidStandalone[idx];
            const enriched = await this.enrichPaymentInstructions(
              p,
              existingById.get(p.id),
              subscription.planId,
              uid,
              idx + 1,
              { skipRemoteEnrichment: true }
            );
            await this.store.upsertUserPayment(uid, enriched);
            updatedMap.set(enriched.id, enriched);
          }

          const allPayments = Array.from(updatedMap.values());
          subscription = this.recomputeSubscriptionFromPayments(subscription, allPayments);
          if (subscription.status === 'active' && !subscription.confirmedAt) {
            subscription = { ...subscription, confirmedAt: new Date().toISOString() };
          }
          await this.store.saveUserSubscription(uid, subscription);
          await this.emitMonitoringAlert({
            type: 'recovery_succeeded',
            severity: 'info',
            uid,
            paymentId: latest.id,
            subscriptionId: latest.subscription || null,
            message: 'Assinatura reconstruída automaticamente a partir de pagamento confirmado no Asaas.',
          });
          return true;
        } catch {
          // Segue para próximo candidato
        }
      }
      return false;
    }

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.asaasSub.nextDueDate || '').localeCompare(String(a.asaasSub.nextDueDate || ''));
    });

    const winner = candidates[0];
    const parsedSubRef = parseAsaasExternalReference(winner.asaasSub.externalReference);
    const existingSub = await this.store.getUserSubscription(uid);
    const planId = this.inferPlanIdFromBillingContext({
      explicitPlanId: parsedSubRef.planId,
      maxPayments: winner.asaasSub.maxPayments,
      description: winner.asaasSub.description,
      value: winner.asaasSub.value,
    });

    await this.store.mapCustomerToUid(winner.customer.id, uid);
    await this.store.mapSubscriptionToUid(winner.asaasSub.id, uid);

    let nextSub: SubscriptionRecord =
      existingSub && existingSub.asaasSubscriptionId === winner.asaasSub.id
        ? {
            ...existingSub,
            userEmail: normalizedEmail || existingSub.userEmail || winner.customer.email || '',
            asaasCustomerId: winner.customer.id,
            nextDueDate: winner.asaasSub.nextDueDate || existingSub.nextDueDate,
            endDate: winner.asaasSub.endDate || existingSub.endDate,
          }
        : this.buildReconstructedSubscription({
            uid,
            userEmail: normalizedEmail || winner.customer.email || '',
            planId,
            asaasCustomerId: winner.customer.id,
            asaasSubscriptionId: winner.asaasSub.id,
            billingType: winner.asaasSub.billingType || 'PIX',
            monthlyValue: winner.asaasSub.value,
            nextDueDate: winner.asaasSub.nextDueDate || null,
            endDate: winner.asaasSub.endDate || null,
            activeOrderId: parsedSubRef.orderId || existingSub?.activeOrderId || null,
            reason:
              'Assinatura sincronizada e reconstruída automaticamente a partir do cadastro oficial no Asaas.',
          });

    const existingPayments = await this.store.listUserPayments(uid);
    const existingById = new Map(existingPayments.map((p) => [p.id, p]));
    const updatedMap = new Map(existingById);

    const sortedAsaas = [...winner.payments].sort((a, b) =>
      String(a.dueDate || '').localeCompare(String(b.dueDate || ''))
    );
    for (let idx = 0; idx < sortedAsaas.length; idx++) {
      const p = sortedAsaas[idx];
      const enriched = await this.enrichPaymentInstructions(
        p,
        existingById.get(p.id),
        nextSub.planId,
        uid,
        idx + 1,
        { skipRemoteEnrichment: isPaidPaymentStatus(normalizeAsaasPaymentStatus(p.status)) }
      );
      await this.store.upsertUserPayment(uid, enriched);
      updatedMap.set(enriched.id, enriched);
    }

    if (
      String(winner.asaasSub.status || '').toUpperCase() === 'INACTIVE' &&
      nextSub.status !== 'canceled' &&
      nextSub.status !== 'completed_annual'
    ) {
      nextSub = this.pushHistory(
        nextSub,
        'RECONCILE_DISCOVERED_INACTIVE',
        'canceled',
        'Assinatura localizada como inativa na descoberta oficial do Asaas.'
      );
    }

    const allUpdatedPayments = Array.from(updatedMap.values());
    nextSub = this.recomputeSubscriptionFromPayments(nextSub, allUpdatedPayments);
    if (nextSub.status === 'active' && !nextSub.confirmedAt) {
      nextSub = { ...nextSub, confirmedAt: new Date().toISOString() };
    }
    nextSub = await this.syncCouponContractLifecycle(nextSub, allUpdatedPayments);
    await this.store.saveUserSubscription(uid, nextSub);

    const syncedOrder = await this.syncCheckoutOrderState({
      uid,
      subscription: nextSub,
      payments: allUpdatedPayments,
      explicitOrderId: parsedSubRef.orderId,
      eventLabel: 'RECONCILE_DISCOVER_ASAAS',
    });

    const confirmedPayment = allUpdatedPayments.find(
      (p) =>
        (!nextSub.asaasSubscriptionId || p.asaasSubscriptionId === nextSub.asaasSubscriptionId) &&
        isPaidPaymentStatus(p.status)
    );
    if (confirmedPayment && evaluatePremiumAccess(nextSub, allUpdatedPayments).hasPremiumAccess) {
      await this.dispatchPaymentConfirmedEmailSafe({
        uid,
        subscription: nextSub,
        order: syncedOrder,
        paidPayment: confirmedPayment,
      });
      await this.emitMonitoringAlert({
        type: 'recovery_succeeded',
        severity: 'info',
        uid,
        paymentId: confirmedPayment.id,
        subscriptionId: nextSub.asaasSubscriptionId,
        message: 'Assinatura e acesso Premium recuperados automaticamente via consulta oficial no Asaas.',
      });
    }

    return true;
  }

  private async reconcileUserSubscriptionInternal(
    uid: string,
    authEmail?: string | null
  ): Promise<void> {
    const normalizedEmail = normalizeBillingEmail(authEmail);
    if (normalizedEmail) {
      await this.store.mapEmailToUid(normalizedEmail, uid).catch(() => undefined);
    }

    await this.recoverPendingPaymentsForUser(uid, normalizedEmail, 'reconcile_recovery').catch(
      () => undefined
    );

    const subscription = await this.store.getUserSubscription(uid);
    if (!this.asaas.isConfigured()) {
      return;
    }

    if (!subscription || !subscription.asaasSubscriptionId) {
      await this.discoverAndReconstructFromAsaas(uid, normalizedEmail || subscription?.userEmail);
      return;
    }

    const asaasSub = await this.asaas.getSubscription(subscription.asaasSubscriptionId);
    const subPaymentsResp = await this.asaas.listSubscriptionPayments(subscription.asaasSubscriptionId);

    const existingPayments = await this.store.listUserPayments(uid);
    const existingById = new Map(existingPayments.map((p) => [p.id, p]));
    const updatedMap = new Map(existingById);

    const sortedAsaas = [...(subPaymentsResp.data || [])].sort((a, b) =>
      a.dueDate.localeCompare(b.dueDate)
    );

    for (let idx = 0; idx < sortedAsaas.length; idx++) {
      const p = sortedAsaas[idx];
      const enriched = await this.enrichPaymentInstructions(
        p,
        existingById.get(p.id),
        subscription.planId,
        uid,
        idx + 1
      );
      await this.store.upsertUserPayment(uid, enriched);
      updatedMap.set(enriched.id, enriched);
    }

    let nextSub: SubscriptionRecord = {
      ...subscription,
      userEmail: normalizedEmail || subscription.userEmail,
      nextDueDate: asaasSub.nextDueDate || subscription.nextDueDate,
      endDate: asaasSub.endDate || subscription.endDate,
    };

    if (asaasSub.status === 'INACTIVE' && nextSub.status !== 'canceled' && nextSub.status !== 'completed_annual') {
      nextSub = this.pushHistory(
        nextSub,
        'RECONCILE_INACTIVE',
        'canceled',
        'Assinatura identificada como inativa na reconciliação com o Asaas.'
      );
    }

    const allUpdatedPayments = Array.from(updatedMap.values());
    nextSub = this.recomputeSubscriptionFromPayments(nextSub, allUpdatedPayments);
    if (nextSub.status === 'active' && !nextSub.confirmedAt) {
      nextSub = { ...nextSub, confirmedAt: new Date().toISOString() };
    }
    nextSub = await this.syncCouponContractLifecycle(nextSub, allUpdatedPayments);
    await this.store.saveUserSubscription(uid, nextSub);

    const syncedOrder = await this.syncCheckoutOrderState({
      uid,
      subscription: nextSub,
      payments: allUpdatedPayments,
      eventLabel: 'RECONCILE_ASAAS',
    });

    // Se a assinatura atual ainda não possui pagamento confirmado, verifica se há outra assinatura paga para o mesmo titular no Asaas
    if (nextSub.paidCyclesCount === 0 && nextSub.status === 'pending_payment') {
      await this.discoverAndReconstructFromAsaas(uid, normalizedEmail || nextSub.userEmail).catch(
        () => undefined
      );
      return;
    }

    // Se a reconciliação oficial descobriu pagamento confirmado/recebido no Asaas, envia o E-mail 2 idempotente
    const confirmedPayment = allUpdatedPayments.find(
      (p) =>
        (!nextSub.asaasSubscriptionId || p.asaasSubscriptionId === nextSub.asaasSubscriptionId) &&
        isPaidPaymentStatus(p.status)
    );
    if (
      confirmedPayment &&
      evaluatePremiumAccess(nextSub, allUpdatedPayments).hasPremiumAccess
    ) {
      await this.dispatchPaymentConfirmedEmailSafe({
        uid,
        subscription: nextSub,
        order: syncedOrder,
        paidPayment: confirmedPayment,
      });
    }
  }

  public async reconcileUserSubscription(
    uid: string,
    authEmail?: string | null
  ): Promise<BillingSnapshot> {
    await this.reconcileUserSubscriptionInternal(uid, authEmail);
    return this.getBillingSnapshot(uid, authEmail);
  }

  public async cancelUserSubscription(
    uid: string,
    input: CancelSubscriptionInput
  ): Promise<{ snapshot: BillingSnapshot; message: string }> {
    const subscription = await this.store.getUserSubscription(uid);
    if (!subscription) {
      throw new BillingDomainError('SUBSCRIPTION_NOT_FOUND', 'Nenhuma assinatura encontrada para cancelar.', 404);
    }

    if (subscription.status === 'canceled') {
      return {
        snapshot: await this.getBillingSnapshot(uid),
        message: 'Esta assinatura já se encontra cancelada.',
      };
    }

    if (subscription.planId === 'monthly' || (subscription.monthlyValue === 0 && !subscription.asaasSubscriptionId)) {
      if (subscription.asaasSubscriptionId && this.asaas.isConfigured()) {
        await this.asaas.cancelSubscription(subscription.asaasSubscriptionId);
      }
      const isCourtesy = subscription.monthlyValue === 0 && !subscription.asaasSubscriptionId;
      let canceled = this.pushHistory(
        {
          ...subscription,
          canceledAt: new Date().toISOString(),
          cancelAtPeriodEnd: true,
        },
        isCourtesy ? 'USER_CANCELED_COURTESY' : 'USER_CANCELED_MONTHLY',
        'canceled',
        isCourtesy
          ? 'Cancelamento da assinatura gratuita (100% de desconto) solicitado pelo usuário.'
          : 'Cancelamento solicitado pelo assinante no Plano Mensal (sem fidelidade). Futuras cobranças interrompidas.'
      );
      const userPayments = await this.store.listUserPayments(uid);
      canceled = await this.syncCouponContractLifecycle(canceled, userPayments);
      await this.store.saveUserSubscription(uid, canceled);
      return {
        snapshot: await this.getBillingSnapshot(uid),
        message: isCourtesy
          ? 'Assinatura gratuita encerrada com sucesso.'
          : 'Assinatura mensal cancelada. Nenhuma nova cobrança será gerada e seu acesso permanece até o fim do ciclo já pago.',
      };
    }

    // Plano Anual (12 meses)
    if (input.mode === 'end_of_term') {
      const updated = this.pushHistory(
        {
          ...subscription,
          cancelAtPeriodEnd: true,
        },
        'ANNUAL_END_OF_TERM_OPT_OUT',
        subscription.status,
        'Assinante optou por encerrar ao fim dos 12 ciclos contratuais, sem nova renovação.'
      );
      await this.store.saveUserSubscription(uid, updated);
      return {
        snapshot: await this.getBillingSnapshot(uid),
        message:
          'Confirmado: sua assinatura anual seguirá pelos 12 meses contratados e não será renovada ao término do compromisso.',
      };
    }

    // Rescisão antecipada do Plano Anual com multa contratual
    const feePercent = resolveAnnualEarlyCancellationFeePercent(this.env);
    if (feePercent === null) {
      const requested = this.pushHistory(
        {
          ...subscription,
          earlyCancellationRequestedAt: new Date().toISOString(),
        },
        'ANNUAL_EARLY_CANCELLATION_REQUESTED',
        subscription.status,
        'Solicitação de cancelamento antecipado registrada aguardando validação do percentual contratual da multa.'
      );
      await this.store.saveUserSubscription(uid, requested);
      throw new BillingDomainError(
        'EARLY_CANCELLATION_POLICY_PENDING',
        'O cancelamento antecipado do Plano Anual prevê multa contratual, mas o percentual oficial ainda não está parametrizado neste servidor (ANNUAL_EARLY_CANCELLATION_FEE_PERCENT). Sua solicitação foi registrada sem cobrança arbitrária.',
        409
      );
    }

    const remainingCycles = Math.max(0, (subscription.maxPayments || 12) - subscription.paidCyclesCount);
    const remainingCommitment = Number((remainingCycles * subscription.monthlyValue).toFixed(2));
    const calculatedPenalty = Number(((remainingCommitment * feePercent) / 100).toFixed(2));

    if (input.confirmEarlyPenalty !== true) {
      throw new BillingDomainError(
        'EARLY_CANCELLATION_CONFIRMATION_REQUIRED',
        `Rescisão antecipada do Plano Anual possui multa contratual de ${feePercent}% sobre ${remainingCycles} parcela(s) restante(s) (estimada em R$ ${calculatedPenalty.toFixed(2).replace('.', ',')}). Confirme explicitamente para prosseguir.`,
        400
      );
    }

    if (subscription.asaasSubscriptionId && this.asaas.isConfigured()) {
      await this.asaas.cancelSubscription(subscription.asaasSubscriptionId);
    }

    let canceledAnnual = this.pushHistory(
      {
        ...subscription,
        canceledAt: new Date().toISOString(),
        earlyCancellationRequestedAt: new Date().toISOString(),
        earlyCancellationFeePercentConfigured: feePercent,
      },
      'ANNUAL_EARLY_CANCELED_WITH_POLICY',
      'canceled',
      `Cancelamento antecipado confirmado pelo assinante sob multa contratual de ${feePercent}% (valor calculado de R$ ${calculatedPenalty.toFixed(2)} sobre saldo restante de ${remainingCycles} meses).`
    );
    const annualUserPayments = await this.store.listUserPayments(uid);
    canceledAnnual = await this.syncCouponContractLifecycle(canceledAnnual, annualUserPayments);
    await this.store.saveUserSubscription(uid, canceledAnnual);

    return {
      snapshot: await this.getBillingSnapshot(uid),
      message: `Cancelamento antecipado registrado conforme cláusula contratual (${feePercent}%). Futuras mensalidades recorrentes foram interrompidas no Asaas.`,
    };
  }

  /**
   * Interrompe assinatura recorrente ativa no Asaas antes da exclusão definitiva da conta (LGPD),
   * evitando cobranças futuras para contas já encerradas.
   */
  public async cancelActiveSubscriptionForAccountDeletion(uid: string): Promise<boolean> {
    const subscription = await this.store.getUserSubscription(uid);
    if (!subscription || !subscription.asaasSubscriptionId) {
      return false;
    }
    if (
      subscription.status === 'canceled' ||
      subscription.status === 'completed_annual' ||
      subscription.status === 'refunded'
    ) {
      return false;
    }
    if (!this.asaas.isConfigured()) {
      return false;
    }
    try {
      await this.asaas.cancelSubscription(subscription.asaasSubscriptionId);
      return true;
    } catch {
      return false;
    }
  }

  public async processWebhookEvent(params: {
    providedToken: string | undefined;
    payload: {
      id?: string;
      event?: string;
      payment?: AsaasPaymentResponse & { customerEmail?: string };
      subscription?: {
        id?: string;
        customer?: string;
        status?: string;
        nextDueDate?: string;
        endDate?: string;
        externalReference?: string;
        value?: number;
        billingType?: BillingPaymentMethod;
        maxPayments?: number | null;
        description?: string;
      };
    };
  }): Promise<{
    ok: boolean;
    duplicate?: boolean;
    ignored?: boolean;
    queuedForRecovery?: boolean;
    reconstructed?: boolean;
    eventType?: string;
  }> {
    const config = resolveAsaasConfig(this.env);
    if (!config.webhookToken) {
      throw new BillingDomainError(
        'WEBHOOK_TOKEN_MISSING',
        'ASAAS_WEBHOOK_TOKEN não configurado no servidor.',
        503
      );
    }

    if (!verifyWebhookTokenTimingSafe(params.providedToken, config.webhookToken)) {
      throw new BillingDomainError('WEBHOOK_UNAUTHORIZED', 'Token de webhook Asaas inválido.', 401);
    }

    if (!params.payload || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
      throw new BillingDomainError('INVALID_WEBHOOK_PAYLOAD', 'Payload de webhook inválido.', 400);
    }

    const eventType =
      typeof params.payload?.event === 'string' ? params.payload.event.trim() : '';
    const paymentObj =
      params.payload?.payment &&
      typeof params.payload.payment === 'object' &&
      !Array.isArray(params.payload.payment)
        ? params.payload.payment
        : undefined;
    const subscriptionObj =
      params.payload?.subscription &&
      typeof params.payload.subscription === 'object' &&
      !Array.isArray(params.payload.subscription)
        ? params.payload.subscription
        : undefined;

    const safePaymentIdStr =
      paymentObj?.id !== undefined && paymentObj?.id !== null
        ? String(paymentObj.id).trim().replace(/\//g, '_')
        : '';
    const safeSubscriptionIdFromObj =
      subscriptionObj?.id !== undefined && subscriptionObj?.id !== null
        ? String(subscriptionObj.id).trim().replace(/\//g, '_')
        : '';

    const eventIdRaw = String(
      params.payload?.id !== undefined && params.payload?.id !== null && String(params.payload.id).trim()
        ? params.payload.id
        : `${eventType}_${safePaymentIdStr || safeSubscriptionIdFromObj || Date.now()}`
    );
    const cleanedEventId = eventIdRaw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 128);
    const eventId = cleanedEventId || `evt_${Date.now()}`;

    if (!eventType) {
      throw new BillingDomainError('INVALID_WEBHOOK_PAYLOAD', 'Evento Asaas ausente no payload.', 400);
    }

    const alreadyProcessed = await this.store.hasProcessedWebhookEvent(eventId);
    if (alreadyProcessed) {
      return { ok: true, duplicate: true, eventType };
    }

    const rawSubId =
      typeof paymentObj?.subscription === 'string'
        ? paymentObj.subscription
        : safeSubscriptionIdFromObj;
    const subscriptionId = rawSubId ? rawSubId.trim().replace(/\//g, '_') : null;

    const rawCustId =
      typeof paymentObj?.customer === 'string'
        ? paymentObj.customer
        : typeof subscriptionObj?.customer === 'string'
          ? subscriptionObj.customer
          : '';
    const customerId = rawCustId ? rawCustId.trim().replace(/\//g, '_') : null;

    const rawExternalRef =
      typeof paymentObj?.externalReference === 'string'
        ? paymentObj.externalReference
        : typeof subscriptionObj?.externalReference === 'string'
          ? subscriptionObj.externalReference
          : '';
    const externalRef = rawExternalRef.trim();

    const parsedExternal = parseAsaasExternalReference(externalRef);
    let uid: string | null = null;
    const explicitOrderId: string | null = parsedExternal.orderId;
    let resolvedOrder: CheckoutOrderRecord | null = null;
    let buyerEmail: string = normalizeBillingEmail(paymentObj?.customerEmail);

    const isConfirmedWebhookEvent =
      eventType === 'PAYMENT_CONFIRMED' ||
      eventType === 'PAYMENT_RECEIVED' ||
      eventType === 'PAYMENT_DUNNING_RECEIVED' ||
      Boolean(paymentObj && isPaidPaymentStatus(normalizeAsaasPaymentStatus(paymentObj.status)));

    if (subscriptionId) {
      uid = await this.store.resolveUidBySubscription(subscriptionId);
    }
    if (!uid && customerId) {
      uid = await this.store.resolveUidByCustomer(customerId);
    }
    if (!uid && parsedExternal.uid) {
      uid = parsedExternal.uid;
    }
    if (explicitOrderId) {
      resolvedOrder = await this.store.getCheckoutOrder(explicitOrderId);
      if (!uid && resolvedOrder?.userId) uid = resolvedOrder.userId;
      if (!buyerEmail && resolvedOrder?.userEmail) buyerEmail = normalizeBillingEmail(resolvedOrder.userEmail);
    }
    if (!uid && subscriptionId) {
      const orderBySub = await this.store.findCheckoutOrderByAsaasSubscription(subscriptionId);
      if (orderBySub) {
        resolvedOrder = resolvedOrder || orderBySub;
        if (orderBySub.userId) uid = orderBySub.userId;
        if (!buyerEmail && orderBySub.userEmail) buyerEmail = normalizeBillingEmail(orderBySub.userEmail);
      }
    }
    if (!uid && safePaymentIdStr) {
      const orderByPay = await this.store.findCheckoutOrderByAsaasPayment(safePaymentIdStr);
      if (orderByPay) {
        resolvedOrder = resolvedOrder || orderByPay;
        if (orderByPay.userId) uid = orderByPay.userId;
        if (!buyerEmail && orderByPay.userEmail) buyerEmail = normalizeBillingEmail(orderByPay.userEmail);
      }
    }
    if (!uid && buyerEmail) {
      uid = await this.store.resolveUidByEmail(buyerEmail);
    }

    // Último recurso para pagamentos confirmados sem vínculo local: consulta o cliente no Asaas (email + externalReference)
    if (!uid && isConfirmedWebhookEvent && customerId && this.asaas.isConfigured()) {
      try {
        const asaasCust = await this.asaas.getCustomer(customerId);
        if (asaasCust?.email) {
          buyerEmail = normalizeBillingEmail(asaasCust.email);
        }
        const custRef = parseAsaasExternalReference(asaasCust?.externalReference);
        if (custRef.uid) {
          uid = custRef.uid;
        }
        if (!uid && buyerEmail) {
          uid = await this.store.resolveUidByEmail(buyerEmail);
        }
      } catch {
        // Não bloqueia fila do webhook caso a consulta de enriquecimento falhe; enfileira para recuperação
      }
    }

    if (!uid) {
      if (isConfirmedWebhookEvent && paymentObj && safePaymentIdStr) {
        const nowIso = new Date().toISOString();
        const recoveryRecord: PendingRecoveryPaymentRecord = {
          id: `rec_${safePaymentIdStr}`,
          eventId,
          eventType,
          asaasPaymentId: safePaymentIdStr,
          asaasSubscriptionId: subscriptionId,
          asaasCustomerId: customerId,
          externalReference: externalRef || null,
          buyerEmail: buyerEmail || null,
          resolvedUid: null,
          planId: parsedExternal.planId || resolvedOrder?.planId || null,
          paymentStatus:
            eventType === 'PAYMENT_RECEIVED' || eventType === 'PAYMENT_DUNNING_RECEIVED'
              ? 'RECEIVED'
              : 'CONFIRMED',
          billingType:
            paymentObj.billingType === 'PIX' ||
            paymentObj.billingType === 'CREDIT_CARD' ||
            paymentObj.billingType === 'BOLETO'
              ? paymentObj.billingType
              : 'PIX',
          value: typeof paymentObj.value === 'number' && Number.isFinite(paymentObj.value) ? paymentObj.value : 0,
          dueDate:
            typeof paymentObj.dueDate === 'string' && paymentObj.dueDate.trim()
              ? paymentObj.dueDate.trim()
              : getTodayDateOnlySaoPaulo(),
          confirmedDate:
            (typeof paymentObj.confirmedDate === 'string' && paymentObj.confirmedDate) ||
            (typeof paymentObj.paymentDate === 'string' && paymentObj.paymentDate) ||
            nowIso.slice(0, 10),
          invoiceUrl: sanitizeHttpsPaymentUrl(paymentObj.invoiceUrl) || null,
          bankSlipUrl: sanitizeHttpsPaymentUrl(paymentObj.bankSlipUrl) || null,
          reason: 'uid_not_found',
          status: 'pending',
          attempts: 1,
          lastError: 'Pagamento confirmado recebido antes do vínculo local da conta; aguardando recuperação automática no login.',
          createdAt: nowIso,
          updatedAt: nowIso,
          resolvedAt: null,
          resolvedBy: null,
        };
        await this.store.savePendingRecoveryPayment(recoveryRecord);
        await this.emitMonitoringAlert({
          type: 'unlinked_paid_payment',
          severity: 'critical',
          paymentId: safePaymentIdStr,
          subscriptionId,
          message: `Pagamento confirmado sem conta local vinculada imediatamente (email=${maskEmailForLog(buyerEmail) || 'indisponivel'}). Salvo na fila de recuperação automática.`,
        });
        await this.store.markWebhookEventProcessed({
          eventId,
          eventType,
          paymentId: safePaymentIdStr,
          subscriptionId,
          userId: null,
          processedAt: nowIso,
        });
        return { ok: true, queuedForRecovery: true, eventType };
      }

      await this.store.markWebhookEventProcessed({
        eventId,
        eventType,
        paymentId: safePaymentIdStr || null,
        subscriptionId,
        userId: null,
        processedAt: new Date().toISOString(),
      });
      return { ok: true, ignored: true, eventType };
    }

    let subscription = await this.store.getUserSubscription(uid);
    let reconstructed = false;

    if (!subscription) {
      if (isConfirmedWebhookEvent || (paymentObj && safePaymentIdStr) || (subscriptionObj && subscriptionId)) {
        const inferredPlanId = this.inferPlanIdFromBillingContext({
          explicitPlanId: parsedExternal.planId,
          orderPlanId: resolvedOrder?.planId,
          maxPayments: subscriptionObj?.maxPayments,
          description: subscriptionObj?.description,
          value:
            typeof paymentObj?.value === 'number'
              ? paymentObj.value
              : typeof subscriptionObj?.value === 'number'
                ? subscriptionObj.value
                : resolvedOrder?.finalAmount ?? null,
        });
        const billingType: BillingPaymentMethod =
          paymentObj?.billingType === 'PIX' ||
          paymentObj?.billingType === 'CREDIT_CARD' ||
          paymentObj?.billingType === 'BOLETO'
            ? paymentObj.billingType
            : subscriptionObj?.billingType === 'PIX' ||
                subscriptionObj?.billingType === 'CREDIT_CARD' ||
                subscriptionObj?.billingType === 'BOLETO'
              ? subscriptionObj.billingType
              : 'PIX';
        const monthlyValue =
          typeof paymentObj?.value === 'number' && Number.isFinite(paymentObj.value)
            ? paymentObj.value
            : typeof subscriptionObj?.value === 'number' && Number.isFinite(subscriptionObj.value)
              ? subscriptionObj.value
              : COMMERCIAL_PLANS[inferredPlanId].monthlyPrice;

        subscription = this.buildReconstructedSubscription({
          uid,
          userEmail: buyerEmail || resolvedOrder?.userEmail || '',
          planId: inferredPlanId,
          asaasCustomerId: customerId || '',
          asaasSubscriptionId: subscriptionId,
          billingType,
          monthlyValue,
          nextDueDate: subscriptionObj?.nextDueDate || paymentObj?.dueDate || getTodayDateOnlySaoPaulo(),
          endDate: subscriptionObj?.endDate || null,
          activeOrderId: resolvedOrder?.id || explicitOrderId || null,
          reason: `Assinatura reconstruída automaticamente a partir do evento oficial ${eventType} do Asaas.`,
        });
        reconstructed = true;
      } else {
        await this.store.markWebhookEventProcessed({
          eventId,
          eventType,
          paymentId: paymentObj?.id || null,
          subscriptionId,
          userId: uid,
          processedAt: new Date().toISOString(),
        });
        return { ok: true, ignored: true, eventType };
      }
    }

    // Proteção de integridade cross-account: impede que um payload com customerId divergente
    // do vínculo Asaas do titular modifique a assinatura de outro usuário.
    if (
      customerId &&
      subscription.asaasCustomerId &&
      customerId !== subscription.asaasCustomerId
    ) {
      console.warn(
        `[IPCA-Casa WebhookGuard] Divergência de customerId detectada no evento ${eventType}; evento ignorado com segurança.`
      );
      await this.store.markWebhookEventProcessed({
        eventId,
        eventType,
        paymentId: safePaymentIdStr || null,
        subscriptionId,
        userId: uid,
        processedAt: new Date().toISOString(),
      });
      return { ok: true, ignored: true, eventType };
    }

    // Marca evento antes de aplicar mutações idempotentes (evita corrida concorrente);
    // se qualquer gravação falhar, o marcador é revertido para que o retry oficial do Asaas tenha sucesso.
    const marked = await this.store.markWebhookEventProcessed({
      eventId,
      eventType,
      paymentId: paymentObj?.id || null,
      subscriptionId,
      userId: uid,
      processedAt: new Date().toISOString(),
    });
    if (!marked) {
      return { ok: true, duplicate: true, eventType };
    }

    try {
      const payments = await this.store.listUserPayments(uid);
      const paymentsMap = new Map(payments.map((p) => [p.id, p]));

      if (paymentObj && safePaymentIdStr) {
        const existingPayment = paymentsMap.get(safePaymentIdStr);
        const scopedCount = subscription.asaasSubscriptionId
          ? payments.filter(
              (p) =>
                !p.asaasSubscriptionId || p.asaasSubscriptionId === subscription.asaasSubscriptionId
            ).length
          : payments.length;

        // Nunca dispara chamadas HTTP bloqueantes de volta ao Asaas durante o webhook:
        // persiste imediatamente e responde HTTP 200 rápido para evitar timeouts e pausa da fila.
        const nextPayment = await this.enrichPaymentInstructions(
          { ...paymentObj, id: safePaymentIdStr },
          existingPayment,
          subscription.planId,
          uid,
          existingPayment?.cycleNumber ?? scopedCount + 1,
          { skipRemoteEnrichment: true }
        );

        const existingStatus = existingPayment?.status;
        const isExistingPaid = existingStatus ? isPaidPaymentStatus(existingStatus) : false;
        const isExistingTerminal =
          isExistingPaid || existingStatus === 'REFUNDED' || existingStatus === 'DELETED';

        // Mapeamento explícito dos identificadores oficiais de eventos de pagamento do Asaas v3,
        // com proteção contra entrega fora de ordem (modo Não Sequencial / reenvios de fila pausada).
        switch (eventType) {
          case 'PAYMENT_CONFIRMED':
            nextPayment.status = existingStatus === 'RECEIVED' ? 'RECEIVED' : 'CONFIRMED';
            break;
          case 'PAYMENT_RECEIVED':
          case 'PAYMENT_DUNNING_RECEIVED':
            nextPayment.status = 'RECEIVED';
            break;
          case 'PAYMENT_OVERDUE':
          case 'PAYMENT_DUNNING_REQUESTED':
            // Em entrega fora de ordem, um PAYMENT_OVERDUE atrasado não pode rebaixar pagamento já pago/estornado
            nextPayment.status = isExistingTerminal && existingStatus ? existingStatus : 'OVERDUE';
            break;
          case 'PAYMENT_REFUNDED':
          case 'PAYMENT_REFUND_IN_PROGRESS':
          case 'PAYMENT_CHARGEBACK_REQUESTED':
          case 'PAYMENT_CHARGEBACK_DISPUTE':
          case 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL':
            nextPayment.status = 'REFUNDED';
            break;
          case 'PAYMENT_DELETED':
            nextPayment.status = 'DELETED';
            break;
          case 'PAYMENT_REPROVED_BY_RISK_ANALYSIS':
            nextPayment.status = 'REPROVED';
            break;
          case 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED':
            nextPayment.status = 'REFUSED';
            break;
          case 'PAYMENT_AWAITING_RISK_ANALYSIS':
            nextPayment.status =
              isExistingTerminal && existingStatus ? existingStatus : 'AWAITING_RISK_ANALYSIS';
            break;
          case 'PAYMENT_CREATED':
          case 'PAYMENT_UPDATED':
          case 'PAYMENT_APPROVED_BY_RISK_ANALYSIS': {
            const incomingStatus = normalizeAsaasPaymentStatus(paymentObj.status);
            // Protege contra eventos atrasados em fila Não Sequencial (ex: PAYMENT_CREATED chegando após PAYMENT_RECEIVED)
            if (
              existingStatus &&
              isExistingTerminal &&
              (incomingStatus === 'PENDING' ||
                incomingStatus === 'AWAITING_RISK_ANALYSIS' ||
                eventType === 'PAYMENT_CREATED')
            ) {
              nextPayment.status = existingStatus;
            } else {
              nextPayment.status = incomingStatus;
            }
            break;
          }
          case 'PAYMENT_RESTORED':
          case 'PAYMENT_RECEIVED_IN_CASH_UNDONE':
          case 'PAYMENT_PARTIALLY_REFUNDED':
            // Transições explícitas de reversão/restauração usam o status normalizado enviado pelo Asaas
            nextPayment.status = normalizeAsaasPaymentStatus(paymentObj.status);
            break;
          default:
            break;
        }

        await this.store.upsertUserPayment(uid, nextPayment);
        paymentsMap.set(nextPayment.id, nextPayment);
      }

      let updatedSub: SubscriptionRecord = { ...subscription };
      if (subscriptionObj?.nextDueDate) {
        updatedSub.nextDueDate = subscriptionObj.nextDueDate;
      }
      if (subscriptionObj?.endDate) {
        updatedSub.endDate = subscriptionObj.endDate;
      }

      if (
        eventType === 'SUBSCRIPTION_DELETED' ||
        eventType === 'SUBSCRIPTION_INACTIVATED' ||
        (eventType === 'SUBSCRIPTION_UPDATED' && subscriptionObj?.status === 'INACTIVE')
      ) {
        updatedSub = this.pushHistory(
          {
            ...updatedSub,
            canceledAt: updatedSub.canceledAt || new Date().toISOString(),
          },
          eventType,
          'canceled',
          `Evento ${eventType} recebido do Asaas.`
        );
      } else {
        updatedSub = this.recomputeSubscriptionFromPayments(
          updatedSub,
          Array.from(paymentsMap.values())
        );
        if (
          eventType === 'SUBSCRIPTION_UPDATED' ||
          eventType === 'SUBSCRIPTION_CREATED' ||
          eventType === 'PAYMENT_PARTIALLY_REFUNDED'
        ) {
          updatedSub = this.pushHistory(
            updatedSub,
            eventType,
            updatedSub.status,
            `Evento ${eventType} sincronizado com sucesso a partir do Asaas.`
          );
        }
      }

      const updatedPaymentsList = Array.from(paymentsMap.values());
      if (updatedSub.status === 'active' && !updatedSub.confirmedAt) {
        updatedSub = { ...updatedSub, confirmedAt: new Date().toISOString() };
      }
      updatedSub = await this.syncCouponContractLifecycle(updatedSub, updatedPaymentsList);
      if (customerId) {
        await this.store.mapCustomerToUid(customerId, uid);
      }
      if (subscriptionId) {
        await this.store.mapSubscriptionToUid(subscriptionId, uid);
      }
      const emailToIndex = buyerEmail || updatedSub.userEmail || '';
      if (emailToIndex) {
        await this.store.mapEmailToUid(emailToIndex, uid);
      }
      await this.store.saveUserSubscription(uid, updatedSub);

      if (reconstructed) {
        await this.emitMonitoringAlert({
          type: 'recovery_succeeded',
          severity: 'info',
          uid,
          paymentId: safePaymentIdStr || null,
          subscriptionId,
          message: `Assinatura ausente foi reconstruída automaticamente no webhook ${eventType} com status=${updatedSub.status}.`,
        });
      }

      const syncedOrder = await this.syncCheckoutOrderState({
        uid,
        subscription: updatedSub,
        payments: updatedPaymentsList,
        explicitOrderId,
        triggerPaymentId: safePaymentIdStr || null,
        eventLabel: eventType,
      });

      // E-mail transacional 2 (Pagamento Confirmado): disparado EXCLUSIVAMENTE após confirmação
      // legítima persistida no backend, de forma idempotente e sem nunca bloquear/reverter a liberação.
      const isConfirmationEvent =
        eventType === 'PAYMENT_CONFIRMED' ||
        eventType === 'PAYMENT_RECEIVED' ||
        eventType === 'PAYMENT_DUNNING_RECEIVED';
      const triggeredPayment = safePaymentIdStr ? paymentsMap.get(safePaymentIdStr) : undefined;
      if (
        isConfirmationEvent &&
        triggeredPayment &&
        isPaidPaymentStatus(triggeredPayment.status) &&
        evaluatePremiumAccess(updatedSub, updatedPaymentsList).hasPremiumAccess
      ) {
        await this.dispatchPaymentConfirmedEmailSafe({
          uid,
          subscription: updatedSub,
          order: syncedOrder,
          paidPayment: triggeredPayment,
        });
      }

      return { ok: true, reconstructed: reconstructed || undefined, eventType };
    } catch (err) {
      await this.store.unmarkWebhookEvent(eventId).catch(() => undefined);
      const safeErrMsg = err instanceof Error ? err.message.slice(0, 180) : 'erro interno de persistência';
      await this.emitMonitoringAlert({
        type: 'webhook_processing_error',
        severity: 'critical',
        uid,
        paymentId: safePaymentIdStr || null,
        subscriptionId,
        message: `Falha ao persistir evento ${eventType} (marcador revertido para retry automático): ${safeErrMsg}`,
      });
      if (isConfirmedWebhookEvent && paymentObj && safePaymentIdStr) {
        const nowIso = new Date().toISOString();
        await this.store
          .savePendingRecoveryPayment({
            id: `rec_${safePaymentIdStr}`,
            eventId,
            eventType,
            asaasPaymentId: safePaymentIdStr,
            asaasSubscriptionId: subscriptionId,
            asaasCustomerId: customerId,
            externalReference: externalRef || null,
            buyerEmail: buyerEmail || subscription.userEmail || null,
            resolvedUid: uid,
            planId: subscription.planId,
            paymentStatus:
              eventType === 'PAYMENT_RECEIVED' || eventType === 'PAYMENT_DUNNING_RECEIVED'
                ? 'RECEIVED'
                : 'CONFIRMED',
            billingType:
              paymentObj.billingType === 'PIX' ||
              paymentObj.billingType === 'CREDIT_CARD' ||
              paymentObj.billingType === 'BOLETO'
                ? paymentObj.billingType
                : subscription.billingType || 'PIX',
            value:
              typeof paymentObj.value === 'number' && Number.isFinite(paymentObj.value)
                ? paymentObj.value
                : subscription.monthlyValue,
            dueDate:
              typeof paymentObj.dueDate === 'string' && paymentObj.dueDate.trim()
                ? paymentObj.dueDate.trim()
                : getTodayDateOnlySaoPaulo(),
            confirmedDate:
              (typeof paymentObj.confirmedDate === 'string' && paymentObj.confirmedDate) ||
              (typeof paymentObj.paymentDate === 'string' && paymentObj.paymentDate) ||
              nowIso.slice(0, 10),
            invoiceUrl: sanitizeHttpsPaymentUrl(paymentObj.invoiceUrl) || null,
            bankSlipUrl: sanitizeHttpsPaymentUrl(paymentObj.bankSlipUrl) || null,
            reason: 'persistence_error',
            status: 'pending',
            attempts: 1,
            lastError: safeErrMsg,
            createdAt: nowIso,
            updatedAt: nowIso,
            resolvedAt: null,
            resolvedBy: null,
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  /**
   * Mecanismo de validação de saque do Asaas (Menu > Integrações > Mecanismos de segurança).
   * Como o IPCA-Casa não origina transferências, pagamentos de conta, QR Code Pix, recargas,
   * estornos Pix ou splits via API, toda operação submetida a este endpoint é recusada (fail-closed)
   * após validação do token asaas-access-token, protegendo a conta contra uso indevido da chave de API.
   */
  public validateWithdrawalWebhook(params: {
    providedToken: string | undefined;
    payload: Record<string, unknown>;
  }): { status: 'REFUSED'; refuseReason: string } {
    const config = resolveAsaasConfig(this.env);
    if (!config.withdrawalWebhookToken) {
      throw new BillingDomainError(
        'WITHDRAWAL_WEBHOOK_TOKEN_MISSING',
        'ASAAS_WITHDRAWAL_WEBHOOK_TOKEN não configurado no servidor.',
        503
      );
    }

    if (!verifyWebhookTokenTimingSafe(params.providedToken, config.withdrawalWebhookToken)) {
      throw new BillingDomainError(
        'WEBHOOK_UNAUTHORIZED',
        'Token de autenticação do webhook de validação de saque inválido.',
        401
      );
    }

    if (!params.payload || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
      return {
        status: 'REFUSED',
        refuseReason: 'Payload de validação de saque inválido.',
      };
    }

    const opTypeMap: Record<string, string> = {
      TRANSFER: 'transfer',
      BILL: 'bill',
      PIX_QR_CODE: 'pixQrCode',
      MOBILE_PHONE_RECHARGE: 'mobilePhoneRecharge',
      PIX_REFUND: 'pixRefund',
      PAYMENT_SPLIT: 'paymentSplit',
    };

    const rawType = typeof params.payload?.type === 'string' ? params.payload.type.trim() : '';
    const objectKey = opTypeMap[rawType];
    const opObj =
      objectKey && params.payload[objectKey] && typeof params.payload[objectKey] === 'object'
        ? (params.payload[objectKey] as Record<string, unknown>)
        : null;
    const rawId = opObj?.id !== undefined && opObj?.id !== null ? String(opObj.id) : 'desconhecido';
    const maskedId = rawId.length > 8 ? `${rawId.slice(0, 8)}***` : rawId;

    console.warn(
      `[IPCA-Casa Asaas WithdrawalGuard] Operação recusada automaticamente (type=${rawType || 'UNKNOWN'}, id=${maskedId}).`
    );

    if (!objectKey) {
      return {
        status: 'REFUSED',
        refuseReason: 'Tipo de operação de saída não reconhecido ou não autorizado pelo IPCA-Casa.',
      };
    }

    return {
      status: 'REFUSED',
      refuseReason: `Operação ${rawType} não originada nem autorizada pelo sistema IPCA-Casa.`,
    };
  }
}

export function mapAsaasErrorToHttp(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof BillingDomainError) {
    return { status: err.statusCode, code: err.code, message: err.message };
  }
  if (err instanceof AsaasApiError) {
    return {
      status: err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 502,
      code: 'ASAAS_API_ERROR',
      message: err.message,
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_BILLING_ERROR',
    message: 'Falha ao processar operação financeira. Nenhuma liberação indevida foi realizada.',
  };
}
