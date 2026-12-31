import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BasketItem,
  FamilyProfile,
  ImportedDocumentRecord,
  IncomeRecord,
  PriceRecord,
} from '../src/types';

// ---------------------------------------------------------------------------
// In-Memory Firestore Mock que aplica as regras críticas de firestore.rules:
// - profileExists(userId, profileId) em basketItems, incomeHistory, importedDocuments
// - itemExists(userId, itemId) em priceHistory
// - allow update: if false em importedDocuments
// - regex de storagePath em importedDocuments
// ---------------------------------------------------------------------------
const firestoreStore = new Map<string, Record<string, unknown>>();
let injectedFailPredicate: ((path: string, op: 'set' | 'update' | 'batch') => Error | null) | null = null;

function enforceSimulatedFirestoreRules(
  path: string,
  data: Record<string, unknown>,
  isCreate: boolean
): void {
  const parts = path.split('/');
  if (parts.length !== 4 || parts[0] !== 'users') return;
  const [, uid, col, docId] = parts;

  if (col === 'importedDocuments' && !isCreate) {
    throw new Error('FirebaseError: Missing or insufficient permissions. (importedDocuments allow update: if false)');
  }

  if (
    isCreate &&
    (col === 'basketItems' || col === 'incomeHistory' || col === 'importedDocuments')
  ) {
    const profileId = String(data.profileId || '');
    const profilePath = `users/${uid}/profiles/${profileId}`;
    if (!firestoreStore.has(profilePath)) {
      throw new Error(
        `FirebaseError: Missing or insufficient permissions. (profileExists failed for ${profilePath})`
      );
    }
  }

  if (isCreate && col === 'priceHistory') {
    const itemId = String(data.itemId || '');
    const itemPath = `users/${uid}/basketItems/${itemId}`;
    if (!firestoreStore.has(itemPath)) {
      throw new Error(
        `FirebaseError: Missing or insufficient permissions. (itemExists failed for ${itemPath})`
      );
    }
  }

  if (col === 'importedDocuments' && typeof data.storagePath === 'string') {
    const re = new RegExp(`^users/${uid}/importedDocuments/[a-zA-Z0-9_-]+/[^/]+$`);
    if (!re.test(data.storagePath)) {
      throw new Error(
        `FirebaseError: Missing or insufficient permissions. (invalid storagePath: ${data.storagePath})`
      );
    }
  }

  if (isCreate && data.id !== docId) {
    throw new Error(`FirebaseError: Missing or insufficient permissions. (id mismatch: ${String(data.id)} !== ${docId})`);
  }
}

vi.mock('../src/lib/firebase', () => ({
  db: { __mockDb: true },
  OperationType: {
    CREATE: 'create',
    UPDATE: 'update',
    DELETE: 'delete',
    LIST: 'list',
    GET: 'get',
    WRITE: 'write',
  },
  handleFirestoreError: (error: unknown, _op: string, _path: string) => {
    if (error instanceof Error) throw error;
    throw new Error(String(error));
  },
}));

