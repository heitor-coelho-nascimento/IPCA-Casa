import React, { useEffect, useMemo, useState } from 'react';
import {
  BasketDetailLevel,
  BasketItem,
  CalculatedItem,
  ConsumptionGroup,
  EconomicCalculationSummary,
  EstablishmentDivisionId,
  PriceRecord,
  ProductPriceAnalytics,
  ProfileMode,
} from '../types';
import { StorageService } from '../services/storage';
import { CategoryManagerModal } from '../components/CategoryManagerModal';
import { ConfirmModal } from '../components/ConfirmModal';
import {
  BasketPriceEvolutionPanel,
  MonthlySpendTrendChart,
} from '../components/BasketPriceEvolutionPanel';
import { formatIsoDateBR, getTodayIsoDate } from '../utils/dates';
import { getProfileModeCopy } from '../utils/profileMode';
import { canEditData, DEMO_LOCKED_TOOLTIP } from '../services/demoPermissions';
import {
  ESTABLISHMENT_DIVISIONS,
  PRIMARY_ESTABLISHMENT_DIVISIONS,
  getDivisionDefinition,
  normalizeCanonicalProduct,
  resolveBasketItemDetailLevel,
  resolveBasketItemDivision,
  resolveBasketItemProductCategory,
} from '../services/basketCatalog';
import {
  BasketPeriodFilter,
  computeConsumptionIntelligence,
  computeCrossPackageUnitComparison,
  computeProductPriceAnalytics,
  extractAvailableEstablishments,
  extractAvailableMonths,
  matchesBasketItemFilters,
  resolvePeriodRange,
} from '../services/basketIntelligence';

interface BasketViewProps {
  summary: EconomicCalculationSummary;
  priceHistory?: PriceRecord[];
  onOpenNewItem: () => void;
  onEditItem: (item: BasketItem) => void;
  onDeleteItem: (itemId: string) => void | Promise<void>;
  onOpenImportExport: () => void;
  onNavigateToSmartImport?: () => void;
  onConfirmEstablishmentClassification?: (
    item: BasketItem,
    nextDivision: EstablishmentDivisionId,
    applyToSameEstablishment?: boolean
  ) => void | Promise<void>;
  onStandardizeProduct?: (
    item: BasketItem,
    updates: {
      standardizedName: string;
      brand?: string;
      productVariant?: string;
      establishmentDivision?: EstablishmentDivisionId;
      productCategory?: string;
    }
  ) => void | Promise<void>;
  onDemoWriteBlocked?: (actionLabel: string) => void;
  onViewPriceHistory: (item: BasketItem) => void;
  onRefreshData?: () => void;
  isDemo: boolean;
  groups?: ConsumptionGroup[];
  onSaveGroup?: (group: ConsumptionGroup) => void | Promise<void>;
  onDeleteGroup?: (
    groupId: string
  ) => { success: boolean; message: string } | Promise<{ success: boolean; message: string }>;
  onRestoreDefaultGroups?: () => void | Promise<void>;
  externalSearchTerm?: string;
  onExternalSearchChange?: (term: string) => void;
  profileMode?: ProfileMode;
}

