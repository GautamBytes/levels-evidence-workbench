export type CgmRouteType = 'dexcom_g6_apple_health' | 'dexcom_g6_direct_sim';

export interface MemberProfile {
  id: string;
  displayName: string;
  email: string;
  cgmDevice: string;
  cgmRouteLabel: string;
  simulatedClockIso: string;
}

export interface ExperimentEligibilityRules {
  minValidPairs: number;
  maxGapMinutesInWindow: number;
  minSamplesInWindow: number;
  baselineWindowMinutes: number;
  comparisonWindowMinutes: number;
  routeBackfillDelayMinutes: number;
  minSleepHours: number;
  sameMealRequired: boolean;
  mealTemplateId: string;
  templateTargetCalories: number;
  templateTargetCarbsG: number;
  maxCarbDeltaG: number;
  maxCalorieDeltaKcal: number;
}

export interface ExperimentPlan {
  id: string;
  memberId: string;
  title: string;
  question: string;
  mealTemplateId: string;
  mealTemplate: string;
  controlLabel: string;
  treatmentLabel: string;
  primaryMetricLabel: string;
  secondaryMetricLabel: string;
  rules: ExperimentEligibilityRules;
}

export interface CgmSample {
  id: string;
  sessionId: string;
  timestampIso: string;
  glucoseMgDl: number;
  sourceRoute: CgmRouteType;
  delivered: boolean;
  availableAtIso: string;
}

export interface ExperimentSessionRecord {
  id: string;
  pairId: string;
  arm: 'control' | 'treatment';
  sessionDate: string;
  mealStartIso: string;
  linkedMealLogId: string | null;
  sleepHours: number;
  activitySummary: string;
  sourceRoute: CgmRouteType;
  expectedBackfillIso: string | null;
}

export interface SessionTracePoint {
  offsetMin: number;
  timestampIso: string;
  glucoseMgDl: number | null;
  delivered: boolean;
}

export interface GapSegment {
  startOffsetMin: number;
  endOffsetMin: number;
  durationMin: number;
  location: 'start' | 'interior' | 'end' | 'full_window';
}

export interface ComputedSessionMetrics {
  sessionId: string;
  arm: 'control' | 'treatment';
  sessionDate: string;
  mealStartIso: string;
  linkedMealLogId: string | null;
  linkedMealLogIds: string[];
  linkedMealTitle: string | null;
  linkedMealTemplateId: string | null;
  linkedMealCalories: number | null;
  linkedMealCarbsG: number | null;
  mealMatchStatus: 'MATCHED' | 'MISMATCH_TEMPLATE' | 'MISMATCH_COMPOSITION' | 'INSUFFICIENT_EVIDENCE';
  mealMatchReason: string;
  sleepHours: number;
  activitySummary: string;
  sourceRoute: CgmRouteType;
  expectedBackfillIso: string | null;
  status: 'VALID' | 'EXCLUDED_SENSOR_GAP' | 'EXCLUDED_MEAL_MISMATCH' | 'PENDING_BACKFILL';
  exclusionReason: string | null;
  baselineMgDl: number | null;
  peakMgDl: number | null;
  peakDeltaMgDl: number | null;
  iauc2hMgDlMin: number | null;
  sampleCountInWindow: number;
  expectedSamplesInWindow: number;
  maxGapMinutes: number;
  gaps: GapSegment[];
  trace: SessionTracePoint[];
}

export type PairEligibilityStatus = 'INCLUDED' | 'EXCLUDED' | 'PENDING_BACKFILL';

export interface ComputedExperimentPair {
  pairId: string;
  pairNumber: number;
  label: string;
  status: PairEligibilityStatus;
  reason: string;
  control: ComputedSessionMetrics;
  treatment: ComputedSessionMetrics;
  observedPeakDeltaDiffMgDl: number | null;
  observedIaucDiffMgDlMin: number | null;
  apparentPeakDeltaDiffMgDl: number | null;
}

export type ExperimentVerdictStatus =
  | 'PENDING_BACKFILL'
  | 'INCONCLUSIVE'
  | 'OBSERVED_DIFFERENCE';

export interface ExperimentAnalysis {
  plan: ExperimentPlan;
  status: ExperimentVerdictStatus;
  headline: string;
  explanation: string;
  nextAction: string;
  validPairCount: number;
  requiredPairCount: number;
  excludedPairCount: number;
  pendingPairCount: number;
  meanPairedDiffMgDl: number | null;
  medianPairedDiffMgDl: number | null;
  spreadMinMgDl: number | null;
  spreadMaxMgDl: number | null;
  meanRelativeChangePct: number | null;
  supportingPairIds: string[];
  pairs: ComputedExperimentPair[];
}

// --- Meal Logs & Weekly Summary (Shared across Screen 1 & Screen 3) ---

