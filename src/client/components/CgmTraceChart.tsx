import React from 'react';
import type { ComputedExperimentPair, SessionTracePoint } from '../../shared/types.js';

interface Props {
  pair: ComputedExperimentPair;
  controlLabel: string;
  treatmentLabel: string;
}

function buildSegments(
  points: SessionTracePoint[],
  xFor: (offset: number) => number,
  yFor: (mgdl: number) => number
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

export const CgmTraceChart: React.FC<Props> = ({
  pair,
  controlLabel,
  treatmentLabel,
}) => {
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

  const xFor = (offset: number) =>
    padLeft + ((offset - minOffset) / (maxOffset - minOffset)) * plotW;
  const yFor = (mgdl: number) =>
    padTop + ((maxY - mgdl) / (maxY - minY)) * plotH;

  const xTicks = [-15, 0, 30, 60, 90, 120];
  const yTicks = [80, 100, 120, 140];

  const controlSegments = buildSegments(pair.control.trace, xFor, yFor);
  const treatmentSegments = buildSegments(pair.treatment.trace, xFor, yFor);

  const isPendingBackfill =
    pair.treatment.status === 'PENDING_BACKFILL' || pair.control.status === 'PENDING_BACKFILL';
  const highlightedGaps = [
    ...pair.treatment.gaps.map((g) => ({ ...g, arm: 'Walk' as const })),
    ...pair.control.gaps.map((g) => ({ ...g, arm: 'Seated' as const })),
  ].filter((g) => isPendingBackfill || g.durationMin > 15);

  // Find last present points for direct end-of-line series labels
  const lastControl = [...pair.control.trace]
    .reverse()
    .find((p) => p.glucoseMgDl !== null);
  const lastTreatment = [...pair.treatment.trace]
    .reverse()
    .find((p) => p.glucoseMgDl !== null);

  return (
    <div className="panel-dark">
      <div className="chart-header">
        <div>
          <h3 className="panel-title" style={{ color: '#FFFFFF' }}>
            {pair.label} — Timestamped CGM Traces (5-min intervals)
          </h3>
          <p className="panel-desc" style={{ marginBottom: 0 }}>
            Control ({pair.control.sessionDate}) vs. Walk ({pair.treatment.sessionDate}, anchor{' '}
            <span className="mono">{pair.treatment.mealStartIso.slice(11, 16)} UTC</span>)
          </p>
        </div>

        <div className="chart-legend" aria-label="Chart series legend">
          <span className="legend-item" style={{ color: '#FFFFFF' }}>
            <span className="legend-swatch solid-teal" aria-hidden="true" />
            <span>{treatmentLabel} (solid)</span>
          </span>
          <span className="legend-item" style={{ color: '#D5DCDA' }}>
            <span className="legend-swatch dashed-light" aria-hidden="true" />
            <span>{controlLabel} (dashed)</span>
          </span>
          {(highlightedGaps.length > 0 || isPendingBackfill) && (
            <span className="legend-item" style={{ color: '#F6B8B3' }}>
              <span className="legend-swatch gap-band" aria-hidden="true" />
              <span>{isPendingBackfill ? 'Pending Apple Health backfill' : 'Missing sensor gap (>15m)'}</span>
            </span>
          )}
        </div>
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
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#2A2E2D"
                strokeWidth="1"
              />
              <text
                x={padLeft - 10}
                y={y + 4}
                textAnchor="end"
                fill="#B4BEBB"
                fontSize="11.5"
                fontFamily="Geist Mono, monospace"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Y-axis unit label */}
        <text
          x={padLeft - 10}
          y={16}
          textAnchor="start"
          fill="#B4BEBB"
          fontSize="11"
          fontFamily="Geist Sans, sans-serif"
        >
          Glucose (mg/dL)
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
          x={xFor(0) + 4}
          y={padTop + 12}
          fill="#B4BEBB"
          fontSize="10.5"
          fontFamily="Geist Sans, sans-serif"
        >
          Meal start (0m)
        </text>

        {/* Missing sensor gaps / pending backfill shaded bands (start, interior, or end of window) */}
        {highlightedGaps.map((gap) => {
          const bandStart =
            gap.location === 'start' || gap.location === 'full_window'
              ? gap.startOffsetMin
              : gap.location === 'end'
                ? gap.startOffsetMin
                : gap.startOffsetMin - 2.5;
          const bandEnd =
            gap.location === 'start' || gap.location === 'end' || gap.location === 'full_window'
              ? gap.endOffsetMin
              : Math.min(maxOffset, gap.endOffsetMin + 2.5);

          const x1 = xFor(bandStart);
          const x2 = xFor(bandEnd);
          const bandW = Math.max(14, x2 - x1);
          const startLbl = gap.startOffsetMin === 0 ? '0m' : `+${gap.startOffsetMin}m`;
          const endLbl = `+${gap.endOffsetMin}m`;
          const labelText = isPendingBackfill
            ? `Pending Apple Health backfill (${startLbl}..${endLbl} · ${gap.durationMin}m)`
            : gap.location === 'start'
              ? `Start gap (${startLbl}..${endLbl} · ${gap.durationMin}m)`
              : gap.location === 'end'
                ? `End gap (${startLbl}..${endLbl} · ${gap.durationMin}m)`
                : `Sensor gap (${startLbl}..${endLbl} · ${gap.durationMin}m)`;

          // Clamp label anchor inside SVG horizontal plot bounds so boundary labels never clip
          const centerX = x1 + bandW / 2;
          const nearLeft = centerX < padLeft + 95;
          const nearRight = centerX > width - padRight - 105;
          const labelX = nearLeft ? x1 : nearRight ? x2 : centerX;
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
                y={padTop - 8}
                textAnchor={textAnchor}
                fill="#FAD2CE"
                fontSize="11"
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
                fontSize="11.5"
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
          ) : null
        )}

        {/* Treatment trace (Walk) — solid bright teal line + filled markers (broken cleanly across gaps) */}
        {treatmentSegments.map((d, idx) => (
          <path
            key={`walk-${idx}`}
            d={d}
            fill="none"
            stroke="#31D0B4"
            strokeWidth="2.6"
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
          ) : null
        )}

        {/* Direct peak annotations */}
        {pair.control.peakMgDl !== null && (
          <text
            x={xFor(40)}
            y={Math.max(padTop + 26, yFor(pair.control.peakMgDl) - 8)}
            textAnchor="middle"
            fill="#E4ECEA"
            fontSize="11"
            fontFamily="Geist Mono, monospace"
          >
            Seated peak {pair.control.peakMgDl} (+{pair.control.peakDeltaMgDl})
          </text>
        )}

        {lastControl && lastControl.glucoseMgDl !== null && (
          <text
            x={xFor(lastControl.offsetMin) - 4}
            y={yFor(lastControl.glucoseMgDl) - 8}
            textAnchor="end"
            fill="#D5DCDA"
            fontSize="10.5"
            fontWeight="600"
          >
            Seated
          </text>
        )}

        {lastTreatment && lastTreatment.glucoseMgDl !== null && (
          <text
            x={xFor(lastTreatment.offsetMin) - 4}
            y={yFor(lastTreatment.glucoseMgDl) + 15}
            textAnchor="end"
            fill="#31D0B4"
            fontSize="10.5"
            fontWeight="600"
          >
            Walk
          </text>
        )}
      </svg>

      {/* Trace footer stats */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '12px',
          marginTop: '14px',
          paddingTop: '14px',
          borderTop: '1px solid #2A2E2D',
          fontSize: '12.5px',
        }}
      >
        <div>
          <div style={{ color: '#B4BEBB' }}>Seated arm ({pair.control.sessionDate})</div>
          <div className="mono" style={{ color: '#FFFFFF', marginTop: '2px' }}>
            Base {pair.control.baselineMgDl ?? '—'} → Peak {pair.control.peakMgDl ?? '—'} (
            {pair.control.peakDeltaMgDl !== null ? `+${pair.control.peakDeltaMgDl}` : '—'} mg/dL)
          </div>
          <div style={{ color: '#B4BEBB', fontSize: '11.5px' }}>
            Coverage {pair.control.sampleCountInWindow}/{pair.control.expectedSamplesInWindow} pts ·
            Max gap {pair.control.maxGapMinutes}m
          </div>
        </div>
        <div>
          <div style={{ color: '#B4BEBB' }}>Walk arm ({pair.treatment.sessionDate})</div>
          <div className="mono" style={{ color: '#31D0B4', marginTop: '2px' }}>
            Base {pair.treatment.baselineMgDl ?? '—'} → Peak {pair.treatment.peakMgDl ?? '—'} (
            {pair.treatment.peakDeltaMgDl !== null ? `+${pair.treatment.peakDeltaMgDl}` : '—'} mg/dL)
          </div>
          <div style={{ color: '#B4BEBB', fontSize: '11.5px' }}>
            Coverage {pair.treatment.sampleCountInWindow}/{pair.treatment.expectedSamplesInWindow}{' '}
            pts · Max gap {pair.treatment.maxGapMinutes}m · Meal:{' '}
            {pair.treatment.linkedMealCarbsG !== null
              ? `${pair.treatment.linkedMealCarbsG}g carbs (${pair.treatment.mealMatchStatus})`
              : 'Unlinked'}
          </div>
        </div>
        <div>
          <div style={{ color: '#B4BEBB' }}>Eligibility determination</div>
          <div style={{ color: '#FFFFFF', marginTop: '2px' }}>{pair.reason}</div>
        </div>
      </div>
    </div>
  );
};
