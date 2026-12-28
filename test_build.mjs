import { execSync } from 'child_process';
try {
  const output = execSync('npm run build', { encoding: 'utf8' });
  console.log("BUILD SUCCESS:", output);
} catch (e: any) {
  console.error("BUILD ERROR:", e.stdout || e.message);
  process.exit(1);
}
