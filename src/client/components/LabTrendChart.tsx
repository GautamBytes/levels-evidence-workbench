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
  const height = 208;
  const padLeft = 57;
  const padRight = 24;
  const padTop = 25;
  const padBottom = 46;

  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const pointPadLeft = 48;
  const pointPadRight = 68;

  const allVals = points.flatMap((p) =>
    p.priorValue !== null ? [p.canonicalValue, p.priorValue] : [p.canonicalValue],
  );
  allVals.push(refMin, refMax);

  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const margin = Math.max(0.25, (rawMax - rawMin) * 0.24);
  const minY = Math.floor((rawMin - margin) * 10) / 10;
  const maxY = Math.ceil((rawMax + margin) * 10) / 10;

  const xForIndex = (idx: number) => {
    if (points.length <= 1) return padLeft + plotW / 2;
    const span = plotW - pointPadLeft - pointPadRight;
    return padLeft + pointPadLeft + (idx / (points.length - 1)) * span;
  };
  const yForVal = (val: number) => padTop + ((maxY - val) / Math.max(1, maxY - minY)) * plotH;

  const linePath = points
    .map(
      (p, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${xForIndex(idx).toFixed(1)} ${yForVal(p.canonicalValue).toFixed(1)}`,
    )
    .join(' ');

  const refBandTop = yForVal(refMax);
  const refBandHeight = Math.max(4, yForVal(refMin) - refBandTop);

  const yTicks = [minY, Math.round((minY + maxY) / 2), maxY];

  return (
    <div className="lr-chart">
      <div className="lr-line">
        <strong>
          {biomarkerLabel} · {unit}
        </strong>
        <span>
          {points.length} {points.length === 1 ? 'draw' : 'draws'}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="svg-chart"
        role="img"
        aria-label={`${biomarkerLabel} in ${unit}. ${points.map((p) => p.collectionTimeIso.slice(0, 10) + ' ' + p.canonicalValue).join(', ')}`}
      >
        <rect x={padLeft} y={refBandTop} width={plotW} height={refBandHeight} fill="#1f433e" rx="5" />
        {yTicks.map((tick) => (
          <g key={tick}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={yForVal(tick)}
              y2={yForVal(tick)}
              stroke="#ffffff33"
              strokeDasharray="4 5"
            />
            <text x={padLeft - 9} y={yForVal(tick) + 5} fill="#c5d2d1" fontSize="15" textAnchor="end">
              {tick}
            </text>
          </g>
        ))}
        <path d={linePath} stroke="#43dfbd" strokeWidth="3" fill="none" strokeLinejoin="round" />
        {points.map((pt, idx) => {
          const x = xForIndex(idx),
            y = yForVal(pt.canonicalValue);
          const old = pt.priorValue === null ? null : yForVal(pt.priorValue);
          return (
            <g key={pt.drawKey + '-' + pt.activeVersionId}>
              {old !== null && pt.priorValue !== pt.canonicalValue && (
                <>
                  <line
                    x1={x}
                    x2={x}
                    y1={old}
                    y2={y}
                    stroke="#efbb83"
                    strokeDasharray="3 3"
                    strokeWidth="2"
                  />
                  <circle cx={x} cy={old} r="6" fill="#17211f" stroke="#efbb83" strokeWidth="2" />
                  <text x={x + 12} y={old + 5} fill="#efbb83" fontSize="16">
                    {pt.priorValue}
                  </text>
                </>
              )}
              <circle cx={x} cy={y} r="6" fill="#43dfbd" stroke="#101b19" strokeWidth="2" />
              <text x={x} y={y - 12} textAnchor="middle" fill="white" fontWeight="600" fontSize="19">
                {pt.canonicalValue}
              </text>
              <text x={x} y={height - 15} textAnchor="middle" fill="#dbe5e4" fontSize="15">
                {new Date(pt.collectionTimeIso).toLocaleDateString('en-US', {
                  timeZone: 'UTC',
                  month: 'short',
                  day: 'numeric',
                })}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="lr-line lr-key">
        <span>Report range · {refRangeText}</span>
        {points.some((p) => p.priorValue !== null && p.priorValue !== p.canonicalValue) && (
          <span>◯ Previous result</span>
        )}
      </div>
    </div>
  );
};
