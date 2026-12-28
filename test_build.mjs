import { execSync } from 'child_process';
try {
  const output = execSync('npm run build', { encoding: 'utf8' });
  console.log(output);
} catch (e: any) {
  console.error(e.stdout || e.message);
  process.exit(1);
}
