import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createServerApp } from '../server';
import { AsaasClient, resolveAsaasConfig } from '../server/asaasClient';
import { BillingDomainError, BillingService } from '../server/billingService';
import { InMemoryBillingStore } from '../server/billingStore';
import {
  calculateCouponPricing,
  ensureConfiguredCoupons,
  evaluateCouponEligibility,
  SHARKCOELHO_COUPON,
} from '../server/couponService';
import { COMMERCIAL_PLANS } from '../src/config/billing';
import type { CouponRecord } from '../src/types';

function generateValidCpf(seed9 = '529982247'): string {
  const digits = seed9.split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += digits[i] * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  digits.push(d1);

  sum = 0;
  for (let i = 0; i < 10; i++) sum += digits[i] * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  digits.push(d2);
  return digits.join('');
}

const VALID_CPF = generateValidCpf();
const WEBHOOK_TOKEN = 'whsec_coupon_test_token';

interface CouponMockTracker {
  createdSubscriptions: Array<Record<string, unknown>>;
  updatedSubscriptions: Array<{ id: string; body: Record<string, unknown> }>;
  canceledSubscriptions: string[];
  failNextSubscriptionCreate: boolean;
  initialPaymentStatus: string;
  subscriptionPaymentsBySubId: Map<string, Array<Record<string, unknown>>>;
}

function createCouponTestTracker(): CouponMockTracker {
  return {
    createdSubscriptions: [],
    updatedSubscriptions: [],
    canceledSubscriptions: [],
    failNextSubscriptionCreate: false,
    initialPaymentStatus: 'PENDING',
    subscriptionPaymentsBySubId: new Map(),
  };
}

