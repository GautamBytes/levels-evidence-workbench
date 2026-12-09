import type {
  BiomarkerVersionRecord,
  ClinicianSummary,
  ClinicianSummaryCitation,
  FastingStatus,
  LabTrendPoint,
} from '../shared/types.js';

export interface CanonicalConversionResult {
  canonicalValue: number;
  canonicalUnit: string;
  converted: boolean;
  conversionFormula: string | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Deterministic unit normalization to canonical reporting units:
 * - glucose: mg/dL (1 mmol/L = 18.0182 mg/dL)
 * - apob: mg/dL (1 g/L = 100 mg/dL)
 * - hba1c: % (IFCC mmol/mol -> NGSP % via 0.09148 * mmol/mol + 2.152)
 * - insulin: uIU/mL (1 pmol/L = 1 / 6.945 uIU/mL)
 */
export function convertToCanonicalUnit(
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin',
  value: number,
  unit: string
): CanonicalConversionResult {
  const normUnit = unit.trim().toLowerCase();

  if (biomarkerCode === 'glucose') {
    if (normUnit === 'mg/dl') {
      return { canonicalValue: round1(value), canonicalUnit: 'mg/dL', converted: false, conversionFormula: null };
    }
    if (normUnit === 'mmol/l') {
      return {
        canonicalValue: round1(value * 18.0182),
        canonicalUnit: 'mg/dL',
        converted: true,
        conversionFormula: `${value} mmol/L × 18.0182 = ${round1(value * 18.0182)} mg/dL`,
      };
    }
    throw new Error(`Unsupported glucose unit: ${unit}`);
  }

  if (biomarkerCode === 'apob') {
    if (normUnit === 'mg/dl') {
      return { canonicalValue: round1(value), canonicalUnit: 'mg/dL', converted: false, conversionFormula: null };
    }
    if (normUnit === 'g/l') {
      return {
        canonicalValue: round1(value * 100),
        canonicalUnit: 'mg/dL',
        converted: true,
        conversionFormula: `${value} g/L × 100 = ${round1(value * 100)} mg/dL`,
      };
    }
    throw new Error(`Unsupported ApoB unit: ${unit}`);
  }

  if (biomarkerCode === 'hba1c') {
    if (normUnit === '%' || normUnit === '% ngsp') {
      return { canonicalValue: round2(value), canonicalUnit: '%', converted: false, conversionFormula: null };
    }
    if (normUnit === 'mmol/mol') {
      const pct = round1(0.09148 * value + 2.152);
      return {
        canonicalValue: pct,
        canonicalUnit: '%',
        converted: true,
        conversionFormula: `0.09148 × ${value} mmol/mol + 2.152 = ${pct}%`,
      };
    }
    throw new Error(`Unsupported HbA1c unit: ${unit}`);
  }

  if (biomarkerCode === 'insulin') {
    if (normUnit === 'uiu/ml' || normUnit === 'µiu/ml' || normUnit === 'miu/l') {
      return { canonicalValue: round2(value), canonicalUnit: 'uIU/mL', converted: false, conversionFormula: null };
    }
    if (normUnit === 'pmol/l') {
      const uiu = round2(value / 6.945);
      return {
        canonicalValue: uiu,
        canonicalUnit: 'uIU/mL',
        converted: true,
        conversionFormula: `${value} pmol/L ÷ 6.945 = ${uiu} uIU/mL`,
      };
    }
    throw new Error(`Unsupported insulin unit: ${unit}`);
  }

  throw new Error(`Unsupported biomarker code: ${biomarkerCode}`);
}

export function areValuesEquivalent(
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin',
  canonicalA: number,
  canonicalB: number
): boolean {
  const diff = Math.abs(canonicalA - canonicalB);
  if (biomarkerCode === 'glucose') return diff <= 1.0; // accounts for mmol/L 2-decimal rounding
  if (biomarkerCode === 'apob') return diff <= 1.0;
  if (biomarkerCode === 'hba1c') return diff <= 0.05;
  if (biomarkerCode === 'insulin') return diff <= 0.25;
  return diff <= 0.5;
}

export interface ReconciliationDecision {
  action:
    | 'CREATE_NEW_DRAW'
    | 'COLLAPSE_DUPLICATE'
    | 'APPLY_AMENDMENT'
    | 'RECORD_SUPERSEDED_LATE_REPORT'
    | 'ROUTE_AMBIGUOUS_REVIEW';
  drawKey: string;
  supersedesVersionId: string | null;
  reason: string;
  preserveFastingWarning: string | null;
}

export interface IncomingLabObservation {
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin';
  canonicalValue: number;
  accessionId: string | null;
  specimenId: string | null;
  collectionTimeIso: string;
  reportedAtIso: string | null;
  revisionNumber?: number | null;
  documentType: string;
  fastingStatus: FastingStatus;
  amendmentReason: string | null;
  supersedesAccessionId: string | null;
}

function parseVerifiedMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(iso.trim())) {
    return null;
  }
  const ms = Date.parse(iso.trim());
  return Number.isNaN(ms) ? null : ms;
}

