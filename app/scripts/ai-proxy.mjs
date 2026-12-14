import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import ipaddr from 'ipaddr.js'
import { AI_PROXY_PATH, PROXY_HEADER, PROXY_STATUS } from '../src/lib/ai-request.ts'

// 允许长文上下文，同时让中转在连接模型之前就拒绝超大上传。
export const MAX_BODY_BYTES = 16 * 1024 * 1024

function completionUrl(raw) {
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  if (url.username || url.password || url.hash || !url.pathname.endsWith('/completions')) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return url
}

function isPublic({ address }) {
  if (!ipaddr.isValid(address)) return false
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

export function createAiProxy(env = {}, forward = forwardRequest, resolve = lookup) {
  const extraEndpoints = env.RUNBI_PROXY_ENDPOINTS ?? ''
  const timeout = Number(env.RUNBI_PROXY_IDLE_MS?.trim() || 180_000)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) {
    throw new Error('RUNBI_PROXY_IDLE_MS 需要 1 至 2147483647 之间的整数毫秒数')
  }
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
      res.writeHead(code, { [PROXY_HEADER]: status })
      res.end()
    }
    if (req.method === 'HEAD') return finish(204, PROXY_STATUS.ready)
    if (req.method !== 'POST') return finish(405, PROXY_STATUS.invalid)
    const { origin, host, authorization } = req.headers
    if (origin !== `http://${host}` && origin !== `https://${host}`) return finish(403, PROXY_STATUS.invalid)
    if (!authorization?.startsWith('Bearer ') || req.headers['content-type'] !== 'application/json') {
      return finish(400, PROXY_STATUS.invalid)
    }
    const tooLarge = () => {
      res.setHeader('Connection', 'close')
      finish(413, PROXY_STATUS.tooLarge)
    }
    if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return tooLarge()
    const url = completionUrl(req.headers['x-runbi-endpoint'])
    if (!url) return finish(400, PROXY_STATUS.invalid)

    try {
      let checkedLookup
      if (!allowed.has(url.href)) {
        if (url.protocol !== 'https:') return finish(403, PROXY_STATUS.denied)
        checkedLookup = await publicLookup(url, resolve)
        if (!checkedLookup) return finish(403, PROXY_STATUS.denied)
      }
      if (res.destroyed) return
      // 分块请求没有 Content-Length。先按实际字节数限量收齐，避免已转发半份正文才发现超限。
      const chunks = []
      let size = 0
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > MAX_BODY_BYTES) return tooLarge()
        chunks.push(chunk)
      }
      if (res.destroyed) return
      // 站点 Cookie 留在本站，只传模型需要的头。
      const headers = { Authorization: authorization, 'Content-Type': 'application/json' }
      headers['Content-Length'] = String(size)
      forward(url, { method: 'POST', headers, lookup: checkedLookup, agent: false, timeout }, chunks, res, finish)
    } catch {
      finish(502, PROXY_STATUS.unreachable)
    }
  }
}

// 不自动跟随重定向，避免把 Key 和正文带到另一个地址。
function forwardRequest(url, options, chunks, res, finish) {
  let timedOut = false
  const onTimeout = () => {
    if (timedOut || res.destroyed) return
    timedOut = true
    console.warn('[proxy] 模型接口空闲超时（毫秒）', options.timeout)
    finish(504, PROXY_STATUS.timeout)
    upstream.destroy()
  }
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  const upstream = request(url, options, (reply) => {
    const code = reply.statusCode
    if (code >= 300 && code < 400) {
      reply.destroy()
      return finish(502, PROXY_STATUS.unreachable)
    }
    reply.setTimeout(options.timeout, onTimeout)
    res.writeHead(code, {
      [PROXY_HEADER]: PROXY_STATUS.upstream,
      'Content-Type': reply.headers['content-type'] || 'application/json',
      'X-Accel-Buffering': 'no',
    })
    // 不缓存 SSE。上游中途断开时也要中断下游，避免把半篇内容当成生成成功。
    pipeline(reply, res, (error) => {
      // 不记录 URL、请求头和正文，避免诊断信息包含用户数据。
      if (error && !timedOut && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        console.warn('[proxy] 上游响应中断', error.code)
      }
    })
  })
  upstream.on('timeout', onTimeout)
  upstream.on('error', () => {
    if (!timedOut) finish(502, PROXY_STATUS.unreachable)
  })
  res.on('close', () => upstream.destroy())
  for (const chunk of chunks) upstream.write(chunk)
  upstream.end()
}
