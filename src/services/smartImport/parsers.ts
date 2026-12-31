import { unzipSync } from 'fflate';
import type {
  BasketItem,
  CrossDocumentDuplicateMatch,
  DetectedRecurrenceCandidate,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedInflowItem,
  ExtractedProductItem,
  ExtractedReceiptTransaction,
  ExtractedSalaryEntry,
  PriceRecord,
  ProfileMode,
  ReceiptCategoryBreakdownItem,
  ReceiptProductSummaryItem,
  SalaryValueKind,
  SmartImportConfidence,
  SmartImportDocumentType,
  StatementIgnoredReasonSummary,
  StatementValidationSummary,
} from '../../types/index.js';
import { parseCsvLine, parseLocalizedNumber } from '../../utils/csvImport.js';
import {
  areProductsStrictlyPriceComparable,
  buildStrictPriceComparisonKey,
  classifyEstablishmentLocally,
  classifyProductCategory,
  extractCnpjFromText,
  normalizeCanonicalProduct,
  normalizeCnpjDigits,
  resolveBasketItemDetailLevel,
  resolveBasketItemDivision,
} from '../basketCatalog.js';
import { validateBankStatementIntegrity } from './statementValidation.js';

export const SMART_EXPENSE_CATEGORIES: readonly ExpenseSmartCategory[] = [
  'Alimentação',
  'Supermercado',
  'Moradia',
  'Transporte',
  'Saúde',
  'Educação',
  'Lazer',
  'Vestuário',
  'Assinaturas',
  'Compras',
  'Contas e serviços',
  'Serviços',
  'Investimentos',
  'Transferências',
  'Outros',
  'Outros gastos',
] as const;

export const SMART_IMPORT_PRIMARY_CATEGORIES: readonly ExpenseSmartCategory[] = [
  'Alimentação',
  'Supermercado',
  'Moradia',
  'Transporte',
  'Saúde',
  'Educação',
  'Lazer',
  'Assinaturas',
  'Compras',
  'Contas e serviços',
  'Investimentos',
  'Transferências',
  'Outros',
] as const;

export const MAX_XLSX_UNCOMPRESSED_BYTES = 15 * 1024 * 1024; // 15 MB zip-bomb guard
export const MAX_XLSX_ENTRIES = 200;

export function normalizeTextKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function mapSmartCategoryToPlatformGroup(
  category: ExpenseSmartCategory,
  mode: ProfileMode = 'pessoal'
): string {
  if (mode === 'negocio') {
    switch (category) {
      case 'Alimentação':
      case 'Supermercado':
        return 'Matéria-prima e Insumos';
      case 'Moradia':
        return 'Infraestrutura e Aluguel';
      case 'Transporte':
        return 'Logística e Entregas';
      case 'Assinaturas':
      case 'Serviços':
      case 'Contas e serviços':
        return 'Serviços e Tecnologia';
      case 'Saúde':
      case 'Educação':
      case 'Vestuário':
      case 'Lazer':
      case 'Compras':
      case 'Investimentos':
      case 'Transferências':
      case 'Outros':
      case 'Outros gastos':
      default:
        return 'Custos Operacionais';
    }
  }
  if (mode === 'estudante') {
    switch (category) {
      case 'Alimentação':
      case 'Supermercado':
        return 'Alimentação';
      case 'Moradia':
        return 'Moradia Estudantil';
      case 'Transporte':
        return 'Transporte';
      case 'Educação':
        return 'Estudos e Materiais';
      case 'Saúde':
        return 'Saúde e Bem-estar';
      case 'Assinaturas':
        return 'Internet e Assinaturas';
      case 'Lazer':
        return 'Lazer e Vida Social';
      case 'Vestuário':
        return 'Vestuário';
      case 'Serviços':
      case 'Contas e serviços':
        return 'Serviços';
      case 'Compras':
      case 'Investimentos':
      case 'Transferências':
      case 'Outros':
      case 'Outros gastos':
      default:
        return 'Outros Gastos';
    }
  }
  switch (category) {
    case 'Alimentação':
    case 'Supermercado':
      return 'Alimentação e bebidas';
    case 'Moradia':
      return 'Habitação';
    case 'Transporte':
      return 'Transportes';
    case 'Saúde':
      return 'Saúde e cuidados pessoais';
    case 'Educação':
      return 'Educação';
    case 'Vestuário':
      return 'Vestuário';
    case 'Assinaturas':
      return 'Comunicação';
    case 'Compras':
      return 'Artigos de residência';
    case 'Contas e serviços':
      return 'Habitação';
    case 'Lazer':
    case 'Serviços':
    case 'Investimentos':
    case 'Transferências':
    case 'Outros':
    case 'Outros gastos':
    default:
      return 'Despesas pessoais';
  }
}

export function isEssentialSmartCategory(category: ExpenseSmartCategory): boolean {
  return (
    category === 'Alimentação' ||
    category === 'Supermercado' ||
    category === 'Moradia' ||
    category === 'Transporte' ||
    category === 'Saúde' ||
    category === 'Educação' ||
    category === 'Contas e serviços'
  );
}

/**
 * Converte formatos reais de data (YYYY-MM-DD, DD/MM/YYYY, MM/YYYY, OFX YYYYMMDD, serial Excel)
 * para YYYY-MM-DD. Nunca inventa data quando o texto é ausente ou inválido.
 */
export function parseFlexibleDate(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 25000 && raw < 80000) {
    // Excel serial date (epoch 1899-12-30)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(raw) * 86_400_000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }

  const text = String(raw).trim();
  if (!text) return '';

  // ISO YYYY-MM-DD (com ou sem hora)
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (isValidCalendarDate(Number(y), Number(m), Number(d))) {
      return `${y}-${m}-${d}`;
    }
  }

  // BR DD/MM/YYYY ou DD-MM-YYYY
  const brMatch = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    let year = Number(brMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // OFX YYYYMMDD...
  const ofxMatch = text.match(/^(\d{4})(\d{2})(\d{2})/);
  if (ofxMatch) {
    const [, y, m, d] = ofxMatch;
    if (isValidCalendarDate(Number(y), Number(m), Number(d))) {
      return `${y}-${m}-${d}`;
    }
  }

  // Competência MM/YYYY ou YYYY-MM -> usa dia 01 apenas quando o documento informar mês/ano explícitos
  const mmYyyy = text.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (mmYyyy) {
    const month = Number(mmYyyy[1]);
    const year = Number(mmYyyy[2]);
    if (month >= 1 && month <= 12 && year >= 1990 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-01`;
    }
  }

  const yyyyMm = text.match(/^(\d{4})[-/](\d{2})$/);
  if (yyyyMm) {
    const year = Number(yyyyMm[1]);
    const month = Number(yyyyMm[2]);
    if (month >= 1 && month <= 12 && year >= 1990 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-01`;
    }
  }

  return '';
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Parse numérico aceitando sinal negativo (ex.: débitos em extratos bancários) sem inventar zeros.
 */
export function parseSignedLocalizedAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? round2(raw) : null;
  }
  const text = String(raw ?? '')
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .trim();
  if (!text) return null;

  let negative = false;
  let cleaned = text.replace(/R\$/gi, '').trim();
  if (/^\(.*\)$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/[Dd]$/.test(cleaned) && /\d/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(0, -1).trim();
  } else if (/[Cc]$/.test(cleaned) && /\d/.test(cleaned)) {
    cleaned = cleaned.slice(0, -1).trim();
  }
  if (cleaned.endsWith('-')) {
    negative = true;
    cleaned = cleaned.slice(0, -1).trim();
  } else if (cleaned.endsWith('+')) {
    cleaned = cleaned.slice(0, -1).trim();
  }
  if (cleaned.startsWith('-')) {
    negative = true;
    cleaned = cleaned.slice(1).trim();
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1).trim();
  }

  const parsed = parseLocalizedNumber(cleaned, 'thousand');
  if (parsed.status !== 'valid' || parsed.value === null) {
    return null;
  }
  return round2(negative ? -parsed.value : parsed.value);
}

/**
 * Extrai informações de embalagem/peso/volume do nome do produto ou da unidade
 * sem descartar peso, volume ou unidade original.
 */
export function extractPackagingInfo(
  name: string,
  rawUnit?: string
): { unit: string; packageSize: number | null; packageUnit: string } {
  const unitClean = String(rawUnit || '').trim();
  const normalizedRawUnit = normalizeUnitCode(unitClean);

  // Busca padrões como "5kg", "500g", "1,5L", "900ml", "12un", "6x350ml"
  const packMatch = String(name || '').match(
    /\b(\d+(?:[.,]\d+)?)\s*(kg|g|gr|mg|l|lt|litro|litros|ml|un|unid|unidades|pct|cx|dz|rolos|capsulas|comprimidos)\b/i
  );

  if (packMatch) {
    const sizeNum = Number(packMatch[1].replace(',', '.'));
    const pUnit = normalizeUnitCode(packMatch[2]);
    if (Number.isFinite(sizeNum) && sizeNum > 0) {
      return {
        unit: normalizedRawUnit || pUnit || 'un',
        packageSize: sizeNum,
        packageUnit: pUnit || normalizedRawUnit || 'un',
      };
    }
  }

  // Verifica se a própria unidade carrega tamanho (ex: "pct 5kg", "cx 12un")
  const unitWithSize = unitClean.match(
    /(\d+(?:[.,]\d+)?)\s*(kg|g|gr|l|lt|ml|un|pct|cx)\b/i
  );
  if (unitWithSize) {
    const sizeNum = Number(unitWithSize[1].replace(',', '.'));
    const pUnit = normalizeUnitCode(unitWithSize[2]);
    if (Number.isFinite(sizeNum) && sizeNum > 0) {
      return {
        unit: unitClean,
        packageSize: sizeNum,
        packageUnit: pUnit,
      };
    }
  }

  return {
    unit: normalizedRawUnit || unitClean || 'un',
    packageSize: null,
    packageUnit: '',
  };
}

export function normalizeUnitCode(raw: string): string {
  const v = normalizeTextKey(raw);
  if (!v) return '';
  if (v === 'un' || v === 'und' || v === 'unid' || v === 'unidade' || v === 'unidades' || v === 'pc' || v === 'pç') {
    return 'un';
  }
  if (v === 'kg' || v === 'quilo' || v === 'quilos' || v === 'kilo' || v === 'kilos') return 'kg';
  if (v === 'g' || v === 'gr' || v === 'grama' || v === 'gramas') return 'g';
  if (v === 'mg') return 'mg';
  if (v === 'l' || v === 'lt' || v === 'litro' || v === 'litros') return 'L';
  if (v === 'ml' || v === 'mililitro' || v === 'mililitros') return 'ml';
  if (v === 'pct' || v === 'pacote' || v === 'pacotes' || v === 'pt') return 'pct';
  if (v === 'cx' || v === 'caixa' || v === 'caixas') return 'cx';
  if (v === 'dz' || v === 'duzia' || v === 'duzias') return 'dz';
  if (v === 'fd' || v === 'fardo' || v === 'fardos') return 'fd';
  if (v === 'gf' || v === 'garrafa' || v === 'garrafas') return 'gf';
  if (v === 'lt' || v === 'lata' || v === 'latas') return 'lata';
  if (v === 'kwh') return 'kWh';
  if (v === 'm3') return 'm³';
  return raw.trim().slice(0, 32);
}

/**
 * Separa rigorosamente preço unitário vs total da linha sem inventar valores.
 */
export function reconcileUnitPriceAndTotal(params: {
  quantity: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
}): {
  quantity: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
  warnings: string[];
} {
  const warnings: string[] = [];
  const qty =
    params.quantity !== null && Number.isFinite(params.quantity) && params.quantity > 0
      ? params.quantity
      : null;
  let unitPrice =
    params.unitPrice !== null && Number.isFinite(params.unitPrice) && params.unitPrice > 0
      ? round2(params.unitPrice)
      : null;
  let lineTotal =
    params.lineTotal !== null && Number.isFinite(params.lineTotal) && params.lineTotal > 0
      ? round2(params.lineTotal)
      : null;

  if (qty !== null && unitPrice !== null && lineTotal !== null) {
    const expectedTotal = round2(qty * unitPrice);
    const diff = Math.abs(expectedTotal - lineTotal);
    const tolerance = Math.max(0.05, lineTotal * 0.015);
    if (diff > tolerance) {
      // Caso clássico de confusão: preço unitário igual ao total quando quantidade > 1
      if (qty > 1 && Math.abs(unitPrice - lineTotal) <= 0.05) {
        const computedUnit = round2(lineTotal / qty);
        warnings.push(
          `Preço unitário ajustado de R$ ${unitPrice.toFixed(2)} para R$ ${computedUnit.toFixed(2)} (total da linha R$ ${lineTotal.toFixed(2)} ÷ ${qty}) para evitar confundir unitário com total.`
        );
        unitPrice = computedUnit;
      } else {
        warnings.push(
          `Divergência entre quantidade (${qty}) × unitário (R$ ${unitPrice.toFixed(2)}) e total da linha (R$ ${lineTotal.toFixed(2)}). Confira antes de salvar.`
        );
      }
    }
  } else if (qty !== null && lineTotal !== null && unitPrice === null) {
    unitPrice = round2(lineTotal / qty);
  } else if (qty !== null && unitPrice !== null && lineTotal === null) {
    lineTotal = round2(unitPrice * qty);
  }

  return { quantity: qty, unitPrice, lineTotal, warnings };
}

export function buildProductMissingFields(p: {
  name: string;
  unitPrice: number | null;
  quantity: number | null;
  unit: string;
  purchaseDate: string;
}): string[] {
  const missing: string[] = [];
  if (!p.name.trim()) missing.push('Nome do produto');
  if (p.unitPrice === null || p.unitPrice <= 0) missing.push('Preço pago');
  if (p.quantity === null || p.quantity <= 0) missing.push('Quantidade');
  if (!p.unit.trim()) missing.push('Unidade de medida');
  if (!p.purchaseDate) missing.push('Data da compra');
  return missing;
}

// ============================================================================
// LEITOR SEGURO DE PLANILHAS EXCEL (.XLSX) VIA FFLATE (SEM VULNERABILIDADES)
// ============================================================================

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function parseXlsxBuffer(bytes: Uint8Array): string[][] {
  if (!bytes || bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('Arquivo Excel (.xlsx) inválido ou corrompido.');
  }

  let totalUncompressed = 0;
  let entryCount = 0;

  const files = unzipSync(bytes, {
    filter(file) {
      entryCount += 1;
      if (entryCount > MAX_XLSX_ENTRIES) {
        throw new Error('Planilha Excel excede o limite seguro de entradas internas.');
      }
      totalUncompressed += file.originalSize || 0;
      if (totalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES) {
        throw new Error('Planilha Excel excede o limite máximo seguro após descompactação.');
      }
      return (
        file.name === 'xl/sharedStrings.xml' ||
        file.name === 'xl/styles.xml' ||
        /^xl\/worksheets\/sheet\d+\.xml$/i.test(file.name)
      );
    },
  });

  const decoder = new TextDecoder('utf-8');

  // 1. Ler sharedStrings.xml (se existir)
  const sharedStrings: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const ssXml = decoder.decode(files['xl/sharedStrings.xml']);
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let combined = '';
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
        combined += decodeXmlEntities(tMatch[1]);
      }
      sharedStrings.push(combined);
    }
  }

  // 2. Detectar estilos de data em styles.xml
  const dateStyleIndexes = new Set<number>();
  if (files['xl/styles.xml']) {
    const stylesXml = decoder.decode(files['xl/styles.xml']);
    const customDateFmtIds = new Set<number>();
    const numFmtRegex = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]+)"/gi;
    let nfMatch: RegExpExecArray | null;
    while ((nfMatch = numFmtRegex.exec(stylesXml)) !== null) {
      const fmtId = Number(nfMatch[1]);
      const fmtCode = nfMatch[2].toLowerCase();
      if (/[dmy]/.test(fmtCode) && !/\[h\]|hh:mm:ss/.test(fmtCode)) {
        customDateFmtIds.add(fmtId);
      }
    }

    const cellXfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i);
    if (cellXfsMatch) {
      const xfRegex = /<xf\b([^>]*)\/?>/gi;
      let xfMatch: RegExpExecArray | null;
      let xfIdx = 0;
      while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
        const numFmtIdMatch = xfMatch[1].match(/numFmtId="(\d+)"/);
        if (numFmtIdMatch) {
          const id = Number(numFmtIdMatch[1]);
          if ((id >= 14 && id <= 22) || customDateFmtIds.has(id)) {
            dateStyleIndexes.add(xfIdx);
          }
        }
        xfIdx += 1;
      }
    }
  }

  // 3. Selecionar primeira planilha com dados
  const sheetNames = Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  if (sheetNames.length === 0) {
    throw new Error('Nenhuma aba de dados encontrada no arquivo Excel (.xlsx).');
  }

  for (const sheetName of sheetNames) {
    const sheetXml = decoder.decode(files[sheetName]);
    const rows: string[][] = [];
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
      const cells: string[] = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : cells.length;
        const typeMatch = attrs.match(/\bt="([^"]+)"/i);
        const styleMatch = attrs.match(/\bs="(\d+)"/i);
        const cellType = typeMatch ? typeMatch[1] : '';
        const styleIdx = styleMatch ? Number(styleMatch[1]) : -1;

        let val = '';
        if (cellType === 'inlineStr') {
          const tMatches = inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/gi) || [];
          val = tMatches
            .map((t) => decodeXmlEntities(t.replace(/<\/?t\b[^>]*>/gi, '')))
            .join('');
        } else {
          const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          if (cellType === 's') {
            val = sharedStrings[Number(rawV)] ?? '';
          } else if (cellType === 'b') {
            val = rawV === '1' ? 'true' : 'false';
          } else if (
            rawV &&
            styleIdx >= 0 &&
            dateStyleIndexes.has(styleIdx) &&
            /^\d+(?:\.\d+)?$/.test(rawV)
          ) {
            const serialDate = parseFlexibleDate(Number(rawV));
            val = serialDate || rawV;
          } else {
            val = rawV;
          }
        }

        while (cells.length < colIdx) {
          cells.push('');
        }
        cells[colIdx] = val.trim();
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }

    if (rows.length > 0) {
      return rows;
    }
  }

  return [];
}

// ============================================================================
// PARSER DE NOTA FISCAL ELETRÔNICA (NF-e / NFC-e XML)
// ============================================================================

