import type {
  BillingPaymentMethod,
  BillingPlanId,
  BillingSnapshot,
  CheckoutOrderRecord,
  CouponBillingCycle,
  CouponValidationResponse,
} from '../types';
import { getFirebaseIdToken } from '../lib/firebaseAuthOnly';
import { markPerf, measurePerf } from '../utils/performance';

const PENDING_CHECKOUT_PLAN_KEY = 'ipca_casa_pending_checkout_plan_v1';
const PENDING_CHECKOUT_PLAN_TTL_MS = 24 * 60 * 60 * 1000;
const BILLING_SNAPSHOT_CACHE_TTL_MS = 15_000;
const BILLING_GET_TIMEOUT_MS = 12_000;
const BILLING_POST_TIMEOUT_MS = 25_000;

interface BillingSnapshotCacheEntry {
  snapshot: BillingSnapshot;
  cachedAt: number;
}

let billingSnapshotCache: BillingSnapshotCacheEntry | null = null;
let billingSnapshotInFlight: Promise<BillingSnapshot> | null = null;

/**
 * Limpa integralmente cache em memória e promessas pendentes do cliente de assinatura.
 * Obrigatório no logout e na troca de conta para evitar vazamento entre sessões.
 */
export function clearBillingClientCache(): void {
  billingSnapshotCache = null;
  billingSnapshotInFlight = null;
}

export interface BillingHealthInfo {
  configured: boolean;
  hasApiKey?: boolean;
  environment: 'sandbox' | 'production';
  keyEnvironment?: 'sandbox' | 'production' | 'custom' | 'none';
  baseUrl: string;
  webhookTokenConfigured: boolean;
  walletIdConfigured?: boolean;
  configurationError?: string | null;
  annualEarlyCancellationFeePercentConfigured: boolean;
  persistenceMode: 'firestore_admin' | 'memory_fallback';
  firestoreAdminConfigured?: boolean;
  persistenceWarning?: string | null;
  emailConfigured?: boolean;
}

export interface SubscribeRequestPayload {
  planId: BillingPlanId;
  billingType: BillingPaymentMethod;
  acceptedContractTerms: boolean;
  couponCode?: string;
  orderId?: string;
  idempotencyKey?: string;
  replacePending?: boolean;
  customer: {
    name: string;
    email: string;
    cpfCnpj: string;
    mobilePhone: string;
    postalCode?: string;
    addressNumber?: string;
  };
  card?: {
    holderName: string;
    number: string;
    expiry: string;
    ccv: string;
  };
}

export class BillingApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'BillingApiError';
    this.code = code;
    this.status = status;
  }
}

export function savePendingCheckoutPlan(planId: BillingPlanId): void {
  if (typeof window === 'undefined') return;
  const payload = JSON.stringify({ planId, savedAt: Date.now() });
  try {
    window.sessionStorage.setItem(PENDING_CHECKOUT_PLAN_KEY, planId);
  } catch {
    // ignore sessionStorage unavailable
  }
  try {
    window.localStorage.setItem(PENDING_CHECKOUT_PLAN_KEY, payload);
  } catch {
    // ignore localStorage unavailable
  }
}

export function readPendingCheckoutPlan(): BillingPlanId | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(PENDING_CHECKOUT_PLAN_KEY);
    if (val === 'monthly' || val === 'annual') return val;
  } catch {
    // ignore sessionStorage unavailable
  }
  try {
    const rawLocal = window.localStorage.getItem(PENDING_CHECKOUT_PLAN_KEY);
    if (!rawLocal) return null;
    if (rawLocal === 'monthly' || rawLocal === 'annual') return rawLocal;
    const parsed = JSON.parse(rawLocal) as { planId?: unknown; savedAt?: unknown };
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    if (savedAt && Date.now() - savedAt > PENDING_CHECKOUT_PLAN_TTL_MS) {
      window.localStorage.removeItem(PENDING_CHECKOUT_PLAN_KEY);
      return null;
    }
    return parsed.planId === 'monthly' || parsed.planId === 'annual' ? parsed.planId : null;
  } catch {
    return null;
  }
}

