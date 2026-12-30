import { unzipSync } from 'fflate';
import type {
  BasketItem,
  DetectedRecurrenceCandidate,
  ExpenseSmartCategory,
  ExtractedExpenseItem,
  ExtractedProductItem,
  ExtractedSalaryEntry,
  PriceRecord,
  ProfileMode,
  SalaryValueKind,
  SmartImportConfidence,
  SmartImportDocumentType,
} from '../../types';
import { parseCsvLine, parseLocalizedNumber } from '../../utils/csvImport';

export const SMART_EXPENSE_CATEGORIES: readonly ExpenseSmartCategory[] = [
  'Alimentação',
  'Moradia',
  'Transporte',
  'Saúde',
  'Educação',
  'Lazer',
  'Vestuário',
  'Assinaturas',
  'Serviços',
  'Outros gastos',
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
        return 'Matéria-prima e Insumos';
      case 'Moradia':
        return 'Infraestrutura e Aluguel';
      case 'Transporte':
        return 'Logística e Entregas';
      case 'Assinaturas':
      case 'Serviços':
        return 'Serviços e Tecnologia';
      case 'Saúde':
      case 'Educação':
      case 'Vestuário':
      case 'Lazer':
      case 'Outros gastos':
      default:
        return 'Custos Operacionais';
    }
  }
  if (mode === 'estudante') {
    switch (category) {
      case 'Alimentação':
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
        return 'Serviços';
      case 'Outros gastos':
      default:
        return 'Outros Gastos';
    }
  }
  switch (category) {
    case 'Alimentação':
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
    case 'Lazer':
    case 'Serviços':
    case 'Outros gastos':
    default:
      return 'Despesas pessoais';
  }
}

