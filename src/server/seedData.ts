import type {
  CgmRouteType,
  CgmSample,
  ExperimentPlan,
  ExperimentSessionRecord,
  MealLog,
  MemberProfile,
} from '../shared/types.js';
import { DEFAULT_ELIGIBILITY_RULES } from './experimentEngine.js';

export const SYNTHETIC_MEMBER: MemberProfile = {
  id: 'member_elena_park',
  displayName: 'Elena Park (Synthetic Member)',
  email: 'elena.park.synthetic@local.invalid',
  cgmDevice: 'Dexcom G6 (Simulated)',
  cgmRouteLabel: 'Dexcom G6 via Apple Health (Simulated)',
  simulatedClockIso: '2026-08-23T14:15:00Z',
};

export const EXPERIMENT_MEAL_TEMPLATE_ID = 'tmpl_turkey_avocado_grain_bowl';

export const EXPERIMENT_PLAN: ExperimentPlan = {
  id: 'exp_lunch_walk_01',
  memberId: SYNTHETIC_MEMBER.id,
  title: 'Turkey Avocado Grain Bowl: 15-Min Walk vs. Seated',
  question:
    'Does a 15-minute walk starting 10 minutes after the same lunch reduce the 2-hour post-meal glucose spike?',
  mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
  mealTemplate: 'Turkey Avocado Grain Bowl (~630 kcal, ~50g carbs)',
  controlLabel: 'Seated after lunch',
  treatmentLabel: '15-min walk (+10 min post-meal)',
  primaryMetricLabel: '2h Peak Delta (mg/dL)',
  secondaryMetricLabel: '2h Positive iAUC (mg·min/dL)',
  rules: DEFAULT_ELIGIBILITY_RULES,
};

function buildTraceSamples(
  sessionId: string,
  mealStartIso: string,
  valuesByOffset: Record<number, number>,
  sourceRoute: CgmRouteType,
  undeliveredAfterOffsetMin?: number
): CgmSample[] {
  const startMs = Date.parse(mealStartIso);
  const samples: CgmSample[] = [];
  const offsets = Object.keys(valuesByOffset)
    .map(Number)
    .sort((a, b) => a - b);

  for (const offset of offsets) {
    const ts = new Date(startMs + offset * 60000).toISOString();
    const delivered =
      undeliveredAfterOffsetMin === undefined ? true : offset <= undeliveredAfterOffsetMin;
    const delayMin = sourceRoute === 'dexcom_g6_apple_health' ? 180 : 5;
    const availableAtIso = new Date(startMs + (offset + delayMin) * 60000).toISOString();
    samples.push({
      id: `${sessionId}_m${offset < 0 ? 'n' + Math.abs(offset) : offset}`,
      sessionId,
      timestampIso: ts,
      glucoseMgDl: valuesByOffset[offset],
      sourceRoute,
      delivered,
      availableAtIso,
    });
  }
  return samples;
}

