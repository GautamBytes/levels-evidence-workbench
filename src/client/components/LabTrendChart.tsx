import React from 'react';
import type { LabTrendPoint } from '../../shared/types.js';

interface Props {
  biomarkerLabel: string;
  unit: string;
  refRangeText: string;
  refMin: number;
  refMax: number;
  points: LabTrendPoint[];
}

export const LabTrendChart: React.FC<Props> = ({
  biomarkerLabel,
  unit,
  refRangeText,
  refMin,
  refMax,
  points,
}) => {
  const width = 680;
  const height = 236;
  const padLeft = 52;
  const padRight = 24;
  const padTop = 32;
  const padBottom = 46;

  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const pointPadLeft = 48;
  const pointPadRight = 88;

  const allVals = points.flatMap((p) =>
    p.priorValue !== null ? [p.canonicalValue, p.priorValue] : [p.canonicalValue]
  );
  allVals.push(refMin, refMax);

  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const margin = Math.max(2, (rawMax - rawMin) * 0.24);
  const minY = Math.floor(rawMin - margin);
  const maxY = Math.ceil(rawMax + margin);

  const xForIndex = (idx: number) => {
    if (points.length <= 1) return padLeft + plotW / 2;
    const span = plotW - pointPadLeft - pointPadRight;
    return padLeft + pointPadLeft + (idx / (points.length - 1)) * span;
  };
  const yForVal = (val: number) =>
    padTop + ((maxY - val) / Math.max(1, maxY - minY)) * plotH;

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xForIndex(idx).toFixed(1)} ${yForVal(p.canonicalValue).toFixed(1)}`)
    .join(' ');

  const refBandTop = yForVal(refMax);
  const refBandHeight = Math.max(4, yForVal(refMin) - refBandTop);

  const yTicks = [minY, Math.round((minY + maxY) / 2), maxY];

  return (
    <div className="panel">
      <div className="chart-header">
        <div>
          <h3 className="panel-title">
            {biomarkerLabel} Longitudinal Trend ({points.length} deduplicated draw
            {points.length === 1 ? '' : 's'})
          </h3>
          <p className="panel-desc" style={{ marginBottom: 0 }}>
            Canonical unit: <span className="mono">{unit}</span> · Lab reference band:{' '}
            <span className="mono">{refRangeText}</span>
          </p>
        </div>
        <span className="status-pill status-neutral tabular">
          1 chart point per reconciled draw
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="svg-chart"
        role="img"
        aria-label={`${biomarkerLabel} longitudinal trend chart with ${points.length} reconciled points`}
      >
        {/* Reference range band */}
        <rect
          x={padLeft}
          y={refBandTop}
          width={plotW}
          height={refBandHeight}
          fill="#DAF6F1"
          opacity="0.55"
        />
        <text
          x={padLeft + 8}
          y={refBandTop + refBandHeight - 6}
          textAnchor="start"
          fill="#13594D"
          fontSize="10.5"
          fontFamily="Geist Sans, sans-serif"
        >
          Ref: {refRangeText}
        </text>

        {/* Gridlines */}
        {yTicks.map((tick) => {
          const y = yForVal(tick);
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#E2E7E6"
                strokeWidth="1"
              />
              <text
                x={padLeft - 10}
                y={y + 4}
                textAnchor="end"
                fill="#585A59"
                fontSize="11"
                fontFamily="Geist Mono, monospace"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Active trend line */}
        {points.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="#131413"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        )}

        {/* Points + Superseded amendment ghosts */}
        {points.map((pt, idx) => {
          const x = xForIndex(idx);
          const y = yForVal(pt.canonicalValue);
          const priorY = pt.priorValue !== null ? yForVal(pt.priorValue) : null;
          return (
            <g key={pt.drawKey}>
              {priorY !== null && pt.priorValue !== null && (
                <>
                  <line
                    x1={x}
                    x2={x}
                    y1={priorY}
                    y2={y}
                    stroke="#9C2B21"
                    strokeDasharray="3 3"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx={x}
                    cy={priorY}
                    r="4.5"
                    fill="#FFFFFF"
                    stroke="#9C2B21"
                    strokeWidth="1.6"
                  />
                  <text
                    x={x - 10}
                    y={priorY + 4}
                    textAnchor="end"
                    fill="#9C2B21"
                    fontSize="10.5"
                    fontFamily="Geist Mono, monospace"
                  >
                    v1: {pt.priorValue} (superseded)
                  </text>
                </>
              )}

              <circle
                cx={x}
                cy={y}
                r="5.5"
                fill={pt.isAmended ? '#9C2B21' : '#1D7D6C'}
                stroke="#FFFFFF"
                strokeWidth="2"
              />
              <text
                x={x}
                y={y - 11}
                textAnchor="middle"
                fill="#131413"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="Geist Mono, monospace"
              >
                {pt.canonicalValue} {pt.canonicalUnit}
                {pt.isAmended ? ' (amended)' : ''}
              </text>

              <text
                x={x}
                y={height - padBottom + 18}
                textAnchor="middle"
                fill="#585A59"
                fontSize="11"
                fontFamily="Geist Mono, monospace"
              >
                {pt.collectionTimeIso.slice(0, 10)}
              </text>
              {pt.duplicateSourceCount > 0 && (
                <text
                  x={x}
                  y={height - padBottom + 32}
                  textAnchor="middle"
                  fill="#1D7D6C"
                  fontSize="10"
                  fontFamily="Geist Sans, sans-serif"
                >
                  +{pt.duplicateSourceCount} equiv. copy collapsed
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
