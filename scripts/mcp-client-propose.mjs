import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function resolveServerCommand() {
  const builtServer = path.join(projectRoot, 'dist', 'server', 'server', 'mcpStdio.js');
  if (fs.existsSync(builtServer)) {
    return { command: process.execPath, args: [builtServer] };
  }
  const tsxBin = path.join(projectRoot, 'node_modules', '.bin', 'tsx');
  return {
    command: tsxBin,
    args: [path.join(projectRoot, 'src', 'server', 'mcpStdio.ts')],
  };
}

async function main() {
  const { command, args } = resolveServerCommand();
  const env = { ...process.env };
  if (process.env.LEVELS_WORKBENCH_DB) {
    env.LEVELS_WORKBENCH_DB = process.env.LEVELS_WORKBENCH_DB;
  }

  const transport = new StdioClientTransport({
    command,
    args,
    cwd: projectRoot,
    env,
  });

  const client = new Client(
    { name: 'independent-local-mcp-client', version: '0.1.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    const toolsResp = await client.listTools();
    const listResp = await client.callTool({
      name: 'list_member_logs',
      arguments: { status: 'active' },
    });
    const logsData = JSON.parse(listResp.content[0].text);

    const previewResp = await client.callTool({
      name: 'get_experiment_impact_preview',
      arguments: {
        primaryMealId: 'meal_aug21_a',
        duplicateMealId: 'meal_aug21_b',
        proposedLoggedAtIso: '2026-08-21T12:15:00Z',
        proposedTitle: 'Turkey Avocado Grain Bowl (consolidated lunch)',
      },
    });
    const previewData = JSON.parse(previewResp.content[0].text);

    const proposeResp = await client.callTool({
      name: 'propose_merge_meal_logs',
      arguments: {
        clientName: 'independent-local-mcp-client (stdio)',
        primaryMealId: 'meal_aug21_a',
        duplicateMealId: 'meal_aug21_b',
        proposedLoggedAtIso: '2026-08-21T12:15:00Z',
        proposedTitle: 'Turkey Avocado Grain Bowl (consolidated lunch)',
        rationale:
          'Independent MCP stdio client detected two Aug 21 lunch entries 14 minutes apart linked to Experiment Pair 3. Proposed merge awaits member approval.',
      },
    });
    const proposalData = JSON.parse(proposeResp.content[0].text);

    console.log(
      JSON.stringify(
        {
          transport: 'stdio',
          serverTools: toolsResp.tools.map((t) => t.name),
          activeMealLogCount: logsData.count,
          impactPreview: previewData.impactPreview,
          proposal: proposalData,
        },
        null,
        2
      )
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
