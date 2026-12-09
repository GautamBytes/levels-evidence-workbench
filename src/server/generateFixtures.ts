import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSyntheticLabPdfBuffer, parseLabPdfBuffer } from './pdfEngine.js';

export interface SyntheticFixtureSpec {
  id: string;
  filename: string;
  label: string;
  description: string;
  title: string;
  lines: string[];
}

export const SYNTHETIC_PDF_FIXTURES: SyntheticFixtureSpec[] = [
  {
    id: 'pdf_original_mgdl',
    filename: '01-quest-metabolic-acc08412-mgdl.pdf',
    label: 'PDF 1: Original Lab Report (mg/dL)',
    description:
      'Quest synthetic draw ACC-2026-08412 (Aug 14) with Glucose 94 mg/dL, ApoB 108 mg/dL, HbA1c 5.5%, confirmed fasting.',
    title: 'SYNTHETIC LABORATORY REPORT — FINAL (PROTOTYPE FIXTURE)',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: FINAL REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-15T11:20:00Z',
      'Fasting Status: Confirmed (11 hours fasting)',
      '--------------------------------------------------------------------',
      'BIOMARKER RESULTS (Format: RESULT | Analyte | Value | Unit | Reference Range)',
      'RESULT | Fasting Glucose | 94 | mg/dL | Ref: 65-99 mg/dL',
      'RESULT | ApoB | 108 | mg/dL | Ref: <90 mg/dL',
      'RESULT | HbA1c | 5.5 | % | Ref: 4.8-5.6 %',
      '--------------------------------------------------------------------',
      'Signed: Dr. M. Alvarez, Synthetic Lab Director (Simulated)',
    ],
  },
  {
    id: 'pdf_duplicate_mmoll',
    filename: '02-portal-summary-acc08412-mmoll.pdf',
    label: 'PDF 2: Equivalent Portal Copy (mmol/L + g/L, Unknown Fasting)',
    description:
      'Same draw ACC-2026-08412 exported in SI units (Glucose 5.22 mmol/L, ApoB 1.08 g/L) with fasting status omitted.',
    title: 'SYNTHETIC PATIENT PORTAL EXPORT — SI UNITS (PROTOTYPE FIXTURE)',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Regional Health Portal Export (Synthetic Fixture)',
      'Report Type: PATIENT COPY',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-15T16:45:00Z',
      'Fasting Status: Unknown (not stated on portal export)',
      '--------------------------------------------------------------------',
      'BIOMARKER RESULTS (SI Units)',
      'RESULT | Glucose | 5.22 | mmol/L | Ref: 3.61-5.50 mmol/L',
      'RESULT | ApoB | 1.08 | g/L | Ref: <0.90 g/L',
      '--------------------------------------------------------------------',
      'Exported from synthetic clinic portal for member archive.',
    ],
  },
  {
    id: 'pdf_amended_mgdl',
    filename: '03-quest-amended-acc08412-mgdl.pdf',
    label: 'PDF 3: Authoritative Amended Report (Corrected Values)',
    description:
      'Later amendment for ACC-2026-08412 revising Glucose 94 -> 106 mg/dL and ApoB 108 -> 118 mg/dL after calibration correction.',
    title: 'SYNTHETIC LABORATORY REPORT — AUTHORITATIVE AMENDMENT',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: AMENDED REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Supersedes Accession: ACC-2026-08412',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-18T14:30:00Z',
      'Fasting Status: Confirmed (11 hours fasting)',
      'Amendment Reason: Serum analyzer calibration drift on batch B-44; re-assayed from retained aliquot.',
      '--------------------------------------------------------------------',
      'AMENDED BIOMARKER RESULTS (Supersedes prior 2026-08-15 release)',
      'RESULT | Fasting Glucose | 106 | mg/dL | Ref: 65-99 mg/dL',
      'RESULT | ApoB | 118 | mg/dL | Ref: <90 mg/dL',
      'RESULT | HbA1c | 5.5 | % | Ref: 4.8-5.6 %',
      '--------------------------------------------------------------------',
      'Signed: Dr. M. Alvarez, Synthetic Lab Director (Simulated Amendment)',
    ],
  },
  {
    id: 'pdf_ambiguous_no_acc',
    filename: '04-walkin-clinic-ambiguous-no-accession.pdf',
    label: 'PDF 4: Ambiguous Clinic Printout (No Accession, Unknown Fasting)',
    description:
      'Same-day clinic printout without accession/specimen ID (Glucose 101 mg/dL, unknown fasting) routed to manual review.',
    title: 'SYNTHETIC WALK-IN CLINIC PRINTOUT — NO ACCESSION ID',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Bay Walk-In Clinic (Synthetic Fixture)',
      'Report Type: CLINIC PRINTOUT',
      'Accession ID: None',
      'Specimen ID: None',
      'Collection Time: 2026-08-14T09:30:00Z',
      'Reported At: 2026-08-14T10:05:00Z',
      'Fasting Status: Unknown (not recorded at walk-in intake)',
      '--------------------------------------------------------------------',
      'BIOMARKER RESULTS',
      'RESULT | Glucose | 101 | mg/dL | Ref: 70-99 mg/dL',
      '--------------------------------------------------------------------',
      'Printed at point-of-care desk without reference lab accession.',
    ],
  },
  {
    id: 'pdf_older_amendment_aug17',
    filename: '05-quest-older-amendment-aug17-100mgdl.pdf',
    label: 'PDF 5: Late Older Amendment (Aug 17, 100 mg/dL)',
    description:
      'Earlier interim amendment for ACC-2026-08412 issued Aug 17 (Glucose 100 mg/dL) uploaded after Aug 18 (106 mg/dL). Must be preserved as superseded without replacing 106 mg/dL.',
    title: 'SYNTHETIC LABORATORY REPORT — INTERIM AMENDMENT (AUG 17)',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: AMENDED REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Supersedes Accession: ACC-2026-08412',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: 2026-08-17T10:00:00Z',
      'Fasting Status: Confirmed (11 hours fasting)',
      'Amendment Reason: Preliminary batch B-44 recalibration prior to final Aug 18 re-assay.',
      '--------------------------------------------------------------------',
      'AMENDED BIOMARKER RESULTS (Aug 17 Interim Release)',
      'RESULT | Fasting Glucose | 100 | mg/dL | Ref: 65-99 mg/dL',
      '--------------------------------------------------------------------',
      'Signed: Dr. M. Alvarez, Synthetic Lab Director (Simulated Interim Amendment)',
    ],
  },
  {
    id: 'pdf_undated_amendment_conflict',
    filename: '06-quest-undated-amendment-conflict.pdf',
    label: 'PDF 6: Undated Conflicting Amendment (Needs Review)',
    description:
      'Conflicting amendment for ACC-2026-08412 (Glucose 103 mg/dL) with missing Reported At timestamp and no revision number. Must route to Needs review.',
    title: 'SYNTHETIC LABORATORY REPORT — AMENDED (UNVERIFIED ISSUANCE TIME)',
    lines: [
      'Notice: Synthetic fixture for independent Levels-inspired prototype. Not a real medical record.',
      'Patient: Elena Park (Synthetic Member ID: member_elena_park)',
      'Laboratory: Quest Diagnostics (Synthetic Fixture)',
      'Report Type: AMENDED REPORT',
      'Accession ID: ACC-2026-08412',
      'Specimen ID: SPEC-99142-A',
      'Supersedes Accession: ACC-2026-08412',
      'Collection Time: 2026-08-14T08:10:00Z',
      'Reported At: Not Provided',
      'Fasting Status: Confirmed (11 hours fasting)',
      'Amendment Reason: Faxed amendment copy missing issuance timestamp.',
      '--------------------------------------------------------------------',
      'AMENDED BIOMARKER RESULTS',
      'RESULT | Fasting Glucose | 103 | mg/dL | Ref: 65-99 mg/dL',
      '--------------------------------------------------------------------',
      'Signed: Lab Archive Fax Copy (Missing Issuance Timestamp)',
    ],
  },
];