vi.mock('firebase/firestore', () => {
  const makeRef = (_db: unknown, path: string) => ({ path });
  const serverTimestamp = () => ({ __ts: new Date().toISOString() });

  const getDoc = async (ref: { path: string }) => {
    const found = firestoreStore.get(ref.path);
    return {
      exists: () => Boolean(found),
      data: () => (found ? { ...found } : undefined),
      id: ref.path.split('/').pop() || '',
      ref,
    };
  };

  const setDoc = async (ref: { path: string }, payload: Record<string, unknown>) => {
    if (injectedFailPredicate) {
      const injected = injectedFailPredicate(ref.path, 'set');
      if (injected) throw injected;
    }
    const alreadyExists = firestoreStore.has(ref.path);
    enforceSimulatedFirestoreRules(ref.path, payload, !alreadyExists);
    firestoreStore.set(ref.path, { ...payload });
  };

  const updateDoc = async (ref: { path: string }, payload: Record<string, unknown>) => {
    if (injectedFailPredicate) {
      const injected = injectedFailPredicate(ref.path, 'update');
      if (injected) throw injected;
    }
    const existing = firestoreStore.get(ref.path);
    if (!existing) {
      throw new Error(`NOT_FOUND: ${ref.path}`);
    }
    enforceSimulatedFirestoreRules(ref.path, { ...existing, ...payload }, false);
    firestoreStore.set(ref.path, { ...existing, ...payload });
  };

  const writeBatch = () => {
    const ops: Array<{ kind: 'set' | 'update' | 'delete'; path: string; payload?: Record<string, unknown> }> = [];
    return {
      set: (ref: { path: string }, payload: Record<string, unknown>) => {
        ops.push({ kind: 'set', path: ref.path, payload });
      },
      update: (ref: { path: string }, payload: Record<string, unknown>) => {
        ops.push({ kind: 'update', path: ref.path, payload });
      },
      delete: (ref: { path: string }) => {
        ops.push({ kind: 'delete', path: ref.path });
      },
      commit: async () => {
        // Atomicidade: valida tudo antes de aplicar
        for (const op of ops) {
          if (injectedFailPredicate) {
            const injected = injectedFailPredicate(op.path, 'batch');
            if (injected) throw injected;
          }
          if (op.kind === 'set' && op.payload) {
            const alreadyExists = firestoreStore.has(op.path);
            enforceSimulatedFirestoreRules(op.path, op.payload, !alreadyExists);
          } else if (op.kind === 'update' && op.payload) {
            const existing = firestoreStore.get(op.path);
            if (!existing) throw new Error(`NOT_FOUND: ${op.path}`);
            enforceSimulatedFirestoreRules(op.path, { ...existing, ...op.payload }, false);
          }
        }
        for (const op of ops) {
          if (op.kind === 'set' && op.payload) {
            firestoreStore.set(op.path, { ...op.payload });
          } else if (op.kind === 'update' && op.payload) {
            const existing = firestoreStore.get(op.path) || {};
            firestoreStore.set(op.path, { ...existing, ...op.payload });
          } else if (op.kind === 'delete') {
            firestoreStore.delete(op.path);
          }
        }
      },
    };
  };

  return {
    Timestamp: { now: () => ({ toDate: () => new Date() }) },
    collection: (_db: unknown, path: string) => ({ path }),
    deleteDoc: async (ref: { path: string }) => {
      firestoreStore.delete(ref.path);
    },
    doc: makeRef,
    getDoc,
    getDocs: async () => ({ docs: [] }),
    limit: () => ({}),
    onSnapshot: () => () => {},
    query: () => ({}),
    serverTimestamp,
    setDoc,
    updateDoc,
    where: () => ({}),
    writeBatch,
  };
});

import {
  FirestoreService,
  SmartImportPersistError,
  formatFirestoreWriteErrorMessage,
} from '../src/services/firestore';
import { buildSmartImportAreaCommitBundle } from '../src/services/smartImport/commitPipeline';
import { parseBrazilianBankStatementText } from '../src/services/smartImport/parsers';
import { processBasketEconomics } from '../src/services/economics';
import {
  mapSmartCategoryToEstablishmentDivision,
  resolveBasketItemDetailLevel,
  resolveBasketItemDivision,
} from '../src/services/basketCatalog';
import { getDefaultGroupsForMode } from '../src/services/storage';
import type { ProcessedImportDocumentSummary } from '../src/types';

