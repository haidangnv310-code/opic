/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { runFullAcceptanceTestSuite } from './testSuite';

async function main() {
  const report = await runFullAcceptanceTestSuite();
  for (const r of report.results) {
    const icon = r.passed ? 'PASS' : 'FAIL';
    console.log(`[${icon}] [${r.category}] ${r.name} -> ${r.message}`);
  }
  console.log(`\nSummary: ${report.passedCount}/${report.total} passed, ${report.failedCount} failed.`);
  if (!report.allPassed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
