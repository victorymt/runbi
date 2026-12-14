import { createServer } from 'node:http'
import { createAiProxy } from './ai-proxy.mjs'

// 生产部署时由静态站点反代 /api/ai-proxy，独立进程只监听本机。
const proxy = createAiProxy(process.env.RUNBI_PROXY_ENDPOINTS)
const port = Number(process.env.PORT || 5302)
createServer((req, res) => proxy(req, res, () => {
  res.writeHead(404)
  res.end()
})).listen(port, '127.0.0.1', () => console.log(`润笔中转已监听 127.0.0.1:${port}`))
