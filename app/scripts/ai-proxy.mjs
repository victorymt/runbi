import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import ipaddr from 'ipaddr.js'
import { AI_PROXY_PATH } from '../src/lib/ai-request.ts'

function completionUrl(raw) {
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  if (url.username || url.password || url.hash || !url.pathname.endsWith('/completions')) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return url
}

function isPublic({ address }) {
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  return ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3)
}

/** 把连接固定到校验过的解析结果，避免二次解析时地址改变。URL 仍保留原主机名用于 TLS 校验。 */
async function publicLookup(url, resolve) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = await resolve(hostname, { all: true })
  if (!addresses.length || !addresses.every(isPublic)) return null
  return (_host, options, callback) => {
    if (options.all) return callback(null, addresses)
    const { address, family } = addresses[0]
    callback(null, address, family)
  }
}

export function createAiProxy(extraEndpoints = '', forward = forwardRequest, resolve = lookup) {
  // 仅本地模型或 HTTP 服务需要单独配置。例外按完整 URL 匹配，不能扩大到整台主机。
  const allowed = new Set()
  for (const entry of extraEndpoints.split(/\s+/).filter(Boolean)) {
    const url = completionUrl(entry)
    if (!url) throw new Error('RUNBI_PROXY_ENDPOINTS 需要以 /completions 结尾的完整 HTTP(S) 地址，可带查询串')
    allowed.add(url.href)
  }

  return async function aiProxy(req, res, next) {
    if (req.url !== AI_PROXY_PATH) return next()
    res.setHeader('Cache-Control', 'no-store')
    const finish = (code, status) => {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.writeHead(code, { 'X-Runbi-Proxy': status })
      res.end()
    }
    if (req.method === 'HEAD') return finish(204, 'ready')
    if (req.method !== 'POST') return finish(405, 'invalid')
    const { origin, host, authorization } = req.headers
    if (origin !== `http://${host}` && origin !== `https://${host}`) return finish(403, 'invalid')
    if (!authorization?.startsWith('Bearer ') || req.headers['content-type'] !== 'application/json') {
      return finish(400, 'invalid')
    }
    const url = completionUrl(req.headers['x-runbi-endpoint'])
    if (!url) return finish(400, 'invalid')

    try {
      let checkedLookup
      if (!allowed.has(url.href)) {
        if (url.protocol !== 'https:') return finish(403, 'denied')
        checkedLookup = await publicLookup(url, resolve)
        if (!checkedLookup) return finish(403, 'denied')
      }
      if (res.destroyed) return
      // 站点 Cookie 留在本站，只传模型需要的头。
      const headers = { Authorization: authorization, 'Content-Type': 'application/json' }
      if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length']
      forward(url, { method: 'POST', headers, lookup: checkedLookup, agent: false }, req, res, finish)
    } catch {
      finish(502, 'unreachable')
    }
  }
}

// 不自动跟随重定向，避免把 Key 和正文带到另一个地址。
function forwardRequest(url, options, req, res, finish) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  const upstream = request(url, options, (reply) => {
    const code = reply.statusCode
    if (code >= 300 && code < 400) {
      reply.destroy()
      return finish(502, 'unreachable')
    }
    res.writeHead(code, {
      'X-Runbi-Proxy': 'upstream',
      'Content-Type': reply.headers['content-type'] || 'application/json',
      'X-Accel-Buffering': 'no',
    })
    // 不缓存 SSE。上游中途断开时也要中断下游，避免把半篇内容当成生成成功。
    pipeline(reply, res, () => {})
  })
  upstream.on('error', () => finish(502, 'unreachable'))
  upstream.setTimeout(180_000, () => upstream.destroy(new Error('timeout')))
  res.on('close', () => upstream.destroy())
  req.on('error', () => upstream.destroy())
  req.pipe(upstream)
}
