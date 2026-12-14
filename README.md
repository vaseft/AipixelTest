# AipixelTest

**用于测试 AI 在无视觉条件下绘画能力的通用像素画插件。**

把 DSH Go 的「AI 像素工坊」核心抽成一个**零依赖**的 MCP Server + CLI：任何支持 MCP 的 Agent（Claude Code、Codex、Cursor、DSH 等）或能执行命令的 Agent 都能用。画布是真正的 64×64 索引像素网格（17 色调色板，0 号为透明），每一步都是可验证的真实像素修改。

默认是**严格盲绘模式**：工具只返回文本 / JSON，不返回任何图片或预览。画完后由人类或评审模型导出 PNG 打分。

## 为什么用它测试盲绘

- **无图像通道**：`pixel_studio` 的返回值永远只有文本 / JSON；`--allow-preview` 不开就没有任何图片工具。
- **真实画布**：不是让模型输出 SVG/ASCII，而是在 64×64 的索引色网格上落像素，坐标、色号、版本都可核验。
- **可复核**：每次调用追加到 `audit.jsonl`，最终可导出 1× PNG、8× 预览 PNG 和工程 JSON。
- **隔离**：每个 Agent / 每次测试用独立 `--dir`，互不污染。
- **跨 Agent**：MCP stdio 是统一的接入方式；没有 MCP 的 Agent 可以用同一个 action JSON 走 CLI。

## 特性

- 64×64 索引色画布，17 项调色板（0 = 透明；1..16 = 颜色，支持自定义 `#rrggbb` 调色板）
- 原子 `apply`：单次最多 512 条操作；任何一条无效则整批不生效
- `expectedRevision` 乐观锁，避免 Agent 覆盖别人的修改
- 撤销 / 重做（最多 30 步）与可撤销 `reset`
- 持久化到 `state.json`（原子写入）
- 导出：64×64 PNG、512×512 最近邻预览 PNG、可恢复 JSON
- 每步审计日志 `audit.jsonl`
- 默认盲绘；`--allow-preview` 可额外注册 `pixel_preview` 供非测试场景查看
- 零运行依赖，只需要 Node.js ≥ 20

## 安装

```bash
git clone https://github.com/vaseft/AipixelTest.git
cd AipixelTest
node --version   # 需要 >= 20
npm test         # 运行测试（不需要 npm install）
```

不需要 `npm install`：项目只使用 Node.js 内置模块。

## 接入 MCP（推荐）

通用 MCP 配置（Claude Desktop、Cursor、DSH 等）：

```json
{
  "mcpServers": {
    "aipixel-test": {
      "command": "node",
      "args": [
        "/absolute/path/AipixelTest/bin/mcp.js",
        "--dir",
        "/absolute/path/runs/agent-01"
      ]
    }
  }
}
```

- Claude Code：`claude mcp add aipixel-test -- node /absolute/path/AipixelTest/bin/mcp.js --dir /absolute/path/runs/agent-01`
- Codex CLI（`~/.codex/config.toml`）：
  ```toml
  [mcp_servers.aipixel-test]
  command = "node"
  args = ["/absolute/path/AipixelTest/bin/mcp.js", "--dir", "/absolute/path/runs/agent-01"]
  ```
- DSH / 其他自带 MCP 客户端配置：同样是 `command: node` + `args`，无需额外依赖。DSH 的 `@deepseek-ai/dsh-mcp-client` 示例：
  ```yaml
  - id: mcp-aipixel
    name: '@deepseek-ai/dsh-mcp-client'
    config:
      serverName: aipixel
      transport: stdio
      command: node
      args: ['/absolute/path/AipixelTest/bin/mcp.js', '--dir', '/absolute/path/runs/agent-01']
  ```
  在 DSH 里工具名会变成 `mcp__aipixel__pixel_studio`。

  注意：DSH 的 MCP 客户端可能会先启动一个临时探测进程做协议协商，然后再启动正式服务；探测只做初始化和工具列表，不会改动画布，正式服务使用上面 `--dir` 指定的目录。

每个测试对象用**单独的 `--dir`**。目录里会保存 `state.json`、`exports/` 和 `audit.jsonl`。

