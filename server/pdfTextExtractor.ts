export interface LocalPdfTextExtractionResult {
  text: string;
  pageCount: number;
  hasSelectableText: boolean;
  charCount: number;
  error?: string;
}

const MAX_EXTRACTION_MS = 8_000;
const MIN_SELECTABLE_TEXT_CHARS = 50;

function reconstructLinesFromItems(
  pages: Array<Array<{ str: string; x: number; y: number; hasEOL: boolean }>>
): string {
  const pageTexts: string[] = [];

  for (const items of pages) {
    if (!items || items.length === 0) continue;

    // Agrupa itens na mesma linha visual (coordenada Y próxima em pontos PDF, origem inferior esquerda)
    const rows: Array<{ y: number; cells: Array<{ x: number; str: string }> }> = [];

    for (const item of items) {
      const text = String(item.str || '').trim();
      if (!text) continue;

      let targetRow = rows.find((r) => Math.abs(r.y - item.y) <= 2.8);
      if (!targetRow) {
        targetRow = { y: item.y, cells: [] };
        rows.push(targetRow);
      }
      targetRow.cells.push({ x: item.x, str: text });
    }

    // Ordena de cima para baixo (Y maior primeiro no espaço de coordenadas PDF)
    rows.sort((a, b) => b.y - a.y);

    const lines = rows.map((row) => {
      row.cells.sort((a, b) => a.x - b.x);
      return row.cells
        .map((c) => c.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    });

    pageTexts.push(lines.filter(Boolean).join('\n'));
  }

  return pageTexts.filter(Boolean).join('\n').trim();
}

/**
 * Extrai texto nativo selecionável de PDFs localmente (custo R$ 0), preservando linhas
 * de extratos bancários com base nas coordenadas (x, y) dos itens de texto.
 *
 * Carrega `unpdf` sob demanda para manter cold starts leves em rotas não relacionadas (ex.: assinaturas).
 * Nunca lança erro fatal: em PDFs escaneados, corrompidos ou protegidos, retorna
 * `hasSelectableText: false` para que o pipeline faça fallback automático para OCR convencional.
 */
export async function extractNativePdfText(
  bytes: Buffer | Uint8Array
): Promise<LocalPdfTextExtractionResult> {
  if (!bytes || bytes.byteLength < 16) {
    return {
      text: '',
      pageCount: 0,
      hasSelectableText: false,
      charCount: 0,
    };
  }

  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const runExtraction = async (): Promise<LocalPdfTextExtractionResult> => {
    let text = '';
    let pageCount = 0;

    let unpdfMod: typeof import('unpdf');
    try {
      unpdfMod = await import('unpdf');
    } catch (err) {
      return {
        text: '',
        pageCount: 0,
        hasSelectableText: false,
        charCount: 0,
        error: err instanceof Error ? err.message : 'Motor de extração local de PDF indisponível.',
      };
    }

    try {
      const structured = await unpdfMod.extractTextItems(dataCopy);
      pageCount = structured.totalPages || structured.items?.length || 0;
      if (Array.isArray(structured.items) && structured.items.length > 0) {
        text = reconstructLinesFromItems(structured.items);
      }
    } catch {
      // Fallback para extractText simples abaixo
    }

    if (text.length < MIN_SELECTABLE_TEXT_CHARS) {
      try {
        const secondCopy = new Uint8Array(bytes.byteLength);
        secondCopy.set(bytes);
        const plain = await unpdfMod.extractText(secondCopy, { mergePages: false });
        pageCount = pageCount || plain.totalPages || 0;
        const joined = Array.isArray(plain.text)
          ? plain.text.join('\n').trim()
          : String(plain.text || '').trim();
        if (joined.length > text.length) {
          text = joined;
        }
      } catch (err) {
        return {
          text: '',
          pageCount,
          hasSelectableText: false,
          charCount: 0,
          error: err instanceof Error ? err.message : 'Falha na extração local de texto do PDF.',
        };
      }
    }

    const meaningfulChars = text.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length;
    const hasSelectableText =
      text.length >= MIN_SELECTABLE_TEXT_CHARS && meaningfulChars >= 35;

    return {
      text,
      pageCount,
      hasSelectableText,
      charCount: text.length,
    };
  };

  try {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<LocalPdfTextExtractionResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          text: '',
          pageCount: 0,
          hasSelectableText: false,
          charCount: 0,
          error: 'Tempo limite atingido na extração local de texto do PDF.',
        });
      }, MAX_EXTRACTION_MS);
    });

    const result = await Promise.race([runExtraction(), timeoutPromise]);
    if (timer) clearTimeout(timer);
    return result;
  } catch (err) {
    return {
      text: '',
      pageCount: 0,
      hasSelectableText: false,
      charCount: 0,
      error: err instanceof Error ? err.message : 'Erro inesperado ao ler texto local do PDF.',
    };
  }
}
