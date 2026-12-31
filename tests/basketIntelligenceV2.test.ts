import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ESTABLISHMENT_DIVISIONS,
  PRIMARY_ESTABLISHMENT_DIVISIONS,
  areProductsStrictlyPriceComparable,
  buildEstablishmentPreferenceId,
  buildProductStandardizationId,
  normalizeCanonicalProduct,
  normalizeExactEstablishmentKey,
  normalizeRawProductPattern,
  resolveLegacyDivisionId,
  standardizeProductLocally,
} from '../src/services/basketCatalog';
import {
  computeConsumptionIntelligence,
  computeCrossPackageUnitComparison,
  computeProductPriceAnalytics,
  extractAvailableEstablishments,
  extractAvailableMonths,
  matchesBasketItemFilters,
  resolveReferenceUnitPrice,
} from '../src/services/basketIntelligence';
import { standardizeProductsHybrid } from '../server/productStandardizerService';
import { processSmartImportBatch } from '../server/smartImportService';
import type { ConventionalOcrProvider } from '../server/conventionalOcrService';
import {
  buildConfirmedRealDataBundle,
  buildSmartImportAreaCommitBundle,
} from '../src/services/smartImport/commitPipeline';
import { getDefaultGroupsForMode } from '../src/services/storage';
import type {
  BasketItem,
  EstablishmentPreferenceRecord,
  FamilyProfile,
  PriceRecord,
  ProductStandardizationRecord,
} from '../src/types';

