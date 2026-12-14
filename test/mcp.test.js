import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, '..', 'bin', 'mcp.js');

function startServer(t, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'aipixel-mcp-'));
  const env = { ...process.env };
  delete env.AIPIXEL_ALLOW_PREVIEW;
  delete env.AIPIXEL_EXPORT_DIR;
  delete env.AIPIXEL_DIR;
  delete env.AIPIXEL_AUDIT;
  const child = spawn(
    process.execPath,
    [serverPath, '--dir', dir, '--no-audit', ...extraArgs],
    { stdio: ['pipe', 'pipe', 'pipe'], env },
  );
  child.stderr.resume();
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  let nextId = 1;
  async function request(method, params) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error('MCP server closed stdout before answering');
      const message = JSON.parse(value);
      if (message.id === id) return message;
    }
  }
  function notify(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
  return { child, request, notify };
}

const INIT_PARAMS = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'aipixel-test', version: '0.1.0' },
};

test('blind-mode MCP server returns tools and text-only drawing results', { timeout: 15000 }, async (t) => {
  const { child, request, notify } = startServer(t);

  const init = await request('initialize', INIT_PARAMS);
  assert.equal(init.result.serverInfo.name, 'aipixel-test');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.ok(init.result.capabilities.tools);
  await notify('notifications/initialized', {});

  const list = await request('tools/list', {});
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['pixel_studio']);

  const readResponse = await request('tools/call', {
    name: 'pixel_studio',
    arguments: { action: 'read' },
  });
  assert.ok(readResponse.result.content.every((part) => part.type === 'text'));
  const read = JSON.parse(readResponse.result.content[0].text);
  assert.equal(read.ok, true);
  assert.equal(read.revision, 0);
  assert.equal(read.width, 64);
  assert.equal(read.palette.length, 17);

  const applyResponse = await request('tools/call', {
    name: 'pixel_studio',
    arguments: {
      action: 'apply',
      expectedRevision: 0,
      ops: [{ op: 'pixel', x: 1, y: 1, color: 4 }],
    },
  });
  const applied = JSON.parse(applyResponse.result.content[0].text);
  assert.equal(applied.revision, 1);
  assert.ok(applyResponse.result.content.every((part) => part.type === 'text'));

  const exportResponse = await request('tools/call', {
    name: 'pixel_studio',
    arguments: { action: 'export' },
  });
  assert.ok(exportResponse.result.content.every((part) => part.type === 'text'));
  const exported = JSON.parse(exportResponse.result.content[0].text);
  assert.equal(existsSync(exported.exports.png), true);
  assert.equal(existsSync(exported.exports.json), true);
  assert.equal(existsSync(exported.exports.preview), true);

  const conflictResponse = await request('tools/call', {
    name: 'pixel_studio',
    arguments: { action: 'apply', expectedRevision: 0, ops: [] },
  });
  assert.equal(conflictResponse.result.isError, true);
  const conflict = JSON.parse(conflictResponse.result.content[0].text);
  assert.match(conflict.error, /revision conflict/);

  child.stdin.end();
});

test('pixel_preview is disabled in blind mode and works with --allow-preview', { timeout: 15000 }, async (t) => {
  const blind = startServer(t);
  await blind.request('initialize', INIT_PARAMS);
  const hidden = await blind.request('tools/call', {
    name: 'pixel_preview',
    arguments: { scale: 2 },
  });
  assert.equal(hidden.error.code, -32602);
  blind.child.stdin.end();

  const preview = startServer(t, ['--allow-preview']);
  await preview.request('initialize', INIT_PARAMS);
  const list = await preview.request('tools/list', {});
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name),
    ['pixel_studio', 'pixel_preview'],
  );
  const response = await preview.request('tools/call', {
    name: 'pixel_preview',
    arguments: { scale: 2 },
  });
  const [image] = response.result.content;
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  assert.ok(image.data.length > 100);
  preview.child.stdin.end();
});
