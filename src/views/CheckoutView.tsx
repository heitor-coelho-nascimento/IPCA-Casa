import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
  PAYMENT_METHOD_LABELS,
  formatBRL,
  isPaymentMethodAllowedForPlan,
} from '../config/billing';
import {
  BillingApiError,
  BillingHealthInfo,
  createBillingSubscription,
  createOrResumeCheckoutOrder,
  fetchMyBillingSnapshot,
  reconcileMySubscription,
  validateBillingCoupon,
} from '../services/billing';
import type {
  BillingPaymentMethod,
  BillingPaymentRecord,
  BillingPlanId,
  BillingSnapshot,
  CouponValidationResponse,
  UserAccount,
} from '../types';
import {
  detectCardBrand,
  digitsOnly,
  formatCardExpiry,
  formatCardNumber,
  formatCep,
  formatCpfCnpj,
  formatPhone,
  isCardExpiryValid,
  isValidCep,
  isValidCpfCnpj,
  isValidCvv,
  isValidLuhnCardNumber,
  isValidPhone,
} from '../utils/billingValidation';
import { formatIsoDateBR } from '../utils/dates';
import { sanitizeExternalHttpsUrl } from '../utils/safeUrl';

interface CheckoutViewProps {
  selectedPlanId: BillingPlanId;
  onChangePlan: (planId: BillingPlanId) => void;
  currentUser: UserAccount;
  billingSnapshot: BillingSnapshot | null;
  billingHealth: BillingHealthInfo | null;
  onSnapshotUpdated: (snapshot: BillingSnapshot) => void;
  onEnterPanel: () => void;
  onGoToSubscriptionArea: () => void;
  onBackToPlans: () => void;
  onNotify?: (type: 'success' | 'error' | 'info', message: string) => void;
}

