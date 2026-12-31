import type {
  ClassificationSource,
  EstablishmentDivisionId,
  EstablishmentPreferenceRecord,
  SmartImportConfidence,
} from '../src/types/index.js';
import {
  classifyCnaeToDivision,
  classifyEstablishmentLocally,
  extractCnpjFromText,
  getDivisionDefinition,
  normalizeCnpjDigits,
} from '../src/services/basketCatalog.js';
import { evaluateExpenseCategoryRules } from '../src/services/rulesCatalog.js';

export interface BrasilApiCnpjResponse {
  cnpj?: string;
  razao_social?: string;
  nome_fantasia?: string;
  cnae_fiscal?: number | string;
  cnae_fiscal_descricao?: string;
  cnaes_secundarios?: Array<{
    codigo?: number | string;
    descricao?: string;
  }>;
}

export interface EstablishmentClassificationInput {
  id: string;
  description?: string;
  establishment?: string;
  cnpj?: string;
  amount?: number | null;
}

export interface EstablishmentClassificationOutput {
  id: string;
  division: EstablishmentDivisionId;
  divisionLabel: string;
  confidence: SmartImportConfidence;
  source: ClassificationSource;
  reason: string;
  resolvedName?: string;
  resolvedCnpj?: string;
  cnaeCode?: string;
  cnaeDescription?: string;
  confirmedByPreference?: boolean;
}

// Cache em memória limitado (TTL 24h, máx. 2.000 CNPJs) para zero custo e baixa latência
interface CachedCnpjEntry {
  expiresAt: number;
  data: BrasilApiCnpjResponse | null;
}

const CNPJ_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CNPJ_CACHE_MAX_SIZE = 2000;
const cnpjLookupCache = new Map<string, CachedCnpjEntry>();

export function clearCnpjLookupCache(): void {
  cnpjLookupCache.clear();
}

/**
 * Consulta gratuita de CNPJ via BrasilAPI (https://brasilapi.com.br/api/cnpj/v1/{cnpj})
 * com validação estrita de 14 dígitos numéricos (proteção contra SSRF), timeout curto e cache em memória.
 */
