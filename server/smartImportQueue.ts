import crypto from 'node:crypto';
import type {
  BasketItem,
  EstablishmentPreferenceRecord,
  PriceRecord,
  ProductStandardizationRecord,
  SmartImportBatchResult,
  SmartImportJobFileProgress,
  SmartImportJobSnapshot,
  SmartImportProcessingStatus,
} from '../src/types/index.js';
import {
  type ExistingDocumentHashRef,
  type SmartImportFileInput,
  processSmartImportBatch,
} from './smartImportService.js';
import type { ConventionalOcrProvider } from './conventionalOcrService.js';
import type { LocalPdfTextExtractionResult } from './pdfTextExtractor.js';

export interface SmartImportJobPayload {
  files: SmartImportFileInput[];
  pastedShoppingList?: string;
  existingItems?: BasketItem[];
  existingPrices?: PriceRecord[];
  establishmentPreferences?: EstablishmentPreferenceRecord[];
  productStandardizations?: ProductStandardizationRecord[];
  existingDocumentHashes?: ExistingDocumentHashRef[];
  forceReprocessHashes?: string[];
}

export interface SmartImportQueueOptions {
  maxConcurrentGlobal?: number;
  maxActivePerUser?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  jobTtlMs?: number;
  maxStoredJobs?: number;
  ocrProvider?: ConventionalOcrProvider;
  pdfTextExtractor?: (bytes: Buffer | Uint8Array) => Promise<LocalPdfTextExtractionResult>;
  fetchImpl?: typeof fetch;
}

interface InternalJobRecord {
  snapshot: SmartImportJobSnapshot;
  userId: string;
  payload: SmartImportJobPayload;
  completedAtMs?: number;
}

const TRANSIENT_ERROR_PATTERN =
  /\b(429|500|502|503|504|timeout|timed out|etimedout|econnreset|unavailable|rate limit|temporarily|network|fetch failed)\b/i;

function isTransientErrorMessage(message: string): boolean {
  return TRANSIENT_ERROR_PATTERN.test(message);
}

/**
 * Gerenciador assíncrono em segundo plano para importações de documentos financeiros:
 * - Fila não bloqueante com limite de concorrência por usuário e global;
 * - Isolamento estrito por `userId` (owner-only em consultas e reprocessamento);
 * - Retentativa automática com backoff exponencial em falhas transitórias;
 * - Limpeza automática por TTL (30 min após conclusão) sem reter dados brutos indefinidamente.
 */
export class SmartImportJobManager {
  private readonly jobs = new Map<string, InternalJobRecord>();
  private readonly pendingQueue: string[] = [];
  private activeGlobalCount = 0;

  private readonly maxConcurrentGlobal: number;
  private readonly maxActivePerUser: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly jobTtlMs: number;
  private readonly maxStoredJobs: number;
  private readonly options: SmartImportQueueOptions;

  constructor(options: SmartImportQueueOptions = {}) {
    this.options = options;
    this.maxConcurrentGlobal = options.maxConcurrentGlobal ?? 6;
    this.maxActivePerUser = options.maxActivePerUser ?? 2;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 450;
    this.jobTtlMs = options.jobTtlMs ?? 30 * 60 * 1000;
    this.maxStoredJobs = options.maxStoredJobs ?? 200;
  }

  private pruneExpiredJobs(): void {
    const now = Date.now();
    for (const [id, rec] of this.jobs.entries()) {
      if (rec.completedAtMs && now - rec.completedAtMs > this.jobTtlMs) {
        this.jobs.delete(id);
      }
    }
    if (this.jobs.size > this.maxStoredJobs) {
      const finishedIds = Array.from(this.jobs.entries())
        .filter(([, rec]) => Boolean(rec.completedAtMs))
        .sort((a, b) => (a[1].completedAtMs || 0) - (b[1].completedAtMs || 0))
        .map(([id]) => id);
      while (this.jobs.size > this.maxStoredJobs && finishedIds.length > 0) {
        const oldest = finishedIds.shift();
        if (oldest) this.jobs.delete(oldest);
      }
    }
  }

  private countActiveJobsForUser(userId: string): number {
    let count = 0;
    for (const rec of this.jobs.values()) {
      if (
        rec.userId === userId &&
        (rec.snapshot.status === 'aguardando' || rec.snapshot.status === 'processando')
      ) {
        count += 1;
      }
    }
    return count;
  }

