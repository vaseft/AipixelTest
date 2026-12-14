// Transport-independent action dispatcher shared by the MCP server and CLI.
//
// Actions mirror the AI Pixel Studio tool (read/apply/undo/redo/reset/export),
// plus restore for loading an exported project JSON. Output is always plain
// JSON data; no transport here ever adds an image.
import { PixelStore, WIDTH, HEIGHT } from './engine.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function revisionOf(input) {
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new Error('call read first and pass the latest expectedRevision');
  }
  return input.expectedRevision;
}

export function createService({ directory, exportDirectory } = {}) {
  if (typeof directory !== 'string' || !directory) throw new TypeError('directory is required');
  const store = new PixelStore({ directory, exportDirectory });

  function execute(input) {
    if (!isObject(input)) throw new Error('input must be a JSON object');
    if (input.includePixels !== undefined && typeof input.includePixels !== 'boolean') {
      throw new TypeError('includePixels must be a boolean');
    }

    let state;
    let exports;
    switch (input.action) {
      case 'read':
        state = store.read();
        break;
      case 'apply':
        state = store.apply({
          ops: input.ops,
          ...(input.palette !== undefined ? { palette: input.palette } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          expectedRevision: revisionOf(input),
        });
        break;
      case 'undo':
        state = store.undo(revisionOf(input));
        break;
      case 'redo':
        state = store.redo(revisionOf(input));
        break;
      case 'reset':
        state = store.reset({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.palette !== undefined ? { palette: input.palette } : {}),
          expectedRevision: revisionOf(input),
        });
        break;
      case 'restore':
        state = store.restore({
          project: input.project,
          expectedRevision: revisionOf(input),
        });
        break;
      case 'export':
        exports = store.export();
        state = store.read();
        break;
      default:
        throw new Error('unknown action: use read/apply/undo/redo/reset/restore/export');
    }

    return {
      ok: true,
      title: state.title,
      width: WIDTH,
      height: HEIGHT,
      revision: state.revision,
      palette: state.palette,
      undoCount: state.undoCount,
      redoCount: state.redoCount,
      ...(input.includePixels
        ? {
          rows: Array.from(
            { length: HEIGHT },
            (_, y) => state.pixels.slice(y * WIDTH, y * WIDTH + WIDTH),
          ),
        }
        : {}),
      ...(exports ? { exports } : {}),
    };
  }

  return {
    directory,
    exportDirectory,
    store,
    execute,
  };
}
