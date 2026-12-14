// MCP tool schemas and descriptions.
export const TOOL_NAME = 'pixel_studio';
export const PREVIEW_TOOL_NAME = 'pixel_preview';

const OPS_SCHEMA = {
  type: 'object',
  properties: {
    op: {
      type: 'string',
      enum: ['pixel', 'rect', 'line', 'ellipse', 'polygon', 'fill', 'replace'],
    },
    x: { type: 'integer', minimum: 0, maximum: 63 },
    y: { type: 'integer', minimum: 0, maximum: 63 },
    x2: { type: 'integer', minimum: 0, maximum: 63 },
    y2: { type: 'integer', minimum: 0, maximum: 63 },
    w: { type: 'integer', minimum: 1, maximum: 64 },
    h: { type: 'integer', minimum: 1, maximum: 64 },
    color: { type: 'integer', minimum: 0, maximum: 16 },
    from: { type: 'integer', minimum: 0, maximum: 16 },
    points: {
      type: 'array',
      minItems: 3,
      maxItems: 128,
      items: {
        type: 'array',
        minItems: 2,
        maxItems: 2,
        items: { type: 'integer', minimum: 0, maximum: 63 },
      },
    },
  },
  required: ['op', 'color'],
  additionalProperties: false,
};

export const PIXEL_STUDIO_TOOL = {
  name: TOOL_NAME,
  description: [
    'Blind pixel-drawing canvas (AipixelTest), a real 64×64 indexed pixel grid with a 17-color palette (index 0 = transparent, 1..16 = colors).',
    'This test edition returns TEXT/JSON ONLY and never attaches preview images.',
    'Workflow: call action "read" first to obtain revision and palette; plan coordinates in your head; call "apply" with expectedRevision and up to 512 ops; read/apply as needed; finish with "export" so a human or judge can review the PNG and JSON. apply is validated atomically: a rejected call leaves the canvas unchanged. undo/redo/reset/restore also require expectedRevision.',
    'restore loads a project object previously returned in an exported JSON file (version 1, 64×64).',
    'Coordinates are integers 0..63, x grows right, y grows down; shapes must fit inside the canvas.',
    'Ops: pixel{x,y,color}; rect{x,y,w,h,color}; ellipse{x,y,w,h,color} (same bounding box); line{x,y,x2,y2,color} (Bresenham); polygon{points:[[x,y],...],color} (3..128 points, filled plus boundary); fill{x,y,color} (4-connected flood fill); replace{from,color} (replace every pixel of one index).',
    'Palette format: 17 entries, first exactly "#00000000", the rest "#rrggbb". includePixels=true returns the 64 index rows as numbers for self-checking without images.',
    'Blind-test note: do not open exported PNG files with other tools until the test run is over. The PNG/JSON exports are for the judge, not for the drawing agent.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['read', 'apply', 'undo', 'redo', 'reset', 'restore', 'export'],
        description: 'Canvas action to perform.',
      },
      expectedRevision: {
        type: 'integer',
        minimum: 0,
        description: 'Latest revision from read; required for apply, undo, redo, reset and restore.',
      },
      project: {
        type: 'object',
        description: 'Project object from an exported JSON file (for action=restore).',
      },
      title: { type: 'string', description: 'Optional drawing title (1..80 characters).' },
      includePixels: {
        type: 'boolean',
        description: 'Include the raw 64×64 color-index rows in the text result.',
      },
      palette: {
        type: 'array',
        minItems: 17,
        maxItems: 17,
        items: { type: 'string' },
        description: 'Replacement 17-color palette (first entry "#00000000").',
      },
      ops: {
        type: 'array',
        maxItems: 512,
        items: OPS_SCHEMA,
        description: 'Drawing operations for action=apply, applied in order.',
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

export const PIXEL_PREVIEW_TOOL = {
  name: PREVIEW_TOOL_NAME,
  description: [
    'Return a scaled PNG preview of the current canvas as MCP image content.',
    'Only registered when the server starts with --allow-preview (or AIPIXEL_ALLOW_PREVIEW=1); it is disabled by default so blind drawing tests have no image channel.',
    'Never enable or call this tool during a blind drawing test.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      scale: {
        type: 'integer',
        minimum: 1,
        maximum: 16,
        description: 'Integer upscale factor (default 8, giving 512×512).',
      },
    },
    additionalProperties: false,
  },
};

export const SERVER_INSTRUCTIONS = [
  'AipixelTest exposes pixel_studio, a text-only 64×64 pixel canvas for blind drawing tests.',
  'Start with action=read; pass the returned revision as expectedRevision on every change; finish the drawing with action=export.',
  'In blind mode no tool result contains image data.',
].join(' ');
