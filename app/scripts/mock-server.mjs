// 本地 mock 的 OpenAI 兼容服务，用于端到端验证流式输出与 CORS 行为。
// 用法：node scripts/mock-server.mjs  →  http://127.0.0.1:5301/v1
// 在 App 设置里填：baseUrl = http://127.0.0.1:5301/v1   apiKey = test   model = mock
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

function buildReply(payload) {
  const text = extractTarget(payload.messages || [])
  const sys = (payload.messages || []).find((m) => m.role === 'system')?.content || ''
  const isContinue = /续写|接着往下写/.test(JSON.stringify(payload.messages || []))
  if (isContinue) {
    return `（mock 续写）接着上一段，故事继续往下走：${text.slice(0, 20)}……风吹过来，纸页翻了一下。`
  }
  if (/只输出|正文/.test(sys)) {
    return `（mock 润色）${text || '（空段落）'}——改得更顺了一些。`
  }
  return `（mock）收到：${text.slice(0, 40)}`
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

  if (req.method !== 'POST' || !url.endsWith('/chat/completions')) {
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
      res.end(JSON.stringify({ error: { message: 'The model `bad-model` does not exist', type: 'invalid_request_error' } }))
      return
    }

    const reply = buildReply(payload)

    if (!payload.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          model: payload.model || 'mock',
          choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        }),
      )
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
      const frame = {
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        model: payload.model || 'mock',
        choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }],
      }
      res.write(`data: ${JSON.stringify(frame)}\n\n`)
      await new Promise((r) => setTimeout(r, 35))
    }
    res.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n`,
    )
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`mock OpenAI server → http://127.0.0.1:${PORT}/v1`)
  console.log(`  在设置里填 baseUrl=http://127.0.0.1:${PORT}/v1  apiKey=test  model=mock`)
})
