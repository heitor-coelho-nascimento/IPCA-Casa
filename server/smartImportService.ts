import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  BasketItem,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedSalaryEntry,
  PriceRecord,
  ProcessedImportDocumentSummary,
  SalaryValueKind,
  SmartImportBatchResult,
  SmartImportConfidence,
  SmartImportDocumentType,
} from '../src/types';
import {
  SMART_EXPENSE_CATEGORIES,
  assignExtractedSalariesToSlots,
  buildClassifiedExpenseItem,
  buildProductMissingFields,
  classifyDescriptionDeterministic,
  deduplicateExpenses,
  detectRecurringExpenses,
  extractPackagingInfo,
  isNfeXmlContent,
  isOfxContent,
  matchExplicitSmartCategory,
  parseCsvToMatrix,
  parseFlexibleDate,
  parseNfeXml,
  parseOfxStatement,
  parsePastedShoppingList,
  parseSpreadsheetMatrix,
  parseXlsxBuffer,
  reconcileProductsWithExisting,
  reconcileUnitPriceAndTotal,
  round2,
} from '../src/services/smartImport/parsers';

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
  '.txt',
]);

export interface SmartImportFileInput {
  fileName: string;
  mimeType: string;
  base64Content: string;
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
}

export interface GeminiOcrRawResult {
  detectedCategory: 'nota_fiscal' | 'extrato' | 'contracheque' | 'misto' | 'desconhecido';
  establishmentOrInstitution?: string | null;
  documentDate?: string | null;
  documentTotal?: number | null;
  products?: Array<{
    name?: string | null;
    brand?: string | null;
    quantity?: number | null;
    unit?: string | null;
    packageSize?: number | null;
    packageUnit?: string | null;
    unitPrice?: number | null;
    lineTotal?: number | null;
    purchaseDate?: string | null;
    establishment?: string | null;
    confidence?: SmartImportConfidence;
  }>;
  expenses?: Array<{
    description?: string | null;
    amount?: number | null;
    date?: string | null;
    movementType?: 'debito' | 'credito';
    institution?: string | null;
  }>;
  salaries?: Array<{
    grossAmount?: number | null;
    netAmount?: number | null;
    referenceDate?: string | null;
    source?: string | null;
    notes?: string | null;
    confidence?: SmartImportConfidence;
  }>;
  warnings?: string[];
}

export interface GeminiCategorySuggestion {
  id: string;
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  reason: string;
}

export interface SmartImportAiProvider {
  extractDocument(params: {
    mimeType: string;
    base64Data: string;
    fileName: string;
    hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  }): Promise<GeminiOcrRawResult>;
  suggestExpenseCategories(
    items: Array<{ id: string; description: string; amount: number | null; institution?: string }>
  ): Promise<GeminiCategorySuggestion[]>;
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
    case '.txt':
      return 'text/plain';
    default:
      return lower || 'application/octet-stream';
  }
}

