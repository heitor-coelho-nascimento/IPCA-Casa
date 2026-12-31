export interface LocalPdfTextExtractionResult {
  text: string;
  pageCount: number;
  pagesProcessed?: number;
  pagesText?: string[];
  hasSelectableText: boolean;
  charCount: number;
  error?: string;
}

const MAX_EXTRACTION_MS = 25_000;
const MIN_SELECTABLE_TEXT_CHARS = 50;

function reconstructPagesFromItems(
  pages: Array<Array<{ str: string; x: number; y: number; hasEOL: boolean; width?: number }>>
): { text: string; pagesText: string[] } {
  const totalPages = pages.length;
  const pagesText: string[] = [];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const items = pages[pageIdx];
    if (!items || items.length === 0) {
      pagesText.push('');
      continue;
    }

    // Agrupa itens na mesma linha visual (coordenada Y próxima em pontos PDF, origem inferior esquerda).
    // Tolerância de 3.8pt evita que valores monetários em negrito/alinhados à direita caiam em outra linha.
    const rows: Array<{
      y: number;
      cells: Array<{ x: number; width: number; str: string }>;
    }> = [];

    for (const item of items) {
      const rawStr = String(item.str || '');
      const text = rawStr.trim();
      if (!text) continue;

      let targetRow: (typeof rows)[number] | undefined;
      let bestDelta = Infinity;
      for (const r of rows) {
        const delta = Math.abs(r.y - item.y);
        if (delta <= 3.8 && delta < bestDelta) {
          bestDelta = delta;
          targetRow = r;
        }
      }

      if (!targetRow) {
        targetRow = { y: item.y, cells: [] };
        rows.push(targetRow);
      }
      const estimatedWidth =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width
          : text.length * 4.8;
      targetRow.cells.push({ x: item.x, width: estimatedWidth, str: text });
    }

    // Ordena de cima para baixo (Y maior primeiro no espaço de coordenadas PDF)
    rows.sort((a, b) => b.y - a.y);

    const lines = rows.map((row) => {
      row.cells.sort((a, b) => a.x - b.x);
      let line = '';
      let prevRight = -Infinity;
      for (const cell of row.cells) {
        if (!line) {
          line = cell.str;
        } else {
          const gap = cell.x - prevRight;
          // Preserva separação tabular entre colunas (data | descrição | débito | crédito | saldo)
          const sep = gap > 16 ? '  ' : ' ';
          line += sep + cell.str;
        }
        prevRight = Math.max(prevRight, cell.x + cell.width);
      }
      return line.replace(/[ \t]{3,}/g, '  ').trim();
    });

    pagesText.push(lines.filter(Boolean).join('\n'));
  }

  const nonEmptyPages = pagesText
    .map((pageBody, idx) => {
      if (!pageBody) return '';
      if (totalPages > 1) {
        return `[[PAGE:${idx + 1}/${totalPages}]]\n${pageBody}`;
      }
      return pageBody;
    })
    .filter(Boolean);

  return {
    text: nonEmptyPages.join('\n').trim(),
    pagesText,
  };
}

