#!/usr/bin/env node
// AipixelTest CLI. One JSON action per invocation; state persists in --dir.
// Like the MCP server, the CLI never returns images.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createService } from '../src/service.js';
import { parseOptions, cliHelp, VERSION } from '../src/options.js';

function explainError(error) {
  return String(error?.message ?? error);
}

function audit(options, entry) {
  if (!options.audit) return;
  try {
    mkdirSync(options.dir, { recursive: true });
    appendFileSync(
      join(options.dir, 'audit.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    );
  } catch (error) {
    console.error(`aipixel: audit write failed: ${explainError(error)}`);
  }
}

async function readSource(arg) {
  if (arg !== undefined && arg !== '-') {
    if (arg.startsWith('@')) return readFileSync(arg.slice(1), 'utf8');
    return arg;
  }
  if (process.stdin.isTTY) {
    throw new Error('no action JSON: pass it as an argument, use @file, or pipe it on stdin');
  }
  let source = '';
  for await (const chunk of process.stdin) {
    source += chunk;
    if (source.length > 262144) throw new Error('input JSON must be at most 256 KiB');
  }
  return source;
}

let parsed;
try {
  parsed = parseOptions(process.argv.slice(2), { allowPreviewOption: false });
} catch (error) {
  console.error(`aipixel: ${explainError(error)}\n\n${cliHelp()}`);
  process.exit(2);
}

const { options, positionals } = parsed;
if (options.help) {
  console.log(cliHelp());
  process.exit(0);
}
if (positionals.length > 1) {
  console.error(`aipixel: expected at most one action JSON argument\n\n${cliHelp()}`);
  process.exit(2);
}

let input;
try {
  const source = await readSource(positionals[0]);
  input = JSON.parse(source);
  const service = createService({
    directory: options.dir,
    exportDirectory: options.exportDir,
  });
  const result = service.execute(input);
  audit(options, {
    event: 'call',
    tool: 'pixel_studio',
    source: 'cli',
    version: VERSION,
    argument: input,
    ok: true,
    revision: result.revision,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const message = explainError(error);
  audit(options, {
    event: 'call',
    tool: 'pixel_studio',
    source: 'cli',
    version: VERSION,
    argument: input,
    ok: false,
    error: message,
  });
  process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  process.exitCode = 1;
}