function getXmlTagValue(xml: string, tagName: string): string {
  const regex = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tagName}>`, 'i');
  const match = xml.match(regex);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

export function isNfeXmlContent(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith('<') &&
    (/<infNFe\b/i.test(trimmed) || (/<NFe\b/i.test(trimmed) && /<det\b/i.test(trimmed)))
  );
}

function formatCnpjDisplay(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length !== 14) return raw.trim();
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

function mapNfePaymentCode(code: string): string {
  const clean = String(code || '').trim();
  switch (clean) {
    case '01':
      return 'Dinheiro';
    case '02':
      return 'Cheque';
    case '03':
      return 'Cartão de Crédito';
    case '04':
      return 'Cartão de Débito';
    case '05':
      return 'Crédito Loja';
    case '10':
      return 'Vale Alimentação';
    case '11':
      return 'Vale Refeição';
    case '15':
      return 'Boleto Bancário';
    case '17':
    case '20':
      return 'PIX';
    case '18':
      return 'Transferência / Carteira Digital';
    default:
      return '';
  }
}

function extractTimeFromIsoOrText(raw: string): string {
  const match = String(raw || '').match(/\b(\d{2}:\d{2})(?::\d{2})?/);
  return match ? match[1] : '';
}

export function parseNfeXml(params: {
  xmlText: string;
  sourceDocId: string;
  sourceFileName: string;
}): {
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
  receipt: ExtractedReceiptTransaction | null;
  warnings: string[];
} {
  const warnings: string[] = [];
  // Proteção XXE: rejeita explicitamente DOCTYPE / ENTITY
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(params.xmlText)) {
    throw new Error('Documento XML contém declarações externas não permitidas (DOCTYPE/ENTITY).');
  }

  const emitBlock = getXmlTagValue(params.xmlText, 'emit');
  const establishment =
    getXmlTagValue(emitBlock, 'xFant') || getXmlTagValue(emitBlock, 'xNome') || '';
  const cnpj = formatCnpjDisplay(getXmlTagValue(emitBlock, 'CNPJ'));

  const rawChNfe = getXmlTagValue(params.xmlText, 'chNFe');
  const infNfeIdMatch = params.xmlText.match(/infNFe[^>]*\bId=["']NFe(\d{44})["']/i);
  const accessKey = (rawChNfe.replace(/\D/g, '') || infNfeIdMatch?.[1] || '').slice(0, 44);

  const ideBlock = getXmlTagValue(params.xmlText, 'ide');
  const rawDate = getXmlTagValue(ideBlock, 'dhEmi') || getXmlTagValue(ideBlock, 'dEmi');
  const purchaseDate = parseFlexibleDate(rawDate);
  const purchaseTime = extractTimeFromIsoOrText(rawDate);

  const icmsTotBlock = getXmlTagValue(params.xmlText, 'ICMSTot');
  const documentTotal = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vNF'));
  const totalXmlDiscount = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vDesc'));
  const vOutro = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vOutro')) || 0;
  const vFrete = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vFrete')) || 0;
  const vSeg = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vSeg')) || 0;
  const computedFees = round2(Math.max(0, vOutro) + Math.max(0, vFrete) + Math.max(0, vSeg));
  const feesTotal = computedFees > 0 ? computedFees : null;

  const pagBlock = getXmlTagValue(params.xmlText, 'pag');
  const detPagBlock = getXmlTagValue(pagBlock, 'detPag') || pagBlock;
  const paymentMethod = mapNfePaymentCode(getXmlTagValue(detPagBlock, 'tPag'));

  const detRegex = /<(?:[a-zA-Z0-9_]+:)?det\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?det>/gi;
  const products: ExtractedProductItem[] = [];
  let detMatch: RegExpExecArray | null;
  let index = 0;
  let accumulatedItemDiscounts = 0;

  while ((detMatch = detRegex.exec(params.xmlText)) !== null) {
    index += 1;
    const prodBlock = getXmlTagValue(detMatch[1], 'prod') || detMatch[1];
    const xProd = getXmlTagValue(prodBlock, 'xProd');
    if (!xProd) continue;

    const uCom = getXmlTagValue(prodBlock, 'uCom');
    const qCom = parseSignedLocalizedAmount(getXmlTagValue(prodBlock, 'qCom'));
    const vUnCom = parseSignedLocalizedAmount(getXmlTagValue(prodBlock, 'vUnCom'));
    const vProd = parseSignedLocalizedAmount(getXmlTagValue(prodBlock, 'vProd'));
    const vDesc = parseSignedLocalizedAmount(getXmlTagValue(prodBlock, 'vDesc')) || 0;
    if (vDesc > 0) accumulatedItemDiscounts = round2(accumulatedItemDiscounts + vDesc);

    // Aplica desconto líquido da linha quando houver (ex.: promoção na nota)
    const effectiveLineTotal =
      vProd !== null && vDesc > 0 && vDesc < vProd ? round2(vProd - vDesc) : vProd;
    const effectiveUnitPrice =
      vDesc > 0 && qCom && qCom > 0 && effectiveLineTotal !== null
        ? round2(effectiveLineTotal / qCom)
        : vUnCom;

    const reconciled = reconcileUnitPriceAndTotal({
      quantity: qCom,
      unitPrice: effectiveUnitPrice,
      lineTotal: effectiveLineTotal,
    });

    const packaging = extractPackagingInfo(xProd, uCom);
    const missingFields = buildProductMissingFields({
      name: xProd,
      unitPrice: reconciled.unitPrice,
      quantity: reconciled.quantity,
      unit: packaging.unit,
      purchaseDate,
    });

    const categoryResult = classifyDescriptionDeterministic(xProd, 'Alimentação');

    products.push({
      id: `${params.sourceDocId}_prod_${index}`,
      sourceDocId: params.sourceDocId,
      sourceFileName: params.sourceFileName,
      name: xProd.slice(0, 180),
      brand: '', // NF-e raramente separa marca em tag dedicada — não inventamos marca
      quantity: reconciled.quantity,
      unit: packaging.unit,
      packageSize: packaging.packageSize,
      packageUnit: packaging.packageUnit,
      unitPrice: reconciled.unitPrice,
      lineTotal: reconciled.lineTotal,
      purchaseDate,
      establishment,
      category: categoryResult.category,
      confidence: missingFields.length === 0 ? 'alta' : 'media',
      missingFields,
      warnings: reconciled.warnings,
      isPossibleDuplicate: false,
      duplicateAction: 'create_new',
      included: true,
    });
  }

  if (products.length === 0) {
    warnings.push('Nenhum item (<det><prod>) encontrado neste XML de nota fiscal.');
  }

  const resolvedDiscount =
    totalXmlDiscount !== null && totalXmlDiscount > 0
      ? round2(totalXmlDiscount)
      : accumulatedItemDiscounts > 0
        ? round2(accumulatedItemDiscounts)
        : null;

  const receipt =
    products.length > 0 || (documentTotal !== null && documentTotal > 0)
      ? buildConsolidatedReceiptTransaction({
          sourceDocId: params.sourceDocId,
          sourceFileName: params.sourceFileName,
          establishment,
          cnpj,
          accessKey,
          purchaseDate,
          purchaseTime,
          documentTotal,
          discountTotal: resolvedDiscount,
          feesTotal,
          paymentMethod,
          products,
          warnings,
        })
      : null;

  return {
    establishment,
    cnpj,
    accessKey,
    purchaseDate,
    purchaseTime,
    documentTotal,
    discountTotal: resolvedDiscount,
    feesTotal,
    paymentMethod,
    products,
    receipt,
    warnings,
  };
}

// ============================================================================
// PARSER DE EXTRATO BANCÁRIO OFX / QFX (OFX 1.x SGML & OFX 2.x XML)
// ============================================================================

export function isOfxContent(text: string): boolean {
  return /<OFX>|<STMTTRN>|OFXHEADER:/i.test(text);
}

function readOfxTag(block: string, tag: string): string {
  // XML style <TAG>val</TAG>
  const xmlRegex = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i');
  const xmlMatch = block.match(xmlRegex);
  if (xmlMatch) return decodeXmlEntities(xmlMatch[1].trim());
  // SGML style <TAG>val\n
  const sgmlRegex = new RegExp(`<${tag}>([^<\\r\\n]+)`, 'i');
  const sgmlMatch = block.match(sgmlRegex);
  return sgmlMatch ? decodeXmlEntities(sgmlMatch[1].trim()) : '';
}

export function parseOfxStatement(params: {
  ofxText: string;
  sourceDocId: string;
  sourceFileName: string;
}): {
  institution: string;
  periodStart: string;
  periodEnd: string;
  openingBalance: number | null;
  statementBalance: number | null;
  expenses: ExtractedExpenseItem[];
  validation: StatementValidationSummary;
  warnings: string[];
} {
  const warnings: string[] = [];
  const org = readOfxTag(params.ofxText, 'ORG');
  const bankId = readOfxTag(params.ofxText, 'BANKID');
  const institution = org || (bankId ? `Banco ${bankId}` : '');

  const dtStartTag = parseFlexibleDate(readOfxTag(params.ofxText, 'DTSTART'));
  const dtEndTag = parseFlexibleDate(readOfxTag(params.ofxText, 'DTEND'));
  const ledgerBlockMatch = params.ofxText.match(/<(?:LEDGERBAL|AVAILBAL)>([\s\S]*?)(?:<\/(?:LEDGERBAL|AVAILBAL)>|$)/i);
  const statementBalance = ledgerBlockMatch
    ? parseSignedLocalizedAmount(readOfxTag(ledgerBlockMatch[1], 'BALAMT'))
    : null;

  const expenses: ExtractedExpenseItem[] = [];
  const trnRegex = /<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>|<\/BANKTRANLIST>|$))/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = trnRegex.exec(params.ofxText)) !== null) {
    const block = match[1];
    const trnType = readOfxTag(block, 'TRNTYPE').toUpperCase();
    const dtPosted = parseFlexibleDate(readOfxTag(block, 'DTPOSTED'));
    const trnAmt = parseSignedLocalizedAmount(readOfxTag(block, 'TRNAMT'));
    const fitId = readOfxTag(block, 'FITID').trim().slice(0, 100);
    const name = readOfxTag(block, 'NAME');
    const memo = readOfxTag(block, 'MEMO');
    const description = [name, memo]
      .filter((part, i, arr) => part && arr.indexOf(part) === i)
      .join(' — ')
      .trim();

    if (!description && trnAmt === null) continue;
    idx += 1;

    const isCredit =
      (trnAmt !== null && trnAmt > 0) ||
      (trnAmt === null && (trnType === 'CREDIT' || trnType === 'DEP' || trnType === 'INT'));
    const absAmount = trnAmt !== null ? round2(Math.abs(trnAmt)) : null;
    const missingFields: string[] = [];
    if (!description) missingFields.push('Descrição');
    if (absAmount === null || absAmount <= 0) missingFields.push('Valor');
    if (!dtPosted) missingFields.push('Data');

    expenses.push(
      buildClassifiedExpenseItem({
        id: `${params.sourceDocId}_exp_${idx}`,
        sourceDocId: params.sourceDocId,
        sourceFileName: params.sourceFileName,
        description: description || `Lançamento #${idx}`,
        amount: absAmount,
        date: dtPosted,
        rawMovementType: isCredit ? 'credito' : 'debito',
        institution,
        externalTransactionId: fitId || undefined,
        missingFields,
      })
    );
  }

  const dates = expenses
    .map((e) => e.date)
    .filter(Boolean)
    .sort();
  const periodStart = dtStartTag || dates[0] || '';
  const periodEnd = dtEndTag || dates[dates.length - 1] || '';

  if (expenses.length === 0) {
    warnings.push('Nenhuma transação (<STMTTRN>) encontrada no arquivo OFX.');
  }

  const validation = validateBankStatementIntegrity({
    expenses,
    openingBalance: null,
    closingBalance: statementBalance,
    pagesTotal: 1,
    pagesProcessed: 1,
  });

  return {
    institution,
    periodStart,
    periodEnd,
    openingBalance: null,
    statementBalance,
    expenses,
    validation,
    warnings,
  };
}

// ============================================================================
// CLASSIFICAÇÃO DETERMINÍSTICA, FILTROS ANTI-DUPLICIDADE E RECORRÊNCIAS
// ============================================================================

const INTERNAL_TRANSFER_PATTERNS = [
  /\bmesma titularidade\b/,
  /\bconta propria\b/,
  /\btransferencia entre contas\b/,
  /\btransf(?:erencia)? interna\b/,
  /\bpix proprio\b/,
  /\baplicacao\s+(?:cdb|rdb|poupanca|fundo|tesouro|lci|lca)\b/,
  /\bresgate\s+(?:cdb|rdb|poupanca|fundo|tesouro|lci|lca|automatico)\b/,
  /\bguardado\s+cofrinho\b/,
  /\bmovimentacao entre contas\b/,
];

const CARD_BILL_PAYMENT_PATTERNS = [
  /\bpag(?:amento|to)?\s+(?:de\s+)?fatura\b/,
  /\bfatura\s+(?:do\s+)?cartao\b/,
  /\bpagto\s+cartao\s+credito\b/,
  /\bdeb(?:ito)?\s+aut(?:omatico)?\s+fatura\b/,
  /\bliquidacao\s+fatura\b/,
];

const CATEGORY_RULES: Array<{
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  patterns: RegExp[];
}> = [
  {
    category: 'Moradia',
    confidence: 'alta',
    patterns: [
      /\baluguel\b/,
      /\bcondominio\b/,
      /\biptu\b/,
      /\benergia\b/,
      /\benel\b/,
      /\bcpfl\b/,
      /\bcemig\b/,
      /\blight\b/,
      /\bcelesc\b/,
      /\bcopel\b/,
      /\bequatorial\b/,
      /\bsabesp\b/,
      /\bsanepar\b/,
      /\bcedae\b/,
      /\bcopasa\b/,
      /\bconta de agua\b/,
      /\bconta de luz\b/,
      /\bgas encanado\b/,
      /\bcomgas\b/,
      /\bultragaz\b/,
      /\bfinanciamento imob/,
    ],
  },
  {
    category: 'Assinaturas',
    confidence: 'alta',
    patterns: [
      /\bnetflix\b/,
      /\bspotify\b/,
      /\bamazon prime\b/,
      /\bdisney\+?/,
      /\bhbo\b/,
      /\bmax\.com\b/,
      /\bgloboplay\b/,
      /\byoutube premium\b/,
      /\bicloud\b/,
      /\bapple\.com\/bill\b/,
      /\bgoogle one\b/,
      /\bchatgpt\b/,
      /\bassinatura\b/,
      /\bclaro\b/,
      /\bvivo\b/,
      /\btim\b/,
      /\boi fibra\b/,
      /\binternet\b/,
      /\bbanda larga\b/,
      /\btelefonia\b/,
    ],
  },
  {
    category: 'Alimentação',
    confidence: 'alta',
    patterns: [
      /\bsupermercado\b/,
      /\bmercado\b/,
      /\batacadao\b/,
      /\bassai\b/,
      /\bcarrefour\b/,
      /\bpao de acucar\b/,
      /\bextra\b/,
      /\bhortifruti\b/,
      /\bsacolao\b/,
      /\bacougue\b/,
      /\bpadaria\b/,
      /\brestaurante\b/,
      /\blanchonete\b/,
      /\bifood\b/,
      /\brappi\b/,
      /\barroz\b/,
      /\bfeijao\b/,
      /\bleite\b/,
      /\bcafe\b/,
      /\bcarne\b/,
      /\bfrango\b/,
      /\bovo\b/,
      /\bpao\b/,
      /\bqueijo\b/,
      /\boleo\b/,
      /\bacucar\b/,
      /\bmacarrao\b/,
    ],
  },
  {
    category: 'Transporte',
    confidence: 'alta',
    patterns: [
      /\bposto\b/,
      /\bcombustivel\b/,
      /\bgasolina\b/,
      /\betanol\b/,
      /\bdiesel\b/,
      /\bshell\b/,
      /\bipiranga\b/,
      /\bpetrobras\b/,
      /\buber\b/,
      /\b99app\b/,
      /\b99pop\b/,
      /\bmetro\b/,
      /\bonibus\b/,
      /\bbilhete unico\b/,
      /\bpedagio\b/,
      /\bsem parar\b/,
      /\bveloe\b/,
      /\bestacionamento\b/,
      /\boficina\b/,
      /\bipva\b/,
    ],
  },
  {
    category: 'Saúde',
    confidence: 'alta',
    patterns: [
      /\bfarmacia\b/,
      /\bdrogaria\b/,
      /\bdrogasil\b/,
      /\braia\b/,
      /\bpague menos\b/,
      /\bunimed\b/,
      /\bamil\b/,
      /\bsulamerica\b/,
      /\bbradesco saude\b/,
      /\bplano de saude\b/,
      /\bhospital\b/,
      /\bclinica\b/,
      /\blaboratorio\b/,
      /\bfleury\b/,
      /\bdentista\b/,
      /\bacademia\b/,
      /\bsmart fit\b/,
      /\bwellhub\b/,
      /\bgympass\b/,
    ],
  },
  {
    category: 'Educação',
    confidence: 'alta',
    patterns: [
      /\bescola\b/,
      /\bcolegio\b/,
      /\bfaculdade\b/,
      /\buniversidade\b/,
      /\bmensalidade escolar\b/,
      /\bcurso\b/,
      /\blivraria\b/,
      /\bpapelaria\b/,
      /\bmaterial escolar\b/,
      /\bidiom/,
      /\bingles\b/,
      /\balura\b/,
      /\budemy\b/,
    ],
  },
  {
    category: 'Vestuário',
    confidence: 'alta',
    patterns: [
      /\brenner\b/,
      /\briachuelo\b/,
      /\bc&a\b/,
      /\bzara\b/,
      /\bhering\b/,
      /\bcalcado/,
      /\broupa/,
      /\btenis\b/,
      /\bcentauro\b/,
      /\bnetshoes\b/,
      /\bmarisa\b/,
    ],
  },
  {
    category: 'Lazer',
    confidence: 'media',
    patterns: [
      /\bcinema\b/,
      /\bcinemark\b/,
      /\bteatro\b/,
      /\bingresso\b/,
      /\bshow\b/,
      /\bbar\b/,
      /\bviagem\b/,
      /\bhotel\b/,
      /\bairbnb\b/,
      /\bsteam\b/,
      /\bplaystation\b/,
      /\bxbox\b/,
    ],
  },
  {
    category: 'Serviços',
    confidence: 'media',
    patterns: [
      /\bseguro\b/,
      /\bcartorio\b/,
      /\bcorreios\b/,
      /\bmanutencao\b/,
      /\blavanderia\b/,
      /\bbarbearia\b/,
      /\bsalao\b/,
      /\bcontador\b/,
      /\bcontabilidade\b/,
      /\bservicos\b/,
      /\btarifa\b/,
    ],
  },
];

const RECURRENCE_KEYWORD_HINTS = [
  /\baluguel\b/,
  /\bcondominio\b/,
  /\binternet\b/,
  /\bfibra\b/,
  /\benergia\b/,
  /\benel\b|\bcpfl\b|\bcemig\b|\blight\b|\bcopel\b|\bequatorial\b/,
  /\bagua\b|\bsabesp\b|\bsanepar\b|\bcedae\b|\bcopasa\b/,
  /\bmensalidade\b/,
  /\bplano de saude\b|\bunimed\b|\bamil\b|\bsulamerica\b/,
  /\bnetflix\b|\bspotify\b|\bamazon prime\b|\bdisney\b|\bgloboplay\b|\bicloud\b|\byoutube premium\b/,
  /\bacademia\b|\bsmart fit\b/,
  /\bclaro\b|\bvivo\b|\btim\b|\boi\b/,
];

export function classifyDescriptionDeterministic(
  description: string,
  fallbackCategory: ExpenseSmartCategory = 'Outros gastos'
): {
  category: ExpenseSmartCategory;
  confidence: SmartImportConfidence;
  reason?: string;
} {
  const norm = normalizeTextKey(description);
  if (!norm) {
    return {
      category: fallbackCategory,
      confidence: 'baixa',
      reason: 'Descrição insuficiente para classificação automática.',
    };
  }

  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((re) => re.test(norm))) {
      return {
        category: rule.category,
        confidence: rule.confidence,
        reason: `Identificado por padrão de descrição (${rule.category}).`,
      };
    }
  }

  return {
    category: fallbackCategory,
    confidence: 'baixa',
    reason: 'Transação não identificada com segurança — revise a categoria antes de confirmar.',
  };
}

export function detectPaymentChannel(
  description: string
): ExtractedExpenseItem['paymentChannel'] {
  const norm = normalizeTextKey(description);
  if (/\bpix\b/.test(norm)) return 'PIX';
  if (/\bboleto\b|\btitulo\b|\bconv(?:enio)?\b|\btributo\b/.test(norm)) return 'Boleto';
  if (/\bcartao\b|\bcredito\b|\bmastercard\b|\bvisa\b|\belo\b|\bfatura\b|\bcompra no cartao\b/.test(norm))
    return 'Cartão';
  if (/\bted\b|\bdoc\b|\btransferencia\b|\btransf\b/.test(norm)) return 'Transferência';
  if (/\bdebito\b|\bdeb aut\b|\bcompra deb\b/.test(norm)) return 'Débito';
  return 'Outro';
}

