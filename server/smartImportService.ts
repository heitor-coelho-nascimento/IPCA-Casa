import crypto from 'node:crypto';
import type {
  BasketItem,
  EstablishmentPreferenceRecord,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedReceiptTransaction,
  ExtractedSalaryEntry,
  PriceRecord,
  ProcessedImportDocumentSummary,
  ProductStandardizationRecord,
  SmartImportBatchResult,
  SmartImportConfidence,
  SmartImportDocumentType,
  SmartImportProcessingMethod,
  SmartImportProcessingStatus,
} from '../src/types/index.js';
import {
  assignExtractedSalariesToSlots,
  buildConsolidatedReceiptTransaction,
  classifyDescriptionDeterministic,
  deduplicateExpenses,
  detectCrossDocumentMatches,
  detectRecurringExpenses,
  detectRetroactiveGeneralPurchaseMatches,
  extractBankInflowsFromExpenses,
  isLegacyXlsOle2Header,
  isNfeXmlContent,
  isOfxContent,
  matchExplicitSmartCategory,
  parseCsvToMatrix,
  parseLegacyXlsBuffer,
  parseNfeXml,
  parseOfxStatement,
  parsePastedShoppingList,
  parseSpreadsheetMatrix,
  parseXlsxBuffer,
  reconcileProductsWithExisting,
  round2,
} from '../src/services/smartImport/parsers.js';
import {
  type StructuredDocumentTextResult,
  parseExtractedDocumentText,
} from '../src/services/smartImport/documentTextParsers.js';
import { evaluateExpenseCategoryRules } from '../src/services/rulesCatalog.js';
import { classifyEstablishmentsHybrid } from './establishmentClassifierService.js';
import { standardizeProductsHybrid } from './productStandardizerService.js';
import {
  type LocalPdfTextExtractionResult,
  extractNativePdfText,
} from './pdfTextExtractor.js';
import {
  type ConventionalOcrProvider,
  createConventionalOcrProvider,
} from './conventionalOcrService.js';
import { getDivisionDefinition } from '../src/services/basketCatalog.js';

export const SMART_IMPORT_MAX_FILES_PER_BATCH = 15;
export const SMART_IMPORT_MAX_FILE_BYTES = 8 * 1024 * 1024; // 8 MB por arquivo

export const ALLOWED_SMART_IMPORT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/xml',
  'text/xml',
  'text/csv',
  'text/plain',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/x-ofx',
  'application/ofx',
  'application/octet-stream',
]);

export const ALLOWED_SMART_IMPORT_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.pdf',
  '.xml',
  '.ofx',
  '.qfx',
  '.csv',
  '.xlsx',
  '.xls',
  '.txt',
]);

export interface SmartImportFileInput {
  fileName: string;
  mimeType: string;
  base64Content: string;
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
}

export interface CategoryRuleSuggestion {
  id: string;
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  reason: string;
}

function getFileExtension(fileName: string): string {
  const clean = String(fileName || '').trim().toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot) : '';
}

function hasValidMagicBytes(bytes: Buffer, mimeType: string, ext: string): boolean {
  if (bytes.length < 4) return false;
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg' || ext === '.jpg' || ext === '.jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png' || ext === '.png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType === 'image/webp' || ext === '.webp') {
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'application/pdf' || ext === '.pdf') {
    return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === '.xlsx'
  ) {
    return bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
  }
  if (ext === '.xls' || mimeType === 'application/vnd.ms-excel') {
    if (isLegacyXlsOle2Header(bytes)) return true;
    const sample = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8');
    // Bancos brasileiros frequentemente exportam HTML ou CSV/TSV com extensão .xls
    return /<table|<html|<tr|;|,|\t/i.test(sample);
  }
  return true;
}

