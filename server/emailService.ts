import type {
  BillingPaymentMethod,
  TransactionalEmailRecord,
  TransactionalEmailTemplate,
} from '../src/types/index.js';
import type { BillingStore } from './billingStore.js';

export interface EmailMessagePayload {
  to: string;
  toName: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}

export interface EmailSendResult {
  provider: string;
  messageId: string | null;
}

export interface EmailTransport {
  readonly providerName: string;
  isConfigured(): boolean;
  send(message: EmailMessagePayload): Promise<EmailSendResult>;
}

export interface ChargeGeneratedEmailInput {
  userId: string;
  toEmail: string;
  toName: string;
  orderId: string;
  asaasSubscriptionId?: string | null;
  asaasPaymentId: string;
  planName: string;
  amount: number;
  originalAmount?: number | null;
  discountAmount?: number | null;
  couponCode?: string | null;
  dueDate?: string | null;
  billingType?: BillingPaymentMethod | null;
  paymentUrl?: string | null;
  platformUrl?: string | null;
}

export interface PaymentConfirmedEmailInput {
  userId: string;
  toEmail: string;
  toName: string;
  orderId?: string | null;
  asaasSubscriptionId?: string | null;
  asaasPaymentId: string;
  planName: string;
  amount: number;
  confirmedAt?: string | null;
  platformUrl?: string | null;
}

export interface TransactionalEmailDispatchResult {
  ok: boolean;
  skippedDuplicate?: boolean;
  skippedUnconfigured?: boolean;
  record: TransactionalEmailRecord;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHeaderControlChars(raw: string): string {
  return String(raw || '').replace(/[\r\n\u0000-\u001F\u007F]+/g, ' ').trim();
}

function sanitizeSafeHttpUrl(raw: string | null | undefined, fallback: string): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (!candidate || /[\u0000-\u001F\u007F]/.test(candidate)) return fallback;
  try {
    const parsed = new URL(candidate);
    const isProd = process.env.NODE_ENV === 'production';
    if (parsed.protocol === 'https:' || (!isProd && parsed.protocol === 'http:')) {
      return parsed.toString();
    }
  } catch {
    // fallback seguro
  }
  return fallback;
}

function formatBRLServer(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `R$ ${safe.toFixed(2).replace('.', ',')}`;
}

function formatDateBRServer(iso: string | null | undefined): string {
  if (!iso) return 'Hoje';
  const match = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(iso);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatBillingTypeLabel(method: BillingPaymentMethod | null | undefined): string {
  if (method === 'PIX') return 'Pix';
  if (method === 'CREDIT_CARD') return 'Cartão de Crédito';
  if (method === 'BOLETO') return 'Boleto Bancário';
  return 'Cobrança Asaas';
}

export function resolvePublicPlatformUrl(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [env.VITE_SITE_URL, env.APP_URL];
  for (const item of candidates) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed || trimmed.startsWith('MY_')) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // ignora URL inválida
    }
  }
  return 'https://ipcamc.com.br';
}

export function sanitizeEmailDispatchId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  return cleaned || `email_${Date.now()}`;
}

export function buildChargeGeneratedDispatchId(asaasPaymentId: string, orderId?: string): string {
  const key = asaasPaymentId?.trim() || orderId?.trim() || String(Date.now());
  return sanitizeEmailDispatchId(`email_charge_${key}`);
}

export function buildPaymentConfirmedDispatchId(asaasPaymentId: string): string {
  return sanitizeEmailDispatchId(`email_confirmed_${asaasPaymentId}`);
}