export function extractInstallmentInfo(
  description: string
): { current: number; total: number } | null {
  const text = String(description || '');
  // Formatos explícitos: "PARC 02/10", "PARCELA 3 DE 12", "PC 04/06", "2 DE 12"
  const explicit = text.match(
    /\b(?:parc(?:ela)?\.?|pc\.?)\s*0?(\d{1,2})\s*(?:\/|de)\s*0?(\d{1,2})\b/i
  );
  const byDe = !explicit
    ? text.match(/\b0?(\d{1,2})\s+de\s+0?(\d{1,2})\s*(?:x|vezes|parcelas?)?\b/i)
    : null;
  // Formato de fatura de cartão no final da descrição: "LOJA XYZ 03/10" (evitando datas DD/MM comuns no início)
  const trailingCard =
    !explicit && !byDe
      ? text.match(/(?:^|\s)[-*]?\s*0?(\d{1,2})\/0?(\d{1,2})\s*$/)
      : null;

  const match = explicit || byDe || trailingCard;
  if (!match) return null;

  const current = parseInt(match[1], 10);
  const total = parseInt(match[2], 10);
  if (
    !Number.isFinite(current) ||
    !Number.isFinite(total) ||
    current < 1 ||
    total < 2 ||
    total > 72 ||
    current > total
  ) {
    return null;
  }
  return { current, total };
}

