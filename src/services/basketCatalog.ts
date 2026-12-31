import type {
  BasketDetailLevel,
  BasketItem,
  ClassificationSource,
  EconomicGroup,
  EstablishmentDivisionId,
  EstablishmentPreferenceRecord,
  ExpenseSmartCategory,
  ProductStandardizationRecord,
  ProductStandardizationSource,
  SmartImportConfidence,
} from '../types/index.js';

export interface EstablishmentDivisionDefinition {
  id: EstablishmentDivisionId;
  label: string;
  shortLabel: string;
  generalPurchaseTitle: string;
  description: string;
  defaultIbgeGroup: EconomicGroup;
  defaultSmartCategory: ExpenseSmartCategory;
  accentColor: string;
  icon: string;
  productCategories: readonly string[];
}

/**
 * Catálogo declarativo e extensível das 8 divisões oficiais da Cesta de Produtos
 * (mais o estado explícito "Não identificado"), separando estritamente:
 * - Categorias de Estabelecimento / Tipo de Consumo (EstablishmentDivisionId)
 * - Categorias de Produto (productCategories)
 */
export const ESTABLISHMENT_DIVISIONS: readonly EstablishmentDivisionDefinition[] = [
  {
    id: 'supermercado_alimentacao',
    label: 'Supermercado e Alimentação',
    shortLabel: 'Supermercado',
    generalPurchaseTitle: 'COMPRA DE SUPERMERCADO — NÃO DETALHADA',
    description: 'Supermercados, hipermercados, atacarejos, hortifrutis e açougues.',
    defaultIbgeGroup: 'Alimentação e bebidas',
    defaultSmartCategory: 'Supermercado',
    accentColor: '#006a61',
    icon: 'shopping_cart',
    productCategories: [
      'Arroz',
      'Feijão',
      'Açúcar',
      'Café',
      'Leite',
      'Óleo',
      'Farinha',
      'Macarrão',
      'Carne bovina',
      'Carne de frango',
      'Carne suína',
      'Ovos',
      'Pão',
      'Frutas',
      'Verduras',
      'Legumes',
      'Produtos de limpeza',
      'Higiene pessoal',
      'Outros produtos de supermercado',
    ],
  },
  {
    id: 'farmacia_saude',
    label: 'Farmácia e Saúde',
    shortLabel: 'Farmácia',
    generalPurchaseTitle: 'COMPRA DE FARMÁCIA — NÃO DETALHADA',
    description: 'Farmácias, drogarias, clínicas, exames e produtos de saúde.',
    defaultIbgeGroup: 'Saúde e cuidados pessoais',
    defaultSmartCategory: 'Saúde',
    accentColor: '#be123c',
    icon: 'local_pharmacy',
    productCategories: [
      'Medicamentos',
      'Higiene pessoal',
      'Produtos de saúde',
      'Produtos de cuidados pessoais',
      'Outros',
    ],
  },
  {
    id: 'transporte_combustivel',
    label: 'Transporte e Combustível',
    shortLabel: 'Transporte',
    generalPurchaseTitle: 'GASTO DE TRANSPORTE — NÃO DETALHADO',
    description: 'Postos de combustíveis, transporte público, aplicativos e mobilidade.',
    defaultIbgeGroup: 'Transportes',
    defaultSmartCategory: 'Transporte',
    accentColor: '#7c3aed',
    icon: 'local_gas_station',
    productCategories: [
      'Gasolina',
      'Etanol',
      'Diesel',
      'Transporte público',
      'Aplicativos de transporte',
      'Outros',
    ],
  },
  {
    id: 'moradia_utilidades',
    label: 'Moradia e Utilidades',
    shortLabel: 'Moradia',
    generalPurchaseTitle: 'GASTO DE MORADIA E UTILIDADES — NÃO DETALHADO',
    description: 'Energia elétrica, água, gás, internet, aluguel e produtos domésticos.',
    defaultIbgeGroup: 'Habitação',
    defaultSmartCategory: 'Moradia',
    accentColor: '#2563eb',
    icon: 'home',
    productCategories: [
      'Energia elétrica',
      'Água',
      'Gás',
      'Internet',
      'Produtos domésticos',
      'Outros',
    ],
  },
  {
    id: 'vestuario',
    label: 'Vestuário',
    shortLabel: 'Vestuário',
    generalPurchaseTitle: 'COMPRA DE VESTUÁRIO — NÃO DETALHADA',
    description: 'Lojas de roupas, calçados, moda esportiva e acessórios.',
    defaultIbgeGroup: 'Vestuário',
    defaultSmartCategory: 'Vestuário',
    accentColor: '#db2777',
    icon: 'checkroom',
    productCategories: ['Roupas', 'Calçados', 'Acessórios', 'Outros'],
  },
  {
    id: 'educacao',
    label: 'Educação',
    shortLabel: 'Educação',
    generalPurchaseTitle: 'GASTO DE EDUCAÇÃO — NÃO DETALHADO',
    description: 'Escolas, faculdades, cursos, livrarias e papelarias.',
    defaultIbgeGroup: 'Educação',
    defaultSmartCategory: 'Educação',
    accentColor: '#0284c7',
    icon: 'school',
    productCategories: ['Material escolar', 'Livros', 'Cursos', 'Mensalidades', 'Outros'],
  },
  {
    id: 'alimentacao_fora_casa',
    label: 'Alimentação fora de casa',
    shortLabel: 'Fora de casa',
    generalPurchaseTitle: 'ALIMENTAÇÃO FORA DE CASA — NÃO DETALHADA',
    description: 'Restaurantes, lanchonetes, padarias, cafeterias e delivery.',
    defaultIbgeGroup: 'Alimentação e bebidas',
    defaultSmartCategory: 'Alimentação',
    accentColor: '#d97706',
    icon: 'restaurant',
    productCategories: [
      'Restaurantes',
      'Lanchonetes',
      'Padarias',
      'Cafeterias',
      'Delivery',
      'Outros',
    ],
  },
  {
    id: 'lazer_entretenimento',
    label: 'Lazer e entretenimento',
    shortLabel: 'Lazer',
    generalPurchaseTitle: 'GASTO DE LAZER E ENTRETENIMENTO — NÃO DETALHADO',
    description: 'Cinema, streaming, assinaturas digitais, shows, viagens, hotéis e hobbies.',
    defaultIbgeGroup: 'Despesas pessoais',
    defaultSmartCategory: 'Lazer',
    accentColor: '#9333ea',
    icon: 'confirmation_number',
    productCategories: [
      'Entretenimento',
      'Assinaturas e streaming',
      'Eventos e ingressos',
      'Viagens e hospedagem',
      'Jogos e hobbies',
      'Outros',
    ],
  },
  {
    id: 'outros_consumos',
    label: 'Outros consumos',
    shortLabel: 'Outros consumos',
    generalPurchaseTitle: 'OUTRO CONSUMO — NÃO DETALHADO',
    description: 'Eletrônicos, serviços pessoais, pet shop, presentes e compras diversas.',
    defaultIbgeGroup: 'Despesas pessoais',
    defaultSmartCategory: 'Outros gastos',
    accentColor: '#475569',
    icon: 'category',
    productCategories: [
      'Produtos eletrônicos',
      'Serviços pessoais',
      'Pet shop',
      'Compras diversas',
      'Outros',
    ],
  },
  {
    id: 'nao_identificado',
    label: 'Não identificado',
    shortLabel: 'Não identificado',
    generalPurchaseTitle: 'COMPRA NÃO IDENTIFICADA — CONFIRMAR CATEGORIA',
    description: 'Lançamentos cuja categoria de estabelecimento ainda aguarda confirmação.',
    defaultIbgeGroup: 'Despesas pessoais',
    defaultSmartCategory: 'Outros gastos',
    accentColor: '#b45309',
    icon: 'help',
    productCategories: ['Não classificado'],
  },
] as const;

export const PRIMARY_ESTABLISHMENT_DIVISIONS: readonly EstablishmentDivisionDefinition[] =
  ESTABLISHMENT_DIVISIONS.filter((d) => d.id !== 'nao_identificado');

export const VALID_ESTABLISHMENT_DIVISION_IDS = new Set<EstablishmentDivisionId>([
  ...ESTABLISHMENT_DIVISIONS.map((d) => d.id),
  'lazer_outros',
]);

const DIVISION_BY_ID = new Map<EstablishmentDivisionId, EstablishmentDivisionDefinition>(
  ESTABLISHMENT_DIVISIONS.map((d) => [d.id, d])
);

export function isValidEstablishmentDivisionId(val: unknown): val is EstablishmentDivisionId {
  return (
    typeof val === 'string' &&
    VALID_ESTABLISHMENT_DIVISION_IDS.has(val as EstablishmentDivisionId)
  );
}

/**
 * Converte a divisão legada `lazer_outros` para uma das 9 divisões oficiais
 * (`lazer_entretenimento` ou `outros_consumos`) de acordo com o contexto do item.
 */
