import React, { useEffect, useState } from 'react';
import {
  COMMERCIAL_PLANS,
  OVERDUE_GRACE_PERIOD_DAYS,
  PAYMENT_METHOD_LABELS,
  formatBRL,
} from '../config/billing';
import { BillingApiError } from '../services/billing';
import type { BillingPaymentRecord, BillingPlanId, BillingSnapshot, SubscriptionStatus } from '../types';
import { formatIsoDateBR } from '../utils/dates';
import { sanitizeExternalHttpsUrl } from '../utils/safeUrl';

interface SubscriberAreaCardProps {
  snapshot: BillingSnapshot | null;
  loading: boolean;
  isDemo: boolean;
  onRefresh: () => Promise<void>;
  onReconcile: () => Promise<void>;
  onGoToCheckout: (planId: BillingPlanId) => void;
  onCancelSubscription: (payload: {
    mode: 'end_of_term' | 'immediate_or_early';
    confirmEarlyPenalty?: boolean;
    reason?: string;
  }) => Promise<void>;
  onNotify?: (type: 'success' | 'error' | 'info', message: string) => void;
}

const STATUS_BADGES: Record<
  SubscriptionStatus,
  { label: string; className: string }
> = {
  none: { label: 'Sem Assinatura', className: 'bg-[#eff4ff] text-[#45464d]' },
  pending_payment: { label: 'Pagamento Pendente', className: 'bg-[#fef3c7] text-[#92400e]' },
  active: { label: 'Ativa', className: 'bg-[#86f2e4]/35 text-[#006a61]' },
  past_due_grace: { label: `Em Tolerância (${OVERDUE_GRACE_PERIOD_DAYS}d)`, className: 'bg-[#fef3c7] text-[#92400e]' },
  suspended: { label: 'Suspensa por Atraso', className: 'bg-[#ffdad6]/70 text-[#ba1a1a]' },
  canceled: { label: 'Cancelada', className: 'bg-[#eff4ff] text-[#45464d]' },
  completed_annual: { label: 'Anual Concluído (12/12)', className: 'bg-[#dce9ff] text-[#0b1c30]' },
  refunded: { label: 'Estornada', className: 'bg-[#ffdad6]/70 text-[#ba1a1a]' },
};

const PAYMENT_STATUS_LABEL: Record<BillingPaymentRecord['status'], string> = {
  PENDING: 'Aguardando pagamento',
  CONFIRMED: 'Confirmado',
  RECEIVED: 'Recebido',
  OVERDUE: 'Vencida',
  REFUNDED: 'Estornado',
  DELETED: 'Cancelado',
  AWAITING_RISK_ANALYSIS: 'Em análise',
  REPROVED: 'Reprovado',
  REFUSED: 'Recusado',
};

