import type {
  AccountingType,
  BasketItem,
  ConsumptionGroup,
  CrossDocumentDuplicateMatch,
  DetectedRecurrenceCandidate,
  ExtractedExpenseItem,
  ExtractedInflowItem,
  ExtractedProductItem,
  ExtractedReceiptTransaction,
  ExtractedSalaryEntry,
  FamilyProfile,
  ImportedDocumentReceiptMetadata,
  ImportedDocumentRecord,
  IncomeRecord,
  IncomeRole,
  PriceRecord,
  ProcessedImportDocumentSummary,
  ProfileMode,
  ReconciliationAuditEntry,
  SmartImportProcessingStatus,
} from '../../types';
import {
  isEssentialSmartCategory,
  mapSmartCategoryToPlatformGroup,
  normalizeTextKey,
  round2,
} from './parsers';
import {
  buildGeneralPurchaseDisplayName,
  buildStrictPriceComparisonKey,
  classifyProductCategory,
  mapSmartCategoryToEstablishmentDivision,
  normalizeCanonicalProduct,
  normalizeCnpjDigits,
} from '../basketCatalog';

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
    consolidatedReceiptsCount?: number;
    mergedDuplicatesCount?: number;
    confirmedInflowsCount?: number;
    totalImportedTransactionsCount?: number;
    basketPurchasesCount?: number;
    skippedDuplicatesCount?: number;
    ignoredTransfersCount?: number;
    ignoredCardBillsCount?: number;
    ignoredUncheckedCount?: number;
    ignoredReasons?: string[];
  };
}

function sanitizeIdPart(raw: string): string {
  return (
    normalizeTextKey(raw)
      .replace(/\s+/g, '_')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 36)
      .replace(/^_+|_+$/g, '') || 'item'
  );
}

/**
 * Hash determinístico FNV-1a (32-bit em base36) para gerar IDs estáveis e idempotentes
 * por perfil + transação, evitando duplicidade em cliques repetidos, retries ou reimportações.
 */
function stableShortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

