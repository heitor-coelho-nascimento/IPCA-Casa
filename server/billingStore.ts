import crypto from 'node:crypto';
import { cert, getApp, getApps, initializeApp, applicationDefault } from 'firebase-admin/app';
import { type Firestore, getFirestore } from 'firebase-admin/firestore';
import { firebaseConfig, isFirebaseConfigured } from '../src/lib/firebaseConfig.js';
import type {
  BillingPaymentMethod,
  BillingPaymentRecord,
  BillingPaymentStatus,
  BillingPlanId,
  CheckoutOrderRecord,
  CouponBillingCycle,
  CouponDurationType,
  CouponRecord,
  CouponRedemptionRecord,
  CouponReservationRecord,
  SubscriptionRecord,
  TransactionalEmailRecord,
} from '../src/types/index.js';
import {
  DEFAULT_CHECKOUT_RESERVATION_TTL_MS,
  normalizeCouponCode,
} from './couponService.js';

export interface PendingRecoveryPaymentRecord {
  id: string;
  eventId: string;
  eventType: string;
  asaasPaymentId: string;
  asaasSubscriptionId?: string | null;
  asaasCustomerId?: string | null;
  externalReference?: string | null;
  buyerEmail?: string | null;
  resolvedUid?: string | null;
  planId?: BillingPlanId | null;
  paymentStatus: BillingPaymentStatus;
  billingType?: BillingPaymentMethod | null;
  value: number;
  dueDate: string;
  confirmedDate?: string | null;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  reason:
    | 'uid_not_found'
    | 'subscription_missing'
    | 'persistence_error'
    | 'account_bootstrap_pending';
  status: 'pending' | 'resolved' | 'failed_max_retries';
  attempts: number;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
}

export interface BillingIncidentRecord {
  id: string;
  type:
    | 'unlinked_paid_payment'
    | 'paid_without_active_subscription'
    | 'active_without_paid_payment'
    | 'webhook_processing_error'
    | 'persistence_fallback_active'
    | 'date_inconsistency'
    | 'recovery_succeeded';
  severity: 'info' | 'warning' | 'critical';
  maskedUid?: string | null;
  maskedPaymentId?: string | null;
  maskedSubscriptionId?: string | null;
  message: string;
  createdAt: string;
}

export function normalizeBillingEmail(email: string | null | undefined): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function hashNormalizedEmail(email: string): string {
  return crypto.createHash('sha256').update(normalizeBillingEmail(email)).digest('hex').slice(0, 48);
}

export interface WebhookEventAuditRecord {
  eventId: string;
  eventType: string;
  paymentId?: string | null;
  subscriptionId?: string | null;
  userId?: string | null;
  processedAt: string;
}

export interface RateLimitWindowResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

export interface CouponUsageCounts {
  totalConfirmed: number;
  totalActiveReservations: number;
  userConfirmed: number;
  userActiveReservations: number;
}

export interface ReserveCouponInput {
  couponCode: string;
  userId: string;
  planId: BillingPlanId;
  billingCycle: CouponBillingCycle;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  durationType: CouponDurationType;
  durationCycles: number | null;
  ttlMs?: number;
  now?: Date;
}

export type ReserveCouponOutcome =
  | { ok: true; reservation: CouponReservationRecord }
  | {
      ok: false;
      code:
        | 'COUPON_NOT_FOUND'
        | 'COUPON_INACTIVE'
        | 'COUPON_TOTAL_LIMIT_REACHED'
        | 'COUPON_USER_LIMIT_REACHED';
      message: string;
    };

export interface BillingStore {
  readonly mode: 'firestore_admin' | 'memory_fallback';
  readonly initError?: string | null;
  getUserSubscription(uid: string): Promise<SubscriptionRecord | null>;
  saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void>;
  listUserPayments(uid: string): Promise<BillingPaymentRecord[]>;
  upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void>;
  mapCustomerToUid(customerId: string, uid: string): Promise<void>;
  resolveUidByCustomer(customerId: string): Promise<string | null>;
  mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void>;
  resolveUidBySubscription(subscriptionId: string): Promise<string | null>;
  hasProcessedWebhookEvent(eventId: string): Promise<boolean>;
  markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean>;
  unmarkWebhookEvent(eventId: string): Promise<void>;
  deleteUserBillingData(uid: string): Promise<number>;
  getCouponByCode(code: string): Promise<CouponRecord | null>;
  saveCoupon(coupon: CouponRecord): Promise<void>;
  getCouponUsageCounts(couponCode: string, userId: string, now?: Date): Promise<CouponUsageCounts>;
  listUserCouponRedemptions(userId: string): Promise<CouponRedemptionRecord[]>;
  listCouponReservations(couponCode: string): Promise<CouponReservationRecord[]>;
  listCouponRedemptions(couponCode: string): Promise<CouponRedemptionRecord[]>;
  reserveCouponAtomically(input: ReserveCouponInput): Promise<ReserveCouponOutcome>;
  attachAsaasToCouponReservation(
    reservationId: string,
    params: { asaasSubscriptionId: string; asaasPaymentId?: string | null; expiresAt?: string }
  ): Promise<CouponReservationRecord | null>;
  confirmCouponReservationAtomically(params: {
    reservationId: string;
    asaasSubscriptionId: string;
    asaasPaymentId: string;
    now?: Date;
  }): Promise<{
    confirmed: boolean;
    alreadyConfirmed: boolean;
    redemption: CouponRedemptionRecord | null;
  }>;
  releaseCouponReservationAtomically(
    reservationId: string,
    reason: string,
    now?: Date
  ): Promise<boolean>;
  markCouponRedemptionRetained(params: {
    redemptionId?: string | null;
    reservationId?: string | null;
    asaasSubscriptionId?: string | null;
    retentionStatus: 'canceled_retained' | 'refunded_retained';
    now?: Date;
  }): Promise<CouponRedemptionRecord | null>;
  expireStaleCouponReservations(now?: Date): Promise<number>;
  saveCheckoutOrder(order: CheckoutOrderRecord): Promise<void>;
  getCheckoutOrder(orderId: string): Promise<CheckoutOrderRecord | null>;
  listUserCheckoutOrders(uid: string): Promise<CheckoutOrderRecord[]>;
  findCheckoutOrderByIdempotencyKey(uid: string, idempotencyKey: string): Promise<CheckoutOrderRecord | null>;
  findCheckoutOrderByAsaasSubscription(asaasSubscriptionId: string): Promise<CheckoutOrderRecord | null>;
  findCheckoutOrderByAsaasPayment(asaasPaymentId: string): Promise<CheckoutOrderRecord | null>;
  getEmailDispatch(dispatchId: string): Promise<TransactionalEmailRecord | null>;
  saveEmailDispatch(record: TransactionalEmailRecord): Promise<void>;
  listUserEmailDispatches(uid: string): Promise<TransactionalEmailRecord[]>;
  consumeRateLimitWindow(
    key: string,
    limit: number,
    windowMs: number,
    now?: Date
  ): Promise<RateLimitWindowResult>;
  mapEmailToUid(email: string, uid: string): Promise<void>;
  resolveUidByEmail(email: string): Promise<string | null>;
  savePendingRecoveryPayment(record: PendingRecoveryPaymentRecord): Promise<void>;
  listPendingRecoveryPayments(filter?: {
    uid?: string;
    email?: string;
    status?: 'pending' | 'resolved' | 'failed_max_retries';
  }): Promise<PendingRecoveryPaymentRecord[]>;
  resolvePendingRecoveryPayment(
    id: string,
    resolvedUid: string,
    resolvedBy: string
  ): Promise<void>;
  recordBillingIncident(incident: BillingIncidentRecord): Promise<void>;
  listBillingIncidents(limit?: number): Promise<BillingIncidentRecord[]>;
}

