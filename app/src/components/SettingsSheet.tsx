import { useEffect, useState } from 'react'
import { useApp } from '../store'
import { useProxyHint } from './useProxyHint'
import {
  AUTO_NEXT_MAX,
  AUTO_NEXT_MIN,
  AUTO_PREV_MAX,
  AUTO_PREV_MIN,
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  MAX_TOKENS_MAX,
  MAX_TOKENS_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
} from '../lib/limits'
import { PROVIDER_PRESETS } from '../lib/storage'
import { normalizeSmartWindow, SMART_AFTER_LIMIT, SMART_BEFORE_LIMIT, SMART_CHAR_MAX } from '../lib/smart-window'
import { testConnection, testFimConnection } from '../lib/ai'
import { DEEPSEEK_FIM_ENDPOINT, DEEPSEEK_FIM_MODEL, fimModelOf, isFimActive } from '../lib/fim'
import { DEFAULT_SYSTEM_PROMPT } from '../lib/context'
import type { AiErrorInfo, AiErrorKind } from '../types'
import { Sheet } from './Sheet'

/** 每种失败原因给一句「下一步该点哪」的建议，而不是只显示「失败」。 */
const ADVICE: Record<AiErrorKind, string> = {
  cors: '确认地址和网络正常后，可在接口地址下方开启「通过本站中转」再测试。',
  proxy: '公网 HTTPS 接口可直接使用中转。纯静态托管需额外部署中转服务。',
  network: '网络不通。检查手机网络、baseURL 有没有写错（多打空格 / http 少了 s）、是否被公司或校园网拦截。',
  auth: 'API Key 不对或已失效。回厂商后台重新复制一遍，注意别带前后空格或换行。',
  notfound: '地址不对。baseURL 一般以 /v1 结尾，例如 https://api.deepseek.com/v1；别把 /chat/completions 也填进来。',
  model: '模型名不存在。对照厂商文档检查大小写和斜杠，例如 deepseek-chat、Qwen/Qwen2.5-7B-Instruct。',
  ratelimit: '被限流或者额度用完了。等一两分钟再试，或换一个 Key / 更便宜的模型。',
  server: '对方服务器出错。稍后重试；持续失败就换个厂商。',
  aborted: '请求被取消了，再点一次「测试连接」。',
  context: '输入超出了模型的上下文窗口：把设置里的「上下文窗口」调成模型真实支持的数值，或换一个长上下文模型。长文可以分段处理。',
  parse: '返回的不是 OpenAI 兼容格式。确认 baseURL 指向的是 /chat/completions 兼容接口。',
  unknown: '看下面的原始信息定位；也可以先换个厂商勾一下「预设」对比。',
}

interface TestResult {
  ok: boolean
  message: string
  advice?: string
  detail?: string
}

/** 整数输入框的 props：值由外部受控，输入过程中的草稿放在组件内部 */
interface NumberFieldProps {
  id: string
  label: string
  value: number
  min: number
  max: number
  step?: number
  /** 提交时保留的小数位；不传表示整数 */
  precision?: number
  inputMode?: 'numeric' | 'decimal'
  /** 大数值（maxTokens / contextWindow）需要更宽的输入框，否则数字会被裁切 */
  wide?: boolean
  onChange: (value: number) => void
}

/**
 * 受控数字输入 + 本地草稿。不能在 onChange 里直接夹取写回：
 * 受控 value 会把「清空」立刻回填成旧值，于是「3 改成 0」会变成 30 → 被夹成 9，
 * 输入 12 也会在中途被改成 9。这里只在失焦 / 回车时提交夹取后的结果。
 */
