import type { BillingEnvironment, BillingPaymentMethod } from '../src/types/index.js';

export type AsaasKeyEnvironment = 'sandbox' | 'production' | 'custom' | 'none';

export interface AsaasClientConfig {
  apiKey: string;
  baseUrl: string;
  environment: BillingEnvironment;
  webhookToken: string;
  withdrawalWebhookToken: string;
  walletId: string;
  keyEnvironment: AsaasKeyEnvironment;
  configurationError: string | null;
}

export interface AsaasCustomerPayload {
  name: string;
  email: string;
  cpfCnpj: string;
  mobilePhone?: string;
  phone?: string;
  postalCode?: string;
  addressNumber?: string;
  externalReference: string;
}

export interface AsaasCustomerResponse {
  id: string;
  name: string;
  email: string;
  cpfCnpj?: string;
  externalReference?: string;
}

export interface AsaasCreditCardInput {
  holderName: string;
  number: string;
  expiryMonth: string;
  expiryYear: string;
  ccv: string;
}

export interface AsaasCreditCardHolderInfo {
  name: string;
  email: string;
  cpfCnpj: string;
  postalCode: string;
  addressNumber: string;
  phone: string;
  mobilePhone?: string;
}

export interface AsaasTokenizeResponse {
  creditCardNumber: string;
  creditCardBrand: string;
  creditCardToken: string;
}

export interface AsaasSubscriptionResponse {
  id: string;
  customer: string;
  billingType: BillingPaymentMethod;
  value: number;
  nextDueDate: string;
  cycle: string;
  status: string;
  maxPayments?: number | null;
  endDate?: string | null;
  description?: string;
  externalReference?: string;
}

export interface AsaasPaymentResponse {
  id: string;
  customer: string;
  subscription?: string;
  value: number;
  billingType: BillingPaymentMethod;
  status: string;
  dueDate: string;
  confirmedDate?: string | null;
  paymentDate?: string | null;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  externalReference?: string;
}

export interface AsaasPixQrCodeResponse {
  encodedImage: string;
  payload: string;
  expirationDate: string;
}

export interface AsaasBoletoIdentificationResponse {
  identificationField: string;
  nossoNumero?: string;
  barCode?: string;
}

export class AsaasApiError extends Error {
  public readonly statusCode: number;
  public readonly errors: Array<{ code?: string; description?: string }>;

  constructor(
    message: string,
    statusCode: number,
    errors: Array<{ code?: string; description?: string }> = []
  ) {
    super(message);
    this.name = 'AsaasApiError';
    this.statusCode = statusCode;
    this.errors = errors;
  }
}

export const ASAAS_SANDBOX_BASE_URL = 'https://api-sandbox.asaas.com/v3';
export const ASAAS_PRODUCTION_BASE_URL = 'https://api.asaas.com/v3';

function cleanEnvSecret(raw: string | undefined): string {
  if (!raw) return '';
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  // Normaliza escape comum de cifrão (\$aact_...) usado em arquivos .env e shells
  if (trimmed.startsWith('\\$')) {
    trimmed = trimmed.slice(1);
  }
  return trimmed;
}

function isPlaceholder(val: string | undefined): boolean {
  const trimmed = cleanEnvSecret(val);
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  return (
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_') ||
    upper.startsWith('SEU_') ||
    upper === 'CHANGE_ME'
  );
}

export function detectAsaasKeyEnvironment(apiKey: string): AsaasKeyEnvironment {
  if (!apiKey) return 'none';
  if (apiKey.startsWith('$aact_prod_')) return 'production';
  if (apiKey.startsWith('$aact_hmlg_')) return 'sandbox';
  return 'custom';
}

