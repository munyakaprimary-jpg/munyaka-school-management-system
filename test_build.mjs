import { execSync } from 'child_process';
try {
  const output = execSync('npx tsc --noEmit && npm run build', { encoding: 'utf8' });
  console.log('SUCCESS:', output);
} catch (e: any) {
  console.error('ERROR:', e.stdout || e.message);
  process.exit(1);
}
