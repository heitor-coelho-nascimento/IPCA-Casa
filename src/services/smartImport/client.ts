import type {
  BasketItem,
  ClassificationSource,
  EstablishmentDivisionId,
  EstablishmentPreferenceRecord,
  ExpenseSmartCategory,
  PriceRecord,
  ProductStandardizationRecord,
  SmartImportBatchResult,
  SmartImportConfidence,
  SmartImportJobSnapshot,
} from '../../types';
import { getFirebaseIdToken } from '../../lib/firebaseAuthOnly';
import { assertCanWriteData } from '../demoPermissions';

export const CLIENT_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const CLIENT_MAX_FILES_PER_BATCH = 15;

export interface SmartImportUploadPayloadFile {
  fileName: string;
  mimeType: string;
  base64Content: string;
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
}

export interface ClientExistingDocumentHashRef {
  id: string;
  fileName: string;
  fileHash: string;
  importedAt?: string;
}

export interface ExpenseCategorySuggestionResult {
  id: string;
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  reason: string;
}

export interface EstablishmentClassificationResult {
  id: string;
  division: EstablishmentDivisionId;
  divisionLabel: string;
  confidence: SmartImportConfidence;
  source: ClassificationSource;
  reason: string;
  resolvedName?: string;
  resolvedCnpj?: string;
  cnaeCode?: string;
  cnaeDescription?: string;
  confirmedByPreference?: boolean;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Não foi possível ler o arquivo "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

/**
 * Calcula hash SHA-256 em hexadecimal diretamente no navegador para bloquear
 * reenvios duplicados ANTES de consumir OCR ou IA.
 */
export async function computeFileSha256Hex(file: File): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof file.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback silencioso: validação SHA-256 definitiva também roda no servidor
  }
  return '';
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken(false);
  if (!token) {
    throw new Error(
      'Sessão autenticada obrigatória para processar documentos financeiros com segurança.'
    );
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function buildSmartImportRequestBody(params: {
  files: File[];
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  existingDocumentHashes?: ClientExistingDocumentHashRef[];
  forceReprocessHashes?: string[];
}) {
  if (params.files.length > CLIENT_MAX_FILES_PER_BATCH) {
    throw new Error(
      `Selecione no máximo ${CLIENT_MAX_FILES_PER_BATCH} documentos por envio.`
    );
  }

  for (const f of params.files) {
    if (f.size > CLIENT_MAX_FILE_BYTES) {
      throw new Error(
        `O arquivo "${f.name}" excede o limite máximo de ${Math.round(CLIENT_MAX_FILE_BYTES / (1024 * 1024))} MB.`
      );
    }
  }

  const encodedFiles: SmartImportUploadPayloadFile[] = await Promise.all(
    params.files.map(async (file) => ({
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      base64Content: await readFileAsBase64(file),
      hint: params.hint || 'auto',
    }))
  );

  // Envia apenas identificadores e campos mínimos para reconciliação de duplicidades e conciliação retroativa
  const compactExistingItems = (params.existingItems || [])
    .filter((i) => !i.isArchived)
    .slice(0, 500)
    .map((i) => ({
      id: i.id,
      name: i.name,
      brand: i.brand,
      unit: i.unit,
      packageSize: i.packageSize,
      packageUnit: i.packageUnit,
      group: i.group,
      supplierName: i.supplierName,
      detailLevel: i.detailLevel,
      establishmentDivision: i.establishmentDivision,
      canonicalProductKey: i.canonicalProductKey,
      establishmentCnpj: i.establishmentCnpj,
      externalTransactionId: i.externalTransactionId,
      installmentCurrent: i.installmentCurrent,
      installmentTotal: i.installmentTotal,
      monthlySpend: i.monthlySpend,
      currentPrice: i.currentPrice,
      currentPriceDate: i.currentPriceDate,
      active: i.active,
      isArchived: false,
    }));

  const compactExistingPrices = (params.existingPrices || [])
    .slice(0, 1000)
    .map((p) => ({
      id: p.id,
      itemId: p.itemId,
      price: p.price,
      referenceDate: p.referenceDate,
    }));

  const compactPreferences = (params.establishmentPreferences || [])
    .slice(0, 300)
    .map((pref) => ({
      id: pref.id,
      matchKey: pref.matchKey,
      matchType: pref.matchType,
      displayName: pref.displayName,
      establishmentDivision: pref.establishmentDivision,
      confirmedByUser: pref.confirmedByUser,
    }));

  const compactStandardizations = (params.productStandardizations || [])
    .slice(0, 300)
    .map((std) => ({
      id: std.id,
      rawPattern: std.rawPattern,
      rawSample: std.rawSample,
      canonicalProductKey: std.canonicalProductKey,
      canonicalProductLabel: std.canonicalProductLabel,
      standardizedName: std.standardizedName,
      brand: std.brand,
      productVariant: std.productVariant,
      productCategory: std.productCategory,
      establishmentDivision: std.establishmentDivision,
      packageSize: std.packageSize,
      packageUnit: std.packageUnit,
      source: std.source,
      confirmedByUser: std.confirmedByUser !== false,
    }));

  const compactDocHashes = (params.existingDocumentHashes || [])
    .filter((d) => Boolean(d.fileHash))
    .slice(0, 500)
    .map((d) => ({
      id: d.id,
      fileName: d.fileName,
      fileHash: d.fileHash,
      importedAt: d.importedAt,
    }));

  return {
    files: encodedFiles,
    pastedShoppingList: params.pastedShoppingList || '',
    existingItems: compactExistingItems,
    existingPrices: compactExistingPrices,
    establishmentPreferences: compactPreferences,
    productStandardizations: compactStandardizations,
    existingDocumentHashes: compactDocHashes,
    forceReprocessHashes: (params.forceReprocessHashes || []).slice(0, 30),
  };
}

export async function extractDocumentsBatchViaApi(params: {
  files: File[];
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  existingDocumentHashes?: ClientExistingDocumentHashRef[];
  forceReprocessHashes?: string[];
}): Promise<SmartImportBatchResult> {
  assertCanWriteData('Processar documentos financeiros');

  const body = await buildSmartImportRequestBody(params);
  const headers = await getAuthHeaders();
  const res = await fetch('/api/smart-import/extract', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    result?: SmartImportBatchResult;
  };

  if (!res.ok || !payload.result) {
    throw new Error(
      payload.error || `Falha ao processar documentos (HTTP ${res.status}).`
    );
  }

  return payload.result;
}

export async function enqueueSmartImportJobViaApi(params: {
  files: File[];
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  existingDocumentHashes?: ClientExistingDocumentHashRef[];
  forceReprocessHashes?: string[];
}): Promise<SmartImportJobSnapshot> {
  assertCanWriteData('Enviar documentos para fila de processamento');

  const body = await buildSmartImportRequestBody(params);
  const headers = await getAuthHeaders();
  const res = await fetch('/api/smart-import/jobs', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    job?: SmartImportJobSnapshot;
  };

  if (!res.ok || !payload.job) {
    throw new Error(
      payload.error || `Não foi possível iniciar o processamento dos documentos (HTTP ${res.status}).`
    );
  }

  return payload.job;
}

export async function getSmartImportJobStatusViaApi(
  jobId: string
): Promise<SmartImportJobSnapshot> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/smart-import/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    headers,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    job?: SmartImportJobSnapshot;
  };

  if (!res.ok || !payload.job) {
    throw new Error(
      payload.error || `Não foi possível consultar o andamento do processamento (HTTP ${res.status}).`
    );
  }

  return payload.job;
}

