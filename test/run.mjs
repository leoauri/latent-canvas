// The test suite: everything with a pass/fail result.
//
//   npm test              unit tests (test/*.test.mjs), then the browser test (test/alwayson.mjs)
//   npm test -- --fast    unit tests only: no build, no browser
//
// Stops at the first step that fails. Agent-driven scenarios and the stress test are in e2e/.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== '--fast');
if (unknown.length) {
  console.error(`unknown argument: ${unknown.join(' ')}\nusage: npm test [-- --fast]`);
  process.exit(2);
}

function step(name, cmd, ...cmdArgs) {
  console.log(`\n=== ${name}`);
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit' });
  if (r.error) console.error(r.error.message);
  if (r.status !== 0) {
    console.error(`\nFAILED: ${name}`);
    process.exit(r.status || 1);
  }
}

const unit = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`);
step('unit tests', process.execPath, '--test', ...unit);
if (!args.includes('--fast')) {
  step('build', 'npm', 'run', 'build');
  step('always-on peer (browser)', process.execPath, 'test/alwayson.mjs');
  step('playhead drag (browser)', process.execPath, 'test/playhead.mjs');
}
console.log('\nall passed');
