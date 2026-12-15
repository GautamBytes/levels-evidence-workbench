import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type {
  AiChangeProposal,
  AiReviewState,
  AmbiguousLabMatch,
  BiomarkerVersionRecord,
  CgmSample,
  ClinicianSummary,
  ClinicianSummaryCitation,
  ExperimentAnalysis,
  ExperimentSessionRecord,
  FieldDiffEntry,
  ImpactPreview,
  LabDocumentRecord,
  LabDocumentRole,
  LabReconciliationState,
  MealLog,
  PreservedManualEdit,
  UndoConflictItem,
  UndoOutcome,
  WorkbenchSnapshot,
} from '../shared/types.js';
import {
  analyzeExperiment,
  computeWeeklySummary,
  isExplicitOffProtocolFoodTitle,
} from './experimentEngine.js';
import {
  ensureSyntheticPdfsExist,
  getFixturesPdfDir,
  SYNTHETIC_PDF_FIXTURES,
} from './generateFixtures.js';
import {
  buildLabTrends,
  convertToCanonicalUnit,
  decideLabReconciliation,
  evaluateClinicianSummaryStaleness,
} from './labEngine.js';
import { runLabEvalSuite } from './labEvals.js';
import { parseLabPdfBuffer } from './pdfEngine.js';
import {
  buildPair4DelayedRepeat,
  buildPair4StartBoundaryGap,
  buildSeedCgmSamples,
  buildSeedMealLogs,
  buildSeedSessions,
  EXPERIMENT_PLAN,
  SYNTHETIC_MEMBER,
} from './seedData.js';

export class DomainError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function resolveDefaultDbPath(): string {
  if (process.env.LEVELS_WORKBENCH_DB) {
    return path.resolve(process.env.LEVELS_WORKBENCH_DB);
  }
  const thisFile = fileURLToPath(import.meta.url);
  const rootA = path.resolve(path.dirname(thisFile), '../..');
  const rootB = path.resolve(path.dirname(thisFile), '../../..');
  const projectRoot = fs.existsSync(path.join(rootA, 'package.json')) ? rootA : rootB;
  return path.join(projectRoot, 'data', 'workbench.sqlite');
}