export function resolveAsaasConfig(env: NodeJS.ProcessEnv = process.env): AsaasClientConfig {
  const rawKey = cleanEnvSecret(env.ASAAS_API_KEY);
  const apiKey = isPlaceholder(rawKey) ? '' : rawKey;

  const rawWebhook = cleanEnvSecret(env.ASAAS_WEBHOOK_TOKEN);
  const webhookToken = isPlaceholder(rawWebhook) ? '' : rawWebhook;

  const rawWithdrawalWebhook = cleanEnvSecret(env.ASAAS_WITHDRAWAL_WEBHOOK_TOKEN);
  const withdrawalWebhookToken = isPlaceholder(rawWithdrawalWebhook) ? '' : rawWithdrawalWebhook;

  const rawWalletId = cleanEnvSecret(env.ASAAS_WALLET_ID);
  const walletId = isPlaceholder(rawWalletId) ? '' : rawWalletId;

  const rawBaseUrl = cleanEnvSecret(env.ASAAS_BASE_URL);
  const hasCustomBaseUrl = !isPlaceholder(rawBaseUrl);
  const keyEnvironment = detectAsaasKeyEnvironment(apiKey);

  let configurationError: string | null = null;

  // Deriva automaticamente o ambiente pelo prefixo oficial da chave ($aact_prod_ ou $aact_hmlg_)
  let environment: BillingEnvironment = keyEnvironment === 'production' ? 'production' : 'sandbox';
  let normalizedBaseUrl =
    environment === 'production' ? ASAAS_PRODUCTION_BASE_URL : ASAAS_SANDBOX_BASE_URL;

  if (hasCustomBaseUrl) {
    try {
      const parsed = new URL(rawBaseUrl);
      if (parsed.protocol !== 'https:') {
        configurationError =
          'ASAAS_BASE_URL deve utilizar protocolo HTTPS oficial (https://api-sandbox.asaas.com/v3 ou https://api.asaas.com/v3).';
      } else {
        const cleanUrl = rawBaseUrl.replace(/\/+$/, '');
        const urlIsProduction =
          parsed.hostname === 'api.asaas.com' || parsed.hostname === 'www.asaas.com';
        environment = urlIsProduction ? 'production' : 'sandbox';
        normalizedBaseUrl = cleanUrl;
      }
    } catch {
      configurationError = 'ASAAS_BASE_URL informada não é uma URL válida.';
    }
  }

  if (!configurationError && apiKey && hasCustomBaseUrl) {
    if (keyEnvironment === 'production' && environment === 'sandbox') {
      configurationError =
        'Chave de API Asaas de Produção ($aact_prod_...) não pode ser usada com ASAAS_BASE_URL de Sandbox.';
    } else if (keyEnvironment === 'sandbox' && environment === 'production') {
      configurationError =
        'Chave de API Asaas de Sandbox ($aact_hmlg_...) não pode ser usada com ASAAS_BASE_URL de Produção.';
    }
  }

  if (
    !configurationError &&
    walletId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(walletId)
  ) {
    configurationError = 'ASAAS_WALLET_ID informada não corresponde a um UUID válido do Asaas.';
  }

  return {
    apiKey,
    baseUrl: normalizedBaseUrl,
    environment,
    webhookToken,
    withdrawalWebhookToken,
    walletId,
    keyEnvironment,
    configurationError,
  };
}

