#!/usr/bin/env node
/**
 * image-mcp —— 给 MiniMax Code 提供图片生成能力的 MCP 服务（stdio）。
 *
 * 设计约束：
 * - 只依赖 Node 内置模块，不需要 pnpm 安装，私有化可单文件分发；
 * - 不接触任何密钥文件，key 只从环境变量读，绝不写日志；
 * - 产物落工作区磁盘并回传 sha256，便于上层做资产版本与去重。
 *
 * 环境变量：
 *   WB_IMAGE_BASE_URL  OpenAI 兼容网关根地址（如 https://gw.example.com）
 *   WB_IMAGE_API_KEY   推理令牌（sk-…），只读不打印
 *   WB_IMAGE_MODEL     默认模型（如 flux-3-image）
 *   WB_IMAGE_SIZE      默认尺寸，默认 1024x1024
 *   WB_WORKSPACE       工作区根；默认进程 cwd
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const PROTOCOL_VERSION = "2024-11-05";
const BASE = (process.env.WB_IMAGE_BASE_URL || "").replace(/\/+$/, "");
const KEY = (process.env.WB_IMAGE_API_KEY || "").trim();
const DEFAULT_MODEL = process.env.WB_IMAGE_MODEL || "flux-3-image";
const DEFAULT_SIZE = process.env.WB_IMAGE_SIZE || "1024x1024";
const WORKSPACE = resolve(process.env.WB_WORKSPACE || process.cwd());

const tools = [
  {
    name: "image_generate",
    description:
      "生成图片并保存到工作区。返回文件相对路径、字节数与 sha256。适合产品图、主图、概念图；" +
      "一次调用只生成 1-4 张，超过请分多次调用。失败会返回错误原因，不要假设成功。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "图片描述。写清主体、材质、背景、光线与用途。" },
        size: { type: "string", description: "尺寸，如 1024x1024 / 1344x768，默认取服务配置" },
        n: { type: "integer", minimum: 1, maximum: 4, description: "张数，默认 1" },
        model: { type: "string", description: "模型名，默认取服务配置" },
        out_dir: { type: "string", description: "相对工作区的输出目录，默认 .wb/images" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
];

function log(msg) {
  // 只能写 stderr：stdout 是协议通道，混入任何字符都会让客户端解析失败
  process.stderr.write(`[image-mcp] ${msg}\n`);
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
function fail(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

function textResult(payload, isError = false) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: "text", text }], isError };
}

async function fetchBytes(url) {
  // 供应商的取件地址通常不需要鉴权；带 auth 先试更省一次请求，失败再降级
  for (const withAuth of [false, true]) {
    const res = await fetch(url, {
      headers: withAuth && KEY ? { Authorization: `Bearer ${KEY}` } : {},
      redirect: "follow",
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (!withAuth && (res.status === 401 || res.status === 403)) continue;
    throw new Error(`取件失败 HTTP ${res.status}`);
  }
  throw new Error("取件失败：鉴权与匿名两种方式都被拒绝");
}

async function generate(args) {
  if (!BASE) throw new Error("未配置 WB_IMAGE_BASE_URL");
  if (!KEY) throw new Error("未配置 WB_IMAGE_API_KEY");

  const prompt = String(args?.prompt ?? "").trim();
  if (prompt.length < 2) throw new Error("prompt 不能为空");
  const n = Math.min(Math.max(Number(args?.n ?? 1) || 1, 1), 4);
  const size = String(args?.size || DEFAULT_SIZE);
  const model = String(args?.model || DEFAULT_MODEL);
  const outDir = String(args?.out_dir || ".wb/images");

  const started = Date.now();
  const res = await fetch(`${BASE}/v1/images/generations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model, prompt, n, size }),
    signal: AbortSignal.timeout(180_000),
  });

  const raw = await res.text();
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`响应不是 JSON（HTTP ${res.status}）：${raw.slice(0, 160)}`);
  }
  // 实测过的坑：网关可能返回 HTTP 200 但 body 是 {"error":…}
  if (!res.ok || body.error) {
    const msg = body?.error?.message || body?.message || raw.slice(0, 160);
    const cls = res.status === 429 || res.status >= 500 ? "瞬态" : "永久";
    throw new Error(`${cls}错误 HTTP ${res.status}：${msg}`);
  }

  const items = Array.isArray(body.data) ? body.data : [];
  if (items.length === 0) throw new Error("响应没有 data，无法取图");

  const targetDir = isAbsolute(outDir) ? outDir : join(WORKSPACE, outDir);
  await mkdir(targetDir, { recursive: true });

  const files = [];
  for (const [i, item] of items.entries()) {
    const bytes = item?.b64_json
      ? Buffer.from(item.b64_json, "base64")
      : item?.url
        ? await fetchBytes(item.url)
        : null;
    if (!bytes) throw new Error(`第 ${i + 1} 张既无 b64_json 也无可用 url`);

    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const name = `img-${started}-${i + 1}.png`;
    const abs = join(targetDir, name);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, bytes);
    files.push({ path: relative(WORKSPACE, abs), bytes: bytes.length, sha256 });
  }

  return {
    ok: true,
    model,
    size,
    request_id: res.headers.get("x-oneapi-request-id") || res.headers.get("x-request-id") || null,
    duration_ms: Date.now() - started,
    usage: body.usage ?? null,
    files,
  };
}

const handlers = {
  initialize: (params) => ({
    protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "wb-image-mcp", version: "0.1.0" },
  }),
  "tools/list": () => ({ tools }),
  "tools/call": async (params) => {
    if (params?.name !== "image_generate") {
      return textResult(`未知工具：${params?.name ?? "(空)"}`, true);
    }
    try {
      return textResult(await generate(params.arguments ?? {}));
    } catch (err) {
      log(`generate failed: ${err.message}`);
      return textResult(`图片生成失败：${err.message}`, true);
    }
  },
  ping: () => ({}),
};

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log("收到无法解析的行，已忽略");
      continue;
    }
    if (msg.id === undefined) continue; // notification，无需响应

    const handler = handlers[msg.method];
    if (!handler) {
      fail(msg.id, -32601, `未实现的方法：${msg.method}`);
      continue;
    }
    try {
      reply(msg.id, await handler(msg.params));
    } catch (err) {
      fail(msg.id, -32603, String(err?.message ?? err));
    }
  }
});

process.stdin.on("end", () => process.exit(0));
log(`ready (workspace=${WORKSPACE}, base=${BASE ? "已配置" : "缺失"}, key=${KEY ? "已配置" : "缺失"})`);