type ChronologyComparison =
  | { order: 'NEWER'; basis: string }
  | { order: 'OLDER'; basis: string }
  | { order: 'UNVERIFIABLE'; basis: string };

/**
 * Compares authoritative revision order first (when both reports declare revision numbers),
 * then verified issuance chronology (reportedAtIso). Never lets upload order override chronology.
 */
function compareAmendmentChronology(
  incoming: IncomingLabObservation,
  active: BiomarkerVersionRecord
): ChronologyComparison {
  const incRev = incoming.revisionNumber ?? null;
  const actRev = active.revisionNumber ?? null;

  if (incRev !== null && actRev !== null) {
    if (incRev > actRev) {
      return { order: 'NEWER', basis: `revision #${incRev} > active revision #${actRev}` };
    }
    if (incRev < actRev) {
      return { order: 'OLDER', basis: `revision #${incRev} < active revision #${actRev}` };
    }
    // Equal revision numbers -> fall through to verified timestamp check
  }

  const incMs = parseVerifiedMs(incoming.reportedAtIso);
  const actMs = parseVerifiedMs(active.reportedAtIso);

  if (incMs === null || actMs === null) {
    return {
      order: 'UNVERIFIABLE',
      basis:
        incMs === null
          ? 'incoming amendment is missing a verified issuance timestamp (Reported At) and authoritative revision number'
          : 'active record lacks a verified issuance timestamp to confirm chronology',
    };
  }

  if (incMs > actMs) {
    return {
      order: 'NEWER',
      basis: `reported ${incoming.reportedAtIso} is newer than active ${active.reportedAtIso}`,
    };
  }
  if (incMs < actMs) {
    return {
      order: 'OLDER',
      basis: `reported ${incoming.reportedAtIso} is older than active ${active.reportedAtIso}`,
    };
  }

  return {
    order: 'UNVERIFIABLE',
    basis: `identical issuance timestamp (${incoming.reportedAtIso}) with conflicting values and no distinct revision numbers`,
  };
}

/**
 * Pure reconciliation rule engine deciding how an incoming lab biomarker row
 * relates to existing biomarker versions.
 */
