import type {
  BasketItem,
  ConsumptionGroup,
  EfficiencyPlanB,
  FamilyProfile,
  IncomeRecord,
  MonthlyClosure,
  OpportunityPlanC,
  PriceRecord,
  ProfileMode,
  SubstitutePlanA,
} from '../types/index.js';

export type DemoProfileKey = 'pessoal' | 'negocios' | 'estudante';

export type DemoMovementStatus = 'Recebido' | 'Pago' | 'Pendente';

export interface DemoFinancialMovement {
  readonly id: string;
  readonly type: 'receita' | 'despesa';
  readonly description: string;
  readonly category: string;
  readonly amount: number;
  readonly status: DemoMovementStatus;
  readonly date: string;
  readonly dueDate: string;
  readonly counterparty?: string;
  readonly classificationNote?: string;
}

export interface DemoCashFlowPoint {
  readonly monthCode: string;
  readonly label: string;
  readonly revenues: number;
  readonly expenses: number;
  readonly closingBalance: number;
}

export interface DemoCategoryBreakdown {
  readonly category: string;
  readonly amount: number;
  readonly sharePercent: number;
  readonly color: string;
  readonly paidAmount: number;
  readonly pendingAmount: number;
}

export interface DemoGoalItem {
  readonly id: string;
  readonly title: string;
  readonly targetAmount: number;
  readonly currentReferenceAmount: number;
  readonly targetDateLabel: string;
  readonly note: string;
}

export interface DemoBusinessClient {
  readonly id: string;
  readonly name: string;
  readonly serviceType: string;
  readonly contractedAmount: number;
  readonly status: 'Recebido' | 'Pendente';
  readonly dueDate: string;
}

export interface DemoAccrualDreLine {
  readonly label: string;
  readonly amount: number;
  readonly kind: 'revenue' | 'expense' | 'subtotal';
  readonly note?: string;
}

export interface DemoAccrualDre {
  readonly periodLabel: string;
  readonly regimeLabel: string;
  readonly grossRevenueAccrual: number;
  readonly operatingExpensesAccrual: number;
  readonly ownerProLaboreIncluded: number;
  readonly operatingResultAccrual: number;
  readonly operatingMarginPercent: number;
  readonly cashBalanceComparisonNote: string;
  readonly lines: readonly DemoAccrualDreLine[];
  readonly reconciliation: readonly { readonly label: string; readonly amount: number }[];
}

export interface DemoFinancialSummary {
  readonly initialBalance: number;
  readonly expectedRevenue: number;
  readonly receivedRevenue: number;
  readonly pendingRevenue: number;
  readonly expectedExpenses: number;
  readonly paidExpenses: number;
  readonly pendingExpenses: number;
  readonly currentBalance: number;
  readonly projectedBalance: number;
  readonly monthlyCashResult: number;
  readonly projectedMonthlyResult: number;
  readonly savingsRateOnReceivedPercent: number;
}

export interface DemoProfileCardMeta {
  readonly key: DemoProfileKey;
  readonly routePath: `/demo/${DemoProfileKey}`;
  readonly profileMode: ProfileMode;
  readonly cardTitle: string;
  readonly environmentHeaderLabel: string;
  readonly entityName: string;
  readonly activitySubtitle: string;
  readonly referencePeriod: string;
  readonly description: string;
  readonly salaryLabel: string;
  readonly salaryAmount: number;
  readonly environmentLabel: string;
  readonly isPrimaryHighlight: boolean;
  readonly ctaLabel: string;
}

export interface DemoEnvironmentDataset {
  readonly key: DemoProfileKey;
  readonly meta: DemoProfileCardMeta;
  readonly financialSummary: DemoFinancialSummary;
  readonly revenues: readonly DemoFinancialMovement[];
  readonly expenses: readonly DemoFinancialMovement[];
  readonly cashFlowEvolution: readonly DemoCashFlowPoint[];
  readonly categoryDistribution: readonly DemoCategoryBreakdown[];
  readonly goals: readonly DemoGoalItem[];
  readonly clients?: readonly DemoBusinessClient[];
  readonly dre?: DemoAccrualDre;
  readonly profile: FamilyProfile;
  readonly groups: readonly ConsumptionGroup[];
  readonly basketItems: readonly BasketItem[];
  readonly priceHistory: readonly PriceRecord[];
  readonly incomeHistory: readonly IncomeRecord[];
  readonly plansA: readonly SubstitutePlanA[];
  readonly plansB: readonly EfficiencyPlanB[];
  readonly planC: OpportunityPlanC;
  readonly monthlyClosures: readonly MonthlyClosure[];
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    const props = Object.getOwnPropertyNames(value) as Array<keyof T>;
    for (const prop of props) {
      deepFreeze(value[prop]);
    }
  }
  return value;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildCategoryDistribution(
  expenses: readonly DemoFinancialMovement[],
  colorMap: Record<string, string>
): readonly DemoCategoryBreakdown[] {
  const total = expenses.reduce((sum, item) => sum + item.amount, 0);
  const byCategory = new Map<
    string,
    { amount: number; paidAmount: number; pendingAmount: number }
  >();

  for (const exp of expenses) {
    const prev = byCategory.get(exp.category) || {
      amount: 0,
      paidAmount: 0,
      pendingAmount: 0,
    };
    prev.amount = round2(prev.amount + exp.amount);
    if (exp.status === 'Pago') {
      prev.paidAmount = round2(prev.paidAmount + exp.amount);
    } else {
      prev.pendingAmount = round2(prev.pendingAmount + exp.amount);
    }
    byCategory.set(exp.category, prev);
  }

  return Array.from(byCategory.entries())
    .map(([category, stats]) => ({
      category,
      amount: stats.amount,
      sharePercent: total > 0 ? round2((stats.amount / total) * 100) : 0,
      color: colorMap[category] || '#497cff',
      paidAmount: stats.paidAmount,
      pendingAmount: stats.pendingAmount,
    }))
    .sort((a, b) => b.amount - a.amount);
}

// ============================================================================
// 1. PERFIL DEMONSTRATIVO — PESSOAL / FAMILIAR (PRIORITÁRIO)
// ============================================================================
const PESSOAL_REVENUES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-pes-rev-01',
    type: 'receita',
    description: 'Salário mensal',
    category: 'Salário',
    amount: 2000,
    status: 'Recebido',
    date: '2026-12-05',
    dueDate: '2026-12-05',
    counterparty: 'Folha de Pagamento',
  },
  {
    id: 'demo-pes-rev-02',
    type: 'receita',
    description: 'Renda extra',
    category: 'Renda extra',
    amount: 150,
    status: 'Pendente',
    date: '2026-12-28',
    dueDate: '2026-12-28',
    counterparty: 'Serviço eventual',
  },
];

