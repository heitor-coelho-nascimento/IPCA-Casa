/**
 * IPCA-Minha Casa — Motor Determinístico de Validação e Integridade de Extratos Bancários
 *
 * 100% código tradicional (zero IA generativa):
 * - Confere matematicamente Saldo Inicial + Entradas - Saídas = Saldo Final (tolerância R$ 0,05);
 * - Valida saldos correntes linha a linha quando disponíveis (em ordem crescente ou decrescente);
 * - Compara totais declarados no documento (quando presentes) com a soma das transações extraídas;
 * - Detecta leituras incompletas (páginas faltantes, erro de OCR ou extrato multipágina com 0–2 lançamentos);
 * - Garante que nenhuma leitura divergente ou parcial seja marcada como "Concluído" silenciosamente.
 */

import type {
  ExtractedExpenseItem,
  StatementIgnoredReasonSummary,
  StatementValidationSummary,
} from '../../types/index.js';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatBrl(n: number): string {
  return `R$ ${n.toFixed(2).replace('.', ',')}`;
}

export function resolveExpenseCashflowDirection(exp: ExtractedExpenseItem): 'entrada' | 'saida' {
  if (exp.cashflowDirection === 'entrada' || exp.cashflowDirection === 'saida') {
    return exp.cashflowDirection;
  }
  return exp.movementType === 'credito' ? 'entrada' : 'saida';
}

