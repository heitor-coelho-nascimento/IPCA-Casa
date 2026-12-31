import { describe, expect, it, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { strToU8, zipSync } from 'fflate';
import {
  assignExtractedSalariesToSlots,
  buildConsolidatedReceiptTransaction,
  deduplicateExpenses,
  detectCrossDocumentMatches,
  detectRecurringExpenses,
  extractBankInflowsFromExpenses,
  parseCsvToMatrix,
  parseLegacyXlsBuffer,
  parseNfeXml,
  parseOfxStatement,
  parsePastedShoppingList,
  parseSpreadsheetMatrix,
  parseXlsxBuffer,
  reconcileProductsWithExisting,
  reconcileUnitPriceAndTotal,
  validateSalaryHistoryEntries,
} from '../src/services/smartImport/parsers';
import {
  buildConfirmedRealDataBundle,
  buildSmartImportAreaCommitBundle,
} from '../src/services/smartImport/commitPipeline';
import { parseValidDashboardTab, isKnownAppRoute } from '../src/config/routing';
import { processSmartImportBatch } from '../server/smartImportService';
import type { ConventionalOcrProvider } from '../server/conventionalOcrService';
import { createServerApp } from '../server';
import { processBasketEconomics } from '../src/services/economics';
import { StorageService, getDefaultGroupsForMode } from '../src/services/storage';
import { getTodayIsoDate } from '../src/utils/dates';
import type { BasketItem, FamilyProfile, PriceRecord } from '../src/types';

function createMinimalXlsx(rows: string[][]): Uint8Array {
  const sharedStrings: string[] = [];
  const ssIndex = new Map<string, number>();
  const getSsIdx = (val: string): number => {
    if (ssIndex.has(val)) return ssIndex.get(val)!;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    ssIndex.set(val, idx);
    return idx;
  };

  const colLetter = (colIdx: number): string => String.fromCharCode(65 + colIdx);
  const sheetRowsXml = rows
    .map((row, rIdx) => {
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          const num = Number(cell);
          if (cell !== '' && Number.isFinite(num) && /^-?\d+(\.\d+)?$/.test(cell.trim())) {
            return `<c r="${ref}"><v>${cell.trim()}</v></c>`;
          }
          const idx = getSsIdx(cell);
          return `<c r="${ref}" t="s"><v>${idx}</v></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
${sharedStrings.map((s) => `<si><t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></si>`).join('')}
</sst>`;

  const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'),
    'xl/sharedStrings.xml': strToU8(sharedStringsXml),
    'xl/worksheets/sheet1.xml': strToU8(worksheetXml),
  });
}

const SAMPLE_NFE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe>
      <ide>
        <dhEmi>2026-04-10T18:22:00-03:00</dhEmi>
      </ide>
      <emit>
        <xNome>SUPERMERCADO CENTRAL LTDA</xNome>
        <xFant>Mercado Central</xFant>
      </emit>
      <det nItem="1">
        <prod>
          <xProd>ARROZ TIPO 1 5KG</xProd>
          <uCom>PCT</uCom>
          <qCom>2.0000</qCom>
          <vUnCom>29.90</vUnCom>
          <vProd>59.80</vProd>
          <vDesc>4.00</vDesc>
        </prod>
      </det>
      <det nItem="2">
        <prod>
          <xProd>LEITE INTEGRAL 1L</xProd>
          <uCom>UN</uCom>
          <qCom>6.0000</qCom>
          <vUnCom>5.49</vUnCom>
          <vProd>32.94</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vNF>88.74</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
</nfeProc>`;

const SAMPLE_OFX = `OFXHEADER:100
DATA:OFXSGML
<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<BANKACCTFROM>
<BANKID>0341
<ACCTID>12345-6
</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260205120000[-3:BRT]
<TRNAMT>-2200.00
<FITID>FIT001
<MEMO>ALUGUEL APTO RESIDENCIAL
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260305120000[-3:BRT]
<TRNAMT>-2200.00
<FITID>FIT002
<MEMO>ALUGUEL APTO RESIDENCIAL
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260212120000[-3:BRT]
<TRNAMT>-129.90
<FITID>FIT003
<MEMO>VIVO FIBRA INTERNET
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260312120000[-3:BRT]
<TRNAMT>-129.90
<FITID>FIT004
<MEMO>VIVO FIBRA INTERNET
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260315120000[-3:BRT]
<TRNAMT>-1500.00
<FITID>FIT005
<MEMO>PIX MESMA TITULARIDADE CONTA RESERVA
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260320120000[-3:BRT]
<TRNAMT>-1840.50
<FITID>FIT006
<MEMO>PAGAMENTO FATURA CARTAO NUBANK
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260322120000[-3:BRT]
<TRNAMT>-84.20
<FITID>FIT007
<MEMO>DROGASIL FARMACIA
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20260301120000[-3:BRT]
<TRNAMT>6500.00
<FITID>FIT008
<MEMO>CREDITO SALARIO EMPRESA X
</STMTTRN>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

const BASE_PROFILE: FamilyProfile = {
  id: 'prof_real_test',
  name: 'Família Real Teste',
  profileMode: 'pessoal',
  membersCount: 3,
  referenceRegion: 'Brasil',
  currency: 'BRL',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

describe('Central Inteligente de Coleta e Importação de Dados Reais — IPCA-CASA', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => {
          store.set(key, String(value));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
          return store.size;
        },
      },
    });
  });

  it('1. Extrai produtos reais de NF-e XML separando preço unitário, desconto, embalagem e sem inventar marca', () => {
    const parsed = parseNfeXml({
      xmlText: SAMPLE_NFE_XML,
      sourceDocId: 'doc_nfe_1',
      sourceFileName: 'nota_mercado.xml',
    });

    expect(parsed.establishment).toBe('Mercado Central');
    expect(parsed.purchaseDate).toBe('2026-04-10');
    expect(parsed.documentTotal).toBe(88.74);
    expect(parsed.products).toHaveLength(2);

    const arroz = parsed.products[0];
    expect(arroz.name).toContain('ARROZ');
    expect(arroz.brand).toBe(''); // Nunca inventa marca ausente no XML
    expect(arroz.quantity).toBe(2);
    expect(arroz.packageSize).toBe(5);
    expect(arroz.packageUnit).toBe('kg');
    // 59.80 - 4.00 desconto = 55.80 total -> 27.90 unitário efetivo
    expect(arroz.lineTotal).toBe(55.8);
    expect(arroz.unitPrice).toBe(27.9);

    const leite = parsed.products[1];
    expect(leite.quantity).toBe(6);
    expect(leite.unitPrice).toBe(5.49);
    expect(leite.lineTotal).toBe(32.94);
    expect(leite.packageSize).toBe(1);
    expect(leite.packageUnit).toBe('L');
  });

  it('2. Extrai lista de compras colada e planilhas CSV/Excel (.xlsx) sem confundir preço unitário e total', () => {
    const pasted = parsePastedShoppingList({
      text: '2x Leite Integral 1L R$ 5,50\nArroz 5kg R$ 28,90\n3x Café 500g total R$ 57,00',
      sourceDocId: 'doc_list_1',
      sourceFileName: 'lista.txt',
    });
    expect(pasted.products).toHaveLength(3);
    expect(pasted.products[0].quantity).toBe(2);
    expect(pasted.products[0].unitPrice).toBe(5.5);
    expect(pasted.products[0].lineTotal).toBe(11.0);
    expect(pasted.products[2].quantity).toBe(3);
    expect(pasted.products[2].lineTotal).toBe(57.0);
    expect(pasted.products[2].unitPrice).toBe(19.0);

    // Reconciliação anti-confusão quando OCR devolve lineTotal no lugar de unitPrice
    const rec = reconcileUnitPriceAndTotal({ quantity: 4, unitPrice: 20, lineTotal: 20 });
    expect(rec.unitPrice).toBe(5);
    expect(rec.lineTotal).toBe(20);

    // Planilha Excel (.xlsx) real construída com fflate
    const xlsxBytes = createMinimalXlsx([
      ['Produto', 'Marca', 'Quantidade', 'Unidade', 'Preço Unitário', 'Total', 'Data', 'Estabelecimento'],
      ['Feijão Carioca 1kg', 'Camil', '3', 'kg', '8.50', '25.50', '10/04/2026', 'Atacadão'],
      ['Azeite Extra Virgem 500ml', 'Gallo', '1', '500ml', '42.90', '42.90', '10/04/2026', 'Atacadão'],
    ]);
    const rows = parseXlsxBuffer(xlsxBytes);
    const sheetRes = parseSpreadsheetMatrix({
      rows,
      sourceDocId: 'doc_xlsx_1',
      sourceFileName: 'compras.xlsx',
      fileFormat: 'excel',
    });
    expect(sheetRes.documentType).toBe('lista_produtos_excel');
    expect(sheetRes.products).toHaveLength(2);
    expect(sheetRes.products[0].brand).toBe('Camil');
    expect(sheetRes.products[0].unitPrice).toBe(8.5);
    expect(sheetRes.products[0].lineTotal).toBe(25.5);
    expect(sheetRes.products[0].purchaseDate).toBe('2026-04-10');

    // CSV salarial
    const salaryCsv = parseCsvToMatrix(
      'Data;Salario Liquido;Tipo;Fonte\n10/04/2025;5200,00;Liquido;Empresa A\n10/04/2026;5650,00;Liquido;Empresa A'
    );
    const salRes = parseSpreadsheetMatrix({
      rows: salaryCsv,
      sourceDocId: 'doc_sal_csv',
      sourceFileName: 'salarios.csv',
      fileFormat: 'csv',
    });
    expect(salRes.documentType).toBe('contracheque_planilha');
    expect(salRes.salaries).toHaveLength(2);
    const slotted = assignExtractedSalariesToSlots(salRes.salaries);
    const validation = validateSalaryHistoryEntries(slotted);
    expect(validation.isComplete).toBe(true);
    expect(validation.has12MonthsAgo).toBe(true);
    expect(validation.hasCurrent).toBe(true);
  });

  it('3. Extrai extrato OFX, filtra transferências próprias e faturas de cartão e detecta recorrências pendentes de confirmação', () => {
    const parsed = parseOfxStatement({
      ofxText: SAMPLE_OFX,
      sourceDocId: 'doc_ofx_1',
      sourceFileName: 'extrato_itau.ofx',
    });

    expect(parsed.expenses).toHaveLength(8);
    const transfer = parsed.expenses.find((e) => e.description.includes('MESMA TITULARIDADE'));
    expect(transfer?.isInternalTransfer).toBe(true);
    expect(transfer?.included).toBe(false);

    const cardBill = parsed.expenses.find((e) => e.description.includes('FATURA CARTAO'));
    expect(cardBill?.isCardBillPayment).toBe(true);
    expect(cardBill?.included).toBe(false);

    const farmacia = parsed.expenses.find((e) => e.description.includes('DROGASIL'));
    expect(farmacia?.category).toBe('Saúde');
    expect(farmacia?.included).toBe(true);

    const creditSalary = parsed.expenses.find((e) => e.description.includes('CREDITO SALARIO'));
    expect(creditSalary?.movementType).toBe('credito');
    expect(creditSalary?.included).toBe(false);

    const deduped = deduplicateExpenses(parsed.expenses, []);
    const recResult = detectRecurringExpenses(deduped);
    expect(recResult.recurrences.length).toBeGreaterThanOrEqual(2);
    // REGRA FUNDAMENTAL: nenhuma recorrência vem confirmada automaticamente
    expect(recResult.recurrences.every((r) => r.confirmed === false)).toBe(true);
    expect(recResult.recurrences.some((r) => r.label.includes('ALUGUEL'))).toBe(true);
    expect(recResult.recurrences.some((r) => r.label.includes('VIVO FIBRA'))).toBe(true);
  });

  it('4. Processa OCR convencional de nota fiscal e contracheque via API autenticada, aplica validação de segurança e bloqueia DEMO/sem auth', async () => {
    const todayDate = getTodayIsoDate();
    const [yyyy, mm, dd] = todayDate.split('-');
    const todayBr = `${dd}/${mm}/${yyyy}`;

    const mockOcrProvider: ConventionalOcrProvider = {
      async extractText({ fileName }) {
        if (fileName.includes('contracheque')) {
          return {
            text: [
              'EMPREGADOR: Tech Brasil S.A.',
              'DEMONSTRATIVO DE PAGAMENTO - HOLERITE',
              `COMPETENCIA: ${mm}/${yyyy}   DATA PAGAMENTO: ${todayBr}`,
              'TOTAL DE VENCIMENTOS: R$ 7.200,00',
              'TOTAL DE DESCONTOS: R$ 1.309,60',
              'VALOR LIQUIDO A RECEBER: R$ 5.890,40',
            ].join('\n'),
            confidence: 92,
            engine: 'tesseract_local',
            processingMethod: 'ocr_local',
            estimatedCostBrl: 0,
            warnings: [],
          };
        }
        return {
          text: [
            'SUPERMERCADO BAIRRO LTDA',
            'CNPJ: 12.345.678/0001-90',
            'DANFE NFC-e - Documento Auxiliar da Nota Fiscal',
            'DATA: 12/04/2026 14:25',
            '001 CAFE TORRADO PILAO 500G 2 UN X 19,90 39,80',
            'VALOR A PAGAR R$ 39,80',
            'FORMA DE PAGAMENTO: PIX',
          ].join('\n'),
          confidence: 94,
          engine: 'tesseract_local',
          processingMethod: 'ocr_local',
          estimatedCostBrl: 0,
          warnings: [],
        };
      },
    };

    const scannedPdfExtractor = async () => ({
      text: '',
      pageCount: 1,
      charCount: 0,
      hasSelectableText: false,
    });

    const fakePdfBase64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64');
    const fakeJpgBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
    const fakeSpoofedJpg = Buffer.from('NOT_A_REAL_JPEG_FILE').toString('base64');

    // Teste direto do batch service incluindo rejeição de magic bytes falsos
    const batch = await processSmartImportBatch({
      files: [
        { fileName: 'cupom_cafe.jpg', mimeType: 'image/jpeg', base64Content: fakeJpgBase64 },
        { fileName: 'contracheque_abr.pdf', mimeType: 'application/pdf', base64Content: fakePdfBase64 },
        { fileName: 'arquivo_falso.jpg', mimeType: 'image/jpeg', base64Content: fakeSpoofedJpg },
      ],
      ocrProvider: mockOcrProvider,
      pdfTextExtractor: scannedPdfExtractor,
    });

    expect(batch.documents).toHaveLength(3);
    expect(batch.documents[0].processingMethod).toBe('ocr_local');
    expect(batch.documents[0].aiCallsUsed).toBe(0);
    expect(batch.documents[2].status).toBe('erro');
    expect(batch.documents[2].errorMessage).toContain('assinatura binária');
    expect(batch.products).toHaveLength(1);
    expect(batch.products[0].brand).toBe('Pilão');
    expect(batch.salaries).toHaveLength(1);
    expect(batch.salaries[0].amount).toBe(5890.4);
    expect(batch.salaries[0].salaryKind).toBe('liquido');
    expect(batch.costSummary?.aiCallsUsed).toBe(0);
    // Não inventa salário de 12 meses atrás quando só enviou 1 contracheque!
    const salVal = validateSalaryHistoryEntries(batch.salaries);
    expect(salVal.has12MonthsAgo).toBe(false);
    expect(salVal.isComplete).toBe(false);

    // Teste de integração HTTP no Express (autenticação obrigatória, bloqueio DEMO, extração OCR convencional e regras)
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('accounts:lookup')) {
        return new Response(
          JSON.stringify({
            users: [
              {
                localId: 'uid_real_user_1',
                email: 'cliente@example.com',
                displayName: 'Cliente Real',
                emailVerified: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    };

    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: false,
      fetchImpl: mockFetch,
      smartImportOcrProvider: mockOcrProvider,
      smartImportPdfTextExtractor: scannedPdfExtractor,
      apiRateLimitMax: 100,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1) Sem token -> 401
      const noAuthRes = await fetch(`${baseUrl}/api/smart-import/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pastedShoppingList: 'Arroz 5kg R$ 28,00' }),
      });
      expect(noAuthRes.status).toBe(401);

      // 2) Cabeçalho X-Demo-Mode: true -> 403
      const demoRes = await fetch(`${baseUrl}/api/smart-import/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.mock.token',
          'X-Demo-Mode': 'true',
        },
        body: JSON.stringify({ pastedShoppingList: 'Arroz 5kg R$ 28,00' }),
      });
      expect(demoRes.status).toBe(403);

      // 3) Autenticado -> 200 com extração OCR + NF-e XML
      const okRes = await fetch(`${baseUrl}/api/smart-import/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.mock.token',
        },
        body: JSON.stringify({
          files: [
            { fileName: 'cupom_cafe.jpg', mimeType: 'image/jpeg', base64Content: fakeJpgBase64 },
            {
              fileName: 'nota.xml',
              mimeType: 'application/xml',
              base64Content: Buffer.from(SAMPLE_NFE_XML).toString('base64'),
            },
          ],
        }),
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { result: { products: unknown[] } };
      expect(okBody.result.products.length).toBe(3);

      // 4) Classificação determinística de categorias por regras autenticada -> 200 (zero IA)
      const sugRes = await fetch(`${baseUrl}/api/smart-import/suggest-categories`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.mock.token',
        },
        body: JSON.stringify({
          expenses: [{ id: 'exp_1', description: 'SUPERMERCADO CARREFOUR EXPRESS', amount: 180 }],
        }),
      });
      expect(sugRes.status).toBe(200);
      const sugBody = (await sugRes.json()) as { suggestions: Array<{ category: string }> };
      expect(sugBody.suggestions[0].category).toBe('Supermercado');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('5. Deduplica produtos existentes, respeita zero invenção, alimenta motor econômico e persiste/exclui documentos com segurança', () => {
    const existingItem: BasketItem = {
      id: 'item_existing_arroz',
      profileId: BASE_PROFILE.id,
      profileMode: 'pessoal',
      name: 'ARROZ TIPO 1 5KG',
      group: 'Alimentação e bebidas',
      classification: 'Essencial',
      monthlySpend: 52.0,
      oldPrice: 24.0,
      currentPrice: 26.0,
      oldPriceDate: '2025-04-10',
      currentPriceDate: '2026-01-10',
      unit: '5kg',
      dataOrigin: 'usuario',
      active: true,
      createdAt: '2025-04-10T00:00:00.000Z',
      updatedAt: '2026-01-10T00:00:00.000Z',
    };
    const existingPrices: PriceRecord[] = [];

    const nfe = parseNfeXml({
      xmlText: SAMPLE_NFE_XML,
      sourceDocId: 'doc_nfe_commit',
      sourceFileName: 'nota_abril.xml',
    });
    const reconciledProducts = reconcileProductsWithExisting(
      nfe.products,
      [existingItem],
      existingPrices
    );

    // Arroz existente detectado como duplicado com ação padrão 'update_price'
    expect(reconciledProducts[0].isPossibleDuplicate).toBe(true);
    expect(reconciledProducts[0].duplicateAction).toBe('update_price');
    expect(reconciledProducts[0].matchedExistingItemId).toBe(existingItem.id);

    // Extrato com 1 recorrência confirmada explicitamente pelo usuário
    const ofx = parseOfxStatement({
      ofxText: SAMPLE_OFX,
      sourceDocId: 'doc_ofx_commit',
      sourceFileName: 'extrato.ofx',
    });
    const recRes = detectRecurringExpenses(deduplicateExpenses(ofx.expenses, [existingItem]));
    const recurrencesWithUserConfirmation = recRes.recurrences.map((r) =>
      r.label.includes('ALUGUEL') ? { ...r, confirmed: true } : r
    );

    // Salários reais de 12 meses atrás e atual (zero interpolação)
    const salaries = [
      {
        id: 's1',
        sourceDocId: 'doc_sal_commit',
        sourceFileName: 'contracheque_2025.pdf',
        slot: '12_meses_atras' as const,
        amount: 5000,
        grossAmount: null,
        netAmount: 5000,
        referenceDate: '2025-04-05',
        salaryKind: 'liquido' as const,
        source: 'Empresa X',
        confidence: 'alta' as const,
        missingFields: [],
      },
      {
        id: 's2',
        sourceDocId: 'doc_sal_commit',
        sourceFileName: 'contracheque_2026.pdf',
        slot: 'atual' as const,
        amount: 5400,
        grossAmount: null,
        netAmount: 5400,
        referenceDate: '2026-04-05',
        salaryKind: 'liquido' as const,
        source: 'Empresa X',
        confidence: 'alta' as const,
        missingFields: [],
      },
    ];

    const bundle = buildConfirmedRealDataBundle({
      baseProfile: BASE_PROFILE,
      mode: 'pessoal',
      products: reconciledProducts,
      expenses: recRes.expenses,
      recurrences: recurrencesWithUserConfirmation,
      salaries,
      documents: [
        {
          id: 'doc_nfe_commit',
          fileName: 'nota_abril.xml',
          mimeType: 'application/xml',
          sizeBytes: 1200,
          fileHash: 'hash_nfe_1',
          documentType: 'nota_fiscal_xml',
          status: 'processado',
          extractedProductsCount: 2,
          extractedExpensesCount: 0,
          extractedSalariesCount: 0,
          warnings: [],
        },
        {
          id: 'doc_ofx_commit',
          fileName: 'extrato.ofx',
          mimeType: 'application/x-ofx',
          sizeBytes: 1800,
          fileHash: 'hash_ofx_1',
          documentType: 'extrato_ofx',
          status: 'processado',
          extractedProductsCount: 0,
          extractedExpensesCount: 8,
          extractedSalariesCount: 0,
          warnings: [],
        },
      ],
      existingItems: [existingItem],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    // Verifica atualização real do Arroz e criação real do Leite SEM oldPrice inventado
    const updatedArroz = bundle.itemsToSave.find((i) => i.id === existingItem.id);
    expect(updatedArroz?.currentPrice).toBe(27.9);
    expect(updatedArroz?.oldPrice).toBe(24.0); // Preservou o histórico real anterior

    const createdLeite = bundle.itemsToSave.find((i) => i.name.includes('LEITE'));
    expect(createdLeite?.oldPrice).toBe(0); // ZERO invenção de preço antigo!
    expect(createdLeite?.currentPrice).toBe(5.49);

    // Aluguel confirmado como recorrente (Fixa + Recorrente) sem duplicar as 2 parcelas avulsas
    const aluguelItems = bundle.itemsToSave.filter((i) => i.name.includes('ALUGUEL'));
    expect(aluguelItems).toHaveLength(1);
    expect(aluguelItems[0].expenseNature).toBe('Fixa');
    expect(aluguelItems[0].recurrenceType).toBe('Recorrente');

    // Transferência própria e pagamento de fatura NÃO entraram nas despesas salvas
    expect(bundle.itemsToSave.some((i) => i.name.includes('MESMA TITULARIDADE'))).toBe(false);
    expect(bundle.itemsToSave.some((i) => i.name.includes('FATURA CARTAO'))).toBe(false);

    // Exatamente 2 registros salariais reais (nenhum mês intermediário inventado)
    expect(bundle.incomeRecordsToSave).toHaveLength(2);

    // Integração real com o motor econômico do IPCA-Casa
    const summary = processBasketEconomics(
      bundle.itemsToSave,
      4.5,
      bundle.incomeRecordsToSave[0].nominalIncome,
      bundle.incomeRecordsToSave[1].nominalIncome,
      bundle.incomeRecordsToSave[0].referenceDate,
      bundle.incomeRecordsToSave[1].referenceDate,
      '12M',
      {
        priceHistory: bundle.priceRecordsToSave,
        incomeRecords: bundle.incomeRecordsToSave,
      }
    );
    expect(summary.totalMonthlySpend).toBeGreaterThan(0);
    expect(summary.purchasingPower.initialIncome).toBe(5000);
    expect(summary.purchasingPower.finalIncome).toBe(5400);

    // Persistência local + recarregamento + exclusão controlada de documento importado
    StorageService.saveProfile(bundle.profile);
    StorageService.upsertItemsLocal(bundle.itemsToSave, bundle.profile.id);
    StorageService.mergePriceRecordsLocal(bundle.priceRecordsToSave);
    for (const inc of bundle.incomeRecordsToSave) StorageService.addIncomeRecord(inc);
    for (const docRec of bundle.importedDocuments) StorageService.saveImportedDocument(docRec);

    expect(StorageService.getImportedDocuments(bundle.profile.id)).toHaveLength(2);
    expect(StorageService.getItems(bundle.profile.id).length).toBe(bundle.itemsToSave.length);

    // Excluir documento NF-e com exclusão de lançamentos vinculados
    StorageService.deleteImportedDocument('doc_nfe_commit', true);
    expect(StorageService.getImportedDocuments(bundle.profile.id)).toHaveLength(1);
    expect(StorageService.getItems(bundle.profile.id).some((i) => i.name.includes('LEITE'))).toBe(false);

    // Verifica que firestore.rules e firebase-blueprint.json estão sincronizados e protegidos
    const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    expect(rulesText).toContain('match /importedDocuments/{docId}');
    expect(rulesText).toContain('function isValidImportedDocument');
    expect(rulesText).toContain('function isValidImportedDocumentReceiptMetadata');
    expect(rulesText).toContain("'brand'");
    const bpText = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');
    expect(bpText).toContain('/users/{userId}/importedDocuments/{docId}');
    expect(bpText).toContain('"ImportedDocument"');
  });

  it('6. Registra nota fiscal de R$ 47,00 como UMA ÚNICA transação (zero duplicidade) e atualiza histórico de preços dos 5 itens', () => {
    const products = [
      { id: 'p1', sourceDocId: 'doc_cupom_47', sourceFileName: 'cupom.jpg', name: 'Arroz Tipo 1 5kg', brand: '', quantity: 1, unit: 'pct', packageSize: 5, packageUnit: 'kg', unitPrice: 25, lineTotal: 25, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Supermercado' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
      { id: 'p2', sourceDocId: 'doc_cupom_47', sourceFileName: 'cupom.jpg', name: 'Feijão Carioca 1kg', brand: '', quantity: 1, unit: 'kg', packageSize: 1, packageUnit: 'kg', unitPrice: 9, lineTotal: 9, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Supermercado' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
      { id: 'p3', sourceDocId: 'doc_cupom_47', sourceFileName: 'cupom.jpg', name: 'Leite Integral 1L', brand: '', quantity: 1, unit: 'L', packageSize: 1, packageUnit: 'L', unitPrice: 6, lineTotal: 6, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Supermercado' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
      { id: 'p4', sourceDocId: 'doc_cupom_47', sourceFileName: 'cupom.jpg', name: 'Sabonete 90g', brand: '', quantity: 1, unit: 'un', packageSize: 90, packageUnit: 'g', unitPrice: 4, lineTotal: 4, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Compras' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
      { id: 'p5', sourceDocId: 'doc_cupom_47', sourceFileName: 'cupom.jpg', name: 'Detergente Líquido 500ml', brand: '', quantity: 1, unit: 'un', packageSize: 500, packageUnit: 'ml', unitPrice: 3, lineTotal: 3, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Compras' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
    ];

    const receipt = buildConsolidatedReceiptTransaction({
      sourceDocId: 'doc_cupom_47',
      sourceFileName: 'cupom.jpg',
      establishment: 'Supermercado Modelo',
      cnpj: '12.345.678/0001-90',
      purchaseDate: '2026-03-14',
      purchaseTime: '18:14',
      documentTotal: 47,
      discountTotal: 2.5,
      paymentMethod: 'PIX',
      products,
    });

    expect(receipt).not.toBeNull();
    expect(receipt!.totalAmount).toBe(47);
    expect(receipt!.items).toHaveLength(5);
    expect(receipt!.categoryBreakdown.reduce((acc, b) => acc + b.amount, 0)).toBe(47);

    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: BASE_PROFILE,
      mode: 'pessoal',
      receipts: [receipt!],
      expenses: [],
      recurrences: [],
      inflows: [],
      crossMatches: [],
      documents: [
        {
          id: 'doc_cupom_47',
          fileName: 'cupom.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 120000,
          fileHash: 'hash_47',
          documentType: 'nota_fiscal_imagem',
          status: 'processado',
          processingStatus: 'concluido',
          extractedProductsCount: 5,
          extractedExpensesCount: 1,
          extractedSalariesCount: 0,
          movementsCount: 1,
          establishmentOrInstitution: 'Supermercado Modelo',
          documentDate: '2026-03-14',
          documentTotal: 47,
          warnings: [],
        },
      ],
      storagePathsByDocId: {
        doc_cupom_47: 'users/uid_test/importedDocuments/doc_cupom_47/cupom.jpg',
      },
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    // EXATAMENTE 1 transação de gasto no valor de R$ 47,00 (ZERO soma duplicada dos produtos!)
    expect(bundle.itemsToSave).toHaveLength(1);
    expect(bundle.itemsToSave[0].monthlySpend).toBe(47);
    expect(bundle.stats.consolidatedReceiptsCount).toBe(1);

    // 5 cotações individuais no histórico de preços IPCA-Casa (sem inflar gastos!)
    expect(bundle.priceRecordsToSave).toHaveLength(5);
    expect(bundle.priceRecordsToSave.every((pr) => pr.itemId === bundle.itemsToSave[0].id)).toBe(true);

    // Motor econômico soma EXATAMENTE R$ 47,00
    const econ = processBasketEconomics(bundle.itemsToSave, 4.5, null, null, '2025-03-14', '2026-03-14', '12M', {
      priceHistory: bundle.priceRecordsToSave,
    });
    expect(econ.totalMonthlySpend).toBe(47);

    // Metadados completos da nota + storagePath privado preservados
    expect(bundle.importedDocuments).toHaveLength(1);
    expect(bundle.importedDocuments[0].storagePath).toBe(
      'users/uid_test/importedDocuments/doc_cupom_47/cupom.jpg'
    );
    expect(bundle.importedDocuments[0].receiptMetadata?.itemsSummary).toHaveLength(5);
  });

  it('7. Concilia duplicidade Extrato ↔ Nota Fiscal em 1 despesa enriquecida e confirma entradas bancárias sob demanda', () => {
    const receipt = buildConsolidatedReceiptTransaction({
      sourceDocId: 'doc_nota_dup',
      sourceFileName: 'cupom_supermercado.xml',
      establishment: 'Supermercado Modelo',
      cnpj: '12.345.678/0001-90',
      purchaseDate: '2026-03-14',
      purchaseTime: '18:14',
      documentTotal: 47,
      paymentMethod: 'PIX',
      products: [
        { id: 'dp1', sourceDocId: 'doc_nota_dup', sourceFileName: 'cupom_supermercado.xml', name: 'Arroz 5kg', brand: '', quantity: 1, unit: 'pct', packageSize: 5, packageUnit: 'kg', unitPrice: 25, lineTotal: 25, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Supermercado' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
        { id: 'dp2', sourceDocId: 'doc_nota_dup', sourceFileName: 'cupom_supermercado.xml', name: 'Feijão 1kg', brand: '', quantity: 1, unit: 'kg', packageSize: 1, packageUnit: 'kg', unitPrice: 22, lineTotal: 22, purchaseDate: '2026-03-14', establishment: 'Supermercado Modelo', category: 'Supermercado' as const, confidence: 'alta' as const, missingFields: [], warnings: [], isPossibleDuplicate: false, duplicateAction: 'create_new' as const, included: true },
      ],
    })!;

    const statementExpenses = [
      {
        id: 'exp_stmt_47',
        sourceDocId: 'doc_extrato_dup',
        sourceFileName: 'extrato.csv',
        description: 'COMPRA PIX SUPERMERCADO MODELO',
        amount: 47,
        date: '2026-03-14',
        movementType: 'debito' as const,
        paymentChannel: 'PIX' as const,
        institution: 'Banco Exemplo',
        category: 'Supermercado' as const,
        categoryConfidence: 'alta' as const,
        isAiSuggestion: false,
        needsReview: false,
        isInternalTransfer: false,
        isCardBillPayment: false,
        isPossibleDuplicate: false,
        missingFields: [],
        included: true,
      },
      {
        id: 'exp_stmt_cred_sal',
        sourceDocId: 'doc_extrato_dup',
        sourceFileName: 'extrato.csv',
        description: 'CREDITO SALARIO EMPRESA TESTE',
        amount: 5500,
        date: '2026-03-05',
        movementType: 'credito' as const,
        paymentChannel: 'Transferência' as const,
        institution: 'Banco Exemplo',
        category: 'Outros' as const,
        categoryConfidence: 'baixa' as const,
        isAiSuggestion: false,
        needsReview: false,
        isInternalTransfer: false,
        isCardBillPayment: false,
        isPossibleDuplicate: false,
        missingFields: [],
        included: false,
      },
    ];

    const matches = detectCrossDocumentMatches(statementExpenses, [receipt]);
    expect(matches).toHaveLength(1);
    expect(matches[0].resolution).toBe('merge_enrich');

    const inflows = extractBankInflowsFromExpenses(statementExpenses);
    expect(inflows).toHaveLength(1);
    expect(inflows[0].confirmed).toBe(false); // Não soma renda antes da confirmação!

    // Caso A: entrada NÃO confirmada -> 0 incomeRecordsToSave; Extrato+Nota fundidos -> 1 gasto de R$ 47,00
    const bundleUnconfirmed = buildSmartImportAreaCommitBundle({
      baseProfile: BASE_PROFILE,
      mode: 'pessoal',
      receipts: [receipt],
      expenses: statementExpenses,
      recurrences: [],
      inflows,
      crossMatches: matches,
      documents: [
        { id: 'doc_nota_dup', fileName: 'cupom_supermercado.xml', mimeType: 'application/xml', sizeBytes: 1500, fileHash: 'h1', documentType: 'nota_fiscal_xml', status: 'processado', processingStatus: 'concluido', extractedProductsCount: 2, extractedExpensesCount: 1, extractedSalariesCount: 0, warnings: [] },
        { id: 'doc_extrato_dup', fileName: 'extrato.csv', mimeType: 'text/csv', sizeBytes: 900, fileHash: 'h2', documentType: 'extrato_csv', status: 'processado', processingStatus: 'concluido', extractedProductsCount: 0, extractedExpensesCount: 2, extractedSalariesCount: 0, warnings: [] },
      ],
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(bundleUnconfirmed.itemsToSave).toHaveLength(1);
    expect(bundleUnconfirmed.itemsToSave[0].monthlySpend).toBe(47);
    expect(bundleUnconfirmed.stats.mergedDuplicatesCount).toBe(1);
    expect(bundleUnconfirmed.priceRecordsToSave).toHaveLength(2);
    expect(bundleUnconfirmed.incomeRecordsToSave).toHaveLength(0);

    // Caso B: usuário confirma entrada de R$ 5.500,00 -> salva em incomeHistory
    const bundleConfirmedInflow = buildSmartImportAreaCommitBundle({
      baseProfile: BASE_PROFILE,
      mode: 'pessoal',
      receipts: [receipt],
      expenses: statementExpenses,
      recurrences: [],
      inflows: inflows.map((i) => ({ ...i, confirmed: true })),
      crossMatches: matches,
      documents: [
        { id: 'doc_extrato_dup', fileName: 'extrato.csv', mimeType: 'text/csv', sizeBytes: 900, fileHash: 'h2', documentType: 'extrato_csv', status: 'processado', processingStatus: 'concluido', extractedProductsCount: 0, extractedExpensesCount: 2, extractedSalariesCount: 0, warnings: [] },
      ],
      existingItems: [],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    expect(bundleConfirmedInflow.incomeRecordsToSave).toHaveLength(1);
    expect(bundleConfirmedInflow.incomeRecordsToSave[0].nominalIncome).toBe(5500);
    expect(bundleConfirmedInflow.stats.confirmedInflowsCount).toBe(1);
  });

  it('8. Suporta extrato .xls (HTML tabular), protege storage.rules por usuário e valida rota /painel/importacao-inteligente', () => {
    const htmlXls = `<html><body><table>
      <tr><th>Data</th><th>Descrição</th><th>Valor</th></tr>
      <tr><td>10/03/2026</td><td>PIX MERCADO BOM PRECO</td><td>-125,50</td></tr>
      <tr><td>11/03/2026</td><td>BOLETO ENERGIA ELETRICA</td><td>-210,00</td></tr>
    </table></body></html>`;
    const parsedXls = parseLegacyXlsBuffer(Buffer.from(htmlXls, 'utf8'));
    expect(parsedXls.rows.length).toBe(3);

    const sheet = parseSpreadsheetMatrix({
      rows: parsedXls.rows,
      sourceDocId: 'doc_xls_1',
      sourceFileName: 'extrato_banco.xls',
      fileFormat: 'excel',
    });
    expect(sheet.expenses).toHaveLength(2);
    expect(sheet.expenses[0].paymentChannel).toBe('PIX');
    expect(sheet.expenses[1].paymentChannel).toBe('Boleto');

    // Rota oficial válida
    expect(parseValidDashboardTab('/painel/importacao-inteligente')).toBe('importacao-inteligente');
    expect(isKnownAppRoute('/painel/importacao-inteligente')).toBe(true);

    // Regras privadas do Firebase Storage
    const storageRules = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
    expect(storageRules).toContain('match /users/{userId}/importedDocuments/{docId}/{fileName}');
    expect(storageRules).toContain('request.auth.uid == userId');
    expect(storageRules).toContain('email_verified == true');
    expect(storageRules).toContain('8 * 1024 * 1024');
    expect(storageRules).toContain('allow read, write: if false');
  });
});

