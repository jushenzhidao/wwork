# wb/ — Workbench 叠加层

放"我们自己的、与上游零冲突"的代码。上游文件一个不改也能活，就放这里。

## 已有内容

| 文件 | 作用 |
|---|---|
| `preflight.mjs` | 运行前提检查：仓库版本、profile、provider、密钥是否就位、ACP 是否可达与能力清单。输出 JSON，`wbd doctor` 可直接调用。 |
| `system-prompt-brand.md` | 品牌/项目规则模板，通过 `mcode acp --append-system-prompt-file wb/system-prompt-brand.md` 注入，**不改引擎代码**。 |
| `fork-deletions.txt` | 允许删除的上游文件登记表（默认空；删上游文件必须写这里）。 |

## 使用

```bash
node wb/preflight.mjs                     # 人类可读 JSON
node wb/preflight.mjs | jq -e '.ok'       # CI 门禁

# 带品牌规则起 ACP，供 Go 控制面连接
node dist/cli.js acp --profile wbtest \
  --append-system-prompt-file wb/system-prompt-brand.md
```

## 规则

1. 这里可以自由新增文件、自由 import Node 内置模块；
2. **不要**在这里 import `packages/*` 的源码——那会把叠加层绑死在上游内部结构上，
   跨包引用请走 `dist/cli.js`、ACP 协议或已发布的 npm 包；
3. 需要改引擎行为的补丁不放在这里，放对应上游文件并打 `WB-FORK:` 标记。

规则全文见仓库根目录 `FORK.md`。
