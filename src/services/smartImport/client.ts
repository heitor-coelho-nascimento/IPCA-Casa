import type {
  BasketItem,
  ExpenseSmartCategory,
  PriceRecord,
  SmartImportBatchResult,
  SmartImportConfidence,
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

export interface ExpenseCategorySuggestionResult {
  id: string;
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  reason: string;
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

export async function extractDocumentsBatchViaApi(params: {
  files: File[];
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
}): Promise<SmartImportBatchResult> {
  assertCanWriteData('Processar documentos financeiros');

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

  // Envia apenas identificadores e campos mínimos para reconciliação de duplicidades
  const compactExistingItems = (params.existingItems || [])
    .filter((i) => !i.isArchived)
    .slice(0, 500)
    .map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      group: i.group,
      monthlySpend: i.monthlySpend,
      currentPrice: i.currentPrice,
      currentPriceDate: i.currentPriceDate,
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

  const headers = await getAuthHeaders();
  const res = await fetch('/api/smart-import/extract', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      files: encodedFiles,
      pastedShoppingList: params.pastedShoppingList || '',
      existingItems: compactExistingItems,
      existingPrices: compactExistingPrices,
    }),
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

export async function requestAiExpenseCategorySuggestions(
  expenses: Array<{ id: string; description: string; amount: number | null; institution?: string }>
): Promise<ExpenseCategorySuggestionResult[]> {
  assertCanWriteData('Sugerir categorias de despesas com IA');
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
      payload.error || `Não foi possível obter sugestões da IA (HTTP ${res.status}).`
    );
  }

  return Array.isArray(payload.suggestions) ? payload.suggestions : [];
}
