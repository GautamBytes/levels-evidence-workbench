import type {
  AiChangeProposal,
  ClinicianSummary,
  ExperimentAnalysis,
  LabDocumentRecord,
  LabReconciliationState,
  MealLog,
  UndoOutcome,
  WorkbenchSnapshot,
} from '../shared/types.js';

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown> | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> | null = null
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(data.error ?? 'REQUEST_FAILED'),
      String(data.message ?? `Request failed (${res.status})`),
      (data.details as Record<string, unknown> | null) ?? null
    );
  }
  return data as T;
}

export const api = {
  getSnapshot(): Promise<WorkbenchSnapshot> {
    return requestJson<WorkbenchSnapshot>('/api/snapshot');
  },

  resetDemo(): Promise<WorkbenchSnapshot> {
    return requestJson<WorkbenchSnapshot>('/api/reset', { method: 'POST' });
  },

  simulateAppleHealthDelay(): Promise<{
    experiment: ExperimentAnalysis;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/experiment/simulate-apple-health-delay', {
      method: 'POST',
    });
  },

  deliverAppleHealthBackfill(): Promise<{
    experiment: ExperimentAnalysis;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/experiment/deliver-backfill', {
      method: 'POST',
    });
  },

  simulateStartBoundaryGap(): Promise<{
    experiment: ExperimentAnalysis;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/experiment/simulate-start-boundary-gap', {
      method: 'POST',
    });
  },

  uploadFixturePdf(fixtureId: string): Promise<{
    document: LabDocumentRecord;
    labs: LabReconciliationState;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/labs/upload-fixture', {
      method: 'POST',
      body: JSON.stringify({ fixtureId }),
    });
  },

  uploadPdfBase64(filename: string, contentBase64: string): Promise<{
    document: LabDocumentRecord;
    labs: LabReconciliationState;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/labs/upload-pdf', {
      method: 'POST',
      body: JSON.stringify({ filename, contentBase64 }),
    });
  },

  resolveAmbiguousLab(
    id: string,
    resolution: 'SEPARATE_DRAW' | 'DUPLICATE' | 'PROMOTE_AMENDMENT' | 'EXCLUDE'
  ): Promise<{ labs: LabReconciliationState; snapshot: WorkbenchSnapshot }> {
    return requestJson(`/api/labs/ambiguous/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolution }),
    });
  },

  publishClinicianSummary(): Promise<{
    clinicianSummary: ClinicianSummary;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/labs/clinician-summary/publish', { method: 'POST' });
  },

  reReviewClinicianSummary(): Promise<{
    clinicianSummary: ClinicianSummary;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/labs/clinician-summary/re-review', { method: 'POST' });
  },

  updateMealLog(
    mealId: string,
    patch: Partial<
      Pick<MealLog, 'title' | 'mealTemplateId' | 'loggedAtIso' | 'calories' | 'carbsG' | 'notes'>
    >
  ): Promise<{ meal: MealLog; snapshot: WorkbenchSnapshot }> {
    return requestJson(`/api/meals/${encodeURIComponent(mealId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  runMcpClientPropose(): Promise<{
    mcpOutput: Record<string, unknown>;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson('/api/ai/run-mcp-client-propose', { method: 'POST' });
  },

  refreshProposal(proposalId: string): Promise<{
    proposal: AiChangeProposal;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson(`/api/ai/proposals/${encodeURIComponent(proposalId)}/refresh`, {
      method: 'POST',
    });
  },

  applyProposal(
    proposalId: string,
    proposalHash: string,
    idempotencyKey: string
  ): Promise<{
    proposal: AiChangeProposal;
    idempotentReplay: boolean;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson(`/api/ai/proposals/${encodeURIComponent(proposalId)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ proposalHash, idempotencyKey }),
    });
  },

  undoProposal(
    proposalId: string,
    opts?: {
      resolution?: 'keep_merged' | 'force_restore_pre_merge';
      conflictHash?: string | null;
      expectedVersions?: Record<string, number> | null;
    }
  ): Promise<{
    proposal: AiChangeProposal;
    undoOutcome: UndoOutcome;
    snapshot: WorkbenchSnapshot;
  }> {
    return requestJson(`/api/ai/proposals/${encodeURIComponent(proposalId)}/undo`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    });
  },
};
