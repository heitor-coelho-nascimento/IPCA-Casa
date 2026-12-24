import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServerApp } from '../server';
import { InMemoryBillingStore } from '../server/billingStore';
import { BillingService } from '../server/billingService';
import { AsaasClient, resolveAsaasConfig } from '../server/asaasClient';
import {
  getPerfSnapshot,
  markPerf,
  measurePerf,
  recordPerfDuration,
  resetPerfMetrics,
} from '../src/utils/performance';

async function startTestServer(app: Awaited<ReturnType<typeof createServerApp>>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function createFakeJwt(expOffsetSeconds = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expOffsetSeconds;
  const payload = Buffer.from(JSON.stringify({ sub: 'uid_perf_1', exp })).toString('base64url');
  return `${header}.${payload}.sig_placeholder_12345`;
}

describe('Performance, Autenticação e Fluxo de Carregamento (IPCA-Casa)', () => {
  beforeEach(() => {
    resetPerfMetrics();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('TESTE A — AuthModal não chama onClose() após onSuccess() e possui bloqueio contra clique duplo', async () => {
    const authModalSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/AuthModal.tsx'),
      'utf-8'
    );

    // Garante que existe submitLockRef contra cliques múltiplos concorrentes
    expect(authModalSrc).toContain('submitLockRef');

    // Garante que após onSuccess(...) nos fluxos de login/cadastro/verificação não há onClose() encadeado
    const onSuccessMatches = [...authModalSrc.matchAll(/onSuccess\([\s\S]*?\);\s*\n\s*([^\n]+)/g)];
    expect(onSuccessMatches.length).toBeGreaterThanOrEqual(4);
    for (const match of onSuccessMatches) {
      const nextLine = match[1].trim();
      expect(nextLine).not.toContain('onClose()');
    }
  });

  it('TESTE A2 — App.tsx faz transição automática pós-login em /login e /cadastro e nunca derruba erro de rede no Paywall', async () => {
    const appSrc = await fs.readFile(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');

    // Transição automática sem F5
    expect(appSrc).toContain("currentCleanPath === '/login'");
    expect(appSrc).toContain("navigateUrl('/painel/visao-geral', true)");

    // Recuperação dedicada para erro de rede no billing
    expect(appSrc).toContain('BillingConnectionRecoveryView');
    expect(appSrc).toContain("billingStatus === 'error'");

    // Skeleton progressivo enquanto hidrata ou questionário inicial está ativo
    expect(appSrc).toContain('DashboardContentSkeleton');
    expect(appSrc).toContain('isHydratingEssentialCloudData');
    expect(appSrc).toContain('isAwaitingInitialQuestionnaire');

    // Assinatura em estágios (essencial -> secundário)
    expect(appSrc).toContain('subscribeEssentialCollections');
    expect(appSrc).toContain('subscribeSecondaryCollections');

    // Limpeza integral de caches privados no logout
    expect(appSrc).toContain('clearBillingClientCache()');
    expect(appSrc).toContain('clearFirestoreSessionCache()');
  });

  it('TESTE B & C — Firestore aplica limit() defensivo, cache de sessão e divisão essencial/secundária', async () => {
    const firestoreSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/services/firestore.ts'),
      'utf-8'
    );

    expect(firestoreSrc).toContain('subscribeEssentialCollections');
    expect(firestoreSrc).toContain('subscribeSecondaryCollections');
    expect(firestoreSrc).toContain('clearFirestoreSessionCache');
    expect(firestoreSrc).toContain('limit(25)');
    expect(firestoreSrc).toContain('limit(500)');
    expect(firestoreSrc).toContain('limit(240)');
    expect(firestoreSrc).toContain('limit(2000)');
    expect(firestoreSrc).toContain('limit(50)');
    // Paralelização do bootstrap e skip de escrita no-op
    expect(firestoreSrc).toContain('rootNeedsUpdate');
  });

  it('TESTE D & E — Billing client deduplica GET concorrente, renova token em 401, limpa cache no logout e nunca repete POST', async () => {
    vi.resetModules();

    const getTokenMock = vi.fn<(...args: [boolean?]) => Promise<string | null>>();
    getTokenMock.mockResolvedValue('cached_token_initial');

    vi.doMock('../src/lib/firebaseAuthOnly', () => ({
      getFirebaseIdToken: getTokenMock,
      getFreshFirebaseIdToken: getTokenMock,
    }));

    const billingMod = await import('../src/services/billing');
    billingMod.clearBillingClientCache();

    let meCalls = 0;
    let subscribeCalls = 0;
    const sampleSnapshot = {
      subscription: null,
      payments: [],
      activeOrder: null,
      orders: [],
      access: {
        hasPremiumAccess: true,
        status: 'active',
        inGracePeriod: false,
        graceUntil: null,
        accessUntil: '2027-01-01',
        reason: 'active',
      },
      environment: 'sandbox' as const,
      asaasConfigured: true,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/billing/me') {
        meCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return new Response(JSON.stringify(sampleSnapshot), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/billing/subscribe') {
        subscribeCalls += 1;
        return new Response(JSON.stringify({ code: 'GATEWAY_ERROR', error: 'Falha 503' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL ${url} (${init?.method})`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1) Duas chamadas simultâneas a fetchMyBillingSnapshot devem compartilhar 1 única requisição HTTP
    const [r1, r2] = await Promise.all([
      billingMod.fetchMyBillingSnapshot(),
      billingMod.fetchMyBillingSnapshot(),
    ]);
    expect(meCalls).toBe(1);
    expect(r1.access.hasPremiumAccess).toBe(true);
    expect(r2.access.hasPremiumAccess).toBe(true);

    // 2) Chamada subsequente dentro do TTL (15s) reutiliza cache sem nova requisição
    const r3 = await billingMod.fetchMyBillingSnapshot();
    expect(meCalls).toBe(1);
    expect(r3.access.hasPremiumAccess).toBe(true);

    // 3) Logout limpa cache privado e força nova requisição na próxima conta
    billingMod.clearBillingClientCache();
    await billingMod.fetchMyBillingSnapshot();
    expect(meCalls).toBe(2);

    // 4) Mutação POST (/api/billing/subscribe) NUNCA executa retry automático em erro 503
    await expect(
      billingMod.createBillingSubscription({
        planId: 'monthly',
        billingType: 'PIX',
        acceptedContractTerms: true,
        customer: {
          name: 'Teste',
          email: 'teste@example.com',
          cpfCnpj: '52998224725',
          mobilePhone: '11999999999',
        },
      })
    ).rejects.toThrow();
    expect(subscribeCalls).toBe(1);

    // 5) Em HTTP 401 no GET, faz 1 refresh forçado do token e conclui com sucesso
    billingMod.clearBillingClientCache();
    getTokenMock.mockReset();
    getTokenMock
      .mockResolvedValueOnce('expired_token')
      .mockResolvedValueOnce('fresh_refreshed_token');

    let attempt401 = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        attempt401 += 1;
        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (authHeader === 'Bearer expired_token') {
          return new Response(JSON.stringify({ code: 'INVALID_TOKEN', error: 'Expirado' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(sampleSnapshot), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const recovered = await billingMod.fetchMyBillingSnapshot({ force: true });
    expect(recovered.access.hasPremiumAccess).toBe(true);
    expect(attempt401).toBe(2);
    expect(getTokenMock).toHaveBeenNthCalledWith(1, false);
    expect(getTokenMock).toHaveBeenNthCalledWith(2, true);

    vi.unstubAllGlobals();
    vi.doUnmock('../src/lib/firebaseAuthOnly');
  });

  it('TESTE F — Backend aplica cache curto de token verificado, ignora cache em cancelamento/assinatura e define Cache-Control seguro', async () => {
    let lookupCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
        lookupCalls += 1;
        return new Response(
          JSON.stringify({
            users: [
              {
                localId: 'uid_perf_1',
                email: 'perf@example.com',
                displayName: 'Perf User',
                emailVerified: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const store = new InMemoryBillingStore();
    const app = await createServerApp({
      billingStore: store,
      fetchImpl: mockFetch,
      tokenCacheTtlMs: 30_000,
      billingEnv: { ...process.env, ASAAS_API_KEY: '' },
    });
    const srv = await startTestServer(app);

    try {
      const jwt = createFakeJwt(3600);

      // 1) Duas chamadas seguidas a /api/billing/me devem executar apenas 1 accounts:lookup
      const res1 = await fetch(`${srv.baseUrl}/api/billing/me`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      expect(res1.status).toBe(200);
      expect(res1.headers.get('cache-control')).toContain('private');
      expect(res1.headers.get('cache-control')).toContain('no-store');

      const res2 = await fetch(`${srv.baseUrl}/api/billing/me`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      expect(res2.status).toBe(200);
      expect(lookupCalls).toBe(1);

      // 2) Operação sensível (/api/billing/cancel) ignora cache e revalida no Identity Toolkit
      await fetch(`${srv.baseUrl}/api/billing/cancel`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'end_of_term' }),
      });
      expect(lookupCalls).toBe(2);

      // 3) Rotas públicas somente leitura recebem Cache-Control público adequado
      const plansRes = await fetch(`${srv.baseUrl}/api/billing/plans`);
      expect(plansRes.status).toBe(200);
      expect(plansRes.headers.get('cache-control')).toContain('public');
      expect(plansRes.headers.get('cache-control')).toContain('max-age=300');

      const demoRes = await fetch(`${srv.baseUrl}/api/demo/profiles`);
      expect(demoRes.status).toBe(200);
      expect(demoRes.headers.get('cache-control')).toContain('public');
      expect(demoRes.headers.get('cache-control')).toContain('max-age=300');
    } finally {
      await srv.close();
    }
  });

  it('TESTE F2 — BillingService.getBillingSnapshot executa leituras de assinatura, pagamentos e pedidos em paralelo', async () => {
    const store = new InMemoryBillingStore();
    const delayMs = 35;

    const origGetSub = store.getUserSubscription.bind(store);
    const origListPay = store.listUserPayments.bind(store);
    const origListOrd = store.listUserCheckoutOrders.bind(store);

    vi.spyOn(store, 'getUserSubscription').mockImplementation(async (uid) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return origGetSub(uid);
    });
    vi.spyOn(store, 'listUserPayments').mockImplementation(async (uid) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return origListPay(uid);
    });
    vi.spyOn(store, 'listUserCheckoutOrders').mockImplementation(async (uid) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return origListOrd(uid);
    });

    const asaas = new AsaasClient(resolveAsaasConfig({}));
    const service = new BillingService(store, asaas, {});

    const t0 = performance.now();
    const snap = await service.getBillingSnapshot('uid_parallel_1', 'parallel@example.com');
    const elapsed = performance.now() - t0;

    expect(snap.access.hasPremiumAccess).toBe(false);
    // Se fossem sequenciais (3 x 35ms >= 105ms), levaria mais de 100ms; em paralelo fica bem abaixo
    expect(elapsed).toBeLessThan(95);
  });

  it('Métricas de desempenho (Performance API) registram marcas e durações sem armazenar PII', () => {
    markPerf('login_start');
    markPerf('login_complete');
    measurePerf('login_duration', 'login_start', 'login_complete');
    recordPerfDuration('synthetic_query', 42.7);

    const snapshot = getPerfSnapshot();
    const loginMeasure = snapshot.measurements.find((m) => m.name === 'login_duration');
    const syntheticMeasure = snapshot.measurements.find((m) => m.name === 'synthetic_query');
    expect(loginMeasure).toBeDefined();
    expect(loginMeasure?.durationMs).toBeGreaterThanOrEqual(0);
    expect(syntheticMeasure?.durationMs).toBe(42.7);
    expect(snapshot.webVitals).toEqual({
      lcpMs: null,
      inpMs: null,
      cls: null,
      ttfbMs: null,
    });
  });
});