export function isEssentialSmartCategory(category: ExpenseSmartCategory): boolean {
  return (
    category === 'Alimentação' ||
    category === 'Moradia' ||
    category === 'Transporte' ||
    category === 'Saúde' ||
    category === 'Educação'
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
  const text = String(raw ?? '').trim();
  if (!text) return null;

  let negative = false;
  let cleaned = text.replace(/R\$/gi, '').trim();
  if (/^\(.*\)$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.endsWith('D') || cleaned.endsWith('-')) {
    negative = true;
    cleaned = cleaned.slice(0, -1).trim();
  } else if (cleaned.endsWith('C') || cleaned.endsWith('+')) {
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

export function parseNfeXml(params: {
  xmlText: string;
  sourceDocId: string;
  sourceFileName: string;
}): {
  establishment: string;
  purchaseDate: string;
  documentTotal: number | null;
  products: ExtractedProductItem[];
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

  const ideBlock = getXmlTagValue(params.xmlText, 'ide');
  const rawDate = getXmlTagValue(ideBlock, 'dhEmi') || getXmlTagValue(ideBlock, 'dEmi');
  const purchaseDate = parseFlexibleDate(rawDate);

  const icmsTotBlock = getXmlTagValue(params.xmlText, 'ICMSTot');
  const documentTotal = parseSignedLocalizedAmount(getXmlTagValue(icmsTotBlock, 'vNF'));

  const detRegex = /<(?:[a-zA-Z0-9_]+:)?det\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?det>/gi;
  const products: ExtractedProductItem[] = [];
  let detMatch: RegExpExecArray | null;
  let index = 0;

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

  return {
    establishment,
    purchaseDate,
    documentTotal,
    products,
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
  expenses: ExtractedExpenseItem[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const org = readOfxTag(params.ofxText, 'ORG');
  const bankId = readOfxTag(params.ofxText, 'BANKID');
  const institution = org || (bankId ? `Banco ${bankId}` : '');

  const expenses: ExtractedExpenseItem[] = [];
  const trnRegex = /<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>|<\/BANKTRANLIST>|$))/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = trnRegex.exec(params.ofxText)) !== null) {
    const block = match[1];
    const trnType = readOfxTag(block, 'TRNTYPE').toUpperCase();
    const dtPosted = parseFlexibleDate(readOfxTag(block, 'DTPOSTED'));
    const trnAmt = parseSignedLocalizedAmount(readOfxTag(block, 'TRNAMT'));
    const name = readOfxTag(block, 'NAME');
    const memo = readOfxTag(block, 'MEMO');
    const description = [name, memo]
      .filter((part, i, arr) => part && arr.indexOf(part) === i)
      .join(' — ')
      .trim();

    if (!description && trnAmt === null) continue;
    idx += 1;

    const isCredit = (trnAmt !== null && trnAmt > 0) || trnType === 'CREDIT' || trnType === 'DEP';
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
        missingFields,
      })
    );
  }

  if (expenses.length === 0) {
    warnings.push('Nenhuma transação (<STMTTRN>) encontrada no arquivo OFX.');
  }

  return { institution, expenses, warnings };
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
}): ExtractedExpenseItem {
  const norm = normalizeTextKey(params.description);
  const isInternalTransfer = INTERNAL_TRANSFER_PATTERNS.some((re) => re.test(norm));
  const isCardBillPayment = CARD_BILL_PAYMENT_PATTERNS.some((re) => re.test(norm));

  const movementType: ExtractedExpenseItem['movementType'] = isInternalTransfer
    ? 'transferencia'
    : isCardBillPayment
      ? 'pagamento_cartao'
      : params.rawMovementType;

  // Verifica se o arquivo já trouxe categoria explícita compatível
  let category: ExpenseSmartCategory = 'Outros gastos';
  let categoryConfidence: SmartImportConfidence = 'baixa';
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
    const det = classifyDescriptionDeterministic(params.description, 'Outros gastos');
    category = det.category;
    categoryConfidence = det.confidence;
    categoryReason = det.reason;
  }

  let included = true;
  let exclusionReason: string | undefined;

  if (params.rawMovementType === 'credito' && !isInternalTransfer && !isCardBillPayment) {
    included = false;
    exclusionReason = 'Entrada/crédito no extrato (não contabilizada como despesa).';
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

  return {
    id: params.id,
    sourceDocId: params.sourceDocId,
    sourceFileName: params.sourceFileName,
    description: params.description.slice(0, 200),
    amount: params.amount,
    date: params.date,
    movementType,
    institution: params.institution.slice(0, 120),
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
  if (norm.includes('aliment') || norm.includes('mercado') || norm.includes('comida')) return 'Alimentação';
  if (norm.includes('morad') || norm.includes('habit') || norm.includes('casa') || norm.includes('aluguel')) return 'Moradia';
  if (norm.includes('transp') || norm.includes('combust') || norm.includes('carro')) return 'Transporte';
  if (norm.includes('saud') || norm.includes('farmac') || norm.includes('medic')) return 'Saúde';
  if (norm.includes('educ') || norm.includes('estud') || norm.includes('curso')) return 'Educação';
  if (norm.includes('lazer') || norm.includes('entret') || norm.includes('viag')) return 'Lazer';
  if (norm.includes('vest') || norm.includes('roupa') || norm.includes('calcad')) return 'Vestuário';
  if (norm.includes('assinat') || norm.includes('stream') || norm.includes('comunic') || norm.includes('internet')) return 'Assinaturas';
  if (norm.includes('servic')) return 'Serviços';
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
 * Deduplica transações dentro do lote e contra lançamentos já cadastrados.
 */
export function deduplicateExpenses(
  expenses: ExtractedExpenseItem[],
  existingItems: BasketItem[] = []
): ExtractedExpenseItem[] {
  const seenSignatures = new Set<string>();
  const existingNameSpend = new Map<string, BasketItem>();

  for (const item of existingItems) {
    if (item.isArchived) continue;
    existingNameSpend.set(normalizeRecurrenceKey(item.name), item);
  }

  return expenses.map((exp) => {
    const sig = `${normalizeTextKey(exp.description)}||${exp.date || 'nodate'}||${exp.amount ?? 'noamt'}||${exp.movementType}`;
    if (seenSignatures.has(sig)) {
      return {
        ...exp,
        isPossibleDuplicate: true,
        included: false,
        exclusionReason: 'Lançamento duplicado nos documentos enviados.',
      };
    }
    seenSignatures.add(sig);

    const existingMatch = existingNameSpend.get(normalizeRecurrenceKey(exp.description));
    if (
      existingMatch &&
      exp.amount !== null &&
      Math.abs(existingMatch.monthlySpend - exp.amount) <= 0.05 &&
      exp.date &&
      existingMatch.currentPriceDate === exp.date
    ) {
      return {
        ...exp,
        isPossibleDuplicate: true,
        matchedExistingItemId: existingMatch.id,
        included: false,
        exclusionReason: `Já registrado anteriormente como "${existingMatch.name}" na mesma data e valor.`,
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
  const activeExisting = existingItems.filter((i) => !i.isArchived);
  const existingByKey = new Map<string, BasketItem>();

  for (const item of activeExisting) {
    const key = normalizeProductMatchKey(item.name, item.unit);
    existingByKey.set(key, item);
    // Também indexa só pelo nome normalizado para capturar variação de unidade/embalagem
    const nameOnly = normalizeTextKey(item.name);
    if (!existingByKey.has(nameOnly)) {
      existingByKey.set(nameOnly, item);
    }
  }

  const existingQuoteSigs = new Set<string>();
  for (const pr of existingPrices) {
    const quoteSig = `${pr.itemId}||${pr.referenceDate}||${round2(pr.price)}`;
    existingQuoteSigs.add(quoteSig);
  }

  const seenInBatch = new Set<string>();

  return products.map((prod) => {
    const exactBatchSig = `${normalizeTextKey(prod.name)}||${normalizeTextKey(prod.brand)}||${prod.purchaseDate}||${prod.unitPrice ?? 'na'}||${prod.quantity ?? 'na'}||${normalizeTextKey(prod.establishment)}`;
    if (seenInBatch.has(exactBatchSig)) {
      return {
        ...prod,
        isPossibleDuplicate: true,
        duplicateAction: 'skip',
        included: false,
        warnings: [
          ...prod.warnings,
          'Item idêntico duplicado neste mesmo lote de importação.',
        ],
      };
    }
    seenInBatch.add(exactBatchSig);

    const exactMatch =
      existingByKey.get(normalizeProductMatchKey(prod.name, prod.unit)) ||
      existingByKey.get(normalizeTextKey(prod.name));

    if (exactMatch) {
      const quoteSig = `${exactMatch.id}||${prod.purchaseDate}||${prod.unitPrice !== null ? round2(prod.unitPrice) : 'na'}`;
      const isExactSameQuote =
        existingQuoteSigs.has(quoteSig) ||
        (prod.purchaseDate &&
          exactMatch.currentPriceDate === prod.purchaseDate &&
          prod.unitPrice !== null &&
          Math.abs(exactMatch.currentPrice - prod.unitPrice) <= 0.01);

      return {
        ...prod,
        isPossibleDuplicate: true,
        matchedExistingItemId: exactMatch.id,
        matchedExistingItemName: exactMatch.name,
        duplicateAction: isExactSameQuote ? 'skip' : 'update_price',
        included: !isExactSameQuote,
        warnings: [
          ...prod.warnings,
          isExactSameQuote
            ? `Cotação já registrada para "${exactMatch.name}" nesta mesma data e valor.`
            : `Produto já existe na cesta ("${exactMatch.name}") — ao confirmar, atualizará o histórico de preços sem duplicar o item.`,
        ],
      };
    }

    return prod;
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
  const header = lines[0];
  const semiCount = (header.match(/;/g) || []).length;
  const commaCount = (header.match(/,/g) || []).length;
  const tabCount = (header.match(/\t/g) || []).length;
  const delimiter = tabCount > semiCount && tabCount > commaCount ? '\t' : semiCount >= commaCount ? ';' : ',';
  return lines.map((line) => parseCsvLine(line, delimiter));
}

function findHeaderIndex(headersNorm: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headersNorm.findIndex((h) => h === cand || h.includes(cand));
    if (idx >= 0) return idx;
  }
  return -1;
}

export function parseSpreadsheetMatrix(params: {
  rows: string[][];
  sourceDocId: string;
  sourceFileName: string;
  fileFormat: 'csv' | 'excel';
  hint?: 'auto' | 'produtos' | 'despesas' | 'salarios';
}): {
  documentType: SmartImportDocumentType;
  products: ExtractedProductItem[];
  expenses: ExtractedExpenseItem[];
  salaries: ExtractedSalaryEntry[];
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

  const headersNorm = params.rows[0].map((h) => normalizeTextKey(h));
  const dataRows = params.rows.slice(1);

  const hasSalaryCols =
    findHeaderIndex(headersNorm, ['salario', 'remuneracao', 'holerite', 'contracheque', 'rendimento', 'bruto', 'liquido']) >= 0;
  const hasProductCols =
    findHeaderIndex(headersNorm, ['produto', 'item', 'mercadoria', 'preco unitario', 'preco pago', 'estabelecimento', 'supermercado', 'marca', 'quantidade', 'unidade']) >= 0;
  const hasStatementCols =
    findHeaderIndex(headersNorm, ['historico', 'transacao', 'lancamento', 'descricao', 'extrato', 'debito', 'credito', 'movimentacao']) >= 0;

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

  const expenses: ExtractedExpenseItem[] = [];
  dataRows.forEach((row, idx) => {
    if (row.every((c) => !c.trim())) return;
    const desc = (colDesc >= 0 ? row[colDesc] : row[1] || row[0] || '').trim();
    const date = colDate >= 0 ? parseFlexibleDate(row[colDate]) : parseFlexibleDate(row[0]);
    const inst = (colInst >= 0 ? row[colInst] : '').trim();
    const explicitCat = colCat >= 0 ? row[colCat] : '';

    let amount: number | null = null;
    let rawMovementType: 'debito' | 'credito' = 'debito';

    const debitVal = colDebit >= 0 ? parseSignedLocalizedAmount(row[colDebit]) : null;
    const creditVal = colCredit >= 0 ? parseSignedLocalizedAmount(row[colCredit]) : null;
    const genericVal = colAmount >= 0 ? parseSignedLocalizedAmount(row[colAmount]) : null;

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
      } else {
        // Convenção bancária: valores negativos em extrato misto são débitos; se toda a planilha tem valores positivos sem sinal, assume débito
        const hasNegativeInSheet = dataRows.some((r) => {
          const v = colAmount >= 0 ? parseSignedLocalizedAmount(r[colAmount]) : null;
          return v !== null && v < 0;
        });
        rawMovementType = hasNegativeInSheet && genericVal > 0 ? 'credito' : 'debito';
      }
    }

    if (!desc && amount === null) return;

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
        missingFields,
        explicitCategory: explicitCat,
      })
    );
  });

  return {
    documentType: params.fileFormat === 'excel' ? 'extrato_excel' : 'extrato_csv',
    products: [],
    expenses,
    salaries: [],
    warnings,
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
