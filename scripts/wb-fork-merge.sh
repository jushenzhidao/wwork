#!/usr/bin/env bash
# 合并上游：fetch → merge → 审计 → 安装 → 构建 → 冒烟，失败自动回滚。
# 用法：bash scripts/wb-fork-merge.sh [--dry-run]
set -uo pipefail

cd "$(dirname "$0")/.." || exit 2

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

step() { printf '\n=== %s ===\n' "$1"; }
die()  { printf '失败：%s\n' "$1" >&2; exit 1; }

# 0. 前置检查
step "0. 前置检查"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "工作区不干净，先提交或 stash（已跟踪文件）"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "${BRANCH}" = "wb/main" ] || die "当前分支是 ${BRANCH}，请在 wb/main 上合并"
git remote get-url upstream >/dev/null 2>&1 || die "缺少 upstream 远端"
echo "分支 ${BRANCH}，工作区干净"

# 1. 抓取上游
step "1. 抓取上游"
git fetch upstream --tags --prune || die "git fetch 失败"
UPSTREAM_SHA="$(git rev-parse upstream/main)"
BASE="$(git for-each-ref --sort=-creatordate --format='%(refname:short)' 'refs/tags/upstream-base/*' | head -1)"
echo "基线 ${BASE} → 上游 ${UPSTREAM_SHA:0:12}"

INCOMING="$(git log --oneline HEAD..upstream/main | wc -l | tr -d ' ')"
if [ "${INCOMING}" = "0" ]; then
  echo "已是最新，无需合并"
  exit 0
fi
echo "将合入 ${INCOMING} 个上游提交："
git log --oneline HEAD..upstream/main | head -20
[ "${DRY}" = "1" ] && { echo "dry-run：到此为止"; exit 0; }

# 2. 合并
step "2. 合并 upstream/main"
if ! git merge --no-edit upstream/main; then
  echo
  echo "有冲突，已停止（未自动解决）。冲突文件："
  git diff --name-only --diff-filter=U | sed 's/^/  /'
  echo
  echo "处理约定：只允许在带 WB-FORK: 标记的文件里解决冲突；解决后重跑本脚本。"
  echo "放弃合并：git merge --abort"
  exit 1
fi

# 3. 审计
step "3. 标记审计"
if ! bash scripts/wb-fork-audit.sh; then
  git merge --abort 2>/dev/null || git reset --hard HEAD~1
  die "审计未通过，已回滚合并"
fi

# 4. 安装与构建
step "4. 安装依赖并构建"
export PATH="${PATH}"
unset NODE_OPTIONS   # WorkBuddy 的 node shim 会让 pnpm 的硬链接落盘报 EIO
if ! pnpm install --no-frozen-lockfile --reporter=append-only; then
  git merge --abort 2>/dev/null || true
  die "pnpm install 失败，已回滚"
fi
if ! pnpm build; then
  git merge --abort 2>/dev/null || true
  die "构建失败，已回滚"
fi

# 5. 冒烟
step "5. 冒烟"
if ! node dist/cli.js --version; then
  die "CLI 无法运行"
fi
if [ -f wb/preflight.mjs ] && ! node wb/preflight.mjs >/dev/null; then
  die "preflight 未通过"
fi

# 6. 推进基线
step "6. 推进基线标签"
git tag -f "upstream-base/${UPSTREAM_SHA:0:7}" "${UPSTREAM_SHA}" >/dev/null
echo "基线已更新为 upstream-base/${UPSTREAM_SHA:0:7}"
echo
echo "完成。检查 diff 后推送：git push origin wb/main --tags"
