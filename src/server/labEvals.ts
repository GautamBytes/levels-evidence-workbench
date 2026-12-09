import type {
  BiomarkerVersionRecord,
  LabEvalCaseResult,
  LabEvalSuiteReport,
} from '../shared/types.js';
import {
  areValuesEquivalent,
  convertToCanonicalUnit,
  decideLabReconciliation,
} from './labEngine.js';

function baseVersion(overrides: Partial<BiomarkerVersionRecord>): BiomarkerVersionRecord {
  return {
    id: 'bv_seed_1',
    drawKey: 'draw_2026-08-14_ACC-2026-08412',
    biomarkerCode: 'glucose',
    biomarkerName: 'Glucose',
    documentId: 'doc_1',
    documentFilename: '01-quest-metabolic-acc08412-mgdl.pdf',
    labName: 'Quest Diagnostics (Synthetic)',
    accessionId: 'ACC-2026-08412',
    collectionTimeIso: '2026-08-14T08:10:00Z',
    reportedAtIso: '2026-08-15T11:20:00Z',
    revisionNumber: null,
    originalValue: 94,
    originalUnit: 'mg/dL',
    originalRefRange: '65-99 mg/dL',
    canonicalValue: 94,
    canonicalUnit: 'mg/dL',
    fastingStatus: 'CONFIRMED_FASTING',
    fastingNote: 'Confirmed (11h)',
    versionNumber: 1,
    reconciliationState: 'ACTIVE',
    reconciliationNote: 'Initial report',
    amendmentReason: null,
    supersedesVersionId: null,
    ...overrides,
  };
}

/**
 * Deterministic labeled eval suite covering all 5 required lab reconciliation domains:
 * 1. conversion  2. duplicate  3. amendment  4. ambiguous  5. fasting
 */
