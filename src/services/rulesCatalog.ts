/**
 * IPCA-Minha Casa — Catálogo Declarativo e Modular de Regras (100% Code-First)
 *
 * Centraliza regras editáveis de classificação de despesas, marcas do varejo brasileiro
 * e heurísticas de pagamento sem misturar tabelas de dados com o motor de execução.
 * Permite expansão contínua sem modificar o núcleo do sistema e sem IA generativa.
 */
import type {
  EstablishmentDivisionId,
  ExpenseSmartCategory,
  SmartImportConfidence,
} from '../types/index.js';
import { normalizeCatalogText } from './basketCatalog.js';

export interface ModularExpenseCategoryRule {
  id: string;
  priority: number;
  category: ExpenseSmartCategory;
  division: EstablishmentDivisionId;
  confidence: SmartImportConfidence;
  reason: string;
  patterns: readonly RegExp[];
}

/**
 * Tabela modular de regras de classificação de despesas e estabelecimentos por prioridade.
 * Novas redes comerciais, concessionárias e padrões podem ser adicionados aqui diretamente.
 */
export const EXPENSE_CATEGORY_RULE_TABLE: readonly ModularExpenseCategoryRule[] = [
  {
    id: 'supermercado_redes',
    priority: 100,
    category: 'Supermercado',
    division: 'supermercado_alimentacao',
    confidence: 'alta',
    reason: 'Regra modular: supermercado, atacarejo, hortifruti ou açougue identificado.',
    patterns: [
      /\b(supermercado|hipermercado|minimercado|mercadinho|mercado|atacadao|atacarejo|assai|carrefour|pao de acucar|extra\s+(?:hiper|super|mercado)|zaffari|sonda|guanabara|mundial|sam\s*s\s*club|mateus|bompreco|hortifruti|sacolao|acougue|peixaria|emporio|mercearia|quitanda|muffato|angeloni|condor|prezunic|verdemar|supernosso|tenda\s+atacado|fort\s+atacadista|makro|dia\s+supermercado|savegnago|bistek|giassi|kochs?|koch\s+super|angeloni|nacional\s+super|coop\s+super)\b/,
    ],
  },
  {
    id: 'farmacia_saude',
    priority: 95,
    category: 'Saúde',
    division: 'farmacia_saude',
    confidence: 'alta',
    reason: 'Regra modular: farmácia, drogaria, plano de saúde, clínica ou exame.',
    patterns: [
      /\b(farmacia|drogaria|drogasil|droga\s*raia|raia\s+drogasil|pague\s+menos|pacheco|venancio|panvel|drogarias?\s+sao\s+paulo|nissei|drogaria\s+araujo|ultrafarma|drogaria\s+iguatemi|unimed|amil|sulamerica|bradesco\s+saude|hapvida|notredame|intermedica|prevent\s+senior|plano\s+de\s+saude|hospital|clinica|laboratorio|fleury|dasa|lavoisier|sabin|delboni|a\+\s+medicina|dentista|odonto|otica|medicamento|consulta\s+medica|psicolog|fisioterap)\b/,
    ],
  },
  {
    id: 'alimentacao_fora_casa',
    priority: 90,
    category: 'Alimentação',
    division: 'alimentacao_fora_casa',
    confidence: 'alta',
    reason: 'Regra modular: restaurante, padaria, cafeteria, lanchonete ou aplicativo de delivery.',
    patterns: [
      /\b(restaurante|lanchonete|padaria|panificadora|confeitaria|cafeteria|starbucks|ifood|ifd\b|rappi|uber\s*eats|aiqfome|ze\s+delivery|delivery|pizzaria|hamburgueria|churrascaria|sorveteria|acai|mcdonald|burger\s+king|subway|outback|madero|coco\s*bambu|habib|bobs|kfc|popeyes|spoleto|giraffas|china\s+in\s+box|cacau\s+show|kopenhagen|doceria|pastelaria|botequim|bistro|esfiharia|sushi|temakeria|cantina|refeitorio)\b/,
    ],
  },
  {
    id: 'transporte_combustivel',
    priority: 88,
    category: 'Transporte',
    division: 'transporte_combustivel',
    confidence: 'alta',
    reason: 'Regra modular: posto de combustível, mobilidade por aplicativo, transporte público ou pedágio.',
    patterns: [
      /\b(posto|autoposto|auto\s+posto|combustivel|combustiveis|gasolina|etanol|diesel|shell|ipiranga|petrobras|br\s+distribuidora|ale\s+combust|raizen|uber|99app|99pop|99\s+tecnologia|indrive|cabify|taxi|metro|cptm|onibus|bilhete\s+unico|riocard|pedagio|sem\s+parar|veloe|conectcar|taggy|zul\s+digital|estacionamento|estapar|oficina|borracharia|lava\s*jato|auto\s+pecas|ipva|detran|licenciamento)\b/,
    ],
  },
  {
    id: 'moradia_utilidades',
    priority: 85,
    category: 'Moradia',
    division: 'moradia_utilidades',
    confidence: 'alta',
    reason: 'Regra modular: aluguel, condomínio, energia elétrica, água, gás ou internet residencial.',
    patterns: [
      /\b(aluguel|locacao\s+imovel|quintoandar|imobiliaria|condominio|iptu|energia\s+eletrica|conta\s+de\s+luz|conta\s+de\s+agua|enel|cpfl|cemig|light|celesc|copel|equatorial|neoenergia|coelba|elektro|energisa|sabesp|sanepar|cedae|copasa|embasa|corsan|compesa|comgas|naturgy|ultragaz|supergasbras|consigaz|liquigas|nacional\s+gas|gas\s+(?:encanado|natural|de\s+cozinha)|botijao|vivo\s+fibra|claro\s+(?:residencial|net|fibra)|oi\s+fibra|tim\s+live|internet|banda\s+larga|leroy\s+merlin|telhanorte|ferreira\s+costa|obr?\s*max|financiamento\s+imob|caixa\s+habitacao)\b/,
    ],
  },
  {
    id: 'educacao',
    priority: 82,
    category: 'Educação',
    division: 'educacao',
    confidence: 'alta',
    reason: 'Regra modular: escola, faculdade, curso, idiomas ou livraria/papelaria.',
    patterns: [
      /\b(escola|colegio|creche|bercario|faculdade|universidade|centro\s+universitario|mensalidade\s+escolar|curso|livraria|papelaria|kalunga|saraiva|livraria\s+cultura|leitura\s+livraria|material\s+escolar|idiomas?|ingles|cultura\s+inglesa|wizard|cna|fisk|ccaa|alura|udemy|coursera|hotmart|kiwify|gran\s+cursos|estrategia\s+concursos|fgv|puc|mackenzie|estacio|anhanguera|unip|uninter|descomplica)\b/,
    ],
  },
  {
    id: 'vestuario_moda',
    priority: 80,
    category: 'Compras',
    division: 'vestuario',
    confidence: 'alta',
    reason: 'Regra modular: loja de roupas, calçados, moda ou artigos esportivos.',
    patterns: [
      /\b(renner|riachuelo|c\s*e\s*a|cea\b|zara|hering|marisa|pernambucanas|centauro|netshoes|decathlon|calcados?|sapataria|roupas?|moda|butique|boutique|tenis|shein|dafiti|youcom|shoulder|farm\s+rio|reserva|arezzo|schutz|melissa|havaianas|levis|adidas|nike|puma|torra\s+torra|besni|caedu)\b/,
    ],
  },
  {
    id: 'lazer_streaming_viagens',
    priority: 78,
    category: 'Lazer',
    division: 'lazer_entretenimento',
    confidence: 'alta',
    reason: 'Regra modular: streaming, cinema, ingressos, jogos, hotelaria ou viagens.',
    patterns: [
      /\b(netflix|spotify|amazon\s+prime|prime\s+video|disney\s*\+?|disneyplus|hbo|max\s+com|globoplay|youtube\s+premium|deezer|apple\s+tv|cinema|cinemark|kinoplex|uci\s+cinemas?|teatro|ingresso|sympla|eventim|ticketmaster|show|hotel|pousada|airbnb|booking|decolar|cvc|passagem\s+aerea|latam|gol\s+linhas|azul\s+linhas|steam|playstation|xbox|nintendo|parque|clube|academia|smart\s*fit|bluefit|wellhub|gympass|totalpass)\b/,
    ],
  },
  {
    id: 'contas_servicos_telecom',
    priority: 72,
    category: 'Contas e serviços',
    division: 'outros_consumos',
    confidence: 'media',
    reason: 'Regra modular: telefonia, assinatura de software, seguro, pet shop ou serviço pessoal.',
    patterns: [
      /\b(vivo\s+movel|claro\s+movel|tim\s+celular|oi\s+movel|recarga\s+celular|seguro\s+(?:auto|vida|residencial)|porto\s+seguro|azul\s+seguros|tokio\s+marine|petz|cobasi|petlove|veterinari|barbearia|salao\s+de\s+beleza|lavanderia|google\s+one|icloud|microsoft\s*365|adobe|dropbox|cartorio|correios)\b/,
    ],
  },
  {
    id: 'compras_ecommerce_varejo',
    priority: 70,
    category: 'Compras',
    division: 'outros_consumos',
    confidence: 'media',
    reason: 'Regra modular: varejo geral, marketplace ou eletrônicos.',
    patterns: [
      /\b(mercado\s+livre|mercadolivre|mercadopago|amazon\b|shopee|magalu|magazine\s+luiza|casas\s+bahia|ponto\s+frio|americanas|kabum|pichau|terabyte|fast\s+shop|kalunga|madeiramadeira|tok\s*stok|etna|havan|aliexpress|elo7|polishop|boticario|natura|sephora)\b/,
    ],
  },
  {
    id: 'investimentos_aplicacoes',
    priority: 65,
    category: 'Investimentos',
    division: 'outros_consumos',
    confidence: 'alta',
    reason: 'Regra modular: aplicação financeira, corretora, tesouro direto, CDB ou previdência.',
    patterns: [
      /\b(tesouro\s+direto|aplicacao\s+financeira|resgate\s+cdb|cdb\b|lci\b|lca\b|xp\s+investimentos|rico\s+corretora|clear\s+corretora|nuinvest|btg\s+pactual|avenue|previdencia|poupanca|fundo\s+di|rdb\b|caixinha)\b/,
    ],
  },
];

