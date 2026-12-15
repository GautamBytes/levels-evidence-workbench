import './labReview.css';
import React, { useRef, useState } from 'react';
import type { LabEvalSuiteReport, LabReconciliationState } from '../../shared/types.js';
import { LabTrendChart } from './LabTrendChart';

interface Props {
  labs: LabReconciliationState;
  evals: LabEvalSuiteReport;
  busy: boolean;
  feedback: { tone: 'ok' | 'error' | 'warn'; text: string } | null;
  onUploadFixture: (fixtureId: string) => Promise<void>;
  onUploadRealFile: (file: File) => Promise<void>;
  onResolveAmbiguous: (
    id: string,
    resolution: 'SEPARATE_DRAW' | 'DUPLICATE' | 'PROMOTE_AMENDMENT' | 'EXCLUDE',
  ) => Promise<void>;
  onPublishSummary: () => Promise<void>;
  onReReviewSummary: () => Promise<void>;
}

const BIOMARKER_META = {
  glucose: { label: 'Glucose', unit: 'mg/dL', refRangeText: '65–99 mg/dL', refMin: 65, refMax: 99 },
  apob: { label: 'ApoB', unit: 'mg/dL', refRangeText: '<90 mg/dL', refMin: 50, refMax: 90 },
  hba1c: { label: 'HbA1c', unit: '%', refRangeText: '4.8–5.6 %', refMin: 4.8, refMax: 5.6 },
} as const;

