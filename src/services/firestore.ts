/**
 * IPCA-Casa: Serviço de Persistência e Sincronização em Tempo Real no Cloud Firestore
 * Aplica validação síncrona com firebase-blueprint.json e firestore.rules.
 */
import type { User } from 'firebase/auth';
import {
  Timestamp,
  Unsubscribe,
  WriteBatch,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../lib/firebase';
import { extractAuthProvider } from '../lib/firebaseAuthOnly';
import { BLUEPRINT_LIMITS, sanitizeFirestoreId } from '../lib/firebaseConfig';
import { assertCanWriteData } from './demoPermissions';
import type {
  AccountingType,
  BasketDetailLevel,
  BasketItem,
  ClassificationSource,
  CompoundingFrequency,
  ConsentRecord,
  ConsumptionFrequency,
  ConsumptionGroup,
  DashboardPreferences,
  DataOrigin,
  DepositTiming,
  EfficiencyPlanB,
  EstablishmentDivisionId,
  EstablishmentPreferenceRecord,
  EstudanteQuestionnaireAnswers,
  ExpenseNature,
  FamilyProfile,
  ImportedDocumentReceiptMetadata,
  ImportedDocumentRecord,
  IncomePredictability,
  IncomeRecord,
  IncomeRole,
  InvestmentProductType,
  ItemClassification,
  MonthlyClosure,
  NegocioQuestionnaireAnswers,
  OnboardingStatus,
  OpportunityPlanC,
  PessoalQuestionnaireAnswers,
  PriceRecord,
  PrivacyRequestRecord,
  PrivacyRightType,
  ProductStandardizationRecord,
  ProductStandardizationSource,
  ProfileMode,
  QuestionnaireDataPayload,
  QuestionnaireItemEntry,
  ReconciliationAuditEntry,
  RecurrenceType,
  SmartImportDocumentType,
  SmartImportProcessingMethod,
  SmartImportProcessingStatus,
  StrategyStatus,
  SubstitutePlanA,
  SurplusFrequency,
  TaxMode,
  TermsAcceptanceRecord,
  UserAccount,
  UserPrivacyExportBundle,
} from '../types';
import { POLICY_VERSION, TERMS_VERSION } from '../config/privacy';
import { extractIsoDatePrefix, getMonthsAgoIsoDate, getTodayIsoDate } from '../utils/dates';
import type { LegacyLocalBundle } from './auth';
import type { PrefillBundleResult } from './questionnairePrefill';

export { BLUEPRINT_LIMITS, sanitizeFirestoreId };

const MAX_FIRESTORE_NUMBER = 10000000000;
const MIN_FIRESTORE_SAVINGS = -1000000000;
const MAX_BATCH_OPERATIONS = 400;

export interface SmartImportPersistFailure {
  collection:
    | 'profile'
    | 'consumptionGroups'
    | 'basketItems'
    | 'priceHistory'
    | 'incomeHistory'
    | 'importedDocuments';
  id: string;
  label?: string;
  message: string;
}

export interface SmartImportPersistResult {
  savedGroupIds: string[];
  savedItemIds: string[];
  savedPriceIds: string[];
  savedIncomeIds: string[];
  savedDocumentIds: string[];
  savedItems: BasketItem[];
  savedPriceRecords: PriceRecord[];
  savedIncomeRecords: IncomeRecord[];
  savedDocuments: ImportedDocumentRecord[];
  failures: SmartImportPersistFailure[];
  partialFailure: boolean;
}

export class SmartImportPersistError extends Error {
  public readonly result: SmartImportPersistResult;

  constructor(message: string, result: SmartImportPersistResult) {
    super(message);
    this.name = 'SmartImportPersistError';
    this.result = result;
  }
}

export function formatFirestoreWriteErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  let extracted = raw;
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        extracted = parsed.error.trim();
      }
    } catch {
      // ignora JSON inválido
    }
  }
  const lower = extracted.toLowerCase();
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return 'Permissão negada ao gravar no banco de dados. Verifique se sua sessão está ativa e tente novamente.';
  }
  if (
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('deadline') ||
    lower.includes('failed to fetch')
  ) {
    return 'Falha de conexão com o banco de dados. Seus dados da revisão foram preservados — tente novamente em instantes.';
  }
  if (lower.includes('unauthenticated') || lower.includes('auth')) {
    return 'Sua sessão expirou. Faça login novamente para concluir o salvamento.';
  }
  return extracted || 'Erro inesperado ao salvar os dados no banco.';
}

export function clampString(value: unknown, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value.trim() : String(value ?? fallback).trim();
  const resolved = str || fallback;
  return resolved.slice(0, maxLen);
}

export function nonNegativeNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(MAX_FIRESTORE_NUMBER, num);
}

export function boundedNumber(
  value: unknown,
  minVal: number,
  maxVal: number,
  fallback: number
): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(maxVal, Math.max(minVal, num));
}

function finiteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function clampMembersCount(value: unknown): number {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num) || num < 1) return 1;
  return Math.min(50, num);
}

export function sanitizeClassification(value: unknown): ItemClassification {
  if (
    value === 'Essencial' ||
    value === 'Supérfluo' ||
    value === 'Discricionário' ||
    value === 'Não classificado'
  ) {
    return value;
  }
  return 'Não classificado';
}