export function extractMerchantNameFromDescription(description: string): string {
  let clean = String(description || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  // Remove prefixos operacionais bancários comuns preservando o nome real do estabelecimento/beneficiário
  clean = clean
    .replace(
      /^(?:transfer[eê]ncia\s+(?:enviada|recebida)\s+(?:pelo\s+)?pix|pix\s+(?:enviado|recebido|qr\s*code|pagamento|transf(?:er[eê]ncia)?|debito|credito)|compra\s+(?:no\s+)?(?:d[eé]bito|cr[eé]dito|cart[aã]o|elo|visa|master(?:card)?)|pag(?:amento|to)?\s+(?:de\s+)?(?:boleto|conta|t[ií]tulo|fatura|pix|qr\s*code)|d[eé]b(?:ito)?\s+aut(?:om[aá]tico)?|ted\s+(?:enviada|recebida)|doc\s+(?:enviado|recebido)|saque\s+(?:24h|banco24horas|eletr[oô]nico)?|dep[oó]sito\s+(?:em\s+conta|identificado|pix)?|estorno\s+(?:de\s+compra|pix)?|reembolso)\b\s*[-–—:/|•]*\s*/i,
      ''
    )
    .replace(/\b(?:cnpj|cpf)\s*[:.]?\s*[\d./*-]+/gi, '')
    .replace(/\b\d{2}\/\d{2}(?:\/\d{2,4})?\s*(?:\d{2}:\d{2}(?::\d{2})?)?\b/g, '')
    .replace(/\s*[-–—|•]+\s*$/, '')
    .replace(/^[-–—|•\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (clean.length < 2) {
    return String(description || '').trim().slice(0, 120);
  }
  return clean.slice(0, 120);
}

export function detectMovementSubtype(params: {
  description: string;
  rawMovementType: 'debito' | 'credito';
  isInternalTransfer: boolean;
  isCardBillPayment: boolean;
  hasInstallment: boolean;
}): NonNullable<ExtractedExpenseItem['movementSubtype']> {
  if (params.isInternalTransfer) return 'transferencia_interna';
  if (params.isCardBillPayment) return 'fatura_cartao';

  const norm = normalizeTextKey(params.description);
  if (/\bestorno\b|\breembolso\b|\bdevolucao\b|\bcashback\b/.test(norm)) return 'estorno';
  if (params.rawMovementType === 'credito') {
    if (/\bsalario\b|\bproventos\b|\bfolha\b|\bpagamento salarial\b|\bremuneracao\b|\b13o\b|\bferias\b/.test(norm)) {
      return 'salario';
    }
    if (/\brendimento\b|\bjuros\b|\bdividendo\b|\bremuneracao cdi\b|\brentabilidade\b/.test(norm)) {
      return 'rendimento';
    }
    if (/\bpix\b/.test(norm)) return 'pix_recebido';
    if (/\bdeposito\b|\bdep dinheiro\b|\bdep cheque\b/.test(norm)) return 'deposito';
    return 'outro';
  }

  if (params.hasInstallment) return 'parcelamento';
  if (/\bsaque\b|\bbanco24horas\b|\bcaixa eletronico\b/.test(norm)) return 'saque';
  if (/\btarifa\b|\banuidade\b|\biof\b|\bencargo\b|\bjuros rotativo\b|\bmanutencao de conta\b|\bpacote de servicos\b/.test(norm)) {
    return 'tarifa';
  }
  if (/\bpix\b/.test(norm)) return 'pix_enviado';
  if (/\bboleto\b|\btitulo\b|\bconvenio\b|\bdarf\b|\bgru\b|\btributo\b|\bconta de\b/.test(norm)) {
    return 'boleto';
  }
  if (/\bcompra no credito\b|\bcartao credito\b|\bmastercard\b|\bvisa\b|\belo\b/.test(norm)) {
    return 'compra_credito';
  }
  if (/\bcompra no debito\b|\bcompra deb\b|\bdebito\b|\bdeb aut\b/.test(norm)) {
    return 'compra_debito';
  }
  return 'outro';
}

export function buildClassifiedExpenseItem(params: {
  id: string;
  sourceDocId: string;
  sourceFileName: string;
  description: string;
  amount: number | null;
  date: string;
  rawMovementType: 'debito' | 'credito';
  institution: string;
  missingFields: string[];
  explicitCategory?: string;
  externalTransactionId?: string;
  balanceAfter?: number | null;
}): ExtractedExpenseItem {
  const norm = normalizeTextKey(params.description);
  const isInternalTransfer = INTERNAL_TRANSFER_PATTERNS.some((re) => re.test(norm));
  const isCardBillPayment = CARD_BILL_PAYMENT_PATTERNS.some((re) => re.test(norm));
  const paymentChannel = detectPaymentChannel(params.description);
  const installment = extractInstallmentInfo(params.description);
  const merchantName = extractMerchantNameFromDescription(params.description);
  const cashflowDirection: 'entrada' | 'saida' =
    params.rawMovementType === 'credito' ? 'entrada' : 'saida';
  const movementSubtype = detectMovementSubtype({
    description: params.description,
    rawMovementType: params.rawMovementType,
    isInternalTransfer,
    isCardBillPayment,
    hasInstallment: Boolean(installment),
  });

  const movementType: ExtractedExpenseItem['movementType'] = isInternalTransfer
    ? 'transferencia'
    : isCardBillPayment
      ? 'pagamento_cartao'
      : params.rawMovementType;

  // Verifica se o arquivo já trouxe categoria explícita compatível
  let category: ExpenseSmartCategory = isInternalTransfer ? 'Transferências' : 'Outros gastos';
  let categoryConfidence: SmartImportConfidence = isInternalTransfer ? 'alta' : 'baixa';
  let categoryReason: string | undefined;

  if (params.explicitCategory) {
    const matched = matchExplicitSmartCategory(params.explicitCategory);
    if (matched) {
      category = matched;
      categoryConfidence = 'alta';
      categoryReason = 'Categoria informada no próprio arquivo importado.';
    }
  }

  if (categoryConfidence === 'baixa' && !isInternalTransfer && !isCardBillPayment) {
    if (movementSubtype === 'tarifa') {
      category = 'Serviços';
      categoryConfidence = 'alta';
      categoryReason = 'Tarifa ou encargo bancário identificado pela descrição.';
    } else if (movementSubtype === 'saque') {
      category = 'Outros gastos';
      categoryConfidence = 'media';
      categoryReason = 'Saque em dinheiro — confirme a destinação do gasto se desejar categorizar.';
    } else {
      const det = classifyDescriptionDeterministic(params.description, 'Outros gastos');
      category = det.category;
      categoryConfidence = det.confidence;
      categoryReason = det.reason;
    }
  }

  let included = true;
  let exclusionReason: string | undefined;

  if (params.rawMovementType === 'credito' && !isInternalTransfer && !isCardBillPayment) {
    included = false;
    exclusionReason =
      movementSubtype === 'estorno'
        ? 'Estorno/reembolso identificado no extrato (não contabilizado como nova despesa).'
        : 'Entrada/crédito no extrato (listada para confirmação rápida de renda).';
  } else if (isInternalTransfer) {
    included = false;
    exclusionReason = 'Transferência entre contas próprias ou aplicação (não é despesa).';
  } else if (isCardBillPayment) {
    included = false;
    exclusionReason =
      'Pagamento de fatura de cartão — desmarcado por padrão para não duplicar compras já detalhadas.';
  }

  const needsReview =
    params.missingFields.length > 0 ||
    (included && categoryConfidence === 'baixa') ||
    isCardBillPayment;

  const extractedCnpj = extractCnpjFromText(params.description);
  const estClass =
    !isInternalTransfer && !isCardBillPayment && params.rawMovementType !== 'credito'
      ? classifyEstablishmentLocally({
          text: params.description,
          establishment: merchantName || params.institution,
          cnpj: extractedCnpj,
        })
      : {
          division: 'nao_identificado' as const,
          confidence: 'baixa' as const,
          source: 'unclassified' as const,
          reason: '',
        };

  return {
    id: params.id,
    sourceDocId: params.sourceDocId,
    sourceFileName: params.sourceFileName,
    description: params.description.slice(0, 200),
    originalDescription: params.description.slice(0, 240),
    ...(merchantName ? { merchantName } : {}),
    amount: params.amount,
    date: params.date,
    movementType,
    cashflowDirection,
    movementSubtype,
    paymentChannel,
    institution: params.institution.slice(0, 120),
    ...(params.externalTransactionId
      ? { externalTransactionId: params.externalTransactionId.trim().slice(0, 100) }
      : {}),
    ...(installment
      ? { installmentCurrent: installment.current, installmentTotal: installment.total }
      : {}),
    ...(typeof params.balanceAfter === 'number' && Number.isFinite(params.balanceAfter)
      ? { balanceAfter: round2(params.balanceAfter) }
      : {}),
    ...(extractedCnpj ? { establishmentCnpj: extractedCnpj } : {}),
    establishmentDivision: estClass.division,
    classificationSource: estClass.source,
    classificationConfirmed: false,
    category,
    categoryConfidence,
    isAiSuggestion: false,
    categoryReason,
    needsReview,
    isInternalTransfer,
    isCardBillPayment,
    isPossibleDuplicate: false,
    exclusionReason,
    missingFields: params.missingFields,
    included,
  };
}

export function matchExplicitSmartCategory(raw: string): ExpenseSmartCategory | null {
  const norm = normalizeTextKey(raw);
  if (!norm) return null;
  if (norm.includes('supermercado') || norm.includes('hipermercado') || norm.includes('atacad')) return 'Supermercado';
  if (norm.includes('aliment') || norm.includes('mercado') || norm.includes('comida') || norm.includes('restaur')) return 'Alimentação';
  if (norm.includes('morad') || norm.includes('habit') || norm.includes('casa') || norm.includes('aluguel')) return 'Moradia';
  if (norm.includes('transp') || norm.includes('combust') || norm.includes('carro')) return 'Transporte';
  if (norm.includes('saud') || norm.includes('farmac') || norm.includes('medic') || norm.includes('higien')) return 'Saúde';
  if (norm.includes('educ') || norm.includes('estud') || norm.includes('curso')) return 'Educação';
  if (norm.includes('lazer') || norm.includes('entret') || norm.includes('viag')) return 'Lazer';
  if (norm.includes('vest') || norm.includes('roupa') || norm.includes('calcad')) return 'Vestuário';
  if (norm.includes('assinat') || norm.includes('stream') || norm.includes('comunic') || norm.includes('internet')) return 'Assinaturas';
  if (norm.includes('compr') || norm.includes('limpez') || norm.includes('loja') || norm.includes('varejo')) return 'Compras';
  if (norm.includes('contas e servic') || norm.includes('conta de')) return 'Contas e serviços';
  if (norm.includes('servic')) return 'Serviços';
  if (norm.includes('invest') || norm.includes('aplicac') || norm.includes('tesouro') || norm.includes('cdb')) return 'Investimentos';
  if (norm.includes('transf') || norm.includes('pix propri')) return 'Transferências';
  if (norm === 'outros') return 'Outros';
  if (norm.includes('outro') || norm.includes('divers')) return 'Outros gastos';
  return null;
}

export function normalizeRecurrenceKey(description: string): string {
  return normalizeTextKey(description)
    .replace(/\b\d{1,2}\/\d{2,4}\b/g, '')
    .replace(/\b(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\b/g, '')
    .replace(/\b\d{4,}\b/g, '')
    .replace(/\b(?:parc(?:ela)?\s*\d+\s*(?:de|\/)\s*\d+)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * Identifica despesas recorrentes repetidas nos documentos (ou contas típicas mensais)
 * e retorna candidatas com `confirmed: false` para confirmação explícita do cliente.
 */
export function detectRecurringExpenses(
  expenses: ExtractedExpenseItem[]
): {
  expenses: ExtractedExpenseItem[];
  recurrences: DetectedRecurrenceCandidate[];
} {
  const groups = new Map<string, ExtractedExpenseItem[]>();

  for (const exp of expenses) {
    if (exp.isInternalTransfer || exp.isCardBillPayment || exp.movementType === 'credito') {
      continue;
    }
    if (exp.amount === null || exp.amount <= 0) continue;
    const key = normalizeRecurrenceKey(exp.description);
    if (!key || key.length < 3) continue;
    const arr = groups.get(key) || [];
    arr.push(exp);
    groups.set(key, arr);
  }

  const recurrences: DetectedRecurrenceCandidate[] = [];
  const expenseToGroup = new Map<string, string>();

  let recIdx = 0;
  for (const [groupKey, groupItems] of groups.entries()) {
    const distinctMonths = new Set(
      groupItems.map((e) => (e.date ? e.date.slice(0, 7) : '')).filter(Boolean)
    );
    const matchesKnownRecurring = RECURRENCE_KEYWORD_HINTS.some((re) => re.test(groupKey));
    const isRepeatedAcrossMonths = distinctMonths.size >= 2;
    const isRepeatedOccurrences = groupItems.length >= 2 && (distinctMonths.size >= 2 || distinctMonths.size === 0);

    if (!isRepeatedAcrossMonths && !isRepeatedOccurrences && !matchesKnownRecurring) {
      continue;
    }

    const sorted = [...groupItems].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const amounts = sorted.map((e) => e.amount || 0).filter((v) => v > 0);
    const latest = sorted[sorted.length - 1];
    const avg = amounts.length > 0 ? round2(amounts.reduce((s, v) => s + v, 0) / amounts.length) : 0;

    recIdx += 1;
    const recId = `rec_${recIdx}_${groupKey.replace(/\s+/g, '_').slice(0, 28)}`;

    for (const item of sorted) {
      expenseToGroup.set(item.id, groupKey);
    }

    recurrences.push({
      id: recId,
      groupKey,
      label: latest.description,
      category: latest.category,
      institution: latest.institution,
      occurrencesCount: sorted.length,
      dates: sorted.map((e) => e.date).filter(Boolean),
      amounts,
      latestAmount: latest.amount || avg,
      averageAmount: avg,
      frequencyLabel:
        distinctMonths.size >= 2
          ? `Detectada em ${distinctMonths.size} meses distintos`
          : sorted.length >= 2
            ? `${sorted.length} ocorrências nos documentos`
            : 'Despesa típica mensal (aguardando confirmação)',
      confidence: distinctMonths.size >= 2 ? 'alta' : matchesKnownRecurring ? 'media' : 'baixa',
      confirmed: false, // Regra obrigatória: sempre solicitar confirmação antes de virar recorrente
      expenseIds: sorted.map((e) => e.id),
    });
  }

  const annotatedExpenses = expenses.map((exp) => {
    const gKey = expenseToGroup.get(exp.id);
    return gKey ? { ...exp, recurrenceGroupKey: gKey } : exp;
  });

  return { expenses: annotatedExpenses, recurrences };
}

/**
 * Deduplica transações dentro do lote (inclusive entre extratos diferentes) e contra
 * lançamentos já cadastrados usando:
 * 1) Identificador único de transação bancária (FITID / código externo), quando disponível;
 * 2) Assinatura contextual (descrição normalizada + canal + data + valor + parcela) — nunca
 *    apenas valor e data, para preservar compras legítimas diferentes no mesmo dia.
 */
export function deduplicateExpenses(
  expenses: ExtractedExpenseItem[],
  existingItems: BasketItem[] = []
): ExtractedExpenseItem[] {
  const seenExternalIds = new Map<string, string>();
  // Contagem por assinatura contextual separada por documento:
  // Preserva 2 compras legítimas idênticas no mesmo dia dentro do MESMO extrato (ex.: 2 corridas Uber de R$ 18,90),
  // enquanto remove duplicidades quando dois extratos com período sobreposto são enviados juntos!
  const priorDocsCountBySig = new Map<string, { maxCount: number; fileName: string }>();
  const currentDocCountByKey = new Map<string, number>();
  const seenDocIdsOrder = new Map<string, number>();
  let docOrderSeq = 0;

  for (const exp of expenses) {
    if (!seenDocIdsOrder.has(exp.sourceDocId)) {
      docOrderSeq += 1;
      seenDocIdsOrder.set(exp.sourceDocId, docOrderSeq);
    }
  }

  // Pré-calcula a contagem de cada assinatura por documento na ordem de aparição
  const perDocSigCounts = new Map<string, Map<string, number>>();
  const buildContextualSig = (exp: ExtractedExpenseItem): string => {
    const instPart = exp.installmentTotal
      ? `${exp.installmentCurrent || 0}/${exp.installmentTotal}`
      : 'avista';
    return `${normalizeTextKey(exp.description)}||${exp.date || 'nodate'}||${exp.amount ?? 'noamt'}||${exp.movementType}||${exp.paymentChannel || 'Outro'}||${instPart}`;
  };

  const existingByExternalId = new Map<string, BasketItem>();
  const existingByContext = new Map<string, BasketItem[]>();

  for (const item of existingItems) {
    if (item.isArchived) continue;
    if (item.externalTransactionId) {
      existingByExternalId.set(item.externalTransactionId.trim(), item);
    }
    const keys = new Set<string>();
    const ctxKey = normalizeRecurrenceKey(item.supplierName || item.name);
    if (ctxKey) keys.add(ctxKey);
    const nameKey = normalizeRecurrenceKey(item.name);
    if (nameKey) keys.add(nameKey);
    for (const k of keys) {
      const arr = existingByContext.get(k) || [];
      arr.push(item);
      existingByContext.set(k, arr);
    }
  }

  const matchedExistingIdsUsed = new Set<string>();
  let activeDocId: string | null = null;
  const finalizeDocCountsIntoPrior = (finishedDocId: string) => {
    const docMap = perDocSigCounts.get(finishedDocId);
    if (!docMap) return;
    for (const [sig, count] of docMap.entries()) {
      const existing = priorDocsCountBySig.get(sig);
      if (!existing || count > existing.maxCount) {
        const sample = expenses.find((e) => e.sourceDocId === finishedDocId);
        priorDocsCountBySig.set(sig, {
          maxCount: count,
          fileName: sample?.sourceFileName || 'extrato anterior',
        });
      }
    }
  };

  return expenses.map((exp) => {
    if (activeDocId !== null && activeDocId !== exp.sourceDocId) {
      finalizeDocCountsIntoPrior(activeDocId);
    }
    activeDocId = exp.sourceDocId;

    const extId = exp.externalTransactionId?.trim();
    if (extId) {
      // 1a. FITID / ID bancário já registrado no banco de dados
      const existingById = existingByExternalId.get(extId);
      if (existingById) {
        return {
          ...exp,
          isPossibleDuplicate: true,
          matchedExistingItemId: existingById.id,
          included: false,
          duplicateReason: `Identificador bancário (${extId}) já importado anteriormente.`,
          exclusionReason: `Transação já importada anteriormente (ID ${extId} — "${existingById.name}").`,
        };
      }
      // 1b. FITID / ID bancário repetido dentro do mesmo lote ou em dois extratos enviados juntos
      const priorSource = seenExternalIds.get(extId);
      if (priorSource) {
        return {
          ...exp,
          isPossibleDuplicate: true,
          included: false,
          duplicateReason: `Mesmo identificador bancário (${extId}) presente em "${priorSource}".`,
          exclusionReason: `Transação duplicada detectada pelo identificador bancário (${extId}).`,
        };
      }
      seenExternalIds.set(extId, exp.sourceFileName);
    }

    // 2. Comparação contextual consciente de contagem entre documentos sobrepostos
    const sig = buildContextualSig(exp);
    const docSigKey = `${exp.sourceDocId}::${sig}`;
    const occurrenceInThisDoc = (currentDocCountByKey.get(docSigKey) || 0) + 1;
    currentDocCountByKey.set(docSigKey, occurrenceInThisDoc);

    let docMap = perDocSigCounts.get(exp.sourceDocId);
    if (!docMap) {
      docMap = new Map<string, number>();
      perDocSigCounts.set(exp.sourceDocId, docMap);
    }
    docMap.set(sig, occurrenceInThisDoc);

    const priorOverlap = priorDocsCountBySig.get(sig);
    if (priorOverlap && occurrenceInThisDoc <= priorOverlap.maxCount) {
      if (!extId) {
        const reason = `Movimentação já presente em outro extrato enviado ("${priorOverlap.fileName}").`;
        return {
          ...exp,
          isPossibleDuplicate: true,
          included: false,
          duplicateReason: reason,
          exclusionReason: reason,
        };
      }
    }

    // 3. Comparação contextual contra lançamentos já cadastrados no perfil (1-para-1 para não bloquear compras repetidas no mesmo dia)
    const candidates = existingByContext.get(normalizeRecurrenceKey(exp.description)) || [];
    const existingMatch = candidates.find(
      (cand) =>
        !matchedExistingIdsUsed.has(cand.id) &&
        exp.amount !== null &&
        Math.abs(cand.monthlySpend - exp.amount) <= 0.05 &&
        Boolean(exp.date) &&
        cand.currentPriceDate === exp.date &&
        !(extId && cand.externalTransactionId && cand.externalTransactionId !== extId)
    );
    if (existingMatch) {
      matchedExistingIdsUsed.add(existingMatch.id);
      const reason = `Já registrado anteriormente como "${existingMatch.name}" na mesma data e valor.`;
      return {
        ...exp,
        isPossibleDuplicate: true,
        matchedExistingItemId: existingMatch.id,
        included: false,
        duplicateReason: reason,
        exclusionReason: reason,
      };
    }

    return exp;
  });
}

/**
 * Verifica duplicidades de produtos no lote e contra cesta/histórico existentes.
 * Não duplica produtos já existentes: oferece atualizar preço ou pular.
 */
export function reconcileProductsWithExisting(
  products: ExtractedProductItem[],
  existingItems: BasketItem[] = [],
  existingPrices: PriceRecord[] = []
): ExtractedProductItem[] {
  // Ignora compras gerais não detalhadas e itens arquivados para nunca misturar compra geral com produto individual
  const activeDetailedExisting = existingItems.filter(
    (i) => !i.isArchived && resolveBasketItemDetailLevel(i) === 'detailed_product'
  );
  const existingByStrictKey = new Map<string, BasketItem>();

  for (const item of activeDetailedExisting) {
    const strictKey = buildStrictPriceComparisonKey({
      name: item.name,
      canonicalProductKey: item.canonicalProductKey,
      brand: item.brand,
      productVariant: item.productVariant,
      packageSize: item.packageSize,
      packageUnit: item.packageUnit,
      unit: item.unit,
    });
    if (!existingByStrictKey.has(strictKey)) {
      existingByStrictKey.set(strictKey, item);
    }
  }

  const existingQuoteSigs = new Set<string>();
  for (const pr of existingPrices) {
    const quoteSig = `${pr.itemId}||${pr.referenceDate}||${round2(pr.price)}`;
    existingQuoteSigs.add(quoteSig);
  }

  const seenInBatch = new Set<string>();

  return products.map((prod) => {
    const canonical = normalizeCanonicalProduct(prod.name, prod.packageSize, prod.packageUnit);
    const estClass = classifyEstablishmentLocally({ establishment: prod.establishment });
    const prodCat = classifyProductCategory(
      prod.name,
      estClass.division !== 'nao_identificado' ? estClass.division : undefined
    );

    const enrichedProd: ExtractedProductItem = {
      ...prod,
      canonicalProductKey: prod.canonicalProductKey || canonical.canonicalProductKey,
      canonicalProductLabel: prod.canonicalProductLabel || canonical.canonicalLabel,
      productVariant: prod.productVariant || canonical.productVariant,
      establishmentDivision: prod.establishmentDivision || prodCat.division,
      productCategory: prod.productCategory || prodCat.productCategory,
    };

    const exactBatchSig = `${normalizeTextKey(enrichedProd.name)}||${normalizeTextKey(enrichedProd.brand)}||${normalizeTextKey(enrichedProd.productVariant || '')}||${enrichedProd.purchaseDate}||${enrichedProd.unitPrice ?? 'na'}||${enrichedProd.quantity ?? 'na'}||${normalizeTextKey(enrichedProd.establishment)}`;
    if (seenInBatch.has(exactBatchSig)) {
      return {
        ...enrichedProd,
        isPossibleDuplicate: true,
        duplicateAction: 'skip',
        included: false,
        warnings: [
          ...enrichedProd.warnings,
          'Item idêntico duplicado neste mesmo lote de importação.',
        ],
      };
    }
    seenInBatch.add(exactBatchSig);

    // Comparação estrita por produto canônico + variante + marca + embalagem/unidade (nunca mistura marcas, variantes ou tamanhos diferentes)
    const strictKey = buildStrictPriceComparisonKey({
      name: enrichedProd.name,
      canonicalProductKey: enrichedProd.canonicalProductKey,
      brand: enrichedProd.brand,
      productVariant: enrichedProd.productVariant,
      packageSize: enrichedProd.packageSize,
      packageUnit: enrichedProd.packageUnit,
      unit: enrichedProd.unit,
    });

    const exactMatch =
      existingByStrictKey.get(strictKey) ||
      activeDetailedExisting.find((item) =>
        areProductsStrictlyPriceComparable(
          {
            name: item.name,
            canonicalProductKey: item.canonicalProductKey,
            brand: item.brand,
            productVariant: item.productVariant,
            packageSize: item.packageSize,
            packageUnit: item.packageUnit,
            unit: item.unit,
          },
          {
            name: enrichedProd.name,
            canonicalProductKey: enrichedProd.canonicalProductKey,
            brand: enrichedProd.brand,
            productVariant: enrichedProd.productVariant,
            packageSize: enrichedProd.packageSize,
            packageUnit: enrichedProd.packageUnit,
            unit: enrichedProd.unit,
          }
        )
      );

    if (exactMatch) {
      const quoteSig = `${exactMatch.id}||${enrichedProd.purchaseDate}||${enrichedProd.unitPrice !== null ? round2(enrichedProd.unitPrice) : 'na'}`;
      const isExactSameQuote =
        existingQuoteSigs.has(quoteSig) ||
        (enrichedProd.purchaseDate &&
          exactMatch.currentPriceDate === enrichedProd.purchaseDate &&
          enrichedProd.unitPrice !== null &&
          Math.abs(exactMatch.currentPrice - enrichedProd.unitPrice) <= 0.01);

      return {
        ...enrichedProd,
        isPossibleDuplicate: true,
        matchedExistingItemId: exactMatch.id,
        matchedExistingItemName: exactMatch.name,
        duplicateAction: isExactSameQuote ? 'skip' : 'update_price',
        included: !isExactSameQuote,
        warnings: [
          ...enrichedProd.warnings,
          isExactSameQuote
            ? `Cotação já registrada para "${exactMatch.name}" nesta mesma data e valor.`
            : `Produto compatível já existe na cesta ("${exactMatch.name}") — ao confirmar, atualizará o histórico de preços mantendo a comparação estrita de marca e embalagem.`,
        ],
      };
    }

    return enrichedProd;
  });
}

export function normalizeProductMatchKey(name: string, unit?: string): string {
  return `${normalizeTextKey(name)}||${normalizeTextKey(normalizeUnitCode(unit || ''))}`;
}

// ============================================================================
// PARSER INTELIGENTE DE PLANILHAS (CSV / EXCEL) — PRODUTOS, EXTRATOS E SALÁRIOS
// ============================================================================

export function parseCsvToMatrix(text: string): string[][] {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  // Analisa até 25 linhas iniciais para detectar o delimitador real da tabela
  // (bancos brasileiros frequentemente colocam 3 a 10 linhas de metadados antes do cabeçalho real)
  const sample = lines.slice(0, 25);
  let semiScore = 0;
  let commaScore = 0;
  let tabScore = 0;
  for (const line of sample) {
    const sc = (line.match(/;/g) || []).length;
    const cc = (line.match(/,/g) || []).length;
    const tc = (line.match(/\t/g) || []).length;
    if (sc >= 2) semiScore += sc + 2;
    if (cc >= 2) commaScore += cc + 1;
    if (tc >= 2) tabScore += tc + 2;
  }
  const delimiter =
    tabScore > semiScore && tabScore > commaScore
      ? '\t'
      : semiScore >= commaScore && semiScore > 0
        ? ';'
        : commaScore > 0
          ? ','
          : ';';

  return lines.map((line) => parseCsvLine(line, delimiter));
}

function findHeaderIndex(headersNorm: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headersNorm.findIndex((h) => h === cand || h.includes(cand));
    if (idx >= 0) return idx;
  }
  return -1;
}

function locateSpreadsheetHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length - 1, 25);
  let bestIdx = 0;
  let bestScore = -1;

  const headerTokens = [
    'data',
    'dt',
    'descricao',
    'historico',
    'lancamento',
    'transacao',
    'valor',
    'debito',
    'credito',
    'saldo',
    'tipo',
    'categoria',
    'produto',
    'item',
    'preco',
    'quantidade',
    'salario',
    'bruto',
    'liquido',
    'estabelecimento',
    'documento',
  ];

  for (let i = 0; i <= limit; i++) {
    const row = rows[i];
    if (!row || row.length < 2) continue;
    const normCells = row.map((c) => normalizeTextKey(c)).filter(Boolean);
    if (normCells.length < 2) continue;

    let score = 0;
    for (const cell of normCells) {
      if (headerTokens.some((tok) => cell === tok || cell.includes(tok))) {
        score += cell.length <= 24 ? 3 : 1;
      }
      // Penaliza linhas que já parecem dados (datas ou números formatados)
      if (/^\d{2}\/\d{2}\/\d{2,4}$/.test(cell) || /^\d+[.,]\d{2}$/.test(cell)) {
        score -= 4;
      }
    }

    if (score > bestScore && score >= 4) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

export function parseSpreadsheetMatrix(params: {
  rows: string[][];
  sourceDocId: string;
  sourceFileName: string;
  fileFormat: 'csv' | 'excel';
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
}): {
  documentType: SmartImportDocumentType;
  institution?: string;
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  salaries: ExtractedSalaryEntry[];
  periodStart?: string;
  periodEnd?: string;
  openingBalance?: number | null;
  statementBalance?: number | null;
  validation?: StatementValidationSummary;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!params.rows || params.rows.length < 2) {
    return {
      documentType: 'desconhecido',
      products: [],
      expenses: [],
      salaries: [],
      warnings: ['A planilha não contém linhas de dados suficientes após o cabeçalho.'],
    };
  }

  const headerRowIdx = locateSpreadsheetHeaderRow(params.rows);
  const metadataRows = params.rows.slice(0, headerRowIdx);
  const headersNorm = params.rows[headerRowIdx].map((h) => normalizeTextKey(h));
  const dataRows = params.rows.slice(headerRowIdx + 1);

  const metadataText = metadataRows.map((r) => r.join(' ')).join('\n');
  const detectedMetaInstitution = detectBrazilianInstitution(metadataText);
  let metaOpeningBalance = extractOpeningBalanceFromText(metadataText);
  let metaClosingBalance = extractClosingBalanceFromText(metadataText);

  const hasSalaryCols =
    findHeaderIndex(headersNorm, ['salario', 'remuneracao', 'holerite', 'contracheque', 'rendimento', 'bruto', 'liquido']) >= 0;
  const hasProductCols =
    findHeaderIndex(headersNorm, ['produto', 'item', 'mercadoria', 'preco unitario', 'preco pago', 'estabelecimento', 'supermercado', 'marca', 'quantidade', 'unidade']) >= 0;
  const hasStatementCols =
    findHeaderIndex(headersNorm, ['historico', 'transacao', 'lancamento', 'descricao', 'extrato', 'debito', 'credito', 'movimentacao', 'saldo']) >= 0;

  let detectedKind: 'produtos' | 'despesas' | 'salarios';
  if (params.hint && params.hint !== 'auto') {
    detectedKind = params.hint;
  } else if (hasSalaryCols && !hasProductCols) {
    detectedKind = 'salarios';
  } else if (hasProductCols && !hasStatementCols) {
    detectedKind = 'produtos';
  } else if (hasStatementCols) {
    detectedKind = 'despesas';
  } else if (hasProductCols) {
    detectedKind = 'produtos';
  } else {
    detectedKind = 'despesas';
    warnings.push('Cabeçalhos não padronizados — colunas interpretadas com atenção redobrada. Confira antes de salvar.');
  }

  if (detectedKind === 'salarios') {
    const colDate = findHeaderIndex(headersNorm, ['data', 'competencia', 'mes', 'referencia']);
    const colGross = findHeaderIndex(headersNorm, ['bruto', 'salario bruto', 'renda bruta']);
    const colNet = findHeaderIndex(headersNorm, ['liquido', 'salario liquido', 'renda liquida']);
    const colVal = findHeaderIndex(headersNorm, ['salario', 'renda', 'valor', 'remuneracao', 'total']);
    const colType = findHeaderIndex(headersNorm, ['tipo', 'natureza']);
    const colSource = findHeaderIndex(headersNorm, ['fonte', 'empresa', 'empregador', 'origem', 'pagador']);

    const salaries: ExtractedSalaryEntry[] = [];
    dataRows.forEach((row, idx) => {
      if (row.every((c) => !c.trim())) return;
      const refDate = colDate >= 0 ? parseFlexibleDate(row[colDate]) : '';
      const gross = colGross >= 0 ? parseSignedLocalizedAmount(row[colGross]) : null;
      const net = colNet >= 0 ? parseSignedLocalizedAmount(row[colNet]) : null;
      const generic = colVal >= 0 ? parseSignedLocalizedAmount(row[colVal]) : null;

      const rawType = colType >= 0 ? normalizeTextKey(row[colType]) : '';
      let salaryKind: SalaryValueKind = 'nao_identificado';
      let amount: number | null = null;
      if (net !== null && net > 0) {
        salaryKind = 'liquido';
        amount = net;
      } else if (gross !== null && gross > 0) {
        salaryKind = 'bruto';
        amount = gross;
      } else if (generic !== null && generic > 0) {
        amount = generic;
        if (rawType.includes('brut')) salaryKind = 'bruto';
        else if (rawType.includes('liquid')) salaryKind = 'liquido';
      }

      if (amount === null && !refDate) return;

      const missingFields: string[] = [];
      if (amount === null || amount <= 0) missingFields.push('Valor salarial');
      if (!refDate) missingFields.push('Data de referência');
      if (salaryKind === 'nao_identificado') missingFields.push('Identificação bruto ou líquido');

      salaries.push({
        id: `${params.sourceDocId}_sal_${idx + 1}`,
        slot: 'intermediario',
        sourceDocId: params.sourceDocId,
        sourceFileName: params.sourceFileName,
        amount,
        grossAmount: gross,
        netAmount: net,
        referenceDate: refDate,
        salaryKind,
        source: (colSource >= 0 ? row[colSource] : '') || params.sourceFileName,
        confidence: missingFields.length === 0 ? 'alta' : 'media',
        missingFields,
      });
    });

    return {
      documentType: 'contracheque_planilha',
      products: [],
      expenses: [],
      salaries,
      warnings,
    };
  }

  if (detectedKind === 'produtos') {
    const colName = findHeaderIndex(headersNorm, ['produto', 'item', 'nome', 'descricao', 'mercadoria']);
    const colBrand = findHeaderIndex(headersNorm, ['marca', 'fabricante']);
    const colQty = findHeaderIndex(headersNorm, ['quantidade', 'qtd', 'qtde', 'quant']);
    const colUnit = findHeaderIndex(headersNorm, ['unidade', 'unid', 'medida', 'embalagem', 'peso']);
    const colUnitPrice = findHeaderIndex(headersNorm, ['preco unitario', 'valor unitario', 'preco atual', 'preco pago', 'preco', 'unitario']);
    const colTotal = findHeaderIndex(headersNorm, ['total', 'valor total', 'gasto mensal', 'gasto', 'subtotal']);
    const colDate = findHeaderIndex(headersNorm, ['data', 'data compra', 'data preco atual', 'compra']);
    const colStore = findHeaderIndex(headersNorm, ['estabelecimento', 'mercado', 'supermercado', 'fornecedor', 'loja', 'local']);
    const colCat = findHeaderIndex(headersNorm, ['categoria', 'grupo']);

    const products: ExtractedProductItem[] = [];
    dataRows.forEach((row, idx) => {
      if (row.every((c) => !c.trim())) return;
      const name = (colName >= 0 ? row[colName] : row[0] || '').trim();
      if (!name) return;

      const brand = (colBrand >= 0 ? row[colBrand] : '').trim();
      const rawQty = colQty >= 0 ? parseSignedLocalizedAmount(row[colQty]) : null;
      const rawUnit = colUnit >= 0 ? row[colUnit].trim() : '';
      const rawUnitPrice = colUnitPrice >= 0 ? parseSignedLocalizedAmount(row[colUnitPrice]) : null;
      const rawTotal = colTotal >= 0 ? parseSignedLocalizedAmount(row[colTotal]) : null;
      const purchaseDate = colDate >= 0 ? parseFlexibleDate(row[colDate]) : '';
      const establishment = (colStore >= 0 ? row[colStore] : '').trim();
      const explicitCat = colCat >= 0 ? matchExplicitSmartCategory(row[colCat]) : null;

      // Só assume qty = 1 se existir preço unitário sem total divergente; caso contrário deixa claro se quantidade faltou
      const resolvedQty =
        rawQty !== null && rawQty > 0
          ? rawQty
          : rawUnitPrice !== null && rawTotal !== null && rawUnitPrice > 0
            ? round2(rawTotal / rawUnitPrice)
            : rawUnitPrice !== null
              ? 1
              : null;

      const reconciled = reconcileUnitPriceAndTotal({
        quantity: resolvedQty,
        unitPrice: rawUnitPrice !== null && rawUnitPrice > 0 ? rawUnitPrice : null,
        lineTotal: rawTotal !== null && rawTotal > 0 ? rawTotal : null,
      });

      const packaging = extractPackagingInfo(name, rawUnit);
      const missingFields = buildProductMissingFields({
        name,
        unitPrice: reconciled.unitPrice,
        quantity: reconciled.quantity,
        unit: packaging.unit,
        purchaseDate,
      });

      const category =
        explicitCat || classifyDescriptionDeterministic(name, 'Alimentação').category;

      products.push({
        id: `${params.sourceDocId}_prod_${idx + 1}`,
        sourceDocId: params.sourceDocId,
        sourceFileName: params.sourceFileName,
        name: name.slice(0, 180),
        brand: brand.slice(0, 100),
        quantity: reconciled.quantity,
        unit: packaging.unit,
        packageSize: packaging.packageSize,
        packageUnit: packaging.packageUnit,
        unitPrice: reconciled.unitPrice,
        lineTotal: reconciled.lineTotal,
        purchaseDate,
        establishment: establishment.slice(0, 140),
        category,
        confidence: missingFields.length === 0 ? 'alta' : 'media',
        missingFields,
        warnings: reconciled.warnings,
        isPossibleDuplicate: false,
        duplicateAction: 'create_new',
        included: true,
      });
    });

    return {
      documentType: params.fileFormat === 'excel' ? 'lista_produtos_excel' : 'lista_produtos_csv',
      products,
      expenses: [],
      salaries: [],
      warnings,
    };
  }

  // Extrato bancário / Planilha de despesas
  const colDate = findHeaderIndex(headersNorm, ['data', 'dt', 'dia', 'lancamento data', 'vencimento']);
  const colDesc = findHeaderIndex(headersNorm, ['descricao', 'historico', 'lancamento', 'estabelecimento', 'memo', 'titulo', 'nome', 'despesa']);
  const colDebit = findHeaderIndex(headersNorm, ['debito', 'saida', 'saidas']);
  const colCredit = findHeaderIndex(headersNorm, ['credito', 'entrada', 'entradas']);
  const colAmount = findHeaderIndex(headersNorm, ['valor', 'quantia', 'montante', 'total', 'preco']);
  const colType = findHeaderIndex(headersNorm, ['tipo', 'natureza', 'movimentacao', 'operacao']);
  const colInst = findHeaderIndex(headersNorm, ['instituicao', 'banco', 'origem', 'conta', 'cartao']);
  const colCat = findHeaderIndex(headersNorm, ['categoria', 'grupo']);
  const colBalance = findHeaderIndex(headersNorm, ['saldo', 'saldo final', 'saldo apos', 'balance']);
  const colTxId = findHeaderIndex(headersNorm, ['identificador', 'fitid', 'codigo transacao', 'id transacao', 'autenticacao', 'nsu', 'documento']);

  const ignoredMap = new Map<string, number>();
  const bumpIgnored = (reason: string) => {
    ignoredMap.set(reason, (ignoredMap.get(reason) || 0) + 1);
  };
  if (metadataRows.length > 0) {
    ignoredMap.set('Cabeçalho / metadados da conta', metadataRows.length);
  }

  const hasNegativeInSheet =
    colAmount >= 0 &&
    dataRows.some((r) => {
      const v = parseSignedLocalizedAmount(r[colAmount]);
      return v !== null && v < 0;
    });

  const expenses: ExtractedExpenseItem[] = [];
  let lastBalance: number | null = null;
  dataRows.forEach((row, idx) => {
    if (row.every((c) => !c.trim())) return;
    const desc = (colDesc >= 0 ? row[colDesc] : row[1] || row[0] || '').trim();
    const rowJoined = row.join(' ').trim();
    const normDesc = normalizeTextKey(desc || rowJoined);

    const rowBalance = colBalance >= 0 ? parseSignedLocalizedAmount(row[colBalance]) : null;
    const genericVal = colAmount >= 0 ? parseSignedLocalizedAmount(row[colAmount]) : null;

    // Ignora linhas de saldo anterior/do dia/final ou totais dentro da tabela, aproveitando o valor para validação matemática
    const rowTextForBalanceCheck = normalizeTextKey(
      row
        .filter((_, colIdx) => colIdx !== colDate && colIdx !== colBalance && colIdx !== colAmount)
        .join(' ')
    );
    const isOpeningBalanceRow =
      /^saldo\s+(anterior|inicial|transportado)\b/.test(normDesc) ||
      (/\bsaldo\s+(anterior|inicial|transportado)\b/.test(rowTextForBalanceCheck) &&
        genericVal === null);
    if (isOpeningBalanceRow) {
      const bal = rowBalance ?? genericVal;
      if (bal !== null && metaOpeningBalance === null) metaOpeningBalance = round2(bal);
      bumpIgnored('Saldo anterior / inicial');
      return;
    }
    const isClosingOrDailyBalanceRow =
      /^saldo\s+(final|atual|disponivel|do dia|do periodo|em conta|total)\b/.test(normDesc) ||
      (/\bsaldo\s+(final|atual|disponivel|do dia|do periodo|em conta|total)\b/.test(
        rowTextForBalanceCheck
      ) &&
        genericVal === null);
    if (isClosingOrDailyBalanceRow) {
      const bal = rowBalance ?? genericVal;
      if (bal !== null) {
        metaClosingBalance = round2(bal);
        lastBalance = round2(bal);
      }
      bumpIgnored('Saldo do dia / final');
      return;
    }
    if (/^(total|subtotal|resumo)\b/.test(normDesc) && !/\bposto\b|\bsupermercado\b|\bloja\b/.test(normDesc)) {
      bumpIgnored('Linha de total / resumo');
      return;
    }

    const date = colDate >= 0 ? parseFlexibleDate(row[colDate]) : parseFlexibleDate(row[0]);
    const inst = (colInst >= 0 ? row[colInst] : '').trim() || detectedMetaInstitution;
    const explicitCat = colCat >= 0 ? row[colCat] : '';
    const txId = colTxId >= 0 ? String(row[colTxId] || '').trim() : '';
    if (rowBalance !== null) lastBalance = round2(rowBalance);

    let amount: number | null = null;
    let rawMovementType: 'debito' | 'credito' = 'debito';

    const debitVal = colDebit >= 0 ? parseSignedLocalizedAmount(row[colDebit]) : null;
    const creditVal = colCredit >= 0 ? parseSignedLocalizedAmount(row[colCredit]) : null;

    if (debitVal !== null && debitVal !== 0) {
      amount = round2(Math.abs(debitVal));
      rawMovementType = 'debito';
    } else if (creditVal !== null && creditVal !== 0) {
      amount = round2(Math.abs(creditVal));
      rawMovementType = 'credito';
    } else if (genericVal !== null && genericVal !== 0) {
      amount = round2(Math.abs(genericVal));
      const rawTypeText = colType >= 0 ? normalizeTextKey(row[colType]) : '';
      if (rawTypeText.includes('cred') || rawTypeText.includes('entrad') || rawTypeText.includes('receit')) {
        rawMovementType = 'credito';
      } else if (rawTypeText.includes('deb') || rawTypeText.includes('said') || rawTypeText.includes('desp')) {
        rawMovementType = 'debito';
      } else if (genericVal < 0) {
        rawMovementType = 'debito';
      } else if (hasNegativeInSheet && genericVal > 0) {
        rawMovementType = 'credito';
      } else {
        const clearlyCredit = /\b(salario|pix recebido|deposito|estorno|rendimento|reembolso|ted recebida|credito)\b/.test(
          normDesc
        );
        rawMovementType = clearlyCredit ? 'credito' : 'debito';
      }
    }

    if (!desc && amount === null) return;
    if (amount === null && !date) {
      bumpIgnored('Linha informativa sem data e valor');
      return;
    }

    const missingFields: string[] = [];
    if (!desc) missingFields.push('Descrição');
    if (amount === null || amount <= 0) missingFields.push('Valor');
    if (!date) missingFields.push('Data');

    expenses.push(
      buildClassifiedExpenseItem({
        id: `${params.sourceDocId}_exp_${idx + 1}`,
        sourceDocId: params.sourceDocId,
        sourceFileName: params.sourceFileName,
        description: desc || `Lançamento #${idx + 1}`,
        amount,
        date,
        rawMovementType,
        institution: inst,
        externalTransactionId: txId || undefined,
        balanceAfter: rowBalance,
        missingFields,
        explicitCategory: explicitCat,
      })
    );
  });

  const sortedDates = expenses
    .map((e) => e.date)
    .filter(Boolean)
    .sort();
  const closingBalance = metaClosingBalance ?? lastBalance;
  const ignoredReasons: StatementIgnoredReasonSummary[] = Array.from(ignoredMap.entries()).map(
    ([reason, count]) => ({ reason, count })
  );
  const validation = validateBankStatementIntegrity({
    expenses,
    openingBalance: metaOpeningBalance,
    closingBalance,
    pagesTotal: 1,
    pagesProcessed: 1,
    ignoredReasons,
  });

  return {
    documentType: params.fileFormat === 'excel' ? 'extrato_excel' : 'extrato_csv',
    institution: detectedMetaInstitution || undefined,
    products: [],
    expenses,
    salaries: [],
    periodStart: sortedDates[0] || '',
    periodEnd: sortedDates[sortedDates.length - 1] || '',
    openingBalance: metaOpeningBalance,
    statementBalance: closingBalance,
    validation,
    warnings: [...warnings, ...validation.issues],
  };
}

// ============================================================================
// PARSER DE LISTA DE COMPRAS COLADA EM TEXTO LIVRE
// ============================================================================

export function parsePastedShoppingList(params: {
  text: string;
  sourceDocId: string;
  sourceFileName?: string;
}): {
  products: ExtractedProductItem[];
  warnings: string[];
} {
  const sourceFileName = params.sourceFileName || 'Lista colada';
  const lines = String(params.text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { products: [], warnings: ['Nenhum item encontrado no texto colado.'] };
  }

  // Se tiver cara de CSV com cabeçalho, delega ao parser tabular
  const firstNorm = normalizeTextKey(lines[0]);
  if (
    lines.length >= 2 &&
    (/[;\t|]/.test(lines[0]) || (lines[0].match(/,/g) || []).length >= 2) &&
    (firstNorm.includes('produto') || firstNorm.includes('preco') || firstNorm.includes('item'))
  ) {
    const matrix = parseCsvToMatrix(lines.join('\n'));
    const res = parseSpreadsheetMatrix({
      rows: matrix,
      sourceDocId: params.sourceDocId,
      sourceFileName,
      fileFormat: 'csv',
      hint: 'produtos',
    });
    return { products: res.products, warnings: res.warnings };
  }

  const products: ExtractedProductItem[] = [];
  const warnings: string[] = [];

  lines.forEach((line, idx) => {
    // Limpa marcadores de lista (- , * , 1. )
    const cleanedLine = line.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
    if (!cleanedLine) return;

    // 1. Extrai data se existir na linha
    let working = cleanedLine;
    let purchaseDate = '';
    const dateMatch = working.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/);
    if (dateMatch) {
      purchaseDate = parseFlexibleDate(dateMatch[1]);
      working = working.replace(dateMatch[0], ' ').trim();
    }

    // 2. Extrai preços explícitos (R$ 28,90 ou = R$ 57,80)
    let unitPrice: number | null = null;
    let lineTotal: number | null = null;

    const eqPriceMatch = working.match(
      /(?:=|\btotal\s*:?)\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{1,2})?)/i
    );
    if (eqPriceMatch) {
      lineTotal = parseSignedLocalizedAmount(eqPriceMatch[1]);
      working = working.replace(eqPriceMatch[0], ' ').trim();
    }

    const priceRegex = /(?:R\$\s*)(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2}|\d+)\b/gi;
    const priceMatches = Array.from(working.matchAll(priceRegex));
    if (priceMatches.length >= 2) {
      unitPrice = parseSignedLocalizedAmount(priceMatches[0][1]);
      lineTotal = lineTotal ?? parseSignedLocalizedAmount(priceMatches[priceMatches.length - 1][1]);
      for (const m of priceMatches) {
        working = working.replace(m[0], ' ');
      }
    } else if (priceMatches.length === 1) {
      unitPrice = parseSignedLocalizedAmount(priceMatches[0][1]);
      working = working.replace(priceMatches[0][0], ' ');
    } else {
      // Fallback: valor decimal isolado no final da linha (ex.: "Arroz 5kg 28,90")
      const trailingDecimal = working.match(/\b(\d{1,4},\d{2})\b/);
      if (trailingDecimal) {
        unitPrice = parseSignedLocalizedAmount(trailingDecimal[1]);
        working = working.replace(trailingDecimal[0], ' ');
      }
    }

    // 3. Extrai quantidade explícita (ex.: "2x ", "3 un", "qtd 2")
    let quantity: number | null = null;
    let explicitUnit = '';
    const leadingQty = working.match(/^(\d+(?:[.,]\d+)?)\s*[x×]\s+/i);
    if (leadingQty) {
      quantity = parseSignedLocalizedAmount(leadingQty[1]);
      working = working.slice(leadingQty[0].length).trim();
    } else {
      const inlineQty = working.match(
        /(?:^|\s|[-;|])(\d+(?:[.,]\d+)?)\s*(un|unid|unidades|pct|pacotes|cx|caixas|dz|fd|gf|latas?)\b/i
      );
      if (inlineQty) {
        quantity = parseSignedLocalizedAmount(inlineQty[1]);
        explicitUnit = inlineQty[2];
        working = working.replace(inlineQty[0], ' ');
      }
    }

    // 4. Separa segmentos por " - ", ";", "|", "\t" para identificar nome e estabelecimento
    const parts = working
      .split(/\s+-\s+|[;|\t]+/)
      .map((p) => p.trim())
      .filter(Boolean);

    const name = parts[0] || cleanedLine.slice(0, 120);
    const establishment = parts.length >= 2 ? parts[parts.length - 1] : '';

    const resolvedQty = quantity !== null && quantity > 0 ? quantity : unitPrice !== null ? 1 : null;
    const reconciled = reconcileUnitPriceAndTotal({
      quantity: resolvedQty,
      unitPrice,
      lineTotal,
    });

    const packaging = extractPackagingInfo(name, explicitUnit);
    const missingFields = buildProductMissingFields({
      name,
      unitPrice: reconciled.unitPrice,
      quantity: reconciled.quantity,
      unit: packaging.unit,
      purchaseDate,
    });
    const category = classifyDescriptionDeterministic(name, 'Alimentação').category;

    products.push({
      id: `${params.sourceDocId}_prod_${idx + 1}`,
      sourceDocId: params.sourceDocId,
      sourceFileName,
      name: name.slice(0, 180),
      brand: '',
      quantity: reconciled.quantity,
      unit: packaging.unit,
      packageSize: packaging.packageSize,
      packageUnit: packaging.packageUnit,
      unitPrice: reconciled.unitPrice,
      lineTotal: reconciled.lineTotal,
      purchaseDate,
      establishment: establishment.slice(0, 140),
      category,
      confidence: missingFields.length === 0 ? 'alta' : 'media',
      missingFields,
      warnings: reconciled.warnings,
      isPossibleDuplicate: false,
      duplicateAction: 'create_new',
      included: true,
    });
  });

  if (products.length === 0) {
    warnings.push('Não foi possível identificar produtos no texto informado.');
  }

  return { products, warnings };
}

