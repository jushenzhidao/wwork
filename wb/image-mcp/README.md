# image-mcp —— 让 MiniMax Code 能生成图片

上游的 `promptCapabilities.image` 只表示**能读图**，不能生成。本服务用 MCP 补上生成能力，
**不改任何上游文件**：一个 stdio MCP 服务 + 工作区里的 `.mcp.json`。

## 为什么走 MCP 而不是加内置工具

| | MCP（本方案） | 改内置工具 |
|---|---|---|
| 改上游文件 | 0 | 需改工具定义、实现、注册、桌面包装 |
| 合并成本 | 无 | 每次上游动工具层都要重新对齐 |
| 私有化 | 单文件 Node 脚本，无依赖 | 跟随整仓构建 |
| 换模型/网关 | 只改环境变量 | 改代码 |

判据回到 `FORK.md`：**上游若将来原生支持，我们能否一行不改地删掉自己的东西？** 能，所以选 MCP。

## 安装

```bash
# 1. 复制模板到你的工作区根目录
cp wb/image-mcp/mcp.template.json /path/to/workspace/.mcp.json
# 2. 改三处：args 里的绝对路径、WB_IMAGE_BASE_URL、WB_IMAGE_MODEL
# 3. 导出令牌（不要写进 .mcp.json）
export WB_IMAGE_API_KEY=sk-...
```

`.mcp.json` 只在**会话主工作区根目录**被读取，不向上搜索父目录。

## 工具契约

`image_generate`

| 参数 | 类型 | 说明 |
|---|---|---|
| `prompt` | string | 必填。主体、材质、背景、光线、用途 |
| `size` | string | 如 `1024x1024`，默认取 `WB_IMAGE_SIZE` |
| `n` | int 1–4 | 张数，默认 1；一次调用超过 4 张请拆开 |
| `model` | string | 默认取 `WB_IMAGE_MODEL` |
| `out_dir` | string | 相对工作区，默认 `.wb/images` |

返回（文本 JSON）：

```json
{ "ok": true, "model": "flux-3-image", "request_id": "…", "duration_ms": 16239,
  "usage": { "generated_images": 1 },
  "files": [{ "path": ".wb/images/img-…-1.png", "bytes": 222315, "sha256": "7e28f188…" }] }
```

失败返回 `isError: true` 与原因，**不会**伪装成功。

## 已实测

| 检查 | 结果 |
|---|---|
| 独立调用（不经过模型） | 1024×1024 PNG，222KB，16.2s，带 `request_id` |
| agent 端到端（`mcode exec`） | gpt-5.4-mini 触发工具调用 → 落盘 `mug-grey.png`（195KB）→ 退出码 0 |
| 画面质量 | 灰色陶瓷杯、浅灰无缝背景、无文字无水印 |
| 事件流 | 236 条事件，`item.*` 里有 `tool_call`，usage 56,189 tokens |

## 三个已踩过的坑

1. **网关会返回 HTTP 200 但 body 是 `{"error":…}`**——服务里显式判定 `body.error`，否则会把失败当成功。
2. **取件地址可能需要/不需要鉴权**——先匿名取，401/403 再带 Bearer 重试，两种都失败才报错。
3. **stdout 是协议通道**——任何 `console.log` 都会破坏协议，日志一律走 stderr。

## 运维注意

- `custom_provider` 只认 `config.yaml` 里声明过的模型；换模型要先 `mcode provider add`，否则报
  `Model "…" is not available for the "custom_provider" route`。
- 上游若把某个模型打到限额，会返回 `429 The account quota is exhausted`，这属于**渠道额度**，
  不是我们本地预算；策略层要能区分这两类（本服务把它标成「瞬态」）。
