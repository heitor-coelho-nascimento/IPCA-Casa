import { describe, expect, it, vi } from 'vitest';
import {
  AsaasClient,
  type AsaasCustomerResponse,
  type AsaasPaymentResponse,
  type AsaasSubscriptionResponse,
  resolveAsaasConfig,
} from '../server/asaasClient';
import {
  BillingService,
  addMonthsIso,
  evaluatePremiumAccess,
} from '../server/billingService';
import { InMemoryBillingStore } from '../server/billingStore';
import { TransactionalEmailService } from '../server/emailService';

const TEST_ENV: NodeJS.ProcessEnv = {
  ASAAS_API_KEY: '$aact_hmlg_test_recovery_key_123456',
  ASAAS_WEBHOOK_TOKEN: 'whsec_test_recovery_token_987654',
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeStatefulMockAsaas(initial?: {
  customers?: AsaasCustomerResponse[];
  subscriptions?: AsaasSubscriptionResponse[];
  payments?: AsaasPaymentResponse[];
}) {
  const customers: AsaasCustomerResponse[] = [...(initial?.customers || [])];
  const subscriptions: AsaasSubscriptionResponse[] = [...(initial?.subscriptions || [])];
  const payments: AsaasPaymentResponse[] = [...(initial?.payments || [])];
  let seq = 100;

  const fetchMock: typeof fetch = vi.fn(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method || 'GET').toUpperCase();
    const path = url.pathname.replace(/^\/v3/, '');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    // GET /customers
    if (method === 'GET' && path === '/customers') {
      const ref = url.searchParams.get('externalReference');
      const cpf = url.searchParams.get('cpfCnpj');
      const email = url.searchParams.get('email');
      const filtered = customers.filter((c) => {
        if (ref && c.externalReference !== ref) return false;
        if (cpf && c.cpfCnpj !== cpf) return false;
        if (email && c.email.trim().toLowerCase() !== email.trim().toLowerCase()) return false;
        return true;
      });
      return makeJsonResponse({ data: filtered });
    }

    // GET /customers/:id
    const custIdMatch = path.match(/^\/customers\/([^/]+)$/);
    if (method === 'GET' && custIdMatch) {
      const found = customers.find((c) => c.id === custIdMatch[1]);
      return found ? makeJsonResponse(found) : makeJsonResponse({ errors: [{ description: 'Not found' }] }, 404);
    }

    // POST /customers
    if (method === 'POST' && path === '/customers') {
      seq += 1;
      const created: AsaasCustomerResponse = {
        id: `cus_${seq}`,
        name: String(body.name || ''),
        email: String(body.email || '').trim().toLowerCase(),
        cpfCnpj: String(body.cpfCnpj || ''),
        externalReference: String(body.externalReference || ''),
      };
      customers.push(created);
      return makeJsonResponse(created);
    }

    // POST /subscriptions
    if (method === 'POST' && path === '/subscriptions') {
      seq += 1;
      const subId = `sub_${seq}`;
      const payId = `pay_${seq}`;
      const sub: AsaasSubscriptionResponse = {
        id: subId,
        customer: String(body.customer || ''),
        billingType: (body.billingType as AsaasSubscriptionResponse['billingType']) || 'PIX',
        value: Number(body.value || 39.9),
        nextDueDate: String(body.nextDueDate || '2026-04-10'),
        cycle: 'MONTHLY',
        status: 'ACTIVE',
        maxPayments: (body.maxPayments as number | null | undefined) ?? null,
        description: String(body.description || ''),
        externalReference: String(body.externalReference || ''),
      };
      subscriptions.push(sub);
      payments.push({
        id: payId,
        customer: sub.customer,
        subscription: subId,
        value: sub.value,
        billingType: sub.billingType,
        status: 'PENDING',
        dueDate: sub.nextDueDate,
        invoiceUrl: `https://sandbox.asaas.com/i/${payId}`,
        externalReference: sub.externalReference,
      });
      return makeJsonResponse(sub);
    }

    // GET /subscriptions?customer=...
    if (method === 'GET' && path === '/subscriptions') {
      const cust = url.searchParams.get('customer');
      const filtered = cust ? subscriptions.filter((s) => s.customer === cust) : subscriptions;
      return makeJsonResponse({ data: filtered });
    }

    // GET /subscriptions/:id
    const subMatch = path.match(/^\/subscriptions\/([^/]+)$/);
    if (method === 'GET' && subMatch) {
      const found = subscriptions.find((s) => s.id === subMatch[1]);
      return found ? makeJsonResponse(found) : makeJsonResponse({ errors: [{ description: 'Not found' }] }, 404);
    }

    // DELETE /subscriptions/:id
    if (method === 'DELETE' && subMatch) {
      const found = subscriptions.find((s) => s.id === subMatch[1]);
      if (found) found.status = 'INACTIVE';
      return makeJsonResponse({ deleted: true, id: subMatch[1] });
    }

    // GET /subscriptions/:id/payments
    const subPaysMatch = path.match(/^\/subscriptions\/([^/]+)\/payments$/);
    if (method === 'GET' && subPaysMatch) {
      return makeJsonResponse({
        data: payments.filter((p) => p.subscription === subPaysMatch[1]),
      });
    }

    // GET /payments?customer=...
    if (method === 'GET' && path === '/payments') {
      const cust = url.searchParams.get('customer');
      const filtered = cust ? payments.filter((p) => p.customer === cust) : payments;
      return makeJsonResponse({ data: filtered });
    }

    // GET /payments/:id/pixQrCode
    const pixMatch = path.match(/^\/payments\/([^/]+)\/pixQrCode$/);
    if (method === 'GET' && pixMatch) {
      return makeJsonResponse({
        encodedImage: 'iVBORw0KGgo=',
        payload: `000201PIX_${pixMatch[1]}`,
        expirationDate: '2099-12-31T23:59:59Z',
      });
    }

    return makeJsonResponse({ errors: [{ description: `Unhandled ${method} ${path}` }] }, 404);
  });

  const client = new AsaasClient(resolveAsaasConfig(TEST_ENV), fetchMock);
  return { client, customers, subscriptions, payments, fetchMock };
}