// ============================================================================
// VALIDAÇÃO DO HISTÓRICO SALARIAL (12 MESES ATRÁS + ATUAL + INTERMEDIÁRIOS)
// ============================================================================

export interface SalaryValidationSummary {
  has12MonthsAgo: boolean;
  hasCurrent: boolean;
  isComplete: boolean;
  pendingMessages: string[];
}

export function validateSalaryHistoryEntries(
  entries: ExtractedSalaryEntry[]
): SalaryValidationSummary {
  const pendingMessages: string[] = [];
  const slot12m = entries.find((e) => e.slot === '12_meses_atras');
  const slotCurr = entries.find((e) => e.slot === 'atual');

  const is12mValid = Boolean(
    slot12m &&
      slot12m.amount !== null &&
      slot12m.amount > 0 &&
      slot12m.referenceDate &&
      (slot12m.salaryKind === 'bruto' || slot12m.salaryKind === 'liquido')
  );
  const isCurrValid = Boolean(
    slotCurr &&
      slotCurr.amount !== null &&
      slotCurr.amount > 0 &&
      slotCurr.referenceDate &&
      (slotCurr.salaryKind === 'bruto' || slotCurr.salaryKind === 'liquido')
  );

  if (!slot12m || slot12m.amount === null || slot12m.amount <= 0) {
    pendingMessages.push('Informe o valor do salário/renda de 12 meses atrás.');
  } else {
    if (!slot12m.referenceDate) {
      pendingMessages.push('Informe a data de referência do salário de 12 meses atrás.');
    }
    if (slot12m.salaryKind === 'nao_identificado') {
      pendingMessages.push('Indique se o salário de 12 meses atrás é Bruto ou Líquido.');
    }
  }

  if (!slotCurr || slotCurr.amount === null || slotCurr.amount <= 0) {
    pendingMessages.push('Informe o valor do salário/renda atual.');
  } else {
    if (!slotCurr.referenceDate) {
      pendingMessages.push('Informe a data de referência do salário atual.');
    }
    if (slotCurr.salaryKind === 'nao_identificado') {
      pendingMessages.push('Indique se o salário atual é Bruto ou Líquido.');
    }
  }

  const intermediates = entries.filter((e) => e.slot === 'intermediario');
  intermediates.forEach((entry, idx) => {
    if (entry.amount !== null && entry.amount > 0) {
      if (!entry.referenceDate) {
        pendingMessages.push(`Informe a data da alteração salarial intermediária #${idx + 1}.`);
      }
      if (entry.salaryKind === 'nao_identificado') {
        pendingMessages.push(
          `Indique se a alteração salarial intermediária #${idx + 1} é Bruto ou Líquido.`
        );
      }
    }
  });

  return {
    has12MonthsAgo: is12mValid,
    hasCurrent: isCurrValid,
    isComplete: is12mValid && isCurrValid && pendingMessages.length === 0,
    pendingMessages,
  };
}

/**
 * Organiza contracheques extraídos automaticamente nos slots de 12 meses atrás,
 * atual e intermediários — sem jamais presumir que o salário atual é igual ao anterior
 * nem inventar valores intermediários.
 */
export function assignExtractedSalariesToSlots(
  extracted: ExtractedSalaryEntry[]
): ExtractedSalaryEntry[] {
  const validDated = extracted
    .filter((e) => e.amount !== null && e.amount > 0)
    .sort((a, b) => (a.referenceDate || '9999-99-99').localeCompare(b.referenceDate || '9999-99-99'));

  if (validDated.length === 0) return [];
  if (validDated.length === 1) {
    // Um único contracheque: posiciona conforme antiguidade (> 8 meses -> 12 meses atrás; recente -> atual)
    const entry = validDated[0];
    const isOld = entry.referenceDate
      ? Date.now() - Date.parse(entry.referenceDate) > 240 * 86_400_000
      : false;
    return [{ ...entry, slot: isOld ? '12_meses_atras' : 'atual' }];
  }

  // Múltiplos contracheques: mais antigo -> 12_meses_atras (se tiver >= 6 meses de diferença), mais recente -> atual, demais -> intermediario
  const oldest = validDated[0];
  const newest = validDated[validDated.length - 1];
  const spanDays =
    oldest.referenceDate && newest.referenceDate
      ? (Date.parse(newest.referenceDate) - Date.parse(oldest.referenceDate)) / 86_400_000
      : 0;

  return validDated.map((entry, idx) => {
    if (idx === validDated.length - 1) {
      return { ...entry, slot: 'atual' };
    }
    if (idx === 0 && spanDays >= 180) {
      return { ...entry, slot: '12_meses_atras' };
    }
    return { ...entry, slot: 'intermediario' };
  });
}

// ============================================================================
// CONSOLIDAÇÃO DE NOTA FISCAL EM TRANSAÇÃO ÚNICA + DETALHAMENTO POR CATEGORIA
// ============================================================================

const HYGIENE_CLEANING_ITEM_PATTERNS = [
  /\bsabonete\b/,
  /\bshampoo\b/,
  /\bcondicionador\b/,
  /\bcreme dental\b/,
  /\bpasta de dente\b/,
  /\bdesodorante\b/,
  /\bpapel higienico\b/,
  /\bfralda\b/,
  /\babsorvente\b/,
];

const HOME_CLEANING_ITEM_PATTERNS = [
  /\bdetergente\b/,
  /\bsabao em po\b/,
  /\bsabao liquido\b/,
  /\bamaciante\b/,
  /\bagua sanitaria\b/,
  /\bdesinfetante\b/,
  /\besponja\b/,
  /\balvejante\b/,
  /\blimpa vidros\b/,
  /\bsaco de lixo\b/,
];