export function createGeminiSmartImportProvider(apiKey = process.env.GEMINI_API_KEY): SmartImportAiProvider {
  const getClient = () => {
    const resolvedKey = (apiKey || process.env.GEMINI_API_KEY || '').trim();
    if (!resolvedKey) {
      throw new Error(
        'O serviço de leitura automática (OCR) por IA não está configurado neste ambiente. Configure GEMINI_API_KEY ou envie arquivos estruturados (XML NF-e, OFX, CSV, Excel).'
      );
    }
    return new GoogleGenAI({
      apiKey: resolvedKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  };

  return {
    async extractDocument({ mimeType, base64Data, fileName, hint }) {
      const ai = getClient();
      const contentType = mimeType === 'application/pdf' ? 'document' : 'image';
      const hintInstruction =
        hint && hint !== 'auto'
          ? `O usuário indicou que este documento pertence prioritariamente ao grupo: ${hint}.`
          : 'Identifique automaticamente se é nota fiscal/cupom, extrato bancário/fatura ou contracheque/holerite.';

      const systemInstruction = [
        'Você é um especialista em OCR contábil e extração fiel de documentos financeiros brasileiros para a plataforma IPCA-CASA.',
        'REGRA ABSOLUTA: NUNCA invente, estime, presuma ou complete valores, datas, marcas, quantidades ou salários que não estejam explicitamente visíveis no documento.',
        'Se um campo não estiver legível ou presente, retorne null ou string vazia e informe em warnings.',
        'Em notas fiscais/cupons: separe rigorosamente preço unitário (unitPrice) do total da linha (lineTotal). Preserve peso/volume/embalagem (ex.: 5kg, 500g, 1L, 900ml) sem descartar.',
        'Em contracheques/holerites: extraia separadamente salário bruto (grossAmount) e salário líquido (netAmount) e a data/competência real (YYYY-MM-DD).',
        'Em extratos bancários: extraia descrição exata, valor positivo (amount), data (YYYY-MM-DD) e se foi debito ou credito.',
        'Responda exclusivamente em JSON válido seguindo o schema.',
      ].join(' ');

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        input: [
          {
            type: contentType,
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text: `Extraia fielmente os dados financeiros do documento "${fileName}". ${hintInstruction}`,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detectedCategory: {
                type: 'string',
                enum: ['nota_fiscal', 'extrato', 'contracheque', 'misto', 'desconhecido'],
              },
              establishmentOrInstitution: { type: 'string' },
              documentDate: { type: 'string' },
              documentTotal: { type: 'number' },
              products: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    brand: { type: 'string' },
                    quantity: { type: 'number' },
                    unit: { type: 'string' },
                    packageSize: { type: 'number' },
                    packageUnit: { type: 'string' },
                    unitPrice: { type: 'number' },
                    lineTotal: { type: 'number' },
                    purchaseDate: { type: 'string' },
                    establishment: { type: 'string' },
                    confidence: { type: 'string', enum: ['alta', 'media', 'baixa'] },
                  },
                },
              },
              expenses: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    description: { type: 'string' },
                    amount: { type: 'number' },
                    date: { type: 'string' },
                    movementType: { type: 'string', enum: ['debito', 'credito'] },
                    institution: { type: 'string' },
                  },
                },
              },
              salaries: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    grossAmount: { type: 'number' },
                    netAmount: { type: 'number' },
                    referenceDate: { type: 'string' },
                    source: { type: 'string' },
                    notes: { type: 'string' },
                    confidence: { type: 'string', enum: ['alta', 'media', 'baixa'] },
                  },
                },
              },
              warnings: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['detectedCategory'],
          },
        },
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('O OCR não retornou dados estruturados para este documento.');
      }
      return JSON.parse(rawText) as GeminiOcrRawResult;
    },

    async suggestExpenseCategories(items) {
      if (items.length === 0) return [];
      const ai = getClient();
      const bounded = items.slice(0, 60);

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        generation_config: { thinking_level: 'low' },
        system_instruction: [
          'Você classifica descrições de despesas financeiras brasileiras em uma das 10 categorias oficiais:',
          SMART_EXPENSE_CATEGORIES.join(', ') + '.',
          'REGRAS: Nunca invente valores. Se a descrição for genérica ou ambígua (ex.: PIX para pessoa física ou código obscuro), classifique como "Outros gastos" com confidence "baixa" e explique que precisa de revisão manual.',
        ].join(' '),
        input: JSON.stringify(bounded),
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              suggestions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    category: {
                      type: 'string',
                      enum: [...SMART_EXPENSE_CATEGORIES],
                    },
                    confidence: { type: 'string', enum: ['alta', 'media', 'baixa'] },
                    reason: { type: 'string' },
                  },
                  required: ['id', 'category', 'confidence', 'reason'],
                },
              },
            },
            required: ['suggestions'],
          },
        },
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) return [];
      const parsed = JSON.parse(rawText) as { suggestions?: GeminiCategorySuggestion[] };
      return Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
    },
  };
}