/**
 * Catálogo declarativo de marcas comuns em cupons fiscais brasileiros (supermercado, farmácia e higiene).
 * Usado para extração determinística de marca quando a nota/cupom traz a marca dentro do nome do item.
 */
export const BRAZILIAN_RETAIL_BRANDS_TABLE: readonly string[] = [
  'Camil',
  'Tio João',
  'Kicaldo',
  'Prato Fino',
  'Urbano',
  'Broto Legal',
  'Namorado',
  'Italac',
  'Piracanjuba',
  'Nestlé',
  'Ninho',
  'Parmalat',
  'Elegê',
  'Tirol',
  'Itambé',
  'Vigor',
  'Danone',
  'Activia',
  'Batavo',
  'Jussara',
  'Pilão',
  'Melitta',
  '3 Corações',
  'Três Corações',
  'Caboclo',
  'Pelé',
  'Baggio',
  'Orfeu',
  'União',
  'Caravelas',
  'Da Barra',
  'Guarani',
  'Native',
  'Liza',
  'Soya',
  'Concordia',
  'Gallo',
  'Andorinha',
  'Borges',
  'Carbonell',
  'Dona Benta',
  'Renata',
  'Barilla',
  'Adria',
  'Galo',
  'Vitarella',
  'Piraquê',
  'Bauducco',
  'Pullman',
  'Wickbold',
  'Seven Boys',
  'Visconti',
  'Sadia',
  'Perdigão',
  'Seara',
  'Friboi',
  'Aurora',
  'Swift',
  'Mantiqueira',
  'Katayama',
  'Qualy',
  'Doriana',
  'Becel',
  'Aviação',
  'President',
  'Catupiry',
  'Polenghi',
  'Tirolez',
  'Heinz',
  'Hellmanns',
  'Fugini',
  'Quero',
  'Elefante',
  'Knorr',
  'Maggi',
  'Sazón',
  'Coca-Cola',
  'Guaraná Antarctica',
  'Pepsi',
  'Fanta',
  'Sprite',
  'Del Valle',
  'Maguary',
  'Heineken',
  'Brahma',
  'Skol',
  'Amstel',
  'Spaten',
  'Stella Artois',
  'Omo',
  'Ariel',
  'Brilhante',
  'Tixan',
  'Ypê',
  'Limpol',
  'Minuano',
  'Veja',
  'Qboa',
  'Candura',
  'Vanish',
  'Comfort',
  'Downy',
  'Bombril',
  'Scotch-Brite',
  'Neve',
  'Personal',
  'Dualette',
  'Dove',
  'Lux',
  'Protex',
  'Rexona',
  'Nivea',
  'Colgate',
  'Oral-B',
  'Sorriso',
  'Sensodyne',
  'Close-Up',
  'Pantene',
  'Seda',
  'Elseve',
  'Head & Shoulders',
  'Clear',
  'Johnsons',
  'Pampers',
  'Huggies',
  'Medley',
  'Neo Química',
  'EMS',
  'Eurofarma',
  'Aché',
  'Bayer',
  'Sanofi',
  'Novalgina',
  'Tylenol',
  'Dorflex',
  'Advil',
  'Neosaldina',
  'Benegrip',
];

