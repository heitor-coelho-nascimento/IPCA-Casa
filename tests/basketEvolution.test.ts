import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ESTABLISHMENT_DIVISIONS,
  PRIMARY_ESTABLISHMENT_DIVISIONS,
  areProductsStrictlyPriceComparable,
  buildEstablishmentPreferenceId,
  classifyProductCategory,
  normalizeCanonicalProduct,
  normalizeExactEstablishmentKey,
  resolveBasketItemDetailLevel,
  resolveBasketItemDivision,
  resolveBasketItemProductCategory,
} from '../src/services/basketCatalog';
import {
  classifyEstablishmentsHybrid,
  clearCnpjLookupCache,
  lookupCnpjViaBrasilApi,
} from '../server/establishmentClassifierService';
import {
  buildConsolidatedReceiptTransaction,
  detectRetroactiveGeneralPurchaseMatches,
  reconcileProductsWithExisting,
} from '../src/services/smartImport/parsers';
import { buildSmartImportAreaCommitBundle } from '../src/services/smartImport/commitPipeline';
import { processBasketEconomics } from '../src/services/economics';
import { getDefaultGroupsForMode } from '../src/services/storage';
import { createServerApp } from '../server';
import type {
  BasketItem,
  EstablishmentPreferenceRecord,
  ExtractedProductItem,
  FamilyProfile,
} from '../src/types';