function sanitizeConsumptionFrequency(value: unknown): ConsumptionFrequency | undefined {
  if (
    value === 'mensal' ||
    value === 'quinzenal' ||
    value === 'semanal' ||
    value === 'diaria' ||
    value === 'anual' ||
    value === 'personalizada_dias'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeExpenseNature(value: unknown): ExpenseNature | undefined {
  if (value === 'Fixa' || value === 'Variável') return value;
  return undefined;
}

function sanitizeRecurrenceType(value: unknown): RecurrenceType | undefined {
  if (value === 'Recorrente' || value === 'Eventual') return value;
  return undefined;
}

function sanitizeAccountingType(value: unknown): AccountingType | undefined {
  if (
    value === 'Consumo' ||
    value === 'Amortização de dívida' ||
    value === 'Aplicação financeira' ||
    value === 'Transferência'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeDataOrigin(value: unknown): DataOrigin | undefined {
  if (
    value === 'usuario' ||
    value === 'oficial_ibge' ||
    value === 'demonstrativo' ||
    value === 'estimado' ||
    value === 'simulado' ||
    value === 'cache'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeCloudDataOrigin(value: unknown): Exclude<DataOrigin, 'demonstrativo'> | undefined {
  const origin = sanitizeDataOrigin(value);
  if (!origin) return undefined;
  if (origin === 'demonstrativo') return 'usuario';
  return origin;
}

function extractFirestoreErrorCode(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code.toLowerCase();
  }
  const msg = error instanceof Error ? error.message : String(error || '');
  const lower = msg.toLowerCase();
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return 'permission-denied';
  }
  if (lower.includes('not-found') || lower.includes('no document to update')) {
    return 'not-found';
  }
  return '';
}

export function resolveBasketItemCandidateDocIds(itemId: string): string[] {
  const candidates: string[] = [];
  const rawTrimmed = String(itemId || '').trim();
  if (
    rawTrimmed &&
    rawTrimmed.length <= BLUEPRINT_LIMITS.ID_MAX &&
    BLUEPRINT_LIMITS.ID_REGEX.test(rawTrimmed)
  ) {
    candidates.push(rawTrimmed);
  }
  const sanitized = sanitizeFirestoreId(itemId, 'item');
  if (sanitized && !candidates.includes(sanitized)) {
    candidates.push(sanitized);
  }
  return candidates;
}

function sanitizeStrategyStatus(value: unknown): StrategyStatus | undefined {
  if (
    value === 'potencial' ||
    value === 'simulada' ||
    value === 'planejada' ||
    value === 'realizada'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeResourceCategory(
  value: unknown
): EfficiencyPlanB['resourceCategory'] | undefined {
  if (
    value === 'energia' ||
    value === 'agua' ||
    value === 'combustivel' ||
    value === 'gas' ||
    value === 'internet' ||
    value === 'outros'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeProductType(value: unknown): InvestmentProductType | undefined {
  if (
    value === 'poupanca' ||
    value === 'cdb' ||
    value === 'tesouro_selic' ||
    value === 'tesouro_prefixado' ||
    value === 'tesouro_ipca' ||
    value === 'fundos' ||
    value === 'outros'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeCompoundingFrequency(value: unknown): CompoundingFrequency | undefined {
  if (value === 'mensal' || value === 'diaria' || value === 'anual') return value;
  return undefined;
}

function sanitizeDepositTiming(value: unknown): DepositTiming | undefined {
  if (value === 'fim' || value === 'inicio') return value;
  return undefined;
}

function sanitizeTaxMode(value: unknown): TaxMode | undefined {
  if (
    value === 'automatica' ||
    value === 'manual' ||
    value === 'isento' ||
    value === 'bruto'
  ) {
    return value;
  }
  return undefined;
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

function sanitizeProfileMode(value: unknown): ProfileMode | undefined {
  if (value === 'pessoal' || value === 'negocio' || value === 'estudante') return value;
  return undefined;
}

function sanitizeOnboardingStatus(value: unknown): OnboardingStatus | undefined {
  if (
    value === 'not_started' ||
    value === 'in_progress' ||
    value === 'completed' ||
    value === 'skipped'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeSurplusFrequency(value: unknown): SurplusFrequency | undefined {
  if (
    value === 'quase_sempre' ||
    value === 'as_vezes' ||
    value === 'raramente' ||
    value === 'nunca' ||
    value === 'sem_renda_propria' ||
    value === 'nao_sei'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeIncomeRole(value: unknown): IncomeRole | undefined {
  if (
    value === 'renda_familiar' ||
    value === 'faturamento_negocio' ||
    value === 'renda_estudantil'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeIncomePredictability(value: unknown): IncomePredictability | undefined {
  if (
    value === 'fixa' ||
    value === 'variavel' ||
    value === 'sazonal' ||
    value === 'mista' ||
    value === 'sem_renda_propria'
  ) {
    return value;
  }
  return undefined;
}

function sanitizeStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().slice(0, maxLen);
    if (trimmed) out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function serializeCategoryEstimates(
  estimates: Record<string, number> | undefined
): { categoryEstimateNames: string[]; categoryEstimateValues: number[] } {
  const names: string[] = [];
  const values: number[] = [];
  if (!estimates || typeof estimates !== 'object') {
    return { categoryEstimateNames: names, categoryEstimateValues: values };
  }
  for (const [k, v] of Object.entries(estimates)) {
    const cleanKey = k.trim().slice(0, BLUEPRINT_LIMITS.SHORT_OPTION_MAX);
    const num = Number(v);
    if (!cleanKey || !Number.isFinite(num) || num < 0) continue;
    names.push(cleanKey);
    values.push(Math.min(MAX_FIRESTORE_NUMBER, num));
    if (names.length >= BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX) break;
  }
  return { categoryEstimateNames: names, categoryEstimateValues: values };
}

function deserializeCategoryEstimates(raw: Record<string, unknown>): Record<string, number> {
  const names = Array.isArray(raw.categoryEstimateNames) ? raw.categoryEstimateNames : [];
  const values = Array.isArray(raw.categoryEstimateValues) ? raw.categoryEstimateValues : [];
  const result: Record<string, number> = {};
  const len = Math.min(names.length, values.length);
  for (let i = 0; i < len; i += 1) {
    const k = typeof names[i] === 'string' ? names[i].trim() : '';
    const v = Number(values[i]);
    if (k && Number.isFinite(v) && v >= 0) {
      result[k] = v;
    }
  }
  return result;
}

function serializeDraftItemArrays(entries: QuestionnaireItemEntry[] | undefined): Record<string, unknown> {
  const safe = Array.isArray(entries) ? entries.slice(0, BLUEPRINT_LIMITS.DRAFT_ITEMS_LIST_MAX) : [];
  return {
    itemDraftIds: safe.map((e, i) => clampString(e.id || `d_${i + 1}`, BLUEPRINT_LIMITS.ID_MAX)),
    itemDraftNames: safe.map((e) => clampString(e.name, BLUEPRINT_LIMITS.ITEM_NAME_MAX, 'Item')),
    itemDraftCategories: safe.map((e) => clampString(e.category, BLUEPRINT_LIMITS.GROUP_NAME_MAX, 'Outros')),
    itemDraftUnits: safe.map((e) => clampString(e.unit, BLUEPRINT_LIMITS.UNIT_MAX, 'un')),
    itemDraftQuantities: safe.map((e) => nonNegativeNumber(e.quantity, 1)),
    itemDraftCurrentPrices: safe.map((e) =>
      typeof e.currentPrice === 'number' && Number.isFinite(e.currentPrice) && e.currentPrice >= 0
        ? nonNegativeNumber(e.currentPrice, 0)
        : -1
    ),
    itemDraftOldPrices: safe.map((e) =>
      typeof e.oldPrice === 'number' && Number.isFinite(e.oldPrice) && e.oldPrice >= 0
        ? nonNegativeNumber(e.oldPrice, 0)
        : -1
    ),
    itemDraftSuppliers: safe.map((e) => clampString(e.supplierName || '', BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX)),
    itemDraftMajorDrivers: safe.map((e) => Boolean(e.isMajorDriver)),
    itemDraftSharePercents: safe.map((e) =>
      typeof e.approximateSharePercent === 'number' &&
      Number.isFinite(e.approximateSharePercent) &&
      e.approximateSharePercent >= 0
        ? boundedNumber(e.approximateSharePercent, 0, 100, 0)
        : -1
    ),
  };
}

function deserializeDraftItemArrays(raw: Record<string, unknown>): QuestionnaireItemEntry[] {
  const names = Array.isArray(raw.itemDraftNames) ? raw.itemDraftNames : [];
  const ids = Array.isArray(raw.itemDraftIds) ? raw.itemDraftIds : [];
  const cats = Array.isArray(raw.itemDraftCategories) ? raw.itemDraftCategories : [];
  const units = Array.isArray(raw.itemDraftUnits) ? raw.itemDraftUnits : [];
  const qtys = Array.isArray(raw.itemDraftQuantities) ? raw.itemDraftQuantities : [];
  const currs = Array.isArray(raw.itemDraftCurrentPrices) ? raw.itemDraftCurrentPrices : [];
  const olds = Array.isArray(raw.itemDraftOldPrices) ? raw.itemDraftOldPrices : [];
  const suppliers = Array.isArray(raw.itemDraftSuppliers) ? raw.itemDraftSuppliers : [];
  const majors = Array.isArray(raw.itemDraftMajorDrivers) ? raw.itemDraftMajorDrivers : [];
  const shares = Array.isArray(raw.itemDraftSharePercents) ? raw.itemDraftSharePercents : [];

  const result: QuestionnaireItemEntry[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const name = typeof names[i] === 'string' ? names[i].trim() : '';
    if (!name) continue;
    const curr = Number(currs[i]);
    const old = Number(olds[i]);
    const share = Number(shares[i]);
    const supplier = typeof suppliers[i] === 'string' ? suppliers[i].trim() : '';
    result.push({
      id: typeof ids[i] === 'string' && ids[i] ? String(ids[i]) : `d_${i + 1}`,
      name,
      category: typeof cats[i] === 'string' && cats[i] ? String(cats[i]) : 'Outros',
      unit: typeof units[i] === 'string' && units[i] ? String(units[i]) : 'un',
      quantity: Number.isFinite(Number(qtys[i])) ? Math.max(0.01, Number(qtys[i])) : 1,
      currentPrice: Number.isFinite(curr) && curr >= 0 ? curr : null,
      oldPrice: Number.isFinite(old) && old >= 0 ? old : null,
      ...(supplier ? { supplierName: supplier } : {}),
      isMajorDriver: Boolean(majors[i]),
      approximateSharePercent: Number.isFinite(share) && share >= 0 ? share : null,
    });
  }
  return result;
}

export function serializeQuestionnaireDataForFirestore(
  qd: QuestionnaireDataPayload
): Record<string, unknown> {
  const mode = sanitizeProfileMode(qd.mode) || 'pessoal';
  const out: Record<string, unknown> = {
    mode,
    version: clampString(qd.version || '2.0.0', BLUEPRINT_LIMITS.VERSION_MAX, '2.0.0'),
    updatedAt: clampString(qd.updatedAt || new Date().toISOString(), BLUEPRINT_LIMITS.VERSION_MAX),
  };
  if (typeof qd.completedAt === 'string' && qd.completedAt.trim()) {
    out.completedAt = clampString(qd.completedAt, BLUEPRINT_LIMITS.VERSION_MAX);
  }
  if (typeof qd.currentStep === 'number' && Number.isFinite(qd.currentStep)) {
    out.currentStep = Math.round(boundedNumber(qd.currentStep, 1, 5, 1));
  }

  if (qd.pessoal) {
    const a = qd.pessoal;
    const pMap: Record<string, unknown> = {
      membersCount: clampMembersCount(a.membersCount),
      contributorsCount: Math.round(boundedNumber(a.contributorsCount, 0, 50, 0)),
      dependentsCount: Math.round(boundedNumber(a.dependentsCount, 0, 50, 0)),
      primaryIncomeComposition: clampString(a.primaryIncomeComposition, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      unknownCurrentIncome: Boolean(a.unknownCurrentIncome),
      unknownIncomeOneYearAgo: Boolean(a.unknownIncomeOneYearAgo),
      incomePredictability: clampString(a.incomePredictability, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      incomeTrend12M: clampString(a.incomeTrend12M, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      incomeEarnersCount: Math.round(boundedNumber(a.incomeEarnersCount, 0, 50, 0)),
      surplusFrequency: sanitizeSurplusFrequency(a.surplusFrequency) || 'nao_sei',
      shortfallBehavior: clampString(a.shortfallBehavior, 160),
      selectedExpenseCategories: sanitizeStringArray(
        a.selectedExpenseCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      ...serializeCategoryEstimates(a.categoryEstimates),
      expenseStability: clampString(a.expenseStability, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      selectedRegularProducts: sanitizeStringArray(
        a.selectedRegularProducts,
        BLUEPRINT_LIMITS.DRAFT_ITEMS_LIST_MAX,
        BLUEPRINT_LIMITS.ITEM_NAME_MAX
      ),
      shoppingFrequency: clampString(a.shoppingFrequency, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      knowsOldPrices: clampString(a.knowsOldPrices, 60),
      majorBudgetDrivers: sanitizeStringArray(
        a.majorBudgetDrivers,
        BLUEPRINT_LIMITS.DRAFT_ITEMS_LIST_MAX,
        BLUEPRINT_LIMITS.ITEM_NAME_MAX
      ),
      ...serializeDraftItemArrays(a.itemEntries),
      basketSetupChoice: a.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareIncomeVsInflation: Boolean(a.compareIncomeVsInflation),
      trackMonthlyBudgetImpact: Boolean(a.trackMonthlyBudgetImpact),
    };
    if (typeof a.currentMonthlyIncome === 'number' && Number.isFinite(a.currentMonthlyIncome)) {
      pMap.currentMonthlyIncome = nonNegativeNumber(a.currentMonthlyIncome, 0);
    }
    if (typeof a.incomeOneYearAgo === 'number' && Number.isFinite(a.incomeOneYearAgo)) {
      pMap.incomeOneYearAgo = nonNegativeNumber(a.incomeOneYearAgo, 0);
    }
    if (typeof a.reportedMonthlySurplus === 'number' && Number.isFinite(a.reportedMonthlySurplus)) {
      pMap.reportedMonthlySurplus = nonNegativeNumber(a.reportedMonthlySurplus, 0);
    }
    if (
      typeof a.estimatedMonthlyExpenses === 'number' &&
      Number.isFinite(a.estimatedMonthlyExpenses)
    ) {
      pMap.estimatedMonthlyExpenses = nonNegativeNumber(a.estimatedMonthlyExpenses, 0);
    }
    out.pessoal = pMap;
  }

  if (qd.negocio) {
    const a = qd.negocio;
    const nMap: Record<string, unknown> = {
      businessName: clampString(a.businessName, BLUEPRINT_LIMITS.PROFILE_NAME_MAX),
      businessSegment: clampString(a.businessSegment, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      businessActivityDescription: clampString(
        a.businessActivityDescription,
        BLUEPRINT_LIMITS.ACTIVITY_DESC_MAX
      ),
      businessSize: clampString(a.businessSize, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      workersCount: Math.round(boundedNumber(a.workersCount, 1, 500, 1)),
      operatingTenure: clampString(a.operatingTenure, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      unknownCurrentRevenue: Boolean(a.unknownCurrentRevenue),
      unknownRevenueOneYearAgo: Boolean(a.unknownRevenueOneYearAgo),
      revenuePattern: clampString(a.revenuePattern, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      revenueTrend12M: clampString(a.revenueTrend12M, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      primaryRevenueSource: clampString(a.primaryRevenueSource, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      surplusFrequency: sanitizeSurplusFrequency(a.surplusFrequency) || 'nao_sei',
      shortfallReason: clampString(a.shortfallReason, 160),
      selectedCostCategories: sanitizeStringArray(
        a.selectedCostCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      ...serializeCategoryEstimates(a.categoryEstimates),
      fixedCostCategories: sanitizeStringArray(
        a.fixedCostCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      variableCostCategories: sanitizeStringArray(
        a.variableCostCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      operationalCostsIncreased12M: clampString(a.operationalCostsIncreased12M, 60),
      operationalCostIncreaseAmount: clampString(
        a.operationalCostIncreaseAmount,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      knowsOldPrices: clampString(a.knowsOldPrices, 60),
      buysFromSameSuppliers: clampString(a.buysFromSameSuppliers, 60),
      wantsToRegisterSuppliers: Boolean(a.wantsToRegisterSuppliers),
      suppliers: sanitizeStringArray(
        a.suppliers,
        BLUEPRINT_LIMITS.SUPPLIERS_LIST_MAX,
        BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX
      ),
      purchaseFrequency: clampString(a.purchaseFrequency, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      ...serializeDraftItemArrays(a.itemEntries),
      basketSetupChoice: a.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareCostsVsRevenue: Boolean(a.compareCostsVsRevenue),
      trackCostDrivers: Boolean(a.trackCostDrivers),
    };
    if (typeof a.currentMonthlyRevenue === 'number' && Number.isFinite(a.currentMonthlyRevenue)) {
      nMap.currentMonthlyRevenue = nonNegativeNumber(a.currentMonthlyRevenue, 0);
    }
    if (typeof a.revenueOneYearAgo === 'number' && Number.isFinite(a.revenueOneYearAgo)) {
      nMap.revenueOneYearAgo = nonNegativeNumber(a.revenueOneYearAgo, 0);
    }
    if (
      typeof a.estimatedMonthlyOperatingSpend === 'number' &&
      Number.isFinite(a.estimatedMonthlyOperatingSpend)
    ) {
      nMap.estimatedMonthlyOperatingSpend = nonNegativeNumber(a.estimatedMonthlyOperatingSpend, 0);
    }
    if (typeof a.reportedMonthlySurplus === 'number' && Number.isFinite(a.reportedMonthlySurplus)) {
      nMap.reportedMonthlySurplus = nonNegativeNumber(a.reportedMonthlySurplus, 0);
    }
    out.negocio = nMap;
  }

  if (qd.estudante) {
    const a = qd.estudante;
    const eMap: Record<string, unknown> = {
      educationLevel: clampString(a.educationLevel, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      institutionType: clampString(a.institutionType, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      studyPeriod: clampString(a.studyPeriod, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      livingSituation: clampString(a.livingSituation, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      hasNoOwnIncome: Boolean(a.hasNoOwnIncome),
      incomeSources: sanitizeStringArray(
        a.incomeSources,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      incomeOneYearAgoStatus:
        a.incomeOneYearAgoStatus === 'informado' ||
        a.incomeOneYearAgoStatus === 'nao_possuia_renda'
          ? a.incomeOneYearAgoStatus
          : 'nao_sei',
      incomePattern: clampString(a.incomePattern, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      incomeTrend12M: clampString(a.incomeTrend12M, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      surplusFrequency: sanitizeSurplusFrequency(a.surplusFrequency) || 'nao_sei',
      selectedExpenseCategories: sanitizeStringArray(
        a.selectedExpenseCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      ...serializeCategoryEstimates(a.categoryEstimates),
      directPaidCategories: sanitizeStringArray(
        a.directPaidCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      hasRecurringExpenses: Boolean(a.hasRecurringExpenses),
      expensesIncreased12M: clampString(a.expensesIncreased12M, 60),
      selectedConsumptionCategories: sanitizeStringArray(
        a.selectedConsumptionCategories,
        BLUEPRINT_LIMITS.CATEGORIES_LIST_MAX,
        BLUEPRINT_LIMITS.SHORT_OPTION_MAX
      ),
      knowsOldPrices: clampString(a.knowsOldPrices, 60),
      majorBudgetDrivers: sanitizeStringArray(
        a.majorBudgetDrivers,
        BLUEPRINT_LIMITS.DRAFT_ITEMS_LIST_MAX,
        BLUEPRINT_LIMITS.ITEM_NAME_MAX
      ),
      purchaseFrequency: clampString(a.purchaseFrequency, BLUEPRINT_LIMITS.SHORT_OPTION_MAX),
      ...serializeDraftItemArrays(a.itemEntries),
      basketSetupChoice: a.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareIncomeVsInflation: Boolean(a.compareIncomeVsInflation),
      trackMonthlyBudgetImpact: Boolean(a.trackMonthlyBudgetImpact),
    };
    if (typeof a.currentMonthlyIncome === 'number' && Number.isFinite(a.currentMonthlyIncome)) {
      eMap.currentMonthlyIncome = nonNegativeNumber(a.currentMonthlyIncome, 0);
    }
    if (typeof a.incomeOneYearAgo === 'number' && Number.isFinite(a.incomeOneYearAgo)) {
      eMap.incomeOneYearAgo = nonNegativeNumber(a.incomeOneYearAgo, 0);
    }
    if (
      typeof a.estimatedMonthlyExpenses === 'number' &&
      Number.isFinite(a.estimatedMonthlyExpenses)
    ) {
      eMap.estimatedMonthlyExpenses = nonNegativeNumber(a.estimatedMonthlyExpenses, 0);
    }
    if (typeof a.reportedMonthlySurplus === 'number' && Number.isFinite(a.reportedMonthlySurplus)) {
      eMap.reportedMonthlySurplus = nonNegativeNumber(a.reportedMonthlySurplus, 0);
    }
    out.estudante = eMap;
  }

  return out;
}

export function deserializeQuestionnaireDataFromFirestore(
  raw: unknown
): QuestionnaireDataPayload | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const mode = sanitizeProfileMode(obj.mode);
  if (!mode) return undefined;

  const payload: QuestionnaireDataPayload = {
    mode,
    version: String(obj.version || '2.0.0'),
    updatedAt: String(obj.updatedAt || new Date().toISOString()),
    ...(typeof obj.completedAt === 'string' && obj.completedAt
      ? { completedAt: obj.completedAt }
      : {}),
    ...(typeof obj.currentStep === 'number' ? { currentStep: obj.currentStep } : {}),
  };

  if (obj.pessoal && typeof obj.pessoal === 'object') {
    const p = obj.pessoal as Record<string, unknown>;
    payload.pessoal = {
      membersCount: finiteNumber(p.membersCount, 1),
      contributorsCount: finiteNumber(p.contributorsCount, 1),
      dependentsCount: finiteNumber(p.dependentsCount, 0),
      primaryIncomeComposition: String(p.primaryIncomeComposition || 'Salário fixo'),
      currentMonthlyIncome:
        typeof p.currentMonthlyIncome === 'number' ? p.currentMonthlyIncome : null,
      unknownCurrentIncome: Boolean(p.unknownCurrentIncome),
      incomeOneYearAgo: typeof p.incomeOneYearAgo === 'number' ? p.incomeOneYearAgo : null,
      unknownIncomeOneYearAgo: Boolean(p.unknownIncomeOneYearAgo),
      incomePredictability: String(
        p.incomePredictability || 'Fixa'
      ) as PessoalQuestionnaireAnswers['incomePredictability'],
      incomeTrend12M: String(
        p.incomeTrend12M || 'Não sei informar'
      ) as PessoalQuestionnaireAnswers['incomeTrend12M'],
      incomeEarnersCount: finiteNumber(p.incomeEarnersCount, 1),
      surplusFrequency: sanitizeSurplusFrequency(p.surplusFrequency) || 'nao_sei',
      reportedMonthlySurplus:
        typeof p.reportedMonthlySurplus === 'number' ? p.reportedMonthlySurplus : null,
      shortfallBehavior: String(p.shortfallBehavior || ''),
      estimatedMonthlyExpenses:
        typeof p.estimatedMonthlyExpenses === 'number' ? p.estimatedMonthlyExpenses : null,
      selectedExpenseCategories: sanitizeStringArray(p.selectedExpenseCategories, 40, 120),
      categoryEstimates: deserializeCategoryEstimates(p),
      expenseStability: String(
        p.expenseStability || 'Variam pouco'
      ) as PessoalQuestionnaireAnswers['expenseStability'],
      selectedRegularProducts: sanitizeStringArray(p.selectedRegularProducts, 60, 200),
      shoppingFrequency: String(
        p.shoppingFrequency || 'Semanalmente'
      ) as PessoalQuestionnaireAnswers['shoppingFrequency'],
      itemEntries: deserializeDraftItemArrays(p),
      knowsOldPrices: String(p.knowsOldPrices || 'Não') as PessoalQuestionnaireAnswers['knowsOldPrices'],
      majorBudgetDrivers: sanitizeStringArray(p.majorBudgetDrivers, 60, 200),
      basketSetupChoice: p.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareIncomeVsInflation: Boolean(p.compareIncomeVsInflation),
      trackMonthlyBudgetImpact: Boolean(p.trackMonthlyBudgetImpact),
    };
  }

  if (obj.negocio && typeof obj.negocio === 'object') {
    const n = obj.negocio as Record<string, unknown>;
    payload.negocio = {
      businessName: String(n.businessName || ''),
      businessSegment: String(n.businessSegment || ''),
      businessActivityDescription: String(n.businessActivityDescription || ''),
      businessSize: String(
        n.businessSize || 'Não sei informar'
      ) as NegocioQuestionnaireAnswers['businessSize'],
      workersCount: finiteNumber(n.workersCount, 1),
      operatingTenure: String(
        n.operatingTenure || 'De 1 a 3 anos'
      ) as NegocioQuestionnaireAnswers['operatingTenure'],
      currentMonthlyRevenue:
        typeof n.currentMonthlyRevenue === 'number' ? n.currentMonthlyRevenue : null,
      unknownCurrentRevenue: Boolean(n.unknownCurrentRevenue),
      revenueOneYearAgo: typeof n.revenueOneYearAgo === 'number' ? n.revenueOneYearAgo : null,
      unknownRevenueOneYearAgo: Boolean(n.unknownRevenueOneYearAgo),
      revenuePattern: String(
        n.revenuePattern || 'Variável'
      ) as NegocioQuestionnaireAnswers['revenuePattern'],
      revenueTrend12M: String(
        n.revenueTrend12M || 'Não sei informar'
      ) as NegocioQuestionnaireAnswers['revenueTrend12M'],
      primaryRevenueSource: String(
        n.primaryRevenueSource || 'Venda de produtos'
      ) as NegocioQuestionnaireAnswers['primaryRevenueSource'],
      estimatedMonthlyOperatingSpend:
        typeof n.estimatedMonthlyOperatingSpend === 'number'
          ? n.estimatedMonthlyOperatingSpend
          : null,
      surplusFrequency: sanitizeSurplusFrequency(n.surplusFrequency) || 'nao_sei',
      reportedMonthlySurplus:
        typeof n.reportedMonthlySurplus === 'number' ? n.reportedMonthlySurplus : null,
      shortfallReason: String(n.shortfallReason || ''),
      selectedCostCategories: sanitizeStringArray(n.selectedCostCategories, 40, 120),
      categoryEstimates: deserializeCategoryEstimates(n),
      fixedCostCategories: sanitizeStringArray(n.fixedCostCategories, 40, 120),
      variableCostCategories: sanitizeStringArray(n.variableCostCategories, 40, 120),
      operationalCostsIncreased12M: String(
        n.operationalCostsIncreased12M || 'Não sei informar'
      ) as NegocioQuestionnaireAnswers['operationalCostsIncreased12M'],
      operationalCostIncreaseAmount: String(n.operationalCostIncreaseAmount || ''),
      itemEntries: deserializeDraftItemArrays(n),
      knowsOldPrices: String(n.knowsOldPrices || 'Não') as NegocioQuestionnaireAnswers['knowsOldPrices'],
      buysFromSameSuppliers: String(
        n.buysFromSameSuppliers || 'Sim'
      ) as NegocioQuestionnaireAnswers['buysFromSameSuppliers'],
      wantsToRegisterSuppliers: Boolean(n.wantsToRegisterSuppliers),
      suppliers: sanitizeStringArray(n.suppliers, 40, 160),
      purchaseFrequency: String(
        n.purchaseFrequency || 'Semanalmente'
      ) as NegocioQuestionnaireAnswers['purchaseFrequency'],
      basketSetupChoice: n.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareCostsVsRevenue: Boolean(n.compareCostsVsRevenue),
      trackCostDrivers: Boolean(n.trackCostDrivers),
    };
  }

  if (obj.estudante && typeof obj.estudante === 'object') {
    const e = obj.estudante as Record<string, unknown>;
    payload.estudante = {
      educationLevel: String(
        e.educationLevel || 'Ensino Superior'
      ) as EstudanteQuestionnaireAnswers['educationLevel'],
      institutionType: String(
        e.institutionType || 'Pública'
      ) as EstudanteQuestionnaireAnswers['institutionType'],
      studyPeriod: String(e.studyPeriod || 'Noturno') as EstudanteQuestionnaireAnswers['studyPeriod'],
      livingSituation: String(
        e.livingSituation || 'Com pais ou responsáveis'
      ) as EstudanteQuestionnaireAnswers['livingSituation'],
      hasNoOwnIncome: Boolean(e.hasNoOwnIncome),
      currentMonthlyIncome:
        typeof e.currentMonthlyIncome === 'number' ? e.currentMonthlyIncome : null,
      incomeSources: sanitizeStringArray(e.incomeSources, 40, 120),
      incomeOneYearAgo: typeof e.incomeOneYearAgo === 'number' ? e.incomeOneYearAgo : null,
      incomeOneYearAgoStatus: (e.incomeOneYearAgoStatus === 'informado' ||
      e.incomeOneYearAgoStatus === 'nao_possuia_renda'
        ? e.incomeOneYearAgoStatus
        : 'nao_sei') as EstudanteQuestionnaireAnswers['incomeOneYearAgoStatus'],
      incomePattern: String(
        e.incomePattern || 'Variável'
      ) as EstudanteQuestionnaireAnswers['incomePattern'],
      incomeTrend12M: String(
        e.incomeTrend12M || 'Não sei informar'
      ) as EstudanteQuestionnaireAnswers['incomeTrend12M'],
      estimatedMonthlyExpenses:
        typeof e.estimatedMonthlyExpenses === 'number' ? e.estimatedMonthlyExpenses : null,
      surplusFrequency: sanitizeSurplusFrequency(e.surplusFrequency) || 'nao_sei',
      reportedMonthlySurplus:
        typeof e.reportedMonthlySurplus === 'number' ? e.reportedMonthlySurplus : null,
      selectedExpenseCategories: sanitizeStringArray(e.selectedExpenseCategories, 40, 120),
      categoryEstimates: deserializeCategoryEstimates(e),
      directPaidCategories: sanitizeStringArray(e.directPaidCategories, 40, 120),
      hasRecurringExpenses: Boolean(e.hasRecurringExpenses),
      expensesIncreased12M: String(
        e.expensesIncreased12M || 'Não sei informar'
      ) as EstudanteQuestionnaireAnswers['expensesIncreased12M'],
      selectedConsumptionCategories: sanitizeStringArray(
        e.selectedConsumptionCategories,
        40,
        120
      ),
      itemEntries: deserializeDraftItemArrays(e),
      knowsOldPrices: String(
        e.knowsOldPrices || 'Não'
      ) as EstudanteQuestionnaireAnswers['knowsOldPrices'],
      majorBudgetDrivers: sanitizeStringArray(e.majorBudgetDrivers, 60, 200),
      purchaseFrequency: String(
        e.purchaseFrequency || 'Mensalmente'
      ) as EstudanteQuestionnaireAnswers['purchaseFrequency'],
      basketSetupChoice: e.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareIncomeVsInflation: Boolean(e.compareIncomeVsInflation),
      trackMonthlyBudgetImpact: Boolean(e.trackMonthlyBudgetImpact),
    };
  }

  return payload;
}

export function buildProfileWritePayload(
  profile: FamilyProfile,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const id = sanitizeFirestoreId(profile.id, 'prof');
  const base: Record<string, unknown> = {
    name: clampString(profile.name, BLUEPRINT_LIMITS.PROFILE_NAME_MAX, 'Meu Orçamento Familiar'),
    membersCount: clampMembersCount(profile.membersCount),
    referenceRegion: clampString(profile.referenceRegion, BLUEPRINT_LIMITS.REGION_MAX, 'Brasil'),
    currency: clampString(profile.currency, BLUEPRINT_LIMITS.CURRENCY_MAX, 'BRL'),
    updatedAt: serverTimestamp(),
  };

  const mode = sanitizeProfileMode(profile.profileMode);
  if (mode) {
    base.profileMode = mode;
  }
  const onboardingStatus = sanitizeOnboardingStatus(profile.onboardingStatus);
  if (onboardingStatus) {
    base.onboardingStatus = onboardingStatus;
  }
  if (typeof profile.onboardingStep === 'number' && Number.isFinite(profile.onboardingStep)) {
    base.onboardingStep = Math.round(boundedNumber(profile.onboardingStep, 1, 5, 1));
  }
  if (typeof profile.onboardingCompletedAt === 'string' && profile.onboardingCompletedAt.trim()) {
    base.onboardingCompletedAt = clampString(
      profile.onboardingCompletedAt,
      BLUEPRINT_LIMITS.VERSION_MAX
    );
  }
  if (typeof profile.questionnaireVersion === 'string' && profile.questionnaireVersion.trim()) {
    base.questionnaireVersion = clampString(
      profile.questionnaireVersion,
      BLUEPRINT_LIMITS.VERSION_MAX
    );
  }
  if (
    typeof profile.priceAlertThresholdPercent === 'number' &&
    Number.isFinite(profile.priceAlertThresholdPercent)
  ) {
    base.priceAlertThresholdPercent = boundedNumber(
      profile.priceAlertThresholdPercent,
      0.1,
      500,
      10
    );
  }
  if (typeof profile.hasNoOwnIncome === 'boolean') {
    base.hasNoOwnIncome = profile.hasNoOwnIncome;
  }
  if (
    typeof profile.reportedMonthlySurplus === 'number' &&
    Number.isFinite(profile.reportedMonthlySurplus)
  ) {
    base.reportedMonthlySurplus = nonNegativeNumber(profile.reportedMonthlySurplus, 0);
  }
  const surplusFreq = sanitizeSurplusFrequency(profile.surplusFrequency);
  if (surplusFreq) {
    base.surplusFrequency = surplusFreq;
  }
  if (
    typeof profile.estimatedMonthlyExpenses === 'number' &&
    Number.isFinite(profile.estimatedMonthlyExpenses)
  ) {
    base.estimatedMonthlyExpenses = nonNegativeNumber(profile.estimatedMonthlyExpenses, 0);
  }
  if (Array.isArray(profile.suppliers) && profile.suppliers.length > 0) {
    base.suppliers = sanitizeStringArray(
      profile.suppliers,
      BLUEPRINT_LIMITS.SUPPLIERS_LIST_MAX,
      BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX
    );
  }
  if (profile.dashboardPreferences && typeof profile.dashboardPreferences === 'object') {
    const dp: DashboardPreferences = profile.dashboardPreferences;
    const prefPayload: Record<string, unknown> = {
      basketSetupChoice: dp.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
      compareIncomeVsInflation: Boolean(dp.compareIncomeVsInflation),
      trackMonthlyBudgetImpact: Boolean(dp.trackMonthlyBudgetImpact),
    };
    if (typeof dp.trackCostDrivers === 'boolean') {
      prefPayload.trackCostDrivers = dp.trackCostDrivers;
    }
    base.dashboardPreferences = prefPayload;
  }
  if (profile.questionnaireData && typeof profile.questionnaireData === 'object') {
    base.questionnaireData = serializeQuestionnaireDataForFirestore(profile.questionnaireData);
  }

  if (isCreate) {
    return {
      id,
      userId,
      ...base,
      isDemo: false,
      createdAt: serverTimestamp(),
    };
  }
  return base;
}

export function buildMonthlyClosureWritePayload(
  closure: MonthlyClosure,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const closureId = sanitizeFirestoreId(
    closure.id || `cls_${closure.profileId}_${closure.monthKey}`,
    'cls'
  );
  const profileId = sanitizeFirestoreId(closure.profileId, 'prof');
  const rawMonthKey = String(closure.monthKey || '').trim().slice(0, 7);
  const monthKey = /^\d{4}-\d{2}$/.test(rawMonthKey)
    ? rawMonthKey
    : getTodayIsoDate().slice(0, 7);

  const mutable: Record<string, unknown> = {
    monthLabel: clampString(closure.monthLabel || monthKey, BLUEPRINT_LIMITS.CLOSURE_LABEL_MAX, monthKey),
    totalMonthlySpend: nonNegativeNumber(closure.totalMonthlySpend, 0),
    comparableBaseCost: nonNegativeNumber(closure.comparableBaseCost, 0),
    ipcaCasaPercent: boundedNumber(closure.ipcaCasaPercent, -100, 100000, 0),
    ipcaOficialPercent: boundedNumber(closure.ipcaOficialPercent, -100, 100000, 0),
    spreadPP: boundedNumber(closure.spreadPP, -100000, 100000, 0),
    itemsCount: Math.round(boundedNumber(closure.itemsCount, 0, 10000, 0)),
    eligibleItemsCount: Math.round(boundedNumber(closure.eligibleItemsCount, 0, 10000, 0)),
    closedAt: clampString(
      extractIsoDatePrefix(closure.closedAt) || getTodayIsoDate(),
      BLUEPRINT_LIMITS.DATE_MAX
    ),
    updatedAt: serverTimestamp(),
  };

  const mode = sanitizeProfileMode(closure.profileMode);
  if (mode) mutable.profileMode = mode;
  if (typeof closure.monthlyIncome === 'number' && Number.isFinite(closure.monthlyIncome)) {
    mutable.monthlyIncome = nonNegativeNumber(closure.monthlyIncome, 0);
  }
  if (typeof closure.monthlyBalance === 'number' && Number.isFinite(closure.monthlyBalance)) {
    mutable.monthlyBalance = boundedNumber(
      closure.monthlyBalance,
      MIN_FIRESTORE_SAVINGS,
      MAX_FIRESTORE_NUMBER,
      0
    );
  }
  if (typeof closure.topCategory === 'string') {
    mutable.topCategory = clampString(closure.topCategory, BLUEPRINT_LIMITS.GROUP_NAME_MAX);
  }
  if (typeof closure.topDriverName === 'string') {
    mutable.topDriverName = clampString(closure.topDriverName, BLUEPRINT_LIMITS.ITEM_NAME_MAX);
  }
  if (
    typeof closure.topDriverChangePercent === 'number' &&
    Number.isFinite(closure.topDriverChangePercent)
  ) {
    mutable.topDriverChangePercent = boundedNumber(closure.topDriverChangePercent, -100, 100000, 0);
  }
  if (typeof closure.priceEffectReais === 'number' && Number.isFinite(closure.priceEffectReais)) {
    mutable.priceEffectReais = boundedNumber(
      closure.priceEffectReais,
      MIN_FIRESTORE_SAVINGS,
      MAX_FIRESTORE_NUMBER,
      0
    );
  }
  if (
    typeof closure.quantityEffectReais === 'number' &&
    Number.isFinite(closure.quantityEffectReais)
  ) {
    mutable.quantityEffectReais = boundedNumber(
      closure.quantityEffectReais,
      MIN_FIRESTORE_SAVINGS,
      MAX_FIRESTORE_NUMBER,
      0
    );
  }
  if (typeof closure.mixEffectReais === 'number' && Number.isFinite(closure.mixEffectReais)) {
    mutable.mixEffectReais = boundedNumber(
      closure.mixEffectReais,
      MIN_FIRESTORE_SAVINGS,
      MAX_FIRESTORE_NUMBER,
      0
    );
  }
  if (
    closure.ibgeSourceMode === 'live' ||
    closure.ibgeSourceMode === 'cached_live' ||
    closure.ibgeSourceMode === 'contingency'
  ) {
    mutable.ibgeSourceMode = closure.ibgeSourceMode;
  }
  if (typeof closure.ibgeReferenceMonth === 'string') {
    mutable.ibgeReferenceMonth = clampString(closure.ibgeReferenceMonth, BLUEPRINT_LIMITS.DATE_MAX);
  }
  const origin = sanitizeCloudDataOrigin(closure.dataOrigin);
  if (origin) mutable.dataOrigin = origin;
  if (typeof closure.notes === 'string') {
    mutable.notes = clampString(closure.notes, BLUEPRINT_LIMITS.PRICE_NOTES_MAX);
  }

  if (isCreate) {
    return {
      id: closureId,
      userId,
      profileId,
      monthKey,
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

export function buildBasketItemWritePayload(
  item: BasketItem,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const id = sanitizeFirestoreId(item.id, 'item');
  const profileId = sanitizeFirestoreId(item.profileId, 'prof');

  const mutable: Record<string, unknown> = {
    name: clampString(item.name, BLUEPRINT_LIMITS.ITEM_NAME_MAX, 'Item sem nome'),
    group: clampString(item.group, BLUEPRINT_LIMITS.GROUP_NAME_MAX, 'Alimentação e bebidas'),
    classification: sanitizeClassification(item.classification),
    monthlySpend: nonNegativeNumber(item.monthlySpend, 0),
    oldPrice: nonNegativeNumber(item.oldPrice, 0),
    currentPrice: nonNegativeNumber(item.currentPrice, 0),
    oldPriceDate: clampString(item.oldPriceDate || '', BLUEPRINT_LIMITS.DATE_MAX),
    currentPriceDate: clampString(item.currentPriceDate || '', BLUEPRINT_LIMITS.DATE_MAX),
    unit: clampString(item.unit, BLUEPRINT_LIMITS.UNIT_MAX, 'unidade'),
    active: item.active !== false,
    isArchived: Boolean(item.isArchived),
    updatedAt: serverTimestamp(),
  };

  const itemMode = sanitizeProfileMode(item.profileMode);
  if (itemMode) mutable.profileMode = itemMode;
  if (typeof item.brand === 'string' && item.brand.trim()) {
    mutable.brand = clampString(item.brand, BLUEPRINT_LIMITS.BRAND_MAX);
  }
  if (typeof item.description === 'string') {
    mutable.description = item.description.trim().slice(0, BLUEPRINT_LIMITS.ITEM_DESC_MAX);
  }
  if (typeof item.subcategory === 'string') {
    mutable.subcategory = item.subcategory.trim().slice(0, BLUEPRINT_LIMITS.SUBCATEGORY_MAX);
  }
  if (typeof item.quantity === 'number' && Number.isFinite(item.quantity)) {
    mutable.quantity = nonNegativeNumber(item.quantity, 0);
  }
  if (typeof item.baseQuantity === 'number' && Number.isFinite(item.baseQuantity)) {
    mutable.baseQuantity = nonNegativeNumber(item.baseQuantity, 0);
  }
  if (typeof item.packageSize === 'number' && Number.isFinite(item.packageSize)) {
    mutable.packageSize = nonNegativeNumber(item.packageSize, 0);
  }
  if (typeof item.packageUnit === 'string') {
    mutable.packageUnit = item.packageUnit.trim().slice(0, BLUEPRINT_LIMITS.UNIT_MAX);
  }
  const freq = sanitizeConsumptionFrequency(item.consumptionFrequency);
  if (freq) mutable.consumptionFrequency = freq;
  if (typeof item.frequencyDays === 'number' && Number.isFinite(item.frequencyDays)) {
    mutable.frequencyDays = boundedNumber(item.frequencyDays, 1, 3650, 30);
  }
  const nature = sanitizeExpenseNature(item.expenseNature);
  if (nature) mutable.expenseNature = nature;
  const recurrence = sanitizeRecurrenceType(item.recurrenceType);
  if (recurrence) mutable.recurrenceType = recurrence;
  const accType = sanitizeAccountingType(item.accountingType);
  if (accType) mutable.accountingType = accType;
  if (typeof item.supplierName === 'string' && item.supplierName.trim()) {
    mutable.supplierName = clampString(item.supplierName, BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX);
  }
  if (typeof item.paidDirectly === 'boolean') {
    mutable.paidDirectly = item.paidDirectly;
  }
  if (typeof item.comparabilityBroken === 'boolean') {
    mutable.comparabilityBroken = item.comparabilityBroken;
  }
  if (typeof item.comparabilityReason === 'string') {
    mutable.comparabilityReason = item.comparabilityReason
      .trim()
      .slice(0, BLUEPRINT_LIMITS.REASON_MAX);
  }
  const origin = sanitizeCloudDataOrigin(item.dataOrigin);
  if (origin) mutable.dataOrigin = origin;
  if (item.detailLevel === 'detailed_product' || item.detailLevel === 'general_purchase') {
    mutable.detailLevel = item.detailLevel;
  }
  const validDivisions: EstablishmentDivisionId[] = [
    'supermercado_alimentacao',
    'farmacia_saude',
    'transporte_combustivel',
    'moradia_utilidades',
    'vestuario',
    'educacao',
    'alimentacao_fora_casa',
    'lazer_entretenimento',
    'outros_consumos',
    'lazer_outros',
    'nao_identificado',
  ];
  if (item.establishmentDivision && validDivisions.includes(item.establishmentDivision)) {
    mutable.establishmentDivision = item.establishmentDivision;
  }
  if (typeof item.productCategory === 'string' && item.productCategory.trim()) {
    mutable.productCategory = item.productCategory.trim().slice(0, 120);
  }
  if (typeof item.canonicalProductKey === 'string' && item.canonicalProductKey.trim()) {
    mutable.canonicalProductKey = item.canonicalProductKey.trim().slice(0, 120);
  }
  if (typeof item.canonicalProductLabel === 'string' && item.canonicalProductLabel.trim()) {
    mutable.canonicalProductLabel = item.canonicalProductLabel.trim().slice(0, 160);
  }
  if (typeof item.originalReceiptName === 'string' && item.originalReceiptName.trim()) {
    mutable.originalReceiptName = item.originalReceiptName.trim().slice(0, 200);
  }
  if (typeof item.productVariant === 'string' && item.productVariant.trim()) {
    mutable.productVariant = item.productVariant.trim().slice(0, 80);
  }
  if (typeof item.lastPromotionFlag === 'boolean') {
    mutable.lastPromotionFlag = item.lastPromotionFlag;
  }
  if (
    typeof item.lastDiscountAmount === 'number' &&
    Number.isFinite(item.lastDiscountAmount) &&
    item.lastDiscountAmount >= 0
  ) {
    mutable.lastDiscountAmount = nonNegativeNumber(item.lastDiscountAmount, 0);
  }
  if (typeof item.establishmentCnpj === 'string' && item.establishmentCnpj.trim()) {
    mutable.establishmentCnpj = item.establishmentCnpj.trim().slice(0, 24);
  }
  if (
    item.classificationConfidence === 'alta' ||
    item.classificationConfidence === 'media' ||
    item.classificationConfidence === 'baixa'
  ) {
    mutable.classificationConfidence = item.classificationConfidence;
  }
  const validSources: ClassificationSource[] = [
    'user_learned',
    'brasilapi_cnae',
    'local_rules',
    'ai_context',
    'manual',
    'unclassified',
  ];
  if (item.classificationSource && validSources.includes(item.classificationSource)) {
    mutable.classificationSource = item.classificationSource;
  }
  if (typeof item.classificationConfirmed === 'boolean') {
    mutable.classificationConfirmed = item.classificationConfirmed;
  }
  if (typeof item.externalTransactionId === 'string' && item.externalTransactionId.trim()) {
    mutable.externalTransactionId = item.externalTransactionId.trim().slice(0, 128);
  }
  if (
    typeof item.installmentCurrent === 'number' &&
    Number.isFinite(item.installmentCurrent) &&
    item.installmentCurrent >= 1
  ) {
    mutable.installmentCurrent = Math.min(240, Math.round(item.installmentCurrent));
  }
  if (
    typeof item.installmentTotal === 'number' &&
    Number.isFinite(item.installmentTotal) &&
    item.installmentTotal >= 1
  ) {
    mutable.installmentTotal = Math.min(240, Math.round(item.installmentTotal));
  }
  if (Array.isArray(item.linkedDocumentIds) && item.linkedDocumentIds.length > 0) {
    mutable.linkedDocumentIds = sanitizeStringArray(item.linkedDocumentIds, 10, 128);
  }
  if (typeof item.reconciledByDocId === 'string') {
    mutable.reconciledByDocId = item.reconciledByDocId.trim().slice(0, 128);
  }
  if (item.reconciliationAudit && typeof item.reconciliationAudit === 'object') {
    const a = item.reconciliationAudit;
    const tier =
      a.confidenceTier === 'muito_alta' || a.confidenceTier === 'media' || a.confidenceTier === 'baixa'
        ? a.confidenceTier
        : 'media';
    const auditMap: Record<string, unknown> = {
      reconciledAt: clampString(a.reconciledAt || new Date().toISOString(), 40),
      reconciledByDocId: clampString(a.reconciledByDocId || 'doc', 128, 'doc'),
      score: boundedNumber(a.score, 0, 100, 80),
      confidenceTier: tier,
      reason: clampString(a.reason || '', 260),
      restorable: Boolean(a.restorable),
    };
    if (typeof a.replacedItemId === 'string' && a.replacedItemId.trim()) {
      auditMap.replacedItemId = a.replacedItemId.trim().slice(0, 128);
    }
    if (typeof a.replacedItemName === 'string' && a.replacedItemName.trim()) {
      auditMap.replacedItemName = a.replacedItemName.trim().slice(0, 160);
    }
    if (
      typeof a.replacedMonthlySpend === 'number' &&
      Number.isFinite(a.replacedMonthlySpend) &&
      a.replacedMonthlySpend >= 0
    ) {
      auditMap.replacedMonthlySpend = nonNegativeNumber(a.replacedMonthlySpend, 0);
    }
    mutable.reconciliationAudit = auditMap;
  }
  if (typeof item.notes === 'string') {
    mutable.notes = item.notes.trim().slice(0, BLUEPRINT_LIMITS.NOTES_MAX);
  }

  if (isCreate) {
    return {
      id,
      userId,
      profileId,
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

export function buildPriceRecordWritePayload(
  record: {
    id?: string;
    profileId?: string;
    itemId: string;
    price: number;
    referenceDate: string;
    unit?: string;
    source?: string;
    origin?: string;
    region?: string;
    brand?: string;
    supplierName?: string;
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
  },
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const priceId = sanitizeFirestoreId(record.id, 'price');
  const itemId = sanitizeFirestoreId(record.itemId, 'item');

  const mutable: Record<string, unknown> = {
    price: nonNegativeNumber(record.price, 0),
    referenceDate: clampString(
      extractIsoDatePrefix(record.referenceDate) || getTodayIsoDate(),
      BLUEPRINT_LIMITS.DATE_MAX
    ),
    updatedAt: serverTimestamp(),
  };

  if (typeof record.unit === 'string') {
    mutable.unit = clampString(record.unit, BLUEPRINT_LIMITS.UNIT_MAX);
  }
  if (typeof record.source === 'string') {
    mutable.source = clampString(record.source, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
  }
  if (typeof record.origin === 'string') {
    mutable.origin = clampString(record.origin, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
  }
  if (typeof record.region === 'string') {
    mutable.region = clampString(record.region, BLUEPRINT_LIMITS.REGION_MAX);
  }
  if (typeof record.brand === 'string' && record.brand.trim()) {
    mutable.brand = clampString(record.brand, BLUEPRINT_LIMITS.BRAND_MAX);
  }
  if (typeof record.supplierName === 'string' && record.supplierName.trim()) {
    mutable.supplierName = clampString(record.supplierName, BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX);
  }
  if (typeof record.packageSize === 'number' && Number.isFinite(record.packageSize)) {
    mutable.packageSize = nonNegativeNumber(record.packageSize, 0);
  }
  if (typeof record.packageUnit === 'string') {
    mutable.packageUnit = clampString(record.packageUnit, BLUEPRINT_LIMITS.UNIT_MAX);
  }
  if (typeof record.sourceDocumentId === 'string' && record.sourceDocumentId.trim()) {
    mutable.sourceDocumentId = record.sourceDocumentId.trim().slice(0, 128);
  }
  if (typeof record.originalReceiptName === 'string' && record.originalReceiptName.trim()) {
    mutable.originalReceiptName = record.originalReceiptName.trim().slice(0, 200);
  }
  if (typeof record.quantity === 'number' && Number.isFinite(record.quantity) && record.quantity >= 0) {
    mutable.quantity = nonNegativeNumber(record.quantity, 0);
  }
  if (typeof record.totalPaid === 'number' && Number.isFinite(record.totalPaid) && record.totalPaid >= 0) {
    mutable.totalPaid = nonNegativeNumber(record.totalPaid, 0);
  }
  if (typeof record.isPromotion === 'boolean') {
    mutable.isPromotion = record.isPromotion;
  }
  if (
    typeof record.discountAmount === 'number' &&
    Number.isFinite(record.discountAmount) &&
    record.discountAmount >= 0
  ) {
    mutable.discountAmount = nonNegativeNumber(record.discountAmount, 0);
  }
  if (
    typeof record.regularUnitPrice === 'number' &&
    Number.isFinite(record.regularUnitPrice) &&
    record.regularUnitPrice >= 0
  ) {
    mutable.regularUnitPrice = nonNegativeNumber(record.regularUnitPrice, 0);
  }
  const dataOrigin = sanitizeCloudDataOrigin(record.dataOrigin);
  if (dataOrigin) mutable.dataOrigin = dataOrigin;
  if (typeof record.comparabilityBroken === 'boolean') {
    mutable.comparabilityBroken = record.comparabilityBroken;
  }
  if (typeof record.notes === 'string') {
    mutable.notes = clampString(record.notes, BLUEPRINT_LIMITS.PRICE_NOTES_MAX);
  }

  if (isCreate) {
    const createDoc: Record<string, unknown> = {
      id: priceId,
      userId,
      itemId,
      ...mutable,
      createdAt: serverTimestamp(),
    };
    if (typeof record.profileId === 'string' && record.profileId.trim()) {
      createDoc.profileId = sanitizeFirestoreId(record.profileId, 'prof');
    }
    return createDoc;
  }
  return mutable;
}

export function buildIncomeRecordWritePayload(
  record: {
    id?: string;
    profileId: string;
    profileMode?: ProfileMode;
    referenceDate: string;
    nominalIncome: number;
    source?: string;
    incomeRole?: IncomeRole;
    incomePredictability?: IncomePredictability;
    dataOrigin?: DataOrigin;
    notes?: string;
    grossIncome?: number;
    netIncome?: number;
    incomeType?: string;
    debtObligations?: number;
    financialApplications?: number;
    transfers?: number;
    availableReserve?: number;
    workingDaysPerMonth?: number;
  },
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const incomeId = sanitizeFirestoreId(record.id, 'inc');
  const profileId = sanitizeFirestoreId(record.profileId, 'prof');

  const mutable: Record<string, unknown> = {
    referenceDate: clampString(
      extractIsoDatePrefix(record.referenceDate) || getTodayIsoDate(),
      BLUEPRINT_LIMITS.DATE_MAX
    ),
    nominalIncome: nonNegativeNumber(record.nominalIncome, 0),
    updatedAt: serverTimestamp(),
  };

  const mode = sanitizeProfileMode(record.profileMode);
  if (mode) mutable.profileMode = mode;
  if (typeof record.source === 'string') {
    mutable.source = clampString(record.source, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
  }
  const role = sanitizeIncomeRole(record.incomeRole);
  if (role) mutable.incomeRole = role;
  const pred = sanitizeIncomePredictability(record.incomePredictability);
  if (pred) mutable.incomePredictability = pred;
  const incOrigin = sanitizeCloudDataOrigin(record.dataOrigin);
  if (incOrigin) mutable.dataOrigin = incOrigin;
  if (typeof record.notes === 'string') {
    mutable.notes = clampString(record.notes, BLUEPRINT_LIMITS.PRICE_NOTES_MAX);
  }
  if (typeof record.grossIncome === 'number' && Number.isFinite(record.grossIncome)) {
    mutable.grossIncome = nonNegativeNumber(record.grossIncome, 0);
  }
  if (typeof record.netIncome === 'number' && Number.isFinite(record.netIncome)) {
    mutable.netIncome = nonNegativeNumber(record.netIncome, 0);
  }
  if (typeof record.incomeType === 'string') {
    mutable.incomeType = clampString(record.incomeType, BLUEPRINT_LIMITS.INCOME_TYPE_MAX);
  }
  if (typeof record.debtObligations === 'number' && Number.isFinite(record.debtObligations)) {
    mutable.debtObligations = nonNegativeNumber(record.debtObligations, 0);
  }
  if (
    typeof record.financialApplications === 'number' &&
    Number.isFinite(record.financialApplications)
  ) {
    mutable.financialApplications = nonNegativeNumber(record.financialApplications, 0);
  }
  if (typeof record.transfers === 'number' && Number.isFinite(record.transfers)) {
    mutable.transfers = nonNegativeNumber(record.transfers, 0);
  }
  if (typeof record.availableReserve === 'number' && Number.isFinite(record.availableReserve)) {
    mutable.availableReserve = nonNegativeNumber(record.availableReserve, 0);
  }
  if (
    typeof record.workingDaysPerMonth === 'number' &&
    Number.isFinite(record.workingDaysPerMonth)
  ) {
    mutable.workingDaysPerMonth = boundedNumber(record.workingDaysPerMonth, 1, 31, 22);
  }

  if (isCreate) {
    return {
      id: incomeId,
      userId,
      profileId,
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

export function buildPlanAWritePayload(
  plan: SubstitutePlanA,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const strategyId = sanitizeFirestoreId(plan.id, 'sub');
  const profileId = sanitizeFirestoreId(plan.profileId, 'prof');

  const mutable: Record<string, unknown> = {
    title: clampString(plan.originalItemName, BLUEPRINT_LIMITS.STRATEGY_TITLE_MAX, 'Substituição'),
    description: clampString(plan.qualitativeTradeoff || '', BLUEPRINT_LIMITS.STRATEGY_TEXT_MAX),
    applied: Boolean(plan.applied),
    monthlySavings: boundedNumber(plan.monthlySavings, MIN_FIRESTORE_SAVINGS, MAX_FIRESTORE_NUMBER, 0),
    originalItemId: clampString(plan.originalItemId || '', BLUEPRINT_LIMITS.ID_MAX),
    originalItemName: clampString(plan.originalItemName, BLUEPRINT_LIMITS.ITEM_NAME_MAX),
    originalPrice: nonNegativeNumber(plan.originalPrice, 0),
    substituteName: clampString(plan.substituteName, BLUEPRINT_LIMITS.ITEM_NAME_MAX),
    substitutePrice: nonNegativeNumber(plan.substitutePrice, 0),
    qualitativeTradeoff: clampString(
      plan.qualitativeTradeoff || '',
      BLUEPRINT_LIMITS.STRATEGY_TEXT_MAX
    ),
    updatedAt: serverTimestamp(),
  };

  if (typeof plan.originalPackageSize === 'number' && Number.isFinite(plan.originalPackageSize)) {
    mutable.originalPackageSize = nonNegativeNumber(plan.originalPackageSize, 0);
  }
  if (typeof plan.originalPackageUnit === 'string') {
    mutable.originalPackageUnit = clampString(plan.originalPackageUnit, BLUEPRINT_LIMITS.UNIT_MAX);
  }
  if (
    typeof plan.substitutePackageSize === 'number' &&
    Number.isFinite(plan.substitutePackageSize)
  ) {
    mutable.substitutePackageSize = nonNegativeNumber(plan.substitutePackageSize, 0);
  }
  if (typeof plan.substitutePackageUnit === 'string') {
    mutable.substitutePackageUnit = clampString(
      plan.substitutePackageUnit,
      BLUEPRINT_LIMITS.UNIT_MAX
    );
  }
  if (typeof plan.monthlyQuantity === 'number' && Number.isFinite(plan.monthlyQuantity)) {
    mutable.monthlyQuantity = nonNegativeNumber(plan.monthlyQuantity, 0);
  }
  if (typeof plan.unit === 'string') {
    mutable.unit = clampString(plan.unit, BLUEPRINT_LIMITS.UNIT_MAX);
  }
  if (typeof plan.notes === 'string') {
    mutable.notes = clampString(plan.notes, BLUEPRINT_LIMITS.STRATEGY_TEXT_MAX);
  }
  const status = sanitizeStrategyStatus(plan.status);
  if (status) mutable.status = status;

  if (isCreate) {
    return {
      id: strategyId,
      userId,
      profileId,
      planType: 'PLAN_A',
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

export function buildPlanBWritePayload(
  plan: EfficiencyPlanB,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const strategyId = sanitizeFirestoreId(plan.id, 'eff');
  const profileId = sanitizeFirestoreId(plan.profileId, 'prof');

  const mutable: Record<string, unknown> = {
    title: clampString(plan.resourceName, BLUEPRINT_LIMITS.STRATEGY_TITLE_MAX, 'Eficiência'),
    applied: Boolean(plan.applied),
    monthlySavings: nonNegativeNumber(plan.estimatedMonthlySavings, 0),
    resourceName: clampString(plan.resourceName, BLUEPRINT_LIMITS.ITEM_NAME_MAX),
    unit: clampString(plan.unit, BLUEPRINT_LIMITS.UNIT_MAX, 'un'),
    tariffPerUnit: nonNegativeNumber(plan.tariffPerUnit, 0),
    currentConsumption: nonNegativeNumber(plan.currentConsumption, 0),
    targetConsumption: nonNegativeNumber(plan.targetConsumption, 0),
    currentSpend: nonNegativeNumber(plan.currentSpend, 0),
    progressPercent: boundedNumber(plan.progressPercent, 0, 100, 0),
    updatedAt: serverTimestamp(),
  };

  const cat = sanitizeResourceCategory(plan.resourceCategory);
  if (cat) mutable.resourceCategory = cat;
  if (typeof plan.fixedFee === 'number' && Number.isFinite(plan.fixedFee)) {
    mutable.fixedFee = nonNegativeNumber(plan.fixedFee, 0);
  }
  if (typeof plan.extraCharges === 'number' && Number.isFinite(plan.extraCharges)) {
    mutable.extraCharges = nonNegativeNumber(plan.extraCharges, 0);
  }
  if (typeof plan.tariffSource === 'string') {
    mutable.tariffSource = clampString(plan.tariffSource, BLUEPRINT_LIMITS.TARIFF_SOURCE_MAX);
  }
  if (typeof plan.tariffDate === 'string') {
    mutable.tariffDate = clampString(plan.tariffDate, BLUEPRINT_LIMITS.DATE_MAX);
  }
  if (typeof plan.tieredTariffNote === 'string') {
    mutable.tieredTariffNote = clampString(plan.tieredTariffNote, BLUEPRINT_LIMITS.REASON_MAX);
  }
  const status = sanitizeStrategyStatus(plan.status);
  if (status) mutable.status = status;
  if (typeof plan.notes === 'string') {
    mutable.notes = plan.notes.trim().slice(0, BLUEPRINT_LIMITS.STRATEGY_TEXT_MAX);
  }

  if (isCreate) {
    return {
      id: strategyId,
      userId,
      profileId,
      planType: 'PLAN_B',
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

export function buildPlanCWritePayload(
  plan: OpportunityPlanC,
  userId: string,
  isCreate: boolean
): Record<string, unknown> {
  const profileId = sanitizeFirestoreId(plan.profileId, 'prof');
  const strategyId = sanitizeFirestoreId(plan.id || `opp_${profileId}`, 'opp');

  const mutable: Record<string, unknown> = {
    title: 'Reserva de Oportunidade & Alocação',
    applied: true,
    monthlySavings: nonNegativeNumber(plan.monthlyInvestment, 0),
    monthlyInvestment: nonNegativeNumber(plan.monthlyInvestment, 0),
    nominalAnnualRate: boundedNumber(plan.nominalAnnualRate, 0, 10000, 0),
    expectedAnnualInflation: boundedNumber(plan.expectedAnnualInflation, 0, 10000, 0),
    realAnnualYield: boundedNumber(plan.realAnnualYield, -100, 10000, 0),
    projection12Months: nonNegativeNumber(plan.projection12Months, 0),
    projection24Months: nonNegativeNumber(plan.projection24Months, 0),
    projection36Months: nonNegativeNumber(plan.projection36Months, 0),
    useLinkedSavings: Boolean(plan.useLinkedSavings),
    updatedAt: serverTimestamp(),
  };

  if (typeof plan.initialCapital === 'number' && Number.isFinite(plan.initialCapital)) {
    mutable.initialCapital = nonNegativeNumber(plan.initialCapital, 0);
  }
  if (typeof plan.termMonths === 'number' && Number.isFinite(plan.termMonths)) {
    mutable.termMonths = boundedNumber(Math.round(plan.termMonths), 1, 600, 12);
  }
  const productType = sanitizeProductType(plan.productType);
  if (productType) mutable.productType = productType;
  const compoundingFrequency = sanitizeCompoundingFrequency(plan.compoundingFrequency);
  if (compoundingFrequency) mutable.compoundingFrequency = compoundingFrequency;
  const depositTiming = sanitizeDepositTiming(plan.depositTiming);
  if (depositTiming) mutable.depositTiming = depositTiming;
  const taxMode = sanitizeTaxMode(plan.taxMode);
  if (taxMode) mutable.taxMode = taxMode;
  if (typeof plan.manualTaxRate === 'number' && Number.isFinite(plan.manualTaxRate)) {
    mutable.manualTaxRate = boundedNumber(plan.manualTaxRate, 0, 100, 0);
  }
  if (typeof plan.adminFeeAnnual === 'number' && Number.isFinite(plan.adminFeeAnnual)) {
    mutable.adminFeeAnnual = boundedNumber(plan.adminFeeAnnual, 0, 100, 0);
  }
  if (typeof plan.custodyFeeAnnual === 'number' && Number.isFinite(plan.custodyFeeAnnual)) {
    mutable.custodyFeeAnnual = boundedNumber(plan.custodyFeeAnnual, 0, 100, 0);
  }
  const status = sanitizeStrategyStatus(plan.status);
  if (status) mutable.status = status;
  if (typeof plan.notes === 'string') {
    mutable.notes = plan.notes.trim().slice(0, BLUEPRINT_LIMITS.STRATEGY_TEXT_MAX);
  }

  if (isCreate) {
    return {
      id: strategyId,
      userId,
      profileId,
      planType: 'PLAN_C',
      ...mutable,
      createdAt: serverTimestamp(),
    };
  }
  return mutable;
}

async function commitInChunks(ops: Array<(batch: WriteBatch) => void>): Promise<void> {
  if (!db || ops.length === 0) return;
  for (let i = 0; i < ops.length; i += MAX_BATCH_OPERATIONS) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + MAX_BATCH_OPERATIONS);
    for (const op of slice) {
      op(batch);
    }
    await batch.commit();
  }
}

const bootstrapInFlight = new Map<string, Promise<{ user: UserAccount; isNewUser: boolean }>>();
const bootstrappedUserCache = new Map<
  string,
  { user: UserAccount; email: string; emailVerified: boolean; cachedAt: number }
>();
const termsAcceptedCache = new Map<string, boolean>();
const BOOTSTRAP_CACHE_TTL_MS = 5 * 60 * 1000;

export function clearFirestoreSessionCache(): void {
  bootstrapInFlight.clear();
  bootstrappedUserCache.clear();
  termsAcceptedCache.clear();
}

export class FirestoreService {
  static clearSessionCache(): void {
    clearFirestoreSessionCache();
  }

  static async ensureUserBootstrapped(
    firebaseUser: User
  ): Promise<{ user: UserAccount; isNewUser: boolean }> {
    assertCanWriteData('Inicializar conta no Firestore');
    const uid = sanitizeFirestoreId(firebaseUser.uid, 'usr');
    const normalizedEmail = (firebaseUser.email || '').trim().toLowerCase();
    const emailVerified = Boolean(firebaseUser.emailVerified);

    const cached = bootstrappedUserCache.get(uid);
    if (
      cached &&
      Date.now() - cached.cachedAt < BOOTSTRAP_CACHE_TTL_MS &&
      cached.email === normalizedEmail &&
      cached.emailVerified === emailVerified
    ) {
      return { user: cached.user, isNewUser: false };
    }

    const existingPromise = bootstrapInFlight.get(uid);
    if (existingPromise) {
      return existingPromise;
    }

    const runWithRetry = async (): Promise<{ user: UserAccount; isNewUser: boolean }> => {
      const maxAttempts = 3;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const result = await this.runBootstrap(firebaseUser, uid);
          bootstrappedUserCache.set(uid, {
            user: result.user,
            email: normalizedEmail,
            emailVerified,
            cachedAt: Date.now(),
          });
          return result;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err || '');
          const isTransient =
            /unavailable|deadline-exceeded|network|offline|aborted|internal|failed-precondition|permission-denied/i.test(
              msg
            );
          if (attempt < maxAttempts && isTransient) {
            if (/permission-denied/i.test(msg)) {
              await firebaseUser.getIdToken(true).catch(() => undefined);
            }
            await new Promise((resolve) => setTimeout(resolve, 350 * attempt));
            continue;
          }
          throw err;
        }
      }
      throw lastError;
    };

    const task = runWithRetry().finally(() => {
      bootstrapInFlight.delete(uid);
    });
    bootstrapInFlight.set(uid, task);
    return task;
  }

  private static async runBootstrap(
    firebaseUser: User,
    uid: string
  ): Promise<{ user: UserAccount; isNewUser: boolean }> {
    if (!db) {
      throw new Error('Cloud Firestore não está configurado neste ambiente.');
    }

    const authProvider = extractAuthProvider(firebaseUser);
    const emailVerified = Boolean(firebaseUser.emailVerified);

    const email = clampString(
      firebaseUser.email || '',
      BLUEPRINT_LIMITS.EMAIL_MAX,
      'usuario@ipca-casa.app'
    ).toLowerCase();
    const displayName = clampString(
      firebaseUser.displayName || email.split('@')[0],
      BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
      'Usuário'
    );
    const rawPhotoUrl =
      typeof firebaseUser.photoURL === 'string' ? firebaseUser.photoURL.trim() : '';
    const avatarUrl =
      rawPhotoUrl.startsWith('https://') && rawPhotoUrl.length <= BLUEPRINT_LIMITS.AVATAR_URL_MAX
        ? rawPhotoUrl
        : undefined;

    const userDocRef = doc(db, 'users', uid);
    const privateDocRef = doc(db, 'users', uid, 'private', 'account');
    const fallbackProfileId = sanitizeFirestoreId(`prof_${uid}`, 'prof');
    const fallbackProfileRef = doc(db, 'users', uid, 'profiles', fallbackProfileId);

    // Paraleliza leitura do documento raiz, PII isolada e perfil padrão em 1 único round-trip
    let userSnap;
    let privSnap;
    let fallbackProfSnap;
    try {
      [userSnap, privSnap, fallbackProfSnap] = await Promise.all([
        getDoc(userDocRef),
        getDoc(privateDocRef).catch(() => null),
        getDoc(fallbackProfileRef).catch(() => null),
      ]);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `users/${uid}`);
    }

    if (!userSnap.exists()) {
      const defaultProfileId = fallbackProfileId;
      const profileDocRef = fallbackProfileRef;

      const batch = writeBatch(db);
      const userPublicPayload: Record<string, unknown> = {
        id: uid,
        userId: uid,
        displayName,
        authProvider,
        defaultProfileId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (avatarUrl) {
        userPublicPayload.avatarUrl = avatarUrl;
      }

      batch.set(userDocRef, userPublicPayload);
      batch.set(privateDocRef, {
        id: 'account',
        userId: uid,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(profileDocRef, {
        id: defaultProfileId,
        userId: uid,
        name: displayName,
        membersCount: 2,
        referenceRegion: 'Brasil',
        currency: 'BRL',
        isDemo: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
      }

      const nowIso = new Date().toISOString();
      return {
        isNewUser: true,
        user: {
          id: uid,
          email,
          displayName,
          avatarUrl,
          authProvider,
          emailVerified,
          createdAt: nowIso,
          lastLoginAt: nowIso,
          profileId: defaultProfileId,
        },
      };
    }

    const existingData = userSnap.data();
    const defaultProfileId = sanitizeFirestoreId(
      existingData.defaultProfileId || fallbackProfileId,
      'prof'
    );

    const writeTasks: Array<Promise<unknown>> = [];

    // Evita escrita redundante no documento raiz quando metadados não mudaram
    const rootNeedsUpdate =
      existingData.displayName !== displayName ||
      existingData.authProvider !== authProvider ||
      existingData.defaultProfileId !== defaultProfileId ||
      (avatarUrl && existingData.avatarUrl !== avatarUrl);

    if (rootNeedsUpdate) {
      const updatePayload: Record<string, unknown> = {
        displayName,
        authProvider,
        defaultProfileId,
        updatedAt: serverTimestamp(),
      };
      if (avatarUrl) {
        updatePayload.avatarUrl = avatarUrl;
      }
      writeTasks.push(
        updateDoc(userDocRef, updatePayload).catch((error) =>
          handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`)
        )
      );
    }

    if (!privSnap || !privSnap.exists()) {
      writeTasks.push(
        setDoc(privateDocRef, {
          id: 'account',
          userId: uid,
          email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((error) =>
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}/private/account`)
        )
      );
    } else if (privSnap.data().email !== email) {
      writeTasks.push(
        updateDoc(privateDocRef, {
          email,
          updatedAt: serverTimestamp(),
        }).catch((error) =>
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}/private/account`)
        )
      );
    }

    const ensureDefaultProfile = async () => {
      const defaultProfileRef =
        defaultProfileId === fallbackProfileId
          ? fallbackProfileRef
          : doc(db!, 'users', uid, 'profiles', defaultProfileId);
      const profSnap =
        defaultProfileId === fallbackProfileId && fallbackProfSnap
          ? fallbackProfSnap
          : await getDoc(defaultProfileRef);
      if (!profSnap.exists()) {
        await setDoc(defaultProfileRef, {
          id: defaultProfileId,
          userId: uid,
          name: displayName,
          membersCount: 2,
          referenceRegion: 'Brasil',
          currency: 'BRL',
          isDemo: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    };

    if (defaultProfileId !== fallbackProfileId || !fallbackProfSnap || !fallbackProfSnap.exists()) {
      writeTasks.push(
        ensureDefaultProfile().catch((error) =>
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}/profiles/${defaultProfileId}`)
        )
      );
    }

    if (writeTasks.length > 0) {
      await Promise.all(writeTasks);
    }

    return {
      isNewUser: false,
      user: {
        id: uid,
        email,
        displayName,
        avatarUrl: avatarUrl || existingData.avatarUrl,
        authProvider,
        emailVerified,
        createdAt: timestampToIso(existingData.createdAt),
        lastLoginAt: new Date().toISOString(),
        profileId: defaultProfileId,
      },
    };
  }

  /**
   * Estágio C (Essencial): Assinaturas em tempo real apenas das coleções críticas
   * para a renderização imediata do painel e do questionário (com limit defensivo).
   */
  static subscribeEssentialCollections(
    userId: string,
    handlers: {
      onProfiles: (profiles: FamilyProfile[]) => void;
      onBasketItems: (items: BasketItem[]) => void;
      onIncomeHistory: (records: IncomeRecord[]) => void;
      onConsumptionGroups: (groups: ConsumptionGroup[]) => void;
      onError?: (collectionName: string, error: unknown) => void;
    }
  ): () => void {
    if (!db) return () => {};
    const uid = sanitizeFirestoreId(userId, 'usr');
    const unsubs: Unsubscribe[] = [];

    const reportSubError = (colName: string, path: string, error: unknown) => {
      if (handlers.onError) {
        handlers.onError(colName, error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    };

    const profilesPath = `users/${uid}/profiles`;
    unsubs.push(
      onSnapshot(
        query(collection(db, profilesPath), where('userId', '==', uid), limit(25)),
        (snapshot) => {
          const profiles: FamilyProfile[] = snapshot.docs.map((d) => {
            const raw = d.data();
            const rawPrefs =
              raw.dashboardPreferences && typeof raw.dashboardPreferences === 'object'
                ? (raw.dashboardPreferences as Record<string, unknown>)
                : null;
            return {
              id: raw.id || d.id,
              name: String(raw.name || 'Meu Orçamento Familiar'),
              profileMode: sanitizeProfileMode(raw.profileMode),
              onboardingStatus: sanitizeOnboardingStatus(raw.onboardingStatus),
              onboardingStep:
                typeof raw.onboardingStep === 'number' ? raw.onboardingStep : undefined,
              onboardingCompletedAt:
                typeof raw.onboardingCompletedAt === 'string'
                  ? raw.onboardingCompletedAt
                  : undefined,
              questionnaireVersion:
                typeof raw.questionnaireVersion === 'string'
                  ? raw.questionnaireVersion
                  : undefined,
              priceAlertThresholdPercent:
                typeof raw.priceAlertThresholdPercent === 'number'
                  ? raw.priceAlertThresholdPercent
                  : undefined,
              membersCount: finiteNumber(raw.membersCount, 1),
              referenceRegion: String(raw.referenceRegion || 'Brasil'),
              currency: String(raw.currency || 'BRL'),
              hasNoOwnIncome:
                typeof raw.hasNoOwnIncome === 'boolean' ? raw.hasNoOwnIncome : undefined,
              reportedMonthlySurplus:
                typeof raw.reportedMonthlySurplus === 'number'
                  ? raw.reportedMonthlySurplus
                  : undefined,
              surplusFrequency: sanitizeSurplusFrequency(raw.surplusFrequency),
              estimatedMonthlyExpenses:
                typeof raw.estimatedMonthlyExpenses === 'number'
                  ? raw.estimatedMonthlyExpenses
                  : undefined,
              suppliers: Array.isArray(raw.suppliers)
                ? sanitizeStringArray(raw.suppliers, BLUEPRINT_LIMITS.SUPPLIERS_LIST_MAX, BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX)
                : undefined,
              dashboardPreferences: rawPrefs
                ? {
                    basketSetupChoice:
                      rawPrefs.basketSetupChoice === 'demonstracao' ? 'demonstracao' : 'propria',
                    compareIncomeVsInflation: Boolean(rawPrefs.compareIncomeVsInflation),
                    trackMonthlyBudgetImpact: Boolean(rawPrefs.trackMonthlyBudgetImpact),
                    ...(typeof rawPrefs.trackCostDrivers === 'boolean'
                      ? { trackCostDrivers: rawPrefs.trackCostDrivers }
                      : {}),
                  }
                : undefined,
              questionnaireData: deserializeQuestionnaireDataFromFirestore(raw.questionnaireData),
              isDemo: false,
              createdAt: timestampToIso(raw.createdAt),
              updatedAt: timestampToIso(raw.updatedAt),
            };
          });
          handlers.onProfiles(profiles);
        },
        (error) => reportSubError('profiles', profilesPath, error)
      )
    );

    const basketPath = `users/${uid}/basketItems`;
    unsubs.push(
      onSnapshot(
        query(collection(db, basketPath), where('userId', '==', uid), limit(500)),
        (snapshot) => {
          const items: BasketItem[] = snapshot.docs.map((d) => {
            const raw = d.data();
            return {
              id: d.id || String(raw.id || ''),
              profileId: String(raw.profileId || ''),
              profileMode: sanitizeProfileMode(raw.profileMode),
              name: String(raw.name || ''),
              description: typeof raw.description === 'string' ? raw.description : undefined,
              group: String(raw.group || 'Alimentação e bebidas'),
              subcategory: typeof raw.subcategory === 'string' ? raw.subcategory : undefined,
              classification: sanitizeClassification(raw.classification),
              monthlySpend: finiteNumber(raw.monthlySpend, 0),
              oldPrice: finiteNumber(raw.oldPrice, 0),
              currentPrice: finiteNumber(raw.currentPrice, 0),
              oldPriceDate: String(raw.oldPriceDate || ''),
              currentPriceDate: String(raw.currentPriceDate || ''),
              unit: String(raw.unit || 'unidade'),
              quantity: typeof raw.quantity === 'number' ? raw.quantity : undefined,
              baseQuantity: typeof raw.baseQuantity === 'number' ? raw.baseQuantity : undefined,
              packageSize: typeof raw.packageSize === 'number' ? raw.packageSize : undefined,
              packageUnit: typeof raw.packageUnit === 'string' ? raw.packageUnit : undefined,
              consumptionFrequency: sanitizeConsumptionFrequency(raw.consumptionFrequency),
              frequencyDays: typeof raw.frequencyDays === 'number' ? raw.frequencyDays : undefined,
              expenseNature: sanitizeExpenseNature(raw.expenseNature),
              recurrenceType: sanitizeRecurrenceType(raw.recurrenceType),
              accountingType: sanitizeAccountingType(raw.accountingType),
              brand: typeof raw.brand === 'string' ? raw.brand : undefined,
              supplierName: typeof raw.supplierName === 'string' ? raw.supplierName : undefined,
              paidDirectly: typeof raw.paidDirectly === 'boolean' ? raw.paidDirectly : undefined,
              comparabilityBroken:
                typeof raw.comparabilityBroken === 'boolean' ? raw.comparabilityBroken : undefined,
              comparabilityReason:
                typeof raw.comparabilityReason === 'string' ? raw.comparabilityReason : undefined,
              dataOrigin: sanitizeDataOrigin(raw.dataOrigin),
              detailLevel:
                raw.detailLevel === 'general_purchase' || raw.detailLevel === 'detailed_product'
                  ? (raw.detailLevel as BasketDetailLevel)
                  : undefined,
              establishmentDivision:
                typeof raw.establishmentDivision === 'string'
                  ? (raw.establishmentDivision as EstablishmentDivisionId)
                  : undefined,
              productCategory:
                typeof raw.productCategory === 'string' ? raw.productCategory : undefined,
              canonicalProductKey:
                typeof raw.canonicalProductKey === 'string' ? raw.canonicalProductKey : undefined,
              canonicalProductLabel:
                typeof raw.canonicalProductLabel === 'string'
                  ? raw.canonicalProductLabel
                  : undefined,
              originalReceiptName:
                typeof raw.originalReceiptName === 'string' ? raw.originalReceiptName : undefined,
              productVariant:
                typeof raw.productVariant === 'string' ? raw.productVariant : undefined,
              lastPromotionFlag:
                typeof raw.lastPromotionFlag === 'boolean' ? raw.lastPromotionFlag : undefined,
              lastDiscountAmount:
                typeof raw.lastDiscountAmount === 'number' && Number.isFinite(raw.lastDiscountAmount)
                  ? raw.lastDiscountAmount
                  : undefined,
              establishmentCnpj:
                typeof raw.establishmentCnpj === 'string' ? raw.establishmentCnpj : undefined,
              classificationConfidence:
                raw.classificationConfidence === 'alta' ||
                raw.classificationConfidence === 'media' ||
                raw.classificationConfidence === 'baixa'
                  ? raw.classificationConfidence
                  : undefined,
              classificationSource:
                typeof raw.classificationSource === 'string'
                  ? (raw.classificationSource as ClassificationSource)
                  : undefined,
              classificationConfirmed:
                typeof raw.classificationConfirmed === 'boolean'
                  ? raw.classificationConfirmed
                  : undefined,
              externalTransactionId:
                typeof raw.externalTransactionId === 'string' && raw.externalTransactionId
                  ? raw.externalTransactionId
                  : undefined,
              installmentCurrent:
                typeof raw.installmentCurrent === 'number' && Number.isFinite(raw.installmentCurrent)
                  ? raw.installmentCurrent
                  : undefined,
              installmentTotal:
                typeof raw.installmentTotal === 'number' && Number.isFinite(raw.installmentTotal)
                  ? raw.installmentTotal
                  : undefined,
              linkedDocumentIds: Array.isArray(raw.linkedDocumentIds)
                ? raw.linkedDocumentIds.map((x) => String(x)).filter(Boolean)
                : undefined,
              reconciledByDocId:
                typeof raw.reconciledByDocId === 'string' && raw.reconciledByDocId
                  ? raw.reconciledByDocId
                  : undefined,
              reconciliationAudit:
                raw.reconciliationAudit && typeof raw.reconciliationAudit === 'object'
                  ? (raw.reconciliationAudit as ReconciliationAuditEntry)
                  : undefined,
              notes: typeof raw.notes === 'string' ? raw.notes : undefined,
              active: raw.active !== false,
              isArchived: Boolean(raw.isArchived),
              createdAt: timestampToIso(raw.createdAt),
              updatedAt: timestampToIso(raw.updatedAt),
            };
          });
          handlers.onBasketItems(items);
        },
        (error) => reportSubError('basketItems', basketPath, error)
      )
    );

    const incomePath = `users/${uid}/incomeHistory`;
    unsubs.push(
      onSnapshot(
        query(collection(db, incomePath), where('userId', '==', uid), limit(240)),
        (snapshot) => {
          const records: IncomeRecord[] = snapshot.docs
            .map((d) => {
              const raw = d.data();
              return {
                id: raw.id || d.id,
                profileId: String(raw.profileId || ''),
                profileMode: sanitizeProfileMode(raw.profileMode),
                referenceDate: String(raw.referenceDate || ''),
                nominalIncome: finiteNumber(raw.nominalIncome, 0),
                source: typeof raw.source === 'string' ? raw.source : undefined,
                incomeRole: sanitizeIncomeRole(raw.incomeRole),
                incomePredictability: sanitizeIncomePredictability(raw.incomePredictability),
                dataOrigin: sanitizeDataOrigin(raw.dataOrigin),
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
                grossIncome: typeof raw.grossIncome === 'number' ? raw.grossIncome : undefined,
                netIncome: typeof raw.netIncome === 'number' ? raw.netIncome : undefined,
                incomeType: typeof raw.incomeType === 'string' ? raw.incomeType : undefined,
                debtObligations:
                  typeof raw.debtObligations === 'number' ? raw.debtObligations : undefined,
                financialApplications:
                  typeof raw.financialApplications === 'number'
                    ? raw.financialApplications
                    : undefined,
                transfers: typeof raw.transfers === 'number' ? raw.transfers : undefined,
                availableReserve:
                  typeof raw.availableReserve === 'number' ? raw.availableReserve : undefined,
                workingDaysPerMonth:
                  typeof raw.workingDaysPerMonth === 'number' ? raw.workingDaysPerMonth : undefined,
                createdAt: timestampToIso(raw.createdAt),
                updatedAt: raw.updatedAt ? timestampToIso(raw.updatedAt) : undefined,
              };
            })
            .sort((a, b) => a.referenceDate.localeCompare(b.referenceDate));
          handlers.onIncomeHistory(records);
        },
        (error) => reportSubError('incomeHistory', incomePath, error)
      )
    );

    const groupsPath = `users/${uid}/consumptionGroups`;
    unsubs.push(
      onSnapshot(
        query(collection(db, groupsPath), where('userId', '==', uid), limit(100)),
        (snapshot) => {
          const groups: ConsumptionGroup[] = snapshot.docs.map((d) => {
            const raw = d.data();
            return {
              id: raw.id || d.id,
              name: String(raw.name || ''),
              description: String(raw.description || ''),
              color: String(raw.color || '#000000'),
              icon: String(raw.icon || 'category'),
              profileMode: sanitizeProfileMode(raw.profileMode),
              nationalWeightIBGE:
                typeof raw.nationalWeightIBGE === 'number' ? raw.nationalWeightIBGE : undefined,
              isCustom: typeof raw.isCustom === 'boolean' ? raw.isCustom : true,
              active: typeof raw.active === 'boolean' ? raw.active : true,
            };
          });
          handlers.onConsumptionGroups(groups);
        },
        (error) => reportSubError('consumptionGroups', groupsPath, error)
      )
    );

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }

  /**
   * Estágio D (Secundário / Assíncrono): Coleções analíticas pesadas
   * carregadas em segundo plano sem bloquear a primeira tela do painel.
   */
  static subscribeSecondaryCollections(
    userId: string,
    handlers: {
      onPriceHistory: (records: PriceRecord[]) => void;
      onStrategies: (strategies: {
        plansA: SubstitutePlanA[];
        plansB: EfficiencyPlanB[];
        plansC: OpportunityPlanC[];
        planC?: OpportunityPlanC;
      }) => void;
      onMonthlyClosures?: (closures: MonthlyClosure[]) => void;
      onError?: (collectionName: string, error: unknown) => void;
    }
  ): () => void {
    if (!db) return () => {};
    const uid = sanitizeFirestoreId(userId, 'usr');
    const unsubs: Unsubscribe[] = [];

    const reportSubError = (colName: string, path: string, error: unknown) => {
      if (handlers.onError) {
        handlers.onError(colName, error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    };

    const pricePath = `users/${uid}/priceHistory`;
    unsubs.push(
      onSnapshot(
        query(collection(db, pricePath), where('userId', '==', uid), limit(2000)),
        (snapshot) => {
          const records: PriceRecord[] = snapshot.docs
            .map((d) => {
              const raw = d.data();
              return {
                id: raw.id || d.id,
                profileId: typeof raw.profileId === 'string' ? raw.profileId : undefined,
                itemId: String(raw.itemId || ''),
                price: finiteNumber(raw.price, 0),
                referenceDate: String(raw.referenceDate || ''),
                unit: typeof raw.unit === 'string' ? raw.unit : undefined,
                source: typeof raw.source === 'string' ? raw.source : undefined,
                origin: typeof raw.origin === 'string' ? raw.origin : undefined,
                region: typeof raw.region === 'string' ? raw.region : undefined,
                brand: typeof raw.brand === 'string' ? raw.brand : undefined,
                supplierName: typeof raw.supplierName === 'string' ? raw.supplierName : undefined,
                packageSize: typeof raw.packageSize === 'number' ? raw.packageSize : undefined,
                packageUnit: typeof raw.packageUnit === 'string' ? raw.packageUnit : undefined,
                sourceDocumentId:
                  typeof raw.sourceDocumentId === 'string' ? raw.sourceDocumentId : undefined,
                originalReceiptName:
                  typeof raw.originalReceiptName === 'string' ? raw.originalReceiptName : undefined,
                quantity: typeof raw.quantity === 'number' ? raw.quantity : undefined,
                totalPaid: typeof raw.totalPaid === 'number' ? raw.totalPaid : undefined,
                isPromotion: typeof raw.isPromotion === 'boolean' ? raw.isPromotion : undefined,
                discountAmount:
                  typeof raw.discountAmount === 'number' ? raw.discountAmount : undefined,
                regularUnitPrice:
                  typeof raw.regularUnitPrice === 'number' ? raw.regularUnitPrice : undefined,
                dataOrigin: sanitizeDataOrigin(raw.dataOrigin),
                comparabilityBroken:
                  typeof raw.comparabilityBroken === 'boolean' ? raw.comparabilityBroken : undefined,
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
                createdAt: timestampToIso(raw.createdAt),
                updatedAt: raw.updatedAt ? timestampToIso(raw.updatedAt) : undefined,
              };
            })
            .sort((a, b) => a.referenceDate.localeCompare(b.referenceDate));
          handlers.onPriceHistory(records);
        },
        (error) => reportSubError('priceHistory', pricePath, error)
      )
    );

    const strategiesPath = `users/${uid}/strategies`;
    unsubs.push(
      onSnapshot(
        query(collection(db, strategiesPath), where('userId', '==', uid), limit(200)),
        (snapshot) => {
          const plansA: SubstitutePlanA[] = [];
          const plansB: EfficiencyPlanB[] = [];
          const plansC: OpportunityPlanC[] = [];

          for (const d of snapshot.docs) {
            const raw = d.data();
            if (raw.planType === 'PLAN_A') {
              plansA.push({
                id: raw.id || d.id,
                profileId: String(raw.profileId || ''),
                originalItemId: String(raw.originalItemId || ''),
                originalItemName: String(raw.originalItemName || raw.title || ''),
                originalPrice: finiteNumber(raw.originalPrice, 0),
                originalPackageSize:
                  typeof raw.originalPackageSize === 'number' ? raw.originalPackageSize : undefined,
                originalPackageUnit:
                  typeof raw.originalPackageUnit === 'string' ? raw.originalPackageUnit : undefined,
                substituteName: String(raw.substituteName || ''),
                substitutePrice: finiteNumber(raw.substitutePrice, 0),
                substitutePackageSize:
                  typeof raw.substitutePackageSize === 'number'
                    ? raw.substitutePackageSize
                    : undefined,
                substitutePackageUnit:
                  typeof raw.substitutePackageUnit === 'string'
                    ? raw.substitutePackageUnit
                    : undefined,
                monthlyQuantity:
                  typeof raw.monthlyQuantity === 'number' ? raw.monthlyQuantity : undefined,
                monthlySavings: finiteNumber(raw.monthlySavings, 0),
                qualitativeTradeoff: String(raw.qualitativeTradeoff || raw.description || ''),
                applied: Boolean(raw.applied),
                status: sanitizeStrategyStatus(raw.status),
                unit: typeof raw.unit === 'string' ? raw.unit : undefined,
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
              });
            } else if (raw.planType === 'PLAN_B') {
              plansB.push({
                id: raw.id || d.id,
                profileId: String(raw.profileId || ''),
                resourceName: String(raw.resourceName || raw.title || ''),
                resourceCategory: sanitizeResourceCategory(raw.resourceCategory),
                unit: String(raw.unit || 'un'),
                tariffPerUnit: finiteNumber(raw.tariffPerUnit, 0),
                fixedFee: typeof raw.fixedFee === 'number' ? raw.fixedFee : undefined,
                extraCharges: typeof raw.extraCharges === 'number' ? raw.extraCharges : undefined,
                tariffSource: typeof raw.tariffSource === 'string' ? raw.tariffSource : undefined,
                tariffDate: typeof raw.tariffDate === 'string' ? raw.tariffDate : undefined,
                tieredTariffNote:
                  typeof raw.tieredTariffNote === 'string' ? raw.tieredTariffNote : undefined,
                currentConsumption: finiteNumber(raw.currentConsumption, 0),
                targetConsumption: finiteNumber(raw.targetConsumption, 0),
                currentSpend: finiteNumber(raw.currentSpend, 0),
                estimatedMonthlySavings: finiteNumber(raw.monthlySavings, 0),
                progressPercent: boundedNumber(raw.progressPercent, 0, 100, 0),
                status: sanitizeStrategyStatus(raw.status),
                applied: Boolean(raw.applied),
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
              });
            } else if (raw.planType === 'PLAN_C') {
              plansC.push({
                id: raw.id || d.id,
                profileId: String(raw.profileId || ''),
                initialCapital:
                  typeof raw.initialCapital === 'number' ? raw.initialCapital : undefined,
                monthlyInvestment: finiteNumber(raw.monthlyInvestment, 0),
                termMonths: typeof raw.termMonths === 'number' ? raw.termMonths : undefined,
                nominalAnnualRate: finiteNumber(raw.nominalAnnualRate, 0),
                expectedAnnualInflation: finiteNumber(raw.expectedAnnualInflation, 0),
                realAnnualYield: finiteNumber(raw.realAnnualYield, 0),
                projection12Months: finiteNumber(raw.projection12Months, 0),
                projection24Months: finiteNumber(raw.projection24Months, 0),
                projection36Months: finiteNumber(raw.projection36Months, 0),
                productType: sanitizeProductType(raw.productType),
                compoundingFrequency: sanitizeCompoundingFrequency(raw.compoundingFrequency),
                depositTiming: sanitizeDepositTiming(raw.depositTiming),
                taxMode: sanitizeTaxMode(raw.taxMode),
                manualTaxRate:
                  typeof raw.manualTaxRate === 'number' ? raw.manualTaxRate : undefined,
                adminFeeAnnual:
                  typeof raw.adminFeeAnnual === 'number' ? raw.adminFeeAnnual : undefined,
                custodyFeeAnnual:
                  typeof raw.custodyFeeAnnual === 'number' ? raw.custodyFeeAnnual : undefined,
                useLinkedSavings:
                  typeof raw.useLinkedSavings === 'boolean' ? raw.useLinkedSavings : undefined,
                status: sanitizeStrategyStatus(raw.status),
                notes: typeof raw.notes === 'string' ? raw.notes : undefined,
                isSimulated: false,
                updatedAt: raw.updatedAt ? timestampToIso(raw.updatedAt) : undefined,
              });
            }
          }

          handlers.onStrategies({ plansA, plansB, plansC, planC: plansC[0] });
        },
        (error) => reportSubError('strategies', strategiesPath, error)
      )
    );

    if (handlers.onMonthlyClosures) {
      const closuresPath = `users/${uid}/monthlyClosures`;
      unsubs.push(
        onSnapshot(
          query(collection(db, closuresPath), where('userId', '==', uid), limit(120)),
          (snapshot) => {
            const closures: MonthlyClosure[] = snapshot.docs
              .map((d) => {
                const raw = d.data();
                return {
                  id: raw.id || d.id,
                  profileId: String(raw.profileId || ''),
                  monthKey: String(raw.monthKey || ''),
                  monthLabel: String(raw.monthLabel || raw.monthKey || ''),
                  profileMode: sanitizeProfileMode(raw.profileMode),
                  totalMonthlySpend: finiteNumber(raw.totalMonthlySpend, 0),
                  comparableBaseCost: finiteNumber(raw.comparableBaseCost, 0),
                  ipcaCasaPercent: finiteNumber(raw.ipcaCasaPercent, 0),
                  ipcaOficialPercent: finiteNumber(raw.ipcaOficialPercent, 0),
                  spreadPP: finiteNumber(raw.spreadPP, 0),
                  itemsCount: Math.round(finiteNumber(raw.itemsCount, 0)),
                  eligibleItemsCount: Math.round(finiteNumber(raw.eligibleItemsCount, 0)),
                  monthlyIncome:
                    typeof raw.monthlyIncome === 'number' ? raw.monthlyIncome : null,
                  monthlyBalance:
                    typeof raw.monthlyBalance === 'number' ? raw.monthlyBalance : null,
                  topCategory: typeof raw.topCategory === 'string' ? raw.topCategory : undefined,
                  topDriverName:
                    typeof raw.topDriverName === 'string' ? raw.topDriverName : undefined,
                  topDriverChangePercent:
                    typeof raw.topDriverChangePercent === 'number'
                      ? raw.topDriverChangePercent
                      : null,
                  priceEffectReais:
                    typeof raw.priceEffectReais === 'number' ? raw.priceEffectReais : undefined,
                  quantityEffectReais:
                    typeof raw.quantityEffectReais === 'number'
                      ? raw.quantityEffectReais
                      : undefined,
                  mixEffectReais:
                    typeof raw.mixEffectReais === 'number' ? raw.mixEffectReais : undefined,
                  ibgeSourceMode:
                    raw.ibgeSourceMode === 'live' ||
                    raw.ibgeSourceMode === 'cached_live' ||
                    raw.ibgeSourceMode === 'contingency'
                      ? raw.ibgeSourceMode
                      : undefined,
                  ibgeReferenceMonth:
                    typeof raw.ibgeReferenceMonth === 'string'
                      ? raw.ibgeReferenceMonth
                      : undefined,
                  dataOrigin: sanitizeDataOrigin(raw.dataOrigin),
                  notes: typeof raw.notes === 'string' ? raw.notes : undefined,
                  closedAt: String(raw.closedAt || ''),
                  createdAt: raw.createdAt ? timestampToIso(raw.createdAt) : undefined,
                  updatedAt: raw.updatedAt ? timestampToIso(raw.updatedAt) : undefined,
                };
              })
              .sort((a, b) => a.monthKey.localeCompare(b.monthKey));
            handlers.onMonthlyClosures?.(closures);
          },
          (error) => reportSubError('monthlyClosures', closuresPath, error)
        )
      );
    }

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }

  static subscribeUserCollections(
    userId: string,
    handlers: {
      onProfiles: (profiles: FamilyProfile[]) => void;
      onBasketItems: (items: BasketItem[]) => void;
      onIncomeHistory: (records: IncomeRecord[]) => void;
      onPriceHistory: (records: PriceRecord[]) => void;
      onConsumptionGroups: (groups: ConsumptionGroup[]) => void;
      onStrategies: (strategies: {
        plansA: SubstitutePlanA[];
        plansB: EfficiencyPlanB[];
        plansC: OpportunityPlanC[];
        planC?: OpportunityPlanC;
      }) => void;
      onMonthlyClosures?: (closures: MonthlyClosure[]) => void;
      onError?: (collectionName: string, error: unknown) => void;
    }
  ): () => void {
    const unsubEssential = this.subscribeEssentialCollections(userId, {
      onProfiles: handlers.onProfiles,
      onBasketItems: handlers.onBasketItems,
      onIncomeHistory: handlers.onIncomeHistory,
      onConsumptionGroups: handlers.onConsumptionGroups,
      onError: handlers.onError,
    });
    const unsubSecondary = this.subscribeSecondaryCollections(userId, {
      onPriceHistory: handlers.onPriceHistory,
      onStrategies: handlers.onStrategies,
      onMonthlyClosures: handlers.onMonthlyClosures,
      onError: handlers.onError,
    });
    return () => {
      unsubEssential();
      unsubSecondary();
    };
  }

  static async saveProfile(userId: string, profile: FamilyProfile): Promise<void> {
    assertCanWriteData('Salvar perfil no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const profileId = sanitizeFirestoreId(profile.id, 'prof');
    const path = `users/${uid}/profiles/${profileId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const payload = buildProfileWritePayload(profile, uid, !snap.exists());
      if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async saveMonthlyClosure(userId: string, closure: MonthlyClosure): Promise<void> {
    assertCanWriteData('Salvar fechamento mensal no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const profileId = sanitizeFirestoreId(closure.profileId, 'prof');
    const closureId = sanitizeFirestoreId(
      closure.id || `cls_${profileId}_${closure.monthKey}`,
      'cls'
    );
    const path = `users/${uid}/monthlyClosures/${closureId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const payload = buildMonthlyClosureWritePayload(
        { ...closure, id: closureId, profileId },
        uid,
        !snap.exists()
      );
      if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async deleteMonthlyClosure(userId: string, closureId: string): Promise<void> {
    assertCanWriteData('Excluir fechamento mensal no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(closureId, 'cls');
    const path = `users/${uid}/monthlyClosures/${cleanId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async deleteProfile(userId: string, profileId: string): Promise<void> {
    assertCanWriteData('Excluir perfil no Firestore');
    if (!db) return;
    const firestore = db;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanProfileId = sanitizeFirestoreId(profileId, 'prof');

    try {
      const [itemsSnap, pricesSnap, incomeSnap, strategiesSnap, closuresSnap] = await Promise.all([
        getDocs(query(collection(firestore, `users/${uid}/basketItems`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/priceHistory`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/incomeHistory`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/strategies`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/monthlyClosures`), where('userId', '==', uid))),
      ]);

      const matchingItemDocs = itemsSnap.docs.filter((d) => d.data().profileId === cleanProfileId);
      const deletedItemIds = new Set(matchingItemDocs.map((d) => d.id));
      const matchingPriceDocs = pricesSnap.docs.filter((d) =>
        deletedItemIds.has(String(d.data().itemId || ''))
      );
      const matchingIncomeDocs = incomeSnap.docs.filter(
        (d) => d.data().profileId === cleanProfileId
      );
      const matchingStrategyDocs = strategiesSnap.docs.filter(
        (d) => d.data().profileId === cleanProfileId
      );
      const matchingClosureDocs = closuresSnap.docs.filter(
        (d) => d.data().profileId === cleanProfileId
      );

      const childOps: Array<(batch: WriteBatch) => void> = [];
      for (const d of matchingPriceDocs) childOps.push((batch) => batch.delete(d.ref));
      for (const d of matchingItemDocs) childOps.push((batch) => batch.delete(d.ref));
      for (const d of matchingIncomeDocs) childOps.push((batch) => batch.delete(d.ref));
      for (const d of matchingStrategyDocs) childOps.push((batch) => batch.delete(d.ref));
      for (const d of matchingClosureDocs) childOps.push((batch) => batch.delete(d.ref));
      await commitInChunks(childOps);

      await deleteDoc(doc(firestore, `users/${uid}/profiles/${cleanProfileId}`));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `users/${uid}/profiles/${cleanProfileId}`);
    }
  }

  static async deleteAllUserFinancialData(userId: string, defaultProfileName?: string): Promise<void> {
    assertCanWriteData('Apagar dados financeiros no Firestore');
    if (!db) return;
    const firestore = db;
    const uid = sanitizeFirestoreId(userId, 'usr');

    try {
      const [
        pricesSnap,
        itemsSnap,
        incomeSnap,
        strategiesSnap,
        closuresSnap,
        groupsSnap,
        prefsSnap,
        stdsSnap,
        profilesSnap,
      ] = await Promise.all([
        getDocs(query(collection(firestore, `users/${uid}/priceHistory`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/basketItems`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/incomeHistory`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/strategies`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/monthlyClosures`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/consumptionGroups`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/establishmentPreferences`), where('userId', '==', uid))).catch(
          () => ({ docs: [] as Array<{ ref: ReturnType<typeof doc> }> })
        ),
        getDocs(query(collection(firestore, `users/${uid}/productStandardizations`), where('userId', '==', uid))).catch(
          () => ({ docs: [] as Array<{ ref: ReturnType<typeof doc> }> })
        ),
        getDocs(query(collection(firestore, `users/${uid}/profiles`), where('userId', '==', uid))),
      ]);

      const childDeleteOps: Array<(batch: WriteBatch) => void> = [];
      for (const d of pricesSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of itemsSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of incomeSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of strategiesSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of closuresSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of groupsSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of prefsSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      for (const d of stdsSnap.docs) childDeleteOps.push((batch) => batch.delete(d.ref));
      await commitInChunks(childDeleteOps);

      const profileDeleteOps: Array<(batch: WriteBatch) => void> = profilesSnap.docs.map(
        (d) => (batch: WriteBatch) => batch.delete(d.ref)
      );
      await commitInChunks(profileDeleteOps);

      const defaultProfileId = sanitizeFirestoreId(`prof_${uid}`, 'prof');
      const cleanName = clampString(
        defaultProfileName || 'Meu Orçamento Familiar',
        BLUEPRINT_LIMITS.PROFILE_NAME_MAX,
        'Meu Orçamento Familiar'
      );
      await setDoc(doc(firestore, `users/${uid}/profiles/${defaultProfileId}`), {
        id: defaultProfileId,
        userId: uid,
        name: cleanName,
        membersCount: 2,
        referenceRegion: 'Brasil',
        currency: 'BRL',
        isDemo: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
    }
  }

  static async resyncBasketItemPriceFromHistory(userId: string, itemId: string): Promise<void> {
    assertCanWriteData('Ressincronizar preço no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanItemId = sanitizeFirestoreId(itemId, 'item');
    const itemPath = `users/${uid}/basketItems/${cleanItemId}`;
    const itemRef = doc(db, itemPath);

    try {
      const [itemSnap, pricesSnap] = await Promise.all([
        getDoc(itemRef),
        getDocs(query(collection(db, `users/${uid}/priceHistory`), where('userId', '==', uid))),
      ]);
      if (!itemSnap.exists()) return;

      const itemPrices = pricesSnap.docs
        .map((d) => d.data())
        .filter(
          (p) =>
            p.itemId === cleanItemId &&
            p.comparabilityBroken !== true &&
            typeof p.price === 'number' &&
            Number.isFinite(p.price) &&
            p.price > 0
        )
        .sort((a, b) => {
          const cmp = String(b.referenceDate || '').localeCompare(String(a.referenceDate || ''));
          if (cmp !== 0) return cmp;
          return timestampToIso(b.createdAt).localeCompare(timestampToIso(a.createdAt));
        });

      if (itemPrices.length > 0) {
        const latest = itemPrices[0];
        const latestPrice = nonNegativeNumber(latest.price, 0);
        const latestDate = clampString(
          extractIsoDatePrefix(String(latest.referenceDate || '')) || getTodayIsoDate(),
          BLUEPRINT_LIMITS.DATE_MAX
        );
        const existingItem = itemSnap.data();
        if (existingItem.currentPrice !== latestPrice || existingItem.currentPriceDate !== latestDate) {
          await updateDoc(itemRef, {
            currentPrice: latestPrice,
            currentPriceDate: latestDate,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, itemPath);
    }
  }

  static async saveBasketItem(
    userId: string,
    item: BasketItem,
    recordInitialPrice = true
  ): Promise<void> {
    assertCanWriteData('Salvar item da cesta no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const itemId = sanitizeFirestoreId(item.id, 'item');
    const path = `users/${uid}/basketItems/${itemId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const existingData = snap.exists() ? snap.data() : null;
      const payload = buildBasketItemWritePayload({ ...item, id: itemId }, uid, !snap.exists());
      const nextPrice = nonNegativeNumber(item.currentPrice, 0);
      const nextDate = extractIsoDatePrefix(item.currentPriceDate) || getTodayIsoDate();
      const shouldRecordPrice =
        recordInitialPrice &&
        item.detailLevel !== 'general_purchase' &&
        nextPrice > 0 &&
        (!existingData ||
          existingData.currentPrice !== nextPrice ||
          existingData.currentPriceDate !== nextDate);

      if (shouldRecordPrice) {
        const priceId = sanitizeFirestoreId(undefined, 'price');
        const priceRef = doc(db, `users/${uid}/priceHistory/${priceId}`);
        const pricePayload = buildPriceRecordWritePayload(
          {
            id: priceId,
            profileId: item.profileId,
            itemId,
            price: item.currentPrice,
            referenceDate: nextDate,
            unit: item.unit,
            supplierName: item.supplierName,
            packageSize: item.packageSize,
            packageUnit: item.packageUnit,
            dataOrigin: item.dataOrigin || 'usuario',
            comparabilityBroken: item.comparabilityBroken,
            source: item.notes || 'Atualização da Cesta',
          },
          uid,
          true
        );
        const batch = writeBatch(db);
        if (snap.exists()) {
          batch.update(ref, payload);
        } else {
          batch.set(ref, payload);
        }
        batch.set(priceRef, pricePayload);
        await batch.commit();
      } else if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async archiveBasketItem(userId: string, itemId: string): Promise<void> {
    assertCanWriteData('Arquivar/excluir item da cesta no Firestore');
    if (!db) return;
    const firestore = db;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const candidates = resolveBasketItemCandidateDocIds(itemId);
    const primaryDocId = candidates[0] || sanitizeFirestoreId(itemId, 'item');
    const primaryPath = `users/${uid}/basketItems/${primaryDocId}`;

    const tryArchiveOrRemoveDoc = async (docId: string): Promise<'archived' | 'deleted' | 'not-found'> => {
      const targetPath = `users/${uid}/basketItems/${docId}`;
      const targetRef = doc(firestore, targetPath);
      try {
        await updateDoc(targetRef, {
          isArchived: true,
          active: false,
          updatedAt: serverTimestamp(),
        });
        return 'archived';
      } catch (updateErr) {
        const code = extractFirestoreErrorCode(updateErr);
        if (code === 'not-found') {
          return 'not-found';
        }
        if (code === 'permission-denied') {
          // Verifica se o titular consegue ler o documento; se existir, trata-se de documento legado/fora do schema
          // atual rejeitado por isValidBasketItem no update parcial — nesse caso, remove via deleteDoc permitido ao titular.
          const snap = await getDoc(targetRef);
          if (!snap.exists()) {
            return 'not-found';
          }
          await deleteDoc(targetRef);
          return 'deleted';
        }
        throw updateErr;
      }
    };

    try {
      for (const candidateId of candidates) {
        const outcome = await tryArchiveOrRemoveDoc(candidateId);
        if (outcome === 'archived' || outcome === 'deleted') {
          return;
        }
      }

      // Fallback para documentos cuja chave real no Firestore divirja do campo interno `id`
      const cleanItemId = sanitizeFirestoreId(itemId, 'item');
      const snap = await getDocs(
        query(collection(firestore, `users/${uid}/basketItems`), where('userId', '==', uid), limit(500))
      );
      const matchedDoc = snap.docs.find((d) => {
        const raw = d.data();
        const rawId = typeof raw.id === 'string' ? raw.id : '';
        return (
          d.id === itemId ||
          rawId === itemId ||
          sanitizeFirestoreId(d.id, 'item') === cleanItemId ||
          (rawId && sanitizeFirestoreId(rawId, 'item') === cleanItemId)
        );
      });

      if (!matchedDoc) {
        // Item já não existe no Firestore — operação idempotente
        return;
      }

      const outcome = await tryArchiveOrRemoveDoc(matchedDoc.id);
      if (outcome === 'not-found') {
        return;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, primaryPath);
    }
  }

  static async addPriceRecord(
    userId: string,
    record: {
      id?: string;
      profileId?: string;
      itemId: string;
      price: number;
      referenceDate: string;
      unit?: string;
      source?: string;
      origin?: string;
      region?: string;
      supplierName?: string;
      packageSize?: number;
      packageUnit?: string;
      dataOrigin?: DataOrigin;
      comparabilityBroken?: boolean;
      notes?: string;
    },
    resyncItem = true
  ): Promise<void> {
    assertCanWriteData('Adicionar registro de preço no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const priceId = sanitizeFirestoreId(record.id, 'price');
    const itemId = sanitizeFirestoreId(record.itemId, 'item');
    const path = `users/${uid}/priceHistory/${priceId}`;
    const payload = buildPriceRecordWritePayload({ ...record, id: priceId, itemId }, uid, true);

    try {
      await setDoc(doc(db, path), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }

    if (resyncItem) {
      await this.resyncBasketItemPriceFromHistory(uid, itemId);
    }
  }

  static async updatePriceRecord(
    userId: string,
    priceId: string,
    updated: Partial<PriceRecord>
  ): Promise<void> {
    assertCanWriteData('Atualizar registro de preço no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanPriceId = sanitizeFirestoreId(priceId, 'price');
    const path = `users/${uid}/priceHistory/${cleanPriceId}`;
    let resolvedItemId = updated.itemId ? sanitizeFirestoreId(updated.itemId, 'item') : '';

    try {
      if (!resolvedItemId) {
        const snap = await getDoc(doc(db, path));
        if (snap.exists()) {
          resolvedItemId = String(snap.data().itemId || '');
        }
      }
      const payload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (updated.price !== undefined) {
        payload.price = nonNegativeNumber(updated.price, 0);
      }
      if (updated.referenceDate !== undefined) {
        payload.referenceDate = clampString(
          extractIsoDatePrefix(updated.referenceDate) || getTodayIsoDate(),
          BLUEPRINT_LIMITS.DATE_MAX
        );
      }
      if (updated.unit !== undefined) {
        payload.unit = clampString(updated.unit, BLUEPRINT_LIMITS.UNIT_MAX);
      }
      if (updated.source !== undefined) {
        payload.source = clampString(updated.source, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
      }
      if (updated.origin !== undefined) {
        payload.origin = clampString(updated.origin, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
      }
      if (updated.region !== undefined) {
        payload.region = clampString(updated.region, BLUEPRINT_LIMITS.REGION_MAX);
      }
      if (updated.supplierName !== undefined) {
        payload.supplierName = clampString(updated.supplierName, BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX);
      }
      if (updated.packageSize !== undefined && Number.isFinite(updated.packageSize)) {
        payload.packageSize = nonNegativeNumber(updated.packageSize, 0);
      }
      if (updated.packageUnit !== undefined) {
        payload.packageUnit = clampString(updated.packageUnit, BLUEPRINT_LIMITS.UNIT_MAX);
      }
      const origin = sanitizeCloudDataOrigin(updated.dataOrigin);
      if (origin) payload.dataOrigin = origin;
      if (updated.comparabilityBroken !== undefined) {
        payload.comparabilityBroken = Boolean(updated.comparabilityBroken);
      }
      if (updated.notes !== undefined) {
        payload.notes = clampString(updated.notes, BLUEPRINT_LIMITS.PRICE_NOTES_MAX);
      }

      await updateDoc(doc(db, path), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }

    if (resolvedItemId) {
      await this.resyncBasketItemPriceFromHistory(uid, resolvedItemId);
    }
  }

  static async deletePriceRecord(userId: string, priceId: string): Promise<void> {
    assertCanWriteData('Excluir registro de preço no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanPriceId = sanitizeFirestoreId(priceId, 'price');
    const path = `users/${uid}/priceHistory/${cleanPriceId}`;
    let itemId = '';
    try {
      const snap = await getDoc(doc(db, path));
      if (snap.exists()) {
        itemId = String(snap.data().itemId || '');
      }
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
    if (itemId) {
      await this.resyncBasketItemPriceFromHistory(uid, itemId);
    }
  }

  static async addIncomeRecord(
    userId: string,
    record: Omit<IncomeRecord, 'id'> & { id?: string }
  ): Promise<void> {
    assertCanWriteData('Adicionar registro de renda no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const incomeId = sanitizeFirestoreId(record.id, 'inc');
    const path = `users/${uid}/incomeHistory/${incomeId}`;
    const payload = buildIncomeRecordWritePayload({ ...record, id: incomeId }, uid, true);
    try {
      await setDoc(doc(db, path), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  static async updateIncomeRecord(
    userId: string,
    incomeId: string,
    updated: Partial<IncomeRecord>
  ): Promise<void> {
    assertCanWriteData('Atualizar registro de renda no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(incomeId, 'inc');
    const path = `users/${uid}/incomeHistory/${cleanId}`;
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (updated.referenceDate !== undefined) {
      payload.referenceDate = clampString(
        extractIsoDatePrefix(updated.referenceDate) || getTodayIsoDate(),
        BLUEPRINT_LIMITS.DATE_MAX
      );
    }
    if (updated.nominalIncome !== undefined) {
      payload.nominalIncome = nonNegativeNumber(updated.nominalIncome, 0);
    }
    if (updated.source !== undefined) {
      payload.source = clampString(updated.source, BLUEPRINT_LIMITS.PRICE_SOURCE_MAX);
    }
    if (updated.notes !== undefined) {
      payload.notes = clampString(updated.notes, BLUEPRINT_LIMITS.PRICE_NOTES_MAX);
    }
    if (updated.grossIncome !== undefined) {
      payload.grossIncome = nonNegativeNumber(updated.grossIncome, 0);
    }
    if (updated.netIncome !== undefined) {
      payload.netIncome = nonNegativeNumber(updated.netIncome, 0);
    }
    if (updated.incomeType !== undefined) {
      payload.incomeType = clampString(updated.incomeType, BLUEPRINT_LIMITS.INCOME_TYPE_MAX);
    }
    if (updated.debtObligations !== undefined) {
      payload.debtObligations = nonNegativeNumber(updated.debtObligations, 0);
    }
    if (updated.financialApplications !== undefined) {
      payload.financialApplications = nonNegativeNumber(updated.financialApplications, 0);
    }
    if (updated.transfers !== undefined) {
      payload.transfers = nonNegativeNumber(updated.transfers, 0);
    }
    if (updated.availableReserve !== undefined) {
      payload.availableReserve = nonNegativeNumber(updated.availableReserve, 0);
    }
    if (updated.profileMode !== undefined) {
      const mode = sanitizeProfileMode(updated.profileMode);
      if (mode) payload.profileMode = mode;
    }
    if (updated.incomeRole !== undefined) {
      const role = sanitizeIncomeRole(updated.incomeRole);
      if (role) payload.incomeRole = role;
    }
    if (updated.incomePredictability !== undefined) {
      const pred = sanitizeIncomePredictability(updated.incomePredictability);
      if (pred) payload.incomePredictability = pred;
    }
    if (updated.dataOrigin !== undefined) {
      const origin = sanitizeCloudDataOrigin(updated.dataOrigin);
      if (origin) payload.dataOrigin = origin;
    }
    if (updated.workingDaysPerMonth !== undefined) {
      payload.workingDaysPerMonth = boundedNumber(updated.workingDaysPerMonth, 1, 31, 22);
    }

    try {
      await updateDoc(doc(db, path), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  static async deleteIncomeRecord(userId: string, incomeId: string): Promise<void> {
    assertCanWriteData('Excluir registro de renda no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(incomeId, 'inc');
    const path = `users/${uid}/incomeHistory/${cleanId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async saveIncomeRange(
    userId: string,
    profileId: string,
    initialIncome: number,
    finalIncome: number,
    dates?: {
      initialDate?: string;
      finalDate?: string;
      grossIncome?: number;
      netIncome?: number;
      incomeType?: string;
      debtObligations?: number;
      financialApplications?: number;
      transfers?: number;
      availableReserve?: number;
      workingDaysPerMonth?: number;
      profileMode?: ProfileMode;
    }
  ): Promise<void> {
    assertCanWriteData('Salvar faixa de renda no Firestore');
    if (!db) return;
    const firestore = db;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const profId = sanitizeFirestoreId(profileId, 'prof');
    const inc1Id = sanitizeFirestoreId(`inc_init_${profId}`, 'inc');
    const inc2Id = sanitizeFirestoreId(`inc_curr_${profId}`, 'inc');

    const initialDate = clampString(
      extractIsoDatePrefix(dates?.initialDate) || getMonthsAgoIsoDate(12),
      BLUEPRINT_LIMITS.DATE_MAX
    );
    const finalDate = clampString(
      extractIsoDatePrefix(dates?.finalDate) || getTodayIsoDate(),
      BLUEPRINT_LIMITS.DATE_MAX
    );

    const saveOne = async (
      incomeId: string,
      recordFields: Omit<IncomeRecord, 'id'>
    ) => {
      const path = `users/${uid}/incomeHistory/${incomeId}`;
      const ref = doc(firestore, path);
      try {
        const snap = await getDoc(ref);
        const payload = buildIncomeRecordWritePayload(
          { ...recordFields, id: incomeId },
          uid,
          !snap.exists()
        );
        if (snap.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, payload);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    };

    await saveOne(inc1Id, {
      profileId: profId,
      profileMode: dates?.profileMode,
      referenceDate: initialDate,
      nominalIncome: nonNegativeNumber(initialIncome, 0),
      notes: 'Referência inicial informada',
    });
    await saveOne(inc2Id, {
      profileId: profId,
      profileMode: dates?.profileMode,
      referenceDate: finalDate,
      nominalIncome: nonNegativeNumber(finalIncome, 0),
      notes: 'Referência mensal atual informada',
      grossIncome: dates?.grossIncome,
      netIncome: dates?.netIncome,
      incomeType: dates?.incomeType,
      debtObligations: dates?.debtObligations,
      financialApplications: dates?.financialApplications,
      transfers: dates?.transfers,
      availableReserve: dates?.availableReserve,
      workingDaysPerMonth: dates?.workingDaysPerMonth,
    });
  }

  static async saveConsumptionGroup(userId: string, group: ConsumptionGroup): Promise<void> {
    assertCanWriteData('Salvar categoria de consumo no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const groupId = sanitizeFirestoreId(group.id, 'grp');
    const path = `users/${uid}/consumptionGroups/${groupId}`;
    const ref = doc(db, path);

    const mutable: Record<string, unknown> = {
      name: clampString(group.name, BLUEPRINT_LIMITS.GROUP_NAME_MAX, 'Nova Categoria'),
      description: clampString(group.description || '', BLUEPRINT_LIMITS.GROUP_DESC_MAX),
      color: clampString(group.color, BLUEPRINT_LIMITS.COLOR_MAX, '#000000'),
      icon: clampString(group.icon, BLUEPRINT_LIMITS.ICON_MAX, 'category'),
      isCustom: group.isCustom !== false,
      active: group.active !== false,
      updatedAt: serverTimestamp(),
    };
    const grpMode = sanitizeProfileMode(group.profileMode);
    if (grpMode) {
      mutable.profileMode = grpMode;
    }
    if (
      typeof group.nationalWeightIBGE === 'number' &&
      Number.isFinite(group.nationalWeightIBGE)
    ) {
      mutable.nationalWeightIBGE = Math.min(100, Math.max(0, group.nationalWeightIBGE));
    }

    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, mutable);
      } else {
        await setDoc(ref, {
          id: groupId,
          userId: uid,
          ...mutable,
          createdAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async deleteConsumptionGroup(userId: string, groupId: string): Promise<void> {
    assertCanWriteData('Excluir categoria de consumo no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(groupId, 'grp');
    const path = `users/${uid}/consumptionGroups/${cleanId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async saveStrategyPlanA(userId: string, plan: SubstitutePlanA): Promise<void> {
    assertCanWriteData('Salvar estratégia Plano A no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const strategyId = sanitizeFirestoreId(plan.id, 'sub');
    const path = `users/${uid}/strategies/${strategyId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const payload = buildPlanAWritePayload({ ...plan, id: strategyId }, uid, !snap.exists());
      if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async saveStrategyPlanB(userId: string, plan: EfficiencyPlanB): Promise<void> {
    assertCanWriteData('Salvar meta Plano B no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const strategyId = sanitizeFirestoreId(plan.id, 'eff');
    const path = `users/${uid}/strategies/${strategyId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const payload = buildPlanBWritePayload({ ...plan, id: strategyId }, uid, !snap.exists());
      if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async saveStrategyPlanC(userId: string, plan: OpportunityPlanC): Promise<void> {
    assertCanWriteData('Salvar alocação Plano C no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const profileId = sanitizeFirestoreId(plan.profileId, 'prof');
    const strategyId = sanitizeFirestoreId(plan.id || `opp_${profileId}`, 'opp');
    const path = `users/${uid}/strategies/${strategyId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const payload = buildPlanCWritePayload(
        { ...plan, id: strategyId, profileId },
        uid,
        !snap.exists()
      );
      if (snap.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, payload);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async deleteStrategy(userId: string, strategyId: string): Promise<void> {
    assertCanWriteData('Excluir estratégia no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(strategyId, 'str');
    const path = `users/${uid}/strategies/${cleanId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async migrateLegacyBundle(
    userId: string,
    bundle: LegacyLocalBundle,
    fallbackProfileId: string
  ): Promise<void> {
    assertCanWriteData('Migrar dados legados para o Firestore');
    if (!db) {
      throw new Error('Cloud Firestore não está configurado para migração.');
    }
    const firestore = db;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const defaultProfileId = sanitizeFirestoreId(fallbackProfileId || `prof_${uid}`, 'prof');

    try {
      const [
        existingProfilesSnap,
        existingGroupsSnap,
        existingItemsSnap,
        existingIncomeSnap,
        existingStrategiesSnap,
        existingPricesSnap,
      ] = await Promise.all([
        getDocs(query(collection(firestore, `users/${uid}/profiles`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/consumptionGroups`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/basketItems`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/incomeHistory`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/strategies`), where('userId', '==', uid))),
        getDocs(query(collection(firestore, `users/${uid}/priceHistory`), where('userId', '==', uid))),
      ]);

      const existingProfileIds = new Set(existingProfilesSnap.docs.map((d) => d.id));
      const existingGroupIds = new Set(existingGroupsSnap.docs.map((d) => d.id));
      const existingItemIds = new Set(existingItemsSnap.docs.map((d) => d.id));
      const existingIncomeIds = new Set(existingIncomeSnap.docs.map((d) => d.id));
      const existingStrategyIds = new Set(existingStrategiesSnap.docs.map((d) => d.id));
      const existingPriceIds = new Set(existingPricesSnap.docs.map((d) => d.id));

      const profileIdMap = new Map<string, string>();
      const parentOps: Array<(batch: WriteBatch) => void> = [];

      for (const prof of bundle.profiles) {
        const cleanId = sanitizeFirestoreId(prof.id, 'prof');
        profileIdMap.set(prof.id, cleanId);
        const ref = doc(firestore, `users/${uid}/profiles/${cleanId}`);
        const exists = existingProfileIds.has(cleanId);
        const payload = buildProfileWritePayload({ ...prof, id: cleanId }, uid, !exists);
        parentOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
        existingProfileIds.add(cleanId);
      }

      const resolveTargetProfileId = (legacyPid: string | undefined): string => {
        if (!legacyPid) return defaultProfileId;
        if (profileIdMap.has(legacyPid)) return profileIdMap.get(legacyPid)!;
        const cleanFallback = sanitizeFirestoreId(legacyPid, 'prof');
        if (existingProfileIds.has(cleanFallback)) return cleanFallback;
        return defaultProfileId;
      };

      for (const grp of bundle.customGroups) {
        const cleanGroupId = sanitizeFirestoreId(grp.id, 'grp');
        const ref = doc(firestore, `users/${uid}/consumptionGroups/${cleanGroupId}`);
        const exists = existingGroupIds.has(cleanGroupId);
        const mutable: Record<string, unknown> = {
          name: clampString(grp.name, BLUEPRINT_LIMITS.GROUP_NAME_MAX, 'Categoria'),
          description: clampString(grp.description || '', BLUEPRINT_LIMITS.GROUP_DESC_MAX),
          color: clampString(grp.color, BLUEPRINT_LIMITS.COLOR_MAX, '#000000'),
          icon: clampString(grp.icon, BLUEPRINT_LIMITS.ICON_MAX, 'category'),
          isCustom: grp.isCustom !== false,
          active: grp.active !== false,
          updatedAt: serverTimestamp(),
        };
        const grpMode = sanitizeProfileMode(grp.profileMode);
        if (grpMode) mutable.profileMode = grpMode;
        if (typeof grp.nationalWeightIBGE === 'number' && Number.isFinite(grp.nationalWeightIBGE)) {
          mutable.nationalWeightIBGE = boundedNumber(grp.nationalWeightIBGE, 0, 100, 0);
        }
        parentOps.push((batch) => {
          if (exists) batch.update(ref, mutable);
          else {
            batch.set(ref, {
              id: cleanGroupId,
              userId: uid,
              ...mutable,
              createdAt: serverTimestamp(),
            });
          }
        });
      }

      await commitInChunks(parentOps);

      const itemIdMap = new Map<string, string>();
      const childOps: Array<(batch: WriteBatch) => void> = [];

      for (const item of bundle.basketItems) {
        const cleanItemId = sanitizeFirestoreId(item.id, 'item');
        const targetProfileId = resolveTargetProfileId(item.profileId);
        itemIdMap.set(item.id, cleanItemId);
        const ref = doc(firestore, `users/${uid}/basketItems/${cleanItemId}`);
        const exists = existingItemIds.has(cleanItemId);
        const payload = buildBasketItemWritePayload(
          { ...item, id: cleanItemId, profileId: targetProfileId },
          uid,
          !exists
        );
        childOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
      }

      for (const inc of bundle.incomeHistory) {
        const cleanIncId = sanitizeFirestoreId(inc.id, 'inc');
        const targetProfileId = resolveTargetProfileId(inc.profileId);
        const ref = doc(firestore, `users/${uid}/incomeHistory/${cleanIncId}`);
        const exists = existingIncomeIds.has(cleanIncId);
        const payload = buildIncomeRecordWritePayload(
          { ...inc, id: cleanIncId, profileId: targetProfileId },
          uid,
          !exists
        );
        childOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
      }

      for (const planA of bundle.plansA) {
        const cleanId = sanitizeFirestoreId(planA.id, 'sub');
        const targetProfileId = resolveTargetProfileId(planA.profileId);
        const ref = doc(firestore, `users/${uid}/strategies/${cleanId}`);
        const exists = existingStrategyIds.has(cleanId);
        const payload = buildPlanAWritePayload(
          { ...planA, id: cleanId, profileId: targetProfileId },
          uid,
          !exists
        );
        childOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
      }

      for (const planB of bundle.plansB) {
        const cleanId = sanitizeFirestoreId(planB.id, 'eff');
        const targetProfileId = resolveTargetProfileId(planB.profileId);
        const ref = doc(firestore, `users/${uid}/strategies/${cleanId}`);
        const exists = existingStrategyIds.has(cleanId);
        const payload = buildPlanBWritePayload(
          { ...planB, id: cleanId, profileId: targetProfileId },
          uid,
          !exists
        );
        childOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
      }

      for (const planC of bundle.plansC) {
        const targetProfileId = resolveTargetProfileId(planC.profileId);
        const cleanId = sanitizeFirestoreId(planC.id || `opp_${targetProfileId}`, 'opp');
        const ref = doc(firestore, `users/${uid}/strategies/${cleanId}`);
        const exists = existingStrategyIds.has(cleanId);
        const payload = buildPlanCWritePayload(
          { ...planC, id: cleanId, profileId: targetProfileId },
          uid,
          !exists
        );
        childOps.push((batch) => {
          if (exists) batch.update(ref, payload);
          else batch.set(ref, payload);
        });
      }

      await commitInChunks(childOps);

      const priceOps: Array<(batch: WriteBatch) => void> = [];
      for (const price of bundle.priceHistory) {
        const targetItemId = itemIdMap.get(price.itemId);
        if (!targetItemId) continue;
        const cleanPriceId = sanitizeFirestoreId(price.id, 'price');
        if (existingPriceIds.has(cleanPriceId)) continue;
        const ref = doc(firestore, `users/${uid}/priceHistory/${cleanPriceId}`);
        const payload = buildPriceRecordWritePayload(
          { ...price, id: cleanPriceId, itemId: targetItemId },
          uid,
          true
        );
        priceOps.push((batch) => batch.set(ref, payload));
      }

      await commitInChunks(priceOps);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/migrateLegacyBundle`);
    }
  }

  static async saveQuestionnaireDraft(userId: string, profile: FamilyProfile): Promise<void> {
    assertCanWriteData('Salvar rascunho de questionário no Firestore');
    await this.saveProfile(userId, profile);
  }

  static async saveOnboardingBundle(params: {
    userId: string;
    profile: FamilyProfile;
    initialIncome?: number;
    currentIncome?: number;
    incomeRecords?: IncomeRecord[];
    consumptionGroups?: ConsumptionGroup[];
    items: BasketItem[];
    priceRecords?: PriceRecord[];
    importedDocuments?: ImportedDocumentRecord[];
  }): Promise<void> {
    assertCanWriteData('Salvar dados de onboarding no Firestore');
    const { userId, profile } = params;
    await this.saveProfile(userId, profile);

    if (params.consumptionGroups && params.consumptionGroups.length > 0) {
      await Promise.all(
        params.consumptionGroups
          .filter((g) => g.isCustom)
          .map((g) => this.saveConsumptionGroup(userId, g))
      );
    }

    if (params.incomeRecords && params.incomeRecords.length > 0) {
      const uid = sanitizeFirestoreId(userId, 'usr');
      for (const rec of params.incomeRecords) {
        if (!db) continue;
        const incId = sanitizeFirestoreId(rec.id, 'inc');
        const path = `users/${uid}/incomeHistory/${incId}`;
        const ref = doc(db, path);
        const snap = await getDoc(ref);
        const payload = buildIncomeRecordWritePayload(
          { ...rec, id: incId, profileId: profile.id },
          uid,
          !snap.exists()
        );
        if (snap.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, payload);
        }
      }
    } else if (
      typeof params.initialIncome === 'number' &&
      typeof params.currentIncome === 'number' &&
      (params.initialIncome > 0 || params.currentIncome > 0)
    ) {
      await this.saveIncomeRange(userId, profile.id, params.initialIncome, params.currentIncome, {
        profileMode: profile.profileMode,
      });
    }

    const runInChunks = async <T,>(
      entries: T[],
      chunkSize: number,
      worker: (entry: T) => Promise<void>
    ): Promise<void> => {
      for (let i = 0; i < entries.length; i += chunkSize) {
        const chunk = entries.slice(i, i + chunkSize);
        await Promise.all(chunk.map((entry) => worker(entry)));
      }
    };

    if (params.items.length > 0) {
      await runInChunks(params.items, 20, (item) =>
        this.saveBasketItem(userId, { ...item, profileId: profile.id }, !params.priceRecords?.length)
      );
    }

    if (params.priceRecords && params.priceRecords.length > 0 && db) {
      const uid = sanitizeFirestoreId(userId, 'usr');
      await runInChunks(params.priceRecords, 15, async (pr) => {
        if (!db) return;
        const priceId = sanitizeFirestoreId(pr.id, 'price');
        const path = `users/${uid}/priceHistory/${priceId}`;
        const ref = doc(db, path);
        const snap = await getDoc(ref);
        const payload = buildPriceRecordWritePayload(
          { ...pr, id: priceId, profileId: profile.id },
          uid,
          !snap.exists()
        );
        if (snap.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, payload);
        }
      });
    }

    if (params.importedDocuments && params.importedDocuments.length > 0) {
      await runInChunks(params.importedDocuments, 10, async (docRec) => {
        await this.saveImportedDocument(userId, { ...docRec, profileId: profile.id });
      });
    }
  }

  /**
   * Persiste lote confirmado da área IMPORTAÇÃO INTELIGENTE sem sobrescrever flags de onboarding do perfil.
   * Ordem estrita: profile (garantia de existência) -> consumptionGroups -> items -> priceRecords (requer itemExists) -> incomeRecords -> importedDocuments.
   * Usa writeBatch em lotes controlados com fallback por registro para:
   * - suportar extratos extensos com centenas de movimentações;
   * - garantir persistência real e idempotente no Cloud Firestore;
   * - isolar eventuais falhas parciais e permitir retentativa segura sem duplicar registros já salvos.
   */
  static async saveSmartImportBundle(params: {
    userId: string;
    profileId: string;
    profile?: FamilyProfile;
    consumptionGroups?: ConsumptionGroup[];
    items: BasketItem[];
    priceRecords?: PriceRecord[];
    incomeRecords?: IncomeRecord[];
    importedDocuments?: ImportedDocumentRecord[];
    alreadySavedIds?: {
      groups?: string[];
      items?: string[];
      prices?: string[];
      incomes?: string[];
      documents?: string[];
    };
  }): Promise<SmartImportPersistResult> {
    assertCanWriteData('Salvar dados da Importação Inteligente no Firestore');
    const result: SmartImportPersistResult = {
      savedGroupIds: [],
      savedItemIds: [],
      savedPriceIds: [],
      savedIncomeIds: [],
      savedDocumentIds: [],
      savedItems: [],
      savedPriceRecords: [],
      savedIncomeRecords: [],
      savedDocuments: [],
      failures: [],
      partialFailure: false,
    };

    if (!db) {
      throw new SmartImportPersistError(
        'Conexão com o banco de dados indisponível no momento. Recarregue a página e tente novamente.',
        result
      );
    }

    const firestore = db;
    const { userId, profileId } = params;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanProfileId = sanitizeFirestoreId(profileId, 'prof');

    const skipGroups = new Set(params.alreadySavedIds?.groups || []);
    const skipItems = new Set(params.alreadySavedIds?.items || []);
    const skipPrices = new Set(params.alreadySavedIds?.prices || []);
    const skipIncomes = new Set(params.alreadySavedIds?.incomes || []);
    const skipDocs = new Set(params.alreadySavedIds?.documents || []);

    // 0. Garante que o documento do perfil exista antes de gravar filhos (profileExists em firestore.rules)
    const profilePath = `users/${uid}/profiles/${cleanProfileId}`;
    try {
      const profileSnap = await getDoc(doc(firestore, profilePath));
      if (!profileSnap.exists()) {
        const profileToCreate: FamilyProfile = params.profile
          ? { ...params.profile, id: cleanProfileId }
          : {
              id: cleanProfileId,
              name: 'Meu Orçamento Familiar',
              profileMode: 'pessoal',
              membersCount: 1,
              referenceRegion: 'Brasil',
              currency: 'BRL',
              isDemo: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
        await this.saveProfile(userId, profileToCreate);
      }
    } catch (error) {
      result.failures.push({
        collection: 'profile',
        id: cleanProfileId,
        label: params.profile?.name || cleanProfileId,
        message: formatFirestoreWriteErrorMessage(error),
      });
      result.partialFailure = true;
      throw new SmartImportPersistError(
        `Não foi possível validar o perfil financeiro antes da gravação: ${formatFirestoreWriteErrorMessage(error)}`,
        result
      );
    }

    // 1. Categorias personalizadas (consumptionGroups)
    const customGroups = (params.consumptionGroups || []).filter(
      (g) => g.isCustom && !skipGroups.has(g.id)
    );
    for (let i = 0; i < customGroups.length; i += 10) {
      const chunk = customGroups.slice(i, i + 10);
      await Promise.all(
        chunk.map(async (g) => {
          try {
            await this.saveConsumptionGroup(userId, g);
            result.savedGroupIds.push(g.id);
          } catch (error) {
            result.failures.push({
              collection: 'consumptionGroups',
              id: g.id,
              label: g.name,
              message: formatFirestoreWriteErrorMessage(error),
            });
          }
        })
      );
    }

    // 2. Itens da cesta / despesas e compras (basketItems) em lotes writeBatch com fallback individual
    const pendingItems = params.items.filter((item) => !skipItems.has(item.id));
    const failedItemIds = new Set<string>();
    const ITEM_CHUNK_SIZE = 25;

    for (let i = 0; i < pendingItems.length; i += ITEM_CHUNK_SIZE) {
      const chunk = pendingItems.slice(i, i + ITEM_CHUNK_SIZE);
      const prepared = await Promise.all(
        chunk.map(async (item) => {
          const cleanItemId = sanitizeFirestoreId(item.id, 'item');
          const normalizedItem: BasketItem = {
            ...item,
            id: cleanItemId,
            profileId: cleanProfileId,
          };
          const path = `users/${uid}/basketItems/${cleanItemId}`;
          const ref = doc(firestore, path);
          let exists = false;
          try {
            const snap = await getDoc(ref);
            exists = snap.exists();
          } catch {
            exists = false;
          }
          const payload = buildBasketItemWritePayload(normalizedItem, uid, !exists);
          return { rawId: item.id, normalizedItem, ref, exists, payload };
        })
      );

      try {
        const batch = writeBatch(firestore);
        for (const entry of prepared) {
          if (entry.exists) {
            batch.update(entry.ref, entry.payload);
          } else {
            batch.set(entry.ref, entry.payload);
          }
        }
        await batch.commit();
        for (const entry of prepared) {
          result.savedItemIds.push(entry.rawId);
          result.savedItems.push(entry.normalizedItem);
        }
      } catch {
        // Fallback por registro para salvar todos os válidos e isolar apenas os que falharam
        for (const entry of prepared) {
          try {
            if (entry.exists) {
              await updateDoc(entry.ref, entry.payload);
            } else {
              await setDoc(entry.ref, entry.payload);
            }
            result.savedItemIds.push(entry.rawId);
            result.savedItems.push(entry.normalizedItem);
          } catch (itemError) {
            failedItemIds.add(entry.rawId);
            failedItemIds.add(entry.normalizedItem.id);
            result.failures.push({
              collection: 'basketItems',
              id: entry.rawId,
              label: entry.normalizedItem.name,
              message: formatFirestoreWriteErrorMessage(itemError),
            });
          }
        }
      }
    }

    // 3. Histórico de preços (priceHistory) — exige itemExists(userId, itemId)
    const pendingPrices = (params.priceRecords || []).filter(
      (pr) => !skipPrices.has(pr.id) && !failedItemIds.has(pr.itemId)
    );
    const PRICE_CHUNK_SIZE = 25;

    for (let i = 0; i < pendingPrices.length; i += PRICE_CHUNK_SIZE) {
      const chunk = pendingPrices.slice(i, i + PRICE_CHUNK_SIZE);
      const prepared = await Promise.all(
        chunk.map(async (pr) => {
          const priceId = sanitizeFirestoreId(pr.id, 'price');
          const cleanItemId = sanitizeFirestoreId(pr.itemId, 'item');
          const normalizedPrice: PriceRecord = {
            ...pr,
            id: priceId,
            itemId: cleanItemId,
            profileId: cleanProfileId,
          };
          const path = `users/${uid}/priceHistory/${priceId}`;
          const ref = doc(firestore, path);
          let exists = false;
          try {
            const snap = await getDoc(ref);
            exists = snap.exists();
          } catch {
            exists = false;
          }
          const payload = buildPriceRecordWritePayload(normalizedPrice, uid, !exists);
          return { rawId: pr.id, normalizedPrice, ref, exists, payload };
        })
      );

      try {
        const batch = writeBatch(firestore);
        for (const entry of prepared) {
          if (entry.exists) {
            batch.update(entry.ref, entry.payload);
          } else {
            batch.set(entry.ref, entry.payload);
          }
        }
        await batch.commit();
        for (const entry of prepared) {
          result.savedPriceIds.push(entry.rawId);
          result.savedPriceRecords.push(entry.normalizedPrice);
        }
      } catch {
        for (const entry of prepared) {
          try {
            if (entry.exists) {
              await updateDoc(entry.ref, entry.payload);
            } else {
              await setDoc(entry.ref, entry.payload);
            }
            result.savedPriceIds.push(entry.rawId);
            result.savedPriceRecords.push(entry.normalizedPrice);
          } catch (priceError) {
            result.failures.push({
              collection: 'priceHistory',
              id: entry.rawId,
              label: entry.normalizedPrice.itemName || entry.rawId,
              message: formatFirestoreWriteErrorMessage(priceError),
            });
          }
        }
      }
    }

    // 4. Entradas / receitas confirmadas (incomeHistory)
    const pendingIncomes = (params.incomeRecords || []).filter((rec) => !skipIncomes.has(rec.id));
    const INCOME_CHUNK_SIZE = 25;

    for (let i = 0; i < pendingIncomes.length; i += INCOME_CHUNK_SIZE) {
      const chunk = pendingIncomes.slice(i, i + INCOME_CHUNK_SIZE);
      const prepared = await Promise.all(
        chunk.map(async (rec) => {
          const incId = sanitizeFirestoreId(rec.id, 'inc');
          const normalizedInc: IncomeRecord = {
            ...rec,
            id: incId,
            profileId: cleanProfileId,
          };
          const path = `users/${uid}/incomeHistory/${incId}`;
          const ref = doc(firestore, path);
          let exists = false;
          try {
            const snap = await getDoc(ref);
            exists = snap.exists();
          } catch {
            exists = false;
          }
          const payload = buildIncomeRecordWritePayload(normalizedInc, uid, !exists);
          return { rawId: rec.id, normalizedInc, ref, exists, payload };
        })
      );

      try {
        const batch = writeBatch(firestore);
        for (const entry of prepared) {
          if (entry.exists) {
            batch.update(entry.ref, entry.payload);
          } else {
            batch.set(entry.ref, entry.payload);
          }
        }
        await batch.commit();
        for (const entry of prepared) {
          result.savedIncomeIds.push(entry.rawId);
          result.savedIncomeRecords.push(entry.normalizedInc);
        }
      } catch {
        for (const entry of prepared) {
          try {
            if (entry.exists) {
              await updateDoc(entry.ref, entry.payload);
            } else {
              await setDoc(entry.ref, entry.payload);
            }
            result.savedIncomeIds.push(entry.rawId);
            result.savedIncomeRecords.push(entry.normalizedInc);
          } catch (incError) {
            result.failures.push({
              collection: 'incomeHistory',
              id: entry.rawId,
              label: entry.normalizedInc.source || entry.rawId,
              message: formatFirestoreWriteErrorMessage(incError),
            });
          }
        }
      }
    }

    // 5. Metadados dos documentos importados (importedDocuments — imutável, sem update)
    const pendingDocs = (params.importedDocuments || []).filter((d) => !skipDocs.has(d.id));
    for (let i = 0; i < pendingDocs.length; i += 10) {
      const chunk = pendingDocs.slice(i, i + 10);
      await Promise.all(
        chunk.map(async (docRec) => {
          try {
            const persistedDocId = await this.saveImportedDocument(userId, {
              ...docRec,
              profileId: cleanProfileId,
            });
            result.savedDocumentIds.push(docRec.id);
            result.savedDocuments.push({
              ...docRec,
              id: persistedDocId || docRec.id,
              profileId: cleanProfileId,
            });
          } catch (docError) {
            result.failures.push({
              collection: 'importedDocuments',
              id: docRec.id,
              label: docRec.fileName,
              message: formatFirestoreWriteErrorMessage(docError),
            });
          }
        })
      );
    }

    if (result.failures.length > 0) {
      result.partialFailure = true;
      const savedTotal =
        result.savedItemIds.length + result.savedIncomeIds.length + result.savedPriceIds.length;
      const firstError = result.failures[0]?.message || 'Falha ao gravar registros no Firestore.';
      const summaryMessage =
        savedTotal > 0
          ? `Salvamento parcial: ${savedTotal} registro(s) já foram salvos com segurança, mas ${result.failures.length} registro(s) falharam (${firstError}). Clique em tentar novamente para concluir apenas os pendentes sem duplicar os já salvos.`
          : `Não foi possível salvar a importação no banco de dados: ${firstError}`;
      throw new SmartImportPersistError(summaryMessage, result);
    }

    return result;
  }

  static async saveImportedDocument(
    userId: string,
    record: ImportedDocumentRecord
  ): Promise<string> {
    assertCanWriteData('Salvar metadados de documento importado no Firestore');
    if (!db) return sanitizeFirestoreId(record.id, 'doc');
    const uid = sanitizeFirestoreId(userId, 'usr');
    let docId = sanitizeFirestoreId(record.id, 'doc');
    const profileId = sanitizeFirestoreId(record.profileId, 'prof');
    let path = `users/${uid}/importedDocuments/${docId}`;

    // importedDocuments tem `allow update: if false;` em firestore.rules.
    // Verifica se o ID já existe para evitar PERMISSION_DENIED em retentativas/reprocessamentos.
    try {
      const existingSnap = await getDoc(doc(db, path));
      if (existingSnap.exists()) {
        const existingData = existingSnap.data();
        const sameHash =
          typeof existingData?.fileHash === 'string' &&
          existingData.fileHash === clampString(record.fileHash, BLUEPRINT_LIMITS.DOC_HASH_MAX, 'hash');
        if (sameHash && !(record.reprocessedCount && record.reprocessedCount > 0)) {
          return docId;
        }
        const suffix = `_r${Date.now().toString(36).slice(-5)}`;
        docId = sanitizeFirestoreId(`${docId.slice(0, 96)}${suffix}`, 'doc');
        path = `users/${uid}/importedDocuments/${docId}`;
      }
    } catch {
      // Se getDoc falhar por documento inexistente/regra de get, prossegue com create normalmente
    }

    const allowedDocTypes = new Set<string>([
      'nota_fiscal_imagem',
      'nota_fiscal_pdf',
      'nota_fiscal_xml',
      'extrato_ofx',
      'extrato_csv',
      'extrato_xls',
      'extrato_xlsx',
      'extrato_excel',
      'extrato_pdf',
      'extrato_imagem',
      'contracheque_imagem',
      'contracheque_pdf',
      'contracheque_planilha',
      'lista_produtos_csv',
      'lista_produtos_excel',
      'planilha_produtos_csv',
      'planilha_produtos_xlsx',
      'planilha_salarios_csv',
      'planilha_salarios_xlsx',
      'lista_produtos_texto',
      'desconhecido',
    ]);
    const safeDocType = allowedDocTypes.has(record.documentType)
      ? record.documentType
      : 'desconhecido';

    const payload: Record<string, unknown> = {
      id: docId,
      userId: uid,
      profileId,
      fileName: clampString(record.fileName, BLUEPRINT_LIMITS.DOC_FILENAME_MAX, 'documento'),
      mimeType: clampString(record.mimeType, BLUEPRINT_LIMITS.DOC_MIME_MAX, 'application/octet-stream'),
      sizeBytes: Math.max(0, Math.min(10485760, Math.round(nonNegativeNumber(record.sizeBytes, 0)))),
      fileHash: clampString(record.fileHash, BLUEPRINT_LIMITS.DOC_HASH_MAX, 'hash'),
      documentType: safeDocType,
      extractedProductsCount: Math.max(0, Math.min(2000, Math.round(nonNegativeNumber(record.extractedProductsCount, 0)))),
      extractedExpensesCount: Math.max(0, Math.min(5000, Math.round(nonNegativeNumber(record.extractedExpensesCount, 0)))),
      extractedSalariesCount: Math.max(0, Math.min(200, Math.round(nonNegativeNumber(record.extractedSalariesCount, 0)))),
      linkedItemIds: sanitizeStringArray(record.linkedItemIds, 200, BLUEPRINT_LIMITS.ID_MAX),
      linkedPriceIds: sanitizeStringArray(record.linkedPriceIds, 200, BLUEPRINT_LIMITS.ID_MAX),
      linkedIncomeIds: sanitizeStringArray(record.linkedIncomeIds, 50, BLUEPRINT_LIMITS.ID_MAX),
      importedAt: clampString(record.importedAt || new Date().toISOString(), BLUEPRINT_LIMITS.VERSION_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (typeof record.establishmentOrInstitution === 'string' && record.establishmentOrInstitution.trim()) {
      payload.establishmentOrInstitution = clampString(
        record.establishmentOrInstitution,
        BLUEPRINT_LIMITS.SUPPLIER_NAME_MAX
      );
    }
    if (typeof record.documentDate === 'string' && record.documentDate.trim()) {
      payload.documentDate = clampString(record.documentDate, BLUEPRINT_LIMITS.DATE_MAX);
    }
    if (typeof record.periodStart === 'string' && record.periodStart.trim()) {
      payload.periodStart = clampString(record.periodStart, BLUEPRINT_LIMITS.DATE_MAX);
    }
    if (typeof record.periodEnd === 'string' && record.periodEnd.trim()) {
      payload.periodEnd = clampString(record.periodEnd, BLUEPRINT_LIMITS.DATE_MAX);
    }
    if (typeof record.statementBalance === 'number' && Number.isFinite(record.statementBalance)) {
      payload.statementBalance = boundedNumber(
        record.statementBalance,
        MIN_FIRESTORE_SAVINGS,
        MAX_FIRESTORE_NUMBER,
        0
      );
    }
    const allowedStatuses = new Set<string>([
      'aguardando',
      'processando',
      'concluido',
      'revisao',
      'falha',
    ]);
    if (record.processingStatus && allowedStatuses.has(record.processingStatus)) {
      payload.processingStatus = record.processingStatus;
    }
    const allowedMethods = new Set<string>([
      'estruturado',
      'pdf_texto',
      'ocr_local',
      'ocr_vision',
      'ocr_ia',
      'hibrido',
    ]);
    if (record.processingMethod && allowedMethods.has(record.processingMethod)) {
      payload.processingMethod = record.processingMethod;
    }
    if (typeof record.aiCallsUsed === 'number' && Number.isFinite(record.aiCallsUsed) && record.aiCallsUsed >= 0) {
      payload.aiCallsUsed = Math.min(100, Math.round(record.aiCallsUsed));
    }
    if (typeof record.estimatedCostBrl === 'number' && Number.isFinite(record.estimatedCostBrl) && record.estimatedCostBrl >= 0) {
      payload.estimatedCostBrl = boundedNumber(record.estimatedCostBrl, 0, 10000, 0);
    }
    if (typeof record.hasTotalDivergence === 'boolean') {
      payload.hasTotalDivergence = record.hasTotalDivergence;
    }
    if (typeof record.errorMessage === 'string' && record.errorMessage.trim()) {
      payload.errorMessage = clampString(record.errorMessage, 400);
    }
    if (typeof record.reprocessedCount === 'number' && Number.isFinite(record.reprocessedCount) && record.reprocessedCount >= 0) {
      payload.reprocessedCount = Math.min(100, Math.round(record.reprocessedCount));
    }
    if (typeof record.totalAmount === 'number' && Number.isFinite(record.totalAmount) && record.totalAmount >= 0) {
      payload.totalAmount = nonNegativeNumber(record.totalAmount, 0);
    }
    if (typeof record.movementsCount === 'number' && Number.isFinite(record.movementsCount) && record.movementsCount >= 0) {
      payload.movementsCount = Math.min(5000, Math.round(record.movementsCount));
    }
    if (typeof record.storagePath === 'string' && record.storagePath.trim()) {
      const candidatePath = clampString(record.storagePath, 400);
      const expectedStoragePattern = new RegExp(
        `^users/${uid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/importedDocuments/[a-zA-Z0-9_-]+/[^/]+$`
      );
      if (expectedStoragePattern.test(candidatePath)) {
        payload.storagePath = candidatePath;
      }
    }
    if (record.receiptMetadata) {
      const meta: Record<string, unknown> = {
        categoryBreakdown: (record.receiptMetadata.categoryBreakdown || []).slice(0, 20).map((b) => ({
          category: clampString(b.category, 60, 'Outros'),
          amount: nonNegativeNumber(b.amount, 0),
          itemsCount: Math.max(0, Math.min(500, Math.round(nonNegativeNumber(b.itemsCount, 0)))),
        })),
        itemsSummary: (record.receiptMetadata.itemsSummary || []).slice(0, 60).map((it) => ({
          name: clampString(it.name, 140, 'Item'),
          quantity: nonNegativeNumber(it.quantity, 1),
          unit: clampString(it.unit || 'un', 24, 'un'),
          unitPrice: nonNegativeNumber(it.unitPrice, 0),
          lineTotal: nonNegativeNumber(it.lineTotal, 0),
          category: clampString(it.category, 60, 'Outros'),
        })),
      };
      if (record.receiptMetadata.cnpj && record.receiptMetadata.cnpj.trim()) {
        meta.cnpj = clampString(record.receiptMetadata.cnpj, 32);
      }
      if (record.receiptMetadata.purchaseDate && record.receiptMetadata.purchaseDate.trim()) {
        meta.purchaseDate = clampString(record.receiptMetadata.purchaseDate, 32);
      }
      if (record.receiptMetadata.purchaseTime && record.receiptMetadata.purchaseTime.trim()) {
        meta.purchaseTime = clampString(record.receiptMetadata.purchaseTime, 16);
      }
      if (
        typeof record.receiptMetadata.discountTotal === 'number' &&
        Number.isFinite(record.receiptMetadata.discountTotal) &&
        record.receiptMetadata.discountTotal >= 0
      ) {
        meta.discountTotal = nonNegativeNumber(record.receiptMetadata.discountTotal, 0);
      }
      if (record.receiptMetadata.paymentMethod && record.receiptMetadata.paymentMethod.trim()) {
        meta.paymentMethod = clampString(record.receiptMetadata.paymentMethod, 60);
      }
      payload.receiptMetadata = meta;
    }

    try {
      await setDoc(doc(db, path), payload);
      return docId;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
      return docId;
    }
  }

  static async listImportedDocuments(userId: string): Promise<ImportedDocumentRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/importedDocuments`;
    try {
      const snap = await getDocs(
        query(collection(db, path), where('userId', '==', uid), limit(200))
      );
      return snap.docs
        .map((d) => {
          const raw = d.data();
          const rawMeta = raw.receiptMetadata && typeof raw.receiptMetadata === 'object'
            ? (raw.receiptMetadata as Record<string, unknown>)
            : null;
          const receiptMetadata: ImportedDocumentReceiptMetadata | undefined = rawMeta
            ? {
                cnpj: typeof rawMeta.cnpj === 'string' ? rawMeta.cnpj : undefined,
                purchaseDate: typeof rawMeta.purchaseDate === 'string' ? rawMeta.purchaseDate : undefined,
                purchaseTime: typeof rawMeta.purchaseTime === 'string' ? rawMeta.purchaseTime : undefined,
                discountTotal: typeof rawMeta.discountTotal === 'number' ? rawMeta.discountTotal : undefined,
                paymentMethod: typeof rawMeta.paymentMethod === 'string' ? rawMeta.paymentMethod : undefined,
                categoryBreakdown: Array.isArray(rawMeta.categoryBreakdown)
                  ? rawMeta.categoryBreakdown.map((b: Record<string, unknown>) => ({
                      category: String(b?.category || 'Outros') as NonNullable<ImportedDocumentReceiptMetadata['categoryBreakdown']>[number]['category'],
                      amount: finiteNumber(b?.amount ?? b?.totalAmount, 0),
                      itemsCount: finiteNumber(b?.itemsCount, 0),
                    }))
                  : [],
                itemsSummary: Array.isArray(rawMeta.itemsSummary)
                  ? rawMeta.itemsSummary.map((it: Record<string, unknown>) => ({
                      name: String(it?.name || 'Item'),
                      quantity: finiteNumber(it?.quantity, 1),
                      unit: typeof it?.unit === 'string' ? it.unit : 'un',
                      unitPrice: finiteNumber(it?.unitPrice, 0),
                      lineTotal: finiteNumber(it?.lineTotal ?? it?.totalPrice, 0),
                      category: typeof it?.category === 'string' ? it.category : 'Outros',
                    }))
                  : [],
              }
            : undefined;
          return {
            id: String(raw.id || d.id),
            userId: String(raw.userId || uid),
            profileId: String(raw.profileId || ''),
            fileName: String(raw.fileName || 'documento'),
            mimeType: String(raw.mimeType || 'application/octet-stream'),
            sizeBytes: finiteNumber(raw.sizeBytes, 0),
            fileHash: String(raw.fileHash || ''),
            documentType: String(raw.documentType || 'desconhecido') as SmartImportDocumentType,
            establishmentOrInstitution:
              typeof raw.establishmentOrInstitution === 'string'
                ? raw.establishmentOrInstitution
                : undefined,
            documentDate: typeof raw.documentDate === 'string' ? raw.documentDate : undefined,
            periodStart: typeof raw.periodStart === 'string' ? raw.periodStart : undefined,
            periodEnd: typeof raw.periodEnd === 'string' ? raw.periodEnd : undefined,
            statementBalance:
              typeof raw.statementBalance === 'number' && Number.isFinite(raw.statementBalance)
                ? raw.statementBalance
                : undefined,
            processingStatus:
              typeof raw.processingStatus === 'string'
                ? (raw.processingStatus as SmartImportProcessingStatus)
                : 'concluido',
            processingMethod:
              typeof raw.processingMethod === 'string'
                ? (raw.processingMethod as SmartImportProcessingMethod)
                : undefined,
            aiCallsUsed:
              typeof raw.aiCallsUsed === 'number' ? finiteNumber(raw.aiCallsUsed, 0) : undefined,
            estimatedCostBrl:
              typeof raw.estimatedCostBrl === 'number'
                ? finiteNumber(raw.estimatedCostBrl, 0)
                : undefined,
            hasTotalDivergence:
              typeof raw.hasTotalDivergence === 'boolean' ? raw.hasTotalDivergence : undefined,
            errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : undefined,
            reprocessedCount:
              typeof raw.reprocessedCount === 'number'
                ? finiteNumber(raw.reprocessedCount, 0)
                : undefined,
            totalAmount: typeof raw.totalAmount === 'number' ? finiteNumber(raw.totalAmount, 0) : undefined,
            movementsCount:
              typeof raw.movementsCount === 'number' ? finiteNumber(raw.movementsCount, 0) : undefined,
            storagePath: typeof raw.storagePath === 'string' ? raw.storagePath : undefined,
            receiptMetadata,
            extractedProductsCount: finiteNumber(raw.extractedProductsCount, 0),
            extractedExpensesCount: finiteNumber(raw.extractedExpensesCount, 0),
            extractedSalariesCount: finiteNumber(raw.extractedSalariesCount, 0),
            linkedItemIds: Array.isArray(raw.linkedItemIds)
              ? raw.linkedItemIds.map((x) => String(x))
              : [],
            linkedPriceIds: Array.isArray(raw.linkedPriceIds)
              ? raw.linkedPriceIds.map((x) => String(x))
              : [],
            linkedIncomeIds: Array.isArray(raw.linkedIncomeIds)
              ? raw.linkedIncomeIds.map((x) => String(x))
              : [],
            importedAt: String(raw.importedAt || timestampToIso(raw.createdAt)),
            createdAt: timestampToIso(raw.createdAt),
            updatedAt: timestampToIso(raw.updatedAt),
          };
        })
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async deleteImportedDocument(
    userId: string,
    docId: string,
    deleteLinkedRecords = false
  ): Promise<void> {
    assertCanWriteData('Excluir documento importado no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanDocId = sanitizeFirestoreId(docId, 'doc');
    const docPath = `users/${uid}/importedDocuments/${cleanDocId}`;

    try {
      const docRef = doc(db, docPath);
      const snap = await getDoc(docRef);
      const raw = snap.exists() ? snap.data() : null;

      if (deleteLinkedRecords && raw) {
        const linkedItemIds = Array.isArray(raw.linkedItemIds)
          ? raw.linkedItemIds.map((x) => sanitizeFirestoreId(String(x), 'item'))
          : [];
        const linkedPriceIds = Array.isArray(raw.linkedPriceIds)
          ? raw.linkedPriceIds.map((x) => sanitizeFirestoreId(String(x), 'price'))
          : [];
        const linkedIncomeIds = Array.isArray(raw.linkedIncomeIds)
          ? raw.linkedIncomeIds.map((x) => sanitizeFirestoreId(String(x), 'inc'))
          : [];

        await Promise.all([
          ...linkedPriceIds.map((pid) =>
            deleteDoc(doc(db!, `users/${uid}/priceHistory/${pid}`)).catch(() => undefined)
          ),
          ...linkedItemIds.map((iid) =>
            deleteDoc(doc(db!, `users/${uid}/basketItems/${iid}`)).catch(() => undefined)
          ),
          ...linkedIncomeIds.map((rid) =>
            deleteDoc(doc(db!, `users/${uid}/incomeHistory/${rid}`)).catch(() => undefined)
          ),
        ]);
      }

      await deleteDoc(docRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, docPath);
    }
  }

  static async listEstablishmentPreferences(
    userId: string
  ): Promise<EstablishmentPreferenceRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/establishmentPreferences`;
    try {
      const snap = await getDocs(
        query(collection(db, path), where('userId', '==', uid), limit(300))
      );
      return snap.docs.map((d) => {
        const raw = d.data();
        return {
          id: String(raw.id || d.id),
          userId: String(raw.userId || uid),
          matchKey: String(raw.matchKey || ''),
          matchType: raw.matchType === 'cnpj' ? 'cnpj' : 'exact_name',
          displayName: String(raw.displayName || ''),
          establishmentDivision: String(
            raw.establishmentDivision || 'lazer_outros'
          ) as EstablishmentDivisionId,
          confirmedByUser: Boolean(raw.confirmedByUser),
          usageCount: typeof raw.usageCount === 'number' ? raw.usageCount : 1,
          createdAt: timestampToIso(raw.createdAt),
          updatedAt: timestampToIso(raw.updatedAt),
        };
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async saveEstablishmentPreference(
    userId: string,
    pref: EstablishmentPreferenceRecord
  ): Promise<void> {
    assertCanWriteData('Salvar preferência de estabelecimento no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const prefId = sanitizeFirestoreId(pref.id, 'pref');
    const path = `users/${uid}/establishmentPreferences/${prefId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const displayName = clampString(pref.displayName || pref.matchKey, 160, 'Estabelecimento');
      const matchKey = clampString(pref.matchKey, 140, prefId);
      const matchType: 'cnpj' | 'exact_name' = pref.matchType === 'cnpj' ? 'cnpj' : 'exact_name';
      const usageCount = Math.max(
        1,
        Math.min(100000, Math.round(Number(pref.usageCount ?? 1) || 1))
      );

      if (snap.exists()) {
        await updateDoc(ref, {
          displayName,
          establishmentDivision: pref.establishmentDivision,
          confirmedByUser: Boolean(pref.confirmedByUser),
          usageCount,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          id: prefId,
          userId: uid,
          matchKey,
          matchType,
          displayName,
          establishmentDivision: pref.establishmentDivision,
          confirmedByUser: Boolean(pref.confirmedByUser),
          usageCount,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async deleteEstablishmentPreference(userId: string, prefId: string): Promise<void> {
    assertCanWriteData('Excluir preferência de estabelecimento no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanPrefId = sanitizeFirestoreId(prefId, 'pref');
    const path = `users/${uid}/establishmentPreferences/${cleanPrefId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async listProductStandardizations(
    userId: string
  ): Promise<ProductStandardizationRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/productStandardizations`;
    try {
      const snap = await getDocs(
        query(collection(db, path), where('userId', '==', uid), limit(300))
      );
      return snap.docs.map((d) => {
        const raw = d.data();
        const rawSource = String(raw.source || 'user_alias');
        const source: ProductStandardizationSource =
          rawSource === 'user_alias' ||
          rawSource === 'local_rules' ||
          rawSource === 'ai_standardized'
            ? rawSource
            : 'user_alias';
        return {
          id: String(raw.id || d.id),
          userId: String(raw.userId || uid),
          rawPattern: String(raw.rawPattern || ''),
          rawSample: String(raw.rawSample || ''),
          standardizedName: String(raw.standardizedName || ''),
          canonicalProductKey: String(raw.canonicalProductKey || ''),
          canonicalProductLabel: String(raw.canonicalProductLabel || ''),
          brand: typeof raw.brand === 'string' && raw.brand ? raw.brand : undefined,
          productVariant:
            typeof raw.productVariant === 'string' && raw.productVariant
              ? raw.productVariant
              : undefined,
          establishmentDivision:
            typeof raw.establishmentDivision === 'string'
              ? (raw.establishmentDivision as EstablishmentDivisionId)
              : undefined,
          productCategory:
            typeof raw.productCategory === 'string' && raw.productCategory
              ? raw.productCategory
              : undefined,
          source,
          usageCount: typeof raw.usageCount === 'number' ? raw.usageCount : 1,
          createdAt: timestampToIso(raw.createdAt),
          updatedAt: timestampToIso(raw.updatedAt),
        };
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async saveProductStandardization(
    userId: string,
    record: ProductStandardizationRecord
  ): Promise<void> {
    assertCanWriteData('Salvar padronização de produto no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const stdId = sanitizeFirestoreId(record.id, 'pstd');
    const path = `users/${uid}/productStandardizations/${stdId}`;
    const ref = doc(db, path);

    try {
      const snap = await getDoc(ref);
      const rawPattern = clampString(record.rawPattern, 160, stdId);
      const rawSample = clampString(record.rawSample || record.standardizedName, 200, 'Produto');
      const standardizedName = clampString(record.standardizedName, 200, 'Produto');
      const canonicalProductKey = clampString(record.canonicalProductKey, 120, stdId);
      const canonicalProductLabel = clampString(
        record.canonicalProductLabel || standardizedName,
        160,
        standardizedName
      );
      const source: ProductStandardizationSource =
        record.source === 'user_alias' ||
        record.source === 'local_rules' ||
        record.source === 'ai_standardized'
          ? record.source
          : 'user_alias';
      const usageCount = Math.max(
        1,
        Math.min(100000, Math.round(Number(record.usageCount ?? 1) || 1))
      );

      const mutable: Record<string, unknown> = {
        rawSample,
        standardizedName,
        canonicalProductKey,
        canonicalProductLabel,
        source,
        usageCount,
        updatedAt: serverTimestamp(),
      };
      if (typeof record.brand === 'string' && record.brand.trim()) {
        mutable.brand = clampString(record.brand, 100);
      }
      if (typeof record.productVariant === 'string' && record.productVariant.trim()) {
        mutable.productVariant = clampString(record.productVariant, 80);
      }
      if (record.establishmentDivision) {
        mutable.establishmentDivision = record.establishmentDivision;
      }
      if (typeof record.productCategory === 'string' && record.productCategory.trim()) {
        mutable.productCategory = clampString(record.productCategory, 120);
      }

      if (snap.exists()) {
        await updateDoc(ref, mutable);
      } else {
        await setDoc(ref, {
          id: stdId,
          userId: uid,
          rawPattern,
          ...mutable,
          createdAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  static async deleteProductStandardization(userId: string, stdId: string): Promise<void> {
    assertCanWriteData('Excluir padronização de produto no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanStdId = sanitizeFirestoreId(stdId, 'pstd');
    const path = `users/${uid}/productStandardizations/${cleanStdId}`;
    try {
      await deleteDoc(doc(db, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  static async recordConsent(
    userId: string,
    record: Omit<ConsentRecord, 'userId' | 'createdAt' | 'updatedAt'>
  ): Promise<void> {
    assertCanWriteData('Registrar consentimento no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const recordId = sanitizeFirestoreId(record.id, 'consent');
    const path = `users/${uid}/consentRecords/${recordId}`;
    const validSources = ['banner', 'modal', 'privacy_page', 'settings', 'revocation'];
    const source = validSources.includes(record.source) ? record.source : 'modal';

    try {
      await setDoc(doc(db, path), {
        id: recordId,
        userId: uid,
        anonymousConsentId: sanitizeFirestoreId(record.anonymousConsentId, 'cmp'),
        essenciais: true,
        analytics: Boolean(record.analytics),
        marketing: Boolean(record.marketing),
        cmpVersion: clampString(record.cmpVersion, BLUEPRINT_LIMITS.VERSION_MAX, 'v1'),
        policyVersion: clampString(record.policyVersion, BLUEPRINT_LIMITS.VERSION_MAX, POLICY_VERSION),
        source,
        decidedAt: clampString(record.decidedAt || new Date().toISOString(), BLUEPRINT_LIMITS.VERSION_MAX),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  static async listConsentRecords(userId: string): Promise<ConsentRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/consentRecords`;
    try {
      const snap = await getDocs(query(collection(db, path), where('userId', '==', uid)));
      return snap.docs
        .map((d) => {
          const raw = d.data();
          return {
            id: String(raw.id || d.id),
            userId: String(raw.userId || uid),
            anonymousConsentId: String(raw.anonymousConsentId || ''),
            essenciais: true as const,
            analytics: Boolean(raw.analytics),
            marketing: Boolean(raw.marketing),
            cmpVersion: String(raw.cmpVersion || ''),
            policyVersion: String(raw.policyVersion || ''),
            source: (raw.source || 'modal') as ConsentRecord['source'],
            decidedAt: String(raw.decidedAt || timestampToIso(raw.createdAt)),
            createdAt: timestampToIso(raw.createdAt),
            updatedAt: timestampToIso(raw.updatedAt),
          };
        })
        .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async recordTermsAcceptance(
    userId: string,
    params: {
      termsVersion?: string;
      policyVersion?: string;
      acceptanceMethod: TermsAcceptanceRecord['acceptanceMethod'];
      acceptedAt?: string;
    }
  ): Promise<TermsAcceptanceRecord | null> {
    assertCanWriteData('Registrar aceite de termos no Firestore');
    if (!db) return null;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const acceptanceId = sanitizeFirestoreId(`terms_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'terms');
    const path = `users/${uid}/termsAcceptances/${acceptanceId}`;
    const termsVersion = clampString(params.termsVersion || TERMS_VERSION, BLUEPRINT_LIMITS.VERSION_MAX, TERMS_VERSION);
    const policyVersion = clampString(params.policyVersion || POLICY_VERSION, BLUEPRINT_LIMITS.VERSION_MAX, POLICY_VERSION);
    const acceptedAt = clampString(params.acceptedAt || new Date().toISOString(), BLUEPRINT_LIMITS.VERSION_MAX);
    const method =
      params.acceptanceMethod === 'email_register' ||
      params.acceptanceMethod === 'google_signin' ||
      params.acceptanceMethod === 'post_login_gate'
        ? params.acceptanceMethod
        : 'post_login_gate';

    try {
      await setDoc(doc(db, path), {
        id: acceptanceId,
        userId: uid,
        termsVersion,
        policyVersion,
        acceptedTerms: true,
        acceptedPrivacy: true,
        acceptanceMethod: method,
        acceptedAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      termsAcceptedCache.set(`${uid}:${termsVersion}:${policyVersion}`, true);
      return {
        id: acceptanceId,
        userId: uid,
        termsVersion,
        policyVersion,
        acceptedTerms: true,
        acceptedPrivacy: true,
        acceptanceMethod: method,
        acceptedAt,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  static async listTermsAcceptances(userId: string): Promise<TermsAcceptanceRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/termsAcceptances`;
    try {
      const snap = await getDocs(
        query(collection(db, path), where('userId', '==', uid), limit(50))
      );
      return snap.docs
        .map((d) => {
          const raw = d.data();
          return {
            id: String(raw.id || d.id),
            userId: String(raw.userId || uid),
            termsVersion: String(raw.termsVersion || ''),
            policyVersion: String(raw.policyVersion || ''),
            acceptedTerms: Boolean(raw.acceptedTerms),
            acceptedPrivacy: Boolean(raw.acceptedPrivacy),
            acceptanceMethod: (raw.acceptanceMethod || 'post_login_gate') as TermsAcceptanceRecord['acceptanceMethod'],
            acceptedAt: String(raw.acceptedAt || timestampToIso(raw.createdAt)),
            createdAt: timestampToIso(raw.createdAt),
            updatedAt: timestampToIso(raw.updatedAt),
          };
        })
        .sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async hasAcceptedTermsVersion(
    userId: string,
    termsVersion = TERMS_VERSION,
    policyVersion = POLICY_VERSION
  ): Promise<boolean> {
    if (!db) return true;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cacheKey = `${uid}:${termsVersion}:${policyVersion}`;
    if (termsAcceptedCache.get(cacheKey) === true) {
      return true;
    }
    const records = await this.listTermsAcceptances(uid);
    const accepted = records.some(
      (r) =>
        r.acceptedTerms &&
        r.acceptedPrivacy &&
        r.termsVersion === termsVersion &&
        r.policyVersion === policyVersion
    );
    if (accepted) {
      termsAcceptedCache.set(cacheKey, true);
    }
    return accepted;
  }

  static async createPrivacyRequest(
    userId: string,
    params: {
      requestType: PrivacyRightType;
      details: string;
    }
  ): Promise<PrivacyRequestRecord | null> {
    assertCanWriteData('Criar solicitação LGPD no Firestore');
    if (!db) return null;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const requestId = sanitizeFirestoreId(`req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'req');
    const path = `users/${uid}/privacyRequests/${requestId}`;
    const details = clampString(params.details, BLUEPRINT_LIMITS.REQUEST_DETAILS_MAX, 'Solicitação do titular');
    const requestedAt = new Date().toISOString().slice(0, BLUEPRINT_LIMITS.VERSION_MAX);

    try {
      await setDoc(doc(db, path), {
        id: requestId,
        userId: uid,
        requestType: params.requestType,
        status: 'registrada',
        details,
        requestedAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        id: requestId,
        userId: uid,
        requestType: params.requestType,
        status: 'registrada',
        details,
        requestedAt,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  static async listPrivacyRequests(userId: string): Promise<PrivacyRequestRecord[]> {
    if (!db) return [];
    const uid = sanitizeFirestoreId(userId, 'usr');
    const path = `users/${uid}/privacyRequests`;
    try {
      const snap = await getDocs(query(collection(db, path), where('userId', '==', uid)));
      return snap.docs
        .map((d) => {
          const raw = d.data();
          return {
            id: String(raw.id || d.id),
            userId: String(raw.userId || uid),
            requestType: raw.requestType as PrivacyRightType,
            status: (raw.status || 'registrada') as PrivacyRequestRecord['status'],
            details: String(raw.details || ''),
            resolutionNote: typeof raw.resolutionNote === 'string' ? raw.resolutionNote : undefined,
            requestedAt: String(raw.requestedAt || timestampToIso(raw.createdAt)),
            createdAt: timestampToIso(raw.createdAt),
            updatedAt: timestampToIso(raw.updatedAt),
          };
        })
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  static async cancelPrivacyRequest(userId: string, requestId: string): Promise<void> {
    assertCanWriteData('Cancelar solicitação LGPD no Firestore');
    if (!db) return;
    const uid = sanitizeFirestoreId(userId, 'usr');
    const cleanId = sanitizeFirestoreId(requestId, 'req');
    const path = `users/${uid}/privacyRequests/${cleanId}`;
    try {
      await updateDoc(doc(db, path), {
        status: 'cancelada',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  static async exportAllUserDataBundle(
    userId: string,
    accountUser?: UserAccount | null
  ): Promise<UserPrivacyExportBundle> {
    if (!db) {
      throw new Error('Cloud Firestore não está configurado neste ambiente.');
    }
    const uid = sanitizeFirestoreId(userId, 'usr');
    const safeDocs = async (colName: string): Promise<Array<Record<string, unknown>>> => {
      const colPath = `users/${uid}/${colName}`;
      try {
        const snap = await getDocs(query(collection(db!, colPath), where('userId', '==', uid)));
        return snap.docs.map((d) => {
          const data = { ...(d.data() as Record<string, unknown>) };
          if (data.createdAt && typeof (data.createdAt as Timestamp).toDate === 'function') {
            data.createdAt = (data.createdAt as Timestamp).toDate().toISOString();
          }
          if (data.updatedAt && typeof (data.updatedAt as Timestamp).toDate === 'function') {
            data.updatedAt = (data.updatedAt as Timestamp).toDate().toISOString();
          }
          return data;
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, colPath);
      }
    };

    const [
      userPublicSnap,
      userPrivateSnap,
      profiles,
      consumptionGroups,
      basketItems,
      priceHistory,
      incomeHistory,
      importedDocuments,
      establishmentPreferences,
      productStandardizations,
      strategies,
      monthlyClosures,
      consentRecords,
      termsAcceptances,
      privacyRequests,
    ] = await Promise.all([
      getDoc(doc(db, `users/${uid}`)),
      getDoc(doc(db, `users/${uid}/private/account`)),
      safeDocs('profiles'),
      safeDocs('consumptionGroups'),
      safeDocs('basketItems'),
      safeDocs('priceHistory'),
      safeDocs('incomeHistory'),
      safeDocs('importedDocuments').catch(() => []),
      safeDocs('establishmentPreferences').catch(() => []),
      safeDocs('productStandardizations').catch(() => []),
      safeDocs('strategies'),
      safeDocs('monthlyClosures'),
      safeDocs('consentRecords'),
      safeDocs('termsAcceptances'),
      safeDocs('privacyRequests'),
    ]);

    const pub = userPublicSnap.exists() ? userPublicSnap.data() : {};
    const priv = userPrivateSnap.exists() ? userPrivateSnap.data() : {};

    return {
      exportedAt: new Date().toISOString(),
      exportVersion: '1.0.0',
      policyVersion: POLICY_VERSION,
      termsVersion: TERMS_VERSION,
      account: {
        userId: uid,
        email: String(priv.email || accountUser?.email || ''),
        displayName: String(pub.displayName || accountUser?.displayName || ''),
        authProvider: String(pub.authProvider || accountUser?.authProvider || ''),
        emailVerified: accountUser?.emailVerified,
        defaultProfileId: typeof pub.defaultProfileId === 'string' ? pub.defaultProfileId : accountUser?.profileId,
        createdAt: pub.createdAt ? timestampToIso(pub.createdAt) : accountUser?.createdAt,
        lastLoginAt: accountUser?.lastLoginAt,
      },
      profiles: profiles as unknown as FamilyProfile[],
      consumptionGroups: consumptionGroups as unknown as ConsumptionGroup[],
      basketItems: basketItems as unknown as BasketItem[],
      priceHistory: priceHistory as unknown as PriceRecord[],
      incomeHistory: incomeHistory as unknown as IncomeRecord[],
      importedDocuments: importedDocuments as unknown as ImportedDocumentRecord[],
      establishmentPreferences:
        establishmentPreferences as unknown as EstablishmentPreferenceRecord[],
      productStandardizations:
        productStandardizations as unknown as ProductStandardizationRecord[],
      strategies: strategies as UserPrivacyExportBundle['strategies'],
      monthlyClosures: monthlyClosures as unknown as MonthlyClosure[],
      consentRecords: consentRecords as unknown as ConsentRecord[],
      termsAcceptances: termsAcceptances as unknown as TermsAcceptanceRecord[],
      privacyRequests: privacyRequests as unknown as PrivacyRequestRecord[],
    };
  }
}
