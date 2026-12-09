import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { WorkbenchStore } from './db.js';

export function createLevelsMcpServer(store: WorkbenchStore): McpServer {
  const server = new McpServer({
    name: 'levels-evidence-workbench-local-mcp',
    version: '0.1.0',
  });

  server.tool(
    'list_member_logs',
    'List Elena Park meal logs with record versions, timestamps, and linked experiment pair metadata.',
    {
      status: z.enum(['all', 'active', 'merged']).optional(),
    },
    async ({ status }) => {
      const logs = store.getMealLogs().filter((m) => (!status || status === 'all' ? true : m.status === status));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                memberId: 'member_elena_park',
                count: logs.length,
                mealLogs: logs,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'get_experiment_impact_preview',
    'Preview exact before/after field diffs and downstream Experiment Pair + Weekly Summary recalculations for merging two meal logs.',
    {
      primaryMealId: z.string(),
      duplicateMealId: z.string(),
      proposedLoggedAtIso: z.string().optional(),
      proposedTitle: z.string().optional(),
    },
    async ({ primaryMealId, duplicateMealId, proposedLoggedAtIso, proposedTitle }) => {
      const preview = store.computeMergeImpactPreview(
        primaryMealId,
        duplicateMealId,
        proposedLoggedAtIso ?? '2026-08-21T12:15:00Z',
        proposedTitle
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(preview, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'propose_merge_meal_logs',
    'Submit a member-reviewable AI merge proposal for two synthetic meal logs. Never mutates meal logs directly; writes a version-pinned PENDING_REVIEW proposal.',
    {
      primaryMealId: z.string(),
      duplicateMealId: z.string(),
      rationale: z.string(),
      proposedLoggedAtIso: z.string().optional(),
      proposedTitle: z.string().optional(),
      clientName: z.string().optional(),
    },
    async ({
      primaryMealId,
      duplicateMealId,
      rationale,
      proposedLoggedAtIso,
      proposedTitle,
      clientName,
    }) => {
      const proposal = store.createMergeProposal({
        clientName: clientName ?? 'external-local-mcp-client',
        primaryMealId,
        duplicateMealId,
        rationale,
        proposedLoggedAtIso,
        proposedTitle,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                proposalId: proposal.id,
                status: proposal.status,
                proposalHash: proposal.proposalHash,
                idempotencyKey: proposal.idempotencyKey,
                expectedVersions: proposal.expectedVersions,
                impactPreview: proposal.impactPreview,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return server;
}