export function renderChargeGeneratedEmail(input: {
  toName: string;
  toEmail: string;
  planName: string;
  amount: number;
  originalAmount?: number | null;
  discountAmount?: number | null;
  couponCode?: string | null;
  dueDate?: string | null;
  billingType?: BillingPaymentMethod | null;
  paymentUrl?: string | null;
  platformUrl: string;
}): { subject: string; html: string; text: string } {
  const safeName = stripHeaderControlChars(input.toName) || 'Cliente';
  const safePlanName = stripHeaderControlChars(input.planName) || 'Plano IPCA Minha Casa';
  const baseUrl = sanitizeSafeHttpUrl(input.platformUrl, 'https://ipcamc.com.br').replace(/\/+$/, '');
  const checkoutUrl = `${baseUrl}/checkout`;
  const directPayUrl = sanitizeSafeHttpUrl(input.paymentUrl, checkoutUrl);
  const amountLabel = formatBRLServer(input.amount);
  const dueDateLabel = formatDateBRServer(input.dueDate);
  const methodLabel = formatBillingTypeLabel(input.billingType);
  const hasDiscount =
    typeof input.discountAmount === 'number' &&
    input.discountAmount > 0 &&
    typeof input.originalAmount === 'number';

  const subject = `IPCA Minha Casa — Cobrança gerada para o ${safePlanName}`;

  const discountLineHtml = hasDiscount
    ? `<p style="margin:6px 0 0;font-size:13px;color:#006a61;">Desconto aplicado${input.couponCode ? ` (cupom <strong>${escapeHtml(input.couponCode)}</strong>)` : ''}: - ${escapeHtml(formatBRLServer(input.discountAmount!))} sobre ${escapeHtml(formatBRLServer(input.originalAmount!))}.</p>`
    : '';

  const discountLineText = hasDiscount
    ? `Desconto aplicado${input.couponCode ? ` (cupom ${input.couponCode})` : ''}: - ${formatBRLServer(input.discountAmount!)} sobre ${formatBRLServer(input.originalAmount!)}\n`
    : '';

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0b1c30;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #dce9ff;border-radius:16px;overflow:hidden;">
    <div style="background:#0b1c30;color:#ffffff;padding:22px 26px;">
      <p style="margin:0;font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#86f2e4;font-weight:700;">IPCA Minha Casa</p>
      <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;">Sua cobrança foi gerada com sucesso</h1>
    </div>
    <div style="padding:26px;">
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;">Olá, <strong>${escapeHtml(safeName)}</strong>!</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#45464d;">
        Confirmamos que a sua cobrança foi gerada e vinculada com segurança à sua conta <strong>${escapeHtml(input.toEmail)}</strong>.
      </p>
      <div style="background:#eff4ff;border:1px solid #dce9ff;border-radius:12px;padding:16px 18px;margin:0 0 20px;">
        <p style="margin:0 0 6px;font-size:13px;"><strong>Plano selecionado:</strong> ${escapeHtml(input.planName)}</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Valor da cobrança:</strong> ${escapeHtml(amountLabel)}</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Forma de pagamento:</strong> ${escapeHtml(methodLabel)}</p>
        <p style="margin:0;font-size:13px;"><strong>Vencimento:</strong> ${escapeHtml(dueDateLabel)}</p>
        ${discountLineHtml}
      </div>
      <div style="margin:0 0 18px;">
        <a href="${escapeHtml(directPayUrl)}" style="display:inline-block;background:#006a61;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;">
          Pagar ou Continuar Contratação
        </a>
      </div>
      ${
        directPayUrl !== checkoutUrl
          ? `<p style="margin:0 0 16px;font-size:12px;color:#45464d;">Você também pode retomar o checkout autenticado a qualquer momento em: <a href="${escapeHtml(checkoutUrl)}" style="color:#006a61;">${escapeHtml(checkoutUrl)}</a></p>`
          : ''
      }
      <div style="border-top:1px solid #eff4ff;padding-top:14px;font-size:12px;color:#45464d;line-height:1.6;">
        <p style="margin:0;"><strong>Importante:</strong> o acesso completo (Premium) ao IPCA Minha Casa será liberado automaticamente assim que o pagamento for confirmado oficialmente pelo gateway Asaas.</p>
      </div>
    </div>
  </div>
</body>
</html>`;

  const text = [
    `Olá, ${safeName}!`,
    '',
    `Sua cobrança no IPCA Minha Casa foi gerada com sucesso e vinculada à sua conta (${input.toEmail}).`,
    '',
    `Plano selecionado: ${input.planName}`,
    `Valor: ${amountLabel}`,
    `Forma de pagamento: ${methodLabel}`,
    `Vencimento: ${dueDateLabel}`,
    discountLineText.trim(),
    '',
    `Link seguro para pagar ou continuar o processo: ${directPayUrl}`,
    directPayUrl !== checkoutUrl ? `Retomar checkout na plataforma: ${checkoutUrl}` : '',
    '',
    'Importante: o acesso Premium ao sistema será liberado automaticamente após a confirmação oficial do pagamento.',
  ]
    .filter((line) => line !== undefined && line !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

  return { subject, html, text };
}

export function renderPaymentConfirmedEmail(input: {
  toName: string;
  toEmail: string;
  planName: string;
  amount: number;
  platformUrl: string;
}): { subject: string; html: string; text: string } {
  const safeName = stripHeaderControlChars(input.toName) || 'Cliente';
  const safePlanName = stripHeaderControlChars(input.planName) || 'Plano IPCA Minha Casa';
  const baseUrl = sanitizeSafeHttpUrl(input.platformUrl, 'https://ipcamc.com.br').replace(/\/+$/, '');
  const panelUrl = `${baseUrl}/painel/visao-geral`;
  const loginUrl = `${baseUrl}/login`;
  const recoverUrl = `${baseUrl}/recuperar-senha`;
  const amountLabel = formatBRLServer(input.amount);

  const subject = `IPCA Minha Casa — Pagamento confirmado! Seu acesso ao ${safePlanName} está liberado`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0b1c30;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #dce9ff;border-radius:16px;overflow:hidden;">
    <div style="background:#006a61;color:#ffffff;padding:22px 26px;">
      <p style="margin:0;font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#86f2e4;font-weight:700;">IPCA Minha Casa</p>
      <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;">Pagamento aprovado e acesso liberado!</h1>
    </div>
    <div style="padding:26px;">
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;">Olá, <strong>${escapeHtml(safeName)}</strong>!</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#45464d;">
        Seu pagamento foi confirmado com sucesso e o seu acesso completo ao <strong>IPCA Minha Casa</strong> já está ativo.
      </p>
      <div style="background:#eff4ff;border:1px solid #dce9ff;border-radius:12px;padding:16px 18px;margin:0 0 20px;">
        <p style="margin:0 0 6px;font-size:13px;"><strong>Plano contratado:</strong> ${escapeHtml(input.planName)}</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Valor confirmado:</strong> ${escapeHtml(amountLabel)}</p>
        <p style="margin:0;font-size:13px;"><strong>Status da conta:</strong> Acesso Premium liberado</p>
      </div>
      <div style="margin:0 0 18px;">
        <a href="${escapeHtml(panelUrl)}" style="display:inline-block;background:#0b1c30;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;">
          Acessar o IPCA Minha Casa Agora
        </a>
      </div>
      <div style="background:#f8f9ff;border:1px solid #eff4ff;border-radius:12px;padding:14px 16px;font-size:12px;color:#45464d;line-height:1.6;">
        <p style="margin:0 0 6px;"><strong>Como entrar na sua conta (em qualquer navegador ou dispositivo):</strong></p>
        <p style="margin:0 0 6px;">Acesse <a href="${escapeHtml(loginUrl)}" style="color:#006a61;">${escapeHtml(loginUrl)}</a> e entre utilizando o e-mail cadastrado <strong>${escapeHtml(input.toEmail)}</strong> e a senha criada no momento do cadastro.</p>
        <p style="margin:0;">Se precisar redefinir sua senha no futuro, utilize <a href="${escapeHtml(recoverUrl)}" style="color:#006a61;">${escapeHtml(recoverUrl)}</a>.</p>
      </div>
    </div>
  </div>
</body>
</html>`;

  const text = [
    `Olá, ${safeName}!`,
    '',
    'Seu pagamento foi aprovado e o acesso completo ao IPCA Minha Casa já está liberado!',
    '',
    `Plano contratado: ${input.planName}`,
    `Valor confirmado: ${amountLabel}`,
    'Status: Acesso Premium liberado',
    '',
    `Acesse diretamente a plataforma: ${panelUrl}`,
    '',
    `Como entrar em qualquer dispositivo: acesse ${loginUrl} e informe seu e-mail cadastrado (${input.toEmail}) e a senha criada no cadastro.`,
    `Precisa redefinir a senha? Acesse ${recoverUrl}.`,
  ].join('\n');

  return { subject, html, text };
}