const PESSOAL_EXPENSES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-pes-exp-01',
    type: 'despesa',
    description: 'Aluguel',
    category: 'Habitação',
    amount: 650,
    status: 'Pago',
    date: '2026-12-06',
    dueDate: '2026-12-10',
    counterparty: 'Imobiliária Central',
  },
  {
    id: 'demo-pes-exp-02',
    type: 'despesa',
    description: 'Alimentação',
    category: 'Alimentação e bebidas',
    amount: 400,
    status: 'Pago',
    date: '2026-12-08',
    dueDate: '2026-12-12',
    counterparty: 'Supermercado Bairro',
  },
  {
    id: 'demo-pes-exp-03',
    type: 'despesa',
    description: 'Energia elétrica',
    category: 'Habitação',
    amount: 100,
    status: 'Pago',
    date: '2026-12-09',
    dueDate: '2026-12-15',
    counterparty: 'Concessionária de Energia',
  },
  {
    id: 'demo-pes-exp-04',
    type: 'despesa',
    description: 'Água',
    category: 'Habitação',
    amount: 60,
    status: 'Pago',
    date: '2026-12-09',
    dueDate: '2026-12-15',
    counterparty: 'Companhia de Saneamento',
  },
  {
    id: 'demo-pes-exp-05',
    type: 'despesa',
    description: 'Internet',
    category: 'Comunicação',
    amount: 80,
    status: 'Pago',
    date: '2026-12-10',
    dueDate: '2026-12-14',
    counterparty: 'Fibra Residencial',
  },
  {
    id: 'demo-pes-exp-06',
    type: 'despesa',
    description: 'Transporte',
    category: 'Transportes',
    amount: 150,
    status: 'Pago',
    date: '2026-12-11',
    dueDate: '2026-12-15',
    counterparty: 'Transporte público e mobilidade',
  },
  {
    id: 'demo-pes-exp-07',
    type: 'despesa',
    description: 'Saúde e higiene',
    category: 'Saúde e cuidados pessoais',
    amount: 100,
    status: 'Pago',
    date: '2026-12-12',
    dueDate: '2026-12-18',
    counterparty: 'Farmácia e cuidados pessoais',
  },
  {
    id: 'demo-pes-exp-08',
    type: 'despesa',
    description: 'Lazer',
    category: 'Despesas pessoais',
    amount: 100,
    status: 'Pendente',
    date: '2026-12-27',
    dueDate: '2026-12-27',
    counterparty: 'Passeio em família',
  },
];

const PESSOAL_GROUPS: readonly ConsumptionGroup[] = [
  {
    id: 'demo-pes-grp-hab',
    name: 'Habitação',
    description: 'Aluguel, energia elétrica e água da residência',
    color: '#0b1c30',
    icon: 'home',
    profileMode: 'pessoal',
    nationalWeightIBGE: 15.2,
    active: true,
  },
  {
    id: 'demo-pes-grp-ali',
    name: 'Alimentação e bebidas',
    description: 'Compras mensais de supermercado e feira da família',
    color: '#006a61',
    icon: 'restaurant',
    profileMode: 'pessoal',
    nationalWeightIBGE: 21.1,
    active: true,
  },
  {
    id: 'demo-pes-grp-tra',
    name: 'Transportes',
    description: 'Deslocamentos diários e passagens',
    color: '#497cff',
    icon: 'directions_bus',
    profileMode: 'pessoal',
    nationalWeightIBGE: 20.5,
    active: true,
  },
  {
    id: 'demo-pes-grp-sau',
    name: 'Saúde e cuidados pessoais',
    description: 'Farmácia, higiene e bem-estar familiar',
    color: '#d97706',
    icon: 'medical_services',
    profileMode: 'pessoal',
    nationalWeightIBGE: 13.4,
    active: true,
  },
  {
    id: 'demo-pes-grp-com',
    name: 'Comunicação',
    description: 'Internet banda larga residencial',
    color: '#6366f1',
    icon: 'wifi',
    profileMode: 'pessoal',
    nationalWeightIBGE: 4.8,
    active: true,
  },
  {
    id: 'demo-pes-grp-des',
    name: 'Despesas pessoais',
    description: 'Lazer e atividades culturais da família',
    color: '#9333ea',
    icon: 'celebration',
    profileMode: 'pessoal',
    nationalWeightIBGE: 10.1,
    active: true,
  },
];

const PESSOAL_BASKET_ITEMS: readonly BasketItem[] = [
  {
    id: 'demo-pes-item-01',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Aluguel residencial',
    group: 'Habitação',
    classification: 'Essencial',
    monthlySpend: 650,
    oldPrice: 615,
    currentPrice: 650,
    oldPriceDate: '2025-12-06',
    currentPriceDate: '2026-12-06',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    notes: 'Reajuste anual contratual ilustrativo.',
    active: true,
    createdAt: '2025-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-02',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Alimentação mensal (Supermercado e Feira)',
    group: 'Alimentação e bebidas',
    classification: 'Essencial',
    monthlySpend: 400,
    oldPrice: 368,
    currentPrice: 400,
    oldPriceDate: '2025-12-08',
    currentPriceDate: '2026-12-08',
    unit: 'cesta/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    notes: 'Compras essenciais de supermercado e hortifrúti.',
    active: true,
    createdAt: '2025-12-08T12:00:00.000Z',
    updatedAt: '2026-12-08T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-03',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Energia elétrica',
    group: 'Habitação',
    classification: 'Essencial',
    monthlySpend: 100,
    oldPrice: 92,
    currentPrice: 100,
    oldPriceDate: '2025-12-09',
    currentPriceDate: '2026-12-09',
    unit: 'fatura/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-09T12:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-04',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Água e saneamento',
    group: 'Habitação',
    classification: 'Essencial',
    monthlySpend: 60,
    oldPrice: 57,
    currentPrice: 60,
    oldPriceDate: '2025-12-09',
    currentPriceDate: '2026-12-09',
    unit: 'fatura/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-09T12:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-05',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Internet residencial',
    group: 'Comunicação',
    classification: 'Essencial',
    monthlySpend: 80,
    oldPrice: 79,
    currentPrice: 80,
    oldPriceDate: '2025-12-10',
    currentPriceDate: '2026-12-10',
    unit: 'plano/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-10T12:00:00.000Z',
    updatedAt: '2026-12-10T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-06',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Transporte mensal',
    group: 'Transportes',
    classification: 'Essencial',
    monthlySpend: 150,
    oldPrice: 140,
    currentPrice: 150,
    oldPriceDate: '2025-12-11',
    currentPriceDate: '2026-12-11',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-11T12:00:00.000Z',
    updatedAt: '2026-12-11T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-07',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Saúde e higiene',
    group: 'Saúde e cuidados pessoais',
    classification: 'Essencial',
    monthlySpend: 100,
    oldPrice: 94,
    currentPrice: 100,
    oldPriceDate: '2025-12-12',
    currentPriceDate: '2026-12-12',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-12T12:00:00.000Z',
    updatedAt: '2026-12-12T12:00:00.000Z',
  },
  {
    id: 'demo-pes-item-08',
    profileId: 'demo-env-pessoal',
    profileMode: 'pessoal',
    name: 'Lazer em família',
    group: 'Despesas pessoais',
    classification: 'Discricionário',
    monthlySpend: 100,
    oldPrice: 95,
    currentPrice: 100,
    oldPriceDate: '2025-12-15',
    currentPriceDate: '2026-12-15',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    notes: 'Despesa prevista pendente para final de dezembro.',
    active: true,
    createdAt: '2025-12-15T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
];

// ============================================================================
// 2. PERFIL DEMONSTRATIVO — NEGÓCIOS
// ============================================================================
const NEGOCIOS_REVENUES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-neg-rev-01',
    type: 'receita',
    description: 'Contrato mensal — Cliente A',
    category: 'Contratos recorrentes',
    amount: 12000,
    status: 'Recebido',
    date: '2026-12-05',
    dueDate: '2026-12-05',
    counterparty: 'Cliente A',
  },
  {
    id: 'demo-neg-rev-02',
    type: 'receita',
    description: 'Projeto — Cliente B',
    category: 'Projetos sob demanda',
    amount: 8000,
    status: 'Recebido',
    date: '2026-12-12',
    dueDate: '2026-12-12',
    counterparty: 'Cliente B',
  },
  {
    id: 'demo-neg-rev-03',
    type: 'receita',
    description: 'Consultoria — Cliente C',
    category: 'Consultoria especializada',
    amount: 3000,
    status: 'Pendente',
    date: '2026-12-28',
    dueDate: '2026-12-28',
    counterparty: 'Cliente C',
  },
];