export async function retrySmartImportJobViaApi(
  jobId: string
): Promise<SmartImportJobSnapshot> {
  assertCanWriteData('Reprocessar lote de importação');
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/smart-import/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST',
    headers,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    job?: SmartImportJobSnapshot;
  };

  if (!res.ok || !payload.job) {
    throw new Error(
      payload.error || `Não foi possível reprocessar o lote (HTTP ${res.status}).`
    );
  }

  return payload.job;
}

export async function requestAiExpenseCategorySuggestions(
  expenses: Array<{ id: string; description: string; amount: number | null; institution?: string }>
): Promise<ExpenseCategorySuggestionResult[]> {
  assertCanWriteData('Classificar categorias de despesas por regras');
  if (expenses.length === 0) return [];

  const headers = await getAuthHeaders();
  const res = await fetch('/api/smart-import/suggest-categories', {
    method: 'POST',
    headers,
    body: JSON.stringify({ expenses: expenses.slice(0, 60) }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    suggestions?: ExpenseCategorySuggestionResult[];
  };

  if (!res.ok) {
    throw new Error(
      payload.error || `Não foi possível classificar categorias por regras (HTTP ${res.status}).`
    );
  }

  return Array.isArray(payload.suggestions) ? payload.suggestions : [];
}

export async function classifyEstablishmentsViaApi(params: {
  items: Array<{
    id: string;
    description?: string;
    establishment?: string;
    cnpj?: string;
    amount?: number | null;
  }>;
  preferences?: EstablishmentPreferenceRecord[];
}): Promise<EstablishmentClassificationResult[]> {
  assertCanWriteData('Classificar estabelecimentos automaticamente');
  if (params.items.length === 0) return [];

  const headers = await getAuthHeaders();
  const res = await fetch('/api/smart-import/classify-establishments', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      items: params.items.slice(0, 60),
      preferences: (params.preferences || []).slice(0, 300),
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    classifications?: EstablishmentClassificationResult[];
  };

  if (!res.ok) {
    throw new Error(
      payload.error || `Não foi possível classificar os estabelecimentos (HTTP ${res.status}).`
    );
  }

  return Array.isArray(payload.classifications) ? payload.classifications : [];
}