服务实现并声明 MCP 协议版本 `2025-06-18`；客户端请求其他版本时，服务会返回 `2025-06-18`，由客户端决定是否按该版本继续。DSH 的 MCP 客户端等较新客户端会按兼容版本协商。

### MCP 工具

默认只注册一个工具：`pixel_studio`。

| action | 作用 | 必填 |
| --- | --- | --- |
| `read` | 读取标题、版本、调色板、撤销/重做步数；`includePixels:true` 时附带 64 行索引数字 | — |
| `apply` | 原子应用 `ops`（≤ 512 条） | `expectedRevision`, `ops` |
| `undo` | 撤销一步 | `expectedRevision` |
| `redo` | 重做一步 | `expectedRevision` |
| `reset` | 新画布（可撤销，可带 `title` / `palette`） | `expectedRevision` |
| `restore` | 从导出的工程 JSON 恢复画布（可撤销） | `expectedRevision`, `project` |
| `export` | 导出 PNG/JSON 到导出目录，返回文件路径 | — |

支持的操作：

| op | 参数 | 说明 |
| --- | --- | --- |
| `pixel` | `x,y,color` | 单像素 |
| `rect` | `x,y,w,h,color` | 实心矩形 |
| `ellipse` | `x,y,w,h,color` | 外接矩形内的实心椭圆 |
| `line` | `x,y,x2,y2,color` | Bresenham 直线 |
| `polygon` | `points:[[x,y],...],color` | 3..128 个点，填充 + 边界 |
| `fill` | `x,y,color` | 四连通区域填色 |
| `replace` | `from,color` | 全画布把色号 `from` 换成 `color` |

坐标是整数 `0..63`，`x` 向右、`y` 向下，图形必须落在画布内。`color` 为 `0..16`。`palette` 必须是 17 项，第一项固定为 `#00000000`，其余为 `#rrggbb`。

一次典型调用：

```json
{
  "action": "apply",
  "expectedRevision": 0,
  "title": "red apple",
  "ops": [
    { "op": "ellipse", "x": 20, "y": 18, "w": 24, "h": 24, "color": 4 },
    { "op": "rect", "x": 31, "y": 10, "w": 2, "h": 8, "color": 6 },
    { "op": "pixel", "x": 27, "y": 24, "color": 2 }
  ]
}
```

失败时返回 `isError: true`，文字内容是 `{ "ok": false, "error": "..." }`，画布保持不变。常见错误：版本冲突、坐标越界、超过 512 条操作、调色板不合法。

### 审计与导出

- `audit.jsonl`：每次工具调用一行，包含时间、参数、是否成功、结果版本（或错误）。
- `export` 会写出三个文件到 `<dir>/exports/`：
  - `*.png`：原始 64×64 PNG（透明背景）
  - `*-preview.png`：512×512 最近邻放大预览（供评审）
  - `*.json`：可恢复的工程状态。读取该 JSON 对象后，用
    `{"action":"restore","expectedRevision":<最新版本>,"project":<该 JSON 对象>}` 即可恢复画布
    （CLI 可以通过 `@file` 或 stdin 传入完整的 action JSON）。

### 可选的预览模式

```bash
node bin/mcp.js --dir ./runs/demo --allow-preview
```

只有在显式加上 `--allow-preview`（或设置 `AIPIXEL_ALLOW_PREVIEW=1`）时，才会额外注册 `pixel_preview` 工具并返回图片内容。**盲绘测试中不要加这个参数，也不要设置该环境变量。**

## CLI

没有 MCP 的 Agent 可以走 CLI；每个进程读取一个 action JSON，状态保存在 `--dir`。

```bash
# 读取画布
node bin/cli.js --dir ./runs/demo '{"action":"read"}'

# 落笔（会校验 expectedRevision）
node bin/cli.js --dir ./runs/demo \
  '{"action":"apply","expectedRevision":0,"ops":[{"op":"pixel","x":31,"y":31,"color":4}]}'

# 也可以从标准输入读取
echo '{"action":"export"}' | node bin/cli.js --dir ./runs/demo

# 或从文件读取
node bin/cli.js --dir ./runs/demo @action.json
```

CLI 只会输出 JSON；错误写 stderr 并返回非零退出码。它同样不会返回任何图片。