export function classifyReceiptItemCategory(itemName: string): ExpenseSmartCategory {
  const norm = normalizeTextKey(itemName);
  if (HYGIENE_CLEANING_ITEM_PATTERNS.some((re) => re.test(norm))) {
    return 'Saúde';
  }
  if (HOME_CLEANING_ITEM_PATTERNS.some((re) => re.test(norm))) {
    return 'Compras';
  }
  return classifyDescriptionDeterministic(itemName, 'Alimentação').category;
}

export function buildConsolidatedReceiptTransaction(params: {
  sourceDocId: string;
  sourceFileName: string;
  establishment: string;
  cnpj?: string;
  accessKey?: string;
  purchaseDate: string;
  purchaseTime?: string;
  documentTotal: number | null;
  discountTotal?: number | null;
  feesTotal?: number | null;
  paymentMethod?: string;
  products: ExtractedProductItem[];
  warnings?: string[];
}): ExtractedReceiptTransaction {
  const breakdownMap = new Map<ExpenseSmartCategory, { amount: number; itemsCount: number }>();

  const estClass = classifyEstablishmentLocally({
    establishment: params.establishment,
    cnpj: params.cnpj,
  });

  const items: ReceiptProductSummaryItem[] = params.products.map((p) => {
    const itemCategory = classifyReceiptItemCategory(p.name);
    const canonical = normalizeCanonicalProduct(p.name, p.packageSize, p.packageUnit);
    const prodCat = classifyProductCategory(
      p.name,
      estClass.division !== 'nao_identificado' ? estClass.division : undefined
    );
    const itemTotal =
      p.lineTotal !== null && p.lineTotal > 0
        ? round2(p.lineTotal)
        : p.unitPrice !== null && p.unitPrice > 0
          ? round2(p.unitPrice * (p.quantity && p.quantity > 0 ? p.quantity : 1))
          : null;

    if (itemTotal !== null && itemTotal > 0) {
      const current = breakdownMap.get(itemCategory) || { amount: 0, itemsCount: 0 };
      breakdownMap.set(itemCategory, {
        amount: round2(current.amount + itemTotal),
        itemsCount: current.itemsCount + 1,
      });
    }

    return {
      id: p.id,
      name: p.name,
      brand: p.brand || undefined,
      quantity: p.quantity,
      unit: p.unit,
      packageSize: p.packageSize,
      packageUnit: p.packageUnit || undefined,
      unitPrice: p.unitPrice,
      lineTotal: itemTotal,
      category: itemCategory,
      productCategory: p.productCategory || prodCat.productCategory,
      canonicalProductKey: p.canonicalProductKey || canonical.canonicalProductKey,
      updatePriceHistory: true,
      matchedExistingItemId: p.matchedExistingItemId,
      matchedExistingItemName: p.matchedExistingItemName,
    };
  });

  const categoryBreakdown: ReceiptCategoryBreakdownItem[] = Array.from(breakdownMap.entries())
    .map(([category, info]) => ({
      category,
      amount: round2(info.amount),
      itemsCount: info.itemsCount,
    }))
    .sort((a, b) => b.amount - a.amount);

  const itemsSum = round2(
    items.reduce((acc, it) => acc + (it.lineTotal !== null && it.lineTotal > 0 ? it.lineTotal : 0), 0)
  );
  const discount =
    params.discountTotal !== null &&
    params.discountTotal !== undefined &&
    Number.isFinite(params.discountTotal) &&
    params.discountTotal > 0
      ? round2(params.discountTotal)
      : null;
  const fees =
    params.feesTotal !== null &&
    params.feesTotal !== undefined &&
    Number.isFinite(params.feesTotal) &&
    params.feesTotal > 0
      ? round2(params.feesTotal)
      : null;

  const totalAmount =
    params.documentTotal !== null && Number.isFinite(params.documentTotal) && params.documentTotal > 0
      ? round2(params.documentTotal)
      : itemsSum > 0
        ? round2(
            Math.max(
              0,
              itemsSum - (discount && discount < itemsSum ? discount : 0) + (fees || 0)
            )
          )
        : null;

  const normEst = normalizeTextKey(params.establishment);
  const isSupermarketEst = /\bsupermercado\b|\bmercado\b|\batacadao\b|\bassai\b|\bcarrefour\b|\bpao de acucar\b|\bextra\b|\bhipermercado\b|\bsacolao\b|\bhortifruti\b/.test(
    normEst
  );
  const dominantCategory: ExpenseSmartCategory = isSupermarketEst
    ? 'Supermercado'
    : categoryBreakdown[0]?.category ||
      classifyDescriptionDeterministic(params.establishment || '', 'Compras').category;

  const resolvedDivision =
    estClass.division !== 'nao_identificado'
      ? estClass.division
      : isSupermarketEst
        ? 'supermercado_alimentacao'
        : items[0]
          ? classifyProductCategory(items[0].name).division
          : 'nao_identificado';

  const missingFields: string[] = [];
  if (!params.establishment.trim()) missingFields.push('Estabelecimento');
  if (!params.purchaseDate) missingFields.push('Data da compra');
  if (totalAmount === null || totalAmount <= 0) missingFields.push('Valor total da nota');

  // Validação matemática estrita da nota fiscal (tolerância R$ 0,05):
  // Compara soma bruta dos itens, soma com desconto e soma com desconto + encargos contra o total oficial da nota.
  // Se divergir, SINALIZA para revisão sem jamais alterar ou inventar valores arbitrariamente!
  const warnings = [...(params.warnings || [])];
  let hasTotalDivergence = false;
  let divergenceAmount: number | null = null;

  if (
    params.documentTotal !== null &&
    Number.isFinite(params.documentTotal) &&
    params.documentTotal > 0 &&
    itemsSum > 0
  ) {
    const rawDiff = round2(itemsSum - params.documentTotal);
    const netExpected = round2(itemsSum - (discount || 0) + (fees || 0));
    const netDiff = round2(netExpected - params.documentTotal);
    const withFeesOnlyDiff = round2(itemsSum + (fees || 0) - params.documentTotal);
    const minAbsDiff = Math.min(Math.abs(rawDiff), Math.abs(netDiff), Math.abs(withFeesOnlyDiff));

    if (minAbsDiff > 0.05) {
      hasTotalDivergence = true;
      divergenceAmount = Math.abs(netDiff) <= Math.abs(rawDiff) ? netDiff : rawDiff;
      warnings.push(
        `Divergência detectada: soma dos produtos (${itemsSum.toFixed(2).replace('.', ',')}${
          discount ? ` - desc. ${discount.toFixed(2).replace('.', ',')}` : ''
        }${fees ? ` + enc. ${fees.toFixed(2).replace('.', ',')}` : ''}) difere em R$ ${Math.abs(
          divergenceAmount
        )
          .toFixed(2)
          .replace('.', ',')} do total da nota (R$ ${params.documentTotal
          .toFixed(2)
          .replace('.', ',')}). Nenhum valor foi corrigido automaticamente — revise antes de confirmar.`
      );
    }
  }

  return {
    id: `${params.sourceDocId}_receipt`,
    sourceDocId: params.sourceDocId,
    sourceFileName: params.sourceFileName,
    establishment: params.establishment.trim().slice(0, 160),
    cnpj: String(params.cnpj || '').trim().slice(0, 24),
    ...(params.accessKey ? { accessKey: String(params.accessKey).replace(/\D/g, '').slice(0, 44) } : {}),
    purchaseDate: params.purchaseDate,
    purchaseTime: String(params.purchaseTime || '').trim().slice(0, 10),
    totalAmount,
    discountTotal: discount,
    feesTotal: fees,
    itemsSumComputed: itemsSum > 0 ? itemsSum : null,
    hasTotalDivergence,
    divergenceAmount,
    paymentMethod: String(params.paymentMethod || '').trim().slice(0, 60),
    dominantCategory,
    establishmentDivision: resolvedDivision,
    classificationSource: estClass.source,
    classificationConfidence: estClass.confidence,
    categoryBreakdown,
    items,
    confidence: hasTotalDivergence ? 'baixa' : missingFields.length === 0 ? 'alta' : 'media',
    missingFields,
    warnings,
    included: true,
  };
}

// ============================================================================
// EXTRAÇÃO DE ENTRADAS / RECEITAS DE EXTRATOS PARA CONFIRMAÇÃO RÁPIDA
// ============================================================================

export function extractBankInflowsFromExpenses(
  expenses: ExtractedExpenseItem[]
): ExtractedInflowItem[] {
  const inflows: ExtractedInflowItem[] = [];
  for (const exp of expenses) {
    if (exp.movementType !== 'credito' || exp.isInternalTransfer || exp.isCardBillPayment) {
      continue;
    }
    const norm = normalizeTextKey(exp.description);
    let inflowKind: ExtractedInflowItem['inflowKind'] = 'outros';
    if (/\bsalario\b|\bremuneracao\b|\bproventos\b|\bfolha\b|\bpagamento empresa\b|\bpro labore\b/.test(norm)) {
      inflowKind = 'salario';
    } else if (/\brendimento\b|\bdividendo\b|\bjuros\b|\brentabilidade\b|\bbonus\b/.test(norm)) {
      inflowKind = 'rendimento';
    } else if (/\breembolso\b|\bestorno\b|\bcashback\b|\bdevolucao\b/.test(norm)) {
      inflowKind = 'reembolso';
    } else if (/\bpix\b/.test(norm)) {
      inflowKind = 'pix_recebido';
    }

    const missingFields: string[] = [];
    if (!exp.description.trim()) missingFields.push('Descrição');
    if (exp.amount === null || exp.amount <= 0) missingFields.push('Valor');
    if (!exp.date) missingFields.push('Data');

    inflows.push({
      id: `inflow_${exp.id}`,
      sourceDocId: exp.sourceDocId,
      sourceFileName: exp.sourceFileName,
      description: exp.description,
      amount: exp.amount,
      date: exp.date,
      institution: exp.institution,
      inflowKind,
      isInternalTransfer: exp.isInternalTransfer,
      confirmed: false, // Sempre exige confirmação rápida do cliente antes de somar na renda
      missingFields,
    });
  }
  return inflows;
}

// ============================================================================
// DETECÇÃO DE DUPLICIDADE CRUZADA (EXTRATO BANCÁRIO ↔ NOTA FISCAL)
// ============================================================================

const MATCH_STOP_WORDS = new Set([
  'ltda',
  'eireli',
  'comercio',
  'compra',
  'debito',
  'credito',
  'cartao',
  'pagamento',
  'pagto',
  'estabelecimento',
  'brasil',
  'loja',
  'filial',
  'pix',
  'enviado',
  'para',
  'supermercado',
]);

function extractMeaningfulTokens(text: string): string[] {
  return normalizeTextKey(text)
    .split(' ')
    .filter((tok) => tok.length >= 3 && !MATCH_STOP_WORDS.has(tok));
}

function daysBetweenIsoDates(dateA: string, dateB: string): number | null {
  if (!dateA || !dateB) return null;
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

export function detectCrossDocumentMatches(
  expenses: ExtractedExpenseItem[],
  receipts: ExtractedReceiptTransaction[]
): CrossDocumentDuplicateMatch[] {
  const candidatePairs: Array<{
    exp: ExtractedExpenseItem;
    rec: ExtractedReceiptTransaction;
    score: number;
    reasons: string[];
  }> = [];

  for (const exp of expenses) {
    if (
      exp.movementType !== 'debito' ||
      exp.isInternalTransfer ||
      exp.isCardBillPayment ||
      exp.amount === null ||
      exp.amount <= 0
    ) {
      continue;
    }

    const expTokens = extractMeaningfulTokens(exp.description);

    for (const rec of receipts) {
      if (rec.totalAmount === null || rec.totalAmount <= 0) continue;
      if (exp.sourceDocId === rec.sourceDocId) continue;

      const amountDiff = Math.abs(exp.amount - rec.totalAmount);
      const amountPct = amountDiff / Math.max(exp.amount, rec.totalAmount);
      if (amountDiff > 1.0 && amountPct > 0.03) continue;

      const dayDiff = daysBetweenIsoDates(exp.date, rec.purchaseDate);
      if (dayDiff !== null && dayDiff > 4) continue;

      let score = 0;
      const reasons: string[] = [];

      if (amountDiff <= 0.05) {
        score += 55;
        reasons.push(`valor idêntico (R$ ${rec.totalAmount.toFixed(2)})`);
      } else {
        score += 38;
        reasons.push(`valor muito próximo (diferença de R$ ${amountDiff.toFixed(2)})`);
      }

      if (dayDiff === 0) {
        score += 25;
        reasons.push('mesma data');
      } else if (dayDiff === 1) {
        score += 20;
        reasons.push('diferença de 1 dia');
      } else if (dayDiff !== null && dayDiff <= 3) {
        score += 12;
        reasons.push(`janela de ${dayDiff} dias`);
      }

      const recTokens = extractMeaningfulTokens(rec.establishment);
      const sharedTokens = recTokens.filter((rt) =>
        expTokens.some((et) => et === rt || et.includes(rt) || rt.includes(et))
      );
      if (sharedTokens.length >= 2) {
        score += 20;
        reasons.push(`estabelecimento compatível (${rec.establishment})`);
      } else if (sharedTokens.length === 1) {
        score += 14;
        reasons.push(`nome semelhante (${sharedTokens[0]})`);
      } else if (
        normalizeTextKey(exp.description).includes('supermercado') &&
        normalizeTextKey(rec.establishment).includes('supermercado')
      ) {
        score += 10;
        reasons.push('ambos são compras em supermercado');
      }

      if (score >= 65) {
        candidatePairs.push({ exp, rec, score: Math.min(100, score), reasons });
      }
    }
  }

  // Greedy best-score assignment (1-to-1)
  candidatePairs.sort((a, b) => b.score - a.score);
  const usedExpenses = new Set<string>();
  const usedReceipts = new Set<string>();
  const matches: CrossDocumentDuplicateMatch[] = [];

  for (const pair of candidatePairs) {
    if (usedExpenses.has(pair.exp.id) || usedReceipts.has(pair.rec.id)) continue;
    usedExpenses.add(pair.exp.id);
    usedReceipts.add(pair.rec.id);

    const confidence: SmartImportConfidence =
      pair.score >= 85 ? 'alta' : pair.score >= 70 ? 'media' : 'baixa';
    const confidenceTier =
      pair.score >= 90 ? 'muito_alta' : pair.score >= 70 ? 'media' : 'baixa';

    matches.push({
      id: `match_${pair.exp.id}_${pair.rec.id}`,
      statementExpenseId: pair.exp.id,
      receiptId: pair.rec.id,
      statementDescription: pair.exp.description,
      statementDate: pair.exp.date,
      statementAmount: pair.exp.amount!,
      receiptEstablishment: pair.rec.establishment || pair.rec.sourceFileName,
      receiptDate: pair.rec.purchaseDate,
      receiptTotal: pair.rec.totalAmount!,
      score: pair.score,
      confidence,
      confidenceTier,
      autoRecommended: confidenceTier === 'muito_alta',
      reason: `Correspondência detectada por ${pair.reasons.join(', ')}.`,
      resolution: 'merge_enrich',
    });
  }

  return matches;
}

/**
 * Conciliação retroativa: compara notas fiscais enviadas posteriormente contra
 * Compras Gerais Não Detalhadas já registradas na Cesta de Produtos do usuário
 * (por valor, janela de data ±5 dias, CNPJ ou estabelecimento/divisão compatível),
 * permitindo substituir a compra geral pelo detalhamento real sem duplicar o gasto.
 */
export function detectRetroactiveGeneralPurchaseMatches(
  receipts: ExtractedReceiptTransaction[],
  existingItems: BasketItem[] = [],
  alreadyMatchedReceiptIds: Set<string> = new Set()
): CrossDocumentDuplicateMatch[] {
  const generalItems = existingItems.filter(
    (item) =>
      !item.isArchived &&
      item.active &&
      resolveBasketItemDetailLevel(item) === 'general_purchase' &&
      item.monthlySpend > 0
  );

  if (generalItems.length === 0 || receipts.length === 0) return [];

  const candidates: Array<{
    item: BasketItem;
    rec: ExtractedReceiptTransaction;
    score: number;
    reasons: string[];
  }> = [];

  for (const rec of receipts) {
    if (alreadyMatchedReceiptIds.has(rec.id)) continue;
    if (rec.totalAmount === null || rec.totalAmount <= 0) continue;

    const recCnpj = normalizeCnpjDigits(rec.cnpj);
    const recTokens = extractMeaningfulTokens(rec.establishment);

    for (const item of generalItems) {
      const amountDiff = Math.abs(item.monthlySpend - rec.totalAmount);
      const amountPct = amountDiff / Math.max(item.monthlySpend, rec.totalAmount);
      if (amountDiff > 1.0 && amountPct > 0.03) continue;

      const dayDiff = daysBetweenIsoDates(item.currentPriceDate, rec.purchaseDate);
      if (dayDiff !== null && dayDiff > 5) continue;

      let score = 0;
      const reasons: string[] = [];

      if (amountDiff <= 0.05) {
        score += 55;
        reasons.push(`valor idêntico (R$ ${rec.totalAmount.toFixed(2)})`);
      } else {
        score += 38;
        reasons.push(`valor muito próximo (diferença de R$ ${amountDiff.toFixed(2)})`);
      }

      if (dayDiff === 0) {
        score += 25;
        reasons.push('mesma data');
      } else if (dayDiff === 1) {
        score += 20;
        reasons.push('diferença de 1 dia');
      } else if (dayDiff !== null && dayDiff <= 5) {
        score += 10;
        reasons.push(`janela de ${dayDiff} dias`);
      }

      const itemCnpj = normalizeCnpjDigits(item.establishmentCnpj);
      const itemTokens = extractMeaningfulTokens(`${item.supplierName || ''} ${item.name}`);
      const sharedTokens = recTokens.filter((rt) =>
        itemTokens.some((et) => et === rt || et.includes(rt) || rt.includes(et))
      );

      if (recCnpj && itemCnpj && recCnpj === itemCnpj) {
        score += 25;
        reasons.push('mesmo CNPJ');
      } else if (sharedTokens.length >= 1) {
        score += sharedTokens.length >= 2 ? 20 : 14;
        reasons.push(`estabelecimento compatível (${rec.establishment || item.supplierName})`);
      } else if (
        rec.establishmentDivision &&
        rec.establishmentDivision !== 'nao_identificado' &&
        resolveBasketItemDivision(item) === rec.establishmentDivision
      ) {
        score += 10;
        reasons.push('mesma categoria de estabelecimento');
      }

      if (score >= 65) {
        candidates.push({ item, rec, score: Math.min(100, score), reasons });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const usedItems = new Set<string>();
  const usedReceipts = new Set<string>();
  const matches: CrossDocumentDuplicateMatch[] = [];

  for (const pair of candidates) {
    if (usedItems.has(pair.item.id) || usedReceipts.has(pair.rec.id)) continue;
    usedItems.add(pair.item.id);
    usedReceipts.add(pair.rec.id);

    const confidence: SmartImportConfidence =
      pair.score >= 85 ? 'alta' : pair.score >= 70 ? 'media' : 'baixa';
    const confidenceTier =
      pair.score >= 90 ? 'muito_alta' : pair.score >= 70 ? 'media' : 'baixa';

    matches.push({
      id: `retro_${pair.item.id}_${pair.rec.id}`,
      statementExpenseId: `basket:${pair.item.id}`,
      existingGeneralItemId: pair.item.id,
      isRetroactiveBasketMatch: true,
      receiptId: pair.rec.id,
      statementDescription: pair.item.supplierName
        ? `${pair.item.supplierName} (${pair.item.name})`
        : pair.item.name,
      statementDate: pair.item.currentPriceDate,
      statementAmount: pair.item.monthlySpend,
      receiptEstablishment: pair.rec.establishment || pair.rec.sourceFileName,
      receiptDate: pair.rec.purchaseDate,
      receiptTotal: pair.rec.totalAmount!,
      score: pair.score,
      confidence,
      confidenceTier,
      autoRecommended: confidenceTier === 'muito_alta',
      reason: `Compra geral já cadastrada na cesta correspondente por ${pair.reasons.join(', ')} — substituir pelo detalhamento da nota evita duplicidade.`,
      resolution: 'merge_enrich',
    });
  }

  return matches;
}

// ============================================================================
// LEITOR SEGURO BEST-EFFORT PARA ARQUIVOS .XLS LEGADOS (OLE2 / HTML-XLS / TSV)
// ============================================================================

export function isLegacyXlsOle2Header(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/**
 * Muitos bancos brasileiros exportam extratos com extensão `.xls` que na prática são:
 * 1) Tabelas HTML (<table><tr><td>...</td></tr></table>), ou
 * 2) Texto delimitado por TAB/ponto-e-vírgula, ou
 * 3) Binário OLE2 BIFF8.
 * Este leitor trata os 3 casos de forma segura e determinística sem dependências vulneráveis.
 */
export function parseLegacyXlsBuffer(bytes: Uint8Array): {
  rows: string[][];
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!bytes || bytes.byteLength < 8) {
    throw new Error('Arquivo Excel (.xls) vazio ou corrompido.');
  }

  // Caso 1: HTML salvo como .xls (muito comum em bancos brasileiros)
  const utf8Sample = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.byteLength, 2048))
  );
  if (/<table\b|<tr\b|<html\b/i.test(utf8Sample)) {
    const fullText = new TextDecoder('latin1').decode(bytes);
    const rows: string[][] = [];
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trMatch: RegExpExecArray | null;
    while ((trMatch = trRegex.exec(fullText)) !== null) {
      const cells: string[] = [];
      const tdRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let tdMatch: RegExpExecArray | null;
      while ((tdMatch = tdRegex.exec(trMatch[1])) !== null) {
        const cleanCell = decodeXmlEntities(tdMatch[1].replace(/<[^>]+>/g, ' '))
          .replace(/\s+/g, ' ')
          .trim();
        cells.push(cleanCell);
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }
    return { rows, warnings };
  }

  // Caso 2: CSV / TSV salvo com extensão .xls
  if (!isLegacyXlsOle2Header(bytes)) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const matrix = parseCsvToMatrix(text);
    if (matrix.length >= 2 && matrix.some((row) => row.length >= 2)) {
      return { rows: matrix, warnings };
    }
    throw new Error(
      'Arquivo .xls inválido ou corrompido. Exporte novamente em XLSX, CSV ou OFX pelo seu banco.'
    );
  }

  // Caso 3: Binário OLE2 (Excel 97–2003) — extrai registros textuais/datas/valores quando legíveis
  // Verifica sinais de criptografia (FilePass)
  const latin1 = new TextDecoder('latin1').decode(bytes);
  if (latin1.includes('EncryptedPackage') || latin1.includes('Microsoft Enhanced Cryptographic')) {
    throw new Error(
      'Este arquivo .xls parece estar protegido por senha. Remova a proteção ou exporte em XLSX/CSV/OFX.'
    );
  }

  // Tenta localizar linhas com data + descrição + valor a partir das sequências ASCII legíveis do BIFF
  const printableRuns = latin1
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]+/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && /[a-zA-Z0-9]/.test(s));

  const extractedRows: string[][] = [];
  for (let i = 0; i < printableRuns.length; i++) {
    const token = printableRuns[i];
    const parsedDate = parseFlexibleDate(token);
    if (parsedDate && i + 2 < printableRuns.length) {
      const descCandidate = printableRuns[i + 1];
      const valCandidate = printableRuns[i + 2];
      const valNum = parseSignedLocalizedAmount(valCandidate);
      if (descCandidate && valNum !== null && valNum !== 0) {
        extractedRows.push([parsedDate, descCandidate, String(valNum)]);
        i += 2;
      }
    }
  }

  if (extractedRows.length > 0) {
    warnings.push(
      'Arquivo Excel legado (.xls) lido em modo de compatibilidade. Revise datas e valores antes de confirmar ou prefira exportar em XLSX/OFX.'
    );
    return {
      rows: [['Data', 'Descricao', 'Valor'], ...extractedRows],
      warnings,
    };
  }

  warnings.push(
    'Arquivo Excel binário legado (.xls) sem tabela textual legível diretamente. Para máxima precisão, salve como .xlsx, .csv ou exporte .ofx no aplicativo do banco.'
  );
  return { rows: [], warnings };
}

