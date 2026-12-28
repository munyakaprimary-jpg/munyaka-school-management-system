import { execSync } from 'child_process';
try {
  const output = execSync('npm run build', { encoding: 'utf8' });
  console.log('BUILD SUCCESS:', output);
} catch (error: any) {
  console.error('BUILD FAILED:', error.stdout || error.message);
  process.exit(1);
}
