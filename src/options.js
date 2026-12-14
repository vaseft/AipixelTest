// Shared command-line options and documented defaults.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const VERSION = '0.1.0';

export function defaultStateDir() {
  return process.env.AIPIXEL_DIR
    ? resolve(process.env.AIPIXEL_DIR)
    : join(homedir(), '.aipixel-test');
}

/**
 * Parse the options shared by the MCP server and the CLI.
 * Unknown flags are rejected so a typo never silently starts blind mode in the
 * wrong directory. Everything else is returned as a positional argument.
 */
export function parseOptions(argv, { allowPreviewOption = true } = {}) {
  const options = {
    dir: defaultStateDir(),
    exportDir: process.env.AIPIXEL_EXPORT_DIR ? resolve(process.env.AIPIXEL_EXPORT_DIR) : undefined,
    allowPreview: process.env.AIPIXEL_ALLOW_PREVIEW === '1',
    audit: process.env.AIPIXEL_AUDIT !== '0',
    help: false,
  };
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const takeValue = () => {
      let value = inline;
      if (value === undefined) {
        i += 1;
        if (i >= argv.length) throw new Error(`${name} needs a value`);
        value = argv[i];
      }
      if (value.trim() === '') throw new Error(`${name} needs a non-empty value`);
      return value;
    };
    const noInlineValue = () => {
      if (inline !== undefined) throw new Error(`${name} does not take a value`);
    };

    if (name === '--dir') options.dir = resolve(takeValue());
    else if (name === '--export-dir') options.exportDir = resolve(takeValue());
    else if (name === '--allow-preview') {
      noInlineValue();
      if (!allowPreviewOption) throw new Error('unknown option: --allow-preview');
      options.allowPreview = true;
    }
    else if (name === '--no-audit') {
      noInlineValue();
      options.audit = false;
    }
    else if (name === '--help' || name === '-h') {
      noInlineValue();
      options.help = true;
    }
    else if (arg.startsWith('-') && arg !== '-') throw new Error(`unknown option: ${arg}`);
    else positionals.push(arg);
  }

  return { options, positionals };
}

export function cliHelp() {
  return `AipixelTest CLI ${VERSION} — blind pixel drawing canvas for any agent

Usage:
  aipixel [--dir DIR] [--export-dir DIR] '<action JSON>'
  echo '<action JSON>' | aipixel [--dir DIR] [--export-dir DIR]

Actions:
  {"action":"read","includePixels":false}
  {"action":"apply","expectedRevision":0,"ops":[{"op":"pixel","x":31,"y":31,"color":4}]}
  {"action":"undo","expectedRevision":1}
  {"action":"redo","expectedRevision":2}
  {"action":"reset","expectedRevision":3,"title":"new drawing"}
  {"action":"restore","expectedRevision":3,"project":{...exported JSON...}}
  {"action":"export"}

Options:
  --dir DIR          state directory (default: $AIPIXEL_DIR or ~/.aipixel-test)
  --export-dir DIR   export directory (default: <dir>/exports)
  --no-audit         do not append this call to <dir>/audit.jsonl
  -h, --help         show this help

The CLI prints JSON only. It never returns an image, so blind-mode tests
cannot accidentally gain a visual channel through this tool.`;
}

export function mcpHelp() {
  return `AipixelTest MCP server ${VERSION}

Usage:
  aipixel-mcp [--dir DIR] [--export-dir DIR] [--allow-preview] [--no-audit]

Options:
  --dir DIR          state directory (default: $AIPIXEL_DIR or ~/.aipixel-test)
  --export-dir DIR   export directory (default: <dir>/exports)
  --allow-preview    also expose the pixel_preview tool (OFF by default; never
                     enable it for a blind drawing test)
  --no-audit         do not append tool calls to <dir>/audit.jsonl
  -h, --help         show this help

Transport: MCP over stdio (newline-delimited JSON-RPC 2.0).
The default mode returns text only; no tool result contains image data.`;
}
