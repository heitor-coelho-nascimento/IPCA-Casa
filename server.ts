import dotenv from 'dotenv';
dotenv.config({ path: '.env.local', override: false });
dotenv.config({ path: '.env', override: false });
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getRouteSeoMetadata,
  isCustomDomainConfigured,
  isLocalHostname,
  normalizeRoutePath,
  resolveConfiguredSiteUrl,
} from './src/config/seo.js';
import { isKnownAppRoute } from './src/config/routing.js';
import {
  getDemoEnvironment,
  getDemoProfileCards,
  isDemoProfileKey,
} from './src/config/demoEnvironments.js';
import {
  generateLlmsTxt,
  generateRobotsTxt,
  generateSitemapXml,
  injectRouteSeoHtml,
} from './src/config/seoFiles.js';
import { firebaseConfig, isFirebaseConfigured } from './src/lib/firebaseConfig.js';
import { fetchOfficialIPCAFromSidra, isValidIBGERegionCode } from './src/services/ibge.js';
import {
  ANNUAL_VS_MONTHLY_COMPARISON,
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
} from './src/config/billing.js';
import { AsaasClient, resolveAsaasConfig } from './server/asaasClient.js';
import { type BillingStore, createDefaultBillingStore } from './server/billingStore.js';
import {
  BillingService,
  type CancelSubscriptionInput,
  type CreateCheckoutOrderInput,
  type SubscribeCheckoutInput,
  mapAsaasErrorToHttp,
  resolveAnnualEarlyCancellationFeePercent,
} from './server/billingService.js';
import { TransactionalEmailService } from './server/emailService.js';
import { ensureConfiguredCoupons } from './server/couponService.js';
import {
  type ExistingDocumentHashRef,
  SMART_IMPORT_MAX_FILES_PER_BATCH,
  type SmartImportFileInput,
  processSmartImportBatch,
  suggestCategoriesByRules,
} from './server/smartImportService.js';
import { SmartImportJobManager } from './server/smartImportQueue.js';
import type { ConventionalOcrProvider } from './server/conventionalOcrService.js';
import type { LocalPdfTextExtractionResult } from './server/pdfTextExtractor.js';
import { classifyEstablishmentsHybrid } from './server/establishmentClassifierService.js';
import { isValidEstablishmentDivisionId } from './src/services/basketCatalog.js';
import type {
  BasketItem,
  EstablishmentPreferenceRecord,
  PriceRecord,
  ProductStandardizationRecord,
} from './src/types/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type FirestoreHealthStatus =
  | 'accessible'
  | 'permission_denied'
  | 'unavailable'
  | 'config_missing';

export interface HealthCheckPayload {
  status: 'ok' | 'restricted' | 'degraded';
  server: 'available';
  firebaseConfigured: boolean;
  firestoreStatus: FirestoreHealthStatus;
  checkedAt: string;
}

export interface ServerAppOptions {
  enableVite?: boolean;
  enableStaticDist?: boolean;
  checkFirestoreHealth?: () => Promise<FirestoreHealthStatus>;
  forceRefreshCooldownMs?: number;
  apiRateLimitMax?: number;
  privacyRateLimitMax?: number;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  billingStore?: BillingStore;
  asaasClient?: AsaasClient;
  emailService?: TransactionalEmailService;
  billingEnv?: NodeJS.ProcessEnv;
  staticDistDir?: string;
  tokenCacheTtlMs?: number;
  smartImportOcrProvider?: ConventionalOcrProvider;
  smartImportPdfTextExtractor?: (bytes: Buffer | Uint8Array) => Promise<LocalPdfTextExtractionResult>;
  smartImportQueueRetryDelayMs?: number;
}

interface VerifiedBearerAccount {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  lastLoginAt?: string;
}

interface VerifiedTokenCacheEntry {
  user: VerifiedBearerAccount;
  expiresAtMs: number;
}

const MAX_VERIFIED_TOKEN_CACHE_ENTRIES = 500;

function extractJwtExpirationMs(idToken: string): number | null {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as {
      exp?: unknown;
    };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // ignore malformed JWT payload
  }
  return null;
}

async function verifyBearerFirebaseAccount(
  req: Request,
  fetchFn: typeof fetch,
  options?: {
    cache?: Map<string, VerifiedTokenCacheEntry>;
    cacheTtlMs?: number;
    skipCache?: boolean;
  }
): Promise<
  | { ok: true; user: VerifiedBearerAccount; idToken: string }
  | { ok: false; status: number; code: string; error: string }
> {
  if (!isFirebaseConfigured()) {
    return {
      ok: false,
      status: 503,
      code: 'FIREBASE_NOT_CONFIGURED',
      error: 'Serviço de autenticação em nuvem não configurado neste ambiente.',
    };
  }

  const authHeader = req.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  const idToken = bearerMatch?.[1];
  if (!idToken) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Token de autenticação ausente ou inválido.',
    };
  }

  const cache = options?.cache;
  const cacheTtlMs = options?.cacheTtlMs ?? 0;
  const canUseCache = Boolean(cache && cacheTtlMs > 0 && !options?.skipCache);
  const tokenHash = canUseCache
    ? crypto.createHash('sha256').update(idToken).digest('hex')
    : '';

  if (canUseCache && cache) {
    const hit = cache.get(tokenHash);
    if (hit) {
      if (hit.expiresAtMs > Date.now()) {
        return { ok: true, idToken, user: hit.user };
      }
      cache.delete(tokenHash);
    }
  }

  const lookupRes = await fetchFn(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
      firebaseConfig.apiKey
    )}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
      signal: AbortSignal.timeout(8000),
    }
  );

  if (!lookupRes.ok) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TOKEN',
      error: 'Sessão expirada ou inválida. Entre novamente para continuar.',
    };
  }

  const lookupJson = (await lookupRes.json()) as {
    users?: Array<{
      localId?: string;
      email?: string;
      displayName?: string;
      emailVerified?: boolean;
      lastLoginAt?: string;
    }>;
  };

  const verifiedAccount = lookupJson.users?.[0];
  const uid = verifiedAccount?.localId;
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_ACCOUNT',
      error: 'Não foi possível validar a titularidade da conta.',
    };
  }

  if (!verifiedAccount.emailVerified) {
    return {
      ok: false,
      status: 403,
      code: 'EMAIL_NOT_VERIFIED',
      error: 'Confirme seu e-mail antes de acessar esta funcionalidade.',
    };
  }

  const user: VerifiedBearerAccount = {
    uid,
    email: verifiedAccount.email || '',
    displayName: verifiedAccount.displayName || '',
    emailVerified: true,
    lastLoginAt: verifiedAccount.lastLoginAt,
  };

  if (canUseCache && cache) {
    const nowMs = Date.now();
    const jwtExpMs = extractJwtExpirationMs(idToken);
    const maxAllowedExpMs = jwtExpMs ? Math.min(nowMs + cacheTtlMs, jwtExpMs - 5_000) : nowMs + cacheTtlMs;
    if (maxAllowedExpMs > nowMs + 1_000) {
      if (cache.size >= MAX_VERIFIED_TOKEN_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) cache.delete(oldestKey);
      }
      cache.set(tokenHash, { user, expiresAtMs: maxAllowedExpMs });
    }
  }

  return {
    ok: true,
    idToken,
    user,
  };
}

function extractHostname(rawHostHeader: string | undefined): string {
  if (!rawHostHeader) return '';
  const trimmed = rawHostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    return endBracket !== -1 ? trimmed.slice(0, endBracket + 1) : trimmed;
  }
  return trimmed.split(':')[0];
}

const SAFE_HOST_HEADER_REGEX = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;

function sanitizeHostHeader(raw: string | undefined): string {
  const candidate = (raw || '').split(',')[0]?.trim().toLowerCase() || '';
  if (!candidate || candidate.length > 255 || !SAFE_HOST_HEADER_REGEX.test(candidate)) {
    return '';
  }
  return candidate;
}

