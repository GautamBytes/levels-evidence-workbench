import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WorkbenchStore } from './db.js';
import { createLevelsMcpServer } from './mcpServer.js';

async function main(): Promise<void> {
  const store = new WorkbenchStore(process.env.LEVELS_WORKBENCH_DB);
  const server = createLevelsMcpServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Local MCP stdio server error:', err);
  process.exit(1);
});