export function validateBankStatementIntegrity(params: {
  expenses: ExtractedExpenseItem[];
  openingBalance?: number | null;
  closingBalance?: number | null;
  declaredTotalCredits?: number | null;
  declaredTotalDebits?: number | null;
  pagesTotal?: number;
  pagesProcessed?: number;
  failedPages?: number[];
  truncated?: boolean;
  ignoredReasons?: StatementIgnoredReasonSummary[];
  isSingleVoucher?: boolean;
}): StatementValidationSummary {
  const expenses = Array.isArray(params.expenses) ? params.expenses : [];
  const pagesTotal = Math.max(1, params.pagesTotal ?? 1);
  const pagesProcessed = Math.max(0, params.pagesProcessed ?? pagesTotal);
  const ignoredReasons = (params.ignoredReasons || []).filter((r) => r.count > 0);
  const ignoredLinesCount = ignoredReasons.reduce((sum, r) => sum + r.count, 0);

  let inflowsCount = 0;
  let outflowsCount = 0;
  let internalTransfersCount = 0;
  let cardBillPaymentsCount = 0;
  let totalInflows = 0;
  let totalOutflows = 0;
  let categorizedCount = 0;
  let needsReviewCount = 0;
  let invalidRowsCount = 0;

  for (const exp of expenses) {
    const dir = resolveExpenseCashflowDirection(exp);
    const amt = typeof exp.amount === 'number' && Number.isFinite(exp.amount) && exp.amount > 0 ? exp.amount : 0;

    if (dir === 'entrada') {
      inflowsCount += 1;
      totalInflows += amt;
    } else {
      outflowsCount += 1;
      totalOutflows += amt;
    }

    if (exp.isInternalTransfer || exp.movementType === 'transferencia') {
      internalTransfersCount += 1;
    }
    if (exp.isCardBillPayment || exp.movementType === 'pagamento_cartao') {
      cardBillPaymentsCount += 1;
    }

    if (exp.category && exp.category !== 'Outros gastos' && exp.category !== 'Outros') {
      categorizedCount += 1;
    }
    if (exp.needsReview) {
      needsReviewCount += 1;
    }

    const hasValidDate = Boolean(exp.date && /^\d{4}-\d{2}-\d{2}$/.test(exp.date));
    const hasValidAmount = amt > 0;
    const hasValidDesc = Boolean(exp.description && exp.description.trim().length >= 2);
    if (!hasValidDate || !hasValidAmount || !hasValidDesc) {
      invalidRowsCount += 1;
    }
  }

  totalInflows = round2(totalInflows);
  totalOutflows = round2(totalOutflows);

  const openingBalance =
    typeof params.openingBalance === 'number' && Number.isFinite(params.openingBalance)
      ? round2(params.openingBalance)
      : null;
  const closingBalance =
    typeof params.closingBalance === 'number' && Number.isFinite(params.closingBalance)
      ? round2(params.closingBalance)
      : null;

  const issues: string[] = [];

  // 1. Conferência matemática: Saldo Inicial + Entradas - Saídas = Saldo Final
  let expectedClosingBalance: number | null = null;
  let balanceDelta: number | null = null;
  let balanceCheckStatus: StatementValidationSummary['balanceCheckStatus'] = 'not_applicable';

  if (openingBalance !== null && closingBalance !== null) {
    expectedClosingBalance = round2(openingBalance + totalInflows - totalOutflows);
    balanceDelta = round2(closingBalance - expectedClosingBalance);
    if (Math.abs(balanceDelta) <= 0.05) {
      balanceCheckStatus = 'matched';
    } else {
      balanceCheckStatus = 'divergent';
      issues.push(
        `Divergência de saldo: Saldo inicial (${formatBrl(openingBalance)}) + Entradas (${formatBrl(
          totalInflows
        )}) - Saídas (${formatBrl(totalOutflows)}) = ${formatBrl(
          expectedClosingBalance
        )}, diferente do saldo final informado (${formatBrl(closingBalance)}; diferença de ${formatBrl(
          Math.abs(balanceDelta)
        )}). Verifique se alguma transação deixou de ser lida ou foi ignorada.`
      );
    }
  }

  // 2. Conferência de totais declarados no extrato (se presentes)
  if (
    typeof params.declaredTotalCredits === 'number' &&
    Number.isFinite(params.declaredTotalCredits) &&
    params.declaredTotalCredits > 0
  ) {
    const diff = round2(Math.abs(totalInflows - params.declaredTotalCredits));
    if (diff > 0.05) {
      issues.push(
        `Soma das entradas extraídas (${formatBrl(totalInflows)}) difere do total de entradas informado no extrato (${formatBrl(
          params.declaredTotalCredits
        )}; diferença de ${formatBrl(diff)}).`
      );
    }
  }
  if (
    typeof params.declaredTotalDebits === 'number' &&
    Number.isFinite(params.declaredTotalDebits) &&
    params.declaredTotalDebits > 0
  ) {
    const diff = round2(Math.abs(totalOutflows - params.declaredTotalDebits));
    if (diff > 0.05) {
      issues.push(
        `Soma das saídas extraídas (${formatBrl(totalOutflows)}) difere do total de saídas informado no extrato (${formatBrl(
          params.declaredTotalDebits
        )}; diferença de ${formatBrl(diff)}).`
      );
    }
  }

  // 3. Conferência de saldo corrente linha a linha (quando o extrato traz coluna Saldo)
  let runningBalanceMismatches = 0;
  const rowsWithBalance = expenses.filter(
    (e) =>
      typeof e.balanceAfter === 'number' &&
      Number.isFinite(e.balanceAfter) &&
      typeof e.amount === 'number' &&
      e.amount > 0
  );
  if (rowsWithBalance.length >= 2) {
    // Testa ordem cronológica crescente (saldo[i] = saldo[i-1] + signed[i]) e decrescente (saldo[i-1] = saldo[i] + signed[i-1])
    let ascMismatches = 0;
    let descMismatches = 0;
    for (let i = 1; i < rowsWithBalance.length; i++) {
      const prev = rowsWithBalance[i - 1];
      const curr = rowsWithBalance[i];
      const currSigned =
        resolveExpenseCashflowDirection(curr) === 'entrada' ? curr.amount || 0 : -(curr.amount || 0);
      const prevSigned =
        resolveExpenseCashflowDirection(prev) === 'entrada' ? prev.amount || 0 : -(prev.amount || 0);

      if (Math.abs(round2((prev.balanceAfter || 0) + currSigned) - (curr.balanceAfter || 0)) > 0.05) {
        ascMismatches += 1;
      }
      if (Math.abs(round2((curr.balanceAfter || 0) + prevSigned) - (prev.balanceAfter || 0)) > 0.05) {
        descMismatches += 1;
      }
    }
    runningBalanceMismatches = Math.min(ascMismatches, descMismatches);
    if (runningBalanceMismatches > 0) {
      issues.push(
        `${runningBalanceMismatches} transição(ões) de saldo corrente não fecham exatamente entre linhas consecutivas. Confira se há lançamentos omitidos ou sinal invertido.`
      );
    }
  }

  // 4. Cobertura de páginas e detecção de leitura incompleta
  if (params.truncated || (pagesTotal > 1 && pagesProcessed < pagesTotal)) {
    issues.push(
      `Leitura incompleta de páginas: foram processadas ${pagesProcessed} de ${pagesTotal} páginas do documento.`
    );
  }
  if (params.failedPages && params.failedPages.length > 0) {
    issues.push(
      `Falha de leitura óptica na(s) página(s) ${params.failedPages.join(', ')}. Revise o documento original.`
    );
  }
  if (!params.isSingleVoucher && pagesTotal >= 2 && expenses.length <= 2) {
    issues.push(
      `Atenção: o extrato possui ${pagesTotal} páginas, mas apenas ${expenses.length} transação(ões) foi(ram) identificada(s). Isso indica possível leitura incompleta — revise antes de confirmar.`
    );
  }
  if (invalidRowsCount > 0) {
    issues.push(
      `${invalidRowsCount} transação(ões) possuem data, valor ou descrição incompletos e exigem revisão manual.`
    );
  }
  if (expenses.length === 0) {
    issues.push('Nenhuma transação bancária foi identificada neste documento.');
  }

  const needsReview =
    issues.length > 0 ||
    balanceCheckStatus === 'divergent' ||
    runningBalanceMismatches > 0 ||
    invalidRowsCount > 0 ||
    expenses.length === 0;

  return {
    pagesTotal,
    pagesProcessed,
    totalTransactionsIdentified: expenses.length,
    inflowsCount,
    outflowsCount,
    internalTransfersCount,
    cardBillPaymentsCount,
    totalInflows,
    totalOutflows,
    categorizedCount,
    needsReviewCount,
    ignoredLinesCount,
    ignoredReasons,
    openingBalance,
    closingBalance,
    expectedClosingBalance,
    balanceDelta,
    balanceCheckStatus,
    runningBalanceMismatches,
    invalidRowsCount,
    issues,
    needsReview,
  };
}
