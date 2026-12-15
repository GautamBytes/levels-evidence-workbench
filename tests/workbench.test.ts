import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DomainError, WorkbenchStore } from '../src/server/db.js';
import {
  analyzeExperiment,
  DEFAULT_ELIGIBILITY_RULES,
  evaluateSession,
} from '../src/server/experimentEngine.js';
import {
  ensureSyntheticPdfsExist,
  getFixturesPdfDir,
  SYNTHETIC_PDF_FIXTURES,
} from '../src/server/generateFixtures.js';
import { runLabEvalSuite } from '../src/server/labEvals.js';
import { buildSyntheticLabPdfBuffer, parseLabPdfBuffer } from '../src/server/pdfEngine.js';
import { EXPERIMENT_PLAN } from '../src/server/seedData.js';
import type { CgmSample, ExperimentSessionRecord } from '../src/shared/types.js';

let tmpDir: string;
let dbPath: string;
let store: WorkbenchStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-wb-test-'));
  dbPath = path.join(tmpDir, 'disposable.sqlite');
  store = new WorkbenchStore(dbPath);
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeSyntheticMeal(
  id: string,
  sessionId: string,
  pairId: string,
  overrides: Partial<{
    title: string;
    mealTemplateId: string | null;
    calories: number;
    carbsG: number;
  }> = {}
) {
  return {
    id,
    memberId: 'member_elena_park',
    title: overrides.title ?? 'Turkey Avocado Grain Bowl',
    mealTemplateId:
      overrides.mealTemplateId === undefined
        ? 'tmpl_turkey_avocado_grain_bowl'
        : overrides.mealTemplateId,
    loggedAtIso: '2026-08-24T12:00:00Z',
    mealDate: '2026-08-24',
    mealType: 'lunch' as const,
    calories: overrides.calories ?? 630,
    carbsG: overrides.carbsG ?? 50,
    proteinG: 38,
    fatG: 30,
    fiberG: 12,
    notes: 'Synthetic test meal',
    linkedSessionId: sessionId,
    linkedPairId: pairId,
    status: 'active' as const,
    mergedIntoId: null,
    recordVersion: 1,
    updatedAtIso: '2026-08-24T12:00:00Z',
    updatedBy: 'member' as const,
  };
}

function makeSyntheticSession(
  id: string,
  pairId: string,
  arm: 'control' | 'treatment',
  presentOffsets: number[],
  undeliveredOffsets: number[] = []
): { session: ExperimentSessionRecord; samples: CgmSample[] } {
  const mealStartIso = '2026-08-24T12:00:00Z';
  const startMs = Date.parse(mealStartIso);
  const session: ExperimentSessionRecord = {
    id,
    pairId,
    arm,
    sessionDate: '2026-08-24',
    mealStartIso,
    linkedMealLogId: `meal_${id}`,
    sleepHours: 7.5,
    activitySummary: arm === 'control' ? 'Seated' : '15-min walk',
    sourceRoute: 'dexcom_g6_apple_health',
    expectedBackfillIso: undeliveredOffsets.length > 0 ? '2026-08-24T17:00:00Z' : null,
  };

  const samples: CgmSample[] = [];
  const allOffsets = Array.from(new Set([...presentOffsets, ...undeliveredOffsets])).sort(
    (a, b) => a - b
  );
  for (const offset of allOffsets) {
    const isUndelivered = undeliveredOffsets.includes(offset);
    const glucose = offset < 0 ? 90 : offset <= 45 ? 92 + Math.round(offset * 0.6) : 110;
    samples.push({
      id: `${id}_${offset}`,
      sessionId: id,
      timestampIso: new Date(startMs + offset * 60000).toISOString(),
      glucoseMgDl: glucose,
      sourceRoute: 'dexcom_g6_apple_health',
      delivered: !isUndelivered,
      availableAtIso: new Date(startMs + (offset + 180) * 60000).toISOString(),
    });
  }
  return { session, samples };
}

function fullOffsets(): number[] {
  const arr: number[] = [];
  for (let o = -15; o <= 120; o += 5) arr.push(o);
  return arr;
}

