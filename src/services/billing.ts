import type {
  BillingPaymentMethod,
  BillingPlanId,
  BillingSnapshot,
  CheckoutOrderRecord,
  CouponBillingCycle,
  CouponValidationResponse,
} from '../types';
import { getFreshFirebaseIdToken } from '../lib/firebaseAuthOnly';

const PENDING_CHECKOUT_PLAN_KEY = 'ipca_casa_pending_checkout_plan_v1';
const PENDING_CHECKOUT_PLAN_TTL_MS = 24 * 60 * 60 * 1000;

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

async function authorizedBillingRequest<T>(
  path: string,
  options: { method: 'GET' | 'POST'; body?: unknown }
): Promise<T> {
  const maxAttempts = options.method === 'GET' ? 3 : 1;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const idToken = await getFreshFirebaseIdToken();
    if (!idToken) {
      throw new BillingApiError(
        'UNAUTHORIZED',
        'Faça login em sua conta antes de acessar sua assinatura.',
        401
      );
    }

    try {
      const res = await fetch(path, {
        method: options.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });

      const json = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      };

      if (!res.ok) {
        const apiErr = new BillingApiError(
          json.code || 'BILLING_REQUEST_FAILED',
          json.error || `Falha na operação de assinatura (HTTP ${res.status}).`,
          res.status
        );
        if (attempt < maxAttempts && (res.status >= 500 || res.status === 429)) {
          lastError = apiErr;
          await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
          continue;
        }
        throw apiErr;
      }

      return json as T;
    } catch (err) {
      if (err instanceof BillingApiError) {
        throw err;
      }
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
        continue;
      }
      throw new BillingApiError(
        'NETWORK_ERROR',
        'Não foi possível conectar ao servidor de assinaturas. Verifique sua conexão e tente novamente.',
        503
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new BillingApiError('BILLING_REQUEST_FAILED', 'Falha ao consultar assinatura.', 500);
}

export async function fetchBillingHealth(): Promise<BillingHealthInfo> {
  const res = await fetch('/api/billing/health', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new BillingApiError('HEALTH_ERROR', 'Não foi possível verificar o gateway de pagamentos.', res.status);
  }
  return (await res.json()) as BillingHealthInfo;
}

export async function fetchMyBillingSnapshot(): Promise<BillingSnapshot> {
  return authorizedBillingRequest<BillingSnapshot>('/api/billing/me', {
    method: 'GET',
  });
}

export async function createOrResumeCheckoutOrder(
  planId: BillingPlanId
): Promise<{ order: CheckoutOrderRecord | null; snapshot: BillingSnapshot }> {
  return authorizedBillingRequest<{ order: CheckoutOrderRecord | null; snapshot: BillingSnapshot }>(
    '/api/billing/orders',
    {
      method: 'POST',
      body: { planId },
    }
  );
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
  return authorizedBillingRequest<BillingSnapshot>('/api/billing/subscribe', {
    method: 'POST',
    body: payload,
  });
}

export async function reconcileMySubscription(): Promise<BillingSnapshot> {
  return authorizedBillingRequest<BillingSnapshot>('/api/billing/reconcile', {
    method: 'POST',
    body: {},
  });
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
  return authorizedBillingRequest<{ snapshot: BillingSnapshot; message: string }>(
    '/api/billing/cancel',
    {
      method: 'POST',
      body: payload,
    }
  );
}