const TEST_USER_ID = 'uid_real_user_001';
const TEST_PROFILE: FamilyProfile = {
  id: 'prof_uid_real_user_001',
  name: 'Família Real Teste',
  membersCount: 3,
  referenceRegion: 'São Paulo',
  currency: 'BRL',
  profileMode: 'pessoal',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function readCollectionFromStore<T>(uid: string, col: string): T[] {
  const prefix = `users/${uid}/${col}/`;
  const results: T[] = [];
  for (const [path, data] of firestoreStore.entries()) {
    if (path.startsWith(prefix)) {
      results.push(data as unknown as T);
    }
  }
  return results;
}

describe('Integração Ponta a Ponta: Confirmar e Integrar ao Controle Financeiro (Gastos + Minha Cesta + Firestore)', () => {
  beforeEach(() => {
    firestoreStore.clear();
    injectedFailPredicate = null;
  });

  it('salva TODAS as movimentações válidas no Firestore (criando perfil se ausente), preserva edições da Revisão Simplificada e alimenta Gastos e Minha Cesta após recarregamento', async () => {
    // 1. Extração de um extrato real com múltiplas saídas, 1 transferência interna, 1 fatura e 1 entrada
    const statementText = [
      'BANCO NUBANK S.A.',
      'EXTRATO CONTA CORRENTE - MARÇO 2026',
      '02/03/2026  SALARIO EMPRESA HORIZONTE LTDA          +5.800,00',
      '03/03/2026  ATACADAO SUPERMERCADO LTDA              -412,80',
      '05/03/2026  DROGA RAIA FILIAL 42                    -89,50',
      '07/03/2026  POSTO IPIRANGA CENTRO                   -210,00',
      '10/03/2026  MERCADINHO DO BAIRRO XYZ                -145,20',
      '14/03/2026  PIX MESMA TITULARIDADE CONTA RESERVA    -500,00',
      '18/03/2026  PAGAMENTO FATURA CARTAO NUBANK          -950,00',
      '22/03/2026  COMPRA PADARIA SOL NASCENTE             -38,40',
      '22/03/2026  COMPRA PADARIA SOL NASCENTE             -38,40',
    ].join('\n');

    const parsed = parseBrazilianBankStatementText({
      text: statementText,
      sourceDocId: 'doc_extrato_mar_2026',
      sourceFileName: 'extrato-marco-2026.pdf',
    });

    // 2. Simula separação saídas vs entradas (mesma lógica do smartImportService) e edição manual na tela "REVISÃO SIMPLIFICADA":
    //    Usuário altera "MERCADINHO DO BAIRRO XYZ" (antes 'Outros' / 'nao_identificado') para 'Supermercado'
    const reviewedExpenses = parsed.expenses
      .filter((e) => e.movementType !== 'credito')
      .map((exp) => {
        if (exp.description.toUpperCase().includes('MERCADINHO DO BAIRRO')) {
          const nextCat = 'Supermercado' as const;
          return {
            ...exp,
            category: nextCat,
            establishmentDivision: mapSmartCategoryToEstablishmentDivision(nextCat, exp.description),
            classificationSource: 'user_learned' as const,
            classificationConfirmed: true,
            needsReview: false,
          };
        }
        return exp;
      });

    // Usuário confirma a entrada de salário na revisão
    const reviewedInflows = parsed.expenses
      .filter((e) => e.movementType === 'credito')
      .map((cred) => ({
        id: `inf_${cred.id}`,
        date: cred.date,
        description: cred.description,
        amount: cred.amount,
        inflowKind: 'salario' as const,
        institution: cred.institution,
        sourceDocId: cred.sourceDocId,
        sourceFileName: cred.sourceFileName,
        isInternalTransfer: false,
        missingFields: [],
        confidence: 'alta' as const,
        confirmed: true,
      }));

    const docSummary: ProcessedImportDocumentSummary = {
      id: 'doc_extrato_mar_2026',
      fileName: 'extrato-marco-2026.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 18420,
      fileHash: 'sha256_extrato_mar_2026_real',
      documentType: 'extrato_pdf',
      status: 'processado',
      processingStatus: 'concluido',
      processingMethod: 'pdf_texto',
      extractedProductsCount: 0,
      extractedExpensesCount: reviewedExpenses.length,
      extractedSalariesCount: reviewedInflows.length,
      warnings: [],
    };

    // 3. Executa buildSmartImportAreaCommitBundle (mesma função disparada pelo botão "Confirmar e Integrar")
    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [],
      expenses: reviewedExpenses,
      recurrences: [],
      inflows: reviewedInflows,
      crossMatches: [],
      documents: [docSummary],
      existingItems: [],
      existingIncomeRecords: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    // Deve ter 6 despesas válidas (inclui as 2 compras reais no mesmo dia na Padaria!)
    // e ignorar 1 transferência interna + 1 pagamento de fatura
    expect(bundle.itemsToSave.length).toBe(6);
    expect(bundle.incomeRecordsToSave.length).toBe(1);
    expect(bundle.stats.ignoredTransfersCount).toBe(1);
    expect(bundle.stats.ignoredCardBillsCount).toBe(1);
    expect(bundle.stats.totalImportedTransactionsCount).toBe(7);

    // Verifica que a edição manual em Revisão Simplificada foi preservada para Gastos e Minha Cesta
    const mercadinhoItem = bundle.itemsToSave.find((it) =>
      `${it.name} ${it.supplierName || ''}`.toUpperCase().includes('MERCADINHO DO BAIRRO')
    );
    expect(mercadinhoItem).toBeDefined();
    expect(mercadinhoItem?.group).toBe('Alimentação e bebidas');
    expect(mercadinhoItem?.subcategory).toBe('Supermercado');
    expect(mercadinhoItem?.establishmentDivision).toBe('supermercado_alimentacao');
    expect(mercadinhoItem?.detailLevel).toBe('general_purchase');

    // 4. Persiste no Firestore (mesmo com o documento de perfil ainda inexistente — testa a correção crítica!)
    expect(firestoreStore.has(`users/${TEST_USER_ID}/profiles/${TEST_PROFILE.id}`)).toBe(false);

    const persistResult = await FirestoreService.saveSmartImportBundle({
      userId: TEST_USER_ID,
      profileId: TEST_PROFILE.id,
      profile: TEST_PROFILE,
      consumptionGroups: bundle.consumptionGroups,
      items: bundle.itemsToSave,
      priceRecords: bundle.priceRecordsToSave,
      incomeRecords: bundle.incomeRecordsToSave,
      importedDocuments: bundle.importedDocuments,
    });

    expect(persistResult.partialFailure).toBe(false);
    expect(persistResult.failures).toHaveLength(0);
    expect(persistResult.savedItemIds).toHaveLength(6);
    expect(persistResult.savedIncomeIds).toHaveLength(1);
    expect(persistResult.savedDocumentIds).toHaveLength(1);

    // 5. Simula RECARREGAMENTO DA PÁGINA e NOVO LOGIN lendo 100% direto do Firestore persistido
    const reloadedItems = readCollectionFromStore<BasketItem>(TEST_USER_ID, 'basketItems').filter(
      (it) => !it.isArchived && it.profileId === TEST_PROFILE.id
    );
    const reloadedIncomes = readCollectionFromStore<IncomeRecord>(TEST_USER_ID, 'incomeHistory').filter(
      (inc) => inc.profileId === TEST_PROFILE.id
    );
    const reloadedDocs = readCollectionFromStore<ImportedDocumentRecord>(
      TEST_USER_ID,
      'importedDocuments'
    );

    expect(reloadedItems).toHaveLength(6);
    expect(reloadedIncomes).toHaveLength(1);
    expect(reloadedDocs).toHaveLength(1);

    // 6. Valida integração real com GASTOS (processBasketEconomics)
    const economics = processBasketEconomics(
      reloadedItems,
      0,
      reloadedIncomes[0].nominalIncome,
      reloadedIncomes[0].nominalIncome,
      reloadedIncomes[0].referenceDate,
      reloadedIncomes[0].referenceDate,
      '12M',
      {
        priceHistory: [],
        incomeRecords: reloadedIncomes,
        isDemo: false,
        profile: TEST_PROFILE,
        profileMode: 'pessoal',
      }
    );

    // Soma esperada: 412.80 + 89.50 + 210.00 + 145.20 + 38.40 + 38.40 = 934.30
    expect(economics.totalMonthlySpend).toBeCloseTo(934.3, 2);
    expect(economics.calculatedItems).toHaveLength(6);
    expect(economics.groupContributions.length).toBeGreaterThanOrEqual(3);

    // 7. Valida integração real com MINHA CESTA (compras gerais na divisão certa, sem poluir produtos individuais)
    for (const item of reloadedItems) {
      expect(resolveBasketItemDetailLevel(item)).toBe('general_purchase');
      expect(resolveBasketItemDivision(item)).not.toBe('nao_identificado');
    }
    const supermercadoBasketItems = reloadedItems.filter(
      (it) => resolveBasketItemDivision(it) === 'supermercado_alimentacao'
    );
    // Atacadão + Mercadinho (editado manualmente!) + 2x Padaria
    expect(supermercadoBasketItems.length).toBeGreaterThanOrEqual(2);
    expect(
      reloadedItems.some((it) => resolveBasketItemDivision(it) === 'farmacia_saude')
    ).toBe(true);
    expect(
      reloadedItems.some((it) => resolveBasketItemDivision(it) === 'transporte_combustivel')
    ).toBe(true);

    // 8. Reimportação do MESMO extrato deve bloquear 100% das duplicidades
    const reimportBundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [],
      expenses: reviewedExpenses,
      recurrences: [],
      inflows: reviewedInflows,
      crossMatches: [],
      documents: [docSummary],
      existingItems: reloadedItems,
      existingIncomeRecords: reloadedIncomes,
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(reimportBundle.itemsToSave).toHaveLength(0);
    expect(reimportBundle.incomeRecordsToSave).toHaveLength(0);
    expect(reimportBundle.stats.skippedDuplicatesCount).toBe(7);
  });

  it('corrige caso em que exp.establishmentDivision ainda estava "nao_identificado" mas categoria foi alterada para Saúde', () => {
    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [],
      expenses: [
        {
          id: 'exp_1',
          date: '2026-03-10',
          description: 'LOJA XPTO COMERCIO',
          amount: 72.5,
          category: 'Saúde',
          categoryConfidence: 'alta',
          categoryReason: 'Alterado manualmente',
          institution: 'Banco Teste',
          sourceDocId: 'doc_1',
          sourceFileName: 'extrato.csv',
          included: true,
          movementType: 'debito',
          isAiSuggestion: false,
          isInternalTransfer: false,
          isCardBillPayment: false,
          isPossibleDuplicate: false,
          needsReview: false,
          missingFields: [],
          establishmentDivision: 'nao_identificado',
        },
      ],
      recurrences: [],
      inflows: [],
      crossMatches: [],
      documents: [],
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(bundle.itemsToSave).toHaveLength(1);
    expect(bundle.itemsToSave[0].group).toBe('Saúde e cuidados pessoais');
    expect(bundle.itemsToSave[0].establishmentDivision).toBe('farmacia_saude');
  });

  it('isola falha parcial no Firestore e permite retentativa segura sem duplicar registros já salvos nem quebrar importedDocuments imutável', async () => {
    const statementText = [
      '04/03/2026  SUPERMERCADO EXTRA       -150,00',
      '05/03/2026  DROGASIL CENTRO          -60,00',
      '06/03/2026  POSTO SHELL              -180,00',
    ].join('\n');

    const parsed = parseBrazilianBankStatementText({
      text: statementText,
      sourceDocId: 'doc_retry_test',
      sourceFileName: 'extrato-retry.csv',
    });

    const docSummary: ProcessedImportDocumentSummary = {
      id: 'doc_retry_test',
      fileName: 'extrato-retry.csv',
      mimeType: 'text/csv',
      sizeBytes: 512,
      fileHash: 'sha256_retry_test',
      documentType: 'extrato_csv',
      status: 'processado',
      processingStatus: 'concluido',
      processingMethod: 'estruturado',
      extractedProductsCount: 0,
      extractedExpensesCount: parsed.expenses.length,
      extractedSalariesCount: 0,
      warnings: [],
    };

    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [],
      expenses: parsed.expenses,
      recurrences: [],
      inflows: [],
      crossMatches: [],
      documents: [docSummary],
      existingItems: [],
      existingIncomeRecords: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(bundle.itemsToSave).toHaveLength(3);
    const targetFailItemId = bundle.itemsToSave[1].id;

    // Simula falha transitória de rede apenas no 2º item durante a 1ª tentativa
    injectedFailPredicate = (path) => {
      if (path.endsWith(`/${targetFailItemId}`)) {
        return new Error('unavailable: network error while writing document');
      }
      return null;
    };

    let caughtErr: unknown = null;
    try {
      await FirestoreService.saveSmartImportBundle({
        userId: TEST_USER_ID,
        profileId: TEST_PROFILE.id,
        profile: TEST_PROFILE,
        consumptionGroups: bundle.consumptionGroups,
        items: bundle.itemsToSave,
        priceRecords: bundle.priceRecordsToSave,
        incomeRecords: bundle.incomeRecordsToSave,
        importedDocuments: bundle.importedDocuments,
      });
    } catch (err) {
      caughtErr = err;
    }

    expect(caughtErr).toBeInstanceOf(SmartImportPersistError);
    const persistErr = caughtErr as SmartImportPersistError;
    expect(persistErr.result.partialFailure).toBe(true);
    expect(persistErr.result.savedItemIds).toHaveLength(2);
    expect(persistErr.result.failures).toHaveLength(1);
    expect(persistErr.result.failures[0].id).toBe(targetFailItemId);
    expect(persistErr.message).toContain('Salvamento parcial');

    // Rede normaliza; usuário clica em "Tentar salvar pendentes novamente"
    injectedFailPredicate = null;

    const retryResult = await FirestoreService.saveSmartImportBundle({
      userId: TEST_USER_ID,
      profileId: TEST_PROFILE.id,
      profile: TEST_PROFILE,
      consumptionGroups: bundle.consumptionGroups,
      items: bundle.itemsToSave,
      priceRecords: bundle.priceRecordsToSave,
      incomeRecords: bundle.incomeRecordsToSave,
      importedDocuments: bundle.importedDocuments,
      alreadySavedIds: {
        groups: persistErr.result.savedGroupIds,
        items: persistErr.result.savedItemIds,
        prices: persistErr.result.savedPriceIds,
        incomes: persistErr.result.savedIncomeIds,
        documents: persistErr.result.savedDocumentIds,
      },
    });

    expect(retryResult.partialFailure).toBe(false);
    expect(retryResult.savedItemIds).toEqual([targetFailItemId]);
    // Total no Firestore deve ser exatamente 3 itens, sem duplicidade!
    expect(readCollectionFromStore<BasketItem>(TEST_USER_ID, 'basketItems')).toHaveLength(3);

    // Chamar saveImportedDocument novamente com o mesmo docId (imutável em firestore.rules) NÃO deve lançar PERMISSION_DENIED
    await expect(
      FirestoreService.saveImportedDocument(TEST_USER_ID, {
        ...bundle.importedDocuments[0],
        profileId: TEST_PROFILE.id,
      })
    ).resolves.toBe('doc_retry_test');
  });

  it('formata erros técnicos do Firestore em mensagens amigáveis em português sem expor JSON bruto', () => {
    const rawJsonErr = new Error(
      JSON.stringify({
        error: 'Missing or insufficient permissions.',
        operationType: 'create',
        path: 'users/abc/basketItems/item_1',
      })
    );
    const formatted = formatFirestoreWriteErrorMessage(rawJsonErr);
    expect(formatted).not.toContain('{');
    expect(formatted.toLowerCase()).toContain('permissão');
  });
});
