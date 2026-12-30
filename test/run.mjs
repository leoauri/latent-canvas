// The test suite: everything with a pass/fail result.
//
//   npm test              unit tests (test/*.test.mjs), then a build and the browser tests (test/modules.mjs,
//                         test/joycon.mjs, test/timeline.mjs, test/blocks.mjs, test/models.mjs, test/fulldim.mjs, test/canvas.mjs, test/bridge.mjs, test/transfer.mjs, test/alwayson.mjs; they run at the same time, each on a rig of its own)
//   npm test -- --fast    unit tests only: no build, no browser
//
// Stops at the first step that fails. Agent-driven scenarios and the stress test are in e2e/.
import { spawn, spawnSync } from 'node:child_process';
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

/** Runs scripts at the same time; each one's output is shown whole when it ends. */
async function together(scripts) {
  console.log(`\n=== in the browser: ${Object.keys(scripts).join(', ')}`);
  const failed = [];
  await Promise.all(
    Object.entries(scripts).map(
      ([name, script]) =>
        new Promise((resolve) => {
          const p = spawn(process.execPath, [script], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
          let out = '';
          for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d));
          p.on('error', (e) => (out += e.message));
          p.on('close', (code) => {
            console.log(`\n--- ${name}\n${out.trimEnd()}`);
            if (code !== 0) failed.push(name);
            resolve();
          });
        }),
    ),
  );
  if (!failed.length) return;
  console.error(`\nFAILED: ${failed.join(', ')}`);
  process.exit(1);
}

const unit = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`);
step('unit tests', process.execPath, '--test', ...unit);
if (!args.includes('--fast')) {
  step('build', 'npm', 'run', 'build');
  await together({ modules: 'test/modules.mjs', joycon: 'test/joycon.mjs', timeline: 'test/timeline.mjs', blocks: 'test/blocks.mjs', models: 'test/models.mjs', fulldim: 'test/fulldim.mjs', canvas: 'test/canvas.mjs', bridge: 'test/bridge.mjs', transfer: 'test/transfer.mjs', 'always-on peer': 'test/alwayson.mjs' });
}
console.log('\nall passed');
