import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  BLUEPRINT_LIMITS,
  sanitizeFirestoreId,
  clampString,
  nonNegativeNumber,
  clampMembersCount,
  sanitizeClassification,
  buildProfileWritePayload,
  buildBasketItemWritePayload,
  buildPriceRecordWritePayload,
  buildMonthlyClosureWritePayload,
  resolveBasketItemCandidateDocIds,
  serializeQuestionnaireDataForFirestore,
  deserializeQuestionnaireDataFromFirestore,
} from '../src/services/firestore';
import {
  createDefaultEstudanteAnswers,
  createDefaultNegocioAnswers,
  createDefaultPessoalAnswers,
} from '../src/config/questionnaires';
import { handleFirestoreError, OperationType } from '../src/lib/firebase';
import type { BasketItem, FamilyProfile, MonthlyClosure, QuestionnaireDataPayload } from '../src/types';

const ROOT_DIR = path.resolve(process.cwd());
const RULES_TEXT = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf-8');
const BLUEPRINT_JSON = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'firebase-blueprint.json'), 'utf-8')
);
const SECURITY_SPEC = fs.readFileSync(path.join(ROOT_DIR, 'security_spec.md'), 'utf-8');

describe('Segurança Firestore, Blueprint e Guardrails Anti-Dirty-Dozen (IPCA-Casa)', () => {
  it('Mantém sincronismo completo entre todas as coleções do firebase-blueprint.json e firestore.rules', () => {
    const paths = Object.keys(BLUEPRINT_JSON.firestore || {});
    expect(paths.length).toBeGreaterThanOrEqual(8);

    expect(RULES_TEXT).toContain('match /users/{userId}');
    expect(RULES_TEXT).toContain('match /private/{docId}');
    expect(RULES_TEXT).toContain('match /profiles/{profileId}');
    expect(RULES_TEXT).toContain('match /basketItems/{itemId}');
    expect(RULES_TEXT).toContain('match /priceHistory/{priceId}');
    expect(RULES_TEXT).toContain('match /incomeHistory/{incomeId}');
    expect(RULES_TEXT).toContain('match /consumptionGroups/{groupId}');
    expect(RULES_TEXT).toContain('match /strategies/{strategyId}');
    expect(RULES_TEXT).toContain('match /monthlyClosures/{closureId}');
    expect(RULES_TEXT).toContain('match /consentRecords/{recordId}');
    expect(RULES_TEXT).toContain('match /termsAcceptances/{acceptanceId}');
    expect(RULES_TEXT).toContain('match /privacyRequests/{requestId}');
    expect(RULES_TEXT).toContain('match /billing/{docId}');
    expect(RULES_TEXT).toContain('match /payments/{paymentId}');
    expect(RULES_TEXT).toContain('match /orders/{orderId}');
    expect(RULES_TEXT).toContain('match /asaasCustomers/{customerId}');
    expect(RULES_TEXT).toContain('match /asaasSubscriptions/{subscriptionId}');
    expect(RULES_TEXT).toContain('match /asaasWebhookEvents/{eventId}');
    expect(RULES_TEXT).toContain('match /checkoutOrders/{orderId}');
    expect(RULES_TEXT).toContain('match /emailDispatches/{dispatchId}');
    expect(RULES_TEXT).toContain('match /coupons/{couponId}');
    expect(RULES_TEXT).toContain('match /couponReservations/{reservationId}');
    expect(RULES_TEXT).toContain('match /couponRedemptions/{redemptionId}');
    expect(BLUEPRINT_JSON.firestore['/users/{userId}/orders/{orderId}']).toBeDefined();
    expect(BLUEPRINT_JSON.firestore['/checkoutOrders/{orderId}']).toBeDefined();
    expect(BLUEPRINT_JSON.firestore['/emailDispatches/{dispatchId}']).toBeDefined();
    expect(BLUEPRINT_JSON.firestore['/coupons/{couponId}']).toBeDefined();
    expect(BLUEPRINT_JSON.firestore['/couponReservations/{reservationId}']).toBeDefined();
    expect(BLUEPRINT_JSON.firestore['/couponRedemptions/{redemptionId}']).toBeDefined();
    expect(SECURITY_SPEC).toContain('Dirty Dozen');
  });

  it('Aplica Default Deny global, exigência de email_verified e isolamento de PII em /users/{userId}/private', () => {
    expect(RULES_TEXT).toContain('match /{document=**} {\n      allow read, write: if false;\n    }');
    expect(RULES_TEXT).toContain('request.auth != null && request.auth.token.email_verified == true');
    expect(RULES_TEXT).toContain('isSignedIn() && request.auth.uid == userId');

    // PII Leak Prevention (#12) & Titular Self-Delete (Art. 18, VI LGPD)
    const usersMatchIdx = RULES_TEXT.indexOf('match /users/{userId}');
    const privateMatchIdx = RULES_TEXT.indexOf('match /private/{docId}');
    const profilesMatchIdx = RULES_TEXT.indexOf('match /profiles/{profileId}');
    const rootUserSection = RULES_TEXT.slice(usersMatchIdx, privateMatchIdx);
    const privateSection = RULES_TEXT.slice(privateMatchIdx, profilesMatchIdx);

    expect(rootUserSection).toContain('allow list: if false;');
    expect(rootUserSection).toContain('allow delete: if isOwner(userId) && isValidId(userId);');
    expect(privateSection).toContain("docId == 'account'");
    expect(privateSection).toContain('allow list: if false;');
    expect(privateSection).toContain('allow delete: if isOwner(userId) && docId == \'account\' && userExists(userId);');
  });

  it('Impõe Query Enforcer (sem get/exists em allow list) e integridade referencial nas subcoleções', () => {
    const listRules = RULES_TEXT.match(/allow list:[^\n]+/g) || [];
    expect(listRules.length).toBe(18);
    for (const rule of listRules) {
      if (!rule.includes('if false;')) {
        expect(rule).toContain('isOwner(userId)');
        expect(rule).toContain('existing().userId == request.auth.uid');
        expect(rule).not.toContain('exists(');
        expect(rule).not.toContain('get(');
      }
    }

    // Referential Integrity (#5, #6)
    expect(RULES_TEXT).toContain('profileExists(userId, incoming().profileId)');
    expect(RULES_TEXT).toContain('itemExists(userId, incoming().itemId)');
    expect(RULES_TEXT).toContain('existsAfter(/databases/$(database)/documents/users/$(userId)/basketItems/$(incoming().itemId))');
    expect(RULES_TEXT).toContain('userExists(userId)');

    // Timestamp & Immutability checks (#10, #11)
    expect(RULES_TEXT).toContain('incoming().createdAt == request.time');
    expect(RULES_TEXT).toContain('incoming().updatedAt == request.time');
    expect(RULES_TEXT).toContain('incoming().createdAt == existing().createdAt');
    expect(RULES_TEXT).toContain('incoming().userId == existing().userId');
    expect(RULES_TEXT).toContain('incoming().profileId == existing().profileId');
  });

  it('Previne ID Poisoning (#7): sanitiza path traversal, caracteres inválidos e trunca IDs > 128 chars', () => {
    const traversal = sanitizeFirestoreId('../../admin/super');
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(traversal)).toBe(true);
    expect(traversal.length).toBeLessThanOrEqual(BLUEPRINT_LIMITS.ID_MAX);
    expect(traversal).not.toContain('/');
    expect(traversal).not.toContain('.');

    const hugeId = 'x'.repeat(1500);
    const sanitizedHuge = sanitizeFirestoreId(hugeId);
    expect(sanitizedHuge.length).toBe(128);
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(sanitizedHuge)).toBe(true);

    const emptyOnlySymbols = sanitizeFirestoreId('///...!!!', 'item');
    expect(emptyOnlySymbols.startsWith('item_')).toBe(true);
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(emptyOnlySymbols)).toBe(true);
  });

  it('Previne Payload Exhaustion (#8) e Type Confusion (#9) alinhados ao Blueprint', () => {
    const propsBasket = BLUEPRINT_JSON.entities.BasketItem.properties;
    expect(BLUEPRINT_LIMITS.ITEM_NAME_MAX).toBe(propsBasket.name.maxLength);
    expect(BLUEPRINT_LIMITS.ITEM_DESC_MAX).toBe(propsBasket.description.maxLength);
    expect(BLUEPRINT_LIMITS.NOTES_MAX).toBe(propsBasket.notes.maxLength);
    expect(BLUEPRINT_LIMITS.UNIT_MAX).toBe(propsBasket.unit.maxLength);

    const oversized = 'A'.repeat(5000);
    expect(clampString(oversized, BLUEPRINT_LIMITS.NOTES_MAX).length).toBe(1000);

    expect(nonNegativeNumber(-50, 0)).toBe(0);
    expect(nonNegativeNumber('abc', 0)).toBe(0);
    expect(nonNegativeNumber(Number.POSITIVE_INFINITY, 0)).toBe(0);
    expect(nonNegativeNumber('42.5', 0)).toBe(42.5);

    expect(clampMembersCount(0)).toBe(1);
    expect(clampMembersCount(120)).toBe(50);
    expect(clampMembersCount(3.6)).toBe(4);

    expect(sanitizeClassification('VIP')).toBe('Não classificado');
    expect(sanitizeClassification('Essencial')).toBe('Essencial');
    expect(sanitizeClassification('Supérfluo')).toBe('Supérfluo');
  });

  it('Constrói payloads seguros de FamilyProfile com isolamento Anti-Update-Gap e sem Ghost Fields (#4, #11)', () => {
    const dirtyProfile = {
      id: '../../hacked-profile',
      name: '  Família Silva  ' + 'Z'.repeat(300),
      membersCount: 99,
      referenceRegion: 'Brasil',
      currency: 'BRL',
      isDemo: true, // Tenta falsificar flag demo em perfil de nuvem
      isAdmin: true, // Ghost field
      createdAt: '2020-01-01',
      updatedAt: '2020-01-01',
    } as unknown as FamilyProfile;

    const createPayload = buildProfileWritePayload(dirtyProfile, 'uid_abc', true);
    expect(Object.keys(createPayload).sort()).toEqual([
      'createdAt',
      'currency',
      'id',
      'isDemo',
      'membersCount',
      'name',
      'referenceRegion',
      'updatedAt',
      'userId',
    ]);
    expect(createPayload.userId).toBe('uid_abc');
    expect(createPayload.isDemo).toBe(false);
    expect(createPayload.membersCount).toBe(50);
    expect((createPayload.name as string).length).toBe(BLUEPRINT_LIMITS.PROFILE_NAME_MAX);
    expect('isAdmin' in createPayload).toBe(false);

    const updatePayload = buildProfileWritePayload(dirtyProfile, 'uid_abc', false);
    expect(Object.keys(updatePayload).sort()).toEqual([
      'currency',
      'membersCount',
      'name',
      'referenceRegion',
      'updatedAt',
    ]);
    // Campos imutáveis nunca devem entrar no updateDoc
    expect('id' in updatePayload).toBe(false);
    expect('userId' in updatePayload).toBe(false);
    expect('createdAt' in updatePayload).toBe(false);
    expect('isDemo' in updatePayload).toBe(false);

    // Suporte a Modo Negócio, Estudante e limite de alerta de aumento de preços
    const bizProfile: FamilyProfile = {
      ...dirtyProfile,
      profileMode: 'negocio',
      priceAlertThresholdPercent: 12.5,
      suppliers: ['Moinho Paulista', 'EmbalaSul'],
      reportedMonthlySurplus: 2400,
      surplusFrequency: 'as_vezes',
      estimatedMonthlyExpenses: 5600,
    };
    const bizPayload = buildProfileWritePayload(bizProfile, 'uid_abc', true);
    expect(bizPayload.profileMode).toBe('negocio');
    expect(bizPayload.priceAlertThresholdPercent).toBe(12.5);
    expect(bizPayload.suppliers).toEqual(['Moinho Paulista', 'EmbalaSul']);
    expect(bizPayload.reportedMonthlySurplus).toBe(2400);
    expect(bizPayload.surplusFrequency).toBe('as_vezes');
    expect(bizPayload.estimatedMonthlyExpenses).toBe(5600);

    const studentProfile: FamilyProfile = {
      ...dirtyProfile,
      profileMode: 'estudante',
      hasNoOwnIncome: true,
      surplusFrequency: 'sem_renda_propria',
      onboardingStatus: 'completed',
      onboardingStep: 5,
    };
    const studentPayload = buildProfileWritePayload(studentProfile, 'uid_abc', true);
    expect(studentPayload.profileMode).toBe('estudante');
    expect(studentPayload.hasNoOwnIncome).toBe(true);
    expect(studentPayload.surplusFrequency).toBe('sem_renda_propria');
    expect(studentPayload.onboardingStatus).toBe('completed');
    expect(studentPayload.onboardingStep).toBe(5);
  });

  it('Aceita modalidade estudante em firestore.rules e firebase-blueprint.json e preserva round-trip de questionnaireData', () => {
    expect(RULES_TEXT).toContain("'estudante'");
    expect(BLUEPRINT_JSON.entities.FamilyProfile.properties.profileMode.enum).toEqual([
      'pessoal',
      'negocio',
      'estudante',
    ]);
    expect(BLUEPRINT_JSON.entities.MonthlyClosure.properties.profileMode.enum).toEqual([
      'pessoal',
      'negocio',
      'estudante',
    ]);

    const qdPessoal: QuestionnaireDataPayload = {
      mode: 'pessoal',
      version: '2.0.0',
      updatedAt: '2026-11-16T12:00:00.000Z',
      currentStep: 5,
      pessoal: {
        ...createDefaultPessoalAnswers(3),
        currentMonthlyIncome: 6500,
        categoryEstimates: { 'Alimentação': 1800, 'Moradia e aluguel': 2100 },
        itemEntries: [
          {
            id: 'q1',
            name: 'Arroz 5kg',
            category: 'Alimentação',
            unit: 'pct 5kg',
            quantity: 2,
            currentPrice: 28.9,
            oldPrice: 24.5,
          },
        ],
      },
    };
    const serializedPessoal = serializeQuestionnaireDataForFirestore(qdPessoal);
    const deserializedPessoal = deserializeQuestionnaireDataFromFirestore(serializedPessoal);
    expect(deserializedPessoal?.mode).toBe('pessoal');
    expect(deserializedPessoal?.pessoal?.currentMonthlyIncome).toBe(6500);
    expect(deserializedPessoal?.pessoal?.categoryEstimates['Alimentação']).toBe(1800);
    expect(deserializedPessoal?.pessoal?.itemEntries[0]?.name).toBe('Arroz 5kg');

    const qdNegocio: QuestionnaireDataPayload = {
      mode: 'negocio',
      version: '2.0.0',
      updatedAt: '2026-11-16T12:00:00.000Z',
      currentStep: 5,
      negocio: {
        ...createDefaultNegocioAnswers('Padaria Central'),
        currentMonthlyRevenue: 24000,
        suppliers: ['Moinho Paulista'],
      },
    };
    const deserializedNegocio = deserializeQuestionnaireDataFromFirestore(
      serializeQuestionnaireDataForFirestore(qdNegocio)
    );
    expect(deserializedNegocio?.negocio?.businessName).toBe('Padaria Central');
    expect(deserializedNegocio?.negocio?.suppliers).toEqual(['Moinho Paulista']);

    const qdEstudante: QuestionnaireDataPayload = {
      mode: 'estudante',
      version: '2.0.0',
      updatedAt: '2026-11-16T12:00:00.000Z',
      currentStep: 5,
      estudante: {
        ...createDefaultEstudanteAnswers(),
        hasNoOwnIncome: true,
        currentMonthlyIncome: null,
      },
    };
    const deserializedEstudante = deserializeQuestionnaireDataFromFirestore(
      serializeQuestionnaireDataForFirestore(qdEstudante)
    );
    expect(deserializedEstudante?.estudante?.hasNoOwnIncome).toBe(true);
    expect(deserializedEstudante?.estudante?.currentMonthlyIncome).toBeNull();
  });

  it('Constrói payloads seguros de BasketItem respeitando chaves permitidas em create/update e campos por modalidade', () => {
    const item: BasketItem = {
      id: 'item_01',
      profileId: 'prof_01',
      profileMode: 'negocio',
      name: 'Café Torrado',
      group: 'Matéria-prima',
      classification: 'Essencial',
      monthlySpend: -10, // valor inválido negativo deve virar 0
      oldPrice: 18.5,
      currentPrice: 24.9,
      oldPriceDate: '2024-01-01',
      currentPriceDate: '2025-01-01',
      unit: 'kg',
      supplierName: 'Torrefação Sul',
      paidDirectly: false,
      notes: 'X'.repeat(2500),
      active: true,
      isArchived: false,
      createdAt: '2024-01-01',
      updatedAt: '2025-01-01',
    };

    const createPayload = buildBasketItemWritePayload(item, 'uid_1', true);
    expect(createPayload.userId).toBe('uid_1');
    expect(createPayload.profileId).toBe('prof_01');
    expect(createPayload.profileMode).toBe('negocio');
    expect(createPayload.supplierName).toBe('Torrefação Sul');
    expect(createPayload.paidDirectly).toBe(false);
    expect(createPayload.monthlySpend).toBe(0);
    expect((createPayload.notes as string).length).toBe(BLUEPRINT_LIMITS.NOTES_MAX);

    const updatePayload = buildBasketItemWritePayload(item, 'uid_1', false);
    expect('id' in updatePayload).toBe(false);
    expect('userId' in updatePayload).toBe(false);
    expect('profileId' in updatePayload).toBe(false);
    expect('createdAt' in updatePayload).toBe(false);
    expect('description' in updatePayload).toBe(false);
    expect(updatePayload.supplierName).toBe('Torrefação Sul');
  });

  it('Constrói payloads seguros de PriceRecord estritamente alinhados ao Blueprint e às chaves permitidas em firestore.rules', () => {
    const priceSchema = BLUEPRINT_JSON.entities.PriceRecord;
    const allowedKeys = Object.keys(priceSchema.properties);
    const requiredKeys: string[] = priceSchema.required;

    const payload = buildPriceRecordWritePayload(
      {
        id: 'price_1794513530763_h2w0or',
        profileId: 'prof_8Zpz6IkKLKSqlnfoMmk7zR4I69f2',
        itemId: 'item-1794513530-abcd',
        price: 24.9,
        referenceDate: '2026-11-12',
        unit: 'unidade',
        supplierName: 'Atacadão Regional',
        dataOrigin: 'usuario',
        source: 'Atualização da Cesta',
      },
      '8Zpz6IkKLKSqlnfoMmk7zR4I69f2',
      true
    );

    for (const reqKey of requiredKeys) {
      expect(reqKey in payload).toBe(true);
    }
    for (const key of Object.keys(payload)) {
      expect(allowedKeys).toContain(key);
    }
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(String(payload.id))).toBe(true);
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(String(payload.itemId))).toBe(true);
    expect(payload.userId).toBe('8Zpz6IkKLKSqlnfoMmk7zR4I69f2');
    expect(payload.price).toBe(24.9);
    expect(payload.referenceDate).toBe('2026-11-12');
    expect(payload.supplierName).toBe('Atacadão Regional');
    expect(payload.dataOrigin).toBe('usuario');
  });

  it('Emite erro JSON estruturado no handleFirestoreError para auditoria de permissões', () => {
    let thrownMessage = '';
    try {
      handleFirestoreError(
        new Error('Missing or insufficient permissions.'),
        OperationType.WRITE,
        'users/u1/basketItems/i1'
      );
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }

    const parsed = JSON.parse(thrownMessage);
    expect(parsed.error).toContain('insufficient permissions');
    expect(parsed.operationType).toBe('write');
    expect(parsed.path).toBe('users/u1/basketItems/i1');
    expect(parsed.authInfo).toBeDefined();
    expect(Array.isArray(parsed.authInfo.providerInfo)).toBe(true);
  });

  it('Constrói payloads seguros de MonthlyClosure alinhados ao Blueprint e às chaves permitidas em firestore.rules', () => {
    const closureSchema = BLUEPRINT_JSON.entities.MonthlyClosure;
    const allowedKeys = Object.keys(closureSchema.properties);
    const requiredKeys: string[] = closureSchema.required;

    const closure: MonthlyClosure = {
      id: 'cls_prof1_2026_10',
      profileId: 'prof_1',
      monthKey: '2026-10',
      monthLabel: 'Out/26',
      profileMode: 'estudante',
      totalMonthlySpend: 1200,
      comparableBaseCost: 1120,
      ipcaCasaPercent: 7.14,
      ipcaOficialPercent: 4.34,
      spreadPP: 2.8,
      itemsCount: 8,
      eligibleItemsCount: 8,
      monthlyIncome: 1500,
      monthlyBalance: 300,
      topCategory: 'Alimentação e Lanches',
      topDriverName: 'Bandeco / Almoço',
      topDriverChangePercent: 12.5,
      priceEffectReais: 80,
      quantityEffectReais: 0,
      mixEffectReais: 0,
      ibgeSourceMode: 'live',
      ibgeReferenceMonth: 'Out/26',
      dataOrigin: 'usuario',
      notes: 'Fechamento estudantil',
      closedAt: '2026-10-31',
    };

    const createPayload = buildMonthlyClosureWritePayload(closure, 'uid_1', true);
    for (const reqKey of requiredKeys) {
      expect(reqKey in createPayload).toBe(true);
    }
    for (const key of Object.keys(createPayload)) {
      expect(allowedKeys).toContain(key);
    }
    expect(createPayload.profileMode).toBe('estudante');
    expect(createPayload.monthKey).toBe('2026-10');

    const updatePayload = buildMonthlyClosureWritePayload(closure, 'uid_1', false);
    expect('id' in updatePayload).toBe(false);
    expect('userId' in updatePayload).toBe(false);
    expect('profileId' in updatePayload).toBe(false);
    expect('monthKey' in updatePayload).toBe(false);
    expect('createdAt' in updatePayload).toBe(false);
  });

  it('Garante imutabilidade de consentRecords/termsAcceptances e transição restrita em privacyRequests nas regras LGPD', () => {
    const consentIdx = RULES_TEXT.indexOf('match /consentRecords/{recordId}');
    const termsIdx = RULES_TEXT.indexOf('match /termsAcceptances/{acceptanceId}');
    const requestsIdx = RULES_TEXT.indexOf('match /privacyRequests/{requestId}');

    const consentSection = RULES_TEXT.slice(consentIdx, termsIdx);
    const termsSection = RULES_TEXT.slice(termsIdx, requestsIdx);
    const requestsSection = RULES_TEXT.slice(requestsIdx);

    expect(consentSection).toContain('allow update: if false;');
    expect(consentSection).toContain('isValidConsentRecord(incoming(), userId, recordId)');
    expect(RULES_TEXT).toContain('data.essenciais == true');

    expect(termsSection).toContain('allow update: if false;');
    expect(termsSection).toContain('isValidTermsAcceptance(incoming(), userId, acceptanceId)');
    expect(RULES_TEXT).toContain('data.acceptedTerms == true');
    expect(RULES_TEXT).toContain('data.acceptedPrivacy == true');

    expect(requestsSection).toContain("incoming().status == 'registrada'");
    expect(requestsSection).toContain("!('resolutionNote' in incoming())");
    expect(requestsSection).toContain("existing().status in ['registrada', 'em_analise']");
    expect(requestsSection).toContain("incoming().status == 'cancelada'");
    expect(requestsSection).toContain("affectedKeys().hasOnly(['status', 'updatedAt'])");
  });

  it('Bloqueia escrita direta do cliente em billing/payments e leitura/escrita em coleções internas do Asaas', () => {
    const billingIdx = RULES_TEXT.indexOf('match /billing/{docId}');
    const paymentsIdx = RULES_TEXT.indexOf('match /payments/{paymentId}');
    const asaasCustIdx = RULES_TEXT.indexOf('match /asaasCustomers/{customerId}');
    const asaasSubIdx = RULES_TEXT.indexOf('match /asaasSubscriptions/{subscriptionId}');
    const asaasHookIdx = RULES_TEXT.indexOf('match /asaasWebhookEvents/{eventId}');

    const billingSection = RULES_TEXT.slice(billingIdx, paymentsIdx);
    const paymentsSection = RULES_TEXT.slice(paymentsIdx, asaasCustIdx);
    const serverOnlySection = RULES_TEXT.slice(asaasCustIdx);

    expect(billingSection).toContain("docId == 'subscription'");
    expect(billingSection).toContain('allow list: if false;');
    expect(billingSection).toContain('allow create, update, delete: if false;');

    expect(paymentsSection).toContain('isOwner(userId) && existing().userId == request.auth.uid');
    expect(paymentsSection).toContain('allow create, update, delete: if false;');

    expect(asaasSubIdx).toBeGreaterThan(asaasCustIdx);
    expect(asaasHookIdx).toBeGreaterThan(asaasSubIdx);
    expect(serverOnlySection).toContain('allow read, write: if false;');

    const couponsIdx = RULES_TEXT.indexOf('match /coupons/{couponId}');
    const reservationsIdx = RULES_TEXT.indexOf('match /couponReservations/{reservationId}');
    const redemptionsIdx = RULES_TEXT.indexOf('match /couponRedemptions/{redemptionId}');
    const ordersIdx = RULES_TEXT.indexOf('match /orders/{orderId}');
    const checkoutOrdersIdx = RULES_TEXT.indexOf('match /checkoutOrders/{orderId}');
    const emailDispatchesIdx = RULES_TEXT.indexOf('match /emailDispatches/{dispatchId}');
    expect(ordersIdx).toBeGreaterThan(paymentsIdx);
    expect(checkoutOrdersIdx).toBeGreaterThan(ordersIdx);
    expect(emailDispatchesIdx).toBeGreaterThan(checkoutOrdersIdx);
    expect(asaasCustIdx).toBeGreaterThan(emailDispatchesIdx);
    expect(RULES_TEXT.slice(ordersIdx, checkoutOrdersIdx)).toContain('allow create, update, delete: if false;');
    expect(RULES_TEXT.slice(checkoutOrdersIdx, emailDispatchesIdx)).toContain('allow read, write: if false;');
    expect(RULES_TEXT.slice(emailDispatchesIdx, asaasCustIdx)).toContain('allow read, write: if false;');
    expect(couponsIdx).toBeGreaterThan(asaasHookIdx);
    expect(reservationsIdx).toBeGreaterThan(couponsIdx);
    expect(redemptionsIdx).toBeGreaterThan(reservationsIdx);
    expect(RULES_TEXT.slice(couponsIdx, reservationsIdx)).toContain('allow read, write: if false;');
    expect(RULES_TEXT.slice(reservationsIdx, redemptionsIdx)).toContain('allow read, write: if false;');
    expect(RULES_TEXT.slice(redemptionsIdx)).toContain('allow read, write: if false;');
  });

  it('Resolve candidatos de ID para arquivamento/exclusão e normaliza dataOrigin demonstrativo em escritas de nuvem', () => {
    // IDs válidos com underscore no final devem ser tentados primeiro sem mutação, mantendo fallback sanitizado
    const trailingUnderscoreCandidates = resolveBasketItemCandidateDocIds('item_exp_123_pix_');
    expect(trailingUnderscoreCandidates).toEqual(['item_exp_123_pix_', 'item_exp_123_pix']);

    // IDs padrão sem caracteres especiais geram candidato único
    expect(resolveBasketItemCandidateDocIds('item_arroz_5kg')).toEqual(['item_arroz_5kg']);

    // IDs com caracteres inválidos caem no ID sanitizado compatível com isValidId
    const dirtyCandidates = resolveBasketItemCandidateDocIds('item.com/espaco');
    expect(dirtyCandidates.length).toBe(1);
    expect(BLUEPRINT_LIMITS.ID_REGEX.test(dirtyCandidates[0])).toBe(true);

    // Payload de escrita na nuvem nunca pode enviar dataOrigin='demonstrativo' (rejeitado por firestore.rules)
    const basketPayload = buildBasketItemWritePayload(
      {
        id: 'item_demo_origin',
        profileId: 'prof_real',
        name: 'Arroz 5kg',
        group: 'Alimentação e bebidas',
        classification: 'Essencial',
        monthlySpend: 32,
        oldPrice: 28,
        currentPrice: 32,
        oldPriceDate: '2026-01-01',
        currentPriceDate: '2026-02-01',
        unit: 'kg',
        dataOrigin: 'demonstrativo',
        active: true,
        isArchived: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      'uid_abc',
      true
    );
    expect(basketPayload.dataOrigin).toBe('usuario');
  });
});
