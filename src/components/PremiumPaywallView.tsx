import React, { useEffect, useState } from 'react';
import { COMMERCIAL_PLANS, formatBRL } from '../config/billing';
import type { BillingPlanId, BillingSnapshot } from '../types';

interface PremiumPaywallViewProps {
  snapshot: BillingSnapshot | null;
  userEmail?: string;
  onGoToCheckout: (planId: BillingPlanId) => void;
  onReconcile: () => Promise<void>;
  onSilentRefresh?: () => Promise<void>;
  onEnterDemo: () => void;
  onLogout: () => void;
}

export const PremiumPaywallView: React.FC<PremiumPaywallViewProps> = ({
  snapshot,
  userEmail,
  onGoToCheckout,
  onReconcile,
  onSilentRefresh,
  onEnterDemo,
  onLogout,
}) => {
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const status = snapshot?.access?.status || snapshot?.subscription?.status || 'none';
  const activeOrder = snapshot?.activeOrder || null;
  const hasRecoverableOrder = Boolean(
    activeOrder &&
      ['awaiting_payment_method', 'pending_payment', 'expired', 'refused'].includes(
        activeOrder.status
      )
  );
  const reason =
    snapshot?.access?.reason ||
    'Sua conta está autenticada, mas exige uma assinatura ativa do IPCA-Casa para liberar o painel financeiro.';

  useEffect(() => {
    if (!onSilentRefresh || (status !== 'pending_payment' && status !== 'past_due_grace')) {
      return;
    }
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 20) {
        window.clearInterval(timer);
        return;
      }
      void onSilentRefresh();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [onSilentRefresh, status]);

  const handleCheckPayment = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      await onReconcile();
    } catch (err) {
      setCheckError(
        err instanceof Error
          ? err.message
          : 'Não foi possível verificar o status do pagamento no momento.'
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] bg-[#f8f9ff] text-[#0b1c30] flex items-center justify-center px-4 sm:px-6 py-8 sm:py-12 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="max-w-3xl w-full bg-[#ffffff] rounded-3xl p-5 sm:p-8 border border-[#eff4ff] shadow-xl flex flex-col gap-5 sm:gap-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#eff4ff]">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-[#000000] text-[#ffffff] flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[24px]" aria-hidden="true">
                workspace_premium
              </span>
            </div>
            <div className="min-w-0">
              <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#006a61]">
                Acesso Exclusivo para Assinantes
              </span>
              <h1 className="text-xl sm:text-2xl font-bold text-[#0b1c30] leading-tight">
                {status === 'pending_payment'
                  ? 'Aguardando confirmação do seu pagamento'
                  : status === 'suspended'
                    ? 'Assinatura suspensa após o prazo de tolerância'
                    : status === 'canceled'
                      ? 'Assinatura cancelada — reative seu acesso'
                      : hasRecoverableOrder
                        ? 'Retome sua contratação em andamento'
                        : 'Escolha seu plano para acessar o Painel IPCA-Casa'}
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] sm:h-9 px-3.5 rounded-lg bg-[#eff4ff] hover:bg-[#ffdad6]/40 text-xs font-mono font-semibold text-[#45464d] hover:text-[#ba1a1a] cursor-pointer max-w-full truncate"
          >
            Sair ({userEmail || 'conta'})
          </button>
        </div>

        <div className="p-4 rounded-2xl bg-[#f8f9ff] border border-[#dce9ff] text-xs text-[#45464d] leading-relaxed">
          <strong className="text-[#0b1c30] block mb-1">Situação atual da conta:</strong>
          <span>{reason}</span>
          {checkError && (
            <p role="alert" className="mt-2 text-[#ba1a1a] font-semibold">
              {checkError}
            </p>
          )}
        </div>

        {hasRecoverableOrder && activeOrder && (
          <div className="p-5 rounded-2xl bg-[#eff4ff] border-2 border-[#497cff]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#006a61]">
                Contratação Registrada • Pedido {activeOrder.id.slice(0, 14)}
              </span>
              <strong className="text-sm text-[#0b1c30]">
                {activeOrder.planName} ({formatBRL(activeOrder.finalAmount)}/mês)
              </strong>
              <p className="text-xs text-[#45464d] leading-relaxed">
                {activeOrder.status === 'pending_payment'
                  ? 'Sua cobrança já foi gerada e está vinculada à sua conta. Conclua o pagamento para liberar o acesso automaticamente.'
                  : activeOrder.status === 'expired' || activeOrder.status === 'refused'
                    ? 'A cobrança anterior expirou ou foi recusada. Retome o checkout para gerar uma nova cobrança sem perder seu cadastro.'
                    : 'Seu cadastro foi concluído! Falta apenas escolher o meio de pagamento para ativar o painel Premium.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToCheckout(activeOrder.planId)}
              className="h-11 px-5 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-bold cursor-pointer shrink-0"
            >
              Continuar Pagamento Agora
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-5 rounded-2xl border border-[#dce9ff] bg-[#ffffff] flex flex-col justify-between gap-4">
            <div>
              <span className="font-mono text-[11px] font-bold uppercase text-[#45464d]">
                {COMMERCIAL_PLANS.monthly.name}
              </span>
              <div className="text-2xl font-extrabold font-mono text-[#0b1c30] mt-1 tabular-nums">
                {formatBRL(COMMERCIAL_PLANS.monthly.monthlyPrice)}
                <span className="text-xs font-normal text-[#76777d]">/mês</span>
              </div>
              <p className="text-xs text-[#45464d] mt-1">
                Sem fidelidade. Pix, Cartão de Crédito ou Boleto Bancário.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToCheckout('monthly')}
              className="min-h-[44px] sm:h-10 px-4 rounded-xl bg-[#eff4ff] hover:bg-[#dce9ff] text-[#0b1c30] text-xs font-mono font-bold cursor-pointer"
            >
              {status === 'pending_payment' && snapshot?.subscription?.planId === 'monthly'
                ? 'Concluir Pagamento Mensal'
                : 'Contratar Plano Mensal'}
            </button>
          </div>

          <div className="p-5 rounded-2xl border-2 border-[#0b1c30] bg-[#ffffff] flex flex-col justify-between gap-4">
            <div>
              <span className="font-mono text-[11px] font-bold uppercase text-[#006a61]">
                {COMMERCIAL_PLANS.annual.name} • Economia de R$ 120/ano
              </span>
              <div className="text-2xl font-extrabold font-mono text-[#006a61] mt-1 tabular-nums">
                {formatBRL(COMMERCIAL_PLANS.annual.monthlyPrice)}
                <span className="text-xs font-normal text-[#76777d]">/mês × 12</span>
              </div>
              <p className="text-xs text-[#45464d] mt-1">
                12 mensalidades recorrentes via Cartão de Crédito ou Pix (R$ 358,80 no ano).
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToCheckout('annual')}
              className="min-h-[44px] sm:h-10 px-4 rounded-xl bg-[#000000] hover:bg-[#213145] text-[#ffffff] text-xs font-mono font-bold cursor-pointer"
            >
              {status === 'pending_payment' && snapshot?.subscription?.planId === 'annual'
                ? 'Concluir Pagamento Anual'
                : 'Contratar Plano Anual'}
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-3 pt-4 border-t border-[#eff4ff]">
          <button
            type="button"
            onClick={handleCheckPayment}
            disabled={checking}
            className="min-h-[44px] sm:h-10 px-4 rounded-xl bg-[#006a61] hover:bg-[#005049] text-[#ffffff] text-xs font-mono font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <span
              className={`material-symbols-outlined text-[16px] ${
                checking ? 'animate-spin' : ''
              }`}
              aria-hidden="true"
            >
              sync
            </span>
            <span>{checking ? 'Consultando Asaas...' : 'Já paguei — Verificar no Asaas'}</span>
          </button>

          <button
            type="button"
            onClick={onEnterDemo}
            className="min-h-[40px] text-xs font-semibold text-[#45464d] hover:text-[#0b1c30] underline underline-offset-4 cursor-pointer text-center sm:text-left"
          >
            Ou explorar a demonstração ilustrativa (/demo)
          </button>
        </div>
      </div>
    </div>
  );
};
