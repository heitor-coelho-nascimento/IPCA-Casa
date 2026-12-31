/**
 * IPCA-Minha Casa: Motor de Inteligência de Consumo, Histórico de Preços e Inflação Pessoal (Cesta 2.0)
 *
 * Princípios invioláveis:
 * - Nunca inventa produtos, preços ou datas.
 * - Compras gerais não detalhadas (extrato) entram no gasto total, mas NUNCA na inflação individual de preços.
 * - Nunca exibe variação percentual sem pelo menos 2 observações comparáveis.
 * - Preço por unidade canônica (R$/kg, R$/L) é referência visual, sem misturar embalagens diferentes no índice.
 */
import type {
  BasketDetailLevel,
  BasketItem,
  CategoryConsumptionSummary,
  ConsumptionIntelligenceSummary,
  EstablishmentDivisionId,
  FrequentProductInsight,
  MonthlySpendTrendPoint,
  PriceRecord,
  ProductPriceAnalytics,
  ProductPriceObservationPoint,
} from '../types';
import {
  ESTABLISHMENT_DIVISIONS,
  normalizeCanonicalProduct,
  normalizeCatalogText,
  resolveBasketItemDetailLevel,
  resolveBasketItemDivision,
} from './basketCatalog';
import { calculateNormalizedUnitPrice, resolveUnitDefinition } from './units';

export type BasketPeriodFilter = 'all' | '30d' | '90d' | 'ytd' | 'month';

export interface BasketIntelligenceFilters {
  period: BasketPeriodFilter;
  monthKey?: string; // YYYY-MM quando period === 'month'
  division: EstablishmentDivisionId | 'ALL';
  establishment: string; // 'ALL' ou nome normalizado/exato
  detailLevel: 'all' | BasketDetailLevel;
  searchTerm?: string;
}

export interface CrossPackageComparisonEntry {
  itemId: string;
  itemName: string;
  brand: string;
  packageLabel: string;
  packagePrice: number;
  unitPrice: number;
  canonicalUnit: string;
  isLowestUnitPrice: boolean;
}

export interface CrossPackageComparisonSummary {
  canonicalUnit: string; // 'kg' | 'L'
  entries: CrossPackageComparisonEntry[];
  savingsPercentVsHighest: number | null;
  methodologyNote: string;
}