export class WorkbenchStore {
  readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ? path.resolve(dbPath) : resolveDefaultDbPath();
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    ensureSyntheticPdfsExist();
    if (this.isEmpty()) {
      this.resetDemo();
    }
  }

  close(): void {
    this.db.close();
  }

  private isEmpty(): boolean {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM experiment_sessions')
      .get() as { cnt: number };
    return row.cnt === 0;
  }

  private withImmediateTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error if not in tx
      }
      throw err;
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS experiment_sessions (
        id TEXT PRIMARY KEY,
        pair_id TEXT NOT NULL,
        arm TEXT NOT NULL,
        session_date TEXT NOT NULL,
        meal_start_iso TEXT NOT NULL,
        linked_meal_log_id TEXT,
        sleep_hours REAL NOT NULL,
        activity_summary TEXT NOT NULL,
        source_route TEXT NOT NULL,
        expected_backfill_iso TEXT
      );

      CREATE TABLE IF NOT EXISTS cgm_samples (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        timestamp_iso TEXT NOT NULL,
        glucose_mg_dl REAL NOT NULL,
        source_route TEXT NOT NULL,
        delivered INTEGER NOT NULL,
        available_at_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meal_logs (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        title TEXT NOT NULL,
        meal_template_id TEXT,
        logged_at_iso TEXT NOT NULL,
        meal_date TEXT NOT NULL,
        meal_type TEXT NOT NULL,
        calories INTEGER NOT NULL,
        carbs_g INTEGER NOT NULL,
        protein_g INTEGER NOT NULL,
        fat_g INTEGER NOT NULL,
        fiber_g INTEGER NOT NULL,
        notes TEXT NOT NULL,
        linked_session_id TEXT,
        linked_pair_id TEXT,
        status TEXT NOT NULL,
        merged_into_id TEXT,
        record_version INTEGER NOT NULL,
        updated_at_iso TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS lab_documents (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        lab_name TEXT NOT NULL,
        document_type TEXT NOT NULL,
        role TEXT NOT NULL,
        accession_id TEXT,
        specimen_id TEXT,
        collection_time_iso TEXT NOT NULL,
        reported_at_iso TEXT,
        revision_number INTEGER,
        fasting_status TEXT NOT NULL,
        fasting_note TEXT NOT NULL,
        amendment_reason TEXT,
        supersedes_accession_id TEXT,
        uploaded_at_iso TEXT NOT NULL,
        raw_extracted_text TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS biomarker_versions (
        id TEXT PRIMARY KEY,
        draw_key TEXT NOT NULL,
        biomarker_code TEXT NOT NULL,
        biomarker_name TEXT NOT NULL,
        document_id TEXT NOT NULL,
        document_filename TEXT NOT NULL,
        lab_name TEXT NOT NULL,
        accession_id TEXT,
        collection_time_iso TEXT NOT NULL,
        reported_at_iso TEXT,
        revision_number INTEGER,
        original_value REAL NOT NULL,
        original_unit TEXT NOT NULL,
        original_ref_range TEXT NOT NULL,
        canonical_value REAL NOT NULL,
        canonical_unit TEXT NOT NULL,
        fasting_status TEXT NOT NULL,
        fasting_note TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        reconciliation_state TEXT NOT NULL,
        reconciliation_note TEXT NOT NULL,
        amendment_reason TEXT,
        supersedes_version_id TEXT
      );

      CREATE TABLE IF NOT EXISTS ambiguous_lab_matches (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        biomarker_code TEXT NOT NULL,
        biomarker_name TEXT NOT NULL,
        original_value REAL NOT NULL,
        original_unit TEXT NOT NULL,
        canonical_value REAL NOT NULL,
        canonical_unit TEXT NOT NULL,
        collection_time_iso TEXT NOT NULL,
        fasting_status TEXT NOT NULL,
        candidate_draw_key TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        resolved_at_iso TEXT
      );

      CREATE TABLE IF NOT EXISTS clinician_summaries (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        title TEXT NOT NULL,
        prepared_by TEXT NOT NULL,
        status TEXT NOT NULL,
        summary_narrative TEXT NOT NULL,
        stale_reason TEXT,
        last_reviewed_at_iso TEXT NOT NULL,
        published_at_iso TEXT,
        blocked_publish_attempts INTEGER NOT NULL DEFAULT 0,
        citations_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_proposals (
        id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        rationale TEXT NOT NULL,
        primary_meal_id TEXT NOT NULL,
        duplicate_meal_id TEXT NOT NULL,
        status TEXT NOT NULL,
        proposal_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        expected_versions_json TEXT NOT NULL,
        before_primary_json TEXT NOT NULL,
        before_duplicate_json TEXT NOT NULL,
        proposed_merged_json TEXT NOT NULL,
        field_diffs_json TEXT NOT NULL,
        impact_preview_json TEXT NOT NULL,
        created_at_iso TEXT NOT NULL,
        applied_at_iso TEXT,
        post_apply_versions_json TEXT,
        apply_count INTEGER NOT NULL DEFAULT 0,
        undo_outcome_json TEXT
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        timestamp_iso TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        outcome TEXT NOT NULL
      );
    `);
  }

  private logAudit(
    actor: string,
    action: string,
    detail: string,
    outcome: 'OK' | 'BLOCKED' | 'CONFLICT' | 'REPLAY'
  ): void {
    const id = `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO audit_events (id, timestamp_iso, actor, action, detail, outcome)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, new Date().toISOString(), actor, action, detail, outcome);
  }

  resetDemo(): WorkbenchSnapshot {
    ensureSyntheticPdfsExist();

    this.withImmediateTx(() => {
      this.db.exec(`
        DELETE FROM experiment_sessions;
        DELETE FROM cgm_samples;
        DELETE FROM meal_logs;
        DELETE FROM lab_documents;
        DELETE FROM biomarker_versions;
        DELETE FROM ambiguous_lab_matches;
        DELETE FROM clinician_summaries;
        DELETE FROM ai_proposals;
        DELETE FROM audit_events;
      `);

      // 1. Seed Experiment Sessions & CGM Samples (Pairs 1, 2 [sensor gap], 3 [linked to MCP meal logs])
      const insertSession = this.db.prepare(`
        INSERT INTO experiment_sessions
        (id, pair_id, arm, session_date, meal_start_iso, linked_meal_log_id, sleep_hours, activity_summary, source_route, expected_backfill_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of buildSeedSessions()) {
        insertSession.run(
          s.id,
          s.pairId,
          s.arm,
          s.sessionDate,
          s.mealStartIso,
          s.linkedMealLogId,
          s.sleepHours,
          s.activitySummary,
          s.sourceRoute,
          s.expectedBackfillIso
        );
      }

      const insertSample = this.db.prepare(`
        INSERT INTO cgm_samples (id, session_id, timestamp_iso, glucose_mg_dl, source_route, delivered, available_at_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sample of buildSeedCgmSamples()) {
        insertSample.run(
          sample.id,
          sample.sessionId,
          sample.timestampIso,
          sample.glucoseMgDl,
          sample.sourceRoute,
          sample.delivered ? 1 : 0,
          sample.availableAtIso
        );
      }

      // 2. Seed Meal Logs (including duplicate Aug 21 lunch entries linked to Pair 3)
      const insertMeal = this.db.prepare(`
        INSERT INTO meal_logs
        (id, member_id, title, meal_template_id, logged_at_iso, meal_date, meal_type, calories, carbs_g, protein_g, fat_g, fiber_g, notes, linked_session_id, linked_pair_id, status, merged_into_id, record_version, updated_at_iso, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of buildSeedMealLogs()) {
        insertMeal.run(
          m.id,
          m.memberId,
          m.title,
          m.mealTemplateId,
          m.loggedAtIso,
          m.mealDate,
          m.mealType,
          m.calories,
          m.carbsG,
          m.proteinG,
          m.fatG,
          m.fiberG,
          m.notes,
          m.linkedSessionId,
          m.linkedPairId,
          m.status,
          m.mergedIntoId,
          m.recordVersion,
          m.updatedAtIso,
          m.updatedBy
        );
      }

      // 3. Seed two prior historical draws (Feb & May 2026) so longitudinal trend has 3 draws
      const insertDoc = this.db.prepare(`
        INSERT INTO lab_documents
        (id, filename, sha256, lab_name, document_type, role, accession_id, specimen_id, collection_time_iso, reported_at_iso, revision_number, fasting_status, fasting_note, amendment_reason, supersedes_accession_id, uploaded_at_iso, raw_extracted_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertVersion = this.db.prepare(`
        INSERT INTO biomarker_versions
        (id, draw_key, biomarker_code, biomarker_name, document_id, document_filename, lab_name, accession_id, collection_time_iso, reported_at_iso, revision_number, original_value, original_unit, original_ref_range, canonical_value, canonical_unit, fasting_status, fasting_note, version_number, reconciliation_state, reconciliation_note, amendment_reason, supersedes_version_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const historicalDraws = [
        {
          docId: 'doc_hist_feb',
          filename: 'historical-2026-02-12-quest.pdf',
          acc: 'ACC-2026-01104',
          dateIso: '2026-02-12T08:05:00Z',
          repIso: '2026-02-13T10:00:00Z',
          glucose: 91,
          apob: 102,
          hba1c: 5.4,
        },
        {
          docId: 'doc_hist_may',
          filename: 'historical-2026-05-15-quest.pdf',
          acc: 'ACC-2026-04910',
          dateIso: '2026-05-15T08:15:00Z',
          repIso: '2026-05-16T09:40:00Z',
          glucose: 93,
          apob: 105,
          hba1c: 5.4,
        },
      ];

      for (const h of historicalDraws) {
        insertDoc.run(
          h.docId,
          h.filename,
          crypto.createHash('sha256').update(h.docId).digest('hex'),
          'Quest Diagnostics (Synthetic Baseline)',
          'FINAL REPORT',
          'ORIGINAL',
          h.acc,
          `SPEC-${h.acc.slice(-5)}`,
          h.dateIso,
          h.repIso,
          null,
          'CONFIRMED_FASTING',
          'Confirmed (10+ hours fasting)',
          null,
          null,
          h.repIso,
          `Historical synthetic baseline ${h.acc}`
        );

        const drawKey = `draw_${h.dateIso.slice(0, 10)}_${h.acc}`;
        insertVersion.run(
          `bv_${h.docId}_glu`,
          drawKey,
          'glucose',
          'Glucose',
          h.docId,
          h.filename,
          'Quest Diagnostics (Synthetic Baseline)',
          h.acc,
          h.dateIso,
          h.repIso,
          null,
          h.glucose,
          'mg/dL',
          '65-99 mg/dL',
          h.glucose,
          'mg/dL',
          'CONFIRMED_FASTING',
          'Confirmed (10+ hours fasting)',
          1,
          'ACTIVE',
          'Historical baseline draw.',
          null,
          null
        );
        insertVersion.run(
          `bv_${h.docId}_apob`,
          drawKey,
          'apob',
          'ApoB',
          h.docId,
          h.filename,
          'Quest Diagnostics (Synthetic Baseline)',
          h.acc,
          h.dateIso,
          h.repIso,
          null,
          h.apob,
          'mg/dL',
          '<90 mg/dL',
          h.apob,
          'mg/dL',
          'CONFIRMED_FASTING',
          'Confirmed (10+ hours fasting)',
          1,
          'ACTIVE',
          'Historical baseline draw.',
          null,
          null
        );
        insertVersion.run(
          `bv_${h.docId}_hba1c`,
          drawKey,
          'hba1c',
          'HbA1c',
          h.docId,
          h.filename,
          'Quest Diagnostics (Synthetic Baseline)',
          h.acc,
          h.dateIso,
          h.repIso,
          null,
          h.hba1c,
          '%',
          '4.8-5.6 %',
          h.hba1c,
          '%',
          'CONFIRMED_FASTING',
          'Confirmed (10+ hours fasting)',
          1,
          'ACTIVE',
          'Historical baseline draw.',
          null,
          null
        );
      }

      this.logAudit(
        'system',
        'RESET_DEMO',
        'Reset SQLite WAL workbench to deterministic baseline for Elena Park.',
        'OK'
      );
    });

    // Ingest PDF 1 from real local disk file so the parser executes on real PDF bytes
    const pdf1Path = path.join(getFixturesPdfDir(), SYNTHETIC_PDF_FIXTURES[0].filename);
    const pdf1Buf = fs.readFileSync(pdf1Path);
    this.ingestLabPdfBuffer(SYNTHETIC_PDF_FIXTURES[0].filename, pdf1Buf, 'seed');

    // Prepare the Simulated Levels Pro Clinician Summary referencing PDF 1's active versions
    this.withImmediateTx(() => {
      const versions = this.getBiomarkerVersions();
      const augDraw = 'draw_2026-08-14_ACC-2026-08412';
      const glu = versions.find((v) => v.drawKey === augDraw && v.biomarkerCode === 'glucose' && v.reconciliationState === 'ACTIVE')!;
      const apob = versions.find((v) => v.drawKey === augDraw && v.biomarkerCode === 'apob' && v.reconciliationState === 'ACTIVE')!;
      const hba1c = versions.find((v) => v.drawKey === augDraw && v.biomarkerCode === 'hba1c' && v.reconciliationState === 'ACTIVE')!;

      const citations: ClinicianSummaryCitation[] = [
        {
          biomarkerCode: 'glucose',
          biomarkerName: 'Glucose',
          citedVersionId: glu.id,
          citedValueDisplay: `${glu.originalValue} ${glu.originalUnit}`,
          citedDocumentFilename: glu.documentFilename,
          currentActiveVersionId: glu.id,
          currentValueDisplay: `${glu.originalValue} ${glu.originalUnit}`,
          currentDocumentFilename: glu.documentFilename,
          isStale: false,
        },
        {
          biomarkerCode: 'apob',
          biomarkerName: 'ApoB',
          citedVersionId: apob.id,
          citedValueDisplay: `${apob.originalValue} ${apob.originalUnit}`,
          citedDocumentFilename: apob.documentFilename,
          currentActiveVersionId: apob.id,
          currentValueDisplay: `${apob.originalValue} ${apob.originalUnit}`,
          currentDocumentFilename: apob.documentFilename,
          isStale: false,
        },
        {
          biomarkerCode: 'hba1c',
          biomarkerName: 'HbA1c',
          citedVersionId: hba1c.id,
          citedValueDisplay: `${hba1c.originalValue} ${hba1c.originalUnit}`,
          citedDocumentFilename: hba1c.documentFilename,
          currentActiveVersionId: hba1c.id,
          currentValueDisplay: `${hba1c.originalValue} ${hba1c.originalUnit}`,
          currentDocumentFilename: hba1c.documentFilename,
          isStale: false,
        },
      ];

      this.db
        .prepare(
          `INSERT INTO clinician_summaries
          (id, member_id, title, prepared_by, status, summary_narrative, stale_reason, last_reviewed_at_iso, published_at_iso, blocked_publish_attempts, citations_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'clin_sum_2026_08',
          SYNTHETIC_MEMBER.id,
          'Levels Pro Simulated Clinician Summary — Aug 2026 Metabolic Panel',
          'Dr. R. Chen, MD (Simulated Clinician Review)',
          'PREPARED',
          'Prepared draft from ACC-2026-08412 (2026-08-14, confirmed 11h fasting): Fasting Glucose 94 mg/dL (within 65–99 mg/dL reference range), ApoB 108 mg/dL (above <90 mg/dL target), HbA1c 5.5%. Descriptive summary ready for simulated sign-off unless source documents change.',
          null,
          '2026-08-16T15:00:00Z',
          null,
          0,
          JSON.stringify(citations)
        );
    });

    // Seed initial MCP merge proposal so Screen 3 is immediately reviewable (and can also be created from the separate MCP stdio client)
    this.createMergeProposal({
      clientName: 'levels-local-mcp (seeded preview)',
      primaryMealId: 'meal_aug21_a',
      duplicateMealId: 'meal_aug21_b',
      rationale:
        'Detected two Aug 21 lunch entries logged 14 minutes apart for the same Turkey Avocado Grain Bowl linked to Experiment Pair 3. Consolidate macros and anchor logged time to 12:15 UTC when meal consumption started.',
      proposedLoggedAtIso: '2026-08-21T12:15:00Z',
      proposedTitle: 'Turkey Avocado Grain Bowl (consolidated lunch)',
    });

    return this.getSnapshot();
  }

  // --- READ HELPERS ---

  getExperimentSessions(): ExperimentSessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM experiment_sessions ORDER BY pair_id, arm')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      pairId: String(r.pair_id),
      arm: r.arm as 'control' | 'treatment',
      sessionDate: String(r.session_date),
      mealStartIso: String(r.meal_start_iso),
      linkedMealLogId: r.linked_meal_log_id ? String(r.linked_meal_log_id) : null,
      sleepHours: Number(r.sleep_hours),
      activitySummary: String(r.activity_summary),
      sourceRoute: r.source_route as 'dexcom_g6_apple_health' | 'dexcom_g6_direct_sim',
      expectedBackfillIso: r.expected_backfill_iso ? String(r.expected_backfill_iso) : null,
    }));
  }

  getCgmSamples(): CgmSample[] {
    const rows = this.db
      .prepare('SELECT * FROM cgm_samples ORDER BY session_id, timestamp_iso')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      timestampIso: String(r.timestamp_iso),
      glucoseMgDl: Number(r.glucose_mg_dl),
      sourceRoute: r.source_route as 'dexcom_g6_apple_health' | 'dexcom_g6_direct_sim',
      delivered: Number(r.delivered) === 1,
      availableAtIso: String(r.available_at_iso),
    }));
  }

  getMealLogs(): MealLog[] {
    const rows = this.db
      .prepare('SELECT * FROM meal_logs ORDER BY logged_at_iso ASC, id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      memberId: String(r.member_id),
      title: String(r.title),
      mealTemplateId: r.meal_template_id ? String(r.meal_template_id) : null,
      loggedAtIso: String(r.logged_at_iso),
      mealDate: String(r.meal_date),
      mealType: r.meal_type as MealLog['mealType'],
      calories: Number(r.calories),
      carbsG: Number(r.carbs_g),
      proteinG: Number(r.protein_g),
      fatG: Number(r.fat_g),
      fiberG: Number(r.fiber_g),
      notes: String(r.notes),
      linkedSessionId: r.linked_session_id ? String(r.linked_session_id) : null,
      linkedPairId: r.linked_pair_id ? String(r.linked_pair_id) : null,
      status: r.status as 'active' | 'merged',
      mergedIntoId: r.merged_into_id ? String(r.merged_into_id) : null,
      recordVersion: Number(r.record_version),
      updatedAtIso: String(r.updated_at_iso),
      updatedBy: r.updated_by as MealLog['updatedBy'],
    }));
  }

  getLabDocuments(): LabDocumentRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM lab_documents ORDER BY uploaded_at_iso DESC, id DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      filename: String(r.filename),
      sha256: String(r.sha256),
      labName: String(r.lab_name),
      documentType: String(r.document_type),
      role: r.role as LabDocumentRole,
      accessionId: r.accession_id ? String(r.accession_id) : null,
      specimenId: r.specimen_id ? String(r.specimen_id) : null,
      collectionTimeIso: String(r.collection_time_iso),
      reportedAtIso: r.reported_at_iso ? String(r.reported_at_iso) : null,
      revisionNumber: r.revision_number !== null && r.revision_number !== undefined ? Number(r.revision_number) : null,
      fastingStatus: r.fasting_status as LabDocumentRecord['fastingStatus'],
      fastingNote: String(r.fasting_note),
      amendmentReason: r.amendment_reason ? String(r.amendment_reason) : null,
      supersedesAccessionId: r.supersedes_accession_id ? String(r.supersedes_accession_id) : null,
      uploadedAtIso: String(r.uploaded_at_iso),
      rawExtractedText: String(r.raw_extracted_text),
    }));
  }

  getBiomarkerVersions(): BiomarkerVersionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM biomarker_versions ORDER BY collection_time_iso ASC, biomarker_code ASC, version_number ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      drawKey: String(r.draw_key),
      biomarkerCode: r.biomarker_code as BiomarkerVersionRecord['biomarkerCode'],
      biomarkerName: String(r.biomarker_name),
      documentId: String(r.document_id),
      documentFilename: String(r.document_filename),
      labName: String(r.lab_name),
      accessionId: r.accession_id ? String(r.accession_id) : null,
      collectionTimeIso: String(r.collection_time_iso),
      reportedAtIso: r.reported_at_iso ? String(r.reported_at_iso) : null,
      revisionNumber: r.revision_number !== null && r.revision_number !== undefined ? Number(r.revision_number) : null,
      originalValue: Number(r.original_value),
      originalUnit: String(r.original_unit),
      originalRefRange: String(r.original_ref_range),
      canonicalValue: Number(r.canonical_value),
      canonicalUnit: String(r.canonical_unit),
      fastingStatus: r.fasting_status as BiomarkerVersionRecord['fastingStatus'],
      fastingNote: String(r.fasting_note),
      versionNumber: Number(r.version_number),
      reconciliationState: r.reconciliation_state as BiomarkerVersionRecord['reconciliationState'],
      reconciliationNote: String(r.reconciliation_note),
      amendmentReason: r.amendment_reason ? String(r.amendment_reason) : null,
      supersedesVersionId: r.supersedes_version_id ? String(r.supersedes_version_id) : null,
    }));
  }

  getAmbiguousQueue(): AmbiguousLabMatch[] {
    const rows = this.db
      .prepare('SELECT * FROM ambiguous_lab_matches ORDER BY id DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      filename: String(r.filename),
      biomarkerCode: String(r.biomarker_code),
      biomarkerName: String(r.biomarker_name),
      originalValue: Number(r.original_value),
      originalUnit: String(r.original_unit),
      canonicalValue: Number(r.canonical_value),
      canonicalUnit: String(r.canonical_unit),
      collectionTimeIso: String(r.collection_time_iso),
      fastingStatus: r.fasting_status as AmbiguousLabMatch['fastingStatus'],
      candidateDrawKey: String(r.candidate_draw_key),
      reason: String(r.reason),
      status: r.status as AmbiguousLabMatch['status'],
      resolvedAtIso: r.resolved_at_iso ? String(r.resolved_at_iso) : null,
    }));
  }

  getClinicianSummary(): ClinicianSummary {
    const row = this.db
      .prepare('SELECT * FROM clinician_summaries LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      return {
        id: 'clin_sum_uninitialized',
        memberId: SYNTHETIC_MEMBER.id,
        title: 'Levels Pro Simulated Clinician Summary',
        preparedBy: 'Dr. R. Chen, MD (Simulated Clinician Review)',
        status: 'PREPARED',
        summaryNarrative: 'Preparing clinician summary...',
        staleReason: null,
        lastReviewedAtIso: new Date().toISOString(),
        publishedAtIso: null,
        blockedPublishAttempts: 0,
        citations: [],
      };
    }
    const summary: ClinicianSummary = {
      id: String(row.id),
      memberId: String(row.member_id),
      title: String(row.title),
      preparedBy: String(row.prepared_by),
      status: row.status as ClinicianSummary['status'],
      summaryNarrative: String(row.summary_narrative),
      staleReason: row.stale_reason ? String(row.stale_reason) : null,
      lastReviewedAtIso: String(row.last_reviewed_at_iso),
      publishedAtIso: row.published_at_iso ? String(row.published_at_iso) : null,
      blockedPublishAttempts: Number(row.blocked_publish_attempts),
      citations: JSON.parse(String(row.citations_json)) as ClinicianSummaryCitation[],
    };
    return evaluateClinicianSummaryStaleness(summary, this.getBiomarkerVersions());
  }

  getExperimentAnalysis(): ExperimentAnalysis {
    return analyzeExperiment(
      EXPERIMENT_PLAN,
      this.getExperimentSessions(),
      this.getCgmSamples(),
      this.getMealLogs()
    );
  }

  getLabState(): LabReconciliationState {
    const documents = this.getLabDocuments();
    const versions = this.getBiomarkerVersions();
    const uploadedFilenames = new Set(documents.map((d) => d.filename));
    return {
      documents,
      versions,
      trendByBiomarker: buildLabTrends(versions),
      ambiguousQueue: this.getAmbiguousQueue(),
      clinicianSummary: this.getClinicianSummary(),
      availableFixtures: SYNTHETIC_PDF_FIXTURES.map((f) => ({
        id: f.id,
        filename: f.filename,
        label: f.label,
        description: f.description,
        alreadyUploaded: uploadedFilenames.has(f.filename),
      })),
    };
  }

  getProposals(): AiChangeProposal[] {
    const mealLogs = this.getMealLogs();
    const mealById = new Map(mealLogs.map((m) => [m.id, m]));
    const rows = this.db
      .prepare('SELECT * FROM ai_proposals ORDER BY created_at_iso DESC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const expectedVersions = JSON.parse(String(r.expected_versions_json)) as Record<string, number>;
      const currentVersions: Record<string, number> = {};
      const staleConflicts: AiChangeProposal['staleConflicts'] = [];

      for (const [id, expVer] of Object.entries(expectedVersions)) {
        const cur = mealById.get(id);
        const curVer = cur ? cur.recordVersion : -1;
        currentVersions[id] = curVer;
        if (r.status === 'PENDING_REVIEW' && curVer !== expVer) {
          staleConflicts.push({
            recordId: id,
            expectedVersion: expVer,
            currentVersion: curVer,
            currentUpdatedBy: cur ? cur.updatedBy : 'unknown',
          });
        }
      }

      return {
        id: String(r.id),
        clientName: String(r.client_name),
        toolName: String(r.tool_name),
        rationale: String(r.rationale),
        primaryMealId: String(r.primary_meal_id),
        duplicateMealId: String(r.duplicate_meal_id),
        status: r.status as AiChangeProposal['status'],
        proposalHash: String(r.proposal_hash),
        idempotencyKey: String(r.idempotency_key),
        expectedVersions,
        currentVersions,
        isStale: staleConflicts.length > 0,
        staleConflicts,
        beforePrimary: JSON.parse(String(r.before_primary_json)) as MealLog,
        beforeDuplicate: JSON.parse(String(r.before_duplicate_json)) as MealLog,
        proposedMerged: JSON.parse(String(r.proposed_merged_json)) as AiChangeProposal['proposedMerged'],
        fieldDiffs: JSON.parse(String(r.field_diffs_json)) as FieldDiffEntry[],
        impactPreview: JSON.parse(String(r.impact_preview_json)) as ImpactPreview,
        createdAtIso: String(r.created_at_iso),
        appliedAtIso: r.applied_at_iso ? String(r.applied_at_iso) : null,
        postApplyVersions: r.post_apply_versions_json
          ? (JSON.parse(String(r.post_apply_versions_json)) as Record<string, number>)
          : null,
        applyCount: Number(r.apply_count),
        undoOutcome: r.undo_outcome_json
          ? (JSON.parse(String(r.undo_outcome_json)) as UndoOutcome)
          : null,
      };
    });
  }

  getAiReviewState(): AiReviewState {
    const mealLogs = this.getMealLogs();
    const experiment = this.getExperimentAnalysis();
    const auditRows = this.db
      .prepare('SELECT * FROM audit_events ORDER BY timestamp_iso DESC, id DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;

    return {
      proposals: this.getProposals(),
      mealLogs,
      weeklySummary: computeWeeklySummary(mealLogs, experiment, new Date().toISOString()),
      auditEvents: auditRows.map((r) => ({
        id: String(r.id),
        timestampIso: String(r.timestamp_iso),
        actor: String(r.actor),
        action: String(r.action),
        detail: String(r.detail),
        outcome: r.outcome as 'OK' | 'BLOCKED' | 'CONFLICT' | 'REPLAY',
      })),
    };
  }

  getSnapshot(): WorkbenchSnapshot {
    return {
      member: SYNTHETIC_MEMBER,
      experiment: this.getExperimentAnalysis(),
      labs: this.getLabState(),
      aiReview: this.getAiReviewState(),
      evals: runLabEvalSuite(),
    };
  }

  // --- SCREEN 1 MUTATIONS (Experiment Simulation Controls) ---

  simulateDelayedAppleHealthRepeat(): ExperimentAnalysis {
    this.withImmediateTx(() => {
      const existing = this.db
        .prepare("SELECT id FROM experiment_sessions WHERE pair_id = 'pair_4'")
        .all();
      if (existing.length > 0) {
        // Reset pair_4 samples to undelivered after +45 min
        this.db.exec(`
          DELETE FROM cgm_samples WHERE session_id IN ('sess_p4_ctrl', 'sess_p4_walk');
          DELETE FROM experiment_sessions WHERE pair_id = 'pair_4';
        `);
      }

      const { sessions, samples } = buildPair4DelayedRepeat();
      const insertSession = this.db.prepare(`
        INSERT INTO experiment_sessions
        (id, pair_id, arm, session_date, meal_start_iso, linked_meal_log_id, sleep_hours, activity_summary, source_route, expected_backfill_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of sessions) {
        insertSession.run(
          s.id,
          s.pairId,
          s.arm,
          s.sessionDate,
          s.mealStartIso,
          s.linkedMealLogId,
          s.sleepHours,
          s.activitySummary,
          s.sourceRoute,
          s.expectedBackfillIso
        );
      }

      const insertSample = this.db.prepare(`
        INSERT INTO cgm_samples (id, session_id, timestamp_iso, glucose_mg_dl, source_route, delivered, available_at_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sample of samples) {
        insertSample.run(
          sample.id,
          sample.sessionId,
          sample.timestampIso,
          sample.glucoseMgDl,
          sample.sourceRoute,
          sample.delivered ? 1 : 0,
          sample.availableAtIso
        );
      }

      this.logAudit(
        'demo_sim',
        'SIMULATE_APPLE_HEALTH_DELAY',
        'Added repeat Pair 4 routed via Dexcom G6 -> Apple Health (~3h delay). Readings after +45 min are pending backfill.',
        'OK'
      );
    });
    return this.getExperimentAnalysis();
  }

  deliverAppleHealthBackfill(): ExperimentAnalysis {
    this.withImmediateTx(() => {
      const existing = this.db
        .prepare("SELECT id FROM experiment_sessions WHERE pair_id = 'pair_4'")
        .all();
      if (existing.length === 0) {
        // Ensure pair_4 exists first if user jumped straight to delivering valid repeat
        const { sessions, samples } = buildPair4DelayedRepeat();
        const insertSession = this.db.prepare(`
          INSERT INTO experiment_sessions
          (id, pair_id, arm, session_date, meal_start_iso, linked_meal_log_id, sleep_hours, activity_summary, source_route, expected_backfill_iso)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const s of sessions) {
          insertSession.run(
            s.id,
            s.pairId,
            s.arm,
            s.sessionDate,
            s.mealStartIso,
            s.linkedMealLogId,
            s.sleepHours,
            s.activitySummary,
            s.sourceRoute,
            s.expectedBackfillIso
          );
        }
        const insertSample = this.db.prepare(`
          INSERT INTO cgm_samples (id, session_id, timestamp_iso, glucose_mg_dl, source_route, delivered, available_at_iso)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const sample of samples) {
          insertSample.run(
            sample.id,
            sample.sessionId,
            sample.timestampIso,
            sample.glucoseMgDl,
            sample.sourceRoute,
            1,
            sample.availableAtIso
          );
        }
      } else {
        this.db
          .prepare("UPDATE cgm_samples SET delivered = 1 WHERE session_id = 'sess_p4_walk'")
          .run();
      }

      this.db
        .prepare("UPDATE experiment_sessions SET expected_backfill_iso = NULL WHERE id = 'sess_p4_walk'")
        .run();

      this.logAudit(
        'demo_sim',
        'DELIVER_APPLE_HEALTH_BACKFILL',
        'Delivered delayed Dexcom G6 -> Apple Health readings for Pair 4 (+50 to +120 min). Pair 4 is now eligible.',
        'OK'
      );
    });

    return this.getExperimentAnalysis();
  }

  simulateStartBoundaryGap(): ExperimentAnalysis {
    this.withImmediateTx(() => {
      this.db.exec(`
        DELETE FROM cgm_samples WHERE session_id IN ('sess_p4_ctrl', 'sess_p4_walk');
        DELETE FROM experiment_sessions WHERE pair_id = 'pair_4';
      `);

      const { sessions, samples } = buildPair4StartBoundaryGap();
      const insertSession = this.db.prepare(`
        INSERT INTO experiment_sessions
        (id, pair_id, arm, session_date, meal_start_iso, linked_meal_log_id, sleep_hours, activity_summary, source_route, expected_backfill_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of sessions) {
        insertSession.run(
          s.id,
          s.pairId,
          s.arm,
          s.sessionDate,
          s.mealStartIso,
          s.linkedMealLogId,
          s.sleepHours,
          s.activitySummary,
          s.sourceRoute,
          s.expectedBackfillIso
        );
      }

      const insertSample = this.db.prepare(`
        INSERT INTO cgm_samples (id, session_id, timestamp_iso, glucose_mg_dl, source_route, delivered, available_at_iso)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sample of samples) {
        insertSample.run(
          sample.id,
          sample.sessionId,
          sample.timestampIso,
          sample.glucoseMgDl,
          sample.sourceRoute,
          sample.delivered ? 1 : 0,
          sample.availableAtIso
        );
      }

      this.logAudit(
        'demo_sim',
        'SIMULATE_START_BOUNDARY_GAP',
        'Simulated delivered Pair 4 walk session whose first in-window reading arrives at +25m (25 min start-of-window gap > 15 min ceiling).',
        'OK'
      );
    });

    return this.getExperimentAnalysis();
  }

  // --- SCREEN 2 MUTATIONS (Lab PDF Ingestion & Clinician Review) ---

  ingestFixturePdfById(fixtureId: string): {
    document: LabDocumentRecord;
    labs: LabReconciliationState;
  } {
    const spec = SYNTHETIC_PDF_FIXTURES.find((f) => f.id === fixtureId);
    if (!spec) {
      throw new DomainError(404, 'FIXTURE_NOT_FOUND', `Unknown synthetic PDF fixture: ${fixtureId}`);
    }
    const filePath = path.join(getFixturesPdfDir(), spec.filename);
    if (!fs.existsSync(filePath)) {
      ensureSyntheticPdfsExist();
    }
    const buf = fs.readFileSync(filePath);
    return this.ingestLabPdfBuffer(spec.filename, buf, 'member_fixture');
  }

  ingestLabPdfBuffer(
    filename: string,
    pdfBuffer: Buffer,
    actor = 'member_upload'
  ): {
    document: LabDocumentRecord;
    labs: LabReconciliationState;
  } {
    const parsed = parseLabPdfBuffer(pdfBuffer);

    const createdDoc = this.withImmediateTx(() => {
      // Idempotently reject exact duplicate file hash
      const dupDoc = this.db
        .prepare('SELECT id, filename FROM lab_documents WHERE sha256 = ?')
        .get(parsed.sha256) as { id: string; filename: string } | undefined;
      if (dupDoc) {
        throw new DomainError(
          409,
          'EXACT_FILE_ALREADY_UPLOADED',
          `This exact PDF (${dupDoc.filename}) has already been ingested into the Document Center.`
        );
      }

      const existingVersions = this.getBiomarkerVersions();
      const docId = `doc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const uploadedAtIso = new Date().toISOString();

      let docRole: LabDocumentRole = 'ORIGINAL';
      let sawAmendment = false;
      let sawSupersededLate = false;
      let sawDuplicate = false;
      let sawAmbiguous = false;

      const insertVersion = this.db.prepare(`
        INSERT INTO biomarker_versions
        (id, draw_key, biomarker_code, biomarker_name, document_id, document_filename, lab_name, accession_id, collection_time_iso, reported_at_iso, revision_number, original_value, original_unit, original_ref_range, canonical_value, canonical_unit, fasting_status, fasting_note, version_number, reconciliation_state, reconciliation_note, amendment_reason, supersedes_version_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const pendingInserts: Array<() => void> = [];

      for (const row of parsed.biomarkers) {
        const conv = convertToCanonicalUnit(
          row.biomarkerCode,
          row.originalValue,
          row.originalUnit
        );

        const decision = decideLabReconciliation(
          {
            biomarkerCode: row.biomarkerCode,
            canonicalValue: conv.canonicalValue,
            accessionId: parsed.accessionId,
            specimenId: parsed.specimenId,
            collectionTimeIso: parsed.collectionTimeIso,
            reportedAtIso: parsed.reportedAtIso,
            revisionNumber: parsed.revisionNumber,
            documentType: parsed.documentType,
            fastingStatus: parsed.fastingStatus,
            amendmentReason: parsed.amendmentReason,
            supersedesAccessionId: parsed.supersedesAccessionId,
          },
          existingVersions
        );

        const sameDrawVersions = existingVersions.filter(
          (v) => v.drawKey === decision.drawKey && v.biomarkerCode === row.biomarkerCode
        );
        const nextVersionNumber =
          sameDrawVersions.length > 0
            ? Math.max(...sameDrawVersions.map((v) => v.versionNumber)) + 1
            : 1;

        const bvId = `bv_${docId}_${row.biomarkerCode}`;
        const noteWithConversion = conv.conversionFormula
          ? `${decision.reason} (${conv.conversionFormula})`
          : decision.reason;

        if (decision.action === 'CREATE_NEW_DRAW') {
          pendingInserts.push(() => {
            insertVersion.run(
              bvId,
              decision.drawKey,
              row.biomarkerCode,
              row.biomarkerName,
              docId,
              filename,
              parsed.labName,
              parsed.accessionId,
              parsed.collectionTimeIso,
              parsed.reportedAtIso,
              parsed.revisionNumber,
              row.originalValue,
              row.originalUnit,
              row.originalRefRange,
              conv.canonicalValue,
              conv.canonicalUnit,
              parsed.fastingStatus,
              parsed.fastingNote,
              nextVersionNumber,
              'ACTIVE',
              noteWithConversion,
              parsed.amendmentReason,
              null
            );
          });
        } else if (decision.action === 'COLLAPSE_DUPLICATE') {
          sawDuplicate = true;
          pendingInserts.push(() => {
            insertVersion.run(
              bvId,
              decision.drawKey,
              row.biomarkerCode,
              row.biomarkerName,
              docId,
              filename,
              parsed.labName,
              parsed.accessionId,
              parsed.collectionTimeIso,
              parsed.reportedAtIso,
              parsed.revisionNumber,
              row.originalValue,
              row.originalUnit,
              row.originalRefRange,
              conv.canonicalValue,
              conv.canonicalUnit,
              parsed.fastingStatus,
              parsed.fastingNote,
              nextVersionNumber,
              'DUPLICATE_COLLAPSED',
              noteWithConversion,
              parsed.amendmentReason,
              null
            );
          });
        } else if (decision.action === 'APPLY_AMENDMENT') {
          sawAmendment = true;
          pendingInserts.push(() => {
            if (decision.supersedesVersionId) {
              this.db
                .prepare(
                  `UPDATE biomarker_versions
                   SET reconciliation_state = 'SUPERSEDED',
                       reconciliation_note = reconciliation_note || ' | Superseded by ' || ?
                   WHERE id = ?`
                )
                .run(filename, decision.supersedesVersionId);
            }
            insertVersion.run(
              bvId,
              decision.drawKey,
              row.biomarkerCode,
              row.biomarkerName,
              docId,
              filename,
              parsed.labName,
              parsed.accessionId,
              parsed.collectionTimeIso,
              parsed.reportedAtIso,
              parsed.revisionNumber,
              row.originalValue,
              row.originalUnit,
              row.originalRefRange,
              conv.canonicalValue,
              conv.canonicalUnit,
              parsed.fastingStatus,
              parsed.fastingNote,
              nextVersionNumber,
              'ACTIVE',
              noteWithConversion,
              parsed.amendmentReason,
              decision.supersedesVersionId
            );
          });
        } else if (decision.action === 'RECORD_SUPERSEDED_LATE_REPORT') {
          sawSupersededLate = true;
          pendingInserts.push(() => {
            insertVersion.run(
              bvId,
              decision.drawKey,
              row.biomarkerCode,
              row.biomarkerName,
              docId,
              filename,
              parsed.labName,
              parsed.accessionId,
              parsed.collectionTimeIso,
              parsed.reportedAtIso,
              parsed.revisionNumber,
              row.originalValue,
              row.originalUnit,
              row.originalRefRange,
              conv.canonicalValue,
              conv.canonicalUnit,
              parsed.fastingStatus,
              parsed.fastingNote,
              nextVersionNumber,
              'SUPERSEDED',
              noteWithConversion,
              parsed.amendmentReason,
              null
            );
          });
        } else if (decision.action === 'ROUTE_AMBIGUOUS_REVIEW') {
          sawAmbiguous = true;
          const ambId = `amb_${docId}_${row.biomarkerCode}`;
          pendingInserts.push(() => {
            insertVersion.run(
              bvId,
              decision.drawKey,
              row.biomarkerCode,
              row.biomarkerName,
              docId,
              filename,
              parsed.labName,
              parsed.accessionId,
              parsed.collectionTimeIso,
              parsed.reportedAtIso,
              parsed.revisionNumber,
              row.originalValue,
              row.originalUnit,
              row.originalRefRange,
              conv.canonicalValue,
              conv.canonicalUnit,
              parsed.fastingStatus,
              parsed.fastingNote,
              nextVersionNumber,
              'AMBIGUOUS_PENDING_REVIEW',
              noteWithConversion,
              parsed.amendmentReason,
              null
            );

            this.db
              .prepare(
                `INSERT INTO ambiguous_lab_matches
                (id, document_id, filename, biomarker_code, biomarker_name, original_value, original_unit, canonical_value, canonical_unit, collection_time_iso, fasting_status, candidate_draw_key, reason, status, resolved_at_iso)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                ambId,
                docId,
                filename,
                row.biomarkerCode,
                row.biomarkerName,
                row.originalValue,
                row.originalUnit,
                conv.canonicalValue,
                conv.canonicalUnit,
                parsed.collectionTimeIso,
                parsed.fastingStatus,
                decision.drawKey,
                decision.reason,
                'PENDING_REVIEW',
                null
              );
          });
        }
      }

      if (sawAmendment) docRole = 'AMENDMENT';
      else if (sawAmbiguous) docRole = 'AMBIGUOUS';
      else if (sawSupersededLate) docRole = 'SUPERSEDED_LATE_REPORT';
      else if (sawDuplicate) docRole = 'DUPLICATE_EQUIVALENT';

      this.db
        .prepare(
          `INSERT INTO lab_documents
          (id, filename, sha256, lab_name, document_type, role, accession_id, specimen_id, collection_time_iso, reported_at_iso, revision_number, fasting_status, fasting_note, amendment_reason, supersedes_accession_id, uploaded_at_iso, raw_extracted_text)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          docId,
          filename,
          parsed.sha256,
          parsed.labName,
          parsed.documentType,
          docRole,
          parsed.accessionId,
          parsed.specimenId,
          parsed.collectionTimeIso,
          parsed.reportedAtIso,
          parsed.revisionNumber,
          parsed.fastingStatus,
          parsed.fastingNote,
          parsed.amendmentReason,
          parsed.supersedesAccessionId,
          uploadedAtIso,
          parsed.rawText
        );

      for (const fn of pendingInserts) {
        fn();
      }

      // Sync Clinician Summary staleness in DB if an amendment landed
      const summaryRow = this.db.prepare('SELECT id FROM clinician_summaries LIMIT 1').get();
      if (summaryRow && sawAmendment) {
        const evaluated = this.getClinicianSummary();
        this.db
          .prepare(
            `UPDATE clinician_summaries
             SET status = ?, stale_reason = ?, citations_json = ?
             WHERE id = ?`
          )
          .run(
            evaluated.status,
            evaluated.staleReason,
            JSON.stringify(evaluated.citations),
            evaluated.id
          );
      }

      if (actor !== 'seed') {
        this.logAudit(
          actor,
          'INGEST_LAB_PDF',
          `Ingested ${filename} (${docRole}${parsed.accessionId ? `, ${parsed.accessionId}` : ', no accession'}).`,
          sawAmbiguous ? 'CONFLICT' : 'OK'
        );
      }

      const doc: LabDocumentRecord = {
        id: docId,
        filename,
        sha256: parsed.sha256,
        labName: parsed.labName,
        documentType: parsed.documentType,
        role: docRole,
        accessionId: parsed.accessionId,
        specimenId: parsed.specimenId,
        collectionTimeIso: parsed.collectionTimeIso,
        reportedAtIso: parsed.reportedAtIso,
        revisionNumber: parsed.revisionNumber,
        fastingStatus: parsed.fastingStatus,
        fastingNote: parsed.fastingNote,
        amendmentReason: parsed.amendmentReason,
        supersedesAccessionId: parsed.supersedesAccessionId,
        uploadedAtIso,
        rawExtractedText: parsed.rawText,
      };
      return doc;
    });

    return { document: createdDoc, labs: this.getLabState() };
  }

  resolveAmbiguousMatch(
    ambiguousId: string,
    resolution: 'SEPARATE_DRAW' | 'DUPLICATE' | 'PROMOTE_AMENDMENT' | 'EXCLUDE'
  ): LabReconciliationState {
    this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM ambiguous_lab_matches WHERE id = ?')
        .get(ambiguousId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new DomainError(404, 'AMBIGUOUS_NOT_FOUND', 'Ambiguous lab match not found.');
      }
      const now = new Date().toISOString();
      const docId = String(row.document_id);
      const code = String(row.biomarker_code);
      const candidateDrawKey = String(row.candidate_draw_key);
      const filename = String(row.filename);

      if (resolution === 'SEPARATE_DRAW') {
        const separateDrawKey = `draw_${String(row.collection_time_iso).slice(0, 10)}_manual_${ambiguousId.slice(-6)}`;
        this.db
          .prepare(
            `UPDATE biomarker_versions
             SET draw_key = ?, reconciliation_state = 'ACTIVE',
                 reconciliation_note = 'Manually confirmed as separate same-day draw.'
             WHERE document_id = ? AND biomarker_code = ?`
          )
          .run(separateDrawKey, docId, code);
        this.db
          .prepare(
            `UPDATE ambiguous_lab_matches SET status = 'RESOLVED_SEPARATE_DRAW', resolved_at_iso = ? WHERE id = ?`
          )
          .run(now, ambiguousId);
      } else if (resolution === 'DUPLICATE') {
        this.db
          .prepare(
            `UPDATE biomarker_versions
             SET reconciliation_state = 'DUPLICATE_COLLAPSED',
                 reconciliation_note = 'Manually linked as duplicate of existing draw.'
             WHERE document_id = ? AND biomarker_code = ?`
          )
          .run(docId, code);
        this.db
          .prepare(
            `UPDATE ambiguous_lab_matches SET status = 'RESOLVED_DUPLICATE', resolved_at_iso = ? WHERE id = ?`
          )
          .run(now, ambiguousId);
      } else if (resolution === 'PROMOTE_AMENDMENT') {
        const currentActive = this.db
          .prepare(
            `SELECT id FROM biomarker_versions
             WHERE draw_key = ? AND biomarker_code = ? AND reconciliation_state = 'ACTIVE'
             LIMIT 1`
          )
          .get(candidateDrawKey, code) as { id: string } | undefined;

        if (currentActive) {
          this.db
            .prepare(
              `UPDATE biomarker_versions
               SET reconciliation_state = 'SUPERSEDED',
                   reconciliation_note = reconciliation_note || ' | Manually superseded by ' || ?
               WHERE id = ?`
            )
            .run(filename, currentActive.id);
        }

        this.db
          .prepare(
            `UPDATE biomarker_versions
             SET reconciliation_state = 'ACTIVE',
                 supersedes_version_id = ?,
                 reconciliation_note = 'Manually verified as newer authoritative amendment by reviewer.'
             WHERE document_id = ? AND biomarker_code = ?`
          )
          .run(currentActive?.id ?? null, docId, code);

        this.db
          .prepare(
            `UPDATE ambiguous_lab_matches SET status = 'RESOLVED_PROMOTED_AMENDMENT', resolved_at_iso = ? WHERE id = ?`
          )
          .run(now, ambiguousId);

        // Re-evaluate clinician summary staleness after promoting a new active version
        const summaryRow = this.db.prepare('SELECT id FROM clinician_summaries LIMIT 1').get();
        if (summaryRow) {
          const evaluated = this.getClinicianSummary();
          this.db
            .prepare(
              `UPDATE clinician_summaries
               SET status = ?, stale_reason = ?, citations_json = ?
               WHERE id = ?`
            )
            .run(
              evaluated.status,
              evaluated.staleReason,
              JSON.stringify(evaluated.citations),
              evaluated.id
            );
        }
      } else {
        this.db
          .prepare(
            `UPDATE biomarker_versions
             SET reconciliation_state = 'EXCLUDED_BY_REVIEWER',
                 reconciliation_note = 'Excluded from trend comparison by reviewer.'
             WHERE document_id = ? AND biomarker_code = ?`
          )
          .run(docId, code);
        this.db
          .prepare(
            `UPDATE ambiguous_lab_matches SET status = 'RESOLVED_EXCLUDED', resolved_at_iso = ? WHERE id = ?`
          )
          .run(now, ambiguousId);
      }

      this.logAudit(
        'member_reviewer',
        'RESOLVE_AMBIGUOUS_LAB',
        `Resolved ambiguous lab ${ambiguousId} as ${resolution}.`,
        'OK'
      );
    });
    return this.getLabState();
  }

  attemptPublishClinicianSummary(): ClinicianSummary {
    let blockedError: DomainError | null = null;
    const result = this.withImmediateTx(() => {
      const summary = this.getClinicianSummary();
      const hasStale = summary.citations.some((c) => c.isStale) || summary.status === 'NEEDS_RE_REVIEW';
      if (hasStale) {
        this.db
          .prepare(
            `UPDATE clinician_summaries
             SET status = 'NEEDS_RE_REVIEW',
                 stale_reason = ?,
                 citations_json = ?,
                 blocked_publish_attempts = blocked_publish_attempts + 1
             WHERE id = ?`
          )
          .run(summary.staleReason, JSON.stringify(summary.citations), summary.id);

        this.logAudit(
          'clinician_sim',
          'PUBLISH_CLINICIAN_SUMMARY',
          'Blocked simulated publish: underlying lab citations were superseded by an authoritative amendment.',
          'BLOCKED'
        );

        blockedError = new DomainError(
          409,
          'STALE_CLINICIAN_SUMMARY',
          'Cannot publish stale clinician summary. An authoritative amended lab report changed one or more cited values after this summary was prepared. Review against the updated source first.',
          {
            staleCitations: summary.citations.filter((c) => c.isStale),
          }
        );
        return null;
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE clinician_summaries
           SET status = 'PUBLISHED_SIMULATED',
               published_at_iso = ?
           WHERE id = ?`
        )
        .run(now, summary.id);

      this.logAudit(
        'clinician_sim',
        'PUBLISH_CLINICIAN_SUMMARY',
        'Published simulated Levels Pro clinician summary after verifying active citations.',
        'OK'
      );

      return this.getClinicianSummary();
    });

    if (blockedError) {
      throw blockedError;
    }
    return result!;
  }

  reReviewClinicianSummary(): ClinicianSummary {
    return this.withImmediateTx(() => {
      const summary = this.getClinicianSummary();
      const now = new Date().toISOString();
      const refreshedCitations: ClinicianSummaryCitation[] = summary.citations.map((c) => ({
        ...c,
        citedVersionId: c.currentActiveVersionId,
        citedValueDisplay: c.currentValueDisplay,
        citedDocumentFilename: c.currentDocumentFilename,
        isStale: false,
      }));

      const glu = refreshedCitations.find((c) => c.biomarkerCode === 'glucose');
      const apob = refreshedCitations.find((c) => c.biomarkerCode === 'apob');
      const hba1c = refreshedCitations.find((c) => c.biomarkerCode === 'hba1c');

      const narrative = `Re-reviewed against updated authoritative source (${glu?.citedDocumentFilename ?? 'amended report'}): Fasting Glucose revised to ${glu?.citedValueDisplay ?? '106 mg/dL'} (above 65–99 mg/dL reference range), ApoB revised to ${apob?.citedValueDisplay ?? '118 mg/dL'}, HbA1c unchanged at ${hba1c?.citedValueDisplay ?? '5.5%'}. Descriptive simulated summary refreshed and cleared for simulated sign-off.`;

      this.db
        .prepare(
          `UPDATE clinician_summaries
           SET status = 'PREPARED',
               summary_narrative = ?,
               stale_reason = NULL,
               last_reviewed_at_iso = ?,
               published_at_iso = NULL,
               citations_json = ?
           WHERE id = ?`
        )
        .run(narrative, now, JSON.stringify(refreshedCitations), summary.id);

      this.logAudit(
        'clinician_sim',
        'RE_REVIEW_CLINICIAN_SUMMARY',
        'Simulated clinician reviewed amended report and updated cited biomarker versions.',
        'OK'
      );

      return this.getClinicianSummary();
    });
  }

  // --- SCREEN 3 & CROSS-SCREEN MUTATIONS (Meal Log Edit, MCP Proposal, Version-Checked Apply, Conflict-Safe Undo) ---

  updateMealLog(
    mealId: string,
    patch: Partial<
      Pick<
        MealLog,
        | 'title'
        | 'mealTemplateId'
        | 'loggedAtIso'
        | 'calories'
        | 'carbsG'
        | 'proteinG'
        | 'fatG'
        | 'fiberG'
        | 'notes'
      >
    >,
    actor: 'member' | 'system' = 'member'
  ): { meal: MealLog; snapshot: WorkbenchSnapshot } {
    const updated = this.withImmediateTx(() => {
      const current = this.getMealLogs().find((m) => m.id === mealId);
      if (!current) {
        throw new DomainError(404, 'MEAL_NOT_FOUND', `Meal log ${mealId} not found.`);
      }
      const nextVersion = current.recordVersion + 1;
      const now = new Date().toISOString();
      if (patch.title !== undefined && !patch.title.trim()) {
        throw new DomainError(422, 'INVALID_TITLE', 'Enter a meal name before saving.');
      }
      if (patch.loggedAtIso !== undefined && !Number.isFinite(Date.parse(patch.loggedAtIso))) {
        throw new DomainError(422, 'INVALID_TIME', 'Enter a valid time for the meal.');
      }
      for (const field of ['calories','carbsG','proteinG','fatG','fiberG'] as const) {
        const value = patch[field];
        if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
          throw new DomainError(422, 'INVALID_QUANTITY', 'Enter a nonnegative number for ' + field + '.');
        }
      }
      const nextTitle = patch.title ?? current.title;
      let nextTemplateId: string | null =
        patch.mealTemplateId !== undefined ? patch.mealTemplateId : current.mealTemplateId;
      if (patch.mealTemplateId === undefined && patch.title !== undefined) {
        if (isExplicitOffProtocolFoodTitle(nextTitle)) {
          nextTemplateId = 'tmpl_off_protocol';
        }
      }
      const nextCalories = patch.calories ?? current.calories;
      const nextCarbs = patch.carbsG ?? current.carbsG;
      const nextProtein = patch.proteinG ?? current.proteinG;
      const nextFat = patch.fatG ?? current.fatG;
      const nextFiber = patch.fiberG ?? current.fiberG;
      const nextNotes = patch.notes ?? current.notes;
      const nextLoggedAt = patch.loggedAtIso ?? current.loggedAtIso;

      this.db
        .prepare(
          `UPDATE meal_logs
           SET title = ?, meal_template_id = ?, logged_at_iso = ?, calories = ?, carbs_g = ?, protein_g = ?, fat_g = ?, fiber_g = ?, notes = ?,
               record_version = ?, updated_at_iso = ?, updated_by = ?
           WHERE id = ?`
        )
        .run(
          nextTitle,
          nextTemplateId,
          nextLoggedAt,
          nextCalories,
          nextCarbs,
          nextProtein,
          nextFat,
          nextFiber,
          nextNotes,
          nextVersion,
          now,
          actor,
          mealId
        );

      this.logAudit(
        actor,
        'MANUAL_EDIT_MEAL_LOG',
        `Edited ${mealId} (v${current.recordVersion} -> v${nextVersion}): ${nextTitle} (${nextCarbs}g carbs).`,
        'OK'
      );

      return this.getMealLogs().find((m) => m.id === mealId)!;
    });

    return { meal: updated, snapshot: this.getSnapshot() };
  }

  computeMergeImpactPreview(
    primaryMealId: string,
    duplicateMealId: string,
    proposedLoggedAtIso: string,
    proposedTitle?: string
  ): {
    beforePrimary: MealLog;
    beforeDuplicate: MealLog;
    proposedMerged: AiChangeProposal['proposedMerged'];
    fieldDiffs: FieldDiffEntry[];
    impactPreview: ImpactPreview;
  } {
    const mealLogs = this.getMealLogs();
    const beforePrimary = mealLogs.find((m) => m.id === primaryMealId);
    const beforeDuplicate = mealLogs.find((m) => m.id === duplicateMealId);

    if (!beforePrimary || !beforeDuplicate) {
      throw new DomainError(
        404,
        'MEAL_LOGS_NOT_FOUND',
        `Could not find both meal logs (${primaryMealId}, ${duplicateMealId}).`
      );
    }
    if (beforePrimary.status !== 'active' || beforeDuplicate.status !== 'active') {
      throw new DomainError(
        409,
        'MEAL_LOG_ALREADY_MERGED',
        'Both target meal logs must be active to propose a merge.'
      );
    }

    const mergedTitle = proposedTitle ?? 'Turkey Avocado Grain Bowl (consolidated lunch)';
    const mergedCalories = beforePrimary.calories + beforeDuplicate.calories;
    const mergedCarbsG = beforePrimary.carbsG + beforeDuplicate.carbsG;
    const mergedProteinG = beforePrimary.proteinG + beforeDuplicate.proteinG;
    const mergedFatG = beforePrimary.fatG + beforeDuplicate.fatG;
    const mergedFiberG = beforePrimary.fiberG + beforeDuplicate.fiberG;
    const mergedNotes = `${beforePrimary.notes} + ${beforeDuplicate.notes}`;

    const proposedMerged: AiChangeProposal['proposedMerged'] = {
      title: mergedTitle,
      loggedAtIso: proposedLoggedAtIso,
      calories: mergedCalories,
      carbsG: mergedCarbsG,
      proteinG: mergedProteinG,
      fatG: mergedFatG,
      fiberG: mergedFiberG,
      notes: mergedNotes,
    };

    const fieldDiffs: FieldDiffEntry[] = [
      {
        field: 'title',
        label: 'Primary meal title',
        before: beforePrimary.title,
        after: mergedTitle,
      },
      {
        field: 'loggedAtIso',
        label: 'Meal anchor timestamp',
        before: `${beforePrimary.loggedAtIso.slice(11, 16)} UTC (split + ${beforeDuplicate.loggedAtIso.slice(11, 16)} UTC)`,
        after: `${proposedLoggedAtIso.slice(11, 16)} UTC (consolidated start)`,
      },
      {
        field: 'calories',
        label: 'Calories',
        before: `${beforePrimary.calories} + ${beforeDuplicate.calories} kcal (2 entries)`,
        after: `${mergedCalories} kcal (1 entry)`,
      },
      {
        field: 'carbsG',
        label: 'Carbohydrates',
        before: `${beforePrimary.carbsG}g + ${beforeDuplicate.carbsG}g`,
        after: `${mergedCarbsG}g`,
      },
      {
        field: 'duplicateStatus',
        label: `Duplicate entry (${beforeDuplicate.id})`,
        before: `active (v${beforeDuplicate.recordVersion})`,
        after: `merged into ${beforePrimary.id}`,
      },
      {
        field: 'notes',
        label: 'Combined notes',
        before: beforePrimary.notes,
        after: mergedNotes,
      },
    ];

    // Simulate before vs after on Experiment & Weekly Summary using the exact pure engine
    const sessions = this.getExperimentSessions();
    const samples = this.getCgmSamples();
    const beforeExp = analyzeExperiment(EXPERIMENT_PLAN, sessions, samples, mealLogs);
    const beforeWeekly = computeWeeklySummary(mealLogs, beforeExp, new Date().toISOString());

    const simulatedAfterMeals: MealLog[] = mealLogs.map((m) => {
      if (m.id === primaryMealId) {
        return {
          ...m,
          ...proposedMerged,
        };
      }
      if (m.id === duplicateMealId) {
        return {
          ...m,
          status: 'merged',
          mergedIntoId: primaryMealId,
        };
      }
      return m;
    });

    const afterExp = analyzeExperiment(EXPERIMENT_PLAN, sessions, samples, simulatedAfterMeals);
    const afterWeekly = computeWeeklySummary(simulatedAfterMeals, afterExp, new Date().toISOString());

    const targetPairId = beforePrimary.linkedPairId ?? 'pair_3';
    const beforePair = beforeExp.pairs.find((p) => p.pairId === targetPairId);
    const afterPair = afterExp.pairs.find((p) => p.pairId === targetPairId);

    const impactPreview: ImpactPreview = {
      affectedExperimentPairId: targetPairId,
      affectedExperimentPairLabel: beforePair?.label ?? 'Pair 3 (08-19 vs 08-21)',
      pairBeforePeakDeltaMgDl: beforePair?.treatment.peakDeltaMgDl ?? null,
      pairAfterPeakDeltaMgDl: afterPair?.treatment.peakDeltaMgDl ?? null,
      pairBeforeDiffMgDl: beforePair?.observedPeakDeltaDiffMgDl ?? null,
      pairAfterDiffMgDl: afterPair?.observedPeakDeltaDiffMgDl ?? null,
      affectedWeeklySummaryId: beforeWeekly.id,
      weeklyBeforeActiveMeals: beforeWeekly.activeMealCount,
      weeklyAfterActiveMeals: afterWeekly.activeMealCount,
      weeklyBeforeZoneScore: beforeWeekly.meanZoneScore,
      weeklyAfterZoneScore: afterWeekly.meanZoneScore,
      weeklyBeforeAvgCarbsG: beforeWeekly.avgMealCarbsG,
      weeklyAfterAvgCarbsG: afterWeekly.avgMealCarbsG,
    };

    return {
      beforePrimary,
      beforeDuplicate,
      proposedMerged,
      fieldDiffs,
      impactPreview,
    };
  }

  createMergeProposal(input: {
    clientName: string;
    primaryMealId: string;
    duplicateMealId: string;
    rationale: string;
    proposedLoggedAtIso?: string;
    proposedTitle?: string;
  }): AiChangeProposal {
    const proposedLoggedAtIso = input.proposedLoggedAtIso ?? '2026-08-21T12:15:00Z';

    const proposalId = this.withImmediateTx(() => {
      const preview = this.computeMergeImpactPreview(
        input.primaryMealId,
        input.duplicateMealId,
        proposedLoggedAtIso,
        input.proposedTitle
      );

      // Supersede any existing PENDING_REVIEW proposals for the same pair
      this.db
        .prepare(
          `UPDATE ai_proposals
           SET status = 'SUPERSEDED'
           WHERE status = 'PENDING_REVIEW'
             AND primary_meal_id = ?
             AND duplicate_meal_id = ?`
        )
        .run(input.primaryMealId, input.duplicateMealId);

      const expectedVersions: Record<string, number> = {
        [preview.beforePrimary.id]: preview.beforePrimary.recordVersion,
        [preview.beforeDuplicate.id]: preview.beforeDuplicate.recordVersion,
      };

      const hashPayload = JSON.stringify({
        primary: preview.beforePrimary.id,
        duplicate: preview.beforeDuplicate.id,
        expectedVersions,
        proposedMerged: preview.proposedMerged,
      });
      const proposalHash = crypto
        .createHash('sha256')
        .update(hashPayload)
        .digest('hex')
        .slice(0, 16);

      const id = `prop_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const idempotencyKey = `idem_${proposalHash}_${crypto.randomBytes(4).toString('hex')}`;
      const now = new Date().toISOString();

      this.db
        .prepare(
          `INSERT INTO ai_proposals
          (id, client_name, tool_name, rationale, primary_meal_id, duplicate_meal_id, status, proposal_hash, idempotency_key, expected_versions_json, before_primary_json, before_duplicate_json, proposed_merged_json, field_diffs_json, impact_preview_json, created_at_iso, applied_at_iso, post_apply_versions_json, apply_count, undo_outcome_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.clientName,
          'propose_merge_meal_logs',
          input.rationale,
          input.primaryMealId,
          input.duplicateMealId,
          'PENDING_REVIEW',
          proposalHash,
          idempotencyKey,
          JSON.stringify(expectedVersions),
          JSON.stringify(preview.beforePrimary),
          JSON.stringify(preview.beforeDuplicate),
          JSON.stringify(preview.proposedMerged),
          JSON.stringify(preview.fieldDiffs),
          JSON.stringify(preview.impactPreview),
          now,
          null,
          null,
          0,
          null
        );

      this.logAudit(
        input.clientName,
        'PROPOSE_MERGE_MEAL_LOGS',
        `Created merge proposal ${id} (hash=${proposalHash}) for ${input.primaryMealId}@v${preview.beforePrimary.recordVersion} + ${input.duplicateMealId}@v${preview.beforeDuplicate.recordVersion}.`,
        'OK'
      );

      return id;
    });

    return this.getProposals().find((p) => p.id === proposalId)!;
  }

  refreshProposal(proposalId: string): AiChangeProposal {
    const existing = this.getProposals().find((p) => p.id === proposalId);
    if (!existing) {
      throw new DomainError(404, 'PROPOSAL_NOT_FOUND', `Proposal ${proposalId} not found.`);
    }
    return this.createMergeProposal({
      clientName: `${existing.clientName.replace(' (refreshed)', '')} (refreshed)`,
      primaryMealId: existing.primaryMealId,
      duplicateMealId: existing.duplicateMealId,
      rationale: existing.rationale,
      proposedLoggedAtIso: existing.proposedMerged.loggedAtIso,
      proposedTitle: existing.proposedMerged.title,
    });
  }

  applyProposal(
    proposalId: string,
    opts: { proposalHash: string; idempotencyKey: string }
  ): {
    proposal: AiChangeProposal;
    idempotentReplay: boolean;
    snapshot: WorkbenchSnapshot;
  } {
    let idempotentReplay = false;
    let blockedError: DomainError | null = null;

    this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM ai_proposals WHERE id = ?')
        .get(proposalId) as Record<string, unknown> | undefined;

      if (!row) {
        throw new DomainError(404, 'PROPOSAL_NOT_FOUND', `Proposal ${proposalId} not found.`);
      }

      // Idempotent replay check: same proposal + same idempotency key already applied
      if (
        (row.status === 'APPLIED' || row.status === 'UNDONE' || row.status === 'UNDO_CONFLICT') &&
        String(row.idempotency_key) === opts.idempotencyKey
      ) {
        idempotentReplay = true;
        this.logAudit(
          'member_approval',
          'APPLY_PROPOSAL_REPLAY',
          `Idempotent retry accepted for ${proposalId} (key=${opts.idempotencyKey}); zero additional mutations performed.`,
          'REPLAY'
        );
        return;
      }

      if (row.status !== 'PENDING_REVIEW') {
        throw new DomainError(
          409,
          'PROPOSAL_NOT_PENDING',
          `Proposal ${proposalId} is in state ${String(row.status)} and cannot be applied.`
        );
      }

      if (String(row.proposal_hash) !== opts.proposalHash) {
        this.logAudit(
          'member_approval',
          'APPLY_PROPOSAL_HASH_MISMATCH',
          `Rejected ${proposalId}: client hash ${opts.proposalHash} != server hash ${String(row.proposal_hash)}.`,
          'BLOCKED'
        );
        blockedError = new DomainError(
          409,
          'PROPOSAL_HASH_MISMATCH',
          'Proposal preview hash does not match current server state. Refresh preview before applying.'
        );
        return;
      }

      // Optimistic concurrency check on every affected meal log version
      const expectedVersions = JSON.parse(String(row.expected_versions_json)) as Record<string, number>;
      const meals = this.getMealLogs();
      const mealById = new Map(meals.map((m) => [m.id, m]));
      const conflicts: Array<{ recordId: string; expectedVersion: number; currentVersion: number; updatedBy: string }> = [];

      for (const [recordId, expectedVersion] of Object.entries(expectedVersions)) {
        const current = mealById.get(recordId);
        if (!current || current.recordVersion !== expectedVersion) {
          conflicts.push({
            recordId,
            expectedVersion,
            currentVersion: current ? current.recordVersion : -1,
            updatedBy: current ? current.updatedBy : 'missing',
          });
        }
      }

      if (conflicts.length > 0) {
        this.logAudit(
          'member_approval',
          'APPLY_PROPOSAL_STALE_BLOCKED',
          `Blocked stale approval of ${proposalId}: ${conflicts
            .map((c) => `${c.recordId} expected v${c.expectedVersion}, found v${c.currentVersion}`)
            .join('; ')}. Zero records mutated.`,
          'BLOCKED'
        );
        blockedError = new DomainError(
          409,
          'STALE_RECORD_VERSION',
          `Approval blocked: underlying meal record changed after preview was generated (${conflicts
            .map((c) => `${c.recordId} is now v${c.currentVersion}, preview expected v${c.expectedVersion}`)
            .join('; ')}). Refresh preview before applying.`,
          { conflicts }
        );
        return;
      }

      // Safe to apply atomically inside BEGIN IMMEDIATE
      const primaryId = String(row.primary_meal_id);
      const dupId = String(row.duplicate_meal_id);
      const primary = mealById.get(primaryId)!;
      const dup = mealById.get(dupId)!;
      const merged = JSON.parse(String(row.proposed_merged_json)) as AiChangeProposal['proposedMerged'];

      const nextPrimaryVer = primary.recordVersion + 1;
      const nextDupVer = dup.recordVersion + 1;
      const now = new Date().toISOString();

      this.db
        .prepare(
          `UPDATE meal_logs
           SET title = ?, logged_at_iso = ?, calories = ?, carbs_g = ?, protein_g = ?, fat_g = ?, fiber_g = ?, notes = ?,
               record_version = ?, updated_at_iso = ?, updated_by = 'ai_mcp'
           WHERE id = ?`
        )
        .run(
          merged.title,
          merged.loggedAtIso,
          merged.calories,
          merged.carbsG,
          merged.proteinG,
          merged.fatG,
          merged.fiberG,
          merged.notes,
          nextPrimaryVer,
          now,
          primaryId
        );

      this.db
        .prepare(
          `UPDATE meal_logs
           SET status = 'merged', merged_into_id = ?, record_version = ?, updated_at_iso = ?, updated_by = 'ai_mcp'
           WHERE id = ?`
        )
        .run(primaryId, nextDupVer, now, dupId);

      const postApplyVersions: Record<string, number> = {
        [primaryId]: nextPrimaryVer,
        [dupId]: nextDupVer,
      };

      this.db
        .prepare(
          `UPDATE ai_proposals
           SET status = 'APPLIED',
               applied_at_iso = ?,
               post_apply_versions_json = ?,
               apply_count = apply_count + 1
           WHERE id = ?`
        )
        .run(now, JSON.stringify(postApplyVersions), proposalId);

      this.logAudit(
        'member_approval',
        'APPLY_PROPOSAL',
        `Applied merge ${proposalId} once (${primaryId}@v${nextPrimaryVer}, ${dupId}@v${nextDupVer} merged). Experiment Pair 3 and Weekly Summary recalculated.`,
        'OK'
      );
    });

    if (blockedError) {
      throw blockedError;
    }

    const snapshot = this.getSnapshot();
    const proposal = snapshot.aiReview.proposals.find((p) => p.id === proposalId)!;
    return { proposal, idempotentReplay, snapshot };
  }

  /**
   * Atomic Nutrition-Safe Logical Merge Undo with Version-Pinned Conflict Resolution:
   * Treats the two merged meal records as ONE logical merge transaction.
   * 1. Full Undo (no later edits): atomically restores both primary & split records.
   * 2. Note/Title-only edit after merge (merge-owned nutrition & timestamp fields untouched):
   *    in one SQLite transaction, reverses merge-owned nutrition + timestamp fields on the primary
   *    record AND reactivates the split record while preserving the later manual note/title edit.
   * 3. Conflicting nutrition/timestamp edit after merge (or edited split record):
   *    NEVER reactivates the split record while its nutrition is still included in the merged record.
   *    Persists a version-pinned conflictHash + reviewedVersions and returns HTTP 409 UNDO_CONFLICT.
   * 4. Conflict resolution ('keep_merged' | 'force_restore_pre_merge'):
   *    MUST supply the exact conflictHash and expectedVersions the member reviewed. Revalidates BOTH
   *    records inside the same SQLite BEGIN IMMEDIATE transaction; if anything changed since review,
   *    rejects with HTTP 409 STALE_UNDO_CONFLICT, leaves meal records & weekly totals untouched, and
   *    refreshes the stored conflict to show the latest edits. When confirmed against current versions,
   *    'force_restore_pre_merge' restores ONLY merge-owned nutrition/timing fields + split record while
   *    preserving unrelated manual title and note edits.
   */
  undoProposal(
    proposalId: string,
    opts?: {
      resolution?: 'keep_merged' | 'force_restore_pre_merge';
      conflictHash?: string;
      expectedVersions?: Record<string, number>;
    }
  ): {
    proposal: AiChangeProposal;
    undoOutcome: UndoOutcome;
    snapshot: WorkbenchSnapshot;
  } {
    const resolution = opts?.resolution;
    let blockedError: DomainError | null = null;

    const computeConflictHash = (
      reviewedVersions: Record<string, number>,
      conflicts: UndoConflictItem[],
      primaryTitle: string,
      primaryNotes: string
    ): string => {
      const payload = JSON.stringify({
        proposalId,
        reviewedVersions,
        primaryTitle,
        primaryNotes,
        conflicts: conflicts.map((c) => ({
          recordId: c.recordId,
          field: c.field,
          currentValue: c.currentValue,
          currentVersion: c.currentVersion,
        })),
      });
      return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
    };

    const undoOutcome = this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM ai_proposals WHERE id = ?')
        .get(proposalId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new DomainError(404, 'PROPOSAL_NOT_FOUND', `Proposal ${proposalId} not found.`);
      }
      if (row.status !== 'APPLIED' && row.status !== 'UNDO_CONFLICT') {
        throw new DomainError(
          409,
          'PROPOSAL_NOT_UNDOABLE',
          `Only APPLIED or UNDO_CONFLICT proposals can be undone/resolved (current status: ${String(row.status)}).`
        );
      }

      const beforePrimary = JSON.parse(String(row.before_primary_json)) as MealLog;
      const beforeDuplicate = JSON.parse(String(row.before_duplicate_json)) as MealLog;
      const appliedMerged = JSON.parse(String(row.proposed_merged_json)) as AiChangeProposal['proposedMerged'];
      const postApplyVersions = JSON.parse(String(row.post_apply_versions_json)) as Record<string, number>;
      const existingOutcome = row.undo_outcome_json
        ? (JSON.parse(String(row.undo_outcome_json)) as UndoOutcome)
        : null;

      const mealById = new Map(this.getMealLogs().map((m) => [m.id, m]));
      const currentPrimary = mealById.get(beforePrimary.id)!;
      const currentDuplicate = mealById.get(beforeDuplicate.id)!;
      const expectedPrimaryPost = postApplyVersions[beforePrimary.id];
      const expectedDupPost = postApplyVersions[beforeDuplicate.id];
      const liveVersions: Record<string, number> = {
        [beforePrimary.id]: currentPrimary.recordVersion,
        [beforeDuplicate.id]: currentDuplicate.recordVersion,
      };
      const now = new Date().toISOString();

      // Inspect merge-owned fields (nutrition & timing) vs non-conflicting metadata fields (notes, title)
      const mergeOwnedChecks: Array<{
        field: keyof Pick<MealLog, 'calories' | 'carbsG' | 'proteinG' | 'fatG' | 'fiberG' | 'loggedAtIso'>;
        label: string;
        unit: string;
      }> = [
        { field: 'calories', label: 'Calories', unit: ' kcal' },
        { field: 'carbsG', label: 'Carbohydrates', unit: 'g' },
        { field: 'proteinG', label: 'Protein', unit: 'g' },
        { field: 'fatG', label: 'Fat', unit: 'g' },
        { field: 'fiberG', label: 'Fiber', unit: 'g' },
        { field: 'loggedAtIso', label: 'Meal timestamp', unit: '' },
      ];

      const conflicts: UndoConflictItem[] = [];
      for (const chk of mergeOwnedChecks) {
        const postVal = appliedMerged[chk.field];
        const curVal = currentPrimary[chk.field];
        const preVal = beforePrimary[chk.field];
        if (curVal !== postVal) {
          conflicts.push({
            recordId: beforePrimary.id,
            recordTitle: currentPrimary.title,
            field: chk.label,
            postApplyValue: `${postVal}${chk.unit}`,
            currentValue: `${curVal}${chk.unit}`,
            wouldRestoreToValue: `${preVal}${chk.unit}`,
            expectedPostApplyVersion: expectedPrimaryPost,
            currentVersion: currentPrimary.recordVersion,
            reason: `Later manual edit changed ${chk.label} from ${postVal}${chk.unit} to ${curVal}${chk.unit}. Undo will not reactivate ${beforeDuplicate.id} while its nutrition is still folded into ${beforePrimary.id}.`,
          });
        }
      }

      if (currentDuplicate.recordVersion !== expectedDupPost || currentDuplicate.status !== 'merged') {
        conflicts.push({
          recordId: beforeDuplicate.id,
          recordTitle: currentDuplicate.title,
          field: 'Split record status/version',
          postApplyValue: `merged@v${expectedDupPost}`,
          currentValue: `${currentDuplicate.status}@v${currentDuplicate.recordVersion}`,
          wouldRestoreToValue: `active (${beforeDuplicate.calories} kcal)`,
          expectedPostApplyVersion: expectedDupPost,
          currentVersion: currentDuplicate.recordVersion,
          reason: `Split record ${beforeDuplicate.id} was modified after the merge (v${currentDuplicate.recordVersion} != post-apply v${expectedDupPost}).`,
        });
      }

      const liveConflictHash = computeConflictHash(
        liveVersions,
        conflicts,
        currentPrimary.title,
        currentPrimary.notes
      );

      // Revalidate version-pinned conflict resolution inside the SAME SQLite BEGIN IMMEDIATE transaction!
      if (resolution) {
        const suppliedHash = opts?.conflictHash;
        const suppliedVersions = opts?.expectedVersions;
        const versionMismatches: string[] = [];

        if (!suppliedVersions || !suppliedHash) {
          versionMismatches.push(
            'missing reviewed conflictHash or expectedVersions — review current conflict before confirming'
          );
        } else {
          for (const [recId, curVer] of Object.entries(liveVersions)) {
            if (suppliedVersions[recId] !== curVer) {
              versionMismatches.push(
                `${recId} changed from reviewed v${suppliedVersions[recId] ?? '?'} to current v${curVer}`
              );
            }
          }
          if (suppliedHash !== liveConflictHash || (existingOutcome?.conflictHash && suppliedHash !== existingOutcome.conflictHash)) {
            if (versionMismatches.length === 0) {
              versionMismatches.push(
                `conflict snapshot hash ${suppliedHash} does not match current conflict ${liveConflictHash}`
              );
            }
          }
        }

        if (versionMismatches.length > 0) {
          const refreshedOutcome: UndoOutcome = {
            executedAtIso: now,
            status: 'UNDO_BLOCKED_CONFLICT',
            conflictHash: liveConflictHash,
            reviewedVersions: liveVersions,
            restoredRecordIds: [],
            preservedEdits: [],
            skippedConflicts: conflicts,
            summaryMessage: `Stale Undo resolution blocked (${versionMismatches.join('; ')}). Current state: "${currentPrimary.title}" (${currentPrimary.calories} kcal, ${currentPrimary.carbsG}g carbs, v${currentPrimary.recordVersion}). Both records and weekly totals were left untouched — review the updated conflict before confirming.`,
          };

          this.db
            .prepare(
              `UPDATE ai_proposals
               SET status = 'UNDO_CONFLICT', undo_outcome_json = ?
               WHERE id = ?`
            )
            .run(JSON.stringify(refreshedOutcome), proposalId);

          this.logAudit(
            'member_undo',
            'UNDO_RESOLUTION_STALE_BLOCKED',
            refreshedOutcome.summaryMessage,
            'BLOCKED'
          );

          blockedError = new DomainError(
            409,
            'STALE_UNDO_CONFLICT',
            refreshedOutcome.summaryMessage,
            { undoOutcome: refreshedOutcome }
          );
          return refreshedOutcome;
        }
      }

      // Member explicitly chose to keep the consistent merged record & manual nutrition edit (validated against current versions)
      if (resolution === 'keep_merged') {
        const outcome: UndoOutcome = {
          executedAtIso: now,
          status: 'CONFLICT_RESOLVED_KEEP_MERGED',
          conflictHash: null,
          reviewedVersions: liveVersions,
          restoredRecordIds: [],
          preservedEdits: [],
          skippedConflicts: [],
          summaryMessage: `Resolved Undo conflict by keeping ${beforePrimary.id} merged (v${currentPrimary.recordVersion}, "${currentPrimary.title}", ${currentPrimary.calories} kcal, ${currentPrimary.carbsG}g carbs) and leaving ${beforeDuplicate.id} merged so weekly totals stay consistent.`,
        };
        this.db
          .prepare(
            `UPDATE ai_proposals
             SET status = 'APPLIED', undo_outcome_json = ?
             WHERE id = ?`
          )
          .run(JSON.stringify(outcome), proposalId);
        this.logAudit('member_undo', 'UNDO_CONFLICT_KEEP_MERGED', outcome.summaryMessage, 'OK');
        return outcome;
      }

      // If conflicting nutrition/timing edits exist and member hasn't explicitly confirmed force_restore_pre_merge -> BLOCK atomically (0 mutations!)
      if (conflicts.length > 0 && resolution !== 'force_restore_pre_merge') {
        const outcome: UndoOutcome = {
          executedAtIso: now,
          status: 'UNDO_BLOCKED_CONFLICT',
          conflictHash: liveConflictHash,
          reviewedVersions: liveVersions,
          restoredRecordIds: [],
          preservedEdits: [],
          skippedConflicts: conflicts,
          summaryMessage: `Undo blocked to protect nutrition consistency: ${conflicts
            .map((c) => `${c.field} changed (${c.postApplyValue} -> ${c.currentValue})`)
            .join('; ')}. Kept ${beforeDuplicate.id} merged and mutated zero records. Choose whether to keep the merged edit or discard it and restore both split logs.`,
        };

        this.db
          .prepare(
            `UPDATE ai_proposals
             SET status = 'UNDO_CONFLICT', undo_outcome_json = ?
             WHERE id = ?`
          )
          .run(JSON.stringify(outcome), proposalId);

        this.logAudit('member_undo', 'UNDO_BLOCKED_CONFLICT', outcome.summaryMessage, 'BLOCKED');

        blockedError = new DomainError(409, 'UNDO_CONFLICT', outcome.summaryMessage, {
          undoOutcome: outcome,
        });
        return outcome;
      }

      // Safe atomic unmerge: reverse ONLY merge-owned nutrition & timestamp fields on primary AND reactivate split record.
      // Preserve unrelated manual edits to BOTH title and notes (even on force_restore_pre_merge!).
      const preservedEdits: PreservedManualEdit[] = [];
      let nextNotes = beforePrimary.notes;
      let nextTitle = beforePrimary.title;

      if (currentPrimary.notes !== appliedMerged.notes) {
        nextNotes = currentPrimary.notes;
        preservedEdits.push({
          recordId: beforePrimary.id,
          field: 'notes',
          preservedValue: currentPrimary.notes,
        });
      }
      if (currentPrimary.title !== appliedMerged.title) {
        nextTitle = currentPrimary.title;
        preservedEdits.push({
          recordId: beforePrimary.id,
          field: 'title',
          preservedValue: currentPrimary.title,
        });
      }

      const nextTemplateId = isExplicitOffProtocolFoodTitle(nextTitle)
        ? 'tmpl_off_protocol'
        : currentPrimary.mealTemplateId ?? beforePrimary.mealTemplateId;

      this.db
        .prepare(
          `UPDATE meal_logs
           SET title = ?, meal_template_id = ?, logged_at_iso = ?, calories = ?, carbs_g = ?, protein_g = ?, fat_g = ?, fiber_g = ?, notes = ?,
               status = 'active', merged_into_id = NULL, record_version = ?, updated_at_iso = ?, updated_by = 'member'
           WHERE id = ?`
        )
        .run(
          nextTitle,
          nextTemplateId,
          beforePrimary.loggedAtIso,
          beforePrimary.calories,
          beforePrimary.carbsG,
          beforePrimary.proteinG,
          beforePrimary.fatG,
          beforePrimary.fiberG,
          nextNotes,
          currentPrimary.recordVersion + 1,
          now,
          beforePrimary.id
        );

      this.db
        .prepare(
          `UPDATE meal_logs
           SET title = ?, meal_template_id = ?, logged_at_iso = ?, calories = ?, carbs_g = ?, protein_g = ?, fat_g = ?, fiber_g = ?, notes = ?,
               status = 'active', merged_into_id = NULL, record_version = ?, updated_at_iso = ?, updated_by = 'member'
           WHERE id = ?`
        )
        .run(
          beforeDuplicate.title,
          beforeDuplicate.mealTemplateId,
          beforeDuplicate.loggedAtIso,
          beforeDuplicate.calories,
          beforeDuplicate.carbsG,
          beforeDuplicate.proteinG,
          beforeDuplicate.fatG,
          beforeDuplicate.fiberG,
          beforeDuplicate.notes,
          currentDuplicate.recordVersion + 1,
          now,
          beforeDuplicate.id
        );

      const status: UndoOutcome['status'] =
        preservedEdits.length > 0 ? 'UNDO_PRESERVED_LATER_EDIT' : 'FULL_UNDO';

      const summaryMessage =
        resolution === 'force_restore_pre_merge'
          ? `Conflict resolved: atomically restored pre-merge nutrition & timestamps on ${beforePrimary.id} (${beforePrimary.calories} kcal, ${beforePrimary.carbsG}g carbs) and reactivated ${beforeDuplicate.id} (${beforeDuplicate.calories} kcal, ${beforeDuplicate.carbsG}g carbs)${
              preservedEdits.length > 0
                ? ` while preserving unrelated ${preservedEdits.map((e) => e.field).join(' & ')} edit`
                : ''
            }. Experiment Pair 3 and Weekly Summary recalculated.`
          : preservedEdits.length > 0
            ? `Atomic undo completed: reversed merge-owned nutrition & timestamp fields on ${beforePrimary.id} (${beforePrimary.calories} kcal, ${beforePrimary.carbsG}g carbs) and restored ${beforeDuplicate.id} (${beforeDuplicate.calories} kcal, ${beforeDuplicate.carbsG}g carbs) while preserving your later manual edit to ${preservedEdits.map((e) => e.field).join(' & ')}. Weekly nutrition totals remain consistent.`
            : `Full undo completed: atomically restored ${beforePrimary.id} and ${beforeDuplicate.id} to their exact pre-merge state.`;

      const outcome: UndoOutcome = {
        executedAtIso: now,
        status,
        conflictHash: null,
        reviewedVersions: liveVersions,
        restoredRecordIds: [beforePrimary.id, beforeDuplicate.id],
        preservedEdits,
        skippedConflicts: [],
        summaryMessage,
      };

      this.db
        .prepare(
          `UPDATE ai_proposals
           SET status = 'UNDONE', undo_outcome_json = ?
           WHERE id = ?`
        )
        .run(JSON.stringify(outcome), proposalId);

      this.logAudit('member_undo', status, summaryMessage, 'OK');
      return outcome;
    });

    if (blockedError) {
      throw blockedError;
    }

    const snapshot = this.getSnapshot();
    const proposal = snapshot.aiReview.proposals.find((p) => p.id === proposalId)!;
    return { proposal, undoOutcome, snapshot };
  }
}