export class AsaasClient {
  private readonly config: AsaasClientConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: AsaasClientConfig = resolveAsaasConfig(), fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchImpl;
  }

  public isConfigured(): boolean {
    return Boolean(this.config.apiKey) && !this.config.configurationError;
  }

  public getConfigurationError(): string | null {
    return this.config.configurationError;
  }

  public getEnvironment(): BillingEnvironment {
    return this.config.environment;
  }

  public getBaseUrl(): string {
    return this.config.baseUrl;
  }

  public async verifyConnectivity(): Promise<{
    connected: boolean;
    environment: BillingEnvironment;
    baseUrl: string;
    statusCode?: number;
    error?: string;
  }> {
    if (this.config.configurationError) {
      return {
        connected: false,
        environment: this.config.environment,
        baseUrl: this.config.baseUrl,
        error: this.config.configurationError,
      };
    }
    if (!this.config.apiKey) {
      return {
        connected: false,
        environment: this.config.environment,
        baseUrl: this.config.baseUrl,
        error: 'ASAAS_API_KEY não configurada no servidor.',
      };
    }

    try {
      await this.request<{ data?: unknown[] }>('GET', '/customers?limit=1');
      return {
        connected: true,
        environment: this.config.environment,
        baseUrl: this.config.baseUrl,
        statusCode: 200,
      };
    } catch (err) {
      const apiErr = err instanceof AsaasApiError ? err : null;
      return {
        connected: false,
        environment: this.config.environment,
        baseUrl: this.config.baseUrl,
        statusCode: apiErr?.statusCode,
        error: err instanceof Error ? err.message : 'Falha ao conectar com a API do Asaas.',
      };
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (this.config.configurationError) {
      throw new AsaasApiError(this.config.configurationError, 503);
    }

    if (!this.config.apiKey) {
      throw new AsaasApiError(
        'Integração com o Asaas não configurada no servidor (ASAAS_API_KEY ausente). Defina as variáveis de ambiente do Asaas para habilitar cobranças reais.',
        503
      );
    }

    const url = `${this.config.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const res = await this.fetchFn(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        access_token: this.config.apiKey,
        'User-Agent': 'IPCA-Casa/1.0',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }

    if (!res.ok) {
      const apiErrors = Array.isArray(parsed.errors)
        ? (parsed.errors as Array<{ code?: string; description?: string }>)
        : [];
      const firstDesc = apiErrors[0]?.description;
      const fallbackMsg =
        res.status === 401
          ? `Autenticação rejeitada pelo Asaas (${this.config.environment}). Verifique se a chave ASAAS_API_KEY corresponde ao ambiente configurado (${this.config.baseUrl}).`
          : `Erro retornado pelo processador de pagamentos (HTTP ${res.status}).`;
      throw new AsaasApiError(firstDesc || fallbackMsg, res.status, apiErrors);
    }

    return parsed as unknown as T;
  }

  public async findOrCreateCustomer(payload: AsaasCustomerPayload): Promise<AsaasCustomerResponse> {
    const cleanCpfCnpj = payload.cpfCnpj.replace(/\D/g, '');
    const normalizedEmail = payload.email.trim().toLowerCase();
    const searchByRef = await this.request<{ data?: AsaasCustomerResponse[] }>(
      'GET',
      `/customers?externalReference=${encodeURIComponent(payload.externalReference)}&limit=1`
    );
    if (searchByRef.data && searchByRef.data[0]?.id) {
      return searchByRef.data[0];
    }

    const searchByDoc = await this.request<{ data?: AsaasCustomerResponse[] }>(
      'GET',
      `/customers?cpfCnpj=${encodeURIComponent(cleanCpfCnpj)}&limit=1`
    );
    if (searchByDoc.data && searchByDoc.data[0]?.id) {
      return searchByDoc.data[0];
    }

    return this.request<AsaasCustomerResponse>('POST', '/customers', {
      name: payload.name,
      email: normalizedEmail,
      cpfCnpj: cleanCpfCnpj,
      mobilePhone: payload.mobilePhone?.replace(/\D/g, ''),
      phone: payload.phone?.replace(/\D/g, ''),
      postalCode: payload.postalCode?.replace(/\D/g, ''),
      addressNumber: payload.addressNumber,
      externalReference: payload.externalReference,
      notificationDisabled: false,
    });
  }

  public async getCustomer(customerId: string): Promise<AsaasCustomerResponse> {
    return this.request<AsaasCustomerResponse>(
      'GET',
      `/customers/${encodeURIComponent(customerId)}`
    );
  }

  public async findCustomersByExternalReference(
    externalReference: string
  ): Promise<AsaasCustomerResponse[]> {
    const ref = externalReference.trim();
    if (!ref) return [];
    const resp = await this.request<{ data?: AsaasCustomerResponse[] }>(
      'GET',
      `/customers?externalReference=${encodeURIComponent(ref)}&limit=10`
    );
    return Array.isArray(resp.data) ? resp.data : [];
  }

  public async findCustomersByEmail(email: string): Promise<AsaasCustomerResponse[]> {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) return [];
    const resp = await this.request<{ data?: AsaasCustomerResponse[] }>(
      'GET',
      `/customers?email=${encodeURIComponent(normalized)}&limit=10`
    );
    return Array.isArray(resp.data) ? resp.data : [];
  }

  public async listSubscriptionsByCustomer(
    customerId: string
  ): Promise<{ data: AsaasSubscriptionResponse[] }> {
    const resp = await this.request<{ data?: AsaasSubscriptionResponse[] }>(
      'GET',
      `/subscriptions?customer=${encodeURIComponent(customerId)}&limit=20`
    );
    return { data: Array.isArray(resp.data) ? resp.data : [] };
  }

  public async listPaymentsByCustomer(
    customerId: string
  ): Promise<{ data: AsaasPaymentResponse[] }> {
    const resp = await this.request<{ data?: AsaasPaymentResponse[] }>(
      'GET',
      `/payments?customer=${encodeURIComponent(customerId)}&limit=50`
    );
    return { data: Array.isArray(resp.data) ? resp.data : [] };
  }

  public async tokenizeCreditCard(params: {
    customer: string;
    creditCard: AsaasCreditCardInput;
    creditCardHolderInfo: AsaasCreditCardHolderInfo;
    remoteIp: string;
  }): Promise<AsaasTokenizeResponse> {
    return this.request<AsaasTokenizeResponse>('POST', '/creditCard/tokenizeCreditCard', {
      customer: params.customer,
      creditCard: params.creditCard,
      creditCardHolderInfo: {
        ...params.creditCardHolderInfo,
        cpfCnpj: params.creditCardHolderInfo.cpfCnpj.replace(/\D/g, ''),
        postalCode: params.creditCardHolderInfo.postalCode.replace(/\D/g, ''),
        phone: params.creditCardHolderInfo.phone.replace(/\D/g, ''),
        mobilePhone: (params.creditCardHolderInfo.mobilePhone || params.creditCardHolderInfo.phone).replace(
          /\D/g,
          ''
        ),
      },
      remoteIp: params.remoteIp,
    });
  }

  public async createSubscription(params: {
    customer: string;
    billingType: BillingPaymentMethod;
    value: number;
    nextDueDate: string;
    cycle: 'MONTHLY';
    maxPayments?: number | null;
    description: string;
    externalReference: string;
    creditCardToken?: string;
    creditCardHolderInfo?: AsaasCreditCardHolderInfo;
    remoteIp?: string;
  }): Promise<AsaasSubscriptionResponse> {
    const body: Record<string, unknown> = {
      customer: params.customer,
      billingType: params.billingType,
      value: params.value,
      nextDueDate: params.nextDueDate,
      cycle: params.cycle,
      description: params.description,
      externalReference: params.externalReference,
    };

    if (typeof params.maxPayments === 'number' && params.maxPayments > 0) {
      body.maxPayments = params.maxPayments;
    }

    if (params.billingType === 'CREDIT_CARD' && params.creditCardToken) {
      body.creditCardToken = params.creditCardToken;
      if (params.creditCardHolderInfo) {
        body.creditCardHolderInfo = {
          ...params.creditCardHolderInfo,
          cpfCnpj: params.creditCardHolderInfo.cpfCnpj.replace(/\D/g, ''),
          postalCode: params.creditCardHolderInfo.postalCode.replace(/\D/g, ''),
          phone: params.creditCardHolderInfo.phone.replace(/\D/g, ''),
          mobilePhone: (params.creditCardHolderInfo.mobilePhone || params.creditCardHolderInfo.phone).replace(
            /\D/g,
            ''
          ),
        };
      }
      if (params.remoteIp) {
        body.remoteIp = params.remoteIp;
      }
    }

    return this.request<AsaasSubscriptionResponse>('POST', '/subscriptions', body);
  }

  public async getSubscription(subscriptionId: string): Promise<AsaasSubscriptionResponse> {
    return this.request<AsaasSubscriptionResponse>(
      'GET',
      `/subscriptions/${encodeURIComponent(subscriptionId)}`
    );
  }

  public async listSubscriptionPayments(
    subscriptionId: string
  ): Promise<{ data: AsaasPaymentResponse[] }> {
    return this.request<{ data: AsaasPaymentResponse[] }>(
      'GET',
      `/subscriptions/${encodeURIComponent(subscriptionId)}/payments?limit=50`
    );
  }

  public async getPayment(paymentId: string): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>('GET', `/payments/${encodeURIComponent(paymentId)}`);
  }

  public async getPaymentPixQrCode(paymentId: string): Promise<AsaasPixQrCodeResponse> {
    return this.request<AsaasPixQrCodeResponse>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}/pixQrCode`
    );
  }

  public async getPaymentBoletoIdentificationField(
    paymentId: string
  ): Promise<AsaasBoletoIdentificationResponse> {
    return this.request<AsaasBoletoIdentificationResponse>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}/identificationField`
    );
  }

  public async updateSubscription(
    subscriptionId: string,
    params: {
      value: number;
      updatePendingPayments?: boolean;
      description?: string;
    }
  ): Promise<AsaasSubscriptionResponse> {
    const body: Record<string, unknown> = {
      value: params.value,
      updatePendingPayments: params.updatePendingPayments ?? false,
    };
    if (params.description) {
      body.description = params.description;
    }
    return this.request<AsaasSubscriptionResponse>(
      'PUT',
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      body
    );
  }

  public async cancelSubscription(subscriptionId: string): Promise<{ deleted?: boolean; id?: string }> {
    return this.request<{ deleted?: boolean; id?: string }>(
      'DELETE',
      `/subscriptions/${encodeURIComponent(subscriptionId)}`
    );
  }
}
