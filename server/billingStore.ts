import { cert, getApp, getApps, initializeApp, applicationDefault } from 'firebase-admin/app';
import { type Firestore, getFirestore } from 'firebase-admin/firestore';
import { firebaseConfig, isFirebaseConfigured } from '../src/lib/firebaseConfig.js';
import type { BillingPaymentRecord, SubscriptionRecord } from '../src/types/index.js';

export interface WebhookEventAuditRecord {
  eventId: string;
  eventType: string;
  paymentId?: string | null;
  subscriptionId?: string | null;
  userId?: string | null;
  processedAt: string;
}

export interface BillingStore {
  readonly mode: 'firestore_admin' | 'memory_fallback';
  readonly initError?: string | null;
  getUserSubscription(uid: string): Promise<SubscriptionRecord | null>;
  saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void>;
  listUserPayments(uid: string): Promise<BillingPaymentRecord[]>;
  upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void>;
  mapCustomerToUid(customerId: string, uid: string): Promise<void>;
  resolveUidByCustomer(customerId: string): Promise<string | null>;
  mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void>;
  resolveUidBySubscription(subscriptionId: string): Promise<string | null>;
  hasProcessedWebhookEvent(eventId: string): Promise<boolean>;
  markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean>;
  unmarkWebhookEvent(eventId: string): Promise<void>;
  deleteUserBillingData(uid: string): Promise<number>;
}