export function getFixturesPdfDir(): string {
  const thisFile = fileURLToPath(import.meta.url);
  // Works from both src/server/ and dist/server/server/
  const candidateA = path.resolve(path.dirname(thisFile), '../../fixtures/pdfs');
  const candidateB = path.resolve(path.dirname(thisFile), '../../../fixtures/pdfs');
  if (fs.existsSync(candidateA)) return candidateA;
  if (fs.existsSync(candidateB)) return candidateB;
  return candidateA;
}

export function ensureSyntheticPdfsExist(targetDir?: string): string[] {
  const dir = targetDir ?? getFixturesPdfDir();
  fs.mkdirSync(dir, { recursive: true });
  const written: string[] = [];

  for (const spec of SYNTHETIC_PDF_FIXTURES) {
    const filePath = path.join(dir, spec.filename);
    const buf = buildSyntheticLabPdfBuffer(spec.title, spec.lines);
    fs.writeFileSync(filePath, buf);
    // Verify round-trip parsing immediately
    const parsed = parseLabPdfBuffer(buf);
    if (parsed.biomarkers.length === 0) {
      throw new Error(`Fixture ${spec.filename} failed round-trip parse check.`);
    }
    written.push(filePath);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = ensureSyntheticPdfsExist();
  console.log(`Generated ${paths.length} synthetic lab PDFs:`);
  for (const p of paths) {
    console.log(`  - ${p}`);
  }
}
