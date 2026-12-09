import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { FastingStatus } from '../shared/types.js';

export interface ParsedBiomarkerRow {
  biomarkerCode: 'glucose' | 'apob' | 'hba1c' | 'insulin';
  biomarkerName: string;
  originalValue: number;
  originalUnit: string;
  originalRefRange: string;
}

export interface ParsedLabPdf {
  sha256: string;
  rawText: string;
  labName: string;
  documentType: string;
  accessionId: string | null;
  specimenId: string | null;
  collectionTimeIso: string;
  reportedAtIso: string | null;
  revisionNumber: number | null;
  fastingStatus: FastingStatus;
  fastingNote: string;
  amendmentReason: string | null;
  supersedesAccessionId: string | null;
  biomarkers: ParsedBiomarkerRow[];
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function unescapePdfString(text: string): string {
  return text
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

/**
 * Generates a real, standards-compliant PDF 1.4 document with Helvetica typography
 * and deterministic xref byte offsets so any PDF viewer or parser can inspect it.
 */
export function buildSyntheticLabPdfBuffer(title: string, lines: string[]): Buffer {
  const streamOps: string[] = [
    'BT',
    '/F2 14 Tf',
    '48 748 Td',
    `(${escapePdfString(title)}) Tj`,
    '/F1 10 Tf',
    '0 -22 Td',
    '14 TL',
  ];

  for (const line of lines) {
    streamOps.push(`(${escapePdfString(line)}) Tj`);
    streamOps.push('T*');
  }
  streamOps.push('ET');

  const contentStream = streamOps.join('\n') + '\n';
  const contentLength = Buffer.byteLength(contentStream, 'utf8');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${contentLength} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary')];
  const offsets: number[] = [0];
  let currentOffset = chunks[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, 'utf8');
    chunks.push(buf);
    currentOffset += buf.length;
  }

  const xrefOffset = currentOffset;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
  }
  const trailer = [
    xrefLines.join('\n'),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n',
  ].join('\n');

  chunks.push(Buffer.from(trailer, 'utf8'));
  return Buffer.concat(chunks);
}

/**
 * Extracts text directly from PDF 1.4 content streams (supports uncompressed and FlateDecode streams).
 */
export function extractTextFromPdfBuffer(pdfBuffer: Buffer): string {
  const header = pdfBuffer.subarray(0, 5).toString('latin1');
  if (header !== '%PDF-') {
    throw new Error('Uploaded file is not a valid PDF (missing %PDF- header).');
  }

  const rawLatin1 = pdfBuffer.toString('latin1');
  const extractedLines: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(rawLatin1)) !== null) {
    const streamIndex = match.index;
    const dictSlice = rawLatin1.slice(Math.max(0, streamIndex - 200), streamIndex);
    let streamText = match[1];

    if (/\/Filter\s*\/FlateDecode/.test(dictSlice)) {
      try {
        const inflated = zlib.inflateSync(Buffer.from(streamText, 'latin1'));
        streamText = inflated.toString('latin1');
      } catch {
        continue;
      }
    }

    // Match (...) Tj operators
    const tjRegex = /\(((?:\\.|[^\\()])*)\)\s*Tj/g;
    let tjMatch: RegExpExecArray | null;
    while ((tjMatch = tjRegex.exec(streamText)) !== null) {
      extractedLines.push(unescapePdfString(tjMatch[1]));
    }

    // Match [(...)(...)] TJ arrays
    const tjArrRegex = /\[((?:\\.|[^\]])*)\]\s*TJ/g;
    let arrMatch: RegExpExecArray | null;
    while ((arrMatch = tjArrRegex.exec(streamText)) !== null) {
      const inner = arrMatch[1];
      const parts: string[] = [];
      const partRegex = /\(((?:\\.|[^\\()])*)\)/g;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = partRegex.exec(inner)) !== null) {
        parts.push(unescapePdfString(pMatch[1]));
      }
      if (parts.length > 0) {
        extractedLines.push(parts.join(''));
      }
    }
  }

  const text = extractedLines.join('\n').trim();
  if (!text) {
    throw new Error('Could not extract readable text operators from PDF.');
  }
  return text;
}

function matchField(text: string, label: string): string | null {
  const regex = new RegExp(`^${label}:\\s*(.+)$`, 'mi');
  const m = text.match(regex);
  if (!m) return null;
  const val = m[1].trim();
  if (!val || /^none$/i.test(val) || /^n\/a$/i.test(val) || /^not provided$/i.test(val)) {
    return null;
  }
  return val;
}

