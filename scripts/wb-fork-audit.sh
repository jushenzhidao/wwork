#!/usr/bin/env bash
# 标记审计：确保没有"未打标记就改上游文件"的情况。
# 退出码：0 通过；1 有违规；2 环境/参数问题。
# 兼容 macOS 自带 bash 3.2（不使用 mapfile / 关联数组）。
set -uo pipefail

cd "$(dirname "$0")/.." || exit 2

BASE="${WB_FORK_BASE:-$(git for-each-ref --sort=-creatordate \
  --format='%(refname:short)' 'refs/tags/upstream-base/*' | head -1)}"
if [ -z "${BASE}" ]; then
  echo "审计失败：找不到 upstream-base/* 基线标签" >&2
  exit 2
fi

# 允许的新增路径（新文件不产生冲突，但要有归属）
ALLOW_NEW_RE='^(wb/|FORK\.md$|scripts/wb-fork-[a-z-]+\.sh$)'
DELETIONS="wb/fork-deletions.txt"
MARK='WB-FORK:'

violations=0
total=0

echo "基线：${BASE}"
echo
printf '%-4s %-52s %s\n' "状态" "路径" "判定"
printf '%-4s %-52s %s\n' "----" "----------------------------------------------------" "----"

while IFS=$'\t' read -r status path; do
  [ -z "${status:-}" ] && continue
  total=$((total + 1))
  kind="${status:0:1}"
  verdict=""

  # 自有叠加层内的任何改动都允许：它们不碰上游语义
  if [[ "${path}" =~ ${ALLOW_NEW_RE} ]]; then
    printf '%-4s %-52s %s\n' "${kind}" "${path}" "自有路径·允许"
    continue
  fi

  case "${kind}" in
    A)
      if [[ "${path}" =~ ${ALLOW_NEW_RE} ]]; then
        verdict="新增·允许"
      else
        verdict="新增·未归类（请放 wb/ 或登记到本源）"
        violations=$((violations + 1))
      fi
      ;;
    M)
      if git diff "${BASE}" HEAD -- "${path}" | grep -qE "^\+.*${MARK}"; then
        verdict="修改·已标记"
      else
        verdict="修改·缺少 ${MARK} 标记"
        violations=$((violations + 1))
      fi
      ;;
    D)
      if [ -f "${DELETIONS}" ] && grep -qF "${path}" "${DELETIONS}"; then
        verdict="删除·已登记"
      else
        verdict="删除·未登记（写入 ${DELETIONS}）"
        violations=$((violations + 1))
      fi
      ;;
    *)
      verdict="状态 ${status}·不允许（重命名请拆成新增 + 登记删除）"
      violations=$((violations + 1))
      ;;
  esac

  printf '%-4s %-52s %s\n' "${kind}" "${path}" "${verdict}"
done < <(git diff --name-status --no-renames "${BASE}" HEAD)

echo
if [ "${total}" -eq 0 ]; then
  echo "审计通过：相对 ${BASE} 没有任何改动"
  exit 0
fi
if [ "${violations}" -gt 0 ]; then
  echo "审计未通过：${violations}/${total} 处违规。"
  echo "规则：新代码放 wb/；改上游文件必须写 ${MARK} 注释；删除必须登记到 ${DELETIONS}。"
  exit 1
fi
echo "审计通过：${total} 处改动均有归属或标记。"