// ============================================================================
// PARSER DETERMINÍSTICO DE TEXTO NATIVO DE EXTRATO BANCÁRIO EM PDF (CUSTO R$ 0)
// ============================================================================

const KNOWN_BR_BANKS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bnubank\b|\bnu\s+pagamentos\b/i, label: 'Nubank' },
  { pattern: /\bita[uú]\b|\bitaucard\b/i, label: 'Itaú' },
  { pattern: /\bbradesco\b/i, label: 'Bradesco' },
  { pattern: /\bsantander\b/i, label: 'Santander' },
  { pattern: /\bbanco\s+do\s+brasil\b|\bbb\s+ourocard\b/i, label: 'Banco do Brasil' },
  { pattern: /\bcaixa\s+econ[oô]mica\b|\bcaixa\s+tem\b/i, label: 'Caixa Econômica' },
  { pattern: /\bbanco\s+inter\b|\binter\s+s\.?a\.?\b/i, label: 'Inter' },
  { pattern: /\bc6\s*bank\b/i, label: 'C6 Bank' },
  { pattern: /\bmercado\s+pago\b/i, label: 'Mercado Pago' },
  { pattern: /\bpicpay\b/i, label: 'PicPay' },
  { pattern: /\bbtg\s+pactual\b/i, label: 'BTG Pactual' },
  { pattern: /\bsicoob\b/i, label: 'Sicoob' },
  { pattern: /\bsicredi\b/i, label: 'Sicredi' },
  { pattern: /\bpagbank\b|\bpagseguro\b/i, label: 'PagBank' },
  { pattern: /\bneon\b/i, label: 'Neon' },
  { pattern: /\bxp\s+investimentos\b|\bbanco\s+xp\b/i, label: 'XP' },
];

const STATEMENT_NOISE_CATEGORY_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /^saldo\s+(anterior|inicial|transportado|em\s+\d{2}\/\d{2})/i,
    reason: 'Saldo anterior / inicial',
  },
  {
    pattern: /^saldo\s+(final|atual|dispon[ií]vel|do\s+dia|do\s+per[ií]odo|em\s+conta|bloqueado|total|provis[oó]rio|conta\s+corrente|l[ií]quido)/i,
    reason: 'Saldo do dia / final',
  },
  {
    pattern: /^(?:total|subtotal)\s+(?:de\s+|das?\s+|dos?\s+)?(?:entradas|sa[ií]das|d[eé]bitos|cr[eé]ditos|geral|da\s+fatura|movimenta[çc][oõ]es|lan[çc]amentos|do\s+dia|no\s+per[ií]odo|despesas)/i,
    reason: 'Linha de total / resumo',
  },
  {
    pattern: /^(?:resumo|demonstrativo)\s+(?:do\s+m[eê]s|financeiro|da\s+conta|da\s+fatura|de\s+movimenta)/i,
    reason: 'Linha de total / resumo',
  },
  {
    pattern: /^(?:extrato\s+(?:banc[aá]rio|de\s+conta|conta\s+corrente|mensal|simplificado|consolidado|do\s+per[ií]odo)|movimenta[çc][oõ]es\s+da\s+conta|lan[çc]amentos\s+(?:da\s+conta|do\s+per[ií]odo|futuros))/i,
    reason: 'Cabeçalho do documento',
  },
  {
    pattern: /^data\s+(?:descri[cç][aã]o|hist[oó]rico|lan[cç]amento|movimenta[cç][aã]o|valor|tipo|documento)/i,
    reason: 'Cabeçalho de coluna',
  },
  {
    pattern: /^(?:p[aá]gina|pag\.?|fl\.?)\s*\d+(?:\s*(?:de|\/)\s*\d+)?$/i,
    reason: 'Paginação / rodapé',
  },
  {
    pattern: /^(?:ag[eê]ncia|ag\.?)\b.*\b(?:conta|cc|c\/c)\b/i,
    reason: 'Dados da conta / cabeçalho',
  },
  {
    pattern: /^(?:cliente|titular|correntista|conta\s+corrente|per[ií]odo|emitido\s+em|emiss[aã]o|sac|ouvidoria|central\s+de\s+atendimento|limite\s+(?:cheque|especial|total|dispon[ií]vel)|cheque\s+especial|rende\s+mais|este\s+documento\s+n[aã]o\s+vale|valores\s+em\s+reais|moeda\s*:?\s*brl)\b/i,
    reason: 'Cabeçalho / rodapé informativo',
  },
  {
    pattern: /^(?:nu\s+pagamentos|banco\s+inter|ita[uú]\s+unibanco|banco\s+bradesco|banco\s+santander|banco\s+do\s+brasil|caixa\s+econ[oô]mica|banco\s+c6|mercado\s+pago\s+institui|picpay\s+bank)\b/i,
    reason: 'Cabeçalho / rodapé institucional',
  },
];

function classifyStatementNoiseLine(line: string): string | null {
  const trimmed = line.replace(/\s+/g, ' ').trim();
  if (!trimmed) return 'Linha vazia';
  if (/^[-_=*•.·—–\s|]+$/.test(trimmed)) return 'Separador visual';
  for (const rule of STATEMENT_NOISE_CATEGORY_RULES) {
    if (rule.pattern.test(trimmed)) {
      return rule.reason;
    }
  }
  return null;
}

function detectBrazilianInstitution(text: string): string {
  const sample = text.slice(0, 3500);
  for (const bank of KNOWN_BR_BANKS) {
    if (bank.pattern.test(sample)) {
      return bank.label;
    }
  }
  return '';
}

function detectStatementReferenceYear(text: string): number {
  const periodYearMatch = text.match(
    /(?:per[ií]odo|compet[eê]ncia|emiss[aã]o|refer[eê]ncia|extrato)[^\n]{0,80}\b(20\d{2})\b/i
  );
  if (periodYearMatch) {
    const yr = Number(periodYearMatch[1]);
    if (yr >= 2015 && yr <= 2035) return yr;
  }
  const fullDateMatch = text.match(/\b\d{2}[/.-]\d{2}[/.-](20\d{2})\b/);
  if (fullDateMatch) {
    const yr = Number(fullDateMatch[1]);
    if (yr >= 2015 && yr <= 2035) return yr;
  }
  const isoMatch = text.match(/\b(20\d{2})-\d{2}-\d{2}\b/);
  if (isoMatch) {
    const yr = Number(isoMatch[1]);
    if (yr >= 2015 && yr <= 2035) return yr;
  }
  return new Date().getFullYear();
}

function extractLabeledAmountFromText(text: string, regex: RegExp, takeLast: boolean): number | null {
  let found: number | null = null;
  let m: RegExpExecArray | null;
  const normalizedText = text.replace(/[\u2212\u2013\u2014]/g, '-');
  while ((m = regex.exec(normalizedText)) !== null) {
    const raw = (m[1] || '').trim();
    const parsed = parseSignedLocalizedAmount(raw);
    if (parsed !== null) {
      found = round2(parsed);
      if (!takeLast) return found;
    }
  }
  return found;
}