export function resolveLegacyDivisionId(
  division: EstablishmentDivisionId | string | undefined,
  contextText = ''
): EstablishmentDivisionId {
  if (!division || !isValidEstablishmentDivisionId(division)) {
    return 'nao_identificado';
  }
  if (division !== 'lazer_outros') {
    return division;
  }
  const norm = normalizeCatalogText(contextText);
  if (
    /\b(eletronic|celular|smartphone|notebook|fone|cabo|carregador|mouse|teclado|kabum|magalu|magazine|casas bahia|fast shop|mercado livre|shopee|amazon\b(?!\s+prime)|barbearia|salao|lavanderia|pet|petz|cobasi|manutencao|servico|presente|seguro)\b/.test(
      norm
    )
  ) {
    return 'outros_consumos';
  }
  return 'lazer_entretenimento';
}

export function getDivisionDefinition(
  id: EstablishmentDivisionId | string | undefined
): EstablishmentDivisionDefinition {
  if (id === 'lazer_outros') {
    return DIVISION_BY_ID.get('lazer_entretenimento')!;
  }
  if (id && isValidEstablishmentDivisionId(id) && DIVISION_BY_ID.has(id)) {
    return DIVISION_BY_ID.get(id)!;
  }
  return DIVISION_BY_ID.get('nao_identificado')!;
}

export function normalizeCatalogText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCnpjDigits(raw: string | undefined | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length === 14 ? digits : '';
}

export function extractCnpjFromText(raw: string | undefined | null): string {
  const text = String(raw || '');
  const formatted = text.match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/);
  if (!formatted) return '';
  return normalizeCnpjDigits(formatted[0]);
}

/**
 * Normaliza estritamente o nome de um estabelecimento removendo apenas prefixos
 * bancários/meios de pagamento e ruído de data/parcela — preservando o nome exato
 * do estabelecimento para aprendizado isolado (sem fuzzy matching amplo).
 */