function sanitizeFileName(raw: string): string {
  return (
    String(raw || 'documento')
      .replace(/[/\\<>:"|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 160) || 'documento'
  );
}

function resolveCanonicalMime(mimeType: string, ext: string): string {
  const lower = String(mimeType || '').trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (lower && lower !== 'application/octet-stream') return lower;
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.pdf':
      return 'application/pdf';
    case '.xml':
      return 'application/xml';
    case '.ofx':
    case '.qfx':
      return 'application/x-ofx';
    case '.csv':
      return 'text/csv';
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case '.xls':
      return 'application/vnd.ms-excel';
    case '.txt':
      return 'text/plain';
    default:
      return lower || 'application/octet-stream';
  }
}

export interface ExistingDocumentHashRef {
  id: string;
  fileName: string;
  fileHash: string;
  importedAt?: string;
}

export interface SmartImportFileProgressEvent {
  index: number;
  fileName: string;
  status: SmartImportProcessingStatus;
  processingMethod?: SmartImportProcessingMethod;
  errorMessage?: string;
}

function buildDocumentArtifactsFromStructuredText(params: {
  structured: StructuredDocumentTextResult;
  docId: string;
  safeName: string;
  mime: string;
  sizeBytes: number;
  fileHash: string;
  processingMethod: SmartImportProcessingMethod;
  estimatedCostBrl: number;
  extraWarnings?: string[];
  toProcessingStatus: (
    status: 'processado' | 'parcial' | 'erro',
    hasWarningsOrReview: boolean
  ) => SmartImportProcessingStatus;
}): {
  summary: ProcessedImportDocumentSummary;
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  salaries: ExtractedSalaryEntry[];
  receipt: ExtractedReceiptTransaction | null;
  procStatus: SmartImportProcessingStatus;
} {
  const { structured, docId, safeName, mime, sizeBytes, fileHash, processingMethod, estimatedCostBrl } =
    params;
  const isPdf = mime === 'application/pdf';
  const docProducts = structured.products;
  const docExpenses = structured.expenses;
  const docSalaries = structured.salaries;
  const docWarnings = [...(params.extraWarnings || []), ...structured.warnings].map((w) =>
    String(w).slice(0, 240)
  );

  const resolvedDocType: SmartImportDocumentType =
    structured.detectedCategory === 'nota_fiscal'
      ? isPdf
        ? 'nota_fiscal_pdf'
        : 'nota_fiscal_imagem'
      : structured.detectedCategory === 'extrato'
        ? isPdf
          ? 'extrato_pdf'
          : 'extrato_imagem'
        : structured.detectedCategory === 'contracheque'
          ? isPdf
            ? 'contracheque_pdf'
            : 'contracheque_imagem'
          : docProducts.length > 0
            ? isPdf
              ? 'nota_fiscal_pdf'
              : 'nota_fiscal_imagem'
            : docSalaries.length > 0
              ? isPdf
                ? 'contracheque_pdf'
                : 'contracheque_imagem'
              : docExpenses.length > 0
                ? isPdf
                  ? 'extrato_pdf'
                  : 'extrato_imagem'
                : 'desconhecido';

  const isReceiptDoc =
    resolvedDocType === 'nota_fiscal_imagem' || resolvedDocType === 'nota_fiscal_pdf';
  let builtReceipt: ExtractedReceiptTransaction | null = null;
  if (
    isReceiptDoc &&
    (docProducts.length > 0 || (structured.documentTotal !== null && structured.documentTotal > 0))
  ) {
    builtReceipt = buildConsolidatedReceiptTransaction({
      sourceDocId: docId,
      sourceFileName: safeName,
      establishment: structured.establishmentOrInstitution,
      cnpj: structured.cnpj,
      accessKey: structured.accessKey || undefined,
      purchaseDate: structured.documentDate,
      purchaseTime: structured.purchaseTime,
      documentTotal: structured.documentTotal,
      discountTotal: structured.discountTotal,
      feesTotal: structured.feesTotal,
      paymentMethod: structured.paymentMethod,
      products: docProducts,
      warnings: docWarnings,
    });
  }

  const hasAnyExtracted =
    docProducts.length + docExpenses.length + docSalaries.length > 0 || Boolean(builtReceipt);
  const status: 'processado' | 'parcial' = hasAnyExtracted ? 'processado' : 'parcial';
  const stmtValidation = structured.statementValidation;
  const hasStatementDivergence =
    Boolean(stmtValidation && stmtValidation.balanceCheckStatus === 'divergent') ||
    Boolean(stmtValidation && stmtValidation.runningBalanceMismatches > 0);
  const hasReviewSignals =
    docWarnings.length > 0 ||
    Boolean(builtReceipt && builtReceipt.missingFields.length > 0) ||
    Boolean(builtReceipt && builtReceipt.hasTotalDivergence) ||
    Boolean(stmtValidation && stmtValidation.needsReview) ||
    docExpenses.some((e) => e.needsReview) ||
    docSalaries.some((s) => s.missingFields.length > 0);
  const procStatus = params.toProcessingStatus(status, hasReviewSignals);

  const effectiveTotal =
    structured.documentTotal ??
    builtReceipt?.totalAmount ??
    (docExpenses.length > 0
      ? round2(
          docExpenses
            .filter((e) => e.included && e.amount)
            .reduce((s, e) => s + (e.amount || 0), 0)
        )
      : null);

  const expDates = docExpenses.map((e) => e.date).filter(Boolean).sort();
  const periodStart = structured.periodStart || expDates[0] || undefined;
  const periodEnd = structured.periodEnd || expDates[expDates.length - 1] || undefined;

  const summary: ProcessedImportDocumentSummary = {
    id: docId,
    fileName: safeName,
    mimeType: mime,
    sizeBytes,
    fileHash,
    documentType: resolvedDocType,
    status,
    processingStatus: procStatus,
    processingMethod,
    aiCallsUsed: 0,
    estimatedCostBrl: Number(estimatedCostBrl.toFixed(4)),
    hasTotalDivergence: builtReceipt?.hasTotalDivergence ?? hasStatementDivergence,
    divergenceAmount:
      builtReceipt?.divergenceAmount ??
      (stmtValidation?.balanceCheckStatus === 'divergent' ? stmtValidation.balanceDelta : null),
    periodStart,
    periodEnd,
    openingBalance: structured.openingBalance ?? stmtValidation?.openingBalance ?? null,
    statementBalance: structured.statementBalance ?? stmtValidation?.closingBalance ?? null,
    pagesTotal: stmtValidation?.pagesTotal,
    pagesProcessed: stmtValidation?.pagesProcessed,
    statementValidation: stmtValidation,
    extractedProductsCount: docProducts.length,
    extractedExpensesCount: docExpenses.length,
    extractedSalariesCount: docSalaries.length,
    movementsCount: builtReceipt
      ? 1
      : docExpenses.length + docSalaries.length + docProducts.length,
    establishmentOrInstitution: structured.establishmentOrInstitution || undefined,
    documentDate: structured.documentDate || periodEnd || periodStart || undefined,
    documentTotal: effectiveTotal,
    cnpj: structured.cnpj || undefined,
    purchaseTime: structured.purchaseTime || undefined,
    discountTotal: structured.discountTotal,
    paymentMethod: structured.paymentMethod || undefined,
    warnings: docWarnings,
  };

  return {
    summary,
    products: docProducts,
    expenses: docExpenses,
    salaries: docSalaries,
    receipt: builtReceipt,
    procStatus,
  };
}

export async function processSmartImportBatch(params: {
  files: SmartImportFileInput[];
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  existingDocumentHashes?: ExistingDocumentHashRef[];
  forceReprocessHashes?: string[];
  ocrProvider?: ConventionalOcrProvider;
  pdfTextExtractor?: (bytes: Buffer | Uint8Array) => Promise<LocalPdfTextExtractionResult>;
  onFileProgress?: (event: SmartImportFileProgressEvent) => void;
  fetchImpl?: typeof fetch;
}): Promise<SmartImportBatchResult> {
  const ocrProvider =
    params.ocrProvider ?? createConventionalOcrProvider({ fetchImpl: params.fetchImpl });
  const pdfTextExtractor = params.pdfTextExtractor ?? extractNativePdfText;
  const files = Array.isArray(params.files) ? params.files : [];

  if (files.length > SMART_IMPORT_MAX_FILES_PER_BATCH) {
    throw new Error(
      `Envie no máximo ${SMART_IMPORT_MAX_FILES_PER_BATCH} documentos por lote para processamento seguro.`
    );
  }

  const existingByHash = new Map<string, ExistingDocumentHashRef>();
  for (const ref of params.existingDocumentHashes || []) {
    const cleanHash = String(ref.fileHash || '').trim().toLowerCase();
    if (cleanHash && !existingByHash.has(cleanHash)) {
      existingByHash.set(cleanHash, {
        id: String(ref.id || '').slice(0, 128),
        fileName: String(ref.fileName || 'documento anterior').slice(0, 180),
        fileHash: cleanHash,
        importedAt: ref.importedAt ? String(ref.importedAt).slice(0, 40) : undefined,
      });
    }
  }
  const forceReprocessSet = new Set(
    (params.forceReprocessHashes || []).map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)
  );
  const seenBatchHashes = new Map<string, { id: string; fileName: string }>();

  const documents: ProcessedImportDocumentSummary[] = [];
  let allProducts: ExtractedProductItem[] = [];
  let allExpenses: ExtractedExpenseItem[] = [];
  let allSalaries: ExtractedSalaryEntry[] = [];
  const allReceipts: ExtractedReceiptTransaction[] = [];
  const batchWarnings: string[] = [];

  const toProcessingStatus = (
    status: 'processado' | 'parcial' | 'erro',
    hasWarningsOrReview: boolean
  ): SmartImportProcessingStatus => {
    if (status === 'erro') return 'falha';
    if (status === 'parcial' || hasWarningsOrReview) return 'revisao';
    return 'concluido';
  };

  // 1. Lista colada em texto livre (se enviada)
  if (params.pastedShoppingList && params.pastedShoppingList.trim().length > 0) {
    const pastedText = params.pastedShoppingList.trim().slice(0, 100_000);
    const docId = `doc_list_${Date.now()}`;
    const fileHash = crypto.createHash('sha256').update(pastedText).digest('hex');
    const parsed = parsePastedShoppingList({
      text: pastedText,
      sourceDocId: docId,
      sourceFileName: 'Lista de compras colada',
    });
    allProducts.push(...parsed.products);
    documents.push({
      id: docId,
      fileName: 'Lista de compras colada',
      mimeType: 'text/plain',
      sizeBytes: Buffer.byteLength(pastedText, 'utf8'),
      fileHash,
      documentType: 'lista_produtos_texto',
      status: parsed.products.length > 0 ? 'processado' : 'parcial',
      processingStatus: parsed.products.length > 0 ? 'concluido' : 'revisao',
      processingMethod: 'estruturado',
      aiCallsUsed: 0,
      estimatedCostBrl: 0,
      extractedProductsCount: parsed.products.length,
      extractedExpensesCount: 0,
      extractedSalariesCount: 0,
      warnings: parsed.warnings,
    });
  }

  // 2. Processar cada arquivo enviado em lote
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const safeName = sanitizeFileName(file.fileName);
    const ext = getFileExtension(safeName);
    const mime = resolveCanonicalMime(file.mimeType, ext);
    const docId = `doc_${Date.now()}_${i + 1}`;

    if (!ALLOWED_SMART_IMPORT_EXTENSIONS.has(ext) && !ALLOWED_SMART_IMPORT_MIME_TYPES.has(mime)) {
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: 0,
        fileHash: '',
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage: `Formato não suportado (${ext || mime}). Envie JPG, PNG, WEBP, PDF, XML NF-e, OFX, CSV ou Excel (.xlsx).`,
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
      continue;
    }

    const base64Clean = String(file.base64Content || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!base64Clean) {
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: 0,
        fileHash: '',
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage: 'Conteúdo do arquivo vazio.',
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
      continue;
    }

    const bytes = Buffer.from(base64Clean, 'base64');
    if (bytes.byteLength === 0 || bytes.byteLength > SMART_IMPORT_MAX_FILE_BYTES) {
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        fileHash: '',
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage: `Arquivo excede o limite de ${Math.round(SMART_IMPORT_MAX_FILE_BYTES / (1024 * 1024))} MB.`,
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
      continue;
    }

    if (!hasValidMagicBytes(bytes, mime, ext)) {
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        fileHash: '',
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage: 'A assinatura binária do arquivo não corresponde ao formato informado.',
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
      continue;
    }

    const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
    params.onFileProgress?.({
      index: i,
      fileName: safeName,
      status: 'processando',
    });

    // Gate de duplicidade de arquivo por SHA-256 (custo R$ 0 — bloqueia reenvio idêntico salvo força explícita)
    const priorExisting = existingByHash.get(fileHash);
    const priorInBatch = seenBatchHashes.get(fileHash);
    if ((priorExisting || priorInBatch) && !forceReprocessSet.has(fileHash)) {
      const refName = priorExisting?.fileName || priorInBatch?.fileName || safeName;
      const refId = priorExisting?.id || priorInBatch?.id || '';
      const dateHint = priorExisting?.importedAt
        ? ` em ${priorExisting.importedAt.slice(0, 10)}`
        : '';
      const dupWarning = priorExisting
        ? `Arquivo idêntico já importado anteriormente ("${refName}"${dateHint}). Leitura bloqueada automaticamente — clique em "Reprocessar mesmo assim" se desejar ler novamente.`
        : `Arquivo duplicado dentro deste mesmo envio (idêntico a "${refName}"). Ignorado automaticamente para evitar duplicidade.`;
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        fileHash,
        documentType: 'desconhecido',
        status: 'parcial',
        processingStatus: 'revisao',
        processingMethod: 'estruturado',
        aiCallsUsed: 0,
        estimatedCostBrl: 0,
        duplicateOfDocId: refId || undefined,
        duplicateOfFileName: refName,
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        movementsCount: 0,
        warnings: [dupWarning],
      });
      batchWarnings.push(dupWarning);
      params.onFileProgress?.({
        index: i,
        fileName: safeName,
        status: 'revisao',
        processingMethod: 'estruturado',
      });
      continue;
    }
    seenBatchHashes.set(fileHash, { id: docId, fileName: safeName });

    try {
      // 2a. Excel .xlsx (determinístico via fflate — Nível 2, R$ 0 de IA)
      if (
        ext === '.xlsx' ||
        mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ) {
        const matrix = parseXlsxBuffer(new Uint8Array(bytes));
        const res = parseSpreadsheetMatrix({
          rows: matrix,
          sourceDocId: docId,
          sourceFileName: safeName,
          fileFormat: 'excel',
          hint: file.hint,
        });
        allProducts.push(...res.products);
        allExpenses.push(...res.expenses);
        allSalaries.push(...res.salaries);
        const totalItems = res.products.length + res.expenses.length + res.salaries.length;
        const status = totalItems > 0 ? 'processado' : 'parcial';
        const needsReview =
          res.expenses.some((e) => e.needsReview) ||
          Boolean(res.validation?.needsReview) ||
          res.warnings.length > 0;
        const procStatus = toProcessingStatus(status, needsReview);
        const docTotal = round2(
          res.expenses
            .filter((e) => e.included && e.amount)
            .reduce((s, e) => s + (e.amount || 0), 0)
        );
        documents.push({
          id: docId,
          fileName: safeName,
          mimeType: mime,
          sizeBytes: bytes.byteLength,
          fileHash,
          documentType: res.documentType,
          status,
          processingStatus: procStatus,
          processingMethod: 'estruturado',
          aiCallsUsed: 0,
          estimatedCostBrl: 0,
          establishmentOrInstitution: res.institution || undefined,
          periodStart: res.periodStart || undefined,
          periodEnd: res.periodEnd || undefined,
          openingBalance: res.openingBalance ?? null,
          statementBalance: res.statementBalance ?? null,
          pagesTotal: res.validation?.pagesTotal ?? 1,
          pagesProcessed: res.validation?.pagesProcessed ?? 1,
          statementValidation: res.validation,
          hasTotalDivergence: res.validation?.balanceCheckStatus === 'divergent',
          divergenceAmount:
            res.validation?.balanceCheckStatus === 'divergent' ? res.validation.balanceDelta : null,
          extractedProductsCount: res.products.length,
          extractedExpensesCount: res.expenses.length,
          extractedSalariesCount: res.salaries.length,
          movementsCount: totalItems,
          documentTotal: docTotal > 0 ? docTotal : null,
          warnings: res.warnings,
        });
        params.onFileProgress?.({
          index: i,
          fileName: safeName,
          status: procStatus,
          processingMethod: 'estruturado',
        });
        continue;
      }

      // 2a-bis. Excel legado .xls (HTML-XLS, TSV/CSV ou OLE2 seguro)
      if (ext === '.xls' || mime === 'application/vnd.ms-excel') {
        const legacy = parseLegacyXlsBuffer(new Uint8Array(bytes));
        if (legacy.rows.length >= 2) {
          const res = parseSpreadsheetMatrix({
            rows: legacy.rows,
            sourceDocId: docId,
            sourceFileName: safeName,
            fileFormat: 'excel',
            hint: file.hint,
          });
          allProducts.push(...res.products);
          allExpenses.push(...res.expenses);
          allSalaries.push(...res.salaries);
          const totalItems = res.products.length + res.expenses.length + res.salaries.length;
          const combinedWarnings = [...legacy.warnings, ...res.warnings];
          const status = totalItems > 0 ? 'processado' : 'parcial';
          const procStatus = toProcessingStatus(
            status,
            combinedWarnings.length > 0 ||
              Boolean(res.validation?.needsReview) ||
              res.expenses.some((e) => e.needsReview)
          );
          const docTotal = round2(
            res.expenses
              .filter((e) => e.included && e.amount)
              .reduce((s, e) => s + (e.amount || 0), 0)
          );
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/vnd.ms-excel',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: res.documentType === 'extrato_excel' ? 'extrato_xls' : res.documentType,
            status,
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            establishmentOrInstitution: res.institution || undefined,
            periodStart: res.periodStart || undefined,
            periodEnd: res.periodEnd || undefined,
            openingBalance: res.openingBalance ?? null,
            statementBalance: res.statementBalance ?? null,
            pagesTotal: res.validation?.pagesTotal ?? 1,
            pagesProcessed: res.validation?.pagesProcessed ?? 1,
            statementValidation: res.validation,
            hasTotalDivergence: res.validation?.balanceCheckStatus === 'divergent',
            divergenceAmount:
              res.validation?.balanceCheckStatus === 'divergent' ? res.validation.balanceDelta : null,
            extractedProductsCount: res.products.length,
            extractedExpensesCount: res.expenses.length,
            extractedSalariesCount: res.salaries.length,
            movementsCount: totalItems,
            documentTotal: docTotal > 0 ? docTotal : null,
            warnings: combinedWarnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
        } else {
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/vnd.ms-excel',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'extrato_xls',
            status: 'parcial',
            processingStatus: 'revisao',
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            extractedProductsCount: 0,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            movementsCount: 0,
            warnings: legacy.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: 'revisao',
            processingMethod: 'estruturado',
          });
        }
        continue;
      }

      // 2b. Formatos textuais estruturados (XML NF-e, OFX, CSV, TXT)
      if (
        ext === '.xml' ||
        ext === '.ofx' ||
        ext === '.qfx' ||
        ext === '.csv' ||
        ext === '.txt' ||
        mime === 'application/xml' ||
        mime === 'text/xml' ||
        mime === 'text/csv' ||
        mime === 'text/plain' ||
        mime === 'application/x-ofx' ||
        mime === 'application/ofx'
      ) {
        const text = bytes.toString('utf8');

        if (isNfeXmlContent(text)) {
          const parsed = parseNfeXml({
            xmlText: text,
            sourceDocId: docId,
            sourceFileName: safeName,
          });
          allProducts.push(...parsed.products);
          if (parsed.receipt) {
            allReceipts.push(parsed.receipt);
          }
          const status = parsed.products.length > 0 ? 'processado' : 'parcial';
          const procStatus = toProcessingStatus(
            status,
            Boolean(parsed.receipt?.missingFields.length) ||
              Boolean(parsed.receipt?.hasTotalDivergence) ||
              parsed.warnings.length > 0
          );
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/xml',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'nota_fiscal_xml',
            status,
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            hasTotalDivergence: parsed.receipt?.hasTotalDivergence,
            divergenceAmount: parsed.receipt?.divergenceAmount ?? null,
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            movementsCount: parsed.receipt ? 1 : parsed.products.length,
            establishmentOrInstitution: parsed.establishment || undefined,
            documentDate: parsed.purchaseDate || undefined,
            documentTotal: parsed.documentTotal,
            cnpj: parsed.cnpj || undefined,
            purchaseTime: parsed.purchaseTime || undefined,
            discountTotal: parsed.discountTotal,
            paymentMethod: parsed.paymentMethod || undefined,
            warnings: parsed.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
          continue;
        }

        if (isOfxContent(text)) {
          const parsed = parseOfxStatement({
            ofxText: text,
            sourceDocId: docId,
            sourceFileName: safeName,
          });
          allExpenses.push(...parsed.expenses);
          const status = parsed.expenses.length > 0 ? 'processado' : 'parcial';
          const procStatus = toProcessingStatus(
            status,
            parsed.expenses.some((e) => e.needsReview) ||
              parsed.validation.needsReview ||
              parsed.warnings.length > 0
          );
          const docTotal = round2(
            parsed.expenses
              .filter((e) => e.included && e.amount)
              .reduce((s, e) => s + (e.amount || 0), 0)
          );
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/x-ofx',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'extrato_ofx',
            status,
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            periodStart: parsed.periodStart || undefined,
            periodEnd: parsed.periodEnd || undefined,
            openingBalance: parsed.openingBalance ?? null,
            statementBalance: parsed.statementBalance ?? null,
            pagesTotal: 1,
            pagesProcessed: 1,
            statementValidation: parsed.validation,
            extractedProductsCount: 0,
            extractedExpensesCount: parsed.expenses.length,
            extractedSalariesCount: 0,
            movementsCount: parsed.expenses.length,
            establishmentOrInstitution: parsed.institution || undefined,
            documentTotal: docTotal > 0 ? docTotal : null,
            warnings: parsed.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
          continue;
        }

        if (ext === '.txt' && file.hint === 'produtos') {
          const parsed = parsePastedShoppingList({
            text,
            sourceDocId: docId,
            sourceFileName: safeName,
          });
          allProducts.push(...parsed.products);
          const procStatus = parsed.products.length > 0 ? 'concluido' : 'revisao';
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/plain',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'lista_produtos_texto',
            status: parsed.products.length > 0 ? 'processado' : 'parcial',
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            warnings: parsed.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
          continue;
        }

        const matrix = parseCsvToMatrix(text);
        if (matrix.length >= 2 && matrix.some((row) => row.length >= 2)) {
          const res = parseSpreadsheetMatrix({
            rows: matrix,
            sourceDocId: docId,
            sourceFileName: safeName,
            fileFormat: 'csv',
            hint: file.hint,
          });
          allProducts.push(...res.products);
          allExpenses.push(...res.expenses);
          allSalaries.push(...res.salaries);
          const totalItems = res.products.length + res.expenses.length + res.salaries.length;
          const status = totalItems > 0 ? 'processado' : 'parcial';
          const procStatus = toProcessingStatus(
            status,
            res.expenses.some((e) => e.needsReview) ||
              Boolean(res.validation?.needsReview) ||
              res.warnings.length > 0
          );
          const docTotal = round2(
            res.expenses
              .filter((e) => e.included && e.amount)
              .reduce((s, e) => s + (e.amount || 0), 0)
          );
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/csv',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: res.documentType,
            status,
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            establishmentOrInstitution: res.institution || undefined,
            periodStart: res.periodStart || undefined,
            periodEnd: res.periodEnd || undefined,
            openingBalance: res.openingBalance ?? null,
            statementBalance: res.statementBalance ?? null,
            pagesTotal: res.validation?.pagesTotal ?? 1,
            pagesProcessed: res.validation?.pagesProcessed ?? 1,
            statementValidation: res.validation,
            hasTotalDivergence: res.validation?.balanceCheckStatus === 'divergent',
            divergenceAmount:
              res.validation?.balanceCheckStatus === 'divergent' ? res.validation.balanceDelta : null,
            movementsCount: totalItems,
            documentTotal: docTotal > 0 ? docTotal : null,
            extractedProductsCount: res.products.length,
            extractedExpensesCount: res.expenses.length,
            extractedSalariesCount: res.salaries.length,
            warnings: res.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
        } else {
          const parsed = parsePastedShoppingList({
            text,
            sourceDocId: docId,
            sourceFileName: safeName,
          });
          allProducts.push(...parsed.products);
          const procStatus = parsed.products.length > 0 ? 'concluido' : 'revisao';
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/plain',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'lista_produtos_texto',
            status: parsed.products.length > 0 ? 'processado' : 'parcial',
            processingStatus: procStatus,
            processingMethod: 'estruturado',
            aiCallsUsed: 0,
            estimatedCostBrl: 0,
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            warnings: parsed.warnings,
          });
          params.onFileProgress?.({
            index: i,
            fileName: safeName,
            status: procStatus,
            processingMethod: 'estruturado',
          });
        }
        continue;
      }

      // 2c-pre. Nível 3: PDF com texto nativo selecionável -> Extração local gratuita via unpdf + parsers determinísticos (R$ 0)
      // Atende extratos bancários multipáginas, comprovantes PIX/pagamento, DANFE/NFC-e em PDF e contracheques sem acionar OCR óptico.
      let knownPdfPageCount: number | undefined;
      if (mime === 'application/pdf') {
        const localPdf = await pdfTextExtractor(bytes);
        if (localPdf.pageCount > 0) {
          knownPdfPageCount = localPdf.pageCount;
        }
        if (localPdf.hasSelectableText) {
          const structuredPdf = parseExtractedDocumentText({
            text: localPdf.text,
            sourceDocId: docId,
            sourceFileName: safeName,
            hint: file.hint,
            knownPagesTotal: localPdf.pageCount > 0 ? localPdf.pageCount : undefined,
            knownPagesProcessed:
              typeof localPdf.pagesProcessed === 'number' && localPdf.pagesProcessed > 0
                ? localPdf.pagesProcessed
                : localPdf.pageCount > 0
                  ? localPdf.pageCount
                  : undefined,
          });
          const hasExtractedPdfData =
            structuredPdf.products.length > 0 ||
            structuredPdf.expenses.length > 0 ||
            structuredPdf.salaries.length > 0 ||
            (structuredPdf.detectedCategory === 'nota_fiscal' &&
              structuredPdf.documentTotal !== null &&
              structuredPdf.documentTotal > 0);

          // Se encontrou dados financeiros OU se o PDF já tem texto nativo abundante (>= 300 chars),
          // conclui no Nível 3 sem rotular erroneamente como "PDF escaneado".
          // Apenas PDFs híbridos com pouco texto nativo (< 300 chars, ex.: cabeçalho digital + cupom em imagem) descem para o OCR.
          if (hasExtractedPdfData || localPdf.text.trim().length >= 300) {
            const built = buildDocumentArtifactsFromStructuredText({
              structured: structuredPdf,
              docId,
              safeName,
              mime: 'application/pdf',
              sizeBytes: bytes.byteLength,
              fileHash,
              processingMethod: 'pdf_texto',
              estimatedCostBrl: 0,
              toProcessingStatus,
            });
            allProducts.push(...built.products);
            allExpenses.push(...built.expenses);
            allSalaries.push(...built.salaries);
            if (built.receipt) allReceipts.push(built.receipt);
            documents.push(built.summary);
            params.onFileProgress?.({
              index: i,
              fileName: safeName,
              status: built.procStatus,
              processingMethod: 'pdf_texto',
            });
            continue;
          }
        }
      }

      // 2c. Nível 4: Imagens (JPG/PNG/WEBP) e PDFs escaneados -> OCR Óptico Convencional (Tesseract.js local grátis ou Google Cloud Vision opcional)
      // Toda a estruturação de produtos, despesas, salários e validações matemáticas ocorre deterministicamente via código tradicional.
      const ocrResult = await ocrProvider.extractText({
        bytes,
        mimeType: mime,
        fileName: safeName,
        knownPageCount: knownPdfPageCount,
      });

      const structuredOcr = parseExtractedDocumentText({
        text: ocrResult.text,
        sourceDocId: docId,
        sourceFileName: safeName,
        hint: file.hint,
        knownPagesTotal: ocrResult.pagesTotal ?? knownPdfPageCount,
        knownPagesProcessed: ocrResult.pagesProcessed,
        failedPages: ocrResult.failedPages,
        truncated: ocrResult.truncated,
      });

      const builtOcr = buildDocumentArtifactsFromStructuredText({
        structured: structuredOcr,
        docId,
        safeName,
        mime,
        sizeBytes: bytes.byteLength,
        fileHash,
        processingMethod: ocrResult.processingMethod,
        estimatedCostBrl: ocrResult.estimatedCostBrl,
        extraWarnings: ocrResult.warnings,
        toProcessingStatus,
      });

      allProducts.push(...builtOcr.products);
      allExpenses.push(...builtOcr.expenses);
      allSalaries.push(...builtOcr.salaries);
      if (builtOcr.receipt) allReceipts.push(builtOcr.receipt);
      documents.push(builtOcr.summary);
      params.onFileProgress?.({
        index: i,
        fileName: safeName,
        status: builtOcr.procStatus,
        processingMethod: ocrResult.processingMethod,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Erro ao processar este documento.';
      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        fileHash,
        documentType: 'desconhecido',
        status: 'erro',
        processingStatus: 'falha',
        processingMethod:
          mime === 'application/pdf' || mime.startsWith('image/') ? 'ocr_local' : 'estruturado',
        aiCallsUsed: 0,
        estimatedCostBrl: 0,
        errorMessage: msg,
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        movementsCount: 0,
        warnings: [],
      });
      params.onFileProgress?.({
        index: i,
        fileName: safeName,
        status: 'falha',
        errorMessage: msg,
      });
    }
  }

  // 3. Padronização 100% determinística em 4 camadas (Aliases do usuário -> Dicionário BR + Marcas -> Similaridade Jaccard estrita -> Nome original)
  let standardizedProducts = allProducts;
  if (allProducts.length > 0) {
    const stdBatch = await standardizeProductsHybrid({
      items: allProducts.map((p) => ({
        id: p.id,
        rawName: p.originalReceiptName || p.name,
        brand: p.brand,
        packageSize: p.packageSize,
        packageUnit: p.packageUnit,
        unit: p.unit,
        divisionHint: p.establishmentDivision,
      })),
      userStandardizations: params.productStandardizations || [],
    });
    const stdById = new Map(stdBatch.outputs.map((o) => [o.id, o]));
    standardizedProducts = allProducts.map((p) => {
      const std = stdById.get(p.id);
      if (!std) return p;
      return {
        ...p,
        originalReceiptName: p.originalReceiptName || std.originalReceiptName,
        name: std.standardizedName || p.name,
        brand: std.brand || p.brand,
        canonicalProductKey: std.canonicalProductKey,
        canonicalProductLabel: std.canonicalLabel,
        productVariant: std.productVariant,
        productCategory: std.productCategory || p.productCategory,
        establishmentDivision: std.division || p.establishmentDivision,
        standardizationSource: std.source,
      };
    });
  }

  // 3b. Pós-processamento consolidado: reconciliação com itens existentes, recorrências, entradas, matches Extrato <-> Nota e salários
  const reconciledProducts = reconcileProductsWithExisting(
    standardizedProducts,
    params.existingItems || [],
    params.existingPrices || []
  );

  // Sincroniza padronização e match com itens existentes dentro dos recibos consolidados
  const reconciledById = new Map(reconciledProducts.map((p) => [p.id, p]));
  const enrichedReceipts = allReceipts.map((rec) => ({
    ...rec,
    items: rec.items.map((it) => {
      const matchedProd = reconciledById.get(it.id);
      if (!matchedProd) return it;
      return {
        ...it,
        name: matchedProd.name,
        originalReceiptName: matchedProd.originalReceiptName || it.originalReceiptName || it.name,
        brand: matchedProd.brand || it.brand,
        productVariant: matchedProd.productVariant || it.productVariant,
        productCategory: matchedProd.productCategory || it.productCategory,
        canonicalProductKey: matchedProd.canonicalProductKey || it.canonicalProductKey,
        canonicalProductLabel: matchedProd.canonicalProductLabel || it.canonicalProductLabel,
        standardizationSource: matchedProd.standardizationSource || it.standardizationSource,
        ...(matchedProd.matchedExistingItemId
          ? {
              matchedExistingItemId: matchedProd.matchedExistingItemId,
              matchedExistingItemName: matchedProd.matchedExistingItemName,
            }
          : {}),
      };
    }),
  }));

  const dedupedExpenses = deduplicateExpenses(allExpenses, params.existingItems || []);
  const recurrenceResult = detectRecurringExpenses(dedupedExpenses);
  const inflows = extractBankInflowsFromExpenses(recurrenceResult.expenses);

  // Classificação determinística de estabelecimentos (Preferências do usuário -> Regras modulares -> BrasilAPI CNPJ)
  const classificationInputs: Array<{
    id: string;
    description?: string;
    establishment?: string;
    cnpj?: string;
    amount?: number | null;
  }> = [];

  for (const exp of recurrenceResult.expenses) {
    if (!exp.isInternalTransfer && !exp.isCardBillPayment && exp.movementType !== 'credito') {
      classificationInputs.push({
        id: `exp:${exp.id}`,
        description: exp.description,
        establishment: exp.institution || undefined,
        cnpj: exp.establishmentCnpj,
        amount: exp.amount,
      });
    }
  }
  for (const rec of enrichedReceipts) {
    classificationInputs.push({
      id: `rec:${rec.id}`,
      description: rec.establishment,
      establishment: rec.establishment,
      cnpj: rec.cnpj,
      amount: rec.totalAmount,
    });
  }

  const hybridClassifications =
    classificationInputs.length > 0
      ? await classifyEstablishmentsHybrid({
          items: classificationInputs,
          preferences: params.establishmentPreferences || [],
          fetchImpl: params.fetchImpl,
        })
      : [];

  const classById = new Map(hybridClassifications.map((c) => [c.id, c]));

  const classifiedExpenses = recurrenceResult.expenses.map((exp) => {
    const cls = classById.get(`exp:${exp.id}`);
    if (!cls) return exp;
    const def = getDivisionDefinition(cls.division);
    return {
      ...exp,
      establishmentDivision: cls.division,
      ...(cls.resolvedCnpj ? { establishmentCnpj: cls.resolvedCnpj } : {}),
      classificationSource: cls.source,
      classificationConfirmed: Boolean(cls.confirmedByPreference),
      category:
        cls.division !== 'nao_identificado' &&
        (exp.category === 'Outros gastos' || exp.category === 'Outros' || cls.confirmedByPreference)
          ? def.defaultSmartCategory
          : exp.category,
      categoryConfidence:
        cls.confidence === 'alta'
          ? 'alta'
          : cls.confidence === 'media' && exp.categoryConfidence === 'baixa'
            ? 'media'
            : exp.categoryConfidence,
      categoryReason: cls.reason || exp.categoryReason,
      needsReview:
        exp.missingFields.length > 0 ||
        (exp.included && (cls.division === 'nao_identificado' || cls.confidence === 'baixa')),
    };
  });

  const classifiedReceipts = enrichedReceipts.map((rec) => {
    const cls = classById.get(`rec:${rec.id}`);
    if (!cls) return rec;
    const resolvedDivision =
      cls.division !== 'nao_identificado'
        ? cls.division
        : rec.establishmentDivision || 'nao_identificado';
    const def = getDivisionDefinition(resolvedDivision);
    return {
      ...rec,
      establishment: rec.establishment || cls.resolvedName || rec.establishment,
      establishmentDivision: resolvedDivision,
      classificationSource: cls.source,
      classificationConfidence: cls.confidence,
      dominantCategory:
        resolvedDivision !== 'nao_identificado' &&
        (rec.dominantCategory === 'Outros' ||
          rec.dominantCategory === 'Outros gastos' ||
          cls.confirmedByPreference)
          ? def.defaultSmartCategory
          : rec.dominantCategory,
    };
  });

  // Conciliação intra-lote (Extrato <-> Nota do mesmo envio) + Conciliação retroativa (Nota <-> Compra Geral já na Cesta)
  const batchCrossMatches = detectCrossDocumentMatches(classifiedExpenses, classifiedReceipts);
  const matchedReceiptIds = new Set(batchCrossMatches.map((m) => m.receiptId));
  const retroactiveMatches = detectRetroactiveGeneralPurchaseMatches(
    classifiedReceipts,
    params.existingItems || [],
    matchedReceiptIds
  );
  const crossMatches = [...batchCrossMatches, ...retroactiveMatches];

  // Anota vínculo detectado nas despesas e recibos para destaque imediato na revisão
  const matchByExpenseId = new Map(
    batchCrossMatches.map((m) => [m.statementExpenseId, m])
  );
  const matchByReceiptId = new Map(crossMatches.map((m) => [m.receiptId, m]));

  const expensesWithLinks = classifiedExpenses.map((e) => {
    const m = matchByExpenseId.get(e.id);
    return m ? { ...e, linkedReceiptId: m.receiptId } : e;
  });
  const receiptsWithLinks = classifiedReceipts.map((r) => {
    const m = matchByReceiptId.get(r.id);
    if (!m) return r;
    return m.isRetroactiveBasketMatch
      ? { ...r, matchedExistingGeneralItemId: m.existingGeneralItemId }
      : { ...r, linkedStatementExpenseId: m.statementExpenseId };
  });

  // Deduplicação por chave de acesso NF-e/NFC-e (evita duplicidade entre notas idênticas)
  const existingReceiptAccessKeys = new Set(
    (params.existingItems || [])
      .filter((i) => !i.isArchived && i.externalTransactionId && i.externalTransactionId.length >= 20)
      .map((i) => i.externalTransactionId!.trim())
  );
  const seenAccessKeysInBatch = new Set<string>();
  const finalReceipts = receiptsWithLinks.map((rec) => {
    const key = rec.accessKey?.trim();
    if (!key) return rec;
    if (existingReceiptAccessKeys.has(key) || seenAccessKeysInBatch.has(key)) {
      return {
        ...rec,
        included: false,
        warnings: [
          ...rec.warnings,
          'Nota fiscal com a mesma chave de acesso já registrada — desmarcada automaticamente para evitar duplicidade.',
        ],
      };
    }
    seenAccessKeysInBatch.add(key);
    return rec;
  });

  const slottedSalaries = assignExtractedSalariesToSlots(allSalaries);

  const skippedDuplicatesCount = documents.filter((d) => Boolean(d.duplicateOfDocId)).length;
  const structuredCount = documents.filter(
    (d) => d.processingMethod === 'estruturado' && !d.duplicateOfDocId
  ).length;
  const pdfTextCount = documents.filter(
    (d) => d.processingMethod === 'pdf_texto' && !d.duplicateOfDocId
  ).length;
  const ocrLocalCount = documents.filter(
    (d) => d.processingMethod === 'ocr_local' && !d.duplicateOfDocId
  ).length;
  const ocrVisionCount = documents.filter(
    (d) => d.processingMethod === 'ocr_vision' && !d.duplicateOfDocId
  ).length;
  const estimatedCostBrl = Number(
    documents.reduce((s, d) => s + (d.estimatedCostBrl || 0), 0).toFixed(4)
  );

  return {
    documents,
    products: reconciledProducts,
    expenses: expensesWithLinks,
    recurrences: recurrenceResult.recurrences,
    salaries: slottedSalaries,
    receipts: finalReceipts,
    inflows,
    crossMatches,
    warnings: batchWarnings,
    costSummary: {
      totalFiles: documents.length,
      structuredCount,
      pdfTextCount,
      ocrLocalCount,
      ocrVisionCount,
      ocrAiCount: 0,
      skippedDuplicatesCount,
      aiCallsUsed: 0,
      estimatedCostBrl,
    },
  };
}

