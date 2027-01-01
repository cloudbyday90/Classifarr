#!/usr/bin/env node
/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { updateCopyright } from './copyright-notice.mjs';

// Run once in January for COPYRIGHT.md, or when the check reports a file. Valid notices keep their years.
const { added, corrected, project } = updateCopyright({ root: process.argv[2] });
if (project) console.log('  ✓ COPYRIGHT.md');
for (const file of added) console.log(`  + ${file}`);
for (const file of corrected) console.log(`  ✓ ${file}`);
console.log(`\n✅ Added ${added.length} notice(s), corrected ${corrected.length}, COPYRIGHT.md ${project ? 'updated' : 'already current'}\n`);
