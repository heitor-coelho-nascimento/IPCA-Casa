import { describe, expect, it, vi } from 'vitest';
import {
  deduplicateExpenses,
  detectCrossDocumentMatches,
  parseBrazilianBankStatementText,
  parseCsvToMatrix,
  parseOfxStatement,
  parseSpreadsheetMatrix,
} from '../src/services/smartImport/parsers';
import {
  detectDocumentTextKind,
  parseExtractedDocumentText,
} from '../src/services/smartImport/documentTextParsers';
import { buildSmartImportAreaCommitBundle } from '../src/services/smartImport/commitPipeline';
import { processSmartImportBatch } from '../server/smartImportService';
import {
  createConventionalOcrProvider,
  extractTextWithTesseractLocal,
  type ConventionalOcrProvider,
} from '../server/conventionalOcrService';
import type { LocalPdfTextExtractionResult } from '../server/pdfTextExtractor';
import { getDefaultGroupsForMode } from '../src/services/storage';
import type { ExtractedReceiptTransaction, FamilyProfile } from '../src/types';

const TEST_PROFILE: FamilyProfile = {
  id: 'prof_stmt_audit',
  name: 'Família Auditoria Extrato',
  membersCount: 3,
  referenceRegion: 'São Paulo',
  currency: 'BRL',
  profileMode: 'pessoal',
  isDemo: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const FAKE_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'utf8');
const FAKE_PDF_B64 = FAKE_PDF.toString('base64');