describe('1. Personal Experiment Review — Window Boundary Gaps, Thresholds, Backfill & Recovery', () => {
  it('excludes apparently winning Pair 2 due to mid-window sensor gap and withholds verdict as Inconclusive', () => {
    const exp = store.getExperimentAnalysis();
    expect(exp.status).toBe('INCONCLUSIVE');
    expect(exp.validPairCount).toBe(2);
    expect(exp.requiredPairCount).toBe(3);
    expect(exp.excludedPairCount).toBe(1);
    expect(exp.meanPairedDiffMgDl).toBeNull();

    const pair2 = exp.pairs.find((p) => p.pairId === 'pair_2')!;
    expect(pair2.status).toBe('EXCLUDED');
    expect(pair2.apparentPeakDeltaDiffMgDl).toBe(-31);
    expect(pair2.observedPeakDeltaDiffMgDl).toBeNull();
    expect(pair2.treatment.maxGapMinutes).toBe(40);
    expect(pair2.treatment.gaps[0].location).toBe('interior');
    expect(pair2.reason).toContain('40 min mid-window gap');
  });

  it('excludes a session whose first in-window reading arrives at +25 min (even with 20/25 samples present)', () => {
    const offsetsStartAt25 = fullOffsets().filter((o) => o < 0 || o >= 25);
    const ctrl = makeSyntheticSession('s_ctrl', 'pair_start25', 'control', fullOffsets());
    const walk = makeSyntheticSession('s_walk', 'pair_start25', 'treatment', offsetsStartAt25);

    const evalWalk = evaluateSession(walk.session, walk.samples, DEFAULT_ELIGIBILITY_RULES, new Map());
    expect(evalWalk.sampleCountInWindow).toBe(20); // previously sneaked past minSamplesInWindow=20!
    expect(evalWalk.maxGapMinutes).toBe(25);
    expect(evalWalk.status).toBe('EXCLUDED_SENSOR_GAP');
    expect(evalWalk.gaps).toEqual([
      { startOffsetMin: 0, endOffsetMin: 25, durationMin: 25, location: 'start' },
    ]);
    expect(evalWalk.exclusionReason).toContain('0m to +25m (25 min start-of-window gap)');

    // Also verify the pair is excluded from experiment results
    const analysis = analyzeExperiment(
      EXPERIMENT_PLAN,
      [ctrl.session, walk.session],
      [...ctrl.samples, ...walk.samples],
      []
    );
    expect(analysis.validPairCount).toBe(0);
    expect(analysis.excludedPairCount).toBe(1);
    expect(analysis.pairs[0].status).toBe('EXCLUDED');

    // And verify the store demo simulation for +25m start-boundary gap keeps experiment Inconclusive
    const simExp = store.simulateStartBoundaryGap();
    expect(simExp.status).toBe('INCONCLUSIVE');
    const pair4 = simExp.pairs.find((p) => p.pairId === 'pair_4')!;
    expect(pair4.status).toBe('EXCLUDED');
    expect(pair4.treatment.maxGapMinutes).toBe(25);
    expect(pair4.treatment.gaps[0].location).toBe('start');
  });

  it('excludes an end-of-window gap exceeding 15 min (e.g., last reading at +95 min -> 25 min end gap)', () => {
    const offsetsEndAt95 = fullOffsets().filter((o) => o <= 95);
    const walk = makeSyntheticSession('s_end95', 'pair_end', 'treatment', offsetsEndAt95);

    const evalWalk = evaluateSession(walk.session, walk.samples, DEFAULT_ELIGIBILITY_RULES, new Map());
    expect(evalWalk.sampleCountInWindow).toBe(20);
    expect(evalWalk.maxGapMinutes).toBe(25);
    expect(evalWalk.status).toBe('EXCLUDED_SENSOR_GAP');
    expect(evalWalk.gaps).toEqual([
      { startOffsetMin: 95, endOffsetMin: 120, durationMin: 25, location: 'end' },
    ]);
    expect(evalWalk.exclusionReason).toContain('+95m to +120m (25 min end-of-window gap)');
  });

  it('accepts exact 15-minute threshold boundaries at start, interior, and end, and rejects 20-minute boundaries', () => {
    // Exact 15m start boundary (first in-window reading at +15m -> 22/25 samples, 15m <= 15m -> VALID)
    const start15 = makeSyntheticSession(
      's_start15',
      'p_t1',
      'treatment',
      fullOffsets().filter((o) => o < 0 || o >= 15)
    );
    const mealMap = (sid: string, pid: string) => {
      const m = makeSyntheticMeal(`meal_${sid}`, sid, pid);
      return new Map([[m.id, m]]);
    };
    const evalStart15 = evaluateSession(start15.session, start15.samples, DEFAULT_ELIGIBILITY_RULES, mealMap('s_start15', 'p_t1'));
    expect(evalStart15.maxGapMinutes).toBe(15);
    expect(evalStart15.status).toBe('VALID');

    // 20m start boundary (first in-window reading at +20m -> 20m > 15m -> EXCLUDED)
    const start20 = makeSyntheticSession(
      's_start20',
      'p_t2',
      'treatment',
      fullOffsets().filter((o) => o < 0 || o >= 20)
    );
    const evalStart20 = evaluateSession(start20.session, start20.samples, DEFAULT_ELIGIBILITY_RULES, mealMap('s_start20', 'p_t2'));
    expect(evalStart20.maxGapMinutes).toBe(20);
    expect(evalStart20.status).toBe('EXCLUDED_SENSOR_GAP');

    // Exact 15m end boundary (last in-window reading at +105m -> 15m <= 15m -> VALID)
    const end15 = makeSyntheticSession(
      's_end15',
      'p_t3',
      'treatment',
      fullOffsets().filter((o) => o <= 105)
    );
    const evalEnd15 = evaluateSession(end15.session, end15.samples, DEFAULT_ELIGIBILITY_RULES, mealMap('s_end15', 'p_t3'));
    expect(evalEnd15.maxGapMinutes).toBe(15);
    expect(evalEnd15.status).toBe('VALID');

    // Exact 15m interior boundary (missing +35, +40 -> gap 30..45 = 15m <= 15m -> VALID)
    const mid15 = makeSyntheticSession(
      's_mid15',
      'p_t4',
      'treatment',
      fullOffsets().filter((o) => o !== 35 && o !== 40)
    );
    const evalMid15 = evaluateSession(mid15.session, mid15.samples, DEFAULT_ELIGIBILITY_RULES, mealMap('s_mid15', 'p_t4'));
    expect(evalMid15.maxGapMinutes).toBe(15);
    expect(evalMid15.status).toBe('VALID');

    // Complete session (all 25 in-window points -> 0m gap, VALID)
    const complete = makeSyntheticSession('s_full', 'p_t5', 'treatment', fullOffsets());
    const evalFull = evaluateSession(complete.session, complete.samples, DEFAULT_ELIGIBILITY_RULES, mealMap('s_full', 'p_t5'));
    expect(evalFull.maxGapMinutes).toBe(0);
    expect(evalFull.gaps).toEqual([]);
    expect(evalFull.sampleCountInWindow).toBe(25);
    expect(evalFull.status).toBe('VALID');
  });

  it('enforces the same-meal comparability rule: excludes off-protocol pizza+soda (135g), material carb deltas, and unclassified meals, while passing matched split logs, merged logs, and label-only edits', () => {
    // 1. Start with Pair 4 delivered so we have 3/3 valid pairs -> OBSERVED_DIFFERENCE
    const validAll = store.deliverAppleHealthBackfill();
    expect(validAll.status).toBe('OBSERVED_DIFFERENCE');
    expect(validAll.validPairCount).toBe(3);

    // Pair 3 starts with TWO active split logs (34g + 16g = 50g carbs, 440 + 190 = 630 kcal) -> INCLUDED!
    const pair3Split = validAll.pairs.find((p) => p.pairId === 'pair_3')!;
    expect(pair3Split.status).toBe('INCLUDED');
    expect(pair3Split.treatment.linkedMealCarbsG).toBe(50);
    expect(pair3Split.treatment.linkedMealLogIds).toEqual(['meal_aug21_a', 'meal_aug21_b']);

    // 2. Label-only edit on known matching meal -> STILL INCLUDED!
    const afterLabelOnly = store.updateMealLog('meal_aug21_a', {
      title: 'Quick weekday lunch bowl (renamed)',
    });
    expect(afterLabelOnly.snapshot.experiment.status).toBe('OBSERVED_DIFFERENCE');
    expect(afterLabelOnly.snapshot.experiment.validPairCount).toBe(3);
    expect(
      afterLabelOnly.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')?.status
    ).toBe('INCLUDED');

    // 3. Exact verified mismatch: change Pair 3 walk-arm lunch to "Synthetic pizza and soda" & 135g carbs -> EXCLUDED!
    const afterPizza = store.updateMealLog('meal_aug21_a', {
      title: 'Synthetic pizza and soda',
      carbsG: 135,
    });
    expect(afterPizza.snapshot.experiment.status).toBe('INCONCLUSIVE');
    expect(afterPizza.snapshot.experiment.validPairCount).toBe(2);
    const pair3Pizza = afterPizza.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')!;
    expect(pair3Pizza.status).toBe('EXCLUDED');
    expect(pair3Pizza.treatment.status).toBe('EXCLUDED_MEAL_MISMATCH');
    expect(pair3Pizza.observedPeakDeltaDiffMgDl).toBeNull();
    expect(pair3Pizza.reason).toContain('Synthetic pizza and soda');

    // 4. Insufficient evidence (null mealTemplateId) -> EXCLUDED!
    const afterUnclassified = store.updateMealLog('meal_aug21_a', {
      title: 'Turkey Avocado Grain Bowl (base bowl)',
      mealTemplateId: null,
      carbsG: 34,
    });
    const pair3Unclass = afterUnclassified.snapshot.experiment.pairs.find(
      (p) => p.pairId === 'pair_3'
    )!;
    expect(pair3Unclass.status).toBe('EXCLUDED');
    expect(pair3Unclass.treatment.mealMatchStatus).toBe('INSUFFICIENT_EVIDENCE');

    // 5. Material composition change alone (matching template ID, 135g carbs) -> EXCLUDED!
    const afterHighCarb = store.updateMealLog('meal_aug21_a', {
      title: 'Turkey Avocado Grain Bowl (extra grain)',
      mealTemplateId: 'tmpl_turkey_avocado_grain_bowl',
      carbsG: 135,
    });
    const pair3HighCarb = afterHighCarb.snapshot.experiment.pairs.find(
      (p) => p.pairId === 'pair_3'
    )!;
    expect(pair3HighCarb.status).toBe('EXCLUDED');
    expect(pair3HighCarb.treatment.mealMatchStatus).toBe('MISMATCH_COMPOSITION');

    // 6. Restore matched carbs & merge split logs -> STILL INCLUDED & OBSERVED_DIFFERENCE!
    store.updateMealLog('meal_aug21_a', {
      title: 'Turkey Avocado Grain Bowl (base bowl)',
      mealTemplateId: 'tmpl_turkey_avocado_grain_bowl',
      carbsG: 34,
    });
    const prop = store.getProposals().find((p) => p.status === 'PENDING_REVIEW')!;
    const refreshed = store.refreshProposal(prop.id);
    const merged = store.applyProposal(refreshed.id, {
      proposalHash: refreshed.proposalHash,
      idempotencyKey: refreshed.idempotencyKey,
    });
    expect(merged.snapshot.experiment.status).toBe('OBSERVED_DIFFERENCE');
    expect(merged.snapshot.experiment.validPairCount).toBe(3);
    expect(
      merged.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')?.status
    ).toBe('INCLUDED');
  });

  it('keeps expected undelivered backfill in Pending backfill, then evaluates actual arrived readings upon delivery', () => {
    const pending = store.simulateDelayedAppleHealthRepeat();
    expect(pending.status).toBe('PENDING_BACKFILL');
    expect(pending.pendingPairCount).toBe(1);

    const pair4Pending = pending.pairs.find((p) => p.pairId === 'pair_4')!;
    expect(pair4Pending.status).toBe('PENDING_BACKFILL');
    expect(pair4Pending.treatment.sourceRoute).toBe('dexcom_g6_apple_health');
    expect(pair4Pending.reason).toContain('Apple Health');

    const resolved = store.deliverAppleHealthBackfill();
    expect(resolved.status).toBe('OBSERVED_DIFFERENCE');
    expect(resolved.validPairCount).toBe(3);
    expect(resolved.excludedPairCount).toBe(1);
    expect(resolved.pendingPairCount).toBe(0);
    expect(resolved.supportingPairIds).toEqual(['pair_1', 'pair_3', 'pair_4']);
    expect(resolved.meanPairedDiffMgDl).toBe(-16);
    expect(resolved.medianPairedDiffMgDl).toBe(-18);
    expect(resolved.spreadMinMgDl).toBe(-21);
    expect(resolved.spreadMaxMgDl).toBe(-9);

    // Re-open fresh WorkbenchStore on same SQLite WAL file to assert durable persistence
    const reopened = new WorkbenchStore(dbPath);
    try {
      const persisted = reopened.getExperimentAnalysis();
      expect(persisted.status).toBe('OBSERVED_DIFFERENCE');
      expect(persisted.validPairCount).toBe(3);
    } finally {
      reopened.close();
    }
  });
});

