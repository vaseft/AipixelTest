// AipixelTest MCP server (MCP over stdio, newline-delimited JSON-RPC 2.0).
//
// Blind by default: the only registered tool is pixel_studio, and every
// response is text/JSON. Starting with --allow-preview additionally registers
// pixel_preview, which returns an image for a human/vision reviewer; tests
// must not use that flag.
import readline from 'node:readline';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createService } from './service.js';
import { parseOptions, mcpHelp, VERSION } from './options.js';
import {
  PIXEL_STUDIO_TOOL,
  PIXEL_PREVIEW_TOOL,
  TOOL_NAME,
  PREVIEW_TOOL_NAME,
  SERVER_INSTRUCTIONS,
} from './tools.js';

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  // 2025-06-18 removed JSON-RPC batching; older revisions require batch
  // support, so this server honestly advertises only the revision it fully
  // implements. Newer clients are expected to negotiate down to it.
  '2025-06-18',
]);

function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
}

function rpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function explainError(error) {
  return String(error?.message ?? error);
}

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

// A client may close the pipe while a response is still being written.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

let argv;
try {
  argv = parseOptions(process.argv.slice(2));
} catch (error) {
  console.error(`aipixel-mcp: ${explainError(error)}\n\n${mcpHelp()}`);
  process.exit(2);
}

const { options, positionals } = argv;
if (options.help) {
  console.log(mcpHelp());
  process.exit(0);
}
if (positionals.length > 0) {
  console.error(`aipixel-mcp: unexpected argument: ${positionals[0]}\n\n${mcpHelp()}`);
  process.exit(2);
}

mkdirSync(options.dir, { recursive: true });
const service = createService({
  directory: options.dir,
  exportDirectory: options.exportDir,
});
const auditPath = options.audit ? join(options.dir, 'audit.jsonl') : undefined;

function audit(entry) {
  if (!auditPath) return;
  try {
    appendFileSync(auditPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch (error) {
    console.error(`aipixel-mcp: audit write failed: ${explainError(error)}`);
  }
}

audit({
  event: 'start',
  version: VERSION,
  mode: options.allowPreview ? 'preview' : 'blind',
  node: process.version,
  pid: process.pid,
});

function registeredTools() {
  return options.allowPreview
    ? [PIXEL_STUDIO_TOOL, PIXEL_PREVIEW_TOOL]
    : [PIXEL_STUDIO_TOOL];
}

function callStudio(args) {
  try {
    const result = service.execute(args ?? {});
    audit({ tool: TOOL_NAME, arguments: args, ok: true, revision: result.revision });
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
    };
  } catch (error) {
    const message = explainError(error);
    audit({ tool: TOOL_NAME, arguments: args, ok: false, error: message });
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }],
    };
  }
}

function callPreview(args) {
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      const error = new Error('arguments must be an object');
      error.code = -32602;
      throw error;
    }
    const scale = args.scale ?? 8;
    if (!Number.isSafeInteger(scale) || scale < 1 || scale > 16) {
      const error = new Error('scale must be an integer in 1..16');
      error.code = -32602;
      throw error;
    }
    const png = service.store.render({ scale, checker: true, grid: false });
    audit({ tool: PREVIEW_TOOL_NAME, arguments: args, ok: true, scale, bytes: png.length });
    return {
      content: [
        {
          type: 'image',
          data: png.toString('base64'),
          mimeType: 'image/png',
        },
        {
          type: 'text',
          text: JSON.stringify({ ok: true, scale, width: 64 * scale, height: 64 * scale }),
        },
      ],
    };
  } catch (error) {
    audit({
      tool: PREVIEW_TOOL_NAME,
      arguments: args,
      ok: false,
      error: explainError(error),
    });
    throw error;
  }
}

async function handleRequest(message) {
  const { id, method, params } = message;

  if (typeof method !== 'string') {
    if (id === undefined) return undefined;
    // A client may send JSON-RPC responses (result/error, no method) to
    // server-initiated requests; this server sends none, so ignore them.
    if (Object.prototype.hasOwnProperty.call(message, 'result')
      || Object.prototype.hasOwnProperty.call(message, 'error')) return undefined;
    return rpcError(id, -32600, 'Invalid Request');
  }

  switch (method) {
    case 'initialize': {
      const instructions = [
        SERVER_INSTRUCTIONS,
        options.allowPreview
          ? 'Preview mode is enabled: pixel_preview is registered. Do not use it in blind tests.'
          : 'Blind mode is active: no registered tool returns images.',
      ].join(' ');
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'aipixel-test', version: VERSION },
          instructions,
        },
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: registeredTools() } };
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      if (name === TOOL_NAME) {
        return { jsonrpc: '2.0', id, result: callStudio(args) };
      }
      if (name === PREVIEW_TOOL_NAME) {
        if (!options.allowPreview) {
          const message = `Unknown tool: ${PREVIEW_TOOL_NAME} (preview is disabled in blind mode)`;
          audit({ tool: PREVIEW_TOOL_NAME, arguments: args, ok: false, error: message });
          return rpcError(id, -32602, message);
        }
        try {
          return { jsonrpc: '2.0', id, result: callPreview(args) };
        } catch (error) {
          if (error.code === -32602) return rpcError(id, -32602, explainError(error));
          return rpcError(id, -32603, explainError(error));
        }
      }
      return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

process.stderr.write(
  `AipixelTest MCP ${VERSION} ready: ${options.allowPreview ? 'preview' : 'blind'} mode, state ${options.dir}\n`,
);

for await (const line of rl) {
  if (!line.trim()) continue;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    writeMessage(rpcError(null, -32700, 'Parse error'));
    continue;
  }

  if (Array.isArray(message)) {
    writeMessage(rpcError(null, -32600, 'Invalid Request: JSON-RPC batches are not supported by this MCP server'));
    continue;
  }
  if (!message || typeof message !== 'object') {
    writeMessage(rpcError(null, -32600, 'Invalid Request'));
    continue;
  }
  if (message.jsonrpc !== '2.0') {
    if (message.id === undefined) continue;
    writeMessage(rpcError(message.id, -32600, 'Invalid Request: jsonrpc must be "2.0"'));
    continue;
  }

  // Notifications carry no id and never receive a response.
  if (message.id === undefined) continue;

  try {
    const response = await handleRequest(message);
    if (response !== undefined) writeMessage(response);
  } catch (error) {
    writeMessage(rpcError(message.id, -32603, explainError(error)));
  }
}
