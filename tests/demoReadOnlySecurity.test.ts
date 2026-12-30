import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DEMO_BANNER_MESSAGE,
  DemoWriteBlockedError,
  assertCanWriteData,
  canEditData,
  canWriteData,
  isDemoMode,
  isDemoPathname,
  setRuntimeDemoLock,
} from '../src/services/demoPermissions';
import {
  DEMO_BASKET_ITEMS,
  DEMO_MONTHLY_CLOSURES,
  DEMO_PLANS_A,
  DEMO_PLANS_B,
  DEMO_PLAN_C,
  StorageService,
} from '../src/services/storage';
import { FirestoreService } from '../src/services/firestore';
import {
  DEMO_ENVIRONMENTS,
  DEMO_PROFILE_ORDER,
  getDemoEnvironment,
} from '../src/config/demoEnvironments';
import type {
  BasketItem,
  ConsumptionGroup,
  EfficiencyPlanB,
  FamilyProfile,
  MonthlyClosure,
  OpportunityPlanC,
  SubstitutePlanA,
} from '../src/types';

const ROOT_DIR = path.resolve(process.cwd());

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf-8');
}

const SAMPLE_ITEM: BasketItem = {
  id: 'test-item-1',
  profileId: 'profile-paying-1',
  profileMode: 'pessoal',
  name: 'Arroz Integral 5kg',
  group: 'Alimentação e bebidas',
  classification: 'Essencial',
  monthlySpend: 92,
  oldPrice: 24.5,
  currentPrice: 28.9,
  oldPriceDate: '2025-11-01',
  currentPriceDate: '2026-11-01',
  unit: 'pct 5kg',
  active: true,
  isArchived: false,
  dataOrigin: 'usuario',
  createdAt: '2025-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const SAMPLE_PROFILE: FamilyProfile = {
  id: 'profile-paying-1',
  name: 'Família Assinante Real',
  profileMode: 'pessoal',
  membersCount: 3,
  referenceRegion: 'São Paulo - SP',
  currency: 'BRL',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const SAMPLE_GROUP: ConsumptionGroup = {
  id: 'grp-custom-test',
  name: 'Pets & Veterinário',
  description: 'Ração e consultas',
  color: '#006a61',
  icon: 'pets',
  profileMode: 'pessoal',
  isCustom: true,
  active: true,
};

const SAMPLE_PLAN_A: SubstitutePlanA = {
  id: 'sub-test-1',
  profileId: 'profile-paying-1',
  originalItemId: 'test-item-1',
  originalItemName: 'Café Premium',
  originalPrice: 32,
  substituteName: 'Café Tradicional',
  substitutePrice: 22,
  monthlySavings: 40,
  qualitativeTradeoff: 'Equivalente para uso diário',
  applied: true,
};

const SAMPLE_PLAN_B: EfficiencyPlanB = {
  id: 'eff-test-1',
  profileId: 'profile-paying-1',
  resourceName: 'Energia Elétrica',
  unit: 'kWh',
  tariffPerUnit: 0.95,
  currentConsumption: 300,
  targetConsumption: 250,
  currentSpend: 285,
  estimatedMonthlySavings: 47.5,
  progressPercent: 40,
  applied: true,
};

const SAMPLE_PLAN_C: OpportunityPlanC = {
  id: 'opp-test-1',
  profileId: 'profile-paying-1',
  monthlyInvestment: 87.5,
  nominalAnnualRate: 11.25,
  expectedAnnualInflation: 4.5,
  realAnnualYield: 6.46,
  projection12Months: 1110,
  projection24Months: 2350,
  projection36Months: 3720,
  useLinkedSavings: true,
  isSimulated: false,
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const SAMPLE_CLOSURE: MonthlyClosure = {
  id: 'cls-test-2026-11',
  profileId: 'profile-paying-1',
  monthKey: '2026-11',
  monthLabel: 'Nov/26',
  profileMode: 'pessoal',
  totalMonthlySpend: 4200,
  comparableBaseCost: 3980,
  ipcaCasaPercent: 5.53,
  ipcaOficialPercent: 4.42,
  spreadPP: 1.11,
  itemsCount: 12,
  eligibleItemsCount: 10,
  monthlyIncome: 6500,
  monthlyBalance: 2300,
  dataOrigin: 'usuario',
  closedAt: '2026-11-30',
};

describe('Segurança Crítica — Bloqueio Total do Modo Demonstração (12 Cenários Obrigatórios)', () => {
  beforeEach(() => {
    setRuntimeDemoLock(false);
  });

  afterEach(() => {
    setRuntimeDemoLock(false);
  });

  it('Cenário 1: bloqueia qualquer tentativa de alterar ou adicionar receita no modo DEMO', async () => {
    setRuntimeDemoLock(true);
    expect(isDemoMode()).toBe(true);
    expect(canEditData()).toBe(false);
    expect(canWriteData()).toBe(false);

    expect(() =>
      StorageService.saveIncome(99999, 88888, { profileId: 'profile-demo-pessoal' })
    ).toThrow(DemoWriteBlockedError);
    expect(() =>
      StorageService.addIncomeRecord({
        profileId: 'profile-demo-pessoal',
        referenceDate: '2026-11-01',
        nominalIncome: 50000,
        source: 'Hack',
      })
    ).toThrow(DemoWriteBlockedError);
    expect(() =>
      StorageService.updateIncomeRecord('inc-demo-1', { nominalIncome: 999999 })
    ).toThrow(DemoWriteBlockedError);

    await expect(
      FirestoreService.saveIncomeRange('uid-demo', 'profile-demo-pessoal', 5000, 9000)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.addIncomeRecord('uid-demo', {
        id: 'inc-hack',
        profileId: 'profile-demo-pessoal',
        referenceDate: '2026-11-01',
        nominalIncome: 12345,
        source: 'Hack',
      })
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.updateIncomeRecord('uid-demo', 'inc-demo-1', { nominalIncome: 12345 })
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 2: bloqueia qualquer tentativa de excluir ou arquivar despesa/item no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.deleteItem('item-demo-1')).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.archiveItem('item-demo-1')).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deletePriceRecord('price-demo-1')).toThrow(DemoWriteBlockedError);

    await expect(
      FirestoreService.archiveBasketItem('uid-demo', 'item-demo-1')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.deletePriceRecord('uid-demo', 'price-demo-1')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 3: bloqueia qualquer tentativa de adicionar novo lançamento ou cotação no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.saveItem(SAMPLE_ITEM)).toThrow(DemoWriteBlockedError);
    expect(() =>
      StorageService.addPriceRecord({
        itemId: 'item-demo-1',
        price: 999.99,
        referenceDate: '2026-11-20',
        origin: 'Console',
      })
    ).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.importItems([SAMPLE_ITEM])).toThrow(DemoWriteBlockedError);

    await expect(
      FirestoreService.saveBasketItem('uid-demo', SAMPLE_ITEM)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.addPriceRecord('uid-demo', {
        itemId: 'item-demo-1',
        price: 999.99,
        referenceDate: '2026-11-20',
      })
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 4: bloqueia qualquer tentativa de editar saldo ou fechamento mensal no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.saveMonthlyClosure(SAMPLE_CLOSURE)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deleteMonthlyClosure('cls-demo-1')).toThrow(DemoWriteBlockedError);

    await expect(
      FirestoreService.saveMonthlyClosure('uid-demo', SAMPLE_CLOSURE)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.deleteMonthlyClosure('uid-demo', 'cls-demo-1')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 5: bloqueia criação, edição e exclusão de metas/estratégias (Planos A, B e C) no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.savePlanA(SAMPLE_PLAN_A)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deletePlanA('sub-1')).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.savePlanB(SAMPLE_PLAN_B)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deletePlanB('eff-1')).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.savePlanC(SAMPLE_PLAN_C)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deletePlanC('profile-demo-pessoal')).toThrow(DemoWriteBlockedError);

    await expect(
      FirestoreService.saveStrategyPlanA('uid-demo', SAMPLE_PLAN_A)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.saveStrategyPlanB('uid-demo', SAMPLE_PLAN_B)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.saveStrategyPlanC('uid-demo', SAMPLE_PLAN_C)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.deleteStrategy('uid-demo', 'sub-1')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 6: bloqueia criação, edição, exclusão ou restauração de categorias no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.saveGroup(SAMPLE_GROUP)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deleteGroup('grp-1')).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.restoreDefaultGroupsForMode('pessoal')).toThrow(
      DemoWriteBlockedError
    );

    await expect(
      FirestoreService.saveConsumptionGroup('uid-demo', SAMPLE_GROUP)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.deleteConsumptionGroup('uid-demo', 'grp-1')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 7: bloqueia salvamento de formulários de perfil, questionário, termos e limpeza no modo DEMO', async () => {
    setRuntimeDemoLock(true);

    expect(() => StorageService.saveProfile(SAMPLE_PROFILE)).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.deleteProfile('profile-demo-pessoal')).toThrow(
      DemoWriteBlockedError
    );
    expect(() =>
      StorageService.saveQuestionnaireDraftLocal('uid-demo', 'profile-demo-pessoal', {
        mode: 'pessoal',
        version: '2.0.0',
        updatedAt: '2026-11-01T00:00:00.000Z',
        currentStep: 2,
      })
    ).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.clearToEmptyBasket()).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.resetToDemoData()).toThrow(DemoWriteBlockedError);
    expect(() => StorageService.restoreFullBackup({ items: [SAMPLE_ITEM] }, 'merge')).toThrow(
      DemoWriteBlockedError
    );

    await expect(
      FirestoreService.saveProfile('uid-demo', SAMPLE_PROFILE)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.saveQuestionnaireDraft('uid-demo', SAMPLE_PROFILE)
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
    await expect(
      FirestoreService.deleteAllUserFinancialData('uid-demo')
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);
  });

  it('Cenário 8: bloqueia chamadas diretas via console/serviço e congela estruturas demonstrativas em memória', () => {
    setRuntimeDemoLock(true);

    expect(() => assertCanWriteData('Execução direta via console')).toThrow(DemoWriteBlockedError);
    expect(isDemoPathname('/demo')).toBe(true);
    expect(isDemoPathname('/demo/pessoal')).toBe(true);
    expect(isDemoPathname('/painel')).toBe(false);

    // Datasets em memória devem ser estruturalmente imutáveis (Object.freeze profundo)
    expect(Object.isFrozen(DEMO_ENVIRONMENTS)).toBe(true);
    expect(Object.isFrozen(DEMO_ENVIRONMENTS.pessoal)).toBe(true);
    expect(Object.isFrozen(DEMO_ENVIRONMENTS.pessoal.financialSummary)).toBe(true);
    expect(Object.isFrozen(DEMO_ENVIRONMENTS.pessoal.revenues)).toBe(true);
    expect(Object.isFrozen(DEMO_ENVIRONMENTS.pessoal.expenses)).toBe(true);
    expect(Object.isFrozen(DEMO_BASKET_ITEMS)).toBe(true);
    expect(Object.isFrozen(DEMO_BASKET_ITEMS[0])).toBe(true);
    expect(Object.isFrozen(DEMO_PLANS_A)).toBe(true);
    expect(Object.isFrozen(DEMO_PLANS_B)).toBe(true);
    expect(Object.isFrozen(DEMO_PLAN_C)).toBe(true);
    expect(Object.isFrozen(DEMO_MONTHLY_CLOSURES)).toBe(true);

    expect(() => {
      (DEMO_ENVIRONMENTS.pessoal.financialSummary as { currentBalance: number }).currentBalance = 0;
    }).toThrow(TypeError);
    expect(() => {
      (DEMO_BASKET_ITEMS[0] as { monthlySpend: number }).monthlySpend = 999999;
    }).toThrow(TypeError);
  });

  it('Cenário 9: bloqueia requisições diretas ao Firebase (client + firestore.rules) e ao backend em modo DEMO', async () => {
    setRuntimeDemoLock(true);

    // 9a. Guardas no client SDK do Firestore
    await expect(
      FirestoreService.recordConsent('uid-demo', {
        id: 'consent-1',
        anonymousConsentId: 'anon-1',
        essenciais: true,
        analytics: false,
        marketing: false,
        cmpVersion: '1.0',
        policyVersion: '1.0',
        source: 'banner',
        decidedAt: '2026-11-01T00:00:00.000Z',
      })
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);

    await expect(
      FirestoreService.createPrivacyRequest('uid-demo', {
        requestType: 'confirmacao_acesso',
        details: 'Teste indevido em demo',
      })
    ).rejects.toBeInstanceOf(DemoWriteBlockedError);

    // 9b. Auditoria estática das Firebase Security Rules
    const rules = readWorkspaceFile('firestore.rules');
    expect(rules).toContain("request.auth.token.firebase.sign_in_provider != 'anonymous'");
    expect(rules).toContain('function isNotDemoId(id)');
    expect(rules).toContain("id.matches('^(demo|profile-demo).*')");
    expect(rules).toContain('data.isDemo == false');
    expect(rules).not.toContain("'demonstrativo'");

    // 9c. Bloqueio no backend Express para qualquer escrita com X-Demo-Mode: true ou isDemo: true
    process.env.NODE_ENV = 'test';
    const { createServerApp } = await import('../server');
    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const headerBlockedRes = await fetch(`${baseUrl}/api/billing/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Demo-Mode': 'true',
        },
        body: JSON.stringify({ planId: 'monthly' }),
      });
      expect(headerBlockedRes.status).toBe(403);
      expect(headerBlockedRes.headers.get('x-demo-readonly')).toBe('true');
      const headerBody = (await headerBlockedRes.json()) as { code: string };
      expect(headerBody.code).toBe('DEMO_READ_ONLY');

      const bodyBlockedRes = await fetch(`${baseUrl}/api/billing/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isDemo: true, planId: 'monthly' }),
      });
      expect(bodyBlockedRes.status).toBe(403);
      const bodyPayload = (await bodyBlockedRes.json()) as { code: string };
      expect(bodyPayload.code).toBe('DEMO_READ_ONLY');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Cenário 10: após tentativas de alteração e recarregamento, todos os dados da DEMO permanecem 100% intactos', () => {
    const initialSnapshots = Object.fromEntries(
      DEMO_PROFILE_ORDER.map((key) => [key, JSON.stringify(getDemoEnvironment(key))])
    );
    const initialLegacyBasket = JSON.stringify(DEMO_BASKET_ITEMS);

    setRuntimeDemoLock(true);
    const attemptedMutations = [
      () => StorageService.saveItem(SAMPLE_ITEM),
      () => StorageService.deleteItem('item-demo-1'),
      () => StorageService.saveIncome(99999, 99999, { profileId: 'profile-demo-pessoal' }),
      () => StorageService.saveMonthlyClosure(SAMPLE_CLOSURE),
      () => StorageService.savePlanA(SAMPLE_PLAN_A),
      () => StorageService.savePlanB(SAMPLE_PLAN_B),
      () => StorageService.savePlanC(SAMPLE_PLAN_C),
      () => StorageService.saveGroup(SAMPLE_GROUP),
      () => StorageService.saveProfile(SAMPLE_PROFILE),
    ];
    for (const attempt of attemptedMutations) {
      expect(attempt).toThrow(DemoWriteBlockedError);
    }

    // Simula recarregamento completo da página
    setRuntimeDemoLock(false);
    setRuntimeDemoLock(true);

    for (const key of DEMO_PROFILE_ORDER) {
      expect(JSON.stringify(getDemoEnvironment(key))).toBe(initialSnapshots[key]);
    }
    expect(JSON.stringify(DEMO_BASKET_ITEMS)).toBe(initialLegacyBasket);
  });

  it('Cenário 11: alternar perfis demonstrativos e abrir nova sessão preserva os dados originais de cada ambiente', () => {
    setRuntimeDemoLock(true);

    const pessoalFirst = getDemoEnvironment('pessoal');
    const negociosFirst = getDemoEnvironment('negocios');
    const estudanteFirst = getDemoEnvironment('estudante');

    expect(pessoalFirst.financialSummary.currentBalance).toBeGreaterThan(0);
    expect(negociosFirst.financialSummary.currentBalance).toBeGreaterThan(0);
    expect(estudanteFirst.financialSummary.currentBalance).toBeGreaterThan(0);

    // Nova sessão (re-entrada na DEMO)
    setRuntimeDemoLock(false);
    setRuntimeDemoLock(true);

    expect(getDemoEnvironment('pessoal')).toEqual(pessoalFirst);
    expect(getDemoEnvironment('negocios')).toEqual(negociosFirst);
    expect(getDemoEnvironment('estudante')).toEqual(estudanteFirst);
  });

  it('Cenário 12: usuário pagante autenticado (isDemo = false) mantém permissão total de leitura e escrita', () => {
    setRuntimeDemoLock(false);
    expect(isDemoMode()).toBe(false);
    expect(canEditData()).toBe(true);
    expect(canWriteData()).toBe(true);
    expect(() => assertCanWriteData('Escrita normal de assinante')).not.toThrow();

    // Fluxo completo de escrita para usuário pagante
    StorageService.saveProfile(SAMPLE_PROFILE);
    StorageService.setActiveProfileId(SAMPLE_PROFILE.id);
    StorageService.saveGroup(SAMPLE_GROUP);
    StorageService.saveItem(SAMPLE_ITEM);
    StorageService.saveIncome(5500, 6200, { profileId: SAMPLE_PROFILE.id });
    StorageService.savePlanA(SAMPLE_PLAN_A);
    StorageService.savePlanB(SAMPLE_PLAN_B);
    StorageService.savePlanC(SAMPLE_PLAN_C);
    StorageService.saveMonthlyClosure(SAMPLE_CLOSURE);

    expect(StorageService.getItems(SAMPLE_PROFILE.id).some((i) => i.id === SAMPLE_ITEM.id)).toBe(
      true
    );
    expect(StorageService.getPlansA(SAMPLE_PROFILE.id).some((p) => p.id === SAMPLE_PLAN_A.id)).toBe(
      true
    );
    expect(StorageService.getPlansB(SAMPLE_PROFILE.id).some((p) => p.id === SAMPLE_PLAN_B.id)).toBe(
      true
    );
    expect(StorageService.getPlanC(SAMPLE_PROFILE.id)?.id).toBe(SAMPLE_PLAN_C.id);
    expect(
      StorageService.getMonthlyClosures(SAMPLE_PROFILE.id).some((c) => c.id === SAMPLE_CLOSURE.id)
    ).toBe(true);

    // Exclusão normal pelo assinante também funciona
    StorageService.deleteItem(SAMPLE_ITEM.id);
    expect(StorageService.getItems(SAMPLE_PROFILE.id).some((i) => i.id === SAMPLE_ITEM.id)).toBe(
      false
    );
  });

  it('Auditoria de interface: banner obrigatório visível e bloqueios aplicados em todas as telas e modais do painel', () => {
    expect(DEMO_BANNER_MESSAGE).toBe(
      'Você está utilizando a versão demonstrativa do IPCA-CASA. Os dados são ilustrativos e não podem ser alterados. Assine para desbloquear todos os recursos.'
    );

    const appSource = readWorkspaceFile('src/App.tsx');
    expect(appSource).toContain('DEMO_BANNER_MESSAGE');
    expect(appSource).toContain('DemoPermissionProvider');
    expect(appSource).toContain('<PixVsCardView isDemo={isDemo} />');
    expect(appSource).toContain('!isDemo && (');

    const guardedViews = [
      'src/views/OverviewView.tsx',
      'src/views/BasketView.tsx',
      'src/views/PriceHistoryView.tsx',
      'src/views/PocketImpactView.tsx',
      'src/views/PurchasingPowerView.tsx',
      'src/views/SavingStrategiesView.tsx',
      'src/views/ReportsView.tsx',
      'src/views/SettingsView.tsx',
      'src/views/PixVsCardView.tsx',
      'src/components/DemoFinancialOverviewSection.tsx',
    ];
    for (const file of guardedViews) {
      const content = readWorkspaceFile(file);
      expect(content, `${file} deve importar demoPermissions`).toContain('demoPermissions');
      expect(content, `${file} deve aplicar disabled={isDemo}, disabled ou fieldset disabled`).toMatch(
        /disabled=\{isDemo|disabled=\{true\}|disabled=\{isDemo \|\||\bdisabled\s+aria-disabled="true"/
      );
    }

    const guardedModals = [
      'src/components/NewItemDrawer.tsx',
      'src/components/QuickPriceModal.tsx',
      'src/components/CategoryManagerModal.tsx',
      'src/components/ImportExportModal.tsx',
    ];
    for (const modalFile of guardedModals) {
      const content = readWorkspaceFile(modalFile);
      expect(content, `${modalFile} deve verificar canWriteData()`).toContain('canWriteData()');
    }
  });
});