export const CheckoutView: React.FC<CheckoutViewProps> = ({
  selectedPlanId,
  onChangePlan,
  currentUser,
  billingSnapshot,
  billingHealth,
  onSnapshotUpdated,
  onEnterPanel,
  onGoToSubscriptionArea,
  onBackToPlans,
  onNotify,
}) => {
  const plan = COMMERCIAL_PLANS[selectedPlanId];

  const [billingType, setBillingType] = useState<BillingPaymentMethod>(() =>
    isPaymentMethodAllowedForPlan(selectedPlanId, 'PIX') ? 'PIX' : plan.allowedBillingTypes[0]
  );

  // Dados cadastrais do pagador
  const [holderName, setHolderName] = useState(currentUser.displayName || '');
  const [cpfCnpj, setCpfCnpj] = useState('');
  const [mobilePhone, setMobilePhone] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [addressNumber, setAddressNumber] = useState('');

  // Dados do cartão (nunca persistidos em storage/estado global)
  const [cardHolderName, setCardHolderName] = useState(currentUser.displayName || '');
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');

  const [acceptedContractTerms, setAcceptedContractTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [showNewAttemptForm, setShowNewAttemptForm] = useState(false);

  // Trava síncrona contra clique duplo e chave de idempotência estável por tentativa
  const submittingRef = useRef(false);
  const makeIdempotencyKey = () =>
    `chk_${currentUser.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());
  const rotateIdempotencyKey = () => {
    idempotencyKeyRef.current = makeIdempotencyKey();
  };

  // Estado do cupom de desconto (100% validado e calculado pelo backend)
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<CouponValidationResponse | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);

  // Ajusta método de pagamento automaticamente se trocar para plano que não permite Boleto
  useEffect(() => {
    if (!isPaymentMethodAllowedForPlan(selectedPlanId, billingType)) {
      setBillingType(COMMERCIAL_PLANS[selectedPlanId].allowedBillingTypes[0]);
    }
    setFormError(null);
  }, [selectedPlanId, billingType]);

  // Revalida automaticamente o cupom aplicado no backend caso o usuário alterne o plano no checkout
  useEffect(() => {
    if (!appliedCoupon || appliedCoupon.planId === selectedPlanId) {
      return;
    }
    let cancelled = false;
    const revalidate = async () => {
      setValidatingCoupon(true);
      setCouponError(null);
      try {
        const result = await validateBillingCoupon({
          code: appliedCoupon.code,
          planId: selectedPlanId,
        });
        if (!cancelled) {
          setAppliedCoupon(result);
        }
      } catch (err) {
        if (!cancelled) {
          setAppliedCoupon(null);
          const msg =
            err instanceof BillingApiError
              ? err.message
              : 'O cupom aplicado não é válido para o plano selecionado e foi removido.';
          setCouponError(msg);
        }
      } finally {
        if (!cancelled) {
          setValidatingCoupon(false);
        }
      }
    };
    void revalidate();
    return () => {
      cancelled = true;
    };
  }, [selectedPlanId, appliedCoupon]);

  // Limpa campos sensíveis do cartão ao desmontar o checkout
  useEffect(() => {
    return () => {
      setCardNumber('');
      setCardCvv('');
      setCardExpiry('');
    };
  }, []);

  const currentSubscription = billingSnapshot?.subscription || null;
  const activeOrder = billingSnapshot?.activeOrder || null;
  const alreadyHasAccess = Boolean(billingSnapshot?.access?.hasPremiumAccess);
  const isAlreadySubscribed =
    currentSubscription?.status === 'active' || currentSubscription?.status === 'past_due_grace';

  const latestPendingPayment: BillingPaymentRecord | null = useMemo(() => {
    const payments = billingSnapshot?.payments || [];
    return (
      payments.find(
        (p) => p.status === 'PENDING' || p.status === 'AWAITING_RISK_ANALYSIS'
      ) ||
      payments[0] ||
      null
    );
  }, [billingSnapshot?.payments]);

  const isLatestChargeExpiredOrRefused = useMemo(() => {
    if (activeOrder?.status === 'expired' || activeOrder?.status === 'refused') {
      return true;
    }
    if (!latestPendingPayment) return false;
    if (
      latestPendingPayment.status === 'OVERDUE' ||
      latestPendingPayment.status === 'DELETED' ||
      latestPendingPayment.status === 'REFUNDED'
    ) {
      return true;
    }
    if (latestPendingPayment.status === 'PENDING' && latestPendingPayment.pixExpirationDate) {
      const expiresAt = Date.parse(latestPendingPayment.pixExpirationDate);
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        return true;
      }
    }
    return false;
  }, [activeOrder?.status, latestPendingPayment]);

  const hasPendingPayment =
    Boolean(
      currentSubscription?.status === 'pending_payment' &&
        latestPendingPayment &&
        !isLatestChargeExpiredOrRefused
    ) && !alreadyHasAccess;
  const showPendingPaymentStep = hasPendingPayment && !showNewAttemptForm;

  const handlePlanSwitch = (nextPlan: BillingPlanId) => {
    if (nextPlan === selectedPlanId) return;
    onChangePlan(nextPlan);
    rotateIdempotencyKey();
    void createOrResumeCheckoutOrder(nextPlan)
      .then(({ snapshot }) => onSnapshotUpdated(snapshot))
      .catch(() => {});
  };

  // Polling discreto: consulta o estado persistido do webhook a cada 6s e reconcilia com o Asaas a cada 3 ciclos
  useEffect(() => {
    if (!showPendingPaymentStep) return;

    let attempts = 0;
    const maxAttempts = 30;
    const timer = window.setInterval(async () => {
      attempts += 1;
      if (attempts > maxAttempts) {
        window.clearInterval(timer);
        return;
      }
      try {
        const shouldReconcileDirect = attempts % 3 === 0 && billingHealth?.configured !== false;
        const updated = shouldReconcileDirect
          ? await reconcileMySubscription()
          : await fetchMyBillingSnapshot();
        onSnapshotUpdated(updated);
        if (updated.access.hasPremiumAccess) {
          window.clearInterval(timer);
          onNotify?.('success', 'Pagamento confirmado pelo Asaas! Seu acesso foi liberado.');
        }
      } catch {
        // Silencioso no polling automático; botão manual permanece disponível
      }
    }, 6000);

    return () => window.clearInterval(timer);
  }, [showPendingPaymentStep, billingHealth?.configured, onSnapshotUpdated, onNotify]);

  const cardBrand = useMemo(() => detectCardBrand(cardNumber), [cardNumber]);
  const requiresAddress = billingType === 'CREDIT_CARD' || billingType === 'BOLETO';
  const isFullCourtesyCoupon = Boolean(appliedCoupon && appliedCoupon.finalAmount === 0);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCode(label);
      onNotify?.('success', `${label} copiado.`);
      setTimeout(() => setCopiedCode(null), 3000);
    } catch {
      onNotify?.('error', 'Não foi possível copiar automaticamente. Selecione e copie o código.');
    }
  };

  const handleApplyCoupon = async () => {
    const normalized = couponInput.trim().toUpperCase();
    setCouponError(null);

    if (!normalized) {
      setCouponError('Digite o código do cupom para validar.');
      return;
    }

    setValidatingCoupon(true);
    try {
      const validated = await validateBillingCoupon({
        code: normalized,
        planId: selectedPlanId,
      });
      setAppliedCoupon(validated);
      setCouponInput(validated.code);
      setCouponError(null);
      onNotify?.('success', validated.message);
    } catch (err) {
      setAppliedCoupon(null);
      const msg =
        err instanceof BillingApiError
          ? err.message
          : 'Não foi possível validar este cupom no momento.';
      setCouponError(msg);
    } finally {
      setValidatingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponError(null);
    onNotify?.('info', 'Cupom removido do resumo da contratação.');
  };

  const handleReconcile = async () => {
    setReconciling(true);
    setFormError(null);
    try {
      const updated = await reconcileMySubscription();
      onSnapshotUpdated(updated);
      if (updated.access.hasPremiumAccess) {
        onNotify?.('success', 'Pagamento confirmado! Painel liberado.');
      } else {
        onNotify?.('info', 'Cobrança ainda aguardando compensação oficial no Asaas.');
      }
    } catch (err) {
      const msg =
        err instanceof BillingApiError
          ? err.message
          : 'Não foi possível consultar o status no Asaas agora.';
      setFormError(msg);
      onNotify?.('error', msg);
    } finally {
      setReconciling(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!isFullCourtesyCoupon && billingHealth && !billingHealth.configured) {
      setFormError(
        billingHealth.configurationError ||
          'O gateway Asaas ainda não está com a chave de API configurada neste ambiente. Defina ASAAS_API_KEY e ASAAS_WEBHOOK_TOKEN no servidor.'
      );
      return;
    }

    if (holderName.trim().length < 2) {
      setFormError('Informe o nome completo ou razão social do titular.');
      return;
    }

    if (!isFullCourtesyCoupon) {
      if (!isValidCpfCnpj(cpfCnpj)) {
        setFormError('CPF ou CNPJ inválido. Confira os dígitos antes de prosseguir.');
        return;
      }

      if (!isValidPhone(mobilePhone)) {
        setFormError('Informe um telefone celular válido com DDD.');
        return;
      }

      if (requiresAddress) {
        if (!isValidCep(postalCode)) {
          setFormError('Informe um CEP válido com 8 dígitos para emissão da cobrança.');
          return;
        }
        if (!addressNumber.trim()) {
          setFormError('Informe o número do endereço.');
          return;
        }
      }

      if (billingType === 'CREDIT_CARD') {
        if (cardHolderName.trim().length < 2) {
          setFormError('Informe o nome impresso no cartão de crédito.');
          return;
        }
        if (!isValidLuhnCardNumber(cardNumber)) {
          setFormError('Número do cartão de crédito inválido.');
          return;
        }
        if (!isCardExpiryValid(cardExpiry)) {
          setFormError('Validade do cartão inválida ou expirada (use MM/AA).');
          return;
        }
        if (!isValidCvv(cardCvv)) {
          setFormError('Código de segurança (CVV) inválido.');
          return;
        }
      }
    }

    if (!acceptedContractTerms) {
      setFormError(
        'É necessário concordar com as regras de cobrança, renovação e cancelamento do plano selecionado.'
      );
      return;
    }

    if (submittingRef.current) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const snapshot = await createBillingSubscription({
        planId: selectedPlanId,
        billingType,
        acceptedContractTerms: true,
        couponCode: appliedCoupon?.code,
        orderId: activeOrder?.id,
        idempotencyKey: idempotencyKeyRef.current,
        replacePending: showNewAttemptForm || isLatestChargeExpiredOrRefused || undefined,
        customer: {
          name: holderName.trim(),
          email: currentUser.email,
          cpfCnpj: digitsOnly(cpfCnpj),
          mobilePhone: digitsOnly(mobilePhone),
          postalCode: postalCode ? digitsOnly(postalCode) : undefined,
          addressNumber: addressNumber.trim() || undefined,
        },
        card:
          !isFullCourtesyCoupon && billingType === 'CREDIT_CARD'
            ? {
                holderName: cardHolderName.trim(),
                number: digitsOnly(cardNumber),
                expiry: cardExpiry,
                ccv: digitsOnly(cardCvv),
              }
            : undefined,
      });

      // Limpa imediatamente os campos do cartão e o cupom temporário após envio
      setCardNumber('');
      setCardCvv('');
      setCardExpiry('');
      setAppliedCoupon(null);
      setCouponInput('');
      setCouponError(null);

      setShowNewAttemptForm(false);
      onSnapshotUpdated(snapshot);
      if (snapshot.access.hasPremiumAccess) {
        onNotify?.('success', 'Assinatura confirmada! Acesso completo liberado.');
      } else {
        onNotify?.(
          'info',
          `Cobrança gerada e vinculada à conta ${currentUser.email}. Conclua o pagamento abaixo para liberar o painel.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof BillingApiError
          ? err.message
          : 'Não foi possível concluir a contratação no Asaas.';
      setFormError(msg);
      onNotify?.('error', msg);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <main className="flex-1 px-4 sm:px-6 lg:px-16 py-6 sm:py-10 max-w-[1260px] mx-auto w-full flex flex-col gap-6 sm:gap-8">
      {/* Navegação de retorno e indicador de ambiente */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToPlans}
          className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#45464d] hover:text-[#0b1c30] cursor-pointer"
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
            arrow_back
          </span>
          <span>Voltar para comparação de planos</span>
        </button>

        <div className="flex items-center gap-2 text-[11px] font-mono text-[#45464d]">
          <span className="material-symbols-outlined text-[16px] text-[#006a61]" aria-hidden="true">
            lock
          </span>
          <span>
            {isFullCourtesyCoupon
              ? 'Checkout próprio IPCA-Casa • Isento de cobrança (R$ 0,00)'
              : `Checkout próprio IPCA-Casa • Processamento Asaas${
                  billingHealth?.environment === 'sandbox' ? ' (Ambiente Sandbox)' : ''
                }`}
          </span>
        </div>
      </div>

      {/* Aviso se já possui assinatura ativa */}
      {isAlreadySubscribed && (
        <div className="p-6 rounded-2xl bg-[#86f2e4]/20 border border-[#006a61]/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-[#006a61]">
              Assinatura Ativa Identificada
            </span>
            <h1 className="text-lg font-bold text-[#0b1c30]">
              Você já possui o {currentSubscription?.planName} ativo na conta {currentUser.email}.
            </h1>
            <p className="text-xs text-[#45464d]">
              {billingSnapshot?.access.reason} Para acompanhar faturas ou gerenciar cancelamento, acesse a Área do Assinante.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onGoToSubscriptionArea}
              className="h-10 px-4 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
            >
              Área do Assinante
            </button>
            <button
              type="button"
              onClick={onEnterPanel}
              className="h-10 px-5 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
            >
              Entrar no Painel
            </button>
          </div>
        </div>
      )}

      {/* Aviso caso Asaas esteja ausente ou com conflito de ambiente/chave */}
      {billingHealth && !billingHealth.configured && !isFullCourtesyCoupon && (
        <div
          role="alert"
          className={`p-4 rounded-2xl border text-xs flex items-start gap-3 ${
            billingHealth.configurationError
              ? 'bg-[#ffdad6]/50 border-[#ba1a1a]/40 text-[#ba1a1a]'
              : 'bg-[#fef3c7]/70 border-[#f59e0b]/40 text-[#92400e]'
          }`}
        >
          <span className="material-symbols-outlined text-[20px] shrink-0" aria-hidden="true">
            {billingHealth.configurationError ? 'error' : 'info'}
          </span>
          <div className="flex flex-col gap-1">
            <strong className="font-semibold">
              {billingHealth.configurationError
                ? `Inconsistência na configuração do Asaas (${billingHealth.environment.toUpperCase()})`
                : `Gateway Asaas aguardando credenciais do ambiente (${billingHealth.environment.toUpperCase()})`}
            </strong>
            <span>
              {billingHealth.configurationError || (
                <>
                  Este servidor ainda não recebeu a variável <code>ASAAS_API_KEY</code>. Nenhuma cobrança real será criada e nenhum acesso é liberado sem confirmação real do gateway.
                </>
              )}
            </span>
          </div>
        </div>
      )}

      {billingHealth && billingHealth.configured && !billingHealth.webhookTokenConfigured && (
        <div className="p-3.5 rounded-2xl bg-[#eff4ff] border border-[#dce9ff] text-xs text-[#0b1c30] flex items-start gap-2.5">
          <span className="material-symbols-outlined text-[18px] text-[#497cff] shrink-0" aria-hidden="true">
            webhook
          </span>
          <span>
            <strong>Atenção:</strong> <code>ASAAS_WEBHOOK_TOKEN</code> ainda não foi definido no servidor. A confirmação automática por webhook ficará inativa até configurar o token; você ainda poderá usar o botão <em>Já paguei — Verificar Confirmação</em> após compensar no Asaas.
          </span>
        </div>
      )}

      {billingHealth && billingHealth.configured && billingHealth.persistenceWarning && (
        <div className="p-3.5 rounded-2xl bg-[#fef3c7]/60 border border-[#f59e0b]/40 text-xs text-[#92400e] flex items-start gap-2.5">
          <span className="material-symbols-outlined text-[18px] shrink-0" aria-hidden="true">
            database
          </span>
          <span>
            <strong>Aviso de persistência:</strong> {billingHealth.persistenceWarning}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-start">
        {/* Coluna Esquerda: Formulário de Checkout ou Instruções Pix/Boleto Pendentes */}
        <section className="lg:col-span-7 bg-[#ffffff] rounded-3xl p-4 sm:p-6 lg:p-8 border border-[#eff4ff] shadow-sm flex flex-col gap-6">
          {alreadyHasAccess && !isAlreadySubscribed ? (
            <div className="flex flex-col gap-4 items-start">
              <div className="w-11 h-11 rounded-2xl bg-[#86f2e4]/30 text-[#006a61] flex items-center justify-center">
                <span className="material-symbols-outlined text-[24px]">verified</span>
              </div>
              <h1 className="text-2xl font-bold text-[#0b1c30]">
                Assinatura Confirmada com Sucesso
              </h1>
              <p className="text-sm text-[#45464d] leading-relaxed">
                Sua assinatura foi confirmada e seu acesso ao painel completo do IPCA-Casa já está ativo.
              </p>
              <button
                type="button"
                onClick={onEnterPanel}
                className="h-12 px-6 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-sm font-mono font-bold cursor-pointer"
              >
                Acessar Meu Painel Agora
              </button>
            </div>
          ) : showPendingPaymentStep && latestPendingPayment ? (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#eff4ff]">
                <div className="min-w-0">
                  <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#497cff]">
                    Etapa 2 de 2 • Cobrança Gerada no Asaas
                    {activeOrder ? ` • Pedido ${activeOrder.id.slice(0, 14)}` : ''}
                  </span>
                  <h1 className="text-xl sm:text-2xl font-bold text-[#0b1c30] mt-0.5">
                    {latestPendingPayment.billingType === 'PIX'
                      ? 'Conclua o pagamento via Pix'
                      : latestPendingPayment.billingType === 'BOLETO'
                        ? 'Boleto Bancário emitido'
                        : 'Pagamento em validação no Asaas'}
                  </h1>
                  <p className="text-xs text-[#45464d] mt-1">
                    Vinculada permanentemente à sua conta <strong className="text-[#0b1c30] break-all">{currentUser.email}</strong>. Mesmo que você feche o navegador, assim que o pagamento for confirmado seu acesso Premium será liberado automaticamente.
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded bg-[#fef3c7] text-[#92400e] font-mono text-[10px] font-bold uppercase shrink-0 self-start">
                  Aguardando Confirmação
                </span>
              </div>

              <div className="p-4 rounded-2xl bg-[#f8f9ff] border border-[#eff4ff] grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="text-[#76777d] block">Plano</span>
                  <strong className="text-[#0b1c30]">{currentSubscription?.planName}</strong>
                </div>
                <div>
                  <span className="text-[#76777d] block">Valor da Cobrança</span>
                  <strong className="font-mono text-[#0b1c30] tabular-nums">
                    {formatBRL(latestPendingPayment.value)}
                  </strong>
                  {typeof latestPendingPayment.originalValue === 'number' &&
                    typeof latestPendingPayment.discountAmount === 'number' &&
                    latestPendingPayment.discountAmount > 0 && (
                      <span className="block text-[11px] text-[#006a61] font-mono">
                        De {formatBRL(latestPendingPayment.originalValue)} (-{formatBRL(latestPendingPayment.discountAmount)})
                      </span>
                    )}
                </div>
                <div>
                  <span className="text-[#76777d] block">Vencimento</span>
                  <strong className="font-mono text-[#0b1c30]">
                    {formatIsoDateBR(latestPendingPayment.dueDate)}
                  </strong>
                </div>
                {currentSubscription?.couponContract && (
                  <div className="sm:col-span-3 pt-2 border-t border-[#dce9ff] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono font-semibold text-[#006a61]">
                      🎟️ Cupom aplicado: {currentSubscription.couponContract.code}
                    </span>
                    <span className="text-[#45464d]">
                      {currentSubscription.couponContract.durationLabel}
                    </span>
                  </div>
                )}
              </div>

              {latestPendingPayment.billingType === 'PIX' && (
                <div className="p-5 rounded-2xl bg-[#eff4ff]/50 border border-[#dce9ff] flex flex-col items-center gap-4 text-center">
                  {latestPendingPayment.pixEncodedImage ? (
                    <img
                      src={`data:image/png;base64,${latestPendingPayment.pixEncodedImage}`}
                      alt="QR Code Pix para pagamento da assinatura IPCA-Casa"
                      className="w-48 h-48 sm:w-52 sm:h-52 max-w-full rounded-xl border border-[#dce9ff] bg-[#ffffff] p-2 object-contain"
                    />
                  ) : (
                    <div className="p-4 rounded-xl bg-[#ffffff] border border-[#dce9ff] text-xs text-[#45464d]">
                      QR Code disponível no link da fatura Asaas abaixo.
                    </div>
                  )}

                  {latestPendingPayment.pixPayload && (
                    <div className="w-full flex flex-col gap-2 text-left">
                      <label className="text-[11px] font-mono font-bold text-[#45464d]">
                        Pix Copia e Cola
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          readOnly
                          value={latestPendingPayment.pixPayload}
                          aria-label="Código Pix Copia e Cola"
                          className="flex-1 h-10 px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] font-mono text-[11px] text-[#0b1c30]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy(latestPendingPayment.pixPayload || '', 'Código Pix')
                          }
                          className="h-10 px-4 rounded-lg bg-[#000000] hover:bg-[#213145] text-[#ffffff] font-mono text-xs font-semibold cursor-pointer shrink-0"
                        >
                          {copiedCode === 'Código Pix' ? 'Copiado!' : 'Copiar Pix'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {latestPendingPayment.billingType === 'BOLETO' && (
                <div className="p-5 rounded-2xl bg-[#eff4ff]/50 border border-[#dce9ff] flex flex-col gap-3">
                  {latestPendingPayment.boletoIdentificationField && (
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[11px] font-mono font-bold text-[#45464d]">
                        Linha Digitável do Boleto
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          readOnly
                          value={latestPendingPayment.boletoIdentificationField}
                          aria-label="Linha digitável do boleto"
                          className="flex-1 h-10 px-3 rounded-lg bg-[#ffffff] border border-[#c6c6cd] font-mono text-xs text-[#0b1c30]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy(
                              latestPendingPayment.boletoIdentificationField || '',
                              'Linha digitável'
                            )
                          }
                          className="h-10 px-4 rounded-lg bg-[#000000] hover:bg-[#213145] text-[#ffffff] font-mono text-xs font-semibold cursor-pointer shrink-0"
                        >
                          {copiedCode === 'Linha digitável' ? 'Copiado!' : 'Copiar Código'}
                        </button>
                      </div>
                    </div>
                  )}

                  {(() => {
                    const safeSlipUrl =
                      sanitizeExternalHttpsUrl(latestPendingPayment.bankSlipUrl) ||
                      sanitizeExternalHttpsUrl(latestPendingPayment.invoiceUrl);
                    if (!safeSlipUrl) return null;
                    return (
                      <a
                        href={safeSlipUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl bg-[#ffffff] border border-[#c6c6cd] hover:bg-[#eff4ff] text-xs font-mono font-semibold text-[#0b1c30] self-start"
                      >
                        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                          picture_as_pdf
                        </span>
                        <span>Abrir Boleto / Fatura Oficial</span>
                      </a>
                    );
                  })()}
                </div>
              )}

              {latestPendingPayment.billingType !== 'BOLETO' &&
                (() => {
                  const safeInvoiceUrl = sanitizeExternalHttpsUrl(latestPendingPayment.invoiceUrl);
                  if (!safeInvoiceUrl) return null;
                  return (
                    <a
                      href={safeInvoiceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#497cff] hover:underline self-start"
                    >
                      <span>Abrir comprovante / fatura no Asaas</span>
                      <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                        open_in_new
                      </span>
                    </a>
                  );
                })()}

              {formError && (
                <div className="p-3 rounded-xl bg-[#ffdad6]/50 border border-[#ba1a1a]/30 text-xs font-mono text-[#ba1a1a]">
                  {formError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#eff4ff]">
                <button
                  type="button"
                  onClick={handleReconcile}
                  disabled={reconciling}
                  className="h-11 px-5 rounded-xl bg-[#006a61] hover:bg-[#005049] text-[#ffffff] text-xs font-mono font-bold cursor-pointer disabled:opacity-60 flex items-center gap-2"
                >
                  <span
                    className={`material-symbols-outlined text-[16px] ${
                      reconciling ? 'animate-spin' : ''
                    }`}
                    aria-hidden="true"
                  >
                    sync
                  </span>
                  <span>
                    {reconciling ? 'Consultando Asaas...' : 'Já paguei — Verificar Confirmação'}
                  </span>
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      rotateIdempotencyKey();
                      setShowNewAttemptForm(true);
                    }}
                    className="h-11 px-4 rounded-xl bg-[#ffffff] border border-[#c6c6cd] hover:bg-[#eff4ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
                  >
                    Trocar plano ou pagamento
                  </button>
                  <button
                    type="button"
                    onClick={onGoToSubscriptionArea}
                    className="h-11 px-4 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
                  >
                    Ver Área do Assinante
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col gap-6" noValidate>
              {isLatestChargeExpiredOrRefused && !alreadyHasAccess && (
                <div
                  role="alert"
                  className="p-4 rounded-2xl bg-[#fef3c7]/80 border border-[#f59e0b]/40 text-xs text-[#92400e] flex flex-col gap-1.5"
                >
                  <strong className="font-mono uppercase tracking-wider text-[11px]">
                    Cobrança anterior expirada ou recusada
                  </strong>
                  <span>
                    Sua tentativa de pagamento anterior não foi compensada. Sua conta continua registrada ({currentUser.email}) e o acesso Premium permanece bloqueado até a confirmação. Gere uma nova cobrança abaixo vinculada ao mesmo pedido sem duplicar sua assinatura.
                  </span>
                </div>
              )}

              {hasPendingPayment && showNewAttemptForm && (
                <div className="p-3.5 rounded-2xl bg-[#eff4ff]/80 border border-[#dce9ff] flex flex-wrap items-center justify-between gap-2 text-xs text-[#0b1c30]">
                  <span>
                    Ao gerar uma nova cobrança, a tentativa pendente anterior será cancelada automaticamente no Asaas.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewAttemptForm(false)}
                    className="font-mono font-bold text-[#006a61] hover:underline cursor-pointer"
                  >
                    Voltar para cobrança pendente
                  </button>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#eff4ff]">
                <div>
                  <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#006a61]">
                    {isFullCourtesyCoupon
                      ? 'Etapa 2 de 2 • Ativação Gratuita (Sem Cobrança)'
                      : 'Etapa 2 de 2 • Pagamento Seguro'}
                    {activeOrder ? ` • Pedido ${activeOrder.id.slice(0, 14)}` : ''}
                  </span>
                  <h1 className="text-2xl font-bold text-[#0b1c30] mt-0.5">
                    Finalize sua Assinatura
                  </h1>
                  <p className="text-xs text-[#45464d] mt-1">
                    Conta permanente vinculada: <strong className="text-[#0b1c30]">{currentUser.email}</strong>
                  </p>
                </div>

                {/* Alternância direta de plano no checkout */}
                <div className="flex flex-wrap items-center p-1 bg-[#eff4ff] rounded-xl self-start">
                  <button
                    type="button"
                    onClick={() => handlePlanSwitch('monthly')}
                    className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold cursor-pointer transition-colors ${
                      selectedPlanId === 'monthly'
                        ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm'
                        : 'text-[#45464d]'
                    }`}
                  >
                    Mensal
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePlanSwitch('annual')}
                    className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold cursor-pointer transition-colors ${
                      selectedPlanId === 'annual'
                        ? 'bg-[#ffffff] text-[#006a61] shadow-sm'
                        : 'text-[#45464d]'
                    }`}
                  >
                    Anual (-R$ 120)
                  </button>
                </div>
              </div>

              {isFullCourtesyCoupon ? (
                <div className="flex flex-col gap-4">
                  <div className="p-4 rounded-2xl bg-[#86f2e4]/20 border border-[#006a61]/30 flex flex-col gap-1.5">
                    <span className="font-mono text-xs font-bold uppercase tracking-wider text-[#006a61]">
                      🎟️ Cupom {appliedCoupon?.code} • 100% de Desconto (R$ 0,00)
                    </span>
                    <p className="text-xs text-[#0b1c30] leading-relaxed">
                      Como o valor final é R$ 0,00, nenhuma cobrança será criada e você não precisa informar dados de pagamento. Confirme seu nome e aceite as condições abaixo para liberar seu acesso Premium imediatamente.
                    </p>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="checkout-name" className="text-xs font-mono text-[#45464d]">
                      Nome completo (ou Razão Social):
                    </label>
                    <input
                      id="checkout-name"
                      type="text"
                      required
                      maxLength={120}
                      value={holderName}
                      onChange={(e) => setHolderName(e.target.value)}
                      placeholder="Nome completo do titular"
                      className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                    />
                  </div>
                </div>
              ) : (
                <>
                  {/* 1. Seleção do Meio de Pagamento */}
                  <div className="flex flex-col gap-2.5">
                    <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#45464d]">
                      1. Escolha o meio de pagamento
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {plan.allowedBillingTypes.map((method) => {
                        const selected = billingType === method;
                        const icon =
                          method === 'PIX'
                            ? 'qr_code_2'
                            : method === 'CREDIT_CARD'
                              ? 'credit_card'
                              : 'receipt_long';
                        return (
                          <button
                            key={method}
                            type="button"
                            onClick={() => setBillingType(method)}
                            className={`p-3.5 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                              selected
                                ? 'border-[#000000] bg-[#eff4ff]/60 shadow-sm'
                                : 'border-[#eff4ff] hover:border-[#c6c6cd] bg-[#ffffff]'
                            }`}
                          >
                            <span
                              className={`material-symbols-outlined text-[20px] ${
                                selected ? 'text-[#006a61]' : 'text-[#45464d]'
                              }`}
                              aria-hidden="true"
                            >
                              {icon}
                            </span>
                            <span className="text-xs font-bold text-[#0b1c30]">
                              {PAYMENT_METHOD_LABELS[method]}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {plan.id === 'annual' && plan.debitCardSupportedNote && (
                      <p className="text-[11px] text-[#76777d] leading-relaxed">
                        {plan.debitCardSupportedNote}
                      </p>
                    )}
                  </div>

                  {/* 2. Dados do Pagador */}
                  <div className="flex flex-col gap-3.5">
                    <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#45464d]">
                      2. Dados cadastrais para faturamento
                    </span>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div className="flex flex-col gap-1 sm:col-span-2">
                        <label htmlFor="checkout-name" className="text-xs font-mono text-[#45464d]">
                          Nome completo (ou Razão Social):
                        </label>
                        <input
                          id="checkout-name"
                          type="text"
                          required
                          maxLength={120}
                          value={holderName}
                          onChange={(e) => setHolderName(e.target.value)}
                          placeholder="Nome completo do titular"
                          className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label htmlFor="checkout-cpf" className="text-xs font-mono text-[#45464d]">
                          CPF ou CNPJ:
                        </label>
                        <input
                          id="checkout-cpf"
                          type="text"
                          inputMode="numeric"
                          required
                          value={cpfCnpj}
                          onChange={(e) => setCpfCnpj(formatCpfCnpj(e.target.value))}
                          placeholder="000.000.000-00"
                          className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label htmlFor="checkout-phone" className="text-xs font-mono text-[#45464d]">
                          Celular com DDD:
                        </label>
                        <input
                          id="checkout-phone"
                          type="tel"
                          inputMode="tel"
                          required
                          value={mobilePhone}
                          onChange={(e) => setMobilePhone(formatPhone(e.target.value))}
                          placeholder="(11) 99999-9999"
                          className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                        />
                      </div>

                      {requiresAddress && (
                        <>
                          <div className="flex flex-col gap-1">
                            <label htmlFor="checkout-cep" className="text-xs font-mono text-[#45464d]">
                              CEP de cobrança:
                            </label>
                            <input
                              id="checkout-cep"
                              type="text"
                              inputMode="numeric"
                              required
                              value={postalCode}
                              onChange={(e) => setPostalCode(formatCep(e.target.value))}
                              placeholder="00000-000"
                              className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                            />
                          </div>

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="checkout-address-number"
                              className="text-xs font-mono text-[#45464d]"
                            >
                              Número do endereço:
                            </label>
                            <input
                              id="checkout-address-number"
                              type="text"
                              required
                              maxLength={20}
                              value={addressNumber}
                              onChange={(e) => setAddressNumber(e.target.value)}
                              placeholder="Ex: 145"
                              className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                            />
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 3. Dados do Cartão de Crédito (quando selecionado) */}
                  {billingType === 'CREDIT_CARD' && (
                    <div className="p-4 rounded-2xl bg-[#f8f9ff] border border-[#dce9ff] flex flex-col gap-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#0b1c30]">
                          3. Dados do Cartão de Crédito
                        </span>
                        <span className="text-[11px] font-mono text-[#006a61] font-semibold">
                          {digitsOnly(cardNumber).length >= 4 ? cardBrand : 'Tokenização segura'}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="checkout-card-holder"
                          className="text-xs font-mono text-[#45464d]"
                        >
                          Nome impresso no cartão:
                        </label>
                        <input
                          id="checkout-card-holder"
                          type="text"
                          required
                          maxLength={100}
                          autoComplete="cc-name"
                          value={cardHolderName}
                          onChange={(e) => setCardHolderName(e.target.value)}
                          placeholder="Como aparece no cartão"
                          className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                        <div className="flex flex-col gap-1 sm:col-span-6">
                          <label
                            htmlFor="checkout-card-number"
                            className="text-xs font-mono text-[#45464d]"
                          >
                            Número do cartão:
                          </label>
                          <input
                            id="checkout-card-number"
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-number"
                            required
                            value={cardNumber}
                            onChange={(e) => setCardNumber(formatCardNumber(e.target.value))}
                            placeholder="0000 0000 0000 0000"
                            className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                          />
                        </div>

                        <div className="flex flex-col gap-1 sm:col-span-3">
                          <label
                            htmlFor="checkout-card-expiry"
                            className="text-xs font-mono text-[#45464d]"
                          >
                            Validade (MM/AA):
                          </label>
                          <input
                            id="checkout-card-expiry"
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-exp"
                            required
                            value={cardExpiry}
                            onChange={(e) => setCardExpiry(formatCardExpiry(e.target.value))}
                            placeholder="MM/AA"
                            className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                          />
                        </div>

                        <div className="flex flex-col gap-1 sm:col-span-3">
                          <label htmlFor="checkout-card-cvv" className="text-xs font-mono text-[#45464d]">
                            CVV:
                          </label>
                          <input
                            id="checkout-card-cvv"
                            type="password"
                            inputMode="numeric"
                            autoComplete="cc-csc"
                            maxLength={4}
                            required
                            value={cardCvv}
                            onChange={(e) => setCardCvv(digitsOnly(e.target.value).slice(0, 4))}
                            placeholder="•••"
                            className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs font-mono text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                          />
                        </div>
                      </div>

                      <p className="text-[11px] text-[#76777d] leading-relaxed">
                        Os dados completos do cartão e o CVV são enviados diretamente para tokenização no Asaas e nunca são salvos no banco de dados ou no navegador.
                      </p>
                    </div>
                  )}
                </>
              )}

              {/* Aceite explícito das regras contratuais */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#f8f9ff] border border-[#dce9ff] cursor-pointer">
                <input
                  type="checkbox"
                  checked={acceptedContractTerms}
                  onChange={(e) => setAcceptedContractTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#006a61] shrink-0 cursor-pointer"
                />
                <span className="text-xs text-[#45464d] leading-relaxed">
                  {isFullCourtesyCoupon ? (
                    <>
                      Li e concordo com as condições de uso do <strong className="text-[#0b1c30]">{plan.name}</strong>. Com o cupom{' '}
                      <strong className="text-[#006a61]">{appliedCoupon?.code}</strong> (100% de desconto), o valor atual é{' '}
                      <strong className="text-[#0b1c30]">R$ 0,00</strong> e nenhuma cobrança será gerada.
                    </>
                  ) : (
                    <>
                      Li e concordo com as condições do <strong className="text-[#0b1c30]">{plan.name}</strong>:{' '}
                      {plan.renewalPolicy} {plan.cancellationPolicy} Em caso de inadimplência, o acesso é suspenso após{' '}
                      <strong>{OVERDUE_GRACE_PERIOD_DAYS} dias corridos</strong> do vencimento.
                    </>
                  )}
                </span>
              </label>

              {formError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-[#ffdad6]/50 border border-[#ba1a1a]/30 text-xs font-mono text-[#ba1a1a] leading-relaxed"
                >
                  {formError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || isAlreadySubscribed || validatingCoupon}
                className="min-h-[48px] h-auto py-3 px-5 sm:px-6 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs sm:text-sm font-mono font-bold transition-all shadow-md cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 text-center"
              >
                <span>
                  {submitting
                    ? isFullCourtesyCoupon
                      ? 'Ativando acesso gratuito...'
                      : 'Processando com o Asaas...'
                    : isFullCourtesyCoupon
                      ? `Ativar ${plan.name} Gratuitamente (R$ 0,00)`
                      : `Contratar ${plan.name} • ${formatBRL(
                          appliedCoupon ? appliedCoupon.finalAmount : plan.monthlyPrice
                        )}/mês`}
                </span>
                <span className="material-symbols-outlined text-[18px] shrink-0" aria-hidden="true">
                  {isFullCourtesyCoupon ? 'verified' : 'lock'}
                </span>
              </button>
            </form>
          )}
        </section>

        {/* Coluna Direita: Resumo Comercial Transparente + Cupom de Desconto */}
        <aside className="lg:col-span-5 bg-[#ffffff] rounded-3xl p-4 sm:p-6 lg:p-7 border border-[#eff4ff] shadow-sm flex flex-col gap-5">
          <div className="pb-4 border-b border-[#eff4ff]">
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#006a61]">
              Resumo da Contratação
            </span>
            <h2 className="text-xl font-bold text-[#0b1c30] mt-1">{plan.name}</h2>
            <p className="text-xs text-[#45464d] mt-1">{plan.tagline}</p>
          </div>

          {/* Campo de Cupom de Desconto (validação exclusiva no backend) */}
          {!alreadyHasAccess && !showPendingPaymentStep && (
            <div className="p-4 rounded-2xl bg-[#f8f9ff] border border-[#dce9ff] flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="checkout-coupon-code"
                  className="text-xs font-mono font-bold uppercase tracking-wider text-[#0b1c30]"
                >
                  🎟️ Cupom de desconto
                </label>
                {appliedCoupon && (
                  <button
                    type="button"
                    onClick={handleRemoveCoupon}
                    disabled={submitting}
                    className="text-[11px] font-mono font-semibold text-[#ba1a1a] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Remover cupom
                  </button>
                )}
              </div>

              {!appliedCoupon ? (
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="checkout-coupon-code"
                    type="text"
                    maxLength={40}
                    value={couponInput}
                    disabled={validatingCoupon || submitting || isAlreadySubscribed}
                    onChange={(e) => {
                      setCouponInput(e.target.value.toUpperCase());
                      if (couponError) setCouponError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleApplyCoupon();
                      }
                    }}
                    placeholder="Digite seu código"
                    aria-label="Código do cupom de desconto"
                    className="flex-1 min-h-[44px] sm:min-h-0 sm:h-10 px-3 rounded-lg border border-[#c6c6cd] bg-[#ffffff] font-mono text-xs uppercase text-[#0b1c30] focus:outline-none focus:border-[#000000] disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => void handleApplyCoupon()}
                    disabled={validatingCoupon || submitting || isAlreadySubscribed}
                    className="min-h-[44px] sm:min-h-0 sm:h-10 px-4 rounded-lg bg-[#0b1c30] hover:bg-[#213145] text-[#ffffff] font-mono text-xs font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {validatingCoupon ? 'Validando...' : 'Aplicar'}
                  </button>
                </div>
              ) : (
                <div
                  role="status"
                  className="p-3 rounded-xl bg-[#86f2e4]/25 border border-[#006a61]/30 flex flex-col gap-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="font-mono text-[#006a61]">
                      Cupom {appliedCoupon.code} aplicado
                    </strong>
                    <span className="font-mono font-bold text-[#006a61] tabular-nums">
                      -{formatBRL(appliedCoupon.discountAmount)}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#0b1c30] leading-relaxed">
                    {appliedCoupon.durationLabel}
                  </p>
                </div>
              )}

              {couponError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-lg bg-[#ffdad6]/50 border border-[#ba1a1a]/30 text-[11px] font-mono text-[#ba1a1a] leading-relaxed"
                >
                  {couponError}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2.5 text-xs">
            {appliedCoupon ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-[#76777d]">Preço original</span>
                  <span className="font-mono text-sm text-[#76777d] line-through tabular-nums">
                    {formatBRL(appliedCoupon.originalAmount)}/mês
                  </span>
                </div>

                <div className="flex items-center justify-between text-[#006a61] font-semibold">
                  <span>Desconto ({appliedCoupon.code})</span>
                  <span className="font-mono tabular-nums">
                    - {formatBRL(appliedCoupon.discountAmount)}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#eff4ff]">
                  <span className="font-semibold text-[#0b1c30]">Valor final atualizado</span>
                  <span className="font-mono text-lg font-extrabold text-[#006a61] tabular-nums">
                    {formatBRL(appliedCoupon.finalAmount)}/mês
                  </span>
                </div>

                <div className="flex items-start justify-between gap-2 text-[11px] text-[#45464d]">
                  <span className="text-[#76777d] shrink-0">Duração do desconto</span>
                  <span className="text-right font-semibold text-[#0b1c30]">
                    {appliedCoupon.durationLabel}
                  </span>
                </div>

                {appliedCoupon.durationType !== 'FOREVER' && (
                  <div className="flex items-center justify-between text-[11px] text-[#45464d]">
                    <span className="text-[#76777d]">Após o período promocional</span>
                    <span className="font-mono tabular-nums text-[#0b1c30]">
                      {formatBRL(appliedCoupon.regularRenewalAmount)}/mês
                    </span>
                  </div>
                )}

                {plan.id === 'annual' && appliedCoupon.totalCommitmentWithCoupon !== null && (
                  <div className="flex items-center justify-between text-[11px] text-[#45464d]">
                    <span className="text-[#76777d]">Total estimado (12 meses)</span>
                    <span className="font-mono font-semibold text-[#0b1c30] tabular-nums">
                      {formatBRL(appliedCoupon.totalCommitmentWithCoupon)}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-[#76777d]">Valor mensal</span>
                <span className="font-mono text-lg font-extrabold text-[#0b1c30] tabular-nums">
                  {formatBRL(plan.monthlyPrice)}/mês
                </span>
              </div>
            )}

            <div className="flex items-center justify-between">
              <span className="text-[#76777d]">Ciclo de cobrança</span>
              <span className="font-semibold text-[#0b1c30]">{plan.cycleLabel}</span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[#76777d]">Fidelidade</span>
              <span className="font-semibold text-[#0b1c30] text-right">
                {plan.contractDurationLabel}
              </span>
            </div>

            {plan.id === 'annual' && (
              <div className="flex items-center justify-between text-[#006a61] font-semibold">
                <span>Economia do plano anual (12 meses)</span>
                <span className="font-mono tabular-nums">- {formatBRL(plan.annualSavingsVsMonthly)}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-[#eff4ff]">
              <span className="text-[#76777d]">
                {isFullCourtesyCoupon ? 'Cobrança' : 'Meio selecionado'}
              </span>
              <span
                className={`font-mono font-semibold ${
                  isFullCourtesyCoupon ? 'text-[#006a61]' : 'text-[#0b1c30]'
                }`}
              >
                {isFullCourtesyCoupon
                  ? 'Isento (R$ 0,00 • Sem cobrança)'
                  : PAYMENT_METHOD_LABELS[billingType]}
              </span>
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-2 text-[11px] text-[#45464d] leading-relaxed">
            {isFullCourtesyCoupon ? (
              <>
                <p>
                  <strong className="text-[#0b1c30]">Isenção de cobrança:</strong> Como o cupom{' '}
                  <strong className="font-mono text-[#006a61]">{appliedCoupon?.code}</strong> garante 100% de desconto (R$ 0,00), nenhuma fatura, Pix, boleto ou cobrança de cartão será criada.
                </p>
                <p>
                  <strong className="text-[#0b1c30]">Liberação imediata:</strong> Seu acesso completo ao IPCA-Casa é ativado na hora assim que você confirmar acima.
                </p>
              </>
            ) : (
              <>
                <p>
                  <strong className="text-[#0b1c30]">Regra de renovação:</strong> {plan.renewalPolicy}
                </p>
                <p>
                  <strong className="text-[#0b1c30]">Cancelamento:</strong> {plan.cancellationPolicy}
                </p>
                <p>
                  <strong className="text-[#0b1c30]">Tolerância:</strong> {OVERDUE_GRACE_PERIOD_DAYS} dias corridos após o vencimento antes da suspensão automática do painel.
                </p>
              </>
            )}
          </div>
        </aside>
      </div>
    </main>
  );
};