const NEGOCIOS_EXPENSES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-neg-exp-01',
    type: 'despesa',
    description: 'Aluguel comercial',
    category: 'Aluguel e Estrutura',
    amount: 2500,
    status: 'Pago',
    date: '2026-12-05',
    dueDate: '2026-12-05',
    counterparty: 'Condomínio Empresarial Horizonte',
  },
  {
    id: 'demo-neg-exp-02',
    type: 'despesa',
    description: 'Remuneração do responsável (Pró-labore)',
    category: 'Remuneração e Equipe',
    amount: 5000,
    status: 'Pago',
    date: '2026-12-06',
    dueDate: '2026-12-06',
    counterparty: 'Sócio Administrador',
    classificationNote:
      'Classificada como remuneração/pró-labore operacional, distinta de distribuição de lucros.',
  },
  {
    id: 'demo-neg-exp-03',
    type: 'despesa',
    description: 'Funcionários e serviços terceirizados',
    category: 'Remuneração e Equipe',
    amount: 3500,
    status: 'Pago',
    date: '2026-12-08',
    dueDate: '2026-12-10',
    counterparty: 'Equipe técnica e contabilidade',
  },
  {
    id: 'demo-neg-exp-04',
    type: 'despesa',
    description: 'Sistemas e ferramentas',
    category: 'Sistemas e Tecnologia',
    amount: 800,
    status: 'Pago',
    date: '2026-12-10',
    dueDate: '2026-12-10',
    counterparty: 'ERP, nuvem e licenças SaaS',
  },
  {
    id: 'demo-neg-exp-05',
    type: 'despesa',
    description: 'Marketing',
    category: 'Marketing e Comercial',
    amount: 700,
    status: 'Pago',
    date: '2026-12-14',
    dueDate: '2026-12-15',
    counterparty: 'Campanhas digitais e aquisição',
  },
  {
    id: 'demo-neg-exp-06',
    type: 'despesa',
    description: 'Água e energia',
    category: 'Energia, Água e Utilidades',
    amount: 500,
    status: 'Pendente',
    date: '2026-12-26',
    dueDate: '2026-12-26',
    counterparty: 'Concessionárias do escritório',
  },
];

const NEGOCIOS_GROUPS: readonly ConsumptionGroup[] = [
  {
    id: 'demo-neg-grp-eqp',
    name: 'Remuneração e Equipe',
    description: 'Pró-labore do responsável, folha e serviços terceirizados',
    color: '#0b1c30',
    icon: 'groups',
    profileMode: 'negocio',
    active: true,
  },
  {
    id: 'demo-neg-grp-alu',
    name: 'Aluguel e Estrutura',
    description: 'Locação da sala comercial e manutenção predial',
    color: '#006a61',
    icon: 'apartment',
    profileMode: 'negocio',
    active: true,
  },
  {
    id: 'demo-neg-grp-sis',
    name: 'Sistemas e Tecnologia',
    description: 'Licenças de software, gestão e armazenamento em nuvem',
    color: '#497cff',
    icon: 'dns',
    profileMode: 'negocio',
    active: true,
  },
  {
    id: 'demo-neg-grp-mkt',
    name: 'Marketing e Comercial',
    description: 'Mídia de aquisição e prospecção de clientes',
    color: '#d97706',
    icon: 'campaign',
    profileMode: 'negocio',
    active: true,
  },
  {
    id: 'demo-neg-grp-uti',
    name: 'Energia, Água e Utilidades',
    description: 'Utilidades do escritório comercial',
    color: '#6366f1',
    icon: 'bolt',
    profileMode: 'negocio',
    active: true,
  },
];

const NEGOCIOS_BASKET_ITEMS: readonly BasketItem[] = [
  {
    id: 'demo-neg-item-01',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Aluguel comercial',
    group: 'Aluguel e Estrutura',
    classification: 'Essencial',
    monthlySpend: 2500,
    oldPrice: 2350,
    currentPrice: 2500,
    oldPriceDate: '2025-12-05',
    currentPriceDate: '2026-12-05',
    unit: 'contrato/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'Condomínio Empresarial Horizonte',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z',
  },
  {
    id: 'demo-neg-item-02',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Remuneração do responsável (Pró-labore)',
    group: 'Remuneração e Equipe',
    classification: 'Essencial',
    monthlySpend: 5000,
    oldPrice: 4800,
    currentPrice: 5000,
    oldPriceDate: '2025-12-06',
    currentPriceDate: '2026-12-06',
    unit: 'competência/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'Administração',
    dataOrigin: 'demonstrativo',
    notes: 'Remuneração mensal do responsável classificada como pró-labore (não é distribuição de lucros).',
    active: true,
    createdAt: '2025-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:00:00.000Z',
  },
  {
    id: 'demo-neg-item-03',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Funcionários e serviços terceirizados',
    group: 'Remuneração e Equipe',
    classification: 'Essencial',
    monthlySpend: 3500,
    oldPrice: 3280,
    currentPrice: 3500,
    oldPriceDate: '2025-12-08',
    currentPriceDate: '2026-12-08',
    unit: 'folha/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'Equipe técnica e contabilidade',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-08T12:00:00.000Z',
    updatedAt: '2026-12-08T12:00:00.000Z',
  },
  {
    id: 'demo-neg-item-04',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Sistemas e ferramentas',
    group: 'Sistemas e Tecnologia',
    classification: 'Essencial',
    monthlySpend: 800,
    oldPrice: 740,
    currentPrice: 800,
    oldPriceDate: '2025-12-10',
    currentPriceDate: '2026-12-10',
    unit: 'assinaturas/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'ERP e Nuvem Corporativa',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-10T12:00:00.000Z',
    updatedAt: '2026-12-10T12:00:00.000Z',
  },
  {
    id: 'demo-neg-item-05',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Marketing e aquisição',
    group: 'Marketing e Comercial',
    classification: 'Discricionário',
    monthlySpend: 700,
    oldPrice: 650,
    currentPrice: 700,
    oldPriceDate: '2025-12-14',
    currentPriceDate: '2026-12-14',
    unit: 'campanha/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'Plataformas de Mídia',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-14T12:00:00.000Z',
    updatedAt: '2026-12-14T12:00:00.000Z',
  },
  {
    id: 'demo-neg-item-06',
    profileId: 'demo-env-negocios',
    profileMode: 'negocio',
    name: 'Água e energia comercial',
    group: 'Energia, Água e Utilidades',
    classification: 'Essencial',
    monthlySpend: 500,
    oldPrice: 465,
    currentPrice: 500,
    oldPriceDate: '2025-12-15',
    currentPriceDate: '2026-12-15',
    unit: 'faturas/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    supplierName: 'Concessionárias locais',
    dataOrigin: 'demonstrativo',
    notes: 'Fatura da competência dez/2026 com vencimento pendente.',
    active: true,
    createdAt: '2025-12-15T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
];

// ============================================================================
// 3. PERFIL DEMONSTRATIVO — ESTUDANTE
// ============================================================================
const ESTUDANTE_REVENUES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-est-rev-01',
    type: 'receita',
    description: 'Salário de estágio',
    category: 'Estágio',
    amount: 1000,
    status: 'Recebido',
    date: '2026-12-05',
    dueDate: '2026-12-05',
    counterparty: 'Empresa Concedente de Estágio',
  },
  {
    id: 'demo-est-rev-02',
    type: 'receita',
    description: 'Trabalho extra',
    category: 'Renda extra',
    amount: 100,
    status: 'Pendente',
    date: '2026-12-27',
    dueDate: '2026-12-27',
    counterparty: 'Monitoria / Freela acadêmico',
  },
];