function createMockAsaasFetch(tracker: CouponMockTracker): typeof fetch {
  let subSeq = 0;
  let paySeq = 0;

  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;

    if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
      return new Response(
        JSON.stringify({
          users: [
            {
              localId: 'usr_http_coupon',
              email: 'cupom.http@teste.com.br',
              displayName: 'Cliente Teste Cupom',
              emailVerified: true,
              lastLoginAt: String(Date.now()),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/customers?') && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.endsWith('/customers') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: `cus_${String(parsedBody?.externalReference || 'default')}`,
          name: parsedBody?.name,
          email: parsedBody?.email,
          cpfCnpj: parsedBody?.cpfCnpj,
          externalReference: parsedBody?.externalReference,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.endsWith('/subscriptions') && method === 'POST') {
      if (tracker.failNextSubscriptionCreate) {
        tracker.failNextSubscriptionCreate = false;
        return new Response(
          JSON.stringify({ errors: [{ description: 'Erro simulado no gateway Asaas' }] }),
          { status: 502, headers: { 'Content-Type': 'application/json' } }
        );
      }

      subSeq += 1;
      paySeq += 1;
      const subId = `sub_cpn_${subSeq}`;
      const payId = `pay_cpn_${paySeq}`;
      tracker.createdSubscriptions.push({ id: subId, ...(parsedBody || {}) });

      const firstPayment = {
        id: payId,
        customer: parsedBody?.customer,
        subscription: subId,
        billingType: parsedBody?.billingType || 'PIX',
        value: parsedBody?.value,
        status: tracker.initialPaymentStatus,
        dueDate: parsedBody?.nextDueDate || '2026-12-20',
        invoiceUrl: `https://sandbox.asaas.com/i/${payId}`,
        externalReference: parsedBody?.externalReference,
      };
      tracker.subscriptionPaymentsBySubId.set(subId, [firstPayment]);

      return new Response(
        JSON.stringify({
          id: subId,
          customer: parsedBody?.customer,
          billingType: parsedBody?.billingType,
          value: parsedBody?.value,
          nextDueDate: parsedBody?.nextDueDate,
          cycle: parsedBody?.cycle,
          maxPayments: parsedBody?.maxPayments ?? null,
          status: 'ACTIVE',
          description: parsedBody?.description,
          externalReference: parsedBody?.externalReference,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const updateMatch = url.match(/\/subscriptions\/([^/?]+)$/);
    if (updateMatch && method === 'PUT') {
      const subId = updateMatch[1];
      tracker.updatedSubscriptions.push({ id: subId, body: parsedBody || {} });
      return new Response(
        JSON.stringify({
          id: subId,
          value: parsedBody?.value,
          status: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (updateMatch && method === 'DELETE') {
      const subId = updateMatch[1];
      tracker.canceledSubscriptions.push(subId);
      return new Response(JSON.stringify({ deleted: true, id: subId }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (updateMatch && method === 'GET') {
      const subId = updateMatch[1];
      const created = tracker.createdSubscriptions.find((item) => item.id === subId);
      const updated = [...tracker.updatedSubscriptions]
        .reverse()
        .find((item) => item.id === subId);
      return new Response(
        JSON.stringify({
          id: subId,
          customer: created?.customer || 'cus_default',
          billingType: created?.billingType || 'PIX',
          value: updated?.body.value ?? created?.value ?? 39.9,
          nextDueDate: created?.nextDueDate || '2026-12-20',
          cycle: 'MONTHLY',
          maxPayments: created?.maxPayments ?? null,
          status: tracker.canceledSubscriptions.includes(subId) ? 'INACTIVE' : 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const paymentsMatch = url.match(/\/subscriptions\/([^/?]+)\/payments/);
    if (paymentsMatch && method === 'GET') {
      const subId = paymentsMatch[1];
      return new Response(
        JSON.stringify({
          data: tracker.subscriptionPaymentsBySubId.get(subId) || [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const pixMatch = url.match(/\/payments\/([^/?]+)\/pixQrCode/);
    if (pixMatch && method === 'GET') {
      return new Response(
        JSON.stringify({
          encodedImage:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          payload: `00020126580014BR.GOV.BCB.PIX_${pixMatch[1]}`,
          expirationDate: '2026-12-25T23:59:59Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unhandled mock route: ${method} ${url}` }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

function buildTestCoupon(overrides: Partial<CouponRecord> = {}): CouponRecord {
  const nowIso = new Date().toISOString();
  const code = (overrides.code || 'TESTE20').toUpperCase();
  return {
    id: overrides.id || code,
    code,
    description: 'Cupom fictício apenas para testes automatizados',
    discountType: 'PERCENTAGE',
    discountValue: 20,
    startsAt: null,
    expiresAt: null,
    active: true,
    maxTotalUses: null,
    maxUsesPerUser: null,
    applicablePlanIds: ['monthly', 'annual'],
    eligibleCycles: ['MONTHLY', 'ANNUAL'],
    customerEligibility: 'ALL',
    combinableWithPromotions: true,
    durationType: 'FIRST_CYCLE',
    durationCycles: null,
    totalConfirmedUses: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

function buildCheckoutPayload(
  overrides: {
    planId?: 'monthly' | 'annual';
    couponCode?: string;
    email?: string;
  } = {}
) {
  return {
    planId: overrides.planId || 'monthly',
    billingType: 'PIX' as const,
    acceptedContractTerms: true,
    couponCode: overrides.couponCode,
    customer: {
      name: 'Titular Teste Cupom',
      email: overrides.email || 'titular@teste.com.br',
      cpfCnpj: VALID_CPF,
      mobilePhone: '11999998888',
    },
  };
}

function createServiceBundle(envOverrides: Record<string, string | undefined> = {}) {
  const store = new InMemoryBillingStore();
  const tracker = createCouponTestTracker();
  const env = {
    ASAAS_ENV: 'sandbox',
    ASAAS_API_KEY: '$aact_hmlg_test_coupon_key',
    ASAAS_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    ...envOverrides,
  };
  const asaas = new AsaasClient(resolveAsaasConfig(env), createMockAsaasFetch(tracker));
  const service = new BillingService(store, asaas, env);
  return { store, tracker, asaas, service, env };
}

function runCheckout(
  service: BillingService,
  uid: string,
  email: string,
  overrides: { planId?: 'monthly' | 'annual'; couponCode?: string } = {}
) {
  return service.createSubscriptionCheckout(
    uid,
    email,
    'Titular Teste Cupom',
    buildCheckoutPayload({ ...overrides, email }),
    '127.0.0.1'
  );
}

function httpRequest(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      url,
      {
        method: options.method || 'GET',
        headers: {
          ...(bodyStr
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) }
            : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        let chunks = '';
        res.on('data', (c) => {
          chunks += c.toString();
        });
        res.on('end', () => {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(chunks) as Record<string, unknown>;
          } catch {
            parsed = { raw: chunks };
          }
          resolve({ status: res.statusCode || 0, json: parsed });
        });
      }
    );
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

describe('Sistema de Cupons de Desconto — IPCA Minha Casa', () => {
  let activeServer: http.Server | null = null;

  afterEach(async () => {
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer?.close(() => resolve()));
      activeServer = null;
    }
  });

  it('Inicia a base de cupons completamente vazia em produção/execução padrão (sem seed fictício)', async () => {
    const { store, service } = createServiceBundle();
    expect(await store.getCouponByCode('BEMVINDO10')).toBeNull();
    expect(await store.getCouponByCode('DESCONTO20')).toBeNull();
    expect(await store.getCouponByCode('PROMO')).toBeNull();

    await expect(
      service.validateCouponForUser('usr_empty', { code: 'BEMVINDO10', planId: 'monthly' })
    ).rejects.toMatchObject({
      code: 'COUPON_NOT_FOUND',
      statusCode: 404,
    });
  });

  it('Calcula corretamente descontos percentuais e em valor fixo, sem valor mínimo nem teto fixo, sem nunca exceder o valor da cobrança', () => {
    // Percentual sobre plano mensal (R$ 39,90 -> 25% = R$ 9,98 -> R$ 29,92)
    const pctCoupon = buildTestCoupon({
      code: 'PCT25',
      discountType: 'PERCENTAGE',
      discountValue: 25,
      durationType: 'FIRST_CYCLE',
    });
    const pctPricing = calculateCouponPricing(pctCoupon, 'monthly');
    expect(pctPricing.originalAmount).toBe(39.9);
    expect(pctPricing.discountAmount).toBe(9.98);
    expect(pctPricing.finalAmount).toBe(29.92);

    // Valor fixo sobre plano mensal (R$ 39,90 - R$ 15,00 = R$ 24,90)
    const fixedCoupon = buildTestCoupon({
      code: 'FIXO15',
      discountType: 'FIXED_AMOUNT',
      discountValue: 15,
      durationType: 'FOREVER',
    });
    const fixedPricing = calculateCouponPricing(fixedCoupon, 'monthly');
    expect(fixedPricing.discountAmount).toBe(15);
    expect(fixedPricing.finalAmount).toBe(24.9);

    // Valor fixo alto (> preço do plano) é limitado ao valor da cobrança, sem nunca ficar negativo
    const hugeFixedCoupon = buildTestCoupon({
      code: 'FIXO500',
      discountType: 'FIXED_AMOUNT',
      discountValue: 500,
      durationType: 'FIRST_CYCLE',
    });
    const clampedPricing = calculateCouponPricing(hugeFixedCoupon, 'monthly');
    expect(clampedPricing.discountAmount).toBe(COMMERCIAL_PLANS.monthly.monthlyPrice);
    expect(clampedPricing.finalAmount).toBe(0);

    // Percentual de 100% nunca gera valor negativo
    const pct100 = buildTestCoupon({
      code: 'CEM',
      discountType: 'PERCENTAGE',
      discountValue: 100,
    });
    const pricing100 = calculateCouponPricing(pct100, 'annual');
    expect(pricing100.discountAmount).toBe(COMMERCIAL_PLANS.annual.monthlyPrice);
    expect(pricing100.finalAmount).toBe(0);
  });

  it('Rejeita cupons inexistentes, inativos, expirados, ainda não iniciados e com formato inválido', async () => {
    const { store, service } = createServiceBundle();
    const now = Date.now();

    await store.saveCoupon(buildTestCoupon({ code: 'INATIVO', active: false }));
    await store.saveCoupon(
      buildTestCoupon({
        code: 'EXPIRADO',
        expiresAt: new Date(now - 60_000).toISOString(),
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'FUTURO',
        startsAt: new Date(now + 3_600_000).toISOString(),
      })
    );

    await expect(
      service.validateCouponForUser('u1', { code: 'NAOEXISTE', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_NOT_FOUND' });

    await expect(
      service.validateCouponForUser('u1', { code: 'INATIVO', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_INACTIVE' });

    await expect(
      service.validateCouponForUser('u1', { code: 'EXPIRADO', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_EXPIRED' });

    await expect(
      service.validateCouponForUser('u1', { code: 'FUTURO', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_NOT_STARTED' });

    await expect(
      service.validateCouponForUser('u1', { code: '$$$###', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_INVALID_FORMAT' });
  });

  it('Aplica restrições de plano, ciclo, novos/existentes, combinação com promoções, antiempilhamento e bloqueio retroativo', async () => {
    const { store, service } = createServiceBundle();

    await store.saveCoupon(
      buildTestCoupon({
        code: 'SOANUAL',
        applicablePlanIds: ['annual'],
        eligibleCycles: ['ANNUAL'],
        combinableWithPromotions: true,
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'SEMCOMB',
        applicablePlanIds: ['monthly', 'annual'],
        eligibleCycles: ['MONTHLY', 'ANNUAL'],
        combinableWithPromotions: false,
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'SONOVOS',
        customerEligibility: 'NEW_CUSTOMERS_ONLY',
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'SOEXISTENTES',
        customerEligibility: 'EXISTING_CUSTOMERS_ONLY',
      })
    );

    // Plano incompatível
    await expect(
      service.validateCouponForUser('u_new', { code: 'SOANUAL', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_PLAN_INCOMPATIBLE' });

    const okAnnual = await service.validateCouponForUser('u_new', {
      code: 'SOANUAL',
      planId: 'annual',
    });
    expect(okAnnual.valid).toBe(true);

    // Combinação com promoção embutida do plano anual (-R$ 120)
    await expect(
      service.validateCouponForUser('u_new', { code: 'SEMCOMB', planId: 'annual' })
    ).rejects.toMatchObject({ code: 'COUPON_NOT_COMBINABLE_WITH_PROMOTION' });

    const okMonthlyNoComb = await service.validateCouponForUser('u_new', {
      code: 'SEMCOMB',
      planId: 'monthly',
    });
    expect(okMonthlyNoComb.valid).toBe(true);

    // Novo cliente vs cliente existente
    await expect(
      service.validateCouponForUser('u_new', { code: 'SOEXISTENTES', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_EXISTING_CUSTOMERS_ONLY' });

    const okNew = await service.validateCouponForUser('u_new', {
      code: 'SONOVOS',
      planId: 'monthly',
    });
    expect(okNew.valid).toBe(true);

    // Simula cliente existente (já teve assinatura cancelada anteriormente)
    const nowIso = new Date().toISOString();
    await store.saveUserSubscription('u_existing', {
      id: 'subscription',
      userId: 'u_existing',
      asaasCustomerId: 'cus_old',
      asaasSubscriptionId: 'sub_old',
      planId: 'monthly',
      planName: 'Plano Mensal',
      monthlyValue: 39.9,
      totalCommitment: null,
      billingType: 'PIX',
      cycle: 'MONTHLY',
      maxPayments: null,
      paidCyclesCount: 2,
      status: 'canceled',
      contractedAt: nowIso,
      canceledAt: nowIso,
      termsAcceptedAt: nowIso,
      history: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await expect(
      service.validateCouponForUser('u_existing', { code: 'SONOVOS', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_NEW_CUSTOMERS_ONLY' });

    const okExisting = await service.validateCouponForUser('u_existing', {
      code: 'SOEXISTENTES',
      planId: 'monthly',
    });
    expect(okExisting.valid).toBe(true);

    // Bloqueio de empilhamento / múltiplos cupons
    await expect(
      service.validateCouponForUser('u_new', { code: 'SONOVOS,SEMCOMB', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_SINGLE_ONLY' });

    await expect(
      service.validateCouponForUser('u_new', {
        code: 'SONOVOS',
        couponCodes: ['SONOVOS', 'SEMCOMB'],
        planId: 'monthly',
      })
    ).rejects.toMatchObject({ code: 'COUPON_SINGLE_ONLY' });

    // Bloqueio de aplicação retroativa em assinatura ativa
    await store.saveUserSubscription('u_active', {
      id: 'subscription',
      userId: 'u_active',
      asaasCustomerId: 'cus_act',
      asaasSubscriptionId: 'sub_act',
      planId: 'monthly',
      planName: 'Plano Mensal',
      monthlyValue: 39.9,
      totalCommitment: null,
      billingType: 'PIX',
      cycle: 'MONTHLY',
      maxPayments: null,
      paidCyclesCount: 1,
      status: 'active',
      contractedAt: nowIso,
      accessUntil: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10),
      termsAcceptedAt: nowIso,
      history: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await expect(
      service.validateCouponForUser('u_active', { code: 'SEMCOMB', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_RETROACTIVE_NOT_ALLOWED' });
  });

  it('Controla limite total e por cliente com reserva atômica sob concorrência simultânea', async () => {
    const { store, service } = createServiceBundle();

    // Cupom com apenas 1 vaga total
    await store.saveCoupon(
      buildTestCoupon({
        code: 'ULTIMAVAGA',
        discountType: 'FIXED_AMOUNT',
        discountValue: 10,
        maxTotalUses: 1,
        maxUsesPerUser: 1,
      })
    );

    // Dois usuários disputando a última vaga simultaneamente
    const results = await Promise.allSettled([
      runCheckout(service, 'u_race_1', 'u1@teste.com', { couponCode: 'ULTIMAVAGA' }),
      runCheckout(service, 'u_race_2', 'u2@teste.com', { couponCode: 'ULTIMAVAGA' }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0].reason as BillingDomainError).code).toBe('COUPON_TOTAL_LIMIT_REACHED');

    // Agora testa limite por usuário (maxUsesPerUser = 1, maxTotalUses = 10)
    await store.saveCoupon(
      buildTestCoupon({
        code: 'UMPORCLIENTE',
        discountType: 'FIXED_AMOUNT',
        discountValue: 5,
        maxTotalUses: 10,
        maxUsesPerUser: 1,
      })
    );

    const firstSub = await runCheckout(service, 'u_limit_user', 'lim@teste.com', {
      couponCode: 'UMPORCLIENTE',
    });
    const payId = firstSub.payments[0].asaasPaymentId;
    const subId = firstSub.subscription?.asaasSubscriptionId || '';

    // Confirma pagamento do 1º uso via webhook
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_confirm_user_limit',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: payId,
          subscription: subId,
          customer: firstSub.subscription?.asaasCustomerId || '',
          status: 'CONFIRMED',
          value: 34.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });

    // Cancela assinatura para poder contratar novamente
    await service.cancelUserSubscription('u_limit_user', { mode: 'immediate_or_early' });

    // Mesmo usuário tentando reutilizar o cupom -> bloqueado por limite por cliente
    await expect(
      service.validateCouponForUser('u_limit_user', { code: 'UMPORCLIENTE', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_USER_LIMIT_REACHED' });

    // Outro usuário ainda consegue usar (maxTotalUses = 10)
    const otherOk = await service.validateCouponForUser('u_other_ok', {
      code: 'UMPORCLIENTE',
      planId: 'monthly',
    });
    expect(otherOk.valid).toBe(true);
  });

  it('Aplica duração FIRST_CYCLE, FOREVER e LIMITED_CYCLES (3 ciclos) na recorrência Asaas e preserva termos contratados', async () => {
    const { store, tracker, service } = createServiceBundle();

    await store.saveCoupon(
      buildTestCoupon({
        code: 'PRIMEIRO50',
        discountType: 'PERCENTAGE',
        discountValue: 50,
        durationType: 'FIRST_CYCLE',
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'SEMPRE10',
        discountType: 'FIXED_AMOUNT',
        discountValue: 10,
        durationType: 'FOREVER',
      })
    );
    await store.saveCoupon(
      buildTestCoupon({
        code: 'TRESCICLOS',
        discountType: 'FIXED_AMOUNT',
        discountValue: 10,
        durationType: 'LIMITED_CYCLES',
        durationCycles: 3,
      })
    );

    // 1) FIRST_CYCLE: cria 1ª cobrança com R$ 19,95 e agenda valor cheio (R$ 39,90) para o 2º ciclo
    const firstCycleSnap = await runCheckout(service, 'u_first', 'first@teste.com', {
      couponCode: 'PRIMEIRO50',
    });
    expect(firstCycleSnap.payments[0].value).toBe(19.95);
    expect(firstCycleSnap.subscription?.couponContract?.regularPriceRestoredInAsaas).toBe(true);
    expect(tracker.createdSubscriptions[0].value).toBe(19.95);
    expect(tracker.updatedSubscriptions).toContainEqual({
      id: firstCycleSnap.subscription?.asaasSubscriptionId,
      body: {
        value: COMMERCIAL_PLANS.monthly.monthlyPrice,
        updatePendingPayments: false,
      },
    });

    // 2) FOREVER: cria assinatura com R$ 29,90 e NÃO agenda restauração de preço
    const updatesBeforeForever = tracker.updatedSubscriptions.length;
    const foreverSnap = await runCheckout(service, 'u_forever', 'forever@teste.com', {
      couponCode: 'SEMPRE10',
    });
    expect(foreverSnap.payments[0].value).toBe(29.9);
    expect(foreverSnap.subscription?.couponContract?.regularPriceRestoredInAsaas).toBe(false);
    expect(tracker.updatedSubscriptions.length).toBe(updatesBeforeForever);

    // 3) LIMITED_CYCLES (3 ciclos): mantém desconto nos ciclos 1, 2 e 3 e restaura preço cheio ao confirmar o 3º ciclo
    const limitedSnap = await runCheckout(service, 'u_limited', 'limited@teste.com', {
      couponCode: 'TRESCICLOS',
    });
    const limSubId = limitedSnap.subscription?.asaasSubscriptionId || '';
    const limCustomerId = limitedSnap.subscription?.asaasCustomerId || '';
    const pay1Id = limitedSnap.payments[0].asaasPaymentId;

    // Altera e desativa o cupom depois da contratação para provar imutabilidade do contrato já firmado
    const savedCoupon = await store.getCouponByCode('TRESCICLOS');
    if (savedCoupon) {
      await store.saveCoupon({
        ...savedCoupon,
        active: false,
        discountValue: 1,
        durationCycles: 1,
      });
    }

    // Ciclo 1 pago -> ainda mantém desconto
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_lim_1',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: pay1Id,
          subscription: limSubId,
          customer: limCustomerId,
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });
    const subAfter1 = await store.getUserSubscription('u_limited');
    expect(subAfter1?.couponContract?.appliedCyclesCount).toBe(1);
    expect(subAfter1?.couponContract?.regularPriceRestoredInAsaas).toBe(false);
    expect(subAfter1?.couponContract?.discountValue).toBe(10); // preservado do contrato original
    expect(subAfter1?.couponContract?.durationCycles).toBe(3);

    // Ciclo 2 pago -> ainda mantém desconto
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_lim_2',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_lim_cycle_2',
          subscription: limSubId,
          customer: limCustomerId,
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2027-01-20',
          billingType: 'PIX',
        },
      },
    });
    const subAfter2 = await store.getUserSubscription('u_limited');
    expect(subAfter2?.couponContract?.appliedCyclesCount).toBe(2);
    expect(subAfter2?.couponContract?.regularPriceRestoredInAsaas).toBe(false);

    // Ciclo 3 pago -> restaura preço regular automaticamente no Asaas para o 4º ciclo em diante
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_lim_3',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_lim_cycle_3',
          subscription: limSubId,
          customer: limCustomerId,
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2027-02-20',
          billingType: 'PIX',
        },
      },
    });
    const subAfter3 = await store.getUserSubscription('u_limited');
    expect(subAfter3?.couponContract?.appliedCyclesCount).toBe(3);
    expect(subAfter3?.couponContract?.regularPriceRestoredInAsaas).toBe(true);
    expect(subAfter3?.monthlyValue).toBe(COMMERCIAL_PLANS.monthly.monthlyPrice);
    expect(tracker.updatedSubscriptions).toContainEqual({
      id: limSubId,
      body: {
        value: COMMERCIAL_PLANS.monthly.monthlyPrice,
        updatePendingPayments: false,
      },
    });
  });

  it('Trata pagamento pendente, aprovado, recusado, erro do Asaas, webhooks duplicados, expiração de reserva e retenção em cancelamento/estorno', async () => {
    const { store, tracker, service } = createServiceBundle();

    await store.saveCoupon(
      buildTestCoupon({
        code: 'FLUXO10',
        discountType: 'FIXED_AMOUNT',
        discountValue: 10,
        maxTotalUses: 1,
        maxUsesPerUser: 1,
      })
    );

    // 1) Falha na chamada do Asaas libera imediatamente a reserva temporária
    tracker.failNextSubscriptionCreate = true;
    await expect(
      runCheckout(service, 'u_fail_gw', 'failgw@teste.com', { couponCode: 'FLUXO10' })
    ).rejects.toThrow();
    const afterGwFailCounts = await store.getCouponUsageCounts('FLUXO10', 'u_fail_gw');
    expect(afterGwFailCounts.totalActiveReservations).toBe(0);
    expect(afterGwFailCounts.totalConfirmed).toBe(0);

    // 2) Pagamento pendente mantém acesso bloqueado e cupom em reserva temporária (não confirmado)
    const pendingSnap = await runCheckout(service, 'u_pending', 'pend@teste.com', {
      couponCode: 'FLUXO10',
    });
    expect(pendingSnap.access.hasPremiumAccess).toBe(false);
    const pendingCounts = await store.getCouponUsageCounts('FLUXO10', 'u_pending');
    expect(pendingCounts.totalActiveReservations).toBe(1);
    expect(pendingCounts.totalConfirmed).toBe(0);

    // 3) Pagamento recusado libera a reserva sem consumir o limite do cupom
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_refused_1',
        event: 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
        payment: {
          id: pendingSnap.payments[0].asaasPaymentId,
          subscription: pendingSnap.subscription?.asaasSubscriptionId || '',
          customer: pendingSnap.subscription?.asaasCustomerId || '',
          status: 'REFUSED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });
    const afterRefused = await service.getBillingSnapshot('u_pending');
    expect(afterRefused.access.hasPremiumAccess).toBe(false);
    const afterRefusedCounts = await store.getCouponUsageCounts('FLUXO10', 'u_pending');
    expect(afterRefusedCounts.totalActiveReservations).toBe(0);
    expect(afterRefusedCounts.totalConfirmed).toBe(0);

    // 4) Reserva temporária expirada é liberada automaticamente para outro cliente
    const expSnap = await runCheckout(service, 'u_expire_me', 'exp@teste.com', {
      couponCode: 'FLUXO10',
    });
    const activeReservations = await store.listCouponReservations('FLUXO10');
    const latestRes = activeReservations.find((r) => r.status === 'reserved');
    expect(latestRes).toBeDefined();
    // Avança o relógio além da janela de 72h da reserva pendente
    const afterTtlDate = new Date(Date.parse(latestRes!.expiresAt) + 5_000);
    const expiredReleased = await store.expireStaleCouponReservations(afterTtlDate);
    expect(expiredReleased).toBe(1);
    expect(expSnap.access.hasPremiumAccess).toBe(false);

    // 5) Novo cliente consegue usar a vaga liberada e confirmar via webhook (com deduplicação de webhook duplicado)
    const winnerSnap = await runCheckout(service, 'u_winner', 'win@teste.com', {
      couponCode: 'FLUXO10',
    });
    const winPayId = winnerSnap.payments[0].asaasPaymentId;
    const winSubId = winnerSnap.subscription?.asaasSubscriptionId || '';

    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_win_confirm_1',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: winPayId,
          subscription: winSubId,
          customer: winnerSnap.subscription?.asaasCustomerId || '',
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });
    // Webhook duplicado (mesmo evento + segundo evento RECEIVED do mesmo pagamento)
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_win_confirm_1',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: winPayId,
          subscription: winSubId,
          customer: winnerSnap.subscription?.asaasCustomerId || '',
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });
    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_win_received_2',
        event: 'PAYMENT_RECEIVED',
        payment: {
          id: winPayId,
          subscription: winSubId,
          customer: winnerSnap.subscription?.asaasCustomerId || '',
          status: 'RECEIVED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });

    const winnerSnapshotAfter = await service.getBillingSnapshot('u_winner');
    expect(winnerSnapshotAfter.access.hasPremiumAccess).toBe(true);
    const redemptions = await store.listCouponRedemptions('FLUXO10');
    expect(redemptions.length).toBe(1);
    expect(redemptions[0].status).toBe('confirmed');
    const countsAfterConfirm = await store.getCouponUsageCounts('FLUXO10', 'u_winner');
    expect(countsAfterConfirm.totalConfirmed).toBe(1);
    expect(countsAfterConfirm.totalActiveReservations).toBe(0);

    // 6) Cancelamento e estorno mantêm histórico e NÃO devolvem/reativam cota do cupom consumido
    await service.cancelUserSubscription('u_winner', { mode: 'immediate_or_early' });
    let retainedRedemptions = await store.listCouponRedemptions('FLUXO10');
    expect(retainedRedemptions[0].status).toBe('canceled_retained');

    await service.processWebhookEvent({
      providedToken: WEBHOOK_TOKEN,
      payload: {
        id: 'evt_win_refund',
        event: 'PAYMENT_REFUNDED',
        payment: {
          id: winPayId,
          subscription: winSubId,
          customer: winnerSnap.subscription?.asaasCustomerId || '',
          status: 'REFUNDED',
          value: 29.9,
          dueDate: '2026-12-20',
          billingType: 'PIX',
        },
      },
    });
    retainedRedemptions = await store.listCouponRedemptions('FLUXO10');
    expect(retainedRedemptions.length).toBe(1);
    expect(retainedRedemptions[0].status).toBe('refunded_retained');

    // Limite total=1 continua esgotado mesmo após cancelamento e estorno
    await expect(
      service.validateCouponForUser('u_latecomer', { code: 'FLUXO10', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_TOTAL_LIMIT_REACHED' });
  });

  it('Cupom de 100% (qualquer duração ou valor fixo que zere o preço) ativa o acesso sem criar cobrança no Asaas', async () => {
    const { store, service, tracker } = createServiceBundle();
    await store.saveCoupon(
      buildTestCoupon({
        code: 'GRATIS100',
        discountType: 'PERCENTAGE',
        discountValue: 100,
        durationType: 'FIRST_CYCLE',
      })
    );

    // Validação pura mostra 0 sem ficar negativo
    const evalZero = evaluateCouponEligibility({
      coupon: await store.getCouponByCode('GRATIS100'),
      normalizedCode: 'GRATIS100',
      planId: 'monthly',
      requestedBillingCycle: 'MONTHLY',
      totalUsedOrReserved: 0,
      userUsedOrReserved: 0,
      isExistingCustomer: false,
    });
    expect(evalZero.ok).toBe(true);
    if (evalZero.ok) {
      expect(evalZero.pricing.finalAmount).toBe(0);
    }

    // Checkout com cupom 100% ativa o período gratuito diretamente SEM criar nenhuma cobrança no Asaas
    const snap = await runCheckout(service, 'u_zero', 'zero@teste.com', { couponCode: 'GRATIS100' });
    expect(tracker.createdSubscriptions.length).toBe(0);
    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.monthlyValue).toBe(0);
    expect(snap.subscription?.asaasSubscriptionId).toBeNull();
    expect(snap.subscription?.accessUntil).not.toBeNull();
    expect(snap.payments.length).toBe(0);
    expect(snap.orders?.[0].status).toBe('confirmed');
    expect(snap.orders?.[0].finalAmount).toBe(0);
    expect(snap.orders?.[0].billingType).toBeNull();
    expect(snap.orders?.[0].asaasSubscriptionId).toBeNull();
    expect(snap.orders?.[0].asaasPaymentId).toBeNull();
  });

  it('Valida endpoints HTTP /api/billing/coupons/validate e /api/billing/subscribe ignorando adulteração de preço vinda do frontend', async () => {
    const store = new InMemoryBillingStore();
    const tracker = createCouponTestTracker();
    const env = {
      ASAAS_ENV: 'sandbox',
      ASAAS_API_KEY: '$aact_hmlg_http_coupon',
      ASAAS_WEBHOOK_TOKEN: 'whsec_http_coupon',
    };

    await store.saveCoupon(
      buildTestCoupon({
        code: 'HTTP20',
        discountType: 'PERCENTAGE',
        discountValue: 20,
        durationType: 'FIRST_CYCLE',
      })
    );

    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
      billingStore: store,
      billingEnv: env,
      fetchImpl: createMockAsaasFetch(tracker),
    });

    activeServer = app.listen(0);
    const port = (activeServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Sem autenticação -> 401
    const unauth = await httpRequest(baseUrl, '/api/billing/coupons/validate', {
      method: 'POST',
      body: { code: 'HTTP20', planId: 'monthly' },
    });
    expect(unauth.status).toBe(401);

    // Com autenticação -> 200 com valores calculados no servidor (39.90 * 20% = 7.98 -> 31.92)
    const validRes = await httpRequest(baseUrl, '/api/billing/coupons/validate', {
      method: 'POST',
      headers: { Authorization: 'Bearer fake_valid_token_for_mock_lookup' },
      body: { code: ' http20 ', planId: 'monthly' },
    });
    expect(validRes.status).toBe(200);
    expect(validRes.json.valid).toBe(true);
    expect(validRes.json.code).toBe('HTTP20');
    expect(validRes.json.originalAmount).toBe(39.9);
    expect(validRes.json.discountAmount).toBe(7.98);
    expect(validRes.json.finalAmount).toBe(31.92);

    // Tentativa de adulteração de preço/desconto no body do /api/billing/subscribe
    const tamperedSubscribe = await httpRequest(baseUrl, '/api/billing/subscribe', {
      method: 'POST',
      headers: { Authorization: 'Bearer fake_valid_token_for_mock_lookup' },
      body: {
        ...buildCheckoutPayload({ couponCode: 'HTTP20', email: 'cupom.http@teste.com.br' }),
        // Campos maliciosos forjados pelo frontend que devem ser 100% ignorados:
        value: 0.01,
        monthlyValue: 0.01,
        discountAmount: 39.89,
        finalAmount: 0.01,
      },
    });

    expect(tamperedSubscribe.status).toBe(201);
    // Asaas recebeu estritamente R$ 31,92 (calculado pelo backend), ignorando R$ 0,01 forjado!
    expect(tracker.createdSubscriptions.length).toBe(1);
    expect(tracker.createdSubscriptions[0].value).toBe(31.92);
    // E agendou restauração para R$ 39,90 a partir do 2º ciclo
    expect(tracker.updatedSubscriptions.length).toBe(1);
    expect(tracker.updatedSubscriptions[0].body).toEqual({
      value: 39.9,
      updatePendingPayments: false,
    });
  });

  it('Cupom SHARKCOELHO: semeia idempotentemente, aplica 100% (R$ 0,00) no mensal e anual, libera acesso sem Asaas/CPF/cartão e respeita limite de 1 uso por conta', async () => {
    const store = new InMemoryBillingStore();

    // Semeadura idempotente cria SHARKCOELHO quando ausente
    await ensureConfiguredCoupons(store);
    const seeded = await store.getCouponByCode('SHARKCOELHO');
    expect(seeded).not.toBeNull();
    expect(seeded?.code).toBe(SHARKCOELHO_COUPON.code);
    expect(seeded?.discountType).toBe('PERCENTAGE');
    expect(seeded?.discountValue).toBe(100);
    expect(seeded?.durationType).toBe('FOREVER');
    expect(seeded?.active).toBe(true);

    // Edição manual posterior não é sobrescrita por uma nova inicialização do servidor
    if (seeded) {
      await store.saveCoupon({ ...seeded, active: false });
    }
    await ensureConfiguredCoupons(store);
    expect((await store.getCouponByCode('SHARKCOELHO'))?.active).toBe(false);

    // Reativa para testar o fluxo completo de cortesia sem Asaas configurado
    if (seeded) {
      await store.saveCoupon({ ...seeded, active: true });
    }

    const unconfiguredAsaas = new AsaasClient(
      resolveAsaasConfig({ ASAAS_ENV: 'sandbox', ASAAS_API_KEY: '' })
    );
    const service = new BillingService(store, unconfiguredAsaas);

    // Aceita entrada em minúsculas ("sharkcoelho") tanto no plano mensal quanto no anual
    const monthlyCheck = await service.validateCouponForUser('u_shark', {
      code: 'sharkcoelho',
      planId: 'monthly',
    });
    expect(monthlyCheck.valid).toBe(true);
    expect(monthlyCheck.code).toBe('SHARKCOELHO');
    expect(monthlyCheck.discountType).toBe('PERCENTAGE');
    expect(monthlyCheck.discountValue).toBe(100);
    expect(monthlyCheck.finalAmount).toBe(0);
    expect(monthlyCheck.durationType).toBe('FOREVER');

    const annualCheck = await service.validateCouponForUser('u_shark', {
      code: '  SharkCoelho  ',
      planId: 'annual',
    });
    expect(annualCheck.valid).toBe(true);
    expect(annualCheck.code).toBe('SHARKCOELHO');
    expect(annualCheck.originalAmount).toBe(29.9);
    expect(annualCheck.discountAmount).toBe(29.9);
    expect(annualCheck.finalAmount).toBe(0);

    // Ativa assinatura anual gratuita sem credenciais Asaas, sem CPF/telefone e sem cartão
    const snap = await service.createSubscriptionCheckout(
      'u_shark',
      'shark@teste.com.br',
      'Shark Coelho',
      {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        couponCode: 'sharkcoelho',
        customer: {
          name: 'Shark Coelho',
          email: 'shark@teste.com.br',
          cpfCnpj: '',
          mobilePhone: '',
        },
      },
      '127.0.0.1'
    );

    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.planId).toBe('annual');
    expect(snap.subscription?.monthlyValue).toBe(0);
    expect(snap.subscription?.totalCommitment).toBe(0);
    expect(snap.subscription?.asaasSubscriptionId).toBeNull();
    expect(snap.subscription?.couponContract?.code).toBe('SHARKCOELHO');
    expect(snap.subscription?.couponContract?.redemptionStatus).toBe('confirmed');
    expect(snap.orders?.length).toBe(1);
    expect(snap.orders?.[0].status).toBe('confirmed');
    expect(snap.orders?.[0].finalAmount).toBe(0);

    const redemptions = await store.listCouponRedemptions('SHARKCOELHO');
    expect(redemptions.length).toBe(1);
    expect(redemptions[0].userId).toBe('u_shark');
    expect(redemptions[0].status).toBe('confirmed');

    // Cancelamento da assinatura anual gratuita funciona sem exigir multa contratual
    const canceledResult = await service.cancelUserSubscription('u_shark', {
      mode: 'immediate_or_early',
      reason: 'Teste de cancelamento',
    });
    expect(canceledResult.snapshot.subscription?.status).toBe('canceled');

    // Limite de 1 utilização por usuário impede reuso pela mesma conta
    await expect(
      service.validateCouponForUser('u_shark', { code: 'sharkcoelho', planId: 'monthly' })
    ).rejects.toMatchObject({ code: 'COUPON_USER_LIMIT_REACHED' });

    // Outro usuário ainda consegue usar (maxTotalUses: null)
    const otherUserCheck = await service.validateCouponForUser('u_shark_2', {
      code: 'sharkcoelho',
      planId: 'monthly',
    });
    expect(otherUserCheck.valid).toBe(true);
    expect(otherUserCheck.finalAmount).toBe(0);
  });
});
