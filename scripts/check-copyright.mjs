#!/usr/bin/env node
/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { checkCopyright } from './copyright-notice.mjs';

const { checked, problems } = checkCopyright({ root: process.argv[2] });
if (problems.length > 0) {
  console.error(`\n❌ Copyright compliance check FAILED\n\nFound ${problems.length} file(s) with a missing or wrong copyright notice:\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('\n💡 Run: npm run update-copyright\n');
  process.exitCode = 1;
} else {
  console.log(`✅ Copyright compliance check PASSED (${checked} files checked)`);
}