export function clearPendingCheckoutPlan(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_CHECKOUT_PLAN_KEY);
  } catch {
    // ignore sessionStorage unavailable
  }
  try {
    window.localStorage.removeItem(PENDING_CHECKOUT_PLAN_KEY);
  } catch {
    // ignore localStorage unavailable
  }
}

function createTimedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('REQUEST_TIMEOUT'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

async function authorizedBillingRequest<T>(
  path: string,
  options: {
    method: 'GET' | 'POST';
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<T> {
  // Retry automático exclusivamente para leituras idempotentes (GET);
  // mutações financeiras (POST) nunca são reenviadas automaticamente.
  const maxAttempts = options.method === 'GET' ? 3 : 1;
  const timeoutMs =
    options.timeoutMs ??
    (options.method === 'GET' ? BILLING_GET_TIMEOUT_MS : BILLING_POST_TIMEOUT_MS);
  let forceTokenRefresh = false;
  let tokenRefreshedOn401 = false;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new BillingApiError('REQUEST_ABORTED', 'Requisição cancelada.', 499);
    }

    const idToken = await getFirebaseIdToken(forceTokenRefresh);
    forceTokenRefresh = false;

    if (!idToken) {
      throw new BillingApiError(
        'UNAUTHORIZED',
        'Faça login em sua conta antes de acessar sua assinatura.',
        401
      );
    }

    const timed = createTimedSignal(timeoutMs, options.signal);
    try {
      const res = await fetch(path, {
        method: options.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: timed.signal,
      });

      const json = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      };

      if (!res.ok) {
        // Se o token em cache expirou (401), renova 1 única vez com forceRefresh=true em GET
        if (
          res.status === 401 &&
          options.method === 'GET' &&
          !tokenRefreshedOn401 &&
          attempt < maxAttempts
        ) {
          tokenRefreshedOn401 = true;
          forceTokenRefresh = true;
          continue;
        }

        const apiErr = new BillingApiError(
          json.code || 'BILLING_REQUEST_FAILED',
          json.error || `Falha na operação de assinatura (HTTP ${res.status}).`,
          res.status
        );
        if (attempt < maxAttempts && (res.status >= 500 || res.status === 429)) {
          lastError = apiErr;
          const backoffMs = attempt === 1 ? 400 : 900;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }
        throw apiErr;
      }

      return json as T;
    } catch (err) {
      if (err instanceof BillingApiError) {
        throw err;
      }
      if (options.signal?.aborted && !timed.didTimeout()) {
        throw new BillingApiError('REQUEST_ABORTED', 'Requisição cancelada.', 499);
      }

      const isTimeout = timed.didTimeout();
      lastError = err;

      if (attempt < maxAttempts) {
        const backoffMs = attempt === 1 ? 400 : 900;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }

      if (isTimeout) {
        throw new BillingApiError(
          'REQUEST_TIMEOUT',
          'A verificação da assinatura demorou mais do que o esperado. Verifique sua conexão e tente novamente.',
          504
        );
      }

      throw new BillingApiError(
        'NETWORK_ERROR',
        'Não foi possível conectar ao servidor de assinaturas. Verifique sua conexão e tente novamente.',
        503
      );
    } finally {
      timed.cleanup();
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new BillingApiError('BILLING_REQUEST_FAILED', 'Falha ao consultar assinatura.', 500);
}

export async function fetchBillingHealth(): Promise<BillingHealthInfo> {
  const timed = createTimedSignal(8_000);
  try {
    const res = await fetch('/api/billing/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: timed.signal,
    });
    if (!res.ok) {
      throw new BillingApiError(
        'HEALTH_ERROR',
        'Não foi possível verificar o gateway de pagamentos.',
        res.status
      );
    }
    return (await res.json()) as BillingHealthInfo;
  } finally {
    timed.cleanup();
  }
}

export async function fetchMyBillingSnapshot(options?: {
  force?: boolean;
  signal?: AbortSignal;
}): Promise<BillingSnapshot> {
  const force = Boolean(options?.force);

  if (
    !force &&
    billingSnapshotCache &&
    Date.now() - billingSnapshotCache.cachedAt < BILLING_SNAPSHOT_CACHE_TTL_MS
  ) {
    return billingSnapshotCache.snapshot;
  }

  if (!force && !options?.signal && billingSnapshotInFlight) {
    return billingSnapshotInFlight;
  }

  markPerf('billing_me_start');
  const task = authorizedBillingRequest<BillingSnapshot>('/api/billing/me', {
    method: 'GET',
    signal: options?.signal,
  })
    .then((snapshot) => {
      billingSnapshotCache = { snapshot, cachedAt: Date.now() };
      markPerf('billing_me_ready');
      measurePerf('billing_me_duration', 'billing_me_start', 'billing_me_ready');
      return snapshot;
    })
    .finally(() => {
      if (billingSnapshotInFlight === task) {
        billingSnapshotInFlight = null;
      }
    });

  if (!options?.signal) {
    billingSnapshotInFlight = task;
  }
  return task;
}

export async function createOrResumeCheckoutOrder(
  planId: BillingPlanId
): Promise<{ order: CheckoutOrderRecord | null; snapshot: BillingSnapshot }> {
  const res = await authorizedBillingRequest<{
    order: CheckoutOrderRecord | null;
    snapshot: BillingSnapshot;
  }>('/api/billing/orders', {
    method: 'POST',
    body: { planId },
  });
  billingSnapshotCache = { snapshot: res.snapshot, cachedAt: Date.now() };
  return res;
}

export async function validateBillingCoupon(payload: {
  code: string;
  planId: BillingPlanId;
  billingCycle?: CouponBillingCycle;
}): Promise<CouponValidationResponse> {
  return authorizedBillingRequest<CouponValidationResponse>('/api/billing/coupons/validate', {
    method: 'POST',
    body: payload,
  });
}

export async function createBillingSubscription(
  payload: SubscribeRequestPayload
): Promise<BillingSnapshot> {
  billingSnapshotCache = null;
  const snapshot = await authorizedBillingRequest<BillingSnapshot>('/api/billing/subscribe', {
    method: 'POST',
    body: payload,
  });
  billingSnapshotCache = { snapshot, cachedAt: Date.now() };
  return snapshot;
}

export async function reconcileMySubscription(): Promise<BillingSnapshot> {
  billingSnapshotCache = null;
  const snapshot = await authorizedBillingRequest<BillingSnapshot>('/api/billing/reconcile', {
    method: 'POST',
    body: {},
  });
  billingSnapshotCache = { snapshot, cachedAt: Date.now() };
  return snapshot;
}

export async function retryMyTransactionalEmails(): Promise<{
  attempted: number;
  sent: number;
  failed: number;
}> {
  return authorizedBillingRequest<{ attempted: number; sent: number; failed: number }>(
    '/api/billing/emails/retry',
    {
      method: 'POST',
      body: {},
    }
  );
}

export async function cancelMySubscription(payload: {
  mode: 'end_of_term' | 'immediate_or_early';
  confirmEarlyPenalty?: boolean;
  reason?: string;
}): Promise<{ snapshot: BillingSnapshot; message: string }> {
  billingSnapshotCache = null;
  const res = await authorizedBillingRequest<{ snapshot: BillingSnapshot; message: string }>(
    '/api/billing/cancel',
    {
      method: 'POST',
      body: payload,
    }
  );
  billingSnapshotCache = { snapshot: res.snapshot, cachedAt: Date.now() };
  return res;
}