const ESTUDANTE_EXPENSES: readonly DemoFinancialMovement[] = [
  {
    id: 'demo-est-exp-01',
    type: 'despesa',
    description: 'Transporte',
    category: 'Transporte',
    amount: 180,
    status: 'Pago',
    date: '2026-12-06',
    dueDate: '2026-12-08',
    counterparty: 'Bilhete estudantil',
  },
  {
    id: 'demo-est-exp-02',
    type: 'despesa',
    description: 'Alimentação',
    category: 'Alimentação',
    amount: 200,
    status: 'Pago',
    date: '2026-12-09',
    dueDate: '2026-12-10',
    counterparty: 'Restaurante universitário e lanches',
  },
  {
    id: 'demo-est-exp-03',
    type: 'despesa',
    description: 'Internet e celular',
    category: 'Internet e celular',
    amount: 70,
    status: 'Pago',
    date: '2026-12-10',
    dueDate: '2026-12-12',
    counterparty: 'Plano controle móvel',
  },
  {
    id: 'demo-est-exp-04',
    type: 'despesa',
    description: 'Material de estudo',
    category: 'Material de estudo',
    amount: 100,
    status: 'Pago',
    date: '2026-12-11',
    dueDate: '2026-12-15',
    counterparty: 'Livros, apostilas e impressões',
  },
  {
    id: 'demo-est-exp-05',
    type: 'despesa',
    description: 'Lazer',
    category: 'Lazer',
    amount: 100,
    status: 'Pago',
    date: '2026-12-14',
    dueDate: '2026-12-18',
    counterparty: 'Cinema e encontros com amigos',
  },
  {
    id: 'demo-est-exp-06',
    type: 'despesa',
    description: 'Assinaturas e aplicativos',
    category: 'Assinaturas e aplicativos',
    amount: 50,
    status: 'Pendente',
    date: '2026-12-26',
    dueDate: '2026-12-26',
    counterparty: 'Apps acadêmicos e streaming estudantil',
  },
];

const ESTUDANTE_GROUPS: readonly ConsumptionGroup[] = [
  {
    id: 'demo-est-grp-ali',
    name: 'Alimentação',
    description: 'Refeições no campus e lanches diários',
    color: '#006a61',
    icon: 'lunch_dining',
    profileMode: 'estudante',
    active: true,
  },
  {
    id: 'demo-est-grp-tra',
    name: 'Transporte',
    description: 'Deslocamento casa, faculdade e estágio',
    color: '#0b1c30',
    icon: 'directions_transit',
    profileMode: 'estudante',
    active: true,
  },
  {
    id: 'demo-est-grp-mat',
    name: 'Material de estudo',
    description: 'Livros, cadernos, cópias e papelaria',
    color: '#497cff',
    icon: 'menu_book',
    profileMode: 'estudante',
    active: true,
  },
  {
    id: 'demo-est-grp-laz',
    name: 'Lazer',
    description: 'Cultura, cinema e atividades sociais',
    color: '#d97706',
    icon: 'local_activity',
    profileMode: 'estudante',
    active: true,
  },
  {
    id: 'demo-est-grp-int',
    name: 'Internet e celular',
    description: 'Plano de celular e dados móveis',
    color: '#6366f1',
    icon: 'smartphone',
    profileMode: 'estudante',
    active: true,
  },
  {
    id: 'demo-est-grp-ass',
    name: 'Assinaturas e aplicativos',
    description: 'Ferramentas de estudo e aplicativos mensais',
    color: '#9333ea',
    icon: 'apps',
    profileMode: 'estudante',
    active: true,
  },
];

