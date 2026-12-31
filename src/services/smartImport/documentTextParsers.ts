/**
 * IPCA-Minha Casa — Parsers Determinísticos de Texto para Notas Fiscais, Cupons e Contracheques
 *
 * Opera 100% via código tradicional, expressões regulares, padrões fiscais brasileiros
 * (DANFE, NFC-e, SAT, CF-e, Holerite CLT/Estatutário) e validação matemática.
 * Compatível com texto nativo extraído de PDF (`unpdf`) e texto proveniente de OCR convencional
 * (`tesseract.js` local ou Google Cloud Vision `DOCUMENT_TEXT_DETECTION`).
 *
 * REGRA ABSOLUTA: nunca inventa produtos, preços, marcas, datas ou salários ausentes no texto.
 */
import type {
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedSalaryEntry,
  SmartImportConfidence,
  StatementValidationSummary,
} from '../../types/index.js';
import {
  buildProductMissingFields,
  classifyDescriptionDeterministic,
  extractPackagingInfo,
  parseBrazilianBankStatementText,
  parseFlexibleDate,
  reconcileUnitPriceAndTotal,
  round2,
} from './parsers.js';
import { validateBankStatementIntegrity } from './statementValidation.js';
import { parseLocalizedNumber } from '../../utils/csvImport.js';
import { matchBrandInProductText } from '../rulesCatalog.js';
import { extractCnpjFromText, normalizeCnpjDigits } from '../basketCatalog.js';

export type DetectedTextDocumentKind =
  | 'nota_fiscal'
  | 'contracheque'
  | 'extrato'
  | 'desconhecido';

export interface ParsedReceiptTextResult {
  matched: boolean;
  establishment: string;
  cnpj: string;
  accessKey: string;
  purchaseDate: string;
  purchaseTime: string;
  documentTotal: number | null;
  discountTotal: number | null;
  feesTotal: number | null;
  paymentMethod: string;
  products: ExtractedProductItem[];
  warnings: string[];
}

export interface ParsedPayslipTextResult {
  matched: boolean;
  employer: string;
  referenceDate: string;
  grossAmount: number | null;
  netAmount: number | null;
  salaries: ExtractedSalaryEntry[];
  warnings: string[];
}

export interface StructuredDocumentTextResult {
  detectedCategory: DetectedTextDocumentKind;
  establishmentOrInstitution: string;
  cnpj: string;
  accessKey: string;
  documentDate: string;
  purchaseTime: string;
  documentTotal: number | null;
  discountTotal: number | null;
  feesTotal: number | null;
  paymentMethod: string;
  periodStart: string;
  periodEnd: string;
  openingBalance?: number | null;
  statementBalance: number | null;
  statementValidation?: StatementValidationSummary;
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  salaries: ExtractedSalaryEntry[];
  warnings: string[];
}

const RECEIPT_HEADER_SKIP_PATTERNS: readonly RegExp[] = [
  /^cnpj\b/i,
  /^ie\b|^insc\.?\s*est/i,
  /^im\b|^insc\.?\s*mun/i,
  /^danfe\b/i,
  /^documento\s+auxiliar/i,
  /^extrato\s+(?:no\.?|n[º°]?|do\s+sat|cf-?e)/i,
  /^cupom\s+fiscal/i,
  /^nfc-?e\b/i,
  /^rua\b|^av\.?\b|^avenida\b|^rod\.?\b|^estrada\b|^alameda\b|^travessa\b|^cep\b/i,
  /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/,
  /^chave\s+de\s+acesso/i,
  /^consulte\s+pela/i,
  /^consumidor\b/i,
  /^via\s+consumidor/i,
  /^codigo\s+desc/i,
  /^c[oó]d\.?\s+desc/i,
  /^item\s+c[oó]d/i,
];

const RECEIPT_FOOTER_OR_NON_ITEM_PATTERNS: readonly RegExp[] = [
  /\b(qtd\.?\s*total|qtde\.?\s*total|total\s+de\s+itens|valor\s+total|valor\s+a\s+pagar|total\s+a\s+pagar|subtotal|sub-total|desconto|acrescimo|acr[eé]scimo|troco|forma\s+de\s+pagamento|valor\s+pago|tributos|trib\.?\s*aprox|imposto|icms|pis|cofins|chave\s+de\s+acesso|protocolo|consumidor|cpf\s*:|cnpj\s*:|sat\s+n[º°]|emiss[aã]o|serie|s[eé]rie|n[uú]mero|consulta\s+via|qr\s*code|dinheiro|cart[aã]o\s+de\s+(?:cr[eé]dito|d[eé]bito)|cr[eé]dito|d[eé]bito|pix\b|vale\s+(?:alimenta|refei))\b/i,
  /^[-=_*.#\s]{4,}$/,
];

function cleanOcrSpaces(text: string): string {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[|]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function parseNumericValue(raw: string): number | null {
  const res = parseLocalizedNumber(raw, 'thousand');
  return res.status === 'valid' && typeof res.value === 'number' && Number.isFinite(res.value)
    ? res.value
    : null;
}

function parseBrMoneyStrict(raw: string): number | null {
  const cleaned = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return null;
  // Requer separador decimal explícito (,XX ou .XX) para evitar confundir código EAN com preço
  if (!/[.,]\d{2}$/.test(cleaned)) return null;
  const val = parseNumericValue(cleaned);
  if (val === null || !Number.isFinite(val) || val <= 0 || val > 500_000) return null;
  return round2(val);
}

function extractFirstMatchingMoney(text: string, patterns: readonly RegExp[]): number | null {
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const val = parseBrMoneyStrict(m[1]);
      if (val !== null) return val;
    }
  }
  return null;
}