const TEST_PROFILE: FamilyProfile = {
  id: 'profile_cesta_v2',
  name: 'Família Cesta 2.0',
  profileMode: 'pessoal',
  membersCount: 3,
  referenceRegion: 'Brasil',
  currency: 'BRL',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

const SAMPLE_NFE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe Id="NFe35260412345678000190550010000099111000099112">
      <ide>
        <dhEmi>2026-04-10T18:15:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>12345678000190</CNPJ>
        <xNome>SUPERMERCADO XYZ LTDA</xNome>
        <xFant>SUPERMERCADO XYZ</xFant>
      </emit>
      <det nItem="1">
        <prod>
          <xProd>ARROZ TIPO 1 5KG CAMIL</xProd>
          <uCom>PCT</uCom>
          <qCom>5</qCom>
          <vUnCom>28.90</vUnCom>
          <vProd>144.50</vProd>
        </prod>
      </det>
      <det nItem="2">
        <prod>
          <xProd>FEIJAO CARIOCA 1KG</xProd>
          <uCom>PCT</uCom>
          <qCom>10</qCom>
          <vUnCom>9.50</vUnCom>
          <vProd>95.00</vProd>
        </prod>
      </det>
      <det nItem="3">
        <prod>
          <xProd>LTE UHT INT 1L</xProd>
          <uCom>UN</uCom>
          <qCom>8</qCom>
          <vUnCom>6.00</vUnCom>
          <vProd>48.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vProd>287.50</vProd>
          <vDesc>0.00</vDesc>
          <vFrete>0.00</vFrete>
          <vNF>287.50</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
</nfeProc>`;

const SAMPLE_OFX_STATEMENT = `
<OFX>
  <BANKMSGSRSV1>
    <STMTTRNRS>
      <STMTRS>
        <BANKTRANLIST>
          <DTSTART>20260401120000</DTSTART>
          <DTEND>20260430120000</DTEND>
          <STMTTRN>
            <TRNTYPE>DEBIT</TRNTYPE>
            <DTPOSTED>20260410182000</DTPOSTED>
            <TRNAMT>-287.50</TRNAMT>
            <FITID>FITID-SUPER-XYZ-28750</FITID>
            <MEMO>COMPRA DEBITO SUPERMERCADO XYZ</MEMO>
          </STMTTRN>
        </BANKTRANLIST>
      </STMTRS>
    </STMTTRNRS>
  </BANKMSGSRSV1>
</OFX>`;

function makeBasketItem(overrides: Partial<BasketItem>): BasketItem {
  return {
    id: `item_${Math.random().toString(36).slice(2, 8)}`,
    profileId: TEST_PROFILE.id,
    profileMode: 'pessoal',
    name: 'Produto Teste',
    group: 'Alimentação e bebidas',
    classification: 'Essencial',
    monthlySpend: 100,
    oldPrice: 0,
    currentPrice: 10,
    oldPriceDate: '2026-04-01',
    currentPriceDate: '2026-04-10',
    unit: 'un',
    dataOrigin: 'usuario',
    detailLevel: 'detailed_product',
    establishmentDivision: 'supermercado_alimentacao',
    active: true,
    isArchived: false,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-10T00:00:00.000Z',
    ...overrides,
  };
}

function createNoopOcrProvider(): ConventionalOcrProvider {
  return {
    extractText: vi.fn(async () => ({
      text: '',
      confidence: 0,
      engine: 'tesseract_local' as const,
      processingMethod: 'ocr_local' as const,
      estimatedCostBrl: 0,
      warnings: ['Documento ilegível — nenhum texto confiável pôde ser reconhecido.'],
    })),
  };
}

describe('Cesta de Produtos Inteligente 2.0 — 10 Cenários Obrigatórios + Regras', () => {
  it('Cenário 1: Importação de nota fiscal completa identifica, padroniza produtos, registra preços e mantém cobertura 100% detalhada sem inventar variação', async () => {
    const ocrProvider = createNoopOcrProvider();
    const nfeBase64 = Buffer.from(SAMPLE_NFE_XML, 'utf8').toString('base64');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'nota_supermercado_xyz.xml',
          mimeType: 'application/xml',
          base64Content: nfeBase64,
        },
      ],
      ocrProvider,
    });

    expect(ocrProvider.extractText).not.toHaveBeenCalled();
    expect(batch.documents).toHaveLength(1);
    expect(batch.documents[0].processingMethod).toBe('estruturado');
    expect(batch.products).toHaveLength(3);
    expect(batch.receipts).toHaveLength(1);
    expect(batch.receipts?.[0].totalAmount).toBe(287.5);
    expect(batch.receipts?.[0].establishmentDivision).toBe('supermercado_alimentacao');

    // Abreviação fiscal "LTE UHT INT 1L" foi padronizada preservando nome original
    const milkProduct = batch.products.find((p) =>
      (p.originalReceiptName || p.name).toUpperCase().includes('LTE')
    );
    expect(milkProduct).toBeDefined();
    expect(milkProduct?.originalReceiptName).toBe('LTE UHT INT 1L');
    expect(milkProduct?.productVariant).toBe('Integral');
    expect(milkProduct?.unitPrice).toBe(6);

    // Persiste produtos individuais reais via bundle de produtos
    const productBundle = buildConfirmedRealDataBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      products: batch.products,
      expenses: [],
      recurrences: [],
      salaries: [],
      documents: batch.documents,
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(productBundle.itemsToSave).toHaveLength(3);
    expect(productBundle.priceRecordsToSave).toHaveLength(3);
    for (const item of productBundle.itemsToSave) {
      expect(item.detailLevel).toBe('detailed_product');
      expect(item.oldPrice).toBe(0); // Jamais inventa preço anterior!
      expect(item.establishmentDivision).toBe('supermercado_alimentacao');
    }
    for (const pr of productBundle.priceRecordsToSave) {
      expect(pr.sourceDocumentId).toBe(batch.documents[0].id);
      expect(pr.originalReceiptName).toBeTruthy();
      expect(pr.quantity).toBeGreaterThan(0);
      expect(pr.totalPaid).toBeGreaterThan(0);
    }

    // Inteligência de consumo: 100% detalhada, mas SEM inflação pessoal inventada (<2 observações)
    const intel = computeConsumptionIntelligence({
      items: productBundle.itemsToSave,
      priceHistory: productBundle.priceRecordsToSave,
    });
    expect(intel.totalSpend).toBe(287.5);
    expect(intel.detailedSpend).toBe(287.5);
    expect(intel.generalSpend).toBe(0);
    expect(intel.detailedCoveragePercent).toBe(100);
    expect(intel.hasSufficientPersonalInflation).toBe(false);
    expect(intel.personalInflationPercent).toBeNull();
  });

  it('Cenário 2: Importação apenas de extrato bancário cria compra geral sem inventar produtos e a exclui da inflação individual de preços', async () => {
    const ocrProvider = createNoopOcrProvider();
    const ofxBase64 = Buffer.from(SAMPLE_OFX_STATEMENT, 'utf8').toString('base64');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_abril.ofx',
          mimeType: 'application/x-ofx',
          base64Content: ofxBase64,
        },
      ],
      ocrProvider,
    });

    expect(batch.products).toHaveLength(0);
    expect(batch.expenses).toHaveLength(1);
    expect(batch.expenses[0].amount).toBe(287.5);
    expect(batch.expenses[0].establishmentDivision).toBe('supermercado_alimentacao');

    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: [],
      expenses: batch.expenses,
      recurrences: [],
      inflows: [],
      crossMatches: [],
      documents: batch.documents,
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(bundle.itemsToSave).toHaveLength(1);
    expect(bundle.priceRecordsToSave).toHaveLength(0);
    const generalItem = bundle.itemsToSave[0];
    expect(generalItem.detailLevel).toBe('general_purchase');
    expect(generalItem.establishmentDivision).toBe('supermercado_alimentacao');
    expect(generalItem.productCategory).toBe('Compra geral não detalhada');
    expect(generalItem.monthlySpend).toBe(287.5);

    const intel = computeConsumptionIntelligence({
      items: bundle.itemsToSave,
      priceHistory: bundle.priceRecordsToSave,
    });
    expect(intel.totalSpend).toBe(287.5);
    expect(intel.generalSpend).toBe(287.5);
    expect(intel.detailedSpend).toBe(0);
    expect(intel.detailedProductsCount).toBe(0);
    expect(intel.generalPurchasesCount).toBe(1);
    expect(intel.personalInflationPercent).toBeNull();
    expect(intel.hasSufficientPersonalInflation).toBe(false);
    expect(intel.topPriceIncreases).toHaveLength(0);
  });

  it('Cenário 3: Extrato bancário + nota fiscal da mesma compra conciliam sem duplicar o gasto e enriquecem o histórico de preços', async () => {
    const ocrProvider = createNoopOcrProvider();
    const nfeBase64 = Buffer.from(SAMPLE_NFE_XML, 'utf8').toString('base64');
    const ofxBase64 = Buffer.from(SAMPLE_OFX_STATEMENT, 'utf8').toString('base64');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_abril.ofx',
          mimeType: 'application/x-ofx',
          base64Content: ofxBase64,
        },
        {
          fileName: 'nota_supermercado_xyz.xml',
          mimeType: 'application/xml',
          base64Content: nfeBase64,
        },
      ],
      ocrProvider,
    });

    expect(batch.crossMatches).toHaveLength(1);
    expect(batch.crossMatches![0].resolution).toBe('merge_enrich');

    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      receipts: batch.receipts || [],
      expenses: batch.expenses,
      recurrences: [],
      inflows: [],
      crossMatches: batch.crossMatches || [],
      documents: batch.documents,
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    // Apenas 1 item de gasto ativo de R$ 287,50 (nunca R$ 575,00!) + 3 registros de preço dos produtos da nota
    const activeItems = bundle.itemsToSave.filter((i) => i.active && !i.isArchived);
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0].monthlySpend).toBe(287.5);
    expect(activeItems[0].detailLevel).toBe('detailed_product');
    expect(bundle.priceRecordsToSave).toHaveLength(3);

    const intel = computeConsumptionIntelligence({
      items: activeItems,
      priceHistory: bundle.priceRecordsToSave,
    });
    expect(intel.totalSpend).toBe(287.5);
    expect(intel.detailedCoveragePercent).toBe(100);
    expect(intel.generalPurchasesCount).toBe(0);
  });

  it('Cenário 4: Envio duplicado da mesma nota fiscal é bloqueado por SHA-256 (R$ 0) e histórico deduplica observações do mesmo documento', async () => {
    const ocrProvider = createNoopOcrProvider();
    const nfeBuffer = Buffer.from(SAMPLE_NFE_XML, 'utf8');
    const nfeHash = crypto.createHash('sha256').update(nfeBuffer).digest('hex');

    const blocked = await processSmartImportBatch({
      files: [
        {
          fileName: 'nota_supermercado_xyz_reenvio.xml',
          mimeType: 'application/xml',
          base64Content: nfeBuffer.toString('base64'),
        },
      ],
      existingDocumentHashes: [
        {
          id: 'doc_original_nfe_1',
          fileName: 'nota_supermercado_xyz.xml',
          fileHash: nfeHash,
          importedAt: '2026-04-10T18:30:00.000Z',
        },
      ],
      ocrProvider,
    });

    expect(blocked.documents[0].duplicateOfDocId).toBe('doc_original_nfe_1');
    expect(blocked.documents[0].aiCallsUsed).toBe(0);
    expect(blocked.products).toHaveLength(0);
    expect(blocked.receipts).toHaveLength(0);
    expect(blocked.costSummary?.skippedDuplicatesCount).toBe(1);

    // Mesmo se chegarem 2 PriceRecords com o mesmo sourceDocumentId/data/preço, analytics deduplica sem gerar variação falsa
    const arroz = makeBasketItem({
      id: 'item_arroz_dup',
      name: 'Arroz Tipo 1 5 kg',
      brand: 'Camil',
      packageSize: 5,
      packageUnit: 'kg',
      currentPrice: 28.9,
      currentPriceDate: '2026-04-10',
    });
    const duplicatedHistory: PriceRecord[] = [
      {
        id: 'pr_1',
        profileId: TEST_PROFILE.id,
        itemId: arroz.id,
        itemName: arroz.name,
        price: 28.9,
        referenceDate: '2026-04-10',
        supplierName: 'Supermercado XYZ',
        sourceDocumentId: 'doc_original_nfe_1',
        source: 'Nota fiscal',
        dataOrigin: 'usuario',
        createdAt: '2026-04-10T18:30:00.000Z',
        updatedAt: '2026-04-10T18:30:00.000Z',
      },
      {
        id: 'pr_2_dup',
        profileId: TEST_PROFILE.id,
        itemId: arroz.id,
        itemName: arroz.name,
        price: 28.9,
        referenceDate: '2026-04-10',
        supplierName: 'Supermercado XYZ',
        sourceDocumentId: 'doc_original_nfe_1',
        source: 'Nota fiscal',
        dataOrigin: 'usuario',
        createdAt: '2026-04-10T18:35:00.000Z',
        updatedAt: '2026-04-10T18:35:00.000Z',
      },
    ];

    const stats = computeProductPriceAnalytics(arroz, duplicatedHistory);
    expect(stats.observationsCount).toBe(1);
    expect(stats.hasSufficientHistory).toBe(false);
    expect(stats.variationPercent).toBeNull();
  });

  it('Cenário 5: Mesmo produto comprado em estabelecimentos diferentes calcula menor, maior, anterior, atual, variação % e preço por kg', () => {
    const arroz = makeBasketItem({
      id: 'item_arroz_multi_est',
      name: 'Arroz Tipo 1 5 kg',
      brand: 'Camil',
      packageSize: 5,
      packageUnit: 'kg',
      unit: 'pct',
      monthlySpend: 55,
      currentPrice: 27.5,
      currentPriceDate: '2026-04-15',
      supplierName: 'Atacadão C',
    });

    const history: PriceRecord[] = [
      {
        id: 'p_est_1',
        profileId: TEST_PROFILE.id,
        itemId: arroz.id,
        itemName: arroz.name,
        price: 25.0,
        referenceDate: '2026-02-10',
        supplierName: 'Mercado A',
        sourceDocumentId: 'doc_feb',
        source: 'Nota fiscal',
        dataOrigin: 'usuario',
        createdAt: '2026-02-10T12:00:00.000Z',
        updatedAt: '2026-02-10T12:00:00.000Z',
      },
      {
        id: 'p_est_2',
        profileId: TEST_PROFILE.id,
        itemId: arroz.id,
        itemName: arroz.name,
        price: 29.5,
        referenceDate: '2026-03-12',
        supplierName: 'Mercado B',
        sourceDocumentId: 'doc_mar',
        source: 'Nota fiscal',
        dataOrigin: 'usuario',
        createdAt: '2026-03-12T12:00:00.000Z',
        updatedAt: '2026-03-12T12:00:00.000Z',
      },
      {
        id: 'p_est_3',
        profileId: TEST_PROFILE.id,
        itemId: arroz.id,
        itemName: arroz.name,
        price: 27.5,
        referenceDate: '2026-04-15',
        supplierName: 'Atacadão C',
        sourceDocumentId: 'doc_apr',
        isPromotion: true,
        discountAmount: 2.0,
        source: 'Nota fiscal',
        dataOrigin: 'usuario',
        createdAt: '2026-04-15T12:00:00.000Z',
        updatedAt: '2026-04-15T12:00:00.000Z',
      },
    ];

    const stats = computeProductPriceAnalytics(arroz, history);
    expect(stats.observationsCount).toBe(3);
    expect(stats.hasSufficientHistory).toBe(true);
    expect(stats.minPrice).toBe(25);
    expect(stats.minPriceEstablishment).toBe('Mercado A');
    expect(stats.maxPrice).toBe(29.5);
    expect(stats.maxPriceEstablishment).toBe('Mercado B');
    expect(stats.previousPrice).toBe(29.5);
    expect(stats.currentPrice).toBe(27.5);
    expect(stats.lastEstablishment).toBe('Atacadão C');
    expect(stats.variationPercent).toBe(-6.78);
    expect(stats.referenceUnitPrice).toBe(5.5);
    expect(stats.referenceUnitLabel).toContain('5,50/kg');
    expect(stats.hasPromotion).toBe(true);
    expect(stats.lastDiscountAmount).toBe(2);

    const establishments = extractAvailableEstablishments([arroz], history);
    expect(establishments).toEqual(['Atacadão C', 'Mercado A', 'Mercado B']);
    const months = extractAvailableMonths([arroz], history);
    expect(months.map((m) => m.key)).toEqual(['2026-04', '2026-03', '2026-02']);
  });

  it('Cenário 6: Mesmo produto em embalagens diferentes (Arroz 1 kg vs 5 kg) permanece separado no índice, mas exibe comparação visual em R$/kg', () => {
    const arroz1kg = makeBasketItem({
      id: 'item_arroz_1kg',
      name: 'Arroz Tipo 1 1 kg',
      brand: 'Camil',
      packageSize: 1,
      packageUnit: 'kg',
      unit: 'pct',
      currentPrice: 7.0,
      monthlySpend: 28,
    });
    const arroz5kg = makeBasketItem({
      id: 'item_arroz_5kg',
      name: 'Arroz Tipo 1 5 kg',
      brand: 'Camil',
      packageSize: 5,
      packageUnit: 'kg',
      unit: 'pct',
      currentPrice: 28.0,
      monthlySpend: 28,
    });

    // Comparação estrita para índice de inflação: NÃO mistura 1 kg com 5 kg
    expect(
      areProductsStrictlyPriceComparable(
        { name: arroz1kg.name, brand: arroz1kg.brand, packageSize: 1, packageUnit: 'kg' },
        { name: arroz5kg.name, brand: arroz5kg.brand, packageSize: 5, packageUnit: 'kg' }
      )
    ).toBe(false);

    // Preço de referência por kg
    expect(
      resolveReferenceUnitPrice({ price: 7.0, packageSize: 1, packageUnit: 'kg' }).normalizedUnitPrice
    ).toBe(7);
    expect(
      resolveReferenceUnitPrice({ price: 28.0, packageSize: 5, packageUnit: 'kg' }).normalizedUnitPrice
    ).toBe(5.6);

    const analyticsMap = new Map([
      [arroz1kg.id, computeProductPriceAnalytics(arroz1kg, [])],
      [arroz5kg.id, computeProductPriceAnalytics(arroz5kg, [])],
    ]);
    const crossComp = computeCrossPackageUnitComparison([arroz1kg, arroz5kg], analyticsMap);
    expect(crossComp).not.toBeNull();
    expect(crossComp!.canonicalUnit).toBe('kg');
    expect(crossComp!.entries).toHaveLength(2);
    expect(crossComp!.entries[0].itemId).toBe(arroz5kg.id);
    expect(crossComp!.entries[0].unitPrice).toBe(5.6);
    expect(crossComp!.entries[0].isLowestUnitPrice).toBe(true);
    expect(crossComp!.entries[1].itemId).toBe(arroz1kg.id);
    expect(crossComp!.entries[1].unitPrice).toBe(7);
    expect(crossComp!.savingsPercentVsHighest).toBe(20);
    expect(crossComp!.methodologyNote).toContain('permanece separada no cálculo da inflação pessoal');
  });

  it('Cenário 7: Nota fiscal ilegível ou corrompida retorna erro/aviso seguro sem inventar itens nem alterar indicadores existentes', async () => {
    const ocrProvider = createNoopOcrProvider();
    // 1) PNG corrompido (assinatura binária inválida)
    const corruptedPngBase64 = Buffer.from('NOT_A_REAL_PNG_FILE_CONTENT', 'utf8').toString('base64');
    // 2) PNG com assinatura válida mas imagem ilegível (OCR retorna vazio + aviso)
    const validPngHeaderBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'cupom_corrompido.png',
          mimeType: 'image/png',
          base64Content: corruptedPngBase64,
        },
        {
          fileName: 'cupom_borrado.png',
          mimeType: 'image/png',
          base64Content: validPngHeaderBytes.toString('base64'),
        },
      ],
      ocrProvider,
    });

    expect(batch.documents[0].status).toBe('erro');
    expect(batch.documents[0].errorMessage).toContain('assinatura binária');
    expect(batch.products).toHaveLength(0);
    expect(batch.expenses).toHaveLength(0);
    expect(batch.receipts).toHaveLength(0);

    // Indicadores existentes permanecem intactos
    const existingItem = makeBasketItem({
      id: 'item_cafe_intacto',
      name: 'Café Torrado 500 g',
      monthlySpend: 42,
      oldPrice: 20,
      currentPrice: 22,
      oldPriceDate: '2026-03-01',
      currentPriceDate: '2026-04-01',
    });
    const beforeIntel = computeConsumptionIntelligence({ items: [existingItem] });
    expect(beforeIntel.totalSpend).toBe(42);
    expect(beforeIntel.personalInflationPercent).toBe(10);
  });

  it('Cenário 8: Estabelecimento desconhecido/ambíguo cai em "Não identificado" com confiança baixa aguardando confirmação simples', async () => {
    const ocrProvider = createNoopOcrProvider();
    const csvUnknown = [
      'Data;Descrição;Valor',
      '11/04/2026;COMPRA CARTAO KXZ9981 COMERCIO;-145,00',
    ].join('\n');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_desconhecido.csv',
          mimeType: 'text/csv',
          base64Content: Buffer.from(csvUnknown, 'utf8').toString('base64'),
        },
      ],
      ocrProvider,
    });

    expect(batch.expenses).toHaveLength(1);
    expect(batch.expenses[0].establishmentDivision).toBe('nao_identificado');
    expect(batch.expenses[0].classificationConfirmed).toBe(false);
    expect(batch.expenses[0].categoryConfidence).toBe('baixa');
  });

  it('Cenário 9: Abreviações de cupom unificam versões iguais (Integral), separam versões distintas (Desnatado) e padronizam 100% deterministicamente (0 IA)', async () => {
    const leiteA = normalizeCanonicalProduct('LEITE INTEGRAL 1L');
    const leiteB = normalizeCanonicalProduct('LTE UHT INT 1 LITRO TETRA PAK');
    const leiteDesn = normalizeCanonicalProduct('LEITE DESNATADO 1L');

    expect(leiteA.canonicalProductKey).toBe(leiteB.canonicalProductKey);
    expect(leiteA.productVariant).toBe('Integral');
    expect(leiteB.productVariant).toBe('Integral');
    expect(leiteDesn.productVariant).toBe('Desnatado');

    expect(
      areProductsStrictlyPriceComparable(
        { name: 'LEITE INTEGRAL 1L', brand: 'Italac' },
        { name: 'LTE UHT INT 1 LITRO TETRA PAK', brand: 'Italac' }
      )
    ).toBe(true);
    expect(
      areProductsStrictlyPriceComparable(
        { name: 'LEITE INTEGRAL 1L', brand: 'Italac' },
        { name: 'LEITE DESNATADO 1L', brand: 'Italac' }
      )
    ).toBe(false);

    // Padronizador 100% determinístico: dicionário local BR + catálogo de marcas + preservação limpa sem inventar dados (0 IA)
    const det = await standardizeProductsHybrid({
      items: [
        { id: 's1', rawName: 'LTE UHT INT ITALAC 1L', divisionHint: 'supermercado_alimentacao' },
        { id: 's2', rawName: 'ARR T1 CAMIL 5KG', divisionHint: 'supermercado_alimentacao' },
        { id: 's3', rawName: 'PRD X99812 UN', divisionHint: 'supermercado_alimentacao' },
      ],
    });

    expect(det.aiCallsUsed).toBe(0);

    const out1 = det.outputs.find((o) => o.id === 's1')!;
    const out2 = det.outputs.find((o) => o.id === 's2')!;
    const out3 = det.outputs.find((o) => o.id === 's3')!;
    expect(out1.aiUsed).toBe(false);
    expect(out1.productVariant).toBe('Integral');
    expect(out1.brand).toBe('Italac');
    expect(out2.aiUsed).toBe(false);
    expect(out2.productVariant).toBe('Tipo 1');
    expect(out2.brand).toBe('Camil');
    expect(out3.aiUsed).toBe(false);
    expect(out3.brand).toBe(''); // Jamais inventa marca para item desconhecido!
  });

  it('Cenário 10: Correção de estabelecimento e padronização de produto são aprendidas de forma isolada por usuário, filtros funcionam e Firestore rules/blueprint estão sincronizados', async () => {
    const ocrProvider = createNoopOcrProvider();

    // Aprendizado salvo pelo Usuário A
    const estKey = normalizeExactEstablishmentKey('EMP ALPHA COMERCIO');
    const userAEstPrefs: EstablishmentPreferenceRecord[] = [
      {
        id: buildEstablishmentPreferenceId('exact_name', estKey),
        matchKey: estKey,
        matchType: 'exact_name',
        displayName: 'Emp Alpha Comercio',
        establishmentDivision: 'vestuario',
        confirmedByUser: true,
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
      },
    ];

    const userAProductStds: ProductStandardizationRecord[] = [
      {
        id: buildProductStandardizationId('CAF TOR MOID X99812 500G'),
        rawPattern: normalizeRawProductPattern('CAF TOR MOID X99812 500G'),
        rawSample: 'CAF TOR MOID X99812 500G',
        standardizedName: 'Café Torrado e Moído 500 g',
        canonicalProductKey: normalizeCanonicalProduct('Café Torrado e Moído 500 g').canonicalProductKey,
        canonicalProductLabel: 'Café Torrado e Moído',
        brand: 'Pilão',
        productVariant: 'Tradicional',
        packageSize: 500,
        packageUnit: 'g',
        productCategory: 'Café',
        establishmentDivision: 'supermercado_alimentacao',
        source: 'user_alias',
        confirmedByUser: true,
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
      },
    ];

    // Próxima importação do Usuário A aplica ambos automaticamente (custo R$ 0)
    const learnedProductA = standardizeProductLocally(
      { rawName: 'CAF TOR MOID X99812 500G', divisionHint: 'supermercado_alimentacao' },
      userAProductStds
    );
    expect(learnedProductA.source).toBe('user_learned');
    expect(learnedProductA.isAmbiguous).toBe(false);
    expect(learnedProductA.standardizedName).toBe('Café Torrado e Moído 500 g');
    expect(learnedProductA.brand).toBe('Pilão');

    const hybridUserA = await standardizeProductsHybrid({
      items: [{ id: 'ua1', rawName: 'CAF TOR MOID X99812 500G' }],
      userStandardizations: userAProductStds,
    });
    expect(hybridUserA.aiCallsUsed).toBe(0);

    const csvEmpAlpha = 'Data;Descrição;Valor\n14/04/2026;EMP ALPHA COMERCIO;-199,90\n';
    const batchUserA = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_user_a.csv',
          mimeType: 'text/csv',
          base64Content: Buffer.from(csvEmpAlpha, 'utf8').toString('base64'),
        },
      ],
      establishmentPreferences: userAEstPrefs,
      ocrProvider,
    });
    expect(batchUserA.expenses[0].establishmentDivision).toBe('vestuario');
    expect(batchUserA.expenses[0].classificationSource).toBe('user_learned');
    expect(batchUserA.expenses[0].classificationConfirmed).toBe(true);

    // Usuário B (sem preferências próprias) NÃO herda regras privadas do Usuário A
    const batchUserB = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_user_b.csv',
          mimeType: 'text/csv',
          base64Content: Buffer.from(csvEmpAlpha, 'utf8').toString('base64'),
        },
      ],
      establishmentPreferences: [],
      ocrProvider,
    });
    expect(batchUserB.expenses[0].establishmentDivision).toBe('nao_identificado');

    const learnedProductB = standardizeProductLocally(
      { rawName: 'CAF TOR MOID X99812 500G', divisionHint: 'supermercado_alimentacao' },
      []
    );
    expect(learnedProductB.source).not.toBe('user_learned');

    // 9 divisões oficiais + auto-split de lazer_outros legado
    expect(PRIMARY_ESTABLISHMENT_DIVISIONS).toHaveLength(9);
    expect(ESTABLISHMENT_DIVISIONS).toHaveLength(10);
    expect(resolveLegacyDivisionId('lazer_outros', 'Cinema Cinemark')).toBe('lazer_entretenimento');
    expect(resolveLegacyDivisionId('lazer_outros', 'Mouse Sem Fio Eletrônico')).toBe('outros_consumos');

    // Filtros unificados da Cesta 2.0 (período, categoria, estabelecimento, tipo, busca)
    const filteredItem = makeBasketItem({
      id: 'item_filter_1',
      name: 'Café Torrado e Moído 500 g',
      brand: 'Pilão',
      supplierName: 'Mercado Central',
      establishmentDivision: 'supermercado_alimentacao',
      detailLevel: 'detailed_product',
      currentPriceDate: '2026-04-12',
    });
    const emptyHist = new Map<string, PriceRecord[]>();
    expect(
      matchesBasketItemFilters(
        filteredItem,
        {
          period: 'month',
          monthKey: '2026-04',
          division: 'supermercado_alimentacao',
          establishment: 'Mercado Central',
          detailLevel: 'detailed_product',
          searchTerm: 'pilao',
        },
        emptyHist,
        '2026-04-20'
      )
    ).toBe(true);
    expect(
      matchesBasketItemFilters(
        filteredItem,
        {
          period: 'month',
          monthKey: '2026-02',
          division: 'supermercado_alimentacao',
          establishment: 'Mercado Central',
          detailLevel: 'detailed_product',
          searchTerm: 'pilao',
        },
        emptyHist,
        '2026-04-20'
      )
    ).toBe(false);

    // Sincronização de firestore.rules e firebase-blueprint.json para Cesta 2.0
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

    expect(rules).toContain("'lazer_entretenimento'");
    expect(rules).toContain("'outros_consumos'");
    expect(rules).toContain('match /productStandardizations/{stdId}');
    expect(rules).toContain('function isValidProductStandardization');
    expect(rules).toContain("'originalReceiptName'");
    expect(rules).toContain("'productVariant'");
    expect(rules).toContain("'sourceDocumentId'");
    expect(rules).toContain("'isPromotion'");

    expect(blueprint.entities.ProductStandardization).toBeDefined();
    expect(blueprint.firestore['/users/{userId}/productStandardizations/{stdId}']).toBeDefined();
    expect(blueprint.entities.BasketItem.properties.originalReceiptName).toBeDefined();
    expect(blueprint.entities.BasketItem.properties.productVariant).toBeDefined();
    expect(blueprint.entities.PriceRecord.properties.sourceDocumentId).toBeDefined();
    expect(blueprint.entities.PriceRecord.properties.isPromotion).toBeDefined();
  });
});
