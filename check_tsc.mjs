import { execSync } from 'child_process';
try {
  const tsc = execSync('npx tsc --noEmit 2>&1', { encoding: 'utf8' });
  console.log("TSC:", tsc);
} catch (e: any) {
  console.log("TSC ERROR:", e.stdout || e.message);
}
