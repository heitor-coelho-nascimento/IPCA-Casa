import { describe, it, expect } from 'vitest';
import {
  annualToDailyRate,
  annualToMonthlyRate,
  calculateInstallmentsPV,
  calculatePixVsCard,
  calculateRedemptionTax,
  createDefaultPixVsCardInput,
  getNetGrowthFactorForDays,
  getOfficialIofRate,
  getRegressiveIrRate,
  monthlyToAnnualRate,
  OFFICIAL_IOF_TABLE_PERCENT,
  parseLocaleNumber,
  resolveTaxPolicy,
  simulateCashFlow,
  type PixVsCardInput,
} from '../src/services/pixVsCard';

function makeInput(overrides: Partial<PixVsCardInput> = {}): PixVsCardInput {
  const base = createDefaultPixVsCardInput();
  return {
    ...base,
    ...overrides,
    cashback: { ...base.cashback, ...(overrides.cashback ?? {}) },
    points: { ...base.points, ...(overrides.points ?? {}) },
  };
}

describe('PIX OU CARTÃO? — Motor Financeiro, Tributação e Reconciliação (Auditoria Completa)', () => {
  describe('A. Tabelas Tributárias Oficiais e Conversão de Taxas', () => {
    it('Aplica exatamente a tabela oficial de IOF regressivo (Decreto nº 6.306/2007, dias 1..29 e 0% >= 30)', () => {
      expect(OFFICIAL_IOF_TABLE_PERCENT).toHaveLength(29);
      expect(getOfficialIofRate(0)).toBe(0);
      expect(getOfficialIofRate(1)).toBeCloseTo(0.96, 10);
      expect(getOfficialIofRate(10)).toBeCloseTo(0.66, 10);
      expect(getOfficialIofRate(15)).toBeCloseTo(0.5, 10);
      expect(getOfficialIofRate(20)).toBeCloseTo(0.33, 10);
      expect(getOfficialIofRate(29)).toBeCloseTo(0.03, 10);
      expect(getOfficialIofRate(30)).toBe(0);
      expect(getOfficialIofRate(45)).toBe(0);
      expect(getOfficialIofRate(365)).toBe(0);
    });

    it('Aplica exatamente as 4 faixas da tabela regressiva de IR (Lei nº 11.033/2004)', () => {
      expect(getRegressiveIrRate(1)).toBe(0.225);
      expect(getRegressiveIrRate(180)).toBe(0.225);
      expect(getRegressiveIrRate(181)).toBe(0.2);
      expect(getRegressiveIrRate(360)).toBe(0.2);
      expect(getRegressiveIrRate(361)).toBe(0.175);
      expect(getRegressiveIrRate(720)).toBe(0.175);
      expect(getRegressiveIrRate(721)).toBe(0.15);
      expect(getRegressiveIrRate(1080)).toBe(0.15);
    });

    it('Incide IR apenas sobre (rendimento bruto - IOF) e nunca sobre o principal', () => {
      const cdbPolicy = resolveTaxPolicy('cdb');
      // Resgate no dia 15 com rendimento bruto de R$ 100,00:
      // IOF (50%) = R$ 50,00 -> base tributável IR = R$ 50,00 -> IR (22,5%) = R$ 11,25 -> líquido = R$ 38,75
      const tax15 = calculateRedemptionTax(100, 15, cdbPolicy);
      expect(tax15.iofRate).toBe(0.5);
      expect(tax15.iofAmount).toBeCloseTo(50, 10);
      expect(tax15.taxableGainForIr).toBeCloseTo(50, 10);
      expect(tax15.irRate).toBe(0.225);
      expect(tax15.irAmount).toBeCloseTo(11.25, 10);
      expect(tax15.totalTax).toBeCloseTo(61.25, 10);
      expect(tax15.netGain).toBeCloseTo(38.75, 10);

      // Resgate no dia 30 com rendimento bruto de R$ 100,00:
      // IOF = 0 -> IR (22,5%) = R$ 22,50 -> líquido = R$ 77,50
      const tax30 = calculateRedemptionTax(100, 30, cdbPolicy);
      expect(tax30.iofAmount).toBe(0);
      expect(tax30.irAmount).toBeCloseTo(22.5, 10);
      expect(tax30.netGain).toBeCloseTo(77.5, 10);

      // Rendimento zero ou negativo nunca gera imposto
      expect(calculateRedemptionTax(0, 15, cdbPolicy).totalTax).toBe(0);
      expect(calculateRedemptionTax(-50, 15, cdbPolicy).totalTax).toBe(0);
    });

    it('Converte taxas compostas entre anual, mensal e diária com equivalência exata', () => {
      const annual = 0.12;
      const monthly = annualToMonthlyRate(annual);
      const backToAnnual = monthlyToAnnualRate(monthly);
      const daily = annualToDailyRate(annual);

      expect(backToAnnual).toBeCloseTo(annual, 12);
      expect(Math.pow(1 + daily, 365) - 1).toBeCloseTo(annual, 12);
    });

    it('Converte strings monetárias pt-BR corretamente', () => {
      expect(parseLocaleNumber('1.250,50')).toBeCloseTo(1250.5, 10);
      expect(parseLocaleNumber('R$ 3.400,00')).toBeCloseTo(3400, 10);
      expect(parseLocaleNumber('12,5%')).toBeCloseTo(12.5, 10);
      expect(parseLocaleNumber('1200.75')).toBeCloseTo(1200.75, 10);
      expect(Number.isNaN(parseLocaleNumber(''))).toBe(true);
    });
  });

  describe('B. Invariantes Matemáticos de Reconciliação (VP ↔ Fluxo de Caixa ↔ Ponto de Equilíbrio)', () => {
    it('Conferência manual independente: 1x R$ 1.000 em 15 dias a 12% a.a. em CDB (IOF 50% + IR 22,5%)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 1,
          installmentAmount: 1000,
          firstDueDays: 15,
          investmentType: 'cdb',
          rateReference: 'cdi',
          annualReferenceRatePercent: 12,
          cdiPercentage: 100,
        })
      );

      // Cálculo manual independente:
      const G15 = Math.pow(1.12, 15 / 365);
      const retention15 = (1 - 0.5) * (1 - 0.225); // 0.3875
      const N15 = 1 + (G15 - 1) * retention15;
      const expectedPV = 1000 / N15;

      expect(res.isValid).toBe(true);
      expect(res.totalPVInstallments).toBeCloseTo(expectedPV, 8);
      expect(res.installmentRows[0].iofRate).toBe(0.5);
      expect(res.installmentRows[0].irRate).toBe(0.225);
    });

    it('INVARIANT: Quando o capital inicial no fluxo de caixa é exatamente totalPVInstallments, saldo final e déficit são EXATAMENTE R$ 0,00', () => {
      const testCases: Array<Partial<PixVsCardInput>> = [
        { installmentsCount: 6, installmentAmount: 200, firstDueDays: 15, investmentType: 'cdb' },
        { installmentsCount: 12, installmentAmount: 500, firstDueDays: 30, investmentType: 'cdb' },
        { installmentsCount: 24, installmentAmount: 350, firstDueDays: 10, investmentType: 'tesouro_selic' },
        { installmentsCount: 10, installmentAmount: 100, firstDueDays: 40, investmentType: 'lci' },
        { installmentsCount: 8, installmentAmount: 250, firstDueDays: 15, investmentType: 'poupanca' },
      ];

      for (const tc of testCases) {
        const input = makeInput({
          originalPrice: (tc.installmentsCount ?? 6) * (tc.installmentAmount ?? 200),
          pixPrice: (tc.installmentsCount ?? 6) * (tc.installmentAmount ?? 200),
          ...tc,
        });
        const res = calculatePixVsCard(input);
        expect(res.isValid).toBe(true);

        const exactFlow = simulateCashFlow({
          initialCapital: res.totalPVInstallments,
          installmentRows: res.installmentRows,
          grossAnnualRate: res.rates.grossAnnualRate,
          taxPolicy: res.taxPolicy,
          totalNominalBenefits: 0,
        });

        expect(exactFlow.finalGrossBalance).toBeCloseTo(0, 8);
        expect(exactFlow.finalNetBalance).toBeCloseTo(0, 8);
        expect(exactFlow.totalShortfall).toBeCloseTo(0, 8);
        expect(exactFlow.hasShortfall).toBe(false);
      }
    });

    it('INVARIANT: Saldo líquido residual no fluxo de caixa descontado por N(d_n) equivale exatamente à diferença de Valor Presente (sem benefícios)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 2400,
          pixPrice: 2400, // sem desconto => sobra positiva no cartão
          installmentsCount: 12,
          installmentAmount: 200,
          firstDueDays: 30,
          investmentType: 'cdb',
          annualReferenceRatePercent: 13.5,
          cdiPercentage: 100,
        })
      );

      expect(res.isValid).toBe(true);
      expect(res.cashFlow.hasShortfall).toBe(false);
      const netFactorLastDay = getNetGrowthFactorForDays(
        res.lastDueDay,
        res.rates.grossAnnualRate,
        res.taxPolicy
      );
      const discountedFinalBalance = res.cashFlow.finalNetBalance / netFactorLastDay;
      expect(discountedFinalBalance).toBeCloseTo(res.presentValueDifferenceWithoutBenefits, 8);
    });

    it('INVARIANT: Aplicar breakEvenPixPrice no cálculo principal zera exatamente presentValueDifference', () => {
      const base = calculatePixVsCard(
        makeInput({
          originalPrice: 3000,
          pixPrice: 2700,
          installmentsCount: 10,
          installmentAmount: 300,
          firstDueDays: 25,
          investmentType: 'cdb',
          annualReferenceRatePercent: 12,
          cashback: {
            enabled: true,
            mode: 'percent',
            value: 1.5,
            base: 'card_total',
            receiptDays: 30,
            capReais: null,
          },
        })
      );

      const atBreakEven = calculatePixVsCard(
        makeInput({
          originalPrice: 3000,
          pixPrice: base.breakEvenPix.breakEvenPixPrice,
          installmentsCount: 10,
          installmentAmount: 300,
          firstDueDays: 25,
          investmentType: 'cdb',
          annualReferenceRatePercent: 12,
          cashback: {
            enabled: true,
            mode: 'percent',
            value: 1.5,
            base: 'card_total',
            receiptDays: 30,
            capReais: null,
          },
        })
      );

      expect(atBreakEven.presentValueDifference).toBeCloseTo(0, 8);
      expect(atBreakEven.recommendation).toBe('equivalent');
    });

    it('INVARIANT: Aplicar requiredAnnualGrossPercent no cálculo principal iguala o custo do cartão ao preço do PIX', () => {
      const base = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 1880, // 6% de desconto no PIX
          installmentsCount: 10,
          installmentAmount: 200,
          firstDueDays: 30,
          investmentType: 'cdb',
          annualReferenceRatePercent: 10,
        })
      );

      expect(base.requiredYield.status).toBe('found');
      expect(base.requiredYield.requiredAnnualGrossPercent).not.toBeNull();

      const atRequiredRate = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 1880,
          installmentsCount: 10,
          installmentAmount: 200,
          firstDueDays: 30,
          investmentType: 'cdb',
          rateReference: 'custom',
          customRatePeriod: 'annual',
          customRatePercent: base.requiredYield.requiredAnnualGrossPercent!,
        })
      );

      expect(atRequiredRate.presentValueDifference).toBeCloseTo(0, 5);
    });

    it('INVARIANT: Lei de conservação contábil no fluxo de caixa (Aporte + Rend.Bruto - Impostos - ParcelasPagas === SaldoBrutoFinal)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1800,
          pixPrice: 1800,
          installmentsCount: 6,
          installmentAmount: 300,
          firstDueDays: 15, // inclui IOF na 1ª parcela + IR regressivo em todas
          investmentType: 'cdb',
          annualReferenceRatePercent: 12.5,
        })
      );
      const totalPaidFromInv = res.cashFlow.rows.reduce(
        (acc, r) => acc + r.installmentPaidFromInvestment,
        0
      );
      const conservedFinalGross =
        res.cashFlow.initialCapital +
        res.cashFlow.totalGrossYield -
        res.cashFlow.totalTaxesPaid -
        totalPaidFromInv;

      expect(conservedFinalGross).toBeCloseTo(res.cashFlow.finalGrossBalance, 8);
    });
  });

  describe('C. 25 Cenários Obrigatórios de Validação Funcional e Financeira', () => {
    it('Cenário 1: Sem desconto no PIX e parcelamento sem juros (cartão vence)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1200,
          pixPrice: 1200,
          installmentsCount: 6,
          installmentAmount: 200,
          firstDueDays: 30,
        })
      );
      expect(res.recommendation).toBe('card');
      expect(res.presentValueDifference).toBeGreaterThan(0);
      expect(res.cashFlow.finalNetBalance).toBeGreaterThan(0);
      expect(res.cashFlow.hasShortfall).toBe(false);
    });

    it('Cenário 2: Pequeno desconto no PIX (2%) vs 12x sem juros a 12% a.a. (cartão vence)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 2400,
          pixPrice: 2352, // 2% desconto
          installmentsCount: 12,
          installmentAmount: 200,
          firstDueDays: 30,
          annualReferenceRatePercent: 12,
        })
      );
      expect(res.recommendation).toBe('card');
      expect(res.breakEvenPix.breakEvenDiscountPercent).toBeGreaterThan(2);
    });

    it('Cenário 3: Grande desconto no PIX (12%) vs 6x sem juros a 12% a.a. (PIX vence)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1200,
          pixPrice: 1056, // 12% desconto
          installmentsCount: 6,
          installmentAmount: 200,
          firstDueDays: 30,
          annualReferenceRatePercent: 12,
        })
      );
      expect(res.recommendation).toBe('pix');
      expect(res.presentValueDifference).toBeLessThan(0);
      expect(res.cashFlow.hasShortfall).toBe(true);
    });

    it('Cenário 4: Compra em 1x no cartão com 30 dias vs PIX sem desconto e com desconto de 5%', () => {
      const noDiscount = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 1,
          installmentAmount: 1000,
          firstDueDays: 30,
        })
      );
      expect(noDiscount.recommendation).toBe('card');

      const withDiscount = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 950,
          installmentsCount: 1,
          installmentAmount: 1000,
          firstDueDays: 30,
        })
      );
      expect(withDiscount.recommendation).toBe('pix');
    });

    it('Cenário 5: Parcelamento com juros embutidos (detectado automaticamente, nunca presumido sem juros)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000, // 0% de desconto no PIX
          installmentsCount: 10,
          installmentAmount: 120, // Total R$ 1.200 (+20% juros embutidos)
          firstDueDays: 30,
          annualReferenceRatePercent: 12,
        })
      );
      expect(res.hasImplicitInterest).toBe(true);
      expect(res.cardTotalNominal).toBe(1200);
      expect(res.cardSurchargeAmount).toBe(200);
      expect(res.impliedMonthlyCardInterestPercent).not.toBeNull();
      expect(res.impliedMonthlyCardInterestPercent!).toBeGreaterThan(2.5);
      expect(res.recommendation).toBe('pix');
      expect(res.breakEvenPix.pixAlreadyBetterAtZeroDiscount).toBe(true);
    });

    it('Cenário 6: Parcelamento longo (30x) atravessa todas as faixas de IR regressivo (22,5% -> 20% -> 17,5% -> 15%)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 3000,
          pixPrice: 3000,
          installmentsCount: 30,
          installmentAmount: 100,
          firstDueDays: 30,
          investmentType: 'cdb',
        })
      );
      const irRates = new Set(res.installmentRows.map((r) => r.irRate));
      expect(irRates.has(0.225)).toBe(true); // <= 180d
      expect(irRates.has(0.2)).toBe(true); // 181..360d
      expect(irRates.has(0.175)).toBe(true); // 361..720d
      expect(irRates.has(0.15)).toBe(true); // > 720d
    });

    it('Cenário 7: Primeiro vencimento em 0 dias (1ª parcela paga hoje sem rendimento nem imposto)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 2,
          installmentAmount: 500,
          firstDueDays: 0,
        })
      );
      expect(res.installmentRows[0].dueDay).toBe(0);
      expect(res.installmentRows[0].presentValue).toBeCloseTo(500, 10);
      expect(res.installmentRows[0].impliedIof).toBe(0);
      expect(res.installmentRows[0].impliedIr).toBe(0);
      expect(res.installmentRows[1].dueDay).toBe(30);
      expect(res.installmentRows[1].presentValue).toBeLessThan(500);
    });

    it('Cenário 8: Primeiro vencimento < 30 dias (15 dias) aplica IOF e emite alerta explícito', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 2,
          installmentAmount: 500,
          firstDueDays: 15,
          investmentType: 'cdb',
        })
      );
      expect(res.installmentRows[0].iofRate).toBe(0.5);
      expect(res.installmentRows[0].impliedIof).toBeGreaterThan(0);
      expect(res.installmentRows[1].dueDay).toBe(45);
      expect(res.installmentRows[1].iofRate).toBe(0);
      expect(res.warnings.some((w) => w.message.includes('IOF'))).toBe(true);
    });

    it('Cenário 9: Primeiro vencimento > 30 dias (40 dias) tem IOF zero em todas as parcelas', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1200,
          pixPrice: 1200,
          installmentsCount: 4,
          installmentAmount: 300,
          firstDueDays: 40,
          investmentType: 'cdb',
        })
      );
      expect(res.cashFlow.totalIofPaid).toBe(0);
      expect(res.installmentRows.every((r) => r.iofRate === 0)).toBe(true);
    });

    it('Cenário 10: Comparação CDB tributado vs LCI/LCA isento (LCI/LCA rende mais líquido e alerta carência/liquidez)', () => {
      const cdb = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 2000,
          installmentsCount: 6,
          installmentAmount: 2000 / 6,
          firstDueDays: 30,
          investmentType: 'cdb',
          annualReferenceRatePercent: 10,
        })
      );
      const lci = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 2000,
          installmentsCount: 6,
          installmentAmount: 2000 / 6,
          firstDueDays: 30,
          investmentType: 'lci',
          annualReferenceRatePercent: 10,
        })
      );
      expect(lci.cashFlow.totalTaxesPaid).toBe(0);
      expect(lci.totalPVInstallments).toBeLessThan(cdb.totalPVInstallments);
      expect(lci.cashFlow.finalNetBalance).toBeGreaterThan(cdb.cashFlow.finalNetBalance);
      expect(lci.warnings.some((w) => w.message.toLowerCase().includes('carência'))).toBe(true);
    });

    it('Cenário 11: Poupança respeita regra de aniversário mensal (0% < 30d; meses completos >= 30d; isento de impostos)', () => {
      const poupanca15 = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 2,
          installmentAmount: 500,
          firstDueDays: 15, // 1ª parcela em 15d (0 aniversários), 2ª em 45d (1 aniversário)
          investmentType: 'poupanca',
          rateReference: 'custom',
          customRatePeriod: 'annual',
          customRatePercent: 6.17,
        })
      );
      expect(poupanca15.installmentRows[0].grossGrowthFactor).toBe(1);
      expect(poupanca15.installmentRows[0].presentValue).toBeCloseTo(500, 10);
      expect(poupanca15.installmentRows[1].grossGrowthFactor).toBeGreaterThan(1);
      expect(poupanca15.cashFlow.totalTaxesPaid).toBe(0);
      expect(poupanca15.warnings.some((w) => w.message.toLowerCase().includes('aniversário'))).toBe(
        true
      );
    });

    it('Cenário 12: Rendimento 0% mantém VP igual ao valor nominal e impostos zerados', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 950,
          installmentsCount: 5,
          installmentAmount: 200,
          firstDueDays: 30,
          rateReference: 'custom',
          customRatePercent: 0,
        })
      );
      expect(res.totalPVInstallments).toBeCloseTo(1000, 10);
      expect(res.cashFlow.totalGrossYield).toBe(0);
      expect(res.cashFlow.totalTaxesPaid).toBe(0);
      expect(res.recommendation).toBe('pix');
    });

    it('Cenário 13: Usuário opta por NÃO manter dinheiro investido (rendimento 0% + aviso explícito)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 990,
          installmentsCount: 10,
          installmentAmount: 100,
          firstDueDays: 30,
          keepMoneyInvested: false,
          annualReferenceRatePercent: 15,
        })
      );
      expect(res.rates.grossAnnualRate).toBe(0);
      expect(res.totalPVInstallments).toBeCloseTo(1000, 10);
      expect(res.recommendation).toBe('pix');
      expect(res.warnings.some((w) => w.field === 'keepMoneyInvested')).toBe(true);
    });

    it('Cenário 14: Cashback percentual com teto máximo, base configurável e desconto a valor presente', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 1950,
          installmentsCount: 4,
          installmentAmount: 500,
          firstDueDays: 30,
          annualReferenceRatePercent: 12,
          cashback: {
            enabled: true,
            mode: 'percent',
            value: 5, // 5% de 2000 = R$ 100, mas limitado a R$ 60
            base: 'card_total',
            receiptDays: 60,
            capReais: 60,
          },
        })
      );
      expect(res.benefits.cashbackCapped).toBe(true);
      expect(res.benefits.cashbackNominal).toBe(60);
      expect(res.benefits.cashbackPV).toBeLessThan(60); // descontado de 60 dias
      expect(res.benefits.cashbackPV).toBeGreaterThan(55);
    });

    it('Cenário 15: Cashback decisivo vira recomendação de PIX para CARTÃO', () => {
      const withoutCb = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 960, // 4% desconto
          installmentsCount: 4,
          installmentAmount: 250,
          firstDueDays: 30,
          annualReferenceRatePercent: 10,
        })
      );
      expect(withoutCb.recommendation).toBe('pix');

      const withCb = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 960,
          installmentsCount: 4,
          installmentAmount: 250,
          firstDueDays: 30,
          annualReferenceRatePercent: 10,
          cashback: {
            enabled: true,
            mode: 'percent',
            value: 5, // R$ 50 cashback
            base: 'card_total',
            receiptDays: 30,
            capReais: null,
          },
        })
      );
      expect(withCb.recommendation).toBe('card');
      expect(withCb.benefitsChangedRecommendation).toBe(true);
    });

    it('Cenário 16: Pontos/milhas com valor por milheiro informado e taxa de conversão descontada', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 1960,
          installmentsCount: 4,
          installmentAmount: 500,
          firstDueDays: 30,
          points: {
            enabled: true,
            quantity: 4000,
            valuePerThousandReais: 25, // R$ 100 bruto
            conversionFeeReais: 15, // R$ 85 líquido
            receiptDays: 30,
          },
        })
      );
      expect(res.benefits.pointsMissingValuation).toBe(false);
      expect(res.benefits.pointsGrossNominal).toBeCloseTo(100, 10);
      expect(res.benefits.pointsNetNominal).toBeCloseTo(85, 10);
      expect(res.benefits.pointsPV).toBeLessThan(85);
      expect(res.benefits.pointsPV).toBeGreaterThan(80);
    });

    it('Cenário 17: Pontos/milhas SEM valor informado contabilizam R$ 0,00 com alerta (nunca inventa valor)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 2000,
          pixPrice: 1900,
          installmentsCount: 4,
          installmentAmount: 500,
          firstDueDays: 30,
          points: {
            enabled: true,
            quantity: 5000,
            valuePerThousandReais: null,
            conversionFeeReais: 0,
            receiptDays: 30,
          },
        })
      );
      expect(res.benefits.pointsMissingValuation).toBe(true);
      expect(res.benefits.pointsNetNominal).toBe(0);
      expect(res.benefits.pointsPV).toBe(0);
      expect(res.warnings.some((w) => w.field === 'points.valuePerThousandReais')).toBe(true);
    });

    it('Cenário 18: Cashback + pontos combinados sem dupla contagem no custo econômico', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 950,
          installmentsCount: 5,
          installmentAmount: 200,
          firstDueDays: 30,
          cashback: {
            enabled: true,
            mode: 'fixed',
            value: 20,
            base: 'card_total',
            receiptDays: 0,
            capReais: null,
          },
          points: {
            enabled: true,
            quantity: 1000,
            valuePerThousandReais: 30,
            conversionFeeReais: 5,
            receiptDays: 0,
          },
        })
      );
      expect(res.benefits.totalPVBenefits).toBeCloseTo(45, 10); // 20 + (30 - 5)
      expect(res.economicCostCard).toBeCloseTo(res.totalPVInstallments - 45, 10);
      expect(res.economicCostCardWithoutBenefits - res.economicCostCard).toBeCloseTo(45, 10);
    });

    it('Cenário 19: Preço no PIX igual a R$ 0,00 (100% de desconto) não causa erro ou NaN', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 500,
          pixPrice: 0,
          installmentsCount: 5,
          installmentAmount: 100,
          firstDueDays: 30,
        })
      );
      expect(res.isValid).toBe(true);
      expect(res.pixDiscountPercent).toBeCloseTo(100, 10);
      expect(res.recommendation).toBe('pix');
      expect(Number.isFinite(res.presentValueDifference)).toBe(true);
      expect(res.cashFlow.totalShortfall).toBeCloseTo(500, 10);
    });

    it('Cenário 20: Preço no PIX maior que preço original exibe alerta explícito e calcula corretamente', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1050,
          installmentsCount: 5,
          installmentAmount: 200,
          firstDueDays: 30,
        })
      );
      expect(res.isValid).toBe(true);
      expect(res.pixMoreExpensiveThanOriginal).toBe(true);
      expect(res.recommendation).toBe('card');
      expect(res.warnings.some((w) => w.field === 'pixPrice')).toBe(true);
    });

    it('Cenário 21: Arredondamento natural de centavos nas parcelas (3x R$ 333,34 = R$ 1.000,02) não gera falso alerta de juros', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 980,
          installmentsCount: 3,
          installmentAmount: 333.34,
          firstDueDays: 30,
        })
      );
      expect(res.isValid).toBe(true);
      expect(res.hasImplicitInterest).toBe(false);
    });

    it('Cenário 22: Entradas inválidas (negativos, zero, NaN, parcelas fracionadas, taxas extremas) retornam erros sem quebrar', () => {
      const invalidCases: Array<Partial<PixVsCardInput>> = [
        { originalPrice: 0 },
        { originalPrice: -100 },
        { pixPrice: -10 },
        { installmentsCount: 0 },
        { installmentsCount: 2.5 },
        { installmentsCount: 500 },
        { installmentAmount: 0 },
        { firstDueDays: -5 },
        { firstDueDays: 400 },
        { annualReferenceRatePercent: -2 },
        { annualReferenceRatePercent: 999 },
        { originalPrice: Number.NaN },
      ];

      for (const bad of invalidCases) {
        const res = calculatePixVsCard(makeInput(bad));
        expect(res.isValid).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
      }
    });

    it('Cenário 23: Fluxo de caixa identifica déficit quando saldo aplicado acaba antes da última parcela', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 800, // 20% desconto -> aplicando 800 não cobre 5x de 200
          installmentsCount: 5,
          installmentAmount: 200,
          firstDueDays: 30,
          annualReferenceRatePercent: 12,
        })
      );
      expect(res.cashFlow.hasShortfall).toBe(true);
      expect(res.cashFlow.totalShortfall).toBeGreaterThan(150);
      expect(res.cashFlow.finalGrossBalance).toBe(0);
      expect(res.cashFlow.finalNetBalance).toBe(0);
      const lastRow = res.cashFlow.rows[res.cashFlow.rows.length - 1];
      expect(lastRow.shortfall).toBeGreaterThan(0);
    });

    it('Cenário 24: Taxa personalizada mensal é convertida por juros compostos (não multiplicação simples por 12)', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1200,
          pixPrice: 1200,
          installmentsCount: 6,
          installmentAmount: 200,
          firstDueDays: 30,
          rateReference: 'custom',
          customRatePeriod: 'monthly',
          customRatePercent: 1.0, // 1% a.m. => (1.01)^12 - 1 = 12,6825% a.a. (não 12%)
        })
      );
      expect(res.rates.grossAnnualRate).toBeCloseTo(Math.pow(1.01, 12) - 1, 10);
      expect(res.rates.grossMonthlyRate).toBeCloseTo(0.01, 10);
    });

    it('Cenário 25: Diferença mínima dentro da faixa de equivalência classifica como praticamente equivalentes', () => {
      const probe = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 6,
          installmentAmount: 1000 / 6,
          firstDueDays: 30,
        })
      );
      // Ajusta pixPrice para ficar a apenas R$ 0,30 do ponto de equilíbrio (tolerância em R$ 1.000 = R$ 1,50)
      const nearEq = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: probe.breakEvenPix.breakEvenPixPrice + 0.3,
          installmentsCount: 6,
          installmentAmount: 1000 / 6,
          firstDueDays: 30,
        })
      );
      expect(nearEq.recommendation).toBe('equivalent');
      expect(nearEq.recommendationHeadline).toBe('As opções são praticamente equivalentes');
    });

    it('Cenário Extra: Produto personalizado (outro) suporta IR fixo customizado e isenção', () => {
      const customIr = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 4,
          installmentAmount: 250,
          firstDueDays: 15,
          investmentType: 'outro',
          customTaxRegime: 'custom_ir',
          customIrRatePercent: 10,
        })
      );
      expect(customIr.installmentRows[0].iofRate).toBe(0);
      expect(customIr.installmentRows[0].irRate).toBeCloseTo(0.1, 10);

      const exempt = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 1000,
          installmentsCount: 4,
          installmentAmount: 250,
          firstDueDays: 15,
          investmentType: 'outro',
          customTaxRegime: 'exempt',
        })
      );
      expect(exempt.cashFlow.totalTaxesPaid).toBe(0);
      expect(exempt.totalPVInstallments).toBeLessThan(customIr.totalPVInstallments);
    });

    it('Cenário Extra: RequiredYield retorna status impossible quando vencimento é 0 dias em 1x com desconto no PIX', () => {
      const res = calculatePixVsCard(
        makeInput({
          originalPrice: 1000,
          pixPrice: 950,
          installmentsCount: 1,
          installmentAmount: 1000,
          firstDueDays: 0,
        })
      );
      expect(res.requiredYield.status).toBe('impossible');
      expect(res.requiredYield.requiredAnnualGrossPercent).toBeNull();
    });

    it('Cenário Extra: calculateInstallmentsPV respeita exatamente as datas d_k = firstDueDays + 30*(k-1)', () => {
      const pv = calculateInstallmentsPV({
        installmentsCount: 4,
        installmentAmount: 100,
        firstDueDays: 12,
        grossAnnualRate: 0.12,
        taxPolicy: resolveTaxPolicy('cdb'),
      });
      expect(pv.rows.map((r) => r.dueDay)).toEqual([12, 42, 72, 102]);
      expect(pv.lastDueDay).toBe(102);
    });
  });
});
