import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BasketItem,
  ConsumptionGroup,
  CrossDocumentDuplicateMatch,
  CrossDocumentDuplicateResolution,
  DetectedRecurrenceCandidate,
  EstablishmentDivisionId,
  EstablishmentPreferenceRecord,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedInflowItem,
  ExtractedReceiptTransaction,
  FamilyProfile,
  ImportedDocumentRecord,
  IncomeRecord,
  PriceRecord,
  ProductStandardizationRecord,
  ProfileMode,
  SmartImportBatchResult,
  SmartImportDocumentType,
  SmartImportJobSnapshot,
  SmartImportProcessingMethod,
  SmartImportProcessingStatus,
} from '../types';
import {
  ESTABLISHMENT_DIVISIONS,
  getDivisionDefinition,
  mapSmartCategoryToEstablishmentDivision,
} from '../services/basketCatalog';
import {
  CLIENT_MAX_FILES_PER_BATCH,
  CLIENT_MAX_FILE_BYTES,
  computeFileSha256Hex,
  extractDocumentsBatchViaApi,
  requestAiExpenseCategorySuggestions,
} from '../services/smartImport/client';
import { SMART_IMPORT_PRIMARY_CATEGORIES } from '../services/smartImport/parsers';
import {
  buildSmartImportAreaCommitBundle,
  ConfirmedSmartImportBundle,
} from '../services/smartImport/commitPipeline';
import {
  downloadPrivateImportDocumentFile,
  getPrivateImportDocumentUrl,
  uploadPrivateImportDocument,
} from '../services/documentStorage';
import { getDefaultGroupsForMode } from '../services/storage';
import { DEMO_LOCKED_TOOLTIP } from '../services/demoPermissions';
import { formatIsoDateBR } from '../utils/dates';

export interface SmartImportCommitRetryOptions {
  alreadySavedIds?: {
    groups?: string[];
    items?: string[];
    prices?: string[];
    incomes?: string[];
    documents?: string[];
  };
}

interface CommitSummaryBannerState {
  headline: string;
  totalImportedTransactions: number;
  expensesCount: number;
  inflowsCount: number;
  basketPurchasesCount: number;
  priceQuotesCount: number;
  skippedDuplicatesCount: number;
  ignoredCount: number;
  ignoredReasons: string[];
}

export interface SmartImportViewProps {
  activeProfile: FamilyProfile;
  profileMode: ProfileMode;
  firebaseUid?: string | null;
  isDemo: boolean;
  existingItems: BasketItem[];
  allProfileItems?: BasketItem[];
  existingPrices: PriceRecord[];
  existingIncomeRecords?: IncomeRecord[];
  existingGroups: ConsumptionGroup[];
  importedDocuments: ImportedDocumentRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  activeBackgroundJob?: SmartImportJobSnapshot | null;
  activeBackgroundFiles?: File[];
  backgroundJobError?: string | null;
  onStartBackgroundImportJob?: (params: {
    files: File[];
    hint: 'auto' | 'produtos' | 'despesas' | 'salarios';
    forceReprocessHashes?: string[];
  }) => Promise<SmartImportJobSnapshot | null>;
  onRetryBackgroundImportJob?: (jobId: string) => Promise<SmartImportJobSnapshot | null>;
  onClearBackgroundImportJob?: () => void;
  onLearnEstablishmentPreference?: (params: {
    displayName: string;
    cnpj?: string;
    nextDivision: EstablishmentDivisionId;
  }) => Promise<void>;
  onUndoReconciliation?: (reconciledItemId: string) => Promise<void>;
  onCommitSmartImportBundle: (
    bundle: ConfirmedSmartImportBundle,
    options?: SmartImportCommitRetryOptions
  ) => Promise<void>;
  onDeleteImportedDocument: (docId: string, deleteLinkedRecords: boolean) => Promise<void>;
  onDemoWriteBlocked: (actionLabel: string) => void;
  onNavigateTab?: (tab: 'visao-geral' | 'minha-cesta-familiar' | 'precos-e-historico' | 'renda-e-poder-de-compra') => void;
}

interface UploadQueueItem {
  id: string;
  fileName: string;
  sizeBytes: number;
  kind: 'extrato' | 'nota' | 'auto';
  status: SmartImportProcessingStatus;
  processingMethod?: SmartImportProcessingMethod;
  message?: string;
}

interface PendingDuplicateGateState {
  kind: 'extrato' | 'nota' | 'auto';
  newFiles: File[];
  duplicates: Array<{
    file: File;
    hash: string;
    previousDoc: ImportedDocumentRecord;
  }>;
}

type ReviewSubTab = 'notas' | 'extrato' | 'duplicidades' | 'entradas' | 'recorrencias';

const PROCESSING_METHOD_META: Record<
  SmartImportProcessingMethod,
  { label: string; badgeClass: string }
> = {
  estruturado: {
    label: 'Estruturado · R$ 0',
    badgeClass: 'bg-[#e6f7f5] text-[#00514a]',
  },
  pdf_texto: {
    label: 'PDF Texto Local · R$ 0',
    badgeClass: 'bg-[#e6f7f5] text-[#00514a]',
  },
  ocr_local: {
    label: 'OCR Local · R$ 0',
    badgeClass: 'bg-[#e6f7f5] text-[#00514a]',
  },
  ocr_vision: {
    label: 'OCR Óptico · Vision',
    badgeClass: 'bg-[#eef2ff] text-[#3730a3]',
  },
  ocr_ia: {
    label: 'OCR Legado',
    badgeClass: 'bg-[#f1f4fa] text-[#45464d]',
  },
};

const STATEMENT_ACCEPT = '.pdf,.ofx,.qfx,.csv,.xls,.xlsx,.jpg,.jpeg,.png';
const RECEIPT_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.xml';
const ALL_ACCEPT = '.pdf,.ofx,.qfx,.csv,.xls,.xlsx,.jpg,.jpeg,.png,.webp,.xml';

const STATUS_META: Record<
  SmartImportProcessingStatus,
  { label: string; dotClass: string; textClass: string; bgClass: string }
> = {
  aguardando: {
    label: 'Aguardando processamento',
    dotClass: 'bg-[#76777d]',
    textClass: 'text-[#45464d]',
    bgClass: 'bg-[#f1f4fa]',
  },
  processando: {
    label: 'Processando',
    dotClass: 'bg-[#006a61] animate-pulse',
    textClass: 'text-[#006a61]',
    bgClass: 'bg-[#e6f7f5]',
  },
  concluido: {
    label: 'Concluído',
    dotClass: 'bg-[#006a61]',
    textClass: 'text-[#00514a]',
    bgClass: 'bg-[#e6f7f5]',
  },
  revisao: {
    label: 'Necessita de revisão',
    dotClass: 'bg-[#b45309]',
    textClass: 'text-[#92400e]',
    bgClass: 'bg-[#fef3c7]',
  },
  falha: {
    label: 'Falha no processamento',
    dotClass: 'bg-[#ba1a1a]',
    textClass: 'text-[#93000a]',
    bgClass: 'bg-[#ffdad6]',
  },
};

const DOC_TYPE_LABELS: Record<SmartImportDocumentType, string> = {
  nota_fiscal_imagem: 'Nota fiscal (Imagem)',
  nota_fiscal_pdf: 'Nota fiscal (PDF)',
  nota_fiscal_xml: 'Nota fiscal (XML)',
  extrato_ofx: 'Extrato bancário (OFX)',
  extrato_csv: 'Extrato bancário (CSV)',
  extrato_xls: 'Extrato bancário (XLS)',
  extrato_xlsx: 'Extrato bancário (XLSX)',
  extrato_excel: 'Extrato bancário (Excel)',
  extrato_pdf: 'Extrato bancário (PDF)',
  extrato_imagem: 'Extrato bancário (Imagem)',
  contracheque_imagem: 'Contracheque (Imagem)',
  contracheque_pdf: 'Contracheque (PDF)',
  contracheque_planilha: 'Contracheque (Planilha)',
  lista_produtos_csv: 'Lista de produtos (CSV)',
  lista_produtos_excel: 'Lista de produtos (Excel)',
  lista_produtos_texto: 'Lista de produtos (Texto)',
  desconhecido: 'Documento financeiro',
};

const DEMO_SAMPLE_DOCUMENTS: ImportedDocumentRecord[] = [
  {
    id: 'demo-doc-nota-1',
    userId: 'demo',
    profileId: 'demo',
    fileName: 'cupom-supermercado-exemplo.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 384200,
    fileHash: 'demo-hash-nota-1',
    documentType: 'nota_fiscal_imagem',
    establishmentOrInstitution: 'Supermercado Modelo (Demonstração)',
    documentDate: '2026-03-14',
    processingStatus: 'concluido',
    processingMethod: 'ocr_local',
    aiCallsUsed: 0,
    totalAmount: 47,
    movementsCount: 1,
    extractedProductsCount: 5,
    extractedExpensesCount: 1,
    extractedSalariesCount: 0,
    linkedItemIds: ['demo-receipt-1'],
    linkedPriceIds: ['dp-1', 'dp-2', 'dp-3', 'dp-4', 'dp-5'],
    linkedIncomeIds: [],
    importedAt: '2026-03-14T18:22:00.000Z',
    receiptMetadata: {
      cnpj: '12.345.678/0001-90',
      purchaseDate: '2026-03-14',
      purchaseTime: '18:14',
      discountTotal: 2.5,
      paymentMethod: 'PIX',
      categoryBreakdown: [
        { category: 'Supermercado', amount: 40, itemsCount: 3 },
        { category: 'Compras', amount: 7, itemsCount: 2 },
      ],
      itemsSummary: [
        { name: 'Arroz Tipo 1 5kg', quantity: 1, unit: 'pct', unitPrice: 25, lineTotal: 25, category: 'Supermercado' },
        { name: 'Feijão Carioca 1kg', quantity: 1, unit: 'kg', unitPrice: 9, lineTotal: 9, category: 'Supermercado' },
        { name: 'Leite Integral 1L', quantity: 1, unit: 'L', unitPrice: 6, lineTotal: 6, category: 'Supermercado' },
        { name: 'Sabonete 90g', quantity: 1, unit: 'un', unitPrice: 4, lineTotal: 4, category: 'Compras' },
        { name: 'Detergente Líquido 500ml', quantity: 1, unit: 'un', unitPrice: 3, lineTotal: 3, category: 'Compras' },
      ],
    },
  },
  {
    id: 'demo-doc-extrato-1',
    userId: 'demo',
    profileId: 'demo',
    fileName: 'extrato-marco-2026.ofx',
    mimeType: 'application/x-ofx',
    sizeBytes: 52480,
    fileHash: 'demo-hash-extrato-1',
    documentType: 'extrato_ofx',
    establishmentOrInstitution: 'Conta Corrente Modelo (Demonstração)',
    documentDate: '2026-03-31',
    periodStart: '2026-03-01',
    periodEnd: '2026-03-31',
    statementBalance: 3840.25,
    processingStatus: 'concluido',
    processingMethod: 'estruturado',
    aiCallsUsed: 0,
    totalAmount: 2485.4,
    movementsCount: 18,
    extractedProductsCount: 0,
    extractedExpensesCount: 16,
    extractedSalariesCount: 2,
    linkedItemIds: ['demo-exp-1', 'demo-exp-2', 'demo-exp-3'],
    linkedPriceIds: [],
    linkedIncomeIds: ['demo-inc-1'],
    importedAt: '2026-03-31T20:10:00.000Z',
  },
];

