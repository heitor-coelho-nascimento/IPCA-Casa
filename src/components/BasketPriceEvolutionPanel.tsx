import React from 'react';
import type { MonthlySpendTrendPoint, ProductPriceAnalytics } from '../types';
import { formatIsoDateBR } from '../utils/dates';

function formatMoneyBR(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSignedPercent(val: number, digits = 1): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `${safe > 0 ? '+' : safe < 0 ? '-' : ''}${Math.abs(safe).toFixed(digits).replace('.', ',')}%`;
}

interface BasketPriceEvolutionPanelProps {
  itemName: string;
  analytics: ProductPriceAnalytics;
  onClose?: () => void;
}

export const BasketPriceEvolutionPanel: React.FC<BasketPriceEvolutionPanelProps> = ({
  itemName,
  analytics,
  onClose,
}) => {
  const { points } = analytics;
  const chartWidth = 560;
  const chartHeight = 148;
  const padX = 44;
  const padY = 20;
  const innerW = chartWidth - padX * 2;
  const innerH = chartHeight - padY * 2;

  const prices = points.map((p) => p.price);
  const rawMin = prices.length > 0 ? Math.min(...prices) : 0;
  const rawMax = prices.length > 0 ? Math.max(...prices) : 1;
  const span = rawMax - rawMin;
  const minY = Math.max(0, rawMin - (span > 0 ? span * 0.15 : rawMin * 0.1 || 1));
  const maxY = rawMax + (span > 0 ? span * 0.15 : rawMax * 0.1 || 1);
  const denomY = Math.max(0.01, maxY - minY);

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? padX + innerW / 2
        : padX + (idx / Math.max(1, points.length - 1)) * innerW;
    const y = padY + innerH - ((pt.price - minY) / denomY) * innerH;
    return { x, y, pt };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length >= 2
      ? `M ${coords[0].x.toFixed(1)} ${(padY + innerH).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ') +
        ` L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`
      : '';

  return (
    <div className="mt-2.5 rounded-xl border border-[#dce9ff] bg-[#f8f9ff] p-3.5 sm:p-4 flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-bold text-[#0b1c30] truncate">
            Evolução de Preço · {itemName}
          </div>
          <div className="text-[11px] font-mono text-[#5a5c64] mt-0.5">
            {analytics.observationsCount} registro(s) comparável(is)
            {analytics.referenceUnitLabel ? ` · Referência atual: ${analytics.referenceUnitLabel}` : ''}
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-2.5 rounded-md border border-[#dce9ff] bg-[#ffffff] text-[11px] font-mono text-[#45464d] hover:text-[#0b1c30] cursor-pointer"
          >
            Fechar evolução
          </button>
        )}
      </div>

      {/* KPIs do produto */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] px-3 py-2">
          <div className="text-[10px] uppercase text-[#76777d]">Preço Atual</div>
          <div className="font-bold text-[#0b1c30] mt-0.5">
            R$ {formatMoneyBR(analytics.currentPrice)}
          </div>
          <div className="text-[10px] text-[#76777d] truncate">
            {analytics.currentPriceDate ? formatIsoDateBR(analytics.currentPriceDate) : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] px-3 py-2">
          <div className="text-[10px] uppercase text-[#76777d]">Anterior → Variação</div>
          {analytics.hasSufficientHistory && analytics.variationPercent !== null ? (
            <>
              <div
                className={`font-bold mt-0.5 ${
                  analytics.variationPercent > 0
                    ? 'text-[#ba1a1a]'
                    : analytics.variationPercent < 0
                    ? 'text-[#006a61]'
                    : 'text-[#0b1c30]'
                }`}
              >
                {formatSignedPercent(analytics.variationPercent)}
              </div>
              <div className="text-[10px] text-[#76777d] truncate">
                Ant.: R$ {formatMoneyBR(analytics.previousPrice || 0)}
              </div>
            </>
          ) : (
            <>
              <div className="font-semibold text-[#5a5c64] mt-0.5">Aguardando 2ª compra</div>
              <div className="text-[10px] text-[#76777d]">Sem variação ainda</div>
            </>
          )}
        </div>

        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] px-3 py-2">
          <div className="text-[10px] uppercase text-[#76777d]">Menor Preço</div>
          <div className="font-bold text-[#006a61] mt-0.5">
            R$ {formatMoneyBR(analytics.minPrice)}
          </div>
          <div className="text-[10px] text-[#76777d] truncate">
            {analytics.minPriceEstablishment || formatIsoDateBR(analytics.minPriceDate) || '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] px-3 py-2">
          <div className="text-[10px] uppercase text-[#76777d]">Maior Preço</div>
          <div className="font-bold text-[#ba1a1a] mt-0.5">
            R$ {formatMoneyBR(analytics.maxPrice)}
          </div>
          <div className="text-[10px] text-[#76777d] truncate">
            {analytics.maxPriceEstablishment || formatIsoDateBR(analytics.maxPriceDate) || '—'}
          </div>
        </div>
      </div>

      {/* Gráfico SVG responsivo de evolução de preço */}
      {points.length >= 2 ? (
        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] p-3">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full h-36 overflow-visible"
            role="img"
            aria-label={`Gráfico de evolução de preço de ${itemName}`}
          >
            <defs>
              <linearGradient id={`grad-${analytics.itemId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#006a61" stopOpacity="0.18" />
                <stop offset="100%" stopColor="#006a61" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Linhas de grade horizontais */}
            {[0, 0.5, 1].map((ratio) => {
              const y = padY + innerH * ratio;
              const val = maxY - denomY * ratio;
              return (
                <g key={ratio}>
                  <line
                    x1={padX}
                    x2={chartWidth - padX}
                    y1={y}
                    y2={y}
                    stroke="#eff4ff"
                    strokeWidth="1"
                  />
                  <text
                    x={padX - 6}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="9"
                    fill="#76777d"
                    fontFamily="monospace"
                  >
                    {formatMoneyBR(val)}
                  </text>
                </g>
              );
            })}

            {areaPath && <path d={areaPath} fill={`url(#grad-${analytics.itemId})`} />}
            <polyline
              fill="none"
              stroke="#006a61"
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={polylinePoints}
            />

            {coords.map(({ x, y, pt }, idx) => (
              <g key={pt.id}>
                <circle
                  cx={x}
                  cy={y}
                  r={idx === coords.length - 1 ? 4.5 : 3.5}
                  fill={pt.isPromotion ? '#d97706' : '#006a61'}
                  stroke="#ffffff"
                  strokeWidth="1.5"
                >
                  <title>
                    {`${formatIsoDateBR(pt.date)} — R$ ${formatMoneyBR(pt.price)}${
                      pt.establishment ? ` (${pt.establishment})` : ''
                    }${pt.isPromotion ? ' [Promoção]' : ''}`}
                  </title>
                </circle>
                {(idx === 0 || idx === coords.length - 1 || coords.length <= 6) && (
                  <text
                    x={x}
                    y={chartHeight - 3}
                    textAnchor="middle"
                    fontSize="9"
                    fill="#5a5c64"
                    fontFamily="monospace"
                  >
                    {formatIsoDateBR(pt.date).slice(0, 5)}
                  </text>
                )}
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <div className="rounded-lg border border-[#e5eeff] bg-[#ffffff] px-3.5 py-2.5 text-xs text-[#5a5c64]">
          Este produto possui apenas 1 registro de preço até o momento. Assim que houver uma 2ª
          compra equivalente (mesma marca e embalagem), o gráfico de evolução e a variação % serão
          exibidos automaticamente.
        </div>
      )}

      {/* Tabela cronológica de compras registradas */}
      {points.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[#e5eeff] bg-[#ffffff]">
          <table className="w-full min-w-[460px] text-left border-collapse text-[11px] font-mono tabular-nums">
            <thead>
              <tr className="bg-[#eff4ff]/70 text-[#45464d] uppercase border-b border-[#e5eeff]">
                <th className="py-2 px-3 font-semibold">Data</th>
                <th className="py-2 px-3 font-semibold">Estabelecimento</th>
                <th className="py-2 px-3 font-semibold text-right">Preço Unit.</th>
                <th className="py-2 px-3 font-semibold text-right">Ref. kg/L</th>
                <th className="py-2 px-3 font-semibold">Observação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eff4ff] text-[#0b1c30]">
              {[...points].reverse().map((pt) => (
                <tr key={pt.id}>
                  <td className="py-2 px-3 whitespace-nowrap">{formatIsoDateBR(pt.date)}</td>
                  <td className="py-2 px-3 truncate max-w-[180px]">
                    {pt.establishment || 'Não informado'}
                  </td>
                  <td className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                    R$ {formatMoneyBR(pt.price)}
                  </td>
                  <td className="py-2 px-3 text-right text-[#5a5c64] whitespace-nowrap">
                    {pt.normalizedUnitPrice !== null && pt.canonicalUnit
                      ? `R$ ${formatMoneyBR(pt.normalizedUnitPrice)}/${pt.canonicalUnit}`
                      : '—'}
                  </td>
                  <td className="py-2 px-3 text-[#5a5c64]">
                    {pt.isPromotion
                      ? pt.discountAmount
                        ? `Promoção (-R$ ${formatMoneyBR(pt.discountAmount)})`
                        : 'Promoção / desconto'
                      : pt.originalReceiptName && pt.originalReceiptName !== itemName
                      ? `Cupom: ${pt.originalReceiptName}`
                      : 'Compra regular'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

interface MonthlySpendChartProps {
  points: MonthlySpendTrendPoint[];
}

export const MonthlySpendTrendChart: React.FC<MonthlySpendChartProps> = ({ points }) => {
  if (!points || points.length === 0) {
    return (
      <div className="h-32 flex items-center justify-center text-xs text-[#76777d] bg-[#f8f9ff] rounded-lg border border-[#eff4ff] px-3 text-center">
        Registre compras com data para visualizar a evolução mensal de gastos.
      </div>
    );
  }

  const maxSpend = Math.max(1, ...points.map((p) => p.totalSpend));
  const width = 420;
  const height = 136;
  const padTop = 14;
  const padBottom = 24;
  const padX = 12;
  const innerH = height - padTop - padBottom;
  const slotW = (width - padX * 2) / Math.max(1, points.length);
  const barW = Math.min(28, Math.max(10, slotW * 0.56));

  return (
    <div className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-32"
        role="img"
        aria-label="Evolução mensal de gastos detalhados e compras gerais"
      >
        <line
          x1={padX}
          x2={width - padX}
          y1={padTop + innerH}
          y2={padTop + innerH}
          stroke="#dce9ff"
          strokeWidth="1"
        />
        {points.map((pt, idx) => {
          const cx = padX + idx * slotW + slotW / 2;
          const x = cx - barW / 2;
          const totalH = (pt.totalSpend / maxSpend) * innerH;
          const detailedH = (pt.detailedSpend / maxSpend) * innerH;
          const generalH = Math.max(0, totalH - detailedH);

          const yDetailed = padTop + innerH - detailedH;
          const yGeneral = yDetailed - generalH;

          return (
            <g key={pt.monthKey}>
              {detailedH > 0 && (
                <rect
                  x={x}
                  y={yDetailed}
                  width={barW}
                  height={detailedH}
                  rx="2"
                  fill="#006a61"
                >
                  <title>{`${pt.label} · Produtos identificados: R$ ${formatMoneyBR(pt.detailedSpend)}`}</title>
                </rect>
              )}
              {generalH > 0 && (
                <rect
                  x={x}
                  y={yGeneral}
                  width={barW}
                  height={generalH}
                  rx="2"
                  fill="#d97706"
                  fillOpacity="0.82"
                >
                  <title>{`${pt.label} · Compras gerais: R$ ${formatMoneyBR(pt.generalSpend)}`}</title>
                </rect>
              )}
              <text
                x={cx}
                y={height - 6}
                textAnchor="middle"
                fontSize="9"
                fill="#5a5c64"
                fontFamily="monospace"
              >
                {pt.label}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-[#5a5c64]">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-[#006a61]" />
          <span>Produtos identificados</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-[#d97706]/85" />
          <span>Compras gerais (extrato)</span>
        </span>
      </div>
    </div>
  );
};
