import './changeReview.css';
import React, { useEffect, useState } from 'react';
import type { AiReviewState, ExperimentAnalysis } from '../../shared/types.js';

interface Props {
  aiReview: AiReviewState;
  experiment: ExperimentAnalysis;
  busy: boolean;
  feedback: { tone: 'ok' | 'error' | 'warn'; text: string } | null;
  onApplyProposal: (proposalId: string, proposalHash: string, idempotencyKey: string) => Promise<void>;
  onRefreshProposal: (proposalId: string) => Promise<void>;
  onUndoProposal: (
    proposalId: string,
    opts?: {
      resolution?: 'keep_merged' | 'force_restore_pre_merge';
      conflictHash?: string | null;
      expectedVersions?: Record<string, number> | null;
    },
  ) => Promise<void>;
  onUpdateMealLog: (
    mealId: string,
    patch: {
      title?: string;
      mealTemplateId?: string | null;
      calories?: number;
      carbsG?: number;
      notes?: string;
    },
  ) => Promise<void>;
  onRunMcpClientPropose: () => Promise<void>;
  onNavigateTab: (tab: 'experiment' | 'labs' | 'ai') => void;
}

export const AiChangeReviewView: React.FC<Props> = ({
  aiReview,
  experiment,
  busy,
  feedback,
  onApplyProposal,
  onRefreshProposal,
  onUndoProposal,
  onUpdateMealLog,
  onRunMcpClientPropose,
  onNavigateTab,
}) => {
  const activeProposal =
    aiReview.proposals.find((p) => p.status !== 'SUPERSEDED') ?? aiReview.proposals[0] ?? null;

  const primaryMeal = aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a');
  const duplicateMeal = aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b');
  const pair3 = experiment.pairs.find((p) => p.pairId === 'pair_3');

  const [editTitle, setEditTitle] = useState(primaryMeal?.title ?? '');
  const [editTemplate, setEditTemplate] = useState<string>(primaryMeal?.mealTemplateId ?? '');
  const [editCalories, setEditCalories] = useState(String(primaryMeal?.calories ?? 440));
  const [editCarbs, setEditCarbs] = useState(String(primaryMeal?.carbsG ?? 34));
  const [editNotes, setEditNotes] = useState(primaryMeal?.notes ?? '');

  useEffect(() => {
    if (primaryMeal) {
      setEditTitle(primaryMeal.title);
      setEditTemplate(primaryMeal.mealTemplateId ?? '');
      setEditCalories(String(primaryMeal.calories));
      setEditCarbs(String(primaryMeal.carbsG));
      setEditNotes(primaryMeal.notes);
    }
  }, [
    primaryMeal?.id,
    primaryMeal?.recordVersion,
    primaryMeal?.title,
    primaryMeal?.mealTemplateId,
    primaryMeal?.calories,
    primaryMeal?.carbsG,
    primaryMeal?.notes,
  ]);

  const handleSaveManualEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!primaryMeal) return;
    const calNum = Number.parseInt(editCalories, 10);
    const carbsNum = Number.parseInt(editCarbs, 10);
    const currentTpl = primaryMeal.mealTemplateId ?? '';
    const templateChanged = editTemplate !== currentTpl;
    await onUpdateMealLog(primaryMeal.id, {
      title: editTitle.trim() || primaryMeal.title,
      ...(templateChanged ? { mealTemplateId: editTemplate === '' ? null : editTemplate } : {}),
      calories: Number.isFinite(calNum) ? calNum : primaryMeal.calories,
      carbsG: Number.isFinite(carbsNum) ? carbsNum : primaryMeal.carbsG,
      notes: editNotes,
    });
  };

  const proposal = activeProposal;
  const impact = proposal?.impactPreview;
  const pending = proposal?.status === 'PENDING_REVIEW';
  const stale = pending && proposal.isStale;
  const applied = proposal?.status === 'APPLIED';
  const conflict = proposal?.status === 'UNDO_CONFLICT';
  const outcome = proposal?.undoOutcome;
  const primary = proposal?.beforePrimary;
  const side = proposal?.beforeDuplicate;
  const combined = proposal?.proposedMerged;
  const weekly = aiReview.weeklySummary;
  const status = stale
    ? 'Outdated preview'
    : pending
      ? 'Awaiting review'
      : conflict
        ? 'Undo paused'
        : proposal?.status === 'UNDONE'
          ? 'Merge undone'
          : applied
            ? 'Merged'
            : 'No pending change';
  const apply = () =>
    proposal && onApplyProposal(proposal.id, proposal.proposalHash, proposal.idempotencyKey);
  const latestNote = 'Picked up the dressing separately.';
  const signed = (v: number | null | undefined) => (v == null ? '—' : (v > 0 ? '+' : '') + String(v));
  const tag = conflict || stale ? 'status-block' : pending ? 'status-warn' : 'status-ok';
  const updateMeal = (part: 'notes' | 'calories') => {
    if (!primaryMeal) return;
    return onUpdateMealLog(
      primaryMeal.id,
      part === 'notes'
        ? { notes: primaryMeal.notes === latestNote ? 'Saved my note after merging.' : latestNote }
        : { calories: primaryMeal.calories + 10 },
    );
  };

  return (
    <section className="log-review" aria-labelledby="ai-heading">
      <div className="lr-head">
        <div>
          <h1 id="ai-heading" className="screen-title">
            Review a lunch merge
          </h1>
          <p className="screen-subtitle">
            Aug 21 · Two entries, 14 minutes apart. Check the totals and timing before merging.
          </p>
        </div>
        <div className="row-wrap">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || duplicateMeal?.status === 'merged'}
            onClick={onRunMcpClientPropose}
            data-testid="log-propose"
          >
            Propose via MCP
          </button>
          {pending &&
            proposal &&
            (stale ? (
              <>
                <button
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={apply}
                  data-testid="log-stale"
                >
                  Test stale approval
                </button>
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => onRefreshProposal(proposal.id)}
                  data-testid="log-refresh"
                >
                  Refresh preview
                </button>
              </>
            ) : (
              <button className="btn btn-primary" disabled={busy} onClick={apply} data-testid="log-apply">
                Approve merge
              </button>
            ))}
          {applied && proposal && (
            <>
              <button className="btn btn-secondary" disabled={busy} onClick={apply}>
                Retry apply
              </button>
              <button
                className="btn btn-dark"
                disabled={busy}
                onClick={() => onUndoProposal(proposal.id)}
                data-testid="log-undo"
              >
                Undo merge
              </button>
            </>
          )}
        </div>
      </div>
      {feedback && (
        <div role="status" className={'inline-feedback ' + feedback.tone}>
          {feedback.text}
        </div>
      )}
      {proposal && impact && primary && side && combined ? (
        <div className="lr-grid">
          <article className="lr-entries">
            <div className="lr-line">
              <h2>Meal log</h2>
              <span className={'status-pill ' + tag}>{status}</span>
            </div>
            {stale && (
              <p className="lr-alert">
                This preview used{' '}
                {proposal.staleConflicts
                  .map((c) => 'v' + c.expectedVersion + ' (now v' + c.currentVersion + ')')
                  .join(', ')}
                . Refresh to include the latest edits.
              </p>
            )}
            <div className="lr-fields">
              <div className="lr-caption">
                <span>Time · UTC</span>
                <span>Original entries</span>
                <span>Energy</span>
                <span>Carbs</span>
              </div>
              {[primary, side].map((meal) => (
                <div key={meal.id}>
                  <span>{meal.loggedAtIso.slice(11, 16)}</span>
                  <b>{meal.title.split(' (')[0]}</b>
                  <span>{meal.calories} kcal</span>
                  <span>{meal.carbsG} g</span>
                </div>
              ))}
              <div className="lr-merged">
                <span>{combined.loggedAtIso.slice(11, 16)}</span>
                <b>{pending ? 'Proposed lunch' : 'Reviewed lunch'}</b>
                <span>{combined.calories} kcal</span>
                <span>{combined.carbsG} g</span>
              </div>
            </div>
            <p className="lr-note">
              The two entries add up to {primary.calories + side.calories} kcal. Moving the start to{' '}
              {combined.loggedAtIso.slice(11, 16)} UTC shifts the two-hour comparison window.
            </p>
            {primaryMeal && (
              <div className="lr-current">
                <b>Saved note · v{primaryMeal.recordVersion}</b>
                <span>{primaryMeal.notes || 'No note yet'}</span>
              </div>
            )}
          </article>
          <aside className="lr-impact">
            <div className="lr-line">
              <h2>{pending ? 'Impact preview' : 'Reviewed impact'}</h2>
              <button onClick={() => onNavigateTab('experiment')}>Experiment ↗</button>
            </div>
            <div className="lr-number">
              <small>Pair 3 · Walk peak change</small>
              <strong>
                {signed(impact.pairBeforePeakDeltaMgDl)} <i>→</i>{' '}
                <em>{signed(impact.pairAfterPeakDeltaMgDl)}</em> <sub>mg/dL</sub>
              </strong>
            </div>
            <div className="lr-line">
              <span>Paired difference</span>
              <b>
                {signed(impact.pairBeforeDiffMgDl)} → {signed(impact.pairAfterDiffMgDl)} mg/dL
              </b>
            </div>
            <div className="lr-line">
              <span>Weekly meals</span>
              <b>
                {impact.weeklyBeforeActiveMeals} → {impact.weeklyAfterActiveMeals}
              </b>
            </div>
            <div className="lr-line">
              <span>Average carbs</span>
              <b>
                {impact.weeklyBeforeAvgCarbsG} → {impact.weeklyAfterAvgCarbsG} g
              </b>
            </div>
            <div className="lr-line">
              <span>Mean zone score</span>
              <b>
                {impact.weeklyBeforeZoneScore} → {impact.weeklyAfterZoneScore} / 10
              </b>
            </div>
          </aside>
        </div>
      ) : (
        <div className="panel">Select Propose via MCP to review a local merge.</div>
      )}
      <div className="lr-live">
        <div>
          <b>Current records</b>
          <span>
            {weekly.activeMealCount} meals · {weekly.totalCalories.toLocaleString()} kcal · Pair 3 peak{' '}
            {signed(pair3?.treatment.peakDeltaMgDl)} mg/dL
          </span>
        </div>
        {primaryMeal && (
          <div className="row-wrap">
            <button
              className="btn btn-secondary"
              data-testid="log-edit"
              onClick={() => updateMeal('notes')}
              disabled={busy}
            >
              Edit lunch note
            </button>
            <button
              className="btn btn-secondary"
              data-testid="log-calories"
              onClick={() => updateMeal('calories')}
              disabled={busy}
            >
              Edit calories (+10)
            </button>
          </div>
        )}
      </div>
      {outcome && proposal && (
        <div className={'inline-feedback ' + (conflict ? 'error' : 'ok')}>
          <b>
            {conflict
              ? 'The merged values changed. Choose which version to keep.'
              : outcome.status === 'CONFLICT_RESOLVED_KEEP_MERGED'
                ? 'Kept the merged lunch.'
                : outcome.preservedEdits.length
                  ? 'Restored both entries and kept the later edit.'
                  : 'Restored both entries.'}
          </b>
          {outcome.preservedEdits.map((e) => (
            <p key={e.recordId + e.field}>
              {e.field} · {e.preservedValue}
            </p>
          ))}
          {conflict && (
            <>
              {outcome.skippedConflicts.map((c) => (
                <p key={c.recordId + c.field}>
                  {c.field} · After merge {c.postApplyValue} · Now {c.currentValue} · Restore{' '}
                  {c.wouldRestoreToValue}
                </p>
              ))}
              <div className="row-wrap">
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    onUndoProposal(proposal.id, {
                      resolution: 'keep_merged',
                      conflictHash: outcome.conflictHash,
                      expectedVersions: outcome.reviewedVersions,
                    })
                  }
                >
                  Keep merged lunch and edit
                </button>
                <button
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() =>
                    onUndoProposal(proposal.id, {
                      resolution: 'force_restore_pre_merge',
                      conflictHash: outcome.conflictHash,
                      expectedVersions: outcome.reviewedVersions,
                    })
                  }
                >
                  Discard edit and restore both entries
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {proposal && (
        <details>
          <summary>All changes and version history</summary>
          <p>{proposal.rationale}</p>
          <p>
            {weekly.weekLabel} · {weekly.potentialDuplicateCount} potential duplicates ·{' '}
            {weekly.mergedMealCount} merged · {weekly.avgMealCarbsG} g average carbs · {weekly.meanZoneScore}{' '}
            mean zone score · Pair 3 difference {signed(pair3?.observedPeakDeltaDiffMgDl)} mg/dL
          </p>
          <p className="mono">
            {proposal.clientName} · {proposal.proposalHash} ·{' '}
            {Object.entries(proposal.expectedVersions)
              .map(([id, v]) => id + ' v' + v + ' → v' + proposal.currentVersions[id])
              .join(' · ')}
          </p>
          {outcome && <pre>{JSON.stringify(outcome, null, 2)}</pre>}
          <div className="table-wrap" style={{ marginBottom: '16px' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Before</th>
                  <th>Proposed After</th>
                </tr>
              </thead>
              <tbody>
                {activeProposal.fieldDiffs.map((d) => (
                  <tr key={d.field}>
                    <td>
                      <strong>{d.label}</strong>
                    </td>
                    <td style={{ color: 'var(--ink-secondary)' }}>{d.before}</td>
                    <td style={{ color: 'var(--status-ok-ink)', fontWeight: 500 }}>{d.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <details>
        <summary>Manual editor and activity</summary>
        <a className="btn btn-secondary" href="?tab=ai" target="_blank" rel="noopener noreferrer">
          Open second tab
        </a>
        <div className="grid-equal">
          {primaryMeal && (
            <form className="panel" onSubmit={handleSaveManualEdit}>
              <div className="row-wrap" style={{ justifyContent: 'space-between', marginBottom: '6px' }}>
                <h2 className="panel-title">Member Meal Editor ({primaryMeal.id})</h2>
                <span className="status-pill status-neutral mono">
                  v{primaryMeal.recordVersion} · {primaryMeal.updatedBy}
                </span>
              </div>
              <p className="panel-desc">
                Edit this record in a second browser tab while a preview is open (triggers 409 stale block),
                or edit it <em>after</em> applying a merge to verify Undo preserves your manual edit.
              </p>

              <div className="stack-sm">
                <div className="field-group">
                  <label className="field-label" htmlFor="meal-title-input">
                    Meal Title
                  </label>
                  <input
                    id="meal-title-input"
                    className="input-control"
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="meal-template-select">
                    Protocol Meal Template
                  </label>
                  <select
                    id="meal-template-select"
                    className="input-control"
                    value={editTemplate}
                    onChange={(e) => setEditTemplate(e.target.value)}
                  >
                    <option value="tmpl_turkey_avocado_grain_bowl">
                      Turkey Avocado Grain Bowl (Protocol Template)
                    </option>
                    <option value="tmpl_off_protocol">Different / Off-Protocol Meal</option>
                    <option value="">Unclassified (Insufficient Evidence)</option>
                  </select>
                </div>

                <div className="grid-equal" style={{ gap: '10px' }}>
                  <div className="field-group">
                    <label className="field-label" htmlFor="meal-calories-input">
                      Calories (kcal)
                    </label>
                    <input
                      id="meal-calories-input"
                      className="input-control mono"
                      type="number"
                      min={0}
                      max={3000}
                      value={editCalories}
                      onChange={(e) => setEditCalories(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="meal-carbs-input">
                      Carbohydrates (g)
                    </label>
                    <input
                      id="meal-carbs-input"
                      className="input-control mono"
                      type="number"
                      min={0}
                      max={300}
                      value={editCarbs}
                      onChange={(e) => setEditCarbs(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="meal-notes-input">
                    Member Notes
                  </label>
                  <textarea
                    id="meal-notes-input"
                    className="input-control"
                    rows={2}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                  />
                </div>

                <div className="row-wrap" style={{ justifyContent: 'space-between', marginTop: '4px' }}>
                  <span className="mono" style={{ fontSize: '11.5px', color: 'var(--ink-secondary)' }}>
                    Anchor: {primaryMeal.loggedAtIso.slice(11, 16)} UTC
                  </span>
                  <button type="submit" className="btn btn-secondary" disabled={busy}>
                    Save changes
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Recent Version & Concurrency Audit Trail */}
          <div className="panel">
            <h2 className="panel-title">Recent activity</h2>
            <p className="panel-desc">
              Recent proposals, approvals and undo attempts in this local workspace.
            </p>
            <div className="stack-sm">
              {aiReview.auditEvents.slice(0, 7).map((ev) => {
                const evCls =
                  ev.outcome === 'BLOCKED'
                    ? 'status-block'
                    : ev.outcome === 'CONFLICT'
                      ? 'status-warn'
                      : ev.outcome === 'REPLAY'
                        ? 'status-neutral'
                        : 'status-ok';
                return (
                  <div
                    key={ev.id}
                    style={{
                      paddingBottom: '9px',
                      borderBottom: '1px solid var(--border-subtle)',
                      fontSize: '12.5px',
                    }}
                  >
                    <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {ev.action}
                      </span>
                      <span className={`status-pill ${evCls}`}>{ev.outcome}</span>
                    </div>
                    <div style={{ color: 'var(--ink-secondary)', marginTop: '3px' }}>{ev.detail}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </details>
    </section>
  );
};
