import type {
  EstablishmentDivisionId,
  ProductStandardizationRecord,
  ProductStandardizationSource,
} from '../src/types/index.js';
import {
  classifyProductCategory,
  normalizeCanonicalProduct,
  normalizeCatalogText,
  standardizeProductLocally,
} from '../src/services/basketCatalog.js';
import { matchBrandInProductText } from '../src/services/rulesCatalog.js';

export interface ProductStandardizationInput {
  id: string;
  rawName: string;
  brand?: string;
  packageSize?: number | null;
  packageUnit?: string;
  unit?: string;
  divisionHint?: EstablishmentDivisionId;
}

export interface ProductStandardizationOutput {
  id: string;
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
  aiUsed: boolean;
}

const TOKEN_STOPWORDS = new Set([
  'de',
  'da',
  'do',
  'das',
  'dos',
  'com',
  'sem',
  'para',
  'em',
  'un',
  'und',
  'unid',
  'pct',
  'pc',
  'cx',
  'fd',
  'lt',
  'tp',
  'c',
]);

function extractComparableTokens(text: string): Set<string> {
  const norm = normalizeCatalogText(text);
  const tokens = norm
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !TOKEN_STOPWORDS.has(tok) && !/^\d+$/.test(tok));
  return new Set(tokens);
}

function jaccardTokenSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function hasCompatiblePackaging(
  aSize: number | null,
  aUnit: string,
  bSize: number | null | undefined,
  bUnit: string | undefined
): boolean {
  const normAUnit = normalizeCatalogText(aUnit || '');
  const normBUnit = normalizeCatalogText(bUnit || '');
  const hasA = typeof aSize === 'number' && aSize > 0 && Boolean(normAUnit);
  const hasB = typeof bSize === 'number' && bSize > 0 && Boolean(normBUnit);

  // Nunca mesclar embalagens diferentes nem assumir compatibilidade quando apenas uma tem medida
  if (hasA && hasB) {
    return normAUnit === normBUnit && Math.abs(aSize - (bSize as number)) <= 0.01;
  }
  if (!hasA && !hasB) {
    return true;
  }
  return false;
}

function findDeterministicCatalogMatch(
  candidate: {
    standardizedName: string;
    brand: string;
    productVariant: string;
    packageSize: number | null;
    packageUnit: string;
  },
  userStandardizations: ProductStandardizationRecord[]
): ProductStandardizationRecord | null {
  if (userStandardizations.length === 0) return null;

  const candTokens = extractComparableTokens(candidate.standardizedName);
  if (candTokens.size < 2) return null;

  const candBrand = normalizeCatalogText(candidate.brand);
  const candVariant = normalizeCatalogText(candidate.productVariant);

  let bestRecord: ProductStandardizationRecord | null = null;
  let bestScore = 0;

  for (const rec of userStandardizations) {
    // Nunca mesclar marcas distintas
    const recBrand = normalizeCatalogText(rec.brand || '');
    if (candBrand && recBrand && candBrand !== recBrand) continue;

    // Nunca mesclar variantes distintas (ex.: Integral vs Desnatado, Tipo 1 vs Parboilizado)
    const recVariant = normalizeCatalogText(rec.productVariant || '');
    if (candVariant && recVariant && candVariant !== recVariant) continue;

    // Nunca mesclar embalagens/volumes distintos
    if (!hasCompatiblePackaging(candidate.packageSize, candidate.packageUnit, rec.packageSize, rec.packageUnit)) {
      continue;
    }

    const recTokens = extractComparableTokens(rec.standardizedName || rec.rawSample || rec.rawPattern);
    const score = jaccardTokenSimilarity(candTokens, recTokens);
    if (score >= 0.75 && score > bestScore) {
      bestScore = score;
      bestRecord = rec;
    }
  }

  return bestRecord;
}

/**
 * Pipeline 100% determinístico de padronização de produtos em 4 camadas (sem IA generativa, R$ 0):
 * 1) Aliases exatos confirmados pelo próprio usuário (isolado por conta)
 * 2) Dicionário local de abreviações de cupons fiscais BR + extração determinística de marca e variante
 * 3) Similaridade lexical controlada (Jaccard >= 0,75) com o histórico confirmado do usuário,
 *    sem jamais misturar marcas, variantes ou tamanhos de embalagem distintos
 * 4) Preservação limpa do nome original sem inventar atributos ausentes
 */
export async function standardizeProductsHybrid(params: {
  items: ProductStandardizationInput[];
  userStandardizations?: ProductStandardizationRecord[];
}): Promise<{ outputs: ProductStandardizationOutput[]; aiCallsUsed: number }> {
  const userStandardizations = params.userStandardizations || [];
  const outputs: ProductStandardizationOutput[] = [];

  for (const item of params.items) {
    const local = standardizeProductLocally(
      {
        rawName: item.rawName,
        brand: item.brand,
        packageSize: item.packageSize,
        packageUnit: item.packageUnit,
        unit: item.unit,
        divisionHint: item.divisionHint,
      },
      userStandardizations
    );

    // Extração determinística de marca conhecida do varejo BR apenas quando explicitamente presente no texto
    const detectedBrand =
      local.brand || matchBrandInProductText(item.rawName) || matchBrandInProductText(local.standardizedName);

    let finalOutput: ProductStandardizationOutput = {
      id: item.id,
      originalReceiptName: local.originalReceiptName,
      standardizedName: local.standardizedName,
      canonicalProductKey: local.canonicalProductKey,
      canonicalLabel: local.canonicalLabel,
      brand: detectedBrand,
      productVariant: local.productVariant,
      productCategory: local.productCategory,
      division: local.division,
      packageSize: local.packageSize,
      packageUnit: local.packageUnit,
      source: local.source,
      aiUsed: false,
    };

    // Camada 3: Similaridade lexical estrita com o catálogo confirmado do próprio usuário
    if (local.isAmbiguous && local.source !== 'user_learned' && userStandardizations.length > 0) {
      const similar = findDeterministicCatalogMatch(
        {
          standardizedName: local.standardizedName,
          brand: detectedBrand,
          productVariant: local.productVariant,
          packageSize: local.packageSize,
          packageUnit: local.packageUnit,
        },
        userStandardizations
      );

      if (similar) {
        const norm = normalizeCanonicalProduct(
          similar.standardizedName,
          local.packageSize ?? similar.packageSize ?? null,
          local.packageUnit || similar.packageUnit || ''
        );
        const resolvedCategory = similar.productCategory
          ? {
              division: similar.establishmentDivision || local.division,
              productCategory: similar.productCategory,
            }
          : classifyProductCategory(similar.standardizedName, similar.establishmentDivision || local.division);

        finalOutput = {
          ...finalOutput,
          standardizedName: similar.standardizedName,
          canonicalProductKey: similar.canonicalProductKey || norm.canonicalProductKey,
          canonicalLabel: norm.canonicalLabel || similar.standardizedName,
          brand: detectedBrand || similar.brand || '',
          productVariant: local.productVariant || similar.productVariant || norm.productVariant,
          productCategory: resolvedCategory.productCategory,
          division: resolvedCategory.division,
          source: 'user_learned',
          aiUsed: false,
        };
      }
    }

    outputs.push(finalOutput);
  }

  return {
    outputs,
    aiCallsUsed: 0,
  };
}

/** Alias explícito para a arquitetura 100% determinística (Code-First). */
export const standardizeProductsDeterministic = standardizeProductsHybrid;