function formatBRL(value: number | null | undefined): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateTimeBR(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return formatIsoDateBR(iso);
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

export const SmartImportView: React.FC<SmartImportViewProps> = ({
  activeProfile,
  profileMode,
  firebaseUid,
  isDemo,
  existingItems,
  allProfileItems,
  existingPrices,
  existingIncomeRecords = [],
  existingGroups,
  importedDocuments,
  establishmentPreferences = [],
  productStandardizations = [],
  activeBackgroundJob = null,
  activeBackgroundFiles = [],
  backgroundJobError = null,
  onStartBackgroundImportJob,
  onRetryBackgroundImportJob,
  onClearBackgroundImportJob,
  onLearnEstablishmentPreference,
  onUndoReconciliation,
  onCommitSmartImportBundle,
  onDeleteImportedDocument,
  onDemoWriteBlocked,
  onNavigateTab,
}) => {
  const statementInputRef = useRef<HTMLInputElement | null>(null);
  const receiptInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const hydratedJobIdRef = useRef<string | null>(null);
  const commitInFlightRef = useRef<boolean>(false);
  const committedIdsRef = useRef<{
    groups: Set<string>;
    items: Set<string>;
    prices: Set<string>;
    incomes: Set<string>;
    documents: Set<string>;
  }>({
    groups: new Set(),
    items: new Set(),
    prices: new Set(),
    incomes: new Set(),
    documents: new Set(),
  });

  const [isDragging, setIsDragging] = useState(false);
  const [isLocalProcessing, setIsLocalProcessing] = useState(false);
  const [isSuggestingAi, setIsSuggestingAi] = useState(false);
  const [isSavingCommit, setIsSavingCommit] = useState(false);
  const [hasPartialSavePending, setHasPartialSavePending] = useState(false);
  const [commitInlineError, setCommitInlineError] = useState<string | null>(null);
  const [reprocessingDocId, setReprocessingDocId] = useState<string | null>(null);
  const [undoingItemId, setUndoingItemId] = useState<string | null>(null);
  const [queueItems, setQueueItems] = useState<UploadQueueItem[]>([]);
  const [pendingDuplicateGate, setPendingDuplicateGate] =
    useState<PendingDuplicateGateState | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [commitSummaryBanner, setCommitSummaryBanner] = useState<CommitSummaryBannerState | null>(null);

  // Evita fechamento acidental da aba enquanto a gravação no banco de dados está em andamento
  useEffect(() => {
    if (!isSavingCommit) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = 'Salvamento da importação em andamento. Deseja realmente sair?';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isSavingCommit]);

  const resetCommitProgressRefs = () => {
    committedIdsRef.current = {
      groups: new Set(),
      items: new Set(),
      prices: new Set(),
      incomes: new Set(),
      documents: new Set(),
    };
    setHasPartialSavePending(false);
    setCommitInlineError(null);
  };

  // Estado da revisão do lote atual (SEMPRE exige confirmação explícita do usuário)
  const [batchResult, setBatchResult] = useState<SmartImportBatchResult | null>(null);
  const [receiptsState, setReceiptsState] = useState<ExtractedReceiptTransaction[]>([]);
  const [expensesState, setExpensesState] = useState<ExtractedExpenseItem[]>([]);
  const [inflowsState, setInflowsState] = useState<ExtractedInflowItem[]>([]);
  const [recurrencesState, setRecurrencesState] = useState<DetectedRecurrenceCandidate[]>([]);
  const [crossMatchesState, setCrossMatchesState] = useState<CrossDocumentDuplicateMatch[]>([]);
  const [storagePathsByDocId, setStoragePathsByDocId] = useState<Record<string, string>>({});
  const [expandedReceiptIds, setExpandedReceiptIds] = useState<Record<string, boolean>>({});
  const [reviewSubTab, setReviewSubTab] = useState<ReviewSubTab>('notas');
  const [confirmedQuickExpenseIds, setConfirmedQuickExpenseIds] = useState<Record<string, boolean>>({});
  const [editingQuickExpenseId, setEditingQuickExpenseId] = useState<string | null>(null);
  const [editingExpenseRowId, setEditingExpenseRowId] = useState<string | null>(null);
  const [expenseSearchQuery, setExpenseSearchQuery] = useState('');
  const [expenseFilterMode, setExpenseFilterMode] = useState<'todos' | 'revisar' | 'ignorados'>('todos');
  const [expandedIgnoredDocIds, setExpandedIgnoredDocIds] = useState<Record<string, boolean>>({});

  // Estado do Histórico de Importações
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'todos' | SmartImportProcessingStatus>('todos');
  const [inspectDoc, setInspectDoc] = useState<ImportedDocumentRecord | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    doc: ImportedDocumentRecord;
    url: string;
    loading: boolean;
    error?: string;
  } | null>(null);
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<ImportedDocumentRecord | null>(null);
  const [deleteAlsoLinked, setDeleteAlsoLinked] = useState(true);
  const [isDeletingDoc, setIsDeletingDoc] = useState(false);

  const isBackgroundJobRunning = Boolean(
    activeBackgroundJob &&
      (activeBackgroundJob.status === 'aguardando' || activeBackgroundJob.status === 'processando')
  );
  const isProcessing = isLocalProcessing || isBackgroundJobRunning;

  const profileItemsPool = allProfileItems || existingItems;

  const displayedHistory = isDemo ? DEMO_SAMPLE_DOCUMENTS : importedDocuments;

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return displayedHistory.filter((doc) => {
      if (historyStatusFilter !== 'todos') {
        const docStatus = doc.processingStatus || 'concluido';
        if (docStatus !== historyStatusFilter) return false;
      }
      if (!q) return true;
      return (
        doc.fileName.toLowerCase().includes(q) ||
        (doc.establishmentOrInstitution || '').toLowerCase().includes(q) ||
        (DOC_TYPE_LABELS[doc.documentType] || '').toLowerCase().includes(q)
      );
    });
  }, [displayedHistory, historySearch, historyStatusFilter]);

  const pendingFieldMessages = useMemo(() => {
    const messages: string[] = [];
    if (batchResult?.warnings) {
      messages.push(...batchResult.warnings);
    }
    for (const r of receiptsState) {
      if (r.missingFields.length > 0) {
        messages.push(`Nota "${r.establishment || r.sourceFileName}": conferir ${r.missingFields.join(', ')}`);
      }
    }
    for (const e of expensesState) {
      if (e.included && e.missingFields.length > 0) {
        messages.push(`Despesa "${e.description}": conferir ${e.missingFields.join(', ')}`);
      }
    }
    return messages;
  }, [batchResult, receiptsState, expensesState]);

  // Hidrata o lote de revisão (sem auto-commit!) quando o processamento em segundo plano termina
  const hydrateBatchResultForReview = async (
    result: SmartImportBatchResult,
    sourceFiles: File[],
    kind: 'extrato' | 'nota' | 'auto' = 'auto'
  ) => {
    const nextStoragePaths: Record<string, string> = {};
    if (firebaseUid && sourceFiles.length > 0) {
      await Promise.all(
        result.documents.map(async (docSummary, idx) => {
          if (docSummary.duplicateOfDocId) return;
          const matchingFile =
            sourceFiles.find((f) => f.name === docSummary.fileName) || sourceFiles[idx];
          if (!matchingFile) return;
          const uploaded = await uploadPrivateImportDocument({
            userId: firebaseUid,
            docId: docSummary.id,
            file: matchingFile,
          });
          if (uploaded.storagePath) {
            nextStoragePaths[docSummary.id] = uploaded.storagePath;
          }
        })
      );
    }

    const nextReceipts = result.receipts || [];
    const nextExpenses = (result.expenses || []).filter((e) => e.movementType !== 'credito');
    const nextInflows = result.inflows || [];
    const nextCrossMatches = result.crossMatches || [];

    resetCommitProgressRefs();
    setCommitSummaryBanner(null);
    setStoragePathsByDocId(nextStoragePaths);
    setBatchResult(result);
    setReceiptsState(nextReceipts);
    setExpensesState(nextExpenses);
    setInflowsState(nextInflows);
    setRecurrencesState(result.recurrences || []);
    setCrossMatchesState(nextCrossMatches);
    setConfirmedQuickExpenseIds({});
    setEditingQuickExpenseId(null);

    setQueueItems(
      result.documents.map((d) => ({
        id: d.id,
        fileName: d.fileName,
        sizeBytes: d.sizeBytes,
        kind,
        status:
          d.processingStatus ||
          (d.status === 'erro' ? 'falha' : d.warnings.length > 0 ? 'revisao' : 'concluido'),
        processingMethod: d.processingMethod,
        message: d.errorMessage || d.warnings[0],
      }))
    );

    if (nextCrossMatches.length > 0) {
      setReviewSubTab('duplicidades');
    } else if (nextReceipts.length > 0) {
      setReviewSubTab('notas');
      setExpandedReceiptIds({ [nextReceipts[0].id]: true });
    } else if (nextExpenses.length > 0) {
      setReviewSubTab('extrato');
    } else if (nextInflows.length > 0) {
      setReviewSubTab('entradas');
    }
  };

  // Observa conclusão do job assíncrono em segundo plano vindo do App.tsx
  useEffect(() => {
    if (!activeBackgroundJob || isDemo) return;
    if (activeBackgroundJob.status === 'falha' && activeBackgroundJob.errorMessage) {
      setErrorBanner(activeBackgroundJob.errorMessage);
      return;
    }
    if (
      (activeBackgroundJob.status === 'concluido' || activeBackgroundJob.status === 'revisao') &&
      activeBackgroundJob.result &&
      hydratedJobIdRef.current !== activeBackgroundJob.jobId
    ) {
      hydratedJobIdRef.current = activeBackgroundJob.jobId;
      void hydrateBatchResultForReview(activeBackgroundJob.result, activeBackgroundFiles, 'auto');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBackgroundJob, activeBackgroundFiles, isDemo]);

  useEffect(() => {
    if (backgroundJobError) {
      setErrorBanner(backgroundJobError);
    }
  }, [backgroundJobError]);

  const dispatchFilesToQueue = async (
    files: File[],
    kind: 'extrato' | 'nota' | 'auto',
    forceReprocessHashes: string[] = []
  ) => {
    if (files.length === 0) return;
    setErrorBanner(null);
    setSuccessBanner(null);
    setPendingDuplicateGate(null);

    const hint = kind === 'extrato' ? 'despesas' : kind === 'nota' ? 'produtos' : 'auto';

    if (onStartBackgroundImportJob) {
      setIsLocalProcessing(true);
      try {
        hydratedJobIdRef.current = null;
        await onStartBackgroundImportJob({
          files,
          hint,
          forceReprocessHashes,
        });
      } catch (err) {
        setErrorBanner(
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível enviar os documentos para a fila de processamento.'
        );
      } finally {
        setIsLocalProcessing(false);
      }
      return;
    }

    // Fallback síncrono se o container não injetou fila assíncrona
    setIsLocalProcessing(true);
    setQueueItems(
      files.map((file, idx) => ({
        id: `q-${Date.now()}-${idx}`,
        fileName: file.name,
        sizeBytes: file.size,
        kind,
        status: 'processando',
      }))
    );

    try {
      const result = await extractDocumentsBatchViaApi({
        files,
        hint,
        existingItems,
        existingPrices,
        establishmentPreferences,
        productStandardizations,
        existingDocumentHashes: importedDocuments
          .filter((d) => Boolean(d.fileHash))
          .map((d) => ({
            id: d.id,
            fileName: d.fileName,
            fileHash: d.fileHash,
            importedAt: d.importedAt,
          })),
        forceReprocessHashes,
      });
      await hydrateBatchResultForReview(result, files, kind);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível processar os documentos enviados.';
      setErrorBanner(msg);
      setQueueItems((prev) => prev.map((q) => ({ ...q, status: 'falha', message: msg })));
    } finally {
      setIsLocalProcessing(false);
    }
  };

  const handleFilesSelected = async (
    rawFiles: FileList | File[] | null,
    kind: 'extrato' | 'nota' | 'auto'
  ) => {
    if (isDemo) {
      onDemoWriteBlocked('Importar extratos bancários ou notas fiscais');
      return;
    }
    if (!rawFiles || rawFiles.length === 0) return;

    const files = Array.from(rawFiles);
    if (files.length > CLIENT_MAX_FILES_PER_BATCH) {
      setErrorBanner(`Envie no máximo ${CLIENT_MAX_FILES_PER_BATCH} arquivos por vez.`);
      return;
    }
    const oversized = files.find((f) => f.size > CLIENT_MAX_FILE_BYTES);
    if (oversized) {
      setErrorBanner(
        `O arquivo "${oversized.name}" ultrapassa o limite de ${Math.round(CLIENT_MAX_FILE_BYTES / (1024 * 1024))} MB.`
      );
      return;
    }

    setErrorBanner(null);
    setSuccessBanner(null);

    // Bloqueio imediato de arquivo duplicado por hash SHA-256 (custo R$ 0 em OCR/IA)
    const docsByHash = new Map<string, ImportedDocumentRecord>();
    for (const docRec of importedDocuments) {
      if (docRec.fileHash) {
        docsByHash.set(docRec.fileHash.toLowerCase(), docRec);
      }
    }

    if (docsByHash.size > 0) {
      const hashed = await Promise.all(
        files.map(async (file) => ({
          file,
          hash: await computeFileSha256Hex(file),
        }))
      );
      const duplicates: PendingDuplicateGateState['duplicates'] = [];
      const newFiles: File[] = [];
      for (const entry of hashed) {
        const prev = entry.hash ? docsByHash.get(entry.hash.toLowerCase()) : undefined;
        if (prev) {
          duplicates.push({ file: entry.file, hash: entry.hash, previousDoc: prev });
        } else {
          newFiles.push(entry.file);
        }
      }

      if (duplicates.length > 0) {
        setPendingDuplicateGate({ kind, newFiles, duplicates });
        return;
      }
    }

    await dispatchFilesToQueue(files, kind, []);
  };

  // Reprocessamento a partir do Histórico (baixa original do Storage privado e força reprocessamento)
  const handleReprocessHistoryDocument = async (docRec: ImportedDocumentRecord) => {
    if (isDemo) {
      onDemoWriteBlocked('Reprocessar documento do histórico');
      return;
    }
    if (!firebaseUid || !docRec.storagePath) {
      setErrorBanner(
        `O arquivo original de "${docRec.fileName}" não está salvo no Storage privado. Envie-o novamente acima e clique em "Reprocessar mesmo assim".`
      );
      return;
    }
    setReprocessingDocId(docRec.id);
    setErrorBanner(null);
    try {
      const downloadedFile = await downloadPrivateImportDocumentFile({
        userId: firebaseUid,
        storagePath: docRec.storagePath,
        fileName: docRec.fileName,
        mimeType: docRec.mimeType,
      });
      await dispatchFilesToQueue(
        [downloadedFile],
        docRec.documentType.startsWith('nota_') ? 'nota' : 'extrato',
        docRec.fileHash ? [docRec.fileHash] : []
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : 'Não foi possível baixar o arquivo original para reprocessamento.'
      );
    } finally {
      setReprocessingDocId(null);
    }
  };

  // Desfazer conciliação sem destruir histórico
  const handleTriggerUndoReconciliation = async (reconciledItemId: string) => {
    if (isDemo) {
      onDemoWriteBlocked('Desfazer conciliação de compra');
      return;
    }
    if (!onUndoReconciliation) return;
    setUndoingItemId(reconciledItemId);
    setErrorBanner(null);
    try {
      await onUndoReconciliation(reconciledItemId);
      setSuccessBanner('Conciliação desfeita com segurança. A compra original foi restaurada.');
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Não foi possível desfazer a conciliação.'
      );
    } finally {
      setUndoingItemId(null);
    }
  };

  // Mapeia itens conciliados restauráveis vinculados a cada documento no histórico
  const restorableItemByDocId = useMemo(() => {
    const map = new Map<string, BasketItem>();
    for (const item of profileItemsPool) {
      if (!item.reconciliationAudit?.restorable) continue;
      if (item.isArchived) continue;
      const docIds = [
        item.reconciliationAudit.reconciledByDocId,
        ...(item.linkedDocumentIds || []),
      ].filter((id): id is string => Boolean(id));
      for (const docId of docIds) {
        if (!map.has(docId)) {
          map.set(docId, item);
        }
      }
    }
    return map;
  }, [profileItemsPool]);

  // Cards de Revisão Simplificada (itens incertos, divergências matemáticas e conciliações de média confiança)
  const quickReviewUncertainExpenses = useMemo(
    () =>
      expensesState.filter(
        (e) =>
          e.included &&
          !e.isInternalTransfer &&
          !e.isCardBillPayment &&
          !confirmedQuickExpenseIds[e.id] &&
          (e.needsReview ||
            e.establishmentDivision === 'nao_identificado' ||
            e.categoryConfidence === 'baixa' ||
            e.category === 'Outros' ||
            e.category === 'Outros gastos')
      ),
    [expensesState, confirmedQuickExpenseIds]
  );

  const quickReviewDivergentReceipts = useMemo(
    () => receiptsState.filter((r) => r.included && r.hasTotalDivergence),
    [receiptsState]
  );

  const quickReviewMediumMatches = useMemo(
    () => crossMatchesState.filter((m) => m.confidenceTier === 'media'),
    [crossMatchesState]
  );

  const quickReviewTotalCount =
    quickReviewUncertainExpenses.length +
    quickReviewDivergentReceipts.length +
    quickReviewMediumMatches.length;

  const statementPeriodSummaries = useMemo(
    () =>
      (batchResult?.documents || []).filter(
        (d) => d.periodStart || d.periodEnd || typeof d.statementBalance === 'number'
      ),
    [batchResult]
  );

  // Cálculo em tempo real dos totais a integrar (sempre refletindo resoluções anti-duplicidade)
  const livePreviewStats = useMemo(() => {
    const mergedReceiptIds = new Set<string>();
    const skippedReceiptIds = new Set<string>();

    for (const match of crossMatchesState) {
      if (match.resolution === 'merge_enrich') {
        mergedReceiptIds.add(match.receiptId);
      } else if (match.resolution === 'skip_receipt') {
        skippedReceiptIds.add(match.receiptId);
      }
    }

    const activeReceipts = receiptsState.filter(
      (r) =>
        r.included &&
        r.totalAmount !== null &&
        r.totalAmount > 0 &&
        !mergedReceiptIds.has(r.id) &&
        !skippedReceiptIds.has(r.id)
    );
    const activeExpenses = expensesState.filter(
      (e) =>
        e.included &&
        !e.isInternalTransfer &&
        !e.isCardBillPayment &&
        e.movementType !== 'credito' &&
        e.amount !== null &&
        e.amount > 0
    );
    const activeInflows = inflowsState.filter(
      (i) => i.confirmed && !i.isInternalTransfer && i.amount !== null && i.amount > 0
    );
    const priceHistoryItemsCount = receiptsState
      .filter((r) => r.included && !skippedReceiptIds.has(r.id))
      .reduce((acc, r) => acc + r.items.filter((it) => it.updatePriceHistory).length, 0);

    const totalExpensesAmount =
      activeReceipts.reduce((sum, r) => sum + (r.totalAmount || 0), 0) +
      activeExpenses.reduce((sum, e) => sum + (e.amount || 0), 0);

    const totalInflowsAmount = activeInflows.reduce((sum, i) => sum + (i.amount || 0), 0);

    return {
      receiptTransactionsCount: activeReceipts.length,
      mergedReceiptsCount: mergedReceiptIds.size,
      statementExpensesCount: activeExpenses.length,
      inflowsCount: activeInflows.length,
      priceHistoryItemsCount,
      totalExpensesAmount,
      totalInflowsAmount,
    };
  }, [receiptsState, expensesState, inflowsState, crossMatchesState]);

  const handleAiCategorizePending = async () => {
    if (isDemo) {
      onDemoWriteBlocked('Classificar despesas por regras');
      return;
    }
    const candidates = expensesState.filter(
      (e) =>
        !e.isInternalTransfer &&
        !e.isCardBillPayment &&
        (e.category === 'Outros' || e.category === 'Outros gastos' || e.categoryConfidence !== 'alta')
    );
    if (candidates.length === 0) return;

    setIsSuggestingAi(true);
    setErrorBanner(null);
    try {
      const suggestions = await requestAiExpenseCategorySuggestions(
        candidates.map((c) => ({
          id: c.id,
          description: c.description,
          amount: c.amount,
          institution: c.institution,
        }))
      );
      const map = new Map(suggestions.map((s) => [s.id, s]));
      setExpensesState((prev) =>
        prev.map((e) => {
          const hit = map.get(e.id);
          if (!hit) return e;
          return {
            ...e,
            category: hit.category,
            categoryConfidence: hit.confidence,
            categoryReason: hit.reason,
            isAiSuggestion: true,
            needsReview: false,
          };
        })
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Falha ao obter sugestões de categorização.'
      );
    } finally {
      setIsSuggestingAi(false);
    }
  };

  const handleConfirmIntegration = async () => {
    if (isDemo) {
      onDemoWriteBlocked('Integrar movimentações importadas');
      return;
    }
    if (!batchResult) return;
    // Bloqueio síncrono contra cliques duplos ou requisições concorrentes
    if (commitInFlightRef.current) return;
    commitInFlightRef.current = true;

    setIsSavingCommit(true);
    setErrorBanner(null);
    setCommitInlineError(null);
    try {
      const bundle = buildSmartImportAreaCommitBundle({
        baseProfile: activeProfile,
        mode: profileMode,
        receipts: receiptsState,
        expenses: expensesState,
        recurrences: recurrencesState,
        inflows: inflowsState,
        crossMatches: crossMatchesState,
        documents: batchResult.documents,
        storagePathsByDocId,
        existingItems,
        existingIncomeRecords,
        existingGroups,
        defaultGroupsForMode: getDefaultGroupsForMode(profileMode),
      });

      const hasAnythingToSave =
        bundle.itemsToSave.length > 0 ||
        bundle.priceRecordsToSave.length > 0 ||
        bundle.incomeRecordsToSave.length > 0 ||
        bundle.importedDocuments.length > 0;

      if (!hasAnythingToSave) {
        const dupCount = bundle.stats.skippedDuplicatesCount || 0;
        const msg =
          dupCount > 0
            ? `Todas as ${dupCount} movimentação(ões) deste documento já estavam registradas no seu controle financeiro. Nenhum registro duplicado foi criado.`
            : 'Nenhuma movimentação selecionada para integração. Marque ao menos uma despesa, nota fiscal ou entrada antes de confirmar.';
        setCommitInlineError(msg);
        setErrorBanner(msg);
        return;
      }

      const alreadySavedIds = {
        groups: Array.from(committedIdsRef.current.groups),
        items: Array.from(committedIdsRef.current.items),
        prices: Array.from(committedIdsRef.current.prices),
        incomes: Array.from(committedIdsRef.current.incomes),
        documents: Array.from(committedIdsRef.current.documents),
      };

      await onCommitSmartImportBundle(bundle, { alreadySavedIds });

      const expensesRegistered =
        (bundle.stats.consolidatedReceiptsCount || 0) +
        bundle.stats.newExpensesCount +
        bundle.stats.confirmedRecurrencesCount;
      const inflowsRegistered = bundle.stats.confirmedInflowsCount || 0;
      const totalImportedTransactions =
        bundle.stats.totalImportedTransactionsCount ?? expensesRegistered + inflowsRegistered;
      const basketPurchasesCount = bundle.stats.basketPurchasesCount ?? expensesRegistered;
      const skippedDuplicatesCount = bundle.stats.skippedDuplicatesCount || 0;
      const ignoredCount =
        (bundle.stats.ignoredTransfersCount || 0) +
        (bundle.stats.ignoredCardBillsCount || 0) +
        (bundle.stats.ignoredUncheckedCount || 0) +
        skippedDuplicatesCount;

      setCommitSummaryBanner({
        headline:
          'Importação concluída! Suas movimentações foram integradas ao controle financeiro.',
        totalImportedTransactions,
        expensesCount: expensesRegistered,
        inflowsCount: inflowsRegistered,
        basketPurchasesCount,
        priceQuotesCount: bundle.stats.newPriceQuotesCount,
        skippedDuplicatesCount,
        ignoredCount,
        ignoredReasons: bundle.stats.ignoredReasons || [],
      });
      setSuccessBanner(null);

      resetCommitProgressRefs();
      setBatchResult(null);
      setReceiptsState([]);
      setExpensesState([]);
      setInflowsState([]);
      setRecurrencesState([]);
      setCrossMatchesState([]);
      setQueueItems([]);
      setConfirmedQuickExpenseIds({});
      setEditingQuickExpenseId(null);
      onClearBackgroundImportJob?.();
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      // Se houve salvamento parcial no Firestore, memoriza os IDs já gravados para que
      // o retry salve apenas os pendentes sem duplicar nada.
      const maybePersistErr = err as {
        result?: {
          savedGroupIds?: string[];
          savedItemIds?: string[];
          savedPriceIds?: string[];
          savedIncomeIds?: string[];
          savedDocumentIds?: string[];
        };
      };
      if (maybePersistErr?.result) {
        for (const id of maybePersistErr.result.savedGroupIds || []) {
          committedIdsRef.current.groups.add(id);
        }
        for (const id of maybePersistErr.result.savedItemIds || []) {
          committedIdsRef.current.items.add(id);
        }
        for (const id of maybePersistErr.result.savedPriceIds || []) {
          committedIdsRef.current.prices.add(id);
        }
        for (const id of maybePersistErr.result.savedIncomeIds || []) {
          committedIdsRef.current.incomes.add(id);
        }
        for (const id of maybePersistErr.result.savedDocumentIds || []) {
          committedIdsRef.current.documents.add(id);
        }
        const totalAlreadySaved =
          committedIdsRef.current.items.size +
          committedIdsRef.current.incomes.size +
          committedIdsRef.current.prices.size;
        if (totalAlreadySaved > 0) {
          setHasPartialSavePending(true);
        }
      }

      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : 'Erro ao salvar e integrar os lançamentos confirmados. Seus dados da revisão foram preservados — tente novamente.';
      setCommitInlineError(message);
      setErrorBanner(message);
    } finally {
      commitInFlightRef.current = false;
      setIsSavingCommit(false);
    }
  };

  const handleOpenOriginalDocument = async (docRec: ImportedDocumentRecord) => {
    if (isDemo) {
      onDemoWriteBlocked('Consultar documento original');
      return;
    }
    if (!firebaseUid || !docRec.storagePath) {
      setPreviewDoc({
        doc: docRec,
        url: '',
        loading: false,
        error:
          'Este registro foi importado sem arquivamento no Storage privado (apenas metadados extraídos).',
      });
      return;
    }

    setPreviewDoc({ doc: docRec, url: '', loading: true });
    try {
      const url = await getPrivateImportDocumentUrl(firebaseUid, docRec.storagePath);
      setPreviewDoc({ doc: docRec, url, loading: false });
    } catch (err) {
      setPreviewDoc({
        doc: docRec,
        url: '',
        loading: false,
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar o documento original.',
      });
    }
  };

  const handleConfirmDeleteDocument = async () => {
    if (!deleteTargetDoc) return;
    if (isDemo) {
      onDemoWriteBlocked('Excluir documento do histórico');
      return;
    }
    setIsDeletingDoc(true);
    try {
      await onDeleteImportedDocument(deleteTargetDoc.id, deleteAlsoLinked);
      setDeleteTargetDoc(null);
      setSuccessBanner(
        deleteAlsoLinked
          ? 'Documento original e lançamentos vinculados excluídos com sucesso.'
          : 'Documento excluído do histórico. Os lançamentos já integrados foram preservados.'
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Erro ao excluir documento importado.'
      );
    } finally {
      setIsDeletingDoc(false);
    }
  };

  const updateCrossMatchResolution = (
    matchId: string,
    resolution: CrossDocumentDuplicateResolution
  ) => {
    setCrossMatchesState((prev) =>
      prev.map((m) => (m.id === matchId ? { ...m, resolution } : m))
    );
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Hidden File Inputs */}
      <input
        ref={statementInputRef}
        type="file"
        multiple
        accept={STATEMENT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files, 'extrato');
          e.target.value = '';
        }}
      />
      <input
        ref={receiptInputRef}
        type="file"
        multiple
        accept={RECEIPT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files, 'nota');
          e.target.value = '';
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files, 'nota');
          e.target.value = '';
        }}
      />

      {/* Hero Editorial Card */}
      <section className="rounded-2xl bg-[#ffffff] border border-[#dce9ff] p-5 sm:p-7 shadow-[0_1px_2px_rgba(11,28,48,0.04)]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="max-w-2xl space-y-2.5">
            <div className="text-[11px] font-mono font-semibold uppercase tracking-widest text-[#006a61]">
              IMPORTAÇÃO INTELIGENTE · EXTRATOS E NOTAS FISCAIS
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#0b1c30] leading-tight">
              Deixe o IPCA-Minha Casa organizar suas finanças para você.
            </h1>
            <p className="text-sm sm:text-[15px] text-[#45464d] leading-relaxed">
              Envie seu extrato bancário ou uma nota fiscal e deixe o sistema ler, validar saldos e
              organizar suas movimentações automaticamente.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row gap-2.5 shrink-0">
            <button
              type="button"
              disabled={isProcessing}
              title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Enviar extrato bancário (PDF, OFX, CSV, XLS, XLSX ou imagem)'}
              onClick={() => {
                if (isDemo) {
                  onDemoWriteBlocked('Importar extrato bancário');
                  return;
                }
                statementInputRef.current?.click();
              }}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                isDemo
                  ? 'bg-[#eff4ff] text-[#76777d] border border-[#dce9ff]'
                  : 'bg-[#0b1c30] hover:bg-[#131b2e] text-[#ffffff]'
              }`}
            >
              <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                {isDemo ? 'lock' : 'account_balance'}
              </span>
              <span>IMPORTAR EXTRATO BANCÁRIO</span>
            </button>

            <button
              type="button"
              disabled={isProcessing}
              title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Enviar nota fiscal, cupom fiscal, comprovante ou XML'}
              onClick={() => {
                if (isDemo) {
                  onDemoWriteBlocked('Enviar nota fiscal');
                  return;
                }
                receiptInputRef.current?.click();
              }}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                isDemo
                  ? 'bg-[#eff4ff] text-[#76777d] border border-[#dce9ff]'
                  : 'bg-[#006a61] hover:bg-[#00554d] text-[#ffffff]'
              }`}
            >
              <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                {isDemo ? 'lock' : 'receipt_long'}
              </span>
              <span>ENVIAR NOTA FISCAL</span>
            </button>
          </div>
        </div>

        {/* Two Cards + Drag & Drop Area */}
        <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-[#eff4ff] bg-[#f8f9ff] p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0b1c30]">
                <span className="material-symbols-outlined text-[20px] text-[#0b1c30]" aria-hidden="true">
                  description
                </span>
                <span>Extrato Bancário</span>
              </div>
              <p className="text-xs text-[#45464d] leading-relaxed">
                Identifica saídas, entradas, PIX, boletos, cartões, transferências entre contas próprias
                (para evitar duplicidade) e despesas recorrentes automaticamente.
              </p>
            </div>
            <div className="text-[11px] font-mono text-[#5a5c64]">
              Formatos: PDF · OFX · CSV · XLS · XLSX · JPG · PNG
            </div>
          </div>

          <div className="rounded-xl border border-[#eff4ff] bg-[#f8f9ff] p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0b1c30]">
                  <span className="material-symbols-outlined text-[20px] text-[#006a61]" aria-hidden="true">
                    document_scanner
                  </span>
                  <span>Nota Fiscal, Cupom ou Comprovante</span>
                </div>
                <button
                  type="button"
                  disabled={isProcessing}
                  title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Abrir câmera para fotografar cupom fiscal'}
                  onClick={() => {
                    if (isDemo) {
                      onDemoWriteBlocked('Fotografar nota fiscal com câmera');
                      return;
                    }
                    cameraInputRef.current?.click();
                  }}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                    isDemo
                      ? 'bg-[#ffffff] text-[#76777d] border-[#dce9ff]'
                      : 'bg-[#ffffff] hover:border-[#006a61] text-[#006a61] border-[#ccebe7]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                    photo_camera
                  </span>
                  <span>Câmera</span>
                </button>
              </div>
              <p className="text-xs text-[#45464d] leading-relaxed">
                Registra a compra como <strong>uma única transação</strong> com detalhamento interno dos
                produtos e atualiza o histórico de preços do IPCA-Casa <strong>sem somar duas vezes</strong>.
              </p>
            </div>
            <div className="text-[11px] font-mono text-[#5a5c64]">
              Formatos: Foto/Câmera · JPG · PNG · WEBP · PDF · XML (NF-e / NFC-e)
            </div>
          </div>
        </div>

        {/* Drag-and-Drop Multi-File Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDemo) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (isDemo) {
              onDemoWriteBlocked('Arrastar e importar arquivos');
              return;
            }
            void handleFilesSelected(e.dataTransfer.files, 'auto');
          }}
          onClick={() => {
            if (isDemo) {
              onDemoWriteBlocked('Selecionar arquivos para importação');
              return;
            }
            if (!isProcessing) {
              const input = document.createElement('input');
              input.type = 'file';
              input.multiple = true;
              input.accept = ALL_ACCEPT;
              input.onchange = () => void handleFilesSelected(input.files, 'auto');
              input.click();
            }
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (isDemo) {
                onDemoWriteBlocked('Selecionar arquivos para importação');
                return;
              }
              statementInputRef.current?.click();
            }
          }}
          className={`mt-4 rounded-xl border-2 border-dashed p-5 text-center transition-colors cursor-pointer ${
            isDragging
              ? 'border-[#006a61] bg-[#e6f7f5]/50'
              : isDemo
              ? 'border-[#dce9ff] bg-[#f8f9ff]'
              : 'border-[#c5d7f5] hover:border-[#006a61] bg-[#fbfcff]'
          }`}
        >
          <div className="flex flex-col items-center justify-center gap-1.5">
            <span
              className={`material-symbols-outlined text-[28px] ${
                isDemo ? 'text-[#76777d]' : 'text-[#006a61]'
              }`}
              aria-hidden="true"
            >
              {isProcessing ? 'progress_activity' : isDemo ? 'lock' : 'upload_file'}
            </span>
            <p className="text-sm font-medium text-[#0b1c30]">
              {isProcessing
                ? 'Analisando seus documentos com segurança...'
                : isDemo
                ? 'Modo demonstração somente leitura — assine para importar seus documentos reais'
                : 'Arraste extratos e notas fiscais para cá ou clique para selecionar múltiplos arquivos'}
            </p>
            <p className="text-xs text-[#5a5c64]">
              Até {CLIENT_MAX_FILES_PER_BATCH} arquivos por envio · Máximo de 8 MB por arquivo · Detecção automática de duplicidades entre extrato e nota
            </p>
          </div>
        </div>

        {/* Security & Privacy Strip */}
        <div className="mt-4 pt-3 border-t border-[#eff4ff] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[#5a5c64]">
          <span className="inline-flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[15px] text-[#006a61]" aria-hidden="true">
              verified_user
            </span>
            <span>Nenhuma senha bancária é solicitada</span>
          </span>
          <span>·</span>
          <span>Processamento isolado por usuário e criptografado em trânsito</span>
          <span>·</span>
          <span>
            Processamento 100% determinístico e OCR convencional — nenhum dado é enviado a modelos de IA generativa
          </span>
          <span>·</span>
          <span>Exclusão manual total disponível no histórico</span>
        </div>
      </section>

      {/* Alerts */}
      {errorBanner && (
        <div
          role="alert"
          className="rounded-xl border border-[#f5c2c0] bg-[#fff5f5] px-4 py-3 text-sm text-[#93000a] flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <span className="material-symbols-outlined text-[20px] shrink-0" aria-hidden="true">
              error
            </span>
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-xs font-semibold underline cursor-pointer shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {commitSummaryBanner && (
        <div
          role="status"
          className="rounded-2xl border border-[#8fd6cb] bg-[#eefaf8] p-4 sm:p-5 text-sm text-[#004640] space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="material-symbols-outlined text-[22px] text-[#006a61] shrink-0" aria-hidden="true">
                check_circle
              </span>
              <div>
                <p className="font-semibold text-[#0b1c30]">{commitSummaryBanner.headline}</p>
                <p className="text-xs text-[#315853] mt-0.5">
                  Os registros foram gravados no banco de dados e já estão disponíveis em Gastos e Minha Cesta.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCommitSummaryBanner(null)}
              className="text-xs font-semibold underline cursor-pointer shrink-0"
            >
              Fechar
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <div className="rounded-xl bg-[#ffffff] border border-[#c7ebe5] px-3 py-2">
              <div className="text-[11px] text-[#5a5c64]">Transações importadas</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0b1c30]">
                {commitSummaryBanner.totalImportedTransactions}
              </div>
            </div>
            <div className="rounded-xl bg-[#ffffff] border border-[#c7ebe5] px-3 py-2">
              <div className="text-[11px] text-[#5a5c64]">Despesas (Gastos)</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0b1c30]">
                {commitSummaryBanner.expensesCount}
              </div>
            </div>
            <div className="rounded-xl bg-[#ffffff] border border-[#c7ebe5] px-3 py-2">
              <div className="text-[11px] text-[#5a5c64]">Receitas / entradas</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#006a61]">
                {commitSummaryBanner.inflowsCount}
              </div>
            </div>
            <div className="rounded-xl bg-[#ffffff] border border-[#c7ebe5] px-3 py-2">
              <div className="text-[11px] text-[#5a5c64]">Compras em Minha Cesta</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0b1c30]">
                {commitSummaryBanner.basketPurchasesCount}
              </div>
            </div>
            <div className="rounded-xl bg-[#ffffff] border border-[#c7ebe5] px-3 py-2">
              <div className="text-[11px] text-[#5a5c64]">Ignorados / duplicados</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#7c5800]">
                {commitSummaryBanner.ignoredCount}
              </div>
            </div>
          </div>

          {commitSummaryBanner.ignoredReasons.length > 0 && (
            <p className="text-xs text-[#3f5d59]">
              <strong className="font-semibold">Motivos dos registros ignorados:</strong>{' '}
              {commitSummaryBanner.ignoredReasons.join(' · ')}
            </p>
          )}

          {onNavigateTab && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onNavigateTab('visao-geral')}
                className="min-h-[38px] px-3.5 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#00554d] cursor-pointer"
              >
                Ver em Gastos (Visão Geral)
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('minha-cesta-familiar')}
                className="min-h-[38px] px-3.5 rounded-lg border border-[#006a61] bg-[#ffffff] text-[#006a61] text-xs font-semibold hover:bg-[#f2fbf9] cursor-pointer"
              >
                Ver em Minha Cesta
              </button>
            </div>
          )}
        </div>
      )}

      {successBanner && (
        <div
          role="status"
          className="rounded-xl border border-[#a7e3db] bg-[#eefaf8] px-4 py-3 text-sm text-[#00514a] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <span className="material-symbols-outlined text-[20px] shrink-0" aria-hidden="true">
              check_circle
            </span>
            <span>{successBanner}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('minha-cesta-familiar')}
                className="min-h-[36px] px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#00554d] cursor-pointer"
              >
                Ver gastos integrados
              </button>
            )}
            <button
              type="button"
              onClick={() => setSuccessBanner(null)}
              className="text-xs font-semibold underline cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* Gate Instantâneo de Arquivo Duplicado (SHA-256 — R$ 0 IA) */}
      {pendingDuplicateGate && !isDemo && (
        <section
          role="alert"
          className="rounded-2xl border border-[#f5d08a] bg-[#fffdf5] p-5 space-y-4 shadow-[0_1px_4px_rgba(180,83,9,0.08)]"
        >
          <div className="flex items-start gap-3">
            <span className="material-symbols-outlined text-[24px] text-[#b45309] shrink-0" aria-hidden="true">
              content_copy
            </span>
            <div className="space-y-1">
              <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#92400e]">
                ARQUIVO DUPLICADO BLOQUEADO NA HORA · CUSTO R$ 0
              </div>
              <h2 className="text-base font-semibold text-[#0b1c30]">
                {pendingDuplicateGate.duplicates.length === 1
                  ? 'Este arquivo já foi importado anteriormente'
                  : `${pendingDuplicateGate.duplicates.length} arquivos já existem no seu histórico`}
              </h2>
              <p className="text-xs text-[#5a5c64]">
                Identificamos o mesmo conteúdo pela assinatura digital (SHA-256) antes de iniciar
                a leitura ou OCR, evitando lançamentos duplicados e reprocessamento desnecessário.
              </p>
            </div>
          </div>

          <div className="divide-y divide-[#f5e1a4] rounded-xl border border-[#f5e1a4] bg-[#ffffff]">
            {pendingDuplicateGate.duplicates.map((dup) => (
              <div
                key={dup.hash + dup.file.name}
                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
              >
                <div className="font-semibold text-[#0b1c30] truncate">{dup.file.name}</div>
                <div className="text-[#92400e] shrink-0">
                  Já importado em {formatDateTimeBR(dup.previousDoc.importedAt)} ({dup.previousDoc.fileName})
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {pendingDuplicateGate.newFiles.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  void dispatchFilesToQueue(
                    pendingDuplicateGate.newFiles,
                    pendingDuplicateGate.kind,
                    []
                  )
                }
                className="min-h-[40px] px-4 rounded-xl bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-xs font-semibold cursor-pointer"
              >
                Enviar só {pendingDuplicateGate.newFiles.length} arquivo(s) novo(s) e pular duplicados
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                void dispatchFilesToQueue(
                  [
                    ...pendingDuplicateGate.newFiles,
                    ...pendingDuplicateGate.duplicates.map((d) => d.file),
                  ],
                  pendingDuplicateGate.kind,
                  pendingDuplicateGate.duplicates.map((d) => d.hash)
                )
              }
              className="min-h-[40px] px-4 rounded-xl border border-[#b45309] bg-[#ffffff] hover:bg-[#fef3c7] text-[#92400e] text-xs font-semibold cursor-pointer"
            >
              Reprocessar mesmo assim
            </button>
            <button
              type="button"
              onClick={() => setPendingDuplicateGate(null)}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#dce9ff] bg-[#ffffff] text-xs font-semibold text-[#5a5c64] hover:text-[#0b1c30] cursor-pointer"
            >
              Cancelar envio
            </button>
          </div>
        </section>
      )}

      {/* Fila Assíncrona em Tempo Real (Job do Servidor ou Fila Local) */}
      {((activeBackgroundJob && !isDemo) || queueItems.length > 0) && (
        <section className="rounded-2xl bg-[#ffffff] border border-[#dce9ff] p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[#0b1c30] flex items-center gap-2">
                <span>
                  Fila de Processamento Inteligente (
                  {activeBackgroundJob
                    ? `${activeBackgroundJob.processedFiles}/${activeBackgroundJob.totalFiles}`
                    : queueItems.length}
                  )
                </span>
                {isBackgroundJobRunning && (
                  <span className="text-[11px] font-mono font-normal text-[#006a61]">
                    · Em segundo plano
                  </span>
                )}
              </h2>
              {isBackgroundJobRunning && (
                <p className="text-xs text-[#5a5c64]">
                  Você pode continuar usando outras abas normalmente — avisaremos assim que ficar pronto para revisão.
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeBackgroundJob?.status === 'falha' && onRetryBackgroundImportJob && (
                <button
                  type="button"
                  onClick={() => void onRetryBackgroundImportJob(activeBackgroundJob.jobId)}
                  className="min-h-[34px] px-3 rounded-lg bg-[#0b1c30] hover:bg-[#131b2e] text-[#ffffff] text-xs font-semibold cursor-pointer"
                >
                  Tentar novamente
                </button>
              )}
              {!isProcessing && (
                <button
                  type="button"
                  onClick={() => {
                    setQueueItems([]);
                    onClearBackgroundImportJob?.();
                  }}
                  className="text-xs text-[#5a5c64] hover:text-[#0b1c30] cursor-pointer"
                >
                  Limpar fila
                </button>
              )}
            </div>
          </div>

          {activeBackgroundJob && activeBackgroundJob.totalFiles > 0 && (
            <div className="w-full h-1.5 rounded-full bg-[#eff4ff] overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  activeBackgroundJob.status === 'falha' ? 'bg-[#ba1a1a]' : 'bg-[#006a61]'
                }`}
                style={{
                  width: `${Math.max(
                    8,
                    Math.round(
                      (activeBackgroundJob.processedFiles / activeBackgroundJob.totalFiles) * 100
                    )
                  )}%`,
                }}
              />
            </div>
          )}

          <div className="divide-y divide-[#eff4ff]">
            {(activeBackgroundJob && activeBackgroundJob.files.length > 0
              ? activeBackgroundJob.files.map((f, idx) => ({
                  id: `${activeBackgroundJob.jobId}-${idx}`,
                  fileName: f.fileName,
                  sizeBytes: f.sizeBytes,
                  status: f.status,
                  processingMethod: f.processingMethod,
                  message: f.message,
                }))
              : queueItems
            ).map((q) => {
              const st = STATUS_META[q.status] || STATUS_META.aguardando;
              const methodMeta = q.processingMethod
                ? PROCESSING_METHOD_META[q.processingMethod]
                : null;
              return (
                <div
                  key={q.id}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#0b1c30] truncate">{q.fileName}</div>
                    <div className="text-xs text-[#5a5c64]">
                      {formatFileSize(q.sizeBytes)}
                      {q.message ? ` · ${q.message}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
                    {methodMeta && (
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-mono font-medium ${methodMeta.badgeClass}`}
                      >
                        {methodMeta.label}
                      </span>
                    )}
                    <div
                      className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-lg text-xs font-medium ${st.bgClass} ${st.textClass}`}
                    >
                      <span className={`w-2 h-2 rounded-full ${st.dotClass}`} />
                      <span>{st.label}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* DEMO Read-Only Showcase of Single-Transaction Receipt (R$ 47,00) */}
      {isDemo && !batchResult && (
        <section className="rounded-2xl bg-[#ffffff] border border-[#dce9ff] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#eff4ff] pb-3">
            <div>
              <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#006a61]">
                EXEMPLO VISUAL · NOTA FISCAL SEM DUPLICIDADE
              </div>
              <h2 className="text-base font-semibold text-[#0b1c30] mt-0.5">
                Como o IPCA-Minha Casa consolida cupons fiscais
              </h2>
            </div>
            <span className="text-xs font-mono text-[#5a5c64]">
              1 despesa registrada · 5 preços atualizados
            </span>
          </div>

          <div className="rounded-xl border border-[#dce9ff] bg-[#f8f9ff] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-[#0b1c30]">
                  Supermercado Modelo · Compra única consolidada
                </div>
                <div className="text-xs text-[#5a5c64]">
                  14/03/2026 às 18:14 · CNPJ 12.345.678/0001-90 · PIX · Desconto R$ 2,50
                </div>
              </div>
              <div className="text-right">
                <div className="text-lg font-mono font-bold tabular-nums text-[#0b1c30]">
                  R$ 47,00
                </div>
                <div className="text-[11px] text-[#006a61] font-medium">
                  Somado 1x no total de gastos
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#dce9ff]">
              <div className="rounded-lg bg-[#ffffff] border border-[#eff4ff] p-3">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#5a5c64] mb-2">
                  Detalhamento por categoria (analítico)
                </div>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#0b1c30]">Supermercado (3 itens)</span>
                    <span className="font-mono font-semibold tabular-nums">R$ 40,00</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#0b1c30]">Compras / Higiene e Limpeza (2 itens)</span>
                    <span className="font-mono font-semibold tabular-nums">R$ 7,00</span>
                  </div>
                </div>
              </div>

              <div className="rounded-lg bg-[#ffffff] border border-[#eff4ff] p-3">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#5a5c64] mb-2">
                  Produtos (atualizam histórico de preços IPCA-Casa)
                </div>
                <div className="space-y-1 text-xs text-[#45464d]">
                  <div className="flex justify-between">
                    <span>Arroz Tipo 1 5kg</span>
                    <span className="font-mono tabular-nums">R$ 25,00</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Feijão Carioca 1kg</span>
                    <span className="font-mono tabular-nums">R$ 9,00</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Leite Integral 1L</span>
                    <span className="font-mono tabular-nums">R$ 6,00</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Sabonete 90g · Detergente 500ml</span>
                    <span className="font-mono tabular-nums">R$ 4,00 · R$ 3,00</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Unified Review Workspace (Active Batch) */}
      {batchResult && !isDemo && (
        <section className="rounded-2xl bg-[#ffffff] border border-[#006a61]/30 shadow-[0_2px_10px_rgba(11,28,48,0.05)] overflow-hidden">
          <div className="p-5 bg-[#0b1c30] text-[#ffffff] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-[11px] font-mono uppercase tracking-widest text-[#86f2e4]">
                REVISÃO ANTES DE INTEGRAR · DADOS 100% EXTRAÍDOS DOS SEUS DOCUMENTOS
              </div>
              <h2 className="text-lg sm:text-xl font-semibold">
                Revise os lançamentos identificados antes de salvar
              </h2>
              <p className="text-xs text-[#c7d6eb]">
                Nenhum valor foi inventado. Confira categorias, duplicidades entre extrato e nota e confirme entradas.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 shrink-0">
              <div className="rounded-xl bg-[#ffffff]/10 px-3.5 py-2.5">
                <div className="text-[10px] font-mono uppercase text-[#c7d6eb]">Despesas a integrar</div>
                <div className="text-base font-mono font-bold tabular-nums text-[#ffffff]">
                  {formatBRL(livePreviewStats.totalExpensesAmount)}
                </div>
                <div className="text-[11px] text-[#86f2e4]">
                  {livePreviewStats.receiptTransactionsCount + livePreviewStats.statementExpensesCount} transação(ões)
                </div>
              </div>

              <div className="rounded-xl bg-[#ffffff]/10 px-3.5 py-2.5">
                <div className="text-[10px] font-mono uppercase text-[#c7d6eb]">Histórico de preços</div>
                <div className="text-base font-mono font-bold tabular-nums text-[#ffffff]">
                  {livePreviewStats.priceHistoryItemsCount} item(ns)
                </div>
                <div className="text-[11px] text-[#c7d6eb]">Sem duplicar gastos</div>
              </div>

              <div className="rounded-xl bg-[#ffffff]/10 px-3.5 py-2.5 col-span-2 sm:col-span-1">
                <div className="text-[10px] font-mono uppercase text-[#c7d6eb]">Entradas confirmadas</div>
                <div className="text-base font-mono font-bold tabular-nums text-[#86f2e4]">
                  {formatBRL(livePreviewStats.totalInflowsAmount)}
                </div>
                <div className="text-[11px] text-[#c7d6eb]">
                  {livePreviewStats.inflowsCount} crédito(s)
                </div>
              </div>
            </div>
          </div>

          {/* Resumo de Processamento 100% Code-First (Zero IA Generativa) */}
          {batchResult.costSummary && (
            <div className="px-5 py-2.5 bg-[#eefaf8] border-b border-[#ccebe7] text-xs text-[#00514a] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                  bolt
                </span>
                <span>
                  <strong>Processamento determinístico:</strong>{' '}
                  {batchResult.costSummary.structuredCount +
                    batchResult.costSummary.pdfTextCount +
                    (batchResult.costSummary.ocrLocalCount || 0)}{' '}
                  documento(s) lido(s) localmente a custo R$ 0
                  {(batchResult.costSummary.ocrVisionCount || 0) > 0
                    ? ` · ${batchResult.costSummary.ocrVisionCount} via OCR Óptico Vision`
                    : ''}
                  {batchResult.costSummary.skippedDuplicatesCount > 0
                    ? ` · ${batchResult.costSummary.skippedDuplicatesCount} duplicado(s) bloqueado(s)`
                    : ''}
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold">
                100% Code-First · 0 chamadas de IA generativa
              </span>
            </div>
          )}

          {/* RESUMO DO EXTRATO ANALISADO — Validação matemática de saldo, páginas lidas e linhas ignoradas */}
          {batchResult.documents.some((doc) => Boolean(doc.statementValidation)) && (
            <div className="p-5 bg-[#f8f9ff] border-b border-[#dce9ff] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#0b1c30]">
                  RESUMO DO EXTRATO ANALISADO · CONFERÊNCIA DE INTEGRIDADE
                </div>
              </div>

              <div className="space-y-3">
                {batchResult.documents
                  .filter((doc) => Boolean(doc.statementValidation))
                  .map((doc) => {
                    const v = doc.statementValidation!;
                    const docExpenses = expensesState.filter(
                      (e) => e.sourceDocId === doc.id || e.sourceFileName === doc.fileName
                    );
                    const autoCategorizedCount = docExpenses.filter(
                      (e) =>
                        !e.isInternalTransfer &&
                        !e.isCardBillPayment &&
                        e.category !== 'Outros' &&
                        e.category !== 'Outros gastos' &&
                        e.categoryConfidence !== 'baixa'
                    ).length;
                    const needsReviewExpensesCount = docExpenses.filter(
                      (e) =>
                        !e.isInternalTransfer &&
                        !e.isCardBillPayment &&
                        (e.needsReview ||
                          e.category === 'Outros' ||
                          e.category === 'Outros gastos' ||
                          e.categoryConfidence === 'baixa' ||
                          e.establishmentDivision === 'nao_identificado')
                    ).length;
                    const isIgnoredExpanded = Boolean(expandedIgnoredDocIds[doc.id]);

                    return (
                      <div
                        key={`stmt-audit-${doc.id}`}
                        className="rounded-xl border border-[#dce9ff] bg-[#ffffff] p-4 space-y-3 text-xs"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[#0b1c30]">
                                {doc.establishmentOrInstitution || doc.fileName}
                              </span>
                              <span className="text-[11px] font-mono text-[#5a5c64]">
                                ({doc.fileName})
                              </span>
                            </div>
                            <div className="text-[#5a5c64] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              {doc.periodStart || doc.periodEnd ? (
                                <span>
                                  Período:{' '}
                                  <strong className="text-[#0b1c30]">
                                    {doc.periodStart ? formatIsoDateBR(doc.periodStart) : '—'} a{' '}
                                    {doc.periodEnd ? formatIsoDateBR(doc.periodEnd) : '—'}
                                  </strong>
                                </span>
                              ) : (
                                <span>Período não identificado no cabeçalho</span>
                              )}
                              {typeof v.pagesTotal === 'number' && v.pagesTotal > 0 && (
                                <span>
                                  · Páginas lidas:{' '}
                                  <strong className="font-mono text-[#0b1c30]">
                                    {v.pagesProcessed ?? v.pagesTotal}/{v.pagesTotal}
                                  </strong>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {v.balanceCheckStatus === 'matched' && !v.needsReview ? (
                              <span className="px-2.5 py-1 rounded-lg bg-[#e6f7f5] text-[#00514a] font-semibold">
                                Saldo conferido com precisão
                              </span>
                            ) : v.balanceCheckStatus === 'divergent' ? (
                              <span className="px-2.5 py-1 rounded-lg bg-[#ffdad6] text-[#93000a] font-semibold">
                                Divergência de saldo — revisão obrigatória
                              </span>
                            ) : v.needsReview ? (
                              <span className="px-2.5 py-1 rounded-lg bg-[#fef3c7] text-[#92400e] font-semibold">
                                Requer conferência manual
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg bg-[#eff4ff] text-[#0b1c30] font-semibold">
                                Leitura concluída
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Métricas numéricas do extrato */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">Movimentações</div>
                            <div className="text-sm font-mono font-bold tabular-nums text-[#0b1c30]">
                              {v.totalTransactionsIdentified}
                            </div>
                          </div>
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">
                              Entradas ({v.inflowsCount})
                            </div>
                            <div className="text-sm font-mono font-bold tabular-nums text-[#006a61]">
                              {formatBRL(v.totalInflows)}
                            </div>
                          </div>
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">
                              Saídas ({v.outflowsCount})
                            </div>
                            <div className="text-sm font-mono font-bold tabular-nums text-[#0b1c30]">
                              {formatBRL(v.totalOutflows)}
                            </div>
                          </div>
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">Categorizadas</div>
                            <div className="text-sm font-mono font-bold tabular-nums text-[#006a61]">
                              {autoCategorizedCount}
                            </div>
                          </div>
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">Revisar</div>
                            <div
                              className={`text-sm font-mono font-bold tabular-nums ${
                                needsReviewExpensesCount > 0 ? 'text-[#b45309]' : 'text-[#0b1c30]'
                              }`}
                            >
                              {needsReviewExpensesCount}
                            </div>
                          </div>
                          <div className="rounded-lg bg-[#f8f9ff] border border-[#eff4ff] p-2.5">
                            <div className="text-[10px] font-mono uppercase text-[#5a5c64]">Linhas ignoradas</div>
                            <div className="text-sm font-mono font-bold tabular-nums text-[#5a5c64]">
                              {v.ignoredLinesCount}
                            </div>
                          </div>
                        </div>

                        {/* Equação de conferência de saldo */}
                        {(typeof v.openingBalance === 'number' || typeof v.closingBalance === 'number') && (
                          <div
                            className={`rounded-lg px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums ${
                              v.balanceCheckStatus === 'matched'
                                ? 'bg-[#eefaf8] text-[#00514a] border border-[#ccebe7]'
                                : v.balanceCheckStatus === 'divergent'
                                ? 'bg-[#fff5f5] text-[#93000a] border border-[#f5c2c0]'
                                : 'bg-[#f8f9ff] text-[#45464d] border border-[#dce9ff]'
                            }`}
                          >
                            {typeof v.openingBalance === 'number' && (
                              <span>Saldo inicial: {formatBRL(v.openingBalance)}</span>
                            )}
                            <span>+ Entradas: {formatBRL(v.totalInflows)}</span>
                            <span>− Saídas: {formatBRL(v.totalOutflows)}</span>
                            {typeof v.expectedClosingBalance === 'number' && (
                              <span>= Calculado: {formatBRL(v.expectedClosingBalance)}</span>
                            )}
                            {typeof v.closingBalance === 'number' && (
                              <span className="font-bold">
                                · Saldo final do extrato: {formatBRL(v.closingBalance)}
                              </span>
                            )}
                            {typeof v.balanceDelta === 'number' && Math.abs(v.balanceDelta) > 0.05 && (
                              <span className="font-bold">
                                (Diferença: {formatBRL(v.balanceDelta)})
                              </span>
                            )}
                          </div>
                        )}

                        {/* Alertas de integridade / divergência */}
                        {v.issues.length > 0 && (
                          <div className="rounded-lg border border-[#f5d08a] bg-[#fffdf5] p-3 space-y-1 text-[#7c4d03]">
                            <div className="font-semibold">
                              Pontos detectados na validação (nenhum dado foi inventado):
                            </div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {v.issues.map((issue, idx) => (
                                <li key={`${doc.id}-issue-${idx}`}>{issue}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Detalhamento transparente de linhas ignoradas */}
                        {v.ignoredReasons.length > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedIgnoredDocIds((prev) => ({
                                  ...prev,
                                  [doc.id]: !prev[doc.id],
                                }))
                              }
                              className="text-[11px] font-semibold text-[#006a61] hover:underline cursor-pointer"
                            >
                              {isIgnoredExpanded
                                ? 'Ocultar motivos das linhas ignoradas'
                                : `Ver detalhes das ${v.ignoredLinesCount} linha(s) ignorada(s) (cabeçalhos, saldos, rodapés)`}
                            </button>
                            {isIgnoredExpanded && (
                              <div className="mt-2 flex flex-wrap gap-2">
                                {v.ignoredReasons.map((item) => (
                                  <span
                                    key={`${doc.id}-ign-${item.reason}`}
                                    className="px-2 py-0.5 rounded bg-[#eff4ff] text-[#45464d] text-[11px]"
                                  >
                                    {item.reason}: <strong className="font-mono">{item.count}</strong>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* REVISÃO SIMPLIFICADA — Itens que precisam da sua atenção antes de integrar */}
          {quickReviewTotalCount > 0 && (
            <div className="p-5 bg-[#fbfcff] border-b border-[#dce9ff] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <div>
                  <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#b45309]">
                    REVISÃO SIMPLIFICADA · {quickReviewTotalCount} ITEM(NS) PARA CONFIRMAR
                  </div>
                  <p className="text-xs text-[#5a5c64]">
                    Confirme ou ajuste rapidamente os pontos abaixo. Suas escolhas de classificação são memorizadas para futuras importações.
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                {quickReviewDivergentReceipts.map((rec) => (
                  <div
                    key={`qdiv-${rec.id}`}
                    className="rounded-xl border border-[#f5c2c0] bg-[#fff5f5] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#93000a]">
                        Atenção na soma da nota "{rec.establishment || rec.sourceFileName}"
                      </div>
                      <p className="text-[#7f1d1d]">
                        A soma dos itens ({formatBRL(rec.itemsSumComputed)}) difere em{' '}
                        <strong>{formatBRL(Math.abs(rec.divergenceAmount || 0))}</strong> do total pago (
                        {formatBRL(rec.totalAmount)}). Nenhum valor foi alterado automaticamente.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setReviewSubTab('notas');
                        setExpandedReceiptIds((prev) => ({ ...prev, [rec.id]: true }));
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-[#93000a] text-[#ffffff] font-semibold shrink-0 cursor-pointer"
                    >
                      Conferir itens da nota
                    </button>
                  </div>
                ))}

                {quickReviewMediumMatches.map((match) => (
                  <div
                    key={`qmatch-${match.id}`}
                    className="rounded-xl border border-[#f5d08a] bg-[#fffdf5] p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#0b1c30]">
                        Possível mesma compra de {formatBRL(match.receiptTotal)} no extrato e na nota "{match.receiptEstablishment}". Deseja vincular sem duplicar?
                      </div>
                      <div className="text-[#5a5c64]">
                        Confiança média ({Math.round(match.score * 100)}%) · {match.reason}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCrossMatchResolution(match.id, 'merge_enrich')}
                        className={`min-h-[34px] px-3 rounded-lg font-semibold cursor-pointer ${
                          match.resolution === 'merge_enrich'
                            ? 'bg-[#006a61] text-[#ffffff]'
                            : 'border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]'
                        }`}
                      >
                        Vincular (1 gasto)
                      </button>
                      <button
                        type="button"
                        onClick={() => updateCrossMatchResolution(match.id, 'keep_both')}
                        className={`min-h-[34px] px-3 rounded-lg font-semibold cursor-pointer ${
                          match.resolution === 'keep_both'
                            ? 'bg-[#0b1c30] text-[#ffffff]'
                            : 'border border-[#dce9ff] bg-[#ffffff] text-[#0b1c30]'
                        }`}
                      >
                        Manter separadas
                      </button>
                    </div>
                  </div>
                ))}

                {quickReviewUncertainExpenses.slice(0, 5).map((exp) => {
                  const isEditingThis = editingQuickExpenseId === exp.id;
                  const resolvedDiv =
                    exp.establishmentDivision ||
                    mapSmartCategoryToEstablishmentDivision(exp.category, exp.description);
                  const divDef = getDivisionDefinition(resolvedDiv);
                  return (
                    <div
                      key={`qexp-${exp.id}`}
                      className="rounded-xl border border-[#dce9ff] bg-[#ffffff] p-3.5 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-semibold text-[#0b1c30]">
                            Identificamos uma compra de{' '}
                            <span className="font-mono tabular-nums">{formatBRL(exp.amount)}</span> em{' '}
                            "{exp.description}". Está correto?
                          </div>
                          <div className="text-[#5a5c64]">
                            {exp.date ? formatIsoDateBR(exp.date) : 'Sem data'} · Categoria sugerida:{' '}
                            <strong>{exp.category}</strong> · Divisão:{' '}
                            <strong>{divDef.label}</strong>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setExpensesState((prev) =>
                                prev.map((item) =>
                                  item.id === exp.id
                                    ? {
                                        ...item,
                                        needsReview: false,
                                        classificationConfirmed: true,
                                        categoryConfidence: 'alta',
                                      }
                                    : item
                                )
                              );
                              setConfirmedQuickExpenseIds((prev) => ({ ...prev, [exp.id]: true }));
                              if (onLearnEstablishmentPreference && resolvedDiv !== 'nao_identificado') {
                                void onLearnEstablishmentPreference({
                                  displayName: exp.description,
                                  cnpj: exp.establishmentCnpj,
                                  nextDivision: resolvedDiv,
                                });
                              }
                            }}
                            className="min-h-[34px] px-3 rounded-lg bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] font-semibold cursor-pointer"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingQuickExpenseId(isEditingThis ? null : exp.id)
                            }
                            className="min-h-[34px] px-3 rounded-lg border border-[#dce9ff] hover:border-[#0b1c30] text-[#0b1c30] font-semibold cursor-pointer"
                          >
                            Editar / Classificar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setExpensesState((prev) =>
                                prev.map((item) =>
                                  item.id === exp.id
                                    ? { ...item, included: false, needsReview: false }
                                    : item
                                )
                              );
                            }}
                            className="min-h-[34px] px-3 rounded-lg border border-[#ffdad6] text-[#ba1a1a] hover:bg-[#fff5f5] font-semibold cursor-pointer"
                          >
                            Ignorar
                          </button>
                        </div>
                      </div>

                      {isEditingThis && (
                        <div className="pt-2.5 border-t border-[#eff4ff] flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <select
                            value={exp.category}
                            aria-label="Escolher categoria da despesa"
                            onChange={(e) => {
                              const nextCat = e.target.value as ExpenseSmartCategory;
                              const nextDiv = mapSmartCategoryToEstablishmentDivision(
                                nextCat,
                                exp.description
                              );
                              setExpensesState((prev) =>
                                prev.map((item) =>
                                  item.id === exp.id
                                    ? {
                                        ...item,
                                        category: nextCat,
                                        establishmentDivision: nextDiv,
                                        classificationSource: 'user_learned',
                                        classificationConfirmed: true,
                                        needsReview: false,
                                        categoryConfidence: 'alta',
                                      }
                                    : item
                                )
                              );
                              if (onLearnEstablishmentPreference && nextDiv !== 'nao_identificado') {
                                void onLearnEstablishmentPreference({
                                  displayName: exp.description,
                                  cnpj: exp.establishmentCnpj,
                                  nextDivision: nextDiv,
                                });
                              }
                            }}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] text-xs text-[#0b1c30]"
                          >
                            {SMART_IMPORT_PRIMARY_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                Categoria: {cat}
                              </option>
                            ))}
                          </select>

                          <select
                            value={resolvedDiv}
                            aria-label="Escolher divisão da Cesta de Produtos"
                            onChange={(e) => {
                              const nextDiv = e.target.value as EstablishmentDivisionId;
                              setExpensesState((prev) =>
                                prev.map((item) =>
                                  item.id === exp.id
                                    ? {
                                        ...item,
                                        establishmentDivision: nextDiv,
                                        classificationSource: 'user_learned',
                                        classificationConfirmed: true,
                                        needsReview: false,
                                      }
                                    : item
                                )
                              );
                              if (onLearnEstablishmentPreference && nextDiv !== 'nao_identificado') {
                                void onLearnEstablishmentPreference({
                                  displayName: exp.description,
                                  cnpj: exp.establishmentCnpj,
                                  nextDivision: nextDiv,
                                });
                              }
                            }}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] text-xs text-[#0b1c30]"
                          >
                            {ESTABLISHMENT_DIVISIONS.map((div) => (
                              <option key={div.id} value={div.id}>
                                Divisão: {div.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => {
                              setConfirmedQuickExpenseIds((prev) => ({ ...prev, [exp.id]: true }));
                              setEditingQuickExpenseId(null);
                            }}
                            className="min-h-[36px] px-3 rounded-lg bg-[#0b1c30] text-[#ffffff] font-semibold cursor-pointer"
                          >
                            Salvar e memorizar
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {quickReviewUncertainExpenses.length > 5 && (
                  <p className="text-[11px] text-[#5a5c64]">
                    + {quickReviewUncertainExpenses.length - 5} outro(s) item(ns) disponíveis na aba "Extrato Bancário" abaixo.
                  </p>
                )}
              </div>
            </div>
          )}

          {pendingFieldMessages.length > 0 && (
            <div className="px-5 py-3 bg-[#fef9e7] border-b border-[#f5e1a4] text-xs text-[#7c4d03] flex items-start gap-2.5">
              <span className="material-symbols-outlined text-[18px] shrink-0" aria-hidden="true">
                warning
              </span>
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {pendingFieldMessages.length} ponto(s) precisam da sua confirmação manual:
                </div>
                <div>{pendingFieldMessages.slice(0, 3).join(' · ')}</div>
              </div>
            </div>
          )}

          {/* Review Sub-tabs */}
          <div className="px-5 pt-3 border-b border-[#eff4ff] flex items-center gap-1 overflow-x-auto">
            {[
              {
                id: 'notas' as ReviewSubTab,
                label: `Notas Fiscais (${receiptsState.length})`,
                icon: 'receipt_long',
              },
              {
                id: 'extrato' as ReviewSubTab,
                label: `Extrato Bancário (${expensesState.length})`,
                icon: 'account_balance',
              },
              {
                id: 'duplicidades' as ReviewSubTab,
                label: `Duplicidades (${crossMatchesState.length})`,
                icon: 'merge_type',
              },
              {
                id: 'entradas' as ReviewSubTab,
                label: `Entradas e Receitas (${inflowsState.length})`,
                icon: 'south_west',
              },
              {
                id: 'recorrencias' as ReviewSubTab,
                label: `Recorrências (${recurrencesState.length})`,
                icon: 'event_repeat',
              },
            ].map((tab) => {
              const active = reviewSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setReviewSubTab(tab.id)}
                  className={`min-h-[40px] px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'border-[#006a61] text-[#006a61]'
                      : 'border-transparent text-[#5a5c64] hover:text-[#0b1c30]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                    {tab.icon}
                  </span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-5 space-y-4">
            {/* TAB 1: NOTAS FISCAIS */}
            {reviewSubTab === 'notas' && (
              <div className="space-y-3">
                {receiptsState.length === 0 ? (
                  <p className="text-sm text-[#5a5c64] py-4 text-center">
                    Nenhuma nota ou cupom fiscal identificado neste lote.
                  </p>
                ) : (
                  receiptsState.map((rec) => {
                    const isExpanded = Boolean(expandedReceiptIds[rec.id]);
                    const linkedMatch = crossMatchesState.find((m) => m.receiptId === rec.id);
                    const isMerged = linkedMatch?.resolution === 'merge_enrich';
                    const isIgnored = linkedMatch?.resolution === 'skip_receipt';
                    return (
                      <div
                        key={rec.id}
                        className={`rounded-xl border transition-colors ${
                          isIgnored
                            ? 'border-[#eff4ff] bg-[#f8f9ff] opacity-60'
                            : 'border-[#dce9ff] bg-[#ffffff]'
                        }`}
                      >
                        <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={rec.included && !isIgnored}
                              disabled={isIgnored}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setReceiptsState((prev) =>
                                  prev.map((r) =>
                                    r.id === rec.id ? { ...r, included: checked } : r
                                  )
                                );
                              }}
                              className="mt-1 w-4 h-4 accent-[#006a61] cursor-pointer"
                            />
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-[#0b1c30]">
                                  {rec.establishment || rec.sourceFileName}
                                </span>
                                {isMerged && (
                                  <span className="text-[11px] font-medium text-[#006a61] bg-[#e6f7f5] px-2 py-0.5 rounded">
                                    Vinculada ao extrato (1 despesa)
                                  </span>
                                )}
                                {isIgnored && (
                                  <span className="text-[11px] font-medium text-[#92400e] bg-[#fef3c7] px-2 py-0.5 rounded">
                                    Ignorada como duplicidade
                                  </span>
                                )}
                                {rec.hasTotalDivergence && (
                                  <span className="text-[11px] font-medium text-[#93000a] bg-[#ffdad6] px-2 py-0.5 rounded">
                                    Divergência na soma (±{formatBRL(Math.abs(rec.divergenceAmount || 0))})
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[#5a5c64] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span>{rec.purchaseDate ? formatIsoDateBR(rec.purchaseDate) : 'Data não informada'}</span>
                                {rec.purchaseTime && <span>· {rec.purchaseTime}</span>}
                                {rec.cnpj && <span>· CNPJ {rec.cnpj}</span>}
                                {rec.paymentMethod && <span>· {rec.paymentMethod}</span>}
                                {rec.discountTotal && rec.discountTotal > 0 ? (
                                  <span>· Desconto {formatBRL(rec.discountTotal)}</span>
                                ) : null}
                                {rec.feesTotal && rec.feesTotal > 0 ? (
                                  <span>· Acréscimos/Frete {formatBRL(rec.feesTotal)}</span>
                                ) : null}
                                <span>· {rec.items.length} produto(s)</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 shrink-0">
                            <select
                              value={rec.dominantCategory}
                              onChange={(e) => {
                                const nextCat = e.target.value as ExpenseSmartCategory;
                                setReceiptsState((prev) =>
                                  prev.map((r) =>
                                    r.id === rec.id ? { ...r, dominantCategory: nextCat } : r
                                  )
                                );
                              }}
                              aria-label="Categoria principal da nota fiscal"
                              className="min-h-[38px] px-2.5 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] text-xs font-medium text-[#0b1c30]"
                            >
                              {SMART_IMPORT_PRIMARY_CATEGORIES.map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat}
                                </option>
                              ))}
                            </select>

                            <div className="text-right min-w-[96px]">
                              <div className="text-base font-mono font-bold tabular-nums text-[#0b1c30]">
                                {formatBRL(rec.totalAmount)}
                              </div>
                              <div className="text-[10px] text-[#006a61]">Transação única</div>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedReceiptIds((prev) => ({
                                  ...prev,
                                  [rec.id]: !prev[rec.id],
                                }))
                              }
                              className="min-h-[38px] px-3 rounded-lg border border-[#dce9ff] hover:border-[#0b1c30] text-xs font-semibold text-[#0b1c30] flex items-center gap-1 cursor-pointer"
                            >
                              <span>{isExpanded ? 'Ocultar itens' : 'Detalhar itens'}</span>
                              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                {isExpanded ? 'expand_less' : 'expand_more'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-4 pb-4 pt-3 border-t border-[#eff4ff] bg-[#f8f9ff] space-y-3">
                            {rec.categoryBreakdown.length > 0 && (
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#45464d]">
                                <span className="font-semibold text-[#0b1c30]">
                                  Detalhamento interno:
                                </span>
                                {rec.categoryBreakdown.map((b) => (
                                  <span key={b.category} className="font-mono tabular-nums">
                                    {b.category}: {formatBRL(b.amount)} ({b.itemsCount})
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="rounded-lg bg-[#ffffff] border border-[#dce9ff] overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="bg-[#f1f5fe] text-[#45464d] font-mono uppercase text-[10px]">
                                  <tr>
                                    <th className="py-2 px-3">Histórico de Preços</th>
                                    <th className="py-2 px-3">Produto</th>
                                    <th className="py-2 px-3">Categoria</th>
                                    <th className="py-2 px-3 text-right">Qtd</th>
                                    <th className="py-2 px-3 text-right">Unitário</th>
                                    <th className="py-2 px-3 text-right">Total</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eff4ff]">
                                  {rec.items.map((item) => (
                                    <tr key={item.id}>
                                      <td className="py-2 px-3">
                                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-[#006a61]">
                                          <input
                                            type="checkbox"
                                            checked={item.updatePriceHistory}
                                            onChange={(e) => {
                                              const checked = e.target.checked;
                                              setReceiptsState((prev) =>
                                                prev.map((r) =>
                                                  r.id === rec.id
                                                    ? {
                                                        ...r,
                                                        items: r.items.map((it) =>
                                                          it.id === item.id
                                                            ? { ...it, updatePriceHistory: checked }
                                                            : it
                                                        ),
                                                      }
                                                    : r
                                                )
                                              );
                                            }}
                                            className="w-3.5 h-3.5 accent-[#006a61]"
                                          />
                                          <span>Atualizar</span>
                                        </label>
                                      </td>
                                      <td className="py-2 px-3 font-medium text-[#0b1c30]">
                                        {item.name}
                                      </td>
                                      <td className="py-2 px-3 text-[#5a5c64]">{item.category}</td>
                                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                                        {item.quantity ?? 1} {item.unit}
                                      </td>
                                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                                        {formatBRL(item.unitPrice)}
                                      </td>
                                      <td className="py-2 px-3 text-right font-mono font-semibold tabular-nums">
                                        {formatBRL(item.lineTotal)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            <p className="text-[11px] text-[#006a61]">
                              Os produtos marcados alimentam o histórico de preços do IPCA-Casa sem somar novamente no total de gastos mensais.
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* TAB 2: EXTRATO BANCÁRIO */}
            {reviewSubTab === 'extrato' && (
              <div className="space-y-3">
                {statementPeriodSummaries.length > 0 && (
                  <div className="rounded-xl border border-[#dce9ff] bg-[#f8f9ff] px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#45464d]">
                    {statementPeriodSummaries.map((doc) => (
                      <span key={doc.id} className="inline-flex flex-wrap items-center gap-1.5">
                        <strong className="text-[#0b1c30]">
                          {doc.establishmentOrInstitution || doc.fileName}:
                        </strong>
                        {doc.periodStart || doc.periodEnd ? (
                          <span>
                            Período {doc.periodStart ? formatIsoDateBR(doc.periodStart) : '—'} a{' '}
                            {doc.periodEnd ? formatIsoDateBR(doc.periodEnd) : '—'}
                          </span>
                        ) : null}
                        {typeof doc.statementBalance === 'number' && (
                          <span className="font-mono font-semibold text-[#006a61] tabular-nums">
                            · Saldo final {formatBRL(doc.statementBalance)}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <p className="text-xs text-[#5a5c64]">
                    Transferências entre contas próprias e pagamentos de fatura de cartão são sinalizados e desmarcados automaticamente para evitar duplicidade.
                  </p>
                  {expensesState.some(
                    (e) =>
                      !e.isInternalTransfer &&
                      !e.isCardBillPayment &&
                      (e.category === 'Outros' || e.category === 'Outros gastos' || e.categoryConfidence !== 'alta')
                  ) && (
                    <button
                      type="button"
                      disabled={isSuggestingAi}
                      onClick={() => void handleAiCategorizePending()}
                      className="min-h-[38px] px-3.5 rounded-lg border border-[#006a61] text-[#006a61] hover:bg-[#e6f7f5] text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                        rule
                      </span>
                      <span>
                        {isSuggestingAi ? 'Classificando...' : 'Classificar pendentes por regras'}
                      </span>
                    </button>
                  )}
                </div>

                {expensesState.length === 0 ? (
                  <p className="text-sm text-[#5a5c64] py-4 text-center">
                    Nenhuma saída de extrato bancário identificada neste lote.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {/* Busca e filtros rápidos para revisar extratos extensos com dezenas ou centenas de lançamentos */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <input
                        type="search"
                        value={expenseSearchQuery}
                        onChange={(e) => setExpenseSearchQuery(e.target.value)}
                        placeholder="Filtrar por estabelecimento, descrição ou categoria..."
                        aria-label="Filtrar movimentações do extrato"
                        className="min-h-[38px] flex-1 px-3 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-xs text-[#0b1c30] placeholder:text-[#76777d]"
                      />
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {(
                          [
                            { id: 'todos', label: `Todas (${expensesState.length})` },
                            {
                              id: 'revisar',
                              label: `Revisar (${
                                expensesState.filter(
                                  (e) =>
                                    !e.isInternalTransfer &&
                                    !e.isCardBillPayment &&
                                    (e.needsReview ||
                                      e.category === 'Outros' ||
                                      e.category === 'Outros gastos' ||
                                      e.categoryConfidence === 'baixa' ||
                                      e.establishmentDivision === 'nao_identificado')
                                ).length
                              })`,
                            },
                            {
                              id: 'ignorados',
                              label: `Ignoradas/Transf. (${
                                expensesState.filter(
                                  (e) => !e.included || e.isInternalTransfer || e.isCardBillPayment
                                ).length
                              })`,
                            },
                          ] as const
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setExpenseFilterMode(f.id)}
                            className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                              expenseFilterMode === f.id
                                ? 'bg-[#0b1c30] text-[#ffffff] border-[#0b1c30]'
                                : 'bg-[#ffffff] text-[#45464d] border-[#dce9ff] hover:border-[#0b1c30]'
                            }`}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#dce9ff] overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#f8f9ff] text-[#45464d] font-mono uppercase text-[10px]">
                          <tr>
                            <th className="py-2.5 px-3">Incluir</th>
                            <th className="py-2.5 px-3">Data</th>
                            <th className="py-2.5 px-3">Descrição</th>
                            <th className="py-2.5 px-3">Meio</th>
                            <th className="py-2.5 px-3">Categoria</th>
                            <th className="py-2.5 px-3 text-right">Valor</th>
                            <th className="py-2.5 px-3 text-right">Ações</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eff4ff]">
                          {expensesState
                            .filter((exp) => {
                              const isTransferOrBill = exp.isInternalTransfer || exp.isCardBillPayment;
                              if (expenseFilterMode === 'revisar') {
                                if (isTransferOrBill) return false;
                                const pending =
                                  exp.needsReview ||
                                  exp.category === 'Outros' ||
                                  exp.category === 'Outros gastos' ||
                                  exp.categoryConfidence === 'baixa' ||
                                  exp.establishmentDivision === 'nao_identificado';
                                if (!pending) return false;
                              } else if (expenseFilterMode === 'ignorados') {
                                if (exp.included && !isTransferOrBill) return false;
                              }
                              const q = expenseSearchQuery.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                exp.description.toLowerCase().includes(q) ||
                                (exp.merchantName || '').toLowerCase().includes(q) ||
                                exp.category.toLowerCase().includes(q) ||
                                (exp.paymentChannel || '').toLowerCase().includes(q)
                              );
                            })
                            .map((exp) => {
                              const isTransferOrBill = exp.isInternalTransfer || exp.isCardBillPayment;
                              const isRowEditing = editingExpenseRowId === exp.id;
                              return (
                                <tr
                                  key={exp.id}
                                  className={isTransferOrBill ? 'bg-[#fbfcff] text-[#76777d]' : ''}
                                >
                                  <td className="py-2.5 px-3">
                                    <input
                                      type="checkbox"
                                      checked={exp.included && !isTransferOrBill}
                                      disabled={isTransferOrBill}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setExpensesState((prev) =>
                                          prev.map((item) =>
                                            item.id === exp.id ? { ...item, included: checked } : item
                                          )
                                        );
                                      }}
                                      className="w-4 h-4 accent-[#006a61] cursor-pointer"
                                    />
                                  </td>
                                  <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                                    {isRowEditing ? (
                                      <input
                                        type="date"
                                        value={exp.date || ''}
                                        aria-label="Editar data da movimentação"
                                        onChange={(e) => {
                                          const nextDate = e.target.value;
                                          setExpensesState((prev) =>
                                            prev.map((item) =>
                                              item.id === exp.id ? { ...item, date: nextDate } : item
                                            )
                                          );
                                        }}
                                        className="min-h-[32px] px-2 rounded-lg border border-[#006a61] bg-[#ffffff] text-xs font-mono text-[#0b1c30]"
                                      />
                                    ) : exp.date ? (
                                      formatIsoDateBR(exp.date)
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    {isRowEditing ? (
                                      <input
                                        type="text"
                                        value={exp.description}
                                        aria-label="Editar descrição da movimentação"
                                        onChange={(e) => {
                                          const nextDesc = e.target.value;
                                          setExpensesState((prev) =>
                                            prev.map((item) =>
                                              item.id === exp.id ? { ...item, description: nextDesc } : item
                                            )
                                          );
                                        }}
                                        className="min-h-[32px] w-full min-w-[180px] px-2 rounded-lg border border-[#006a61] bg-[#ffffff] text-xs text-[#0b1c30]"
                                      />
                                    ) : (
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-medium text-[#0b1c30]">{exp.description}</span>
                                        {exp.installmentCurrent && exp.installmentTotal ? (
                                          <span className="px-1.5 py-0.5 rounded bg-[#eef2ff] text-[#3730a3] font-mono text-[10px] font-semibold">
                                            Parcela {exp.installmentCurrent}/{exp.installmentTotal}
                                          </span>
                                        ) : null}
                                      </div>
                                    )}
                                    {exp.establishmentDivision && !isTransferOrBill && (
                                      <div className="text-[11px] text-[#5a5c64]">
                                        Divisão: {getDivisionDefinition(exp.establishmentDivision).label}
                                        {exp.classificationSource === 'user_learned'
                                          ? ' · Preferência memorizada'
                                          : exp.classificationSource === 'brasilapi_cnae'
                                          ? ' · Identificado via CNPJ'
                                          : exp.establishmentDivision === 'nao_identificado'
                                          ? ' · Confirme acima ou na Cesta de Produtos'
                                          : ''}
                                      </div>
                                    )}
                                    {isTransferOrBill && (
                                      <div className="text-[11px] text-[#92400e]">
                                        {exp.isInternalTransfer
                                          ? 'Transferência entre contas próprias — ignorada para evitar duplicidade'
                                          : 'Pagamento de fatura de cartão — ignorado para evitar duplicidade'}
                                      </div>
                                    )}
                                    {exp.isPossibleDuplicate && !isTransferOrBill && (
                                      <div className="text-[11px] text-[#92400e]">
                                        {exp.exclusionReason || 'Possível duplicidade com lançamento existente'}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 whitespace-nowrap text-[#5a5c64]">
                                    {exp.paymentChannel || 'Outro'}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <select
                                      value={exp.category}
                                      disabled={isTransferOrBill}
                                      onChange={(e) => {
                                        const nextCat = e.target.value as ExpenseSmartCategory;
                                        const nextDiv = mapSmartCategoryToEstablishmentDivision(
                                          nextCat,
                                          exp.description
                                        );
                                        setExpensesState((prev) =>
                                          prev.map((item) =>
                                            item.id === exp.id
                                              ? {
                                                  ...item,
                                                  category: nextCat,
                                                  establishmentDivision: nextDiv,
                                                  classificationSource: 'user_learned',
                                                  classificationConfirmed: true,
                                                  needsReview: false,
                                                  categoryConfidence: 'alta',
                                                }
                                              : item
                                          )
                                        );
                                        if (
                                          onLearnEstablishmentPreference &&
                                          nextDiv !== 'nao_identificado'
                                        ) {
                                          void onLearnEstablishmentPreference({
                                            displayName: exp.description,
                                            cnpj: exp.establishmentCnpj,
                                            nextDivision: nextDiv,
                                          });
                                        }
                                      }}
                                      className="min-h-[34px] px-2 rounded-lg border border-[#dce9ff] bg-[#ffffff] text-xs text-[#0b1c30]"
                                    >
                                      {SMART_IMPORT_PRIMARY_CATEGORIES.map((cat) => (
                                        <option key={cat} value={cat}>
                                          {cat}
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-[#0b1c30]">
                                    {isRowEditing ? (
                                      <input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        value={exp.amount ?? ''}
                                        aria-label="Editar valor da movimentação"
                                        onChange={(e) => {
                                          const parsed = Number(e.target.value);
                                          if (!Number.isFinite(parsed) || parsed < 0) return;
                                          setExpensesState((prev) =>
                                            prev.map((item) =>
                                              item.id === exp.id ? { ...item, amount: parsed } : item
                                            )
                                          );
                                        }}
                                        className="min-h-[32px] w-24 px-2 rounded-lg border border-[#006a61] bg-[#ffffff] text-right text-xs font-mono text-[#0b1c30]"
                                      />
                                    ) : (
                                      formatBRL(exp.amount)
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingExpenseRowId(isRowEditing ? null : exp.id)
                                        }
                                        title={isRowEditing ? 'Concluir edição' : 'Editar data, descrição ou valor'}
                                        className="min-h-[30px] px-2 rounded-md border border-[#dce9ff] hover:border-[#0b1c30] text-[11px] font-semibold text-[#0b1c30] cursor-pointer"
                                      >
                                        {isRowEditing ? 'OK' : 'Editar'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setExpensesState((prev) =>
                                            prev.map((item) =>
                                              item.id === exp.id
                                                ? {
                                                    ...item,
                                                    isInternalTransfer: !item.isInternalTransfer,
                                                    included: item.isInternalTransfer ? true : false,
                                                    exclusionReason: item.isInternalTransfer
                                                      ? undefined
                                                      : 'Marcada manualmente como transferência interna',
                                                  }
                                                : item
                                            )
                                          );
                                        }}
                                        title={
                                          exp.isInternalTransfer
                                            ? 'Desmarcar transferência interna'
                                            : 'Marcar como transferência interna (não soma nos gastos)'
                                        }
                                        className={`min-h-[30px] px-2 rounded-md border text-[11px] font-semibold cursor-pointer ${
                                          exp.isInternalTransfer
                                            ? 'border-[#f5d08a] bg-[#fffdf5] text-[#92400e]'
                                            : 'border-[#dce9ff] text-[#5a5c64] hover:border-[#0b1c30]'
                                        }`}
                                      >
                                        {exp.isInternalTransfer ? 'Reativar' : 'Transf.'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setExpensesState((prev) =>
                                            prev.filter((item) => item.id !== exp.id)
                                          );
                                          if (editingExpenseRowId === exp.id) {
                                            setEditingExpenseRowId(null);
                                          }
                                        }}
                                        title="Excluir esta linha do lote"
                                        className="min-h-[30px] px-2 rounded-md border border-[#ffdad6] text-[#ba1a1a] hover:bg-[#fff5f5] text-[11px] font-semibold cursor-pointer"
                                      >
                                        Excluir
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: DUPLICIDADES (EXTRATO ↔ NOTA FISCAL) */}
            {reviewSubTab === 'duplicidades' && (
              <div className="space-y-3">
                {crossMatchesState.length === 0 ? (
                  <p className="text-sm text-[#5a5c64] py-4 text-center">
                    Nenhuma sobreposição entre extrato bancário e nota fiscal foi detectada neste lote.
                  </p>
                ) : (
                  crossMatchesState.map((match) => (
                    <div
                      key={match.id}
                      className="rounded-xl border border-[#f5d08a] bg-[#fffdf5] p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-[#0b1c30]">
                          <span className="material-symbols-outlined text-[20px] text-[#b45309]" aria-hidden="true">
                            merge_type
                          </span>
                          <span>
                            {match.isRetroactiveBasketMatch
                              ? 'Nota fiscal corresponde a uma compra geral já cadastrada na Cesta'
                              : 'Possível mesma compra no Extrato e na Nota Fiscal'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold ${
                              match.confidenceTier === 'muito_alta'
                                ? 'bg-[#e6f7f5] text-[#00514a]'
                                : 'bg-[#fef3c7] text-[#92400e]'
                            }`}
                          >
                            {match.confidenceTier === 'muito_alta'
                              ? 'Confiança Muito Alta'
                              : 'Confiança Média'}{' '}
                            · {Math.round(match.score * 100)}%
                          </span>
                          <span className="text-xs text-[#92400e]">{match.reason}</span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="rounded-lg bg-[#ffffff] border border-[#dce9ff] p-3">
                          <div className="text-[10px] font-mono uppercase text-[#5a5c64]">
                            {match.isRetroactiveBasketMatch
                              ? 'Compra Geral Já na Cesta (Extrato Anterior)'
                              : 'No Extrato Bancário'}
                          </div>
                          <div className="font-semibold text-[#0b1c30] mt-0.5">
                            {match.statementDescription}
                          </div>
                          <div className="text-[#5a5c64] mt-0.5">
                            {match.statementDate ? formatIsoDateBR(match.statementDate) : '—'} ·{' '}
                            <span className="font-mono font-semibold text-[#0b1c30]">
                              {formatBRL(match.statementAmount)}
                            </span>
                          </div>
                        </div>

                        <div className="rounded-lg bg-[#ffffff] border border-[#dce9ff] p-3">
                          <div className="text-[10px] font-mono uppercase text-[#5a5c64]">
                            Na Nota Fiscal
                          </div>
                          <div className="font-semibold text-[#0b1c30] mt-0.5">
                            {match.receiptEstablishment}
                          </div>
                          <div className="text-[#5a5c64] mt-0.5">
                            {match.receiptDate ? formatIsoDateBR(match.receiptDate) : '—'} ·{' '}
                            <span className="font-mono font-semibold text-[#0b1c30]">
                              {formatBRL(match.receiptTotal)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            {
                              value: 'merge_enrich' as CrossDocumentDuplicateResolution,
                              label: match.isRetroactiveBasketMatch
                                ? 'Substituir compra geral pelo detalhamento da nota — gasto contado 1x (Recomendado)'
                                : 'Vincular e manter 1 despesa enriquecida (Recomendado)',
                            },
                            {
                              value: 'keep_both' as CrossDocumentDuplicateResolution,
                              label: 'Manter ambas separadas',
                            },
                            {
                              value: 'skip_receipt' as CrossDocumentDuplicateResolution,
                              label: 'Ignorar nota duplicada',
                            },
                          ] as const
                        ).map((opt) => {
                          const selected = match.resolution === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => updateCrossMatchResolution(match.id, opt.value)}
                              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-[#006a61] text-[#ffffff] border-[#006a61]'
                                  : 'bg-[#ffffff] text-[#0b1c30] border-[#dce9ff] hover:border-[#0b1c30]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* TAB 4: ENTRADAS E RECEITAS */}
            {reviewSubTab === 'entradas' && (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <p className="text-xs text-[#5a5c64]">
                    Confirme quais entradas identificadas no extrato devem ser somadas à sua renda mensal.
                    Entradas não marcadas não serão contabilizadas.
                  </p>
                  {inflowsState.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const allChecked = inflowsState
                          .filter((i) => !i.isInternalTransfer)
                          .every((i) => i.confirmed);
                        setInflowsState((prev) =>
                          prev.map((i) =>
                            i.isInternalTransfer ? i : { ...i, confirmed: !allChecked }
                          )
                        );
                      }}
                      className="min-h-[36px] px-3 rounded-lg border border-[#dce9ff] text-xs font-semibold text-[#0b1c30] hover:border-[#0b1c30] shrink-0 cursor-pointer"
                    >
                      Alternar seleção rápida
                    </button>
                  )}
                </div>

                {inflowsState.length === 0 ? (
                  <p className="text-sm text-[#5a5c64] py-4 text-center">
                    Nenhuma entrada ou receita bancária identificada neste lote.
                  </p>
                ) : (
                  <div className="divide-y divide-[#eff4ff] rounded-xl border border-[#dce9ff]">
                    {inflowsState.map((inf) => (
                      <div
                        key={inf.id}
                        className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <label className="flex items-start gap-3 cursor-pointer min-w-0">
                          <input
                            type="checkbox"
                            checked={inf.confirmed && !inf.isInternalTransfer}
                            disabled={inf.isInternalTransfer}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setInflowsState((prev) =>
                                prev.map((item) =>
                                  item.id === inf.id ? { ...item, confirmed: checked } : item
                                )
                              );
                            }}
                            className="mt-1 w-4 h-4 accent-[#006a61]"
                          />
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[#0b1c30] truncate">
                              {inf.description}
                            </div>
                            <div className="text-xs text-[#5a5c64]">
                              {inf.date ? formatIsoDateBR(inf.date) : 'Data não informada'} ·{' '}
                              {inf.isInternalTransfer
                                ? 'Transferência interna (desmarcada)'
                                : inf.inflowKind === 'salario'
                                ? 'Possível salário / remuneração'
                                : inf.inflowKind === 'pix_recebido'
                                ? 'PIX recebido'
                                : inf.inflowKind === 'rendimento'
                                ? 'Rendimento financeiro'
                                : inf.inflowKind === 'reembolso'
                                ? 'Reembolso'
                                : 'Entrada / Receita'}
                            </div>
                          </div>
                        </label>
                        <div className="text-sm font-mono font-bold tabular-nums text-[#006a61] shrink-0">
                          + {formatBRL(inf.amount)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 5: RECORRÊNCIAS */}
            {reviewSubTab === 'recorrencias' && (
              <div className="space-y-3">
                {recurrencesState.length === 0 ? (
                  <p className="text-sm text-[#5a5c64] py-4 text-center">
                    Nenhuma despesa recorrente detectada com múltiplos meses neste lote.
                  </p>
                ) : (
                  recurrencesState.map((rec) => (
                    <div
                      key={rec.id}
                      className="rounded-xl border border-[#dce9ff] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={rec.confirmed}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRecurrencesState((prev) =>
                              prev.map((r) =>
                                r.id === rec.id ? { ...r, confirmed: checked } : r
                              )
                            );
                          }}
                          className="mt-1 w-4 h-4 accent-[#006a61]"
                        />
                        <div>
                          <div className="text-sm font-semibold text-[#0b1c30]">{rec.label}</div>
                          <div className="text-xs text-[#5a5c64]">
                            {rec.category} · {rec.occurrencesCount} ocorrência(s) ({rec.frequencyLabel})
                          </div>
                        </div>
                      </label>
                      <div className="text-right font-mono font-bold tabular-nums text-sm text-[#0b1c30] shrink-0">
                        {formatBRL(rec.averageAmount)}/mês
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="px-5 py-4 bg-[#f8f9ff] border-t border-[#dce9ff] space-y-3">
            {commitInlineError && (
              <div
                role="alert"
                className="rounded-xl border border-[#f5c2c0] bg-[#fff5f5] px-4 py-3 text-xs sm:text-sm text-[#93000a] flex items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2">
                  <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5" aria-hidden="true">
                    error
                  </span>
                  <span>{commitInlineError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCommitInlineError(null)}
                  className="text-xs font-semibold underline cursor-pointer shrink-0"
                >
                  Fechar
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                disabled={isSavingCommit}
                onClick={() => {
                  if (isSavingCommit) return;
                  resetCommitProgressRefs();
                  setBatchResult(null);
                  setReceiptsState([]);
                  setExpensesState([]);
                  setInflowsState([]);
                  setRecurrencesState([]);
                  setCrossMatchesState([]);
                  setQueueItems([]);
                  setConfirmedQuickExpenseIds({});
                  setEditingQuickExpenseId(null);
                  onClearBackgroundImportJob?.();
                }}
                className="min-h-[44px] px-4 rounded-xl border border-[#dce9ff] bg-[#ffffff] text-xs font-semibold text-[#45464d] hover:text-[#0b1c30] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Descartar revisão
              </button>

              <div className="flex flex-col items-stretch sm:items-end gap-1">
                <button
                  type="button"
                  disabled={isSavingCommit}
                  aria-busy={isSavingCommit}
                  onClick={() => void handleConfirmIntegration()}
                  className="min-h-[44px] px-5 rounded-xl bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {isSavingCommit ? (
                    <span
                      className="w-4 h-4 rounded-full border-2 border-[#ffffff]/40 border-t-[#ffffff] animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                      check_circle
                    </span>
                  )}
                  <span>
                    {isSavingCommit
                      ? 'Salvando e integrando suas movimentações...'
                      : hasPartialSavePending
                        ? 'Tentar salvar pendentes novamente'
                        : 'Confirmar e Integrar ao Controle Financeiro'}
                  </span>
                </button>
                {isSavingCommit && (
                  <span className="text-[11px] text-[#5a5c64]">
                    Aguarde a confirmação do banco de dados antes de sair desta tela.
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* HISTÓRICO DE IMPORTAÇÕES */}
      <section className="rounded-2xl bg-[#ffffff] border border-[#dce9ff] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[#0b1c30]">
              Histórico de Importações
            </h2>
            <p className="text-xs text-[#5a5c64]">
              Consulte dados extraídos, acesse documentos originais salvos com privacidade ou exclua arquivos a qualquer momento.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="search"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Buscar arquivo ou estabelecimento..."
              className="min-h-[40px] px-3 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] text-xs text-[#0b1c30] w-full sm:w-60 focus:outline-none focus:border-[#006a61]"
            />
            <select
              value={historyStatusFilter}
              onChange={(e) =>
                setHistoryStatusFilter(
                  e.target.value as 'todos' | SmartImportProcessingStatus
                )
              }
              aria-label="Filtrar por status"
              className="min-h-[40px] px-3 rounded-lg border border-[#dce9ff] bg-[#f8f9ff] text-xs font-medium text-[#0b1c30]"
            >
              <option value="todos">Todos os status</option>
              <option value="concluido">Concluído</option>
              <option value="revisao">Necessita de revisão</option>
              <option value="falha">Falha no processamento</option>
              <option value="processando">Processando</option>
              <option value="aguardando">Aguardando processamento</option>
            </select>
          </div>
        </div>

        {filteredHistory.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#dce9ff] bg-[#f8f9ff] p-8 text-center space-y-1">
            <span className="material-symbols-outlined text-[30px] text-[#76777d]" aria-hidden="true">
              folder_open
            </span>
            <div className="text-sm font-medium text-[#0b1c30]">
              Nenhum documento importado encontrado
            </div>
            <p className="text-xs text-[#5a5c64]">
              Envie seu primeiro extrato bancário ou nota fiscal acima para iniciar seu histórico.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#eff4ff] border border-[#eff4ff] rounded-xl overflow-hidden">
            {filteredHistory.map((docRec) => {
              const statusKey: SmartImportProcessingStatus =
                docRec.processingStatus || 'concluido';
              const st = STATUS_META[statusKey] || STATUS_META.concluido;
              const methodMeta = docRec.processingMethod
                ? PROCESSING_METHOD_META[docRec.processingMethod]
                : null;
              const restorableItem = restorableItemByDocId.get(docRec.id);
              const movements =
                typeof docRec.movementsCount === 'number'
                  ? docRec.movementsCount
                  : docRec.extractedExpensesCount +
                    docRec.extractedProductsCount +
                    docRec.extractedSalariesCount;
              return (
                <div
                  key={docRec.id}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-[#fbfcff] transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#0b1c30] truncate max-w-[300px] sm:max-w-md">
                        {docRec.fileName}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium ${st.bgClass} ${st.textClass}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${st.dotClass}`} />
                        <span>{st.label}</span>
                      </span>
                      {methodMeta && (
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-medium ${methodMeta.badgeClass}`}
                        >
                          {methodMeta.label}
                        </span>
                      )}
                      {docRec.hasTotalDivergence && (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[#ffdad6] text-[#93000a]">
                          Divergência na soma
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#5a5c64] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{DOC_TYPE_LABELS[docRec.documentType] || 'Documento'}</span>
                      {docRec.establishmentOrInstitution && (
                        <>
                          <span>·</span>
                          <span>{docRec.establishmentOrInstitution}</span>
                        </>
                      )}
                      {(docRec.periodStart || docRec.periodEnd) && (
                        <>
                          <span>·</span>
                          <span>
                            Período {docRec.periodStart ? formatIsoDateBR(docRec.periodStart) : '—'} a{' '}
                            {docRec.periodEnd ? formatIsoDateBR(docRec.periodEnd) : '—'}
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span>Enviado em {formatDateTimeBR(docRec.importedAt)}</span>
                      <span>·</span>
                      <span>{movements} movimentação(ões)</span>
                      {typeof docRec.totalAmount === 'number' && docRec.totalAmount > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono font-semibold text-[#0b1c30] tabular-nums">
                            {formatBRL(docRec.totalAmount)}
                          </span>
                        </>
                      )}
                      {typeof docRec.statementBalance === 'number' && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-[#006a61] tabular-nums">
                            Saldo {formatBRL(docRec.statementBalance)}
                          </span>
                        </>
                      )}
                    </div>
                    {docRec.errorMessage && (
                      <div className="text-[11px] text-[#93000a]">
                        Erro registrado: {docRec.errorMessage}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setInspectDoc(docRec)}
                      className="min-h-[38px] px-3 rounded-lg border border-[#dce9ff] hover:border-[#0b1c30] text-xs font-semibold text-[#0b1c30] flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                        visibility
                      </span>
                      <span>Ver dados</span>
                    </button>

                    <button
                      type="button"
                      title={
                        isDemo
                          ? DEMO_LOCKED_TOOLTIP
                          : docRec.storagePath
                          ? 'Consultar arquivo original salvo no Storage privado'
                          : 'Arquivo original não arquivado neste registro'
                      }
                      onClick={() => void handleOpenOriginalDocument(docRec)}
                      className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                        isDemo || !docRec.storagePath
                          ? 'border-[#eff4ff] text-[#76777d] bg-[#f8f9ff]'
                          : 'border-[#dce9ff] hover:border-[#006a61] text-[#006a61]'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                        {isDemo ? 'lock' : 'attach_file'}
                      </span>
                      <span>Original</span>
                    </button>

                    <button
                      type="button"
                      disabled={reprocessingDocId === docRec.id || isProcessing}
                      title={
                        isDemo
                          ? DEMO_LOCKED_TOOLTIP
                          : docRec.storagePath
                          ? 'Reprocessar este documento a partir do arquivo original salvo'
                          : 'Reenvie o arquivo acima para reprocessar'
                      }
                      onClick={() => void handleReprocessHistoryDocument(docRec)}
                      className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                        isDemo
                          ? 'border-[#eff4ff] text-[#76777d] bg-[#f8f9ff]'
                          : 'border-[#dce9ff] hover:border-[#0b1c30] text-[#0b1c30]'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                        {isDemo ? 'lock' : 'refresh'}
                      </span>
                      <span>{reprocessingDocId === docRec.id ? 'Carregando...' : 'Reprocessar'}</span>
                    </button>

                    {restorableItem && onUndoReconciliation && (
                      <button
                        type="button"
                        disabled={undoingItemId === restorableItem.id}
                        title={
                          isDemo
                            ? DEMO_LOCKED_TOOLTIP
                            : 'Desfazer conciliação e restaurar compra original sem perder histórico'
                        }
                        onClick={() => void handleTriggerUndoReconciliation(restorableItem.id)}
                        className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                          isDemo
                            ? 'border-[#eff4ff] text-[#76777d] bg-[#f8f9ff]'
                            : 'border-[#f5d08a] hover:bg-[#fef3c7] text-[#92400e]'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                          {isDemo ? 'lock' : 'undo'}
                        </span>
                        <span>
                          {undoingItemId === restorableItem.id
                            ? 'Desfazendo...'
                            : 'Desfazer conciliação'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      title={isDemo ? DEMO_LOCKED_TOOLTIP : 'Excluir documento e opcionalmente seus lançamentos'}
                      onClick={() => {
                        if (isDemo) {
                          onDemoWriteBlocked('Excluir documento importado');
                          return;
                        }
                        setDeleteAlsoLinked(true);
                        setDeleteTargetDoc(docRec);
                      }}
                      className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                        isDemo
                          ? 'border-[#eff4ff] text-[#76777d] bg-[#f8f9ff]'
                          : 'border-[#ffdad6] hover:bg-[#ffdad6]/40 text-[#ba1a1a]'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                        {isDemo ? 'lock' : 'delete'}
                      </span>
                      <span>Excluir</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Modal: Ver Dados Extraídos */}
      {inspectDoc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Dados extraídos do documento"
          className="fixed inset-0 z-50 bg-[#0b1c30]/50 flex items-center justify-center p-4"
        >
          <div className="bg-[#ffffff] rounded-2xl border border-[#dce9ff] max-w-2xl w-full max-h-[85vh] overflow-y-auto shadow-2xl">
            <div className="p-5 border-b border-[#eff4ff] flex items-center justify-between gap-3 sticky top-0 bg-[#ffffff]">
              <div className="min-w-0">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#006a61]">
                  DADOS EXTRAÍDOS
                </div>
                <h3 className="text-base font-semibold text-[#0b1c30] truncate">
                  {inspectDoc.fileName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectDoc(null)}
                aria-label="Fechar detalhes"
                className="w-10 h-10 rounded-lg hover:bg-[#eff4ff] flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="rounded-lg bg-[#f8f9ff] p-3">
                  <div className="text-[#5a5c64]">Tipo</div>
                  <div className="font-semibold text-[#0b1c30] mt-0.5">
                    {DOC_TYPE_LABELS[inspectDoc.documentType] || 'Documento'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#f8f9ff] p-3">
                  <div className="text-[#5a5c64]">Total processado</div>
                  <div className="font-mono font-bold text-[#0b1c30] mt-0.5 tabular-nums">
                    {typeof inspectDoc.totalAmount === 'number'
                      ? formatBRL(inspectDoc.totalAmount)
                      : '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#f8f9ff] p-3">
                  <div className="text-[#5a5c64]">Vínculos salvos</div>
                  <div className="font-semibold text-[#0b1c30] mt-0.5">
                    {inspectDoc.linkedItemIds.length} gasto(s) · {inspectDoc.linkedPriceIds.length} preço(s) · {inspectDoc.linkedIncomeIds.length} entrada(s)
                  </div>
                </div>
                {(inspectDoc.periodStart || inspectDoc.periodEnd) && (
                  <div className="rounded-lg bg-[#f8f9ff] p-3">
                    <div className="text-[#5a5c64]">Período do documento</div>
                    <div className="font-semibold text-[#0b1c30] mt-0.5">
                      {inspectDoc.periodStart ? formatIsoDateBR(inspectDoc.periodStart) : '—'} a{' '}
                      {inspectDoc.periodEnd ? formatIsoDateBR(inspectDoc.periodEnd) : '—'}
                    </div>
                  </div>
                )}
                {typeof inspectDoc.statementBalance === 'number' && (
                  <div className="rounded-lg bg-[#f8f9ff] p-3">
                    <div className="text-[#5a5c64]">Saldo final</div>
                    <div className="font-mono font-bold text-[#006a61] mt-0.5 tabular-nums">
                      {formatBRL(inspectDoc.statementBalance)}
                    </div>
                  </div>
                )}
                {inspectDoc.processingMethod && (
                  <div className="rounded-lg bg-[#f8f9ff] p-3">
                    <div className="text-[#5a5c64]">Método de leitura</div>
                    <div className="font-semibold text-[#0b1c30] mt-0.5">
                      {PROCESSING_METHOD_META[inspectDoc.processingMethod]?.label ||
                        inspectDoc.processingMethod}
                    </div>
                  </div>
                )}
              </div>

              {inspectDoc.errorMessage && (
                <div className="rounded-lg bg-[#fff5f5] border border-[#f5c2c0] p-3 text-[#93000a]">
                  <strong>Erro registrado:</strong> {inspectDoc.errorMessage}
                </div>
              )}

              {inspectDoc.receiptMetadata && (
                <div className="space-y-3 pt-2 border-t border-[#eff4ff]">
                  <div className="font-semibold text-[#0b1c30]">
                    Detalhamento da Nota Fiscal (Transação Única)
                  </div>
                  <div className="text-[#45464d] flex flex-wrap gap-x-3 gap-y-1">
                    {inspectDoc.receiptMetadata.cnpj && (
                      <span>CNPJ: {inspectDoc.receiptMetadata.cnpj}</span>
                    )}
                    {inspectDoc.receiptMetadata.purchaseDate && (
                      <span>Data: {formatIsoDateBR(inspectDoc.receiptMetadata.purchaseDate)}</span>
                    )}
                    {inspectDoc.receiptMetadata.purchaseTime && (
                      <span>Hora: {inspectDoc.receiptMetadata.purchaseTime}</span>
                    )}
                    {inspectDoc.receiptMetadata.paymentMethod && (
                      <span>Pagamento: {inspectDoc.receiptMetadata.paymentMethod}</span>
                    )}
                    {inspectDoc.receiptMetadata.discountTotal ? (
                      <span>
                        Desconto: {formatBRL(inspectDoc.receiptMetadata.discountTotal)}
                      </span>
                    ) : null}
                  </div>

                  {inspectDoc.receiptMetadata.itemsSummary &&
                    inspectDoc.receiptMetadata.itemsSummary.length > 0 && (
                      <div className="rounded-lg border border-[#dce9ff] overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#f8f9ff] text-[#45464d] font-mono uppercase text-[10px]">
                            <tr>
                              <th className="py-2 px-3">Produto</th>
                              <th className="py-2 px-3">Categoria</th>
                              <th className="py-2 px-3 text-right">Qtd</th>
                              <th className="py-2 px-3 text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eff4ff]">
                            {inspectDoc.receiptMetadata.itemsSummary.map((item, idx) => (
                              <tr key={`${item.name}-${idx}`}>
                                <td className="py-2 px-3 font-medium text-[#0b1c30]">{item.name}</td>
                                <td className="py-2 px-3 text-[#5a5c64]">{item.category || 'Outros'}</td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  {item.quantity ?? 1}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-semibold tabular-nums">
                                  {formatBRL(item.lineTotal)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Visualizar Documento Original (Firebase Storage Privado) */}
      {previewDoc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Documento original"
          className="fixed inset-0 z-50 bg-[#0b1c30]/60 flex items-center justify-center p-4"
        >
          <div className="bg-[#ffffff] rounded-2xl border border-[#dce9ff] max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="p-4 border-b border-[#eff4ff] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#006a61]">
                  ARQUIVO ORIGINAL PRIVADO
                </div>
                <h3 className="text-sm font-semibold text-[#0b1c30] truncate">
                  {previewDoc.doc.fileName}
                </h3>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {previewDoc.url && (
                  <a
                    href={previewDoc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={previewDoc.doc.fileName}
                    className="min-h-[36px] px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[16px]">download</span>
                    <span>Baixar</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  aria-label="Fechar visualizador"
                  className="w-9 h-9 rounded-lg hover:bg-[#eff4ff] flex items-center justify-center cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[20px]">close</span>
                </button>
              </div>
            </div>

            <div className="p-4 flex-1 overflow-auto bg-[#f8f9ff] flex items-center justify-center min-h-[280px]">
              {previewDoc.loading ? (
                <div className="text-sm text-[#45464d]">Carregando arquivo seguro...</div>
              ) : previewDoc.error ? (
                <div className="text-sm text-[#93000a] text-center max-w-md">
                  {previewDoc.error}
                </div>
              ) : previewDoc.doc.mimeType.startsWith('image/') ? (
                <img
                  src={previewDoc.url}
                  alt={previewDoc.doc.fileName}
                  className="max-w-full max-h-[68vh] rounded-lg object-contain border border-[#dce9ff]"
                />
              ) : previewDoc.doc.mimeType === 'application/pdf' ? (
                <iframe
                  src={previewDoc.url}
                  title={previewDoc.doc.fileName}
                  className="w-full h-[68vh] rounded-lg border border-[#dce9ff] bg-[#ffffff]"
                />
              ) : (
                <div className="text-center space-y-3">
                  <span className="material-symbols-outlined text-[40px] text-[#006a61]">
                    description
                  </span>
                  <p className="text-sm text-[#0b1c30]">
                    Este formato ({previewDoc.doc.mimeType}) está pronto para download seguro.
                  </p>
                  <a
                    href={previewDoc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={previewDoc.doc.fileName}
                    className="min-h-[42px] px-4 rounded-xl bg-[#006a61] text-[#ffffff] text-xs font-semibold inline-flex items-center gap-2"
                  >
                    <span className="material-symbols-outlined text-[18px]">download</span>
                    <span>Baixar arquivo original</span>
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmação de Exclusão */}
      {deleteTargetDoc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar exclusão de documento"
          className="fixed inset-0 z-50 bg-[#0b1c30]/50 flex items-center justify-center p-4"
        >
          <div className="bg-[#ffffff] rounded-2xl border border-[#dce9ff] max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[#0b1c30]">
                Excluir documento importado?
              </h3>
              <p className="text-xs text-[#45464d]">
                O arquivo <strong>{deleteTargetDoc.fileName}</strong> será removido permanentemente
                do seu histórico e do armazenamento privado.
              </p>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#f8f9ff] border border-[#dce9ff] text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={deleteAlsoLinked}
                onChange={(e) => setDeleteAlsoLinked(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#ba1a1a]"
              />
              <span className="text-[#0b1c30]">
                Remover também os lançamentos financeiros criados a partir deste documento (
                {deleteTargetDoc.linkedItemIds.length} gasto(s),{' '}
                {deleteTargetDoc.linkedPriceIds.length} preço(s) e{' '}
                {deleteTargetDoc.linkedIncomeIds.length} entrada(s))
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isDeletingDoc}
                onClick={() => setDeleteTargetDoc(null)}
                className="min-h-[40px] px-4 rounded-xl border border-[#dce9ff] text-xs font-semibold text-[#45464d] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingDoc}
                onClick={() => void handleConfirmDeleteDocument()}
                className="min-h-[40px] px-4 rounded-xl bg-[#ba1a1a] hover:bg-[#93000a] text-[#ffffff] text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {isDeletingDoc ? 'Excluindo...' : 'Excluir definitivamente'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
