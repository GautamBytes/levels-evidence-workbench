import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express, { type NextFunction, type Request, type Response } from 'express';
import { DomainError, WorkbenchStore } from './db.js';
import { getFixturesPdfDir, SYNTHETIC_PDF_FIXTURES } from './generateFixtures.js';

const execFileAsync = promisify(execFile);

function getProjectRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  const rootA = path.resolve(path.dirname(thisFile), '../..');
  const rootB = path.resolve(path.dirname(thisFile), '../../..');
  return fs.existsSync(path.join(rootA, 'package.json')) ? rootA : rootB;
}

export function createApp(store: WorkbenchStore): express.Express {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/healthz', (_req, res) => {
    res.json({
      ok: true,
      mode: 'independent-local-prototype',
      dbPath: store.dbPath,
    });
  });

  app.get('/api/snapshot', (_req, res) => {
    res.json(store.getSnapshot());
  });

  app.post('/api/reset', (_req, res) => {
    const snapshot = store.resetDemo();
    res.json(snapshot);
  });

  // --- Screen 1: Personal Experiment Review ---

  app.post('/api/experiment/simulate-apple-health-delay', (_req, res) => {
    const experiment = store.simulateDelayedAppleHealthRepeat();
    res.json({ experiment, snapshot: store.getSnapshot() });
  });

  app.post('/api/experiment/deliver-backfill', (_req, res) => {
    const experiment = store.deliverAppleHealthBackfill();
    res.json({ experiment, snapshot: store.getSnapshot() });
  });

  app.post('/api/experiment/simulate-start-boundary-gap', (_req, res) => {
    const experiment = store.simulateStartBoundaryGap();
    res.json({ experiment, snapshot: store.getSnapshot() });
  });

  // --- Screen 2: Lab Result Reconciliation ---

  app.get('/api/labs/fixtures/:fixtureId/download', (req, res, next) => {
    try {
      const spec = SYNTHETIC_PDF_FIXTURES.find((f) => f.id === req.params.fixtureId);
      if (!spec) {
        throw new DomainError(404, 'FIXTURE_NOT_FOUND', 'Fixture PDF not found.');
      }
      const filePath = path.join(getFixturesPdfDir(), spec.filename);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${spec.filename}"`);
      res.sendFile(filePath);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/labs/upload-fixture', (req, res, next) => {
    try {
      const fixtureId = String(req.body?.fixtureId ?? '');
      const result = store.ingestFixturePdfById(fixtureId);
      res.status(201).json({ ...result, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/labs/upload-pdf', (req, res, next) => {
    try {
      const filename = String(req.body?.filename ?? 'uploaded-lab.pdf');
      const contentBase64 = String(req.body?.contentBase64 ?? '');
      if (!contentBase64) {
        throw new DomainError(400, 'EMPTY_UPLOAD', 'Missing base64 PDF payload.');
      }
      const pdfBuffer = Buffer.from(contentBase64, 'base64');
      const result = store.ingestLabPdfBuffer(filename, pdfBuffer, 'member_file_upload');
      res.status(201).json({ ...result, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/labs/ambiguous/:id/resolve', (req, res, next) => {
    try {
      const resolution = req.body?.resolution as
        | 'SEPARATE_DRAW'
        | 'DUPLICATE'
        | 'PROMOTE_AMENDMENT'
        | 'EXCLUDE';
      if (
        !['SEPARATE_DRAW', 'DUPLICATE', 'PROMOTE_AMENDMENT', 'EXCLUDE'].includes(resolution)
      ) {
        throw new DomainError(
          400,
          'INVALID_RESOLUTION',
          'Resolution must be SEPARATE_DRAW, DUPLICATE, PROMOTE_AMENDMENT, or EXCLUDE.'
        );
      }
      const labs = store.resolveAmbiguousMatch(req.params.id, resolution);
      res.json({ labs, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/labs/clinician-summary/publish', (_req, res, next) => {
    try {
      const clinicianSummary = store.attemptPublishClinicianSummary();
      res.json({ clinicianSummary, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/labs/clinician-summary/re-review', (_req, res, next) => {
    try {
      const clinicianSummary = store.reReviewClinicianSummary();
      res.json({ clinicianSummary, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  // --- Screen 3: AI Log Change Review & Local MCP ---

  app.patch('/api/meals/:id', (req, res, next) => {
    try {
      const patch = req.body ?? {};
      const result = store.updateMealLog(req.params.id, {
        title: typeof patch.title === 'string' ? patch.title : undefined,
        mealTemplateId:
          patch.mealTemplateId === null || typeof patch.mealTemplateId === 'string'
            ? patch.mealTemplateId
            : undefined,
        loggedAtIso: typeof patch.loggedAtIso === 'string' ? patch.loggedAtIso : undefined,
        calories: typeof patch.calories === 'number' ? patch.calories : undefined,
        carbsG: typeof patch.carbsG === 'number' ? patch.carbsG : undefined,
        proteinG: typeof patch.proteinG === 'number' ? patch.proteinG : undefined,
        fatG: typeof patch.fatG === 'number' ? patch.fatG : undefined,
        fiberG: typeof patch.fiberG === 'number' ? patch.fiberG : undefined,
        notes: typeof patch.notes === 'string' ? patch.notes : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Invokes the real independent local MCP client script as a separate process over stdio!
  app.post('/api/ai/run-mcp-client-propose', async (_req, res, next) => {
    try {
      const projectRoot = getProjectRoot();
      const scriptPath = path.join(projectRoot, 'scripts', 'mcp-client-propose.mjs');
      const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
        cwd: projectRoot,
        env: {
          ...process.env,
          LEVELS_WORKBENCH_DB: store.dbPath,
        },
        timeout: 15000,
      });
      const mcpOutput = JSON.parse(stdout.trim());
      res.status(201).json({
        mcpOutput,
        snapshot: store.getSnapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/proposals/:id/refresh', (req, res, next) => {
    try {
      const proposal = store.refreshProposal(req.params.id);
      res.json({ proposal, snapshot: store.getSnapshot() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/proposals/:id/apply', (req, res, next) => {
    try {
      const proposalHash = String(req.body?.proposalHash ?? '');
      const idempotencyKey = String(req.body?.idempotencyKey ?? '');
      const result = store.applyProposal(req.params.id, {
        proposalHash,
        idempotencyKey,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/proposals/:id/undo', (req, res, next) => {
    try {
      const rawRes = req.body?.resolution;
      const resolution =
        rawRes === 'keep_merged' || rawRes === 'force_restore_pre_merge'
          ? rawRes
          : undefined;
      const conflictHash =
        typeof req.body?.conflictHash === 'string' ? req.body.conflictHash : undefined;
      const expectedVersions =
        req.body?.expectedVersions && typeof req.body.expectedVersions === 'object'
          ? (req.body.expectedVersions as Record<string, number>)
          : undefined;
      const result = store.undoProposal(
        req.params.id,
        resolution
          ? { resolution, conflictHash, expectedVersions }
          : undefined
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Lightweight HTTP JSON-RPC bridge for inspecting local MCP tools over HTTP if desired
  app.post('/mcp', (req, res, next) => {
    try {
      const { id = null, method, params = {} } = req.body ?? {};
      if (method === 'tools/list') {
        res.json({
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              { name: 'list_member_logs', description: 'List synthetic member meal logs with record versions.' },
              { name: 'get_experiment_impact_preview', description: 'Preview Experiment Pair & Weekly Summary impact.' },
              { name: 'propose_merge_meal_logs', description: 'Submit version-pinned merge proposal for member review.' },
            ],
          },
        });
        return;
      }
      if (method === 'tools/call') {
        const name = String(params.name ?? '');
        const args = (params.arguments ?? {}) as Record<string, string>;
        if (name === 'list_member_logs') {
          res.json({ jsonrpc: '2.0', id, result: { mealLogs: store.getMealLogs() } });
          return;
        }
        if (name === 'get_experiment_impact_preview') {
          const preview = store.computeMergeImpactPreview(
            args.primaryMealId,
            args.duplicateMealId,
            args.proposedLoggedAtIso ?? '2026-08-21T12:15:00Z',
            args.proposedTitle
          );
          res.json({ jsonrpc: '2.0', id, result: preview });
          return;
        }
        if (name === 'propose_merge_meal_logs') {
          const proposal = store.createMergeProposal({
            clientName: args.clientName ?? 'local-http-mcp-client',
            primaryMealId: args.primaryMealId,
            duplicateMealId: args.duplicateMealId,
            rationale: args.rationale ?? 'Merge split lunch logs.',
            proposedLoggedAtIso: args.proposedLoggedAtIso,
            proposedTitle: args.proposedTitle,
          });
          res.json({ jsonrpc: '2.0', id, result: proposal });
          return;
        }
      }
      throw new DomainError(400, 'UNSUPPORTED_MCP_METHOD', `Unsupported MCP JSON-RPC method: ${String(method)}`);
    } catch (err) {
      next(err);
    }
  });

  // Serve built client in production mode
  const clientDist = path.join(getProjectRoot(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        details: err.details ?? null,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message,
    });
  });

  return app;
}
