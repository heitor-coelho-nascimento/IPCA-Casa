import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createServerApp } from '../server';
import {
  DEMO_ENVIRONMENTS,
  DEMO_PROFILE_ORDER,
  getDemoEnvironment,
  getDemoProfileCards,
  isDemoProfileKey,
  mapProfileModeToDemoKey,
  parseDemoProfileFromPath,
  type DemoProfileKey,
} from '../src/config/demoEnvironments';
import { isKnownAppRoute, resolveSafeRoute } from '../src/config/routing';
import { getRouteSeoMetadata } from '../src/config/seo';

function sumAmounts(list: readonly { readonly amount: number }[]): number {
  return Math.round(list.reduce((acc, item) => acc + item.amount, 0) * 100) / 100;
}

describe('Ambientes de Demonstração — Coerência Matemática e Negócio', () => {
  it('apresenta os 3 perfis na ordem esperada com Pessoal / Familiar em destaque prioritário', () => {
    expect(DEMO_PROFILE_ORDER).toEqual(['pessoal', 'negocios', 'estudante']);
    const cards = getDemoProfileCards();
    expect(cards).toHaveLength(3);
    expect(cards[0].key).toBe('pessoal');
    expect(cards[0].isPrimaryHighlight).toBe(true);
    expect(cards[0].salaryAmount).toBe(2000);
    expect(cards[1].key).toBe('negocios');
    expect(cards[1].isPrimaryHighlight).toBe(false);
    expect(cards[1].salaryAmount).toBe(5000);
    expect(cards[2].key).toBe('estudante');
    expect(cards[2].isPrimaryHighlight).toBe(false);
    expect(cards[2].salaryAmount).toBe(1000);
  });

  it('Perfil 1 (Pessoal / Familiar — Família Oliveira): todos os totais fecham com precisão exata', () => {
    const env = getDemoEnvironment('pessoal');

    expect(env.meta.entityName).toBe('Família Oliveira');
    expect(env.meta.referencePeriod).toBe('Dezembro de 2026');
    expect(env.meta.salaryAmount).toBe(2000);

    expect(env.financialSummary.initialBalance).toBe(500);
    expect(env.financialSummary.expectedRevenue).toBe(2150);
    expect(env.financialSummary.receivedRevenue).toBe(2000);
    expect(env.financialSummary.pendingRevenue).toBe(150);
    expect(env.financialSummary.expectedExpenses).toBe(1640);
    expect(env.financialSummary.paidExpenses).toBe(1540);
    expect(env.financialSummary.pendingExpenses).toBe(100);
    expect(env.financialSummary.currentBalance).toBe(960);
    expect(env.financialSummary.projectedBalance).toBe(1010);

    // Conferência direta contra listas de movimentações
    expect(sumAmounts(env.revenues)).toBe(2150);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Recebido'))).toBe(2000);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Pendente'))).toBe(150);

    expect(sumAmounts(env.expenses)).toBe(1640);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pago'))).toBe(1540);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pendente'))).toBe(100);

    // Conferência de fórmulas de saldo
    expect(
      env.financialSummary.initialBalance +
        env.financialSummary.receivedRevenue -
        env.financialSummary.paidExpenses
    ).toBe(env.financialSummary.currentBalance);
    expect(
      env.financialSummary.initialBalance +
        env.financialSummary.expectedRevenue -
        env.financialSummary.expectedExpenses
    ).toBe(env.financialSummary.projectedBalance);

    // Conferência da cesta IPCA-Casa
    const basketTotal = Math.round(
      env.basketItems.reduce((sum, item) => sum + item.monthlySpend, 0) * 100
    ) / 100;
    expect(basketTotal).toBe(1640);

    // Distribuição por categoria soma 100% do previsto de despesas
    expect(
      Math.round(env.categoryDistribution.reduce((sum, c) => sum + c.amount, 0) * 100) / 100
    ).toBe(1640);
  });

  it('Perfil 2 (Negócios — Horizonte Serviços e Gestão ME): caixa, clientes, pró-labore e DRE por competência fecham', () => {
    const env = getDemoEnvironment('negocios');

    expect(env.meta.entityName).toBe('Horizonte Serviços e Gestão ME');
    expect(env.meta.referencePeriod).toBe('Dezembro de 2026');
    expect(env.meta.salaryAmount).toBe(5000);

    expect(env.financialSummary.initialBalance).toBe(8000);
    expect(env.financialSummary.expectedRevenue).toBe(23000);
    expect(env.financialSummary.receivedRevenue).toBe(20000);
    expect(env.financialSummary.pendingRevenue).toBe(3000);
    expect(env.financialSummary.expectedExpenses).toBe(13000);
    expect(env.financialSummary.paidExpenses).toBe(12500);
    expect(env.financialSummary.pendingExpenses).toBe(500);
    expect(env.financialSummary.currentBalance).toBe(15500);
    expect(env.financialSummary.projectedBalance).toBe(18000);

    expect(sumAmounts(env.revenues)).toBe(23000);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Recebido'))).toBe(20000);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Pendente'))).toBe(3000);

    expect(sumAmounts(env.expenses)).toBe(13000);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pago'))).toBe(12500);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pendente'))).toBe(500);

    // Clientes A, B e C
    expect(env.clients).toBeDefined();
    expect(env.clients).toHaveLength(3);
    expect(env.clients?.map((c) => c.name)).toEqual(['Cliente A', 'Cliente B', 'Cliente C']);
    expect(env.clients?.reduce((sum, c) => sum + c.contractedAmount, 0)).toBe(23000);

    // Pró-labore de R$ 5.000 classificado explicitamente como despesa operacional / remuneração
    const proLaboreExpense = env.expenses.find((e) => e.amount === 5000);
    expect(proLaboreExpense).toBeDefined();
    expect(proLaboreExpense?.description.toLowerCase()).toContain('pró-labore');
    expect(proLaboreExpense?.classificationNote?.toLowerCase()).not.toContain('distribuição de lucros como');

    // DRE por Regime de Competência separada e conciliada com o saldo bancário
    expect(env.dre).toBeDefined();
    expect(env.dre?.grossRevenueAccrual).toBe(23000);
    expect(env.dre?.operatingExpensesAccrual).toBe(13000);
    expect(env.dre?.ownerProLaboreIncluded).toBe(5000);
    expect(env.dre?.operatingResultAccrual).toBe(10000);
    expect(env.dre?.operatingResultAccrual).not.toBe(env.financialSummary.currentBalance);

    // Conferência da cesta IPCA-Casa de negócios
    const basketTotal = Math.round(
      env.basketItems.reduce((sum, item) => sum + item.monthlySpend, 0) * 100
    ) / 100;
    expect(basketTotal).toBe(13000);
  });

  it('Perfil 3 (Estudante — Lucas Martins): todos os totais e metas estudantis fecham com precisão exata', () => {
    const env = getDemoEnvironment('estudante');

    expect(env.meta.entityName).toBe('Lucas Martins');
    expect(env.meta.referencePeriod).toBe('Dezembro de 2026');
    expect(env.meta.salaryAmount).toBe(1000);

    expect(env.financialSummary.initialBalance).toBe(200);
    expect(env.financialSummary.expectedRevenue).toBe(1100);
    expect(env.financialSummary.receivedRevenue).toBe(1000);
    expect(env.financialSummary.pendingRevenue).toBe(100);
    expect(env.financialSummary.expectedExpenses).toBe(700);
    expect(env.financialSummary.paidExpenses).toBe(650);
    expect(env.financialSummary.pendingExpenses).toBe(50);
    expect(env.financialSummary.currentBalance).toBe(550);
    expect(env.financialSummary.projectedBalance).toBe(600);

    expect(sumAmounts(env.revenues)).toBe(1100);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Recebido'))).toBe(1000);
    expect(sumAmounts(env.revenues.filter((r) => r.status === 'Pendente'))).toBe(100);

    expect(sumAmounts(env.expenses)).toBe(700);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pago'))).toBe(650);
    expect(sumAmounts(env.expenses.filter((e) => e.status === 'Pendente'))).toBe(50);

    // Metas estudantis demonstrativas
    expect(env.goals).toHaveLength(3);
    const goalTitles = env.goals.map((g) => g.title.toLowerCase());
    expect(goalTitles.some((t) => t.includes('notebook'))).toBe(true);
    expect(goalTitles.some((t) => t.includes('curso'))).toBe(true);
    expect(goalTitles.some((t) => t.includes('reserva'))).toBe(true);

    // Conferência da cesta IPCA-Casa estudantil
    const basketTotal = Math.round(
      env.basketItems.reduce((sum, item) => sum + item.monthlySpend, 0) * 100
    ) / 100;
    expect(basketTotal).toBe(700);
  });

  it('mantém isolamento total e imutabilidade profunda (deepFreeze) entre os 3 ambientes', () => {
    const keys: DemoProfileKey[] = ['pessoal', 'negocios', 'estudante'];
    const profileIds = new Set<string>();
    const itemIds = new Set<string>();

    for (const key of keys) {
      const env = DEMO_ENVIRONMENTS[key];
      expect(Object.isFrozen(env)).toBe(true);
      expect(Object.isFrozen(env.financialSummary)).toBe(true);
      expect(Object.isFrozen(env.revenues)).toBe(true);
      expect(Object.isFrozen(env.revenues[0])).toBe(true);
      expect(Object.isFrozen(env.expenses)).toBe(true);
      expect(Object.isFrozen(env.expenses[0])).toBe(true);
      expect(Object.isFrozen(env.basketItems)).toBe(true);
      expect(Object.isFrozen(env.profile)).toBe(true);

      // Tentativa de mutação em modo estrito deve falhar
      expect(() => {
        (env.financialSummary as { currentBalance: number }).currentBalance = 999999;
      }).toThrow(TypeError);
      expect(() => {
        (env.revenues as unknown as Array<unknown>).push({ id: 'fake' });
      }).toThrow(TypeError);

      // Isolamento de IDs
      expect(profileIds.has(env.profile.id)).toBe(false);
      profileIds.add(env.profile.id);
      for (const item of env.basketItems) {
        expect(item.profileId).toBe(env.profile.id);
        expect(itemIds.has(item.id)).toBe(false);
        itemIds.add(item.id);
      }
    }
  });

  it('mapeia rotas, parsers e metadados SEO de demonstração corretamente', () => {
    expect(isDemoProfileKey('pessoal')).toBe(true);
    expect(isDemoProfileKey('negocios')).toBe(true);
    expect(isDemoProfileKey('estudante')).toBe(true);
    expect(isDemoProfileKey('invalido')).toBe(false);

    expect(parseDemoProfileFromPath('/demo')).toBeNull();
    expect(parseDemoProfileFromPath('/demo/pessoal')).toBe('pessoal');
    expect(parseDemoProfileFromPath('/demo/negocios/')).toBe('negocios');
    expect(parseDemoProfileFromPath('/demo/estudante')).toBe('estudante');
    expect(parseDemoProfileFromPath('/demo/desconhecido')).toBeNull();

    expect(mapProfileModeToDemoKey('pessoal')).toBe('pessoal');
    expect(mapProfileModeToDemoKey('familia')).toBe('pessoal');
    expect(mapProfileModeToDemoKey('negocio')).toBe('negocios');
    expect(mapProfileModeToDemoKey('estudante')).toBe('estudante');

    expect(isKnownAppRoute('/demo')).toBe(true);
    expect(isKnownAppRoute('/demo/pessoal')).toBe(true);
    expect(isKnownAppRoute('/demo/negocios')).toBe(true);
    expect(isKnownAppRoute('/demo/estudante')).toBe(true);
    expect(isKnownAppRoute('/demo/invalido')).toBe(false);
    expect(resolveSafeRoute('/demo/invalido')).toBe('/');

    expect(getRouteSeoMetadata('/demo').robots).toBe('noindex, nofollow');
    expect(getRouteSeoMetadata('/demo/pessoal').robots).toBe('noindex, nofollow');
    expect(getRouteSeoMetadata('/demo/negocios').title).toContain('Negócios');
    expect(getRouteSeoMetadata('/demo/estudante').title).toContain('Estudante');
  });
});