export function buildSeedSessions(): ExperimentSessionRecord[] {
  return [
    {
      id: 'sess_p1_ctrl',
      pairId: 'pair_1',
      arm: 'control',
      sessionDate: '2026-08-14',
      mealStartIso: '2026-08-14T12:10:00Z',
      linkedMealLogId: 'meal_aug14_lunch',
      sleepHours: 7.4,
      activitySummary: 'Seated desk work (0–120 min)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p1_walk',
      pairId: 'pair_1',
      arm: 'treatment',
      sessionDate: '2026-08-15',
      mealStartIso: '2026-08-15T12:10:00Z',
      linkedMealLogId: 'meal_aug15_lunch',
      sleepHours: 7.2,
      activitySummary: '15-min brisk neighborhood walk at +10 min',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p2_ctrl',
      pairId: 'pair_2',
      arm: 'control',
      sessionDate: '2026-08-17',
      mealStartIso: '2026-08-17T12:10:00Z',
      linkedMealLogId: 'meal_aug17_lunch',
      sleepHours: 7.1,
      activitySummary: 'Seated desk work (0–120 min)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p2_walk',
      pairId: 'pair_2',
      arm: 'treatment',
      sessionDate: '2026-08-18',
      mealStartIso: '2026-08-18T12:10:00Z',
      linkedMealLogId: 'meal_aug18_lunch',
      sleepHours: 7.5,
      activitySummary: '15-min walk at +10 min (sensor signal loss +30 to +60 min)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p3_ctrl',
      pairId: 'pair_3',
      arm: 'control',
      sessionDate: '2026-08-19',
      mealStartIso: '2026-08-19T12:10:00Z',
      linkedMealLogId: 'meal_aug19_lunch',
      sleepHours: 7.3,
      activitySummary: 'Seated desk work (0–120 min)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p3_walk',
      pairId: 'pair_3',
      arm: 'treatment',
      sessionDate: '2026-08-21',
      mealStartIso: '2026-08-21T12:00:00Z',
      linkedMealLogId: 'meal_aug21_a',
      sleepHours: 7.4,
      activitySummary: '15-min walk at +10 min (linked to Aug 21 lunch log)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
  ];
}

export function buildSeedCgmSamples(): CgmSample[] {
  const samples: CgmSample[] = [];

  // Pair 1 Control: Baseline 91.0, Peak 133 (+42.0)
  samples.push(
    ...buildTraceSamples(
      'sess_p1_ctrl',
      '2026-08-14T12:10:00Z',
      {
        '-15': 90, '-10': 91, '-5': 91, 0: 92,
        5: 95, 10: 100, 15: 107, 20: 115, 25: 122, 30: 127,
        35: 131, 40: 133, 45: 132, 50: 128, 55: 123, 60: 118,
        65: 113, 70: 109, 75: 105, 80: 102, 85: 99, 90: 97,
        95: 96, 100: 95, 105: 94, 110: 93, 115: 92, 120: 92,
      },
      'dexcom_g6_apple_health'
    )
  );

  // Pair 1 Walk: Baseline 90.0, Peak 114 (+24.0) => Diff -18.0
  samples.push(
    ...buildTraceSamples(
      'sess_p1_walk',
      '2026-08-15T12:10:00Z',
      {
        '-15': 89, '-10': 90, '-5': 90, 0: 91,
        5: 93, 10: 97, 15: 101, 20: 104, 25: 107, 30: 110,
        35: 113, 40: 114, 45: 113, 50: 110, 55: 106, 60: 103,
        65: 100, 70: 98, 75: 96, 80: 95, 85: 94, 90: 93,
        95: 92, 100: 91, 105: 91, 110: 90, 115: 90, 120: 90,
      },
      'dexcom_g6_apple_health'
    )
  );

  // Pair 2 Control: Baseline 92.0, Peak 138 (+46.0)
  samples.push(
    ...buildTraceSamples(
      'sess_p2_ctrl',
      '2026-08-17T12:10:00Z',
      {
        '-15': 91, '-10': 92, '-5': 92, 0: 93,
        5: 96, 10: 102, 15: 110, 20: 118, 25: 126, 30: 132,
        35: 136, 40: 138, 45: 136, 50: 131, 55: 126, 60: 120,
        65: 115, 70: 110, 75: 106, 80: 102, 85: 99, 90: 97,
        95: 96, 100: 95, 105: 94, 110: 93, 115: 93, 120: 92,
      },
      'dexcom_g6_apple_health'
    )
  );

  // Pair 2 Walk (SIGNATURE FAILURE: SENSOR GAP +30..+60 missing => 40 min gap from +25 to +65)
  // Baseline 91.0, observed max 106 (+15.0) => looks like -31.0 winner, but peak window is missing!
  samples.push(
    ...buildTraceSamples(
      'sess_p2_walk',
      '2026-08-18T12:10:00Z',
      {
        '-15': 90, '-10': 91, '-5': 91, 0: 92,
        5: 94, 10: 97, 15: 101, 20: 104, 25: 106,
        // MISSING +30, +35, +40, +45, +50, +55, +60 (35-40 min gap right over peak!)
        65: 103, 70: 100, 75: 98, 80: 96, 85: 94, 90: 93,
        95: 92, 100: 92, 105: 91, 110: 91, 115: 90, 120: 90,
      },
      'dexcom_g6_apple_health'
    )
  );

  // Pair 3 Control: Baseline 90.0, Peak 130 (+40.0)
  samples.push(
    ...buildTraceSamples(
      'sess_p3_ctrl',
      '2026-08-19T12:10:00Z',
      {
        '-15': 89, '-10': 90, '-5': 90, 0: 91,
        5: 94, 10: 99, 15: 106, 20: 113, 25: 120, 30: 125,
        35: 129, 40: 130, 45: 128, 50: 124, 55: 119, 60: 114,
        65: 110, 70: 106, 75: 103, 80: 100, 85: 98, 90: 96,
        95: 94, 100: 93, 105: 92, 110: 92, 115: 91, 120: 91,
      },
      'dexcom_g6_apple_health'
    )
  );

  // Pair 3 Walk (Anchored at 2026-08-21T12:00:00Z initially; extends to 14:25 so shifting meal to 12:15 keeps full 25 samples!)
  // At 12:00 anchor: baseline [-15..0] = mean(90,91,91,92) = 91.0 => Peak 122 => Peak Delta +31.0 (Diff -9.0)
  // At 12:15 anchor (post MCP merge): baseline [12:00..12:15] = mean(92,93,95,96) = 94.0 => Peak 122 => Peak Delta +28.0 (Diff -12.0)
  samples.push(
    ...buildTraceSamples(
      'sess_p3_walk',
      '2026-08-21T12:00:00Z',
      {
        '-15': 90, '-10': 91, '-5': 91, 0: 92,
        5: 93, 10: 95, 15: 96, 20: 99, 25: 104, 30: 109,
        35: 114, 40: 118, 45: 121, 50: 122, 55: 120, 60: 116,
        65: 111, 70: 107, 75: 104, 80: 101, 85: 99, 90: 98,
        95: 97, 100: 96, 105: 95, 110: 95, 115: 94, 120: 94,
        125: 93, 130: 93, 135: 93, 140: 92,
      },
      'dexcom_g6_apple_health'
    )
  );

  return samples;
}

/**
 * Generates Pair 4 (Repeat pair routed through Dexcom G6 via Apple Health with simulated ~3h delay).
 * Treatment readings after +45 min start undelivered until Apple Health backfill is triggered.
 */
export function buildPair4DelayedRepeat(): {
  sessions: ExperimentSessionRecord[];
  samples: CgmSample[];
} {
  const sessions: ExperimentSessionRecord[] = [
    {
      id: 'sess_p4_ctrl',
      pairId: 'pair_4',
      arm: 'control',
      sessionDate: '2026-08-22',
      mealStartIso: '2026-08-22T12:10:00Z',
      linkedMealLogId: 'meal_aug22_lunch',
      sleepHours: 7.6,
      activitySummary: 'Seated desk work (0–120 min)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: null,
    },
    {
      id: 'sess_p4_walk',
      pairId: 'pair_4',
      arm: 'treatment',
      sessionDate: '2026-08-23',
      mealStartIso: '2026-08-23T12:10:00Z',
      linkedMealLogId: 'meal_aug23_lunch',
      sleepHours: 7.5,
      activitySummary: '15-min walk at +10 min (repeat pair via Apple Health route)',
      sourceRoute: 'dexcom_g6_apple_health',
      expectedBackfillIso: '2026-08-23T17:10:00Z',
    },
  ];

  // Pair 4 Control: Baseline 92.0, Peak 135 (+43.0)
  const ctrlSamples = buildTraceSamples(
    'sess_p4_ctrl',
    '2026-08-22T12:10:00Z',
    {
      '-15': 91, '-10': 92, '-5': 92, 0: 93,
      5: 96, 10: 102, 15: 109, 20: 117, 25: 124, 30: 130,
      35: 134, 40: 135, 45: 133, 50: 129, 55: 124, 60: 118,
      65: 113, 70: 108, 75: 104, 80: 101, 85: 99, 90: 97,
      95: 95, 100: 94, 105: 93, 110: 93, 115: 92, 120: 92,
    },
    'dexcom_g6_apple_health'
  );

  // Pair 4 Walk: Baseline 91.0, Peak 113 (+22.0) => Diff -21.0 once delivered!
  // Readings after +45 min start undelivered to simulate the ~3h Apple Health route delay.
  const walkSamples = buildTraceSamples(
    'sess_p4_walk',
    '2026-08-23T12:10:00Z',
    {
      '-15': 90, '-10': 91, '-5': 91, 0: 92,
      5: 94, 10: 97, 15: 100, 20: 103, 25: 106, 30: 109,
      35: 112, 40: 113, 45: 112, 50: 109, 55: 106, 60: 103,
      65: 100, 70: 98, 75: 96, 80: 95, 85: 94, 90: 93,
      95: 92, 100: 92, 105: 91, 110: 91, 115: 91, 120: 90,
    },
    'dexcom_g6_apple_health',
    45
  );

  return { sessions, samples: [...ctrlSamples, ...walkSamples] };
}

/**
 * Generates Pair 4 where the delivered walk trace misses the start of the comparison window
 * (0m..+20m missing; first in-window reading arrives at +25m => 25-minute start-boundary gap).
 * Used to demonstrate and verify start-of-window gap detection even when 20/25 samples exist.
 */
export function buildPair4StartBoundaryGap(): {
  sessions: ExperimentSessionRecord[];
  samples: CgmSample[];
} {
  const base = buildPair4DelayedRepeat();
  const sessions = base.sessions.map((s) =>
    s.id === 'sess_p4_walk'
      ? {
          ...s,
          activitySummary:
            '15-min walk at +10 min (start-of-window dropout: first in-window reading at +25m)',
          expectedBackfillIso: null,
        }
      : s
  );

  // Keep all control samples; on walk arm deliver all samples EXCEPT 0, 5, 10, 15, 20 min
  const startMs = Date.parse('2026-08-23T12:10:00Z');
  const samples = base.samples
    .filter((s) => {
      if (s.sessionId !== 'sess_p4_walk') return true;
      const offsetMin = Math.round((Date.parse(s.timestampIso) - startMs) / 60000);
      return offsetMin < 0 || offsetMin >= 25;
    })
    .map((s) => ({ ...s, delivered: true }));

  return { sessions, samples };
}

export function buildSeedMealLogs(): MealLog[] {
  const baseTs = '2026-08-22T18:00:00Z';
  return [
    // Pair 1 linked lunch logs (Aug 14–15, prior to Aug 17–23 Weekly Summary window)
    {
      id: 'meal_aug14_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-14T12:10:00Z',
      mealDate: '2026-08-14',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: 'Seated arm — Pair 1 control',
      linkedSessionId: 'sess_p1_ctrl',
      linkedPairId: 'pair_1',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug15_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-15T12:10:00Z',
      mealDate: '2026-08-15',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: '15-min walk arm — Pair 1 treatment',
      linkedSessionId: 'sess_p1_walk',
      linkedPairId: 'pair_1',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug17_breakfast',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Greek Yogurt, Chia & Blueberries',
      mealTemplateId: 'tmpl_yogurt_bowl',
      loggedAtIso: '2026-08-17T08:05:00Z',
      mealDate: '2026-08-17',
      mealType: 'breakfast',
      calories: 360,
      carbsG: 26,
      proteinG: 24,
      fatG: 16,
      fiberG: 7,
      notes: 'Black coffee alongside',
      linkedSessionId: null,
      linkedPairId: null,
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug17_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-17T12:10:00Z',
      mealDate: '2026-08-17',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: 'Seated arm — Pair 2 control',
      linkedSessionId: 'sess_p2_ctrl',
      linkedPairId: 'pair_2',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug18_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-18T12:10:00Z',
      mealDate: '2026-08-18',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: '15-min walk arm — Pair 2 (sensor gap occurred)',
      linkedSessionId: 'sess_p2_walk',
      linkedPairId: 'pair_2',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug19_breakfast',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Three-Egg Spinach Frittata & Sourdough',
      mealTemplateId: 'tmpl_frittata',
      loggedAtIso: '2026-08-19T08:15:00Z',
      mealDate: '2026-08-19',
      mealType: 'breakfast',
      calories: 420,
      carbsG: 24,
      proteinG: 28,
      fatG: 22,
      fiberG: 4,
      notes: 'Half slice toasted sourdough',
      linkedSessionId: null,
      linkedPairId: null,
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug19_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-19T12:10:00Z',
      mealDate: '2026-08-19',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: 'Seated arm — Pair 3 control',
      linkedSessionId: 'sess_p3_ctrl',
      linkedPairId: 'pair_3',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug20_dinner',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Roasted Salmon, Broccolini & Quinoa',
      mealTemplateId: 'tmpl_salmon_plate',
      loggedAtIso: '2026-08-20T19:00:00Z',
      mealDate: '2026-08-20',
      mealType: 'dinner',
      calories: 610,
      carbsG: 36,
      proteinG: 44,
      fatG: 31,
      fiberG: 7,
      notes: 'Olive oil & lemon',
      linkedSessionId: null,
      linkedPairId: null,
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    // DUPLICATE PAIR TARGETED BY LOCAL MCP CLIENT (Linked to Experiment Pair 3 Walk!)
    {
      id: 'meal_aug21_a',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl (base bowl)',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-21T12:00:00Z',
      mealDate: '2026-08-21',
      mealType: 'lunch',
      calories: 440,
      carbsG: 34,
      proteinG: 34,
      fatG: 18,
      fiberG: 8,
      notes: 'Quick-logged bowl before picking up dressing side',
      linkedSessionId: 'sess_p3_walk',
      linkedPairId: 'pair_3',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug21_b',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Avocado & Tahini Dressing (split lunch entry)',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-21T12:14:00Z',
      mealDate: '2026-08-21',
      mealType: 'lunch',
      calories: 190,
      carbsG: 16,
      proteinG: 4,
      fatG: 12,
      fiberG: 4,
      notes: 'Logged 14 min later when actual meal started',
      linkedSessionId: 'sess_p3_walk',
      linkedPairId: 'pair_3',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug21_dinner',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Chicken Shawarma Plate & Cucumber Salad',
      mealTemplateId: 'tmpl_shawarma_plate',
      loggedAtIso: '2026-08-21T19:15:00Z',
      mealDate: '2026-08-21',
      mealType: 'dinner',
      calories: 590,
      carbsG: 32,
      proteinG: 46,
      fatG: 29,
      fiberG: 6,
      notes: 'No pita',
      linkedSessionId: null,
      linkedPairId: null,
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug22_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-22T12:10:00Z',
      mealDate: '2026-08-22',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: 'Seated arm — Pair 4 repeat control',
      linkedSessionId: 'sess_p4_ctrl',
      linkedPairId: 'pair_4',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
    {
      id: 'meal_aug23_lunch',
      memberId: SYNTHETIC_MEMBER.id,
      title: 'Turkey Avocado Grain Bowl',
      mealTemplateId: EXPERIMENT_MEAL_TEMPLATE_ID,
      loggedAtIso: '2026-08-23T12:10:00Z',
      mealDate: '2026-08-23',
      mealType: 'lunch',
      calories: 630,
      carbsG: 50,
      proteinG: 38,
      fatG: 30,
      fiberG: 12,
      notes: '15-min walk arm — Pair 4 repeat treatment',
      linkedSessionId: 'sess_p4_walk',
      linkedPairId: 'pair_4',
      status: 'active',
      mergedIntoId: null,
      recordVersion: 1,
      updatedAtIso: baseTs,
      updatedBy: 'member',
    },
  ];
}
