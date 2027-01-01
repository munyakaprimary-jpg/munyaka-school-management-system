/**
 * Guardrail Verification Script (scripts/verify-guardrails.mjs)
 * 
 * Checks:
 * 1. Required storage keys exist in source code references:
 *    - school_attendance_v1
 *    - munyaka_attendance_records
 *    - munyaka_saved_exam_papers:tenant-001 (or dynamic tenant prefix helper pattern)
 *    - jamlyan_operator_profile
 * 2. Jamlyan analytics route exemption remains intact in AppUnlock / ProtectedRoute / App.tsx.
 * 
 * Exits with status 1 and prints missing contracts if any check fails.
 */

import fs from 'fs';
import path from 'path';

const REQUIRED_KEYS = [
  'school_attendance_v1',
  'munyaka_attendance_records',
  'munyaka_saved_exam_papers',
  'jamlyan_operator_profile'
];

function walkDir(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      if (file !== 'node_modules' && file !== '.git' && file !== 'dist' && file !== 'e2e-tests') {
        walkDir(filePath, fileList);
      }
    } else if (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.jsx')) {
      fileList.push(filePath);
    }
  }
  return fileList;
}

try {
  console.log('[Verify Guardrails] Scanning codebase for storage contracts and jamlyan-analytics exemption...');
  
  const srcFiles = walkDir(path.resolve('src'));
  const allSourceContent = srcFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');

  const missingKeys = REQUIRED_KEYS.filter(key => !allSourceContent.includes(key));
  if (missingKeys.length > 0) {
    console.error(`[Verify Guardrails FAILED] Missing required storage keys in source code: ${missingKeys.join(', ')}`);
    process.exit(1);
  }

  // Check jamlyan-analytics exemption / route protection logic exists
  const hasJamlyanAnalyticsRoute = allSourceContent.includes('jamlyan-analytics');
  if (!hasJamlyanAnalyticsRoute) {
    console.error('[Verify Guardrails FAILED] Required jamlyan-analytics route/exemption logic is missing from source.');
    process.exit(1);
  }

  console.log('[Verify Guardrails SUCCESS] All required storage keys and jamlyan-analytics references are intact.');
  process.exit(0);
} catch (err) {
  console.error('[Verify Guardrails ERROR]', err);
  process.exit(1);
}