export const LabReconciliationView: React.FC<Props> = ({
  labs,
  evals,
  busy,
  feedback,
  onUploadFixture,
  onUploadRealFile,
  onResolveAmbiguous,
  onPublishSummary,
  onReReviewSummary,
}) => {
  const [selectedCode, setSelectedCode] = useState<'glucose' | 'apob' | 'hba1c'>('glucose');
  const [showEvals, setShowEvals] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const meta = BIOMARKER_META[selectedCode];
  const trendPoints = labs.trendByBiomarker[selectedCode];
  const summary = labs.clinicianSummary;

  const augVersions = labs.versions.filter((v) => v.collectionTimeIso.startsWith('2026-08-14'));
  const pendingAmbiguous = labs.ambiguousQueue.filter((a) => a.status === 'PENDING_REVIEW');

  const stale = summary.status === 'NEEDS_RE_REVIEW';
  const published = summary.status === 'PUBLISHED_SIMULATED';
  const samples = labs.availableFixtures.slice(0, 3);
  const versions = samples.map((sample) =>
    augVersions.find((v) => v.biomarkerCode === selectedCode && v.documentFilename === sample.filename),
  );
  const changed = summary.citations.filter((c) => c.isStale);
  const status = stale ? 'Review required' : published ? 'Published locally' : 'Ready for review';
  const showBlock = stale && summary.blockedPublishAttempts > 0;
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await onUploadRealFile(file);
    e.target.value = '';
  };

  return (
    <section aria-labelledby="labs-heading" className="lr">
      <div className="lr-line lr-head">
        <div>
          <h1 id="labs-heading" className="screen-title">
            Lab result history
          </h1>
          <p>Elena Park · Aug 14 draw · Synthetic reports</p>
        </div>
        <div className="row-wrap">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            onChange={handleFileChange}
            hidden
            aria-label="Upload local synthetic lab PDF"
          />
          {samples.map((sample, i) =>
            i === 0 && sample.alreadyUploaded ? null : (
              <button
                key={sample.id}
                type="button"
                data-testid={['add-original', 'add-portal', 'add-amendment'][i]}
                className={
                  'btn ' +
                  (!sample.alreadyUploaded && samples.slice(0, i).every((f) => f.alreadyUploaded)
                    ? 'btn-primary'
                    : 'btn-secondary')
                }
                disabled={busy || sample.alreadyUploaded}
                title={sample.description}
                onClick={() => onUploadFixture(sample.id)}
              >
                {sample.alreadyUploaded ? '✓ ' : 'Add '}
                {['original', 'portal copy', 'amendment'][i]}
              </button>
            ),
          )}
          <button className="btn btn-secondary" disabled={busy} onClick={() => fileInputRef.current?.click()}>
            Upload sample PDF
          </button>
        </div>
      </div>
      {feedback?.tone === 'error' && !feedback.text.includes('STALE_CLINICIAN_SUMMARY') && (
        <div role="alert" className="inline-feedback error">
          {feedback.text}
        </div>
      )}
      <div className="lr-grid">
        <article className="lr-card">
          <div className="lr-line">
            <h2>Results by draw</h2>
            <div className="lr-tabs" role="group" aria-label="Select biomarker trend">
              {(['glucose', 'apob', 'hba1c'] as const).map((code) => (
                <button key={code} onClick={() => setSelectedCode(code)} aria-pressed={selectedCode === code}>
                  {BIOMARKER_META[code].label}
                </button>
              ))}
            </div>
          </div>
          <LabTrendChart
            biomarkerLabel={meta.label}
            unit={meta.unit}
            refRangeText={meta.refRangeText}
            refMin={meta.refMin}
            refMax={meta.refMax}
            points={trendPoints}
          />
          <div className="lr-line lr-caption">
            <strong>
              Aug 14 · {versions.filter(Boolean).length} source
              {versions.filter(Boolean).length === 1 ? '' : 's'}
            </strong>
            <span className="mono">ACC-2026-08412</span>
          </div>
          {versions.map(
            (v, i) =>
              v && (
                <div key={v.id} className="lr-source">
                  <div>
                    {['Original report', 'Portal copy', 'Amendment'][i]}
                    <small>
                      {v.fastingStatus === 'UNKNOWN'
                        ? 'Fasting unknown'
                        : v.fastingStatus === 'CONFIRMED_FASTING'
                          ? 'Fasting confirmed'
                          : 'Non-fasting'}
                    </small>
                  </div>
                  <b>
                    {v.originalValue} {v.originalUnit}
                  </b>
                  <span>
                    {v.reconciliationState === 'ACTIVE'
                      ? 'Current'
                      : v.reconciliationState === 'SUPERSEDED'
                        ? 'Replaced'
                        : v.reconciliationState === 'DUPLICATE_COLLAPSED'
                          ? 'Same draw'
                          : v.reconciliationState === 'EXCLUDED_BY_REVIEWER'
                            ? 'Excluded'
                            : 'Check source'}
                  </span>
                </div>
              ),
          )}
        </article>
        <article className="lr-card">
          <div className="lr-line">
            <h2>Summary review</h2>
            <span className={'status-pill ' + (stale ? 'status-block' : 'status-ok')}>{status}</span>
          </div>
          <div className={'lr-state' + (stale ? ' lr-stale' : '')} role="status">
            <strong>
              {stale
                ? showBlock
                  ? 'Publish blocked'
                  : 'The report changed'
                : published
                  ? 'Summary published in this demo'
                  : versions[1] && versions[1].reconciliationState === 'DUPLICATE_COLLAPSED' && !versions[2]
                    ? 'Two reports, one draw'
                    : 'Citations match the current report'}
            </strong>
            <p>
              {stale
                ? 'Review the amended source before publishing. The earlier values stay in the document history.'
                : published
                  ? 'All cited results matched at publication. No information was sent.'
                  : versions[1]?.reconciliationState === 'DUPLICATE_COLLAPSED' && !versions[2]
                    ? 'The portal uses different units. Its accession and converted values match, so the chart keeps one point for Aug 14.'
                    : 'The simulated clinician summary links each result to its exact source version.'}
            </p>
          </div>
          <div className="lr-compare">
            <div className="lr-line">
              <span>Marker</span>
              <span>Cited</span>
              <span>Current</span>
            </div>
            {summary.citations.map((c) => (
              <div key={c.biomarkerCode} className={'lr-line' + (c.isStale ? ' lr-changed' : '')}>
                <b>{c.biomarkerName}</b>
                <span>{c.citedValueDisplay}</span>
                <strong>{c.currentValueDisplay}</strong>
              </div>
            ))}
          </div>
          <div className="row-wrap">
            {stale ? (
              <>
                <button
                  className="btn btn-primary"
                  data-testid="refresh-citations"
                  disabled={busy}
                  onClick={onReReviewSummary}
                >
                  Refresh citations
                </button>
                <button
                  className="btn btn-danger-outline"
                  data-testid="try-stale-publish"
                  disabled={busy}
                  onClick={onPublishSummary}
                >
                  Test stale publish
                </button>
              </>
            ) : (
              <button
                className="btn btn-dark"
                data-testid="publish-summary"
                disabled={busy || published}
                onClick={onPublishSummary}
              >
                {published ? 'Published locally' : 'Simulate publish'}
              </button>
            )}
          </div>
          <p className="lr-note">
            {changed.length} outdated citations · {summary.blockedPublishAttempts} blocked {summary.blockedPublishAttempts === 1 ? 'attempt' : 'attempts'}
          </p>
        </article>
      </div>
      <details className="lr-fold lr-fixtures">
        <summary>More sample reports</summary>
        <div className="demo-controls" aria-label="Demo simulation controls for Lab Reconciliation">
          <div className="demo-controls-header">
            <span className="demo-controls-eyebrow">
              Demo Simulation Controls — Local Synthetic PDF Fixtures
            </span>
            <span className="demo-controls-note">
              Each button reads and parses the actual PDF file in <span className="mono">fixtures/pdfs/</span>{' '}
              through the exact same upload parser.
            </span>
          </div>
          <div className="demo-controls-actions">
            {labs.availableFixtures.map((fix) => (
              <button
                key={fix.id}
                type="button"
                className={`btn btn-sm ${fix.alreadyUploaded ? 'btn-secondary' : 'btn-dark'}`}
                disabled={busy || fix.alreadyUploaded}
                onClick={() => onUploadFixture(fix.id)}
                title={fix.description}
              >
                {fix.alreadyUploaded ? `Uploaded · ${fix.label}` : `Ingest ${fix.label}`}
              </button>
            ))}
          </div>
        </div>
      </details>
      <details className="lr-fold lr-citations">
        <summary>Summary &amp; citation details</summary>
        <div className="lr-content">
          <strong>
            {summary.title} · {summary.preparedBy}
          </strong>
          <p>{summary.summaryNarrative}</p>
          {summary.staleReason && <p>{summary.staleReason}</p>}
          {feedback && <p>{feedback.text}</p>}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Biomarker</th>
                  <th>Cited in Draft</th>
                  <th>Active Reconciled</th>
                  <th>Sync</th>
                </tr>
              </thead>
              <tbody>
                {summary.citations.map((c) => (
                  <tr key={c.biomarkerCode}>
                    <td>
                      <strong>{c.biomarkerName}</strong>
                    </td>
                    <td className="mono" style={{ wordBreak: 'break-word' }}>
                      <div>{c.citedValueDisplay}</div>
                      <div style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
                        {c.citedDocumentFilename}
                      </div>
                    </td>
                    <td className="mono" style={{ wordBreak: 'break-word' }}>
                      <div>{c.currentValueDisplay}</div>
                      <div style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
                        {c.currentDocumentFilename}
                      </div>
                    </td>
                    <td>
                      <span className={`status-pill ${c.isStale ? 'status-block' : 'status-ok'}`}>
                        {c.isStale ? 'Stale' : 'Matched'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>

      {/* Ambiguous Match Review Queue (when PDF 4 without accession arrives) */}
      {labs.ambiguousQueue.length > 0 && (
        <div className="panel" style={{ marginBottom: '22px', borderColor: 'var(--status-warn-border)' }}>
          <div className="row-wrap" style={{ justifyContent: 'space-between', marginBottom: '10px' }}>
            <div>
              <h2 className="panel-title">
                Needs Review — Ambiguous Lab &amp; Amendment Queue ({pendingAmbiguous.length} pending)
              </h2>
              <p className="panel-desc" style={{ marginBottom: 0 }}>
                Reports lacking an accession ID or conflicting amendments with equal/missing issuance
                chronology are held off the trend chart until a reviewer decides.
              </p>
            </div>
            <span className="status-pill status-warn">Held off trend until reviewed</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Document &amp; Value</th>
                  <th>Fasting Context</th>
                  <th>Why Held</th>
                  <th>Resolution</th>
                </tr>
              </thead>
              <tbody>
                {labs.ambiguousQueue.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="mono" style={{ fontWeight: 600 }}>
                        {item.biomarkerName}: {item.originalValue} {item.originalUnit}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                        {item.filename} · {item.collectionTimeIso.slice(0, 16).replace('T', ' ')} UTC
                      </div>
                    </td>
                    <td>
                      <span className="status-pill status-warn">{item.fastingStatus}</span>
                    </td>
                    <td style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', maxWidth: '300px' }}>
                      {item.reason}
                    </td>
                    <td>
                      {item.status === 'PENDING_REVIEW' ? (
                        <div className="row-wrap">
                          <button
                            type="button"
                            className="btn btn-dark btn-sm"
                            disabled={busy}
                            onClick={() => onResolveAmbiguous(item.id, 'PROMOTE_AMENDMENT')}
                          >
                            Promote Amendment
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => onResolveAmbiguous(item.id, 'SEPARATE_DRAW')}
                          >
                            Separate Draw
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => onResolveAmbiguous(item.id, 'DUPLICATE')}
                          >
                            Link Duplicate
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            disabled={busy}
                            onClick={() => onResolveAmbiguous(item.id, 'EXCLUDE')}
                          >
                            Exclude
                          </button>
                        </div>
                      ) : (
                        <span className="status-pill status-ok">{item.status}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <details className="lr-fold lr-history">
        <summary>Aug 14 source history · {augVersions.length} results</summary>
        <div className="panel" style={{ marginBottom: '22px' }}>
          <h2 className="panel-title">Aug 14, 2026 Draw — Cross-Report Version History &amp; Provenance</h2>
          <p className="panel-desc">
            Preserves original value, unit, lab reference range, collection time, fasting status, and
            reconciliation state across all uploaded PDFs.
          </p>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Biomarker</th>
                  <th>Original Result &amp; Ref Range</th>
                  <th>Canonical</th>
                  <th>Fasting Status</th>
                  <th>State</th>
                  <th>Source Document &amp; Reasoning</th>
                </tr>
              </thead>
              <tbody>
                {augVersions.map((v) => {
                  const pillClass =
                    v.reconciliationState === 'ACTIVE'
                      ? 'status-ok'
                      : v.reconciliationState === 'DUPLICATE_COLLAPSED'
                        ? 'status-neutral'
                        : v.reconciliationState === 'SUPERSEDED'
                          ? 'status-block'
                          : 'status-warn';
                  const fastingClass = v.fastingStatus === 'CONFIRMED_FASTING' ? 'status-ok' : 'status-warn';
                  return (
                    <tr key={v.id}>
                      <td>
                        <strong>{v.biomarkerName}</strong>
                        <div className="mono" style={{ fontSize: '11.5px', color: 'var(--ink-secondary)' }}>
                          v{v.versionNumber} · {v.accessionId ?? 'No accession'}
                        </div>
                      </td>
                      <td className="mono">
                        <div>
                          <strong>
                            {v.originalValue} {v.originalUnit}
                          </strong>
                        </div>
                        <div style={{ fontSize: '11.5px', color: 'var(--ink-secondary)' }}>
                          Ref: {v.originalRefRange}
                        </div>
                      </td>
                      <td className="mono">
                        {v.canonicalValue} {v.canonicalUnit}
                      </td>
                      <td>
                        <span className={`status-pill ${fastingClass}`}>
                          {v.fastingStatus === 'CONFIRMED_FASTING'
                            ? 'Confirmed fasting'
                            : v.fastingStatus === 'NON_FASTING'
                              ? 'Non-fasting'
                              : 'Unknown'}
                        </span>
                        <div style={{ fontSize: '11.5px', color: 'var(--ink-secondary)', marginTop: '3px' }}>
                          {v.fastingNote}
                        </div>
                      </td>
                      <td>
                        <span className={`status-pill ${pillClass}`}>{v.reconciliationState}</span>
                      </td>
                      <td style={{ fontSize: '12.5px', maxWidth: '320px' }}>
                        <div className="mono" style={{ fontSize: '11.5px', color: 'var(--ink-primary)' }}>
                          {v.documentFilename}
                        </div>
                        <div className="mono" style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
                          Reported:{' '}
                          {v.reportedAtIso
                            ? v.reportedAtIso.slice(0, 16).replace('T', ' ') + ' UTC'
                            : 'Missing / Unverified'}
                          {v.revisionNumber !== null ? ` · Rev #${v.revisionNumber}` : ''}
                        </div>
                        <div style={{ color: 'var(--ink-secondary)', marginTop: '2px' }}>
                          {v.reconciliationNote}
                        </div>
                        {v.amendmentReason && (
                          <div style={{ color: 'var(--status-block-ink)', marginTop: '3px' }}>
                            Amendment reason: {v.amendmentReason}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </details>
      <details className="lr-fold">
        <summary>
          Reconciliation checks · {evals.passed}/{evals.total} passed
        </summary>
        <div className="panel-muted">
          <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
            <div>
              <h2 className="panel-title">
                Deterministic Reconciliation Eval Suite ({evals.passed}/{evals.total} passing)
              </h2>
              <p className="panel-desc" style={{ marginBottom: 0 }}>
                Labeled cases covering unit conversion, duplicates, amendments, ambiguous matches, and fasting
                context.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowEvals((v) => !v)}
              aria-expanded={showEvals}
            >
              {showEvals ? 'Hide Eval Cases' : `Inspect ${evals.total} Labeled Cases`}
            </button>
          </div>

          {showEvals && (
            <div className="table-wrap" style={{ marginTop: '14px' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Category</th>
                    <th>Case</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {evals.cases.map((c) => (
                    <tr key={c.id}>
                      <td className="mono">{c.id}</td>
                      <td>
                        <span className="status-pill status-neutral">{c.category}</span>
                      </td>
                      <td>{c.name}</td>
                      <td>
                        <span className={`status-pill ${c.passed ? 'status-ok' : 'status-block'}`}>
                          {c.passed ? 'PASS' : 'FAIL'} · {c.actual}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </details>
    </section>
  );
};
