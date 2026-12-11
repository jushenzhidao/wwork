#!/usr/bin/env node
// 运行前提检查：把"能不能跑"变成一份机器可读的 JSON，供 wbd doctor / 私有化安装前检查调用。
// 只输出布尔与标识，绝不出打印任何密钥内容。
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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
  credentials: { providerKeyEnv: null, providerKeyPresent: false },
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
report.repo.dirty = Boolean(gitSafe(["status", "--porcelain"]));

if (report.profile.configPresent) {
  const text = readFileSync(configFile, "utf8");
  // 只提取 provider 标识与默认模型，不读 key 值
  for (const m of text.matchAll(/^\s{2}([a-z_]+):\s*$/gim)) {
    const name = m[1];
    if (!["providers", "custom_provider", "models"].includes(name)) report.profile.providers.push(name);
  }
  const keyEnv = text.match(/api_key_env:\s*([A-Z0-9_]+)/);
  if (keyEnv) {
    report.credentials.providerKeyEnv = keyEnv[1];
    report.credentials.providerKeyPresent = Boolean(process.env[keyEnv[1]]);
  }
  const model = text.match(/default_model:\s*(\S+)/);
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
