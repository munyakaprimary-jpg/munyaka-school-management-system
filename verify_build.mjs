import { execSync } from 'child_process';
try {
  console.log("Running type check & build...");
  const tscOut = execSync('npx tsc --noEmit', { encoding: 'utf8' });
  console.log("TSC SUCCESS:", tscOut);
  const buildOut = execSync('npm run build', { encoding: 'utf8' });
  console.log("BUILD SUCCESS:", buildOut);
} catch (e: any) {
  console.error("BUILD/TSC ERROR:", e.stdout || e.message);
  process.exit(1);
}