describe('Segurança HTTP da API de Demonstração (Somente Leitura)', () => {
  let server: http.Server | null = null;
  let baseUrl = '';

  async function startTestServer() {
    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
    });
    server = app.listen(0);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = null;
    }
  });

  it('serve os 3 perfis demonstrativos via GET com cabeçalho X-Demo-ReadOnly e retorna 404 para chave inexistente', async () => {
    await startTestServer();

    const listRes = await fetch(`${baseUrl}/api/demo/profiles`);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('x-demo-readonly')).toBe('true');
    const listBody = (await listRes.json()) as {
      readOnly: boolean;
      profiles: Array<{ key: string; isPrimaryHighlight: boolean }>;
    };
    expect(listBody.readOnly).toBe(true);
    expect(listBody.profiles.map((p) => p.key)).toEqual(['pessoal', 'negocios', 'estudante']);
    expect(listBody.profiles[0].isPrimaryHighlight).toBe(true);

    for (const key of ['pessoal', 'negocios', 'estudante'] as const) {
      const detailRes = await fetch(`${baseUrl}/api/demo/profiles/${key}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.headers.get('x-demo-readonly')).toBe('true');
      const detailBody = (await detailRes.json()) as {
        readOnly: boolean;
        environment: { key: string; financialSummary: { currentBalance: number } };
      };
      expect(detailBody.readOnly).toBe(true);
      expect(detailBody.environment.key).toBe(key);
    }

    const notFoundRes = await fetch(`${baseUrl}/api/demo/profiles/inexistente`);
    expect(notFoundRes.status).toBe(404);
  });

  it('bloqueia toda tentativa de escrita (POST, PUT, PATCH, DELETE) em /api/demo/* com HTTP 403', async () => {
    await startTestServer();

    const methods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
    const paths = ['/api/demo/profiles', '/api/demo/profiles/pessoal', '/api/demo/qualquer-rota'];

    for (const method of methods) {
      for (const path of paths) {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ description: 'Tentativa indevida', amount: 999 }),
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { code: string; error: string };
        expect(body.code).toBe('DEMO_READ_ONLY');
        expect(body.error).toContain('ambiente de demonstração');
      }
    }
  });

  it('garante que visitante em modo demonstração sem autenticação não acessa endpoints protegidos de cobrança ou privacidade', async () => {
    await startTestServer();

    const subRes = await fetch(`${baseUrl}/api/billing/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'MONTHLY' }),
    });
    expect([401, 503]).toContain(subRes.status);

    const deleteRes = await fetch(`${baseUrl}/api/privacy/delete-account`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmText: 'EXCLUIR MINHA CONTA' }),
    });
    expect([401, 503]).toContain(deleteRes.status);
  });
});