function extractAccessKey44(text: string): string {
  const compact = String(text || '').replace(/[^\d]/g, ' ');
  const groups = compact.match(/(?:\d{4}\s*){11}/);
  if (groups) {
    const digits = groups[0].replace(/\D/g, '');
    if (digits.length === 44) return digits;
  }
  const direct = String(text || '').match(/\b(\d{44})\b/);
  return direct ? direct[1] : '';
}

function extractReceiptDateAndTime(text: string): { date: string; time: string } {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})(?:[T\s]+(\d{2}:\d{2}))?/);
  if (isoMatch) {
    return { date: isoMatch[1], time: isoMatch[2] || '' };
  }

  // Prioriza datas acompanhadas de rótulo de emissão ou horário
  const labeledMatch = text.match(
    /(?:emiss[aã]o|data|dt\.?|cupom|autoriza[çc][aã]o)[^\n\d]{0,20}(\d{2}\/\d{2}\/\d{2,4})(?:\s*(?:[àa]s)?\s*(\d{2}:\d{2}))?/i
  );
  if (labeledMatch) {
    const d = parseFlexibleDate(labeledMatch[1]);
    if (d) return { date: d, time: labeledMatch[2] || '' };
  }

  const genericMatch = text.match(/\b(\d{2}\/\d{2}\/20\d{2})(?:\s+(\d{2}:\d{2}))?\b/);
  if (genericMatch) {
    const d = parseFlexibleDate(genericMatch[1]);
    if (d) return { date: d, time: genericMatch[2] || '' };
  }

  return { date: '', time: '' };
}

function detectReceiptPaymentMethod(text: string): string {
  const norm = String(text || '').toLowerCase();
  if (/\bpix\b/.test(norm)) return 'PIX';
  if (/cart[aã]o\s*(?:de\s*)?cr[eé]dito|\bcr[eé]dito\b/.test(norm)) return 'Cartão de Crédito';
  if (/cart[aã]o\s*(?:de\s*)?d[eé]bito|\bd[eé]bito\b/.test(norm)) return 'Cartão de Débito';
  if (/vale\s*alimenta/.test(norm)) return 'Vale Alimentação';
  if (/vale\s*refei/.test(norm)) return 'Vale Refeição';
  if (/\bdinheiro\b/.test(norm)) return 'Dinheiro';
  return '';
}

function extractReceiptEstablishment(lines: string[]): string {
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = cleanOcrSpaces(lines[i]);
    if (line.length < 3 || line.length > 110) continue;
    if (RECEIPT_HEADER_SKIP_PATTERNS.some((re) => re.test(line))) continue;
    if (/^\d[\d\s./-]*$/.test(line)) continue;
    // Evita cabeçalho de tabela ou rodapé
    if (/^(?:qtde?|un|vl\.?|valor|total|item)\b/i.test(line)) continue;
    return line.replace(/\s+CNPJ.*$/i, '').trim().slice(0, 140);
  }
  return '';
}

function cleanProductDescriptionFromReceiptLine(raw: string): string {
  let name = cleanOcrSpaces(raw);
  // Remove índice do item e código de barras/interno no início (ex.: "001 7891000053508 ")
  name = name.replace(/^(?:\d{1,3}\s+)?(?:\d{5,14}\s+)?/, '');
  // Remove marcadores fiscais comuns no fim (ex.: "F1", "I1", "T18%", "01:", "UN")
  name = name.replace(/\s+(?:F1|I1|N1|T\d{1,2}%?)$/i, '');
  name = name.replace(/^[-:•*.\s]+|[-:•*.\s]+$/g, '').trim();
  return name;
}

/**
 * Classifica o tipo de documento a partir de assinaturas determinísticas do texto extraído.
 */
