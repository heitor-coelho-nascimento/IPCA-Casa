import { describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {
  buildConsolidatedReceiptTransaction,
  deduplicateExpenses,
  detectCrossDocumentMatches,
  detectRetroactiveGeneralPurchaseMatches,
  extractInstallmentInfo,
  parseBrazilianBankStatementText,
  parseCsvToMatrix,
  parseNfeXml,
  parseOfxStatement,
  parseSpreadsheetMatrix,
} from '../src/services/smartImport/parsers';
import {
  buildSmartImportAreaCommitBundle,
  buildUndoReconciliationItems,
} from '../src/services/smartImport/commitPipeline';
import { processSmartImportBatch } from '../server/smartImportService';
import type { ConventionalOcrProvider } from '../server/conventionalOcrService';
import type { LocalPdfTextExtractionResult } from '../server/pdfTextExtractor';
import { createServerApp } from '../server';
import { getDefaultGroupsForMode } from '../src/services/storage';
import type { BasketItem, FamilyProfile, SmartImportJobSnapshot } from '../src/types';

const BASE_PROFILE: FamilyProfile = {
  id: 'prof_v2_test',
  name: 'Família V2',
  membersCount: 3,
  referenceRegion: 'São Paulo',
  currency: 'BRL',
  profileMode: 'pessoal',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const FAKE_PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'utf8');

describe('Importação Inteligente 2.0 — Pipeline Econômico, Enriquecimento, Conciliação e Fila Assíncrona', () => {
  it('1. PDF com texto nativo é lido localmente com R$ 0 em IA; PDF escaneado aciona OCR IA como fallback', async () => {
    const sampleBankText = [
      'NUBANK - EXTRATO CONTA CORRENTE',
      'Período: 01/03/2026 a 31/03/2026',
      '05/03/2026 PIX SUPERMERCADO BOM PRECO -245,80',
      '10/03/2026 COMPRA CARTAO LOJAS AMERICANAS PARC 02/10 -129,90',
      '15/03/2026 SALARIO EMPRESA TECNOLOGIA LTDA +6.500,00',
      '20/03/2026 PAGAMENTO FATURA CARTAO NUBANK -1.200,00',
      'Saldo final em 31/03/2026: R$ 4.924,30',
    ].join('\n');

    const directParsed = parseBrazilianBankStatementText({
      text: sampleBankText,
      sourceDocId: 'doc_pdf_local',
      sourceFileName: 'extrato_nubank_marco.pdf',
    });

    expect(directParsed.matched).toBe(true);
    expect(directParsed.institution).toBe('Nubank');
    expect(directParsed.periodStart).toBe('2026-03-05');
    expect(directParsed.periodEnd).toBe('2026-03-20');
    expect(directParsed.statementBalance).toBe(4924.3);
    expect(directParsed.expenses.length).toBe(4);
    const parcelItem = directParsed.expenses.find((e) => e.description.includes('AMERICANAS'));
    expect(parcelItem?.installmentCurrent).toBe(2);
    expect(parcelItem?.installmentTotal).toBe(10);
    const billItem = directParsed.expenses.find((e) => e.description.includes('FATURA'));
    expect(billItem?.isCardBillPayment).toBe(true);
    expect(billItem?.included).toBe(false);

    // 1A) PDF nativo no pipeline -> ocrProvider.extractText NÃO deve ser chamado (0 chamadas OCR e 0 IA)
    const extractTextSpy = vi.fn<ConventionalOcrProvider['extractText']>(async () => ({
      text: [
        'BANCO MODELO - EXTRATO CONTA CORRENTE',
        '20/03/2026 FARMACIA DROGASIL -82,50',
      ].join('\n'),
      confidence: 90,
      engine: 'tesseract_local',
      processingMethod: 'ocr_local',
      estimatedCostBrl: 0,
      warnings: [],
    }));

    const ocrProvider: ConventionalOcrProvider = {
      extractText: extractTextSpy,
    };

    const nativePdfExtractor = async (): Promise<LocalPdfTextExtractionResult> => ({
      text: sampleBankText,
      pageCount: 1,
      charCount: sampleBankText.length,
      hasSelectableText: true,
    });

    const nativeBatch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_nubank_marco.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_BYTES.toString('base64'),
        },
      ],
      ocrProvider,
      pdfTextExtractor: nativePdfExtractor,
    });

    expect(extractTextSpy).not.toHaveBeenCalled();
    expect(nativeBatch.documents[0].processingMethod).toBe('pdf_texto');
    expect(nativeBatch.documents[0].aiCallsUsed).toBe(0);
    expect(nativeBatch.documents[0].estimatedCostBrl).toBe(0);
    expect(nativeBatch.documents[0].statementBalance).toBe(4924.3);
    expect(nativeBatch.costSummary?.pdfTextCount).toBe(1);
    expect(nativeBatch.costSummary?.ocrAiCount).toBe(0);
    expect(nativeBatch.costSummary?.aiCallsUsed).toBe(0);

    // 1B) PDF escaneado (sem texto selecionável) -> faz fallback automático para OCR convencional (0 IA)
    const scannedPdfExtractor = async (): Promise<LocalPdfTextExtractionResult> => ({
      text: '',
      pageCount: 1,
      charCount: 0,
      hasSelectableText: false,
    });

    const scannedBatch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_escaneado.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_BYTES.toString('base64'),
        },
      ],
      ocrProvider,
      pdfTextExtractor: scannedPdfExtractor,
    });

    expect(extractTextSpy).toHaveBeenCalledTimes(1);
    expect(scannedBatch.documents[0].processingMethod).toBe('ocr_local');
    expect(scannedBatch.documents[0].aiCallsUsed).toBe(0);
    expect(scannedBatch.costSummary?.ocrLocalCount).toBe(1);
    expect(scannedBatch.costSummary?.ocrAiCount).toBe(0);
    expect(scannedBatch.costSummary?.aiCallsUsed).toBe(0);
  });

  it('2. Extrai parcelas, FITID, saldo e período em OFX e CSV sem inventar valores', () => {
    expect(extractInstallmentInfo('MAGAZINE LUIZA PARC 03/12')).toEqual({
      current: 3,
      total: 12,
    });
    expect(extractInstallmentInfo('NETFLIX 1/1')).toBeNull();
    expect(extractInstallmentInfo('MERCADO LIVRE 4/6')).toEqual({
      current: 4,
      total: 6,
    });

    const ofxSample = `
      <OFX>
        <BANKMSGSRSV1>
          <STMTTRNRS>
            <STMTRS>
              <BANKTRANLIST>
                <DTSTART>20260301120000</DTSTART>
                <DTEND>20260331120000</DTEND>
                <STMTTRN>
                  <TRNTYPE>DEBIT</TRNTYPE>
                  <DTPOSTED>20260312100000</DTPOSTED>
                  <TRNAMT>-150.00</TRNAMT>
                  <FITID>FITID-2026-001</FITID>
                  <MEMO>PIX PADARIA CENTRAL</MEMO>
                </STMTTRN>
                <STMTTRN>
                  <TRNTYPE>DEBIT</TRNTYPE>
                  <DTPOSTED>20260312153000</DTPOSTED>
                  <TRNAMT>-150.00</TRNAMT>
                  <FITID>FITID-2026-002</FITID>
                  <MEMO>PIX PADARIA CENTRAL</MEMO>
                </STMTTRN>
              </BANKTRANLIST>
              <LEDGERBAL>
                <BALAMT>2840.75</BALAMT>
                <DTASOF>20260331</DTASOF>
              </LEDGERBAL>
            </STMTRS>
          </STMTTRNRS>
        </BANKMSGSRSV1>
      </OFX>
    `;

    const ofxParsed = parseOfxStatement({
      ofxText: ofxSample,
      sourceDocId: 'doc_ofx_v2',
      sourceFileName: 'extrato_marco.ofx',
    });

    expect(ofxParsed.periodStart).toBe('2026-03-01');
    expect(ofxParsed.periodEnd).toBe('2026-03-31');
    expect(ofxParsed.statementBalance).toBe(2840.75);
    expect(ofxParsed.expenses).toHaveLength(2);
    expect(ofxParsed.expenses[0].externalTransactionId).toBe('FITID-2026-001');
    expect(ofxParsed.expenses[1].externalTransactionId).toBe('FITID-2026-002');

    // Duas compras iguais no mesmo dia mas com FITIDs DIFERENTES NÃO podem ser falsamente deduplicadas!
    const dedupDifferentFitid = deduplicateExpenses(ofxParsed.expenses, []);
    expect(dedupDifferentFitid.filter((e) => e.included)).toHaveLength(2);
    expect(dedupDifferentFitid.every((e) => !e.isPossibleDuplicate)).toBe(true);

    // Mesma transação com mesmo FITID DEVE ser marcada como duplicada e desmarcada!
    const dedupSameFitid = deduplicateExpenses(
      [ofxParsed.expenses[0], { ...ofxParsed.expenses[0], id: 'dup_copy' }],
      []
    );
    expect(dedupSameFitid.filter((e) => e.included)).toHaveLength(1);
    expect(dedupSameFitid[1].isPossibleDuplicate).toBe(true);

    // CSV com colunas Saldo e ID Transação
    const csvText = [
      'Data;Descrição;Valor;Saldo;ID Transação',
      '05/03/2026;SUPERMERCADO ASSAI PARC 01/03;-310,00;1.500,00;TX-001',
      '18/03/2026;POSTO SHELL;-180,00;1.320,00;TX-002',
    ].join('\n');
    const sheet = parseSpreadsheetMatrix({
      rows: parseCsvToMatrix(csvText),
      sourceDocId: 'doc_csv_v2',
      sourceFileName: 'extrato.csv',
      fileFormat: 'csv',
    });
    expect(sheet.periodStart).toBe('2026-03-05');
    expect(sheet.periodEnd).toBe('2026-03-18');
    expect(sheet.statementBalance).toBe(1320);
    expect(sheet.expenses[0].externalTransactionId).toBe('TX-001');
    expect(sheet.expenses[0].installmentCurrent).toBe(1);
    expect(sheet.expenses[0].installmentTotal).toBe(3);
  });

  it('3. Validação matemática de nota fiscal sinaliza divergência real sem alterar ou inventar valores', () => {
    const nfeXmlDivergent = `<?xml version="1.0" encoding="UTF-8"?>
      <nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
        <NFe>
          <infNFe Id="NFe35260312345678000190550010000012341000012345">
            <ide><dhEmi>2026-03-14T15:00:00-03:00</dhEmi></ide>
            <emit><CNPJ>12345678000190</CNPJ><xFant>Mercado Conferencia</xFant></emit>
            <det nItem="1">
              <prod><xProd>ARROZ 5KG</xProd><uCom>PCT</uCom><qCom>1</qCom><vUnCom>25.00</vUnCom><vProd>25.00</vProd></prod>
            </det>
            <det nItem="2">
              <prod><xProd>FEIJAO 1KG</xProd><uCom>KG</uCom><qCom>1</qCom><vUnCom>10.00</vUnCom><vProd>10.00</vProd></prod>
            </det>
            <total><ICMSTot><vNF>42.00</vNF><vDesc>0.00</vDesc><vFrete>0.00</vFrete></ICMSTot></total>
          </infNFe>
        </NFe>
      </nfeProc>`;

    const parsed = parseNfeXml({
      xmlText: nfeXmlDivergent,
      sourceDocId: 'doc_nfe_div',
      sourceFileName: 'nota_divergente.xml',
    });

    expect(parsed.accessKey).toBe('35260312345678000190550010000012341000012345');

    const receipt = buildConsolidatedReceiptTransaction({
      sourceDocId: 'doc_nfe_div',
      sourceFileName: 'nota_divergente.xml',
      establishment: parsed.establishment,
      cnpj: parsed.cnpj,
      accessKey: parsed.accessKey,
      purchaseDate: parsed.purchaseDate,
      discountTotal: parsed.discountTotal,
      feesTotal: parsed.feesTotal,
      documentTotal: parsed.documentTotal,
      products: parsed.products,
    });

    expect(receipt).not.toBeNull();
    expect(receipt!.hasTotalDivergence).toBe(true);
    expect(Math.abs(receipt!.divergenceAmount || 0)).toBe(7);
    expect(receipt!.itemsSumComputed).toBe(35);
    // Regra absoluta: nunca alterar arbitrariamente o total real pago nem os preços dos itens!
    expect(receipt!.totalAmount).toBe(42);
    expect(receipt!.items[0].lineTotal).toBe(25);
    expect(receipt!.items[1].lineTotal).toBe(10);
  });

  it('4. Bloqueio instantâneo de arquivo duplicado por SHA-256 com R$ 0 em IA e bypass explícito via forceReprocessHashes', async () => {
    const csvBuffer = Buffer.from('Data;Descrição;Valor\n10/03/2026;SUPERMERCADO X;-100,00\n', 'utf8');
    const sha256 = crypto.createHash('sha256').update(csvBuffer).digest('hex');

    const ocrSpy = vi.fn<ConventionalOcrProvider['extractText']>();
    const ocrProvider: ConventionalOcrProvider = {
      extractText: ocrSpy,
    };

    // 4A) Bloqueia arquivo já presente em existingDocumentHashes
    const existingRef = [
      {
        id: 'doc_prev_1',
        fileName: 'extrato_dup.csv',
        fileHash: sha256,
        importedAt: '2026-03-10T10:00:00.000Z',
      },
    ];
    const blocked = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_dup.csv',
          mimeType: 'text/csv',
          base64Content: csvBuffer.toString('base64'),
        },
      ],
      existingDocumentHashes: existingRef,
      ocrProvider,
    });

    expect(ocrSpy).not.toHaveBeenCalled();
    expect(blocked.documents[0].duplicateOfDocId).toBe('doc_prev_1');
    expect(blocked.documents[0].aiCallsUsed).toBe(0);
    expect(blocked.expenses).toHaveLength(0);
    expect(blocked.costSummary?.skippedDuplicatesCount).toBe(1);

    // 4B) Reprocessa quando usuário autoriza explicitamente em forceReprocessHashes
    const reprocessed = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_dup.csv',
          mimeType: 'text/csv',
          base64Content: csvBuffer.toString('base64'),
        },
      ],
      existingDocumentHashes: existingRef,
      forceReprocessHashes: [sha256],
      ocrProvider,
    });

    expect(reprocessed.documents[0].duplicateOfDocId).toBeUndefined();
    expect(reprocessed.documents[0].processingMethod).toBe('estruturado');
    expect(reprocessed.expenses).toHaveLength(1);
    expect(reprocessed.expenses[0].amount).toBe(100);
  });

  it('5. Conciliação 2.0 gera confidenceTier, trilha de auditoria e permite Desfazer Conciliação restaurando compra original', () => {
    const existingGeneralPurchase: BasketItem = {
      id: 'item_general_180',
      profileId: BASE_PROFILE.id,
      profileMode: 'pessoal',
      name: 'Compra em supermercado — MERCADO XYZ',
      group: 'Alimentação e bebidas',
      subcategory: 'Supermercado',
      classification: 'Essencial',
      monthlySpend: 180,
      oldPrice: 0,
      currentPrice: 180,
      oldPriceDate: '2026-03-14',
      currentPriceDate: '2026-03-14',
      unit: 'lançamento',
      supplierName: 'MERCADO XYZ',
      detailLevel: 'general_purchase',
      establishmentDivision: 'supermercado_alimentacao',
      productCategory: 'Compra geral não detalhada',
      dataOrigin: 'usuario',
      active: true,
      isArchived: false,
      createdAt: '2026-03-14T12:00:00.000Z',
      updatedAt: '2026-03-14T12:00:00.000Z',
    };

    const receipt = buildConsolidatedReceiptTransaction({
      sourceDocId: 'doc_nf_xyz',
      sourceFileName: 'nota_xyz.xml',
      establishment: 'MERCADO XYZ',
      purchaseDate: '2026-03-14',
      documentTotal: 180,
      products: [
        {
          id: 'p1',
          sourceDocId: 'doc_nf_xyz',
          sourceFileName: 'nota_xyz.xml',
          name: 'Carne Bovina 2kg',
          brand: '',
          unit: 'kg',
          quantity: 2,
          unitPrice: 90,
          lineTotal: 180,
          purchaseDate: '2026-03-14',
          establishment: 'MERCADO XYZ',
          category: 'Supermercado',
          confidence: 'alta',
          packageSize: null,
          packageUnit: '',
          missingFields: [],
          warnings: [],
          isPossibleDuplicate: false,
          duplicateAction: 'create_new',
          included: true,
        },
      ],
    })!;

    const retroMatches = detectRetroactiveGeneralPurchaseMatches([receipt], [existingGeneralPurchase]);
    expect(retroMatches).toHaveLength(1);
    expect(retroMatches[0].confidenceTier).toBe('muito_alta');
    expect(retroMatches[0].autoRecommended).toBe(true);

    const bundle = buildSmartImportAreaCommitBundle({
      baseProfile: BASE_PROFILE,
      mode: 'pessoal',
      receipts: [receipt],
      expenses: [],
      recurrences: [],
      inflows: [],
      crossMatches: retroMatches,
      documents: [
        {
          id: 'doc_nf_xyz',
          fileName: 'nota_xyz.xml',
          mimeType: 'application/xml',
          sizeBytes: 1200,
          fileHash: 'hash_nf_xyz',
          documentType: 'nota_fiscal_xml',
          status: 'processado',
          processingStatus: 'concluido',
          processingMethod: 'estruturado',
          aiCallsUsed: 0,
          estimatedCostBrl: 0,
          extractedProductsCount: 1,
          extractedExpensesCount: 1,
          extractedSalariesCount: 0,
          warnings: [],
        },
      ],
      existingItems: [existingGeneralPurchase],
      existingGroups: [],
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
    });

    const archivedGeneral = bundle.itemsToSave.find((i) => i.id === 'item_general_180');
    const detailedReceiptItem = bundle.itemsToSave.find((i) => i.id !== 'item_general_180');

    expect(archivedGeneral?.isArchived).toBe(true);
    expect(archivedGeneral?.active).toBe(false);
    expect(detailedReceiptItem?.reconciliationAudit?.restorable).toBe(true);
    expect(detailedReceiptItem?.reconciliationAudit?.replacedItemId).toBe('item_general_180');
    expect(detailedReceiptItem?.linkedDocumentIds).toContain('doc_nf_xyz');

    // Agora o usuário clica em "Desfazer conciliação"
    const undone = buildUndoReconciliationItems(detailedReceiptItem!, archivedGeneral!);
    const restoredGeneral = undone.find((i) => i.id === 'item_general_180');
    const archivedDetailed = undone.find((i) => i.id === detailedReceiptItem!.id);

    expect(restoredGeneral?.active).toBe(true);
    expect(restoredGeneral?.isArchived).toBe(false);
    expect(restoredGeneral?.reconciledByDocId).toBe('');
    expect(archivedDetailed?.active).toBe(false);
    expect(archivedDetailed?.isArchived).toBe(true);
    expect(archivedDetailed?.reconciliationAudit?.restorable).toBe(false);
  });

  it('6. Fila assíncrona HTTP (/api/smart-import/jobs) protege auth/DEMO, isola usuários (403) e conclui em segundo plano', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('accounts:lookup')) {
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        const isUserB = bodyText.includes('token.user.b');
        return new Response(
          JSON.stringify({
            users: [
              {
                localId: isUserB ? 'uid_user_b' : 'uid_user_a',
                email: isUserB ? 'b@example.com' : 'a@example.com',
                displayName: isUserB ? 'Usuário B' : 'Usuário A',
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
      smartImportQueueRetryDelayMs: 10,
      apiRateLimitMax: 100,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const csvBase64 = Buffer.from(
        'Data;Descrição;Valor\n12/03/2026;FARMACIA SAO PAULO;-89,90\n',
        'utf8'
      ).toString('base64');

      // 1) Sem auth -> 401
      const unauth = await fetch(`${baseUrl}/api/smart-import/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ fileName: 'extrato.csv', mimeType: 'text/csv', base64Content: csvBase64 }],
        }),
      });
      expect(unauth.status).toBe(401);

      // 2) DEMO -> 403
      const demoBlocked = await fetch(`${baseUrl}/api/smart-import/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token.user.a',
          'X-Demo-Mode': 'true',
        },
        body: JSON.stringify({
          files: [{ fileName: 'extrato.csv', mimeType: 'text/csv', base64Content: csvBase64 }],
        }),
      });
      expect(demoBlocked.status).toBe(403);

      // 3) Usuário A enfileira -> 202
      const enqueueRes = await fetch(`${baseUrl}/api/smart-import/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token.user.a',
        },
        body: JSON.stringify({
          files: [{ fileName: 'extrato.csv', mimeType: 'text/csv', base64Content: csvBase64 }],
        }),
      });
      expect(enqueueRes.status).toBe(202);
      const enqueuedBody = (await enqueueRes.json()) as { job: SmartImportJobSnapshot };
      const jobId = enqueuedBody.job.jobId;
      expect(jobId).toMatch(/^job_/);

      // 4) Usuário B tenta consultar job do Usuário A -> 403
      const crossUserRes = await fetch(`${baseUrl}/api/smart-import/jobs/${jobId}`, {
        headers: { Authorization: 'Bearer token.user.b' },
      });
      expect(crossUserRes.status).toBe(403);

      // 5) Usuário A aguarda conclusão
      let finalSnap: SmartImportJobSnapshot | null = null;
      for (let i = 0; i < 20; i += 1) {
        const pollRes = await fetch(`${baseUrl}/api/smart-import/jobs/${jobId}`, {
          headers: { Authorization: 'Bearer token.user.a' },
        });
        expect(pollRes.status).toBe(200);
        const body = (await pollRes.json()) as { job: SmartImportJobSnapshot };
        if (body.job.status === 'concluido' || body.job.status === 'revisao') {
          finalSnap = body.job;
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }

      expect(finalSnap).not.toBeNull();
      expect(finalSnap!.processedFiles).toBe(1);
      expect(finalSnap!.result?.expenses).toHaveLength(1);
      expect(finalSnap!.result?.expenses[0].amount).toBe(89.9);
      expect(finalSnap!.result?.costSummary?.structuredCount).toBe(1);
      expect(finalSnap!.result?.costSummary?.aiCallsUsed).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('7. firestore.rules e firebase-blueprint.json estão sincronizados com todos os novos campos da Importação Inteligente 2.0', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

    const basketFields = [
      'externalTransactionId',
      'installmentCurrent',
      'installmentTotal',
      'linkedDocumentIds',
      'reconciliationAudit',
    ];
    for (const f of basketFields) {
      expect(rules).toContain(f);
      expect(blueprint.entities.BasketItem.properties[f]).toBeDefined();
    }

    const docFields = [
      'periodStart',
      'periodEnd',
      'statementBalance',
      'processingMethod',
      'aiCallsUsed',
      'estimatedCostBrl',
      'hasTotalDivergence',
      'errorMessage',
      'reprocessedCount',
    ];
    for (const f of docFields) {
      expect(rules).toContain(f);
      expect(blueprint.entities.ImportedDocument.properties[f]).toBeDefined();
    }

    expect(rules).toContain('function isValidReconciliationAudit');
  });
});
