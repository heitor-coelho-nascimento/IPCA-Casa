/**
 * IPCA-Minha Casa — Serviço de OCR Óptico Convencional (100% Sem IA Generativa / Sem LLMs)
 *
 * Arquitetura em camadas previsível e econômica:
 * 1) Padrão gratuito (R$ 0/página): Tesseract.js local (idioma português 'por') com fila de concorrência
 *    e timeout estrito no servidor para imagens (JPG, PNG, WEBP).
 * 2) Opcional configurável: Google Cloud Vision OCR (`DOCUMENT_TEXT_DETECTION`, 1.000 págs/mês grátis)
 *    ativado exclusivamente quando `GOOGLE_CLOUD_VISION_API_KEY` estiver definida no ambiente do servidor,
 *    com trava mensal de segurança e fallback automático para Tesseract.js em imagens.
 *
 * IMPORTANTE: Reconhecimento óptico de caracteres (OCR) extrai apenas texto bruto — toda a estruturação
 * de campos fiscais, preços e validações matemáticas ocorre deterministicamente via código tradicional.
 */

import os from 'node:os';
import {
  type PdfEmbeddedImagesResult,
  extractEmbeddedImagesFromPdf,
} from './pdfTextExtractor.js';

export type ConventionalOcrEngine = 'tesseract_local' | 'google_cloud_vision';

export interface ConventionalOcrResult {
  text: string;
  confidence: number | null; // 0..100 quando disponível
  engine: ConventionalOcrEngine;
  processingMethod: 'ocr_local' | 'ocr_vision';
  estimatedCostBrl: number;
  warnings: string[];
  pagesTotal?: number;
  pagesProcessed?: number;
  failedPages?: number[];
  truncated?: boolean;
}

export interface ConventionalOcrProvider {
  extractText(params: {
    bytes: Buffer;
    mimeType: string;
    fileName: string;
    knownPageCount?: number;
  }): Promise<ConventionalOcrResult>;
}

const GOOGLE_VISION_IMAGES_ENDPOINT = 'https://vision.googleapis.com/v1/images:annotate';
const GOOGLE_VISION_FILES_ENDPOINT = 'https://vision.googleapis.com/v1/files:annotate';
const OCR_TIMEOUT_MS = 25_000;
const VISION_TIMEOUT_MS = 18_000;
const MAX_VISION_PDF_PAGES = 25;
const MAX_LOCAL_PDF_OCR_PAGES = 30;
const MAX_LOCAL_PDF_OCR_IMAGES = 40;

// Custo estimado após cota gratuita de 1.000 páginas/mês (US$ 1.50 / 1.000 páginas ≈ R$ 0,0087/pág)
const VISION_ESTIMATED_COST_OVER_FREE_TIER_BRL = 0.0087;

// Contador mensal em memória para respeitar o teto gratuito configurável do Google Cloud Vision
let visionCounterMonthKey = '';
let visionPagesUsedThisMonth = 0;

export function resetVisionMonthlyUsageCounter(): void {
  visionCounterMonthKey = '';
  visionPagesUsedThisMonth = 0;
}

export function getVisionMonthlyUsageSnapshot(): { monthKey: string; pagesUsed: number } {
  const currentMonth = new Date().toISOString().slice(0, 7);
  if (visionCounterMonthKey !== currentMonth) {
    visionCounterMonthKey = currentMonth;
    visionPagesUsedThisMonth = 0;
  }
  return { monthKey: visionCounterMonthKey, pagesUsed: visionPagesUsedThisMonth };
}

function consumeVisionQuota(maxFreeMonthlyPages: number): { allowed: boolean; withinFreeTier: boolean } {
  const snap = getVisionMonthlyUsageSnapshot();
  if (maxFreeMonthlyPages > 0 && snap.pagesUsed >= maxFreeMonthlyPages) {
    return { allowed: false, withinFreeTier: false };
  }
  visionPagesUsedThisMonth += 1;
  return { allowed: true, withinFreeTier: visionPagesUsedThisMonth <= 1000 };
}