export function decideLabReconciliation(
  incoming: IncomingLabObservation,
  existingVersions: BiomarkerVersionRecord[]
): ReconciliationDecision {
  const sameBiomarker = existingVersions.filter(
    (v) =>
      v.biomarkerCode === incoming.biomarkerCode &&
      v.reconciliationState !== 'EXCLUDED_BY_REVIEWER' &&
      v.reconciliationState !== 'AMBIGUOUS_PENDING_REVIEW'
  );

  const isAmendmentDoc =
    /amend|correct|revis/i.test(incoming.documentType) ||
    Boolean(incoming.supersedesAccessionId) ||
    Boolean(incoming.amendmentReason);

  const fastingWarning =
    incoming.fastingStatus === 'UNKNOWN'
      ? 'Fasting status is Unknown on this document; kept explicit and never inferred as fasting.'
      : incoming.fastingStatus === 'NON_FASTING'
        ? 'Marked Non-Fasting; excluded from fasting-only trend comparisons without disclosure.'
        : null;

  // 1. Deterministic match by Accession ID (or Supersedes Accession ID)
  const targetAccession = incoming.supersedesAccessionId ?? incoming.accessionId;
  if (targetAccession) {
    const matchedActive = sameBiomarker.find(
      (v) => v.accessionId === targetAccession && v.reconciliationState === 'ACTIVE'
    );

    if (matchedActive) {
      const equivalent = areValuesEquivalent(
        incoming.biomarkerCode,
        matchedActive.canonicalValue,
        incoming.canonicalValue
      );

      if (isAmendmentDoc) {
        if (equivalent) {
          return {
            action: 'COLLAPSE_DUPLICATE',
            drawKey: matchedActive.drawKey,
            supersedesVersionId: null,
            reason: `Amended report repeats unchanged ${incoming.biomarkerCode} value for ${targetAccession}; kept linked to single draw point.`,
            preserveFastingWarning: fastingWarning,
          };
        }

        const chronology = compareAmendmentChronology(incoming, matchedActive);
        if (chronology.order === 'NEWER') {
          return {
            action: 'APPLY_AMENDMENT',
            drawKey: matchedActive.drawKey,
            supersedesVersionId: matchedActive.id,
            reason: `Authoritative newer amendment for ${targetAccession} (${chronology.basis}) supersedes v${matchedActive.versionNumber} (${matchedActive.canonicalValue} -> ${incoming.canonicalValue}). Both versions preserved.`,
            preserveFastingWarning: fastingWarning,
          };
        }

        if (chronology.order === 'OLDER') {
          return {
            action: 'RECORD_SUPERSEDED_LATE_REPORT',
            drawKey: matchedActive.drawKey,
            supersedesVersionId: null,
            reason: `Late-arriving older amendment for ${targetAccession} (${chronology.basis}) preserved with full provenance; newer active value (${matchedActive.canonicalValue} ${matchedActive.canonicalUnit}) kept active.`,
            preserveFastingWarning: fastingWarning,
          };
        }

        return {
          action: 'ROUTE_AMBIGUOUS_REVIEW',
          drawKey: matchedActive.drawKey,
          supersedesVersionId: null,
          reason: `Conflicting amendment for ${targetAccession} (${incoming.canonicalValue} vs active ${matchedActive.canonicalValue}) has unverifiable ordering (${chronology.basis}). Routed to Needs review.`,
          preserveFastingWarning: fastingWarning,
        };
      }

      if (equivalent) {
        return {
          action: 'COLLAPSE_DUPLICATE',
          drawKey: matchedActive.drawKey,
          supersedesVersionId: null,
          reason: `Matched accession ${targetAccession} with equivalent canonical value (${incoming.canonicalValue} ≈ ${matchedActive.canonicalValue}); collapsed into 1 trend point while preserving original unit & document citation.`,
          preserveFastingWarning: fastingWarning,
        };
      }

      // Same accession, non-amendment document, conflicting numeric value -> route to manual review!
      return {
        action: 'ROUTE_AMBIGUOUS_REVIEW',
        drawKey: matchedActive.drawKey,
        supersedesVersionId: null,
        reason: `Same accession ${targetAccession} but conflicting value (${incoming.canonicalValue} vs ${matchedActive.canonicalValue}) without an authoritative amendment header. Routed for manual review.`,
        preserveFastingWarning: fastingWarning,
      };
    }

    // New draw with an accession ID
    const datePart = incoming.collectionTimeIso.slice(0, 10);
    return {
      action: 'CREATE_NEW_DRAW',
      drawKey: `draw_${datePart}_${targetAccession}`,
      supersedesVersionId: null,
      reason: `Recorded new draw keyed by accession ${targetAccession}.`,
      preserveFastingWarning: fastingWarning,
    };
  }

  // 2. No Accession ID: check if another draw exists within ±12 hours for same biomarker
  const incomingMs = Date.parse(incoming.collectionTimeIso);
  const nearbyActive = sameBiomarker.find((v) => {
    if (v.reconciliationState !== 'ACTIVE') return false;
    const diffHours = Math.abs(Date.parse(v.collectionTimeIso) - incomingMs) / 3600000;
    return diffHours <= 12;
  });

  if (nearbyActive) {
    return {
      action: 'ROUTE_AMBIGUOUS_REVIEW',
      drawKey: nearbyActive.drawKey,
      supersedesVersionId: null,
      reason: `Missing accession/specimen identifier and collection time is within 12 hours of existing draw ${nearbyActive.accessionId ?? nearbyActive.drawKey}. Held from trend chart pending manual review.`,
      preserveFastingWarning: fastingWarning,
    };
  }

  // Distinct date with no nearby collision: record as its own draw (still tagging fasting context explicitly)
  const datePart = incoming.collectionTimeIso.slice(0, 10);
  return {
    action: 'CREATE_NEW_DRAW',
    drawKey: `draw_${datePart}_noacc_${Math.abs(incomingMs % 100000)}`,
    supersedesVersionId: null,
    reason: 'Distinct draw date with no competing same-day specimen; recorded with explicit missing-accession provenance.',
    preserveFastingWarning: fastingWarning,
  };
}

/**
 * Builds deduplicated longitudinal trend points per biomarker from all version records.
 * Crucially: DUPLICATE_COLLAPSED and SUPERSEDED versions attach as citations on the
 * single ACTIVE trend point so duplicates NEVER add a second point on the trend chart.
 */
