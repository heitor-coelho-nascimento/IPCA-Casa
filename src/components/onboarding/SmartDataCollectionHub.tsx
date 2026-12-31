import React, { useMemo, useRef, useState } from 'react';
import type {
  BasketItem,
  ConsumptionGroup,
  DetectedRecurrenceCandidate,
  DuplicateResolutionAction,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedSalaryEntry,
  FamilyProfile,
  ImportedDocumentRecord,
  IncomeRecord,
  PriceRecord,
  ProcessedImportDocumentSummary,
  ProfileMode,
  SalaryValueKind,
  SmartImportBatchResult,
} from '../../types';
import {
  SMART_EXPENSE_CATEGORIES,
  assignExtractedSalariesToSlots,
  buildProductMissingFields,
  deduplicateExpenses,
  detectRecurringExpenses,
  isNfeXmlContent,
  isOfxContent,
  parseCsvToMatrix,
  parseNfeXml,
  parseOfxStatement,
  parsePastedShoppingList,
  parseSpreadsheetMatrix,
  parseXlsxBuffer,
  reconcileProductsWithExisting,
  round2,
  validateSalaryHistoryEntries,
} from '../../services/smartImport/parsers';
import {
  CLIENT_MAX_FILES_PER_BATCH,
  CLIENT_MAX_FILE_BYTES,
  extractDocumentsBatchViaApi,
  requestAiExpenseCategorySuggestions,
} from '../../services/smartImport/client';
import {
  type ConfirmedSmartImportBundle,
  buildConfirmedRealDataBundle,
} from '../../services/smartImport/commitPipeline';
import { getDefaultGroupsForMode } from '../../services/storage';
import { getMonthsAgoIsoDate, getTodayIsoDate } from '../../utils/dates';

type HubTab = 'upload' | 'produtos' | 'despesas' | 'salarios' | 'revisao';

interface SmartDataCollectionHubProps {
  mode: ProfileMode;
  baseProfile: FamilyProfile;
  profileName: string;
  referenceRegion: string;
  onProfileNameChange: (name: string) => void;
  onReferenceRegionChange: (region: string) => void;
  existingGroups: ConsumptionGroup[];
  existingItems: BasketItem[];
  existingPriceRecords: PriceRecord[];
  existingIncomeRecords: IncomeRecord[];
  existingImportedDocuments: ImportedDocumentRecord[];
  isCloudAuthenticated: boolean;
  onDeleteImportedDocument?: (docId: string, deleteLinkedRecords: boolean) => Promise<void> | void;
  onConfirmSave: (bundle: ConfirmedSmartImportBundle) => Promise<void> | void;
  saving?: boolean;
}

const REGIONS = [
  'Brasil',
  'São Paulo (RM)',
  'Rio de Janeiro (RM)',
  'Belo Horizonte (RM)',
  'Curitiba (RM)',
  'Porto Alegre (RM)',
  'Salvador (RM)',
  'Recife (RM)',
  'Fortaleza (RM)',
  'Brasília (DF)',
  'Goiânia (RM)',
  'Belém (RM)',
  'Grande Vitória (ES)',
  'Campo Grande (MS)',
  'Rio Branco (AC)',
  'São Luís (MA)',
  'Aracaju (SE)',
];

const ACCEPTED_FILE_EXTENSIONS =
  '.jpg,.jpeg,.png,.webp,.pdf,.xml,.ofx,.qfx,.csv,.xlsx,.txt';

const DOC_TYPE_LABELS: Record<string, string> = {
  nota_fiscal_imagem: 'Nota/Cupom (Foto OCR)',
  nota_fiscal_pdf: 'Nota/Cupom (PDF OCR)',
  nota_fiscal_xml: 'NF-e / NFC-e (XML)',
  extrato_ofx: 'Extrato Bancário (OFX)',
  extrato_csv: 'Extrato / Planilha (CSV)',
  extrato_excel: 'Extrato / Planilha (Excel)',
  extrato_pdf: 'Extrato Bancário (PDF OCR)',
  contracheque_imagem: 'Contracheque (Foto OCR)',
  contracheque_pdf: 'Contracheque (PDF OCR)',
  contracheque_planilha: 'Planilha Salarial',
  lista_produtos_csv: 'Planilha de Produtos (CSV)',
  lista_produtos_excel: 'Planilha de Produtos (Excel)',
  lista_produtos_texto: 'Lista Colada',
  desconhecido: 'Documento',
};

function createEmptySalarySlot(
  slot: '12_meses_atras' | 'atual',
  existingIncome?: IncomeRecord
): ExtractedSalaryEntry {
  const defaultDate = slot === '12_meses_atras' ? getMonthsAgoIsoDate(12) : getTodayIsoDate();
  const amount =
    existingIncome && existingIncome.dataOrigin === 'usuario' && existingIncome.nominalIncome > 0
      ? existingIncome.nominalIncome
      : null;
  const referenceDate =
    existingIncome && existingIncome.dataOrigin === 'usuario' && existingIncome.referenceDate
      ? existingIncome.referenceDate.slice(0, 10)
      : '';
  const salaryKind: SalaryValueKind =
    existingIncome?.incomeType === 'bruto' ? 'bruto' : 'liquido';
  const missingFields: string[] = [];
  if (amount === null) missingFields.push('valor do salário');
  if (!referenceDate) missingFields.push(`data de referência (ex: ${defaultDate})`);

  return {
    id: `sal_slot_${slot}`,
    sourceDocId: 'manual',
    sourceFileName: existingIncome ? 'Registro existente' : 'Informado pelo cliente',
    slot,
    amount,
    grossAmount: existingIncome?.grossIncome ?? null,
    netAmount: existingIncome?.netIncome ?? null,
    referenceDate,
    salaryKind,
    source: existingIncome?.source || '',
    confidence: missingFields.length === 0 ? 'alta' : 'baixa',
    missingFields,
  };
}

function formatMoney(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function simpleClientHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `local_${(h >>> 0).toString(16)}`;
}