export function detectDocumentTextKind(
  text: string,
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios'
): DetectedTextDocumentKind {
  const raw = String(text || '').trim();
  if (raw.length < 20) return 'desconhecido';

  const payslipHits = [
    /\b(holerite|contracheque|demonstrativo\s+de\s+pagamento|recibo\s+de\s+pagamento\s+de\s+sal[aá]rio|folha\s+de\s+pagamento)\b/i,
    /\b(sal[aá]rio\s+base|sal[aá]rio\s+bruto|total\s+(?:de\s+)?vencimentos|total\s+(?:de\s+)?proventos)\b/i,
    /\b(sal[aá]rio\s+l[ií]quido|valor\s+l[ií]quido|l[ií]quido\s+a\s+receber)\b/i,
    /\b(inss|irrf|fgts|base\s+c[aá]lc\.?\s*inss)\b/i,
  ].filter((re) => re.test(raw)).length;

  const hasExplicitFiscalHeader =
    /\b(danfe|nfc-?e|nf-?e|cupom\s+fiscal|sat\s+cf-?e|extrato\s+no\.?\s*\d+|documento\s+auxiliar|consumidor\s+eletr[oô]nica)\b/i.test(
      raw
    );
  const receiptHits = [
    /\b(danfe|nfc-?e|nf-?e|cupom\s+fiscal|sat\s+cf-?e|extrato\s+no\.?\s*\d+|documento\s+auxiliar|consumidor\s+eletr[oô]nica)\b/i,
    /\b(valor\s+a\s+pagar|qtd\.?\s*total\s+de\s+itens|valor\s+aproximado\s+dos\s+tributos|chave\s+de\s+acesso)\b/i,
    /\b\d+(?:[.,]\d{1,3})?\s*(?:un|kg|g|l|ml|pct|cx|pc|lt)\s*[x×*]\s*(?:r\$\s*)?\d+[.,]\d{2}/i,
  ].filter((re) => re.test(raw)).length;

  const dateLeadLines = raw
    .split(/\r?\n/)
    .filter((l) =>
      /^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|\d{1,2}\s+(?:de\s+)?(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez))/i.test(
        l
      )
    ).length;

  const statementHits = [
    /\b(extrato\s+banc[aá]rio|extrato\s+de\s+conta|extrato\s+conta\s+corrente|extrato\s+mensal|fatura\s+do\s+cart[aã]o|lan[çc]amentos\s+(?:da\s+fatura|da\s+conta|do\s+per[ií]odo)|movimenta[çc][oõ]es\s+da\s+conta)\b/i,
    /\b(saldo\s+anterior|saldo\s+inicial|saldo\s+final|saldo\s+atual|saldo\s+dispon[ií]vel|saldo\s+do\s+dia|total\s+de\s+entradas|total\s+de\s+sa[ií]das)\b/i,
    /\b(pix\s+enviado|pix\s+recebido|transfer[eê]ncia\s+(?:enviada|recebida)|compra\s+no\s+d[eé]bito|compra\s+no\s+cr[eé]dito|compra\s+cart[aã]o|pagamento\s+de\s+fatura|ted\s+enviada|d[eé]bito\s+autom[aá]tico)\b/i,
  ].filter((re) => re.test(raw)).length + (dateLeadLines >= 3 && !hasExplicitFiscalHeader ? 1 : 0);

  if (hint === 'salarios' && payslipHits >= 1) return 'contracheque';
  if (hint === 'produtos' && (receiptHits >= 1 || hasExplicitFiscalHeader)) return 'nota_fiscal';
  if (hint === 'despesas' && statementHits >= 1 && !hasExplicitFiscalHeader) return 'extrato';

  if (payslipHits >= 2 && payslipHits >= receiptHits) return 'contracheque';
  if (hasExplicitFiscalHeader && statementHits < 2) return 'nota_fiscal';
  if (statementHits >= 2 && !hasExplicitFiscalHeader) return 'extrato';
  if (receiptHits >= 2 && receiptHits > statementHits) return 'nota_fiscal';
  if (statementHits >= 1 && receiptHits < 2) return 'extrato';
  if (receiptHits >= 1) return 'nota_fiscal';
  if (payslipHits >= 1) return 'contracheque';

  return 'desconhecido';
}

/**
 * Parser determinístico (R$ 0 em IA) para texto de notas fiscais e cupons brasileiros
 * (DANFE NFC-e, SAT CF-e, NF-e em PDF ou saída de OCR convencional).
 */