function makeService(store: InMemoryBillingStore, asaas: AsaasClient) {
  const emailSvc = new TransactionalEmailService(store, undefined, {});
  return new BillingService(store, asaas, TEST_ENV, emailSvc);
}

describe('Fluxo Crítico de Pagamento, Cadastro, Recuperação e Liberação de Acesso (12 Cenários)', () => {
  it('Cenário 1: Novo usuário com pagamento aprovado recebe acesso automático imediatamente', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    const created = await service.createSubscriptionCheckout(
      'uid_new_1',
      '  Maria.Silva@Exemplo.com  ',
      'Maria Silva',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Maria Silva',
          email: 'maria.silva@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11999998888',
        },
      },
      '127.0.0.1'
    );

    expect(created.access.hasPremiumAccess).toBe(false);
    expect(created.subscription?.status).toBe('pending_payment');

    const firstPayment = mock.payments[0];
    firstPayment.status = 'CONFIRMED';
    firstPayment.confirmedDate = firstPayment.dueDate;

    const webhookRes = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c1_confirmed',
        event: 'PAYMENT_CONFIRMED',
        payment: { ...firstPayment },
      },
    });

    expect(webhookRes.ok).toBe(true);
    const snap = await service.getBillingSnapshot('uid_new_1', 'maria.silva@exemplo.com');
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.paidCyclesCount).toBe(1);
    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(await store.resolveUidByEmail('MARIA.SILVA@EXEMPLO.COM')).toBe('uid_new_1');
  });

  it('Cenário 2: Usuário fecha o navegador imediatamente após pagar — webhook libera acesso de forma independente no backend', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_close_browser',
      'fechou@exemplo.com',
      'Carlos Fechou',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Carlos Fechou',
          email: 'fechou@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11988887777',
        },
      },
      '127.0.0.1'
    );

    // Usuário fecha a aba — nenhum polling ocorre. Webhook chega posteriormente do Asaas.
    const pay = mock.payments[0];
    pay.status = 'RECEIVED';
    pay.paymentDate = pay.dueDate;

    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c2_received',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay },
      },
    });

    const storedSub = await store.getUserSubscription('uid_close_browser');
    expect(storedSub?.status).toBe('active');
    expect(storedSub?.confirmedAt).toBeTruthy();
  });

  it('Cenário 3: Usuário retorna horas depois e faz login — recupera acesso automaticamente mesmo se webhook não chegou ou banco local perdeu estado', async () => {
    const today = new Date().toISOString().slice(0, 10);
    // Simula cenário crítico: pagamento foi aprovado no Asaas, mas a instância serverless perdeu estado local (store vazio!)
    const mock = makeStatefulMockAsaas({
      customers: [
        {
          id: 'cus_cold_1',
          name: 'Ana Retorno',
          email: 'ana.retorno@exemplo.com',
          cpfCnpj: '52998224725',
          externalReference: 'ipcacasa_uid_uid_return_later',
        },
      ],
      subscriptions: [
        {
          id: 'sub_cold_1',
          customer: 'cus_cold_1',
          billingType: 'PIX',
          value: 39.9,
          nextDueDate: today,
          cycle: 'MONTHLY',
          status: 'ACTIVE',
          maxPayments: null,
          description: 'IPCA-Casa — Plano Mensal',
          externalReference: 'ipcacasa_uid_uid_return_later__ord_ord1__plan_monthly',
        },
      ],
      payments: [
        {
          id: 'pay_cold_1',
          customer: 'cus_cold_1',
          subscription: 'sub_cold_1',
          value: 39.9,
          billingType: 'PIX',
          status: 'RECEIVED',
          dueDate: today,
          confirmedDate: today,
          paymentDate: today,
          externalReference: 'ipcacasa_uid_uid_return_later__ord_ord1__plan_monthly',
        },
      ],
    });

    const freshColdStore = new InMemoryBillingStore();
    const service = makeService(freshColdStore, mock.client);

    // Usuário volta horas depois e chama GET /api/billing/me (autoReconcileFromAsaas: true)
    const snap = await service.getBillingSnapshot(
      'uid_return_later',
      'ANA.RETORNO@EXEMPLO.COM',
      { autoReconcileFromAsaas: true }
    );

    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.asaasSubscriptionId).toBe('sub_cold_1');
    expect(snap.payments.some((p) => p.id === 'pay_cold_1' && p.status === 'RECEIVED')).toBe(true);
  });

  it('Cenário 4: Usuário já existente com assinatura anterior cancelada cria nova assinatura sem duplicar conta', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    // 1ª assinatura
    await service.createSubscriptionCheckout(
      'uid_existing_user',
      'existente@exemplo.com',
      'João Existente',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'João Existente',
          email: 'existente@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11977776666',
        },
      },
      '127.0.0.1'
    );
    await service.cancelUserSubscription('uid_existing_user', { mode: 'end_of_term' });

    // Nova contratação do mesmo usuário existente (agora plano anual)
    const second = await service.createSubscriptionCheckout(
      'uid_existing_user',
      'existente@exemplo.com',
      'João Existente',
      {
        planId: 'annual',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'João Existente',
          email: 'existente@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11977776666',
        },
      },
      '127.0.0.1'
    );

    expect(second.subscription?.userId).toBe('uid_existing_user');
    expect(second.subscription?.planId).toBe('annual');
    expect(mock.customers.length).toBe(1); // Reutilizou o mesmo cliente no Asaas sem duplicar!

    const newPay = mock.payments[mock.payments.length - 1];
    newPay.status = 'CONFIRMED';
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c4_annual_confirmed',
        event: 'PAYMENT_CONFIRMED',
        payment: { ...newPay },
      },
    });

    const snap = await service.getBillingSnapshot('uid_existing_user', 'existente@exemplo.com');
    expect(snap.subscription?.planId).toBe('annual');
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.paidCyclesCount).toBe(1);
    expect(snap.access.hasPremiumAccess).toBe(true);
  });

  it('Cenário 5: Webhook duplicado é idempotente — não duplica pagamento nem estende vigência duas vezes', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_dup_wh',
      'dup@exemplo.com',
      'Paula Dup',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Paula Dup',
          email: 'dup@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11966665555',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    pay.status = 'RECEIVED';
    const payload = {
      id: 'evt_dup_001',
      event: 'PAYMENT_RECEIVED',
      payment: { ...pay },
    };

    const first = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload,
    });
    const snap1 = await service.getBillingSnapshot('uid_dup_wh');

    const second = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload,
    });
    const snap2 = await service.getBillingSnapshot('uid_dup_wh');

    expect(first.ok).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(snap2.subscription?.paidCyclesCount).toBe(1);
    expect(snap2.subscription?.accessUntil).toBe(snap1.subscription?.accessUntil);
    expect(snap2.payments.length).toBe(1);
  });

  it('Cenário 6: Webhook atrasado ou fora de ordem não rebaixa pagamento já confirmado', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_delayed_wh',
      'atrasado@exemplo.com',
      'Pedro Atraso',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Pedro Atraso',
          email: 'atrasado@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11955554444',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    // 1) Chega PAYMENT_RECEIVED primeiro
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c6_received',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay, status: 'RECEIVED' },
      },
    });

    // 2) Depois chegam eventos atrasados da fila não sequencial (PAYMENT_CREATED e PAYMENT_OVERDUE)
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c6_late_created',
        event: 'PAYMENT_CREATED',
        payment: { ...pay, status: 'PENDING' },
      },
    });
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c6_late_overdue',
        event: 'PAYMENT_OVERDUE',
        payment: { ...pay, status: 'OVERDUE' },
      },
    });

    const snap = await service.getBillingSnapshot('uid_delayed_wh');
    expect(snap.subscription?.status).toBe('active');
    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(snap.payments[0]?.status).toBe('RECEIVED');
  });

  it('Cenário 7: Falha temporária do Firebase reverte marcador, enfileira recuperação e permite retry sem perda de acesso', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_temp_fail',
      'falhatemp@exemplo.com',
      'Lucas Temp',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Lucas Temp',
          email: 'falhatemp@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11944443333',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    pay.status = 'RECEIVED';

    // Simula falha transitória do Firestore na gravação da assinatura durante o 1º webhook
    const origSave = store.saveUserSubscription.bind(store);
    let failOnce = true;
    vi.spyOn(store, 'saveUserSubscription').mockImplementation(async (uid, record) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('DEADLINE_EXCEEDED: Firestore temporariamente indisponível');
      }
      return origSave(uid, record);
    });

    await expect(
      service.processWebhookEvent({
        providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
        payload: {
          id: 'evt_c7_temp_fail',
          event: 'PAYMENT_RECEIVED',
          payment: { ...pay },
        },
      })
    ).rejects.toThrow(/DEADLINE_EXCEEDED/);

    // Marcador foi revertido para o retry oficial do Asaas E fila de recuperação registrou o pagamento
    expect(await store.hasProcessedWebhookEvent('evt_c7_temp_fail')).toBe(false);
    const queued = await store.listPendingRecoveryPayments({ uid: 'uid_temp_fail', status: 'pending' });
    expect(queued.length).toBe(1);
    expect(queued[0].reason).toBe('persistence_error');

    // Retry do webhook após recuperação do Firestore libera imediatamente
    const retryRes = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c7_temp_fail',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay },
      },
    });
    expect(retryRes.ok).toBe(true);

    const snap = await service.getBillingSnapshot('uid_temp_fail', 'falhatemp@exemplo.com');
    expect(snap.subscription?.status).toBe('active');
    expect(snap.access.hasPremiumAccess).toBe(true);
  });

  it('Cenário 8: Pagamento aprovado enquanto conta/assinatura local ainda não existia — fila de recuperação e reconstrução automática liberam acesso no login', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas({
      customers: [
        {
          id: 'cus_unlinked_8',
          name: 'Cliente Sem Vinculo',
          email: 'Cliente.Recuperado@Exemplo.com',
          cpfCnpj: '52998224725',
        },
      ],
    });
    const service = makeService(store, mock.client);

    // 8A) Webhook chega ANTES da conta ter qualquer mapeamento local (sem externalReference e sem email index)
    const whRes = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c8_unlinked',
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_c8_unlinked',
          customer: 'cus_unlinked_8',
          subscription: 'sub_c8_unlinked',
          value: 39.9,
          billingType: 'PIX',
          status: 'CONFIRMED',
          dueDate: today,
          confirmedDate: today,
        },
      },
    });

    expect(whRes.ok).toBe(true);
    expect(whRes.queuedForRecovery).toBe(true);

    const pendingBefore = await store.listPendingRecoveryPayments({
      email: 'cliente.recuperado@exemplo.com',
      status: 'pending',
    });
    expect(pendingBefore.length).toBe(1);

    // Verifica que o monitoramento registrou incidente crítico mascarado (sem vazar e-mail completo)
    const incidents = await store.listBillingIncidents(10);
    expect(incidents.some((i) => i.type === 'unlinked_paid_payment')).toBe(true);
    expect(JSON.stringify(incidents)).not.toContain('cliente.recuperado@exemplo.com');

    // Usuário finalmente faz login com o e-mail verificado -> recuperação automática vincula e libera!
    const snap = await service.getBillingSnapshot(
      'uid_recovered_8',
      '  cliente.recuperado@exemplo.com '
    );
    expect(snap.access.hasPremiumAccess).toBe(true);
    expect(snap.subscription?.status).toBe('active');
    expect(snap.subscription?.asaasSubscriptionId).toBe('sub_c8_unlinked');

    const pendingAfter = await store.listPendingRecoveryPayments({
      email: 'cliente.recuperado@exemplo.com',
      status: 'pending',
    });
    expect(pendingAfter.length).toBe(0);

    // 8B) Webhook chega com UID no externalReference mas sem subscription local -> reconstrói imediatamente!
    const whReconstructed = await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c8_reconstruct',
        event: 'PAYMENT_RECEIVED',
        payment: {
          id: 'pay_c8_reconstruct',
          customer: 'cus_rec_8b',
          subscription: 'sub_rec_8b',
          value: 29.9,
          billingType: 'CREDIT_CARD',
          status: 'RECEIVED',
          dueDate: today,
          confirmedDate: today,
          externalReference: 'ipcacasa_uid_uid_reconstruct_8b__ord_o1__plan_annual',
        },
      },
    });
    expect(whReconstructed.reconstructed).toBe(true);
    const snap8b = await service.getBillingSnapshot('uid_reconstruct_8b');
    expect(snap8b.subscription?.planId).toBe('annual');
    expect(snap8b.subscription?.status).toBe('active');
    expect(snap8b.access.hasPremiumAccess).toBe(true);
  });

  it('Cenário 9: Renovação mensal paga estende vigência corretamente respeitando fuso America/Sao_Paulo', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_renewal_9',
      'renovacao@exemplo.com',
      'Renata Renovação',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Renata Renovação',
          email: 'renovacao@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11933332222',
        },
      },
      '127.0.0.1'
    );

    const sub = await store.getUserSubscription('uid_renewal_9');
    const pay1 = mock.payments[0];
    pay1.dueDate = '2026-04-10';
    pay1.status = 'RECEIVED';
    pay1.confirmedDate = '2026-04-10';

    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c9_cycle1',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay1 },
      },
    });

    const afterCycle1 = await service.getBillingSnapshot('uid_renewal_9');
    expect(afterCycle1.subscription?.paidCyclesCount).toBe(1);
    // 2026-05-10 23:59:59.999-03:00 === 2026-05-11T02:59:59.999Z
    expect(afterCycle1.subscription?.accessUntil).toBe('2026-05-11T02:59:59.999Z');

    // Às 22h BRT do último dia (2026-05-11T01:00:00Z), o cliente brasileiro AINDA tem acesso!
    const evalLateNightBRT = evaluatePremiumAccess(
      afterCycle1.subscription,
      afterCycle1.payments,
      new Date('2026-05-11T01:00:00.000Z')
    );
    expect(evalLateNightBRT.hasPremiumAccess).toBe(true);

    // Mês 2 pago (renovação)
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c9_cycle2',
        event: 'PAYMENT_RECEIVED',
        payment: {
          id: 'pay_c9_month2',
          customer: sub!.asaasCustomerId,
          subscription: sub!.asaasSubscriptionId!,
          value: 39.9,
          billingType: 'PIX',
          status: 'RECEIVED',
          dueDate: '2026-05-10',
          confirmedDate: '2026-05-10',
        },
      },
    });

    const afterCycle2 = await service.getBillingSnapshot('uid_renewal_9');
    expect(afterCycle2.subscription?.paidCyclesCount).toBe(2);
    expect(afterCycle2.subscription?.accessUntil).toBe('2026-06-11T02:59:59.999Z');
    expect(afterCycle2.subscription?.nextDueDate).toBe('2026-06-10');
  });

  it('Cenário 10: Pagamento recusado mantém acesso bloqueado e status suspenso', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_refused_10',
      'recusado@exemplo.com',
      'Rafael Recusado',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Rafael Recusado',
          email: 'recusado@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11922221111',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c10_refused',
        event: 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
        payment: { ...pay, status: 'PENDING' },
      },
    });

    const snap = await service.getBillingSnapshot('uid_refused_10');
    expect(snap.subscription?.status).toBe('suspended');
    expect(snap.access.hasPremiumAccess).toBe(false);
  });

  it('Cenário 11: Assinatura cancelada preserva acesso até fim do ciclo pago e bloqueia após vencimento', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_canceled_11',
      'cancelado@exemplo.com',
      'Camila Cancelada',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Camila Cancelada',
          email: 'cancelado@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11911110000',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    pay.dueDate = '2026-04-15';
    pay.status = 'RECEIVED';
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c11_paid',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay },
      },
    });

    const cancelRes = await service.cancelUserSubscription('uid_canceled_11', {
      mode: 'end_of_term',
    });

    expect(cancelRes.snapshot.subscription?.status).toBe('canceled');
    const beforeEnd = evaluatePremiumAccess(
      cancelRes.snapshot.subscription,
      cancelRes.snapshot.payments,
      new Date('2026-05-10T12:00:00.000Z')
    );
    expect(beforeEnd.hasPremiumAccess).toBe(true);

    const afterEnd = evaluatePremiumAccess(
      cancelRes.snapshot.subscription,
      cancelRes.snapshot.payments,
      new Date('2026-05-16T04:00:00.000Z')
    );
    expect(afterEnd.hasPremiumAccess).toBe(false);
    expect(afterEnd.status).toBe('canceled');
    expect(afterEnd.reason).toMatch(/cancelada/i);
  });

  it('Cenário 12: Tentativa de acesso com assinatura expirada é bloqueada com segurança', async () => {
    const store = new InMemoryBillingStore();
    const mock = makeStatefulMockAsaas();
    const service = makeService(store, mock.client);

    await service.createSubscriptionCheckout(
      'uid_expired_12',
      'expirado@exemplo.com',
      'Eduardo Expirado',
      {
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Eduardo Expirado',
          email: 'expirado@exemplo.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11900009999',
        },
      },
      '127.0.0.1'
    );

    const pay = mock.payments[0];
    pay.dueDate = '2025-01-10';
    pay.confirmedDate = '2025-01-10';
    pay.status = 'RECEIVED';
    await service.processWebhookEvent({
      providedToken: TEST_ENV.ASAAS_WEBHOOK_TOKEN,
      payload: {
        id: 'evt_c12_old_paid',
        event: 'PAYMENT_RECEIVED',
        payment: { ...pay },
      },
    });

    const snap = await service.getBillingSnapshot('uid_expired_12');
    // Após o término do ciclo (2025-02-10 23:59 BRT) + 5 dias corridos de tolerância -> bloqueado
    const evalNow = evaluatePremiumAccess(
      snap.subscription,
      snap.payments,
      new Date('2025-02-18T04:00:00.000Z')
    );
    expect(evalNow.hasPremiumAccess).toBe(false);
    expect(evalNow.status).toBe('suspended');
    expect(evalNow.reason).toMatch(/encerrado|tolerância/i);
  });

  it('Segurança extra: descoberta automática por e-mail nunca sequestra assinatura de outro UID e clamp de mês funciona em fim de mês', async () => {
    expect(addMonthsIso('2026-01-31', 1)).toBe('2026-03-01T02:59:59.999Z'); // 2026-02-28 23:59:59.999-03:00

    const today = new Date().toISOString().slice(0, 10);
    const mock = makeStatefulMockAsaas({
      customers: [
        {
          id: 'cus_owner_real',
          name: 'Dono Real',
          email: 'compartilhado@exemplo.com',
          cpfCnpj: '52998224725',
          externalReference: 'ipcacasa_uid_uid_real_owner',
        },
      ],
      subscriptions: [
        {
          id: 'sub_owner_real',
          customer: 'cus_owner_real',
          billingType: 'PIX',
          value: 39.9,
          nextDueDate: today,
          cycle: 'MONTHLY',
          status: 'ACTIVE',
          externalReference: 'ipcacasa_uid_uid_real_owner__ord_o1__plan_monthly',
        },
      ],
      payments: [
        {
          id: 'pay_owner_real',
          customer: 'cus_owner_real',
          subscription: 'sub_owner_real',
          value: 39.9,
          billingType: 'PIX',
          status: 'RECEIVED',
          dueDate: today,
          confirmedDate: today,
        },
      ],
    });

    const store = new InMemoryBillingStore();
    const service = makeService(store, mock.client);

    // Outro usuário tentando reconciliar com o mesmo e-mail NÃO pode capturar cliente com externalReference de outro UID
    const attackerSnap = await service.reconcileUserSubscription(
      'uid_other_account',
      'compartilhado@exemplo.com'
    );
    expect(attackerSnap.access.hasPremiumAccess).toBe(false);
    expect(attackerSnap.subscription).toBeNull();
  });
});