export function buildLabTrends(
  versions: BiomarkerVersionRecord[]
): Record<'glucose' | 'apob' | 'hba1c', LabTrendPoint[]> {
  const result: Record<'glucose' | 'apob' | 'hba1c', LabTrendPoint[]> = {
    glucose: [],
    apob: [],
    hba1c: [],
  };

  for (const code of ['glucose', 'apob', 'hba1c'] as const) {
    const codeVersions = versions.filter(
      (v) =>
        v.biomarkerCode === code &&
        v.reconciliationState !== 'AMBIGUOUS_PENDING_REVIEW' &&
        v.reconciliationState !== 'EXCLUDED_BY_REVIEWER'
    );

    const byDraw = new Map<string, BiomarkerVersionRecord[]>();
    for (const v of codeVersions) {
      const list = byDraw.get(v.drawKey) ?? [];
      list.push(v);
      byDraw.set(v.drawKey, list);
    }

    const points: LabTrendPoint[] = [];
    for (const [drawKey, group] of byDraw.entries()) {
      const sorted = [...group].sort((a, b) => a.versionNumber - b.versionNumber);
      const active =
        sorted.find((v) => v.reconciliationState === 'ACTIVE') ?? sorted[sorted.length - 1];
      if (!active) continue;

      const superseded =
        (active.supersedesVersionId
          ? sorted.find((v) => v.id === active.supersedesVersionId)
          : sorted.find((v) => v.reconciliationState === 'SUPERSEDED')) ?? null;
      const duplicates = sorted.filter((v) => v.reconciliationState === 'DUPLICATE_COLLAPSED');

      points.push({
        drawKey,
        collectionTimeIso: active.collectionTimeIso,
        biomarkerCode: code,
        biomarkerName: active.biomarkerName,
        canonicalValue: active.canonicalValue,
        canonicalUnit: active.canonicalUnit,
        activeVersionId: active.id,
        activeOriginalDisplay: `${active.originalValue} ${active.originalUnit}`,
        activeRefRange: active.originalRefRange,
        activeDocumentFilename: active.documentFilename,
        fastingStatus: active.fastingStatus,
        isAmended: Boolean(superseded),
        priorValue: superseded ? superseded.canonicalValue : null,
        duplicateSourceCount: duplicates.length,
        sourceCitations: sorted.map((v) => ({
          documentId: v.documentId,
          filename: v.documentFilename,
          originalDisplay: `${v.originalValue} ${v.originalUnit}`,
          originalRefRange: v.originalRefRange,
          fastingStatus: v.fastingStatus,
          state: v.reconciliationState,
          reportedAtIso: v.reportedAtIso,
        })),
      });
    }

    points.sort((a, b) => Date.parse(a.collectionTimeIso) - Date.parse(b.collectionTimeIso));
    result[code] = points;
  }

  return result;
}

/**
 * Evaluates whether a prepared Clinician Summary's cited biomarker versions are still active.
 * If an authoritative amendment superseded any cited version, marks the summary NEEDS_RE_REVIEW.
 */
export function evaluateClinicianSummaryStaleness(
  summary: ClinicianSummary,
  versions: BiomarkerVersionRecord[]
): ClinicianSummary {
  const updatedCitations: ClinicianSummaryCitation[] = summary.citations.map((c) => {
    const citedRec = versions.find((v) => v.id === c.citedVersionId);
    const activeForDraw = citedRec
      ? versions.find(
          (v) =>
            v.drawKey === citedRec.drawKey &&
            v.biomarkerCode === citedRec.biomarkerCode &&
            v.reconciliationState === 'ACTIVE'
        )
      : undefined;

    if (!activeForDraw) {
      return c;
    }

    const isStale = activeForDraw.id !== c.citedVersionId;
    return {
      ...c,
      currentActiveVersionId: activeForDraw.id,
      currentValueDisplay: `${activeForDraw.originalValue} ${activeForDraw.originalUnit}`,
      currentDocumentFilename: activeForDraw.documentFilename,
      isStale,
    };
  });

  const staleItems = updatedCitations.filter((c) => c.isStale);
  if (staleItems.length > 0) {
    const details = staleItems
      .map(
        (s) =>
          `${s.biomarkerName} changed from ${s.citedValueDisplay} to ${s.currentValueDisplay} (${s.currentDocumentFilename})`
      )
      .join('; ');
    return {
      ...summary,
      status: 'NEEDS_RE_REVIEW',
      staleReason: `Source amendment detected after summary preparation: ${details}. Publishing is blocked until the simulated clinician re-reviews against the updated source.`,
      citations: updatedCitations,
    };
  }

  return {
    ...summary,
    citations: updatedCitations,
  };
}