export function parseBrazilianFiscalReceiptText(params: {
  text: string;
  sourceDocId: string;
  sourceFileName: string;
}): ParsedReceiptTextResult {
  const rawText = String(params.text || '').trim();
  const warnings: string[] = [];

  if (rawText.length < 25) {
    return {
      matched: false,
      establishment: '',
      cnpj: '',
      accessKey: '',
      purchaseDate: '',
      purchaseTime: '',
      documentTotal: null,
      discountTotal: null,
      feesTotal: null,
      paymentMethod: '',
      products: [],
      warnings: ['Texto extraído muito curto para identificar uma nota ou cupom fiscal.'],
    };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map(cleanOcrSpaces)
    .filter((l) => l.length > 0);

  const establishment = extractReceiptEstablishment(lines);
  const cnpj = normalizeCnpjDigits(extractCnpjFromText(rawText));
  const accessKey = extractAccessKey44(rawText);
  const { date: purchaseDate, time: purchaseTime } = extractReceiptDateAndTime(rawText);
  const paymentMethod = detectReceiptPaymentMethod(rawText);

  const documentTotal = extractFirstMatchingMoney(rawText, [
    /(?:valor\s+a\s+pagar|total\s+a\s+pagar)\s*(?:R\$\s*)?:?\s*R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/i,
    /(?:valor\s+total\s+(?:da\s+nota|dos\s+produtos|r\$)?|total\s+r\$|total\s+geral)\s*:?\s*R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/i,
    /^\s*total\s+R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})\s*$/im,
  ]);

  const discountTotal = extractFirstMatchingMoney(rawText, [
    /(?:desconto(?:s)?(?:\s+total)?|desc\.?\s*r\$)\s*:?\s*-?\s*R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/i,
  ]);

  const feesTotal = extractFirstMatchingMoney(rawText, [
    /(?:acr[eé]scimo(?:s)?|frete|taxa\s+de\s+entrega)\s*:?\s*R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/i,
  ]);

  const products: ExtractedProductItem[] = [];

  // Padrão A (linha única completa): "[001] [EAN] DESCRICAO  QTD [UN] x VL_UNIT [=] VL_TOTAL"
  const singleLineQtyRegex =
    /^(.{3,95}?)\s+(\d+(?:[.,]\d{1,3})?)\s*(UN|UND|KG|G|GR|L|LT|ML|PCT|PC|CX|FD|DZ|BD|SC|FR|GF|LT)?\s*[x×*]\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*[.,]\d{2})\s*(?:=\s*)?(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*[.,]\d{2})?$/i;

  // Padrão B (2 linhas típicas de NFC-e / SAT):
  // Linha i:   "001 7891000053508 LEITE INTEGRAL ITALAC 1L"
  // Linha i+1: "2 UN x 5,99 11,98" ou "1,000 KG X 28,90 = 28,90"
  const qtyContinuationRegex =
    /^(?:(?:qtd\.?|qtde\.?)\s*:?\s*)?(\d+(?:[.,]\d{1,3})?)\s*(UN|UND|KG|G|GR|L|LT|ML|PCT|PC|CX|FD|DZ|BD|SC|FR|GF)?\s*[x×*]\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*[.,]\d{2})(?:\s*(?:=\s*)?(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*[.,]\d{2}))?$/i;

  // Padrão C (linha simples com descrição + preço final, comum em cupons resumidos):
  // "001 ARROZ TIPO 1 5KG  28,90" ou "ARROZ TIPO 1 5KG  R$ 28,90"
  const simpleDescPriceRegex =
    /^(?:(\d{1,3})\s+)?(?:\d{5,14}\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9\s/.,%-]{2,80}?)\s+(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})$/;

  const pushProduct = (args: {
    rawName: string;
    quantity: number | null;
    rawUnit: string;
    unitPrice: number | null;
    lineTotal: number | null;
    confidence: SmartImportConfidence;
  }) => {
    const cleanName = cleanProductDescriptionFromReceiptLine(args.rawName);
    if (cleanName.length < 2) return;
    if (RECEIPT_FOOTER_OR_NON_ITEM_PATTERNS.some((re) => re.test(cleanName))) return;
    if (RECEIPT_HEADER_SKIP_PATTERNS.some((re) => re.test(cleanName))) return;

    const reconciled = reconcileUnitPriceAndTotal({
      quantity: args.quantity,
      unitPrice: args.unitPrice,
      lineTotal: args.lineTotal,
    });
    if (reconciled.unitPrice === null && reconciled.lineTotal === null) return;

    const packaging = extractPackagingInfo(cleanName, args.rawUnit || undefined);
    const brand = matchBrandInProductText(cleanName);
    const missingFields = buildProductMissingFields({
      name: cleanName,
      unitPrice: reconciled.unitPrice,
      quantity: reconciled.quantity,
      unit: packaging.unit,
      purchaseDate,
    });

    products.push({
      id: `${params.sourceDocId}_p_${products.length + 1}`,
      sourceDocId: params.sourceDocId,
      sourceFileName: params.sourceFileName,
      name: cleanName.slice(0, 140),
      originalReceiptName: cleanName.slice(0, 180),
      brand,
      quantity: reconciled.quantity,
      unit: packaging.unit,
      packageSize: packaging.packageSize,
      packageUnit: packaging.packageUnit,
      unitPrice: reconciled.unitPrice,
      lineTotal: reconciled.lineTotal,
      purchaseDate,
      establishment,
      category: classifyDescriptionDeterministic(cleanName, 'Alimentação').category,
      confidence: missingFields.length > 0 ? 'media' : args.confidence,
      missingFields,
      warnings: [],
      isPossibleDuplicate: false,
      duplicateAction: 'create_new',
      included: true,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (RECEIPT_FOOTER_OR_NON_ITEM_PATTERNS.some((re) => re.test(line))) {
      continue;
    }

    // 1. Tenta linha única com quantidade × preço unitário
    const mSingle = line.match(singleLineQtyRegex);
    if (mSingle) {
      const qty = parseNumericValue(mSingle[2]);
      const unitPrice = parseBrMoneyStrict(mSingle[4]);
      const lineTotal = mSingle[5] ? parseBrMoneyStrict(mSingle[5]) : null;
      if (unitPrice !== null) {
        pushProduct({
          rawName: mSingle[1],
          quantity: qty && qty > 0 ? qty : 1,
          rawUnit: mSingle[3] || '',
          unitPrice,
          lineTotal,
          confidence: 'alta',
        });
        continue;
      }
    }

    // 2. Tenta padrão de 2 linhas (descrição na linha atual + quantidade x unitário na próxima)
    if (i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      const mNext = nextLine.match(qtyContinuationRegex);
      if (
        mNext &&
        /[A-Za-zÀ-ÿ]{2,}/.test(line) &&
        !RECEIPT_HEADER_SKIP_PATTERNS.some((re) => re.test(line))
      ) {
        const qty = parseNumericValue(mNext[1]);
        const unitPrice = parseBrMoneyStrict(mNext[3]);
        const lineTotal = mNext[4] ? parseBrMoneyStrict(mNext[4]) : null;
        if (unitPrice !== null) {
          pushProduct({
            rawName: line,
            quantity: qty && qty > 0 ? qty : 1,
            rawUnit: mNext[2] || '',
            unitPrice,
            lineTotal,
            confidence: 'alta',
          });
          i += 1; // Consome linha de quantidade/preço
          continue;
        }
      }
    }

    // 3. Tenta linha simples "DESCRICAO  19,90" (sempre filtrando cabeçalhos/rodapés)
    const mSimple = line.match(simpleDescPriceRegex);
    if (mSimple) {
      const price = parseBrMoneyStrict(mSimple[3]);
      if (price !== null) {
        pushProduct({
          rawName: mSimple[2],
          quantity: 1,
          rawUnit: '',
          unitPrice: price,
          lineTotal: price,
          confidence: 'media',
        });
      }
    }
  }

  const matched =
    products.length > 0 || (documentTotal !== null && (Boolean(cnpj) || Boolean(establishment)));

  if (!matched) {
    warnings.push(
      'Não foi possível identificar itens ou valor total legível neste cupom/nota fiscal. Revise ou envie o XML NF-e / PDF nítido.'
    );
  } else if (products.length === 0 && documentTotal !== null) {
    warnings.push(
      'O valor total da nota foi identificado, mas as linhas individuais dos produtos estavam pouco legíveis. Você pode revisar ou complementar os itens antes de confirmar.'
    );
  }

  return {
    matched,
    establishment,
    cnpj,
    accessKey,
    purchaseDate,
    purchaseTime,
    documentTotal,
    discountTotal,
    feesTotal,
    paymentMethod,
    products,
    warnings,
  };
}

/**
 * Parser determinístico (R$ 0 em IA) para contracheques / holerites brasileiros em texto.
 * Extrai separadamente salário bruto e salário líquido + competência sem jamais inventar valores.
 */
export function parseBrazilianPayslipText(params: {
  text: string;
  sourceDocId: string;
  sourceFileName: string;
}): ParsedPayslipTextResult {
  const rawText = String(params.text || '').trim();
  const warnings: string[] = [];

  if (rawText.length < 25) {
    return {
      matched: false,
      employer: '',
      referenceDate: '',
      grossAmount: null,
      netAmount: null,
      salaries: [],
      warnings: ['Texto extraído insuficiente para ler o contracheque.'],
    };
  }

  const grossAmount = extractFirstMatchingMoney(rawText, [
    /(?:total\s+(?:de\s+)?(?:vencimentos|proventos)|sal[aá]rio\s+bruto|remunera[çc][aã]o\s+bruta|proventos\s+totais)[^\n\d]{0,30}(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i,
    /(?:sal[aá]rio\s+base)[^\n\d]{0,30}(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i,
  ]);

  const netAmount = extractFirstMatchingMoney(rawText, [
    /(?:valor\s+l[ií]quido|l[ií]quido\s+a\s+receber|sal[aá]rio\s+l[ií]quido|total\s+l[ií]quido)[^\n\d]{0,30}(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i,
  ]);

  let referenceDate = '';
  const compMatch = rawText.match(
    /(?:compet[eê]ncia|refer[eê]ncia|m[eê]s\/ano|per[ií]odo)[^\n\d]{0,20}(\d{2}\/\d{4}|\d{2}\/\d{2}\/\d{4})/i
  );
  if (compMatch) {
    const rawComp = compMatch[1];
    if (/^\d{2}\/\d{4}$/.test(rawComp)) {
      const [mm, yyyy] = rawComp.split('/');
      referenceDate = `${yyyy}-${mm}-01`;
    } else {
      referenceDate = parseFlexibleDate(rawComp);
    }
  }
  if (!referenceDate) {
    const anyDate = rawText.match(/\b(\d{2}\/\d{2}\/20\d{2})\b/);
    if (anyDate) referenceDate = parseFlexibleDate(anyDate[1]);
  }

  let employer = '';
  const empMatch = rawText.match(/(?:empregador|empresa|raz[aã]o\s+social)\s*:?\s*([^\n]{3,90})/i);
  if (empMatch) {
    employer = cleanOcrSpaces(empMatch[1]).slice(0, 120);
  }

  const matched = grossAmount !== null || netAmount !== null;
  const salaries: ExtractedSalaryEntry[] = [];

  if (matched) {
    const primaryAmount = netAmount ?? grossAmount;
    const salaryKind: 'liquido' | 'bruto' = netAmount !== null ? 'liquido' : 'bruto';
    const missingFields: string[] = [];
    if (!referenceDate) missingFields.push('Competência / Data');
    if (primaryAmount === null) missingFields.push('Valor do salário');

    salaries.push({
      id: `${params.sourceDocId}_sal_1`,
      sourceDocId: params.sourceDocId,
      sourceFileName: params.sourceFileName,
      slot: 'atual',
      salaryKind,
      amount: primaryAmount,
      grossAmount,
      netAmount,
      referenceDate,
      source: employer || `Contracheque (${params.sourceFileName})`,
      confidence: missingFields.length === 0 ? 'alta' : 'media',
      missingFields,
      notes: 'Extraído deterministicamente do texto do contracheque (sem IA generativa).',
    });
  } else {
    warnings.push(
      'Não foi possível localizar salário bruto ou líquido legível neste contracheque. Informe os valores manualmente na revisão.'
    );
  }

  return {
    matched,
    employer,
    referenceDate,
    grossAmount,
    netAmount,
    salaries,
    warnings,
  };
}

/**
 * Roteador determinístico unificado para texto extraído de PDF nativo ou de OCR convencional.
 */
export function parseExtractedDocumentText(params: {
  text: string;
  sourceDocId: string;
  sourceFileName: string;
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
  knownPagesTotal?: number;
  knownPagesProcessed?: number;
  failedPages?: number[];
  truncated?: boolean;
}): StructuredDocumentTextResult {
  const kind = detectDocumentTextKind(params.text, params.hint);

  if (kind === 'contracheque') {
    const pay = parseBrazilianPayslipText(params);
    if (pay.matched) {
      return {
        detectedCategory: 'contracheque',
        establishmentOrInstitution: pay.employer,
        cnpj: '',
        accessKey: '',
        documentDate: pay.referenceDate,
        purchaseTime: '',
        documentTotal: pay.netAmount ?? pay.grossAmount,
        discountTotal: null,
        feesTotal: null,
        paymentMethod: '',
        periodStart: pay.referenceDate,
        periodEnd: pay.referenceDate,
        statementBalance: null,
        products: [],
        expenses: [],
        salaries: pay.salaries,
        warnings: pay.warnings,
      };
    }
  }

  if (kind === 'nota_fiscal') {
    const rec = parseBrazilianFiscalReceiptText(params);
    if (rec.matched) {
      return {
        detectedCategory: 'nota_fiscal',
        establishmentOrInstitution: rec.establishment,
        cnpj: rec.cnpj,
        accessKey: rec.accessKey,
        documentDate: rec.purchaseDate,
        purchaseTime: rec.purchaseTime,
        documentTotal: rec.documentTotal,
        discountTotal: rec.discountTotal,
        feesTotal: rec.feesTotal,
        paymentMethod: rec.paymentMethod,
        periodStart: rec.purchaseDate,
        periodEnd: rec.purchaseDate,
        statementBalance: null,
        products: rec.products,
        expenses: [],
        salaries: [],
        warnings: rec.warnings,
      };
    }
  }

  if (kind === 'extrato' || kind === 'desconhecido') {
    const stmt = parseBrazilianBankStatementText({
      text: params.text,
      sourceDocId: params.sourceDocId,
      sourceFileName: params.sourceFileName,
      knownPagesTotal: params.knownPagesTotal,
      knownPagesProcessed: params.knownPagesProcessed,
      failedPages: params.failedPages,
      truncated: params.truncated,
    });
    if (stmt.matched) {
      const docTotal = round2(
        stmt.expenses
          .filter((e) => e.included && e.amount)
          .reduce((acc, e) => acc + (e.amount || 0), 0)
      );
      return {
        detectedCategory: 'extrato',
        establishmentOrInstitution: stmt.institution,
        cnpj: '',
        accessKey: '',
        documentDate: stmt.periodEnd || stmt.periodStart,
        purchaseTime: '',
        documentTotal: docTotal > 0 ? docTotal : null,
        discountTotal: null,
        feesTotal: null,
        paymentMethod: '',
        periodStart: stmt.periodStart,
        periodEnd: stmt.periodEnd,
        openingBalance: stmt.openingBalance,
        statementBalance: stmt.statementBalance,
        statementValidation: stmt.validation,
        products: [],
        expenses: stmt.expenses,
        salaries: [],
        warnings: stmt.warnings,
      };
    }
  }

  // Tentativa secundária de nota fiscal se o tipo inicial era desconhecido
  if (kind === 'desconhecido') {
    const recFallback = parseBrazilianFiscalReceiptText(params);
    if (recFallback.matched) {
      return {
        detectedCategory: 'nota_fiscal',
        establishmentOrInstitution: recFallback.establishment,
        cnpj: recFallback.cnpj,
        accessKey: recFallback.accessKey,
        documentDate: recFallback.purchaseDate,
        purchaseTime: recFallback.purchaseTime,
        documentTotal: recFallback.documentTotal,
        discountTotal: recFallback.discountTotal,
        feesTotal: recFallback.feesTotal,
        paymentMethod: recFallback.paymentMethod,
        periodStart: recFallback.purchaseDate,
        periodEnd: recFallback.purchaseDate,
        statementBalance: null,
        products: recFallback.products,
        expenses: [],
        salaries: [],
        warnings: recFallback.warnings,
      };
    }
  }

  // Tentativa determinística de comprovante único (PIX, TED, pagamento de boleto ou recibo bancário).
  // NUNCA dispara para extratos bancários com múltiplas movimentações!
  const voucher = parseBrazilianPaymentVoucherText(params);
  if (voucher) {
    return voucher;
  }

  return {
    detectedCategory: kind === 'extrato' ? 'extrato' : 'desconhecido',
    establishmentOrInstitution: '',
    cnpj: extractCnpjFromText(params.text),
    accessKey: extractAccessKey44(params.text),
    documentDate: extractReceiptDateAndTime(params.text).date,
    purchaseTime: '',
    documentTotal: null,
    discountTotal: null,
    feesTotal: null,
    paymentMethod: '',
    periodStart: '',
    periodEnd: '',
    openingBalance: null,
    statementBalance: null,
    ...(kind === 'extrato'
      ? {
          statementValidation: validateBankStatementIntegrity({
            expenses: [],
            pagesTotal: params.knownPagesTotal ?? 1,
            pagesProcessed: params.knownPagesProcessed ?? 1,
            failedPages: params.failedPages,
            truncated: params.truncated,
          }),
        }
      : {}),
    products: [],
    expenses: [],
    salaries: [],
    warnings: [
      kind === 'extrato'
        ? 'O documento foi reconhecido como extrato bancário, mas não foi possível extrair transações legíveis com segurança. Nenhuma movimentação foi inventada — tente enviar o PDF digital original, OFX, CSV ou XLSX do banco.'
        : 'Não foi possível estruturar automaticamente os campos deste documento com segurança. Nenhum valor foi inventado — revise os dados ou envie o arquivo estruturado (XML NF-e, OFX, CSV, XLSX ou PDF com texto).',
    ],
  };
}

/**
 * Parser determinístico para comprovantes individuais brasileiros (PIX, TED, boleto, pagamento de conta).
 * Extrai exatamente o valor, data e recebedor presentes no texto — nunca inventa produtos ou valores ausentes.
 * Trava estrita: jamais reduz um extrato bancário completo (com múltiplas datas/valores ou saldos) a 1 lançamento.
 */
function parseBrazilianPaymentVoucherText(params: {
  text: string;
  sourceDocId: string;
  sourceFileName: string;
}): StructuredDocumentTextResult | null {
  const raw = String(params.text || '').trim();
  if (raw.length < 30) return null;

  // Trava anti-falso-positivo: se houver indícios de extrato multipágina, saldo ou múltiplas movimentações, NÃO tratar como comprovante único!
  if (
    /\[\[PAGE:\d+\/\d+\]\]/.test(raw) ||
    /\b(extrato\s+(?:banc[aá]rio|de\s+conta|conta\s+corrente|mensal)|saldo\s+(?:anterior|inicial|final|atual|dispon[ií]vel|do\s+dia)|movimenta[çc][oõ]es\s+da\s+conta|lan[çc]amentos\s+do\s+per[ií]odo|total\s+de\s+(?:entradas|sa[ií]das|d[eé]bitos|cr[eé]ditos))\b/i.test(
      raw
    )
  ) {
    return null;
  }

  const distinctDates = new Set(
    (raw.match(/\b\d{2}[/.-]\d{2}(?:[/.-]\d{2,4})?\b/g) || []).map((d) => d.slice(0, 5))
  );
  const moneyLinesCount = raw
    .split(/\r?\n/)
    .filter((l) => /\d{1,3}(?:\.\d{3})*,\d{2}/.test(l)).length;
  if (distinctDates.size >= 3 || moneyLinesCount >= 4) {
    return null;
  }

  const isVoucher =
    /\b(comprovante\s+de\s+(?:transfer[eê]ncia|pagamento|pix|opera[çc][aã]o|transa[çc][aã]o)|comprovante\s+pix|pagamento\s+(?:efetuado|realizado|de\s+boleto)|transfer[eê]ncia\s+realizada)\b/i.test(
      raw
    );
  if (!isVoucher) return null;

  // Extrai valor explícito do comprovante
  const valueRegexes = [
    /(?:valor\s+(?:total|pago|da\s+transfer[eê]ncia|do\s+pagamento|do\s+pix|do\s+documento)?)\s*[:\-]?\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i,
    /\bR\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})\b/i,
  ];
  let amount: number | null = null;
  for (const re of valueRegexes) {
    const m = raw.match(re);
    if (m?.[1]) {
      const parsed = parseNumericValue(m[1]);
      if (parsed !== null && parsed > 0) {
        amount = round2(parsed);
        break;
      }
    }
  }
  if (!amount) return null;

  // Extrai beneficiário / recebedor / destino
  const recipientRegexes = [
    /(?:para|favorecido|benefici[aá]rio|recebedor|destinat[aá]rio|nome\s+do\s+recebedor|estabelecimento)\s*[:\-]\s*([^\n\r]{3,90})/i,
  ];
  let recipient = '';
  for (const re of recipientRegexes) {
    const m = raw.match(re);
    if (m?.[1]) {
      const candidate = m[1].replace(/\s+/g, ' ').trim();
      if (candidate.length >= 3 && !/^\d{2}\/\d{2}/.test(candidate)) {
        recipient = candidate;
        break;
      }
    }
  }

  const { date, time } = extractReceiptDateAndTime(raw);
  const cnpj = extractCnpjFromText(raw);
  const paymentMethod = /\bpix\b/i.test(raw)
    ? 'PIX'
    : /\bboleto\b/i.test(raw)
      ? 'Boleto'
      : /\bted\b|\bdoc\b|\btransfer/i.test(raw)
        ? 'Transferência'
        : 'Pagamento';

  const description = recipient
    ? `${paymentMethod} — ${recipient}`
    : `Comprovante ${paymentMethod} (${params.sourceFileName})`;
  const classification = classifyDescriptionDeterministic(description, 'Outros gastos');
  const missingFields: string[] = [];
  if (!date) missingFields.push('date');
  if (!recipient) missingFields.push('institution');

  const expense: ExtractedExpenseItem = {
    id: `${params.sourceDocId}_voucher_1`,
    sourceDocId: params.sourceDocId,
    sourceFileName: params.sourceFileName,
    description,
    amount,
    date,
    movementType: 'debito',
    paymentChannel:
      paymentMethod === 'PIX'
        ? 'PIX'
        : paymentMethod === 'Boleto'
          ? 'Boleto'
          : paymentMethod === 'Transferência'
            ? 'Transferência'
            : 'Outro',
    institution: recipient || '',
    establishmentCnpj: cnpj || undefined,
    category: classification.category,
    categoryConfidence: missingFields.length === 0 ? classification.confidence : 'media',
    isAiSuggestion: false,
    categoryReason: 'Comprovante de pagamento extraído deterministicamente.',
    needsReview: missingFields.length > 0 || classification.category === 'Outros gastos',
    isInternalTransfer: false,
    isCardBillPayment: false,
    isPossibleDuplicate: false,
    missingFields,
    included: true,
  };

  return {
    detectedCategory: 'extrato',
    establishmentOrInstitution: recipient,
    cnpj,
    accessKey: '',
    documentDate: date,
    purchaseTime: time,
    documentTotal: amount,
    discountTotal: null,
    feesTotal: null,
    paymentMethod,
    periodStart: date,
    periodEnd: date,
    openingBalance: null,
    statementBalance: null,
    statementValidation: validateBankStatementIntegrity({
      expenses: [expense],
      pagesTotal: 1,
      pagesProcessed: 1,
      isSingleVoucher: true,
    }),
    products: [],
    expenses: [expense],
    salaries: [],
    warnings: [],
  };
}