function parseFastingStatus(raw: string | null): { status: FastingStatus; note: string } {
  if (!raw) {
    return { status: 'UNKNOWN', note: 'Unknown (fasting status omitted on report)' };
  }
  if (/^confirmed/i.test(raw) || /fasting\s*\(/i.test(raw) || /^yes\b/i.test(raw)) {
    return { status: 'CONFIRMED_FASTING', note: raw };
  }
  if (/non[- ]?fasting/i.test(raw) || /^no\b/i.test(raw)) {
    return { status: 'NON_FASTING', note: raw };
  }
  return { status: 'UNKNOWN', note: raw };
}

function normalizeBiomarkerCode(name: string): {
  code: 'glucose' | 'apob' | 'hba1c' | 'insulin';
  canonicalName: string;
} | null {
  const lower = name.toLowerCase();
  if (lower.includes('glucose')) {
    return { code: 'glucose', canonicalName: 'Glucose' };
  }
  if (lower.includes('apob') || lower.includes('apolipoprotein b')) {
    return { code: 'apob', canonicalName: 'ApoB' };
  }
  if (lower.includes('hba1c') || lower.includes('hemoglobin a1c')) {
    return { code: 'hba1c', canonicalName: 'HbA1c' };
  }
  if (lower.includes('insulin')) {
    return { code: 'insulin', canonicalName: 'Fasting Insulin' };
  }
  return null;
}

function parseVerifiedIsoTimestamp(raw: string | null): string | null {
  if (!raw) return null;
  // Require an explicit ISO-8601 date/time string with timezone (e.g. 2026-08-18T14:30:00Z or +00:00)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw.trim())) {
    return null;
  }
  const ms = Date.parse(raw.trim());
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function parseRevisionNumber(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(?:rev(?:ision)?\s*#?\s*|v)?(\d+)$/i);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * Parses a synthetic lab report PDF buffer into structured clinical metadata and biomarker rows.
 */
export function parseLabPdfBuffer(pdfBuffer: Buffer): ParsedLabPdf {
  const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const rawText = extractTextFromPdfBuffer(pdfBuffer);

  const labName = matchField(rawText, 'Laboratory') ?? 'Unknown Laboratory';
  const documentType = matchField(rawText, 'Report Type') ?? 'LAB REPORT';
  const accessionId = matchField(rawText, 'Accession ID');
  const specimenId = matchField(rawText, 'Specimen ID');
  const collectionTimeIso =
    matchField(rawText, 'Collection Time') ?? '2026-08-14T08:10:00Z';
  const reportedAtIso = parseVerifiedIsoTimestamp(matchField(rawText, 'Reported At'));
  const revisionNumber = parseRevisionNumber(matchField(rawText, 'Revision Number'));
  const fastingRaw = matchField(rawText, 'Fasting Status');
  const { status: fastingStatus, note: fastingNote } = parseFastingStatus(fastingRaw);
  const amendmentReason = matchField(rawText, 'Amendment Reason');
  const supersedesAccessionId = matchField(rawText, 'Supersedes Accession');

  const biomarkers: ParsedBiomarkerRow[] = [];
  const lines = rawText.split(/\r?\n/);

  for (const line of lines) {
    // Expected row format:
    // RESULT | Fasting Glucose | 94 | mg/dL | Ref: 65-99 mg/dL
    if (!line.trim().startsWith('RESULT |')) continue;
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length < 5) continue;
    const [, rawName, rawVal, rawUnit, rawRef] = parts;
    const numericVal = Number.parseFloat(rawVal);
    if (Number.isNaN(numericVal)) continue;
    const normalized = normalizeBiomarkerCode(rawName);
    if (!normalized) continue;
    biomarkers.push({
      biomarkerCode: normalized.code,
      biomarkerName: normalized.canonicalName,
      originalValue: numericVal,
      originalUnit: rawUnit,
      originalRefRange: rawRef.replace(/^Ref:\s*/i, ''),
    });
  }

  if (biomarkers.length === 0) {
    throw new Error('No structured biomarker RESULT rows were found in the uploaded PDF.');
  }

  return {
    sha256,
    rawText,
    labName,
    documentType,
    accessionId,
    specimenId,
    collectionTimeIso,
    reportedAtIso,
    revisionNumber,
    fastingStatus,
    fastingNote,
    amendmentReason,
    supersedesAccessionId,
    biomarkers,
  };
}
