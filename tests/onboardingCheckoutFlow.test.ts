import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createServerApp } from '../server';
import { AsaasClient } from '../server/asaasClient';
import { InMemoryBillingStore } from '../server/billingStore';
import {
  EmailMessagePayload,
  EmailSendResult,
  EmailTransport,
  TransactionalEmailService,
  renderChargeGeneratedEmail,
  renderPaymentConfirmedEmail,
} from '../server/emailService';
import {
  clearPendingCheckoutPlan,
  readPendingCheckoutPlan,
  savePendingCheckoutPlan,
} from '../src/services/billing';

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
const WEBHOOK_TOKEN = 'whsec_onboarding_flow_test_token';
const APP_URL = 'https://ipcacasa.com.br';

interface MockSentEmail extends EmailMessagePayload {
  sentAt: string;
}

class MockEmailTransport implements EmailTransport {
  public readonly providerName = 'mock_resend';
  public sent: MockSentEmail[] = [];
  public failNextCount = 0;
  public alwaysFail = false;

  isConfigured(): boolean {
    return true;
  }

  async send(input: EmailMessagePayload): Promise<EmailSendResult> {
    if (this.alwaysFail || this.failNextCount > 0) {
      if (this.failNextCount > 0) this.failNextCount -= 1;
      throw new Error('SMTP/Resend temporariamente indisponível');
    }
    this.sent.push({ ...input, sentAt: new Date().toISOString() });
    return { provider: this.providerName, messageId: `msg_mock_${this.sent.length}` };
  }
}

interface MockAsaasState {
  customerCreates: Array<Record<string, unknown>>;
  subscriptionCreates: Array<Record<string, unknown>>;
  subscriptionDeletes: string[];
  paymentStatusById: Record<string, string>;
  pixExpirationById: Record<string, string>;
  subCounter: number;
  payCounter: number;
  lastSubscriptionId: string | null;
  lastPaymentId: string | null;
}

function createMockAsaasState(): MockAsaasState {
  return {
    customerCreates: [],
    subscriptionCreates: [],
    subscriptionDeletes: [],
    paymentStatusById: {},
    pixExpirationById: {},
    subCounter: 0,
    payCounter: 0,
    lastSubscriptionId: null,
    lastPaymentId: null,
  };
}