export async function processSmartImportBatch(params: {
  files: SmartImportFileInput[];
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  aiProvider?: SmartImportAiProvider;
}): Promise<SmartImportBatchResult> {
  const aiProvider = params.aiProvider ?? createGeminiSmartImportProvider();
  const files = Array.isArray(params.files) ? params.files : [];

  if (files.length > SMART_IMPORT_MAX_FILES_PER_BATCH) {
    throw new Error(
      `Envie no máximo ${SMART_IMPORT_MAX_FILES_PER_BATCH} documentos por lote para processamento seguro.`
    );
  }

  const documents: ProcessedImportDocumentSummary[] = [];
  let allProducts: ExtractedProductItem[] = [];
  let allExpenses: ExtractedExpenseItem[] = [];
  let allSalaries: ExtractedSalaryEntry[] = [];
  const batchWarnings: string[] = [];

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

    try {
      // 2a. Excel .xlsx (determinístico via fflate)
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
        documents.push({
          id: docId,
          fileName: safeName,
          mimeType: mime,
          sizeBytes: bytes.byteLength,
          fileHash,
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
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/xml',
            sizeBytes: bytes.byteLength,
            fileHash,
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
          continue;
        }

        if (isOfxContent(text)) {
          const parsed = parseOfxStatement({
            ofxText: text,
            sourceDocId: docId,
            sourceFileName: safeName,
          });
          allExpenses.push(...parsed.expenses);
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'application/x-ofx',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'extrato_ofx',
            status: parsed.expenses.length > 0 ? 'processado' : 'parcial',
            extractedProductsCount: 0,
            extractedExpensesCount: parsed.expenses.length,
            extractedSalariesCount: 0,
            establishmentOrInstitution: parsed.institution || undefined,
            warnings: parsed.warnings,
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
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/plain',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'lista_produtos_texto',
            status: parsed.products.length > 0 ? 'processado' : 'parcial',
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            warnings: parsed.warnings,
          });
          continue;
        }

        const matrix = parseCsvToMatrix(text);
        if (matrix.length >= 2 && matrix[0].length >= 2) {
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
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/csv',
            sizeBytes: bytes.byteLength,
            fileHash,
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
            sourceFileName: safeName,
          });
          allProducts.push(...parsed.products);
          documents.push({
            id: docId,
            fileName: safeName,
            mimeType: 'text/plain',
            sizeBytes: bytes.byteLength,
            fileHash,
            documentType: 'lista_produtos_texto',
            status: parsed.products.length > 0 ? 'processado' : 'parcial',
            extractedProductsCount: parsed.products.length,
            extractedExpensesCount: 0,
            extractedSalariesCount: 0,
            warnings: parsed.warnings,
          });
        }
        continue;
      }

      // 2c. Imagens (JPG/PNG/WEBP) e PDFs -> OCR Estruturado via Gemini Interactions API (store: false)
      const ocrRaw = await aiProvider.extractDocument({
        mimeType: mime,
        base64Data: base64Clean,
        fileName: safeName,
        hint: file.hint,
      });

      const isPdf = mime === 'application/pdf';
      const docDate = parseFlexibleDate(ocrRaw.documentDate);
      const docEst = String(ocrRaw.establishmentOrInstitution || '').trim();
      const docTotal =
        typeof ocrRaw.documentTotal === 'number' && Number.isFinite(ocrRaw.documentTotal)
          ? round2(ocrRaw.documentTotal)
          : null;

      const docProducts: ExtractedProductItem[] = [];
      for (let pIdx = 0; pIdx < (ocrRaw.products || []).length; pIdx++) {
        const rawP = ocrRaw.products![pIdx];
        const name = String(rawP.name || '').trim();
        if (!name) continue;
        const brand = String(rawP.brand || '').trim();
        const establishment = String(rawP.establishment || docEst).trim();
        const purchaseDate = parseFlexibleDate(rawP.purchaseDate) || docDate;

        const reconciled = reconcileUnitPriceAndTotal({
          quantity:
            typeof rawP.quantity === 'number' && Number.isFinite(rawP.quantity) && rawP.quantity > 0
              ? rawP.quantity
              : null,
          unitPrice:
            typeof rawP.unitPrice === 'number' && Number.isFinite(rawP.unitPrice) && rawP.unitPrice > 0
              ? rawP.unitPrice
              : null,
          lineTotal:
            typeof rawP.lineTotal === 'number' && Number.isFinite(rawP.lineTotal) && rawP.lineTotal > 0
              ? rawP.lineTotal
              : null,
        });

        const packaging = extractPackagingInfo(name, rawP.unit || undefined);
        const packageSize =
          typeof rawP.packageSize === 'number' && rawP.packageSize > 0
            ? rawP.packageSize
            : packaging.packageSize;
        const packageUnit = String(rawP.packageUnit || packaging.packageUnit || '').trim();

        const missingFields = buildProductMissingFields({
          name,
          unitPrice: reconciled.unitPrice,
          quantity: reconciled.quantity,
          unit: packaging.unit,
          purchaseDate,
        });

        const catRes = classifyDescriptionDeterministic(name, 'Alimentação');
        const confidence: SmartImportConfidence =
          missingFields.length > 0
            ? 'baixa'
            : rawP.confidence === 'alta' || rawP.confidence === 'media' || rawP.confidence === 'baixa'
              ? rawP.confidence
              : 'media';

        docProducts.push({
          id: `${docId}_prod_${pIdx + 1}`,
          sourceDocId: docId,
          sourceFileName: safeName,
          name: name.slice(0, 180),
          brand: brand.slice(0, 100),
          quantity: reconciled.quantity,
          unit: packaging.unit,
          packageSize,
          packageUnit,
          unitPrice: reconciled.unitPrice,
          lineTotal: reconciled.lineTotal,
          purchaseDate,
          establishment: establishment.slice(0, 140),
          category: catRes.category,
          confidence,
          missingFields,
          warnings: reconciled.warnings,
          isPossibleDuplicate: false,
          duplicateAction: 'create_new',
          included: true,
        });
      }

      const docExpenses: ExtractedExpenseItem[] = [];
      for (let eIdx = 0; eIdx < (ocrRaw.expenses || []).length; eIdx++) {
        const rawE = ocrRaw.expenses![eIdx];
        const desc = String(rawE.description || '').trim();
        const amt =
          typeof rawE.amount === 'number' && Number.isFinite(rawE.amount) && rawE.amount > 0
            ? round2(Math.abs(rawE.amount))
            : null;
        const dt = parseFlexibleDate(rawE.date) || docDate;
        if (!desc && amt === null) continue;

        const missingFields: string[] = [];
        if (!desc) missingFields.push('Descrição');
        if (amt === null || amt <= 0) missingFields.push('Valor');
        if (!dt) missingFields.push('Data');

        docExpenses.push(
          buildClassifiedExpenseItem({
            id: `${docId}_exp_${eIdx + 1}`,
            sourceDocId: docId,
            sourceFileName: safeName,
            description: desc || `Lançamento #${eIdx + 1}`,
            amount: amt,
            date: dt,
            rawMovementType: rawE.movementType === 'credito' ? 'credito' : 'debito',
            institution: String(rawE.institution || docEst).trim(),
            missingFields,
          })
        );
      }

      const docSalaries: ExtractedSalaryEntry[] = [];
      for (let sIdx = 0; sIdx < (ocrRaw.salaries || []).length; sIdx++) {
        const rawS = ocrRaw.salaries![sIdx];
        const gross =
          typeof rawS.grossAmount === 'number' && Number.isFinite(rawS.grossAmount) && rawS.grossAmount > 0
            ? round2(rawS.grossAmount)
            : null;
        const net =
          typeof rawS.netAmount === 'number' && Number.isFinite(rawS.netAmount) && rawS.netAmount > 0
            ? round2(rawS.netAmount)
            : null;
        const refDate = parseFlexibleDate(rawS.referenceDate) || docDate;
        if (gross === null && net === null && !refDate) continue;

        let salaryKind: SalaryValueKind = 'nao_identificado';
        let amount: number | null = null;
        if (net !== null) {
          salaryKind = 'liquido';
          amount = net;
        } else if (gross !== null) {
          salaryKind = 'bruto';
          amount = gross;
        }

        const missingFields: string[] = [];
        if (amount === null) missingFields.push('Valor salarial');
        if (!refDate) missingFields.push('Data de referência');
        if (salaryKind === 'nao_identificado') missingFields.push('Identificação bruto ou líquido');

        docSalaries.push({
          id: `${docId}_sal_${sIdx + 1}`,
          slot: 'intermediario',
          sourceDocId: docId,
          sourceFileName: safeName,
          amount,
          grossAmount: gross,
          netAmount: net,
          referenceDate: refDate,
          salaryKind,
          source: String(rawS.source || docEst || safeName).trim().slice(0, 140),
          confidence: missingFields.length === 0 ? rawS.confidence || 'media' : 'baixa',
          missingFields,
          notes: rawS.notes ? String(rawS.notes).slice(0, 240) : undefined,
        });
      }

      const resolvedDocType: SmartImportDocumentType =
        ocrRaw.detectedCategory === 'nota_fiscal'
          ? isPdf
            ? 'nota_fiscal_pdf'
            : 'nota_fiscal_imagem'
          : ocrRaw.detectedCategory === 'extrato'
            ? 'extrato_pdf'
            : ocrRaw.detectedCategory === 'contracheque'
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
                    ? 'extrato_pdf'
                    : 'desconhecido';

      allProducts.push(...docProducts);
      allExpenses.push(...docExpenses);
      allSalaries.push(...docSalaries);

      documents.push({
        id: docId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        fileHash,
        documentType: resolvedDocType,
        status:
          docProducts.length + docExpenses.length + docSalaries.length > 0
            ? 'processado'
            : 'parcial',
        extractedProductsCount: docProducts.length,
        extractedExpensesCount: docExpenses.length,
        extractedSalariesCount: docSalaries.length,
        establishmentOrInstitution: docEst || undefined,
        documentDate: docDate || undefined,
        documentTotal: docTotal,
        warnings: Array.isArray(ocrRaw.warnings)
          ? ocrRaw.warnings.map((w) => String(w).slice(0, 240))
          : [],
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
        errorMessage: msg,
        extractedProductsCount: 0,
        extractedExpensesCount: 0,
        extractedSalariesCount: 0,
        warnings: [],
      });
    }
  }

  // 3. Pós-processamento consolidado: deduplicação, recorrências e alocação de salários
  const reconciledProducts = reconcileProductsWithExisting(
    allProducts,
    params.existingItems || [],
    params.existingPrices || []
  );

  const dedupedExpenses = deduplicateExpenses(allExpenses, params.existingItems || []);
  const recurrenceResult = detectRecurringExpenses(dedupedExpenses);
  const slottedSalaries = assignExtractedSalariesToSlots(allSalaries);

  return {
    documents,
    products: reconciledProducts,
    expenses: recurrenceResult.expenses,
    recurrences: recurrenceResult.recurrences,
    salaries: slottedSalaries,
    warnings: batchWarnings,
  };
}

export async function applyAiCategorySuggestions(params: {
  expenses: Array<{ id: string; description: string; amount: number | null; institution?: string }>;
  aiProvider?: SmartImportAiProvider;
}): Promise<GeminiCategorySuggestion[]> {
  const aiProvider = params.aiProvider ?? createGeminiSmartImportProvider();
  const rawSuggestions = await aiProvider.suggestExpenseCategories(params.expenses);
  return rawSuggestions
    .filter((s) => Boolean(s && s.id))
    .map((s) => {
      const matched = matchExplicitSmartCategory(s.category) || 'Outros gastos';
      const conf: SmartImportConfidence =
        s.confidence === 'alta' || s.confidence === 'media' || s.confidence === 'baixa'
          ? s.confidence
          : 'baixa';
      return {
        id: String(s.id),
        category: matched,
        confidence: conf,
        reason: String(s.reason || 'Sugestão automática da IA — confirme antes de salvar.').slice(0, 220),
      };
    });
}