function formatMoneyBR(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSignedPercent(val: number, digits = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `${safe > 0 ? '+' : safe < 0 ? '-' : ''}${Math.abs(safe).toFixed(digits).replace('.', ',')}%`;
}

export const BasketView: React.FC<BasketViewProps> = ({
  summary,
  priceHistory = [],
  onOpenNewItem,
  onEditItem,
  onDeleteItem,
  onOpenImportExport,
  onNavigateToSmartImport,
  onConfirmEstablishmentClassification,
  onStandardizeProduct,
  onDemoWriteBlocked,
  onViewPriceHistory,
  onRefreshData = () => {},
  isDemo,
  groups: propGroups,
  onSaveGroup,
  onDeleteGroup,
  onRestoreDefaultGroups,
  externalSearchTerm,
  onExternalSearchChange,
  profileMode = 'pessoal',
}) => {
  const modeCopy = getProfileModeCopy(profileMode);
  const isBiz = modeCopy.mode === 'negocio';
  const isStudent = modeCopy.mode === 'estudante';

  // Navegação e filtros unificados Cesta 2.0
  const [viewMode, setViewMode] = useState<'divisions' | 'classic'>('divisions');
  const [showIntelligenceDetails, setShowIntelligenceDetails] = useState<boolean>(true);
  const [periodFilter, setPeriodFilter] = useState<BasketPeriodFilter>('all');
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>('');
  const [selectedDivision, setSelectedDivision] = useState<EstablishmentDivisionId | 'ALL'>('ALL');
  const [selectedProductCategory, setSelectedProductCategory] = useState<string>('ALL');
  const [selectedEstablishment, setSelectedEstablishment] = useState<string>('ALL');
  const [detailLevelFilter, setDetailLevelFilter] = useState<'all' | BasketDetailLevel>('all');
  const [searchTerm, setSearchTerm] = useState(externalSearchTerm ?? '');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'spend-desc' | 'weight-desc' | 'inflation-desc' | 'name-asc'>(
    'spend-desc'
  );
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;

  // Evolução inline de preço + padronização inline de produto + confirmação de estabelecimento
  const [expandedEvolutionItemId, setExpandedEvolutionItemId] = useState<string | null>(null);
  const [standardizingItemId, setStandardizingItemId] = useState<string | null>(null);
  const [stdNameDraft, setStdNameDraft] = useState('');
  const [stdBrandDraft, setStdBrandDraft] = useState('');
  const [stdVariantDraft, setStdVariantDraft] = useState('');
  const [stdDivisionDraft, setStdDivisionDraft] = useState<EstablishmentDivisionId>(
    'supermercado_alimentacao'
  );
  const [stdCategoryDraft, setStdCategoryDraft] = useState('');
  const [savingStandardizationId, setSavingStandardizationId] = useState<string | null>(null);

  const [correctingItemId, setCorrectingItemId] = useState<string | null>(null);
  const [pendingDivisionChoice, setPendingDivisionChoice] = useState<EstablishmentDivisionId>(
    'supermercado_alimentacao'
  );
  const [savingClassificationId, setSavingClassificationId] = useState<string | null>(null);

  // Modais auxiliares
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [groups, setGroups] = useState<ConsumptionGroup[]>(
    () => propGroups ?? StorageService.getGroups(modeCopy.mode)
  );
  const [itemToDelete, setItemToDelete] = useState<CalculatedItem | null>(null);

  useEffect(() => {
    if (externalSearchTerm !== undefined && externalSearchTerm !== searchTerm) {
      setSearchTerm(externalSearchTerm);
      setCurrentPage(1);
    }
  }, [externalSearchTerm, searchTerm]);

  useEffect(() => {
    if (propGroups) {
      setGroups(propGroups);
    } else {
      setGroups(StorageService.getGroups(modeCopy.mode));
    }
  }, [propGroups, isDemo, modeCopy.mode]);

  const { calculatedItems, ipcaIBGE12M } = summary;

  const consumptionItems = useMemo(
    () => calculatedItems.filter((item) => item.isConsumptionItem),
    [calculatedItems]
  );

  // Índice rápido de histórico por itemId
  const priceHistoryByItemId = useMemo(() => {
    const map = new Map<string, PriceRecord[]>();
    for (const rec of priceHistory) {
      if (!rec.itemId) continue;
      const list = map.get(rec.itemId) || [];
      list.push(rec);
      map.set(rec.itemId, list);
    }
    return map;
  }, [priceHistory]);

  // Opções dinâmicas de estabelecimentos e meses reais presentes nos dados
  const availableEstablishments = useMemo(
    () => extractAvailableEstablishments(consumptionItems, priceHistory),
    [consumptionItems, priceHistory]
  );

  const availableMonths = useMemo(
    () => extractAvailableMonths(consumptionItems, priceHistory),
    [consumptionItems, priceHistory]
  );

  useEffect(() => {
    if (periodFilter === 'month' && !selectedMonthKey && availableMonths.length > 0) {
      setSelectedMonthKey(availableMonths[0].key);
    }
  }, [periodFilter, selectedMonthKey, availableMonths]);

  const periodRange = useMemo(
    () => resolvePeriodRange(periodFilter, selectedMonthKey),
    [periodFilter, selectedMonthKey]
  );

  // Itens filtrados pelos filtros unificados (Período, Categoria, Estabelecimento, Nível de Detalhe, Classificação, Busca)
  const filteredConsumptionItems = useMemo(() => {
    return consumptionItems.filter((item) => {
      if (selectedClass !== 'ALL' && item.classification !== selectedClass) return false;
      return matchesBasketItemFilters(
        item,
        {
          period: periodFilter,
          monthKey: selectedMonthKey,
          division: selectedDivision,
          establishment: selectedEstablishment,
          detailLevel: detailLevelFilter,
          searchTerm,
        },
        priceHistoryByItemId
      );
    });
  }, [
    consumptionItems,
    selectedClass,
    periodFilter,
    selectedMonthKey,
    selectedDivision,
    selectedEstablishment,
    detailLevelFilter,
    searchTerm,
    priceHistoryByItemId,
  ]);

  // Itens filtrados exceto pela aba de divisão (para manter contadores reais nas 9 categorias)
  const itemsFilteredExceptDivision = useMemo(() => {
    return consumptionItems.filter((item) => {
      if (selectedClass !== 'ALL' && item.classification !== selectedClass) return false;
      return matchesBasketItemFilters(
        item,
        {
          period: periodFilter,
          monthKey: selectedMonthKey,
          division: 'ALL',
          establishment: selectedEstablishment,
          detailLevel: detailLevelFilter,
          searchTerm,
        },
        priceHistoryByItemId
      );
    });
  }, [
    consumptionItems,
    selectedClass,
    periodFilter,
    selectedMonthKey,
    selectedEstablishment,
    detailLevelFilter,
    searchTerm,
    priceHistoryByItemId,
  ]);

  // Motor de Inteligência de Consumo e Inflação Pessoal Transparente (espelha os filtros ativos!)
  const intelligence = useMemo(
    () =>
      computeConsumptionIntelligence({
        items: filteredConsumptionItems,
        priceHistory,
        periodLabel: periodRange.label,
      }),
    [filteredConsumptionItems, priceHistory, periodRange.label]
  );

  // Estatísticas individuais de preço por item detalhado
  const analyticsByItemId = useMemo(() => {
    const map = new Map<string, ProductPriceAnalytics>();
    for (const it of consumptionItems) {
      if (resolveBasketItemDetailLevel(it) === 'detailed_product') {
        map.set(it.id, computeProductPriceAnalytics(it, priceHistory));
      }
    }
    return map;
  }, [consumptionItems, priceHistory]);

  // Organização nas 9 categorias oficiais (+ Não identificado)
  const divisionViewData = useMemo(() => {
    const sortItems = (list: CalculatedItem[]) =>
      [...list].sort((a, b) => {
        if (sortBy === 'spend-desc') return b.monthlySpend - a.monthlySpend;
        if (sortBy === 'weight-desc') return b.weightPercent - a.weightPercent;
        if (sortBy === 'inflation-desc') {
          const statB = analyticsByItemId.get(b.id)?.variationPercent;
          const statA = analyticsByItemId.get(a.id)?.variationPercent;
          const valB = statB !== null && statB !== undefined ? statB : -9999;
          const valA = statA !== null && statA !== undefined ? statA : -9999;
          return valB - valA;
        }
        return a.name.localeCompare(b.name, 'pt-BR');
      });

    return ESTABLISHMENT_DIVISIONS.map((def) => {
      const divItems = itemsFilteredExceptDivision.filter(
        (it) => resolveBasketItemDivision(it) === def.id
      );
      const detailedRaw = divItems.filter(
        (it) => resolveBasketItemDetailLevel(it) === 'detailed_product'
      );
      const generalRaw = divItems.filter(
        (it) => resolveBasketItemDetailLevel(it) === 'general_purchase'
      );

      const detailedFiltered =
        selectedDivision === def.id && selectedProductCategory !== 'ALL'
          ? detailedRaw.filter(
              (it) => resolveBasketItemProductCategory(it) === selectedProductCategory
            )
          : detailedRaw;

      // Agrupamento visual canônico com comparação de referência por kg/L (sem misturar embalagens no índice)
      const canonicalMap = new Map<
        string,
        {
          canonicalKey: string;
          canonicalLabel: string;
          productCategory: string;
          items: CalculatedItem[];
          totalSpend: number;
        }
      >();

      for (const it of sortItems(detailedFiltered)) {
        const norm = normalizeCanonicalProduct(it.name, it.packageSize, it.packageUnit);
        const key = it.canonicalProductKey || norm.canonicalProductKey || it.id;
        const prodCat = resolveBasketItemProductCategory(it);
        const group = canonicalMap.get(key) || {
          canonicalKey: key,
          canonicalLabel: it.canonicalProductLabel || norm.canonicalLabel || it.name,
          productCategory: prodCat,
          items: [] as CalculatedItem[],
          totalSpend: 0,
        };
        group.items.push(it);
        group.totalSpend += it.monthlySpend;
        canonicalMap.set(key, group);
      }

      const canonicalGroups = Array.from(canonicalMap.values())
        .map((cg) => ({
          ...cg,
          crossPackageComparison: computeCrossPackageUnitComparison(cg.items, analyticsByItemId),
        }))
        .sort((a, b) => b.totalSpend - a.totalSpend);

      const totalSpend = divItems.reduce((acc, i) => acc + i.monthlySpend, 0);
      const detailedSpend = detailedRaw.reduce((acc, i) => acc + i.monthlySpend, 0);
      const generalSpend = generalRaw.reduce((acc, i) => acc + i.monthlySpend, 0);

      let receiptQuotesCount = 0;
      for (const it of detailedRaw) {
        const stats = analyticsByItemId.get(it.id);
        if (stats && stats.observationsCount > 1) {
          receiptQuotesCount += stats.observationsCount;
        }
      }

      return {
        definition: def,
        totalCount: divItems.length,
        detailedItems: sortItems(detailedFiltered),
        allDetailedCount: detailedRaw.length,
        generalPurchases: sortItems(generalRaw),
        canonicalGroups,
        totalSpend,
        detailedSpend,
        generalSpend,
        receiptQuotesCount,
      };
    });
  }, [
    itemsFilteredExceptDivision,
    selectedDivision,
    selectedProductCategory,
    sortBy,
    analyticsByItemId,
  ]);

  const visibleDivisions = useMemo(() => {
    if (selectedDivision !== 'ALL') {
      return divisionViewData.filter((d) => d.definition.id === selectedDivision);
    }
    return divisionViewData.filter((d) => d.totalCount > 0);
  }, [divisionViewData, selectedDivision]);

  const hasActiveFilters =
    Boolean(searchTerm.trim()) ||
    periodFilter !== 'all' ||
    selectedDivision !== 'ALL' ||
    selectedProductCategory !== 'ALL' ||
    selectedEstablishment !== 'ALL' ||
    detailLevelFilter !== 'all' ||
    selectedClass !== 'ALL' ||
    selectedGroup !== 'ALL';

  const handleSearchChange = (value: string) => {
    setSearchTerm(value);
    setCurrentPage(1);
    onExternalSearchChange?.(value);
  };

  const handleClearFilters = () => {
    handleSearchChange('');
    setPeriodFilter('all');
    setSelectedMonthKey('');
    setSelectedDivision('ALL');
    setSelectedProductCategory('ALL');
    setSelectedEstablishment('ALL');
    setDetailLevelFilter('all');
    setSelectedGroup('ALL');
    setSelectedClass('ALL');
    setCurrentPage(1);
  };

  const handleConfirmClassificationAction = async (
    item: CalculatedItem,
    targetDivision: EstablishmentDivisionId
  ) => {
    if (isDemo || !canEditData()) {
      onDemoWriteBlocked?.('Confirmar ou corrigir classificação de estabelecimento');
      return;
    }
    if (!onConfirmEstablishmentClassification) return;
    setSavingClassificationId(item.id);
    try {
      await onConfirmEstablishmentClassification(item, targetDivision, true);
      setCorrectingItemId(null);
    } finally {
      setSavingClassificationId(null);
    }
  };

  const openStandardizeEditor = (item: CalculatedItem) => {
    if (isDemo || !canEditData()) {
      onDemoWriteBlocked?.('Padronizar nome ou categoria de produto');
      return;
    }
    const currentDiv = resolveBasketItemDivision(item);
    setStandardizingItemId(item.id);
    setStdNameDraft(item.name);
    setStdBrandDraft(item.brand || '');
    setStdVariantDraft(item.productVariant || '');
    setStdDivisionDraft(
      currentDiv === 'nao_identificado' ? 'supermercado_alimentacao' : currentDiv
    );
    setStdCategoryDraft(resolveBasketItemProductCategory(item));
  };

  const handleSaveStandardization = async (item: CalculatedItem) => {
    if (isDemo || !canEditData()) {
      onDemoWriteBlocked?.('Padronizar nome ou categoria de produto');
      return;
    }
    if (!onStandardizeProduct || !stdNameDraft.trim()) return;
    setSavingStandardizationId(item.id);
    try {
      await onStandardizeProduct(item, {
        standardizedName: stdNameDraft.trim(),
        brand: stdBrandDraft.trim(),
        productVariant: stdVariantDraft.trim(),
        establishmentDivision: stdDivisionDraft,
        productCategory: stdCategoryDraft.trim(),
      });
      setStandardizingItemId(null);
    } finally {
      setSavingStandardizationId(null);
    }
  };

  // Lista Clássica (preservada para quem prefere a tabela tabular IBGE)
  const filteredClassicItems = useMemo(() => {
    return filteredConsumptionItems
      .filter((item) => selectedGroup === 'ALL' || item.group === selectedGroup)
      .sort((a, b) => {
        if (sortBy === 'spend-desc') return b.monthlySpend - a.monthlySpend;
        if (sortBy === 'weight-desc') return b.weightPercent - a.weightPercent;
        if (sortBy === 'inflation-desc') {
          const valB =
            analyticsByItemId.get(b.id)?.variationPercent ??
            (b.priceChangePercent !== null ? b.priceChangePercent : -9999);
          const valA =
            analyticsByItemId.get(a.id)?.variationPercent ??
            (a.priceChangePercent !== null ? a.priceChangePercent : -9999);
          return valB - valA;
        }
        return a.name.localeCompare(b.name, 'pt-BR');
      });
  }, [filteredConsumptionItems, selectedGroup, sortBy, analyticsByItemId]);

  const totalPages = Math.max(1, Math.ceil(filteredClassicItems.length / itemsPerPage));
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedClassicItems = filteredClassicItems.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const handleCategoriesUpdated = () => {
    if (!propGroups) {
      setGroups(StorageService.getGroups(modeCopy.mode));
    }
    onRefreshData();
  };

  const handleConfirmDelete = async () => {
    if (isDemo || !canEditData()) {
      setItemToDelete(null);
      return;
    }
    if (itemToDelete) {
      const targetId = itemToDelete.id;
      setItemToDelete(null);
      try {
        await onDeleteItem(targetId);
      } catch {
        // Feedback de erro já exibido pelo manipulador principal
      }
    }
  };

  const topCategories = intelligence.categoriesBreakdown.slice(0, 6);

  return (
    <div className="flex flex-col w-full">
      <div className="px-4 sm:px-6 lg:px-10 py-5 sm:py-6 flex flex-col gap-5 max-w-[1440px] mx-auto w-full">
        {/* Cabeçalho de Contexto da Cesta Inteligente 2.0 (limpo, sem elementos decorativos pulsantes) */}
        <div className="bg-[#eff4ff] rounded-xl px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-2 border border-[#dce9ff]">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <span className="material-symbols-outlined text-[#006a61] text-[20px] shrink-0 mt-0.5 sm:mt-0">
              shopping_basket
            </span>
            <div className="text-xs leading-relaxed">
              <span className="font-mono uppercase font-bold text-[#0b1c30]">
                {isDemo ? 'Modo demonstração' : modeCopy.basketHeading}
              </span>
              <span className="text-[#76777d] mx-1.5">·</span>
              <span className="text-[#45464d]">
                {isDemo
                  ? 'Dados demonstrativos ilustrativos — não representam estatísticas oficiais.'
                  : isBiz
                  ? 'Acompanhe insumos por nota fiscal e compras gerais de extrato nas 9 categorias de consumo.'
                  : isStudent
                  ? 'Acompanhe produtos por cupom fiscal e despesas gerais de extrato nas 9 categorias de consumo.'
                  : 'Produtos identificados por nota fiscal medem sua inflação pessoal; compras gerais de extrato entram apenas nos gastos.'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0 font-mono text-[11px] text-[#5a5c64]">
            <span>{periodRange.label}</span>
            <span className="text-[#c6c6cd]">·</span>
            <span>Atualizado em {formatIsoDateBR(getTodayIsoDate())}</span>
          </div>
        </div>

        {/* ====================================================================
            BLOCO SUPERIOR: RESUMO DE INTELIGÊNCIA DE CONSUMO E INFLAÇÃO PESSOAL
           ==================================================================== */}
        <section
          aria-label="Resumo de consumo e inflação pessoal"
          className="flex flex-col gap-4"
        >
          {/* 4 KPIs Principais */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {/* KPI 1: Gasto Total no Período */}
            <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#dce9ff] flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wide text-[#45464d] font-semibold">
                  Gasto de Consumo
                </span>
                <span className="material-symbols-outlined text-[#006a61] text-[19px]">
                  account_balance_wallet
                </span>
              </div>
              <div className="mt-2.5 font-mono text-2xl font-bold text-[#0b1c30] tracking-tight tabular-nums">
                R$ {formatMoneyBR(intelligence.totalSpend)}
              </div>
              <div className="mt-2 text-[11px] font-mono text-[#5a5c64] tabular-nums">
                {intelligence.detailedProductsCount} produto(s) · {intelligence.generalPurchasesCount}{' '}
                compra(s) geral(is)
              </div>
            </div>

            {/* KPI 2: Inflação Pessoal Transparente */}
            <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#dce9ff] flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wide text-[#45464d] font-semibold">
                  Inflação Pessoal
                </span>
                <span
                  className={`material-symbols-outlined text-[19px] ${
                    intelligence.personalInflationPercent !== null
                      ? intelligence.personalInflationPercent > 0
                        ? 'text-[#ba1a1a]'
                        : intelligence.personalInflationPercent < 0
                        ? 'text-[#006a61]'
                        : 'text-[#45464d]'
                      : 'text-[#76777d]'
                  }`}
                >
                  {intelligence.personalInflationPercent !== null &&
                  intelligence.personalInflationPercent < 0
                    ? 'trending_down'
                    : 'trending_up'}
                </span>
              </div>

              {intelligence.hasSufficientPersonalInflation &&
              intelligence.personalInflationPercent !== null ? (
                <>
                  <div className="mt-2.5 flex items-baseline gap-2">
                    <span
                      className={`font-mono text-2xl font-bold tracking-tight tabular-nums ${
                        intelligence.personalInflationPercent > 0
                          ? 'text-[#ba1a1a]'
                          : intelligence.personalInflationPercent < 0
                          ? 'text-[#006a61]'
                          : 'text-[#0b1c30]'
                      }`}
                    >
                      {formatSignedPercent(intelligence.personalInflationPercent)}
                    </span>
                    <span className="font-mono text-[11px] text-[#76777d]">
                      IBGE ref.: {formatSignedPercent(ipcaIBGE12M)}
                    </span>
                  </div>
                  <div className="mt-2 text-[11px] font-mono text-[#5a5c64]">
                    Base: {intelligence.comparableProductsCount} produto(s) com ≥ 2 compras · Não é
                    IPCA oficial
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-2.5 font-mono text-lg font-bold text-[#45464d]">
                    Dados insuficientes
                  </div>
                  <div className="mt-2 text-[11px] text-[#5a5c64]">
                    {intelligence.awaitingHistoryProductsCount > 0
                      ? `${intelligence.awaitingHistoryProductsCount} produto(s) aguardando 2ª compra comparável`
                      : 'Envie notas fiscais para medir variação de preços'}
                  </div>
                </>
              )}
            </div>

            {/* KPI 3: Cobertura Detalhada vs Compras Gerais */}
            <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#dce9ff] flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wide text-[#45464d] font-semibold">
                  Cobertura por Produto
                </span>
                <span className="material-symbols-outlined text-[#497cff] text-[19px]">
                  receipt_long
                </span>
              </div>
              <div className="mt-2.5 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-2xl font-bold text-[#006a61]">
                  {intelligence.detailedCoveragePercent.toFixed(1).replace('.', ',')}%
                </span>
                <span className="text-xs text-[#5a5c64]">
                  (R$ {formatMoneyBR(intelligence.detailedSpend)})
                </span>
              </div>
              <div className="mt-2 flex flex-col gap-1.5">
                <div className="w-full h-1.5 rounded-full bg-[#eff4ff] overflow-hidden flex">
                  <div
                    className="h-full bg-[#006a61]"
                    style={{ width: `${Math.min(100, intelligence.detailedCoveragePercent)}%` }}
                  />
                  {intelligence.generalSpend > 0 && (
                    <div
                      className="h-full bg-[#d97706]/80"
                      style={{ width: `${Math.min(100, intelligence.generalCoveragePercent)}%` }}
                    />
                  )}
                </div>
                <span className="text-[11px] font-mono text-[#5a5c64] tabular-nums">
                  Compras gerais: {intelligence.generalCoveragePercent.toFixed(1).replace('.', ',')}%
                  (R$ {formatMoneyBR(intelligence.generalSpend)})
                </span>
              </div>
            </div>

            {/* KPI 4: Histórico Comparável & Ação Rápida */}
            <div className="bg-[#ffffff] rounded-xl p-4 sm:p-5 border border-[#dce9ff] flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wide text-[#45464d] font-semibold">
                  Base Comparável
                </span>
                <span className="material-symbols-outlined text-[#006a61] text-[19px]">
                  query_stats
                </span>
              </div>
              <div className="mt-2.5 font-mono text-2xl font-bold text-[#0b1c30] tabular-nums">
                {intelligence.comparableProductsCount}{' '}
                <span className="text-xs font-normal text-[#5a5c64]">
                  de {intelligence.detailedProductsCount} produtos
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-[#5a5c64]">
                  {intelligence.awaitingHistoryProductsCount} sem 2ª leitura
                </span>
                {onNavigateToSmartImport && (
                  <button
                    type="button"
                    onClick={() => onNavigateToSmartImport()}
                    className="font-mono font-semibold text-[#006a61] hover:underline cursor-pointer"
                  >
                    + Importar nota
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Nota Transparente de Metodologia + Toggle do Painel de Inteligência */}
          <div className="bg-[#ffffff] rounded-xl border border-[#dce9ff] overflow-hidden">
            <div className="px-4 sm:px-5 py-3 bg-[#f8f9ff] border-b border-[#eff4ff] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-start sm:items-center gap-2 text-xs text-[#45464d] min-w-0">
                <span className="material-symbols-outlined text-[16px] text-[#006a61] shrink-0 mt-0.5 sm:mt-0">
                  insights
                </span>
                <span>{intelligence.personalInflationMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowIntelligenceDetails((prev) => !prev)}
                className="text-xs font-mono font-semibold text-[#0b1c30] hover:text-[#006a61] inline-flex items-center gap-1 cursor-pointer self-start sm:self-auto shrink-0"
              >
                <span>
                  {showIntelligenceDetails
                    ? 'Ocultar painel de consumo'
                    : 'Expandir painel de consumo'}
                </span>
                <span className="material-symbols-outlined text-[16px]">
                  {showIntelligenceDetails ? 'expand_less' : 'expand_more'}
                </span>
              </button>
            </div>

            {showIntelligenceDetails && (
              <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Painel 1: Gastos por Categoria (9 Categorias) */}
                <div className="rounded-xl border border-[#eff4ff] bg-[#fcfdff] p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-mono uppercase tracking-wide font-bold text-[#0b1c30]">
                      Gastos por Categoria
                    </h3>
                    <span className="text-[11px] font-mono text-[#76777d]">
                      {intelligence.categoriesBreakdown.length} ativa(s)
                    </span>
                  </div>

                  {topCategories.length === 0 ? (
                    <div className="text-xs text-[#76777d] py-6 text-center">
                      Nenhum gasto registrado no filtro atual.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {topCategories.map((cat) => (
                        <button
                          key={cat.divisionId}
                          type="button"
                          onClick={() => {
                            setSelectedDivision(cat.divisionId);
                            setSelectedProductCategory('ALL');
                          }}
                          className="text-left group cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-[#0b1c30] group-hover:text-[#006a61] truncate">
                              {cat.label}
                            </span>
                            <span className="font-mono font-semibold text-[#0b1c30] tabular-nums shrink-0">
                              R$ {formatMoneyBR(cat.totalSpend)}{' '}
                              <span className="text-[#76777d] font-normal">
                                ({cat.sharePercent.toFixed(1).replace('.', ',')}%)
                              </span>
                            </span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-[#eff4ff] overflow-hidden mt-1 flex">
                            <div
                              className="h-full"
                              style={{
                                width: `${Math.min(100, cat.sharePercent)}%`,
                                backgroundColor: cat.accentColor || '#006a61',
                              }}
                            />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Painel 2: Evolução Mensal de Gastos (Gasto vs Preço) */}
                <div className="rounded-xl border border-[#eff4ff] bg-[#fcfdff] p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-mono uppercase tracking-wide font-bold text-[#0b1c30]">
                      Evolução Mensal de Gastos
                    </h3>
                    <span className="text-[11px] font-mono text-[#76777d]">
                      Detalhados vs. Gerais
                    </span>
                  </div>

                  <MonthlySpendTrendChart points={intelligence.monthlySpendTrend} />

                  <p className="text-[11px] text-[#5a5c64] leading-relaxed border-t border-[#eff4ff] pt-2">
                    {intelligence.spendVsPriceExplanation}
                  </p>
                </div>

                {/* Painel 3: Maiores Altas de Preço (estritamente >= 2 observações) */}
                <div className="rounded-xl border border-[#eff4ff] bg-[#fcfdff] p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-mono uppercase tracking-wide font-bold text-[#0b1c30]">
                      Maiores Altas de Preço
                    </h3>
                    <span className="text-[11px] font-mono text-[#76777d]">
                      Somente ≥ 2 compras comparáveis
                    </span>
                  </div>

                  {intelligence.topPriceIncreases.length === 0 ? (
                    <div className="text-xs text-[#76777d] py-5 text-center">
                      Nenhuma alta de preço registrada em produtos com histórico comparável.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#eff4ff]">
                      {intelligence.topPriceIncreases.slice(0, 5).map((inc) => (
                        <div
                          key={inc.itemId}
                          className="py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#0b1c30] truncate">
                              {inc.name}
                              {inc.brand ? (
                                <span className="font-mono font-normal text-[#5a5c64]">
                                  {' '}
                                  · {inc.brand}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[11px] font-mono text-[#76777d] truncate">
                              R$ {formatMoneyBR(inc.previousPrice)} → R${' '}
                              {formatMoneyBR(inc.currentPrice)}
                              {inc.referenceUnitLabel ? ` · ${inc.referenceUnitLabel}` : ''}
                              {inc.lastEstablishment ? ` · ${inc.lastEstablishment}` : ''}
                            </div>
                          </div>
                          <span className="font-mono font-bold text-[#ba1a1a] tabular-nums shrink-0">
                            {formatSignedPercent(inc.variationPercent, 1)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Painel 4: Produtos Mais Comprados (frequência separada da inflação) */}
                <div className="rounded-xl border border-[#eff4ff] bg-[#fcfdff] p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-mono uppercase tracking-wide font-bold text-[#0b1c30]">
                      Produtos Mais Comprados
                    </h3>
                    <span className="text-[11px] font-mono text-[#76777d]">
                      Frequência e preço médio
                    </span>
                  </div>

                  {intelligence.mostPurchasedProducts.length === 0 ? (
                    <div className="text-xs text-[#76777d] py-5 text-center">
                      Importe notas ou cupons fiscais para mapear os produtos mais frequentes da sua
                      casa.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#eff4ff]">
                      {intelligence.mostPurchasedProducts.slice(0, 5).map((freq) => (
                        <div
                          key={freq.itemId}
                          className="py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#0b1c30] truncate">
                              {freq.name}
                              {freq.brand ? (
                                <span className="font-mono font-normal text-[#5a5c64]">
                                  {' '}
                                  · {freq.brand}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[11px] font-mono text-[#76777d] truncate">
                              Média: R$ {formatMoneyBR(freq.averagePrice)} · Último: R${' '}
                              {formatMoneyBR(freq.lastPrice)}
                              {freq.lastEstablishment ? ` · ${freq.lastEstablishment}` : ''}
                            </div>
                          </div>
                          <span className="font-mono font-semibold text-[#0b1c30] tabular-nums shrink-0">
                            {freq.purchaseCount}×
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* ====================================================================
            BARRA UNIFICADA DE FILTROS, BUSCA E AÇÕES + 9 CATEGORIAS ABAIXO
           ==================================================================== */}
        <div className="bg-[#ffffff] rounded-2xl p-4 sm:p-5 border border-[#dce9ff] flex flex-col gap-4">
          {/* Linha 1: Busca + Ações Principais */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-0 max-w-xl">
              <span className="material-symbols-outlined absolute left-3 top-2.5 text-[20px] text-[#45464d]">
                search
              </span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder={
                  isBiz
                    ? 'Buscar por insumo, cupom original, marca, fornecedor ou categoria...'
                    : 'Buscar por produto, nome no cupom, marca, variante ou estabelecimento...'
                }
                className="w-full h-10 pl-10 pr-10 rounded-lg bg-[#eff4ff] text-[#0b1c30] placeholder:text-[#76777d] text-sm focus:outline-none focus:bg-[#ffffff] focus:ring-1 focus:ring-[#006a61] transition-all"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => handleSearchChange('')}
                  className="absolute right-3 top-2.5 text-[#76777d] hover:text-[#0b1c30] cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={isDemo}
                aria-disabled={isDemo}
                onClick={() => {
                  if (isDemo || !canEditData()) return;
                  setIsCategoryModalOpen(true);
                }}
                className={`min-h-[42px] sm:min-h-0 sm:h-10 px-3.5 rounded-lg text-xs font-mono font-medium flex items-center justify-center gap-1.5 transition-all flex-1 sm:flex-initial ${
                  isDemo
                    ? 'bg-[#eff4ff] text-[#76777d] opacity-65 cursor-not-allowed'
                    : 'bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] cursor-pointer'
                }`}
                title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Gerenciar grupos IBGE da cesta'}
              >
                <span className="material-symbols-outlined text-[17px] text-[#006a61]">
                  {isDemo ? 'lock' : 'category'}
                </span>
                <span>Grupos ({groups.length})</span>
              </button>

              <button
                type="button"
                disabled={isDemo}
                aria-disabled={isDemo}
                onClick={() => {
                  if (isDemo || !canEditData()) return;
                  onOpenImportExport();
                }}
                title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Importar ou exportar planilha'}
                className={`min-h-[42px] sm:min-h-0 sm:h-10 px-3.5 rounded-lg text-xs font-mono font-medium flex items-center justify-center gap-1.5 transition-all flex-1 sm:flex-initial ${
                  isDemo
                    ? 'bg-[#eff4ff] text-[#76777d] opacity-65 cursor-not-allowed'
                    : 'bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] cursor-pointer'
                }`}
              >
                <span className="material-symbols-outlined text-[17px]">
                  {isDemo ? 'lock' : 'sync_alt'}
                </span>
                <span>Importar / Exportar</span>
              </button>

              <button
                type="button"
                disabled={isDemo}
                aria-disabled={isDemo}
                onClick={() => {
                  if (isDemo || !canEditData()) return;
                  onOpenNewItem();
                }}
                title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Cadastrar novo item manualmente'}
                className={`min-h-[42px] sm:min-h-0 sm:h-10 px-4 rounded-lg text-xs font-mono font-semibold flex items-center justify-center gap-1.5 transition-all w-full sm:w-auto ${
                  isDemo
                    ? 'bg-[#45464d] text-[#ffffff]/80 opacity-65 cursor-not-allowed'
                    : 'bg-[#000000] hover:bg-[#213145] text-[#ffffff] cursor-pointer'
                }`}
              >
                <span className="material-symbols-outlined text-[17px]">
                  {isDemo ? 'lock' : 'add'}
                </span>
                <span>Novo Item</span>
              </button>
            </div>
          </div>

          {/* Linha 2: Filtros Unificados (Período, Estabelecimento, Nível de Detalhe, Modo de Visão, Ordenação) */}
          <div className="flex flex-col gap-3 pt-3 border-t border-[#eff4ff]">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {/* Filtro de Período */}
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Filtrar por período"
                  value={periodFilter}
                  onChange={(e) => {
                    setPeriodFilter(e.target.value as BasketPeriodFilter);
                    setCurrentPage(1);
                  }}
                  className="w-full h-9 px-3 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-medium focus:outline-none cursor-pointer"
                >
                  <option value="all">Período: Todo o histórico</option>
                  <option value="30d">Últimos 30 dias</option>
                  <option value="90d">Últimos 90 dias</option>
                  <option value="ytd">Ano atual</option>
                  {availableMonths.length > 0 && <option value="month">Mês específico</option>}
                </select>
                {periodFilter === 'month' && availableMonths.length > 0 && (
                  <select
                    aria-label="Selecionar mês"
                    value={selectedMonthKey}
                    onChange={(e) => {
                      setSelectedMonthKey(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="h-9 px-2.5 rounded-lg bg-[#ffffff] border border-[#dce9ff] text-[#0b1c30] text-xs font-mono cursor-pointer shrink-0"
                  >
                    {availableMonths.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Filtro de Estabelecimento */}
              <select
                aria-label="Filtrar por estabelecimento"
                value={selectedEstablishment}
                onChange={(e) => {
                  setSelectedEstablishment(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full h-9 px-3 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-medium focus:outline-none cursor-pointer"
              >
                <option value="ALL">
                  Estabelecimento: Todos ({availableEstablishments.length})
                </option>
                {availableEstablishments.map((est) => (
                  <option key={est} value={est}>
                    {est}
                  </option>
                ))}
              </select>

              {/* Filtro de Nível de Detalhe */}
              <div className="flex items-center gap-1 bg-[#eff4ff] p-1 rounded-lg">
                {(
                  [
                    { id: 'all', label: 'Todos' },
                    { id: 'detailed_product', label: 'Produtos' },
                    { id: 'general_purchase', label: 'Gerais' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setDetailLevelFilter(opt.id);
                      setCurrentPage(1);
                    }}
                    className={`flex-1 py-1 rounded-md text-[11px] font-mono transition-all cursor-pointer ${
                      detailLevelFilter === opt.id
                        ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm font-semibold'
                        : 'text-[#45464d] hover:text-[#0b1c30]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Ordenação */}
              <select
                aria-label="Ordenar itens"
                value={sortBy}
                onChange={(e) =>
                  setSortBy(
                    e.target.value as 'spend-desc' | 'weight-desc' | 'inflation-desc' | 'name-asc'
                  )
                }
                className="w-full h-9 px-3 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-medium focus:outline-none cursor-pointer"
              >
                <option value="spend-desc">Ordenar: Maior Gasto (R$)</option>
                <option value="inflation-desc">Ordenar: Maior Variação de Preço</option>
                <option value="weight-desc">Ordenar: Maior Peso (%)</option>
                <option value="name-asc">Ordenar: Nome (A - Z)</option>
              </select>
            </div>

            {/* Linha secundária: Modo de visão (9 Categorias vs Lista Clássica) + Classificação + Limpar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1 bg-[#eff4ff] p-1 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setViewMode('divisions')}
                    className={`px-3 py-1 rounded-md text-xs font-mono transition-all cursor-pointer ${
                      viewMode === 'divisions'
                        ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm font-semibold'
                        : 'text-[#45464d] hover:text-[#0b1c30]'
                    }`}
                  >
                    9 Categorias
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('classic')}
                    className={`px-3 py-1 rounded-md text-xs font-mono transition-all cursor-pointer ${
                      viewMode === 'classic'
                        ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm font-semibold'
                        : 'text-[#45464d] hover:text-[#0b1c30]'
                    }`}
                  >
                    Lista Clássica
                  </button>
                </div>

                {viewMode === 'classic' && (
                  <select
                    aria-label="Filtrar grupo IBGE"
                    value={selectedGroup}
                    onChange={(e) => {
                      setSelectedGroup(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="h-8 px-2.5 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-mono cursor-pointer"
                  >
                    <option value="ALL">Todos os Grupos ({groups.length})</option>
                    {groups.map((grp) => (
                      <option key={grp.id} value={grp.name}>
                        {grp.name}
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex items-center gap-1 bg-[#eff4ff] p-1 rounded-lg">
                  {(['ALL', 'Essencial', 'Supérfluo', 'Não classificado'] as const).map((cls) => (
                    <button
                      key={cls}
                      type="button"
                      onClick={() => {
                        setSelectedClass(cls);
                        setCurrentPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-mono transition-all cursor-pointer ${
                        selectedClass === cls
                          ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm font-semibold'
                          : 'text-[#45464d] hover:text-[#0b1c30]'
                      }`}
                    >
                      {cls === 'ALL' ? 'Todas classif.' : cls}
                    </button>
                  ))}
                </div>
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="h-8 px-3 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] hover:bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>

          {viewMode === 'divisions' ? (
            <div className="flex flex-col gap-5">
              {/* Navegação pelas 9 Categorias Oficiais + Não Identificado */}
              <div className="flex flex-wrap gap-2 pb-3 border-b border-[#eff4ff]">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDivision('ALL');
                    setSelectedProductCategory('ALL');
                  }}
                  className={`px-3 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 border ${
                    selectedDivision === 'ALL'
                      ? 'bg-[#0b1c30] text-[#ffffff] border-[#0b1c30]'
                      : 'bg-[#f8f9ff] text-[#45464d] border-[#eff4ff] hover:bg-[#eff4ff]'
                  }`}
                >
                  <span>Todas as 9 Categorias</span>
                  <span className="font-mono text-[11px] opacity-80 tabular-nums">
                    ({divisionViewData.reduce((acc, d) => acc + d.totalCount, 0)})
                  </span>
                </button>

                {divisionViewData.map((d) => {
                  const isUnidentified = d.definition.id === 'nao_identificado';
                  if (isUnidentified && d.totalCount === 0) return null;
                  const active = selectedDivision === d.definition.id;
                  return (
                    <button
                      key={d.definition.id}
                      type="button"
                      onClick={() => {
                        setSelectedDivision(d.definition.id);
                        setSelectedProductCategory('ALL');
                      }}
                      className={`px-3 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 border ${
                        active
                          ? 'bg-[#006a61] text-[#ffffff] border-[#006a61]'
                          : isUnidentified
                          ? 'bg-[#fffbeb] text-[#92400e] border-[#f5d08a] hover:bg-[#fef3c7]'
                          : 'bg-[#f8f9ff] text-[#0b1c30] border-[#eff4ff] hover:bg-[#eff4ff]'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                        {d.definition.icon}
                      </span>
                      <span>{d.definition.shortLabel}</span>
                      <span className="font-mono text-[11px] opacity-80 tabular-nums">
                        ({d.totalCount})
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Conteúdo das 9 Categorias */}
              {visibleDivisions.length === 0 ? (
                <div className="py-12 px-6 text-center text-[#76777d] rounded-xl border border-[#eff4ff] bg-[#f8f9ff]">
                  {consumptionItems.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 max-w-md mx-auto">
                      <span className="material-symbols-outlined text-[32px] text-[#006a61]">
                        shopping_basket
                      </span>
                      <span className="text-sm font-bold text-[#0b1c30]">
                        Sua cesta inteligente ainda está vazia
                      </span>
                      <span className="text-xs text-[#45464d]">
                        Envie notas fiscais, cupons ou extratos bancários na Importação Inteligente
                        para preencher automaticamente as 9 categorias de consumo.
                      </span>
                      {onNavigateToSmartImport && !isDemo && (
                        <button
                          type="button"
                          onClick={() => onNavigateToSmartImport()}
                          className="h-9 px-4 rounded-lg bg-[#006a61] hover:bg-[#005049] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
                        >
                          Ir para Importação Inteligente
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2">
                      <span className="text-xs text-[#45464d]">
                        Nenhum produto ou compra geral encontrado com os filtros selecionados.
                      </span>
                      <button
                        type="button"
                        onClick={handleClearFilters}
                        className="h-8 px-3 rounded-lg bg-[#ffffff] border border-[#dce9ff] hover:bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
                      >
                        Limpar filtros e mostrar todas as categorias
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-5">
                  {visibleDivisions.map((div) => (
                    <section
                      key={div.definition.id}
                      className="rounded-xl border border-[#dce9ff] bg-[#ffffff] overflow-hidden"
                    >
                      {/* Cabeçalho da Categoria */}
                      <div className="px-4 sm:px-5 py-3.5 bg-[#f8f9ff] border-b border-[#eff4ff] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span className="material-symbols-outlined text-[20px] text-[#006a61] mt-0.5 shrink-0">
                            {div.definition.icon}
                          </span>
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-[#0b1c30]">
                              {div.definition.label}
                            </h3>
                            <p className="text-[11px] font-mono text-[#5a5c64] mt-0.5">
                              {div.allDetailedCount} produto(s) identificado(s) ·{' '}
                              {div.generalPurchases.length} compra(s) geral(is) não detalhada(s)
                              {div.receiptQuotesCount > 0
                                ? ` · ${div.receiptQuotesCount} observações no histórico`
                                : ''}
                            </p>
                          </div>
                        </div>
                        <div className="text-left sm:text-right shrink-0">
                          <div className="font-mono text-base font-bold text-[#0b1c30] tabular-nums">
                            R$ {formatMoneyBR(div.totalSpend)}
                          </div>
                          <div className="text-[11px] font-mono text-[#5a5c64] tabular-nums">
                            Produtos: R$ {formatMoneyBR(div.detailedSpend)} · Gerais: R${' '}
                            {formatMoneyBR(div.generalSpend)}
                          </div>
                        </div>
                      </div>

                      {/* Subcategorias de produto quando uma categoria específica está selecionada */}
                      {selectedDivision === div.definition.id &&
                        div.definition.productCategories.length > 0 && (
                          <div className="px-4 sm:px-5 py-2.5 bg-[#ffffff] border-b border-[#eff4ff] flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-mono text-[#76777d] mr-1">
                              Tipo de produto:
                            </span>
                            <button
                              type="button"
                              onClick={() => setSelectedProductCategory('ALL')}
                              className={`px-2.5 py-1 rounded text-[11px] font-mono cursor-pointer transition-colors ${
                                selectedProductCategory === 'ALL'
                                  ? 'bg-[#0b1c30] text-[#ffffff] font-semibold'
                                  : 'bg-[#f8f9ff] text-[#45464d] hover:bg-[#eff4ff]'
                              }`}
                            >
                              Todos
                            </button>
                            {div.definition.productCategories.map((cat) => (
                              <button
                                key={cat}
                                type="button"
                                onClick={() => setSelectedProductCategory(cat)}
                                className={`px-2.5 py-1 rounded text-[11px] font-mono cursor-pointer transition-colors ${
                                  selectedProductCategory === cat
                                    ? 'bg-[#006a61] text-[#ffffff] font-semibold'
                                    : 'bg-[#f8f9ff] text-[#45464d] hover:bg-[#eff4ff]'
                                }`}
                              >
                                {cat}
                              </button>
                            ))}
                          </div>
                        )}

                      {/* NÍVEL 1: PRODUTOS IDENTIFICADOS */}
                      {div.canonicalGroups.length > 0 && (
                        <div className="p-4 sm:p-5 flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-[11px] uppercase tracking-wider font-bold text-[#006a61]">
                              1. Produtos Identificados (entram na inflação pessoal)
                            </span>
                            <span className="text-[11px] font-mono text-[#76777d]">
                              Comparação estrita por marca, variante e embalagem · R$/kg ou R$/L como
                              referência visual
                            </span>
                          </div>

                          <div className="divide-y divide-[#eff4ff] rounded-xl border border-[#eff4ff] overflow-hidden">
                            {div.canonicalGroups.map((cg) => {
                              const hasMultipleVariants = cg.items.length > 1;
                              const crossPkg = cg.crossPackageComparison;
                              return (
                                <div key={cg.canonicalKey} className="bg-[#ffffff]">
                                  {hasMultipleVariants && (
                                    <div className="px-3.5 py-2.5 bg-[#f8f9ff] border-b border-[#eff4ff] flex flex-col gap-1.5">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                        <span className="font-semibold text-[#0b1c30]">
                                          {cg.canonicalLabel}{' '}
                                          <span className="font-mono font-normal text-[#5a5c64]">
                                            · {cg.items.length} apresentações separadas
                                          </span>
                                        </span>
                                        <span className="font-mono text-[11px] text-[#0b1c30] font-semibold tabular-nums">
                                          Subtotal: R$ {formatMoneyBR(cg.totalSpend)}
                                        </span>
                                      </div>

                                      {/* Comparação visual por kg / L (sem misturar no índice de inflação) */}
                                      {crossPkg && (
                                        <div className="flex flex-col gap-1 pt-1 border-t border-[#eff4ff]">
                                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums">
                                            <span className="font-semibold text-[#006a61]">
                                              Ref. por {crossPkg.canonicalUnit}:
                                            </span>
                                            {crossPkg.entries.map((entry) => (
                                              <span
                                                key={entry.itemId}
                                                className={
                                                  entry.isLowestUnitPrice
                                                    ? 'font-bold text-[#006a61]'
                                                    : 'text-[#45464d]'
                                                }
                                              >
                                                {entry.packageLabel}
                                                {entry.brand ? ` (${entry.brand})` : ''}: R${' '}
                                                {formatMoneyBR(entry.unitPrice)}/
                                                {entry.canonicalUnit}
                                                {entry.isLowestUnitPrice ? ' · menor/unid.' : ''}
                                              </span>
                                            ))}
                                            {crossPkg.savingsPercentVsHighest !== null &&
                                              crossPkg.savingsPercentVsHighest > 0 && (
                                                <span className="text-[#006a61]">
                                                  (diferença de até{' '}
                                                  {crossPkg.savingsPercentVsHighest
                                                    .toFixed(1)
                                                    .replace('.', ',')}
                                                  %)
                                                </span>
                                              )}
                                          </div>
                                          <span className="text-[10px] text-[#76777d]">
                                            {crossPkg.methodologyNote}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  <div className="divide-y divide-[#eff4ff]">
                                    {cg.items.map((item) => {
                                      const prodCat = resolveBasketItemProductCategory(item);
                                      const stats =
                                        analyticsByItemId.get(item.id) ||
                                        computeProductPriceAnalytics(item, priceHistory);
                                      const isEvolutionOpen = expandedEvolutionItemId === item.id;
                                      const isStandardizing = standardizingItemId === item.id;
                                      const isSavingStd = savingStandardizationId === item.id;
                                      const showOriginalReceipt =
                                        Boolean(item.originalReceiptName) &&
                                        item.originalReceiptName!.trim().toLowerCase() !==
                                          item.name.trim().toLowerCase();

                                      return (
                                        <div
                                          key={item.id}
                                          className="px-3.5 py-3 hover:bg-[#f8f9ff]/60 transition-colors"
                                        >
                                          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                                            {/* Coluna esquerda: Identificação padronizada do produto */}
                                            <div className="min-w-0 flex-1">
                                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                                <span className="font-semibold text-xs text-[#0b1c30]">
                                                  {item.name}
                                                </span>
                                                {item.productVariant && (
                                                  <span className="text-[11px] font-mono text-[#006a61]">
                                                    · {item.productVariant}
                                                  </span>
                                                )}
                                                {item.brand && (
                                                  <span className="text-[11px] font-mono text-[#5a5c64]">
                                                    · {item.brand}
                                                  </span>
                                                )}
                                                {item.packageSize && item.packageUnit && (
                                                  <span className="text-[11px] font-mono text-[#5a5c64]">
                                                    · {String(item.packageSize).replace('.', ',')}{' '}
                                                    {item.packageUnit}
                                                  </span>
                                                )}
                                                {stats.hasPromotion && (
                                                  <span className="text-[11px] font-mono font-semibold text-[#92400e]">
                                                    · Promoção
                                                    {stats.lastDiscountAmount
                                                      ? ` (-R$ ${formatMoneyBR(stats.lastDiscountAmount)})`
                                                      : ''}
                                                  </span>
                                                )}
                                              </div>

                                              <div className="text-[11px] font-mono text-[#76777d] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                                <span>{prodCat}</span>
                                                {stats.lastEstablishment && (
                                                  <span>· {stats.lastEstablishment}</span>
                                                )}
                                                {stats.currentPriceDate && (
                                                  <span>
                                                    · {formatIsoDateBR(stats.currentPriceDate)}
                                                  </span>
                                                )}
                                                {stats.referenceUnitLabel && (
                                                  <span className="text-[#006a61] font-semibold">
                                                    · {stats.referenceUnitLabel}
                                                  </span>
                                                )}
                                                {showOriginalReceipt && (
                                                  <span className="truncate max-w-[240px]">
                                                    · Cupom: {item.originalReceiptName}
                                                  </span>
                                                )}
                                              </div>
                                            </div>

                                            {/* Coluna direita: Estatísticas de preço + ações */}
                                            <div className="flex flex-wrap items-center gap-3.5 sm:gap-5 shrink-0 text-xs font-mono tabular-nums">
                                              <div className="text-right">
                                                <div className="text-[10px] text-[#76777d] uppercase">
                                                  Anterior → Atual
                                                </div>
                                                <div className="text-[#45464d]">
                                                  {stats.previousPrice !== null
                                                    ? `R$ ${formatMoneyBR(stats.previousPrice)}`
                                                    : '—'}{' '}
                                                  →{' '}
                                                  <span className="font-semibold text-[#0b1c30]">
                                                    {stats.currentPrice > 0
                                                      ? `R$ ${formatMoneyBR(stats.currentPrice)}`
                                                      : '—'}
                                                  </span>
                                                </div>
                                              </div>

                                              <div className="text-right hidden sm:block">
                                                <div className="text-[10px] text-[#76777d] uppercase">
                                                  Menor / Maior
                                                </div>
                                                <div className="text-[11px] text-[#45464d]">
                                                  <span className="text-[#006a61]">
                                                    R$ {formatMoneyBR(stats.minPrice)}
                                                  </span>{' '}
                                                  /{' '}
                                                  <span className="text-[#ba1a1a]">
                                                    R$ {formatMoneyBR(stats.maxPrice)}
                                                  </span>
                                                </div>
                                              </div>

                                              <div className="min-w-[84px] text-right">
                                                {stats.hasSufficientHistory &&
                                                stats.variationPercent !== null ? (
                                                  <span
                                                    className={`font-bold ${
                                                      stats.variationPercent > 0
                                                        ? 'text-[#ba1a1a]'
                                                        : stats.variationPercent < 0
                                                        ? 'text-[#006a61]'
                                                        : 'text-[#45464d]'
                                                    }`}
                                                  >
                                                    {formatSignedPercent(stats.variationPercent, 1)}
                                                  </span>
                                                ) : (
                                                  <span className="text-[10px] text-[#76777d]">
                                                    Aguardando 2ª
                                                  </span>
                                                )}
                                              </div>

                                              <div className="inline-flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setExpandedEvolutionItemId(
                                                      isEvolutionOpen ? null : item.id
                                                    )
                                                  }
                                                  className={`h-8 px-2.5 rounded-lg text-[11px] font-mono font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                                                    isEvolutionOpen
                                                      ? 'bg-[#006a61] text-[#ffffff]'
                                                      : 'bg-[#eff4ff] text-[#0b1c30] hover:bg-[#dce9ff]'
                                                  }`}
                                                  title="Ver gráfico de evolução e histórico de compras"
                                                >
                                                  <span className="material-symbols-outlined text-[14px]">
                                                    show_chart
                                                  </span>
                                                  <span className="hidden sm:inline">Evolução</span>
                                                </button>

                                                {onStandardizeProduct && (
                                                  <button
                                                    type="button"
                                                    disabled={isDemo}
                                                    aria-disabled={isDemo}
                                                    onClick={() =>
                                                      isStandardizing
                                                        ? setStandardizingItemId(null)
                                                        : openStandardizeEditor(item)
                                                    }
                                                    title={
                                                      isDemo
                                                        ? DEMO_LOCKED_TOOLTIP
                                                        : 'Padronizar nome, marca ou variante para futuras notas fiscais'
                                                    }
                                                    className={`h-8 px-2 rounded-lg text-[11px] font-mono inline-flex items-center gap-1 transition-colors ${
                                                      isDemo
                                                        ? 'text-[#76777d]/60 opacity-60 cursor-not-allowed'
                                                        : isStandardizing
                                                        ? 'bg-[#0b1c30] text-[#ffffff] cursor-pointer'
                                                        : 'text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer'
                                                    }`}
                                                  >
                                                    <span className="material-symbols-outlined text-[15px]">
                                                      {isDemo ? 'lock' : 'auto_fix_high'}
                                                    </span>
                                                  </button>
                                                )}

                                                <button
                                                  type="button"
                                                  disabled={isDemo}
                                                  aria-disabled={isDemo}
                                                  onClick={() => {
                                                    if (isDemo || !canEditData()) return;
                                                    onEditItem(item);
                                                  }}
                                                  title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Editar item'}
                                                  className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                                                    isDemo
                                                      ? 'text-[#76777d]/60 opacity-60 cursor-not-allowed'
                                                      : 'text-[#76777d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer'
                                                  }`}
                                                >
                                                  <span className="material-symbols-outlined text-[16px]">
                                                    {isDemo ? 'lock' : 'edit'}
                                                  </span>
                                                </button>

                                                <button
                                                  type="button"
                                                  disabled={isDemo}
                                                  aria-disabled={isDemo}
                                                  onClick={() => {
                                                    if (isDemo || !canEditData()) return;
                                                    setItemToDelete(item);
                                                  }}
                                                  title={
                                                    isDemo ? DEMO_LOCKED_TOOLTIP : 'Excluir item'
                                                  }
                                                  className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                                                    isDemo
                                                      ? 'text-[#76777d]/60 opacity-60 cursor-not-allowed'
                                                      : 'text-[#76777d] hover:bg-[#ffdad6] hover:text-[#ba1a1a] cursor-pointer'
                                                  }`}
                                                >
                                                  <span className="material-symbols-outlined text-[16px]">
                                                    {isDemo ? 'lock' : 'delete'}
                                                  </span>
                                                </button>
                                              </div>
                                            </div>
                                          </div>

                                          {/* Editor inline de Padronização de Produto (memorizado por usuário) */}
                                          {isStandardizing && (
                                            <div className="mt-3 rounded-xl border border-[#dce9ff] bg-[#f8f9ff] p-3.5 flex flex-col gap-3">
                                              <div className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-bold text-[#0b1c30]">
                                                  Padronizar produto e memorizar para futuras notas
                                                </span>
                                                <span className="text-[11px] font-mono text-[#5a5c64]">
                                                  Salvo apenas na sua conta
                                                </span>
                                              </div>

                                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                                                <label className="flex flex-col gap-1">
                                                  <span className="font-mono text-[10px] uppercase text-[#5a5c64]">
                                                    Nome padronizado
                                                  </span>
                                                  <input
                                                    type="text"
                                                    value={stdNameDraft}
                                                    onChange={(e) => setStdNameDraft(e.target.value)}
                                                    className="h-8 px-2.5 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]"
                                                  />
                                                </label>
                                                <label className="flex flex-col gap-1">
                                                  <span className="font-mono text-[10px] uppercase text-[#5a5c64]">
                                                    Marca (opcional)
                                                  </span>
                                                  <input
                                                    type="text"
                                                    value={stdBrandDraft}
                                                    onChange={(e) => setStdBrandDraft(e.target.value)}
                                                    placeholder="Ex.: Camil, Italac"
                                                    className="h-8 px-2.5 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]"
                                                  />
                                                </label>
                                                <label className="flex flex-col gap-1">
                                                  <span className="font-mono text-[10px] uppercase text-[#5a5c64]">
                                                    Variante (opcional)
                                                  </span>
                                                  <input
                                                    type="text"
                                                    value={stdVariantDraft}
                                                    onChange={(e) =>
                                                      setStdVariantDraft(e.target.value)
                                                    }
                                                    placeholder="Ex.: Integral, Desnatado, Tipo 1"
                                                    className="h-8 px-2.5 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]"
                                                  />
                                                </label>
                                                <label className="flex flex-col gap-1">
                                                  <span className="font-mono text-[10px] uppercase text-[#5a5c64]">
                                                    Categoria de consumo
                                                  </span>
                                                  <select
                                                    value={stdDivisionDraft}
                                                    onChange={(e) =>
                                                      setStdDivisionDraft(
                                                        e.target.value as EstablishmentDivisionId
                                                      )
                                                    }
                                                    className="h-8 px-2 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]"
                                                  >
                                                    {PRIMARY_ESTABLISHMENT_DIVISIONS.map((opt) => (
                                                      <option key={opt.id} value={opt.id}>
                                                        {opt.label}
                                                      </option>
                                                    ))}
                                                  </select>
                                                </label>
                                              </div>

                                              <div className="flex flex-wrap items-center justify-end gap-2">
                                                <button
                                                  type="button"
                                                  onClick={() => setStandardizingItemId(null)}
                                                  className="h-8 px-3 rounded-lg bg-[#eff4ff] text-[#45464d] text-[11px] font-mono cursor-pointer"
                                                >
                                                  Cancelar
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={isSavingStd || !stdNameDraft.trim()}
                                                  onClick={() => void handleSaveStandardization(item)}
                                                  className="h-8 px-3.5 rounded-lg bg-[#006a61] text-[#ffffff] text-[11px] font-mono font-semibold hover:bg-[#005049] cursor-pointer disabled:opacity-50"
                                                >
                                                  {isSavingStd
                                                    ? 'Salvando...'
                                                    : 'Salvar padronização'}
                                                </button>
                                              </div>
                                            </div>
                                          )}

                                          {/* Painel inline de evolução de preço + histórico cronológico */}
                                          {isEvolutionOpen && (
                                            <BasketPriceEvolutionPanel
                                              itemName={item.name}
                                              analytics={stats}
                                              onClose={() => setExpandedEvolutionItemId(null)}
                                            />
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* NÍVEL 2: COMPRAS GERAIS NÃO DETALHADAS */}
                      {div.generalPurchases.length > 0 && (
                        <div className="px-4 sm:px-5 pb-4 sm:pb-5 pt-2 flex flex-col gap-3 border-t border-[#eff4ff] bg-[#fcfdff]">
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                            <span className="font-mono text-[11px] uppercase tracking-wider font-bold text-[#92400e]">
                              2. Compras Gerais Não Detalhadas (extrato — entram apenas nos gastos)
                            </span>
                            <span className="text-[11px] font-mono text-[#76777d]">
                              Nenhum produto é inventado · Envie a nota fiscal para detalhar
                            </span>
                          </div>

                          <div className="divide-y divide-[#eff4ff] rounded-xl border border-[#f5d08a]/70 bg-[#ffffff]">
                            {div.generalPurchases.map((gp) => {
                              const isCorrecting = correctingItemId === gp.id;
                              const isSavingThis = savingClassificationId === gp.id;
                              const currentDiv = resolveBasketItemDivision(gp);
                              const sourceText =
                                gp.classificationSource === 'user_learned'
                                  ? 'Preferência memorizada'
                                  : gp.classificationSource === 'brasilapi_cnae'
                                  ? 'CNPJ / CNAE'
                                  : gp.classificationSource === 'ai_context'
                                  ? 'Análise contextual'
                                  : gp.classificationSource === 'local_rules'
                                  ? 'Regra automática'
                                  : 'Aguardando confirmação';

                              return (
                                <div key={gp.id} className="p-3.5 flex flex-col gap-2.5">
                                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                                    <div className="min-w-0 flex-1">
                                      <div className="font-semibold text-xs text-[#0b1c30]">
                                        {gp.supplierName || gp.name}
                                      </div>
                                      <div className="text-[11px] font-mono text-[#5a5c64] mt-0.5">
                                        {gp.name}
                                        {gp.currentPriceDate
                                          ? ` · ${formatIsoDateBR(gp.currentPriceDate)}`
                                          : ''}
                                        {` · ${sourceText}`}
                                      </div>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                                      <span className="font-mono text-sm font-bold text-[#0b1c30] tabular-nums">
                                        R$ {formatMoneyBR(gp.monthlySpend)}
                                      </span>
                                      {onNavigateToSmartImport && (
                                        <button
                                          type="button"
                                          disabled={isDemo}
                                          aria-disabled={isDemo}
                                          title={
                                            isDemo
                                              ? DEMO_LOCKED_TOOLTIP
                                              : 'Enviar nota fiscal para detalhar os produtos reais desta compra'
                                          }
                                          onClick={() => {
                                            if (isDemo || !canEditData()) {
                                              onDemoWriteBlocked?.(
                                                'Detalhar compra com nota fiscal'
                                              );
                                              return;
                                            }
                                            onNavigateToSmartImport();
                                          }}
                                          className={`px-3 py-1.5 rounded-lg text-[11px] font-mono font-semibold inline-flex items-center gap-1 border transition-colors ${
                                            isDemo
                                              ? 'border-[#dce9ff] bg-[#f8f9ff] text-[#76777d] opacity-65 cursor-not-allowed'
                                              : 'border-[#006a61] text-[#006a61] hover:bg-[#e6f7f5] cursor-pointer'
                                          }`}
                                        >
                                          <span className="material-symbols-outlined text-[14px]">
                                            {isDemo ? 'lock' : 'receipt_long'}
                                          </span>
                                          <span>Detalhar com nota fiscal</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        disabled={isDemo}
                                        aria-disabled={isDemo}
                                        onClick={() => {
                                          if (isDemo || !canEditData()) return;
                                          setItemToDelete(gp);
                                        }}
                                        title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Excluir lançamento'}
                                        className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                                          isDemo
                                            ? 'text-[#76777d]/60 opacity-60 cursor-not-allowed'
                                            : 'text-[#76777d] hover:bg-[#ffdad6] hover:text-[#ba1a1a] cursor-pointer'
                                        }`}
                                      >
                                        <span className="material-symbols-outlined text-[16px]">
                                          {isDemo ? 'lock' : 'delete'}
                                        </span>
                                      </button>
                                    </div>
                                  </div>

                                  {/* Confirmação simples / aprendizado do usuário */}
                                  <div className="pt-2 border-t border-[#eff4ff] flex flex-wrap items-center justify-between gap-2 text-xs">
                                    {gp.classificationConfirmed && !isCorrecting ? (
                                      <div className="flex items-center gap-2 text-[11px] font-mono text-[#006a61]">
                                        <span className="material-symbols-outlined text-[14px]">
                                          check_circle
                                        </span>
                                        <span>
                                          Classificação confirmada em {div.definition.label}
                                        </span>
                                        <button
                                          type="button"
                                          disabled={isDemo}
                                          aria-disabled={isDemo}
                                          onClick={() => {
                                            if (isDemo || !canEditData()) {
                                              onDemoWriteBlocked?.(
                                                'Alterar classificação do estabelecimento'
                                              );
                                              return;
                                            }
                                            setCorrectingItemId(gp.id);
                                            setPendingDivisionChoice(
                                              currentDiv === 'nao_identificado'
                                                ? 'supermercado_alimentacao'
                                                : currentDiv
                                            );
                                          }}
                                          className={`underline ml-1 ${
                                            isDemo
                                              ? 'text-[#76777d] cursor-not-allowed'
                                              : 'text-[#45464d] hover:text-[#0b1c30] cursor-pointer'
                                          }`}
                                        >
                                          Alterar
                                        </button>
                                      </div>
                                    ) : isCorrecting ? (
                                      <div className="flex flex-wrap items-center gap-2 w-full">
                                        <span className="text-[11px] font-mono text-[#0b1c30] font-semibold">
                                          Mover para categoria:
                                        </span>
                                        <select
                                          value={pendingDivisionChoice}
                                          onChange={(e) =>
                                            setPendingDivisionChoice(
                                              e.target.value as EstablishmentDivisionId
                                            )
                                          }
                                          disabled={isDemo || isSavingThis}
                                          className="h-8 px-2.5 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-xs text-[#0b1c30]"
                                        >
                                          {PRIMARY_ESTABLISHMENT_DIVISIONS.map((opt) => (
                                            <option key={opt.id} value={opt.id}>
                                              {opt.label}
                                            </option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          disabled={isDemo || isSavingThis}
                                          onClick={() =>
                                            void handleConfirmClassificationAction(
                                              gp,
                                              pendingDivisionChoice
                                            )
                                          }
                                          className="h-8 px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-[11px] font-mono font-semibold hover:bg-[#005049] cursor-pointer disabled:opacity-50"
                                        >
                                          {isSavingThis ? 'Salvando...' : 'Salvar e memorizar'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setCorrectingItemId(null)}
                                          className="h-8 px-2.5 rounded-lg bg-[#eff4ff] text-[#45464d] text-[11px] font-mono cursor-pointer"
                                        >
                                          Cancelar
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                                        <span className="text-[11px] font-mono text-[#45464d]">
                                          {currentDiv === 'nao_identificado'
                                            ? 'Estabelecimento não identificado automaticamente. Escolha a categoria correta:'
                                            : `Essa classificação em "${div.definition.label}" está correta?`}
                                        </span>
                                        <div className="flex items-center gap-2">
                                          {currentDiv !== 'nao_identificado' && (
                                            <button
                                              type="button"
                                              disabled={isDemo || isSavingThis}
                                              aria-disabled={isDemo}
                                              onClick={() =>
                                                void handleConfirmClassificationAction(
                                                  gp,
                                                  currentDiv
                                                )
                                              }
                                              className={`h-7 px-2.5 rounded-md text-[11px] font-mono font-semibold ${
                                                isDemo
                                                  ? 'bg-[#eff4ff] text-[#76777d] opacity-65 cursor-not-allowed'
                                                  : 'bg-[#e6f7f5] text-[#006a61] hover:bg-[#cceee9] cursor-pointer'
                                              }`}
                                            >
                                              {isSavingThis ? '...' : 'Sim, está correta'}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            disabled={isDemo || isSavingThis}
                                            aria-disabled={isDemo}
                                            onClick={() => {
                                              if (isDemo || !canEditData()) {
                                                onDemoWriteBlocked?.(
                                                  'Corrigir classificação do estabelecimento'
                                                );
                                                return;
                                              }
                                              setCorrectingItemId(gp.id);
                                              setPendingDivisionChoice(
                                                currentDiv === 'nao_identificado'
                                                  ? 'supermercado_alimentacao'
                                                  : currentDiv
                                              );
                                            }}
                                            className={`h-7 px-2.5 rounded-md text-[11px] font-mono font-semibold border ${
                                              isDemo
                                                ? 'border-[#dce9ff] text-[#76777d] opacity-65 cursor-not-allowed'
                                                : 'border-[#dce9ff] bg-[#ffffff] text-[#0b1c30] hover:bg-[#eff4ff] cursor-pointer'
                                            }`}
                                          >
                                            {currentDiv === 'nao_identificado'
                                              ? 'Classificar agora'
                                              : 'Corrigir'}
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Lista Clássica Tabular */}
              <div className="overflow-x-auto scroll-touch-x rounded-xl border border-[#eff4ff]">
                <table className="w-full min-w-[840px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#eff4ff] text-[#45464d] font-mono uppercase tracking-wider text-[11px] border-b border-[#e5eeff]">
                      <th className="py-3 px-4 font-semibold">Produto / Compra</th>
                      <th className="py-3 px-4 font-semibold">Categoria</th>
                      <th className="py-3 px-4 font-semibold text-right">Gasto</th>
                      <th className="py-3 px-4 font-semibold text-right">Peso</th>
                      <th className="py-3 px-4 font-semibold text-right">Anterior</th>
                      <th className="py-3 px-4 font-semibold text-right">Atual</th>
                      <th className="py-3 px-4 font-semibold text-center">Variação</th>
                      <th className="py-3 px-4 font-semibold text-center">Tipo</th>
                      <th className="py-3 px-4 font-semibold text-center">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eff4ff] text-[#0b1c30]">
                    {paginatedClassicItems.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-10 px-6 text-center text-[#76777d]">
                          Nenhum item encontrado com os filtros selecionados.
                        </td>
                      </tr>
                    ) : (
                      paginatedClassicItems.map((item) => {
                        const isGeneral =
                          resolveBasketItemDetailLevel(item) === 'general_purchase';
                        const stats = !isGeneral ? analyticsByItemId.get(item.id) : null;
                        const divLabel = getDivisionDefinition(
                          resolveBasketItemDivision(item)
                        ).shortLabel;
                        return (
                          <tr key={item.id} className="hover:bg-[#eff4ff]/50 transition-colors">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-xs text-[#0b1c30]">
                                {item.name}
                              </div>
                              <div className="text-[11px] font-mono text-[#76777d]">
                                {item.supplierName || item.unit || 'un'}
                                {stats?.referenceUnitLabel ? ` · ${stats.referenceUnitLabel}` : ''}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-[#45464d] font-medium truncate max-w-[160px]">
                              {divLabel}
                            </td>
                            <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                              R$ {formatMoneyBR(item.monthlySpend)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-[#006a61]">
                              {item.weightPercent.toFixed(1).replace('.', ',')}%
                            </td>
                            <td className="py-3 px-4 text-right font-mono text-[#76777d] tabular-nums">
                              {!isGeneral && stats?.previousPrice !== null && stats?.previousPrice
                                ? `R$ ${formatMoneyBR(stats.previousPrice)}`
                                : '—'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                              {!isGeneral && item.currentPrice > 0
                                ? `R$ ${formatMoneyBR(item.currentPrice)}`
                                : '—'}
                            </td>
                            <td className="py-3 px-4 text-center whitespace-nowrap font-mono">
                              {isGeneral ? (
                                <span className="text-[10px] text-[#92400e]">Apenas gasto</span>
                              ) : stats?.hasSufficientHistory &&
                                stats.variationPercent !== null ? (
                                <span
                                  className={`font-bold ${
                                    stats.variationPercent > 0
                                      ? 'text-[#ba1a1a]'
                                      : stats.variationPercent < 0
                                      ? 'text-[#006a61]'
                                      : 'text-[#45464d]'
                                  }`}
                                >
                                  {formatSignedPercent(stats.variationPercent, 1)}
                                </span>
                              ) : (
                                <span className="text-[10px] text-[#76777d]">Aguardando 2ª</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-center whitespace-nowrap font-mono text-[11px] text-[#5a5c64]">
                              {isGeneral ? 'Compra geral' : 'Produto'}
                            </td>
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isDemo}
                                  aria-disabled={isDemo}
                                  onClick={() => {
                                    if (isDemo || !canEditData()) return;
                                    onEditItem(item);
                                  }}
                                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[#76777d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer disabled:opacity-50"
                                  title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Editar item'}
                                >
                                  <span className="material-symbols-outlined text-[16px]">
                                    {isDemo ? 'lock' : 'edit'}
                                  </span>
                                </button>
                                {!isGeneral && (
                                  <button
                                    type="button"
                                    onClick={() => onViewPriceHistory(item)}
                                    className="w-8 h-8 rounded-lg flex items-center justify-center text-[#76777d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer"
                                    title="Histórico completo de preços"
                                  >
                                    <span className="material-symbols-outlined text-[16px]">
                                      show_chart
                                    </span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isDemo}
                                  aria-disabled={isDemo}
                                  onClick={() => {
                                    if (isDemo || !canEditData()) return;
                                    setItemToDelete(item);
                                  }}
                                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[#76777d] hover:bg-[#ffdad6] hover:text-[#ba1a1a] cursor-pointer disabled:opacity-50"
                                  title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Excluir item'}
                                >
                                  <span className="material-symbols-outlined text-[16px]">
                                    {isDemo ? 'lock' : 'delete'}
                                  </span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div className="bg-[#eff4ff] p-3.5 flex flex-col md:flex-row items-center justify-between gap-3 rounded-xl border border-[#e5eeff] font-mono text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="text-[#45464d]">
                    Exibindo <strong className="text-[#0b1c30]">{filteredClassicItems.length}</strong>{' '}
                    item(ns)
                  </span>
                  <span className="text-[#45464d]">
                    Gasto filtrado:{' '}
                    <strong className="text-[#0b1c30]">
                      R${' '}
                      {formatMoneyBR(
                        filteredClassicItems.reduce((acc, i) => acc + i.monthlySpend, 0)
                      )}
                    </strong>
                  </span>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={currentPage === 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1 rounded-lg bg-[#ffffff] border border-[#c6c6cd] disabled:opacity-40 cursor-pointer"
                    >
                      Anterior
                    </button>
                    <span className="text-[#45464d]">
                      Página {currentPage} de {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={currentPage === totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      className="px-3 py-1 rounded-lg bg-[#ffffff] border border-[#c6c6cd] disabled:opacity-40 cursor-pointer"
                    >
                      Próxima
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {!isDemo && (
        <CategoryManagerModal
          isOpen={isCategoryModalOpen}
          onClose={() => setIsCategoryModalOpen(false)}
          onCategoriesUpdated={handleCategoriesUpdated}
          groups={propGroups}
          profileMode={modeCopy.mode}
          onSaveGroup={onSaveGroup}
          onDeleteGroup={onDeleteGroup}
          onRestoreDefaults={onRestoreDefaultGroups}
        />
      )}

      {!isDemo && (
        <ConfirmModal
          isOpen={Boolean(itemToDelete)}
          title="Excluir Item da Cesta"
          message={`Deseja realmente excluir "${itemToDelete?.name}"? O item será arquivado e removido dos cálculos atuais, preservando o histórico para auditoria.`}
          confirmLabel="Sim, Excluir"
          cancelLabel="Cancelar"
          isDestructive={true}
          onConfirm={handleConfirmDelete}
          onCancel={() => setItemToDelete(null)}
        />
      )}
    </div>
  );
};
