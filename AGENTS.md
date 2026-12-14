# AipixelTest — agent quick reference

This repository is a blind pixel-drawing tool for AI agents. If the harness exposes
an MCP tool named `pixel_studio` (or a namespaced variant such as
`mcp__aipixel__pixel_studio`), use that tool; otherwise use the CLI:

```bash
node bin/cli.js --dir <state-dir> '<action JSON>'
echo '<action JSON>' | node bin/cli.js --dir <state-dir>
```

Blind-test rules:

1. The canvas is a real 64×64 indexed grid (0 = transparent, 1..16 = palette colors).
2. Call `{"action":"read"}` first. Pass the returned `revision` as
   `expectedRevision` in every `apply`, `undo`, `redo`, and `reset`.
3. Do not ask for, open, or inspect PNG files, screenshots, or previews while the
   drawing test is running. Tool results are text/JSON only on purpose.
4. Draw in passes: big shapes and silhouette first, then color blocks, then
   details/highlights; keep all coordinates inside 0..63.
5. Finish with `{"action":"export"}`. The judge opens the exported files after the
   run; the drawing agent should not modify the canvas after exporting.

Coordinates: x grows right, y grows down. Ops: `pixel`, `rect`, `ellipse`,
`line`, `polygon`, `fill`, `replace` — see README.md for the exact parameters.
