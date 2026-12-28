import { execSync } from 'child_process';
try {
  console.log("Running tsc & build...");
  execSync('npx tsc --noEmit', { stdio: 'inherit' });
  execSync('npm run build', { stdio: 'inherit' });
  console.log("SUCCESS");
} catch (e: any) {
  process.exit(1);
}
