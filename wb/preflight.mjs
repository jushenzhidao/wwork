#!/usr/bin/env node
// 运行前提检查：把"能不能跑"变成一份机器可读的 JSON，供 wbd doctor / 私有化安装前检查调用。
// 只输出布尔与标识，绝不出打印任何密钥内容。
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const profile = process.env.WB_MCODE_PROFILE || "wbtest";
const cli = join(root, "dist", "cli.js");
const configFile = join(homedir(), `.minimax-${profile}`, "config.yaml");
const report = {
  ok: false,
  checkedAt: new Date().toISOString(),
  repo: { root, branch: null, commit: null, upstreamBase: null, dirty: false },
  runtime: { node: process.version, cliPresent: existsSync(cli) },
  profile: { name: profile, configPresent: existsSync(configFile), providers: [], defaultModel: null },
  credentials: {
    // 只报"有没有"，不读值：配置里可能是明文 apiKey，也可能是 env 引用
    inlineApiKeyPresent: false,
    providerKeyEnv: null,
    providerKeyPresent: false,
    configMode: null,
  },
  acp: { reachable: false, capabilities: null, error: null },
};

const { execFileSync } = await import("node:child_process");
function gitSafe(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
report.repo.branch = gitSafe(["rev-parse", "--abbrev-ref", "HEAD"]);
report.repo.commit = (gitSafe(["rev-parse", "HEAD"]) || "").slice(0, 12) || null;
report.repo.upstreamBase = gitSafe(["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)",
  "refs/tags/upstream-base/*"])?.split("\n")[0] || null;
// 只把“已跟踪文件的未提交改动”算脏：构建残留与本地 store 不应阻止合并
report.repo.dirty = Boolean(gitSafe(["status", "--porcelain", "--untracked-files=no"]));

if (report.profile.configPresent) {
  const text = readFileSync(configFile, "utf8");
  const mode = statSync(configFile).mode & 0o777;
  report.credentials.configMode = mode.toString(8).padStart(3, "0");
  if ((mode & 0o077) !== 0) {
    // 密钥明文入库时，权限过宽就是事故；这里只提示，不改用户文件
    report.credentials.configTooOpen = true;
  }

  // 顶层 custom_provider: 下的 provider 名称（不读其值）
  const providerBlock = text.match(/^custom_provider:\n([\s\S]*?)(?=^\S|$(?![\s\S]))/m);
  if (providerBlock) {
    for (const m of providerBlock[1].matchAll(/^ {2}([A-Za-z0-9_-]+):/gm)) {
      report.profile.providers.push(m[1]);
    }
  }

  report.credentials.inlineApiKeyPresent = /^\s*apiKey:\s*\S+/m.test(text);
  const keyEnv = text.match(/apiKeyEnv:\s*([A-Z0-9_]+)/) || text.match(/api_key_env:\s*([A-Z0-9_]+)/);
  if (keyEnv) {
    report.credentials.providerKeyEnv = keyEnv[1];
    report.credentials.providerKeyPresent = Boolean(process.env[keyEnv[1]]);
  }
  const model = text.match(/^defaultModel:\s*(\S+)/m) || text.match(/^\s*default_model:\s*(\S+)/m);
  if (model) report.profile.defaultModel = model[1];
}

// ACP 握手：确认协议可达并记录能力声明，用于发现上游能力漂移
if (existsSync(cli)) {
  report.acp = await new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [cli, "acp", "--profile", profile], {
      cwd: root,
      env: { ...process.env, NODE_OPTIONS: "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    const done = (value) => {
      child.kill();
      resolvePromise(value);
    };
    const timer = setTimeout(() => done({ reachable: false, capabilities: null, error: "initialize timeout" }), 8000);
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== 1 || !msg.result) continue;
          clearTimeout(timer);
          done({ reachable: true, capabilities: msg.result.agentCapabilities ?? null, error: null });
        } catch {
          /* 未完整的行，等下一次数据 */
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ reachable: false, capabilities: null, error: String(err.message).slice(0, 120) });
    });
    child.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true } },
    }) + "\n");
  });
}

report.ok = report.runtime.cliPresent && report.acp.reachable;
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
