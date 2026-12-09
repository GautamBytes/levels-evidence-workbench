import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-mcp-verify-'));
  const dbPath = path.join(tmpDir, 'verify-mcp.sqlite');

  try {
    const scriptPath = path.join(projectRoot, 'scripts', 'mcp-client-propose.mjs');
    const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
      cwd: projectRoot,
      env: { ...process.env, LEVELS_WORKBENCH_DB: dbPath },
      timeout: 20000,
    });
    const out = JSON.parse(stdout.trim());

    if (!Array.isArray(out.serverTools) || !out.serverTools.includes('propose_merge_meal_logs')) {
      throw new Error('MCP server did not expose propose_merge_meal_logs');
    }
    if (out.proposal?.status !== 'PENDING_REVIEW') {
      throw new Error(`Expected PENDING_REVIEW proposal, got ${out.proposal?.status}`);
    }
    if (out.impactPreview?.pairBeforePeakDeltaMgDl !== 31 || out.impactPreview?.pairAfterPeakDeltaMgDl !== 28) {
      throw new Error(
        `Unexpected Pair 3 recalculation preview: ${JSON.stringify(out.impactPreview)}`
      );
    }

    console.log('MCP stdio independent client verification PASSED:');
    console.log(`  Tools discovered: ${out.serverTools.join(', ')}`);
    console.log(`  Proposal ID: ${out.proposal.proposalId} (hash=${out.proposal.proposalHash})`);
    console.log(
      `  Pair 3 peak delta preview: +${out.impactPreview.pairBeforePeakDeltaMgDl} -> +${out.impactPreview.pairAfterPeakDeltaMgDl} mg/dL`
    );
    console.log(
      `  Weekly Summary meals preview: ${out.impactPreview.weeklyBeforeActiveMeals} -> ${out.impactPreview.weeklyAfterActiveMeals}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('MCP verification FAILED:', err);
  process.exit(1);
});