/**
 * Extrai texto nativo selecionável de PDFs localmente (custo R$ 0), preservando todas as páginas,
 * linhas e colunas de extratos bancários com base nas coordenadas (x, y) dos itens de texto.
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
      pagesProcessed: 0,
      pagesText: [],
      hasSelectableText: false,
      charCount: 0,
    };
  }

  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const runExtraction = async (): Promise<LocalPdfTextExtractionResult> => {
    let text = '';
    let pagesText: string[] = [];
    let pageCount = 0;

    let unpdfMod: typeof import('unpdf');
    try {
      unpdfMod = await import('unpdf');
    } catch (err) {
      return {
        text: '',
        pageCount: 0,
        pagesProcessed: 0,
        pagesText: [],
        hasSelectableText: false,
        charCount: 0,
        error: err instanceof Error ? err.message : 'Motor de extração local de PDF indisponível.',
      };
    }

    try {
      const structured = await unpdfMod.extractTextItems(dataCopy);
      pageCount = structured.totalPages || structured.items?.length || 0;
      if (Array.isArray(structured.items) && structured.items.length > 0) {
        const rebuilt = reconstructPagesFromItems(structured.items);
        text = rebuilt.text;
        pagesText = rebuilt.pagesText;
      }
    } catch {
      // Fallback para extractText simples abaixo
    }

    if (text.length < MIN_SELECTABLE_TEXT_CHARS) {
      try {
        const secondCopy = new Uint8Array(bytes.byteLength);
        secondCopy.set(bytes);
        const plain = await unpdfMod.extractText(secondCopy, { mergePages: false });
        pageCount = pageCount || plain.totalPages || (Array.isArray(plain.text) ? plain.text.length : 0);
        if (Array.isArray(plain.text)) {
          const total = plain.text.length;
          const cleaned = plain.text.map((p) => String(p || '').trim());
          const joined = cleaned
            .map((p, idx) => (p ? (total > 1 ? `[[PAGE:${idx + 1}/${total}]]\n${p}` : p) : ''))
            .filter(Boolean)
            .join('\n')
            .trim();
          if (joined.length > text.length) {
            text = joined;
            pagesText = cleaned;
          }
        } else {
          const joined = String(plain.text || '').trim();
          if (joined.length > text.length) {
            text = joined;
            pagesText = [joined];
          }
        }
      } catch (err) {
        return {
          text: '',
          pageCount,
          pagesProcessed: 0,
          pagesText: [],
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

    const meaningfulChars = text
      .replace(/\[\[PAGE:\d+\/\d+\]\]/g, '')
      .replace(/[^a-zA-Z0-9À-ÿ]/g, '').length;
    const hasSelectableText =
      text.length >= MIN_SELECTABLE_TEXT_CHARS && meaningfulChars >= 35;
    const pagesProcessed =
      pagesText.length > 0
        ? pagesText.filter((p) => p.trim().length > 0).length
        : hasSelectableText
          ? Math.max(1, pageCount)
          : 0;

    return {
      text,
      pageCount,
      pagesProcessed,
      pagesText,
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
          pagesProcessed: 0,
          pagesText: [],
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
      pagesProcessed: 0,
      pagesText: [],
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
  pagesProcessed?: number;
  truncated?: boolean;
  images: ExtractedPdfImage[];
  error?: string;
}

const MAX_IMAGE_EXTRACTION_MS = 30_000;
const MIN_SCAN_IMAGE_DIMENSION = 80;
const MIN_SCAN_IMAGE_AREA = 12_000;

/**
 * Extrai imagens embutidas (páginas escaneadas, fotos de cupons/notas/extratos salvas em PDF)
 * diretamente como PNG em JavaScript puro via `unpdf`, sem binários nativos e com custo R$ 0.
 * Percorre todas as páginas do PDF (até o limite seguro) para não truncar extratos extensos.
 */
export async function extractEmbeddedImagesFromPdf(
  bytes: Buffer | Uint8Array,
  options?: { maxPages?: number; maxImages?: number }
): Promise<PdfEmbeddedImagesResult> {
  if (!bytes || bytes.byteLength < 16) {
    return { pageCount: 0, pagesProcessed: 0, truncated: false, images: [] };
  }

  const maxPages = Math.max(1, Math.min(50, options?.maxPages ?? 30));
  const maxImages = Math.max(1, Math.min(60, options?.maxImages ?? 40));

  const run = async (): Promise<PdfEmbeddedImagesResult> => {
    let unpdfMod: typeof import('unpdf');
    try {
      unpdfMod = await import('unpdf');
    } catch (err) {
      return {
        pageCount: 0,
        pagesProcessed: 0,
        truncated: false,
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
      let stoppedByImageLimit = false;
      let lastInspectedPage = 0;

      for (let pageNumber = 1; pageNumber <= pagesToInspect; pageNumber++) {
        if (collected.length >= maxImages) {
          stoppedByImageLimit = true;
          break;
        }
        lastInspectedPage = pageNumber;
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
            if (collected.length >= maxImages) {
              stoppedByImageLimit = true;
              break;
            }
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

      const truncated = totalPages > pagesToInspect || stoppedByImageLimit;

      return {
        pageCount: totalPages,
        pagesProcessed: lastInspectedPage,
        truncated,
        images: collected,
      };
    } catch (err) {
      return {
        pageCount: 0,
        pagesProcessed: 0,
        truncated: false,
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
          pagesProcessed: 0,
          truncated: true,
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
      pagesProcessed: 0,
      truncated: false,
      images: [],
      error: err instanceof Error ? err.message : 'Erro inesperado ao extrair imagens do PDF.',
    };
  }
}
