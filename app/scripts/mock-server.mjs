// 本地 mock 的 OpenAI 兼容服务，用于端到端验证流式输出与 CORS 行为。
// 用法：node scripts/mock-server.mjs  →  http://127.0.0.1:5301/v1
// 在 App 设置里填：baseUrl = http://127.0.0.1:5301/v1   apiKey = test   model = mock
//
// 也支持 FIM（fill-in-the-middle）端点，用来验证「续写走 FIM」这条路径：
//   FIM 接口地址填 http://127.0.0.1:5301/beta/completions
//   FIM 模型名留空（沿用 mock）即可。请求/响应按 DeepSeek FIM 的形状：
//   入参 prompt + suffix，出参 choices[0].text，流式每个 chunk 也是 text。
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT || 5301)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization,content-type',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
}

function extractTarget(messages) {
  const user = [...messages].reverse().find((m) => m.role === 'user')
  if (!user) return ''
  const c = user.content || ''
  // 尝试取「待处理」区块里的正文
  // 取最后一个【目标段落】区块（任务说明里也可能出现这个词）
  const i = c.lastIndexOf('【目标段落】')
  if (i >= 0) {
    const rest = c.slice(i + '【目标段落】'.length)
    const nl = rest.indexOf('\n')
    const body = nl >= 0 ? rest.slice(nl + 1) : rest
    const end = body.search(/\n【/)
    return (end >= 0 ? body.slice(0, end) : body).trim()
  }
  return c.slice(-200).trim()
}

/**
 * 大纲提取：识别到「结构化大纲」提示词时返回 JSON 节点数组。
 * 段落序号直接从【第 N 段】标签里读，按每 2 段一组做平铺一级大纲 ——
 * 够用于端到端验证「提取 → 面板 → 注入」，不需要真模型。
 */
function buildOutlineReply(payload) {
  const user = (payload.messages || []).find((m) => m.role === 'user')?.content || ''
  // 放宽空白：提示词侧若改成【第1段】/ 多空格，这里不会静默退化成空大纲
  const numbers = [...user.matchAll(/【第\s*(\d+)\s*段】/g)].map((m) => Number(m[1]))
  if (!numbers.length) return JSON.stringify({ nodes: [] })
  const nodes = []
  for (let i = 0; i < numbers.length; i += 2) {
    const group = numbers.slice(i, i + 2)
    nodes.push({
      title: `第 ${Math.floor(i / 2) + 1} 部分（第 ${group[0]}–${group[group.length - 1]} 段）`,
      level: 1,
      paragraphs: group,
      note: i === 0 ? '开篇，交代场景与人物' : undefined,
    })
  }
  return JSON.stringify({ nodes })
}

/**
 * 语义偏离检查：识别到「对照大纲」提示词时返回结构化结论。
 * 条目编号从请求里的 #N 里挑第二个（不足则用 0 表示整体问题），
 * 这样端到端验证能走通「映射回节点 → 跑偏徽标」这条链路。
 */