function normalizeDuplicateDescriptionKey(raw: string | undefined): string {
  return normalizeTextKey(raw || '')
    .replace(/\b(compra\s+geral|compra\s+em|supermercado|farmacia|transporte|moradia|vestuario|educacao|lazer|outros)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

function buildTransactionSignature(date: string, amount: number, label: string): string {
  const cleanDate = (date || '').trim().slice(0, 10);
  const cents = Math.round(round2(amount) * 100);
  const key = normalizeDuplicateDescriptionKey(label) || normalizeTextKey(label).slice(0, 90);
  return `${cleanDate}|${cents}|${key}`;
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
          ...(prod.originalReceiptName?.trim()
            ? { originalReceiptName: prod.originalReceiptName.trim().slice(0, 180) }
            : {}),
          ...(prod.productVariant?.trim()
            ? { productVariant: prod.productVariant.trim().slice(0, 80) }
            : {}),
          ...(prod.canonicalProductLabel?.trim()
            ? { canonicalProductLabel: prod.canonicalProductLabel.trim().slice(0, 140) }
            : {}),
          ...(prod.isPromotion !== undefined ? { lastPromotionFlag: Boolean(prod.isPromotion) } : {}),
          ...(prod.discountAmount && prod.discountAmount > 0
            ? { lastDiscountAmount: round2(prod.discountAmount) }
            : {}),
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
          ...(prod.sourceDocId ? { sourceDocumentId: prod.sourceDocId } : {}),
          ...(prod.originalReceiptName?.trim()
            ? { originalReceiptName: prod.originalReceiptName.trim().slice(0, 180) }
            : {}),
          ...(prod.quantity && prod.quantity > 0 ? { quantity: prod.quantity } : {}),
          ...(prod.lineTotal && prod.lineTotal > 0 ? { totalPaid: round2(prod.lineTotal) } : {}),
          ...(prod.isPromotion ? { isPromotion: true } : {}),
          ...(prod.discountAmount && prod.discountAmount > 0
            ? { discountAmount: round2(prod.discountAmount) }
            : {}),
          source: `Importação real (${prod.sourceFileName})`,
          dataOrigin: 'usuario',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        registerDocLink(prod.sourceDocId, 'priceIds', priceId);
        continue;
      }
    }

    const batchKey = buildStrictPriceComparisonKey({
      name: prod.name,
      canonicalProductKey: prod.canonicalProductKey,
      productVariant: prod.productVariant,
      brand: prod.brand,
      packageSize: prod.packageSize,
      packageUnit: prod.packageUnit,
      unit: prod.unit,
    });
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

    const canonicalProd = normalizeCanonicalProduct(
      latest.name,
      latest.packageSize,
      latest.packageUnit
    );
    const prodCategoryResolved = classifyProductCategory(
      latest.name,
      latest.establishmentDivision
    );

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
      detailLevel: 'detailed_product',
      establishmentDivision: latest.establishmentDivision || prodCategoryResolved.division,
      productCategory: latest.productCategory || prodCategoryResolved.productCategory,
      canonicalProductKey: latest.canonicalProductKey || canonicalProd.canonicalProductKey,
      canonicalProductLabel: latest.canonicalProductLabel || canonicalProd.canonicalLabel,
      ...(latest.originalReceiptName?.trim()
        ? { originalReceiptName: latest.originalReceiptName.trim().slice(0, 180) }
        : { originalReceiptName: latest.name.trim().slice(0, 180) }),
      ...(latest.productVariant || canonicalProd.productVariant
        ? { productVariant: (latest.productVariant || canonicalProd.productVariant).slice(0, 80) }
        : {}),
      ...(latest.isPromotion ? { lastPromotionFlag: true } : {}),
      ...(latest.discountAmount && latest.discountAmount > 0
        ? { lastDiscountAmount: round2(latest.discountAmount) }
        : {}),
      ...(latest.sourceDocId ? { linkedDocumentIds: [latest.sourceDocId] } : {}),
      classificationConfidence: latest.confidence,
      classificationSource: 'local_rules',
      classificationConfirmed: true,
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
        ...(quote.sourceDocId ? { sourceDocumentId: quote.sourceDocId } : {}),
        ...(quote.originalReceiptName?.trim()
          ? { originalReceiptName: quote.originalReceiptName.trim().slice(0, 180) }
          : { originalReceiptName: quote.name.trim().slice(0, 180) }),
        ...(quote.quantity && quote.quantity > 0 ? { quantity: quote.quantity } : {}),
        ...(quote.lineTotal && quote.lineTotal > 0 ? { totalPaid: round2(quote.lineTotal) } : {}),
        ...(quote.isPromotion ? { isPromotion: true } : {}),
        ...(quote.discountAmount && quote.discountAmount > 0
          ? { discountAmount: round2(quote.discountAmount) }
          : {}),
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

    const resolvedExpDivision =
      exp.establishmentDivision ||
      mapSmartCategoryToEstablishmentDivision(exp.category, exp.description);
    const expId = `item_exp_${stamp}_${newExpensesCount}_${sanitizeIdPart(exp.description).slice(0, 18).replace(/_+$/g, '') || 'item'}`;
    const expItem: BasketItem = {
      id: expId,
      profileId,
      profileMode: mode,
      name: buildGeneralPurchaseDisplayName(resolvedExpDivision, exp.description.trim()),
      description: exp.institution
        ? `Compra geral não detalhada importada de extrato (${exp.institution}).`
        : 'Compra geral não detalhada importada de extrato/planilha.',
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
      supplierName: (exp.description.trim() || exp.institution || '').slice(0, 160) || undefined,
      dataOrigin: 'usuario',
      detailLevel: 'general_purchase',
      establishmentDivision: resolvedExpDivision,
      productCategory: 'Compra geral não detalhada',
      ...(exp.establishmentCnpj ? { establishmentCnpj: normalizeCnpjDigits(exp.establishmentCnpj) } : {}),
      classificationConfidence: exp.categoryConfidence,
      classificationSource: exp.classificationSource || 'local_rules',
      classificationConfirmed: Boolean(exp.classificationConfirmed),
      notes: exp.categoryReason || `Compra geral não detalhada importada de ${exp.sourceFileName}.`,
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(expId, expItem);
    registerDocLink(exp.sourceDocId, 'itemIds', expId);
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

function resolveAccountingTypeForCategory(category: string): AccountingType {
  if (category === 'Investimentos') return 'Aplicação financeira';
  if (category === 'Transferências') return 'Transferência';
  return 'Consumo';
}

function formatReceiptBreakdownSummary(receipt: ExtractedReceiptTransaction): string {
  if (receipt.categoryBreakdown.length === 0) {
    return receipt.items.length > 0 ? `${receipt.items.length} produto(s) identificados` : 'Transação única';
  }
  return receipt.categoryBreakdown
    .slice(0, 5)
    .map((b) => `${b.category}: R$ ${b.amount.toFixed(2).replace('.', ',')}`)
    .join(' · ');
}

/**
 * Pipeline dedicado da área "IMPORTAÇÃO INTELIGENTE":
 * 1) Registra cada nota/cupom fiscal como UMA ÚNICA transação consolidada (jamais soma itens duplicados no total de gastos).
 * 2) Atualiza automaticamente o histórico de preços (`priceHistory`) com os produtos internos da nota sem somar gasto mensal extra.
 * 3) Concilia duplicidades entre Extrato Bancário ↔ Nota Fiscal (mantendo 1 única despesa enriquecida quando vinculadas).
 * 4) Registra entradas/créditos bancários somente após confirmação rápida do cliente em `incomeHistory`.
 * 5) Preserva vínculo com documento privado no Firebase Storage e metadados completos da nota para auditoria e visualização posterior.
 */
export function buildSmartImportAreaCommitBundle(params: {
  baseProfile: FamilyProfile;
  mode: ProfileMode;
  receipts: ExtractedReceiptTransaction[];
  expenses: ExtractedExpenseItem[];
  recurrences: DetectedRecurrenceCandidate[];
  inflows: ExtractedInflowItem[];
  crossMatches: CrossDocumentDuplicateMatch[];
  documents: ProcessedImportDocumentSummary[];
  storagePathsByDocId?: Record<string, string>;
  existingItems: BasketItem[];
  existingIncomeRecords?: IncomeRecord[];
  existingGroups: ConsumptionGroup[];
  defaultGroupsForMode: ConsumptionGroup[];
}): ConfirmedSmartImportBundle {
  const nowIso = new Date().toISOString();
  const profileId = params.baseProfile.id;
  const profileHash = stableShortHash(profileId).slice(0, 5);
  const mode = params.mode;

  const existingItemsById = new Map<string, BasketItem>();
  const existingExternalIds = new Set<string>();
  const existingExpenseSigCounts = new Map<string, number>();
  for (const item of params.existingItems) {
    existingItemsById.set(item.id, item);
    if (item.isArchived || item.active === false) continue;
    if (item.externalTransactionId && item.externalTransactionId.trim()) {
      existingExternalIds.add(item.externalTransactionId.trim().toLowerCase());
    }
    const itemDate = (item.currentPriceDate || item.oldPriceDate || '').slice(0, 10);
    const itemAmount = item.monthlySpend > 0 ? item.monthlySpend : item.currentPrice;
    if (itemDate && itemAmount > 0) {
      const candidateLabels = new Set(
        [item.supplierName, item.name]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => buildTransactionSignature(itemDate, itemAmount, v))
      );
      for (const sig of candidateLabels) {
        existingExpenseSigCounts.set(sig, (existingExpenseSigCounts.get(sig) || 0) + 1);
      }
    }
  }

  const existingIncomeSigCounts = new Map<string, number>();
  for (const inc of params.existingIncomeRecords || []) {
    if (inc.profileId && inc.profileId !== profileId) continue;
    const incDate = (inc.referenceDate || '').slice(0, 10);
    if (incDate && inc.nominalIncome > 0) {
      const sig = buildTransactionSignature(incDate, inc.nominalIncome, inc.source || '');
      existingIncomeSigCounts.set(sig, (existingIncomeSigCounts.get(sig) || 0) + 1);
    }
  }

  let skippedDuplicatesCount = 0;
  let ignoredTransfersCount = 0;
  let ignoredCardBillsCount = 0;
  let ignoredUncheckedCount = 0;
  const ignoredReasonsSet = new Set<string>();
  const batchOccurrenceCounter = new Map<string, number>();
  const nextOccurrenceIndex = (key: string): number => {
    const next = (batchOccurrenceCounter.get(key) || 0) + 1;
    batchOccurrenceCounter.set(key, next);
    return next;
  };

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

  const docLinks = new Map<
    string,
    { itemIds: Set<string>; priceIds: Set<string>; incomeIds: Set<string>; totalAmount: number; movementsCount: number }
  >();
  const ensureDocBucket = (docId: string) => {
    let bucket = docLinks.get(docId);
    if (!bucket) {
      bucket = {
        itemIds: new Set(),
        priceIds: new Set(),
        incomeIds: new Set(),
        totalAmount: 0,
        movementsCount: 0,
      };
      docLinks.set(docId, bucket);
    }
    return bucket;
  };
  const registerDocLink = (
    docId: string | undefined,
    kind: 'itemIds' | 'priceIds' | 'incomeIds',
    recordId: string
  ) => {
    if (!docId) return;
    ensureDocBucket(docId)[kind].add(recordId);
  };

  const itemsToSaveMap = new Map<string, BasketItem>();
  const priceRecordsToSave: PriceRecord[] = [];
  const incomeRecordsToSave: IncomeRecord[] = [];

  // Mapear conciliações Extrato <-> Nota Fiscal (intra-lote + retroativa contra Compra Geral existente na Cesta)
  const mergedReceiptByExpenseId = new Map<string, ExtractedReceiptTransaction>();
  const matchMetaByExpenseId = new Map<string, CrossDocumentDuplicateMatch>();
  const retroactiveGeneralByReceiptId = new Map<string, BasketItem>();
  const matchMetaByReceiptId = new Map<string, CrossDocumentDuplicateMatch>();
  const mergedReceiptIds = new Set<string>();
  const skippedReceiptIds = new Set<string>();
  let mergedDuplicatesCount = 0;

  for (const match of params.crossMatches) {
    const rec = params.receipts.find((r) => r.id === match.receiptId);
    if (!rec) continue;
    if (match.resolution === 'merge_enrich') {
      if (match.isRetroactiveBasketMatch && match.existingGeneralItemId) {
        const existingGeneral = existingItemsById.get(match.existingGeneralItemId);
        if (existingGeneral) {
          retroactiveGeneralByReceiptId.set(rec.id, existingGeneral);
          matchMetaByReceiptId.set(rec.id, match);
          mergedDuplicatesCount += 1;
        }
      } else {
        mergedReceiptByExpenseId.set(match.statementExpenseId, rec);
        matchMetaByExpenseId.set(match.statementExpenseId, match);
        mergedReceiptIds.add(rec.id);
        mergedDuplicatesCount += 1;
      }
    } else if (match.resolution === 'skip_receipt') {
      skippedReceiptIds.add(rec.id);
      mergedDuplicatesCount += 1;
    }
  }

  // Helper para registrar cotações de produtos da nota no histórico de preços SEM somar gasto duplicado
  const recordReceiptItemsPriceHistory = (
    receipt: ExtractedReceiptTransaction,
    anchorItemId: string
  ) => {
    const quoteDate = receipt.purchaseDate || nowIso.slice(0, 10);
    for (const prod of receipt.items) {
      if (!prod.updatePriceHistory) continue;
      if (prod.unitPrice === null || prod.unitPrice <= 0) continue;

      const unitPrice = round2(prod.unitPrice);
      let targetItemId = anchorItemId;
      let targetItemName = prod.name;

      // Se o produto já existe na cesta do usuário, atualiza apenas o preço unitário e registra cotação (sem duplicar gasto mensal!)
      if (prod.matchedExistingItemId) {
        const existing =
          itemsToSaveMap.get(prod.matchedExistingItemId) ||
          existingItemsById.get(prod.matchedExistingItemId);
        if (existing) {
          const isNewerThanCurrent =
            !existing.currentPriceDate || quoteDate >= existing.currentPriceDate;
          const isOlderThanCurrent =
            Boolean(existing.currentPriceDate) && quoteDate < existing.currentPriceDate;

          const updatedItem: BasketItem = {
            ...existing,
            ...(prod.brand?.trim() ? { brand: prod.brand.trim().slice(0, 100) } : {}),
            ...(prod.originalReceiptName?.trim()
              ? { originalReceiptName: prod.originalReceiptName.trim().slice(0, 180) }
              : {}),
            ...(prod.productVariant?.trim()
              ? { productVariant: prod.productVariant.trim().slice(0, 80) }
              : {}),
            ...(prod.canonicalProductLabel?.trim()
              ? { canonicalProductLabel: prod.canonicalProductLabel.trim().slice(0, 140) }
              : {}),
            ...(prod.isPromotion !== undefined ? { lastPromotionFlag: Boolean(prod.isPromotion) } : {}),
            ...(prod.discountAmount && prod.discountAmount > 0
              ? { lastDiscountAmount: round2(prod.discountAmount) }
              : {}),
            ...(receipt.establishment.trim()
              ? { supplierName: receipt.establishment.trim().slice(0, 160) }
              : {}),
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
          targetItemId = updatedItem.id;
          targetItemName = updatedItem.name;
          registerDocLink(receipt.sourceDocId, 'itemIds', updatedItem.id);
        }
      }

      const duplicateQuoteInBatch = priceRecordsToSave.some(
        (existingPr) =>
          existingPr.sourceDocumentId === receipt.sourceDocId &&
          existingPr.itemId === targetItemId &&
          existingPr.referenceDate === quoteDate &&
          Math.abs(existingPr.price - unitPrice) < 0.005
      );
      if (duplicateQuoteInBatch) continue;

      const priceHash = stableShortHash(
        `${profileId}|${receipt.sourceDocId}|${targetItemId}|${quoteDate}|${unitPrice}|${prod.name}`
      );
      const priceId = `pr_nf_${profileHash}_${priceHash}_${nextOccurrenceIndex(`pr_nf:${priceHash}`)}`;
      priceRecordsToSave.push({
        id: priceId,
        profileId,
        itemId: targetItemId,
        itemName: targetItemName.slice(0, 180),
        price: unitPrice,
        referenceDate: quoteDate,
        unit: prod.unit || 'un',
        brand: prod.brand?.trim() || undefined,
        supplierName: receipt.establishment.trim() || undefined,
        packageSize: prod.packageSize ?? undefined,
        packageUnit: prod.packageUnit || undefined,
        sourceDocumentId: receipt.sourceDocId,
        originalReceiptName: (prod.originalReceiptName || prod.name).slice(0, 180),
        ...(prod.quantity && prod.quantity > 0 ? { quantity: prod.quantity } : {}),
        ...(prod.lineTotal && prod.lineTotal > 0 ? { totalPaid: round2(prod.lineTotal) } : {}),
        ...(prod.isPromotion || (prod.discountAmount && prod.discountAmount > 0)
          ? { isPromotion: true }
          : {}),
        ...(prod.discountAmount && prod.discountAmount > 0
          ? { discountAmount: round2(prod.discountAmount) }
          : {}),
        source: `Nota fiscal (${receipt.sourceFileName})`,
        notes: `Produto da nota fiscal: ${prod.name.slice(0, 100)} (${prod.category}) — atualizado no histórico de preços sem somar gasto duplicado.`,
        dataOrigin: 'usuario',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      registerDocLink(receipt.sourceDocId, 'priceIds', priceId);
    }
  };

  // --------------------------------------------------------------------------
  // 1. NOTAS FISCAIS CONSOLIDADAS (1 ÚNICA TRANSAÇÃO POR NOTA NÃO MESCLADA)
  // --------------------------------------------------------------------------
  let consolidatedReceiptsCount = 0;
  const receiptByDocId = new Map<string, ExtractedReceiptTransaction>();

  for (const receipt of params.receipts) {
    receiptByDocId.set(receipt.sourceDocId, receipt);
    if (!receipt.included) {
      ignoredUncheckedCount += 1;
      ignoredReasonsSet.add('Nota/documento desmarcado pelo usuário na revisão');
      continue;
    }
    if (skippedReceiptIds.has(receipt.id)) continue;
    if (mergedReceiptIds.has(receipt.id)) {
      // Será vinculada e enriquecida na transação correspondente do extrato bancário (sem duplicar gasto!)
      continue;
    }
    if (receipt.totalAmount === null || receipt.totalAmount <= 0) continue;

    const retroactiveGeneral = retroactiveGeneralByReceiptId.get(receipt.id);
    const receiptDate = receipt.purchaseDate || nowIso.slice(0, 10);
    const receiptTotal = round2(receipt.totalAmount);
    const receiptAccessKey = receipt.accessKey?.trim().toLowerCase() || '';
    const receiptSig = buildTransactionSignature(
      receiptDate,
      receiptTotal,
      receipt.establishment || receipt.sourceFileName
    );
    if (!retroactiveGeneral) {
      const alreadyExistsByKey = receiptAccessKey && existingExternalIds.has(receiptAccessKey);
      const existingCount = existingExpenseSigCounts.get(receiptSig) || 0;
      if (alreadyExistsByKey || existingCount > 0) {
        if (existingCount > 0) {
          existingExpenseSigCounts.set(receiptSig, existingCount - 1);
        }
        skippedDuplicatesCount += 1;
        ignoredReasonsSet.add('Nota fiscal já registrada anteriormente (proteção contra duplicidade)');
        continue;
      }
    }

    consolidatedReceiptsCount += 1;
    const groupName = mapSmartCategoryToPlatformGroup(receipt.dominantCategory, mode);
    ensureGroup(groupName);

    const receiptOcc = nextOccurrenceIndex(`nf:${receiptSig}`);
    const receiptSeed = receiptAccessKey || `${receiptSig}|${receiptOcc}`;
    const receiptItemId = `item_nf_${profileHash}_${stableShortHash(receiptSeed)}_${sanitizeIdPart(
      receipt.establishment || receipt.sourceFileName
    ).slice(0, 14)}`;
    const breakdownText = formatReceiptBreakdownSummary(receipt);
    const detailParts = [
      receipt.cnpj ? `CNPJ ${receipt.cnpj}` : '',
      receipt.purchaseTime ? `às ${receipt.purchaseTime}` : '',
      receipt.paymentMethod ? `Pagamento: ${receipt.paymentMethod}` : '',
      receipt.discountTotal && receipt.discountTotal > 0
        ? `Desconto: R$ ${receipt.discountTotal.toFixed(2).replace('.', ',')}`
        : '',
    ].filter(Boolean);

    const explicitReceiptDivision =
      receipt.establishmentDivision && receipt.establishmentDivision !== 'nao_identificado'
        ? receipt.establishmentDivision
        : undefined;
    const resolvedReceiptDivision =
      explicitReceiptDivision ||
      mapSmartCategoryToEstablishmentDivision(receipt.dominantCategory, receipt.establishment);
    const cleanReceiptCnpj = normalizeCnpjDigits(receipt.cnpj);

    // Se houver compra geral anterior correspondente na cesta, arquiva-a para substituir pelo detalhamento sem somar 2x
    if (retroactiveGeneral) {
      itemsToSaveMap.set(retroactiveGeneral.id, {
        ...retroactiveGeneral,
        active: false,
        isArchived: true,
        reconciledByDocId: receipt.sourceDocId,
        notes: [
          retroactiveGeneral.notes || '',
          `Substituída retroativamente pelo detalhamento da nota fiscal (${receipt.sourceFileName}) sem duplicar o total de gastos.`,
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 980),
        updatedAt: nowIso,
      });
    }

    const retroactiveMatch = matchMetaByReceiptId.get(receipt.id);
    const retroactiveAudit: ReconciliationAuditEntry | undefined = retroactiveGeneral
      ? {
          reconciledAt: nowIso,
          reconciledByDocId: receipt.sourceDocId,
          score: retroactiveMatch?.score ?? 85,
          confidenceTier:
            retroactiveMatch?.confidenceTier ||
            ((retroactiveMatch?.score ?? 85) >= 90 ? 'muito_alta' : 'media'),
          reason: (
            retroactiveMatch?.reason ||
            'Compra geral substituída retroativamente por nota fiscal detalhada.'
          ).slice(0, 260),
          replacedItemId: retroactiveGeneral.id,
          replacedItemName: retroactiveGeneral.name.slice(0, 160),
          replacedMonthlySpend: round2(retroactiveGeneral.monthlySpend),
          restorable: true,
        }
      : undefined;
    const receiptLinkedDocIds = Array.from(
      new Set(
        [
          receipt.sourceDocId,
          ...(retroactiveGeneral?.linkedDocumentIds || []),
          retroactiveGeneral?.reconciledByDocId || '',
        ].filter(Boolean)
      )
    ).slice(0, 10);

    const receiptItem: BasketItem = {
      id: receiptItemId,
      profileId,
      profileMode: mode,
      name: (receipt.establishment || `Compra em nota (${receipt.sourceFileName})`).slice(0, 180),
      description: `Nota fiscal consolidada (${receipt.items.length} item(ns): ${breakdownText}).`.slice(0, 480),
      group: groupName,
      subcategory: receipt.dominantCategory,
      classification: isEssentialSmartCategory(receipt.dominantCategory) ? 'Essencial' : 'Discricionário',
      monthlySpend: receiptTotal,
      oldPrice: 0, // Regra absoluta: nunca inventar preço anterior
      currentPrice: receiptTotal,
      oldPriceDate: receipt.purchaseDate || nowIso.slice(0, 10),
      currentPriceDate: receipt.purchaseDate || nowIso.slice(0, 10),
      unit: 'compra',
      quantity: 1,
      baseQuantity: 1,
      consumptionFrequency: 'mensal',
      expenseNature: 'Variável',
      recurrenceType: 'Eventual',
      accountingType: 'Consumo',
      ...(receipt.establishment ? { supplierName: receipt.establishment.slice(0, 160) } : {}),
      dataOrigin: 'usuario',
      detailLevel: 'detailed_product',
      establishmentDivision: resolvedReceiptDivision,
      productCategory: receipt.items.length > 0 ? 'Compra detalhada por nota fiscal' : 'Compra detalhada',
      ...(cleanReceiptCnpj ? { establishmentCnpj: cleanReceiptCnpj } : {}),
      classificationConfidence: receipt.classificationConfidence || receipt.confidence,
      classificationSource: receipt.classificationSource || 'local_rules',
      classificationConfirmed: resolvedReceiptDivision !== 'nao_identificado',
      ...(receipt.accessKey ? { externalTransactionId: receipt.accessKey.slice(0, 128) } : {}),
      ...(receiptLinkedDocIds.length > 0 ? { linkedDocumentIds: receiptLinkedDocIds } : {}),
      ...(retroactiveGeneral ? { reconciledByDocId: receipt.sourceDocId } : {}),
      ...(retroactiveAudit ? { reconciliationAudit: retroactiveAudit } : {}),
      notes: [
        `Transação única de nota fiscal (${receipt.sourceFileName}).`,
        retroactiveGeneral
          ? `Conciliada retroativamente substituindo compra geral anterior (${retroactiveGeneral.name}).`
          : '',
        breakdownText ? `Detalhamento: ${breakdownText}.` : '',
        detailParts.length > 0 ? detailParts.join(' · ') : '',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 980),
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(receiptItemId, receiptItem);
    registerDocLink(receipt.sourceDocId, 'itemIds', receiptItemId);
    const docBucket = ensureDocBucket(receipt.sourceDocId);
    docBucket.totalAmount = round2(docBucket.totalAmount + receiptTotal);
    docBucket.movementsCount += 1;

    // Atualiza histórico de preços dos produtos internos SEM adicionar gasto duplicado
    recordReceiptItemsPriceHistory(receipt, receiptItemId);
  }

  // --------------------------------------------------------------------------
  // 2. RECORRÊNCIAS CONFIRMADAS + DESPESAS DE EXTRATOS BANCÁRIOS
  // --------------------------------------------------------------------------
  const confirmedRecurrenceKeys = new Set(
    params.recurrences.filter((r) => r.confirmed).map((r) => r.groupKey)
  );
  const coveredByRecurrence = new Set<string>();
  let confirmedRecurrencesCount = 0;

  for (const rec of params.recurrences) {
    if (!rec.confirmed) continue;
    const groupName = mapSmartCategoryToPlatformGroup(rec.category, mode);
    ensureGroup(groupName);
    confirmedRecurrencesCount += 1;

    const linkedExps = params.expenses.filter((e) => rec.expenseIds.includes(e.id));
    linkedExps.forEach((e) => coveredByRecurrence.add(e.id));

    const sortedDates = [...rec.dates].sort();
    const earliestDate = sortedDates[0] || nowIso.slice(0, 10);
    const latestDate = sortedDates[sortedDates.length - 1] || nowIso.slice(0, 10);
    const hasTwoRealPoints = rec.amounts.length >= 2 && earliestDate !== latestDate;

    const recDivision = mapSmartCategoryToEstablishmentDivision(rec.category, rec.label);
    const recLinkedDocIds = Array.from(
      new Set(linkedExps.map((e) => e.sourceDocId).filter(Boolean))
    ).slice(0, 10);
    const recSeed = `${profileId}|rec|${rec.groupKey || rec.label}|${latestDate}|${round2(rec.latestAmount)}`;
    const recItemId = `item_rec_${profileHash}_${stableShortHash(recSeed)}_${sanitizeIdPart(rec.label).slice(0, 14)}`;
    const recItem: BasketItem = {
      id: recItemId,
      profileId,
      profileMode: mode,
      name: rec.label.slice(0, 180),
      description: `Despesa recorrente confirmada (${rec.frequencyLabel}).`,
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
      accountingType: resolveAccountingTypeForCategory(rec.category),
      ...(rec.institution ? { supplierName: rec.institution.slice(0, 160) } : {}),
      dataOrigin: 'usuario',
      detailLevel: 'general_purchase',
      establishmentDivision: recDivision,
      productCategory: 'Despesa recorrente (extrato)',
      classificationConfidence: 'alta',
      classificationSource: 'user_learned',
      classificationConfirmed: true,
      ...(recLinkedDocIds.length > 0 ? { linkedDocumentIds: recLinkedDocIds } : {}),
      notes: `Confirmada como recorrente com base em ${rec.occurrencesCount} lançamento(s) real(is).`,
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(recItemId, recItem);
    for (const exp of linkedExps) {
      registerDocLink(exp.sourceDocId, 'itemIds', recItemId);
      const b = ensureDocBucket(exp.sourceDocId);
      b.movementsCount += 1;
      if (exp.amount && exp.amount > 0) {
        b.totalAmount = round2(b.totalAmount + exp.amount);
      }
      if (exp.amount && exp.amount > 0 && exp.date) {
        const prSeed = `${recItemId}|${exp.date}|${round2(exp.amount)}|${exp.sourceDocId}`;
        const prId = `pr_rec_${profileHash}_${stableShortHash(prSeed)}_${nextOccurrenceIndex(`pr_rec:${prSeed}`)}`;
        priceRecordsToSave.push({
          id: prId,
          profileId,
          itemId: recItemId,
          itemName: recItem.name,
          price: round2(exp.amount),
          referenceDate: exp.date,
          unit: 'mês',
          supplierName: exp.institution || undefined,
          source: `Extrato bancário (${exp.sourceFileName})`,
          dataOrigin: 'usuario',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        registerDocLink(exp.sourceDocId, 'priceIds', prId);
      }
    }
  }

  let newExpensesCount = 0;
  const standaloneExpenses: ExtractedExpenseItem[] = [];
  for (const e of params.expenses) {
    if (coveredByRecurrence.has(e.id)) continue;
    if (e.movementType === 'credito') continue;
    if (e.isInternalTransfer) {
      ignoredTransfersCount += 1;
      ignoredReasonsSet.add('Transferências internas entre contas próprias (evita dupla contagem)');
      continue;
    }
    if (e.isCardBillPayment) {
      ignoredCardBillsCount += 1;
      ignoredReasonsSet.add('Pagamentos de fatura de cartão (evita somar fatura + compras)');
      continue;
    }
    if (!e.included) {
      ignoredUncheckedCount += 1;
      ignoredReasonsSet.add('Lançamentos desmarcados pelo usuário na revisão');
      continue;
    }
    if (e.amount === null || !Number.isFinite(e.amount) || e.amount <= 0) continue;
    standaloneExpenses.push(e);
  }

  for (const exp of standaloneExpenses) {
    const enrichedReceipt = mergedReceiptByExpenseId.get(exp.id);
    const effectiveCategory = enrichedReceipt ? enrichedReceipt.dominantCategory : exp.category;
    const expDate = exp.date || nowIso.slice(0, 10);
    const expAmount = round2(exp.amount!);
    const externalKey = (exp.externalTransactionId || enrichedReceipt?.accessKey || '')
      .trim()
      .toLowerCase();
    const expLabelForSig = enrichedReceipt?.establishment || exp.description.trim() || exp.institution;
    const expSig = buildTransactionSignature(expDate, expAmount, expLabelForSig);
    const expOccInBatch = nextOccurrenceIndex(`exp:${expSig}`);

    // Proteção contra duplicidade: bloqueia reimportação da mesma movimentação já persistida no controle financeiro
    const existingCountForSig = existingExpenseSigCounts.get(expSig) || 0;
    const isDuplicateByExternalId = Boolean(externalKey && existingExternalIds.has(externalKey));
    const isDuplicateBySignature = existingCountForSig > 0;
    if (isDuplicateByExternalId || isDuplicateBySignature) {
      if (isDuplicateBySignature) {
        existingExpenseSigCounts.set(expSig, existingCountForSig - 1);
      }
      skippedDuplicatesCount += 1;
      ignoredReasonsSet.add('Movimentações já salvas anteriormente (proteção contra duplicidade)');
      continue;
    }

    if (externalKey) {
      existingExternalIds.add(externalKey);
    }

    newExpensesCount += 1;
    const groupName = mapSmartCategoryToPlatformGroup(effectiveCategory, mode);
    ensureGroup(groupName);
    const isConfirmedRec = Boolean(
      exp.recurrenceGroupKey && confirmedRecurrenceKeys.has(exp.recurrenceGroupKey)
    );

    const expSeed = externalKey || `${profileId}|${expSig}|${expOccInBatch}`;
    const expId = `item_exp_${profileHash}_${stableShortHash(expSeed)}_${
      sanitizeIdPart(enrichedReceipt?.establishment || exp.description)
        .slice(0, 14)
        .replace(/_+$/g, '') || 'item'
    }`;

    const breakdownText = enrichedReceipt ? formatReceiptBreakdownSummary(enrichedReceipt) : '';
    const explicitExpDivision =
      exp.establishmentDivision && exp.establishmentDivision !== 'nao_identificado'
        ? exp.establishmentDivision
        : undefined;
    const resolvedStandaloneDivision =
      (enrichedReceipt?.establishmentDivision &&
        enrichedReceipt.establishmentDivision !== 'nao_identificado'
        ? enrichedReceipt.establishmentDivision
        : explicitExpDivision) ||
      mapSmartCategoryToEstablishmentDivision(
        effectiveCategory,
        enrichedReceipt?.establishment || exp.description
      );
    const cleanStandaloneCnpj = normalizeCnpjDigits(
      enrichedReceipt?.cnpj || exp.establishmentCnpj
    );
    const standaloneEstablishment = (
      enrichedReceipt?.establishment ||
      exp.description.trim() ||
      exp.institution
    ).slice(0, 160);

    const crossMatchMeta = matchMetaByExpenseId.get(exp.id);
    const expLinkedDocIds = Array.from(
      new Set([exp.sourceDocId, enrichedReceipt?.sourceDocId || ''].filter(Boolean))
    ).slice(0, 10);
    const expReconciliationAudit: ReconciliationAuditEntry | undefined = enrichedReceipt
      ? {
          reconciledAt: nowIso,
          reconciledByDocId: enrichedReceipt.sourceDocId,
          score: crossMatchMeta?.score ?? 90,
          confidenceTier:
            crossMatchMeta?.confidenceTier ||
            ((crossMatchMeta?.score ?? 90) >= 90 ? 'muito_alta' : 'media'),
          reason: (
            crossMatchMeta?.reason ||
            'Extrato bancário conciliado com nota fiscal correspondente sem duplicidade.'
          ).slice(0, 260),
          restorable: true,
        }
      : undefined;
    const installmentSuffix =
      exp.installmentCurrent && exp.installmentTotal
        ? ` (Parcela ${exp.installmentCurrent}/${exp.installmentTotal})`
        : '';

    const expItem: BasketItem = {
      id: expId,
      profileId,
      profileMode: mode,
      name: enrichedReceipt
        ? (enrichedReceipt.establishment || exp.description).trim().slice(0, 180)
        : buildGeneralPurchaseDisplayName(resolvedStandaloneDivision, exp.description.trim()),
      description: enrichedReceipt
        ? `Extrato vinculado à nota fiscal (${enrichedReceipt.items.length} item(ns): ${breakdownText})${installmentSuffix}.`.slice(
            0,
            480
          )
        : exp.institution
          ? `Compra geral não detalhada importada do extrato (${exp.institution}${exp.paymentChannel ? ` · ${exp.paymentChannel}` : ''})${installmentSuffix}.`
          : `Compra geral não detalhada importada do extrato${exp.paymentChannel ? ` (${exp.paymentChannel})` : ''}${installmentSuffix}.`,
      group: groupName,
      subcategory: effectiveCategory,
      classification: isEssentialSmartCategory(effectiveCategory) ? 'Essencial' : 'Discricionário',
      monthlySpend: expAmount,
      oldPrice: 0,
      currentPrice: expAmount,
      oldPriceDate: exp.date || nowIso.slice(0, 10),
      currentPriceDate: exp.date || nowIso.slice(0, 10),
      unit: enrichedReceipt ? 'compra' : 'lançamento',
      quantity: 1,
      baseQuantity: 1,
      consumptionFrequency: 'mensal',
      expenseNature: isConfirmedRec ? 'Fixa' : 'Variável',
      recurrenceType: isConfirmedRec ? 'Recorrente' : 'Eventual',
      accountingType: resolveAccountingTypeForCategory(effectiveCategory),
      ...(standaloneEstablishment ? { supplierName: standaloneEstablishment } : {}),
      dataOrigin: 'usuario',
      detailLevel: enrichedReceipt ? 'detailed_product' : 'general_purchase',
      establishmentDivision: resolvedStandaloneDivision,
      productCategory: enrichedReceipt
        ? 'Compra detalhada por nota fiscal'
        : 'Compra geral não detalhada',
      ...(cleanStandaloneCnpj ? { establishmentCnpj: cleanStandaloneCnpj } : {}),
      classificationConfidence: enrichedReceipt
        ? enrichedReceipt.classificationConfidence || enrichedReceipt.confidence
        : exp.categoryConfidence,
      classificationSource: enrichedReceipt
        ? enrichedReceipt.classificationSource || 'local_rules'
        : exp.classificationSource || 'local_rules',
      classificationConfirmed: enrichedReceipt
        ? resolvedStandaloneDivision !== 'nao_identificado'
        : Boolean(exp.classificationConfirmed),
      ...(exp.externalTransactionId
        ? { externalTransactionId: exp.externalTransactionId.slice(0, 128) }
        : enrichedReceipt?.accessKey
          ? { externalTransactionId: enrichedReceipt.accessKey.slice(0, 128) }
          : {}),
      ...(typeof exp.installmentCurrent === 'number' && exp.installmentCurrent > 0
        ? { installmentCurrent: exp.installmentCurrent }
        : {}),
      ...(typeof exp.installmentTotal === 'number' && exp.installmentTotal > 0
        ? { installmentTotal: exp.installmentTotal }
        : {}),
      ...(expLinkedDocIds.length > 0 ? { linkedDocumentIds: expLinkedDocIds } : {}),
      ...(enrichedReceipt ? { reconciledByDocId: enrichedReceipt.sourceDocId } : {}),
      ...(expReconciliationAudit ? { reconciliationAudit: expReconciliationAudit } : {}),
      notes: enrichedReceipt
        ? `Conciliado automaticamente (Extrato + Nota ${enrichedReceipt.sourceFileName}) sem duplicidade. ${breakdownText}.`.slice(
            0,
            980
          )
        : (exp.categoryReason || `Compra geral não detalhada importada de ${exp.sourceFileName}.`).slice(0, 980),
      active: true,
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    itemsToSaveMap.set(expId, expItem);
    registerDocLink(exp.sourceDocId, 'itemIds', expId);
    const expBucket = ensureDocBucket(exp.sourceDocId);
    expBucket.totalAmount = round2(expBucket.totalAmount + expAmount);
    expBucket.movementsCount += 1;

    if (enrichedReceipt) {
      consolidatedReceiptsCount += 1;
      registerDocLink(enrichedReceipt.sourceDocId, 'itemIds', expId);
      const recBucket = ensureDocBucket(enrichedReceipt.sourceDocId);
      recBucket.totalAmount = round2(recBucket.totalAmount + (enrichedReceipt.totalAmount || expAmount));
      recBucket.movementsCount += 1;
      // Atualiza histórico de preços dos itens internos da nota vinculada sem criar despesa duplicada
      recordReceiptItemsPriceHistory(enrichedReceipt, expId);
    }
    // REGRA FUNDAMENTAL: compras gerais não detalhadas de extrato entram em GASTOS,
    // mas NUNCA poluem o histórico individual de preços de produtos!
  }

  // --------------------------------------------------------------------------
  // 3. ENTRADAS / RECEITAS DE EXTRATOS (SOMENTE AS CONFIRMADAS PELO CLIENTE)
  // --------------------------------------------------------------------------
  let confirmedInflowsCount = 0;
  const incomeRole = getIncomeRoleForMode(mode);

  for (const inf of params.inflows) {
    if (!inf.confirmed) {
      if (inf.amount !== null && inf.amount > 0) {
        ignoredUncheckedCount += 1;
        ignoredReasonsSet.add('Entradas/créditos não confirmados pelo usuário na revisão');
      }
      continue;
    }
    if (inf.amount === null || !Number.isFinite(inf.amount) || inf.amount <= 0) continue;

    const nominal = round2(inf.amount);
    const refDate = inf.date || nowIso.slice(0, 10);
    const sourceLabel = `${inf.description.trim().slice(0, 180)}${inf.institution ? ` (${inf.institution})` : ''}`;
    const incSig = buildTransactionSignature(refDate, nominal, sourceLabel);
    const existingIncCount = existingIncomeSigCounts.get(incSig) || 0;
    if (existingIncCount > 0) {
      existingIncomeSigCounts.set(incSig, existingIncCount - 1);
      skippedDuplicatesCount += 1;
      ignoredReasonsSet.add('Entradas já registradas anteriormente (proteção contra duplicidade)');
      continue;
    }

    confirmedInflowsCount += 1;
    const incOcc = nextOccurrenceIndex(`inc:${incSig}`);
    const incId = `inc_imp_${profileHash}_${stableShortHash(`${profileId}|${incSig}|${incOcc}`)}_${sanitizeIdPart(
      inf.description
    ).slice(0, 14)}`;
    const kindLabel =
      inf.inflowKind === 'salario'
        ? 'Salário / Remuneração'
        : inf.inflowKind === 'rendimento'
          ? 'Rendimento'
          : inf.inflowKind === 'reembolso'
            ? 'Reembolso'
            : inf.inflowKind === 'pix_recebido'
              ? 'PIX recebido'
              : 'Entrada bancária';

    const record: IncomeRecord = {
      id: incId,
      profileId,
      profileMode: mode,
      referenceDate: refDate,
      nominalIncome: nominal,
      netIncome: nominal,
      incomeType: 'liquido',
      source: sourceLabel,
      incomeRole,
      dataOrigin: 'usuario',
      notes: `${kindLabel} confirmada via Importação Inteligente (${inf.sourceFileName}).`,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    incomeRecordsToSave.push(record);
    registerDocLink(inf.sourceDocId, 'incomeIds', incId);
    const docBucket = ensureDocBucket(inf.sourceDocId);
    docBucket.movementsCount += 1;
  }

  // --------------------------------------------------------------------------
  // 4. HISTÓRICO DE DOCUMENTOS IMPORTADOS (COM METADADOS DA NOTA & STORAGE)
  // --------------------------------------------------------------------------
  const importedDocuments: ImportedDocumentRecord[] = params.documents
    .filter((doc) => doc.status !== 'erro')
    .map((doc) => {
      const links = docLinks.get(doc.id);
      const receipt = receiptByDocId.get(doc.id);
      const storagePath = params.storagePathsByDocId?.[doc.id];

      let receiptMetadata: ImportedDocumentReceiptMetadata | undefined;
      if (receipt) {
        receiptMetadata = {
          ...(receipt.cnpj ? { cnpj: receipt.cnpj.slice(0, 24) } : {}),
          ...(receipt.purchaseDate ? { purchaseDate: receipt.purchaseDate.slice(0, 32) } : {}),
          ...(receipt.purchaseTime ? { purchaseTime: receipt.purchaseTime.slice(0, 10) } : {}),
          ...(receipt.discountTotal !== null && receipt.discountTotal > 0
            ? { discountTotal: round2(receipt.discountTotal) }
            : {}),
          ...(receipt.paymentMethod ? { paymentMethod: receipt.paymentMethod.slice(0, 60) } : {}),
          ...(receipt.categoryBreakdown.length > 0
            ? { categoryBreakdown: receipt.categoryBreakdown.slice(0, 20) }
            : {}),
          ...(receipt.items.length > 0
            ? {
                itemsSummary: receipt.items.slice(0, 60).map((it) => ({
                  name: it.name.slice(0, 140),
                  ...(it.quantity !== null ? { quantity: it.quantity } : {}),
                  ...(it.unit ? { unit: it.unit.slice(0, 32) } : {}),
                  ...(it.unitPrice !== null ? { unitPrice: round2(it.unitPrice) } : {}),
                  ...(it.lineTotal !== null ? { lineTotal: round2(it.lineTotal) } : {}),
                  category: it.category,
                })),
              }
            : {}),
        };
      }

      const resolvedStatus: SmartImportProcessingStatus =
        doc.processingStatus ||
        (doc.status === 'processado' ? 'concluido' : doc.status === 'parcial' ? 'revisao' : 'falha');

      const resolvedTotal =
        receipt?.totalAmount ??
        doc.documentTotal ??
        (links && links.totalAmount > 0 ? links.totalAmount : undefined);

      const resolvedMovements =
        doc.movementsCount ??
        (links && links.movementsCount > 0
          ? links.movementsCount
          : doc.extractedExpensesCount + (receipt ? 1 : doc.extractedProductsCount));

      return {
        id: doc.id,
        profileId,
        fileName: doc.fileName.slice(0, 180),
        mimeType: doc.mimeType.slice(0, 100),
        sizeBytes: Math.max(0, Math.round(doc.sizeBytes)),
        fileHash: doc.fileHash.slice(0, 128),
        documentType: doc.documentType,
        processingStatus: resolvedStatus,
        ...(doc.processingMethod ? { processingMethod: doc.processingMethod } : {}),
        ...(typeof doc.aiCallsUsed === 'number' && Number.isFinite(doc.aiCallsUsed)
          ? { aiCallsUsed: Math.max(0, Math.round(doc.aiCallsUsed)) }
          : {}),
        ...(typeof doc.estimatedCostBrl === 'number' && Number.isFinite(doc.estimatedCostBrl)
          ? { estimatedCostBrl: Math.max(0, Number(doc.estimatedCostBrl.toFixed(4))) }
          : {}),
        ...(doc.hasTotalDivergence ? { hasTotalDivergence: true } : {}),
        ...(doc.errorMessage ? { errorMessage: doc.errorMessage.slice(0, 400) } : {}),
        ...(doc.establishmentOrInstitution
          ? { establishmentOrInstitution: doc.establishmentOrInstitution.slice(0, 160) }
          : {}),
        ...(doc.documentDate ? { documentDate: doc.documentDate.slice(0, 32) } : {}),
        ...(doc.periodStart ? { periodStart: doc.periodStart.slice(0, 32) } : {}),
        ...(doc.periodEnd ? { periodEnd: doc.periodEnd.slice(0, 32) } : {}),
        ...(typeof doc.statementBalance === 'number' && Number.isFinite(doc.statementBalance)
          ? { statementBalance: round2(doc.statementBalance) }
          : {}),
        ...(typeof resolvedTotal === 'number' && Number.isFinite(resolvedTotal) && resolvedTotal >= 0
          ? { totalAmount: round2(resolvedTotal) }
          : {}),
        movementsCount: Math.max(0, Math.round(resolvedMovements)),
        ...(storagePath ? { storagePath: storagePath.slice(0, 400) } : {}),
        ...(receiptMetadata ? { receiptMetadata } : {}),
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

  const basketPurchasesCount =
    consolidatedReceiptsCount + newExpensesCount + confirmedRecurrencesCount;
  const totalImportedTransactionsCount = basketPurchasesCount + confirmedInflowsCount;

  return {
    profile: {
      ...params.baseProfile,
      updatedAt: nowIso,
    },
    consumptionGroups: Array.from(groupsMap.values()),
    itemsToSave: Array.from(itemsToSaveMap.values()),
    priceRecordsToSave,
    incomeRecordsToSave,
    importedDocuments,
    stats: {
      newProductsCount: 0,
      updatedProductsCount: 0,
      newPriceQuotesCount: priceRecordsToSave.length,
      newExpensesCount,
      confirmedRecurrencesCount,
      salaryRecordsCount: incomeRecordsToSave.length,
      documentsRecordedCount: importedDocuments.length,
      consolidatedReceiptsCount,
      mergedDuplicatesCount,
      confirmedInflowsCount,
      totalImportedTransactionsCount,
      basketPurchasesCount,
      skippedDuplicatesCount,
      ignoredTransfersCount,
      ignoredCardBillsCount,
      ignoredUncheckedCount,
      ignoredReasons: Array.from(ignoredReasonsSet),
    },
  };
}

/**
 * Desfaz uma conciliação sem destruir o histórico:
 * - Restaura a compra geral original arquivada (se houver) como ativa na cesta;
 * - Arquiva (ou desvincula) o item conciliado mantendo trilha de auditoria clara nas notas.
 */
export function buildUndoReconciliationItems(
  reconciledItem: BasketItem,
  archivedOriginalItem?: BasketItem | null
): BasketItem[] {
  const nowIso = new Date().toISOString();
  const updated: BasketItem[] = [];

  if (archivedOriginalItem) {
    updated.push({
      ...archivedOriginalItem,
      active: true,
      isArchived: false,
      reconciledByDocId: '',
      notes: [
        archivedOriginalItem.notes || '',
        `Restaurada manualmente ao desfazer conciliação em ${nowIso.slice(0, 10)}.`,
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 980),
      updatedAt: nowIso,
    });

    updated.push({
      ...reconciledItem,
      active: false,
      isArchived: true,
      reconciliationAudit: reconciledItem.reconciliationAudit
        ? {
            ...reconciledItem.reconciliationAudit,
            restorable: false,
            reason: `${reconciledItem.reconciliationAudit.reason} (Conciliação desfeita em ${nowIso.slice(0, 10)})`.slice(
              0,
              260
            ),
          }
        : undefined,
      notes: [
        reconciledItem.notes || '',
        `Conciliação desfeita manualmente em ${nowIso.slice(0, 10)}; compra geral original restaurada.`,
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 980),
      updatedAt: nowIso,
    });
  } else {
    // Conciliação intra-lote (extrato + nota no mesmo lançamento): desvincula a nota mantendo o gasto como compra geral
    updated.push({
      ...reconciledItem,
      detailLevel: 'general_purchase',
      productCategory: 'Compra geral não detalhada',
      reconciledByDocId: '',
      linkedDocumentIds: reconciledItem.linkedDocumentIds?.slice(0, 1),
      reconciliationAudit: reconciledItem.reconciliationAudit
        ? {
            ...reconciledItem.reconciliationAudit,
            restorable: false,
            reason: `${reconciledItem.reconciliationAudit.reason} (Vínculo desfeito em ${nowIso.slice(0, 10)})`.slice(
              0,
              260
            ),
          }
        : undefined,
      notes: [
        reconciledItem.notes || '',
        `Vínculo de conciliação desfeito manualmente em ${nowIso.slice(0, 10)}.`,
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 980),
      updatedAt: nowIso,
    });
  }

  return updated;
}