export function normalizeExactEstablishmentKey(raw: string): string {
  let clean = normalizeCatalogText(raw);
  if (!clean) return '';

  // Remove prefixos bancários comuns no Brasil
  clean = clean
    .replace(
      /^(?:compra\s+(?:no\s+)?(?:cartao|debito|credito|deb|cred|pix)|pag(?:amento|to)?\s+(?:de\s+)?(?:pix|boleto|cartao|titulo)?|pix\s+(?:enviado|para|transf(?:erencia)?|qr\s*code|qrs)?|deb(?:ito)?\s+aut(?:omatico)?|ted\s+enviada|doc\s+enviado|comp\s+deb|comp\s+cred|pgto\s+eletronico)\s+/g,
      ''
    )
    .replace(/\b(?:parc(?:ela)?\s*\d+\s*(?:de|\/)\s*\d+)\b/g, '')
    .replace(/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/g, '')
    .replace(/\b\d{2}:\d{2}\b/g, '')
    .replace(/\b(?:ltda|eireli|me|epp|s\s*a)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return clean.slice(0, 120);
}

export function buildEstablishmentPreferenceId(
  matchType: 'cnpj' | 'exact_name',
  matchKey: string
): string {
  if (matchType === 'cnpj') {
    const digits = normalizeCnpjDigits(matchKey);
    return `pref_cnpj_${digits}`;
  }
  // Hash determinístico curto + slug seguro (respeita ^[a-zA-Z0-9_-]+$ e <= 128 chars)
  const slug = normalizeExactEstablishmentKey(matchKey)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  let hash = 5381;
  for (let i = 0; i < matchKey.length; i++) {
    hash = ((hash << 5) + hash + matchKey.charCodeAt(i)) >>> 0;
  }
  return `pref_name_${slug || 'est'}_${hash.toString(36)}`;
}

export function matchUserEstablishmentPreference(
  params: { cnpj?: string; establishment?: string; description?: string },
  preferences: EstablishmentPreferenceRecord[] = []
): EstablishmentPreferenceRecord | null {
  if (!preferences || preferences.length === 0) return null;

  const cnpj = normalizeCnpjDigits(params.cnpj) || extractCnpjFromText(params.description);
  if (cnpj) {
    const cnpjMatch = preferences.find(
      (p) => p.matchType === 'cnpj' && normalizeCnpjDigits(p.matchKey) === cnpj
    );
    if (cnpjMatch) return cnpjMatch;
  }

  const candidates = [params.establishment, params.description]
    .map((v) => normalizeExactEstablishmentKey(String(v || '')))
    .filter((v) => v.length >= 3);

  for (const key of candidates) {
    const exactMatch = preferences.find(
      (p) => p.matchType === 'exact_name' && normalizeExactEstablishmentKey(p.matchKey) === key
    );
    if (exactMatch) return exactMatch;
  }

  return null;
}

// ============================================================================
// MAPEAMENTO DETERMINÍSTICO DE CNAE (RECEITA FEDERAL / BRASILAPI)
// ============================================================================

export function classifyCnaeToDivision(
  cnaeCode?: string | number | null,
  cnaeDescription?: string | null
): { division: EstablishmentDivisionId; confidence: SmartImportConfidence; reason: string } | null {
  const digits = String(cnaeCode ?? '').replace(/\D/g, '');
  const desc = normalizeCatalogText(String(cnaeDescription || ''));

  if (digits.length >= 4) {
    const prefix4 = digits.slice(0, 4);
    const prefix2 = digits.slice(0, 2);

    // Supermercados, hipermercados, minimercados, mercearias, hortifrutis, açougues, peixarias
    if (['4711', '4712', '4722', '4723', '4724', '4729'].includes(prefix4)) {
      return {
        division: 'supermercado_alimentacao',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Comércio varejista de alimentos / supermercado'}).`,
      };
    }
    // Padarias / confeitarias / restaurantes / lanchonetes / bares / delivery
    if (prefix4 === '4721' || prefix2 === '56') {
      return {
        division: 'alimentacao_fora_casa',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Alimentação fora de casa / restaurante / padaria'}).`,
      };
    }
    // Farmácias, drogarias, perfumarias, clínicas, hospitais, laboratórios
    if (['4771', '4772', '4773', '8610', '8621', '8622', '8630', '8640', '8650'].includes(prefix4)) {
      return {
        division: 'farmacia_saude',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Farmácia, drogaria ou serviços de saúde'}).`,
      };
    }
    // Postos de combustíveis, transporte público, aplicativos, estacionamentos, oficinas
    if (['4731', '4732', '4921', '4922', '4923', '4929', '5223', '4520'].includes(prefix4)) {
      return {
        division: 'transporte_combustivel',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Combustíveis ou transporte'}).`,
      };
    }
    // Energia elétrica, água, gás, telecom/internet, utilidades domésticas, material de construção
    if (['3514', '3520', '3600', '4784', '6110', '6120', '6141', '6190', '4744', '4755', '4759'].includes(prefix4)) {
      return {
        division: 'moradia_utilidades',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Moradia, utilidades ou telecomunicações'}).`,
      };
    }
    // Vestuário, calçados e acessórios
    if (['4781', '4782'].includes(prefix4)) {
      return {
        division: 'vestuario',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Comércio de vestuário e calçados'}).`,
      };
    }
    // Educação, escolas, universidades, cursos, livrarias e papelarias
    if (prefix2 === '85' || prefix4 === '4761') {
      return {
        division: 'educacao',
        confidence: 'alta',
        reason: `CNAE ${digits} (${cnaeDescription || 'Educação, livraria ou papelaria'}).`,
      };
    }
    // Lazer, cinemas, hotéis, streaming, cultura e esportes
    if (['5510', '5914', '6021', '9001', '9313', '9329'].includes(prefix4)) {
      return {
        division: 'lazer_entretenimento',
        confidence: 'media',
        reason: `CNAE ${digits} (${cnaeDescription || 'Lazer, entretenimento ou hospedagem'}).`,
      };
    }
    // Eletrônicos, varejo diverso, pet shop, serviços pessoais
    if (['4751', '4752', '4753', '6319', '4789', '9602'].includes(prefix4)) {
      return {
        division: 'outros_consumos',
        confidence: 'media',
        reason: `CNAE ${digits} (${cnaeDescription || 'Eletrônicos, serviços ou outros consumos'}).`,
      };
    }
  }

  if (desc) {
    if (/\bsupermercado|\bhipermercado|\bminimercado|\bmercearia|\bacougue|\bhortifrut|\balimenticios/.test(desc)) {
      return { division: 'supermercado_alimentacao', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\brestaurante|\blanchonete|\bpadaria|\bpanificadora|\bcafeteria|\brefeicoes/.test(desc)) {
      return { division: 'alimentacao_fora_casa', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\bfarmaceutic|\bdrogaria|\bfarmacia|\bmedicamento|\bsaude|\bhospital|\bclinica|\blaboratorio/.test(desc)) {
      return { division: 'farmacia_saude', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\bcombustivel|\bcombustiveis|\btransporte|\btaxi|\bestacionamento|\bveiculos/.test(desc)) {
      return { division: 'transporte_combustivel', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\benergia eletrica|\bagua|\besgoto|\bgas\b|\btelecom|\bprovedor|\bdomesticos|\bconstrucao/.test(desc)) {
      return { division: 'moradia_utilidades', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\bvestuario|\bcalcados|\broupas|\bconfeccoes/.test(desc)) {
      return { division: 'vestuario', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\bensino|\beducacao|\bescola|\blivraria|\bpapelaria|\bcurso/.test(desc)) {
      return { division: 'educacao', confidence: 'alta', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\bcinema|\bentretenimento|\bhotel|\bstreaming|\bespetaculo|\bparque|\bteatro/.test(desc)) {
      return { division: 'lazer_entretenimento', confidence: 'media', reason: `CNAE: ${cnaeDescription}` };
    }
    if (/\beletronico|\binformatica|\bpet|\bbarbearia|\bcabeleireiro|\blavanderia|\bservicos pessoais/.test(desc)) {
      return { division: 'outros_consumos', confidence: 'media', reason: `CNAE: ${cnaeDescription}` };
    }
  }

  return null;
}

// ============================================================================
// CLASSIFICAÇÃO LOCAL CONTEXTUAL DE ESTABELECIMENTOS (8 DIVISÕES)
// ============================================================================

const ESTABLISHMENT_DIVISION_RULES: Array<{
  division: EstablishmentDivisionId;
  confidence: SmartImportConfidence;
  patterns: RegExp[];
}> = [
  {
    division: 'supermercado_alimentacao',
    confidence: 'alta',
    patterns: [
      /\bsupermercado\b/,
      /\bhipermercado\b/,
      /\bminimercado\b/,
      /\bmercadinho\b/,
      /\bmercado\b/,
      /\batacadao\b/,
      /\batacarejo\b/,
      /\bassai\b/,
      /\bcarrefour\b/,
      /\bpao de acucar\b/,
      /\bextra\s+(?:hiper|mercado|super)/,
      /\bzaffari\b/,
      /\bsonda\b/,
      /\bguanabara\b/,
      /\bmundial\b/,
      /\bsam\s*s\s*club\b/,
      /\bmateus\s+super/,
      /\bbig\s+bompreco\b/,
      /\bhortifruti\b/,
      /\bsacolao\b/,
      /\bacougue\b/,
      /\bpeixaria\b/,
      /\bemporio\b/,
      /\bmercearia\b/,
      /\bquitanda\b/,
      /\boba\s+hortifruti\b/,
      /\bmuffato\b/,
      /\bangeloni\b/,
      /\bcondor\b/,
      /\bprezunic\b/,
      /\bverdemar\b/,
      /\bsupernosso\b/,
    ],
  },
  {
    division: 'farmacia_saude',
    confidence: 'alta',
    patterns: [
      /\bfarmacia\b/,
      /\bdrogaria\b/,
      /\bdrogasil\b/,
      /\bdroga\s+raia\b/,
      /\braia\b/,
      /\bpague\s+menos\b/,
      /\bpacheco\b/,
      /\bvenancio\b/,
      /\bpanvel\b/,
      /\bsao\s+paulo\s+drog/,
      /\bdrogarias?\s+sao\s+paulo\b/,
      /\bextrabom\s+farma\b/,
      /\bnissei\b/,
      /\baraujo\s+drog/,
      /\bdrogaria\s+araujo\b/,
      /\bunimed\b/,
      /\bamil\b/,
      /\bsulamerica\b/,
      /\bbradesco\s+saude\b/,
      /\bplano\s+de\s+saude\b/,
      /\bhospital\b/,
      /\bclinica\b/,
      /\blaboratorio\b/,
      /\bfleury\b/,
      /\bdasa\b/,
      /\blavoisier\b/,
      /\bdentista\b/,
      /\bodont/,
      /\botica\b/,
      /\bmedicamento/,
    ],
  },
  {
    division: 'transporte_combustivel',
    confidence: 'alta',
    patterns: [
      /\bposto\b/,
      /\bautoposto\b/,
      /\bauto\s+posto\b/,
      /\bcombustivel\b/,
      /\bcombustiveis\b/,
      /\bgasolina\b/,
      /\betanol\b/,
      /\bdiesel\b/,
      /\bshell\b/,
      /\bipiranga\b/,
      /\bpetrobras\b/,
      /\bbr\s+distribuidora\b/,
      /\bale\s+combust/,
      /\buber\b/,
      /\b99app\b/,
      /\b99pop\b/,
      /\b99\s+tecnologia\b/,
      /\bindrive\b/,
      /\bcabify\b/,
      /\btaxi\b/,
      /\bmetro\b/,
      /\bcptm\b/,
      /\bonibus\b/,
      /\bbilhete\s+unico\b/,
      /\briocard\b/,
      /\bpedagio\b/,
      /\bsem\s+parar\b/,
      /\bveloe\b/,
      /\bconectcar\b/,
      /\bestacionamento\b/,
      /\bestapar\b/,
      /\boficina\b/,
      /\bborracharia\b/,
      /\blava\s*jato\b/,
    ],
  },
  {
    division: 'moradia_utilidades',
    confidence: 'alta',
    patterns: [
      /\baluguel\b/,
      /\bcondominio\b/,
      /\biptu\b/,
      /\benergia\s+eletrica\b/,
      /\bconta\s+de\s+luz\b/,
      /\bconta\s+de\s+agua\b/,
      /\benel\b/,
      /\bcpfl\b/,
      /\bcemig\b/,
      /\blight\b/,
      /\bcelesc\b/,
      /\bcopel\b/,
      /\bequatorial\b/,
      /\bneoenergia\b/,
      /\bcoelba\b/,
      /\bsabesp\b/,
      /\bsanepar\b/,
      /\bcedae\b/,
      /\bcopasa\b/,
      /\bembasa\b/,
      /\bcomgas\b/,
      /\bultragaz\b/,
      /\bsupergasbras\b/,
      /\bconsigaz\b/,
      /\bgas\s+(?:encanado|natural|de\s+cozinha)\b/,
      /\bbotijao\b/,
      /\bvivo\s+fibra\b/,
      /\bclaro\s+(?:residencial|net|fibra)\b/,
      /\boi\s+fibra\b/,
      /\btim\s+live\b/,
      /\binternet\b/,
      /\bbanda\s+larga\b/,
      /\bleroy\s+merlin\b/,
      /\btelhanorte\b/,
      /\bc&c\b/,
      /\bmaterial\s+de\s+construcao\b/,
      /\bfinanciamento\s+imob/,
    ],
  },
  {
    division: 'alimentacao_fora_casa',
    confidence: 'alta',
    patterns: [
      /\brestaurante\b/,
      /\blanchonete\b/,
      /\bpadaria\b/,
      /\bpanificadora\b/,
      /\bconfeitaria\b/,
      /\bcafeteria\b/,
      /\bcoffee\b/,
      /\bstarbucks\b/,
      /\bifood\b/,
      /\bifd\b/,
      /\brappi\b/,
      /\buber\s*eats\b/,
      /\baiqfome\b/,
      /\bze\s+delivery\b/,
      /\bdelivery\b/,
      /\bpizzaria\b/,
      /\bhamburgueria\b/,
      /\bchurrascaria\b/,
      /\bsorveteria\b/,
      /\bacai\b/,
      /\bmcdonald/,
      /\bburger\s+king\b/,
      /\bsubway\b/,
      /\boutback\b/,
      /\bmadero\b/,
      /\bcocobambu\b/,
      /\bhabib/,
      /\bbobs\b/,
      /\bkfc\b/,
      /\bpopeyes\b/,
      /\bspoleto\b/,
      /\bgiraffas\b/,
      /\bchina\s+in\s+box\b/,
      /\bcacau\s+show\b/,
      /\bdoceria\b/,
      /\bpastelaria\b/,
      /\bbotequim\b/,
      /\bbar\s+e\s+restaurante\b/,
    ],
  },
  {
    division: 'vestuario',
    confidence: 'alta',
    patterns: [
      /\brenner\b/,
      /\briachuelo\b/,
      /\bc\s*e\s*a\b/,
      /\bcea\b/,
      /\bzara\b/,
      /\bhering\b/,
      /\bmarisa\b/,
      /\bpernambucanas\b/,
      /\bcentauro\b/,
      /\bnetshoes\b/,
      /\bdecathlon\b/,
      /\bcalcados?\b/,
      /\bsapataria\b/,
      /\broupas?\b/,
      /\bmoda\b/,
      /\bbutique\b/,
      /\bboutique\b/,
      /\btenis\b/,
      /\bshein\b/,
      /\bdafiti\b/,
      /\brenner\b/,
      /\byoucom\b/,
      /\bshoulder\b/,
      /\bfarm\s+rio\b/,
      /\breserva\b/,
      /\barezzo\b/,
      /\bschultz\b/,
      /\bmelissa\b/,
      /\bhavaianas\b/,
    ],
  },
  {
    division: 'educacao',
    confidence: 'alta',
    patterns: [
      /\bescola\b/,
      /\bcolegio\b/,
      /\bfaculdade\b/,
      /\buniversidade\b/,
      /\bcentro\s+universitario\b/,
      /\bmensalidade\s+escolar\b/,
      /\bcurso\b/,
      /\blivraria\b/,
      /\bpapelaria\b/,
      /\bkalunga\b/,
      /\bsaraiva\b/,
      /\bleitura\s+livraria\b/,
      /\bmaterial\s+escolar\b/,
      /\bidiom/,
      /\bingles\b/,
      /\bcultura\s+inglesa\b/,
      /\bwizard\b/,
      /\bcna\b/,
      /\balura\b/,
      /\budemy\b/,
      /\bcoursera\b/,
      /\bhotmart\b/,
      /\bgran\s+cursos\b/,
      /\bestrategia\s+concursos\b/,
      /\bfgv\b/,
      /\bpuc\b/,
      /\bmackenzie\b/,
      /\bestacio\b/,
      /\banhanguera\b/,
      /\bunip\b/,
    ],
  },
  {
    division: 'lazer_entretenimento',
    confidence: 'alta',
    patterns: [
      /\bnetflix\b/,
      /\bspotify\b/,
      /\bamazon\s+prime\b/,
      /\bdisney\b/,
      /\bhbo\b/,
      /\bmax\s+com\b/,
      /\bgloboplay\b/,
      /\byoutube\s+premium\b/,
      /\bcinema\b/,
      /\bcinemark\b/,
      /\bkinoplex\b/,
      /\buci\b/,
      /\bteatro\b/,
      /\bingresso\b/,
      /\bsympla\b/,
      /\bshow\b/,
      /\bhotel\b/,
      /\bpousada\b/,
      /\bairbnb\b/,
      /\bbooking\b/,
      /\bpassagem\s+aerea\b/,
      /\blatam\b/,
      /\bgol\s+linhas\b/,
      /\bazul\s+linhas\b/,
      /\bsteam\b/,
      /\bplaystation\b/,
      /\bxbox\b/,
      /\bnintendo\b/,
      /\bacademia\b/,
      /\bsmart\s+fit\b/,
      /\bwellhub\b/,
      /\bgympass\b/,
    ],
  },
  {
    division: 'outros_consumos',
    confidence: 'media',
    patterns: [
      /\bicloud\b/,
      /\bapple\s+com\s+bill\b/,
      /\bgoogle\s+one\b/,
      /\bchatgpt\b/,
      /\bkabum\b/,
      /\bmagalu\b/,
      /\bmagazine\s+luiza\b/,
      /\bcasas\s+bahia\b/,
      /\bfast\s+shop\b/,
      /\bmercado\s+livre\b/,
      /\bamazon\b/,
      /\bshopee\b/,
      /\bbarbearia\b/,
      /\bsalao\b/,
      /\blavanderia\b/,
      /\bpet\s+shop\b/,
      /\bpetz\b/,
      /\bcobasi\b/,
      /\bassinatura\b/,
    ],
  },
];

export interface LocalEstablishmentClassification {
  division: EstablishmentDivisionId;
  confidence: SmartImportConfidence;
  source: ClassificationSource;
  reason: string;
  matchedPreferenceId?: string;
}

export function classifyEstablishmentLocally(params: {
  text?: string;
  establishment?: string;
  cnpj?: string;
  cnaeCode?: string | number | null;
  cnaeDescription?: string | null;
  preferences?: EstablishmentPreferenceRecord[];
}): LocalEstablishmentClassification {
  // 1. Preferência aprendida do próprio usuário (máxima prioridade)
  const learned = matchUserEstablishmentPreference(
    {
      cnpj: params.cnpj,
      establishment: params.establishment,
      description: params.text,
    },
    params.preferences
  );
  if (learned && isValidEstablishmentDivisionId(learned.establishmentDivision)) {
    const resolvedLearnedDiv = resolveLegacyDivisionId(
      learned.establishmentDivision,
      `${learned.displayName} ${params.text || ''}`
    );
    const def = getDivisionDefinition(resolvedLearnedDiv);
    return {
      division: resolvedLearnedDiv,
      confidence: 'alta',
      source: 'user_learned',
      reason: `Classificação memorizada para "${learned.displayName}" (${def.label}).`,
      matchedPreferenceId: learned.id,
    };
  }

  // 2. CNAE oficial (caso já disponível via consulta BrasilAPI)
  if (params.cnaeCode || params.cnaeDescription) {
    const fromCnae = classifyCnaeToDivision(params.cnaeCode, params.cnaeDescription);
    if (fromCnae) {
      return {
        division: fromCnae.division,
        confidence: fromCnae.confidence,
        source: 'brasilapi_cnae',
        reason: fromCnae.reason,
      };
    }
  }

  // 3. Regras locais determinísticas pelo estabelecimento e/ou descrição bancária
  const combined = normalizeCatalogText(
    [params.establishment || '', params.text || ''].filter(Boolean).join(' ')
  );

  if (combined) {
    for (const rule of ESTABLISHMENT_DIVISION_RULES) {
      if (rule.patterns.some((re) => re.test(combined))) {
        const def = getDivisionDefinition(rule.division);
        return {
          division: rule.division,
          confidence: rule.confidence,
          source: 'local_rules',
          reason: `Identificado automaticamente como ${def.label} pelo padrão do estabelecimento.`,
        };
      }
    }
  }

  // 4. Sem confiança suficiente -> Não identificado
  return {
    division: 'nao_identificado',
    confidence: 'baixa',
    source: 'unclassified',
    reason: 'Estabelecimento não identificado automaticamente — confirme a categoria correta.',
  };
}

// ============================================================================
// CATEGORIZAÇÃO DE PRODUTOS (SEPARADA DA CATEGORIA DO ESTABELECIMENTO)
// ============================================================================

const PRODUCT_CATEGORY_RULES: Array<{
  division: EstablishmentDivisionId;
  productCategory: string;
  patterns: RegExp[];
}> = [
  // SUPERMERCADO E ALIMENTAÇÃO
  { division: 'supermercado_alimentacao', productCategory: 'Arroz', patterns: [/\barroz\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Feijão', patterns: [/\bfeijao\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Açúcar', patterns: [/\bacucar\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Café', patterns: [/\bcafe\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Leite', patterns: [/\bleite\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Óleo', patterns: [/\boleo\b/, /\bazeite\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Farinha', patterns: [/\bfarinha\b/, /\bfuba\b/, /\bpolvilho\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Macarrão', patterns: [/\bmacarrao\b/, /\bespaguete\b/, /\bpenne\b/, /\blasanha\b/, /\bmassa\b/] },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Carne bovina',
    patterns: [/\bcarne\s+bovina\b/, /\bpatinho\b/, /\balcatra\b/, /\bpicanha\b/, /\bcontrafile\b/, /\bacem\b/, /\bmusculo\b/, /\bcoxao\b/, /\bcostela\s+bovina\b/, /\bcarne\s+moida\b/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Carne de frango',
    patterns: [/\bfrango\b/, /\bpeito\s+de\s+frango\b/, /\bsassami\b/, /\bcoxa\s+e\s+sobrecoxa\b/, /\bsobrecoxa\b/, /\bgalinha\b/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Carne suína',
    patterns: [/\bsuin[ao]\b/, /\bbisteca\b/, /\blombo\b/, /\bpernil\b/, /\blinguica\b/, /\bbacon\b/, /\bporco\b/],
  },
  { division: 'supermercado_alimentacao', productCategory: 'Ovos', patterns: [/\bovos?\b/] },
  { division: 'supermercado_alimentacao', productCategory: 'Pão', patterns: [/\bpao\b/, /\bpaes\b/, /\bbisnaguinha\b/, /\btorrada\b/] },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Frutas',
    patterns: [/\bbanana\b/, /\bmaca\b/, /\blaranja\b/, /\buva\b/, /\bmamao\b/, /\bmelancia\b/, /\babacaxi\b/, /\bmorango\b/, /\blimao\b/, /\bmanga\b/, /\bpera\b/, /\babacate\b/, /\bfruta/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Verduras',
    patterns: [/\balface\b/, /\bcouve\b/, /\brucula\b/, /\bespinafre\b/, /\bagriao\b/, /\brepolho\b/, /\bcheiro\s+verde\b/, /\bsalsa\b/, /\bcoentro\b/, /\bverdura/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Legumes',
    patterns: [/\btomate\b/, /\bcebola\b/, /\bbatata\b/, /\bcenoura\b/, /\balho\b/, /\babobrinha\b/, /\bchuchu\b/, /\bbeterraba\b/, /\bpepino\b/, /\bpimentao\b/, /\bmandioca\b/, /\blegume/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Produtos de limpeza',
    patterns: [/\bdetergente\b/, /\bsabao\s+em\s+po\b/, /\blava\s+roupa\b/, /\bamaciante\b/, /\bdesinfetante\b/, /\bagua\s+sanitaria\b/, /\balvejante\b/, /\besponja\b/, /\bmultiuso\b/, /\blimpa\s+vidro\b/, /\bsaco\s+de\s+lixo\b/, /\bproduto.*limpeza\b/],
  },
  {
    division: 'supermercado_alimentacao',
    productCategory: 'Higiene pessoal',
    patterns: [/\bpapel\s+higienico\b/, /\bsabonete\b/, /\bshampoo\b/, /\bxampu\b/, /\bcondicionador\b/, /\bcreme\s+dental\b/, /\bpasta\s+de\s+dente\b/, /\bdesodorante\b/, /\babsorvente\b/, /\bfralda\b/, /\bescova\s+dental\b/],
  },

  // FARMÁCIA E SAÚDE
  {
    division: 'farmacia_saude',
    productCategory: 'Medicamentos',
    patterns: [/\bdipirona\b/, /\bparacetamol\b/, /\bibuprofeno\b/, /\bamoxicilina\b/, /\blosartana\b/, /\bomeprazol\b/, /\bcomprimido/, /\bcapsula/, /\bxarope\b/, /\bpomada\b/, /\bcolirio\b/, /\bmedicamento/, /\bremedio/, /\bantibiotico/, /\banalgesico/, /\bgenerico\b/, /\bmg\b/],
  },
  {
    division: 'farmacia_saude',
    productCategory: 'Produtos de saúde',
    patterns: [/\bvitamina\b/, /\bsuplemento\b/, /\bcurativo\b/, /\balcool\s+70\b/, /\bgaze\b/, /\bseringa\b/, /\btermometro\b/, /\bmascara\b/, /\bsoro\s+fisiologico\b/, /\bplano\s+de\s+saude\b/, /\bexame\b/, /\bconsulta\b/],
  },
  {
    division: 'farmacia_saude',
    productCategory: 'Produtos de cuidados pessoais',
    patterns: [/\bprotetor\s+solar\b/, /\bhidratante\b/, /\bdermocosmetico/, /\bcreme\s+facial\b/, /\blenco\s+umedecido\b/, /\bperfume\b/],
  },

  // TRANSPORTE E COMBUSTÍVEL
  { division: 'transporte_combustivel', productCategory: 'Gasolina', patterns: [/\bgasolina\b/] },
  { division: 'transporte_combustivel', productCategory: 'Etanol', patterns: [/\betanol\b/, /\balcool\s+combustivel\b/] },
  { division: 'transporte_combustivel', productCategory: 'Diesel', patterns: [/\bdiesel\b/] },
  {
    division: 'transporte_combustivel',
    productCategory: 'Transporte público',
    patterns: [/\bmetro\b/, /\bonibus\b/, /\btrem\b/, /\bbilhete\s+unico\b/, /\bpassagem\b/, /\btransporte\s+publico\b/],
  },
  {
    division: 'transporte_combustivel',
    productCategory: 'Aplicativos de transporte',
    patterns: [/\buber\b/, /\b99app\b/, /\b99pop\b/, /\bindrive\b/, /\bcabify\b/, /\bcorrida\b/],
  },

  // MORADIA E UTILIDADES
  { division: 'moradia_utilidades', productCategory: 'Energia elétrica', patterns: [/\benergia\b/, /\bconta\s+de\s+luz\b/, /\bkwh\b/, /\benel\b/, /\bcpfl\b/, /\bcemig\b/, /\blight\b/] },
  { division: 'moradia_utilidades', productCategory: 'Água', patterns: [/\bagua\b/, /\besgoto\b/, /\bsabesp\b/, /\bsanepar\b/, /\bcedae\b/, /\bcopasa\b/] },
  { division: 'moradia_utilidades', productCategory: 'Gás', patterns: [/\bgas\b/, /\bbotijao\b/, /\bcomgas\b/, /\bultragaz\b/] },
  { division: 'moradia_utilidades', productCategory: 'Internet', patterns: [/\binternet\b/, /\bfibra\b/, /\bbanda\s+larga\b/, /\bwi\s*fi\b/] },
  { division: 'moradia_utilidades', productCategory: 'Produtos domésticos', patterns: [/\blampada\b/, /\bpanela\b/, /\btoalha\b/, /\blencol\b/, /\bvassoura\b/, /\bbalde\b/, /\bdomestico/] },

  // VESTUÁRIO
  { division: 'vestuario', productCategory: 'Roupas', patterns: [/\bcamiseta\b/, /\bcamisa\b/, /\bcalca\b/, /\bvestido\b/, /\bbermuda\b/, /\bshorts?\b/, /\bcasaco\b/, /\bjaqueta\b/, /\bmoletom\b/, /\bblusa\b/, /\broupa/] },
  { division: 'vestuario', productCategory: 'Calçados', patterns: [/\btenis\b/, /\bsapato\b/, /\bsandalia\b/, /\bchinelo\b/, /\bbota\b/, /\bcalcado/] },
  { division: 'vestuario', productCategory: 'Acessórios', patterns: [/\bbolsa\b/, /\bmochila\b/, /\bcinto\b/, /\bcarteira\b/, /\boculos\b/, /\brelogio\b/, /\bbon[eé]\b/, /\bacessorio/] },

  // EDUCAÇÃO
  { division: 'educacao', productCategory: 'Material escolar', patterns: [/\bcaderno\b/, /\bcaneta\b/, /\blapis\b/, /\bmochila\s+escolar\b/, /\bpapel\s+a4\b/, /\bmaterial\s+escolar\b/, /\bpapelaria\b/] },
  { division: 'educacao', productCategory: 'Livros', patterns: [/\blivro/, /\bapostila\b/, /\bdidatico/] },
  { division: 'educacao', productCategory: 'Cursos', patterns: [/\bcurso\b/, /\bingles\b/, /\bidioma/, /\bworkshop\b/, /\bpos\s+graduacao\b/] },
  { division: 'educacao', productCategory: 'Mensalidades', patterns: [/\bmensalidade\b/, /\bmatricula\b/, /\bescola\b/, /\bfaculdade\b/, /\buniversidade\b/] },

  // ALIMENTAÇÃO FORA DE CASA
  { division: 'alimentacao_fora_casa', productCategory: 'Restaurantes', patterns: [/\brestaurante\b/, /\balmoco\b/, /\bjantar\b/, /\bself\s+service\b/, /\bprato\s+feito\b/, /\bchurrasc/] },
  { division: 'alimentacao_fora_casa', productCategory: 'Lanchonetes', patterns: [/\blanchonete\b/, /\blanche\b/, /\bhamburguer/, /\bsalgado\b/, /\bpastel\b/, /\bpizza\b/] },
  { division: 'alimentacao_fora_casa', productCategory: 'Padarias', patterns: [/\bpadaria\b/, /\bpanificadora\b/, /\bpao\s+frances\b/, /\bbolo\b/] },
  { division: 'alimentacao_fora_casa', productCategory: 'Cafeterias', patterns: [/\bcafeteria\b/, /\bexpresso\b/, /\bcappuccino\b/, /\bstarbucks\b/] },
  { division: 'alimentacao_fora_casa', productCategory: 'Delivery', patterns: [/\bifood\b/, /\brappi\b/, /\bdelivery\b/, /\bentrega\s+de\s+comida\b/] },

  // LAZER E ENTRETENIMENTO
  { division: 'lazer_entretenimento', productCategory: 'Entretenimento', patterns: [/\bcinema\b/, /\bteatro\b/, /\bparque\b/, /\bentretenimento\b/] },
  { division: 'lazer_entretenimento', productCategory: 'Eventos e ingressos', patterns: [/\bingresso\b/, /\bshow\b/, /\bfestival\b/, /\bevento\b/, /\bsympla\b/] },
  { division: 'lazer_entretenimento', productCategory: 'Assinaturas e streaming', patterns: [/\bnetflix\b/, /\bspotify\b/, /\bprime\b/, /\bdisney\b/, /\bgloboplay\b/, /\bstreaming\b/, /\bhbo\b/] },
  { division: 'lazer_entretenimento', productCategory: 'Viagens e hospedagem', patterns: [/\bhotel\b/, /\bpousada\b/, /\bairbnb\b/, /\bviagem\b/, /\bpassagem\s+aerea\b/] },
  { division: 'lazer_entretenimento', productCategory: 'Jogos e hobbies', patterns: [/\bjogo\b/, /\bgame\b/, /\bsteam\b/, /\bplaystation\b/, /\bxbox\b/, /\bnintendo\b/] },

  // OUTROS CONSUMOS
  { division: 'outros_consumos', productCategory: 'Produtos eletrônicos', patterns: [/\bcelular\b/, /\bsmartphone\b/, /\bnotebook\b/, /\bfone\b/, /\bcabo\s+usb\b/, /\bcarregador\b/, /\beletronico/, /\bmouse\b/, /\bteclado\b/] },
  { division: 'outros_consumos', productCategory: 'Pet shop', patterns: [/\bracao\b/, /\bpet\s*shop\b/, /\bpetz\b/, /\bcobasi\b/, /\bveterinari/] },
  { division: 'outros_consumos', productCategory: 'Serviços pessoais', patterns: [/\bservico/, /\bcorte\s+de\s+cabelo\b/, /\bbarbearia\b/, /\bsalao\b/, /\blavanderia\b/, /\bmanutencao\b/, /\bseguro\b/, /\bicloud\b/, /\bassinatura\b/] },
  { division: 'outros_consumos', productCategory: 'Compras diversas', patterns: [/\bpresente\b/, /\bcompra\b/, /\butensilio/] },
];

export function classifyProductCategory(
  productName: string,
  divisionHint?: EstablishmentDivisionId
): { division: EstablishmentDivisionId; productCategory: string } {
  const norm = normalizeCatalogText(productName);
  if (!norm) {
    const div = divisionHint || 'nao_identificado';
    const def = getDivisionDefinition(div);
    return {
      division: div,
      productCategory: def.productCategories[def.productCategories.length - 1] || 'Outros',
    };
  }

  // Primeiro prioriza regras pertencentes à divisão já conhecida (ex.: Higiene pessoal na farmácia vs supermercado)
  if (divisionHint && divisionHint !== 'nao_identificado') {
    for (const rule of PRODUCT_CATEGORY_RULES) {
      if (rule.division === divisionHint && rule.patterns.some((re) => re.test(norm))) {
        return { division: rule.division, productCategory: rule.productCategory };
      }
    }
    // Higiene pessoal em farmácia
    if (
      divisionHint === 'farmacia_saude' &&
      /\bsabonete\b|\bshampoo\b|\bdesodorante\b|\bcreme\s+dental\b|\babsorvente\b|\bfralda\b/.test(norm)
    ) {
      return { division: 'farmacia_saude', productCategory: 'Higiene pessoal' };
    }
  }

  for (const rule of PRODUCT_CATEGORY_RULES) {
    if (rule.patterns.some((re) => re.test(norm))) {
      return {
        division: divisionHint && divisionHint !== 'nao_identificado' ? divisionHint : rule.division,
        productCategory: rule.productCategory,
      };
    }
  }

  const fallbackDiv = divisionHint || 'supermercado_alimentacao';
  const def = getDivisionDefinition(fallbackDiv);
  return {
    division: fallbackDiv,
    productCategory: def.productCategories[def.productCategories.length - 1] || 'Outros',
  };
}

// ============================================================================
// NORMALIZADOR CANÔNICO DE PRODUTOS, DICIONÁRIO DE CUPONS BR E CHAVE ESTRITA
// ============================================================================

const MEASURE_WORD_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(\d+(?:[.,]\d+)?)\s*(?:litros?|lts?)\b/gi, '$1l'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:quilos?|kilos?|kgs?)\b/gi, '$1kg'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:gramas?|grs?)\b/gi, '$1g'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:mililitros?|mls?)\b/gi, '$1ml'],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:unidades?|unids?|unds?|un)\b/gi, '$1un'],
];

/**
 * Expansão determinística (custo zero) de abreviações típicas de cupons fiscais
 * e NFC-e brasileiras, preservando tipo/versão do produto.
 */
const FISCAL_COUPON_PHRASE_EXPANSIONS: Array<[RegExp, string]> = [
  [/\btetra\s*pak\b/g, ' '],
  [/\bzero\s+lac(?:tose)?\b/g, 'zero lactose'],
  [/\bsem\s+lac(?:tose)?\b/g, 'zero lactose'],
  [/\bs\s*\/\s*lac(?:tose)?\b/g, 'zero lactose'],
  [/\bz\s+lac\b/g, 'zero lactose'],
  [/\bext(?:ra)?\s+virg(?:em)?\b/g, 'extra virgem'],
  [/\bext(?:ra)?\s+fort(?:e)?\b/g, 'extra forte'],
  [/\btp\s*1\b|\btipo\s*1\b|\bt1\b/g, 'tipo 1'],
  [/\btp\s*2\b|\btipo\s*2\b|\bt2\b/g, 'tipo 2'],
  [/\bpap(?:el)?\s+hig(?:ienico)?\b/g, 'papel higienico'],
  [/\bcr(?:eme)?\s+dent(?:al)?\b/g, 'creme dental'],
  [/\bag(?:ua)?\s+min(?:eral)?\b/g, 'agua mineral'],
  [/\bag(?:ua)?\s+sanit(?:aria)?\b/g, 'agua sanitaria'],
  [/\bsab(?:ao)?\s+po\b/g, 'sabao po'],
  [/\bgas(?:olina)?\s+com(?:um)?\b/g, 'gasolina comum'],
  [/\bgas(?:olina)?\s+adit(?:ivada)?\b/g, 'gasolina aditivada'],
  [/\bpao\s+franc(?:es)?\b/g, 'pao frances'],
  [/\bcarne\s+bov(?:ina)?\b/g, 'carne bovina'],
  [/\bpeito\s+frg\b/g, 'peito frango'],
];

const FISCAL_COUPON_TOKEN_EXPANSIONS: Record<string, string> = {
  lte: 'leite',
  lt: 'leite',
  int: 'integral',
  integ: 'integral',
  desn: 'desnatado',
  desnat: 'desnatado',
  semidesn: 'semidesnatado',
  semi: 'semidesnatado',
  arr: 'arroz',
  parb: 'parboilizado',
  parboil: 'parboilizado',
  agulh: 'agulhinha',
  feij: 'feijao',
  fj: 'feijao',
  carioc: 'carioca',
  prt: 'preto',
  acuc: 'acucar',
  ref: 'refinado',
  crist: 'cristal',
  demer: 'demerara',
  caf: 'cafe',
  torr: 'torrado',
  moid: 'moido',
  ol: 'oleo',
  soj: 'soja',
  azt: 'azeite',
  azeit: 'azeite',
  far: 'farinha',
  trig: 'trigo',
  mac: 'macarrao',
  macar: 'macarrao',
  espag: 'espaguete',
  bov: 'bovina',
  frg: 'frango',
  frang: 'frango',
  suin: 'suina',
  ovs: 'ovos',
  sab: 'sabonete',
  sabon: 'sabonete',
  det: 'detergente',
  deterg: 'detergente',
  amac: 'amaciante',
  amaciant: 'amaciante',
  desod: 'desodorante',
  shamp: 'shampoo',
  condic: 'condicionador',
  mant: 'manteiga',
  manteig: 'manteiga',
  marg: 'margarina',
  margar: 'margarina',
  qjo: 'queijo',
  queij: 'queijo',
  muss: 'mussarela',
  muzz: 'mussarela',
  mussar: 'mussarela',
  pres: 'presunto',
  presunt: 'presunto',
  bisc: 'biscoito',
  refr: 'refrigerante',
  refrig: 'refrigerante',
  cerv: 'cerveja',
  dipir: 'dipirona',
  paracet: 'paracetamol',
  gasol: 'gasolina',
  etan: 'etanol',
};

const PRESERVED_PRODUCT_VARIANTS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\bzero\s+lactose\b/, label: 'Zero Lactose' },
  { regex: /\bsemidesnatado\b/, label: 'Semidesnatado' },
  { regex: /\bdesnatado\b/, label: 'Desnatado' },
  { regex: /\bintegral\b/, label: 'Integral' },
  { regex: /\bparboilizado\b/, label: 'Parboilizado' },
  { regex: /\bbranco\b/, label: 'Branco' },
  { regex: /\btipo\s+1\b/, label: 'Tipo 1' },
  { regex: /\btipo\s+2\b/, label: 'Tipo 2' },
  { regex: /\bcarioca\b/, label: 'Carioca' },
  { regex: /\bpreto\b/, label: 'Preto' },
  { regex: /\brefinado\b/, label: 'Refinado' },
  { regex: /\bcristal\b/, label: 'Cristal' },
  { regex: /\bdemerara\b/, label: 'Demerara' },
  { regex: /\bextra\s+virgem\b/, label: 'Extra Virgem' },
  { regex: /\bextra\s+forte\b/, label: 'Extra Forte' },
  { regex: /\btradicional\b/, label: 'Tradicional' },
  { regex: /\baditivada\b/, label: 'Aditivada' },
  { regex: /\bcomum\b/, label: 'Comum' },
  { regex: /\blight\b/, label: 'Light' },
  { regex: /\bdiet\b/, label: 'Diet' },
  { regex: /\bzero\b(?!\s+lactose)/, label: 'Zero' },
  { regex: /\borganic[oa]\b/, label: 'Orgânico' },
];

const CANONICAL_STOP_WORDS = new Set([
  'de',
  'da',
  'do',
  'das',
  'dos',
  'com',
  'para',
  'em',
  'no',
  'na',
  'c',
  'pct',
  'pacote',
  'cx',
  'caixa',
  'tp',
  'tetra',
  'pak',
  'tetrapak',
  'uht',
  'garrafa',
  'gfa',
  'gf',
  'pet',
  'lata',
  'vidro',
  'frasco',
  'pote',
  'emb',
  'embalagem',
  'sache',
  'bdj',
  'bandeja',
  'un',
  'und',
  'unidade',
]);

export interface NormalizedCanonicalProduct {
  canonicalProductKey: string;
  canonicalLabel: string;
  productVariant: string;
  normalizedSizeValue: number | null;
  normalizedSizeUnit: string;
  expandedText: string;
}

function normalizeMeasureBase(
  size: number | null | undefined,
  unit: string | undefined
): { value: number | null; unit: string } {
  if (!size || !Number.isFinite(size) || size <= 0) {
    return { value: null, unit: normalizeCatalogText(unit || '') };
  }
  const u = normalizeCatalogText(unit || '');
  if (u === 'kg' || u === 'quilo' || u === 'quilos' || u === 'kilo') {
    return { value: Math.round(size * 1000 * 100) / 100, unit: 'g' };
  }
  if (u === 'g' || u === 'gr' || u === 'grama' || u === 'gramas') {
    return { value: Math.round(size * 100) / 100, unit: 'g' };
  }
  if (u === 'l' || u === 'lt' || u === 'litro' || u === 'litros') {
    return { value: Math.round(size * 1000 * 100) / 100, unit: 'ml' };
  }
  if (u === 'ml' || u === 'mililitro' || u === 'mililitros') {
    return { value: Math.round(size * 100) / 100, unit: 'ml' };
  }
  return { value: Math.round(size * 100) / 100, unit: u || 'un' };
}

export function expandFiscalCouponText(rawName: string): string {
  let text = String(rawName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  for (const [re, repl] of MEASURE_WORD_REPLACEMENTS) {
    text = text.replace(re, repl);
  }
  for (const [re, repl] of FISCAL_COUPON_PHRASE_EXPANSIONS) {
    text = text.replace(re, repl);
  }

  // Expande abreviações isoladas sem alterar tokens de medida (ex.: 1l, 5kg)
  const tokens = text.split(/\s+/).map((tok) => {
    const clean = tok.replace(/[^a-z0-9.,]/g, '');
    if (!clean) return '';
    if (/^\d+(?:[.,]\d+)?(?:kg|g|l|ml|un|mg)$/.test(clean)) return clean;
    if (clean === 'lt' && /\d/.test(tok)) return clean;
    return FISCAL_COUPON_TOKEN_EXPANSIONS[clean] || clean;
  });

  return tokens.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

export function extractProductVariant(expandedText: string): string {
  const found: string[] = [];
  for (const entry of PRESERVED_PRODUCT_VARIANTS) {
    if (entry.regex.test(expandedText) && !found.includes(entry.label)) {
      found.push(entry.label);
    }
  }
  return found.slice(0, 3).join(' · ');
}

/**
 * Padroniza descrições equivalentes de um mesmo produto para agrupamento visual no catálogo,
 * expandindo abreviações de cupons fiscais e preservando tipo/versão (ex.: Integral vs. Desnatado).
 * Ex.: "LEITE INTEGRAL 1L", "LEITE UHT INTEGRAL 1 LITRO" e "LTE INT TETRA PAK 1L" ->
 * mesma `canonicalProductKey` ("leite_integral") e mesma medida normalizada (`1000 ml`).
 */
export function normalizeCanonicalProduct(
  rawName: string,
  packageSize?: number | null,
  packageUnit?: string
): NormalizedCanonicalProduct {
  const expandedText = expandFiscalCouponText(rawName);
  let extractedSize = packageSize ?? null;
  let extractedUnit = packageUnit || '';

  const inlineMeasure = expandedText.match(/\b(\d+(?:[.,]\d+)?)(kg|g|l|ml|un)\b/i);
  if (inlineMeasure) {
    if (!extractedSize) {
      const parsed = Number(inlineMeasure[1].replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) {
        extractedSize = parsed;
      }
    }
    if (!extractedUnit) {
      extractedUnit = inlineMeasure[2].toLowerCase();
    }
  }

  const productVariant = extractProductVariant(expandedText);

  // Remove tokens de medida e ruído de embalagem (tetra pak, uht, tp, pct) preservando núcleo + versão
  const coreWords = expandedText
    .replace(/\b\d+(?:[.,]\d+)?(?:kg|g|l|ml|un|mg|cm|mm)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !CANONICAL_STOP_WORDS.has(w) && !/^\d+$/.test(w));

  const [head, ...rest] = coreWords;
  const uniqueRest = Array.from(new Set(rest)).sort();
  const canonicalTokens = head ? [head, ...uniqueRest] : [];

  const canonicalProductKey =
    canonicalTokens.join('_').slice(0, 80) ||
    normalizeCatalogText(rawName).replace(/\s+/g, '_').slice(0, 80) ||
    'produto';

  const canonicalLabel =
    canonicalTokens.map((tok) => tok.charAt(0).toUpperCase() + tok.slice(1)).join(' ') ||
    rawName.trim().slice(0, 80);

  const normMeasure = normalizeMeasureBase(extractedSize, extractedUnit);

  return {
    canonicalProductKey,
    canonicalLabel,
    productVariant,
    normalizedSizeValue: normMeasure.value,
    normalizedSizeUnit: normMeasure.unit,
    expandedText,
  };
}

export function normalizeRawProductPattern(rawName: string): string {
  return normalizeCatalogText(rawName)
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|g|l|lt|ml|un|und)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function buildProductStandardizationId(rawPattern: string): string {
  const norm = normalizeRawProductPattern(rawPattern) || 'produto';
  const slug = norm
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  let hash = 5381;
  for (let i = 0; i < norm.length; i++) {
    hash = ((hash << 5) + hash + norm.charCodeAt(i)) >>> 0;
  }
  return `pstd_${slug || 'item'}_${hash.toString(36)}`;
}

export function matchUserProductStandardization(
  rawName: string,
  standardizations: ProductStandardizationRecord[] = []
): ProductStandardizationRecord | null {
  if (!rawName || !standardizations || standardizations.length === 0) return null;
  const fullNorm = normalizeCatalogText(rawName);
  const patternNorm = normalizeRawProductPattern(rawName);
  const canonical = normalizeCanonicalProduct(rawName);

  // 1. Match exato pelo texto normalizado do cupom
  const exactFull = standardizations.find(
    (s) => normalizeCatalogText(s.rawSample) === fullNorm
  );
  if (exactFull) return exactFull;

  // 2. Match pelo padrão sem medida (permite reconhecer mesma descrição abreviada)
  if (patternNorm.length >= 3) {
    const exactPattern = standardizations.find(
      (s) => normalizeRawProductPattern(s.rawPattern) === patternNorm
    );
    if (exactPattern) return exactPattern;
  }

  // 3. Match pela chave canônica se confirmada pelo usuário
  const byCanonical = standardizations.find(
    (s) =>
      (s.source === 'user_alias' || s.confirmedByUser === true) &&
      s.canonicalProductKey === canonical.canonicalProductKey
  );
  return byCanonical || null;
}

export interface LocalProductStandardizationResult {
  originalReceiptName: string;
  standardizedName: string;
  canonicalProductKey: string;
  canonicalLabel: string;
  brand: string;
  productVariant: string;
  productCategory: string;
  division: EstablishmentDivisionId;
  packageSize: number | null;
  packageUnit: string;
  source: ProductStandardizationSource;
  isAmbiguous: boolean;
  matchedStandardizationId?: string;
}

/**
 * Padronização em camadas (custo zero):
 * 1) Histórico padronizado confirmado pelo próprio usuário
 * 2) Dicionário local de abreviações fiscais brasileiras + extrator de variante/embalagem
 * Marca `isAmbiguous = true` apenas quando a descrição é curta/abreviada demais ou não
 * reconhecida nas categorias conhecidas, habilitando revisão seletiva por IA em lote.
 */
export function standardizeProductLocally(
  params: {
    rawName: string;
    brand?: string;
    packageSize?: number | null;
    packageUnit?: string;
    unit?: string;
    divisionHint?: EstablishmentDivisionId;
  },
  userStandardizations: ProductStandardizationRecord[] = []
): LocalProductStandardizationResult {
  const originalReceiptName = String(params.rawName || '').trim();
  const norm = normalizeCanonicalProduct(
    originalReceiptName,
    params.packageSize,
    params.packageUnit
  );

  const learned = matchUserProductStandardization(originalReceiptName, userStandardizations);
  if (learned) {
    const resolvedDiv = learned.establishmentDivision
      ? resolveLegacyDivisionId(learned.establishmentDivision, learned.standardizedName)
      : params.divisionHint || 'supermercado_alimentacao';
    const learnedNorm = normalizeCanonicalProduct(
      learned.standardizedName,
      params.packageSize ?? learned.packageSize,
      params.packageUnit || learned.packageUnit
    );
    const cat = learned.productCategory
      ? { division: resolvedDiv, productCategory: learned.productCategory }
      : classifyProductCategory(learned.standardizedName, resolvedDiv);

    return {
      originalReceiptName,
      standardizedName: learned.standardizedName,
      canonicalProductKey: learned.canonicalProductKey || learnedNorm.canonicalProductKey,
      canonicalLabel: learned.standardizedName,
      brand: (params.brand || '').trim() || learned.brand || '',
      productVariant: learned.productVariant || learnedNorm.productVariant || norm.productVariant,
      productCategory: cat.productCategory,
      division: cat.division,
      packageSize: params.packageSize ?? learned.packageSize ?? null,
      packageUnit: params.packageUnit || learned.packageUnit || '',
      source: 'user_learned',
      isAmbiguous: false,
      matchedStandardizationId: learned.id,
    };
  }

  const catInfo = classifyProductCategory(norm.expandedText || originalReceiptName, params.divisionHint);
  const rawTokens = normalizeCatalogText(originalReceiptName).split(/\s+/).filter(Boolean);
  const hasUnresolvedShortTokens = rawTokens.some(
    (t) => t.length <= 3 && !/^\d+$/.test(t) && !CANONICAL_STOP_WORDS.has(t) && !FISCAL_COUPON_TOKEN_EXPANSIONS[t]
  );
  const isFallbackCategory =
    catInfo.productCategory === 'Outros' ||
    catInfo.productCategory === 'Outros produtos de supermercado' ||
    catInfo.productCategory === 'Não classificado';
  const hasNumbersCodeNoise = /\b[a-z]{1,2}\d{3,}\b|\b\d{5,}\b/i.test(originalReceiptName);
  const isAmbiguous =
    originalReceiptName.length >= 3 &&
    ((isFallbackCategory && hasUnresolvedShortTokens) || hasNumbersCodeNoise);

  // Monta nome padronizado limpo preservando medida legível quando presente
  const measureSuffix =
    params.packageSize && params.packageUnit
      ? ` ${String(params.packageSize).replace('.', ',')} ${params.packageUnit}`
      : norm.normalizedSizeValue && norm.normalizedSizeUnit
        ? norm.normalizedSizeUnit === 'g' && norm.normalizedSizeValue >= 1000
          ? ` ${String(norm.normalizedSizeValue / 1000).replace('.', ',')} kg`
          : norm.normalizedSizeUnit === 'ml' && norm.normalizedSizeValue >= 1000
            ? ` ${String(norm.normalizedSizeValue / 1000).replace('.', ',')} L`
            : ` ${norm.normalizedSizeValue} ${norm.normalizedSizeUnit}`
        : '';

  const standardizedName =
    norm.expandedText !== normalizeCatalogText(originalReceiptName)
      ? `${norm.canonicalLabel}${measureSuffix}`.trim().slice(0, 140)
      : originalReceiptName.slice(0, 140);

  return {
    originalReceiptName,
    standardizedName: standardizedName || originalReceiptName,
    canonicalProductKey: norm.canonicalProductKey,
    canonicalLabel: norm.canonicalLabel,
    brand: (params.brand || '').trim(),
    productVariant: norm.productVariant,
    productCategory: catInfo.productCategory,
    division: catInfo.division,
    packageSize: params.packageSize ?? null,
    packageUnit: params.packageUnit || '',
    source: norm.expandedText !== normalizeCatalogText(originalReceiptName) ? 'local_rules' : 'original',
    isAmbiguous,
  };
}

/**
 * Chave ESTRITA de comparabilidade de preço:
 * Só permite comparar variação de preço entre registros com:
 * - Mesmo produto canônico
 * - Mesma versão/tipo (ex.: Integral !== Desnatado)
 * - Mesma marca normalizada (ou ambos sem marca informada)
 * - Mesmo tamanho e unidade de embalagem normalizados (ex.: 1L === 1000ml, mas 1L !== 2L)
 */
export function buildStrictPriceComparisonKey(params: {
  name: string;
  canonicalProductKey?: string;
  productVariant?: string;
  brand?: string;
  packageSize?: number | null;
  packageUnit?: string;
  unit?: string;
}): string {
  const canonical = normalizeCanonicalProduct(params.name, params.packageSize, params.packageUnit);
  const keyBase = params.canonicalProductKey || canonical.canonicalProductKey;
  const variantPart =
    normalizeCatalogText(params.productVariant || canonical.productVariant || '') || 'padrao';
  const normBrand = normalizeCatalogText(params.brand || '') || 'sem_marca';
  const sizePart =
    canonical.normalizedSizeValue !== null
      ? `${canonical.normalizedSizeValue}${canonical.normalizedSizeUnit}`
      : `u_${normalizeCatalogText(params.unit || 'un') || 'un'}`;
  return `${keyBase}||${variantPart}||${normBrand}||${sizePart}`;
}

export function areProductsStrictlyPriceComparable(
  a: {
    name: string;
    canonicalProductKey?: string;
    productVariant?: string;
    brand?: string;
    packageSize?: number | null;
    packageUnit?: string;
    unit?: string;
  },
  b: {
    name: string;
    canonicalProductKey?: string;
    productVariant?: string;
    brand?: string;
    packageSize?: number | null;
    packageUnit?: string;
    unit?: string;
  }
): boolean {
  return buildStrictPriceComparisonKey(a) === buildStrictPriceComparisonKey(b);
}

// ============================================================================
// RETROCOMPATIBILIDADE PARA ITENS EXISTENTES (AUTO-MAPEAMENTO NAS 9 DIVISÕES)
// ============================================================================

export function mapSmartCategoryToEstablishmentDivision(
  category: ExpenseSmartCategory | string | undefined,
  textHint?: string
): EstablishmentDivisionId {
  // Primeiro verifica se o texto identifica explicitamente supermercado vs alimentação fora de casa
  if (textHint) {
    const local = classifyEstablishmentLocally({ text: textHint });
    if (local.division !== 'nao_identificado') {
      return local.division;
    }
  }

  const norm = normalizeCatalogText(String(category || ''));
  if (!norm) return 'nao_identificado';
  if (norm.includes('supermercado') || norm.includes('hipermercado') || norm.includes('atacad')) {
    return 'supermercado_alimentacao';
  }
  if (norm.includes('fora de casa') || norm.includes('restaur') || norm.includes('delivery') || norm.includes('padaria')) {
    return 'alimentacao_fora_casa';
  }
  if (norm.includes('aliment') || norm.includes('bebid') || norm.includes('materia prima') || norm.includes('insum')) {
    return 'supermercado_alimentacao';
  }
  if (norm.includes('farmac') || norm.includes('saud') || norm.includes('medic') || norm.includes('cuidados pessoais')) {
    return 'farmacia_saude';
  }
  if (norm.includes('transp') || norm.includes('combust') || norm.includes('logist')) {
    return 'transporte_combustivel';
  }
  if (norm.includes('morad') || norm.includes('habit') || norm.includes('utilid') || norm.includes('infraestrut') || norm.includes('aluguel') || norm.includes('artigos de resid') || norm.includes('contas e servic')) {
    return 'moradia_utilidades';
  }
  if (norm.includes('vestuar') || norm.includes('roupa') || norm.includes('calcad')) {
    return 'vestuario';
  }
  if (norm.includes('educac') || norm.includes('estud') || norm.includes('curso')) {
    return 'educacao';
  }
  if (norm.includes('lazer') || norm.includes('entreten') || norm.includes('viag') || norm.includes('streaming')) {
    return 'lazer_entretenimento';
  }
  if (norm.includes('assinat')) {
    return resolveLegacyDivisionId('lazer_outros', textHint || category || '');
  }
  if (norm.includes('comunic') || norm.includes('servic') || norm.includes('despesas pessoais') || norm.includes('operacion') || norm.includes('compras') || norm.includes('outros')) {
    return 'outros_consumos';
  }
  return 'nao_identificado';
}

export function resolveBasketItemDivision(item: BasketItem): EstablishmentDivisionId {
  if (item.establishmentDivision && isValidEstablishmentDivisionId(item.establishmentDivision)) {
    return resolveLegacyDivisionId(
      item.establishmentDivision,
      `${item.name} ${item.supplierName || ''} ${item.productCategory || ''} ${item.subcategory || ''}`
    );
  }

  // Tenta identificar pelo estabelecimento ou nome do item primeiro
  const local = classifyEstablishmentLocally({
    establishment: item.supplierName,
    text: `${item.name} ${item.subcategory || ''}`,
    cnpj: item.establishmentCnpj,
  });
  if (local.division !== 'nao_identificado') {
    return local.division;
  }

  // Tenta identificar pela categoria do produto (ex.: Arroz, Leite, Gasolina, Medicamentos)
  const normName = normalizeCatalogText(item.name);
  for (const rule of PRODUCT_CATEGORY_RULES) {
    if (rule.patterns.some((re) => re.test(normName))) {
      return rule.division;
    }
  }

  // Fallback seguro pelo grupo IBGE / subcategoria legada
  const bySub = mapSmartCategoryToEstablishmentDivision(item.subcategory, item.name);
  if (bySub !== 'nao_identificado') return bySub;
  return mapSmartCategoryToEstablishmentDivision(item.group, item.name);
}

export function resolveBasketItemDetailLevel(item: BasketItem): BasketDetailLevel {
  if (item.detailLevel === 'detailed_product' || item.detailLevel === 'general_purchase') {
    return item.detailLevel;
  }
  const normUnit = normalizeCatalogText(item.unit);
  const normName = normalizeCatalogText(item.name);
  if (
    normUnit === 'lancamento' ||
    normName.includes('nao detalhada') ||
    normName.includes('nao detalhado')
  ) {
    return 'general_purchase';
  }
  return 'detailed_product';
}

export function resolveBasketItemProductCategory(
  item: BasketItem,
  resolvedDivision?: EstablishmentDivisionId
): string {
  if (item.productCategory && item.productCategory.trim()) {
    return item.productCategory.trim();
  }
  const div = resolvedDivision ?? resolveBasketItemDivision(item);
  if (resolveBasketItemDetailLevel(item) === 'general_purchase') {
    return 'Compra geral não detalhada';
  }
  return classifyProductCategory(item.name, div).productCategory;
}

export function buildGeneralPurchaseDisplayName(
  division: EstablishmentDivisionId,
  establishment?: string
): string {
  const def = getDivisionDefinition(division);
  const est = String(establishment || '').trim();
  if (!est) return def.generalPurchaseTitle;
  return `${def.generalPurchaseTitle} · ${est}`.slice(0, 180);
}
