import type {
  BasketItem,
  ConsumptionGroup,
  DetectedRecurrenceCandidate,
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedSalaryEntry,
  FamilyProfile,
  ImportedDocumentRecord,
  IncomeRecord,
  IncomeRole,
  PriceRecord,
  ProcessedImportDocumentSummary,
  ProfileMode,
} from '../../types';
import {
  isEssentialSmartCategory,
  mapSmartCategoryToPlatformGroup,
  normalizeTextKey,
  round2,
} from './parsers';

export interface ConfirmedSmartImportBundle {
  profile: FamilyProfile;
  consumptionGroups: ConsumptionGroup[];
  itemsToSave: BasketItem[];
  priceRecordsToSave: PriceRecord[];
  incomeRecordsToSave: IncomeRecord[];
  importedDocuments: ImportedDocumentRecord[];
  stats: {
    newProductsCount: number;
    updatedProductsCount: number;
    newPriceQuotesCount: number;
    newExpensesCount: number;
    confirmedRecurrencesCount: number;
    salaryRecordsCount: number;
    documentsRecordedCount: number;
  };
}

function sanitizeIdPart(raw: string): string {
  return normalizeTextKey(raw).replace(/\s+/g, '_').slice(0, 36) || 'item';
}

function getIncomeRoleForMode(mode: ProfileMode): IncomeRole {
  if (mode === 'negocio') return 'faturamento_negocio';
  if (mode === 'estudante') return 'renda_estudantil';
  return 'renda_familiar';
}

const SMART_GROUP_STYLES: Record<string, { color: string; icon: string }> = {
  'Alimentação e bebidas': { color: '#006a61', icon: 'ShoppingCart' },
  Habitação: { color: '#497cff', icon: 'Home' },
  Transportes: { color: '#7c3aed', icon: 'Car' },
  'Saúde e cuidados pessoais': { color: '#be123c', icon: 'HeartPulse' },
  Educação: { color: '#2563eb', icon: 'GraduationCap' },
  Vestuário: { color: '#db2777', icon: 'Shirt' },
  Comunicação: { color: '#0891b2', icon: 'Smartphone' },
  'Despesas pessoais': { color: '#b45309', icon: 'Receipt' },
  'Matéria-prima e Insumos': { color: '#006a61', icon: 'Package' },
  'Infraestrutura e Aluguel': { color: '#497cff', icon: 'Building2' },
  'Logística e Entregas': { color: '#7c3aed', icon: 'Truck' },
  'Serviços e Tecnologia': { color: '#0891b2', icon: 'Cpu' },
  'Custos Operacionais': { color: '#b45309', icon: 'Briefcase' },
};

/**
 * Converte exclusivamente os dados REAIS e CONFIRMADOS pelo cliente em entidades
 * persistíveis para todos os módulos do IPCA-CASA:
 * - Produtos e Preços -> BasketItem + PriceRecord (sem inventar preço antigo)
 * - Despesas e Recorrências confirmadas -> BasketItem + ConsumptionGroup
 * - Histórico Salarial -> IncomeRecord (somente datas/valores reais informados)
 * - Auditoria documental -> ImportedDocumentRecord (metadados seguros, sem blobs públicos)
 */
