import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXPENSE_CATEGORY_RULE_TABLE,
  evaluateExpenseCategoryRules,
  matchBrandInProductText,
} from '../src/services/rulesCatalog';
import {
  detectDocumentTextKind,
  parseBrazilianFiscalReceiptText,
  parseBrazilianPayslipText,
  parseExtractedDocumentText,
} from '../src/services/smartImport/documentTextParsers';
import {
  type ConventionalOcrProvider,
  createConventionalOcrProvider,
  extractTextWithTesseractLocal,
  resetVisionMonthlyUsageCounter,
} from '../server/conventionalOcrService';
import {
  processSmartImportBatch,
  suggestCategoriesByRules,
} from '../server/smartImportService';
import { standardizeProductsHybrid } from '../server/productStandardizerService';
import type { LocalPdfTextExtractionResult } from '../server/pdfTextExtractor';

function walkCodeFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkCodeFiles(full));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Auditoria Arquitetural 100% Code-First (Zero IA Generativa / Zero LLMs)', () => {
  beforeEach(() => {
    resetVisionMonthlyUsageCounter();
  });

  it('1. Auditoria estática do repositório confirma 0 dependências ou chamadas de IA generativa/LLMs', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };

    const forbiddenPkgs = [
      '@google/genai',
      '@google/generative-ai',
      'openai',
      '@anthropic-ai/sdk',
      'langchain',
      '@langchain/core',
      '@ai-sdk/openai',
      '@ai-sdk/google',
    ];
    for (const dep of forbiddenPkgs) {
      expect(allDeps[dep]).toBeUndefined();
    }
    expect(allDeps['tesseract.js']).toBeDefined();

    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
    expect(envExample).not.toContain('GEMINI_API_KEY');
    expect(envExample).toContain('GOOGLE_CLOUD_VISION_API_KEY');

    const sourceFiles = [
      ...walkCodeFiles(path.resolve('src')),
      ...walkCodeFiles(path.resolve('server')),
      path.resolve('server.ts'),
    ];

    const forbiddenPatterns = [
      /@google\/genai/,
      /GoogleGenAI/,
      /GEMINI_API_KEY/,
      /gemini-helium/,
      /gemini-2\./,
      /openai\.com\/v1/,
      /anthropic\.com\/v1/,
      /ai\.interactions\.create/,
    ];

    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(pattern.test(content), `Referência proibida ${pattern} encontrada em ${file}`).toBe(
          false
        );
      }
    }
  });

  it('2. Catálogo modular de regras classifica despesas brasileiras e extrai marcas sem inventar nada', () => {
    expect(EXPENSE_CATEGORY_RULE_TABLE.length).toBeGreaterThanOrEqual(8);

    expect(evaluateExpenseCategoryRules({ description: 'ASSAI ATACADISTA LJ 42' }).category).toBe(
      'Supermercado'
    );
    expect(evaluateExpenseCategoryRules({ description: 'DROGASIL FILIAL 112' }).category).toBe(
      'Saúde'
    );
    expect(evaluateExpenseCategoryRules({ description: 'IFOOD *BURGER KING' }).category).toBe(
      'Alimentação'
    );
    expect(evaluateExpenseCategoryRules({ description: 'POSTO IPIRANGA KM 12' }).category).toBe(
      'Transporte'
    );
    expect(evaluateExpenseCategoryRules({ description: 'ENEL DISTRIBUICAO SP' }).category).toBe(
      'Moradia'
    );
    expect(evaluateExpenseCategoryRules({ description: 'SPOTIFY BRASIL' }).category).toBe('Lazer');

    // Descrição genérica nunca inventa categoria
    const unknown = evaluateExpenseCategoryRules({ description: 'PIX ENVIADO MARIA 8842' });
    expect(unknown.matched).toBe(false);
    expect(unknown.category).toBe('Outros gastos');
    expect(unknown.confidence).toBe('baixa');

    // Marcas conhecidas extraídas deterministicamente; ausente -> string vazia
    expect(matchBrandInProductText('ARROZ T1 CAMIL 5KG')).toBe('Camil');
    expect(matchBrandInProductText('CAFE TORRADO PILAO 500G')).toBe('Pilão');
    expect(matchBrandInProductText('LEITE INTEGRAL ITALAC 1L')).toBe('Italac');
    expect(matchBrandInProductText('PAO FRANCES KG')).toBe('');
  });

  it('3. Parser determinístico de notas fiscais (NFC-e / SAT / DANFE) extrai itens, CNPJ, chave, descontos e sinaliza divergências sem fabricar valores', () => {
    const nfceText = [
      'SUPERMERCADO ECONOMIA REAL LTDA',
      'CNPJ: 33.444.555/0001-22',
      'DANFE NFC-e - Documento Auxiliar da Nota Fiscal de Consumidor Eletronica',
      'EMISSAO: 15/04/2026 17:42',
      '001 7891000100103 ARROZ T1 CAMIL 5KG',
      '1 UN X 28,90 28,90',
      '002 7891000200204 LEITE UHT INT ITALAC 1L',
      '3 UN X 5,50 16,50',
      '003 CAFE PILAO 500G 2 UN X 19,80 39,60',
      'DESCONTO R$ 5,00',
      'VALOR A PAGAR R$ 80,00',
      'FORMA DE PAGAMENTO: CARTAO DE DEBITO',
      'CHAVE DE ACESSO: 35260433444555000122650010000043211000043210',
    ].join('\n');

    expect(detectDocumentTextKind(nfceText)).toBe('nota_fiscal');
    const parsed = parseBrazilianFiscalReceiptText({
      text: nfceText,
      sourceDocId: 'doc_nfce_det',
      sourceFileName: 'cupom_supermercado.jpg',
    });

    expect(parsed.matched).toBe(true);
    expect(parsed.establishment).toContain('SUPERMERCADO ECONOMIA REAL');
    expect(parsed.cnpj).toBe('33444555000122');
    expect(parsed.accessKey).toBe('35260433444555000122650010000043211000043210');
    expect(parsed.purchaseDate).toBe('2026-04-15');
    expect(parsed.purchaseTime).toBe('17:42');
    expect(parsed.discountTotal).toBe(5);
    expect(parsed.documentTotal).toBe(80);
    expect(parsed.paymentMethod).toBe('Cartão de Débito');
    expect(parsed.products).toHaveLength(3);
    expect(parsed.products[0].brand).toBe('Camil');
    expect(parsed.products[0].unitPrice).toBe(28.9);
    expect(parsed.products[1].quantity).toBe(3);
    expect(parsed.products[1].unitPrice).toBe(5.5);
    expect(parsed.products[1].lineTotal).toBe(16.5);
    expect(parsed.products[2].brand).toBe('Pilão');
    expect(parsed.products[2].lineTotal).toBe(39.6);

    // Texto borrado sem valores -> não inventa produtos nem total
    const illegible = parseExtractedDocumentText({
      text: 'imagem ilegivel sem numeros',
      sourceDocId: 'doc_borrado',
      sourceFileName: 'borrado.jpg',
    });
    expect(illegible.detectedCategory).toBe('desconhecido');
    expect(illegible.products).toHaveLength(0);
    expect(illegible.expenses).toHaveLength(0);
    expect(illegible.documentTotal).toBeNull();
  });

  it('4. Parser determinístico de contracheque/holerite separa salário bruto, líquido e competência', () => {
    const payslipText = [
      'EMPREGADOR: INDUSTRIA BRASIL S/A',
      'RECIBO DE PAGAMENTO DE SALARIO - HOLERITE',
      'COMPETENCIA: 03/2026',
      'SALARIO BASE: R$ 6.800,00',
      'TOTAL DE PROVENTOS: R$ 7.450,00',
      'INSS: R$ 820,00',
      'IRRF: R$ 410,00',
      'TOTAL LIQUIDO A RECEBER: R$ 6.220,00',
    ].join('\n');

    expect(detectDocumentTextKind(payslipText)).toBe('contracheque');
    const parsed = parseBrazilianPayslipText({
      text: payslipText,
      sourceDocId: 'doc_holerite',
      sourceFileName: 'holerite_mar_2026.pdf',
    });

    expect(parsed.matched).toBe(true);
    expect(parsed.grossAmount).toBe(7450);
    expect(parsed.netAmount).toBe(6220);
    expect(parsed.referenceDate).toBe('2026-03-01');
    expect(parsed.salaries).toHaveLength(1);
    expect(parsed.salaries[0].salaryKind).toBe('liquido');
    expect(parsed.salaries[0].amount).toBe(6220);
  });

  it('5. OCR convencional: Tesseract local grátis por padrão, Google Cloud Vision opcional com trava mensal e fallback automático', async () => {
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const localOcrSpy = vi.fn(async () => ({
      text: 'MERCADO LOCAL\n001 ARROZ 5KG 1 UN X 25,00 25,00\nVALOR A PAGAR R$ 25,00',
      confidence: 88,
    }));

    // 5A) Padrão sem chave Vision -> usa Tesseract local grátis (R$ 0)
    const defaultProvider = createConventionalOcrProvider({
      visionApiKey: '',
      tesseractRunner: localOcrSpy,
    });
    const localRes = await defaultProvider.extractText({
      bytes: fakeJpg,
      mimeType: 'image/jpeg',
      fileName: 'cupom.jpg',
    });
    expect(localOcrSpy).toHaveBeenCalledTimes(1);
    expect(localRes.engine).toBe('tesseract_local');
    expect(localRes.processingMethod).toBe('ocr_local');
    expect(localRes.estimatedCostBrl).toBe(0);

    // 5B) Google Cloud Vision opcional configurado -> usa endpoint oficial Vision e respeita teto mensal
    const visionFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toContain('https://vision.googleapis.com/v1/images:annotate');
      return new Response(
        JSON.stringify({
          responses: [
            {
              fullTextAnnotation: {
                text: 'SUPERMERCADO VISION\n001 FEIJAO 1KG 1 UN X 9,50 9,50\nVALOR A PAGAR R$ 9,50',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const visionProvider = createConventionalOcrProvider({
      visionApiKey: 'test-vision-key',
      visionMonthlyLimit: 1,
      fetchImpl: visionFetch,
      tesseractRunner: localOcrSpy,
    });

    const firstVision = await visionProvider.extractText({
      bytes: fakeJpg,
      mimeType: 'image/jpeg',
      fileName: 'nota1.jpg',
    });
    expect(firstVision.engine).toBe('google_cloud_vision');
    expect(firstVision.processingMethod).toBe('ocr_vision');
    expect(firstVision.estimatedCostBrl).toBe(0); // Dentro da cota gratuita de 1.000 págs/mês

    // 2ª página excede o teto configurado (1) -> cai automaticamente para Tesseract local grátis!
    localOcrSpy.mockClear();
    const secondFallback = await visionProvider.extractText({
      bytes: fakeJpg,
      mimeType: 'image/jpeg',
      fileName: 'nota2.jpg',
    });
    expect(localOcrSpy).toHaveBeenCalledTimes(1);
    expect(secondFallback.engine).toBe('tesseract_local');
    expect(secondFallback.processingMethod).toBe('ocr_local');
    expect(secondFallback.warnings.some((w) => w.includes('Limite mensal'))).toBe(true);

    // 5C) Falha HTTP do Vision -> fallback automático para Tesseract local em imagens
    resetVisionMonthlyUsageCounter();
    localOcrSpy.mockClear();
    const failingVisionFetch: typeof fetch = async () =>
      new Response('Service Unavailable', { status: 503 });
    const resilientProvider = createConventionalOcrProvider({
      visionApiKey: 'test-vision-key',
      visionMonthlyLimit: 100,
      fetchImpl: failingVisionFetch,
      tesseractRunner: localOcrSpy,
    });
    const recovered = await resilientProvider.extractText({
      bytes: fakeJpg,
      mimeType: 'image/jpeg',
      fileName: 'nota_fallback.jpg',
    });
    expect(localOcrSpy).toHaveBeenCalledTimes(1);
    expect(recovered.engine).toBe('tesseract_local');
    expect(recovered.processingMethod).toBe('ocr_local');
  });

  it('6. Pipeline completo (PDF nativo DANFE + PDF nativo holerite + imagem OCR + classificação por regras) executa com aiCallsUsed = 0', async () => {
    const fakePdf1 = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Info (DANFE) >>\nendobj\n%%EOF');
    const fakePdf2 = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Info (HOLERITE) >>\nendobj\n%%EOF');
    const fakeImg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    const pdfExtractor = async (bytes: Buffer | Uint8Array): Promise<LocalPdfTextExtractionResult> => {
      const raw = Buffer.from(bytes).toString('utf8');
      if (raw.includes('DANFE')) {
        const txt = [
          'ATACADAO SUPERMERCADO S/A',
          'CNPJ: 75.315.333/0001-09',
          'DANFE NFC-e',
          'DATA: 10/04/2026 11:20',
          '001 ARROZ T1 CAMIL 5KG 2 UN X 27,50 55,00',
          'VALOR A PAGAR R$ 55,00',
        ].join('\n');
        return { text: txt, pageCount: 1, charCount: txt.length, hasSelectableText: true };
      }
      const hol = [
        'EMPREGADOR: EMPRESA MODELO LTDA',
        'HOLERITE - DEMONSTRATIVO DE PAGAMENTO',
        'COMPETENCIA: 04/2026',
        'TOTAL PROVENTOS: R$ 5.000,00',
        'SALARIO LIQUIDO: R$ 4.320,00',
      ].join('\n');
      return { text: hol, pageCount: 1, charCount: hol.length, hasSelectableText: true };
    };

    const ocrSpy = vi.fn<ConventionalOcrProvider['extractText']>(async () => ({
      text: [
        'FARMACIA DROGASIL',
        'CUPOM FISCAL ELETRONICO',
        'DATA: 12/04/2026',
        '001 DIPIRONA 500MG 1 UN X 12,90 12,90',
        'VALOR A PAGAR R$ 12,90',
      ].join('\n'),
      confidence: 91,
      engine: 'tesseract_local',
      processingMethod: 'ocr_local',
      estimatedCostBrl: 0,
      warnings: [],
    }));

    const batch = await processSmartImportBatch({
      files: [
        { fileName: 'danfe_atacadao.pdf', mimeType: 'application/pdf', base64Content: fakePdf1.toString('base64') },
        { fileName: 'holerite_abril.pdf', mimeType: 'application/pdf', base64Content: fakePdf2.toString('base64') },
        { fileName: 'cupom_farmacia.jpg', mimeType: 'image/jpeg', base64Content: fakeImg.toString('base64') },
      ],
      pdfTextExtractor: pdfExtractor,
      ocrProvider: { extractText: ocrSpy },
    });

    // Os 2 PDFs nativos (DANFE + Holerite) são lidos a R$ 0 sem acionar OCR; somente a imagem usa OCR local!
    expect(ocrSpy).toHaveBeenCalledTimes(1);
    expect(batch.documents[0].processingMethod).toBe('pdf_texto');
    expect(batch.documents[1].processingMethod).toBe('pdf_texto');
    expect(batch.documents[2].processingMethod).toBe('ocr_local');
    expect(batch.products).toHaveLength(2);
    expect(batch.salaries).toHaveLength(1);
    expect(batch.salaries[0].amount).toBe(4320);
    expect(batch.costSummary?.pdfTextCount).toBe(2);
    expect(batch.costSummary?.ocrLocalCount).toBe(1);
    expect(batch.costSummary?.ocrAiCount).toBe(0);
    expect(batch.costSummary?.aiCallsUsed).toBe(0);
    expect(batch.costSummary?.estimatedCostBrl).toBe(0);

    // Classificação por regras + BrasilAPI CNPJ sem IA
    const ruleSuggestions = await suggestCategoriesByRules({
      expenses: [
        { id: 'e1', description: 'ENEL ENERGIA ELETRICA', amount: 240 },
        { id: 'e2', description: 'PIX FULANO DE TAL', amount: 90 },
      ],
    });
    expect(ruleSuggestions.find((s) => s.id === 'e1')?.category).toBe('Moradia');
    expect(ruleSuggestions.find((s) => s.id === 'e2')?.category).toBe('Outros gastos');
    expect(ruleSuggestions.find((s) => s.id === 'e2')?.confidence).toBe('baixa');

    // Padronização Jaccard determinística não mistura marcas ou embalagens diferentes
    const std = await standardizeProductsHybrid({
      items: [
        { id: 'p1', rawName: 'MOLHO TOMATE TRADICIONAL 340G', packageSize: 340, packageUnit: 'g' },
        { id: 'p2', rawName: 'MOLHO TOMATE TRADICIONAL 500G', packageSize: 500, packageUnit: 'g' },
      ],
      userStandardizations: [
        {
          id: 'std_1',
          rawPattern: 'molho tomate tradicional caseiro 340g',
          rawSample: 'MOLHO TOMATE TRADICIONAL CASEIRO 340G',
          standardizedName: 'Molho de Tomate Tradicional 340 g',
          canonicalProductKey: 'molho_tomate_tradicional_340g',
          canonicalProductLabel: 'Molho de Tomate Tradicional',
          brand: '',
          productVariant: 'Tradicional',
          packageSize: 340,
          packageUnit: 'g',
          productCategory: 'Mercearia',
          establishmentDivision: 'supermercado_alimentacao',
          source: 'user_alias',
          confirmedByUser: true,
          createdAt: '2026-04-01T00:00:00.000Z',
          updatedAt: '2026-04-01T00:00:00.000Z',
        },
      ],
    });
    expect(std.aiCallsUsed).toBe(0);
    expect(std.outputs[1].standardizedName).not.toBe('Molho de Tomate Tradicional 340 g');
  });

  it('7. firestore.rules e firebase-blueprint.json aceitam ocr_local e ocr_vision mantendo isolamento por dono', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

    expect(rules).toContain("'ocr_local'");
    expect(rules).toContain("'ocr_vision'");
    expect(blueprint.entities.ImportedDocument.properties.processingMethod.enum).toContain(
      'ocr_local'
    );
    expect(blueprint.entities.ImportedDocument.properties.processingMethod.enum).toContain(
      'ocr_vision'
    );
  });

  it('8. Todos os imports relativos do backend (api/index.ts, server.ts, server/* e módulos compartilhados) usam extensão .js/.json explícita para Node ESM/Vercel', () => {
    const serverFiles = [
      'api/index.ts',
      'server.ts',
      ...fs
        .readdirSync(path.resolve('server'))
        .filter((name) => name.endsWith('.ts'))
        .map((name) => `server/${name}`),
      'src/services/smartImport/parsers.ts',
      'src/services/smartImport/documentTextParsers.ts',
      'src/services/rulesCatalog.ts',
      'src/services/basketCatalog.ts',
      'src/utils/csvImport.ts',
      'src/config/billing.ts',
      'src/config/routing.ts',
    ];

    const missingExtension: string[] = [];
    const relativeImportRegex = /from\s+['"](\.\.?\/[^'"]+)['"]/g;

    for (const relPath of serverFiles) {
      const content = fs.readFileSync(path.resolve(relPath), 'utf8');
      let match: RegExpExecArray | null;
      while ((match = relativeImportRegex.exec(content)) !== null) {
        const spec = match[1];
        if (!spec.endsWith('.js') && !spec.endsWith('.json')) {
          missingExtension.push(`${relPath}: ${spec}`);
        }
      }
    }

    expect(missingExtension).toEqual([]);
  });

  it('9. PDF escaneado é lido localmente (R$ 0) via extração de imagens embutidas + OCR, e PDFs Nubank/PIX são interpretados sem falso aviso de escaneado', async () => {
    const fakePdfBytes = Buffer.from('%PDF-1.4\n%fake scanned pdf\n%%EOF', 'utf8');
    const fakePngPage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // 9A) PDF escaneado com imagem embutida -> extrai PNG e roda OCR local gratuito (sem GOOGLE_CLOUD_VISION_API_KEY)
    const localPdfOcr = await extractTextWithTesseractLocal({
      bytes: fakePdfBytes,
      mimeType: 'application/pdf',
      pdfImageExtractor: async () => ({
        pageCount: 1,
        images: [{ pageNumber: 1, width: 1200, height: 1800, pngBuffer: fakePngPage }],
      }),
      imageRecognizer: async () => ({
        text: [
          'SUPERMERCADO MODELO LTDA',
          'CNPJ: 12.345.678/0001-90',
          'CUPOM FISCAL ELETRONICO NFC-E',
          '001 ARROZ CAMIL 5KG 1 UN X 28,90 28,90',
          'VALOR A PAGAR R$ 28,90',
        ].join('\n'),
        confidence: 91,
      }),
    });

    expect(localPdfOcr.text).toContain('ARROZ CAMIL');
    expect(localPdfOcr.confidence).toBe(91);

    // 9B) PDF sem imagem legível -> mensagem clara ao usuário sem expor variável de ambiente interna
    await expect(
      extractTextWithTesseractLocal({
        bytes: fakePdfBytes,
        mimeType: 'application/pdf',
        pdfImageExtractor: async () => ({ pageCount: 1, images: [] }),
      })
    ).rejects.toThrow(/Não foi possível ler texto neste PDF/i);

    // 9C) Extrato PDF formato Nubank/Inter/Bradesco (mês abreviado, cabeçalho de data, R$ -valor e sinal à direita)
    const nubankText = [
      'NUBANK - EXTRATO DE CONTA',
      'Periodo: 01/04/2026 a 30/04/2026',
      '02 ABR 2026',
      'Compra no debito - SUPERMERCADO ASSAI R$ -142,50',
      'DROGARIA RAIA 89,90-',
      '05 ABR 2026 PIX RECEBIDO SALARIO EMPRESA +4.500,00',
    ].join('\n');
    const parsedNubank = parseExtractedDocumentText({
      text: nubankText,
      sourceDocId: 'doc_nubank',
      sourceFileName: 'extrato_nubank.pdf',
    });
    expect(parsedNubank.detectedCategory).toBe('extrato');
    expect(parsedNubank.expenses.length).toBeGreaterThanOrEqual(3);
    expect(parsedNubank.expenses[0].date).toBe('2026-04-02');
    expect(parsedNubank.expenses[0].amount).toBe(142.5);
    expect(parsedNubank.expenses[0].movementType).toBe('debito');
    expect(parsedNubank.expenses[1].amount).toBe(89.9);
    expect(parsedNubank.expenses[1].movementType).toBe('debito');

    // 9D) Comprovante único de PIX em PDF
    const pixVoucherText = [
      'COMPROVANTE DE TRANSFERENCIA PIX',
      'Data: 12/04/2026 14:35:00',
      'Valor: R$ 165,40',
      'Para: SUPERMERCADO EXTRA LTDA',
      'CNPJ: 47.508.411/0001-56',
    ].join('\n');
    const parsedPix = parseExtractedDocumentText({
      text: pixVoucherText,
      sourceDocId: 'doc_pix',
      sourceFileName: 'comprovante_pix.pdf',
    });
    expect(parsedPix.expenses).toHaveLength(1);
    expect(parsedPix.expenses[0].amount).toBe(165.4);
    expect(parsedPix.expenses[0].date).toBe('2026-04-12');
    expect(parsedPix.expenses[0].paymentChannel).toBe('PIX');

    // 9E) PDF com texto nativo abundante que não contém lançamentos financeiros NÃO deve cair em erro de "PDF escaneado"
    const richNonFinancialText = 'Manual de instruções e contrato informativo geral sem movimentações bancárias. '.repeat(8);
    const ocrSpy = vi.fn();
    const batch = await processSmartImportBatch({
      files: [
        {
          fileName: 'manual_texto.pdf',
          mimeType: 'application/pdf',
          base64Content: fakePdfBytes.toString('base64'),
        },
      ],
      pdfTextExtractor: async (): Promise<LocalPdfTextExtractionResult> => ({
        text: richNonFinancialText,
        pageCount: 1,
        hasSelectableText: true,
        charCount: richNonFinancialText.length,
      }),
      ocrProvider: { extractText: ocrSpy },
    });
    expect(ocrSpy).not.toHaveBeenCalled();
    expect(batch.documents[0].processingMethod).toBe('pdf_texto');
    expect(batch.documents[0].errorMessage || '').not.toContain('GOOGLE_CLOUD_VISION_API_KEY');
  });
});
