import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, '..', 'bin', 'cli.js');

function runCli(dir, input) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.AIPIXEL_ALLOW_PREVIEW;
    delete env.AIPIXEL_EXPORT_DIR;
    delete env.AIPIXEL_DIR;
    delete env.AIPIXEL_AUDIT;
    const child = spawn(
      process.execPath,
      [cliPath, '--dir', dir, '--no-audit'],
      { stdio: ['pipe', 'pipe', 'pipe'], env },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('CLI runs read -> apply -> export and keeps image data out of stdout', { timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aipixel-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const read = await runCli(dir, JSON.stringify({ action: 'read' }));
  assert.equal(read.code, 0);
  assert.equal(JSON.parse(read.stdout).revision, 0);

  const applied = await runCli(dir, JSON.stringify({
    action: 'apply',
    expectedRevision: 0,
    ops: [{ op: 'pixel', x: 2, y: 3, color: 4 }],
  }));
  assert.equal(applied.code, 0);
  assert.equal(JSON.parse(applied.stdout).revision, 1);

  const exported = await runCli(dir, JSON.stringify({ action: 'export' }));
  assert.equal(exported.code, 0);
  assert.match(JSON.parse(exported.stdout).exports.png, /\.png$/);
  assert.equal(/data:image/.test(exported.stdout), false);

  const conflict = await runCli(dir, JSON.stringify({
    action: 'apply',
    expectedRevision: 0,
    ops: [],
  }));
  assert.notEqual(conflict.code, 0);
  assert.match(conflict.stderr, /revision conflict/);

  const project = JSON.parse(readFileSync(JSON.parse(exported.stdout).exports.json, 'utf8'));
  const reset = await runCli(dir, JSON.stringify({ action: 'reset', expectedRevision: 1 }));
  assert.equal(reset.code, 0);
  assert.equal(JSON.parse(reset.stdout).revision, 2);
  const restored = await runCli(dir, JSON.stringify({
    action: 'restore',
    expectedRevision: 2,
    project,
    includePixels: true,
  }));
  assert.equal(restored.code, 0);
  const restoredState = JSON.parse(restored.stdout);
  assert.equal(restoredState.revision, 3);
  assert.equal(restoredState.rows[3][2], 4);
});