/**
 * Classificação determinística de despesas pendentes (100% sem IA generativa, R$ 0):
 * 1) Motor modular declarativo (`evaluateExpenseCategoryRules`)
 * 2) Classificador local determinístico (`classifyDescriptionDeterministic`)
 * 3) Consulta BrasilAPI CNPJ + preferências aprendidas (`classifyEstablishmentsHybrid`)
 * 4) Fallback transparente "Outros gastos" com confiança baixa para revisão manual
 */
export async function suggestCategoriesByRules(params: {
  expenses: Array<{
    id: string;
    description: string;
    amount: number | null;
    institution?: string;
    cnpj?: string;
  }>;
  preferences?: EstablishmentPreferenceRecord[];
  fetchImpl?: typeof fetch;
}): Promise<CategoryRuleSuggestion[]> {
  if (!Array.isArray(params.expenses) || params.expenses.length === 0) {
    return [];
  }

  const bounded = params.expenses.slice(0, 60);
  const resolved = new Map<string, CategoryRuleSuggestion>();
  const pendingLookup: Array<{
    id: string;
    description: string;
    establishment?: string;
    cnpj?: string;
    amount: number | null;
  }> = [];

  for (const exp of bounded) {
    if (!exp.id) continue;

    // 1. Motor modular de regras declarativas
    const modular = evaluateExpenseCategoryRules({
      description: exp.description,
      institution: exp.institution,
    });
    if (modular.matched && modular.category !== 'Outros gastos') {
      resolved.set(exp.id, {
        id: exp.id,
        category: matchExplicitSmartCategory(modular.category) || 'Outros gastos',
        confidence: modular.confidence,
        reason: modular.reason,
      });
      continue;
    }

    // 2. Classificador determinístico do parser
    const deterministic = classifyDescriptionDeterministic(
      `${exp.description} ${exp.institution || ''}`.trim()
    );
    if (deterministic.category !== 'Outros gastos') {
      resolved.set(exp.id, {
        id: exp.id,
        category: matchExplicitSmartCategory(deterministic.category) || 'Outros gastos',
        confidence: deterministic.confidence,
        reason: deterministic.reason || 'Classificado por regras determinísticas locais',
      });
      continue;
    }

    pendingLookup.push({
      id: exp.id,
      description: exp.description,
      establishment: exp.institution,
      cnpj: exp.cnpj,
      amount: exp.amount,
    });
  }

  // 3. Preferências do usuário + BrasilAPI CNPJ para itens pendentes
  if (pendingLookup.length > 0) {
    const cnpjClassifications = await classifyEstablishmentsHybrid({
      items: pendingLookup,
      preferences: params.preferences || [],
      fetchImpl: params.fetchImpl,
    });

    for (const cls of cnpjClassifications) {
      if (cls.division !== 'nao_identificado') {
        const def = getDivisionDefinition(cls.division);
        resolved.set(cls.id, {
          id: cls.id,
          category: matchExplicitSmartCategory(def.defaultSmartCategory) || 'Outros gastos',
          confidence: cls.confidence,
          reason: cls.reason,
        });
      } else {
        resolved.set(cls.id, {
          id: cls.id,
          category: 'Outros gastos',
          confidence: 'baixa',
          reason:
            'Nenhuma regra determinística ou CNPJ identificou o ramo com segurança — confirme manualmente.',
        });
      }
    }
  }

  return bounded
    .filter((e) => Boolean(e.id && resolved.has(e.id)))
    .map((e) => resolved.get(e.id)!);
}

/** Alias retrocompatível para o endpoint `/api/smart-import/suggest-categories`. */
export const applyAiCategorySuggestions = suggestCategoriesByRules;