async function parseStructuredFilesLocally(params: {
  files: File[];
  hint: 'auto' | 'produtos' | 'despesas' | 'salarios';
  pastedShoppingList?: string;
  existingItems: BasketItem[];
  existingPrices: PriceRecord[];
}): Promise<SmartImportBatchResult> {
  const documents: ProcessedImportDocumentSummary[] = [];
  const allProducts: ExtractedProductItem[] = [];
  const allExpenses: ExtractedExpenseItem[] = [];
  const allSalaries: ExtractedSalaryEntry[] = [];
  const warnings: string[] = [];

  if (params.pastedShoppingList?.trim()) {
    const docId = `doc_list_${Date.now()}`;
    const parsed = parsePastedShoppingList({
      text: params.pastedShoppingList,
      sourceDocId: docId,
      sourceFileName: 'Lista colada',
    });
    allProducts.push(...parsed.products);
    documents.push({
      id: docId,
      fileName: 'Lista de compras colada',
      mimeType: 'text/plain',
      sizeBytes: params.pastedShoppingList.length,
      fileHash: simpleClientHash(params.pastedShoppingList),
      documentType: 'lista_produtos_texto',
      status: parsed.products.length > 0 ? 'processado' : 'parcial',
      extractedProductsCount: parsed.products.length,
      extractedExpensesCount: 0,
      extractedSalariesCount: 0,
      warnings: parsed.warnings,
    });
  }

  for (let idx = 0; idx < params.files.length; idx++) {
    const file = params.files[idx];
    const ext = file.name.includes('.')
      ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
      : '';
    const docId = `doc_loc_${Date.now()}_${idx + 1}`;

    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp' || ext === '.pdf') {
      documents.push({
        id: docId,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        fileHash: simpleClientHash(`${file.name}:${file.size}`),
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage:
          'Leitura automática de fotos e PDFs (OCR) requer sessão autenticada na nuvem. Entre na sua conta para processar imagens/PDFs ou importe XML, OFX, CSV ou Excel.',
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
      continue;
    }

    try {
      if (ext === '.xlsx') {
        const buf = new Uint8Array(await file.arrayBuffer());
        const rows = parseXlsxBuffer(buf);
        const res = parseSpreadsheetMatrix({
          rows,
          sourceDocId: docId,
          sourceFileName: file.name,
          fileFormat: 'excel',
          hint: params.hint,
        });
        allProducts.push(...res.products);
        allExpenses.push(...res.expenses);
        allSalaries.push(...res.salaries);
        documents.push({
          id: docId,
          fileName: file.name,
          mimeType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: file.size,
          fileHash: simpleClientHash(`${file.name}:${file.size}`),
          documentType: res.documentType,
          status:
            res.products.length + res.expenses.length + res.salaries.length > 0
              ? 'processado'
              : 'parcial',
          extractedProductsCount: res.products.length,
          extractedExpensesCount: res.expenses.length,
          extractedSalariesCount: res.salaries.length,
          warnings: res.warnings,
        });
        continue;
      }

      const text = await file.text();
      if (isNfeXmlContent(text)) {
        const parsed = parseNfeXml({
          xmlText: text,
          sourceDocId: docId,
          sourceFileName: file.name,
        });
        allProducts.push(...parsed.products);
        documents.push({
          id: docId,
          fileName: file.name,
          mimeType: 'application/xml',
          sizeBytes: file.size,
          fileHash: simpleClientHash(text),
          documentType: 'nota_fiscal_xml',
          status: parsed.products.length > 0 ? 'processado' : 'parcial',
          extractedProductsCount: parsed.products.length,
          extractedExpensesCount: 0,
          extractedSalariesCount: 0,
          establishmentOrInstitution: parsed.establishment || undefined,
          documentDate: parsed.purchaseDate || undefined,
          documentTotal: parsed.documentTotal,
          warnings: parsed.warnings,
        });
      } else if (isOfxContent(text)) {
        const parsed = parseOfxStatement({
          ofxText: text,
          sourceDocId: docId,
          sourceFileName: file.name,
        });
        allExpenses.push(...parsed.expenses);
        documents.push({
          id: docId,
          fileName: file.name,
          mimeType: 'application/x-ofx',
          sizeBytes: file.size,
          fileHash: simpleClientHash(text),
          documentType: 'extrato_ofx',
          status: parsed.expenses.length > 0 ? 'processado' : 'parcial',
          extractedProductsCount: 0,
          extractedExpensesCount: parsed.expenses.length,
          extractedSalariesCount: 0,
          establishmentOrInstitution: parsed.institution || undefined,
          warnings: parsed.warnings,
        });
      } else {
        const matrix = parseCsvToMatrix(text);
        if (matrix.length >= 2 && matrix[0].length >= 2) {
          const res = parseSpreadsheetMatrix({
            rows: matrix,
            sourceDocId: docId,
            sourceFileName: file.name,
            fileFormat: 'csv',
            hint: params.hint,
          });
          allProducts.push(...res.products);
          allExpenses.push(...res.expenses);
          allSalaries.push(...res.salaries);
          documents.push({
            id: docId,
            fileName: file.name,
            mimeType: 'text/csv',
            sizeBytes: file.size,
            fileHash: simpleClientHash(text),
            documentType: res.documentType,
            status:
              res.products.length + res.expenses.length + res.salaries.length > 0
                ? 'processado'
                : 'parcial',
            extractedProductsCount: res.products.length,
            extractedExpensesCount: res.expenses.length,
            extractedSalariesCount: res.salaries.length,
            warnings: res.warnings,
          });
        } else {
          const parsed = parsePastedShoppingList({
            text,
            sourceDocId: docId,
            sourceFileName: file.name,
          });
          allProducts.push(...parsed.products);
          documents.push({
            id: docId,
            fileName: file.name,
            mimeType: 'text/plain',
            sizeBytes: file.size,
            fileHash: simpleClientHash(text),
            documentType: 'lista_produtos_texto',
            status: parsed.products.length > 0 ? 'processado' : 'parcial',
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            warnings: parsed.warnings,
          });
        }
      }
    } catch (err) {
      documents.push({
        id: docId,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        fileHash: simpleClientHash(`${file.name}:${file.size}`),
        documentType: 'desconhecido',
        status: 'erro',
        errorMessage:
          err instanceof Error && err.message ? err.message : 'Erro ao ler o arquivo localmente.',
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
    }
  }

  const reconciledProducts = reconcileProductsWithExisting(
    allProducts,
    params.existingItems,
    params.existingPrices
  );
  const dedupedExpenses = deduplicateExpenses(allExpenses, params.existingItems);
  const recurrenceResult = detectRecurringExpenses(dedupedExpenses);
  const slottedSalaries = assignExtractedSalariesToSlots(allSalaries);

  return {
    documents,
    products: reconciledProducts,
    expenses: recurrenceResult.expenses,
    recurrences: recurrenceResult.recurrences,
    salaries: slottedSalaries,
    warnings,
  };
}

export const SmartDataCollectionHub: React.FC<SmartDataCollectionHubProps> = ({
  mode,
  baseProfile,
  profileName,
  referenceRegion,
  onProfileNameChange,
  onReferenceRegionChange,
  existingGroups,
  existingItems,
  existingPriceRecords,
  existingIncomeRecords,
  existingImportedDocuments,
  isCloudAuthenticated,
  onDeleteImportedDocument,
  onConfirmSave,
  saving = false,
}) => {
  const [activeTab, setActiveTab] = useState<HubTab>('upload');
  const [documents, setDocuments] = useState<ProcessedImportDocumentSummary[]>([]);
  const [products, setProducts] = useState<ExtractedProductItem[]>([]);
  const [expenses, setExpenses] = useState<ExtractedExpenseItem[]>([]);
  const [recurrences, setRecurrences] = useState<DetectedRecurrenceCandidate[]>([]);

  // Inicializa slots obrigatórios de salário apenas com registros reais do usuário (zero invenção)
  const [salaries, setSalaries] = useState<ExtractedSalaryEntry[]>(() => {
    const userIncomes = existingIncomeRecords
      .filter((r) => r.dataOrigin === 'usuario' && r.nominalIncome > 0)
      .sort((a, b) => a.referenceDate.localeCompare(b.referenceDate));
    const oldest = userIncomes.length >= 2 ? userIncomes[0] : undefined;
    const latest = userIncomes.length >= 1 ? userIncomes[userIncomes.length - 1] : undefined;
    const intermediates =
      userIncomes.length > 2
        ? userIncomes.slice(1, -1).map((inc, i): ExtractedSalaryEntry => ({
            id: `sal_existing_int_${i + 1}`,
            sourceDocId: 'existing',
            sourceFileName: 'Registro existente',
            slot: 'intermediario',
            amount: inc.nominalIncome,
            grossAmount: inc.grossIncome ?? null,
            netAmount: inc.netIncome ?? null,
            referenceDate: inc.referenceDate.slice(0, 10),
            salaryKind: inc.incomeType === 'bruto' ? 'bruto' : 'liquido',
            source: inc.source || '',
            confidence: 'alta',
            missingFields: [],
          }))
        : [];
    return [
      createEmptySalarySlot('12_meses_atras', oldest),
      ...intermediates,
      createEmptySalarySlot('atual', latest),
    ];
  });

  const [pastedList, setPastedList] = useState('');
  const [processing, setProcessing] = useState(false);
  const [suggestingAi, setSuggestingAi] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const productFileInputRef = useRef<HTMLInputElement>(null);
  const expenseFileInputRef = useRef<HTMLInputElement>(null);
  const salaryFileInputRef = useRef<HTMLInputElement>(null);

  const salaryValidation = useMemo(() => validateSalaryHistoryEntries(salaries), [salaries]);

  const mergeBatchResult = (res: SmartImportBatchResult) => {
    setDocuments((prev) => [...prev, ...res.documents]);

    if (res.products.length > 0) {
      setProducts((prev) =>
        reconcileProductsWithExisting(
          [...prev, ...res.products],
          existingItems,
          existingPriceRecords
        )
      );
    }

    if (res.expenses.length > 0) {
      setExpenses((prev) => {
        const merged = deduplicateExpenses([...prev, ...res.expenses], existingItems);
        const recResult = detectRecurringExpenses(merged);
        setRecurrences((prevRecs) => {
          const prevConfirmedMap = new Map(prevRecs.map((r) => [r.groupKey, r.confirmed]));
          return recResult.recurrences.map((r) => ({
            ...r,
            confirmed: prevConfirmedMap.get(r.groupKey) ?? false,
          }));
        });
        return recResult.expenses;
      });
    }

    if (res.salaries.length > 0) {
      setSalaries((prev) => {
        const existing12m = prev.find((s) => s.slot === '12_meses_atras');
        const existingAtual = prev.find((s) => s.slot === 'atual');
        const existingInts = prev.filter((s) => s.slot === 'intermediario');

        const incomingValid = res.salaries.filter((s) => s.amount !== null && s.amount > 0);
        if (incomingValid.length === 0) return prev;

        const next12m = { ...(existing12m || createEmptySalarySlot('12_meses_atras')) };
        const nextAtual = { ...(existingAtual || createEmptySalarySlot('atual')) };
        const addedInts: ExtractedSalaryEntry[] = [];

        for (const inc of incomingValid) {
          if (inc.slot === '12_meses_atras' && next12m.amount === null) {
            Object.assign(next12m, inc, { id: next12m.id, slot: '12_meses_atras' });
          } else if (inc.slot === 'atual' && nextAtual.amount === null) {
            Object.assign(nextAtual, inc, { id: nextAtual.id, slot: 'atual' });
          } else if (nextAtual.amount === null) {
            Object.assign(nextAtual, inc, { id: nextAtual.id, slot: 'atual' });
          } else if (next12m.amount === null) {
            Object.assign(next12m, inc, { id: next12m.id, slot: '12_meses_atras' });
          } else {
            addedInts.push({ ...inc, slot: 'intermediario' });
          }
        }

        return [next12m, ...existingInts, ...addedInts, nextAtual];
      });
    }
  };

  const handleProcessFiles = async (
    fileList: FileList | File[],
    hint: 'auto' | 'produtos' | 'despesas' | 'salarios' = 'auto'
  ) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setFeedbackError(null);
    setFeedbackNotice(null);

    if (files.length > CLIENT_MAX_FILES_PER_BATCH) {
      setFeedbackError(`Selecione no máximo ${CLIENT_MAX_FILES_PER_BATCH} documentos por envio.`);
      return;
    }

    for (const f of files) {
      if (f.size > CLIENT_MAX_FILE_BYTES) {
        setFeedbackError(
          `O arquivo "${f.name}" excede ${Math.round(CLIENT_MAX_FILE_BYTES / (1024 * 1024))} MB.`
        );
        return;
      }
    }

    setProcessing(true);
    try {
      const result = isCloudAuthenticated
        ? await extractDocumentsBatchViaApi({
            files,
            hint,
            existingItems,
            existingPrices: existingPriceRecords,
          })
        : await parseStructuredFilesLocally({
            files,
            hint,
            existingItems,
            existingPrices: existingPriceRecords,
          });

      mergeBatchResult(result);

      const errorDocs = result.documents.filter((d) => d.status === 'erro');
      const totalExtracted =
        result.products.length + result.expenses.length + result.salaries.length;

      if (errorDocs.length > 0 && totalExtracted === 0) {
        setFeedbackError(
          errorDocs[0].errorMessage || 'Não foi possível extrair dados dos arquivos enviados.'
        );
      } else {
        setFeedbackNotice(
          `Processamento concluído: ${result.products.length} produto(s), ${result.expenses.length} lançamento(s) de despesa e ${result.salaries.length} registro(s) salarial(is) extraídos para sua conferência.`
        );
        if (hint === 'produtos' && result.products.length > 0) setActiveTab('produtos');
        else if (hint === 'despesas' && result.expenses.length > 0) setActiveTab('despesas');
        else if (hint === 'salarios' && result.salaries.length > 0) setActiveTab('salarios');
      }
    } catch (err) {
      setFeedbackError(
        err instanceof Error && err.message
          ? err.message
          : 'Erro ao processar documentos. Verifique o formato e tente novamente.'
      );
    } finally {
      setProcessing(false);
    }
  };

  const handleParsePastedList = () => {
    if (!pastedList.trim()) {
      setFeedbackError('Cole ao menos uma linha com produto e preço antes de extrair.');
      return;
    }
    setFeedbackError(null);
    const docId = `doc_list_${Date.now()}`;
    const parsed = parsePastedShoppingList({
      text: pastedList,
      sourceDocId: docId,
      sourceFileName: 'Lista colada',
    });
    const result: SmartImportBatchResult = {
      documents: [
        {
          id: docId,
          fileName: 'Lista de compras colada',
          mimeType: 'text/plain',
          sizeBytes: pastedList.length,
          fileHash: simpleClientHash(pastedList),
          documentType: 'lista_produtos_texto',
          status: parsed.products.length > 0 ? 'processado' : 'parcial',
          extractedProductsCount: parsed.products.length,
          extractedExpensesCount: 0,
          extractedSalariesCount: 0,
          warnings: parsed.warnings,
        },
      ],
      products: parsed.products,
      expenses: [],
      recurrences: [],
      salaries: [],
      warnings: parsed.warnings,
    };
    mergeBatchResult(result);
    setPastedList('');
    setFeedbackNotice(
      `${parsed.products.length} item(ns) extraído(s) da lista colada. Revise os valores unitários e totais abaixo.`
    );
  };

  const handleSuggestCategoriesWithAi = async () => {
    const candidates = expenses.filter(
      (e) =>
        e.included &&
        !e.isInternalTransfer &&
        !e.isCardBillPayment &&
        e.movementType !== 'credito' &&
        (e.needsReview || e.category === 'Outros gastos')
    );

    if (candidates.length === 0) {
      setFeedbackNotice('Todas as despesas selecionadas já possuem categoria definida.');
      return;
    }
    if (!isCloudAuthenticated) {
      setFeedbackError(
        'Entre na sua conta autenticada para classificar categorias automaticamente por regras e CNPJ.'
      );
      return;
    }

    setSuggestingAi(true);
    setFeedbackError(null);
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
      setExpenses((prev) =>
        prev.map((exp) => {
          const sug = map.get(exp.id);
          if (!sug) return exp;
          return {
            ...exp,
            category: sug.category,
            categoryConfidence: sug.confidence,
            isAiSuggestion: true,
            needsReview: true, // Sempre mantém flag de revisão até confirmação
            categoryReason: sug.reason,
          };
        })
      );
      setFeedbackNotice(
        `IA sugeriu categorias para ${suggestions.length} lançamento(s). Revise e confirme na tabela.`
      );
    } catch (err) {
      setFeedbackError(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível obter sugestões da IA agora.'
      );
    } finally {
      setSuggestingAi(false);
    }
  };

  // Edição inline de Produtos (sem modal individual!)
  const updateProduct = (id: string, patch: Partial<ExtractedProductItem>) => {
    setProducts((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const next = { ...p, ...patch };
        // Mantém consistência entre quantidade, preço unitário e total da linha sem confusão
        if (
          ('unitPrice' in patch || 'quantity' in patch) &&
          !('lineTotal' in patch) &&
          next.unitPrice !== null &&
          next.quantity !== null &&
          next.quantity > 0
        ) {
          next.lineTotal = round2(next.unitPrice * next.quantity);
        } else if (
          'lineTotal' in patch &&
          !('unitPrice' in patch) &&
          next.lineTotal !== null &&
          next.quantity !== null &&
          next.quantity > 0
        ) {
          next.unitPrice = round2(next.lineTotal / next.quantity);
        }
        next.missingFields = buildProductMissingFields(next);
        next.confidence = next.missingFields.length === 0 ? 'alta' : 'media';
        return next;
      })
    );
  };

  const addBlankProductRow = () => {
    const newRow: ExtractedProductItem = {
      id: `prod_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sourceDocId: 'manual',
      sourceFileName: 'Entrada manual',
      name: '',
      brand: '',
      quantity: 1,
      unit: 'un',
      packageSize: null,
      packageUnit: '',
      unitPrice: null,
      lineTotal: null,
      purchaseDate: getTodayIsoDate(),
      establishment: '',
      category: 'Alimentação',
      confidence: 'baixa',
      missingFields: ['nome do produto', 'preço unitário'],
      warnings: [],
      isPossibleDuplicate: false,
      duplicateAction: 'create_new',
      included: true,
    };
    setProducts((prev) => [newRow, ...prev]);
  };

  // Edição inline de Despesas
  const updateExpense = (id: string, patch: Partial<ExtractedExpenseItem>) => {
    setExpenses((prev) =>
      prev.map((e) => {
        if (e.id !== id) return e;
        const next = { ...e, ...patch };
        if ('category' in patch) {
          next.needsReview = false;
          next.isAiSuggestion = false;
        }
        const missing: string[] = [];
        if (!next.description.trim()) missing.push('descrição');
        if (next.amount === null || next.amount <= 0) missing.push('valor');
        if (!next.date) missing.push('data');
        next.missingFields = missing;
        return next;
      })
    );
  };

  const addBlankExpenseRow = () => {
    const newRow: ExtractedExpenseItem = {
      id: `exp_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sourceDocId: 'manual',
      sourceFileName: 'Entrada manual',
      description: '',
      amount: null,
      date: getTodayIsoDate(),
      movementType: 'debito',
      institution: '',
      category: 'Outros gastos',
      categoryConfidence: 'media',
      needsReview: true,
      isAiSuggestion: false,
      isInternalTransfer: false,
      isCardBillPayment: false,
      isPossibleDuplicate: false,
      included: true,
      missingFields: ['descrição', 'valor'],
    };
    setExpenses((prev) => [newRow, ...prev]);
  };

  // Edição de Salários
  const updateSalary = (id: string, patch: Partial<ExtractedSalaryEntry>) => {
    setSalaries((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const next = { ...s, ...patch };
        const missing: string[] = [];
        if (next.amount === null || next.amount <= 0) missing.push('valor do salário');
        if (!next.referenceDate) missing.push('data de referência');
        next.missingFields = missing;
        next.confidence = missing.length === 0 ? 'alta' : 'baixa';
        return next;
      })
    );
  };

  const addIntermediateSalary = () => {
    setSalaries((prev) => {
      const idxAtual = prev.findIndex((s) => s.slot === 'atual');
      const newEntry: ExtractedSalaryEntry = {
        id: `sal_int_${Date.now()}`,
        sourceDocId: 'manual',
        sourceFileName: 'Alteração salarial informada',
        slot: 'intermediario',
        amount: null,
        grossAmount: null,
        netAmount: null,
        referenceDate: '',
        salaryKind: 'liquido',
        source: '',
        confidence: 'baixa',
        missingFields: ['valor do salário', 'data de referência'],
      };
      if (idxAtual >= 0) {
        return [...prev.slice(0, idxAtual), newEntry, ...prev.slice(idxAtual)];
      }
      return [...prev, newEntry];
    });
  };

  const removeIntermediateSalary = (id: string) => {
    setSalaries((prev) => prev.filter((s) => s.id !== id || s.slot !== 'intermediario'));
  };

  // Resumo consolidado para conferência final
  const summary = useMemo(() => {
    const readyProducts = products.filter(
      (p) =>
        p.included &&
        p.duplicateAction !== 'skip' &&
        p.name.trim().length > 0 &&
        p.unitPrice !== null &&
        p.unitPrice > 0
    );
    const pendingProducts = products.filter(
      (p) => p.included && p.duplicateAction !== 'skip' && p.missingFields.length > 0
    );
    const duplicateProducts = products.filter((p) => p.isPossibleDuplicate);

    const confirmedRecKeys = new Set(recurrences.filter((r) => r.confirmed).map((r) => r.groupKey));
    const confirmedRecExpIds = new Set(
      recurrences.filter((r) => r.confirmed).flatMap((r) => r.expenseIds)
    );
    const readyExpenses = expenses.filter(
      (e) =>
        e.included &&
        !e.isInternalTransfer &&
        !e.isCardBillPayment &&
        e.movementType !== 'credito' &&
        !confirmedRecExpIds.has(e.id) &&
        e.amount !== null &&
        e.amount > 0
    );
    const excludedTransfersOrBills = expenses.filter(
      (e) => e.isInternalTransfer || e.isCardBillPayment
    );
    const expensesNeedingReview = readyExpenses.filter((e) => e.needsReview || e.missingFields.length > 0);
    const unconfirmedRecurrences = recurrences.filter((r) => !r.confirmed);

    const validSalaries = salaries.filter((s) => s.amount !== null && s.amount > 0 && Boolean(s.referenceDate));

    return {
      readyProductsCount: readyProducts.length,
      pendingProductsCount: pendingProducts.length,
      duplicateProductsCount: duplicateProducts.length,
      readyExpensesCount: readyExpenses.length,
      confirmedRecurrencesCount: confirmedRecKeys.size,
      unconfirmedRecurrencesCount: unconfirmedRecurrences.length,
      excludedTransfersOrBillsCount: excludedTransfersOrBills.length,
      expensesNeedingReviewCount: expensesNeedingReview.length,
      validSalariesCount: validSalaries.length,
      hasAnyDataToSave:
        readyProducts.length > 0 ||
        readyExpenses.length > 0 ||
        confirmedRecKeys.size > 0 ||
        validSalaries.length > 0,
    };
  }, [products, expenses, recurrences, salaries]);

  const handleConfirmAndSave = async () => {
    setFeedbackError(null);
    if (!summary.hasAnyDataToSave) {
      setFeedbackError(
        'Adicione ou importe ao menos um dado real confirmado (produto, despesa ou histórico salarial) antes de salvar.'
      );
      return;
    }

    const nowIso = new Date().toISOString();
    const resolvedProfile: FamilyProfile = {
      ...baseProfile,
      name: profileName.trim() || baseProfile.name || 'Meu Orçamento Real',
      profileMode: mode,
      referenceRegion,
      updatedAt: nowIso,
    };

    const bundle = buildConfirmedRealDataBundle({
      baseProfile: resolvedProfile,
      mode,
      products,
      expenses,
      recurrences,
      salaries,
      documents,
      existingItems,
      existingGroups,
      defaultGroupsForMode: getDefaultGroupsForMode(mode),
    });

    await onConfirmSave(bundle);
  };

  const handleDeleteExistingDoc = async (docId: string, deleteLinkedRecords: boolean) => {
    if (!onDeleteImportedDocument) return;
    setDeletingDocId(docId);
    setFeedbackError(null);
    try {
      await onDeleteImportedDocument(docId, deleteLinkedRecords);
      setFeedbackNotice(
        deleteLinkedRecords
          ? 'Registro do documento e lançamentos vinculados excluídos com sucesso.'
          : 'Registro de auditoria do documento excluído (seus lançamentos confirmados foram mantidos).'
      );
    } catch (err) {
      setFeedbackError(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível excluir o documento importado.'
      );
    } finally {
      setDeletingDocId(null);
    }
  };

  const salary12m = salaries.find((s) => s.slot === '12_meses_atras');
  const salaryAtual = salaries.find((s) => s.slot === 'atual');
  const salaryIntermediates = salaries.filter((s) => s.slot === 'intermediario');

  return (
    <div className="space-y-4">
      {/* Cabeçalho principal */}
      <div className="rounded-xl bg-[#f8f9ff] border border-[#e3eaf9] p-4 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-[#0b1c30] tracking-tight">
              Vamos organizar suas informações financeiras?
            </h2>
            <p className="text-xs sm:text-sm text-[#495464] mt-0.5">
              Envie suas notas, extratos e contracheques de uma só vez ou preencha apenas o que faltar.{' '}
              <strong className="text-[#006a61]">
                Nenhum valor é inventado ou estimado automaticamente.
              </strong>
            </p>
          </div>
          <div className="text-[11px] font-mono text-[#495464] bg-[#ffffff] border border-[#e3eaf9] rounded-lg px-2.5 py-1.5">
            Fluxo: Importação → Extração → Revisão → Confirmação
          </div>
        </div>

        {/* Identificação enxuta do perfil */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <div>
            <label className="block text-[11px] font-semibold text-[#495464] mb-1">
              Nome do perfil
            </label>
            <input
              type="text"
              value={profileName}
              onChange={(e) => onProfileNameChange(e.target.value)}
              placeholder="Ex.: Orçamento da Família"
              className="w-full h-9 px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs text-[#0b1c30] focus:outline-none focus:border-[#006a61]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#495464] mb-1">
              Região de referência (IBGE)
            </label>
            <select
              value={referenceRegion}
              onChange={(e) => onReferenceRegionChange(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs text-[#0b1c30] focus:outline-none focus:border-[#006a61]"
            >
              {REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Mensagens de retorno */}
      {feedbackError && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-[#ffdad6]/70 border border-[#ba1a1a]/30 text-xs text-[#ba1a1a] flex items-start justify-between gap-2"
        >
          <span>⚠️ {feedbackError}</span>
          <button
            type="button"
            onClick={() => setFeedbackError(null)}
            className="text-[11px] underline shrink-0 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      )}
      {feedbackNotice && (
        <div
          role="status"
          className="p-3 rounded-xl bg-[#e6f5f3] border border-[#006a61]/25 text-xs text-[#005049] flex items-start justify-between gap-2"
        >
          <span>✅ {feedbackNotice}</span>
          <button
            type="button"
            onClick={() => setFeedbackNotice(null)}
            className="text-[11px] underline shrink-0 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Abas da Central */}
      <div className="flex flex-wrap gap-1.5 border-b border-[#eff4ff] pb-2">
        {(
          [
            {
              id: 'upload',
              label: '📥 Enviar Documentos',
              badge: documents.length > 0 ? `${documents.length}` : undefined,
            },
            {
              id: 'produtos',
              label: '🛒 A. Produtos e Preços',
              badge: products.length > 0 ? `${summary.readyProductsCount}/${products.length}` : undefined,
            },
            {
              id: 'despesas',
              label: '💳 B. Despesas e Gastos',
              badge:
                expenses.length > 0
                  ? `${summary.readyExpensesCount + summary.confirmedRecurrencesCount}`
                  : undefined,
            },
            {
              id: 'salarios',
              label: '💼 C. Histórico Salarial',
              badge: salaryValidation.isComplete ? 'OK' : 'Pendente',
            },
            {
              id: 'revisao',
              label: '✅ Conferência Final',
              badge: summary.hasAnyDataToSave ? 'Pronto' : undefined,
            },
          ] as Array<{ id: HubTab; label: string; badge?: string }>
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                isActive
                  ? 'bg-[#0b1c30] text-[#ffffff]'
                  : 'bg-[#f8f9ff] text-[#495464] hover:bg-[#eff4ff] hover:text-[#0b1c30]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                    isActive
                      ? 'bg-[#ffffff]/20 text-[#ffffff]'
                      : tab.badge === 'Pendente'
                        ? 'bg-[#fef3c7] text-[#92400e]'
                        : 'bg-[#e6f5f3] text-[#005049]'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* ABA 1: UPLOAD EM LOTE E VISÃO GERAL                               */}
      {/* ================================================================= */}
      {activeTab === 'upload' && (
        <div className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                void handleProcessFiles(e.dataTransfer.files, 'auto');
              }
            }}
            className={`rounded-xl border-2 border-dashed p-5 sm:p-6 text-center transition-colors ${
              isDragging
                ? 'border-[#006a61] bg-[#e6f5f3]/60'
                : 'border-[#c6c6cd] bg-[#f8f9ff] hover:border-[#006a61]/70'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_FILE_EXTENSIONS}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleProcessFiles(e.target.files, 'auto');
                  e.target.value = '';
                }
              }}
            />
            <div className="text-2xl mb-1.5">📄</div>
            <h3 className="text-sm font-bold text-[#0b1c30]">
              Arraste vários documentos de uma vez ou clique para selecionar
            </h3>
            <p className="text-xs text-[#495464] mt-1 max-w-xl mx-auto">
              Aceita <strong>fotos e PDFs</strong> de notas fiscais, cupons, extratos e contracheques (OCR),{' '}
              <strong>XML de NF-e/NFC-e</strong>, <strong>extratos OFX</strong> e{' '}
              <strong>planilhas CSV/Excel (.xlsx)</strong>. Até {CLIENT_MAX_FILES_PER_BATCH} arquivos (máx. 8 MB cada).
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[42px] px-4 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#004e47] transition-colors cursor-pointer disabled:opacity-50"
              >
                {processing ? '⏳ Processando documentos...' : '📤 Selecionar Documentos em Lote'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('produtos')}
                className="min-h-[42px] px-3.5 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] cursor-pointer"
              >
                📋 Colar Lista de Compras
              </button>
            </div>
            <p className="text-[11px] text-[#76777d] mt-3">
              🔒 Seus arquivos são processados com segurança para extração e nunca ficam públicos nem salvam dados sem sua confirmação.
            </p>
          </div>

          {/* 3 Cartões de status dos grupos obrigatórios */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('produtos')}
              className="text-left p-3.5 rounded-xl bg-[#ffffff] border border-[#e3eaf9] hover:border-[#006a61] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#0b1c30]">🛒 A. Produtos e Preços</span>
                <span className="text-[11px] font-mono text-[#006a61]">
                  {summary.readyProductsCount} pronto(s)
                </span>
              </div>
              <p className="text-[11px] text-[#495464] mt-1">
                Notas fiscais, cupons, XML NF-e, CSV/Excel ou lista colada.
              </p>
              {summary.pendingProductsCount > 0 && (
                <p className="text-[11px] text-[#b45309] font-medium mt-1.5">
                  ⚠️ {summary.pendingProductsCount} item(ns) com campos pendentes
                </p>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('despesas')}
              className="text-left p-3.5 rounded-xl bg-[#ffffff] border border-[#e3eaf9] hover:border-[#006a61] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#0b1c30]">💳 B. Despesas e Gastos</span>
                <span className="text-[11px] font-mono text-[#006a61]">
                  {summary.readyExpensesCount + summary.confirmedRecurrencesCount} pronto(s)
                </span>
              </div>
              <p className="text-[11px] text-[#495464] mt-1">
                Extratos OFX, CSV, Excel e PDF com filtro de transferências e faturas.
              </p>
              {summary.unconfirmedRecurrencesCount > 0 && (
                <p className="text-[11px] text-[#b45309] font-medium mt-1.5">
                  🔁 {summary.unconfirmedRecurrencesCount} recorrência(s) aguardando confirmação
                </p>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('salarios')}
              className="text-left p-3.5 rounded-xl bg-[#ffffff] border border-[#e3eaf9] hover:border-[#006a61] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#0b1c30]">💼 C. Histórico Salarial</span>
                <span
                  className={`text-[11px] font-mono ${
                    salaryValidation.isComplete ? 'text-[#006a61]' : 'text-[#b45309]'
                  }`}
                >
                  {salaryValidation.isComplete ? 'Completo' : 'Pendências'}
                </span>
              </div>
              <p className="text-[11px] text-[#495464] mt-1">
                Salário de 12 meses atrás + salário atual (bruto ou líquido).
              </p>
              {!salaryValidation.isComplete && (
                <p className="text-[11px] text-[#b45309] font-medium mt-1.5">
                  ⚠️ Falta informar {!salaryValidation.has12MonthsAgo ? 'salário de 12 meses atrás' : ''}{' '}
                  {!salaryValidation.has12MonthsAgo && !salaryValidation.hasCurrent ? 'e ' : ''}
                  {!salaryValidation.hasCurrent ? 'salário atual' : ''}
                </p>
              )}
            </button>
          </div>

          {/* Documentos processados neste lote */}
          {documents.length > 0 && (
            <div className="rounded-xl border border-[#e3eaf9] bg-[#ffffff] p-3.5 space-y-2">
              <h4 className="text-xs font-bold text-[#0b1c30]">
                Documentos processados nesta sessão ({documents.length})
              </h4>
              <div className="divide-y divide-[#eff4ff]">
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0b1c30] truncate">{doc.fileName}</div>
                      <div className="text-[11px] text-[#495464]">
                        {DOC_TYPE_LABELS[doc.documentType] || doc.documentType} · {formatBytes(doc.sizeBytes)}
                        {doc.establishmentOrInstitution ? ` · ${doc.establishmentOrInstitution}` : ''}
                        {doc.documentDate ? ` · ${doc.documentDate}` : ''}
                      </div>
                      {doc.errorMessage && (
                        <div className="text-[11px] text-[#ba1a1a] mt-0.5">❌ {doc.errorMessage}</div>
                      )}
                      {doc.warnings.map((w, idx) => (
                        <div key={idx} className="text-[11px] text-[#b45309] mt-0.5">
                          ⚠️ {w}
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] font-mono shrink-0">
                      {doc.extractedProductsCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-[#e6f5f3] text-[#005049]">
                          {doc.extractedProductsCount} prod.
                        </span>
                      )}
                      {doc.extractedExpensesCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-[#eff4ff] text-[#2563eb]">
                          {doc.extractedExpensesCount} desp.
                        </span>
                      )}
                      {doc.extractedSalariesCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-[#f3e8ff] text-[#7c3aed]">
                          {doc.extractedSalariesCount} sal.
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 2: A. PRODUTOS E PREÇOS (EDIÇÃO INLINE EM LOTE)               */}
      {/* ================================================================= */}
      {activeTab === 'produtos' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#0b1c30]">
                A. Produtos e Preços Reais ({products.length})
              </h3>
              <p className="text-xs text-[#495464]">
                Revise diretamente na tabela. Preço unitário e total da linha são separados automaticamente.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={productFileInputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.pdf,.xml,.csv,.xlsx,.txt"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleProcessFiles(e.target.files, 'produtos');
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={processing}
                onClick={() => productFileInputRef.current?.click()}
                className="min-h-[36px] px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#004e47] cursor-pointer disabled:opacity-50"
              >
                {processing ? '⏳ Lendo...' : '📷 Enviar Nota / XML / Planilha'}
              </button>
              <button
                type="button"
                onClick={addBlankProductRow}
                className="min-h-[36px] px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] cursor-pointer"
              >
                + Adicionar Produto
              </button>
            </div>
          </div>

          {/* Lista de compras colada */}
          <div className="rounded-xl border border-[#e3eaf9] bg-[#f8f9ff] p-3 space-y-2">
            <label className="block text-xs font-semibold text-[#0b1c30]">
              📋 Colar lista de compras (um item por linha)
            </label>
            <textarea
              rows={3}
              value={pastedList}
              onChange={(e) => setPastedList(e.target.value)}
              placeholder={'Ex.:\n2x Leite Integral 1L R$ 5,49\nArroz 5kg Tio João R$ 28,90\nCafé 500g - R$ 19,80'}
              className="w-full p-2.5 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs text-[#0b1c30] focus:outline-none focus:border-[#006a61]"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleParsePastedList}
                className="min-h-[34px] px-3.5 rounded-lg bg-[#0b1c30] text-[#ffffff] text-xs font-semibold hover:bg-[#213145] cursor-pointer"
              >
                Extrair itens da lista
              </button>
            </div>
          </div>

          {/* Tabela consolidada editável inline */}
          {products.length === 0 ? (
            <div className="p-6 text-center rounded-xl border border-dashed border-[#c6c6cd] text-xs text-[#495464]">
              Nenhum produto extraído ainda. Envie foto/PDF/XML de nota fiscal, planilha CSV/Excel ou cole sua lista acima.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#e3eaf9]">
              <table className="w-full text-left border-collapse text-xs min-w-[920px]">
                <thead className="bg-[#f8f9ff] text-[11px] text-[#495464] border-b border-[#e3eaf9]">
                  <tr>
                    <th className="p-2 w-8">Inc.</th>
                    <th className="p-2">Produto</th>
                    <th className="p-2 w-28">Marca</th>
                    <th className="p-2 w-16">Qtd</th>
                    <th className="p-2 w-20">Unid/Emb.</th>
                    <th className="p-2 w-24">Preço Unit.</th>
                    <th className="p-2 w-24">Total Linha</th>
                    <th className="p-2 w-32">Data Compra</th>
                    <th className="p-2 w-32">Estabelecimento</th>
                    <th className="p-2 w-32">Categoria</th>
                    <th className="p-2 w-36">Status / Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eff4ff] bg-[#ffffff]">
                  {products.map((p) => (
                    <tr
                      key={p.id}
                      className={`${
                        !p.included || p.duplicateAction === 'skip'
                          ? 'opacity-50 bg-[#f8f9ff]'
                          : p.missingFields.length > 0
                            ? 'bg-[#fffbeb]'
                            : ''
                      }`}
                    >
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={p.included}
                          onChange={(e) => updateProduct(p.id, { included: e.target.checked })}
                          aria-label={`Incluir produto ${p.name || 'sem nome'}`}
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="text"
                          value={p.name}
                          onChange={(e) => updateProduct(p.id, { name: e.target.value })}
                          placeholder="Nome do produto*"
                          className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs text-[#0b1c30]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="text"
                          value={p.brand}
                          onChange={(e) => updateProduct(p.id, { brand: e.target.value })}
                          placeholder="Opcional"
                          className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs text-[#0b1c30]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={p.quantity ?? ''}
                          onChange={(e) =>
                            updateProduct(p.id, {
                              quantity: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="text"
                          value={p.unit}
                          onChange={(e) => updateProduct(p.id, { unit: e.target.value })}
                          placeholder="un, 5kg"
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={p.unitPrice ?? ''}
                          onChange={(e) =>
                            updateProduct(p.id, {
                              unitPrice: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                          placeholder="0,00*"
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={p.lineTotal ?? ''}
                          onChange={(e) =>
                            updateProduct(p.id, {
                              lineTotal: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                          placeholder="0,00"
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="date"
                          value={p.purchaseDate}
                          onChange={(e) => updateProduct(p.id, { purchaseDate: e.target.value })}
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="text"
                          value={p.establishment}
                          onChange={(e) => updateProduct(p.id, { establishment: e.target.value })}
                          placeholder="Mercado/Loja"
                          className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs"
                        />
                      </td>
                      <td className="p-1.5">
                        <select
                          value={p.category}
                          onChange={(e) =>
                            updateProduct(p.id, {
                              category: e.target.value as ExpenseSmartCategory,
                            })
                          }
                          className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs bg-[#ffffff]"
                        >
                          {SMART_EXPENSE_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-1.5 space-y-1">
                        {p.isPossibleDuplicate ? (
                          <select
                            value={p.duplicateAction}
                            onChange={(e) =>
                              updateProduct(p.id, {
                                duplicateAction: e.target.value as DuplicateResolutionAction,
                              })
                            }
                            className="w-full h-7 px-1 rounded border border-[#b45309] bg-[#fef3c7] text-[11px] font-semibold text-[#92400e]"
                            title={p.warnings.join(' · ') || p.matchedExistingItemName || undefined}
                          >
                            <option value="update_price">↻ Atualizar preço</option>
                            <option value="skip">⊘ Pular duplicado</option>
                            <option value="create_new">+ Criar novo</option>
                          </select>
                        ) : p.missingFields.length > 0 ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-[#fef3c7] text-[#92400e] text-[10px]">
                            ⚠️ Falta: {p.missingFields.join(', ')}
                          </span>
                        ) : (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-[#e6f5f3] text-[#005049] text-[10px]">
                            ✓ Pronto
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 3: B. DESPESAS E GASTOS + RECORRÊNCIAS                        */}
      {/* ================================================================= */}
      {activeTab === 'despesas' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#0b1c30]">
                B. Despesas e Gastos ({expenses.length} lançamentos)
              </h3>
              <p className="text-xs text-[#495464]">
                Transferências entre contas próprias e pagamentos de fatura são marcados automaticamente para evitar contagem dupla.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={expenseFileInputRef}
                type="file"
                multiple
                accept=".ofx,.qfx,.csv,.xlsx,.pdf,.jpg,.jpeg,.png,.webp"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleProcessFiles(e.target.files, 'despesas');
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={processing}
                onClick={() => expenseFileInputRef.current?.click()}
                className="min-h-[36px] px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#004e47] cursor-pointer disabled:opacity-50"
              >
                {processing ? '⏳ Lendo...' : '🏦 Enviar Extrato (OFX / CSV / Excel / PDF)'}
              </button>
              {expenses.length > 0 && (
                <button
                  type="button"
                  disabled={suggestingAi}
                  onClick={() => void handleSuggestCategoriesWithAi()}
                  className="min-h-[36px] px-3 rounded-lg bg-[#0b1c30] text-[#ffffff] text-xs font-semibold hover:bg-[#213145] cursor-pointer disabled:opacity-50"
                >
                  {suggestingAi ? '⏳ Classificando...' : '⚙️ Classificar Categorias por Regras'}
                </button>
              )}
              <button
                type="button"
                onClick={addBlankExpenseRow}
                className="min-h-[36px] px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] cursor-pointer"
              >
                + Despesa Manual
              </button>
            </div>
          </div>

          {/* Recorrências detectadas — exigem confirmação explícita */}
          {recurrences.length > 0 && (
            <div className="rounded-xl border border-[#006a61]/30 bg-[#e6f5f3]/50 p-3.5 space-y-2.5">
              <div>
                <h4 className="text-xs font-bold text-[#005049]">
                  🔁 Possíveis Despesas Recorrentes Identificadas ({recurrences.length})
                </h4>
                <p className="text-[11px] text-[#005049]/90">
                  Nenhuma despesa é convertida em recorrente sem sua confirmação explícita. Marque abaixo as que realmente se repetem todo mês:
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {recurrences.map((rec) => (
                  <label
                    key={rec.id}
                    className={`p-2.5 rounded-lg border flex items-start gap-2.5 cursor-pointer transition-colors ${
                      rec.confirmed
                        ? 'bg-[#ffffff] border-[#006a61]'
                        : 'bg-[#ffffff]/80 border-[#c6c6cd]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={rec.confirmed}
                      onChange={(e) =>
                        setRecurrences((prev) =>
                          prev.map((item) =>
                            item.id === rec.id ? { ...item, confirmed: e.target.checked } : item
                          )
                        )
                      }
                    />
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="font-semibold text-[#0b1c30] truncate">{rec.label}</div>
                      <div className="text-[11px] text-[#495464]">
                        {rec.category} · Último: <strong>{formatMoney(rec.latestAmount)}</strong> ·{' '}
                        {rec.occurrencesCount} lançamento(s)
                      </div>
                      <div className="text-[10px] text-[#006a61] mt-0.5">{rec.frequencyLabel}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Tabela consolidada de despesas */}
          {expenses.length === 0 ? (
            <div className="p-6 text-center rounded-xl border border-dashed border-[#c6c6cd] text-xs text-[#495464]">
              Nenhuma despesa importada ainda. Envie extratos OFX, CSV, Excel ou PDF acima.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#e3eaf9]">
              <table className="w-full text-left border-collapse text-xs min-w-[820px]">
                <thead className="bg-[#f8f9ff] text-[11px] text-[#495464] border-b border-[#e3eaf9]">
                  <tr>
                    <th className="p-2 w-8">Inc.</th>
                    <th className="p-2">Descrição</th>
                    <th className="p-2 w-24">Valor (R$)</th>
                    <th className="p-2 w-32">Data</th>
                    <th className="p-2 w-32">Instituição</th>
                    <th className="p-2 w-36">Categoria</th>
                    <th className="p-2 w-40">Tipo / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eff4ff] bg-[#ffffff]">
                  {expenses.map((exp) => {
                    const isExcludedSpecial =
                      exp.isInternalTransfer || exp.isCardBillPayment || exp.movementType === 'credito';
                    return (
                      <tr
                        key={exp.id}
                        className={`${
                          !exp.included || isExcludedSpecial
                            ? 'opacity-55 bg-[#f8f9ff]'
                            : exp.needsReview
                              ? 'bg-[#fffbeb]'
                              : ''
                        }`}
                      >
                        <td className="p-2 text-center">
                          <input
                            type="checkbox"
                            checked={exp.included}
                            disabled={exp.isInternalTransfer || exp.isCardBillPayment}
                            onChange={(e) => updateExpense(exp.id, { included: e.target.checked })}
                            aria-label={`Incluir despesa ${exp.description}`}
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={exp.description}
                            onChange={(e) => updateExpense(exp.id, { description: e.target.value })}
                            placeholder="Descrição da despesa*"
                            className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs text-[#0b1c30]"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={exp.amount ?? ''}
                            onChange={(e) =>
                              updateExpense(exp.id, {
                                amount: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                            className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="date"
                            value={exp.date}
                            onChange={(e) => updateExpense(exp.id, { date: e.target.value })}
                            className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs font-mono"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={exp.institution}
                            onChange={(e) => updateExpense(exp.id, { institution: e.target.value })}
                            placeholder="Banco/Cartão"
                            className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs"
                          />
                        </td>
                        <td className="p-1.5">
                          <select
                            value={exp.category}
                            onChange={(e) =>
                              updateExpense(exp.id, {
                                category: e.target.value as ExpenseSmartCategory,
                              })
                            }
                            className="w-full h-8 px-1.5 rounded border border-[#d6dae4] text-xs bg-[#ffffff]"
                          >
                            {SMART_EXPENSE_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-1.5">
                          {exp.isInternalTransfer ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#eff4ff] text-[#495464] text-[10px]">
                              🔁 Transf. própria (ignorada)
                            </span>
                          ) : exp.isCardBillPayment ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#eff4ff] text-[#495464] text-[10px]">
                              💳 Pagto fatura (ignorado)
                            </span>
                          ) : exp.movementType === 'credito' ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#e6f5f3] text-[#005049] text-[10px]">
                              ↗️ Entrada/Crédito
                            </span>
                          ) : exp.isAiSuggestion ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#f3e8ff] text-[#6d28d9] text-[10px]">
                              ✨ Sugestão IA · Revisar
                            </span>
                          ) : exp.needsReview ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#fef3c7] text-[#92400e] text-[10px]">
                              ⚠️ Revisar categoria
                            </span>
                          ) : (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-[#e6f5f3] text-[#005049] text-[10px]">
                              ✓ Classificada
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 4: C. HISTÓRICO SALARIAL (12 MESES ATRÁS + ATUAL + INTERM.)   */}
      {/* ================================================================= */}
      {activeTab === 'salarios' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#0b1c30]">
                C. Histórico Salarial Real (Poder de Compra)
              </h3>
              <p className="text-xs text-[#495464]">
                Informe o salário de <strong>12 meses atrás</strong> e o <strong>salário atual</strong>. Nunca assumimos que foram iguais e nunca inventamos meses intermediários.
              </p>
            </div>
            <div>
              <input
                ref={salaryFileInputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.pdf,.csv,.xlsx"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleProcessFiles(e.target.files, 'salarios');
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={processing}
                onClick={() => salaryFileInputRef.current?.click()}
                className="min-h-[36px] px-3 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-semibold hover:bg-[#004e47] cursor-pointer disabled:opacity-50"
              >
                {processing ? '⏳ Lendo...' : '🧾 Enviar Contracheque (Foto / PDF / Excel)'}
              </button>
            </div>
          </div>

          {/* Alertas de pendência salarial */}
          {salaryValidation.pendingMessages.length > 0 && (
            <div className="p-3 rounded-xl bg-[#fef3c7]/80 border border-[#f59e0b]/40 text-xs text-[#92400e] space-y-1">
              <div className="font-bold">⚠️ Pendências para cálculo do Poder de Compra:</div>
              {salaryValidation.pendingMessages.map((msg, i) => (
                <div key={i}>• {msg}</div>
              ))}
            </div>
          )}

          {/* 2 Slots obrigatórios lado a lado */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                entry: salary12m,
                title: '📅 Salário / Renda de 12 meses atrás*',
                hintDate: getMonthsAgoIsoDate(12),
              },
              {
                entry: salaryAtual,
                title: '💰 Salário / Renda Atual*',
                hintDate: getTodayIsoDate(),
              },
            ].map(({ entry, title, hintDate }) => {
              if (!entry) return null;
              return (
                <div
                  key={entry.id}
                  className={`p-4 rounded-xl border space-y-3 ${
                    entry.missingFields.length > 0
                      ? 'border-[#f59e0b] bg-[#fffbeb]/50'
                      : 'border-[#006a61]/40 bg-[#ffffff]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#0b1c30]">{title}</h4>
                    <span className="text-[10px] font-mono text-[#76777d]">{entry.sourceFileName}</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#495464] mb-1">
                        Valor (R$)*
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={entry.amount ?? ''}
                        onChange={(e) =>
                          updateSalary(entry.id, {
                            amount: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                        placeholder="Ex.: 4500.00"
                        className="w-full h-9 px-2.5 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs font-mono text-[#0b1c30]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-[#495464] mb-1">
                        Data de referência*
                      </label>
                      <input
                        type="date"
                        value={entry.referenceDate}
                        onChange={(e) =>
                          updateSalary(entry.id, { referenceDate: e.target.value })
                        }
                        className="w-full h-9 px-2 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs font-mono text-[#0b1c30]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#495464] mb-1">
                        Tipo do valor*
                      </label>
                      <select
                        value={entry.salaryKind}
                        onChange={(e) =>
                          updateSalary(entry.id, {
                            salaryKind: e.target.value as SalaryValueKind,
                          })
                        }
                        className="w-full h-9 px-2 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs text-[#0b1c30]"
                      >
                        <option value="liquido">Líquido (recebido)</option>
                        <option value="bruto">Bruto (holerite)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-[#495464] mb-1">
                        Fonte / Empregador
                      </label>
                      <input
                        type="text"
                        value={entry.source}
                        onChange={(e) => updateSalary(entry.id, { source: e.target.value })}
                        placeholder="Opcional"
                        className="w-full h-9 px-2.5 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs text-[#0b1c30]"
                      />
                    </div>
                  </div>

                  {!entry.referenceDate && (
                    <button
                      type="button"
                      onClick={() => updateSalary(entry.id, { referenceDate: hintDate })}
                      className="text-[11px] text-[#006a61] font-semibold hover:underline cursor-pointer"
                    >
                      Usar data sugerida ({hintDate})
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Alterações salariais intermediárias opcionais */}
          <div className="rounded-xl border border-[#e3eaf9] bg-[#f8f9ff] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold text-[#0b1c30]">
                  📈 Alterações Salariais Intermediárias (Opcional)
                </h4>
                <p className="text-[11px] text-[#495464]">
                  Teve reajuste, promoção ou mudança de renda no meio do período? Adicione somente os meses reais em que houve mudança.
                </p>
              </div>
              <button
                type="button"
                onClick={addIntermediateSalary}
                className="min-h-[34px] px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-xs font-semibold text-[#0b1c30] hover:bg-[#eff4ff] cursor-pointer"
              >
                + Adicionar Alteração
              </button>
            </div>

            {salaryIntermediates.length > 0 && (
              <div className="space-y-2">
                {salaryIntermediates.map((sal) => (
                  <div
                    key={sal.id}
                    className="p-2.5 rounded-lg bg-[#ffffff] border border-[#e3eaf9] grid grid-cols-1 sm:grid-cols-5 gap-2 items-end"
                  >
                    <div>
                      <label className="block text-[10px] text-[#495464]">Valor (R$)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={sal.amount ?? ''}
                        onChange={(e) =>
                          updateSalary(sal.id, {
                            amount: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                        className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#495464]">Data</label>
                      <input
                        type="date"
                        value={sal.referenceDate}
                        onChange={(e) =>
                          updateSalary(sal.id, { referenceDate: e.target.value })
                        }
                        className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#495464]">Tipo</label>
                      <select
                        value={sal.salaryKind}
                        onChange={(e) =>
                          updateSalary(sal.id, {
                            salaryKind: e.target.value as SalaryValueKind,
                          })
                        }
                        className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs bg-[#ffffff]"
                      >
                        <option value="liquido">Líquido</option>
                        <option value="bruto">Bruto</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#495464]">Fonte</label>
                      <input
                        type="text"
                        value={sal.source}
                        onChange={(e) => updateSalary(sal.id, { source: e.target.value })}
                        placeholder="Ex.: Promoção"
                        className="w-full h-8 px-2 rounded border border-[#d6dae4] text-xs"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => removeIntermediateSalary(sal.id)}
                      className="h-8 px-2.5 rounded border border-[#ba1a1a]/30 text-[#ba1a1a] text-xs hover:bg-[#ffdad6]/40 cursor-pointer"
                    >
                      Remover
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 5: CONFERÊNCIA FINAL, CONFIRMAÇÃO E HISTÓRICO DOCUMENTAL      */}
      {/* ================================================================= */}
      {activeTab === 'revisao' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-[#f8f9ff] border border-[#e3eaf9]">
              <div className="text-[11px] text-[#495464]">Produtos e Preços</div>
              <div className="text-lg font-bold font-mono text-[#0b1c30]">
                {summary.readyProductsCount}
              </div>
              <div className="text-[10px] text-[#006a61]">Cesta + Histórico</div>
            </div>
            <div className="p-3 rounded-xl bg-[#f8f9ff] border border-[#e3eaf9]">
              <div className="text-[11px] text-[#495464]">Despesas & Recorrências</div>
              <div className="text-lg font-bold font-mono text-[#0b1c30]">
                {summary.readyExpensesCount + summary.confirmedRecurrencesCount}
              </div>
              <div className="text-[10px] text-[#006a61]">
                {summary.confirmedRecurrencesCount} recorrente(s) confirmada(s)
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#f8f9ff] border border-[#e3eaf9]">
              <div className="text-[11px] text-[#495464]">Histórico Salarial</div>
              <div className="text-lg font-bold font-mono text-[#0b1c30]">
                {summary.validSalariesCount}
              </div>
              <div className="text-[10px] text-[#006a61]">
                {salaryValidation.isComplete ? '12m + Atual prontos' : 'Pendência aberta'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#f8f9ff] border border-[#e3eaf9]">
              <div className="text-[11px] text-[#495464]">Duplicidade Evitada</div>
              <div className="text-lg font-bold font-mono text-[#0b1c30]">
                {summary.excludedTransfersOrBillsCount + summary.duplicateProductsCount}
              </div>
              <div className="text-[10px] text-[#495464]">Transf./Faturas/Dup.</div>
            </div>
          </div>

          {/* Checklist de pendências antes de confirmar */}
          <div className="rounded-xl border border-[#e3eaf9] bg-[#ffffff] p-4 space-y-2">
            <h4 className="text-xs font-bold text-[#0b1c30]">
              🔎 Conferência de Qualidade e Pendências
            </h4>
            <ul className="text-xs space-y-1.5 text-[#495464]">
              <li>
                {summary.pendingProductsCount === 0 ? '✅' : '⚠️'}{' '}
                <strong>Produtos:</strong>{' '}
                {summary.pendingProductsCount === 0
                  ? 'Nenhum item selecionado possui pendências.'
                  : `${summary.pendingProductsCount} item(ns) com campos faltando (itens sem nome ou preço unitário não serão salvos).`}
              </li>
              <li>
                {summary.unconfirmedRecurrencesCount === 0 ? '✅' : '🔁'}{' '}
                <strong>Recorrências:</strong>{' '}
                {summary.unconfirmedRecurrencesCount === 0
                  ? 'Todas as recorrências foram decididas.'
                  : `${summary.unconfirmedRecurrencesCount} possível(is) recorrência(s) ainda não confirmada(s) — serão tratadas como lançamentos comuns se não confirmadas.`}
              </li>
              <li>
                {summary.expensesNeedingReviewCount === 0 ? '✅' : '⚠️'}{' '}
                <strong>Categorização de despesas:</strong>{' '}
                {summary.expensesNeedingReviewCount === 0
                  ? 'Todas as despesas revisadas.'
                  : `${summary.expensesNeedingReviewCount} despesa(s) marcada(s) para revisão ou classificação por regras.`}
              </li>
              <li>
                {salaryValidation.isComplete ? '✅' : '⚠️'}{' '}
                <strong>Histórico salarial:</strong>{' '}
                {salaryValidation.isComplete
                  ? 'Salário de 12 meses atrás e salário atual informados.'
                  : salaryValidation.pendingMessages.join(' ')}
              </li>
            </ul>
          </div>

          {/* Botão definitivo de confirmação */}
          <div className="rounded-xl bg-[#e6f5f3] border border-[#006a61]/30 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[#005049] max-w-lg">
              <strong>Salvamento 100% sob seu controle:</strong> ao confirmar, apenas os registros reais marcados serão distribuídos para sua Cesta, Histórico de Preços, IPCA-Casa, Controle Financeiro e Poder de Compra.
            </div>
            <button
              type="button"
              disabled={saving || !summary.hasAnyDataToSave}
              onClick={() => void handleConfirmAndSave()}
              className="min-h-[44px] px-5 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-mono font-semibold hover:bg-[#004e47] transition-colors cursor-pointer disabled:opacity-50"
            >
              {saving ? '⏳ Salvando dados reais...' : '✅ Confirmar e Salvar Dados Reais'}
            </button>
          </div>

          {/* Documentos já registrados na conta (com exclusão controlada) */}
          {existingImportedDocuments.length > 0 && (
            <div className="rounded-xl border border-[#e3eaf9] bg-[#ffffff] p-4 space-y-2.5">
              <h4 className="text-xs font-bold text-[#0b1c30]">
                🗂️ Documentos Importados Anteriormente ({existingImportedDocuments.length})
              </h4>
              <div className="divide-y divide-[#eff4ff]">
                {existingImportedDocuments.map((doc) => (
                  <div
                    key={doc.id}
                    className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0b1c30] truncate">{doc.fileName}</div>
                      <div className="text-[11px] text-[#495464]">
                        {DOC_TYPE_LABELS[doc.documentType] || doc.documentType} ·{' '}
                        {doc.importedAt.slice(0, 10)} · {doc.linkedItemIds.length} item(ns),{' '}
                        {doc.linkedPriceIds.length} preço(s), {doc.linkedIncomeIds.length} renda(s)
                      </div>
                    </div>
                    {onDeleteImportedDocument && (
                      <div className="flex flex-wrap gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={deletingDocId === doc.id}
                          onClick={() => void handleDeleteExistingDoc(doc.id, false)}
                          className="px-2.5 py-1 rounded border border-[#c6c6cd] text-[11px] text-[#495464] hover:bg-[#eff4ff] cursor-pointer disabled:opacity-50"
                        >
                          Remover registro
                        </button>
                        <button
                          type="button"
                          disabled={deletingDocId === doc.id}
                          onClick={() => void handleDeleteExistingDoc(doc.id, true)}
                          className="px-2.5 py-1 rounded border border-[#ba1a1a]/30 text-[11px] text-[#ba1a1a] hover:bg-[#ffdad6]/40 cursor-pointer disabled:opacity-50"
                        >
                          Excluir + lançamentos
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