const NORMALIZED_BRAND_INDEX: ReadonlyArray<{ brand: string; pattern: RegExp }> =
  BRAZILIAN_RETAIL_BRANDS_TABLE.map((brand) => {
    const norm = normalizeCatalogText(brand);
    const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return {
      brand,
      pattern: new RegExp(`\\b${escaped}\\b`, 'i'),
    };
  });

/**
 * Extrai deterministicamente a marca de um produto a partir da descrição do cupom/nota fiscal.
 * Retorna string vazia se nenhuma marca conhecida estiver explícita (jamais inventa marca).
 */
export function matchBrandInProductText(rawProductName: string): string {
  const norm = normalizeCatalogText(rawProductName);
  if (!norm || norm.length < 2) return '';
  for (const entry of NORMALIZED_BRAND_INDEX) {
    if (entry.pattern.test(norm)) {
      return entry.brand;
    }
  }
  return '';
}

/**
 * Avaliador determinístico do motor modular de regras para classificação de despesas.
 * Ordena por prioridade, aplica regex/dicionários e devolve resultado explicável com custo R$ 0.
 */
export function evaluateExpenseCategoryRules(input: {
  description: string;
  institution?: string;
}): {
  matched: boolean;
  ruleId?: string;
  category: ExpenseSmartCategory;
  division: EstablishmentDivisionId;
  confidence: SmartImportConfidence;
  reason: string;
} {
  const combined = normalizeCatalogText(`${input.description || ''} ${input.institution || ''}`);
  if (!combined) {
    return {
      matched: false,
      category: 'Outros gastos',
      division: 'nao_identificado',
      confidence: 'baixa',
      reason: 'Descrição vazia — revisão manual necessária.',
    };
  }

  const ordered = [...EXPENSE_CATEGORY_RULE_TABLE].sort((a, b) => b.priority - a.priority);
  for (const rule of ordered) {
    if (rule.patterns.some((re) => re.test(combined))) {
      return {
        matched: true,
        ruleId: rule.id,
        category: rule.category,
        division: rule.division,
        confidence: rule.confidence,
        reason: rule.reason,
      };
    }
  }

  return {
    matched: false,
    category: 'Outros gastos',
    division: 'nao_identificado',
    confidence: 'baixa',
    reason: 'Nenhuma regra determinística atingiu confiança suficiente — revise manualmente.',
  };
}
