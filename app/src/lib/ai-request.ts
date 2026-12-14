import type { AiErrorInfo, AiSettings } from '../types.ts'

export const AI_PROXY_PATH = '/api/ai-proxy'
export const PROXY_HEADER = 'X-Runbi-Proxy'
export const PROXY_STATUS = {
  ready: 'ready', upstream: 'upstream', denied: 'denied', invalid: 'invalid',
  unreachable: 'unreachable', tooLarge: 'too-large', timeout: 'timeout',
} as const

// 只在本标签内复用成功的探测，临时断网不能让用户永久落在直连模式。
const PROXY_CACHE_KEY = 'runbi:proxy-ready'
const PROXY_PROBE_TIMEOUT_MS = 1500

// 首屏和首个 AI 请求共享一次探测。请求持有启动时的设置快照，等待期间的手动选择优先。
let pendingProbe: Promise<boolean> | undefined
let detectedProxy = false

export function startProxyProbe(currentChoice: () => boolean | undefined): Promise<boolean> {
  if (!pendingProbe) {
    pendingProbe = hasAiProxy().then((ready) => {
      detectedProxy = currentChoice() ?? ready
      pendingProbe = undefined
      return ready
    })
  }
  return pendingProbe
}

export function usesAiProxy(settings: AiSettings): boolean {
  return settings.useProxy ?? detectedProxy
}

// 取消单次生成时立即结束等待，其他请求仍可使用同一个探测结果。
async function waitForProbe(probe: Promise<boolean>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await probe
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    probe.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, reject)
  })
}

function cacheProxyReady(ready: boolean): void {
  try {
    if (ready) sessionStorage.setItem(PROXY_CACHE_KEY, '1')
    else sessionStorage.removeItem(PROXY_CACHE_KEY)
  } catch {
    // 隐私模式下禁用存储不影响本次探测结果。
  }
}

/** 静态站点也可能给任意路径返回首页，只有中转自己的标记才算可用。探测不带 Key、Cookie 或正文。 */
export async function hasAiProxy(): Promise<boolean> {
  try {
    if (sessionStorage.getItem(PROXY_CACHE_KEY) === '1') return true
  } catch {
    // 存储不可用时照常探测。
  }
  // 部分旧浏览器支持 AbortController 但没有 AbortSignal.timeout。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROXY_PROBE_TIMEOUT_MS)
  try {
    const res = await fetch(AI_PROXY_PATH, {
      method: 'HEAD',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    })
    const ready = res.ok && res.headers.get(PROXY_HEADER) === PROXY_STATUS.ready
    if (ready) cacheProxyReady(true)
    return ready
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

class ProxyError extends Error {}

export function proxyError(e: unknown): AiErrorInfo {
  if (e instanceof ProxyError) return { kind: 'proxy', message: e.message }
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
  return {
    kind: 'network',
    message: '与本站中转的连接失败，请检查网络和中转服务。',
    detail: detail.replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 400),
  }
}

/** 仅按设置选择一次路径。直连报错时厂商可能已收到请求，自动重发会重复计费。 */
export async function postAi(
  url: string,
  settings: AiSettings,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  if (settings.useProxy === undefined && pendingProbe) {
    await waitForProbe(pendingProbe, signal)
  }
  // 直连时多一个头都可能导致厂商拒绝预检。
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${settings.apiKey.trim()}`,
  }
  const init = { method: 'POST', headers, body: JSON.stringify(body), signal }
  if (!usesAiProxy(settings)) return fetch(url, init)

  const res = await fetch(AI_PROXY_PATH, {
    ...init,
    mode: 'same-origin',
    redirect: 'error',
    credentials: 'omit',
    headers: { ...headers, 'X-Runbi-Endpoint': url },
  })
  // 静态托管可能把未知路径改写成 200 + index.html，不能当成连接成功。
  const status = res.headers.get(PROXY_HEADER)
  if (status === PROXY_STATUS.upstream) return res
  // 清理失败不能覆盖响应头中已有的错误原因。
  void res.body?.cancel().catch(() => {})
  if (status === PROXY_STATUS.tooLarge) throw new ProxyError('本次请求超过中转大小限制，请缩短上下文后重试。')
  if (status === PROXY_STATUS.timeout) throw new ProxyError('中转等待模型响应超时，请稍后重试或换用更快的模型。')
  if (status === PROXY_STATUS.denied) {
    throw new ProxyError('中转默认支持公网 HTTPS 接口。内网或 HTTP 接口请关闭中转直连，或将完整地址加入 RUNBI_PROXY_ENDPOINTS 后重启。')
  }
  if (status === PROXY_STATUS.invalid) throw new ProxyError('中转请求无效，请检查接口地址和站点配置。')
  if (status === PROXY_STATUS.unreachable) throw new ProxyError('本站中转无法连接模型接口，请检查端点地址和服务器网络。')
  cacheProxyReady(false)
  throw new ProxyError('本站中转不可用，请确认服务器已部署 /api/ai-proxy，或关闭「通过本站中转」。')
}