function formatBrMoney(value: number): string {
  const [intPart, decPart] = value.toFixed(2).split('.');
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${withDots},${decPart}`;
}

function makePdfProbe(
  text: string,
  pagesText: string[],
  hasSelectableText = true
): LocalPdfTextExtractionResult {
  return {
    text,
    pageCount: pagesText.length,
    pagesProcessed: pagesText.length,
    pagesText,
    charCount: text.length,
    hasSelectableText,
  };
}

describe('Auditoria Completa de Importação de Extratos Bancários (12 Cenários Reais)', () => {
  it('Cenário 1: Extrato simples de 1 página com 12 movimentações extrai todas as 12 (12/12)', async () => {
    const text = [
      'BANCO ITAU UNIBANCO S.A.',
      'EXTRATO DE CONTA CORRENTE',
      'Período: 01/03/2026 a 31/03/2026',
      'Saldo anterior em 01/03/2026: R$ 2.000,00',
      'Data        Descrição                              Valor (R$)',
      '02/03/2026  SALARIO EMPRESA TECH LTDA              +6.500,00',
      '03/03/2026  ALUGUEL IMOBILIARIA CENTRAL            -2.100,00',
      '04/03/2026  SUPERMERCADO ASSAI ATACADISTA          -485,30',
      '06/03/2026  DROGASIL FILIAL 112                    -94,20',
      '08/03/2026  POSTO SHELL AV PAULISTA                -220,00',
      '10/03/2026  ENEL DISTRIBUICAO SP                   -198,40',
      '12/03/2026  VIVO FIBRA INTERNET                    -129,90',
      '15/03/2026  IFOOD *PADARIA BELLA                   -62,50',
      '18/03/2026  UBER *TRIP                             -34,70',
      '22/03/2026  NETFLIX ENTRETENIMENTO                 -55,90',
      '25/03/2026  PIX RECEBIDO JOAO SILVA                +300,00',
      '28/03/2026  SACOLAO HORTIFRUTI VERDE               -119,10',
      'Saldo final em 31/03/2026: R$ 5.300,00',
    ].join('\n');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_1_pagina.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe(text, [text], true),
    });

    expect(batch.expenses.length).toBe(12);
    expect(batch.expenses.filter((e) => e.cashflowDirection === 'saida').length).toBe(10);
    expect(batch.inflows?.length).toBe(2);
    expect(batch.documents[0].statementValidation?.totalTransactionsIdentified).toBe(12);
    expect(batch.documents[0].statementValidation?.inflowsCount).toBe(2);
    expect(batch.documents[0].statementValidation?.outflowsCount).toBe(10);
    expect(batch.documents[0].statementValidation?.balanceCheckStatus).toBe('matched');
    expect(batch.documents[0].processingStatus).toBe('concluido');
    expect(batch.costSummary?.aiCallsUsed).toBe(0);
  });

  it('Cenário 2: Extrato multipágina de 3 páginas com cabeçalhos repetidos extrai todas as 36 movimentações (36/36)', async () => {
    const buildPage = (pageNum: number, startDay: number) => {
      const lines = [
        `[[PAGE:${pageNum}/3]]`,
        'BRADESCO S.A. - EXTRATO CONTA CORRENTE',
        'Agência: 0123  Conta: 45678-9  Período: 01/03/2026 a 31/03/2026',
        'Data        Histórico                               Valor        Saldo',
      ];
      if (pageNum === 1) {
        lines.push('01/03/2026  SALDO ANTERIOR                                       10.000,00');
      }
      for (let i = 0; i < 12; i++) {
        const day = String(Math.min(31, startDay + Math.floor(i / 2))).padStart(2, '0');
        const idx = (pageNum - 1) * 12 + i + 1;
        const amount = (25 + idx * 3.5).toFixed(2).replace('.', ',');
        lines.push(`${day}/03/2026  COMPRA CARTAO ESTABELECIMENTO ${idx}      -${amount}`);
      }
      lines.push(`Página ${pageNum} de 3 · Ouvidoria 0800 727 9933`);
      return lines.join('\n');
    };

    const pages = [buildPage(1, 2), buildPage(2, 12), buildPage(3, 22)];
    const fullText = pages.join('\n');

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_bradesco_3_paginas.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe(fullText, pages, true),
    });

    expect(batch.expenses.length).toBe(36);
    expect(batch.documents[0].pagesTotal).toBe(3);
    expect(batch.documents[0].pagesProcessed).toBe(3);
    expect(batch.documents[0].statementValidation?.totalTransactionsIdentified).toBe(36);
    expect(batch.documents[0].statementValidation?.ignoredLinesCount).toBeGreaterThanOrEqual(6);
    expect(batch.documents[0].establishmentOrInstitution).toBe('Bradesco');
  });

  it('Cenário 3: Extrato extenso com 125 movimentações extrai todas as 125 sem truncamento e gera lote de integração completo (125/125)', () => {
    const lines = [
      'BANCO INTER - EXTRATO CONTA DIGITAL',
      'Período: 01/03/2026 a 31/03/2026',
      'Saldo inicial: R$ 20.000,00',
    ];
    let totalOut = 0;
    let totalIn = 0;
    for (let i = 1; i <= 125; i++) {
      const day = String(((i - 1) % 28) + 1).padStart(2, '0');
      if (i % 25 === 0) {
        const val = 500 + i;
        totalIn += val;
        lines.push(`${day}/03/2026 PIX RECEBIDO CLIENTE ${i} +${formatBrMoney(val)}`);
      } else {
        const val = Number((15 + (i % 40) * 1.35).toFixed(2));
        totalOut += val;
        lines.push(`${day}/03/2026 COMPRA DEBITO SUPERMERCADO REDE ${i} -${formatBrMoney(val)}`);
      }
    }
    const closing = Number((20000 + totalIn - totalOut).toFixed(2));
    lines.push(`Saldo final em 31/03/2026: R$ ${formatBrMoney(closing)}`);

    const startedAt = Date.now();
    const parsed = parseBrazilianBankStatementText({
      text: lines.join('\n'),
      sourceDocId: 'doc_125',
      sourceFileName: 'extrato_inter_125.pdf',
      knownPagesTotal: 5,
      knownPagesProcessed: 5,
    });
    const elapsed = Date.now() - startedAt;

    expect(parsed.expenses.length).toBe(125);
    expect(elapsed).toBeLessThan(1500);
    expect(parsed.openingBalance).toBe(20000);
    expect(parsed.statementBalance).toBe(closing);
    expect(parsed.validation.balanceCheckStatus).toBe('matched');
    expect(parsed.validation.needsReview).toBe(false);

    const outflows = parsed.expenses.filter((e) => e.cashflowDirection === 'saida');
    const inflows = parsed.expenses.filter((e) => e.cashflowDirection === 'entrada');
    expect(outflows.length).toBe(120);
    expect(inflows.length).toBe(5);

    const commitBundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      existingItems: [],
      existingGroups: getDefaultGroupsForMode('pessoal'),
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
      documents: [
        {
          id: 'doc_125',
          fileName: 'extrato_inter_125.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 95000,
          fileHash: 'hash_125',
          documentType: 'extrato_pdf',
          status: 'processado',
          processingStatus: 'concluido',
          processingMethod: 'pdf_texto',
          extractedProductsCount: 0,
          extractedExpensesCount: 120,
          extractedSalariesCount: 5,
          warnings: [],
        },
      ],
      receipts: [],
      expenses: outflows,
      inflows: inflows.map((r) => ({
        id: r.id,
        sourceDocId: 'doc_125',
        sourceFileName: 'extrato_inter_125.pdf',
        date: r.date,
        description: r.description,
        amount: r.amount,
        institution: 'Inter',
        inflowKind: 'pix_recebido' as const,
        isInternalTransfer: false,
        confirmed: true,
        missingFields: [],
      })),
      recurrences: [],
      crossMatches: [],
    });

    expect(commitBundle.itemsToSave.length).toBe(120);
    expect(commitBundle.incomeRecordsToSave.length).toBe(5);
    expect(commitBundle.itemsToSave.every((it) => it.detailLevel === 'general_purchase')).toBe(true);
  });

  it('Cenário 4: PDF digitalizado (escaneado) de 3 páginas via OCR convencional local extrai todas as 15 movimentações (15/15)', async () => {
    const ocrTextsByPage = [
      [
        'SANTANDER - EXTRATO CONTA CORRENTE',
        '02/03/2026 MERCADO EXTRA -140,00',
        '04/03/2026 FARMACIA RAIA -55,90',
        '05/03/2026 PADARIA CENTRAL -28,40',
        '07/03/2026 POSTO IPIRANGA -190,00',
        '09/03/2026 UBER *TRIP -31,50',
      ].join('\n'),
      [
        'SANTANDER - EXTRATO CONTA CORRENTE',
        '11/03/2026 SUPERMERCADO CARREFOUR -312,80',
        '13/03/2026 ENEL ENERGIA -176,20',
        '15/03/2026 SALARIO EMPRESA ABC +5.200,00',
        '16/03/2026 CLARO TELECOM -119,90',
        '18/03/2026 IFOOD *RESTAURANTE -74,00',
      ].join('\n'),
      [
        'SANTANDER - EXTRATO CONTA CORRENTE',
        '20/03/2026 DROGARIA SAO PAULO -63,10',
        '22/03/2026 CINEMARK SHOPPING -86,00',
        '25/03/2026 ACOUGUE BOI BOM -134,50',
        '27/03/2026 PETZ PET SHOP -98,00',
        '29/03/2026 SABESP AGUA -88,40',
      ].join('\n'),
    ];

    const localOcrResult = await extractTextWithTesseractLocal({
      bytes: FAKE_PDF,
      mimeType: 'application/pdf',
      pdfImageExtractor: async () => ({
        images: [
          { pngBuffer: Buffer.from('img1'), pageNumber: 1, width: 1200, height: 1600 },
          { pngBuffer: Buffer.from('img2'), pageNumber: 2, width: 1200, height: 1600 },
          { pngBuffer: Buffer.from('img3'), pageNumber: 3, width: 1200, height: 1600 },
        ],
        pageCount: 3,
        pagesProcessed: 3,
        truncated: false,
      }),
      imageRecognizer: async (imgBuf) => {
        const idx = Number(imgBuf.toString('utf8').replace('img', '')) - 1;
        return { text: ocrTextsByPage[idx], confidence: 88 };
      },
    });

    expect(localOcrResult.pagesTotal).toBe(3);
    expect(localOcrResult.pagesProcessed).toBe(3);
    expect(localOcrResult.text).toContain('[[PAGE:1/3]]');
    expect(localOcrResult.text).toContain('[[PAGE:3/3]]');

    const provider = createConventionalOcrProvider({
      visionApiKey: '',
      tesseractRunner: async () => localOcrResult,
    });

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_escaneado_3_paginas.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe('', ['', '', ''], false),
      ocrProvider: provider,
    });

    expect(batch.expenses.length).toBe(15);
    expect(batch.expenses.filter((e) => e.cashflowDirection === 'saida').length).toBe(14);
    expect(batch.inflows?.length).toBe(1);
    expect(batch.documents[0].processingMethod).toBe('ocr_local');
    expect(batch.documents[0].pagesTotal).toBe(3);
    expect(batch.documents[0].pagesProcessed).toBe(3);
    expect(batch.costSummary?.aiCallsUsed).toBe(0);
    expect(batch.costSummary?.estimatedCostBrl).toBe(0);
  });

  it('Cenário 5: Formatos variados de datas e valores brasileiros são interpretados com 100% de precisão (10/10)', () => {
    const text = [
      'CAIXA ECONOMICA FEDERAL - EXTRATO DE CONTA',
      'Período: 01/04/2026 a 30/04/2026',
      '01/04 SUPERMERCADO DIA -R$ 189,90',
      '02/04/2026 14:35 FARMACIA PAGUE MENOS −64,50',
      '03-04-2026 POSTO BR PETROBRAS 210,00-',
      '04.04.2026 RESTAURANTE SABOR CASEIRO (48,90)',
      '2026-04-05 PADARIA PAO QUENTE 32,00 D',
      '06 ABR 2026 SALARIO EMPRESA LTDA 4.500,00 C',
      '07 de abril de 2026 PIX ENVIADO MARIA SOUZA -150,00',
      '08/04/26 UBER *TRIP R$ -27,80',
      '09/04/2026 ENEL ENERGIA 185,40 D',
      '10/04/2026 DEPOSITO EM DINHEIRO 1500,00 C',
    ].join('\n');

    const parsed = parseBrazilianBankStatementText({
      text,
      sourceDocId: 'doc_formats',
      sourceFileName: 'extrato_formatos.pdf',
    });

    expect(parsed.expenses.length).toBe(10);

    const byDesc = (substr: string) =>
      parsed.expenses.find((e) => e.description.toUpperCase().includes(substr.toUpperCase()));

    expect(byDesc('SUPERMERCADO DIA')).toMatchObject({ date: '2026-04-01', amount: 189.9, cashflowDirection: 'saida' });
    expect(byDesc('PAGUE MENOS')).toMatchObject({ date: '2026-04-02', amount: 64.5, cashflowDirection: 'saida' });
    expect(byDesc('POSTO BR')).toMatchObject({ date: '2026-04-03', amount: 210, cashflowDirection: 'saida' });
    expect(byDesc('SABOR CASEIRO')).toMatchObject({ date: '2026-04-04', amount: 48.9, cashflowDirection: 'saida' });
    expect(byDesc('PADARIA PAO')).toMatchObject({ date: '2026-04-05', amount: 32, cashflowDirection: 'saida' });
    expect(byDesc('SALARIO')).toMatchObject({ date: '2026-04-06', amount: 4500, cashflowDirection: 'entrada' });
    expect(byDesc('MARIA SOUZA')).toMatchObject({ date: '2026-04-07', amount: 150, cashflowDirection: 'saida' });
    expect(byDesc('UBER')).toMatchObject({ date: '2026-04-08', amount: 27.8, cashflowDirection: 'saida' });
    expect(byDesc('ENEL')).toMatchObject({ date: '2026-04-09', amount: 185.4, cashflowDirection: 'saida' });
    expect(byDesc('DEPOSITO')).toMatchObject({ date: '2026-04-10', amount: 1500, cashflowDirection: 'entrada' });
  });

  it('Cenário 6: Conferência matemática de saldo aprova extrato íntegro e bloqueia com revisão extrato com linha faltando', async () => {
    const validText = [
      'BANCO DO BRASIL - EXTRATO CONTA CORRENTE',
      'Saldo anterior: R$ 1.000,00',
      '05/03/2026 SALARIO +3.000,00',
      '10/03/2026 SUPERMERCADO -500,00',
      '15/03/2026 FARMACIA -100,00',
      'Saldo final: R$ 3.400,00',
    ].join('\n');

    const missingRowText = [
      'BANCO DO BRASIL - EXTRATO CONTA CORRENTE',
      'Saldo anterior: R$ 1.000,00',
      '05/03/2026 SALARIO +3.000,00',
      '10/03/2026 SUPERMERCADO -500,00',
      // linha de -100,00 ausente!
      'Saldo final: R$ 3.400,00',
    ].join('\n');

    const okBatch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_bb_ok.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe(validText, [validText], true),
    });
    expect(okBatch.documents[0].statementValidation?.balanceCheckStatus).toBe('matched');
    expect(okBatch.documents[0].processingStatus).toBe('concluido');

    const badBatch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_bb_divergente.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe(missingRowText, [missingRowText], true),
    });

    expect(badBatch.documents[0].statementValidation?.balanceCheckStatus).toBe('divergent');
    expect(Math.abs(badBatch.documents[0].statementValidation?.balanceDelta ?? 0)).toBeCloseTo(100, 2);
    expect(badBatch.documents[0].statementValidation?.needsReview).toBe(true);
    expect(badBatch.documents[0].processingStatus).toBe('revisao');
    expect(badBatch.documents[0].hasTotalDivergence).toBe(true);
  });

  it('Cenário 7: Espectro completo de tipos bancários + Cesta sem inventar produtos + conciliação sem duplicidade com NF', () => {
    const text = [
      'NUBANK - EXTRATO CONTA CORRENTE',
      '01/03/2026 SALARIO EMPRESA TECH +7.000,00',
      '02/03/2026 PIX ENVIADO PADARIA SONHO -38,50',
      '03/03/2026 PIX RECEBIDO CARLOS PEREIRA +250,00',
      '04/03/2026 COMPRA DEBITO SUPERMERCADO CARREFOUR -287,50',
      '05/03/2026 COMPRA CREDITO MAGAZINE LUIZA PARC 03/10 -149,90',
      '06/03/2026 PAGAMENTO FATURA CARTAO NUBANK -1.850,00',
      '07/03/2026 TRANSFERENCIA MESMA TITULARIDADE POUPANCA -500,00',
      '08/03/2026 PAGAMENTO BOLETO CONDOMINIO RESIDENCIAL -680,00',
      '09/03/2026 TARIFA PACOTE SERVICOS BANCARIOS -19,90',
      '10/03/2026 RENDIMENTO CDB DIARIO +42,30',
      '11/03/2026 SAQUE BANCO24HORAS -200,00',
      '12/03/2026 DEPOSITO EM CONTA +400,00',
      '13/03/2026 ESTORNO COMPRA LOJA ONLINE +89,90',
    ].join('\n');

    const parsed = parseBrazilianBankStatementText({
      text,
      sourceDocId: 'doc_tipos',
      sourceFileName: 'extrato_todos_tipos.pdf',
    });

    expect(parsed.expenses.length).toBe(13);

    const fatura = parsed.expenses.find((e) => e.description.includes('FATURA'));
    expect(fatura?.isCardBillPayment).toBe(true);
    expect(fatura?.included).toBe(false);

    const transf = parsed.expenses.find((e) => e.description.includes('MESMA TITULARIDADE'));
    expect(transf?.isInternalTransfer).toBe(true);
    expect(transf?.included).toBe(false);

    const parc = parsed.expenses.find((e) => e.description.includes('MAGAZINE'));
    expect(parc?.installmentCurrent).toBe(3);
    expect(parc?.installmentTotal).toBe(10);

    const estorno = parsed.expenses.find((e) => e.description.includes('ESTORNO'));
    expect(estorno?.movementSubtype).toBe('estorno');
    expect(estorno?.cashflowDirection).toBe('entrada');

    const carrefourStmt = parsed.expenses.find((e) => e.description.includes('CARREFOUR'))!;
    expect(carrefourStmt.amount).toBe(287.5);

    // Sem nota fiscal -> entra como Compra Geral Não Detalhada (sem inventar produtos)
    const basketOnlyBundle = buildSmartImportAreaCommitBundle({
      baseProfile: TEST_PROFILE,
      mode: 'pessoal',
      existingItems: [],
      existingGroups: getDefaultGroupsForMode('pessoal'),
      defaultGroupsForMode: getDefaultGroupsForMode('pessoal'),
      documents: [],
      receipts: [],
      expenses: [carrefourStmt],
      inflows: [],
      recurrences: [],
      crossMatches: [],
    });
    expect(basketOnlyBundle.itemsToSave.length).toBe(1);
    expect(basketOnlyBundle.itemsToSave[0].detailLevel).toBe('general_purchase');
    expect(basketOnlyBundle.itemsToSave[0].currentPrice).toBe(287.5);
    expect(basketOnlyBundle.itemsToSave[0].monthlySpend).toBe(287.5);

    // Com nota fiscal correspondente -> vincula sem duplicar gasto total
    const fakeReceipt: ExtractedReceiptTransaction = {
      id: 'rec_carrefour',
      sourceDocId: 'doc_nf_1',
      sourceFileName: 'nf_carrefour.xml',
      establishment: 'CARREFOUR COMERCIO LTDA',
      cnpj: '45.543.915/0001-81',
      purchaseDate: '2026-03-04',
      purchaseTime: '14:20',
      totalAmount: 287.5,
      itemsSumComputed: 287.5,
      discountTotal: null,
      feesTotal: null,
      paymentMethod: 'Cartão de débito',
      dominantCategory: 'Supermercado',
      categoryBreakdown: [{ category: 'Supermercado', amount: 287.5, itemsCount: 2 }],
      items: [
        {
          id: 'p1',
          name: 'Arroz 5 kg',
          brand: 'Tio João',
          unit: 'kg',
          quantity: 1,
          unitPrice: 28.9,
          lineTotal: 28.9,
          category: 'Supermercado',
          updatePriceHistory: true,
        },
        {
          id: 'p2',
          name: 'Carne Bovina',
          brand: '',
          unit: 'kg',
          quantity: 5,
          unitPrice: 51.72,
          lineTotal: 258.6,
          category: 'Supermercado',
          updatePriceHistory: true,
        },
      ],
      confidence: 'alta',
      missingFields: [],
      warnings: [],
      included: true,
      hasTotalDivergence: false,
    };

    const matches = detectCrossDocumentMatches([carrefourStmt], [fakeReceipt]);
    expect(matches.length).toBe(1);
    expect(matches[0].resolution).toBe('merge_enrich');
  });

  it('Cenário 8: Sobreposição entre 2 extratos deduplica apenas o período sobreposto e preserva 2 compras idênticas legítimas no mesmo dia', () => {
    const stmt1Text = [
      'NUBANK - EXTRATO JANEIRO',
      '10/01/2026 UBER *TRIP -18,90',
      '10/01/2026 UBER *TRIP -18,90', // 2ª viagem legítima no mesmo dia
      '25/01/2026 SUPERMERCADO EXTRA -210,00',
      '28/01/2026 DROGASIL -64,00',
    ].join('\n');

    const stmt2Text = [
      'NUBANK - EXTRATO JAN-FEV',
      '25/01/2026 SUPERMERCADO EXTRA -210,00', // sobreposto
      '28/01/2026 DROGASIL -64,00', // sobreposto
      '02/02/2026 POSTO SHELL -180,00',
    ].join('\n');

    const p1 = parseBrazilianBankStatementText({
      text: stmt1Text,
      sourceDocId: 'doc_jan',
      sourceFileName: 'extrato_jan.pdf',
    });
    const p2 = parseBrazilianBankStatementText({
      text: stmt2Text,
      sourceDocId: 'doc_fev',
      sourceFileName: 'extrato_jan_fev.pdf',
    });

    const dedup = deduplicateExpenses([...p1.expenses, ...p2.expenses], []);
    const uberItems = dedup.filter((e) => e.description.includes('UBER'));
    expect(uberItems.length).toBe(2);
    expect(uberItems.every((e) => e.included && !e.isPossibleDuplicate)).toBe(true);

    const includedCount = dedup.filter((e) => e.included).length;
    const duplicateCount = dedup.filter((e) => e.isPossibleDuplicate).length;
    expect(includedCount).toBe(5); // 2 Ubers + Extra + Drogasil + Shell
    expect(duplicateCount).toBe(2); // Extra + Drogasil duplicados no 2º extrato
  });

  it('Cenário 9: Transações quebradas em múltiplas linhas, quebra de página e CSV bancário com 6 linhas de cabeçalho antes da tabela', async () => {
    const multilinePageBreakText = [
      '[[PAGE:1/2]]',
      'NUBANK - EXTRATO DA CONTA',
      '05 MAR 2026  Total de saídas -245,00',
      'Transferência enviada pelo Pix',
      'SUPERMERCADO BOM PRECO LTDA - CNPJ 12.345.678/0001-99',
      '-180,00',
      'Compra no débito',
      'FARMACIA DROGA RAIA',
      '-65,00',
      '06 MAR 2026',
      'Pagamento de boleto',
      '[[PAGE:2/2]]',
      'NUBANK - EXTRATO DA CONTA',
      'ENEL DISTRIBUICAO SAO PAULO',
      '-215,40',
      'Transferência recebida pelo Pix',
      'EMPRESA CLIENTE LTDA',
      '+1.200,00',
    ].join('\n');

    const parsedMulti = parseBrazilianBankStatementText({
      text: multilinePageBreakText,
      sourceDocId: 'doc_multi',
      sourceFileName: 'extrato_nubank_multilinha.pdf',
      knownPagesTotal: 2,
      knownPagesProcessed: 2,
    });

    expect(parsedMulti.expenses.length).toBe(4);
    expect(parsedMulti.expenses.map((e) => e.amount)).toEqual([180, 65, 215.4, 1200]);

    // CSV bancário real com 6 linhas de metadados antes do cabeçalho + linhas de saldo na tabela
    const bankCsv = [
      'Banco Inter S.A.',
      'Extrato Conta Corrente',
      'Titular: Maria Silva',
      'Agência: 0001 / Conta: 123456-7',
      'Período: 01/03/2026 a 31/03/2026',
      'Saldo anterior: 1500,00',
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '02/03/2026;Saldo anterior;Saldo inicial;;1.500,00',
      '03/03/2026;Pix enviado;SUPERMERCADO ASSAI;-220,50;1.279,50',
      '05/03/2026;Compra débito;DROGASIL FILIAL 10;-79,50;1.200,00',
      '10/03/2026;Crédito salário;EMPRESA TECH LTDA;4.000,00;5.200,00',
      '15/03/2026;Débito automático;ENEL SP;-185,00;5.015,00',
      '20/03/2026;Compra débito;POSTO SHELL;-215,00;4.800,00',
      '31/03/2026;Saldo final;Saldo do período;;4.800,00',
    ].join('\n');

    const matrix = parseCsvToMatrix(bankCsv);
    const csvParsed = parseSpreadsheetMatrix({
      rows: matrix,
      fileFormat: 'csv',
      sourceDocId: 'doc_csv',
      sourceFileName: 'extrato_inter.csv',
      hint: 'despesas',
    });
    expect(csvParsed.expenses.length).toBe(5);
    expect(csvParsed.openingBalance).toBe(1500);
    expect(csvParsed.statementBalance).toBe(4800);
    expect(csvParsed.validation?.balanceCheckStatus).toBe('matched');

    // Também valida o fluxo completo em processSmartImportBatch (onde matrix[0].length === 1 antes quebrava)
    const csvBatch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_inter.csv',
          mimeType: 'text/csv',
          base64Content: Buffer.from(bankCsv, 'utf8').toString('base64'),
          hint: 'despesas',
        },
      ],
    });
    expect(csvBatch.expenses.length).toBe(5);
    expect(csvBatch.inflows?.length).toBe(1);
    expect(csvBatch.documents[0].documentType).toBe('extrato_csv');
    expect(csvBatch.documents[0].statementValidation?.balanceCheckStatus).toBe('matched');
  });

  it('Cenário 10: Documento multipágina parcialmente ilegível ou corrompido alerta revisão e nunca inventa dados nem marca concluído', async () => {
    const partialOcr = await extractTextWithTesseractLocal({
      bytes: FAKE_PDF,
      mimeType: 'application/pdf',
      pdfImageExtractor: async () => ({
        images: [
          { pngBuffer: Buffer.from('p1'), pageNumber: 1, width: 1200, height: 1600 },
          { pngBuffer: Buffer.from('p2'), pageNumber: 2, width: 1200, height: 1600 },
          { pngBuffer: Buffer.from('p3'), pageNumber: 3, width: 1200, height: 1600 },
        ],
        pageCount: 3,
        pagesProcessed: 3,
        truncated: false,
      }),
      imageRecognizer: async (buf) => {
        const key = buf.toString('utf8');
        if (key === 'p2') {
          throw new Error('Imagem corrompida na página 2');
        }
        if (key === 'p1') {
          return {
            text: 'BANCO ITAU EXTRATO CONTA CORRENTE\n05/03/2026 SUPERMERCADO EXTRA -150,00',
            confidence: 80,
          };
        }
        return {
          text: 'BANCO ITAU EXTRATO CONTA CORRENTE\n25/03/2026 FARMACIA RAIA -50,00',
          confidence: 82,
        };
      },
    });

    expect(partialOcr.failedPages).toEqual([2]);
    expect(partialOcr.pagesTotal).toBe(3);

    const provider: ConventionalOcrProvider = {
      extractText: vi.fn(async () => ({
        ...partialOcr,
        engine: 'tesseract_local' as const,
        processingMethod: 'ocr_local' as const,
        estimatedCostBrl: 0,
        warnings: ['Falha na leitura da página 2'],
      })),
    };

    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'extrato_corrompido_3p.pdf',
          mimeType: 'application/pdf',
          base64Content: FAKE_PDF_B64,
          hint: 'despesas',
        },
      ],
      pdfTextExtractor: async () => makePdfProbe('', ['', '', ''], false),
      ocrProvider: provider,
    });

    expect(batch.expenses.length).toBe(2); // somente as 2 páginas legíveis, nada inventado
    expect(batch.documents[0].processingStatus).toBe('revisao');
    expect(batch.documents[0].statementValidation?.needsReview).toBe(true);
    expect(
      batch.documents[0].statementValidation?.issues.some((i) => i.includes('página'))
    ).toBe(true);
  });

  it('Cenário 11 (Regressão Bug Original): Extrato do mês inteiro com PIX ENVIADO e CNPJ nunca cai no parser de comprovante único', () => {
    const fullMonthStatementWithPixAndCnpj = [
      'NUBANK PAGAMENTOS S.A. - CNPJ 18.236.120/0001-58',
      'EXTRATO CONTA CORRENTE - MARÇO/2026',
      'Saldo anterior: R$ 3.000,00',
      '02/03/2026 PIX ENVIADO SUPERMERCADO ASSAI CNPJ 06.057.223/0001-71 -320,40',
      '04/03/2026 PIX ENVIADO PADARIA REAL -42,00',
      '06/03/2026 PAGAMENTO REALIZADO ENEL SP -189,60',
      '08/03/2026 TRANSFERENCIA REALIZADA JOAO PEDRO -250,00',
      '10/03/2026 COMPRA DEBITO DROGASIL -78,50',
      '12/03/2026 PIX ENVIADO POSTO IPIRANGA -210,00',
      '15/03/2026 PIX RECEBIDO SALARIO EMPRESA LTDA +5.500,00',
      '18/03/2026 COMPRA DEBITO CARREFOUR -415,00',
      '22/03/2026 PAGAMENTO BOLETO INTERNET FIBRA -119,90',
      '27/03/2026 PIX ENVIADO RESTAURANTE SABOR -84,60',
      'Saldo final: R$ 6.790,00',
    ].join('\n');

    expect(detectDocumentTextKind(fullMonthStatementWithPixAndCnpj)).toBe('extrato');

    const parsed = parseExtractedDocumentText({
      text: fullMonthStatementWithPixAndCnpj,
      sourceDocId: 'doc_regression_1tx',
      sourceFileName: 'extrato_mes_inteiro_pix_cnpj.pdf',
      hint: 'auto',
    });

    expect(parsed.detectedCategory).toBe('extrato');
    expect(parsed.expenses.length).toBe(10); // NUNCA 1!
    expect(parsed.statementValidation?.balanceCheckStatus).toBe('matched');
  });

  it('Cenário 12 (OFX): Extrato OFX real preserva todas as movimentações e gera validação estruturada', () => {
    const ofx = `
OFXHEADER:100
<OFX>
  <BANKMSGSRSV1>
    <STMTTRNRS>
      <STMTRS>
        <BANKACCTFROM><ORG>Banco Modelo</ORG></BANKACCTFROM>
        <BANKTRANLIST>
          <STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20260301</DTPOSTED><TRNAMT>5000.00</TRNAMT><FITID>TX001</FITID><MEMO>SALARIO MENSAL</MEMO></STMTTRN>
          <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260303</DTPOSTED><TRNAMT>-450.25</TRNAMT><FITID>TX002</FITID><MEMO>SUPERMERCADO EXTRA</MEMO></STMTTRN>
          <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260307</DTPOSTED><TRNAMT>-120.00</TRNAMT><FITID>TX003</FITID><MEMO>FARMACIA DROGASIL</MEMO></STMTTRN>
          <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260312</DTPOSTED><TRNAMT>-180.50</TRNAMT><FITID>TX004</FITID><MEMO>POSTO SHELL</MEMO></STMTTRN>
          <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260318</DTPOSTED><TRNAMT>-180.50</TRNAMT><FITID>TX005</FITID><MEMO>POSTO SHELL</MEMO></STMTTRN>
        </BANKTRANLIST>
        <LEDGERBAL><BALAMT>4068.75</BALAMT></LEDGERBAL>
      </STMTRS>
    </STMTTRNRS>
  </BANKMSGSRSV1>
</OFX>
    `.trim();

    const parsed = parseOfxStatement({
      ofxText: ofx,
      sourceDocId: 'doc_ofx',
      sourceFileName: 'extrato.ofx',
    });
    expect(parsed.expenses.length).toBe(5);
    expect(parsed.statementBalance).toBe(4068.75);
    expect(parsed.validation.totalTransactionsIdentified).toBe(5);
    expect(parsed.validation.inflowsCount).toBe(1);
    expect(parsed.validation.outflowsCount).toBe(4);
  });
});
