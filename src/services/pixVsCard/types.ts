/**
 * Tipos e contratos do motor financeiro "PIX OU CARTÃO?" do IPCA-Casa.
 * Totalmente desacoplado da camada de interface para facilitar auditoria e testes.
 */

export type PixInputMode = 'price' | 'discount';

export type RateReferenceType = 'cdi' | 'selic' | 'custom';

export type RatePeriodicity = 'annual' | 'monthly';

export type InvestmentProductType =
  | 'cdb'
  | 'tesouro_selic'
  | 'lci'
  | 'lca'
  | 'poupanca'
  | 'fundo_renda_fixa'
  | 'conta_remunerada'
  | 'outro';

export type CustomTaxRegime = 'regressive_ir_iof' | 'exempt' | 'custom_ir';

export type CashbackMode = 'percent' | 'fixed';

export type CashbackBaseType = 'card_total' | 'original_price' | 'eligible_amount';

export interface CashbackConfig {
  enabled: boolean;
  mode: CashbackMode;
  /** Percentual (ex.: 1.5 para 1,5%) ou valor fixo em R$ */
  value: number;
  base: CashbackBaseType;
  /** Usado apenas quando base === 'eligible_amount' */
  eligibleAmount?: number;
  /** Dias até o recebimento efetivo do cashback */
  receiptDays: number;
  /** Limite máximo opcional de cashback em R$ (null = sem teto) */
  capReais: number | null;
}

export interface PointsConfig {
  enabled: boolean;
  /** Quantidade total de pontos ou milhas gerados pela compra */
  quantity: number;
  /**
   * Valor monetário informado pelo usuário por 1.000 pontos/milhas (milheiro), em R$.
   * Se null ou <= 0, o sistema contabiliza R$ 0,00 (nunca inventa valor presumido).
   */
  valuePerThousandReais: number | null;
  /** Taxa de conversão, transferência ou resgate em R$ (opcional, padrão 0) */
  conversionFeeReais: number;
  /** Dias até a disponibilização dos pontos/milhas */
  receiptDays: number;
}

export interface PixVsCardInput {
  /** Preço total da compra (etiqueta / referência) em R$ */
  originalPrice: number;
  /** Preço efetivo para pagamento à vista no PIX em R$ */
  pixPrice: number;
  /** Quantidade de parcelas no cartão (inteiro >= 1) */
  installmentsCount: number;
  /** Valor de cada parcela no cartão em R$ */
  installmentAmount: number;
  /** Quantidade de dias até o primeiro vencimento da fatura (inteiro >= 0) */
  firstDueDays: number;

  /** Se falso, considera rendimento 0% (dinheiro não ficará investido) */
  keepMoneyInvested: boolean;

  /** Tipo de investimento utilizado para rentabilizar o saldo */
  investmentType: InvestmentProductType;
  /** Referência de rentabilidade */
  rateReference: RateReferenceType;
  /** Taxa anual de referência (% a.a., ex.: 12.0 para 12% a.a.) quando CDI ou Selic */
  annualReferenceRatePercent: number;
  /** Percentual do CDI (ex.: 100 para 100% do CDI) quando rateReference === 'cdi' */
  cdiPercentage: number;
  /** Valor da taxa personalizada (% ao ano ou % ao mês) quando rateReference === 'custom' */
  customRatePercent: number;
  /** Periodicidade da taxa personalizada */
  customRatePeriod: RatePeriodicity;

  /** Regime tributário personalizado (usado somente quando investmentType === 'outro') */
  customTaxRegime: CustomTaxRegime;
  /** Alíquota fixa de IR sobre rendimento (%), usada apenas em outro + custom_ir */
  customIrRatePercent: number;

  cashback: CashbackConfig;
  points: PointsConfig;
}

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface TaxPolicy {
  product: InvestmentProductType;
  label: string;
  appliesRegressiveIr: boolean;
  appliesIof: boolean;
  /** Alíquota fixa decimal (0..1) apenas quando appliesRegressiveIr === false e regime custom_ir */
  fixedIrRate: number;
  isExempt: boolean;
  usesMonthlyAnniversary: boolean;
  description: string;
  liquidityWarning?: string;
  methodologyNote?: string;
}

export interface RedemptionTaxBreakdown {
  holdingDays: number;
  grossGain: number;
  iofRate: number;
  iofAmount: number;
  taxableGainForIr: number;
  irRate: number;
  irAmount: number;
  totalTax: number;
  netGain: number;
}

export interface RateSummary {
  /** Taxa bruta efetiva anual (decimal, ex.: 0.12 = 12% a.a.) */
  grossAnnualRate: number;
  /** Taxa bruta efetiva mensal equivalente (decimal) */
  grossMonthlyRate: number;
  /** Taxa bruta efetiva diária equivalente (base 365 dias corridos) */
  grossDailyRate: number;
  /** Descrição amigável da taxa aplicada */
  description: string;
}