const TEST_PROFILE: FamilyProfile = {
  id: 'profile_basket_evo',
  name: 'Família Evolução Cesta',
  profileMode: 'pessoal',
  membersCount: 3,
  referenceRegion: 'Brasil',
  currency: 'BRL',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

function makeLegacyItem(overrides: Partial<BasketItem>): BasketItem {
  return {
    id: `item_${Math.random().toString(36).slice(2, 8)}`,
    profileId: TEST_PROFILE.id,
    profileMode: 'pessoal',
    name: 'Item Genérico',
    group: 'Alimentação e bebidas',
    classification: 'Essencial',
    monthlySpend: 100,
    oldPrice: 10,
    currentPrice: 11,
    oldPriceDate: '2025-04-10',
    currentPriceDate: '2026-04-10',
    unit: 'un',
    dataOrigin: 'usuario',
    active: true,
    createdAt: '2025-04-10T00:00:00.000Z',
    updatedAt: '2026-04-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('Evolução da Cesta de Produtos — IPCA-Minha Casa', () => {
  beforeEach(() => {
    clearCnpjLookupCache();
  });

  it('1. Mantém as 9 divisões oficiais (+ Não identificado) com categorias de produto separadas e auto-mapeia itens legados sem perda de dados', () => {
    expect(PRIMARY_ESTABLISHMENT_DIVISIONS).toHaveLength(9);
    expect(ESTABLISHMENT_DIVISIONS).toHaveLength(10);

    for (const div of PRIMARY_ESTABLISHMENT_DIVISIONS) {
      expect(div.productCategories.length).toBeGreaterThanOrEqual(4);
      expect(div.generalPurchaseTitle.length).toBeGreaterThan(10);
    }

    // Auto-mapeamento retrocompatível de itens legados sem establishmentDivision salvo
    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Arroz Branco 5kg', group: 'Alimentação e bebidas' })
      )
    ).toBe('supermercado_alimentacao');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({
          name: 'Almoço em Restaurante Self-Service',
          group: 'Alimentação e bebidas',
        })
      )
    ).toBe('alimentacao_fora_casa');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({
          name: 'Dipirona 500mg',
          group: 'Saúde e cuidados pessoais',
          supplierName: 'Drogaria São Paulo',
        })
      )
    ).toBe('farmacia_saude');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Gasolina Comum', group: 'Transportes' })
      )
    ).toBe('transporte_combustivel');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Conta de Energia Elétrica', group: 'Habitação' })
      )
    ).toBe('moradia_utilidades');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Tênis Esportivo', group: 'Vestuário' })
      )
    ).toBe('vestuario');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Mensalidade Escolar', group: 'Educação' })
      )
    ).toBe('educacao');

    expect(
      resolveBasketItemDivision(
        makeLegacyItem({ name: 'Assinatura Netflix', group: 'Despesas pessoais' })
      )
    ).toBe('lazer_entretenimento');

    // Separação explícita entre categoria do estabelecimento e categoria do produto
    expect(classifyProductCategory('Sabonete Líquido 250ml', 'farmacia_saude')).toEqual({
      division: 'farmacia_saude',
      productCategory: 'Higiene pessoal',
    });
    expect(classifyProductCategory('Leite Integral 1L', 'supermercado_alimentacao')).toEqual({
      division: 'supermercado_alimentacao',
      productCategory: 'Leite',
    });

    // Itens legados de extrato com unit="lançamento" são reconhecidos como general_purchase
    const legacyStatementExpense = makeLegacyItem({
      name: 'Compra Cartão Supermercado XYZ',
      unit: 'lançamento',
    });
    expect(resolveBasketItemDetailLevel(legacyStatementExpense)).toBe('general_purchase');
    expect(resolveBasketItemProductCategory(legacyStatementExpense)).toBe(
      'Compra geral não detalhada'
    );
  });

  it('2. Agrupa produtos canonicamente, mas exige marca + embalagem idênticas para comparação estrita de preços e ignora compras gerais', () => {
    const leiteA = normalizeCanonicalProduct('LEITE INTEGRAL 1L');
    const leiteB = normalizeCanonicalProduct('LEITE 1 LITRO INTEGRAL');
    expect(leiteA.canonicalProductKey).toBe(leiteB.canonicalProductKey);
    expect(leiteA.normalizedSizeValue).toBe(1000);
    expect(leiteA.normalizedSizeUnit).toBe('ml');
    expect(leiteB.normalizedSizeValue).toBe(1000);
    expect(leiteB.normalizedSizeUnit).toBe('ml');

    // Mesma marca + mesma embalagem (1L === 1000ml) -> comparável
    expect(
      areProductsStrictlyPriceComparable(
        { name: 'LEITE INTEGRAL 1L', brand: 'Italac', packageSize: 1, packageUnit: 'L' },
        { name: 'LEITE 1 LITRO INTEGRAL', brand: 'Italac', packageSize: 1000, packageUnit: 'ml' }
      )
    ).toBe(true);

    // Marcas diferentes -> NÃO comparável
    expect(
      areProductsStrictlyPriceComparable(
        { name: 'LEITE INTEGRAL 1L', brand: 'Italac', packageSize: 1, packageUnit: 'L' },
        { name: 'LEITE INTEGRAL 1L', brand: 'Piracanjuba', packageSize: 1, packageUnit: 'L' }
      )
    ).toBe(false);

    // Embalagens diferentes (1kg vs 5kg) -> NÃO comparável
    expect(
      areProductsStrictlyPriceComparable(
        { name: 'Arroz Tipo 1', brand: 'Camil', packageSize: 1, packageUnit: 'kg' },
        { name: 'Arroz Tipo 1', brand: 'Camil', packageSize: 5, packageUnit: 'kg' }
      )
    ).toBe(false);

    // Reconciliação estrita com itens existentes: casa marca+embalagem idênticas, recusa marcas diferentes e ignora general_purchase
    const existingItalac1L = makeLegacyItem({
      id: 'item_leite_italac',
      name: 'LEITE INTEGRAL 1L',
      brand: 'Italac',
      unit: '1L',
      detailLevel: 'detailed_product',
      establishmentDivision: 'supermercado_alimentacao',
    });
    const existingGeneral = makeLegacyItem({
      id: 'item_general_super',
      name: 'LEITE INTEGRAL 1L',
      brand: 'Italac',
      unit: 'lançamento',
      detailLevel: 'general_purchase',
      establishmentDivision: 'supermercado_alimentacao',
    });

    const importedProducts: ExtractedProductItem[] = [
      {
        id: 'p_same',
        sourceDocId: 'doc_1',
        sourceFileName: 'nota.xml',
        name: 'LEITE 1 LITRO INTEGRAL',
        brand: 'Italac',
        quantity: 2,
        unit: 'L',
        packageSize: 1,
        packageUnit: 'L',
        unitPrice: 5.99,
        lineTotal: 11.98,
        purchaseDate: '2026-04-12',
        establishment: 'Mercado Central',
        category: 'Supermercado',
        confidence: 'alta',
        missingFields: [],
        warnings: [],
        isPossibleDuplicate: false,
        duplicateAction: 'create_new',
        included: true,
      },
      {
        id: 'p_other_brand',
        sourceDocId: 'doc_1',
        sourceFileName: 'nota.xml',
        name: 'LEITE INTEGRAL 1L',
        brand: 'Piracanjuba',
        quantity: 2,
        unit: 'L',
        packageSize: 1,
        packageUnit: 'L',
        unitPrice: 6.49,
        lineTotal: 12.98,
        purchaseDate: '2026-04-12',
        establishment: 'Mercado Central',
        category: 'Supermercado',
        confidence: 'alta',
        missingFields: [],
        warnings: [],
        isPossibleDuplicate: false,
        duplicateAction: 'create_new',
        included: true,
      },
    ];

    const reconciled = reconcileProductsWithExisting(
      importedProducts,
      [existingGeneral, existingItalac1L],
      []
    );

    expect(reconciled[0].isPossibleDuplicate).toBe(true);
    expect(reconciled[0].matchedExistingItemId).toBe(existingItalac1L.id);
    expect(reconciled[0].canonicalProductKey).toBe(leiteA.canonicalProductKey);
    // Marca diferente NÃO casa com o item Italac
    expect(reconciled[1].isPossibleDuplicate).toBe(false);
    expect(reconciled[1].matchedExistingItemId).toBeUndefined();
  });

  it('3. Executa a cascata híbrida gratuita (Preferência Exata -> Regras Locais -> BrasilAPI com cache e guarda SSRF -> Gemini IA -> Não identificado)', async () => {
    // Preferência do usuário salva para "MERCADO CENTRAL" (nome exato normalizado)
    const exactKey = normalizeExactEstablishmentKey('COMPRA PIX MERCADO CENTRAL');
    expect(exactKey).toBe('mercado central');
    const prefId = buildEstablishmentPreferenceId('exact_name', exactKey);
    const preferences: EstablishmentPreferenceRecord[] = [
      {
        id: prefId,
        matchKey: exactKey,
        matchType: 'exact_name',
        displayName: 'Mercado Central',
        establishmentDivision: 'alimentacao_fora_casa', // override deliberado pelo usuário
        confirmedByUser: true,
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
      },
    ];

    let brasilApiCallCount = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      brasilApiCallCount += 1;
      if (url === 'https://brasilapi.com.br/api/cnpj/v1/11222333000181') {
        return new Response(
          JSON.stringify({
            cnpj: '11222333000181',
            razao_social: 'COMERCIAL ALPHA LTDA',
            nome_fantasia: 'ALPHA SERVICOS',
            cnae_fiscal: 4771701,
            cnae_fiscal_descricao: 'Comércio varejista de produtos farmacêuticos, sem manipulação de fórmulas',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    };

    // Guarda SSRF: rejeita CNPJ inválido / tentativa de URL injection sem sequer chamar fetch
    expect(await lookupCnpjViaBrasilApi('https://evil.internal/123', mockFetch)).toBeNull();
    expect(await lookupCnpjViaBrasilApi('../../etc/passwd', mockFetch)).toBeNull();
    expect(await lookupCnpjViaBrasilApi('123456', mockFetch)).toBeNull();
    expect(brasilApiCallCount).toBe(0);

    const results = await classifyEstablishmentsHybrid({
      preferences,
      fetchImpl: mockFetch,
      items: [
        // 1) Preferência aprendida exata vence regras locais ("MERCADO CENTRAL" -> alimentacao_fora_casa)
        { id: 'r_pref', description: 'COMPRA PIX MERCADO CENTRAL', establishment: 'MERCADO CENTRAL' },
        // 2) Escopo estrito: "POSTO CENTRAL" NÃO herda preferência de "MERCADO CENTRAL"
        { id: 'r_other', description: 'COMPRA DEBITO POSTO CENTRAL', establishment: 'POSTO CENTRAL' },
        // 3) Regras locais determinísticas
        { id: 'r_super', description: 'COMPRA DEBITO SUPERMERCADO XYZ', establishment: 'SUPERMERCADO XYZ' },
        { id: 'r_drog', description: 'DROGARIA MODELO', establishment: 'DROGARIA MODELO' },
        { id: 'r_ifood', description: 'IFOOD *RESTAURANTE', establishment: 'IFOOD' },
        // 4) BrasilAPI gratuita por CNPJ (nome genérico "ALPHA COMERCIO", CNAE 4771-7/01 -> farmacia_saude)
        { id: 'r_cnpj_1', description: 'PAGAMENTO ALPHA COMERCIO', cnpj: '11.222.333/0001-81' },
        // 5) Mesma consulta de CNPJ deve bater no cache em memória (fetch chamado apenas 1 vez!)
        { id: 'r_cnpj_2', description: 'COMPRA ALPHA COMERCIO', cnpj: '11222333000181' },
        // 6) Motor modular declarativo resolve escola/curso sem IA generativa
        { id: 'r_modular_edu', description: 'PIX ESCOLA CRIATIVA MENSALIDADE' },
        // 7) Fallback seguro: PIX pessoa física ambíguo -> nao_identificado
        { id: 'r_unknown', description: 'PIX ENVIADO JOAO DA SILVA 9981' },
      ],
    });

    const byId = new Map(results.map((r) => [r.id, r]));

    expect(byId.get('r_pref')?.division).toBe('alimentacao_fora_casa');
    expect(byId.get('r_pref')?.source).toBe('user_learned');
    expect(byId.get('r_pref')?.confirmedByPreference).toBe(true);

    expect(byId.get('r_other')?.division).toBe('transporte_combustivel');
    expect(byId.get('r_other')?.source).toBe('local_rules');

    expect(byId.get('r_super')?.division).toBe('supermercado_alimentacao');
    expect(byId.get('r_drog')?.division).toBe('farmacia_saude');
    expect(byId.get('r_ifood')?.division).toBe('alimentacao_fora_casa');

    expect(byId.get('r_cnpj_1')?.division).toBe('farmacia_saude');
    expect(byId.get('r_cnpj_1')?.source).toBe('brasilapi_cnae');
    expect(byId.get('r_cnpj_2')?.division).toBe('farmacia_saude');
    expect(brasilApiCallCount).toBe(1); // Cache validado!

    expect(byId.get('r_modular_edu')?.division).toBe('educacao');
    expect(byId.get('r_modular_edu')?.source).toMatch(/^local_rule/);

    expect(byId.get('r_unknown')?.division).toBe('nao_identificado');
    expect(byId.get('r_unknown')?.source).toBe('unclassified');
  });

  it('4. Separa estritamente gastos gerais da inflação de produtos no motor econômico e calcula cobertura de detalhamento', () => {
    const detailedArroz = makeLegacyItem({
      id: 'item_arroz_det',
      name: 'Arroz Tipo 1 5kg',
      group: 'Alimentação e bebidas',
      establishmentDivision: 'supermercado_alimentacao',
      productCategory: 'Arroz',
      detailLevel: 'detailed_product',
      monthlySpend: 100,
      oldPrice: 20,
      currentPrice: 24, // +20% exato
      unit: '5kg',
    });

    const detailedGasolina = makeLegacyItem({
      id: 'item_gasolina_det',
      name: 'Gasolina Comum',
      group: 'Transportes',
      establishmentDivision: 'transporte_combustivel',
      productCategory: 'Gasolina',
      detailLevel: 'detailed_product',
      monthlySpend: 200,
      oldPrice: 5.5,
      currentPrice: 6.05, // +10% exato
      unit: 'L',
    });

    const generalSupermercado = makeLegacyItem({
      id: 'item_super_geral',
      name: 'COMPRA DE SUPERMERCADO — NÃO DETALHADA · Supermercado XYZ',
      group: 'Alimentação e bebidas',
      establishmentDivision: 'supermercado_alimentacao',
      productCategory: 'Compra geral não detalhada',
      detailLevel: 'general_purchase',
      supplierName: 'Supermercado XYZ',
      monthlySpend: 400,
      // Mesmo se houver oldPrice/currentPrice preenchidos por engano, general_purchase NUNCA pode entrar na inflação de produtos!
      oldPrice: 150,
      currentPrice: 400,
      unit: 'lançamento',
    });

    const withoutGeneral = processBasketEconomics(
      [detailedArroz, detailedGasolina],
      4.5,
      5000,
      5200,
      '2025-04-10',
      '2026-04-10',
      '12M'
    );

    const withGeneral = processBasketEconomics(
      [detailedArroz, detailedGasolina, generalSupermercado],
      4.5,
      5000,
      5200,
      '2025-04-10',
      '2026-04-10',
      '12M'
    );

    // 1) Gasto total soma os R$ 400,00 da compra geral (100 + 200 + 400 = 700)
    expect(withoutGeneral.totalMonthlySpend).toBe(300);
    expect(withGeneral.totalMonthlySpend).toBe(700);

    // 2) Inflação de produtos (ipcaCasa12M) permanece 100% IDÊNTICA — compra geral nunca distorce inflação!
    expect(withGeneral.ipcaCasa12M).toBe(withoutGeneral.ipcaCasa12M);

    const calcGeneral = withGeneral.calculatedItems.find((i) => i.id === generalSupermercado.id);
    expect(calcGeneral?.detailLevel).toBe('general_purchase');
    expect(calcGeneral?.isComparable).toBe(false);
    expect(calcGeneral?.priceChangePercent).toBeNull();
    expect(calcGeneral?.dataState).toBe('sem_comparabilidade');

    // 3) Cobertura de detalhamento transparente (R$ 300 detalhados vs R$ 400 gerais -> <50% detalhado -> alerta)
    expect(withGeneral.detailCoverage?.totalConsumptionSpend).toBe(700);
    expect(withGeneral.detailCoverage?.detailedSpend).toBe(300);
    expect(withGeneral.detailCoverage?.generalSpend).toBe(400);
    expect(withGeneral.detailCoverage?.detailedSpendPercent).toBeCloseTo(42.86, 1);
    expect(withGeneral.detailCoverage?.generalSpendPercent).toBeCloseTo(57.14, 1);
    expect(withGeneral.detailCoverage?.detailedItemsCount).toBe(2);
    expect(withGeneral.detailCoverage?.generalPurchasesCount).toBe(1);
    expect(withGeneral.detailCoverage?.hasInsufficientDetailCoverage).toBe(true);
    expect(withGeneral.detailCoverage?.coverageNotice).toContain('compras gerais de extrato sem detalhamento');

    const superDiv = withGeneral.detailCoverage?.divisions.find(
      (d) => d.divisionId === 'supermercado_alimentacao'
    );
    expect(superDiv?.totalSpend).toBe(500);
    expect(superDiv?.detailedSpend).toBe(100);
    expect(superDiv?.generalSpend).toBe(400);
  });

  it('5. Reconcilia retroativamente Compra Geral já salva no extrato com Nota Fiscal enviada depois sem duplicar o gasto', () => {
    // Passo A: Usuário importou um extrato dias antes -> salvou compra geral de R$ 287,50 no Supermercado XYZ
    const existingGeneralItem = makeLegacyItem({
      id: 'item_extrato_287',
      name: 'COMPRA DE SUPERMERCADO — NÃO DETALHADA · Supermercado XYZ',
      supplierName: 'Supermercado XYZ',
      group: 'Alimentação e bebidas',
      establishmentDivision: 'supermercado_alimentacao',
      productCategory: 'Compra geral não detalhada',
      detailLevel: 'general_purchase',
      classificationSource: 'local_rules',
      monthlySpend: 287.5,
      oldPrice: 0,
      currentPrice: 287.5,
      oldPriceDate: '',
      currentPriceDate: '2026-04-10',
      unit: 'lançamento',
    });

    // Passo B: Depois o cliente envia a nota fiscal dessa mesma compra com os 3 produtos reais
    const receipt = buildConsolidatedReceiptTransaction({
      sourceDocId: 'doc_nota_posterior',
      sourceFileName: 'nota_supermercado_xyz.xml',
      establishment: 'Supermercado XYZ',
      cnpj: '12.345.678/0001-90',
      purchaseDate: '2026-04-10',
      documentTotal: 287.5,
      paymentMethod: 'PIX',
      products: [
        {
          id: 'rp1',
          sourceDocId: 'doc_nota_posterior',
          sourceFileName: 'nota_supermercado_xyz.xml',
          name: 'Arroz Tipo 1 5kg',
          brand: 'Camil',
          quantity: 2,
          unit: 'pct',
          packageSize: 5,
          packageUnit: 'kg',
          unitPrice: 28.75,
          lineTotal: 57.5,
          purchaseDate: '2026-04-10',
          establishment: 'Supermercado XYZ',
          category: 'Supermercado',
          confidence: 'alta',
          missingFields: [],
          warnings: [],
          isPossibleDuplicate: false,
          duplicateAction: 'create_new',
          included: true,
        },
        {
          id: 'rp2',
          sourceDocId: 'doc_nota_posterior',
          sourceFileName: 'nota_supermercado_xyz.xml',
          name: 'Carne Bovina Patinho 1kg',
          brand: '',
          quantity: 3,
          unit: 'kg',
          packageSize: 1,
          packageUnit: 'kg',
          unitPrice: 50,
          lineTotal: 150,
          purchaseDate: '2026-04-10',
          establishment: 'Supermercado XYZ',
          category: 'Supermercado',
          confidence: 'alta',
          missingFields: [],
          warnings: [],
          isPossibleDuplicate: false,
          duplicateAction: 'create_new',
          included: true,
        },
        {
          id: 'rp3',
          sourceDocId: 'doc_nota_posterior',
          sourceFileName: 'nota_supermercado_xyz.xml',
          name: 'Café Torrado 500g',
          brand: 'Pilão',
          quantity: 4,
          unit: 'pct',
          packageSize: 500,
          packageUnit: 'g',
          unitPrice: 20,
          lineTotal: 80,
          purchaseDate: '2026-04-10',
          establishment: 'Supermercado XYZ',
          category: 'Supermercado',
          confidence: 'alta',
          missingFields: [],
          warnings: [],
          isPossibleDuplicate: false,
          duplicateAction: 'create_new',
          included: true,
        },
      ],
    })!;

    // Detecção automática de vínculo retroativo
    const retroMatches = detectRetroactiveGeneralPurchaseMatches([receipt], [existingGeneralItem]);
    expect(retroMatches).toHaveLength(1);
    expect(retroMatches[0].isRetroactiveBasketMatch).toBe(true);
    expect(retroMatches[0].existingGeneralItemId).toBe(existingGeneralItem.id);
    expect(retroMatches[0].resolution).toBe('merge_enrich');

    // Commit com reconciliação retroativa
    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [receipt],
      expenses: [],
      recurrences: [],
      inflows: [],
      crossMatches: retroMatches,
      documents: [
        {
          id: 'doc_nota_posterior',
          fileName: 'nota_supermercado_xyz.xml',
          mimeType: 'application/xml',
          sizeBytes: 1600,
          fileHash: 'hash_retro_287',
          documentType: 'nota_fiscal_xml',
          status: 'processado',
          processingStatus: 'concluido',
          extractedProductsCount: 3,
          extractedExpensesCount: 1,
          extractedSalariesCount: 0,
          establishmentOrInstitution: 'Supermercado XYZ',
          documentDate: '2026-04-10',
          documentTotal: 287.5,
          warnings: [],
        },
      ],
      existingItems: [existingGeneralItem],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    // Antiga compra geral foi arquivada com referência ao documento detalhado
    const archivedOld = bundle.itemsToSave.find((i) => i.id === existingGeneralItem.id);
    expect(archivedOld?.active).toBe(false);
    expect(archivedOld?.isArchived).toBe(true);
    expect(archivedOld?.reconciledByDocId).toBe('doc_nota_posterior');

    // Nova compra detalhada foi criada com os 3 registros de preço individuais
    const newDetailed = bundle.itemsToSave.find(
      (i) => i.id !== existingGeneralItem.id && i.active
    );
    expect(newDetailed?.detailLevel).toBe('detailed_product');
    expect(newDetailed?.monthlySpend).toBe(287.5);
    expect(newDetailed?.establishmentDivision).toBe('supermercado_alimentacao');
    expect(bundle.priceRecordsToSave).toHaveLength(3);

    // Motor econômico soma R$ 287,50 EXATAMENTE 1 VEZ e cobertura passa a 100% detalhada!
    const econ = processBasketEconomics(
      bundle.itemsToSave,
      4.5,
      null,
      null,
      '2025-04-10',
      '2026-04-10',
      '12M',
      { priceHistory: bundle.priceRecordsToSave }
    );
    expect(econ.totalMonthlySpend).toBe(287.5);
    expect(econ.detailCoverage?.generalPurchasesCount).toBe(0);
    expect(econ.detailCoverage?.detailedSpendPercent).toBe(100);
  });

  it('6. Protege POST /api/smart-import/classify-establishments (401 sem auth, 403 em DEMO, 200 autenticado com BrasilAPI mockada)', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('accounts:lookup')) {
        return new Response(
          JSON.stringify({
            users: [
              {
                localId: 'uid_real_basket_1',
                email: 'cliente@example.com',
                displayName: 'Cliente Real',
                emailVerified: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://brasilapi.com.br/api/cnpj/v1/22333444000199') {
        return new Response(
          JSON.stringify({
            cnpj: '22333444000199',
            razao_social: 'COMERCIAL BETA LTDA',
            nome_fantasia: 'BETA COMERCIAL',
            cnae_fiscal: 4711302,
            cnae_fiscal_descricao: 'Comércio varejista de mercadorias em geral, com predominância de produtos alimentícios - supermercados',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
      fetchImpl: mockFetch,
      apiRateLimitMax: 100,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Sem auth -> 401
      const unauthRes = await fetch(`${baseUrl}/api/smart-import/classify-establishments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ id: 'c1', description: 'COMPRA SUPERMERCADO XYZ' }],
        }),
      });
      expect(unauthRes.status).toBe(401);

      // Em modo DEMO -> 403
      const demoRes = await fetch(`${baseUrl}/api/smart-import/classify-establishments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.mock.token',
          'X-Demo-Mode': 'true',
        },
        body: JSON.stringify({
          items: [{ id: 'c1', description: 'COMPRA SUPERMERCADO XYZ' }],
        }),
      });
      expect(demoRes.status).toBe(403);

      // Autenticado -> 200 com regras locais + BrasilAPI CNAE
      const okRes = await fetch(`${baseUrl}/api/smart-import/classify-establishments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.mock.token',
        },
        body: JSON.stringify({
          items: [
            { id: 'c1', description: 'COMPRA DROGARIA MODELO' },
            { id: 'c2', description: 'PAGAMENTO BETA COMERCIAL', cnpj: '22.333.444/0001-99' },
          ],
          enableAiFallback: false,
        }),
      });
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as {
        classifications: Array<{ id: string; division: string; source: string }>;
      };
      expect(body.classifications).toHaveLength(2);
      expect(body.classifications[0].division).toBe('farmacia_saude');
      expect(body.classifications[0].source).toBe('local_rules');
      expect(body.classifications[1].division).toBe('supermercado_alimentacao');
      expect(body.classifications[1].source).toBe('brasilapi_cnae');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('7. Mantém firestore.rules e firebase-blueprint.json sincronizados com establishmentPreferences e campos dos dois níveis', () => {
    const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    expect(rulesText).toContain('match /establishmentPreferences/{prefId}');
    expect(rulesText).toContain('function isValidEstablishmentPreference');
    expect(rulesText).toContain('function isValidEstablishmentDivision');
    expect(rulesText).toContain("'detailLevel'");
    expect(rulesText).toContain("'establishmentDivision'");
    expect(rulesText).toContain("'canonicalProductKey'");
    expect(rulesText).toContain("'classificationConfirmed'");
    expect(rulesText).toContain("'reconciledByDocId'");

    const blueprintText = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');
    expect(blueprintText).toContain('/users/{userId}/establishmentPreferences/{prefId}');
    expect(blueprintText).toContain('"EstablishmentPreference"');
    expect(blueprintText).toContain('"detailLevel"');
    expect(blueprintText).toContain('"establishmentDivision"');
    expect(blueprintText).toContain('"canonicalProductKey"');
    expect(blueprintText).toContain('"classificationConfirmed"');
    expect(blueprintText).toContain('"reconciledByDocId"');
  });
});
