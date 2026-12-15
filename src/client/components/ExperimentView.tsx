import React, { useEffect, useState } from 'react';
import type { ExperimentAnalysis, WeeklySummary } from '../../shared/types.js';
import './experiment.css';
import { CgmTraceChart } from './CgmTraceChart';

interface Props {
  experiment: ExperimentAnalysis;
  weeklySummary: WeeklySummary;
  busy: boolean;
  onSimulateDelay: () => Promise<void>;
  onDeliverBackfill: () => Promise<void>;
  onSimulateStartBoundaryGap: () => Promise<void>;
  onNavigateTab: (tab: 'experiment' | 'labs' | 'ai') => void;
}

export const ExperimentView: React.FC<Props> = ({
  experiment,
  weeklySummary,
  busy,
  onSimulateDelay,
  onDeliverBackfill,
  onSimulateStartBoundaryGap,
  onNavigateTab,
}) => {
  const [selectedPairId, setSelectedPairId] = useState<string>('pair_2');
  const [showRules, setShowRules] = useState<boolean>(false);

  const repeat = experiment.pairs.find((p) => p.pairNumber === 4);
  useEffect(() => {
    setSelectedPairId(repeat?.pairId ?? 'pair_2');
  }, [repeat?.pairId, repeat?.status]);

  const selectedPair = experiment.pairs.find((p) => p.pairId === selectedPairId) ?? experiment.pairs[0];

  const verdictPillClass =
    experiment.status === 'OBSERVED_DIFFERENCE'
      ? 'status-ok'
      : experiment.status === 'PENDING_BACKFILL'
        ? 'status-warn'
        : 'status-block';

  const verdictLabel =
    experiment.status === 'OBSERVED_DIFFERENCE'
      ? 'Observed difference'
      : experiment.status === 'PENDING_BACKFILL'
        ? 'Waiting for readings'
        : 'Inconclusive';

  const diff = selectedPair?.observedPeakDeltaDiffMgDl ?? selectedPair?.apparentPeakDeltaDiffMgDl;
  const gap = selectedPair
    ? Math.max(selectedPair.control.maxGapMinutes, selectedPair.treatment.maxGapMinutes)
    : 0;
  const pending = selectedPair?.status === 'PENDING_BACKFILL';
  const excluded = selectedPair?.status === 'EXCLUDED';
  const gapExceeded = gap > experiment.plan.rules.maxGapMinutesInWindow;
  const pairTitle = pending
    ? 'Waiting for Apple Health'
    : excluded
      ? gapExceeded
        ? gap + '-minute gap'
        : 'Outside the protocol'
      : 'Included in comparison';

  return (
    <section className="exp" aria-labelledby="exp-heading">
      <div className="exp-header">
        <div>
          <h1 id="exp-heading">After lunch · Walk vs. seated</h1>
          <p>Same grain bowl, two routines. Compare the peak rise in glucose over two hours.</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setShowRules((v) => !v)}
          aria-expanded={showRules}
        >
          {showRules ? 'Hide protocol' : 'View protocol'}
        </button>
      </div>
      {showRules && (
        <>
          <p>
            {experiment.plan.mealTemplate} · {experiment.plan.question}
          </p>
          {/* Pre-registered experiment plan defined BEFORE results */}
          <dl className="protocol-grid" aria-label="Saved experiment plan">
            <div className="protocol-item">
              <dt>Comparison Arms</dt>
              <dd>
                {experiment.plan.controlLabel} vs. {experiment.plan.treatmentLabel}
              </dd>
            </div>
            <div className="protocol-item">
              <dt>Window &amp; Metric</dt>
              <dd className="tabular">
                0–{experiment.plan.rules.comparisonWindowMinutes} min · {experiment.plan.primaryMetricLabel}
              </dd>
            </div>
            <div className="protocol-item">
              <dt>Pair Eligibility</dt>
              <dd className="tabular">
                ≥{experiment.plan.rules.minValidPairs} valid pairs · gap ≤
                {experiment.plan.rules.maxGapMinutesInWindow}m · ≥{experiment.plan.rules.minSamplesInWindow}
                /25 samples
              </dd>
            </div>
            <div className="protocol-item">
              <dt>Simulated CGM Route</dt>
              <dd>Dexcom G6 via Apple Health (~3h route-specific delay)</dd>
            </div>
          </dl>

          {showRules && (
            <div className="panel-muted" style={{ marginBottom: '20px' }}>
              <h2 className="panel-title">Eligibility rules</h2>
              <p className="panel-desc">
                Computed deterministically from raw timestamped SQLite CGM samples and active meal logs.
              </p>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>Threshold</th>
                      <th>Rationale</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Baseline window</td>
                      <td className="mono">-15 to 0 min</td>
                      <td>Mean of delivered readings immediately preceding the active meal timestamp.</td>
                    </tr>
                    <tr>
                      <td>Comparison window</td>
                      <td className="mono">0 to +120 min</td>
                      <td>Evaluates 2h Peak Delta (mg/dL) and positive trapezoidal iAUC (mg·min/dL).</td>
                    </tr>
                    <tr>
                      <td>Max contiguous gap</td>
                      <td className="mono">&le; 15 min</td>
                      <td>
                        Evaluated at the start boundary, between readings, and at the end boundary of 0–120
                        min to prevent missing readings from biasing peak metrics.
                      </td>
                    </tr>
                    <tr>
                      <td>Minimum sample coverage</td>
                      <td className="mono">&ge; 20 / 25 samples</td>
                      <td>Requires 80% 5-minute coverage across the post-meal window.</td>
                    </tr>
                    <tr>
                      <td>Apple Health route delay</td>
                      <td className="mono">~180 min (route-specific)</td>
                      <td>
                        Treated specifically as a Dexcom G6 via Apple Health delay; marks session
                        &ldquo;Pending backfill&rdquo; until readings arrive.
                      </td>
                    </tr>
                    <tr>
                      <td>Same-meal comparability</td>
                      <td className="mono">
                        {experiment.plan.rules.templateTargetCarbsG}g ± {experiment.plan.rules.maxCarbDeltaG}g
                        carbs · {experiment.plan.rules.templateTargetCalories} ±{' '}
                        {experiment.plan.rules.maxCalorieDeltaKcal} kcal
                      </td>
                      <td>
                        Verifies structured meal template identity and aggregated composition across active
                        split entries; excludes off-protocol meals, material composition changes, or sessions
                        with insufficient meal evidence while allowing label-only edits on a matched meal.
                      </td>
                    </tr>
                    <tr>
                      <td>Minimum valid pairs</td>
                      <td className="mono">&ge; 3 pairs</td>
                      <td>
                        Withholds a verdict (&ldquo;Inconclusive&rdquo;) until at least 3 eligible pairs
                        complete.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      <div className="exp-grid">
        <div className="exp-charts">
          <div role="group" aria-label="Select a pair" className="exp-picker">
            {experiment.pairs.map((pair) => (
              <button
                type="button"
                key={pair.pairId}
                data-testid={'exp-pair-' + pair.pairNumber}
                aria-pressed={pair.pairId === selectedPair.pairId}
                onClick={() => setSelectedPairId(pair.pairId)}
              >
                Pair {pair.pairNumber}
                <small data-condition={pair.status}>
                  {pair.status === 'INCLUDED'
                    ? 'Included'
                    : pair.status === 'PENDING_BACKFILL'
                      ? 'Waiting'
                      : 'Excluded'}
                </small>
              </button>
            ))}
          </div>
          {selectedPair && (
            <CgmTraceChart
              pair={selectedPair}
              controlLabel={experiment.plan.controlLabel}
              treatmentLabel={experiment.plan.treatmentLabel}
              maxGap={experiment.plan.rules.maxGapMinutesInWindow}
            />
          )}
        </div>
        <aside className="exp-aside" aria-live="polite">
          <div className="panel" data-testid="exp-verdict">
            <div className="exp-label">
              Experiment result <span className={'status-pill ' + verdictPillClass}>{verdictLabel}</span>
            </div>
            <h2>
              {experiment.meanPairedDiffMgDl === null
                ? experiment.validPairCount + ' of ' + experiment.requiredPairCount + ' valid pairs'
                : experiment.meanPairedDiffMgDl + ' mg/dL'}
            </h2>
            <p>
              {experiment.meanPairedDiffMgDl === null
                ? 'The saved protocol requires ' +
                  experiment.requiredPairCount +
                  ' complete pairs. The average stays hidden until then.'
                : 'Average difference in peak rise across ' +
                  experiment.validPairCount +
                  ' matched pairs. A personal observation only.'}
            </p>
            <div className="exp-count">
              {experiment.validPairCount} included　·　{experiment.excludedPairCount} excluded　·　
              {experiment.pendingPairCount} waiting
            </div>
          </div>
          {selectedPair && (
            <div className="panel exp-case" data-condition={selectedPair.status}>
              <div className="exp-label">
                Pair {selectedPair.pairNumber} · {pending ? 'Pending' : excluded ? 'Excluded' : 'Included'}
              </div>
              <h3>{pairTitle}</h3>
              <p>
                {pending ? (
                  'This simulated Dexcom G6 route has a three-hour delay. Check again when the readings arrive.'
                ) : excluded && gapExceeded ? (
                  <>
                    The limit is {experiment.plan.rules.maxGapMinutesInWindow} minutes.{' '}
                    {diff != null && (
                      <>
                        The apparent <b>{diff} mg/dL</b> difference could reflect missing readings.
                      </>
                    )}
                  </>
                ) : excluded ? (
                  selectedPair.reason
                ) : (
                  <>
                    Peak rise differed by <b>{diff} mg/dL</b>. The meals match and both traces meet the
                    coverage rules.
                  </>
                )}
              </p>
              {selectedPair.pairNumber === 3 && (
                <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('ai')}>
                  Inspect meal log
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
      <div className="exp-controls" aria-label="Demo simulation controls for Experiment Review">
        <strong>Simulate pair 4</strong>
        <button
          type="button"
          data-testid="exp-delay"
          className={repeat ? 'btn btn-secondary' : 'btn btn-primary'}
          disabled={busy}
          onClick={onSimulateDelay}
        >
          Simulate delay
        </button>
        <button
          type="button"
          data-testid="exp-deliver"
          className={repeat?.status === 'PENDING_BACKFILL' ? 'btn btn-primary' : 'btn btn-secondary'}
          disabled={busy}
          onClick={onDeliverBackfill}
        >
          Deliver readings
        </button>
        <button
          type="button"
          data-testid="exp-start-gap"
          className="btn btn-secondary"
          disabled={busy}
          onClick={onSimulateStartBoundaryGap}
        >
          Simulate start gap
        </button>
        <button
          type="button"
          data-testid="exp-review"
          className="btn btn-dark"
          onClick={() => onNavigateTab('ai')}
        >
          Review meal edit →
        </button>
      </div>
      <details className="exp-more">
        <summary>All pairs, calculations &amp; weekly summary</summary>
        <h2 className="panel-title">{experiment.headline}</h2>
        <p>{experiment.explanation}</p>
        <p>{experiment.nextAction}</p>
        <p>{selectedPair?.reason}</p>
        {/* Quantitative Evidence Strip */}
        <div className="metric-strip" aria-label="Experiment summary metrics">
          <div className="metric-cell">
            <div className="metric-label">Valid Pairs</div>
            <div className="metric-value tabular">
              {experiment.validPairCount} / {experiment.requiredPairCount}
            </div>
            <div className="metric-sub tabular">
              {experiment.excludedPairCount} excluded · {experiment.pendingPairCount} pending
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">Observed Paired Difference</div>
            <div className="metric-value tabular">
              {experiment.meanPairedDiffMgDl !== null
                ? `${experiment.meanPairedDiffMgDl > 0 ? '+' : ''}${experiment.meanPairedDiffMgDl} mg/dL`
                : 'Withheld'}
            </div>
            <div className="metric-sub tabular">
              {experiment.meanRelativeChangePct !== null
                ? `${experiment.meanRelativeChangePct}% vs. seated mean`
                : 'Requires ≥3 eligible pairs'}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">Spread Across Valid Pairs</div>
            <div className="metric-value tabular">
              {experiment.spreadMinMgDl !== null && experiment.spreadMaxMgDl !== null
                ? `${experiment.spreadMinMgDl} to ${experiment.spreadMaxMgDl}`
                : '—'}
            </div>
            <div className="metric-sub tabular">
              {experiment.medianPairedDiffMgDl !== null
                ? `Median ${experiment.medianPairedDiffMgDl} mg/dL`
                : 'Descriptive range (mg/dL)'}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">Linked Weekly Summary</div>
            <div className="metric-value tabular">{weeklySummary.meanZoneScore} / 10</div>
            <div className="metric-sub tabular">
              {weeklySummary.activeMealCount} meals ({weeklySummary.potentialDuplicateCount} possible
              duplicates)
            </div>
          </div>
        </div>

        {/* Paired Sessions Table */}
        <div className="panel">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              gap: '12px',
              flexWrap: 'wrap',
              marginBottom: '12px',
            }}
          >
            <div>
              <h2 className="panel-title">Paired Sessions ({experiment.pairs.length})</h2>
              <p className="panel-desc" style={{ marginBottom: 0 }}>
                Select any pair to inspect its underlying CGM traces, gap boundaries, and meal anchor.
              </p>
            </div>
            {experiment.supportingPairIds.length > 0 && (
              <span className="mono" style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                Supporting: {experiment.supportingPairIds.join(', ')}
              </span>
            )}
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Pair</th>
                  <th>Eligibility</th>
                  <th>Seated Peak Δ</th>
                  <th>Walk Peak Δ</th>
                  <th>Paired Diff</th>
                  <th>Coverage / Note</th>
                </tr>
              </thead>
              <tbody>
                {experiment.pairs.map((pair) => {
                  const isSelected = pair.pairId === selectedPair?.pairId;
                  const badgeClass =
                    pair.status === 'INCLUDED'
                      ? 'status-ok'
                      : pair.status === 'PENDING_BACKFILL'
                        ? 'status-warn'
                        : 'status-block';
                  const isMealExclusion =
                    pair.status === 'EXCLUDED' &&
                    (pair.control.status === 'EXCLUDED_MEAL_MISMATCH' ||
                      pair.treatment.status === 'EXCLUDED_MEAL_MISMATCH' ||
                      pair.reason.includes('same-meal protocol'));
                  const badgeText =
                    pair.status === 'INCLUDED'
                      ? 'Included'
                      : pair.status === 'PENDING_BACKFILL'
                        ? 'Waiting for readings'
                        : isMealExclusion
                          ? 'Excluded (meal)'
                          : 'Excluded (gap)';
                  return (
                    <tr
                      key={pair.pairId}
                      className={`selectable ${isSelected ? 'selected-row' : ''}`}
                      onClick={() => setSelectedPairId(pair.pairId)}
                    >
                      <td>
                        <button
                          type="button"
                          onClick={() => setSelectedPairId(pair.pairId)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            textAlign: 'left',
                            cursor: 'pointer',
                            fontWeight: 600,
                          }}
                        >
                          {pair.label}
                        </button>
                        {pair.pairId === 'pair_3' && (
                          <div style={{ fontSize: '11.5px', color: 'var(--accent-teal)' }}>
                            Linked to Aug 21 meal log ({pair.treatment.mealStartIso.slice(11, 16)} UTC)
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`status-pill ${badgeClass}`}>{badgeText}</span>
                      </td>
                      <td className="mono">
                        {pair.control.peakDeltaMgDl !== null ? `+${pair.control.peakDeltaMgDl} mg/dL` : '—'}
                      </td>
                      <td className="mono">
                        {pair.treatment.peakDeltaMgDl !== null
                          ? `+${pair.treatment.peakDeltaMgDl} mg/dL`
                          : '—'}
                      </td>
                      <td className="mono">
                        {pair.observedPeakDeltaDiffMgDl !== null ? (
                          <strong>
                            {pair.observedPeakDeltaDiffMgDl > 0 ? '+' : ''}
                            {pair.observedPeakDeltaDiffMgDl} mg/dL
                          </strong>
                        ) : pair.apparentPeakDeltaDiffMgDl !== null ? (
                          <span style={{ color: 'var(--status-block-ink)' }}>
                            Withheld (apparent {pair.apparentPeakDeltaDiffMgDl} mg/dL)
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', maxWidth: '310px' }}>
                        {pair.status === 'INCLUDED'
                          ? `${pair.treatment.sampleCountInWindow}/25 samples · ${pair.treatment.maxGapMinutes}m max gap`
                          : pair.reason}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </section>
  );
};