describe('2. Lab Result Reconciliation — Chronology Ordering, Late Older Reports, Ambiguous Ordering & Newer Supersession', () => {
  it('parses all 6 local synthetic PDF fixtures cleanly from disk bytes', () => {
    const paths = ensureSyntheticPdfsExist();
    expect(paths.length).toBe(6);
    for (const spec of SYNTHETIC_PDF_FIXTURES) {
      const buf = fs.readFileSync(path.join(getFixturesPdfDir(), spec.filename));
      const parsed = parseLabPdfBuffer(buf);
      expect(parsed.biomarkers.length).toBeGreaterThan(0);
    }
    // Verify PDF 6 genuinely parses reportedAtIso as null (never fabricated!)
    const pdf6 = parseLabPdfBuffer(
      fs.readFileSync(path.join(getFixturesPdfDir(), '06-quest-undated-amendment-conflict.pdf'))
    );
    expect(pdf6.reportedAtIso).toBeNull();
  });

  it('prevents a late older amendment (Aug 17, 100 mg/dL) from replacing newer active amendment (Aug 18, 106 mg/dL), routes ambiguous ordering to Needs review, and lets a valid newer amendment supersede & flag clinician summary', () => {
    // Step A: Upload PDF 2 (equivalent mmol/L copy) -> still 3 points
    const dupRes = store.ingestFixturePdfById('pdf_duplicate_mmoll');
    expect(dupRes.document.role).toBe('DUPLICATE_EQUIVALENT');
    expect(dupRes.labs.trendByBiomarker.glucose.length).toBe(3);

    // Step B: Upload PDF 3 (Aug 18 amendment: 94 -> 106 mg/dL) -> active 106, Clinician Summary NEEDS_RE_REVIEW
    const aug18Res = store.ingestFixturePdfById('pdf_amended_mgdl');
    expect(aug18Res.document.role).toBe('AMENDMENT');
    expect(aug18Res.labs.trendByBiomarker.glucose[2].canonicalValue).toBe(106);
    expect(aug18Res.labs.clinicianSummary.status).toBe('NEEDS_RE_REVIEW');

    // Attempt stale publish -> 409 STALE_CLINICIAN_SUMMARY
    let stalePubErr: DomainError | null = null;
    try {
      store.attemptPublishClinicianSummary();
    } catch (err) {
      stalePubErr = err as DomainError;
    }
    expect(stalePubErr?.statusCode).toBe(409);
    expect(stalePubErr?.code).toBe('STALE_CLINICIAN_SUMMARY');
    expect(store.getClinicianSummary().blockedPublishAttempts).toBe(1);

    // Clinician re-reviews & publishes citing Aug 18 (106 mg/dL)
    store.reReviewClinicianSummary();
    const published106 = store.attemptPublishClinicianSummary();
    expect(published106.status).toBe('PUBLISHED_SIMULATED');
    expect(
      published106.citations.find((c) => c.biomarkerCode === 'glucose')?.citedValueDisplay
    ).toBe('106 mg/dL');

    // Step C (REGRESSION CASE 2A): Upload late OLDER Aug 17 amendment (100 mg/dL)!
    const aug17Res = store.ingestFixturePdfById('pdf_older_amendment_aug17');
    expect(aug17Res.document.role).toBe('SUPERSEDED_LATE_REPORT');
    // Active value & trend point MUST stay 106 mg/dL (NOT overwritten by 100!)
    expect(aug17Res.labs.trendByBiomarker.glucose.length).toBe(3);
    expect(aug17Res.labs.trendByBiomarker.glucose[2].canonicalValue).toBe(106);
    // Late older Aug 17 report is preserved with full provenance as SUPERSEDED
    const aug17Version = aug17Res.labs.versions.find(
      (v) => v.documentFilename === '05-quest-older-amendment-aug17-100mgdl.pdf'
    )!;
    expect(aug17Version.originalValue).toBe(100);
    expect(aug17Version.reportedAtIso).toBe('2026-08-17T10:00:00.000Z');
    expect(aug17Version.reconciliationState).toBe('SUPERSEDED');
    // Clinician summary citing 106 mg/dL remains valid & not falsely marked stale
    expect(aug17Res.labs.clinicianSummary.status).toBe('PUBLISHED_SIMULATED');
    expect(aug17Res.labs.clinicianSummary.citations.every((c) => !c.isStale)).toBe(true);

    // Step D (REGRESSION CASE 2B): Ambiguous ordering — missing Reported At (PDF 6, 103 mg/dL) AND equal Reported At (102 mg/dL)
    const undatedRes = store.ingestFixturePdfById('pdf_undated_amendment_conflict');
    expect(undatedRes.document.role).toBe('AMBIGUOUS');
    expect(undatedRes.labs.trendByBiomarker.glucose[2].canonicalValue).toBe(106);
    expect(
      undatedRes.labs.ambiguousQueue.some(
        (a) => a.filename === '06-quest-undated-amendment-conflict.pdf' && a.status === 'PENDING_REVIEW'
      )
    ).toBe(true);

    const equalTsBuf = buildSyntheticLabPdfBuffer('EQUAL TIMESTAMP AMENDMENT', [
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: AMENDED REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Supersedes Accession: ACC-2026-08412',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-18T14:30:00Z',
      'Fasting Status: Confirmed (11 hours fasting)',
      'Amendment Reason: Parallel duplicate timestamp release',
      'RESULT | Fasting Glucose | 102 | mg/dL | Ref: 65-99 mg/dL',
    ]);
    const equalTsRes = store.ingestLabPdfBuffer('equal-ts-amendment.pdf', equalTsBuf);
    expect(equalTsRes.document.role).toBe('AMBIGUOUS');
    expect(equalTsRes.labs.trendByBiomarker.glucose[2].canonicalValue).toBe(106);
    expect(
      equalTsRes.labs.ambiguousQueue.some(
        (a) => a.filename === 'equal-ts-amendment.pdf' && a.status === 'PENDING_REVIEW'
      )
    ).toBe(true);

    // Step E (REGRESSION CASE 2C): Valid genuinely NEWER amendment (Aug 19, 112 mg/dL) supersedes 106 & flags Clinician Summary NEEDS_RE_REVIEW!
    const aug19Buf = buildSyntheticLabPdfBuffer('AUG 19 FINAL AMENDMENT', [
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: AMENDED REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Supersedes Accession: ACC-2026-08412',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-19T09:00:00Z',
      'Fasting Status: Confirmed (11 hours fasting)',
      'Amendment Reason: Secondary verification assay',
      'RESULT | Fasting Glucose | 112 | mg/dL | Ref: 65-99 mg/dL',
    ]);
    const aug19Res = store.ingestLabPdfBuffer('07-quest-amended-aug19-112mgdl.pdf', aug19Buf);
    expect(aug19Res.document.role).toBe('AMENDMENT');
    expect(aug19Res.labs.trendByBiomarker.glucose[2].canonicalValue).toBe(112);
    expect(aug19Res.labs.trendByBiomarker.glucose[2].priorValue).toBe(106);
    expect(aug19Res.labs.clinicianSummary.status).toBe('NEEDS_RE_REVIEW');
    const gluCit = aug19Res.labs.clinicianSummary.citations.find((c) => c.biomarkerCode === 'glucose')!;
    expect(gluCit.isStale).toBe(true);
    expect(gluCit.citedValueDisplay).toBe('106 mg/dL');
    expect(gluCit.currentValueDisplay).toBe('112 mg/dL');
  });

  it('passes all 18 labeled deterministic lab reconciliation eval cases', () => {
    const report = runLabEvalSuite();
    expect(report.total).toBe(18);
    expect(report.passed).toBe(18);
    expect(report.failed).toBe(0);
    expect(report.byCategory.conversion.passed).toBe(4);
    expect(report.byCategory.duplicate.passed).toBe(3);
    expect(report.byCategory.amendment.passed).toBe(6);
    expect(report.byCategory.ambiguous.passed).toBe(2);
    expect(report.byCategory.fasting.passed).toBe(3);
  });
});

