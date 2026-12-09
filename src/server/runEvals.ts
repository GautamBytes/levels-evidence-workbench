import { runLabEvalSuite } from './labEvals.js';

const report = runLabEvalSuite();
console.log(`Lab Reconciliation Eval Suite: ${report.passed}/${report.total} passed`);
for (const [cat, stats] of Object.entries(report.byCategory)) {
  console.log(`  [${cat}] ${stats.passed}/${stats.total}`);
}
for (const c of report.cases) {
  const icon = c.passed ? 'PASS' : 'FAIL';
  console.log(`  ${icon} ${c.id}: ${c.name} (actual=${c.actual})`);
}

if (report.failed > 0) {
  process.exit(1);
}
