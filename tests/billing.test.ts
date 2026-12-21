import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createServerApp } from '../server';
import {
  ASAAS_PRODUCTION_BASE_URL,
  ASAAS_SANDBOX_BASE_URL,
  AsaasClient,
  resolveAsaasConfig,
} from '../server/asaasClient';
import { BillingDomainError, BillingService, evaluatePremiumAccess } from '../server/billingService';
import {
  FirestoreAdminBillingStore,
  InMemoryBillingStore,
  sanitizeForFirestore,
} from '../server/billingStore';
import {
  ANNUAL_VS_MONTHLY_COMPARISON,
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
  isPaymentMethodAllowedForPlan,
} from '../src/config/billing';
import {
  detectCardBrand,
  isCardExpiryValid,
  isValidCep,
  isValidCnpj,
  isValidCpf,
  isValidCpfCnpj,
  isValidCvv,
  isValidLuhnCardNumber,
  isValidPhone,
} from '../src/utils/billingValidation';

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

function generateValidCnpj(seed12 = '112223330001'): string {
  const base = seed12.split('').map(Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const s1 = base.reduce((acc, n, i) => acc + n * w1[i], 0) % 11;
  const d1 = s1 < 2 ? 0 : 11 - s1;
  const full13 = [...base, d1];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const s2 = full13.reduce((acc, n, i) => acc + n * w2[i], 0) % 11;
  const d2 = s2 < 2 ? 0 : 11 - s2;
  return [...full13, d2].join('');
}

const VALID_CPF = generateValidCpf();
const VALID_CNPJ = generateValidCnpj();
// Número de cartão válido pelo algoritmo de Luhn (fictício para testes unitários, nunca real)
const TEST_LUHN_CARD = '4111111111111111';

interface MockAsaasTracker {
  createdSubscriptions: Array<Record<string, unknown>>;
  canceledSubscriptions: string[];
  tokenizedPayloads: Array<Record<string, unknown>>;
  paymentStatusOverride: string;
  requestedUrls?: Array<{ url: string; headers: Record<string, string> }>;
}

function createMockAsaasFetch(tracker: MockAsaasTracker): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
    const reqHeaders = (init?.headers || {}) as Record<string, string>;
    if (!url.includes('identitytoolkit.googleapis.com')) {
      tracker.requestedUrls?.push({ url, headers: reqHeaders });
    }

    // Firebase Identity Toolkit (para testes HTTP do servidor)
    if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
      return new Response(
        JSON.stringify({
          users: [
            {
              localId: 'usr_billing_test',
              email: 'assinante@teste.com.br',
              displayName: 'Maria Assinante',
              emailVerified: true,
              lastLoginAt: String(Date.now()),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Asaas Customers
    if (url.includes('/customers?') && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/customers') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'cus_test_001',
          name: parsedBody?.name,
          email: parsedBody?.email,
          cpfCnpj: parsedBody?.cpfCnpj,
          externalReference: parsedBody?.externalReference,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Asaas Credit Card Tokenization
    if (url.endsWith('/creditCard/tokenizeCreditCard') && method === 'POST') {
      tracker.tokenizedPayloads.push(parsedBody || {});
      return new Response(
        JSON.stringify({
          creditCardNumber: '1111',
          creditCardBrand: 'VISA',
          creditCardToken: 'tok_cc_test_999',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Asaas Subscriptions
    if (url.endsWith('/subscriptions') && method === 'POST') {
      tracker.createdSubscriptions.push(parsedBody || {});
      return new Response(
        JSON.stringify({
          id: 'sub_test_001',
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

    if (url.match(/\/subscriptions\/[^/]+$/) && method === 'GET') {
      return new Response(
        JSON.stringify({
          id: 'sub_test_001',
          customer: 'cus_test_001',
          billingType: 'PIX',
          value: 39.9,
          nextDueDate: '2026-12-16',
          cycle: 'MONTHLY',
          status: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.match(/\/subscriptions\/[^/]+\/payments/) && method === 'GET') {
      const subPayload = tracker.createdSubscriptions[tracker.createdSubscriptions.length - 1];
      const billingType = String(subPayload?.billingType || 'PIX');
      const value = Number(subPayload?.value || 39.9);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'pay_test_001',
              customer: 'cus_test_001',
              subscription: 'sub_test_001',
              value,
              billingType,
              status: tracker.paymentStatusOverride,
              dueDate: '2026-11-16',
              invoiceUrl: 'https://sandbox.asaas.com/i/pay_test_001',
              bankSlipUrl: billingType === 'BOLETO' ? 'https://sandbox.asaas.com/b/pay_test_001' : null,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.match(/\/subscriptions\/[^/]+$/) && method === 'DELETE') {
      const id = url.split('/').pop() || '';
      tracker.canceledSubscriptions.push(id);
      return new Response(JSON.stringify({ deleted: true, id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Pix QR Code
    if (url.endsWith('/pixQrCode') && method === 'GET') {
      return new Response(
        JSON.stringify({
          encodedImage: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          payload: '00020126580014BR.GOV.BCB.PIX0136test-pix-copia-e-cola',
          expirationDate: '2026-11-17 23:59:59',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Boleto identification field
    if (url.endsWith('/identificationField') && method === 'GET') {
      return new Response(
        JSON.stringify({
          identificationField: '46191.11009 00000.000000 00000.000000 1 99990000003990',
          barCode: '46191999900000039901110000000000000000000000',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: 'Unhandled mock URL' }), { status: 404 });
  };
}

describe('Sistema de Assinaturas, Checkout Próprio e Integração Asaas (IPCA-Casa)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T15:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('Preserva regras comerciais imutáveis do Plano Mensal e Plano Anual (12 meses)', () => {
    expect(OVERDUE_GRACE_PERIOD_DAYS).toBe(5);

    expect(COMMERCIAL_PLANS.monthly.monthlyPrice).toBe(39.9);
    expect(COMMERCIAL_PLANS.monthly.cycle).toBe('MONTHLY');
    expect(COMMERCIAL_PLANS.monthly.maxPayments).toBeNull();
    expect(COMMERCIAL_PLANS.monthly.allowedBillingTypes).toEqual(['PIX', 'CREDIT_CARD', 'BOLETO']);

    expect(COMMERCIAL_PLANS.annual.monthlyPrice).toBe(29.9);
    expect(COMMERCIAL_PLANS.annual.cycle).toBe('MONTHLY');
    expect(COMMERCIAL_PLANS.annual.maxPayments).toBe(12);
    expect(COMMERCIAL_PLANS.annual.totalCommitment).toBe(358.8);
    expect(COMMERCIAL_PLANS.annual.annualSavingsVsMonthly).toBe(120);
    expect(COMMERCIAL_PLANS.annual.allowedBillingTypes).toEqual(['CREDIT_CARD', 'PIX']);
    expect(isPaymentMethodAllowedForPlan('annual', 'BOLETO')).toBe(false);
    expect(isPaymentMethodAllowedForPlan('monthly', 'BOLETO')).toBe(true);
    expect(COMMERCIAL_PLANS.annual.debitCardSupportedNote).toContain('Cartão de débito não está habilitado');
    expect(ANNUAL_VS_MONTHLY_COMPARISON.find((c) => c.highlight)?.amount).toBe(120);
  });

  it('Valida CPF, CNPJ, telefone, CEP, cartão (Luhn), validade e CVV corretamente', () => {
    expect(isValidCpf(VALID_CPF)).toBe(true);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCpfCnpj(VALID_CPF)).toBe(true);
    expect(isValidCpfCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCpfCnpj('123')).toBe(false);

    expect(isValidPhone('(11) 98765-4321')).toBe(true);
    expect(isValidPhone('119876')).toBe(false);
    expect(isValidCep('01310-100')).toBe(true);
    expect(isValidCep('0131')).toBe(false);

    expect(isValidLuhnCardNumber(TEST_LUHN_CARD)).toBe(true);
    expect(isValidLuhnCardNumber('4111111111111112')).toBe(false);
    expect(detectCardBrand(TEST_LUHN_CARD)).toBe('Visa');
    expect(isCardExpiryValid('12/29')).toBe(true);
    expect(isCardExpiryValid('01/20')).toBe(false);
    expect(isValidCvv('123')).toBe(true);
    expect(isValidCvv('12')).toBe(false);
  });

  describe('BillingService — fluxos de assinatura, webhooks, idempotência e cancelamento', () => {
    let store: InMemoryBillingStore;
    let tracker: MockAsaasTracker;
    let service: BillingService;

    const testEnv: NodeJS.ProcessEnv = {
      ASAAS_API_KEY: '$aact_sandbox_test_key',
      ASAAS_ENV: 'sandbox',
      ASAAS_WEBHOOK_TOKEN: 'whsec_super_secret_token',
    };

    beforeEach(() => {
      store = new InMemoryBillingStore();
      tracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      };
      const asaas = new AsaasClient(resolveAsaasConfig(testEnv), createMockAsaasFetch(tracker));
      service = new BillingService(store, asaas, testEnv);
    });

    it('Cria Plano Mensal via Pix com preço resolvido no servidor e só libera acesso após webhook oficial', async () => {
      const snapshot = await service.createSubscriptionCheckout(
        'uid_pix_1',
        'joao@teste.com',
        'João Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'João Teste',
            email: 'joao@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11999998888',
          },
        },
        '187.10.20.30'
      );

      expect(tracker.createdSubscriptions[0].value).toBe(39.9);
      expect(tracker.createdSubscriptions[0].cycle).toBe('MONTHLY');
      expect(tracker.createdSubscriptions[0].maxPayments).toBeUndefined();
      expect(snapshot.subscription?.status).toBe('pending_payment');
      expect(snapshot.access.hasPremiumAccess).toBe(false);
      expect(snapshot.payments[0]?.pixPayload).toContain('BR.GOV.BCB.PIX');
      expect(snapshot.payments[0]?.pixEncodedImage).toBeTruthy();

      // Webhook de confirmação libera acesso Premium
      const webhookRes = await service.processWebhookEvent({
        providedToken: 'whsec_super_secret_token',
        payload: {
          id: 'evt_confirm_1',
          event: 'PAYMENT_CONFIRMED',
          payment: {
            id: 'pay_test_001',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'CONFIRMED',
            dueDate: '2026-11-16',
            confirmedDate: '2026-11-16',
          },
        },
      });
      expect(webhookRes.ok).toBe(true);

      const afterWebhook = await service.getBillingSnapshot('uid_pix_1');
      expect(afterWebhook.subscription?.status).toBe('active');
      expect(afterWebhook.subscription?.paidCyclesCount).toBe(1);
      expect(afterWebhook.access.hasPremiumAccess).toBe(true);

      // Idempotência: mesmo event.id não é reprocessado
      const dupRes = await service.processWebhookEvent({
        providedToken: 'whsec_super_secret_token',
        payload: {
          id: 'evt_confirm_1',
          event: 'PAYMENT_CONFIRMED',
          payment: {
            id: 'pay_test_001',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'CONFIRMED',
            dueDate: '2026-11-16',
          },
        },
      });
      expect(dupRes.duplicate).toBe(true);
    });

    it('Bloqueia BOLETO no Plano Anual, cria 12 mensalidades de R$ 29,90 no Cartão via tokenização e nunca persiste PAN/CVV', async () => {
      await expect(
        service.createSubscriptionCheckout(
          'uid_annual_1',
          'ana@teste.com',
          'Ana Anual',
          {
            planId: 'annual',
            billingType: 'BOLETO',
            acceptedContractTerms: true,
            customer: {
              name: 'Ana Anual',
              email: 'ana@teste.com',
              cpfCnpj: VALID_CPF,
              mobilePhone: '11988887777',
              postalCode: '01310100',
              addressNumber: '100',
            },
          },
          '127.0.0.1'
        )
      ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_NOT_ALLOWED' });

      tracker.paymentStatusOverride = 'CONFIRMED';
      const cardSnap = await service.createSubscriptionCheckout(
        'uid_annual_1',
        'ana@teste.com',
        'Ana Anual',
        {
          planId: 'annual',
          billingType: 'CREDIT_CARD',
          acceptedContractTerms: true,
          customer: {
            name: 'Ana Anual',
            email: 'ana@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11988887777',
            postalCode: '01310-100',
            addressNumber: '100',
          },
          card: {
            holderName: 'ANA ANUAL',
            number: TEST_LUHN_CARD,
            expiry: '12/29',
            ccv: '742',
          },
        },
        '127.0.0.1'
      );

      expect(tracker.createdSubscriptions[0].value).toBe(29.9);
      expect(tracker.createdSubscriptions[0].cycle).toBe('MONTHLY');
      expect(tracker.createdSubscriptions[0].maxPayments).toBe(12);
      expect(tracker.createdSubscriptions[0].creditCardToken).toBe('tok_cc_test_999');
      expect(cardSnap.subscription?.cardBrand).toBe('VISA');
      expect(cardSnap.subscription?.cardLast4).toBe('1111');
      expect(cardSnap.access.hasPremiumAccess).toBe(true);

      // Garante que nenhum dado sensível do cartão foi gravado no BillingStore
      const storedSub = await store.getUserSubscription('uid_annual_1');
      const rawStored = JSON.stringify(storedSub);
      expect(rawStored).not.toContain(TEST_LUHN_CARD);
      expect(rawStored).not.toContain('742');
      expect((storedSub as unknown as Record<string, unknown>)?.ccv).toBeUndefined();
      expect((storedSub as unknown as Record<string, unknown>)?.creditCardToken).toBeUndefined();
    });

    it('Aplica tolerância exata de 5 dias corridos para inadimplência e suspende no 6º dia', async () => {
      tracker.paymentStatusOverride = 'CONFIRMED';
      await service.createSubscriptionCheckout(
        'uid_grace_1',
        'carlos@teste.com',
        'Carlos Grace',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Carlos Grace',
            email: 'carlos@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11977776666',
          },
        },
        '127.0.0.1'
      );

      // 2º ciclo vence em 2026-11-16 e fica OVERDUE
      await service.processWebhookEvent({
        providedToken: 'whsec_super_secret_token',
        payload: {
          id: 'evt_overdue_cycle2',
          event: 'PAYMENT_OVERDUE',
          payment: {
            id: 'pay_cycle_2',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'OVERDUE',
            dueDate: '2026-11-16',
          },
        },
      });

      // Dia +3 (dentro dos 5 dias corridos até 2026-11-21 23:59:59Z) -> acesso liberado em carência
      vi.setSystemTime(new Date('2026-11-19T12:00:00.000Z'));
      const duringGrace = await service.getBillingSnapshot('uid_grace_1');
      expect(duringGrace.subscription?.status).toBe('past_due_grace');
      expect(duringGrace.access.hasPremiumAccess).toBe(true);
      expect(duringGrace.access.inGracePeriod).toBe(true);
      expect(duringGrace.access.daysRemainingInGrace).toBe(3);

      // Dia +6 (2026-11-22) -> suspenso automaticamente
      vi.setSystemTime(new Date('2026-11-22T01:00:00.000Z'));
      const afterGrace = await service.getBillingSnapshot('uid_grace_1');
      expect(afterGrace.subscription?.status).toBe('suspended');
      expect(afterGrace.access.hasPremiumAccess).toBe(false);
    });

    it('Revoga acesso imediatamente em PAYMENT_REFUNDED e encerra Plano Anual ao completar 12 ciclos pagos', async () => {
      tracker.paymentStatusOverride = 'CONFIRMED';
      await service.createSubscriptionCheckout(
        'uid_refund_1',
        'paula@teste.com',
        'Paula Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Paula Teste',
            email: 'paula@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11966665555',
          },
        },
        '127.0.0.1'
      );

      await service.processWebhookEvent({
        providedToken: 'whsec_super_secret_token',
        payload: {
          id: 'evt_refund_1',
          event: 'PAYMENT_REFUNDED',
          payment: {
            id: 'pay_test_001',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'REFUNDED',
            dueDate: '2026-11-16',
          },
        },
      });
      const refundedSnap = await service.getBillingSnapshot('uid_refund_1');
      expect(refundedSnap.subscription?.status).toBe('refunded');
      expect(refundedSnap.access.hasPremiumAccess).toBe(false);

      // Plano Anual completando 12 ciclos pagos
      await service.createSubscriptionCheckout(
        'uid_annual_12',
        'anual12@teste.com',
        'Anual 12',
        {
          planId: 'annual',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Anual 12',
            email: 'anual12@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11966665544',
          },
        },
        '127.0.0.1'
      );

      for (let cycle = 2; cycle <= 12; cycle++) {
        const monthStr = String(((cycle - 1) % 12) + 1).padStart(2, '0');
        await service.processWebhookEvent({
          providedToken: 'whsec_super_secret_token',
          payload: {
            id: `evt_annual_cycle_${cycle}`,
            event: 'PAYMENT_RECEIVED',
            payment: {
              id: `pay_annual_${cycle}`,
              customer: 'cus_test_001',
              subscription: 'sub_test_001',
              value: 29.9,
              billingType: 'PIX',
              status: 'RECEIVED',
              dueDate: `2027-${monthStr}-16`,
            },
          },
        });
      }

      const annual12 = await service.getBillingSnapshot('uid_annual_12');
      expect(annual12.subscription?.paidCyclesCount).toBe(12);
      expect(annual12.subscription?.status).toBe('completed_annual');
      expect(evaluatePremiumAccess(annual12.subscription, annual12.payments).status).toBe(
        'completed_annual'
      );
    });

    it('Rejeita webhook com token inválido (401) ou ausente na configuração (503)', async () => {
      await expect(
        service.processWebhookEvent({
          providedToken: 'token_errado',
          payload: { id: 'evt_bad', event: 'PAYMENT_CONFIRMED' },
        })
      ).rejects.toMatchObject({ code: 'WEBHOOK_UNAUTHORIZED', statusCode: 401 });

      const unconfiguredService = new BillingService(
        store,
        new AsaasClient(resolveAsaasConfig({ ASAAS_API_KEY: '$aact_x' }), createMockAsaasFetch(tracker)),
        { ASAAS_API_KEY: '$aact_x' }
      );
      await expect(
        unconfiguredService.processWebhookEvent({
          providedToken: 'qualquer',
          payload: { id: 'evt_unconf', event: 'PAYMENT_CONFIRMED' },
        })
      ).rejects.toMatchObject({ code: 'WEBHOOK_TOKEN_MISSING', statusCode: 503 });
    });

    it('Trata cancelamento mensal gratuito e regra de cancelamento antecipado com multa no Plano Anual', async () => {
      tracker.paymentStatusOverride = 'CONFIRMED';
      // 1) Mensal sem multa
      await service.createSubscriptionCheckout(
        'uid_cancel_m',
        'mensal@teste.com',
        'Mensal Cancel',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Mensal Cancel',
            email: 'mensal@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11955554444',
          },
        },
        '127.0.0.1'
      );

      const mRes = await service.cancelUserSubscription('uid_cancel_m', {
        mode: 'immediate_or_early',
      });
      expect(mRes.snapshot.subscription?.status).toBe('canceled');
      expect(tracker.canceledSubscriptions).toContain('sub_test_001');
      // Mantém acesso até fim do ciclo já pago
      expect(mRes.snapshot.access.hasPremiumAccess).toBe(true);

      // 2) Anual: end_of_term sem multa
      await service.createSubscriptionCheckout(
        'uid_cancel_a',
        'anual@teste.com',
        'Anual Cancel',
        {
          planId: 'annual',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Anual Cancel',
            email: 'anual@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11955553333',
          },
        },
        '127.0.0.1'
      );

      const endOptOut = await service.cancelUserSubscription('uid_cancel_a', {
        mode: 'end_of_term',
      });
      expect(endOptOut.snapshot.subscription?.cancelAtPeriodEnd).toBe(true);
      expect(endOptOut.snapshot.subscription?.status).toBe('active');

      // 3) Anual: rescisão antecipada sem percentual parametrizado retorna 409 sem inventar multa
      let caughtPolicy: BillingDomainError | null = null;
      try {
        await service.cancelUserSubscription('uid_cancel_a', {
          mode: 'immediate_or_early',
        });
      } catch (err) {
        caughtPolicy = err as BillingDomainError;
      }
      expect(caughtPolicy?.statusCode).toBe(409);
      expect(caughtPolicy?.code).toBe('EARLY_CANCELLATION_POLICY_PENDING');

      // 4) Anual: com percentual configurado (20%), exige confirmação e depois cancela no Asaas
      const serviceWithFee = new BillingService(
        store,
        new AsaasClient(resolveAsaasConfig(testEnv), createMockAsaasFetch(tracker)),
        { ...testEnv, ANNUAL_EARLY_CANCELLATION_FEE_PERCENT: '20' }
      );
      await expect(
        serviceWithFee.cancelUserSubscription('uid_cancel_a', {
          mode: 'immediate_or_early',
          confirmEarlyPenalty: false,
        })
      ).rejects.toMatchObject({ code: 'EARLY_CANCELLATION_CONFIRMATION_REQUIRED', statusCode: 400 });

      const earlyCanceled = await serviceWithFee.cancelUserSubscription('uid_cancel_a', {
        mode: 'immediate_or_early',
        confirmEarlyPenalty: true,
      });
      expect(earlyCanceled.snapshot.subscription?.status).toBe('canceled');
      expect(earlyCanceled.snapshot.subscription?.earlyCancellationFeePercentConfigured).toBe(20);
    });
  });

  describe('Endpoints HTTP Express (/api/billing/* e /api/webhooks/asaas)', () => {
    let server: http.Server;
    let baseUrl: string;
    let tracker: MockAsaasTracker;
    let store: InMemoryBillingStore;

    beforeEach(async () => {
      store = new InMemoryBillingStore();
      tracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      };
      const billingEnv: NodeJS.ProcessEnv = {
        ASAAS_API_KEY: '$aact_sandbox_http',
        ASAAS_ENV: 'sandbox',
        ASAAS_WEBHOOK_TOKEN: 'whsec_http_token',
        ANNUAL_EARLY_CANCELLATION_FEE_PERCENT: '30',
      };

      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        fetchImpl: createMockAsaasFetch(tracker),
        billingStore: store,
        billingEnv,
      });

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('Expõe catálogo /api/billing/plans, /api/billing/health e protege /api/billing/me (401)', async () => {
      const plansRes = await fetch(`${baseUrl}/api/billing/plans`);
      expect(plansRes.status).toBe(200);
      const plansBody = (await plansRes.json()) as { plans: Array<{ id: string; monthlyPrice: number }> };
      expect(plansBody.plans.find((p) => p.id === 'monthly')?.monthlyPrice).toBe(39.9);
      expect(plansBody.plans.find((p) => p.id === 'annual')?.monthlyPrice).toBe(29.9);

      const healthRes = await fetch(`${baseUrl}/api/billing/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        configured: boolean;
        environment: string;
        webhookTokenConfigured: boolean;
        annualEarlyCancellationFeePercentConfigured: boolean;
      };
      expect(healthBody.configured).toBe(true);
      expect(healthBody.environment).toBe('sandbox');
      expect(healthBody.webhookTokenConfigured).toBe(true);
      expect(healthBody.annualEarlyCancellationFeePercentConfigured).toBe(true);

      const unauthMe = await fetch(`${baseUrl}/api/billing/me`);
      expect(unauthMe.status).toBe(401);
    });

    it('Executa ciclo completo HTTP: subscribe Pix -> reconcilia/webhook -> cancelamento', async () => {
      // 1) Subscribe ignorando qualquer tentativa de tampering de preço no body
      const subRes = await fetch(`${baseUrl}/api/billing/subscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer mock_firebase_id_token',
        },
        body: JSON.stringify({
          planId: 'monthly',
          billingType: 'PIX',
          value: 0.01,
          acceptedContractTerms: true,
          customer: {
            name: 'Maria Assinante',
            email: 'assinante@teste.com.br',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11987654321',
          },
        }),
      });
      expect(subRes.status).toBe(201);
      const subSnap = (await subRes.json()) as {
        subscription: { monthlyValue: number; status: string };
        access: { hasPremiumAccess: boolean };
      };
      expect(subSnap.subscription.monthlyValue).toBe(39.9);
      expect(subSnap.access.hasPremiumAccess).toBe(false);

      // 2) Webhook com token errado -> 401
      const badWh = await fetch(`${baseUrl}/api/webhooks/asaas`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'asaas-access-token': 'wrong',
        },
        body: JSON.stringify({ id: 'evt_http_1', event: 'PAYMENT_RECEIVED' }),
      });
      expect(badWh.status).toBe(401);

      // 3) Reconcile após Asaas confirmar pagamento
      tracker.paymentStatusOverride = 'RECEIVED';
      const recRes = await fetch(`${baseUrl}/api/billing/reconcile`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer mock_firebase_id_token',
        },
      });
      expect(recRes.status).toBe(200);
      const recBody = (await recRes.json()) as {
        subscription: { status: string };
        access: { hasPremiumAccess: boolean };
      };
      expect(recBody.subscription.status).toBe('active');
      expect(recBody.access.hasPremiumAccess).toBe(true);

      // 4) Cancelamento
      const cancelRes = await fetch(`${baseUrl}/api/billing/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer mock_firebase_id_token',
        },
        body: JSON.stringify({ mode: 'immediate_or_early' }),
      });
      expect(cancelRes.status).toBe(200);
      const cancelBody = (await cancelRes.json()) as {
        snapshot: { subscription: { status: string } };
      };
      expect(cancelBody.snapshot.subscription.status).toBe('canceled');
    });
  });

  describe('Separação Sandbox vs Produção, Headers Oficiais Asaas e Ausência de Credenciais', () => {
    it('Resolve URL oficial por ambiente, remove aspas acidentais e bloqueia conflito de chave/ambiente', async () => {
      // Sandbox padrão
      const sbCfg = resolveAsaasConfig({
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '"$aact_hmlg_sandbox_fake_prefix"',
        ASAAS_WEBHOOK_TOKEN: 'whsec_sb',
      });
      expect(sbCfg.environment).toBe('sandbox');
      expect(sbCfg.baseUrl).toBe(ASAAS_SANDBOX_BASE_URL);
      expect(sbCfg.keyEnvironment).toBe('sandbox');
      expect(sbCfg.apiKey).toBe('$aact_hmlg_sandbox_fake_prefix');
      expect(sbCfg.configurationError).toBeNull();

      // Produção explícita
      const prodCfg = resolveAsaasConfig({
        ASAAS_ENV: 'production',
        ASAAS_API_KEY: '$aact_prod_fake_prefix',
        ASAAS_WEBHOOK_TOKEN: 'whsec_prod',
      });
      expect(prodCfg.environment).toBe('production');
      expect(prodCfg.baseUrl).toBe(ASAAS_PRODUCTION_BASE_URL);
      expect(prodCfg.keyEnvironment).toBe('production');
      expect(prodCfg.configurationError).toBeNull();

      // Chave de produção ($aact_prod_...) com ASAAS_ENV=sandbox -> bloqueado com erro claro
      const mismatchProdInSb = resolveAsaasConfig({
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '$aact_prod_should_block',
      });
      expect(mismatchProdInSb.configurationError).toContain('Chave de API Asaas de Produção');
      const blockedClient = new AsaasClient(mismatchProdInSb, createMockAsaasFetch({
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      }));
      expect(blockedClient.isConfigured()).toBe(false);
      await expect(blockedClient.verifyConnectivity()).resolves.toMatchObject({
        connected: false,
        environment: 'sandbox',
      });

      // Chave Sandbox ($aact_hmlg_...) com ASAAS_ENV=production -> bloqueado
      const mismatchSbInProd = resolveAsaasConfig({
        ASAAS_ENV: 'production',
        ASAAS_API_KEY: '$aact_hmlg_should_block',
      });
      expect(mismatchSbInProd.configurationError).toContain('Chave de API Asaas de Sandbox');

      // Conflito ASAAS_ENV vs ASAAS_BASE_URL -> bloqueado
      const urlMismatch = resolveAsaasConfig({
        ASAAS_ENV: 'production',
        ASAAS_BASE_URL: ASAAS_SANDBOX_BASE_URL,
        ASAAS_API_KEY: '$aact_prod_ok',
      });
      expect(urlMismatch.configurationError).toContain('Conflito de configuração');

      // Wallet ID válido (UUID) e inválido
      const validWallet = resolveAsaasConfig({
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '$aact_hmlg_ok',
        ASAAS_WALLET_ID: '11111111-2222-3333-4444-555555555555',
      });
      expect(validWallet.walletId).toBe('11111111-2222-3333-4444-555555555555');
      expect(validWallet.configurationError).toBeNull();

      const invalidWallet = resolveAsaasConfig({
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '$aact_hmlg_ok',
        ASAAS_WALLET_ID: 'wallet-invalida',
      });
      expect(invalidWallet.configurationError).toContain('ASAAS_WALLET_ID');
    });

    it('Envia headers oficiais access_token e User-Agent nas requisições ao Sandbox', async () => {
      const tracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
        requestedUrls: [],
      };
      const cfg = resolveAsaasConfig({
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '$aact_hmlg_test_token',
      });
      const client = new AsaasClient(cfg, createMockAsaasFetch(tracker));
      const check = await client.verifyConnectivity();
      expect(check.connected).toBe(true);
      expect(check.baseUrl).toBe('https://api-sandbox.asaas.com/v3');
      expect(tracker.requestedUrls?.[0]?.url).toBe(
        'https://api-sandbox.asaas.com/v3/customers?limit=1'
      );
      expect(tracker.requestedUrls?.[0]?.headers.access_token).toBe('$aact_hmlg_test_token');
      expect(tracker.requestedUrls?.[0]?.headers['User-Agent']).toBe('IPCA-Casa/1.0');
    });

    it('Mantém servidor e rotas públicas operacionais sem credenciais e bloqueia subscribe com 503 sem liberar Premium', async () => {
      const tracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      };
      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        fetchImpl: createMockAsaasFetch(tracker),
        billingStore: new InMemoryBillingStore(),
        billingEnv: { ASAAS_ENV: 'sandbox' },
      });

      let srv!: http.Server;
      let url = '';
      await new Promise<void>((resolve) => {
        srv = app.listen(0, '127.0.0.1', () => {
          const addr = srv.address() as AddressInfo;
          url = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });

      try {
        // Rotas públicas e catálogo seguem funcionando normalmente
        const plansRes = await fetch(`${url}/api/billing/plans`);
        expect(plansRes.status).toBe(200);

        const healthRes = await fetch(`${url}/api/billing/health`);
        expect(healthRes.status).toBe(200);
        const healthBody = (await healthRes.json()) as {
          configured: boolean;
          hasApiKey: boolean;
          webhookTokenConfigured: boolean;
          configurationError: string | null;
        };
        expect(healthBody.configured).toBe(false);
        expect(healthBody.hasApiKey).toBe(false);
        expect(healthBody.webhookTokenConfigured).toBe(false);
        expect(healthBody.configurationError).toBeNull();

        // /api/billing/me continua respondendo normalmente sem assinatura
        const meRes = await fetch(`${url}/api/billing/me`, {
          headers: { Authorization: 'Bearer mock_firebase_id_token' },
        });
        expect(meRes.status).toBe(200);
        const meBody = (await meRes.json()) as { access: { hasPremiumAccess: boolean } };
        expect(meBody.access.hasPremiumAccess).toBe(false);

        // /api/billing/subscribe retorna 503 claro sem criar assinatura ou liberar acesso
        const subRes = await fetch(`${url}/api/billing/subscribe`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer mock_firebase_id_token',
          },
          body: JSON.stringify({
            planId: 'monthly',
            billingType: 'PIX',
            acceptedContractTerms: true,
            customer: {
              name: 'Sem Credencial',
              email: 'sem@teste.com',
              cpfCnpj: VALID_CPF,
              mobilePhone: '11999998888',
            },
          }),
        });
        expect(subRes.status).toBe(503);
        const subErr = (await subRes.json()) as { code: string; error: string };
        expect(subErr.code).toBe('ASAAS_NOT_CONFIGURED');
        expect(subErr.error).toContain('ASAAS_API_KEY');
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });
  });

  describe('Auditoria de Robustez: Eventos Asaas v3, Rollback de Webhook, Isolamento, Expiração e Vercel Serverless', () => {
    const testEnv: NodeJS.ProcessEnv = {
      ASAAS_API_KEY: '$aact_hmlg_audit_key',
      ASAAS_ENV: 'sandbox',
      ASAAS_WEBHOOK_TOKEN: 'whsec_audit_secret',
    };

    it('Remove propriedades undefined recursivamente antes de gravar no Firestore (sanitizeForFirestore)', () => {
      const dirty = {
        id: 'pay_1',
        asaasSubscriptionId: undefined,
        nested: { a: 1, b: undefined, c: null },
        arr: [1, undefined, { x: undefined, y: 'ok' }],
      };
      const clean = sanitizeForFirestore(dirty);
      expect('asaasSubscriptionId' in clean).toBe(false);
      expect(clean.nested).toEqual({ a: 1, c: null });
      expect(clean.arr).toEqual([1, { y: 'ok' }]);
    });

    it('Reverte marcador de idempotência quando há falha transitória na persistência, permitindo retry bem-sucedido do Asaas', async () => {
      const store = new InMemoryBillingStore();
      const tracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      };
      const service = new BillingService(
        store,
        new AsaasClient(resolveAsaasConfig(testEnv), createMockAsaasFetch(tracker)),
        testEnv
      );

      await service.createSubscriptionCheckout(
        'uid_retry_1',
        'retry@teste.com',
        'Retry Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Retry Teste',
            email: 'retry@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11999990001',
          },
        },
        '127.0.0.1'
      );

      // Injeta falha transitória única ao salvar assinatura
      const originalSave = store.saveUserSubscription.bind(store);
      let failedOnce = false;
      store.saveUserSubscription = async (uid, rec) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('Transient Firestore write timeout');
        }
        return originalSave(uid, rec);
      };

      const webhookPayload = {
        id: 'evt_transient_fail_1',
        event: 'PAYMENT_RECEIVED',
        payment: {
          id: 'pay_test_001',
          customer: 'cus_test_001',
          subscription: 'sub_test_001',
          value: 39.9,
          billingType: 'PIX' as const,
          status: 'RECEIVED',
          dueDate: '2026-11-16',
        },
      };

      await expect(
        service.processWebhookEvent({
          providedToken: 'whsec_audit_secret',
          payload: webhookPayload,
        })
      ).rejects.toThrow('Transient Firestore write timeout');

      // O evento NÃO pode ter ficado preso como duplicado após a falha
      expect(await store.hasProcessedWebhookEvent('evt_transient_fail_1')).toBe(false);

      // Retry oficial do Asaas com o mesmo event.id agora conclui e libera o Premium
      const retryRes = await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: webhookPayload,
      });
      expect(retryRes.ok).toBe(true);
      expect(retryRes.duplicate).toBeUndefined();

      const snap = await service.getBillingSnapshot('uid_retry_1');
      expect(snap.subscription?.status).toBe('active');
      expect(snap.access.hasPremiumAccess).toBe(true);
    });

    it('Processa eventos Asaas v3 (chargeback mesmo com fatura futura pendente, dunning, deleted/restored, subscription updated)', async () => {
      const store = new InMemoryBillingStore();
      const tracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'CONFIRMED',
      };
      const service = new BillingService(
        store,
        new AsaasClient(resolveAsaasConfig(testEnv), createMockAsaasFetch(tracker)),
        testEnv
      );

      await service.createSubscriptionCheckout(
        'uid_events_1',
        'events@teste.com',
        'Events Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Events Teste',
            email: 'events@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11999990002',
          },
        },
        '127.0.0.1'
      );

      // 1) Chega cobrança futura PENDING (ciclo 2) + chargeback no ciclo 1
      await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_created_cycle2',
          event: 'PAYMENT_CREATED',
          payment: {
            id: 'pay_cycle_2',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'PENDING',
            dueDate: '2026-12-16',
          },
        },
      });

      await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_chargeback_1',
          event: 'PAYMENT_CHARGEBACK_REQUESTED',
          payment: {
            id: 'pay_test_001',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'CHARGEBACK_REQUESTED',
            dueDate: '2026-11-16',
          },
        },
      });

      const afterChargeback = await service.getBillingSnapshot('uid_events_1');
      expect(afterChargeback.subscription?.status).toBe('refunded');
      expect(afterChargeback.access.hasPremiumAccess).toBe(false);

      // 2) Novo pagamento via dunning recuperado no ciclo 2 reativa o acesso
      await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_dunning_rec_2',
          event: 'PAYMENT_DUNNING_RECEIVED',
          payment: {
            id: 'pay_cycle_2',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'DUNNING_RECEIVED',
            dueDate: '2026-12-16',
          },
        },
      });
      const afterDunning = await service.getBillingSnapshot('uid_events_1');
      expect(afterDunning.subscription?.status).toBe('active');
      expect(afterDunning.access.hasPremiumAccess).toBe(true);

      // 3) SUBSCRIPTION_UPDATED atualizando nextDueDate e depois inativando
      await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_sub_upd_1',
          event: 'SUBSCRIPTION_UPDATED',
          subscription: {
            id: 'sub_test_001',
            customer: 'cus_test_001',
            status: 'ACTIVE',
            nextDueDate: '2027-01-16',
          },
        },
      });
      const afterUpd = await service.getBillingSnapshot('uid_events_1');
      expect(afterUpd.subscription?.status).toBe('active');

      await service.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_sub_inact_1',
          event: 'SUBSCRIPTION_UPDATED',
          subscription: {
            id: 'sub_test_001',
            customer: 'cus_test_001',
            status: 'INACTIVE',
          },
        },
      });
      const afterInact = await service.getBillingSnapshot('uid_events_1');
      expect(afterInact.subscription?.status).toBe('canceled');
    });

    it('Isola pagamentos entre assinaturas antigas e novas e expira acesso ativo após vencimento sem renovação', async () => {
      const store = new InMemoryBillingStore();
      const tracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'CONFIRMED',
      };
      const service = new BillingService(
        store,
        new AsaasClient(resolveAsaasConfig(testEnv), createMockAsaasFetch(tracker)),
        testEnv
      );

      // Grava um pagamento antigo estornado/vencido de outra assinatura anterior
      await store.upsertUserPayment('uid_iso_1', {
        id: 'pay_legacy_old',
        userId: 'uid_iso_1',
        asaasPaymentId: 'pay_legacy_old',
        asaasSubscriptionId: 'sub_legacy_old',
        planId: 'monthly',
        cycleNumber: 1,
        value: 39.9,
        billingType: 'PIX',
        status: 'OVERDUE',
        dueDate: '2026-08-01',
        createdAt: '2026-08-01T10:00:00.000Z',
        updatedAt: '2026-08-01T10:00:00.000Z',
      });

      const snap = await service.createSubscriptionCheckout(
        'uid_iso_1',
        'iso@teste.com',
        'Isolamento Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Isolamento Teste',
            email: 'iso@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11999990003',
          },
        },
        '127.0.0.1'
      );

      // O pagamento vencido de sub_legacy_old NÃO pode suspender a nova assinatura sub_test_001
      expect(snap.subscription?.status).toBe('active');
      expect(snap.access.hasPremiumAccess).toBe(true);
      expect(snap.subscription?.paidCyclesCount).toBe(1);

      // Se passar accessUntil (2026-12-16) + 5 dias corridos sem renovação, acesso expira automaticamente
      const expiredEval = evaluatePremiumAccess(
        snap.subscription,
        snap.payments,
        new Date('2026-12-23T00:00:00.000Z')
      );
      expect(expiredEval.hasPremiumAccess).toBe(false);
      expect(expiredEval.status).toBe('suspended');
    });

    it('Bloqueia usuário sem e-mail verificado (403) e retorna 405 em GET /api/webhooks/asaas', async () => {
      const unverifiedFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
          return new Response(
            JSON.stringify({
              users: [
                {
                  localId: 'usr_unverified',
                  email: 'naoverificado@teste.com',
                  displayName: 'Sem Verificacao',
                  emailVerified: false,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      };

      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        fetchImpl: unverifiedFetch,
        billingStore: new InMemoryBillingStore(),
        billingEnv: testEnv,
      });

      let srv!: http.Server;
      let url = '';
      await new Promise<void>((resolve) => {
        srv = app.listen(0, '127.0.0.1', () => {
          url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
          resolve();
        });
      });

      try {
        const meRes = await fetch(`${url}/api/billing/me`, {
          headers: { Authorization: 'Bearer token_unverified' },
        });
        expect(meRes.status).toBe(403);
        const meJson = (await meRes.json()) as { code: string };
        expect(meJson.code).toBe('EMAIL_NOT_VERIFIED');

        const getWebhook = await fetch(`${url}/api/webhooks/asaas`, { method: 'GET' });
        expect(getWebhook.status).toBe(405);
        expect(getWebhook.headers.get('allow')).toBe('POST');
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });

    it('Entrypoint serverless da Vercel (api/index.ts) responde /api/billing/health e /api/webhooks/asaas corretamente', async () => {
      const { default: vercelHandler } = await import('../api/index');
      const srv = http.createServer((req, res) => {
        void vercelHandler(req, res);
      });

      let url = '';
      await new Promise<void>((resolve) => {
        srv.listen(0, '127.0.0.1', () => {
          url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
          resolve();
        });
      });

      try {
        const healthRes = await fetch(`${url}/api/billing/health`);
        expect(healthRes.status).toBe(200);
        const healthBody = (await healthRes.json()) as {
          persistenceMode: string;
          firestoreAdminConfigured: boolean;
        };
        expect(['firestore_admin', 'memory_fallback']).toContain(healthBody.persistenceMode);
        expect(typeof healthBody.firestoreAdminConfigured).toBe('boolean');

        const webhookProbe = await fetch(`${url}/api/webhooks/asaas`, { method: 'GET' });
        expect(webhookProbe.status).toBe(405);
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });

    it('Lê ASAAS_API_KEY (inclusive com escape \\$) e ASAAS_WEBHOOK_TOKEN inferindo ambiente quando ASAAS_ENV é omitido, e trata campos reservados vazios com segurança', () => {
      const inferredProd = resolveAsaasConfig({
        ASAAS_API_KEY: '\\$aact_prod_fake_example_only',
        ASAAS_WEBHOOK_TOKEN: 'whsec_fake_example_only',
      });
      expect(inferredProd.environment).toBe('production');
      expect(inferredProd.baseUrl).toBe(ASAAS_PRODUCTION_BASE_URL);
      expect(inferredProd.apiKey).toBe('$aact_prod_fake_example_only');
      expect(inferredProd.webhookToken).toBe('whsec_fake_example_only');
      expect(inferredProd.configurationError).toBeNull();

      const emptyReserved = resolveAsaasConfig({
        ASAAS_ENV: '',
        ASAAS_API_KEY: '',
        ASAAS_WEBHOOK_TOKEN: '',
      });
      expect(emptyReserved.apiKey).toBe('');
      expect(emptyReserved.webhookToken).toBe('');
      expect(emptyReserved.configurationError).toBeNull();
    });

    it('Valida token e recusa automaticamente (REFUSED) todas as operações de saída em /api/webhooks/asaas/withdrawal-validation', async () => {
      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        billingStore: new InMemoryBillingStore(),
        billingEnv: {
          ...testEnv,
          ASAAS_WITHDRAWAL_WEBHOOK_TOKEN: 'whsec_withdrawal_guard_token',
        },
      });

      let srv!: http.Server;
      let url = '';
      await new Promise<void>((resolve) => {
        srv = app.listen(0, '127.0.0.1', () => {
          url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
          resolve();
        });
      });

      try {
        // GET -> 405
        const getRes = await fetch(`${url}/api/webhooks/asaas/withdrawal-validation`);
        expect(getRes.status).toBe(405);

        // Token inválido -> 401
        const badRes = await fetch(`${url}/api/webhooks/asaas/withdrawal-validation`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'token_invalido',
          },
          body: JSON.stringify({ type: 'TRANSFER', transfer: { id: 'tr_123' } }),
        });
        expect(badRes.status).toBe(401);

        // Todos os 6 tipos oficiais Asaas -> HTTP 200 com status REFUSED (nunca APPROVED)
        const payloads = [
          { type: 'TRANSFER', transfer: { id: '0bed986c-737d-49bf-a1cc-beca916797c4', value: 22 } },
          { type: 'BILL', bill: { id: 623471, value: 20 } },
          { type: 'PIX_QR_CODE', pixQrCode: { id: 'aa10c444-3f02-40e7-a248-2d00cff5a45d', value: 2 } },
          { type: 'MOBILE_PHONE_RECHARGE', mobilePhoneRecharge: { id: 'd29f7fdb-4cf9-4524-a44e-d1f3fd9ec0d3', value: 20 } },
          { type: 'PIX_REFUND', pixRefund: { id: '06391ba9-cbf9-4926-8988-374ac5d71cae', value: 200 } },
          { type: 'PAYMENT_SPLIT', paymentSplit: { id: '157ac22a-6edd-4c46-8094-d78ca03f16a9', totalValue: 45.3 } },
          { type: 'UNKNOWN_TYPE' },
        ];

        for (const payload of payloads) {
          const res = await fetch(`${url}/api/webhooks/asaas/withdrawal-validation`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'asaas-access-token': 'whsec_withdrawal_guard_token',
            },
            body: JSON.stringify(payload),
          });
          expect(res.status).toBe(200);
          const body = (await res.json()) as { status: string; refuseReason?: string };
          expect(body.status).toBe('REFUSED');
          expect(typeof body.refuseReason).toBe('string');
          expect(body.refuseReason!.length).toBeGreaterThan(10);
        }
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }

      // Sem ASAAS_WITHDRAWAL_WEBHOOK_TOKEN configurado -> 503 (fail-closed)
      const unconfApp = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        billingStore: new InMemoryBillingStore(),
        billingEnv: { ...testEnv },
      });
      let srv2!: http.Server;
      let url2 = '';
      await new Promise<void>((resolve) => {
        srv2 = unconfApp.listen(0, '127.0.0.1', () => {
          url2 = `http://127.0.0.1:${(srv2.address() as AddressInfo).port}`;
          resolve();
        });
      });
      try {
        const res = await fetch(`${url2}/api/webhooks/asaas/withdrawal-validation`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'qualquer',
          },
          body: JSON.stringify({ type: 'TRANSFER', transfer: { id: 'tr_999' } }),
        });
        expect(res.status).toBe(503);
      } finally {
        await new Promise<void>((resolve) => srv2.close(() => resolve()));
      }
    });

    it('Protege contra pausa de fila do Asaas: sem chamadas externas lentas no webhook, resistente a eventos fora de ordem, HTTP 200 exato e payload >32kb', async () => {
      const localTracker: MockAsaasTracker = {
        createdSubscriptions: [],
        canceledSubscriptions: [],
        tokenizedPayloads: [],
        paymentStatusOverride: 'PENDING',
      };
      let outboundAsaasCallsDuringWebhook = 0;
      const instrumentedFetch: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/pixQrCode') || url.includes('/identificationField')) {
          outboundAsaasCallsDuringWebhook += 1;
        }
        return createMockAsaasFetch(localTracker)(input, init);
      };

      const localStore = new InMemoryBillingStore();
      const localService = new BillingService(
        localStore,
        new AsaasClient(resolveAsaasConfig(testEnv), instrumentedFetch),
        testEnv
      );

      // Cria checkout pendente (aqui sim busca QR Code)
      await localService.createSubscriptionCheckout(
        'uid_queue_1',
        'fila@teste.com',
        'Fila Teste',
        {
          planId: 'monthly',
          billingType: 'PIX',
          acceptedContractTerms: true,
          customer: {
            name: 'Fila Teste',
            email: 'fila@teste.com',
            cpfCnpj: VALID_CPF,
            mobilePhone: '11988887777',
          },
        },
        '127.0.0.1'
      );

      // Zera contador antes de processar webhooks
      outboundAsaasCallsDuringWebhook = 0;

      // 1) PAYMENT_RECEIVED chega primeiro (entrega fora de ordem / modo Não Sequencial)
      const recvRes = await localService.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_ooo_received',
          event: 'PAYMENT_RECEIVED',
          payment: {
            id: 'pay_cycle_ooo',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'RECEIVED',
            dueDate: '2026-11-16',
            confirmedDate: '2026-11-16',
          },
        },
      });
      expect(recvRes.ok).toBe(true);

      // 2) PAYMENT_CREATED atrasado (status PENDING) chega depois — NÃO pode rebaixar RECEIVED nem chamar /pixQrCode
      await localService.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_ooo_created_late',
          event: 'PAYMENT_CREATED',
          payment: {
            id: 'pay_cycle_ooo',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'PENDING',
            dueDate: '2026-11-16',
          },
        },
      });

      // 3) PAYMENT_OVERDUE atrasado chega depois — NÃO pode rebaixar pagamento já RECEIVED
      await localService.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_ooo_overdue_late',
          event: 'PAYMENT_OVERDUE',
          payment: {
            id: 'pay_cycle_ooo',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'PIX',
            status: 'OVERDUE',
            dueDate: '2026-11-16',
          },
        },
      });

      // 4) Nova cobrança PENDING via PAYMENT_CREATED também não dispara chamada externa ao Asaas
      await localService.processWebhookEvent({
        providedToken: 'whsec_audit_secret',
        payload: {
          id: 'evt_new_pending_boleto',
          event: 'PAYMENT_CREATED',
          payment: {
            id: 'pay_cycle_future_boleto',
            customer: 'cus_test_001',
            subscription: 'sub_test_001',
            value: 39.9,
            billingType: 'BOLETO',
            status: 'PENDING',
            dueDate: '2026-12-16',
          },
        },
      });

      expect(outboundAsaasCallsDuringWebhook).toBe(0);

      const snap = await localService.getBillingSnapshot('uid_queue_1');
      const oooPayment = snap.payments.find((p) => p.id === 'pay_cycle_ooo');
      expect(oooPayment?.status).toBe('RECEIVED');
      expect(snap.subscription?.status).toBe('active');
      expect(snap.access.hasPremiumAccess).toBe(true);

      // 5) HTTP: payload > 32KB (ex: 48KB) no /api/webhooks/asaas retorna exatamente HTTP 200 (sem 413)
      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        billingStore: localStore,
        billingEnv: testEnv,
      });
      let srv!: http.Server;
      let localUrl = '';
      await new Promise<void>((resolve) => {
        srv = app.listen(0, '127.0.0.1', () => {
          localUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
          resolve();
        });
      });

      try {
        const largeMeta = 'x'.repeat(48 * 1024);
        const largeRes = await fetch(`${localUrl}/api/webhooks/asaas`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'whsec_audit_secret',
          },
          body: JSON.stringify({
            id: 'evt_large_payload_ok',
            event: 'PAYMENT_CREATED',
            payment: {
              id: 'pay_unmatched_large',
              customer: 'cus_external_manual',
              value: 10,
              billingType: 'PIX',
              status: 'PENDING',
              dueDate: '2026-12-20',
              description: largeMeta,
            },
          }),
        });
        expect(largeRes.status).toBe(200);
        const largeJson = (await largeRes.json()) as { received: boolean; ignored?: boolean };
        expect(largeJson.received).toBe(true);
        expect(largeJson.ignored).toBe(true);

        // Reenvio duplicado (at-least-once) também retorna exatamente HTTP 200
        const dupRes = await fetch(`${localUrl}/api/webhooks/asaas`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'whsec_audit_secret',
          },
          body: JSON.stringify({
            id: 'evt_large_payload_ok',
            event: 'PAYMENT_CREATED',
          }),
        });
        expect(dupRes.status).toBe(200);
        const dupJson = (await dupRes.json()) as { received: boolean; duplicate?: boolean };
        expect(dupJson.received).toBe(true);
        expect(dupJson.duplicate).toBe(true);

        // Token inválido com corpo malformado retorna 401 (valida autenticação antes do payload)
        const unauthArrayRes = await fetch(`${localUrl}/api/webhooks/asaas`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'errado',
          },
          body: JSON.stringify([]),
        });
        expect(unauthArrayRes.status).toBe(401);

        // Tolerância a campos nulos, ausentes, atributos novos desconhecidos e IDs numéricos (nunca gera HTTP 500)
        const nullAndExtraRes = await fetch(`${localUrl}/api/webhooks/asaas`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'asaas-access-token': 'whsec_audit_secret',
          },
          body: JSON.stringify({
            id: 987654321,
            event: 'PAYMENT_UPDATED',
            newFutureAsaasAttribute: { foo: 'bar', version: 4 },
            payment: {
              id: 'pay_cycle_nullable',
              customer: 'cus_test_001',
              subscription: 'sub_test_001',
              value: null,
              billingType: null,
              status: 'PENDING',
              dueDate: null,
              confirmedDate: null,
              externalReference: null,
              extraFutureNested: [1, 2, 3],
            },
          }),
        });
        expect(nullAndExtraRes.status).toBe(200);
        const nullAndExtraJson = (await nullAndExtraRes.json()) as { received: boolean; ok: boolean };
        expect(nullAndExtraJson.received).toBe(true);
        expect(nullAndExtraJson.ok).toBe(true);
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });

    it('Degrada com segurança em FirestoreAdminBillingStore sob ADC sem IAM (gRPC 7 PERMISSION_DENIED) sem gerar HTTP 500', async () => {
      const deniedErr = Object.assign(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.'), {
        code: 7,
      });
      const fakeDb = {
        doc: () => ({
          get: async () => {
            throw deniedErr;
          },
          set: async () => {
            throw deniedErr;
          },
          create: async () => {
            throw deniedErr;
          },
          delete: async () => {
            throw deniedErr;
          },
        }),
        collection: () => ({
          orderBy: () => ({
            limit: () => ({
              get: async () => {
                throw deniedErr;
              },
            }),
          }),
          limit: () => ({
            get: async () => {
              throw deniedErr;
            },
          }),
        }),
      } as unknown as import('firebase-admin/firestore').Firestore;

      // Modo preview/ADC implícito: alterna para fallback em memória sem estourar 500
      const resilientStore = new FirestoreAdminBillingStore(fakeDb, {
        allowRuntimeFallbackOnPermissionDenied: true,
      });
      expect(resilientStore.mode).toBe('firestore_admin');
      const sub = await resilientStore.getUserSubscription('uid_adc_probe');
      expect(sub).toBeNull();
      expect(resilientStore.mode).toBe('memory_fallback');
      expect(resilientStore.initError).toContain('sem permissão IAM');
      expect(await resilientStore.listUserPayments('uid_adc_probe')).toEqual([]);

      // Modo estrito (credencial explícita): continua propagando erro real de permissão
      const strictStore = new FirestoreAdminBillingStore(fakeDb, {
        allowRuntimeFallbackOnPermissionDenied: false,
      });
      await expect(strictStore.getUserSubscription('uid_strict_probe')).rejects.toThrow(
        'PERMISSION_DENIED'
      );
    });
  });
});
