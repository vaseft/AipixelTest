import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PALETTE, HEIGHT, PixelStore, WIDTH } from '../src/engine.js';

function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aipixel-engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    store: new PixelStore({ directory: dir, exportDirectory: join(dir, 'exports') }),
  };
}

test('starts blank with the default palette', (t) => {
  const { store } = makeStore(t);
  const state = store.read();
  assert.equal(state.width, 64);
  assert.equal(state.height, 64);
  assert.equal(state.revision, 0);
  assert.equal(state.pixels.length, WIDTH * HEIGHT);
  assert.ok(state.pixels.every((color) => color === 0));
  assert.deepEqual(state.palette, [...DEFAULT_PALETTE]);
});

test('apply draws primitives and enforces expectedRevision', (t) => {
  const { store } = makeStore(t);
  const state = store.apply({
    expectedRevision: 0,
    title: 'cat',
    ops: [
      { op: 'pixel', x: 0, y: 0, color: 1 },
      { op: 'rect', x: 2, y: 2, w: 3, h: 2, color: 2 },
      { op: 'line', x: 10, y: 0, x2: 13, y2: 0, color: 3 },
    ],
  });
  assert.equal(state.revision, 1);
  assert.equal(state.title, 'cat');
  assert.equal(state.pixels[0], 1);
  assert.equal(state.pixels[2 * WIDTH + 2], 2);
  assert.equal(state.pixels[3 * WIDTH + 4], 2);
  assert.equal(state.pixels[13], 3);
  assert.equal(state.undoCount, 1);
  assert.throws(
    () => store.apply({ expectedRevision: 0, ops: [] }),
    /revision conflict/,
  );
  assert.equal(store.read().revision, 1);
});

test('an invalid operation leaves the canvas untouched (atomic apply)', (t) => {
  const { store } = makeStore(t);
  assert.throws(
    () => store.apply({
      expectedRevision: 0,
      ops: [
        { op: 'pixel', x: 1, y: 1, color: 4 },
        { op: 'pixel', x: 64, y: 0, color: 4 },
      ],
    }),
    /x must be an integer/,
  );
  const state = store.read();
  assert.equal(state.revision, 0);
  assert.equal(state.pixels[1 * WIDTH + 1], 0);
});

test('ellipse, fill, polygon and replace work as documented', (t) => {
  const { store } = makeStore(t);
  const state = store.apply({
    expectedRevision: 0,
    ops: [
      { op: 'ellipse', x: 0, y: 0, w: 4, h: 4, color: 5 },
      { op: 'fill', x: 10, y: 10, color: 6 },
      { op: 'polygon', points: [[20, 0], [24, 0], [22, 4]], color: 7 },
      { op: 'replace', from: 5, color: 8 },
    ],
  });
  assert.equal(state.pixels[10 * WIDTH + 10], 6); // fill start got the flood color
  assert.equal(state.pixels[1 * WIDTH + 1], 8); // ellipse pixel, then replaced
  assert.equal(state.pixels[20], 7); // polygon vertex
});

test('undo, redo and reset use revisions and history', (t) => {
  const { store } = makeStore(t);
  store.apply({ expectedRevision: 0, ops: [{ op: 'pixel', x: 5, y: 5, color: 3 }] });
  const undone = store.undo(1);
  assert.equal(undone.revision, 2);
  assert.equal(undone.pixels[5 * WIDTH + 5], 0);
  assert.equal(undone.redoCount, 1);
  const redone = store.redo(2);
  assert.equal(redone.revision, 3);
  assert.equal(redone.pixels[5 * WIDTH + 5], 3);
  const reset = store.reset({ expectedRevision: 3, title: 'Fresh' });
  assert.equal(reset.revision, 4);
  assert.equal(reset.title, 'Fresh');
  assert.ok(reset.pixels.every((color) => color === 0));
});

test('reset accepts a custom palette and title', (t) => {
  const { store } = makeStore(t);
  const palette = [...DEFAULT_PALETTE];
  palette[1] = '#123456';
  const state = store.reset({ expectedRevision: 0, palette, title: 'Sea' });
  assert.equal(state.title, 'Sea');
  assert.equal(state.palette[1], '#123456');
  assert.ok(state.pixels.every((color) => color === 0));
  assert.throws(
    () => store.reset({ expectedRevision: 1, palette: ['#00000000'] }),
    /17 colors/,
  );
});

test('state persists across store instances', (t) => {
  const { dir, store } = makeStore(t);
  store.apply({
    expectedRevision: 0,
    title: 'Persisted',
    ops: [{ op: 'pixel', x: 7, y: 8, color: 9 }],
  });
  const loaded = new PixelStore({ directory: dir });
  const state = loaded.read();
  assert.equal(state.revision, 1);
  assert.equal(state.title, 'Persisted');
  assert.equal(state.pixels[8 * WIDTH + 7], 9);
});

test('restore loads a project object produced by export', (t) => {
  const { store } = makeStore(t);
  store.apply({
    expectedRevision: 0,
    title: 'Saved',
    ops: [{ op: 'pixel', x: 3, y: 4, color: 5 }],
  });
  const project = JSON.parse(readFileSync(store.export().json, 'utf8'));
  const blank = store.reset({ expectedRevision: 1 });
  const restored = store.restore({ project, expectedRevision: blank.revision });
  assert.equal(restored.revision, 3);
  assert.equal(restored.title, 'Saved');
  assert.equal(restored.pixels[4 * WIDTH + 3], 5);
});

test('export writes real PNG, JSON and preview files', (t) => {
  const { store } = makeStore(t);
  store.apply({
    expectedRevision: 0,
    ops: [
      { op: 'rect', x: 0, y: 0, w: 64, h: 64, color: 14 },
      { op: 'pixel', x: 31, y: 31, color: 7 },
    ],
  });
  const files = store.export();
  for (const name of ['png', 'json', 'preview']) {
    assert.equal(existsSync(files[name]), true, `${name} exists`);
  }
  const pngBytes = readFileSync(files.png);
  assert.deepEqual(
    [...pngBytes.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  const previewBytes = readFileSync(files.preview);
  assert.equal(pngBytes.readUInt32BE(16), 64);
  assert.equal(pngBytes.readUInt32BE(20), 64);
  assert.equal(previewBytes.readUInt32BE(16), 512);
  assert.equal(previewBytes.readUInt32BE(20), 512);
  const project = JSON.parse(readFileSync(files.json, 'utf8'));
  assert.equal(project.width, 64);
  assert.equal(project.height, 64);
  assert.equal(project.pixels[31 * WIDTH + 31], 7);
});
