import React, { useCallback, useEffect, useState } from 'react';
import type { WorkbenchSnapshot } from '../shared/types.js';
import { ApiError, api } from './api';
import { AiChangeReviewView } from './components/AiChangeReviewView';
import { ExperimentView } from './components/ExperimentView';
import { LabReconciliationView } from './components/LabReconciliationView';

type TabKey = 'experiment' | 'labs' | 'ai';

const TAB_ORDER: TabKey[] = ['experiment', 'labs', 'ai'];

function readInitialTab(): TabKey {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('tab');
  if (raw === 'labs' || raw === 'ai' || raw === 'experiment') return raw;
  return 'experiment';
}

export const App: React.FC = () => {
  const [generation, setGeneration] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>(readInitialTab);
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [labFeedback, setLabFeedback] = useState<{
    tone: 'ok' | 'error' | 'warn';
    text: string;
  } | null>(null);
  const [aiFeedback, setAiFeedback] = useState<{
    tone: 'ok' | 'error' | 'warn';
    text: string;
  } | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const data = await api.getSnapshot();
      setSnapshot(data);
      setGlobalError(null);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to load workbench data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const handleSelectTab = (tab: TabKey) => {
    setActiveTab(tab);
    window.scrollTo(0, 0);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    window.history.replaceState({}, '', url.toString());
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TAB_ORDER.indexOf(activeTab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = TAB_ORDER[(idx + 1) % TAB_ORDER.length];
      handleSelectTab(next);
      document.getElementById(`tab-${next}`)?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length];
      handleSelectTab(prev);
      document.getElementById(`tab-${prev}`)?.focus();
    }
  };

  const handleResetDemo = async () => {
    setBusy(true);
    setLabFeedback(null);
    setAiFeedback(null);
    try {
      const fresh = await api.resetDemo();
      setSnapshot(fresh);
      setGeneration((v) => v + 1);
      handleSelectTab('experiment');
      setGlobalError(null);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setBusy(false);
    }
  };

  // Screen 1 handlers
  const handleSimulateDelay = async () => {
    setBusy(true);
    try {
      const res = await api.simulateAppleHealthDelay();
      setSnapshot(res.snapshot);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Simulation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeliverBackfill = async () => {
    setBusy(true);
    try {
      const res = await api.deliverAppleHealthBackfill();
      setSnapshot(res.snapshot);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Backfill delivery failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateStartBoundaryGap = async () => {
    setBusy(true);
    try {
      const res = await api.simulateStartBoundaryGap();
      setSnapshot(res.snapshot);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Start-boundary gap simulation failed.');
    } finally {
      setBusy(false);
    }
  };

  // Screen 2 handlers
  const handleUploadFixture = async (fixtureId: string) => {
    setBusy(true);
    setLabFeedback(null);
    try {
      const res = await api.uploadFixturePdf(fixtureId);
      setSnapshot(res.snapshot);
      const roleNote =
        res.document.role === 'DUPLICATE_EQUIVALENT'
          ? 'Same draw in different units. The trend still counts it once.'
          : res.document.role === 'AMENDMENT'
            ? 'Updated report saved. Review the earlier summary before publishing.'
            : res.document.role === 'SUPERSEDED_LATE_REPORT'
              ? 'Late-arriving older report preserved with full provenance — newer active value kept unchanged on trend and clinician citations.'
              : res.document.role === 'AMBIGUOUS'
                ? 'Unverifiable ordering or missing accession — routed to Ambiguous / Needs Review Queue.'
                : 'Document parsed and added to Document Center.';
      setLabFeedback({
        tone:
          res.document.role === 'AMENDMENT' ||
          res.document.role === 'AMBIGUOUS' ||
          res.document.role === 'SUPERSEDED_LATE_REPORT'
            ? 'warn'
            : 'ok',
        text: roleNote,
      });
    } catch (err) {
      setLabFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Upload failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUploadRealFile = async (file: File) => {
    setBusy(true);
    setLabFeedback(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      const contentBase64 = btoa(binary);
      const res = await api.uploadPdfBase64(file.name, contentBase64);
      setSnapshot(res.snapshot);
      setLabFeedback({
        tone: res.document.role === 'AMENDMENT' || res.document.role === 'AMBIGUOUS' ? 'warn' : 'ok',
        text: `Parsed uploaded PDF ${res.document.filename} (${res.document.role}).`,
      });
    } catch (err) {
      setLabFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to parse uploaded PDF.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveAmbiguous = async (
    id: string,
    resolution: 'SEPARATE_DRAW' | 'DUPLICATE' | 'PROMOTE_AMENDMENT' | 'EXCLUDE',
  ) => {
    setBusy(true);
    setLabFeedback(null);
    try {
      const res = await api.resolveAmbiguousLab(id, resolution);
      setSnapshot(res.snapshot);
      setLabFeedback({
        tone: 'ok',
        text: `Resolved ambiguous lab match as ${resolution}.`,
      });
    } catch (err) {
      setLabFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to resolve ambiguous match.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublishSummary = async () => {
    setBusy(true);
    setLabFeedback(null);
    try {
      const res = await api.publishClinicianSummary();
      setSnapshot(res.snapshot);
      setLabFeedback({
        tone: 'ok',
        text: 'Simulated Levels Pro clinician summary published after verifying active source citations.',
      });
    } catch (err) {
      await loadSnapshot();
      setLabFeedback({
        tone: 'error',
        text:
          err instanceof ApiError ? `[HTTP ${err.status} ${err.code}] ${err.message}` : 'Publish blocked.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReReviewSummary = async () => {
    setBusy(true);
    setLabFeedback(null);
    try {
      const res = await api.reReviewClinicianSummary();
      setSnapshot(res.snapshot);
      setLabFeedback({
        tone: 'ok',
        text: 'Citations refreshed against the amended report. Simulated clinician summary is ready for sign-off.',
      });
    } catch (err) {
      setLabFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Re-review failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  // Screen 3 handlers
  const handleRunMcpClientPropose = async () => {
    setBusy(true);
    setAiFeedback(null);
    try {
      const res = await api.runMcpClientPropose();
      setSnapshot(res.snapshot);
      setAiFeedback({
        tone: 'ok',
        text: 'The local MCP client proposed a merge. No meal was changed.',
      });
    } catch (err) {
      setAiFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Local MCP client run failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyProposal = async (proposalId: string, proposalHash: string, idempotencyKey: string) => {
    setBusy(true);
    setAiFeedback(null);
    try {
      const res = await api.applyProposal(proposalId, proposalHash, idempotencyKey);
      setSnapshot(res.snapshot);
      setAiFeedback({
        tone: 'ok',
        text: res.idempotentReplay
          ? `Idempotent retry confirmed (key ${idempotencyKey}): returned existing applied result with zero extra mutations.`
          : 'Merge applied once. Experiment Pair 3 and Weekly Summary recalculated from updated meal logs.',
      });
    } catch (err) {
      // Refresh snapshot so UI shows exact conflicting versions!
      await loadSnapshot();
      setAiFeedback({
        tone: 'error',
        text:
          err instanceof ApiError ? `[HTTP ${err.status} ${err.code}] ${err.message}` : 'Approval rejected.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshProposal = async (proposalId: string) => {
    setBusy(true);
    setAiFeedback(null);
    try {
      const res = await api.refreshProposal(proposalId);
      setSnapshot(res.snapshot);
      setAiFeedback({
        tone: 'ok',
        text: 'Preview refreshed. Review the current values before approving.',
      });
    } catch (err) {
      setAiFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Refresh failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUndoProposal = async (
    proposalId: string,
    opts?: {
      resolution?: 'keep_merged' | 'force_restore_pre_merge';
      conflictHash?: string | null;
      expectedVersions?: Record<string, number> | null;
    },
  ) => {
    setBusy(true);
    setAiFeedback(null);
    try {
      const res = await api.undoProposal(proposalId, opts);
      setSnapshot(res.snapshot);
      setAiFeedback({
        tone: 'ok',
        text: res.undoOutcome.summaryMessage,
      });
    } catch (err) {
      await loadSnapshot();
      setAiFeedback({
        tone: 'error',
        text:
          err instanceof ApiError
            ? `[HTTP ${err.status} ${err.code}] ${err.message}`
            : 'Undo blocked by conflict.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateMealLog = async (
    mealId: string,
    patch: {
      title?: string;
      mealTemplateId?: string | null;
      calories?: number;
      carbsG?: number;
      notes?: string;
    },
  ) => {
    setBusy(true);
    setAiFeedback(null);
    try {
      const res = await api.updateMealLog(mealId, patch);
      setSnapshot(res.snapshot);
      setAiFeedback({
        tone: 'warn',
        text: `Saved manual edit to ${res.meal.id} (now v${res.meal.recordVersion}). Any open preview expecting an older version is now stale.`,
      });
    } catch (err) {
      setAiFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Meal edit failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="level-head">
        <div>
          <h1>
            <svg width="22" height="24" viewBox="0 0 22 24" fill="currentColor" aria-hidden="true">
              <rect x="1" y="2" width="5" height="20" rx="1" />
              <rect x="9" y="13" width="5" height="9" rx="1" />
              <rect x="17" y="8" width="4" height="14" rx="1" />
            </svg>
            LEVELS
          </h1>
          <nav role="tablist" aria-label="Evidence workbench" onKeyDown={handleTabKeyDown}>
            {TAB_ORDER.map((tab, i) => (
              <button
                key={tab}
                role="tab"
                aria-selected={activeTab === tab}
                tabIndex={activeTab === tab ? 0 : -1}
                aria-controls={'panel-' + tab}
                id={'tab-' + tab}
                onClick={() => handleSelectTab(tab)}
              >
                {['Experiment', 'Lab reports', 'Log changes'][i]}
              </button>
            ))}
          </nav>
          <div className="level-tools">
            <span>Elena Park · Sample data</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || loading}
              onClick={handleResetDemo}
            >
              Reset demo
            </button>
          </div>
        </div>
      </header>
      <main className="main-container" key={generation}>
        {globalError && (
          <div className="inline-feedback error" role="alert">
            {globalError}
          </div>
        )}

        {loading || !snapshot ? (
          <div className="panel">Loading local SQLite workbench…</div>
        ) : (
          <>
            {activeTab === 'experiment' && (
              <div id="panel-experiment" role="tabpanel" aria-labelledby="tab-experiment">
                <ExperimentView
                  experiment={snapshot.experiment}
                  weeklySummary={snapshot.aiReview.weeklySummary}
                  busy={busy}
                  onSimulateDelay={handleSimulateDelay}
                  onDeliverBackfill={handleDeliverBackfill}
                  onSimulateStartBoundaryGap={handleSimulateStartBoundaryGap}
                  onNavigateTab={handleSelectTab}
                />
              </div>
            )}

            {activeTab === 'labs' && (
              <div id="panel-labs" role="tabpanel" aria-labelledby="tab-labs">
                <LabReconciliationView
                  labs={snapshot.labs}
                  evals={snapshot.evals}
                  busy={busy}
                  feedback={labFeedback}
                  onUploadFixture={handleUploadFixture}
                  onUploadRealFile={handleUploadRealFile}
                  onResolveAmbiguous={handleResolveAmbiguous}
                  onPublishSummary={handlePublishSummary}
                  onReReviewSummary={handleReReviewSummary}
                />
              </div>
            )}

            {activeTab === 'ai' && (
              <div id="panel-ai" role="tabpanel" aria-labelledby="tab-ai">
                <AiChangeReviewView
                  aiReview={snapshot.aiReview}
                  experiment={snapshot.experiment}
                  busy={busy}
                  feedback={aiFeedback}
                  onApplyProposal={handleApplyProposal}
                  onRefreshProposal={handleRefreshProposal}
                  onUndoProposal={handleUndoProposal}
                  onUpdateMealLog={handleUpdateMealLog}
                  onRunMcpClientPropose={handleRunMcpClientPropose}
                  onNavigateTab={handleSelectTab}
                />
              </div>
            )}
          </>
        )}
        <footer className="level-note">
          Independent prototype · Synthetic readings and documents · Simulated review only
        </footer>
      </main>
    </div>
  );
};
