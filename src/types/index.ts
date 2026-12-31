export type ItemClassification = 'Essencial' | 'Supérfluo' | 'Discricionário' | 'Não classificado';
export type ExpenseClassification = ItemClassification;
export type ExpenseNature = 'Fixa' | 'Variável';
export type RecurrenceType = 'Recorrente' | 'Eventual';
export type AccountingType =
  | 'Consumo'
  | 'Amortização de dívida'
  | 'Aplicação financeira'
  | 'Transferência';

export type ConsumptionFrequency =
  | 'mensal'
  | 'quinzenal'
  | 'semanal'
  | 'diaria'
  | 'anual'
  | 'personalizada_dias';

export type DataOrigin =
  | 'usuario'
  | 'oficial_ibge'
  | 'demonstrativo'
  | 'estimado'
  | 'simulado'
  | 'cache';

export type DataCompletenessState =
  | 'ok'
  | 'nao_informado'
  | 'indisponivel'
  | 'invalido'
  | 'estimado'
  | 'desatualizado'
  | 'sem_comparabilidade';

export type TimeframeWindow = '12M' | 'YTD' | '1M' | 'CUSTOM';
export type TimeframeOption = TimeframeWindow;
export type PocketImpactPerspective = 'ipca-oficial' | 'ipca-casa' | 'variacao-cesta';

export type ItemDataStatus = 'Completo' | 'Incompleto' | 'Arquivado';

export type ImpactLevel =
  | 'Crítico'
  | 'Alto'
  | 'Moderado'
  | 'Baixo'
  | 'Estável'
  | 'Alívio'
  | 'Incompleto';

export type StrategyStatus = 'potencial' | 'simulada' | 'planejada' | 'realizada';

export type InvestmentProductType =
  | 'poupanca'
  | 'cdb'
  | 'tesouro_selic'
  | 'tesouro_prefixado'
  | 'tesouro_ipca'
  | 'fundos'
  | 'outros';

export type CompoundingFrequency = 'mensal' | 'diaria' | 'anual';
export type DepositTiming = 'fim' | 'inicio';
export type TaxMode = 'automatica' | 'manual' | 'isento' | 'bruto';

export type EconomicGroup =
  | 'Alimentação e bebidas'
  | 'Habitação'
  | 'Artigos de residência'
  | 'Vestuário'
  | 'Transportes'
  | 'Saúde e cuidados pessoais'
  | 'Despesas pessoais'
  | 'Educação'
  | 'Comunicação'
  | string;

export type EstablishmentDivisionId =
  | 'supermercado_alimentacao'
  | 'farmacia_saude'
  | 'transporte_combustivel'
  | 'moradia_utilidades'
  | 'vestuario'
  | 'educacao'
  | 'alimentacao_fora_casa'
  | 'lazer_entretenimento'
  | 'outros_consumos'
  | 'lazer_outros'
  | 'nao_identificado';

export type BasketDetailLevel = 'detailed_product' | 'general_purchase';

export type ClassificationSource =
  | 'user_learned'
  | 'brasilapi_cnae'
  | 'local_rules'
  | 'ai_context'
  | 'manual'
  | 'unclassified';

export type ProductStandardizationSource =
  | 'user_alias'
  | 'user_learned'
  | 'local_rules'
  | 'ai_standardized'
  | 'ai_context'
  | 'original';

