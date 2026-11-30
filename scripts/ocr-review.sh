#!/usr/bin/env bash
# ============================================================
# 在沙箱里跑 ocr review 的包装。
#
# ocr 要把会话写到 ~/.opencodereview/sessions/，某些沙箱里该路径只读，
# 会报 "mkdir ...: read-only file system"。这里把 HOME 指到仓库内的假目录，
# 只软链真实的 config（含 LLM 配置），用完自动清掉。
#
# 用法：
#   scripts/ocr-review.sh            # 审最近一次提交（HEAD）
#   scripts/ocr-review.sh <commit>   # 审指定提交
#   scripts/ocr-review.sh --from abc123   # 自定义范围（参数原样传给 ocr）
#
# 可用环境变量调参：OCR_EFFORT（默认 low）、OCR_TIMEOUT（默认 12 分钟）、
# OCR_CONCURRENCY（默认 4）、OCR_ARGS（附加参数）。
# ============================================================

set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO_ROOT"

if ! command -v ocr >/dev/null 2>&1; then
  echo "找不到 ocr 命令（OpenCodeReview CLI），先确认它已安装并在 PATH 里" >&2
  exit 127
fi

REAL_CONFIG="${HOME}/.opencodereview/config.json"
if [ ! -f "$REAL_CONFIG" ]; then
  echo "找不到 ocr 配置 $REAL_CONFIG，先跑一次 ocr config provider 配好 provider" >&2
  exit 1
fi

FAKE_HOME="$REPO_ROOT/.ocr-home"
mkdir -p "$FAKE_HOME/.opencodereview/sessions"
ln -sfn "$REAL_CONFIG" "$FAKE_HOME/.opencodereview/config.json"

cleanup() {
  rm -rf "$FAKE_HOME"
}
trap cleanup EXIT

LOG="$REPO_ROOT/.ocr-review.log"

# 第一个参数不是选项时，当作要审的提交
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then
  REF="$1"
  shift
  set -- --commit "$REF" "$@"
fi

# shellcheck disable=SC2086
HOME="$FAKE_HOME" ocr review \
  --exclude '.ocr-home/**' \
  --effort "${OCR_EFFORT:-low}" \
  --timeout "${OCR_TIMEOUT:-12}" \
  --concurrency "${OCR_CONCURRENCY:-4}" \
  -o "$LOG" \
  "$@" ${OCR_ARGS:-}

echo ""
echo "报告已写入 $LOG"