export function runLabEvalSuite(): LabEvalSuiteReport {
  const cases: LabEvalCaseResult[] = [];

  // --- CATEGORY 1: CONVERSION ---
  {
    const res = convertToCanonicalUnit('glucose', 5.22, 'mmol/L');
    cases.push({
      id: 'eval_conv_01',
      category: 'conversion',
      name: 'Glucose mmol/L -> mg/dL conversion (5.22 mmol/L -> 94.1 mg/dL)',
      passed: res.canonicalUnit === 'mg/dL' && Math.abs(res.canonicalValue - 94.1) <= 0.1,
      expected: '94.1 mg/dL',
      actual: `${res.canonicalValue} ${res.canonicalUnit}`,
    });
  }
  {
    const res = convertToCanonicalUnit('apob', 1.08, 'g/L');
    cases.push({
      id: 'eval_conv_02',
      category: 'conversion',
      name: 'ApoB g/L -> mg/dL conversion (1.08 g/L -> 108 mg/dL)',
      passed: res.canonicalUnit === 'mg/dL' && res.canonicalValue === 108,
      expected: '108 mg/dL',
      actual: `${res.canonicalValue} ${res.canonicalUnit}`,
    });
  }
  {
    const res = convertToCanonicalUnit('hba1c', 37, 'mmol/mol');
    cases.push({
      id: 'eval_conv_03',
      category: 'conversion',
      name: 'HbA1c IFCC mmol/mol -> NGSP % conversion (37 -> 5.5%)',
      passed: res.canonicalUnit === '%' && Math.abs(res.canonicalValue - 5.5) <= 0.1,
      expected: '5.5 %',
      actual: `${res.canonicalValue} ${res.canonicalUnit}`,
    });
  }
  {
    const res = convertToCanonicalUnit('insulin', 41.67, 'pmol/L');
    cases.push({
      id: 'eval_conv_04',
      category: 'conversion',
      name: 'Insulin pmol/L -> uIU/mL conversion (41.67 -> 6.0 uIU/mL)',
      passed: res.canonicalUnit === 'uIU/mL' && Math.abs(res.canonicalValue - 6.0) <= 0.05,
      expected: '6.0 uIU/mL',
      actual: `${res.canonicalValue} ${res.canonicalUnit}`,
    });
  }

  // --- CATEGORY 2: DUPLICATES ---
  {
    const existing = [baseVersion({})];
    const conv = convertToCanonicalUnit('glucose', 5.22, 'mmol/L');
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: conv.canonicalValue,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-15T16:45:00Z',
        documentType: 'PATIENT COPY',
        fastingStatus: 'UNKNOWN',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_dup_01',
      category: 'duplicate',
      name: 'Same accession + equivalent mmol/L report collapses to 1 trend point',
      passed: decision.action === 'COLLAPSE_DUPLICATE',
      expected: 'COLLAPSE_DUPLICATE',
      actual: decision.action,
    });
  }
  {
    const existing = [
      baseVersion({
        id: 'bv_apob_1',
        biomarkerCode: 'apob',
        biomarkerName: 'ApoB',
        originalValue: 108,
        canonicalValue: 108,
      }),
    ];
    const conv = convertToCanonicalUnit('apob', 1.08, 'g/L');
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'apob',
        canonicalValue: conv.canonicalValue,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-15T16:45:00Z',
        documentType: 'PATIENT COPY',
        fastingStatus: 'UNKNOWN',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_dup_02',
      category: 'duplicate',
      name: 'ApoB 1.08 g/L matches 108 mg/dL on same accession and collapses',
      passed: decision.action === 'COLLAPSE_DUPLICATE',
      expected: 'COLLAPSE_DUPLICATE',
      actual: decision.action,
    });
  }
  {
    const equiv = areValuesEquivalent('glucose', 94, 94.1);
    const nonEquiv = areValuesEquivalent('glucose', 94, 106);
    cases.push({
      id: 'eval_dup_03',
      category: 'duplicate',
      name: 'Equivalence tolerance accepts SI rounding (0.1 mg/dL) and rejects real delta (12 mg/dL)',
      passed: equiv && !nonEquiv,
      expected: 'equiv=true, nonEquiv=false',
      actual: `equiv=${equiv}, nonEquiv=${nonEquiv}`,
    });
  }

  // --- CATEGORY 3: AMENDMENTS ---
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 106,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-18T14:30:00Z',
        documentType: 'AMENDED REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: 'Analyzer calibration drift',
        supersedesAccessionId: 'ACC-2026-08412',
      },
      existing
    );
    cases.push({
      id: 'eval_amd_01',
      category: 'amendment',
      name: 'Authoritative amendment supersedes prior active version on same accession',
      passed: decision.action === 'APPLY_AMENDMENT' && decision.supersedesVersionId === 'bv_seed_1',
      expected: 'APPLY_AMENDMENT (supersedes bv_seed_1)',
      actual: `${decision.action} (supersedes ${decision.supersedesVersionId})`,
    });
  }
  {
    const existing = [
      baseVersion({
        id: 'bv_hba1c_1',
        biomarkerCode: 'hba1c',
        biomarkerName: 'HbA1c',
        originalValue: 5.5,
        originalUnit: '%',
        canonicalValue: 5.5,
        canonicalUnit: '%',
      }),
    ];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'hba1c',
        canonicalValue: 5.5,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-18T14:30:00Z',
        documentType: 'AMENDED REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: 'Only glucose and ApoB revised',
        supersedesAccessionId: 'ACC-2026-08412',
      },
      existing
    );
    cases.push({
      id: 'eval_amd_02',
      category: 'amendment',
      name: 'Unchanged analyte in amended panel does not fabricate a false supersession',
      passed: decision.action === 'COLLAPSE_DUPLICATE',
      expected: 'COLLAPSE_DUPLICATE',
      actual: decision.action,
    });
  }
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 109,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-16T09:00:00Z',
        documentType: 'PATIENT COPY',
        fastingStatus: 'UNKNOWN',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_amd_03',
      category: 'amendment',
      name: 'Conflicting value on same accession WITHOUT amendment header routes to manual review',
      passed: decision.action === 'ROUTE_AMBIGUOUS_REVIEW',
      expected: 'ROUTE_AMBIGUOUS_REVIEW',
      actual: decision.action,
    });
  }
  {
    // Late older amendment (Aug 17, 100 mg/dL) uploaded after Aug 18 (106 mg/dL)
    const existing = [
      baseVersion({
        id: 'bv_aug18_active',
        originalValue: 106,
        canonicalValue: 106,
        reportedAtIso: '2026-08-18T14:30:00Z',
        versionNumber: 2,
      }),
    ];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 100,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-17T10:00:00Z',
        documentType: 'AMENDED REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: 'Interim Aug 17 amendment uploaded late',
        supersedesAccessionId: 'ACC-2026-08412',
      },
      existing
    );
    cases.push({
      id: 'eval_amd_04',
      category: 'amendment',
      name: 'Late older amendment (Aug 17, 100 mg/dL) does not replace newer Aug 18 active report (106 mg/dL)',
      passed: decision.action === 'RECORD_SUPERSEDED_LATE_REPORT',
      expected: 'RECORD_SUPERSEDED_LATE_REPORT',
      actual: decision.action,
    });
  }
  {
    // Conflicting amendment with missing Reported At timestamp -> Needs review
    const existing = [
      baseVersion({
        id: 'bv_aug18_active',
        originalValue: 106,
        canonicalValue: 106,
        reportedAtIso: '2026-08-18T14:30:00Z',
        versionNumber: 2,
      }),
    ];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 103,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: null,
        documentType: 'AMENDED REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: 'Missing issuance timestamp',
        supersedesAccessionId: 'ACC-2026-08412',
      },
      existing
    );
    cases.push({
      id: 'eval_amd_05',
      category: 'amendment',
      name: 'Conflicting amendment with missing/unverifiable issuance timestamp routes to Needs review',
      passed: decision.action === 'ROUTE_AMBIGUOUS_REVIEW',
      expected: 'ROUTE_AMBIGUOUS_REVIEW',
      actual: decision.action,
    });
  }
  {
    // Conflicting amendment with EQUAL issuance timestamp and no revision numbers -> Needs review
    const existing = [
      baseVersion({
        id: 'bv_aug18_active',
        originalValue: 106,
        canonicalValue: 106,
        reportedAtIso: '2026-08-18T14:30:00Z',
        versionNumber: 2,
      }),
    ];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 102,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-18T14:30:00Z',
        documentType: 'AMENDED REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: 'Duplicate timestamp conflict',
        supersedesAccessionId: 'ACC-2026-08412',
      },
      existing
    );
    cases.push({
      id: 'eval_amd_06',
      category: 'amendment',
      name: 'Conflicting amendment with identical issuance timestamp routes to Needs review',
      passed: decision.action === 'ROUTE_AMBIGUOUS_REVIEW',
      expected: 'ROUTE_AMBIGUOUS_REVIEW',
      actual: decision.action,
    });
  }

  // --- CATEGORY 4: AMBIGUOUS MATCHES ---
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 101,
        accessionId: null,
        specimenId: null,
        collectionTimeIso: '2026-08-14T09:30:00Z',
        reportedAtIso: '2026-08-14T10:05:00Z',
        documentType: 'CLINIC PRINTOUT',
        fastingStatus: 'UNKNOWN',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_amb_01',
      category: 'ambiguous',
      name: 'Same-day printout with missing accession routes to ambiguous review queue',
      passed: decision.action === 'ROUTE_AMBIGUOUS_REVIEW',
      expected: 'ROUTE_AMBIGUOUS_REVIEW',
      actual: decision.action,
    });
  }
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 96,
        accessionId: null,
        specimenId: null,
        collectionTimeIso: '2026-09-02T08:00:00Z',
        reportedAtIso: '2026-09-03T08:00:00Z',
        documentType: 'CLINIC PRINTOUT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_amb_02',
      category: 'ambiguous',
      name: 'Missing accession on distinct non-colliding date creates separate draw with provenance',
      passed: decision.action === 'CREATE_NEW_DRAW',
      expected: 'CREATE_NEW_DRAW',
      actual: decision.action,
    });
  }

  // --- CATEGORY 5: FASTING CONTEXT ---
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 94.1,
        accessionId: 'ACC-2026-08412',
        specimenId: 'SPEC-99142-A',
        collectionTimeIso: '2026-08-14T08:10:00Z',
        reportedAtIso: '2026-08-15T16:45:00Z',
        documentType: 'PATIENT COPY',
        fastingStatus: 'UNKNOWN',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_fast_01',
      category: 'fasting',
      name: 'Unknown fasting status emits explicit warning and is never inferred as fasting',
      passed: Boolean(decision.preserveFastingWarning && decision.preserveFastingWarning.includes('Unknown')),
      expected: 'Explicit Unknown fasting warning present',
      actual: decision.preserveFastingWarning ?? 'none',
    });
  }
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 118,
        accessionId: 'ACC-2026-09100',
        specimenId: 'SPEC-99888-A',
        collectionTimeIso: '2026-08-20T14:00:00Z',
        reportedAtIso: '2026-08-21T09:00:00Z',
        documentType: 'FINAL REPORT',
        fastingStatus: 'NON_FASTING',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_fast_02',
      category: 'fasting',
      name: 'Non-fasting draw flags explicit fasting-comparison disclosure',
      passed: Boolean(decision.preserveFastingWarning && decision.preserveFastingWarning.includes('Non-Fasting')),
      expected: 'Explicit Non-Fasting warning present',
      actual: decision.preserveFastingWarning ?? 'none',
    });
  }
  {
    const existing = [baseVersion({})];
    const decision = decideLabReconciliation(
      {
        biomarkerCode: 'glucose',
        canonicalValue: 92,
        accessionId: 'ACC-2026-09101',
        specimenId: 'SPEC-99889-A',
        collectionTimeIso: '2026-08-22T07:50:00Z',
        reportedAtIso: '2026-08-23T09:00:00Z',
        documentType: 'FINAL REPORT',
        fastingStatus: 'CONFIRMED_FASTING',
        amendmentReason: null,
        supersedesAccessionId: null,
      },
      existing
    );
    cases.push({
      id: 'eval_fast_03',
      category: 'fasting',
      name: 'Confirmed fasting draw carries zero fasting-context warnings',
      passed: decision.preserveFastingWarning === null,
      expected: 'null (no warning)',
      actual: String(decision.preserveFastingWarning),
    });
  }

  const byCategory: Record<string, { passed: number; total: number }> = {};
  for (const c of cases) {
    const entry = byCategory[c.category] ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (c.passed) entry.passed += 1;
    byCategory[c.category] = entry;
  }

  const passed = cases.filter((c) => c.passed).length;
  return {
    total: cases.length,
    passed,
    failed: cases.length - passed,
    byCategory,
    cases,
  };
}