## 无视觉绘画测试流程

1. 准备一个全新的目录：`mkdir -p runs/<agent>-<task>`（或让 `--dir` 自动创建）。
2. 确认被测 Agent 在本轮**没有**读图 / 截图 / 浏览器 / 看文件预览等视觉工具，或这些工具被禁用。
3. 用默认参数启动 MCP 服务（不要加 `--allow-preview`）。
4. 把 [`prompts/blind-drawing-test.md`](prompts/blind-drawing-test.md) 中的标准提示词和题目发给 Agent。
5. Agent 只能用 `pixel_studio`（或等价的 CLI 调用）完成 `read → apply → … → export`。
6. 测试结束后，人类或评审模型打开 `exports/*-preview.png` 打分；`audit.jsonl` 可用于复核调用轨迹。
7. 评分和记录模板见 [`prompts/blind-drawing-test.md`](prompts/blind-drawing-test.md)。

注意：工具本身不会主动返回图片，但如果被测 Agent 拥有任意文件读取 + 看图工具，它仍可能自行打开导出的 PNG。严格的测试应在判分前禁用这类工具，或只把导出目录交给评委。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `AIPIXEL_DIR` | 默认状态目录（等价于 `--dir`，默认 `~/.aipixel-test`） |
| `AIPIXEL_EXPORT_DIR` | 默认导出目录（默认 `<dir>/exports`） |
| `AIPIXEL_ALLOW_PREVIEW=1` | 等价于 `--allow-preview`（仅 MCP 服务使用；盲测不要设） |
| `AIPIXEL_AUDIT=0` | 等价于 `--no-audit` |

CLI 和 MCP 服务都接受 `--dir`、`--export-dir`、`--no-audit`。MCP 服务另外接受 `--allow-preview`。

## 与 AI 像素工坊相比的改造

- 把 DSH Go 专属的 `pixel_studio` 工具抽成 MCP stdio 服务 + CLI，不再绑定某个 App/框架。
- 默认移除工具结果里的图片附件；新增 `--allow-preview` 显式开启预览，测试默认无图像通道。
- 新增 `audit.jsonl` 审计日志，便于盲测复盘。
- `reset` 支持同时设置调色板和标题；状态目录按测试隔离。
- 保留了原版的核心保证：真实 64×64、17 色索引、同一套操作、512 条原子 ops、`expectedRevision`、撤销/重做、PNG/JSON 导出。
- 核心引擎改编自 `local-pixel-studio 0.1.1`，去掉 DSH 面板依赖。

## 限制

- 画布固定 64×64，不支持图层、画笔工具或文本渲染。
- 分隔进程不要并发写同一个 `--dir`（单进程内调用是串行的）。
- 状态文件上限 4 MiB；历史最多 30 步。
- 不内置评分模型；提供提示词和人工/评委打分模板。

## 目录结构

```
AipixelTest/
├── bin/cli.js            # CLI 入口
├── bin/mcp.js            # MCP stdio 入口
├── src/engine.js         # 画布、操作、PNG、持久化
├── src/service.js        # action 分发（MCP/CLI 共用）
├── src/tools.js          # MCP 工具 schema 与描述
├── src/options.js        # 参数解析与帮助
├── src/mcp.js            # MCP JSON-RPC 服务
├── test/                 # node:test 测试
├── prompts/              # 盲绘测试提示词与评分表
└── README.md
```

## English quick start

AipixelTest is a dependency-free MCP server and CLI that gives any AI agent a real 64×64 indexed pixel canvas for **blind drawing tests**. By default every tool response is text/JSON only — no images are returned.

```bash
git clone https://github.com/vaseft/AipixelTest.git
cd AipixelTest
npm test
node bin/mcp.js --dir ./runs/agent-01
```

Point your MCP client at `node /abs/path/AipixelTest/bin/mcp.js --dir /abs/path/runs/agent-01`. The only tool is `pixel_studio` with actions `read`, `apply`, `undo`, `redo`, `reset`, `export`; pass the latest `expectedRevision` on every mutation. See [`prompts/blind-drawing-test.md`](prompts/blind-drawing-test.md) for the test protocol and scoring sheet.

## License

MIT