function NumberField({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  precision,
  inputMode = 'numeric',
  wide = false,
  onChange,
}: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value))
  // 外部（比如恢复设置、调用 updateSettings 夹取后）改了值：同步草稿
  useEffect(() => {
    setDraft(String(value))
  }, [value])

  function commit(): void {
    const n = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(n)) {
      setDraft(String(value))
      return
    }
    // 小数字段按精度四舍五入；整数字段直接取整
    const rounded = precision === undefined ? Math.round(n) : Number(n.toFixed(precision))
    const clamped = Math.min(max, Math.max(min, rounded))
    setDraft(String(clamped))
    if (clamped !== value) onChange(clamped)
  }

  return (
    <input
      id={id}
      className={wide ? 'input input--num-wide' : 'input input--num'}
      type="number"
      inputMode={inputMode}
      min={min}
      max={max}
      step={step}
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

/** 设置面板：BYOK（用户自己的 baseURL + Key + 模型）。改动即时保存到 IndexedDB。 */
export function SettingsSheet() {
  const sheet = useApp((s) => s.sheet)
  const settings = useApp((s) => s.settings)
  const smart = normalizeSmartWindow(settings.smartWindow)
  const proxyHint = useProxyHint()
  const updateSettings = useApp((s) => s.updateSettings)
  const closeSheet = useApp((s) => s.closeSheet)
  const openSheet = useApp((s) => s.openSheet)
  const actions = useApp((s) => s.settings.actions)
  const toast = useApp((s) => s.toast)

  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<TestResult | null>(null)
  const [fimTesting, setFimTesting] = useState(false)
  const [fimResult, setFimResult] = useState<TestResult | null>(null)

  const configured = Boolean(settings.baseUrl.trim() && settings.apiKey.trim() && settings.model.trim())
  const connectionHint = settings.useProxy ? 'AI 请求经本站服务器转发。' : '浏览器直连你填写的接口。'

  /**
   * 连接测试的公共流程（聊天 / FIM 共用）：重入保护、忙碌态、成功/失败 toast、结果面板。
   * 两条路径之前各写一份，已经出现过「只给主路径设 advice」这种分叉。
   */
  async function runTest(opts: {
    busy: boolean
    setBusy: (v: boolean) => void
    setTestResult: (r: TestResult | null) => void
    request: () => Promise<{ ok: true } | { ok: false; error: AiErrorInfo }>
    okMessage: string
    okToast: string
    failPrefix: string
    adviceOf?: (kind: AiErrorKind) => string
  }): Promise<void> {
    if (opts.busy) return
    opts.setBusy(true)
    opts.setTestResult(null)
    try {
      const r = await opts.request()
      if (r.ok) {
        opts.setTestResult({ ok: true, message: opts.okMessage })
        toast(opts.okToast, 'success')
      } else {
        opts.setTestResult({
          ok: false,
          message: r.error.message,
          advice: opts.adviceOf ? opts.adviceOf(r.error.kind) : undefined,
          detail: r.error.detail,
        })
        toast(`${opts.failPrefix}：${r.error.message}`, 'error')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      opts.setTestResult({ ok: false, message: `测试失败：${message}`, advice: opts.adviceOf?.('unknown') })
      // toast 是用户第一眼看到、还会自动消失的提示：只写「连接失败」不够，带上具体原因
      toast(`${opts.failPrefix}：${message}`, 'error')
    } finally {
      opts.setBusy(false)
    }
  }

  async function handleTest() {
    await runTest({
      busy: testing,
      setBusy: setTesting,
      setTestResult: setResult,
      request: () => testConnection(settings),
      okMessage: `连接成功，${settings.model} 可以用了。`,
      okToast: '连接成功',
      failPrefix: '连接失败',
      adviceOf: (kind) => ADVICE[kind] ?? ADVICE.unknown,
    })
  }

  async function handleTestFim() {
    // FIM 的失败文案已按端点/模型/CORS 分好类并写清下一步，不再叠一段 advice
    await runTest({
      busy: fimTesting,
      setBusy: setFimTesting,
      setTestResult: setFimResult,
      request: () => testFimConnection(settings),
      okMessage: `FIM 接口可用，${fimModelOf(settings)} 可以接着写了。`,
      okToast: 'FIM 接口连接成功',
      failPrefix: 'FIM 连接失败',
    })
  }

  return (
    <Sheet
      open={sheet === 'settings'}
      title="AI 接口设置"
      onClose={closeSheet}
      foot={
        <>
          <button
            type="button"
            className="btn btn--block"
            onClick={() => void handleTest()}
            disabled={testing || !configured}
          >
            {testing ? (
              <>
                <span className="spinner" /> 测试中
              </>
            ) : (
              '测试连接'
            )}
          </button>
          <button type="button" className="btn btn--primary btn--block" onClick={closeSheet}>
            完成
          </button>
        </>
      }
    >
      <div className="card-list">
        <div className="field">
          <div className="field-label">快速填入</div>
          <div className="row row--wrap">
            {PROVIDER_PRESETS.map((preset) => {
              const active = settings.baseUrl.trim() === preset.baseUrl && settings.model.trim() === preset.model
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={active ? 'chip chip--on' : 'chip'}
                  aria-pressed={active}
                  onClick={() => {
                    updateSettings({ baseUrl: preset.baseUrl, model: preset.model })
                    setResult(null)
                  }}
                >
                  {preset.name}
                </button>
              )
            })}
          </div>
          <div className="field-hint">点一下填好地址和模型名，再粘上自己的 API Key 就能用。</div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="st-base">
            接口地址 baseURL
          </label>
          <input
            id="st-base"
            className="input"
            value={settings.baseUrl}
            placeholder="https://api.deepseek.com/v1"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => updateSettings({ baseUrl: e.target.value })}
          />
          <div className="field-hint">OpenAI 兼容接口，一般以 /v1 结尾。</div>
        </div>

        <div className="field">
          <label className="btn">
            <input
              type="checkbox"
              aria-describedby="st-proxy-hint"
              disabled={testing || fimTesting}
              checked={settings.useProxy === true}
              onChange={(e) => {
                updateSettings({ useProxy: e.target.checked })
                setResult(null)
                setFimResult(null)
              }}
            />
            通过本站中转
          </label>
          <div className="field-hint" id="st-proxy-hint">
            {proxyHint && '正在检测本站中转，检测成功后自动开启。'}
            公网 HTTPS 接口可直接中转，避免跨域（CORS）限制。开启后本站服务器会转发 API Key 和请求内容（含大纲、FIM）。
            仅在可信站点使用，局域网访问请用 HTTPS。
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="st-key">
            API Key
          </label>
          <div className="row">
            <div className="list-item-main">
              <input
                id="st-key"
                className="input"
                type={showKey ? 'text' : 'password'}
                value={settings.apiKey}
                placeholder="sk-…"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => updateSettings({ apiKey: e.target.value })}
              />
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setShowKey((v) => !v)}
              aria-pressed={showKey}
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="st-model">
            模型名
          </label>
          <input
            id="st-model"
            className="input"
            value={settings.model}
            placeholder="deepseek-chat"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => updateSettings({ model: e.target.value })}
          />
        </div>

        <div className="field">
          <div className="field-label">续写走 FIM 补全（可选）</div>
          <div className="row row--wrap">
            <button
              type="button"
              className={settings.fim.enabled ? 'chip chip--on' : 'chip'}
              aria-pressed={settings.fim.enabled}
              onClick={() => updateSettings({ fim: { ...settings.fim, enabled: !settings.fim.enabled } })}
            >
              {settings.fim.enabled ? '已启用 FIM' : '启用 FIM 补全'}
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                updateSettings({
                  fim: { enabled: true, endpoint: DEEPSEEK_FIM_ENDPOINT, model: DEEPSEEK_FIM_MODEL },
                })
                setFimResult(null)
              }}
            >
              填入 DeepSeek FIM
            </button>
          </div>
          <div className="field-hint">
            默认用普通对话接口「拼前后文」续写，适合大多数厂商。如果你的接口支持 FIM，填好下面的地址后，
            续写会把紧邻的前文和后文直接交给模型补中间 —— 只发正文，不发动作提示词和系统提示词。
          </div>
          {settings.fim.enabled && (
            <>
              <label className="field-label" htmlFor="st-fim-url">
                FIM 接口地址
              </label>
              <input
                id="st-fim-url"
                className="input"
                value={settings.fim.endpoint}
                placeholder={DEEPSEEK_FIM_ENDPOINT}
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  updateSettings({ fim: { ...settings.fim, endpoint: e.target.value } })
                  // 地址改了，上一次「FIM 可用」的结论立即作废，否则会误导成新地址已验证
                  setFimResult(null)
                }}
              />
              <div className="field-hint">
                填完整端点。DeepSeek 是 /beta/completions（不是 /v1）；自建 vLLM / llama.cpp 一般是 /v1/completions。
                地址留空时仍走普通对话接口。
              </div>

              <label className="field-label" htmlFor="st-fim-model">
                FIM 模型名（可选）
              </label>
              <input
                id="st-fim-model"
                className="input"
                value={settings.fim.model}
                placeholder={settings.model.trim() || DEEPSEEK_FIM_MODEL}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  updateSettings({ fim: { ...settings.fim, model: e.target.value } })
                  setFimResult(null)
                }}
              />
              <div className="field-hint">
                FIM 模型常和聊天模型不同（DeepSeek FIM 用 {DEEPSEEK_FIM_MODEL}）。留空沿用上面的模型名。
                DeepSeek FIM 单次最多 4096 tokens，超过会自动裁到 4096（普通对话仍按上面的 maxTokens 发）。
              </div>

              <div className="row">
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void handleTestFim()}
                  disabled={fimTesting || !isFimActive(settings)}
                >
                  {fimTesting ? (
                    <>
                      <span className="spinner" /> 测试中
                    </>
                  ) : (
                    '测试 FIM'
                  )}
                </button>
                <span className="field-hint">
                  {isFimActive(settings) ? '用一小段前后文发一次真实请求' : '填好 FIM 接口地址后才能测试'}
                </span>
              </div>

              {fimResult && (
                <div className="card">
                  <div className="card-list">
                    <div className="row">
                      <span className={fimResult.ok ? 'chip chip--on' : 'chip'}>
                        {fimResult.ok ? '✓ FIM 可用' : '✕ FIM 不可用'}
                      </span>
                    </div>
                    <div className={fimResult.ok ? 'small' : 'result-text--error'}>{fimResult.message}</div>
                    {fimResult.detail && <div className="mono muted small">{fimResult.detail}</div>}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="divider" />

        <div className="field">
          <label className="field-label" htmlFor="st-temp">
            温度 temperature（0–2）
          </label>
          <NumberField
            id="st-temp"
            label="温度 temperature"
            value={settings.temperature}
            min={TEMPERATURE_MIN}
            max={TEMPERATURE_MAX}
            step={0.1}
            precision={1}
            inputMode="decimal"
            onChange={(value) => updateSettings({ temperature: value })}
          />
          <div className="field-hint">越低越稳，越高越发散。润色建议 0.6–0.9。</div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="st-maxtok">
            单次最大输出 maxTokens
          </label>
          <NumberField
            id="st-maxtok"
            label="单次最大输出 maxTokens"
            value={settings.maxTokens}
            min={MAX_TOKENS_MIN}
            max={MAX_TOKENS_MAX}
            step={100}
            wide
            onChange={(value) => updateSettings({ maxTokens: value })}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="st-window">
            上下文窗口 contextWindow
          </label>
          <NumberField
            id="st-window"
            label="上下文窗口 contextWindow"
            value={settings.contextWindow}
            min={CONTEXT_WINDOW_MIN}
            max={CONTEXT_WINDOW_MAX}
            step={1000}
            wide
            onChange={(value) => updateSettings({ contextWindow: value })}
          />
          <div className="field-hint">用来算上下文预算条。不确定就按厂商文档填，8k / 32k / 128k。</div>
        </div>

        <div className="field">
          <div className="field-label">自动上下文窗口</div>
          <div className="row" role="group" aria-label="自动上下文模式">
            {[false, true].map((enabled) => (
              <button type="button" key={String(enabled)} aria-pressed={smart.enabled === enabled}
                className={smart.enabled === enabled ? 'chip chip--on' : 'chip'}
                onClick={() => updateSettings({ smartWindow: { ...smart, enabled } })}>
                {enabled ? '智能窗口' : '固定段数'}
              </button>
            ))}
          </div>
          {smart.enabled ? (
            <>
              {(['before', 'after'] as const).map((side) => {
                const name = side === 'before' ? '前文' : '后文'
                return (
                  <div className="row row--between" key={side}>
                    <label htmlFor={`smart-${side}`} className="field-hint">{name}字数上限</label>
                    <NumberField id={`smart-${side}`} label={`${name}字数上限`} value={smart[side]} min={0}
                      max={SMART_CHAR_MAX} wide onChange={(value) => updateSettings({ smartWindow: { ...smart, [side]: value } })} />
                  </div>
                )
              })}
              <p className="field-hint">每项可填 0 到 {SMART_CHAR_MAX} 字。前文最多取 {SMART_BEFORE_LIMIT} 段，后文最多取 {SMART_AFTER_LIMIT} 段。</p>
              <label className="row small">
                <input type="checkbox" checked={smart.stopAtChapter}
                  onChange={(e) => updateSettings({ smartWindow: { ...smart, stopAtChapter: e.target.checked } })} />
                遇到章节边界停止
              </label>
            </>
          ) : (
          <div className="row">
            <label className="field-hint" htmlFor="st-autoprev">
              前
            </label>
            <NumberField
              id="st-autoprev"
              label="自动带上前几段"
              value={settings.autoPrev}
              min={AUTO_PREV_MIN}
              max={AUTO_PREV_MAX}
              onChange={(value) => updateSettings({ autoPrev: value })}
            />
            <span className="field-hint">段</span>
            <label className="field-hint" htmlFor="st-autonext">
              后
            </label>
            <NumberField
              id="st-autonext"
              label="自动带上后几段"
              value={settings.autoNext}
              min={AUTO_NEXT_MIN}
              max={AUTO_NEXT_MAX}
              onChange={(value) => updateSettings({ autoNext: value })}
            />
            <span className="field-hint">段</span>
          </div>
          )}
          <div className="field-hint">
            {smart.enabled ? '优先保留整段，单段超长时截取靠近目标的文字。' : '默认前 3 段、后 1 段。'}填 0 表示不自动带。
          </div>
        </div>

        <div className="divider" />

        <div className="field">
          <label className="field-label" htmlFor="st-sysprompt">
            系统提示词（可选）
          </label>
          <textarea
            id="st-sysprompt"
            className="textarea"
            rows={6}
            spellCheck={false}
            placeholder={DEFAULT_SYSTEM_PROMPT}
            value={settings.systemPrompt ?? ''}
            onChange={(e) => updateSettings({ systemPrompt: e.target.value })}
          />
          <div className="field-hint">
            留空就用内置默认（要求模型只输出正文，不加解释、代码块和引号）。想固定文风或身份就写在这里，
            例如「你是《读库》的编辑，文字克制，少用形容词，不用网络流行语」。
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => updateSettings({ systemPrompt: '' })}
              disabled={!(settings.systemPrompt ?? '').trim()}
            >
              恢复默认
            </button>
            <span className="field-hint">
              {(settings.systemPrompt ?? '').trim() ? '当前使用自定义提示词' : '当前使用内置默认'}
            </span>
          </div>
        </div>

        <div className="field">
          <div className="field-label">动作与提示词</div>
          <button type="button" className="btn btn--block" onClick={() => openSheet('actions')}>
            管理动作（{actions.length} 个）
          </button>
          <div className="field-hint">
            润色、改写这些按钮发给 AI 的提示词由你决定：可以改文字、改规则，也能新增自己的动作或删掉不用的。
          </div>
        </div>

        <div className="field">
          <div className="field-label">数据备份与恢复</div>
          <button type="button" className="btn btn--block" onClick={() => openSheet('backup')}>
            整库导出 / 导入
          </button>
          <div className="field-hint">
            将全部文档、上下文、大纲、设置与自定义动作打包为 JSON，方便跨设备迁移或本地留档。
          </div>
        </div>

        {result && (
          <div className="card">
            <div className="card-list">
              <div className="row row--between">
                <span className={result.ok ? 'chip chip--on' : 'chip'}>{result.ok ? '✓ 连接成功' : '✕ 连接失败'}</span>
                {!result.ok && <span className="badge">看下面建议</span>}
              </div>
              <div className={result.ok ? 'small' : 'result-text--error'}>{result.message}</div>
              {result.advice && <div className="field-hint">怎么办：{result.advice}</div>}
              {result.detail && <div className="mono muted small">{result.detail}</div>}
            </div>
          </div>
        )}

        <div className="card card--muted">
          <div className="card-list">
            <div className="small">API Key 保存在这台设备的浏览器（IndexedDB）里。</div>
            <div className="field-hint">
              {proxyHint || connectionHint}
              换设备或清缓存后需要重新填。改动即时保存，点「完成」收起面板。
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
