import React from 'react';
import type { ComputedExperimentPair, SessionTracePoint } from '../../shared/types.js';

interface Props {
  pair: ComputedExperimentPair;
  controlLabel: string;
  treatmentLabel: string;
  maxGap: number;
}

function buildSegments(
  points: SessionTracePoint[],
  xFor: (offset: number) => number,
  yFor: (mgdl: number) => number,
): string[] {
  const segments: string[] = [];
  let current: string[] = [];

  for (const pt of points) {
    if (pt.glucoseMgDl === null) {
      if (current.length > 0) {
        segments.push(current.join(' '));
        current = [];
      }
    } else {
      const cmd = current.length === 0 ? 'M' : 'L';
      current.push(`${cmd} ${xFor(pt.offsetMin).toFixed(1)} ${yFor(pt.glucoseMgDl).toFixed(1)}`);
    }
  }
  if (current.length > 0) {
    segments.push(current.join(' '));
  }
  return segments;
}

export const CgmTraceChart: React.FC<Props> = ({ pair, controlLabel, treatmentLabel, maxGap }) => {
  const width = 760;
  const height = 298;
  const padLeft = 56;
  const padRight = 24;
  const padTop = 40;
  const padBottom = 42;

  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const minOffset = -15;
  const maxOffset = 120;
  const minY = 75;
  const maxY = 148;

  const xFor = (offset: number) => padLeft + ((offset - minOffset) / (maxOffset - minOffset)) * plotW;
  const yFor = (mgdl: number) => padTop + ((maxY - mgdl) / (maxY - minY)) * plotH;

  const xTicks = [-15, 0, 30, 60, 90, 120];
  const yTicks = [80, 100, 120, 140];

  const controlSegments = buildSegments(pair.control.trace, xFor, yFor);
  const treatmentSegments = buildSegments(pair.treatment.trace, xFor, yFor);

  const isPendingBackfill =
    pair.treatment.status === 'PENDING_BACKFILL' || pair.control.status === 'PENDING_BACKFILL';
  const highlightedGaps = [
    ...pair.treatment.gaps.map((g) => ({ ...g, arm: 'Walk' as const })),
    ...pair.control.gaps.map((g) => ({ ...g, arm: 'Seated' as const })),
  ].filter((g) => isPendingBackfill || g.durationMin > maxGap);

  return (
    <div className="exp-plot">
      <div className="chart-legend">
        <span className="legend-item">
          <span className="legend-swatch solid-teal" />
          {treatmentLabel}
        </span>
        <span className="legend-item">
          <span className="legend-swatch dashed-light" />
          {controlLabel}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="svg-chart"
        role="img"
        aria-label={`CGM glucose comparison for ${pair.label}. ${pair.reason}`}
      >
        <defs>
          <pattern
            id="gapHatch"
            width="8"
            height="8"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(242,139,130,0.28)" strokeWidth="2" />
          </pattern>
        </defs>

        {/* Horizontal gridlines & Y ticks */}
        {yTicks.map((tick) => {
          const y = yFor(tick);
          return (
            <g key={tick}>
              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="#2A2E2D" strokeWidth="1" />
              <text
                x={padLeft - 10}
                y={y + 4}
                textAnchor="end"
                fill="#B4BEBB"
                fontSize="15"
                fontFamily="Geist Mono, monospace"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Y-axis unit label */}
        <text
          x={width - padRight}
          y={22}
          textAnchor="end"
          fill="#B4BEBB"
          fontSize="15"
          fontFamily="Geist Sans, sans-serif"
        >
          mg/dL
        </text>

        {/* Meal start line at t = 0 min */}
        <line
          x1={xFor(0)}
          x2={xFor(0)}
          y1={padTop}
          y2={height - padBottom}
          stroke="#4F5755"
          strokeDasharray="3 3"
          strokeWidth="1.2"
        />
        <text
          x={xFor(0) - 6}
          textAnchor="end"
          y={padTop + 14}
          fill="#B4BEBB"
          fontSize="14"
          fontFamily="Geist Sans, sans-serif"
        >
          Lunch
        </text>

        {/* Missing sensor gaps / pending backfill shaded bands (start, interior, or end of window) */}
        {highlightedGaps.map((gap) => {
          const interior = gap.location === 'interior';
          const bandStart = gap.startOffsetMin - (interior ? 5 : 0);
          const bandEnd = gap.endOffsetMin + (interior ? 5 : 0);
          const x1 = xFor(bandStart);
          const x2 = xFor(bandEnd);
          const bandW = Math.max(14, x2 - x1);
          const labelText = isPendingBackfill ? 'Waiting for readings' : gap.durationMin + ' min gap';
          // Clamp label anchor inside SVG horizontal plot bounds so boundary labels never clip
          const centerX = x1 + bandW / 2;
          const nearLeft = centerX < padLeft + 95;
          const nearRight = centerX > width - padRight - 130;
          const labelX = nearLeft ? x1 : nearRight ? x2 - 68 : centerX;
          const textAnchor = nearLeft ? 'start' : nearRight ? 'end' : 'middle';

          return (
            <g key={`${gap.arm}-${gap.location}-${gap.startOffsetMin}-${gap.endOffsetMin}`}>
              <rect
                x={x1}
                y={padTop}
                width={bandW}
                height={plotH}
                fill="url(#gapHatch)"
                stroke="#F28B82"
                strokeDasharray="4 3"
                strokeWidth="1"
              />
              <text
                x={labelX}
                y={padTop - 12}
                textAnchor={textAnchor}
                fill="#FAD2CE"
                fontSize="15"
                fontWeight="600"
                fontFamily="Geist Sans, sans-serif"
              >
                {labelText}
              </text>
            </g>
          );
        })}

        {/* X-axis ticks */}
        {xTicks.map((tick) => {
          const x = xFor(tick);
          return (
            <g key={tick}>
              <line
                x1={x}
                x2={x}
                y1={height - padBottom}
                y2={height - padBottom + 5}
                stroke="#4F5755"
                strokeWidth="1"
              />
              <text
                x={x}
                y={height - padBottom + 20}
                textAnchor="middle"
                fill="#B4BEBB"
                fontSize="15"
                fontFamily="Geist Mono, monospace"
              >
                {tick > 0 ? `+${tick}m` : `${tick}m`}
              </text>
            </g>
          );
        })}

        {/* Control trace (Seated) — dashed light line + hollow markers */}
        {controlSegments.map((d, idx) => (
          <path
            key={`ctrl-${idx}`}
            d={d}
            fill="none"
            stroke="#D5DCDA"
            strokeWidth="2.1"
            strokeDasharray="6 4"
            strokeLinejoin="round"
          />
        ))}
        {pair.control.trace.map((pt) =>
          pt.glucoseMgDl !== null ? (
            <circle
              key={`ctrl-pt-${pt.offsetMin}`}
              cx={xFor(pt.offsetMin)}
              cy={yFor(pt.glucoseMgDl)}
              r="2.7"
              fill="#131413"
              stroke="#D5DCDA"
              strokeWidth="1.5"
            />
          ) : null,
        )}

        {/* Treatment trace (Walk) — solid bright teal line + filled markers (broken cleanly across gaps) */}
        {treatmentSegments.map((d, idx) => (
          <path
            key={`walk-${idx}`}
            d={d}
            fill="none"
            stroke="#31D0B4"
            strokeWidth="3.2"
            strokeLinejoin="round"
          />
        ))}
        {pair.treatment.trace.map((pt) =>
          pt.glucoseMgDl !== null ? (
            <circle
              key={`walk-pt-${pt.offsetMin}`}
              cx={xFor(pt.offsetMin)}
              cy={yFor(pt.glucoseMgDl)}
              r="3.1"
              fill="#31D0B4"
            />
          ) : null,
        )}
      </svg>
      <div className="exp-foot">
        {[pair.control, pair.treatment].map((session, i) => (
          <div key={session.sessionId}>
            <b>
              {i === 0 ? 'Seated' : 'Walk'} · {session.sessionDate}
            </b>
            <span>
              {session.sampleCountInWindow}/{session.expectedSamplesInWindow} readings ·{' '}
              {session.maxGapMinutes}m max gap
            </span>
          </div>
        ))}
      </div>
      <details>
        <summary>Trace details · {pair.treatment.mealStartIso.slice(11, 16)} UTC meal</summary>
        {[pair.control, pair.treatment].map((s, i) => (
          <p key={s.sessionId}>
            {i === 0 ? 'Seated' : 'Walk'} · Baseline {s.baselineMgDl ?? '—'} → peak {s.peakMgDl ?? '—'} mg/dL
            · iAUC {s.iauc2hMgDlMin ?? '—'} mg·min/dL · {s.linkedMealCarbsG ?? '—'}g carbs ·{' '}
            {s.mealMatchReason}
          </p>
        ))}
      </details>
    </div>
  );
};
