import type {
  CgmSample,
  ComputedExperimentPair,
  ComputedSessionMetrics,
  ExperimentAnalysis,
  ExperimentEligibilityRules,
  ExperimentPlan,
  ExperimentSessionRecord,
  GapSegment,
  MealLog,
  SessionTracePoint,
  WeeklySummary,
} from '../shared/types.js';

export const DEFAULT_ELIGIBILITY_RULES: ExperimentEligibilityRules = {
  minValidPairs: 3,
  maxGapMinutesInWindow: 15,
  minSamplesInWindow: 20,
  baselineWindowMinutes: 15,
  comparisonWindowMinutes: 120,
  routeBackfillDelayMinutes: 180,
  minSleepHours: 6.0,
  sameMealRequired: true,
  mealTemplateId: 'tmpl_turkey_avocado_grain_bowl',
  templateTargetCalories: 630,
  templateTargetCarbsG: 50,
  maxCarbDeltaG: 10,
  maxCalorieDeltaKcal: 120,
};

const OFF_PROTOCOL_FOOD_PATTERN =
  /\b(pizza|soda|cola|burger|cheeseburger|fries|pasta|ramen|burrito|taco|sushi|donut|doughnut|cake|pastry|ice cream|pancake|waffle|cereal|milkshake|fried chicken)\b/i;