function extractOpeningBalanceFromText(text: string): number | null {
  return extractLabeledAmountFromText(
    text,
    /(?:saldo\s+(?:anterior|inicial|transportado)\b)(?:[ \t]+(?:em|de)?[ \t]*\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)?[^\n\d(-]{0,24}([+-]?[ \t]*(?:R\$[ \t]*)?(?:\([ \t]*)?[+-]?[ \t]*(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}[ \t]*\)?[ \t]*[+-]?(?:[ \t]*[CD](?!\w))?)/gi,
    false
  );
}

function extractClosingBalanceFromText(text: string): number | null {
  return extractLabeledAmountFromText(
    text,
    /(?:saldo\s+(?:final|atual|dispon[ií]vel|em\s+conta|total|l[ií]quido)\b)(?:[ \t]+(?:em|de)?[ \t]*\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)?[^\n\d(-]{0,24}([+-]?[ \t]*(?:R\$[ \t]*)?(?:\([ \t]*)?[+-]?[ \t]*(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}[ \t]*\)?[ \t]*[+-]?(?:[ \t]*[CD](?!\w))?)/gi,
    true
  );
}

function extractDeclaredTotalsFromText(text: string): {
  declaredTotalCredits: number | null;
  declaredTotalDebits: number | null;
} {
  const credits = extractLabeledAmountFromText(
    text,
    /(?:total\s+(?:de\s+|das?\s+)?(?:entradas|cr[eé]ditos))[^\n\d-]{0,24}([+-]?\s*(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})/gi,
    true
  );
  const debits = extractLabeledAmountFromText(
    text,
    /(?:total\s+(?:de\s+|das?\s+)?(?:sa[ií]das|d[eé]bitos))[^\n\d-]{0,24}([+-]?\s*(?:R\$\s*)?(?:\(\s*)?[+-]?\s*(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}\s*\)?[+-]?)/gi,
    true
  );
  return {
    declaredTotalCredits: credits !== null ? round2(Math.abs(credits)) : null,
    declaredTotalDebits: debits !== null ? round2(Math.abs(debits)) : null,
  };
}

const PT_MONTH_FULL_AND_ABBR_MAP: Record<string, string> = {
  jan: '01',
  janeiro: '01',
  fev: '02',
  fevereiro: '02',
  mar: '03',
  marco: '03',
  abril: '04',
  abr: '04',
  mai: '05',
  maio: '05',
  jun: '06',
  junho: '06',
  jul: '07',
  julho: '07',
  ago: '08',
  agosto: '08',
  set: '09',
  setembro: '09',
  out: '10',
  outubro: '10',
  nov: '11',
  novembro: '11',
  dez: '12',
  dezembro: '12',
};

const PT_MONTH_REGEX_PART =
  '(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)';

const STATEMENT_DATE_TOKEN_PATTERN = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?(?:\\s+\\d{2}:\\d{2}(?::\\d{2})?)?|\\d{1,2}\\s+(?:de\\s+)?${PT_MONTH_REGEX_PART}\\.?(?:\\s+(?:de\\s+)?\\d{2,4})?)`;

// Reconhece valores monetários brasileiros: R$ -189,90 | -R$ 189,90 | (250,00) | 1.500,00- | 1500,00 | 189,90 D | +4.500,00 C
const STATEMENT_AMOUNT_TOKEN_PATTERN =
  '(?:\\(\\s*(?:R\\$\\s*)?(?:\\d{1,3}(?:\\.\\d{3})*|\\d+),\\d{2}\\s*\\)|(?:[+-]\\s*)?(?:R\\$\\s*)?(?:[+-]\\s*)?(?:\\d{1,3}(?:\\.\\d{3})*|\\d+),\\d{2}[+-]?(?:\\s*[CD](?!\\w))?)';

interface ParsedAmountToken {
  raw: string;
  absAmount: number;
  signedAmount: number;
  explicitSign: 'debito' | 'credito' | null;
  index: number;
  endIndex: number;
}

function parseAmountTokenDetails(rawToken: string): {
  absAmount: number;
  signedAmount: number;
  explicitSign: 'debito' | 'credito' | null;
} | null {
  const normalized = rawToken.replace(/[\u2212\u2013\u2014]/g, '-').trim();
  const isParenNeg = /^\(.*\)$/.test(normalized);
  const hasDebitSuffix = /\s*D$/i.test(normalized);
  const hasCreditSuffix = /\s*C$/i.test(normalized);
  const withoutCD = normalized.replace(/\s*[CD]$/i, '').trim();
  const hasTrailingMinus = withoutCD.endsWith('-');
  const hasTrailingPlus = withoutCD.endsWith('+');
  const hasLeadingMinus = /^[-]|^R\$\s*-/i.test(withoutCD);
  const hasLeadingPlus = /^[+]|^R\$\s*\+/i.test(withoutCD);

  const parsedVal = parseSignedLocalizedAmount(normalized);
  if (parsedVal === null || !Number.isFinite(parsedVal)) return null;

  let explicitSign: 'debito' | 'credito' | null = null;
  if (isParenNeg || hasDebitSuffix || hasTrailingMinus || hasLeadingMinus || parsedVal < 0) {
    explicitSign = 'debito';
  } else if (hasCreditSuffix || hasTrailingPlus || hasLeadingPlus) {
    explicitSign = 'credito';
  }

  const absAmount = round2(Math.abs(parsedVal));
  const signedAmount = explicitSign === 'debito' ? -absAmount : absAmount;
  return { absAmount, signedAmount, explicitSign };
}

function extractTrailingAmountTokens(line: string): {
  prefixText: string;
  tokens: ParsedAmountToken[];
} {
  const normalized = line.replace(/[\u2212\u2013\u2014]/g, '-');
  const regex = new RegExp(STATEMENT_AMOUNT_TOKEN_PATTERN, 'gi');
  const allMatches: ParsedAmountToken[] = [];
  let m: RegExpExecArray | null;

  while ((m = regex.exec(normalized)) !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    // Evita capturar números colados em palavras/códigos (ex.: "123456,78" dentro de código, mas aceita espaço/início/pontuação)
    const prevChar = start > 0 ? normalized[start - 1] : ' ';
    const nextChar = end < normalized.length ? normalized[end] : ' ';
    if (/[A-Za-z0-9]/.test(prevChar) && prevChar !== '$') continue;
    if (/[A-Za-z0-9]/.test(nextChar)) continue;

    const details = parseAmountTokenDetails(raw);
    if (!details) continue;
    allMatches.push({
      raw,
      ...details,
      index: start,
      endIndex: end,
    });
  }

  if (allMatches.length === 0) {
    return { prefixText: normalized.trim(), tokens: [] };
  }

  // Verifica se o último token realmente encerra a linha (permitindo espaços ou "-" de coluna vazia após ele)
  const last = allMatches[allMatches.length - 1];
  const trailingJunk = normalized.slice(last.endIndex).trim();
  if (trailingJunk && !/^[-–—/|\s]+$/.test(trailingJunk)) {
    return { prefixText: normalized.trim(), tokens: [] };
  }

  // Coleta até 3 tokens monetários consecutivos no final da linha (ex.: Valor + Saldo, ou Débito + Crédito + Saldo)
  const trailingTokens: ParsedAmountToken[] = [last];
  for (let i = allMatches.length - 2; i >= 0 && trailingTokens.length < 3; i--) {
    const prev = allMatches[i];
    const next = trailingTokens[0];
    const between = normalized.slice(prev.endIndex, next.index).trim();
    // Entre colunas monetárias normalmente só há espaços ou traço placeholder "-"
    if (!between || /^[-–—|]+$/.test(between)) {
      trailingTokens.unshift(prev);
    } else {
      break;
    }
  }

  const firstTrailing = trailingTokens[0];
  let prefixText = normalized.slice(0, firstTrailing.index).trim();
  // Remove traço placeholder de coluna vazia imediatamente antes do valor (ex.: "COMPRA  -  250,00")
  prefixText = prefixText.replace(/\s+[-–—]\s*$/, '').trim();

  return { prefixText, tokens: trailingTokens };
}

function stripTrailingDocCodeFromDescription(desc: string): {
  description: string;
  docCode?: string;
} {
  // Remove número de documento/NSU/autenticação isolado no fim da descrição (ex.: "COMPRA MERCADO  0048219")
  const m = desc.match(/^(.{3,}?)\s{2,}(\d{4,14})$/);
  if (m) {
    return { description: m[1].trim(), docCode: m[2] };
  }
  return { description: desc };
}

/**
 * Parser determinístico (R$ 0 de IA) multipágina e multilinhas para extratos bancários brasileiros
 * em PDF (texto nativo) ou saída de OCR convencional.
 *
 * Lê TODAS as páginas e TODAS as linhas do documento sem truncar na primeira página ou primeira transação,
 * suporta descrições quebradas em 2–4 linhas, continuação de tabelas entre páginas, múltiplos formatos de
 * data e moeda, extração de saldos (inicial, corrente, final) e validação matemática completa.
 */
export function parseBrazilianBankStatementText(params: {
  text: string;
  sourceDocId: string;
  sourceFileName: string;
  knownPagesTotal?: number;
  knownPagesProcessed?: number;
  failedPages?: number[];
  truncated?: boolean;
}): {
  matched: boolean;
  institution: string;
  periodStart: string;
  periodEnd: string;
  openingBalance: number | null;
  statementBalance: number | null;
  expenses: ExtractedExpenseItem[];
  validation: StatementValidationSummary;
  warnings: string[];
} {
  const rawText = String(params.text || '').trim();
  const warnings: string[] = [];

  const emptyValidation = (pagesTotal = 1, pagesProcessed = 1): StatementValidationSummary =>
    validateBankStatementIntegrity({
      expenses: [],
      pagesTotal,
      pagesProcessed,
      failedPages: params.failedPages,
      truncated: params.truncated,
    });

  if (rawText.length < 30) {
    return {
      matched: false,
      institution: '',
      periodStart: '',
      periodEnd: '',
      openingBalance: null,
      statementBalance: null,
      expenses: [],
      validation: emptyValidation(),
      warnings,
    };
  }

  // Não interpretar erroneamente DANFE / NFC-e / Cupom Fiscal como extrato bancário
  const looksLikeFiscalReceipt =
    /\b(danfe|nfc-?e|cupom\s+fiscal|chave\s+de\s+acesso|sat\s+cf-?e|consumidor\s+eletr[oô]nica|valor\s+aproximado\s+dos\s+tributos)\b/i.test(
      rawText
    ) &&
    !/\b(extrato\s+banc[aá]rio|extrato\s+de\s+conta|extrato\s+conta\s+corrente|saldo\s+anterior|fatura\s+do\s+cart[aã]o)\b/i.test(
      rawText
    );

  if (looksLikeFiscalReceipt) {
    return {
      matched: false,
      institution: '',
      periodStart: '',
      periodEnd: '',
      openingBalance: null,
      statementBalance: null,
      expenses: [],
      validation: emptyValidation(),
      warnings,
    };
  }

  const institution = detectBrazilianInstitution(rawText);
  const referenceYear = detectStatementReferenceYear(rawText);
  let openingBalance = extractOpeningBalanceFromText(rawText);
  let statementBalance = extractClosingBalanceFromText(rawText);
  const { declaredTotalCredits, declaredTotalDebits } = extractDeclaredTotalsFromText(rawText);

  // Detecta se o cabeçalho do extrato declara explicitamente colunas separadas de Débito e Crédito
  const hasSeparateDebitCreditHeader =
    /\b(?:d[eé]bito|sa[ií]da)s?\b[^\n]{0,30}\b(?:cr[eé]dito|entrada)s?\b/i.test(rawText);
  const hasRunningBalanceHeader =
    /\b(?:valor|d[eé]bito|cr[eé]dito)\b[^\n]{0,40}\bsaldo\b/i.test(rawText);

  const pageMarkersSeen = new Set<number>();
  let markerTotalPages = 0;

  const rawLines = rawText.split(/\r?\n/);
  const ignoredMap = new Map<string, number>();
  const bumpIgnored = (reason: string) => {
    ignoredMap.set(reason, (ignoredMap.get(reason) || 0) + 1);
  };

  const parseStatementDateToken = (rawToken: string): string => {
    const clean = rawToken
      .replace(
        /^(?:segunda|ter[çc]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?\s*,?\s*/i,
        ''
      )
      .replace(/\s+\d{2}:\d{2}(?::\d{2})?$/, '')
      .trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      return parseFlexibleDate(clean);
    }
    if (/^\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?$/.test(clean)) {
      const parts = clean.split(/[/.-]/);
      const dd = parts[0].padStart(2, '0');
      const mm = parts[1].padStart(2, '0');
      let yyyy = parts[2] || String(referenceYear);
      if (yyyy.length === 2) yyyy = `20${yyyy}`;
      return parseFlexibleDate(`${dd}/${mm}/${yyyy}`);
    }
    const wordMatch = clean.match(
      new RegExp(`^(\\d{1,2})\\s*(?:de\\s+)?(${PT_MONTH_REGEX_PART})\\.?(?:\\s*(?:de\\s+)?(\\d{2,4}))?$`, 'i')
    );
    if (wordMatch) {
      const dd = wordMatch[1].padStart(2, '0');
      const monthKey = wordMatch[2]
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      const mm = PT_MONTH_FULL_AND_ABBR_MAP[monthKey];
      let yyyy = wordMatch[3] || String(referenceYear);
      if (yyyy.length === 2) yyyy = `20${yyyy}`;
      if (mm) return parseFlexibleDate(`${dd}/${mm}/${yyyy}`);
    }
    return '';
  };

  const leadingDateRegex = new RegExp(
    `^(?:(?:segunda|ter[çc]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?\\s*,?\\s*)?(${STATEMENT_DATE_TOKEN_PATTERN})(?:\\s*[-–—|]\\s*|\\s+|$)(.*)$`,
    'i'
  );

  interface RawStatementTx {
    date: string;
    description: string;
    amount: number;
    explicitSign: 'debito' | 'credito' | null;
    balanceAfter: number | null;
    docCode?: string;
    hasAmount: boolean;
  }

  const rawMatches: RawStatementTx[] = [];
  let hasExplicitSignedValues = false;
  let activeHeaderDate = '';
  let pending: { date: string; lines: string[] } | null = null;
  let lastRecordedIdx = -1;

  const flushPendingAsNoiseIfOrphan = () => {
    if (pending) {
      bumpIgnored('Linha textual sem valor monetário');
      pending = null;
    }
  };

  const chooseAmountAndBalance = (
    tokens: ParsedAmountToken[],
    rawLine: string
  ): {
    txToken: ParsedAmountToken;
    balanceAfter: number | null;
    inferredColSign: 'debito' | 'credito' | null;
  } | null => {
    if (tokens.length === 0) return null;

    if (tokens.length === 1) {
      const tok = tokens[0];
      if (tok.absAmount === 0) return null;
      // Em tabelas de 2 colunas Débito / Crédito onde uma coluna está preenchida com "-" ou espaço:
      // ex.: "COMPRA  250,00  -" (débito) vs "SALARIO  -  4.500,00" (crédito)
      let inferredColSign: 'debito' | 'credito' | null = null;
      if (hasSeparateDebitCreditHeader && !tok.explicitSign) {
        const afterTok = rawLine.slice(tok.endIndex).trim();
        const beforeTok = rawLine.slice(0, tok.index).trim();
        if (/^[-–—]$/.test(afterTok)) inferredColSign = 'debito';
        else if (/\s[-–—]$/.test(beforeTok)) inferredColSign = 'credito';
      }
      return { txToken: tok, balanceAfter: null, inferredColSign };
    }

    if (tokens.length === 2) {
      const [first, second] = tokens;
      // Caso 2a: Tabela com Débito + Crédito (um deles é 0,00 e o outro > 0)
      if (hasSeparateDebitCreditHeader && !hasRunningBalanceHeader) {
        if (first.absAmount > 0 && second.absAmount === 0) {
          return { txToken: first, balanceAfter: null, inferredColSign: 'debito' };
        }
        if (first.absAmount === 0 && second.absAmount > 0) {
          return { txToken: second, balanceAfter: null, inferredColSign: 'credito' };
        }
      }
      // Caso 2b (mais comum no BR): [Valor da transação] [Saldo corrente após lançamento]
      if (first.absAmount === 0) return null;
      return {
        txToken: first,
        balanceAfter: second.signedAmount,
        inferredColSign: null,
      };
    }

    // 3 tokens: [Débito] [Crédito] [Saldo corrente]
    const [col1, col2, col3] = tokens;
    if (col1.absAmount > 0 && col2.absAmount === 0) {
      return { txToken: col1, balanceAfter: col3.signedAmount, inferredColSign: 'debito' };
    }
    if (col1.absAmount === 0 && col2.absAmount > 0) {
      return { txToken: col2, balanceAfter: col3.signedAmount, inferredColSign: 'credito' };
    }
    // Se ambos forem não-zero (raro), assume penúltimo valor + último saldo
    return {
      txToken: col2.absAmount > 0 ? col2 : col1,
      balanceAfter: col3.signedAmount,
      inferredColSign: null,
    };
  };

  const recordStatementMatch = (
    parsedDate: string,
    rawDescription: string,
    tokens: ParsedAmountToken[],
    rawLine: string
  ): boolean => {
    const cleanDescBase = rawDescription.replace(/\s+/g, ' ').trim();
    if (!cleanDescBase || cleanDescBase.length < 2) return false;

    const noiseReason = classifyStatementNoiseLine(cleanDescBase);
    if (noiseReason) {
      // Aproveita saldo anterior/final caso venha com data na mesma linha (ex.: "01/12/2026 SALDO ANTERIOR 1.500,00")
      if (noiseReason === 'Saldo anterior / inicial' && tokens.length > 0 && openingBalance === null) {
        openingBalance = tokens[tokens.length - 1].signedAmount;
      } else if (noiseReason === 'Saldo do dia / final' && tokens.length > 0) {
        statementBalance = tokens[tokens.length - 1].signedAmount;
      }
      bumpIgnored(noiseReason);
      return false;
    }

    const picked = chooseAmountAndBalance(tokens, rawLine);
    if (!picked || picked.txToken.absAmount <= 0) return false;

    const { description: cleanDesc, docCode } = stripTrailingDocCodeFromDescription(cleanDescBase);
    const explicitSign = picked.txToken.explicitSign ?? picked.inferredColSign;
    if (explicitSign) {
      hasExplicitSignedValues = true;
    }

    rawMatches.push({
      date: parsedDate,
      description: cleanDesc,
      amount: picked.txToken.absAmount,
      explicitSign,
      balanceAfter: picked.balanceAfter,
      docCode,
      hasAmount: true,
    });
    lastRecordedIdx = rawMatches.length - 1;
    return true;
  };

  for (const originalLine of rawLines) {
    const trimmed = originalLine.replace(/[ \t]+/g, (m) => (m.length >= 2 ? '  ' : ' ')).trim();
    if (!trimmed) continue;

    // 1. Marcador de página emitido pelo extrator de PDF / OCR multipágina (preserva activeHeaderDate e pending!)
    const pageMarkerMatch = trimmed.match(/^\[\[PAGE:(\d+)\/(\d+)\]\]$/);
    if (pageMarkerMatch) {
      pageMarkersSeen.add(Number(pageMarkerMatch[1]));
      markerTotalPages = Math.max(markerTotalPages, Number(pageMarkerMatch[2]));
      continue;
    }

    const singleSpaced = trimmed.replace(/\s+/g, ' ').trim();

    // 2. Linhas explícitas de cabeçalho, rodapé, saldo ou resumo
    const noiseReason = classifyStatementNoiseLine(singleSpaced);
    if (noiseReason) {
      flushPendingAsNoiseIfOrphan();
      lastRecordedIdx = -1;
      bumpIgnored(noiseReason);
      continue;
    }

    // 3. Verifica se a linha começa com uma DATA
    const dateLead = singleSpaced.match(leadingDateRegex);
    if (dateLead) {
      const parsedDate = parseStatementDateToken(dateLead[1]);
      if (parsedDate) {
        flushPendingAsNoiseIfOrphan();
        lastRecordedIdx = -1;
        activeHeaderDate = parsedDate;
        const remainderRaw = (dateLead[2] || '').trim();

        // Caso 3a: Linha só com data (cabeçalho de dia: "02 DEZ 2026" ou "05/12/2026")
        if (!remainderRaw) {
          continue;
        }

        // Caso 3b: Cabeçalho de dia seguido de resumo diário (ex.: "02 DEZ 2026 Total de saídas -542,30")
        const remainderNoise = classifyStatementNoiseLine(remainderRaw);
        if (remainderNoise) {
          const { tokens } = extractTrailingAmountTokens(remainderRaw);
          if (remainderNoise === 'Saldo anterior / inicial' && tokens.length > 0 && openingBalance === null) {
            openingBalance = tokens[tokens.length - 1].signedAmount;
          } else if (remainderNoise === 'Saldo do dia / final' && tokens.length > 0) {
            statementBalance = tokens[tokens.length - 1].signedAmount;
          }
          bumpIgnored(remainderNoise);
          continue;
        }

        // Caso 3c: Linha completa na mesma linha (DATA + DESCRIÇÃO + VALOR(ES))
        // Usa a versão `trimmed` (que preserva espaços duplos de colunas) recortada após a data
        const trimmedAfterDate = trimmed.replace(leadingDateRegex, '$2').trim();
        const { prefixText, tokens } = extractTrailingAmountTokens(trimmedAfterDate);
        if (tokens.length > 0 && prefixText.length >= 2) {
          recordStatementMatch(parsedDate, prefixText, tokens, trimmedAfterDate);
          continue;
        }

        // Caso 3d: Transação quebrada em múltiplas linhas — linha 1 tem DATA + início da descrição (sem valor ainda)
        pending = { date: parsedDate, lines: [remainderRaw] };
        continue;
      }
    }

    // 4. Linha SEM data no início: analisa se contém valores monetários no fim
    const { prefixText, tokens } = extractTrailingAmountTokens(trimmed);

    // Caso 4a: Há uma transação pendente (iniciada em linha anterior) e esta linha traz o valor (com ou sem continuação de descrição)
    if (pending) {
      if (tokens.length > 0) {
        const mergedDesc = [...pending.lines, prefixText].filter(Boolean).join(' — ');
        recordStatementMatch(pending.date, mergedDesc, tokens, trimmed);
        pending = null;
        continue;
      }
      // Continua acumulando linhas de descrição da transação pendente (limite 3 linhas para evitar engolir texto inteiro)
      if (pending.lines.length < 3 && singleSpaced.length >= 2 && singleSpaced.length <= 140) {
        pending.lines.push(singleSpaced);
        continue;
      }
      flushPendingAsNoiseIfOrphan();
    }

    // Caso 4b: Sob um cabeçalho de data ativo (Nubank / Inter / C6 / Mercado Pago), linha com descrição + valor
    if (activeHeaderDate && tokens.length > 0 && prefixText.length >= 2) {
      recordStatementMatch(activeHeaderDate, prefixText, tokens, trimmed);
      continue;
    }

    // Caso 4c: Sob um cabeçalho de data ativo, linha de descrição pura (sem valor) pode ser:
    //  (i) detalhe complementar (estabelecimento/beneficiário/CNPJ) da transação que acabou de ser lida
    //      (ex.: "PIX ENVIADO  -287,50" seguida de "SUPERMERCADO ASSAI LTDA"), OU
    //  (ii) início de uma nova transação multilinhas cujo valor virá na próxima linha!
    if (activeHeaderDate && tokens.length === 0 && singleSpaced.length >= 2 && singleSpaced.length <= 120) {
      const prevTx = lastRecordedIdx >= 0 ? rawMatches[lastRecordedIdx] : null;
      const looksLikeNewTxHeader =
        /^(?:transfer[eê]ncia|pix|compra|pag(?:amento|to)|d[eé]bito|ted|doc|boleto|saque|dep[oó]sito|tarifa|sal[aá]rio|estorno|reembolso|rendimento|fatura|recarga)\b/i.test(
          singleSpaced
        );
      const prevLooksGenericWithoutMerchant =
        prevTx !== null &&
        prevTx.description.length < 65 &&
        /^(?:transfer[eê]ncia(?:\s+(?:enviada|recebida))?(?:\s+pelo\s+pix)?|pix\s+(?:enviado|recebido)|compra\s+(?:no\s+)?(?:d[eé]bito|cr[eé]dito|cart[aã]o)|pag(?:amento|to)\s+(?:de\s+)?(?:boleto|fatura|pix)?|ted\s+(?:enviada|recebida)|doc\s+(?:enviado|recebido))$/i.test(
          prevTx.description
        );
      const looksLikeMerchantOrCnpjDetail =
        prevTx !== null &&
        !looksLikeNewTxHeader &&
        (prevLooksGenericWithoutMerchant ||
          /\b(?:ltda|s\.?a\.?|eireli|me|epp|cnpj|cpf|\*{2,3}\.\d{3}\.\d{3})\b/i.test(singleSpaced));

      if (looksLikeMerchantOrCnpjDetail && prevTx) {
        prevTx.description = `${prevTx.description} — ${singleSpaced}`.slice(0, 200);
        continue;
      }

      pending = { date: activeHeaderDate, lines: [singleSpaced] };
      continue;
    }

    bumpIgnored('Linha informativa / não transacional');
  }

  flushPendingAsNoiseIfOrphan();

  // Converte as transações capturadas para ExtractedExpenseItem com classificação determinística
  const expenses: ExtractedExpenseItem[] = [];
  rawMatches.forEach((m, idx) => {
    let rawMovementType: 'debito' | 'credito' = 'debito';
    const normDesc = normalizeTextKey(m.description);
    const clearlyCredit =
      /\b(salario|pix recebido|transferencia recebida|deposito|estorno|rendimento|reembolso|ted recebida|doc recebido|cashback|credito salarial|resgate)\b/.test(
        normDesc
      );
    const clearlyDebit =
      /\b(compra|pagto|pagamento|debito|saque|tarifa|boleto|fatura|pix enviado|transferencia enviada|ted enviada|doc enviado|anuidade|iof|aplicacao)\b/.test(
        normDesc
      );

    if (m.explicitSign) {
      rawMovementType = m.explicitSign;
    } else if (hasExplicitSignedValues) {
      rawMovementType = clearlyDebit && !clearlyCredit ? 'debito' : 'credito';
    } else {
      rawMovementType = clearlyCredit && !clearlyDebit ? 'credito' : 'debito';
    }

    expenses.push(
      buildClassifiedExpenseItem({
        id: `${params.sourceDocId}_pdftxt_${idx + 1}`,
        sourceDocId: params.sourceDocId,
        sourceFileName: params.sourceFileName,
        description: m.description,
        amount: m.amount,
        date: m.date,
        rawMovementType,
        institution,
        externalTransactionId: m.docCode,
        balanceAfter: m.balanceAfter,
        missingFields: [],
      })
    );
  });

  const pagesTotal = Math.max(
    params.knownPagesTotal ?? 0,
    markerTotalPages,
    pageMarkersSeen.size,
    1
  );
  const pagesProcessed =
    params.knownPagesProcessed !== undefined
      ? params.knownPagesProcessed
      : pageMarkersSeen.size > 0
        ? pageMarkersSeen.size
        : pagesTotal;

  // Se o extrato não trouxe linha explícita "Saldo final", mas todas/últimas transações trouxeram saldo corrente, usa o último saldo corrente
  if (statementBalance === null && expenses.length > 0) {
    const withBal = expenses.filter((e) => typeof e.balanceAfter === 'number');
    if (withBal.length > 0) {
      statementBalance = withBal[withBal.length - 1].balanceAfter ?? null;
    }
  }

  const ignoredReasons: StatementIgnoredReasonSummary[] = Array.from(ignoredMap.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  const validation = validateBankStatementIntegrity({
    expenses,
    openingBalance,
    closingBalance: statementBalance,
    declaredTotalCredits,
    declaredTotalDebits,
    pagesTotal,
    pagesProcessed,
    failedPages: params.failedPages,
    truncated: params.truncated,
    ignoredReasons,
  });

  if (expenses.length === 0) {
    return {
      matched: false,
      institution,
      periodStart: '',
      periodEnd: '',
      openingBalance,
      statementBalance,
      expenses: [],
      validation,
      warnings,
    };
  }

  const sortedDates = expenses
    .map((e) => e.date)
    .filter(Boolean)
    .sort();

  return {
    matched: true,
    institution,
    periodStart: sortedDates[0] || '',
    periodEnd: sortedDates[sortedDates.length - 1] || '',
    openingBalance,
    statementBalance,
    expenses,
    validation,
    warnings: [...warnings, ...validation.issues],
  };
}