export interface BenefitsResult {
  cashbackBaseAmount: number;
  cashbackNominal: number;
  cashbackCapped: boolean;
  cashbackPV: number;
  cashbackReceiptDays: number;

  pointsGrossNominal: number;
  pointsFeeReais: number;
  pointsNetNominal: number;
  pointsPV: number;
  pointsReceiptDays: number;
  pointsMissingValuation: boolean;

  totalNominalBenefits: number;
  totalPVBenefits: number;
}

export interface InstallmentPVRow {
  installmentNumber: number;
  dueDay: number;
  installmentAmount: number;
  grossGrowthFactor: number;
  netGrowthFactor: number;
  iofRate: number;
  irRate: number;
  presentValue: number;
  impliedGrossWithdrawal: number;
  impliedGrossGain: number;
  impliedIof: number;
  impliedIr: number;
}

export interface CashFlowRow {
  period: number;
  label: string;
  day: number;
  startingGrossBalance: number;
  periodGrossYield: number;
  iofPaid: number;
  irPaid: number;
  totalTaxPaid: number;
  installmentDue: number;
  installmentPaidFromInvestment: number;
  shortfall: number;
  endingGrossBalance: number;
  remainingPrincipal: number;
}

export interface CashFlowSummary {
  initialCapital: number;
  rows: CashFlowRow[];
  totalGrossYield: number;
  totalIofPaid: number;
  totalIrPaid: number;
  totalTaxesPaid: number;
  totalInstallmentsDue: number;
  totalShortfall: number;
  hasShortfall: boolean;
  /** Saldo bruto restante na aplicação após quitar a última parcela (antes de resgate final) */
  finalGrossBalance: number;
  /** Impostos devidos caso o saldo residual seja resgatado na data da última parcela */
  finalResidualIof: number;
  finalResidualIr: number;
  /** Saldo líquido disponível ao final de todos os pagamentos (após impostos sobre o residual) */
  finalNetBalance: number;
  /** Saldo líquido final somado ao valor nominal dos benefícios (cashback + pontos), sem duplicação */
  finalNetBalanceIncludingBenefits: number;
}

export type RecommendationChoice = 'pix' | 'card' | 'equivalent';

export interface BreakEvenPixResult {
  /** Preço no PIX que iguala o custo econômico do cartão (VP parcelas - VP benefícios) */
  breakEvenPixPrice: number;
  /** Percentual de desconto sobre o preço original necessário para empatar (pode ser <= 0 se PIX já ganha a 0%) */
  breakEvenDiscountPercent: number;
  /** True quando mesmo com 0% de desconto no PIX (preço cheio), o PIX já vence o cartão */
  pixAlreadyBetterAtZeroDiscount: boolean;
}

export interface RequiredYieldResult {
  status: 'found' | 'zero_needed' | 'impossible' | 'above_cap';
  requiredAnnualGrossPercent: number | null;
  requiredMonthlyGrossPercent: number | null;
  explanation: string;
}

export interface PixVsCardResult {
  isValid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];

  /** Resumo de preços e detecção automática de juros */
  originalPrice: number;
  pixPrice: number;
  pixDiscountAmount: number;
  pixDiscountPercent: number;
  pixMoreExpensiveThanOriginal: boolean;

  installmentsCount: number;
  installmentAmount: number;
  cardTotalNominal: number;
  cardSurchargeAmount: number;
  cardSurchargePercent: number;
  hasImplicitInterest: boolean;
  hasCardDiscountBelowOriginal: boolean;
  /** Taxa mensal implícita do parcelamento vs preço original (quando há juros embutidos) */
  impliedMonthlyCardInterestPercent: number | null;
  firstDueDays: number;
  lastDueDay: number;

  keepMoneyInvested: boolean;
  taxPolicy: TaxPolicy;
  rates: RateSummary;
  benefits: BenefitsResult;

  /** Detalhamento do Valor Presente das parcelas */
  installmentRows: InstallmentPVRow[];
  totalPVInstallments: number;

  /** Custo econômico comparável na data zero (t = 0) */
  economicCostPix: number;
  economicCostCardWithoutBenefits: number;
  economicCostCard: number;

  /**
   * Convenção única de sinal:
   * presentValueDifference = economicCostPix - economicCostCard
   *   > 0 => CARTÃO é mais vantajoso (economia em valor presente ao parcelar)
   *   < 0 => PIX é mais vantajoso (economia em valor presente ao pagar no PIX)
   */
  presentValueDifference: number;
  presentValueDifferenceWithoutBenefits: number;
  equivalenceToleranceReais: number;

  recommendation: RecommendationChoice;
  recommendationWithoutBenefits: RecommendationChoice;
  benefitsChangedRecommendation: boolean;
  recommendationHeadline: string;
  recommendationExplanation: string;

  /** Simulação de fluxo de caixa com capital inicial = pixPrice */
  cashFlow: CashFlowSummary;

  /** Ponto de equilíbrio no PIX e taxa mínima de rendimento */
  breakEvenPix: BreakEvenPixResult;
  requiredYield: RequiredYieldResult;
}