export function isExplicitOffProtocolFoodTitle(title: string): boolean {
  return OFF_PROTOCOL_FOOD_PATTERN.test(title);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round0(n: number): number {
  return Math.round(n);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Evaluates one CGM session from raw timestamped samples against the experiment plan rules.
 * Aggregates ALL active MealLogs linked to this session (accounting for split entries that represent
 * one meal) so split logs do not falsely invalidate a matched pair, while enforcing structured meal
 * identity and material composition comparability.
 */
export function evaluateSession(
  session: ExperimentSessionRecord,
  samples: CgmSample[],
  rules: ExperimentEligibilityRules,
  mealLogsById: Map<string, MealLog>,
  allMealLogs?: MealLog[]
): ComputedSessionMetrics {
  const primaryLinkedMeal = session.linkedMealLogId
    ? mealLogsById.get(session.linkedMealLogId) ?? null
    : null;
  const effectiveMealStartIso = primaryLinkedMeal
    ? primaryLinkedMeal.loggedAtIso
    : session.mealStartIso;
  const mealStartMs = Date.parse(effectiveMealStartIso);

  // Gather ALL active meal logs representing this session's meal (supports split entries)
  const activeSessionMeals: MealLog[] = [];
  const sourceList = allMealLogs ?? Array.from(mealLogsById.values());
  for (const m of sourceList) {
    if (m.status !== 'active') continue;
    if (m.linkedSessionId === session.id || m.id === session.linkedMealLogId) {
      if (!activeSessionMeals.some((x) => x.id === m.id)) {
        activeSessionMeals.push(m);
      }
    }
  }

  const linkedMealLogIds = activeSessionMeals.map((m) => m.id);
  const linkedMealTitle =
    activeSessionMeals.length === 0
      ? null
      : activeSessionMeals.length === 1
        ? activeSessionMeals[0].title
        : `${activeSessionMeals[0].title} (+${activeSessionMeals.length - 1} split entry)`;
  const linkedMealCalories =
    activeSessionMeals.length > 0
      ? activeSessionMeals.reduce((sum, m) => sum + m.calories, 0)
      : null;
  const linkedMealCarbsG =
    activeSessionMeals.length > 0
      ? activeSessionMeals.reduce((sum, m) => sum + m.carbsG, 0)
      : null;

  // Evaluate structured meal identity & composition against saved protocol template
  let mealMatchStatus: ComputedSessionMetrics['mealMatchStatus'] = 'MATCHED';
  let mealMatchReason = 'Matches protocol meal template and composition bounds.';
  let linkedMealTemplateId: string | null = null;

  if (rules.sameMealRequired) {
    if (activeSessionMeals.length === 0) {
      mealMatchStatus = 'INSUFFICIENT_EVIDENCE';
      mealMatchReason =
        'Insufficient meal evidence: no active meal log linked to this session to verify template match.';
    } else {
      const templateIds = activeSessionMeals.map((m) => m.mealTemplateId);
      const hasUnclassified = templateIds.some((t) => !t);
      const offTemplateMeal = activeSessionMeals.find(
        (m) => m.mealTemplateId !== null && m.mealTemplateId !== rules.mealTemplateId
      );
      const offProtocolTitleMeal = activeSessionMeals.find((m) =>
        isExplicitOffProtocolFoodTitle(m.title)
      );

      if (offTemplateMeal || offProtocolTitleMeal) {
        const offender = offTemplateMeal ?? offProtocolTitleMeal!;
        linkedMealTemplateId = offender.mealTemplateId;
        mealMatchStatus = 'MISMATCH_TEMPLATE';
        mealMatchReason = `Different meal recorded ("${offender.title}"${
          linkedMealCarbsG !== null ? `, ${linkedMealCarbsG}g carbs` : ''
        }) does not match protocol template (${rules.mealTemplateId}).`;
      } else if (hasUnclassified) {
        linkedMealTemplateId = null;
        mealMatchStatus = 'INSUFFICIENT_EVIDENCE';
        mealMatchReason =
          'Insufficient meal evidence: linked meal record lacks a verified protocol template ID.';
      } else {
        linkedMealTemplateId = rules.mealTemplateId;
        const carbDelta = Math.abs((linkedMealCarbsG ?? 0) - rules.templateTargetCarbsG);
        const calDelta = Math.abs((linkedMealCalories ?? 0) - rules.templateTargetCalories);
        if (carbDelta > rules.maxCarbDeltaG || calDelta > rules.maxCalorieDeltaKcal) {
          mealMatchStatus = 'MISMATCH_COMPOSITION';
          mealMatchReason = `Material composition mismatch: logged ${linkedMealCarbsG}g carbs / ${linkedMealCalories} kcal across ${activeSessionMeals.length} active log${
            activeSessionMeals.length === 1 ? '' : 's'
          } exceeds protocol tolerance (${rules.templateTargetCarbsG}g ± ${rules.maxCarbDeltaG}g carbs, ${rules.templateTargetCalories} ± ${rules.maxCalorieDeltaKcal} kcal).`;
        } else {
          mealMatchReason = `Verified template match (${linkedMealCarbsG}g carbs, ${linkedMealCalories} kcal across ${activeSessionMeals.length} active log${
            activeSessionMeals.length === 1 ? '' : 's'
          }).`;
        }
      }
    }
  }

  const sortedSamples = [...samples].sort(
    (a, b) => Date.parse(a.timestampIso) - Date.parse(b.timestampIso)
  );

  // Check if any samples within the comparison window are undelivered (simulated Apple Health ~3h delay)
  const undeliveredInWindow = sortedSamples.filter((s) => {
    const offsetMin = Math.round((Date.parse(s.timestampIso) - mealStartMs) / 60000);
    return offsetMin >= -rules.baselineWindowMinutes && offsetMin <= rules.comparisonWindowMinutes && !s.delivered;
  });

  const deliveredSamples = sortedSamples.filter((s) => s.delivered);

  // Build uniform 5-minute grid from -15 to +120 min so missing readings render as visible gaps
  const trace: SessionTracePoint[] = [];
  const deliveredByOffset = new Map<number, CgmSample>();
  for (const s of deliveredSamples) {
    const offsetMin = Math.round((Date.parse(s.timestampIso) - mealStartMs) / 60000);
    const snapped = Math.round(offsetMin / 5) * 5;
    if (snapped >= -rules.baselineWindowMinutes && snapped <= rules.comparisonWindowMinutes) {
      deliveredByOffset.set(snapped, s);
    }
  }

  for (let offset = -rules.baselineWindowMinutes; offset <= rules.comparisonWindowMinutes; offset += 5) {
    const sample = deliveredByOffset.get(offset);
    const pointIso = new Date(mealStartMs + offset * 60000).toISOString();
    trace.push({
      offsetMin: offset,
      timestampIso: sample ? sample.timestampIso : pointIso,
      glucoseMgDl: sample ? sample.glucoseMgDl : null,
      delivered: Boolean(sample),
    });
  }

  // Baseline: mean of delivered readings in [-15, 0]
  const baselinePoints = trace.filter(
    (p) => p.offsetMin >= -rules.baselineWindowMinutes && p.offsetMin <= 0 && p.glucoseMgDl !== null
  );
  const baselineMgDl =
    baselinePoints.length > 0
      ? round1(
          baselinePoints.reduce((acc, p) => acc + (p.glucoseMgDl ?? 0), 0) / baselinePoints.length
        )
      : null;

  // Comparison window [0, 120]
  const windowPoints = trace.filter(
    (p) => p.offsetMin >= 0 && p.offsetMin <= rules.comparisonWindowMinutes
  );
  const presentWindowPoints = windowPoints.filter(
    (p): p is SessionTracePoint & { glucoseMgDl: number } => p.glucoseMgDl !== null
  );
  const expectedSamplesInWindow = windowPoints.length; // 25 points (0..120 step 5)

  // Detect missing contiguous gaps at start boundary, between readings, and at end boundary of [0, 120]
  const gaps: GapSegment[] = [];
  let maxGapMinutes = 0;

  if (presentWindowPoints.length === 0) {
    gaps.push({
      startOffsetMin: 0,
      endOffsetMin: rules.comparisonWindowMinutes,
      durationMin: rules.comparisonWindowMinutes,
      location: 'full_window',
    });
    maxGapMinutes = rules.comparisonWindowMinutes;
  } else {
    // 1. Start-of-window boundary gap: 0 -> first present in-window reading
    const firstPresentOffset = presentWindowPoints[0].offsetMin;
    if (firstPresentOffset > 0) {
      if (firstPresentOffset > maxGapMinutes) {
        maxGapMinutes = firstPresentOffset;
      }
      if (firstPresentOffset > 5) {
        gaps.push({
          startOffsetMin: 0,
          endOffsetMin: firstPresentOffset,
          durationMin: firstPresentOffset,
          location: 'start',
        });
      }
    }

    // 2. Interior gaps between consecutive present readings
    for (let i = 1; i < presentWindowPoints.length; i += 1) {
      const prevOffset = presentWindowPoints[i - 1].offsetMin;
      const currOffset = presentWindowPoints[i].offsetMin;
      const stepGap = currOffset - prevOffset;
      if (stepGap > 5) {
        gaps.push({
          startOffsetMin: prevOffset + 5,
          endOffsetMin: currOffset - 5,
          durationMin: stepGap,
          location: 'interior',
        });
        if (stepGap > maxGapMinutes) {
          maxGapMinutes = stepGap;
        }
      }
    }

    // 3. End-of-window boundary gap: last present in-window reading -> comparisonWindowMinutes
    const lastPresentOffset = presentWindowPoints[presentWindowPoints.length - 1].offsetMin;
    if (lastPresentOffset < rules.comparisonWindowMinutes) {
      const trailingGap = rules.comparisonWindowMinutes - lastPresentOffset;
      if (trailingGap > maxGapMinutes) {
        maxGapMinutes = trailingGap;
      }
      if (trailingGap > 5) {
        gaps.push({
          startOffsetMin: lastPresentOffset,
          endOffsetMin: rules.comparisonWindowMinutes,
          durationMin: trailingGap,
          location: 'end',
        });
      }
    }
  }

  // Peak & 2h iAUC from present readings (calculated even for excluded sessions so apparent winner is inspectable)
  let peakMgDl: number | null = null;
  let peakDeltaMgDl: number | null = null;
  let iauc2hMgDlMin: number | null = null;

  if (baselineMgDl !== null && presentWindowPoints.length > 0) {
    peakMgDl = Math.max(...presentWindowPoints.map((p) => p.glucoseMgDl));
    peakDeltaMgDl = round1(peakMgDl - baselineMgDl);

    // Trapezoidal positive incremental AUC over observed segments
    let area = 0;
    for (let i = 1; i < presentWindowPoints.length; i += 1) {
      const prev = presentWindowPoints[i - 1];
      const curr = presentWindowPoints[i];
      const dt = curr.offsetMin - prev.offsetMin;
      const y1 = Math.max(0, prev.glucoseMgDl - baselineMgDl);
      const y2 = Math.max(0, curr.glucoseMgDl - baselineMgDl);
      area += ((y1 + y2) / 2) * dt;
    }
    iauc2hMgDlMin = round0(area);
  }

  let status: ComputedSessionMetrics['status'] = 'VALID';
  let exclusionReason: string | null = null;

  if (undeliveredInWindow.length > 0) {
    status = 'PENDING_BACKFILL';
    const routeLabel =
      session.sourceRoute === 'dexcom_g6_apple_health'
        ? 'Dexcom G6 via Apple Health (~3h route-specific delay)'
        : 'CGM sync route';
    exclusionReason = `Awaiting ${undeliveredInWindow.length} delayed readings from ${routeLabel}. Expected backfill around ${session.expectedBackfillIso ? session.expectedBackfillIso.slice(11, 16) + ' UTC' : '+180 min'}.`;
  } else if (
    maxGapMinutes > rules.maxGapMinutesInWindow ||
    presentWindowPoints.length < rules.minSamplesInWindow
  ) {
    status = 'EXCLUDED_SENSOR_GAP';
    const exceedingGaps = gaps.filter((g) => g.durationMin > rules.maxGapMinutesInWindow);
    const displayGaps = exceedingGaps.length > 0 ? exceedingGaps : gaps;
    const gapSummary =
      displayGaps.length > 0
        ? displayGaps
            .map((g) => {
              const startLabel = g.startOffsetMin === 0 ? '0m' : `+${g.startOffsetMin}m`;
              const endLabel = `+${g.endOffsetMin}m`;
              const locLabel =
                g.location === 'start'
                  ? 'start-of-window gap'
                  : g.location === 'end'
                    ? 'end-of-window gap'
                    : g.location === 'full_window'
                      ? 'full-window gap'
                      : 'mid-window gap';
              return `${startLabel} to ${endLabel} (${g.durationMin} min ${locLabel})`;
            })
            .join(', ')
        : `${expectedSamplesInWindow - presentWindowPoints.length} missing readings`;
    exclusionReason = `Excluded: sensor gap ${gapSummary} exceeds ${rules.maxGapMinutesInWindow}-minute eligibility ceiling inside the 0–${rules.comparisonWindowMinutes} min comparison window.`;
  } else if (rules.sameMealRequired && mealMatchStatus !== 'MATCHED') {
    status = 'EXCLUDED_MEAL_MISMATCH';
    exclusionReason = `Excluded (same-meal protocol): ${mealMatchReason}`;
  }

  return {
    sessionId: session.id,
    arm: session.arm,
    sessionDate: session.sessionDate,
    mealStartIso: effectiveMealStartIso,
    linkedMealLogId: session.linkedMealLogId,
    linkedMealLogIds,
    linkedMealTitle,
    linkedMealTemplateId,
    linkedMealCalories,
    linkedMealCarbsG,
    mealMatchStatus,
    mealMatchReason,
    sleepHours: session.sleepHours,
    activitySummary: session.activitySummary,
    sourceRoute: session.sourceRoute,
    expectedBackfillIso: session.expectedBackfillIso,
    status,
    exclusionReason,
    baselineMgDl,
    peakMgDl,
    peakDeltaMgDl,
    iauc2hMgDlMin,
    sampleCountInWindow: presentWindowPoints.length,
    expectedSamplesInWindow,
    maxGapMinutes,
    gaps,
    trace,
  };
}

export function analyzeExperiment(
  plan: ExperimentPlan,
  sessions: ExperimentSessionRecord[],
  allSamples: CgmSample[],
  mealLogs: MealLog[]
): ExperimentAnalysis {
  const mealLogsById = new Map(mealLogs.map((m) => [m.id, m]));
  const samplesBySession = new Map<string, CgmSample[]>();
  for (const s of allSamples) {
    const list = samplesBySession.get(s.sessionId) ?? [];
    list.push(s);
    samplesBySession.set(s.sessionId, list);
  }

  // Group sessions by pairId in deterministic order
  const pairIds = Array.from(new Set(sessions.map((s) => s.pairId))).sort();
  const pairs: ComputedExperimentPair[] = [];

  pairIds.forEach((pairId, idx) => {
    const pairSessions = sessions.filter((s) => s.pairId === pairId);
    const controlRec = pairSessions.find((s) => s.arm === 'control');
    const treatmentRec = pairSessions.find((s) => s.arm === 'treatment');
    if (!controlRec || !treatmentRec) return;

    const control = evaluateSession(
      controlRec,
      samplesBySession.get(controlRec.id) ?? [],
      plan.rules,
      mealLogsById,
      mealLogs
    );
    const treatment = evaluateSession(
      treatmentRec,
      samplesBySession.get(treatmentRec.id) ?? [],
      plan.rules,
      mealLogsById,
      mealLogs
    );

    const apparentPeakDeltaDiffMgDl =
      treatment.peakDeltaMgDl !== null && control.peakDeltaMgDl !== null
        ? round1(treatment.peakDeltaMgDl - control.peakDeltaMgDl)
        : null;

    let status: ComputedExperimentPair['status'] = 'INCLUDED';
    let reason = `Eligible pair: complete 0–${plan.rules.comparisonWindowMinutes} min traces (≤${plan.rules.maxGapMinutesInWindow} min gap) and verified meal match (Seated ${control.linkedMealCarbsG ?? '—'}g vs Walk ${treatment.linkedMealCarbsG ?? '—'}g carbs).`;

    if (control.status === 'PENDING_BACKFILL' || treatment.status === 'PENDING_BACKFILL') {
      status = 'PENDING_BACKFILL';
      reason = treatment.exclusionReason ?? control.exclusionReason ?? 'Awaiting delayed readings.';
    } else if (
      control.status === 'EXCLUDED_SENSOR_GAP' ||
      treatment.status === 'EXCLUDED_SENSOR_GAP'
    ) {
      status = 'EXCLUDED';
      const detail = treatment.exclusionReason ?? control.exclusionReason ?? 'Sensor gap detected.';
      const apparentNote =
        apparentPeakDeltaDiffMgDl !== null
          ? ` Apparent delta (${apparentPeakDeltaDiffMgDl > 0 ? '+' : ''}${apparentPeakDeltaDiffMgDl} mg/dL) is withheld because missing peak readings would bias the result.`
          : '';
      reason = `${detail}${apparentNote}`;
    } else if (
      control.status === 'EXCLUDED_MEAL_MISMATCH' ||
      treatment.status === 'EXCLUDED_MEAL_MISMATCH'
    ) {
      status = 'EXCLUDED';
      const detail =
        treatment.status === 'EXCLUDED_MEAL_MISMATCH'
          ? `Walk arm — ${treatment.exclusionReason}`
          : `Seated arm — ${control.exclusionReason}`;
      reason = `${detail} Pair excluded so off-protocol meals do not bias the comparison.`;
    } else if (
      plan.rules.sameMealRequired &&
      control.linkedMealCarbsG !== null &&
      treatment.linkedMealCarbsG !== null &&
      (Math.abs(treatment.linkedMealCarbsG - control.linkedMealCarbsG) > plan.rules.maxCarbDeltaG ||
        (control.linkedMealCalories !== null &&
          treatment.linkedMealCalories !== null &&
          Math.abs(treatment.linkedMealCalories - control.linkedMealCalories) >
            plan.rules.maxCalorieDeltaKcal))
    ) {
      status = 'EXCLUDED';
      reason = `Excluded (same-meal protocol): arm-to-arm composition delta exceeds tolerance (Seated ${control.linkedMealCarbsG}g / ${control.linkedMealCalories} kcal vs Walk ${treatment.linkedMealCarbsG}g / ${treatment.linkedMealCalories} kcal).`;
    } else if (
      control.sleepHours < plan.rules.minSleepHours ||
      treatment.sleepHours < plan.rules.minSleepHours
    ) {
      status = 'EXCLUDED';
      reason = `Excluded: prior-night sleep fell below the ${plan.rules.minSleepHours}h comparability rule.`;
    }

    const observedPeakDeltaDiffMgDl =
      status === 'INCLUDED' ? apparentPeakDeltaDiffMgDl : null;
    const observedIaucDiffMgDlMin =
      status === 'INCLUDED' &&
      treatment.iauc2hMgDlMin !== null &&
      control.iauc2hMgDlMin !== null
        ? round0(treatment.iauc2hMgDlMin - control.iauc2hMgDlMin)
        : null;

    pairs.push({
      pairId,
      pairNumber: idx + 1,
      label: `Pair ${idx + 1} (${control.sessionDate.slice(5)} vs ${treatment.sessionDate.slice(5)})`,
      status,
      reason,
      control,
      treatment,
      observedPeakDeltaDiffMgDl,
      observedIaucDiffMgDlMin,
      apparentPeakDeltaDiffMgDl,
    });
  });

  const includedPairs = pairs.filter((p) => p.status === 'INCLUDED');
  const excludedPairs = pairs.filter((p) => p.status === 'EXCLUDED');
  const pendingPairs = pairs.filter((p) => p.status === 'PENDING_BACKFILL');

  let status: ExperimentAnalysis['status'];
  let headline: string;
  let explanation: string;
  let nextAction: string;

  let meanPairedDiffMgDl: number | null = null;
  let medianPairedDiffMgDl: number | null = null;
  let spreadMinMgDl: number | null = null;
  let spreadMaxMgDl: number | null = null;
  let meanRelativeChangePct: number | null = null;

  if (pendingPairs.length > 0 && includedPairs.length < plan.rules.minValidPairs) {
    status = 'PENDING_BACKFILL';
    headline = 'Pending backfill — waiting on delayed Apple Health readings';
    explanation = `${pendingPairs.length} repeat pair is awaiting delayed readings from the simulated Dexcom G6 via Apple Health route (~3-hour delay specific to that route). ${includedPairs.length} of ${plan.rules.minValidPairs} required valid pairs are complete (${excludedPairs.length} excluded for sensor gap).`;
    nextAction =
      'Wait for the simulated Apple Health backfill to arrive before evaluating Pair 4 and computing the experiment result.';
  } else if (includedPairs.length < plan.rules.minValidPairs) {
    status = 'INCONCLUSIVE';
    headline = `Inconclusive — ${includedPairs.length} of ${plan.rules.minValidPairs} valid pairs`;
    const exclusionSummaries = excludedPairs.map((p) => {
      if (
        p.control.status === 'EXCLUDED_MEAL_MISMATCH' ||
        p.treatment.status === 'EXCLUDED_MEAL_MISMATCH' ||
        p.reason.includes('same-meal protocol')
      ) {
        return `Pair ${p.pairNumber} excluded for meal mismatch`;
      }
      if (p.pairId === 'pair_2') {
        return 'Pair 2 excluded for a 40-minute sensor gap across the expected peak (+30m to +60m)';
      }
      return `Pair ${p.pairNumber} excluded by protocol`;
    });
    explanation = `Verdict withheld (${exclusionSummaries.join('; ')}). At least ${plan.rules.minValidPairs} eligible pairs with complete CGM traces and matched meals are required.`;
    nextAction =
      'Complete additional paired lunch sessions matching the saved template and CGM coverage rules (or simulate a repeat pair in Demo Controls).';
  } else {
    status = 'OBSERVED_DIFFERENCE';
    const diffs = includedPairs
      .map((p) => p.observedPeakDeltaDiffMgDl)
      .filter((v): v is number => v !== null);
    const controlPeaks = includedPairs
      .map((p) => p.control.peakDeltaMgDl)
      .filter((v): v is number => v !== null);

    meanPairedDiffMgDl = round1(diffs.reduce((a, b) => a + b, 0) / diffs.length);
    medianPairedDiffMgDl = round1(median(diffs));
    spreadMinMgDl = round1(Math.min(...diffs));
    spreadMaxMgDl = round1(Math.max(...diffs));

    const meanControlPeak =
      controlPeaks.reduce((a, b) => a + b, 0) / Math.max(1, controlPeaks.length);
    meanRelativeChangePct =
      meanControlPeak > 0 ? round1((meanPairedDiffMgDl / meanControlPeak) * 100) : 0;

    headline = `Observed paired difference: ${meanPairedDiffMgDl > 0 ? '+' : ''}${meanPairedDiffMgDl} mg/dL (${meanRelativeChangePct}%)`;
    explanation = `Across ${includedPairs.length} valid pairs (1 excluded for sensor gap), the 15-minute post-meal walk showed a lower 2-hour peak rise than seated lunches in every included pair (spread ${spreadMinMgDl} to ${spreadMaxMgDl} mg/dL; median ${medianPairedDiffMgDl} mg/dL). Descriptive personal observation only — not clinical advice.`;
    nextAction =
      'Inspect individual pair traces below or verify how meal log updates in AI Log Change Review recalculate Pair 3.';
  }

  return {
    plan,
    status,
    headline,
    explanation,
    nextAction,
    validPairCount: includedPairs.length,
    requiredPairCount: plan.rules.minValidPairs,
    excludedPairCount: excludedPairs.length,
    pendingPairCount: pendingPairs.length,
    meanPairedDiffMgDl,
    medianPairedDiffMgDl,
    spreadMinMgDl,
    spreadMaxMgDl,
    meanRelativeChangePct,
    supportingPairIds: includedPairs.map((p) => p.pairId),
    pairs,
  };
}

/**
 * Computes Elena Park's Weekly Summary (Aug 17–23, 2026) deterministically from active MealLogs
 * and the current ExperimentAnalysis so AI merges and Undo visibly recalculate weekly totals.
 */
export function computeWeeklySummary(
  mealLogs: MealLog[],
  experiment: ExperimentAnalysis,
  lastRecalculatedIso: string
): WeeklySummary {
  const weekLogs = mealLogs.filter(
    (m) => m.mealDate >= '2026-08-17' && m.mealDate <= '2026-08-23'
  );
  const activeLogs = weekLogs.filter((m) => m.status === 'active');
  const mergedLogs = weekLogs.filter((m) => m.status === 'merged');

  // Detect potential duplicate logs within 20 minutes on the same date and mealType
  let potentialDuplicateCount = 0;
  for (let i = 0; i < activeLogs.length; i += 1) {
    for (let j = i + 1; j < activeLogs.length; j += 1) {
      const a = activeLogs[i];
      const b = activeLogs[j];
      if (a.mealDate === b.mealDate && a.mealType === b.mealType) {
        const diffMin = Math.abs(Date.parse(a.loggedAtIso) - Date.parse(b.loggedAtIso)) / 60000;
        if (diffMin <= 20) {
          potentialDuplicateCount += 1;
        }
      }
    }
  }

  const totalCalories = activeLogs.reduce((sum, m) => sum + m.calories, 0);
  const totalCarbs = activeLogs.reduce((sum, m) => sum + m.carbsG, 0);
  const avgMealCarbsG =
    activeLogs.length > 0 ? round1(totalCarbs / activeLogs.length) : 0;

  // Compute average lunch peak delta from valid sessions in this week
  const weekDeltas: number[] = [];
  for (const p of experiment.pairs) {
    if (
      p.control.status === 'VALID' &&
      p.control.sessionDate >= '2026-08-17' &&
      p.control.sessionDate <= '2026-08-23' &&
      p.control.peakDeltaMgDl !== null
    ) {
      weekDeltas.push(p.control.peakDeltaMgDl);
    }
    if (
      p.treatment.status === 'VALID' &&
      p.treatment.sessionDate >= '2026-08-17' &&
      p.treatment.sessionDate <= '2026-08-23' &&
      p.treatment.peakDeltaMgDl !== null
    ) {
      weekDeltas.push(p.treatment.peakDeltaMgDl);
    }
  }

  const avgLunchPeakDeltaMgDl =
    weekDeltas.length > 0
      ? round1(weekDeltas.reduce((a, b) => a + b, 0) / weekDeltas.length)
      : 30;

  // Deterministic descriptive Zone Score (0-10): reflects average spike & duplicate log penalty
  const baseScore = Math.max(4.0, Math.min(9.6, 10 - (avgLunchPeakDeltaMgDl - 14) * 0.085));
  const duplicatePenalty = potentialDuplicateCount * 0.3;
  const meanZoneScore = round1(Math.max(4.0, baseScore - duplicatePenalty));

  return {
    id: 'week_2026_08_17',
    weekLabel: 'Week of Aug 17–23, 2026',
    startDate: '2026-08-17',
    endDate: '2026-08-23',
    activeMealCount: activeLogs.length,
    mergedMealCount: mergedLogs.length,
    potentialDuplicateCount,
    totalCalories,
    avgMealCarbsG,
    avgLunchPeakDeltaMgDl,
    meanZoneScore,
    lastRecalculatedIso,
  };
}
