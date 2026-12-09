import React, { useEffect, useState } from 'react';
import type { AiReviewState, ExperimentAnalysis } from '../../shared/types.js';

interface Props {
  aiReview: AiReviewState;
  experiment: ExperimentAnalysis;
  busy: boolean;
  feedback: { tone: 'ok' | 'error' | 'warn'; text: string } | null;
  onApplyProposal: (
    proposalId: string,
    proposalHash: string,
    idempotencyKey: string
  ) => Promise<void>;
  onRefreshProposal: (proposalId: string) => Promise<void>;
  onUndoProposal: (
    proposalId: string,
    opts?: {
      resolution?: 'keep_merged' | 'force_restore_pre_merge';
      conflictHash?: string | null;
      expectedVersions?: Record<string, number> | null;
    }
  ) => Promise<void>;
  onUpdateMealLog: (
    mealId: string,
    patch: {
      title?: string;
      mealTemplateId?: string | null;
      calories?: number;
      carbsG?: number;
      notes?: string;
    }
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
      ...(templateChanged
        ? { mealTemplateId: editTemplate === '' ? null : editTemplate }
        : {}),
      calories: Number.isFinite(calNum) ? calNum : primaryMeal.calories,
      carbsG: Number.isFinite(carbsNum) ? carbsNum : primaryMeal.carbsG,
      notes: editNotes,
    });
  };

  const proposalStatusPill = () => {
    if (!activeProposal) return { cls: 'status-neutral', label: 'No proposal' };
    if (activeProposal.status === 'PENDING_REVIEW' && activeProposal.isStale) {
      return { cls: 'status-block', label: 'Stale — Approval Blocked' };
    }
    if (activeProposal.status === 'PENDING_REVIEW') {
      return { cls: 'status-warn', label: 'Pending Member Approval' };
    }
    if (activeProposal.status === 'APPLIED') {
      return { cls: 'status-ok', label: 'Applied Once' };
    }
    if (activeProposal.status === 'UNDO_CONFLICT') {
      return { cls: 'status-block', label: 'Undo Conflict — Action Required' };
    }
    return { cls: 'status-neutral', label: activeProposal.status };
  };

  const pill = proposalStatusPill();

  return (
    <section aria-labelledby="ai-heading">
      <div className="screen-header">
        <div>
          <p className="screen-eyebrow">Connected Assistants · Local MCP Server &amp; Client</p>
          <h1 id="ai-heading" className="screen-title">
            AI Log Change Review
          </h1>
          <p className="screen-subtitle">
            Inspect exact field diffs and downstream Experiment &amp; Weekly Summary recalculations
            before applying connected assistant writes. Stale approvals are rejected with zero
            mutation; Undo preserves later manual edits.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onNavigateTab('experiment')}
        >
          View Pair 3 in Experiment Review
        </button>
      </div>

      {feedback && (
        <div className={`inline-feedback ${feedback.tone}`} role="status" aria-live="polite">
          {feedback.text}
        </div>
      )}

      {/* Live Cross-Screen Recalculation Strip */}
      <div className="metric-strip" aria-label="Live downstream metrics affected by meal merge">
        <div className="metric-cell">
          <div className="metric-label">Experiment Pair 3 Walk Peak Δ</div>
          <div className="metric-value tabular">
            {pair3?.treatment.peakDeltaMgDl !== null && pair3?.treatment.peakDeltaMgDl !== undefined
              ? `+${pair3.treatment.peakDeltaMgDl} mg/dL`
              : '—'}
          </div>
          <div className="metric-sub mono">
            Paired diff:{' '}
            {pair3?.observedPeakDeltaDiffMgDl !== null && pair3?.observedPeakDeltaDiffMgDl !== undefined
              ? `${pair3.observedPeakDeltaDiffMgDl} mg/dL`
              : '—'}
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-label">Weekly Active Meals &amp; Calories</div>
          <div className="metric-value tabular">
            {aiReview.weeklySummary.activeMealCount} ·{' '}
            {aiReview.weeklySummary.totalCalories.toLocaleString()} kcal
          </div>
          <div className="metric-sub tabular">
            {aiReview.weeklySummary.potentialDuplicateCount} duplicate warning ·{' '}
            {aiReview.weeklySummary.mergedMealCount} merged
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-label">Weekly Mean Zone Score</div>
          <div className="metric-value tabular">{aiReview.weeklySummary.meanZoneScore} / 10</div>
          <div className="metric-sub tabular">
            Avg meal carbs: {aiReview.weeklySummary.avgMealCarbsG}g
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-label">Current Meal Record Versions</div>
          <div className="metric-value mono" style={{ fontSize: '16px', paddingTop: '3px' }}>
            a@v{primaryMeal?.recordVersion ?? '?'} · b@v{duplicateMeal?.recordVersion ?? '?'}
          </div>
          <div className="metric-sub">
            {duplicateMeal?.status === 'merged'
              ? 'meal_aug21_b merged into a'
              : 'Both entries currently active'}
          </div>
        </div>
      </div>

      <div className="grid-2">
        {/* Left Column: Active MCP Change Proposal */}
        <div className="stack-md">
          {activeProposal ? (
            <div className="panel">
              <div
                className="row-wrap"
                style={{ justifyContent: 'space-between', marginBottom: '12px' }}
              >
                <div className="row-wrap">
                  <span className={`status-pill ${pill.cls}`}>{pill.label}</span>
                  <span className="mono" style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                    {activeProposal.clientName}
                  </span>
                </div>
                <span className="mono" style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                  hash:{activeProposal.proposalHash}
                </span>
              </div>

              <h2 className="panel-title">
                Merge Duplicate Aug 21 Lunch Logs ({activeProposal.primaryMealId} +{' '}
                {activeProposal.duplicateMealId})
              </h2>
              <p className="panel-desc">{activeProposal.rationale}</p>

              {/* Stale Conflict Warning */}
              {activeProposal.status === 'PENDING_REVIEW' && activeProposal.isStale && (
                <div className="inline-feedback error">
                  <strong>Stale preview detected:</strong> Underlying meal record version changed
                  after this preview was generated (
                  {activeProposal.staleConflicts
                    .map(
                      (c) =>
                        `${c.recordId}: preview expected v${c.expectedVersion}, server is at v${c.currentVersion}`
                    )
                    .join('; ')}
                  ). Server will reject applying this stale hash with HTTP 409 and zero mutations.
                </div>
              )}

              {/* Atomic Undo Outcome / Conflict Resolution Card */}
              {activeProposal.undoOutcome && (
                <div
                  className={`inline-feedback ${
                    activeProposal.undoOutcome.status === 'UNDO_BLOCKED_CONFLICT'
                      ? 'error'
                      : 'ok'
                  }`}
                >
                  <div>
                    <strong>
                      {activeProposal.undoOutcome.status === 'UNDO_BLOCKED_CONFLICT'
                        ? 'Undo Conflict — Nutrition Consistency Protected (0 Mutations)'
                        : activeProposal.undoOutcome.status === 'UNDO_PRESERVED_LATER_EDIT'
                          ? 'Atomic Undo Completed — Later Manual Note Preserved'
                          : activeProposal.undoOutcome.status === 'CONFLICT_RESOLVED_KEEP_MERGED'
                            ? 'Conflict Resolved — Kept Merged Record'
                            : 'Full Atomic Undo Completed'}
                    </strong>
                  </div>
                  <div style={{ marginTop: '4px' }}>{activeProposal.undoOutcome.summaryMessage}</div>
                  {activeProposal.undoOutcome.restoredRecordIds.length > 0 && (
                    <div className="mono" style={{ fontSize: '12px', marginTop: '6px' }}>
                      Restored records atomically:{' '}
                      {activeProposal.undoOutcome.restoredRecordIds.join(', ')}
                    </div>
                  )}
                  {activeProposal.undoOutcome.preservedEdits.map((pe) => (
                    <div
                      key={`${pe.recordId}-${pe.field}`}
                      className="mono"
                      style={{ fontSize: '12px', marginTop: '4px' }}
                    >
                      Preserved {pe.recordId}.{pe.field}: &ldquo;{pe.preservedValue}&rdquo;
                    </div>
                  ))}
                  {activeProposal.undoOutcome.skippedConflicts.map((c) => (
                    <div
                      key={`${c.recordId}-${c.field}`}
                      style={{
                        marginTop: '8px',
                        paddingTop: '8px',
                        borderTop: '1px solid var(--status-block-border)',
                        fontSize: '12.5px',
                      }}
                    >
                      <div className="mono" style={{ fontWeight: 600 }}>
                        Conflict on {c.recordId} ({c.field}): post-apply {c.postApplyValue} →
                        current {c.currentValue} (Undo would restore {c.wouldRestoreToValue})
                      </div>
                      <div style={{ marginTop: '2px' }}>{c.reason}</div>
                    </div>
                  ))}

                  {activeProposal.undoOutcome.conflictHash &&
                    activeProposal.undoOutcome.reviewedVersions && (
                      <div className="mono" style={{ fontSize: '11.5px', marginTop: '6px' }}>
                        Reviewed conflict hash:{activeProposal.undoOutcome.conflictHash} ·{' '}
                        {Object.entries(activeProposal.undoOutcome.reviewedVersions)
                          .map(([id, v]) => `${id}@v${v}`)
                          .join(', ')}
                      </div>
                    )}

                  {activeProposal.status === 'UNDO_CONFLICT' && (
                    <div className="row-wrap" style={{ marginTop: '12px' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          onUndoProposal(activeProposal.id, {
                            resolution: 'keep_merged',
                            conflictHash: activeProposal.undoOutcome?.conflictHash,
                            expectedVersions: activeProposal.undoOutcome?.reviewedVersions,
                          })
                        }
                      >
                        Keep Merged Record &amp; Manual Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-dark btn-sm"
                        disabled={busy}
                        onClick={() =>
                          onUndoProposal(activeProposal.id, {
                            resolution: 'force_restore_pre_merge',
                            conflictHash: activeProposal.undoOutcome?.conflictHash,
                            expectedVersions: activeProposal.undoOutcome?.reviewedVersions,
                          })
                        }
                      >
                        Discard Nutrition Edit &amp; Restore Split Logs
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Before / After Field Diff Table */}
              <h3 className="panel-title" style={{ fontSize: '14px', marginTop: '8px' }}>
                Exact Field Diff
              </h3>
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
                        <td style={{ color: 'var(--status-ok-ink)', fontWeight: 500 }}>
                          {d.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Downstream Recalculation Impact Preview */}
              <div className="panel-muted" style={{ marginBottom: '16px' }}>
                <h3 className="panel-title" style={{ fontSize: '14px' }}>
                  Downstream Recalculation Preview
                </h3>
                <div className="grid-equal" style={{ gap: '12px', marginTop: '8px' }}>
                  <div>
                    <div className="field-label">Experiment Pair Affected</div>
                    <div style={{ fontWeight: 600, fontSize: '13.5px' }}>
                      {activeProposal.impactPreview.affectedExperimentPairLabel}
                    </div>
                    <div className="mono" style={{ fontSize: '12.5px', marginTop: '3px' }}>
                      Walk Peak Δ: +{activeProposal.impactPreview.pairBeforePeakDeltaMgDl} → +
                      {activeProposal.impactPreview.pairAfterPeakDeltaMgDl} mg/dL
                    </div>
                    <div className="mono" style={{ fontSize: '12.5px', color: 'var(--accent-teal)' }}>
                      Paired Diff: {activeProposal.impactPreview.pairBeforeDiffMgDl} →{' '}
                      {activeProposal.impactPreview.pairAfterDiffMgDl} mg/dL
                    </div>
                  </div>
                  <div>
                    <div className="field-label">Weekly Summary Affected</div>
                    <div style={{ fontWeight: 600, fontSize: '13.5px' }}>
                      {aiReview.weeklySummary.weekLabel}
                    </div>
                    <div className="mono" style={{ fontSize: '12.5px', marginTop: '3px' }}>
                      Meals: {activeProposal.impactPreview.weeklyBeforeActiveMeals} →{' '}
                      {activeProposal.impactPreview.weeklyAfterActiveMeals} · Avg carbs:{' '}
                      {activeProposal.impactPreview.weeklyBeforeAvgCarbsG}g →{' '}
                      {activeProposal.impactPreview.weeklyAfterAvgCarbsG}g
                    </div>
                    <div className="mono" style={{ fontSize: '12.5px', color: 'var(--accent-teal)' }}>
                      Zone Score: {activeProposal.impactPreview.weeklyBeforeZoneScore} →{' '}
                      {activeProposal.impactPreview.weeklyAfterZoneScore} / 10
                    </div>
                  </div>
                </div>
              </div>

              {/* Version Pinning Proof + Clear Primary Action */}
              <div
                className="row-wrap"
                style={{ justifyContent: 'space-between', alignItems: 'center' }}
              >
                <div className="mono" style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                  Expected:{' '}
                  {Object.entries(activeProposal.expectedVersions)
                    .map(([id, v]) => `${id}@v${v}`)
                    .join(', ')}
                </div>

                <div className="row-wrap">
                  {activeProposal.status === 'PENDING_REVIEW' && !activeProposal.isStale && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        onApplyProposal(
                          activeProposal.id,
                          activeProposal.proposalHash,
                          activeProposal.idempotencyKey
                        )
                      }
                    >
                      Approve &amp; Apply Merge
                    </button>
                  )}

                  {activeProposal.status === 'PENDING_REVIEW' && activeProposal.isStale && (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger-outline btn-sm"
                        disabled={busy}
                        onClick={() =>
                          onApplyProposal(
                            activeProposal.id,
                            activeProposal.proposalHash,
                            activeProposal.idempotencyKey
                          )
                        }
                      >
                        Try Applying Stale Preview (409)
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => onRefreshProposal(activeProposal.id)}
                      >
                        Refresh Preview from Current Records
                      </button>
                    </>
                  )}

                  {activeProposal.status === 'APPLIED' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          onApplyProposal(
                            activeProposal.id,
                            activeProposal.proposalHash,
                            activeProposal.idempotencyKey
                          )
                        }
                      >
                        Test Idempotent Retry
                      </button>
                      <button
                        type="button"
                        className="btn btn-dark"
                        disabled={busy}
                        onClick={() => onUndoProposal(activeProposal.id)}
                      >
                        Undo Applied Merge
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="panel">
              <h2 className="panel-title">No pending MCP proposals</h2>
              <p className="panel-desc">
                Run the independent local MCP client below to propose merging Elena&apos;s duplicate
                Aug 21 lunch entries.
              </p>
            </div>
          )}
        </div>

        {/* Right Column: Live Meal Record Editor (for 2nd Tab Concurrency & Post-Apply Manual Edit) + Audit Trail */}
        <div className="stack-md">
          {primaryMeal && (
            <form className="panel" onSubmit={handleSaveManualEdit}>
              <div
                className="row-wrap"
                style={{ justifyContent: 'space-between', marginBottom: '6px' }}
              >
                <h2 className="panel-title">Member Meal Editor ({primaryMeal.id})</h2>
                <span className="status-pill status-neutral mono">
                  v{primaryMeal.recordVersion} · {primaryMeal.updatedBy}
                </span>
              </div>
              <p className="panel-desc">
                Edit this record in a second browser tab while a preview is open (triggers 409 stale
                block), or edit it <em>after</em> applying a merge to verify Undo preserves your
                manual edit.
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
                    Save Manual Edit (Bumps Version)
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Recent Version & Concurrency Audit Trail */}
          <div className="panel">
            <h2 className="panel-title">Recent Audit Events</h2>
            <p className="panel-desc">
              Every MCP proposal, 409 stale block, idempotent replay, and partial undo is logged in
              SQLite WAL.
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
                    <div style={{ color: 'var(--ink-secondary)', marginTop: '3px' }}>
                      {ev.detail}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Clearly Separated Demo Simulation Controls */}
      <div className="demo-controls" aria-label="Demo simulation controls for AI Log Change Review">
        <div className="demo-controls-header">
          <span className="demo-controls-eyebrow">
            Demo Simulation Controls — Local MCP Process &amp; Concurrency Drill
          </span>
          <span className="demo-controls-note">
            Spawns <span className="mono">scripts/mcp-client-propose.mjs</span> over stdio against{' '}
            <span className="mono">mcpStdio.js</span>.
          </span>
        </div>
        <div className="demo-controls-actions">
          <button
            type="button"
            className="btn btn-dark btn-sm"
            disabled={busy || duplicateMeal?.status === 'merged'}
            onClick={onRunMcpClientPropose}
          >
            Run Independent Local MCP Client (stdio)
          </button>
          <a
            href="?tab=ai"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ textDecoration: 'none' }}
          >
            Open Second Browser Tab (Concurrent Edit Test)
          </a>
        </div>
      </div>
    </section>
  );
};
