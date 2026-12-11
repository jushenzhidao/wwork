# Workbench Fork 纪律

本仓库是 [MiniMax-AI/minimax-code](https://github.com/MiniMax-AI/minimax-code) 的 fork，
用于承载 Workbench 的发行层与少量引擎补丁。**目标不是"改得动"，而是"每次上游更新都能一小时合完"。**

- 上游基线：`upstream-base/<sha>` 标签（当前 `upstream-base/eccd4e0`）
- 我们的分支：`wb/main`
- 上游远端：`git remote -v` 里的 `upstream`

## 1. 三条硬规则

1. **新代码只放新路径**：`wb/`（自有叠加层）、`scripts/wb-fork-*.sh`、`FORK.md`。
   新文件永远不产生冲突，这是 fork 可维护性的主要来源。
2. **要改上游文件，必须打标记**：在该文件的改动行附近写 `WB-FORK:` 注释，说明为什么必须改、
   以及上游若原生支持后该如何撤销。没有标记的改动一律视为违规，`scripts/wb-fork-audit.sh` 会拦住。
3. **不删除上游文件**。确需删除，写进 `wb/fork-deletions.txt`（每行：路径 + 理由），
   否则下次合并会被静默还原，产生"删了又回来"的幽灵问题。

## 2. 优先"扩展"而非"修改"

按代价从低到高选择手段，能用上层就不用下层：

| 需求 | 首选手段 | 是否改上游代码 |
|---|---|---|
| 品牌/项目规则 | `mcode acp --append-system-prompt-file` / `--system-prompt-file` | 否 |
| 模型接入 | `custom_provider`（指向自有 OpenAI 兼容网关） | 否 |
| 工具级审批 | ACP `session/request_permission` → 我们的审批 | 否 |
| 工具前后动作 | 插件 hooks（`PreToolUse` / `PostToolUse` / `Stop`） | 否 |
| 会话恢复 | ACP `session/resume` / `fork` | 否 |
| 发行默认值（遥测、更新、默认权限） | 配置文件 + 启动参数 | 否 |
| 按 token 硬熔断、产物事件、单进程多租户 | 引擎补丁 | **是**（需标记） |

判断标准：**上游若明天原生支持，我们能否一行不改地删掉自己的补丁？** 能，才允许打补丁。

## 3. 当前改动清单

| 路径 | 类型 | 说明 |
|---|---|---|
| `FORK.md` | 新增 | 本文件 |
| `wb/` | 新增 | 自有叠加层（preflight、品牌提示词模板、图片生成 MCP、后续 ACP 桥） |
| `wb/image-mcp/` | 新增 | 图片生成 MCP 服务：使 agent 具备出图能力，上游文件 0 改动 |
| `scripts/wb-fork-audit.sh` | 新增 | 标记审计，CI 与合并前必跑 |
| `scripts/wb-fork-merge.sh` | 新增 | 上游合并流程（fetch → merge → 审计 → 构建 → 冒烟） |

上游文件改动：**0 个**。这是当前状态，也是默认追求的状态。

## 4. 合并上游（每次上游发版后）

```bash
cd research/vendor/minimax-code
bash scripts/wb-fork-merge.sh          # 合并 + 审计 + 构建 + 冒烟，失败自动回滚
```

脚本做的事：

1. 要求工作区干净；
2. `git fetch upstream --tags`，打印将合入的上游提交；
3. `git merge upstream/main`；冲突时停下列出冲突文件，不自动解决；
4. 合并后跑 `scripts/wb-fork-audit.sh`（标记审计）；
5. `pnpm install --no-frozen-lockfile`（上游 lockfile 与源码快照常不一致）→ `pnpm build`；
6. 全部通过才移动 `upstream-base/<sha>` 标签并提交合并结果；任一失败执行 `git merge --abort`。

## 5. 两个已踩过的坑（写进流程）

### 5.1 `pnpm-lock.yaml` 每次安装都会变

上游的 lockfile 与源码快照不一致，`pnpm install` 必然重写它。若让它留在工作区，
合并脚本会一直判定"不干净"。处理：本地设为**不跟踪改动**，安装统一用 `--no-frozen-lockfile`。

```bash
git update-index --skip-worktree pnpm-lock.yaml   # 本机执行一次即可
```

代价：我们不锁自己的依赖版本。对"跟上游走"的 fork 这是可接受取舍；真要锁，应在 `wb/` 里放独立锁文件。

### 5.2 密钥是明文落在 config.yaml 里的

`mcode provider add --api-key-env` 并不会存 env 引用，而是把**值**写进
`~/.minimax-<profile>/config.yaml` 的 `apiKey`。当前权限已是 `600`，但仍是明文落盘。

- 交付客户时必须改为运行期注入（env 或文件挂载），不能把带 key 的 profile 打包；
- `node wb/preflight.mjs` 会报 `credentials.inlineApiKeyPresent` 与 `configMode`，
  CI 里应把"明文 key + 权限宽于 600"当作阻断项。

## 6. 冲突处理约定

- **冲突只允许出现在带 `WB-FORK:` 标记的文件里**。若冲突出现在未标记文件，说明有人违规改动，先查审计。
- 解决冲突时保留上游语义，把自己的补丁缩到最小；能改成"新增文件 + 一行注册"的，就重构成那种形态。
- 每次解决冲突后，在 `wb/merge-log.md` 追加一条：日期、上游版本、冲突文件、处理方式。

## 7. 已知的上游变更风险点

| 风险 | 观察点 | 应对 |
|---|---|---|
| `packages/tui/src/headless/events.ts` 事件契约 | `exec.completed` 字段 | 我们的 Go 适配器按字段解析，靠夹具测试锁定 |
| `config.yaml` 的 `custom_provider` 结构 | BYOK 字段变化 | 合并后跑一次 `mcode provider test` |
| ACP 能力声明 | `initialize` 返回的 `agentCapabilities` | 合并后跑 `node wb/preflight.mjs` 对比 |
| 依赖锁定 | `pnpm-lock.yaml` overrides | 固定用 `--no-frozen-lockfile` |