export interface MealLog {
  id: string;
  memberId: string;
  title: string;
  mealTemplateId: string | null;
  loggedAtIso: string;
  mealDate: string;
  mealType: 'breakfast' | 'lunch' | 'dinner' | 'snack';
  calories: number;
  carbsG: number;
  proteinG: number;
  fatG: number;
  fiberG: number;
  notes: string;
  linkedSessionId: string | null;
  linkedPairId: string | null;
  status: 'active' | 'merged';
  mergedIntoId: string | null;
  recordVersion: number;
  updatedAtIso: string;
  updatedBy: 'member' | 'ai_mcp' | 'system';
}

export interface WeeklySummary {
  id: string;
  weekLabel: string;
  startDate: string;
  endDate: string;
  activeMealCount: number;
  mergedMealCount: number;
  potentialDuplicateCount: number;
  totalCalories: number;
  avgMealCarbsG: number;
  avgLunchPeakDeltaMgDl: number;
  meanZoneScore: number;
  lastRecalculatedIso: string;
}

// --- Lab Result Reconciliation (Screen 2) ---

export type FastingStatus = 'CONFIRMED_FASTING' | 'NON_FASTING' | 'UNKNOWN';
export type LabDocumentRole =
  | 'ORIGINAL'
  | 'DUPLICATE_EQUIVALENT'
  | 'AMENDMENT'
  | 'SUPERSEDED_LATE_REPORT'
  | 'AMBIGUOUS';

export interface LabDocumentRecord {
  id: string;
  filename: string;
  sha256: string;
  labName: string;
  documentType: string;
  role: LabDocumentRole;
  accessionId: string | null;
  specimenId: string | null;
  collectionTimeIso: string;
  reportedAtIso: string | null;
  revisionNumber: number | null;
  fastingStatus: FastingStatus;
  fastingNote: string;
  amendmentReason: string | null;
  supersedesAccessionId: string | null;
  uploadedAtIso: string;
  rawExtractedText: string;
}

export interface BiomarkerVersionRecord {
  id: string;
  drawKey: string;
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin';
  biomarkerName: string;
  documentId: string;
  documentFilename: string;
  labName: string;
  accessionId: string | null;
  collectionTimeIso: string;
  reportedAtIso: string | null;
  revisionNumber: number | null;
  originalValue: number;
  originalUnit: string;
  originalRefRange: string;
  canonicalValue: number;
  canonicalUnit: string;
  fastingStatus: FastingStatus;
  fastingNote: string;
  versionNumber: number;
  reconciliationState:
    | 'ACTIVE'
    | 'DUPLICATE_COLLAPSED'
    | 'SUPERSEDED'
    | 'AMBIGUOUS_PENDING_REVIEW'
    | 'EXCLUDED_BY_REVIEWER';
  reconciliationNote: string;
  amendmentReason: string | null;
  supersedesVersionId: string | null;
}

export interface LabTrendPoint {
  drawKey: string;
  collectionTimeIso: string;
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin';
  biomarkerName: string;
  canonicalValue: number;
  canonicalUnit: string;
  activeVersionId: string;
  activeOriginalDisplay: string;
  activeRefRange: string;
  activeDocumentFilename: string;
  fastingStatus: FastingStatus;
  isAmended: boolean;
  priorValue: number | null;
  duplicateSourceCount: number;
  sourceCitations: Array<{
    documentId: string;
    filename: string;
    originalDisplay: string;
    originalRefRange: string;
    fastingStatus: FastingStatus;
    state: BiomarkerVersionRecord['reconciliationState'];
    reportedAtIso: string | null;
  }>;
}

export interface AmbiguousLabMatch {
  id: string;
  documentId: string;
  filename: string;
  biomarkerCode: string;
  biomarkerName: string;
  originalValue: number;
  originalUnit: string;
  canonicalValue: number;
  canonicalUnit: string;
  collectionTimeIso: string;
  fastingStatus: FastingStatus;
  candidateDrawKey: string;
  reason: string;
  status:
    | 'PENDING_REVIEW'
    | 'RESOLVED_SEPARATE_DRAW'
    | 'RESOLVED_DUPLICATE'
    | 'RESOLVED_PROMOTED_AMENDMENT'
    | 'RESOLVED_EXCLUDED';
  resolvedAtIso: string | null;
}

export interface ClinicianSummaryCitation {
  biomarkerCode: 'glucose' | 'apob' | 'hba1c';
  biomarkerName: string;
  citedVersionId: string;
  citedValueDisplay: string;
  citedDocumentFilename: string;
  currentActiveVersionId: string;
  currentValueDisplay: string;
  currentDocumentFilename: string;
  isStale: boolean;
}