/**
 * Executa OCR óptico convencional via Google Cloud Vision API (`DOCUMENT_TEXT_DETECTION`).
 * Endpoint HTTPS fixo oficial (proteção contra SSRF) e chave restrita ao backend.
 * Para PDFs multipáginas, lê blocos sequenciais de 5 páginas até cobrir todo o documento (limite 25 págs).
 */
export async function extractTextWithGoogleCloudVision(params: {
  bytes: Buffer;
  mimeType: string;
  apiKey: string;
  knownPageCount?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  text: string;
  confidence: number | null;
  pagesProcessed: number;
  pagesTotal: number;
  truncated: boolean;
}> {
  const apiKey = String(params.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('GOOGLE_CLOUD_VISION_API_KEY não configurada.');
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? VISION_TIMEOUT_MS;
  const base64Content = params.bytes.toString('base64');
  const isPdf = params.mimeType === 'application/pdf';

  if (isPdf) {
    const targetTotal =
      typeof params.knownPageCount === 'number' && params.knownPageCount > 0
        ? params.knownPageCount
        : MAX_VISION_PDF_PAGES;
    const pagesToRequest = Math.min(targetTotal, MAX_VISION_PDF_PAGES);
    const pageTexts: Array<{ page: number; text: string }> = [];
    let reportedTotalPages =
      typeof params.knownPageCount === 'number' && params.knownPageCount > 0
        ? params.knownPageCount
        : 0;

    for (let start = 1; start <= pagesToRequest; start += 5) {
      const end = Math.min(start + 4, pagesToRequest);
      const batchPages: number[] = [];
      for (let p = start; p <= end; p++) batchPages.push(p);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(
          `${GOOGLE_VISION_FILES_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requests: [
                {
                  inputConfig: {
                    content: base64Content,
                    mimeType: 'application/pdf',
                  },
                  features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
                  imageContext: { languageHints: ['pt'] },
                  pages: batchPages,
                },
              ],
            }),
            signal: controller.signal,
          }
        );

        if (!response.ok) {
          throw new Error(`Google Cloud Vision retornou status HTTP ${response.status}.`);
        }

        const payload = (await response.json()) as {
          responses?: Array<{
            totalPages?: number;
            responses?: Array<{
              fullTextAnnotation?: { text?: string };
              error?: { message?: string };
            }>;
            error?: { message?: string };
          }>;
        };

        const fileResp = payload.responses?.[0];
        if (fileResp?.error?.message) {
          throw new Error(fileResp.error.message);
        }
        if (typeof fileResp?.totalPages === 'number' && fileResp.totalPages > 0) {
          reportedTotalPages = fileResp.totalPages;
        }

        const pageResponses = Array.isArray(fileResp?.responses) ? fileResp!.responses : [];
        for (let idx = 0; idx < pageResponses.length; idx++) {
          const text = String(pageResponses[idx]?.fullTextAnnotation?.text || '').trim();
          if (text) {
            pageTexts.push({ page: batchPages[idx] ?? start + idx, text });
          }
        }

        // Encerra a paginação se a resposta indicar que chegamos ao final do PDF
        if (
          (reportedTotalPages > 0 && end >= reportedTotalPages) ||
          pageResponses.length < batchPages.length ||
          (typeof params.knownPageCount !== 'number' && reportedTotalPages === 0)
        ) {
          break;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    const totalPages = Math.max(reportedTotalPages, pageTexts.length, 1);
    const formatted = pageTexts
      .map((entry) =>
        totalPages > 1 ? `[[PAGE:${entry.page}/${totalPages}]]\n${entry.text}` : entry.text
      )
      .join('\n')
      .trim();

    return {
      text: formatted,
      confidence: pageTexts.length > 0 ? 90 : null,
      pagesProcessed: Math.max(1, pageTexts.length),
      pagesTotal: totalPages,
      truncated: totalPages > MAX_VISION_PDF_PAGES,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(
      `${GOOGLE_VISION_IMAGES_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              image: { content: base64Content },
              features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
              imageContext: { languageHints: ['pt'] },
            },
          ],
        }),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      throw new Error(`Google Cloud Vision retornou status HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as {
      responses?: Array<{
        fullTextAnnotation?: { text?: string };
        textAnnotations?: Array<{ description?: string }>;
        error?: { message?: string };
      }>;
    };

    const imgResp = payload.responses?.[0];
    if (imgResp?.error?.message) {
      throw new Error(imgResp.error.message);
    }

    const fullText = String(
      imgResp?.fullTextAnnotation?.text || imgResp?.textAnnotations?.[0]?.description || ''
    ).trim();

    return {
      text: fullText,
      confidence: fullText.length > 0 ? 92 : null,
      pagesProcessed: 1,
      pagesTotal: 1,
      truncated: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Fila serializada para o worker local do Tesseract.js evitando picos simultâneos de RAM/CPU
let tesseractQueue: Promise<unknown> = Promise.resolve();
let cachedTesseractWorker: {
  recognize: (image: Buffer) => Promise<{ data?: { text?: string; confidence?: number } }>;
  terminate: () => Promise<unknown>;
} | null = null;

async function getSharedTesseractWorker() {
  if (cachedTesseractWorker) return cachedTesseractWorker;
  const tesseractMod = await import('tesseract.js');
  const createWorker =
    tesseractMod.createWorker ||
    (tesseractMod.default as { createWorker?: typeof tesseractMod.createWorker } | undefined)
      ?.createWorker;
  if (typeof createWorker !== 'function') {
    throw new Error('Motor Tesseract.js indisponível neste ambiente.');
  }
  const worker = await createWorker('por', 1, {
    cachePath: os.tmpdir(),
    errorHandler: () => {
      // Impede crash não tratado da thread do worker ao receber imagem corrompida/truncada
    },
  });
  cachedTesseractWorker = worker;
  return worker;
}

export async function terminateSharedTesseractWorker(): Promise<void> {
  if (!cachedTesseractWorker) return;
  const w = cachedTesseractWorker;
  cachedTesseractWorker = null;
  try {
    await w.terminate();
  } catch {
    // ignora erro de encerramento
  }
}

async function recognizeImageBufferWithTesseract(
  imageBytes: Buffer,
  timeoutMs: number
): Promise<{ text: string; confidence: number | null }> {
  const task = tesseractQueue.then(async () => {
    const worker = await getSharedTesseractWorker();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        worker.recognize(imageBytes),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Tempo limite atingido no OCR local (Tesseract.js).')),
            timeoutMs
          );
        }),
      ]);
      const text = String(result?.data?.text || '').trim();
      const conf =
        typeof result?.data?.confidence === 'number' && Number.isFinite(result.data.confidence)
          ? Math.round(result.data.confidence)
          : null;
      return { text, confidence: conf };
    } finally {
      if (timer) clearTimeout(timer);
    }
  });

  // Mantém a fila saudável mesmo se uma tarefa falhar
  tesseractQueue = task.catch(() => undefined);
  return task;
}

/**
 * Executa OCR local gratuito via Tesseract.js (idioma português 'por') sobre buffers de imagem
 * e também sobre PDFs escaneados multipáginas (extraindo automaticamente as páginas em imagem via `unpdf`).
 * Custo operacional marginal: R$ 0,00 por documento (sem chamadas a APIs externas ou LLMs).
 */
export async function extractTextWithTesseractLocal(params: {
  bytes: Buffer;
  mimeType: string;
  timeoutMs?: number;
  pdfImageExtractor?: (
    bytes: Buffer | Uint8Array,
    options?: { maxPages?: number; maxImages?: number }
  ) => Promise<PdfEmbeddedImagesResult>;
  imageRecognizer?: (
    imageBytes: Buffer,
    timeoutMs: number
  ) => Promise<{ text: string; confidence: number | null }>;
}): Promise<{
  text: string;
  confidence: number | null;
  pagesTotal?: number;
  pagesProcessed?: number;
  failedPages?: number[];
  truncated?: boolean;
}> {
  const timeoutMs = params.timeoutMs ?? OCR_TIMEOUT_MS;
  const recognizeImage = params.imageRecognizer ?? recognizeImageBufferWithTesseract;

  if (params.mimeType === 'application/pdf') {
    const imageExtractor = params.pdfImageExtractor ?? extractEmbeddedImagesFromPdf;
    const extracted = await imageExtractor(params.bytes, {
      maxPages: MAX_LOCAL_PDF_OCR_PAGES,
      maxImages: MAX_LOCAL_PDF_OCR_IMAGES,
    });

    if (extracted.images.length === 0) {
      throw new Error(
        'Não foi possível ler texto neste PDF (arquivo protegido por senha, corrompido ou desenhado sem imagem escaneada legível). Tente enviar o PDF original sem senha, o arquivo XML NF-e ou uma foto nítida (JPG/PNG) do documento.'
      );
    }

    const totalPages = Math.max(
      extracted.pageCount || 0,
      ...extracted.images.map((i) => i.pageNumber),
      1
    );
    const pageTextMap = new Map<number, string[]>();
    const confidences: number[] = [];
    const failedPagesSet = new Set<number>();

    for (const img of extracted.images) {
      try {
        const res = await recognizeImage(img.pngBuffer, timeoutMs);
        if (res.text.trim()) {
          const list = pageTextMap.get(img.pageNumber) || [];
          list.push(res.text.trim());
          pageTextMap.set(img.pageNumber, list);
        } else {
          failedPagesSet.add(img.pageNumber);
        }
        if (res.confidence !== null) {
          confidences.push(res.confidence);
        }
      } catch {
        failedPagesSet.add(img.pageNumber);
      }
    }

    const orderedPages = Array.from(pageTextMap.keys()).sort((a, b) => a - b);
    const mergedText = orderedPages
      .map((pageNum) => {
        const body = (pageTextMap.get(pageNum) || []).join('\n').trim();
        if (!body) return '';
        return totalPages > 1 ? `[[PAGE:${pageNum}/${totalPages}]]\n${body}` : body;
      })
      .filter(Boolean)
      .join('\n')
      .trim();

    if (!mergedText) {
      throw new Error(
        'O PDF escaneado não apresentou texto legível após o OCR local. Tente enviar uma foto mais nítida (JPG/PNG), o PDF digital original ou o arquivo XML NF-e.'
      );
    }

    // Se uma página teve pelo menos uma imagem legível, remove de failedPagesSet
    for (const okPage of orderedPages) {
      failedPagesSet.delete(okPage);
    }

    const avgConfidence =
      confidences.length > 0
        ? Math.round(confidences.reduce((sum, c) => sum + c, 0) / confidences.length)
        : null;

    return {
      text: mergedText,
      confidence: avgConfidence,
      pagesTotal: totalPages,
      pagesProcessed: orderedPages.length,
      failedPages: Array.from(failedPagesSet).sort((a, b) => a - b),
      truncated: Boolean(extracted.truncated),
    };
  }

  const single = await recognizeImage(params.bytes, timeoutMs);
  return {
    ...single,
    pagesTotal: 1,
    pagesProcessed: single.text.trim() ? 1 : 0,
    failedPages: single.text.trim() ? [] : [1],
    truncated: false,
  };
}

/**
 * Cria o provedor padrão de OCR convencional (100% sem IA generativa):
 * - Se `OCR_PROVIDER=vision` ou (`GOOGLE_CLOUD_VISION_API_KEY` configurada e `OCR_PROVIDER !== 'tesseract'`),
 *   usa Google Cloud Vision `DOCUMENT_TEXT_DETECTION` respeitando o limite mensal configurável
 *   (`GOOGLE_CLOUD_VISION_MONTHLY_LIMIT`, padrão 950 páginas dentro da cota gratuita de 1.000/mês)
 *   com fallback automático para Tesseract.js local (inclusive em PDFs escaneados).
 * - Caso contrário, usa 100% Tesseract.js local gratuito (R$ 0/página).
 */
export function createConventionalOcrProvider(options?: {
  visionApiKey?: string;
  ocrProviderMode?: string;
  visionMonthlyLimit?: number;
  fetchImpl?: typeof fetch;
  tesseractRunner?: typeof extractTextWithTesseractLocal;
  pdfImageExtractor?: (
    bytes: Buffer | Uint8Array,
    options?: { maxPages?: number; maxImages?: number }
  ) => Promise<PdfEmbeddedImagesResult>;
}): ConventionalOcrProvider {
  const visionApiKey = String(
    options?.visionApiKey ?? process.env.GOOGLE_CLOUD_VISION_API_KEY ?? ''
  ).trim();
  const mode = String(options?.ocrProviderMode ?? process.env.OCR_PROVIDER ?? 'auto')
    .trim()
    .toLowerCase();
  const envLimit = Number(process.env.GOOGLE_CLOUD_VISION_MONTHLY_LIMIT ?? '950');
  const visionMonthlyLimit =
    options?.visionMonthlyLimit ??
    (Number.isFinite(envLimit) && envLimit >= 0 ? Math.floor(envLimit) : 950);
  const fetchImpl = options?.fetchImpl ?? fetch;
  const tesseractRunner = options?.tesseractRunner ?? extractTextWithTesseractLocal;
  const pdfImageExtractor = options?.pdfImageExtractor;

  return {
    async extractText({ bytes, mimeType, knownPageCount }) {
      const warnings: string[] = [];
      const shouldTryVision =
        Boolean(visionApiKey) &&
        mode !== 'tesseract' &&
        (mode === 'vision' || mode === 'auto' || mimeType === 'application/pdf');

      if (shouldTryVision) {
        const quota = consumeVisionQuota(visionMonthlyLimit);
        if (quota.allowed) {
          try {
            const visionRes = await extractTextWithGoogleCloudVision({
              bytes,
              mimeType,
              apiKey: visionApiKey,
              knownPageCount,
              fetchImpl,
            });
            if (visionRes.truncated) {
              warnings.push(
                `O PDF possui ${visionRes.pagesTotal} páginas e o OCR em nuvem leu até ${visionRes.pagesProcessed} páginas. Revise se faltam lançamentos.`
              );
            }
            return {
              text: visionRes.text,
              confidence: visionRes.confidence,
              engine: 'google_cloud_vision',
              processingMethod: 'ocr_vision',
              estimatedCostBrl: quota.withinFreeTier
                ? 0
                : Math.round(
                    visionRes.pagesProcessed * VISION_ESTIMATED_COST_OVER_FREE_TIER_BRL * 10000
                  ) / 10000,
              warnings,
              pagesTotal: visionRes.pagesTotal,
              pagesProcessed: visionRes.pagesProcessed,
              failedPages: [],
              truncated: visionRes.truncated,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Falha temporária no Cloud Vision OCR.';
            warnings.push(
              `Google Cloud Vision indisponível (${msg}); leitura executada localmente via Tesseract.js gratuito.`
            );
          }
        } else {
          warnings.push(
            'Limite mensal gratuito do Cloud Vision atingido; leitura executada localmente via Tesseract.js gratuito (R$ 0).'
          );
        }
      }

      const localRes = await tesseractRunner({
        bytes,
        mimeType,
        ...(pdfImageExtractor ? { pdfImageExtractor } : {}),
      });
      if (localRes.confidence !== null && localRes.confidence < 60) {
        warnings.push(
          `Qualidade óptica baixa (${localRes.confidence}% de confiança no OCR local). Revise atentamente os campos extraídos antes de confirmar.`
        );
      }
      if (localRes.failedPages && localRes.failedPages.length > 0) {
        warnings.push(
          `Não foi possível ler com clareza a(s) página(s) ${localRes.failedPages.join(', ')} no OCR local. Confira se faltam lançamentos.`
        );
      }
      if (localRes.truncated && localRes.pagesTotal) {
        warnings.push(
          `O PDF escaneado tem ${localRes.pagesTotal} páginas; foram processadas ${localRes.pagesProcessed ?? 0}. Envie o PDF digital original ou divida o arquivo para leitura completa.`
        );
      }

      return {
        text: localRes.text,
        confidence: localRes.confidence,
        engine: 'tesseract_local',
        processingMethod: 'ocr_local',
        estimatedCostBrl: 0,
        warnings,
        pagesTotal: localRes.pagesTotal,
        pagesProcessed: localRes.pagesProcessed,
        failedPages: localRes.failedPages,
        truncated: localRes.truncated,
      };
    },
  };
}