const MONTH_SHORT_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function extractIsoDate(raw?: string | null): string {
  if (!raw) return '';
  const m = String(raw).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function formatMonthKeyPt(monthKey: string): string {
  const m = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey;
  const idx = Number(m[2]) - 1;
  const mon = MONTH_SHORT_PT[idx] || m[2];
  return `${mon}/${m[1].slice(2)}`;
}

/**
 * Resolve o preço de referência por unidade canônica (kg ou L) sem misturar embalagens no índice.
 */
export function resolveReferenceUnitPrice(params: {
  price: number;
  name?: string;
  packageSize?: number | null;
  packageUnit?: string;
  unit?: string;
}): { normalizedUnitPrice: number | null; canonicalUnit: string; label: string } {
  if (!Number.isFinite(params.price) || params.price <= 0) {
    return { normalizedUnitPrice: null, canonicalUnit: '', label: '' };
  }

  let size = params.packageSize ?? null;
  let unit = (params.packageUnit || '').trim();

  // Tenta extrair tamanho de embalagem da descrição quando não vier explícito (ex.: "Arroz 5 kg")
  if ((!size || size <= 0 || !unit) && params.name) {
    const norm = normalizeCanonicalProduct(params.name, size, unit);
    if (norm.normalizedSizeValue && norm.normalizedSizeUnit) {
      if (norm.normalizedSizeUnit === 'g') {
        size = norm.normalizedSizeValue;
        unit = 'g';
      } else if (norm.normalizedSizeUnit === 'ml') {
        size = norm.normalizedSizeValue;
        unit = 'ml';
      }
    }
  }

  // Se o próprio unit do item for kg/g/L/ml e não houver packageSize, assume 1 unidade da medida
  if ((!size || size <= 0) && params.unit) {
    const unitDef = resolveUnitDefinition(params.unit);
    if (unitDef.family === 'mass' || unitDef.family === 'volume') {
      size = 1;
      unit = params.unit;
    }
  }

  if (!size || size <= 0 || !unit) {
    return { normalizedUnitPrice: null, canonicalUnit: '', label: '' };
  }

  const def = resolveUnitDefinition(unit);
  if (def.family !== 'mass' && def.family !== 'volume') {
    return { normalizedUnitPrice: null, canonicalUnit: '', label: '' };
  }

  const calc = calculateNormalizedUnitPrice(params.price, size, unit);
  if (!calc.valid || calc.normalizedPrice === null || !Number.isFinite(calc.normalizedPrice)) {
    return { normalizedUnitPrice: null, canonicalUnit: '', label: '' };
  }

  const rounded = round2(calc.normalizedPrice);
  return {
    normalizedUnitPrice: rounded,
    canonicalUnit: calc.canonicalUnit,
    label: `R$ ${rounded.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}/${calc.canonicalUnit}`,
  };
}

/**
 * Calcula estatísticas completas do histórico de preços de um item detalhado:
 * anterior, atual, menor, maior, variação percentual (apenas com >= 2 observações),
 * último estabelecimento, preço de referência por kg/L e série temporal para gráfico.
 */
export function computeProductPriceAnalytics(
  item: BasketItem,
  priceHistory: PriceRecord[] = []
): ProductPriceAnalytics {
  const norm = normalizeCanonicalProduct(item.name, item.packageSize, item.packageUnit);
  const canonicalKey = item.canonicalProductKey || norm.canonicalProductKey;
  const canonicalLabel = item.canonicalProductLabel || norm.canonicalLabel || item.name;
  const productVariant = item.productVariant || norm.productVariant || '';
  const brand = (item.brand || '').trim();

  const rawItemRecords = priceHistory.filter(
    (rec) => rec.itemId === item.id && Number.isFinite(rec.price) && rec.price > 0
  );

  // Deduplica por (sourceDocumentId + data + preço) ou (data + preço + estabelecimento)
  const seenKeys = new Set<string>();
  const points: ProductPriceObservationPoint[] = [];

  for (const rec of rawItemRecords) {
    const date = extractIsoDate(rec.referenceDate || rec.date);
    if (!date) continue;
    const est = (rec.supplierName || item.supplierName || '').trim();
    const dedupKey = rec.sourceDocumentId
      ? `doc::${rec.sourceDocumentId}::${date}::${round2(rec.price)}`
      : `obs::${date}::${round2(rec.price)}::${normalizeCatalogText(est)}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const ref = resolveReferenceUnitPrice({
      price: rec.price,
      name: item.name,
      packageSize: rec.packageSize ?? item.packageSize,
      packageUnit: rec.packageUnit || item.packageUnit,
      unit: rec.unit || item.unit,
    });

    points.push({
      id: rec.id,
      date,
      price: round2(rec.price),
      normalizedUnitPrice: ref.normalizedUnitPrice,
      canonicalUnit: ref.canonicalUnit,
      establishment: est,
      isPromotion: Boolean(rec.isPromotion || (rec.discountAmount && rec.discountAmount > 0)),
      discountAmount:
        rec.discountAmount !== undefined && Number.isFinite(rec.discountAmount) && rec.discountAmount > 0
          ? round2(rec.discountAmount)
          : null,
      sourceDocumentId: rec.sourceDocumentId,
      originalReceiptName: rec.originalReceiptName,
      quantity: rec.quantity,
    });
  }

  // Fallback seguro para itens cadastrados antes de haver PriceRecords explícitos:
  // Só acrescenta oldPrice se existir data distinta e valor real > 0 (jamais inventa 2ª observação!)
  const itemCurrentDate = extractIsoDate(item.currentPriceDate) || extractIsoDate(item.createdAt);
  const itemOldDate = extractIsoDate(item.oldPriceDate);

  if (points.length === 0) {
    if (item.oldPrice > 0 && itemOldDate && itemOldDate !== itemCurrentDate) {
      const refOld = resolveReferenceUnitPrice({
        price: item.oldPrice,
        name: item.name,
        packageSize: item.packageSize,
        packageUnit: item.packageUnit,
        unit: item.unit,
      });
      points.push({
        id: `${item.id}_base_old`,
        date: itemOldDate,
        price: round2(item.oldPrice),
        normalizedUnitPrice: refOld.normalizedUnitPrice,
        canonicalUnit: refOld.canonicalUnit,
        establishment: (item.supplierName || '').trim(),
        isPromotion: false,
        discountAmount: null,
      });
    }
    if (item.currentPrice > 0 && itemCurrentDate) {
      const refCur = resolveReferenceUnitPrice({
        price: item.currentPrice,
        name: item.name,
        packageSize: item.packageSize,
        packageUnit: item.packageUnit,
        unit: item.unit,
      });
      points.push({
        id: `${item.id}_base_cur`,
        date: itemCurrentDate,
        price: round2(item.currentPrice),
        normalizedUnitPrice: refCur.normalizedUnitPrice,
        canonicalUnit: refCur.canonicalUnit,
        establishment: (item.supplierName || '').trim(),
        isPromotion: Boolean(item.lastPromotionFlag),
        discountAmount:
          item.lastDiscountAmount && item.lastDiscountAmount > 0
            ? round2(item.lastDiscountAmount)
            : null,
      });
    }
  } else if (
    points.length === 1 &&
    item.oldPrice > 0 &&
    itemOldDate &&
    itemOldDate !== points[0].date
  ) {
    const refOld = resolveReferenceUnitPrice({
      price: item.oldPrice,
      name: item.name,
      packageSize: item.packageSize,
      packageUnit: item.packageUnit,
      unit: item.unit,
    });
    points.push({
      id: `${item.id}_base_old`,
      date: itemOldDate,
      price: round2(item.oldPrice),
      normalizedUnitPrice: refOld.normalizedUnitPrice,
      canonicalUnit: refOld.canonicalUnit,
      establishment: (item.supplierName || '').trim(),
      isPromotion: false,
      discountAmount: null,
    });
  }

  // Ordenação cronológica crescente
  points.sort((a, b) => a.date.localeCompare(b.date));

  const observationsCount = points.length;
  const hasSufficientHistory = observationsCount >= 2 && !item.comparabilityBroken;

  const latestPoint = points[points.length - 1];
  const previousPoint = observationsCount >= 2 ? points[points.length - 2] : null;

  let minPoint = latestPoint;
  let maxPoint = latestPoint;
  for (const pt of points) {
    if (!minPoint || pt.price < minPoint.price) minPoint = pt;
    if (!maxPoint || pt.price > maxPoint.price) maxPoint = pt;
  }

  const currentPrice = latestPoint ? latestPoint.price : round2(Math.max(0, item.currentPrice || 0));
  const currentPriceDate = latestPoint ? latestPoint.date : itemCurrentDate;
  const previousPrice = hasSufficientHistory && previousPoint ? previousPoint.price : null;
  const previousPriceDate = hasSufficientHistory && previousPoint ? previousPoint.date : null;

  const variationPercent =
    hasSufficientHistory && previousPrice !== null && previousPrice > 0
      ? round2(((currentPrice / previousPrice) - 1) * 100)
      : null;

  const refNow = resolveReferenceUnitPrice({
    price: currentPrice,
    name: item.name,
    packageSize: item.packageSize,
    packageUnit: item.packageUnit,
    unit: item.unit,
  });

  return {
    itemId: item.id,
    canonicalProductKey: canonicalKey,
    canonicalLabel,
    productVariant,
    brand,
    observationsCount,
    hasSufficientHistory,
    previousPrice,
    previousPriceDate,
    currentPrice,
    currentPriceDate,
    minPrice: minPoint ? minPoint.price : currentPrice,
    minPriceDate: minPoint ? minPoint.date : currentPriceDate,
    minPriceEstablishment: minPoint?.establishment || (item.supplierName || '').trim(),
    maxPrice: maxPoint ? maxPoint.price : currentPrice,
    maxPriceDate: maxPoint ? maxPoint.date : currentPriceDate,
    maxPriceEstablishment: maxPoint?.establishment || (item.supplierName || '').trim(),
    variationPercent,
    lastEstablishment: latestPoint?.establishment || (item.supplierName || '').trim(),
    referenceUnitPrice: refNow.normalizedUnitPrice,
    referenceUnitLabel: refNow.label,
    hasPromotion: Boolean(latestPoint?.isPromotion || item.lastPromotionFlag),
    lastDiscountAmount:
      latestPoint?.discountAmount ??
      (item.lastDiscountAmount && item.lastDiscountAmount > 0 ? round2(item.lastDiscountAmount) : null),
    points,
  };
}

/**
 * Comparação visual de referência por kg/L entre apresentações diferentes do mesmo produto
 * (ex.: Arroz 1 kg vs Arroz 5 kg). Nunca altera a chave estrita de inflação pessoal.
 */
export function computeCrossPackageUnitComparison(
  items: BasketItem[],
  analyticsById: Map<string, ProductPriceAnalytics>
): CrossPackageComparisonSummary | null {
  if (!items || items.length < 2) return null;

  const candidates: Array<{
    item: BasketItem;
    unitPrice: number;
    canonicalUnit: string;
    packageLabel: string;
  }> = [];

  for (const it of items) {
    const stats = analyticsById.get(it.id);
    const ref =
      stats && stats.referenceUnitPrice !== null
        ? {
            normalizedUnitPrice: stats.referenceUnitPrice,
            canonicalUnit: stats.points[stats.points.length - 1]?.canonicalUnit || (stats.referenceUnitLabel.split('/')[1] || ''),
          }
        : resolveReferenceUnitPrice({
            price: it.currentPrice,
            name: it.name,
            packageSize: it.packageSize,
            packageUnit: it.packageUnit,
            unit: it.unit,
          });

    if (ref.normalizedUnitPrice !== null && ref.canonicalUnit) {
      const pkgLabel =
        it.packageSize && it.packageUnit
          ? `${String(it.packageSize).replace('.', ',')} ${it.packageUnit}`
          : it.unit || 'un';
      candidates.push({
        item: it,
        unitPrice: ref.normalizedUnitPrice,
        canonicalUnit: ref.canonicalUnit,
        packageLabel: pkgLabel,
      });
    }
  }

  if (candidates.length < 2) return null;

  // Garante unidade canônica compatível (todos kg ou todos L)
  const targetUnit = candidates[0].canonicalUnit;
  const compatible = candidates.filter((c) => c.canonicalUnit === targetUnit);
  if (compatible.length < 2) return null;

  const sorted = [...compatible].sort((a, b) => a.unitPrice - b.unitPrice);
  const lowest = sorted[0].unitPrice;
  const highest = sorted[sorted.length - 1].unitPrice;
  const savingsPercentVsHighest =
    highest > 0 && highest > lowest ? round2(((highest - lowest) / highest) * 100) : null;

  return {
    canonicalUnit: targetUnit,
    entries: sorted.map((c, idx) => ({
      itemId: c.item.id,
      itemName: c.item.name,
      brand: (c.item.brand || '').trim(),
      packageLabel: c.packageLabel,
      packagePrice: round2(c.item.currentPrice),
      unitPrice: c.unitPrice,
      canonicalUnit: targetUnit,
      isLowestUnitPrice: idx === 0 && highest > lowest,
    })),
    savingsPercentVsHighest,
    methodologyNote: `Referência visual em R$/${targetUnit} entre apresentações diferentes — cada embalagem permanece separada no cálculo da inflação pessoal.`,
  };
}

/**
 * Resolve o intervalo de datas [startIso, endIso] para o filtro de período da Cesta 2.0.
 */
export function resolvePeriodRange(
  period: BasketPeriodFilter,
  monthKey?: string,
  referenceDateIso?: string
): { startDate: string | null; endDate: string | null; label: string } {
  const today = referenceDateIso ? new Date(`${referenceDateIso}T12:00:00Z`) : new Date();
  const toIso = (d: Date) => d.toISOString().slice(0, 10);

  if (period === '30d') {
    const start = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
    return { startDate: toIso(start), endDate: toIso(today), label: 'Últimos 30 dias' };
  }
  if (period === '90d') {
    const start = new Date(today.getTime() - 90 * 24 * 60 * 60 * 1000);
    return { startDate: toIso(start), endDate: toIso(today), label: 'Últimos 90 dias' };
  }
  if (period === 'ytd') {
    return {
      startDate: `${today.getUTCFullYear()}-01-01`,
      endDate: toIso(today),
      label: `Ano de ${today.getUTCFullYear()}`,
    };
  }
  if (period === 'month' && monthKey && /^\d{4}-\d{2}$/.test(monthKey)) {
    return {
      startDate: `${monthKey}-01`,
      endDate: `${monthKey}-31`,
      label: formatMonthKeyPt(monthKey),
    };
  }
  return { startDate: null, endDate: null, label: 'Todo o período' };
}

export function extractAvailableEstablishments(
  items: BasketItem[],
  priceHistory: PriceRecord[] = []
): string[] {
  const map = new Map<string, string>();
  const register = (raw?: string) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = normalizeCatalogText(clean);
    if (!key) return;
    if (!map.has(key)) map.set(key, clean);
  };
  for (const it of items) {
    if (!it.active || it.isArchived) continue;
    register(it.supplierName);
  }
  for (const rec of priceHistory) {
    register(rec.supplierName);
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function extractAvailableMonths(
  items: BasketItem[],
  priceHistory: PriceRecord[] = []
): Array<{ key: string; label: string }> {
  const keys = new Set<string>();
  const register = (raw?: string) => {
    const iso = extractIsoDate(raw);
    if (iso.length >= 7) keys.add(iso.slice(0, 7));
  };
  for (const it of items) {
    if (!it.active || it.isArchived) continue;
    register(it.currentPriceDate);
    register(it.oldPriceDate);
  }
  for (const rec of priceHistory) {
    register(rec.referenceDate || rec.date);
  }
  return Array.from(keys)
    .sort((a, b) => b.localeCompare(a))
    .map((key) => ({ key, label: formatMonthKeyPt(key) }));
}

export function matchesBasketItemFilters(
  item: BasketItem,
  filters: BasketIntelligenceFilters,
  priceHistoryByItemId: Map<string, PriceRecord[]>,
  referenceDateIso?: string
): boolean {
  if (!item.active || item.isArchived) return false;

  const division = resolveBasketItemDivision(item);
  if (filters.division !== 'ALL' && division !== filters.division) {
    return false;
  }

  const detail = resolveBasketItemDetailLevel(item);
  if (filters.detailLevel !== 'all' && detail !== filters.detailLevel) {
    return false;
  }

  if (filters.establishment && filters.establishment !== 'ALL') {
    const targetEst = normalizeCatalogText(filters.establishment);
    const itemEst = normalizeCatalogText(item.supplierName || '');
    const historyMatchesEst = (priceHistoryByItemId.get(item.id) || []).some(
      (rec) => normalizeCatalogText(rec.supplierName || '') === targetEst
    );
    if (itemEst !== targetEst && !historyMatchesEst) {
      return false;
    }
  }

  const range = resolvePeriodRange(filters.period, filters.monthKey, referenceDateIso);
  if (range.startDate && range.endDate) {
    const itemDate = extractIsoDate(item.currentPriceDate) || extractIsoDate(item.createdAt);
    const itemInRange = itemDate >= range.startDate && itemDate <= range.endDate;
    const historyInRange = (priceHistoryByItemId.get(item.id) || []).some((rec) => {
      const d = extractIsoDate(rec.referenceDate || rec.date);
      return d >= range.startDate! && d <= range.endDate!;
    });
    if (!itemInRange && !historyInRange) {
      return false;
    }
  }

  const q = normalizeCatalogText(filters.searchTerm || '');
  if (q) {
    const haystack = normalizeCatalogText(
      [
        item.name,
        item.originalReceiptName || '',
        item.brand || '',
        item.productVariant || '',
        item.supplierName || '',
        item.productCategory || '',
        item.group || '',
      ].join(' ')
    );
    if (!haystack.includes(q)) return false;
  }

  return true;
}

/**
 * Calcula o painel completo de Inteligência de Consumo e Inflação Pessoal Transparente.
 * - Compras gerais não detalhadas somam nos gastos totais e na cobertura por categoria,
 *   mas NUNCA participam da variação individual de preços ou da inflação pessoal.
 */
export function computeConsumptionIntelligence(params: {
  items: BasketItem[];
  priceHistory?: PriceRecord[];
  periodLabel?: string;
}): ConsumptionIntelligenceSummary {
  const priceHistory = params.priceHistory || [];
  const activeConsumptionItems = (params.items || []).filter(
    (it) =>
      it.active &&
      !it.isArchived &&
      (!it.accountingType || it.accountingType === 'Consumo')
  );

  const analyticsById = new Map<string, ProductPriceAnalytics>();
  for (const it of activeConsumptionItems) {
    if (resolveBasketItemDetailLevel(it) === 'detailed_product') {
      analyticsById.set(it.id, computeProductPriceAnalytics(it, priceHistory));
    }
  }

  let totalSpend = 0;
  let detailedSpend = 0;
  let generalSpend = 0;
  let detailedProductsCount = 0;
  let generalPurchasesCount = 0;
  let comparableProductsCount = 0;
  let awaitingHistoryProductsCount = 0;

  // Ponderação da inflação pessoal exclusivamente com produtos detalhados comparáveis (>= 2 observações)
  let comparableWeightSum = 0;
  let weightedInflationSum = 0;

  const divisionAccum = new Map<EstablishmentDivisionId, CategoryConsumptionSummary>();
  for (const def of ESTABLISHMENT_DIVISIONS) {
    divisionAccum.set(def.id, {
      divisionId: def.id,
      label: def.label,
      shortLabel: def.shortLabel,
      accentColor: def.accentColor,
      totalSpend: 0,
      detailedSpend: 0,
      generalSpend: 0,
      sharePercent: 0,
      detailedCount: 0,
      generalCount: 0,
      comparableProductsCount: 0,
    });
  }

  const frequentList: FrequentProductInsight[] = [];
  const increasesList: ConsumptionIntelligenceSummary['topPriceIncreases'] = [];
  const monthlyMap = new Map<string, MonthlySpendTrendPoint>();

  const addMonthlyBucket = (
    isoDate: string,
    spend: number,
    isDetailed: boolean
  ) => {
    const cleanDate = extractIsoDate(isoDate);
    if (cleanDate.length < 7 || !Number.isFinite(spend) || spend <= 0) return;
    const key = cleanDate.slice(0, 7);
    const bucket = monthlyMap.get(key) || {
      monthKey: key,
      label: formatMonthKeyPt(key),
      totalSpend: 0,
      detailedSpend: 0,
      generalSpend: 0,
      observationsCount: 0,
    };
    bucket.totalSpend = round2(bucket.totalSpend + spend);
    if (isDetailed) {
      bucket.detailedSpend = round2(bucket.detailedSpend + spend);
    } else {
      bucket.generalSpend = round2(bucket.generalSpend + spend);
    }
    bucket.observationsCount += 1;
    monthlyMap.set(key, bucket);
  };

  for (const it of activeConsumptionItems) {
    const spend = Number.isFinite(it.monthlySpend) && it.monthlySpend > 0 ? round2(it.monthlySpend) : 0;
    const divId = resolveBasketItemDivision(it);
    const detailLevel = resolveBasketItemDetailLevel(it);
    const bucket = divisionAccum.get(divId) || divisionAccum.get('nao_identificado')!;

    totalSpend = round2(totalSpend + spend);
    bucket.totalSpend = round2(bucket.totalSpend + spend);

    if (detailLevel === 'detailed_product') {
      detailedProductsCount += 1;
      detailedSpend = round2(detailedSpend + spend);
      bucket.detailedCount += 1;
      bucket.detailedSpend = round2(bucket.detailedSpend + spend);

      const stats = analyticsById.get(it.id)!;
      if (stats.hasSufficientHistory && stats.variationPercent !== null) {
        comparableProductsCount += 1;
        bucket.comparableProductsCount += 1;

        // Peso considera gasto real do item (ou preço × quantidade/frequência quando monthlySpend = 0)
        const qtyWeight =
          spend > 0
            ? spend
            : Math.max(1, it.quantity || 1) * Math.max(0.01, stats.previousPrice || stats.currentPrice);
        comparableWeightSum += qtyWeight;
        weightedInflationSum += qtyWeight * stats.variationPercent;

        if (stats.variationPercent > 0 && stats.previousPrice !== null) {
          increasesList.push({
            itemId: it.id,
            name: it.name,
            brand: stats.brand,
            divisionId: divId,
            previousPrice: stats.previousPrice,
            currentPrice: stats.currentPrice,
            variationPercent: stats.variationPercent,
            lastEstablishment: stats.lastEstablishment,
            referenceUnitPrice: stats.referenceUnitPrice,
            referenceUnitLabel: stats.referenceUnitLabel,
          });
        }
      } else {
        awaitingHistoryProductsCount += 1;
      }

      const avgPrice =
        stats.points.length > 0
          ? round2(stats.points.reduce((acc, p) => acc + p.price, 0) / stats.points.length)
          : stats.currentPrice;
      const totalObserved =
        stats.points.length > 0
          ? round2(
              stats.points.reduce((acc, p) => acc + p.price * Math.max(1, p.quantity || 1), 0)
            )
          : spend;

      frequentList.push({
        itemId: it.id,
        name: it.name,
        brand: stats.brand,
        divisionId: divId,
        purchaseCount: Math.max(1, stats.observationsCount),
        totalSpentObserved: totalObserved,
        averagePrice: avgPrice,
        lastPrice: stats.currentPrice,
        lastPurchaseDate: stats.currentPriceDate,
        lastEstablishment: stats.lastEstablishment,
      });

      if (stats.points.length > 0) {
        for (const pt of stats.points) {
          addMonthlyBucket(pt.date, pt.price * Math.max(1, pt.quantity || 1), true);
        }
      } else {
        addMonthlyBucket(it.currentPriceDate || it.createdAt, spend, true);
      }
    } else {
      generalPurchasesCount += 1;
      generalSpend = round2(generalSpend + spend);
      bucket.generalCount += 1;
      bucket.generalSpend = round2(bucket.generalSpend + spend);
      addMonthlyBucket(it.currentPriceDate || it.createdAt, spend, false);
    }
  }

  const detailedCoveragePercent =
    totalSpend > 0 ? round2((detailedSpend / totalSpend) * 100) : 0;
  const generalCoveragePercent =
    totalSpend > 0 ? round2(Math.max(0, 100 - detailedCoveragePercent)) : 0;

  const categoriesBreakdown = Array.from(divisionAccum.values())
    .map((cat) => ({
      ...cat,
      sharePercent: totalSpend > 0 ? round2((cat.totalSpend / totalSpend) * 100) : 0,
    }))
    .filter((cat) => cat.totalSpend > 0 || cat.detailedCount > 0 || cat.generalCount > 0)
    .sort((a, b) => b.totalSpend - a.totalSpend);

  const hasSufficientPersonalInflation = comparableProductsCount > 0 && comparableWeightSum > 0;
  const personalInflationPercent = hasSufficientPersonalInflation
    ? round2(weightedInflationSum / comparableWeightSum)
    : null;

  const personalInflationMessage = hasSufficientPersonalInflation
    ? `Indicador pessoal calculado exclusivamente sobre ${comparableProductsCount} produto(s) identificado(s) com pelo menos 2 compras comparáveis (não representa o IPCA oficial do IBGE).`
    : detailedProductsCount > 0
      ? `Ainda não existem dados suficientes para calcular sua inflação pessoal: ${detailedProductsCount} produto(s) identificado(s) aguarda(m) uma segunda compra equivalente para comparação.`
      : 'Ainda não existem produtos detalhados com histórico comparável. Envie notas fiscais ou cupons para medir sua inflação pessoal sem distorcer por compras gerais.';

  const mostPurchasedProducts = frequentList
    .sort((a, b) => {
      if (b.purchaseCount !== a.purchaseCount) return b.purchaseCount - a.purchaseCount;
      return b.totalSpentObserved - a.totalSpentObserved;
    })
    .slice(0, 6);

  const topPriceIncreases = increasesList
    .sort((a, b) => b.variationPercent - a.variationPercent)
    .slice(0, 6);

  const monthlySpendTrend = Array.from(monthlyMap.values())
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
    .slice(-12);

  const spendVsPriceExplanation =
    generalPurchasesCount > 0
      ? `Seu gasto total inclui ${generalPurchasesCount} compra(s) geral(is) de extrato (R$ ${generalSpend.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}), mas a inflação pessoal mede exclusivamente a variação de preço unitário dos ${comparableProductsCount} produto(s) detalhado(s) comparáveis — evitando confundir aumento de gastos com aumento de preços.`
      : 'A variação de preços mede exclusivamente mudanças nos preços unitários de produtos equivalentes, separada da frequência e do volume gasto em cada mês.';

  return {
    periodLabel: params.periodLabel || 'Todo o período',
    totalSpend,
    detailedSpend,
    generalSpend,
    detailedCoveragePercent,
    generalCoveragePercent,
    detailedProductsCount,
    generalPurchasesCount,
    comparableProductsCount,
    awaitingHistoryProductsCount,
    personalInflationPercent,
    hasSufficientPersonalInflation,
    personalInflationMessage,
    categoriesBreakdown,
    mostPurchasedProducts,
    topPriceIncreases,
    monthlySpendTrend,
    spendVsPriceExplanation,
  };
}