function createMockAsaasFetch(state: MockAsaasState): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;

    // Customer lookup / creation
    if (url.includes('/customers?') && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/customers') && method === 'POST') {
      state.customerCreates.push(parsedBody || {});
      return new Response(
        JSON.stringify({
          id: `cus_mock_${state.customerCreates.length}`,
          name: parsedBody?.name,
          email: parsedBody?.email,
          cpfCnpj: parsedBody?.cpfCnpj,
          externalReference: parsedBody?.externalReference,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Subscription creation
    if (url.endsWith('/subscriptions') && method === 'POST') {
      state.subCounter += 1;
      const subId = `sub_flow_${state.subCounter}`;
      state.lastSubscriptionId = subId;
      state.subscriptionCreates.push(parsedBody || {});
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

    // Subscription deletion (cancellation of previous pending attempt)
    const delMatch = url.match(/\/subscriptions\/([^/?]+)$/);
    if (delMatch && method === 'DELETE') {
      state.subscriptionDeletes.push(delMatch[1]);
      return new Response(JSON.stringify({ deleted: true, id: delMatch[1] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Subscription fetch
    if (delMatch && method === 'GET') {
      const subId = delMatch[1];
      const created = state.subscriptionCreates[state.subCounter - 1] || {};
      return new Response(
        JSON.stringify({
          id: subId,
          customer: created.customer || 'cus_mock_1',
          billingType: created.billingType || 'PIX',
          value: created.value || 29.9,
          nextDueDate: created.nextDueDate || '2026-12-21',
          cycle: created.cycle || 'MONTHLY',
          status: 'ACTIVE',
          externalReference: created.externalReference,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Subscription payments list
    const paymentsMatch = url.match(/\/subscriptions\/([^/?]+)\/payments/);
    if (paymentsMatch && method === 'GET') {
      const subId = paymentsMatch[1];
      const payId = `pay_flow_${subId.replace('sub_flow_', '')}`;
      state.lastPaymentId = payId;
      const status = state.paymentStatusById[payId] || 'PENDING';
      const created = state.subscriptionCreates[state.subCounter - 1] || {};
      return new Response(
        JSON.stringify({
          data: [
            {
              id: payId,
              subscription: subId,
              customer: created.customer || 'cus_mock_1',
              billingType: created.billingType || 'PIX',
              status,
              value: created.value || 29.9,
              dueDate: created.nextDueDate || '2026-12-21',
              invoiceUrl: `https://sandbox.asaas.com/i/${payId}`,
              bankSlipUrl:
                created.billingType === 'BOLETO'
                  ? `https://sandbox.asaas.com/b/pdf/${payId}`
                  : null,
              externalReference: created.externalReference,
              paymentDate:
                status === 'CONFIRMED' || status === 'RECEIVED' ? '2026-12-21' : null,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Pix QR Code
    const pixMatch = url.match(/\/payments\/([^/?]+)\/pixQrCode/);
    if (pixMatch && method === 'GET') {
      const payId = pixMatch[1];
      const expirationDate =
        state.pixExpirationById[payId] ||
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      return new Response(
        JSON.stringify({
          encodedImage: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          payload: `00020126580014BR.GOV.BCB.PIX0114${payId}`,
          expirationDate,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Boleto identification field
    const boletoMatch = url.match(/\/payments\/([^/?]+)\/identificationField/);
    if (boletoMatch && method === 'GET') {
      return new Response(
        JSON.stringify({
          identificationField: '23793381286008301352856000063307789840000003990',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected mock call: ${method} ${url}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

describe('Fluxo Completo de Cadastro, Pedido, Pagamento Asaas, E-mails e Liberação de Acesso', () => {
  let server: http.Server;
  let baseUrl: string;
  let store: InMemoryBillingStore;
  let asaasState: MockAsaasState;
  let emailTransport: MockEmailTransport;
  let emailService: TransactionalEmailService;

  const AUTH_USERS: Record<
    string,
    { uid: string; email: string; displayName: string; emailVerified: boolean }
  > = {
    tok_ana: {
      uid: 'uid_ana_001',
      email: 'ana.silva@exemplo.com.br',
      displayName: 'Ana Silva',
      emailVerified: true,
    },
    tok_bruno: {
      uid: 'uid_bruno_002',
      email: 'bruno.costa@exemplo.com.br',
      displayName: 'Bruno Costa',
      emailVerified: true,
    },
  };

  beforeEach(async () => {
    store = new InMemoryBillingStore();
    asaasState = createMockAsaasState();
    emailTransport = new MockEmailTransport();
    emailService = new TransactionalEmailService(store, emailTransport, { APP_URL });

    const asaasClient = new AsaasClient(
      {
        environment: 'sandbox',
        baseUrl: 'https://api-sandbox.asaas.com/v3',
        apiKey: '$aact_hmlg_mock_key_for_tests',
        webhookToken: WEBHOOK_TOKEN,
        withdrawalWebhookToken: '',
        walletId: '',
        configurationError: null,
        keyEnvironment: 'sandbox',
      },
      createMockAsaasFetch(asaasState)
    );

    const authFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
        const parsed = init?.body ? (JSON.parse(String(init.body)) as { idToken?: string }) : {};
        const account = parsed.idToken ? AUTH_USERS[parsed.idToken] : undefined;
        if (!account) {
          return new Response(JSON.stringify({ error: { message: 'INVALID_ID_TOKEN' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            users: [
              {
                localId: account.uid,
                email: account.email,
                displayName: account.displayName,
                emailVerified: account.emailVerified,
                lastLoginAt: String(Date.now()),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: `Unexpected server fetch: ${url}` }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
      billingStore: store,
      asaasClient,
      emailService,
      billingEnv: {
        ASAAS_ENV: 'sandbox',
        ASAAS_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
      },
      fetchImpl: authFetch,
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

  async function apiRequest(
    path: string,
    options: { method?: string; token?: string; headers?: Record<string, string>; body?: unknown } = {}
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  it('1. Bloqueia contratação, pedido e leitura de billing sem usuário autenticado (HTTP 401)', async () => {
    const orderRes = await apiRequest('/api/billing/orders', {
      method: 'POST',
      body: { planId: 'annual' },
    });
    expect(orderRes.status).toBe(401);

    const subRes = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      body: {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Visitante Sem Conta',
          email: 'anonimo@teste.com',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11999998888',
        },
      },
    });
    expect(subRes.status).toBe(401);

    const meRes = await apiRequest('/api/billing/me');
    expect(meRes.status).toBe(401);
    expect(asaasState.subscriptionCreates.length).toBe(0);
  });

  it('2. Fluxo feliz completo: pedido pré-pagamento -> cobrança Asaas vinculada ao UID/pedido -> Email 1 -> webhook confirmado -> Premium liberado + Email 2 -> acesso em outro dispositivo', async () => {
    // Etapa A: Após cadastro autenticado, registra pedido com pagamento pendente (sem liberar Premium)
    const orderRes = await apiRequest('/api/billing/orders', {
      method: 'POST',
      token: 'tok_ana',
      body: { planId: 'annual' },
    });
    expect(orderRes.status).toBe(201);
    expect(orderRes.data.snapshot.access.hasPremiumAccess).toBe(false);
    expect(orderRes.data.order).toBeDefined();
    expect(orderRes.data.order.status).toBe('awaiting_payment_method');
    expect(orderRes.data.order.userId).toBe('uid_ana_001');
    expect(orderRes.data.order.userEmail).toBe('ana.silva@exemplo.com.br');
    expect(orderRes.data.order.planId).toBe('annual');
    expect(orderRes.data.snapshot.activeOrder?.id).toBe(orderRes.data.order.id);
    const orderId = orderRes.data.order.id as string;

    // Etapa B: Usuário fecha o navegador antes de pagar e abre em outro dispositivo -> recupera o pedido exato
    const resumeDeviceRes = await apiRequest('/api/billing/me', { token: 'tok_ana' });
    expect(resumeDeviceRes.status).toBe(200);
    expect(resumeDeviceRes.data.access.hasPremiumAccess).toBe(false);
    expect(resumeDeviceRes.data.activeOrder?.id).toBe(orderId);
    expect(resumeDeviceRes.data.activeOrder?.planId).toBe('annual');

    // Etapa C: Gera cobrança no Asaas tentando enviar um e-mail diferente no body (deve ser ignorado!)
    const subRes = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_ana',
      body: {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        orderId,
        idempotencyKey: 'idem_ana_001',
        customer: {
          name: 'Ana Silva',
          email: 'outro.email.spoofado@ataque.com',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11988887777',
        },
      },
    });
    expect(subRes.status).toBe(201);
    expect(subRes.data.access.hasPremiumAccess).toBe(false);
    expect(subRes.data.subscription.status).toBe('pending_payment');
    expect(subRes.data.subscription.userEmail).toBe('ana.silva@exemplo.com.br');
    expect(subRes.data.activeOrder.status).toBe('pending_payment');
    expect(subRes.data.activeOrder.asaasSubscriptionId).toBe('sub_flow_1');
    expect(subRes.data.activeOrder.asaasPaymentId).toBe('pay_flow_1');

    // Confirma que o Asaas recebeu o e-mail autenticado da conta e externalReference com uid + orderId + planId
    expect(asaasState.customerCreates[0]?.email).toBe('ana.silva@exemplo.com.br');
    expect(asaasState.subscriptionCreates[0]?.externalReference).toBe(
      `ipcacasa_uid_uid_ana_001__ord_${orderId}__plan_annual`
    );

    // Confirma Email 1 (Cobrança Gerada) enviado com todos os campos obrigatórios
    expect(emailTransport.sent.length).toBe(1);
    const email1 = emailTransport.sent[0];
    expect(email1.to).toBe('ana.silva@exemplo.com.br');
    expect(email1.subject).toContain('Cobrança gerada');
    expect(email1.html).toContain('Ana Silva');
    expect(email1.html).toContain('Plano Anual');
    expect(email1.html).toContain('29,90');
    expect(email1.html).toContain('https://sandbox.asaas.com/i/pay_flow_1');
    expect(email1.html).toContain('confirmado');

    // Etapa D: Cliente fecha o navegador, paga o Pix pelo banco e o Asaas envia webhook PAYMENT_CONFIRMED
    const webhookRes = await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: {
        id: 'evt_ana_confirm_001',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_flow_1',
          subscription: 'sub_flow_1',
          customer: 'cus_mock_1',
          billingType: 'PIX',
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2026-12-21',
          paymentDate: '2026-12-21',
          externalReference: `ipcacasa_uid_uid_ana_001__ord_${orderId}__plan_annual`,
        },
      },
    });
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.data.received).toBe(true);

    // Confirma Email 2 (Pagamento Confirmado) enviado com instruções de acesso
    expect(emailTransport.sent.length).toBe(2);
    const email2 = emailTransport.sent[1];
    expect(email2.to).toBe('ana.silva@exemplo.com.br');
    expect(email2.subject).toContain('Pagamento confirmado');
    expect(email2.html).toContain('Ana Silva');
    expect(email2.html).toContain('Plano Anual');
    expect(email2.html).toContain('https://ipcacasa.com.br/painel/visao-geral');
    expect(email2.html).toContain('ana.silva@exemplo.com.br');

    // Etapa E: Cliente abre em outro navegador/dispositivo e consulta /api/billing/me -> Premium já liberado!
    const afterConfirmRes = await apiRequest('/api/billing/me', { token: 'tok_ana' });
    expect(afterConfirmRes.status).toBe(200);
    expect(afterConfirmRes.data.access.hasPremiumAccess).toBe(true);
    expect(afterConfirmRes.data.subscription.status).toBe('active');
    expect(afterConfirmRes.data.subscription.confirmedAt).toBeTruthy();
    expect(afterConfirmRes.data.activeOrder?.status).toBe('confirmed');
    expect(afterConfirmRes.data.orders[0]?.status).toBe('confirmed');
    expect(afterConfirmRes.data.orders[0]?.confirmedAt).toBeTruthy();

    // Etapa F: Usuário já ativo não consegue criar assinatura duplicada
    const dupSubRes = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_ana',
      body: {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Ana Silva',
          email: 'ana.silva@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11988887777',
        },
      },
    });
    expect(dupSubRes.status).toBe(409);
    expect(dupSubRes.data.code).toBe('ALREADY_SUBSCRIBED');
    expect(asaasState.subscriptionCreates.length).toBe(1);
  });

  it('3. Idempotência no checkout: duplo clique ou recarregamento NÃO cria cobrança duplicada nem envia Email 1 duas vezes', async () => {
    const payload = {
      planId: 'monthly',
      billingType: 'PIX',
      acceptedContractTerms: true,
      idempotencyKey: 'idem_bruno_double_click',
      customer: {
        name: 'Bruno Costa',
        email: 'bruno.costa@exemplo.com.br',
        cpfCnpj: VALID_CPF,
        mobilePhone: '11977776666',
      },
    };

    const first = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: payload,
    });
    expect(first.status).toBe(201);

    // Mesma chave de idempotência (duplo clique)
    const second = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: payload,
    });
    expect(second.status).toBe(201);

    // Recarregamento da página (nova chave, mas mesmos parâmetros e cobrança ainda válida/não expirada)
    const third = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: { ...payload, idempotencyKey: 'idem_bruno_reloaded_tab' },
    });
    expect(third.status).toBe(201);

    expect(asaasState.subscriptionCreates.length).toBe(1);
    expect(asaasState.subscriptionDeletes.length).toBe(0);
    expect(emailTransport.sent.length).toBe(1);
    expect(third.data.subscription.asaasSubscriptionId).toBe('sub_flow_1');
  });

  it('4. Pagamento pendente, recusado, expirado ou cancelado NUNCA libera acesso nem envia Email 2; nova cobrança substitui a anterior de forma controlada', async () => {
    const sub1 = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        idempotencyKey: 'idem_bruno_attempt_1',
        customer: {
          name: 'Bruno Costa',
          email: 'bruno.costa@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11977776666',
        },
      },
    });
    expect(sub1.status).toBe(201);
    const orderId = sub1.data.activeOrder.id as string;
    expect(emailTransport.sent.length).toBe(1); // apenas Email 1

    // Simula recusa de pagamento via webhook
    const refusedHook = await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: {
        id: 'evt_bruno_refused_1',
        event: 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
        payment: {
          id: 'pay_flow_1',
          subscription: 'sub_flow_1',
          customer: 'cus_mock_1',
          billingType: 'PIX',
          status: 'OVERDUE',
          value: 39.9,
          dueDate: '2026-12-21',
        },
      },
    });
    expect(refusedHook.status).toBe(200);

    const checkRefused = await apiRequest('/api/billing/me', { token: 'tok_bruno' });
    expect(checkRefused.data.access.hasPremiumAccess).toBe(false);
    expect(checkRefused.data.activeOrder?.status).toBe('refused');
    expect(emailTransport.sent.length).toBe(1); // Email 2 NÃO enviado

    // Usuário gera nova cobrança vinculada ao mesmo pedido (cancela sub_flow_1 e cria sub_flow_2)
    const sub2 = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: {
        planId: 'monthly',
        billingType: 'BOLETO',
        acceptedContractTerms: true,
        orderId,
        idempotencyKey: 'idem_bruno_attempt_2',
        replacePending: true,
        customer: {
          name: 'Bruno Costa',
          email: 'bruno.costa@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11977776666',
          postalCode: '01310100',
          addressNumber: '100',
        },
      },
    });
    expect(sub2.status).toBe(201);
    expect(asaasState.subscriptionDeletes).toContain('sub_flow_1');
    expect(asaasState.subscriptionCreates.length).toBe(2);
    expect(sub2.data.activeOrder.id).toBe(orderId);
    expect(sub2.data.activeOrder.status).toBe('pending_payment');
    expect(sub2.data.activeOrder.asaasSubscriptionId).toBe('sub_flow_2');
    expect(emailTransport.sent.length).toBe(2); // novo Email 1 para pay_flow_2
  });

  it('5. Webhooks duplicados de confirmação (PAYMENT_CONFIRMED + PAYMENT_RECEIVED) mantêm idempotência e NÃO duplicam Email 2', async () => {
    await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_ana',
      body: {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Ana Silva',
          email: 'ana.silva@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11988887777',
        },
      },
    });
    expect(emailTransport.sent.length).toBe(1);

    const basePayment = {
      id: 'pay_flow_1',
      subscription: 'sub_flow_1',
      customer: 'cus_mock_1',
      billingType: 'PIX',
      status: 'CONFIRMED',
      value: 39.9,
      dueDate: '2026-12-21',
      paymentDate: '2026-12-21',
    };

    await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: { id: 'evt_dup_1', event: 'PAYMENT_CONFIRMED', payment: basePayment },
    });
    await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: { id: 'evt_dup_1', event: 'PAYMENT_CONFIRMED', payment: basePayment },
    });
    await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: {
        id: 'evt_dup_2',
        event: 'PAYMENT_RECEIVED',
        payment: { ...basePayment, status: 'RECEIVED' },
      },
    });

    const confirmationEmails = emailTransport.sent.filter((e) =>
      e.subject.includes('Pagamento confirmado')
    );
    expect(confirmationEmails.length).toBe(1);
  });

  it('6. Falha no serviço de e-mail NÃO impede criação da cobrança nem liberação do acesso Premium, e permite reenvio posterior', async () => {
    // Simula provedor de e-mail fora do ar durante checkout e webhook
    emailTransport.alwaysFail = true;

    const subRes = await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_ana',
      body: {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Ana Silva',
          email: 'ana.silva@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11988887777',
        },
      },
    });
    expect(subRes.status).toBe(201);

    const hookRes = await apiRequest('/api/webhooks/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      body: {
        id: 'evt_ana_mail_fail',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_flow_1',
          subscription: 'sub_flow_1',
          customer: 'cus_mock_1',
          billingType: 'PIX',
          status: 'CONFIRMED',
          value: 29.9,
          dueDate: '2026-12-21',
          paymentDate: '2026-12-21',
        },
      },
    });
    expect(hookRes.status).toBe(200);

    // Acesso Premium foi liberado normalmente mesmo com provedor de e-mail fora do ar!
    const snap = await apiRequest('/api/billing/me', { token: 'tok_ana' });
    expect(snap.data.access.hasPremiumAccess).toBe(true);

    // Falhas foram registradas para reenvio
    const dispatchesBefore = await store.listUserEmailDispatches('uid_ana_001');
    expect(dispatchesBefore.length).toBe(2);
    expect(dispatchesBefore.every((d) => d.status === 'failed')).toBe(true);

    // Provedor volta ao normal -> retry reenvia e marca como sent
    emailTransport.alwaysFail = false;
    const retryRes = await apiRequest('/api/billing/emails/retry', {
      method: 'POST',
      token: 'tok_ana',
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.data.attempted).toBe(2);
    expect(retryRes.data.sent).toBe(2);
    expect(emailTransport.sent.length).toBe(2);

    const dispatchesAfter = await store.listUserEmailDispatches('uid_ana_001');
    expect(dispatchesAfter.every((d) => d.status === 'sent')).toBe(true);
  });

  it('7. Atraso/ausência de webhook: reconciliação ativa com o Asaas libera Premium, atualiza o pedido e envia Email 2 idempotente', async () => {
    await apiRequest('/api/billing/subscribe', {
      method: 'POST',
      token: 'tok_bruno',
      body: {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Bruno Costa',
          email: 'bruno.costa@exemplo.com.br',
          cpfCnpj: VALID_CPF,
          mobilePhone: '11977776666',
        },
      },
    });
    expect(emailTransport.sent.length).toBe(1);

    // Asaas já compensou o Pix, mas o webhook atrasou
    asaasState.paymentStatusById['pay_flow_1'] = 'RECEIVED';

    const reconcileRes = await apiRequest('/api/billing/reconcile', {
      method: 'POST',
      token: 'tok_bruno',
    });
    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.data.access.hasPremiumAccess).toBe(true);
    expect(reconcileRes.data.subscription.status).toBe('active');
    expect(reconcileRes.data.orders[0]?.status).toBe('confirmed');

    // Email 2 enviado pela reconciliação; segunda reconciliação não duplica
    expect(emailTransport.sent.length).toBe(2);
    await apiRequest('/api/billing/reconcile', { method: 'POST', token: 'tok_bruno' });
    expect(emailTransport.sent.length).toBe(2);
  });

  it('8. Templates de e-mail escapam HTML malicioso e validam links seguros + persistência de plano pendente entre abas', () => {
    const rendered1 = renderChargeGeneratedEmail({
      toName: '<script>alert(1)</script>João',
      toEmail: 'joao@exemplo.com.br',
      planName: 'Plano Anual',
      amount: 29.9,
      dueDate: '2026-12-25',
      paymentUrl: 'javascript:alert(1)',
      platformUrl: 'https://ipcacasa.com.br',
      billingType: 'PIX',
    });
    expect(rendered1.html).not.toContain('<script>');
    expect(rendered1.html).toContain('&lt;script&gt;');
    expect(rendered1.html).not.toContain('javascript:');
    expect(rendered1.html).toContain('https://ipcacasa.com.br/checkout');

    const rendered2 = renderPaymentConfirmedEmail({
      toName: 'Maria',
      toEmail: 'maria@exemplo.com.br',
      planName: 'Plano Mensal',
      amount: 39.9,
      platformUrl: 'https://ipcacasa.com.br',
    });
    expect(rendered2.html).toContain('Maria');
    expect(rendered2.html).toContain('maria@exemplo.com.br');
    expect(rendered2.html).toContain('Plano Mensal');
    expect(rendered2.text).toContain('https://ipcacasa.com.br/painel/visao-geral');

    // Persistência local de intenção de plano sobrevive ao fechamento de aba (localStorage + sessionStorage)
    const memLocal = new Map<string, string>();
    const memSession = new Map<string, string>();
    const makeStorage = (map: Map<string, string>) => ({
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    });
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: makeStorage(memLocal),
      sessionStorage: makeStorage(memSession),
    };
    try {
      savePendingCheckoutPlan('annual');
      expect(readPendingCheckoutPlan()).toBe('annual');
      // Simula fechamento de aba (sessionStorage limpa, localStorage preservada!)
      memSession.clear();
      expect(readPendingCheckoutPlan()).toBe('annual');
      clearPendingCheckoutPlan();
      expect(readPendingCheckoutPlan()).toBeNull();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});