function maskSecurityIdentifier(raw: string | undefined | null): string {
  const value = String(raw || '').trim();
  if (!value) return 'unknown';
  if (value.length <= 6) return '***';
  return `${value.slice(0, 4)}***${value.slice(-2)}`;
}

function logSecurityAudit(event: string, details: Record<string, string | number | boolean>): void {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  const serialized = Object.entries(details)
    .map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, ' ').slice(0, 80)}`)
    .join(' ');
  console.warn(`[IPCA-Casa SecurityAudit] event=${event} ${serialized}`);
}

function resolveRequestOrigin(req: Request): string {
  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)
    ?.split(',')[0]
    ?.trim()
    ?.toLowerCase();
  const proto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : req.protocol === 'https'
        ? 'https'
        : 'http';
  const reqHost = sanitizeHostHeader(req.get('host'));
  const forwardedHost = sanitizeHostHeader(req.headers['x-forwarded-host'] as string | undefined);
  const host = reqHost || forwardedHost || 'localhost:3000';
  return `${proto}://${host}`;
}

export async function defaultCheckFirestoreHealth(): Promise<FirestoreHealthStatus> {
  if (!isFirebaseConfigured()) {
    return 'config_missing';
  }

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}/documents/_health/ping`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'x-goog-api-key': firebaseConfig.apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(2500),
    });

    if (res.status === 200 || res.status === 404) {
      return 'accessible';
    }
    if (res.status === 401 || res.status === 403) {
      return 'permission_denied';
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function buildAllowedOriginSet(extraOrigins: string[] = []): Set<string> {
  const allowed = new Set<string>();
  const envRaw = process.env.ALLOWED_ORIGINS || '';
  const candidates = [
    ...extraOrigins,
    ...envRaw.split(',').map((s) => s.trim()),
    process.env.VITE_SITE_URL || '',
    process.env.APP_URL || '',
  ];

  for (const item of candidates) {
    if (!item || item.startsWith('MY_')) continue;
    try {
      const parsed = new URL(item);
      allowed.add(parsed.origin.toLowerCase());
    } catch {
      // ignora valores inválidos
    }
  }
  return allowed;
}

function isOriginPermitted(
  originHeader: string,
  req: Request,
  isProd: boolean,
  allowedOrigins: Set<string>
): boolean {
  try {
    const originUrl = new URL(originHeader);
    if (originUrl.protocol !== 'https:' && originUrl.protocol !== 'http:') {
      return false;
    }
    if (isProd && originUrl.protocol !== 'https:' && !isLocalHostname(originUrl.hostname)) {
      return false;
    }

    const normalizedOrigin = originUrl.origin.toLowerCase();

    if (allowedOrigins.has(normalizedOrigin)) {
      return true;
    }

    const requestHostOrigin = resolveRequestOrigin(req).toLowerCase();
    if (normalizedOrigin === requestHostOrigin) {
      return true;
    }

    const reqHostHeader = sanitizeHostHeader(req.get('host'));
    if (reqHostHeader && originUrl.host.toLowerCase() === reqHostHeader) {
      if (!isProd || originUrl.protocol === 'https:') {
        return true;
      }
    }

    if (!isProd && isLocalHostname(originUrl.hostname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function createServerApp(options: ServerAppOptions = {}): Promise<express.Express> {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const isTest = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
  const forceCooldownMs = options.forceRefreshCooldownMs ?? 60_000;
  const checkFirestoreHealth = options.checkFirestoreHealth ?? defaultCheckFirestoreHealth;
  const fetchFn = options.fetchImpl ?? fetch;
  const billingEnv = options.billingEnv ?? process.env;
  const billingStore = options.billingStore ?? createDefaultBillingStore(billingEnv);
  const tokenCacheTtlMs = options.tokenCacheTtlMs ?? (isTest ? 0 : 45_000);
  const verifiedTokenCache = new Map<string, VerifiedTokenCacheEntry>();
  const verifyAuth = (req: Request, verifyOpts?: { skipCache?: boolean }) =>
    verifyBearerFirebaseAccount(req, fetchFn, {
      cache: verifiedTokenCache,
      cacheTtlMs: tokenCacheTtlMs,
      skipCache: verifyOpts?.skipCache,
    });

  // Inicializa cupons de forma não bloqueante no cold start; rotas de cupom/checkout aguardam se ainda estiver em andamento
  const couponsInitPromise: Promise<unknown> =
    !options.billingStore && !isTest
      ? ensureConfiguredCoupons(billingStore).catch((err) => {
          const safeMsg = err instanceof Error ? err.message.slice(0, 140) : 'erro desconhecido';
          console.warn(`[IPCA-Casa Coupons] Aviso ao inicializar cupons configurados: ${safeMsg}`);
        })
      : Promise.resolve();

  const asaasClient =
    options.asaasClient ?? new AsaasClient(resolveAsaasConfig(billingEnv), fetchFn);
  const emailService =
    options.emailService ?? new TransactionalEmailService(billingStore, undefined, billingEnv, fetchFn);
  const billingService = new BillingService(billingStore, asaasClient, billingEnv, emailService);
  const configuredOrigins = buildAllowedOriginSet(options.allowedOrigins);
  const lastForcedIbgeByRegion = new Map<string, number>();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Cabeçalhos de segurança HTTP e Content Security Policy compatível com iFrame AI Studio + Firebase/GA4
  app.use(
    helmet({
      frameguard: false, // Substituído por CSP frame-ancestors para suportar iframe do AI Studio sem abrir clickjacking universal
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // Necessário para Google signInWithPopup
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: [
            "'self'",
            ...(isProd ? [] : ["'unsafe-inline'"]),
            'https://apis.google.com',
            'https://www.gstatic.com',
            'https://www.googletagmanager.com',
            'https://www.google-analytics.com',
            'https://*.firebaseapp.com',
          ],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
          connectSrc: [
            "'self'",
            'https://servicodados.ibge.gov.br',
            'https://apisidra.ibge.gov.br',
            'https://*.googleapis.com',
            'https://*.google-analytics.com',
            'https://*.analytics.google.com',
            'https://*.googletagmanager.com',
            'https://*.firebaseio.com',
            'wss://*.firebaseio.com',
            ...(isProd ? [] : ['ws:', 'wss:']),
          ],
          frameSrc: [
            "'self'",
            'https://accounts.google.com',
            'https://*.firebaseapp.com',
            'https://*.web.app',
          ],
          frameAncestors: [
            "'self'",
            'https://aistudio.google.com',
            'https://*.google.com',
            'https://*.googleusercontent.com',
          ],
          formAction: ["'self'"],
          upgradeInsecureRequests: isProd ? [] : null,
        },
      },
    })
  );

  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()'
    );
    next();
  });

  // Payloads de webhook do Asaas podem incluir metadados de split/cartão/Pix maiores que 32kb
  app.use('/api/webhooks/asaas', express.json({ limit: '128kb' }));

  // Payloads de importação de documentos (notas fiscais, extratos, contracheques em lote)
  app.use('/api/smart-import', express.json({ limit: '24mb' }));

  // Limite estrito de tamanho para payloads JSON / URL-encoded nas demais rotas
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));

  // Padronização HTTPS e www/non-www exclusivamente quando VITE_SITE_URL estiver configurado
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return next();
    }
    if (req.path.startsWith('/api/') || !isCustomDomainConfigured()) {
      return next();
    }

    const rawHost =
      (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ||
      req.get('host');
    const reqHostname = extractHostname(rawHost);
    if (!reqHostname || isLocalHostname(reqHostname)) {
      return next();
    }

    const reqProto =
      (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ||
      req.protocol;

    try {
      const targetUrl = new URL(resolveConfiguredSiteUrl());
      const reqApex = reqHostname.replace(/^www\./, '');
      const targetApex = targetUrl.hostname.replace(/^www\./, '');

      if (reqApex === targetApex && (reqProto !== 'https' || reqHostname !== targetUrl.hostname)) {
        const safePath = '/' + (req.originalUrl || '/').replace(/^\/+/, '');
        return res.redirect(301, `${targetUrl.origin}${safePath}`);
      }
    } catch {
      // ignora URL inválida
    }

    return next();
  });

  // ============================================
  // PROTEÇÃO CORS + RATE LIMIT DA API (/api/*)
  // ============================================
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: options.apiRateLimitMax ?? 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    skip: (req) =>
      req.path === '/webhooks/asaas' || req.path === '/webhooks/asaas/withdrawal-validation',
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Muitas requisições à API em um curto intervalo. Aguarde alguns segundos.',
      });
    },
  });

  const privacyDeleteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: options.privacyRateLimitMax ?? 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Muitas solicitações de exclusão em um curto intervalo. Aguarde antes de tentar novamente.',
      });
    },
  });

  const checkoutLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: options.apiRateLimitMax ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Muitas tentativas de cobrança em sequência. Aguarde alguns instantes.',
      });
    },
  });

  const reconcileCancelLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: options.apiRateLimitMax ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => {
      logSecurityAudit('rate_limit_reconcile_cancel', { ip: maskSecurityIdentifier(req.ip), path: req.path });
      res.status(429).json({
        error: 'Muitas operações de assinatura em sequência. Aguarde alguns instantes.',
      });
    },
  });

  const webhookLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 600,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => {
      logSecurityAudit('rate_limit_webhook', { ip: maskSecurityIdentifier(req.ip), path: req.path });
      res.status(429).json({
        error: 'Limite temporário de eventos de webhook excedido.',
      });
    },
  });

  const smartImportLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: options.apiRateLimitMax ?? 25,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => {
      logSecurityAudit('rate_limit_smart_import', {
        ip: maskSecurityIdentifier(req.ip),
        path: req.path,
      });
      res.status(429).json({
        code: 'RATE_LIMIT_EXCEEDED',
        error: 'Muitas importações de documentos em sequência. Aguarde alguns minutos.',
      });
    },
  });

  const enforceDistributedLimit = async (
    scope: string,
    subjectKey: string,
    limit: number,
    windowMs: number,
    res: Response
  ): Promise<boolean> => {
    const result = await billingStore.consumeRateLimitWindow(`${scope}:${subjectKey}`, limit, windowMs);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      logSecurityAudit('distributed_rate_limit_blocked', {
        scope,
        subject: maskSecurityIdentifier(subjectKey),
        count: result.count,
      });
      res.status(429).json({
        code: 'RATE_LIMIT_EXCEEDED',
        error: 'Muitas solicitações em sequência. Aguarde alguns instantes antes de tentar novamente.',
      });
      return false;
    }
    return true;
  };

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    const originHeader = req.get('origin');
    if (originHeader) {
      if (!isOriginPermitted(originHeader, req, isProd, configuredOrigins)) {
        return res.status(403).json({
          error: 'Origem não autorizada pela política de segurança da API.',
        });
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use('/api', apiLimiter);

  // 1. Verificação real e honesta de integridade da API e Firestore
  app.get('/api/health', async (_req, res, next) => {
    try {
      const configured = isFirebaseConfigured();
      const firestoreStatus = await checkFirestoreHealth();
      const status: HealthCheckPayload['status'] =
        firestoreStatus === 'accessible'
          ? 'ok'
          : firestoreStatus === 'permission_denied'
            ? 'restricted'
            : 'degraded';

      const payload: HealthCheckPayload = {
        status,
        server: 'available',
        firebaseConfigured: configured,
        firestoreStatus,
        checkedAt: new Date().toISOString(),
      };

      return res.status(firestoreStatus === 'config_missing' ? 503 : 200).json(payload);
    } catch (err) {
      return next(err);
    }
  });

  // 1b. Endpoints públicos somente leitura da Demonstração (bloqueio estrito de escrita no backend)
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    if (req.path.startsWith('/webhooks/')) {
      return next();
    }
    const demoHeader = String(req.headers['x-demo-mode'] || '').trim().toLowerCase();
    const bodyIsDemo =
      req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).isDemo === true;
    if (demoHeader === 'true' || demoHeader === '1' || bodyIsDemo) {
      res.setHeader('X-Demo-ReadOnly', 'true');
      return res.status(403).json({
        code: 'DEMO_READ_ONLY',
        error:
          'Este é um ambiente de demonstração. Operações de escrita estão bloqueadas no modo demonstrativo.',
      });
    }
    return next();
  });

  app.get('/api/demo/profiles', (_req, res) => {
    res.setHeader('X-Demo-ReadOnly', 'true');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    return res.status(200).json({
      readOnly: true,
      notice:
        'Você está utilizando a versão demonstrativa do IPCA-CASA. Os dados são ilustrativos e não podem ser alterados. Assine para desbloquear todos os recursos.',
      profiles: getDemoProfileCards(),
    });
  });

  app.get('/api/demo/profiles/:profileKey', (req, res) => {
    res.setHeader('X-Demo-ReadOnly', 'true');
    const rawKey = typeof req.params.profileKey === 'string' ? req.params.profileKey.trim() : '';
    if (!isDemoProfileKey(rawKey)) {
      return res.status(404).json({
        code: 'DEMO_PROFILE_NOT_FOUND',
        error: 'Perfil demonstrativo não encontrado.',
      });
    }
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    return res.status(200).json({
      readOnly: true,
      notice:
        'Você está utilizando a versão demonstrativa do IPCA-CASA. Os dados são ilustrativos e não podem ser alterados. Assine para desbloquear todos os recursos.',
      environment: getDemoEnvironment(rawKey),
    });
  });

  app.all(['/api/demo', '/api/demo/*'], (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    res.setHeader('X-Demo-ReadOnly', 'true');
    return res.status(403).json({
      code: 'DEMO_READ_ONLY',
      error:
        'Este é um ambiente de demonstração. Para gerenciar suas próprias finanças, conheça nossos planos.',
    });
  });

  // 2. Proxy oficial do IBGE via SIDRA com validação de região, cache e proteção anti-abuso de ?force=true
  app.get('/api/ibge', async (req, res, next) => {
    try {
      const rawRegion = req.query.region;
      if (rawRegion !== undefined && typeof rawRegion !== 'string') {
        return res.status(400).json({ error: 'Parâmetro region inválido.' });
      }
      const region = rawRegion ? rawRegion.trim() : 'N1[all]';
      if (!isValidIBGERegionCode(region)) {
        return res.status(400).json({
          error: 'Código de localidade não permitido para consulta ao SIDRA/IBGE.',
        });
      }

      const rawForce = req.query.force;
      if (rawForce !== undefined && rawForce !== 'true' && rawForce !== 'false') {
        return res.status(400).json({ error: 'Parâmetro force inválido.' });
      }
      const force = rawForce === 'true';

      if (force) {
        const now = Date.now();
        const lastForcedAt = lastForcedIbgeByRegion.get(region) || 0;
        const elapsed = now - lastForcedAt;
        if (elapsed < forceCooldownMs) {
          const retryAfterSeconds = Math.max(1, Math.ceil((forceCooldownMs - elapsed) / 1000));
          res.setHeader('Retry-After', String(retryAfterSeconds));
          return res.status(429).json({
            error: `Atualização forçada em cooldown. Aguarde ${retryAfterSeconds}s antes de consultar o IBGE novamente.`,
            retryAfterSeconds,
          });
        }
        lastForcedIbgeByRegion.set(region, now);
      }

      const metadata = await fetchOfficialIPCAFromSidra(region, force);
      if (!force) {
        res.setHeader('Cache-Control', 'public, max-age=600, stale-while-revalidate=1800');
      }
      return res.json(metadata);
    } catch (err) {
      return next(err);
    }
  });

  // 3. Exclusão completa e verificada da conta + cascata Firestore (LGPD Art. 18, VI)
  app.post('/api/privacy/delete-account', privacyDeleteLimiter, async (req, res) => {
    if (!isFirebaseConfigured()) {
      return res.status(503).json({
        code: 'FIREBASE_NOT_CONFIGURED',
        error: 'Serviço de autenticação em nuvem não configurado neste ambiente.',
      });
    }

    const authHeader = req.get('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
    const idToken = bearerMatch?.[1];
    if (!idToken) {
      return res.status(401).json({
        code: 'UNAUTHORIZED',
        error: 'Token de autenticação ausente ou inválido.',
      });
    }

    const body = (req.body || {}) as { confirmDeletion?: unknown };
    if (body.confirmDeletion !== true) {
      return res.status(400).json({
        code: 'CONFIRMATION_REQUIRED',
        error: 'É obrigatório confirmar explicitamente a exclusão definitiva da conta.',
      });
    }

    try {
      // 1) Validação real do ID token junto ao Google Identity Toolkit
      const lookupRes = await fetchFn(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          firebaseConfig.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
          signal: AbortSignal.timeout(8000),
        }
      );

      if (!lookupRes.ok) {
        return res.status(401).json({
          code: 'INVALID_TOKEN',
          error: 'Sessão expirada ou inválida. Entre novamente antes de excluir a conta.',
        });
      }

      const lookupJson = (await lookupRes.json()) as {
        users?: Array<{
          localId?: string;
          emailVerified?: boolean;
          lastLoginAt?: string;
        }>;
      };
      const verifiedAccount = lookupJson.users?.[0];
      const uid = verifiedAccount?.localId;
      if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
        return res.status(401).json({
          code: 'INVALID_ACCOUNT',
          error: 'Não foi possível validar a titularidade da conta.',
        });
      }

      if (!verifiedAccount.emailVerified) {
        return res.status(403).json({
          code: 'EMAIL_NOT_VERIFIED',
          error: 'Confirme o e-mail da conta antes de executar a exclusão em nuvem.',
        });
      }

      // 2) Verificação de autenticação recente (máximo 15 minutos desde último login/reautenticação)
      let authTimeSeconds: number | null = null;
      const jwtParts = idToken.split('.');
      if (jwtParts.length === 3) {
        try {
          const payloadJson = JSON.parse(
            Buffer.from(jwtParts[1], 'base64url').toString('utf-8')
          ) as { auth_time?: unknown };
          if (typeof payloadJson.auth_time === 'number' && Number.isFinite(payloadJson.auth_time)) {
            authTimeSeconds = payloadJson.auth_time;
          }
        } catch {
          // fallback para lastLoginAt
        }
      }
      if (authTimeSeconds === null && verifiedAccount.lastLoginAt) {
        const parsedMs = Number(verifiedAccount.lastLoginAt);
        if (Number.isFinite(parsedMs)) {
          authTimeSeconds = Math.floor(parsedMs / 1000);
        }
      }
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (authTimeSeconds === null || nowSeconds - authTimeSeconds > 900) {
        logSecurityAudit('delete_account_stale_session', { uid: maskSecurityIdentifier(uid) });
        return res.status(401).json({
          code: 'REQUIRES_RECENT_LOGIN',
          error: 'Por segurança, confirme sua senha ou login Google novamente antes de excluir a conta.',
        });
      }

      if (
        !(await enforceDistributedLimit(
          'privacy_delete',
          uid,
          options.privacyRateLimitMax ?? 5,
          15 * 60 * 1000,
          res
        ))
      ) {
        return;
      }

      // 3) Exclusão em cascata respeitando a hierarquia e userExists(userId) das Firestore Rules
      const firestoreBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseConfig.projectId
      )}/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}/documents`;

      const deleteCollectionCascade = async (collectionName: string): Promise<number> => {
        let deletedCount = 0;
        let nextPageToken: string | undefined = undefined;

        do {
          const listUrl = new URL(`${firestoreBase}/users/${encodeURIComponent(uid)}/${collectionName}`);
          listUrl.searchParams.set('pageSize', '100');
          if (nextPageToken) {
            listUrl.searchParams.set('pageToken', nextPageToken);
          }

          const listRes = await fetchFn(listUrl.toString(), {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${idToken}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(8000),
          });

          if (listRes.status === 404) {
            break;
          }
          if (!listRes.ok) {
            throw new Error(`Falha ao listar subcoleção ${collectionName} (HTTP ${listRes.status}).`);
          }

          const listData = (await listRes.json()) as {
            documents?: Array<{ name?: string }>;
            nextPageToken?: string;
          };

          const escapedUid = uid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const safeDocNamePattern = new RegExp(
            `^projects/[^/]+/databases/[^/]+/documents/users/${escapedUid}/${collectionName}/[a-zA-Z0-9_-]+$`
          );
          const docs = (listData.documents || []).filter(
            (d): d is { name: string } =>
              typeof d.name === 'string' && safeDocNamePattern.test(d.name)
          );
          for (let i = 0; i < docs.length; i += 10) {
            const chunk = docs.slice(i, i + 10);
            await Promise.all(
              chunk.map(async (d) => {
                const delRes = await fetchFn(`https://firestore.googleapis.com/v1/${d.name}`, {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${idToken}` },
                  signal: AbortSignal.timeout(8000),
                });
                if (!delRes.ok && delRes.status !== 404) {
                  throw new Error(`Falha ao remover documento em ${collectionName} (HTTP ${delRes.status}).`);
                }
                deletedCount += 1;
              })
            );
          }

          nextPageToken = listData.nextPageToken;
        } while (nextPageToken);

        return deletedCount;
      };

      const leafCollections = [
        'priceHistory',
        'basketItems',
        'incomeHistory',
        'importedDocuments',
        'strategies',
        'monthlyClosures',
        'consumptionGroups',
        'consentRecords',
        'termsAcceptances',
        'privacyRequests',
      ];

      let totalDeletedDocs = 0;
      for (const col of leafCollections) {
        totalDeletedDocs += await deleteCollectionCascade(col);
      }

      // Perfis após itens/estratégias
      totalDeletedDocs += await deleteCollectionCascade('profiles');

      // Subcoleção isolada de PII (private/account)
      const privRes = await fetchFn(
        `${firestoreBase}/users/${encodeURIComponent(uid)}/private/account`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${idToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (privRes.ok) {
        totalDeletedDocs += 1;
      } else if (privRes.status !== 404) {
        throw new Error(`Falha ao excluir private/account (HTTP ${privRes.status}).`);
      }

      // 3.5) Interromper assinatura recorrente ativa no Asaas (evita cobranças órfãs) e remover registros administrativos (LGPD)
      await billingService.cancelActiveSubscriptionForAccountDeletion(uid).catch(() => false);
      totalDeletedDocs += await billingStore.deleteUserBillingData(uid).catch(() => 0);
      logSecurityAudit('account_deletion_completed', {
        uid: maskSecurityIdentifier(uid),
        deletedDocs: totalDeletedDocs,
      });

      // Documento raiz users/{uid} por último (preserva userExists durante subcoleções)
      const rootRes = await fetchFn(`${firestoreBase}/users/${encodeURIComponent(uid)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (rootRes.ok) {
        totalDeletedDocs += 1;
      } else if (rootRes.status !== 404) {
        throw new Error(`Falha ao excluir documento raiz do usuário (HTTP ${rootRes.status}).`);
      }

      // 4) Excluir conta no Firebase Authentication (Identity Toolkit accounts:delete)
      const authDeleteRes = await fetchFn(
        `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${encodeURIComponent(
          firebaseConfig.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
          signal: AbortSignal.timeout(8000),
        }
      );

      if (!authDeleteRes.ok) {
        return res.status(502).json({
          code: 'AUTH_DELETE_FAILED',
          error:
            'Os dados do Firestore foram removidos, mas houve falha ao encerrar a conta no Firebase Authentication. Tente entrar e concluir a exclusão ou solicite suporte.',
          deletedDocuments: totalDeletedDocs,
        });
      }

      const maskedUid = `${uid.slice(0, 6)}***`;
      console.info(
        `[IPCA-Casa LGPD] Exclusão integral de conta concluída (uid=${maskedUid}, docs=${totalDeletedDocs}).`
      );

      return res.status(200).json({
        success: true,
        deletedDocuments: totalDeletedDocs,
        authDeleted: true,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      const safeMsg = err instanceof Error ? err.message.slice(0, 180) : 'Erro desconhecido';
      console.error('[IPCA-Casa LGPD Error] Falha na exclusão de conta:', safeMsg);
      return res.status(502).json({
        code: 'DELETE_CASCADE_FAILED',
        error: 'Não foi possível concluir a exclusão completa da conta no momento. Nenhuma confirmação falsa foi emitida.',
      });
    }
  });

  // ============================================
  // 4. ASSINATURAS, CHECKOUT PRÓPRIO E WEBHOOKS ASAAS
  // ============================================
  app.get('/api/billing/plans', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    return res.json({
      plans: Object.values(COMMERCIAL_PLANS),
      comparison: ANNUAL_VS_MONTHLY_COMPARISON,
      overdueGracePeriodDays: OVERDUE_GRACE_PERIOD_DAYS,
    });
  });

  app.get('/api/billing/health', (_req, res) => {
    const cfg = resolveAsaasConfig(billingEnv);
    const configured = Boolean(cfg.apiKey) && !cfg.configurationError;
    const safeConfigError = cfg.configurationError
      ? isProd
        ? 'Configuração de cobrança pendente no servidor.'
        : cfg.configurationError
      : null;

    if (isProd) {
      return res.json({
        configured,
        environment: cfg.environment,
        webhookTokenConfigured: Boolean(cfg.webhookToken),
        configurationError: safeConfigError,
        annualEarlyCancellationFeePercentConfigured:
          resolveAnnualEarlyCancellationFeePercent(billingEnv) !== null,
        persistenceMode: billingStore.mode,
        firestoreAdminConfigured: billingStore.mode === 'firestore_admin',
        emailConfigured: billingService.isEmailServiceConfigured(),
      });
    }

    return res.json({
      configured,
      hasApiKey: Boolean(cfg.apiKey),
      environment: cfg.environment,
      keyEnvironment: cfg.keyEnvironment,
      baseUrl: cfg.baseUrl,
      webhookTokenConfigured: Boolean(cfg.webhookToken),
      withdrawalWebhookTokenConfigured: Boolean(cfg.withdrawalWebhookToken),
      walletIdConfigured: Boolean(cfg.walletId),
      configurationError: safeConfigError,
      annualEarlyCancellationFeePercentConfigured:
        resolveAnnualEarlyCancellationFeePercent(billingEnv) !== null,
      persistenceMode: billingStore.mode,
      firestoreAdminConfigured: billingStore.mode === 'firestore_admin',
      persistenceWarning: billingStore.initError ? 'Persistência operando em modo local temporário.' : null,
      emailConfigured: billingService.isEmailServiceConfigured(),
    });
  });

  const logBilling5xx = (routePath: string, err: unknown, mapped: { status: number; code: string }) => {
    if (mapped.status < 500) return;
    const safeErrName = err instanceof Error ? err.name : 'UnknownError';
    const safeErrMsg =
      err instanceof Error
        ? err.message
            .replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]')
            .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
            .slice(0, 180)
        : 'Erro interno';
    console.error(
      `[IPCA-Casa Billing Error] path=${routePath} status=${mapped.status} code=${mapped.code} error=${safeErrName}: ${safeErrMsg}`
    );
  };

  app.get('/api/billing/me', async (req, res) => {
    try {
      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      const snapshot = await billingService.getBillingSnapshot(auth.user.uid, auth.user.email, {
        autoReconcileFromAsaas: true,
      });
      return res.json(snapshot);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/orders', checkoutLimiter, async (req, res) => {
    try {
      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      const input = (req.body || {}) as CreateCheckoutOrderInput;
      const result = await billingService.createOrResumeCheckoutOrder(
        auth.user.uid,
        auth.user.email,
        auth.user.displayName,
        input
      );
      return res.status(201).json(result);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/emails/retry', checkoutLimiter, async (req, res) => {
    try {
      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('billing_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      if (
        !(await enforceDistributedLimit(
          'billing_email_retry',
          auth.user.uid,
          options.apiRateLimitMax ?? 10,
          10 * 60 * 1000,
          res
        ))
      ) {
        return;
      }
      const result = await billingService.retryUserTransactionalEmails(auth.user.uid);
      return res.status(200).json(result);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/coupons/validate', checkoutLimiter, async (req, res) => {
    try {
      await couponsInitPromise;
      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('billing_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      if (
        !(await enforceDistributedLimit(
          'billing_coupon_validate',
          auth.user.uid,
          options.apiRateLimitMax ?? 20,
          10 * 60 * 1000,
          res
        ))
      ) {
        return;
      }
      const body = (req.body || {}) as {
        code?: unknown;
        planId?: unknown;
        billingCycle?: unknown;
      };
      const result = await billingService.validateCouponForUser(auth.user.uid, {
        code: body.code,
        planId: body.planId,
        billingCycle: body.billingCycle,
      });
      return res.status(200).json(result);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/subscribe', checkoutLimiter, async (req, res) => {
    try {
      await couponsInitPromise;
      const auth = await verifyAuth(req, { skipCache: true });
      if (auth.ok === false) {
        logSecurityAudit('billing_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      if (
        !(await enforceDistributedLimit(
          'billing_subscribe',
          auth.user.uid,
          options.apiRateLimitMax ?? 20,
          10 * 60 * 1000,
          res
        ))
      ) {
        return;
      }
      const input = (req.body || {}) as SubscribeCheckoutInput;
      const clientIp =
        (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
        req.ip ||
        '127.0.0.1';
      const snapshot = await billingService.createSubscriptionCheckout(
        auth.user.uid,
        auth.user.email,
        auth.user.displayName,
        input,
        clientIp
      );
      return res.status(201).json(snapshot);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/reconcile', reconcileCancelLimiter, async (req, res) => {
    try {
      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('billing_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      if (
        !(await enforceDistributedLimit(
          'billing_reconcile',
          auth.user.uid,
          options.apiRateLimitMax ?? 20,
          5 * 60 * 1000,
          res
        ))
      ) {
        return;
      }
      const snapshot = await billingService.reconcileUserSubscription(
        auth.user.uid,
        auth.user.email
      );
      return res.json(snapshot);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/billing/cancel', reconcileCancelLimiter, async (req, res) => {
    try {
      const auth = await verifyAuth(req, { skipCache: true });
      if (auth.ok === false) {
        logSecurityAudit('billing_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }
      if (
        !(await enforceDistributedLimit(
          'billing_cancel',
          auth.user.uid,
          options.apiRateLimitMax ?? 10,
          10 * 60 * 1000,
          res
        ))
      ) {
        return;
      }
      const input = (req.body || {}) as CancelSubscriptionInput;
      const result = await billingService.cancelUserSubscription(auth.user.uid, input);
      return res.json(result);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      logBilling5xx(req.path, err, mapped);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.post('/api/webhooks/asaas', webhookLimiter, async (req, res) => {
    try {
      const providedToken = req.get('asaas-access-token') || undefined;
      const result = await billingService.processWebhookEvent({
        providedToken,
        payload: req.body as {
          id?: string;
          event?: string;
        },
      });
      // O Asaas considera entrega bem-sucedida exclusivamente com HTTP 200
      return res.status(200).json({ received: true, ...result });
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      if (mapped.status >= 500) {
        const safeErrName = err instanceof Error ? err.name : 'UnknownError';
        const safeErrMsg =
          err instanceof Error
            ? err.message.replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]').slice(0, 180)
            : 'Erro interno';
        const safeEvent =
          req.body && typeof req.body === 'object' && typeof (req.body as { event?: unknown }).event === 'string'
            ? (req.body as { event: string }).event.slice(0, 64)
            : 'UNKNOWN';
        console.error(
          `[IPCA-Casa Webhook Error] status=${mapped.status} code=${mapped.code} event=${safeEvent} error=${safeErrName}: ${safeErrMsg}`
        );
      }
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.all('/api/webhooks/asaas', (_req, res) => {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      code: 'METHOD_NOT_ALLOWED',
      error: 'Método não permitido. O endpoint de webhook Asaas aceita apenas requisições POST.',
    });
  });

  app.post('/api/webhooks/asaas/withdrawal-validation', webhookLimiter, (req, res) => {
    try {
      const providedToken = req.get('asaas-access-token') || undefined;
      const decision = billingService.validateWithdrawalWebhook({
        providedToken,
        payload: req.body as Record<string, unknown>,
      });
      return res.status(200).json(decision);
    } catch (err) {
      const mapped = mapAsaasErrorToHttp(err);
      return res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.all('/api/webhooks/asaas/withdrawal-validation', (_req, res) => {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      code: 'METHOD_NOT_ALLOWED',
      error: 'Método não permitido. O endpoint de validação de saque aceita apenas requisições POST.',
    });
  });

  // ============================================
  // 5. CENTRAL INTELIGENTE DE IMPORTAÇÃO DE DADOS REAIS (PARSERS DETERMINÍSTICOS + OCR CONVENCIONAL + FILA ASSÍNCRONA)
  //    - Requer Firebase Auth (Bearer token verificado)
  //    - Bloqueio estrito para modo DEMO
  //    - 100% Code-First (sem IA generativa e sem retenção de documentos brutos)
  // ============================================
  const smartImportJobManager = new SmartImportJobManager({
    ocrProvider: options.smartImportOcrProvider,
    pdfTextExtractor: options.smartImportPdfTextExtractor,
    retryBaseDelayMs: options.smartImportQueueRetryDelayMs ?? (isTest ? 20 : 450),
    fetchImpl: options.fetchImpl,
  });

  const sanitizeSmartImportPayload = (rawBody: unknown) => {
    const body = (rawBody || {}) as {
      files?: unknown;
      pastedShoppingList?: unknown;
      existingItems?: unknown;
      existingPrices?: unknown;
      establishmentPreferences?: unknown;
      productStandardizations?: unknown;
      existingDocumentHashes?: unknown;
      forceReprocessHashes?: unknown;
    };

    const rawFiles = Array.isArray(body.files) ? body.files : [];
    const pastedShoppingList =
      typeof body.pastedShoppingList === 'string' ? body.pastedShoppingList.slice(0, 60000) : '';

    const files: SmartImportFileInput[] = rawFiles
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map((f) => ({
        fileName: typeof f.fileName === 'string' ? f.fileName : 'documento',
        mimeType: typeof f.mimeType === 'string' ? f.mimeType : 'application/octet-stream',
        base64Content: typeof f.base64Content === 'string' ? f.base64Content : '',
        hint:
          f.hint === 'produtos' || f.hint === 'despesas' || f.hint === 'salarios'
            ? f.hint
            : 'auto',
      }));

    const existingItems = Array.isArray(body.existingItems)
      ? (body.existingItems.slice(0, 500) as BasketItem[])
      : [];
    const existingPrices = Array.isArray(body.existingPrices)
      ? (body.existingPrices.slice(0, 1000) as PriceRecord[])
      : [];
    const establishmentPreferences: EstablishmentPreferenceRecord[] = Array.isArray(
      body.establishmentPreferences
    )
      ? body.establishmentPreferences
          .slice(0, 300)
          .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
          .filter((p) => isValidEstablishmentDivisionId(p.establishmentDivision))
          .map((p) => ({
            id: String(p.id || '').slice(0, 128),
            matchKey: String(p.matchKey || '').slice(0, 120),
            matchType: (p.matchType === 'cnpj' ? 'cnpj' : 'exact_name') as 'cnpj' | 'exact_name',
            displayName: String(p.displayName || '').slice(0, 160),
            establishmentDivision:
              p.establishmentDivision as EstablishmentPreferenceRecord['establishmentDivision'],
            confirmedByUser: Boolean(p.confirmedByUser),
            createdAt: '',
            updatedAt: '',
          }))
          .filter((p) => p.matchKey.length > 0)
      : [];

    const productStandardizations: ProductStandardizationRecord[] = Array.isArray(
      body.productStandardizations
    )
      ? body.productStandardizations
          .slice(0, 300)
          .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
          .map((p) => {
            const rawPattern = String(p.rawPattern || p.normalizedRawPattern || '').slice(0, 160);
            const rawSample = String(p.rawSample || p.originalSample || '').slice(0, 200);
            const standardizedName = String(p.standardizedName || '').slice(0, 200);
            const rawSource = String(p.source || 'user_alias');
            const source: ProductStandardizationRecord['source'] =
              rawSource === 'user_alias' ||
              rawSource === 'local_rules' ||
              rawSource === 'ai_standardized'
                ? rawSource
                : 'user_alias';
            return {
              id: String(p.id || '').slice(0, 128),
              rawPattern,
              rawSample: rawSample || standardizedName,
              canonicalProductKey: String(p.canonicalProductKey || '').slice(0, 120),
              canonicalProductLabel: String(p.canonicalProductLabel || standardizedName).slice(0, 160),
              standardizedName,
              brand: typeof p.brand === 'string' ? p.brand.slice(0, 100) : '',
              productVariant: typeof p.productVariant === 'string' ? p.productVariant.slice(0, 80) : '',
              productCategory: typeof p.productCategory === 'string' ? p.productCategory.slice(0, 120) : '',
              establishmentDivision: isValidEstablishmentDivisionId(p.establishmentDivision)
                ? p.establishmentDivision
                : undefined,
              packageSize:
                typeof p.packageSize === 'number' && Number.isFinite(p.packageSize) && p.packageSize > 0
                  ? p.packageSize
                  : null,
              packageUnit: typeof p.packageUnit === 'string' ? p.packageUnit.slice(0, 40) : '',
              source,
              confirmedByUser: p.confirmedByUser !== false,
              createdAt: '',
              updatedAt: '',
            };
          })
          .filter((p) => p.standardizedName.length > 0 && p.rawPattern.length > 0)
      : [];

    const existingDocumentHashes: ExistingDocumentHashRef[] = Array.isArray(
      body.existingDocumentHashes
    )
      ? body.existingDocumentHashes
          .slice(0, 500)
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
          .map((d) => ({
            id: String(d.id || '').slice(0, 128),
            fileName: String(d.fileName || '').slice(0, 180),
            fileHash: String(d.fileHash || '').trim().toLowerCase().slice(0, 128),
            importedAt: typeof d.importedAt === 'string' ? d.importedAt.slice(0, 40) : undefined,
          }))
          .filter((d) => d.fileHash.length >= 16)
      : [];

    const forceReprocessHashes: string[] = Array.isArray(body.forceReprocessHashes)
      ? body.forceReprocessHashes
          .slice(0, 30)
          .filter((h): h is string => typeof h === 'string')
          .map((h) => h.trim().toLowerCase().slice(0, 128))
          .filter((h) => h.length >= 16)
      : [];

    return {
      rawFilesCount: rawFiles.length,
      files,
      pastedShoppingList,
      existingItems,
      existingPrices,
      establishmentPreferences,
      productStandardizations,
      existingDocumentHashes,
      forceReprocessHashes,
    };
  };

  app.post('/api/smart-import/extract', smartImportLimiter, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização. Crie sua conta para importar documentos reais.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('smart_import_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      if (
        !(await enforceDistributedLimit(
          'smart_import_extract',
          auth.user.uid,
          options.apiRateLimitMax ?? 25,
          15 * 60 * 1000,
          res
        ))
      ) {
        return;
      }

      const sanitized = sanitizeSmartImportPayload(req.body);

      if (sanitized.rawFilesCount === 0 && !sanitized.pastedShoppingList.trim()) {
        return res.status(400).json({
          code: 'EMPTY_IMPORT_PAYLOAD',
          error: 'Envie ao menos um documento (imagem, PDF, XML, OFX, CSV, Excel) ou cole uma lista de compras.',
        });
      }

      if (sanitized.rawFilesCount > SMART_IMPORT_MAX_FILES_PER_BATCH) {
        return res.status(400).json({
          code: 'TOO_MANY_FILES',
          error: `Envie no máximo ${SMART_IMPORT_MAX_FILES_PER_BATCH} arquivos por lote.`,
        });
      }

      const result = await processSmartImportBatch({
        files: sanitized.files,
        pastedShoppingList: sanitized.pastedShoppingList,
        existingItems: sanitized.existingItems,
        existingPrices: sanitized.existingPrices,
        establishmentPreferences: sanitized.establishmentPreferences,
        productStandardizations: sanitized.productStandardizations,
        existingDocumentHashes: sanitized.existingDocumentHashes,
        forceReprocessHashes: sanitized.forceReprocessHashes,
        ocrProvider: options.smartImportOcrProvider,
        pdfTextExtractor: options.smartImportPdfTextExtractor,
        fetchImpl: options.fetchImpl,
      });

      logSecurityAudit('smart_import_extract_completed', {
        uid: maskSecurityIdentifier(auth.user.uid),
        docs: result.documents.length,
        products: result.products.length,
        expenses: result.expenses.length,
        salaries: result.salaries.length,
      });

      return res.status(200).json({ result });
    } catch (err) {
      const safeMsg =
        err instanceof Error && err.message
          ? err.message.slice(0, 220)
          : 'Não foi possível processar os documentos enviados.';
      console.error('[IPCA-Casa SmartImport Error]', safeMsg);
      return res.status(400).json({
        code: 'SMART_IMPORT_ERROR',
        error: safeMsg,
      });
    }
  });

  // Fila assíncrona não bloqueante: enfileirar lote de documentos
  app.post('/api/smart-import/jobs', smartImportLimiter, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização. Crie sua conta para importar documentos reais.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('smart_import_job_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      if (
        !(await enforceDistributedLimit(
          'smart_import_jobs',
          auth.user.uid,
          options.apiRateLimitMax ?? 25,
          15 * 60 * 1000,
          res
        ))
      ) {
        return;
      }

      const sanitized = sanitizeSmartImportPayload(req.body);
      if (sanitized.rawFilesCount === 0 && !sanitized.pastedShoppingList.trim()) {
        return res.status(400).json({
          code: 'EMPTY_IMPORT_PAYLOAD',
          error: 'Envie ao menos um documento (imagem, PDF, XML, OFX, CSV, Excel) ou cole uma lista de compras.',
        });
      }
      if (sanitized.rawFilesCount > SMART_IMPORT_MAX_FILES_PER_BATCH) {
        return res.status(400).json({
          code: 'TOO_MANY_FILES',
          error: `Envie no máximo ${SMART_IMPORT_MAX_FILES_PER_BATCH} arquivos por lote.`,
        });
      }

      const enqueued = smartImportJobManager.enqueue(auth.user.uid, {
        files: sanitized.files,
        pastedShoppingList: sanitized.pastedShoppingList,
        existingItems: sanitized.existingItems,
        existingPrices: sanitized.existingPrices,
        establishmentPreferences: sanitized.establishmentPreferences,
        productStandardizations: sanitized.productStandardizations,
        existingDocumentHashes: sanitized.existingDocumentHashes,
        forceReprocessHashes: sanitized.forceReprocessHashes,
      });

      if (enqueued.ok === false) {
        return res.status(enqueued.status).json({
          code: enqueued.code,
          error: enqueued.error,
        });
      }

      logSecurityAudit('smart_import_job_enqueued', {
        uid: maskSecurityIdentifier(auth.user.uid),
        jobId: enqueued.snapshot.jobId,
        files: sanitized.files.length,
      });

      return res.status(202).json({ job: enqueued.snapshot });
    } catch (err) {
      const safeMsg =
        err instanceof Error && err.message
          ? err.message.slice(0, 220)
          : 'Não foi possível enfileirar os documentos para processamento.';
      return res.status(400).json({
        code: 'SMART_IMPORT_JOB_ERROR',
        error: safeMsg,
      });
    }
  });

  // Consultar status do lote assíncrono (isolamento estrito por dono)
  app.get('/api/smart-import/jobs/:jobId', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      const jobId = String(req.params.jobId || '').trim().slice(0, 128);
      if (!jobId) {
        return res.status(400).json({ code: 'INVALID_JOB_ID', error: 'Identificador de lote inválido.' });
      }

      const lookup = smartImportJobManager.getJob(jobId, auth.user.uid);
      if (lookup.ok === false) {
        return res.status(lookup.status).json({ code: lookup.code, error: lookup.error });
      }

      return res.status(200).json({ job: lookup.snapshot });
    } catch {
      return res.status(500).json({
        code: 'SMART_IMPORT_JOB_STATUS_ERROR',
        error: 'Não foi possível consultar o andamento do lote.',
      });
    }
  });

  // Reprocessar lote assíncrono que falhou (isolamento estrito por dono)
  app.post('/api/smart-import/jobs/:jobId/retry', smartImportLimiter, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      const jobId = String(req.params.jobId || '').trim().slice(0, 128);
      if (!jobId) {
        return res.status(400).json({ code: 'INVALID_JOB_ID', error: 'Identificador de lote inválido.' });
      }

      const retried = smartImportJobManager.retryJob(jobId, auth.user.uid);
      if (retried.ok === false) {
        return res.status(retried.status).json({ code: retried.code, error: retried.error });
      }

      return res.status(202).json({ job: retried.snapshot });
    } catch {
      return res.status(500).json({
        code: 'SMART_IMPORT_JOB_RETRY_ERROR',
        error: 'Não foi possível reprocessar o lote.',
      });
    }
  });

  app.post('/api/smart-import/suggest-categories', smartImportLimiter, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('smart_import_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      if (
        !(await enforceDistributedLimit(
          'smart_import_suggest',
          auth.user.uid,
          options.apiRateLimitMax ?? 25,
          15 * 60 * 1000,
          res
        ))
      ) {
        return;
      }

      const body = (req.body || {}) as { expenses?: unknown };
      if (!Array.isArray(body.expenses) || body.expenses.length === 0) {
        return res.status(400).json({
          code: 'EMPTY_EXPENSES',
          error: 'Envie ao menos uma despesa para sugestão de categoria.',
        });
      }

      const sanitizedExpenses = body.expenses
        .slice(0, 60)
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          id: String(e.id || '').slice(0, 80),
          description: String(e.description || '').slice(0, 180),
          amount: typeof e.amount === 'number' && Number.isFinite(e.amount) ? e.amount : null,
          institution: typeof e.institution === 'string' ? e.institution.slice(0, 120) : undefined,
        }))
        .filter((e) => e.id && e.description);

      const suggestions = await suggestCategoriesByRules({
        expenses: sanitizedExpenses,
        fetchImpl: options.fetchImpl,
      });

      return res.status(200).json({ suggestions });
    } catch (err) {
      const safeMsg =
        err instanceof Error && err.message
          ? err.message.slice(0, 220)
          : 'Não foi possível classificar as categorias por regras no momento.';
      return res.status(502).json({
        code: 'SMART_IMPORT_SUGGEST_ERROR',
        error: safeMsg,
      });
    }
  });

  app.post('/api/smart-import/classify-establishments', smartImportLimiter, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (String(req.get('x-demo-mode') || '').toLowerCase() === 'true') {
        return res.status(403).json({
          code: 'DEMO_READ_ONLY',
          error: 'O modo demonstração é somente visualização.',
        });
      }

      const auth = await verifyAuth(req);
      if (auth.ok === false) {
        logSecurityAudit('smart_import_auth_failed', { path: req.path, code: auth.code });
        return res.status(auth.status).json({ code: auth.code, error: auth.error });
      }

      if (
        !(await enforceDistributedLimit(
          'smart_import_classify',
          auth.user.uid,
          options.apiRateLimitMax ?? 25,
          15 * 60 * 1000,
          res
        ))
      ) {
        return;
      }

      const body = (req.body || {}) as { items?: unknown; preferences?: unknown };
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return res.status(400).json({
          code: 'EMPTY_ITEMS',
          error: 'Envie ao menos um estabelecimento para classificação.',
        });
      }

      const sanitizedItems = body.items
        .slice(0, 60)
        .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
        .map((it) => ({
          id: String(it.id || '').slice(0, 128),
          description: typeof it.description === 'string' ? it.description.slice(0, 200) : undefined,
          establishment:
            typeof it.establishment === 'string' ? it.establishment.slice(0, 160) : undefined,
          cnpj: typeof it.cnpj === 'string' ? it.cnpj.slice(0, 24) : undefined,
          amount: typeof it.amount === 'number' && Number.isFinite(it.amount) ? it.amount : null,
        }))
        .filter((it) => it.id && (it.description || it.establishment || it.cnpj));

      const sanitizedPreferences: EstablishmentPreferenceRecord[] = Array.isArray(body.preferences)
        ? body.preferences
            .slice(0, 300)
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
            .filter((p) => isValidEstablishmentDivisionId(p.establishmentDivision))
            .map((p) => ({
              id: String(p.id || '').slice(0, 128),
              matchKey: String(p.matchKey || '').slice(0, 120),
              matchType: (p.matchType === 'cnpj' ? 'cnpj' : 'exact_name') as 'cnpj' | 'exact_name',
              displayName: String(p.displayName || '').slice(0, 160),
              establishmentDivision:
                p.establishmentDivision as EstablishmentPreferenceRecord['establishmentDivision'],
              confirmedByUser: Boolean(p.confirmedByUser),
              createdAt: '',
              updatedAt: '',
            }))
            .filter((p) => p.matchKey.length > 0)
        : [];

      const classifications = await classifyEstablishmentsHybrid({
        items: sanitizedItems,
        preferences: sanitizedPreferences,
        fetchImpl: options.fetchImpl,
      });

      return res.status(200).json({ classifications });
    } catch (err) {
      const safeMsg =
        err instanceof Error && err.message
          ? err.message.slice(0, 220)
          : 'Não foi possível classificar os estabelecimentos no momento.';
      return res.status(502).json({
        code: 'ESTABLISHMENT_CLASSIFY_ERROR',
        error: safeMsg,
      });
    }
  });

  // Fallback explícito para rotas /api inexistentes
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'Endpoint da API não encontrado.' });
  });

  // ============================================
  // ARQUIVOS TÉCNICOS DE INDEXAÇÃO E LLMs
  // ============================================
  app.get('/robots.txt', (req, res) => {
    const siteUrl = resolveConfiguredSiteUrl(resolveRequestOrigin(req));
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(generateRobotsTxt(siteUrl));
  });

  app.get('/sitemap.xml', (req, res) => {
    const siteUrl = resolveConfiguredSiteUrl(resolveRequestOrigin(req));
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(generateSitemapXml(siteUrl));
  });

  app.get('/llms.txt', (req, res) => {
    const siteUrl = resolveConfiguredSiteUrl(resolveRequestOrigin(req));
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(generateLlmsTxt(siteUrl));
  });

  // Cabeçalhos de cache para ativos visuais estáticos
  app.use('/images', (_req, res, next) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    next();
  });
  app.get('/favicon.svg', (_req, res, next) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    next();
  });

  // ============================================
  // SERVIDOR DE FRONTEND + METADADOS POR ROTA
  // ============================================
  const applyHtmlHeaders = (reqPath: string, res: Response): number => {
    const cleanPath = normalizeRoutePath(reqPath);
    const routeMeta = getRouteSeoMetadata(cleanPath);
    const statusCode = isKnownAppRoute(cleanPath) ? 200 : 404;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Vary', 'Host, X-Forwarded-Proto');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!routeMeta.isPublic) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'private, no-store');
    } else {
      res.setHeader('X-Robots-Tag', 'index, follow');
      res.setHeader(
        'Cache-Control',
        isProd ? 'public, max-age=300, stale-while-revalidate=600' : 'no-cache'
      );
    }

    return statusCode;
  };

  const isServerlessRuntime = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const shouldUseVite = options.enableVite ?? (!isProd && !isTest && !isServerlessRuntime);
  const shouldUseDist = options.enableStaticDist ?? (isProd && !isTest && !isServerlessRuntime);

  if (shouldUseVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      try {
        if (path.extname(req.path) && !req.path.endsWith('.html')) {
          return res.status(404).end();
        }
        if (!isKnownAppRoute(req.path)) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
          res.setHeader('Cache-Control', 'private, no-store');
          return res.redirect(302, '/');
        }
        const rawTemplate = await fs.readFile(path.resolve(__dirname, 'index.html'), 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
        const siteUrl = resolveConfiguredSiteUrl(resolveRequestOrigin(req));
        const html = injectRouteSeoHtml(transformed, req.path, siteUrl);
        const statusCode = applyHtmlHeaders(req.path, res);
        return res.status(statusCode).send(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        return next(err);
      }
    });
  } else if (shouldUseDist) {
    const distDir =
      options.staticDistDir ||
      (fsSync.existsSync(path.join(__dirname, 'index.html'))
        ? __dirname
        : path.join(__dirname, 'dist'));
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (/\.(png|webp|avif|svg|ico|txt|xml)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );

    const distHtml = await fs.readFile(path.join(distDir, 'index.html'), 'utf-8');
    app.get('*', (req, res) => {
      if (path.extname(req.path) && !req.path.endsWith('.html')) {
        return res.status(404).end();
      }
      if (!isKnownAppRoute(req.path)) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Cache-Control', 'private, no-store');
        return res.redirect(302, '/');
      }
      const siteUrl = resolveConfiguredSiteUrl(resolveRequestOrigin(req));
      const html = injectRouteSeoHtml(distHtml, req.path, siteUrl);
      const statusCode = applyHtmlHeaders(req.path, res);
      return res.status(statusCode).send(html);
    });
  }

  // ============================================
  // TRATAMENTO CENTRALIZADO DE ERROS (SEM STACK TRACE EM PROD)
  // ============================================
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const errObj = err as { type?: string; status?: number; message?: string };

    if (errObj?.type === 'entity.too.large') {
      return res.status(413).json({
        error: 'O tamanho da requisição excede o limite de 32 KB permitido.',
      });
    }

    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({
        error: 'Formato JSON inválido na requisição.',
      });
    }

    const safeMessage =
      err instanceof Error ? err.message.slice(0, 200) : 'Erro interno inesperado';
    console.error('[IPCA-Casa Server Error]', req.method, req.path, safeMessage);

    if (res.headersSent) {
      return;
    }

    if (req.path.startsWith('/api/')) {
      return res.status(errObj?.status && errObj.status >= 400 ? errObj.status : 500).json({
        error: isProd ? 'Erro interno ao processar a solicitação.' : safeMessage,
      });
    }

    return res
      .status(500)
      .type('text/plain; charset=utf-8')
      .send(isProd ? 'Erro interno no servidor.' : safeMessage);
  });

  return app;
}

export async function startServer() {
  const app = await createServerApp();
  const PORT = process.env.PORT && process.env.PORT !== '8080' ? parseInt(process.env.PORT, 10) : 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`IPCA-Casa Server rodando em http://localhost:${PORT}`);
  });

  // Pre-warming em background do cache oficial do IBGE para a localidade padrão (Brasil)
  fetchOfficialIPCAFromSidra('N1[all]', false)
    .then((meta) => {
      console.log(
        `[IPCA-Casa Server] Pre-warming concluído: referência ${meta.latestMonthLabel} (${meta.sourceMode}).`
      );
    })
    .catch((err) => {
      console.warn(
        '[IPCA-Casa Server] Pre-warming operando com dados de contingência/cache:',
        err?.message || err
      );
    });

  return server;
}

const isTestProcess = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
const isServerlessProcess = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
if (!isTestProcess && !isServerlessProcess) {
  startServer().catch((err) => {
    console.error('Falha ao iniciar o servidor:', err);
  });
}
