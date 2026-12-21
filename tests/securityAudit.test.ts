import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServerApp } from '../server';
import { InMemoryBillingStore } from '../server/billingStore';
import { AsaasClient, resolveAsaasConfig } from '../server/asaasClient';
import { BillingService } from '../server/billingService';
import {
  renderChargeGeneratedEmail,
  renderPaymentConfirmedEmail,
} from '../server/emailService';
import { sanitizeCsvCell, sanitizeExternalHttpsUrl } from '../src/utils/safeUrl';

const ROOT_DIR = path.resolve(process.cwd());

function makeUnsignedJwt(payloadObj: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${payload}.sig_mock`;
}

describe('Auditoria de Segurança Defensiva — IPCA Minha Casa', () => {
  describe('1. Proteção contra XSS, URLs inseguras, CRLF e CSV Formula Injection', () => {
    it('sanitizeExternalHttpsUrl permite apenas HTTPS válido e bloqueia protocolos perigosos', () => {
      expect(sanitizeExternalHttpsUrl('https://sandbox.asaas.com/i/pay_123')).toBe(
        'https://sandbox.asaas.com/i/pay_123'
      );
      expect(sanitizeExternalHttpsUrl('javascript:alert(1)')).toBeNull();
      expect(sanitizeExternalHttpsUrl('JAVASCRIPT:alert(document.cookie)')).toBeNull();
      expect(sanitizeExternalHttpsUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(sanitizeExternalHttpsUrl('http://insecure.example.com/invoice')).toBeNull();
      expect(sanitizeExternalHttpsUrl('https://evil.com/path\r\nX-Injected: 1')).toBeNull();
      expect(sanitizeExternalHttpsUrl('')).toBeNull();
      expect(sanitizeExternalHttpsUrl(null)).toBeNull();
    });

    it('sanitizeCsvCell neutraliza fórmulas perigosas (=, +, -, @, TAB, CR) na exportação CSV', () => {
      expect(sanitizeCsvCell("=cmd|'/C calc'!A0")).toBe(`"'=cmd|'/C calc'!A0"`);
      expect(sanitizeCsvCell('+SUM(A1:A2)')).toBe(`"'+SUM(A1:A2)"`);
      expect(sanitizeCsvCell('-2+3')).toBe(`"'-2+3"`);
      expect(sanitizeCsvCell('@HYPERLINK("http://evil")')).toBe(
        `"'@HYPERLINK(""http://evil"")"`
      );
      expect(sanitizeCsvCell('\t=1+1')).toBe(`"'\t=1+1"`);
      expect(sanitizeCsvCell('Arroz Integral 5kg')).toBe('"Arroz Integral 5kg"');
    });

    it('Templates de e-mail transacional escapam HTML e removem caracteres CRLF de assunto/nome', () => {
      const chargeMail = renderChargeGeneratedEmail({
        toName: '<b>Invasor</b>\r\nBcc: victim@evil.com',
        toEmail: 'cliente@exemplo.com',
        planName: 'Plano Mensal\r\nSubject: Fake',
        amount: 39.9,
        paymentUrl: 'javascript:alert(1)',
        platformUrl: 'https://ipcamc.com.br',
      });
      expect(chargeMail.subject).not.toContain('\r');
      expect(chargeMail.subject).not.toContain('\n');
      expect(chargeMail.html).toContain('&lt;b&gt;Invasor&lt;/b&gt;');
      expect(chargeMail.html).not.toContain('javascript:alert(1)');
      expect(chargeMail.html).toContain('https://ipcamc.com.br/checkout');

      const confirmedMail = renderPaymentConfirmedEmail({
        toName: '<img src=x onerror=alert(1)>',
        toEmail: 'cliente@exemplo.com',
        planName: 'Plano Anual\nInjected',
        amount: 29.9,
        platformUrl: 'https://ipcamc.com.br',
      });
      expect(confirmedMail.subject).not.toContain('\n');
      expect(confirmedMail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });
  });

  describe('2. Segurança de Cabeçalhos, Vercel, Source Maps e Firestore Rules', () => {
    it('vercel.json define headers de segurança obrigatórios e no-store para /api/*', () => {
      const vercelCfg = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf-8')
      ) as {
        headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
      };

      expect(Array.isArray(vercelCfg.headers)).toBe(true);
      const globalRule = vercelCfg.headers?.find((h) => h.source === '/(.*)');
      expect(globalRule).toBeDefined();

      const headerMap = new Map(globalRule!.headers.map((h) => [h.key.toLowerCase(), h.value]));
      expect(headerMap.get('strict-transport-security')).toContain('max-age=31536000');
      expect(headerMap.get('x-content-type-options')).toBe('nosniff');
      expect(headerMap.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(headerMap.get('permissions-policy')).toContain('camera=()');
      expect(headerMap.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
      expect(headerMap.get('content-security-policy')).toContain("object-src 'none'");
      expect(headerMap.get('content-security-policy')).toContain('upgrade-insecure-requests');

      const apiRule = vercelCfg.headers?.find((h) => h.source === '/api/(.*)');
      expect(apiRule).toBeDefined();
      const apiCache = apiRule!.headers.find((h) => h.key.toLowerCase() === 'cache-control')?.value;
      expect(apiCache).toContain('no-store');
    });

    it('vite.config.ts desabilita explicitamente source maps em produção', () => {
      const viteConfig = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.ts'), 'utf-8');
      expect(viteConfig).toContain('sourcemap: false');
    });

    it('firestore.rules restringe avatarUrl a HTTPS e bloqueia rateLimitWindows ao cliente', () => {
      const rules = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf-8');
      expect(rules).toContain("data.avatarUrl.matches('^$|^https://.*')");
      expect(rules).toContain('match /rateLimitWindows/{windowId}');
    });
  });

  describe('3. Controles de API: Autenticação, IDOR, CORS, Rate Limit Distribuído e Health Sanitizado', () => {
    let server: http.Server;
    let baseUrl: string;
    let store: InMemoryBillingStore;
    const calledDeleteUrls: string[] = [];
    const canceledAsaasSubs: string[] = [];

    const mockAuthFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('identitytoolkit.googleapis.com/v1/accounts:lookup')) {
        const body = JSON.parse(String(init?.body || '{}')) as { idToken?: string };
        if (body.idToken === 'token_user_a') {
          return new Response(
            JSON.stringify({
              users: [{ localId: 'uid_user_a', email: 'a@teste.com', emailVerified: true }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (body.idToken === 'token_user_b') {
          return new Response(
            JSON.stringify({
              users: [{ localId: 'uid_user_b', email: 'b@teste.com', emailVerified: true }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (body.idToken?.startsWith('eyJ')) {
          return new Response(
            JSON.stringify({
              users: [
                {
                  localId: 'uid_delete_target',
                  email: 'del@teste.com',
                  emailVerified: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { message: 'INVALID_ID_TOKEN' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('identitytoolkit.googleapis.com/v1/accounts:delete')) {
        return new Response(JSON.stringify({ kind: 'identitytoolkit#DeleteAccountResponse' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('asaas.com') && url.includes('/subscriptions/') && method === 'DELETE') {
        const subId = url.split('/subscriptions/')[1]?.split('?')[0] || '';
        canceledAsaasSubs.push(subId);
        return new Response(JSON.stringify({ deleted: true, id: subId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('firestore.googleapis.com/v1/')) {
        if (method === 'GET' && url.includes('/basketItems')) {
          // Simula resposta contendo 1 doc legítimo do titular e 2 caminhos maliciosos (IDOR/traversal)
          return new Response(
            JSON.stringify({
              documents: [
                {
                  name: 'projects/p/databases/d/documents/users/uid_delete_target/basketItems/item_legit',
                },
                {
                  name: 'projects/p/databases/d/documents/users/uid_victim/basketItems/item_other',
                },
                {
                  name: 'projects/p/databases/d/documents/users/uid_delete_target/basketItems/../../admin',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (method === 'GET') {
          return new Response(JSON.stringify({ documents: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (method === 'DELETE') {
          calledDeleteUrls.push(url);
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }

      return new Response('{}', { status: 404 });
    };

    beforeEach(async () => {
      calledDeleteUrls.length = 0;
      canceledAsaasSubs.length = 0;
      store = new InMemoryBillingStore('Firestore Admin indisponível: PERMISSION_DENIED on key');

      const app = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        fetchImpl: mockAuthFetch,
        billingStore: store,
        billingEnv: {
          ASAAS_ENV: 'sandbox',
          ASAAS_API_KEY: '$aact_hmlg_test_security_audit_only',
          ASAAS_WEBHOOK_TOKEN: 'whsec_audit_secret_token_999',
          ASAAS_WITHDRAWAL_WEBHOOK_TOKEN: 'whsec_withdrawal_secret_999',
        },
        apiRateLimitMax: 20,
        privacyRateLimitMax: 5,
      });

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('Bloqueia todas as rotas protegidas sem Bearer token (401)', async () => {
      const protectedCalls = [
        { method: 'GET', path: '/api/billing/me' },
        { method: 'POST', path: '/api/billing/orders' },
        { method: 'POST', path: '/api/billing/subscribe' },
        { method: 'POST', path: '/api/billing/coupons/validate' },
        { method: 'POST', path: '/api/billing/reconcile' },
        { method: 'POST', path: '/api/billing/cancel' },
        { method: 'POST', path: '/api/billing/emails/retry' },
        { method: 'POST', path: '/api/privacy/delete-account' },
      ];

      for (const req of protectedCalls) {
        const res = await fetch(`${baseUrl}${req.path}`, {
          method: req.method,
          headers: { 'Content-Type': 'application/json' },
          body: req.method === 'POST' ? '{}' : undefined,
        });
        expect(res.status, `Esperado 401 em ${req.method} ${req.path}`).toBe(401);
      }
    });

    it('Bloqueia origens cross-site não autorizadas pela política CORS (403)', async () => {
      const res = await fetch(`${baseUrl}/api/billing/plans`, {
        headers: { Origin: 'https://evil-attacker.example' },
      });
      expect(res.status).toBe(403);
    });

    it('Sanitiza /api/billing/health para não expor mensagens internas de IAM ou env vars', async () => {
      const res = await fetch(`${baseUrl}/api/billing/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('PERMISSION_DENIED');
      expect(JSON.stringify(body)).not.toContain('FIREBASE_SERVICE_ACCOUNT');
    });

    it('Isola dados entre usuários (anti-IDOR) em /api/billing/me', async () => {
      const nowIso = new Date().toISOString();
      await store.saveUserSubscription('uid_user_a', {
        id: 'subscription',
        userId: 'uid_user_a',
        planId: 'monthly',
        planName: 'Plano Mensal',
        cycle: 'MONTHLY',
        status: 'active',
        billingType: 'PIX',
        monthlyValue: 39.9,
        paidCyclesCount: 1,
        asaasCustomerId: 'cus_user_a',
        asaasSubscriptionId: 'sub_user_a',
        contractedAt: nowIso,
        termsAcceptedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        history: [],
      });

      const resB = await fetch(`${baseUrl}/api/billing/me`, {
        headers: { Authorization: 'Bearer token_user_b' },
      });
      expect(resB.status).toBe(200);
      const snapB = (await resB.json()) as {
        subscription: unknown;
        access: { hasPremiumAccess: boolean };
      };
      expect(snapB.subscription).toBeNull();
      expect(snapB.access.hasPremiumAccess).toBe(false);
    });

    it('Aplica rate limiting distribuído em /api/billing/reconcile e retorna 429 ao exceder limite', async () => {
      const rlStore = new InMemoryBillingStore();
      const rlApp = await createServerApp({
        enableVite: false,
        enableStaticDist: false,
        fetchImpl: mockAuthFetch,
        billingStore: rlStore,
        apiRateLimitMax: 2,
      });
      let rlServer: http.Server | null = null;
      let rlUrl = '';
      await new Promise<void>((resolve) => {
        rlServer = rlApp.listen(0, '127.0.0.1', () => {
          rlUrl = `http://127.0.0.1:${(rlServer!.address() as AddressInfo).port}`;
          resolve();
        });
      });

      try {
        const statuses: number[] = [];
        for (let i = 0; i < 3; i++) {
          const res = await fetch(`${rlUrl}/api/billing/reconcile`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token_user_a',
            },
            body: '{}',
          });
          statuses.push(res.status);
        }
        expect(statuses[2]).toBe(429);
      } finally {
        if (rlServer) {
          await new Promise<void>((resolve) => rlServer!.close(() => resolve()));
        }
      }
    });

    it('Exclusão de conta falha fechada (401) se auth_time e lastLoginAt estiverem ausentes', async () => {
      const tokenWithoutAuthTime = makeUnsignedJwt({ sub: 'uid_delete_target' });
      const res = await fetch(`${baseUrl}/api/privacy/delete-account`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenWithoutAuthTime}`,
        },
        body: JSON.stringify({ confirmDeletion: true }),
      });
      expect(res.status).toBe(401);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe('REQUIRES_RECENT_LOGIN');
    });

    it('Exclusão de conta valida estritamente o caminho Firestore (bloqueia traversal/cross-user) e cancela assinatura Asaas ativa', async () => {
      const nowIso = new Date().toISOString();
      await store.saveUserSubscription('uid_delete_target', {
        id: 'subscription',
        userId: 'uid_delete_target',
        planId: 'monthly',
        planName: 'Plano Mensal',
        cycle: 'MONTHLY',
        status: 'active',
        billingType: 'PIX',
        monthlyValue: 39.9,
        paidCyclesCount: 1,
        asaasCustomerId: 'cus_del_1',
        asaasSubscriptionId: 'sub_del_active_1',
        contractedAt: nowIso,
        termsAcceptedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        history: [],
      });

      const freshToken = makeUnsignedJwt({
        sub: 'uid_delete_target',
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      const res = await fetch(`${baseUrl}/api/privacy/delete-account`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({ confirmDeletion: true }),
      });
      expect(res.status).toBe(200);

      // Garante que apenas o documento legítimo do titular foi apagado (nunca uid_victim nem traversal)
      expect(calledDeleteUrls.some((u) => u.includes('/users/uid_delete_target/basketItems/item_legit'))).toBe(
        true
      );
      expect(calledDeleteUrls.some((u) => u.includes('uid_victim'))).toBe(false);
      expect(calledDeleteUrls.some((u) => u.includes('..'))).toBe(false);

      // Garante que a assinatura ativa no Asaas foi cancelada antes da remoção de dados
      expect(canceledAsaasSubs).toContain('sub_del_active_1');
    });
  });

  describe('4. Integridade de Webhooks Asaas e Sanitização de Links de Pagamento', () => {
    it('Ignora evento webhook com customerId divergente (proteção cross-account) e sanitiza invoiceUrl insegura', async () => {
      const store = new InMemoryBillingStore();
      const env = {
        ASAAS_ENV: 'sandbox',
        ASAAS_API_KEY: '$aact_hmlg_test_only',
        ASAAS_WEBHOOK_TOKEN: 'whsec_test_123456',
      };
      const asaas = new AsaasClient(resolveAsaasConfig(env));
      const service = new BillingService(store, asaas, env);

      const nowIso = new Date().toISOString();
      await store.saveUserSubscription('uid_victim', {
        id: 'subscription',
        userId: 'uid_victim',
        planId: 'monthly',
        planName: 'Plano Mensal',
        cycle: 'MONTHLY',
        status: 'pending_payment',
        billingType: 'PIX',
        monthlyValue: 39.9,
        paidCyclesCount: 0,
        asaasCustomerId: 'cus_legit_victim',
        asaasSubscriptionId: 'sub_legit_victim',
        contractedAt: nowIso,
        termsAcceptedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        history: [],
      });
      await store.mapSubscriptionToUid('sub_legit_victim', 'uid_victim');

      // 1) Token inválido rejeitado (401)
      await expect(
        service.processWebhookEvent({
          providedToken: 'wrong_token',
          payload: { id: 'evt_bad_1', event: 'PAYMENT_CONFIRMED' },
        })
      ).rejects.toThrow();

      // 2) Payload com customerId divergente deve ser ignorado sem liberar Premium
      const mismatchRes = await service.processWebhookEvent({
        providedToken: 'whsec_test_123456',
        payload: {
          id: 'evt_mismatch_1',
          event: 'PAYMENT_CONFIRMED',
          payment: {
            id: 'pay_forged_1',
            subscription: 'sub_legit_victim',
            customer: 'cus_attacker_other',
            status: 'CONFIRMED',
            value: 39.9,
            billingType: 'PIX',
            dueDate: '2026-12-30',
          },
        },
      });
      expect(mismatchRes.ignored).toBe(true);
      const snapAfterMismatch = await service.getBillingSnapshot('uid_victim');
      expect(snapAfterMismatch.access.hasPremiumAccess).toBe(false);

      // 3) Payload legítimo com invoiceUrl javascript: deve descartar a URL insegura
      const legitRes = await service.processWebhookEvent({
        providedToken: 'whsec_test_123456',
        payload: {
          id: 'evt_legit_xss_url',
          event: 'PAYMENT_CREATED',
          payment: {
            id: 'pay_legit_2',
            subscription: 'sub_legit_victim',
            customer: 'cus_legit_victim',
            status: 'PENDING',
            value: 39.9,
            billingType: 'PIX',
            dueDate: '2026-12-30',
            invoiceUrl: 'javascript:alert(1)',
            bankSlipUrl: 'http://insecure.example/boleto.pdf',
          },
        },
      });
      expect(legitRes.ok).toBe(true);
      const payments = await store.listUserPayments('uid_victim');
      const savedPay = payments.find((p) => p.id === 'pay_legit_2');
      expect(savedPay?.invoiceUrl).toBeNull();
      expect(savedPay?.bankSlipUrl).toBeNull();
    });
  });
});