export async function lookupCnpjViaBrasilApi(
  rawCnpj: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 4000
): Promise<BrasilApiCnpjResponse | null> {
  const digits = normalizeCnpjDigits(rawCnpj);
  if (!/^\d{14}$/.test(digits)) {
    return null;
  }

  const now = Date.now();
  const cached = cnpjLookupCache.get(digits);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  // Origem estritamente fixada — jamais aceitar URL arbitrária do cliente
  const endpoint = `https://brasilapi.com.br/api/cnpj/v1/${digits}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'IPCA-MinhaCasa/1.0',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 404 || response.status === 400) {
        // Cache negativo curto (1h) para evitar consultas repetidas a CNPJs inexistentes
        setCnpjCacheEntry(digits, null, 60 * 60 * 1000);
      }
      return null;
    }

    const payload = (await response.json()) as BrasilApiCnpjResponse;
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    setCnpjCacheEntry(digits, payload, CNPJ_CACHE_TTL_MS);
    return payload;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function setCnpjCacheEntry(digits: string, data: BrasilApiCnpjResponse | null, ttlMs: number): void {
  if (cnpjLookupCache.size >= CNPJ_CACHE_MAX_SIZE) {
    const oldestKey = cnpjLookupCache.keys().next().value;
    if (oldestKey) cnpjLookupCache.delete(oldestKey);
  }
  cnpjLookupCache.set(digits, {
    expiresAt: Date.now() + ttlMs,
    data,
  });
}

/**
 * Cascata 100% determinística e gratuita de identificação de estabelecimentos (sem IA generativa):
 * 1) Preferências aprendidas e confirmadas pelo próprio usuário (CNPJ ou nome normalizado)
 * 2) Regras locais contextuais + catálogo modular declarativo de regras brasileiras
 * 3) Consulta gratuita à BrasilAPI por CNPJ (CNAE principal/secundários + nome fantasia/razão social)
 * 4) Fallback explícito "nao_identificado" solicitando confirmação simples do usuário
 */
export async function classifyEstablishmentsHybrid(params: {
  items: EstablishmentClassificationInput[];
  preferences?: EstablishmentPreferenceRecord[];
  fetchImpl?: typeof fetch;
  enableCnpjLookup?: boolean;
}): Promise<EstablishmentClassificationOutput[]> {
  const preferences = params.preferences || [];
  const fetchImpl = params.fetchImpl ?? fetch;
  const enableCnpjLookup = params.enableCnpjLookup !== false;

  const results = new Map<string, EstablishmentClassificationOutput>();

  for (const item of params.items) {
    const cnpj = normalizeCnpjDigits(item.cnpj) || extractCnpjFromText(item.description);

    // Estágios 1 e 2a: Preferência aprendida do usuário -> Regras locais contextuais
    const local = classifyEstablishmentLocally({
      text: item.description,
      establishment: item.establishment,
      cnpj,
      preferences,
    });

    if (local.division !== 'nao_identificado') {
      const def = getDivisionDefinition(local.division);
      results.set(item.id, {
        id: item.id,
        division: local.division,
        divisionLabel: def.label,
        confidence: local.confidence,
        source: local.source,
        reason: local.reason,
        resolvedName: item.establishment || undefined,
        resolvedCnpj: cnpj || undefined,
        confirmedByPreference: local.source === 'user_learned',
      });
      continue;
    }

    // Estágio 2b: Catálogo modular declarativo de regras (redes comerciais, concessionárias, serviços)
    const modularRule = evaluateExpenseCategoryRules({
      description: item.description || item.establishment || '',
      institution: item.establishment,
    });
    if (modularRule.matched && modularRule.division !== 'nao_identificado') {
      const def = getDivisionDefinition(modularRule.division);
      results.set(item.id, {
        id: item.id,
        division: modularRule.division,
        divisionLabel: def.label,
        confidence: modularRule.confidence,
        source: 'local_rules',
        reason: modularRule.reason,
        resolvedName: item.establishment || undefined,
        resolvedCnpj: cnpj || undefined,
        confirmedByPreference: false,
      });
      continue;
    }

    // Estágio 3: BrasilAPI gratuita de CNPJ (quando houver CNPJ de 14 dígitos)
    if (enableCnpjLookup && cnpj) {
      const cnpjData = await lookupCnpjViaBrasilApi(cnpj, fetchImpl);
      if (cnpjData) {
        const resolvedName =
          String(cnpjData.nome_fantasia || cnpjData.razao_social || item.establishment || '').trim() ||
          undefined;

        // 3a. Tenta CNAE principal
        let cnaeMatch = classifyCnaeToDivision(cnpjData.cnae_fiscal, cnpjData.cnae_fiscal_descricao);

        // 3b. Tenta CNAEs secundários se o principal não mapeou
        if (!cnaeMatch && Array.isArray(cnpjData.cnaes_secundarios)) {
          for (const sec of cnpjData.cnaes_secundarios) {
            const candidate = classifyCnaeToDivision(sec.codigo, sec.descricao);
            if (candidate) {
              cnaeMatch = { ...candidate, confidence: 'media' };
              break;
            }
          }
        }

        // 3c. Tenta nome fantasia / razão social pelas regras locais e catálogo modular
        if (!cnaeMatch && resolvedName) {
          const byOfficialName = classifyEstablishmentLocally({
            establishment: resolvedName,
            text: cnpjData.razao_social,
          });
          if (byOfficialName.division !== 'nao_identificado') {
            cnaeMatch = {
              division: byOfficialName.division,
              confidence: byOfficialName.confidence,
              reason: `Identificado via CNPJ (${resolvedName}).`,
            };
          } else {
            const byModularOfficial = evaluateExpenseCategoryRules({
              description: `${resolvedName} ${cnpjData.razao_social || ''}`,
            });
            if (byModularOfficial.matched && byModularOfficial.division !== 'nao_identificado') {
              cnaeMatch = {
                division: byModularOfficial.division,
                confidence: byModularOfficial.confidence,
                reason: `Identificado via CNPJ (${resolvedName}) — ${byModularOfficial.reason}`,
              };
            }
          }
        }

        if (cnaeMatch) {
          const def = getDivisionDefinition(cnaeMatch.division);
          results.set(item.id, {
            id: item.id,
            division: cnaeMatch.division,
            divisionLabel: def.label,
            confidence: cnaeMatch.confidence,
            source: 'brasilapi_cnae',
            reason: cnaeMatch.reason,
            resolvedName,
            resolvedCnpj: cnpj,
            cnaeCode: cnpjData.cnae_fiscal ? String(cnpjData.cnae_fiscal) : undefined,
            cnaeDescription: cnpjData.cnae_fiscal_descricao || undefined,
            confirmedByPreference: false,
          });
          continue;
        }
      }
    }

    // Estágio 4: Fallback seguro e transparente — nunca adivinha quando a confiança é baixa
    const fallbackDef = getDivisionDefinition('nao_identificado');
    results.set(item.id, {
      id: item.id,
      division: 'nao_identificado',
      divisionLabel: fallbackDef.label,
      confidence: 'baixa',
      source: 'unclassified',
      reason: 'Estabelecimento não identificado automaticamente — confirme a categoria na cesta.',
      resolvedName: item.establishment || undefined,
      resolvedCnpj: cnpj || undefined,
      confirmedByPreference: false,
    });
  }

  return params.items.map((item) => results.get(item.id)!);
}

/** Alias explícito para a arquitetura 100% determinística (Code-First). */
export const classifyEstablishmentsDeterministic = classifyEstablishmentsHybrid;
