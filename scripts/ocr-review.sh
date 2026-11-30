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
# 可用环境变量调参：
#   OCR_EFFORT       审查力度，默认 low
#   OCR_TIMEOUT      单次并发预算（分钟），默认 12
#   OCR_CONCURRENCY  并发子任务数，默认 4
#   OCR_ARGS         附加参数（按空白切分；不支持换行）
#   OCR_LOG          报告路径，默认 <repo>/.ocr-review.log（并发时各自指定，避免互相覆盖）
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
# 后面要用假 HOME 做路径前缀判断，而 mktemp 返回的路径本身可能含软链
# （macOS 的 TMPDIR 在 /var 下，/var 是 /private/var 的软链），先规范化一次，
# 否则「解析后的路径」和「未解析的前缀」永远对不上。
FAKE_HOME_REAL=$(cd "$FAKE_HOME" && pwd -P)

# trap 要在开始创建文件之前就位，避免中途失败留下垃圾
cleanup() {
  rm -rf "$FAKE_HOME"
}
trap cleanup EXIT

mkdir -p "$FAKE_HOME/.opencodereview/sessions"
ln -sfn "$REAL_CONFIG" "$FAKE_HOME/.opencodereview/config.json"

# 覆盖 HOME 会让 git 看不到真实的全局配置（core.excludesfile / safe.directory /
# diff.* 等），可能静默改变 diff 结果。
# git 会**同时**读 $XDG_CONFIG_HOME/git/config 和 ~/.gitconfig，所以不能二选一：
# 直接把真实文件软链进假 HOME，比 GIT_CONFIG_GLOBAL 更靠谱（后者要 git ≥ 2.32，
# 而且管不到默认全局忽略文件 $XDG_CONFIG_HOME/git/ignore）。
# XDG_CONFIG_HOME 被自定义时 env 没变、git 仍读真实路径，这里就不用管。
if [ -z "${XDG_CONFIG_HOME:-}" ] && [ -d "${REAL_HOME}/.config/git" ]; then
  mkdir -p "$FAKE_HOME/.config"
  ln -sfn "${REAL_HOME}/.config/git" "$FAKE_HOME/.config/git"
fi
if [ -f "${REAL_HOME}/.gitconfig" ]; then
  ln -sfn "${REAL_HOME}/.gitconfig" "$FAKE_HOME/.gitconfig"
fi

# 配置项内部以 ~/ 开头的路径会解析到假 HOME（典型：core.excludesfile = ~/.gitignore_global），
# 文件不存在时 git 静默忽略，diff 结果可能变。把 HOME 根目录下的这类真实文件软链进来。
# 创建前必须确认落点在假 HOME 内部：父目录若是软链指向真实目录（~/.config/git
# 已整体软链的情况），往里面写会写穿到真实 HOME。解析到假 HOME 之外的直接跳过——
# 那种情况本来就已经可达。目标已存在（含软链）时跳过，同样是为了不碰真实文件。
#
# 路径解析用逐级 cd + pwd -P，不用 `realpath -m`：后者是 GNU coreutils 扩展，
# macOS/BSD 上不可用，而这里恰恰要照顾 macOS。
normalize_path() {
  local path="$1"
  local suffix=""
  while [ ! -d "$path" ]; do
    suffix="/$(basename "$path")${suffix}"
    local up
    up=$(dirname "$path")
    [ "$up" = "$path" ] && break
    path="$up"
  done
  printf '%s%s' "$(cd "$path" 2>/dev/null && pwd -P)" "$suffix"
}
# 已知残留：include.path 里的**相对**路径以配置文件位置为基准解析，这里覆盖不到。
while IFS= read -r line; do
  value="${line#* }"
  case "$value" in
    "~/"*) ;;
    *) continue ;;
  esac
  rel="${value#\~/}"
  case "$rel" in
    ""|..|../*|*/..|*/../*) continue ;;
  esac
  target="${REAL_HOME}/${rel}"
  dest="${FAKE_HOME}/${rel}"
  # -f：只软链普通文件，目录/fifo 之类放过
  if [ -f "$target" ] && [ ! -e "$dest" ] && [ ! -L "$dest" ]; then
    parent=$(dirname "$dest")
    case "$(normalize_path "$parent")" in
      "${FAKE_HOME_REAL}"|"${FAKE_HOME_REAL}"/*)
        mkdir -p "$parent"
        ln -sfn "$target" "$dest"
        ;;
    esac
  fi
done < <(HOME="$REAL_HOME" git config --global --get-regexp '^(core\.(excludesfile|attributesfile)|include\.path)$' 2>/dev/null || true)

# 并发跑时用 OCR_LOG 各自指定，否则后跑的会覆盖前一份报告
LOG="${OCR_LOG:-$REPO_ROOT/.ocr-review.log}"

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
  # read -a 读 here-string 时只取第一行，多行输入会静默丢参数，这里直接拒绝
  if [[ "${OCR_ARGS}" == *$'\n'* ]]; then
    echo "OCR_ARGS 不支持换行，多个参数请用空格分隔" >&2
    exit 2
  fi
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