  enqueue(
    userId: string,
    payload: SmartImportJobPayload
  ): { ok: true; snapshot: SmartImportJobSnapshot } | { ok: false; status: number; code: string; error: string } {
    this.pruneExpiredJobs();

    const activeForUser = this.countActiveJobsForUser(userId);
    if (activeForUser >= this.maxActivePerUser) {
      return {
        ok: false,
        status: 429,
        code: 'USER_IMPORT_QUEUE_FULL',
        error: `Você já possui ${activeForUser} importações em processamento. Aguarde a conclusão antes de enviar novo lote.`,
      };
    }

    const nowIso = new Date().toISOString();
    const jobId = `job_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const files: SmartImportJobFileProgress[] = payload.files.map((f, idx) => ({
      index: idx,
      fileName: String(f.fileName || `documento_${idx + 1}`).slice(0, 160),
      sizeBytes: Math.floor((String(f.base64Content || '').length * 3) / 4),
      status: 'aguardando',
    }));

    const snapshot: SmartImportJobSnapshot = {
      jobId,
      status: 'aguardando',
      totalFiles: payload.files.length + (payload.pastedShoppingList?.trim() ? 1 : 0),
      processedFiles: 0,
      files,
      attempts: 0,
      maxAttempts: this.maxRetries + 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.jobs.set(jobId, {
      snapshot,
      userId,
      payload,
    });
    this.pendingQueue.push(jobId);
    this.scheduleDrain();

    return { ok: true, snapshot: this.cloneSnapshot(snapshot) };
  }

  getJob(
    jobId: string,
    userId: string
  ): { ok: true; snapshot: SmartImportJobSnapshot } | { ok: false; status: number; code: string; error: string } {
    this.pruneExpiredJobs();
    const rec = this.jobs.get(jobId);
    if (!rec) {
      return {
        ok: false,
        status: 404,
        code: 'JOB_NOT_FOUND',
        error: 'Lote de processamento não encontrado ou já expirado.',
      };
    }
    if (rec.userId !== userId) {
      return {
        ok: false,
        status: 403,
        code: 'JOB_FORBIDDEN',
        error: 'Você não tem permissão para acessar este lote de importação.',
      };
    }
    return { ok: true, snapshot: this.cloneSnapshot(rec.snapshot) };
  }

  retryJob(
    jobId: string,
    userId: string
  ): { ok: true; snapshot: SmartImportJobSnapshot } | { ok: false; status: number; code: string; error: string } {
    this.pruneExpiredJobs();
    const rec = this.jobs.get(jobId);
    if (!rec) {
      return {
        ok: false,
        status: 404,
        code: 'JOB_NOT_FOUND',
        error: 'Lote de processamento não encontrado ou já expirado.',
      };
    }
    if (rec.userId !== userId) {
      return {
        ok: false,
        status: 403,
        code: 'JOB_FORBIDDEN',
        error: 'Você não tem permissão para reprocessar este lote.',
      };
    }
    if (rec.snapshot.status === 'aguardando' || rec.snapshot.status === 'processando') {
      return { ok: true, snapshot: this.cloneSnapshot(rec.snapshot) };
    }

    const nowIso = new Date().toISOString();
    rec.completedAtMs = undefined;
    rec.snapshot = {
      ...rec.snapshot,
      status: 'aguardando',
      processedFiles: 0,
      errorMessage: undefined,
      finishedAt: undefined,
      result: undefined,
      files: rec.snapshot.files.map((fp) => ({
        ...fp,
        status: 'aguardando',
        message: undefined,
        errorMessage: undefined,
      })),
      attempts: 0,
      updatedAt: nowIso,
    };

    this.pendingQueue.push(jobId);
    this.scheduleDrain();

    return { ok: true, snapshot: this.cloneSnapshot(rec.snapshot) };
  }

  private cloneSnapshot(snapshot: SmartImportJobSnapshot): SmartImportJobSnapshot {
    return {
      ...snapshot,
      files: snapshot.files.map((f) => ({ ...f })),
    };
  }

  private scheduleDrain(): void {
    setImmediate(() => {
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (this.activeGlobalCount < this.maxConcurrentGlobal && this.pendingQueue.length > 0) {
      const nextJobId = this.pendingQueue.shift();
      if (!nextJobId) break;
      const rec = this.jobs.get(nextJobId);
      if (!rec) continue;
      this.activeGlobalCount += 1;
      void this.executeJob(rec).finally(() => {
        this.activeGlobalCount = Math.max(0, this.activeGlobalCount - 1);
        this.drainQueue();
      });
    }
  }

  private async executeJob(rec: InternalJobRecord): Promise<void> {
    const maxAttempts = Math.max(1, rec.snapshot.maxAttempts);
    let lastError = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      rec.snapshot.status = 'processando';
      rec.snapshot.attempts = attempt;
      rec.snapshot.updatedAt = new Date().toISOString();

      try {
        const result: SmartImportBatchResult = await processSmartImportBatch({
          files: rec.payload.files,
          pastedShoppingList: rec.payload.pastedShoppingList,
          existingItems: rec.payload.existingItems,
          existingPrices: rec.payload.existingPrices,
          establishmentPreferences: rec.payload.establishmentPreferences,
          productStandardizations: rec.payload.productStandardizations,
          existingDocumentHashes: rec.payload.existingDocumentHashes,
          forceReprocessHashes: rec.payload.forceReprocessHashes,
          ocrProvider: this.options.ocrProvider,
          pdfTextExtractor: this.options.pdfTextExtractor,
          fetchImpl: this.options.fetchImpl,
          onFileProgress: (ev) => {
            const target = rec.snapshot.files[ev.index];
            if (target) {
              target.status = ev.status;
              if (ev.processingMethod) target.processingMethod = ev.processingMethod;
              if (ev.errorMessage) {
                target.errorMessage = ev.errorMessage;
                target.message = ev.errorMessage;
              }
            }
            const doneCount = rec.snapshot.files.filter(
              (fp) =>
                fp.status === 'concluido' || fp.status === 'revisao' || fp.status === 'falha'
            ).length;
            rec.snapshot.processedFiles = doneCount;
            rec.snapshot.updatedAt = new Date().toISOString();
          },
        });

        // Verifica se TODOS os arquivos falharam por erro transitório de OCR/rede -> aciona retentativa automática
        const allFailedTransient =
          result.documents.length > 0 &&
          result.documents.every(
            (d) =>
              d.status === 'erro' &&
              Boolean(d.errorMessage) &&
              isTransientErrorMessage(d.errorMessage || '')
          );

        if (allFailedTransient && attempt < maxAttempts) {
          lastError = result.documents[0]?.errorMessage || 'Falha temporária na leitura.';
          await this.sleep(this.retryBaseDelayMs * Math.pow(2, attempt - 1));
          continue;
        }

        const anyFailure = result.documents.some((d) => d.status === 'erro');
        const allFailed = result.documents.length > 0 && result.documents.every((d) => d.status === 'erro');
        const anyReview = result.documents.some(
          (d) => d.processingStatus === 'revisao' || d.hasTotalDivergence
        );

        let finalStatus: SmartImportProcessingStatus = 'concluido';
        if (allFailed) {
          finalStatus = 'falha';
        } else if (anyFailure || anyReview) {
          finalStatus = 'revisao';
        }

        const finishedIso = new Date().toISOString();
        rec.snapshot.status = finalStatus;
        rec.snapshot.processedFiles = rec.snapshot.totalFiles;
        rec.snapshot.result = result;
        rec.snapshot.errorMessage = allFailed
          ? result.documents[0]?.errorMessage || 'Falha ao processar os documentos.'
          : undefined;
        rec.snapshot.updatedAt = finishedIso;
        rec.snapshot.finishedAt = finishedIso;
        rec.completedAtMs = Date.now();
        return;
      } catch (err) {
        lastError =
          err instanceof Error && err.message
            ? err.message.slice(0, 240)
            : 'Erro inesperado ao processar o lote de documentos.';
        if (attempt < maxAttempts && isTransientErrorMessage(lastError)) {
          await this.sleep(this.retryBaseDelayMs * Math.pow(2, attempt - 1));
          continue;
        }
        break;
      }
    }

    rec.snapshot.status = 'falha';
    rec.snapshot.errorMessage = lastError || 'Não foi possível concluir o processamento do lote.';
    rec.snapshot.updatedAt = new Date().toISOString();
    rec.completedAtMs = Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
