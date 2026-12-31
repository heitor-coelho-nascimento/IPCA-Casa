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

    // Se o texto ainda estiver curto, tenta ler campos preenchidos de formulários PDF (AcroForm)
    if (text.length < MIN_SELECTABLE_TEXT_CHARS && typeof unpdfMod.extractFormFields === 'function') {
      try {
        const formCopy = new Uint8Array(bytes.byteLength);
        formCopy.set(bytes);
        const fields = await unpdfMod.extractFormFields(formCopy);
        const fieldLines = fields
          .filter((f) => typeof f.value === 'string' && f.value.trim().length > 0)
          .map((f) => `${f.name}: ${String(f.value).trim()}`);
        if (fieldLines.length > 0) {
          text = [text, ...fieldLines].filter(Boolean).join('\n').trim();
        }
      } catch {
        // Ignora falha na leitura opcional de AcroForm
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

export interface ExtractedPdfImage {
  pageNumber: number;
  width: number;
  height: number;
  pngBuffer: Buffer;
}

export interface PdfEmbeddedImagesResult {
  pageCount: number;
  images: ExtractedPdfImage[];
  error?: string;
}

const MAX_IMAGE_EXTRACTION_MS = 12_000;
const MIN_SCAN_IMAGE_DIMENSION = 80;
const MIN_SCAN_IMAGE_AREA = 12_000;

/**
 * Extrai imagens embutidas (páginas escaneadas, fotos de cupons/notas salvas em PDF)
 * diretamente como PNG em JavaScript puro via `unpdf`, sem binários nativos e com custo R$ 0.
 * Permite que o Tesseract.js local leia PDFs escaneados sem depender de APIs externas pagas.
 */
export async function extractEmbeddedImagesFromPdf(
  bytes: Buffer | Uint8Array,
  options?: { maxPages?: number; maxImages?: number }
): Promise<PdfEmbeddedImagesResult> {
  if (!bytes || bytes.byteLength < 16) {
    return { pageCount: 0, images: [] };
  }

  const maxPages = Math.max(1, Math.min(10, options?.maxPages ?? 5));
  const maxImages = Math.max(1, Math.min(12, options?.maxImages ?? 6));

  const run = async (): Promise<PdfEmbeddedImagesResult> => {
    let unpdfMod: typeof import('unpdf');
    try {
      unpdfMod = await import('unpdf');
    } catch (err) {
      return {
        pageCount: 0,
        images: [],
        error: err instanceof Error ? err.message : 'Leitor de imagens embutidas de PDF indisponível.',
      };
    }

    const dataCopy = new Uint8Array(bytes.byteLength);
    dataCopy.set(bytes);

    let pdf: Awaited<ReturnType<typeof unpdfMod.getDocumentProxy>> | null = null;
    try {
      pdf = await unpdfMod.getDocumentProxy(dataCopy);
      const totalPages = pdf.numPages || 0;
      const pagesToInspect = Math.min(totalPages, maxPages);
      const seenKeys = new Set<string>();
      const collected: ExtractedPdfImage[] = [];

      for (let pageNumber = 1; pageNumber <= pagesToInspect; pageNumber++) {
        if (collected.length >= maxImages) break;
        try {
          const pageImages = await unpdfMod.extractImages(pdf, pageNumber, { format: 'png' });
          if (!Array.isArray(pageImages) || pageImages.length === 0) continue;

          // Ordena da maior imagem (página escaneada inteira) para a menor (logotipos/ícones)
          const sorted = [...pageImages].sort(
            (a, b) => b.width * b.height - a.width * a.height
          );

          const substantial = sorted.filter(
            (img) =>
              img.width >= MIN_SCAN_IMAGE_DIMENSION &&
              img.height >= MIN_SCAN_IMAGE_DIMENSION &&
              img.width * img.height >= MIN_SCAN_IMAGE_AREA
          );
          const candidates = substantial.length > 0 ? substantial : sorted.slice(0, 1);

          for (const img of candidates) {
            if (collected.length >= maxImages) break;
            if (!img.data || img.data.byteLength < 64) continue;
            if (img.key) {
              if (seenKeys.has(img.key)) continue;
              seenKeys.add(img.key);
            }
            collected.push({
              pageNumber,
              width: img.width,
              height: img.height,
              pngBuffer: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength),
            });
          }
        } catch {
          // Segue para próxima página se uma imagem específica não puder ser decodificada
        }
      }

      return {
        pageCount: totalPages,
        images: collected,
      };
    } catch (err) {
      return {
        pageCount: 0,
        images: [],
        error: err instanceof Error ? err.message : 'Falha ao extrair imagens do PDF escaneado.',
      };
    } finally {
      const disposable = pdf as { destroy?: () => Promise<void>; cleanup?: () => Promise<void> } | null;
      if (disposable && typeof disposable.destroy === 'function') {
        await disposable.destroy().catch(() => undefined);
      } else if (disposable && typeof disposable.cleanup === 'function') {
        await disposable.cleanup().catch(() => undefined);
      }
    }
  };

  try {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<PdfEmbeddedImagesResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          pageCount: 0,
          images: [],
          error: 'Tempo limite atingido ao extrair imagens do PDF escaneado.',
        });
      }, MAX_IMAGE_EXTRACTION_MS);
    });

    const result = await Promise.race([run(), timeoutPromise]);
    if (timer) clearTimeout(timer);
    return result;
  } catch (err) {
    return {
      pageCount: 0,
      images: [],
      error: err instanceof Error ? err.message : 'Erro inesperado ao extrair imagens do PDF.',
    };
  }
}
