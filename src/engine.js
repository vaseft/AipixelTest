// AipixelTest core engine.
//
// Adapted from the AI Pixel Studio engine (local-pixel-studio 0.1.1):
//   - fixed 64x64 indexed canvas, 17-entry palette (index 0 transparent)
//   - structured drawing operations, revision conflict protection, undo/redo
//   - atomic persistence to state.json and PNG/JSON export
//
// Deliberately dependency-free: only Node.js built-ins.
import {
  existsSync, statSync, readFileSync, mkdirSync, openSync, writeFileSync,
  fsyncSync, closeSync, renameSync, unlinkSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

export const WIDTH = 64;
export const HEIGHT = 64;
export const DEFAULT_PALETTE = Object.freeze([
  '#00000000', '#000000', '#ffffff', '#9d9d9d', '#be2633', '#e06f8b',
  '#493c2b', '#a46422', '#eb8931', '#f7e26b', '#2f484e', '#44891a',
  '#a3ce27', '#1b2632', '#005784', '#31a2f2', '#b2dcef',
]);
const HISTORY_LIMIT = 30;
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const clone = (value) => structuredClone(value);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer in ${min}..${max}`);
  }
  return value;
}

function palette(value) {
  if (!Array.isArray(value) || value.length !== 17 || value[0] !== '#00000000') {
    throw new TypeError('palette must contain 17 colors with transparent index 0');
  }
  for (let i = 1; i < 17; i++) {
    if (typeof value[i] !== 'string' || !/^#[0-9a-f]{6}$/i.test(value[i])) {
      throw new TypeError(`invalid palette color ${i}`);
    }
  }
  return value.map((color) => color.toLowerCase());
}

function title(value) {
  if (typeof value !== 'string') throw new TypeError('title must be a string');
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new TypeError('title must not contain control characters');
  }
  const trimmed = value.trim();
  if ([...trimmed].length < 1 || [...trimmed].length > 80) {
    throw new RangeError('title must contain 1..80 characters');
  }
  return trimmed;
}

function validateSnapshot(value) {
  object(value, 'snapshot');
  title(value.title);
  palette(value.palette);
  if (!Array.isArray(value.pixels) || value.pixels.length !== WIDTH * HEIGHT) {
    throw new TypeError('pixels must contain 4096 indexes');
  }
  for (const color of value.pixels) integer(color, 0, 16, 'pixel color');
}

function initial() {
  return {
    version: 1,
    width: WIDTH,
    height: HEIGHT,
    title: 'Untitled',
    revision: 0,
    palette: [...DEFAULT_PALETTE],
    pixels: Array(WIDTH * HEIGHT).fill(0),
    updatedAt: new Date().toISOString(),
  };
}

function snapshot(state) {
  return { title: state.title, palette: [...state.palette], pixels: [...state.pixels] };
}

function validateFile(document) {
  object(document, 'saved project');
  const state = document.state;
  validateSnapshot(state);
  if (state.version !== 1 || state.width !== WIDTH || state.height !== HEIGHT) {
    throw new TypeError('unsupported saved project dimensions/version');
  }
  integer(state.revision, 0, Number.MAX_SAFE_INTEGER, 'revision');
  if (typeof state.updatedAt !== 'string' || !Number.isFinite(Date.parse(state.updatedAt))) {
    throw new TypeError('invalid updatedAt');
  }
  for (const key of ['undo', 'redo']) {
    if (!Array.isArray(document[key]) || document[key].length > HISTORY_LIMIT) {
      throw new TypeError(`invalid ${key} history`);
    }
    document[key].forEach(validateSnapshot);
  }
  // Keep only validated fields; unknown persisted metadata must not leak into state.
  return {
    state: {
      version: 1,
      width: WIDTH,
      height: HEIGHT,
      ...snapshot(state),
      revision: state.revision,
      updatedAt: state.updatedAt,
    },
    undo: document.undo.map(snapshot),
    redo: document.redo.map(snapshot),
  };
}

function drawLine(pixels, x, y, x2, y2, color) {
  const dx = Math.abs(x2 - x);
  const sx = x < x2 ? 1 : -1;
  const dy = -Math.abs(y2 - y);
  const sy = y < y2 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    pixels[y * WIDTH + x] = color;
    if (x === x2 && y === y2) break;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x += sx; }
    if (twice <= dx) { error += dx; y += sy; }
  }
}

function applyOp(pixels, op) {
  object(op, 'operation');
  const color = integer(op.color, 0, 16, 'color');
  if (op.op === 'replace') {
    const from = integer(op.from, 0, 16, 'from');
    for (let i = 0; i < pixels.length; i++) if (pixels[i] === from) pixels[i] = color;
    return;
  }
  if (op.op === 'polygon') {
    if (!Array.isArray(op.points) || op.points.length < 3 || op.points.length > 128) {
      throw new RangeError('polygon needs 3..128 points');
    }
    for (const point of op.points) {
      if (!Array.isArray(point) || point.length !== 2) {
        throw new TypeError('polygon points must be [x,y]');
      }
      integer(point[0], 0, WIDTH - 1, 'point x');
      integer(point[1], 0, HEIGHT - 1, 'point y');
    }
    const points = op.points;
    const minX = Math.min(...points.map((p) => p[0]));
    const maxX = Math.max(...points.map((p) => p[0]));
    const minY = Math.min(...points.map((p) => p[1]));
    const maxY = Math.max(...points.map((p) => p[1]));
    // Even-odd integer raster, with an inclusive Bresenham boundary.
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let inside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
          const [xi, yi] = points[i];
          const [xj, yj] = points[j];
          if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) pixels[y * WIDTH + x] = color;
      }
    }
    for (let i = 0; i < points.length; i++) {
      drawLine(pixels, ...points[i], ...points[(i + 1) % points.length], color);
    }
    return;
  }
  const x = integer(op.x, 0, WIDTH - 1, 'x');
  const y = integer(op.y, 0, HEIGHT - 1, 'y');
  if (op.op === 'pixel') {
    pixels[y * WIDTH + x] = color;
    return;
  }
  if (op.op === 'line') {
    const x2 = integer(op.x2, 0, WIDTH - 1, 'x2');
    const y2 = integer(op.y2, 0, HEIGHT - 1, 'y2');
    drawLine(pixels, x, y, x2, y2, color);
    return;
  }
  if (op.op === 'rect' || op.op === 'ellipse') {
    const w = integer(op.w, 1, WIDTH - x, 'w');
    const h = integer(op.h, 1, HEIGHT - y, 'h');
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        if (
          op.op === 'rect'
          || ((xx + 0.5 - w / 2) / (w / 2)) ** 2 + ((yy + 0.5 - h / 2) / (h / 2)) ** 2 <= 1
        ) {
          pixels[(y + yy) * WIDTH + x + xx] = color;
        }
      }
    }
    return;
  }
  if (op.op === 'fill') {
    const from = pixels[y * WIDTH + x];
    if (from === color) return;
    const queue = [y * WIDTH + x];
    pixels[queue[0]] = color;
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i];
      const xx = at % WIDTH;
      const yy = Math.floor(at / WIDTH);
      const neighbors = [];
      if (xx > 0) neighbors.push(at - 1);
      if (xx < WIDTH - 1) neighbors.push(at + 1);
      if (yy > 0) neighbors.push(at - WIDTH);
      if (yy < HEIGHT - 1) neighbors.push(at + WIDTH);
      for (const next of neighbors) {
        if (pixels[next] === from) {
          pixels[next] = color;
          queue.push(next);
        }
      }
    }
    return;
  }
  throw new TypeError(`unsupported operation: ${String(op.op)}`);
}

// ---- PNG encoding (RGBA, no external dependencies) ----
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let crc = n;
  for (let i = 0; i < 8; i++) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), result.length - 4);
  return result;
}

function png(state, scale, checker, grid) {
  const width = WIDTH * scale;
  const height = HEIGHT * scale;
  const rgba = state.palette.map((color, index) => (
    index === 0
      ? [0, 0, 0, 0]
      : [
        parseInt(color.slice(1, 3), 16),
        parseInt(color.slice(3, 5), 16),
        parseInt(color.slice(5, 7), 16),
        255,
      ]
  ));
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = Math.floor(x / scale);
      const py = Math.floor(y / scale);
      let color = rgba[state.pixels[py * WIDTH + px]];
      if (checker && color[3] === 0) {
        const shade = (Math.floor(px / 4) + Math.floor(py / 4)) % 2 ? 210 : 240;
        color = [shade, shade, shade, 255];
      }
      if (grid && scale > 1 && (x % scale === 0 || y % scale === 0)) color = [96, 96, 96, 255];
      const at = y * stride + 1 + x * 4;
      raw[at] = color[0];
      raw[at + 1] = color[1];
      raw[at + 2] = color[2];
      raw[at + 3] = color[3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Single-writer store: synchronous calls serialize within one Node process.
// Separate processes must not mutate the same directory concurrently.
export class PixelStore {
  #document;
  #persisted = false;
  #file;
  #directory;
  #exportDirectory;

  constructor({ directory, exportDirectory } = {}) {
    if (typeof directory !== 'string' || !directory) throw new TypeError('directory is required');
    if (exportDirectory !== undefined && (typeof exportDirectory !== 'string' || !exportDirectory)) {
      throw new TypeError('exportDirectory must be a path');
    }
    this.#directory = resolve(directory);
    this.#exportDirectory = resolve(exportDirectory ?? join(this.#directory, 'exports'));
    this.#file = join(this.#directory, 'state.json');
    this.#document = { state: initial(), undo: [], redo: [] };
    this.#load();
  }

  #load() {
    if (!existsSync(this.#file)) {
      if (this.#persisted) throw new Error('saved project is missing');
      return;
    }
    let document;
    try {
      const stat = statSync(this.#file);
      if (!stat.isFile() || stat.size > MAX_STATE_BYTES) {
        throw new RangeError('saved project must be a file no larger than 4 MiB');
      }
      document = validateFile(JSON.parse(readFileSync(this.#file, 'utf8')));
    } catch (cause) {
      throw new Error('saved project is corrupt; refusing to overwrite', { cause });
    }
    this.#document = document;
    this.#persisted = true;
  }

  #view() {
    return {
      ...clone(this.#document.state),
      undoCount: this.#document.undo.length,
      redoCount: this.#document.redo.length,
    };
  }

  read() {
    this.#load();
    return this.#view();
  }

  #check(expectedRevision) {
    if (expectedRevision !== undefined) {
      integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER, 'expectedRevision');
      if (expectedRevision !== this.#document.state.revision) {
        throw new Error(
          `revision conflict: expected ${expectedRevision}, current ${this.#document.state.revision}`,
        );
      }
    }
    if (this.#document.state.revision === Number.MAX_SAFE_INTEGER) {
      throw new RangeError('revision exhausted');
    }
  }

  #commit(document) {
    document.state.revision = this.#document.state.revision + 1;
    document.state.updatedAt = new Date().toISOString();
    mkdirSync(this.#directory, { recursive: true });
    const temporary = join(this.#directory, `.state-${randomUUID()}.tmp`);
    let fd;
    try {
      fd = openSync(temporary, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(document));
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temporary, this.#file);
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temporary); } catch { /* best-effort cleanup */ }
      throw error;
    }
    this.#document = document;
    this.#persisted = true;
    return this.#view();
  }

  apply(input) {
    object(input, 'apply input');
    this.#load();
    this.#check(input.expectedRevision);
    if (!Array.isArray(input.ops) || input.ops.length > 512) {
      throw new RangeError('ops must be an array of at most 512 operations');
    }
    const next = clone(this.#document);
    if (own(input, 'title')) next.state.title = title(input.title);
    if (own(input, 'palette')) next.state.palette = palette(input.palette);
    for (const op of input.ops) applyOp(next.state.pixels, op);
    next.undo.push(snapshot(this.#document.state));
    next.undo = next.undo.slice(-HISTORY_LIMIT);
    next.redo = [];
    return this.#commit(next);
  }

  undo(expectedRevision) {
    this.#load();
    this.#check(expectedRevision);
    if (!this.#document.undo.length) return this.#view();
    const next = clone(this.#document);
    next.redo.push(snapshot(next.state));
    next.redo = next.redo.slice(-HISTORY_LIMIT);
    Object.assign(next.state, next.undo.pop());
    return this.#commit(next);
  }

  redo(expectedRevision) {
    this.#load();
    this.#check(expectedRevision);
    if (!this.#document.redo.length) return this.#view();
    const next = clone(this.#document);
    next.undo.push(snapshot(next.state));
    next.undo = next.undo.slice(-HISTORY_LIMIT);
    Object.assign(next.state, next.redo.pop());
    return this.#commit(next);
  }

  reset(input = {}) {
    object(input, 'reset input');
    this.#load();
    this.#check(input.expectedRevision);
    const next = clone(this.#document);
    next.undo.push(snapshot(this.#document.state));
    next.undo = next.undo.slice(-HISTORY_LIMIT);
    next.redo = [];
    Object.assign(next.state, snapshot(initial()));
    if (own(input, 'title')) next.state.title = title(input.title);
    if (own(input, 'palette')) next.state.palette = palette(input.palette);
    return this.#commit(next);
  }

  restore(input) {
    object(input, 'restore input');
    this.#load();
    this.#check(input.expectedRevision);
    const project = input.project;
    validateSnapshot(project);
    if (project.version !== 1 || project.width !== WIDTH || project.height !== HEIGHT) {
      throw new TypeError('unsupported project dimensions/version');
    }
    const next = clone(this.#document);
    next.undo.push(snapshot(next.state));
    next.undo = next.undo.slice(-HISTORY_LIMIT);
    next.redo = [];
    next.state.title = title(project.title);
    next.state.palette = palette(project.palette);
    next.state.pixels = [...project.pixels];
    return this.#commit(next);
  }

  render({ scale = 8, checker = true, grid = false } = {}) {
    integer(scale, 1, 32, 'scale');
    if (typeof checker !== 'boolean' || typeof grid !== 'boolean') {
      throw new TypeError('checker and grid must be booleans');
    }
    this.#load();
    return png(this.#document.state, scale, checker, grid);
  }

  export() {
    const state = this.read();
    mkdirSync(this.#exportDirectory, { recursive: true });
    const slug = state.title
      .normalize('NFKD')
      .replace(/[^a-z0-9_-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'pixel-art';
    const base = `${slug}-${Date.now()}-${randomUUID()}`;
    const files = {
      png: join(this.#exportDirectory, `${base}.png`),
      json: join(this.#exportDirectory, `${base}.json`),
      preview: join(this.#exportDirectory, `${base}-preview.png`),
    };
    const created = [];
    try {
      for (const [key, data] of [
        ['png', png(state, 1, false, false)],
        ['json', JSON.stringify(state, null, 2)],
        ['preview', png(state, 8, false, false)],
      ]) {
        const fd = openSync(files[key], 'wx', 0o600);
        created.push(files[key]);
        try {
          writeFileSync(fd, data);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
    } catch (error) {
      for (const file of created) {
        try { unlinkSync(file); } catch { /* best-effort cleanup */ }
      }
      throw error;
    }
    return files;
  }
}