function buildCheckReply(payload) {
  const user = (payload.messages || []).find((m) => m.role === 'user')?.content || ''
  // 只在【大纲】区块里数编号：正文里若出现 "#1 " 之类的文本（markdown 标题、编号列表）
  // 会把目标挤偏，联调时会误以为是映射实现错了
  // 区块标记和 outline-check.ts 的提示词耦合：改了提示词而没改这里，
  // 「只在【大纲】里数编号」会静默退化（正文里的 "#1 " 会把 target 挤偏），所以打条告警
  if (!user.includes('【正文】')) console.warn('[mock] 检查请求里没有【正文】标记，提示词格式可能已改')
  const outlineBlock = user.split('【正文】')[0]
  const nums = [...outlineBlock.matchAll(/#(\d+)\s/g)].map((m) => Number(m[1]))
  const target = nums.length >= 2 ? nums[1] : 0
  // target 为 0 是整体问题，措辞不能说「这一节」，否则 UI 上「整体」配「第二节」自相矛盾
  return JSON.stringify({
    summary: target ? '（mock）整体与大纲一致，第二条略有出入。' : '（mock）整体与大纲略有出入。',
    issues: [
      {
        node: target,
        severity: 'major',
        detail: target
          ? '（mock）这一条写成了心理活动，而大纲约定的是场景与价钱。'
          : '（mock）整体节奏偏慢，但大纲要求的是快节奏推进。',
      },
    ],
  })
}

function buildReply(payload) {
  const text = extractTarget(payload.messages || [])
  const sys = (payload.messages || []).find((m) => m.role === 'system')?.content || ''
  if (/结构化大纲/.test(sys)) return buildOutlineReply(payload)
  if (/对照大纲/.test(sys)) return buildCheckReply(payload)
  const isContinue = /续写|接着往下写/.test(JSON.stringify(payload.messages || []))
  if (isContinue) {
    return `（mock 续写）接着上一段，故事继续往下走：${text.slice(0, 20)}……风吹过来，纸页翻了一下。`
  }
  if (/只输出|正文/.test(sys)) {
    return `（mock 润色）${text || '（空段落）'}——改得更顺了一些。`
  }
  return `（mock）收到：${text.slice(0, 40)}`
}

/** FIM：把前后文各回显一点，测试里可以确认真的发了 prompt/suffix 两个字段 */
function buildFimReply(payload) {
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
  const suffix = typeof payload.suffix === 'string' ? payload.suffix : ''
  const tail = prompt.replace(/\s+/g, ' ').trim().slice(-16)
  const head = suffix.replace(/\s+/g, ' ').trim().slice(0, 12)
  const suffixMark = suffix ? `［后文：${head}…］` : '［无后文］'
  return `（mock FIM）接在「${tail}」后面继续写：风从窗缝里钻进来。${suffixMark}`
}

/** 非流式的完整响应：chat 和 FIM 只有 object / choices 形状不同 */
function completionBody({ isFim, model, reply }) {
  if (isFim) {
    return {
      id: 'cmpl-mock',
      object: 'text_completion',
      model,
      choices: [{ index: 0, text: reply, logprobs: null, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    }
  }
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  }
}

/** 流式帧：FIM 按 DeepSeek 的形状把增量放在 choices[0].text，chat 放 delta.content */
function streamFrame({ isFim, model, piece, finishReason = null }) {
  if (isFim) {
    return {
      id: 'cmpl-mock',
      object: 'text_completion',
      model,
      choices: [{ index: 0, text: piece, logprobs: null, finish_reason: finishReason }],
    }
  }
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    model,
    choices: [{ index: 0, delta: finishReason === null ? { content: piece } : {}, finish_reason: finishReason }],
  }
}

const server = createServer((req, res) => {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v)

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const url = req.url || ''

  if (req.method === 'GET' && url.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock', object: 'model' }] }))
    return
  }

  // chat 和 FIM 都以 /completions 结尾，靠 chat 前缀区分。
  // 先取 pathname 再判断：真实端点常带查询串（Azure / vLLM 的 ?api-version=…）或尾斜杠，
  // 直接对原始 url 用 $ 锚定会把它们误判成 404。
  let pathname = ''
  try {
    pathname = new URL(url, `http://127.0.0.1:${PORT}`).pathname
  } catch {
    // 畸形请求目标（如协议相对形式）：按 404 处理，别让解析异常把 mock 进程带崩
  }
  const isChat = /\/chat\/completions\/?$/.test(pathname)
  const isFim = /\/completions\/?$/.test(pathname) && !isChat

  if (req.method !== 'POST' || (!isChat && !isFim)) {
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found', type: 'invalid_request_error' } }))
    return
  }

  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    let payload = {}
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad json' } }))
      return
    }

    // 模拟鉴权失败，便于测试错误分类
    const auth = req.headers.authorization || ''
    if (auth === 'Bearer badkey') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } }))
      return
    }
    if (payload.model === 'bad-model') {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({ error: { message: 'The model `bad-model` does not exist', type: 'invalid_request_error' } }),
      )
      return
    }
    const reply = isFim ? buildFimReply(payload) : buildReply(payload)

    const model = payload.model || 'mock'

    if (!payload.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(completionBody({ isFim, model, reply })))
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    const chunks = []
    for (let i = 0; i < reply.length; i += 4) chunks.push(reply.slice(i, i + 4))

    for (const chunk of chunks) {
      res.write(`data: ${JSON.stringify(streamFrame({ isFim, model, piece: chunk }))}\n\n`)
      await new Promise((r) => setTimeout(r, 35))
    }
    res.write(`data: ${JSON.stringify(streamFrame({ isFim, model, piece: '', finishReason: 'stop' }))}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`mock OpenAI server → http://127.0.0.1:${PORT}/v1`)
  console.log(`  普通接口：baseUrl=http://127.0.0.1:${PORT}/v1  apiKey=test  model=mock`)
  console.log(`  FIM 接口：http://127.0.0.1:${PORT}/beta/completions（设置里「FIM 接口地址」填这个）`)
})