/**
 * Remove recursivamente chaves com valor `undefined` para evitar falhas de gravação no Firestore Admin SDK.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      clean[k] = sanitizeForFirestore(v);
    }
  }
  return clean as T;
}

export class InMemoryBillingStore implements BillingStore {
  public readonly mode = 'memory_fallback' as const;
  public readonly initError: string | null;
  private readonly subscriptions = new Map<string, SubscriptionRecord>();
  private readonly payments = new Map<string, Map<string, BillingPaymentRecord>>();
  private readonly customerMap = new Map<string, string>();
  private readonly subscriptionMap = new Map<string, string>();
  private readonly webhookEvents = new Map<string, WebhookEventAuditRecord>();
  private readonly coupons = new Map<string, CouponRecord>();
  private readonly couponReservations = new Map<string, CouponReservationRecord>();
  private readonly couponRedemptions = new Map<string, CouponRedemptionRecord>();
  private readonly checkoutOrders = new Map<string, CheckoutOrderRecord>();
  private readonly emailDispatches = new Map<string, TransactionalEmailRecord>();
  private readonly rateLimitWindows = new Map<string, { count: number; resetAtMs: number }>();
  private readonly emailIndex = new Map<string, string>();
  private readonly pendingRecoveryPayments = new Map<string, PendingRecoveryPaymentRecord>();
  private readonly billingIncidents: BillingIncidentRecord[] = [];

  constructor(initError: string | null = null) {
    this.initError = initError;
  }

  async getUserSubscription(uid: string): Promise<SubscriptionRecord | null> {
    const found = this.subscriptions.get(uid);
    return found ? structuredClone(found) : null;
  }

  async saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void> {
    this.subscriptions.set(uid, structuredClone(sanitizeForFirestore(record)));
  }

  async listUserPayments(uid: string): Promise<BillingPaymentRecord[]> {
    const map = this.payments.get(uid);
    if (!map) return [];
    return Array.from(map.values())
      .map((item) => structuredClone(item))
      .sort((a, b) => String(b.dueDate || '').localeCompare(String(a.dueDate || '')));
  }

  async upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void> {
    let map = this.payments.get(uid);
    if (!map) {
      map = new Map<string, BillingPaymentRecord>();
      this.payments.set(uid, map);
    }
    map.set(payment.id, structuredClone(sanitizeForFirestore(payment)));
  }

  async mapCustomerToUid(customerId: string, uid: string): Promise<void> {
    this.customerMap.set(customerId, uid);
  }

  async resolveUidByCustomer(customerId: string): Promise<string | null> {
    return this.customerMap.get(customerId) || null;
  }

  async mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void> {
    this.subscriptionMap.set(subscriptionId, uid);
  }

  async resolveUidBySubscription(subscriptionId: string): Promise<string | null> {
    return this.subscriptionMap.get(subscriptionId) || null;
  }

  async hasProcessedWebhookEvent(eventId: string): Promise<boolean> {
    return this.webhookEvents.has(eventId);
  }

  async markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean> {
    if (this.webhookEvents.has(record.eventId)) {
      return false;
    }
    this.webhookEvents.set(record.eventId, structuredClone(sanitizeForFirestore(record)));
    return true;
  }

  async unmarkWebhookEvent(eventId: string): Promise<void> {
    this.webhookEvents.delete(eventId);
  }

  async deleteUserBillingData(uid: string): Promise<number> {
    let removed = 0;
    const sub = this.subscriptions.get(uid);
    if (sub) {
      if (sub.asaasCustomerId) this.customerMap.delete(sub.asaasCustomerId);
      if (sub.asaasSubscriptionId) this.subscriptionMap.delete(sub.asaasSubscriptionId);
      this.subscriptions.delete(uid);
      removed += 1;
    }
    const payMap = this.payments.get(uid);
    if (payMap) {
      removed += payMap.size;
      this.payments.delete(uid);
    }
    for (const [orderId, order] of this.checkoutOrders.entries()) {
      if (order.userId === uid) {
        this.checkoutOrders.delete(orderId);
        removed += 1;
      }
    }
    for (const [dispatchId, dispatch] of this.emailDispatches.entries()) {
      if (dispatch.userId === uid) {
        this.emailDispatches.delete(dispatchId);
        removed += 1;
      }
    }
    return removed;
  }

  private expireStaleReservationsInMemory(now: Date): number {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    let expiredCount = 0;
    for (const [id, res] of this.couponReservations.entries()) {
      if (res.status === 'reserved' && Date.parse(res.expiresAt) <= nowMs) {
        this.couponReservations.set(id, {
          ...res,
          status: 'expired',
          releasedAt: nowIso,
          releaseReason: 'reservation_expired',
          updatedAt: nowIso,
        });
        expiredCount += 1;
      }
    }
    return expiredCount;
  }

  async getCouponByCode(code: string): Promise<CouponRecord | null> {
    const normalized = normalizeCouponCode(code);
    if (!normalized) return null;
    const found = this.coupons.get(normalized);
    return found ? structuredClone(found) : null;
  }

  async saveCoupon(coupon: CouponRecord): Promise<void> {
    const normalized = normalizeCouponCode(coupon.code || coupon.id);
    const clean = sanitizeForFirestore({
      ...coupon,
      id: normalized,
      code: normalized,
    });
    this.coupons.set(normalized, structuredClone(clean));
  }

  private computeCouponUsageCountsSync(
    couponCode: string,
    userId: string,
    now: Date = new Date()
  ): CouponUsageCounts {
    const normalized = normalizeCouponCode(couponCode);
    this.expireStaleReservationsInMemory(now);

    let totalConfirmed = 0;
    let userConfirmed = 0;
    for (const red of this.couponRedemptions.values()) {
      if (red.couponId === normalized) {
        totalConfirmed += 1;
        if (red.userId === userId) {
          userConfirmed += 1;
        }
      }
    }

    let totalActiveReservations = 0;
    let userActiveReservations = 0;
    for (const res of this.couponReservations.values()) {
      if (res.couponId === normalized && res.status === 'reserved') {
        totalActiveReservations += 1;
        if (res.userId === userId) {
          userActiveReservations += 1;
        }
      }
    }

    return {
      totalConfirmed,
      totalActiveReservations,
      userConfirmed,
      userActiveReservations,
    };
  }

  async getCouponUsageCounts(
    couponCode: string,
    userId: string,
    now: Date = new Date()
  ): Promise<CouponUsageCounts> {
    return this.computeCouponUsageCountsSync(couponCode, userId, now);
  }

  async listUserCouponRedemptions(userId: string): Promise<CouponRedemptionRecord[]> {
    return Array.from(this.couponRedemptions.values())
      .filter((r) => r.userId === userId)
      .map((r) => structuredClone(r));
  }

  async listCouponReservations(couponCode: string): Promise<CouponReservationRecord[]> {
    const normalized = normalizeCouponCode(couponCode);
    return Array.from(this.couponReservations.values())
      .filter((r) => r.couponId === normalized)
      .map((r) => structuredClone(r));
  }

  async listCouponRedemptions(couponCode: string): Promise<CouponRedemptionRecord[]> {
    const normalized = normalizeCouponCode(couponCode);
    return Array.from(this.couponRedemptions.values())
      .filter((r) => r.couponId === normalized)
      .map((r) => structuredClone(r));
  }

  async reserveCouponAtomically(input: ReserveCouponInput): Promise<ReserveCouponOutcome> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const normalized = normalizeCouponCode(input.couponCode);
    const coupon = this.coupons.get(normalized);

    if (!coupon) {
      return {
        ok: false,
        code: 'COUPON_NOT_FOUND',
        message: 'Cupom não encontrado.',
      };
    }
    if (!coupon.active) {
      return {
        ok: false,
        code: 'COUPON_INACTIVE',
        message: 'Este cupom está inativo e não pode ser utilizado.',
      };
    }

    // Execução estritamente síncrona entre leitura de cota e escrita para garantir atomicidade real
    const counts = this.computeCouponUsageCountsSync(normalized, input.userId, now);
    const totalUsedOrReserved = counts.totalConfirmed + counts.totalActiveReservations;
    const userUsedOrReserved = counts.userConfirmed + counts.userActiveReservations;

    if (
      typeof coupon.maxTotalUses === 'number' &&
      coupon.maxTotalUses >= 0 &&
      totalUsedOrReserved >= coupon.maxTotalUses
    ) {
      return {
        ok: false,
        code: 'COUPON_TOTAL_LIMIT_REACHED',
        message: 'Este cupom atingiu o limite máximo de utilizações disponíveis.',
      };
    }

    if (
      typeof coupon.maxUsesPerUser === 'number' &&
      coupon.maxUsesPerUser >= 0 &&
      userUsedOrReserved >= coupon.maxUsesPerUser
    ) {
      return {
        ok: false,
        code: 'COUPON_USER_LIMIT_REACHED',
        message: 'Você já atingiu o limite de utilizações permitido para este cupom.',
      };
    }

    const ttlMs = input.ttlMs ?? DEFAULT_CHECKOUT_RESERVATION_TTL_MS;
    const reservationId = `res_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const reservation: CouponReservationRecord = sanitizeForFirestore({
      id: reservationId,
      couponId: normalized,
      couponCode: normalized,
      userId: input.userId,
      planId: input.planId,
      billingCycle: input.billingCycle,
      status: 'reserved',
      asaasSubscriptionId: null,
      asaasPaymentId: null,
      originalAmount: input.originalAmount,
      discountAmount: input.discountAmount,
      finalAmount: input.finalAmount,
      durationType: input.durationType,
      durationCycles: input.durationCycles,
      expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
      confirmedAt: null,
      releasedAt: null,
      releaseReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    this.couponReservations.set(reservationId, structuredClone(reservation));
    return { ok: true, reservation };
  }

  async attachAsaasToCouponReservation(
    reservationId: string,
    params: { asaasSubscriptionId: string; asaasPaymentId?: string | null; expiresAt?: string }
  ): Promise<CouponReservationRecord | null> {
    const existing = this.couponReservations.get(reservationId);
    if (!existing) return null;
    const updated: CouponReservationRecord = sanitizeForFirestore({
      ...existing,
      asaasSubscriptionId: params.asaasSubscriptionId,
      asaasPaymentId: params.asaasPaymentId ?? existing.asaasPaymentId ?? null,
      expiresAt: params.expiresAt ?? existing.expiresAt,
      updatedAt: new Date().toISOString(),
    });
    this.couponReservations.set(reservationId, structuredClone(updated));
    return structuredClone(updated);
  }

  async confirmCouponReservationAtomically(params: {
    reservationId: string;
    asaasSubscriptionId: string;
    asaasPaymentId: string;
    now?: Date;
  }): Promise<{
    confirmed: boolean;
    alreadyConfirmed: boolean;
    redemption: CouponRedemptionRecord | null;
  }> {
    const nowIso = (params.now ?? new Date()).toISOString();
    const redemptionId = `red_${params.reservationId}`;
    const existingRedemption = this.couponRedemptions.get(redemptionId);
    if (existingRedemption) {
      return {
        confirmed: true,
        alreadyConfirmed: true,
        redemption: structuredClone(existingRedemption),
      };
    }

    const reservation = this.couponReservations.get(params.reservationId);
    if (!reservation) {
      return { confirmed: false, alreadyConfirmed: false, redemption: null };
    }

    const coupon = this.coupons.get(reservation.couponId);
    const redemption: CouponRedemptionRecord = sanitizeForFirestore({
      id: redemptionId,
      couponId: reservation.couponId,
      couponCode: reservation.couponCode,
      userId: reservation.userId,
      reservationId: reservation.id,
      asaasSubscriptionId: params.asaasSubscriptionId,
      asaasPaymentId: params.asaasPaymentId,
      planId: reservation.planId,
      billingCycle: reservation.billingCycle,
      discountType: coupon?.discountType ?? 'FIXED_AMOUNT',
      discountValue: coupon?.discountValue ?? reservation.discountAmount,
      durationType: reservation.durationType,
      durationCycles: reservation.durationCycles ?? null,
      originalAmount: reservation.originalAmount,
      discountAmount: reservation.discountAmount,
      finalAmount: reservation.finalAmount,
      status: 'confirmed',
      confirmedAt: nowIso,
      canceledAt: null,
      refundedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    this.couponRedemptions.set(redemptionId, structuredClone(redemption));
    this.couponReservations.set(reservation.id, {
      ...reservation,
      status: 'confirmed',
      asaasSubscriptionId: params.asaasSubscriptionId,
      asaasPaymentId: params.asaasPaymentId,
      confirmedAt: nowIso,
      updatedAt: nowIso,
    });

    if (coupon) {
      this.coupons.set(coupon.id, {
        ...coupon,
        totalConfirmedUses: (coupon.totalConfirmedUses ?? 0) + 1,
        updatedAt: nowIso,
      });
    }

    return { confirmed: true, alreadyConfirmed: false, redemption };
  }

  async releaseCouponReservationAtomically(
    reservationId: string,
    reason: string,
    now: Date = new Date()
  ): Promise<boolean> {
    const existing = this.couponReservations.get(reservationId);
    if (!existing || existing.status !== 'reserved') {
      return false;
    }
    const nowIso = now.toISOString();
    this.couponReservations.set(reservationId, {
      ...existing,
      status: 'released',
      releasedAt: nowIso,
      releaseReason: reason,
      updatedAt: nowIso,
    });
    return true;
  }

  async markCouponRedemptionRetained(params: {
    redemptionId?: string | null;
    reservationId?: string | null;
    asaasSubscriptionId?: string | null;
    retentionStatus: 'canceled_retained' | 'refunded_retained';
    now?: Date;
  }): Promise<CouponRedemptionRecord | null> {
    const nowIso = (params.now ?? new Date()).toISOString();
    let target: CouponRedemptionRecord | undefined;

    if (params.redemptionId) {
      target = this.couponRedemptions.get(params.redemptionId);
    }
    if (!target && params.reservationId) {
      target = this.couponRedemptions.get(`red_${params.reservationId}`);
    }
    if (!target && params.asaasSubscriptionId) {
      target = Array.from(this.couponRedemptions.values()).find(
        (r) => r.asaasSubscriptionId === params.asaasSubscriptionId
      );
    }
    if (!target) return null;

    const updated: CouponRedemptionRecord = sanitizeForFirestore({
      ...target,
      status: params.retentionStatus,
      canceledAt:
        params.retentionStatus === 'canceled_retained' ? target.canceledAt || nowIso : target.canceledAt || null,
      refundedAt:
        params.retentionStatus === 'refunded_retained' ? target.refundedAt || nowIso : target.refundedAt || null,
      updatedAt: nowIso,
    });

    this.couponRedemptions.set(updated.id, structuredClone(updated));
    return structuredClone(updated);
  }

  async expireStaleCouponReservations(now: Date = new Date()): Promise<number> {
    return this.expireStaleReservationsInMemory(now);
  }

  async saveCheckoutOrder(order: CheckoutOrderRecord): Promise<void> {
    this.checkoutOrders.set(order.id, structuredClone(sanitizeForFirestore(order)));
  }

  async getCheckoutOrder(orderId: string): Promise<CheckoutOrderRecord | null> {
    const found = this.checkoutOrders.get(orderId);
    return found ? structuredClone(found) : null;
  }

  async listUserCheckoutOrders(uid: string): Promise<CheckoutOrderRecord[]> {
    return Array.from(this.checkoutOrders.values())
      .filter((o) => o.userId === uid)
      .map((o) => structuredClone(o))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  async findCheckoutOrderByIdempotencyKey(
    uid: string,
    idempotencyKey: string
  ): Promise<CheckoutOrderRecord | null> {
    const key = idempotencyKey.trim();
    if (!key) return null;
    const found = Array.from(this.checkoutOrders.values()).find(
      (o) => o.userId === uid && o.idempotencyKey === key
    );
    return found ? structuredClone(found) : null;
  }

  async findCheckoutOrderByAsaasSubscription(
    asaasSubscriptionId: string
  ): Promise<CheckoutOrderRecord | null> {
    const target = asaasSubscriptionId.trim();
    if (!target) return null;
    const matches = Array.from(this.checkoutOrders.values())
      .filter((o) => o.asaasSubscriptionId === target)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async findCheckoutOrderByAsaasPayment(asaasPaymentId: string): Promise<CheckoutOrderRecord | null> {
    const target = asaasPaymentId.trim();
    if (!target) return null;
    const matches = Array.from(this.checkoutOrders.values())
      .filter((o) => o.asaasPaymentId === target)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async getEmailDispatch(dispatchId: string): Promise<TransactionalEmailRecord | null> {
    const found = this.emailDispatches.get(dispatchId);
    return found ? structuredClone(found) : null;
  }

  async saveEmailDispatch(record: TransactionalEmailRecord): Promise<void> {
    this.emailDispatches.set(record.id, structuredClone(sanitizeForFirestore(record)));
  }

  async listUserEmailDispatches(uid: string): Promise<TransactionalEmailRecord[]> {
    return Array.from(this.emailDispatches.values())
      .filter((r) => r.userId === uid)
      .map((r) => structuredClone(r))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  async consumeRateLimitWindow(
    key: string,
    limit: number,
    windowMs: number,
    now: Date = new Date()
  ): Promise<RateLimitWindowResult> {
    const safeKey = key.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 128);
    const nowMs = now.getTime();
    const safeLimit = Math.max(1, Math.floor(limit));
    const safeWindowMs = Math.max(1000, Math.floor(windowMs));

    if (this.rateLimitWindows.size > 5000) {
      for (const [k, v] of this.rateLimitWindows.entries()) {
        if (v.resetAtMs <= nowMs) this.rateLimitWindows.delete(k);
      }
    }

    const existing = this.rateLimitWindows.get(safeKey);
    if (!existing || existing.resetAtMs <= nowMs) {
      this.rateLimitWindows.set(safeKey, { count: 1, resetAtMs: nowMs + safeWindowMs });
      return {
        allowed: true,
        count: 1,
        limit: safeLimit,
        retryAfterSeconds: Math.ceil(safeWindowMs / 1000),
      };
    }

    const nextCount = existing.count + 1;
    existing.count = nextCount;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
    return {
      allowed: nextCount <= safeLimit,
      count: nextCount,
      limit: safeLimit,
      retryAfterSeconds,
    };
  }

  async mapEmailToUid(email: string, uid: string): Promise<void> {
    const normalized = normalizeBillingEmail(email);
    if (!normalized || !uid) return;
    this.emailIndex.set(normalized, uid);
  }

  async resolveUidByEmail(email: string): Promise<string | null> {
    const normalized = normalizeBillingEmail(email);
    if (!normalized) return null;
    return this.emailIndex.get(normalized) || null;
  }

  async savePendingRecoveryPayment(record: PendingRecoveryPaymentRecord): Promise<void> {
    const clean = sanitizeForFirestore({
      ...record,
      buyerEmail: record.buyerEmail ? normalizeBillingEmail(record.buyerEmail) : null,
    });
    this.pendingRecoveryPayments.set(clean.id, structuredClone(clean));
  }

  async listPendingRecoveryPayments(filter?: {
    uid?: string;
    email?: string;
    status?: 'pending' | 'resolved' | 'failed_max_retries';
  }): Promise<PendingRecoveryPaymentRecord[]> {
    const targetUid = filter?.uid?.trim() || '';
    const targetEmail = normalizeBillingEmail(filter?.email);
    const targetStatus = filter?.status;

    return Array.from(this.pendingRecoveryPayments.values())
      .filter((item) => {
        if (targetStatus && item.status !== targetStatus) return false;
        if (targetUid || targetEmail) {
          const matchesUid = Boolean(targetUid && item.resolvedUid === targetUid);
          const matchesEmail = Boolean(
            targetEmail &&
              normalizeBillingEmail(item.buyerEmail) === targetEmail &&
              (!item.resolvedUid || item.resolvedUid === targetUid)
          );
          return matchesUid || matchesEmail;
        }
        return true;
      })
      .map((item) => structuredClone(item))
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  async resolvePendingRecoveryPayment(
    id: string,
    resolvedUid: string,
    resolvedBy: string
  ): Promise<void> {
    const existing = this.pendingRecoveryPayments.get(id);
    if (!existing) return;
    const nowIso = new Date().toISOString();
    this.pendingRecoveryPayments.set(
      id,
      structuredClone({
        ...existing,
        resolvedUid,
        status: 'resolved',
        resolvedAt: nowIso,
        resolvedBy,
        updatedAt: nowIso,
      })
    );
  }

  async recordBillingIncident(incident: BillingIncidentRecord): Promise<void> {
    this.billingIncidents.unshift(structuredClone(sanitizeForFirestore(incident)));
    if (this.billingIncidents.length > 200) {
      this.billingIncidents.length = 200;
    }
  }

  async listBillingIncidents(limit = 50): Promise<BillingIncidentRecord[]> {
    return this.billingIncidents.slice(0, Math.max(1, Math.min(200, limit))).map((i) => structuredClone(i));
  }
}

function isFirestoreIamAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: number | string }).code;
  const msg = String((err as { message?: string }).message || '');
  return (
    code === 7 ||
    code === 16 ||
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    /PERMISSION_DENIED|UNAUTHENTICATED|Could not load the default credentials/i.test(msg)
  );
}

export class FirestoreAdminBillingStore implements BillingStore {
  private readonly db: Firestore;
  private readonly allowRuntimeFallback: boolean;
  private fallbackStore: InMemoryBillingStore | null = null;
  private runtimeWarning: string | null = null;

  constructor(
    db: Firestore,
    options?: { allowRuntimeFallbackOnPermissionDenied?: boolean }
  ) {
    this.db = db;
    this.allowRuntimeFallback = Boolean(options?.allowRuntimeFallbackOnPermissionDenied);
  }

  public get mode(): 'firestore_admin' | 'memory_fallback' {
    return this.fallbackStore ? 'memory_fallback' : 'firestore_admin';
  }

  public get initError(): string | null {
    return this.runtimeWarning;
  }

  private activateFallback(err: unknown): InMemoryBillingStore {
    if (!this.fallbackStore) {
      const safeMsg =
        err instanceof Error
          ? err.message.replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]').slice(0, 140)
          : 'PERMISSION_DENIED';
      this.runtimeWarning =
        'Firestore Admin sem permissão IAM neste ambiente preview; operando temporariamente em memória local.';
      console.warn(
        `[IPCA-Casa BillingStore] Firestore Admin retornou erro de permissão sob ADC implícito (${safeMsg}). Alternando para memória local neste ambiente.`
      );
      this.fallbackStore = new InMemoryBillingStore(this.runtimeWarning);
    }
    return this.fallbackStore;
  }

  private async runWithFallback<T>(
    adminOp: () => Promise<T>,
    fallbackOp: (mem: InMemoryBillingStore) => Promise<T>
  ): Promise<T> {
    if (this.fallbackStore) {
      return fallbackOp(this.fallbackStore);
    }
    try {
      return await adminOp();
    } catch (err) {
      if (this.allowRuntimeFallback && isFirestoreIamAuthError(err)) {
        return fallbackOp(this.activateFallback(err));
      }
      throw err;
    }
  }

  async getUserSubscription(uid: string): Promise<SubscriptionRecord | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`users/${uid}/billing/subscription`).get();
        if (!snap.exists) return null;
        return snap.data() as SubscriptionRecord;
      },
      (mem) => mem.getUserSubscription(uid)
    );
  }

  async saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db
          .doc(`users/${uid}/billing/subscription`)
          .set(sanitizeForFirestore(record), { merge: false });
      },
      (mem) => mem.saveUserSubscription(uid, record)
    );
  }

  async listUserPayments(uid: string): Promise<BillingPaymentRecord[]> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection(`users/${uid}/payments`)
          .orderBy('dueDate', 'desc')
          .limit(60)
          .get();
        return snap.docs.map((d) => d.data() as BillingPaymentRecord);
      },
      (mem) => mem.listUserPayments(uid)
    );
  }

  async upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db
          .doc(`users/${uid}/payments/${payment.id}`)
          .set(sanitizeForFirestore(payment), { merge: true });
      },
      (mem) => mem.upsertUserPayment(uid, payment)
    );
  }

  async mapCustomerToUid(customerId: string, uid: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasCustomers/${customerId}`).set(
          {
            customerId,
            userId: uid,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      },
      (mem) => mem.mapCustomerToUid(customerId, uid)
    );
  }

  async resolveUidByCustomer(customerId: string): Promise<string | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasCustomers/${customerId}`).get();
        if (!snap.exists) return null;
        const data = snap.data() as { userId?: string } | undefined;
        return data?.userId || null;
      },
      (mem) => mem.resolveUidByCustomer(customerId)
    );
  }

  async mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasSubscriptions/${subscriptionId}`).set(
          {
            subscriptionId,
            userId: uid,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      },
      (mem) => mem.mapSubscriptionToUid(subscriptionId, uid)
    );
  }

  async resolveUidBySubscription(subscriptionId: string): Promise<string | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasSubscriptions/${subscriptionId}`).get();
        if (!snap.exists) return null;
        const data = snap.data() as { userId?: string } | undefined;
        return data?.userId || null;
      },
      (mem) => mem.resolveUidBySubscription(subscriptionId)
    );
  }

  async hasProcessedWebhookEvent(eventId: string): Promise<boolean> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasWebhookEvents/${eventId}`).get();
        return snap.exists;
      },
      (mem) => mem.hasProcessedWebhookEvent(eventId)
    );
  }

  async markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean> {
    return this.runWithFallback(
      async () => {
        try {
          await this.db.doc(`asaasWebhookEvents/${record.eventId}`).create(sanitizeForFirestore(record));
          return true;
        } catch (err) {
          const code = (err as { code?: number | string })?.code;
          if (code === 6 || code === 'already-exists') {
            return false;
          }
          throw err;
        }
      },
      (mem) => mem.markWebhookEventProcessed(record)
    );
  }

  async unmarkWebhookEvent(eventId: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasWebhookEvents/${eventId}`).delete();
      },
      (mem) => mem.unmarkWebhookEvent(eventId)
    );
  }

  async deleteUserBillingData(uid: string): Promise<number> {
    return this.runWithFallback(
      async () => {
        let deleted = 0;
        const subRef = this.db.doc(`users/${uid}/billing/subscription`);
        const subSnap = await subRef.get();
        if (subSnap.exists) {
          const subData = subSnap.data() as Partial<SubscriptionRecord> | undefined;
          if (subData?.asaasCustomerId) {
            await this.db.doc(`asaasCustomers/${subData.asaasCustomerId}`).delete().catch(() => undefined);
          }
          if (subData?.asaasSubscriptionId) {
            await this.db
              .doc(`asaasSubscriptions/${subData.asaasSubscriptionId}`)
              .delete()
              .catch(() => undefined);
          }
          await subRef.delete();
          deleted += 1;
        }

        const paymentsSnap = await this.db.collection(`users/${uid}/payments`).limit(200).get();
        if (!paymentsSnap.empty) {
          const batch = this.db.batch();
          paymentsSnap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
          deleted += paymentsSnap.size;
        }

        const ordersSnap = await this.db.collection(`users/${uid}/orders`).limit(200).get();
        if (!ordersSnap.empty) {
          const batch = this.db.batch();
          ordersSnap.docs.forEach((d) => {
            batch.delete(d.ref);
            batch.delete(this.db.doc(`checkoutOrders/${d.id}`));
          });
          await batch.commit();
          deleted += ordersSnap.size;
        }

        const emailsSnap = await this.db
          .collection('emailDispatches')
          .where('userId', '==', uid)
          .limit(200)
          .get();
        if (!emailsSnap.empty) {
          const batch = this.db.batch();
          emailsSnap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
          deleted += emailsSnap.size;
        }

        return deleted;
      },
      (mem) => mem.deleteUserBillingData(uid)
    );
  }

  async getCouponByCode(code: string): Promise<CouponRecord | null> {
    const normalized = normalizeCouponCode(code);
    if (!normalized) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`coupons/${normalized}`).get();
        if (!snap.exists) return null;
        return snap.data() as CouponRecord;
      },
      (mem) => mem.getCouponByCode(normalized)
    );
  }

  async saveCoupon(coupon: CouponRecord): Promise<void> {
    const normalized = normalizeCouponCode(coupon.code || coupon.id);
    const clean = sanitizeForFirestore({
      ...coupon,
      id: normalized,
      code: normalized,
    });
    return this.runWithFallback(
      async () => {
        await this.db.doc(`coupons/${normalized}`).set(clean, { merge: false });
      },
      (mem) => mem.saveCoupon(clean)
    );
  }

  async getCouponUsageCounts(
    couponCode: string,
    userId: string,
    now: Date = new Date()
  ): Promise<CouponUsageCounts> {
    const normalized = normalizeCouponCode(couponCode);
    const nowMs = now.getTime();
    return this.runWithFallback(
      async () => {
        const [redSnap, resSnap] = await Promise.all([
          this.db.collection('couponRedemptions').where('couponId', '==', normalized).get(),
          this.db
            .collection('couponReservations')
            .where('couponId', '==', normalized)
            .where('status', '==', 'reserved')
            .get(),
        ]);

        let totalConfirmed = 0;
        let userConfirmed = 0;
        for (const doc of redSnap.docs) {
          const data = doc.data() as CouponRedemptionRecord;
          totalConfirmed += 1;
          if (data.userId === userId) {
            userConfirmed += 1;
          }
        }

        let totalActiveReservations = 0;
        let userActiveReservations = 0;
        for (const doc of resSnap.docs) {
          const data = doc.data() as CouponReservationRecord;
          if (Date.parse(data.expiresAt) > nowMs) {
            totalActiveReservations += 1;
            if (data.userId === userId) {
              userActiveReservations += 1;
            }
          }
        }

        return {
          totalConfirmed,
          totalActiveReservations,
          userConfirmed,
          userActiveReservations,
        };
      },
      (mem) => mem.getCouponUsageCounts(normalized, userId, now)
    );
  }

  async listUserCouponRedemptions(userId: string): Promise<CouponRedemptionRecord[]> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('couponRedemptions')
          .where('userId', '==', userId)
          .limit(100)
          .get();
        return snap.docs.map((d) => d.data() as CouponRedemptionRecord);
      },
      (mem) => mem.listUserCouponRedemptions(userId)
    );
  }

  async listCouponReservations(couponCode: string): Promise<CouponReservationRecord[]> {
    const normalized = normalizeCouponCode(couponCode);
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('couponReservations')
          .where('couponId', '==', normalized)
          .limit(200)
          .get();
        return snap.docs.map((d) => d.data() as CouponReservationRecord);
      },
      (mem) => mem.listCouponReservations(normalized)
    );
  }

  async listCouponRedemptions(couponCode: string): Promise<CouponRedemptionRecord[]> {
    const normalized = normalizeCouponCode(couponCode);
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('couponRedemptions')
          .where('couponId', '==', normalized)
          .limit(200)
          .get();
        return snap.docs.map((d) => d.data() as CouponRedemptionRecord);
      },
      (mem) => mem.listCouponRedemptions(normalized)
    );
  }

  async reserveCouponAtomically(input: ReserveCouponInput): Promise<ReserveCouponOutcome> {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const normalized = normalizeCouponCode(input.couponCode);
    const ttlMs = input.ttlMs ?? DEFAULT_CHECKOUT_RESERVATION_TTL_MS;

    return this.runWithFallback(
      async () => {
        return this.db.runTransaction(async (tx) => {
          const couponRef = this.db.doc(`coupons/${normalized}`);
          const couponSnap = await tx.get(couponRef);
          if (!couponSnap.exists) {
            return {
              ok: false as const,
              code: 'COUPON_NOT_FOUND' as const,
              message: 'Cupom não encontrado.',
            };
          }

          const coupon = couponSnap.data() as CouponRecord;
          if (!coupon.active) {
            return {
              ok: false as const,
              code: 'COUPON_INACTIVE' as const,
              message: 'Este cupom está inativo e não pode ser utilizado.',
            };
          }

          const redQuery = this.db.collection('couponRedemptions').where('couponId', '==', normalized);
          const resQuery = this.db
            .collection('couponReservations')
            .where('couponId', '==', normalized)
            .where('status', '==', 'reserved');

          const [redSnap, resSnap] = await Promise.all([tx.get(redQuery), tx.get(resQuery)]);

          let totalConfirmed = 0;
          let userConfirmed = 0;
          for (const doc of redSnap.docs) {
            const data = doc.data() as CouponRedemptionRecord;
            totalConfirmed += 1;
            if (data.userId === input.userId) {
              userConfirmed += 1;
            }
          }

          let totalActiveReservations = 0;
          let userActiveReservations = 0;
          for (const doc of resSnap.docs) {
            const data = doc.data() as CouponReservationRecord;
            if (Date.parse(data.expiresAt) <= nowMs) {
              tx.update(doc.ref, {
                status: 'expired',
                releasedAt: nowIso,
                releaseReason: 'reservation_expired',
                updatedAt: nowIso,
              });
            } else {
              totalActiveReservations += 1;
              if (data.userId === input.userId) {
                userActiveReservations += 1;
              }
            }
          }

          if (
            typeof coupon.maxTotalUses === 'number' &&
            coupon.maxTotalUses >= 0 &&
            totalConfirmed + totalActiveReservations >= coupon.maxTotalUses
          ) {
            return {
              ok: false as const,
              code: 'COUPON_TOTAL_LIMIT_REACHED' as const,
              message: 'Este cupom atingiu o limite máximo de utilizações disponíveis.',
            };
          }

          if (
            typeof coupon.maxUsesPerUser === 'number' &&
            coupon.maxUsesPerUser >= 0 &&
            userConfirmed + userActiveReservations >= coupon.maxUsesPerUser
          ) {
            return {
              ok: false as const,
              code: 'COUPON_USER_LIMIT_REACHED' as const,
              message: 'Você já atingiu o limite de utilizações permitido para este cupom.',
            };
          }

          const reservationId = `res_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
          const reservation: CouponReservationRecord = sanitizeForFirestore({
            id: reservationId,
            couponId: normalized,
            couponCode: normalized,
            userId: input.userId,
            planId: input.planId,
            billingCycle: input.billingCycle,
            status: 'reserved',
            asaasSubscriptionId: null,
            asaasPaymentId: null,
            originalAmount: input.originalAmount,
            discountAmount: input.discountAmount,
            finalAmount: input.finalAmount,
            durationType: input.durationType,
            durationCycles: input.durationCycles,
            expiresAt: new Date(nowMs + ttlMs).toISOString(),
            confirmedAt: null,
            releasedAt: null,
            releaseReason: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          tx.create(this.db.doc(`couponReservations/${reservationId}`), reservation);
          return { ok: true as const, reservation };
        });
      },
      (mem) => mem.reserveCouponAtomically(input)
    );
  }

  async attachAsaasToCouponReservation(
    reservationId: string,
    params: { asaasSubscriptionId: string; asaasPaymentId?: string | null; expiresAt?: string }
  ): Promise<CouponReservationRecord | null> {
    return this.runWithFallback(
      async () => {
        const ref = this.db.doc(`couponReservations/${reservationId}`);
        const snap = await ref.get();
        if (!snap.exists) return null;
        const existing = snap.data() as CouponReservationRecord;
        const updated: CouponReservationRecord = sanitizeForFirestore({
          ...existing,
          asaasSubscriptionId: params.asaasSubscriptionId,
          asaasPaymentId: params.asaasPaymentId ?? existing.asaasPaymentId ?? null,
          expiresAt: params.expiresAt ?? existing.expiresAt,
          updatedAt: new Date().toISOString(),
        });
        await ref.set(updated, { merge: false });
        return updated;
      },
      (mem) => mem.attachAsaasToCouponReservation(reservationId, params)
    );
  }

  async confirmCouponReservationAtomically(params: {
    reservationId: string;
    asaasSubscriptionId: string;
    asaasPaymentId: string;
    now?: Date;
  }): Promise<{
    confirmed: boolean;
    alreadyConfirmed: boolean;
    redemption: CouponRedemptionRecord | null;
  }> {
    const nowIso = (params.now ?? new Date()).toISOString();
    const redemptionId = `red_${params.reservationId}`;

    return this.runWithFallback(
      async () => {
        return this.db.runTransaction(async (tx) => {
          const redRef = this.db.doc(`couponRedemptions/${redemptionId}`);
          const resRef = this.db.doc(`couponReservations/${params.reservationId}`);

          const [redSnap, resSnap] = await Promise.all([tx.get(redRef), tx.get(resRef)]);
          if (redSnap.exists) {
            return {
              confirmed: true,
              alreadyConfirmed: true,
              redemption: redSnap.data() as CouponRedemptionRecord,
            };
          }
          if (!resSnap.exists) {
            return { confirmed: false, alreadyConfirmed: false, redemption: null };
          }

          const reservation = resSnap.data() as CouponReservationRecord;
          const couponRef = this.db.doc(`coupons/${reservation.couponId}`);
          const couponSnap = await tx.get(couponRef);
          const coupon = couponSnap.exists ? (couponSnap.data() as CouponRecord) : null;

          const redemption: CouponRedemptionRecord = sanitizeForFirestore({
            id: redemptionId,
            couponId: reservation.couponId,
            couponCode: reservation.couponCode,
            userId: reservation.userId,
            reservationId: reservation.id,
            asaasSubscriptionId: params.asaasSubscriptionId,
            asaasPaymentId: params.asaasPaymentId,
            planId: reservation.planId,
            billingCycle: reservation.billingCycle,
            discountType: coupon?.discountType ?? 'FIXED_AMOUNT',
            discountValue: coupon?.discountValue ?? reservation.discountAmount,
            durationType: reservation.durationType,
            durationCycles: reservation.durationCycles ?? null,
            originalAmount: reservation.originalAmount,
            discountAmount: reservation.discountAmount,
            finalAmount: reservation.finalAmount,
            status: 'confirmed',
            confirmedAt: nowIso,
            canceledAt: null,
            refundedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          tx.create(redRef, redemption);
          tx.update(resRef, {
            status: 'confirmed',
            asaasSubscriptionId: params.asaasSubscriptionId,
            asaasPaymentId: params.asaasPaymentId,
            confirmedAt: nowIso,
            updatedAt: nowIso,
          });

          if (coupon) {
            tx.update(couponRef, {
              totalConfirmedUses: (coupon.totalConfirmedUses ?? 0) + 1,
              updatedAt: nowIso,
            });
          }

          return { confirmed: true, alreadyConfirmed: false, redemption };
        });
      },
      (mem) => mem.confirmCouponReservationAtomically(params)
    );
  }

  async releaseCouponReservationAtomically(
    reservationId: string,
    reason: string,
    now: Date = new Date()
  ): Promise<boolean> {
    const nowIso = now.toISOString();
    return this.runWithFallback(
      async () => {
        return this.db.runTransaction(async (tx) => {
          const ref = this.db.doc(`couponReservations/${reservationId}`);
          const snap = await tx.get(ref);
          if (!snap.exists) return false;
          const data = snap.data() as CouponReservationRecord;
          if (data.status !== 'reserved') return false;
          tx.update(ref, {
            status: 'released',
            releasedAt: nowIso,
            releaseReason: reason,
            updatedAt: nowIso,
          });
          return true;
        });
      },
      (mem) => mem.releaseCouponReservationAtomically(reservationId, reason, now)
    );
  }

  async markCouponRedemptionRetained(params: {
    redemptionId?: string | null;
    reservationId?: string | null;
    asaasSubscriptionId?: string | null;
    retentionStatus: 'canceled_retained' | 'refunded_retained';
    now?: Date;
  }): Promise<CouponRedemptionRecord | null> {
    const nowIso = (params.now ?? new Date()).toISOString();
    return this.runWithFallback(
      async () => {
        let targetRef =
          params.redemptionId
            ? this.db.doc(`couponRedemptions/${params.redemptionId}`)
            : params.reservationId
              ? this.db.doc(`couponRedemptions/red_${params.reservationId}`)
              : null;

        let targetSnap = targetRef ? await targetRef.get() : null;
        if ((!targetSnap || !targetSnap.exists) && params.asaasSubscriptionId) {
          const qSnap = await this.db
            .collection('couponRedemptions')
            .where('asaasSubscriptionId', '==', params.asaasSubscriptionId)
            .limit(1)
            .get();
          if (!qSnap.empty) {
            targetSnap = qSnap.docs[0];
            targetRef = targetSnap.ref;
          }
        }

        if (!targetSnap || !targetSnap.exists || !targetRef) return null;
        const target = targetSnap.data() as CouponRedemptionRecord;
        const updated: CouponRedemptionRecord = sanitizeForFirestore({
          ...target,
          status: params.retentionStatus,
          canceledAt:
            params.retentionStatus === 'canceled_retained'
              ? target.canceledAt || nowIso
              : target.canceledAt || null,
          refundedAt:
            params.retentionStatus === 'refunded_retained'
              ? target.refundedAt || nowIso
              : target.refundedAt || null,
          updatedAt: nowIso,
        });
        await targetRef.set(updated, { merge: false });
        return updated;
      },
      (mem) => mem.markCouponRedemptionRetained(params)
    );
  }

  async expireStaleCouponReservations(now: Date = new Date()): Promise<number> {
    const nowIso = now.toISOString();
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('couponReservations')
          .where('status', '==', 'reserved')
          .where('expiresAt', '<=', nowIso)
          .limit(200)
          .get();
        if (snap.empty) return 0;
        const batch = this.db.batch();
        snap.docs.forEach((doc) => {
          batch.update(doc.ref, {
            status: 'expired',
            releasedAt: nowIso,
            releaseReason: 'reservation_expired',
            updatedAt: nowIso,
          });
        });
        await batch.commit();
        return snap.size;
      },
      (mem) => mem.expireStaleCouponReservations(now)
    );
  }

  async saveCheckoutOrder(order: CheckoutOrderRecord): Promise<void> {
    const clean = sanitizeForFirestore(order);
    return this.runWithFallback(
      async () => {
        const batch = this.db.batch();
        batch.set(this.db.doc(`users/${order.userId}/orders/${order.id}`), clean, { merge: false });
        batch.set(this.db.doc(`checkoutOrders/${order.id}`), clean, { merge: false });
        await batch.commit();
      },
      (mem) => mem.saveCheckoutOrder(clean)
    );
  }

  async getCheckoutOrder(orderId: string): Promise<CheckoutOrderRecord | null> {
    const safeId = orderId.trim();
    if (!safeId) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`checkoutOrders/${safeId}`).get();
        if (!snap.exists) return null;
        return snap.data() as CheckoutOrderRecord;
      },
      (mem) => mem.getCheckoutOrder(safeId)
    );
  }

  async listUserCheckoutOrders(uid: string): Promise<CheckoutOrderRecord[]> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection(`users/${uid}/orders`)
          .orderBy('createdAt', 'desc')
          .limit(30)
          .get();
        return snap.docs.map((d) => d.data() as CheckoutOrderRecord);
      },
      (mem) => mem.listUserCheckoutOrders(uid)
    );
  }

  async findCheckoutOrderByIdempotencyKey(
    uid: string,
    idempotencyKey: string
  ): Promise<CheckoutOrderRecord | null> {
    const key = idempotencyKey.trim();
    if (!key) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection(`users/${uid}/orders`)
          .where('idempotencyKey', '==', key)
          .limit(1)
          .get();
        if (snap.empty) return null;
        return snap.docs[0].data() as CheckoutOrderRecord;
      },
      (mem) => mem.findCheckoutOrderByIdempotencyKey(uid, key)
    );
  }

  async findCheckoutOrderByAsaasSubscription(
    asaasSubscriptionId: string
  ): Promise<CheckoutOrderRecord | null> {
    const target = asaasSubscriptionId.trim();
    if (!target) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('checkoutOrders')
          .where('asaasSubscriptionId', '==', target)
          .limit(5)
          .get();
        if (snap.empty) return null;
        const docs = snap.docs
          .map((d) => d.data() as CheckoutOrderRecord)
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return docs[0] ?? null;
      },
      (mem) => mem.findCheckoutOrderByAsaasSubscription(target)
    );
  }

  async findCheckoutOrderByAsaasPayment(asaasPaymentId: string): Promise<CheckoutOrderRecord | null> {
    const target = asaasPaymentId.trim();
    if (!target) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('checkoutOrders')
          .where('asaasPaymentId', '==', target)
          .limit(5)
          .get();
        if (snap.empty) return null;
        const docs = snap.docs
          .map((d) => d.data() as CheckoutOrderRecord)
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return docs[0] ?? null;
      },
      (mem) => mem.findCheckoutOrderByAsaasPayment(target)
    );
  }

  async getEmailDispatch(dispatchId: string): Promise<TransactionalEmailRecord | null> {
    const safeId = dispatchId.trim();
    if (!safeId) return null;
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`emailDispatches/${safeId}`).get();
        if (!snap.exists) return null;
        return snap.data() as TransactionalEmailRecord;
      },
      (mem) => mem.getEmailDispatch(safeId)
    );
  }

  async saveEmailDispatch(record: TransactionalEmailRecord): Promise<void> {
    const clean = sanitizeForFirestore(record);
    return this.runWithFallback(
      async () => {
        await this.db.doc(`emailDispatches/${clean.id}`).set(clean, { merge: false });
      },
      (mem) => mem.saveEmailDispatch(clean)
    );
  }

  async listUserEmailDispatches(uid: string): Promise<TransactionalEmailRecord[]> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('emailDispatches')
          .where('userId', '==', uid)
          .limit(50)
          .get();
        return snap.docs
          .map((d) => d.data() as TransactionalEmailRecord)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      },
      (mem) => mem.listUserEmailDispatches(uid)
    );
  }

  async consumeRateLimitWindow(
    key: string,
    limit: number,
    windowMs: number,
    now: Date = new Date()
  ): Promise<RateLimitWindowResult> {
    const hashedKey = crypto.createHash('sha256').update(key).digest('hex').slice(0, 48);
    const nowMs = now.getTime();
    const safeLimit = Math.max(1, Math.floor(limit));
    const safeWindowMs = Math.max(1000, Math.floor(windowMs));

    return this.runWithFallback(
      async () => {
        const ref = this.db.doc(`rateLimitWindows/rl_${hashedKey}`);
        return this.db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const data = snap.exists
            ? (snap.data() as { count?: number; resetAtMs?: number })
            : null;
          if (!data || typeof data.resetAtMs !== 'number' || data.resetAtMs <= nowMs) {
            const resetAtMs = nowMs + safeWindowMs;
            tx.set(ref, {
              count: 1,
              resetAtMs,
              updatedAt: now.toISOString(),
            });
            return {
              allowed: true,
              count: 1,
              limit: safeLimit,
              retryAfterSeconds: Math.ceil(safeWindowMs / 1000),
            };
          }

          const nextCount = (typeof data.count === 'number' ? data.count : 0) + 1;
          tx.update(ref, {
            count: nextCount,
            updatedAt: now.toISOString(),
          });
          const retryAfterSeconds = Math.max(1, Math.ceil((data.resetAtMs - nowMs) / 1000));
          return {
            allowed: nextCount <= safeLimit,
            count: nextCount,
            limit: safeLimit,
            retryAfterSeconds,
          };
        });
      },
      (mem) => mem.consumeRateLimitWindow(key, limit, windowMs, now)
    );
  }

  async mapEmailToUid(email: string, uid: string): Promise<void> {
    const normalized = normalizeBillingEmail(email);
    if (!normalized || !uid) return;
    const docId = `em_${hashNormalizedEmail(normalized)}`;
    return this.runWithFallback(
      async () => {
        await this.db.doc(`billingEmailIndex/${docId}`).set(
          {
            userId: uid,
            emailHash: docId,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      },
      (mem) => mem.mapEmailToUid(normalized, uid)
    );
  }

  async resolveUidByEmail(email: string): Promise<string | null> {
    const normalized = normalizeBillingEmail(email);
    if (!normalized) return null;
    const docId = `em_${hashNormalizedEmail(normalized)}`;
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`billingEmailIndex/${docId}`).get();
        if (!snap.exists) return null;
        const data = snap.data() as { userId?: string } | undefined;
        return data?.userId || null;
      },
      (mem) => mem.resolveUidByEmail(normalized)
    );
  }

  async savePendingRecoveryPayment(record: PendingRecoveryPaymentRecord): Promise<void> {
    const clean = sanitizeForFirestore({
      ...record,
      buyerEmail: record.buyerEmail ? normalizeBillingEmail(record.buyerEmail) : null,
      buyerEmailHash: record.buyerEmail ? `em_${hashNormalizedEmail(record.buyerEmail)}` : null,
    });
    return this.runWithFallback(
      async () => {
        await this.db.doc(`billingRecoveryQueue/${clean.id}`).set(clean, { merge: true });
      },
      (mem) => mem.savePendingRecoveryPayment(record)
    );
  }

  async listPendingRecoveryPayments(filter?: {
    uid?: string;
    email?: string;
    status?: 'pending' | 'resolved' | 'failed_max_retries';
  }): Promise<PendingRecoveryPaymentRecord[]> {
    const targetUid = filter?.uid?.trim() || '';
    const targetEmail = normalizeBillingEmail(filter?.email);
    const targetEmailHash = targetEmail ? `em_${hashNormalizedEmail(targetEmail)}` : '';
    const targetStatus = filter?.status;

    return this.runWithFallback(
      async () => {
        const collected = new Map<string, PendingRecoveryPaymentRecord>();
        const col = this.db.collection('billingRecoveryQueue');

        if (targetUid) {
          const snapUid = await col.where('resolvedUid', '==', targetUid).limit(30).get();
          for (const d of snapUid.docs) {
            collected.set(d.id, d.data() as PendingRecoveryPaymentRecord);
          }
        }
        if (targetEmailHash) {
          const snapEmail = await col.where('buyerEmailHash', '==', targetEmailHash).limit(30).get();
          for (const d of snapEmail.docs) {
            const item = d.data() as PendingRecoveryPaymentRecord;
            if (!item.resolvedUid || !targetUid || item.resolvedUid === targetUid) {
              collected.set(d.id, item);
            }
          }
        }
        if (!targetUid && !targetEmailHash) {
          const q = targetStatus ? col.where('status', '==', targetStatus).limit(50) : col.limit(50);
          const snapAll = await q.get();
          for (const d of snapAll.docs) {
            collected.set(d.id, d.data() as PendingRecoveryPaymentRecord);
          }
        }

        return Array.from(collected.values())
          .filter((item) => (!targetStatus ? true : item.status === targetStatus))
          .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      },
      (mem) => mem.listPendingRecoveryPayments(filter)
    );
  }

  async resolvePendingRecoveryPayment(
    id: string,
    resolvedUid: string,
    resolvedBy: string
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    return this.runWithFallback(
      async () => {
        await this.db.doc(`billingRecoveryQueue/${id}`).set(
          {
            resolvedUid,
            status: 'resolved',
            resolvedAt: nowIso,
            resolvedBy,
            updatedAt: nowIso,
          },
          { merge: true }
        );
      },
      (mem) => mem.resolvePendingRecoveryPayment(id, resolvedUid, resolvedBy)
    );
  }

  async recordBillingIncident(incident: BillingIncidentRecord): Promise<void> {
    const clean = sanitizeForFirestore(incident);
    return this.runWithFallback(
      async () => {
        await this.db.doc(`billingIncidents/${clean.id}`).set(clean, { merge: false });
      },
      (mem) => mem.recordBillingIncident(clean)
    );
  }

  async listBillingIncidents(limit = 50): Promise<BillingIncidentRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection('billingIncidents')
          .orderBy('createdAt', 'desc')
          .limit(safeLimit)
          .get();
        return snap.docs.map((d) => d.data() as BillingIncidentRecord);
      },
      (mem) => mem.listBillingIncidents(safeLimit)
    );
  }
}

interface ParsedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function parseServiceAccountFromEnv(env: NodeJS.ProcessEnv): ParsedServiceAccount | null {
  const rawJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    const decoded =
      rawJson.startsWith('{') ? rawJson : Buffer.from(rawJson, 'base64').toString('utf8').trim();
    const parsed = JSON.parse(decoded) as {
      project_id?: string;
      projectId?: string;
      client_email?: string;
      clientEmail?: string;
      private_key?: string;
      privateKey?: string;
    };
    const clientEmail = (parsed.client_email || parsed.clientEmail || '').trim();
    const rawKey = (parsed.private_key || parsed.privateKey || '').trim();
    const projectId = (
      parsed.project_id ||
      parsed.projectId ||
      env.FIREBASE_PROJECT_ID ||
      firebaseConfig.projectId ||
      ''
    ).trim();

    if (!clientEmail || !rawKey || !projectId) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON incompleto (project_id, client_email ou private_key ausentes).');
    }

    return {
      projectId,
      clientEmail,
      privateKey: rawKey.replace(/\\n/g, '\n'),
    };
  }

  const clientEmail = env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = env.FIREBASE_PRIVATE_KEY?.trim();
  if (clientEmail && privateKey) {
    const projectId = (env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || '').trim();
    if (!projectId) {
      throw new Error('FIREBASE_PROJECT_ID ausente para inicialização do Firestore Admin.');
    }
    return {
      projectId,
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

export function createDefaultBillingStore(env: NodeJS.ProcessEnv = process.env): BillingStore {
  const isTest = Boolean(env.VITEST || env.NODE_ENV === 'test');
  if (isTest || !isFirebaseConfigured()) {
    return new InMemoryBillingStore(null);
  }

  const hasExplicitServiceAccountEnv = Boolean(
    env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      (env.FIREBASE_CLIENT_EMAIL?.trim() && env.FIREBASE_PRIVATE_KEY?.trim())
  );
  const hasAdcEnv = Boolean(env.GOOGLE_APPLICATION_CREDENTIALS || env.K_SERVICE);

  if (!hasExplicitServiceAccountEnv && !hasAdcEnv) {
    const warning = env.VERCEL
      ? 'Credenciais Admin do Firebase ausentes na Vercel (configure FIREBASE_SERVICE_ACCOUNT_JSON ou FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY para persistência permanente no Firestore).'
      : 'Persistência operando em memória local (credenciais Firebase Admin não configuradas neste ambiente).';
    if (env.VERCEL) {
      console.warn(`[IPCA-Casa BillingStore] ${warning}`);
    }
    return new InMemoryBillingStore(warning);
  }

  try {
    const serviceAccount = parseServiceAccountFromEnv(env);
    const projectId = serviceAccount?.projectId || env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId;
    const adminApp = getApps().length
      ? getApp()
      : serviceAccount
        ? initializeApp({
            credential: cert({
              projectId: serviceAccount.projectId,
              clientEmail: serviceAccount.clientEmail,
              privateKey: serviceAccount.privateKey,
            }),
            projectId,
          })
        : initializeApp({
            credential: applicationDefault(),
            projectId,
          });

    const dbId = (env.FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || '').trim();
    const adminDb =
      dbId && dbId !== '(default)' ? getFirestore(adminApp, dbId) : getFirestore(adminApp);
    return new FirestoreAdminBillingStore(adminDb, {
      allowRuntimeFallbackOnPermissionDenied: !serviceAccount && !env.VERCEL,
    });
  } catch (err) {
    const safeMsg =
      err instanceof Error ? err.message.replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]').slice(0, 180) : 'erro desconhecido';
    console.warn(`[IPCA-Casa BillingStore] Fallback em memória (Admin SDK indisponível: ${safeMsg})`);
    return new InMemoryBillingStore(`Firestore Admin indisponível: ${safeMsg}`);
  }
}