describe('3. AI Log Change Review — Stale Block, Idempotent Apply & Atomic Nutrition-Safe Undo', () => {
  it('supports Full Undo with exact weekly nutrition conservation (5,760 kcal) and Pair 3 recalculation', () => {
    const initial = store.getSnapshot();
    expect(initial.aiReview.weeklySummary.totalCalories).toBe(5760);
    expect(initial.aiReview.weeklySummary.activeMealCount).toBe(11);
    const prop = initial.aiReview.proposals.find((p) => p.status === 'PENDING_REVIEW')!;

    const applied = store.applyProposal(prop.id, {
      proposalHash: prop.proposalHash,
      idempotencyKey: prop.idempotencyKey,
    });
    expect(applied.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);
    expect(applied.snapshot.aiReview.weeklySummary.activeMealCount).toBe(10);
    expect(applied.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')?.treatment.peakDeltaMgDl).toBe(28);

    // Full Undo with zero subsequent edits
    const undone = store.undoProposal(prop.id);
    expect(undone.undoOutcome.status).toBe('FULL_UNDO');
    expect(undone.undoOutcome.restoredRecordIds).toEqual(['meal_aug21_a', 'meal_aug21_b']);
    expect(undone.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);
    expect(undone.snapshot.aiReview.weeklySummary.activeMealCount).toBe(11);
    expect(undone.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')?.treatment.peakDeltaMgDl).toBe(31);
    const mealA = undone.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a')!;
    const mealB = undone.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')!;
    expect(mealA.calories).toBe(440);
    expect(mealA.carbsG).toBe(34);
    expect(mealB.status).toBe('active');
    expect(mealB.calories).toBe(190);
  });

  it('reverses merge-owned nutrition & restores split log atomically on note-only edit after merge (keeps 5,760 kcal, NEVER 5,950 kcal) while preserving the later note', () => {
    const initial = store.getSnapshot();
    expect(initial.aiReview.weeklySummary.totalCalories).toBe(5760);
    const prop = initial.aiReview.proposals.find((p) => p.status === 'PENDING_REVIEW')!;

    // Apply merge
    const applied = store.applyProposal(prop.id, {
      proposalHash: prop.proposalHash,
      idempotencyKey: prop.idempotencyKey,
    });
    expect(applied.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);

    // Edit ONLY the note on merged meal_aug21_a (the exact verified regression scenario!)
    store.updateMealLog('meal_aug21_a', {
      notes: 'Manual post-merge reflection: ate outdoors and felt steady energy',
    });

    // Run Undo
    const undone = store.undoProposal(prop.id);
    expect(undone.undoOutcome.status).toBe('UNDO_PRESERVED_LATER_EDIT');
    expect(undone.undoOutcome.restoredRecordIds).toEqual(['meal_aug21_a', 'meal_aug21_b']);
    expect(undone.undoOutcome.preservedEdits).toEqual([
      {
        recordId: 'meal_aug21_a',
        field: 'notes',
        preservedValue: 'Manual post-merge reflection: ate outdoors and felt steady energy',
      },
    ]);

    // Assert exact nutrition conservation: 5,760 kcal (NOT 5,950 kcal!)
    expect(undone.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);
    expect(undone.snapshot.aiReview.weeklySummary.activeMealCount).toBe(11);

    const finalA = undone.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a')!;
    const finalB = undone.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')!;
    expect(finalA.status).toBe('active');
    expect(finalA.calories).toBe(440);
    expect(finalA.carbsG).toBe(34);
    expect(finalA.loggedAtIso).toBe('2026-08-21T12:00:00Z');
    expect(finalA.notes).toBe('Manual post-merge reflection: ate outdoors and felt steady energy');
    expect(finalB.status).toBe('active');
    expect(finalB.calories).toBe(190);
    expect(finalB.carbsG).toBe(16);

    // Assert Experiment Pair 3 recalculated cleanly back to 12:00 UTC anchor (+31 mg/dL, -9 mg/dL)
    const pair3 = undone.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')!;
    expect(pair3.treatment.peakDeltaMgDl).toBe(31);
    expect(pair3.observedPeakDeltaDiffMgDl).toBe(-9);
  });

  it('blocks stale approval (409), handles idempotent retry, blocks conflicting nutrition Undo without reactivating split log, and supports explicit conflict resolution', () => {
    const initial = store.getSnapshot();
    const initialProp = initial.aiReview.proposals.find((p) => p.status === 'PENDING_REVIEW')!;

    // 1. Concurrent 2nd-tab edit -> stale approval rejected (409) with 0 mutations
    store.updateMealLog('meal_aug21_a', {
      carbsG: 38,
      notes: 'Edited in second browser tab: added extra pumpkin seeds',
    });
    let staleErr: DomainError | null = null;
    try {
      store.applyProposal(initialProp.id, {
        proposalHash: initialProp.proposalHash,
        idempotencyKey: initialProp.idempotencyKey,
      });
    } catch (err) {
      staleErr = err as DomainError;
    }
    expect(staleErr?.statusCode).toBe(409);
    expect(staleErr?.code).toBe('STALE_RECORD_VERSION');
    expect(store.getMealLogs().find((m) => m.id === 'meal_aug21_b')?.status).toBe('active');

    // 2. Refresh preview & apply once + idempotent replay
    const refreshed = store.refreshProposal(initialProp.id);
    const applied = store.applyProposal(refreshed.id, {
      proposalHash: refreshed.proposalHash,
      idempotencyKey: refreshed.idempotencyKey,
    });
    expect(applied.idempotentReplay).toBe(false);
    expect(applied.proposal.applyCount).toBe(1);
    expect(applied.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);

    const replay = store.applyProposal(refreshed.id, {
      proposalHash: refreshed.proposalHash,
      idempotencyKey: refreshed.idempotencyKey,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.proposal.applyCount).toBe(1);

    // 3. Conflicting NUTRITION edit after merge (+70 kcal, +8g carbs) -> Undo MUST block (409) and NOT reactivate meal_aug21_b!
    store.updateMealLog('meal_aug21_a', {
      calories: 700,
      carbsG: 62,
      notes: 'Added extra grain scoop after merge',
    });
    expect(store.getSnapshot().aiReview.weeklySummary.totalCalories).toBe(5830);

    let undoConflictErr: DomainError | null = null;
    try {
      store.undoProposal(refreshed.id);
    } catch (err) {
      undoConflictErr = err as DomainError;
    }
    expect(undoConflictErr).toBeInstanceOf(DomainError);
    expect(undoConflictErr?.statusCode).toBe(409);
    expect(undoConflictErr?.code).toBe('UNDO_CONFLICT');

    // CRITICAL INVARIANT: meal_aug21_b is STILL merged, meal_aug21_a keeps 700 kcal, weekly calories stay 5,830 (NOT 6,020!)
    const duringConflict = store.getSnapshot();
    expect(duringConflict.aiReview.weeklySummary.totalCalories).toBe(5830);
    expect(duringConflict.aiReview.weeklySummary.activeMealCount).toBe(10);
    expect(duringConflict.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a')?.calories).toBe(700);
    expect(duringConflict.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')?.status).toBe('merged');
    expect(duringConflict.experiment.pairs.find((p) => p.pairId === 'pair_3')?.treatment.peakDeltaMgDl).toBe(28);

    const conflictProp = duringConflict.aiReview.proposals.find((p) => p.id === refreshed.id)!;
    expect(conflictProp.status).toBe('UNDO_CONFLICT');
    expect(conflictProp.undoOutcome?.skippedConflicts.length).toBe(2); // Calories + Carbohydrates
    const staleConflictHash = conflictProp.undoOutcome!.conflictHash!;
    const staleReviewedVersions = conflictProp.undoOutcome!.reviewedVersions!;

    // 4. SECOND CONTEXT saves an unseen newer edit (75g carbs + new title) while Context 1 conflict screen is open!
    store.updateMealLog('meal_aug21_a', {
      title: 'Updated Lunch Bowl — Context 2',
      carbsG: 75,
    });

    // Context 1 attempts stale 'force_restore_pre_merge' using old hash/versions -> MUST REJECT 409 STALE_UNDO_CONFLICT!
    let staleUndoResErr: DomainError | null = null;
    try {
      store.undoProposal(refreshed.id, {
        resolution: 'force_restore_pre_merge',
        conflictHash: staleConflictHash,
        expectedVersions: staleReviewedVersions,
      });
    } catch (err) {
      staleUndoResErr = err as DomainError;
    }
    expect(staleUndoResErr).toBeInstanceOf(DomainError);
    expect(staleUndoResErr?.statusCode).toBe(409);
    expect(staleUndoResErr?.code).toBe('STALE_UNDO_CONFLICT');

    // Assert ZERO mutations: 75g carbs & new title intact, split log still merged, weekly calories untouched!
    const afterStaleBlock = store.getSnapshot();
    const mealAfterBlock = afterStaleBlock.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a')!;
    expect(mealAfterBlock.carbsG).toBe(75);
    expect(mealAfterBlock.title).toBe('Updated Lunch Bowl — Context 2');
    expect(afterStaleBlock.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')?.status).toBe('merged');
    expect(afterStaleBlock.aiReview.weeklySummary.totalCalories).toBe(5830);

    // Refreshed conflict on proposal now reflects 75g & updated versions/hash
    const updatedConflictProp = afterStaleBlock.aiReview.proposals.find((p) => p.id === refreshed.id)!;
    expect(updatedConflictProp.undoOutcome?.conflictHash).not.toBe(staleConflictHash);
    expect(
      updatedConflictProp.undoOutcome?.skippedConflicts.some((c) => c.currentValue === '75g')
    ).toBe(true);

    // 5. Member confirms 'keep_merged' against updated hash -> consistent 5,830 kcal merged state
    const kept = store.undoProposal(refreshed.id, {
      resolution: 'keep_merged',
      conflictHash: updatedConflictProp.undoOutcome!.conflictHash!,
      expectedVersions: updatedConflictProp.undoOutcome!.reviewedVersions!,
    });
    expect(kept.undoOutcome.status).toBe('CONFLICT_RESOLVED_KEEP_MERGED');
    expect(kept.snapshot.aiReview.weeklySummary.totalCalories).toBe(5830);
    expect(kept.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')?.status).toBe('merged');

    // 6. Trigger Undo again & confirm 'force_restore_pre_merge' against live hash -> restores nutrition & split log (5,760 kcal) WHILE PRESERVING unrelated title & note edits!
    try {
      store.undoProposal(refreshed.id);
    } catch {
      // expected 409 UNDO_CONFLICT to populate fresh conflictHash
    }
    const freshConflict = store.getProposals().find((p) => p.id === refreshed.id)!.undoOutcome!;
    const forced = store.undoProposal(refreshed.id, {
      resolution: 'force_restore_pre_merge',
      conflictHash: freshConflict.conflictHash!,
      expectedVersions: freshConflict.reviewedVersions!,
    });
    expect(forced.snapshot.aiReview.weeklySummary.totalCalories).toBe(5760);
    expect(forced.snapshot.aiReview.weeklySummary.activeMealCount).toBe(11);
    const restoredA = forced.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_a')!;
    const restoredB = forced.snapshot.aiReview.mealLogs.find((m) => m.id === 'meal_aug21_b')!;
    expect(restoredA.calories).toBe(440);
    expect(restoredA.carbsG).toBe(38); // pre-merge carbs (from step 1 2nd-tab edit)
    expect(restoredA.title).toBe('Updated Lunch Bowl — Context 2'); // unrelated title edit PRESERVED!
    expect(restoredA.notes).toBe('Added extra grain scoop after merge'); // unrelated note edit PRESERVED!
    expect(restoredB.status).toBe('active');
    expect(restoredB.calories).toBe(190);
    expect(forced.snapshot.experiment.pairs.find((p) => p.pairId === 'pair_3')?.treatment.peakDeltaMgDl).toBe(31);
  });
});

describe('Meal edits validate before creating a new revision', () => {
  it.each([{calories:-10},{carbsG:-1},{proteinG:Infinity},{title:'  '},{loggedAtIso:'not a time'}])(
    'rejects %j without invalidating a pending review', patch => {
      const before = store.getSnapshot().aiReview.mealLogs;
      expect(() => store.updateMealLog('meal_aug21_a',patch)).toThrow();
      expect(store.getSnapshot().aiReview.mealLogs).toEqual(before);
    }
  );
});