export class ResendEmailTransport implements EmailTransport {
  public readonly providerName = 'resend';
  private readonly apiKey: string;
  private readonly fromAddress: string;
  private readonly fetchImpl: typeof fetch;

  constructor(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
    this.apiKey = (env.RESEND_API_KEY || '').trim();
    this.fromAddress =
      (env.EMAIL_FROM || '').trim() || 'IPCA Minha Casa <onboarding@resend.dev>';
    this.fetchImpl = fetchImpl;
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && !this.apiKey.startsWith('MY_'));
  }

  public async send(message: EmailMessagePayload): Promise<EmailSendResult> {
    if (!this.isConfigured()) {
      throw new Error('RESEND_API_KEY não configurada no servidor.');
    }

    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': message.idempotencyKey,
      },
      body: JSON.stringify({
        from: this.fromAddress,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };

    if (!res.ok) {
      throw new Error(
        `Falha ao enviar e-mail via Resend (HTTP ${res.status}): ${data.message || data.name || 'Erro desconhecido'}`
      );
    }

    return {
      provider: this.providerName,
      messageId: typeof data.id === 'string' ? data.id : null,
    };
  }
}

export class TransactionalEmailService {
  private readonly store: BillingStore;
  private readonly transport: EmailTransport;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    store: BillingStore,
    transport?: EmailTransport,
    env: NodeJS.ProcessEnv = process.env,
    fetchImpl: typeof fetch = fetch
  ) {
    this.store = store;
    this.env = env;
    this.transport = transport ?? new ResendEmailTransport(env, fetchImpl);
  }

  public isConfigured(): boolean {
    return this.transport.isConfigured();
  }

  public getProviderName(): string {
    return this.transport.providerName;
  }

  public async sendChargeGeneratedEmail(
    input: ChargeGeneratedEmailInput
  ): Promise<TransactionalEmailDispatchResult> {
    const dispatchId = buildChargeGeneratedDispatchId(input.asaasPaymentId, input.orderId);
    const platformUrl = input.platformUrl || resolvePublicPlatformUrl(this.env);
    const rendered = renderChargeGeneratedEmail({
      toName: input.toName,
      toEmail: input.toEmail,
      planName: input.planName,
      amount: input.amount,
      originalAmount: input.originalAmount,
      discountAmount: input.discountAmount,
      couponCode: input.couponCode,
      dueDate: input.dueDate,
      billingType: input.billingType,
      paymentUrl: input.paymentUrl,
      platformUrl,
    });

    return this.dispatchIdempotently({
      dispatchId,
      template: 'charge_generated',
      userId: input.userId,
      toEmail: input.toEmail,
      toName: input.toName,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      orderId: input.orderId,
      asaasSubscriptionId: input.asaasSubscriptionId ?? null,
      asaasPaymentId: input.asaasPaymentId,
      payloadSnapshot: {
        planName: input.planName,
        amount: input.amount,
        dueDate: input.dueDate ?? null,
        paymentUrl: input.paymentUrl ?? null,
        platformUrl,
        billingType: input.billingType ?? null,
        couponCode: input.couponCode ?? null,
      },
    });
  }

  public async sendPaymentConfirmedEmail(
    input: PaymentConfirmedEmailInput
  ): Promise<TransactionalEmailDispatchResult> {
    const dispatchId = buildPaymentConfirmedDispatchId(input.asaasPaymentId);
    const platformUrl = input.platformUrl || resolvePublicPlatformUrl(this.env);
    const rendered = renderPaymentConfirmedEmail({
      toName: input.toName,
      toEmail: input.toEmail,
      planName: input.planName,
      amount: input.amount,
      platformUrl,
    });

    return this.dispatchIdempotently({
      dispatchId,
      template: 'payment_confirmed',
      userId: input.userId,
      toEmail: input.toEmail,
      toName: input.toName,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      orderId: input.orderId ?? null,
      asaasSubscriptionId: input.asaasSubscriptionId ?? null,
      asaasPaymentId: input.asaasPaymentId,
      payloadSnapshot: {
        planName: input.planName,
        amount: input.amount,
        dueDate: null,
        paymentUrl: null,
        platformUrl,
        billingType: null,
        couponCode: null,
      },
    });
  }

  public async retryDispatch(dispatchId: string): Promise<TransactionalEmailDispatchResult | null> {
    const existing = await this.store.getEmailDispatch(dispatchId);
    if (!existing) return null;
    if (existing.status === 'sent') {
      return { ok: true, skippedDuplicate: true, record: existing };
    }
    const snap = existing.payloadSnapshot;
    const platformUrl = snap?.platformUrl || resolvePublicPlatformUrl(this.env);

    if (existing.template === 'charge_generated') {
      return this.sendChargeGeneratedEmail({
        userId: existing.userId,
        toEmail: existing.toEmail,
        toName: existing.toName,
        orderId: existing.orderId || existing.id,
        asaasSubscriptionId: existing.asaasSubscriptionId,
        asaasPaymentId: existing.asaasPaymentId || existing.id,
        planName: snap?.planName || 'Plano IPCA Minha Casa',
        amount: snap?.amount ?? 0,
        couponCode: snap?.couponCode ?? null,
        dueDate: snap?.dueDate ?? null,
        billingType: snap?.billingType ?? null,
        paymentUrl: snap?.paymentUrl ?? null,
        platformUrl,
      });
    }

    return this.sendPaymentConfirmedEmail({
      userId: existing.userId,
      toEmail: existing.toEmail,
      toName: existing.toName,
      orderId: existing.orderId,
      asaasSubscriptionId: existing.asaasSubscriptionId,
      asaasPaymentId: existing.asaasPaymentId || existing.id,
      planName: snap?.planName || 'Plano IPCA Minha Casa',
      amount: snap?.amount ?? 0,
      platformUrl,
    });
  }

  public async retryFailedEmailsForUser(userId: string): Promise<{
    attempted: number;
    sent: number;
    failed: number;
  }> {
    const records = await this.store.listUserEmailDispatches(userId);
    const retryable = records.filter(
      (r) => r.status === 'failed' || r.status === 'skipped_unconfigured'
    );
    let sent = 0;
    let failed = 0;
    for (const item of retryable) {
      const outcome = await this.retryDispatch(item.id);
      if (outcome?.ok) {
        sent += 1;
      } else {
        failed += 1;
      }
    }
    return { attempted: retryable.length, sent, failed };
  }

  private async dispatchIdempotently(params: {
    dispatchId: string;
    template: TransactionalEmailTemplate;
    userId: string;
    toEmail: string;
    toName: string;
    subject: string;
    html: string;
    text: string;
    orderId: string | null;
    asaasSubscriptionId: string | null;
    asaasPaymentId: string | null;
    payloadSnapshot: TransactionalEmailRecord['payloadSnapshot'];
  }): Promise<TransactionalEmailDispatchResult> {
    const nowIso = new Date().toISOString();
    const existing = await this.store.getEmailDispatch(params.dispatchId);
    if (existing && existing.status === 'sent') {
      return { ok: true, skippedDuplicate: true, record: existing };
    }

    const baseRecord: TransactionalEmailRecord = {
      id: params.dispatchId,
      template: params.template,
      userId: params.userId,
      toEmail: params.toEmail.trim().toLowerCase(),
      toName: params.toName.trim() || 'Cliente',
      subject: params.subject,
      orderId: params.orderId,
      asaasSubscriptionId: params.asaasSubscriptionId,
      asaasPaymentId: params.asaasPaymentId,
      provider: this.transport.providerName,
      providerMessageId: existing?.providerMessageId ?? null,
      status: 'pending',
      attempts: (existing?.attempts ?? 0) + 1,
      lastAttemptAt: nowIso,
      sentAt: existing?.sentAt ?? null,
      lastError: null,
      payloadSnapshot: params.payloadSnapshot,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    if (!this.transport.isConfigured()) {
      const skippedRecord: TransactionalEmailRecord = {
        ...baseRecord,
        status: 'skipped_unconfigured',
        lastError:
          'Serviço de e-mail transacional não configurado no servidor (defina RESEND_API_KEY e EMAIL_FROM). Registro preservado para reprocessamento.',
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveEmailDispatch(skippedRecord).catch(() => undefined);
      return { ok: false, skippedUnconfigured: true, record: skippedRecord };
    }

    try {
      const sentResult = await this.transport.send({
        to: baseRecord.toEmail,
        toName: baseRecord.toName,
        subject: baseRecord.subject,
        html: params.html,
        text: params.text,
        idempotencyKey: params.dispatchId,
      });

      const sentRecord: TransactionalEmailRecord = {
        ...baseRecord,
        provider: sentResult.provider,
        providerMessageId: sentResult.messageId,
        status: 'sent',
        sentAt: new Date().toISOString(),
        lastError: null,
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveEmailDispatch(sentRecord).catch(() => undefined);
      return { ok: true, record: sentRecord };
    } catch (err) {
      const safeError =
        err instanceof Error
          ? err.message
              .replace(/re_[a-zA-Z0-9_]+/g, '[REDACTED]')
              .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
              .slice(0, 240)
          : 'Erro desconhecido ao enviar e-mail transacional';
      console.error(
        `[IPCA-Casa EmailService] Falha não bloqueante no envio (template=${params.template}, id=${params.dispatchId}): ${safeError}`
      );
      const failedRecord: TransactionalEmailRecord = {
        ...baseRecord,
        status: 'failed',
        lastError: safeError,
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveEmailDispatch(failedRecord).catch(() => undefined);
      return { ok: false, record: failedRecord };
    }
  }
}