export const SubscriberAreaCard: React.FC<SubscriberAreaCardProps> = ({
  snapshot,
  loading,
  isDemo,
  onRefresh,
  onReconcile,
  onGoToCheckout,
  onCancelSubscription,
  onNotify,
}) => {
  const [reconciling, setReconciling] = useState(false);
  const [cancelModalMode, setCancelModalMode] = useState<'none' | 'choose' | 'confirm_early_penalty'>(
    'none'
  );
  const [cancelReason, setCancelReason] = useState('');
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [penaltyPromptMsg, setPenaltyPromptMsg] = useState<string | null>(null);
  const [activePixPayment, setActivePixPayment] = useState<BillingPaymentRecord | null>(null);

  useEffect(() => {
    if (!activePixPayment && cancelModalMode === 'none') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (activePixPayment) {
        setActivePixPayment(null);
      } else if (cancelModalMode !== 'none' && !canceling) {
        setCancelModalMode('none');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePixPayment, cancelModalMode, canceling]);

  if (isDemo) {
    return (
      <section className="bg-[#ffffff] rounded-2xl p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#eff4ff]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#eff4ff] flex items-center justify-center text-[#006a61]">
              <span className="material-symbols-outlined text-[20px]">credit_card</span>
            </div>
            <div>
              <h2 className="text-base font-bold text-[#0b1c30]">Área do Assinante e Faturamento</h2>
              <p className="text-xs text-[#45464d]">
                Sessão demonstrativa isolada — cobranças e assinaturas reais aplicam-se apenas a contas cadastradas.
              </p>
            </div>
          </div>
          <span className="px-2.5 py-0.5 rounded bg-[#eff4ff] text-[#45464d] font-mono text-[10px] font-bold">
            Modo Demo
          </span>
        </div>

        <p className="text-xs text-[#45464d] leading-relaxed">
          Para contratar o Plano Mensal ({formatBRL(COMMERCIAL_PLANS.monthly.monthlyPrice)}/mês) ou o Plano Anual (12 ×{' '}
          {formatBRL(COMMERCIAL_PLANS.annual.monthlyPrice)}/mês), saia da demonstração e entre com sua conta Firebase.
        </p>
      </section>
    );
  }

  const subscription = snapshot?.subscription || null;
  const payments = snapshot?.payments || [];
  const access = snapshot?.access;
  const effectiveStatus: SubscriptionStatus = access?.status || subscription?.status || 'none';
  const statusBadge = STATUS_BADGES[effectiveStatus];
  const planDef = subscription ? COMMERCIAL_PLANS[subscription.planId] : null;
  const isFreeSubscription = Boolean(
    subscription && subscription.monthlyValue === 0 && !subscription.asaasSubscriptionId
  );

  const handleReconcileClick = async () => {
    setReconciling(true);
    try {
      await onReconcile();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Falha ao sincronizar assinatura com o Asaas.';
      onNotify?.('error', msg);
    } finally {
      setReconciling(false);
    }
  };

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify?.('success', `${label} copiado.`);
    } catch {
      onNotify?.('error', 'Não foi possível copiar automaticamente.');
    }
  };

  const executeCancel = async (
    mode: 'end_of_term' | 'immediate_or_early',
    confirmEarlyPenalty = false
  ) => {
    setCanceling(true);
    setCancelError(null);
    try {
      await onCancelSubscription({
        mode,
        confirmEarlyPenalty,
        reason: cancelReason.trim() || undefined,
      });
      setCancelModalMode('none');
      setPenaltyPromptMsg(null);
      setCancelReason('');
    } catch (err) {
      if (err instanceof BillingApiError && err.code === 'EARLY_CANCELLATION_CONFIRMATION_REQUIRED') {
        setPenaltyPromptMsg(err.message);
        setCancelModalMode('confirm_early_penalty');
      } else {
        setCancelError(
          err instanceof BillingApiError
            ? err.message
            : 'Não foi possível processar o cancelamento no momento.'
        );
      }
    } finally {
      setCanceling(false);
    }
  };

  const annualProgressPercent =
    subscription?.planId === 'annual' && subscription.maxPayments
      ? Math.min(100, Math.round((subscription.paidCyclesCount / subscription.maxPayments) * 100))
      : 0;

  return (
    <section className="bg-[#ffffff] rounded-2xl p-4 sm:p-6 shadow-sm border border-[#eff4ff] flex flex-col gap-5 sm:gap-6">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#eff4ff]">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#eff4ff] flex items-center justify-center text-[#006a61] shrink-0">
            <span className="material-symbols-outlined text-[22px]">credit_card</span>
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-[#0b1c30]">Área do Assinante & Faturamento</h2>
            <p className="text-xs text-[#45464d]">
              Status da assinatura recorrente, progresso de ciclos, faturas e cancelamento via Asaas.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2.5 py-1 rounded font-mono text-[11px] font-bold ${statusBadge.className}`}>
            {statusBadge.label}
          </span>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="min-h-[40px] sm:h-8 px-3 rounded-lg bg-[#eff4ff] hover:bg-[#dce9ff] text-xs font-mono font-semibold text-[#0b1c30] cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Atualizando...' : 'Recarregar'}
          </button>
        </div>
      </div>

      {/* Sem assinatura ainda */}
      {!subscription && (
        <div className="p-5 rounded-2xl bg-[#f8f9ff] border border-[#dce9ff] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-bold text-[#0b1c30]">Nenhuma assinatura ativa neste momento</h3>
            <p className="text-xs text-[#45464d] max-w-xl leading-relaxed">
              Contrate o Plano Mensal ({formatBRL(COMMERCIAL_PLANS.monthly.monthlyPrice)}/mês) ou o Plano Anual (12 ×{' '}
              {formatBRL(COMMERCIAL_PLANS.annual.monthlyPrice)}/mês) para liberar todos os módulos do seu orçamento pessoal.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onGoToCheckout('monthly')}
              className="h-10 px-4 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
            >
              Assinar Mensal
            </button>
            <button
              type="button"
              onClick={() => onGoToCheckout('annual')}
              className="h-10 px-4 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
            >
              Assinar Anual
            </button>
          </div>
        </div>
      )}

      {/* Detalhes da assinatura existente */}
      {subscription && planDef && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-1">
              <span className="text-[11px] font-mono text-[#76777d]">Plano Contratado</span>
              <span className="text-sm font-bold text-[#0b1c30]">{subscription.planName}</span>
              <span className="text-xs font-mono font-semibold text-[#006a61] tabular-nums">
                {formatBRL(subscription.monthlyValue)}/mês
              </span>
            </div>

            <div className="p-4 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-1">
              <span className="text-[11px] font-mono text-[#76777d]">
                {isFreeSubscription ? 'Cobrança' : 'Meio de Pagamento'}
              </span>
              <span className="text-sm font-bold text-[#0b1c30]">
                {isFreeSubscription
                  ? 'Isento (Cupom 100%)'
                  : PAYMENT_METHOD_LABELS[subscription.billingType]}
              </span>
              <span className="text-[11px] font-mono text-[#45464d]">
                {isFreeSubscription
                  ? 'Sem cobrança ativa (R$ 0,00)'
                  : subscription.cardBrand && subscription.cardLast4
                    ? `${subscription.cardBrand} •••• ${subscription.cardLast4}`
                    : 'Cobrança recorrente mensal'}
              </span>
            </div>

            <div className="p-4 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-1">
              <span className="text-[11px] font-mono text-[#76777d]">
                {isFreeSubscription ? 'Vigência' : 'Próximo Vencimento'}
              </span>
              <span className="text-sm font-bold font-mono text-[#0b1c30]">
                {subscription.nextDueDate
                  ? formatIsoDateBR(subscription.nextDueDate)
                  : isFreeSubscription
                    ? 'Sem vencimento'
                    : '—'}
              </span>
              <span className="text-[11px] font-mono text-[#45464d]">
                {subscription.accessUntil
                  ? `Acesso vigente até ${formatIsoDateBR(subscription.accessUntil)}`
                  : isFreeSubscription && subscription.status === 'active'
                    ? 'Acesso gratuito ativo (sem cobrança)'
                    : 'Aguardando confirmação inicial'}
              </span>
            </div>

            <div className="p-4 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] flex flex-col gap-1">
              <span className="text-[11px] font-mono text-[#76777d]">
                {isFreeSubscription ? 'Tipo de Acesso' : 'Ciclos Pagos'}
              </span>
              <span className="text-sm font-bold font-mono text-[#0b1c30] tabular-nums">
                {isFreeSubscription
                  ? '100% Gratuito'
                  : subscription.maxPayments
                    ? `${subscription.paidCyclesCount} de ${subscription.maxPayments}`
                    : `${subscription.paidCyclesCount} ciclo(s)`}
              </span>
              <span className="text-[11px] text-[#45464d]">
                {isFreeSubscription
                  ? 'Nenhuma fatura gerada'
                  : subscription.cancelAtPeriodEnd
                    ? 'Sem renovação ao término'
                    : 'Tolerância de atraso: 5 dias'}
              </span>
            </div>
          </div>

          {/* Condição promocional / Cupom contratado */}
          {subscription.couponContract && (
            <div className="p-4 rounded-xl bg-[#86f2e4]/15 border border-[#006a61]/25 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-col gap-0.5">
                <span className="font-mono font-bold text-[#006a61]">
                  🎟️ Cupom {subscription.couponContract.code} vinculado ao contrato
                </span>
                <span className="text-[11px] text-[#45464d]">
                  {subscription.couponContract.durationLabel} • De{' '}
                  <span className="line-through">
                    {formatBRL(subscription.couponContract.originalMonthlyValue)}
                  </span>{' '}
                  por{' '}
                  <strong className="font-mono text-[#0b1c30]">
                    {formatBRL(subscription.couponContract.discountedMonthlyValue)}/mês
                  </strong>{' '}
                  (-{formatBRL(subscription.couponContract.discountAmountPerCycle)})
                </span>
              </div>
              <span className="px-2.5 py-1 rounded bg-[#ffffff] border border-[#006a61]/20 font-mono text-[11px] font-semibold text-[#0b1c30]">
                {subscription.couponContract.regularPriceRestoredInAsaas
                  ? 'Valor regular restaurado nos próximos ciclos'
                  : subscription.couponContract.durationType === 'FOREVER'
                    ? 'Desconto recorrente ativo'
                    : `Ciclos com desconto: ${subscription.couponContract.appliedCyclesCount}${
                        subscription.couponContract.durationCycles
                          ? `/${subscription.couponContract.durationCycles}`
                          : ''
                      }`}
              </span>
            </div>
          )}

          {/* Barra de progresso do compromisso anual de 12 meses */}
          {!isFreeSubscription && subscription.planId === 'annual' && subscription.maxPayments && (
            <div className="p-4 rounded-xl bg-[#eff4ff]/50 border border-[#dce9ff] flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#0b1c30]">
                  Progresso do Compromisso Anual (12 mensalidades de {formatBRL(subscription.monthlyValue)})
                </span>
                <span className="font-mono font-bold text-[#006a61] tabular-nums">
                  {subscription.paidCyclesCount}/{subscription.maxPayments} ({annualProgressPercent}%)
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-[#ffffff] border border-[#dce9ff] overflow-hidden">
                <div
                  className="h-full bg-[#006a61] transition-all"
                  style={{ width: `${annualProgressPercent}%` }}
                />
              </div>
              <p className="text-[11px] text-[#45464d]">
                {planDef.renewalPolicy}
              </p>
            </div>
          )}

          {/* Alerta de período de tolerância (5 dias corridos) */}
          {access?.inGracePeriod && access.graceUntil && (
            <div className="p-4 rounded-xl bg-[#fef3c7]/70 border border-[#f59e0b]/40 text-xs text-[#92400e] flex flex-col gap-1">
              <strong>Atenção: cobrança vencida dentro do prazo de tolerância</strong>
              <span>
                {access.reason} Regularize a fatura pendente abaixo antes de{' '}
                <strong>{formatIsoDateBR(access.graceUntil)}</strong> para evitar a suspensão automática do painel.
              </span>
            </div>
          )}

          {/* Ações */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#eff4ff]">
            <div className="flex flex-wrap items-center gap-2.5">
              {!isFreeSubscription && (
                <button
                  type="button"
                  onClick={handleReconcileClick}
                  disabled={reconciling}
                  className="min-h-[40px] sm:h-9 px-4 rounded-lg bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <span
                    className={`material-symbols-outlined text-[16px] ${
                      reconciling ? 'animate-spin' : ''
                    }`}
                    aria-hidden="true"
                  >
                    sync
                  </span>
                  <span>{reconciling ? 'Consultando Asaas...' : 'Atualizar Status no Asaas'}</span>
                </button>
              )}

              {(effectiveStatus === 'pending_payment' ||
                effectiveStatus === 'suspended' ||
                effectiveStatus === 'canceled' ||
                effectiveStatus === 'completed_annual' ||
                effectiveStatus === 'refunded') && (
                <button
                  type="button"
                  onClick={() => onGoToCheckout(subscription.planId)}
                  className="min-h-[40px] sm:h-9 px-4 rounded-lg bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
                >
                  {effectiveStatus === 'pending_payment'
                    ? 'Trocar Forma de Pagamento / Finalizar'
                    : 'Contratar Novo Plano'}
                </button>
              )}
            </div>

            {effectiveStatus !== 'canceled' &&
              effectiveStatus !== 'refunded' &&
              effectiveStatus !== 'completed_annual' && (
                <button
                  type="button"
                  onClick={() => {
                    setCancelError(null);
                    setPenaltyPromptMsg(null);
                    setCancelModalMode('choose');
                  }}
                  className="min-h-[40px] sm:h-9 px-4 rounded-lg bg-[#ffdad6]/50 hover:bg-[#ffdad6] text-[#ba1a1a] text-xs font-mono font-semibold cursor-pointer"
                >
                  Gerenciar Cancelamento
                </button>
              )}
          </div>
        </>
      )}

      {/* Histórico de Cobranças / Faturas */}
      {payments.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-[#45464d]">
            Histórico de Faturas e Pagamentos
          </h3>
          <div className="overflow-x-auto scroll-touch-x border border-[#eff4ff] rounded-xl">
            <table className="w-full min-w-[580px] text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#f8f9ff] text-[#45464d] font-mono text-[11px] border-b border-[#eff4ff]">
                  <th className="py-2.5 px-3">Vencimento</th>
                  <th className="py-2.5 px-3">Meio</th>
                  <th className="py-2.5 px-3">Valor</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eff4ff]">
                {payments.map((pay) => (
                  <tr key={pay.id} className="hover:bg-[#f8f9ff]/60">
                    <td className="py-2.5 px-3 font-mono text-[#0b1c30]">
                      {formatIsoDateBR(pay.dueDate)}
                    </td>
                    <td className="py-2.5 px-3 text-[#45464d]">
                      {PAYMENT_METHOD_LABELS[pay.billingType]}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold text-[#0b1c30] tabular-nums">
                      <div>{formatBRL(pay.value)}</div>
                      {pay.couponCode && typeof pay.discountAmount === 'number' && pay.discountAmount > 0 && (
                        <div className="text-[10px] font-normal text-[#006a61]">
                          Cupom {pay.couponCode} (-{formatBRL(pay.discountAmount)})
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          pay.status === 'CONFIRMED' || pay.status === 'RECEIVED'
                            ? 'bg-[#86f2e4]/30 text-[#006a61]'
                            : pay.status === 'OVERDUE' || pay.status === 'REFUSED' || pay.status === 'REPROVED'
                              ? 'bg-[#ffdad6]/60 text-[#ba1a1a]'
                              : 'bg-[#eff4ff] text-[#45464d]'
                        }`}
                      >
                        {PAYMENT_STATUS_LABEL[pay.status]}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {pay.pixPayload &&
                          (pay.status === 'PENDING' || pay.status === 'OVERDUE') && (
                            <button
                              type="button"
                              onClick={() => setActivePixPayment(pay)}
                              className="px-2.5 py-1 rounded bg-[#eff4ff] hover:bg-[#dce9ff] text-[11px] font-mono font-semibold text-[#0b1c30] cursor-pointer"
                            >
                              Ver Pix
                            </button>
                          )}
                        {pay.boletoIdentificationField &&
                          (pay.status === 'PENDING' || pay.status === 'OVERDUE') && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(
                                  pay.boletoIdentificationField || '',
                                  'Linha digitável'
                                )
                              }
                              className="px-2.5 py-1 rounded bg-[#eff4ff] hover:bg-[#dce9ff] text-[11px] font-mono font-semibold text-[#0b1c30] cursor-pointer"
                            >
                              Copiar Boleto
                            </button>
                          )}
                        {(() => {
                          const safeInvoiceHref =
                            sanitizeExternalHttpsUrl(pay.invoiceUrl) ||
                            sanitizeExternalHttpsUrl(pay.bankSlipUrl);
                          if (!safeInvoiceHref) return null;
                          return (
                            <a
                              href={safeInvoiceHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[11px] font-mono font-semibold text-[#497cff] hover:underline"
                            >
                              Fatura ↗
                            </a>
                          );
                        })()}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal Pix rápido da fatura */}
      {activePixPayment && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActivePixPayment(null);
          }}
          className="fixed inset-0 bg-[#213145]/60 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4"
        >
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-[#eff4ff] flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#eff4ff]">
              <h3 className="text-sm font-bold text-[#0b1c30]">Pagamento Pix da Mensalidade</h3>
              <button
                type="button"
                onClick={() => setActivePixPayment(null)}
                className="min-h-[36px] px-2.5 rounded-lg text-xs font-mono text-[#76777d] hover:text-[#0b1c30] hover:bg-[#eff4ff] cursor-pointer"
              >
                Fechar ✕
              </button>
            </div>
            {activePixPayment.pixEncodedImage && (
              <img
                src={`data:image/png;base64,${activePixPayment.pixEncodedImage}`}
                alt="QR Code Pix"
                className="w-44 h-44 sm:w-48 sm:h-48 max-w-full mx-auto rounded-xl border border-[#dce9ff] p-2 object-contain"
              />
            )}
            {activePixPayment.pixPayload && (
              <div className="flex flex-col gap-2">
                <input
                  type="text"
                  readOnly
                  value={activePixPayment.pixPayload}
                  aria-label="Código Pix"
                  className="h-10 sm:h-9 px-3 rounded-lg border border-[#c6c6cd] font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyText(activePixPayment.pixPayload || '', 'Código Pix')
                  }
                  className="min-h-[44px] sm:h-9 rounded-lg bg-[#000000] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer"
                >
                  Copiar Pix Copia e Cola
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de Gerenciamento de Cancelamento */}
      {cancelModalMode !== 'none' && subscription && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !canceling) setCancelModalMode('none');
          }}
          className="fixed inset-0 bg-[#213145]/60 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4"
        >
          <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-[#eff4ff] flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
              <h3 className="text-base font-bold text-[#0b1c30]">
                {cancelModalMode === 'confirm_early_penalty'
                  ? 'Confirmar Multa Contratual (Plano Anual)'
                  : `Cancelar ${subscription.planName}`}
              </h3>
              <button
                type="button"
                disabled={canceling}
                onClick={() => setCancelModalMode('none')}
                className="min-h-[36px] px-2.5 rounded-lg text-xs font-mono text-[#76777d] hover:text-[#0b1c30] hover:bg-[#eff4ff] cursor-pointer disabled:opacity-50"
              >
                Fechar ✕
              </button>
            </div>

            {cancelModalMode === 'choose' && subscription.planId === 'monthly' && (
              <div className="flex flex-col gap-3 text-xs text-[#45464d]">
                <p className="leading-relaxed">
                  O <strong>Plano Mensal</strong> não possui fidelidade nem multa. Ao confirmar o cancelamento, todas as cobranças futuras serão interrompidas no Asaas e você manterá o acesso até o encerramento do período já pago.
                </p>
                <label className="flex flex-col gap-1">
                  <span className="font-mono text-[#76777d]">Motivo (opcional):</span>
                  <input
                    type="text"
                    maxLength={200}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Ex: Pausa temporária no acompanhamento"
                    className="h-10 sm:h-9 px-3 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30]"
                  />
                </label>
                {cancelError && (
                  <div className="p-3 rounded-xl bg-[#ffdad6]/50 text-[#ba1a1a] font-mono text-xs">
                    {cancelError}
                  </div>
                )}
                <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCancelModalMode('none')}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-semibold cursor-pointer"
                  >
                    Manter Assinatura
                  </button>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => void executeCancel('immediate_or_early')}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#ba1a1a] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {canceling ? 'Cancelando...' : 'Confirmar Cancelamento'}
                  </button>
                </div>
              </div>
            )}

            {cancelModalMode === 'choose' && subscription.planId === 'annual' && (
              <div className="flex flex-col gap-3 text-xs text-[#45464d]">
                <p className="leading-relaxed">
                  Você contratou o <strong>Plano Anual com compromisso de 12 meses</strong> ({subscription.paidCyclesCount}/12 mensalidades pagas). Escolha como deseja prosseguir:
                </p>

                <div className="p-3.5 rounded-xl bg-[#f8f9ff] border border-[#dce9ff] flex flex-col gap-2">
                  <strong className="text-[#0b1c30]">
                    1. Encerrar ao fim dos 12 meses (sem multa)
                  </strong>
                  <p>
                    Você continua cumprindo os 12 ciclos contratados normalmente e garantimos que não haverá nova contratação automática ao final.
                  </p>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => void executeCancel('end_of_term')}
                    className="self-stretch sm:self-start min-h-[40px] sm:h-8 px-3.5 rounded-lg bg-[#006a61] text-[#ffffff] font-mono text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {canceling ? 'Salvando...' : 'Não renovar ao final dos 12 meses'}
                  </button>
                </div>

                <div className="p-3.5 rounded-xl bg-[#ffdad6]/25 border border-[#ba1a1a]/30 flex flex-col gap-2">
                  <strong className="text-[#ba1a1a]">
                    2. Solicitar rescisão antecipada (com multa contratual)
                  </strong>
                  <p>
                    Interrompe imediatamente as próximas cobranças recorrentes no Asaas sujeito à cláusula de multa contratual vigente.
                  </p>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => void executeCancel('immediate_or_early', false)}
                    className="self-stretch sm:self-start min-h-[40px] sm:h-8 px-3.5 rounded-lg bg-[#ba1a1a] text-[#ffffff] font-mono text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {canceling ? 'Consultando regra...' : 'Solicitar Rescisão Antecipada'}
                  </button>
                </div>

                {cancelError && (
                  <div className="p-3 rounded-xl bg-[#ffdad6]/50 text-[#ba1a1a] font-mono text-xs leading-relaxed">
                    {cancelError}
                  </div>
                )}
              </div>
            )}

            {cancelModalMode === 'confirm_early_penalty' && (
              <div className="flex flex-col gap-4 text-xs text-[#45464d]">
                <div className="p-3.5 rounded-xl bg-[#ffdad6]/40 border border-[#ba1a1a]/30 text-[#ba1a1a] font-mono leading-relaxed">
                  {penaltyPromptMsg}
                </div>
                {cancelError && (
                  <div className="p-3 rounded-xl bg-[#ffdad6]/50 text-[#ba1a1a] font-mono text-xs">
                    {cancelError}
                  </div>
                )}
                <div className="flex flex-col-reverse sm:flex-row justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCancelModalMode('choose')}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-semibold cursor-pointer"
                  >
                    Voltar
                  </button>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => void executeCancel('immediate_or_early', true)}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#ba1a1a] text-[#ffffff] text-xs font-mono font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {canceling ? 'Processando...' : 'Confirmar Rescisão e Interromper Cobranças'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