const ESTUDANTE_BASKET_ITEMS: readonly BasketItem[] = [
  {
    id: 'demo-est-item-01',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Transporte diário (Estágio e Faculdade)',
    group: 'Transporte',
    classification: 'Essencial',
    monthlySpend: 180,
    oldPrice: 168,
    currentPrice: 180,
    oldPriceDate: '2025-12-06',
    currentPriceDate: '2026-12-06',
    unit: 'recarga/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:00:00.000Z',
  },
  {
    id: 'demo-est-item-02',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Alimentação universitária',
    group: 'Alimentação',
    classification: 'Essencial',
    monthlySpend: 200,
    oldPrice: 186,
    currentPrice: 200,
    oldPriceDate: '2025-12-09',
    currentPriceDate: '2026-12-09',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-09T12:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
  },
  {
    id: 'demo-est-item-03',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Internet e celular',
    group: 'Internet e celular',
    classification: 'Essencial',
    monthlySpend: 70,
    oldPrice: 66,
    currentPrice: 70,
    oldPriceDate: '2025-12-10',
    currentPriceDate: '2026-12-10',
    unit: 'plano/mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-10T12:00:00.000Z',
    updatedAt: '2026-12-10T12:00:00.000Z',
  },
  {
    id: 'demo-est-item-04',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Material de estudo',
    group: 'Material de estudo',
    classification: 'Essencial',
    monthlySpend: 100,
    oldPrice: 92,
    currentPrice: 100,
    oldPriceDate: '2025-12-11',
    currentPriceDate: '2026-12-11',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-11T12:00:00.000Z',
    updatedAt: '2026-12-11T12:00:00.000Z',
  },
  {
    id: 'demo-est-item-05',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Lazer',
    group: 'Lazer',
    classification: 'Discricionário',
    monthlySpend: 100,
    oldPrice: 95,
    currentPrice: 100,
    oldPriceDate: '2025-12-14',
    currentPriceDate: '2026-12-14',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Variável',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    active: true,
    createdAt: '2025-12-14T12:00:00.000Z',
    updatedAt: '2026-12-14T12:00:00.000Z',
  },
  {
    id: 'demo-est-item-06',
    profileId: 'demo-env-estudante',
    profileMode: 'estudante',
    name: 'Assinaturas e aplicativos',
    group: 'Assinaturas e aplicativos',
    classification: 'Discricionário',
    monthlySpend: 50,
    oldPrice: 46,
    currentPrice: 50,
    oldPriceDate: '2025-12-15',
    currentPriceDate: '2026-12-15',
    unit: 'mês',
    quantity: 1,
    baseQuantity: 1,
    consumptionFrequency: 'mensal',
    expenseNature: 'Fixa',
    recurrenceType: 'Recorrente',
    accountingType: 'Consumo',
    dataOrigin: 'demonstrativo',
    notes: 'Fatura prevista para final de dezembro.',
    active: true,
    createdAt: '2025-12-15T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
];

function buildPriceHistoryFromItems(items: readonly BasketItem[]): readonly PriceRecord[] {
  const records: PriceRecord[] = [];
  for (const item of items) {
    const midPrice = round2(item.oldPrice + (item.currentPrice - item.oldPrice) * 0.55);
    records.push(
      {
        id: `${item.id}-pr-1`,
        profileId: item.profileId,
        itemId: item.id,
        itemName: item.name,
        price: item.oldPrice,
        referenceDate: item.oldPriceDate,
        unit: item.unit,
        source: 'Registro Demonstrativo (12 meses atrás)',
        origin: 'Demonstração IPCA-Casa',
        dataOrigin: 'demonstrativo',
        isDemo: true,
      },
      {
        id: `${item.id}-pr-2`,
        profileId: item.profileId,
        itemId: item.id,
        itemName: item.name,
        price: midPrice,
        referenceDate: '2026-06-10',
        unit: item.unit,
        source: 'Registro Demonstrativo (Intermediário)',
        origin: 'Demonstração IPCA-Casa',
        dataOrigin: 'demonstrativo',
        isDemo: true,
      },
      {
        id: `${item.id}-pr-3`,
        profileId: item.profileId,
        itemId: item.id,
        itemName: item.name,
        price: item.currentPrice,
        referenceDate: item.currentPriceDate,
        unit: item.unit,
        source: 'Registro Demonstrativo (Dezembro de 2026)',
        origin: 'Demonstração IPCA-Casa',
        dataOrigin: 'demonstrativo',
        isDemo: true,
      }
    );
  }
  return records;
}

const PESSOAL_ENV: DemoEnvironmentDataset = {
  key: 'pessoal',
  meta: {
    key: 'pessoal',
    routePath: '/demo/pessoal',
    profileMode: 'pessoal',
    cardTitle: 'Pessoal / Familiar',
    environmentHeaderLabel: 'Demonstração — Pessoal / Familiar',
    entityName: 'Família Oliveira',
    activitySubtitle: 'Organização financeira pessoal e familiar',
    referencePeriod: 'Dezembro de 2026',
    description:
      'Organize seu salário, controle suas despesas, acompanhe suas economias e tenha uma visão completa da vida financeira pessoal ou da sua família.',
    salaryLabel: 'Salário mensal',
    salaryAmount: 2000,
    environmentLabel: 'Organização financeira pessoal e familiar',
    isPrimaryHighlight: true,
    ctaLabel: 'Explorar este perfil',
  },
  financialSummary: {
    initialBalance: 500,
    expectedRevenue: 2150,
    receivedRevenue: 2000,
    pendingRevenue: 150,
    expectedExpenses: 1640,
    paidExpenses: 1540,
    pendingExpenses: 100,
    currentBalance: 960,
    projectedBalance: 1010,
    monthlyCashResult: 460,
    projectedMonthlyResult: 510,
    savingsRateOnReceivedPercent: 23,
  },
  revenues: PESSOAL_REVENUES,
  expenses: PESSOAL_EXPENSES,
  cashFlowEvolution: [
    { monthCode: '2026-09', label: 'Set/26', revenues: 2000, expenses: 1710, closingBalance: 290 },
    { monthCode: '2026-10', label: 'Out/26', revenues: 2050, expenses: 1690, closingBalance: 380 },
    { monthCode: '2026-11', label: 'Nov/26', revenues: 2000, expenses: 1680, closingBalance: 500 },
    { monthCode: '2026-12', label: 'Dez/26 (Atual)', revenues: 2000, expenses: 1540, closingBalance: 960 },
    { monthCode: '2026-12-proj', label: 'Dez/26 (Proj.)', revenues: 2150, expenses: 1640, closingBalance: 1010 },
  ],
  categoryDistribution: buildCategoryDistribution(PESSOAL_EXPENSES, {
    Habitação: '#0b1c30',
    'Alimentação e bebidas': '#006a61',
    Transportes: '#497cff',
    'Saúde e cuidados pessoais': '#d97706',
    'Despesas pessoais': '#9333ea',
    Comunicação: '#6366f1',
  }),
  goals: [
    {
      id: 'demo-pes-goal-1',
      title: 'Reserva de emergência familiar',
      targetAmount: 6000,
      currentReferenceAmount: 960,
      targetDateLabel: 'Meta de 12 meses',
      note: 'Objetivo demonstrativo baseado no saldo atual sem alterar os totais do mês.',
    },
    {
      id: 'demo-pes-goal-2',
      title: 'Fundo de despesas anuais da casa',
      targetAmount: 1800,
      currentReferenceAmount: 500,
      targetDateLabel: 'Planejamento 2027',
      note: 'Referência demonstrativa para tributos e manutenção residencial.',
    },
  ],
  profile: {
    id: 'demo-env-pessoal',
    name: 'Família Oliveira',
    profileMode: 'pessoal',
    onboardingStatus: 'completed',
    priceAlertThresholdPercent: 8,
    membersCount: 3,
    referenceRegion: 'Brasil',
    currency: 'BRL',
    reportedMonthlySurplus: 460,
    surplusFrequency: 'quase_sempre',
    estimatedMonthlyExpenses: 1640,
    isDemo: true,
    createdAt: '2025-12-01T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
  groups: PESSOAL_GROUPS,
  basketItems: PESSOAL_BASKET_ITEMS,
  priceHistory: buildPriceHistoryFromItems(PESSOAL_BASKET_ITEMS),
  incomeHistory: [
    {
      id: 'demo-pes-inc-01',
      profileId: 'demo-env-pessoal',
      profileMode: 'pessoal',
      referenceDate: '2025-12-05',
      nominalIncome: 1920,
      netIncome: 1920,
      source: 'Salário mensal (12 meses atrás)',
      incomeRole: 'renda_familiar',
      incomePredictability: 'fixa',
      dataOrigin: 'demonstrativo',
      availableReserve: 500,
      workingDaysPerMonth: 22,
    },
    {
      id: 'demo-pes-inc-02',
      profileId: 'demo-env-pessoal',
      profileMode: 'pessoal',
      referenceDate: '2026-12-05',
      nominalIncome: 2000,
      netIncome: 2000,
      source: 'Salário mensal — Família Oliveira',
      incomeRole: 'renda_familiar',
      incomePredictability: 'fixa',
      dataOrigin: 'demonstrativo',
      availableReserve: 960,
      workingDaysPerMonth: 22,
    },
  ],
  plansA: [
    {
      id: 'demo-pes-plana-01',
      profileId: 'demo-env-pessoal',
      originalItemId: 'demo-pes-item-02',
      originalItemName: 'Alimentação mensal (Supermercado e Feira)',
      originalPrice: 400,
      substituteName: 'Planejamento semanal com feira local e marcas próprias',
      substitutePrice: 360,
      monthlyQuantity: 1,
      monthlySavings: 40,
      qualitativeTradeoff: 'Mantém qualidade nutricional reduzindo compras avulsas.',
      unit: 'mês',
      status: 'planejada',
      applied: true,
    },
  ],
  plansB: [
    {
      id: 'demo-pes-planb-01',
      profileId: 'demo-env-pessoal',
      resourceName: 'Energia elétrica residencial',
      resourceCategory: 'energia',
      unit: 'kWh',
      tariffPerUnit: 0.92,
      currentConsumption: 109,
      targetConsumption: 95,
      currentSpend: 100,
      estimatedMonthlySavings: 12.88,
      progressPercent: 60,
      status: 'planejada',
      applied: true,
      notes: 'Otimização do uso de chuveiro e iluminação LED.',
    },
  ],
  planC: {
    id: 'demo-pes-planc-01',
    profileId: 'demo-env-pessoal',
    initialCapital: 960,
    monthlyInvestment: 200,
    termMonths: 24,
    nominalAnnualRate: 10.5,
    expectedAnnualInflation: 4.5,
    realAnnualYield: 5.74,
    projection12Months: 3560,
    projection24Months: 6420,
    projection36Months: 9580,
    productType: 'tesouro_selic',
    compoundingFrequency: 'mensal',
    depositTiming: 'fim',
    taxMode: 'automatica',
    isSimulated: true,
    status: 'simulada',
    notes: 'Simulação educativa ilustrativa para formação de reserva familiar.',
  },
  monthlyClosures: [
    {
      id: 'demo-pes-clos-2026-11',
      profileId: 'demo-env-pessoal',
      monthKey: '2026-11',
      monthLabel: 'Nov/26',
      profileMode: 'pessoal',
      totalMonthlySpend: 1680,
      comparableBaseCost: 1580,
      ipcaCasaPercent: 6.33,
      ipcaOficialPercent: 4.68,
      spreadPP: 1.65,
      itemsCount: 8,
      eligibleItemsCount: 8,
      monthlyIncome: 2000,
      monthlyBalance: 320,
      topCategory: 'Habitação',
      topDriverName: 'Alimentação mensal',
      topDriverChangePercent: 8.7,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-11-30T21:00:00.000Z',
    },
    {
      id: 'demo-pes-clos-2026-12',
      profileId: 'demo-env-pessoal',
      monthKey: '2026-12',
      monthLabel: 'Dez/26',
      profileMode: 'pessoal',
      totalMonthlySpend: 1640,
      comparableBaseCost: 1540,
      ipcaCasaPercent: 6.49,
      ipcaOficialPercent: 4.72,
      spreadPP: 1.77,
      itemsCount: 8,
      eligibleItemsCount: 8,
      monthlyIncome: 2000,
      monthlyBalance: 460,
      topCategory: 'Habitação',
      topDriverName: 'Alimentação mensal (Supermercado e Feira)',
      topDriverChangePercent: 8.7,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-12-15T18:00:00.000Z',
    },
  ],
};

const NEGOCIOS_ENV: DemoEnvironmentDataset = {
  key: 'negocios',
  meta: {
    key: 'negocios',
    routePath: '/demo/negocios',
    profileMode: 'negocio',
    cardTitle: 'Negócios',
    environmentHeaderLabel: 'Demonstração — Negócios',
    entityName: 'Horizonte Serviços e Gestão ME',
    activitySubtitle: 'Prestação de serviços',
    referencePeriod: 'Dezembro de 2026',
    description:
      'Acompanhe receitas, despesas, contas a pagar e a receber, clientes, fluxo de caixa e resultados da sua empresa.',
    salaryLabel: 'Salário mensal do responsável (pró-labore)',
    salaryAmount: 5000,
    environmentLabel: 'Gestão financeira empresarial',
    isPrimaryHighlight: false,
    ctaLabel: 'Explorar este perfil',
  },
  financialSummary: {
    initialBalance: 8000,
    expectedRevenue: 23000,
    receivedRevenue: 20000,
    pendingRevenue: 3000,
    expectedExpenses: 13000,
    paidExpenses: 12500,
    pendingExpenses: 500,
    currentBalance: 15500,
    projectedBalance: 18000,
    monthlyCashResult: 7500,
    projectedMonthlyResult: 10000,
    savingsRateOnReceivedPercent: 37.5,
  },
  revenues: NEGOCIOS_REVENUES,
  expenses: NEGOCIOS_EXPENSES,
  cashFlowEvolution: [
    { monthCode: '2026-09', label: 'Set/26', revenues: 18500, expenses: 12200, closingBalance: 4200 },
    { monthCode: '2026-10', label: 'Out/26', revenues: 19200, expenses: 12600, closingBalance: 5900 },
    { monthCode: '2026-11', label: 'Nov/26', revenues: 20500, expenses: 12900, closingBalance: 8000 },
    { monthCode: '2026-12', label: 'Dez/26 (Atual)', revenues: 20000, expenses: 12500, closingBalance: 15500 },
    { monthCode: '2026-12-proj', label: 'Dez/26 (Proj.)', revenues: 23000, expenses: 13000, closingBalance: 18000 },
  ],
  categoryDistribution: buildCategoryDistribution(NEGOCIOS_EXPENSES, {
    'Remuneração e Equipe': '#0b1c30',
    'Aluguel e Estrutura': '#006a61',
    'Sistemas e Tecnologia': '#497cff',
    'Marketing e Comercial': '#d97706',
    'Energia, Água e Utilidades': '#6366f1',
  }),
  goals: [
    {
      id: 'demo-neg-goal-1',
      title: 'Capital de giro (3 meses de custos fixos)',
      targetAmount: 39000,
      currentReferenceAmount: 15500,
      targetDateLabel: 'Meta corporativa 2027',
      note: 'Indicador ilustrativo de liquidez operacional da empresa.',
    },
  ],
  clients: [
    {
      id: 'demo-cli-a',
      name: 'Cliente A',
      serviceType: 'Contrato mensal recorrente',
      contractedAmount: 12000,
      status: 'Recebido',
      dueDate: '2026-12-05',
    },
    {
      id: 'demo-cli-b',
      name: 'Cliente B',
      serviceType: 'Projeto de gestão',
      contractedAmount: 8000,
      status: 'Recebido',
      dueDate: '2026-12-12',
    },
    {
      id: 'demo-cli-c',
      name: 'Cliente C',
      serviceType: 'Consultoria especializada',
      contractedAmount: 3000,
      status: 'Pendente',
      dueDate: '2026-12-28',
    },
  ],
  dre: {
    periodLabel: 'Dezembro de 2026',
    regimeLabel: 'Regime de Competência (independente do saldo bancário)',
    grossRevenueAccrual: 23000,
    operatingExpensesAccrual: 13000,
    ownerProLaboreIncluded: 5000,
    operatingResultAccrual: 10000,
    operatingMarginPercent: 43.48,
    cashBalanceComparisonNote:
      'O resultado da DRE (R$ 10.000,00) reflete receitas e despesas da competência de Dezembro de 2026 (incluindo o pró-labore de R$ 5.000,00 como despesa operacional e não como distribuição de lucros). Ele é distinto do saldo atual em caixa (R$ 15.500,00), que inclui o saldo inicial de R$ 8.000,00 e ainda não contempla os R$ 3.000,00 a receber nem os R$ 500,00 a pagar.',
    lines: [
      {
        label: '(+) Receita Operacional de Serviços (Competência)',
        amount: 23000,
        kind: 'revenue',
        note: 'Contratos e consultorias faturados na competência dez/2026',
      },
      {
        label: '(-) Remuneração do responsável (Pró-labore)',
        amount: -5000,
        kind: 'expense',
        note: 'Classificada como remuneração operacional — não é distribuição de lucros',
      },
      {
        label: '(-) Funcionários e serviços terceirizados',
        amount: -3500,
        kind: 'expense',
      },
      {
        label: '(-) Aluguel comercial',
        amount: -2500,
        kind: 'expense',
      },
      {
        label: '(-) Sistemas e ferramentas',
        amount: -800,
        kind: 'expense',
      },
      {
        label: '(-) Marketing',
        amount: -700,
        kind: 'expense',
      },
      {
        label: '(-) Água e energia (provisão da competência)',
        amount: -500,
        kind: 'expense',
        note: 'Despesa incorrida na competência, com pagamento pendente',
      },
      {
        label: '(=) Resultado Operacional da Competência (DRE)',
        amount: 10000,
        kind: 'subtotal',
        note: 'Margem operacional de 43,48% antes de tributos sobre faturamento/lucro',
      },
    ],
    reconciliation: [
      { label: 'Resultado Operacional (Regime de Competência)', amount: 10000 },
      { label: '(-) Receita pendente de recebimento (Cliente C)', amount: -3000 },
      { label: '(+) Despesa pendente de pagamento (Água e energia)', amount: 500 },
      { label: '(=) Geração líquida de caixa no mês', amount: 7500 },
      { label: '(+) Saldo inicial em caixa', amount: 8000 },
      { label: '(=) Saldo atual em caixa', amount: 15500 },
    ],
  },
  profile: {
    id: 'demo-env-negocios',
    name: 'Horizonte Serviços e Gestão ME',
    profileMode: 'negocio',
    onboardingStatus: 'completed',
    priceAlertThresholdPercent: 7,
    membersCount: 4,
    referenceRegion: 'Brasil',
    currency: 'BRL',
    reportedMonthlySurplus: 7500,
    surplusFrequency: 'quase_sempre',
    estimatedMonthlyExpenses: 13000,
    suppliers: [
      'Condomínio Empresarial Horizonte',
      'ERP e Nuvem Corporativa',
      'Plataformas de Mídia',
      'Concessionárias locais',
    ],
    isDemo: true,
    createdAt: '2025-12-01T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
  groups: NEGOCIOS_GROUPS,
  basketItems: NEGOCIOS_BASKET_ITEMS,
  priceHistory: buildPriceHistoryFromItems(NEGOCIOS_BASKET_ITEMS),
  incomeHistory: [
    {
      id: 'demo-neg-inc-01',
      profileId: 'demo-env-negocios',
      profileMode: 'negocio',
      referenceDate: '2025-12-05',
      nominalIncome: 19000,
      netIncome: 19000,
      source: 'Faturamento mensal recebido (12 meses atrás)',
      incomeRole: 'faturamento_negocio',
      incomePredictability: 'mista',
      dataOrigin: 'demonstrativo',
      availableReserve: 8000,
      workingDaysPerMonth: 22,
    },
    {
      id: 'demo-neg-inc-02',
      profileId: 'demo-env-negocios',
      profileMode: 'negocio',
      referenceDate: '2026-12-05',
      nominalIncome: 20000,
      netIncome: 20000,
      source: 'Faturamento recebido dez/2026 (previsto R$ 23.000,00 | pró-labore R$ 5.000,00)',
      incomeRole: 'faturamento_negocio',
      incomePredictability: 'mista',
      dataOrigin: 'demonstrativo',
      availableReserve: 15500,
      workingDaysPerMonth: 22,
    },
  ],
  plansA: [
    {
      id: 'demo-neg-plana-01',
      profileId: 'demo-env-negocios',
      originalItemId: 'demo-neg-item-04',
      originalItemName: 'Sistemas e ferramentas',
      originalPrice: 800,
      substituteName: 'Consolidação de licenças em plano anual corporativo',
      substitutePrice: 680,
      monthlyQuantity: 1,
      monthlySavings: 120,
      qualitativeTradeoff: 'Mantém todas as ferramentas sem licenças duplicadas.',
      unit: 'mês',
      status: 'planejada',
      applied: true,
    },
  ],
  plansB: [
    {
      id: 'demo-neg-planb-01',
      profileId: 'demo-env-negocios',
      resourceName: 'Água e energia comercial',
      resourceCategory: 'energia',
      unit: 'kWh',
      tariffPerUnit: 1.05,
      currentConsumption: 476,
      targetConsumption: 420,
      currentSpend: 500,
      estimatedMonthlySavings: 58.8,
      progressPercent: 50,
      status: 'planejada',
      applied: true,
      notes: 'Ajuste de climatização fora do horário comercial.',
    },
  ],
  planC: {
    id: 'demo-neg-planc-01',
    profileId: 'demo-env-negocios',
    initialCapital: 15500,
    monthlyInvestment: 2500,
    termMonths: 24,
    nominalAnnualRate: 10.8,
    expectedAnnualInflation: 4.5,
    realAnnualYield: 6.03,
    projection12Months: 48600,
    projection24Months: 84900,
    projection36Months: 124800,
    productType: 'cdb',
    compoundingFrequency: 'mensal',
    depositTiming: 'fim',
    taxMode: 'automatica',
    isSimulated: true,
    status: 'simulada',
    notes: 'Aplicação demonstrativa de reserva de caixa corporativo com liquidez diária.',
  },
  monthlyClosures: [
    {
      id: 'demo-neg-clos-2026-11',
      profileId: 'demo-env-negocios',
      monthKey: '2026-11',
      monthLabel: 'Nov/26',
      profileMode: 'negocio',
      totalMonthlySpend: 12900,
      comparableBaseCost: 12285,
      ipcaCasaPercent: 5.01,
      ipcaOficialPercent: 4.68,
      spreadPP: 0.33,
      itemsCount: 6,
      eligibleItemsCount: 6,
      monthlyIncome: 20500,
      monthlyBalance: 7600,
      topCategory: 'Remuneração e Equipe',
      topDriverName: 'Funcionários e serviços terceirizados',
      topDriverChangePercent: 6.71,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-11-30T21:00:00.000Z',
    },
    {
      id: 'demo-neg-clos-2026-12',
      profileId: 'demo-env-negocios',
      monthKey: '2026-12',
      monthLabel: 'Dez/26',
      profileMode: 'negocio',
      totalMonthlySpend: 13000,
      comparableBaseCost: 12285,
      ipcaCasaPercent: 5.82,
      ipcaOficialPercent: 4.72,
      spreadPP: 1.1,
      itemsCount: 6,
      eligibleItemsCount: 6,
      monthlyIncome: 20000,
      monthlyBalance: 7500,
      topCategory: 'Remuneração e Equipe',
      topDriverName: 'Sistemas e ferramentas',
      topDriverChangePercent: 8.11,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-12-15T18:00:00.000Z',
    },
  ],
};

const ESTUDANTE_ENV: DemoEnvironmentDataset = {
  key: 'estudante',
  meta: {
    key: 'estudante',
    routePath: '/demo/estudante',
    profileMode: 'estudante',
    cardTitle: 'Estudante',
    environmentHeaderLabel: 'Demonstração — Estudante',
    entityName: 'Lucas Martins',
    activitySubtitle: 'Organização financeira estudantil',
    referencePeriod: 'Dezembro de 2026',
    description:
      'Controle sua renda de estágio, bolsa ou mesada, acompanhe gastos do dia a dia e planeje suas metas financeiras.',
    salaryLabel: 'Salário mensal',
    salaryAmount: 1000,
    environmentLabel: 'Organização financeira estudantil',
    isPrimaryHighlight: false,
    ctaLabel: 'Explorar este perfil',
  },
  financialSummary: {
    initialBalance: 200,
    expectedRevenue: 1100,
    receivedRevenue: 1000,
    pendingRevenue: 100,
    expectedExpenses: 700,
    paidExpenses: 650,
    pendingExpenses: 50,
    currentBalance: 550,
    projectedBalance: 600,
    monthlyCashResult: 350,
    projectedMonthlyResult: 400,
    savingsRateOnReceivedPercent: 35,
  },
  revenues: ESTUDANTE_REVENUES,
  expenses: ESTUDANTE_EXPENSES,
  cashFlowEvolution: [
    { monthCode: '2026-09', label: 'Set/26', revenues: 1000, expenses: 760, closingBalance: 110 },
    { monthCode: '2026-10', label: 'Out/26', revenues: 1000, expenses: 740, closingBalance: 150 },
    { monthCode: '2026-11', label: 'Nov/26', revenues: 1050, expenses: 720, closingBalance: 200 },
    { monthCode: '2026-12', label: 'Dez/26 (Atual)', revenues: 1000, expenses: 650, closingBalance: 550 },
    { monthCode: '2026-12-proj', label: 'Dez/26 (Proj.)', revenues: 1100, expenses: 700, closingBalance: 600 },
  ],
  categoryDistribution: buildCategoryDistribution(ESTUDANTE_EXPENSES, {
    Alimentação: '#006a61',
    Transporte: '#0b1c30',
    'Material de estudo': '#497cff',
    Lazer: '#d97706',
    'Internet e celular': '#6366f1',
    'Assinaturas e aplicativos': '#9333ea',
  }),
  goals: [
    {
      id: 'demo-est-goal-1',
      title: 'Comprar um notebook',
      targetAmount: 3200,
      currentReferenceAmount: 550,
      targetDateLabel: 'Meta demonstrativa — 8 meses',
      note: 'Exemplo ilustrativo de planejamento estudantil; não altera os totais do mês.',
    },
    {
      id: 'demo-est-goal-2',
      title: 'Fazer um curso',
      targetAmount: 480,
      currentReferenceAmount: 350,
      targetDateLabel: 'Meta demonstrativa — Próximo semestre',
      note: 'Curso técnico ou idiomas para complementar a formação.',
    },
    {
      id: 'demo-est-goal-3',
      title: 'Montar reserva financeira',
      targetAmount: 1500,
      currentReferenceAmount: 550,
      targetDateLabel: 'Meta demonstrativa — 12 meses',
      note: 'Reserva equivalente a mais de dois meses de despesas estudantis.',
    },
  ],
  profile: {
    id: 'demo-env-estudante',
    name: 'Lucas Martins',
    profileMode: 'estudante',
    onboardingStatus: 'completed',
    priceAlertThresholdPercent: 8,
    membersCount: 1,
    referenceRegion: 'Brasil',
    currency: 'BRL',
    reportedMonthlySurplus: 350,
    surplusFrequency: 'quase_sempre',
    estimatedMonthlyExpenses: 700,
    isDemo: true,
    createdAt: '2025-12-01T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
  },
  groups: ESTUDANTE_GROUPS,
  basketItems: ESTUDANTE_BASKET_ITEMS,
  priceHistory: buildPriceHistoryFromItems(ESTUDANTE_BASKET_ITEMS),
  incomeHistory: [
    {
      id: 'demo-est-inc-01',
      profileId: 'demo-env-estudante',
      profileMode: 'estudante',
      referenceDate: '2025-12-05',
      nominalIncome: 950,
      netIncome: 950,
      source: 'Bolsa de estágio (12 meses atrás)',
      incomeRole: 'renda_estudantil',
      incomePredictability: 'fixa',
      dataOrigin: 'demonstrativo',
      availableReserve: 200,
      workingDaysPerMonth: 22,
    },
    {
      id: 'demo-est-inc-02',
      profileId: 'demo-env-estudante',
      profileMode: 'estudante',
      referenceDate: '2026-12-05',
      nominalIncome: 1000,
      netIncome: 1000,
      source: 'Salário de estágio — Lucas Martins',
      incomeRole: 'renda_estudantil',
      incomePredictability: 'fixa',
      dataOrigin: 'demonstrativo',
      availableReserve: 550,
      workingDaysPerMonth: 22,
    },
  ],
  plansA: [
    {
      id: 'demo-est-plana-01',
      profileId: 'demo-env-estudante',
      originalItemId: 'demo-est-item-02',
      originalItemName: 'Alimentação universitária',
      originalPrice: 200,
      substituteName: 'Priorizar restaurante universitário e lanche de casa',
      substitutePrice: 170,
      monthlyQuantity: 1,
      monthlySavings: 30,
      qualitativeTradeoff: 'Reduz gastos avulsos em cantinas durante a semana.',
      unit: 'mês',
      status: 'planejada',
      applied: true,
    },
  ],
  plansB: [
    {
      id: 'demo-est-planb-01',
      profileId: 'demo-env-estudante',
      resourceName: 'Assinaturas e aplicativos',
      resourceCategory: 'internet',
      unit: 'plano',
      tariffPerUnit: 25,
      currentConsumption: 2,
      targetConsumption: 1,
      currentSpend: 50,
      estimatedMonthlySavings: 25,
      progressPercent: 50,
      status: 'planejada',
      applied: true,
      notes: 'Uso de desconto universitário em plataformas digitais.',
    },
  ],
  planC: {
    id: 'demo-est-planc-01',
    profileId: 'demo-env-estudante',
    initialCapital: 550,
    monthlyInvestment: 250,
    termMonths: 12,
    nominalAnnualRate: 10.5,
    expectedAnnualInflation: 4.5,
    realAnnualYield: 5.74,
    projection12Months: 3740,
    projection24Months: 7210,
    projection36Months: 10980,
    productType: 'tesouro_selic',
    compoundingFrequency: 'mensal',
    depositTiming: 'fim',
    taxMode: 'automatica',
    isSimulated: true,
    status: 'simulada',
    notes: 'Simulação educativa para comprar notebook e montar reserva financeira.',
  },
  monthlyClosures: [
    {
      id: 'demo-est-clos-2026-11',
      profileId: 'demo-env-estudante',
      monthKey: '2026-11',
      monthLabel: 'Nov/26',
      profileMode: 'estudante',
      totalMonthlySpend: 720,
      comparableBaseCost: 653,
      ipcaCasaPercent: 7.05,
      ipcaOficialPercent: 4.68,
      spreadPP: 2.37,
      itemsCount: 6,
      eligibleItemsCount: 6,
      monthlyIncome: 1000,
      monthlyBalance: 280,
      topCategory: 'Alimentação',
      topDriverName: 'Material de estudo',
      topDriverChangePercent: 8.7,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-11-30T21:00:00.000Z',
    },
    {
      id: 'demo-est-clos-2026-12',
      profileId: 'demo-env-estudante',
      monthKey: '2026-12',
      monthLabel: 'Dez/26',
      profileMode: 'estudante',
      totalMonthlySpend: 700,
      comparableBaseCost: 653,
      ipcaCasaPercent: 7.2,
      ipcaOficialPercent: 4.72,
      spreadPP: 2.48,
      itemsCount: 6,
      eligibleItemsCount: 6,
      monthlyIncome: 1000,
      monthlyBalance: 350,
      topCategory: 'Alimentação',
      topDriverName: 'Material de estudo',
      topDriverChangePercent: 8.7,
      dataOrigin: 'demonstrativo',
      closedAt: '2026-12-15T18:00:00.000Z',
    },
  ],
};

export const DEMO_PROFILE_ORDER: readonly DemoProfileKey[] = deepFreeze([
  'pessoal',
  'negocios',
  'estudante',
]);

export const DEMO_ENVIRONMENTS: Readonly<Record<DemoProfileKey, DemoEnvironmentDataset>> = deepFreeze(
  {
    pessoal: PESSOAL_ENV,
    negocios: NEGOCIOS_ENV,
    estudante: ESTUDANTE_ENV,
  }
);

export function isDemoProfileKey(value: unknown): value is DemoProfileKey {
  return value === 'pessoal' || value === 'negocios' || value === 'estudante';
}

export function mapProfileModeToDemoKey(mode?: ProfileMode | string | null): DemoProfileKey {
  if (mode === 'negocio' || mode === 'negocios') return 'negocios';
  if (mode === 'estudante') return 'estudante';
  return 'pessoal';
}

export function getDemoProfileCards(): readonly DemoProfileCardMeta[] {
  return DEMO_PROFILE_ORDER.map((key) => DEMO_ENVIRONMENTS[key].meta);
}

export function getDemoEnvironment(key: DemoProfileKey): DemoEnvironmentDataset {
  return DEMO_ENVIRONMENTS[key];
}

export function parseDemoProfileFromPath(rawPath: string): DemoProfileKey | null {
  const clean = (rawPath || '').split(/[?#]/)[0].replace(/\/+$/, '');
  if (!clean.startsWith('/demo/')) return null;
  const candidate = clean.slice('/demo/'.length);
  return isDemoProfileKey(candidate) ? candidate : null;
}
