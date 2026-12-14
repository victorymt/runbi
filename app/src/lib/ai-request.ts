import type { AiErrorInfo, AiSettings } from '../types.ts'

export const AI_PROXY_PATH = '/api/ai-proxy'

/** 静态站点也可能给任意路径返回首页，只有中转自己的标记才算可用。探测不带 Key、Cookie 或正文。 */
export async function hasAiProxy(): Promise<boolean> {
  try {
    const res = await fetch(AI_PROXY_PATH, {
      method: 'HEAD',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    })
    return res.ok && res.headers.get('X-Runbi-Proxy') === 'ready'
  } catch {
    return false
  }
}

class ProxyError extends Error {}

export function proxyError(e: unknown): AiErrorInfo | null {
  if (!(e instanceof ProxyError)) return null
  return { kind: 'proxy', message: e.message }
}

/** 仅按设置选择一次路径。直连报错时厂商可能已收到请求，自动重发会重复计费。 */
export async function postAi(
  url: string,
  settings: AiSettings,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  // 直连时多一个头都可能导致厂商拒绝预检。
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${settings.apiKey.trim()}`,
  }
  const init = { method: 'POST', headers, body: JSON.stringify(body), signal }
  if (!settings.useProxy) return fetch(url, init)

  const res = await fetch(AI_PROXY_PATH, {
    ...init,
    mode: 'same-origin',
    redirect: 'error',
    credentials: 'omit',
    headers: { ...headers, 'X-Runbi-Endpoint': url },
  })
  // 静态托管可能把未知路径改写成 200 + index.html，不能当成连接成功。
  const status = res.headers.get('X-Runbi-Proxy')
  if (status === 'upstream') return res
  await res.body?.cancel()
  if (status === 'denied') {
    throw new ProxyError('中转默认支持公网 HTTPS 接口。内网或 HTTP 接口请关闭中转直连，或将完整地址加入 RUNBI_PROXY_ENDPOINTS 后重启。')
  }
  if (status === 'invalid') throw new ProxyError('中转请求无效，请检查接口地址和站点配置。')
  if (status === 'unreachable') throw new ProxyError('本站中转无法连接模型接口，请检查端点地址和服务器网络。')
  throw new ProxyError('本站中转不可用，请确认服务器已部署 /api/ai-proxy，或关闭「通过本站中转」。')
}