export interface EstablishmentPreferenceRecord {
  id: string;
  userId?: string;
  matchKey: string;
  matchType: 'cnpj' | 'exact_name';
  displayName: string;
  establishmentDivision: EstablishmentDivisionId;
  confirmedByUser: boolean;
  usageCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductStandardizationRecord {
  id: string;
  userId?: string;
  rawPattern: string;
  rawSample: string;
  canonicalProductKey: string;
  canonicalProductLabel: string;
  standardizedName: string;
  brand?: string;
  productVariant?: string;
  productCategory?: string;
  establishmentDivision?: EstablishmentDivisionId;
  packageSize?: number | null;
  packageUnit?: string;
  source: 'user_alias' | 'local_rules' | 'ai_standardized';
  confirmedByUser?: boolean;
  usageCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductPriceObservationPoint {
  id: string;
  date: string;
  price: number;
  normalizedUnitPrice: number | null;
  canonicalUnit: string;
  establishment: string;
  isPromotion: boolean;
  discountAmount: number | null;
  sourceDocumentId?: string;
  originalReceiptName?: string;
  quantity?: number;
}

export interface ProductPriceAnalytics {
  itemId: string;
  canonicalProductKey: string;
  canonicalLabel: string;
  productVariant: string;
  brand: string;
  observationsCount: number;
  hasSufficientHistory: boolean;
  previousPrice: number | null;
  previousPriceDate: string | null;
  currentPrice: number;
  currentPriceDate: string;
  minPrice: number;
  minPriceDate: string;
  minPriceEstablishment: string;
  maxPrice: number;
  maxPriceDate: string;
  maxPriceEstablishment: string;
  variationPercent: number | null;
  lastEstablishment: string;
  referenceUnitPrice: number | null;
  referenceUnitLabel: string;
  hasPromotion: boolean;
  lastDiscountAmount: number | null;
  points: ProductPriceObservationPoint[];
}

export interface CategoryConsumptionSummary {
  divisionId: EstablishmentDivisionId;
  label: string;
  shortLabel: string;
  accentColor: string;
  totalSpend: number;
  detailedSpend: number;
  generalSpend: number;
  sharePercent: number;
  detailedCount: number;
  generalCount: number;
  comparableProductsCount: number;
}

export interface FrequentProductInsight {
  itemId: string;
  name: string;
  brand: string;
  divisionId: EstablishmentDivisionId;
  purchaseCount: number;
  totalSpentObserved: number;
  averagePrice: number;
  lastPrice: number;
  lastPurchaseDate: string;
  lastEstablishment: string;
}

export interface MonthlySpendTrendPoint {
  monthKey: string; // YYYY-MM
  label: string; // ex: Mar/26
  totalSpend: number;
  detailedSpend: number;
  generalSpend: number;
  observationsCount: number;
}

export interface ConsumptionIntelligenceSummary {
  periodLabel: string;
  totalSpend: number;
  detailedSpend: number;
  generalSpend: number;
  detailedCoveragePercent: number;
  generalCoveragePercent: number;
  detailedProductsCount: number;
  generalPurchasesCount: number;
  comparableProductsCount: number;
  awaitingHistoryProductsCount: number;
  personalInflationPercent: number | null;
  hasSufficientPersonalInflation: boolean;
  personalInflationMessage: string;
  categoriesBreakdown: CategoryConsumptionSummary[];
  mostPurchasedProducts: FrequentProductInsight[];
  topPriceIncreases: Array<{
    itemId: string;
    name: string;
    brand: string;
    divisionId: EstablishmentDivisionId;
    previousPrice: number;
    currentPrice: number;
    variationPercent: number;
    lastEstablishment: string;
    referenceUnitPrice: number | null;
    referenceUnitLabel: string;
  }>;
  monthlySpendTrend: MonthlySpendTrendPoint[];
  spendVsPriceExplanation: string;
}

export interface ToastNotification {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
  timestamp?: number;
}

export interface UserAccount {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  authProvider?: 'local' | 'google' | 'password' | 'email';
  emailVerified?: boolean;
  createdAt: string;
  lastLoginAt: string;
  profileId: string;
}

export interface AuthSession {
  user: UserAccount;
}

export type ProfileMode = 'pessoal' | 'negocio' | 'estudante';

export type OnboardingStatus = 'not_started' | 'in_progress' | 'completed' | 'skipped';

export type SurplusFrequency =
  | 'quase_sempre'
  | 'as_vezes'
  | 'raramente'
  | 'nunca'
  | 'sem_renda_propria'
  | 'nao_sei';

export type IncomeRole = 'renda_familiar' | 'faturamento_negocio' | 'renda_estudantil';

export type IncomePredictability =
  | 'fixa'
  | 'variavel'
  | 'sazonal'
  | 'mista'
  | 'sem_renda_propria';

export interface DashboardPreferences {
  basketSetupChoice: 'demonstracao' | 'propria';
  compareIncomeVsInflation: boolean;
  trackMonthlyBudgetImpact: boolean;
  trackCostDrivers?: boolean;
}

export interface QuestionnaireItemEntry {
  id: string;
  name: string;
  category: string;
  unit: string;
  quantity: number;
  currentPrice: number | null;
  oldPrice: number | null;
  supplierName?: string;
  isMajorDriver?: boolean;
  approximateSharePercent?: number | null;
}

export interface PessoalQuestionnaireAnswers {
  // Etapa 1 — Identificação do domicílio (P1-P4)
  membersCount: number;
  contributorsCount: number;
  dependentsCount: number;
  primaryIncomeComposition: string;
  // Etapa 2 — Renda familiar atual e histórica (P5-P9)
  currentMonthlyIncome: number | null;
  unknownCurrentIncome: boolean;
  incomeOneYearAgo: number | null;
  unknownIncomeOneYearAgo: boolean;
  incomePredictability: 'Fixa' | 'Variável' | 'Combinação fixa e variável';
  incomeTrend12M: 'Aumentou' | 'Diminuiu' | 'Permaneceu igual' | 'Não sei informar';
  incomeEarnersCount: number;
  // Etapa 3 — Sobra mensal e despesas (P10-P16)
  surplusFrequency: SurplusFrequency;
  reportedMonthlySurplus: number | null;
  shortfallBehavior: string;
  estimatedMonthlyExpenses: number | null;
  selectedExpenseCategories: string[];
  categoryEstimates: Record<string, number>;
  expenseStability: 'Estáveis' | 'Variam pouco' | 'Variam bastante' | 'Não sei informar';
  // Etapa 4 — Cesta de consumo familiar (P17-P22)
  selectedRegularProducts: string[];
  shoppingFrequency: 'Diariamente' | 'Semanalmente' | 'Quinzenalmente' | 'Mensalmente' | 'Sem frequência definida';
  itemEntries: QuestionnaireItemEntry[];
  knowsOldPrices: 'Sim' | 'Não' | 'Apenas alguns';
  majorBudgetDrivers: string[];
  // Etapa 5 — Configuração final (P23-P25)
  basketSetupChoice: 'demonstracao' | 'propria';
  compareIncomeVsInflation: boolean;
  trackMonthlyBudgetImpact: boolean;
}

export interface NegocioQuestionnaireAnswers {
  // Etapa 1 — Identificação do negócio (N1-N6)
  businessName: string;
  businessSegment: string;
  businessActivityDescription: string;
  businessSize: 'MEI' | 'Microempresa' | 'Empresa de Pequeno Porte' | 'Médio porte' | 'Não sei informar';
  workersCount: number;
  operatingTenure: 'Menos de 1 ano' | 'De 1 a 3 anos' | 'De 3 a 5 anos' | 'Mais de 5 anos';
  // Etapa 2 — Faturamento atual e histórico (N7-N11)
  currentMonthlyRevenue: number | null;
  unknownCurrentRevenue: boolean;
  revenueOneYearAgo: number | null;
  unknownRevenueOneYearAgo: boolean;
  revenuePattern: 'Fixo' | 'Variável' | 'Sazonal' | 'Combinação dessas opções';
  revenueTrend12M: 'Aumentou' | 'Diminuiu' | 'Permaneceu igual' | 'Grandes oscilações' | 'Não sei informar';
  primaryRevenueSource: 'Venda de produtos' | 'Prestação de serviços' | 'Produtos e serviços' | 'Outra';
  // Etapa 3 — Custos, despesas e sobra (N12-N21)
  estimatedMonthlyOperatingSpend: number | null;
  surplusFrequency: SurplusFrequency;
  reportedMonthlySurplus: number | null;
  shortfallReason: string;
  selectedCostCategories: string[];
  categoryEstimates: Record<string, number>;
  fixedCostCategories: string[];
  variableCostCategories: string[];
  operationalCostsIncreased12M: 'Sim' | 'Não' | 'Misto' | 'Não sei informar';
  operationalCostIncreaseAmount: string;
  // Etapa 4 — Produtos, insumos e fornecedores (N22-N28)
  itemEntries: QuestionnaireItemEntry[];
  knowsOldPrices: 'Sim' | 'Não' | 'Apenas alguns';
  buysFromSameSuppliers: 'Sim' | 'Não' | 'Depende do produto';
  wantsToRegisterSuppliers: boolean;
  suppliers: string[];
  purchaseFrequency: 'Diariamente' | 'Semanalmente' | 'Quinzenalmente' | 'Mensalmente' | 'Conforme a necessidade';
  // Etapa 5 — Configuração final (N29-N31)
  basketSetupChoice: 'demonstracao' | 'propria';
  compareCostsVsRevenue: boolean;
  trackCostDrivers: boolean;
}

export interface EstudanteQuestionnaireAnswers {
  // Etapa 1 — Identificação do estudante (E1-E4)
  educationLevel:
    | 'Ensino Fundamental'
    | 'Ensino Médio'
    | 'Ensino Técnico'
    | 'Ensino Superior'
    | 'Pós-graduação'
    | 'Outro';
  institutionType: 'Pública' | 'Particular' | 'Ambas' | 'Outra modalidade';
  studyPeriod: 'Matutino' | 'Vespertino' | 'Noturno' | 'Integral' | 'Flexível';
  livingSituation:
    | 'Com pais ou responsáveis'
    | 'Sozinho'
    | 'Com outros familiares'
    | 'República ou moradia estudantil'
    | 'Outra situação';
  // Etapa 2 — Renda atual e histórica (E5-E9)
  hasNoOwnIncome: boolean;
  currentMonthlyIncome: number | null;
  incomeSources: string[];
  incomeOneYearAgo: number | null;
  incomeOneYearAgoStatus: 'informado' | 'nao_sei' | 'nao_possuia_renda';
  incomePattern: 'Fixa' | 'Variável' | 'Combinação das duas' | 'Não possuo renda própria';
  incomeTrend12M:
    | 'Aumentou'
    | 'Diminuiu'
    | 'Permaneceu igual'
    | 'Comecei recentemente'
    | 'Não sei informar';
  // Etapa 3 — Gastos e sobra mensal (E10-E17)
  estimatedMonthlyExpenses: number | null;
  surplusFrequency: SurplusFrequency;
  reportedMonthlySurplus: number | null;
  selectedExpenseCategories: string[];
  categoryEstimates: Record<string, number>;
  directPaidCategories: string[];
  hasRecurringExpenses: boolean;
  expensesIncreased12M: 'Sim' | 'Não' | 'Misto' | 'Não sei informar';
  // Etapa 4 — Cesta de consumo estudantil (E18-E24)
  selectedConsumptionCategories: string[];
  itemEntries: QuestionnaireItemEntry[];
  knowsOldPrices: 'Sim' | 'Não' | 'Apenas alguns';
  majorBudgetDrivers: string[];
  purchaseFrequency: 'Diariamente' | 'Semanalmente' | 'Quinzenalmente' | 'Mensalmente' | 'Conforme a necessidade';
  // Etapa 5 — Configuração final (E25-E27)
  basketSetupChoice: 'demonstracao' | 'propria';
  compareIncomeVsInflation: boolean;
  trackMonthlyBudgetImpact: boolean;
}

export interface QuestionnaireDataPayload {
  mode: ProfileMode;
  version: string;
  completedAt?: string;
  updatedAt: string;
  currentStep?: number;
  pessoal?: PessoalQuestionnaireAnswers;
  negocio?: NegocioQuestionnaireAnswers;
  estudante?: EstudanteQuestionnaireAnswers;
}

export interface SurplusBreakdown {
  reportedMonthlySurplus: number | null;
  surplusFrequency: SurplusFrequency | null;
  estimatedMonthlySurplus: number | null;
  estimatedMonthlyExpenses: number | null;
  effectiveCalculatedBalance: number | null;
  hasNoOwnIncome?: boolean;
  isBusinessEstimateNotice?: boolean;
}

export interface ConsumptionGroup {
  id: string;
  name: string;
  description?: string;
  color: string;
  icon: string;
  profileMode?: ProfileMode;
  nationalWeightIBGE?: number;
  isCustom?: boolean;
  active?: boolean;
}

export interface FamilyProfile {
  id: string;
  name: string;
  profileMode?: ProfileMode;
  onboardingStatus?: OnboardingStatus;
  onboardingStep?: number;
  onboardingCompletedAt?: string;
  questionnaireVersion?: string;
  priceAlertThresholdPercent?: number;
  membersCount: number;
  referenceRegion: string;
  currency: 'BRL' | string;
  hasNoOwnIncome?: boolean;
  reportedMonthlySurplus?: number | null;
  surplusFrequency?: SurplusFrequency;
  estimatedMonthlyExpenses?: number | null;
  suppliers?: string[];
  dashboardPreferences?: DashboardPreferences;
  questionnaireData?: QuestionnaireDataPayload;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BasketItem {
  id: string;
  profileId?: string;
  profileMode?: ProfileMode;
  name: string;
  brand?: string;
  description?: string;
  group: EconomicGroup;
  subcategory?: string;
  classification: ItemClassification;
  monthlySpend: number;
  oldPrice: number;
  currentPrice: number;
  oldPriceDate: string;
  currentPriceDate: string;
  unit: string;
  quantity?: number;
  baseQuantity?: number;
  packageSize?: number;
  packageUnit?: string;
  consumptionFrequency?: ConsumptionFrequency;
  frequencyDays?: number;
  expenseNature?: ExpenseNature;
  recurrenceType?: RecurrenceType;
  accountingType?: AccountingType;
  supplierName?: string;
  paidDirectly?: boolean;
  comparabilityBroken?: boolean;
  comparabilityReason?: string;
  dataOrigin?: DataOrigin;
  detailLevel?: BasketDetailLevel;
  establishmentDivision?: EstablishmentDivisionId;
  productCategory?: string;
  canonicalProductKey?: string;
  canonicalProductLabel?: string;
  originalReceiptName?: string;
  productVariant?: string;
  lastPromotionFlag?: boolean;
  lastDiscountAmount?: number;
  establishmentCnpj?: string;
  classificationConfidence?: SmartImportConfidence;
  classificationSource?: ClassificationSource;
  classificationConfirmed?: boolean;
  reconciledByDocId?: string;
  externalTransactionId?: string;
  installmentCurrent?: number;
  installmentTotal?: number;
  linkedDocumentIds?: string[];
  reconciliationAudit?: ReconciliationAuditEntry;
  notes?: string;
  active: boolean;
  isArchived?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface ReconciliationAuditEntry {
  reconciledAt: string;
  reconciledByDocId?: string;
  score: number;
  confidenceTier: 'muito_alta' | 'media' | 'baixa';
  reason: string;
  sourceStatementDocId?: string;
  sourceReceiptDocId?: string;
  replacedItemId?: string;
  replacedItemName?: string;
  replacedMonthlySpend?: number;
  restorable: boolean;
}

export interface PriceRecord {
  id: string;
  profileId?: string;
  itemId: string;
  itemName?: string;
  price: number;
  referenceDate: string;
  date?: string;
  unit?: string;
  source?: string;
  origin?: string;
  region?: string;
  supplierName?: string;
  brand?: string;
  packageSize?: number;
  packageUnit?: string;
  sourceDocumentId?: string;
  originalReceiptName?: string;
  quantity?: number;
  totalPaid?: number;
  isPromotion?: boolean;
  discountAmount?: number;
  regularUnitPrice?: number;
  dataOrigin?: DataOrigin;
  comparabilityBroken?: boolean;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  isDemo?: boolean;
}

export type PriceHistory = PriceRecord;

export interface IncomeRecord {
  id: string;
  profileId: string;
  profileMode?: ProfileMode;
  referenceDate: string;
  nominalIncome: number;
  source?: string;
  incomeRole?: IncomeRole;
  incomePredictability?: IncomePredictability;
  dataOrigin?: DataOrigin;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  // Campos opcionais estendidos para diagnóstico financeiro completo (§21, §28, §35)
  grossIncome?: number;
  netIncome?: number;
  incomeType?: string;
  debtObligations?: number;
  financialApplications?: number;
  transfers?: number;
  availableReserve?: number;
  workingDaysPerMonth?: number;
}

export interface SubstitutePlanA {
  id: string;
  profileId?: string;
  originalItemId: string;
  originalItemName: string;
  originalPrice: number;
  originalPackageSize?: number;
  originalPackageUnit?: string;
  substituteName: string;
  substitutePrice: number;
  substitutePackageSize?: number;
  substitutePackageUnit?: string;
  monthlyQuantity?: number;
  monthlySavings: number;
  qualitativeTradeoff: string;
  unit?: string;
  notes?: string;
  status?: StrategyStatus;
  applied: boolean;
}

export interface EfficiencyPlanB {
  id: string;
  profileId?: string;
  resourceName: string;
  resourceCategory?: 'energia' | 'agua' | 'combustivel' | 'gas' | 'internet' | 'outros';
  unit: string;
  tariffPerUnit: number;
  fixedFee?: number;
  extraCharges?: number;
  tariffSource?: string;
  tariffDate?: string;
  tieredTariffNote?: string;
  currentConsumption: number;
  targetConsumption: number;
  currentSpend: number;
  estimatedMonthlySavings: number;
  progressPercent: number;
  status?: StrategyStatus;
  applied: boolean;
  notes?: string;
}

export interface OpportunityPlanC {
  id: string;
  profileId?: string;
  initialCapital?: number;
  monthlyInvestment: number;
  termMonths?: number;
  nominalAnnualRate: number;
  expectedAnnualInflation: number;
  realAnnualYield: number;
  projection12Months: number;
  projection24Months: number;
  projection36Months: number;
  productType?: InvestmentProductType;
  compoundingFrequency?: CompoundingFrequency;
  depositTiming?: DepositTiming;
  taxMode?: TaxMode;
  manualTaxRate?: number;
  adminFeeAnnual?: number;
  custodyFeeAnnual?: number;
  useLinkedSavings?: boolean;
  isSimulated?: boolean;
  status?: StrategyStatus;
  notes?: string;
  updatedAt?: string;
}

export interface IBGEHistoricalPoint {
  date: string; // 'YYYY-MM-01'
  monthCode?: string; // 'YYYYMM'
  label: string; // 'Fev/26'
  monthlyRate: number;
  accumulated12M: number;
  accumulatedYear: number | null;
}

export interface CalculatedBasketItem extends BasketItem {
  priceChangePercent: number | null;
  weightPercent: number; // Peso-base normalizado dentro do subconjunto comparável (soma = 100%)
  baseWeightPercent: number;
  currentWeightPercent: number;
  budgetSharePercent: number; // Participação sobre TODA a despesa de consumo ativa
  weightedContribution: number;
  impactLevel: ImpactLevel;
  isVillain: boolean;
  isDataComplete: boolean;
  isPriceChangeAvailable: boolean;
  dataStatus: ItemDataStatus;
  dataState: DataCompletenessState;
  dataOriginResolved: DataOrigin;
  isConsumptionItem: boolean;
  isComparable: boolean;
  exclusionReason?: string;
  baseCostReais: number;
  currentCostOfBaseReais: number;
  priceEffectReais: number;
  quantityEffectReais: number;
  mixEffectReais: number;
  spendChangeReais: number;
  normalizedCurrentUnitPrice: number | null;
  normalizedBaseUnitPrice: number | null;
  canonicalUnit: string;
  monthlyEquivalenceNote?: string;
  isMonthlyEquivalence?: boolean;
  effectiveOldPrice: number;
  effectiveCurrentPrice: number;
}

export type CalculatedItem = CalculatedBasketItem;

export interface GroupContribution {
  group: EconomicGroup;
  totalSpend: number;
  baseSpend: number;
  weightPercent: number;
  baseWeightPercent: number;
  currentWeightPercent: number;
  weightedContribution: number;
  groupInflationPercent: number | null;
  groupCoveragePercent: number;
  itemCount: number;
  eligibleItemsCount: number;
  isOfficialIbgeGroup: boolean;
  color: string;
  icon: string;
}

export interface PurchasingPowerAnalysis {
  initialIncome: number | null;
  finalIncome: number | null;
  grossIncome: number | null;
  netIncome: number | null;
  initialDate: string;
  finalDate: string;
  hasIncomeData: boolean;
  nominalIncomeGrowthPercent: number | null;
  appliedInflationPercent: number;
  inflationSource: string;
  realPurchasingPowerChangePercent: number | null;
  neededSalaryForBreakeven: number | null;
  neededSalaryWithRealGain: (targetRealGain: number) => number | null;
  monthlyPurchasingDeficitOrGain: number | null;
  annualizedImpact: number | null;
}

export interface PocketImpactBreakdown {
  ibgeMonthlyEffect: number;
  ibgeAnnualEffect: number;
  houseMonthlyEffect: number;
  houseAnnualEffect: number;
  directBasketDifference: number;
  directBasketAnnual: number;
  monthlyRealVariation: number;
  annualRealVariation: number;
  annualizationNotice: string;
}

export interface LaspeyresResult {
  methodology: 'laspeyres_classico' | 'ponderado_gasto_informado' | 'insuficiente';
  methodologyLabel: string;
  indexValue: number | null;
  variationPercent: number;
  baseBasketCost: number;
  currentCostOfBaseBasket: number;
  comparableCoveragePercent: number;
  comparableItemsCount: number;
  totalConsumptionItemsCount: number;
  sumOfComparableWeights: number;
}

export interface BudgetDecomposition {
  baseCostTotal: number;
  currentCostTotal: number;
  currentCostOfBaseBasket: number;
  priceEffectReais: number;
  quantityEffectReais: number;
  mixEffectReais: number;
  totalSpendChangeReais: number;
  totalSpendChangePercent: number | null;
  reconcilesExact: boolean;
}

export interface HouseholdIndicators {
  netIncome: number | null;
  grossIncome: number | null;
  consumptionExpenses: number;
  debtObligations: number;
  financialApplications: number;
  transfers: number;
  essentialExpenses: number;
  discretionaryExpenses: number;
  totalCommitments: number;
  monthlyBalance: number | null;
  expenseToIncomePercent: number | null;
  savingsRatePercent: number | null;
  essentialSharePercent: number | null;
  debtCommitmentPercent: number | null;
  reserveInMonths: number | null;
  availableReserve: number | null;
  realExpenseVariationPercent: number | null;
  completenessStatus: 'completo' | 'parcial' | 'insuficiente';
  missingFields: string[];
}

export interface ChainedSeriesPoint {
  monthCode: string;
  label: string;
  monthlyChangePercent: number;
  chainedIndexValue: number;
  accumulatedPercent: number;
  comparableItemsCount: number;
  coveragePercent: number;
  compositionChanged: boolean;
}

export interface CalculationTrace {
  id: string;
  label: string;
  formula: string;
  inputsSummary: string;
  referencePeriod: string;
  unit: string;
  resultDisplay: string;
  dataOrigin: DataOrigin;
  premises: string[];
  limitations: string[];
  validityStatus: 'valido' | 'parcial' | 'indisponivel' | 'estimado';
}

export interface DivisionSpendCoverage {
  divisionId: EstablishmentDivisionId;
  label: string;
  totalSpend: number;
  detailedSpend: number;
  generalSpend: number;
  detailedPercent: number;
  generalPercent: number;
  detailedItemsCount: number;
  generalPurchasesCount: number;
  comparableProductsCount: number;
  unconfirmedCount: number;
}

export interface BasketDetailCoverageSummary {
  totalConsumptionSpend: number;
  detailedSpend: number;
  generalSpend: number;
  detailedSpendPercent: number;
  generalSpendPercent: number;
  detailedItemsCount: number;
  generalPurchasesCount: number;
  comparableProductsCount: number;
  unconfirmedClassificationsCount: number;
  unidentifiedPurchasesCount: number;
  hasInsufficientDetailCoverage: boolean;
  coverageNotice: string;
  divisions: DivisionSpendCoverage[];
}

export interface EconomicCalculationSummary {
  totalMonthlySpend: number;
  nonConsumptionSpend: number;
  totalItemsCount: number;
  eligibleItemsCount: number;
  ignoredItemsCount: number;
  incompleteItemsCount: number;
  essentialCount: number;
  superfluousCount: number;
  unclassifiedCount: number;
  sumOfWeights: number;
  comparableCoveragePercent: number;
  ipcaCasa12M: number;
  ipcaIBGE12M: number;
  spreadPP: number;
  timeframeLabel: string;
  activeTimeframe: TimeframeWindow;
  periodStartDate?: string;
  periodEndDate?: string;
  methodology: LaspeyresResult;
  budgetDecomposition: BudgetDecomposition;
  householdIndicators: HouseholdIndicators;
  detailCoverage?: BasketDetailCoverageSummary;
  surplusBreakdown?: SurplusBreakdown;
  estimatedMonthlyExpenses?: number | null;
  reportedMonthlySurplus?: number | null;
  surplusFrequency?: SurplusFrequency | null;
  hasNoOwnIncome?: boolean;
  chainedSeries: ChainedSeriesPoint[];
  groupContributions: GroupContribution[];
  calculatedItems: CalculatedBasketItem[];
  topVillains: CalculatedBasketItem[];
  topIncreases: CalculatedBasketItem[];
  topReliefs: CalculatedBasketItem[];
  purchasingPower: PurchasingPowerAnalysis;
  pocketImpact: PocketImpactBreakdown;
  traces: CalculationTrace[];
}

export interface MonetaryCorrectionResult {
  valid: boolean;
  initialAmount: number;
  correctedAmount: number | null;
  differenceReais: number | null;
  accumulatedFactor: number | null;
  accumulatedPercent: number | null;
  indexUsedLabel: string;
  periodLabel: string;
  reason?: string;
}

export interface WorkingDaysEquivalenceResult {
  valid: boolean;
  dailyRate: number | null;
  workingDaysNeeded: number | null;
  purchasableUnitsWithIncome: number | null;
  workingDaysPerMonth: number;
  premiseNote: string;
  reason?: string;
}

export interface NormalizedQuoteStats {
  totalCount: number;
  comparableCount: number;
  excludedCount: number;
  minPrice: number | null;
  maxPrice: number | null;
  averagePrice: number | null;
  latestPrice: number | null;
  oldestPrice: number | null;
  absoluteChange: number | null;
  percentChange: number | null;
  canonicalUnit: string;
  isNormalized: boolean;
  averageMethodNote: string;
  minRecord?: PriceRecord;
  maxRecord?: PriceRecord;
  latestRecord?: PriceRecord;
}

export interface PlanCScheduleRow {
  month: number;
  contributedCumulative: number;
  grossBalance: number;
  interestPeriod: number;
  netEstimated: number;
  realValue: number;
}

export interface PlanCSimulationResult {
  valid: boolean;
  productType: InvestmentProductType;
  productLabel: string;
  compoundingFrequency: CompoundingFrequency;
  depositTiming: DepositTiming;
  termMonths: number;
  initialCapital: number;
  monthlyDeposit: number;
  totalContributed: number;
  grossFutureValue: number;
  grossInterest: number;
  estimatedTaxes: number;
  estimatedTaxRatePercent: number;
  estimatedCosts: number;
  netFutureValue: number;
  realFutureValue: number;
  nominalReturnPercent: number;
  realReturnPercent: number;
  taxAppliedLabel: string;
  fgcAndRiskDisclaimer: string;
  liquidityDisclaimer: string;
  missingTaxInfoNote?: string;
  schedule: PlanCScheduleRow[];
}

export interface EconomicScenarioInput {
  id: 'conservador' | 'base' | 'otimista';
  label: string;
  annualInflationPercent: number;
  nominalIncomeGrowthPercent: number;
  priceShockPercent: number;
  consumptionAdjustmentPercent: number;
  monthlyContribution: number;
  unexpectedExpenseMonthly: number;
}

export interface EconomicScenarioResult extends EconomicScenarioInput {
  projectedMonthlyExpense: number;
  projectedMonthlyIncome: number;
  projectedMonthlyBalance: number;
  projectedAnnualBalance: number;
  realIncomeVariationPercent: number;
  projected12MInvestmentNet: number;
  disclaimer: string;
}

export interface SensitivityCell {
  inflationPercent: number;
  incomeGrowthPercent: number;
  consumptionReductionPercent: number;
  projectedExpenseMonthly: number;
  projectedIncomeMonthly: number;
  projectedBalanceMonthly: number;
  realIncomeChangePercent: number;
}

export interface ReportExportPayload {
  generatedAt: string;
  profile: FamilyProfile | null;
  isDemo: boolean;
  timeframeLabel: string;
  ibgeOriginLabel: string;
  ibgeReferenceMonth: string;
  summary: {
    ipcaCasaPercent: number;
    ipcaOficialPercent: number;
    spreadPP: number;
    totalMonthlySpend: number;
    nonConsumptionSpend: number;
    comparableCoveragePercent: number;
    methodologyLabel: string;
  };
  householdIndicators: HouseholdIndicators;
  purchasingPower: PurchasingPowerAnalysis;
  budgetDecomposition: BudgetDecomposition;
  groupContributions: GroupContribution[];
  topVillains: Array<{
    name: string;
    group: string;
    weightPercent: number;
    priceChangePercent: number | null;
    weightedContribution: number;
  }>;
  activeStrategies: {
    planATotalMonthly: number;
    planBTotalMonthly: number;
    totalMonthlyPotential: number;
    planCNetProjection36M: number;
    planCConsidered: boolean;
    itemsCountA: number;
    itemsCountB: number;
  };
  premises: string[];
  limitations: string[];
  sources: string[];
}

export interface MonthlyClosure {
  id: string;
  profileId: string;
  monthKey: string; // 'YYYY-MM'
  monthLabel: string; // 'Nov/26'
  profileMode?: ProfileMode;
  totalMonthlySpend: number;
  comparableBaseCost: number;
  ipcaCasaPercent: number;
  ipcaOficialPercent: number;
  spreadPP: number;
  itemsCount: number;
  eligibleItemsCount: number;
  monthlyIncome?: number | null;
  monthlyBalance?: number | null;
  topCategory?: string;
  topDriverName?: string;
  topDriverChangePercent?: number | null;
  priceEffectReais?: number;
  quantityEffectReais?: number;
  mixEffectReais?: number;
  ibgeSourceMode?: 'live' | 'cached_live' | 'contingency';
  ibgeReferenceMonth?: string;
  dataOrigin?: DataOrigin;
  notes?: string;
  closedAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ComparablePriceAlert {
  itemId: string;
  itemName: string;
  group: string;
  unit: string;
  oldPrice: number;
  currentPrice: number;
  absoluteChangeReais: number;
  percentChange: number;
  monthlyImpactReais: number;
  thresholdUsed: number;
  isEstimatedConversion?: boolean;
}

export interface StructuredRecommendation {
  id: string;
  driverType: 'preco' | 'quantidade' | 'composicao' | 'equilibrio' | 'insuficiente';
  title: string;
  summary: string;
  effectDetail: string;
  itemName?: string;
  categoryName?: string;
  amountReais?: number;
  percentValue?: number;
  actionLabel?: string;
  targetTab?: string;
}

export interface ConsentCategories {
  essenciais: true;
  analytics: boolean;
  marketing: boolean;
}

export interface ConsentPreferenceState {
  version: string;
  cmpVersion: string;
  anonymousConsentId: string;
  categories: ConsentCategories;
  decidedAt: string;
  source: 'banner' | 'modal' | 'privacy_page' | 'settings' | 'revocation';
}

export interface ConsentRecord {
  id: string;
  userId?: string;
  anonymousConsentId: string;
  essenciais: true;
  analytics: boolean;
  marketing: boolean;
  cmpVersion: string;
  policyVersion: string;
  source: 'banner' | 'modal' | 'privacy_page' | 'settings' | 'revocation';
  decidedAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TermsAcceptanceRecord {
  id: string;
  userId?: string;
  termsVersion: string;
  policyVersion: string;
  acceptedTerms: boolean;
  acceptedPrivacy: boolean;
  acceptanceMethod: 'email_register' | 'google_signin' | 'post_login_gate';
  acceptedAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export type PrivacyRightType =
  | 'confirmacao_acesso'
  | 'correcao'
  | 'anonimizacao_eliminacao'
  | 'portabilidade'
  | 'revogacao_consentimento'
  | 'informacao_compartilhamento'
  | 'revisao_oposicao';

export type PrivacyRequestStatus =
  | 'registrada'
  | 'em_analise'
  | 'atendida'
  | 'cancelada';

export interface PrivacyRequestRecord {
  id: string;
  userId?: string;
  requestType: PrivacyRightType;
  status: PrivacyRequestStatus;
  details: string;
  resolutionNote?: string;
  requestedAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserPrivacyExportBundle {
  exportedAt: string;
  exportVersion: string;
  policyVersion: string;
  termsVersion: string;
  account: {
    userId: string;
    email: string;
    displayName: string;
    authProvider?: string;
    emailVerified?: boolean;
    defaultProfileId?: string;
    createdAt?: string;
    lastLoginAt?: string;
  };
  profiles: FamilyProfile[];
  consumptionGroups: ConsumptionGroup[];
  basketItems: BasketItem[];
  priceHistory: PriceRecord[];
  incomeHistory: IncomeRecord[];
  strategies: Array<SubstitutePlanA | EfficiencyPlanB | OpportunityPlanC | Record<string, unknown>>;
  monthlyClosures: MonthlyClosure[];
  consentRecords: ConsentRecord[];
  termsAcceptances: TermsAcceptanceRecord[];
  privacyRequests: PrivacyRequestRecord[];
  importedDocuments?: ImportedDocumentRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
}

export type BillingPlanId = 'monthly' | 'annual';
export type BillingPaymentMethod = 'PIX' | 'CREDIT_CARD' | 'BOLETO';
export type BillingEnvironment = 'sandbox' | 'production';

export type SubscriptionStatus =
  | 'none'
  | 'pending_payment'
  | 'active'
  | 'past_due_grace'
  | 'suspended'
  | 'canceled'
  | 'completed_annual'
  | 'refunded';

export type BillingPaymentStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'RECEIVED'
  | 'OVERDUE'
  | 'REFUNDED'
  | 'DELETED'
  | 'AWAITING_RISK_ANALYSIS'
  | 'REPROVED'
  | 'REFUSED';

export interface SubscriptionHistoryEntry {
  id: string;
  at: string;
  event: string;
  statusBefore?: SubscriptionStatus;
  statusAfter: SubscriptionStatus;
  detail: string;
}

export type CouponDiscountType = 'PERCENTAGE' | 'FIXED_AMOUNT';
export type CouponDurationType = 'FIRST_CYCLE' | 'FOREVER' | 'LIMITED_CYCLES';
export type CouponBillingCycle = 'MONTHLY' | 'ANNUAL';
export type CouponCustomerEligibility = 'ALL' | 'NEW_CUSTOMERS_ONLY' | 'EXISTING_CUSTOMERS_ONLY';
export type CouponReservationStatus = 'reserved' | 'confirmed' | 'released' | 'expired';
export type CouponRedemptionStatus = 'confirmed' | 'canceled_retained' | 'refunded_retained';

export interface CouponRecord {
  id: string;
  code: string;
  description?: string | null;
  discountType: CouponDiscountType;
  discountValue: number;
  startsAt?: string | null;
  expiresAt?: string | null;
  active: boolean;
  maxTotalUses?: number | null;
  maxUsesPerUser?: number | null;
  applicablePlanIds: BillingPlanId[];
  eligibleCycles: CouponBillingCycle[];
  customerEligibility: CouponCustomerEligibility;
  combinableWithPromotions: boolean;
  durationType: CouponDurationType;
  durationCycles?: number | null;
  totalConfirmedUses?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CouponReservationRecord {
  id: string;
  couponId: string;
  couponCode: string;
  userId: string;
  planId: BillingPlanId;
  billingCycle: CouponBillingCycle;
  status: CouponReservationStatus;
  asaasSubscriptionId?: string | null;
  asaasPaymentId?: string | null;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  durationType: CouponDurationType;
  durationCycles?: number | null;
  expiresAt: string;
  confirmedAt?: string | null;
  releasedAt?: string | null;
  releaseReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CouponRedemptionRecord {
  id: string;
  couponId: string;
  couponCode: string;
  userId: string;
  reservationId: string;
  asaasSubscriptionId: string;
  asaasPaymentId: string;
  planId: BillingPlanId;
  billingCycle: CouponBillingCycle;
  discountType: CouponDiscountType;
  discountValue: number;
  durationType: CouponDurationType;
  durationCycles?: number | null;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  status: CouponRedemptionStatus;
  confirmedAt: string;
  canceledAt?: string | null;
  refundedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppliedCouponContract {
  couponId: string;
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  durationType: CouponDurationType;
  durationCycles?: number | null;
  durationLabel: string;
  originalMonthlyValue: number;
  discountedMonthlyValue: number;
  discountAmountPerCycle: number;
  appliedCyclesCount: number;
  regularPriceRestoredInAsaas: boolean;
  regularPriceRestoredAt?: string | null;
  reservationId: string;
  redemptionId?: string | null;
  redemptionStatus: 'reserved' | 'confirmed' | 'released' | 'canceled_retained' | 'refunded_retained';
  contractedAt: string;
}

export interface CouponValidationResponse {
  valid: boolean;
  code: string;
  planId: BillingPlanId;
  billingCycle: CouponBillingCycle;
  discountType: CouponDiscountType;
  discountValue: number;
  durationType: CouponDurationType;
  durationCycles: number | null;
  durationLabel: string;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  regularRenewalAmount: number;
  totalCommitmentWithCoupon: number | null;
  message: string;
}

export interface BillingPaymentRecord {
  id: string;
  userId: string;
  asaasPaymentId: string;
  asaasSubscriptionId?: string;
  planId: BillingPlanId;
  cycleNumber?: number | null;
  value: number;
  originalValue?: number | null;
  discountAmount?: number | null;
  couponCode?: string | null;
  billingType: BillingPaymentMethod;
  status: BillingPaymentStatus;
  dueDate: string;
  confirmedDate?: string | null;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  boletoIdentificationField?: string | null;
  boletoBarCode?: string | null;
  pixPayload?: string | null;
  pixEncodedImage?: string | null;
  pixExpirationDate?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CheckoutOrderStatus =
  | 'awaiting_payment_method'
  | 'pending_payment'
  | 'confirmed'
  | 'expired'
  | 'refused'
  | 'canceled';

export interface CheckoutOrderHistoryEntry {
  id: string;
  at: string;
  event: string;
  statusBefore?: CheckoutOrderStatus;
  statusAfter: CheckoutOrderStatus;
  detail: string;
}

export interface CheckoutOrderRecord {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  planId: BillingPlanId;
  planName: string;
  billingCycle: CouponBillingCycle;
  billingType?: BillingPaymentMethod | null;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  couponCode?: string | null;
  status: CheckoutOrderStatus;
  asaasCustomerId?: string | null;
  asaasSubscriptionId?: string | null;
  asaasPaymentId?: string | null;
  asaasPaymentStatus?: BillingPaymentStatus | null;
  dueDate?: string | null;
  invoiceUrl?: string | null;
  idempotencyKey?: string | null;
  confirmedAt?: string | null;
  expiredAt?: string | null;
  canceledAt?: string | null;
  history: CheckoutOrderHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export type TransactionalEmailTemplate = 'charge_generated' | 'payment_confirmed';
export type TransactionalEmailStatus = 'pending' | 'sent' | 'failed' | 'skipped_unconfigured';

export interface TransactionalEmailRecord {
  id: string;
  template: TransactionalEmailTemplate;
  userId: string;
  toEmail: string;
  toName: string;
  subject: string;
  orderId?: string | null;
  asaasSubscriptionId?: string | null;
  asaasPaymentId?: string | null;
  provider: string;
  providerMessageId?: string | null;
  status: TransactionalEmailStatus;
  attempts: number;
  lastAttemptAt?: string | null;
  sentAt?: string | null;
  lastError?: string | null;
  payloadSnapshot?: {
    planName: string;
    amount: number;
    dueDate?: string | null;
    paymentUrl?: string | null;
    platformUrl: string;
    billingType?: BillingPaymentMethod | null;
    couponCode?: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionRecord {
  id: string;
  userId: string;
  userEmail?: string | null;
  activeOrderId?: string | null;
  asaasCustomerId: string;
  asaasSubscriptionId?: string | null;
  planId: BillingPlanId;
  planName: string;
  monthlyValue: number;
  originalMonthlyValue?: number | null;
  totalCommitment?: number | null;
  billingType: BillingPaymentMethod;
  cycle: 'MONTHLY';
  maxPayments?: number | null;
  paidCyclesCount: number;
  status: SubscriptionStatus;
  contractedAt: string;
  confirmedAt?: string | null;
  nextDueDate?: string | null;
  accessUntil?: string | null;
  graceUntil?: string | null;
  endDate?: string | null;
  canceledAt?: string | null;
  cancelAtPeriodEnd?: boolean;
  earlyCancellationRequestedAt?: string | null;
  earlyCancellationFeePercentConfigured?: number | null;
  termsAcceptedAt: string;
  cardBrand?: string | null;
  cardLast4?: string | null;
  couponContract?: AppliedCouponContract | null;
  history: SubscriptionHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface BillingAccessEvaluation {
  hasPremiumAccess: boolean;
  status: SubscriptionStatus;
  inGracePeriod: boolean;
  daysRemainingInGrace: number | null;
  graceUntil: string | null;
  reason: string;
}

export interface BillingSnapshot {
  subscription: SubscriptionRecord | null;
  payments: BillingPaymentRecord[];
  activeOrder?: CheckoutOrderRecord | null;
  orders?: CheckoutOrderRecord[];
  access: BillingAccessEvaluation;
  environment: BillingEnvironment;
  asaasConfigured: boolean;
}

// ============================================================================
// SISTEMA INTELIGENTE DE COLETA E IMPORTAÇÃO DE DADOS REAIS (IPCA-CASA)
// ============================================================================

export type SmartImportDocumentType =
  | 'nota_fiscal_xml'
  | 'nota_fiscal_imagem'
  | 'nota_fiscal_pdf'
  | 'extrato_ofx'
  | 'extrato_csv'
  | 'extrato_excel'
  | 'extrato_xlsx'
  | 'extrato_xls'
  | 'extrato_pdf'
  | 'extrato_imagem'
  | 'lista_produtos_csv'
  | 'lista_produtos_excel'
  | 'lista_produtos_texto'
  | 'contracheque_imagem'
  | 'contracheque_pdf'
  | 'contracheque_planilha'
  | 'desconhecido';

export type SmartImportProcessingStatus =
  | 'aguardando'
  | 'processando'
  | 'concluido'
  | 'revisao'
  | 'falha';

export type SmartImportConfidence = 'alta' | 'media' | 'baixa';

export type ExpenseSmartCategory =
  | 'Alimentação'
  | 'Supermercado'
  | 'Moradia'
  | 'Transporte'
  | 'Saúde'
  | 'Educação'
  | 'Lazer'
  | 'Vestuário'
  | 'Assinaturas'
  | 'Compras'
  | 'Contas e serviços'
  | 'Serviços'
  | 'Investimentos'
  | 'Transferências'
  | 'Outros'
  | 'Outros gastos';

export type SalaryValueKind = 'bruto' | 'liquido' | 'nao_identificado';

export type DuplicateResolutionAction = 'create_new' | 'update_price' | 'skip';

export type CrossDocumentDuplicateResolution = 'merge_enrich' | 'keep_both' | 'skip_receipt';

export interface ExtractedProductItem {
  id: string;
  sourceDocId: string;
  sourceFileName: string;
  name: string;
  brand: string;
  quantity: number | null;
  unit: string;
  packageSize: number | null;
  packageUnit: string;
  unitPrice: number | null;
  lineTotal: number | null;
  purchaseDate: string; // YYYY-MM-DD ou '' quando ausente
  establishment: string;
  category: ExpenseSmartCategory;
  establishmentDivision?: EstablishmentDivisionId;
  productCategory?: string;
  canonicalProductKey?: string;
  canonicalProductLabel?: string;
  originalReceiptName?: string;
  productVariant?: string;
  isPromotion?: boolean;
  discountAmount?: number | null;
  standardizationSource?: ProductStandardizationSource;
  confidence: SmartImportConfidence;
  missingFields: string[];
  warnings: string[];
  isPossibleDuplicate: boolean;
  matchedExistingItemId?: string;
  matchedExistingItemName?: string;
  duplicateAction: DuplicateResolutionAction;
  included: boolean;
}

export interface ReceiptCategoryBreakdownItem {
  category: ExpenseSmartCategory;
  amount: number;
  itemsCount: number;
}

export interface ReceiptProductSummaryItem {
  id: string;
  name: string;
  originalReceiptName?: string;
  brand?: string;
  productVariant?: string;
  quantity: number | null;
  unit: string;
  packageSize?: number | null;
  packageUnit?: string;
  unitPrice: number | null;
  lineTotal: number | null;
  isPromotion?: boolean;
  discountAmount?: number | null;
  category: ExpenseSmartCategory;
  productCategory?: string;
  canonicalProductKey?: string;
  canonicalProductLabel?: string;
  standardizationSource?: ProductStandardizationSource;
  updatePriceHistory: boolean;
  matchedExistingItemId?: string;
  matchedExistingItemName?: string;
}

export type SmartImportProcessingMethod =
  | 'estruturado'
  | 'pdf_texto'
  | 'ocr_local'
  | 'ocr_vision'
  | 'ocr_ia';
export type ReconciliationConfidenceTier = 'muito_alta' | 'media' | 'baixa';

export interface ExtractedReceiptTransaction {
  id: string;
  sourceDocId: string;
  sourceFileName: string;
  establishment: string;
  cnpj: string;
  accessKey?: string;
  purchaseDate: string; // YYYY-MM-DD ou ''
  purchaseTime: string; // HH:mm ou ''
  totalAmount: number | null;
  discountTotal: number | null;
  feesTotal?: number | null;
  itemsSumComputed?: number | null;
  hasTotalDivergence?: boolean;
  divergenceAmount?: number | null;
  paymentMethod: string;
  dominantCategory: ExpenseSmartCategory;
  establishmentDivision?: EstablishmentDivisionId;
  classificationSource?: ClassificationSource;
  classificationConfidence?: SmartImportConfidence;
  categoryBreakdown: ReceiptCategoryBreakdownItem[];
  items: ReceiptProductSummaryItem[];
  confidence: SmartImportConfidence;
  missingFields: string[];
  warnings: string[];
  linkedStatementExpenseId?: string;
  matchedExistingGeneralItemId?: string;
  included: boolean;
}

export interface ExtractedInflowItem {
  id: string;
  sourceDocId: string;
  sourceFileName: string;
  description: string;
  amount: number | null;
  date: string; // YYYY-MM-DD ou ''
  institution: string;
  inflowKind: 'salario' | 'pix_recebido' | 'rendimento' | 'reembolso' | 'outros';
  isInternalTransfer: boolean;
  confirmed: boolean;
  missingFields: string[];
}

export interface CrossDocumentDuplicateMatch {
  id: string;
  statementExpenseId: string;
  existingGeneralItemId?: string;
  isRetroactiveBasketMatch?: boolean;
  receiptId: string;
  statementDescription: string;
  statementDate: string;
  statementAmount: number;
  receiptEstablishment: string;
  receiptDate: string;
  receiptTotal: number;
  score: number;
  confidence: SmartImportConfidence;
  confidenceTier?: ReconciliationConfidenceTier;
  autoRecommended?: boolean;
  reason: string;
  resolution: CrossDocumentDuplicateResolution;
}

export interface ExtractedExpenseItem {
  id: string;
  sourceDocId: string;
  sourceFileName: string;
  description: string;
  originalDescription?: string;
  merchantName?: string;
  amount: number | null;
  date: string; // YYYY-MM-DD ou ''
  movementType: 'debito' | 'credito' | 'transferencia' | 'pagamento_cartao';
  cashflowDirection?: 'entrada' | 'saida';
  movementSubtype?:
    | 'compra_debito'
    | 'compra_credito'
    | 'fatura_cartao'
    | 'parcelamento'
    | 'estorno'
    | 'transferencia_interna'
    | 'pix_enviado'
    | 'pix_recebido'
    | 'salario'
    | 'boleto'
    | 'tarifa'
    | 'rendimento'
    | 'saque'
    | 'deposito'
    | 'outro';
  paymentChannel?: 'PIX' | 'Boleto' | 'Cartão' | 'Transferência' | 'Débito' | 'Outro';
  institution: string;
  externalTransactionId?: string;
  installmentCurrent?: number;
  installmentTotal?: number;
  balanceAfter?: number | null;
  establishmentCnpj?: string;
  establishmentDivision?: EstablishmentDivisionId;
  classificationSource?: ClassificationSource;
  classificationConfirmed?: boolean;
  category: ExpenseSmartCategory;
  categoryConfidence: SmartImportConfidence;
  isAiSuggestion: boolean;
  categoryReason?: string;
  needsReview: boolean;
  isInternalTransfer: boolean;
  isCardBillPayment: boolean;
  isPossibleDuplicate: boolean;
  duplicateReason?: string;
  matchedExistingItemId?: string;
  linkedReceiptId?: string;
  exclusionReason?: string;
  missingFields: string[];
  recurrenceGroupKey?: string;
  included: boolean;
}

export interface StatementIgnoredReasonSummary {
  reason: string;
  count: number;
}

export interface StatementValidationSummary {
  pagesTotal: number;
  pagesProcessed: number;
  totalTransactionsIdentified: number;
  inflowsCount: number;
  outflowsCount: number;
  internalTransfersCount: number;
  cardBillPaymentsCount: number;
  totalInflows: number;
  totalOutflows: number;
  categorizedCount: number;
  needsReviewCount: number;
  ignoredLinesCount: number;
  ignoredReasons: StatementIgnoredReasonSummary[];
  openingBalance: number | null;
  closingBalance: number | null;
  expectedClosingBalance: number | null;
  balanceDelta: number | null;
  balanceCheckStatus: 'matched' | 'divergent' | 'not_applicable';
  runningBalanceMismatches: number;
  invalidRowsCount: number;
  issues: string[];
  needsReview: boolean;
}

export interface DetectedRecurrenceCandidate {
  id: string;
  groupKey: string;
  label: string;
  category: ExpenseSmartCategory;
  institution: string;
  occurrencesCount: number;
  dates: string[];
  amounts: number[];
  latestAmount: number;
  averageAmount: number;
  frequencyLabel: string;
  confidence: SmartImportConfidence;
  confirmed: boolean;
  expenseIds: string[];
}

export interface ExtractedSalaryEntry {
  id: string;
  slot: '12_meses_atras' | 'atual' | 'intermediario';
  sourceDocId?: string;
  sourceFileName?: string;
  amount: number | null;
  grossAmount?: number | null;
  netAmount?: number | null;
  referenceDate: string; // YYYY-MM-DD ou ''
  salaryKind: SalaryValueKind;
  source: string;
  confidence: SmartImportConfidence;
  missingFields: string[];
  notes?: string;
}

export interface ImportedDocumentReceiptMetadata {
  cnpj?: string;
  purchaseDate?: string;
  purchaseTime?: string;
  discountTotal?: number;
  paymentMethod?: string;
  categoryBreakdown?: ReceiptCategoryBreakdownItem[];
  itemsSummary?: Array<{
    name: string;
    quantity?: number;
    unit?: string;
    unitPrice?: number;
    lineTotal?: number;
    category?: string;
  }>;
}

export interface ProcessedImportDocumentSummary {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileHash: string;
  documentType: SmartImportDocumentType;
  status: 'processado' | 'parcial' | 'erro';
  processingStatus?: SmartImportProcessingStatus;
  errorMessage?: string;
  extractedProductsCount: number;
  extractedExpensesCount: number;
  extractedSalariesCount: number;
  movementsCount?: number;
  establishmentOrInstitution?: string;
  documentDate?: string;
  periodStart?: string;
  periodEnd?: string;
  openingBalance?: number | null;
  statementBalance?: number | null;
  pagesTotal?: number;
  pagesProcessed?: number;
  statementValidation?: StatementValidationSummary;
  documentTotal?: number | null;
  cnpj?: string;
  accessKey?: string;
  purchaseTime?: string;
  discountTotal?: number | null;
  feesTotal?: number | null;
  hasTotalDivergence?: boolean;
  divergenceAmount?: number | null;
  paymentMethod?: string;
  processingMethod?: SmartImportProcessingMethod;
  aiCallsUsed?: number;
  estimatedCostBrl?: number;
  duplicateOfDocId?: string;
  duplicateOfFileName?: string;
  warnings: string[];
}

export interface SmartImportBatchResult {
  documents: ProcessedImportDocumentSummary[];
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  recurrences: DetectedRecurrenceCandidate[];
  salaries: ExtractedSalaryEntry[];
  receipts?: ExtractedReceiptTransaction[];
  inflows?: ExtractedInflowItem[];
  crossMatches?: CrossDocumentDuplicateMatch[];
  costSummary?: {
    totalFiles: number;
    structuredCount: number;
    pdfTextCount: number;
    ocrLocalCount?: number;
    ocrVisionCount?: number;
    ocrAiCount: number;
    skippedDuplicatesCount: number;
    aiCallsUsed: number;
    estimatedCostBrl: number;
  };
  warnings: string[];
}

export interface ImportedDocumentRecord {
  id: string;
  userId?: string;
  profileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileHash: string;
  documentType: SmartImportDocumentType;
  processingStatus?: SmartImportProcessingStatus;
  processingMethod?: SmartImportProcessingMethod;
  aiCallsUsed?: number;
  estimatedCostBrl?: number;
  hasTotalDivergence?: boolean;
  errorMessage?: string;
  reprocessedCount?: number;
  establishmentOrInstitution?: string;
  documentDate?: string;
  periodStart?: string;
  periodEnd?: string;
  openingBalance?: number;
  statementBalance?: number;
  totalAmount?: number;
  movementsCount?: number;
  storagePath?: string;
  receiptMetadata?: ImportedDocumentReceiptMetadata;
  extractedProductsCount: number;
  extractedExpensesCount: number;
  extractedSalariesCount: number;
  linkedItemIds: string[];
  linkedPriceIds: string[];
  linkedIncomeIds: string[];
  importedAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SmartImportJobFileProgress {
  index?: number;
  fileName: string;
  sizeBytes: number;
  status: SmartImportProcessingStatus;
  processingMethod?: SmartImportProcessingMethod;
  message?: string;
  errorMessage?: string;
}

export interface SmartImportJobSnapshot {
  jobId: string;
  status: SmartImportProcessingStatus;
  totalFiles: number;
  processedFiles: number;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  errorMessage?: string;
  files: SmartImportJobFileProgress[];
  result?: SmartImportBatchResult;
}





