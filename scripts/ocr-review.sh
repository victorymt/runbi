#!/usr/bin/env bash
# ============================================================
# 在沙箱里跑 ocr review 的包装。
#
# ocr 要把会话写到 ~/.opencodereview/sessions/，某些沙箱里该路径只读，
# 会报 "mkdir ...: read-only file system"。这里把 HOME 指到一个临时目录，
# 只软链真实的 config（含 LLM 配置），用完自动清掉。
#
# 假 HOME 放仓库外的临时目录，原因：
# - 并发跑两次不会互相同步 rm -rf 掉对方会话
# - 含真实凭据的 config 软链不会落进工作区（只靠 .gitignore 兜底不够）
# - 目录权限收紧到 077，会话内容（代码片段/提示词）不对外可读
#
# 用法：
#   scripts/ocr-review.sh                # 审最近一次提交（HEAD）
#   scripts/ocr-review.sh <commit>       # 审指定提交
#   scripts/ocr-review.sh --from abc123  # 自定义范围（参数原样传给 ocr）
#
# 可用环境变量调参：OCR_EFFORT（默认 low）、OCR_TIMEOUT（默认 12 分钟）、
# OCR_CONCURRENCY（默认 4）、OCR_ARGS（附加参数，按空白切分）。
# ============================================================

set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO_ROOT"

if ! command -v ocr >/dev/null 2>&1; then
  echo "找不到 ocr 命令（OpenCodeReview CLI），先确认它已安装并在 PATH 里" >&2
  exit 127
fi

REAL_HOME="${HOME}"
REAL_CONFIG="${REAL_HOME}/.opencodereview/config.json"
if [ ! -f "$REAL_CONFIG" ]; then
  echo "找不到 ocr 配置 $REAL_CONFIG，先跑一次 ocr config provider 配好 provider" >&2
  exit 1
fi

# 会话内容含代码片段，别让同机其他用户读
umask 077
FAKE_HOME=$(mktemp -d "${TMPDIR:-/tmp}/ocr-home.XXXXXX")

# trap 要在开始创建文件之前就位，避免中途失败留下垃圾
cleanup() {
  rm -rf "$FAKE_HOME"
}
trap cleanup EXIT

mkdir -p "$FAKE_HOME/.opencodereview/sessions"
ln -sfn "$REAL_CONFIG" "$FAKE_HOME/.opencodereview/config.json"

# 覆盖 HOME 会让 git 看不到真实的全局配置（core.excludesfile / safe.directory /
# diff.* 等），可能静默改变 diff 结果。把全局配置显式指回去。
# git 的全局配置有两个位置：传统 ~/.gitconfig 和 XDG 的 ~/.config/git/config。
if [ -f "${REAL_HOME}/.gitconfig" ]; then
  export GIT_CONFIG_GLOBAL="${REAL_HOME}/.gitconfig"
elif [ -f "${REAL_HOME}/.config/git/config" ]; then
  export GIT_CONFIG_GLOBAL="${REAL_HOME}/.config/git/config"
fi

LOG="$REPO_ROOT/.ocr-review.log"

# 第一个参数不是选项时，当作要审的提交（校验一下，别把范围表达式塞进 --commit）
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then
  REF="$1"
  if [ -z "$REF" ] || ! git rev-parse --verify --quiet "${REF}^{commit}" >/dev/null; then
    echo "不是有效的提交引用：'${REF}'（要传范围请用 --from <ref>）" >&2
    exit 2
  fi
  shift
  set -- --commit "$REF" "$@"
fi

# OCR_ARGS 只按空白分词，不做通配符展开：
# 未加引号的 ${OCR_ARGS} 放进数组赋值里仍然会做 pathname expansion，
# 例如 OCR_ARGS='--include *.md' 会被展开成仓库里的文件名列表。
# read -a 只分词、不 glob。
EXTRA_ARGS=()
if [ -n "${OCR_ARGS:-}" ]; then
  read -r -a EXTRA_ARGS <<< "${OCR_ARGS}"
fi

# 最后一段用 ${arr[@]+...} 形式：bash < 4.4（macOS 自带 3.2）在 set -u 下
# 展开空数组会报 unbound variable，而默认参数正好是空数组。
HOME="$FAKE_HOME" ocr review \
  --effort "${OCR_EFFORT:-low}" \
  --timeout "${OCR_TIMEOUT:-12}" \
  --concurrency "${OCR_CONCURRENCY:-4}" \
  -o "$LOG" \
  "$@" ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}

echo ""
echo "报告已写入 $LOG"