export function buildConfirmedRealDataBundle(params: {
  baseProfile: FamilyProfile;
  mode: ProfileMode;
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  recurrences: DetectedRecurrenceCandidate[];
  salaries: ExtractedSalaryEntry[];
  documents: ProcessedImportDocumentSummary[];
  existingItems: BasketItem[];
  existingGroups: ConsumptionGroup[];
  defaultGroupsForMode: ConsumptionGroup[];
}): ConfirmedSmartImportBundle {
  const nowIso = new Date().toISOString();
  const stamp = Date.now();
  const profileId = params.baseProfile.id;
  const mode = params.mode;

  const existingItemsById = new Map<string, BasketItem>();
  for (const item of params.existingItems) {
    existingItemsById.set(item.id, item);
  }

  const groupsMap = new Map<string, ConsumptionGroup>();
  for (const g of params.defaultGroupsForMode) {
    groupsMap.set(g.name.toLowerCase(), { ...g, profileMode: mode });
  }
  for (const g of params.existingGroups) {
    if (!g.profileMode || g.profileMode === mode) {
      groupsMap.set(g.name.toLowerCase(), { ...g, profileMode: mode });
    }
  }

  const ensureGroup = (groupName: string) => {
    const key = groupName.toLowerCase();
    if (!groupsMap.has(key)) {
      const style = SMART_GROUP_STYLES[groupName] || { color: '#006a61', icon: 'Tag' };
      groupsMap.set(key, {
        id: `grp_${mode}_${sanitizeIdPart(groupName)}`,
        name: groupName,
        description: `Categoria estruturada a partir de documentos reais (${mode}).`,
        color: style.color,
        icon: style.icon,
        profileMode: mode,
        isCustom: true,
        active: true,
      });
    }
  };

  // Controle de vínculo por documento importado (permite exclusão controlada posterior)
  const docLinks = new Map<
    string,
    { itemIds: Set<string>; priceIds: Set<string>; incomeIds: Set<string> }
  >();
  const registerDocLink = (
    docId: string | undefined,
    kind: 'itemIds' | 'priceIds' | 'incomeIds',
    recordId: string
  ) => {
    if (!docId) return;
    let bucket = docLinks.get(docId);
    if (!bucket) {
      bucket = { itemIds: new Set(), priceIds: new Set(), incomeIds: new Set() };
      docLinks.set(docId, bucket);
    }
    bucket[kind].add(recordId);
  };

  const itemsToSaveMap = new Map<string, BasketItem>();
  const priceRecordsToSave: PriceRecord[] = [];
  const incomeRecordsToSave: IncomeRecord[] = [];

  let newProductsCount = 0;
  let updatedProductsCount = 0;

  // --------------------------------------------------------------------------
  // A. PRODUTOS E PREÇOS -> Cesta de Produtos + Histórico de Preços
  // --------------------------------------------------------------------------
  const includedProducts = params.products.filter(
    (p) =>
      p.included &&
      p.duplicateAction !== 'skip' &&
      p.name.trim().length > 0 &&
      p.unitPrice !== null &&
      p.unitPrice > 0
  );

  // Agrupa múltiplos lançamentos do mesmo produto novo neste lote para consolidar histórico real
  const newProductGroups = new Map<string, ExtractedProductItem[]>();

  for (const prod of includedProducts) {
    const groupName = mapSmartCategoryToPlatformGroup(prod.category, mode);
    ensureGroup(groupName);

    if (prod.duplicateAction === 'update_price' && prod.matchedExistingItemId) {
      const existing =
        itemsToSaveMap.get(prod.matchedExistingItemId) ||
        existingItemsById.get(prod.matchedExistingItemId);
      if (existing) {
        const quoteDate = prod.purchaseDate || existing.currentPriceDate || nowIso.slice(0, 10);
        const unitPrice = round2(prod.unitPrice!);
        const isNewerThanCurrent =
          !existing.currentPriceDate || quoteDate >= existing.currentPriceDate;
        const isOlderThanCurrent =
          Boolean(existing.currentPriceDate) && quoteDate < existing.currentPriceDate;

        const updatedItem: BasketItem = {
          ...existing,
          ...(prod.brand.trim() ? { brand: prod.brand.trim().slice(0, 100) } : {}),
          ...(prod.establishment.trim()
            ? { supplierName: prod.establishment.trim().slice(0, 160) }
            : {}),
          ...(prod.packageSize ? { packageSize: prod.packageSize } : {}),
          ...(prod.packageUnit ? { packageUnit: prod.packageUnit } : {}),
          oldPrice: isNewerThanCurrent
            ? existing.oldPrice > 0
              ? existing.oldPrice
              : existing.currentPrice
            : isOlderThanCurrent && (existing.oldPrice <= 0 || quoteDate < existing.oldPriceDate)
              ? unitPrice
              : existing.oldPrice,
          oldPriceDate: isNewerThanCurrent
            ? existing.oldPrice > 0
              ? existing.oldPriceDate
              : existing.currentPriceDate
            : isOlderThanCurrent && (existing.oldPrice <= 0 || quoteDate < existing.oldPriceDate)
              ? quoteDate
              : existing.oldPriceDate,
          currentPrice: isNewerThanCurrent ? unitPrice : existing.currentPrice,
          currentPriceDate: isNewerThanCurrent ? quoteDate : existing.currentPriceDate,
          dataOrigin: 'usuario',
          updatedAt: nowIso,
        };

        itemsToSaveMap.set(updatedItem.id, updatedItem);
        registerDocLink(prod.sourceDocId, 'itemIds', updatedItem.id);
        updatedProductsCount += 1;

        const priceId = `pr_imp_${stamp}_${priceRecordsToSave.length + 1}`;
        priceRecordsToSave.push({
          id: priceId,
          profileId,
          itemId: updatedItem.id,
          itemName: updatedItem.name,
          price: unitPrice,
          referenceDate: quoteDate,
          unit: prod.unit || updatedItem.unit,
          brand: prod.brand.trim() || updatedItem.brand,
          supplierName: prod.establishment.trim() || updatedItem.supplierName,
          packageSize: prod.packageSize ?? updatedItem.packageSize,
          packageUnit: prod.packageUnit || updatedItem.packageUnit,
          source: `Importação real (${prod.sourceFileName})`,
          dataOrigin: 'usuario',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        registerDocLink(prod.sourceDocId, 'priceIds', priceId);
        continue;
      }
    }

    const batchKey = `${normalizeTextKey(prod.name)}||${normalizeTextKey(prod.unit)}`;
    const list = newProductGroups.get(batchKey) || [];
    list.push(prod);
    newProductGroups.set(batchKey, list);
  }

  let prodCounter = 0;
  for (const groupList of newProductGroups.values()) {
    prodCounter += 1;
    // Ordena cronologicamente pelas datas reais informadas
    const sorted = [...groupList].sort((a, b) =>
      (a.purchaseDate || '9999-99-99').localeCompare(b.purchaseDate || '9999-99-99')
    );
    const earliest = sorted[0];
    const latest = sorted[sorted.length - 1];
    const groupName = mapSmartCategoryToPlatformGroup(latest.category, mode);
    ensureGroup(groupName);

    const hasDistinctHistoricalDate =
      sorted.length >= 2 &&
      Boolean(earliest.purchaseDate && latest.purchaseDate) &&
      earliest.purchaseDate !== latest.purchaseDate;

    const qty = latest.quantity && latest.quantity > 0 ? latest.quantity : 1;
    const latestUnitPrice = round2(latest.unitPrice!);
    const totalLineSpend =
      latest.lineTotal && latest.lineTotal > 0 ? round2(latest.lineTotal) : round2(latestUnitPrice * qty);

    const itemId = `item_real_${stamp}_${prodCounter}_${sanitizeIdPart(latest.name).slice(0, 18)}`;

    const newItem: BasketItem = {
      id: itemId,
      profileId,
      profileMode: mode,
      name: latest.name.trim().slice(0, 180),
      ...(latest.brand.trim() ? { brand: latest.brand.trim().slice(0, 100) } : {}),
      description: latest.establishment.trim()
        ? `Importado de documento real (${latest.establishment.trim()}).`
        : 'Importado de documento real confirmado pelo usuário.',
      group: groupName,
      subcategory: latest.category,
      classification: isEssentialSmartCategory(latest.category) ? 'Essencial' : 'Supérfluo',
      monthlySpend: totalLineSpend,
      // REGRA FUNDAMENTAL: só preenche oldPrice se houver uma cotação anterior REAL
      oldPrice: hasDistinctHistoricalDate ? round2(earliest.unitPrice!) : 0,
      currentPrice: latestUnitPrice,
      oldPriceDate: hasDistinctHistoricalDate
        ? earliest.purchaseDate
        : latest.purchaseDate || nowIso.slice(0, 10),
      currentPriceDate: latest.purchaseDate || nowIso.slice(0, 10),
      unit: latest.unit.trim() || 'un',
      quantity: qty,
      baseQuantity: qty,
      ...(latest.packageSize ? { packageSize: latest.packageSize } : {}),
      ...(latest.packageUnit ? { packageUnit: latest.packageUnit } : {}),
      consumptionFrequency: 'mensal',
      expenseNature: 'Variável',
      recurrenceType: 'Eventual',
      accountingType: 'Consumo',
      ...(latest.establishment.trim()
        ? { supplierName: latest.establishment.trim().slice(0, 160) }
        : {}),
      dataOrigin: 'usuario',
      notes: hasDistinctHistoricalDate
        ? `Histórico real construído com ${sorted.length} cotações importadas.`
        : 'Cadastrado com preço real via Central de Importação (sem preço histórico inventado).',
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(itemId, newItem);
    newProductsCount += 1;

    for (const quote of sorted) {
      registerDocLink(quote.sourceDocId, 'itemIds', itemId);
      const priceId = `pr_imp_${stamp}_${priceRecordsToSave.length + 1}`;
      priceRecordsToSave.push({
        id: priceId,
        profileId,
        itemId,
        itemName: newItem.name,
        price: round2(quote.unitPrice!),
        referenceDate: quote.purchaseDate || nowIso.slice(0, 10),
        unit: quote.unit || newItem.unit,
        brand: quote.brand.trim() || undefined,
        supplierName: quote.establishment.trim() || undefined,
        packageSize: quote.packageSize ?? undefined,
        packageUnit: quote.packageUnit || undefined,
        source: `Importação real (${quote.sourceFileName})`,
        dataOrigin: 'usuario',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      registerDocLink(quote.sourceDocId, 'priceIds', priceId);
    }
  }

  // --------------------------------------------------------------------------
  // B. DESPESAS E RECORRÊNCIAS CONFIRMADAS -> Controle Financeiro / Categorias
  // --------------------------------------------------------------------------
  const confirmedRecurrenceKeys = new Set(
    params.recurrences.filter((r) => r.confirmed).map((r) => r.groupKey)
  );
  const confirmedExpenseIdsCoveredByRecurrence = new Set<string>();
  let confirmedRecurrencesCount = 0;

  // Primeiro cria as despesas recorrentes explicitamente confirmadas (sem duplicar as transações individuais)
  for (const rec of params.recurrences) {
    if (!rec.confirmed) continue;
    const groupName = mapSmartCategoryToPlatformGroup(rec.category, mode);
    ensureGroup(groupName);
    confirmedRecurrencesCount += 1;

    const linkedExps = params.expenses.filter((e) => rec.expenseIds.includes(e.id));
    linkedExps.forEach((e) => confirmedExpenseIdsCoveredByRecurrence.add(e.id));

    const sortedDates = [...rec.dates].sort();
    const earliestDate = sortedDates[0] || nowIso.slice(0, 10);
    const latestDate = sortedDates[sortedDates.length - 1] || nowIso.slice(0, 10);
    const hasTwoRealPoints = rec.amounts.length >= 2 && earliestDate !== latestDate;

    const recItemId = `item_rec_${stamp}_${confirmedRecurrencesCount}_${sanitizeIdPart(rec.label).slice(0, 18)}`;
    const recItem: BasketItem = {
      id: recItemId,
      profileId,
      profileMode: mode,
      name: rec.label.slice(0, 180),
      description: `Despesa recorrente confirmada pelo cliente (${rec.frequencyLabel}).`,
      group: groupName,
      subcategory: rec.category,
      classification: isEssentialSmartCategory(rec.category) ? 'Essencial' : 'Discricionário',
      monthlySpend: round2(rec.latestAmount),
      oldPrice: hasTwoRealPoints ? round2(rec.amounts[0]) : 0,
      currentPrice: round2(rec.latestAmount),
      oldPriceDate: earliestDate,
      currentPriceDate: latestDate,
      unit: 'mês',
      quantity: 1,
      baseQuantity: 1,
      consumptionFrequency: 'mensal',
      expenseNature: 'Fixa',
      recurrenceType: 'Recorrente',
      accountingType: 'Consumo',
      ...(rec.institution ? { supplierName: rec.institution.slice(0, 160) } : {}),
      dataOrigin: 'usuario',
      notes: `Confirmada como recorrente com base em ${rec.occurrencesCount} lançamento(s) real(is).`,
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(recItemId, recItem);
    for (const exp of linkedExps) {
      registerDocLink(exp.sourceDocId, 'itemIds', recItemId);
      if (exp.amount && exp.amount > 0 && exp.date) {
        const prId = `pr_rec_${stamp}_${priceRecordsToSave.length + 1}`;
        priceRecordsToSave.push({
          id: prId,
          profileId,
          itemId: recItemId,
          itemName: recItem.name,
          price: round2(exp.amount),
          referenceDate: exp.date,
          unit: 'mês',
          supplierName: exp.institution || undefined,
          source: `Extrato real (${exp.sourceFileName})`,
          dataOrigin: 'usuario',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        registerDocLink(exp.sourceDocId, 'priceIds', prId);
      }
    }
  }

  let newExpensesCount = 0;
  const includedStandaloneExpenses = params.expenses.filter(
    (e) =>
      e.included &&
      !e.isInternalTransfer &&
      !e.isCardBillPayment &&
      e.movementType !== 'credito' &&
      !confirmedExpenseIdsCoveredByRecurrence.has(e.id) &&
      e.amount !== null &&
      e.amount > 0
  );

  for (const exp of includedStandaloneExpenses) {
    newExpensesCount += 1;
    const groupName = mapSmartCategoryToPlatformGroup(exp.category, mode);
    ensureGroup(groupName);
    const isConfirmedRec = Boolean(
      exp.recurrenceGroupKey && confirmedRecurrenceKeys.has(exp.recurrenceGroupKey)
    );

    const expId = `item_exp_${stamp}_${newExpensesCount}_${sanitizeIdPart(exp.description).slice(0, 18)}`;
    const expItem: BasketItem = {
      id: expId,
      profileId,
      profileMode: mode,
      name: exp.description.trim().slice(0, 180),
      description: exp.institution
        ? `Despesa real importada (${exp.institution}).`
        : 'Despesa real importada de extrato/planilha.',
      group: groupName,
      subcategory: exp.category,
      classification: isEssentialSmartCategory(exp.category) ? 'Essencial' : 'Discricionário',
      monthlySpend: round2(exp.amount!),
      oldPrice: 0, // Sem histórico inventado
      currentPrice: round2(exp.amount!),
      oldPriceDate: exp.date || nowIso.slice(0, 10),
      currentPriceDate: exp.date || nowIso.slice(0, 10),
      unit: 'lançamento',
      quantity: 1,
      baseQuantity: 1,
      consumptionFrequency: 'mensal',
      expenseNature: isConfirmedRec ? 'Fixa' : 'Variável',
      recurrenceType: isConfirmedRec ? 'Recorrente' : 'Eventual',
      accountingType: 'Consumo',
      ...(exp.institution ? { supplierName: exp.institution.slice(0, 160) } : {}),
      dataOrigin: 'usuario',
      notes: exp.categoryReason || `Importada de ${exp.sourceFileName}.`,
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(expId, expItem);
    registerDocLink(exp.sourceDocId, 'itemIds', expId);

    const prId = `pr_exp_${stamp}_${priceRecordsToSave.length + 1}`;
    priceRecordsToSave.push({
      id: prId,
      profileId,
      itemId: expId,
      itemName: expItem.name,
      price: round2(exp.amount!),
      referenceDate: exp.date || nowIso.slice(0, 10),
      unit: 'lançamento',
      supplierName: exp.institution || undefined,
      source: `Extrato real (${exp.sourceFileName})`,
      dataOrigin: 'usuario',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    registerDocLink(exp.sourceDocId, 'priceIds', prId);
  }

  // --------------------------------------------------------------------------
  // C. HISTÓRICO SALARIAL -> Evolução da Renda & Poder de Compra
  //    (somente registros reais informados; zero interpolação/invenção)
  // --------------------------------------------------------------------------
  const validSalaries = params.salaries
    .filter((s) => s.amount !== null && s.amount > 0 && Boolean(s.referenceDate))
    .sort((a, b) => a.referenceDate.localeCompare(b.referenceDate));

  const incomeRole = getIncomeRoleForMode(mode);

  validSalaries.forEach((sal, idx) => {
    const incId =
      sal.slot === '12_meses_atras'
        ? `inc_real_${mode}_12m_${sal.referenceDate.replace(/[^0-9]/g, '')}`
        : sal.slot === 'atual'
          ? `inc_real_${mode}_curr_${sal.referenceDate.replace(/[^0-9]/g, '')}`
          : `inc_real_${mode}_int_${stamp}_${idx + 1}`;

    const nominal = round2(sal.amount!);
    const kindLabel = sal.salaryKind === 'bruto' ? 'Bruto' : 'Líquido';
    const record: IncomeRecord = {
      id: incId,
      profileId,
      profileMode: mode,
      referenceDate: sal.referenceDate,
      nominalIncome: nominal,
      ...(sal.salaryKind === 'bruto'
        ? {
            grossIncome: nominal,
            ...(sal.netAmount && sal.netAmount > 0 ? { netIncome: round2(sal.netAmount) } : {}),
          }
        : {
            netIncome: nominal,
            ...(sal.grossAmount && sal.grossAmount > 0 ? { grossIncome: round2(sal.grossAmount) } : {}),
          }),
      incomeType: sal.salaryKind === 'bruto' ? 'bruto' : 'liquido',
      source: sal.source.trim() || `Informação salarial real (${kindLabel})`,
      incomeRole,
      dataOrigin: 'usuario',
      notes:
        sal.notes ||
        (sal.slot === '12_meses_atras'
          ? `Salário/renda real de 12 meses atrás (${kindLabel}).`
          : sal.slot === 'atual'
            ? `Salário/renda mensal atual (${kindLabel}).`
            : `Alteração salarial intermediária real (${kindLabel}).`),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    incomeRecordsToSave.push(record);
    registerDocLink(sal.sourceDocId, 'incomeIds', incId);
  });

  // --------------------------------------------------------------------------
  // D. METADADOS DE DOCUMENTOS IMPORTADOS (sem armazenar arquivos públicos)
  // --------------------------------------------------------------------------
  const importedDocuments: ImportedDocumentRecord[] = params.documents
    .filter((doc) => doc.status !== 'erro')
    .map((doc) => {
      const links = docLinks.get(doc.id);
      return {
        id: doc.id,
        profileId,
        fileName: doc.fileName.slice(0, 180),
        mimeType: doc.mimeType.slice(0, 100),
        sizeBytes: Math.max(0, Math.round(doc.sizeBytes)),
        fileHash: doc.fileHash.slice(0, 128),
        documentType: doc.documentType,
        ...(doc.establishmentOrInstitution
          ? { establishmentOrInstitution: doc.establishmentOrInstitution.slice(0, 160) }
          : {}),
        ...(doc.documentDate ? { documentDate: doc.documentDate.slice(0, 32) } : {}),
        extractedProductsCount: doc.extractedProductsCount,
        extractedExpensesCount: doc.extractedExpensesCount,
        extractedSalariesCount: doc.extractedSalariesCount,
        linkedItemIds: links ? Array.from(links.itemIds).slice(0, 200) : [],
        linkedPriceIds: links ? Array.from(links.priceIds).slice(0, 200) : [],
        linkedIncomeIds: links ? Array.from(links.incomeIds).slice(0, 50) : [],
        importedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });

  const updatedProfile: FamilyProfile = {
    ...params.baseProfile,
    profileMode: mode,
    onboardingStatus: 'completed',
    onboardingStep: 5,
    onboardingCompletedAt: params.baseProfile.onboardingCompletedAt || nowIso,
    hasNoOwnIncome: false,
    dashboardPreferences: {
      basketSetupChoice: 'propria',
      compareIncomeVsInflation: true,
      trackMonthlyBudgetImpact: true,
      ...(mode === 'negocio' ? { trackCostDrivers: true } : {}),
    },
    isDemo: false,
    updatedAt: nowIso,
  };

  return {
    profile: updatedProfile,
    consumptionGroups: Array.from(groupsMap.values()),
    itemsToSave: Array.from(itemsToSaveMap.values()),
    priceRecordsToSave,
    incomeRecordsToSave,
    importedDocuments,
    stats: {
      newProductsCount,
      updatedProductsCount,
      newPriceQuotesCount: priceRecordsToSave.length,
      newExpensesCount,
      confirmedRecurrencesCount,
      salaryRecordsCount: incomeRecordsToSave.length,
      documentsRecordedCount: importedDocuments.length,
    },
  };
}