export interface ClinicianSummary {
  id: string;
  memberId: string;
  title: string;
  preparedBy: string;
  status: 'PREPARED' | 'NEEDS_RE_REVIEW' | 'PUBLISHED_SIMULATED';
  summaryNarrative: string;
  staleReason: string | null;
  lastReviewedAtIso: string;
  publishedAtIso: string | null;
  blockedPublishAttempts: number;
  citations: ClinicianSummaryCitation[];
}

export interface AvailableFixturePdf {
  id: string;
  filename: string;
  label: string;
  description: string;
  alreadyUploaded: boolean;
}

export interface LabReconciliationState {
  documents: LabDocumentRecord[];
  versions: BiomarkerVersionRecord[];
  trendByBiomarker: Record<'glucose' | 'apob' | 'hba1c', LabTrendPoint[]>;
  ambiguousQueue: AmbiguousLabMatch[];
  clinicianSummary: ClinicianSummary;
  availableFixtures: AvailableFixturePdf[];
}

// --- AI Log Change Review via Local MCP (Screen 3) ---

export interface FieldDiffEntry {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ImpactPreview {
  affectedExperimentPairId: string;
  affectedExperimentPairLabel: string;
  pairBeforePeakDeltaMgDl: number | null;
  pairAfterPeakDeltaMgDl: number | null;
  pairBeforeDiffMgDl: number | null;
  pairAfterDiffMgDl: number | null;
  affectedWeeklySummaryId: string;
  weeklyBeforeActiveMeals: number;
  weeklyAfterActiveMeals: number;
  weeklyBeforeZoneScore: number;
  weeklyAfterZoneScore: number;
  weeklyBeforeAvgCarbsG: number;
  weeklyAfterAvgCarbsG: number;
}

export interface UndoConflictItem {
  recordId: string;
  recordTitle: string;
  field: string;
  postApplyValue: string;
  currentValue: string;
  wouldRestoreToValue: string;
  expectedPostApplyVersion: number;
  currentVersion: number;
  reason: string;
}

export interface PreservedManualEdit {
  recordId: string;
  field: string;
  preservedValue: string;
}

export interface UndoOutcome {
  executedAtIso: string;
  status:
    | 'FULL_UNDO'
    | 'UNDO_PRESERVED_LATER_EDIT'
    | 'UNDO_BLOCKED_CONFLICT'
    | 'CONFLICT_RESOLVED_KEEP_MERGED';
  conflictHash: string | null;
  reviewedVersions: Record<string, number> | null;
  restoredRecordIds: string[];
  preservedEdits: PreservedManualEdit[];
  skippedConflicts: UndoConflictItem[];
  summaryMessage: string;
}

export interface AiChangeProposal {
  id: string;
  clientName: string;
  toolName: string;
  rationale: string;
  primaryMealId: string;
  duplicateMealId: string;
  status: 'PENDING_REVIEW' | 'APPLIED' | 'UNDONE' | 'UNDO_CONFLICT' | 'SUPERSEDED';
  proposalHash: string;
  idempotencyKey: string;
  expectedVersions: Record<string, number>;
  currentVersions: Record<string, number>;
  isStale: boolean;
  staleConflicts: Array<{
    recordId: string;
    expectedVersion: number;
    currentVersion: number;
    currentUpdatedBy: string;
  }>;
  beforePrimary: MealLog;
  beforeDuplicate: MealLog;
  proposedMerged: {
    title: string;
    loggedAtIso: string;
    calories: number;
    carbsG: number;
    proteinG: number;
    fatG: number;
    fiberG: number;
    notes: string;
  };
  fieldDiffs: FieldDiffEntry[];
  impactPreview: ImpactPreview;
  createdAtIso: string;
  appliedAtIso: string | null;
  postApplyVersions: Record<string, number> | null;
  applyCount: number;
  undoOutcome: UndoOutcome | null;
}

export interface AiReviewState {
  proposals: AiChangeProposal[];
  mealLogs: MealLog[];
  weeklySummary: WeeklySummary;
  auditEvents: Array<{
    id: string;
    timestampIso: string;
    actor: string;
    action: string;
    detail: string;
    outcome: 'OK' | 'BLOCKED' | 'CONFLICT' | 'REPLAY';
  }>;
}

export interface LabEvalCaseResult {
  id: string;
  category: 'conversion' | 'duplicate' | 'amendment' | 'ambiguous' | 'fasting';
  name: string;
  passed: boolean;
  expected: string;
  actual: string;
}

export interface LabEvalSuiteReport {
  total: number;
  passed: number;
  failed: number;
  byCategory: Record<string, { passed: number; total: number }>;
  cases: LabEvalCaseResult[];
}

export interface WorkbenchSnapshot {
  member: MemberProfile;
  experiment: ExperimentAnalysis;
  labs: LabReconciliationState;
  aiReview: AiReviewState;
  evals: LabEvalSuiteReport;
}