/**
 * Remove recursivamente chaves com valor `undefined` para evitar falhas de gravação no Firestore Admin SDK.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      clean[k] = sanitizeForFirestore(v);
    }
  }
  return clean as T;
}

export class InMemoryBillingStore implements BillingStore {
  public readonly mode = 'memory_fallback' as const;
  public readonly initError: string | null;
  private readonly subscriptions = new Map<string, SubscriptionRecord>();
  private readonly payments = new Map<string, Map<string, BillingPaymentRecord>>();
  private readonly customerMap = new Map<string, string>();
  private readonly subscriptionMap = new Map<string, string>();
  private readonly webhookEvents = new Map<string, WebhookEventAuditRecord>();

  constructor(initError: string | null = null) {
    this.initError = initError;
  }

  async getUserSubscription(uid: string): Promise<SubscriptionRecord | null> {
    const found = this.subscriptions.get(uid);
    return found ? structuredClone(found) : null;
  }

  async saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void> {
    this.subscriptions.set(uid, structuredClone(sanitizeForFirestore(record)));
  }

  async listUserPayments(uid: string): Promise<BillingPaymentRecord[]> {
    const map = this.payments.get(uid);
    if (!map) return [];
    return Array.from(map.values())
      .map((item) => structuredClone(item))
      .sort((a, b) => String(b.dueDate || '').localeCompare(String(a.dueDate || '')));
  }

  async upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void> {
    let map = this.payments.get(uid);
    if (!map) {
      map = new Map<string, BillingPaymentRecord>();
      this.payments.set(uid, map);
    }
    map.set(payment.id, structuredClone(sanitizeForFirestore(payment)));
  }

  async mapCustomerToUid(customerId: string, uid: string): Promise<void> {
    this.customerMap.set(customerId, uid);
  }

  async resolveUidByCustomer(customerId: string): Promise<string | null> {
    return this.customerMap.get(customerId) || null;
  }

  async mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void> {
    this.subscriptionMap.set(subscriptionId, uid);
  }

  async resolveUidBySubscription(subscriptionId: string): Promise<string | null> {
    return this.subscriptionMap.get(subscriptionId) || null;
  }

  async hasProcessedWebhookEvent(eventId: string): Promise<boolean> {
    return this.webhookEvents.has(eventId);
  }

  async markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean> {
    if (this.webhookEvents.has(record.eventId)) {
      return false;
    }
    this.webhookEvents.set(record.eventId, structuredClone(sanitizeForFirestore(record)));
    return true;
  }

  async unmarkWebhookEvent(eventId: string): Promise<void> {
    this.webhookEvents.delete(eventId);
  }

  async deleteUserBillingData(uid: string): Promise<number> {
    let removed = 0;
    const sub = this.subscriptions.get(uid);
    if (sub) {
      if (sub.asaasCustomerId) this.customerMap.delete(sub.asaasCustomerId);
      if (sub.asaasSubscriptionId) this.subscriptionMap.delete(sub.asaasSubscriptionId);
      this.subscriptions.delete(uid);
      removed += 1;
    }
    const payMap = this.payments.get(uid);
    if (payMap) {
      removed += payMap.size;
      this.payments.delete(uid);
    }
    return removed;
  }
}

function isFirestoreIamAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: number | string }).code;
  const msg = String((err as { message?: string }).message || '');
  return (
    code === 7 ||
    code === 16 ||
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    /PERMISSION_DENIED|UNAUTHENTICATED|Could not load the default credentials/i.test(msg)
  );
}

export class FirestoreAdminBillingStore implements BillingStore {
  private readonly db: Firestore;
  private readonly allowRuntimeFallback: boolean;
  private fallbackStore: InMemoryBillingStore | null = null;
  private runtimeWarning: string | null = null;

  constructor(
    db: Firestore,
    options?: { allowRuntimeFallbackOnPermissionDenied?: boolean }
  ) {
    this.db = db;
    this.allowRuntimeFallback = Boolean(options?.allowRuntimeFallbackOnPermissionDenied);
  }

  public get mode(): 'firestore_admin' | 'memory_fallback' {
    return this.fallbackStore ? 'memory_fallback' : 'firestore_admin';
  }

  public get initError(): string | null {
    return this.runtimeWarning;
  }

  private activateFallback(err: unknown): InMemoryBillingStore {
    if (!this.fallbackStore) {
      const safeMsg =
        err instanceof Error
          ? err.message.replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]').slice(0, 140)
          : 'PERMISSION_DENIED';
      this.runtimeWarning =
        'Firestore Admin sem permissão IAM neste ambiente preview; operando temporariamente em memória local.';
      console.warn(
        `[IPCA-Casa BillingStore] Firestore Admin retornou erro de permissão sob ADC implícito (${safeMsg}). Alternando para memória local neste ambiente.`
      );
      this.fallbackStore = new InMemoryBillingStore(this.runtimeWarning);
    }
    return this.fallbackStore;
  }

  private async runWithFallback<T>(
    adminOp: () => Promise<T>,
    fallbackOp: (mem: InMemoryBillingStore) => Promise<T>
  ): Promise<T> {
    if (this.fallbackStore) {
      return fallbackOp(this.fallbackStore);
    }
    try {
      return await adminOp();
    } catch (err) {
      if (this.allowRuntimeFallback && isFirestoreIamAuthError(err)) {
        return fallbackOp(this.activateFallback(err));
      }
      throw err;
    }
  }

  async getUserSubscription(uid: string): Promise<SubscriptionRecord | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`users/${uid}/billing/subscription`).get();
        if (!snap.exists) return null;
        return snap.data() as SubscriptionRecord;
      },
      (mem) => mem.getUserSubscription(uid)
    );
  }

  async saveUserSubscription(uid: string, record: SubscriptionRecord): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db
          .doc(`users/${uid}/billing/subscription`)
          .set(sanitizeForFirestore(record), { merge: false });
      },
      (mem) => mem.saveUserSubscription(uid, record)
    );
  }

  async listUserPayments(uid: string): Promise<BillingPaymentRecord[]> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db
          .collection(`users/${uid}/payments`)
          .orderBy('dueDate', 'desc')
          .limit(60)
          .get();
        return snap.docs.map((d) => d.data() as BillingPaymentRecord);
      },
      (mem) => mem.listUserPayments(uid)
    );
  }

  async upsertUserPayment(uid: string, payment: BillingPaymentRecord): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db
          .doc(`users/${uid}/payments/${payment.id}`)
          .set(sanitizeForFirestore(payment), { merge: true });
      },
      (mem) => mem.upsertUserPayment(uid, payment)
    );
  }

  async mapCustomerToUid(customerId: string, uid: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasCustomers/${customerId}`).set(
          {
            customerId,
            userId: uid,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      },
      (mem) => mem.mapCustomerToUid(customerId, uid)
    );
  }

  async resolveUidByCustomer(customerId: string): Promise<string | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasCustomers/${customerId}`).get();
        if (!snap.exists) return null;
        const data = snap.data() as { userId?: string } | undefined;
        return data?.userId || null;
      },
      (mem) => mem.resolveUidByCustomer(customerId)
    );
  }

  async mapSubscriptionToUid(subscriptionId: string, uid: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasSubscriptions/${subscriptionId}`).set(
          {
            subscriptionId,
            userId: uid,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      },
      (mem) => mem.mapSubscriptionToUid(subscriptionId, uid)
    );
  }

  async resolveUidBySubscription(subscriptionId: string): Promise<string | null> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasSubscriptions/${subscriptionId}`).get();
        if (!snap.exists) return null;
        const data = snap.data() as { userId?: string } | undefined;
        return data?.userId || null;
      },
      (mem) => mem.resolveUidBySubscription(subscriptionId)
    );
  }

  async hasProcessedWebhookEvent(eventId: string): Promise<boolean> {
    return this.runWithFallback(
      async () => {
        const snap = await this.db.doc(`asaasWebhookEvents/${eventId}`).get();
        return snap.exists;
      },
      (mem) => mem.hasProcessedWebhookEvent(eventId)
    );
  }

  async markWebhookEventProcessed(record: WebhookEventAuditRecord): Promise<boolean> {
    return this.runWithFallback(
      async () => {
        try {
          await this.db.doc(`asaasWebhookEvents/${record.eventId}`).create(sanitizeForFirestore(record));
          return true;
        } catch (err) {
          const code = (err as { code?: number | string })?.code;
          if (code === 6 || code === 'already-exists') {
            return false;
          }
          throw err;
        }
      },
      (mem) => mem.markWebhookEventProcessed(record)
    );
  }

  async unmarkWebhookEvent(eventId: string): Promise<void> {
    return this.runWithFallback(
      async () => {
        await this.db.doc(`asaasWebhookEvents/${eventId}`).delete();
      },
      (mem) => mem.unmarkWebhookEvent(eventId)
    );
  }

  async deleteUserBillingData(uid: string): Promise<number> {
    return this.runWithFallback(
      async () => {
        let deleted = 0;
        const subRef = this.db.doc(`users/${uid}/billing/subscription`);
        const subSnap = await subRef.get();
        if (subSnap.exists) {
          const subData = subSnap.data() as Partial<SubscriptionRecord> | undefined;
          if (subData?.asaasCustomerId) {
            await this.db.doc(`asaasCustomers/${subData.asaasCustomerId}`).delete().catch(() => undefined);
          }
          if (subData?.asaasSubscriptionId) {
            await this.db
              .doc(`asaasSubscriptions/${subData.asaasSubscriptionId}`)
              .delete()
              .catch(() => undefined);
          }
          await subRef.delete();
          deleted += 1;
        }

        const paymentsSnap = await this.db.collection(`users/${uid}/payments`).limit(200).get();
        if (!paymentsSnap.empty) {
          const batch = this.db.batch();
          paymentsSnap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
          deleted += paymentsSnap.size;
        }

        return deleted;
      },
      (mem) => mem.deleteUserBillingData(uid)
    );
  }
}

interface ParsedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function parseServiceAccountFromEnv(env: NodeJS.ProcessEnv): ParsedServiceAccount | null {
  const rawJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    const decoded =
      rawJson.startsWith('{') ? rawJson : Buffer.from(rawJson, 'base64').toString('utf8').trim();
    const parsed = JSON.parse(decoded) as {
      project_id?: string;
      projectId?: string;
      client_email?: string;
      clientEmail?: string;
      private_key?: string;
      privateKey?: string;
    };
    const clientEmail = (parsed.client_email || parsed.clientEmail || '').trim();
    const rawKey = (parsed.private_key || parsed.privateKey || '').trim();
    const projectId = (
      parsed.project_id ||
      parsed.projectId ||
      env.FIREBASE_PROJECT_ID ||
      firebaseConfig.projectId ||
      ''
    ).trim();

    if (!clientEmail || !rawKey || !projectId) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON incompleto (project_id, client_email ou private_key ausentes).');
    }

    return {
      projectId,
      clientEmail,
      privateKey: rawKey.replace(/\\n/g, '\n'),
    };
  }

  const clientEmail = env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = env.FIREBASE_PRIVATE_KEY?.trim();
  if (clientEmail && privateKey) {
    const projectId = (env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || '').trim();
    if (!projectId) {
      throw new Error('FIREBASE_PROJECT_ID ausente para inicialização do Firestore Admin.');
    }
    return {
      projectId,
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

export function createDefaultBillingStore(env: NodeJS.ProcessEnv = process.env): BillingStore {
  const isTest = Boolean(env.VITEST || env.NODE_ENV === 'test');
  if (isTest || !isFirebaseConfigured()) {
    return new InMemoryBillingStore(null);
  }

  const hasExplicitServiceAccountEnv = Boolean(
    env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      (env.FIREBASE_CLIENT_EMAIL?.trim() && env.FIREBASE_PRIVATE_KEY?.trim())
  );
  const hasAdcEnv = Boolean(env.GOOGLE_APPLICATION_CREDENTIALS || env.K_SERVICE);

  if (!hasExplicitServiceAccountEnv && !hasAdcEnv) {
    const warning = env.VERCEL
      ? 'Credenciais Admin do Firebase ausentes na Vercel (configure FIREBASE_SERVICE_ACCOUNT_JSON ou FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY para persistência permanente no Firestore).'
      : 'Persistência operando em memória local (credenciais Firebase Admin não configuradas neste ambiente).';
    if (env.VERCEL) {
      console.warn(`[IPCA-Casa BillingStore] ${warning}`);
    }
    return new InMemoryBillingStore(warning);
  }

  try {
    const serviceAccount = parseServiceAccountFromEnv(env);
    const projectId = serviceAccount?.projectId || env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId;
    const adminApp = getApps().length
      ? getApp()
      : serviceAccount
        ? initializeApp({
            credential: cert({
              projectId: serviceAccount.projectId,
              clientEmail: serviceAccount.clientEmail,
              privateKey: serviceAccount.privateKey,
            }),
            projectId,
          })
        : initializeApp({
            credential: applicationDefault(),
            projectId,
          });

    const dbId = (env.FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || '').trim();
    const adminDb =
      dbId && dbId !== '(default)' ? getFirestore(adminApp, dbId) : getFirestore(adminApp);
    return new FirestoreAdminBillingStore(adminDb, {
      allowRuntimeFallbackOnPermissionDenied: !serviceAccount && !env.VERCEL,
    });
  } catch (err) {
    const safeMsg =
      err instanceof Error ? err.message.replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED]').slice(0, 180) : 'erro desconhecido';
    console.warn(`[IPCA-Casa BillingStore] Fallback em memória (Admin SDK indisponível: ${safeMsg})`);
    return new InMemoryBillingStore(`Firestore Admin indisponível: ${safeMsg}`);
  }
}
