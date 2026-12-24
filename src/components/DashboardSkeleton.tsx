import React from 'react';

interface DashboardContentSkeletonProps {
  label?: string;
}

/**
 * Skeleton progressivo estruturado para o conteúdo interno do painel
 * enquanto os dados reais do Cloud Firestore hidratam.
 * Nunca exibe valores financeiros fictícios ou provisórios.
 */
export const DashboardContentSkeleton: React.FC<DashboardContentSkeletonProps> = ({
  label = 'Sincronizando seus dados financeiros...',
}) => {
  return (
    <div
      className="px-4 sm:px-6 lg:px-12 py-6 sm:py-8 max-w-[1440px] mx-auto w-full space-y-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      {/* Cabeçalho contextual discreto */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-2.5">
          <div className="h-3 w-36 rounded bg-[#e5ecfb] animate-pulse motion-reduce:animate-none" />
          <div className="h-7 w-64 max-w-full rounded-lg bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="flex items-center gap-2.5 text-xs font-mono text-[#45464d]">
          <span
            className="w-3.5 h-3.5 rounded-full border-2 border-[#c6c6cd] border-t-[#497cff] animate-spin shrink-0"
            aria-hidden="true"
          />
          <span>{label}</span>
        </div>
      </div>

      {/* Grade de 4 KPIs principais */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="bg-[#ffffff] border border-[#eff4ff] rounded-xl p-5 space-y-3 shadow-[0_1px_2px_rgba(11,28,48,0.03)]"
          >
            <div className="flex items-center justify-between">
              <div className="h-3 w-28 rounded bg-[#e5ecfb] animate-pulse motion-reduce:animate-none" />
              <div className="h-5 w-5 rounded bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
            </div>
            <div className="h-8 w-32 rounded-md bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
            <div className="h-3 w-40 rounded bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>

      {/* Área principal (Gráfico comparativo + Resumo lateral) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-[#ffffff] border border-[#eff4ff] rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="h-4 w-48 rounded bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
              <div className="h-3 w-72 max-w-full rounded bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
            </div>
            <div className="h-8 w-28 rounded-lg bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="h-56 w-full rounded-xl bg-[#f4f7ff] border border-[#eff4ff] flex items-end gap-3 px-6 pb-5 pt-10">
            {[42, 58, 51, 68, 62, 76, 70, 82].map((heightPct, i) => (
              <div
                key={i}
                className="flex-1 rounded-t-md bg-[#e3ecfc] animate-pulse motion-reduce:animate-none"
                style={{ height: `${heightPct}%` }}
              />
            ))}
          </div>
        </div>

        <div className="lg:col-span-4 bg-[#ffffff] border border-[#eff4ff] rounded-xl p-6 space-y-4">
          <div className="h-4 w-40 rounded bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
          <div className="space-y-3 pt-1">
            {[0, 1, 2, 3].map((row) => (
              <div
                key={row}
                className="flex items-center justify-between gap-3 py-2 border-b border-[#f4f7ff] last:border-b-0"
              >
                <div className="space-y-1.5 flex-1">
                  <div className="h-3.5 w-32 rounded bg-[#e5ecfb] animate-pulse motion-reduce:animate-none" />
                  <div className="h-2.5 w-20 rounded bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
                </div>
                <div className="h-5 w-16 rounded bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Lista de itens / categorias */}
      <div className="bg-[#ffffff] border border-[#eff4ff] rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="h-4 w-44 rounded bg-[#dce5f7] animate-pulse motion-reduce:animate-none" />
          <div className="h-8 w-32 rounded-lg bg-[#eff4ff] animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="space-y-3">
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="h-12 w-full rounded-lg bg-[#f4f7ff] animate-pulse motion-reduce:animate-none"
            />
          ))}
        </div>
      </div>
    </div>
  );
};

interface BillingConnectionRecoveryViewProps {
  userEmail?: string | null;
  errorMessage?: string | null;
  retrying?: boolean;
  onRetry: () => void;
  onReconcile: () => Promise<void> | void;
  onLogout: () => void;
}

/**
 * Tela de recuperação exibida quando a validação da assinatura (/api/billing/me)
 * sofre falha de rede ou timeout, sem jamais confundir erro transitório com falta de assinatura
 * nem liberar o painel sem autorização do backend.
 */
export const BillingConnectionRecoveryView: React.FC<BillingConnectionRecoveryViewProps> = ({
  userEmail,
  errorMessage,
  retrying = false,
  onRetry,
  onReconcile,
  onLogout,
}) => {
  const [reconciling, setReconciling] = React.useState(false);

  const handleReconcileClick = async () => {
    setReconciling(true);
    try {
      await onReconcile();
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] bg-[#f8f9ff] text-[#0b1c30] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-lg bg-[#ffffff] border border-[#dce5f7] rounded-2xl p-6 sm:p-8 shadow-[0_12px_32px_rgba(11,28,48,0.06)] space-y-6">
        <div className="space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[#497cff] font-semibold">
            IPCA-Casa • Conexão em recuperação
          </p>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0b1c30]">
            Não foi possível validar sua assinatura agora
          </h1>
          <p className="text-sm text-[#45464d] leading-relaxed">
            Sua conta{userEmail ? ` (${userEmail})` : ''} continua autenticada com segurança, mas a
            comunicação com o servidor de assinaturas oscilou ou atingiu o tempo limite.
          </p>
        </div>

        {errorMessage && (
          <div
            className="rounded-xl bg-[#fff5f5] border border-[#f8d7da] px-4 py-3 text-xs text-[#842029] leading-relaxed"
            role="alert"
          >
            {errorMessage}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying || reconciling}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0b1c30] hover:bg-[#17304f] disabled:opacity-60 text-[#ffffff] text-sm font-semibold transition-colors cursor-pointer"
          >
            {retrying ? 'Verificando novamente...' : 'Tentar novamente'}
          </button>
          <button
            type="button"
            onClick={handleReconcileClick}
            disabled={retrying || reconciling}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#eff4ff] hover:bg-[#e1ebff] disabled:opacity-60 text-[#0b1c30] text-sm font-semibold transition-colors cursor-pointer"
          >
            {reconciling ? 'Sincronizando...' : 'Verificar no Asaas'}
          </button>
        </div>

        <div className="pt-3 border-t border-[#eff4ff] flex items-center justify-between gap-3 text-xs text-[#76777d]">
          <span>Assim que a internet estabilizar, tentaremos reconectar automaticamente.</span>
          <button
            type="button"
            onClick={onLogout}
            className="text-[#45464d] hover:text-[#ba1a1a] font-medium underline shrink-0 cursor-pointer"
          >
            Sair
          </button>
        </div>
      </div>
    </div>
  );
};
