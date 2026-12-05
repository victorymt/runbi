// ============================================================
// 文本修订对比（Diff）：给 AI 结果卡提供「编辑部红笔校样」视图。
//
// 设计取舍：
// 1. 中英文混排按「汉字逐字、ASCII 词/数字整词、标点/空白独立」切分：
//    中文润色常只改一两个字，按词切不准；英文按字切又会把单词拆烂。
// 2. 先剥离公共前后缀，再用 LCS 求最小编辑序列；
//    遇到超长段落（中间段 token 乘积超过上限）自动降级为句级 diff，
//    避免极端输入下 O(N*M) 内存/耗时卡住手机浏览器。
// ============================================================

export type DiffOp = 'equal' | 'delete' | 'insert'

export interface DiffPart {
  op: DiffOp
  text: string
}

export interface DiffStats {
  beforeChars: number
  afterChars: number
  deltaChars: number
  hasChanges: boolean
}

/** LCS 动态规划矩阵单元格上限（约 25 万格，手机端耗时 < 10ms） */
export const MAX_LCS_CELLS = 250_000

/**
 * 中英文混排切词：
 * - 连续 ASCII 字母/数字/下划线/连字符/撇号保留为整词（如 don't、v2.0 里的词）
 * - 连续空白（空格/制表符/换行）按单个 token 处理或拆分
 * - 其余字符（汉字、标点、emoji 等）按完整 Unicode 码点逐字切分
 */
export function tokenizeForDiff(text: string): string[] {
  if (!text) return []
  const tokens: string[] = []
  const re = /[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*|\r?\n|[ \t]+|[\s\S]/gu
  let match: RegExpExecArray | null = re.exec(text)
  while (match !== null) {
    tokens.push(match[0])
    match = re.exec(text)
  }
  return tokens
}

/** 超长段落降级用的句级切分：保留标点与空白，拼接后严格还原原文 */
function tokenizeSentences(text: string): string[] {
  if (!text) return []
  const parts: string[] = []
  let start = 0
  const boundary = /[。！？；.!?\n]/
  for (let i = 0; i < text.length; i++) {
    if (boundary.test(text[i])) {
      parts.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}

/** 合并相邻同类型片段，并剔除空文本片段，方便渲染与断言 */
function compactParts(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = []
  for (const part of parts) {
    if (!part.text) continue
    const last = out[out.length - 1]
    if (last && last.op === part.op) {
      last.text += part.text
    } else {
      out.push({ op: part.op, text: part.text })
    }
  }
  return out
}

/** 对两个已切分序列跑标准 LCS 回溯（调用方已剥离公共前后缀且校验过矩阵上限） */
function lcsDiff(a: string[], b: string[]): DiffPart[] {
  const n = a.length
  const m = b.length
  const stride = m + 1
  // 用一维 Int32Array 存 DP 表，避免创建数千个小数组触发 GC 抖动
  const dp = new Int32Array((n + 1) * stride)

  for (let i = n - 1; i >= 0; i--) {
    const row = i * stride
    const nextRow = (i + 1) * stride
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1
      } else {
        const down = dp[nextRow + j]
        const right = dp[row + j + 1]
        dp[row + j] = down >= right ? down : right
      }
    }
  }

  const parts: DiffPart[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      parts.push({ op: 'equal', text: a[i] })
      i++
      j++
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      parts.push({ op: 'delete', text: a[i] })
      i++
    } else {
      parts.push({ op: 'insert', text: b[j] })
      j++
    }
  }
  while (i < n) {
    parts.push({ op: 'delete', text: a[i] })
    i++
  }
  while (j < m) {
    parts.push({ op: 'insert', text: b[j] })
    j++
  }
  return parts
}

/** 剥离公共前后缀后对中间段做 LCS；若中间段超出单元格上限返回 null 供外层降级 */
function diffTokenLists(a: string[], b: string[]): DiffPart[] | null {
  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++

  let suffix = 0
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }

  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)

  const parts: DiffPart[] = []
  if (prefix > 0) parts.push({ op: 'equal', text: a.slice(0, prefix).join('') })

  if (midA.length === 0 && midB.length === 0) {
    // 完全相同，无需计算
  } else if (midA.length === 0) {
    parts.push({ op: 'insert', text: midB.join('') })
  } else if (midB.length === 0) {
    parts.push({ op: 'delete', text: midA.join('') })
  } else {
    // lcsDiff 实际分配 (midA.length + 1) * (midB.length + 1) 的 Int32Array，上限按实际格数校验
    if ((midA.length + 1) * (midB.length + 1) > MAX_LCS_CELLS) return null
    parts.push(...lcsDiff(midA, midB))
  }

  if (suffix > 0) parts.push({ op: 'equal', text: a.slice(a.length - suffix).join('') })
  return compactParts(parts)
}

/**
 * 计算原文到改写稿的差异片段。
 * 不变量：
 * - 所有 equal + delete 拼接严格等于 original
 * - 所有 equal + insert 拼接严格等于 revised
 */
export function diffText(original: string, revised: string): DiffPart[] {
  if (original === revised) {
    return original ? [{ op: 'equal', text: original }] : []
  }
  if (!original) return [{ op: 'insert', text: revised }]
  if (!revised) return [{ op: 'delete', text: original }]

  const fine = diffTokenLists(tokenizeForDiff(original), tokenizeForDiff(revised))
  if (fine !== null) return fine

  // 超长段落降级到句级 diff
  const coarse = diffTokenLists(tokenizeSentences(original), tokenizeSentences(revised))
  if (coarse !== null) return coarse

  // 极端兜底（如数万字无任何标点）：整段替换，保证不卡顿且仍满足拼接不变量
  return compactParts([
    { op: 'delete', text: original },
    { op: 'insert', text: revised },
  ])
}

/** 统计改写前后的字数变化（按去首尾空白后的字符数，与编辑器字数口径一致） */
export function diffStats(original: string, revised: string): DiffStats {
  const beforeChars = original.trim().length
  const afterChars = revised.trim().length
  return {
    beforeChars,
    afterChars,
    deltaChars: afterChars - beforeChars,
    hasChanges: original !== revised,
  }
}
